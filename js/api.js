// 서버 호출: fetch POST(text/plain JSON) → Apps Script 웹 앱 URL.
// text/plain은 '단순 요청'이라 사전 확인(OPTIONS) 없이 전송된다. 웹 앱은 302로 응답 주소를 넘겨주며 fetch가 따라간다.
import { store } from './store.js';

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
    try {
      const res = await post(body, timeout);
      if (res && res.ok) return res.data;
      const err = (res && res.error) || { code: 'BAD_RESPONSE', message: '알 수 없는 응답' };
      if (err.code === 'AUTH') authListeners.forEach((fn) => fn(err));
      throw new ApiError(err.code, err.message);
    } catch (e) {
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
