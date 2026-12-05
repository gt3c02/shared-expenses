import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../core.js';

const cats = [
  { name: 'Groceries', emoji: '🛒', kind: 'expense', archived: false },
  { name: 'Coffee', emoji: '☕', kind: 'expense', archived: false },
  { name: 'Old hobby', emoji: '🎲', kind: 'expense', archived: true }
];

test('a new category name is required and unique ignoring case', () => {
  assert.equal(C.validateCategoryName(cats, '   ').ok, false);
  assert.equal(C.validateCategoryName(cats, '  groceries ').ok, false);
  assert.equal(C.validateCategoryName(cats, 'COFFEE').ok, false);
  const fresh = C.validateCategoryName(cats, ' School ');
  assert.equal(fresh.ok, true);
  assert.equal(fresh.name, 'School');
  assert.equal(C.validateCategoryName(cats, 'coffee', 'Coffee').ok, true, 'renaming a category to a different case of itself is allowed');
  assert.equal(C.validateCategoryName(cats, 'groceries', 'Coffee').ok, false);
});

test('archived categories stay stored but drop out of pickers unless already selected', () => {
  assert.deepEqual(C.visibleCategories(cats).map(cat => cat.name), ['Groceries', 'Coffee']);
  assert.deepEqual(C.visibleCategories(cats, 'Old hobby').map(cat => cat.name), ['Groceries', 'Coffee', 'Old hobby']);
  assert.deepEqual(C.visibleCategories(cats, 'old hobby').map(cat => cat.name), ['Groceries', 'Coffee', 'Old hobby']);
});

test('rename rewrites expenses and budgets and keeps the category row', () => {
  const book = {
    categories: cats.map(cat => ({ ...cat })),
    expenses: [{ id: '1', category: 'Coffee' }, { id: '2', category: 'Groceries' }],
    budgets: [{ id: 'b', category: 'Coffee' }],
    recurring: [{ id: 'r', category: 'Coffee' }],
    pending: [{ row_id: 'p', suggested_category: 'Coffee' }]
  };
  const next = C.applyCategoryRename(book, 'Coffee', 'Cafe', '🥤');
  assert.equal(next.ok, true);
  assert.equal(next.categories.find(cat => cat.emoji === '🥤').name, 'Cafe');
  assert.equal(book.categories.find(cat => cat.emoji === '☕').name, 'Coffee', 'input is not mutated');
  assert.equal(next.expenses[0].category, 'Cafe');
  assert.equal(next.expenses[1].category, 'Groceries');
  assert.equal(next.budgets[0].category, 'Cafe');
  assert.equal(next.recurring[0].category, 'Cafe');
  assert.equal(next.pending[0].suggested_category, 'Cafe');
  assert.equal(next.changed, 4);
  const parsed = C.parseWorkbook({
    Categories: [C.tabByKey('categories').headers, ['Cafe', '🥤', 'expense', 'TRUE']]
  });
  assert.equal(parsed.categories[0].archived, true);
  assert.equal(parsed.categories[0].kind, 'expense');
});
