// 활동(과제)
// 교사: 활동 목록(제출률·정답률·힌트 사용률) · 새 활동(문항 고르기·열림/마감·재도전) · 열기/마감 · 제출 현황(학생×문항) · 서술 확인
// 학생: 해야 할 활동 · 풀이(재도전 횟수 안에서, 끝난 문항만 정답·해설) · 지난 활동
import { store } from '../store.js';
import { call, swr } from '../api.js';
import { setRefresher } from '../sync.js';
import { h, icon, mount, loading, empty, errorBox, badge, toast, dialog, field, select, busy, nameEl, fmtTime, confirmBox } from '../ui.js';
import { itemBody, itemMeta } from './learn.js';

export const KIND_KO = { CARD: '선수 카드', PRACTICE: '연습', EXIT: '출구 확인', MONTHLY: '월 확인', FREE: '자유' };
const STATE_KO = { DRAFT: '초안', OPEN: '진행 중', SCHEDULED: '열림 예정', CLOSED: '마감' };
const STATE_CLS = { DRAFT: 'st-pending', OPEN: 'st-approved', SCHEDULED: 'st-pending', CLOSED: 'st-disabled' };
const NO_GRADE_KINDS = { EXIT: 1, MONTHLY: 1 };
const NO_GRADE = '출구 확인·월 확인은 성적에 반영하지 않습니다. 지금 어디까지 왔는지 확인하는 활동이에요.';
const enc = encodeURIComponent;
const pct = (r) => (r === null || r === undefined ? '-' : Math.round(r * 100) + '%');
const newCe = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2, 12));
const stateBadge = (st) => badge(STATE_KO[st] || st, STATE_CLS[st]);
function period(a) {
  if (!a.open_at && !a.close_at) return '기간 없음';
  return (a.open_at ? fmtTime(a.open_at) : '') + ' ~ ' + (a.close_at ? fmtTime(a.close_at) : '');
}
function toLocalInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return '';
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes());
}

export function activitiesView(ctx) {
  if (store.state.user.role === 'STUDENT') return studentList(ctx);
  return teacherList(ctx);
}
export function activityView(ctx, id) {
  if (store.state.user.role === 'STUDENT') return studentSolve(ctx, id);
  return teacherResults(ctx, id);
}

// ================================================================== 교사
function teacherList(ctx) {
  const box = h('div', null, loading());
  const classSel = h('select', { 'aria-label': '학급' });
  let classes = [], items = [], list = [];
  const newBtn = h('button', { class: 'btn primary', type: 'button', onclick: () => editor(null) }, icon('plus', 18), '새 활동');
  ctx.shell('/activities', h('section', { class: 'page' },
    h('div', { class: 'page-head' },
      h('div', null, h('p', { class: 'eyebrow', text: '활동' }), h('h1', { class: 'page-title', text: '활동 · 제출 현황' })),
      h('div', { class: 'row-actions' }, classSel, newBtn)),
    box));
  classSel.onchange = () => draw();

  function draw() {
    const cid = classSel.value;
    const rows = list.filter((a) => !cid || a.class_id === cid);
    if (!rows.length) {
      mount(box, empty('아직 활동이 없습니다', '‘새 활동’에서 문항을 골라 학급에 낼 수 있습니다. 문항은 관리 → 문항에서 공개해 두세요.'));
      return;
    }
    mount(box, h('div', { class: 'act-list' }, rows.map((a) => {
      const s = a.stats || {};
      const toggle = h('button', { class: 'btn sm', type: 'button' }, a.status === 'OPEN' ? '마감' : '열기');
      toggle.onclick = () => busy(toggle, async () => {
        if (a.status === 'OPEN' && !(await confirmBox('활동 마감', '‘' + a.title + '’을(를) 마감할까요? 학생은 더 이상 제출할 수 없습니다.', '마감'))) return;
        await call('activity.status', { activity_id: a.activity_id, status: a.status === 'OPEN' ? 'CLOSED' : 'OPEN' });
        toast(a.status === 'OPEN' ? '마감했습니다' : '열었습니다');
        load();
      });
      return h('article', { class: 'card act-card', 'data-activity': a.activity_id },
        h('div', { class: 'act-top' },
          h('div', { class: 'act-badges' }, badge(KIND_KO[a.kind] || a.kind, 'subject'), stateBadge(a.state), s.pending_review ? badge('서술 확인 ' + s.pending_review, 'st-pending') : null),
          h('span', { class: 'muted small', text: a.class_title })),
        h('h3', { class: 'act-title', text: a.title }),
        h('p', { class: 'muted small', text: '문항 ' + a.item_ids.length + '개 · 재도전 ' + a.retry_max + '회 · ' + period(a) }),
        h('div', { class: 'stat-row' },
          h('div', { class: 'stat' }, h('strong', { text: s.submitted + '/' + s.students }), h('span', { text: '제출' })),
          h('div', { class: 'stat' }, h('strong', { text: pct(s.first_rate) }), h('span', { text: '첫 시도 정답률' })),
          h('div', { class: 'stat' }, h('strong', { text: pct(s.final_rate) }), h('span', { text: '최종 정답률' })),
          h('div', { class: 'stat' }, h('strong', { text: pct(s.hint_rate) }), h('span', { text: '힌트 사용' }))),
        h('div', { class: 'row-actions' },
          h('a', { class: 'btn sm primary', href: '#/activities/' + enc(a.activity_id) }, icon('chart', 16), '제출 현황'),
          h('button', { class: 'btn sm', type: 'button', onclick: () => editor(a) }, icon('edit', 16), '편집'),
          toggle));
    })));
  }

  function editor(a) {
    if (!classes.length) { toast('담당 학급이 없습니다.', 'error'); return; }
    const v = a ? JSON.parse(JSON.stringify(a)) : { class_id: classSel.value || classes[0].class_id, title: '', kind: 'PRACTICE', item_ids: [], open_at: '', close_at: '', retry_max: 2, status: 'OPEN' };
    const err = h('p', { class: 'form-error', role: 'alert' });
    const cls = select(classes.map((c) => [c.class_id, c.title]), v.class_id, { disabled: !!a });
    const title = h('input', { type: 'text', maxlength: '60', value: v.title, placeholder: '예) 연습: 정수의 덧셈 계단' });
    const kind = select(Object.entries(KIND_KO), v.kind);
    const openAt = h('input', { type: 'datetime-local', value: toLocalInput(v.open_at) });
    const closeAt = h('input', { type: 'datetime-local', value: toLocalInput(v.close_at) });
    const retry = select([0, 1, 2, 3, 4, 5].map((n) => [n, n + '회']), v.retry_max);
    const status = select([['OPEN', '바로 열기'], ['DRAFT', '초안(학생에게 안 보임)'], ['CLOSED', '마감']], v.status);
    const picked = new Set(v.item_ids);
    const q = h('input', { type: 'search', placeholder: '문항·단원 검색', 'aria-label': '문항 검색' });
    const count = h('span', { class: 'muted small' });
    const listEl = h('div', { class: 'pick-list' });
    const drawItems = () => {
      const c = classes.find((x) => x.class_id === cls.value);
      const qq = q.value.trim().toLowerCase();
      const pool = items.filter((it) => it.status === 'PUBLISHED' && c && it.subject_id === c.subject_id && (!qq || (it.stem + ' ' + it.unit).toLowerCase().includes(qq)));
      count.textContent = '고른 문항 ' + picked.size + '개';
      mount(listEl, pool.length ? pool.map((it) => h('label', { class: 'pick-row' },
        h('input', { type: 'checkbox', checked: picked.has(it.item_id), onchange: (e) => { e.target.checked ? picked.add(it.item_id) : picked.delete(it.item_id); count.textContent = '고른 문항 ' + picked.size + '개'; } }),
        h('span', { class: 'pick-main' }, h('span', { text: it.stem }), h('span', { class: 'muted small', text: [it.unit, it.stage, { CHOICE: '객관식', TEXT: '단답', NUMERIC: '수치', ESSAY: '서술' }[it.type]].filter(Boolean).join(' · ') }))))
        : empty('이 학급 과목의 공개 문항이 없습니다', '관리 → 문항에서 문항을 공개해 주세요.'));
    };
    cls.onchange = () => { picked.clear(); drawItems(); };
    q.oninput = drawItems;
    drawItems();
    dialog({
      title: a ? '활동 편집' : '새 활동', wide: true,
      body: h('div', { class: 'form' },
        h('div', { class: 'grid two' }, field('학급', cls), field('종류', kind)),
        field('활동 이름', title),
        h('div', { class: 'grid three' }, field('열림 시각(선택)', openAt), field('마감 시각(선택)', closeAt), field('재도전', retry, '처음 1번 + 재도전')),
        field('상태', status),
        h('div', { class: 'pick-head' }, h('strong', { text: '문항 고르기' }), count),
        q, listEl,
        h('p', { class: 'hint', text: NO_GRADE }),
        err),
      actions: [{ label: '취소' }, {
        label: '저장', primary: true, onClick: async (close) => {
          err.textContent = '';
          try {
            const toIso = (x) => (x.value ? new Date(x.value).toISOString() : '');
            await call('activity.save', { activity_id: a ? a.activity_id : '', class_id: cls.value, title: title.value, kind: kind.value,
              item_ids: [...picked], open_at: toIso(openAt), close_at: toIso(closeAt), retry_max: Number(retry.value), status: status.value });
            toast('활동을 저장했습니다');
            close();
            load();
          } catch (e) { err.textContent = e.message; }
        }
      }]
    });
  }

  async function load() {
    try {
      await swr([['activity.list', {}], ['home', {}], ['items.list', {}]], ([acts, home, its]) => {
        list = acts; classes = home.classes; items = its;
        const cur = classSel.value;
        classSel.replaceChildren(...[['', '모든 학급']].concat(classes.map((c) => [c.class_id, c.title])).map(([v, l]) => h('option', { value: v, selected: v === cur }, l)));
        draw();
      });
    } catch (e) { mount(box, errorBox(e, load)); }
  }
  setRefresher(load);
  load();
}

function teacherResults(ctx, id) {
  const box = h('div', null, loading());
  ctx.shell('/activities', h('section', { class: 'page' }, h('a', { href: '#/activities', class: 'back' }, icon('back', 18), '활동'), box));
  const load = async () => {
    try {
      let names = {};
      const d = await call('activity.results', { activity_id: id }, { retries: 2 });
      if (!store.state.protect) {
        const ros = await call('roster.get', { class_id: d.activity.class_id, reveal: true }, { retries: 2 });
        ros.students.forEach((s) => { names[s.code] = s.name; });
      }
      render(d, names);
    } catch (e) { mount(box, errorBox(e, load)); }
  };
  function render(d, names) {
    const a = d.activity, s = a.stats;
    const mark = (c, type) => {
      if (!c.n) return h('span', { class: 'mk none', title: '미제출', text: '–' });
      if (type === 'ESSAY') return c.pending ? h('span', { class: 'mk wait', title: '확인 대기', text: '…' }) : h('span', { class: 'mk ok', title: '확인 완료', text: '✓' });
      if (c.first && !c.hint) return h('span', { class: 'mk ok', title: '첫 시도에 스스로 맞힘', text: '●' });
      if (c.ok) return h('span', { class: 'mk mid', title: '재도전·힌트 후 맞힘(' + c.n + '번)', text: '◐' });
      return h('span', { class: 'mk no', title: '아직 틀림(' + c.n + '번)', text: '▲' });
    };
    const help = d.students.filter((x) => x.need_help);
    mount(box,
      h('div', { class: 'page-head' },
        h('div', null, h('p', { class: 'eyebrow', text: a.class_title + ' · ' + (KIND_KO[a.kind] || a.kind) }), h('h1', { class: 'page-title', text: a.title })),
        stateBadge(a.state)),
      h('p', { class: 'muted small', text: period(a) + ' · 재도전 ' + a.retry_max + '회' }),
      h('div', { class: 'stat-row' },
        h('div', { class: 'stat' }, h('strong', { text: s.submitted + '/' + s.students }), h('span', { text: '제출' })),
        h('div', { class: 'stat' }, h('strong', { text: pct(s.first_rate) }), h('span', { text: '첫 시도 정답률' })),
        h('div', { class: 'stat' }, h('strong', { text: pct(s.final_rate) }), h('span', { text: '최종 정답률' })),
        h('div', { class: 'stat' }, h('strong', { text: pct(s.hint_rate) }), h('span', { text: '힌트 사용' }))),
      h('div', { class: 'grid two' },
        h('div', { class: 'card' }, h('h2', { class: 'card-title', text: '도움이 필요한 학생 ' + help.length + '명' }),
          h('p', { class: 'muted small', text: '채점 문항의 절반 이상을 아직 맞히지 못한 학생' }),
          help.length ? h('div', { class: 'chips' }, help.map((x) => h('span', { class: 'chip' }, nameEl(names[x.code] || '', x.code)))) : empty('없습니다')),
        h('div', { class: 'card' }, h('h2', { class: 'card-title', text: '아직 제출하지 않은 학생 ' + d.not_submitted.length + '명' }),
          d.not_submitted.length ? h('div', { class: 'chips' }, d.not_submitted.map((c) => h('span', { class: 'chip' }, nameEl(names[c] || '', c)))) : empty('모두 제출했습니다'))),
      h('div', { class: 'card' }, h('h2', { class: 'card-title', text: '문항별' }),
        h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
          h('thead', null, h('tr', null, ['번호', '문항', '정답', '제출', '첫 시도', '최종', '힌트'].map((t) => h('th', { text: t })))),
          h('tbody', null, d.items.map((it) => h('tr', null,
            h('td', { 'data-label': '번호', text: String(it.no) }),
            h('td', { 'data-label': '문항', text: it.stem }),
            h('td', { 'data-label': '정답', text: it.type === 'ESSAY' ? '(서술)' : it.answer }),
            h('td', { 'data-label': '제출', text: String(it.n) }),
            h('td', { 'data-label': '첫 시도', text: it.type === 'ESSAY' ? '-' : (it.n ? Math.round((it.first / it.n) * 100) + '%' : '-') }),
            h('td', { 'data-label': '최종', text: it.type === 'ESSAY' ? '-' : (it.n ? Math.round((it.ok / it.n) * 100) + '%' : '-') }),
            h('td', { 'data-label': '힌트', text: String(it.hint) }))))))),
      h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: '학생별' }),
          h('span', { class: 'muted small', text: '● 첫 시도에 맞힘 · ◐ 재도전·힌트 후 맞힘 · ▲ 아직 틀림 · … 서술 확인 대기 · – 미제출' })),
        h('div', { class: 'table-wrap' }, h('table', { class: 'table compact act-grid' },
          h('thead', null, h('tr', null, h('th', { text: '학생' }), d.items.map((it) => h('th', { text: String(it.no) })))),
          h('tbody', null, d.students.map((x) => h('tr', { class: x.need_help ? 'need-help' : '' },
            h('td', null, nameEl(names[x.code] || '', x.code)),
            x.cells.map((c, i) => h('td', { class: 'mk-cell' }, mark(c, d.items[i].type))))))))),
      d.reviews.length ? h('div', { class: 'card' }, h('h2', { class: 'card-title', text: '서술 확인 · 대기 ' + d.reviews.filter((r) => r.review_status === 'PENDING').length + '건' }),
        h('div', { class: 'review-list' }, d.reviews.map((r) => reviewRow(r, names)))) : null);
  }
  function reviewRow(r, names) {
    const fb = h('input', { type: 'text', maxlength: '500', value: r.feedback || '', placeholder: '피드백(학생에게 보임)', 'aria-label': '피드백' });
    const save = (ok) => {
      const b = ok ? okB : againB;
      busy(b, async () => { await call('activity.review', { attempt_id: r.attempt_id, feedback: fb.value, is_correct: ok }); toast('확인했습니다'); load(); });
    };
    const okB = h('button', { class: 'btn sm primary', type: 'button', onclick: () => save(true) }, '확인(잘함)');
    const againB = h('button', { class: 'btn sm', type: 'button', onclick: () => save(false) }, '다시 생각해 보기');
    return h('div', { class: 'review-row' + (r.review_status === 'PENDING' ? ' pending' : '') },
      h('div', { class: 'review-who' }, nameEl(names[r.code] || '', r.code), badge(r.review_status === 'PENDING' ? '확인 대기' : '확인 완료', r.review_status === 'PENDING' ? 'st-pending' : 'st-approved'),
        h('span', { class: 'muted small', text: r.no + '번 · ' + fmtTime(r.created_at) })),
      h('p', { class: 'review-resp', text: r.response }),
      h('div', { class: 'review-act' }, fb, okB, againB));
  }
  setRefresher(load);
  load();
}

// ================================================================== 학생
function studentList(ctx) {
  const box = h('div', null, loading());
  ctx.shell('/activities', h('section', { class: 'page' },
    h('div', { class: 'page-head' }, h('div', null, h('p', { class: 'eyebrow', text: '활동' }), h('h1', { class: 'page-title', text: '선생님이 낸 활동' }))),
    box));
  const row = (a) => h('a', { class: 'card act-card student', href: '#/activities/' + enc(a.activity_id), 'data-activity': a.activity_id },
    h('div', { class: 'act-top' }, h('div', { class: 'act-badges' }, badge(KIND_KO[a.kind] || a.kind, 'subject'), stateBadge(a.state)), h('span', { class: 'muted small', text: a.class_title })),
    h('h3', { class: 'act-title', text: a.title }),
    h('div', { class: 'pbar' }, h('div', { class: 'pbar-fill', style: { width: (a.total ? Math.round((a.done / a.total) * 100) : 0) + '%' } })),
    h('p', { class: 'muted small', text: '끝낸 문항 ' + a.done + '/' + a.total + (a.close_at ? ' · 마감 ' + fmtTime(a.close_at) : '') }));
  const load = async () => {
    try {
      await swr([['activity.list', {}]], ([list]) => {
        const todo = list.filter((a) => a.state === 'OPEN' && a.done < a.total);
        const done = list.filter((a) => a.state === 'OPEN' && a.done >= a.total);
        const rest = list.filter((a) => a.state !== 'OPEN');
        mount(box,
          h('h2', { class: 'section-title', text: '해야 할 활동 ' + todo.length }),
          todo.length ? h('div', { class: 'grid cards' }, todo.map(row)) : empty('지금 해야 할 활동이 없어요', '스스로 학습에서 연습해 볼까요?', h('a', { class: 'btn', href: '#/learn' }, '스스로 학습')),
          done.length ? [h('h2', { class: 'section-title', text: '다 끝낸 활동' }), h('div', { class: 'grid cards' }, done.map(row))] : null,
          rest.length ? [h('h2', { class: 'section-title', text: '지난 활동' }), h('div', { class: 'grid cards' }, rest.map(row))] : null);
      });
    } catch (e) { mount(box, errorBox(e, load)); }
  };
  setRefresher(load);
  load();
}

function studentSolve(ctx, id) {
  const box = h('div', null, loading());
  ctx.shell('/activities', h('section', { class: 'page narrow learn' }, h('a', { href: '#/activities', class: 'back' }, icon('back', 18), '활동'), box));
  const load = async () => {
    try { render(await call('activity.get', { activity_id: id }, { retries: 2 })); }
    catch (e) { mount(box, errorBox(e, load)); }
  };
  function render(a) {
    const open = a.state === 'OPEN';
    const progress = h('p', { class: 'muted small', 'data-testid': 'act-progress' });
    a.onProgress = () => {
      progress.textContent = '끝낸 문항 ' + a.items.filter((x) => x.finished).length + '/' + a.items.length + ' · 문항마다 ' + (a.retry_max + 1) + '번까지 도전' + (a.close_at ? ' · 마감 ' + fmtTime(a.close_at) : '');
    };
    a.onProgress();
    mount(box,
      h('div', { class: 'page-head' },
        h('div', null, h('p', { class: 'eyebrow', text: a.class_title + ' · ' + (KIND_KO[a.kind] || a.kind) }), h('h1', { class: 'page-title', text: a.title })),
        stateBadge(a.state)),
      progress,
      NO_GRADE_KINDS[a.kind] ? h('p', { class: 'notice', text: NO_GRADE }) : null,
      !open ? h('p', { class: 'notice warn', text: a.state === 'SCHEDULED' ? '아직 열리지 않았어요. 열리면 풀 수 있어요.' : '마감된 활동이에요. 기록만 볼 수 있어요.' }) : null,
      a.items.map((it, i) => itemCard(a, it, i, open)));
  }
  function itemCard(a, it, i, open) {
    let hintLevel = 0;
    const t0 = Date.now();
    const card = h('article', { class: 'card q-card' + (it.finished ? ' answered' : ''), 'data-item': it.item_id });
    const status = () => {
      if (it.type === 'ESSAY' && it.attempts) {
        return it.review_status === 'DONE'
          ? h('div', { class: 'feedback ok' }, h('p', { class: 'fb-title', text: '선생님 피드백' }), h('p', { text: it.feedback || '확인했어요.' }), it.explanation ? h('p', { class: 'small' }, h('span', { class: 'muted', text: '해설 ' }), it.explanation) : null)
          : h('div', { class: 'feedback no' }, h('p', { class: 'fb-title', text: '제출했어요 · 선생님 확인을 기다리는 중' }), h('p', { class: 'small', text: it.last_response }));
      }
      if (it.correct) return h('div', { class: 'feedback ok' }, h('p', { class: 'fb-title' }, h('span', { class: 'fb-glyph', 'aria-hidden': 'true', text: '●' }), (it.attempts === 1 ? '한 번에 ' : it.attempts + '번째에 ') + '맞혔어요!'), answerBox(it));
      if (it.finished) return h('div', { class: 'feedback no' }, h('p', { class: 'fb-title' }, h('span', { class: 'fb-glyph', 'aria-hidden': 'true', text: '▲' }), '도전 기회를 다 썼어요. 정답을 확인해 봐요'), h('p', { class: 'small', text: '내 마지막 답: ' + (it.last_response || '') }), answerBox(it));
      if (it.attempts) return h('div', { class: 'feedback no' }, h('p', { class: 'fb-title' }, h('span', { class: 'fb-glyph', 'aria-hidden': 'true', text: '▲' }), '아쉬워요! 다시 도전할 수 있어요 (' + it.attempts + '/' + it.max + ')'), it.note ? h('p', { class: 'small', text: it.note }) : null);
      return null;
    };
    const draw = () => {
      const canTry = open && !it.finished;
      const body = itemBody(it, it.finished ? it.last_response : '', null, () => submitB.click());
      const hintBox = h('div', { class: 'hints', 'aria-live': 'polite' });
      const hintB = h('button', { class: 'btn', type: 'button', hidden: !canTry || hintLevel >= it.hints_count }, icon('spark', 18), '힌트 ' + (hintLevel + 1) + ' 보기');
      hintB.onclick = () => busy(hintB, async () => {
        const r = await call('activity.hint', { activity_id: a.activity_id, item_id: it.item_id, level: hintLevel + 1 }, { retries: 2 });
        hintLevel = r.level;
        hintBox.appendChild(h('p', { class: 'hint-card' }, h('strong', { text: '힌트 ' + r.level + ' ' }), r.hint));
        if (hintLevel >= it.hints_count) hintB.hidden = true; else hintB.lastChild.textContent = '힌트 ' + (hintLevel + 1) + ' 보기';
      });
      const submitB = h('button', { class: 'btn primary', type: 'button', hidden: !canTry }, icon('check', 18), it.attempts ? '다시 제출' : '제출');
      submitB.onclick = () => busy(submitB, async () => {
        const resp = body.get();
        if (!String(resp).trim()) { toast(it.type === 'CHOICE' ? '보기를 하나 골라 주세요.' : '답을 입력해 주세요.', 'error'); return; }
        const r = await call('activity.submit', { activity_id: a.activity_id, item_id: it.item_id, response: resp, client_event_id: newCe(),
          seconds: Math.round((Date.now() - t0) / 1000), hint_level: hintLevel }, { retries: 2 });
        Object.assign(it, r);
        draw();
        a.onProgress();
      });
      if (!canTry) body.el.querySelectorAll('.q-choice, .q-input, .q-essay, .q-keys button').forEach((el) => { el.disabled = true; });
      card.classList.toggle('answered', !!it.finished);
      mount(card,
        h('div', { class: 'q-meta' }, badge((i + 1) + '번'), Array.from(itemMeta(it).childNodes)),
        body.el, hintBox, h('div', { class: 'q-result', 'aria-live': 'polite' }, status()),
        h('div', { class: 'row-actions q-actions' }, hintB, submitB));
    };
    draw();
    return card;
  }
  setRefresher(load);
  load();
}

function answerBox(it) {
  if (!it.answer) return null;
  return h('div', { class: 'answer-box' },
    h('p', null, h('span', { class: 'muted', text: '정답 ' }), h('strong', { text: it.answer })),
    it.explanation ? h('p', { class: 'small' }, h('span', { class: 'muted', text: '해설 ' }), it.explanation) : null);
}
