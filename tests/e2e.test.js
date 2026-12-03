// 화면 시험: 헤드리스 Chromium + 정적 서버. Apps Script URL 요청은 가짜 시트 위의 Code.gs로 보낸다.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const { createEnv } = require('./gas-fake');

const ROOT = path.join(__dirname, '..');
const SHOTS = process.env.SHOTS_DIR || '';
const GAS = 'https://script.google.com/macros/s/FAKE_DEPLOYMENT_ID/exec';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (p.endsWith('/')) p += 'index.html';
      const f = path.join(ROOT, p);
      if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
      fs.createReadStream(f).pipe(res);
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

async function wire(page, env, stats) {
  await page.route('**/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: `window.LINK_CONFIG={GAS_URL:${JSON.stringify(GAS)},APP_NAME:'모두의 이음'};` }));
  await page.route('https://script.google.com/**', async (r) => {
    const req = r.request();
    stats.requests++;
    if (req.method() === 'GET') {
      return r.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: env.ctx.doGet({}).getContent() });
    }
    assert.match(req.headers()['content-type'], /^text\/plain/, '단순 요청(text/plain)이어야 함');
    if (stats.offline) return r.abort('internetdisconnected');
    const out = env.ctx.doPost({ postData: { contents: req.postData() } });
    if (stats.dropNext > 0) { stats.dropNext--; stats.dropped = (stats.dropped || 0) + 1; return r.abort('connectionreset'); }   // 서버는 처리했지만 응답이 사라진 경우
    r.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: out.getContent() });
  });
  page.on('dialog', (d) => { stats.dialogs++; d.dismiss(); });
  page.on('pageerror', (e) => stats.errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') stats.errors.push(m.text()); });
}

async function shot(page, name) {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: true });
}

async function noHScroll(page) {
  const [sw, cw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  assert.ok(sw <= cw + 1, `가로 스크롤 생김: ${sw} > ${cw}`);
}

test('화면 흐름: 슈퍼관리자 → 예시 데이터 → 명단(보호 모드) → 가입 승인 → 학생', { timeout: 120000 }, async () => {
  const env = createEnv();
  env.ctx.setup();
  const owner = env.sheetRows('Accounts')[0];
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}/`;
  const browser = await chromium.launch();
  const stats = { requests: 0, dialogs: 0, errors: [] };
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'ko-KR', timezoneId: 'Asia/Seoul', acceptDownloads: true });
    const page = await ctx.newPage();
    await wire(page, env, stats);

    // 1) 로그인 → 새 비밀번호
    await page.goto(base);
    await page.getByLabel('이메일').fill(owner.email);
    await page.getByLabel('비밀번호').fill('wrong-password');
    await page.getByRole('button', { name: '로그인' }).click();
    await page.getByText('이메일 또는 비밀번호가 맞지 않습니다.').waitFor();
    await page.getByLabel('비밀번호').fill(owner.temp_pw);
    await shot(page, '01-login');
    await page.getByRole('button', { name: '로그인' }).click();
    await page.getByRole('heading', { name: '새 비밀번호 설정' }).waitFor();
    await page.getByLabel('새 비밀번호', { exact: true }).fill('SuperPass#2026');
    await page.getByLabel('새 비밀번호 확인').fill('SuperPass#2026');
    await page.getByRole('button', { name: '비밀번호 저장' }).click();
    await page.getByRole('heading', { name: '전체 학급' }).waitFor();
    assert.equal(env.sheetRows('Accounts')[0].temp_pw, '', '임시 비밀번호 칸 삭제');

    // 2) 예시 데이터
    await page.getByRole('navigation', { name: '주 메뉴' }).first().getByRole('link', { name: '관리' }).click();
    await page.getByRole('link', { name: '예시 데이터·백업' }).click();
    await page.getByRole('button', { name: '예시 데이터 만들기' }).click();
    await page.getByText('예시 데이터를 만들었습니다').waitFor();
    await shot(page, '02-demo');
    const tempT1 = env.sheetRows('Accounts').find((a) => a.email === 'teacher1@demo.link').temp_pw;
    const tempS1 = env.sheetRows('Accounts').find((a) => a.email === 'student01@demo.link').temp_pw;

    // 3) 학급 명단: 보호 모드에서는 실명 0건(A10)
    await page.getByRole('navigation', { name: '주 메뉴' }).first().getByRole('link', { name: '홈' }).click();
    await page.getByRole('link', { name: /\[예시\] 1학년 1반 수학/ }).click();
    await page.getByText('좌석 · 학생 30명').waitFor();
    let body = await page.locator('body').innerText();
    assert.ok(!body.includes('예시학생'), '보호 모드에서 학생 실명이 보이면 안 됨');
    assert.ok(!body.includes('예시 담당교사'), '보호 모드에서 교사 실명도 숨김');
    assert.equal(await page.locator('.seat:not(.vacant)').count(), 30);
    const seatBox = await page.locator('.seat').first().boundingBox();
    assert.ok(seatBox.width >= 56 && seatBox.height >= 56, '좌석 56px 이상');
    await shot(page, '03-roster-protected');
    await page.getByRole('button', { name: '코드명 보호' }).click();
    await page.locator('.seat').getByText('예시학생01').waitFor();
    assert.ok(env.sheetRows('AuditLog').some((l) => l.action === 'roster.reveal'), '실명 열람 기록');
    await page.getByRole('button', { name: '공유 안전' }).click();
    await page.getByText('화면 공유 안전 모드').waitFor();
    const color = await page.locator('.seat .sensitive').first().evaluate((el) => getComputedStyle(el).color);
    assert.equal(color, 'rgba(0, 0, 0, 0)', '안전 모드에서 이름을 가림');
    await shot(page, '04-safe-share');
    await page.getByRole('button', { name: '해제' }).click();
    await page.getByRole('button', { name: '실명 보기' }).click();

    // 4) 다른 기기에서 가입 신청(이름에 태그 포함 — A9)
    const page2 = await (await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })).newPage();
    await wire(page2, env, stats);
    await page2.goto(base + '#/signup');
    await page2.getByLabel('이메일(로그인 ID)').fill('new.teacher@school.kr');
    await page2.getByLabel('표시명').fill('<img src=x onerror=alert(1)>');
    await page2.getByLabel('신청 역할').selectOption('TEACHER');
    await page2.getByLabel('비밀번호', { exact: true }).fill('teacher-pw-1');
    await page2.getByLabel('비밀번호 확인').fill('teacher-pw-1');
    await page2.getByRole('button', { name: '가입 신청' }).click();
    await page2.getByText('신청했습니다').waitFor();
    await page2.goto(base + '#/login');
    await page2.getByLabel('이메일').fill('new.teacher@school.kr');
    await page2.getByLabel('비밀번호').fill('teacher-pw-1');
    await page2.getByRole('button', { name: '로그인' }).click();
    await page2.getByText('승인 대기 중입니다').waitFor();

    // 5) 승인(실명 보기 상태에서 태그가 글자로 보이는지)
    await page.goto(base + '#/admin/pending');
    await page.getByRole('button', { name: '코드명 보호' }).click();
    await page.getByText('<img src=x onerror=alert(1)>').waitFor();
    assert.equal(await page.locator('img').count(), 0, '태그가 실행되지 않고 글자로 표시');
    await page.getByLabel('학급', { exact: true }).selectOption({ label: '[예시] 1학년 1반 수학' });
    await shot(page, '05-pending');
    await page.getByRole('button', { name: '승인' }).click();
    await page.getByText('승인 대기 중인 신청이 없습니다').waitFor();

    // 6) 승인된 교사(휴대폰): 로그인 → 담당 학급
    await page2.getByRole('button', { name: '로그인' }).click();
    await page2.getByRole('heading', { name: '담당 학급' }).waitFor();
    await page2.getByRole('link', { name: /\[예시\] 1학년 1반 수학/ }).click();
    await page2.getByText('좌석 · 학생 30명').waitFor();
    await noHScroll(page2);
    await shot(page2, '06-mobile-roster');
    assert.ok(await page2.locator('.bottomnav').isVisible(), '휴대폰은 하단 메뉴');
    // 교사의 관리 메뉴는 '문항'만. 사용자 관리 주소로 직접 와도 문항 탭으로 보냄
    await page2.goto(base + '#/admin/users');
    await page2.waitForURL(/#\/admin\/items$/);
    assert.deepEqual(await page2.locator('.tabs .tab').allInnerTexts(), ['문항']);
    assert.equal(await page2.getByText('승인 대기').count(), 0);

    // 7) 사용자 관리: 명단 붙여넣기 → 임시 비밀번호
    await page.goto(base + '#/admin/classes');
    await page.getByRole('button', { name: '학급 만들기' }).click();
    await page.getByLabel('학급 이름').fill('2학년 1반 국어');
    await page.getByLabel('과목').selectOption({ label: '국어' });
    await page.getByRole('button', { name: '저장' }).click();
    await page.getByRole('heading', { name: '2학년 1반 국어' }).waitFor();
    await page.locator('.class-card', { hasText: '2학년 1반 국어' }).getByRole('link', { name: '구성원' }).click();
    // 학생 양식 내려받기 → 내용 확인
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '학생 명렬' }).click()]);
    assert.equal(dl.suggestedFilename(), 'student_roster_template.csv');
    const tpl = fs.readFileSync(await dl.path(), 'utf8');
    assert.ok(tpl.startsWith('\uFEFF이메일,이름,좌석행,좌석열'), '엑셀용 BOM + 머리글');
    // 엑셀 기본 저장(EUC-KR) CSV 올리기: 양식 안내 줄(#)은 무시, 오류 줄은 미리보기에서 표시
    const csvText = '이메일,이름,좌석행,좌석열\r\n#예시) s01@school.kr,홍길동,1,1\r\na1@s.kr,가학생,1,1\r\n"a2@s.kr","나학생, 주니어",1,2\r\nbad-line,오류,,\r\n';
    const euckr = execFileSync('python3', ['-c', 'import sys;sys.stdout.buffer.write(sys.stdin.read().encode("cp949"))'], { input: csvText });
    await page.locator('#roster-file').setInputFiles({ name: '학생명렬.csv', mimeType: 'text/csv', buffer: euckr });
    await page.getByText('3명 읽음').waitFor();
    assert.ok(await page.getByText('EUC-KR(엑셀 기본)', { exact: false }).count() > 0);
    await page.getByText('나학생, 주니어').waitFor();
    await page.getByText('확인 필요 1줄').waitFor();
    await shot(page, '07a-csv-preview');
    await page.getByRole('button', { name: '등록' }).click();
    await page.getByRole('heading', { name: '등록 결과' }).waitFor();
    assert.deepEqual(await page.locator('.stat strong').allInnerTexts(), ['2', '0', '2', '1']);
    const [dl2] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '임시 비밀번호 CSV' }).click()]);
    const tempCsv = fs.readFileSync(await dl2.path(), 'utf8');
    assert.match(tempCsv, /a1@s\.kr,가학생,학생,[A-Z]{4}-\d{4}/);
    await shot(page, '07-import');
    await page.getByRole('button', { name: '닫기' }).click();
    await page.getByText('학생 2명').waitFor();
    // 교사 명렬(UTF-8)
    await page.locator('#roster-file').setInputFiles({ name: 't.csv', mimeType: 'text/csv', buffer: Buffer.from('\uFEFF이메일,이름,학급역할\na3@s.kr,다교사,담당교사\n') });
    await page.getByText('1명 읽음').waitFor();
    assert.equal(await page.getByLabel('학급역할이 빈 줄의 기본값').inputValue(), 'teacher');
    await page.getByRole('button', { name: '등록' }).click();
    await page.getByRole('heading', { name: '등록 결과' }).waitFor();
    await page.getByRole('button', { name: '닫기' }).click();
    await page.getByText('교사 1명').waitFor();
    // 현재 명렬 내려받기 → 다시 올릴 수 있는 형식
    const [dl3] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '현재 명렬' }).click()]);
    const cur = fs.readFileSync(await dl3.path(), 'utf8');
    assert.ok(cur.includes('a2@s.kr,"나학생, 주니어",학생,1,2'), cur);

    // 8) 연결 점검(로그인 전 화면)
    const page3 = await ctx.newPage();
    await wire(page3, env, stats);
    await page3.goto(base + '#/check');
    await page3.evaluate(() => localStorage.clear());
    await page3.reload();
    await page3.getByRole('button', { name: '연결 점검 시작' }).click();
    await page3.getByText('연결 정상').waitFor();

    // 9) 학생(휴대폰 360px): 임시 비밀번호 → 새 비밀번호 → 학생 홈
    const page4 = await (await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true })).newPage();
    await wire(page4, env, stats);
    await page4.goto(base);
    await page4.getByLabel('이메일').fill('student01@demo.link');
    await page4.getByLabel('비밀번호').fill(tempS1);
    await page4.getByRole('button', { name: '로그인' }).click();
    await page4.getByLabel('새 비밀번호', { exact: true }).fill('student-pw-1');
    await page4.getByLabel('새 비밀번호 확인').fill('student-pw-1');
    await page4.getByRole('button', { name: '비밀번호 저장' }).click();
    await page4.getByRole('heading', { name: '해야 할 활동' }).waitFor();
    body = await page4.locator('body').innerText();
    assert.ok(!body.includes('예시학생02') && !body.includes('예시 담당교사'), '학생 화면에 타인 정보 없음');
    assert.deepEqual(await page4.locator('.bottomnav a').allInnerTexts(), ['홈', '스스로', '활동']);
    await noHScroll(page4);
    await shot(page4, '08-student-home');

    // 10) 로그아웃 → 토큰 삭제
    await page4.getByRole('button', { name: '로그아웃' }).click();
    await page4.getByRole('heading', { name: '로그인' }).waitFor();
    assert.equal(await page4.evaluate(() => localStorage.getItem('link.token')), null);
    void tempT1;

    assert.equal(stats.dialogs, 0, '스크립트 실행(alert) 없음');
    assert.deepEqual(stats.errors.filter((e) => !/favicon/.test(e)), [], '콘솔 오류 없음');
  } finally {
    await browser.close();
    srv.close();
  }
});

test('좌석 편집: 끌어 놓기·눌러서 바꾸기·통로·크기·저장 후 유지', { timeout: 120000 }, async () => {
  const env = createEnv();
  env.ctx.setup();
  const owner = env.sheetRows('Accounts')[0];
  const tok = (() => { const r = env.call('login', { email: owner.email, password: owner.temp_pw }).data; return env.call('setPassword', { newPassword: 'SuperPass#2026' }, r.token).data.token; })();
  const demo = env.call('seedDemo', { minimal: true }, tok).data;
  const t1 = demo.credentials.find((c) => c.email === 'teacher1@demo.link');
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}/`;
  const browser = await chromium.launch();
  const stats = { requests: 0, dialogs: 0, errors: [] };
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    await wire(page, env, stats);
    await page.goto(base);
    await page.getByLabel('이메일').fill(t1.email);
    await page.getByLabel('비밀번호').fill(t1.temp_pw);
    await page.getByRole('button', { name: '로그인' }).click();
    await page.getByLabel('새 비밀번호', { exact: true }).fill('teacher-pass-1');
    await page.getByLabel('새 비밀번호 확인').fill('teacher-pass-1');
    await page.getByRole('button', { name: '비밀번호 저장' }).click();
    await page.getByRole('link', { name: /\[예시\] 1학년 1반 수학/ }).click();
    await page.getByRole('link', { name: '좌석 편집' }).click();
    await page.getByText('자리 30개 · 학생 30명 · 배치 30명').waitFor();
    const cell = (k) => page.locator(`[data-cell="${k}"]`);
    const codeAt = async (k) => (await cell(k).innerText()).trim();
    const c11 = await codeAt('1:1'), c12 = await codeAt('1:2'), c56 = await codeAt('5:6');
    assert.equal(await page.getByRole('button', { name: '배치 저장' }).isDisabled(), true);

    // 눌러서 바꾸기: 1-1 → 1-2 (자리 교환)
    await cell('1:1').click();
    await page.getByText(c11 + ' 선택됨').waitFor();
    await cell('1:2').click();
    assert.equal(await codeAt('1:1'), c12);
    assert.equal(await codeAt('1:2'), c11);

    // 열 늘리기 → 새 빈자리로 끌어 놓기
    await page.getByRole('button', { name: '열 늘리기' }).click();
    await page.getByText('자리 35개').waitFor();
    const from = await cell('5:6').boundingBox(), to = await cell('1:7').boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + 30, from.y + 10, { steps: 4 });
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
    await page.mouse.up();
    assert.equal(await codeAt('1:7'), c56);
    assert.match(await codeAt('5:6'), /^5-6$/);

    // 통로 지정: 3열 전체 → 앉아 있던 학생은 미지정으로
    await page.getByRole('button', { name: '통로 지정' }).click();
    for (let r = 1; r <= 5; r++) await cell(r + ':3').click();
    await page.getByText('좌석 미지정 5명').waitFor();
    await page.getByRole('button', { name: '학생 옮기기' }).click();
    // 미지정 학생 → 빈자리 자동
    await page.getByRole('button', { name: '미지정 학생 빈자리에' }).click();
    await page.getByText('좌석 미지정 0명').waitFor();
    await page.getByText('저장 안 된 변경 있음').waitFor();
    await shot(page, '09-seat-editor');
    // 되돌리기 1회 → 다시 미지정 5명
    await page.getByRole('button', { name: '되돌리기' }).click();
    await page.getByText('좌석 미지정 5명').waitFor();
    // 미지정 학생 하나를 끌어서 빈자리(5-6)에
    const chip = page.locator('.student-chip').first();
    const chipCode = (await chip.innerText()).trim();
    const cb = await chip.boundingBox(), tb = await cell('5:6').boundingBox();
    await page.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2);
    await page.mouse.down();
    await page.mouse.move(cb.x + 20, cb.y - 10, { steps: 3 });
    await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2, { steps: 10 });
    await page.mouse.up();
    assert.equal(await codeAt('5:6'), chipCode);
    await page.getByText('좌석 미지정 4명').waitFor();

    await page.getByRole('button', { name: '배치 저장' }).click();
    await page.getByText('저장됨', { exact: true }).waitFor();
    // 시트 확인
    const cls = env.sheetRows('Classes').find((c) => c.class_id === 'DEMO-C1');
    const lay = JSON.parse(cls.seat_layout_json);
    assert.deepEqual([lay.cols, lay.rows, lay.blocked.sort()], [7, 5, ['1:3', '2:3', '3:3', '4:3', '5:3']]);
    const placed = env.sheetRows('Members').filter((m) => m.class_id === 'DEMO-C1' && m.member_role === 'STUDENT' && m.seat_row !== '');
    assert.equal(placed.length, 26);

    // 다시 열어도 유지 + 학급 화면에 통로 표시
    await page.reload();
    await page.getByText('자리 30개 · 학생 30명 · 배치 26명').waitFor();
    assert.equal(await codeAt('1:7'), c56);
    assert.equal(await codeAt('5:6'), chipCode);
    await page.getByRole('link', { name: '학급으로' }).click();
    await page.getByText('좌석 · 학생 30명').waitFor();
    assert.equal(await page.locator('.seat.aisle').count(), 5);
    await page.getByText('좌석 미지정').waitFor();

    // 휴대폰: 눌러서 옮기기
    const m = await (await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })).newPage();
    await wire(m, env, stats);
    await m.goto(base);
    await m.getByLabel('이메일').fill(t1.email);
    await m.getByLabel('비밀번호').fill('teacher-pass-1');
    await m.getByRole('button', { name: '로그인' }).click();
    await m.getByRole('heading', { name: '담당 학급' }).waitFor();
    await m.goto(base + '#/class/DEMO-C1/seats');
    await m.getByText('배치 26명').waitFor();
    const mc = m.locator('.student-chip').first();
    const mcode = (await mc.innerText()).trim();
    await mc.tap();
    await m.locator('[data-cell="1:3"]').tap();          // 통로 → 거부
    await m.getByText('통로 칸에는 앉힐 수 없습니다.').waitFor();
    await m.locator('[data-cell="1:3"]').scrollIntoViewIfNeeded();
    const empty56 = m.locator('.seat.cell.vacant:not(.aisle)').first();
    await empty56.tap();
    await m.getByText('배치 27명').waitFor();
    await m.getByRole('button', { name: '배치 저장' }).tap();
    await m.getByText('저장됨', { exact: true }).waitFor();
    await shot(m, '10-seat-editor-mobile');
    void mcode;
    assert.deepEqual(stats.errors, [], '콘솔 오류 없음');
  } finally {
    await browser.close();
    srv.close();
  }
});

async function loginAs(page, base, email, temp, pw) {
  await page.goto(base + '#/login');
  await page.getByLabel('이메일').fill(email);
  await page.getByLabel('비밀번호').fill(temp);
  await page.getByRole('button', { name: '로그인' }).click();
  await page.getByLabel('새 비밀번호', { exact: true }).fill(pw);
  await page.getByLabel('새 비밀번호 확인').fill(pw);
  await page.getByRole('button', { name: '비밀번호 저장' }).click();
  await page.getByRole('heading', { name: '담당 학급' }).waitFor();
}
const liveObs = (env) => env.sheetRows('Observations').filter((o) => o.voided !== 'TRUE');

test('수업 콕핏: 두 교사 동시 기록·분담·되돌리기·오프라인 재전송·구간·3분 마무리', { timeout: 180000 }, async () => {
  const env = createEnv();
  env.ctx.setup();
  const owner = env.sheetRows('Accounts')[0];
  const tok = (() => { const r = env.call('login', { email: owner.email, password: owner.temp_pw }).data; return env.call('setPassword', { newPassword: 'SuperPass#2026' }, r.token).data.token; })();
  const demo = env.call('seedDemo', { minimal: true }, tok).data;
  const t1 = demo.credentials.find((c) => c.email === 'teacher1@demo.link');
  const t2 = demo.credentials.find((c) => c.email === 'teacher2@demo.link');
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}/`;
  const browser = await chromium.launch();
  const stats = { requests: 0, dialogs: 0, errors: [] };
  const stats2 = { requests: 0, dialogs: 0, errors: [] };
  try {
    // 교사1: PC
    const ctx1 = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'ko-KR', timezoneId: 'Asia/Seoul' });
    const page = await ctx1.newPage();
    await wire(page, env, stats);
    await loginAs(page, base, t1.email, t1.temp_pw, 'teacher-pass-1');
    await page.getByRole('link', { name: /\[예시\] 1학년 1반 수학/ }).click();
    await page.getByRole('link', { name: '수업 시작' }).click();
    await page.getByText('수업을 시작했습니다').waitFor();
    assert.equal(await page.locator('.ck-grid .ck-seat').count(), 30, '학생 30명 좌석');
    await page.locator('.ck-counts').getByText('미관찰').waitFor();
    assert.match(await page.locator('.ck-counts').innerText(), /미관찰\s*30/);
    let body = await page.locator('body').innerText();
    assert.ok(!body.includes('예시학생'), '콕핏 보호 모드에서 실명 없음');
    const seats = page.locator('.ck-grid .ck-seat');
    const code = async (i) => (await seats.nth(i).locator('.ck-seat-main').getAttribute('data-code'));
    const c0 = await code(0), c1 = await code(1), c2 = await code(2), c3 = await code(3), c4 = await code(4);
    const qbtn = (c, sig) => page.locator('.ck-seat-main[data-code="' + c + '"]').locator('xpath=..').getByRole('button', { name: c + ' ' + sig, exact: true });

    // 1터치 기록(PC): 빨강 → 바로 화면 반영 + 되돌리기 막대
    const t0 = Date.now();
    await qbtn(c0, '지원').click();
    await page.locator('.ck-seat.sig-R').first().waitFor();
    assert.ok(Date.now() - t0 < 1500, '화면 반영이 즉시');
    await page.locator('.undo-bar').waitFor();
    await page.locator('[data-testid="sync"][data-state="ok"]').waitFor();
    await page.waitForFunction(() => !JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => k.startsWith('link.outbox.')) || '"[]"') || '[]').length);
    assert.equal(liveObs(env).length, 1, '기록 1건 저장');
    assert.equal(liveObs(env)[0].signal, 'R');
    assert.equal(liveObs(env)[0].case_status, 'OPEN');
    await shot(page, '10-cockpit-pc');

    // 교사2: 휴대폰 — 진행 중 수업에 참여
    const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'ko-KR', timezoneId: 'Asia/Seoul' });
    const m = await ctx2.newPage();
    await wire(m, env, stats2);
    await loginAs(m, base, t2.email, t2.temp_pw, 'teacher-pass-2');
    await m.getByRole('navigation', { name: '주 메뉴' }).last().getByRole('link', { name: '수업' }).click();
    await m.getByText('진행 중').waitFor();
    await m.getByRole('link', { name: /참여하기/ }).click();
    await m.locator('.ck-seat.sig-R').waitFor();
    assert.equal(env.sheetRows('Sessions').length, 1, '같은 세션에 참여(세션 1개)');
    assert.equal(await m.locator('.ck-quick').first().isVisible(), false, '휴대폰에서는 좌석을 눌러 시트로');
    await noHScroll(m);
    const gw = await m.locator('.ck-grid').first().evaluate((el) => [el.scrollWidth, el.parentElement.clientWidth]);
    assert.ok(gw[0] <= gw[1] + 1, '휴대폰에서 6열 좌석이 가로 스크롤 없이 들어감: ' + gw);
    const sb = await m.locator('.ck-seat-main').first().boundingBox();
    assert.ok(sb.height >= 56, '좌석 누르기 영역 높이 56px 이상');
    await shot(m, '11-cockpit-mobile');
    await m.setViewportSize({ width: 360, height: 780 });
    await noHScroll(m);
    const gw2 = await m.locator('.ck-grid').first().evaluate((el) => [el.scrollWidth, el.parentElement.clientWidth]);
    assert.ok(gw2[0] <= gw2[1] + 1, '360px에서도 좌석이 들어감: ' + gw2);
    await shot(m, '11b-cockpit-360');
    await m.setViewportSize({ width: 390, height: 844 });

    // 분담: 교사2가 '내가 갈게' → 교사1 화면에 '협력교사 가는 중'(5초 갱신)
    await m.locator('#radar').getByRole('button', { name: '내가 갈게' }).click();
    await m.getByText('지원하러 간다고 알렸습니다').waitFor();
    await page.locator('#radar').getByText('협력교사 가는 중').waitFor({ timeout: 12000 });
    assert.equal(env.sheetRows('Observations')[0].case_status, 'CLAIMED');

    // 휴대폰: 좌석 누르기 → 큰 단추(56px 이상) → 노랑 → 태그 → 저장
    await m.locator('.ck-seat-main[data-code="' + c1 + '"]').tap();
    const big = m.getByRole('button', { name: /확인 확인 필요/ });
    await big.waitFor();
    const bb = await big.boundingBox();
    assert.ok(bb.height >= 56 && bb.width >= 56, '큰 단추 56px 이상');
    await shot(m, '12-sheet-mobile');
    await big.tap();
    await m.getByRole('heading', { name: '태그 · 확인' }).waitFor();
    await m.locator('.tag-chip').first().tap();
    const tagName = (await m.locator('.tag-chip').first().innerText()).trim();
    await m.getByRole('button', { name: '저장', exact: true }).tap();
    await m.locator('.ck-seat-main[data-code="' + c1 + '"] .sig-Y').waitFor();
    await m.waitForFunction(() => { const k = Object.keys(localStorage).find((x) => x.startsWith('link.outbox.')); return !k || JSON.parse(localStorage.getItem(k)).length === 0; });
    const yo = liveObs(env).filter((o) => o.student_code === c1);
    assert.equal(yo.length, 1, '노랑 1건(태그 수정은 같은 기록)');
    assert.equal(yo[0].signal, 'Y');
    assert.ok(yo[0].tags.includes(tagName), '태그 저장');
    assert.equal(yo[0].author_role, '협력교사');

    // 되돌리기(5초 안)
    await qbtn(c2, '이해').click();
    await page.locator('.undo-bar').getByRole('button', { name: '되돌리기' }).click();
    await page.getByText('기록을 취소했습니다').waitFor();
    await page.waitForFunction(() => { const k = Object.keys(localStorage).find((x) => x.startsWith('link.outbox.')); return !k || JSON.parse(localStorage.getItem(k)).length === 0; });
    assert.equal(liveObs(env).filter((o) => o.student_code === c2).length, 0, '되돌린 기록은 남지 않음');

    // 오프라인: 기기에 저장 → 아이콘 '연결 끊김/보낼 기록' → 연결 후 즉시 동기화
    stats.offline = true;
    await qbtn(c3, '이해').click();
    await page.locator('.ck-seat-main[data-code="' + c3 + '"] .sig-G').waitFor();
    await page.locator('[data-testid="sync"][data-state="off"], [data-testid="sync"][data-state="pending"]').waitFor();
    assert.equal(await page.locator('[data-testid="sync"] .sync-count').innerText(), '1');
    await shot(page, '13-offline');
    assert.equal(liveObs(env).filter((o) => o.student_code === c3).length, 0);
    stats.offline = false;
    // 응답 유실: 서버는 저장했는데 응답이 사라짐 → 재전송해도 1건(client_event_id)
    stats.dropNext = 1;
    await page.locator('[data-testid="sync"]').click();
    await page.waitForFunction(() => { const k = Object.keys(localStorage).find((x) => x.startsWith('link.outbox.')); return !k || JSON.parse(localStorage.getItem(k)).length === 0; }, null, { timeout: 20000 });
    assert.ok(stats.dropped >= 1, '응답 유실을 실제로 겪음');
    assert.equal(liveObs(env).filter((o) => o.student_code === c3).length, 1, '재전송해도 중복 0');
    await page.locator('[data-testid="sync"][data-state="ok"]').waitFor();

    // 구간 이동 → 교사2 화면에도 반영
    await page.getByRole('button', { name: /다음: 개념/ }).click();
    await page.locator('.phase.current').getByText('개념').waitFor();
    await m.locator('.phase.current').getByText('개념').waitFor({ timeout: 12000 });

    // 지원 완료(교사2)
    await m.locator('#radar').getByRole('button', { name: '지원 완료' }).waitFor({ timeout: 12000 });
    await m.locator('#radar').getByRole('button', { name: '지원 완료' }).click();
    await m.getByRole('radio', { name: '힌트 제공' }).click();
    await m.getByRole('button', { name: '완료', exact: true }).click();
    await m.getByText('지원 완료로 기록했습니다').waitFor();
    assert.equal(env.sheetRows('Observations')[0].case_status, 'RESOLVED');
    assert.equal(env.sheetRows('Observations')[0].support_method, '힌트 제공');

    // 3분 마무리 → 다음 지원 1가지 → 수업 종료
    await qbtn(c4, '확인').click();
    await page.locator('.undo-bar').waitFor();
    await page.getByRole('button', { name: '3분 마무리' }).first().click();
    await page.getByRole('heading', { name: '3분 마무리' }).waitFor();
    assert.match(await page.locator('.modal .stat-row').innerText(), /26\s*○ 미관찰/);
    await page.getByLabel('다음 지원 1가지').fill(c1 + ' 분수 크기 비교 — 다음 시간 도입 1:1');
    await shot(page, '14-wrap');
    await page.getByRole('button', { name: '수업 종료' }).click();
    await page.getByRole('button', { name: '종료', exact: true }).click();
    await page.getByText('수업을 종료했습니다').waitFor();
    await page.getByText('좌석 · 학생 30명').waitFor();
    assert.equal(env.sheetRows('Sessions')[0].status, 'ENDED');
    assert.ok(env.sheetRows('Comments').some((c) => c.kind === 'REFLECTION' && c.body.includes('분수 크기 비교')));
    await m.getByText('수업이 종료되었습니다').waitFor({ timeout: 12000 });

    body = await page.locator('body').innerText() + await m.locator('body').innerText();
    assert.ok(!/기간\s*제/.test(body), '금지 용어 0');
    const bad = (e) => !/ERR_INTERNET_DISCONNECTED|ERR_CONNECTION_RESET|Failed to load resource/.test(e);
    assert.deepEqual(stats.errors.filter(bad), []);
    assert.deepEqual(stats2.errors.filter(bad), []);
  } finally {
    await browser.close();
    srv.close();
  }
});

test('문항은행: 교사 관리 탭 → 4유형 입력·검사·새 판·이력·공개·CSV', { timeout: 120000 }, async () => {
  const env = createEnv();
  env.ctx.setup();
  const owner = env.sheetRows('Accounts')[0];
  const tok = (() => { const r = env.call('login', { email: owner.email, password: owner.temp_pw }).data; return env.call('setPassword', { newPassword: 'SuperPass#2026' }, r.token).data.token; })();
  const demo = env.call('seedDemo', { minimal: true }, tok).data;
  const t1 = demo.credentials.find((c) => c.email === 'teacher1@demo.link');
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}/`;
  const browser = await chromium.launch();
  const stats = { requests: 0, dialogs: 0, errors: [] };
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true })).newPage();
    await wire(page, env, stats);
    await loginAs(page, base, t1.email, t1.temp_pw, 'teacher-pass-1');
    await page.getByRole('navigation', { name: '주 메뉴' }).first().getByRole('link', { name: '관리' }).click();
    await page.getByRole('heading', { name: '관리' }).waitFor();
    const tabs = await page.locator('.tabs .tab').allInnerTexts();
    assert.deepEqual(tabs, ['문항'], '교사는 문항 탭만');
    await page.getByText('아직 문항이 없습니다').waitFor();

    // 객관식
    await page.getByRole('button', { name: '새 문항' }).click();
    await page.getByLabel('단원').fill('분수');
    await page.getByLabel('문항', { exact: true }).fill('1/2과 크기가 같은 분수는?');
    for (const [i, v] of ['1/3', '2/4', '2/3', '3/4'].entries()) await page.getByLabel('보기 ' + (i + 1), { exact: true }).fill(v);
    await page.getByLabel('2번을 정답으로').check();
    await page.locator('.item-preview').getByText('2/4').waitFor();
    await shot(page, '15-item-editor');
    await page.getByRole('button', { name: '저장하고 공개' }).click();
    await page.getByText('문항을 저장했습니다').waitFor();
    const card = page.locator('.item-card').first();
    await card.getByText('공개').first().waitFor();
    assert.match(await card.locator('li.answer').innerText(), /2\/4/);

    // 수치: 잘못된 정답은 저장 전 거부, 올바르면 저장
    await page.getByRole('button', { name: '새 문항' }).click();
    await page.getByRole('button', { name: '수치' }).click();
    await page.getByLabel('문항', { exact: true }).fill('-1과 0의 한가운데 수는?');
    await page.getByLabel('수치 정답').fill('-1/2 | 반');
    await page.getByText('읽을 수 없는 값: 반').waitFor();
    await page.getByRole('button', { name: '초안 저장' }).click();
    await page.getByText('수치 정답을 확인해 주세요.').waitFor();
    await page.getByLabel('수치 정답').fill('−1/2 | -0.5');
    await page.getByRole('button', { name: '초안 저장' }).click();
    await page.getByText('문항을 저장했습니다').waitFor();
    assert.equal(env.sheetRows('Items').length, 2);
    assert.equal(env.sheetRows('Items').find((r) => r.type === 'NUMERIC').answer, '−1/2 | -0.5');

    // 고치기 → 새 판 → 이력
    await page.locator('.item-card', { hasText: '1/2과 크기가' }).getByRole('button', { name: '편집' }).click();
    await page.getByLabel('문항', { exact: true }).fill('1/2과 크기가 같은 분수를 고르세요.');
    await page.getByRole('button', { name: '저장(공개 유지)' }).click();
    await page.getByText('새 판(v2)으로 저장했습니다').waitFor();
    await page.locator('.item-card', { hasText: '고르세요' }).getByRole('button', { name: '이력' }).click();
    await page.locator('.history-row').nth(1).waitFor();
    assert.equal(await page.locator('.history-row').count(), 2);
    await page.keyboard.press('Escape');

    // CSV 올리기(EUC-KR 아님 — UTF-8, 한 줄은 오류)
    const csv = '\ufeff과목,단원,선수개념,단계,난이도,유형,문항,보기1,보기2,보기3,보기4,보기5,정답,힌트1,힌트2,해설,출처\n'
      + '# 안내 줄,,,,,,,,,,,,,,,,\n'
      + '수학,분수,크기,초3~4,1,단답,분모가 같은 분수의 크기는 무엇으로 비교하나요?,,,,,,분자|분자의 크기,,,,자체\n'
      + '수학,유리수,수직선,중등,2,수치,"3/4를 소수로 쓰면?",,,,,,0.75,,,,\n'
      + '수학,분수,,,9,객관식,잘못된 줄,하나,,,,,3,,,,\n';
    await page.locator('#items-file').setInputFiles({ name: 'items.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
    await page.getByRole('heading', { name: '문항 CSV 미리보기' }).waitFor();
    await page.getByText('확인 필요 1줄').waitFor();
    await page.getByRole('button', { name: '등록', exact: true }).click();
    await page.getByText('2문항을 초안으로 등록했습니다').waitFor();
    await page.getByText(/문항 4개/).waitFor();
    // 양식 내려받기
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '양식' }).click()]);
    assert.equal(dl.suggestedFilename(), 'item_bank_template.csv');

    // 휴대폰 너비에서 정렬
    await page.setViewportSize({ width: 360, height: 780 });
    await noHScroll(page);
    await shot(page, '16-items-mobile');
    await page.setViewportSize({ width: 1280, height: 900 });
    await shot(page, '17-items-pc');
    assert.deepEqual(stats.errors, []);
  } finally {
    await browser.close();
    srv.close();
  }
});

test('스스로 학습(학생 휴대폰): 대시보드 → 단원 연습(힌트·오답·다시 풀기·정답) → 진단(이어 하기·제출) → 결과 · 교사 학급 화면 현황·지난 수업', { timeout: 180000 }, async () => {
  const env = createEnv();
  env.ctx.setup();
  const owner = env.sheetRows('Accounts')[0];
  const tok0 = env.call('login', { email: owner.email, password: owner.temp_pw }).data.token;
  const tok = env.call('setPassword', { newPassword: 'SuperPass#2026' }, tok0).data.token;
  const demo = env.call('seedDemo', { test_password: 'demo-1234' }, tok).data;
  assert.ok(demo.counts.sessions > 10);
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}/`;
  const browser = await chromium.launch();
  const stats = { requests: 0, dialogs: 0, errors: [] };
  try {
    const page = await (await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, locale: 'ko-KR', timezoneId: 'Asia/Seoul' })).newPage();
    await wire(page, env, stats);
    await page.goto(base);
    await page.getByLabel('이메일').fill('student01@demo.link');
    await page.getByLabel('비밀번호').fill('demo-1234');
    await page.getByRole('button', { name: '로그인' }).click();
    // 시험 모드: 새 비밀번호 없이 바로 학생 홈
    await page.getByRole('heading', { name: '스스로 학습' }).waitFor();
    await page.getByText('스스로 학습 안내').waitFor();   // 공지
    await page.getByRole('link', { name: '연습 문제 풀기' }).click();
    await page.getByRole('heading', { name: '오늘도 한 걸음' }).waitFor();
    await page.getByRole('heading', { name: '최근 14일 푼 문항 수' }).waitFor();
    assert.equal(await page.locator('.day-col').count(), 14);
    assert.ok(await page.locator('.subject-card').count() === 2, '수학·영어');
    await page.getByRole('heading', { name: '나의 진단 기록' }).waitFor();
    let body = await page.locator('body').innerText();
    assert.ok(!/예시학생0[2-9]|순위|등급/.test(body), '타인 정보·순위·등급 없음');
    await noHScroll(page);
    await shot(page, '30-learn-dashboard');

    // 단원 연습: 정수와 유리수의 덧셈
    await page.locator('.subject-card[data-subject="수학"]').getByRole('link', { name: '정수와 유리수의 덧셈 연습' }).click();
    await page.getByRole('heading', { name: '정수와 유리수의 덧셈' }).waitFor();
    await page.locator('.q-card').waitFor();
    const bank = Object.fromEntries(env.sheetRows('Items').map((r) => [r.item_id, r]));
    const id = await page.locator('.q-card').getAttribute('data-item');
    const item = bank[id];
    assert.equal(item.unit, '정수와 유리수의 덧셈');
    if (item.hints_json !== '[]') {
      await page.getByRole('button', { name: '힌트 1 보기' }).click();
      await page.locator('.hint-card').first().waitFor();
    }
    // 오답 → 다시 풀기 → 정답
    const right = item.type === 'CHOICE' ? item.answer : String(item.answer).split('|')[0];
    const wrong = item.type === 'CHOICE' ? (item.answer === '1' ? '2' : '1') : '999';
    const answer = async (v) => {
      if (item.type === 'CHOICE') await page.locator('.q-choice[data-k="' + v + '"]').click();
      else await page.getByLabel('답 입력').fill(v);
      await page.getByRole('button', { name: '제출' }).click();
    };
    await answer(wrong);
    await page.getByText('아쉬워요, 다시 생각해 봐요').waitFor();
    assert.equal(await page.getByRole('button', { name: '제출' }).isVisible(), false, '채점 뒤 제출 단추 숨김');
    await shot(page, '31-practice-wrong');
    await page.getByRole('button', { name: '다시 풀어 보기' }).click();
    await answer(right);
    await page.getByText(item.hints_json !== '[]' ? '힌트를 보고 해결했어요!' : '스스로 해결했어요!').waitFor();   // 다시 풀어도 앞서 본 힌트는 기록
    await page.getByText('이번에 2문항 · 맞힘 1').waitFor();
    await shot(page, '32-practice-right');
    const mine = env.sheetRows('Attempts').filter((a) => a.item_id === id && a.activity_id === 'SELF').slice(-2);
    assert.deepEqual(mine.map((a) => a.is_correct), ['FALSE', 'TRUE']);
    // 수치 문항 기호 단추(− / .)가 있는 문항이면 입력 칸에 들어간다
    await page.getByRole('button', { name: '다음 문제' }).click();
    await page.locator('.q-card:not(.answered)').waitFor();
    assert.notEqual(await page.locator('.q-card').getAttribute('data-item'), id, '방금 푼 문제는 다시 나오지 않음');
    if (await page.getByRole('button', { name: '− 빼기' }).count()) {
      await page.getByRole('button', { name: '− 빼기' }).click();
      assert.equal(await page.getByLabel('답 입력').inputValue(), '-');
    }
    await noHScroll(page);

    // 진단: 시작 → 3문항 답 → 새로 고침 → 이어 하기 → 제출
    await page.goto(base + '#/learn');
    await page.locator('.subject-card[data-subject="수학"]').getByRole('link', { name: '나의 진단' }).click();
    await page.getByRole('heading', { name: '지금 어디까지 알고 있을까?' }).waitFor();
    await page.getByRole('button', { name: '진단 시작하기' }).click();
    await page.getByRole('heading', { name: '1 / 12' }).waitFor();
    await shot(page, '33-diag-item');
    const answerCur = async () => {
      const it = bank[await page.locator('.q-card').getAttribute('data-item')];
      const v = it.type === 'CHOICE' ? it.answer : String(it.answer).split('|')[0];
      if (it.type === 'CHOICE') await page.locator('.q-choice[data-k="' + v + '"]').click();
      else await page.getByLabel('답 입력').fill(v);
    };
    for (let i = 0; i < 3; i++) { await answerCur(); await page.getByRole('button', { name: '다음' }).click(); }
    await page.getByRole('heading', { name: '4 / 12' }).waitFor();
    assert.ok(!/정답|해설/.test(await page.locator('.q-card').innerText()), '진단 중에는 정답·해설 없음');
    await page.reload();
    await page.getByRole('button', { name: '진단 시작하기' }).click();
    await page.getByRole('heading', { name: '4 / 12' }).waitFor();   // 기기에 남은 답으로 이어 하기
    await page.getByText('답함 3/12').waitFor();
    for (let i = 3; i < 11; i++) { await answerCur(); await page.getByRole('button', { name: '다음' }).click(); }
    await page.getByRole('heading', { name: '12 / 12' }).waitFor();
    await page.getByRole('button', { name: '제출하고 결과 보기' }).click();   // 마지막 문항은 비워 둠 → 확인 창
    await page.getByRole('dialog').getByText('1개 있어요').waitFor();
    await page.getByRole('dialog').getByRole('button', { name: '제출' }).click();
    await page.getByRole('heading', { name: '12문항 중 11문항 맞혔어요' }).waitFor();
    await page.getByRole('heading', { name: '단원별 상태' }).waitFor();
    assert.equal(await page.locator('.report-unit').count(), 8);
    assert.ok(await page.getByText(/지난 진단\(/).count() > 0, '지난 진단과 비교');
    assert.ok(await page.locator('.chg').count() > 0, '단원별 변화 표시');
    await page.locator('details.review-item').last().locator('summary').click();
    await page.getByText('(답하지 않음)').waitFor();
    await noHScroll(page);
    await shot(page, '34-diag-report');
    assert.match(page.url(), /#\/learn\/report\/T-/);
    assert.equal(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('link.diag.')).length), 0, '제출 후 기기 저장 답 삭제');

    // 교사(PC): 학급 화면 → 자율 학습 현황 · 지난 수업 기록, 홈 → 다음 차시 약속
    const tp = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'ko-KR', timezoneId: 'Asia/Seoul' })).newPage();
    await wire(tp, env, stats);
    await tp.goto(base);
    await tp.getByLabel('이메일').fill('teacher1@demo.link');
    await tp.getByLabel('비밀번호').fill('demo-1234');
    await tp.getByRole('button', { name: '로그인' }).click();
    await tp.getByRole('heading', { name: '담당 학급' }).waitFor();
    assert.ok(await tp.locator('.card', { hasText: '다음 차시 약속' }).locator('.list-row').count() >= 1, '다음 차시 약속');
    await tp.getByRole('link', { name: /\[예시\] 1학년 1반 수학/ }).click();
    await tp.getByRole('heading', { name: '학생 자율 학습 · 최근 14일' }).waitFor();
    await tp.getByRole('heading', { name: '지난 수업 기록' }).waitFor();
    assert.equal(await tp.locator('.self-table tbody tr').count(), 30);
    assert.ok(await tp.locator('.history-row').count() >= 8);
    body = await tp.locator('body').innerText();
    assert.ok(!body.includes('예시학생'), '보호 모드에서 실명 없음');
    await shot(tp, '35-teacher-class');
    await tp.getByRole('button', { name: '코드명 보호' }).click();
    await tp.locator('.self-table').getByText('예시학생01').waitFor();

    assert.equal(stats.dialogs, 0);
    assert.deepEqual(stats.errors.filter((e) => !/favicon/.test(e)), [], '콘솔 오류 없음');
  } finally {
    await browser.close();
    srv.close();
  }
});

test('활동: 학생(휴대폰) 홈 해야 할 활동 → 풀이(재도전·정답 공개) · 출구 확인 안내 → 교사(PC) 목록·제출 현황·서술 확인·새 활동', { timeout: 180000 }, async () => {
  const env = createEnv();
  env.ctx.setup();
  const owner = env.sheetRows('Accounts')[0];
  const tok0 = env.call('login', { email: owner.email, password: owner.temp_pw }).data.token;
  const tok = env.call('setPassword', { newPassword: 'SuperPass#2026' }, tok0).data.token;
  env.call('seedDemo', { test_password: 'demo-1234' }, tok);
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}/`;
  const browser = await chromium.launch();
  const stats = { requests: 0, dialogs: 0, errors: [] };
  const bank = {};
  env.sheetRows('Items').forEach((r) => { bank[r.item_id] = r; });
  try {
    const page = await (await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, locale: 'ko-KR', timezoneId: 'Asia/Seoul' })).newPage();
    await wire(page, env, stats);
    await page.goto(base);
    await page.getByLabel('이메일').fill('student01@demo.link');
    await page.getByLabel('비밀번호').fill('demo-1234');
    await page.getByRole('button', { name: '로그인' }).click();
    const todo = page.getByTestId('todo');
    await todo.getByText('연습: 일차방정식 계단').waitFor();
    assert.equal(await todo.getByText('월 확인').count(), 0, '초안은 안 보임');
    await todo.getByRole('link', { name: /연습: 일차방정식 계단/ }).click();
    await page.getByRole('heading', { name: '연습: 일차방정식 계단' }).waitFor();
    assert.equal(await page.locator('.q-card').count(), 3);
    let body = await page.locator('body').innerText();
    assert.ok(!/정답 /.test(body), '풀기 전 정답 없음');
    const answer = async (card, item, v) => {
      if (item.type === 'CHOICE') await card.locator('.q-choice[data-k="' + v + '"]').click();
      else await card.getByLabel('답 입력').fill(v);
      await card.getByRole('button', { name: /제출/ }).click();
    };
    // 1번: 틀린 답 3번 → 기회 소진, 정답 공개
    const c1 = page.locator('.q-card').nth(0);
    const i1 = bank[await c1.getAttribute('data-item')];
    const wrong = i1.type === 'CHOICE' ? (i1.answer === '1' ? '2' : '1') : '999';
    await answer(c1, i1, wrong);
    await c1.getByText('다시 도전할 수 있어요 (1/3)').waitFor();
    await answer(c1, i1, wrong);
    await c1.getByText('(2/3)').waitFor();
    await answer(c1, i1, wrong);
    await c1.getByText('도전 기회를 다 썼어요').waitFor();
    await c1.locator('.answer-box').waitFor();
    assert.equal(await c1.getByRole('button', { name: /제출/ }).isVisible(), false);
    // 2번: 한 번에 맞힘
    const c2 = page.locator('.q-card').nth(1);
    const i2 = bank[await c2.getAttribute('data-item')];
    await answer(c2, i2, i2.type === 'CHOICE' ? i2.answer : String(i2.answer).split('|')[0]);
    await c2.getByText('한 번에 맞혔어요!').waitFor();
    await page.getByTestId('act-progress').getByText('끝낸 문항 2/3').waitFor();
    await noHScroll(page);
    await shot(page, '40-activity-solve');
    const mine = env.sheetRows('Attempts').filter((a) => a.activity_id === 'DEMO-A5' && a.student_code === env.sheetRows('Accounts').find((x) => x.email === 'student01@demo.link').student_code);
    assert.equal(mine.length, 4);
    // 활동 목록 → 출구 확인(힌트 없음, 성적 미반영 안내)
    await page.getByRole('link', { name: '활동', exact: true }).first().click();
    await page.getByRole('heading', { name: '선생님이 낸 활동' }).waitFor();
    await page.getByRole('heading', { name: '지난 활동' }).waitFor();
    await shot(page, '41-activity-list-student');
    await page.locator('[data-activity="DEMO-A7"]').click();
    await page.getByText('성적에 반영하지 않습니다').waitFor();
    assert.equal(await page.getByRole('button', { name: /힌트/ }).count(), 0);

    // 교사(PC)
    const tp = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'ko-KR', timezoneId: 'Asia/Seoul' })).newPage();
    await wire(tp, env, stats);
    await tp.goto(base);
    await tp.getByLabel('이메일').fill('teacher1@demo.link');
    await tp.getByLabel('비밀번호').fill('demo-1234');
    await tp.getByRole('button', { name: '로그인' }).click();
    await tp.getByRole('heading', { name: '담당 학급' }).waitFor();
    await tp.goto(base + '#/activities');
    await tp.getByRole('heading', { name: '활동 · 제출 현황' }).waitFor();
    assert.ok(await tp.locator('.act-card').count() >= 8);
    await tp.locator('[data-activity="DEMO-A8"]').getByText('초안').waitFor();
    await shot(tp, '42-activity-list-teacher');
    await tp.locator('[data-activity="DEMO-A6"]').getByRole('link', { name: '제출 현황' }).click();
    await tp.getByRole('heading', { name: '학생별' }).waitFor();
    assert.equal(await tp.locator('.act-grid tbody tr').count(), 30);
    body = await tp.locator('body').innerText();
    assert.ok(!body.includes('예시학생'), '보호 모드에서 실명 없음');
    const pend = tp.locator('.review-row.pending').first();
    const n0 = await tp.locator('.review-row.pending').count();
    assert.ok(n0 >= 1);
    await pend.getByLabel('피드백').fill('설명이 분명해요');
    await pend.getByRole('button', { name: '확인(잘함)' }).click();
    await tp.getByText('확인했습니다').waitFor();
    await tp.waitForFunction((n) => document.querySelectorAll('.review-row.pending').length === n - 1, n0);
    await shot(tp, '43-activity-results');
    // 새 활동
    await tp.getByRole('link', { name: '활동', exact: true }).first().click();
    await tp.getByRole('button', { name: '새 활동' }).click();
    const dlg = tp.getByRole('dialog');
    await dlg.getByLabel('활동 이름').fill('연습: 오늘 배운 것');
    await dlg.locator('.pick-row input').nth(0).check();
    await dlg.locator('.pick-row input').nth(1).check();
    await dlg.getByText('고른 문항 2개').waitFor();
    await dlg.getByRole('button', { name: '저장' }).click();
    await tp.getByText('활동을 저장했습니다').waitFor();
    await tp.locator('.act-card', { hasText: '연습: 오늘 배운 것' }).waitFor();
    assert.ok(env.sheetRows('Activities').some((a) => a.title === '연습: 오늘 배운 것' && a.status === 'OPEN'));

    assert.equal(stats.dialogs, 0);
    assert.deepEqual(stats.errors.filter((e) => !/favicon/.test(e)), [], '콘솔 오류 없음');
  } finally {
    await browser.close();
    srv.close();
  }
});

test('분석: 교사(PC) 학급 요약·히트맵·막대·살펴볼 학생 → 학생 흐름 · 기간 바꾸기 · 휴대폰 가로 넘침 없음', { timeout: 180000 }, async () => {
  const env = createEnv();
  env.ctx.setup();
  const owner = env.sheetRows('Accounts')[0];
  const tok0 = env.call('login', { email: owner.email, password: owner.temp_pw }).data.token;
  const tok = env.call('setPassword', { newPassword: 'SuperPass#2026' }, tok0).data.token;
  env.call('seedDemo', { test_password: 'demo-1234' }, tok);
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}/`;
  const browser = await chromium.launch();
  const stats = { requests: 0, dialogs: 0, errors: [] };
  try {
    const tp = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'ko-KR', timezoneId: 'Asia/Seoul' })).newPage();
    await wire(tp, env, stats);
    await tp.goto(base);
    await tp.getByLabel('이메일').fill('teacher1@demo.link');
    await tp.getByLabel('비밀번호').fill('demo-1234');
    await tp.getByRole('button', { name: '로그인' }).click();
    await tp.getByRole('heading', { name: '담당 학급' }).waitFor();
    await tp.getByRole('link', { name: '분석', exact: true }).first().click();
    await tp.getByRole('heading', { name: '수업 분석' }).waitFor();
    await tp.getByRole('heading', { name: '구간 히트맵 · 수업 × 구간' }).waitFor();
    assert.equal(await tp.locator('.ins-heat thead th').count(), 6, '수업 + 4구간 + 관찰 학생');
    const rows4 = await tp.locator('.ins-heat tbody tr').count();
    assert.ok(rows4 >= 5);
    assert.equal(await tp.getByTestId('phase-signals').locator('.ins-stack-row').count(), 4);
    assert.ok(await tp.getByTestId('units').locator('.ins-bar-row').count() >= 5);
    assert.ok(await tp.locator('.ins-col').count() === rows4);
    const watch = tp.getByTestId('watch');
    assert.ok(await watch.locator('.ins-watch').count() >= 3);
    let body = await tp.locator('body').innerText();
    assert.ok(!body.includes('예시학생'), '보호 모드에서 실명 없음');
    await shot(tp, '50-insights-pc');
    // 기간: 전체 → 수업이 늘어남
    await tp.getByRole('button', { name: '전체' }).click();
    await tp.waitForFunction((n) => document.querySelectorAll('.ins-heat tbody tr').length > n, rows4);
    // 영어 학급은 teacher1 담당이 아니라 목록에 없음
    assert.deepEqual(await tp.locator('.ins-filters select option').allInnerTexts(), ['[예시] 1학년 1반 수학']);
    // 학생 흐름
    await watch.locator('.ins-stu').first().click();
    await tp.getByRole('heading', { name: '흐름 · 최근부터' }).waitFor();
    const tl = tp.getByTestId('timeline');
    for (const k of ['수업', '활동', '스스로', '진단']) assert.ok(await tl.locator('.ins-ev-k', { hasText: k }).count() > 0, '흐름에 ' + k);
    await shot(tp, '51-insights-student');
    // 보호 모드 끄면 이름
    await tp.getByRole('button', { name: '코드명 보호' }).click();
    await tp.locator('.page-title').getByText(/예시학생\d\d/).waitFor();

    // 휴대폰
    const mp = await (await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, locale: 'ko-KR', timezoneId: 'Asia/Seoul' })).newPage();
    await wire(mp, env, stats);
    await mp.goto(base);
    await mp.getByLabel('이메일').fill('teacher3@demo.link');
    await mp.getByLabel('비밀번호').fill('demo-1234');
    await mp.getByRole('button', { name: '로그인' }).click();
    await mp.getByRole('heading', { name: '담당 학급' }).waitFor();
    await mp.goto(base + '#/insights');
    await mp.getByRole('heading', { name: '구간 히트맵 · 수업 × 구간' }).waitFor();
    await noHScroll(mp);
    await shot(mp, '52-insights-mobile');

    assert.equal(stats.dialogs, 0);
    assert.deepEqual(stats.errors.filter((e) => !/favicon/.test(e)), [], '콘솔 오류 없음');
  } finally {
    await browser.close();
    srv.close();
  }
});
