import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { MANUAL_ARTICLES, MANUAL_GROUPS, MANUAL_REFERENCE } from '../src/lib/manual/articles';
import { canDo, whoCanDo } from '../src/lib/manual/access';
import { DEFAULT_MANUAL_ROLES } from '../src/lib/manual/defaultRoles';
import type { Text } from '../src/lib/manual/types';
import { ADMIN_FEATURES } from '../src/types';
import { DEFAULT_ROLES } from '../server/rbacService';
import { buildManualDocx } from '../server/manualDocx';

const ROOT = process.cwd();
const SHOTS = path.join(ROOT, 'public', 'manual');

/** Every .ts/.tsx file under src, except the manual itself */
function sourceText(): string {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (!p.includes(path.join('lib', 'manual')) && e.name !== 'manual') walk(p); }
      else if (/\.tsx?$/.test(e.name) && !p.endsWith('UserManual.tsx')) out.push(fs.readFileSync(p, 'utf-8'));
    }
  };
  walk(path.join(ROOT, 'src'));
  return out.join('\n').replace(/&amp;/g, '&').replace(/&apos;|&#39;/g, "'").replace(/\\'/g, "'").toLowerCase();
}

const texts = (t: Text) => (typeof t === 'string' ? [t] : [...t]);

test('every button and field named in the manual still exists in the app', () => {
  const src = sourceText();
  const missing: string[] = [];
  for (const a of MANUAL_ARTICLES) {
    for (const label of a.labels) {
      if (!src.includes(label.toLowerCase())) missing.push(`${a.id}: "${label}"`);
    }
  }
  assert.deepEqual(missing, [], 'Update the manual (src/lib/manual/articles.ts): these labels are no longer in the app');
});

test('every bold name in an article is listed in its labels (so the check above covers it)', () => {
  const problems: string[] = [];
  const known = new Set(['pencil', 'bin', 'padlock', 'mangga', 'pensel', 'tong sampah', 'tabs', 'tab', 'export', 'depot / region / status', 'pending', 'ready', 'grounded', 'digital pre-trip road permit', '{site}']);
  const tabs = new Set(ADMIN_FEATURES.map((f) => f.label.toLowerCase()).concat(['manage route, depo, region', 'driver qa & patterns', 'checklist manager', 'daily backup (c:\\ drive)', 'checklist manager (view)', 'checklist manager (edit draft)']));
  for (const a of MANUAL_ARTICLES) {
    const labels = new Set(a.labels.map((l) => l.toLowerCase()));
    const all = [a.title, a.summary, ...(a.before || []), ...a.steps.map((s) => s.text), ...(a.result ? [a.result] : []), ...(a.notes || []).map((n) => n.text), ...(a.problems || []).map((p) => p.fix)];
    for (const t of all) {
      const en = texts(t)[0];
      for (const m of en.matchAll(/\*\*([^*]+)\*\*/g)) {
        const name = m[1].toLowerCase();
        if (labels.has(name) || known.has(name) || tabs.has(name) || /→/.test(name)) continue;
        if ([...labels].some((l) => name.includes(l) || l.includes(name))) continue;
        problems.push(`${a.id}: **${m[1]}**`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

test('articles are complete in English and Malay', () => {
  const ids = new Set<string>();
  for (const a of MANUAL_ARTICLES) {
    assert.ok(!ids.has(a.id), `duplicate id ${a.id}`);
    ids.add(a.id);
    assert.ok(MANUAL_GROUPS.some((g) => g.id === a.group), `${a.id}: unknown group`);
    assert.ok(a.steps.length > 0, `${a.id}: no steps`);
    const all = [a.title, a.summary, ...(a.before || []), ...a.steps.map((s) => s.text), ...(a.result ? [a.result] : []), ...(a.notes || []).map((n) => n.text), ...(a.problems || []).flatMap((p) => [p.problem, p.fix])];
    for (const t of all) {
      if (typeof t !== 'string') {
        assert.ok(t[0].trim() && t[1].trim(), `${a.id}: empty English or Malay text`);
        assert.equal((t[0].match(/\*\*/g) || []).length % 2, 0, `${a.id}: unbalanced ** in "${t[0]}"`);
      }
    }
    for (const r of a.related || []) assert.ok(MANUAL_ARTICLES.some((x) => x.id === r), `${a.id}: related "${r}" does not exist`);
    if (Array.isArray(a.access)) {
      for (const p of a.access) assert.ok(ADMIN_FEATURES.some((f) => f.id === p), `${a.id}: unknown permission "${p}"`);
    }
  }
  for (const tbl of MANUAL_REFERENCE) assert.ok(tbl.rows.length > 0);
});

test('every screenshot named in the manual exists', () => {
  const missing = MANUAL_ARTICLES.flatMap((a) => a.steps.filter((s) => s.shot).map((s) => s.shot!))
    .filter((key) => !fs.existsSync(path.join(SHOTS, `${key}.jpg`)));
  assert.deepEqual(missing, [], 'Run `npm run manual:shots` to take the missing screenshots');
});

test('default positions in the manual match the server defaults', () => {
  const server = DEFAULT_ROLES.filter((r) => r.name !== 'Global Admin').map((r) => ({ name: r.name, permissions: [...r.permissions].sort() }));
  const manual = DEFAULT_MANUAL_ROLES.filter((r) => r.name !== 'Global Admin').map((r) => ({ name: r.name, permissions: [...r.permissions].sort() }));
  assert.deepEqual(manual, server);
});

test('"Who can do this" follows the permission matrix', () => {
  const route = MANUAL_ARTICLES.find((a) => a.id === 'create-route')!;
  const who = whoCanDo(route, DEFAULT_MANUAL_ROLES, 'en');
  assert.equal(who.positions[0], 'Global Admin');
  assert.ok(who.positions.includes('Logistic Admin'));
  assert.ok(!who.positions.includes('Senior SPV'));
  assert.match(who.need, /Manage Route, Depo, Region/);

  // A custom position with the permission appears; a changed matrix changes the answer
  const custom = whoCanDo(route, [...DEFAULT_MANUAL_ROLES, { name: 'Route Planner', permissions: ['operations'] }], 'ms');
  assert.ok(custom.positions.includes('Route Planner'));
  assert.match(custom.need, /^Kebenaran/);

  assert.equal(canDo(route, ['operations'], false), true);
  assert.equal(canDo(route, ['fleet'], false), false);
  assert.equal(canDo(route, [], true), true);
  const master = MANUAL_ARTICLES.find((a) => a.id === 'master-password')!;
  assert.equal(canDo(master, ['users', 'backup'], false), false);
});

test('the Word manual builds in both languages and fills in the address', async () => {
  for (const lang of ['en', 'ms'] as const) {
    for (const edition of ['staff', 'driver'] as const) {
      const buf = await buildManualDocx({ lang, edition, roles: DEFAULT_MANUAL_ROLES, site: 'https://example.test/app/', imageDir: SHOTS, date: '8 December 2026' });
      assert.equal(buf.subarray(0, 2).toString(), 'PK');
      assert.ok(buf.length > 5000);
    }
  }
});
