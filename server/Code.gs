/**
 * 모두의 이음(LINK) LMS — Apps Script 서버
 * 납품 1차: 시트 자동 생성 · 계정(가입/승인/임시 비밀번호) · 과목/학급/구성원 · 연결 점검 · 예시 데이터 · 백업
 *
 * 사용법
 *   1) 구글 시트 → 확장 프로그램 → Apps Script → 이 파일 전체를 Code.gs에 붙여넣기
 *   2) 함수 목록에서 setup 선택 → 실행 → 권한 승인
 *   3) 배포 → 새 배포 → 웹 앱 (실행: 나 / 액세스: 모든 사용자) → URL(/exec) 전달
 *
 * 구역: [CORE] [SCHEMA] [TABLE] [AUTH] [ADMIN] [CLASS] [COCKPIT] [ITEMS] [HOME] [DIAG] [DEMO] [MENU]
 */

// ============================================================ [CORE]

var APP = {
  NAME: '모두의 이음',
  VERSION: '2.0.0',
  SCHEMA_VERSION: 2,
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
  AuditLog: ['log_id', 'ts', 'email', 'action', 'target', 'result']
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
  data.notices = [];
  data.today = todaySeoul_();
  return data;
});

// ============================================================ [DIAG]

def_('diag', { roles: SUPER, lock: true }, function (ctx) {
  var checks = [];
  function add(name, ok, detail) { checks.push({ name: name, ok: ok, detail: detail }); }
  var ss = ss_();
  var missing = Object.keys(SCHEMA).filter(function (n) { return !ss.getSheetByName(n); });
  add('시트 14개', missing.length === 0, missing.length ? '없음: ' + missing.join(', ') : Object.keys(SCHEMA).length + '개 확인');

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

var DEMO_DOMAIN = '@demo.link';
var DEMO_CLASS = 'DEMO-C1';

def_('seedDemo', { roles: SUPER, lock: true }, function (ctx) {
  if (findRow_(tbl_('Classes'), function (c) { return c.class_id === DEMO_CLASS; })) {
    throw err_('EXISTS', '예시 데이터가 이미 있습니다. 먼저 지운 뒤 다시 만드세요.');
  }
  var subj = findRow_(tbl_('Subjects'), function (s) { return s.name === '수학'; });
  var subjectId;
  if (subj) subjectId = subj.subject_id;
  else {
    subjectId = newId_('SUB');
    addRows_('Subjects', [{ subject_id: subjectId, name: '수학', stage_labels: '초3~4|초5~6|중등', tags_json: JSON.stringify(DEFAULT_SUBJECTS[0][2].concat(COMMON_TAGS)), active: 'Y', created_at: nowIso_() }]);
  }
  addRows_('Classes', [{ class_id: DEMO_CLASS, year: String(new Date().getFullYear()), grade: '1', class_no: '1', subject_id: subjectId,
    title: '[예시] 1학년 1반 수학', seat_layout_json: JSON.stringify({ cols: 6, rows: 5 }), active: 'Y', created_at: nowIso_() }]);
  var existing = {};
  tbl_('Accounts').rows.forEach(function (a) { existing[a.email.toLowerCase()] = 1; if (a.student_code) existing[a.student_code] = 1; });
  var accts = [], mems = [], creds = [];
  var today = todaySeoul_(), now = nowIso_();
  function acct(email, name, role, withTemp) {
    var code = '';
    if (role === 'STUDENT') { do { code = 'S' + rand_(5, 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'); } while (existing[code]); existing[code] = 1; }
    var temp = withTemp ? newTemp_() : '';
    if (!existing[email]) {
      accts.push({ email: email, name: name, role: role, status: 'APPROVED', student_code: code, temp_pw: temp, temp_expires: temp ? tempExpiry_() : '',
        created_at: now, approved_by: ctx.user.email, approved_at: now, fail_count: '0', token_ver: '1', source: 'demo' });
    }
    if (temp) creds.push({ email: email, name: name, role: role, temp_pw: temp });
  }
  acct('teacher1' + DEMO_DOMAIN, '예시 담당교사', 'TEACHER', true);
  acct('teacher2' + DEMO_DOMAIN, '예시 협력교사', 'TEACHER', true);
  mems.push({ member_id: newId_('M'), class_id: DEMO_CLASS, email: 'teacher1' + DEMO_DOMAIN, member_role: 'TEACHER', class_role: '담당교사', start_date: today, created_at: now });
  mems.push({ member_id: newId_('M'), class_id: DEMO_CLASS, email: 'teacher2' + DEMO_DOMAIN, member_role: 'TEACHER', class_role: '협력교사', start_date: today, created_at: now });
  for (var i = 1; i <= 30; i++) {
    var nn = (i < 10 ? '0' : '') + i;
    var email = 'student' + nn + DEMO_DOMAIN;
    acct(email, '예시학생' + nn, 'STUDENT', i === 1);
    mems.push({ member_id: newId_('M'), class_id: DEMO_CLASS, email: email, member_role: 'STUDENT', class_role: '학생',
      seat_row: String(Math.floor((i - 1) / 6) + 1), seat_col: String(((i - 1) % 6) + 1), start_date: today, created_at: now });
  }
  addRows_('Accounts', accts);
  addRows_('Members', mems);
  audit_(ctx.user.email, 'seedDemo', DEMO_CLASS, 'accounts=' + accts.length);
  return { class_id: DEMO_CLASS, students: 30, credentials: creds };
});

def_('clearDemo', { roles: SUPER, lock: true }, function (ctx) {
  var isDemoEmail = function (e) { return String(e || '').toLowerCase().slice(-DEMO_DOMAIN.length) === DEMO_DOMAIN; };
  var isDemoClass = function (c) { return String(c || '').indexOf('DEMO-') === 0; };
  var n = 0;
  n += keepRows_('Accounts', function (r) { return !isDemoEmail(r.email); });
  n += keepRows_('Members', function (r) { return !isDemoEmail(r.email) && !isDemoClass(r.class_id); });
  n += keepRows_('Classes', function (r) { return !isDemoClass(r.class_id); });
  ['Activities', 'Attempts', 'Sessions', 'Observations', 'Comments', 'Notices'].forEach(function (name) {
    n += keepRows_(name, function (r) { return !isDemoClass(r.class_id); });
  });
  CacheService.getScriptCache().remove('obsgen');   // 관찰 위치가 바뀌었으므로 세션 캐시 전체 무효화
  for (var i = 1; i <= 30; i++) dropAcctCache_('student' + (i < 10 ? '0' : '') + i + DEMO_DOMAIN);
  dropAcctCache_('teacher1' + DEMO_DOMAIN); dropAcctCache_('teacher2' + DEMO_DOMAIN);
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
