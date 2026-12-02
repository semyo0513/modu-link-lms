// 명렬 CSV: 양식 내려받기 · 올리기(미리보기 → 등록 → 결과/임시 비밀번호) · 현재 명렬 내려받기
import { call } from '../api.js';
import { h, icon, modal, toast, select, field, badge, copyText } from '../ui.js';
import { parseCSV, toCSV, download, readText, rosterFromRows, TEMPLATES } from '../csv.js';

const stamp = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());
const safeName = (s) => String(s || '').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'class';

/**
 * 명렬 도구 모음.
 * opts.classId: 있으면 그 학급 구성원으로 등록, 없으면 계정만
 * opts.classTitle, opts.members(현재 명렬 내려받기용), opts.onDone
 */
export function rosterTools(opts) {
  const file = h('input', { type: 'file', accept: '.csv,.tsv,.txt,text/csv', class: 'sr-only', id: 'roster-file', 'aria-label': 'CSV 파일 선택' });
  file.addEventListener('change', async () => {
    const f = file.files && file.files[0];
    file.value = '';
    if (!f) return;
    if (f.size > 1024 * 1024) { toast('파일이 너무 큽니다(1MB 이하).', 'error'); return; }
    if (/\.xlsx?$/i.test(f.name)) { toast('엑셀 파일은 ‘다른 이름으로 저장 → CSV’로 저장한 뒤 올려 주세요.', 'error'); return; }
    const { text, encoding } = await readText(f);
    preview(opts, text, f.name + ' · ' + encoding);
  });
  return h('div', { class: 'roster-tools' },
    h('div', { class: 'tool-group', role: 'group', 'aria-label': '양식 내려받기' },
      h('span', { class: 'tool-label', text: '양식' }),
      h('button', { class: 'btn sm', onclick: () => download(TEMPLATES.student.file, toCSV(TEMPLATES.student.rows)) }, icon('download', 16), '학생 명렬'),
      h('button', { class: 'btn sm', onclick: () => download(TEMPLATES.teacher.file, toCSV(TEMPLATES.teacher.rows)) }, icon('download', 16), '교사 명렬')),
    h('div', { class: 'tool-group', role: 'group', 'aria-label': '올리기' },
      h('label', { class: 'btn sm primary', for: 'roster-file', tabindex: '0', onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); file.click(); } } }, icon('upload', 16), 'CSV 올리기'),
      file,
      h('button', { class: 'btn sm', onclick: () => pasteModal(opts) }, '붙여넣기'),
      opts.members ? h('button', { class: 'btn sm', onclick: () => exportMembers(opts) }, icon('download', 16), '현재 명렬') : null));
}

function exportMembers(opts) {
  const rows = [['이메일', '이름', '학급역할', '좌석행', '좌석열', '학생코드', '계정상태', '시작일', '종료일']];
  opts.members.filter((m) => m.active).forEach((m) => rows.push([m.email, m.name, m.class_role, m.seat_row, m.seat_col, m.student_code, m.account_status, m.start_date, m.end_date]));
  download('roster_' + safeName(opts.classId) + '_' + stamp() + '.csv', toCSV(rows));
  toast('실명이 들어 있는 파일입니다. 공유 폴더에 두지 마세요.');
}

async function pasteModal(opts) {
  const ta = h('textarea', { rows: '10', class: 'mono', placeholder: '스프레드시트에서 머리글(이메일, 이름, …)과 함께 복사해 붙여넣으세요.' });
  const ok = await modal('명렬 붙여넣기', h('div', null,
    h('p', { class: 'small', text: '엑셀·구글 시트에서 범위를 복사해 붙여넣으면 됩니다. 머리글이 없으면 이메일, 이름, 학급역할, 좌석행, 좌석열 순서로 읽습니다.' }),
    field('명렬', ta)),
  [{ label: '취소', value: false }, { label: '미리보기', value: true, primary: true }]);
  if (ok && ta.value.trim()) preview(opts, ta.value, '붙여넣기');
}

async function preview(opts, text, source) {
  const rows = parseCSV(text);
  const kindSel = select([['student', '학생 명렬'], ['teacher', '교사 명렬']], guessKind(rows));
  const box = h('div');
  let parsed;
  const draw = () => {
    parsed = rosterFromRows(rows, kindSel.value);
    const bad = parsed.items.filter((x) => x.error);
    box.replaceChildren(
      h('p', { class: 'small' }, `${parsed.items.length}명 읽음`, bad.length ? h('strong', { class: 'error-text', text: ` · 확인 필요 ${bad.length}줄(등록에서 빠짐)` }) : ' · 형식 이상 없음',
        parsed.headerFound ? '' : ' · 머리글이 없어 순서대로 읽었습니다'),
      parsed.items.length ? h('div', { class: 'table-wrap preview' }, h('table', { class: 'table compact' },
        h('thead', null, h('tr', null, ['줄', '이메일', '이름', '학급역할', '좌석', ''].map((t) => h('th', { text: t })))),
        h('tbody', null, parsed.items.slice(0, 300).map((it) => h('tr', { class: it.error ? 'row-error' : '' },
          h('td', { text: String(it._line) }), h('td', { class: 'sensitive', text: it.email }), h('td', { class: 'sensitive', text: it.name }),
          h('td', { text: it.class_role }), h('td', { text: it.seat_row ? it.seat_row + '-' + it.seat_col : '' }),
          h('td', null, it.error ? badge(it.error, 'st-disabled') : badge('OK', 'st-approved'))))))) : h('p', { class: 'error-text', text: '등록할 줄을 찾지 못했습니다. 양식의 머리글을 확인해 주세요.' }));
  };
  kindSel.addEventListener('change', draw);
  draw();
  const go = await modal('명렬 미리보기', h('div', null,
    h('p', { class: 'muted small', text: source + (opts.classId ? ' → ' + (opts.classTitle || '학급') + ' 구성원으로 등록' : ' → 계정만 등록(학급 지정 없음)') }),
    field('학급역할이 빈 줄의 기본값', kindSel),
    box,
    h('p', { class: 'hint', text: '이미 있는 계정은 새로 만들지 않습니다. 이미 학급 구성원이면 좌석·학급역할만 고칩니다.' })),
  [{ label: '취소', value: false }, { label: '등록', value: true, primary: true }]);
  if (!go) return;
  const valid = parsed.items.filter((x) => !x.error);
  if (!valid.length) { toast('등록할 줄이 없습니다.', 'error'); return; }
  try {
    const r = await call('members.import', {
      class_id: opts.classId || undefined,
      default_role: kindSel.value === 'teacher' ? '교사' : '학생',
      rows: valid.map(({ _line, email, name, class_role, seat_row, seat_col }) => ({ _line, email, name, class_role, seat_row, seat_col }))
    }, { timeout: 90000 });
    await resultModal(r, parsed.items.filter((x) => x.error), opts);
    if (opts.onDone) opts.onDone();
  } catch (e) { toast(e.message, 'error'); }
}

function guessKind(rows) {
  const head = (rows[0] || []).join(',');
  const body = rows.slice(1).filter((r) => !String(r[0] || '').startsWith('#')).map((r) => r.join(',')).join('\n');
  if (/좌석|seat/i.test(head) || /학생/.test(body)) return 'student';
  if (/학급역할|role/i.test(head) || /담당교사|협력교사|전문교원/.test(body)) return 'teacher';
  return 'student';
}

function resultModal(r, clientBad, opts) {
  const withTemp = r.results.filter((x) => x.temp_pw);
  const fails = r.results.filter((x) => !x.ok).concat(clientBad.map((x) => ({ line: x._line, email: x.email, note: x.error })));
  fails.sort((a, b) => a.line - b.line);
  const tempCsv = () => toCSV([['이메일', '이름', '학급역할', '임시비밀번호']].concat(withTemp.map((x) => [x.email, x.name, x.class_role, x.temp_pw])));
  return modal('등록 결과', h('div', null,
    h('div', { class: 'stat-row' },
      stat('학급 추가', r.added), stat('정보 수정', r.updated), stat('새 계정', r.accounts), stat('실패', fails.length, fails.length ? 'bad' : '')),
    fails.length ? h('details', { class: 'small', open: true }, h('summary', { text: '실패한 줄' }),
      h('ul', { class: 'list' }, fails.map((x) => h('li', { class: 'list-row error-text', text: x.line + '줄 ' + (x.email || '') + ' — ' + x.note })))) : null,
    withTemp.length ? h('div', null,
      h('p', { class: 'small', text: '새 계정 ' + withTemp.length + '개의 임시 비밀번호입니다. 이 창을 닫으면 다시 볼 수 없습니다(필요하면 사용자 메뉴에서 재발급).' }),
      h('div', { class: 'row-actions left' },
        h('button', { class: 'btn sm primary', onclick: () => download('temp_passwords_' + safeName(opts.classId || 'accounts') + '_' + stamp() + '.csv', tempCsv()) }, icon('download', 16), '임시 비밀번호 CSV'),
        h('button', { class: 'btn sm', onclick: () => copyText(withTemp.map((x) => x.email + '\t' + x.temp_pw).join('\n')) }, icon('copy', 16), '복사')),
      h('p', { class: 'hint', text: '학생에게 나눠 준 뒤 파일은 지워 주세요. 첫 로그인 때 새 비밀번호를 정하면 임시 비밀번호는 사라집니다.' })) : null));
}

function stat(label, n, cls = '') {
  return h('div', { class: 'stat ' + cls }, h('strong', { text: String(n) }), h('span', { text: label }));
}
