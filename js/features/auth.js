// 로그인 · 가입 신청 · 새 비밀번호 · 내 계정
import { store } from '../store.js';
import { call, isConfigured } from '../api.js';
import { go } from '../router.js';
import { h, icon, field, busy, toast, roleKo, select } from '../ui.js';

const PW_NOTE = '8자 이상. 다른 서비스에서 쓰는 비밀번호는 쓰지 마세요.';

function configNotice() {
  if (isConfigured()) return null;
  return h('div', { class: 'notice warn', role: 'alert' },
    h('strong', { text: '서버 주소가 아직 없습니다. ' }),
    'config.js의 GAS_URL에 Apps Script 웹 앱 주소(/exec)를 넣어야 로그인할 수 있습니다.');
}

function formError() { return h('p', { class: 'form-error', role: 'alert', 'aria-live': 'assertive' }); }

export function loginView(ctx) {
  const email = h('input', { type: 'email', name: 'email', autocomplete: 'username', required: true, inputmode: 'email', autocapitalize: 'off', spellcheck: 'false' });
  const pw = h('input', { type: 'password', name: 'password', autocomplete: 'current-password', required: true });
  const err = formError();
  const btn = h('button', { class: 'btn primary block', type: 'submit' }, '로그인');
  const form = h('form', { class: 'card form', novalidate: true, onsubmit: (e) => {
    e.preventDefault();
    err.textContent = '';
    if (!email.value.trim() || !pw.value) { err.textContent = '이메일과 비밀번호를 입력해 주세요.'; return; }
    busy(btn, async () => {
      try {
        const r = await call('login', { email: email.value.trim(), password: pw.value });
        store.set({ token: r.token, user: { ...r.user, mustChange: r.mustChange } });
        go(r.mustChange ? '/set-password' : '/home');
      } catch (ex) { err.textContent = ex.message; pw.select(); }
    });
  } },
  h('h2', { text: '로그인' }),
  configNotice(),
  field('이메일', email),
  field('비밀번호', pw),
  err, btn,
  h('div', { class: 'form-links' },
    h('a', { href: '#/signup', text: '가입 신청' }),
    h('a', { href: '#/check' }, icon('wifi', 16), '연결 점검')),
  h('p', { class: 'hint', text: '비밀번호를 잊었으면 슈퍼관리자에게 임시 비밀번호를 요청하세요.' }));
  ctx.publicPage(form);
  email.focus();
}

export function signupView(ctx) {
  const inputs = {
    email: h('input', { type: 'email', name: 'email', autocomplete: 'username', required: true, autocapitalize: 'off', spellcheck: 'false' }),
    name: h('input', { type: 'text', name: 'name', maxlength: '30', required: true, autocomplete: 'nickname' }),
    role: select([['STUDENT', '학생'], ['TEACHER', '교사']], 'STUDENT', { name: 'role' }),
    password: h('input', { type: 'password', name: 'password', autocomplete: 'new-password', minlength: '8', required: true }),
    password2: h('input', { type: 'password', name: 'password2', autocomplete: 'new-password', required: true })
  };
  const err = formError();
  const btn = h('button', { class: 'btn primary block', type: 'submit' }, '가입 신청');
  const card = h('form', { class: 'card form', novalidate: true, onsubmit: (e) => {
    e.preventDefault();
    err.textContent = '';
    const v = Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value]));
    if (!v.email.trim() || !v.name.trim()) { err.textContent = '이메일과 표시명을 입력해 주세요.'; return; }
    if (v.password.length < 8) { err.textContent = '비밀번호는 8자 이상이어야 합니다.'; return; }
    if (v.password !== v.password2) { err.textContent = '비밀번호 확인이 일치하지 않습니다.'; return; }
    busy(btn, async () => {
      try {
        await call('signup', { email: v.email.trim(), name: v.name.trim(), role: v.role, password: v.password });
        ctx.publicPage(h('div', { class: 'card form' },
          h('h2', { text: '신청했습니다' }),
          h('p', { text: '슈퍼관리자가 승인하면 로그인할 수 있습니다.' }),
          h('a', { class: 'btn primary block', href: '#/login' }, '로그인 화면으로')));
      } catch (ex) { err.textContent = ex.message; }
    });
  } },
  h('h2', { text: '가입 신청' }),
  configNotice(),
  field('이메일(로그인 ID)', inputs.email, '확인 메일은 보내지 않습니다. 학생은 이메일 형식이면 실제 메일이 아니어도 됩니다.'),
  field('표시명', inputs.name),
  field('신청 역할', inputs.role),
  field('비밀번호', inputs.password, PW_NOTE),
  field('비밀번호 확인', inputs.password2),
  err, btn,
  h('div', { class: 'form-links' }, h('a', { href: '#/login', text: '로그인으로 돌아가기' })));
  ctx.publicPage(card);
  inputs.email.focus();
}

function newPwForm({ needCurrent, onDone, title, intro }) {
  const cur = needCurrent ? h('input', { type: 'password', autocomplete: 'current-password', required: true }) : null;
  const p1 = h('input', { type: 'password', autocomplete: 'new-password', minlength: '8', required: true });
  const p2 = h('input', { type: 'password', autocomplete: 'new-password', required: true });
  const err = formError();
  const btn = h('button', { class: 'btn primary block', type: 'submit' }, '비밀번호 저장');
  return h('form', { class: 'card form', novalidate: true, onsubmit: (e) => {
    e.preventDefault();
    err.textContent = '';
    if (p1.value.length < 8) { err.textContent = '비밀번호는 8자 이상이어야 합니다.'; return; }
    if (p1.value !== p2.value) { err.textContent = '비밀번호 확인이 일치하지 않습니다.'; return; }
    busy(btn, async () => {
      try {
        const r = await call('setPassword', { newPassword: p1.value, currentPassword: cur ? cur.value : undefined });
        store.set({ token: r.token, user: { ...r.user, mustChange: false } });
        toast('새 비밀번호를 저장했습니다');
        onDone();
      } catch (ex) { err.textContent = ex.message; }
    });
  } },
  h('h2', { text: title }),
  intro ? h('p', { class: 'muted', text: intro }) : null,
  cur ? field('현재 비밀번호', cur) : null,
  field('새 비밀번호', p1, PW_NOTE),
  field('새 비밀번호 확인', p2),
  err, btn);
}

export function setPasswordView(ctx) {
  const form = newPwForm({ needCurrent: false, title: '새 비밀번호 설정', intro: '임시 비밀번호로 로그인했습니다. 계속하려면 새 비밀번호를 정해 주세요.', onDone: () => go('/home') });
  form.appendChild(h('div', { class: 'form-links' }, h('button', { class: 'linklike', type: 'button', onclick: () => { store.logout(); go('/login'); } }, '로그아웃')));
  ctx.publicPage(form);
  form.querySelector('input').focus();
}

export function accountView(ctx) {
  const u = store.state.user;
  ctx.shell(null, h('section', { class: 'page narrow' },
    h('h1', { class: 'page-title', text: '내 계정' }),
    h('div', { class: 'card' },
      h('dl', { class: 'kv' },
        h('dt', { text: '이메일' }), h('dd', { text: u.email }),
        h('dt', { text: '표시명' }), h('dd', { text: u.name || '-' }),
        h('dt', { text: '역할' }), h('dd', { text: roleKo(u.role) }),
        u.role === 'STUDENT' ? [h('dt', { text: '학생 코드' }), h('dd', { text: u.student_code || '-' })] : null)),
    newPwForm({ needCurrent: true, title: '비밀번호 바꾸기', onDone: () => go('/home') })));
}
