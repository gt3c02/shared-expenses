import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as C from '../core.js';

const pennies = n => Math.round(Number(n) * 100);

test('schema headers match SCHEMA.md exactly', () => {
  const schema = readFileSync(new URL('../SCHEMA.md', import.meta.url), 'utf8');
  for (const tab of C.TABS) {
    const line = schema.match(new RegExp(`^HEADER ${tab.key}: (.+)$`, 'm'));
    assert.ok(line, tab.key);
    assert.deepEqual(line[1].split(',').map(s => s.trim()), tab.headers);
  }
});

test('equal and custom splits round to pennies and sum exactly', () => {
  for (let p = -200; p <= 500; p++) {
    const total = p / 100;
    for (const mode of ['equal', 'custom']) {
      const shares = C.splitShares({
        amountBase: total,
        type: 'shared',
        splitMode: mode,
        customBy: mode === 'custom' ? 'percent' : undefined,
        customValue: 33.3
      });
      assert.equal(pennies(shares.share_a) + pennies(shares.share_b), pennies(C.roundPennies(total)), String(total));
    }
    const byAmount = C.splitShares({ amountBase: total, type: 'shared', splitMode: 'custom', customBy: 'amount', customValue: total / 3 });
    assert.equal(pennies(byAmount.share_a) + pennies(byAmount.share_b), pennies(C.roundPennies(total)));
  }
  const odd = C.splitShares({ amountBase: 10.01, type: 'shared', splitMode: 'equal' });
  assert.deepEqual(odd, { share_a: 5, share_b: 5.01 });
  const tiny = C.splitShares({ amountBase: 0.01, type: 'shared', splitMode: 'equal' });
  assert.deepEqual(tiny, { share_a: 0, share_b: 0.01 });
  const refund = C.splitShares({ amountBase: -10.01, type: 'shared', splitMode: 'equal' });
  assert.equal(pennies(refund.share_a) + pennies(refund.share_b), -1001);
  const pct = C.splitShares({ amountBase: 10, type: 'shared', splitMode: 'custom', customBy: 'percent', customValue: 30 });
  assert.deepEqual(pct, { share_a: 3, share_b: 7 });
  const amt = C.splitShares({ amountBase: 10.01, type: 'shared', splitMode: 'custom', customBy: 'amount', customValue: 3.33 });
  assert.deepEqual(amt, { share_a: 3.33, share_b: 6.68 });
  const personal = C.splitShares({ amountBase: 12.5, type: 'personal', owner: 'B' });
  assert.deepEqual(personal, { share_a: 0, share_b: 12.5 });
});

test('balance nets shared expenses and settlements, and ignores personal rows', () => {
  const expenses = [
    { deleted: false, type: 'shared', paid_by: 'A', share_a: 50, share_b: 50 },
    { deleted: false, type: 'personal', owner: 'A', paid_by: 'A', share_a: 80, share_b: 0 },
    { deleted: false, type: 'shared', paid_by: 'B', share_a: 15, share_b: 15.01 },
    { deleted: true, type: 'shared', paid_by: 'A', share_a: 0, share_b: 400 }
  ];
  const settlements = [
    { deleted: false, from: 'B', to: 'A', amount_base: 10 },
    { deleted: true, from: 'A', to: 'B', amount_base: 999 },
    { deleted: false, from: 'A', to: 'B', amount_base: 5 }
  ];
  // 50 (B owes A) - 15 (A owes B) - 10 (B paid A) + 5 (A paid B) = 30
  assert.equal(C.computeBalance(expenses, settlements), 30);
  const summary = C.balanceSummary(30);
  assert.deepEqual(summary, { state: 'owes', amount: 30, from: 'B', to: 'A' });
  assert.equal(C.balanceSummary(0).state, 'settled');
  assert.equal(C.balanceSummary(-4.5).from, 'A');
  assert.equal(C.computeBalance([], []), 0);
});

test('monthly recurrence on the 31st clamps short months and does not duplicate', () => {
  const rule = {
    id: 'rent',
    description: 'Rent',
    amount: 900,
    currency: 'GBP',
    category: 'Rent/Mortgage',
    tags: 'home',
    type: 'shared',
    owner: '',
    paid_by: 'A',
    split_mode: 'equal',
    share_a_pct: '',
    frequency: 'monthly',
    day: 31,
    start_date: '2024-01-31',
    end_date: '',
    active: true,
    last_generated: ''
  };
  let n = 0;
  const plan = C.generateRecurring([rule], [], '2024-04-30', {
    baseCurrency: 'GBP',
    now: '2024-04-30T00:00:00.000Z',
    idFn: () => `id-${++n}`
  });
  assert.deepEqual(plan.expenses.map(e => e.date), ['2024-01-31', '2024-02-29', '2024-03-31', '2024-04-30']);
  assert.equal(plan.expenses[1].share_a, 450);
  assert.equal(plan.expenses[1].share_b, 450);
  assert.equal(plan.expenses[0].source, 'recurring');
  assert.equal(plan.expenses[0].source_ref, 'rent:2024-01-31');
  assert.equal(plan.expenses[0].recurring_id, 'rent');
  assert.deepEqual(plan.ruleUpdates, [{ id: 'rent', last_generated: '2024-04-30' }]);

  const again = C.generateRecurring([{ ...rule, last_generated: '2024-04-30' }], plan.expenses, '2024-04-30', { baseCurrency: 'GBP' });
  assert.equal(again.expenses.length, 0);
  assert.equal(again.ruleUpdates.length, 0);

  const deleted = plan.expenses.map(e => ({ ...e, deleted: true }));
  const afterDelete = C.generateRecurring([rule], deleted, '2024-04-30', { baseCurrency: 'GBP' });
  assert.equal(afterDelete.expenses.length, 0, 'a deleted period is not created again');

  const nonLeap = C.occurrenceDates({ frequency: 'monthly', day: 31, start_date: '2025-01-31', end_date: '' }, '2025-03-31');
  assert.deepEqual(nonLeap, ['2025-01-31', '2025-02-28', '2025-03-31']);

  const afterStart = C.occurrenceDates({ frequency: 'monthly', day: 31, start_date: '2026-02-01' }, '2026-03-31');
  assert.deepEqual(afterStart, ['2026-02-28', '2026-03-31']);
  const skipped = C.occurrenceDates({ frequency: 'monthly', day: 10, start_date: '2026-02-15' }, '2026-03-31');
  assert.deepEqual(skipped, ['2026-03-10']);
});

test('weekly and yearly dates, inactive rules, and an end date', () => {
  const weekly = C.occurrenceDates({ frequency: 'weekly', day: 1, start_date: '2024-01-01' }, '2024-01-22');
  assert.deepEqual(weekly, ['2024-01-01', '2024-01-08', '2024-01-15', '2024-01-22']);
  const sunday = C.occurrenceDates({ frequency: 'weekly', day: 0, start_date: '2024-01-01' }, '2024-01-14');
  assert.deepEqual(sunday, ['2024-01-07', '2024-01-14']);
  const yearly = C.occurrenceDates({ frequency: 'yearly', day: 31, start_date: '2023-01-31' }, '2025-06-01');
  assert.deepEqual(yearly, ['2023-01-31', '2024-01-31', '2025-01-31']);
  const ended = C.occurrenceDates({ frequency: 'monthly', day: 31, start_date: '2025-01-31', end_date: '2025-02-28' }, '2025-12-31');
  assert.deepEqual(ended, ['2025-01-31', '2025-02-28']);
  const quiet = C.generateRecurring([{
    id: 'x', description: 'Off', amount: 5, currency: 'GBP', frequency: 'monthly', day: 1,
    start_date: '2025-01-01', active: false, type: 'shared', paid_by: 'A', split_mode: 'equal'
  }], [], '2025-03-01', { baseCurrency: 'GBP' });
  assert.equal(quiet.expenses.length, 0);
});

test('recurring FX waits for a rate and then converts', () => {
  const rule = {
    id: 'net', description: 'Streaming', amount: 10, currency: 'USD', category: 'Subscriptions',
    type: 'shared', paid_by: 'B', split_mode: 'custom', share_a_pct: 25, frequency: 'monthly', day: 15,
    start_date: '2025-01-15', active: 'TRUE', last_generated: ''
  };
  const blocked = C.generateRecurring([rule], [], '2025-02-15', { baseCurrency: 'GBP', rateFor: () => null });
  assert.equal(blocked.expenses.length, 0);
  assert.equal(blocked.ruleUpdates.length, 0);
  const ready = C.generateRecurring([rule], [], '2025-01-20', {
    baseCurrency: 'GBP',
    rateFor: () => 0.8,
    now: '2025-01-20T00:00:00.000Z',
    idFn: () => 'fx-1'
  });
  assert.equal(ready.expenses.length, 1);
  assert.equal(ready.expenses[0].fx_rate_to_base, 0.8);
  assert.equal(ready.expenses[0].amount_base, 8);
  assert.equal(ready.expenses[0].share_a, 2);
  assert.equal(ready.expenses[0].share_b, 6);
  assert.equal(ready.expenses[0].paid_by, 'B');
});

test('budget progress respects month, scope, and the wildcard override', () => {
  const budgets = [
    { id: '1', month: '*', category: 'Groceries', scope: 'shared', amount_base: 999 },
    { id: '2', month: '2026-01', category: 'Groceries', scope: 'shared', amount_base: 100 },
    { id: '3', month: '2026-01', category: 'Coffee', scope: 'A', amount_base: 20 },
    { id: '4', month: '*', category: 'Groceries', scope: 'all', amount_base: 200 }
  ];
  const expenses = [
    { deleted: false, date: '2026-01-04', category: 'Groceries', type: 'shared', amount_base: 90, owner: '', share_a: 45, share_b: 45 },
    { deleted: false, date: '2026-01-05', category: 'Groceries', type: 'personal', owner: 'A', amount_base: 30, share_a: 30, share_b: 0 },
    { deleted: false, date: '2026-01-06', category: 'Coffee', type: 'personal', owner: 'A', amount_base: 16, share_a: 16, share_b: 0 },
    { deleted: false, date: '2026-01-06', category: 'Coffee', type: 'personal', owner: 'B', amount_base: 50, share_a: 0, share_b: 50 },
    { deleted: false, date: '2026-02-02', category: 'Groceries', type: 'shared', amount_base: 10, share_a: 5, share_b: 5 },
    { deleted: true, date: '2026-01-08', category: 'Groceries', type: 'shared', amount_base: 500, share_a: 250, share_b: 250 }
  ];
  const jan = C.budgetProgress(budgets, expenses, '2026-01');
  const groceries = jan.find(b => b.category === 'Groceries' && b.scope === 'shared');
  assert.equal(groceries.amount, 100);
  assert.equal(groceries.month, '2026-01');
  assert.equal(groceries.spent, 90);
  assert.equal(groceries.tone, 'amber');
  const coffee = jan.find(b => b.category === 'Coffee');
  assert.equal(coffee.spent, 16);
  assert.equal(coffee.tone, 'amber');
  const all = jan.find(b => b.scope === 'all');
  assert.equal(all.spent, 120);
  assert.equal(all.tone, 'green');
  const feb = C.budgetProgress(budgets, expenses, '2026-02');
  assert.equal(feb.find(b => b.scope === 'shared').amount, 999);
  assert.equal(feb.find(b => b.scope === 'shared').spent, 10);
  assert.equal(C.progressTone(101, 100), 'red');
  assert.equal(C.progressTone(50, 100), 'green');
});

test('FX conversion rounds to pennies', () => {
  assert.equal(C.toBase(19.99, 1.2345), 24.68);
  assert.equal(C.toBase(10.1, 0.1), 1.01);
  assert.equal(C.toBase(10, 1), 10);
  assert.equal(C.toBase(1.005, 1), 1.01);
  assert.equal(C.roundRate(0.7894321), 0.789432);
  const built = C.buildExpense({
    amount: '19.99',
    description: 'Lunch',
    date: '2026-01-02',
    category: 'Eating Out',
    currency: 'EUR',
    fxRate: '0.86',
    type: 'shared',
    paid_by: 'A',
    splitMode: 'equal',
    now: '2026-01-02T00:00:00.000Z',
    id: 'e1'
  }, { base_currency: 'GBP' });
  assert.equal(built.ok, true);
  assert.equal(built.expense.amount_base, C.toBase(19.99, 0.86));
  assert.equal(pennies(built.expense.share_a) + pennies(built.expense.share_b), pennies(built.expense.amount_base));
  assert.equal(built.expense.fx_rate_to_base, 0.86);
  const needsRate = C.buildExpense({
    amount: '5', description: 'Coffee', date: '2026-01-02', category: 'Coffee', currency: 'USD', type: 'personal', owner: 'A'
  }, { base_currency: 'GBP' });
  assert.equal(needsRate.ok, false);
});

test('CSV export escapes commas, quotes, and newlines', () => {
  const csv = C.expensesToCsv([{
    id: '1',
    date: '2026-01-02',
    description: 'Say "hi", friend',
    notes: 'line1\nline2',
    merchant: 'Cafe',
    amount: 3.5,
    currency: 'GBP',
    fx_rate_to_base: 1,
    amount_base: 3.5,
    category: 'Coffee',
    tags: 'morning,treat',
    type: 'personal',
    owner: 'A',
    paid_by: 'A',
    split_mode: 'equal',
    share_a: 3.5,
    share_b: 0,
    account: 'Cash',
    source: 'manual',
    source_ref: '',
    recurring_id: '',
    created_by: 'Alex',
    created_at: '2026-01-02T00:00:00.000Z',
    updated_at: '2026-01-02T00:00:00.000Z',
    deleted: false
  }]);
  assert.match(csv.split('\r\n')[0], /^id,date,description,/);
  assert.ok(csv.includes('"Say ""hi"", friend"'));
  assert.ok(csv.includes('"line1\nline2"'));
  assert.ok(csv.includes('morning,treat') === false || csv.includes('"morning,treat"'));
  assert.ok(csv.includes('FALSE'));
  assert.equal(C.csvEscape('plain'), 'plain');
  assert.equal(C.csvEscape(null), '');
});

test('row mapping follows headers in any order and keeps unknown columns', () => {
  const headers = ['merchant', 'extra', 'id', 'amount', 'date', 'deleted', 'description', 'share_b', 'share_a', 'paid_by', 'type'];
  const values = [
    headers,
    ['Cafe', 'keep me', 'abc', '12.50', '2026-03-01', 'FALSE', 'Lunch', 6.25, 6.25, 'A', 'shared'],
    [],
    ['Old', 'x', 'gone', 4, '02/01/2026', 'TRUE', 'Bus', 0, 4, 'B', 'personal']
  ];
  const rows = C.parseTab(values, 'expenses');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].id, 'abc');
  assert.equal(rows[0].amount, 12.5);
  assert.equal(rows[0].date, '2026-03-01');
  assert.equal(rows[0].deleted, false);
  assert.equal(rows[0]._row, 2);
  assert.equal(rows[1].date, '2026-01-02');
  assert.equal(rows[1].deleted, true);
  assert.equal(C.findRowById(values, 'gone'), 4);
  values.splice(1, 0, headers.map(() => ''));
  values[1][headers.indexOf('id')] = 'inserted';
  values[1][headers.indexOf('date')] = '2026-01-01';
  assert.equal(C.findRowById(values, 'gone'), 5);

  const fresh = values[C.findRowById(values, 'gone') - 1];
  const merged = C.mergeRow(fresh, headers, { amount: 9, updated_at: '2026-03-02T00:00:00.000Z', deleted: true }, 'expenses');
  assert.equal(merged[headers.indexOf('amount')], 9);
  assert.equal(merged[headers.indexOf('extra')], 'x');
  assert.equal(merged[headers.indexOf('description')], 'Bus');
  assert.equal(merged[headers.indexOf('deleted')], 'TRUE');
  const roundTrip = C.rowToObject(C.objectToRow(rows[0], C.tabByKey('expenses').headers, 'expenses'), C.tabByKey('expenses').headers, 'expenses');
  assert.equal(roundTrip.description, 'Lunch');
  assert.equal(roundTrip.currency, '');
});

test('workbook settings, filters, insights, and outbox overlay', () => {
  const book = C.parseWorkbook({
    Expenses: [
      C.tabByKey('expenses').headers,
      C.objectToRow({
        id: '1', date: '2026-05-02', description: 'Shop', merchant: 'Tesco', amount: 20, currency: 'GBP',
        fx_rate_to_base: 1, amount_base: 20, category: 'Groceries', tags: 'weekly, food', type: 'shared',
        owner: '', paid_by: 'A', split_mode: 'equal', share_a: 10, share_b: 10, account: 'Nationwide',
        source: 'manual', source_ref: '', recurring_id: '', notes: 'fruit', created_by: 'Alex',
        created_at: '2026-05-02T10:00:00.000Z', updated_at: '2026-05-02T10:00:00.000Z', deleted: false
      }, C.tabByKey('expenses').headers, 'expenses'),
      C.objectToRow({
        id: '2', date: '2026-05-03', description: 'Latte', amount: 3.4, currency: 'GBP', fx_rate_to_base: 1,
        amount_base: 3.4, category: 'Coffee', tags: 'treat', type: 'personal', owner: 'A', paid_by: 'A',
        split_mode: 'equal', share_a: 3.4, share_b: 0, account: 'Cash', source: 'manual', deleted: false,
        created_at: '2026-05-03T09:00:00.000Z', updated_at: '2026-05-03T09:00:00.000Z'
      }, C.tabByKey('expenses').headers, 'expenses')
    ],
    Categories: [C.tabByKey('categories').headers, ['Salary', '💰', 'income'], ['Groceries', '🛒', 'expense']],
    Settings: [C.tabByKey('settings').headers, ['name_a', 'Alex'], ['name_b', 'Sam'], ['base_currency', 'gbp'], ['schema_version', '1'], ['theme_note', 'keep']]
  });
  assert.equal(book.settings.name_a, 'Alex');
  assert.equal(book.settings.base_currency, 'GBP');
  assert.equal(book.settings._extra[0].key, 'theme_note');
  const filtered = C.filterExpenses(book.expenses, { month: '2026-05', tag: 'treat', person: 'A', type: 'personal' });
  assert.equal(filtered.length, 1);
  assert.equal(C.filterExpenses(book.expenses, { q: 'tesco' }).length, 1);
  assert.equal(C.filterExpenses(book.expenses, { account: 'Nationwide' }).length, 1);
  assert.deepEqual(C.collectTags(book.expenses), ['food', 'treat', 'weekly']);
  const groups = C.groupByDate(C.filterExpenses(book.expenses, {}));
  assert.equal(groups[0].date, '2026-05-03');
  assert.equal(groups[1].total, 20);
  const withIncome = book.expenses.concat([{
    id: '3', date: '2026-05-04', description: 'Pay', category: 'Salary', type: 'personal', owner: 'A',
    amount_base: 1000, share_a: 1000, share_b: 0, deleted: false
  }]);
  const insight = C.monthInsights(withIncome, book.categories, '2026-05');
  assert.equal(insight.income, 1000);
  assert.equal(insight.shared, 20);
  assert.equal(insight.personal, 3.4);
  assert.equal(insight.personA, 13.4);
  assert.equal(insight.personB, 10);
  const trail = C.trailingMonthTotals(book.expenses, book.categories, '2026-05', 6);
  assert.equal(trail.length, 6);
  assert.equal(trail[5].month, '2026-05');
  assert.equal(trail[5].total, 23.4);
  const overlaid = C.applyOutbox(book, [{ tab: 'expenses', item: { id: '9', description: 'Queued', deleted: false, date: '2026-05-09', amount_base: 1 } }]);
  assert.ok(overlaid.expenses.some(e => e.id === '9'));
  assert.equal(book.expenses.some(e => e.id === '9'), false);
  assert.equal(C.shouldWrite('2026-05-01T00:00:00.000Z', '2026-05-02T00:00:00.000Z'), true);
  assert.equal(C.shouldWrite('2026-05-02T00:00:00.000Z', '2026-05-01T00:00:00.000Z'), false);
  assert.equal(C.personName(book.settings, 'B'), 'Sam');
  assert.equal(C.parseSheetId('https://docs.google.com/spreadsheets/d/' + 'a'.repeat(20) + '/edit'), 'a'.repeat(20));
  assert.equal(C.parseSheetId('#join=' + 'b'.repeat(44)), 'b'.repeat(44));
  assert.equal(C.parseSheetId('nope'), null);
  assert.equal(C.SEED_CATEGORIES.map(c => c.name).includes('Council Tax'), true);
  assert.equal(C.SEED_CATEGORIES.every(c => c.kind === 'expense' && c.emoji), true);
});

test('token session keeps email, skips sign-in only with more than two minutes left', () => {
  const now = 1_700_000_000_000;
  const rec = C.saveToken({ access_token: 'tok', expires_in: 3600, scope: 'one two' }, now, 'ada');
  assert.equal(rec.exp, now + 3600 * 1000);
  assert.equal(rec.scopes, 'one two');
  assert.equal(rec.email, 'ada');
  assert.equal(C.readToken(rec, rec.exp - C.TOKEN_SKEW_MS - 1), 'tok');
  assert.equal(C.readToken(rec, rec.exp - C.TOKEN_SKEW_MS), null);
  assert.equal(C.tokenWarning(rec, rec.exp - C.TOKEN_WARN_MS), true);
  assert.equal(C.tokenWarning(rec, rec.exp - C.TOKEN_WARN_MS - 1), false);
  assert.equal(C.tokenWarning(rec, rec.exp), false);
  assert.deepEqual(C.clearToken(rec, true), { access_token: '', exp: 0, scopes: '', email: 'ada' });
  assert.equal(C.clearToken(rec, false), null);
  assert.equal(C.readToken({ token: 'legacy', exp: now + 10 * 60 * 1000 }, now), 'legacy');
  const fallback = C.saveToken({ access_token: 't', scopes: ['a', 'b'] }, now, '');
  assert.equal(fallback.exp - now, 3600 * 1000);
  assert.equal(fallback.scopes, 'a b');
});
