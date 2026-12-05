import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as C from '../core.js';
import * as S from '../statement.js';

const settings = { name_a: 'Alex', name_b: 'Sam', base_currency: 'GBP', _extra: [] };
const categories = C.SEED_CATEGORIES;

test('CSV fixture maps paid-out and paid-in columns and ignores the balance', () => {
  const csv = readFileSync(new URL('../fixtures/sample-statement.csv', import.meta.url), 'utf8');
  const rows = S.parseCsv(csv);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0], { date: '2026-12-01', description: 'TESCO STORES', amount: 42.18, currency: 'GBP', direction: 'debit' });
  assert.equal(rows[1].description, 'STARBUCKS COFFEE');
  assert.equal(rows[1].direction, 'debit');
  assert.equal(rows[2].direction, 'credit');
  assert.equal(rows[2].amount, 100);
  assert.equal(rows.some(row => /balance/i.test(row.description)), false);
});

test('signed amount column treats negatives as spend and positives as money in', () => {
  const rows = S.parseCsv('Date,Description,Amount\n01/12/2026,TESCO,-12.50\n02/12/2026,REFUND,4.00\n');
  assert.equal(rows[0].direction, 'debit');
  assert.equal(rows[0].amount, 12.5);
  assert.equal(rows[1].direction, 'credit');
});

test('all-positive amount column is treated as spending', () => {
  const rows = S.parseCsv('Date,Narrative,Amount\n05 Dec 2026,BUS TICKET,2.80\n');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].date, '2026-12-05');
  assert.equal(rows[0].direction, 'debit');
});

test('UK statement lines from the PDF fixture', () => {
  const pdf = readFileSync(new URL('../fixtures/sample-statement.pdf', import.meta.url));
  const text = S.pdfLiteralText(pdf);
  assert.match(text, /TESCO STORES/);
  const rows = S.parseStatementText(text);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].date, '2026-12-01');
  assert.equal(rows[0].amount, 42.18);
  assert.equal(rows[0].direction, 'debit');
  assert.equal(rows[2].date, '2026-12-05');
  assert.equal(rows[2].direction, 'credit');
  assert.equal(rows[2].amount, 100);
});

test('statement text accepts 05 Dec 2026 and 05/12/2026 and skips noise', () => {
  const text = [
    'Statement',
    '05 Dec 2026 COFFEE SHOP 3.40',
    '05/12/2026 CARD PAYMENT 10.01 DR',
    'Balance carried forward 100.00',
    '06 Dec 2026 THANK YOU 20.00 CR'
  ].join('\n');
  const rows = S.parseStatementText(text);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].date, '2026-12-05');
  assert.equal(rows[1].direction, 'debit');
  assert.equal(rows[2].direction, 'credit');
});

test('duplicate check uses account date amount and description, including Pending', () => {
  const txns = S.parseCsv(readFileSync(new URL('../fixtures/sample-statement.csv', import.meta.url), 'utf8'));
  const first = { ...txns[0], account: 'Nationwide' };
  const ref = S.refForTransaction(first);
  assert.match(ref, /^stmt:[0-9a-f]{8}$/);
  const again = S.dedupeTransactions(txns, [{ source_ref: ref, deleted: true }], [], 'Nationwide');
  assert.equal(again.accepted.length, 2);
  assert.equal(again.skipped.length, 1);
  assert.equal(again.skipped[0].reason, 'Already imported');
  const pending = [{ account: 'Nationwide', date: txns[1].date, amount: txns[1].amount, direction: txns[1].direction, description: txns[1].description }];
  const third = S.dedupeTransactions(txns, [], pending, 'Nationwide');
  assert.equal(third.skipped.length, 1);
  assert.equal(third.skipped[0].description, 'STARBUCKS COFFEE');
  const doubled = S.dedupeTransactions([...txns, txns[0]], [], [], 'Chase');
  assert.equal(doubled.accepted.length, 3);
  assert.equal(doubled.skipped.length, 1);
});

test('Pending append leaves suggestion columns blank and sets status new', () => {
  const txns = [
    { account: 'Zilch', date: '2026-12-01', description: 'TESCO STORES', amount: 42.18, direction: 'debit', currency: 'GBP' },
    { account: 'Zilch', date: '2026-12-03', description: 'STARBUCKS COFFEE', amount: 3.45, direction: 'debit', currency: 'GBP' }
  ];
  const rows = S.buildPendingRows(txns, { importId: 'imp1', uploadedBy: 'Alex' });
  assert.equal(rows.length, 2);
  assert.equal(rows[0][0], 'imp1-1');
  assert.equal(rows[1][0], 'imp1-2');
  assert.equal(rows[0][1], 'imp1');
  assert.equal(rows[0][2], 'Alex');
  assert.equal(rows[0][8], 'debit');
  assert.deepEqual(rows[0].slice(9, 14), ['', '', '', '', '']);
  assert.equal(rows[0][14], 'new');
  assert.equal(S.mayUpdatePending('new', ['status']), false);
  assert.equal(S.mayUpdatePending('new', ['description']), true);
  assert.equal(S.mayUpdatePending('error', ['status', 'ai_note']), true);
  const parsed = C.parseWorkbook({ Pending: [C.tabByKey('pending').headers, rows[0]] });
  assert.equal(parsed.pending[0].status, 'new');
  assert.equal(parsed.pending[0].suggested_category, '');
  assert.equal(parsed.pending[0].amount, 42.18);
});

test('confirm builds an expense, low confidence needs a category, and skip does not', () => {
  const row = {
    row_id: 'imp-1', import_id: 'imp', uploaded_by: 'Alex', account: 'Nationwide',
    date: '2026-12-01', description: 'TESCO STORES', amount: 42.18, currency: 'GBP', direction: 'debit',
    suggested_category: 'Groceries', suggested_payer: 'Alex', suggested_split: '50/50', confidence: 'high', ai_note: 'Shop', status: 'classified'
  };
  const built = S.expenseFromPending(row, { createdBy: 'Alex' }, settings, categories);
  assert.equal(built.ok, true);
  assert.equal(built.expense.source, 'statement');
  assert.equal(built.expense.source_ref, S.refForTransaction(row));
  assert.equal(built.expense.type, 'shared');
  assert.equal(built.expense.paid_by, 'A');
  assert.equal(built.expense.split_mode, 'equal');
  assert.equal(built.expense.category, 'Groceries');
  assert.equal(built.expense.account, 'Nationwide');
  const pennies = n => Math.round(n * 100);
  assert.equal(pennies(built.expense.share_a) + pennies(built.expense.share_b), pennies(built.expense.amount_base));

  const low = { ...row, confidence: 'low', suggested_category: '' };
  assert.equal(S.expenseFromPending(low, {}, settings, categories).ok, false);
  const picked = S.expenseFromPending(low, { category: 'Groceries', payer: 'Sam', split: 'personal' }, settings, categories);
  assert.equal(picked.ok, true);
  assert.equal(picked.expense.type, 'personal');
  assert.equal(picked.expense.owner, 'B');
  assert.equal(picked.expense.paid_by, 'B');

  const credit = { ...row, direction: 'credit', amount: 20, description: 'REFUND', suggested_category: 'Shopping' };
  assert.equal(S.expenseFromPending(credit, {}, settings, categories).expense.amount, -20);
  const skip = S.expenseFromPending({ ...row, suggested_split: 'skip' }, {}, settings, categories);
  assert.equal(skip.skip, true);
  assert.equal(S.reviewBadgeCount([row, { status: 'new' }, { status: 'error' }]), 1);
  assert.equal(S.highConfidenceRows([row, low]).length, 1);
});

test('blank AI fields default to the uploader and an equal split', () => {
  const row = {
    uploaded_by: 'Sam', account: 'Amex', date: '2026-12-02', description: 'UNKNOWN SHOP', amount: 8, currency: 'GBP',
    direction: 'debit', suggested_category: 'Shopping', suggested_payer: '', suggested_split: '', confidence: 'high', status: 'classified'
  };
  const built = S.expenseFromPending(row, {}, settings, categories);
  assert.equal(built.ok, true);
  assert.equal(built.expense.paid_by, 'B');
  assert.equal(built.expense.split_mode, 'equal');
});

test('account list falls back to the default and stays editable', () => {
  assert.deepEqual(S.accountChoices(settings), S.DEFAULT_ACCOUNTS);
  const custom = S.accountChoices({ _extra: [{ key: 'accounts', value: 'Nationwide, Joint card' }] });
  assert.deepEqual(custom, ['Nationwide', 'Joint card']);
});
