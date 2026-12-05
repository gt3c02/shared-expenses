/**
 * Statement parsing and Pending-row rules. No DOM, no network, no file storage.
 */
import * as C from './core.js';

export const DEFAULT_ACCOUNTS = ['Nationwide', 'Chase', 'HSBC credit card', 'Zilch', 'Amex', 'Other'];

export const AI_COLUMNS = ['suggested_category', 'suggested_payer', 'suggested_split', 'confidence', 'ai_note', 'status'];

const MONTHS = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5,
  jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9,
  oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12
};

export function accountChoices(settings) {
  const extra = (settings && settings._extra) || [];
  const row = extra.find(item => item.key === 'accounts');
  return parseAccountList(row && row.value);
}

export function parseAccountList(value) {
  const parts = String(value || '').split(/\n|,/).map(part => part.trim()).filter(Boolean);
  return parts.length ? parts : DEFAULT_ACCOUNTS.slice();
}

export function formatAccountList(list) {
  return (list || []).map(item => String(item).trim()).filter(Boolean).join(', ');
}

/** True when an update of these fields is safe. Columns J–O stay untouched while status is new. */
export function mayUpdatePending(currentStatus, fields) {
  if (String(currentStatus || '').trim().toLowerCase() !== 'new') return true;
  return !(fields || []).some(field => AI_COLUMNS.includes(field));
}

export function signedAmount(txn) {
  const amount = Math.abs(Number(txn && txn.amount) || 0);
  return txn && txn.direction === 'credit' ? -C.roundPennies(amount) : C.roundPennies(amount);
}

/** Stable dedupe key. Documented in SCHEMA.md. */
export function statementRef(account, date, amount, description) {
  const key = [
    String(account || '').trim().toLowerCase(),
    String(date || ''),
    C.roundPennies(amount).toFixed(2),
    String(description || '').trim().toLowerCase().replace(/\s+/g, ' ')
  ].join('|');
  return 'stmt:' + fnv1a(key).toString(16).padStart(8, '0');
}

export function refForTransaction(txn) {
  return statementRef(txn.account, txn.date, signedAmount(txn), txn.description);
}

function fnv1a(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function parseUkDate(value) {
  const iso = C.parseDate(value);
  if (iso) return iso;
  const text = String(value || '').trim();
  let match = text.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+)\s+(\d{4})$/);
  if (match) {
    const month = MONTHS[match[2].toLowerCase()];
    const day = Number(match[1]);
    if (!month || day < 1 || day > 31) return '';
    return `${match[3]}-${C.pad(month)}-${C.pad(day)}`;
  }
  match = text.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2})$/);
  if (match) {
    const year = Number(match[3]);
    const full = year >= 70 ? 1900 + year : 2000 + year;
    return C.parseDate(`${C.pad(match[1])}/${C.pad(match[2])}/${full}`);
  }
  return '';
}

function parseMoney(value) {
  let text = String(value ?? '').trim();
  if (!text) return null;
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }
  if (text.startsWith('-')) {
    negative = true;
    text = text.slice(1);
  }
  text = text.replace(/[£$,\s]/g, '');
  if (!text) return null;
  const amount = Number(text);
  if (!Number.isFinite(amount)) return null;
  return negative ? -amount : amount;
}

function junkDescription(description) {
  return /^(balance|brought forward|carried forward|previous balance|page\b|statement|sort code|account number|available balance)/i.test(description);
}

export function parseStatementText(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n').flatMap(splitOnDates);
  const found = [];
  for (const line of lines) {
    const txn = parseStatementLine(line);
    if (txn) found.push(txn);
    else if (found.length && line.trim() && !looksLikeNoise(line)) {
      const extra = line.trim();
      if (extra.length < 80 && !parseUkDate(extra.slice(0, 20))) found[found.length - 1].description += ' ' + extra;
    }
  }
  return found;
}

function looksLikeNoise(line) {
  return /^(page \d+|statement|account|sort code|iban|bic)\b/i.test(line.trim());
}

function splitOnDates(line) {
  const re = /(\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}|\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4})/g;
  const indexes = [];
  let match;
  while ((match = re.exec(line))) indexes.push(match.index);
  if (indexes.length <= 1) return [line];
  return indexes.map((start, i) => line.slice(start, indexes[i + 1]).trim()).filter(Boolean);
}

function parseStatementLine(line) {
  const trimmed = String(line || '').replace(/\s+/g, ' ').trim();
  const match = trimmed.match(/^(\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}|\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4})\s+(.+?)\s+(\(?-?£?\d{1,3}(?:,\d{3})*\.\d{2}\)?)\s*(CR|DR|credit|debit)?$/i);
  if (!match) return null;
  const date = parseUkDate(match[1]);
  const description = match[2].trim();
  const rawAmount = parseMoney(match[3]);
  if (!date || !description || rawAmount === null || rawAmount === 0 || junkDescription(description)) return null;
  const marker = String(match[4] || '').toLowerCase();
  let direction = 'debit';
  if (marker === 'cr' || marker === 'credit' || rawAmount < 0) direction = 'credit';
  if (marker === 'dr' || marker === 'debit') direction = 'debit';
  return { date, description, amount: C.roundPennies(Math.abs(rawAmount)), currency: 'GBP', direction };
}

export function parseCsv(text) {
  const table = csvTable(text);
  if (!table.length) return [];
  const first = table[0].map(cell => cell.trim().toLowerCase());
  if (parseUkDate(table[0][0])) return table.map(row => headerlessRow(row)).filter(Boolean);
  const columns = mapColumns(first);
  if (columns.date < 0 || columns.description < 0) return table.slice(1).map(row => headerlessRow(row)).filter(Boolean);
  const body = table.slice(1).map(row => mappedRow(row, columns)).filter(Boolean);
  return inferSigns(body, columns);
}

function mapColumns(header) {
  const find = re => header.findIndex(cell => re.test(cell));
  return {
    date: find(/date/),
    description: find(/desc|narrat|detail|merchant|payee|reference|particular/),
    debit: find(/debit|paid out|money out|withdraw|spent/),
    credit: find(/credit|paid in|money in|deposit|received/),
    amount: header.findIndex(cell => /amount|value/.test(cell) && !/balance/.test(cell))
  };
}

function mappedRow(row, columns) {
  const date = parseUkDate(row[columns.date]);
  const description = String(row[columns.description] || '').trim();
  if (!date || !description || junkDescription(description)) return null;
  const debit = columns.debit >= 0 ? parseMoney(row[columns.debit]) : null;
  const credit = columns.credit >= 0 ? parseMoney(row[columns.credit]) : null;
  const amount = columns.amount >= 0 ? parseMoney(row[columns.amount]) : null;
  if (debit && !credit) return { date, description, amount: C.roundPennies(Math.abs(debit)), currency: 'GBP', direction: 'debit' };
  if (credit && !debit) return { date, description, amount: C.roundPennies(Math.abs(credit)), currency: 'GBP', direction: 'credit' };
  if (amount === null || amount === 0) return null;
  return { date, description, amount: C.roundPennies(Math.abs(amount)), currency: 'GBP', direction: amount < 0 ? 'debit' : 'credit', _signed: true };
}

function inferSigns(rows, columns) {
  if (columns.debit >= 0 || columns.credit >= 0) return rows.map(dropFlag);
  const anySpend = rows.some(row => row._signed && row.direction === 'debit');
  if (!anySpend) return rows.map(row => ({ ...dropFlag(row), direction: 'debit' }));
  return rows.map(dropFlag);
}

function dropFlag(row) {
  const next = { ...row };
  delete next._signed;
  return next;
}

function headerlessRow(row) {
  const cells = row.map(cell => String(cell || '').trim()).filter(Boolean);
  if (cells.length < 2) return null;
  const date = parseUkDate(cells[0]);
  if (!date) return null;
  const amountCell = [...cells].reverse().find(cell => parseMoney(cell) !== null);
  const amount = parseMoney(amountCell);
  if (amount === null || amount === 0) return null;
  const description = cells.slice(1, cells.indexOf(amountCell) > 0 ? cells.indexOf(amountCell) : cells.length).join(' ').trim();
  if (!description || junkDescription(description)) return null;
  return { date, description, amount: C.roundPennies(Math.abs(amount)), currency: 'GBP', direction: amount < 0 ? 'debit' : 'debit' };
}

function csvTable(text) {
  const src = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!src.trim()) return [];
  const delimiter = src.split('\n')[0].includes(';') && !src.split('\n')[0].includes(',') ? ';' : ',';
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; }
        else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell.length || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(line => line.some(value => String(value).trim() !== ''));
}

export function dedupeTransactions(transactions, expenses, pending, account) {
  const seen = new Set();
  for (const expense of expenses || []) {
    if (expense && expense.source_ref) seen.add(expense.source_ref);
  }
  for (const row of pending || []) {
    if (!row) continue;
    seen.add(statementRef(row.account, row.date, signedAmount(row), row.description));
  }
  const accepted = [];
  const skipped = [];
  for (const txn of transactions || []) {
    const withAccount = { ...txn, account: txn.account || account };
    const ref = refForTransaction(withAccount);
    if (seen.has(ref)) skipped.push({ ...withAccount, source_ref: ref, reason: 'Already imported' });
    else {
      seen.add(ref);
      accepted.push({ ...withAccount, source_ref: ref });
    }
  }
  return { accepted, skipped };
}

export function buildPendingRows(transactions, { importId, uploadedBy }) {
  const header = C.tabByKey('pending').headers;
  return transactions.map((txn, index) => {
    const row = {
      row_id: `${importId}-${index + 1}`,
      import_id: importId,
      uploaded_by: uploadedBy || '',
      account: txn.account || '',
      date: txn.date,
      description: txn.description,
      amount: C.roundPennies(Math.abs(txn.amount)),
      currency: txn.currency || 'GBP',
      direction: txn.direction === 'credit' ? 'credit' : 'debit',
      suggested_category: '',
      suggested_payer: '',
      suggested_split: '',
      confidence: '',
      ai_note: '',
      status: 'new'
    };
    const values = C.objectToRow(row, header, 'pending');
    if (!mayUpdatePending('new', [])) return values;
    return values;
  });
}

export function reviewBadgeCount(rows) {
  return (rows || []).filter(row => row && row.status === 'classified').length;
}

export function reviewQueue(rows) {
  const rank = row => {
    if (row.status === 'error') return 0;
    if (row.confidence === 'low' || row.confidence === 'unknown' || !row.suggested_category) return 1;
    return 2;
  };
  return (rows || [])
    .filter(row => row && (row.status === 'classified' || row.status === 'error'))
    .slice()
    .sort((a, b) => rank(a) - rank(b) || String(a.date).localeCompare(String(b.date)) || String(a.row_id).localeCompare(String(b.row_id)));
}

export function matchPerson(name, settings) {
  const wanted = String(name || '').trim().toLowerCase();
  if (!wanted) return '';
  const a = String(settings && settings.name_a || '').trim().toLowerCase();
  const b = String(settings && settings.name_b || '').trim().toLowerCase();
  if (wanted === 'a' || (a && (wanted === a || a.startsWith(wanted) || wanted.startsWith(a)))) return 'A';
  if (wanted === 'b' || (b && (wanted === b || b.startsWith(wanted) || wanted.startsWith(b)))) return 'B';
  return '';
}

function normalSplit(value) {
  const text = String(value || '').trim().toLowerCase();
  if (!text || text === '50/50' || text === 'equal' || text === 'shared') return '50/50';
  if (text === 'personal') return 'personal';
  if (text === 'skip') return 'skip';
  if (text === 'custom') return 'custom';
  return '50/50';
}

export function expenseFromPending(row, choice, settings, categories) {
  const split = normalSplit(choice && choice.split ? choice.split : (row.suggested_split || '50/50'));
  if (split === 'skip' && !(choice && choice.split && choice.split !== 'skip')) return { ok: false, skip: true };
  const payerName = (choice && choice.payer) || row.suggested_payer || row.uploaded_by;
  const payer = matchPerson(payerName, settings) || (choice && choice.payerKey) || 'A';
  const category = String((choice && choice.category) || row.suggested_category || '').trim();
  const confidence = row.confidence || 'unknown';
  const needsPick = confidence === 'low' || confidence === 'unknown' || !row.suggested_category;
  if (needsPick && !(choice && choice.category)) return { ok: false, error: 'Pick a category before confirming this one.' };
  if (!category) return { ok: false, error: 'Pick a category.' };
  let amount = C.roundPennies(Math.abs(row.amount));
  if (row.direction === 'credit') {
    amount = C.categoryKind(categories, category) === 'income' ? amount : -amount;
  }
  const personal = split === 'personal';
  const custom = split === 'custom';
  return C.buildExpense({
    amount,
    description: row.description,
    date: row.date,
    category,
    currency: row.currency || (settings && settings.base_currency) || 'GBP',
    fxRate: choice && choice.fxRate,
    type: personal ? 'personal' : 'shared',
    owner: personal ? payer : '',
    paid_by: payer,
    splitMode: custom ? 'custom' : 'equal',
    customBy: choice && choice.customBy,
    customValue: choice && choice.customValue,
    account: row.account,
    source: 'statement',
    source_ref: refForTransaction(row),
    created_by: (choice && choice.createdBy) || row.uploaded_by || ''
  }, settings);
}

export function highConfidenceRows(rows) {
  return reviewQueue(rows).filter(row => row.status === 'classified' && row.confidence === 'high' && row.suggested_category && normalSplit(row.suggested_split) !== 'skip');
}

export function findPendingRow(values, rowId) {
  if (!values || !values.length) return -1;
  const header = values[0].map(C.canonicalHeader);
  const idx = header.indexOf('row_id');
  if (idx < 0) return -1;
  const want = String(rowId);
  for (let i = 1; i < values.length; i++) {
    if (String((values[i] || [])[idx] ?? '').trim() === want) return i + 1;
  }
  return -1;
}

/** Pull literal strings out of a simple uncompressed PDF, for the fixture test. */
export function pdfLiteralText(bytes) {
  const text = typeof bytes === 'string' ? bytes : new TextDecoder('latin1').decode(bytes);
  const out = [];
  const re = /\(((?:\\\)|\\.|[^\\)])*)\)\s*Tj/g;
  let match;
  while ((match = re.exec(text))) out.push(match[1].replace(/\\([()\\])/g, '$1'));
  return out.join('\n');
}
