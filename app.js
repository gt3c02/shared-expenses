/**
 * Shared Expenses UI. The only identifier in this file is the public OAuth client id.
 * Sheet ids, tokens, and email addresses stay in localStorage.
 */
import * as C from './core.js';
import * as S from './statement.js';

const CLIENT_ID = '941128245277-h2mc6ae7cpe0ese9s7j3cgpsgmnt996b.apps.googleusercontent.com';
const SCOPES = 'https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/drive.file openid email';
const PDFJS_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
const PDFJS_SRI = 'sha384-/1qUCSGwTur9vjf/z9lmu/eCUYbpOTgSjmpbMQZ1/CtX2v/WcAIKqRv+U1DUCG6e';
const PDFJS_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
const TESS_URL = 'https://cdnjs.cloudflare.com/ajax/libs/tesseract.js/5.1.0/tesseract.min.js';
const TESS_SRI = 'sha384-1zP4ZOtlk2FXAOiUArpMuWf7INJJKe/ROfYFAVSeUa11DEfXdKWGiPI3dVma2Gt0';
const HEIC_URL = 'https://cdn.jsdelivr.net/npm/heic2any@0.0.4/dist/heic2any.min.js';
const HEIC_SRI = 'sha384-OTofQ0MEeiSgh62havBcemCIK0gqj809wX6UA0uPISNMRnR6NZyCdGzX3SbLrgwL';
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
const DRIVE = 'https://www.googleapis.com/drive/v3';
const USERINFO = 'https://www.googleapis.com/oauth2/v3/userinfo';
const LS = {
  token: 'se.token',
  sheet: 'se.sheetId',
  me: 'se.person',
  cache: 'se.cache',
  outbox: 'se.outbox',
  lastCategory: 'se.lastCategory'
};
const PALETTE = ['#c4652d', '#2f6f4e', '#d0891f', '#3d6b99', '#8b4d6b', '#6b705c', '#b85c38', '#4c6e8a', '#a98467', '#7d8f69', '#8a5a44', '#3f6f62'];

const state = {
  screen: 'signin',
  view: 'expenses',
  panel: null,
  data: null,
  preview: false,
  loading: false,
  offline: !navigator.onLine,
  needAuth: false,
  sessionEnding: false,
  notice: null,
  month: C.todayISO().slice(0, 7),
  filters: { q: '', month: '', category: '', tag: '', person: '', type: '', account: '' },
  editingId: '',
  draft: null,
  createdShareError: '',
  saving: false
};

let charts = [];

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sheetId = () => localStorage.getItem(LS.sheet) || '';
const currentMe = () => {
  const v = localStorage.getItem(LS.me);
  return v === 'A' || v === 'B' ? v : '';
};
const baseOf = data => (data && data.settings && data.settings.base_currency) || 'GBP';
const meName = data => C.personName(data.settings, currentMe() || 'A');

function shown() {
  if (!state.data) return null;
  if (state.preview) return state.data;
  return C.applyOutbox(state.data, readOutbox());
}

function toast(msg) {
  let el = document.querySelector('.toast');
  if (!el) {
    el = document.createElement('div');
    el.className = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), 2600);
}

class NeedAuth extends Error {
  constructor() { super('Google session expired'); this.needAuth = true; }
}
class OfflineError extends Error {
  constructor() { super('You are offline'); this.offline = true; }
}

const Auth = {
  client: null,
  pending: null,
  record() { try { return JSON.parse(localStorage.getItem(LS.token) || 'null'); } catch { return null; } },
  saved() { return C.readToken(this.record(), Date.now()); },
  email() { const r = this.record(); return r && r.email ? String(r.email) : ''; },
  write(rec) { if (rec) localStorage.setItem(LS.token, JSON.stringify(rec)); else localStorage.removeItem(LS.token); },
  clear() { clearTimeout(this._warn); clearTimeout(this._exp); this.write(null); state.sessionEnding = false; },
  invalidate() { clearTimeout(this._warn); clearTimeout(this._exp); this.write(C.clearToken(this.record(), true)); state.sessionEnding = false; },
  loadGis() {
    if (globalThis.google?.accounts?.oauth2) return Promise.resolve();
    if (this._gis) return this._gis;
    this._gis = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => { this._gis = null; reject(new Error('Could not load Google sign-in. Check your connection.')); };
      document.head.appendChild(s);
    });
    return this._gis;
  },
  async init() {
    await this.loadGis();
    if (this.client) return;
    const google = globalThis.google;
    this.client = google.accounts.oauth2.initTokenClient({
      client_id: CLIENT_ID,
      scope: SCOPES,
      callback: (response) => {
        const pending = this.pending;
        this.pending = null;
        if (response.error) { pending?.reject(new Error(response.error_description || response.error)); return; }
        const email = this._prompt === 'select_account' ? '' : this.email();
        const rec = C.saveToken(response, Date.now(), email);
        this.write(rec);
        this.schedule();
        pending?.resolve(response.access_token);
        this.rememberEmail(rec.access_token);
      },
      error_callback: (err) => {
        const pending = this.pending;
        this.pending = null;
        pending?.reject(new Error(err && err.type === 'popup_closed' ? 'Sign-in window closed' : ((err && err.message) || 'Sign-in failed')));
      }
    });
  },
  async rememberEmail(expected) {
    try {
      const info = await api(USERINFO);
      const email = String(info.email || '').trim();
      const cur = this.record();
      if (!email || !cur || cur.access_token !== expected || cur.email === email) return;
      this.write({ ...cur, email });
    } catch { /* the access token is still usable */ }
  },
  request(prompt = '', useHint = true) {
    this._prompt = prompt || '';
    const login = useHint && prompt !== 'select_account' ? this.email() : '';
    const go = () => new Promise((resolve, reject) => {
      this.pending = { resolve, reject };
      const opts = { prompt: prompt || '' };
      if (login) opts.login_hint = login;
      this.client.requestAccessToken(opts);
    });
    return this.client ? go() : this.init().then(go);
  },
  schedule() {
    clearTimeout(this._warn);
    clearTimeout(this._exp);
    const rec = this.record();
    const exp = rec && Number(rec.exp);
    if (!exp) return;
    const now = Date.now();
    this._warn = setTimeout(() => this.syncWarning(), Math.max(0, exp - now - C.TOKEN_WARN_MS));
    if (exp > now) this._exp = setTimeout(() => this.syncWarning(), exp - now + 50);
  },
  syncWarning() {
    const rec = this.record();
    const now = Date.now();
    if (rec && Number(rec.exp) && now >= Number(rec.exp)) {
      this.invalidate();
      state.needAuth = true;
      if (state.panel) toast('Session ended. Tap Continue when you finish.');
      else render();
      return;
    }
    const warn = C.tokenWarning(rec, now);
    if (warn !== !!state.sessionEnding) {
      state.sessionEnding = warn;
      if (!state.panel) render();
      else if (warn) toast('Session ending, tap to stay signed in');
    }
  },
  signOut() {
    const rec = this.record();
    const token = rec && (rec.access_token || rec.token);
    const google = globalThis.google;
    if (token && google?.accounts?.oauth2) google.accounts.oauth2.revoke(token, () => {});
    this.clear();
  }
};

function a1(tab, range) {
  const name = `'${String(tab).replace(/'/g, "''")}'`;
  return range ? `${name}!${range}` : name;
}
function colLetter(n) {
  let s = '';
  let i = n;
  while (i > 0) {
    const m = (i - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    i = Math.floor((i - 1) / 26);
  }
  return s;
}

async function api(url, opts = {}) {
  const token = Auth.saved();
  if (!token) throw new NeedAuth();
  let res;
  try {
    res = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: 'Bearer ' + token } });
  } catch {
    throw new OfflineError();
  }
  if (res.status === 401) { Auth.invalidate(); state.needAuth = true; throw new NeedAuth(); }
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try { const body = await res.json(); msg = body.error?.message || msg; } catch { /* keep the status line */ }
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  if (res.status === 204) return {};
  return res.json();
}

async function ensureShape(id) {
  const meta = await api(`${SHEETS}/${id}?fields=sheets.properties`);
  const titles = new Set((meta.sheets || []).map(s => s.properties.title));
  const missing = C.TABS.filter(t => !titles.has(t.name));
  if (!missing.length) return;
  await api(`${SHEETS}/${id}:batchUpdate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      requests: missing.map(t => ({ addSheet: { properties: { title: t.name, gridProperties: { frozenRowCount: 1 } } } }))
    })
  });
}

async function repairHeaders(id, raw) {
  const data = [];
  for (const tab of C.TABS) {
    const values = raw[tab.name] || [];
    const header = (values[0] || []).slice();
    const blank = !header.some(cell => String(cell ?? '').trim());
    if (blank) {
      data.push({ range: a1(tab.name, 'A1'), values: [tab.headers] });
      raw[tab.name] = [tab.headers.slice(), ...values.slice(1)];
      continue;
    }
    const have = new Set(header.map(C.canonicalHeader));
    const missing = tab.headers.filter(h => !have.has(h));
    if (missing.length) {
      const next = header.concat(missing);
      data.push({ range: a1(tab.name, 'A1'), values: [next] });
      raw[tab.name] = [next, ...values.slice(1)];
    }
  }
  if (!data.length) return;
  await api(`${SHEETS}/${id}/values:batchUpdate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ valueInputOption: 'RAW', data })
  });
}

async function readAll(id) {
  await ensureShape(id);
  const ranges = C.TABS.map(t => 'ranges=' + encodeURIComponent(a1(t.name, 'A1:AZ'))).join('&');
  const body = await api(`${SHEETS}/${id}/values:batchGet?${ranges}&valueRenderOption=UNFORMATTED_VALUE&majorDimension=ROWS`);
  const raw = {};
  C.TABS.forEach((t, i) => { raw[t.name] = (body.valueRanges && body.valueRanges[i] && body.valueRanges[i].values) || []; });
  await repairHeaders(id, raw);
  return raw;
}

async function readTab(id, name) {
  const body = await api(`${SHEETS}/${id}/values/${encodeURIComponent(a1(name, 'A1:AZ'))}?valueRenderOption=UNFORMATTED_VALUE&majorDimension=ROWS`);
  return body.values || [];
}

async function appendRows(id, name, rows) {
  if (!rows.length) return;
  await api(`${SHEETS}/${id}/values/${encodeURIComponent(a1(name, 'A1'))}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ values: rows })
  });
}

async function putRow(id, name, rowNumber, row) {
  const end = colLetter(Math.max(row.length, 1));
  await api(`${SHEETS}/${id}/values/${encodeURIComponent(a1(name, `A${rowNumber}:${end}${rowNumber}`))}?valueInputOption=RAW`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ values: [row] })
  });
}

async function deleteSheetRow(id, title, rowNumber) {
  const meta = await api(`${SHEETS}/${id}?fields=sheets.properties`);
  const sheet = (meta.sheets || []).find(s => s.properties.title === title);
  if (!sheet) throw new Error('That tab is missing from the sheet.');
  await api(`${SHEETS}/${id}:batchUpdate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      requests: [{ deleteDimension: { range: { sheetId: sheet.properties.sheetId, dimension: 'ROWS', startIndex: rowNumber - 1, endIndex: rowNumber } } }]
    })
  });
}

async function createSpreadsheet(setup) {
  const file = await api(`${DRIVE}/files?fields=id,name`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Shared Expenses', mimeType: 'application/vnd.google-apps.spreadsheet' })
  });
  const id = file.id;
  const meta = await api(`${SHEETS}/${id}?fields=sheets.properties`);
  const firstId = meta.sheets && meta.sheets[0] ? meta.sheets[0].properties.sheetId : 0;
  const requests = C.TABS.map((tab, index) => index === 0
    ? { updateSheetProperties: { properties: { sheetId: firstId, title: tab.name, gridProperties: { frozenRowCount: 1 } }, fields: 'title,gridProperties.frozenRowCount' } }
    : { addSheet: { properties: { title: tab.name, gridProperties: { frozenRowCount: 1 } } } });
  await api(`${SHEETS}/${id}:batchUpdate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requests })
  });
  const data = C.TABS.map(tab => {
    const rows = [tab.headers];
    if (tab.key === 'categories') C.SEED_CATEGORIES.forEach(c => rows.push([c.name, c.emoji, c.kind, 'FALSE']));
    if (tab.key === 'settings') {
      rows.push(['name_a', setup.nameA], ['name_b', setup.nameB], ['base_currency', setup.currency], ['schema_version', String(C.SCHEMA_VERSION)], ['accounts', S.formatAccountList(S.DEFAULT_ACCOUNTS)]);
    }
    return { range: a1(tab.name, 'A1'), values: rows };
  });
  await api(`${SHEETS}/${id}/values:batchUpdate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ valueInputOption: 'RAW', data })
  });
  return id;
}

async function shareSheet(id, email) {
  await api(`${DRIVE}/files/${encodeURIComponent(id)}/permissions?sendNotificationEmail=true&fields=id`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'user', role: 'writer', emailAddress: email })
  });
}

async function fetchRate(date, from, to) {
  if (!from || from === to) return 1;
  const urls = [
    `https://api.frankfurter.app/${encodeURIComponent(date)}?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    `https://api.frankfurter.dev/v1/${encodeURIComponent(date)}?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
  ];
  for (const url of urls) {
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const body = await res.json();
      const rate = body && body.rates && body.rates[to];
      if (Number(rate) > 0) return C.roundRate(rate);
    } catch { /* try the next host, then ask for a manual rate */ }
  }
  return null;
}

function saveCache(id, raw) {
  try { localStorage.setItem(LS.cache, JSON.stringify({ sheetId: id, raw, savedAt: Date.now() })); } catch { /* cache is optional */ }
}
function loadCache(id) {
  try {
    const cached = JSON.parse(localStorage.getItem(LS.cache) || 'null');
    if (!cached || cached.sheetId !== id || !cached.raw) return null;
    return C.parseWorkbook(cached.raw);
  } catch { return null; }
}
function readOutbox() {
  try { return JSON.parse(localStorage.getItem(LS.outbox) || '[]'); } catch { return []; }
}
function writeOutbox(items) { localStorage.setItem(LS.outbox, JSON.stringify(items)); }
function queue(tab, item) {
  const box = readOutbox().filter(op => !(op.tab === tab && op.item && op.item.id === item.id));
  box.push({ tab, item });
  writeOutbox(box);
}
function dropQueued(id) { writeOutbox(readOutbox().filter(op => !op.item || op.item.id !== id)); }
function upsertLocal(listName, item) {
  const list = state.data[listName];
  const index = list.findIndex(row => row.id === item.id);
  if (index >= 0) list[index] = item;
  else list.push(item);
}

async function writeExpense(expense) {
  const id = sheetId();
  const values = await readTab(id, 'Expenses');
  const header = values[0] && values[0].length ? values[0] : C.tabByKey('expenses').headers;
  const existing = C.parseTab(values, 'expenses');
  if (expense.source_ref && existing.some(row => row.source_ref === expense.source_ref && row.id !== expense.id)) {
    throw new Error('That reference is already in the sheet, so it was not added again.');
  }
  const rowNum = C.findRowById(values, expense.id);
  if (rowNum < 0) {
    await appendRows(id, 'Expenses', [C.objectToRow(expense, header, 'expenses')]);
    return;
  }
  const remote = C.rowToObject(values[rowNum - 1], header, 'expenses');
  if (!C.shouldWrite(remote.updated_at, expense.updated_at)) {
    const err = new Error('Kept the newer version already in the sheet.');
    err.conflict = true;
    throw err;
  }
  await putRow(id, 'Expenses', rowNum, C.mergeRow(values[rowNum - 1], header, expense, 'expenses'));
}

async function writeSettlement(settlement) {
  const id = sheetId();
  const values = await readTab(id, 'Settlements');
  const header = values[0] && values[0].length ? values[0] : C.tabByKey('settlements').headers;
  const rowNum = C.findRowById(values, settlement.id);
  if (rowNum < 0) {
    await appendRows(id, 'Settlements', [C.objectToRow(settlement, header, 'settlements')]);
    return;
  }
  await putRow(id, 'Settlements', rowNum, C.mergeRow(values[rowNum - 1], header, settlement, 'settlements'));
}

async function persistExpense(expense) {
  if (state.preview || !navigator.onLine) {
    upsertLocal('expenses', expense);
    if (!state.preview) { queue('expenses', expense); state.offline = true; }
    return;
  }
  try {
    await writeExpense(expense);
    dropQueued(expense.id);
    upsertLocal('expenses', expense);
  } catch (err) {
    if (err.offline) { upsertLocal('expenses', expense); queue('expenses', expense); state.offline = true; return; }
    throw err;
  }
}

async function persistSettlement(settlement) {
  if (state.preview || !navigator.onLine) {
    upsertLocal('settlements', settlement);
    if (!state.preview) { queue('settlements', settlement); state.offline = true; }
    return;
  }
  try {
    await writeSettlement(settlement);
    dropQueued(settlement.id);
    upsertLocal('settlements', settlement);
  } catch (err) {
    if (err.offline) { upsertLocal('settlements', settlement); queue('settlements', settlement); state.offline = true; return; }
    throw err;
  }
}

async function flushOutbox() {
  if (state.preview) return;
  const box = readOutbox();
  const left = [];
  for (let i = 0; i < box.length; i++) {
    const op = box[i];
    try {
      if (op.tab === 'settlements') await writeSettlement(op.item);
      else await writeExpense(op.item);
    } catch (err) {
      if (err.conflict) continue;
      if (err.needAuth || err.offline) { left.push(...box.slice(i)); break; }
      left.push(op);
      state.notice = { err: true, text: err.message || 'A saved change could not sync.' };
    }
  }
  writeOutbox(left);
}

async function syncRecurring(id, data) {
  const today = C.todayISO();
  const base = baseOf(data);
  const wanted = [];
  for (const rule of data.recurring) {
    if (!C.isActiveRule(rule)) continue;
    const currency = String(rule.currency || base).toUpperCase();
    if (currency === base) continue;
    for (const date of C.occurrenceDates(rule, today)) {
      if ((data.expenses || []).some(row => row.recurring_id === rule.id && row.date === date)) continue;
      wanted.push([currency, date]);
    }
  }
  const rates = new Map();
  await Promise.all(wanted.map(async ([currency, date]) => {
    const key = `${currency}|${date}`;
    if (rates.has(key)) return;
    rates.set(key, await fetchRate(date, currency, base));
  }));
  const rateFor = (currency, date) => (String(currency).toUpperCase() === base ? 1 : rates.get(`${currency}|${date}`));
  if (state.preview) {
    const plan = C.generateRecurring(data.recurring, data.expenses, today, { baseCurrency: base, createdBy: meName(data), rateFor });
    data.expenses.push(...plan.expenses);
    for (const update of plan.ruleUpdates) {
      const rule = data.recurring.find(row => row.id === update.id);
      if (rule) rule.last_generated = update.last_generated;
    }
    return false;
  }
  const values = await readTab(id, 'Expenses');
  const header = values[0] && values[0].length ? values[0] : C.tabByKey('expenses').headers;
  const existing = C.parseTab(values, 'expenses');
  const plan = C.generateRecurring(data.recurring, existing, today, { baseCurrency: base, createdBy: meName(data), rateFor });
  if (plan.expenses.length) await appendRows(id, 'Expenses', plan.expenses.map(row => C.objectToRow(row, header, 'expenses')));
  if (plan.ruleUpdates.length) {
    const recValues = await readTab(id, 'Recurring');
    const recHeader = recValues[0] && recValues[0].length ? recValues[0] : C.tabByKey('recurring').headers;
    for (const update of plan.ruleUpdates) {
      const rowNum = C.findRowById(recValues, update.id);
      if (rowNum < 0) continue;
      const merged = C.mergeRow(recValues[rowNum - 1], recHeader, { last_generated: update.last_generated }, 'recurring');
      await putRow(id, 'Recurring', rowNum, merged);
      const local = recValues[rowNum - 1];
      recValues[rowNum - 1] = merged.length ? merged : local;
    }
  }
  return plan.expenses.length > 0 || plan.ruleUpdates.length > 0;
}

function joinLink(id) {
  const url = new URL(location.href);
  url.search = '';
  url.hash = 'join=' + id;
  if (url.pathname.endsWith('/index.html')) url.pathname = url.pathname.slice(0, -'index.html'.length);
  return url.toString();
}

function consumeJoin() {
  const params = new URLSearchParams(location.hash.replace(/^#/, ''));
  const id = C.parseSheetId(params.get('join') || '');
  if (!id) return;
  localStorage.setItem(LS.sheet, id);
  if (!localStorage.getItem(LS.me)) localStorage.setItem(LS.me, 'B');
  const url = new URL(location.href);
  url.hash = '';
  history.replaceState(null, '', url.pathname + url.search);
}

async function refresh(manual) {
  if (state.preview) { render(); return; }
  const id = sheetId();
  if (!id) { state.screen = 'setup'; render(); return; }
  if (!Auth.saved()) {
    state.needAuth = true;
    state.screen = state.data ? 'app' : 'signin';
    render();
    return;
  }
  state.loading = true;
  state.needAuth = false;
  if (!state.panel) render();
  try {
    await flushOutbox();
    let raw = await readAll(id);
    let data = C.parseWorkbook(raw);
    const wrote = await syncRecurring(id, data);
    if (wrote) raw = await readAll(id);
    saveCache(id, raw);
    state.data = C.parseWorkbook(raw);
    state.screen = 'app';
    state.offline = !navigator.onLine;
    if (manual) state.notice = { text: 'Up to date' };
  } catch (err) {
    if (err.needAuth) {
      state.needAuth = true;
      if (!state.data) state.screen = 'signin';
    } else if (err.offline) {
      state.offline = true;
      if (!state.notice) state.notice = { text: 'You are offline. Showing the saved copy.' };
    } else if (!state.data) {
      state.screen = 'setup';
      state.notice = { err: true, text: friendlySheetError(err) };
    } else {
      state.notice = { err: true, text: friendlySheetError(err) };
    }
  } finally {
    state.loading = false;
    render();
  }
}

function friendlySheetError(err) {
  const msg = err && err.message ? err.message : 'Could not open the sheet.';
  if (/403|404|not found|permission/i.test(msg)) return 'This Google account cannot open the sheet. Ask your partner to share it, and make sure this Gmail is a test user.';
  return msg;
}

function signIn(prompt, useHint) {
  Auth.request(prompt, useHint).then(async () => {
    state.needAuth = false;
    state.sessionEnding = false;
    state.notice = null;
    if (sheetId()) await refresh(false);
    else { state.screen = 'setup'; render(); }
  }).catch(err => {
    state.notice = { err: true, text: err.message || 'Sign-in failed' };
    render();
  });
}

function clearLocal() {
  const keys = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key && key.startsWith('se.')) keys.push(key);
  }
  keys.forEach(key => localStorage.removeItem(key));
}

function signOut() {
  if (!confirm('Sign out and forget the sheet on this phone?')) return;
  Auth.signOut();
  clearInterval(state._poll);
  clearLocal();
  state.data = null;
  state.preview = false;
  state.panel = null;
  state.needAuth = false;
  state.sessionEnding = false;
  state.screen = 'signin';
  state.notice = null;
  render();
}

function enterPreview() {
  const today = C.todayISO();
  const month = today.slice(0, 7);
  const settings = { name_a: 'Alex', name_b: 'Sam', base_currency: 'GBP', schema_version: '1', _extra: [] };
  const expenses = [];
  const add = partial => {
    const built = C.buildExpense({ currency: 'GBP', paid_by: 'A', type: 'shared', splitMode: 'equal', created_by: 'Alex', ...partial }, settings);
    if (built.ok) expenses.push(built.expense);
  };
  for (let i = 1; i <= 8; i++) {
    const m = C.addMonths(month, -i);
    add({ amount: 50 + i * 4, description: 'Weekly shop', merchant: 'Tesco', category: 'Groceries', date: `${m}-12`, paid_by: i % 2 ? 'B' : 'A', account: 'Chase', tags: 'weekly' });
    add({ amount: 14 + i, description: 'Travel card', category: 'Transport', date: `${m}-18`, type: 'personal', owner: i % 2 ? 'A' : 'B', account: 'Nationwide' });
  }
  add({ amount: 62.4, description: 'Weekly shop', merchant: 'Tesco', category: 'Groceries', date: C.addDays(today, -2), paid_by: 'B', account: 'Chase', tags: 'weekly' });
  add({ amount: 3.4, description: 'Flat white', merchant: 'Monmouth', category: 'Coffee', date: C.addDays(today, -1), type: 'personal', owner: 'A', account: 'Cash', tags: 'treat' });
  add({ amount: 48, description: 'Dinner', merchant: 'Padella', category: 'Eating Out', date: today, splitMode: 'custom', customBy: 'percent', customValue: 60, tags: 'date night' });
  add({ amount: 20, description: 'Book', merchant: 'Bookshop', category: 'Shopping', date: C.addDays(today, -6), currency: 'USD', fxRate: '0.79', account: 'Amex' });
  const settlement = C.buildSettlement({ amount: 80, date: C.addDays(today, -12), from: 'B', note: 'Bank transfer', created_by: 'Sam' }, settings);
  const data = {
    expenses,
    settlements: settlement.ok ? [settlement.settlement] : [],
    recurring: [{
      id: 'sample-rent', description: 'Rent', amount: 900, currency: 'GBP', category: 'Rent/Mortgage', tags: 'home',
      type: 'shared', owner: '', paid_by: 'A', split_mode: 'equal', share_a_pct: null, frequency: 'monthly', day: 1,
      start_date: `${C.addMonths(month, -6)}-01`, end_date: '', active: true, last_generated: ''
    }],
    budgets: [
      { id: 'b-groceries', month: '*', category: 'Groceries', scope: 'shared', amount_base: 250 },
      { id: 'b-eat', month: month, category: 'Eating Out', scope: 'shared', amount_base: 80 },
      { id: 'b-coffee', month: '*', category: 'Coffee', scope: 'A', amount_base: 20 }
    ],
    categories: C.SEED_CATEGORIES.map(c => ({ ...c })),
    settings,
    pending: samplePending(today)
  };
  C.generateRecurring(data.recurring, data.expenses, today, { baseCurrency: 'GBP', createdBy: 'Alex' }).expenses.forEach(row => data.expenses.push(row));
  state.preview = true;
  state.data = data;
  state.screen = 'app';
  state.panel = null;
  state.needAuth = false;
  localStorage.setItem(LS.me, 'A');
  state.month = month;
  render();
}

function destroyCharts() {
  for (const chart of charts) { try { chart.destroy(); } catch { /* canvas already gone */ } }
  charts = [];
}

function chartTheme() {
  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  return { text: dark ? '#f6efe6' : '#241c14', grid: dark ? '#3a3128' : '#eadfce' };
}

function monthShort(ym) {
  const [y, m] = String(ym).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' });
}
function dayLabel(iso) {
  const today = C.todayISO();
  if (iso === today) return 'Today';
  if (iso === C.addDays(today, -1)) return 'Yesterday';
  const [y, m, d] = String(iso || '').split('-').map(Number);
  if (!y) return 'No date';
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}
function emojiFor(categories, name) {
  const found = (categories || []).find(c => c.name === name);
  return found && found.emoji ? found.emoji : '📦';
}
function pendingIds() {
  if (state.preview) return new Set();
  return new Set(readOutbox().map(op => op.item && op.item.id).filter(Boolean));
}

function render() {
  if (keypadState.input && !keypadState.input.isConnected) closeKeypad();
  destroyCharts();
  const root = document.getElementById('app');
  if (state.screen === 'signin') root.innerHTML = signInHTML();
  else if (state.screen === 'setup') root.innerHTML = setupHTML();
  else root.innerHTML = shellHTML();
  requestAnimationFrame(() => {
    drawCharts();
    const form = document.getElementById('expense-form');
    if (!form) return;
    updateSplitPreview(form);
    if (state.focusAmount && form.amount) {
      form.amount.focus();
      state.focusAmount = false;
    }
  });
}

function signInHTML() {
  const secure = location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  const email = Auth.email();
  return `<div class="gate"><div class="gate-card">
    <div class="logo">🐻</div>
    <h1>Shared Expenses</h1>
    <p class="lede">A private spending book for two people. Everything lives in a Google Sheet you both can open. This page has no server.</p>
    ${noticeHTML()}
    ${secure ? '' : '<div class="notice bad">Google sign-in needs https.</div>'}
    <div class="stack">
      ${email
        ? `<button class="primary" data-act="continue" ${secure ? '' : 'disabled'}>Continue as ${esc(email)}</button>
           <button class="btn" data-act="other" ${secure ? '' : 'disabled'}>Use another account</button>`
        : `<button class="primary" data-act="signin" ${secure ? '' : 'disabled'}>Sign in with Google</button>`}
      <button class="btn" data-act="preview">Preview with sample data</button>
    </div>
    <p class="fine">Signing in lets this page create and edit a spreadsheet in your Google Drive, and share it with your partner. <a href="SETUP.md">Setup steps</a></p>
  </div></div>`;
}

function setupHTML() {
  const currency = (state.data && baseOf(state.data)) || 'GBP';
  return `<div class="gate"><div class="gate-card">
    <div class="logo">🐻</div>
    <h1>Set up your sheet</h1>
    <p class="lede">Signed in${Auth.email() ? ` as ${esc(Auth.email())}` : ''}. Create the shared spreadsheet, or join one your partner already made.</p>
    ${noticeHTML()}
    <form id="setup-form" class="stack">
      <label class="field"><span>Your name</span><input name="nameA" required maxlength="40" placeholder="Alex" autocomplete="given-name"></label>
      <label class="field"><span>Partner's name</span><input name="nameB" required maxlength="40" placeholder="Sam" autocomplete="off"></label>
      <label class="field"><span>Partner's Gmail</span><input name="email" type="email" required placeholder="Their Gmail address" autocomplete="email"></label>
      <label class="field"><span>Base currency</span><select name="currency">${C.CURRENCIES.map(c => `<option ${c === currency ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
      <button class="primary" type="submit">Create our shared sheet</button>
    </form>
    <form id="join-form" style="margin-top:18px">
      <label class="field"><span>Join with link or sheet ID</span><input name="join" placeholder="Paste the join link or the sheet id" autocomplete="off"></label>
      <button class="btn" type="submit">Join</button>
    </form>
    <p class="fine">Your partner has to be listed as a test user before they can sign in. The sheet id is saved only on this phone.</p>
    <button class="ghost" data-act="signout">Sign out</button>
  </div></div>`;
}

function noticeHTML() {
  if (!state.notice) return '';
  return `<div class="notice ${state.notice.err ? 'bad' : ''}">${esc(state.notice.text)} <button class="linkish" data-act="dismiss">Dismiss</button></div>`;
}

function shellHTML() {
  const book = shown();
  if (!book) return `<div class="gate"><div class="gate-card"><div class="logo">🐻</div><p class="lede"><span class="spin">↻</span> Loading…</p></div></div>`;
  if (!currentMe()) return whoHTML(book);
  const titles = { expenses: 'Expenses', balances: 'Balances', insights: 'Insights', settings: 'Settings' };
  return `<div class="app">
    <header class="topbar">
      <div class="brand">${titles[state.view] || 'Expenses'}<small>${state.preview ? 'Sample data' : esc(book.settings.name_a || 'A') + ' & ' + esc(book.settings.name_b || 'B')}</small></div>
      <button class="iconbtn" data-act="refresh" aria-label="Refresh">${state.loading ? '<span class="spin">↻</span>' : '↻'}</button>
    </header>
    <main>
      ${bannersHTML()}
      ${state.view === 'balances' ? balancesHTML(book) : state.view === 'insights' ? insightsHTML(book) : state.view === 'settings' ? settingsHTML(book) : expensesHTML(book)}
    </main>
    ${tabbarHTML()}
    ${panelHTML(book)}
  </div>`;
}

function bannersHTML() {
  let html = '';
  if (state.preview) html += `<div class="banner info">Sample data on this phone only. Nothing is saved to Google. <button class="btn" data-act="leave-preview">Leave preview</button></div>`;
  if (state.offline) html += `<div class="banner">You are offline. Showing the saved copy.</div>`;
  if (state.sessionEnding && !state.needAuth && !state.preview) html += `<button class="banner" data-act="stay">Session ending, tap to stay signed in</button>`;
  if (state.needAuth && !state.preview) {
    const email = Auth.email();
    html += `<div class="banner">${email ? `Continue as ${esc(email)}` : 'Sign in to sync.'} <button class="btn" data-act="${email ? 'continue' : 'signin'}">${email ? 'Continue' : 'Sign in'}</button></div>`;
  }
  if (state.notice) html += noticeHTML();
  const pending = readOutbox().length;
  if (pending && !state.preview) html += `<div class="banner">${pending} change${pending === 1 ? '' : 's'} waiting to sync.</div>`;
  return html;
}

function tabbarHTML() {
  const tab = (view, icon, label) => `<button class="tab ${state.view === view ? 'on' : ''}" data-act="view" data-view="${view}" ${state.view === view ? 'aria-current="page"' : ''}><span class="ic">${icon}</span>${label}</button>`;
  return `<nav class="tabbar" aria-label="Primary"><div class="inner">
    ${tab('expenses', '🧾', 'Expenses')}
    ${tab('balances', '⚖️', 'Balances')}
    <button class="fab" data-act="add" aria-label="Add expense">+</button>
    ${tab('insights', '📊', 'Insights')}
    ${tab('settings', '⚙️', 'Settings')}
  </div></nav>`;
}

function whoHTML(book) {
  const a = C.personName(book.settings, 'A');
  const b = C.personName(book.settings, 'B');
  return `<div class="gate"><div class="gate-card">
    <div class="logo">🐻</div>
    <h1>Which one are you?</h1>
    <p class="lede">This chooses your name on new expenses. You can change it later in Settings.</p>
    <div class="stack">
      <button class="primary" data-act="who" data-who="A">${esc(a)}</button>
      <button class="btn" data-act="who" data-who="B">${esc(b)}</button>
      ${state.preview ? '' : '<button class="ghost" data-act="signout">Sign out</button>'}
    </div>
  </div></div>`;
}

function expensesHTML(book) {
  const f = state.filters;
  const categories = book.categories.map(c => c.name);
  const tags = C.collectTags(book.expenses);
  const accounts = [...new Set([...C.ACCOUNT_SUGGESTIONS, ...book.expenses.map(e => e.account).filter(Boolean)])].sort();
  const classified = S.reviewBadgeCount(book.pending);
  const problems = (book.pending || []).filter(row => row.status === 'error').length;
  const reviewLabel = classified ? `Pending review (${classified})` : (problems ? `Needs attention (${problems})` : '');
  return `<div class="badge-row">
      <button class="btn" type="button" data-act="import-statement">Import statement</button>
      ${reviewLabel ? `<button class="btn" type="button" data-act="review-pending">${esc(reviewLabel)}</button>` : ''}
    </div>
    <label class="field"><span class="visually-hidden"></span><input id="q" type="search" placeholder="Search description, shop, notes" value="${esc(f.q)}" autocomplete="off"></label>
    <details ${f.month || f.category || f.tag || f.person || f.type || f.account ? 'open' : ''}>
      <summary>Filters</summary>
      <div class="filters">
        <label class="field"><span>Month</span><input id="f-month" type="month" value="${esc(f.month)}"></label>
        <label class="field"><span>Category</span><select id="f-category"><option value="">All</option>${categories.map(n => `<option ${n === f.category ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
        <label class="field"><span>Tag</span><select id="f-tag"><option value="">All</option>${tags.map(n => `<option ${n === f.tag ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
        <label class="field"><span>Person</span><select id="f-person"><option value="">Both</option><option value="A" ${f.person === 'A' ? 'selected' : ''}>${esc(C.personName(book.settings, 'A'))}</option><option value="B" ${f.person === 'B' ? 'selected' : ''}>${esc(C.personName(book.settings, 'B'))}</option></select></label>
        <label class="field"><span>Type</span><select id="f-type"><option value="">All</option><option value="shared" ${f.type === 'shared' ? 'selected' : ''}>Shared</option><option value="personal" ${f.type === 'personal' ? 'selected' : ''}>Personal</option></select></label>
        <label class="field"><span>Account</span><select id="f-account"><option value="">All</option>${accounts.map(n => `<option ${n === f.account ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
        <button class="btn wide" data-act="clear-filters" type="button">Clear filters</button>
        <button class="btn wide" data-act="export" type="button">Export CSV</button>
      </div>
    </details>
    <div id="expense-list">${expenseListHTML(book)}</div>`;
}

function expenseListHTML(book) {
  const rows = C.filterExpenses(book.expenses, state.filters);
  if (!rows.length) return `<div class="empty">${book.expenses.some(e => !e.deleted) ? 'Nothing matches these filters.' : 'No expenses yet. Tap + to add your first one.'}</div>`;
  const base = baseOf(book);
  const pending = pendingIds();
  const groups = C.groupByDate(rows);
  return groups.map(group => `<div class="day-head"><strong>${esc(dayLabel(group.date))}</strong><span>${esc(C.formatMoney(group.total, base))}</span></div>
    ${group.items.map(e => {
      const foreign = e.currency && e.currency !== base;
      return `<button class="row" data-act="edit" data-id="${esc(e.id)}">
        <span class="emoji">${esc(emojiFor(book.categories, e.category))}</span>
        <span class="grow"><span class="title">${esc(e.description || 'Expense')}${e.type === 'personal' ? '<span class="pill">Personal</span>' : ''}${pending.has(e.id) ? '<span class="pill">Not synced</span>' : ''}</span>
        <span class="meta">${esc([e.merchant, e.paid_by ? C.personName(book.settings, e.paid_by) + ' paid' : '', e.account].filter(Boolean).join(' · '))}</span></span>
        <span class="money">${esc(C.formatMoney(e.amount, e.currency || base))}${foreign ? `<small>${esc(C.formatMoney(e.amount_base, base))}</small>` : ''}</span>
      </button>`;
    }).join('')}`).join('');
}

function balancesHTML(book) {
  const base = baseOf(book);
  const net = C.computeBalance(book.expenses, book.settlements);
  const summary = C.balanceSummary(net);
  const headline = summary.state === 'settled'
    ? 'You are settled up'
    : `${C.personName(book.settings, summary.from)} owes ${C.personName(book.settings, summary.to)}`;
  const amount = summary.state === 'settled' ? C.formatMoney(0, base) : C.formatMoney(summary.amount, base);
  const history = book.settlements.filter(s => !s.deleted).slice().sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.created_at).localeCompare(String(a.created_at)));
  return `<section class="card hero">
      <div class="big">${esc(headline)}</div>
      <p>${esc(amount)}</p>
      <button class="primary" data-act="settle">Settle up</button>
    </section>
    <h3>History</h3>
    ${history.length ? history.map(s => `<div class="row">
      <span class="emoji">🤝</span>
      <span class="grow"><span class="title">${esc(C.personName(book.settings, s.from))} paid ${esc(C.personName(book.settings, s.to))}</span>
      <span class="meta">${esc(dayLabel(s.date))}${s.note ? ' · ' + esc(s.note) : ''}</span></span>
      <span class="money">${esc(C.formatMoney(s.amount_base, base))}</span>
      <button type="button" class="linkish" data-act="delete-settlement" data-id="${esc(s.id)}">Delete</button>
    </div>`).join('') : '<div class="empty">No settlements yet.</div>'}`;
}

function insightsHTML(book) {
  const month = state.month || C.todayISO().slice(0, 7);
  const insight = C.monthInsights(book.expenses, book.categories, month);
  const base = baseOf(book);
  const money = n => esc(C.formatMoney(n, base));
  const progress = C.budgetProgress(book.budgets, book.expenses, month);
  return `<label class="field"><span>Month</span><input id="insight-month" type="month" value="${esc(month)}"></label>
    <div class="stats">
      <div class="stat"><b>${money(insight.total)}</b><span>Spent</span></div>
      <div class="stat"><b>${money(insight.shared)}</b><span>Shared</span></div>
      <div class="stat"><b>${money(insight.personal)}</b><span>Personal</span></div>
      <div class="stat"><b>${money(insight.income)}</b><span>Income</span></div>
      <div class="stat"><b>${money(insight.personA)}</b><span>${esc(C.personName(book.settings, 'A'))}</span></div>
      <div class="stat"><b>${money(insight.personB)}</b><span>${esc(C.personName(book.settings, 'B'))}</span></div>
    </div>
    <section class="card"><h3>By category</h3>${insight.categories.length ? '<canvas id="donut" height="220"></canvas>' : '<p class="fine">No spending this month.</p>'}
      ${insight.categories.map(c => `<div class="budget"><div class="top"><span>${esc(emojiFor(book.categories, c.category))} ${esc(c.category)}</span><span>${money(c.amount)}</span></div></div>`).join('')}
    </section>
    <section class="card"><h3>Last 12 months</h3><canvas id="bars" height="220"></canvas></section>
    <section class="card"><div class="panel-head"><h3>Budgets</h3><button class="linkish" data-act="add-budget">Add</button></div>
      ${progress.length ? progress.map(b => budgetRow(book, b)).join('') : '<p class="fine">No budget for this month. Add one per category.</p>'}
    </section>`;
}

function budgetRow(book, b) {
  const base = baseOf(book);
  const pct = b.amount > 0 ? Math.max(0, Math.min(100, (b.spent / b.amount) * 100)) : (b.spent > 0 ? 100 : 0);
  const scope = b.scope === 'shared' ? 'Shared' : b.scope === 'all' ? 'Everyone' : C.personName(book.settings, b.scope);
  return `<div class="budget"><div class="top"><span>${esc(emojiFor(book.categories, b.category))} ${esc(b.category)} · ${esc(scope)}</span><span>${esc(C.formatMoney(b.spent, base))} / ${esc(C.formatMoney(b.amount, base))}</span></div>
    <div class="bar ${b.tone === 'green' ? '' : b.tone}"><i style="width:${pct}%"></i></div>
    <button class="linkish" data-act="delete-budget" data-id="${esc(b.id)}">Remove</button></div>`;
}

function settingsHTML(book) {
  const id = sheetId();
  const me = currentMe();
  return `<section class="card">
      <div class="label">Who are you?</div>
      <div class="seg">
        <button type="button" class="${me === 'A' ? 'on' : ''}" data-act="who" data-who="A">${esc(C.personName(book.settings, 'A'))}</button>
        <button type="button" class="${me === 'B' ? 'on' : ''}" data-act="who" data-who="B">${esc(C.personName(book.settings, 'B'))}</button>
      </div>
      <p class="fine">Base currency ${esc(baseOf(book))}. Changing it does not recalculate older rows. Categories can be added, renamed, or hidden.</p>
      <div class="stack">
        <button class="btn" data-act="edit-names">Names and currency</button>
        <button class="btn" data-act="edit-accounts">Statement accounts</button>
        <button class="btn" data-act="categories">Categories</button>
        <button class="btn" data-act="recurring">Recurring bills</button>
        <button class="btn" data-act="go-insights">Budgets and insights</button>
      </div>
    </section>
    ${id ? `<section class="card"><div class="label">Join link</div><div class="linkbox" id="join-link">${esc(joinLink(id))}</div>
      <div class="row-actions" style="margin-top:8px"><button class="btn" data-act="copy-link">Copy</button><button class="btn" data-act="share-link">Share</button></div>
      <p class="fine"><a href="${esc(sheetUrl(id))}" target="_blank" rel="noopener">Open the sheet</a></p></section>` : ''}
    ${state.preview ? '' : `<section class="card stack">
      ${readOutbox().length ? '<button class="btn" data-act="discard-outbox">Discard unsynced changes</button>' : ''}
      <button class="danger" data-act="signout">Sign out</button>
      <p class="fine">Signing out revokes the Google token and forgets the sheet on this phone.</p>
    </section>`}`;
}

function sheetUrl(id) {
  return C.parseSheetId(id) ? `https://docs.google.com/spreadsheets/d/${id}` : '';
}

function panelHTML(book) {
  if (!state.panel) return '';
  if (state.panel === 'expense') return expenseForm(book);
  if (state.panel === 'settle') return settleForm(book);
  if (state.panel === 'created') return createdPanel();
  if (state.panel === 'names') return namesForm(book);
  if (state.panel === 'categories') return categoriesPanel(book);
  if (state.panel === 'recurring') return recurringPanel(book);
  if (state.panel === 'budget') return budgetForm(book);
  if (state.panel === 'import') return importPanel(book);
  if (state.panel === 'statement-wait') return waitPanel(book);
  if (state.panel === 'statement-review') return reviewPanel(book);
  if (state.panel === 'accounts') return accountsPanel(book);
  return '';
}

function sheetWrap(title, body, extra) {
  return `<div class="sheet" role="dialog" aria-modal="true"><div class="sheet-head"><button class="linkish" data-act="close" type="button">Close</button><h2>${esc(title)}</h2>${extra || '<span></span>'}</div>${body}</div>`;
}

function expenseForm(book) {
  const d = state.draft || {};
  const base = baseOf(book);
  const names = { A: C.personName(book.settings, 'A'), B: C.personName(book.settings, 'B') };
  const categories = C.visibleCategories(book.categories, d.category);
  if (d.category && !categories.some(c => c.name === d.category)) categories.push({ name: d.category, emoji: '📦', kind: 'expense' });
  const tags = C.collectTags(book.expenses).slice(0, 16);
  const accounts = [...new Set([...C.ACCOUNT_SUGGESTIONS, ...book.expenses.map(e => e.account).filter(Boolean)])];
  const fxHidden = !d.currency || d.currency === base;
  const adding = !state.editingId;
  const categoryFields = `<div class="label">Category</div>
      <div class="chips" id="category-chips">${categories.map(c => `<button type="button" data-act="cat" data-value="${esc(c.name)}" class="${c.name === d.category ? 'on' : ''}">${esc(c.emoji || '✨')} ${esc(c.name)}</button>`).join('')}
        <button type="button" data-act="show-new-cat" data-target="expense">+ New category</button></div>
      ${newCategoryBox('expense')}`;
  return sheetWrap(state.editingId ? 'Edit expense' : 'Add expense', `<form id="expense-form" data-type="${esc(d.type || 'shared')}" data-owner="${esc(d.owner || 'A')}" data-paid="${esc(d.paid || 'A')}" data-split="${esc(d.split || 'equal')}" data-custom="${esc(d.custom || 'percent')}" data-category="${esc(d.category || '')}">
      <div class="amount">
        <input name="amount" data-amount inputmode="none" readonly placeholder="0.00" value="${esc(d.amount)}" aria-label="Amount" required autofocus>
        <select name="currency" aria-label="Currency">${C.CURRENCIES.map(c => `<option ${c === (d.currency || base) ? 'selected' : ''}>${c}</option>`).join('')}</select>
      </div>
      <div data-fx ${fxHidden ? 'hidden' : ''}>
        <label class="field"><span>Rate to ${esc(base)}</span><input name="fx" inputmode="decimal" value="${esc(d.fx)}" placeholder="1.00"></label>
        <p class="fine" data-fx-status>One ${esc(d.currency || '')} equals this many ${esc(base)}.</p>
      </div>
      ${adding ? categoryFields : ''}
      <label class="field"><span>Description</span><input name="description" value="${esc(d.description)}" required placeholder="What was it?"></label>
      ${adding ? descriptionSuggestionHTML(book.expenses, d.category, d.description) : ''}
      <label class="field"><span>Date</span><input name="date" type="date" value="${esc(d.date || C.todayISO())}" required></label>
      ${adding ? '' : categoryFields}
      <label class="field"><span>Tags</span><input name="tags" value="${esc(d.tags)}" placeholder="weekly, kids" list="taglist" autocomplete="off"></label>
      <datalist id="taglist">${C.collectTags(book.expenses).map(t => `<option value="${esc(t)}"></option>`).join('')}</datalist>
      ${tags.length ? `<div class="chips">${tags.map(t => `<button type="button" class="tagchip" data-act="add-tag" data-value="${esc(t)}">${esc(t)}</button>`).join('')}</div>` : ''}
      <div class="label">Shared or personal</div>
      ${seg('type', d.type || 'shared', [['shared', 'Shared'], ['personal', 'Personal']])}
      <div data-owner-row ${d.type === 'personal' ? '' : 'hidden'}>
        <div class="label">Whose expense</div>
        ${seg('owner', d.owner || 'A', [['A', names.A], ['B', names.B]])}
      </div>
      <div class="label">Paid by</div>
      ${seg('paid', d.paid || 'A', [['A', names.A], ['B', names.B]])}
      <div data-split-row ${d.type === 'personal' ? 'hidden' : ''}>
        <div class="label">Split</div>
        ${seg('split', d.split || 'equal', [['equal', 'Equal'], ['custom', 'Custom']])}
        <div data-custom-row ${d.split === 'custom' && d.type !== 'personal' ? '' : 'hidden'}>
          ${seg('custom', d.custom || 'percent', [['percent', names.A + ' %'], ['amount', names.A + ' amount']])}
          <label class="field" data-pct-field ${d.custom === 'amount' ? 'hidden' : ''}><span>${esc(names.A)} percent</span><input name="sharePct" inputmode="decimal" value="${esc(d.sharePct || '50')}"></label>
          <label class="field" data-amount-field ${d.custom === 'amount' ? '' : 'hidden'}><span>${esc(names.A)} share in ${esc(base)}</span><input name="shareAmount" data-amount inputmode="none" readonly value="${esc(d.shareAmount || '')}" aria-label="Share amount"></label>
        </div>
      </div>
      <p class="split-preview" data-split-preview></p>
      <details>
        <summary>More</summary>
        <label class="field"><span>Merchant</span><input name="merchant" value="${esc(d.merchant)}" placeholder="Tesco"></label>
        <label class="field"><span>Account</span><input name="account" value="${esc(d.account)}" list="accounts" placeholder="Nationwide"></label>
        <datalist id="accounts">${accounts.map(a => `<option value="${esc(a)}"></option>`).join('')}</datalist>
        <label class="field"><span>Notes</span><textarea name="notes">${esc(d.notes)}</textarea></label>
      </details>
      <button class="primary" type="submit" style="margin-top:12px">Save</button>
      ${state.editingId ? '<button class="danger" type="button" data-act="delete-expense" style="margin-top:8px">Delete</button>' : ''}
    </form>`);
}

function seg(key, current, options) {
  return `<div class="seg">${options.map(([value, label]) => `<button type="button" class="${current === value ? 'on' : ''}" data-act="seg" data-key="${esc(key)}" data-value="${esc(value)}">${esc(label)}</button>`).join('')}</div>`;
}

function settleForm(book) {
  const base = baseOf(book);
  const summary = C.balanceSummary(C.computeBalance(book.expenses, book.settlements));
  const from = summary.from || currentMe() || 'A';
  const amount = summary.state === 'settled' ? '' : summary.amount.toFixed(2);
  return sheetWrap('Settle up', `<form id="settle-form" data-from="${esc(from)}">
    <p class="lede" style="text-align:left">Record money one of you paid the other. This is in ${esc(base)}.</p>
    <div class="label">Who paid</div>
    ${seg('from', from, [['A', C.personName(book.settings, 'A')], ['B', C.personName(book.settings, 'B')]])}
    <label class="field"><span>Amount</span><input name="amount" data-amount inputmode="none" readonly value="${esc(amount)}" aria-label="Settlement amount" required></label>
    <label class="field"><span>Date</span><input name="date" type="date" value="${esc(C.todayISO())}" required></label>
    <label class="field"><span>Note</span><input name="note" placeholder="Bank transfer"></label>
    <button class="primary" type="submit">Record settlement</button>
  </form>`);
}

function createdPanel() {
  const id = sheetId();
  const link = id ? joinLink(id) : '';
  return sheetWrap('Sheet ready', `<section class="card">
      <p>Your spreadsheet is called Shared Expenses. Send this link to your partner. Opening it on their phone saves the sheet there.</p>
      ${state.createdShareError ? `<div class="notice bad">The sheet exists, but sharing did not finish: ${esc(state.createdShareError)} Share it from Google Sheets with your partner as an editor.</div>` : '<p>Your partner was invited as an editor.</p>'}
      <div class="linkbox">${esc(link)}</div>
      <div class="row-actions" style="margin-top:10px"><button class="btn" type="button" data-act="copy-link">Copy</button><button class="btn" type="button" data-act="share-link">Share</button></div>
    </section>`);
}

function namesForm(book) {
  const s = book.settings;
  return sheetWrap('Names', `<form id="names-form">
    <label class="field"><span>Person A</span><input name="nameA" value="${esc(s.name_a)}" required></label>
    <label class="field"><span>Person B</span><input name="nameB" value="${esc(s.name_b)}" required></label>
    <label class="field"><span>Base currency</span><select name="currency">${C.CURRENCIES.map(c => `<option ${c === baseOf(book) ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
    <button class="primary" type="submit">Save</button>
  </form>`);
}

function descriptionSuggestionHTML(expenses, category, prefix) {
  const items = C.descriptionSuggestions(expenses, category, 8, prefix);
  if (!items.length) return '';
  return `<div class="chips" id="desc-suggestions" role="group" aria-label="Description suggestions">${items.map(text => `<button type="button" data-act="use-desc" data-value="${esc(text)}">${esc(text)}</button>`).join('')}</div>`;
}

function refreshDescSuggestions(form) {
  if (!form || state.editingId) return;
  const book = shown();
  const html = descriptionSuggestionHTML(book && book.expenses, form.dataset.category, form.description.value);
  const existing = form.querySelector('#desc-suggestions');
  if (!html) { if (existing) existing.remove(); return; }
  if (existing) existing.outerHTML = html;
  else {
    const field = form.querySelector('[name="description"]');
    const label = field && field.closest('.field');
    if (label) label.insertAdjacentHTML('afterend', html);
  }
}

function categoryOptions(book, selected) {
  const list = C.visibleCategories(book.categories, selected);
  if (selected && !list.some(cat => cat.name === selected)) list.push({ name: selected, emoji: '📦' });
  return list.map(cat => `<option value="${esc(cat.name)}" ${cat.name === selected ? 'selected' : ''}>${esc((cat.emoji ? cat.emoji + ' ' : '') + cat.name)}</option>`).join('')
    + '<option value="__new__">+ New category</option>';
}

function newCategoryBox(target) {
  return `<div class="new-cat" data-new-cat="${esc(target)}" hidden>
    <input class="emoji-input" name="newEmoji" value="✨" aria-label="Emoji" maxlength="8">
    <input name="newName" placeholder="Category name" aria-label="New category name" maxlength="40">
    <button type="button" class="btn" data-act="create-inline-cat" data-target="${esc(target)}">Add</button>
  </div>`;
}

function categoriesPanel(book) {
  const rows = book.categories.map(c => `<div class="cat-row ${c.archived ? 'archived' : ''}">
      <input class="emoji-input" data-emoji value="${esc(c.emoji)}" aria-label="Emoji">
      <input class="grow" data-name value="${esc(c.name)}" aria-label="Category name">
      <button class="btn" type="button" data-act="save-cat" data-old="${esc(c.name)}">Rename</button>
      <button class="btn" type="button" data-act="${c.archived ? 'unarchive-cat' : 'archive-cat'}" data-cat="${esc(c.name)}">${c.archived ? 'Unhide' : 'Hide'}</button>
    </div>`).join('');
  return sheetWrap('Categories', `<p class="fine">Rename updates expenses, budgets, and recurring bills that use the old name. Hide takes a category off the pickers. The row stays, including when it is already in use.</p>${rows}
    <form id="category-add" style="margin-top:12px">
      <div class="cat-row"><input class="emoji-input" name="emoji" value="✨" aria-label="Emoji"><input class="grow" name="name" placeholder="New category" required></div>
      <label class="field"><span>Kind</span><select name="kind"><option value="expense">Expense</option><option value="income">Income</option></select></label>
      <button class="primary" type="submit">Add category</button>
    </form>`);
}

function recurringPanel(book) {
  const rules = book.recurring.map(rule => `<button class="row" type="button" data-act="edit-rule" data-id="${esc(rule.id)}">
      <span class="emoji">${rule.active ? '🔁' : '⏸️'}</span>
      <span class="grow"><span class="title">${esc(rule.description || 'Bill')}</span>
      <span class="meta">${esc(rule.frequency || '')} · ${esc(C.formatMoney(rule.amount, rule.currency || baseOf(book)))}${rule.active ? '' : ' · paused'}</span></span>
    </button>`).join('');
  const editing = state.draft && state.draft.rule ? state.draft : null;
  return sheetWrap('Recurring', `${rules || '<p class="fine">Add rent, council tax, and other bills. Due ones are added when you open the app, once per period.</p>'}
    <button class="btn" type="button" data-act="new-rule" style="margin:8px 0">Add a bill</button>
    ${editing ? ruleForm(book, editing) : ''}`);
}

function ruleForm(book, draft) {
  const names = [['A', C.personName(book.settings, 'A')], ['B', C.personName(book.settings, 'B')]];
  return `<form id="rule-form" data-type="${esc(draft.type || 'shared')}" data-owner="${esc(draft.owner || 'A')}" data-paid="${esc(draft.paid || 'A')}" data-split="${esc(draft.split || 'equal')}" data-id="${esc(draft.id || '')}">
    <label class="field"><span>Description</span><input name="description" value="${esc(draft.description || '')}" required></label>
    <div class="amount"><input name="amount" data-amount inputmode="none" readonly value="${esc(draft.amount || '')}" aria-label="Amount" required><select name="currency">${C.CURRENCIES.map(c => `<option ${c === (draft.currency || baseOf(book)) ? 'selected' : ''}>${c}</option>`).join('')}</select></div>
    <label class="field"><span>Category</span><select name="category" data-cat-select="rule">${categoryOptions(book, draft.category)}</select>${newCategoryBox('rule')}</label>
    <label class="field"><span>Tags</span><input name="tags" value="${esc(draft.tags || '')}"></label>
    ${seg('type', draft.type || 'shared', [['shared', 'Shared'], ['personal', 'Personal']])}
    <div data-owner-row ${draft.type === 'personal' ? '' : 'hidden'}>${seg('owner', draft.owner || 'A', names)}</div>
    <div class="label">Paid by</div>${seg('paid', draft.paid || 'A', names)}
    ${seg('split', draft.split || 'equal', [['equal', 'Equal'], ['custom', 'Custom']])}
    <label class="field"><span>Person A percent, if custom</span><input name="sharePct" inputmode="decimal" value="${esc(draft.sharePct ?? '50')}"></label>
    <label class="field"><span>How often</span><select name="frequency"><option value="monthly" ${draft.frequency === 'monthly' ? 'selected' : ''}>Monthly</option><option value="weekly" ${draft.frequency === 'weekly' ? 'selected' : ''}>Weekly</option><option value="yearly" ${draft.frequency === 'yearly' ? 'selected' : ''}>Yearly</option></select></label>
    <label class="field"><span>Day</span><input name="day" inputmode="numeric" value="${esc(draft.day ?? '1')}"><span class="fine">Weekly: 1 is Monday through 7 Sunday. Monthly and yearly: day of the month. The 31st uses the last day of a short month.</span></label>
    <label class="field"><span>Starts</span><input name="start" type="date" value="${esc(draft.start || C.todayISO())}" required></label>
    <label class="field"><span>Ends, optional</span><input name="end" type="date" value="${esc(draft.end || '')}"></label>
    <label class="field"><span>Active</span><select name="active"><option value="TRUE" ${draft.active !== false ? 'selected' : ''}>Yes</option><option value="FALSE" ${draft.active === false ? 'selected' : ''}>No</option></select></label>
    <button class="primary" type="submit">Save bill</button>
    ${draft.id ? '<button class="danger" type="button" data-act="delete-rule" style="margin-top:8px">Delete bill</button>' : ''}
  </form>`;
}

function budgetForm(book) {
  return sheetWrap('Budget', `<form id="budget-form">
    <label class="field"><span>Category</span><select name="category" data-cat-select="budget">${categoryOptions(book, '')}</select>${newCategoryBox('budget')}</label>
    <label class="field"><span>Applies to</span><select name="scope"><option value="shared">Shared</option><option value="A">${esc(C.personName(book.settings, 'A'))}</option><option value="B">${esc(C.personName(book.settings, 'B'))}</option><option value="all">Everyone</option></select></label>
    <label class="field"><span>Month</span><input name="month" type="month" value="${esc(state.month)}"><span class="fine">Leave the box below ticked to use this amount every month.</span></label>
    <label class="field"><input type="checkbox" name="every" checked> Every month</label>
    <label class="field"><span>Amount in ${esc(baseOf(book))}</span><input name="amount" data-amount inputmode="none" readonly aria-label="Budget amount" required></label>
    <button class="primary" type="submit">Save budget</button>
  </form>`);
}

function drawCharts() {
  destroyCharts();
  if (state.view !== 'insights' || state.panel || !state.data || !globalThis.Chart) return;
  const book = shown();
  const month = state.month || C.todayISO().slice(0, 7);
  const insight = C.monthInsights(book.expenses, book.categories, month);
  const colors = chartTheme();
  const ChartLib = globalThis.Chart;
  const donut = document.getElementById('donut');
  if (donut && insight.categories.length) {
    charts.push(new ChartLib(donut, {
      type: 'doughnut',
      data: {
        labels: insight.categories.map(c => c.category),
        datasets: [{ data: insight.categories.map(c => Math.max(0, c.amount)), backgroundColor: insight.categories.map((_, i) => PALETTE[i % PALETTE.length]), borderWidth: 0 }]
      },
      options: { plugins: { legend: { position: 'bottom', labels: { color: colors.text, boxWidth: 12 } } }, cutout: '62%' }
    }));
  }
  const bars = document.getElementById('bars');
  if (bars) {
    const trail = C.trailingMonthTotals(book.expenses, book.categories, month, 12);
    charts.push(new ChartLib(bars, {
      type: 'bar',
      data: {
        labels: trail.map(t => monthShort(t.month)),
        datasets: [
          { label: 'Shared', data: trail.map(t => t.shared), backgroundColor: '#c4652d', stack: 'spend' },
          { label: 'Personal', data: trail.map(t => t.personal), backgroundColor: '#2f6f4e', stack: 'spend' }
        ]
      },
      options: {
        plugins: { legend: { labels: { color: colors.text, boxWidth: 12 } } },
        scales: {
          x: { stacked: true, ticks: { color: colors.text }, grid: { display: false } },
          y: { stacked: true, ticks: { color: colors.text }, grid: { color: colors.grid } }
        }
      }
    }));
  }
}

function openExpense(expense) {
  const book = shown();
  const base = baseOf(book);
  const d = expense || {};
  const custom = d.split_mode === 'custom';
  state.editingId = d.id || '';
  state.draft = {
    amount: d.amount ?? '',
    currency: d.currency || base,
    description: d.description || '',
    date: d.date || C.todayISO(),
    tags: d.tags || '',
    merchant: d.merchant || '',
    account: d.account || '',
    notes: d.notes || '',
    fx: d.currency && d.currency !== base && d.fx_rate_to_base ? String(d.fx_rate_to_base) : '',
    sharePct: '50',
    shareAmount: custom ? String(d.share_a ?? '') : '',
    type: d.type === 'personal' ? 'personal' : 'shared',
    owner: d.owner === 'B' ? 'B' : (d.owner === 'A' ? 'A' : (currentMe() || 'A')),
    paid: d.paid_by === 'B' ? 'B' : (d.paid_by === 'A' ? 'A' : (currentMe() || 'A')),
    split: custom ? 'custom' : 'equal',
    custom: custom ? 'amount' : 'percent',
    category: d.category || localStorage.getItem(LS.lastCategory) || ((book.categories.find(c => c.name === 'Groceries') || book.categories[0] || {}).name) || 'Other'
  };
  state.panel = 'expense';
  state.focusAmount = true;
  render();
}

function readDraft(form) {
  if (!form || form.id !== 'expense-form') return;
  state.draft = {
    ...(state.draft || {}),
    amount: form.amount.value,
    currency: form.currency.value,
    description: form.description.value,
    date: form.date.value,
    tags: form.tags.value,
    merchant: form.merchant.value,
    account: form.account.value,
    notes: form.notes.value,
    fx: form.fx.value,
    sharePct: form.sharePct.value,
    shareAmount: form.shareAmount.value,
    type: form.dataset.type,
    owner: form.dataset.owner,
    paid: form.dataset.paid,
    split: form.dataset.split,
    custom: form.dataset.custom,
    category: form.dataset.category
  };
}

function syncExpenseBits(form) {
  const personal = form.dataset.type === 'personal';
  const custom = form.dataset.split === 'custom' && !personal;
  const owner = form.querySelector('[data-owner-row]');
  const splitRow = form.querySelector('[data-split-row]');
  const customRow = form.querySelector('[data-custom-row]');
  if (owner) owner.hidden = !personal;
  if (splitRow) splitRow.hidden = personal;
  if (customRow) customRow.hidden = !custom;
  const pct = form.querySelector('[data-pct-field]');
  const amt = form.querySelector('[data-amount-field]');
  if (pct) pct.hidden = form.dataset.custom === 'amount';
  if (amt) amt.hidden = form.dataset.custom !== 'amount';
  const fx = form.querySelector('[data-fx]');
  const base = baseOf(state.data);
  if (fx) fx.hidden = form.currency.value === base;
  updateSplitPreview(form);
}

function updateSplitPreview(form) {
  const el = form.querySelector('[data-split-preview]');
  if (!el || !state.data) return;
  const amount = Number(String(form.amount.value).replace(/,/g, ''));
  const base = baseOf(state.data);
  const currency = form.currency.value || base;
  const rate = currency === base ? 1 : Number(form.fx.value);
  if (!Number.isFinite(amount) || amount === 0 || !Number.isFinite(rate) || rate <= 0) { el.textContent = ''; return; }
  const shares = C.splitShares({
    amountBase: C.toBase(amount, rate),
    type: form.dataset.type,
    owner: form.dataset.owner,
    splitMode: form.dataset.split,
    customBy: form.dataset.custom === 'amount' ? 'amount' : 'percent',
    customValue: form.dataset.custom === 'amount' ? form.shareAmount.value : form.sharePct.value
  });
  const a = C.personName(state.data.settings, 'A');
  const b = C.personName(state.data.settings, 'B');
  el.textContent = `${a} ${C.formatMoney(shares.share_a, base)} · ${b} ${C.formatMoney(shares.share_b, base)}`;
}

async function fillRate(form) {
  const base = baseOf(state.data);
  const currency = form.currency.value;
  syncExpenseBits(form);
  if (currency === base) { updateSplitPreview(form); return; }
  const status = form.querySelector('[data-fx-status]');
  if (status) status.textContent = 'Fetching the rate…';
  const rate = await fetchRate(form.date.value || C.todayISO(), currency, base);
  if (!form.isConnected) return;
  if (rate) {
    form.fx.value = String(rate);
    if (status) status.textContent = 'Rate for that date. You can type over it.';
  } else if (status) status.textContent = `No rate just now. Type how many ${base} one ${currency} was worth.`;
  readDraft(form);
  updateSplitPreview(form);
}

async function onSaveExpense(form) {
  readDraft(form);
  const orig = state.editingId ? (state.data.expenses || []).find(row => row.id === state.editingId) : null;
  const built = C.buildExpense({
    id: orig && orig.id,
    amount: form.amount.value,
    description: form.description.value,
    date: form.date.value,
    category: form.dataset.category,
    currency: form.currency.value,
    fxRate: form.fx.value,
    type: form.dataset.type,
    owner: form.dataset.owner,
    paid_by: form.dataset.paid,
    splitMode: form.dataset.split,
    customBy: form.dataset.custom,
    customValue: form.dataset.custom === 'amount' ? form.shareAmount.value : form.sharePct.value,
    tags: form.tags.value,
    merchant: form.merchant.value,
    account: form.account.value,
    notes: form.notes.value,
    source: orig && orig.source,
    source_ref: orig && orig.source_ref,
    recurring_id: orig && orig.recurring_id,
    created_at: orig && orig.created_at,
    created_by: (orig && orig.created_by) || meName(state.data)
  }, state.data.settings);
  if (!built.ok) { toast(built.error); return; }
  const button = form.querySelector('[type="submit"]');
  button.disabled = true;
  try {
    await persistExpense(built.expense);
    localStorage.setItem(LS.lastCategory, built.expense.category);
    state.panel = null;
    toast(state.offline && !state.preview ? 'Saved on this phone' : 'Saved');
    if (!state.preview) await refresh(false);
    else render();
  } catch (err) {
    button.disabled = false;
    if (err.needAuth) { state.needAuth = true; toast('Session ended. Use Continue as to save.'); render(); return; }
    toast(err.message || 'Could not save');
  }
}

async function onDeleteExpense() {
  const orig = state.data.expenses.find(row => row.id === state.editingId);
  if (!orig || !confirm('Delete this expense? It stays in the sheet, marked deleted.')) return;
  const expense = { ...orig, deleted: true, updated_at: new Date().toISOString() };
  try {
    await persistExpense(expense);
    state.panel = null;
    if (!state.preview) await refresh(false);
    else render();
  } catch (err) {
    toast(err.message || 'Could not delete');
  }
}

async function onSaveSettlement(form) {
  const built = C.buildSettlement({
    amount: form.amount.value,
    date: form.date.value,
    from: form.dataset.from,
    note: form.note.value,
    currency: baseOf(state.data),
    created_by: meName(state.data)
  }, state.data.settings);
  if (!built.ok) { toast(built.error); return; }
  try {
    await persistSettlement(built.settlement);
    state.panel = null;
    toast('Settlement saved');
    if (!state.preview) await refresh(false);
    else render();
  } catch (err) {
    if (err.needAuth) { state.needAuth = true; toast('Session ended. Use Continue as to save.'); render(); return; }
    toast(err.message || 'Could not save');
  }
}

async function saveNames(form) {
  const next = {
    ...state.data.settings,
    name_a: form.nameA.value.trim(),
    name_b: form.nameB.value.trim(),
    base_currency: form.currency.value
  };
  if (state.preview) {
    state.data.settings = next;
    state.panel = null;
    render();
    return;
  }
  const id = sheetId();
  const values = await readTab(id, 'Settings');
  const rows = C.parseTab(values.length ? values : [C.tabByKey('settings').headers], 'settings');
  const map = new Map(rows.map(row => [row.key, row.value]));
  map.set('name_a', next.name_a);
  map.set('name_b', next.name_b);
  map.set('base_currency', next.base_currency);
  if (!map.has('schema_version')) map.set('schema_version', String(C.SCHEMA_VERSION));
  const table = [['key', 'value'], ...[...map.entries()].map(([key, value]) => [key, value])];
  await api(`${SHEETS}/${id}/values/${encodeURIComponent(a1('Settings', 'A1:B200'))}:clear`, { method: 'POST' });
  await api(`${SHEETS}/${id}/values/${encodeURIComponent(a1('Settings', 'A1'))}?valueInputOption=RAW`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ values: table })
  });
  state.panel = null;
  await refresh(false);
}

async function saveCategory(oldName, name, emoji) {
  const check = C.validateCategoryName(state.data.categories, name, oldName);
  if (!check.ok) { toast(check.error); return; }
  name = check.name;
  emoji = emoji.trim() || '✨';
  const book = state.data;
  if (state.preview) {
    const next = C.applyCategoryRename(book, oldName, name, emoji);
    book.categories = next.categories;
    book.expenses = next.expenses;
    book.budgets = next.budgets;
    book.recurring = next.recurring;
    book.pending = next.pending;
    toast(next.changed ? `Renamed. Updated ${next.changed} rows.` : 'Renamed');
    render();
    return;
  }
  const id = sheetId();
  const catValues = await readTab(id, 'Categories');
  const header = catValues[0] && catValues[0].length ? catValues[0] : C.tabByKey('categories').headers;
  const nameIdx = header.map(C.canonicalHeader).indexOf('name');
  let rowNum = -1;
  for (let i = 1; i < catValues.length; i++) if (String((catValues[i] || [])[nameIdx] ?? '') === oldName) rowNum = i + 1;
  if (rowNum < 0) throw new Error('Category not found. Refresh and try again.');
  const updates = [{ range: a1('Categories', `A${rowNum}:${colLetter(header.length)}${rowNum}`), values: [C.mergeRow(catValues[rowNum - 1], header, { name, emoji }, 'categories')] }];
  if (name !== oldName) {
    const tabs = [
      ['Expenses', 'expenses', 'category'],
      ['Budgets', 'budgets', 'category'],
      ['Recurring', 'recurring', 'category'],
      ['Pending', 'pending', 'suggested_category']
    ];
    for (const [tabName, key, field] of tabs) {
      let values = [];
      try { values = await readTab(id, tabName); } catch (err) {
        if (/unable to parse range|not found/i.test(err.message || '')) continue;
        throw err;
      }
      const tabHeader = values[0] || [];
      const idx = tabHeader.map(C.canonicalHeader).indexOf(field);
      if (idx < 0) continue;
      for (let i = 1; i < values.length; i++) {
        if (String((values[i] || [])[idx] ?? '') !== oldName) continue;
        const obj = C.rowToObject(values[i], tabHeader, key);
        obj[field] = name;
        if (key === 'expenses') obj.updated_at = new Date().toISOString();
        updates.push({ range: a1(tabName, `A${i + 1}:${colLetter(tabHeader.length)}${i + 1}`), values: [C.mergeRow(values[i], tabHeader, obj, key)] });
      }
    }
  }
  await api(`${SHEETS}/${id}/values:batchUpdate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ valueInputOption: 'RAW', data: updates })
  });
  await refresh(false);
  state.panel = 'categories';
  render();
}

async function appendCategory(cat) {
  const id = sheetId();
  const values = await readTab(id, 'Categories');
  const header = values[0] && values[0].length ? values[0] : C.tabByKey('categories').headers;
  await appendRows(id, 'Categories', [C.objectToRow({ ...cat, archived: !!cat.archived }, header, 'categories')]);
}

async function addCategory(form) {
  const check = C.validateCategoryName(state.data.categories, form.name.value);
  if (!check.ok) { toast(check.error); return; }
  const cat = { name: check.name, emoji: form.emoji.value.trim() || '✨', kind: form.kind.value === 'income' ? 'income' : 'expense', archived: false };
  if (state.preview) {
    state.data.categories.push(cat);
    form.reset();
    render();
    return;
  }
  await appendCategory(cat);
  await refresh(false);
  state.panel = 'categories';
  render();
}

async function createInlineCategory(target, box) {
  const check = C.validateCategoryName(state.data.categories, box.querySelector('[name="newName"]').value);
  if (!check.ok) { toast(check.error); return; }
  const cat = { name: check.name, emoji: box.querySelector('[name="newEmoji"]').value.trim() || '✨', kind: 'expense', archived: false };
  if (!state.preview) await appendCategory(cat);
  state.data.categories.push(cat);
  if (target === 'expense') {
    const form = document.getElementById('expense-form');
    const chips = form && form.querySelector('#category-chips');
    if (chips) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.act = 'cat';
      button.dataset.value = cat.name;
      button.className = 'on';
      button.textContent = `${cat.emoji} ${cat.name}`;
      chips.querySelectorAll('[data-act="cat"]').forEach(item => item.classList.remove('on'));
      chips.insertBefore(button, chips.querySelector('[data-act="show-new-cat"]'));
      form.dataset.category = cat.name;
      readDraft(form);
      refreshDescSuggestions(form);
    }
  } else {
    const sel = document.querySelector(`select[data-cat-select="${target}"]`);
    if (sel) {
      const option = new Option(`${cat.emoji} ${cat.name}`, cat.name, true, true);
      const extra = [...sel.options].find(item => item.value === '__new__');
      sel.add(option, extra || null);
      sel.value = cat.name;
    }
    if (target === 'review') state.reviewChoice = { ...(state.reviewChoice || {}), category: cat.name };
    if (target === 'rule' && state.draft) state.draft.category = cat.name;
  }
  box.hidden = true;
  box.querySelector('[name="newName"]').value = '';
  toast('Category added');
}

async function setCategoryArchived(name, archived) {
  const book = state.data;
  const used = (book.expenses || []).some(row => !row.deleted && row.category === name) || (book.budgets || []).some(row => row.category === name);
  if (state.preview) {
    const cat = book.categories.find(item => item.name === name);
    if (cat) cat.archived = archived;
    toast(archived ? (used ? 'Hidden from pickers. Existing expenses still use this name.' : 'Hidden from pickers.') : 'Category shown again');
    render();
    return;
  }
  const values = await readTab(sheetId(), 'Categories');
  const header = values[0] && values[0].length ? values[0] : C.tabByKey('categories').headers;
  const nameIdx = header.map(C.canonicalHeader).indexOf('name');
  let rowNum = -1;
  for (let i = 1; i < values.length; i++) if (String((values[i] || [])[nameIdx] ?? '') === name) rowNum = i + 1;
  if (rowNum < 0) throw new Error('Category not found. Refresh and try again.');
  await putRow(sheetId(), 'Categories', rowNum, C.mergeRow(values[rowNum - 1], header, { archived }, 'categories'));
  const cat = book.categories.find(item => item.name === name);
  if (cat) cat.archived = archived;
  toast(archived ? (used ? 'Hidden from pickers. Existing expenses still use this name.' : 'Hidden from pickers.') : 'Category shown again');
  render();
}

function openRule(rule) {
  state.draft = rule ? {
    rule: true,
    id: rule.id,
    description: rule.description,
    amount: rule.amount ?? '',
    currency: rule.currency || baseOf(state.data),
    category: rule.category,
    tags: rule.tags || '',
    type: rule.type === 'personal' ? 'personal' : 'shared',
    owner: rule.owner || 'A',
    paid: rule.paid_by || 'A',
    split: rule.split_mode === 'custom' ? 'custom' : 'equal',
    sharePct: rule.share_a_pct ?? 50,
    frequency: rule.frequency || 'monthly',
    day: rule.day || 1,
    start: rule.start_date || C.todayISO(),
    end: rule.end_date || '',
    active: rule.active !== false
  } : {
    rule: true, id: '', description: '', amount: '', currency: baseOf(state.data), category: state.data.categories[0] && state.data.categories[0].name,
    tags: '', type: 'shared', owner: currentMe() || 'A', paid: currentMe() || 'A', split: 'equal', sharePct: 50,
    frequency: 'monthly', day: 1, start: C.todayISO(), end: '', active: true
  };
  state.panel = 'recurring';
  render();
}

async function saveRule(form) {
  const id = form.dataset.id || C.uuid();
  const rule = {
    id,
    description: form.description.value.trim(),
    amount: C.roundPennies(form.amount.value),
    currency: form.currency.value,
    category: form.category.value,
    tags: form.tags.value.trim(),
    type: form.dataset.type === 'personal' ? 'personal' : 'shared',
    owner: form.dataset.type === 'personal' ? (form.dataset.owner === 'B' ? 'B' : 'A') : '',
    paid_by: form.dataset.paid === 'B' ? 'B' : 'A',
    split_mode: form.dataset.split === 'custom' ? 'custom' : 'equal',
    share_a_pct: C.roundPennies(form.sharePct.value || 50),
    frequency: form.frequency.value,
    day: Number(form.day.value),
    start_date: form.start.value,
    end_date: form.end.value,
    active: form.active.value === 'TRUE',
    last_generated: ''
  };
  const existing = state.data.recurring.find(row => row.id === id);
  if (existing && existing.last_generated) rule.last_generated = existing.last_generated;
  if (!rule.description || !rule.amount || !rule.start_date) { toast('Description, amount, and start date are required'); return; }
  if (state.preview) {
    const index = state.data.recurring.findIndex(row => row.id === id);
    if (index >= 0) state.data.recurring[index] = rule;
    else state.data.recurring.push(rule);
    state.draft = null;
    render();
    return;
  }
  const sheet = sheetId();
  const values = await readTab(sheet, 'Recurring');
  const header = values[0] && values[0].length ? values[0] : C.tabByKey('recurring').headers;
  const rowNum = C.findRowById(values, id);
  if (rowNum < 0) await appendRows(sheet, 'Recurring', [C.objectToRow(rule, header, 'recurring')]);
  else await putRow(sheet, 'Recurring', rowNum, C.mergeRow(values[rowNum - 1], header, rule, 'recurring'));
  state.draft = null;
  await refresh(false);
  state.panel = 'recurring';
  render();
}

async function deleteRule() {
  const id = state.draft && state.draft.id;
  if (!id || !confirm('Delete this bill? Expenses already added stay in the list.')) return;
  if (state.preview) {
    state.data.recurring = state.data.recurring.filter(row => row.id !== id);
    state.draft = null;
    render();
    return;
  }
  const values = await readTab(sheetId(), 'Recurring');
  const rowNum = C.findRowById(values, id);
  if (rowNum > 1) await deleteSheetRow(sheetId(), 'Recurring', rowNum);
  state.draft = null;
  await refresh(false);
  state.panel = 'recurring';
  render();
}

async function saveBudget(form) {
  const budget = {
    id: C.uuid(),
    month: form.every.checked ? '*' : form.month.value,
    category: form.category.value,
    scope: form.scope.value,
    amount_base: C.roundPennies(form.amount.value)
  };
  if (!budget.category || !budget.amount_base) { toast('Choose a category and an amount'); return; }
  if (!form.every.checked && !budget.month) { toast('Choose a month, or tick every month'); return; }
  if (state.preview) {
    state.data.budgets.push(budget);
    state.panel = null;
    state.view = 'insights';
    render();
    return;
  }
  const id = sheetId();
  const values = await readTab(id, 'Budgets');
  const header = values[0] && values[0].length ? values[0] : C.tabByKey('budgets').headers;
  await appendRows(id, 'Budgets', [C.objectToRow(budget, header, 'budgets')]);
  state.panel = null;
  state.view = 'insights';
  await refresh(false);
}

async function deleteBudget(id) {
  if (!confirm('Remove this budget?')) return;
  if (state.preview) {
    state.data.budgets = state.data.budgets.filter(row => row.id !== id);
    render();
    return;
  }
  const values = await readTab(sheetId(), 'Budgets');
  const rowNum = C.findRowById(values, id);
  if (rowNum > 1) await deleteSheetRow(sheetId(), 'Budgets', rowNum);
  await refresh(false);
}

async function copyJoin() {
  const id = sheetId();
  if (!id) return;
  const link = joinLink(id);
  try {
    await navigator.clipboard.writeText(link);
    toast('Link copied');
  } catch {
    toast('Select the link and copy it');
  }
}

async function shareJoin() {
  const id = sheetId();
  if (!id) return;
  const link = joinLink(id);
  if (navigator.share) {
    try { await navigator.share({ title: 'Shared Expenses', text: 'Join our shared expenses', url: link }); return; } catch { /* user cancelled, or share is unavailable */ }
  }
  await copyJoin();
}

function paintList() {
  const el = document.getElementById('expense-list');
  const book = shown();
  if (el && book) el.innerHTML = expenseListHTML(book);
}

function exportCsv() {
  const book = shown();
  if (!book) return;
  const rows = C.filterExpenses(book.expenses, state.filters);
  const csv = '\uFEFF' + C.expensesToCsv(rows);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `expenses-${state.filters.month || 'all'}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function onCreate(form) {
  const nameA = form.nameA.value.trim();
  const nameB = form.nameB.value.trim();
  const email = form.email.value.trim();
  const currency = form.currency.value || 'GBP';
  if (!nameA || !nameB) { toast('Enter both names'); return; }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { toast('Enter your partner’s Gmail address'); return; }
  const button = form.querySelector('[type="submit"]');
  button.disabled = true;
  button.textContent = 'Creating…';
  try {
    const id = await createSpreadsheet({ nameA, nameB, currency });
    localStorage.setItem(LS.sheet, id);
    localStorage.setItem(LS.me, 'A');
    let shareError = '';
    try { await shareSheet(id, email); } catch (err) { shareError = err.message || 'Could not share'; }
    state.createdShareError = shareError;
    await refresh(false);
    state.panel = 'created';
    render();
  } catch (err) {
    button.disabled = false;
    button.textContent = 'Create our shared sheet';
    if (err.needAuth) { state.needAuth = true; state.screen = 'signin'; render(); return; }
    state.notice = { err: true, text: err.message || 'Could not create the sheet' };
    render();
  }
}

function onJoin(form) {
  const id = C.parseSheetId(form.join.value);
  if (!id) { toast('That does not look like a sheet link or id'); return; }
  localStorage.setItem(LS.sheet, id);
  state.notice = null;
  refresh(false);
}

function samplePending(today) {
  return [
    { row_id: 'sample-1', import_id: 'sample', uploaded_by: 'Alex', account: 'Nationwide', date: today, description: 'TESCO STORES', amount: 42.18, currency: 'GBP', direction: 'debit', suggested_category: 'Groceries', suggested_payer: 'Alex', suggested_split: '50/50', confidence: 'high', ai_note: 'Supermarket shop.', status: 'classified' },
    { row_id: 'sample-2', import_id: 'sample', uploaded_by: 'Alex', account: 'Nationwide', date: C.addDays(today, -1), description: 'CARD PAYMENT 9821', amount: 18.2, currency: 'GBP', direction: 'debit', suggested_category: '', suggested_payer: '', suggested_split: '', confidence: 'low', ai_note: 'The description is only a card payment.', status: 'classified' },
    { row_id: 'sample-3', import_id: 'sample', uploaded_by: 'Sam', account: 'Amex', date: C.addDays(today, -3), description: 'COFFEE SHOP', amount: 3.4, currency: 'GBP', direction: 'debit', suggested_category: 'Coffee', suggested_payer: 'Sam', suggested_split: 'personal', confidence: 'high', ai_note: 'Cafe.', status: 'classified' },
    { row_id: 'sample-4', import_id: 'sample', uploaded_by: 'Alex', account: 'Chase', date: C.addDays(today, -4), description: 'UNREADABLE', amount: 9, currency: 'GBP', direction: 'debit', suggested_category: '', suggested_payer: '', suggested_split: '', confidence: 'unknown', ai_note: 'Could not classify this line.', status: 'error' }
  ];
}

function pendingSignature(rows) {
  return (rows || []).map(row => [row.row_id, row.status, row.suggested_category, row.suggested_split, row.confidence, row.ai_note].join(':')).join('|');
}

function startPendingPoll() {
  clearInterval(state._poll);
  state._poll = setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    if (state.preview || state.screen !== 'app' || !Auth.saved() || !sheetId()) return;
    refreshPending();
  }, 20000);
}

async function refreshPending() {
  if (state.preview || !state.data || !sheetId() || !Auth.saved()) return;
  try {
    const values = await readTab(sheetId(), 'Pending');
    const next = C.parseTab(values, 'pending');
    const same = pendingSignature(next) === pendingSignature(state.data.pending);
    state.data.pending = next;
    if (same) return;
    if (state.panel && !['statement-wait', 'statement-review', 'import'].includes(state.panel)) return;
    render();
  } catch (err) {
    if (err.needAuth) { state.needAuth = true; if (!state.panel) render(); }
  }
}

const scriptLoads = new Map();
function loadScript(url, integrity) {
  if (scriptLoads.has(url)) return scriptLoads.get(url);
  const pending = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = url;
    script.async = true;
    script.crossOrigin = 'anonymous';
    if (integrity) script.integrity = integrity;
    script.onload = () => resolve();
    script.onerror = () => { scriptLoads.delete(url); reject(new Error('Could not load a parser library. Check your connection.')); };
    document.head.appendChild(script);
  });
  scriptLoads.set(url, pending);
  return pending;
}

function pdfItemsToText(items) {
  const rows = [];
  for (const item of items || []) {
    const y = item.transform ? item.transform[5] : 0;
    const x = item.transform ? item.transform[4] : 0;
    let row = rows.find(candidate => Math.abs(candidate.y - y) < 2);
    if (!row) { row = { y, parts: [] }; rows.push(row); }
    row.parts.push({ x, str: item.str || '' });
  }
  rows.sort((a, b) => b.y - a.y);
  return rows.map(row => row.parts.sort((a, b) => a.x - b.x).map(part => part.str).join(' ').replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}

async function extractStatementText(file) {
  const name = String(file.name || '').toLowerCase();
  const type = file.type || '';
  if (name.endsWith('.csv') || type === 'text/csv' || type === 'application/vnd.ms-excel') {
    return { kind: 'csv', text: await file.text() };
  }
  if (name.endsWith('.pdf') || type === 'application/pdf') {
    await loadScript(PDFJS_URL, PDFJS_SRI);
    const pdfjs = globalThis.pdfjsLib;
    if (!pdfjs) throw new Error('PDF support did not load.');
    pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
    const data = new Uint8Array(await file.arrayBuffer());
    const doc = await pdfjs.getDocument({ data }).promise;
    const pages = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      pages.push(pdfItemsToText(content.items));
    }
    return { kind: 'text', text: pages.join('\n') };
  }
  let blob = file;
  if (name.endsWith('.heic') || name.endsWith('.heif') || type === 'image/heic' || type === 'image/heif') {
    await loadScript(HEIC_URL, HEIC_SRI);
    if (!globalThis.heic2any) throw new Error('This phone could not read the HEIC photo.');
    const converted = await globalThis.heic2any({ blob: file, toType: 'image/jpeg', quality: 0.9 });
    blob = Array.isArray(converted) ? converted[0] : converted;
  }
  await loadScript(TESS_URL, TESS_SRI);
  if (!globalThis.Tesseract) throw new Error('Text recognition did not load.');
  const worker = await globalThis.Tesseract.createWorker('eng');
  try {
    const result = await worker.recognize(blob);
    return { kind: 'text', text: (result && result.data && result.data.text) || '' };
  } finally {
    await worker.terminate();
    blob = null;
  }
}

function openImport() {
  state.panel = 'import';
  state.importLines = null;
  state.importSkipped = [];
  state.importStatus = '';
  state.importAccount = S.accountChoices(state.data.settings)[0] || '';
  render();
}

async function handleStatementFile(file) {
  if (!file || !state.data) return;
  state.importStatus = 'Reading the statement…';
  state.importLines = null;
  render();
  try {
    const extracted = await extractStatementText(file);
    const parsed = extracted.kind === 'csv' ? S.parseCsv(extracted.text) : S.parseStatementText(extracted.text);
    const prepared = S.dedupeTransactions(parsed, state.data.expenses, state.data.pending, state.importAccount);
    state.importLines = prepared.accepted;
    state.importSkipped = prepared.skipped;
    state.importStatus = parsed.length ? '' : (!String(extracted.text || '').trim()
      ? 'No text found in that file. If the PDF is a scan or photo, import the image itself.'
      : 'No transactions found. Try a CSV, or a clearer photo of the statement.');
  } catch (err) {
    state.importStatus = err.message || 'Could not read that file.';
    state.importLines = null;
  }
  render();
}

function collectImportEdits() {
  if (!state.importLines) return;
  document.querySelectorAll('[data-line]').forEach(input => {
    const line = state.importLines[Number(input.dataset.line)];
    if (!line) return;
    if (input.name === 'amount') line.amount = input.value;
    if (input.name === 'description') line.description = input.value;
  });
}

async function sendImport() {
  collectImportEdits();
  const book = state.data;
  const lines = (state.importLines || []).filter(line => Number(String(line.amount).replace(/,/g, '')) !== 0);
  const prepared = S.dedupeTransactions(lines.map(line => ({
    ...line,
    amount: Math.abs(Number(String(line.amount).replace(/,/g, ''))),
    account: state.importAccount
  })), book.expenses, book.pending, state.importAccount);
  if (!prepared.accepted.length) { toast(prepared.skipped.length ? 'Those lines are already imported' : 'Nothing to send'); return; }
  const importId = C.uuid();
  const table = S.buildPendingRows(prepared.accepted, { importId, uploadedBy: meName(book) });
  state.importId = importId;
  state.importLines = null;
  state.importSkipped = prepared.skipped;
  if (state.preview) {
    book.pending = book.pending || [];
    table.forEach(row => book.pending.push(C.rowToObject(row, C.tabByKey('pending').headers, 'pending')));
    state.panel = 'statement-wait';
    render();
    return;
  }
  await appendRows(sheetId(), 'Pending', table);
  state.panel = 'statement-wait';
  await refreshPending();
  render();
}

function simulateAi() {
  const id = state.importId;
  for (const row of state.data.pending || []) {
    if (row.status !== 'new') continue;
    if (id && row.import_id !== id) continue;
    const text = String(row.description || '').toLowerCase();
    if (/tesco|sainsbury|grocery/.test(text)) Object.assign(row, { suggested_category: 'Groceries', suggested_payer: row.uploaded_by, suggested_split: '50/50', confidence: 'high', ai_note: 'Sample classification only.', status: 'classified' });
    else if (/coffee|starbucks/.test(text)) Object.assign(row, { suggested_category: 'Coffee', suggested_payer: row.uploaded_by, suggested_split: 'personal', confidence: 'high', ai_note: 'Sample classification only.', status: 'classified' });
    else if (/payment received|thank you/.test(text)) Object.assign(row, { suggested_category: 'Other', suggested_payer: row.uploaded_by, suggested_split: 'skip', confidence: 'high', ai_note: 'Sample: this looks like money in.', status: 'classified' });
    else Object.assign(row, { suggested_category: '', suggested_payer: '', suggested_split: '', confidence: 'low', ai_note: 'Sample classification could not tell.', status: 'classified' });
  }
  state.panel = 'statement-review';
  state.reviewIndex = 0;
  state.reviewEditing = false;
  state.reviewChoice = null;
  render();
}

function openReview() {
  state.panel = 'statement-review';
  state.reviewIndex = 0;
  state.reviewEditing = false;
  state.reviewChoice = null;
  render();
}

function currentReviewRow() {
  const queue = S.reviewQueue((state.data && state.data.pending) || []);
  if (!queue.length) return null;
  const index = Math.min(Math.max(state.reviewIndex || 0, 0), queue.length - 1);
  state.reviewIndex = index;
  return queue[index];
}

function advanceReview() {
  const queue = S.reviewQueue((state.data && state.data.pending) || []);
  state.reviewChoice = null;
  state.reviewEditing = false;
  if (!queue.length) { state.panel = null; render(); return; }
  if (state.reviewIndex >= queue.length) state.reviewIndex = queue.length - 1;
  render();
}

function readReviewChoice() {
  const form = document.getElementById('review-edit');
  if (!form) return state.reviewChoice || {};
  state.reviewChoice = {
    category: form.category.value,
    payer: form.payer.value,
    split: form.split.value,
    customBy: form.customBy ? form.customBy.value : 'percent',
    customValue: form.customValue ? form.customValue.value : '',
    fxRate: form.fxRate ? form.fxRate.value : ''
  };
  return state.reviewChoice;
}

async function deletePendingIds(rowIds) {
  const drop = new Set(rowIds);
  if (state.preview) {
    state.data.pending = (state.data.pending || []).filter(row => !drop.has(row.row_id));
    return;
  }
  const values = await readTab(sheetId(), 'Pending');
  const numbers = rowIds.map(id => S.findPendingRow(values, id)).filter(n => n > 1).sort((a, b) => b - a);
  if (!numbers.length) return;
  const meta = await api(`${SHEETS}/${sheetId()}?fields=sheets.properties`);
  const sheet = (meta.sheets || []).find(item => item.properties.title === 'Pending');
  if (!sheet) throw new Error('The Pending tab is missing.');
  await api(`${SHEETS}/${sheetId()}:batchUpdate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      requests: numbers.map(n => ({ deleteDimension: { range: { sheetId: sheet.properties.sheetId, dimension: 'ROWS', startIndex: n - 1, endIndex: n } } }))
    })
  });
  state.data.pending = (state.data.pending || []).filter(row => !drop.has(row.row_id));
}

async function confirmReview(row, choice, quiet) {
  const book = state.data;
  const decision = S.expenseFromPending(row, {
    ...(choice || {}),
    createdBy: meName(book),
    payerKey: currentMe() || 'A'
  }, book.settings, book.categories);
  if (decision.skip) { await skipReview(row, quiet); return; }
  if (!decision.ok) {
    toast(decision.error);
    state.reviewEditing = true;
    render();
    return;
  }
  try {
    if (!state.preview) await persistExpense(decision.expense);
    else book.expenses.push(decision.expense);
    await deletePendingIds([row.row_id]);
    if (!quiet) toast('Saved');
  } catch (err) {
    if (err && /already/i.test(err.message || '')) {
      await deletePendingIds([row.row_id]);
      toast('Already in the sheet');
    } else {
      toast((err && err.message) || 'Could not save');
      return;
    }
  }
  if (!quiet) advanceReview();
}

async function skipReview(row, quiet) {
  await deletePendingIds([row.row_id]);
  if (!quiet) { toast('Skipped'); advanceReview(); }
}

async function confirmAllHigh() {
  const rows = S.highConfidenceRows(state.data.pending || []);
  if (!rows.length) { toast('No high-confidence rows'); return; }
  for (const row of rows) await confirmReview(row, {}, true);
  toast(`Confirmed ${rows.length}`);
  state.reviewIndex = 0;
  advanceReview();
}

async function retryPending(row) {
  if (!row || row.status !== 'error') return;
  if (!S.mayUpdatePending(row.status, S.AI_COLUMNS)) return;
  if (state.preview) {
    Object.assign(row, { status: 'new', suggested_category: '', suggested_payer: '', suggested_split: '', confidence: '', ai_note: '' });
    toast('Sent back for classification');
    advanceReview();
    return;
  }
  const values = await readTab(sheetId(), 'Pending');
  const rowNumber = S.findPendingRow(values, row.row_id);
  if (rowNumber < 0) { toast('That row has gone'); return; }
  const header = values[0];
  const current = C.rowToObject(values[rowNumber - 1], header, 'pending');
  if (!S.mayUpdatePending(current.status, S.AI_COLUMNS)) { toast('That row is still being classified'); return; }
  const merged = C.mergeRow(values[rowNumber - 1], header, {
    suggested_category: '', suggested_payer: '', suggested_split: '', confidence: '', ai_note: '', status: 'new'
  }, 'pending');
  await putRow(sheetId(), 'Pending', rowNumber, merged);
  toast('Sent back for classification');
  await refreshPending();
  advanceReview();
}

function importPanel(book) {
  const accounts = S.accountChoices(book.settings);
  const lines = state.importLines || [];
  const skipped = state.importSkipped || [];
  const list = lines.map((line, index) => `<div class="import-line">
      <input name="description" data-line="${index}" value="${esc(line.description)}" aria-label="Description">
      <input name="amount" data-amount data-line="${index}" inputmode="none" readonly value="${esc(line.amount)}" aria-label="Amount">
      <button type="button" class="linkish" data-act="flip-direction" data-line="${index}">${line.direction === 'credit' ? 'In' : 'Out'}</button>
      <button type="button" class="linkish" data-act="drop-line" data-line="${index}">Delete</button>
    </div>`).join('');
  return sheetWrap('Import statement', `<p class="fine">The file is read on this phone and then discarded. It is not saved to Drive or this browser.</p>
    <label class="field"><span>Account</span><select id="import-account">${accounts.map(name => `<option ${name === state.importAccount ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select></label>
    <label class="field"><span>Statement</span><input id="statement-file" type="file" accept=".csv,text/csv,.pdf,application/pdf,.png,.jpg,.jpeg,.heic,.heif,image/*"></label>
    ${state.importStatus ? `<div class="notice">${esc(state.importStatus)}</div>` : ''}
    ${lines.length ? `<h3>Here's what I extracted</h3>${list}` : ''}
    ${skipped.length ? `<p class="fine">${skipped.length} duplicate line${skipped.length === 1 ? '' : 's'} skipped. ${esc(skipped.slice(0, 3).map(row => row.description).join(', '))}</p>` : ''}
    ${lines.length ? '<button class="primary" type="button" data-act="send-import">Send for classification</button>' : ''}
    <p class="fine"><button class="linkish" type="button" data-act="edit-accounts">Edit accounts</button></p>`);
}

function waitPanel(book) {
  const mine = (book.pending || []).filter(row => state.importId && row.import_id === state.importId);
  const waiting = mine.filter(row => row.status === 'new').length;
  const ready = mine.filter(row => row.status === 'classified').length;
  return sheetWrap('Classifying', `<div class="card">
      <p>${waiting ? 'AI is classifying, usually a few minutes; you can leave and come back.' : 'Classification is ready.'}</p>
      <p class="fine">${waiting} still waiting${ready ? `, ${ready} ready to review` : ''}.</p>
      ${state.preview ? '<button class="btn" type="button" data-act="simulate-ai">Simulate AI reply</button>' : ''}
      <button class="primary" type="button" data-act="review-pending" style="margin-top:8px">Review what is ready</button>
    </div>`);
}

function reviewPanel(book) {
  const queue = S.reviewQueue(book.pending || []);
  if (!queue.length) return sheetWrap('Review', '<p>Nothing is waiting for review.</p>');
  const index = Math.min(state.reviewIndex || 0, queue.length - 1);
  state.reviewIndex = index;
  const row = queue[index];
  const choice = state.reviewChoice || {};
  const confidence = row.status === 'error' ? 'error' : (row.confidence || 'unknown');
  const attention = row.status === 'error' || confidence !== 'high' || !row.suggested_category;
  const payer = choice.payer || row.suggested_payer || row.uploaded_by || meName(book);
  const split = choice.split || row.suggested_split || '50/50';
  const category = choice.category || row.suggested_category || '';
  const names = [C.personName(book.settings, 'A'), C.personName(book.settings, 'B')];
  const base = baseOf(book);
  const foreign = row.currency && row.currency !== base;
  const high = S.highConfidenceRows(book.pending).length;
  return sheetWrap('Review', `<p class="fine">${index + 1} of ${queue.length}${high ? ` · ${high} high confidence` : ''}</p>
    <article class="card review-card ${attention ? 'attention' : ''}" data-review-card>
      <div class="day-head"><strong>${esc(dayLabel(row.date))}</strong><span class="conf ${esc(confidence)}">${esc(confidence)}</span></div>
      <h3>${esc(row.description)}</h3>
      <p>${esc(C.formatMoney(row.amount, row.currency || 'GBP'))} ${row.direction === 'credit' ? 'in' : 'out'} · ${esc(row.account)}</p>
      <p class="fine">Payer ${esc(payer || 'not set')} · ${esc(split || '50/50')}${category ? ` · ${esc(category)}` : ''}</p>
      ${row.ai_note ? `<p>${esc(row.ai_note)}</p>` : ''}
      ${attention ? '<p class="fine">This one needs a category before it can be confirmed.</p>' : ''}
      ${state.reviewEditing || row.status === 'error' && state.reviewEditing ? '' : ''}
      ${state.reviewEditing ? `<form id="review-edit">
        <label class="field"><span>Category</span><select name="category" data-cat-select="review"><option value="">Choose</option>${categoryOptions(book, category)}</select>${newCategoryBox('review')}</label>
        <label class="field"><span>Payer</span><select name="payer">${names.map(name => `<option ${name === payer ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select></label>
        <label class="field"><span>Split</span><select name="split">
          <option value="50/50" ${split === '50/50' ? 'selected' : ''}>50/50</option>
          <option value="personal" ${split === 'personal' ? 'selected' : ''}>Personal</option>
          <option value="custom" ${split === 'custom' ? 'selected' : ''}>Custom</option>
        </select></label>
        <label class="field"><span>Custom split for ${esc(C.personName(book.settings, 'A'))}</span>
          <select name="customBy"><option value="percent" ${(choice.customBy || 'percent') === 'percent' ? 'selected' : ''}>Percent</option><option value="amount" ${choice.customBy === 'amount' ? 'selected' : ''}>Amount</option></select>
          <input name="customValue" data-amount inputmode="none" readonly value="${esc(choice.customValue || '')}" placeholder="50" aria-label="Custom split value">
        </label>
        ${foreign ? `<label class="field"><span>Rate to ${esc(base)}</span><input name="fxRate" inputmode="decimal" value="${esc(choice.fxRate || '')}"></label>` : ''}
      </form>` : ''}
      <div class="row-actions">
        <button type="button" class="btn" data-act="review-prev">Prev</button>
        <button type="button" class="btn" data-act="review-next">Next</button>
      </div>
      <div class="stack" style="margin-top:8px">
        ${row.status === 'error' ? '<button class="btn" type="button" data-act="retry-pending">Retry classification</button>' : ''}
        <button class="btn" type="button" data-act="edit-review">${state.reviewEditing ? 'Hide edit' : 'Edit'}</button>
        <button class="primary" type="button" data-act="confirm-review">Confirm</button>
        <button class="danger" type="button" data-act="skip-review">Skip</button>
        ${high ? `<button class="btn" type="button" data-act="confirm-high">Confirm all high-confidence (${high})</button>` : ''}
      </div>
    </article>`);
}

function accountsPanel(book) {
  const list = S.accountChoices(book.settings).join('\n');
  return sheetWrap('Accounts', `<form id="accounts-form">
    <label class="field"><span>One account per line</span><textarea name="accounts">${esc(list)}</textarea></label>
    <button class="primary" type="submit">Save accounts</button>
  </form>`);
}

async function saveAccounts(form) {
  const value = S.formatAccountList(String(form.accounts.value || '').split(/\n|,/));
  if (state.preview) {
    const extra = state.data.settings._extra || [];
    const existing = extra.find(item => item.key === 'accounts');
    if (existing) existing.value = value;
    else extra.push({ key: 'accounts', value });
    state.data.settings._extra = extra;
    state.panel = 'import';
    render();
    return;
  }
  const values = await readTab(sheetId(), 'Settings');
  const rows = C.parseTab(values.length ? values : [C.tabByKey('settings').headers], 'settings');
  const map = new Map(rows.map(row => [row.key, row.value]));
  map.set('accounts', value);
  const table = [['key', 'value'], ...[...map.entries()].map(([key, item]) => [key, item])];
  await api(`${SHEETS}/${sheetId()}/values/${encodeURIComponent(a1('Settings', 'A1:B200'))}:clear`, { method: 'POST' });
  await api(`${SHEETS}/${sheetId()}/values/${encodeURIComponent(a1('Settings', 'A1'))}?valueInputOption=RAW`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ values: table })
  });
  state.panel = null;
  await refresh(false);
}

document.body.addEventListener('click', event => {
  const el = event.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;
  if (act === 'dismiss') { state.notice = null; render(); return; }
  if (act === 'signin') { signIn('', false); return; }
  if (act === 'continue' || act === 'stay') { signIn('', true); return; }
  if (act === 'other') { signIn('select_account', false); return; }
  if (act === 'preview') { enterPreview(); return; }
  if (act === 'leave-preview') { state.preview = false; state.data = null; state.panel = null; boot(); return; }
  if (act === 'signout') { signOut(); return; }
  if (act === 'refresh') { refresh(true); return; }
  if (act === 'view') { state.view = el.dataset.view; state.panel = null; render(); return; }
  if (act === 'add') { openExpense(null); return; }
  if (act === 'edit') { const book = shown(); const row = book && book.expenses.find(item => item.id === el.dataset.id); if (row) openExpense(row); return; }
  if (act === 'close') { state.panel = null; state.draft = null; render(); return; }
  if (act === 'seg') {
    const form = el.closest('form');
    if (!form) return;
    form.dataset[el.dataset.key] = el.dataset.value;
    form.querySelectorAll(`[data-act="seg"][data-key="${el.dataset.key}"]`).forEach(button => button.classList.toggle('on', button === el));
    if (form.id === 'expense-form') { syncExpenseBits(form); readDraft(form); }
    if (form.id === 'rule-form') {
      const owner = form.querySelector('[data-owner-row]');
      if (owner) owner.hidden = form.dataset.type !== 'personal';
    }
    return;
  }
  if (act === 'cat') {
    const form = el.closest('form');
    form.dataset.category = el.dataset.value;
    form.querySelectorAll('[data-act="cat"]').forEach(button => button.classList.toggle('on', button === el));
    readDraft(form);
    if (form.id === 'expense-form') refreshDescSuggestions(form);
    return;
  }
  if (act === 'use-desc') {
    const form = el.closest('#expense-form');
    if (!form || state.editingId) return;
    form.description.value = el.dataset.value || '';
    readDraft(form);
    refreshDescSuggestions(form);
    form.description.focus();
    return;
  }
  if (act === 'add-tag') {
    const form = el.closest('form');
    const tags = form.tags.value.split(',').map(t => t.trim()).filter(Boolean);
    if (!tags.includes(el.dataset.value)) tags.push(el.dataset.value);
    form.tags.value = tags.join(', ');
    readDraft(form);
    return;
  }
  if (act === 'delete-expense') { onDeleteExpense(); return; }
  if (act === 'settle') { state.panel = 'settle'; render(); return; }
  if (act === 'delete-settlement') {
    const book = state.data;
    const row = book.settlements.find(item => item.id === el.dataset.id);
    if (!row || !confirm('Delete this settlement?')) return;
    persistSettlement({ ...row, deleted: true }).then(() => state.preview ? render() : refresh(false)).catch(err => toast(err.message || 'Could not delete'));
    return;
  }
  if (act === 'who') { localStorage.setItem(LS.me, el.dataset.who === 'B' ? 'B' : 'A'); render(); return; }
  if (act === 'edit-names') { state.panel = 'names'; render(); return; }
  if (act === 'categories') { state.panel = 'categories'; render(); return; }
  if (act === 'recurring') { state.draft = null; state.panel = 'recurring'; render(); return; }
  if (act === 'new-rule') { openRule(null); return; }
  if (act === 'edit-rule') { const rule = state.data.recurring.find(item => item.id === el.dataset.id); if (rule) openRule(rule); return; }
  if (act === 'delete-rule') { deleteRule().catch(err => toast(err.message || 'Could not delete')); return; }
  if (act === 'save-cat') {
    const row = el.closest('.cat-row');
    saveCategory(el.dataset.old, row.querySelector('[data-name]').value, row.querySelector('[data-emoji]').value).catch(err => toast(err.message || 'Could not save'));
    return;
  }
  if (act === 'archive-cat' || act === 'unarchive-cat') {
    setCategoryArchived(el.dataset.cat, act === 'archive-cat').catch(err => toast(err.message || 'Could not update'));
    return;
  }
  if (act === 'show-new-cat') {
    const box = document.querySelector(`[data-new-cat="${el.dataset.target}"]`);
    if (box) { box.hidden = false; const field = box.querySelector('[name="newName"]'); if (field) field.focus(); }
    return;
  }
  if (act === 'create-inline-cat') {
    const box = el.closest('[data-new-cat]');
    if (box) createInlineCategory(el.dataset.target, box).catch(err => toast(err.message || 'Could not add'));
    return;
  }
  if (act === 'add-budget') { state.panel = 'budget'; render(); return; }
  if (act === 'delete-budget') { deleteBudget(el.dataset.id).catch(err => toast(err.message || 'Could not remove')); return; }
  if (act === 'go-insights') { state.view = 'insights'; render(); return; }
  if (act === 'copy-link') { copyJoin(); return; }
  if (act === 'share-link') { shareJoin(); return; }
  if (act === 'export') { exportCsv(); return; }
  if (act === 'clear-filters') { state.filters = { q: '', month: '', category: '', tag: '', person: '', type: '', account: '' }; render(); return; }
  if (act === 'discard-outbox') { writeOutbox([]); toast('Unsynced changes discarded'); refresh(false); return; }
  if (act === 'import-statement') { openImport(); return; }
  if (act === 'review-pending') { openReview(); return; }
  if (act === 'edit-accounts') { state.panel = 'accounts'; render(); return; }
  if (act === 'send-import') { sendImport().catch(err => toast(err.message || 'Could not send')); return; }
  if (act === 'simulate-ai') { simulateAi(); return; }
  if (act === 'drop-line') {
    collectImportEdits();
    state.importLines.splice(Number(el.dataset.line), 1);
    render();
    return;
  }
  if (act === 'flip-direction') {
    collectImportEdits();
    const line = state.importLines[Number(el.dataset.line)];
    if (line) line.direction = line.direction === 'credit' ? 'debit' : 'credit';
    render();
    return;
  }
  if (act === 'review-next') { state.reviewIndex = (state.reviewIndex || 0) + 1; state.reviewChoice = null; state.reviewEditing = false; render(); return; }
  if (act === 'review-prev') { state.reviewIndex = Math.max(0, (state.reviewIndex || 0) - 1); state.reviewChoice = null; state.reviewEditing = false; render(); return; }
  if (act === 'edit-review') { if (state.reviewEditing) readReviewChoice(); state.reviewEditing = !state.reviewEditing; render(); return; }
  if (act === 'confirm-review') { const row = currentReviewRow(); if (row) confirmReview(row, state.reviewEditing ? readReviewChoice() : (state.reviewChoice || {})).catch(err => toast(err.message || 'Could not save')); return; }
  if (act === 'skip-review') { const row = currentReviewRow(); if (row) skipReview(row).catch(err => toast(err.message || 'Could not skip')); return; }
  if (act === 'confirm-high') { confirmAllHigh().catch(err => toast(err.message || 'Could not confirm')); return; }
  if (act === 'retry-pending') { const row = currentReviewRow(); if (row) retryPending(row).catch(err => toast(err.message || 'Could not retry')); return; }
});

document.body.addEventListener('focusin', event => {
  if (event.target.dataset && event.target.dataset.catSelect && event.target.value !== '__new__') event.target.dataset.prev = event.target.value;
});

document.body.addEventListener('input', event => {
  if (event.target.id === 'q') { state.filters.q = event.target.value; paintList(); return; }
  const form = event.target.closest('#expense-form');
  if (form) {
    readDraft(form);
    updateSplitPreview(form);
    if (!state.editingId && event.target.name === 'description') refreshDescSuggestions(form);
  }
});

document.body.addEventListener('change', event => {
  const id = event.target.id;
  if (id === 'f-month') state.filters.month = event.target.value;
  else if (id === 'f-category') state.filters.category = event.target.value;
  else if (id === 'f-tag') state.filters.tag = event.target.value;
  else if (id === 'f-person') state.filters.person = event.target.value;
  else if (id === 'f-type') state.filters.type = event.target.value;
  else if (id === 'f-account') state.filters.account = event.target.value;
  else if (id === 'insight-month') { state.month = event.target.value || state.month; render(); return; }
  else if (id === 'import-account') { state.importAccount = event.target.value; return; }
  else if (id === 'statement-file') { const file = event.target.files && event.target.files[0]; event.target.value = ''; handleStatementFile(file); return; }
  else if (event.target.dataset && event.target.dataset.catSelect && event.target.value === '__new__') {
    const target = event.target.dataset.catSelect;
    event.target.value = event.target.dataset.prev || '';
    const box = event.target.closest('form, .sheet') && event.target.closest('form, .sheet').querySelector(`[data-new-cat="${target}"]`);
    if (box) { box.hidden = false; const field = box.querySelector('[name="newName"]'); if (field) field.focus(); }
    return;
  }
  else {
    const form = event.target.closest('#expense-form');
    if (form && (event.target.name === 'currency' || event.target.name === 'date')) fillRate(form);
    return;
  }
  paintList();
});

document.body.addEventListener('submit', event => {
  event.preventDefault();
  const form = event.target;
  if (form.id === 'setup-form') onCreate(form);
  else if (form.id === 'join-form') onJoin(form);
  else if (form.id === 'expense-form') onSaveExpense(form);
  else if (form.id === 'settle-form') onSaveSettlement(form);
  else if (form.id === 'names-form') saveNames(form).catch(err => toast(err.message || 'Could not save'));
  else if (form.id === 'category-add') addCategory(form).catch(err => toast(err.message || 'Could not add'));
  else if (form.id === 'rule-form') saveRule(form).catch(err => toast(err.message || 'Could not save'));
  else if (form.id === 'budget-form') saveBudget(form).catch(err => toast(err.message || 'Could not save'));
  else if (form.id === 'accounts-form') saveAccounts(form).catch(err => toast(err.message || 'Could not save'));
});

document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && keypadState.input) { closeKeypad(); return; }
  if (event.key === 'Escape' && state.panel) { state.panel = null; state.draft = null; render(); }
});

document.addEventListener('pointerdown', event => {
  const input = event.target.closest && event.target.closest('input[data-amount]');
  if (!input || input.dataset.systemKey === '1') return;
  event.preventDefault();
  openKeypad(input);
}, true);

document.addEventListener('focusin', event => {
  const input = event.target.closest && event.target.closest('input[data-amount]');
  if (!input || input.dataset.systemKey === '1') return;
  openKeypad(input);
});

document.addEventListener('focusout', event => {
  const input = event.target.closest && event.target.closest('input[data-amount]');
  if (!input || input.dataset.systemKey !== '1') return;
  input.dataset.systemKey = '';
  input.readOnly = true;
  input.inputMode = 'none';
});

let pullY = null;
let reviewX = null;
document.addEventListener('touchstart', event => {
  if (state.screen !== 'app' || state.panel || window.scrollY > 8) { pullY = null; }
  else pullY = event.touches[0].clientY;
  reviewX = event.target.closest('[data-review-card]') ? event.touches[0].clientX : null;
}, { passive: true });
document.addEventListener('touchend', event => {
  if (pullY !== null) {
    const dy = event.changedTouches[0].clientY - pullY;
    pullY = null;
    if (dy > 80) refresh(true);
  }
  if (reviewX !== null && state.panel === 'statement-review') {
    const dx = event.changedTouches[0].clientX - reviewX;
    reviewX = null;
    if (dx <= -70) { state.reviewIndex = (state.reviewIndex || 0) + 1; state.reviewChoice = null; state.reviewEditing = false; render(); }
    else if (dx >= 70) { state.reviewIndex = Math.max(0, (state.reviewIndex || 0) - 1); state.reviewChoice = null; state.reviewEditing = false; render(); }
  } else reviewX = null;
}, { passive: true });

matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (state.screen === 'app' && state.view === 'insights') render();
});

window.addEventListener('online', () => { state.offline = false; if (state.screen === 'app' && !state.preview) refresh(false); });
window.addEventListener('offline', () => { state.offline = true; if (state.panel) toast('You are offline'); else render(); });

if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});

const keypadState = { input: null, expr: '', invalid: false };

function ensureKeypad() {
  if (document.getElementById('amount-keypad')) return;
  const root = document.createElement('div');
  root.id = 'amount-keypad';
  root.className = 'keypad';
  root.hidden = true;
  root.innerHTML = `<button type="button" class="keypad-backdrop" data-key="dismiss" aria-label="Dismiss keypad"></button>
    <div class="keypad-sheet" role="group" aria-label="Amount keypad">
      <div class="keypad-top">
        <div class="keypad-display" id="keypad-display" aria-live="polite">0</div>
        <button type="button" class="keypad-key keypad-ghost" data-key="dismiss" aria-label="Close keypad">✕</button>
      </div>
      <p class="keypad-hint" id="keypad-hint"></p>
      <div class="keypad-grid">
        ${['7','8','9','÷','4','5','6','×','1','2','3','−','0','.','⌫','+'].map(key => {
          const label = key === '⌫' ? 'Backspace' : key === '÷' ? 'Divide' : key === '×' ? 'Multiply' : key === '−' ? 'Minus' : key === '+' ? 'Plus' : key;
          return `<button type="button" class="keypad-key" data-key="${key}" aria-label="${label}">${key}</button>`;
        }).join('')}
        <button type="button" class="keypad-key" data-key="AC" aria-label="Clear">AC</button>
        <button type="button" class="keypad-key keypad-ghost" data-key="keyboard" aria-label="Use the system keyboard">⌨</button>
        <button type="button" class="keypad-key keypad-enter" data-key="enter" aria-label="Enter">Enter</button>
      </div>
    </div>`;
  document.body.appendChild(root);
  root.addEventListener('click', event => {
    const button = event.target.closest('[data-key]');
    if (!button) return;
    onKeypadKey(button.dataset.key);
  });
}

function keypadCurrentNumber(expr) {
  const match = String(expr).match(/(?:^|[+−×÷])([^+\-−×÷]*)$/);
  return match ? match[1] : '';
}

function paintKeypad() {
  const display = document.getElementById('keypad-display');
  const hint = document.getElementById('keypad-hint');
  const sheet = document.querySelector('#amount-keypad .keypad-sheet');
  if (!display) return;
  display.textContent = keypadState.expr || '0';
  display.classList.toggle('empty', !keypadState.expr);
  if (hint) hint.textContent = keypadState.invalid ? 'That expression is not a valid amount.' : '';
  if (sheet) sheet.classList.toggle('invalid', keypadState.invalid);
}

function openKeypad(input) {
  if (!input || input.dataset.systemKey === '1') return;
  ensureKeypad();
  keypadState.input = input;
  keypadState.expr = String(input.value || '').trim();
  keypadState.invalid = false;
  document.querySelectorAll('input[data-amount].keypad-target').forEach(el => el.classList.remove('keypad-target'));
  input.classList.add('keypad-target');
  input.readOnly = true;
  input.inputMode = 'none';
  const panel = document.getElementById('amount-keypad');
  panel.hidden = false;
  paintKeypad();
  input.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function closeKeypad() {
  const panel = document.getElementById('amount-keypad');
  if (panel) panel.hidden = true;
  if (keypadState.input) keypadState.input.classList.remove('keypad-target');
  keypadState.input = null;
  keypadState.invalid = false;
}

function writeKeypadResult(value) {
  const input = keypadState.input;
  if (!input) return;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function onKeypadKey(key) {
  if (key === 'dismiss') { closeKeypad(); return; }
  const input = keypadState.input;
  if (!input || !input.isConnected) { closeKeypad(); return; }
  if (key === 'keyboard') {
    input.dataset.systemKey = '1';
    input.readOnly = false;
    input.inputMode = 'decimal';
    closeKeypad();
    input.focus();
    return;
  }
  if (key === 'AC') { keypadState.expr = ''; keypadState.invalid = false; paintKeypad(); return; }
  if (key === '⌫') { keypadState.expr = keypadState.expr.slice(0, -1); keypadState.invalid = false; paintKeypad(); return; }
  if (key === 'enter') {
    const result = C.evalAmountExpression(keypadState.expr);
    if (result === null) { keypadState.invalid = true; paintKeypad(); return; }
    writeKeypadResult(result.toFixed(2));
    closeKeypad();
    return;
  }
  const expr = keypadState.expr;
  const op = key === '÷' || key === '×' || key === '−' || key === '+';
  if (op) {
    if (!expr || /[+−×÷]$/.test(expr) || keypadCurrentNumber(expr).endsWith('.')) return;
    keypadState.expr += key;
  } else if (key === '.') {
    if (keypadCurrentNumber(expr).includes('.')) return;
    keypadState.expr += expr && !/[+−×÷]$/.test(expr) ? '.' : '0.';
  } else {
    keypadState.expr += key;
  }
  keypadState.invalid = false;
  paintKeypad();
}

function boot() {
  consumeJoin();
  Auth.init().catch(() => {});
  startPendingPoll();
  const id = sheetId();
  const cached = id ? loadCache(id) : null;
  if (cached) { state.data = cached; state.screen = 'app'; render(); }
  if (Auth.saved()) {
    Auth.schedule();
    if (id) refresh(false);
    else { state.screen = 'setup'; render(); }
    return;
  }
  if (state.data) { state.needAuth = true; state.screen = 'app'; render(); return; }
  state.screen = 'signin';
  render();
}

boot();
