// Scripted headless playtest of the worlds' own materials (Steve 2026-12-22; items.json own, designs.json from):
// hand-made worlds have outcrops of what only they make, placed after every older node; breaking one fills the store;
// a later design waits for it and the menu names the world that makes it.
// Usage: npm run build && node tools/playtest-own.mjs (saves screenshots/outcrop-*.png)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { chromium } from 'playwright';
const port = 4252;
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
  const go = async (star, pi) => {
    await page.goto(`http://localhost:${port}/Replicated/?shot=1&at=${star}&pi=${pi}&hour=12&rain=0`);
    await page.waitForFunction(() => !!window.__scene?.player && window.__scene.nodes.length > 0, null, { timeout: 30000 });
  };
  const kinds = () => ev(() => window.__scene.nodes.filter((n) => /^\d+$/.test(n.key)).map((n) => n.kind));
  await go('sol', 3);
  if ((await kinds()).includes('own')) fail('Earth has outcrops');

  // one world of each look: its outcrops come last, and breaking one brings its material to the store
  const want = ITEMS.own.clusters * ITEMS.own.perCluster;
  for (const [star, pi, material, look] of [['lalande-21185', 1, 'windglass', 'glass'], ['gj-1061', 2, 'bellstone', 'stone'], ['gliese-915', 1, 'lichenglass', 'bloom']]) {
    await go(star, pi);
    const ks = await kinds(), n = ks.filter((k) => k === 'own').length;
    log(material, n, 'of', want);
    if (n < want - 2 || n > want) fail(`${n} outcrops of ${material} (want about ${want})`);
    if (ks.indexOf('own') !== ks.length - n) fail('an outcrop comes before an older node');
    const at = await ev((m) => {
      const s = window.__scene, c = s.map.base.center;
      const n = s.nodes.filter((x) => x.kind === 'own').sort((a, b) => Math.hypot(a.x - c.x, a.y - c.y) - Math.hypot(b.x - c.x, b.y - c.y))[0];
      s.player.setPosition(n.x - 26, n.y + 4); s.cameras.main.centerOn(n.x, n.y);
      return { x: n.x, y: n.y, far: Math.round(Math.hypot(n.x - c.x, n.y - c.y) / 16), before: Math.floor(s.supplies[m] ?? 0) };
    }, material);
    if (at.far > 45) fail(`the nearest outcrop of ${material} is ${at.far} tiles away`);
    await page.waitForTimeout(700);
    await page.screenshot({ path: `screenshots/outcrop-${look}.png` });
    await ev(({ x, y }) => { const s = window.__scene, n = s.nodes.find((q) => q.x === x && q.y === y); while (n.alive) n.hit({ x: 1, y: 0 }); }, at);
    await page.waitForFunction(([m, b4]) => Math.floor(window.__scene.supplies[m] ?? 0) > b4, [material, at.before], { timeout: 15000 }).catch(() => fail(`the broken outcrop gave no ${material}`));
    log(material, 'in the store', await ev((m) => window.__scene.supplies[m], material), 'nearest', at.far, 'tiles');
  }

  // the menu says which world makes what a later design is short of
  await page.goto(`http://localhost:${port}/Replicated/?shot=1&view=bioworks`);
  await page.waitForFunction(() => !!window.__scene?.bioworks?.awake, null, { timeout: 30000 });
  const why = await ev(() => {
    const s = window.__scene, by = s.buildings;
    for (const id of ['observatory', 'nouschip']) if (!by.stands(id)) by.list.push({ id: `x-${id}`, design: id, name: id, built: true, approved: true, x: 0, y: 0, w: 2, h: 2, cost: {}, paid: true });
    for (const m of ['salt', 'iron', 'copper', 'quartz']) s.supplies[m] = 99;
    s.embers = 99; delete s.supplies.lichenglass;
    const short = by.whyNot('transitlens');
    s.supplies.lichenglass = 9;
    return { short, open: by.whyNot('transitlens') };
  });
  log(JSON.stringify(why));
  if (!/LICHENGLASS: HUSHFEN/.test(why.short ?? '')) fail('the menu does not say where lichenglass comes from');
  if (why.open) fail(`with the lichenglass brought the Transit Lens still waits: ${why.open}`);
} catch (e) {
  fail(String(e));
} finally {
  await b.close();
  try { process.kill(-server.pid); } catch { /* gone */ }
}
if (errors.length) { console.log('ERRORS', errors); process.exit(1); }
console.log('OK');
