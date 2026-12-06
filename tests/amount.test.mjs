import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evalAmountExpression } from '../core.js';

test('multiplication and division happen before addition and subtraction', () => {
  assert.equal(evalAmountExpression('1+2*3'), 7);
  assert.equal(evalAmountExpression('1+2×3'), 7);
  assert.equal(evalAmountExpression('10-3*2'), 4);
  assert.equal(evalAmountExpression('2×3+1'), 7);
  assert.equal(evalAmountExpression('8/2+1'), 5);
  assert.equal(evalAmountExpression('12÷4'), 3);
  assert.equal(evalAmountExpression('1 + 2 × 3'), 7);
});

test('decimal arithmetic stays exact in pence', () => {
  assert.equal(evalAmountExpression('0.1+0.2'), 0.3);
  assert.equal(evalAmountExpression('0.10+0.20'), 0.3);
  assert.equal(evalAmountExpression('1.50'), 1.5);
  assert.equal(evalAmountExpression('10×0.15'), 1.5);
  assert.equal(evalAmountExpression('1÷4'), 0.25);
  assert.equal(evalAmountExpression('5-10+8'), 3);
});

test('invalid expressions, a trailing operator, and divide by zero return null', () => {
  assert.equal(evalAmountExpression(''), null);
  assert.equal(evalAmountExpression('1+'), null);
  assert.equal(evalAmountExpression('+1'), null);
  assert.equal(evalAmountExpression('-2'), null);
  assert.equal(evalAmountExpression('1.2.3'), null);
  assert.equal(evalAmountExpression('1..2'), null);
  assert.equal(evalAmountExpression('1.'), null);
  assert.equal(evalAmountExpression('1/0'), null);
  assert.equal(evalAmountExpression('2÷0'), null);
  assert.equal(evalAmountExpression('3-10'), null);
  assert.equal(evalAmountExpression('()'), null);
  assert.equal(evalAmountExpression('2++2'), null);
});

test('the amount parser does not use eval', () => {
  const src = readFileSync(new URL('../core.js', import.meta.url), 'utf8');
  const start = src.indexOf('export function evalAmountExpression');
  const end = src.indexOf('function toPence');
  const fn = src.slice(start, end);
  assert.equal(/\beval\s*\(/.test(fn), false);
  assert.equal(/new Function/.test(fn), false);
});
