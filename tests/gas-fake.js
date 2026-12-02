// 가짜 Apps Script 환경: SpreadsheetApp · CacheService · LockService · PropertiesService · Utilities 등
// 실제 시트처럼 문자열을 해석한다: '로 시작하면 글자, =로 시작하면 수식, 숫자·날짜처럼 보이면 변환.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

function toBuf(v, charset) {
  if (typeof v === 'string') return Buffer.from(v, 'utf8');
  if (Array.isArray(v)) return Buffer.from(v.map((b) => b & 0xff));
  if (Buffer.isBuffer(v)) return v;
  throw new Error('bad bytes');
}
function toSigned(buf) { return Array.from(buf).map((b) => (b > 127 ? b - 256 : b)); }

// 시트가 사용자 입력을 해석하는 방식(단순화)
function interpret(v) {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v !== 'string') return v;
  if (v[0] === "'") return v.slice(1);
  if (v[0] === '=') return { formula: v };            // 수식으로 해석됨
  if (/^[+-]?\d+(\.\d+)?$/.test(v.trim())) return Number(v);
  if (/^\d{1,2}\/\d{1,2}$/.test(v)) return new Date(2026, Number(v.split('/')[0]) - 1, Number(v.split('/')[1]));
  if (/^\d{4}-\d{2}-\d{2}/.test(v)) { const d = new Date(v); if (!isNaN(d)) return d; }
  if (/^(true|false)$/i.test(v)) return v.toLowerCase() === 'true';
  return v;
}
function readBack(v) {
  if (v && typeof v === 'object' && v.formula) {
    // 아주 단순한 수식 평가: =1+1 → 2
    try { return Function('return (' + v.formula.slice(1) + ')')(); } catch (e) { return '#ERROR!'; }
  }
  return v;
}

class Range {
  constructor(sheet, r, c, nr, nc) { Object.assign(this, { sheet, r, c, nr, nc }); }
  getValues() {
    const out = [];
    for (let i = 0; i < this.nr; i++) {
      const row = [];
      for (let j = 0; j < this.nc; j++) {
        const rr = this.sheet.data[this.r - 1 + i];
        const v = rr ? rr[this.c - 1 + j] : undefined;
        row.push(v === undefined ? '' : readBack(v));
      }
      out.push(row);
    }
    return out;
  }
  getValue() { return this.getValues()[0][0]; }
  setValues(vals) {
    if (vals.length !== this.nr || vals.some((r) => r.length !== this.nc)) throw new Error('setValues dimension mismatch');
    this.sheet.ss.env.calls.setValues++;
    for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) this.sheet.put(this.r + i, this.c + j, interpret(vals[i][j]));
    return this;
  }
  setValue(v) { this.sheet.ss.env.calls.setValue++; this.sheet.put(this.r, this.c, interpret(v)); return this; }
  clearContent() { for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) this.sheet.put(this.r + i, this.c + j, ''); return this; }
  setFontWeight() { return this; }
  setBackground() { return this; }
  setNumberFormat() { return this; }
  setDataValidation() { return this; }
}

class Sheet {
  constructor(ss, name) { this.ss = ss; this.name = name; this.data = []; }
  getName() { return this.name; }
  put(r, c, v) {
    while (this.data.length < r) this.data.push([]);
    const row = this.data[r - 1];
    while (row.length < c) row.push('');
    row[c - 1] = v;
  }
  getLastRow() {
    for (let i = this.data.length - 1; i >= 0; i--) if (this.data[i].some((v) => v !== '' && v !== undefined)) return i + 1;
    return 0;
  }
  getLastColumn() {
    let m = 0;
    this.data.forEach((r) => { for (let j = r.length - 1; j >= 0; j--) if (r[j] !== '' && r[j] !== undefined) { m = Math.max(m, j + 1); break; } });
    return m;
  }
  getMaxRows() { return Math.max(1000, this.data.length); }
  getRange(r, c, nr, nc) { return new Range(this, r, c, nr || 1, nc || 1); }
  getDataRange() { return new Range(this, 1, 1, Math.max(this.getLastRow(), 1), Math.max(this.getLastColumn(), 1)); }
  setFrozenRows() {}
  deleteRows(start, n) { this.data.splice(start - 1, n); }
}

class Spreadsheet {
  constructor(env, name) { this.env = env; this.name = name; this.sheets = [new Sheet(this, 'Sheet1')]; this.id = 'SS-' + crypto.randomBytes(4).toString('hex'); }
  getSheetByName(n) { return this.sheets.find((s) => s.name === n) || null; }
  insertSheet(n) { const s = new Sheet(this, n); this.sheets.push(s); return s; }
  getSheets() { return this.sheets.slice(); }
  deleteSheet(s) { this.sheets = this.sheets.filter((x) => x !== s); }
  getName() { return this.name; }
  getId() { return this.id; }
  getUrl() { return 'https://docs.google.com/spreadsheets/d/' + this.id; }
  copy(name) {
    const c = new Spreadsheet(this.env, name);
    c.sheets = this.sheets.map((s) => { const n = new Sheet(c, s.name); n.data = JSON.parse(JSON.stringify(s.data)); return n; });
    this.env.copies.push(c);
    return c;
  }
}

function makeCache(env) {
  const store = new Map();
  return {
    get(k) { if (env.cacheDisabled) return null; const e = store.get(k); if (!e) return null; if (e.exp < env.now()) { store.delete(k); return null; } return e.v; },
    put(k, v, sec) {
      if (k.length > 250) throw new Error('cache key too long');
      if (String(v).length > 100 * 1024) throw new Error('cache value too large');
      store.set(k, { v: String(v), exp: env.now() + (sec || 600) * 1000 });
    },
    remove(k) { store.delete(k); },
    clear() { store.clear(); },
    _store: store
  };
}

function createEnv(opts = {}) {
  const env = {
    calls: { setValues: 0, setValue: 0, props: 0 },
    copies: [],
    offset: 0,
    now() { return Date.now() + env.offset; },
    cacheDisabled: false,
    logs: []
  };
  const ss = new Spreadsheet(env, '모두의 이음 DB');
  env.ss = ss;
  const props = {};
  const cache = makeCache(env);
  env.cache = cache;
  let lockHeld = false;
  const RealDate = Date;
  class FakeDate extends RealDate {
    constructor(...a) { if (a.length === 0) super(env.now()); else super(...a); }
    static now() { return env.now(); }
  }
  const sandbox = {
    console: { log: (...a) => env.logs.push(a.join(' ')), error: (...a) => env.logs.push('ERR ' + a.join(' ')) },
    Date: FakeDate,
    Logger: { log: (m) => env.logs.push(String(m)) },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      flush: () => {},
      getUi: () => { throw new Error('Cannot call SpreadsheetApp.getUi() from this context.'); },
      newDataValidation: () => {
        const b = { requireValueInList: () => b, setAllowInvalid: () => b, build: () => ({}) };
        return b;
      }
    },
    CacheService: { getScriptCache: () => cache },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => { if (lockHeld && opts.strictLock) return false; lockHeld = true; return true; },
        waitLock: () => { lockHeld = true; },
        releaseLock: () => { lockHeld = false; }
      })
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => { env.calls.props++; return k in props ? props[k] : null; },
        setProperty: (k, v) => { env.calls.props++; props[k] = String(v); }
      })
    },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'sha256' },
      Charset: { UTF_8: 'utf8' },
      computeDigest: (alg, v) => toSigned(crypto.createHash(alg).update(toBuf(v)).digest()),
      computeHmacSha256Signature: (v, k) => toSigned(crypto.createHmac('sha256', toBuf(k)).update(toBuf(v)).digest()),
      base64Encode: (v) => toBuf(v).toString('base64'),
      base64EncodeWebSafe: (v) => toBuf(v).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
      base64DecodeWebSafe: (s) => toSigned(Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')),
      newBlob: (bytes) => ({ getDataAsString: () => toBuf(bytes).toString('utf8') }),
      getUuid: () => crypto.randomUUID(),
      formatDate: (d, tz, fmt) => {
        const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
          .formatToParts(d).reduce((m, p) => { m[p.type] = p.value; return m; }, {});
        return fmt.replace(/'T'/g, 'T').replace('yyyy', parts.year).replace('MM', parts.month).replace('dd', parts.day)
          .replace('HH', parts.hour).replace('mm', parts.minute).replace('ss', parts.second);
      },
      sleep: () => {}
    },
    Session: {
      getEffectiveUser: () => ({ getEmail: () => (opts.ownerEmail === undefined ? 'owner@gmail.com' : opts.ownerEmail) }),
      getScriptTimeZone: () => 'Asia/Seoul'
    },
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput: (s) => ({ content: s, setMimeType() { return this; }, getContent() { return s; } })
    }
  };
  vm.createContext(sandbox);
  const code = fs.readFileSync(path.join(__dirname, '..', 'server', 'Code.gs'), 'utf8');
  vm.runInContext(code, sandbox, { filename: 'Code.gs' });
  env.ctx = sandbox;
  env.props = props;
  env.call = (action, payload, token) => {
    // 실제 웹 앱처럼 JSON 문자열을 거쳐 왕복
    const body = JSON.stringify({ action, payload: payload || {}, token, requestId: 'r' + Math.random() });
    const out = sandbox.doPost({ postData: { contents: body } });
    return JSON.parse(out.getContent());
  };
  env.sheetRows = (name) => {
    const sh = ss.getSheetByName(name);
    const vals = sh.getDataRange().getValues();
    const h = vals[0];
    return vals.slice(1).filter((r) => r.some((v) => v !== '')).map((r) => Object.fromEntries(h.map((k, i) => [k, r[i]])));
  };
  env.setCell = (name, rowPred, col, value) => {
    // 사용자가 시트에 직접 입력하는 것처럼(접두 없이) 기록
    const sh = ss.getSheetByName(name);
    const vals = sh.getDataRange().getValues();
    const h = vals[0];
    const ci = h.indexOf(col);
    for (let i = 1; i < vals.length; i++) {
      const o = Object.fromEntries(h.map((k, j) => [k, vals[i][j]]));
      if (rowPred(o)) { sh.put(i + 1, ci + 1, interpret(value)); return true; }
    }
    return false;
  };
  env.appendRaw = (name, obj) => {
    const sh = ss.getSheetByName(name);
    const h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    const r = sh.getLastRow() + 1;
    h.forEach((k, i) => { if (obj[k] !== undefined) sh.put(r, i + 1, interpret(String(obj[k]))); });
  };
  return env;
}

module.exports = { createEnv, interpret };
