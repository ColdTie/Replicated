// Scripted headless playtest of the worlds' threats (Steve 2026-12-22; src/data/threats.json, src/entities/Storm.ts):
// havens are calm; hunting creatures come at you in the wilds and leave the world's own material; the night ones sleep
// by day; a storm hurts in the open and not beside a rock, and uncovers the world's material; the town is safe.
// Usage: npm run build && node tools/playtest-threats.mjs (saves screenshots/threat-storm.png, threat-night.png)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { chromium } from 'playwright';
const port = 4254;
const ITEMS = JSON.parse(fs.readFileSync('src/data/items.json', 'utf8'));
const server = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], { stdio: 'ignore', detached: true });
for (;;) { try { if ((await fetch(`http://localhost:${port}/Replicated/`)).ok) break; } catch { /* not up yet */ } await new Promise((r) => setTimeout(r, 200)); }
const errors = [];
const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'] });
const log = (...a) => console.log(...a);
const fail = (m) => { errors.push(m); log('FAIL', m); };
try {
  const page = await b.newPage({ viewport: { width: 960, height: 540 } });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const ev = (f, arg) => page.evaluate(f, arg);
  const go = async (star, pi, hour = 12) => {
    await page.goto(`http://localhost:${port}/Replicated/?shot=1&at=${star}&pi=${pi}&hour=${hour}&rain=0`);
    await page.waitForFunction(() => !!window.__scene?.player && window.__scene.nodes.length > 0, null, { timeout: 30000 });
  };
  const until = (f, arg, what, ms = 15000) => page.waitForFunction(f, arg, { timeout: ms }).then(() => true).catch(() => { fail(what); return false; });
  // havens: nothing hunts and no storm comes
  await go('gliese-1276', 1);
  if (await ev(() => window.__scene.enemies.length > 0 || !!window.__scene.storm)) fail('Rootmere is not calm');

  // (the screenshot pose stages the first few by the town: the last ones stand where the world put them)
  // Hushfen: hoppers out in the wilds, never by the town, that come at you though the world is shy
  await go('gliese-915', 1);
  const h = await ev(() => { const s = window.__scene, c = s.map.base.center; s.frozen = false; const es = s.enemies;
    return { n: es.length, safe: es.filter((e) => s.inTown(e.homeX, e.homeY)).length, near: Math.round(Math.min(...es.map((e) => Math.hypot(e.homeX - c.x, e.homeY - c.y))) / 16) }; });
  log('hushfen', JSON.stringify(h));
  if (h.n < 6 || h.safe) fail('the creatures of Hushfen are missing or too near the town');
  const before = await ev(() => { const s = window.__scene, e = s.enemies.at(-1); s.player.locked = false; s.player.setPosition(e.x - 40, e.y); return s.player.hp; });
  await until((hp) => window.__scene.player.hp < hp, before, 'the hopper never came at you', 20000);
  await ev(() => { const s = window.__scene; s.player.hp = 5; s.player.invulnUntil = Infinity; });
  await until(() => { const s = window.__scene, e = s.enemies.at(-1); if (e.alive && e.hittable !== false) e.hit(1, { x: 1, y: 0, clone() { return this; } }, 10); s.player.setPosition(e.x - 8, e.y); return !e.alive; }, null, 'the hopper did not fall');
  await until(() => (window.__scene.supplies.lichenglass ?? 0) >= 1, null, 'it left no lichenglass');

  // Murrowfell: asleep by day, up at night
  await go('gj-1061', 2, 12);
  await ev(() => { window.__scene.frozen = false; });
  await page.waitForTimeout(600);
  const day = await ev(() => ({ n: window.__scene.enemies.length, up: window.__scene.enemies.filter((e) => e.alive).length }));
  await go('gj-1061', 2, 23);
  await ev(() => { window.__scene.frozen = false; });
  await page.waitForTimeout(600);
  const night = await ev(() => ({ n: window.__scene.enemies.length, up: window.__scene.enemies.filter((e) => e.alive).length }));
  log('murrowfell day', JSON.stringify(day), 'night', JSON.stringify(night));
  if (day.n < 8 || day.up !== 0) fail('the creatures of Murrowfell are up by day');
  if (night.up < 8) fail('they do not come up at night');
  await ev(() => { const s = window.__scene, e = s.enemies.at(-1); s.player.setPosition(e.x - 34, e.y + 6); s.cameras.main.centerOn(e.x, e.y); });
  await page.waitForTimeout(500);
  await page.screenshot({ path: 'screenshots/threat-night.png' });

  // Sunsilt: the storm says it comes, hurts in the open, spares you beside a rock and in the town, uncovers silthaze
  await go('gliese-915', 2);
  const open = await ev(() => {
    const s = window.__scene, m = s.map; s.frozen = false; s.player.locked = false;
    const clear = (x, y, r) => { for (let i = 0; i < 16; i++) for (const q of [6, r / 2, r]) if (s.blockedAt(x + Math.cos(i * 0.39) * q, y + Math.sin(i * 0.39) * q)) return false; return !s.inTown(x, y); };
    let out = null, by = null;
    for (let y = 6; y < m.h - 6 && !(out && by); y++) for (let x = 6; x < m.w - 6; x++) {
      const px = x * 16 + 8, py = y * 16 + 8;
      if (!out && clear(px, py, 60)) out = { x: px, y: py };
      if (!by && !s.blockedAt(px, py) && !s.inTown(px, py) && s.blockedAt(px + 12, py)) by = { x: px, y: py };
    }
    s.player.setPosition(out.x, out.y); s.storm.now();
    return { out, by, hp: s.player.hp };
  });
  await until(() => window.__scene.storm.state === 'warn', null, 'no warning');
  await until(() => window.__scene.storm.state === 'blow', null, 'the storm did not come', 15000);
  await until((o) => { const s = window.__scene; if (s.player.hp === o.hp) s.player.setPosition(o.out.x, o.out.y); return s.player.hp < o.hp; }, open, 'the storm did not hurt in the open', 12000);
  await page.screenshot({ path: 'screenshots/threat-storm.png' });
  await ev((o) => { const s = window.__scene; s.player.setPosition(o.by.x, o.by.y); }, open);
  await page.waitForTimeout(700);
  const hp = await ev(() => ({ hp: window.__scene.player.hp, lee: window.__scene.storm.lee }));
  await until(() => window.__scene.storm.state === 'calm', null, 'the storm did not end', 30000);
  const after = await ev(() => ({ hp: window.__scene.player.hp, own: window.__scene.shards.filter((x) => x.kind === 'own').length }));
  log('storm', JSON.stringify(hp), JSON.stringify(after));
  if (!hp.lee || after.hp < hp.hp) fail('beside a rock the storm still hurt');
  if (after.own < 2) fail('the storm uncovered nothing');
} catch (e) {
  fail(String(e));
} finally {
  await b.close();
  try { process.kill(-server.pid); } catch { /* gone */ }
}
if (errors.length) { console.log('ERRORS', errors); process.exit(1); }
console.log('OK');
