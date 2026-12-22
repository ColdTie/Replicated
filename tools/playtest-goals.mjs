// Scripted headless playtest of the one current goal (Steve 2026-12-22; src/core/goals.ts, src/scenes/planet/Goal.ts):
// a Vessel on a world without the Cems asks for them, the map rings its world, the hold takes the salt along, seeding the
// bed meets it; then the next design nobody made (open though its chip was taken); then Ember for a poor world, which
// raises lamps there; SOMETHING ELSE passes on a goal.
// Usage: npm run build && node tools/playtest-goals.mjs (saves screenshots/goal.png, goal-lamps.png)
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
const port = 4253;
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
    await page.waitForFunction(() => !!window.__scene?.player, null, { timeout: 30000 });
    for (let i = 0; i < 6 && await ev(() => !!window.__scene.dialogue?.open); i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(300); }
  };
  const URL = `http://localhost:${port}/Replicated/?local&hour=13&rain=0`;
  await page.goto(URL);
  await start();

  await page.waitForTimeout(1500);
  const HOME = 'lhs-1140:2', FAR = 'gliese-915:2';
  /** the save edited with the game closed, then the game opened again */
  const edit = async (f, arg) => {
    await page.goto(`http://localhost:${port}/Replicated/assets/gen/manifest.json`);
    await ev(([src, a]) => { const k = 'replicated.local.v1', db = JSON.parse(localStorage.getItem(k)); new Function('db', 'a', src)(db, a); localStorage.setItem(k, JSON.stringify(db)); }, [f, arg]);
    await page.goto(URL);
    await start();
  };
  const goal = () => ev(() => { const g = window.__scene.goals; return { key: g.goal?.key, words: g.words(), guide: g.guide, done: window.__session?.replicant?.traits.goal?.done }; });
  const until = (f, arg, what, ms = 15000) => page.waitForFunction(f, arg, { timeout: ms }).then(() => true).catch(() => { fail(what); return false; });
  const design = (id) => ({ id: `t-${id}`, design: id, name: id, purpose: 'x', w: 2, h: 2, x: 0, y: 0, by: 't', material: 'lignin', roof: 'flat', door: 'south', primary: 'umber', secondary: 'moss', approved: true, progress: 0, built: true, helpers: [], cost: {}, paid: true, at: 1, printStart: 1, printMs: 1, unplaced: true });

  // the beginning is long done: Thales' printer stands, the tree is printed up to the Supercomputer, its chip became Vigil,
  // who lives alone on Sunsilt
  await edit(`
    const me = db.replicants.find((r) => r.status !== 'npc'), home = db.planets['${HOME}'] ?? Object.values(db.planets)[0];
    me.traits.awake = true; delete me.traits.tutorial; delete me.traits.unnamed; me.name = 'Steve';
    for (const b of home.data.buildings) { b.built = true; b.paid = true; b.progress = 99; }
    home.data.buildings.push(...a.designs);
    home.data.supplies = { salt: 60, iron: 60, copper: 60, quartz: 60 }; home.embers = 500;
    db.replicants.push({ ...structuredClone(me), id: '11111111-1111-4111-8111-111111111111', name: 'Vigil', status: 'npc', profile_id: null, star_id: 'gliese-915', planet_index: 2, pos_x: null, pos_y: null, traits: { v: 1, awake: true, feature: 13 } });
  `, { designs: ['lantern', 'house', 'storehouse', 'nursery', 'workshop', 'observatory', 'spire', 'biolab', 'supercomputer', 'fusion'].map(design) });
  await until(() => !!window.__scene.goals.goal, null, 'no goal came');
  let g = await goal();
  log(JSON.stringify(g));
  if (g.key !== 'cems:gliese-915:2' || !/VIGIL NEEDS THE CEMS ON SUNSILT/.test(g.words?.what ?? '')) fail('the first goal is not the Cems for Vigil');
  if (g.guide?.star !== 'gliese-915' || g.guide.planet !== 2) fail('the map would not ring Sunsilt');
  await page.waitForTimeout(900);
  await page.screenshot({ path: 'screenshots/goal.png' });
  const why = await ev(() => window.__scene.buildings.whyNot('sunlattice'));
  if (!/LIGHTSILK: LANTERNFEN/.test(why ?? '')) fail(`the Sunlattice does not wait for lightsilk only: ${why}`);

  /** flies for real, landing at once */
  const fly = async (star, planet) => {
    await ev(([a, b]) => window.__scene.departure.launch(a, b), [star, planet]);
    await page.waitForFunction(() => window.__game.scene.isActive('travel'), null, { timeout: 15000 });
    for (let i = 0; i < 40 && !await ev(([a, b]) => window.__game.scene.isActive('planet') && window.__scene.planet.star === a && window.__scene.planet.planetIndex === b && !!window.__scene.player, [star, planet]); i++) { await page.keyboard.press('Space'); await page.waitForTimeout(500); }
  };
  // 1. there: the salt came along, the bed is seeded, Vigil thanks you
  await fly('gliese-915', 2);
  await until(() => window.__scene.goals.step?.do === 'seed' && !!window.__scene.bioworks?.ghostSpot, null, 'landed, the goal does not ask to lay the bed (did the salt come along?)', 25000);
  log(JSON.stringify(await goal()), await ev(() => window.__scene.supplies.salt));
  await ev(() => { const s = window.__scene, p = s.bioworks.ghostSpot; s.player.locked = false; s.player.setPosition(p.x, p.y); });
  await until(() => !!window.__scene.bioworks.awake, null, 'the bed was not seeded');
  await until(() => (window.__session?.replicant ?? window.__scene.goals.me)?.traits.goal?.done === 1, null, 'the goal was not met');

  // 2. next, a design's turn: the Sunlattice, first its lightsilk from Lanternfen
  await until(() => window.__scene.goals.goal?.kind === 'design', null, 'no design goal followed', 20000);
  g = await goal();
  log(JSON.stringify(g));
  if (g.key !== 'design:sunlattice' || g.guide?.star !== 'gliese-867') fail('the design goal does not lead to Lanternfen');

  // 3. SOMETHING ELSE passes on it, for the House Vigil wants
  await ev(() => window.__scene.minds.toggleJournal());
  await page.waitForSelector('[data-goal]', { timeout: 5000 }).catch(() => fail('the journal does not show the goal'));
  await page.click('[data-goal]', { timeout: 5000 });
  await until(() => window.__scene.goals.goal?.kind === 'house', null, 'passing on it did not bring the next one');
  g = await goal();
  log(JSON.stringify(g));
  if (!/^GATHER SALT/.test(g.words?.next ?? '')) fail('the House does not ask for the salt lying here');
  await ev(() => window.__scene.minds.toggleJournal());

  // 4. Sunsilt has its House but no Ember: 40 come along from home, and lamps are raised
  await page.waitForTimeout(1500);
  await edit(`
    const me = db.replicants.find((r) => r.status !== 'npc'), far = db.planets['${FAR}'];
    me.star_id = 'lhs-1140'; me.planet_index = 2; me.pos_x = null; me.traits.goal = { key: '', done: 2, skip: [] }; me.traits.cells = null;
    far.embers = 5; far.data.buildings = [...(far.data.buildings ?? []), a];
  `, design('house'));
  await until(() => window.__scene.goals.goal?.kind === 'ember', null, 'no Ember goal');
  log(JSON.stringify(await goal()));
  await fly('gliese-915', 2);
  await until(() => window.__scene.embers >= 40, null, 'the Ember did not come along', 25000);
  await until(() => window.__scene.village.structures.filter((x) => x.type === 'lamp').length >= 3, null, 'no lamps were raised', 20000);
  await ev(() => { const s = window.__scene, l = s.village.structures.find((x) => x.type === 'lamp'); s.player.setPosition(l.x, l.y + 24); });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: 'screenshots/goal-lamps.png' });
  const home = await ev((k) => JSON.parse(localStorage.getItem('replicated.local.v1')).planets[k].embers, HOME);
  if (home !== 460) fail(`home holds ${home} Ember, not 460`);
} catch (e) {
  fail(String(e));
} finally {
  await b.close();
  try { process.kill(-server.pid); } catch { /* gone */ }
}
const real = errors.filter((e) => !/favicon|AudioContext/.test(e));
if (real.length) { console.log('errors:', real); process.exit(1); }
console.log('ok');
