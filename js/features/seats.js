// 좌석 배치 편집: 끌어 놓기(마우스·터치·펜) 또는 눌러서 고르기 → 놓을 칸 누르기. 통로 칸 지정, 크기 조절, 자동 배치, 학급별 저장.
import { store } from '../store.js';
import { call } from '../api.js';
import { h, icon, mount, loading, errorBox, toast, busy, confirmBox, personName } from '../ui.js';

export function seatEditorView(ctx, classId) {
  const box = h('div', null, loading());
  ctx.shell('/home', h('section', { class: 'page' },
    h('a', { href: '#/class/' + encodeURIComponent(classId), class: 'back', onclick: (e) => { if (!leaveOk()) e.preventDefault(); } }, icon('back', 18), '학급으로'),
    box));
  const load = async () => {
    mount(box, loading());
    try {
      const d = await call('roster.get', { class_id: classId, reveal: !store.state.protect }, { retries: 2 });
      editor(box, d);
    } catch (e) { mount(box, errorBox(e, load)); }
  };
  load();
}

let dirtyFlag = false;
export const seatsDirty = () => dirtyFlag;
function leaveOk() { return !dirtyFlag || window.confirm('저장하지 않은 좌석 변경이 있습니다. 나갈까요?'); }
window.addEventListener('beforeunload', (e) => { if (dirtyFlag) { e.preventDefault(); e.returnValue = ''; } });
window.addEventListener('hashchange', () => { if (!/\/seats$/.test(location.hash)) dirtyFlag = false; });

function editor(box, d) {
  const c = d.class;
  const S = {
    cols: c.layout.cols || 6,
    rows: c.layout.rows || 5,
    blocked: new Set(c.layout.blocked || []),
    pos: new Map(),               // code -> "r:c" | null
    mode: 'move',                 // move | aisle
    selected: null,
    history: []
  };
  const students = d.students.map((s) => ({ code: s.code, name: s.name || '' }));
  const byCode = new Map(students.map((s) => [s.code, s]));
  d.students.forEach((s) => {
    const k = s.seat_row && s.seat_col ? s.seat_row + ':' + s.seat_col : null;
    S.pos.set(s.code, k && s.seat_row <= S.rows && s.seat_col <= S.cols && !S.blocked.has(k) ? k : null);
  });
  // 겹친 좌석 정리(먼저 온 학생 우선)
  const seen = new Set();
  for (const [code, k] of S.pos) { if (k && seen.has(k)) S.pos.set(code, null); else if (k) seen.add(k); }

  const label = (s) => (d.revealed && !store.state.protect ? personName(s.name, s.code) : s.code);
  const occupant = () => { const m = new Map(); for (const [code, k] of S.pos) if (k) m.set(k, code); return m; };
  const snapshot = () => JSON.stringify({ cols: S.cols, rows: S.rows, blocked: [...S.blocked], pos: [...S.pos] });
  const saved = { v: snapshot() };
  const push = () => { S.history.push(snapshot()); if (S.history.length > 50) S.history.shift(); };
  const restore = (snap) => { const o = JSON.parse(snap); S.cols = o.cols; S.rows = o.rows; S.blocked = new Set(o.blocked); S.pos = new Map(o.pos); };

  const status = h('span', { class: 'save-state', role: 'status', 'aria-live': 'polite' });
  const saveBtn = h('button', { class: 'btn primary' }, icon('check', 18), '배치 저장');
  const undoBtn = h('button', { class: 'btn sm', onclick: () => { if (!S.history.length) return; restore(S.history.pop()); S.selected = null; render(); } }, '되돌리기');
  const gridBox = h('div', { class: 'seat-scroll' });
  const tray = h('div', { class: 'tray', 'data-tray': '1' });
  const modeBtns = {
    move: h('button', { class: 'seg', 'aria-pressed': 'true', onclick: () => setMode('move') }, '학생 옮기기'),
    aisle: h('button', { class: 'seg', 'aria-pressed': 'false', onclick: () => setMode('aisle') }, '통로 지정')
  };
  const hint = h('p', { class: 'hint editor-hint' });
  function setMode(m) { S.mode = m; S.selected = null; render(); }

  function stepper(labelText, key, min, max) {
    const out = h('output', { class: 'step-val', 'aria-live': 'polite' });
    const change = (delta) => {
      const v = S[key] + delta;
      if (v < min || v > max) return;
      push();
      S[key] = v;
      for (const b of [...S.blocked]) { const [r, cc] = b.split(':').map(Number); if (r > S.rows || cc > S.cols) S.blocked.delete(b); }
      for (const [code, k] of S.pos) if (k) { const [r, cc] = k.split(':').map(Number); if (r > S.rows || cc > S.cols) S.pos.set(code, null); }
      render();
    };
    const el = h('div', { class: 'stepper', role: 'group', 'aria-label': labelText },
      h('span', { class: 'tool-label', text: labelText }),
      h('button', { class: 'btn sm step', 'aria-label': labelText + ' 줄이기', onclick: () => change(-1) }, '−'),
      out,
      h('button', { class: 'btn sm step', 'aria-label': labelText + ' 늘리기', onclick: () => change(1) }, '+'));
    el._out = out;
    return el;
  }
  const colStep = stepper('열', 'cols', 1, 12);
  const rowStep = stepper('행', 'rows', 1, 12);

  function freeCells() {
    const occ = occupant();
    const out = [];
    for (let r = 1; r <= S.rows; r++) for (let cc = 1; cc <= S.cols; cc++) { const k = r + ':' + cc; if (!S.blocked.has(k) && !occ.has(k)) out.push(k); }
    return out;
  }
  function seatCount() { return S.rows * S.cols - S.blocked.size; }

  function autoFill(shuffle) {
    const cells = [];
    for (let r = 1; r <= S.rows; r++) for (let cc = 1; cc <= S.cols; cc++) { const k = r + ':' + cc; if (!S.blocked.has(k)) cells.push(k); }
    const list = students.slice();
    if (shuffle) {
      const rnd = new Uint32Array(list.length);
      crypto.getRandomValues(rnd);
      for (let i = list.length - 1; i > 0; i--) { const j = rnd[i] % (i + 1); [list[i], list[j]] = [list[j], list[i]]; }
    } else {
      list.sort((a, b) => (label(a) < label(b) ? -1 : label(a) > label(b) ? 1 : 0));
    }
    push();
    S.pos = new Map(list.map((s, i) => [s.code, cells[i] || null]));
    S.selected = null;
    render();
    const over = list.length - cells.length;
    if (over > 0) toast(`자리가 ${over}개 모자라 ${over}명은 미지정으로 남았습니다.`, 'error');
  }

  /** 학생을 칸으로(빈칸이면 이동, 차 있으면 자리 바꾸기). target null = 미지정으로 */
  function moveTo(code, target) {
    const from = S.pos.get(code) || null;
    if (from === target) return;
    if (target && S.blocked.has(target)) return;
    push();
    const occ = occupant();
    const other = target ? occ.get(target) : null;
    S.pos.set(code, target);
    if (other) S.pos.set(other, from);
  }

  function onCell(k) {
    const occ = occupant();
    if (S.mode === 'aisle') {
      push();
      if (S.blocked.has(k)) S.blocked.delete(k);
      else { S.blocked.add(k); const o = occ.get(k); if (o) S.pos.set(o, null); }
      render();
      return;
    }
    const here = occ.get(k);
    if (S.selected) {
      if (S.selected === here) { S.selected = null; render(); return; }
      if (S.blocked.has(k)) { toast('통로 칸에는 앉힐 수 없습니다.'); return; }
      moveTo(S.selected, k);
      S.selected = null;
      render();
      focusCell(k);
    } else if (here) {
      S.selected = here;
      render();
      focusCell(k);
    }
  }

  function focusCell(k) { const el = gridBox.querySelector(`[data-cell="${k}"]`); if (el) el.focus(); }

  // ---- 끌어 놓기(Pointer Events) ----
  let drag = null;
  function startDrag(e, code) {
    if (S.mode !== 'move' || e.button > 0) return;
    drag = { code, x: e.clientX, y: e.clientY, started: false, ghost: null, id: e.pointerId, src: e.currentTarget };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function moveDrag(e) {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.started) {
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
      drag.started = true;
      drag.ghost = h('div', { class: 'drag-ghost', 'aria-hidden': 'true', text: label(byCode.get(drag.code)) });
      document.body.appendChild(drag.ghost);
      drag.src.classList.add('dragging');
    }
    e.preventDefault();
    drag.ghost.style.transform = `translate(${e.clientX - 40}px, ${e.clientY - 26}px)`;
    const t = dropTarget(e);
    gridBox.querySelectorAll('.drop-over').forEach((el) => el.classList.remove('drop-over'));
    tray.classList.remove('drop-over');
    if (t) t.classList.add('drop-over');
  }
  function endDrag(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const d0 = drag;
    drag = null;
    if (d0.ghost) d0.ghost.remove();
    if (!d0.started) return;           // 누르기만 함 → click으로 처리
    d0.src.dataset.justDragged = '1';
    const t = dropTarget(e);
    if (t) {
      if (t.dataset.tray) moveTo(d0.code, null);
      else if (!S.blocked.has(t.dataset.cell)) moveTo(d0.code, t.dataset.cell);
    }
    S.selected = null;
    render();
  }
  function dropTarget(e) {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    return el ? el.closest('[data-cell], [data-tray]') : null;
  }
  function bindDrag(el, code) {
    el.addEventListener('pointerdown', (e) => startDrag(e, code));
    el.addEventListener('pointermove', moveDrag);
    el.addEventListener('pointerup', endDrag);
    el.addEventListener('pointercancel', endDrag);
  }

  // ---- 키보드: 칸 사이 방향키 이동 ----
  function onGridKey(e) {
    const k = e.target.dataset && e.target.dataset.cell;
    if (!k) return;
    let [r, cc] = k.split(':').map(Number);
    if (e.key === 'ArrowLeft') cc--; else if (e.key === 'ArrowRight') cc++; else if (e.key === 'ArrowUp') r--; else if (e.key === 'ArrowDown') r++;
    else if (e.key === 'Escape') { S.selected = null; render(); return; } else return;
    e.preventDefault();
    if (r >= 1 && r <= S.rows && cc >= 1 && cc <= S.cols) focusCell(r + ':' + cc);
  }

  function render() {
    const occ = occupant();
    colStep._out.textContent = S.cols;
    rowStep._out.textContent = S.rows;
    modeBtns.move.setAttribute('aria-pressed', String(S.mode === 'move'));
    modeBtns.aisle.setAttribute('aria-pressed', String(S.mode === 'aisle'));
    hint.textContent = S.mode === 'aisle'
      ? '칸을 누르면 통로(자리 없음)로 바뀌고, 다시 누르면 자리로 돌아옵니다.'
      : S.selected ? `${label(byCode.get(S.selected))} 선택됨 — 놓을 칸을 누르세요. 다른 학생 칸이면 자리를 바꿉니다. 아래 ‘좌석 미지정’을 누르면 자리에서 뺍니다.`
        : '학생을 끌어서 놓거나, 학생을 누른 뒤 놓을 칸을 누르세요.';
    const grid = h('div', { class: 'seat-grid edit' + (S.mode === 'aisle' ? ' aisle-mode' : ''), role: 'grid', 'aria-label': `좌석 ${S.cols}열 ${S.rows}행`,
      style: { gridTemplateColumns: `repeat(${S.cols}, minmax(56px, 1fr))` }, onkeydown: onGridKey });
    for (let r = 1; r <= S.rows; r++) {
      for (let cc = 1; cc <= S.cols; cc++) {
        const k = r + ':' + cc;
        const code = occ.get(k);
        const blocked = S.blocked.has(k);
        const s = code ? byCode.get(code) : null;
        const cell = h('button', {
          type: 'button', class: 'seat cell' + (blocked ? ' aisle' : '') + (s ? ' filled' : ' vacant') + (code && code === S.selected ? ' selected' : ''),
          'data-cell': k, 'aria-pressed': code && code === S.selected ? 'true' : null,
          'aria-label': `${r}행 ${cc}열 ` + (blocked ? '통로' : s ? label(s) : '빈자리'),
          onclick: (e) => { if (e.currentTarget.dataset.justDragged) { delete e.currentTarget.dataset.justDragged; return; } onCell(k); }
        }, blocked ? h('span', { class: 'aisle-label', text: '통로' }) : s ? [h('span', { class: 'sensitive', text: label(s) }), d.revealed && !store.state.protect ? h('small', { class: 'seat-code', text: s.code }) : null] : h('span', { class: 'cell-pos', text: r + '-' + cc }));
        if (s) bindDrag(cell, code);
        grid.appendChild(cell);
      }
    }
    mount(gridBox, grid);
    const unseated = students.filter((s) => !S.pos.get(s.code));
    mount(tray,
      h('div', { class: 'tray-head' }, h('strong', { text: '좌석 미지정 ' + unseated.length + '명' }),
        S.selected && S.pos.get(S.selected) ? h('button', { class: 'btn sm', onclick: () => { moveTo(S.selected, null); S.selected = null; render(); } }, '선택한 학생 빼기') : null),
      unseated.length ? h('div', { class: 'chips' }, unseated.map((s) => {
        const chip = h('button', { type: 'button', class: 'chip student-chip' + (S.selected === s.code ? ' selected' : ''), 'aria-pressed': S.selected === s.code ? 'true' : 'false',
          onclick: (e) => {
            if (e.currentTarget.dataset.justDragged) { delete e.currentTarget.dataset.justDragged; return; }
            if (S.mode !== 'move') setMode('move');
            S.selected = S.selected === s.code ? null : s.code; render();
          } }, h('span', { class: 'sensitive', text: label(s) }));
        bindDrag(chip, s.code);
        return chip;
      })) : h('p', { class: 'muted small', text: '모든 학생이 자리에 앉았습니다.' }));
    const dirty = snapshot() !== saved.v;
    dirtyFlag = dirty;
    status.textContent = dirty ? '저장 안 된 변경 있음' : '저장됨';
    status.className = 'save-state' + (dirty ? ' dirty' : '');
    saveBtn.disabled = !dirty;
    undoBtn.disabled = !S.history.length;
    summary.textContent = `자리 ${seatCount()}개 · 학생 ${students.length}명 · 배치 ${students.length - unseated.length}명` + (seatCount() < students.length ? ' — 자리가 부족합니다' : '');
  }
  const summary = h('span', { class: 'muted small' });
  tray.addEventListener('click', (e) => {
    if (e.target === tray && S.selected && S.pos.get(S.selected)) { moveTo(S.selected, null); S.selected = null; render(); }
  });

  saveBtn.onclick = () => busy(saveBtn, async () => {
    const seats = students.map((s) => { const k = S.pos.get(s.code); const [r, cc] = k ? k.split(':').map(Number) : [0, 0]; return { code: s.code, row: r, col: cc }; });
    const r = await call('seats.save', { class_id: c.class_id, cols: S.cols, rows: S.rows, blocked: [...S.blocked], seats }, { timeout: 60000 });
    saved.v = snapshot();
    S.history = [];
    toast(`좌석을 저장했습니다(배치 ${r.placed}/${r.total}명).`);
    render();
  });

  mount(box,
    h('div', { class: 'page-head' },
      h('div', null, h('p', { class: 'eyebrow', text: (c.subject_name || '') + ' · 좌석 편집' }), h('h1', { class: 'page-title', text: c.title })),
      h('div', { class: 'row-actions' }, status, saveBtn)),
    h('div', { class: 'card editor-tools' },
      h('div', { class: 'tool-row' },
        h('div', { class: 'segmented', role: 'group', 'aria-label': '편집 방식' }, modeBtns.move, modeBtns.aisle),
        colStep, rowStep),
      h('div', { class: 'tool-row' },
        h('span', { class: 'tool-label', text: '자동' }),
        h('button', { class: 'btn sm', onclick: () => autoFill(false) }, d.revealed && !store.state.protect ? '이름순 채우기' : '코드순 채우기'),
        h('button', { class: 'btn sm', onclick: () => autoFill(true) }, '무작위 섞기'),
        h('button', { class: 'btn sm', onclick: async () => {
          if (await confirmBox('모두 비우기', '모든 학생을 좌석 미지정으로 옮깁니다. 저장 전에는 되돌릴 수 있습니다.', '비우기')) {
            push(); for (const code of S.pos.keys()) S.pos.set(code, null); S.selected = null; render();
          } } }, '모두 비우기'),
        h('button', { class: 'btn sm', onclick: () => { if (!freeCells().length) return; push(); const free = freeCells(); students.filter((s) => !S.pos.get(s.code)).forEach((s) => { const k = free.shift(); if (k) S.pos.set(s.code, k); }); render(); } }, '미지정 학생 빈자리에'),
        undoBtn),
      hint),
    h('div', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: '좌석' }), summary),
      h('div', { class: 'board-label', text: '칠판(앞)' }),
      gridBox,
      tray),
    h('p', { class: 'hint', text: store.state.protect ? '코드명 보호 중입니다. 위쪽 ‘코드명 보호’를 눌러 실명으로 보며 배치할 수 있습니다(열람 기록이 남습니다).' : '실명 보기 중입니다. 화면 공유 전에 코드명 보호를 다시 켜 주세요.' }));
  render();
}
