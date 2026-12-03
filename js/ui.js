// 화면 도우미. 사용자 입력은 절대 innerHTML로 넣지 않는다 — 모든 글자는 textContent(텍스트 노드)로만.
import { store } from './store.js';

export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'required' || k === 'hidden') el[k] = !!v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
export function mount(el, ...children) { clear(el); append(el, children); return el; }

// ---- 아이콘(고정 경로 데이터만 사용) ----
const ICONS = {
  home: 'M3 11.5 12 4l9 7.5M5.5 10v9.5h5v-6h3v6h5V10',
  cockpit: 'M4 5h16v11H4zM8 20h8M12 16v4',
  tasks: 'M9 6h11M9 12h11M9 18h11M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2',
  chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  shield: 'M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6z',
  eyeoff: 'M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.1A9.7 9.7 0 0 1 12 5c5 0 9 4.5 10 7a13 13 0 0 1-3 4.2M6.6 6.6C4.4 8 2.8 10.2 2 12c1 2.5 5 7 10 7 1.6 0 3.1-.4 4.4-1.1',
  eye: 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  logout: 'M15 4h4v16h-4M10 8l-4 4 4 4M6 12h11',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
  check: 'M5 12.5 10 17l9-10',
  x: 'M6 6l12 12M18 6 6 18',
  plus: 'M12 5v14M5 12h14',
  copy: 'M9 9h10v10H9zM5 15V5h10',
  wifi: 'M2 8.5a15 15 0 0 1 20 0M5 12a10 10 0 0 1 14 0M8.5 15.5a5 5 0 0 1 7 0M12 19h.01',
  back: 'M15 5l-7 7 7 7',
  refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
  download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  upload: 'M12 20V9M7 14l5-5 5 5M5 4h14',
  grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  sync: 'M4 12a8 8 0 0 1 14-5.3L20 9M20 4v5h-5M20 12a8 8 0 0 1-14 5.3L4 15M4 20v-5h5',
  cloudoff: 'M3 3l18 18M7 18h10.5a3.5 3.5 0 0 0 1.6-6.6M15.4 7.3A6 6 0 0 0 6.1 10 4 4 0 0 0 7 18',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  next: 'M5 5l7 7-7 7M13 5l7 7-7 7',
  flag: 'M5 21V4h11l-1.5 4L16 12H5',
  edit: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
  history: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  undo: 'M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
  spark: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z',
  target: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 12h.01',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1'
};

export function icon(name, size = 20) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('class', 'icon');
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', ICONS[name] || ICONS.link);
  svg.appendChild(p);
  return svg;
}

// ---- 상태 화면 ----
export function loading(text = '불러오는 중…') {
  return h('div', { class: 'state', role: 'status', 'aria-live': 'polite' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), h('span', { text }));
}
export function empty(title, desc, action) {
  return h('div', { class: 'state empty' }, h('p', { class: 'state-title', text: title }), desc ? h('p', { class: 'muted', text: desc }) : null, action || null);
}
export function errorBox(err, retry) {
  const msg = (err && err.message) || String(err);
  return h('div', { class: 'state error', role: 'alert' },
    h('p', { class: 'state-title', text: '문제가 생겼습니다' }),
    h('p', { class: 'muted', text: msg }),
    retry ? h('button', { class: 'btn', onclick: retry }, icon('refresh', 18), '다시 시도') : null);
}

// ---- 토스트 ----
export function toast(text, kind = 'info') {
  let box = document.getElementById('toasts');
  if (!box) { box = h('div', { id: 'toasts', class: 'toasts', 'aria-live': 'polite' }); document.body.appendChild(box); }
  const t = h('div', { class: 'toast ' + kind, role: kind === 'error' ? 'alert' : 'status' }, text);
  box.appendChild(t);
  while (box.children.length > 3) box.firstChild.remove();
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, kind === 'error' ? 6000 : 3500);
}

// ---- 모달 ----
export function modal(title, body, actions = []) {
  return new Promise((resolve) => {
    const prev = document.activeElement;
    const close = (v) => { overlay.remove(); document.removeEventListener('keydown', onKey); if (prev && prev.focus) prev.focus(); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') close(null); };
    const btns = (actions.length ? actions : [{ label: '닫기', value: null, primary: true }]).map((a) =>
      h('button', { class: 'btn' + (a.primary ? ' primary' : '') + (a.danger ? ' danger' : ''), onclick: () => close(typeof a.value === 'function' ? a.value() : a.value) }, a.label));
    const dlg = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'modal-title' },
      h('h2', { id: 'modal-title', text: title }),
      h('div', { class: 'modal-body' }, body),
      h('div', { class: 'modal-actions' }, btns));
    const overlay = h('div', { class: 'overlay', onclick: (e) => { if (e.target === overlay) close(null); } }, dlg);
    document.body.appendChild(overlay);
    document.addEventListener('keydown', onKey);
    const f = dlg.querySelector('input,select,textarea') || btns[btns.length - 1];
    f.focus();
  });
}
export function confirmBox(title, text, okLabel = '확인', danger = false) {
  return modal(title, h('p', { text }), [{ label: '취소', value: false }, { label: okLabel, value: true, primary: !danger, danger }]);
}

// ---- 폼 ----
export function field(label, input, hint) {
  const id = input.id || 'f' + Math.random().toString(36).slice(2, 8);
  input.id = id;
  return h('div', { class: 'field' }, h('label', { for: id, text: label }), input, hint ? h('p', { class: 'hint', text: hint }) : null);
}
export function select(options, value, props = {}) {
  return h('select', props, options.map((o) => {
    const [v, l] = Array.isArray(o) ? o : [o, o];
    return h('option', { value: v, selected: String(v) === String(value) }, l);
  }));
}
export function formData(form) {
  const o = {};
  for (const el of form.elements) if (el.name) o[el.name] = el.type === 'checkbox' ? el.checked : el.value;
  return o;
}

/** 버튼을 누르는 동안 잠그고, 오류는 토스트로 */
export async function busy(btn, fn) {
  if (btn.disabled) return;
  const label = btn.textContent;
  btn.disabled = true;
  btn.setAttribute('aria-busy', 'true');
  try { return await fn(); }
  catch (e) { toast(e.message || String(e), 'error'); }
  finally { btn.disabled = false; btn.removeAttribute('aria-busy'); if (!btn.textContent) btn.textContent = label; }
}

// ---- 표시 ----
const ROLE_KO = { SUPER: '슈퍼관리자', TEACHER: '교사', STUDENT: '학생' };
const STATUS_KO = { PENDING: '승인 대기', APPROVED: '승인됨', REJECTED: '거절됨', DISABLED: '비활성' };
export const roleKo = (r) => ROLE_KO[r] || r || '-';
export const statusKo = (s) => STATUS_KO[s] || s || '-';

export function fmtTime(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (isNaN(d)) return String(iso);
  return new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
}

/** 보호 모드에서는 실명 대신 코드명(또는 '이름 숨김') */
export function personName(name, code) {
  if (store.state.protect) return code || '이름 숨김';
  return name || code || '-';
}
export function maskEmail(email) {
  if (!store.state.protect || !email) return email || '';
  const [u, d] = String(email).split('@');
  return (u || '').slice(0, 2) + '***@' + (d || '');
}
/** 이름 칸: 화면 공유 안전 모드에서 가려지도록 sensitive 표시 */
export function nameEl(name, code, tag = 'span') {
  return h(tag, { class: 'sensitive' + (store.state.protect && !code ? ' masked' : '') }, personName(name, code));
}

export function badge(text, kind = '') { return h('span', { class: 'badge ' + kind, text }); }

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('복사했습니다'); }
  catch {
    const ta = h('textarea', { value: text, style: { position: 'fixed', opacity: '0' } });
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); toast('복사했습니다'); } catch { toast('복사하지 못했습니다. 직접 선택해 주세요.', 'error'); }
    ta.remove();
  }
}

/**
 * 닫히지 않는 대화 상자: 버튼의 onClick(close)이 끝나야 닫는다(검사 실패 시 그대로 둠).
 * actions: [{ label, primary, danger, onClick: async (close) => {} }]  (onClick 없으면 그냥 닫기)
 */
export function dialog({ title, body, actions = [], wide = false, sheet = false, onClose }) {
  const prev = document.activeElement;
  let done = false;
  const close = () => { if (done) return; done = true; overlay.remove(); document.removeEventListener('keydown', onKey); if (prev && prev.focus && document.contains(prev)) prev.focus(); if (onClose) onClose(); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const tid = 'dlg' + Math.random().toString(36).slice(2, 7);
  const foot = h('div', { class: 'modal-actions' }, actions.map((a) => {
    const b = h('button', { class: 'btn' + (a.primary ? ' primary' : '') + (a.danger ? ' danger' : ''), type: 'button' }, a.icon ? icon(a.icon, 18) : null, a.label);
    b.onclick = () => (a.onClick ? busy(b, () => a.onClick(close)) : close());
    return b;
  }));
  const dlg = h('div', { class: 'modal' + (wide ? ' wide' : '') + (sheet ? ' sheet' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': tid },
    h('div', { class: 'modal-head' }, h('h2', { id: tid, text: title }),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': '닫기', onclick: close }, icon('x', 20))),
    h('div', { class: 'modal-body' }, body),
    actions.length ? foot : null);
  const overlay = h('div', { class: 'overlay', onclick: (e) => { if (e.target === overlay) close(); } }, dlg);
  document.body.appendChild(overlay);
  document.addEventListener('keydown', onKey);
  const f = dlg.querySelector('.modal-body input, .modal-body select, .modal-body textarea, .modal-body button') || dlg.querySelector('.icon-btn');
  if (f) f.focus({ preventScroll: true });
  return { close, el: dlg, setTitle: (t) => { dlg.querySelector('#' + tid).textContent = t; } };
}

/** 상대 시각: 방금 / n분 전 */
export function ago(ms) {
  if (!ms) return '';
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 10) return '방금';
  if (s < 60) return s + '초 전';
  if (s < 3600) return Math.floor(s / 60) + '분 전';
  return Math.floor(s / 3600) + '시간 전';
}
