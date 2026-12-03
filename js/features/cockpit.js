// 수업 콕핏: 학급 학생을 좌석대로 보여 주고, 교사 관찰을 신호등(초록·노랑·빨강)으로 바로 기록한다.
// 기록은 먼저 화면에 반영하고(낙관적), 재전송 대기함으로 보낸다. 다른 교사의 기록은 5초마다 받아 온다.
import { store } from '../store.js';
import { call, swr } from '../api.js';
import { go, resolve } from '../router.js';
import { setRefresher } from '../sync.js';
import { enqueue, cancel, hasCe, onOutbox, flush } from '../outbox.js';
import { h, icon, mount, loading, empty, errorBox, badge, nameEl, personName, toast, dialog, confirmBox, busy } from '../ui.js';

const SIG = {
  G: { label: '이해', long: '이해함 · 혼자 진행', glyph: '●' },
  Y: { label: '확인', long: '확인 필요 · 살펴보기', glyph: '▲' },
  R: { label: '지원', long: '지원 필요 · 바로 도움', glyph: '■' }
};
const METHODS = ['1:1 설명', '힌트 제공', '교구 활용', '짝 도움', '기타'];
const POLL_MS = 5000;

export function sigPill(sig, small) {
  if (!sig) return h('span', { class: 'sig none' + (small ? ' sm' : '') }, h('span', { class: 'sig-glyph', 'aria-hidden': 'true', text: '○' }), h('span', { text: '미관찰' }));
  const s = SIG[sig];
  return h('span', { class: 'sig sig-' + sig + (small ? ' sm' : '') }, h('span', { class: 'sig-glyph', 'aria-hidden': 'true', text: s.glyph }), h('span', { text: s.label }));
}
const hhmm = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d); };
const mmss = (sec) => { sec = Math.max(0, Math.floor(sec)); const m = Math.floor(sec / 60), s = sec % 60; return m + ':' + String(s).padStart(2, '0'); };
const newCe = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2, 12));

// ------------------------------------------------------------------ 목록
export function cockpitListView(ctx) {
  const box = h('div', null, loading());
  ctx.shell('/cockpit', h('section', { class: 'page' },
    h('div', { class: 'page-head' }, h('div', null, h('p', { class: 'eyebrow', text: '수업 콕핏' }), h('h1', { class: 'page-title', text: '수업할 학급을 고르세요' }))),
    box));
  const load = async () => {
    try {
      await swr([['home', {}], ['session.live', {}]], ([home, live]) => {
        const liveBy = {};
        live.forEach((s) => { liveBy[s.class_id] = s; });
        if (!home.classes.length) { mount(box, empty('담당 학급이 없습니다', '학급 구성원으로 등록되면 여기에 나타납니다.')); return; }
        mount(box, h('div', { class: 'grid cards' }, home.classes.map((c) => {
          const lv = liveBy[c.class_id];
          return h('a', { class: 'card class-card ck-class' + (lv ? ' live' : ''), href: '#/cockpit/' + encodeURIComponent(c.class_id) },
            h('div', { class: 'class-card-top' }, badge(c.subject_name || '과목', 'subject'), lv ? badge('진행 중', 'live') : null),
            h('h3', { text: c.title }),
            h('p', { class: 'muted', text: '학생 ' + (c.student_count || 0) + '명' }),
            h('span', { class: 'btn ' + (lv ? '' : 'primary') + ' block' }, icon('cockpit', 18), lv ? '참여하기' : '수업 시작'));
        })));
      });
    } catch (e) { mount(box, errorBox(e, load)); }
  };
  setRefresher(load);
  load();
}

// ------------------------------------------------------------------ 콕핏
export function cockpitView(ctx, classId) {
  const root = h('section', { class: 'page cockpit' }, loading('수업을 여는 중…'));
  ctx.shell('/cockpit', root);
  const alive = () => document.contains(root);

  let S = null;                 // 서버 상태
  let skew = 0;                 // 서버 시각 - 기기 시각
  const local = new Map();      // ce → 아직 서버에 반영되지 않은(또는 수정 중인) 내 기록
  const localVoid = new Set();  // 취소 대기 중인 ce
  let pollTimer = null, clock = null, undoBar = null, undoTimer = null;
  let polling = false;

  const els = {};

  // ---- 데이터 ----
  function merged() {
    const out = [];
    const seen = new Set();
    (S.obs || []).forEach((o) => {
      seen.add(o.ce);
      const l = local.get(o.ce);
      out.push(l && hasCe(o.ce) ? { ...o, ...l, id: o.id } : o);
    });
    local.forEach((l, ce) => { if (!seen.has(ce)) out.push(l); });
    return out.map((o) => (localVoid.has(o.ce) ? { ...o, v: true } : o)).filter((o) => !o.v)
      .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  }
  function latestBy(list) { const m = {}; list.forEach((o) => { m[o.code] = o; }); return m; }
  function tidy() {
    const server = new Map((S.obs || []).map((o) => [o.ce, o]));
    local.forEach((l, ce) => { if (server.has(ce) && !hasCe(ce)) local.delete(ce); });
    localVoid.forEach((ce) => { const o = server.get(ce); if ((o && o.v) || (!o && !local.has(ce) && !hasCe(ce))) localVoid.delete(ce); });
  }
  const studentsByCode = () => { const m = {}; S.students.forEach((s) => { m[s.code] = s; }); return m; };
  const nameOf = (code) => { const s = studentsByCode()[code]; return personName(S.revealed && s ? s.name : '', code); };
  const nowSrv = () => Date.now() + skew;
  const live = () => S.session.status === 'LIVE';

  // ---- 기록 ----
  function record(code, sig) {
    if (!live()) { toast('끝난 수업입니다', 'error'); return null; }
    const ce = newCe();
    const at = new Date(nowSrv()).toISOString();
    const started = Date.parse(S.session.started_at) || nowSrv();
    const o = { id: '', ce, code, sig, tags: [], memo: '', ph: S.session.current_phase, el: Math.round((nowSrv() - started) / 1000),
      cs: sig === 'R' ? 'OPEN' : '', cbMe: false, cbRole: '', mine: true, v: false, at, up: at, pending: true };
    local.set(ce, o);
    enqueue('obs.upsert', { session_id: S.session.session_id, client_event_id: ce, student_code: code, signal: sig, tags: [], memo: '' });
    paint();
    showUndo(o);
    return o;
  }
  function updateObs(o, patch) {
    const base = local.get(o.ce) || o;
    const n = { ...base, ...patch, pending: true };
    local.set(o.ce, n);
    enqueue('obs.upsert', { session_id: S.session.session_id, client_event_id: o.ce, student_code: n.code, signal: n.sig, tags: n.tags, memo: n.memo });
    paint();
  }
  function undo(o) {
    if (cancel(o.ce)) local.delete(o.ce);
    else { localVoid.add(o.ce); enqueue('obs.void', { session_id: S.session.session_id, client_event_id: o.ce }); }
    hideUndo();
    paint();
    toast('기록을 취소했습니다');
  }

  // ---- 되돌리기 막대(5초) ----
  function showUndo(o) {
    hideUndo();
    undoBar = h('div', { class: 'undo-bar', role: 'status' },
      sigPill(o.sig, true), h('span', { class: 'undo-text sensitive', text: nameOf(o.code) }),
      o.sig !== 'G' ? h('button', { class: 'btn sm', onclick: () => { hideUndo(); tagSheet(o); } }, '태그') : null,
      h('button', { class: 'btn sm', onclick: () => undo(o) }, icon('undo', 16), '되돌리기'));
    document.body.appendChild(undoBar);
    undoTimer = setTimeout(hideUndo, 5000);
  }
  function hideUndo() { clearTimeout(undoTimer); if (undoBar) { undoBar.remove(); undoBar = null; } }

  // ---- 학생 시트(휴대폰: 좌석 누르기 → 큰 단추 3개) ----
  function studentSheet(code) {
    hideUndo();
    const list = merged().filter((o) => o.code === code).slice(-3).reverse();
    const body = h('div', { class: 'sheet-body' },
      h('div', { class: 'big-sigs', role: 'group', 'aria-label': '신호 고르기' }, ['G', 'Y', 'R'].map((k) =>
        h('button', { class: 'big-sig sig-' + k, type: 'button', 'data-sig': k, disabled: !live(), onclick: () => {
          const o = record(code, k);
          if (!o) return;
          if (k === 'G') d.close();
          else { d.close(); tagSheet(o); }
        } }, h('span', { class: 'big-glyph', 'aria-hidden': 'true', text: SIG[k].glyph }), h('strong', { text: SIG[k].label }), h('small', { text: SIG[k].long })))),
      list.length ? h('div', { class: 'sheet-recent' }, h('h3', { class: 'small muted', text: '최근 기록' }),
        h('ul', { class: 'list' }, list.map((o) => h('li', { class: 'list-row' },
          h('span', { class: 'row-left' }, sigPill(o.sig, true), h('span', { class: 'muted small', text: hhmm(o.at) + ' · ' + (o.mine ? '나' : o.ar || '교사') })),
          h('span', { class: 'small', text: (o.tags || []).join(' ') }))))) : null);
    const d = dialog({ title: nameOf(code), body, sheet: true });
    d.el.querySelector('h2').classList.add('sensitive');
  }

  // ---- 태그·메모(노랑·빨강 다음, 건너뛰어도 됨) ----
  function tagSheet(o) {
    const cur = new Set((local.get(o.ce) || o).tags || []);
    const memo = h('input', { type: 'text', maxlength: '200', placeholder: '짧은 메모(선택)', value: (local.get(o.ce) || o).memo || '', 'aria-label': '메모' });
    const chips = h('div', { class: 'tag-chips', role: 'group', 'aria-label': '태그' }, (S.tags || []).map((t) =>
      h('button', { class: 'tag-chip', type: 'button', 'aria-pressed': cur.has(t) ? 'true' : 'false', onclick: (e) => {
        if (cur.has(t)) cur.delete(t); else cur.add(t);
        e.currentTarget.setAttribute('aria-pressed', cur.has(t) ? 'true' : 'false');
      } }, t)));
    dialog({
      title: '태그 · ' + SIG[o.sig].label, sheet: true,
      body: h('div', null, h('p', { class: 'muted small sensitive', text: nameOf(o.code) + ' · 해당하는 것을 누르세요' }), chips, memo),
      actions: [
        { label: '건너뛰기' },
        { label: '저장', primary: true, onClick: async (close) => { updateObs(o, { tags: [...cur], memo: memo.value.trim().slice(0, 200) }); close(); } }
      ]
    });
  }

  // ---- 지원(레이더) ----
  async function claim(o, btn) {
    await busy(btn, async () => {
      await call('case.claim', { session_id: S.session.session_id, client_event_id: o.ce });
      toast('지원하러 간다고 알렸습니다');
      await poll(true);
    });
  }
  function resolveSheet(o) {
    let method = METHODS[0];
    const seg = h('div', { class: 'tag-chips', role: 'radiogroup', 'aria-label': '지원 방법' }, METHODS.map((m) =>
      h('button', { class: 'tag-chip', type: 'button', role: 'radio', 'aria-checked': m === method ? 'true' : 'false', onclick: (e) => {
        method = m; seg.querySelectorAll('.tag-chip').forEach((b) => b.setAttribute('aria-checked', b === e.currentTarget ? 'true' : 'false'));
      } }, m)));
    dialog({
      title: '지원 완료', sheet: true,
      body: h('div', null, h('p', { class: 'muted small sensitive', text: nameOf(o.code) + ' · 어떻게 도왔나요?' }), seg),
      actions: [{ label: '취소' }, { label: '완료', primary: true, onClick: async (close) => {
        await call('case.resolve', { session_id: S.session.session_id, client_event_id: o.ce, support_method: method });
        close(); toast('지원 완료로 기록했습니다'); await poll(true);
      } }]
    });
  }

  // ---- 구간 ----
  async function nextPhase(btn) {
    const ph = S.session.phases;
    const i = ph.findIndex((p) => p.key === S.session.current_phase);
    if (i >= ph.length - 1) { wrapUp(); return; }
    await busy(btn, async () => {
      const r = await call('session.setPhase', { session_id: S.session.session_id, phase: ph[i + 1].key });
      S.session = r.session; S.rev = r.rev;
      paint();
    });
  }

  // ---- 3분 마무리 ----
  async function wrapUp() {
    hideUndo();
    await poll(true).catch(() => {});
    const list = merged();
    const last = latestBy(list);
    const open = list.filter((o) => o.sig === 'R' && o.cs !== 'RESOLVED' && last[o.code] === o);
    const unobs = S.students.filter((s) => !last[s.code]);
    const cnt = { G: 0, Y: 0, R: 0 };
    Object.values(last).forEach((o) => { cnt[o.sig]++; });
    const tagCnt = {};
    list.forEach((o) => (o.tags || []).forEach((t) => { tagCnt[t] = (tagCnt[t] || 0) + 1; }));
    const topTags = Object.entries(tagCnt).sort((a, b) => b[1] - a[1]).slice(0, 5);
    const ta = h('textarea', { rows: '3', maxlength: '500', placeholder: '예) C-07 분수 크기 비교 — 다음 시간 도입 3분 1:1 확인', 'aria-label': '다음 지원 1가지' });
    const refl = h('div', { class: 'small muted', text: '불러오는 중…' });
    call('reflect.list', { session_id: S.session.session_id }).then((rs) => {
      mount(refl, rs.length ? h('ul', { class: 'list' }, rs.map((r) => h('li', { class: 'list-row' }, h('span', { text: r.body }), badge(r.mine ? '나' : r.role)))) : '아직 남긴 내용이 없습니다');
    }).catch(() => mount(refl, '불러오지 못했습니다'));
    dialog({
      title: '3분 마무리', wide: true,
      body: h('div', { class: 'wrap' },
        h('div', { class: 'stat-row' },
          h('div', { class: 'stat sig-stat G' }, h('strong', { text: String(cnt.G) }), h('span', null, '● 이해')),
          h('div', { class: 'stat sig-stat Y' }, h('strong', { text: String(cnt.Y) }), h('span', null, '▲ 확인')),
          h('div', { class: 'stat sig-stat R' }, h('strong', { text: String(cnt.R) }), h('span', null, '■ 지원')),
          h('div', { class: 'stat' + (unobs.length ? ' bad' : '') }, h('strong', { text: String(unobs.length) }), h('span', null, '○ 미관찰'))),
        h('h3', { class: 'wrap-h', text: '아직 끝나지 않은 지원 ' + open.length + '건' }),
        open.length ? h('ul', { class: 'list' }, open.map((o) => h('li', { class: 'list-row' },
          h('span', { class: 'row-left' }, sigPill('R', true), h('span', { class: 'sensitive', text: nameOf(o.code) })),
          h('span', { class: 'small muted', text: (o.tags || []).join(' ') || (o.cs === 'CLAIMED' ? '가는 중' : '대기') })))) : h('p', { class: 'muted small', text: '모두 지원했습니다.' }),
        h('h3', { class: 'wrap-h', text: '한 번도 관찰하지 않은 학생 ' + unobs.length + '명' }),
        unobs.length ? h('div', { class: 'chips' }, unobs.map((s) => h('span', { class: 'chip sensitive', text: nameOf(s.code) }))) : h('p', { class: 'muted small', text: '모든 학생을 한 번 이상 관찰했습니다.' }),
        h('h3', { class: 'wrap-h', text: '많이 나온 태그' }),
        topTags.length ? h('div', { class: 'chips' }, topTags.map(([t, n]) => h('span', { class: 'chip' }, t + ' ' + n))) : h('p', { class: 'muted small', text: '태그 기록이 없습니다.' }),
        h('h3', { class: 'wrap-h', text: '다음 차시 지원 1가지' }),
        ta,
        h('div', { class: 'row-actions left', style: { marginTop: '8px' } }, (() => {
          const b = h('button', { class: 'btn sm', type: 'button' }, '남기기');
          b.onclick = () => busy(b, async () => {
            if (!ta.value.trim()) { toast('내용을 입력해 주세요', 'error'); return; }
            await call('reflect.save', { session_id: S.session.session_id, body: ta.value.trim() });
            ta.value = ''; toast('남겼습니다');
            const rs = await call('reflect.list', { session_id: S.session.session_id });
            mount(refl, h('ul', { class: 'list' }, rs.map((r) => h('li', { class: 'list-row' }, h('span', { text: r.body }), badge(r.mine ? '나' : r.role)))));
          });
          return b;
        })()),
        refl),
      actions: [
        { label: '계속 수업' },
        { label: '수업 종료', danger: true, onClick: async (close) => {
          if (ta.value.trim()) await call('reflect.save', { session_id: S.session.session_id, body: ta.value.trim() });
          if (!(await confirmBox('수업 종료', '수업을 종료할까요? 함께 들어온 교사의 화면도 종료됩니다.', '종료', true))) return;
          await flush();
          const r = await call('session.end', { session_id: S.session.session_id });
          S.session = r.session; S.rev = r.rev;
          close(); toast('수업을 종료했습니다');
          go('/class/' + encodeURIComponent(classId));
        } }
      ]
    });
  }

  // ---- 그리기 ----
  function build() {
    const c = S.class || { title: '', layout: { cols: 6, rows: 5, blocked: [] } };
    els.phase = h('div', { class: 'phase-bar', role: 'group', 'aria-label': '수업 구간' });
    els.timer = h('span', { class: 'ck-timer', 'aria-live': 'off' });
    els.next = h('button', { class: 'btn primary', type: 'button', onclick: (e) => nextPhase(e.currentTarget) });
    els.counts = h('div', { class: 'ck-counts', role: 'status', 'aria-live': 'polite' });
    els.grid = h('div', { class: 'seat-grid ck-grid', role: 'list', 'aria-label': '좌석별 신호' });
    els.unseated = h('div', { class: 'ck-unseated' });
    els.radar = h('div', { class: 'ck-radar', id: 'radar' });
    els.feed = h('ul', { class: 'list ck-feed' });
    els.banner = h('div');
    const toggle = h('button', { class: 'btn sm', type: 'button', onclick: () => { store.set({ protect: !store.state.protect }); toast(store.state.protect ? '코드명 보호' : '실명 보기 — 열람 기록이 남습니다'); resolve(); } },
      icon(store.state.protect ? 'eye' : 'shield', 16), store.state.protect ? '이름 보기' : '코드명으로');
    mount(root,
      h('div', { class: 'ck-head' },
        h('div', { class: 'ck-title' },
          h('a', { href: '#/class/' + encodeURIComponent(classId), class: 'back' }, icon('back', 18), '학급'),
          h('h1', { class: 'page-title' }, c.title, h('span', { class: 'live-dot', 'aria-hidden': 'true' })),
          h('p', { class: 'muted small', text: (c.subject_name || '') + ' · 내 역할 ' + (S.my_role || '교사') + (S.joined ? ' · 진행 중인 수업에 참여' : '') })),
        h('div', { class: 'ck-actions' }, toggle,
          h('button', { class: 'btn', type: 'button', onclick: wrapUp }, icon('flag', 18), '3분 마무리'))),
      els.banner,
      h('div', { class: 'card ck-phase-card' }, els.phase, h('div', { class: 'ck-phase-side' }, els.timer, els.next)),
      els.counts,
      h('div', { class: 'ck-layout' },
        h('div', { class: 'card ck-seats' },
          h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: '좌석' }),
            h('span', { class: 'muted small ck-hint', text: '좌석을 누르면 큰 단추가 열립니다' })),
          h('div', { class: 'board-label', text: '칠판' }),
          h('div', { class: 'seat-scroll' }, els.grid),
          els.unseated),
        h('div', { class: 'ck-side' },
          h('div', { class: 'card' }, h('h2', { class: 'card-title', text: '지원 레이더' }), els.radar),
          h('div', { class: 'card' }, h('h2', { class: 'card-title', text: '최근 기록' }), els.feed))));
    const cols = (c.layout && c.layout.cols) || 6;
    els.grid.style.gridTemplateColumns = `repeat(${cols}, minmax(var(--ck-seat-min), 1fr))`;
  }

  function seatEl(s, last, r, col) {
    const o = last[s.code];
    const open = o && o.sig === 'R' && o.cs !== 'RESOLVED';
    const label = personName(S.revealed ? s.name : '', s.code);
    const main = h('button', { class: 'ck-seat-main', type: 'button', 'data-code': s.code, onclick: () => studentSheet(s.code),
      'aria-label': label + ', ' + (o ? SIG[o.sig].long : '미관찰') + (o && o.pending ? ', 보내는 중' : '') },
    h('span', { class: 'ck-name sensitive', text: label }),
    sigPill(o ? o.sig : '', true),
    open ? h('span', { class: 'ck-case', text: o.cs === 'CLAIMED' ? (o.cbMe ? '내가 감' : '가는 중') : '도움 대기' }) : null,
    o && o.pending ? h('span', { class: 'ck-pending', title: '보내는 중', 'aria-hidden': 'true' }) : null);
    const quick = h('div', { class: 'ck-quick', role: 'group', 'aria-label': label + ' 바로 기록' }, ['G', 'Y', 'R'].map((k) =>
      h('button', { class: 'q sig-' + k, type: 'button', title: SIG[k].long, 'aria-label': label + ' ' + SIG[k].label, disabled: !live(), onclick: () => record(s.code, k) },
        h('span', { 'aria-hidden': 'true', text: SIG[k].glyph }))));
    return h('div', { class: 'seat ck-seat' + (o ? ' has sig-' + o.sig : ' unobs') + (open ? ' open' : ''), role: 'listitem', title: r ? r + '행 ' + col + '열' : '' }, main, quick);
  }

  function paint() {
    if (!S || !alive()) return;
    tidy();
    const list = merged();
    const last = latestBy(list);
    const focusCode = document.activeElement && document.activeElement.closest && document.activeElement.closest('.ck-seat') ? (document.activeElement.dataset.code || document.activeElement.closest('.ck-seat').querySelector('[data-code]').dataset.code) : null;
    const focusCls = document.activeElement ? document.activeElement.className : '';

    // 배너
    mount(els.banner, live() ? null : h('div', { class: 'notice warn ck-ended', role: 'status' }, '수업이 종료되었습니다. 기록은 저장되어 있습니다. ',
      h('a', { href: '#/class/' + encodeURIComponent(classId) }, '학급으로')));

    // 구간
    const ph = S.session.phases || [];
    const ci = Math.max(0, ph.findIndex((p) => p.key === S.session.current_phase));
    mount(els.phase, ph.map((p, i) => h('span', { class: 'phase' + (i === ci ? ' current' : i < ci ? ' done' : ''), 'aria-current': i === ci ? 'step' : null },
      h('span', { class: 'phase-no', text: String(i + 1) }), h('span', { class: 'phase-label', text: p.label }), h('small', { class: 'phase-min', text: p.min + '분' }))));
    els.next.replaceChildren(icon(ci >= ph.length - 1 ? 'flag' : 'next', 18), h('span', { text: ci >= ph.length - 1 ? '3분 마무리' : '다음: ' + ph[ci + 1].label }));
    els.next.disabled = !live();
    tickClock();

    // 집계
    const cnt = { G: 0, Y: 0, R: 0 };
    Object.values(last).forEach((o) => { cnt[o.sig]++; });
    const un = S.students.filter((s) => !last[s.code]).length;
    const openN = list.filter((o) => o.sig === 'R' && o.cs !== 'RESOLVED' && last[o.code] === o).length;
    mount(els.counts,
      h('span', { class: 'cnt sig-G' }, h('b', { 'aria-hidden': 'true', text: '●' }), '이해 ', h('strong', { text: String(cnt.G) })),
      h('span', { class: 'cnt sig-Y' }, h('b', { 'aria-hidden': 'true', text: '▲' }), '확인 ', h('strong', { text: String(cnt.Y) })),
      h('span', { class: 'cnt sig-R' }, h('b', { 'aria-hidden': 'true', text: '■' }), '지원 ', h('strong', { text: String(cnt.R) })),
      h('span', { class: 'cnt none' }, h('b', { 'aria-hidden': 'true', text: '○' }), '미관찰 ', h('strong', { text: String(un) })),
      openN ? h('a', { class: 'cnt alert', href: '#radar', onclick: (e) => { e.preventDefault(); els.radar.scrollIntoView({ behavior: 'smooth', block: 'center' }); } }, '도움 대기 ', h('strong', { text: String(openN) })) : null);

    // 좌석
    const c = S.class || {};
    const cols = (c.layout && c.layout.cols) || 6, rows = (c.layout && c.layout.rows) || 5;
    const blocked = new Set((c.layout && c.layout.blocked) || []);
    const seatMap = {}, unseated = [];
    S.students.forEach((s) => {
      const k = s.seat_row + ':' + s.seat_col;
      if (s.seat_row >= 1 && s.seat_row <= rows && s.seat_col >= 1 && s.seat_col <= cols && !seatMap[k] && !blocked.has(k)) seatMap[k] = s; else unseated.push(s);
    });
    const cells = [];
    for (let r = 1; r <= rows; r++) for (let col = 1; col <= cols; col++) {
      const k = r + ':' + col, s = seatMap[k];
      if (blocked.has(k)) cells.push(h('div', { class: 'seat aisle', role: 'listitem', 'aria-label': '통로' }));
      else if (s) cells.push(seatEl(s, last, r, col));
      else cells.push(h('div', { class: 'seat vacant', role: 'listitem', 'aria-label': '빈자리' }));
    }
    els.grid.replaceChildren(...cells);
    mount(els.unseated, unseated.length ? [h('h3', { class: 'small muted', text: '좌석 미지정' }), h('div', { class: 'seat-grid ck-grid loose' }, unseated.map((s) => seatEl(s, last, 0, 0)))] : null);
    if (!S.students.length) mount(els.unseated, empty('학급에 학생이 없습니다', '관리 → 학급 → 구성원에서 등록합니다.'));
    if (focusCode) {
      const seat = root.querySelector('.ck-seat-main[data-code="' + CSS.escape(focusCode) + '"]');
      const target = seat && (focusCls.includes('q ') ? seat.parentElement.querySelector('.q.' + focusCls.split(' ').find((x) => x.startsWith('sig-'))) : seat);
      if (target) target.focus({ preventScroll: true });
    }

    // 레이더
    const cases = list.filter((o) => o.sig === 'R' && o.cs !== 'RESOLVED' && last[o.code] === o)
      .sort((a, b) => ((a.cs === 'OPEN' ? 0 : 1) - (b.cs === 'OPEN' ? 0 : 1)) || (a.at < b.at ? -1 : 1));
    mount(els.radar, cases.length ? h('ul', { class: 'list' }, cases.map((o) => {
      const btn = o.pending ? h('span', { class: 'small muted', text: '보내는 중…' })
        : o.cs === 'OPEN' ? h('button', { class: 'btn sm primary', type: 'button', onclick: (e) => claim(o, e.currentTarget) }, '내가 갈게')
          : h('button', { class: 'btn sm', type: 'button', onclick: () => resolveSheet(o) }, icon('check', 16), '지원 완료');
      return h('li', { class: 'list-row radar-row' + (o.cs === 'OPEN' ? ' open' : '') },
        h('div', { class: 'radar-main' },
          h('div', { class: 'row-left' }, sigPill('R', true), h('strong', { class: 'sensitive', text: nameOf(o.code) })),
          h('div', { class: 'small muted' }, hhmm(o.at) + ' · ' + (o.cs === 'CLAIMED' ? (o.cbMe ? '내가 가는 중' : o.cbRole + ' 가는 중') : '도움 대기') + ((o.tags || []).length ? ' · ' + o.tags.join(' ') : ''),
            o.memo ? h('span', { class: 'sensitive', text: ' · ' + o.memo }) : null)),
        btn);
    })) : h('p', { class: 'muted small ck-empty', text: '지원이 필요한 학생이 없습니다.' }));

    // 피드
    const recent = list.slice(-12).reverse();
    mount(els.feed, recent.length ? recent.map((o) => h('li', { class: 'list-row feed-row' },
      h('div', { class: 'row-left' }, h('span', { class: 'feed-time', text: hhmm(o.at) }), sigPill(o.sig, true), h('span', { class: 'sensitive feed-name', text: nameOf(o.code) })),
      h('span', { class: 'small muted feed-meta' }, (o.tags || []).join(' '), ' ', o.pending ? badge('보내는 중', 'st-pending') : badge(o.mine ? '나' : o.ar || '교사')))) : h('li', { class: 'muted small ck-empty', text: '아직 기록이 없습니다. 좌석을 눌러 시작하세요.' }));
  }

  function tickClock() {
    if (!S || !els.timer) return;
    const log = S.session.phase_log || [];
    const lastAt = Date.parse((log[log.length - 1] || {}).at || S.session.started_at) || nowSrv();
    const ph = (S.session.phases || []).find((p) => p.key === S.session.current_phase) || { min: 0 };
    const end = live() ? nowSrv() : Date.parse(S.session.ended_at) || nowSrv();
    const sec = (end - lastAt) / 1000;
    const total = (end - (Date.parse(S.session.started_at) || end)) / 1000;
    els.timer.replaceChildren(icon('clock', 16), h('span', { class: 'ck-time', text: mmss(sec) }), h('span', { class: 'muted', text: ' / ' + ph.min + '분' }),
      h('span', { class: 'muted ck-total', text: ' · 전체 ' + mmss(total) }));
    els.timer.classList.toggle('over', ph.min > 0 && sec > ph.min * 60);
  }

  // ---- 받아 오기 ----
  async function poll(now) {
    if (!S || !alive()) return;
    clearTimeout(pollTimer);
    if (polling) { pollTimer = setTimeout(poll, 500); return; }
    if (!now && document.hidden) { pollTimer = setTimeout(poll, POLL_MS); return; }
    polling = true;
    try {
      const r = await call('radar.poll', { session_id: S.session.session_id, rev: S.rev }, { timeout: 15000 });
      if (!alive()) return;
      if (r.server_time) skew = Date.parse(r.server_time) - Date.now();
      if (!r.unchanged) { S.obs = r.obs; S.session = r.session; S.rev = r.rev; }
      paint();
    } catch (e) {
      if (e.code === 'NOT_FOUND' || e.code === 'FORBIDDEN') { toast(e.message, 'error'); return; }
    } finally {
      polling = false;
      if (alive()) pollTimer = setTimeout(poll, POLL_MS + Math.random() * 1500);
    }
  }

  const offOutbox = onOutbox((it, res, err) => {
    if (!S || !alive()) { offOutbox(); return; }
    if (it.payload.session_id !== S.session.session_id) return;
    if (err) {
      toast('기록을 보내지 못했습니다: ' + err.message, 'error');
      if (it.action === 'obs.upsert') local.delete(it.payload.client_event_id);
      if (it.action === 'obs.void') localVoid.delete(it.payload.client_event_id);
    } else if (it.action === 'obs.upsert' && res && res.obs) {
      const i = S.obs.findIndex((o) => o.ce === res.obs.ce);
      if (i >= 0) S.obs[i] = res.obs; else S.obs.push(res.obs);
    } else if (it.action === 'obs.void') {
      const o = S.obs.find((x) => x.ce === it.payload.client_event_id);
      if (o) o.v = true;
    }
    paint();
  });

  async function start(silent) {
    clearTimeout(pollTimer);
    if (!silent) mount(root, loading('수업을 여는 중…'));
    try {
      const d = await call('session.start', { class_id: classId, reveal: !store.state.protect }, { retries: 2, timeout: 30000 });
      if (!alive()) return;
      S = d;
      skew = Date.parse(d.server_time) - Date.now();
      build();
      paint();
      if (d.joined === false && !silent) toast('수업을 시작했습니다');
      pollTimer = setTimeout(poll, POLL_MS);
    } catch (e) {
      if (alive()) mount(root, errorBox(e, () => start()));
    }
  }

  setRefresher(async () => { if (S) await poll(true); else await start(); });
  clock = setInterval(() => { if (!alive()) { clearInterval(clock); clearTimeout(pollTimer); hideUndo(); offOutbox(); return; } tickClock(); }, 1000);
  document.addEventListener('visibilitychange', function onVis() {
    if (!alive()) { document.removeEventListener('visibilitychange', onVis); return; }
    if (!document.hidden) poll(true);
  });
  start();
}
