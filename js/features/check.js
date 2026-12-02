// 연결 점검(로그인 전에도 사용): GET ?ping 과 POST ping 응답 시간, 브라우저 정보
import { probe, isConfigured, GAS_URL } from '../api.js';
import { h, icon, mount, loading, busy, copyText } from '../ui.js';

function median(a) { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; }

function browserInfo() {
  const ua = navigator.userAgent;
  const os = /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac/.test(ua) ? 'macOS' : /CrOS/.test(ua) ? 'ChromeOS' : '기타';
  const br = /SamsungBrowser/.test(ua) ? '삼성 인터넷' : /Whale/.test(ua) ? '웨일' : /Edg\//.test(ua) ? 'Edge' : /CriOS|Chrome/.test(ua) ? 'Chrome' : /FxiOS|Firefox/.test(ua) ? 'Firefox' : /Safari/.test(ua) ? 'Safari' : '기타';
  const inApp = /KAKAOTALK|NAVER|Instagram|FBAN|Line\//i.test(ua) ? ' (앱 내 브라우저)' : '';
  return os + ' · ' + br + inApp + ' · 화면 ' + window.innerWidth + 'px';
}

export function checkPanel() {
  const out = h('div');
  const run = h('button', { class: 'btn primary' }, icon('wifi', 18), '연결 점검 시작');
  run.onclick = () => busy(run, async () => {
    if (!isConfigured()) {
      mount(out, h('div', { class: 'notice warn', text: 'config.js의 GAS_URL이 비어 있어 점검할 수 없습니다.' }));
      return;
    }
    mount(out, loading('3회씩 측정하는 중…'));
    const r = await probe(3);
    const g = median(r.get), p = median(r.post);
    const okAll = r.errors.length === 0;
    const report = [
      '연결 점검 ' + new Date().toISOString(),
      browserInfo(),
      'GET ping: ' + (r.get.length ? r.get.join('/') + 'ms (중앙 ' + g + ')' : '실패'),
      'POST ping: ' + (r.post.length ? r.post.join('/') + 'ms (중앙 ' + p + ')' : '실패'),
      r.errors.length ? '오류: ' + r.errors.join(' | ') : '오류 없음'
    ].join('\n');
    mount(out, h('div', { class: 'card' },
      h('h3', { class: 'card-title', text: okAll ? '연결 정상' : '일부 실패' }),
      h('ul', { class: 'checklist' },
        h('li', { class: r.get.length === 3 ? 'pass' : 'fail' }, h('span', { class: 'mark', 'aria-hidden': 'true' }, icon(r.get.length === 3 ? 'check' : 'x', 18)), h('strong', { text: '상태 확인(GET)' }),
          h('span', { class: 'muted', text: r.get.length ? ' — 중앙값 ' + g + 'ms' : ' — 실패' })),
        h('li', { class: r.post.length === 3 ? 'pass' : 'fail' }, h('span', { class: 'mark', 'aria-hidden': 'true' }, icon(r.post.length === 3 ? 'check' : 'x', 18)), h('strong', { text: '요청 전송(POST)' }),
          h('span', { class: 'muted', text: r.post.length ? ' — 중앙값 ' + p + 'ms' : ' — 실패' }))),
      r.errors.length ? h('pre', { class: 'mono small error-text', text: r.errors.join('\n') }) : null,
      h('p', { class: 'muted small', text: browserInfo() }),
      h('button', { class: 'btn sm', onclick: () => copyText(report) }, icon('copy', 16), '결과 복사')));
  });
  return h('div', { class: 'stack' },
    h('div', { class: 'card' },
      h('h3', { class: 'card-title', text: '이 기기의 연결' }),
      h('p', { class: 'small muted', text: '서버 주소: ' + (GAS_URL ? GAS_URL.replace(/\/s\/([^/]{6})[^/]*/, '/s/$1…') : '(설정 안 됨)') }),
      run),
    out);
}

export function checkView(ctx) {
  ctx.publicPage(h('div', { class: 'card form' },
    h('h2', { text: '연결 점검' }),
    h('p', { class: 'small muted', text: '로그인이 안 될 때, PC와 휴대폰에서 각각 실행해 결과를 알려 주세요.' }),
    checkPanel(),
    h('div', { class: 'form-links' }, h('a', { href: '#/login', text: '로그인으로 돌아가기' }))));
}
