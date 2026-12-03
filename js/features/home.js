// 홈 · 학급 명단(좌석)
import { store } from '../store.js';
import { call, swr } from '../api.js';
import { setRefresher } from '../sync.js';
import { h, icon, mount, loading, empty, errorBox, badge, nameEl, roleKo, fmtTime } from '../ui.js';
import { sigPill } from './cockpit.js';

function greeting(u) {
  const hr = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
  const part = hr < 12 ? '좋은 아침입니다' : hr < 18 ? '안녕하세요' : '수고 많으셨습니다';
  return part;
}

function todayKo() {
  return new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', weekday: 'long' }).format(new Date());
}

export function homeView(ctx) {
  const box = h('div');
  const u = store.state.user;
  ctx.shell('/home', h('section', { class: 'page' },
    h('div', { class: 'page-head' },
      h('div', null,
        h('p', { class: 'eyebrow', text: todayKo() }),
        h('h1', { class: 'page-title' }, greeting(u),
          u.role === 'STUDENT' ? ', ' + (u.name || '') + '님' : (store.state.protect ? ', 선생님' : [', ', h('span', { class: 'sensitive', text: u.name || '' }), ' 선생님']))),
      h('span', { class: 'role-pill', text: roleKo(u.role) })),
    box));
  mount(box, loading());
  const load = async () => {
    try { await swr([['home', {}]], ([d]) => render(box, d)); }
    catch (e) { mount(box, errorBox(e, load)); }
  };
  setRefresher(load);
  load();
}

function render(box, d) {
  const u = d.user;
  const blocks = [];
  if (u.role === 'SUPER' && d.pending_count > 0) {
    blocks.push(h('a', { class: 'callout', href: '#/admin/pending' },
      h('strong', { text: '승인 대기 ' + d.pending_count + '건' }), h('span', { class: 'muted', text: '가입 신청을 확인해 주세요 →' })));
  }
  const noticeCard = () => h('div', { class: 'card' }, h('h2', { class: 'card-title', text: '공지' }),
    d.notices && d.notices.length
      ? h('ul', { class: 'list' }, d.notices.map((n) => h('li', { class: 'list-row notice-row' },
        h('div', { class: 'list-main' }, h('strong', { text: n.title }), h('p', { class: 'small', text: n.body }), h('span', { class: 'muted small', text: n.class_title + ' · ' + fmtTime(n.created_at) })))))
      : empty('새 공지가 없습니다'));
  if (u.role === 'STUDENT') {
    const self = d.self || { today: 0, today_correct: 0 };
    blocks.push(h('div', { class: 'card self-card' },
      h('div', { class: 'card-head' },
        h('div', null, h('h2', { class: 'card-title', text: '스스로 학습' }),
          h('p', { class: 'muted small', text: self.today ? '오늘 ' + self.today + '문항을 풀었어요 · 맞힘 ' + self.today_correct : '오늘은 아직 풀지 않았어요. 한 문제부터 시작해 볼까요?' })),
        h('div', { class: 'row-actions' },
          h('a', { class: 'btn primary', href: '#/learn' }, icon('spark', 18), '연습 문제 풀기'),
          h('a', { class: 'btn', href: '#/learn' }, icon('target', 18), '나의 진단')))));
    blocks.push(h('div', { class: 'grid two' },
      h('div', { class: 'card', 'data-testid': 'todo' }, h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: '해야 할 활동' }), h('a', { class: 'small', href: '#/activities', text: '모두 보기' })),
        d.todo && d.todo.length
          ? h('ul', { class: 'list' }, d.todo.map((t) => h('li', { class: 'list-row' },
            h('a', { class: 'list-main todo-link', href: '#/activities/' + encodeURIComponent(t.activity_id) },
              h('strong', { text: t.title }),
              h('span', { class: 'muted small', text: t.class_title + ' · ' + t.done + '/' + t.total + '문항' + (t.close_at ? ' · 마감 ' + fmtTime(t.close_at) : '') })),
            badge(t.done ? '이어 하기' : '시작', t.done ? 'st-pending' : 'st-approved'))))
          : empty('지금은 할 활동이 없습니다', '선생님이 활동을 열면 여기에 나타납니다.')),
      noticeCard()));
    blocks.push(h('div', { class: 'card' },
      h('h2', { class: 'card-title', text: '내 수업' }),
      d.classes.length
        ? h('ul', { class: 'list' }, d.classes.map((c) => h('li', { class: 'list-row' }, h('span', { class: 'list-main', text: c.title }), badge(c.subject_name || '과목'))))
        : empty('등록된 수업이 없습니다', '선생님이 학급에 등록하면 나타납니다.')));
    mount(box, blocks);
    return;
  }
  blocks.push(h('h2', { class: 'section-title', text: u.role === 'SUPER' ? '전체 학급' : '담당 학급' }));
  if (!d.classes.length) {
    blocks.push(empty(u.role === 'SUPER' ? '아직 학급이 없습니다' : '담당 학급이 없습니다',
      u.role === 'SUPER' ? '관리 → 학급에서 만들거나, 예시 데이터를 만들어 보세요.' : '슈퍼관리자가 학급 구성원으로 등록하면 나타납니다.',
      u.role === 'SUPER' ? h('a', { class: 'btn primary', href: '#/admin/classes' }, '학급 관리로') : null));
  } else {
    blocks.push(h('div', { class: 'grid cards' }, d.classes.map((c) =>
      h('a', { class: 'card class-card', href: '#/class/' + encodeURIComponent(c.class_id) },
        h('div', { class: 'class-card-top' }, badge(c.subject_name || '과목', 'subject'), badge(c.class_role, c.class_role === '담당교사' ? 'lead' : '')),
        h('h3', { text: c.title }),
        h('p', { class: 'muted', text: '학생 ' + (c.student_count || 0) + '명 · ' + (c.layout ? c.layout.cols + '열×' + c.layout.rows + '행' : '') })))));
  }
  blocks.push(h('div', { class: 'grid two' },
    h('div', { class: 'card' }, h('h2', { class: 'card-title', text: '다음 차시 약속' }),
      d.promises && d.promises.length
        ? h('ul', { class: 'list' }, d.promises.map((p) => h('li', { class: 'list-row' },
          h('div', { class: 'list-main' }, h('span', { text: p.body }), h('div', { class: 'muted small', text: p.class_title + ' · ' + p.date + ' 수업' + (p.mine ? ' · 내가 남김' : '') })))))
        : empty('아직 약속이 없습니다', '수업 콕핏의 ‘3분 마무리’에서 남긴 다음 차시 지원이 여기에 모입니다.')),
    noticeCard()));
  mount(box, blocks);
}

export function classView(ctx, classId) {
  const box = h('div', null, loading());
  ctx.shell('/home', h('section', { class: 'page' },
    h('a', { href: '#/home', class: 'back' }, icon('back', 18), '홈'),
    box));
  const load = async () => {
    try {
      const reveal = !store.state.protect;
      // 실명 보기는 열람 기록을 남겨야 하므로 저장본을 쓰지 않는다
      if (reveal) renderRoster(box, await call('roster.get', { class_id: classId, reveal }, { retries: 2 }));
      else await swr([['roster.get', { class_id: classId, reveal: false }]], ([d]) => renderRoster(box, d));
    } catch (e) { mount(box, errorBox(e, load)); }
  };
  setRefresher(load);
  load();
}

const pct = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '-');
const dayKo = (iso) => { const x = new Date(iso); return isNaN(x) ? '' : new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric' }).format(x); };

/** 교사: 학생 자율 학습 현황(최근 14일) */
async function loadSelfSummary(el, classId, names) {
  mount(el, loading());
  try {
    await swr([['self.classSummary', { class_id: classId }]], ([s]) => {
      const low = s.units.filter((u) => u.n >= 5).slice(0, 4);
      mount(el,
        h('div', { class: 'card-head' },
          h('h2', { class: 'card-title', text: '학생 자율 학습 · 최근 14일' }),
          h('span', { class: 'muted small', text: '스스로 학습한 학생 ' + s.active_students + '/' + s.total_students + '명 · 진단한 학생 ' + s.diag_students + '명' })),
        low.length ? h('div', null, h('p', { class: 'small muted', text: '정답률이 낮은 단원(학급 전체, 시도 5번 이상)' }),
          h('div', { class: 'chips' }, low.map((u) => h('span', { class: 'chip' }, u.unit + ' · ' + pct(u.correct, u.n) + ' (' + u.students + '명)')))) : null,
        s.students.length
          ? h('div', { class: 'table-wrap' }, h('table', { class: 'table self-table' },
            h('thead', null, h('tr', null, ['학생', '푼 문항', '정답률', '스스로 해결', '최근 진단', '살펴볼 단원'].map((t) => h('th', { text: t })))),
            h('tbody', null, s.students.map((x) => h('tr', null,
              h('td', { 'data-label': '학생' }, nameEl(names[x.code] || '', x.code)),
              h('td', { 'data-label': '푼 문항', text: String(x.n14) }),
              h('td', { 'data-label': '정답률', text: pct(x.correct14, x.n14) }),
              h('td', { 'data-label': '스스로 해결', text: String(x.self14) }),
              h('td', { 'data-label': '최근 진단', text: x.diag ? dayKo(x.diag.finished_at) + ' · ' + x.diag.correct + '/' + x.diag.total : '-' }),
              h('td', { 'data-label': '살펴볼 단원', text: x.diag && x.diag.review.length ? x.diag.review.join(', ') : (x.diag ? '없음' : '-') }))))))
          : empty('학생이 없습니다'));
    });
  } catch (e) { mount(el, errorBox(e, () => loadSelfSummary(el, classId, names))); }
}

/** 교사: 지난 수업 기록 */
async function loadHistory(el, classId) {
  mount(el, loading());
  try {
    await swr([['session.history', { class_id: classId }]], ([s]) => {
      mount(el,
        h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: '지난 수업 기록' }), h('span', { class: 'muted small', text: '최근 ' + s.sessions.length + '회' })),
        s.sessions.length
          ? h('ul', { class: 'list history-list' }, s.sessions.map((x) => h('li', { class: 'history-row' },
            h('div', { class: 'history-top' },
              h('strong', { text: x.date + (x.period ? ' · ' + x.period + '교시' : '') }),
              h('div', { class: 'history-sigs' }, ['G', 'Y', 'R'].map((g) => h('span', { class: 'history-sig' }, sigPill(g, true), h('b', { text: String(x.counts[g]) })))),
              h('span', { class: 'muted small', text: '관찰 ' + x.observed + '/' + s.total_students + '명 · 지원 완료 ' + x.resolved + '건' })),
            x.top_tags.length ? h('div', { class: 'chips' }, x.top_tags.map((t) => h('span', { class: 'chip', text: t }))) : null,
            x.reflections.length ? h('ul', { class: 'reflect-list' }, x.reflections.map((r) => h('li', { class: 'small' }, h('span', { class: 'muted', text: r.role + ' ' }), r.body))) : null)))
          : empty('끝난 수업이 아직 없습니다', '수업 콕핏에서 수업을 마치면 여기에 쌓입니다.'));
    });
  } catch (e) { mount(el, errorBox(e, () => loadHistory(el, classId))); }
}

function renderRoster(box, d) {
  const c = d.class;
  const cols = (c.layout && c.layout.cols) || 6, rows = (c.layout && c.layout.rows) || 5;
  const seatMap = {};
  const blocked = new Set((c.layout && c.layout.blocked) || []);
  const unseated = [];
  d.students.forEach((s) => {
    const k = s.seat_row + ':' + s.seat_col;
    if (s.seat_row >= 1 && s.seat_row <= rows && s.seat_col >= 1 && s.seat_col <= cols && !seatMap[k] && !blocked.has(k)) seatMap[k] = s;
    else unseated.push(s);
  });
  const selfEl = h('div', { class: 'card', 'data-testid': 'self-summary' });
  const histEl = h('div', { class: 'card', 'data-testid': 'session-history' });
  const grid = h('div', { class: 'seat-grid', style: { gridTemplateColumns: `repeat(${cols}, minmax(56px, 1fr))` }, role: 'list', 'aria-label': '좌석 배치' });
  for (let r = 1; r <= rows; r++) {
    for (let col = 1; col <= cols; col++) {
      const s = seatMap[r + ':' + col];
      if (blocked.has(r + ':' + col)) { grid.appendChild(h('div', { class: 'seat aisle', role: 'listitem', 'aria-label': r + '행 ' + col + '열 통로' })); continue; }
      grid.appendChild(s
        ? h('div', { class: 'seat', role: 'listitem', title: r + '행 ' + col + '열' }, nameEl(d.revealed ? s.name : '', s.code), h('small', { class: 'seat-code', text: d.revealed ? s.code : '' }))
        : h('div', { class: 'seat vacant', role: 'listitem', 'aria-label': r + '행 ' + col + '열 빈자리' }));
    }
  }
  mount(box,
    h('div', { class: 'page-head' },
      h('div', null, h('p', { class: 'eyebrow', text: c.subject_name || '' }), h('h1', { class: 'page-title', text: c.title })),
      h('div', { class: 'row-actions' },
        h('a', { class: 'btn', href: '#/class/' + encodeURIComponent(c.class_id) + '/seats' }, icon('grid', 18), '좌석 편집'),
        h('a', { class: 'btn primary', href: '#/cockpit/' + encodeURIComponent(c.class_id) }, icon('cockpit', 18), '수업 시작'))),
    h('div', { class: 'card' },
      h('div', { class: 'card-head' },
        h('h2', { class: 'card-title', text: '좌석 · 학생 ' + d.students.length + '명' }),
        h('span', { class: 'muted small', text: d.revealed ? '실명 보기 중 — 열람 기록이 남습니다' : '코드명 보호 중' })),
      h('div', { class: 'board-label', text: '칠판' }),
      h('div', { class: 'seat-scroll' }, grid),
      unseated.length ? h('div', { class: 'unseated' }, h('h3', { class: 'small', text: '좌석 미지정' }),
        h('div', { class: 'chips' }, unseated.map((s) => h('span', { class: 'chip' }, nameEl(d.revealed ? s.name : '', s.code))))) : null),
    h('div', { class: 'card' },
      h('h2', { class: 'card-title', text: '수업 교사' }),
      d.teachers.length
        ? h('ul', { class: 'list' }, d.teachers.map((t) => h('li', { class: 'list-row' }, h('span', { class: 'list-main sensitive', text: (store.state.protect ? t.class_role : t.name) + (t.me ? ' (나)' : '') }), badge(t.class_role, t.class_role === '담당교사' ? 'lead' : ''))))
        : empty('등록된 교사가 없습니다')),
    selfEl, histEl);
  const names = {};
  if (d.revealed) d.students.forEach((s) => { names[s.code] = s.name; });
  loadSelfSummary(selfEl, c.class_id, names);
  loadHistory(histEl, c.class_id);
}
