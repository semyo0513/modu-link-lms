// 분석(교사·슈퍼관리자, 담당 학급)
// 학급: 요약 · 구간별 신호 · 구간 히트맵(수업×구간) · 수업별 신호 흐름 · 태그 · 지원 방법 · 단원별 정답률 · 살펴볼 학생
// 학생: 신호 흐름 · 태그 · 단원 상태 · 타임라인(관찰·활동·스스로 학습·진단·다음 차시 약속)
// 학생은 코드로 다룬다(보호 모드를 끄면 이름). 순위·점수 없이 '어디서 막혔는지'만 보여 준다.
import { store } from '../store.js';
import { call, swr } from '../api.js';
import { setRefresher } from '../sync.js';
import { h, icon, mount, loading, empty, errorBox, badge, nameEl, fmtTime } from '../ui.js';
import { sigPill } from './cockpit.js';
import { levelPill } from './learn.js';
import { KIND_KO } from './activities.js';

const SIG = [
  { k: 'G', label: '이해', glyph: '●' },
  { k: 'Y', label: '확인', glyph: '▲' },
  { k: 'R', label: '지원', glyph: '■' }
];
const PERIODS = [[2, '최근 2주'], [4, '최근 4주'], [0, '전체']];
const KEY = 'link.insights';
const enc = encodeURIComponent;
const pct = (r) => (r === null || r === undefined ? '-' : Math.round(r * 100) + '%');
const md = (d) => { const p = String(d || '').split('-'); return p.length === 3 ? Number(p[1]) + '/' + Number(p[2]) : d; };
function pref() { try { return JSON.parse(sessionStorage.getItem(KEY) || '{}'); } catch { return {}; } }
function savePref(p) { try { sessionStorage.setItem(KEY, JSON.stringify(Object.assign(pref(), p))); } catch { /* 무시 */ } }

async function namesOf(classId) {
  if (store.state.protect) return {};
  const ros = await call('roster.get', { class_id: classId, reveal: true }, { retries: 2 });
  const m = {};
  ros.students.forEach((s) => { m[s.code] = s.name; });
  return m;
}

function legend() {
  return h('div', { class: 'ins-legend', 'aria-label': '범례' }, SIG.map((s) =>
    h('span', { class: 'ins-key' }, h('span', { class: 'ins-swatch s-' + s.k, 'aria-hidden': 'true' }), s.glyph + ' ' + s.label)));
}
/** 100% 누적 가로 막대 한 줄 */
function stackRow(label, c, sub) {
  const n = c.G + c.Y + c.R;
  const tip = label + ' · ' + SIG.map((s) => s.glyph + s.label + ' ' + c[s.k]).join(' · ');
  return h('div', { class: 'ins-stack-row', title: tip },
    h('span', { class: 'ins-row-label' }, label, sub ? h('span', { class: 'muted small', text: ' ' + sub }) : null),
    h('div', { class: 'ins-stack', role: 'img', 'aria-label': tip },
      n ? SIG.filter((s) => c[s.k]).map((s) => h('span', { class: 'ins-seg s-' + s.k, style: { flexGrow: String(c[s.k]) } })) : h('span', { class: 'ins-seg none' })),
    h('span', { class: 'ins-row-val' }, n ? Math.round(((c.Y + c.R) / n) * 100) + '% ▲■' : '-'));
}
/** 한 가지 색 가로 막대(크기 비교) */
function barList(rows, { label, value, max, text, sub }) {
  const m = max || Math.max(1, ...rows.map(value));
  return h('div', { class: 'ins-bars' }, rows.map((r) => h('div', { class: 'ins-bar-row', title: label(r) + ' · ' + text(r) },
    h('span', { class: 'ins-row-label' }, label(r), sub ? h('span', { class: 'muted small ins-sub', text: sub(r) }) : null),
    h('div', { class: 'ins-track' }, h('span', { class: 'ins-fill', style: { width: Math.max(2, Math.round((value(r) / m) * 100)) + '%' } })),
    h('span', { class: 'ins-row-val', text: text(r) }))));
}
/** 수업별 신호 누적 세로 막대 */
function columns(rows) {
  const max = Math.max(1, ...rows.map((r) => r.G + r.Y + r.R));
  return h('div', { class: 'ins-cols-wrap' },
    h('div', { class: 'ins-cols', role: 'img', 'aria-label': '수업별 신호 수(아래 표에 같은 값)' }, rows.map((r) => {
      const n = r.G + r.Y + r.R;
      const tip = md(r.date) + ' · ' + SIG.map((s) => s.glyph + s.label + ' ' + r[s.k]).join(' · ');
      return h('div', { class: 'ins-col', title: tip },
        h('span', { class: 'ins-col-n', text: n ? String(r.Y + r.R) : '' }),
        h('div', { class: 'ins-col-bar', style: { height: Math.round((n / max) * 100) + '%' } },
          SIG.slice().reverse().filter((s) => r[s.k]).map((s) => h('span', { class: 'ins-seg s-' + s.k, style: { flexGrow: String(r[s.k]) } }))),
        h('span', { class: 'ins-col-x', text: md(r.date) }));
    })),
    h('p', { class: 'muted small', text: '막대 위 숫자: ▲·■ 수 · 막대 높이: 그날 관찰 수' }));
}

// ================================================================== 학급
export function insightsView(ctx) {
  const box = h('div', null, loading());
  const classSel = h('select', { 'aria-label': '학급' });
  const periodEl = h('div', { class: 'seg-ctl', role: 'group', 'aria-label': '기간' });
  let p = pref(), classes = [];
  if (p.weeks === undefined) p.weeks = 4;
  ctx.shell('/insights', h('section', { class: 'page wide' },
    h('div', { class: 'page-head' },
      h('div', null, h('p', { class: 'eyebrow', text: '분석' }), h('h1', { class: 'page-title', text: '수업 분석' })),
      h('div', { class: 'row-actions ins-filters' }, classSel, periodEl)),
    box));
  const drawPeriod = () => mount(periodEl, PERIODS.map(([w, l]) => h('button', { type: 'button', class: 'seg-btn', 'aria-pressed': String(p.weeks === w),
    onclick: () => { p.weeks = w; savePref({ weeks: w }); drawPeriod(); load(); } }, l)));
  drawPeriod();
  classSel.onchange = () => { p.class_id = classSel.value; savePref({ class_id: p.class_id }); load(); };

  async function load() {
    try {
      if (!classes.length) {
        classes = (await call('home', {}, { retries: 2 })).classes;
        if (!classes.length) { mount(box, empty('담당 학급이 없습니다', '학급 구성원으로 등록되면 분석을 볼 수 있습니다.')); return; }
        if (!classes.some((c) => c.class_id === p.class_id)) p.class_id = classes[0].class_id;
        mount(classSel, classes.map((c) => h('option', { value: c.class_id, selected: c.class_id === p.class_id }, c.title)));
      }
      mount(box, loading());
      const [d, names] = await Promise.all([call('insights.class', { class_id: p.class_id, weeks: p.weeks }, { retries: 2 }), namesOf(p.class_id)]);
      render(d, names);
    } catch (e) { mount(box, errorBox(e, load)); }
  }

  function render(d, names) {
    const s = d.summary;
    if (!s.sessions && !s.attempts) {
      mount(box, empty('이 기간에는 기록이 없습니다', '수업 콕핏에서 관찰을 기록하거나 활동을 내면 여기에 모입니다. 기간을 ‘전체’로 바꿔 보세요.'));
      return;
    }
    const share = (k) => (s.obs ? Math.round((s[k] / s.obs) * 100) + '%' : '-');
    const studentLink = (code) => h('a', { class: 'ins-stu', href: '#/insights/' + enc(d.class.class_id) + '/' + enc(code) }, nameEl(names[code] || '', code));
    const sel = h('select', { class: 'ins-pick', 'aria-label': '학생 고르기' }, h('option', { value: '' }, '학생 고르기'), d.codes.map((c) => h('option', { value: c }, names[c] ? names[c] + ' (' + c + ')' : c)));
    sel.onchange = () => { if (sel.value) location.hash = '#/insights/' + enc(d.class.class_id) + '/' + enc(sel.value); };
    mount(box,
      h('p', { class: 'muted small', text: d.class.title + ' · ' + (d.since ? md(d.since) + ' 이후' : '전체 기간') + ' · 학생 ' + s.students + '명' }),
      h('div', { class: 'stat-row five' },
        h('div', { class: 'stat' }, h('strong', { text: s.sessions + '회' }), h('span', { text: '수업' })),
        h('div', { class: 'stat' }, h('strong', { text: String(s.obs) }), h('span', { text: '관찰(학생 ' + s.observed_students + '명)' })),
        h('div', { class: 'stat' }, h('strong', { text: share('Y') + ' · ' + share('R') }), h('span', { text: '▲ 확인 · ■ 지원' })),
        h('div', { class: 'stat' }, h('strong', { text: s.resolve_min === null ? '-' : Math.round(s.resolve_min * 10) / 10 + '분' }), h('span', { text: '■ 도움까지(중앙값)' })),
        h('div', { class: 'stat' }, h('strong', { text: pct(s.rate) }), h('span', { text: '문항 정답(' + s.attempts + '번 풂)' }))),

      h('div', { class: 'grid two' },
        h('div', { class: 'card', 'data-testid': 'phase-signals' },
          h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: '구간별 신호' }), legend()),
          h('p', { class: 'muted small', text: '어느 구간에서 ▲·■가 많이 나왔는지(오른쪽 숫자: ▲·■ 비율)' }),
          h('div', { class: 'ins-stacks' }, d.phase_totals.map((ph) => stackRow(ph.label, ph, (ph.G + ph.Y + ph.R) + '건')))),
        h('div', { class: 'card' },
          h('h2', { class: 'card-title', text: '자주 나온 태그' }),
          d.tags.length ? barList(d.tags.slice(0, 8), { label: (r) => r.tag, value: (r) => r.n, text: (r) => r.n + '회 · ' + r.students + '명' }) : empty('태그 기록이 없습니다'))),

      h('div', { class: 'card', 'data-testid': 'heatmap' },
        h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: '구간 히트맵 · 수업 × 구간' }),
          h('div', { class: 'ins-heat-key' }, h('span', { class: 'muted small', text: '▲·■ 비율' }), [0, 1, 2, 3, 4].map((i) => h('span', { class: 'hk h' + i, 'aria-hidden': 'true' })), h('span', { class: 'muted small', text: '낮음 → 높음' }))),
        h('p', { class: 'muted small', text: '칸 숫자: ▲·■ 수 / 관찰 수. 색이 진할수록 그 구간에서 확인·지원이 많았던 수업입니다.' }),
        heatmap(d)),

      h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: '수업별 신호 흐름' }), legend()),
        d.sessions.length ? columns(d.sessions) : empty('수업 기록이 없습니다')),

      h('div', { class: 'grid two' },
        h('div', { class: 'card', 'data-testid': 'units' },
          h('h2', { class: 'card-title', text: '단원별 문항 정답률' }),
          h('p', { class: 'muted small', text: '활동 + 스스로 학습. 정답률 낮은 단원부터(5번 이상 푼 단원)' }),
          d.units.length ? barList(d.units, { label: (r) => r.unit, value: (r) => r.rate || 0, max: 1, text: (r) => pct(r.rate),
            sub: (r) => '첫 시도 ' + pct(r.first_rate) + ' · 힌트 ' + pct(r.hint_rate) }) : empty('문항 풀이 기록이 없습니다')),
        h('div', { class: 'card' },
          h('h2', { class: 'card-title', text: '■ 지원 방법' }),
          h('p', { class: 'muted small', text: '■ 지원 필요 학생을 도운 방법(해결된 경우)' }),
          d.methods.length ? barList(d.methods, { label: (r) => r.method, value: (r) => r.n, text: (r) => r.n + '회' }) : empty('지원 기록이 없습니다'))),

      h('div', { class: 'card', 'data-testid': 'watch' },
        h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: '살펴볼 학생 ' + d.watch.length + '명' }), sel),
        h('p', { class: 'muted small', text: '최근 3회 수업에서 ▲·■ 2번 이상 · 문항 정답 60% 미만 · ■ 3번 이상 중 하나라도 해당(코드순, 순위 아님)' }),
        d.watch.length
          ? h('ul', { class: 'list' }, d.watch.map((w) => h('li', { class: 'list-row ins-watch' },
            h('div', { class: 'list-main' }, studentLink(w.code),
              h('div', { class: 'chips' }, w.why.map((x) => h('span', { class: 'chip', text: x })), w.top_tag ? h('span', { class: 'chip tag', text: w.top_tag }) : null)),
            w.last_sig ? sigPill(w.last_sig, true) : null)))
          : empty('지금은 따로 살펴볼 학생이 없습니다')));
  }
  setRefresher(load);
  load();
}

function heatmap(d) {
  if (!d.sessions.length) return empty('수업 기록이 없습니다');
  const lv = (yr, n) => (!n ? -1 : Math.min(4, Math.floor((yr / n) * 5)));
  return h('div', { class: 'table-wrap' }, h('table', { class: 'table compact ins-heat' },
    h('thead', null, h('tr', null, h('th', { text: '수업' }), d.phases.map((p) => h('th', { text: p.label })), h('th', { text: '관찰 학생' }))),
    h('tbody', null, d.sessions.slice().reverse().map((s) => h('tr', null,
      h('th', { scope: 'row', text: md(s.date) }),
      s.cells.map((c, i) => {
        const n = c.G + c.Y + c.R, yr = c.Y + c.R, l = lv(yr, n);
        return h('td', { class: 'hc ' + (l < 0 ? 'h-none' : 'h' + l), title: md(s.date) + ' ' + d.phases[i].label + ' · ●' + c.G + ' ▲' + c.Y + ' ■' + c.R },
          n ? yr + '/' + n : '–');
      }),
      h('td', { class: 'muted', text: s.observed + '명' })))),
    h('tfoot', null, h('tr', null, h('th', { text: '합계' }),
      d.phase_totals.map((c) => { const n = c.G + c.Y + c.R, yr = c.Y + c.R, l = lv(yr, n); return h('td', { class: 'hc ' + (l < 0 ? 'h-none' : 'h' + l) }, n ? yr + '/' + n : '–'); }),
      h('td', null)))));
}

// ================================================================== 학생 한 명
export function insightStudentView(ctx, classId, code) {
  const box = h('div', null, loading());
  const p = pref();
  const weeks = p.weeks === undefined ? 0 : p.weeks;
  ctx.shell('/insights', h('section', { class: 'page' }, h('a', { href: '#/insights', class: 'back' }, icon('back', 18), '수업 분석'), box));
  const load = async () => {
    try {
      await swr([['insights.student', { class_id: classId, code, weeks }]], async ([d]) => render(d, await namesOf(classId).catch(() => ({}))));
    } catch (e) { mount(box, errorBox(e, load)); }
  };
  function render(d, names) {
    const sg = d.signals, n = sg.G + sg.Y + sg.R;
    mount(box,
      h('div', { class: 'page-head' },
        h('div', null, h('p', { class: 'eyebrow', text: d.class.title + ' · ' + (d.since ? md(d.since) + ' 이후' : '전체 기간') }),
          h('h1', { class: 'page-title' }, nameEl(names[code] || '', code)))),
      h('div', { class: 'grid two' },
        h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: '수업 신호' }), legend()),
          h('p', { class: 'muted small', text: '관찰 ' + n + '번 · ' + SIG.map((s) => s.glyph + ' ' + s.label + ' ' + sg[s.k]).join(' · ') }),
          d.trend.length ? columns(d.trend) : empty('수업 기록이 없습니다'),
          d.tags.length ? h('div', { class: 'chips' }, d.tags.map((t) => h('span', { class: 'chip tag', text: t.tag + ' ' + t.n }))) : null),
        h('div', { class: 'card' },
          h('h2', { class: 'card-title', text: '단원 상태' }),
          h('p', { class: 'muted small', text: '활동·스스로 학습 문항 기준' }),
          d.units.length ? h('ul', { class: 'list' }, d.units.map((u) => h('li', { class: 'list-row' },
            h('span', { class: 'list-main' }, u.unit, h('span', { class: 'muted small', text: ' ' + u.correct + '/' + u.n })), levelPill(u.level)))) : empty('풀이 기록이 없습니다'))),
      h('div', { class: 'card', 'data-testid': 'timeline' },
        h('h2', { class: 'card-title', text: '흐름 · 최근부터' }),
        d.events.length ? timeline(d.events) : empty('이 기간에는 기록이 없습니다')));
  }
  setRefresher(load);
  load();
}

function timeline(events) {
  const byDate = [];
  events.forEach((e) => {
    const last = byDate[byDate.length - 1];
    if (last && last.date === e.date) last.list.push(e); else byDate.push({ date: e.date, list: [e] });
  });
  return h('ol', { class: 'ins-tl' }, byDate.map((g) => h('li', { class: 'ins-tl-day' },
    h('h3', { class: 'ins-tl-date', text: md(g.date) }),
    h('ul', { class: 'ins-tl-list' }, g.list.map(eventRow)))));
}
function eventRow(e) {
  const t = (s) => h('span', { class: 'muted small', text: s });
  if (e.type === 'OBS') {
    return h('li', { class: 'ins-ev obs' }, h('span', { class: 'ins-ev-k', text: '수업' }),
      h('div', { class: 'ins-ev-main' }, h('div', { class: 'ins-ev-line' }, sigPill(e.signal, true), t(e.phase + ' 구간' + (e.by ? ' · ' + e.by : '') + ' · ' + fmtTime(e.at).split(' ').slice(-1)[0]),
        e.tags.map((x) => h('span', { class: 'chip tag', text: x }))),
      e.memo ? h('p', { class: 'small', text: e.memo }) : null,
      e.support ? h('p', { class: 'small' }, h('span', { class: 'muted', text: '도움: ' }), e.support) : null));
  }
  if (e.type === 'ACT') {
    return h('li', { class: 'ins-ev act' }, h('span', { class: 'ins-ev-k', text: '활동' }),
      h('div', { class: 'ins-ev-main' }, h('div', { class: 'ins-ev-line' }, badge(KIND_KO[e.kind] || e.kind, 'subject'), h('strong', { text: e.title })),
        t('푼 문항 ' + e.done + '/' + e.total + (e.graded ? ' · 맞힘 ' + e.correct + '/' + e.graded + ' (첫 시도 ' + e.first + ')' : '') + (e.hint ? ' · 힌트 ' + e.hint + '번' : ''))));
  }
  if (e.type === 'SELF') {
    return h('li', { class: 'ins-ev self' }, h('span', { class: 'ins-ev-k', text: '스스로' }),
      h('div', { class: 'ins-ev-main' }, h('span', { text: '연습 ' + e.n + '문항 · 맞힘 ' + e.correct })));
  }
  if (e.type === 'DIAG') {
    return h('li', { class: 'ins-ev diag' }, h('span', { class: 'ins-ev-k', text: '진단' }),
      h('div', { class: 'ins-ev-main' }, h('span', { text: '나의 진단 ' + e.correct + '/' + e.total }),
        h('div', { class: 'chips' }, e.units.filter((u) => u.level !== 'GOOD').map((u) => h('span', { class: 'chip' }, levelPill(u.level), ' ' + u.unit)))));
  }
  return h('li', { class: 'ins-ev note' }, h('span', { class: 'ins-ev-k', text: '약속' }),
    h('div', { class: 'ins-ev-main' }, h('p', { class: 'small', text: e.body }), e.by ? t(e.by) : null));
}
