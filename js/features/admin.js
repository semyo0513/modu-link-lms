// 관리(슈퍼관리자): 승인 대기 · 사용자 · 과목 · 학급/구성원 · 연결 점검 · 예시 데이터/백업
import { store } from '../store.js';
import { call } from '../api.js';
import { go } from '../router.js';
import { h, icon, mount, loading, empty, errorBox, field, select, busy, toast, modal, confirmBox,
  badge, roleKo, statusKo, fmtTime, nameEl, maskEmail, copyText } from '../ui.js';
import { checkPanel } from './check.js';
import { rosterTools } from './roster-io.js';
import { itemsTab } from './items.js';
import { setRefresher } from '../sync.js';

const TABS = [
  ['pending', '승인 대기'], ['users', '사용자'], ['subjects', '과목'], ['classes', '학급'], ['items', '문항'], ['diag', '연결 점검'], ['data', '예시 데이터·백업']
];
const TEACHER_TABS = ['items'];
const CLASS_ROLES = ['담당교사', '협력교사', '전문교원', '학생'];

export function adminView(ctx, tab, id) {
  const isSuper = store.state.user.role === 'SUPER';
  const tabs = isSuper ? TABS : TABS.filter((t) => TEACHER_TABS.includes(t[0]));
  if (!tabs.some((t) => t[0] === tab)) { go('/admin/' + tabs[0][0]); return; }
  const body = h('div', { class: 'admin-body' });
  ctx.shell('/admin', h('section', { class: 'page' },
    h('h1', { class: 'page-title', text: '관리' }),
    h('nav', { class: 'tabs', 'aria-label': '관리 메뉴' }, tabs.map(([k, label]) =>
      h('a', { href: '#/admin/' + k, class: 'tab' + (k === tab ? ' active' : ''), 'aria-current': k === tab ? 'page' : null, text: label }))),
    body));
  const views = { pending: pendingTab, users: usersTab, subjects: subjectsTab, classes: id ? classDetail : classesTab, items: itemsTab, diag: diagTab, data: dataTab };
  views[tab](body, id);
}

/** 공통: 불러오기 → 그리기, 실패하면 다시 시도 */
function loader(box, fetcher, draw) {
  const run = async () => {
    mount(box, loading());
    try { draw(await fetcher(), run); } catch (e) { mount(box, errorBox(e, run)); }
  };
  setRefresher(run);
  run();
  return run;
}

function tempPwModal(r) {
  return modal('임시 비밀번호', h('div', null,
    h('p', null, h('span', { class: 'sensitive', text: maskEmail(r.email) }), ' 계정의 임시 비밀번호입니다.'),
    h('div', { class: 'temp-pw' }, h('code', { class: 'sensitive', text: r.temp_pw }),
      h('button', { class: 'btn sm', onclick: () => copyText(r.temp_pw) }, icon('copy', 16), '복사')),
    h('p', { class: 'hint', text: '이메일은 보내지 않습니다. 직접 전달해 주세요. 유효: ' + fmtTime(r.expires) + '까지. 로그인하면 새 비밀번호를 정합니다.' })));
}

// ---------------------------------------------------------------- 승인 대기
function pendingTab(box) {
  loader(box, () => Promise.all([call('pending.list'), call('classes')]), ([list, classes], reload) => {
    if (!list.length) { mount(box, empty('승인 대기 중인 신청이 없습니다', '화면에서 가입 신청이 들어오면 여기에 나타납니다.')); return; }
    const classOpts = [['', '(나중에 지정)']].concat(classes.filter((c) => c.active).map((c) => [c.class_id, c.title]));
    mount(box, h('div', { class: 'stack' }, list.map((a) => {
      const role = select([['STUDENT', '학생'], ['TEACHER', '교사']], a.role, { 'aria-label': '역할' });
      const cls = select(classOpts, '', { 'aria-label': '학급' });
      const crole = select(CLASS_ROLES, a.role === 'STUDENT' ? '학생' : '협력교사', { 'aria-label': '학급 역할' });
      role.addEventListener('change', () => { crole.value = role.value === 'STUDENT' ? '학생' : '협력교사'; });
      const ok = h('button', { class: 'btn primary' }, icon('check', 18), '승인');
      const no = h('button', { class: 'btn danger-outline' }, icon('x', 18), '거절');
      ok.onclick = () => busy(ok, async () => {
        await call('approve', { email: a.email, role: role.value, class_id: cls.value || undefined, class_role: cls.value ? crole.value : undefined });
        toast('승인했습니다'); reload();
      });
      no.onclick = async () => {
        if (!(await confirmBox('가입 거절', '이 신청을 거절할까요? 거절된 계정은 로그인할 수 없습니다.', '거절', true))) return;
        busy(no, async () => { await call('reject', { email: a.email }); toast('거절했습니다'); reload(); });
      };
      return h('div', { class: 'card row-card' },
        h('div', { class: 'row-main' },
          h('div', { class: 'row-title' }, nameEl(a.name, ''), ' ', badge('신청: ' + roleKo(a.role))),
          h('div', { class: 'muted small' }, h('span', { class: 'sensitive', text: maskEmail(a.email) }), ' · ' + fmtTime(a.created_at))),
        h('div', { class: 'row-controls' }, field('역할', role), field('학급', cls), field('학급 역할', crole)),
        h('div', { class: 'row-actions' }, no, ok));
    })));
  });
}

// ---------------------------------------------------------------- 사용자
function usersTab(box) {
  let q = '', roleF = '', statusF = '';
  loader(box, () => call('users'), (users, reload) => {
    const listBox = h('div');
    const draw = () => {
      const qq = q.trim().toLowerCase();
      const rows = users.filter((u) => (!roleF || u.role === roleF) && (!statusF || u.status === statusF) &&
        (!qq || u.email.includes(qq) || (u.name || '').toLowerCase().includes(qq) || (u.student_code || '').toLowerCase().includes(qq)));
      if (!rows.length) { mount(listBox, empty('조건에 맞는 사용자가 없습니다')); return; }
      mount(listBox, h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
        h('thead', null, h('tr', null, ['이름', '이메일', '역할', '상태', '최근 로그인', ''].map((t) => h('th', { scope: 'col', text: t })))),
        h('tbody', null, rows.map((u) => {
          const more = h('button', { class: 'btn sm', 'aria-label': '작업' }, '관리');
          more.onclick = () => userActions(u, reload);
          return h('tr', null,
            h('td', { 'data-label': '이름' }, nameEl(u.name, u.student_code)),
            h('td', { 'data-label': '이메일' }, h('span', { class: 'sensitive', text: maskEmail(u.email) })),
            h('td', { 'data-label': '역할', text: roleKo(u.role) }),
            h('td', { 'data-label': '상태' }, badge(statusKo(u.status), 'st-' + (u.status || '').toLowerCase()), u.locked ? badge('잠김', 'st-disabled') : null, u.has_temp ? badge('임시PW', '') : null),
            h('td', { 'data-label': '최근 로그인', text: fmtTime(u.last_login) }),
            h('td', null, more));
        })))));
    };
    const search = h('input', { type: 'search', placeholder: '이름·이메일·학생 코드 검색', 'aria-label': '검색', value: q, oninput: (e) => { q = e.target.value; draw(); } });
    const rs = select([['', '모든 역할'], ['SUPER', '슈퍼관리자'], ['TEACHER', '교사'], ['STUDENT', '학생']], roleF, { 'aria-label': '역할 필터', onchange: (e) => { roleF = e.target.value; draw(); } });
    const ss = select([['', '모든 상태'], ['APPROVED', '승인됨'], ['PENDING', '승인 대기'], ['DISABLED', '비활성'], ['REJECTED', '거절됨']], statusF, { 'aria-label': '상태 필터', onchange: (e) => { statusF = e.target.value; draw(); } });
    mount(box,
      h('details', { class: 'card' }, h('summary', { text: '계정 일괄 등록(CSV) — 학급 지정 없이 계정만 만들기' }),
        rosterTools({ onDone: reload }),
        h('p', { class: 'hint', text: '학급에 바로 넣으려면 관리 → 학급 → 구성원 화면에서 올리세요.' })),
      h('div', { class: 'toolbar' }, search, rs, ss, h('span', { class: 'muted small', text: '전체 ' + users.length + '명' })), listBox,
      h('p', { class: 'hint', text: '시트에서 직접 등록: Accounts 시트에 email·name·role(TEACHER/STUDENT)을 적고 temp_pw 칸에 아무 글자나 입력하면, 그 글자로 로그인해 새 비밀번호를 정합니다.' }));
    draw();
  });
}

async function userActions(u, reload) {
  const me = store.state.user.email === u.email;
  const nameIn = h('input', { type: 'text', value: u.name || '', maxlength: '30' });
  const roleIn = select([['STUDENT', '학생'], ['TEACHER', '교사'], ['SUPER', '슈퍼관리자']], u.role, { disabled: me });
  const choice = await modal('사용자 관리', h('div', null,
    h('p', { class: 'muted small' }, h('span', { class: 'sensitive', text: maskEmail(u.email) }), u.student_code ? ' · 학생 코드 ' + u.student_code : ''),
    field('표시명', nameIn), field('역할', roleIn, me ? '본인 역할은 바꿀 수 없습니다.' : '')),
  [
    { label: '임시 비밀번호 발급', value: 'temp' },
    me ? null : (u.status === 'APPROVED' ? { label: '비활성화', value: 'disable', danger: true } : { label: '활성화(승인)', value: 'enable' }),
    { label: '저장', value: 'save', primary: true }
  ].filter(Boolean));
  try {
    if (choice === 'temp') { const r = await call('resetTemp', { email: u.email }); await tempPwModal(r); reload(); }
    else if (choice === 'disable') {
      if (await confirmBox('비활성화', '이 계정을 비활성화하면 즉시 로그아웃되고 로그인할 수 없습니다.', '비활성화', true)) {
        await call('user.update', { email: u.email, status: 'DISABLED' }); toast('비활성화했습니다'); reload();
      }
    } else if (choice === 'enable') { await call('user.update', { email: u.email, status: 'APPROVED' }); toast('활성화했습니다'); reload(); }
    else if (choice === 'save') {
      if (roleIn.value === 'SUPER' && u.role !== 'SUPER' && !(await confirmBox('슈퍼관리자 지정', '이 계정에 모든 관리 권한을 줄까요?', '지정', true))) return;
      await call('user.update', { email: u.email, name: nameIn.value, role: me ? undefined : roleIn.value }); toast('저장했습니다'); reload();
    }
  } catch (e) { toast(e.message, 'error'); }
}

// ---------------------------------------------------------------- 과목
function subjectsTab(box) {
  loader(box, () => call('subjects'), (subjects, reload) => {
    const edit = (s) => subjectForm(s, reload);
    mount(box,
      h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onclick: () => edit(null) }, icon('plus', 18), '과목 추가')),
      subjects.length ? h('div', { class: 'grid cards' }, subjects.map((s) => h('div', { class: 'card' + (s.active ? '' : ' dim') },
        h('div', { class: 'card-head' }, h('h3', { text: s.name }), s.active ? null : badge('사용 안 함')),
        h('p', { class: 'small' }, h('strong', { text: '선수 단계 ' }), s.stage_labels.split('|').join(' → ')),
        h('div', { class: 'chips' }, s.tags.map((t) => h('span', { class: 'chip', text: t }))),
        h('button', { class: 'btn sm', onclick: () => edit(s) }, '수정')))) : empty('과목이 없습니다'));
  });
}

async function subjectForm(s, reload) {
  const name = h('input', { type: 'text', value: s ? s.name : '', maxlength: '30' });
  const stages = h('input', { type: 'text', value: s ? s.stage_labels : '초3~4|초5~6|중등' });
  const tags = h('textarea', { rows: '3', value: s ? s.tags.join(' ') : '#선수개념 #손들기망설임 #교구필요' });
  const active = h('input', { type: 'checkbox', checked: s ? s.active : true });
  const go2 = await modal(s ? '과목 수정' : '과목 추가', h('div', null,
    field('과목 이름', name),
    field('선수 단계', stages, '| 로 구분. 예) 초3~4|초5~6|중등'),
    field('원인 태그', tags, '띄어쓰기로 구분. # 은 자동으로 붙습니다.'),
    h('label', { class: 'check' }, active, ' 사용')),
  [{ label: '취소', value: false }, { label: '저장', value: true, primary: true }]);
  if (!go2) return;
  try {
    await call('subject.save', { subject_id: s ? s.subject_id : undefined, name: name.value, stage_labels: stages.value, tags: tags.value, active: active.checked });
    toast('저장했습니다'); reload();
  } catch (e) { toast(e.message, 'error'); }
}

// ---------------------------------------------------------------- 학급
function classesTab(box) {
  loader(box, () => Promise.all([call('classes'), call('subjects')]), ([classes, subjects], reload) => {
    mount(box,
      h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onclick: () => classForm(null, subjects, reload) }, icon('plus', 18), '학급 만들기')),
      classes.length ? h('div', { class: 'grid cards' }, classes.map((c) => h('div', { class: 'card class-card' + (c.active ? '' : ' dim') },
        h('div', { class: 'class-card-top' }, badge(c.subject_name || '과목', 'subject'), c.active ? null : badge('사용 안 함')),
        h('h3', { text: c.title }),
        h('p', { class: 'muted small', text: [c.year && c.year + '년', c.grade && c.grade + '학년', c.class_no && c.class_no + '반'].filter(Boolean).join(' ') + ' · 교사 ' + c.teacher_count + ' · 학생 ' + c.student_count }),
        h('div', { class: 'row-actions' },
          h('button', { class: 'btn sm', onclick: () => classForm(c, subjects, reload) }, '설정'),
          h('a', { class: 'btn sm primary', href: '#/admin/classes/' + encodeURIComponent(c.class_id) }, '구성원'))))) : empty('아직 학급이 없습니다', '학급을 만들고 명단을 붙여넣어 등록하세요.'));
  });
}

async function classForm(c, subjects, reload) {
  const f = {
    title: h('input', { type: 'text', value: c ? c.title : '', maxlength: '60', placeholder: '예) 1학년 3반 수학' }),
    subject_id: select(subjects.filter((s) => s.active || (c && s.subject_id === c.subject_id)).map((s) => [s.subject_id, s.name]), c ? c.subject_id : ''),
    year: h('input', { type: 'number', value: c ? c.year : new Date().getFullYear(), min: '2000', max: '2100' }),
    grade: h('input', { type: 'text', value: c ? c.grade : '', maxlength: '10', inputmode: 'numeric' }),
    class_no: h('input', { type: 'text', value: c ? c.class_no : '', maxlength: '10', inputmode: 'numeric' }),
    cols: h('input', { type: 'number', value: c ? c.layout.cols : 6, min: '1', max: '12' }),
    rows: h('input', { type: 'number', value: c ? c.layout.rows : 5, min: '1', max: '12' }),
    active: h('input', { type: 'checkbox', checked: c ? c.active : true })
  };
  const ok = await modal(c ? '학급 설정' : '학급 만들기', h('div', null,
    field('학급 이름', f.title), field('과목', f.subject_id),
    h('div', { class: 'grid three' }, field('연도', f.year), field('학년', f.grade), field('반', f.class_no)),
    h('div', { class: 'grid two' }, field('좌석 열(가로)', f.cols), field('좌석 행(세로)', f.rows)),
    h('label', { class: 'check' }, f.active, ' 사용')),
  [{ label: '취소', value: false }, { label: '저장', value: true, primary: true }]);
  if (!ok) return;
  try {
    const p = Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.type === 'checkbox' ? el.checked : el.value]));
    await call('class.save', { ...p, class_id: c ? c.class_id : undefined });
    toast('저장했습니다'); reload();
  } catch (e) { toast(e.message, 'error'); }
}

function classDetail(box, classId) {
  loader(box, () => Promise.all([call('classes'), call('members.list', { class_id: classId })]), ([classes, members], reload) => {
    const c = classes.find((x) => x.class_id === classId);
    if (!c) { mount(box, empty('학급을 찾을 수 없습니다', '', h('a', { class: 'btn', href: '#/admin/classes' }, '학급 목록'))); return; }
    const active = members.filter((m) => m.active);
    const past = members.filter((m) => !m.active);
    const teachers = active.filter((m) => m.member_role === 'TEACHER');
    const students = active.filter((m) => m.member_role === 'STUDENT');
    const memberRow = (m) => {
      const b = h('button', { class: 'btn sm', onclick: () => memberForm(m, reload) }, '수정');
      return h('tr', null,
        h('td', { 'data-label': '이름' }, nameEl(m.name, m.student_code)),
        h('td', { 'data-label': '이메일' }, h('span', { class: 'sensitive', text: maskEmail(m.email) })),
        h('td', { 'data-label': '학급 역할' }, badge(m.class_role, m.class_role === '담당교사' ? 'lead' : '')),
        h('td', { 'data-label': '좌석', text: m.seat_row ? m.seat_row + '행 ' + m.seat_col + '열' : '-' }),
        h('td', { 'data-label': '기간', text: (m.start_date || '') + ' ~ ' + (m.end_date || '') }),
        h('td', { 'data-label': '계정' }, badge(statusKo(m.account_status), 'st-' + String(m.account_status).toLowerCase())),
        h('td', null, b));
    };
    const table = (rows) => h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
      h('thead', null, h('tr', null, ['이름', '이메일', '학급 역할', '좌석', '기간', '계정', ''].map((t) => h('th', { scope: 'col', text: t })))),
      h('tbody', null, rows.map(memberRow))));
    mount(box,
      h('a', { href: '#/admin/classes', class: 'back' }, icon('back', 18), '학급 목록'),
      h('div', { class: 'page-head' }, h('div', null, h('p', { class: 'eyebrow', text: c.subject_name }), h('h2', { class: 'page-title', text: c.title })),
        h('div', { class: 'row-actions' },
          h('a', { class: 'btn', href: '#/class/' + encodeURIComponent(classId) + '/seats' }, icon('grid', 18), '좌석 편집'),
          h('button', { class: 'btn', onclick: () => memberForm({ class_id: classId }, reload) }, icon('plus', 18), '구성원 추가'))),
      h('div', { class: 'card' }, h('h3', { class: 'card-title', text: '명렬 일괄 등록(CSV)' }),
        rosterTools({ classId, classTitle: c.title, members, onDone: reload }),
        h('p', { class: 'hint', text: '양식을 내려받아 엑셀에서 채운 뒤 CSV로 저장해 올리세요. ‘현재 명렬’을 내려받아 좌석을 고쳐 다시 올려도 됩니다.' })),
      h('div', { class: 'card' }, h('h3', { class: 'card-title', text: '교사 ' + teachers.length + '명' }),
        teachers.length ? table(teachers) : empty('교사가 없습니다', '구성원 추가에서 담당교사·협력교사를 지정하세요.')),
      h('div', { class: 'card' }, h('h3', { class: 'card-title', text: '학생 ' + students.length + '명' }),
        students.length ? table(students) : empty('학생이 없습니다', '위의 ‘CSV 올리기’로 한 번에 등록할 수 있습니다.')),
      past.length ? h('details', { class: 'card' }, h('summary', { text: '종료된 구성원 ' + past.length + '명(인계 기록)' }), table(past)) : null,
      h('p', { class: 'hint', text: '교사가 바뀌면: 기존 교사의 종료일을 입력하고 새 교사를 추가합니다. 기록은 지워지지 않습니다.' }));
  });
}

async function memberForm(m, reload) {
  const isNew = !m.member_id;
  const f = {
    email: h('input', { type: 'email', value: m.email || '', disabled: !isNew, autocapitalize: 'off' }),
    class_role: select(CLASS_ROLES, m.class_role || '학생'),
    seat_row: h('input', { type: 'number', min: '1', max: '12', value: m.seat_row || '' }),
    seat_col: h('input', { type: 'number', min: '1', max: '12', value: m.seat_col || '' }),
    start_date: h('input', { type: 'date', value: m.start_date || '' }),
    end_date: h('input', { type: 'date', value: m.end_date || '' })
  };
  const ok = await modal(isNew ? '구성원 추가' : '구성원 수정', h('div', null,
    field('이메일', f.email, isNew ? '이미 계정이 있어야 합니다. 새 사람은 ‘명단 붙여넣기’를 쓰세요.' : ''),
    field('학급 역할', f.class_role),
    h('div', { class: 'grid two' }, field('좌석 행', f.seat_row), field('좌석 열', f.seat_col)),
    h('div', { class: 'grid two' }, field('시작일', f.start_date), field('종료일', f.end_date, '비우면 계속'))),
  [{ label: '취소', value: false }, { label: '저장', value: true, primary: true }]);
  if (!ok) return;
  try {
    const p = { class_role: f.class_role.value, seat_row: f.seat_row.value, seat_col: f.seat_col.value, start_date: f.start_date.value, end_date: f.end_date.value };
    if (isNew) await call('member.save', { ...p, class_id: m.class_id, email: f.email.value.trim() });
    else await call('member.save', { ...p, member_id: m.member_id });
    toast('저장했습니다'); reload();
  } catch (e) { toast(e.message, 'error'); }
}

// ---------------------------------------------------------------- 연결 점검
function diagTab(box) {
  const serverBox = h('div');
  const run = h('button', { class: 'btn primary' }, icon('refresh', 18), '서버 점검 실행');
  run.onclick = () => busy(run, async () => {
    mount(serverBox, loading('서버를 점검하는 중…'));
    try {
      const d = await call('diag', {}, { timeout: 60000 });
      mount(serverBox, h('div', { class: 'card' },
        h('h3', { class: 'card-title', text: '서버 점검' }),
        h('ul', { class: 'checklist' }, d.checks.map((c) => h('li', { class: c.ok ? 'pass' : 'fail' },
          h('span', { class: 'mark', 'aria-hidden': 'true' }, icon(c.ok ? 'check' : 'x', 18)),
          h('span', { class: 'sr-only', text: c.ok ? '통과' : '확인 필요' }),
          h('strong', { text: c.name }), h('span', { class: 'muted', text: ' — ' + c.detail })))),
        h('p', { class: 'muted small', text: `버전 ${d.version} · 시트 구조 v${d.schema_version} · 서버 시각 ${fmtTime(d.server_time)} (${d.timezone})` })));
    } catch (e) { mount(serverBox, errorBox(e)); }
  });
  mount(box, checkPanel(), h('div', { class: 'toolbar' }, run), serverBox,
    h('p', { class: 'hint', text: 'PC와 휴대폰에서 각각 실행해 주세요. 휴대폰에서만 실패하면 결과 화면을 알려 주시면 호출 방식을 바꿉니다.' }));
}

// ---------------------------------------------------------------- 예시 데이터 · 백업
function dataTab(box) {
  const out = h('div');
  const seed = h('button', { class: 'btn primary' }, '예시 데이터 만들기');
  const clearB = h('button', { class: 'btn danger-outline' }, '예시 데이터 지우기');
  const backup = h('button', { class: 'btn' }, '백업 사본 만들기');
  const testPw = h('input', { type: 'text', autocomplete: 'off', maxlength: '100', placeholder: '예) demo-1234' });
  seed.onclick = () => busy(seed, async () => {
    const pw = testPw.value.trim();
    if (pw && pw.length < 8) { toast('시험용 비밀번호는 8자 이상이어야 합니다.', 'error'); return; }
    const r = await call('seedDemo', pw ? { test_password: pw } : {}, { timeout: 120000 });
    const k = r.counts || {};
    const shown = r.test_password ? r.credentials.filter((c) => c.role === 'TEACHER' || /student0[1-5]@/.test(c.email)) : r.credentials;
    mount(out, h('div', { class: 'card' },
      h('h3', { class: 'card-title', text: '예시 데이터를 만들었습니다' }),
      h('p', { class: 'small', text: '가상 학급 ' + (k.classes || 1) + '개(수학·영어), 가상 학생 ' + r.students + '명, 문항 ' + (k.items || 0) + '개, 지난 수업 ' + (k.sessions || 0) + '회(관찰 ' + (k.observations || 0) + '건), 풀이 기록 ' + (k.attempts || 0) + '건, 진단 ' + (k.diagnoses || 0) + '회.' }),
      h('p', { class: 'small', text: r.test_password
        ? '시험 모드: 모든 예시 계정(teacher1~3, student01~30@demo.link)이 입력한 비밀번호로 바로 로그인됩니다. 아래는 그중 일부입니다.'
        : '아래 계정으로 로그인해 볼 수 있습니다(처음 로그인 때 새 비밀번호 설정).' }),
      h('div', { class: 'table-wrap' }, h('table', { class: 'table compact' },
        h('thead', null, h('tr', null, ['역할', '이메일', r.test_password ? '비밀번호' : '임시 비밀번호'].map((t) => h('th', { text: t })))),
        h('tbody', null, shown.map((c) => h('tr', null, h('td', { text: c.name }), h('td', null, h('code', { text: c.email })), h('td', null, h('code', { class: 'sensitive', text: c.temp_pw || c.password }))))))),
      h('a', { class: 'btn sm', href: '#/home' }, '홈에서 학급 보기')));
  });
  clearB.onclick = async () => {
    if (!(await confirmBox('예시 데이터 지우기', '@demo.link 계정과 [예시] 학급, 그 학급의 기록을 모두 지웁니다. 실제 데이터는 그대로입니다.', '지우기', true))) return;
    busy(clearB, async () => { const r = await call('clearDemo', {}, { timeout: 60000 }); mount(out, h('p', { class: 'notice', text: '예시 데이터 ' + r.removed + '행을 지웠습니다.' })); });
  };
  backup.onclick = () => busy(backup, async () => {
    const r = await call('backup', {}, { timeout: 120000 });
    mount(out, h('div', { class: 'notice' }, '백업 사본을 만들었습니다: ', h('strong', { text: r.name }), h('br'),
      h('span', { class: 'small', text: '내 드라이브에 있습니다. 공유하지 마세요.' })));
  });
  mount(box,
    h('div', { class: 'grid two' },
      h('div', { class: 'card' }, h('h3', { class: 'card-title', text: '예시 데이터' }),
        h('p', { class: 'small muted', text: '심의와 동의가 정리되기 전에는 예시 데이터로만 시연합니다. 이미 여러 차시가 진행된 상태로 만듭니다: 수학·영어 학급, 교사 3명, 가상 학생 30명, 공개 문항, 지난 수업 관찰·지원 기록, 학생 자율 연습·진단 기록, 공지.' }),
        field('시험용 비밀번호(선택)', testPw, '넣으면 모든 예시 계정이 이 비밀번호로 바로 로그인됩니다(시험 모드). 비우면 교사 3명·학생 3명에게 임시 비밀번호를 발급합니다.'),
        h('div', { class: 'row-actions' }, clearB, seed)),
      h('div', { class: 'card' }, h('h3', { class: 'card-title', text: '백업' }),
        h('p', { class: 'small muted', text: '현재 시트 전체를 같은 Drive에 사본으로 저장합니다. 매월 1회 권장. 백업에도 같은 보호·보존 기간이 적용됩니다.' }),
        h('div', { class: 'row-actions' }, backup))),
    out);
}
