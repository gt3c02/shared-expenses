import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { secretFindings } from '../core.js';

const root = fileURLToPath(new URL('..', import.meta.url));

test('scanner flags emails, tokens, and sheet ids, and allows the public client id', () => {
  const client = '941128245277-h2mc6ae7cpe0ese9s7j3cgpsgmnt996b.apps.googleusercontent.com';
  assert.equal(secretFindings(`client ${client} only`).length, 0);
  const email = 'person' + '@' + 'example.com';
  assert.ok(secretFindings(`contact ${email}`).some(f => f.kind === 'email'));
  const token = 'ya' + '29.fake-token';
  assert.ok(secretFindings(token).some(f => f.kind === 'token'));
  const key = 'AI' + 'zaSyFakeKey0123456789012345678901234';
  assert.ok(secretFindings(key).some(f => f.kind === 'token'));
  const sheet = '/spreadsheets/d/' + 'a'.repeat(44);
  assert.ok(secretFindings(sheet).some(f => f.kind === 'sheet' || f.kind === 'sheet-id'));
  assert.ok(secretFindings(`"${'c'.repeat(44)}"`).some(f => f.kind === 'sheet-id'));
  assert.equal(secretFindings('sha384-' + 'a'.repeat(47)).length, 0);
});

test('the repository contains no sheet ids, tokens, or emails', () => {
  const skipDir = new Set(['.git', 'node_modules']);
  const binary = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.woff', '.woff2', '.zip']);
  const files = [];
  const walk = dir => {
    for (const name of readdirSync(dir)) {
      if (skipDir.has(name)) continue;
      const path = join(dir, name);
      const st = statSync(path);
      if (st.isDirectory()) walk(path);
      else if (!binary.has(extname(name).toLowerCase())) files.push(path);
    }
  };
  walk(root);
  const problems = [];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    const found = secretFindings(text);
    for (const f of found) problems.push(`${relative(root, file)} ${f.kind} ${f.match}`);
  }
  assert.deepEqual(problems, []);
});

test('the service worker caches the app shell only', () => {
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  assert.match(sw, /shared-expenses-v\d+/);
  assert.match(sw, /url\.origin !== self\.location\.origin/);
  assert.match(sw, /method !== 'GET'/);
});
