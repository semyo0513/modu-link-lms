// 스스로 학습(학생): 연습 문제를 하나씩 풀고(힌트 단계 · 즉시 채점 · 오답 다시 풀기), 나의 진단으로 단원별 상태를 확인한다.
// 수준 번호·등급·순위·다른 학생과의 비교는 보여 주지 않는다. 단원별 '상태 말'과 다음에 할 일만 안내한다.
import { call, swr } from '../api.js';
import { go } from '../router.js';
import { setRefresher } from '../sync.js';
import { h, icon, mount, loading, empty, errorBox, badge, toast, confirmBox, busy } from '../ui.js';

export const LEVEL = {
  GOOD: { label: '탄탄해요', glyph: '●', cls: 'lv-good' },
  PRACTICE: { label: '조금 더 연습', glyph: '▲', cls: 'lv-practice' },
  REVIEW: { label: '다시 살펴보기', glyph: '■', cls: 'lv-review' }
};
const LV_RANK = { REVIEW: 0, PRACTICE: 1, GOOD: 2 };
export function levelPill(lv) {
  const l = LEVEL[lv];
  if (!l) return h('span', { class: 'lv none' }, h('span', { class: 'lv-glyph', 'aria-hidden': 'true', text: '○' }), h('span', { text: '자료 없음' }));
  return h('span', { class: 'lv ' + l.cls }, h('span', { class: 'lv-glyph', 'aria-hidden': 'true', text: l.glyph }), h('span', { text: l.label }));
}

const enc = encodeURIComponent;
const newCe = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2, 12));
const dayKo = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric' }).format(d); };
const dateShort = (ymd) => { const [, m, d] = String(ymd).split('-'); return Number(m) + '/' + Number(d); };
const NOT_GRADE = '연습과 진단은 성적에 들어가지 않아요. 선생님은 도움이 필요한 단원을 찾는 데에만 봅니다.';

function backLink() { return h('a', { href: '#/learn', class: 'back' }, icon('back', 18), '스스로 학습'); }

// ------------------------------------------------------------------ 대시보드
export function learnView(ctx) {
  const box = h('div', null, loading());
  ctx.shell('/learn', h('section', { class: 'page learn' },
    h('div', { class: 'page-head' },
      h('div', null, h('p', { class: 'eyebrow', text: '스스로 학습' }), h('h1', { class: 'page-title', text: '오늘도 한 걸음' })),
      h('span', { class: 'role-pill', text: '나만 보는 화면' })),
    box));
  const load = async () => {
    try { await swr([['self.overview', {}]], ([d]) => renderDash(box, d)); }
    catch (e) { mount(box, errorBox(e, load)); }
  };
  setRefresher(load);
  load();
}

function statTile(value, label) { return h('div', { class: 'stat' }, h('strong', { text: String(value) }), h('span', { text: label })); }

/** 최근 14일 푼 문항 수: 한 계열 막대(범례 없음, 제목이 계열 이름). 막대마다 마우스·초점 설명, 표로도 읽을 수 있게 sr-only 목록 */
function dayBars(days) {
  const max = Math.max(1, ...days.map((d) => d.n));
  const tip = h('div', { class: 'bar-tip', role: 'status', 'aria-live': 'polite' }, '막대에 마우스를 올리거나 눌러 보세요.');
  const bars = h('div', { class: 'day-bars', role: 'list', 'aria-label': '최근 14일 날짜별 푼 문항 수' }, days.map((d, i) => {
    const text = dateShort(d.date) + ' · ' + d.n + '문항' + (d.n ? ' (맞힘 ' + d.correct + ')' : '');
    const show = () => { tip.textContent = text; };
    return h('div', { class: 'day-col', role: 'listitem', tabindex: '0', 'aria-label': text, onmouseenter: show, onfocus: show, onclick: show },
      h('div', { class: 'day-bar-wrap' }, h('div', { class: 'day-bar' + (d.n ? '' : ' zero'), style: { height: (d.n ? Math.max(6, Math.round((d.n / max) * 100)) : 2) + '%' } })),
      h('span', { class: 'day-label', 'aria-hidden': 'true', text: i % 2 === 1 || i === 13 ? dateShort(d.date) : '' }));
  }));
  return h('div', null, bars, tip);
}

function progressBar(done, total, label) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return h('div', { class: 'pbar', role: 'img', 'aria-label': label + ' ' + done + '/' + total },
    h('div', { class: 'pbar-fill', style: { width: pct + '%' } }));
}

function renderDash(box, d) {
  const st = d.stats;
  const blocks = [];
  blocks.push(h('p', { class: 'notice', text: NOT_GRADE }));
  blocks.push(h('div', { class: 'stat-row five' },
    statTile(st.today, '오늘 푼 문항'), statTile(st.last14, '최근 14일'), statTile(st.self_solved, '스스로 해결'),
    statTile(st.hint_solved, '힌트 보고 해결'), statTile(st.streak + '일', '연속 학습')));
  const grid = h('div', { class: 'grid two' });
  grid.appendChild(h('div', { class: 'card' }, h('h2', { class: 'card-title', text: '최근 14일 푼 문항 수' }), dayBars(st.days)));
  grid.appendChild(h('div', { class: 'card' }, h('h2', { class: 'card-title', text: '다음에 해 볼 것' }),
    d.recommend.length
      ? h('ul', { class: 'list' }, d.recommend.map((r) => h('li', { class: 'list-row' },
        h('div', { class: 'list-main' }, h('strong', { text: r.unit }), h('div', { class: 'muted small', text: [r.subject_name, r.stage, r.reason === '최근 진단' ? '최근 진단에서 살펴볼 단원' : '최근 연습에서 자주 틀린 단원'].filter(Boolean).join(' · ') })),
        h('a', { class: 'btn sm primary', href: '#/learn/practice/' + enc(r.subject_id) + '/' + enc(r.unit) }, '연습하기'))))
      : empty('추천할 단원이 아직 없어요', d.subjects.length ? '진단을 한 번 해 보면 연습할 단원을 골라 드려요.' : '')));
  blocks.push(grid);
  if (!d.subjects.length) blocks.push(empty('등록된 수업이 없습니다', '선생님이 학급에 등록하면 연습 문제를 풀 수 있어요.'));
  d.subjects.forEach((s) => {
    const diagBtn = h('a', { class: 'btn primary', href: '#/learn/diag/' + enc(s.subject_id) }, icon('target', 18), s.open_test ? '진단 이어 하기' : '나의 진단');
    blocks.push(h('div', { class: 'card subject-card', 'data-subject': s.name },
      h('div', { class: 'card-head' },
        h('div', null, h('h2', { class: 'card-title', text: s.name }), h('p', { class: 'muted small', text: s.class_title + ' · 문항 ' + s.item_count + '개' + (s.last_diag_at ? ' · 최근 진단 ' + dayKo(s.last_diag_at) : '') })),
        h('div', { class: 'row-actions' },
          diagBtn,
          h('a', { class: 'btn', href: '#/learn/practice/' + enc(s.subject_id) }, icon('spark', 18), '섞어서 연습'),
          h('a', { class: 'btn' + (s.wrong_count ? '' : ' disabled'), href: s.wrong_count ? '#/learn/wrong/' + enc(s.subject_id) : null, 'aria-disabled': s.wrong_count ? null : 'true' }, icon('undo', 18), '오답 다시 풀기 ' + s.wrong_count))),
      s.units.length
        ? h('ul', { class: 'list unit-list' }, s.units.map((u) => h('li', { class: 'list-row unit-row' },
          h('div', { class: 'unit-main' },
            h('div', { class: 'unit-name' }, h('strong', { text: u.unit }), u.stage ? badge(u.stage) : null),
            progressBar(u.mastered, u.total, u.unit + ' 맞힌 문항'),
            h('span', { class: 'muted small', text: '맞힌 문항 ' + u.mastered + '/' + u.total + (u.attempts ? ' · 시도 ' + u.attempts + '번' : ' · 아직 안 풀었어요') })),
          h('a', { class: 'btn sm', href: '#/learn/practice/' + enc(s.subject_id) + '/' + enc(u.unit), 'aria-label': u.unit + ' 연습' }, '연습'))))
        : empty('공개된 문항이 아직 없어요', '선생님이 문항을 공개하면 여기에 나타납니다.')));
  });
  blocks.push(h('div', { class: 'card' }, h('h2', { class: 'card-title', text: '나의 진단 기록' }),
    d.diagnoses.length
      ? h('ul', { class: 'list' }, d.diagnoses.map((t) => h('li', { class: 'list-row' },
        h('div', { class: 'list-main' }, h('strong', { text: t.subject_name + ' 진단' }), h('div', { class: 'muted small', text: dayKo(t.finished_at) + ' · ' + t.total + '문항 중 ' + t.correct + '문항 맞힘' })),
        h('a', { class: 'btn sm', href: '#/learn/report/' + enc(t.test_id) }, '결과 보기'))))
      : empty('아직 진단 기록이 없어요', '과목 카드의 ‘나의 진단’으로 시작해 보세요.')));
  mount(box, blocks);
}

// ------------------------------------------------------------------ 문항 보기(연습·진단 공통)
export function itemBody(item, value, onChange, onEnter) {
  const wrap = h('div', { class: 'q-body' });
  wrap.appendChild(h('p', { class: 'q-stem', text: item.stem }));
  let get;
  if (item.type === 'CHOICE') {
    let cur = value ? String(value) : '';
    const group = h('div', { class: 'q-choices', role: 'radiogroup', 'aria-label': '보기' });
    const paint = () => group.querySelectorAll('.q-choice').forEach((b) => b.setAttribute('aria-checked', b.dataset.k === cur ? 'true' : 'false'));
    item.choices.forEach((c, i) => {
      const k = String(i + 1);
      group.appendChild(h('button', { class: 'q-choice', type: 'button', role: 'radio', 'aria-checked': 'false', 'data-k': k,
        onclick: () => { cur = k; paint(); onChange && onChange(cur); },
        onkeydown: (e) => {
          if (!['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft'].includes(e.key)) return;
          e.preventDefault();
          const n = item.choices.length, j = ((Number(cur || k) - 1 + (e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1)) + n) % n;
          cur = String(j + 1); paint(); onChange && onChange(cur);
          group.querySelectorAll('.q-choice')[j].focus();
        } },
      h('span', { class: 'q-no', text: k }), h('span', { text: c })));
    });
    paint();
    wrap.appendChild(group);
    get = () => cur;
  } else if (item.type === 'ESSAY') {
    const ta = h('textarea', { class: 'q-essay', rows: '5', maxlength: '3000', value: value || '', 'aria-label': '답 입력', placeholder: '풀이 과정을 글로 써 보세요',
      oninput: () => onChange && onChange(ta.value) });
    wrap.appendChild(ta);
    wrap.appendChild(h('p', { class: 'hint', text: '서술형은 선생님이 확인한 뒤 피드백을 남깁니다.' }));
    get = () => ta.value;
  } else {
    const inp = h('input', { type: 'text', class: 'q-input', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', maxlength: '200', value: value || '',
      'aria-label': '답 입력', placeholder: item.type === 'NUMERIC' ? '예) -1/2, 0.5, 3' : '답을 입력하세요',
      oninput: () => onChange && onChange(inp.value),
      onkeydown: (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); onEnter && onEnter(); } } });
    wrap.appendChild(inp);
    if (item.type === 'NUMERIC') {
      const put = (t) => {
        const s = inp.selectionStart ?? inp.value.length, e = inp.selectionEnd ?? inp.value.length;
        inp.value = inp.value.slice(0, s) + t + inp.value.slice(e);
        inp.focus(); inp.setSelectionRange(s + t.length, s + t.length);
        onChange && onChange(inp.value);
      };
      wrap.appendChild(h('div', { class: 'q-keys', 'aria-label': '기호 입력' },
        [['-', '− 빼기'], ['/', '/ 분수'], ['.', '. 소수점']].map(([t, l]) => h('button', { class: 'btn sm', type: 'button', 'aria-label': l, onclick: () => put(t) }, t === '-' ? '−' : t))));
      if (item.require_reduced) wrap.appendChild(h('p', { class: 'hint', text: '분수는 기약분수로 쓰세요.' }));
    }
    get = () => inp.value;
    setTimeout(() => { if (document.contains(inp) && matchMedia('(pointer: fine)').matches) inp.focus({ preventScroll: true }); }, 0);
  }
  return { el: wrap, get };
}

export function itemMeta(item) {
  return h('div', { class: 'q-meta' }, item.stage ? badge(item.stage) : null, badge(item.unit, 'subject'), item.prereq ? h('span', { class: 'muted small', text: '선수 개념: ' + item.prereq }) : null);
}

// ------------------------------------------------------------------ 연습
/** mode: mix | unit | wrong */
export function practiceView(ctx, subjectId, mode, unit) {
  const sess = { n: 0, correct: 0 };
  const skipKey = 'link.skip.' + subjectId + '.' + mode + '.' + (unit || '');
  let skip = [];
  try { skip = JSON.parse(sessionStorage.getItem(skipKey) || '[]'); } catch { skip = []; }
  const title = mode === 'unit' ? unit : mode === 'wrong' ? '오답 다시 풀기' : '섞어서 연습';
  const counter = h('span', { class: 'muted small practice-count', 'aria-live': 'polite' });
  const poolInfo = h('div', { class: 'pool-info' });
  const box = h('div', null, loading('문제를 고르는 중…'));
  ctx.shell('/learn', h('section', { class: 'page narrow learn' },
    backLink(),
    h('div', { class: 'page-head' },
      h('div', null, h('p', { class: 'eyebrow', text: '연습' }), h('h1', { class: 'page-title', text: title })),
      counter),
    poolInfo,
    box));
  const paintCount = () => { counter.textContent = sess.n ? '이번에 ' + sess.n + '문항 · 맞힘 ' + sess.correct : ''; };
  paintCount();

  async function next() {
    mount(box, loading('문제를 고르는 중…'));
    try {
      const d = await call('self.next', { subject_id: subjectId, mode, unit: unit || '', skip }, { retries: 2 });
      if (!d.item) {
        mount(poolInfo);
        mount(box, d.reason === 'NO_WRONG'
          ? empty('틀린 문제를 모두 다시 맞혔어요!', '새 문제로 연습해 볼까요?', h('a', { class: 'btn primary', href: '#/learn/practice/' + enc(subjectId) }, '섞어서 연습'))
          : empty('풀 수 있는 문제가 없어요', '선생님이 문항을 공개하면 풀 수 있어요.', h('a', { class: 'btn', href: '#/learn' }, '돌아가기')));
        return;
      }
      mount(poolInfo, h('div', { class: 'pool-row' }, progressBar(d.mastered, d.pool, '맞힌 문항'), h('span', { class: 'muted small', text: '맞힌 문항 ' + d.mastered + '/' + d.pool + (d.recycled ? ' · 한 바퀴 다 풀었어요. 다시 돌아요' : '') })));
      if (d.recycled) skip = [];
      showItem(d.item, d.seen);
    } catch (e) { mount(box, errorBox(e, next)); }
  }

  function showItem(item, seen, usedHints = []) {
    let hintLevel = usedHints.length, answered = false, response = '';
    const t0 = Date.now();
    const shownHints = usedHints.slice();
    const hintBox = h('div', { class: 'hints', 'aria-live': 'polite' }, shownHints.map((t, i) => h('p', { class: 'hint-card' }, h('strong', { text: '힌트 ' + (i + 1) + ' ' }), t)));
    const result = h('div', { class: 'q-result', 'aria-live': 'polite' });
    const body = itemBody(item, '', (v) => { response = v; }, () => submitBtn.click());
    const hintBtn = h('button', { class: 'btn', type: 'button', hidden: hintLevel >= item.hints_count }, icon('spark', 18), '힌트 ' + (hintLevel + 1) + ' 보기');
    hintBtn.onclick = () => busy(hintBtn, async () => {
      const r = await call('self.hint', { item_id: item.item_id, version: item.version, level: hintLevel + 1 }, { retries: 2 });
      hintLevel = r.level;
      shownHints[r.level - 1] = r.hint;
      hintBox.appendChild(h('p', { class: 'hint-card' }, h('strong', { text: '힌트 ' + r.level + ' ' }), r.hint));
      if (hintLevel >= item.hints_count) hintBtn.hidden = true;
      else hintBtn.lastChild.textContent = '힌트 ' + (hintLevel + 1) + ' 보기';
    });
    const submitBtn = h('button', { class: 'btn primary', type: 'button' }, icon('check', 18), '제출');
    const nextBtn = h('button', { class: 'btn primary', type: 'button', hidden: true, onclick: () => next() }, '다음 문제', icon('next', 18));
    const actions = h('div', { class: 'row-actions q-actions' }, hintBtn, submitBtn, nextBtn);
    submitBtn.onclick = () => busy(submitBtn, async () => {
      if (answered) return;
      const resp = body.get();
      if (!String(resp).trim()) { toast(item.type === 'CHOICE' ? '보기를 하나 골라 주세요.' : '답을 입력해 주세요.', 'error'); return; }
      const r = await call('self.submit', { item_id: item.item_id, version: item.version, response: resp, client_event_id: newCe(),
        seconds: Math.round((Date.now() - t0) / 1000), hint_level: hintLevel }, { retries: 2 });
      answered = true;
      sess.n++; if (r.is_correct) sess.correct++;
      paintCount();
      if (!skip.includes(item.item_id)) skip.push(item.item_id);
      skip = skip.slice(-60);
      try { sessionStorage.setItem(skipKey, JSON.stringify(skip)); } catch { /* 저장 불가 */ }
      card.classList.add('answered');
      card.querySelectorAll('.q-choice, .q-input, .q-keys button').forEach((el) => { el.disabled = true; });
      submitBtn.hidden = true; hintBtn.hidden = true;
      const showAnswer = () => h('div', { class: 'answer-box' },
        h('p', null, h('span', { class: 'muted', text: '정답 ' }), h('strong', { text: r.answer })),
        r.explanation ? h('p', { class: 'small' }, h('span', { class: 'muted', text: '해설 ' }), r.explanation) : null);
      if (r.is_correct) {
        mount(result, h('div', { class: 'feedback ok', role: 'status' },
          h('p', { class: 'fb-title' }, h('span', { class: 'fb-glyph', 'aria-hidden': 'true', text: '●' }), hintLevel ? '힌트를 보고 해결했어요!' : '스스로 해결했어요!'),
          showAnswer()));
      } else {
        const retry = h('button', { class: 'btn', type: 'button', onclick: () => showItem(item, 'WRONG', shownHints) }, icon('undo', 18), '다시 풀어 보기');
        const reveal = h('button', { class: 'btn', type: 'button' }, '정답과 해설 보기');
        reveal.onclick = () => { reveal.replaceWith(showAnswer()); };
        mount(result, h('div', { class: 'feedback no', role: 'status' },
          h('p', { class: 'fb-title' }, h('span', { class: 'fb-glyph', 'aria-hidden': 'true', text: '▲' }), '아쉬워요, 다시 생각해 봐요'),
          r.note ? h('p', { class: 'small', text: r.note }) : null,
          h('div', { class: 'row-actions left' }, retry, reveal)));
      }
      nextBtn.hidden = false;
      nextBtn.focus({ preventScroll: true });
    });
    const card = h('article', { class: 'card q-card', 'data-item': item.item_id },
      itemMeta(item),
      seen === 'WRONG' ? h('p', { class: 'muted small', text: '전에 틀렸던 문제예요. 천천히 다시 풀어 봐요.' }) : null,
      body.el, hintBox, result, actions);
    mount(box, card,
      h('div', { class: 'row-actions practice-foot' },
        h('a', { class: 'btn sm', href: '#/learn' }, '그만하기'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => { if (!skip.includes(item.item_id)) skip.push(item.item_id); next(); } }, '다른 문제')));
  }

  setRefresher(next);
  next();
}

// ------------------------------------------------------------------ 진단
const DKEY = (tid) => 'link.diag.' + tid;
function loadAns(tid) { try { return JSON.parse(localStorage.getItem(DKEY(tid)) || 'null') || { a: {}, i: 0, t: {} }; } catch { return { a: {}, i: 0, t: {} }; } }
function saveAns(tid, s) { try { localStorage.setItem(DKEY(tid), JSON.stringify(s)); } catch { /* 저장 불가 */ } }

export function diagView(ctx, subjectId) {
  const box = h('div');
  ctx.shell('/learn', h('section', { class: 'page narrow learn' }, backLink(), box));
  const intro = () => {
    const start = h('button', { class: 'btn primary block', type: 'button' }, icon('target', 18), '진단 시작하기');
    start.onclick = () => busy(start, async () => { const t = await call('self.diag.start', { subject_id: subjectId }, { retries: 1 }); runTest(box, t); });
    mount(box,
      h('div', { class: 'page-head' }, h('div', null, h('p', { class: 'eyebrow', text: '나의 진단' }), h('h1', { class: 'page-title', text: '지금 어디까지 알고 있을까?' }))),
      h('div', { class: 'card diag-intro' },
        h('ul', { class: 'checklist plain' },
          h('li', { text: '여러 단원에서 한두 문제씩, 12문항 안팎을 풉니다.' }),
          h('li', { text: '힌트 없이 풀고, 끝난 뒤에 정답과 해설을 한꺼번에 봅니다.' }),
          h('li', { text: '중간에 나가도 답은 이 기기에 남아 이어서 풀 수 있어요.' }),
          h('li', { text: '결과는 단원별로 ‘탄탄해요 · 조금 더 연습 · 다시 살펴보기’로 알려 주고, 연습할 단원을 골라 줍니다.' })),
        h('p', { class: 'notice', text: NOT_GRADE }),
        start));
  };
  setRefresher(null);
  intro();
}

function runTest(box, t) {
  const st = loadAns(t.test_id);
  const n = t.items.length;
  st.i = Math.min(st.i || 0, n - 1);
  let shownAt = Date.now();
  const track = () => { const it = t.items[st.i]; st.t[it.item_id] = (st.t[it.item_id] || 0) + Math.round((Date.now() - shownAt) / 1000); shownAt = Date.now(); };
  const draw = () => {
    const it = t.items[st.i];
    const answered = t.items.filter((x) => String(st.a[x.item_id] || '').trim()).length;
    const body = itemBody(it, st.a[it.item_id] || '', (v) => { st.a[it.item_id] = v; saveAns(t.test_id, st); paintDots(); }, () => (st.i < n - 1 ? nextB.click() : submitB.click()));
    const dots = h('div', { class: 'q-dots', role: 'list', 'aria-label': '문항 번호' });
    const paintDots = () => {
      mount(dots, t.items.map((x, i) => h('button', { class: 'q-dot' + (i === st.i ? ' cur' : '') + (String(st.a[x.item_id] || '').trim() ? ' done' : ''), type: 'button', role: 'listitem',
        'aria-label': (i + 1) + '번' + (String(st.a[x.item_id] || '').trim() ? ' 답함' : ' 안 함') + (i === st.i ? ' (지금)' : ''), 'aria-current': i === st.i ? 'step' : null,
        onclick: () => { track(); st.i = i; saveAns(t.test_id, st); draw(); } }, String(i + 1))));
    };
    paintDots();
    const prevB = h('button', { class: 'btn', type: 'button', disabled: st.i === 0, onclick: () => { track(); st.i--; saveAns(t.test_id, st); draw(); } }, icon('back', 18), '이전');
    const nextB = h('button', { class: 'btn primary', type: 'button', hidden: st.i === n - 1, onclick: () => { track(); st.i++; saveAns(t.test_id, st); draw(); } }, '다음', icon('next', 18));
    const submitB = h('button', { class: 'btn primary', type: 'button', hidden: st.i !== n - 1 }, icon('check', 18), '제출하고 결과 보기');
    submitB.onclick = async () => {
      track();
      const left = t.items.filter((x) => !String(st.a[x.item_id] || '').trim()).length;
      if (left && !(await confirmBox('제출할까요?', '아직 답하지 않은 문항이 ' + left + '개 있어요. 빈 문항은 틀린 것으로 처리됩니다.', '제출'))) return;
      busy(submitB, async () => {
        const rep = await call('self.diag.submit', { test_id: t.test_id, answers: t.items.map((x) => ({ item_id: x.item_id, response: String(st.a[x.item_id] || ''), seconds: st.t[x.item_id] || 0 })) }, { retries: 2, timeout: 40000 });
        try { localStorage.removeItem(DKEY(t.test_id)); } catch { /* 없음 */ }
        history.replaceState(null, '', '#/learn/report/' + enc(t.test_id));
        renderReport(box, rep, true);
      });
    };
    const quit = h('button', { class: 'linklike small', type: 'button' }, '진단 그만두기');
    quit.onclick = async () => {
      if (!(await confirmBox('진단을 그만둘까요?', '지금까지의 답은 지워지고, 다음에 새 문항으로 다시 시작합니다.', '그만두기', true))) return;
      busy(quit, async () => { await call('self.diag.cancel', { test_id: t.test_id }); try { localStorage.removeItem(DKEY(t.test_id)); } catch { /* 없음 */ } go('/learn'); });
    };
    mount(box,
      h('div', { class: 'page-head' },
        h('div', null, h('p', { class: 'eyebrow', text: t.subject_name + ' 진단' + (t.resumed ? ' · 이어 하기' : '') }), h('h1', { class: 'page-title', text: (st.i + 1) + ' / ' + n })),
        h('span', { class: 'muted small', text: '답함 ' + answered + '/' + n })),
      h('div', { class: 'pbar big', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(n), 'aria-valuenow': String(answered), 'aria-label': '답한 문항' },
        h('div', { class: 'pbar-fill', style: { width: Math.round((answered / n) * 100) + '%' } })),
      dots,
      h('article', { class: 'card q-card', 'data-item': it.item_id }, itemMeta(it), body.el,
        h('div', { class: 'row-actions q-actions' }, prevB, nextB, submitB)),
      h('div', { class: 'row-actions practice-foot' }, quit));
    shownAt = Date.now();
  };
  draw();
}

export function reportView(ctx, testId) {
  const box = h('div', null, loading());
  ctx.shell('/learn', h('section', { class: 'page narrow learn' }, backLink(), box));
  const load = async () => {
    try {
      const d = await call('self.diag.get', { test_id: testId }, { retries: 2 });
      if (d.status === 'OPEN') { runTest(box, d); return; }
      renderReport(box, d, false);
    } catch (e) { mount(box, errorBox(e, load)); }
  };
  setRefresher(load);
  load();
}

function renderReport(box, d, fresh) {
  const prev = d.prev;
  const units = d.units.map((u) => {
    let change = null;
    if (u.prev_level) {
      const diff = LV_RANK[u.level] - LV_RANK[u.prev_level];
      change = diff > 0 ? h('span', { class: 'chg up', text: '↑ 나아졌어요' }) : diff < 0 ? h('span', { class: 'chg down', text: '↓ 다시 확인' }) : h('span', { class: 'chg same', text: '= 지난번과 같아요' });
    }
    return h('li', { class: 'list-row report-unit', 'data-level': u.level },
      h('div', { class: 'unit-main' },
        h('div', { class: 'unit-name' }, h('strong', { text: u.unit }), u.stage ? badge(u.stage) : null),
        h('span', { class: 'muted small', text: u.n + '문항 중 ' + u.correct + '문항' + (u.prereq ? ' · 선수 개념: ' + u.prereq : '') })),
      h('div', { class: 'unit-side' }, levelPill(u.level), change));
  });
  const rec = d.recommend.length
    ? h('div', { class: 'card' }, h('h2', { class: 'card-title', text: '다음에 연습할 단원' }),
      h('div', { class: 'rec-list' }, d.recommend.map((u) => h('a', { class: 'btn', href: '#/learn/practice/' + enc(d.subject_id) + '/' + enc(u) }, icon('spark', 18), u + ' 연습하기'))))
    : h('div', { class: 'card' }, h('h2', { class: 'card-title', text: '모든 단원이 탄탄해요!' }), h('p', { class: 'muted', text: '섞어서 연습으로 감각을 유지해 보세요.' }),
      h('a', { class: 'btn', href: '#/learn/practice/' + enc(d.subject_id) }, '섞어서 연습'));
  mount(box,
    h('div', { class: 'page-head' },
      h('div', null, h('p', { class: 'eyebrow', text: d.subject_name + ' 진단 결과 · ' + dayKo(d.finished_at) }), h('h1', { class: 'page-title', text: d.total + '문항 중 ' + d.correct + '문항 맞혔어요' })),
      fresh ? h('span', { class: 'role-pill', text: '방금 끝남' }) : null),
    prev ? h('p', { class: 'notice' }, '지난 진단(' + dayKo(prev.finished_at) + '): ' + prev.total + '문항 중 ' + prev.correct + '문항. 단원별 변화는 아래에서 볼 수 있어요.') : null,
    h('div', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: '단원별 상태' }),
        h('div', { class: 'lv-legend', 'aria-label': '상태 안내' }, levelPill('GOOD'), levelPill('PRACTICE'), levelPill('REVIEW'))),
      h('ul', { class: 'list' }, units)),
    rec,
    h('div', { class: 'card' }, h('h2', { class: 'card-title', text: '문항 돌아보기' }),
      d.review.map((q) => h('details', { class: 'review-item' + (q.is_correct ? ' ok' : ' no') },
        h('summary', null, h('span', { class: 'rv-mark', 'aria-hidden': 'true', text: q.is_correct ? '●' : '▲' }), q.no + '번 · ' + q.unit + ' · ' + (q.is_correct ? '맞힘' : '다시 보기')),
        h('p', { class: 'q-stem', text: q.stem }),
        q.choices.length ? h('ol', { class: 'item-choices' }, q.choices.map((c) => h('li', { text: c }))) : null,
        h('p', { class: 'small' }, h('span', { class: 'muted', text: '내 답 ' }), q.response || '(답하지 않음)'),
        h('p', { class: 'small' }, h('span', { class: 'muted', text: '정답 ' }), h('strong', { text: q.answer })),
        q.explanation ? h('p', { class: 'small' }, h('span', { class: 'muted', text: '해설 ' }), q.explanation) : null))),
    h('p', { class: 'muted small', text: NOT_GRADE }),
    h('div', { class: 'row-actions left' }, h('a', { class: 'btn', href: '#/learn' }, '스스로 학습으로')));
}
