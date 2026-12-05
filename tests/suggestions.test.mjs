import { test } from 'node:test';
import assert from 'node:assert/strict';
import { descriptionSuggestions } from '../core.js';

const rows = [
  { description: 'Milk', category: 'Groceries', date: '2026-01-01', created_at: '2026-01-01T00:00:00.000Z', deleted: false },
  { description: 'milk', category: 'Groceries', date: '2026-02-01', created_at: '2026-02-01T00:00:00.000Z', deleted: false },
  { description: '  Milk  ', category: 'Groceries', date: '2026-03-01', updated_at: '2026-03-02T00:00:00.000Z', created_at: '2026-03-01T00:00:00.000Z', deleted: false },
  { description: 'Bread', category: 'Groceries', date: '2026-04-01', created_at: '2026-04-01T00:00:00.000Z', deleted: false },
  { description: 'Bread', category: 'Groceries', date: '2026-05-01', created_at: '2026-05-01T00:00:00.000Z', deleted: false },
  { description: 'Eggs', category: 'Groceries', date: '2026-06-01', created_at: '2026-06-01T00:00:00.000Z', deleted: false },
  { description: 'Eggs', category: 'Groceries', date: '2026-01-15', created_at: '2026-01-15T00:00:00.000Z', deleted: false },
  { description: 'Eggs', category: 'Groceries', date: '2026-01-20', created_at: '2026-01-20T00:00:00.000Z', deleted: false },
  { description: 'Eggs', category: 'Groceries', date: '2026-01-21', created_at: '2026-01-21T00:00:00.000Z', deleted: false },
  { description: 'Eggs', category: 'Groceries', date: '2026-01-22', created_at: '2026-01-22T00:00:00.000Z', deleted: false },
  { description: 'Deleted item', category: 'Groceries', created_at: '2026-12-01T00:00:00.000Z', deleted: true },
  { description: 'Latte', category: 'Coffee', created_at: '2026-12-01T00:00:00.000Z', deleted: false },
  { description: '   ', category: 'Groceries', created_at: '2026-12-01T00:00:00.000Z', deleted: false }
];

test('suggestions rank by count, then recency, and keep the newest spelling', () => {
  const list = descriptionSuggestions(rows, 'Groceries', 8);
  assert.deepEqual(list, ['Eggs', 'Milk', 'Bread']);
  assert.equal(list[1], 'Milk', 'three milk spellings collapse to the March spelling');
});

test('tie on count uses the more recent description first', () => {
  const tied = [
    { description: 'Older', category: 'Pets', created_at: '2026-01-01T00:00:00.000Z', deleted: false },
    { description: 'Newer', category: 'Pets', created_at: '2026-06-01T00:00:00.000Z', deleted: false }
  ];
  assert.deepEqual(descriptionSuggestions(tied, 'pets'), ['Newer', 'Older']);
});

test('deleted rows and other categories are excluded', () => {
  const list = descriptionSuggestions(rows, 'Groceries');
  assert.equal(list.includes('Deleted item'), false);
  assert.equal(list.includes('Latte'), false);
});

test('an empty or unknown category returns no suggestions', () => {
  assert.deepEqual(descriptionSuggestions(rows, ''), []);
  assert.deepEqual(descriptionSuggestions(rows, 'Travel'), []);
  assert.deepEqual(descriptionSuggestions([], 'Groceries'), []);
});

test('a typed prefix filters the chips and the limit is honoured', () => {
  assert.deepEqual(descriptionSuggestions(rows, 'Groceries', 8, 'br'), ['Bread']);
  assert.deepEqual(descriptionSuggestions(rows, 'Groceries', 1), ['Eggs']);
  assert.deepEqual(descriptionSuggestions(rows, 'Groceries', 8, 'zzz'), []);
});
