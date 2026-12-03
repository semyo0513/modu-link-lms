// 동기화 상태(머리글 아이콘이 구독). 다른 모듈을 import하지 않는다.
const st = { inflight: 0, lastOk: 0, lastErr: null, offline: false, pending: 0, latency: null };
const subs = new Set();
let refresher = null;

export const syncState = st;
export function onSync(fn) { subs.add(fn); fn(st); return () => subs.delete(fn); }
function emit() { subs.forEach((f) => { try { f(st); } catch (e) { console.error(e); } }); }

export function reqStart() { st.inflight++; emit(); }
export function reqEnd(ok, ms, err) {
  st.inflight = Math.max(0, st.inflight - 1);
  if (ok) { st.lastOk = Date.now(); st.lastErr = null; st.offline = false; if (ms != null) st.latency = ms; }
  else if (err && (err.code === 'NETWORK' || err.code === 'TIMEOUT')) { st.lastErr = err; st.offline = true; }
  emit();
}
export function setPending(n) { st.pending = n; emit(); }

/** 지금 보고 있는 화면의 '다시 불러오기' 함수. 화면이 바뀌면 교체된다. */
export function setRefresher(fn) { refresher = fn; }
export function getRefresher() { return refresher; }
