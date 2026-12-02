// CSV 읽기·쓰기. 엑셀 호환: 내려받기는 UTF-8 + BOM, 올리기는 UTF-8과 한국어 엑셀 기본 저장(CP949/EUC-KR) 모두 읽는다.

/** RFC 4180 수준의 CSV 파서. 구분자는 첫 줄을 보고 쉼표/탭/세미콜론 중에서 고른다. */
export function parseCSV(text) {
  text = String(text || '').replace(/^﻿/, '');
  const first = text.split(/\r?\n/, 1)[0] || '';
  const count = (ch) => first.split(ch).length - 1;
  const delim = count('\t') > count(',') ? '\t' : (count(';') > count(',') ? ';' : ',');
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else q = false;
      } else cell += ch;
    } else if (ch === '"' && cell === '') q = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some((c) => c !== ''));
}

/** 수식으로 해석될 수 있는 값(=,+,-,@로 시작)은 엑셀에서 열 때 실행되지 않게 앞에 '를 붙인다. */
function safeCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
export function toCSV(rows) {
  return '﻿' + rows.map((r) => r.map(safeCell).join(',')).join('\r\n') + '\r\n';
}

// 파일 이름은 영문만: 일부 브라우저(앱 내 브라우저 등)는 한글 이름을 무시하고 'download'로 저장한다.
export function download(filename, text, type = 'text/csv;charset=utf-8') {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** 파일을 글자로: UTF-8로 읽고, 깨지면 EUC-KR(CP949)로 다시 읽는다. */
export async function readText(file) {
  const buf = await file.arrayBuffer();
  try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), encoding: 'UTF-8' }; }
  catch { return { text: new TextDecoder('euc-kr').decode(buf), encoding: 'EUC-KR(엑셀 기본)' }; }
}

// ---- 명렬 양식 ----
const ALIASES = {
  email: ['이메일', '이메일(로그인id)', 'email', 'e-mail', '메일', '아이디', 'id', '로그인id'],
  name: ['이름', '성명', '표시명', 'name'],
  class_role: ['학급역할', '역할', '구분', 'role', 'class_role'],
  seat_row: ['좌석행', '행', 'row', 'seat_row'],
  seat_col: ['좌석열', '열', 'col', 'column', 'seat_col']
};
const norm = (s) => String(s || '').toLowerCase().replace(/[\s_\-()]/g, '').replace('(로그인id)', '');

export const TEMPLATES = {
  student: {
    file: 'student_roster_template.csv',
    rows: [
      ['이메일', '이름', '좌석행', '좌석열'],
      ['# 안내: #으로 시작하는 줄은 등록되지 않습니다. 이 줄과 아래 예시 줄은 지우거나 그대로 두세요.', '', '', ''],
      ['# 이메일은 로그인 ID입니다(실제 메일이 아니어도 됨). 좌석은 비워도 되며 나중에 좌석 편집에서 정할 수 있습니다.', '', '', ''],
      ['#예시) s01@school.kr', '홍길동', '1', '1'],
      ['#예시) s02@school.kr', '김하나', '1', '2']
    ]
  },
  teacher: {
    file: 'teacher_roster_template.csv',
    rows: [
      ['이메일', '이름', '학급역할'],
      ['# 안내: #으로 시작하는 줄은 등록되지 않습니다. 학급역할은 담당교사 / 협력교사 / 전문교원 중 하나입니다.', '', ''],
      ['#예시) teacher1@school.kr', '박담당', '담당교사'],
      ['#예시) teacher2@school.kr', '이협력', '협력교사']
    ]
  }
};

/**
 * CSV 행 배열 → 등록용 객체. 머리글을 찾으면 열 순서와 상관없이, 없으면 이메일·이름·학급역할·좌석행·좌석열 순서로 읽는다.
 * kind: 'student' | 'teacher' — 학급역할이 비었을 때의 기본값
 */
export function rosterFromRows(rows, kind = 'student') {
  if (!rows.length) return { items: [], headerFound: false };
  const head = rows[0].map(norm);
  const map = {};
  for (const [key, names] of Object.entries(ALIASES)) {
    const i = head.findIndex((h) => names.map(norm).includes(h));
    if (i >= 0) map[key] = i;
  }
  const headerFound = map.email !== undefined;
  const pos = headerFound ? map : { email: 0, name: 1, class_role: 2, seat_row: 3, seat_col: 4 };
  const body = headerFound ? rows.slice(1) : rows;
  const items = [];
  body.forEach((r, i) => {
    const line = i + (headerFound ? 2 : 1);
    const get = (k) => (pos[k] === undefined ? '' : String(r[pos[k]] || '').trim());
    if (get('email').startsWith('#') || (r[0] || '').startsWith('#')) return;
    const it = { _line: line, email: get('email'), name: get('name'), class_role: get('class_role'), seat_row: get('seat_row'), seat_col: get('seat_col') };
    if (!it.class_role) it.class_role = kind === 'teacher' ? '협력교사' : '학생';
    const errs = [];
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(it.email)) errs.push('이메일 형식');
    if (!['담당교사', '협력교사', '전문교원', '학생'].includes(it.class_role)) errs.push('학급역할');
    if ((it.seat_row && !/^\d{1,2}$/.test(it.seat_row)) || (it.seat_col && !/^\d{1,2}$/.test(it.seat_col))) errs.push('좌석 번호');
    if (!!it.seat_row !== !!it.seat_col) errs.push('좌석 행·열 함께');
    it.error = errs.join(', ');
    items.push(it);
  });
  return { items, headerFound };
}
