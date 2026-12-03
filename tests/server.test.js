// node --test tests/  — Code.gs를 가짜 시트에서 실행해 1차 인수 기준을 시험한다.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createEnv } = require('./gas-fake');

function boot(opts) {
  const env = createEnv(opts);
  env.ctx.setup();
  const owner = env.sheetRows('Accounts').find((r) => r.role === 'SUPER');
  return { env, owner };
}
function ok(res) { assert.equal(res.ok, true, JSON.stringify(res.error)); return res.data; }
function fail(res, code) { assert.equal(res.ok, false, 'expected failure'); if (code) assert.equal(res.error.code, code, res.error.message); return res.error; }

/** 슈퍼관리자 로그인 후 비밀번호 설정까지 */
function superToken(env, owner) {
  const r = ok(env.call('login', { email: owner.email, password: owner.temp_pw }));
  assert.equal(r.mustChange, true);
  const s = ok(env.call('setPassword', { newPassword: 'SuperPass#2026' }, r.token));
  return s.token;
}

test('A3: 빈 시트에서 setup → 15개 시트·열 생성, 다시 실행해도 데이터 유지', () => {
  const { env, owner } = boot();
  const names = env.ss.getSheets().map((s) => s.getName());
  const want = ['Config', 'Accounts', 'Subjects', 'Classes', 'Members', 'Items', 'Activities', 'Attempts', 'Sessions', 'Observations', 'Comments', 'StageLog', 'Notices', 'AuditLog', 'SelfTests'];
  assert.deepEqual(names.sort(), want.slice().sort());
  assert.ok(!names.includes('Sheet1'), '빈 기본 시트는 정리');
  const head = env.ss.getSheetByName('Accounts').getRange(1, 1, 1, 30).getValues()[0].filter(String);
  for (const c of ['email', 'name', 'role', 'status', 'student_code', 'pw_salt', 'pw_hash', 'temp_pw', 'temp_expires']) assert.ok(head.includes(c), c);
  assert.equal(owner.email, 'owner@gmail.com');
  assert.ok(owner.temp_pw, '슈퍼관리자 임시 비밀번호');
  assert.equal(env.sheetRows('Subjects').length, 5);

  // 데이터를 넣고, 열 하나를 지운 뒤 다시 setup
  const tok = superToken(env, owner);
  ok(env.call('class.save', { title: '1-1 수학', subject_id: env.sheetRows('Subjects')[0].subject_id }, tok));
  const before = env.sheetRows('Accounts').length;
  env.cache.clear();
  env.ctx.setup();
  assert.equal(env.sheetRows('Accounts').length, before);
  assert.equal(env.sheetRows('Classes').length, 1);
  assert.equal(env.sheetRows('Subjects').length, 5, '기본 과목은 중복 생성하지 않음');
  assert.equal(env.sheetRows('Config').filter((r) => r.key === 'schema_version').length, 1);
  // 기존 비밀번호는 그대로
  ok(env.call('login', { email: owner.email, password: 'SuperPass#2026' }));
});

test('A3: 없는 열이 생기면 추가만 한다(기존 열 순서 유지)', () => {
  const { env } = boot();
  const sh = env.ss.getSheetByName('Notices');
  // 마지막 열 'active'를 지워 본다
  const lc = sh.getLastColumn();
  sh.getRange(1, lc).setValue('');
  env.appendRaw('Notices', { notice_id: 'N1', title: '공지' });
  env.cache.clear();
  env.ctx.setup();
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  assert.equal(head[0], 'notice_id');
  assert.ok(head.includes('active'));
  assert.equal(env.sheetRows('Notices')[0].title, '공지');
});

test('A1: 가입 → 승인 전 로그인 거부 → 승인 후 로그인', () => {
  const { env, owner } = boot();
  const tok = superToken(env, owner);
  ok(env.call('signup', { email: 'Kim.T@School.kr', password: 'teacherpw1', name: '김교사', role: 'TEACHER' }));
  fail(env.call('signup', { email: 'kim.t@school.kr', password: 'teacherpw1', name: '김교사', role: 'TEACHER' }), 'EXISTS');
  fail(env.call('signup', { email: 'x@y.kr', password: 'short', name: 'x', role: 'TEACHER' }), 'INVALID');
  fail(env.call('signup', { email: 'x@y.kr', password: 'longenough', name: 'x', role: 'SUPER' }), 'INVALID');
  fail(env.call('login', { email: 'kim.t@school.kr', password: 'teacherpw1' }), 'PENDING');
  fail(env.call('login', { email: 'kim.t@school.kr', password: 'wrongwrong' }), 'LOGIN_FAILED');
  const pend = ok(env.call('pending.list', {}, tok));
  assert.equal(pend.length, 1);
  assert.equal(pend[0].email, 'kim.t@school.kr');
  ok(env.call('approve', { email: 'kim.t@school.kr', role: 'TEACHER' }, tok));
  const r = ok(env.call('login', { email: 'KIM.T@school.kr', password: 'teacherpw1' }));
  assert.equal(r.mustChange, false);
  assert.equal(r.user.role, 'TEACHER');
  const me = ok(env.call('me', {}, r.token));
  assert.equal(me.email, 'kim.t@school.kr');
  // 거절된 계정
  ok(env.call('signup', { email: 'bad@x.kr', password: 'password1', name: '거절', role: 'STUDENT' }));
  ok(env.call('reject', { email: 'bad@x.kr' }, tok));
  fail(env.call('login', { email: 'bad@x.kr', password: 'password1' }), 'DISABLED');
  // 비밀번호는 평문으로 저장되지 않음
  const row = env.sheetRows('Accounts').find((a) => a.email === 'kim.t@school.kr');
  assert.ok(!JSON.stringify(row).includes('teacherpw1'));
  assert.match(row.pw_hash, /^\d+\$/);
});

test('A2: 시트에 직접 등록한 계정 → 임시 비밀번호 로그인 → 새 비밀번호 → 임시 칸 삭제', () => {
  const { env } = boot();
  env.appendRaw('Accounts', { email: 'lee@school.kr', name: '이학생', role: 'STUDENT', temp_pw: '1234' });
  env.cache.clear();
  const r = ok(env.call('login', { email: 'lee@school.kr', password: '1234' }));
  assert.equal(r.mustChange, true);
  // 비밀번호 설정 전에는 다른 기능 사용 불가
  fail(env.call('home', {}, r.token), 'MUST_CHANGE_PW');
  fail(env.call('setPassword', { newPassword: '1234' }, r.token), 'INVALID');
  const s = ok(env.call('setPassword', { newPassword: 'newpassword9' }, r.token));
  const row = env.sheetRows('Accounts').find((a) => a.email === 'lee@school.kr');
  assert.equal(row.temp_pw, '');
  assert.equal(row.status, 'APPROVED');
  assert.match(row.student_code, /^S[A-Z2-9]{5}$/);
  ok(env.call('home', {}, s.token));
  fail(env.call('login', { email: 'lee@school.kr', password: '1234' }), 'LOGIN_FAILED');
  ok(env.call('login', { email: 'lee@school.kr', password: 'newpassword9' }));
  // 비밀번호를 바꾸면 이전 토큰은 무효
  fail(env.call('home', {}, r.token), 'AUTH');
});

test('임시 비밀번호 재발급·만료, 로그인 5회 실패 잠금', () => {
  const { env, owner } = boot();
  const tok = superToken(env, owner);
  ok(env.call('signup', { email: 's1@demo.kr', password: 'password1', name: '학생1', role: 'STUDENT' }));
  ok(env.call('approve', { email: 's1@demo.kr', role: 'STUDENT' }, tok));
  const t1 = ok(env.call('login', { email: 's1@demo.kr', password: 'password1' })).token;
  const tmp = ok(env.call('resetTemp', { email: 's1@demo.kr' }, tok));
  fail(env.call('home', {}, t1), 'AUTH');            // 재발급 즉시 이전 토큰 무효
  assert.equal(ok(env.call('login', { email: 's1@demo.kr', password: tmp.temp_pw })).mustChange, true);
  env.offset += 73 * 3600 * 1000;                     // 72시간 지나면 만료
  fail(env.call('login', { email: 's1@demo.kr', password: tmp.temp_pw }), 'LOGIN_FAILED');
  env.offset = 0;
  // 위의 만료 시도가 실패 1회 → 4회 더 틀리면 5회째에 잠김
  for (let i = 0; i < 4; i++) fail(env.call('login', { email: 's1@demo.kr', password: 'wrong-' + i }), 'LOGIN_FAILED');
  fail(env.call('login', { email: 's1@demo.kr', password: 'password1' }), 'LOCKED');
  env.offset += 11 * 60 * 1000;
  ok(env.call('login', { email: 's1@demo.kr', password: 'password1' }));
});

test('토큰 위조·만료·비활성화 반영', () => {
  const { env, owner } = boot();
  const tok = superToken(env, owner);
  const [body, sig] = tok.split('.');
  const forged = Buffer.from(JSON.stringify({ e: owner.email, v: '2', s: 'full', iat: Date.now(), exp: Date.now() + 1e9 })).toString('base64url');
  fail(env.call('users', {}, forged + '.' + sig), 'AUTH');
  fail(env.call('users', {}, body + '.x' + sig.slice(2)), 'AUTH');
  fail(env.call('users', {}, undefined), 'AUTH');
  ok(env.call('signup', { email: 't@x.kr', password: 'password1', name: 'T', role: 'TEACHER' }));
  ok(env.call('approve', { email: 't@x.kr', role: 'TEACHER' }, tok));
  const tt = ok(env.call('login', { email: 't@x.kr', password: 'password1' })).token;
  ok(env.call('home', {}, tt));
  ok(env.call('user.update', { email: 't@x.kr', status: 'DISABLED' }, tok));
  fail(env.call('home', {}, tt), 'AUTH');
  // 시트에서 직접 비활성화하면 캐시(30초) 뒤 반영
  ok(env.call('user.update', { email: 't@x.kr', status: 'APPROVED' }, tok));
  const tt2 = ok(env.call('login', { email: 't@x.kr', password: 'password1' })).token;
  ok(env.call('home', {}, tt2));
  env.setCell('Accounts', (r) => r.email === 't@x.kr', 'status', 'DISABLED');
  env.offset += 31 * 1000;
  fail(env.call('home', {}, tt2), 'AUTH');
  env.offset += 9 * 3600 * 1000;
  fail(env.call('home', {}, tok), 'AUTH');              // 8시간 만료
  // 본인 강등 방지
});

test('A4: 역할·담당 학급 권한 검사', () => {
  const { env, owner } = boot();
  const tok = superToken(env, owner);
  const subj = env.sheetRows('Subjects')[0].subject_id;
  const c1 = ok(env.call('class.save', { title: '1-1', subject_id: subj }, tok)).class_id;
  const c2 = ok(env.call('class.save', { title: '1-2', subject_id: subj }, tok)).class_id;
  const imp = ok(env.call('members.import', { class_id: c1, text: 'email,name,role\nt1@s.kr, 박교사, 담당교사\nst1@s.kr\t학생하나\t학생\t1\t1\nst2@s.kr, 학생둘, 학생, 1, 2' }, tok));
  assert.equal(imp.added, 3);
  const temp = Object.fromEntries(imp.results.map((r) => [r.email, r.temp_pw]));
  function loginNew(email) {
    const r = ok(env.call('login', { email, password: temp[email] }));
    return ok(env.call('setPassword', { newPassword: 'password-' + email }, r.token)).token;
  }
  const tT = loginNew('t1@s.kr');
  const tS = loginNew('st1@s.kr');
  // 학생이 교사·관리 action 호출 → 거부
  for (const a of ['users', 'pending.list', 'approve', 'classes', 'diag', 'seedDemo', 'backup']) fail(env.call(a, { email: 'x@x.kr', role: 'TEACHER' }, tS), 'FORBIDDEN');
  fail(env.call('roster.get', { class_id: c1 }, tS), 'FORBIDDEN');
  // 교사가 관리 action 호출 → 거부
  for (const a of ['users', 'approve', 'resetTemp', 'members.import', 'class.save']) fail(env.call(a, { email: 'st1@s.kr' }, tT), 'FORBIDDEN');
  // 담당 학급은 허용, 담당 아닌 학급은 거부
  const ros = ok(env.call('roster.get', { class_id: c1 }, tT));
  assert.equal(ros.students.length, 2);
  assert.ok(ros.students.every((s) => !('name' in s)), '기본은 이름 없이 코드만');
  fail(env.call('roster.get', { class_id: c2 }, tT), 'FORBIDDEN');
  const rev = ok(env.call('roster.get', { class_id: c1, reveal: true }, tT));
  assert.deepEqual(rev.students.map((s) => s.name), ['학생하나', '학생둘']);
  assert.ok(env.sheetRows('AuditLog').some((l) => l.action === 'roster.reveal'));
  // 클라이언트가 역할을 보내도 무시
  fail(env.call('users', { role: 'SUPER' }, tT), 'FORBIDDEN');
  // 학생 홈에는 타인 정보 없음
  const sh = ok(env.call('home', {}, tS));
  const txt = JSON.stringify(sh);
  assert.ok(!txt.includes('st2@s.kr') && !txt.includes('학생둘') && !txt.includes('박교사'));
  assert.equal(sh.classes.length, 1);
  // 인계: 종료일이 지나면 담당 해제
  const mem = ok(env.call('members.list', { class_id: c1 }, tok)).find((m) => m.email === 't1@s.kr');
  ok(env.call('member.save', { member_id: mem.member_id, end_date: '2020-01-01' }, tok));
  fail(env.call('roster.get', { class_id: c1 }, tT), 'FORBIDDEN');
});

test('A9: 1/2, -3, =1+1, <img> 가 그대로 저장·반환', () => {
  const { env, owner } = boot();
  const tok = superToken(env, owner);
  const vals = ['1/2', '-3', '=1+1', '<img src=x onerror=alert(1)>', '@me', "'quoted", '2026-03-02'];
  for (const v of vals) {
    ok(env.call('signup', { email: 'v' + vals.indexOf(v) + '@x.kr', password: 'password1', name: v, role: 'STUDENT' }));
  }
  const users = ok(env.call('users', {}, tok));
  for (const v of vals) assert.ok(users.some((u) => u.name === v), '이름 ' + v + ' 왕복 실패: ' + users.map((u) => u.name).join(' | '));
  // 시트 원본에도 수식이 아닌 글자로 저장됨
  const raw = env.ss.getSheetByName('Accounts').data.flat();
  assert.ok(!raw.some((c) => c && typeof c === 'object' && c.formula), '수식으로 저장된 칸이 없어야 함');
  // 연결 점검의 왕복 시험도 통과
  const d = ok(env.call('diag', {}, tok));
  const rt = d.checks.find((c) => c.name === '입력 그대로 저장');
  assert.equal(rt.ok, true, rt.detail);
  assert.ok(d.checks.every((c) => c.ok), JSON.stringify(d.checks));
  assert.ok(!env.sheetRows('Config').some((r) => String(r.key).startsWith('__diag')), '점검 임시 행 정리');
});

test('A8(1차 범위): 응답에 비밀번호·해시·임시 비밀번호가 실리지 않음', () => {
  const { env, owner } = boot();
  const tok = superToken(env, owner);
  for (const a of ['users', 'pending.list', 'home', 'me']) {
    const s = JSON.stringify(ok(env.call(a, {}, tok)));
    assert.ok(!/pw_hash|pw_salt|"temp_pw"/.test(s), a);
  }
});

test('예시 데이터 만들기·로그인·지우기', () => {
  const { env, owner } = boot();
  const tok = superToken(env, owner);
  ok(env.call('signup', { email: 'real@s.kr', password: 'password1', name: '실사용자', role: 'TEACHER' }));
  const d = ok(env.call('seedDemo', {}, tok));
  assert.equal(d.students, 30);
  assert.equal(d.credentials.length, 6, '교사 3명 + 학생 3명 임시 비밀번호');
  fail(env.call('seedDemo', {}, tok), 'EXISTS');
  const t1 = d.credentials.find((c) => c.email === 'teacher1@demo.link');
  const r = ok(env.call('login', { email: t1.email, password: t1.temp_pw }));
  const tt = ok(env.call('setPassword', { newPassword: 'demo-teacher-1' }, r.token)).token;
  const ros = ok(env.call('roster.get', { class_id: 'DEMO-C1' }, tt));
  assert.equal(ros.students.length, 30);
  assert.equal(new Set(ros.students.map((s) => s.code)).size, 30, '학생 코드 고유');
  assert.deepEqual([ros.students[29].seat_row, ros.students[29].seat_col], [5, 6]);
  const s1 = d.credentials.find((c) => c.role === 'STUDENT');
  assert.equal(ok(env.call('login', { email: s1.email, password: s1.temp_pw })).mustChange, true);
  const cl = ok(env.call('clearDemo', {}, tok));
  assert.ok(cl.removed >= 64);
  const emails = env.sheetRows('Accounts').map((a) => a.email);
  assert.ok(emails.includes('real@s.kr') && emails.includes(owner.email));
  assert.ok(!emails.some((e) => e.endsWith('@demo.link')));
  assert.equal(env.sheetRows('Classes').length, 0);
  for (const name of ['Items', 'Sessions', 'Observations', 'Comments', 'Activities', 'Attempts', 'SelfTests', 'Notices', 'Members']) {
    assert.equal(env.sheetRows(name).length, 0, name + ' 예시 행 모두 지움');
  }
  assert.equal(env.sheetRows('Subjects').length, 5, '과목은 그대로');
  fail(env.call('home', {}, tt), 'AUTH');
});

test('가입 신청 시간당 한도', () => {
  const { env } = boot();
  env.setCell('Config', (r) => r.key === 'signup_per_hour', 'value', '3');
  env.cache.clear();
  for (let i = 0; i < 3; i++) ok(env.call('signup', { email: `r${i}@x.kr`, password: 'password1', name: 'r', role: 'STUDENT' }));
  fail(env.call('signup', { email: 'r9@x.kr', password: 'password1', name: 'r', role: 'STUDENT' }), 'RATE_LIMIT');
  env.offset += 61 * 60 * 1000;
  ok(env.call('signup', { email: 'r9@x.kr', password: 'password1', name: 'r', role: 'STUDENT' }));
});

test('캐시가 비어도 시트에서 복구(토큰 키는 Properties에서)', () => {
  const { env, owner } = boot();
  const tok = superToken(env, owner);
  env.cache.clear();
  const p0 = env.calls.props;
  ok(env.call('users', {}, tok));
  ok(env.call('users', {}, tok));
  assert.equal(env.calls.props - p0, 1, 'Properties는 캐시가 비었을 때 한 번만 읽음');
  env.cacheDisabled = true;
  ok(env.call('users', {}, tok));
});

test('본인 슈퍼관리자 강등·비활성 방지, 잘못된 입력', () => {
  const { env, owner } = boot();
  const tok = superToken(env, owner);
  fail(env.call('user.update', { email: owner.email, role: 'TEACHER' }, tok), 'INVALID');
  fail(env.call('user.update', { email: owner.email, status: 'DISABLED' }, tok), 'INVALID');
  fail(env.call('nope', {}, tok), 'UNKNOWN_ACTION');
  const bad = env.ctx.doPost({ postData: { contents: '{not json' } });
  assert.equal(JSON.parse(bad.getContent()).error.code, 'BAD_REQUEST');
  const ping = JSON.parse(env.ctx.doGet({}).getContent());
  assert.equal(ping.data.ping, true);
  fail(env.call('class.save', { title: 'x'.repeat(61), subject_id: env.sheetRows('Subjects')[0].subject_id }, tok), 'INVALID');
  fail(env.call('members.import', { class_id: 'C-NONE', text: 'a@b.kr,이름' }, tok), 'NOT_FOUND');
});

test('setup: 이메일을 읽지 못하면 계정을 만들지 않고 안내', () => {
  const env = createEnv({ ownerEmail: '' });
  env.ctx.setup();
  assert.equal(env.sheetRows('Accounts').length, 0);
  assert.ok(env.logs.some((l) => l.includes('Accounts 시트')));
});

test('A10: 코드와 화면에 금지 용어 0건', () => {
  const root = path.join(__dirname, '..');
  const banned = '기간' + '제';
  const files = [];
  (function walk(d) {
    for (const f of fs.readdirSync(d)) {
      const p = path.join(d, f);
      if (['node_modules', '.git', 'docs', 'vendor'].includes(f)) continue;
      if (fs.statSync(p).isDirectory()) walk(p);
      else if (/\.(js|gs|html|css|json|md)$/.test(f)) files.push(p);
    }
  })(root);
  const hits = files.filter((f) => fs.readFileSync(f, 'utf8').includes(banned));
  assert.deepEqual(hits, []);
});

test('명렬 CSV 등록: 학급 구성원·계정만·기존 구성원 수정·오류 줄', () => {
  const { env, owner } = boot();
  const tok = superToken(env, owner);
  const subj = env.sheetRows('Subjects')[0].subject_id;
  const c1 = ok(env.call('class.save', { title: '1-1', subject_id: subj }, tok)).class_id;
  const r1 = ok(env.call('members.import', { class_id: c1, rows: [
    { email: 'a@s.kr', name: '가', seat_row: '1', seat_col: '1' },
    { email: 'b@s.kr', name: '나', seat_row: '1', seat_col: '1' },          // 같은 자리
    { email: 'c@s.kr', name: '다', seat_row: '2' },                         // 열 없음
    { email: 'A@s.kr', name: '가2' },                                      // 파일 내 중복
    { email: 't@s.kr', name: '교', class_role: '담당교사', seat_row: '3', seat_col: '3' }
  ] }, tok));
  assert.equal(r1.added, 2);
  assert.equal(r1.failed, 3);
  assert.match(r1.results[1].note, /이미 다른 학생 자리/);
  const tMem = env.sheetRows('Members').find((m) => m.email === 't@s.kr');
  assert.equal(tMem.member_role, 'TEACHER');
  assert.equal(tMem.seat_row, '', '교사는 좌석 없음');
  // 다시 올리면: 기존 구성원 좌석 수정, 중복 추가 없음
  const r2 = ok(env.call('members.import', { class_id: c1, rows: [{ email: 'a@s.kr', name: '가', seat_row: '2', seat_col: '2' }, { email: 'b@s.kr', name: '나', seat_row: '1', seat_col: '1' }] }, tok));
  assert.equal(r2.updated, 1);
  assert.equal(r2.added, 1);
  assert.equal(r2.accounts, 0, '기존 계정은 새로 만들지 않음');
  assert.equal(env.sheetRows('Members').filter((m) => m.email === 'a@s.kr').length, 1);
  // 역할이 맞지 않으면 거부
  const r3 = ok(env.call('members.import', { class_id: c1, rows: [{ email: 'a@s.kr', name: '가', class_role: '협력교사' }] }, tok));
  assert.match(r3.results[0].note, /역할/);
  // 학급 없이 계정만
  const r4 = ok(env.call('members.import', { rows: [{ email: 'z@s.kr', name: '제트', class_role: '협력교사' }] }, tok));
  assert.equal(r4.accounts, 1);
  assert.equal(r4.added, 0);
  assert.equal(env.sheetRows('Accounts').find((a) => a.email === 'z@s.kr').role, 'TEACHER');
  fail(env.call('members.import', { rows: new Array(301).fill({ email: 'x@x.kr' }) }, tok), 'INVALID');
});

test('좌석 배치 저장: 권한·통로·중복·미지정·학급 설정 변경 후 유지', () => {
  const { env, owner } = boot();
  const tok = superToken(env, owner);
  const d = ok(env.call('seedDemo', {}, tok));
  const t1 = d.credentials.find((c) => c.email === 'teacher1@demo.link');
  const tt = ok(env.call('setPassword', { newPassword: 'teacher-pass-1' }, ok(env.call('login', { email: t1.email, password: t1.temp_pw })).token)).token;
  const ros = ok(env.call('roster.get', { class_id: 'DEMO-C1' }, tt));
  const codes = ros.students.map((s) => s.code);
  // 7열×5행, 4열을 통로로, 학생 29명 배치 + 1명 미지정
  const blocked = [1, 2, 3, 4, 5].map((r) => r + ':4');
  const cells = [];
  for (let r = 1; r <= 5; r++) for (let c = 1; c <= 7; c++) if (c !== 4) cells.push([r, c]);
  const seats = codes.slice(0, 29).map((code, i) => ({ code, row: cells[i][0], col: cells[i][1] }));
  const w0 = env.calls.setValue;
  const r = ok(env.call('seats.save', { class_id: 'DEMO-C1', cols: 7, rows: 5, blocked, seats }, tt));
  assert.equal(r.placed, 29);
  assert.ok(env.calls.setValue - w0 < 10, '좌석은 열 단위로 한 번에 저장');
  const after = ok(env.call('roster.get', { class_id: 'DEMO-C1' }, tt));
  assert.deepEqual(after.class.layout, { cols: 7, rows: 5, blocked });
  const s29 = after.students.find((s) => s.code === codes[29]);
  assert.deepEqual([s29.seat_row, s29.seat_col], [0, 0], '목록에 없는 학생은 미지정');
  assert.ok(!after.students.some((s) => s.seat_col === 4));
  // 오류: 통로 칸, 같은 칸, 다른 학급 코드, 범위 밖
  fail(env.call('seats.save', { class_id: 'DEMO-C1', cols: 7, rows: 5, blocked, seats: [{ code: codes[0], row: 1, col: 4 }] }, tt), 'INVALID');
  fail(env.call('seats.save', { class_id: 'DEMO-C1', cols: 7, rows: 5, seats: [{ code: codes[0], row: 1, col: 1 }, { code: codes[1], row: 1, col: 1 }] }, tt), 'INVALID');
  fail(env.call('seats.save', { class_id: 'DEMO-C1', cols: 7, rows: 5, seats: [{ code: 'SNOPE1', row: 1, col: 1 }] }, tt), 'INVALID');
  fail(env.call('seats.save', { class_id: 'DEMO-C1', cols: 7, rows: 5, seats: [{ code: codes[0], row: 6, col: 1 }] }, tt), 'INVALID');
  // 학생·담당 아닌 교사는 거부
  const s1 = d.credentials.find((c) => c.role === 'STUDENT');
  const ts = ok(env.call('setPassword', { newPassword: 'student-pass-1' }, ok(env.call('login', { email: s1.email, password: s1.temp_pw })).token)).token;
  fail(env.call('seats.save', { class_id: 'DEMO-C1', seats: [] }, ts), 'FORBIDDEN');
  ok(env.call('signup', { email: 'other@t.kr', password: 'password1', name: 'O', role: 'TEACHER' }));
  ok(env.call('approve', { email: 'other@t.kr', role: 'TEACHER' }, tok));
  const to = ok(env.call('login', { email: 'other@t.kr', password: 'password1' })).token;
  fail(env.call('seats.save', { class_id: 'DEMO-C1', seats: [] }, to), 'FORBIDDEN');
  // 학급 설정에서 크기를 줄이면 범위 밖 통로는 정리, 안쪽은 유지
  const cls = ok(env.call('classes', {}, tok)).find((c) => c.class_id === 'DEMO-C1');
  ok(env.call('class.save', { class_id: 'DEMO-C1', title: cls.title, subject_id: cls.subject_id, cols: 7, rows: 3 }, tok));
  const c2 = ok(env.call('classes', {}, tok)).find((c) => c.class_id === 'DEMO-C1');
  assert.deepEqual(c2.layout.blocked, ['1:4', '2:4', '3:4']);
});

// ---------------------------------------------------------------- 2차: 수업 콕핏
function demoTeachers(env, tok) {
  const d = ok(env.call('seedDemo', { minimal: true }, tok));
  const login = (email, pw) => {
    const c = d.credentials.find((x) => x.email === email);
    const r = ok(env.call('login', { email, password: c.temp_pw }));
    return ok(env.call('setPassword', { newPassword: pw }, r.token)).token;
  };
  return { d, t1: login('teacher1@demo.link', 'teacher-pass-1'), t2: login('teacher2@demo.link', 'teacher-pass-2'),
    s1: login('student01@demo.link', 'student-pass-1') };
}

test('콕핏: 두 교사가 같은 세션 · 신호 기록 · 재전송 중복 0 · 태그 수정 · 취소', () => {
  const { env, owner } = boot();
  const tok = superToken(env, owner);
  const { t1, t2, s1 } = demoTeachers(env, tok);
  const a = ok(env.call('session.start', { class_id: 'DEMO-C1' }, t1));
  assert.equal(a.joined, false);
  assert.equal(a.students.length, 30);
  assert.ok(a.students.every((s) => !('name' in s)), '기본은 코드명');
  assert.equal(a.session.current_phase, 'intro');
  assert.ok(a.tags.includes('#부호혼동'));
  const b = ok(env.call('session.start', { class_id: 'DEMO-C1' }, t2));
  assert.equal(b.joined, true);
  assert.equal(b.session.session_id, a.session.session_id, '두 번째 교사는 같은 세션에 합류');
  assert.equal(b.my_role, '협력교사');
  const sid = a.session.session_id, code = a.students[0].code;

  // 노랑 기록 → 같은 client_event_id로 재전송 → 1건
  const o1 = ok(env.call('obs.upsert', { session_id: sid, client_event_id: 'ce-1', student_code: code, signal: 'Y' }, t1));
  ok(env.call('obs.upsert', { session_id: sid, client_event_id: 'ce-1', student_code: code, signal: 'Y' }, t1));
  // 태그 고르기 = 같은 기록에 합치기
  ok(env.call('obs.upsert', { session_id: sid, client_event_id: 'ce-1', student_code: code, signal: 'Y', tags: ['부호혼동', '#교구필요'], memo: '수직선 방향 반대로 셈' }, t1));
  const rows = env.sheetRows('Observations');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].tags, '#부호혼동 #교구필요');
  assert.equal(rows[0].author_role, '담당교사');
  assert.equal(rows[0].phase, 'intro');
  // 다른 교사는 내 기록을 못 고침
  fail(env.call('obs.upsert', { session_id: sid, client_event_id: 'ce-1', student_code: code, signal: 'G' }, t2), 'FORBIDDEN');
  // 갱신: rev가 같으면 unchanged, 바뀌면 목록
  const p1 = ok(env.call('radar.poll', { session_id: sid, rev: o1.rev }, t2));
  assert.equal(p1.obs.length, 1);
  assert.equal(p1.obs[0].mine, false);
  assert.ok(!JSON.stringify(p1).includes('@demo.link'), '응답에 이메일 없음');
  const p2 = ok(env.call('radar.poll', { session_id: sid, rev: p1.rev }, t2));
  assert.equal(p2.unchanged, true);
  // 취소(되돌리기)
  ok(env.call('obs.void', { session_id: sid, client_event_id: 'ce-1' }, t1));
  fail(env.call('obs.void', { session_id: sid, client_event_id: 'ce-1' }, t2), 'FORBIDDEN');
  assert.equal(env.sheetRows('Observations')[0].voided, 'TRUE');
  const p3 = ok(env.call('radar.poll', { session_id: sid, rev: p2.rev }, t2));
  assert.equal(p3.obs[0].v, true);
  // 잘못된 입력·권한
  fail(env.call('obs.upsert', { session_id: sid, client_event_id: 'x', student_code: 'SNOPE', signal: 'G' }, t1), 'INVALID');
  fail(env.call('obs.upsert', { session_id: sid, client_event_id: 'x', student_code: code, signal: 'B' }, t1), 'INVALID');
  fail(env.call('obs.upsert', { session_id: sid, client_event_id: 'x', student_code: code, signal: 'G', memo: 'x'.repeat(201) }, t1), 'INVALID');
  fail(env.call('radar.poll', { session_id: sid }, s1), 'FORBIDDEN');
  fail(env.call('session.start', { class_id: 'DEMO-C1' }, s1), 'FORBIDDEN');
  ok(env.call('signup', { email: 'other@t.kr', password: 'password1', name: 'O', role: 'TEACHER' }));
  ok(env.call('approve', { email: 'other@t.kr', role: 'TEACHER' }, tok));
  const to = ok(env.call('login', { email: 'other@t.kr', password: 'password1' })).token;
  fail(env.call('radar.poll', { session_id: sid }, to), 'FORBIDDEN');
  fail(env.call('obs.upsert', { session_id: sid, client_event_id: 'z', student_code: code, signal: 'G' }, to), 'FORBIDDEN');
});

test('콕핏: 레이더 분담(먼저 누른 교사만) · 지원 완료 · 구간 · 종료 · 캐시 없이 복구', () => {
  const { env, owner } = boot();
  const tok = superToken(env, owner);
  const { t1, t2 } = demoTeachers(env, tok);
  const st = ok(env.call('session.start', { class_id: 'DEMO-C1' }, t1));
  const sid = st.session.session_id, [c1, c2] = st.students.map((s) => s.code);
  const r = ok(env.call('obs.upsert', { session_id: sid, client_event_id: 'r1', student_code: c1, signal: 'R', tags: ['#선수개념'] }, t1)).obs;
  assert.equal(r.cs, 'OPEN');
  ok(env.call('case.claim', { session_id: sid, obs_id: r.id }, t2));
  const e = fail(env.call('case.claim', { session_id: sid, obs_id: r.id }, t1), 'CONFLICT');
  assert.match(e.message, /협력교사/);
  const pv = ok(env.call('radar.poll', { session_id: sid }, t1)).obs[0];
  assert.equal(pv.cs, 'CLAIMED');
  assert.equal(pv.cbRole, '협력교사');
  assert.equal(pv.cbMe, false);
  ok(env.call('case.resolve', { session_id: sid, obs_id: r.id, support_method: '1:1 수직선' }, t2));
  fail(env.call('case.claim', { session_id: sid, obs_id: r.id }, t1), 'CONFLICT');
  // 빨강 → 초록으로 고치면 열린 요청이 닫힘
  ok(env.call('obs.upsert', { session_id: sid, client_event_id: 'r2', student_code: c2, signal: 'R' }, t1));
  ok(env.call('obs.upsert', { session_id: sid, client_event_id: 'r2', student_code: c2, signal: 'G' }, t1));
  // 구간 이동
  const ph = ok(env.call('session.setPhase', { session_id: sid, phase: 'concept' }, t2));
  assert.equal(ph.session.current_phase, 'concept');
  assert.equal(ph.session.phase_log.length, 2);
  fail(env.call('session.setPhase', { session_id: sid, phase: 'nope' }, t2), 'INVALID');
  const g = ok(env.call('obs.upsert', { session_id: sid, client_event_id: 'g1', student_code: c2, signal: 'G' }, t2)).obs;
  assert.equal(g.ph, 'concept');
  // 캐시가 모두 지워져도 시트에서 같은 상태로 복구
  const before = ok(env.call('radar.poll', { session_id: sid }, t1));
  env.cache.clear();
  const after = ok(env.call('radar.poll', { session_id: sid }, t1));
  const strip = (o) => o.obs.map(({ id, code, sig, cs, v, ph: p, tags }) => ({ id, code, sig, cs, v, p, tags }));
  assert.deepEqual(strip(after), strip(before));
  assert.equal(after.session.current_phase, 'concept');
  // 종료 → 같은 날 다시 시작하면 새 세션
  ok(env.call('session.end', { session_id: sid }, t1));
  assert.equal(env.sheetRows('Sessions')[0].status, 'ENDED');
  const again = ok(env.call('session.start', { class_id: 'DEMO-C1' }, t1));
  assert.notEqual(again.session.session_id, sid);
  assert.equal(again.obs.length, 0, '새 세션은 관찰 0건');
  // 진행 중 세션 목록
  const live = ok(env.call('session.live', {}, t2));
  assert.equal(live.length, 1);
  // 예시 데이터 지우기 → 관찰도 정리, 캐시 무효화
  ok(env.call('clearDemo', {}, tok));
  assert.equal(env.sheetRows('Observations').length, 0);
  assert.equal(env.sheetRows('Sessions').length, 0);
});

test('콕핏: 갱신 요청은 바뀐 것이 없으면 시트를 읽지 않음(빠른 경로)', () => {
  const { env, owner } = boot();
  const tok = superToken(env, owner);
  const { t1 } = demoTeachers(env, tok);
  const st = ok(env.call('session.start', { class_id: 'DEMO-C1' }, t1));
  const sid = st.session.session_id;
  const p = ok(env.call('radar.poll', { session_id: sid, rev: st.rev }, t1));
  assert.equal(p.unchanged, true);
  // 시트 읽기 횟수 측정
  let reads = 0;
  const orig = env.ss.getSheetByName('Observations').getRange.bind(env.ss.getSheetByName('Observations'));
  for (const sh of env.ss.getSheets()) { const g = sh.getRange.bind(sh); sh.getRange = (...a) => { reads++; return g(...a); }; }
  for (let i = 0; i < 5; i++) assert.equal(ok(env.call('radar.poll', { session_id: sid, rev: st.rev }, t1)).unchanged, true);
  assert.equal(reads, 0, '빠른 경로에서 시트 읽기 0회');
  void orig;
});

// ---------------------------------------------------------------- 문항은행
test('문항은행: 유형별 검사 · 판(version) · 상태 · 목록 · CSV 등록 · 권한', () => {
  const { env, owner } = boot();
  const tok = superToken(env, owner);
  const { t1, s1 } = demoTeachers(env, tok);
  const math = env.sheetRows('Subjects').find((s) => s.name === '수학').subject_id;
  const base = { subject_id: math, unit: '정수와 유리수의 덧셈', stage: '중등', difficulty: 2 };
  // 객관식
  const c = ok(env.call('item.save', { ...base, type: 'CHOICE', stem: '(+3) + (−5) 의 값은?', choices: ['2', '-2', '8', '-8'], answer: '2', hints: ['수직선에서 오른쪽으로 3', ''] }, t1));
  assert.equal(c.version, 1);
  assert.equal(c.status, 'DRAFT');
  assert.deepEqual(c.hints, ['수직선에서 오른쪽으로 3']);
  fail(env.call('item.save', { ...base, type: 'CHOICE', stem: 'x', choices: ['1'], answer: '1' }, t1), 'INVALID');
  fail(env.call('item.save', { ...base, type: 'CHOICE', stem: 'x', choices: ['1', '2'], answer: '3' }, t1), 'INVALID');
  // 수치: 여러 표현 허용, 읽을 수 없으면 거부
  const n = ok(env.call('item.save', { ...base, type: 'NUMERIC', stem: '(−1/2) + (+1/3)', answer: '−1/6', require_reduced: true }, t1));
  assert.equal(n.require_reduced, true);
  fail(env.call('item.save', { ...base, type: 'NUMERIC', stem: 'x', answer: '1/0' }, t1), 'INVALID');
  fail(env.call('item.save', { ...base, type: 'NUMERIC', stem: 'x', answer: '약 3' }, t1), 'INVALID');
  // 단계 검사
  fail(env.call('item.save', { ...base, stage: '고등', type: 'TEXT', stem: 'x', answer: 'y' }, t1), 'INVALID');
  // 서술은 정답 없이 가능
  ok(env.call('item.save', { ...base, type: 'ESSAY', stem: '왜 그런지 설명하시오.' }, t1));
  // 수정 → 2판, 1판은 남음
  const c2 = ok(env.call('item.save', { ...base, item_id: c.item_id, type: 'CHOICE', stem: '(+3) + (−5) = ?', choices: ['2', '-2', '8'], answer: '2' }, tok));
  assert.equal(c2.version, 2);
  assert.equal(env.sheetRows('Items').filter((r) => r.item_id === c.item_id).length, 2);
  const hist = ok(env.call('item.history', { item_id: c.item_id }, t1));
  assert.deepEqual(hist.map((h) => h.version), [2, 1]);
  // 게시 → 목록은 최신 판만
  ok(env.call('item.status', { item_id: c.item_id, status: 'PUBLISHED' }, t1));
  const list = ok(env.call('items.list', {}, t1));
  assert.equal(list.length, 3);
  const lc = list.find((x) => x.item_id === c.item_id);
  assert.deepEqual([lc.version, lc.status, lc.stem], [2, 'PUBLISHED', '(+3) + (−5) = ?']);
  // A9: 수식·태그 그대로
  const weird = ok(env.call('item.save', { ...base, type: 'TEXT', stem: '=1+1 <img src=x> $\\frac{1}{2}$', answer: '-3|−3' }, t1));
  assert.equal(ok(env.call('items.list', {}, t1)).find((x) => x.item_id === weird.item_id).stem, '=1+1 <img src=x> $\\frac{1}{2}$');
  // CSV 등록
  const imp = ok(env.call('items.import', { rows: [
    { _line: 2, subject: '수학', unit: '덧셈', type: '수치', stem: '(−7) + (+4)', answer: '-3' },
    { _line: 3, subject: '수학', type: '객관식', stem: '1/2 + 1/3', choices: ['5/6', '2/5'], answer: '1' },
    { _line: 4, subject: '없는과목', type: '단답', stem: 'x', answer: 'y' },
    { _line: 5, subject: '국어', type: '서술', stem: '근거를 들어 쓰시오.' }
  ] }, t1));
  assert.deepEqual([imp.added, imp.failed], [3, 1]);
  assert.match(imp.results[2].note, /없는과목/);
  // 학생은 문항(정답 포함)을 볼 수 없음
  fail(env.call('items.list', {}, s1), 'FORBIDDEN');
  fail(env.call('item.save', { ...base, type: 'TEXT', stem: 'x', answer: 'y' }, s1), 'FORBIDDEN');
});

test('유리수 읽기', () => {
  const { env } = boot();
  const R = (s) => { const r = env.ctx.parseRational_(s); return r ? r.n + '/' + r.d : null; };
  assert.equal(R('-1/2'), '-1/2');
  assert.equal(R('−1/2'), '-1/2');
  assert.equal(R('-0.5'), '-1/2');
  assert.equal(R('-2/4'), '-1/2');
  assert.equal(R('(-3)'), '-3/1');
  assert.equal(R('1/-2'), '-1/2');
  assert.equal(R('.25'), '1/4');
  assert.equal(R('1/0'), null);
  assert.equal(R('abc'), null);
});

// ---------------------------------------------------------------- v2.1 스스로 학습 · 다회차 예시 데이터

function fullDemo() {
  const { env, owner } = boot();
  const tok = superToken(env, owner);
  const d = ok(env.call('seedDemo', { test_password: 'demo-1234' }, tok));
  const login = (email) => ok(env.call('login', { email, password: 'demo-1234' })).token;
  return { env, tok, d, login };
}

test('예시 데이터(시험 모드): 다회차 수업·문항·풀이·진단이 이미 쌓인 상태, 모든 예시 계정 바로 로그인', () => {
  const { env, d, login } = fullDemo();
  assert.equal(d.test_password, true);
  assert.equal(d.credentials.length, 33, '교사 3 + 학생 30');
  assert.ok(d.credentials.every((c) => !c.temp_pw));
  const k = d.counts;
  assert.equal(k.classes, 2);
  assert.ok(k.items >= 45, 'items ' + k.items);
  assert.ok(k.sessions >= 15, 'sessions ' + k.sessions);
  assert.ok(k.observations >= 200, 'obs ' + k.observations);
  assert.ok(k.attempts >= 1000, 'attempts ' + k.attempts);
  assert.ok(k.diagnoses >= 30, 'diag ' + k.diagnoses);
  // 비밀번호 평문 없음, 임시 비밀번호 없이 바로 로그인(새 비밀번호 설정 없음)
  const accts = env.sheetRows('Accounts').filter((a) => a.email.endsWith('@demo.link'));
  assert.equal(accts.length, 33);
  assert.ok(accts.every((a) => !a.temp_pw && /^\d+\$/.test(a.pw_hash)));
  assert.equal(ok(env.call('login', { email: 'student17@demo.link', password: 'demo-1234' })).mustChange, false);
  // 지난 수업: 모두 끝났고 날짜가 오늘보다 앞, 관찰 위치(obs_from_row)가 맞아서 세션 상태를 다시 만들 수 있음
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());
  const sess = env.sheetRows('Sessions');
  assert.ok(sess.every((s) => s.status === 'ENDED' && String(s.date) < today));
  const t1 = login('teacher1@demo.link');
  const mid = sess.filter((x) => x.class_id === 'DEMO-C1')[3];
  const one = ok(env.call('session.state', { session_id: mid.session_id }, t1));
  const want = env.sheetRows('Observations').filter((o) => o.session_id === mid.session_id).length;
  assert.equal(one.obs.length, want, '지난 세션 관찰을 시트 위치부터 정확히 다시 읽음');
  // 오늘 수업을 시작하면 새 세션(지난 세션에 합류하지 않음)
  const st = ok(env.call('session.start', { class_id: 'DEMO-C1' }, t1));
  assert.equal(st.joined, false);
  assert.equal(st.obs.length, 0);
  // 지난 수업 기록·다음 차시 약속
  const hist = ok(env.call('session.history', { class_id: 'DEMO-C1' }, t1));
  assert.ok(hist.sessions.length >= 8);
  assert.ok(hist.sessions[0].date > hist.sessions[1].date, '최근 수업부터');
  assert.ok(hist.sessions.every((x) => x.counts.G + x.counts.Y + x.counts.R > 0 && x.reflections.length >= 1));
  const home = ok(env.call('home', {}, t1));
  assert.ok(home.promises.length >= 1 && home.notices.length >= 1);
  fail(env.call('session.history', { class_id: 'DEMO-C2' }, t1), 'FORBIDDEN');
  // 교사 3은 영어 학급만
  const t3 = login('teacher3@demo.link');
  assert.deepEqual(ok(env.call('home', {}, t3)).classes.map((c) => c.class_id), ['DEMO-C2']);
  // 같은 씨앗이면 같은 모양(문항 순서·수업 수)
  const { d: d2 } = fullDemo();
  assert.equal(d2.counts.sessions, k.sessions);
  assert.equal(d2.counts.items, k.items);
});

test('스스로 학습: 개요 · 다음 문항(정답 없음) · 힌트 기록 · 채점 · 재전송 1건 · 오답 다시 풀기', () => {
  const { env, login } = fullDemo();
  const s1 = login('student01@demo.link');
  const ov = ok(env.call('self.overview', {}, s1));
  assert.deepEqual(ov.subjects.map((s) => s.name).sort(), ['수학', '영어']);
  const math = ov.subjects.find((s) => s.name === '수학');
  assert.equal(math.units[0].unit, '나눗셈', '단원은 단계 순');
  assert.ok(ov.stats.total > 20 && ov.stats.days.length === 14);
  assert.ok(ov.diagnoses.length >= 1 && ov.recommend.length >= 1);
  const raw = JSON.stringify(ov);
  assert.ok(!/student02|예시학생02|author|explanation|"answer"/.test(raw), '다른 학생·정답·해설 없음');
  // 다음 문항: 정답·해설·힌트 내용이 없다
  const n = ok(env.call('self.next', { subject_id: math.subject_id, mode: 'unit', unit: '정수와 유리수의 덧셈' }, s1));
  assert.ok(n.item && n.pool === 7);
  for (const k of ['answer', 'explanation', 'hints', 'hints_json', 'author']) assert.ok(!(k in n.item), k);
  // 서술형·초안은 나오지 않는다
  const seen = new Set();
  for (let i = 0; i < 40; i++) {
    const x = ok(env.call('self.next', { subject_id: math.subject_id, skip: [...seen] }, s1)).item;
    seen.add(x.item_id);
    assert.notEqual(x.type, 'ESSAY');
    assert.ok(!['DEMO-M90', 'DEMO-M91'].includes(x.item_id));
  }
  assert.equal(seen.size, 34, '건너뛰기 목록으로 한 바퀴 돌며 겹치지 않음');
  // 수치 문항: 힌트 → 오답 → 재전송 → 정답(다른 표현)
  const it = { item_id: 'DEMO-M20', version: 1 };   // (−1/2) + (+1/3) = −1/6
  const hint = ok(env.call('self.hint', { ...it, level: 1 }, s1));
  assert.match(hint.hint, /통분/);
  fail(env.call('self.hint', { ...it, level: 3 }, s1), 'INVALID');
  const before = env.sheetRows('Attempts').length;
  const w = ok(env.call('self.submit', { ...it, response: '1/6', client_event_id: 'ce-a' }, s1));
  assert.equal(w.is_correct, false);
  assert.equal(w.hint_level, 1, '힌트 사용 단계는 서버가 기억');
  assert.equal(w.answer, '-1/6');
  const again = ok(env.call('self.submit', { ...it, response: '1/6', client_event_id: 'ce-a' }, s1));
  assert.equal(again.duplicate, true);
  assert.equal(env.sheetRows('Attempts').length, before + 1, '재전송해도 1건');
  assert.equal(ok(env.call('self.submit', { ...it, response: '−2/12', client_event_id: 'ce-b' }, s1)).is_correct, true);
  // 기약분수 요구
  const red = ok(env.call('self.submit', { item_id: 'DEMO-M06', version: 1, response: '2/4', client_event_id: 'ce-c' }, s1));
  assert.equal(red.is_correct, false);
  assert.match(red.note, /기약분수/);
  // 단답: 공백·대소문자, 여러 정답 / 객관식: 번호
  assert.equal(ok(env.call('self.submit', { item_id: 'DEMO-E03', version: 1, response: '  Little ', client_event_id: 'ce-d' }, s1)).is_correct, true);
  assert.equal(ok(env.call('self.submit', { item_id: 'DEMO-E05', version: 1, response: '2', client_event_id: 'ce-e' }, s1)).is_correct, true);
  fail(env.call('self.submit', { item_id: 'DEMO-E05', version: 1, response: '  ', client_event_id: 'ce-f' }, s1), 'INVALID');
  fail(env.call('self.submit', { item_id: 'DEMO-M91', version: 1, response: '4', client_event_id: 'ce-g' }, s1), 'INVALID');
  // 시도 행: 학생 코드만, 자율 연습 표시
  const row = env.sheetRows('Attempts').find((a) => a.client_event_id === 'ce-b');
  assert.equal(row.activity_id, 'SELF');
  assert.equal(row.response, '−2/12', '입력 그대로 저장');
  assert.equal(row.class_id, 'DEMO-C1');
  // 오답 다시 풀기: 마지막 시도가 틀린 문항만
  const wr = ok(env.call('self.next', { subject_id: math.subject_id, mode: 'wrong' }, s1));
  if (wr.item) {
    const mine = env.sheetRows('Attempts').filter((a) => a.client_event_id === 'ce-a')[0].student_code;
    const last = env.sheetRows('Attempts').filter((a) => a.student_code === mine && a.item_id === wr.item.item_id).sort((a, b) => (a.created_at < b.created_at ? -1 : 1)).pop();
    assert.equal(last.is_correct, 'FALSE', '마지막 시도가 틀린 문항');
    assert.equal(wr.seen, 'WRONG');
  } else assert.equal(wr.reason, 'NO_WRONG');
  // 권한: 교사는 학생 기능 불가, 학생은 다른 과목·교사 기능 불가
  const t1 = login('teacher1@demo.link');
  fail(env.call('self.overview', {}, t1), 'FORBIDDEN');
  fail(env.call('self.next', { subject_id: 'SUB-NOPE' }, s1), 'FORBIDDEN');
  fail(env.call('self.classSummary', { class_id: 'DEMO-C1' }, s1), 'FORBIDDEN');
  fail(env.call('session.history', { class_id: 'DEMO-C1' }, s1), 'FORBIDDEN');
});

test('나의 진단: 단원마다 고르게 · 끝나기 전 정답 없음 · 이어 하기 · 결과(지난 진단 비교) · 재전송 · 그만두기', () => {
  const { env, login } = fullDemo();
  const s1 = login('student01@demo.link');
  const math = ok(env.call('self.overview', {}, s1)).subjects.find((s) => s.name === '수학');
  const t = ok(env.call('self.diag.start', { subject_id: math.subject_id }, s1));
  assert.equal(t.items.length, 12);
  const units = t.items.map((x) => x.unit);
  assert.equal(new Set(units).size, 8, '8개 단원 모두 포함');
  assert.deepEqual(units.slice(0, 2), ['나눗셈', '나눗셈'], '쉬운 단계부터');
  assert.ok(!/"answer"|explanation/.test(JSON.stringify(t)));
  // 다시 시작하면 같은 진단(이어 하기)
  const t2 = ok(env.call('self.diag.start', { subject_id: math.subject_id }, s1));
  assert.equal(t2.test_id, t.test_id);
  assert.equal(t2.resumed, true);
  assert.equal(ok(env.call('self.diag.get', { test_id: t.test_id }, s1)).status, 'OPEN');
  // 정답을 찾아 절반만 맞힌다
  const bank = Object.fromEntries(env.sheetRows('Items').map((r) => [r.item_id, r]));
  const answers = t.items.map((x, i) => {
    const r = bank[x.item_id];
    const right = r.type === 'CHOICE' ? r.answer : String(r.answer).split('|')[0];
    return { item_id: x.item_id, response: i % 2 === 0 ? right : (r.type === 'CHOICE' ? (r.answer === '1' ? '2' : '1') : 'zzz'), seconds: 30 };
  });
  answers.pop();   // 마지막 문항은 비워 둠
  const rep = ok(env.call('self.diag.submit', { test_id: t.test_id, answers }, s1));
  assert.equal(rep.status, 'DONE');
  assert.equal(rep.total, 12);
  assert.equal(rep.correct, 6);
  assert.equal(rep.units.length, 8);
  assert.ok(rep.units.every((u) => ['GOOD', 'PRACTICE', 'REVIEW'].includes(u.level)));
  assert.ok(rep.prev && rep.prev.test_id.startsWith('DEMO-T'), '지난 진단과 비교');
  assert.ok(rep.units.some((u) => u.prev_level), '단원별 지난 상태');
  assert.ok(rep.recommend.length >= 1 && rep.recommend.length <= 3);
  assert.equal(rep.review.length, 12);
  assert.equal(rep.review[11].response, '', '비운 문항');
  assert.equal(rep.review[11].is_correct, false);
  assert.ok(rep.review.every((q) => q.answer), '끝난 뒤에는 정답을 보여 줌');
  assert.ok(!JSON.stringify(rep).match(/rank|grade|등급|순위/), '등급·순위 없음');
  // 재전송: 다시 보내도 시도 행이 늘지 않음
  const n0 = env.sheetRows('Attempts').length;
  ok(env.call('self.diag.submit', { test_id: t.test_id, answers }, s1));
  assert.equal(env.sheetRows('Attempts').length, n0);
  // 개요에 반영, 추천은 최근 진단 기준
  const ov2 = ok(env.call('self.overview', {}, s1));
  assert.equal(ov2.diagnoses[0].test_id, t.test_id);
  assert.ok(ov2.recommend.some((r) => r.reason === '최근 진단'));
  // 다른 학생은 이 진단을 볼 수 없음
  const s2 = login('student02@demo.link');
  fail(env.call('self.diag.get', { test_id: t.test_id }, s2), 'NOT_FOUND');
  // 영어 진단 시작 → 그만두기 → 새로 시작하면 새 진단
  const eng = ov2.subjects.find((s) => s.name === '영어');
  const e1 = ok(env.call('self.diag.start', { subject_id: eng.subject_id }, s1));
  assert.ok(e1.items.length >= 8);
  ok(env.call('self.diag.cancel', { test_id: e1.test_id }, s1));
  fail(env.call('self.diag.cancel', { test_id: e1.test_id }, s1), 'INVALID');
  assert.notEqual(ok(env.call('self.diag.start', { subject_id: eng.subject_id }, s1)).test_id, e1.test_id);
});

test('교사: 학생 자율 학습 현황(코드명) · 담당 학급만', () => {
  const { env, login } = fullDemo();
  const t1 = login('teacher1@demo.link');
  const s = ok(env.call('self.classSummary', { class_id: 'DEMO-C1' }, t1));
  assert.equal(s.total_students, 30);
  assert.ok(s.active_students >= 10 && s.diag_students >= 20);
  assert.ok(s.units.length >= 5);
  assert.ok(s.units[0].correct / s.units[0].n <= s.units[s.units.length - 1].correct / s.units[s.units.length - 1].n, '정답률 낮은 단원부터');
  const raw = JSON.stringify(s);
  assert.ok(!/@demo\.link|예시학생/.test(raw), '이름·이메일 없이 코드만');
  assert.ok(s.students.every((x) => /^S[A-Z2-9]{5}$/.test(x.code)));
  fail(env.call('self.classSummary', { class_id: 'DEMO-C2' }, t1), 'FORBIDDEN');
  const t2 = login('teacher2@demo.link');
  ok(env.call('self.classSummary', { class_id: 'DEMO-C2' }, t2));
});

// ---------------------------------------------------------------- v2.2 활동
test('활동: 목록(교사 통계·학생 진행) · 초안 숨김 · 끝나기 전 정답 없음 · 재도전 한도 · 재전송 1건 · 마감 후 거부', () => {
  const { env, login } = fullDemo();
  const t1 = login('teacher1@demo.link');
  const tl = ok(env.call('activity.list', {}, t1));
  assert.ok(tl.length >= 8 && tl.every((a) => a.class_id === 'DEMO-C1'), '담당 학급 활동만');
  const a5 = tl.find((a) => a.activity_id === 'DEMO-A5');
  assert.equal(a5.state, 'OPEN');
  assert.equal(a5.stats.students, 30);
  assert.ok(a5.stats.submitted >= 10 && a5.stats.submitted < 30, '일부는 아직 미제출');
  assert.ok(a5.stats.first_rate > 0 && a5.stats.first_rate <= a5.stats.final_rate);
  assert.ok(tl.find((a) => a.activity_id === 'DEMO-A6').stats.pending_review > 0, '서술 확인 대기');

  const s1 = login('student01@demo.link');
  const sl = ok(env.call('activity.list', {}, s1));
  assert.ok(!sl.some((a) => a.status === 'DRAFT'), '초안은 학생에게 안 보임');
  assert.ok(sl.some((a) => a.class_id === 'DEMO-C2'), '영어 활동도 보임');
  assert.equal(sl[0].state, 'OPEN', '진행 중부터');
  fail(env.call('activity.get', { activity_id: 'DEMO-A8' }, s1), 'NOT_FOUND');
  const home = ok(env.call('home', {}, s1));
  assert.ok(home.todo.some((t) => t.activity_id === 'DEMO-A5'), '홈 해야 할 활동');

  const g = ok(env.call('activity.get', { activity_id: 'DEMO-A5' }, s1));
  assert.equal(g.items.length, 3);
  assert.ok(g.items.every((it) => it.attempts === 0 && it.answer === undefined && it.explanation === undefined), '정답·해설 없음');
  const raw = JSON.stringify(g);
  assert.ok(!/"answer"|"hints"/.test(raw));

  const it = g.items[0];
  const max = it.max;
  assert.equal(max, 3, '처음 1번 + 재도전 2번');
  // 틀린 답을 max번 → 끝나면 정답 공개, 더 내면 거부
  let r;
  for (let i = 0; i < max; i++) r = ok(env.call('activity.submit', { activity_id: 'DEMO-A5', item_id: it.item_id, response: '999999', client_event_id: 'w' + i }, s1));
  assert.equal(r.is_correct, false);
  assert.equal(r.finished, true);
  assert.ok(r.answer, '기회를 다 쓰면 정답 공개');
  fail(env.call('activity.submit', { activity_id: 'DEMO-A5', item_id: it.item_id, response: '1', client_event_id: 'w9' }, s1), 'INVALID');
  // 재전송은 1건으로
  const before = env.sheetRows('Attempts').length;
  r = ok(env.call('activity.submit', { activity_id: 'DEMO-A5', item_id: it.item_id, response: '999999', client_event_id: 'w0' }, s1));
  assert.equal(r.duplicate, true);
  assert.equal(env.sheetRows('Attempts').length, before);
  // 맞히면 끝(정답 공개), 다시 내면 거부
  const it2 = g.items[1];
  const ans = env.sheetRows('Items').filter((x) => x.item_id === it2.item_id).pop().answer.split('|')[0];
  r = ok(env.call('activity.submit', { activity_id: 'DEMO-A5', item_id: it2.item_id, response: ans, client_event_id: 'c1' }, s1));
  assert.equal(r.is_correct, true);
  assert.equal(r.attempts, 1);
  fail(env.call('activity.submit', { activity_id: 'DEMO-A5', item_id: it2.item_id, response: ans, client_event_id: 'c2' }, s1), 'INVALID');
  // 출구 확인은 힌트 없음
  const exit = ok(env.call('activity.get', { activity_id: 'DEMO-A7' }, s1));
  assert.ok(exit.items.every((x) => x.hints_count === 0));
  fail(env.call('activity.hint', { activity_id: 'DEMO-A7', item_id: exit.items[0].item_id, level: 1 }, s1), 'INVALID');
  // 교사가 마감하면 제출 거부
  ok(env.call('activity.status', { activity_id: 'DEMO-A5', status: 'CLOSED' }, t1));
  fail(env.call('activity.submit', { activity_id: 'DEMO-A5', item_id: g.items[2].item_id, response: '1', client_event_id: 'x1' }, s1), 'INVALID');
  assert.equal(ok(env.call('activity.get', { activity_id: 'DEMO-A5' }, s1)).state, 'CLOSED');
  // 다른 학급 교사 권한
  const t3 = login('teacher3@demo.link');
  fail(env.call('activity.results', { activity_id: 'DEMO-A5' }, t3), 'FORBIDDEN');
  fail(env.call('activity.status', { activity_id: 'DEMO-A5', status: 'OPEN' }, t3), 'FORBIDDEN');
});

test('활동: 만들기 검사 · 제출 현황(학생×문항, 코드명) · 서술 확인 → 학생에게 피드백', () => {
  const { env, login } = fullDemo();
  const t1 = login('teacher1@demo.link');
  const items = ok(env.call('items.list', {}, t1));
  const math = items.filter((x) => x.status === 'PUBLISHED' && x.subject_name === '수학' && x.type !== 'ESSAY');
  const eng = items.find((x) => x.status === 'PUBLISHED' && x.subject_name === '영어');
  const draft = items.find((x) => x.status === 'DRAFT');
  const base = { class_id: 'DEMO-C1', title: '새 연습', kind: 'PRACTICE', retry_max: 1, status: 'OPEN' };
  fail(env.call('activity.save', Object.assign({}, base, { item_ids: [] }), t1), 'INVALID');
  fail(env.call('activity.save', Object.assign({}, base, { item_ids: [eng.item_id] }), t1), 'INVALID');
  if (draft) fail(env.call('activity.save', Object.assign({}, base, { item_ids: [draft.item_id] }), t1), 'INVALID');
  fail(env.call('activity.save', Object.assign({}, base, { item_ids: [math[0].item_id], open_at: '2026-12-10T00:00:00Z', close_at: '2026-12-09T00:00:00Z' }), t1), 'INVALID');
  fail(env.call('activity.save', Object.assign({}, base, { class_id: 'DEMO-C2', item_ids: [eng.item_id] }), t1), 'FORBIDDEN');
  const saved = ok(env.call('activity.save', Object.assign({}, base, { item_ids: [math[0].item_id, math[1].item_id] }), t1));
  const id = saved.activity_id;
  const s2 = login('student02@demo.link');
  assert.ok(ok(env.call('activity.list', {}, s2)).some((a) => a.activity_id === id));
  ok(env.call('activity.submit', { activity_id: id, item_id: math[0].item_id, response: '999999', client_event_id: 'n1' }, s2));
  fail(env.call('activity.save', Object.assign({}, base, { activity_id: id, item_ids: [math[2].item_id] }), t1), 'INVALID');
  ok(env.call('activity.save', Object.assign({}, base, { activity_id: id, title: '이름만 바꿈', item_ids: [math[0].item_id, math[1].item_id] }), t1));

  // 제출 현황
  const res = ok(env.call('activity.results', { activity_id: 'DEMO-A6' }, t1));
  assert.equal(res.students.length, 30);
  assert.ok(!/@demo\.link|예시학생/.test(JSON.stringify(res)), '이름·이메일 없이 코드만');
  assert.ok(res.not_submitted.length >= 1);
  const pend = res.reviews.find((r) => r.review_status === 'PENDING');
  assert.ok(pend, '확인 대기 서술');
  assert.equal(res.reviews[0].review_status, 'PENDING', '대기 먼저');
  ok(env.call('activity.review', { attempt_id: pend.attempt_id, feedback: '수직선 그림이 좋아요', is_correct: true }, t1));
  const res2 = ok(env.call('activity.results', { activity_id: 'DEMO-A6' }, t1));
  assert.equal(res2.reviews.find((r) => r.attempt_id === pend.attempt_id).review_status, 'DONE');
  // 그 학생이 피드백을 봄
  const acct = env.sheetRows('Accounts').find((a) => a.student_code === pend.code);
  const sx = login(acct.email);
  const mine = ok(env.call('activity.get', { activity_id: 'DEMO-A6' }, sx)).items[0];
  assert.equal(mine.review_status, 'DONE');
  assert.equal(mine.feedback, '수직선 그림이 좋아요');
  // 학생은 결과·확인 불가
  fail(env.call('activity.results', { activity_id: 'DEMO-A6' }, sx), 'FORBIDDEN');
  fail(env.call('activity.review', { attempt_id: pend.attempt_id, feedback: 'x' }, sx), 'FORBIDDEN');
});

// ---------------------------------------------------------------- v2.3 분석
test('분석: 학급 요약·구간·히트맵·태그·단원·살펴볼 학생(코드만) · 기간 · 학생 흐름 · 권한', () => {
  const { env, login } = fullDemo();
  const t1 = login('teacher1@demo.link');
  const all = ok(env.call('insights.class', { class_id: 'DEMO-C1', weeks: 0 }, t1));
  const w2 = ok(env.call('insights.class', { class_id: 'DEMO-C1', weeks: 2 }, t1));
  assert.ok(all.summary.sessions >= 8 && w2.summary.sessions < all.summary.sessions, '기간을 줄이면 수업 수가 줄어듦');
  assert.equal(all.phases.length, 4);
  assert.ok(all.phase_totals.every((p) => p.G + p.Y + p.R > 0), '네 구간 모두 관찰이 있음');
  const share = (p) => (p.Y + p.R) / (p.G + p.Y + p.R);
  assert.ok(share(all.phase_totals[2]) > share(all.phase_totals[0]), '연습 구간이 도입보다 ▲·■ 비율이 높음');
  // 히트맵 칸 합 = 수업 합 = 요약
  const cellSum = all.sessions.reduce((n, s) => n + s.cells.reduce((m, c) => m + c.G + c.Y + c.R, 0), 0);
  assert.equal(cellSum, all.summary.obs);
  const live = env.sheetRows('Observations').filter((o) => o.class_id === 'DEMO-C1' && o.voided !== 'TRUE').length;
  assert.equal(all.summary.obs, live, '취소한 관찰은 빼고');
  assert.ok(all.tags.length >= 3 && all.tags[0].n >= all.tags[1].n);
  assert.ok(all.methods.length >= 2 && all.summary.resolve_min > 0);
  assert.ok(all.units.length >= 5 && all.units[0].rate <= all.units[all.units.length - 1].rate, '정답률 낮은 단원부터');
  assert.ok(all.watch.length >= 3 && all.watch.every((w) => w.why.length >= 1));
  assert.equal(all.codes.length, 30);
  const raw = JSON.stringify(all);
  assert.ok(!/@demo\.link|예시학생/.test(raw), '이름·이메일 없음');
  // 학생 흐름
  const code = all.watch[0].code;
  const st = ok(env.call('insights.student', { class_id: 'DEMO-C1', code, weeks: 0 }, t1));
  const types = new Set(st.events.map((e) => e.type));
  ['OBS', 'ACT', 'SELF', 'DIAG'].forEach((t) => assert.ok(types.has(t), '흐름에 ' + t));
  assert.ok(st.events[0].at >= st.events[st.events.length - 1].at, '최근부터');
  assert.equal(st.trend.length, all.sessions.length);
  assert.ok(!/@demo\.link|예시학생/.test(JSON.stringify(st)));
  // 권한: 다른 학급·학생·학급 밖 코드
  fail(env.call('insights.class', { class_id: 'DEMO-C2' }, t1), 'FORBIDDEN');
  fail(env.call('insights.student', { class_id: 'DEMO-C1', code: 'SZZZZZ' }, t1), 'NOT_FOUND');
  fail(env.call('insights.class', { class_id: 'DEMO-C1' }, login('student01@demo.link')), 'FORBIDDEN');
  const t3 = login('teacher3@demo.link');
  const eng = ok(env.call('insights.class', { class_id: 'DEMO-C2' }, t3));
  assert.ok(eng.summary.sessions >= 6 && eng.units.length >= 3);
  fail(env.call('insights.class', { class_id: 'DEMO-C1', weeks: 99 }, t1), 'INVALID');
});
