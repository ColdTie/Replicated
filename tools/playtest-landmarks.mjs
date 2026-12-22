// Scripted headless playtest of the five landmarks (Steve 2026-12-22; src/data/landmarks.json, src/entities/Landmark.ts):
// Glasswind's arch plays a tune and still the wind when it is played back; Mirrorfen's pool shows a far Vessel and its
// words; Cinderwake's Ashmaw takes Ember and gives a glass from another world; Lanternfen's moth is followed from
// lantern to lantern and one goes with you; Sunsilt's ring hums for something buried, dug up on the spot.
// Usage: npm run build && node tools/playtest-landmarks.mjs (saves screenshots/landmark-*.png)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { chromium } from 'playwright';
const port = 4255;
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
  const place = (dx, dy, what) => ev(([dx, dy, what]) => {
    const s = window.__scene, l = s.landmark; if (!l) return null;
    s.frozen = true; s.player.locked = false; s.player.invulnUntil = Infinity; s.player.setPosition(l.at.x + dx, l.at.y + dy);
    s.cameras.main.centerOn(l.at.x + dx, l.at.y + dy);
    const c = s.map.base.center; return { what, tiles: Math.round(Math.hypot(l.at.x - c.x, l.at.y - c.y) / 16), town: s.inTown(l.at.x, l.at.y) };
  }, [dx, dy, what]);
  const swing = (x, y) => ev(([x, y]) => window.__scene.landmark.strike(x, y, 12), [x, y]);
  const own = () => ev(() => window.__scene.shards.filter((q) => q.kind === 'own').length + (window.__scene.supplies[window.__scene.trade.own] ?? 0));
  const shot = async (n) => { await page.waitForTimeout(500); await page.screenshot({ path: `screenshots/landmark-${n}.png` }); };
  const check = (p) => { log(JSON.stringify(p)); if (!p || p.town) fail(`no landmark out in the wilds: ${JSON.stringify(p)}`); };

  // Glasswind: a wrong note plays the tune again; the right ones still the storm and pay
  await go('lalande-21185', 1);
  check(await place(0, 52, 'glasswind'));
  await shot('arch');
  const had = await own();
  const strikeChime = (i) => ev((i) => { const l = window.__scene.landmark, c = l.chimes[i]; return l.strike(c.x, c.y - 8, 6); }, i);
  await strikeChime(2);
  await until(() => window.__scene.landmark.state === 'listens', null, 'the arch did not play its tune');
  const tune = await ev(() => window.__scene.landmark.tune);
  await strikeChime((tune[0] + 1) % 5);
  if (await ev(() => window.__scene.landmark.state) !== 'plays') fail('a wrong note was taken');
  await until(() => window.__scene.landmark.state === 'listens', null, 'the tune was not played again');
  for (const n of tune) { await strikeChime(n); await page.waitForTimeout(120); }
  await until((h) => { const s = window.__scene; return s.landmark.state === 'done' && s.storm.until === Infinity && s.shards.filter((q) => q.kind === 'own').length + (s.supplies[s.trade.own] ?? 0) >= h + 6; }, had, 'the arch did not answer');

  // Mirrorfen: a Vessel far away and what it would tell you
  await go('gliese-40', 1);
  check(await place(0, 60, 'mirrorfen'));
  await ev(() => { const s = window.__scene; const r = (id, name, star_id, planet_index, text) => ({ id, name, star_id, planet_index, status: 'active', traits: { tell: { text, at: '' } }, model: 'vessel' });
    s.minds.everyone = [r('t1', 'Tamsin', 'gliese-1012', 1, 'The shallows ring at low tide. I set a stone where you should sit.'), r('t2', 'Vigil', 'gliese-915', 2, 'Silt again today.')]; s.landmark.nextAt = 0; });
  await until(() => window.__scene.landmark.shown === 'Tamsin', null, 'the mirror shows nobody');
  await shot('mirror');
  await ev(() => { const l = window.__scene.landmark; l.strike(l.at.x, l.at.y + 20, 12); });
  if (await ev(() => window.__scene.landmark.shown) !== 'Vigil') fail('a swing did not turn the mirror to the next Vessel');

  // Cinderwake: too little Ember is refused; enough gives a glass from another world
  await go('gliese-2021', 2);
  check(await place(0, 26, 'cinderwake'));
  // the staged pose leaves three loose Ember that fly to the player: gone first, so the count below is only the Ashmaw's
  await ev(() => { const s = window.__scene; for (const q of s.shards) q.destroy(); s.shards = []; s.embers = 5; });
  await ev(() => { const l = window.__scene.landmark; l.strike(l.at.x, l.at.y, 12); });
  if (await ev(() => window.__scene.embers) !== 5) fail('the Ashmaw took Ember it should refuse');
  await shot('vent');
  await ev(() => { window.__scene.embers = 50; });
  await page.keyboard.press('ArrowUp', { delay: 120 }); // a real swing at it
  await page.keyboard.press('Space', { delay: 60 });
  await until(() => { const s = window.__scene, g = s.landmark.gave; return g && g !== s.trade.own && (s.supplies[g] ?? 0) >= 3 && s.embers === 30; }, null, 'the Ashmaw gave nothing');
  log('ashmaw gave', await ev(() => window.__scene.landmark.gave));

  // Lanternfen: from lantern to lantern
  await go('gliese-867', 1);
  check(await place(0, 24, 'lanternfen'));
  const spots = await ev(() => window.__scene.landmark.spots);
  if (spots.length < 5) fail(`only ${spots.length} lanterns`);
  await shot('moth');
  for (let i = 0; i < spots.length; i++) {
    await ev(([x, y]) => window.__scene.player.setPosition(x, y + 14), [spots[i].x, spots[i].y]);
    if (!await until((n) => window.__scene.landmark.leg > n, i, `the moth did not go on from lantern ${i + 1}`, 20000)) break;
  }
  await until(() => !!window.__scene.companion, null, 'no moth goes with you');

  // Sunsilt: the ring, the hum, the digging
  await go('gliese-915', 2);
  check(await place(0, 30, 'sunsilt'));
  await shot('ring');
  const at = await ev(() => window.__scene.landmark.at);
  await swing(at.x, at.y - 10);
  const pit = await ev(() => window.__scene.landmark.buried);
  if (!pit || Math.hypot(pit.x - at.x, pit.y - at.y) < 180) fail('nothing is buried far off');
  else {
    const before = await own();
    await ev((p) => window.__scene.player.setPosition(p.x + 60, p.y), pit);
    await swing(pit.x + 60, pit.y);
    if (!await ev(() => window.__scene.landmark.buried)) fail('it was dug up from too far away');
    await ev((p) => window.__scene.player.setPosition(p.x + 6, p.y), pit);
    await swing(pit.x, pit.y);
    await until((n) => { const s = window.__scene; return !s.landmark.buried && s.shards.filter((q) => q.kind === 'own').length + (s.supplies[s.trade.own] ?? 0) >= n + 4; }, before, 'the digging gave nothing');
  }

  // a world without one
  await go('gliese-1276', 1);
  if (await ev(() => !!window.__scene.landmark)) fail('Rootmere has a landmark it should not');
} catch (e) {
  fail(String(e));
} finally {
  await b.close();
  try { process.kill(-server.pid); } catch { /* gone */ }
}
if (errors.length) { console.log('ERRORS', errors); process.exit(1); }
console.log('OK');
