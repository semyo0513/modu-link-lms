// 문항은행(관리 → 문항): 교사가 수업 전에 문항을 미리 넣어 둔다.
// 유형: 객관식 · 단답 · 수치(분수·소수·정수) · 서술. 고치면 새 판으로 저장된다(과거 기록 보존).
import { store } from '../store.js';
import { call, swr } from '../api.js';
import { setRefresher } from '../sync.js';
import { h, icon, mount, loading, empty, errorBox, field, select, toast, dialog, badge, fmtTime, busy } from '../ui.js';
import { parseCSV, toCSV, download, readText } from '../csv.js';

const TYPES = [['CHOICE', '객관식'], ['TEXT', '단답'], ['NUMERIC', '수치'], ['ESSAY', '서술']];
const TYPE_KO = Object.fromEntries(TYPES);
const STATUS = [['DRAFT', '초안'], ['PUBLISHED', '공개'], ['ARCHIVED', '보관']];
const STATUS_KO = Object.fromEntries(STATUS);
const STATUS_CLS = { DRAFT: 'st-pending', PUBLISHED: 'st-approved', ARCHIVED: 'st-disabled' };
const stars = (n) => '★'.repeat(n) + '☆'.repeat(3 - n);

/** 서버와 같은 규칙의 유리수 확인(정수·소수·분수, 유니코드 빼기 허용) */
export function isRational(s) {
  s = String(s || '').replace(/[−–—]/g, '-').replace(/\s+/g, '');
  return /^\(?[+-]?\(?\d+\)?\)?$/.test(s) || /^[+-]?\d*\.\d{1,9}$/.test(s) || /^\(?[+-]?\d+\/[+-]?[1-9]\d*\)?$/.test(s) && !/\/[+-]?0+$/.test(s);
}

const ITEM_TEMPLATE = {
  file: 'item_bank_template.csv',
  rows: [
    ['과목', '단원', '선수개념', '단계', '난이도', '유형', '문항', '보기1', '보기2', '보기3', '보기4', '보기5', '정답', '힌트1', '힌트2', '해설', '출처'],
    ['# 안내: #으로 시작하는 줄은 등록되지 않습니다. 유형은 객관식/단답/수치/서술, 난이도는 1~3, 단계는 과목에 정한 이름(예: 초3~4).', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', ''],
    ['# 객관식 정답은 보기 번호, 단답 정답이 여럿이면 | 로 구분, 수치 정답은 -1/2 · 0.5 · 3 처럼 씁니다.', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', ''],
    ['#예시) 수학', '분수', '분수의 크기', '초3~4', '1', '객관식', '1/2과 크기가 같은 분수는?', '2/4', '1/3', '2/3', '3/4', '', '1', '전체를 똑같이 나눈 수를 보세요', '', '1/2 = 2/4', '자체 제작'],
    ['#예시) 수학', '유리수', '수직선', '중등', '2', '수치', '-1과 0의 한가운데 있는 수를 분수로 쓰세요.', '', '', '', '', '', '-1/2|-0.5', '', '', '', '자체 제작']
  ]
};
const ALIASES = {
  subject: ['과목', 'subject'], unit: ['단원', 'unit'], prereq: ['선수개념', '선수 개념', 'prereq'], stage: ['단계', 'stage'],
  difficulty: ['난이도', 'difficulty'], type: ['유형', 'type'], stem: ['문항', '문제', '본문', 'stem'],
  answer: ['정답', 'answer'], hint1: ['힌트1'], hint2: ['힌트2'], explanation: ['해설', 'explanation'], source: ['출처', 'source']
};
const nrm = (s) => String(s || '').toLowerCase().replace(/[\s_\-()]/g, '');

export function itemsFromRows(rows) {
  if (!rows.length) return { items: [], headerFound: false };
  const head = rows[0].map(nrm);
  const map = {};
  for (const [k, names] of Object.entries(ALIASES)) { const i = head.findIndex((x) => names.map(nrm).includes(x)); if (i >= 0) map[k] = i; }
  const choiceCols = head.map((x, i) => (/^보기\d$/.test(x) ? i : -1)).filter((i) => i >= 0);
  const headerFound = map.stem !== undefined;
  if (!headerFound) return { items: [], headerFound };
  const items = [];
  rows.slice(1).forEach((r, i) => {
    if (String(r[0] || '').trim().startsWith('#') || r.every((c) => !String(c || '').trim())) return;
    const get = (k) => (map[k] === undefined ? '' : String(r[map[k]] || '').trim());
    const it = { _line: i + 2, subject: get('subject'), unit: get('unit'), prereq: get('prereq'), stage: get('stage'), difficulty: get('difficulty') || '1',
      type: get('type'), stem: get('stem'), choices: choiceCols.map((c) => String(r[c] || '').trim()), answer: get('answer'),
      hints: [get('hint1'), get('hint2')].filter(Boolean), explanation: get('explanation'), source: get('source') };
    while (it.choices.length && !it.choices[it.choices.length - 1]) it.choices.pop();
    const errs = [];
    if (!it.subject) errs.push('과목');
    if (!it.stem) errs.push('문항');
    const t = { 객관식: 'CHOICE', 단답: 'TEXT', 단답형: 'TEXT', 수치: 'NUMERIC', 서술: 'ESSAY', 서술형: 'ESSAY' }[it.type] || it.type;
    if (!TYPE_KO[t]) errs.push('유형');
    if (t === 'CHOICE' && (it.choices.length < 2 || !/^\d$/.test(it.answer) || Number(it.answer) > it.choices.length || Number(it.answer) < 1)) errs.push('객관식 보기·정답');
    if (t === 'NUMERIC' && (!it.answer || it.answer.split('|').some((a) => !isRational(a.trim())))) errs.push('수치 정답');
    if (t === 'TEXT' && !it.answer) errs.push('정답');
    if (!/^[123]$/.test(it.difficulty)) errs.push('난이도');
    it.error = errs.join(', ');
    items.push(it);
  });
  return { items, headerFound };
}

// ------------------------------------------------------------------ 목록
export function itemsTab(box) {
  const filt = { q: '', subject: '', type: '', status: '', mine: false };
  let items = [], subjects = [];
  const listBox = h('div', null, loading());
  const q = h('input', { type: 'search', placeholder: '문항·단원·개념 검색', 'aria-label': '문항 검색', oninput: () => { filt.q = q.value.trim(); draw(); } });
  const subjSel = h('select', { 'aria-label': '과목', onchange: () => { filt.subject = subjSel.value; draw(); } });
  const typeSel = select([['', '모든 유형']].concat(TYPES), '', { 'aria-label': '유형', onchange: () => { filt.type = typeSel.value; draw(); } });
  const statSel = select([['', '모든 상태']].concat(STATUS), '', { 'aria-label': '상태', onchange: () => { filt.status = statSel.value; draw(); } });
  const mineChk = h('input', { type: 'checkbox', onchange: () => { filt.mine = mineChk.checked; draw(); } });
  const file = h('input', { type: 'file', accept: '.csv,.tsv,.txt,text/csv', class: 'sr-only', id: 'items-file', 'aria-label': '문항 CSV 파일 선택' });
  file.addEventListener('change', async () => {
    const f = file.files && file.files[0];
    file.value = '';
    if (!f) return;
    if (/\.xlsx?$/i.test(f.name)) { toast('엑셀 파일은 ‘다른 이름으로 저장 → CSV’로 저장한 뒤 올려 주세요.', 'error'); return; }
    const { text, encoding } = await readText(f);
    importPreview(text, f.name + ' · ' + encoding, load);
  });

  mount(box,
    h('div', { class: 'items-head' },
      h('div', { class: 'toolbar items-toolbar' },
        h('button', { class: 'btn primary', type: 'button', onclick: () => editor(null, subjects, load) }, icon('plus', 18), '새 문항'),
        h('div', { class: 'tool-group' },
          h('button', { class: 'btn sm', type: 'button', onclick: () => download(ITEM_TEMPLATE.file, toCSV(ITEM_TEMPLATE.rows)) }, icon('download', 16), '양식'),
          h('label', { class: 'btn sm', for: 'items-file', tabindex: '0', onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); file.click(); } } }, icon('upload', 16), 'CSV 올리기'), file)),
      h('div', { class: 'filters' },
        h('div', { class: 'search-wrap' }, icon('search', 18), q),
        subjSel, typeSel, statSel,
        h('label', { class: 'check' }, mineChk, '내 문항'))),
    listBox);

  function draw() {
    const qq = filt.q.toLowerCase();
    const list = items.filter((it) => (!filt.subject || it.subject_id === filt.subject) && (!filt.type || it.type === filt.type)
      && (filt.status ? it.status === filt.status : it.status !== 'ARCHIVED') && (!filt.mine || it.mine)
      && (!qq || (it.stem + ' ' + it.unit + ' ' + it.prereq + ' ' + it.source).toLowerCase().includes(qq)));
    if (!items.length) { mount(listBox, empty('아직 문항이 없습니다', '‘새 문항’ 또는 CSV 양식으로 수업 전에 넣어 두세요.')); return; }
    mount(listBox,
      h('p', { class: 'muted small list-count', text: '문항 ' + list.length + '개' + (filt.status ? '' : ' (보관 제외)') }),
      list.length ? h('div', { class: 'item-list' }, list.map((it) => itemCard(it))) : empty('조건에 맞는 문항이 없습니다'));
  }

  function itemCard(it) {
    const stBtn = (to, label) => {
      const b = h('button', { class: 'btn sm', type: 'button' }, label);
      b.onclick = () => busy(b, async () => { await call('item.status', { item_id: it.item_id, status: to }); toast(label + ' 처리했습니다'); load(); });
      return b;
    };
    return h('article', { class: 'card item-card', 'data-item': it.item_id },
      h('div', { class: 'item-meta' },
        badge(it.subject_name || '과목', 'subject'), badge(TYPE_KO[it.type] || it.type), it.stage ? badge(it.stage) : null,
        h('span', { class: 'stars', title: '난이도 ' + it.difficulty, 'aria-label': '난이도 ' + it.difficulty, text: stars(it.difficulty) }),
        h('span', { class: 'item-status' }, badge(STATUS_KO[it.status] || it.status, STATUS_CLS[it.status]))),
      h('p', { class: 'item-stem', text: it.stem }),
      it.type === 'CHOICE' ? h('ol', { class: 'item-choices' }, it.choices.map((c, i) => h('li', { class: String(i + 1) === it.answer ? 'answer' : '', text: c }))) : null,
      it.type !== 'CHOICE' && it.type !== 'ESSAY' ? h('p', { class: 'small item-answer' }, h('span', { class: 'muted', text: '정답 ' }), it.answer.split('|').join(' 또는 '), it.require_reduced ? ' (기약분수)' : '') : null,
      h('div', { class: 'item-foot' },
        h('span', { class: 'muted small item-sub', text: [it.unit, it.prereq && '선수: ' + it.prereq, 'v' + it.version, it.mine ? '내 문항' : (store.state.protect ? '' : it.author), fmtTime(it.created_at)].filter(Boolean).join(' · ') }),
        h('div', { class: 'row-actions' },
          h('button', { class: 'btn sm', type: 'button', onclick: () => editor(it, subjects, load) }, icon('edit', 16), '편집'),
          it.version > 1 ? h('button', { class: 'btn sm', type: 'button', onclick: () => history(it) }, icon('history', 16), '이력') : null,
          it.status !== 'PUBLISHED' ? stBtn('PUBLISHED', '공개') : stBtn('DRAFT', '초안으로'),
          it.status !== 'ARCHIVED' ? stBtn('ARCHIVED', '보관') : null)));
  }

  async function load() {
    try {
      await swr([['items.list', {}], ['subjects', {}]], ([its, subs]) => {
        items = its; subjects = subs.filter((s) => s.active);
        const cur = subjSel.value;
        subjSel.replaceChildren(...[['', '모든 과목']].concat(subjects.map((s) => [s.subject_id, s.name])).map(([v, l]) => h('option', { value: v, selected: v === cur }, l)));
        draw();
      });
    } catch (e) { mount(listBox, errorBox(e, load)); }
  }
  setRefresher(load);
  load();
}

// ------------------------------------------------------------------ 편집기
function editor(it, subjects, onSaved) {
  if (!subjects.length) { toast('먼저 관리 → 과목에서 과목을 만들어 주세요.', 'error'); return; }
  const v = it ? JSON.parse(JSON.stringify(it)) : { subject_id: subjects[0].subject_id, unit: '', prereq: '', stage: '', difficulty: 1, type: 'CHOICE', stem: '', choices: ['', '', '', ''], answer: '1', hints: [], explanation: '', source: '', require_reduced: false, alt_text: '' };
  if (v.type === 'CHOICE' && v.choices.length < 2) v.choices = ['', ''];
  const err = h('p', { class: 'form-error', role: 'alert' });
  const subj = select(subjects.map((s) => [s.subject_id, s.name]), v.subject_id);
  const stage = h('select');
  const fillStages = () => {
    const s = subjects.find((x) => x.subject_id === subj.value);
    const labels = s ? String(s.stage_labels || '').split('|').filter(Boolean) : [];
    stage.replaceChildren(...[['', '(지정 안 함)']].concat(labels.map((l) => [l, l])).map(([a, b]) => h('option', { value: a, selected: a === v.stage }, b)));
  };
  subj.addEventListener('change', () => { v.subject_id = subj.value; v.stage = ''; fillStages(); });
  fillStages();
  const unit = h('input', { type: 'text', maxlength: '60', value: v.unit, placeholder: '예) 분수' });
  const prereq = h('input', { type: 'text', maxlength: '60', value: v.prereq, placeholder: '예) 분수의 크기 비교' });
  const seg = (opts, val, onPick, label) => {
    const g = h('div', { class: 'segmented', role: 'group', 'aria-label': label });
    opts.forEach(([k, l]) => g.appendChild(h('button', { class: 'seg', type: 'button', 'aria-pressed': String(k) === String(val) ? 'true' : 'false', onclick: () => {
      g.querySelectorAll('.seg').forEach((b) => { b.setAttribute('aria-pressed', b.dataset.k === String(k) ? 'true' : 'false'); });
      onPick(k);
    }, 'data-k': String(k) }, l)));
    return g;
  };
  const diff = seg([[1, '1 쉬움'], [2, '2 보통'], [3, '3 어려움']], v.difficulty, (k) => { v.difficulty = k; }, '난이도');
  const type = seg(TYPES, v.type, (k) => { v.type = k; if (k === 'CHOICE' && v.choices.length < 2) v.choices = ['', '', '', '']; if (k === 'CHOICE' && !/^\d$/.test(v.answer)) v.answer = '1'; if (k !== 'CHOICE' && /^\d$/.test(v.answer) && it == null) v.answer = ''; drawAnswer(); preview(); }, '유형');
  const stem = h('textarea', { rows: '4', maxlength: '5000', value: v.stem, placeholder: '문항 본문을 입력하세요' });
  const answerBox = h('div');
  const hint1 = h('input', { type: 'text', maxlength: '1000', value: v.hints[0] || '', placeholder: '1단계 힌트(선택)' });
  const hint2 = h('input', { type: 'text', maxlength: '1000', value: v.hints[1] || '', placeholder: '2단계 힌트(선택)' });
  const expl = h('textarea', { rows: '2', maxlength: '3000', value: v.explanation, placeholder: '해설(선택)' });
  const source = h('input', { type: 'text', maxlength: '200', value: v.source, placeholder: '예) 자체 제작' });
  const pv = h('div', { class: 'item-preview', 'aria-live': 'polite' });

  function drawAnswer() {
    if (v.type === 'CHOICE') {
      const rows = h('div', { class: 'choice-rows' });
      const redraw = () => {
        rows.replaceChildren(...v.choices.map((c, i) => h('div', { class: 'choice-row' },
          h('label', { class: 'choice-radio', title: '정답으로' },
            h('input', { type: 'radio', name: 'ans', checked: String(i + 1) === v.answer, 'aria-label': (i + 1) + '번을 정답으로', onchange: () => { v.answer = String(i + 1); preview(); } }),
            h('span', { class: 'choice-no', text: String(i + 1) })),
          h('input', { type: 'text', maxlength: '500', value: c, placeholder: '보기 ' + (i + 1), 'aria-label': '보기 ' + (i + 1), oninput: (e) => { v.choices[i] = e.target.value; preview(); } }),
          h('button', { class: 'icon-btn', type: 'button', 'aria-label': '보기 ' + (i + 1) + ' 삭제', disabled: v.choices.length <= 2, onclick: () => {
            v.choices.splice(i, 1);
            if (Number(v.answer) > v.choices.length || Number(v.answer) === i + 1) v.answer = '1';
            else if (Number(v.answer) > i + 1) v.answer = String(Number(v.answer) - 1);
            redraw(); preview();
          } }, icon('trash', 18)))));
        add.disabled = v.choices.length >= 6;
      };
      const add = h('button', { class: 'btn sm', type: 'button', onclick: () => { v.choices.push(''); redraw(); rows.querySelector('.choice-row:last-child input[type=text]').focus(); } }, icon('plus', 16), '보기 추가');
      redraw();
      mount(answerBox, h('div', { class: 'field' }, h('span', { class: 'label', text: '보기와 정답(동그라미를 눌러 정답 표시)' }), rows, h('div', null, add)));
    } else if (v.type === 'ESSAY') {
      mount(answerBox, h('p', { class: 'hint', text: '서술형은 자동 채점하지 않습니다. 예시 답안은 해설에 적어 두세요.' }));
    } else {
      const inp = h('input', { type: 'text', maxlength: '500', value: v.answer, placeholder: v.type === 'NUMERIC' ? '예) -1/2 | -0.5' : '예) 분모 | 분모의 수', oninput: () => { v.answer = inp.value; check(); preview(); } });
      const msg = h('p', { class: 'hint' });
      const check = () => {
        if (v.type !== 'NUMERIC') { msg.textContent = '정답이 여럿이면 | 로 구분합니다. 띄어쓰기·대소문자는 무시하고 비교합니다.'; msg.classList.remove('error-text'); return; }
        const bad = v.answer.split('|').map((a) => a.trim()).filter(Boolean).filter((a) => !isRational(a));
        msg.textContent = bad.length ? '읽을 수 없는 값: ' + bad.join(', ') + ' (정수·소수·분수만)' : '정수·소수·분수(예: -3, 0.25, 7/4). 같은 값이면 형태가 달라도 정답(1/2 = 0.5).';
        msg.classList.toggle('error-text', !!bad.length);
      };
      const red = h('input', { type: 'checkbox', checked: v.require_reduced, onchange: () => { v.require_reduced = red.checked; } });
      check();
      mount(answerBox, field(v.type === 'NUMERIC' ? '수치 정답' : '단답 정답', inp), msg,
        v.type === 'NUMERIC' ? h('label', { class: 'check' }, red, '기약분수로만 정답 인정') : null);
    }
  }

  function preview() {
    v.stem = stem.value;
    pv.replaceChildren(
      h('p', { class: 'eyebrow', text: '학생 화면 미리보기' }),
      h('p', { class: 'item-stem', text: v.stem || '(문항 본문)' }),
      v.type === 'CHOICE' ? h('ol', { class: 'item-choices pv' }, v.choices.map((c, i) => h('li', { class: String(i + 1) === v.answer ? 'answer' : '', text: c || '(보기 ' + (i + 1) + ')' })))
        : v.type === 'ESSAY' ? h('div', { class: 'pv-box tall', text: '학생이 서술하는 칸' }) : h('div', { class: 'pv-box', text: v.type === 'NUMERIC' ? '수 입력 칸 (예: -1/2)' : '답 입력 칸' }));
  }
  stem.addEventListener('input', preview);
  drawAnswer();
  preview();

  const collect = (status) => ({
    item_id: it ? it.item_id : undefined, subject_id: subj.value, unit: unit.value.trim(), prereq: prereq.value.trim(), stage: stage.value,
    difficulty: v.difficulty, type: v.type, stem: stem.value.trim(), choices: v.type === 'CHOICE' ? v.choices.map((c) => c.trim()) : [],
    answer: v.type === 'ESSAY' ? '' : String(v.answer).trim(), require_reduced: v.type === 'NUMERIC' && v.require_reduced,
    hints: [hint1.value.trim(), hint2.value.trim()].filter(Boolean), explanation: expl.value.trim(), source: source.value.trim(), status
  });
  const save = (status) => async (close) => {
    err.textContent = '';
    const p = collect(status);
    if (!p.stem) { err.textContent = '문항 본문을 입력해 주세요.'; stem.focus(); return; }
    if (p.type === 'CHOICE' && p.choices.some((c) => !c)) { err.textContent = '빈 보기가 있습니다. 내용을 채우거나 삭제해 주세요.'; return; }
    if (p.type === 'NUMERIC' && (!p.answer || p.answer.split('|').some((a) => a.trim() && !isRational(a)))) { err.textContent = '수치 정답을 확인해 주세요.'; return; }
    if (p.type === 'TEXT' && !p.answer) { err.textContent = '정답을 입력해 주세요.'; return; }
    try {
      await call('item.save', p);
    } catch (e) { err.textContent = e.message; return; }
    close();
    toast(it ? '새 판(v' + (it.version + 1) + ')으로 저장했습니다' : '문항을 저장했습니다');
    onSaved();
  };

  dialog({
    title: it ? '문항 편집 · v' + it.version : '새 문항', wide: true,
    body: h('div', { class: 'item-editor' },
      h('div', { class: 'item-form' },
        h('div', { class: 'grid two' }, field('과목', subj), field('단계', stage)),
        h('div', { class: 'grid two' }, field('단원', unit), field('선수 개념', prereq)),
        h('div', { class: 'field' }, h('span', { class: 'label', text: '유형' }), type),
        h('div', { class: 'field' }, h('span', { class: 'label', text: '난이도' }), diff),
        field('문항', stem),
        answerBox,
        h('details', { class: 'more' }, h('summary', { text: '힌트 · 해설 · 출처' }),
          field('힌트 1', hint1), field('힌트 2', hint2), field('해설', expl), field('출처', source)),
        it ? h('p', { class: 'hint', text: '저장하면 새 판으로 쌓입니다. 이미 푼 학생 기록은 이전 판과 연결된 채 남습니다.' }) : null,
        err),
      pv),
    actions: [
      { label: '취소' },
      { label: it ? '저장' : '초안 저장', onClick: save(it ? undefined : 'DRAFT') },
      { label: it && it.status === 'PUBLISHED' ? '저장(공개 유지)' : '저장하고 공개', primary: true, onClick: save('PUBLISHED') }
    ]
  });
}

async function history(it) {
  const body = h('div', null, loading());
  dialog({ title: '이력 · ' + it.stem.slice(0, 20), body, wide: true });
  try {
    const vs = await call('item.history', { item_id: it.item_id });
    mount(body, h('ol', { class: 'history' }, vs.map((x) => h('li', { class: 'history-row' },
      h('div', { class: 'item-meta' }, badge('v' + x.version, x.version === it.version ? 'lead' : ''), badge(TYPE_KO[x.type] || x.type), h('span', { class: 'muted small', text: fmtTime(x.created_at) + (store.state.protect ? '' : ' · ' + x.author) })),
      h('p', { class: 'item-stem', text: x.stem }),
      x.type === 'CHOICE' ? h('p', { class: 'small muted', text: x.choices.map((c, i) => (i + 1) + ') ' + c).join('   ') + '   정답 ' + x.answer }) : h('p', { class: 'small muted', text: x.answer ? '정답 ' + x.answer : '' })))));
  } catch (e) { mount(body, errorBox(e)); }
}

// ------------------------------------------------------------------ CSV 올리기
function importPreview(text, source, onDone) {
  const parsed = itemsFromRows(parseCSV(text));
  const bad = parsed.items.filter((x) => x.error);
  const body = h('div', null,
    h('p', { class: 'muted small', text: source }),
    !parsed.headerFound ? h('p', { class: 'error-text', text: '머리글(과목, 단원, …, 문항, 정답)을 찾지 못했습니다. 양식을 내려받아 사용해 주세요.' })
      : h('div', null,
        h('p', { class: 'small' }, parsed.items.length + '문항 읽음', bad.length ? h('strong', { class: 'error-text', text: ' · 확인 필요 ' + bad.length + '줄(등록에서 빠짐)' }) : ' · 형식 이상 없음'),
        h('div', { class: 'table-wrap preview' }, h('table', { class: 'table compact' },
          h('thead', null, h('tr', null, ['줄', '과목', '유형', '문항', '정답', ''].map((t) => h('th', { text: t })))),
          h('tbody', null, parsed.items.slice(0, 300).map((x) => h('tr', { class: x.error ? 'row-error' : '' },
            h('td', { text: String(x._line) }), h('td', { text: x.subject }), h('td', { text: x.type }), h('td', { class: 'clip', text: x.stem }), h('td', { text: x.answer }),
            h('td', null, x.error ? badge(x.error, 'st-disabled') : badge('OK', 'st-approved')))))))),
    h('p', { class: 'hint', text: '올린 문항은 초안으로 등록됩니다. 확인한 뒤 ‘공개’를 누르세요.' }));
  dialog({
    title: '문항 CSV 미리보기', body, wide: true,
    actions: [{ label: '취소' }, { label: '등록', primary: true, onClick: async (close) => {
      const valid = parsed.items.filter((x) => !x.error);
      if (!valid.length) { toast('등록할 줄이 없습니다.', 'error'); return; }
      const r = await call('items.import', { rows: valid.map(({ error, ...rest }) => rest) }, { timeout: 90000 });
      close();
      const fails = r.results.filter((x) => !x.ok);
      toast(r.added + '문항을 초안으로 등록했습니다' + (fails.length ? ' · 실패 ' + fails.length : ''), fails.length ? 'error' : 'info');
      if (fails.length) dialog({ title: '등록하지 못한 줄', body: h('ul', { class: 'list' }, fails.map((x) => h('li', { class: 'list-row error-text', text: x.line + '줄 — ' + x.note }))) });
      onDone();
    } }]
  });
}
