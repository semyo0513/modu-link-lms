// 화면 시험: 헤드리스 Chromium + 정적 서버. Apps Script URL 요청은 가짜 시트 위의 Code.gs로 보낸다.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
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
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'ko-KR', timezoneId: 'Asia/Seoul' });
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
    await page.getByRole('button', { name: '명단 붙여넣기' }).click();
    await page.getByRole('textbox', { name: '명단' }).fill('a1@s.kr\t가학생\t학생\t1\t1\na2@s.kr, 나학생, 학생, 1, 2\nbad-line');
    await page.getByRole('button', { name: '등록' }).click();
    await page.getByText('구성원 2명 추가 · 새 계정 2개 · 실패 1줄').waitFor();
    await shot(page, '07-import');
    await page.getByRole('button', { name: '닫기' }).click();
    await page.getByText('학생 2명').waitFor();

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
