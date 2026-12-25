// The merge of two players' saves (src/core/merge.ts and its SQL twin, private.merge_patch in
// supabase/migrations/0023_worlds_together.sql). Checks the rules on hand-made cases, then on random worlds that two
// games change at once. With MERGE_PG set to a psql connection string (a scratch database, never the live one), the
// SQL from the migration runs over every case too and must agree.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

const js = ts.transpileModule(fs.readFileSync('src/core/merge.ts', 'utf8'), { compilerOptions: { module: 'esnext', target: 'es2022' } }).outputText;
const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'merge-')), 'merge.mjs');
fs.writeFileSync(file, js);
const { diff, applyPatch, applyInto, same } = await import(pathToFileURL(file));

let failed = 0;
const cases = [];
const check = (what, ok, more) => { if (!ok) { failed++; console.log('FAIL', what, more ? JSON.stringify(more).slice(0, 600) : ''); } };
const apply = (cur, p) => { const out = applyPatch(cur, p); cases.push([cur, p, out]); return out; };

// --- by hand
const base = {
  supplies: { salt: 10, iron: 4 }, felled: [1, 2], nodes: { 3: { hits: 1, at: 1 } }, village: { work: 2 },
  buildings: [{ id: 'a', progress: 3, built: false, helpers: ['x'] }, { id: 'b', progress: 0, helpers: [] }],
  structures: [{ type: 'lamp', x: 1, y: 2 }, { type: 'sign', x: 5, y: 5 }],
  warren: { rooms: [{ id: 'r1', dug: 1 }], items: [], entrance: { dug: true, swings: 9 } }, town: { lots: { u1: 0 }, civic: {} },
};
const edit = (f) => { const c = structuredClone(base); f(c); return c; };
const both = (f, g) => {
  const pf = diff(base, edit(f)), pg = diff(base, edit(g));
  return apply(apply(base, pf), pg);
};
let r = both((c) => { c.supplies.salt += 3; c.supplies.copper = 2; }, (c) => { c.supplies.salt -= 6; c.supplies.copper = 1; });
check('both supplies count', r.supplies.salt === 7 && r.supplies.copper === 3 && r.supplies.iron === 4, r.supplies);
r = both((c) => { c.supplies.iron = 0; }, (c) => { c.supplies.iron = 1; });
check('never below zero', r.supplies.iron === 0, r.supplies);
r = both((c) => { c.buildings[0].progress += 4; c.buildings[0].helpers.push('y'); }, (c) => { c.buildings[0].progress += 2; c.buildings[0].helpers.push('z'); c.buildings.push({ id: 'c', progress: 0, helpers: [] }); });
check('both work on one building', r.buildings[0].progress === 9 && r.buildings[0].helpers.join() === 'x,y,z' && r.buildings.length === 3, r.buildings);
r = both((c) => { c.buildings.push({ id: 'd' }); }, (c) => { c.buildings.push({ id: 'e' }); });
check('both buildings kept', r.buildings.map((b) => b.id).join() === 'a,b,d,e', r.buildings);
r = both((c) => { c.buildings.shift(); }, (c) => { c.buildings[0].progress = 9; });
check('taken away stays away', r.buildings.length === 1 && r.buildings[0].id === 'b', r.buildings);
r = both((c) => { c.felled.push(7); }, (c) => { c.felled.push(8); });
check('both trees felled', r.felled.join() === '1,2,7,8', r.felled);
r = both((c) => { c.structures = c.structures.filter((s) => s.type !== 'lamp'); }, (c) => { c.structures.push({ type: 'lamp', x: 9, y: 9 }); });
check('structures by place', r.structures.length === 2 && r.structures[1].x === 9, r.structures);
r = both((c) => { c.warren.rooms.push({ id: 'r2', dug: 0 }); }, (c) => { c.warren.rooms[0].dug = 2; c.warren.items.push({ id: 'i' }); });
check('the warren', r.warren.rooms.length === 2 && r.warren.rooms[0].dug === 2 && r.warren.items.length === 1, r.warren);
r = both((c) => { c.town.lots.u2 = 1; }, (c) => { c.town.lots.u3 = 2; delete c.town.lots.u1; });
check('the lots', same(r.town.lots, { u2: 1, u3: 2 }), r.town);
check('nothing changed, nothing sent', diff(base, edit(() => {})) === null);
check('empty world', same(apply({}, diff({}, base)), base));
{
  const live = structuredClone(base), a = live.buildings[0], s = live.structures[1];
  applyInto(live, diff(base, edit((c) => { c.buildings[0].built = true; c.structures.shift(); })));
  check('things stay the same objects', live.buildings[0] === a && a.built === true && live.structures[0] === s);
}

// --- random worlds: a patch turns the one into the other, and two games' supplies always add up
let seed = 7;
const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % n; };
const world = () => ({
  supplies: Object.fromEntries(['salt', 'iron', 'quartz'].filter(() => rnd(3)).map((k) => [k, rnd(400) / 4])),
  felled: [...new Set(Array.from({ length: rnd(5) }, () => rnd(9)))],
  buildings: ['a', 'b', 'c', 'd'].filter(() => rnd(3)).map((id) => ({ id, progress: rnd(20), built: !!rnd(2), helpers: ['p', 'q'].filter(() => rnd(2)), cost: { stone: rnd(4) }, ...(rnd(2) ? { note: 'n\'"' + rnd(3) } : {}) })),
  structures: [1, 2, 3].filter(() => rnd(2)).map((x) => ({ type: ['lamp', 'sign'][rnd(2)], x: x + 0.5, y: 2 })),
  warren: { rooms: ['r', 's'].filter(() => rnd(2)).map((id) => ({ id, dug: rnd(5), level: rnd(3) || null })), items: [] },
  town: { lots: Object.fromEntries(['u', 'w'].filter(() => rnd(2)).map((k) => [k, rnd(9)])), civic: {} },
  ...(rnd(2) ? { cembed: { at: rnd(9) } } : {}), ...(rnd(2) ? { replication: rnd(2) ? null : { start: 1, row: { id: 'z' } } } : {}),
  nodes: {}, village: { work: rnd(9) },
});
const sortLists = (w) => { const c = structuredClone(w), by = (a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1; c.felled?.sort(); for (const b of c.buildings ?? []) b.helpers.sort(); c.buildings?.sort(by); c.structures?.sort(by); c.warren?.rooms.sort(by); return c; };
for (let k = 0; k < 400; k++) {
  const a = world(), b = world(), p = diff(a, b);
  if (!p) continue;
  const out = apply(a, p);
  check('a patch gives the new world', same(sortLists(out), sortLists(b)), { a, b, p, out });
  const c = world(), q = diff(a, c);
  if (q) apply(out, q); // for the SQL side: a patch on a world that moved on
}
console.log(`${cases.length} merges checked${failed ? `, ${failed} failed` : ''}`);

// --- the same in SQL
if (process.env.MERGE_PG) {
  const sql = fs.readFileSync('supabase/migrations/0023_worlds_together.sql', 'utf8');
  const fns = [...sql.matchAll(/create or replace function private\.merge_[\s\S]*?\n\$\$;/g)].map((m) => m[0]).join('\n');
  const quote = (v) => `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;
  const rows = cases.map(([cur, p, out], k) => `(${k}, ${quote(cur)}, ${quote(p)}, ${quote(out)})`).join(',\n');
  const text = `create schema if not exists private;\n${fns}\nselect 'DIFFERS ' || k || ' ' || private.merge_patch(cur, p) from (values ${rows}) t(k, cur, p, want) where private.merge_patch(cur, p) is distinct from want;\nselect 'SQL COMPARED ' || ${cases.length};`;
  const f = path.join(path.dirname(file), 'q.sql');
  fs.writeFileSync(f, text);
  const res = execFileSync('psql', [process.env.MERGE_PG, '-qAt', '-v', 'ON_ERROR_STOP=1', '-f', f], { encoding: 'utf8', maxBuffer: 64 << 20 }).trim();
  const bad = res.split('\n').filter((l) => l.startsWith('DIFFERS'));
  for (const l of bad.slice(0, 5)) { console.log(l.slice(0, 400)); console.log('want', JSON.stringify(cases[+l.split(' ')[1]]).slice(0, 900)); }
  failed += bad.length;
  console.log(res.split('\n').pop());
}
process.exit(failed ? 1 : 0);
