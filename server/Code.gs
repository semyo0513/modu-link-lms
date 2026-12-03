/**
 * 모두의 이음(LINK) LMS — Apps Script 서버
 * 납품 1차: 시트 자동 생성 · 계정(가입/승인/임시 비밀번호) · 과목/학급/구성원 · 연결 점검 · 예시 데이터 · 백업
 *
 * 사용법
 *   1) 구글 시트 → 확장 프로그램 → Apps Script → 이 파일 전체를 Code.gs에 붙여넣기
 *   2) 함수 목록에서 setup 선택 → 실행 → 권한 승인
 *   3) 배포 → 새 배포 → 웹 앱 (실행: 나 / 액세스: 모든 사용자) → URL(/exec) 전달
 *
 * v2.1: 학생 자율 학습(스스로 연습 · 나의 진단 · 오답 다시 풀기) · 교사용 자율 학습 현황 · 지난 수업 기록 · 다회차 예시 데이터
 *
 * v2.2: 활동(교사: 만들기·열기/마감·제출 현황·서술 확인 / 학생: 풀이·재도전)
 *
 * 구역: [CORE] [SCHEMA] [TABLE] [AUTH] [ADMIN] [CLASS] [COCKPIT] [ITEMS] [SELF] [ACT] [INSIGHT] [HOME] [DIAG] [DEMO] [MENU]
 */

// ============================================================ [CORE]

var APP = {
  NAME: '모두의 이음',
  VERSION: '2.3.0',
  SCHEMA_VERSION: 3,
  TZ: 'Asia/Seoul'
};

var ROLES = ['SUPER', 'TEACHER', 'STUDENT'];
var STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'DISABLED'];
var CLASS_ROLES = ['담당교사', '협력교사', '전문교원', '학생'];
var TOKEN_HOURS = 8;
var ACCT_CACHE_SEC = 30;

var REQ_ = { t: {}, cfg: null };

function err_(code, message) {
  var e = new Error(message || code);
  e.code = code;
  e.userMessage = message || code;
  return e;
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function doGet(e) {
  return out_({ ok: true, data: { app: APP.NAME, version: APP.VERSION, ping: true, time: nowIso_() } });
}

function doPost(e) {
  var req;
  try {
    req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (x) {
    return out_({ ok: false, error: { code: 'BAD_REQUEST', message: '요청 형식이 올바르지 않습니다.' } });
  }
  return out_(dispatch(req));
}

/** 모든 요청의 단일 진입점. 사용자·역할은 토큰과 시트로만 정한다. */
function dispatch(req) {
  REQ_ = { t: {}, cfg: null };
  req = req || {};
  var requestId = typeof req.requestId === 'string' ? req.requestId.slice(0, 64) : '';
  var t0 = Date.now();
  try {
    if (typeof req.action !== 'string') throw err_('BAD_REQUEST', 'action이 없습니다.');
    var def = ACTIONS[req.action];
    if (!def) throw err_('UNKNOWN_ACTION', '알 수 없는 요청입니다: ' + String(req.action).slice(0, 40));
    ensureSchema_(false);
    var ctx = { action: req.action, payload: (req.payload && typeof req.payload === 'object') ? req.payload : {}, user: null };
    if (!def.public) {
      ctx.user = authenticate_(req.token, def.allowSetPw);
      if (def.roles && def.roles.indexOf(ctx.user.role) < 0) throw err_('FORBIDDEN', '권한이 없습니다.');
    }
    var data = def.lock ? withLock_(function () { return def.fn(ctx); }) : def.fn(ctx);
    return { ok: true, data: data === undefined ? null : data, requestId: requestId, ms: Date.now() - t0 };
  } catch (e) {
    if (e && e.code) return { ok: false, error: { code: e.code, message: e.userMessage || e.message }, requestId: requestId };
    try { console.error(e && e.stack ? e.stack : e); } catch (x) {}
    return { ok: false, error: { code: 'INTERNAL', message: '서버 오류: ' + String((e && e.message) || e).slice(0, 200) }, requestId: requestId };
  }
}

var ACTIONS = {};
/** opts: public, roles, lock, allowSetPw */
function def_(name, opts, fn) { opts.fn = fn; ACTIONS[name] = opts; }

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw err_('BUSY', '요청이 몰려 잠시 후 다시 시도해 주세요.');
  REQ_.locked = true;
  try {
    REQ_.t = {};   // 잠금 안에서 최신 시트를 다시 읽는다
    return fn();
  } finally {
    REQ_.locked = false;
    lock.releaseLock();
  }
}

function nowIso_() { return new Date().toISOString(); }
function todaySeoul_() { return Utilities.formatDate(new Date(), APP.TZ, 'yyyy-MM-dd'); }

function ss_() { return SpreadsheetApp.getActiveSpreadsheet(); }

function str_(v, max, name) {
  var s = v === undefined || v === null ? '' : String(v);
  s = s.replace(/\r\n?/g, '\n').trim();
  if (max && s.length > max) throw err_('INVALID', (name || '입력') + '은(는) ' + max + '자 이내여야 합니다.');
  return s;
}
function req_(v, max, name) {
  var s = str_(v, max, name);
  if (!s) throw err_('INVALID', (name || '입력') + '을(를) 입력해 주세요.');
  return s;
}
function oneOf_(v, list, name) {
  var s = str_(v, 40, name);
  if (list.indexOf(s) < 0) throw err_('INVALID', (name || '값') + '이(가) 올바르지 않습니다.');
  return s;
}
function intOr_(v, dflt, min, max) {
  if (v === '' || v === null || v === undefined) return dflt;
  var n = Number(v);
  if (!isFinite(n) || Math.floor(n) !== n) throw err_('INVALID', '숫자 형식이 올바르지 않습니다.');
  if ((min !== undefined && n < min) || (max !== undefined && n > max)) throw err_('INVALID', '숫자가 허용 범위를 벗어났습니다.');
  return n;
}
function email_(v) {
  var s = str_(v, 120, '이메일').toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw err_('INVALID', '이메일 형식이 올바르지 않습니다.');
  return s;
}

/** 암호학적 난수(Utilities.getUuid = v4 UUID)로 만든 문자열 */
function rand_(n, alphabet) {
  alphabet = alphabet || 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  var out = '';
  while (out.length < n) {
    var hex = Utilities.getUuid().replace(/-/g, '');
    for (var i = 0; i + 2 <= hex.length && out.length < n; i += 2) {
      var b = parseInt(hex.substr(i, 2), 16);
      if (b < 256 - (256 % alphabet.length)) out += alphabet.charAt(b % alphabet.length);
    }
  }
  return out;
}
function newId_(prefix) { return prefix + '-' + rand_(10, 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'); }

function parseJson_(s, dflt) {
  if (!s) return dflt;
  try { return JSON.parse(s); } catch (e) { return dflt; }
}

function audit_(email, action, target, result) {
  addRows_('AuditLog', [{ log_id: newId_('L'), ts: nowIso_(), email: email || '', action: action, target: target || '', result: result || 'ok' }]);
}

// ============================================================ [SCHEMA]

var SCHEMA = {
  Config: ['key', 'value', 'note'],
  Accounts: ['email', 'name', 'role', 'status', 'student_code', 'pw_salt', 'pw_hash', 'temp_pw', 'temp_expires',
    'created_at', 'approved_by', 'approved_at', 'last_login', 'fail_count', 'locked_until', 'token_ver', 'source'],
  Subjects: ['subject_id', 'name', 'stage_labels', 'tags_json', 'active', 'created_at'],
  Classes: ['class_id', 'year', 'grade', 'class_no', 'subject_id', 'title', 'seat_layout_json', 'phases_json', 'active', 'created_at'],
  Members: ['member_id', 'class_id', 'email', 'member_role', 'class_role', 'seat_row', 'seat_col', 'start_date', 'end_date', 'created_at'],
  Items: ['item_id', 'version', 'subject_id', 'unit', 'prereq', 'stage', 'difficulty', 'type', 'stem', 'image_file_id', 'alt_text',
    'choices_json', 'answer', 'require_reduced', 'hints_json', 'explanation', 'twin_json', 'source', 'status', 'author', 'created_at'],
  Activities: ['activity_id', 'class_id', 'title', 'kind', 'item_ids_json', 'open_at', 'close_at', 'retry_max', 'status', 'created_by', 'created_at'],
  Attempts: ['attempt_id', 'client_event_id', 'activity_id', 'class_id', 'student_code', 'item_id', 'item_version', 'variant_json',
    'attempt_no', 'response', 'is_correct', 'review_status', 'feedback', 'hint_level', 'error_tag', 'seconds', 'sim_summary_json', 'created_at'],
  Sessions: ['session_id', 'class_id', 'date', 'period', 'status', 'current_phase', 'phase_log_json', 'started_at', 'ended_at', 'updated_at', 'obs_from_row', 'started_by', 'phases_json'],
  Observations: ['obs_id', 'client_event_id', 'session_id', 'class_id', 'student_code', 'author_email', 'author_role', 'kind', 'signal',
    'tags', 'memo', 'phase', 'elapsed_sec', 'case_status', 'claimed_by', 'resolved_at', 'support_method', 'voided', 'created_at', 'updated_at'],
  Comments: ['comment_id', 'class_id', 'obs_id', 'session_id', 'kind', 'author_email', 'body', 'done', 'voided', 'created_at'],
  StageLog: ['log_id', 'student_code', 'subject_id', 'from_stage', 'to_stage', 'evidence_json', 'proposed_at', 'approved_by', 'approved_at', 'reason'],
  Notices: ['notice_id', 'class_id', 'title', 'body', 'created_by', 'created_at', 'active'],
  AuditLog: ['log_id', 'ts', 'email', 'action', 'target', 'result'],
  SelfTests: ['test_id', 'student_code', 'subject_id', 'class_id', 'kind', 'item_refs_json', 'status', 'started_at', 'finished_at', 'result_json']
};

var DROPDOWNS = {
  Accounts: { role: ROLES, status: STATUSES },
  Members: { member_role: ['TEACHER', 'STUDENT'], class_role: CLASS_ROLES }
};

var DEFAULT_PHASES = [
  { key: 'intro', label: '도입', min: 7 },
  { key: 'concept', label: '개념', min: 15 },
  { key: 'practice', label: '연습', min: 18 },
  { key: 'wrap', label: '정리', min: 5 }
];

var CONFIG_DEFAULTS = [
  ['phases_json', JSON.stringify(DEFAULT_PHASES), '기본 수업 구간(분). 학급별로 바꿀 수 있음'],
  ['monthly_rule_json', JSON.stringify({ N: 5, M: 4, K: 2 }), '월 확인: N문항 중 M개 이상, K회 연속'],
  ['retention_note', '정하기 전까지 실제 학생 정보 입력 금지', '보존 기간'],
  ['signup_per_hour', '20', '시간당 화면 가입 신청 한도'],
  ['pw_iterations', '1000', '비밀번호 해시 반복 횟수(연결 점검의 측정값을 보고 조정)'],
  ['login_max_fail', '5', '로그인 실패 허용 횟수'],
  ['login_lock_min', '10', '잠금 시간(분)'],
  ['temp_pw_hours', '72', '임시 비밀번호 유효 시간'],
  ['poll_teacher_sec', '5', '교사 화면 갱신 간격(초)'],
  ['poll_student_sec', '20', '학생 화면 갱신 간격(초)']
];

var DEFAULT_SUBJECTS = [
  ['수학', '초3~4|초5~6|중등', ['#부호혼동', '#통분지연', '#이항실수']],
  ['국어', '초3~4|초5~6|중등', ['#어휘모름', '#문장분해막힘', '#근거찾기막힘']],
  ['영어', '초3~4|초5~6|중등', ['#어휘모름', '#어순혼동', '#듣기막힘']],
  ['과학', '초3~4|초5~6|중등', ['#용어혼동', '#자료해석막힘', '#개념연결막힘']],
  ['사회', '초3~4|초5~6|중등', ['#용어혼동', '#자료해석막힘', '#개념연결막힘']]
];
var COMMON_TAGS = ['#선수개념', '#손들기망설임', '#교구필요'];

function schemaCacheKey_() { return 'schema_ok_' + APP.SCHEMA_VERSION; }

/** 없는 시트와 열만 추가한다. 다시 실행해도 데이터는 그대로 남는다. */
function ensureSchema_(force) {
  var cache = CacheService.getScriptCache();
  if (!force && cache.get(schemaCacheKey_())) return false;
  var ss = ss_();
  if (!force) {
    var allExist = Object.keys(SCHEMA).every(function (n) { return !!ss.getSheetByName(n); });
    if (allExist && Number(configGet_('schema_version') || 0) >= APP.SCHEMA_VERSION) {
      cache.put(schemaCacheKey_(), '1', 21600);
      return false;
    }
  }
  var lock = LockService.getScriptLock();
  var locked = REQ_.locked ? false : lock.tryLock(30000);
  try {
    Object.keys(SCHEMA).forEach(function (name) {
      var sh = ss.getSheetByName(name);
      if (!sh) sh = ss.insertSheet(name);
      var want = SCHEMA[name];
      var lc = sh.getLastColumn();
      var have = lc > 0 ? sh.getRange(1, 1, 1, lc).getValues()[0].map(function (h) { return String(h).trim(); }) : [];
      var missing = want.filter(function (h) { return have.indexOf(h) < 0; });
      if (missing.length) {
        sh.getRange(1, have.length + 1, 1, missing.length).setValues([missing]);
        have = have.concat(missing);
      }
      var head = sh.getRange(1, 1, 1, have.length);
      head.setFontWeight('bold').setBackground('#e8eef7');
      sh.setFrozenRows(1);
      var dd = DROPDOWNS[name] || {};
      Object.keys(dd).forEach(function (col) {
        var ci = have.indexOf(col);
        if (ci < 0) return;
        var rule = SpreadsheetApp.newDataValidation().requireValueInList(dd[col], true).setAllowInvalid(true).build();
        sh.getRange(2, ci + 1, Math.max(sh.getMaxRows() - 1, 1), 1).setDataValidation(rule);
      });
    });
    // 기본 '시트1' 정리(비어 있을 때만)
    ss.getSheets().forEach(function (sh) {
      var n = sh.getName();
      if (!SCHEMA[n] && (n === 'Sheet1' || n === '시트1') && sh.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(sh);
    });
    REQ_.t = {}; REQ_.cfg = null;
    var cfg = tbl_('Config');
    var keys = cfg.rows.map(function (r) { return r.key; });
    var add = CONFIG_DEFAULTS.filter(function (d) { return keys.indexOf(d[0]) < 0; })
      .map(function (d) { return { key: d[0], value: d[1], note: d[2] }; });
    if (add.length) addRows_('Config', add);
    var subj = tbl_('Subjects');
    if (subj.rows.length === 0) {
      addRows_('Subjects', DEFAULT_SUBJECTS.map(function (s) {
        return { subject_id: newId_('SUB'), name: s[0], stage_labels: s[1], tags_json: JSON.stringify(s[2].concat(COMMON_TAGS)), active: 'Y', created_at: nowIso_() };
      }));
    }
    configSet_('schema_version', String(APP.SCHEMA_VERSION), '자동 관리 — 수정하지 마세요');
    cache.put(schemaCacheKey_(), '1', 21600);
    return true;
  } finally {
    if (locked) lock.releaseLock();
  }
}

function configAll_() {
  if (REQ_.cfg) return REQ_.cfg;
  var m = {};
  var sh = ss_().getSheetByName('Config');
  if (sh) tbl_('Config').rows.forEach(function (r) { if (r.key) m[r.key] = r.value; });
  REQ_.cfg = m;
  return m;
}
function configGet_(key, dflt) {
  var v = configAll_()[key];
  return v === undefined || v === '' ? dflt : v;
}
function configNum_(key, dflt) {
  var n = Number(configGet_(key, dflt));
  return isFinite(n) ? n : dflt;
}
function configSet_(key, value, note) {
  var t = tbl_('Config');
  var row = findRow_(t, function (r) { return r.key === key; });
  if (row) updRow_('Config', row, { value: value });
  else addRows_('Config', [{ key: key, value: value, note: note || '' }]);
  REQ_.cfg = null;
}

// ============================================================ [TABLE]
// 열은 번호가 아니라 머리글 이름으로 다룬다. 문자열은 항상 ' 접두로 저장해
// 수식(=,+,-,@)·날짜(1/2)·숫자로 바뀌지 않게 한다. 읽을 때 '는 시트가 떼고 돌려준다.

function cell_(v) {
  if (v === null || v === undefined) return '';
  var s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (s.length > 50000) throw err_('TOO_LONG', '한 칸에 저장할 수 있는 길이(5만 자)를 넘었습니다.');
  return s === '' ? '' : "'" + s;
}

function norm_(v) {
  if (v === null || v === undefined) return '';
  if (Object.prototype.toString.call(v) === '[object Date]') {
    if (isNaN(v.getTime())) return '';
    var hms = Utilities.formatDate(v, APP.TZ, 'HH:mm:ss');
    return hms === '00:00:00' ? Utilities.formatDate(v, APP.TZ, 'yyyy-MM-dd') : v.toISOString();
  }
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  return String(v);
}

function sheet_(name) {
  var sh = ss_().getSheetByName(name);
  if (!sh) { CacheService.getScriptCache().remove(schemaCacheKey_()); ensureSchema_(true); sh = ss_().getSheetByName(name); }
  return sh;
}

// 작은 기준 표(과목·학급·구성원·설정)는 캐시에 60초 보관한다. 쓰기는 세대 값을 지워 즉시 무효화한다.
// 세대 값을 시트를 읽기 '전에' 정하므로, 읽는 도중 쓰기가 끼면 그 사본은 고아가 되어 쓰이지 않는다.
var TABLE_CACHE = { Subjects: 1, Classes: 1, Members: 1, Config: 1 };
function tcBump_(name) {
  if (!TABLE_CACHE[name]) return;
  try { CacheService.getScriptCache().remove('tg:' + name); } catch (e) {}
}

function tbl_(name) {
  if (REQ_.t[name]) return REQ_.t[name];
  var useCache = TABLE_CACHE[name] && !REQ_.locked;
  var cache = useCache ? CacheService.getScriptCache() : null;
  var gen = null;
  if (useCache) {
    try {
      gen = cache.get('tg:' + name);
      if (gen) {
        var hit = cache.get('tc:' + name + ':' + gen);
        if (hit) {
          var snap = JSON.parse(hit);
          var idx0 = {};
          snap.headers.forEach(function (h, i) { if (h && idx0[h] === undefined) idx0[h] = i; });
          var shc = ss_().getSheetByName(name);
          if (shc) return (REQ_.t[name] = { name: name, sheet: shc, headers: snap.headers, idx: idx0, rows: snap.rows });
        }
      } else {
        gen = rand_(8);
        cache.put('tg:' + name, gen, 21600);
      }
    } catch (e) { gen = null; }
  }
  var sh = sheet_(name);
  var lr = sh.getLastRow(), lc = sh.getLastColumn();
  var vals = (lr > 0 && lc > 0) ? sh.getRange(1, 1, lr, lc).getValues() : [[]];
  var headers = vals[0].map(function (h) { return String(h).trim(); });
  var idx = {};
  headers.forEach(function (h, i) { if (h && idx[h] === undefined) idx[h] = i; });
  var rows = [];
  for (var r = 1; r < vals.length; r++) {
    var o = { _r: r + 1 }, any = false;
    for (var h in idx) {
      var v = norm_(vals[r][idx[h]]);
      if (v !== '') any = true;
      o[h] = v;
    }
    if (any) rows.push(o);
  }
  var t = { name: name, sheet: sh, headers: headers, idx: idx, rows: rows };
  REQ_.t[name] = t;
  if (useCache && gen) {
    try { cache.put('tc:' + name + ':' + gen, JSON.stringify({ headers: headers, rows: rows }), 60); } catch (e) {}
  }
  return t;
}

function findRow_(t, pred) {
  for (var i = 0; i < t.rows.length; i++) if (pred(t.rows[i])) return t.rows[i];
  return null;
}

function addRows_(name, objs) {
  if (!objs.length) return;
  var t = tbl_(name);
  var arr = objs.map(function (o) { return t.headers.map(function (h) { return h ? cell_(o[h]) : ''; }); });
  var start = t.sheet.getLastRow() + 1;
  t.sheet.getRange(start, 1, arr.length, t.headers.length).setValues(arr);
  delete REQ_.t[name];
  tcBump_(name);
  if (name === 'Config') REQ_.cfg = null;
  return start;
}

function updRow_(name, row, patch) {
  var t = tbl_(name);
  Object.keys(patch).forEach(function (k) {
    if (t.idx[k] === undefined) throw err_('SCHEMA', name + ' 시트에 ' + k + ' 열이 없습니다.');
    t.sheet.getRange(row._r, t.idx[k] + 1).setValue(cell_(patch[k]));
    row[k] = patch[k] === null || patch[k] === undefined ? '' : String(patch[k]);
  });
  tcBump_(name);
  if (name === 'Config') REQ_.cfg = null;
}

/** pred가 true인 행만 남기고 다시 쓴다(예시 데이터 지우기용). */
function keepRows_(name, pred) {
  var t = tbl_(name);
  var keep = t.rows.filter(pred);
  var removed = t.rows.length - keep.length;
  if (!removed) return 0;
  var lr = t.sheet.getLastRow();
  if (lr > 1) t.sheet.getRange(2, 1, lr - 1, t.headers.length).clearContent();
  if (keep.length) {
    var arr = keep.map(function (o) { return t.headers.map(function (h) { return h ? cell_(o[h]) : ''; }); });
    t.sheet.getRange(2, 1, arr.length, t.headers.length).setValues(arr);
  }
  delete REQ_.t[name];
  tcBump_(name);
  return removed;
}

// ============================================================ [AUTH]

function tokenSecret_() {
  var cache = CacheService.getScriptCache();
  var s = cache.get('token_secret');
  if (s) return s;
  var props = PropertiesService.getScriptProperties();
  s = props.getProperty('TOKEN_SECRET');
  if (!s) {
    s = rand_(48);
    props.setProperty('TOKEN_SECRET', s);
  }
  cache.put('token_secret', s, 21600);
  return s;
}

function b64url_(s) { return Utilities.base64EncodeWebSafe(s, Utilities.Charset.UTF_8).replace(/=+$/, ''); }
function unb64url_(s) {
  while (s.length % 4) s += '=';
  return Utilities.newBlob(Utilities.base64DecodeWebSafe(s, Utilities.Charset.UTF_8)).getDataAsString('UTF-8');
}
function sign_(body) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(body, tokenSecret_())).replace(/=+$/, '');
}
function safeEq_(a, b) {
  a = String(a); b = String(b);
  if (a.length !== b.length) return false;
  var d = 0;
  for (var i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

function issueToken_(acct, scope) {
  var now = Date.now();
  var p = { e: acct.email, v: String(acct.token_ver || '0'), s: scope, iat: now, exp: now + (scope === 'setpw' ? 30 * 60000 : TOKEN_HOURS * 3600000) };
  var body = b64url_(JSON.stringify(p));
  return body + '.' + sign_(body);
}

function verifyToken_(token) {
  if (typeof token !== 'string' || token.length > 1000 || token.indexOf('.') < 0) return null;
  var parts = token.split('.');
  if (parts.length !== 2 || !safeEq_(sign_(parts[0]), parts[1])) return null;
  var p = parseJson_(unb64url_(parts[0]), null);
  if (!p || !p.e || !p.exp || p.exp < Date.now()) return null;
  return p;
}

/** 인증용 계정 정보(30초 캐시). 승인 취소·비활성은 최대 30초, 관리 화면에서 바꾸면 즉시 반영. */
function acctAuth_(email) {
  var cache = CacheService.getScriptCache();
  var key = 'acct:' + email;
  var c = cache.get(key);
  if (c) return JSON.parse(c);
  var row = findRow_(tbl_('Accounts'), function (r) { return r.email.toLowerCase() === email; });
  if (!row) return null;
  var a = { email: email, name: row.name, role: row.role, status: row.status, student_code: row.student_code, token_ver: row.token_ver || '0' };
  cache.put(key, JSON.stringify(a), ACCT_CACHE_SEC);
  return a;
}
function dropAcctCache_(email) { CacheService.getScriptCache().remove('acct:' + email); }

function authenticate_(token, allowSetPw) {
  var p = verifyToken_(token);
  if (!p) throw err_('AUTH', '다시 로그인해 주세요.');
  var a = acctAuth_(String(p.e).toLowerCase());
  if (!a || a.status !== 'APPROVED' || ROLES.indexOf(a.role) < 0) throw err_('AUTH', '사용할 수 없는 계정입니다. 관리자에게 문의하세요.');
  if (String(a.token_ver || '0') !== String(p.v)) throw err_('AUTH', '다시 로그인해 주세요.');
  if (p.s === 'setpw' && !allowSetPw) throw err_('MUST_CHANGE_PW', '새 비밀번호를 먼저 설정해 주세요.');
  return { email: a.email, name: a.name, role: a.role, student_code: a.student_code, scope: p.s };
}

function pwHash_(pw, salt, iter) {
  var b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + ':' + pw, Utilities.Charset.UTF_8);
  for (var i = 1; i < iter; i++) b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, b);
  return Utilities.base64Encode(b);
}
function makePw_(pw) {
  var iter = Math.max(100, Math.min(100000, configNum_('pw_iterations', 1000)));
  var salt = rand_(24);
  return { pw_salt: salt, pw_hash: iter + '$' + pwHash_(pw, salt, iter) };
}
function checkPw_(row, pw) {
  if (!row.pw_hash || !row.pw_salt) return false;
  var i = row.pw_hash.indexOf('$');
  if (i < 0) return false;
  var iter = Number(row.pw_hash.slice(0, i));
  if (!isFinite(iter) || iter < 1) return false;
  return safeEq_(pwHash_(pw, row.pw_salt, iter), row.pw_hash.slice(i + 1));
}
function validPw_(pw) {
  if (typeof pw !== 'string' || pw.length < 8) throw err_('INVALID', '비밀번호는 8자 이상이어야 합니다.');
  if (pw.length > 100) throw err_('INVALID', '비밀번호가 너무 깁니다.');
  return pw;
}

function newStudentCode_() {
  var used = {};
  tbl_('Accounts').rows.forEach(function (r) { if (r.student_code) used[r.student_code] = 1; });
  for (var i = 0; i < 50; i++) {
    var c = 'S' + rand_(5, 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789');
    if (!used[c]) return c;
  }
  throw err_('INTERNAL', '학생 코드를 만들지 못했습니다.');
}

function newTemp_() { return rand_(4, 'ABCDEFGHJKLMNPQRSTUVWXYZ') + '-' + rand_(4, '23456789'); }
function tempExpiry_() { return new Date(Date.now() + configNum_('temp_pw_hours', 72) * 3600000).toISOString(); }

def_('ping', { public: true }, function () {
  return { app: APP.NAME, version: APP.VERSION, time: nowIso_(), method: 'POST' };
});

def_('signup', { public: true, lock: true }, function (ctx) {
  var p = ctx.payload;
  var email = email_(p.email);
  var pw = validPw_(p.password);
  var name = req_(p.name, 30, '표시명');
  var role = oneOf_(p.role, ['TEACHER', 'STUDENT'], '신청 역할');
  var t = tbl_('Accounts');
  var hourAgo = new Date(Date.now() - 3600000).toISOString();
  var recent = t.rows.filter(function (r) { return r.source === 'signup' && r.created_at >= hourAgo; }).length;
  if (recent >= configNum_('signup_per_hour', 20)) throw err_('RATE_LIMIT', '가입 신청이 많습니다. 잠시 후 다시 시도해 주세요.');
  if (findRow_(t, function (r) { return r.email.toLowerCase() === email; })) throw err_('EXISTS', '이미 신청되었거나 등록된 이메일입니다.');
  var hp = makePw_(pw);
  addRows_('Accounts', [{ email: email, name: name, role: role, status: 'PENDING', pw_salt: hp.pw_salt, pw_hash: hp.pw_hash,
    created_at: nowIso_(), fail_count: '0', token_ver: '1', source: 'signup' }]);
  audit_(email, 'signup', role, 'pending');
  return { status: 'PENDING' };
});

def_('login', { public: true, lock: true }, function (ctx) {
  var p = ctx.payload;
  var email = str_(p.email, 120).toLowerCase();
  var pw = typeof p.password === 'string' ? p.password : '';
  var bad = err_('LOGIN_FAILED', '이메일 또는 비밀번호가 맞지 않습니다.');
  if (!email || !pw || pw.length > 100) throw bad;
  var row = findRow_(tbl_('Accounts'), function (r) { return r.email.toLowerCase() === email; });
  if (!row) throw bad;
  var now = Date.now();
  if (row.locked_until && new Date(row.locked_until).getTime() > now) {
    var mins = Math.ceil((new Date(row.locked_until).getTime() - now) / 60000);
    throw err_('LOCKED', '로그인 실패가 많아 ' + mins + '분 동안 잠겼습니다.');
  }
  var tempOk = false;
  if (row.temp_pw) {
    var expired = row.temp_expires && new Date(row.temp_expires).getTime() < now;
    if (!expired && safeEq_(row.temp_pw, pw)) tempOk = true;
  }
  var pwOk = !tempOk && checkPw_(row, pw);
  if (!tempOk && !pwOk) {
    var fails = Number(row.fail_count || 0) + 1;
    var patch = { fail_count: String(fails) };
    if (fails >= configNum_('login_max_fail', 5)) {
      patch.fail_count = '0';
      patch.locked_until = new Date(now + configNum_('login_lock_min', 10) * 60000).toISOString();
    }
    updRow_('Accounts', row, patch);
    throw bad;
  }
  var st = row.status;
  if (!st && tempOk) st = 'APPROVED';      // 시트에 직접 등록한 계정
  if (st === 'PENDING') throw err_('PENDING', '승인 대기 중입니다. 슈퍼관리자의 승인 후 로그인할 수 있습니다.');
  if (st !== 'APPROVED') throw err_('DISABLED', '사용할 수 없는 계정입니다. 관리자에게 문의하세요.');
  var role = row.role || '';
  if (ROLES.indexOf(role) < 0) throw err_('DISABLED', '계정 역할이 지정되지 않았습니다. 관리자에게 문의하세요.');
  var upd = { fail_count: '0', locked_until: '', last_login: nowIso_() };
  if (row.status !== st) upd.status = st;
  if (!row.token_ver) upd.token_ver = '1';
  if (role === 'STUDENT' && !row.student_code) upd.student_code = newStudentCode_();
  if (!row.created_at) upd.created_at = nowIso_();
  if (!row.source) upd.source = 'sheet';
  updRow_('Accounts', row, upd);
  dropAcctCache_(email);
  var acct = { email: email, token_ver: row.token_ver };
  if (tempOk) return { mustChange: true, token: issueToken_(acct, 'setpw'), user: publicUser_(row) };
  return { mustChange: false, token: issueToken_(acct, 'full'), user: publicUser_(row) };
});

function publicUser_(row) {
  return { email: row.email.toLowerCase(), name: row.name, role: row.role, student_code: row.role === 'STUDENT' ? row.student_code : '' };
}

def_('setPassword', { allowSetPw: true, lock: true }, function (ctx) {
  var p = ctx.payload;
  var pw = validPw_(p.newPassword);
  var row = findRow_(tbl_('Accounts'), function (r) { return r.email.toLowerCase() === ctx.user.email; });
  if (!row) throw err_('AUTH', '다시 로그인해 주세요.');
  if (ctx.user.scope !== 'setpw') {
    if (!checkPw_(row, typeof p.currentPassword === 'string' ? p.currentPassword : '')) throw err_('INVALID', '현재 비밀번호가 맞지 않습니다.');
  }
  if (row.temp_pw && safeEq_(row.temp_pw, pw)) throw err_('INVALID', '임시 비밀번호와 다른 비밀번호를 정해 주세요.');
  var hp = makePw_(pw);
  var ver = String(Number(row.token_ver || 0) + 1);
  updRow_('Accounts', row, { pw_salt: hp.pw_salt, pw_hash: hp.pw_hash, temp_pw: '', temp_expires: '', token_ver: ver });
  dropAcctCache_(ctx.user.email);
  audit_(ctx.user.email, 'setPassword', '', 'ok');
  return { token: issueToken_({ email: ctx.user.email, token_ver: ver }, 'full'), user: publicUser_(row) };
});

def_('me', { allowSetPw: true }, function (ctx) {
  var u = ctx.user;
  return { email: u.email, name: u.name, role: u.role, student_code: u.role === 'STUDENT' ? u.student_code : '', mustChange: u.scope === 'setpw' };
});

/** 시트 메뉴·관리 화면 공통: 임시 비밀번호 발급 */
function issueTemp_(email, byEmail) {
  var row = findRow_(tbl_('Accounts'), function (r) { return r.email.toLowerCase() === email; });
  if (!row) throw err_('NOT_FOUND', '계정을 찾을 수 없습니다.');
  var temp = newTemp_();
  var patch = { temp_pw: temp, temp_expires: tempExpiry_(), fail_count: '0', locked_until: '', token_ver: String(Number(row.token_ver || 0) + 1) };
  if (!row.status) patch.status = 'APPROVED';
  updRow_('Accounts', row, patch);
  dropAcctCache_(email);
  audit_(byEmail, 'resetTemp', email, 'ok');
  return { email: email, temp_pw: temp, expires: patch.temp_expires };
}

// ============================================================ [ADMIN]

var SUPER = ['SUPER'];

function acctRowOrThrow_(email) {
  var row = findRow_(tbl_('Accounts'), function (r) { return r.email.toLowerCase() === email; });
  if (!row) throw err_('NOT_FOUND', '계정을 찾을 수 없습니다.');
  return row;
}

function acctView_(r) {
  var now = Date.now();
  return {
    email: r.email.toLowerCase(), name: r.name, role: r.role, status: r.status || (r.temp_pw ? 'APPROVED' : ''),
    student_code: r.student_code, last_login: r.last_login, created_at: r.created_at, source: r.source,
    has_temp: !!r.temp_pw, locked: !!(r.locked_until && new Date(r.locked_until).getTime() > now)
  };
}

def_('pending.list', { roles: SUPER }, function () {
  return tbl_('Accounts').rows.filter(function (r) { return r.status === 'PENDING'; }).map(acctView_);
});

def_('approve', { roles: SUPER, lock: true }, function (ctx) {
  var p = ctx.payload;
  var email = email_(p.email);
  var role = oneOf_(p.role, ROLES, '역할');
  var row = acctRowOrThrow_(email);
  var patch = { status: 'APPROVED', role: role, approved_by: ctx.user.email, approved_at: nowIso_() };
  if (role === 'STUDENT' && !row.student_code) patch.student_code = newStudentCode_();
  updRow_('Accounts', row, patch);
  dropAcctCache_(email);
  if (p.class_id) {
    addMember_({ class_id: p.class_id, email: email, class_role: p.class_role || (role === 'STUDENT' ? '학생' : '협력교사'), seat_row: p.seat_row, seat_col: p.seat_col });
  }
  audit_(ctx.user.email, 'approve', email, role);
  return acctView_(row);
});

def_('reject', { roles: SUPER, lock: true }, function (ctx) {
  var email = email_(ctx.payload.email);
  var row = acctRowOrThrow_(email);
  updRow_('Accounts', row, { status: 'REJECTED', approved_by: ctx.user.email, approved_at: nowIso_() });
  dropAcctCache_(email);
  audit_(ctx.user.email, 'reject', email, 'ok');
  return acctView_(row);
});

def_('resetTemp', { roles: SUPER, lock: true }, function (ctx) {
  return issueTemp_(email_(ctx.payload.email), ctx.user.email);
});

def_('users', { roles: SUPER }, function () {
  return tbl_('Accounts').rows.map(acctView_);
});

def_('user.update', { roles: SUPER, lock: true }, function (ctx) {
  var p = ctx.payload;
  var email = email_(p.email);
  var row = acctRowOrThrow_(email);
  var patch = {};
  if (p.name !== undefined) patch.name = req_(p.name, 30, '표시명');
  if (p.role !== undefined) patch.role = oneOf_(p.role, ROLES, '역할');
  if (p.status !== undefined) patch.status = oneOf_(p.status, STATUSES, '상태');
  if (email === ctx.user.email && ((patch.role && patch.role !== 'SUPER') || (patch.status && patch.status !== 'APPROVED'))) {
    throw err_('INVALID', '본인 계정의 슈퍼관리자 권한이나 상태는 여기서 바꿀 수 없습니다.');
  }
  if (patch.role === 'STUDENT' && !row.student_code) patch.student_code = newStudentCode_();
  if (patch.status && patch.status !== 'APPROVED') patch.token_ver = String(Number(row.token_ver || 0) + 1);
  updRow_('Accounts', row, patch);
  dropAcctCache_(email);
  audit_(ctx.user.email, 'user.update', email, JSON.stringify(patch).replace(/"token_ver":"\d+",?/, ''));
  return acctView_(row);
});

def_('backup', { roles: SUPER }, function (ctx) {
  var ss = ss_();
  var name = ss.getName() + ' 백업 ' + Utilities.formatDate(new Date(), APP.TZ, 'yyyy-MM-dd HHmm');
  var copy = ss.copy(name);
  audit_(ctx.user.email, 'backup', copy.getId(), 'ok');
  return { name: name, id: copy.getId(), url: copy.getUrl() };
});

// ============================================================ [CLASS]

function subjectsMap_() {
  var m = {};
  tbl_('Subjects').rows.forEach(function (s) { m[s.subject_id] = s; });
  return m;
}

function subjectView_(s) {
  return { subject_id: s.subject_id, name: s.name, stage_labels: s.stage_labels, tags: parseJson_(s.tags_json, []), active: s.active !== 'N' };
}

function classView_(c, subjMap) {
  var s = subjMap[c.subject_id];
  return {
    class_id: c.class_id, year: c.year, grade: c.grade, class_no: c.class_no, subject_id: c.subject_id,
    subject_name: s ? s.name : '', title: c.title, layout: layoutOf_(c),
    phases: parseJson_(c.phases_json, null), active: c.active !== 'N'
  };
}

function isActiveMember_(m, today) {
  today = today || todaySeoul_();
  var s = String(m.start_date || '').slice(0, 10), e = String(m.end_date || '').slice(0, 10);
  return (!s || s <= today) && (!e || e >= today);
}

/** 담당 학급 검사: 슈퍼관리자 또는 현재 유효한 교사 구성원 */
function requireClassTeacher_(user, classId) {
  classId = req_(classId, 40, '학급');
  var cls = findRow_(tbl_('Classes'), function (c) { return c.class_id === classId; });
  if (!cls) throw err_('NOT_FOUND', '학급을 찾을 수 없습니다.');
  if (user.role === 'SUPER') return cls;
  if (user.role !== 'TEACHER') throw err_('FORBIDDEN', '권한이 없습니다.');
  var today = todaySeoul_();
  var ok = tbl_('Members').rows.some(function (m) {
    return m.class_id === classId && m.email.toLowerCase() === user.email && m.member_role === 'TEACHER' && isActiveMember_(m, today);
  });
  if (!ok) throw err_('FORBIDDEN', '담당 학급이 아닙니다.');
  return cls;
}

def_('subjects', { roles: ['SUPER', 'TEACHER'] }, function () {
  return tbl_('Subjects').rows.map(subjectView_);
});

def_('subject.save', { roles: SUPER, lock: true }, function (ctx) {
  var p = ctx.payload;
  var name = req_(p.name, 30, '과목 이름');
  var stages = str_(p.stage_labels, 200, '선수 단계').split('|').map(function (s) { return s.trim(); }).filter(String);
  if (!stages.length) throw err_('INVALID', '선수 단계를 1개 이상 입력해 주세요. 예) 초3~4|초5~6|중등');
  var tags = Array.isArray(p.tags) ? p.tags : str_(p.tags, 2000).split(/[\s,]+/);
  tags = tags.map(function (t) { t = String(t).trim(); return t && t.charAt(0) !== '#' ? '#' + t : t; })
    .filter(function (t, i, a) { return t && t.length <= 30 && a.indexOf(t) === i; }).slice(0, 60);
  var obj = { name: name, stage_labels: stages.join('|'), tags_json: JSON.stringify(tags), active: p.active === false ? 'N' : 'Y' };
  var t = tbl_('Subjects');
  if (p.subject_id) {
    var row = findRow_(t, function (s) { return s.subject_id === p.subject_id; });
    if (!row) throw err_('NOT_FOUND', '과목을 찾을 수 없습니다.');
    updRow_('Subjects', row, obj);
    return subjectView_(row);
  }
  if (findRow_(t, function (s) { return s.name === name; })) throw err_('EXISTS', '같은 이름의 과목이 있습니다.');
  obj.subject_id = newId_('SUB'); obj.created_at = nowIso_();
  addRows_('Subjects', [obj]);
  return subjectView_(obj);
});

def_('classes', { roles: SUPER }, function () {
  var sm = subjectsMap_(), today = todaySeoul_();
  var mem = tbl_('Members').rows.filter(function (m) { return isActiveMember_(m, today); });
  return tbl_('Classes').rows.map(function (c) {
    var v = classView_(c, sm);
    v.student_count = mem.filter(function (m) { return m.class_id === c.class_id && m.member_role === 'STUDENT'; }).length;
    v.teacher_count = mem.filter(function (m) { return m.class_id === c.class_id && m.member_role === 'TEACHER'; }).length;
    return v;
  });
});

def_('class.save', { roles: SUPER, lock: true }, function (ctx) {
  var p = ctx.payload;
  var subjectId = req_(p.subject_id, 40, '과목');
  if (!subjectsMap_()[subjectId]) throw err_('INVALID', '과목을 찾을 수 없습니다.');
  var obj = {
    year: String(intOr_(p.year, new Date().getFullYear(), 2000, 2100)),
    grade: str_(p.grade, 10, '학년'), class_no: str_(p.class_no, 10, '반'),
    subject_id: subjectId, title: req_(p.title, 60, '학급 이름'),
    seat_layout_json: '',
    active: p.active === false ? 'N' : 'Y'
  };
  var t = tbl_('Classes');
  var cols = intOr_(p.cols, 6, 1, 12), rows = intOr_(p.rows, 5, 1, 12);
  obj.seat_layout_json = JSON.stringify({ cols: cols, rows: rows, blocked: [] });
  if (p.class_id) {
    var row = findRow_(t, function (c) { return c.class_id === p.class_id; });
    if (!row) throw err_('NOT_FOUND', '학급을 찾을 수 없습니다.');
    var prev = layoutOf_(row);
    obj.seat_layout_json = JSON.stringify({ cols: cols, rows: rows, blocked: prev.blocked.filter(function (k) {
      var m = k.split(':'); return Number(m[0]) <= rows && Number(m[1]) <= cols; }) });
    updRow_('Classes', row, obj);
    return classView_(row, subjectsMap_());
  }
  obj.class_id = newId_('C'); obj.created_at = nowIso_();
  addRows_('Classes', [obj]);
  audit_(ctx.user.email, 'class.create', obj.class_id, 'ok');
  return classView_(obj, subjectsMap_());
});

function addMember_(m) {
  var classId = req_(m.class_id, 40, '학급');
  if (!findRow_(tbl_('Classes'), function (c) { return c.class_id === classId; })) throw err_('NOT_FOUND', '학급을 찾을 수 없습니다.');
  var email = email_(m.email);
  var classRole = oneOf_(m.class_role, CLASS_ROLES, '학급 역할');
  var memberRole = classRole === '학생' ? 'STUDENT' : 'TEACHER';
  var today = todaySeoul_();
  var dup = findRow_(tbl_('Members'), function (x) {
    return x.class_id === classId && x.email.toLowerCase() === email && isActiveMember_(x, today);
  });
  if (dup) return { member: dup, created: false };
  var obj = {
    member_id: newId_('M'), class_id: classId, email: email, member_role: memberRole, class_role: classRole,
    seat_row: m.seat_row ? String(intOr_(m.seat_row, '', 1, 12)) : '', seat_col: m.seat_col ? String(intOr_(m.seat_col, '', 1, 12)) : '',
    start_date: str_(m.start_date, 10) || today, end_date: str_(m.end_date, 10), created_at: nowIso_()
  };
  addRows_('Members', [obj]);
  return { member: obj, created: true };
}

def_('members.list', { roles: SUPER }, function (ctx) {
  var classId = req_(ctx.payload.class_id, 40, '학급');
  var accts = {};
  tbl_('Accounts').rows.forEach(function (a) { accts[a.email.toLowerCase()] = a; });
  var today = todaySeoul_();
  return tbl_('Members').rows.filter(function (m) { return m.class_id === classId; }).map(function (m) {
    var a = accts[m.email.toLowerCase()] || {};
    return {
      member_id: m.member_id, email: m.email.toLowerCase(), name: a.name || '', student_code: a.student_code || '',
      account_status: a.status || (a.temp_pw ? 'APPROVED' : (a.email ? '' : '계정 없음')),
      member_role: m.member_role, class_role: m.class_role, seat_row: m.seat_row, seat_col: m.seat_col,
      start_date: m.start_date, end_date: m.end_date, active: isActiveMember_(m, today)
    };
  });
});

def_('member.save', { roles: SUPER, lock: true }, function (ctx) {
  var p = ctx.payload;
  if (!p.member_id) {
    acctRowOrThrow_(email_(p.email));
    var r = addMember_(p);
    if (!r.created) throw err_('EXISTS', '이미 이 학급의 구성원입니다.');
    audit_(ctx.user.email, 'member.add', p.class_id + ':' + p.email, 'ok');
    return r.member;
  }
  var row = findRow_(tbl_('Members'), function (m) { return m.member_id === p.member_id; });
  if (!row) throw err_('NOT_FOUND', '구성원을 찾을 수 없습니다.');
  var patch = {};
  if (p.class_role !== undefined) {
    patch.class_role = oneOf_(p.class_role, CLASS_ROLES, '학급 역할');
    patch.member_role = patch.class_role === '학생' ? 'STUDENT' : 'TEACHER';
  }
  if (p.seat_row !== undefined) patch.seat_row = p.seat_row === '' ? '' : String(intOr_(p.seat_row, '', 1, 12));
  if (p.seat_col !== undefined) patch.seat_col = p.seat_col === '' ? '' : String(intOr_(p.seat_col, '', 1, 12));
  if (p.start_date !== undefined) patch.start_date = dateOrBlank_(p.start_date);
  if (p.end_date !== undefined) patch.end_date = dateOrBlank_(p.end_date);
  updRow_('Members', row, patch);
  audit_(ctx.user.email, 'member.update', row.member_id, 'ok');
  return row;
});

function dateOrBlank_(v) {
  var s = str_(v, 10);
  if (s && !/^\d{4}-\d{2}-\d{2}$/.test(s)) throw err_('INVALID', '날짜는 2026-03-02 형식으로 입력해 주세요.');
  return s;
}

/**
 * 명렬 일괄 등록(CSV 올리기·붙여넣기 공통).
 * payload.rows: [{email, name, class_role, seat_row, seat_col}] (화면이 CSV를 읽어 보냄) 또는 payload.text(한 줄에 한 명)
 * class_id가 있으면 그 학급 구성원으로, 없으면 계정만 만든다.
 * 계정이 없으면 승인된 계정을 만들고 임시 비밀번호를 돌려준다. 이미 구성원이면 좌석·학급역할만 고친다.
 */
function importRowsFromText_(text) {
  return text.split('\n').map(function (l) { return l.trim(); }).filter(String).map(function (line, i) {
    var c = line.split(/\t|,/).map(function (x) { return x.trim(); });
    return { email: c[0], name: c[1], class_role: c[2], seat_row: c[3], seat_col: c[4], _line: i + 1 };
  }).filter(function (r, i) { return !(i === 0 && /이메일|email/i.test(r.email)); });
}

def_('members.import', { roles: SUPER, lock: true }, function (ctx) {
  var p = ctx.payload;
  var classId = str_(p.class_id, 40, '학급');
  if (classId && !findRow_(tbl_('Classes'), function (c) { return c.class_id === classId; })) throw err_('NOT_FOUND', '학급을 찾을 수 없습니다.');
  var input;
  if (Array.isArray(p.rows)) input = p.rows.map(function (r, i) { r = r || {}; return { email: r.email, name: r.name, class_role: r.class_role, seat_row: r.seat_row, seat_col: r.seat_col, _line: r._line || i + 1 }; });
  else input = importRowsFromText_(str_(p.text, 40000, '명렬'));
  if (!input.length) throw err_('INVALID', '등록할 줄이 없습니다.');
  if (input.length > 300) throw err_('INVALID', '한 번에 300명까지 등록할 수 있습니다.');
  var defaultRole = p.default_role === '교사' ? '협력교사' : '학생';
  var results = [], newAccts = [], seen = {}, accts = {}, usedCodes = {}, memberRows = [], updated = 0;
  tbl_('Accounts').rows.forEach(function (a) { accts[a.email.toLowerCase()] = a; if (a.student_code) usedCodes[a.student_code] = 1; });
  var today = todaySeoul_();
  var activeMem = {};
  if (classId) tbl_('Members').rows.forEach(function (m) { if (m.class_id === classId && isActiveMember_(m, today)) activeMem[m.email.toLowerCase()] = m; });
  var seatTaken = {};
  Object.keys(activeMem).forEach(function (e) { var m = activeMem[e]; if (m.member_role === 'STUDENT' && m.seat_row && m.seat_col) seatTaken[m.seat_row + ':' + m.seat_col] = e; });
  input.forEach(function (r) {
    var line = r._line;
    try {
      var email = email_(r.email);
      if (seen[email]) throw err_('INVALID', '파일 안에 같은 이메일이 두 번 있습니다');
      seen[email] = 1;
      var name = str_(r.name, 30, '이름');
      var classRole = str_(r.class_role, 10) ? oneOf_(str_(r.class_role, 10), CLASS_ROLES, '학급역할') : defaultRole;
      var role = classRole === '학생' ? 'STUDENT' : 'TEACHER';
      var seatRow = str_(r.seat_row, 3) ? String(intOr_(str_(r.seat_row, 3), '', 1, 12)) : '';
      var seatCol = str_(r.seat_col, 3) ? String(intOr_(str_(r.seat_col, 3), '', 1, 12)) : '';
      if ((seatRow && !seatCol) || (!seatRow && seatCol)) throw err_('INVALID', '좌석은 행과 열을 함께 적어 주세요');
      if (role !== 'STUDENT') { seatRow = ''; seatCol = ''; }
      var temp = '', note;
      var a = accts[email];
      if (!a) {
        if (!name) throw err_('INVALID', '새 계정은 이름이 필요합니다');
        temp = newTemp_();
        var code = '';
        if (role === 'STUDENT') {
          do { code = 'S' + rand_(5, 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'); } while (usedCodes[code]);
          usedCodes[code] = 1;
        }
        a = { email: email, name: name, role: role, status: 'APPROVED', student_code: code, temp_pw: temp, temp_expires: tempExpiry_(),
          created_at: nowIso_(), approved_by: ctx.user.email, approved_at: nowIso_(), fail_count: '0', token_ver: '1', source: 'import' };
        newAccts.push(a);
        accts[email] = a;
        note = '새 계정';
      } else {
        if (a.role && a.role !== 'SUPER' && a.role !== role) throw err_('INVALID', '기존 계정 역할(' + (a.role === 'STUDENT' ? '학생' : '교사') + ')과 학급역할이 맞지 않습니다');
        note = '기존 계정';
      }
      if (classId) {
        var seatKey = seatRow ? seatRow + ':' + seatCol : '';
        if (seatKey && seatTaken[seatKey] && seatTaken[seatKey] !== email) throw err_('INVALID', seatRow + '행 ' + seatCol + '열은 이미 다른 학생 자리입니다');
        var m = activeMem[email];
        if (m) {
          var patch = {};
          if (r.class_role && m.class_role !== classRole) { patch.class_role = classRole; patch.member_role = role; }
          if (seatKey && (m.seat_row !== seatRow || m.seat_col !== seatCol)) {
            if (m.seat_row) delete seatTaken[m.seat_row + ':' + m.seat_col];
            patch.seat_row = seatRow; patch.seat_col = seatCol;
          }
          if (Object.keys(patch).length) { updRow_('Members', m, patch); updated++; note = '정보 수정'; } else note = '변경 없음';
        } else {
          memberRows.push({ member_id: newId_('M'), class_id: classId, email: email, member_role: role, class_role: classRole,
            seat_row: seatRow, seat_col: seatCol, start_date: today, end_date: '', created_at: nowIso_() });
          activeMem[email] = { email: email };
          if (!temp) note = '기존 계정 · 학급 추가';
        }
        if (seatKey) seatTaken[seatKey] = email;
      }
      results.push({ line: line, email: email, name: a.name, class_role: classRole, ok: true, note: note, temp_pw: temp });
    } catch (e) {
      results.push({ line: line, email: str_(r.email, 120), ok: false, note: e.userMessage || String(e.message) });
    }
  });
  addRows_('Accounts', newAccts);
  addRows_('Members', memberRows);
  audit_(ctx.user.email, 'members.import', classId || '(계정만)', 'added=' + memberRows.length + ',updated=' + updated + ',accounts=' + newAccts.length);
  return { added: memberRows.length, updated: updated, accounts: newAccts.length, failed: results.filter(function (x) { return !x.ok; }).length, results: results };
});

/** 열 하나를 한 번에 다시 쓴다(좌석 저장처럼 여러 행을 바꿀 때). updates: {시트행번호: 값} */
function setCol_(name, col, updates) {
  var t = tbl_(name);
  var ci = t.idx[col];
  if (ci === undefined) throw err_('SCHEMA', name + ' 시트에 ' + col + ' 열이 없습니다.');
  var lr = t.sheet.getLastRow();
  if (lr < 2) return;
  var rng = t.sheet.getRange(2, ci + 1, lr - 1, 1);
  var vals = rng.getValues().map(function (r, i) {
    var rowNo = i + 2;
    return [Object.prototype.hasOwnProperty.call(updates, rowNo) ? cell_(updates[rowNo]) : cell_(norm_(r[0]))];
  });
  rng.setValues(vals);
  delete REQ_.t[name];
  tcBump_(name);
}

function layoutOf_(cls) {
  var l = parseJson_(cls.seat_layout_json, null) || {};
  var cols = Number(l.cols) || 6, rows = Number(l.rows) || 5;
  var blocked = Array.isArray(l.blocked) ? l.blocked.filter(function (k) {
    var m = /^(\d+):(\d+)$/.exec(k); return m && Number(m[1]) <= rows && Number(m[2]) <= cols;
  }) : [];
  return { cols: cols, rows: rows, blocked: blocked };
}

/**
 * 좌석 배치 저장(담당 교사·슈퍼관리자). 학생은 학생 코드로만 주고받는다.
 * payload: { class_id, cols, rows, blocked:["행:열"], seats:[{code,row,col}] } — seats에 없는 학생은 좌석 미지정이 된다.
 */
def_('seats.save', { roles: ['SUPER', 'TEACHER'], lock: true }, function (ctx) {
  var p = ctx.payload;
  var cls = requireClassTeacher_(ctx.user, p.class_id);
  var cols = intOr_(p.cols, 6, 1, 12), rows = intOr_(p.rows, 5, 1, 12);
  var blocked = {};
  (Array.isArray(p.blocked) ? p.blocked : []).slice(0, 144).forEach(function (k) {
    var m = /^(\d{1,2}):(\d{1,2})$/.exec(String(k));
    if (!m) throw err_('INVALID', '통로 칸 형식이 올바르지 않습니다.');
    var r = Number(m[1]), c = Number(m[2]);
    if (r < 1 || r > rows || c < 1 || c > cols) throw err_('INVALID', '통로 칸이 배치 범위를 벗어났습니다.');
    blocked[r + ':' + c] = 1;
  });
  var codeToEmail = {};
  tbl_('Accounts').rows.forEach(function (a) { if (a.student_code) codeToEmail[a.student_code] = a.email.toLowerCase(); });
  var today = todaySeoul_();
  var students = {};
  tbl_('Members').rows.forEach(function (m) {
    if (m.class_id === cls.class_id && m.member_role === 'STUDENT' && isActiveMember_(m, today)) students[m.email.toLowerCase()] = m;
  });
  var seats = Array.isArray(p.seats) ? p.seats : [];
  if (seats.length > 200) throw err_('INVALID', '학생 수가 너무 많습니다.');
  var used = {}, place = {};
  seats.forEach(function (s) {
    s = s || {};
    var email = codeToEmail[String(s.code || '')];
    var m = email && students[email];
    if (!m) throw err_('INVALID', '이 학급 학생이 아닌 코드가 있습니다: ' + String(s.code || '').slice(0, 10));
    if (place[email]) throw err_('INVALID', '같은 학생이 두 자리에 있습니다: ' + s.code);
    var r = intOr_(s.row, 0, 0, rows), c = intOr_(s.col, 0, 0, cols);
    if (!r || !c) return;
    var key = r + ':' + c;
    if (blocked[key]) throw err_('INVALID', r + '행 ' + c + '열은 통로로 지정된 칸입니다.');
    if (used[key]) throw err_('INVALID', r + '행 ' + c + '열에 두 학생이 있습니다.');
    used[key] = 1;
    place[email] = { r: r, c: c };
  });
  var rowUpd = {}, colUpd = {}, placed = 0;
  Object.keys(students).forEach(function (email) {
    var m = students[email], pl = place[email];
    rowUpd[m._r] = pl ? String(pl.r) : '';
    colUpd[m._r] = pl ? String(pl.c) : '';
    if (pl) placed++;
  });
  if (Object.keys(rowUpd).length) {
    setCol_('Members', 'seat_row', rowUpd);
    setCol_('Members', 'seat_col', colUpd);
  }
  var clsRow = findRow_(tbl_('Classes'), function (c) { return c.class_id === cls.class_id; });
  updRow_('Classes', clsRow, { seat_layout_json: JSON.stringify({ cols: cols, rows: rows, blocked: Object.keys(blocked) }) });
  audit_(ctx.user.email, 'seats.save', cls.class_id, 'placed=' + placed + '/' + Object.keys(students).length);
  return { placed: placed, total: Object.keys(students).length, layout: { cols: cols, rows: rows, blocked: Object.keys(blocked) } };
});

/** 교사: 담당 학급 명단. 이름은 reveal 요청 때만 보낸다. */
def_('roster.get', { roles: ['SUPER', 'TEACHER'] }, function (ctx) {
  var cls = requireClassTeacher_(ctx.user, ctx.payload.class_id);
  var reveal = ctx.payload.reveal === true;
  var accts = {};
  tbl_('Accounts').rows.forEach(function (a) { accts[a.email.toLowerCase()] = a; });
  var today = todaySeoul_();
  var mem = tbl_('Members').rows.filter(function (m) { return m.class_id === cls.class_id && isActiveMember_(m, today); });
  var students = mem.filter(function (m) { return m.member_role === 'STUDENT'; }).map(function (m) {
    var a = accts[m.email.toLowerCase()] || {};
    var o = { code: a.student_code || '', seat_row: Number(m.seat_row) || 0, seat_col: Number(m.seat_col) || 0 };
    if (reveal) o.name = a.name || '';
    return o;
  }).filter(function (s) { return s.code; });
  students.sort(function (a, b) { return (a.seat_row - b.seat_row) || (a.seat_col - b.seat_col) || (a.code < b.code ? -1 : 1); });
  var teachers = mem.filter(function (m) { return m.member_role === 'TEACHER'; }).map(function (m) {
    var a = accts[m.email.toLowerCase()] || {};
    return { name: a.name || '', class_role: m.class_role, me: m.email.toLowerCase() === ctx.user.email };
  });
  if (reveal) audit_(ctx.user.email, 'roster.reveal', cls.class_id, 'ok');
  return { class: classView_(cls, subjectsMap_()), students: students, teachers: teachers, revealed: reveal };
});

// ============================================================ [COCKPIT]
// 세션 상태(세션 행 + 이 세션의 관찰 목록 + rev)는 캐시에 두고, 기준은 언제나 시트다.
// 갱신 요청(radar.poll)은 rev가 같으면 시트를 읽지 않고 바로 돌려준다.

var SIGNALS = ['G', 'Y', 'R'];

function obsGen_() {
  var c = CacheService.getScriptCache();
  var g = c.get('obsgen');
  if (!g) { g = rand_(6); c.put('obsgen', g, 21600); }
  return g;
}
function sessKey_(sid) { return 'ss:' + obsGen_() + ':' + sid; }

function phasesFor_(cls) {
  var ph = parseJson_(cls && cls.phases_json, null) || parseJson_(configGet_('phases_json', ''), null) || DEFAULT_PHASES;
  return Array.isArray(ph) && ph.length ? ph : DEFAULT_PHASES;
}

/** 담당 학급 권한(2분 캐시) — 갱신 요청마다 구성원 표를 읽지 않기 위해 */
function classPerm_(user, classId) {
  if (user.role === 'SUPER') return;
  var c = CacheService.getScriptCache(), k = 'pm:' + user.email + ':' + classId;
  if (c.get(k)) return;
  requireClassTeacher_(user, classId);
  c.put(k, '1', 120);
}

function obsCompact_(r) {
  return {
    id: r.obs_id, ce: r.client_event_id, code: r.student_code, sig: r.signal, tags: r.tags ? String(r.tags).split(' ').filter(String) : [],
    memo: r.memo, ph: r.phase, el: Number(r.elapsed_sec) || 0, cs: r.case_status, cb: r.claimed_by, ra: r.resolved_at,
    sm: r.support_method, au: String(r.author_email || '').toLowerCase(), ar: r.author_role, v: r.voided === 'TRUE' || r.voided === 'true',
    at: r.created_at, up: r.updated_at, r: r._r
  };
}

function sessView_(row) {
  return {
    session_id: row.session_id, class_id: row.class_id, date: row.date, period: row.period, status: row.status,
    current_phase: row.current_phase, phase_log: parseJson_(row.phase_log_json, []), phases: parseJson_(row.phases_json, null) || DEFAULT_PHASES,
    started_at: row.started_at, ended_at: row.ended_at, obs_from_row: Number(row.obs_from_row) || 2, _r: row._r
  };
}

/** 세션 상태 읽기: 캐시 → 없으면 시트에서 다시 만든다 */
function sessLoad_(sid) {
  sid = req_(sid, 40, '세션');
  var c = CacheService.getScriptCache(), key = sessKey_(sid);
  var hit = c.get(key);
  if (hit) return JSON.parse(hit);
  var row = findRow_(tbl_('Sessions'), function (r) { return r.session_id === sid; });
  if (!row) throw err_('NOT_FOUND', '수업 세션을 찾을 수 없습니다.');
  var sess = sessView_(row);
  // 이 세션의 관찰: 세션 시작 때의 시트 위치부터만 읽는다(기록이 쌓여도 느려지지 않게)
  var t = tbl_('Observations');
  var sh = t.sheet, lr = sh.getLastRow(), from = Math.max(2, sess.obs_from_row);
  var obs = [];
  if (lr >= from) {
    var vals = sh.getRange(from, 1, lr - from + 1, t.headers.length).getValues();
    vals.forEach(function (v, i) {
      if (norm_(v[t.idx.session_id]) !== sid) return;
      var o = { _r: from + i };
      t.headers.forEach(function (h, j) { if (h) o[h] = norm_(v[j]); });
      obs.push(obsCompact_(o));
    });
  }
  var codes = rosterCodes_(sess.class_id);
  var st = { sess: sess, obs: obs, codes: codes, rev: Date.now() };
  sessPut_(st);
  return st;
}
function sessPut_(st) {
  var c = CacheService.getScriptCache(), key = sessKey_(st.sess.session_id);
  try { c.put(key, JSON.stringify(st), 21600); } catch (e) { c.remove(key); }
}
function sessBump_(st) { st.rev = Math.max(Date.now(), (Number(st.rev) || 0) + 1); sessPut_(st); }

function rosterCodes_(classId) {
  var today = todaySeoul_(), byEmail = {};
  tbl_('Accounts').rows.forEach(function (a) { if (a.student_code) byEmail[a.email.toLowerCase()] = a.student_code; });
  var out = [];
  tbl_('Members').rows.forEach(function (m) {
    if (m.class_id === classId && m.member_role === 'STUDENT' && isActiveMember_(m, today) && byEmail[m.email.toLowerCase()]) out.push(byEmail[m.email.toLowerCase()]);
  });
  return out;
}

function myClassRole_(user, classId) {
  var c = CacheService.getScriptCache(), k = 'cr:' + user.email + ':' + classId;
  var hit = c.get(k);
  if (hit) return hit;
  var role = myClassRole0_(user, classId);
  c.put(k, role, 300);
  return role;
}
function myClassRole0_(user, classId) {
  if (user.role === 'SUPER') {
    var m0 = findRow_(tbl_('Members'), function (m) { return m.class_id === classId && m.email.toLowerCase() === user.email && isActiveMember_(m); });
    return m0 ? m0.class_role : '관리자';
  }
  var m = findRow_(tbl_('Members'), function (x) { return x.class_id === classId && x.email.toLowerCase() === user.email && isActiveMember_(x); });
  return m ? m.class_role : '교사';
}

/** 사용자별 응답: 이메일은 빼고 '내 기록' 표시만 */
function obsOut_(obs, user, roleByEmail) {
  return obs.map(function (o) {
    return { id: o.id, ce: o.ce, code: o.code, sig: o.sig, tags: o.tags, memo: o.memo, ph: o.ph, el: o.el, cs: o.cs,
      cbMe: !!o.cb && o.cb === user.email, cbRole: o.cb ? (roleByEmail[o.cb] || '교사') : '', ra: o.ra, sm: o.sm,
      mine: o.au === user.email, ar: o.ar, v: o.v, at: o.at, up: o.up };
  });
}
function roleMap_(classId) {
  var m = {};
  tbl_('Members').rows.forEach(function (x) { if (x.class_id === classId && x.member_role === 'TEACHER') m[x.email.toLowerCase()] = x.class_role; });
  return m;
}

function sessOut_(st) {
  var s = st.sess;
  return { session_id: s.session_id, class_id: s.class_id, date: s.date, status: s.status, current_phase: s.current_phase,
    phase_log: s.phase_log, phases: s.phases, started_at: s.started_at, ended_at: s.ended_at };
}

/** 콕핏 전체 상태(처음 열 때) */
function cockpitState_(user, st, reveal) {
  var cls = findRow_(tbl_('Classes'), function (c) { return c.class_id === st.sess.class_id; });
  var accts = {};
  tbl_('Accounts').rows.forEach(function (a) { accts[a.email.toLowerCase()] = a; });
  var today = todaySeoul_();
  var students = [];
  tbl_('Members').rows.forEach(function (m) {
    if (m.class_id !== st.sess.class_id || m.member_role !== 'STUDENT' || !isActiveMember_(m, today)) return;
    var a = accts[m.email.toLowerCase()] || {};
    if (!a.student_code) return;
    var o = { code: a.student_code, seat_row: Number(m.seat_row) || 0, seat_col: Number(m.seat_col) || 0 };
    if (reveal) o.name = a.name || '';
    students.push(o);
  });
  students.sort(function (a, b) { return (a.seat_row - b.seat_row) || (a.seat_col - b.seat_col) || (a.code < b.code ? -1 : 1); });
  var subj = cls ? findRow_(tbl_('Subjects'), function (x) { return x.subject_id === cls.subject_id; }) : null;
  var rm = roleMap_(st.sess.class_id);
  if (reveal) audit_(user.email, 'cockpit.reveal', st.sess.session_id, 'ok');
  return {
    session: sessOut_(st), rev: st.rev, server_time: nowIso_(),
    class: cls ? classView_(cls, subjectsMap_()) : null,
    students: students, revealed: !!reveal,
    tags: subj ? parseJson_(subj.tags_json, []) : COMMON_TAGS,
    my_role: myClassRole_(user, st.sess.class_id),
    obs: obsOut_(st.obs, user, rm)
  };
}

def_('session.start', { roles: ['SUPER', 'TEACHER'], lock: true }, function (ctx) {
  var p = ctx.payload;
  var cls = requireClassTeacher_(ctx.user, p.class_id);
  var today = todaySeoul_();
  var t = tbl_('Sessions');
  var live = t.rows.filter(function (r) { return r.class_id === cls.class_id && r.status === 'LIVE'; });
  var cur = null;
  live.forEach(function (r) {
    if (String(r.date).slice(0, 10) === today && !cur) cur = r;
    else updRow_('Sessions', r, { status: 'ENDED', ended_at: r.ended_at || nowIso_(), updated_at: nowIso_() });   // 지난 날 미종료 세션 정리
  });
  var joined = !!cur;
  if (!cur) {
    var phases = phasesFor_(cls);
    var now = nowIso_();
    var obj = { session_id: newId_('SE'), class_id: cls.class_id, date: today, period: str_(p.period, 10), status: 'LIVE',
      current_phase: phases[0].key, phase_log_json: JSON.stringify([{ p: phases[0].key, at: now }]), started_at: now, ended_at: '', updated_at: now,
      obs_from_row: String(tbl_('Observations').sheet.getLastRow() + 1), started_by: ctx.user.email, phases_json: JSON.stringify(phases) };
    addRows_('Sessions', [obj]);
    audit_(ctx.user.email, 'session.start', obj.session_id, cls.class_id);
    cur = obj;
  }
  var st = sessLoad_(cur.session_id);
  var out = cockpitState_(ctx.user, st, p.reveal === true);
  out.joined = joined;
  return out;
});

def_('session.state', { roles: ['SUPER', 'TEACHER'] }, function (ctx) {
  var st = sessLoad_(ctx.payload.session_id);
  classPerm_(ctx.user, st.sess.class_id);
  return cockpitState_(ctx.user, st, ctx.payload.reveal === true);
});

/** 학급의 진행 중 세션(콕핏 목록·학급 화면용) */
def_('session.live', { roles: ['SUPER', 'TEACHER'] }, function (ctx) {
  var today = todaySeoul_();
  var mine = {};
  myClasses_(ctx.user).forEach(function (c) { mine[c.class_id] = c; });
  return tbl_('Sessions').rows.filter(function (r) { return r.status === 'LIVE' && String(r.date).slice(0, 10) === today && mine[r.class_id]; })
    .map(function (r) { return { session_id: r.session_id, class_id: r.class_id, started_at: r.started_at, current_phase: r.current_phase }; });
});

def_('radar.poll', { roles: ['SUPER', 'TEACHER'] }, function (ctx) {
  var st = sessLoad_(ctx.payload.session_id);
  classPerm_(ctx.user, st.sess.class_id);
  if (String(ctx.payload.rev || '') === String(st.rev)) return { rev: st.rev, unchanged: true, server_time: nowIso_() };
  return { rev: st.rev, session: sessOut_(st), obs: obsOut_(st.obs, ctx.user, roleMap_(st.sess.class_id)), server_time: nowIso_() };
});

/** 관찰 행 칸 쓰기: 위치가 바뀌었으면(예시 데이터 정리 등) 다시 찾는다 */
function obsWrite_(o, patch) {
  var t = tbl_('Observations');
  var r = o.r;
  if (!r || norm_(t.sheet.getRange(r, t.idx.obs_id + 1).getValue()) !== o.id) {
    var row = findRow_(t, function (x) { return x.obs_id === o.id; });
    if (!row) throw err_('NOT_FOUND', '관찰 기록을 찾을 수 없습니다.');
    r = o.r = row._r;
  }
  Object.keys(patch).forEach(function (k) { t.sheet.getRange(r, t.idx[k] + 1).setValue(cell_(patch[k])); });
}

function findObs_(st, p) {
  var o = null;
  if (p.obs_id) o = st.obs.filter(function (x) { return x.id === p.obs_id; })[0];
  else if (p.client_event_id) o = st.obs.filter(function (x) { return x.ce === p.client_event_id; })[0];
  if (!o) throw err_('NOT_FOUND', '관찰 기록을 찾을 수 없습니다.');
  return o;
}

function cleanTags_(tags) {
  if (!Array.isArray(tags)) tags = str_(tags, 300).split(/[\s,]+/);
  return tags.map(function (t) { t = String(t).trim(); return t && t.charAt(0) !== '#' ? '#' + t : t; })
    .filter(function (t, i, a) { return t && t.length <= 30 && a.indexOf(t) === i; }).slice(0, 8);
}

/** 신호 기록(새로 만들기 또는 같은 client_event_id면 신호·태그·메모 수정). 재전송해도 한 건만 남는다. */
def_('obs.upsert', { roles: ['SUPER', 'TEACHER'], lock: true }, function (ctx) {
  var p = ctx.payload;
  var st = sessLoad_(p.session_id);
  classPerm_(ctx.user, st.sess.class_id);
  var ce = req_(p.client_event_id, 64, '이벤트 ID');
  var sig = oneOf_(p.signal, SIGNALS, '신호');
  var tags = cleanTags_(p.tags || []);
  var memo = str_(p.memo, 200, '메모');
  var now = nowIso_();
  var ex = st.obs.filter(function (x) { return x.ce === ce; })[0];
  if (ex) {
    if (ex.au !== ctx.user.email) throw err_('FORBIDDEN', '다른 교사의 기록은 고칠 수 없습니다.');
    var patch = { signal: sig, tags: tags.join(' '), memo: memo, updated_at: now };
    if (sig === 'R' && !ex.cs) patch.case_status = 'OPEN';
    if (sig !== 'R' && ex.cs === 'OPEN') patch.case_status = '';
    obsWrite_(ex, patch);
    ex.sig = sig; ex.tags = tags; ex.memo = memo; ex.up = now;
    if (patch.case_status !== undefined) ex.cs = patch.case_status;
    sessBump_(st);
    return { obs: obsOut_([ex], ctx.user, {})[0], rev: st.rev };
  }
  var code = req_(p.student_code, 12, '학생');
  if (st.codes.indexOf(code) < 0) throw err_('INVALID', '이 학급 학생이 아닙니다.');
  var startMs = new Date(st.sess.started_at).getTime() || Date.now();
  var obj = { obs_id: newId_('O'), client_event_id: ce, session_id: st.sess.session_id, class_id: st.sess.class_id, student_code: code,
    author_email: ctx.user.email, author_role: myClassRole_(ctx.user, st.sess.class_id), kind: 'OBS', signal: sig, tags: tags.join(' '), memo: memo,
    phase: st.sess.current_phase, elapsed_sec: String(Math.max(0, Math.round((Date.now() - startMs) / 1000))),
    case_status: sig === 'R' ? 'OPEN' : '', claimed_by: '', resolved_at: '', support_method: '', voided: '', created_at: now, updated_at: now };
  obj._r = addRows_('Observations', [obj]);
  var o = obsCompact_(obj);
  st.obs.push(o);
  sessBump_(st);
  return { obs: obsOut_([o], ctx.user, {})[0], rev: st.rev };
});

def_('obs.void', { roles: ['SUPER', 'TEACHER'], lock: true }, function (ctx) {
  var st = sessLoad_(ctx.payload.session_id);
  classPerm_(ctx.user, st.sess.class_id);
  var o = findObs_(st, ctx.payload);
  if (o.au !== ctx.user.email) throw err_('FORBIDDEN', '본인이 남긴 기록만 취소할 수 있습니다.');
  if (!o.v) { obsWrite_(o, { voided: 'TRUE', updated_at: nowIso_() }); o.v = true; sessBump_(st); }
  return { rev: st.rev };
});

def_('case.claim', { roles: ['SUPER', 'TEACHER'], lock: true }, function (ctx) {
  var st = sessLoad_(ctx.payload.session_id);
  classPerm_(ctx.user, st.sess.class_id);
  var o = findObs_(st, ctx.payload);
  if (o.v || o.sig !== 'R') throw err_('INVALID', '지원 요청이 아닙니다.');
  if (o.cs === 'RESOLVED') throw err_('CONFLICT', '이미 지원이 끝났습니다.');
  if (o.cs === 'CLAIMED' && o.cb !== ctx.user.email) {
    throw err_('CONFLICT', '이미 ' + (roleMap_(st.sess.class_id)[o.cb] || '다른 교사') + '가 가고 있습니다.');
  }
  if (o.cs !== 'CLAIMED') { obsWrite_(o, { case_status: 'CLAIMED', claimed_by: ctx.user.email, updated_at: nowIso_() }); o.cs = 'CLAIMED'; o.cb = ctx.user.email; sessBump_(st); }
  return { rev: st.rev };
});

def_('case.resolve', { roles: ['SUPER', 'TEACHER'], lock: true }, function (ctx) {
  var st = sessLoad_(ctx.payload.session_id);
  classPerm_(ctx.user, st.sess.class_id);
  var o = findObs_(st, ctx.payload);
  if (o.cs !== 'RESOLVED') {
    var now = nowIso_(), sm = str_(ctx.payload.support_method, 50, '지원 방법');
    var patch = { case_status: 'RESOLVED', resolved_at: now, support_method: sm, updated_at: now };
    if (!o.cb) patch.claimed_by = ctx.user.email;
    obsWrite_(o, patch);
    o.cs = 'RESOLVED'; o.ra = now; o.sm = sm; if (!o.cb) o.cb = ctx.user.email;
    sessBump_(st);
  }
  return { rev: st.rev };
});

function sessRowPatch_(st, patch) {
  var t = tbl_('Sessions');
  var row = findRow_(t, function (r) { return r.session_id === st.sess.session_id; });
  if (!row) throw err_('NOT_FOUND', '수업 세션을 찾을 수 없습니다.');
  patch.updated_at = nowIso_();
  updRow_('Sessions', row, patch);
}

def_('session.setPhase', { roles: ['SUPER', 'TEACHER'], lock: true }, function (ctx) {
  var st = sessLoad_(ctx.payload.session_id);
  classPerm_(ctx.user, st.sess.class_id);
  var keys = st.sess.phases.map(function (x) { return x.key; });
  var ph = oneOf_(ctx.payload.phase, keys, '수업 구간');
  if (st.sess.status !== 'LIVE') throw err_('INVALID', '끝난 수업입니다.');
  if (st.sess.current_phase !== ph) {
    st.sess.phase_log.push({ p: ph, at: nowIso_() });
    st.sess.current_phase = ph;
    sessRowPatch_(st, { current_phase: ph, phase_log_json: JSON.stringify(st.sess.phase_log) });
    sessBump_(st);
  }
  return { rev: st.rev, session: sessOut_(st) };
});

def_('session.end', { roles: ['SUPER', 'TEACHER'], lock: true }, function (ctx) {
  var st = sessLoad_(ctx.payload.session_id);
  classPerm_(ctx.user, st.sess.class_id);
  if (st.sess.status !== 'ENDED') {
    st.sess.status = 'ENDED';
    st.sess.ended_at = nowIso_();
    sessRowPatch_(st, { status: 'ENDED', ended_at: st.sess.ended_at });
    sessBump_(st);
    audit_(ctx.user.email, 'session.end', st.sess.session_id, 'obs=' + st.obs.filter(function (o) { return !o.v; }).length);
  }
  return { rev: st.rev, session: sessOut_(st) };
});

/** 3분 마무리: 교사별 '다음 지원 1가지' 기록(Comments, REFLECTION) */
def_('reflect.save', { roles: ['SUPER', 'TEACHER'], lock: true }, function (ctx) {
  var st = sessLoad_(ctx.payload.session_id);
  classPerm_(ctx.user, st.sess.class_id);
  var body = req_(ctx.payload.body, 500, '다음 지원');
  addRows_('Comments', [{ comment_id: newId_('CM'), class_id: st.sess.class_id, obs_id: '', session_id: st.sess.session_id, kind: 'REFLECTION',
    author_email: ctx.user.email, body: body, done: '', voided: '', created_at: nowIso_() }]);
  return { ok: true };
});

def_('reflect.list', { roles: ['SUPER', 'TEACHER'] }, function (ctx) {
  var st = sessLoad_(ctx.payload.session_id);
  classPerm_(ctx.user, st.sess.class_id);
  var rm = roleMap_(st.sess.class_id);
  return tbl_('Comments').rows.filter(function (c) { return c.session_id === st.sess.session_id && c.kind === 'REFLECTION' && c.voided !== 'TRUE'; })
    .map(function (c) { var e = c.author_email.toLowerCase(); return { body: c.body, role: rm[e] || '교사', mine: e === ctx.user.email, at: c.created_at }; });
});

// ============================================================ [ITEMS]

var ITEM_TYPES = ['CHOICE', 'TEXT', 'NUMERIC', 'ESSAY'];
var ITEM_STATUS = ['DRAFT', 'PUBLISHED', 'ARCHIVED'];
var TYPE_KO = { '객관식': 'CHOICE', '단답': 'TEXT', '단답형': 'TEXT', '수치': 'NUMERIC', '수치단답': 'NUMERIC', '수치 단답': 'NUMERIC', '서술': 'ESSAY', '서술형': 'ESSAY' };

function gcd_(a, b) { a = Math.abs(a); b = Math.abs(b); while (b) { var t = b; b = a % b; a = t; } return a || 1; }
/** 유리수 읽기: 정수, 소수, 분수(a/b), 대분수 없음. 유니코드 빼기(−)·괄호 허용. 실패하면 null */
function parseRational_(s) {
  s = String(s === undefined || s === null ? '' : s).replace(/[−–—]/g, '-').replace(/\s+/g, '');
  var m = /^\(?([+-]?)\(?(\d+)\)?\)?$/.exec(s);
  if (m) return { n: (m[1] === '-' ? -1 : 1) * Number(m[2]), d: 1 };
  m = /^([+-]?)(\d*)\.(\d{1,9})$/.exec(s);
  if (m) {
    var d = Math.pow(10, m[3].length), n = Number(m[2] || '0') * d + Number(m[3]);
    var g = gcd_(n, d);
    return { n: (m[1] === '-' ? -1 : 1) * n / g, d: d / g };
  }
  m = /^\(?([+-]?)(\d+)\/([+-]?)(\d+)\)?$/.exec(s);
  if (m && Number(m[4]) !== 0) {
    var sign = (m[1] === '-' ? -1 : 1) * (m[3] === '-' ? -1 : 1);
    var g2 = gcd_(Number(m[2]), Number(m[4]));
    return { n: sign * Number(m[2]) / g2, d: Number(m[4]) / g2 };
  }
  return null;
}

function latestItems_() {
  var best = {};
  tbl_('Items').rows.forEach(function (r) {
    if (!r.item_id) return;
    var b = best[r.item_id];
    if (!b || Number(r.version) > Number(b.version)) best[r.item_id] = r;
  });
  return best;
}

function itemView_(r, sm, names) {
  var s = sm[r.subject_id];
  return {
    item_id: r.item_id, version: Number(r.version) || 1, subject_id: r.subject_id, subject_name: s ? s.name : '', unit: r.unit, prereq: r.prereq,
    stage: r.stage, difficulty: Number(r.difficulty) || 1, type: r.type, stem: r.stem, alt_text: r.alt_text,
    choices: parseJson_(r.choices_json, []), answer: r.answer, require_reduced: r.require_reduced === 'Y',
    hints: parseJson_(r.hints_json, []), explanation: r.explanation, source: r.source, status: r.status || 'DRAFT',
    author: names[String(r.author || '').toLowerCase()] || '', mine: false, created_at: r.created_at
  };
}

/** 문항 입력 검사 → 시트 행 값 */
function validateItem_(p, sm) {
  var subjectId = req_(p.subject_id, 40, '과목');
  var subj = sm[subjectId];
  if (!subj) throw err_('INVALID', '과목을 찾을 수 없습니다.');
  var type = TYPE_KO[str_(p.type, 10)] || str_(p.type, 10);
  if (ITEM_TYPES.indexOf(type) < 0) throw err_('INVALID', '문항 유형을 골라 주세요(객관식/단답/수치/서술).');
  var stem = req_(p.stem, 5000, '문항 본문');
  var stage = str_(p.stage, 30, '단계');
  var stages = String(subj.stage_labels || '').split('|');
  if (stage && stages.indexOf(stage) < 0) throw err_('INVALID', '단계는 ' + stages.join(' / ') + ' 중 하나여야 합니다.');
  var diff = intOr_(p.difficulty, 1, 1, 3);
  var choices = [];
  var answer = str_(p.answer, 500, '정답');
  if (type === 'CHOICE') {
    choices = (Array.isArray(p.choices) ? p.choices : []).map(function (c) { return str_(c, 500, '보기'); });
    while (choices.length && !choices[choices.length - 1]) choices.pop();
    if (choices.length < 2 || choices.length > 6 || choices.some(function (c) { return !c; })) throw err_('INVALID', '객관식 보기는 2~6개를 빈칸 없이 입력해 주세요.');
    var k = intOr_(answer.replace(/[^\d]/g, ''), 0, 0, 6);
    if (k < 1 || k > choices.length) throw err_('INVALID', '객관식 정답은 보기 번호(1~' + choices.length + ')로 입력해 주세요.');
    answer = String(k);
  } else if (type === 'TEXT') {
    if (!answer) throw err_('INVALID', '단답 정답을 입력해 주세요. 여러 개는 | 로 구분합니다.');
  } else if (type === 'NUMERIC') {
    var alts = answer.split('|').map(function (a) { return a.trim(); }).filter(String);
    if (!alts.length) throw err_('INVALID', '수치 정답을 입력해 주세요. 예) -1/2, 0.5, 3');
    alts.forEach(function (a) { if (!parseRational_(a)) throw err_('INVALID', '수치 정답을 읽을 수 없습니다: ' + a + ' (정수·소수·분수만)'); });
  }
  var hints = (Array.isArray(p.hints) ? p.hints : []).map(function (h) { return str_(h, 1000, '힌트'); }).filter(String).slice(0, 2);
  return {
    subject_id: subjectId, unit: str_(p.unit, 60, '단원'), prereq: str_(p.prereq, 60, '선수 개념'), stage: stage, difficulty: String(diff), type: type,
    stem: stem, image_file_id: '', alt_text: str_(p.alt_text, 300, '대체 텍스트'), choices_json: JSON.stringify(choices), answer: answer,
    require_reduced: type === 'NUMERIC' && (p.require_reduced === true || p.require_reduced === 'Y') ? 'Y' : 'N',
    hints_json: JSON.stringify(hints), explanation: str_(p.explanation, 3000, '해설'), twin_json: '', source: str_(p.source, 200, '출처'),
    status: ITEM_STATUS.indexOf(p.status) >= 0 ? p.status : 'DRAFT'
  };
}

function nameMap_() { var m = {}; tbl_('Accounts').rows.forEach(function (a) { m[a.email.toLowerCase()] = a.name; }); return m; }

def_('items.list', { roles: ['SUPER', 'TEACHER'] }, function (ctx) {
  var sm = subjectsMap_(), names = nameMap_(), best = latestItems_();
  return Object.keys(best).map(function (id) {
    var v = itemView_(best[id], sm, names);
    v.mine = String(best[id].author || '').toLowerCase() === ctx.user.email;
    return v;
  }).sort(function (a, b) { return a.created_at < b.created_at ? 1 : -1; });
});

def_('item.history', { roles: ['SUPER', 'TEACHER'] }, function (ctx) {
  var id = req_(ctx.payload.item_id, 40, '문항');
  var sm = subjectsMap_(), names = nameMap_();
  return tbl_('Items').rows.filter(function (r) { return r.item_id === id; })
    .map(function (r) { return itemView_(r, sm, names); }).sort(function (a, b) { return b.version - a.version; });
});

/** 저장: 새 문항은 1판, 고치면 새 판을 덧붙여 과거 풀이 기록과의 연결을 지킨다 */
def_('item.save', { roles: ['SUPER', 'TEACHER'], lock: true }, function (ctx) {
  var p = ctx.payload, sm = subjectsMap_();
  var obj = validateItem_(p, sm);
  var version = 1, id = str_(p.item_id, 40);
  if (id) {
    var prev = latestItems_()[id];
    if (!prev) throw err_('NOT_FOUND', '문항을 찾을 수 없습니다.');
    version = Number(prev.version) + 1;
    if (p.status === undefined) obj.status = prev.status || 'DRAFT';
  } else id = newId_('I');
  obj.item_id = id; obj.version = String(version); obj.author = ctx.user.email; obj.created_at = nowIso_();
  addRows_('Items', [obj]);
  audit_(ctx.user.email, 'item.save', id + 'v' + version, obj.status);
  var v = itemView_(obj, sm, nameMap_()); v.mine = true;
  return v;
});

def_('item.status', { roles: ['SUPER', 'TEACHER'], lock: true }, function (ctx) {
  var id = req_(ctx.payload.item_id, 40, '문항');
  var status = oneOf_(ctx.payload.status, ITEM_STATUS, '상태');
  var row = latestItems_()[id];
  if (!row) throw err_('NOT_FOUND', '문항을 찾을 수 없습니다.');
  updRow_('Items', row, { status: status });
  audit_(ctx.user.email, 'item.status', id, status);
  return { item_id: id, status: status };
});

/** CSV 일괄 등록: rows의 subject는 과목 이름 또는 ID */
def_('items.import', { roles: ['SUPER', 'TEACHER'], lock: true }, function (ctx) {
  var rows = ctx.payload.rows;
  if (!Array.isArray(rows) || !rows.length) throw err_('INVALID', '등록할 문항이 없습니다.');
  if (rows.length > 300) throw err_('INVALID', '한 번에 300문항까지 등록할 수 있습니다.');
  var sm = subjectsMap_(), byName = {};
  Object.keys(sm).forEach(function (k) { byName[sm[k].name] = k; });
  var add = [], results = [], now = nowIso_();
  rows.forEach(function (r, i) {
    r = r || {};
    var line = r._line || i + 1;
    try {
      var sid = sm[r.subject] ? r.subject : byName[str_(r.subject, 30)];
      if (!sid) throw err_('INVALID', '과목 ‘' + str_(r.subject, 30) + '’을 찾을 수 없습니다');
      var obj = validateItem_({ subject_id: sid, unit: r.unit, prereq: r.prereq, stage: r.stage, difficulty: r.difficulty, type: r.type, stem: r.stem,
        choices: r.choices, answer: r.answer, hints: r.hints, explanation: r.explanation, source: r.source, require_reduced: r.require_reduced, status: 'DRAFT' }, sm);
      obj.item_id = newId_('I'); obj.version = '1'; obj.author = ctx.user.email; obj.created_at = now;
      add.push(obj);
      results.push({ line: line, ok: true, item_id: obj.item_id });
    } catch (e) {
      results.push({ line: line, ok: false, note: e.userMessage || String(e.message) });
    }
  });
  addRows_('Items', add);
  audit_(ctx.user.email, 'items.import', '', 'added=' + add.length);
  return { added: add.length, failed: results.length - add.length, results: results };
});

// ============================================================ [SELF]
// 학생 자율 학습: 스스로 연습(문항 하나씩 · 힌트 단계 · 즉시 채점) + 나의 진단(단원별 상태) + 오답 다시 풀기.
// 규칙: 제출 전에는 정답·해설을 보내지 않는다. 수준 번호·등급·순위·타인 비교는 보내지 않는다(단원별 '상태 말'만).
// 학생 응답에는 다른 학생 정보, 관찰 기록, 결손 태그가 들어가지 않는다.

var SELF_ACT = 'SELF';
var DIAG_MAX = 12;
var NO_UNIT = '(단원 없음)';

function requireStudent_(user) {
  if (!user.student_code) throw err_('FORBIDDEN', '학생 코드가 없는 계정입니다. 관리자에게 문의하세요.');
}

/** 학생이 듣는 수업의 과목들: subject_id → { name, class_id, stages } */
function studentSubjects_(user) {
  var out = {}, sm = subjectsMap_();
  myClasses_(user).forEach(function (c) {
    var s = sm[c.subject_id];
    if (!s || s.active === 'N' || out[c.subject_id]) return;
    out[c.subject_id] = { subject_id: c.subject_id, name: s.name, class_id: c.class_id, class_title: c.title,
      stages: String(s.stage_labels || '').split('|').filter(String) };
  });
  return out;
}
function requireMySubject_(user, subjectId) {
  var subs = studentSubjects_(user);
  var s = subs[req_(subjectId, 40, '과목')];
  if (!s) throw err_('FORBIDDEN', '내 수업의 과목이 아닙니다.');
  return s;
}

/** 스스로 풀 수 있는 문항: 공개된 최신 판, 서술형 제외 */
function practicePool_(subjectId, best) {
  best = best || latestItems_();
  var out = [];
  Object.keys(best).forEach(function (id) {
    var r = best[id];
    if (r.subject_id === subjectId && r.status === 'PUBLISHED' && r.type !== 'ESSAY') out.push(r);
  });
  return out;
}
function unitOf_(r) { return r.unit || NO_UNIT; }
function stageIdx_(stages, st) { var i = stages.indexOf(st); return i < 0 ? stages.length : i; }

function itemRowAt_(id, ver) {
  var hit = null;
  if (ver) tbl_('Items').rows.forEach(function (r) { if (r.item_id === id && String(r.version) === String(ver)) hit = r; });
  return hit || latestItems_()[id] || null;
}

/** 학생에게 보내는 문항(정답·해설·힌트 내용 없음) */
function studentItemView_(r) {
  return {
    item_id: r.item_id, version: Number(r.version) || 1, type: r.type, stem: r.stem, alt_text: r.alt_text,
    choices: r.type === 'CHOICE' ? parseJson_(r.choices_json, []) : [], unit: unitOf_(r), stage: r.stage, prereq: r.prereq,
    difficulty: Number(r.difficulty) || 1, hints_count: parseJson_(r.hints_json, []).length, require_reduced: r.require_reduced === 'Y'
  };
}

function normText_(s) {
  return String(s === undefined || s === null ? '' : s).replace(/[\s ]+/g, ' ').trim().toLowerCase().replace(/[.!?。]+$/, '');
}

/** 서버 채점. 객관식: 번호 / 단답: 공백·대소문자 정리 후 비교(| 로 여러 정답) / 수치: 유리수로 비교 */
function gradeItem_(r, response) {
  var resp = String(response === undefined || response === null ? '' : response).trim();
  if (!resp) return { correct: false, empty: true };
  if (r.type === 'CHOICE') return { correct: String(Number(resp.replace(/[^\d]/g, '') || 0)) === String(r.answer) };
  if (r.type === 'TEXT') {
    var n = normText_(resp);
    return { correct: String(r.answer).split('|').some(function (a) { return normText_(a) === n; }) };
  }
  if (r.type === 'NUMERIC') {
    var v = parseRational_(resp);
    if (!v) return { correct: false, note: '수로 읽을 수 없습니다. 정수·소수·분수로 써 주세요. 예) -1/2, 0.5, 3' };
    var ok = String(r.answer).split('|').some(function (a) { var w = parseRational_(a); return w && w.n * v.d === v.n * w.d; });
    if (ok && r.require_reduced === 'Y') {
      var m = /^\(?[+-]?(\d+)\/[+-]?(\d+)\)?$/.exec(resp.replace(/[−–—]/g, '-').replace(/\s+/g, ''));
      if (m && gcd_(Number(m[1]), Number(m[2])) > 1) return { correct: false, note: '값은 맞지만 기약분수로 나타내야 합니다.' };
    }
    return { correct: ok };
  }
  return { correct: false };
}

function answerDisplay_(r) {
  if (r.type === 'CHOICE') {
    var ch = parseJson_(r.choices_json, []);
    return r.answer + '번 ' + (ch[Number(r.answer) - 1] || '');
  }
  return String(r.answer || '').split('|').map(function (a) { return a.trim(); }).filter(String).join(' 또는 ');
}
function responseDisplay_(r, resp) {
  if (r.type === 'CHOICE' && resp) {
    var ch = parseJson_(r.choices_json, []);
    var k = Number(String(resp).replace(/[^\d]/g, ''));
    return k ? k + '번 ' + (ch[k - 1] || '') : String(resp);
  }
  return String(resp || '');
}

function byCreated_(a, b) { return a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0; }
function seoulDate_(iso) {
  var d = new Date(iso);
  return isNaN(d.getTime()) ? '' : Utilities.formatDate(d, APP.TZ, 'yyyy-MM-dd');
}
function daysAgoDate_(n) { return Utilities.formatDate(new Date(Date.now() - n * 86400000), APP.TZ, 'yyyy-MM-dd'); }

function myAttempts_(code) {
  return tbl_('Attempts').rows.filter(function (a) { return a.student_code === code; }).sort(byCreated_);
}
/** 문항별 마지막 시도 */
function lastByItem_(atts) {
  var m = {};
  atts.forEach(function (a) { m[a.item_id] = a; });
  return m;
}
function isTrue_(v) { return v === 'TRUE' || v === 'true' || v === true; }

/** 단원별 상태 말(등급·점수가 아니라 다음 행동을 안내) */
function levelOf_(correct, n) {
  if (!n) return '';
  var rate = correct / n;
  return rate >= 0.8 ? 'GOOD' : rate >= 0.5 ? 'PRACTICE' : 'REVIEW';
}

/**
 * 진단 문항 고르기: 단원마다 돌아가며 1문항씩(쉬운 것부터), 최대 DIAG_MAX. 결과는 단계 → 단원 순.
 * rnd: 0~1 난수 함수(예시 데이터는 고정 씨앗을 쓴다)
 */
function pickDiagItems_(pool, stages, rnd) {
  rnd = rnd || Math.random;
  var groups = {}, order = [], first = {};
  pool.forEach(function (r) {
    var k = unitOf_(r);
    if (!groups[k]) { groups[k] = []; first[k] = order.length; order.push(k); }
    groups[k].push(r);
  });
  order.sort(function (a, b) {
    var sa = Math.min.apply(null, groups[a].map(function (r) { return stageIdx_(stages, r.stage); }));
    var sb = Math.min.apply(null, groups[b].map(function (r) { return stageIdx_(stages, r.stage); }));
    return sa - sb || first[a] - first[b];
  });
  order.forEach(function (k) {
    var g = groups[k].map(function (r) { return { r: r, x: rnd() }; });
    g.sort(function (a, b) { return (Number(a.r.difficulty) - Number(b.r.difficulty)) || (a.x - b.x); });
    groups[k] = g.map(function (o) { return o.r; });
  });
  var picked = [], round = 0, more = true;
  while (picked.length < DIAG_MAX && more) {
    more = false;
    for (var i = 0; i < order.length && picked.length < DIAG_MAX; i++) {
      var g = groups[order[i]];
      if (g.length > round) { picked.push({ r: g[round], u: i }); more = true; }
    }
    round++;
  }
  picked.sort(function (a, b) { return a.u - b.u; });
  return picked.map(function (o) { return o.r; });
}

/** 채점된 진단 문항 → 단원·단계별 상태와 추천 */
function diagResult_(entries, stages) {
  var units = {}, uorder = [], st = {}, correct = 0;
  entries.forEach(function (e) {
    var k = unitOf_(e.r);
    if (!units[k]) { units[k] = { unit: k, stage: e.r.stage || '', prereq: e.r.prereq || '', n: 0, correct: 0 }; uorder.push(k); }
    units[k].n++;
    var sk = e.r.stage || '';
    if (!st[sk]) st[sk] = { stage: sk, n: 0, correct: 0 };
    st[sk].n++;
    if (e.correct) { units[k].correct++; st[sk].correct++; correct++; }
    if (!units[k].prereq && e.r.prereq) units[k].prereq = e.r.prereq;
  });
  var ulist = uorder.map(function (k) { var u = units[k]; u.level = levelOf_(u.correct, u.n); return u; });
  var slist = Object.keys(st).map(function (k) { var s = st[k]; s.level = levelOf_(s.correct, s.n); return s; })
    .sort(function (a, b) { return stageIdx_(stages, a.stage) - stageIdx_(stages, b.stage); });
  // 추천: '다시 살펴보기' 단원을 낮은 단계부터, 그다음 '조금 더 연습'
  var rec = ulist.filter(function (u) { return u.level === 'REVIEW'; }).concat(ulist.filter(function (u) { return u.level === 'PRACTICE'; }))
    .slice(0, 3).map(function (u) { return u.unit; });
  return { total: entries.length, correct: correct, units: ulist, stages: slist, recommend: rec };
}

def_('self.overview', { roles: ['STUDENT'] }, function (ctx) {
  var u = ctx.user;
  requireStudent_(u);
  var subs = studentSubjects_(u), best = latestItems_();
  var atts = myAttempts_(u.student_code);
  var last = lastByItem_(atts);
  var tests = tbl_('SelfTests').rows.filter(function (t) { return t.student_code === u.student_code; });
  var done = tests.filter(function (t) { return t.status === 'DONE'; }).sort(function (a, b) { return a.finished_at < b.finished_at ? 1 : -1; });
  var recommend = [], seenRec = {};
  function addRec(sid, unit, stage, reason, prereq) {
    var k = sid + '|' + unit;
    if (seenRec[k] || recommend.length >= 4) return;
    seenRec[k] = 1;
    recommend.push({ subject_id: sid, subject_name: subs[sid] ? subs[sid].name : '', unit: unit, stage: stage || '', prereq: prereq || '', reason: reason });
  }
  var subjects = Object.keys(subs).map(function (sid) {
    var s = subs[sid], pool = practicePool_(sid, best), units = {};
    pool.forEach(function (r) {
      var k = unitOf_(r);
      var x = units[k] || (units[k] = { unit: k, ord: Object.keys(units).length, stage: r.stage || '', prereq: r.prereq || '', total: 0, tried: 0, mastered: 0, attempts: 0, correct: 0 });
      x.total++;
      if (stageIdx_(s.stages, r.stage) < stageIdx_(s.stages, x.stage)) x.stage = r.stage;
      var l = last[r.item_id];
      if (l) { x.tried++; if (isTrue_(l.is_correct)) x.mastered++; }
    });
    atts.forEach(function (a) {
      var r = best[a.item_id];
      if (!r || r.subject_id !== sid || !units[unitOf_(r)]) return;
      units[unitOf_(r)].attempts++;
      if (isTrue_(a.is_correct)) units[unitOf_(r)].correct++;
    });
    var ulist = Object.keys(units).map(function (k) { return units[k]; })
      .sort(function (a, b) { return stageIdx_(s.stages, a.stage) - stageIdx_(s.stages, b.stage) || a.ord - b.ord; });
    var open = tests.filter(function (t) { return t.subject_id === sid && t.status === 'OPEN'; })[0];
    var latest = done.filter(function (t) { return t.subject_id === sid; })[0];
    if (latest) {
      var res = parseJson_(latest.result_json, {});
      (res.units || []).filter(function (x) { return x.level === 'REVIEW'; }).concat((res.units || []).filter(function (x) { return x.level === 'PRACTICE'; }))
        .forEach(function (x) { if (units[x.unit]) addRec(sid, x.unit, x.stage, '최근 진단', x.prereq); });
    }
    ulist.forEach(function (x) { if (x.attempts >= 3 && x.correct / x.attempts < 0.6) addRec(sid, x.unit, x.stage, '연습 정답률', x.prereq); });
    return {
      subject_id: sid, name: s.name, class_title: s.class_title, stages: s.stages, units: ulist, item_count: pool.length,
      wrong_count: pool.filter(function (r) { var l = last[r.item_id]; return l && !isTrue_(l.is_correct); }).length,
      open_test: open ? open.test_id : '', last_diag_at: latest ? latest.finished_at : ''
    };
  });
  // 최근 14일
  var today = todaySeoul_(), days = [], dayIdx = {};
  for (var i = 13; i >= 0; i--) { var d = daysAgoDate_(i); dayIdx[d] = days.length; days.push({ date: d, n: 0, correct: 0 }); }
  var activeDays = {}, selfSolved = 0, hintSolved = 0, correctAll = 0;
  atts.forEach(function (a) {
    var d = seoulDate_(a.created_at);
    activeDays[d] = 1;
    if (dayIdx[d] !== undefined) { days[dayIdx[d]].n++; if (isTrue_(a.is_correct)) days[dayIdx[d]].correct++; }
    if (isTrue_(a.is_correct)) { correctAll++; if (Number(a.hint_level) > 0) hintSolved++; else selfSolved++; }
  });
  var streak = 0;
  for (var k = activeDays[today] ? 0 : 1; k < 400; k++) { if (activeDays[daysAgoDate_(k)]) streak++; else break; }
  var sname = {};
  Object.keys(subs).forEach(function (sid) { sname[sid] = subs[sid].name; });
  return {
    subjects: subjects,
    stats: { total: atts.length, correct: correctAll, self_solved: selfSolved, hint_solved: hintSolved, streak: streak,
      today: days[13].n, last14: days.reduce(function (m, x) { return m + x.n; }, 0), days: days },
    recommend: recommend,
    diagnoses: done.slice(0, 20).map(function (t) {
      var r = parseJson_(t.result_json, {});
      return { test_id: t.test_id, subject_id: t.subject_id, subject_name: sname[t.subject_id] || '', finished_at: t.finished_at, total: r.total || 0, correct: r.correct || 0 };
    })
  };
});

/** 다음 연습 문항: 아직 안 푼 것 → 틀린 것 → 힌트로 맞힌 것 → 스스로 맞힌 것 순. 같은 순위면 쉬운 것부터, 그 안에서는 무작위 */
def_('self.next', { roles: ['STUDENT'] }, function (ctx) {
  var u = ctx.user, p = ctx.payload;
  requireStudent_(u);
  var s = requireMySubject_(u, p.subject_id);
  var mode = ['mix', 'unit', 'wrong'].indexOf(p.mode) >= 0 ? p.mode : 'mix';
  var unit = str_(p.unit, 60, '단원');
  var pool = practicePool_(s.subject_id);
  if (mode === 'unit') pool = pool.filter(function (r) { return unitOf_(r) === unit; });
  var last = lastByItem_(myAttempts_(u.student_code));
  if (mode === 'wrong') pool = pool.filter(function (r) { var l = last[r.item_id]; return l && !isTrue_(l.is_correct); });
  var mastered = pool.filter(function (r) { var l = last[r.item_id]; return l && isTrue_(l.is_correct); }).length;
  if (!pool.length) return { item: null, reason: mode === 'wrong' ? 'NO_WRONG' : 'EMPTY', pool: 0, mastered: 0 };
  var skip = {};
  (Array.isArray(p.skip) ? p.skip : []).slice(-60).forEach(function (id) { skip[String(id)] = 1; });
  var cand = pool.filter(function (r) { return !skip[r.item_id]; });
  var recycled = false;
  if (!cand.length) { cand = pool; recycled = true; }
  function score(r) {
    var l = last[r.item_id];
    if (!l) return 0;
    if (!isTrue_(l.is_correct)) return 1;
    return Number(l.hint_level) > 0 ? 2 : 3;
  }
  var scored = cand.map(function (r) { return { r: r, s: score(r) * 10 + (Number(r.difficulty) || 1), x: Math.random() }; });
  scored.sort(function (a, b) { return (a.s - b.s) || (a.x - b.x); });
  var r = scored[0].r, l = last[r.item_id];
  return { item: studentItemView_(r), pool: pool.length, mastered: mastered, recycled: recycled,
    seen: l ? (isTrue_(l.is_correct) ? 'CORRECT' : 'WRONG') : '' };
});

/** 힌트는 요청할 때 한 단계씩. 사용 단계는 서버가 기억했다가 제출 때 기록한다. */
def_('self.hint', { roles: ['STUDENT'] }, function (ctx) {
  var u = ctx.user, p = ctx.payload;
  requireStudent_(u);
  var r = itemRowAt_(req_(p.item_id, 40, '문항'), p.version);
  if (!r || r.status !== 'PUBLISHED') throw err_('NOT_FOUND', '문항을 찾을 수 없습니다.');
  requireMySubject_(u, r.subject_id);
  var hints = parseJson_(r.hints_json, []);
  var level = intOr_(p.level, 1, 1, 2);
  if (level > hints.length) throw err_('INVALID', '이 문항에는 힌트가 ' + hints.length + '개 있습니다.');
  var c = CacheService.getScriptCache(), key = 'hl:' + u.student_code + ':' + r.item_id;
  if (Number(c.get(key) || 0) < level) c.put(key, String(level), 3600);
  return { level: level, hint: hints[level - 1], hints_count: hints.length };
});

def_('self.submit', { roles: ['STUDENT'], lock: true }, function (ctx) {
  var u = ctx.user, p = ctx.payload;
  requireStudent_(u);
  var ce = req_(p.client_event_id, 64, '이벤트 ID');
  var r = itemRowAt_(req_(p.item_id, 40, '문항'), p.version);
  if (!r || r.type === 'ESSAY') throw err_('NOT_FOUND', '문항을 찾을 수 없습니다.');
  var s = requireMySubject_(u, r.subject_id);
  var atts = myAttempts_(u.student_code);
  var dup = atts.filter(function (a) { return a.client_event_id === ce; })[0];
  var out = function (row, g) {
    return { is_correct: isTrue_(row.is_correct), note: (g && g.note) || '', answer: answerDisplay_(r), explanation: r.explanation || '',
      hint_level: Number(row.hint_level) || 0, attempt_no: Number(row.attempt_no) || 1, duplicate: !g };
  };
  if (dup) return out(dup, null);   // 재전송: 처음 결과를 그대로
  if (r.status !== 'PUBLISHED') throw err_('INVALID', '지금은 풀 수 없는 문항입니다.');
  var resp = str_(p.response, 500, '답');
  var g = gradeItem_(r, resp);
  if (g.empty) throw err_('INVALID', '답을 입력해 주세요.');
  var hints = parseJson_(r.hints_json, []);
  var c = CacheService.getScriptCache(), key = 'hl:' + u.student_code + ':' + r.item_id;
  var hl = Math.min(hints.length, Math.max(Number(c.get(key) || 0), intOr_(p.hint_level, 0, 0, 2)));
  c.remove(key);
  var no = atts.filter(function (a) { return a.item_id === r.item_id; }).length + 1;
  var row = { attempt_id: newId_('AT'), client_event_id: ce, activity_id: SELF_ACT, class_id: s.class_id, student_code: u.student_code,
    item_id: r.item_id, item_version: String(r.version), variant_json: '', attempt_no: String(no), response: resp,
    is_correct: g.correct ? 'TRUE' : 'FALSE', review_status: 'AUTO', feedback: '', hint_level: String(hl), error_tag: '',
    seconds: String(intOr_(p.seconds, 0, 0, 36000)), sim_summary_json: '', created_at: nowIso_() };
  addRows_('Attempts', [row]);
  return out(row, g);
});

function testRowOrThrow_(user, testId) {
  var t = findRow_(tbl_('SelfTests'), function (x) { return x.test_id === testId; });
  if (!t || t.student_code !== user.student_code) throw err_('NOT_FOUND', '진단을 찾을 수 없습니다.');
  return t;
}
function testItems_(t) {
  return parseJson_(t.item_refs_json, []).map(function (ref) { return itemRowAt_(ref.id, ref.v); }).filter(Boolean);
}
function diagOpenOut_(t, sname) {
  return { test_id: t.test_id, status: t.status, subject_id: t.subject_id, subject_name: sname, started_at: t.started_at,
    items: testItems_(t).map(studentItemView_) };
}

/** 진단 결과(끝난 뒤): 단원별 상태 + 지난 진단과 비교 + 문항별 돌아보기(이때 정답·해설을 보낸다) */
function diagReport_(t, user) {
  var sm = subjectsMap_();
  var res = parseJson_(t.result_json, {});
  var prev = tbl_('SelfTests').rows.filter(function (x) {
    return x.student_code === user.student_code && x.subject_id === t.subject_id && x.status === 'DONE' && x.finished_at < t.finished_at;
  }).sort(function (a, b) { return a.finished_at < b.finished_at ? 1 : -1; })[0];
  var prevRes = prev ? parseJson_(prev.result_json, {}) : null;
  var prevUnit = {};
  if (prevRes) (prevRes.units || []).forEach(function (x) { prevUnit[x.unit] = x; });
  var myAt = {};
  tbl_('Attempts').rows.forEach(function (a) { if (a.activity_id === t.test_id && a.student_code === user.student_code) myAt[a.item_id] = a; });
  var review = testItems_(t).map(function (r, i) {
    var a = myAt[r.item_id] || {};
    return { no: i + 1, unit: unitOf_(r), type: r.type, stem: r.stem, choices: r.type === 'CHOICE' ? parseJson_(r.choices_json, []) : [],
      response: responseDisplay_(r, a.response), is_correct: isTrue_(a.is_correct), answer: answerDisplay_(r), explanation: r.explanation || '' };
  });
  return {
    test_id: t.test_id, status: t.status, subject_id: t.subject_id, subject_name: sm[t.subject_id] ? sm[t.subject_id].name : '',
    started_at: t.started_at, finished_at: t.finished_at, total: res.total || 0, correct: res.correct || 0,
    units: (res.units || []).map(function (x) {
      var pu = prevUnit[x.unit];
      var o = JSON.parse(JSON.stringify(x));
      if (pu) { o.prev_level = pu.level; o.prev_rate = pu.n ? pu.correct / pu.n : 0; }
      return o;
    }),
    stages: res.stages || [], recommend: res.recommend || [],
    prev: prev ? { test_id: prev.test_id, finished_at: prev.finished_at, total: prevRes.total || 0, correct: prevRes.correct || 0 } : null,
    review: review
  };
}

def_('self.diag.start', { roles: ['STUDENT'], lock: true }, function (ctx) {
  var u = ctx.user;
  requireStudent_(u);
  var s = requireMySubject_(u, ctx.payload.subject_id);
  var open = findRow_(tbl_('SelfTests'), function (t) { return t.student_code === u.student_code && t.subject_id === s.subject_id && t.status === 'OPEN'; });
  if (open) { var o = diagOpenOut_(open, s.name); o.resumed = true; return o; }
  var pool = practicePool_(s.subject_id);
  if (pool.length < 3) throw err_('INVALID', '진단할 문항이 아직 부족합니다. 선생님이 문항을 더 공개하면 할 수 있어요.');
  var picked = pickDiagItems_(pool, s.stages);
  var row = { test_id: newId_('T'), student_code: u.student_code, subject_id: s.subject_id, class_id: s.class_id, kind: 'DIAG',
    item_refs_json: JSON.stringify(picked.map(function (r) { return { id: r.item_id, v: String(r.version) }; })),
    status: 'OPEN', started_at: nowIso_(), finished_at: '', result_json: '' };
  addRows_('SelfTests', [row]);
  return diagOpenOut_(row, s.name);
});

def_('self.diag.get', { roles: ['STUDENT'] }, function (ctx) {
  var u = ctx.user;
  requireStudent_(u);
  var t = testRowOrThrow_(u, req_(ctx.payload.test_id, 40, '진단'));
  if (t.status === 'DONE') return diagReport_(t, u);
  var sm = subjectsMap_();
  return diagOpenOut_(t, sm[t.subject_id] ? sm[t.subject_id].name : '');
});

/** 진단 제출: 한 번에 모든 답을 보낸다(화면은 기기에 답을 저장해 새로 고침에도 이어 풀 수 있다) */
def_('self.diag.submit', { roles: ['STUDENT'], lock: true }, function (ctx) {
  var u = ctx.user, p = ctx.payload;
  requireStudent_(u);
  var t = testRowOrThrow_(u, req_(p.test_id, 40, '진단'));
  if (t.status === 'DONE') return diagReport_(t, u);   // 재전송
  var sm = subjectsMap_();
  var stages = String((sm[t.subject_id] || {}).stage_labels || '').split('|').filter(String);
  var answers = {};
  (Array.isArray(p.answers) ? p.answers : []).slice(0, 50).forEach(function (a) {
    a = a || {};
    answers[String(a.item_id || '')] = { response: str_(a.response, 500, '답'), seconds: intOr_(a.seconds, 0, 0, 36000) };
  });
  var now = nowIso_(), rows = [], entries = [];
  testItems_(t).forEach(function (r, i) {
    var a = answers[r.item_id] || { response: '', seconds: 0 };
    var g = gradeItem_(r, a.response);
    entries.push({ r: r, correct: !!g.correct });
    rows.push({ attempt_id: newId_('AT'), client_event_id: t.test_id + ':' + i, activity_id: t.test_id, class_id: t.class_id, student_code: u.student_code,
      item_id: r.item_id, item_version: String(r.version), variant_json: '', attempt_no: '1', response: a.response,
      is_correct: g.correct ? 'TRUE' : 'FALSE', review_status: 'AUTO', feedback: '', hint_level: '0', error_tag: '',
      seconds: String(a.seconds), sim_summary_json: '', created_at: now });
  });
  addRows_('Attempts', rows);
  var res = diagResult_(entries, stages);
  updRow_('SelfTests', t, { status: 'DONE', finished_at: now, result_json: JSON.stringify(res) });
  t.status = 'DONE'; t.finished_at = now; t.result_json = JSON.stringify(res);
  return diagReport_(t, u);
});

/** 진단을 그만두기(문항을 새로 받고 싶을 때) */
def_('self.diag.cancel', { roles: ['STUDENT'], lock: true }, function (ctx) {
  var u = ctx.user;
  requireStudent_(u);
  var t = testRowOrThrow_(u, req_(ctx.payload.test_id, 40, '진단'));
  if (t.status !== 'OPEN') throw err_('INVALID', '이미 끝난 진단입니다.');
  updRow_('SelfTests', t, { status: 'CANCELLED', finished_at: nowIso_() });
  return { ok: true };
});

/** 교사: 학급 학생의 자율 학습 현황(학생 코드 기준. 이름은 화면이 명단과 합친다) */
def_('self.classSummary', { roles: ['SUPER', 'TEACHER'] }, function (ctx) {
  var cls = requireClassTeacher_(ctx.user, ctx.payload.class_id);
  var codes = rosterCodes_(cls.class_id), inClass = {};
  codes.forEach(function (c) { inClass[c] = { code: c, n14: 0, correct14: 0, self14: 0, n_all: 0, last_at: '', diag: null }; });
  var best = latestItems_(), since = daysAgoDate_(13);
  var unitAgg = {};
  tbl_('Attempts').rows.forEach(function (a) {
    var s = inClass[a.student_code];
    if (!s) return;
    var r = best[a.item_id];
    if (!r || r.subject_id !== cls.subject_id) return;
    s.n_all++;
    if (a.created_at > s.last_at) s.last_at = a.created_at;
    if (seoulDate_(a.created_at) >= since) {
      s.n14++;
      if (isTrue_(a.is_correct)) { s.correct14++; if (!(Number(a.hint_level) > 0)) s.self14++; }
      var k = unitOf_(r);
      var ua = unitAgg[k] || (unitAgg[k] = { unit: k, stage: r.stage || '', n: 0, correct: 0, students: {} });
      ua.n++; if (isTrue_(a.is_correct)) ua.correct++;
      ua.students[a.student_code] = 1;
    }
  });
  tbl_('SelfTests').rows.forEach(function (t) {
    var s = inClass[t.student_code];
    if (!s || t.status !== 'DONE' || t.subject_id !== cls.subject_id) return;
    if (s.diag && s.diag.finished_at >= t.finished_at) return;
    var r = parseJson_(t.result_json, {});
    s.diag = { finished_at: t.finished_at, total: r.total || 0, correct: r.correct || 0,
      review: (r.units || []).filter(function (x) { return x.level !== 'GOOD'; }).map(function (x) { return x.unit; }).slice(0, 3) };
  });
  var units = Object.keys(unitAgg).map(function (k) {
    var x = unitAgg[k];
    return { unit: x.unit, stage: x.stage, n: x.n, correct: x.correct, students: Object.keys(x.students).length };
  }).sort(function (a, b) { return (a.correct / a.n) - (b.correct / b.n); });
  var list = codes.map(function (c) { return inClass[c]; });
  return {
    class_id: cls.class_id, since: since,
    active_students: list.filter(function (s) { return s.n14 > 0; }).length, total_students: list.length,
    diag_students: list.filter(function (s) { return s.diag; }).length,
    students: list, units: units
  };
});

/** 교사: 지난 수업 기록(최근 끝난 수업 12회) — 신호 수, 지원 완료, 관찰한 학생 수, 다음 지원 1가지 */
def_('session.history', { roles: ['SUPER', 'TEACHER'] }, function (ctx) {
  var cls = requireClassTeacher_(ctx.user, ctx.payload.class_id);
  var sess = tbl_('Sessions').rows.filter(function (r) { return r.class_id === cls.class_id && r.status === 'ENDED'; })
    .sort(function (a, b) { return a.started_at < b.started_at ? 1 : -1; }).slice(0, 12);
  var ids = {};
  sess.forEach(function (s) { ids[s.session_id] = { G: 0, Y: 0, R: 0, resolved: 0, students: {}, tags: {} }; });
  tbl_('Observations').rows.forEach(function (o) {
    var x = ids[o.session_id];
    if (!x || isTrue_(o.voided)) return;
    if (x[o.signal] !== undefined) x[o.signal]++;
    if (o.case_status === 'RESOLVED') x.resolved++;
    x.students[o.student_code] = 1;
    String(o.tags || '').split(' ').filter(String).forEach(function (t) { x.tags[t] = (x.tags[t] || 0) + 1; });
  });
  var rm = roleMap_(cls.class_id), refl = {};
  tbl_('Comments').rows.forEach(function (c) {
    if (!ids[c.session_id] || c.kind !== 'REFLECTION' || isTrue_(c.voided)) return;
    (refl[c.session_id] = refl[c.session_id] || []).push({ body: c.body, role: rm[c.author_email.toLowerCase()] || '교사', mine: c.author_email.toLowerCase() === ctx.user.email });
  });
  var total = rosterCodes_(cls.class_id).length;
  return {
    total_students: total,
    sessions: sess.map(function (s) {
      var x = ids[s.session_id];
      var tags = Object.keys(x.tags).sort(function (a, b) { return x.tags[b] - x.tags[a]; }).slice(0, 3);
      return { session_id: s.session_id, date: String(s.date).slice(0, 10), period: s.period, started_at: s.started_at, ended_at: s.ended_at,
        counts: { G: x.G, Y: x.Y, R: x.R }, resolved: x.resolved, observed: Object.keys(x.students).length, top_tags: tags, reflections: refl[s.session_id] || [] };
    })
  };
});

// ============================================================ [ACT]
// 활동(과제): 교사가 문항을 골라 학급에 낸다 → 학생이 풀고(재도전 횟수 안에서) → 교사가 제출 현황·서술 확인.
// 상태: DRAFT(학생에게 안 보임) · OPEN(열림 시각~마감 시각 사이에만 풀 수 있음) · CLOSED.
// 출구 확인·월 확인은 성적에 반영하지 않으며 힌트를 주지 않는다.

var ACT_KINDS = ['CARD', 'PRACTICE', 'EXIT', 'MONTHLY', 'FREE'];
var ACT_STATUS = ['DRAFT', 'OPEN', 'CLOSED'];
var NO_HINT_KINDS = { EXIT: 1, MONTHLY: 1 };

function actState_(a) {
  var st = a.status || 'DRAFT';
  if (st !== 'OPEN') return st;
  var now = nowIso_();
  if (a.open_at && now < a.open_at) return 'SCHEDULED';
  if (a.close_at && now > a.close_at) return 'CLOSED';
  return 'OPEN';
}
function actBase_(a, classMap) {
  var c = classMap && classMap[a.class_id];
  return { activity_id: a.activity_id, class_id: a.class_id, class_title: c ? c.title : '', title: a.title, kind: a.kind,
    item_ids: parseJson_(a.item_ids_json, []), open_at: a.open_at, close_at: a.close_at, retry_max: Number(a.retry_max) || 0,
    status: a.status || 'DRAFT', state: actState_(a), created_at: a.created_at };
}
function actMax_(a) { return 1 + (Number(a.retry_max) || 0); }
function actRowOrThrow_(id) {
  var a = findRow_(tbl_('Activities'), function (x) { return x.activity_id === id; });
  if (!a) throw err_('NOT_FOUND', '활동을 찾을 수 없습니다.');
  return a;
}
/** 활동 시도 묶기: code → item → [시도…](시간순) */
function actAttempts_(actId, rows) {
  var m = {};
  (rows || tbl_('Attempts').rows).forEach(function (r) {
    if (r.activity_id !== actId) return;
    var byItem = m[r.student_code] || (m[r.student_code] = {});
    (byItem[r.item_id] = byItem[r.item_id] || []).push(r);
  });
  Object.keys(m).forEach(function (c) { Object.keys(m[c]).forEach(function (i) { m[c][i].sort(byCreated_); }); });
  return m;
}
/** 한 학생·한 문항의 상태 */
function cellOf_(list, max, type) {
  list = list || [];
  if (!list.length) return { n: 0 };
  var anyOk = list.some(function (r) { return isTrue_(r.is_correct); });
  var pending = type === 'ESSAY' && list.some(function (r) { return r.review_status === 'PENDING'; });
  return { n: list.length, first: isTrue_(list[0].is_correct), ok: anyOk, hint: list.some(function (r) { return Number(r.hint_level) > 0; }),
    pending: pending, done: anyOk || list.length >= max || type === 'ESSAY' };
}
/** 활동 요약 통계(교사 목록용) */
function actStats_(a, byCode, codes, itemTypes) {
  var ids = parseJson_(a.item_ids_json, []), max = actMax_(a);
  var submitted = 0, cells = 0, first = 0, ok = 0, hint = 0, pending = 0, graded = 0;
  codes.forEach(function (c) {
    var mine = byCode[c];
    if (!mine) return;
    submitted++;
    ids.forEach(function (id) {
      var x = cellOf_(mine[id], max, itemTypes[id]);
      if (!x.n) return;
      cells++;
      if (x.hint) hint++;
      if (x.pending) pending++;
      if (itemTypes[id] === 'ESSAY') return;
      graded++;
      if (x.first) first++;
      if (x.ok) ok++;
    });
  });
  return { students: codes.length, submitted: submitted, first_rate: graded ? first / graded : null, final_rate: graded ? ok / graded : null,
    hint_rate: cells ? hint / cells : null, pending_review: pending };
}
function itemTypes_() { var m = {}, b = latestItems_(); Object.keys(b).forEach(function (k) { m[k] = b[k].type; }); return m; }
function classMapAll_() { var m = {}; tbl_('Classes').rows.forEach(function (c) { m[c.class_id] = c; }); return m; }

/** 교사: 담당 학급 활동 목록(통계 포함) / 학생: 내 학급의 공개 활동과 내 진행 */
def_('activity.list', {}, function (ctx) {
  var u = ctx.user, cm = classMapAll_(), mine = {};
  myClasses_(u).forEach(function (c) { mine[c.class_id] = c; });
  var acts = tbl_('Activities').rows.filter(function (a) { return mine[a.class_id]; });
  var allAtt = tbl_('Attempts').rows, types = itemTypes_();
  if (u.role === 'STUDENT') {
    requireStudent_(u);
    var mineAtt = allAtt.filter(function (r) { return r.student_code === u.student_code; });
    return acts.filter(function (a) { return a.status && a.status !== 'DRAFT'; }).map(function (a) {
      var v = actBase_(a, cm), my = (actAttempts_(a.activity_id, mineAtt)[u.student_code]) || {}, max = actMax_(a);
      var done = 0, ok = 0;
      v.item_ids.forEach(function (id) { var x = cellOf_(my[id], max, types[id]); if (x.done) done++; if (x.ok) ok++; });
      v.total = v.item_ids.length; v.done = done; v.correct = ok;
      delete v.item_ids;
      return v;
    }).sort(function (a, b) {
      var rank = { OPEN: 0, SCHEDULED: 1, CLOSED: 2 };
      return (rank[a.state] - rank[b.state]) || ((a.close_at || a.created_at) < (b.close_at || b.created_at) ? -1 : 1);
    });
  }
  if (u.role === 'TEACHER' && ctx.payload.class_id) requireClassTeacher_(u, ctx.payload.class_id);
  var codesBy = {};
  return acts.filter(function (a) { return !ctx.payload.class_id || a.class_id === ctx.payload.class_id; }).map(function (a) {
    var codes = codesBy[a.class_id] || (codesBy[a.class_id] = rosterCodes_(a.class_id));
    var v = actBase_(a, cm);
    v.stats = actStats_(a, actAttempts_(a.activity_id, allAtt), codes, types);
    v.mine = String(a.created_by || '').toLowerCase() === u.email;
    return v;
  }).sort(function (a, b) { return a.created_at < b.created_at ? 1 : -1; });
});

def_('activity.save', { roles: ['SUPER', 'TEACHER'], lock: true }, function (ctx) {
  var p = ctx.payload;
  var cls = requireClassTeacher_(ctx.user, p.class_id);
  var best = latestItems_();
  var ids = (Array.isArray(p.item_ids) ? p.item_ids : []).map(function (x) { return String(x); })
    .filter(function (x, i, a) { return a.indexOf(x) === i; });
  if (!ids.length || ids.length > 20) throw err_('INVALID', '문항을 1~20개 골라 주세요.');
  ids.forEach(function (id) {
    var r = best[id];
    if (!r) throw err_('INVALID', '문항을 찾을 수 없습니다: ' + id);
    if (r.subject_id !== cls.subject_id) throw err_('INVALID', '학급 과목과 다른 문항이 있습니다.');
    if (r.status !== 'PUBLISHED') throw err_('INVALID', '공개된 문항만 낼 수 있습니다.');
  });
  var iso = function (v, name) {
    var s = str_(v, 40, name);
    if (!s) return '';
    var d = new Date(s);
    if (isNaN(d.getTime())) throw err_('INVALID', name + ' 형식이 올바르지 않습니다.');
    return d.toISOString();
  };
  var obj = { class_id: cls.class_id, title: req_(p.title, 60, '활동 이름'), kind: oneOf_(p.kind || 'PRACTICE', ACT_KINDS, '종류'),
    item_ids_json: JSON.stringify(ids), open_at: iso(p.open_at, '열림 시각'), close_at: iso(p.close_at, '마감 시각'),
    retry_max: String(intOr_(p.retry_max, 2, 0, 5)), status: oneOf_(p.status || 'DRAFT', ACT_STATUS, '상태') };
  if (obj.open_at && obj.close_at && obj.close_at <= obj.open_at) throw err_('INVALID', '마감 시각은 열림 시각보다 뒤여야 합니다.');
  if (p.activity_id) {
    var row = actRowOrThrow_(str_(p.activity_id, 40));
    requireClassTeacher_(ctx.user, row.class_id);
    var started = tbl_('Attempts').rows.some(function (r) { return r.activity_id === row.activity_id; });
    if (started && row.item_ids_json !== obj.item_ids_json) throw err_('INVALID', '이미 제출이 있는 활동은 문항을 바꿀 수 없습니다. 새 활동을 만들어 주세요.');
    updRow_('Activities', row, obj);
    audit_(ctx.user.email, 'activity.update', row.activity_id, obj.status);
    return actBase_(row, classMapAll_());
  }
  obj.activity_id = newId_('A'); obj.created_by = ctx.user.email; obj.created_at = nowIso_();
  addRows_('Activities', [obj]);
  audit_(ctx.user.email, 'activity.create', obj.activity_id, obj.status);
  return actBase_(obj, classMapAll_());
});

def_('activity.status', { roles: ['SUPER', 'TEACHER'], lock: true }, function (ctx) {
  var row = actRowOrThrow_(req_(ctx.payload.activity_id, 40, '활동'));
  requireClassTeacher_(ctx.user, row.class_id);
  var st = oneOf_(ctx.payload.status, ACT_STATUS, '상태');
  var patch = { status: st };
  if (st === 'OPEN' && row.close_at && row.close_at < nowIso_()) patch.close_at = '';   // 마감이 지난 활동을 다시 열면 마감 시각을 비운다
  updRow_('Activities', row, patch);
  audit_(ctx.user.email, 'activity.status', row.activity_id, st);
  return actBase_(row, classMapAll_());
});

/** 교사: 제출 현황(학생×문항), 문항별 정답률, 도움이 필요한 학생, 서술 확인 대기 */
def_('activity.results', { roles: ['SUPER', 'TEACHER'] }, function (ctx) {
  var a = actRowOrThrow_(req_(ctx.payload.activity_id, 40, '활동'));
  requireClassTeacher_(ctx.user, a.class_id);
  var ids = parseJson_(a.item_ids_json, []), best = latestItems_(), max = actMax_(a);
  var codes = rosterCodes_(a.class_id), by = actAttempts_(a.activity_id);
  var items = ids.map(function (id, i) {
    var r = best[id] || {};
    return { no: i + 1, item_id: id, type: r.type, unit: unitOf_(r), stem: r.stem || '(삭제된 문항)', answer: r.type ? answerDisplay_(r) : '', n: 0, first: 0, ok: 0, hint: 0 };
  });
  var reviews = [];
  var students = codes.map(function (c) {
    var mine = by[c] || {}, cells = [], wrong = 0, any = false;
    ids.forEach(function (id, i) {
      var x = cellOf_(mine[id], max, items[i].type);
      cells.push(x);
      if (!x.n) return;
      any = true;
      items[i].n++;
      if (x.hint) items[i].hint++;
      if (items[i].type === 'ESSAY') {
        (mine[id] || []).forEach(function (r) {
          reviews.push({ attempt_id: r.attempt_id, code: c, no: i + 1, stem: items[i].stem, response: r.response, review_status: r.review_status,
            feedback: r.feedback, is_correct: r.is_correct, created_at: r.created_at });
        });
        return;
      }
      if (x.first) items[i].first++;
      if (x.ok) items[i].ok++; else wrong++;
    });
    var graded = items.filter(function (it) { return it.type !== 'ESSAY'; }).length;
    return { code: c, cells: cells, submitted: any, need_help: any ? (graded > 0 && wrong * 2 >= graded) : false };
  });
  reviews.sort(function (x, y) { return (x.review_status === 'PENDING' ? 0 : 1) - (y.review_status === 'PENDING' ? 0 : 1) || (x.created_at < y.created_at ? -1 : 1); });
  var v = actBase_(a, classMapAll_());
  v.stats = actStats_(a, by, codes, itemTypes_());
  return { activity: v, items: items, students: students, reviews: reviews, not_submitted: students.filter(function (s) { return !s.submitted; }).map(function (s) { return s.code; }) };
});

/** 교사: 서술 응답 확인(피드백 · 맞음/다시) */
def_('activity.review', { roles: ['SUPER', 'TEACHER'], lock: true }, function (ctx) {
  var p = ctx.payload;
  var row = findRow_(tbl_('Attempts'), function (r) { return r.attempt_id === p.attempt_id; });
  if (!row || !row.activity_id || row.activity_id === SELF_ACT) throw err_('NOT_FOUND', '응답을 찾을 수 없습니다.');
  var a = actRowOrThrow_(row.activity_id);
  requireClassTeacher_(ctx.user, a.class_id);
  var patch = { review_status: 'DONE', feedback: str_(p.feedback, 500, '피드백') };
  if (p.is_correct === true || p.is_correct === false) patch.is_correct = p.is_correct ? 'TRUE' : 'FALSE';
  updRow_('Attempts', row, patch);
  return { attempt_id: row.attempt_id, review_status: 'DONE' };
});

function studentAct_(user, actId) {
  requireStudent_(user);
  var a = actRowOrThrow_(req_(actId, 40, '활동'));
  var inClass = myClasses_(user).some(function (c) { return c.class_id === a.class_id; });
  if (!inClass || !a.status || a.status === 'DRAFT') throw err_('NOT_FOUND', '활동을 찾을 수 없습니다.');
  return a;
}
/** 학생에게 보내는 문항 상태: 끝난 문항(맞힘·기회 다 씀·서술 제출)에만 정답·해설 */
function myActItem_(a, r, list) {
  var max = actMax_(a), x = cellOf_(list, max, r.type), last = list && list.length ? list[list.length - 1] : null;
  var v = studentItemView_(r);
  if (NO_HINT_KINDS[a.kind]) v.hints_count = 0;
  v.attempts = x.n; v.max = max; v.correct = !!x.ok; v.finished = !!x.done;
  v.last_response = last ? last.response : '';
  if (r.type === 'ESSAY' && last) { v.review_status = last.review_status; v.feedback = last.review_status === 'DONE' ? last.feedback : ''; }
  if (x.done && r.type !== 'ESSAY') { v.answer = answerDisplay_(r); v.explanation = r.explanation || ''; }
  if (x.done && r.type === 'ESSAY' && last && last.review_status === 'DONE') v.explanation = r.explanation || '';
  return v;
}

def_('activity.get', { roles: ['STUDENT'] }, function (ctx) {
  var u = ctx.user, a = studentAct_(u, ctx.payload.activity_id);
  var best = latestItems_(), mine = (actAttempts_(a.activity_id, tbl_('Attempts').rows.filter(function (r) { return r.student_code === u.student_code; }))[u.student_code]) || {};
  var v = actBase_(a, classMapAll_());
  v.items = v.item_ids.map(function (id) { return best[id]; }).filter(Boolean).map(function (r) { return myActItem_(a, r, mine[r.item_id]); });
  delete v.item_ids;
  return v;
});

def_('activity.hint', { roles: ['STUDENT'] }, function (ctx) {
  var u = ctx.user, p = ctx.payload, a = studentAct_(u, p.activity_id);
  if (actState_(a) !== 'OPEN') throw err_('INVALID', '지금은 풀 수 없는 활동입니다.');
  if (NO_HINT_KINDS[a.kind]) throw err_('INVALID', '이 활동은 힌트 없이 풉니다.');
  var id = req_(p.item_id, 40, '문항');
  if (parseJson_(a.item_ids_json, []).indexOf(id) < 0) throw err_('NOT_FOUND', '문항을 찾을 수 없습니다.');
  var r = latestItems_()[id], hints = parseJson_(r.hints_json, []);
  var level = intOr_(p.level, 1, 1, 2);
  if (level > hints.length) throw err_('INVALID', '이 문항에는 힌트가 ' + hints.length + '개 있습니다.');
  var c = CacheService.getScriptCache(), key = 'hl:' + u.student_code + ':' + a.activity_id + ':' + id;
  if (Number(c.get(key) || 0) < level) c.put(key, String(level), 3600);
  return { level: level, hint: hints[level - 1], hints_count: hints.length };
});

def_('activity.submit', { roles: ['STUDENT'], lock: true }, function (ctx) {
  var u = ctx.user, p = ctx.payload, a = studentAct_(u, p.activity_id);
  var id = req_(p.item_id, 40, '문항'), ce = req_(p.client_event_id, 64, '이벤트 ID');
  if (parseJson_(a.item_ids_json, []).indexOf(id) < 0) throw err_('NOT_FOUND', '문항을 찾을 수 없습니다.');
  var r = latestItems_()[id];
  var mine = tbl_('Attempts').rows.filter(function (x) { return x.student_code === u.student_code && x.activity_id === a.activity_id && x.item_id === id; }).sort(byCreated_);
  var dup = mine.filter(function (x) { return x.client_event_id === ce; })[0];
  var result = function (row, g) {
    var v = myActItem_(a, r, mine);
    v.is_correct = isTrue_(row.is_correct); v.note = (g && g.note) || ''; v.duplicate = !g;
    return v;
  };
  if (dup) return result(dup, null);
  if (actState_(a) !== 'OPEN') throw err_('INVALID', actState_(a) === 'SCHEDULED' ? '아직 열리지 않은 활동입니다.' : '마감된 활동입니다.');
  var x = cellOf_(mine, actMax_(a), r.type);
  if (x.ok) throw err_('INVALID', '이미 맞힌 문항입니다.');
  if (x.n >= actMax_(a)) throw err_('INVALID', '도전 기회를 모두 썼습니다.');
  var resp = str_(p.response, r.type === 'ESSAY' ? 3000 : 500, '답');
  if (!resp) throw err_('INVALID', '답을 입력해 주세요.');
  var essay = r.type === 'ESSAY', g = essay ? { correct: false } : gradeItem_(r, resp);
  var c = CacheService.getScriptCache(), key = 'hl:' + u.student_code + ':' + a.activity_id + ':' + id;
  var hl = NO_HINT_KINDS[a.kind] ? 0 : Math.min(parseJson_(r.hints_json, []).length, Math.max(Number(c.get(key) || 0), intOr_(p.hint_level, 0, 0, 2)));
  var row = { attempt_id: newId_('AT'), client_event_id: ce, activity_id: a.activity_id, class_id: a.class_id, student_code: u.student_code,
    item_id: id, item_version: String(r.version), variant_json: '', attempt_no: String(mine.length + 1), response: resp,
    is_correct: essay ? '' : (g.correct ? 'TRUE' : 'FALSE'), review_status: essay ? 'PENDING' : 'AUTO', feedback: '', hint_level: String(hl),
    error_tag: '', seconds: String(intOr_(p.seconds, 0, 0, 36000)), sim_summary_json: '', created_at: nowIso_() };
  addRows_('Attempts', [row]);
  mine.push(row);
  return result(row, g);
});

// ============================================================ [INSIGHT]
// 분석(교사·슈퍼관리자, 담당 학급만): 학생은 코드로만 다룬다. 등급·순위·점수 없이 '어디서 막혔는지'를 보여 준다.

function insightSince_(weeks) {
  var w = intOr_(weeks, 4, 0, 52);
  return w ? daysAgoDate_(w * 7 - 1) : '';
}
function obsOfClass_(classId, sessIds) {
  return tbl_('Observations').rows.filter(function (o) {
    return o.class_id === classId && !isTrue_(o.voided) && o.kind === 'OBS' && sessIds[o.session_id];
  });
}
function splitTags_(t) { return String(t || '').split(/\s+/).filter(Boolean); }
function median_(arr) {
  if (!arr.length) return null;
  var a = arr.slice().sort(function (x, y) { return x - y; }), m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}
function classSessions_(classId, since) {
  return tbl_('Sessions').rows.filter(function (x) { return x.class_id === classId && x.status === 'ENDED' && (!since || String(x.date) >= since); })
    .sort(function (a, b) { return String(a.date) < String(b.date) ? -1 : String(a.date) > String(b.date) ? 1 : (a.started_at < b.started_at ? -1 : 1); });
}
/** 학급의 과목 문항 시도(활동 + 스스로 학습) */
function classAttempts_(cls, codes, since) {
  var inClass = {}, best = latestItems_();
  codes.forEach(function (c) { inClass[c] = 1; });
  return tbl_('Attempts').rows.filter(function (a) {
    if (!inClass[a.student_code]) return false;
    var r = best[a.item_id];
    if (!r || r.subject_id !== cls.subject_id || r.type === 'ESSAY') return false;
    return !since || seoulDate_(a.created_at) >= since;
  }).map(function (a) { return { a: a, r: best[a.item_id] }; });
}

def_('insights.class', { roles: ['SUPER', 'TEACHER'] }, function (ctx) {
  var cls = requireClassTeacher_(ctx.user, ctx.payload.class_id);
  var since = insightSince_(ctx.payload.weeks);
  var codes = rosterCodes_(cls.class_id);
  var sess = classSessions_(cls.class_id, since), sessIds = {};
  sess.forEach(function (x) { sessIds[x.session_id] = x; });
  var phases = phasesFor_(cls);
  var phIdx = {};
  phases.forEach(function (p, i) { phIdx[p.key] = i; });
  var obs = obsOfClass_(cls.class_id, sessIds);

  // 수업별 · 구간별 신호
  var bySess = {};
  sess.forEach(function (x) { bySess[x.session_id] = { session_id: x.session_id, date: String(x.date), G: 0, Y: 0, R: 0, students: {}, cells: phases.map(function () { return { G: 0, Y: 0, R: 0 }; }) }; });
  var phaseTot = phases.map(function (p) { return { key: p.key, label: p.label, G: 0, Y: 0, R: 0 }; });
  var tags = {}, methods = {}, resolveMin = [], stu = {};
  codes.forEach(function (c) { stu[c] = { code: c, obs: 0, G: 0, Y: 0, R: 0, tags: {}, last_sig: '', last_at: '', recentYR: 0 }; });
  var recentIds = {};
  sess.slice(-3).forEach(function (x) { recentIds[x.session_id] = 1; });
  obs.forEach(function (o) {
    var sg = o.signal;
    if (SIGNALS.indexOf(sg) < 0) return;
    var b = bySess[o.session_id];
    b[sg]++; b.students[o.student_code] = 1;
    var pi = phIdx[o.phase];
    if (pi !== undefined) { b.cells[pi][sg]++; phaseTot[pi][sg]++; }
    splitTags_(o.tags).forEach(function (t) {
      var x = tags[t] || (tags[t] = { tag: t, n: 0, students: {} });
      x.n++; x.students[o.student_code] = 1;
      if (stu[o.student_code]) stu[o.student_code].tags[t] = (stu[o.student_code].tags[t] || 0) + 1;
    });
    if (sg === 'R' && o.case_status === 'RESOLVED') {
      if (o.support_method) methods[o.support_method] = (methods[o.support_method] || 0) + 1;
      var m = (new Date(o.resolved_at) - new Date(o.created_at)) / 60000;
      if (m >= 0 && m < 120) resolveMin.push(m);
    }
    var s = stu[o.student_code];
    if (s) {
      s.obs++; s[sg]++;
      if (o.created_at > s.last_at) { s.last_at = o.created_at; s.last_sig = sg; }
      if (recentIds[o.session_id] && sg !== 'G') s.recentYR++;
    }
  });
  var sessions = sess.map(function (x) {
    var b = bySess[x.session_id];
    return { session_id: b.session_id, date: b.date, G: b.G, Y: b.Y, R: b.R, observed: Object.keys(b.students).length, cells: b.cells };
  });

  // 문항 시도: 단원별
  var atts = classAttempts_(cls, codes, since), units = {}, uorder = [], perStu = {};
  atts.forEach(function (w) {
    var a = w.a, k = unitOf_(w.r);
    if (!units[k]) { units[k] = { unit: k, stage: w.r.stage || '', n: 0, correct: 0, first: 0, first_ok: 0, hint: 0, students: {} }; uorder.push(k); }
    var u = units[k];
    u.n++; u.students[a.student_code] = 1;
    if (isTrue_(a.is_correct)) u.correct++;
    if (Number(a.hint_level) > 0) u.hint++;
    if (String(a.attempt_no || '1') === '1') { u.first++; if (isTrue_(a.is_correct)) u.first_ok++; }
    var ps = perStu[a.student_code] || (perStu[a.student_code] = { n: 0, correct: 0, self: 0 });
    ps.n++; if (isTrue_(a.is_correct)) ps.correct++;
    if (a.activity_id === SELF_ACT) ps.self++;
  });
  var ulist = uorder.map(function (k) {
    var u = units[k];
    return { unit: u.unit, stage: u.stage, n: u.n, rate: u.n ? u.correct / u.n : null, first_rate: u.first ? u.first_ok / u.first : null,
      hint_rate: u.n ? u.hint / u.n : null, students: Object.keys(u.students).length };
  }).filter(function (u) { return u.n >= 5; }).sort(function (a, b) { return a.rate - b.rate; });

  // 살펴볼 학생: 최근 3회 수업에서 ▲·■ 2번 이상 · 문항 정답 60% 미만 · ■ 3번 이상(순위가 아니라 코드순 목록)
  var watch = [];
  codes.forEach(function (c) {
    var s = stu[c], ps = perStu[c] || { n: 0, correct: 0, self: 0 };
    var why = [];
    if (s.recentYR >= 2) why.push('최근 3회 수업 ▲·■ ' + s.recentYR + '번');
    if (ps.n >= 6 && ps.correct / ps.n < 0.6) why.push('문항 정답 ' + Math.round(ps.correct / ps.n * 100) + '%');
    if (s.R >= 3) why.push('지원 ■ ' + s.R + '번');
    if (!why.length) return;
    var top = Object.keys(s.tags).sort(function (a, b) { return s.tags[b] - s.tags[a]; })[0] || '';
    watch.push({ code: c, why: why, top_tag: top, last_sig: s.last_sig, R: s.R, Y: s.Y });
  });
  watch.sort(function (a, b) { return a.code < b.code ? -1 : 1; });

  var tot = { G: 0, Y: 0, R: 0 };
  sessions.forEach(function (x) { tot.G += x.G; tot.Y += x.Y; tot.R += x.R; });
  var observedStu = codes.filter(function (c) { return stu[c].obs > 0; }).length;
  var selfStu = codes.filter(function (c) { return perStu[c] && perStu[c].self > 0; }).length;
  var tlist = Object.keys(tags).map(function (k) { return { tag: k, n: tags[k].n, students: Object.keys(tags[k].students).length }; })
    .sort(function (a, b) { return b.n - a.n || (a.tag < b.tag ? -1 : 1); });
  var mlist = Object.keys(methods).map(function (k) { return { method: k, n: methods[k] }; }).sort(function (a, b) { return b.n - a.n; });
  var sm = subjectsMap_();
  return {
    class: { class_id: cls.class_id, title: cls.title, subject_name: sm[cls.subject_id] ? sm[cls.subject_id].name : '' },
    since: since, phases: phases.map(function (p) { return { key: p.key, label: p.label }; }),
    summary: { sessions: sessions.length, obs: tot.G + tot.Y + tot.R, G: tot.G, Y: tot.Y, R: tot.R, students: codes.length, observed_students: observedStu,
      resolve_min: median_(resolveMin), attempts: atts.length, rate: atts.length ? atts.filter(function (w) { return isTrue_(w.a.is_correct); }).length / atts.length : null,
      self_students: selfStu },
    sessions: sessions, phase_totals: phaseTot, tags: tlist, methods: mlist, units: ulist, watch: watch, codes: codes.slice().sort()
  };
});

/** 학생 한 명의 흐름(코드만) */
def_('insights.student', { roles: ['SUPER', 'TEACHER'] }, function (ctx) {
  var cls = requireClassTeacher_(ctx.user, ctx.payload.class_id);
  var code = req_(ctx.payload.code, 20, '학생 코드');
  var codes = rosterCodes_(cls.class_id);
  if (codes.indexOf(code) < 0) throw err_('NOT_FOUND', '이 학급 학생이 아닙니다.');
  var since = insightSince_(ctx.payload.weeks);
  var sess = classSessions_(cls.class_id, since), sessIds = {};
  sess.forEach(function (x) { sessIds[x.session_id] = x; });
  var phases = phasesFor_(cls), phLabel = {};
  phases.forEach(function (p) { phLabel[p.key] = p.label; });
  var names = nameMap_();
  var events = [];
  var sig = { G: 0, Y: 0, R: 0 }, tags = {};
  var perSess = {};
  obsOfClass_(cls.class_id, sessIds).forEach(function (o) {
    if (o.student_code !== code || SIGNALS.indexOf(o.signal) < 0) return;
    sig[o.signal]++;
    splitTags_(o.tags).forEach(function (t) { tags[t] = (tags[t] || 0) + 1; });
    var ps = perSess[o.session_id] || (perSess[o.session_id] = { date: String(sessIds[o.session_id].date), G: 0, Y: 0, R: 0 });
    ps[o.signal]++;
    events.push({ type: 'OBS', at: o.created_at, date: seoulDate_(o.created_at), signal: o.signal, phase: phLabel[o.phase] || o.phase, tags: splitTags_(o.tags), memo: o.memo || '',
      support: o.case_status === 'RESOLVED' ? (o.support_method || '지원 완료') : '', by: o.author_role || '' });
  });
  // 활동별 묶음
  var acts = {};
  tbl_('Activities').rows.forEach(function (a) { if (a.class_id === cls.class_id) acts[a.activity_id] = a; });
  var actAgg = {}, selfDay = {}, best = latestItems_(), units = {}, uorder = [];
  tbl_('Attempts').rows.forEach(function (a) {
    if (a.student_code !== code) return;
    if (since && seoulDate_(a.created_at) < since) return;
    var r = best[a.item_id];
    if (!r || r.subject_id !== cls.subject_id) return;
    if (r.type !== 'ESSAY') {
      var k = unitOf_(r);
      if (!units[k]) { units[k] = { unit: k, n: 0, correct: 0 }; uorder.push(k); }
      units[k].n++; if (isTrue_(a.is_correct)) units[k].correct++;
    }
    if (a.activity_id === SELF_ACT) {
      var d = seoulDate_(a.created_at), x = selfDay[d] || (selfDay[d] = { n: 0, correct: 0, at: a.created_at });
      x.n++; if (isTrue_(a.is_correct)) x.correct++;
      if (a.created_at > x.at) x.at = a.created_at;
      return;
    }
    var act = acts[a.activity_id];
    if (!act) return;
    var g = actAgg[a.activity_id] || (actAgg[a.activity_id] = { items: {}, at: a.created_at, hint: 0 });
    var it = g.items[a.item_id] || (g.items[a.item_id] = { n: 0, ok: false, first: false, essay: r.type === 'ESSAY' });
    it.n++;
    if (isTrue_(a.is_correct)) { it.ok = true; if (it.n === 1) it.first = true; }
    if (Number(a.hint_level) > 0) g.hint++;
    if (a.created_at > g.at) g.at = a.created_at;
  });
  Object.keys(actAgg).forEach(function (id) {
    var g = actAgg[id], act = acts[id], ids = parseJson_(act.item_ids_json, []);
    var list = Object.keys(g.items).map(function (k) { return g.items[k]; }).filter(function (x) { return !x.essay; });
    events.push({ type: 'ACT', at: g.at, date: seoulDate_(g.at), activity_id: id, title: act.title, kind: act.kind, total: ids.length,
      done: Object.keys(g.items).length, correct: list.filter(function (x) { return x.ok; }).length, first: list.filter(function (x) { return x.first; }).length,
      graded: list.length, hint: g.hint });
  });
  Object.keys(selfDay).forEach(function (d) {
    events.push({ type: 'SELF', at: selfDay[d].at, date: d, n: selfDay[d].n, correct: selfDay[d].correct });
  });
  tbl_('SelfTests').rows.forEach(function (t) {
    if (t.student_code !== code || t.status !== 'DONE' || t.subject_id !== cls.subject_id) return;
    if (since && seoulDate_(t.finished_at) < since) return;
    var r = parseJson_(t.result_json, {});
    events.push({ type: 'DIAG', at: t.finished_at, date: seoulDate_(t.finished_at), total: r.total || 0, correct: r.correct || 0,
      units: (r.units || []).map(function (u) { return { unit: u.unit, level: u.level }; }) });
  });
  // 다음 차시 약속(교사 메모)에 이 학생 코드가 나온 경우
  tbl_('Comments').rows.forEach(function (c) {
    if (c.class_id !== cls.class_id || c.kind !== 'REFLECTION' || isTrue_(c.voided) || !sessIds[c.session_id]) return;
    if (String(c.body).indexOf(code) < 0) return;
    events.push({ type: 'NOTE', at: c.created_at, date: seoulDate_(c.created_at), body: c.body, by: names[String(c.author_email).toLowerCase()] || '' });
  });
  events.sort(function (a, b) { return a.at < b.at ? 1 : a.at > b.at ? -1 : 0; });
  var ulist = uorder.map(function (k) { var u = units[k]; return { unit: u.unit, n: u.n, correct: u.correct, level: levelOf_(u.correct, u.n) }; });
  var trend = sess.map(function (x) { var p = perSess[x.session_id]; return { date: String(x.date), G: p ? p.G : 0, Y: p ? p.Y : 0, R: p ? p.R : 0 }; });
  return {
    code: code, class: { class_id: cls.class_id, title: cls.title }, since: since,
    signals: sig, tags: Object.keys(tags).map(function (k) { return { tag: k, n: tags[k] }; }).sort(function (a, b) { return b.n - a.n; }),
    units: ulist, trend: trend, events: events.slice(0, 200)
  };
});

// ============================================================ [HOME]

function myClasses_(user) {
  var sm = subjectsMap_(), today = todaySeoul_();
  var classes = tbl_('Classes').rows.filter(function (c) { return c.active !== 'N'; });
  var mem = tbl_('Members').rows.filter(function (m) { return isActiveMember_(m, today); });
  var mine = mem.filter(function (m) { return m.email.toLowerCase() === user.email; });
  var list = [];
  classes.forEach(function (c) {
    var m = findRow_({ rows: mine }, function (x) { return x.class_id === c.class_id; });
    if (!m && user.role !== 'SUPER') return;
    var v = classView_(c, sm);
    v.class_role = m ? m.class_role : '관리';
    if (user.role !== 'STUDENT') {
      v.student_count = mem.filter(function (x) { return x.class_id === c.class_id && x.member_role === 'STUDENT'; }).length;
    }
    delete v.phases;
    list.push(v);
  });
  return list;
}

def_('home', {}, function (ctx) {
  var u = ctx.user;
  var data = { user: { email: u.email, name: u.name, role: u.role, student_code: u.role === 'STUDENT' ? u.student_code : '' }, classes: myClasses_(u) };
  if (u.role === 'STUDENT') data.classes.forEach(function (c) { delete c.layout; });
  if (u.role === 'SUPER') data.pending_count = tbl_('Accounts').rows.filter(function (r) { return r.status === 'PENDING'; }).length;
  var mine = {};
  data.classes.forEach(function (c) { mine[c.class_id] = c; });
  data.notices = tbl_('Notices').rows.filter(function (n) { return mine[n.class_id] && n.active !== 'N'; })
    .sort(function (a, b) { return a.created_at < b.created_at ? 1 : -1; }).slice(0, 5)
    .map(function (n) { return { notice_id: n.notice_id, class_title: mine[n.class_id].title, title: n.title, body: n.body, created_at: n.created_at }; });
  data.today = todaySeoul_();
  if (u.role === 'STUDENT' && u.student_code) {
    var today = data.today, n = 0, c = 0;
    tbl_('Attempts').rows.forEach(function (a) {
      if (a.student_code !== u.student_code || seoulDate_(a.created_at) !== today) return;
      n++; if (isTrue_(a.is_correct)) c++;
    });
    data.self = { today: n, today_correct: c };
    var types = itemTypes_(), myAtt = tbl_('Attempts').rows.filter(function (a) { return a.student_code === u.student_code; });
    data.todo = tbl_('Activities').rows.filter(function (a) { return mine[a.class_id] && actState_(a) === 'OPEN'; }).map(function (a) {
      var ids = parseJson_(a.item_ids_json, []), my = actAttempts_(a.activity_id, myAtt)[u.student_code] || {}, done = 0;
      ids.forEach(function (id) { if (cellOf_(my[id], actMax_(a), types[id]).done) done++; });
      return { activity_id: a.activity_id, title: a.title, kind: a.kind, close_at: a.close_at, class_title: mine[a.class_id].title, done: done, total: ids.length };
    }).filter(function (x) { return x.done < x.total; }).sort(function (x, y) { return (x.close_at || '9') < (y.close_at || '9') ? -1 : 1; });
  } else {
    // 다음 차시 약속: 담당 학급마다 가장 최근에 끝난 수업의 '다음 지원 1가지'
    var lastSess = {};
    tbl_('Sessions').rows.forEach(function (r) {
      if (!mine[r.class_id] || r.status !== 'ENDED') return;
      if (!lastSess[r.class_id] || lastSess[r.class_id].started_at < r.started_at) lastSess[r.class_id] = r;
    });
    var sid = {};
    Object.keys(lastSess).forEach(function (k) { sid[lastSess[k].session_id] = lastSess[k]; });
    data.promises = tbl_('Comments').rows.filter(function (cm) { return sid[cm.session_id] && cm.kind === 'REFLECTION' && !isTrue_(cm.voided); })
      .map(function (cm) {
        var se = sid[cm.session_id];
        return { class_id: se.class_id, class_title: mine[se.class_id].title, date: String(se.date).slice(0, 10), body: cm.body, mine: cm.author_email.toLowerCase() === u.email };
      }).slice(0, 8);
  }
  return data;
});

// ============================================================ [DIAG]

def_('diag', { roles: SUPER, lock: true }, function (ctx) {
  var checks = [];
  function add(name, ok, detail) { checks.push({ name: name, ok: ok, detail: detail }); }
  var ss = ss_();
  var missing = Object.keys(SCHEMA).filter(function (n) { return !ss.getSheetByName(n); });
  add('시트 ' + Object.keys(SCHEMA).length + '개', missing.length === 0, missing.length ? '없음: ' + missing.join(', ') : Object.keys(SCHEMA).length + '개 확인');

  // 저장 왕복: 1/2, -3, =1+1, <img> 가 그대로 돌아오는가 (A9)
  var samples = ['1/2', '-3', '=1+1', '<img src=x onerror=alert(1)>', '+82', '@home', '007', 'TRUE'];
  var t0 = Date.now();
  var cfg = tbl_('Config');
  var start = cfg.sheet.getLastRow() + 1;
  var arr = samples.map(function (s, i) { return [cell_('__diag_' + i), cell_(s), cell_('연결 점검 임시 행')]; });
  cfg.sheet.getRange(start, 1, arr.length, 3).setValues(arr);
  SpreadsheetApp.flush();
  var back = cfg.sheet.getRange(start, 2, arr.length, 1).getValues().map(function (r) { return norm_(r[0]); });
  cfg.sheet.deleteRows(start, arr.length);
  REQ_.t = {}; REQ_.cfg = null;
  var bad = samples.filter(function (s, i) { return back[i] !== s; });
  add('입력 그대로 저장', bad.length === 0, bad.length ? '달라짐: ' + bad.map(function (s) { return s + ' → ' + back[samples.indexOf(s)]; }).join(', ') : samples.length + '개 값 왕복 ' + (Date.now() - t0) + 'ms');

  // 비밀번호 해시 속도
  var iter = configNum_('pw_iterations', 1000);
  t0 = Date.now();
  pwHash_('measure-only', 'salt', iter);
  var ms = Date.now() - t0;
  add('비밀번호 해시', ms < 3000, '반복 ' + iter + '회 = ' + ms + 'ms (권장 200~800ms)');

  // 캐시
  var cache = CacheService.getScriptCache();
  var k = 'diag_' + rand_(6);
  cache.put(k, 'ok', 60);
  add('캐시', cache.get(k) === 'ok', cache.get(k) === 'ok' ? '읽기·쓰기 정상' : '캐시 응답 없음(시트로 계속 동작)');
  cache.remove(k);

  // 토큰 키
  add('토큰 서명 키', !!tokenSecret_(), '준비됨');

  var accts = tbl_('Accounts').rows;
  var supers = accts.filter(function (a) { return a.role === 'SUPER' && (a.status === 'APPROVED' || (!a.status && a.temp_pw)); }).length;
  add('슈퍼관리자', supers > 0, supers + '명');
  add('계정 수', true, '전체 ' + accts.length + ' · 승인 대기 ' + accts.filter(function (a) { return a.status === 'PENDING'; }).length);
  return {
    app: APP.NAME, version: APP.VERSION, schema_version: APP.SCHEMA_VERSION, server_time: nowIso_(),
    timezone: Session.getScriptTimeZone(), checks: checks
  };
});

// ============================================================ [DEMO]
// 시험 모드용 예시 데이터: 이미 여러 차시 수업이 진행된 상태를 만든다.
// 계정(교사 3 · 학생 30) · 학급 2(수학·영어) · 공개 문항 50여 개 · 지난 수업 약 20회(관찰·지원·다음 지원 1가지)
// · 지난 활동 4개와 제출 · 학생별 자율 연습 기록 · 진단 결과(1~2회) · 공지.
// 학생마다 강점·약점 단원이 달라서 진단·추천·현황 화면을 바로 시험해 볼 수 있다. 고정 씨앗이라 매번 같은 모양이 나온다.

var DEMO_DOMAIN = '@demo.link';
var DEMO_CLASS = 'DEMO-C1';
var DEMO_CLASS2 = 'DEMO-C2';

/** 고정 씨앗 난수(mulberry32) */
function prng_(seed) {
  var a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    var t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** [단원, 단계, 선수 개념, 난이도, 유형, 본문, 보기(객관식), 정답, 힌트들, 해설] */
var DEMO_MATH = [
  ['나눗셈', '초3~4', '곱셈구구', 1, 'NUMERIC', '56 ÷ 7 의 값을 구하세요.', null, '8', ['7단 곱셈구구를 떠올려 보세요.', '7 × □ = 56'], '7 × 8 = 56 이므로 56 ÷ 7 = 8'],
  ['나눗셈', '초3~4', '곱셈구구', 1, 'CHOICE', '35 ÷ 5 의 값은?', ['5', '6', '7', '8'], '3', ['5단 곱셈구구'], '5 × 7 = 35'],
  ['나눗셈', '초3~4', '똑같이 나누기', 2, 'NUMERIC', '사탕 24개를 4명에게 똑같이 나누어 주면 한 명은 몇 개를 받나요?', null, '6', ['24를 4묶음으로 나눠 보세요.', '24 ÷ 4'], '24 ÷ 4 = 6(개)'],
  ['분수의 크기', '초3~4', '분수의 뜻', 1, 'CHOICE', '1/2과 크기가 같은 분수는?', ['2/4', '1/3', '2/3', '3/4'], '1', ['분모와 분자에 같은 수를 곱해 보세요.'], '1/2 = (1×2)/(2×2) = 2/4'],
  ['분수의 크기', '초3~4', '단위분수', 2, 'CHOICE', '다음 중 가장 큰 분수는?', ['1/5', '1/3', '1/4', '1/6'], '2', ['분자가 1이면 분모가 작을수록 큽니다.'], '단위분수는 분모가 작을수록 크므로 1/3'],
  ['분수의 크기', '초3~4', '약분', 2, 'NUMERIC', '3/6을 기약분수로 나타내세요.', null, '1/2', ['분모와 분자를 같은 수로 나눠 보세요.', '3으로 나누면?'], '3/6 = 1/2', true],
  ['분수의 크기', '초3~4', '분모가 같은 분수', 1, 'NUMERIC', '2/7과 5/7 중 더 큰 분수를 쓰세요.', null, '5/7', ['분모가 같으면 분자를 비교합니다.'], '분자 5가 더 크므로 5/7'],
  ['분수의 덧셈과 뺄셈', '초5~6', '통분', 2, 'NUMERIC', '1/2 + 1/3 을 계산하세요.', null, '5/6', ['분모를 6으로 통분해 보세요.', '3/6 + 2/6'], '3/6 + 2/6 = 5/6'],
  ['분수의 덧셈과 뺄셈', '초5~6', '통분', 2, 'NUMERIC', '3/4 − 1/2 을 계산하세요.', null, '1/4', ['1/2을 분모 4로 바꾸면?'], '3/4 − 2/4 = 1/4'],
  ['분수의 덧셈과 뺄셈', '초5~6', '통분', 2, 'NUMERIC', '2/3 + 1/6 을 계산하세요.', null, '5/6', ['2/3을 분모 6으로 바꾸면?', '4/6 + 1/6'], '4/6 + 1/6 = 5/6'],
  ['분수의 덧셈과 뺄셈', '초5~6', '분모가 같은 덧셈', 1, 'CHOICE', '1/4 + 1/4 의 값은?', ['1/8', '1/2', '2/16', '1'], '2', ['분모는 그대로, 분자끼리 더합니다.'], '1/4 + 1/4 = 2/4 = 1/2'],
  ['분수의 덧셈과 뺄셈', '초5~6', '약분', 3, 'NUMERIC', '5/6 − 1/3 을 기약분수로 나타내세요.', null, '1/2', ['1/3 = 2/6', '5/6 − 2/6 = 3/6, 약분하면?'], '5/6 − 2/6 = 3/6 = 1/2', true],
  ['소수', '초5~6', '소수의 자리', 1, 'NUMERIC', '0.3 + 0.45 를 계산하세요.', null, '0.75', ['자릿수를 맞춰 세로로 써 보세요.'], '0.30 + 0.45 = 0.75'],
  ['소수', '초5~6', '소수의 곱셈', 2, 'NUMERIC', '1.2 × 3 을 계산하세요.', null, '3.6', ['12 × 3 을 먼저 계산해 보세요.'], '12 × 3 = 36 → 3.6'],
  ['소수', '초5~6', '분수와 소수', 2, 'CHOICE', '0.5와 크기가 같은 분수는?', ['1/5', '1/2', '5/100', '2/5'], '2', ['0.5 = 5/10'], '0.5 = 5/10 = 1/2'],
  ['정수와 유리수의 덧셈', '중등', '수직선', 1, 'NUMERIC', '(+3) + (−5) 를 계산하세요.', null, '-2', ['수직선에서 +3에서 왼쪽으로 5칸 가 보세요.', '절댓값이 큰 쪽의 부호를 따릅니다.'], '부호가 다르면 절댓값의 차 5 − 3 = 2에 절댓값이 큰 쪽 부호(−)'],
  ['정수와 유리수의 덧셈', '중등', '수직선', 1, 'NUMERIC', '(−7) + (+4) 를 계산하세요.', null, '-3', ['−7에서 오른쪽으로 4칸'], '7 − 4 = 3, 부호는 −'],
  ['정수와 유리수의 덧셈', '중등', '부호가 같은 덧셈', 1, 'NUMERIC', '(−3) + (−4) 를 계산하세요.', null, '-7', ['부호가 같으면 절댓값을 더하고 부호는 그대로'], '3 + 4 = 7, 부호는 −'],
  ['정수와 유리수의 덧셈', '중등', '수직선', 2, 'NUMERIC', '(−6) + (+2) 를 계산하세요.', null, '-4', ['절댓값이 큰 수는?'], '6 − 2 = 4, 부호는 −'],
  ['정수와 유리수의 덧셈', '중등', '통분', 3, 'NUMERIC', '(−1/2) + (+1/3) 을 계산하세요.', null, '-1/6', ['분모를 6으로 통분해 보세요.', '(−3/6) + (+2/6)'], '(−3/6) + (+2/6) = −1/6'],
  ['정수와 유리수의 덧셈', '중등', '통분', 2, 'NUMERIC', '(+1/4) + (−3/4) 를 계산하세요.', null, '-1/2|-2/4', ['분모가 같으니 분자끼리'], '(1 − 3)/4 = −2/4 = −1/2'],
  ['정수와 유리수의 덧셈', '중등', '부호', 1, 'CHOICE', '(−2) + (+5) 의 값은?', ['+3', '−3', '+7', '−7'], '1', ['절댓값이 큰 +5의 부호를 따릅니다.'], '5 − 2 = 3, 부호는 +'],
  ['정수와 유리수의 뺄셈', '중등', '덧셈으로 바꾸기', 2, 'NUMERIC', '(+2) − (+5) 를 계산하세요.', null, '-3', ['빼기를 반대 부호의 더하기로 바꿔 보세요.', '(+2) + (−5)'], '(+2) + (−5) = −3'],
  ['정수와 유리수의 뺄셈', '중등', '덧셈으로 바꾸기', 2, 'NUMERIC', '(−4) − (−6) 를 계산하세요.', null, '2', ['−(−6) = +6'], '(−4) + (+6) = 2'],
  ['정수와 유리수의 뺄셈', '중등', '덧셈으로 바꾸기', 2, 'NUMERIC', '(−1) − (+3) 을 계산하세요.', null, '-4', ['(−1) + (−3)'], '(−1) + (−3) = −4'],
  ['정수와 유리수의 뺄셈', '중등', '통분', 3, 'NUMERIC', '(+1/2) − (−1/4) 를 계산하세요.', null, '3/4', ['(+1/2) + (+1/4)', '분모를 4로'], '2/4 + 1/4 = 3/4'],
  ['수직선', '중등', '수직선', 1, 'NUMERIC', '−1과 0의 한가운데 있는 수를 쓰세요.', null, '-1/2|-0.5', ['−1과 0 사이를 반으로 나눠 보세요.'], '−1과 0의 가운데는 −1/2(= −0.5)'],
  ['수직선', '중등', '음수', 1, 'CHOICE', '수직선에서 −3에 대한 설명으로 옳은 것은?', ['0보다 오른쪽에 있다', '0에서 왼쪽으로 3만큼 떨어져 있다', '−2보다 오른쪽에 있다', '+3과 같은 점이다'], '2', ['음수는 0의 어느 쪽에 있나요?'], '−3은 0에서 왼쪽으로 3만큼 떨어진 점'],
  ['수직선', '중등', '수직선', 2, 'NUMERIC', '수직선에서 −2에서 오른쪽으로 5만큼 이동한 점이 나타내는 수는?', null, '3', ['−2 + 5'], '−2 + 5 = 3'],
  ['일차방정식', '중등', '등식의 성질', 1, 'NUMERIC', 'x + 3 = 7 일 때 x의 값은?', null, '4', ['양변에서 3을 빼 보세요.'], 'x = 7 − 3 = 4'],
  ['일차방정식', '중등', '등식의 성질', 2, 'NUMERIC', '2x − 1 = 5 일 때 x의 값은?', null, '3', ['먼저 −1을 이항하면?', '2x = 6'], '2x = 6, x = 3'],
  ['일차방정식', '중등', '이항', 3, 'NUMERIC', '3x + 2 = −7 일 때 x의 값은?', null, '-3', ['+2를 이항하면 부호가 바뀝니다.', '3x = −9'], '3x = −9, x = −3'],
  ['일차방정식', '중등', '등식의 성질', 1, 'CHOICE', 'x − 4 = 2 를 풀 때 가장 먼저 할 일로 알맞은 것은?', ['양변에 4를 더한다', '양변에서 4를 뺀다', '양변에 2를 곱한다', '양변을 4로 나눈다'], '1', ['x 옆의 −4를 없애려면?'], '양변에 4를 더하면 x = 6'],
  ['일차방정식', '중등', '등식의 성질', 2, 'TEXT', '등식의 양변에 같은 수를 더하거나 빼도 등식이 성립한다. 이것을 무엇이라고 하나요?', null, '등식의 성질|등식의성질', ['‘등식의 ○○’'], '등식의 성질']
];
var DEMO_ENG = [
  ['어휘', '초5~6', '', 1, 'CHOICE', 'apple의 뜻으로 알맞은 것은?', ['사과', '바나나', '포도', '딸기'], '1', ['빨갛고 둥근 과일'], 'apple = 사과'],
  ['어휘', '초5~6', '', 1, 'TEXT', '‘학교’를 영어로 쓰세요.', null, 'school', ['s로 시작합니다.'], 'school'],
  ['어휘', '초5~6', '반대말', 2, 'TEXT', 'big의 반대말을 쓰세요.', null, 'small|little', ['크기가 작은'], 'big ↔ small'],
  ['어휘', '초5~6', '', 1, 'CHOICE', 'library의 뜻으로 알맞은 것은?', ['도서관', '병원', '식당', '공원'], '1', ['책을 빌리는 곳'], 'library = 도서관'],
  ['be동사', '초5~6', '주어와 be동사', 1, 'CHOICE', 'She ___ a student.', ['am', 'is', 'are', 'be'], '2', ['She는 3인칭 단수'], 'She is a student.'],
  ['be동사', '초5~6', '주어와 be동사', 1, 'CHOICE', 'They ___ happy.', ['am', 'is', 'are', 'be'], '3', ['They는 복수'], 'They are happy.'],
  ['be동사', '초5~6', '주어와 be동사', 1, 'TEXT', 'I ___ hungry. 빈칸에 알맞은 be동사를 쓰세요.', null, 'am', ['I와 짝인 be동사'], 'I am hungry.'],
  ['일반동사 현재형', '중등', '3인칭 단수', 2, 'CHOICE', 'He ___ soccer every day.', ['play', 'plays', 'playing', 'played'], '2', ['He는 3인칭 단수, 현재'], 'He plays soccer every day.'],
  ['일반동사 현재형', '중등', '3인칭 단수', 2, 'TEXT', 'She (go) to school by bus. 괄호 안의 동사를 알맞은 형태로 쓰세요.', null, 'goes', ['go는 -es를 붙입니다.'], 'She goes to school by bus.'],
  ['일반동사 현재형', '중등', '의문문', 2, 'CHOICE', 'Do you like music? 에 대한 대답으로 알맞은 것은?', ['Yes, I do.', 'Yes, I am.', 'No, I’m not.', 'Yes, you do.'], '1', ['Do로 물으면 do로 답합니다.'], 'Yes, I do.'],
  ['어순', '중등', '부사의 위치', 2, 'CHOICE', '자연스러운 문장은?', ['I like very much pizza.', 'I like pizza very much.', 'Very much I like pizza.', 'Pizza I very much like.'], '2', ['very much는 문장 끝에'], 'I like pizza very much.'],
  ['어순', '중등', '의문문', 2, 'CHOICE', 'Where ___ you live?', ['do', 'does', 'are', 'is'], '1', ['you + 일반동사 의문문'], 'Where do you live?'],
  ['어순', '중등', '인사 표현', 1, 'TEXT', 'Thank you. 에 대한 대답: You’re ______.', null, 'welcome', ['w로 시작'], 'You’re welcome.']
];
var DEMO_UNIT_TAG = { '정수와 유리수의 덧셈': '#부호혼동', '정수와 유리수의 뺄셈': '#부호혼동', '수직선': '#부호혼동', '분수의 덧셈과 뺄셈': '#통분지연',
  '분수의 크기': '#선수개념', '일차방정식': '#이항실수', '어휘': '#어휘모름', 'be동사': '#어순혼동', '일반동사 현재형': '#어순혼동', '어순': '#어순혼동' };
var DEMO_MEMOS = ['수직선 그리며 다시 시도', '짝 설명 듣고 해결', '손을 들까 망설임', '부호 규칙 카드 다시 확인', '예제 따라 하며 스스로 해결', '통분 단계에서 멈춤', '교구로 확인 후 진행', '질문 후 바로 이어서 풂'];
var DEMO_SUPPORT = ['개별 설명', '교구 사용', '짝 활동', '힌트 카드', '예제 다시 보기'];

function demoItems_(rows, subjectId, prefix, author, created) {
  return rows.map(function (d, i) {
    var nn = (i < 9 ? '0' : '') + (i + 1);
    return { item_id: 'DEMO-' + prefix + nn, version: '1', subject_id: subjectId, unit: d[0], prereq: d[2], stage: d[1], difficulty: String(d[3]), type: d[4],
      stem: d[5], image_file_id: '', alt_text: '', choices_json: JSON.stringify(d[6] || []), answer: d[7], require_reduced: d[10] ? 'Y' : 'N',
      hints_json: JSON.stringify(d[8] || []), explanation: d[9] || '', twin_json: '', source: '예시(자체 제작)', status: 'PUBLISHED', author: author, created_at: created };
  });
}

/** 학생의 오답처럼 보이는 응답 */
function demoWrong_(r, rnd) {
  if (r.type === 'CHOICE') {
    var n = parseJson_(r.choices_json, []).length, k;
    do { k = 1 + Math.floor(rnd() * n); } while (String(k) === r.answer);
    return String(k);
  }
  if (r.type === 'NUMERIC') {
    var a = String(r.answer).split('|')[0];
    if (a.charAt(0) === '-') return a.slice(1);              // 부호 혼동
    if (a.indexOf('/') > 0) { var p = a.split('/'); return p[0] + '/' + (Number(p[1]) + 1); }
    return String(Number(a) + (rnd() < 0.5 ? 1 : -1));
  }
  var w = ['sckool', 'big', 'is', 'go', 'welcom', '모르겠음', '등식'];
  return w[Math.floor(rnd() * w.length)];
}
function demoRight_(r) { return r.type === 'CHOICE' ? r.answer : String(r.answer).split('|')[0]; }

def_('seedDemo', { roles: SUPER, lock: true }, function (ctx) {
  if (findRow_(tbl_('Classes'), function (c) { return c.class_id === DEMO_CLASS; })) {
    throw err_('EXISTS', '예시 데이터가 이미 있습니다. 먼저 지운 뒤 다시 만드세요.');
  }
  var testPw = typeof ctx.payload.test_password === 'string' ? ctx.payload.test_password : '';
  if (testPw) validPw_(testPw);
  var rnd = prng_(20260302);
  var now = nowIso_(), today = todaySeoul_();
  function subjectIdFor(name, idx) {
    var s = findRow_(tbl_('Subjects'), function (x) { return x.name === name; });
    if (s) return s.subject_id;
    var id = newId_('SUB');
    addRows_('Subjects', [{ subject_id: id, name: name, stage_labels: '초3~4|초5~6|중등', tags_json: JSON.stringify(DEFAULT_SUBJECTS[idx][2].concat(COMMON_TAGS)), active: 'Y', created_at: now }]);
    return id;
  }
  var mathId = subjectIdFor('수학', 0), engId = subjectIdFor('영어', 2);
  /** n일 전 서울 시각 hh:mm → ISO */
  function at(daysAgo, hh, mm) {
    var d = daysAgoDate_(daysAgo);
    return new Date(d + 'T' + (hh < 10 ? '0' : '') + hh + ':' + (mm < 10 ? '0' : '') + mm + ':00+09:00').toISOString();
  }
  function addSec(iso, sec) { return new Date(new Date(iso).getTime() + sec * 1000).toISOString(); }
  function weekday(daysAgo) { return new Date(daysAgoDate_(daysAgo) + 'T12:00:00+09:00').getUTCDay(); }
  var startDate = daysAgoDate_(70);

  // ---- 학급
  addRows_('Classes', [
    { class_id: DEMO_CLASS, year: String(new Date().getFullYear()), grade: '1', class_no: '1', subject_id: mathId, title: '[예시] 1학년 1반 수학',
      seat_layout_json: JSON.stringify({ cols: 6, rows: 5 }), active: 'Y', created_at: at(70, 9, 0) },
    { class_id: DEMO_CLASS2, year: String(new Date().getFullYear()), grade: '1', class_no: '1', subject_id: engId, title: '[예시] 1학년 1반 영어',
      seat_layout_json: JSON.stringify({ cols: 6, rows: 5 }), active: 'Y', created_at: at(70, 9, 5) }
  ]);

  // ---- 계정 · 구성원
  var existing = {};
  tbl_('Accounts').rows.forEach(function (a) { existing[a.email.toLowerCase()] = 1; if (a.student_code) existing[a.student_code] = 1; });
  var accts = [], mems = [], creds = [], shared = testPw ? makePw_(testPw) : null;
  function acct(email, name, role, loginable) {
    var code = '';
    if (role === 'STUDENT') { do { code = 'S' + rand_(5, 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'); } while (existing[code]); existing[code] = 1; }
    var temp = !shared && loginable ? newTemp_() : '';
    if (!existing[email]) {
      accts.push({ email: email, name: name, role: role, status: 'APPROVED', student_code: code, temp_pw: temp, temp_expires: temp ? tempExpiry_() : '',
        pw_salt: shared ? shared.pw_salt : '', pw_hash: shared ? shared.pw_hash : '',
        created_at: at(70, 9, 0), approved_by: ctx.user.email, approved_at: at(70, 9, 0), fail_count: '0', token_ver: '1', source: 'demo' });
    }
    if (loginable) creds.push({ email: email, name: name, role: role, temp_pw: temp, password: shared ? testPw : '' });
    return code;
  }
  function mem(classId, email, classRole, r, c) {
    mems.push({ member_id: newId_('M'), class_id: classId, email: email, member_role: classRole === '학생' ? 'STUDENT' : 'TEACHER', class_role: classRole,
      seat_row: r ? String(r) : '', seat_col: c ? String(c) : '', start_date: startDate, created_at: at(70, 9, 0) });
  }
  var T1 = 'teacher1' + DEMO_DOMAIN, T2 = 'teacher2' + DEMO_DOMAIN, T3 = 'teacher3' + DEMO_DOMAIN;
  acct(T1, '예시 담당교사', 'TEACHER', true);
  acct(T2, '예시 협력교사', 'TEACHER', true);
  acct(T3, '예시 영어교사', 'TEACHER', true);
  mem(DEMO_CLASS, T1, '담당교사'); mem(DEMO_CLASS, T2, '협력교사');
  mem(DEMO_CLASS2, T3, '담당교사'); mem(DEMO_CLASS2, T2, '협력교사');
  var students = [];
  var mathUnits = ['나눗셈', '분수의 크기', '분수의 덧셈과 뺄셈', '소수', '정수와 유리수의 덧셈', '정수와 유리수의 뺄셈', '수직선', '일차방정식'];
  var engUnits = ['어휘', 'be동사', '일반동사 현재형', '어순'];
  for (var i = 1; i <= 30; i++) {
    var nn = (i < 10 ? '0' : '') + i, email = 'student' + nn + DEMO_DOMAIN;
    var code = acct(email, '예시학생' + nn, 'STUDENT', shared ? true : i <= 3);
    var r0 = Math.floor((i - 1) / 6) + 1, c0 = ((i - 1) % 6) + 1;
    mem(DEMO_CLASS, email, '학생', r0, c0);
    mem(DEMO_CLASS2, email, '학생', r0, ((c0 + 2) % 6) + 1);   // 영어 시간에는 자리가 다르다
    // 학생 특성: 기본 이해도 · 약점 단원 1~2개 · 자율 학습 활발한 정도
    var st = { code: code, email: email, base: 0.42 + 0.46 * rnd(), active: 0.15 + 0.85 * rnd(), weak: {} };
    st.weak[mathUnits[2 + Math.floor(rnd() * 6)]] = 1;
    if (rnd() < 0.5) st.weak[mathUnits[Math.floor(rnd() * mathUnits.length)]] = 1;
    st.weak[engUnits[Math.floor(rnd() * engUnits.length)]] = 1;
    if (i === 1) { st.base = 0.6; st.active = 0.95; st.weak = { '정수와 유리수의 덧셈': 1, '분수의 덧셈과 뺄셈': 1, '어순': 1 }; }
    if (i === 2) { st.base = 0.85; st.active = 0.7; st.weak = { '일차방정식': 1, 'be동사': 1 }; }
    if (i === 3) { st.base = 0.45; st.active = 0.4; st.weak = { '분수의 크기': 1, '정수와 유리수의 뺄셈': 1, '어휘': 1 }; }
    st.weakTag = DEMO_UNIT_TAG[Object.keys(st.weak)[0]] || '#선수개념';
    students.push(st);
  }
  addRows_('Accounts', accts);
  addRows_('Members', mems);
  if (ctx.payload.minimal === true) {   // 계정·학급만(기록 없음) — 빈 학급에서 시작하는 시험용
    audit_(ctx.user.email, 'seedDemo', DEMO_CLASS + ',' + DEMO_CLASS2, 'minimal,accounts=' + accts.length);
    return { class_id: DEMO_CLASS, class_ids: [DEMO_CLASS, DEMO_CLASS2], students: 30, credentials: creds, test_password: !!shared, counts: { classes: 2 } };
  }
  /** 그 시점의 정답 확률: 기본 이해도 + 시간이 지나며 조금씩 오름 − 약점 단원 − 난이도 */
  function pOk(st, r, daysAgo, hint) {
    var p = st.base + (60 - daysAgo) * 0.003 - (st.weak[r.unit] ? 0.3 : 0) - (Number(r.difficulty) - 2) * 0.1 + (hint ? 0.2 * hint : 0);
    return Math.max(0.05, Math.min(0.97, p));
  }

  // ---- 문항(공개 47 + 초안·서술·고친 판 예시)
  var mItems = demoItems_(DEMO_MATH, mathId, 'M', T1, at(65, 16, 0));
  var eItems = demoItems_(DEMO_ENG, engId, 'E', T3, at(65, 16, 30));
  var extra = [
    { item_id: 'DEMO-M90', version: '1', subject_id: mathId, unit: '정수와 유리수의 덧셈', prereq: '수직선', stage: '중등', difficulty: '3', type: 'ESSAY',
      stem: '(−3) + (+5)의 계산 과정을 수직선을 이용해 설명하세요.', image_file_id: '', alt_text: '', choices_json: '[]', answer: '', require_reduced: 'N',
      hints_json: '[]', explanation: '−3에서 오른쪽으로 5칸 이동하면 +2', twin_json: '', source: '예시(자체 제작)', status: 'PUBLISHED', author: T1, created_at: at(60, 16, 0) },
    { item_id: 'DEMO-M91', version: '1', subject_id: mathId, unit: '일차방정식', prereq: '이항', stage: '중등', difficulty: '3', type: 'NUMERIC',
      stem: '5x − 3 = 2x + 9 일 때 x의 값은? (다음 차시용 초안)', image_file_id: '', alt_text: '', choices_json: '[]', answer: '4', require_reduced: 'N',
      hints_json: JSON.stringify(['x가 있는 항을 왼쪽으로']), explanation: '3x = 12, x = 4', twin_json: '', source: '예시(자체 제작)', status: 'DRAFT', author: T2, created_at: at(3, 17, 0) }
  ];
  // 고친 판 예시: 첫 문항은 v1(본문 오타) → v2
  var v1 = JSON.parse(JSON.stringify(mItems[0]));
  v1.stem = '56 ÷ 7 을 구하시오'; v1.status = 'PUBLISHED'; v1.created_at = at(66, 16, 0);
  mItems[0].version = '2';
  addRows_('Items', [v1].concat(mItems, eItems, extra));
  var itemsByUnit = {};
  mItems.concat(eItems).forEach(function (r) { (itemsByUnit[r.subject_id + '|' + r.unit] = itemsByUnit[r.subject_id + '|' + r.unit] || []).push(r); });

  // ---- 지난 수업(수학: 화·목, 영어: 월·수 — 최근 5주) · 관찰 · 다음 지원 1가지
  var obsBase = tbl_('Observations').sheet.getLastRow() + 1;
  var sessions = [], obs = [], comments = [], sessMeta = [];
  var phases = DEFAULT_PHASES;
  var plan = [];
  for (var d = 35; d >= 1; d--) {
    var wd = weekday(d);
    if (wd === 2 || wd === 4) plan.push({ d: d, cls: DEMO_CLASS, sub: mathId, hh: 10, units: mathUnits, teachers: [[T1, '담당교사'], [T2, '협력교사']] });
    if (wd === 1 || wd === 3) plan.push({ d: d, cls: DEMO_CLASS2, sub: engId, hh: 13, units: engUnits, teachers: [[T3, '담당교사'], [T2, '협력교사']] });
  }
  var subjTags = { };
  subjTags[mathId] = DEFAULT_SUBJECTS[0][2].concat(COMMON_TAGS);
  subjTags[engId] = DEFAULT_SUBJECTS[2][2].concat(COMMON_TAGS);
  var seq = { };
  plan.forEach(function (pl) {
    seq[pl.cls] = (seq[pl.cls] || 0) + 1;
    var k = seq[pl.cls];
    var started = at(pl.d, pl.hh, 0), plog = [], off = 0, phOff = [];
    phases.forEach(function (ph) { phOff.push(off); plog.push({ p: ph.key, at: addSec(started, off * 60) }); off += ph.min + Math.floor(rnd() * 3) - 1; });
    phOff.push(off);
    var ended = addSec(started, off * 60);
    var sid = 'DEMO-SE' + (pl.cls === DEMO_CLASS ? 'M' : 'E') + (k < 10 ? '0' : '') + k;
    var unit = pl.units[Math.min(pl.units.length - 1, Math.floor((k - 1) / (pl.cls === DEMO_CLASS ? 1.3 : 2.6)))];
    sessions.push({ session_id: sid, class_id: pl.cls, date: daysAgoDate_(pl.d), period: pl.cls === DEMO_CLASS ? '3' : '5', status: 'ENDED',
      current_phase: 'wrap', phase_log_json: JSON.stringify(plog), started_at: started, ended_at: ended, updated_at: ended,
      obs_from_row: String(obsBase + obs.length), started_by: pl.teachers[0][0], phases_json: JSON.stringify(phases) });
    var reds = [];
    students.forEach(function (st) {
      if (rnd() > 0.62) return;   // 그날 관찰하지 못한 학생도 있다
      var times = rnd() < 0.3 ? 2 : 1;
      for (var t = 0; t < times; t++) {
        var x = rnd(), xp = rnd();
        // 구간: 도입 12% · 개념 38% · 연습 42% · 정리 8% — 연습 구간이 가장 어렵고, 도입·정리는 조금 쉽다
        var phIdx = xp < 0.12 ? 0 : xp < 0.5 ? 1 : xp < 0.92 ? 2 : 3;
        var p = st.base + (35 - pl.d) * 0.004 - (st.weak[unit] ? 0.28 : 0) + [0.08, 0, -0.07, 0.1][phIdx];
        var sig = x < p ? 'G' : x < p + (1 - p) * 0.62 ? 'Y' : 'R';
        var el = phOff[phIdx] * 60 + 20 + Math.floor(rnd() * Math.max(1, (phOff[phIdx + 1] - phOff[phIdx]) * 60 - 40));
        var te = pl.teachers[rnd() < 0.55 ? 0 : 1];
        var tags = [];
        if (sig !== 'G') {
          tags.push(rnd() < 0.7 ? st.weakTag : subjTags[pl.sub][Math.floor(rnd() * subjTags[pl.sub].length)]);
          if (rnd() < 0.2) tags.push('#손들기망설임');
        }
        var created = addSec(started, el);
        var o = { obs_id: newId_('O'), client_event_id: 'demo-' + sid + '-' + obs.length, session_id: sid, class_id: pl.cls, student_code: st.code,
          author_email: te[0], author_role: te[1], kind: 'OBS', signal: sig, tags: tags.filter(function (v, j, a) { return a.indexOf(v) === j; }).join(' '),
          memo: sig !== 'G' && rnd() < 0.35 ? DEMO_MEMOS[Math.floor(rnd() * DEMO_MEMOS.length)] : '', phase: phases[phIdx].key, elapsed_sec: String(el),
          case_status: '', claimed_by: '', resolved_at: '', support_method: '', voided: rnd() < 0.02 ? 'TRUE' : '', created_at: created, updated_at: created };
        if (sig === 'R') {
          var helper = pl.teachers[rnd() < 0.5 ? 0 : 1][0];
          o.case_status = 'RESOLVED'; o.claimed_by = helper; o.resolved_at = addSec(created, 90 + Math.floor(rnd() * 240));
          o.support_method = DEMO_SUPPORT[Math.floor(rnd() * DEMO_SUPPORT.length)]; o.updated_at = o.resolved_at;
          if (!o.voided) reds.push({ code: st.code, tag: tags[0] || '' });
        }
        obs.push(o);
      }
    });
    // 3분 마무리: 교사별 '다음 지원 1가지'
    pl.teachers.forEach(function (te, ti) {
      if (ti === 1 && rnd() < 0.4) return;
      var red = reds.length ? reds[(ti * 3 + Math.floor(rnd() * reds.length)) % reds.length] : null;
      var body = ti === 0
        ? (red ? red.code + ' ' + (red.tag || '') + ' — 다음 차시 도입에서 ' + unit + ' 핵심 카드로 먼저 확인' : unit + ' 연습 구간에서 짝 설명 시간을 2분 더 두기')
        : (red ? red.code + ' 옆자리에서 연습 구간 첫 문제를 함께 시작(' + (red.tag || '선수 개념') + ')' : '연습 구간에 교구 바구니를 미리 배치');
      comments.push({ comment_id: newId_('CM'), class_id: pl.cls, obs_id: '', session_id: sid, kind: 'REFLECTION', author_email: te[0], body: body,
        done: '', voided: '', created_at: addSec(ended, 60 + ti * 30) });
    });
    sessMeta.push({ sid: sid, cls: pl.cls, d: pl.d, unit: unit, sub: pl.sub });
  });
  addRows_('Sessions', sessions);
  addRows_('Observations', obs);
  addRows_('Comments', comments);

  // ---- 지난 활동(수학 4개) · 제출
  var attempts = [], aSeq = 0;
  function attempt(st, r, actId, classId, isoAt, ok, hint, no, response) {
    aSeq++;
    attempts.push({ attempt_id: 'DEMO-AT' + aSeq, client_event_id: 'demo-at-' + aSeq, activity_id: actId, class_id: classId, student_code: st.code,
      item_id: r.item_id, item_version: r.version, variant_json: '', attempt_no: String(no || 1), response: response !== undefined ? response : (ok ? demoRight_(r) : demoWrong_(r, rnd)),
      is_correct: ok ? 'TRUE' : 'FALSE', review_status: 'AUTO', feedback: '', hint_level: String(hint || 0),
      error_tag: !ok && rnd() < 0.5 ? (st.weak[r.unit] ? st.weakTag : '') : '', seconds: String(20 + Math.floor(rnd() * 160)), sim_summary_json: '', created_at: isoAt });
  }
  var mathSess = sessMeta.filter(function (m) { return m.cls === DEMO_CLASS; });
  var acts = [];
  [[2, 'CARD', '선수 카드: 분수 복습'], [5, 'PRACTICE', '연습: 정수의 덧셈 계단'], [8, 'EXIT', '출구 확인: 정수의 덧셈'], [mathSess.length - 1, 'EXIT', '출구 확인: 정수의 뺄셈']].forEach(function (a, ai) {
    var m = mathSess[Math.min(a[0], mathSess.length - 1)];
    if (!m) return;
    var pool = itemsByUnit[mathId + '|' + (ai === 0 ? '분수의 크기' : ai === 3 ? '정수와 유리수의 뺄셈' : '정수와 유리수의 덧셈')] || [];
    var its = pool.slice(0, a[1] === 'EXIT' ? 2 : 3);
    var actId = 'DEMO-A' + (ai + 1);
    acts.push({ activity_id: actId, class_id: DEMO_CLASS, title: a[2], kind: a[1], item_ids_json: JSON.stringify(its.map(function (r) { return r.item_id; })),
      open_at: at(m.d, 10, 30), close_at: at(m.d, 10, 45), retry_max: '2', status: 'CLOSED', created_by: T1, created_at: at(m.d + 1, 17, 0) });
    students.forEach(function (st) {
      if (rnd() < 0.1) return;
      its.forEach(function (r, ri) {
        var ok = rnd() < pOk(st, r, m.d, 0);
        attempt(st, r, actId, DEMO_CLASS, at(m.d, 10, 32 + ri * 3), ok, 0, 1);
        if (!ok && rnd() < 0.7) attempt(st, r, actId, DEMO_CLASS, at(m.d, 10, 34 + ri * 3), rnd() < pOk(st, r, m.d, 1), 1, 2);
      });
    });
  });
  // 지금 열려 있는 활동(학생이 바로 풀어 볼 수 있음) — student01은 아직 제출하지 않은 상태로 둔다
  var engSess = sessMeta.filter(function (m) { return m.cls === DEMO_CLASS2; });
  function openAct(id, classId, title, kind, its, createdDays, closeDays, status, rate) {
    acts.push({ activity_id: id, class_id: classId, title: title, kind: kind, item_ids_json: JSON.stringify(its.map(function (r) { return r.item_id; })),
      open_at: status === 'DRAFT' ? '' : at(createdDays, 8, 0), close_at: status === 'DRAFT' ? '' : (closeDays < 0 ? at(-closeDays, 23, 0) : addSec(now, closeDays * 86400)),
      retry_max: kind === 'EXIT' ? '1' : '2', status: closeDays < 0 ? 'CLOSED' : status, created_by: classId === DEMO_CLASS ? T1 : T3, created_at: at(createdDays + 1, 17, 0) });
    if (status === 'DRAFT') return;
    students.forEach(function (st, si) {
      if (si === 0 || rnd() > rate) return;
      its.forEach(function (r, ri) {
        var tAt = at(Math.max(1, createdDays - (rnd() < 0.5 ? 0 : 1)), 16 + Math.floor(rnd() * 4), 5 + ri * 4);
        if (r.type === 'ESSAY') {
          aSeq++;
          var done = rnd() < 0.4;
          attempts.push({ attempt_id: 'DEMO-AT' + aSeq, client_event_id: 'demo-at-' + aSeq, activity_id: id, class_id: classId, student_code: st.code,
            item_id: r.item_id, item_version: r.version, variant_json: '', attempt_no: '1',
            response: rnd() < 0.5 ? '−3에서 오른쪽으로 5칸 가면 +2가 됩니다.' : '수직선에서 −3을 찍고 5만큼 오른쪽으로 이동하면 2',
            is_correct: done ? 'TRUE' : '', review_status: done ? 'DONE' : 'PENDING', feedback: done ? '이동 방향을 잘 설명했어요.' : '', hint_level: '0', error_tag: '',
            seconds: String(60 + Math.floor(rnd() * 200)), sim_summary_json: '', created_at: tAt });
          return;
        }
        var hint = !NO_HINT_KINDS[kind] && r.hints_json !== '[]' && rnd() < 0.3 ? 1 : 0;
        var d0 = Math.max(0, createdDays - 1);
        var ok = rnd() < pOk(st, r, d0, hint);
        attempt(st, r, id, classId, tAt, ok, hint, 1);
        if (!ok && rnd() < 0.75) attempt(st, r, id, classId, addSec(tAt, 120), rnd() < pOk(st, r, d0, hint + 1), NO_HINT_KINDS[kind] ? 0 : hint + 1, 2);
      });
    });
  }
  var mBy = function (u) { return itemsByUnit[mathId + '|' + u] || []; }, eBy = function (u) { return itemsByUnit[engId + '|' + u] || []; };
  openAct('DEMO-A5', DEMO_CLASS, '연습: 일차방정식 계단', 'PRACTICE', mBy('일차방정식').slice(0, 3), 2, 5, 'OPEN', 0.6);
  openAct('DEMO-A6', DEMO_CLASS, '자유: 수직선으로 설명하기(서술)', 'FREE', [extra[0]], 3, 4, 'OPEN', 0.5);
  openAct('DEMO-A7', DEMO_CLASS, '출구 확인: 수직선 2문항', 'EXIT', mBy('수직선').slice(0, 2), 1, 1, 'OPEN', 0.45);
  openAct('DEMO-A8', DEMO_CLASS, '월 확인(12월) — 준비 중', 'MONTHLY', mBy('정수와 유리수의 덧셈').slice(0, 3).concat(mBy('일차방정식').slice(0, 2)), 0, 7, 'DRAFT', 0);
  openAct('DEMO-A9', DEMO_CLASS2, '연습: be동사', 'PRACTICE', eBy('be동사'), engSess.length ? Math.min(20, engSess[2] ? engSess[2].d : 10) : 10, -(engSess[3] ? engSess[3].d : 8), 'CLOSED', 0.85);
  openAct('DEMO-A10', DEMO_CLASS2, '출구 확인: 일반동사 현재형', 'EXIT', eBy('일반동사 현재형').slice(0, 2), 1, 3, 'OPEN', 0.5);
  addRows_('Activities', acts);

  // ---- 학생 자율 연습(최근 4주) — 수업에서 배운 단원까지, 틀리면 힌트 보고 다시 풀기도 한다
  students.forEach(function (st, si) {
    var tries = {};
    for (var d = 28; d >= 1; d--) {
      if (rnd() > st.active * 0.55) continue;
      var n = 3 + Math.floor(rnd() * 6), hh = 16 + Math.floor(rnd() * 5);
      var learned = mathSess.filter(function (m) { return m.d >= d; }).map(function (m) { return m.unit; });
      for (var j = 0; j < n; j++) {
        var eng = rnd() < 0.3;
        var units = eng ? engUnits : mathUnits.filter(function (u, ui) { return ui < 4 || learned.indexOf(u) >= 0; });
        var unit = st.weak[units[0]] && rnd() < 0.3 ? units[0] : units[Math.floor(rnd() * units.length)];
        if (rnd() < 0.35) { var wk = Object.keys(st.weak).filter(function (u) { return units.indexOf(u) >= 0; }); if (wk.length) unit = wk[0]; }
        var pool = itemsByUnit[(eng ? engId : mathId) + '|' + unit];
        if (!pool || !pool.length) continue;
        var r = pool[Math.floor(rnd() * pool.length)];
        var hint = r.hints_json !== '[]' && rnd() < 0.25 ? 1 : 0;
        var ok = rnd() < pOk(st, r, d, hint);
        tries[r.item_id] = (tries[r.item_id] || 0) + 1;
        var t0 = at(d, hh, 5 + j * 4);
        attempt(st, r, SELF_ACT, eng ? DEMO_CLASS2 : DEMO_CLASS, t0, ok, hint, tries[r.item_id]);
        if (!ok && rnd() < 0.55) {
          tries[r.item_id]++;
          var h2 = Math.min(parseJson_(r.hints_json, []).length, hint + 1);
          attempt(st, r, SELF_ACT, eng ? DEMO_CLASS2 : DEMO_CLASS, addSec(t0, 100), rnd() < pOk(st, r, d, h2), h2, tries[r.item_id]);
        }
      }
    }
    void si;
  });

  // ---- 진단: 수학 1회차(약 4주 전, 거의 모두) · 2회차(지난주, 절반 남짓) · 영어(약 2주 전, 절반)
  var tests = [], mPool = mItems.concat([]), ePool = eItems.concat([]);
  var stagesM = ['초3~4', '초5~6', '중등'];
  function diag(st, sub, pool, classId, daysAgo, hh, n) {
    var picked = pickDiagItems_(pool, stagesM, rnd);
    var tid = 'DEMO-T' + (tests.length + 1);
    var start = at(daysAgo, hh, 10), entries = [];
    picked.forEach(function (r, i) {
      var ok = rnd() < pOk(st, r, daysAgo, 0) - 0.05;
      entries.push({ r: r, correct: ok });
      aSeq++;
      attempts.push({ attempt_id: 'DEMO-AT' + aSeq, client_event_id: tid + ':' + i, activity_id: tid, class_id: classId, student_code: st.code,
        item_id: r.item_id, item_version: r.version, variant_json: '', attempt_no: '1', response: ok ? demoRight_(r) : demoWrong_(r, rnd),
        is_correct: ok ? 'TRUE' : 'FALSE', review_status: 'AUTO', feedback: '', hint_level: '0', error_tag: '',
        seconds: String(30 + Math.floor(rnd() * 120)), sim_summary_json: '', created_at: addSec(start, 60 * (i + 1)) });
    });
    var fin = addSec(start, 60 * (picked.length + 1));
    tests.push({ test_id: tid, student_code: st.code, subject_id: sub, class_id: classId, kind: 'DIAG',
      item_refs_json: JSON.stringify(picked.map(function (r) { return { id: r.item_id, v: r.version }; })), status: 'DONE', started_at: start, finished_at: fin,
      result_json: JSON.stringify(diagResult_(entries, stagesM)) });
    void n;
  }
  students.forEach(function (st, si) {
    if (si === 0 || rnd() < 0.9) diag(st, mathId, mPool, DEMO_CLASS, 26 + Math.floor(rnd() * 3), 19, 1);
    if (si !== 0 && (si === 1 || rnd() < 0.55)) diag(st, mathId, mPool, DEMO_CLASS, 4 + Math.floor(rnd() * 4), 20, 2);
    if (si !== 0 && rnd() < 0.5) diag(st, engId, ePool, DEMO_CLASS2, 10 + Math.floor(rnd() * 5), 19, 1);
  });
  attempts.sort(byCreated_);
  addRows_('Attempts', attempts);
  addRows_('SelfTests', tests);

  // ---- 공지
  addRows_('Notices', [
    { notice_id: newId_('N'), class_id: DEMO_CLASS, title: '스스로 학습 안내', body: '‘스스로’ 메뉴에서 연습 문제와 나의 진단을 할 수 있어요. 진단은 성적에 들어가지 않습니다.', created_by: T1, created_at: at(20, 8, 30), active: 'Y' },
    { notice_id: newId_('N'), class_id: DEMO_CLASS, title: '다음 주 출구 확인', body: '정수와 유리수의 뺄셈을 2문항 확인합니다. 틀려도 다시 도전할 수 있어요.', created_by: T1, created_at: at(2, 8, 30), active: 'Y' },
    { notice_id: newId_('N'), class_id: DEMO_CLASS2, title: '영어 단어 카드', body: '이번 주 어휘 카드는 교실 뒤 게시판에 있어요.', created_by: T3, created_at: at(6, 8, 40), active: 'Y' }
  ]);
  CacheService.getScriptCache().remove('obsgen');
  audit_(ctx.user.email, 'seedDemo', DEMO_CLASS + ',' + DEMO_CLASS2,
    'accounts=' + accts.length + ',items=' + (mItems.length + eItems.length + extra.length + 1) + ',sessions=' + sessions.length + ',obs=' + obs.length + ',attempts=' + attempts.length + ',tests=' + tests.length);
  return {
    class_id: DEMO_CLASS, class_ids: [DEMO_CLASS, DEMO_CLASS2], students: 30, credentials: creds, test_password: !!shared,
    counts: { classes: 2, items: mItems.length + eItems.length + extra.length + 1, sessions: sessions.length, observations: obs.length,
      activities: acts.length, attempts: attempts.length, diagnoses: tests.length, reflections: comments.length }
  };
});

def_('clearDemo', { roles: SUPER, lock: true }, function (ctx) {
  var isDemoEmail = function (e) { return String(e || '').toLowerCase().slice(-DEMO_DOMAIN.length) === DEMO_DOMAIN; };
  var isDemoClass = function (c) { return String(c || '').indexOf('DEMO-') === 0; };
  var n = 0;
  n += keepRows_('Accounts', function (r) { return !isDemoEmail(r.email); });
  n += keepRows_('Members', function (r) { return !isDemoEmail(r.email) && !isDemoClass(r.class_id); });
  n += keepRows_('Classes', function (r) { return !isDemoClass(r.class_id); });
  n += keepRows_('Items', function (r) { return String(r.item_id || '').indexOf('DEMO-') !== 0; });
  ['Activities', 'Attempts', 'Sessions', 'Observations', 'Comments', 'Notices', 'SelfTests'].forEach(function (name) {
    n += keepRows_(name, function (r) { return !isDemoClass(r.class_id); });
  });
  CacheService.getScriptCache().remove('obsgen');   // 관찰 위치가 바뀌었으므로 세션 캐시 전체 무효화
  for (var i = 1; i <= 30; i++) dropAcctCache_('student' + (i < 10 ? '0' : '') + i + DEMO_DOMAIN);
  ['teacher1', 'teacher2', 'teacher3'].forEach(function (t) { dropAcctCache_(t + DEMO_DOMAIN); });
  audit_(ctx.user.email, 'clearDemo', DEMO_CLASS, 'rows=' + n);
  return { removed: n };
});

// ============================================================ [MENU]

function onOpen() {
  try {
    SpreadsheetApp.getUi().createMenu('LINK 관리')
      .addItem('초기 설정', 'setup')
      .addItem('임시 비밀번호 발급', 'menuResetTemp')
      .addItem('연결 점검', 'menuDiag')
      .addItem('백업 사본 만들기', 'menuBackup')
      .addToUi();
  } catch (e) {}
}

function ui_() { try { return SpreadsheetApp.getUi(); } catch (e) { return null; } }
function say_(msg) {
  var ui = ui_();
  if (ui) { try { ui.alert(msg); return; } catch (e) {} }
  Logger.log(msg);
}

/** 최초 1회 실행. 다시 실행해도 데이터는 그대로다. */
function setup() {
  REQ_ = { t: {}, cfg: null };
  CacheService.getScriptCache().remove(schemaCacheKey_());
  ensureSchema_(true);
  tokenSecret_();
  var email = '';
  try { email = String(Session.getEffectiveUser().getEmail() || '').toLowerCase(); } catch (e) {}
  if (!email) {
    say_('계정 이메일을 읽지 못했습니다.\nAccounts 시트 2행에 본인 이메일, 이름, role=SUPER 를 적고 temp_pw 칸에 임시 비밀번호를 직접 입력하세요.');
    return;
  }
  var t = tbl_('Accounts');
  var row = findRow_(t, function (r) { return r.email.toLowerCase() === email; });
  var msg;
  if (!row) {
    var temp = newTemp_();
    addRows_('Accounts', [{ email: email, name: '슈퍼관리자', role: 'SUPER', status: 'APPROVED', temp_pw: temp, temp_expires: '',
      created_at: nowIso_(), approved_by: 'setup', approved_at: nowIso_(), fail_count: '0', token_ver: '1', source: 'setup' }]);
    msg = '초기 설정 완료\n\n슈퍼관리자: ' + email + '\n임시 비밀번호: ' + temp + '\n(Accounts 시트 temp_pw 칸에도 있습니다)\n\n다음: 배포 → 새 배포 → 웹 앱';
  } else {
    if (row.role !== 'SUPER' || row.status !== 'APPROVED') updRow_('Accounts', row, { role: 'SUPER', status: 'APPROVED' });
    if (!row.pw_hash && !row.temp_pw) {
      var r2 = issueTemp_(email, 'setup');
      updRow_('Accounts', row, { temp_expires: '' });
      msg = '초기 설정 확인 완료\n슈퍼관리자 임시 비밀번호: ' + r2.temp_pw;
    } else {
      msg = '초기 설정 확인 완료 — 시트와 열을 점검했고 기존 데이터는 그대로입니다.';
    }
  }
  dropAcctCache_(email);
  say_(msg);
}

function menuResetTemp() {
  var ui = ui_();
  if (!ui) return;
  var r = ui.prompt('임시 비밀번호 발급', '계정 이메일을 입력하세요.', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  REQ_ = { t: {}, cfg: null };
  try {
    var out = withLock_(function () { return issueTemp_(String(r.getResponseText()).trim().toLowerCase(), 'sheet-menu'); });
    ui.alert('임시 비밀번호: ' + out.temp_pw + '\n유효: ' + Utilities.formatDate(new Date(out.expires), APP.TZ, 'yyyy-MM-dd HH:mm') + '까지\n로그인하면 새 비밀번호를 설정합니다.');
  } catch (e) {
    ui.alert(e.userMessage || String(e.message || e));
  }
}

function menuDiag() {
  REQ_ = { t: {}, cfg: null };
  ensureSchema_(false);
  var res = withLock_(function () { return ACTIONS['diag'].fn({ user: { email: 'sheet-menu', role: 'SUPER' }, payload: {} }); });
  say_(res.checks.map(function (c) { return (c.ok ? '✔ ' : '✖ ') + c.name + ' — ' + c.detail; }).join('\n'));
}

function menuBackup() {
  REQ_ = { t: {}, cfg: null };
  var res = ACTIONS['backup'].fn({ user: { email: 'sheet-menu', role: 'SUPER' }, payload: {} });
  say_('백업 사본을 만들었습니다: ' + res.name + '\n같은 Drive(내 드라이브)에 있습니다. 공유하지 마세요.');
}
