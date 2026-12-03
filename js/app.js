// 앱 진입점: 껍데기(머리글·메뉴·바닥글)와 경로
import { store } from './store.js';
import { route, fallback, start, go, current, resolve } from './router.js';
import { h, icon, mount, empty, toast, ago } from './ui.js';
import { onAuthLost, isConfigured } from './api.js';
import { onSync, setRefresher } from './sync.js';
import { syncNow, flush } from './outbox.js';
import { cockpitListView, cockpitView } from './features/cockpit.js';
import { loginView, signupView, setPasswordView, accountView } from './features/auth.js';
import { homeView, classView } from './features/home.js';
import { adminView } from './features/admin.js';
import { checkView } from './features/check.js';
import { seatEditorView, seatsDirty } from './features/seats.js';
import { learnView, practiceView, diagView, reportView } from './features/learn.js';
import { activitiesView, activityView } from './features/activities.js';

const APP_NAME = (window.LINK_CONFIG && window.LINK_CONFIG.APP_NAME) || '모두의 이음';
document.title = APP_NAME;

const root = document.getElementById('app');

const NAV = [
  { path: '/home', label: '홈', icon: 'home', roles: ['SUPER', 'TEACHER', 'STUDENT'] },
  { path: '/cockpit', label: '수업', icon: 'cockpit', roles: ['SUPER', 'TEACHER'] },
  { path: '/learn', label: '스스로', icon: 'spark', roles: ['STUDENT'] },
  { path: '/activities', label: '활동', icon: 'tasks', roles: ['SUPER', 'TEACHER', 'STUDENT'] },
  { path: '/insights', label: '분석', icon: 'chart', roles: ['SUPER', 'TEACHER'] },
  { path: '/admin', label: '관리', icon: 'settings', roles: ['SUPER', 'TEACHER'] }
];

function footer() {
  return h('footer', { class: 'footer' }, 'ⓒ 2026. 창순기획 Co. All rights reserved.');
}

/** 로그인 전 화면(가운데 카드) */
function publicPage(content) {
  const main = h('main', { id: 'main', class: 'public', tabindex: '-1' },
    h('div', { class: 'brand-hero' }, h('span', { class: 'logo', 'aria-hidden': 'true' }, icon('link', 26)), h('h1', { text: APP_NAME }), h('p', { class: 'muted', text: '전 과목 협력수업·학습지원' })),
    content);
  mount(root, main, footer());
  main.focus({ preventScroll: true });
}

function toggleBtn(label, iconOn, iconOff, pressed, onclick, cls) {
  return h('button', { class: 'chip-toggle ' + (cls || ''), 'aria-pressed': pressed ? 'true' : 'false', onclick, title: label },
    icon(pressed ? iconOn : iconOff, 18), h('span', { class: 'chip-label', text: label }));
}

// ---- 동기화 아이콘(우측 상단): 상태 표시 + 누르면 즉시 동기화 ----
let syncUnsub = null, syncTick = null;
function syncButton() {
  const ico = h('span', { class: 'sync-ico' });
  const label = h('span', { class: 'sync-label' });
  const count = h('span', { class: 'sync-count', hidden: true });
  const btn = h('button', { class: 'sync-btn', type: 'button', 'data-testid': 'sync' }, ico, label, count);
  let spinning = false;
  const paint = (st) => {
    let state, text, title;
    if (st.inflight > 0 || spinning) { state = 'busy'; text = '동기화 중'; title = '서버와 주고받는 중'; }
    else if (st.offline) { state = 'off'; text = '연결 끊김'; title = '서버에 연결하지 못했습니다. 기록은 기기에 저장되어 연결되면 자동으로 보냅니다.'; }
    else if (st.pending > 0) { state = 'pending'; text = '보낼 기록'; title = '보내지 못한 기록 ' + st.pending + '건 — 눌러서 지금 보내기'; }
    else if (st.lastOk) { state = 'ok'; text = ago(st.lastOk); title = '동기화됨(' + ago(st.lastOk) + (st.latency ? ', 응답 ' + st.latency + 'ms' : '') + ') — 눌러서 새로 고침'; }
    else { state = 'idle'; text = '동기화'; title = '눌러서 새로 고침'; }
    btn.dataset.state = state;
    mount(ico, icon(state === 'off' ? 'cloudoff' : 'sync', 18));
    label.textContent = text;
    count.hidden = !st.pending;
    count.textContent = st.pending > 99 ? '99+' : String(st.pending);
    btn.title = title;
    btn.setAttribute('aria-label', '동기화 상태: ' + title);
  };
  btn.onclick = async () => {
    if (spinning) return;
    spinning = true;
    btn.disabled = true;
    try { await syncNow(); toast('동기화했습니다'); }
    catch (e) { toast(e.message || '동기화하지 못했습니다', 'error'); }
    finally { spinning = false; btn.disabled = false; paint(lastSt); }
  };
  let lastSt = null;
  if (syncUnsub) syncUnsub();
  syncUnsub = onSync((st) => { lastSt = st; paint(st); });
  clearInterval(syncTick);
  syncTick = setInterval(() => { if (lastSt && document.contains(btn)) paint(lastSt); }, 15000);
  return btn;
}

/** 로그인 후 화면 */
function shell(active, content) {
  const u = store.state.user;
  setRefresher(null);   // 화면마다 자기 '다시 불러오기'를 등록한다
  const items = NAV.filter((n) => n.roles.includes(u.role));
  const navLink = (n, cls) => h('a', { href: '#' + n.path, class: cls + (active === n.path ? ' active' : ''), 'aria-current': active === n.path ? 'page' : null }, icon(n.icon, 20), h('span', { text: n.label }));
  const protect = store.state.protect;
  const header = h('header', { class: 'topbar' },
    h('a', { href: '#/home', class: 'brand' }, h('span', { class: 'logo sm', 'aria-hidden': 'true' }, icon('link', 18)), h('span', { class: 'brand-name', text: APP_NAME })),
    h('nav', { class: 'topnav', 'aria-label': '주 메뉴' }, items.map((n) => navLink(n, 'topnav-link'))),
    h('div', { class: 'top-actions' },
      syncButton(),
      u.role !== 'STUDENT' ? toggleBtn(protect ? '코드명 보호' : '실명 보기', 'shield', 'eye', protect, () => {
        if (seatsDirty() && !window.confirm('저장하지 않은 좌석 변경이 사라집니다. 계속할까요?')) return;
        store.set({ protect: !store.state.protect });
        toast(store.state.protect ? '코드명 보호 모드: 실명을 가립니다' : '실명 보기: 화면 공유 전에 다시 켜 주세요');
        resolve();
      }, protect ? 'on' : 'warn') : null,
      u.role !== 'STUDENT' ? toggleBtn('공유 안전', 'eyeoff', 'eyeoff', store.state.safeShare, () => {
        store.set({ safeShare: !store.state.safeShare });
        resolve();
      }) : null,
      h('a', { href: '#/account', class: 'icon-btn', title: '내 계정', 'aria-label': '내 계정' }, icon('user', 20)),
      h('button', { class: 'icon-btn', title: '로그아웃', 'aria-label': '로그아웃', onclick: () => { store.logout(); go('/login'); } }, icon('logout', 20))));
  const banner = store.state.safeShare
    ? h('div', { class: 'safe-banner', role: 'status' }, icon('eyeoff', 18), '화면 공유 안전 모드 — 이름과 기록을 가렸습니다.',
      h('button', { class: 'btn sm', onclick: () => { store.set({ safeShare: false }); resolve(); } }, '해제'))
    : null;
  const main = h('main', { id: 'main', tabindex: '-1' }, content);
  const bottom = h('nav', { class: 'bottomnav', 'aria-label': '주 메뉴' }, items.map((n) => navLink(n, 'bottomnav-link')));
  document.body.classList.toggle('safe-share', store.state.safeShare);
  mount(root, h('a', { href: '#main', class: 'skip' }, '본문으로 건너뛰기'), header, banner, main, footer(), bottom);
}

function needAuth(handler, roles) {
  return (params, path) => {
    const u = store.state.user;
    if (!store.state.token || !u) { go('/login'); return; }
    if (u.mustChange) { go('/set-password'); return; }
    if (roles && !roles.includes(u.role)) {
      shell(null, empty('이 화면을 볼 권한이 없습니다', '홈으로 돌아가 주세요.', h('a', { class: 'btn', href: '#/home' }, '홈으로')));
      return;
    }
    return handler(params, path);
  };
}

function later(title, phase, desc) {
  return h('section', { class: 'page' }, h('h1', { class: 'page-title', text: title }),
    empty(phase + ' 납품에서 열립니다', desc));
}

const ctx = { shell, publicPage };

route('/', () => go(store.state.token ? '/home' : '/login'));
route('/login', () => (store.state.token && store.state.user && !store.state.user.mustChange ? go('/home') : loginView(ctx)));
route('/signup', () => signupView(ctx));
route('/check', () => checkView(ctx, false));
route('/set-password', () => (store.state.token ? setPasswordView(ctx) : go('/login')));
route('/account', needAuth(() => accountView(ctx)));
route('/home', needAuth(() => homeView(ctx)));
route('/class/:id', needAuth((p) => classView(ctx, p.id), ['SUPER', 'TEACHER']));
route('/class/:id/seats', needAuth((p) => seatEditorView(ctx, p.id), ['SUPER', 'TEACHER']));
route('/cockpit', needAuth(() => cockpitListView(ctx), ['SUPER', 'TEACHER']));
route('/cockpit/:id', needAuth((p) => cockpitView(ctx, p.id), ['SUPER', 'TEACHER']));
route('/learn', needAuth(() => learnView(ctx), ['STUDENT']));
route('/learn/practice/:sid', needAuth((p) => practiceView(ctx, p.sid, 'mix'), ['STUDENT']));
route('/learn/practice/:sid/:unit', needAuth((p) => practiceView(ctx, p.sid, 'unit', p.unit), ['STUDENT']));
route('/learn/wrong/:sid', needAuth((p) => practiceView(ctx, p.sid, 'wrong'), ['STUDENT']));
route('/learn/diag/:sid', needAuth((p) => diagView(ctx, p.sid), ['STUDENT']));
route('/learn/report/:tid', needAuth((p) => reportView(ctx, p.tid), ['STUDENT']));
route('/activities', needAuth(() => activitiesView(ctx)));
route('/activities/:id', needAuth((p) => activityView(ctx, p.id)));
route('/insights', needAuth(() => shell('/insights', later('분석', '4차', '구간 히트맵·신호/태그 막대·학생 타임라인 등이 들어옵니다.')), ['SUPER', 'TEACHER']));
route('/admin', needAuth(() => go(store.state.user.role === 'SUPER' ? '/admin/pending' : '/admin/items'), ['SUPER', 'TEACHER']));
route('/admin/:tab', needAuth((p) => adminView(ctx, p.tab), ['SUPER', 'TEACHER']));
route('/admin/:tab/:id', needAuth((p) => adminView(ctx, p.tab, p.id), ['SUPER', 'TEACHER']));
fallback(() => go('/'));

onAuthLost(() => {
  if (!store.state.token) return;
  store.logout();
  toast('로그인이 만료되었습니다. 다시 로그인해 주세요.', 'error');
  if (!['/login', '/signup', '/check'].includes(current())) go('/login');
});

if (store.state.token) flush();   // 지난번에 못 보낸 기록이 있으면 이어서 보냄
if (!isConfigured()) console.warn('[LINK] config.js의 GAS_URL이 비어 있습니다.');
start();
