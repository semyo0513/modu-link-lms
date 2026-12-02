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
    const out = env.ctx.doPost({ postData: { contents: req.postData() } });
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
    await page.getByText('예시학생01').waitFor();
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
    // 관리 메뉴 없음, 관리 주소 직접 접근도 차단
    assert.equal(await page2.locator('.bottomnav').getByText('관리').count(), 0);
    await page2.goto(base + '#/admin/users');
    await page2.getByText('이 화면을 볼 권한이 없습니다').waitFor();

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
    assert.deepEqual(await page4.locator('.bottomnav a').allInnerTexts(), ['홈', '활동']);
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
  const demo = env.call('seedDemo', {}, tok).data;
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
