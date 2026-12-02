// 앱 진입점: 껍데기(머리글·메뉴·바닥글)와 경로
import { store } from './store.js';
import { route, fallback, start, go, current, resolve } from './router.js';
import { h, icon, mount, empty, toast } from './ui.js';
import { onAuthLost, isConfigured } from './api.js';
import { loginView, signupView, setPasswordView, accountView } from './features/auth.js';
import { homeView, classView } from './features/home.js';
import { adminView } from './features/admin.js';
import { checkView } from './features/check.js';
import { seatEditorView, seatsDirty } from './features/seats.js';

const APP_NAME = (window.LINK_CONFIG && window.LINK_CONFIG.APP_NAME) || '모두의 이음';
document.title = APP_NAME;

const root = document.getElementById('app');

const NAV = [
  { path: '/home', label: '홈', icon: 'home', roles: ['SUPER', 'TEACHER', 'STUDENT'] },
  { path: '/cockpit', label: '수업', icon: 'cockpit', roles: ['SUPER', 'TEACHER'] },
  { path: '/activities', label: '활동', icon: 'tasks', roles: ['SUPER', 'TEACHER', 'STUDENT'] },
  { path: '/insights', label: '분석', icon: 'chart', roles: ['SUPER', 'TEACHER'] },
  { path: '/admin', label: '관리', icon: 'settings', roles: ['SUPER'] }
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

/** 로그인 후 화면 */
function shell(active, content) {
  const u = store.state.user;
  const items = NAV.filter((n) => n.roles.includes(u.role));
  const navLink = (n, cls) => h('a', { href: '#' + n.path, class: cls + (active === n.path ? ' active' : ''), 'aria-current': active === n.path ? 'page' : null }, icon(n.icon, 20), h('span', { text: n.label }));
  const protect = store.state.protect;
  const header = h('header', { class: 'topbar' },
    h('a', { href: '#/home', class: 'brand' }, h('span', { class: 'logo sm', 'aria-hidden': 'true' }, icon('link', 18)), h('span', { class: 'brand-name', text: APP_NAME })),
    h('nav', { class: 'topnav', 'aria-label': '주 메뉴' }, items.map((n) => navLink(n, 'topnav-link'))),
    h('div', { class: 'top-actions' },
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
route('/cockpit', needAuth(() => shell('/cockpit', later('수업 콕핏', '2차', '신호등·레이더·분담·댓글·3분 마무리를 이 화면에서 기록합니다.')), ['SUPER', 'TEACHER']));
route('/activities', needAuth(() => shell('/activities', later('활동', '3차', '문항은행·활동 만들기·학생 풀이가 이 화면에 들어옵니다.'))));
route('/insights', needAuth(() => shell('/insights', later('분석', '4차', '구간 히트맵·신호/태그 막대·학생 타임라인 등이 들어옵니다.')), ['SUPER', 'TEACHER']));
route('/admin', needAuth(() => go('/admin/pending'), ['SUPER']));
route('/admin/:tab', needAuth((p) => adminView(ctx, p.tab), ['SUPER']));
route('/admin/:tab/:id', needAuth((p) => adminView(ctx, p.tab, p.id), ['SUPER']));
fallback(() => go('/'));

onAuthLost(() => {
  if (!store.state.token) return;
  store.logout();
  toast('로그인이 만료되었습니다. 다시 로그인해 주세요.', 'error');
  if (!['/login', '/signup', '/check'].includes(current())) go('/login');
});

if (!isConfigured()) console.warn('[LINK] config.js의 GAS_URL이 비어 있습니다.');
start();
