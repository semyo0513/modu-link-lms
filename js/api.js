// 서버 호출: fetch POST(text/plain JSON) → Apps Script 웹 앱 URL.
// text/plain은 '단순 요청'이라 사전 확인(OPTIONS) 없이 전송된다. 웹 앱은 302로 응답 주소를 넘겨주며 fetch가 따라간다.
import { store } from './store.js';
import { reqStart, reqEnd } from './sync.js';

const cfg = window.LINK_CONFIG || {};
export const GAS_URL = String(cfg.GAS_URL || '').trim();
export const isConfigured = () => /^https:\/\/script\.google(usercontent)?\.com\/.+/.test(GAS_URL) || cfg.ALLOW_ANY_URL === true;

export class ApiError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

let seq = 0;
const authListeners = new Set();
export const onAuthLost = (fn) => authListeners.add(fn);

async function post(body, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(GAS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body),
      redirect: 'follow',
      credentials: 'omit',
      signal: ctrl.signal
    });
    const text = await res.text();
    try { return JSON.parse(text); }
    catch {
      throw new ApiError('BAD_RESPONSE', res.ok
        ? '서버 응답을 읽지 못했습니다. 웹 앱 배포의 액세스가 ‘모든 사용자’인지 확인해 주세요.'
        : '서버 응답 오류(' + res.status + ')');
    }
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if (e.name === 'AbortError') throw new ApiError('TIMEOUT', '응답이 늦습니다. 연결을 확인하고 다시 시도해 주세요.');
    throw new ApiError('NETWORK', navigator.onLine === false ? '오프라인입니다. 연결되면 다시 시도해 주세요.' : '서버에 연결하지 못했습니다.');
  } finally {
    clearTimeout(timer);
  }
}

/**
 * call('action', payload) → data. 실패하면 ApiError를 던진다.
 * 네트워크 오류는 retries번까지 간격을 늘리며 다시 보낸다(서버가 같은 결과를 내는 요청에만 사용).
 */
export async function call(action, payload = {}, { timeout = 25000, retries = 0 } = {}) {
  if (!isConfigured()) throw new ApiError('NO_CONFIG', '서버 주소(config.js의 GAS_URL)가 아직 설정되지 않았습니다.');
  const body = { action, payload, token: store.state.token || undefined, requestId: Date.now().toString(36) + '-' + (++seq) };
  let attempt = 0;
  for (;;) {
    const t0 = performance.now();
    reqStart();
    try {
      const res = await post(body, timeout);
      if (res && res.ok) { reqEnd(true, Math.round(performance.now() - t0)); return res.data; }
      const err = (res && res.error) || { code: 'BAD_RESPONSE', message: '알 수 없는 응답' };
      reqEnd(true, Math.round(performance.now() - t0));   // 서버와는 연결됨(요청만 거부)
      if (err.code === 'AUTH') authListeners.forEach((fn) => fn(err));
      if (err.code === 'UNKNOWN_ACTION') {
        throw new ApiError(err.code, '서버(Code.gs)가 이전 버전이라 이 기능을 아직 모릅니다. Apps Script에 새 Code.gs를 붙여 넣고 배포 관리 → 편집 → 새 버전으로 다시 배포해 주세요. (' + err.message + ')');
      }
      throw new ApiError(err.code, err.message);
    } catch (e) {
      if (e.code === 'NETWORK' || e.code === 'TIMEOUT' || e.code === 'BAD_RESPONSE') reqEnd(false, null, e);
      const transient = e.code === 'NETWORK' || e.code === 'TIMEOUT' || e.code === 'BUSY';
      if (!transient || attempt >= retries) throw e;
      attempt++;
      await new Promise((r) => setTimeout(r, 600 * 2 ** attempt + Math.random() * 400));
    }
  }
}

/** 연결 점검: GET ?ping 과 POST ping 을 각각 n회 재서 결과를 돌려준다 */
export async function probe(n = 3) {
  const out = { get: [], post: [], errors: [] };
  for (let i = 0; i < n; i++) {
    let t = performance.now();
    try {
      const r = await fetch(GAS_URL + (GAS_URL.includes('?') ? '&' : '?') + 'ping=1&t=' + Date.now(), { redirect: 'follow', credentials: 'omit' });
      const j = JSON.parse(await r.text());
      if (!j.ok) throw new Error('응답 형식');
      out.get.push(Math.round(performance.now() - t));
    } catch (e) { out.errors.push('GET: ' + (e.message || e)); }
    t = performance.now();
    try {
      await call('ping', {}, { timeout: 15000 });
      out.post.push(Math.round(performance.now() - t));
    } catch (e) { out.errors.push('POST: ' + (e.message || e)); }
  }
  return out;
}

// ---- 화면용 캐시(stale-while-revalidate): 저장된 결과를 먼저 보여 주고, 새 결과가 다르면 다시 그린다 ----
// 탭을 닫으면 사라지는 sessionStorage에만 둔다(실명이 들어 있을 수 있으므로). 로그아웃하면 지운다.
const mem = new Map();
const SS = 'link.c.';
function cacheKey(action, payload) { return (store.state.user ? store.state.user.email : '') + '|' + action + '|' + JSON.stringify(payload || {}); }
function cacheGet(key) {
  if (mem.has(key)) return mem.get(key);
  try { const v = sessionStorage.getItem(SS + key); if (v) { const o = JSON.parse(v); mem.set(key, o); return o; } } catch { /* 저장소 없음 */ }
  return null;
}
function cacheSet(key, data) {
  const o = { t: Date.now(), data };
  mem.set(key, o);
  try { sessionStorage.setItem(SS + key, JSON.stringify(o)); } catch { /* 용량 초과 등 */ }
}
export function cacheClear() {
  mem.clear();
  try { Object.keys(sessionStorage).filter((k) => k.startsWith(SS)).forEach((k) => sessionStorage.removeItem(k)); } catch { /* 없음 */ }
}

/**
 * 여러 요청을 한꺼번에: 모두 캐시에 있으면 즉시 draw(cached), 그다음 서버 결과가 다르면 draw(fresh).
 * reqs: [[action, payload], ...] → draw(resultsArray, { cached })
 */
export async function swr(reqs, draw, opts = {}) {
  const keys = reqs.map(([a, p]) => cacheKey(a, p));
  const cached = keys.map(cacheGet);
  const haveAll = cached.every(Boolean);
  if (haveAll) draw(cached.map((c) => c.data), { cached: true });
  let fresh;
  try { fresh = await Promise.all(reqs.map(([a, p]) => call(a, p, { retries: 2, ...opts }))); }
  catch (e) { if (haveAll && e.code !== 'AUTH' && e.code !== 'FORBIDDEN') return cached.map((c) => c.data); throw e; }   // 저장본을 계속 보여 주고 동기화 아이콘이 오류를 알린다
  const changed = !haveAll || fresh.some((d, i) => JSON.stringify(d) !== JSON.stringify(cached[i].data));
  fresh.forEach((d, i) => cacheSet(keys[i], d));
  if (changed) draw(fresh, { cached: false });
  return fresh;
}

store.subscribe((s, patch) => { if ('user' in patch && !patch.user) cacheClear(); });
