// Scripted headless playtest of what the copies do with the Cems in a day of life (Steve 2026-12-22; mind.json day.cems,
// the day tools seed_bed and print_design): a bed seeded and designs printed while nobody played are there on the next
// load, awake, each in its place (a lot, a lamp spot, the bed), by the clock, and stay there.
// Usage: npm run build && node tools/playtest-copycems.mjs (saves screenshots/copy-prints.png)
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
const port = 4251;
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
  const start = async () => {
    await page.waitForFunction(() => window.__game?.scene.isActive('home') || !!window.__scene?.player, null, { timeout: 30000 });
    if (await ev(() => window.__game.scene.isActive('home'))) { await page.waitForTimeout(1200); await page.mouse.click(480, 294); }
    await page.waitForFunction(() => !!window.__scene?.player && !!window.__scene.bioworks && window.__scene.npcs.length > 0, null, { timeout: 30000 });
    for (let i = 0; i < 6 && await ev(() => !!window.__scene.dialogue?.open); i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(300); }
  };
  const URL = `http://localhost:${port}/Replicated/?local&hour=13&rain=0`;
  await page.goto(URL);
  await start();

  // everyone moves to Earth, a world without a bed of its own (edited in the save, with the game closed)
  await page.waitForTimeout(1500);
  await page.goto(`http://localhost:${port}/Replicated/assets/gen/manifest.json`);
  await ev(() => {
    const k = 'replicated.local.v1', db = JSON.parse(localStorage.getItem(k));
    for (const r of db.replicants) { r.star_id = 'sol'; r.planet_index = 3; r.pos_x = null; r.pos_y = null; r.traits.awake = true; delete r.traits.tutorial; delete r.traits.unnamed; }
    localStorage.setItem(k, JSON.stringify(db));
  });
  await page.goto(URL);
  await start();

  // 1. what a day writes (supabase/functions/mind seedBed and printDesign): a bed, three finished prints and one still printing
  const lots = await ev(async () => {
    const s = window.__scene, by = s.npcs[0].data.id, now = Date.now();
    const d = (id, design, name, w, h, printStart) => ({ id, name, purpose: 'x', w, h, x: 0, y: 0, by, material: 'lignin', roof: 'flat', door: 'south', primary: 'umber', secondary: 'moss',
      approved: true, progress: 0, built: false, helpers: [by], cost: { salt: 1 }, paid: true, at: now, design, printStart, printMs: 60000, unplaced: true });
    s.pending.cembed = { at: now, by, from: 'lhs-1140:2' };
    s.pending.buildings = [...s.buildings.list, d('t-house', 'house', 'House', 3, 2, now - 100000), d('t-lantern', 'lantern', 'Lantern', 1, 1, now - 100000),
      d('t-chip', 'nouschip', 'Nous Chip', 4, 2, now - 100000), { ...d('t-store', 'storehouse', 'Storehouse', 4, 2, now), printMs: 600000 }];
    await s.flushPlanet();
    return s.map.town.lots.length;
  });
  log('lots in the town', lots);
  const look = () => ev(() => { const s = window.__scene; return { awake: !!s.bioworks.awake, bed: s.bioworks.center, posts: s.map.town.posts, civic: s.townState.civic,
    list: s.buildings.list.filter((b) => b.id.startsWith('t-')).map((b) => ({ id: b.id, x: b.x, y: b.y, unplaced: !!b.unplaced, built: b.built, f: s.buildings.fraction(b) })) }; });
  await page.reload();
  await start();
  await page.waitForTimeout(1500);
  const a = await look(), of = (r, id) => r.list.find((b) => b.id === id);
  log(JSON.stringify(a.list));
  if (!a.awake) fail('the bed a day seeded is not awake');
  if (a.list.length !== 4 || a.list.some((b) => b.unplaced || !b.x)) fail('a print has no place in the world');
  for (const id of ['t-house', 't-store']) if (a.civic[id] === undefined) fail(`${id} took no lot`);
  if (a.civic['t-house'] === a.civic['t-store'] || Object.values(a.civic).length !== new Set(Object.values(a.civic)).size) fail('two things share a lot');
  if (!a.posts.some((p) => Math.hypot(p.x - of(a, 't-lantern').x, p.y - of(a, 't-lantern').y) < 2)) fail('the lantern is not at a lamp spot');
  if (Math.hypot(of(a, 't-chip').x - a.bed.x, of(a, 't-chip').y - a.bed.y) > 40) fail('the chip is not on the Cem bed');
  if (!of(a, 't-house').built || of(a, 't-store').built || of(a, 't-store').f > 0.5) fail('the prints do not follow the clock');
  await ev(() => { const s = window.__scene, h = s.buildings.list.find((b) => b.id === 't-house'); s.player.setPosition(h.x + 30, h.y + 24); });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: 'screenshots/copy-prints.png' });

  // 2. they stay where they stand
  await page.waitForTimeout(4000);
  await page.reload();
  await start();
  await page.waitForTimeout(1200);
  const c = await look();
  for (const b of a.list) { const n = of(c, b.id); if (!n || n.x !== b.x || n.y !== b.y) fail(`${b.id} moved on the next load`); }
} catch (e) {
  fail(String(e));
} finally {
  await b.close();
  try { process.kill(-server.pid); } catch { /* gone */ }
}
const real = errors.filter((e) => !/favicon|AudioContext/.test(e));
if (real.length) { console.log('errors:', real); process.exit(1); }
console.log('ok');
