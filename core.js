/**
 * Pure shared-expense logic. No DOM and no network.
 * Unit-tested with `node --test tests/*.test.mjs`.
 */

export const SCHEMA_VERSION = 1;

export const TOKEN_SKEW_MS = 2 * 60 * 1000;
export const TOKEN_WARN_MS = 5 * 60 * 1000;

export const TABS = [
  {
    key: 'expenses',
    name: 'Expenses',
    headers: ['id', 'date', 'description', 'merchant', 'amount', 'currency', 'fx_rate_to_base', 'amount_base', 'category', 'tags', 'type', 'owner', 'paid_by', 'split_mode', 'share_a', 'share_b', 'account', 'source', 'source_ref', 'recurring_id', 'notes', 'created_by', 'created_at', 'updated_at', 'deleted']
  },
  {
    key: 'settlements',
    name: 'Settlements',
    headers: ['id', 'date', 'from', 'to', 'amount', 'currency', 'amount_base', 'note', 'created_by', 'created_at', 'deleted']
  },
  {
    key: 'recurring',
    name: 'Recurring',
    headers: ['id', 'description', 'amount', 'currency', 'category', 'tags', 'type', 'owner', 'paid_by', 'split_mode', 'share_a_pct', 'frequency', 'day', 'start_date', 'end_date', 'active', 'last_generated']
  },
  {
    key: 'budgets',
    name: 'Budgets',
    headers: ['id', 'month', 'category', 'scope', 'amount_base']
  },
  {
    key: 'categories',
    name: 'Categories',
    headers: ['name', 'emoji', 'kind', 'archived']
  },
  {
    key: 'settings',
    name: 'Settings',
    headers: ['key', 'value']
  },
  {
    key: 'pending',
    name: 'Pending',
    headers: ['row_id', 'import_id', 'uploaded_by', 'account', 'date', 'description', 'amount', 'currency', 'direction', 'suggested_category', 'suggested_payer', 'suggested_split', 'confidence', 'ai_note', 'status']
  }
];

const NUM_FIELDS = {
  expenses: new Set(['amount', 'fx_rate_to_base', 'amount_base', 'share_a', 'share_b']),
  settlements: new Set(['amount', 'amount_base']),
  recurring: new Set(['amount', 'share_a_pct', 'day']),
  budgets: new Set(['amount_base']),
  pending: new Set(['amount'])
};

const BOOL_FIELDS = {
  expenses: new Set(['deleted']),
  settlements: new Set(['deleted']),
  recurring: new Set(['active']),
  categories: new Set(['archived'])
};

export const SEED_CATEGORIES = [
  { name: 'Rent/Mortgage', emoji: '🏠', kind: 'expense' },
  { name: 'Bills & Utilities', emoji: '💡', kind: 'expense' },
  { name: 'Council Tax', emoji: '🏛️', kind: 'expense' },
  { name: 'Groceries', emoji: '🛒', kind: 'expense' },
  { name: 'Eating Out', emoji: '🍽️', kind: 'expense' },
  { name: 'Coffee', emoji: '☕', kind: 'expense' },
  { name: 'Transport', emoji: '🚌', kind: 'expense' },
  { name: 'Travel', emoji: '✈️', kind: 'expense' },
  { name: 'Shopping', emoji: '🛍️', kind: 'expense' },
  { name: 'Health & Fitness', emoji: '💪', kind: 'expense' },
  { name: 'Entertainment', emoji: '🎬', kind: 'expense' },
  { name: 'Subscriptions', emoji: '🔁', kind: 'expense' },
  { name: 'Gifts', emoji: '🎁', kind: 'expense' },
  { name: 'Pets', emoji: '🐾', kind: 'expense' },
  { name: 'Home', emoji: '🛋️', kind: 'expense' },
  { name: 'Personal Care', emoji: '🧴', kind: 'expense' },
  { name: 'Other', emoji: '📦', kind: 'expense' }
];

export const ACCOUNT_SUGGESTIONS = ['Nationwide', 'Chase', 'HSBC CC', 'Zilch', 'Amex', 'Cash'];

export const CURRENCIES = ['GBP', 'EUR', 'USD', 'CHF', 'JPY', 'CAD', 'AUD', 'NZD', 'SEK', 'NOK', 'DKK', 'PLN'];

export function tabByKey(key) {
  return TABS.find(t => t.key === key);
}

export function canonicalHeader(h) {
  return String(h ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
}

export function roundPennies(n) {
  const x = Number(n);
  if (!Number.isFinite(x)) return 0;
  const sign = x < 0 ? -1 : 1;
  return sign * Math.round(Math.abs(x) * 100 + 1e-8) / 100;
}

export function roundRate(n) {
  const x = Number(n);
  if (!Number.isFinite(x)) return null;
  return Math.round(x * 1e6) / 1e6;
}

/**
 * Evaluate a money expression. Returns a non-negative number rounded to pence, or null.
 * × and ÷ bind before + and −. Arithmetic is done in pence so 0.1+0.2 is 0.3.
 * Does not use eval. A trailing operator, a second decimal point, a leading operator,
 * divide-by-zero, or a negative result is null.
 */
export function evalAmountExpression(input) {
  const src = String(input ?? '').replace(/\s+/g, '');
  if (!src) return null;
  const tokens = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if ((ch >= '0' && ch <= '9') || ch === '.') {
      let j = i;
      let dots = 0;
      while (j < src.length && ((src[j] >= '0' && src[j] <= '9') || src[j] === '.')) {
        if (src[j] === '.') dots += 1;
        j += 1;
      }
      if (dots > 1) return null;
      const lex = src.slice(i, j);
      if (lex === '.' || lex.endsWith('.')) return null;
      const pence = toPence(lex);
      if (pence === null) return null;
      tokens.push({ kind: 'n', v: pence });
      i = j;
      continue;
    }
    const op = ch === '+' ? '+' : (ch === '-' || ch === '−') ? '-' : (ch === '*' || ch === '×') ? '*' : (ch === '/' || ch === '÷') ? '/' : '';
    if (!op) return null;
    tokens.push({ kind: 'op', v: op });
    i += 1;
  }
  if (!tokens.length || tokens[0].kind !== 'n' || tokens[tokens.length - 1].kind !== 'n') return null;
  for (let k = 1; k < tokens.length; k++) if (tokens[k].kind === tokens[k - 1].kind) return null;
  let pos = 0;
  const parseFactor = () => {
    if (pos >= tokens.length || tokens[pos].kind !== 'n') return null;
    return tokens[pos++].v;
  };
  const parseTerm = () => {
    let left = parseFactor();
    if (left === null) return null;
    while (pos < tokens.length && tokens[pos].kind === 'op' && (tokens[pos].v === '*' || tokens[pos].v === '/')) {
      const op = tokens[pos++].v;
      const right = parseFactor();
      if (right === null) return null;
      if (op === '*') {
        const next = Math.round(left * right / 100);
        if (!Number.isSafeInteger(next)) return null;
        left = next;
      } else {
        if (right === 0) return null;
        const next = Math.round(left * 100 / right);
        if (!Number.isSafeInteger(next)) return null;
        left = next;
      }
    }
    return left;
  };
  const parseExpr = () => {
    let left = parseTerm();
    if (left === null) return null;
    while (pos < tokens.length && tokens[pos].kind === 'op' && (tokens[pos].v === '+' || tokens[pos].v === '-')) {
      const op = tokens[pos++].v;
      const right = parseTerm();
      if (right === null) return null;
      left = op === '+' ? left + right : left - right;
      if (!Number.isSafeInteger(left)) return null;
    }
    return left;
  };
  const pence = parseExpr();
  if (pence === null || pos !== tokens.length || pence < 0) return null;
  return pence / 100;
}

function toPence(lex) {
  const parts = lex.split('.');
  if (parts.length > 2) return null;
  const whole = parts[0] === '' ? '0' : parts[0];
  if (!/^\d+$/.test(whole)) return null;
  const frac = parts[1] || '';
  if (frac.length > 8) return null;
  const w = Number(whole);
  if (!Number.isSafeInteger(w)) return null;
  const padded = (frac + '00').slice(0, 2);
  const roundUp = frac.length > 2 && frac[2] >= '5';
  let pence = w * 100 + Number(padded);
  if (roundUp) pence += 1;
  return Number.isSafeInteger(pence) ? pence : null;
}

export function toBase(amount, rate) {
  const a = Number(amount);
  const r = Number(rate);
  if (!Number.isFinite(a) || !Number.isFinite(r)) return 0;
  return roundPennies(a * r);
}

/** Equal split gives any remainder penny to person B so the shares sum to the total. */
export function splitShares({ amountBase, type, owner, splitMode, customBy, customValue }) {
  const total = roundPennies(amountBase);
  if (type === 'personal') {
    if (owner === 'B') return { share_a: 0, share_b: total };
    return { share_a: total, share_b: 0 };
  }
  if (splitMode === 'custom') {
    if (customBy === 'percent') {
      let pct = Number(customValue);
      if (!Number.isFinite(pct)) pct = 50;
      pct = Math.min(100, Math.max(0, pct));
      const shareA = roundPennies(total * pct / 100);
      return { share_a: shareA, share_b: roundPennies(total - shareA) };
    }
    return clampShare(total, customValue);
  }
  return splitEqual(total);
}

function splitEqual(total) {
  const pennies = Math.round(total * 100);
  const a = Math.trunc(pennies / 2);
  const b = pennies - a;
  return { share_a: a / 100, share_b: b / 100 };
}

function clampShare(total, raw) {
  const t = roundPennies(total);
  let x = roundPennies(raw);
  if (!Number.isFinite(x)) x = 0;
  if (t >= 0) x = Math.min(Math.max(x, 0), t);
  else x = Math.max(Math.min(x, 0), t);
  return { share_a: x, share_b: roundPennies(t - x) };
}

/**
 * Net amount person B owes person A, in base currency.
 * Shared expenses only. Personal rows are ignored. Settlements move the same net.
 * Positive means B owes A. Negative means A owes B.
 */
export function computeBalance(expenses, settlements) {
  let net = 0;
  for (const e of expenses || []) {
    if (!e || e.deleted || e.type !== 'shared') continue;
    const shareA = Number(e.share_a) || 0;
    const shareB = Number(e.share_b) || 0;
    if (e.paid_by === 'A') net += shareB;
    else if (e.paid_by === 'B') net -= shareA;
  }
  for (const s of settlements || []) {
    if (!s || s.deleted) continue;
    const amt = Number(s.amount_base) || 0;
    if (s.from === 'A' && s.to === 'B') net += amt;
    else if (s.from === 'B' && s.to === 'A') net -= amt;
  }
  return roundPennies(net);
}

export function balanceSummary(net) {
  const n = roundPennies(net);
  if (Math.round(n * 100) === 0) return { state: 'settled', amount: 0, from: '', to: '' };
  if (n > 0) return { state: 'owes', amount: n, from: 'B', to: 'A' };
  return { state: 'owes', amount: roundPennies(-n), from: 'A', to: 'B' };
}

export function pad(n) {
  return String(n).padStart(2, '0');
}

export function todayISO(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function addDays(iso, n) {
  const [y, m, d] = String(iso).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + n);
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

export function addMonths(ym, n) {
  const [y, m] = String(ym).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}`;
}

function daysInMonth(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function dateInMonth(y, m, day) {
  const last = daysInMonth(y, m);
  const d = Math.min(Math.max(day, 1), last);
  return `${y}-${pad(m)}-${pad(d)}`;
}

function weekdayMon1(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const js = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return js === 0 ? 7 : js;
}

function normalizeWeekday(day) {
  const n = Number(day);
  if (n === 0) return 7;
  if (n >= 1 && n <= 7) return n;
  return 1;
}

export function parseDate(v) {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    const dt = new Date(Date.UTC(1899, 11, 30) + Math.round(v * 86400000));
    return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/))) return `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
  return '';
}

function parseNum(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v).replace(/[,\s£$€]/g, '');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function parseBool(v) {
  if (v === true) return true;
  if (v === false || v === null || v === undefined || v === '') return false;
  return /^(true|yes|y|1)$/i.test(String(v).trim());
}

function personKey(v) {
  const s = String(v ?? '').trim().toUpperCase();
  return s === 'A' || s === 'B' ? s : '';
}

function normSource(v) {
  const s = String(v ?? '').trim().toLowerCase();
  if (s === 'manual' || s === 'statement' || s === 'recurring') return s;
  return s;
}

function str(v) {
  return String(v ?? '').trim();
}

function blankRow(row) {
  return !row || row.every(c => String(c ?? '').trim() === '');
}

function coerce(raw, key) {
  if (key === 'expenses') {
    const typeRaw = String(raw.type || '').trim().toLowerCase();
    const type = typeRaw === 'personal' || typeRaw === 'shared' ? typeRaw : typeRaw;
    const splitRaw = String(raw.split_mode || '').trim().toLowerCase();
    return {
      id: str(raw.id),
      date: parseDate(raw.date),
      description: str(raw.description),
      merchant: str(raw.merchant),
      amount: parseNum(raw.amount),
      currency: str(raw.currency).toUpperCase(),
      fx_rate_to_base: parseNum(raw.fx_rate_to_base),
      amount_base: parseNum(raw.amount_base),
      category: str(raw.category),
      tags: str(raw.tags),
      type,
      owner: personKey(raw.owner),
      paid_by: personKey(raw.paid_by),
      split_mode: splitRaw === 'custom' || splitRaw === 'equal' ? splitRaw : splitRaw,
      share_a: parseNum(raw.share_a),
      share_b: parseNum(raw.share_b),
      account: str(raw.account),
      source: normSource(raw.source),
      source_ref: str(raw.source_ref),
      recurring_id: str(raw.recurring_id),
      notes: str(raw.notes),
      created_by: str(raw.created_by),
      created_at: str(raw.created_at),
      updated_at: str(raw.updated_at),
      deleted: parseBool(raw.deleted)
    };
  }
  if (key === 'settlements') {
    return {
      id: str(raw.id),
      date: parseDate(raw.date),
      from: personKey(raw.from),
      to: personKey(raw.to),
      amount: parseNum(raw.amount),
      currency: str(raw.currency).toUpperCase(),
      amount_base: parseNum(raw.amount_base),
      note: str(raw.note),
      created_by: str(raw.created_by),
      created_at: str(raw.created_at),
      deleted: parseBool(raw.deleted)
    };
  }
  if (key === 'recurring') {
    const typeRaw = String(raw.type || '').trim().toLowerCase();
    const splitRaw = String(raw.split_mode || '').trim().toLowerCase();
    const freq = String(raw.frequency || '').trim().toLowerCase();
    return {
      id: str(raw.id),
      description: str(raw.description),
      amount: parseNum(raw.amount),
      currency: str(raw.currency).toUpperCase(),
      category: str(raw.category),
      tags: str(raw.tags),
      type: typeRaw === 'personal' || typeRaw === 'shared' ? typeRaw : typeRaw,
      owner: personKey(raw.owner),
      paid_by: personKey(raw.paid_by),
      split_mode: splitRaw === 'custom' || splitRaw === 'equal' ? splitRaw : splitRaw,
      share_a_pct: parseNum(raw.share_a_pct),
      frequency: freq,
      day: parseNum(raw.day),
      start_date: parseDate(raw.start_date),
      end_date: parseDate(raw.end_date),
      active: parseBool(raw.active),
      last_generated: parseDate(raw.last_generated)
    };
  }
  if (key === 'budgets') {
    const scopeRaw = String(raw.scope || '').trim();
    const scope = /^(shared|all)$/i.test(scopeRaw) ? scopeRaw.toLowerCase() : personKey(scopeRaw) || scopeRaw;
    return {
      id: str(raw.id),
      month: str(raw.month),
      category: str(raw.category),
      scope: scope === 'A' || scope === 'B' ? scope : String(scope || '').toLowerCase(),
      amount_base: parseNum(raw.amount_base)
    };
  }
  if (key === 'categories') {
    const kind = String(raw.kind || '').trim().toLowerCase() === 'income' ? 'income' : 'expense';
    return { name: str(raw.name), emoji: str(raw.emoji), kind, archived: parseBool(raw.archived) };
  }
  if (key === 'pending') {
    const directionRaw = String(raw.direction || '').trim().toLowerCase();
    const direction = directionRaw === 'credit' || directionRaw === 'debit' ? directionRaw : directionRaw;
    return {
      row_id: str(raw.row_id),
      import_id: str(raw.import_id),
      uploaded_by: str(raw.uploaded_by),
      account: str(raw.account),
      date: parseDate(raw.date),
      description: str(raw.description),
      amount: parseNum(raw.amount),
      currency: (str(raw.currency) || 'GBP').toUpperCase(),
      direction,
      suggested_category: str(raw.suggested_category),
      suggested_payer: str(raw.suggested_payer),
      suggested_split: str(raw.suggested_split).toLowerCase(),
      confidence: str(raw.confidence).toLowerCase(),
      ai_note: raw.ai_note === null || raw.ai_note === undefined ? '' : String(raw.ai_note).trim(),
      status: str(raw.status).toLowerCase()
    };
  }
  return { key: str(raw.key), value: raw.value === null || raw.value === undefined ? '' : String(raw.value) };
}

export function rowToObject(row, headerRow, tab) {
  const raw = {};
  (headerRow || []).forEach((h, i) => {
    const key = canonicalHeader(h);
    if (!key || Object.prototype.hasOwnProperty.call(raw, key)) return;
    raw[key] = row ? row[i] : undefined;
  });
  return coerce(raw, tab);
}

export function formatCell(key, value, tab) {
  if (BOOL_FIELDS[tab] && BOOL_FIELDS[tab].has(key)) return parseBool(value) ? 'TRUE' : 'FALSE';
  if (value === null || value === undefined || value === '') return '';
  if (NUM_FIELDS[tab] && NUM_FIELDS[tab].has(key)) {
    const n = typeof value === 'number' ? value : Number(String(value).replace(/,/g, ''));
    return Number.isFinite(n) ? n : '';
  }
  return String(value);
}

export function objectToRow(obj, headerRow, tab) {
  return (headerRow || []).map(h => formatCell(canonicalHeader(h), obj[canonicalHeader(h)], tab));
}

/** Copy a live sheet row and overwrite only the keys present on `partial`. */
export function mergeRow(existingRow, headerRow, partial, tab) {
  const row = (headerRow || []).map((_, i) => {
    const v = existingRow && existingRow[i];
    return v === undefined || v === null ? '' : v;
  });
  (headerRow || []).forEach((h, i) => {
    const key = canonicalHeader(h);
    if (key && Object.prototype.hasOwnProperty.call(partial, key)) row[i] = formatCell(key, partial[key], tab);
  });
  return row;
}

export function parseTab(values, key) {
  const header = (values && values[0] && values[0].length) ? values[0] : tabByKey(key).headers;
  const out = [];
  for (let i = 1; i < (values || []).length; i++) {
    const row = values[i] || [];
    if (blankRow(row)) continue;
    const obj = rowToObject(row, header, key);
    obj._row = i + 1;
    if ((key === 'expenses' || key === 'settlements' || key === 'recurring' || key === 'budgets') && !obj.id) continue;
    if (key === 'pending' && !obj.row_id) continue;
    if (key === 'settings' && !obj.key) continue;
    if (key === 'categories' && !obj.name) continue;
    out.push(obj);
  }
  return out;
}

export function settingsFromRows(rows) {
  const settings = {
    name_a: '',
    name_b: '',
    base_currency: 'GBP',
    schema_version: String(SCHEMA_VERSION),
    _extra: []
  };
  for (const r of rows || []) {
    if (r.key === 'name_a' || r.key === 'name_b' || r.key === 'schema_version') settings[r.key] = String(r.value ?? '');
    else if (r.key === 'base_currency') settings.base_currency = String(r.value || 'GBP').trim().toUpperCase() || 'GBP';
    else settings._extra.push({ key: r.key, value: String(r.value ?? '') });
  }
  return settings;
}

export function parseWorkbook(byName) {
  const get = name => (byName && (byName[name] || byName[name.toLowerCase()])) || [];
  return {
    expenses: parseTab(get('Expenses'), 'expenses'),
    settlements: parseTab(get('Settlements'), 'settlements'),
    recurring: parseTab(get('Recurring'), 'recurring'),
    budgets: parseTab(get('Budgets'), 'budgets'),
    categories: parseTab(get('Categories'), 'categories'),
    settings: settingsFromRows(parseTab(get('Settings'), 'settings')),
    pending: parseTab(get('Pending'), 'pending')
  };
}

export function findRowById(values, id) {
  if (!values || !values.length) return -1;
  const header = values[0].map(canonicalHeader);
  const idx = header.indexOf('id');
  if (idx < 0) return -1;
  const want = String(id);
  for (let i = 1; i < values.length; i++) {
    if (String((values[i] || [])[idx] ?? '').trim() === want) return i + 1;
  }
  return -1;
}

export function hasSourceRef(expenses, sourceRef) {
  if (!sourceRef) return false;
  return (expenses || []).some(e => e.source_ref && e.source_ref === sourceRef);
}

/** Last write wins: incoming may overwrite only when its updated_at is at least the remote one. */
export function shouldWrite(remoteUpdatedAt, incomingUpdatedAt) {
  const remote = String(remoteUpdatedAt || '').trim();
  const incoming = String(incomingUpdatedAt || '').trim();
  if (!remote) return true;
  if (!incoming) return false;
  return incoming >= remote;
}

export function filterExpenses(expenses, f = {}) {
  const q = String(f.q || '').trim().toLowerCase();
  const tag = String(f.tag || '').trim().toLowerCase();
  return (expenses || []).filter(e => {
    if (!e || e.deleted) return false;
    if (f.month && !String(e.date || '').startsWith(f.month)) return false;
    if (f.category && e.category !== f.category) return false;
    if (f.type && e.type !== f.type) return false;
    if (f.account && e.account !== f.account) return false;
    if (f.person === 'A' || f.person === 'B') {
      const share = f.person === 'A' ? Number(e.share_a) : Number(e.share_b);
      const involved = e.paid_by === f.person || e.owner === f.person || (e.type === 'shared' && share !== 0);
      if (!involved) return false;
    }
    if (tag) {
      const tags = String(e.tags || '').split(',').map(t => t.trim().toLowerCase()).filter(Boolean);
      if (!tags.includes(tag)) return false;
    }
    if (q) {
      const hay = [e.description, e.merchant, e.notes, e.tags, e.category, e.account].join('\n').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function groupByDate(expenses) {
  const map = new Map();
  for (const e of expenses || []) {
    const d = e.date || '';
    if (!map.has(d)) map.set(d, []);
    map.get(d).push(e);
  }
  return [...map.entries()]
    .sort((a, b) => String(b[0]).localeCompare(String(a[0])))
    .map(([date, items]) => ({
      date,
      items: items.slice().sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || ''))),
      total: roundPennies(items.reduce((s, e) => s + (Number(e.amount_base) || 0), 0))
    }));
}

export function collectTags(expenses) {
  const set = new Set();
  for (const e of expenses || []) {
    if (!e || e.deleted) continue;
    for (const t of String(e.tags || '').split(',')) {
      const v = t.trim();
      if (v) set.add(v);
    }
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}

/**
 * Description chips for one category. Most-used first; equal counts use the latest
 * updated_at, then created_at, then date. Case-insensitive duplicates keep the newest spelling.
 */
export function descriptionSuggestions(expenses, category, limit = 8, prefix = '') {
  const cap = Math.min(24, Math.max(0, Number(limit) || 0));
  const wanted = String(category || '').trim().toLowerCase();
  const lead = String(prefix || '').trim().toLowerCase();
  if (!wanted || !cap) return [];
  const groups = new Map();
  for (const expense of expenses || []) {
    if (!expense || expense.deleted) continue;
    if (String(expense.category || '').trim().toLowerCase() !== wanted) continue;
    const raw = String(expense.description || '').trim();
    if (!raw) continue;
    const key = raw.toLowerCase();
    if (lead && !key.startsWith(lead)) continue;
    const stamp = String(expense.updated_at || expense.created_at || expense.date || '');
    const prev = groups.get(key);
    if (!prev) groups.set(key, { display: raw, count: 1, latest: stamp });
    else {
      prev.count += 1;
      if (stamp >= prev.latest) {
        prev.latest = stamp;
        prev.display = raw;
      }
    }
  }
  return [...groups.values()]
    .sort((a, b) => b.count - a.count || b.latest.localeCompare(a.latest) || a.display.localeCompare(b.display))
    .slice(0, cap)
    .map(item => item.display);
}

export function categoryKind(categories, name) {
  const found = (categories || []).find(c => c.name === name);
  return found && found.kind === 'income' ? 'income' : 'expense';
}

/** Blank names fail. A match that differs only by case is a duplicate, except when renaming that same category. */
export function validateCategoryName(categories, name, exceptName) {
  const trimmed = String(name || '').trim();
  if (!trimmed) return { ok: false, error: 'Enter a category name.' };
  const key = trimmed.toLowerCase();
  const except = String(exceptName || '').trim().toLowerCase();
  const taken = (categories || []).some(cat => String(cat.name || '').trim().toLowerCase() === key && String(cat.name || '').trim().toLowerCase() !== except);
  if (taken) return { ok: false, error: 'That category already exists.' };
  return { ok: true, name: trimmed };
}

/** Pickers hide archived categories. The one currently selected stays visible so an old expense can still be edited. */
export function visibleCategories(categories, selected) {
  const selectedKey = String(selected || '').trim().toLowerCase();
  return (categories || []).filter(cat => {
    if (!cat || !cat.name) return false;
    if (!cat.archived) return true;
    return selectedKey && String(cat.name).trim().toLowerCase() === selectedKey;
  });
}

/**
 * Rename keeps the category row and rewrites the name on expenses, budgets, recurring rules, and pending suggestions.
 * Categories are keyed by name, so those rows must change with it.
 */
export function applyCategoryRename(book, oldName, newName, emoji) {
  const check = validateCategoryName(book.categories, newName, oldName);
  if (!check.ok) return check;
  const name = check.name;
  const icon = emoji === undefined || emoji === null ? null : String(emoji).trim();
  return {
    ok: true,
    name,
    categories: (book.categories || []).map(cat => cat.name === oldName ? { ...cat, name, emoji: icon || cat.emoji || '✨' } : { ...cat }),
    expenses: (book.expenses || []).map(row => row.category === oldName ? { ...row, category: name } : { ...row }),
    budgets: (book.budgets || []).map(row => row.category === oldName ? { ...row, category: name } : { ...row }),
    recurring: (book.recurring || []).map(row => row.category === oldName ? { ...row, category: name } : { ...row }),
    pending: (book.pending || []).map(row => row.suggested_category === oldName ? { ...row, suggested_category: name } : { ...row }),
    changed: (book.expenses || []).filter(row => row.category === oldName).length
      + (book.budgets || []).filter(row => row.category === oldName).length
      + (book.recurring || []).filter(row => row.category === oldName).length
      + (book.pending || []).filter(row => row.suggested_category === oldName).length
  };
}

export function monthInsights(expenses, categories, month) {
  const list = (expenses || []).filter(e => e && !e.deleted && e.date && String(e.date).startsWith(month));
  const byCategory = new Map();
  let shared = 0;
  let personal = 0;
  let personA = 0;
  let personB = 0;
  let income = 0;
  for (const e of list) {
    const amt = Number(e.amount_base) || 0;
    if (categoryKind(categories, e.category) === 'income') {
      income += amt;
      continue;
    }
    if (e.type === 'personal') {
      personal += amt;
      if (e.owner === 'B') personB += amt;
      else personA += amt;
    } else {
      shared += amt;
      personA += Number(e.share_a) || 0;
      personB += Number(e.share_b) || 0;
    }
    byCategory.set(e.category || 'Other', (byCategory.get(e.category || 'Other') || 0) + amt);
  }
  const cats = [...byCategory.entries()]
    .map(([category, amount]) => ({ category, amount: roundPennies(amount) }))
    .sort((a, b) => b.amount - a.amount || a.category.localeCompare(b.category));
  return {
    month,
    shared: roundPennies(shared),
    personal: roundPennies(personal),
    total: roundPennies(shared + personal),
    personA: roundPennies(personA),
    personB: roundPennies(personB),
    income: roundPennies(income),
    categories: cats
  };
}

export function trailingMonthTotals(expenses, categories, endMonth, count = 12) {
  const n = Math.min(Math.max(Number(count) || 12, 1), 24);
  const months = [];
  for (let i = n - 1; i >= 0; i--) months.push(addMonths(endMonth, -i));
  return months.map(month => {
    const ins = monthInsights(expenses, categories, month);
    return { month, total: ins.total, shared: ins.shared, personal: ins.personal };
  });
}

export function effectiveBudgets(budgets, month) {
  const map = new Map();
  for (const b of budgets || []) {
    if (!b) continue;
    const m = String(b.month || '');
    if (m !== '*' && m !== month) continue;
    const key = `${b.category}|${b.scope}`;
    const prev = map.get(key);
    if (!prev || (m === month && prev.month === '*')) map.set(key, b);
  }
  return [...map.values()];
}

export function spendFor(expenses, month, category, scope) {
  let sum = 0;
  for (const e of expenses || []) {
    if (!e || e.deleted) continue;
    if (!e.date || !String(e.date).startsWith(month)) continue;
    if (e.category !== category) continue;
    const amt = Number(e.amount_base) || 0;
    if (scope === 'shared' && e.type === 'shared') sum += amt;
    else if (scope === 'A' && e.type === 'personal' && e.owner === 'A') sum += amt;
    else if (scope === 'B' && e.type === 'personal' && e.owner === 'B') sum += amt;
    else if (scope === 'all') sum += amt;
  }
  return roundPennies(sum);
}

export function progressTone(spent, budget) {
  const s = Number(spent) || 0;
  const b = Number(budget) || 0;
  if (!(b > 0)) return s > 0 ? 'red' : 'green';
  const r = s / b;
  if (r > 1) return 'red';
  if (r >= 0.8) return 'amber';
  return 'green';
}

export function budgetProgress(budgets, expenses, month) {
  return effectiveBudgets(budgets, month).map(b => {
    const spent = spendFor(expenses, month, b.category, b.scope);
    const amount = roundPennies(b.amount_base);
    const ratio = amount > 0 ? spent / amount : (spent > 0 ? Infinity : 0);
    return {
      id: b.id,
      month: b.month,
      category: b.category,
      scope: b.scope,
      amount,
      spent,
      ratio: Number.isFinite(ratio) ? ratio : null,
      tone: progressTone(spent, amount)
    };
  });
}

export function occurrenceDates(rule, today) {
  const start = parseDate(rule && rule.start_date);
  const todayIso = parseDate(today);
  if (!start || !todayIso) return [];
  const end = parseDate(rule.end_date);
  const until = end && end < todayIso ? end : todayIso;
  if (until < start) return [];
  const freq = String(rule.frequency || '').toLowerCase();
  const out = [];
  if (freq === 'weekly') {
    const want = normalizeWeekday(rule.day);
    let cursor = start;
    let guard = 0;
    while (weekdayMon1(cursor) !== want && guard < 7) {
      cursor = addDays(cursor, 1);
      guard++;
    }
    if (weekdayMon1(cursor) !== want) return [];
    while (cursor <= until && out.length < 600) {
      out.push(cursor);
      cursor = addDays(cursor, 7);
    }
    return out;
  }
  if (freq === 'monthly') {
    const dom = Math.min(31, Math.max(1, Number(rule.day) || 1));
    let y = Number(start.slice(0, 4));
    let m = Number(start.slice(5, 7));
    let guard = 0;
    while (guard < 480) {
      const date = dateInMonth(y, m, dom);
      if (date > until) break;
      if (date >= start) out.push(date);
      m += 1;
      if (m > 12) { m = 1; y += 1; }
      guard++;
    }
    return out;
  }
  if (freq === 'yearly') {
    const dom = Math.min(31, Math.max(1, Number(rule.day) || 1));
    const month = Number(start.slice(5, 7));
    let y = Number(start.slice(0, 4));
    const endY = Number(until.slice(0, 4));
    for (; y <= endY + 1 && out.length < 200; y++) {
      const date = dateInMonth(y, month, dom);
      if (date < start) continue;
      if (date > until) break;
      out.push(date);
    }
    return out;
  }
  return out;
}

export function isActiveRule(rule) {
  if (!rule) return false;
  return rule.active === true || /^(true|yes|y|1)$/i.test(String(rule.active ?? '').trim());
}

/**
 * Build expense rows that are due and not already present.
 * A period is keyed by recurring_id + date (and source_ref). Deleted rows still count,
 * so a removed period is not recreated. Stops a rule at the first missing FX rate.
 */
export function generateRecurring(rules, expenses, today, opts = {}) {
  const base = String(opts.baseCurrency || 'GBP').toUpperCase();
  const rateFor = opts.rateFor || (() => null);
  const createdBy = opts.createdBy || '';
  const now = opts.now || new Date().toISOString();
  const idFn = opts.idFn || uuid;
  const creates = [];
  const ruleUpdates = [];
  const existing = expenses || [];

  for (const rule of rules || []) {
    if (!isActiveRule(rule) || !rule.id) continue;
    const dates = occurrenceDates(rule, today);
    let maxDone = rule.last_generated || '';
    for (const date of dates) {
      const sourceRef = `${rule.id}:${date}`;
      const already = existing.some(e => e.recurring_id === rule.id && e.date === date)
        || existing.some(e => e.source_ref && e.source_ref === sourceRef)
        || creates.some(e => e.recurring_id === rule.id && e.date === date);
      if (already) {
        if (date > maxDone) maxDone = date;
        continue;
      }
      const currency = String(rule.currency || base).toUpperCase();
      let rate = currency === base ? 1 : rateFor(currency, date);
      if (currency !== base && !(Number(rate) > 0)) break;
      rate = currency === base ? 1 : roundRate(rate);
      const amount = roundPennies(rule.amount);
      const amountBase = toBase(amount, rate);
      const type = rule.type === 'personal' ? 'personal' : 'shared';
      const owner = type === 'personal' ? (rule.owner === 'B' ? 'B' : 'A') : '';
      const paid = rule.paid_by === 'B' ? 'B' : 'A';
      const splitMode = type === 'shared' && rule.split_mode === 'custom' ? 'custom' : 'equal';
      const shares = splitShares({
        amountBase,
        type,
        owner,
        splitMode,
        customBy: 'percent',
        customValue: rule.share_a_pct
      });
      creates.push({
        id: idFn(),
        date,
        description: rule.description || '',
        merchant: '',
        amount,
        currency,
        fx_rate_to_base: rate,
        amount_base: amountBase,
        category: rule.category || 'Other',
        tags: rule.tags || '',
        type,
        owner,
        paid_by: paid,
        split_mode: splitMode,
        share_a: shares.share_a,
        share_b: shares.share_b,
        account: '',
        source: 'recurring',
        source_ref: sourceRef,
        recurring_id: rule.id,
        notes: '',
        created_by: createdBy,
        created_at: now,
        updated_at: now,
        deleted: false
      });
      if (date > maxDone) maxDone = date;
    }
    if (maxDone && maxDone !== (rule.last_generated || '')) {
      ruleUpdates.push({ id: rule.id, last_generated: maxDone });
    }
  }
  return { expenses: creates, ruleUpdates };
}

export function csvEscape(value) {
  if (value === null || value === undefined) return '';
  const s = String(value);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function expensesToCsv(expenses, headers = tabByKey('expenses').headers) {
  const lines = [headers.map(csvEscape).join(',')];
  for (const e of expenses || []) {
    const row = objectToRow(e, headers, 'expenses');
    lines.push(row.map(csvEscape).join(','));
  }
  return lines.join('\r\n');
}

export function buildExpense(input, settings = {}) {
  const base = String(settings.base_currency || 'GBP').toUpperCase();
  const amount = roundPennies(Number(String(input.amount ?? '').replace(/,/g, '')));
  if (!Number.isFinite(Number(input.amount)) && String(input.amount ?? '').trim() === '') return { ok: false, error: 'Enter an amount.' };
  if (!Number.isFinite(amount) || amount === 0) return { ok: false, error: 'Enter an amount other than zero.' };
  const description = str(input.description);
  if (!description) return { ok: false, error: 'Add a short description.' };
  const date = parseDate(input.date);
  if (!date) return { ok: false, error: 'Choose a date.' };
  const category = str(input.category);
  if (!category) return { ok: false, error: 'Choose a category.' };
  const currency = str(input.currency || base).toUpperCase();
  let rate;
  if (currency === base) rate = 1;
  else {
    rate = Number(input.fxRate);
    if (!Number.isFinite(rate) || rate <= 0) return { ok: false, error: `Enter the exchange rate to ${base}.` };
    rate = roundRate(rate);
  }
  const type = input.type === 'personal' ? 'personal' : 'shared';
  const owner = type === 'personal' ? (input.owner === 'B' ? 'B' : 'A') : '';
  const paidBy = input.paid_by === 'B' ? 'B' : 'A';
  const splitMode = type === 'shared' && input.splitMode === 'custom' ? 'custom' : 'equal';
  if (splitMode === 'custom' && input.customBy === 'amount' && String(input.customValue ?? '').trim() === '') {
    return { ok: false, error: 'Enter person A’s share.' };
  }
  if (splitMode === 'custom' && input.customBy === 'percent') {
    const pct = Number(input.customValue);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) return { ok: false, error: 'Enter a split percent from 0 to 100.' };
  }
  const amountBase = toBase(amount, rate);
  const shares = splitShares({
    amountBase,
    type,
    owner,
    splitMode,
    customBy: input.customBy === 'amount' ? 'amount' : 'percent',
    customValue: input.customValue
  });
  const now = input.now || new Date().toISOString();
  const source = input.source === 'statement' || input.source === 'recurring' ? input.source : 'manual';
  return {
    ok: true,
    expense: {
      id: str(input.id) || uuid(),
      date,
      description,
      merchant: str(input.merchant),
      amount,
      currency,
      fx_rate_to_base: rate,
      amount_base: amountBase,
      category,
      tags: str(input.tags),
      type,
      owner,
      paid_by: paidBy,
      split_mode: splitMode,
      share_a: shares.share_a,
      share_b: shares.share_b,
      account: str(input.account),
      source,
      source_ref: str(input.source_ref),
      recurring_id: str(input.recurring_id),
      notes: str(input.notes),
      created_by: str(input.created_by),
      created_at: str(input.created_at) || now,
      updated_at: now,
      deleted: false
    }
  };
}

export function buildSettlement(input, settings = {}) {
  const base = String(settings.base_currency || 'GBP').toUpperCase();
  const amount = roundPennies(Number(String(input.amount ?? '').replace(/,/g, '')));
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, error: 'Enter how much was paid.' };
  const date = parseDate(input.date);
  if (!date) return { ok: false, error: 'Choose a date.' };
  const from = input.from === 'B' ? 'B' : 'A';
  const to = from === 'A' ? 'B' : 'A';
  const currency = str(input.currency || base).toUpperCase();
  let rate;
  if (currency === base) rate = 1;
  else {
    rate = Number(input.fxRate);
    if (!Number.isFinite(rate) || rate <= 0) return { ok: false, error: `Enter the exchange rate to ${base}.` };
    rate = roundRate(rate);
  }
  const now = input.now || new Date().toISOString();
  return {
    ok: true,
    settlement: {
      id: str(input.id) || uuid(),
      date,
      from,
      to,
      amount,
      currency,
      amount_base: toBase(amount, rate),
      note: str(input.note),
      created_by: str(input.created_by),
      created_at: now,
      deleted: false
    }
  };
}

export function applyOutbox(data, outbox) {
  const next = {
    expenses: (data.expenses || []).map(e => ({ ...e })),
    settlements: (data.settlements || []).map(e => ({ ...e })),
    recurring: (data.recurring || []).map(e => ({ ...e })),
    budgets: (data.budgets || []).map(e => ({ ...e })),
    categories: (data.categories || []).map(e => ({ ...e })),
    pending: (data.pending || []).map(e => ({ ...e })),
    settings: { ...data.settings, _extra: (data.settings && data.settings._extra || []).map(e => ({ ...e })) }
  };
  for (const op of outbox || []) {
    const listName = op.tab === 'settlements' ? 'settlements' : op.tab === 'expenses' ? 'expenses' : '';
    if (!listName || !op.item) continue;
    const list = next[listName];
    const idx = list.findIndex(x => x.id === op.item.id);
    if (idx >= 0) list[idx] = { ...list[idx], ...op.item };
    else list.push({ ...op.item });
  }
  return next;
}

export function personName(settings, key) {
  if (key === 'A') return (settings && settings.name_a) || 'Person A';
  if (key === 'B') return (settings && settings.name_b) || 'Person B';
  return key || '';
}

export function formatMoney(amount, currency = 'GBP') {
  const n = Number(amount);
  if (!Number.isFinite(n)) return '–';
  const cur = /^[A-Z]{3}$/.test(String(currency || '')) ? String(currency) : 'GBP';
  try {
    return new Intl.NumberFormat('en-GB', { style: 'currency', currency: cur }).format(n);
  } catch {
    return `${cur} ${n.toFixed(2)}`;
  }
}

export function parseSheetId(input) {
  const s = String(input || '').trim();
  if (!s) return null;
  let m = s.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/);
  if (m) return m[1];
  m = s.match(/(?:^|[#&?])join=([a-zA-Z0-9_-]{20,})/);
  if (m) return m[1];
  m = s.match(/^([a-zA-Z0-9_-]{20,})$/);
  return m ? m[1] : null;
}

export function uuid() {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c && c.getRandomValues) c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const h = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function saveToken(response, now, email) {
  const raw = Number(response && response.expires_in);
  const secs = Number.isFinite(raw) && raw > 0 ? raw : 3600;
  const scope = response && (response.scope || response.scopes) || '';
  return {
    access_token: String(response && response.access_token || ''),
    exp: now + secs * 1000,
    scopes: Array.isArray(scope) ? scope.join(' ') : String(scope),
    email: String(email || '').trim()
  };
}

export function readToken(record, now, skewMs = TOKEN_SKEW_MS) {
  if (!record || typeof record !== 'object') return null;
  const token = String(record.access_token || record.token || '');
  const exp = Number(record.exp);
  if (!token || !Number.isFinite(exp) || !(exp > now + skewMs)) return null;
  return token;
}

export function tokenWarning(record, now, warnMs = TOKEN_WARN_MS) {
  if (!record || typeof record !== 'object') return false;
  const token = String(record.access_token || record.token || '');
  const exp = Number(record.exp);
  if (!token || !Number.isFinite(exp)) return false;
  const left = exp - now;
  return left > 0 && left <= warnMs;
}

export function clearToken(record, keepEmail) {
  if (!keepEmail) return null;
  const email = record && String(record.email || '').trim();
  if (!email) return null;
  return { access_token: '', exp: 0, scopes: '', email };
}

const PUBLIC_CLIENT_ID = '941128245277-h2mc6ae7cpe0ese9s7j3cgpsgmnt996b.apps.googleusercontent.com';

const TOKEN_MARKERS = [
  'ya' + '29.',
  'AI' + 'za',
  'GOC' + 'SPX-',
  'gh' + 'p_',
  'github_' + 'pat_',
  'xo' + 'xb-',
  'xo' + 'xp-',
  'xo' + 'xa-',
  'xo' + 'xs-',
  'BEGIN ' + 'PRIVATE KEY'
];

/** Flag emails, tokens, and Google sheet-id-like strings. The public OAuth client id is allowed. */
export function secretFindings(text) {
  let src = String(text);
  src = src.split(PUBLIC_CLIENT_ID).join('');
  const findings = [];
  const email = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
  let m;
  while ((m = email.exec(src))) findings.push({ kind: 'email', match: m[0] });
  for (const marker of TOKEN_MARKERS) {
    if (src.includes(marker)) findings.push({ kind: 'token', match: marker });
  }
  const sheetUrl = /\/(?:spreadsheets\/d|drive\/folders|folders)\/[A-Za-z0-9_-]{20,}/g;
  while ((m = sheetUrl.exec(src))) findings.push({ kind: 'sheet', match: m[0] });
  const id = /(?:^|[^A-Za-z0-9_-])([A-Za-z0-9_-]{44})(?![A-Za-z0-9_-])/g;
  while ((m = id.exec(src))) findings.push({ kind: 'sheet-id', match: m[1] });
  return findings;
}
