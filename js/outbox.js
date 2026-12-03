// 재전송 대기함: 연결이 끊겨도 기록을 기기에 저장했다가 순서대로 다시 보낸다.
// 학생 코드와 기록만 저장한다(실명 없음). 서버는 client_event_id로 중복을 없앤다.
import { store } from './store.js';
import { call } from './api.js';
import { setPending, getRefresher } from './sync.js';

const listeners = new Set();
let running = false, timer = null;

function key() { return 'link.outbox.' + (store.state.user ? store.state.user.email : '-'); }
function load() { try { return JSON.parse(localStorage.getItem(key()) || '[]'); } catch { return []; } }
function save(q) { try { localStorage.setItem(key(), JSON.stringify(q)); } catch { /* 저장 불가 */ } setPending(q.length); }

export function queue() { return load(); }
export function pendingCount() { return load().length; }
export function onOutbox(fn) { listeners.add(fn); return () => listeners.delete(fn); }
/** 아직 보내기 시작하지 않은 기록이면 대기함에서 빼고 true */
export function cancel(ce) {
  const q = load();
  const i = q.findIndex((it, idx) => (idx > 0 || !running) && it.payload && it.payload.client_event_id === ce && it.action === 'obs.upsert');
  if (i < 0) return false;
  q.splice(i, 1);
  save(q);
  return true;
}
export function hasCe(ce) { return load().some((it) => it.payload && it.payload.client_event_id === ce); }

export function enqueue(action, payload) {
  const q = load();
  // 아직 보내지 않은 같은 기록의 수정은 하나로 합친다(마지막 값만 보내면 됨)
  const ce = payload.client_event_id;
  const i = action === 'obs.upsert' && ce ? q.findIndex((it, idx) => idx > 0 && it.action === 'obs.upsert' && it.payload.client_event_id === ce) : -1;
  if (i >= 0) q[i].payload = payload;
  else q.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7), action, payload, at: Date.now() });
  save(q);
  flush();
}

function transient(e) { return e && (e.code === 'NETWORK' || e.code === 'TIMEOUT' || e.code === 'BUSY' || e.code === 'BAD_RESPONSE'); }

export async function flush() {
  if (running) return;
  running = true;
  clearTimeout(timer);
  try {
    for (;;) {
      const q = load();
      if (!q.length) break;
      const it = q[0];
      let res = null, err = null;
      try { res = await call(it.action, it.payload, { timeout: 15000 }); }
      catch (e) { err = e; }
      if (err && transient(err)) { timer = setTimeout(flush, 4000 + Math.random() * 2000); break; }
      if (err && err.code === 'AUTH') break;   // 다시 로그인하면 이어서 보냄
      const q2 = load();
      if (q2.length && q2[0].id === it.id) q2.shift();
      save(q2);
      listeners.forEach((fn) => { try { fn(it, res, err); } catch (e) { console.error(e); } });
    }
  } finally {
    running = false;
  }
}

/** 머리글의 '즉시 동기화': 대기함 보내기 → 지금 화면 다시 불러오기 */
export async function syncNow() {
  await flush();
  const r = getRefresher();
  if (r) await r(true);
}

window.addEventListener('online', () => flush());
setInterval(() => { if (load().length) flush(); }, 10000);
store.subscribe((s, patch) => { if ('user' in patch) setPending(load().length); });
