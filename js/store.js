// 앱 상태. 토큰은 localStorage(기기 저장), 보호 모드는 매번 '보호'로 시작한다.
const TOKEN_KEY = 'link.token';
const USER_KEY = 'link.user';

function readLS(k) { try { return localStorage.getItem(k); } catch { return null; } }
function writeLS(k, v) { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* 저장 불가 기기 */ } }

const listeners = new Set();

export const store = {
  state: {
    token: readLS(TOKEN_KEY),
    user: (() => { try { return JSON.parse(readLS(USER_KEY) || 'null'); } catch { return null; } })(),
    protect: true,        // 코드명 보호 모드(기본)
    safeShare: false,     // 화면 공유 안전 모드
    reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches
  },
  set(patch) {
    Object.assign(this.state, patch);
    if ('token' in patch) writeLS(TOKEN_KEY, patch.token || null);
    if ('user' in patch) writeLS(USER_KEY, patch.user ? JSON.stringify(patch.user) : null);
    listeners.forEach((fn) => fn(this.state, patch));
  },
  subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  logout() { this.set({ token: null, user: null, protect: true, safeShare: false }); }
};
