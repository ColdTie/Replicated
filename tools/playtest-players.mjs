// Seeing each other (docs/plan-metanoia.md step 5): two players, two pages, one world. Each sees the other's Vessel where
// it stands, by name, swinging and dashing; one game runs the copies and they stand in the same places in both; what
// both gather, build and take is kept once; when the one that runs the copies leaves, the other goes on with them; one
// Vessel open twice rests in the older tab. (The device's storage and a BroadcastChannel stand in for the cloud.)
//   npm run build && node tools/playtest-players.mjs [--port 4244] [--shots]
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const port = Number(process.argv[process.argv.indexOf('--port') + 1]) || 4244;
const shots = process.argv.includes('--shots');
const server = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], { stdio: 'ignore', detached: true });
await new Promise((r) => setTimeout(r, 1500));
const errors = [];
const log = (k, v) => console.log(k, typeof v === 'string' ? v : JSON.stringify(v));
const fail = (m) => { errors.push(m); console.log('FAIL', m); };
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const url = `http://localhost:${port}/Replicated/?local&hour=13&rain=0`;
try {
  const ctx = await browser.newContext({ viewport: { width: 960, height: 540 } });
  // (opened from the first page: both run in one process, where the device's storage is one; in two processes a write
  // reaches the other late, which the cloud's row lock does not allow)
  const open = async (from) => { const p = from ? (await Promise.all([ctx.waitForEvent('page'), from.evaluate(() => { window.open('about:blank'); })]))[0] : await ctx.newPage(); p.on('pageerror', (e) => { errors.push(String(e.stack ?? e)); console.log('ERROR', String(e.stack ?? e).slice(0, 400)); }); await p.goto(url); return p; };
  const until = (p, f, why, a, timeout = 25000) => p.waitForFunction(f, a, { timeout }).then(() => true, () => { fail(why); return false; });
  const enter = async (p, name) => {
    await p.waitForFunction(() => window.__game?.scene.isActive('home') && window.__game.scene.getScene('home').cards.length >= 2, null, { timeout: 40000 });
    await p.evaluate(async (n) => {
      const h = window.__game.scene.getScene('home');
      const text = (o) => [o.text, ...(o.list ?? []).map(text)].filter(Boolean).join(' ');
      const c = h.cards.find((x) => new RegExp(`\\b${n}\\b`, 'i').test(text(x))) ?? h.cards[n === 'Steve' ? 0 : 1];
      c.emit('pointerdown'); c.emit('pointerup');
    }, name);
    await p.waitForFunction((n) => !!window.__scene?.player && window.__session.replicant?.name === n && window.__scene.saver, name, { timeout: 40000 });
  };
  const a = await open();
  await a.waitForFunction(() => !!window.__scene?.player, null, { timeout: 40000 });
  const ids = await a.evaluate(async () => {
    const st = window.__session.store, me = window.__session.replicant;
    me.traits = { ...me.traits, awake: true, unnamed: false, feature: 10, trail: 10, tutorial: { step: 'open', grown: 5, printed: [], told: ['opening', 'printer', 'awake', 'open'] } }; me.name = 'Steve';
    await st.saveReplicant(me); await st.renameSelf(me, 'Steve');
    const { id: _, ...row } = me;
    const born = { ...row, profile_id: null, parent_id: me.id, status: 'npc', generation: 1, pos_x: null, pos_y: null };
    for (const [name, feature] of [['Glint', 12], ['Ash', 28]]) await st.createReplicant({ ...born, name, traits: { feature, body: me.traits.body, awake: true, needs: { company: 0.9, purpose: 0.9 } } });
    const mara = await st.createReplicant({ ...born, name: 'Mara', traits: { held: true, feature: 28, trail: 28, body: me.traits.body } });
    await st.wakeHeld(mara.id);
    const m = (await st.listReplicants()).find((r) => r.id === mara.id);
    m.name = 'Mara';
    m.traits = { ...m.traits, held: false, awake: true, unnamed: false, woke: { at: Date.now() - 1e6, star: me.star_id, planet: me.planet_index }, heard: Date.now(), tutorial: me.traits.tutorial };
    await st.saveReplicant(m); await st.renameSelf(m, 'Mara');
    return { me: me.id, mara: mara.id };
  });
  await a.goto(url);
  await enter(a, 'Steve');
  const b = await open(a);
  await enter(b, 'Mara');

  // ---- they see each other
  const peer = (p, n) => p.evaluate((name) => { const o = window.__scene.others; const q = [...o.peers.values()].find((x) => x.who.name === name); return q ? { x: q.x, y: q.y, body: !!q.body, vis: q.body?.sprite.visible, anim: q.body?.sprite.anims.currentAnim?.key, guest: o.guest } : null; }, n);
  await until(a, () => [...window.__scene.others.peers.values()].some((p) => p.who.name === 'Mara' && p.body), 'Steve does not see Mara');
  await until(b, () => [...window.__scene.others.peers.values()].some((p) => p.who.name === 'Steve' && p.body), 'Mara does not see Steve');
  log('seen', { bySteve: await peer(a, 'Mara'), byMara: await peer(b, 'Steve') });
  await until(b, () => window.__scene.others.guest, 'the newcomer does not leave the copies to the one already here');
  if (await a.evaluate(() => window.__scene.others.guest)) fail('nobody runs the copies');
  // side by side in the square; one walks and the other sees it
  await a.evaluate(() => { const s = window.__scene, c = s.baseCenter; s.player.setPosition(c.x + 30, c.y + 44); });
  await b.evaluate(() => { const s = window.__scene, c = s.baseCenter; s.player.setPosition(c.x + 54, c.y + 44); });
  await b.waitForTimeout(600);
  await b.bringToFront();
  await b.keyboard.down('KeyD');
  const walked = await until(a, () => [...window.__scene.others.peers.values()][0]?.body?.sprite.anims.currentAnim?.key.endsWith(':walk'), 'a walking player does not walk for the other');
  await b.waitForTimeout(500);
  await b.keyboard.up('KeyD');
  await a.waitForTimeout(2600);
  const real = await b.evaluate(() => ({ x: window.__scene.player.x, y: window.__scene.player.y })), seen = await peer(a, 'Mara');
  log('walked', { walked, real, seen });
  if (Math.hypot(real.x - seen.x, real.y - seen.y) > 4) fail('she stands somewhere else for the other');
  // (come back next to each other for the swing)
  await b.evaluate(() => { const s = window.__scene, c = s.baseCenter; s.player.setPosition(c.x + 54, c.y + 44); });
  await a.waitForTimeout(500);
  await a.evaluate(() => { window.__acts = []; const o = window.__scene.others, m = [...o.peers.values()][0].body; for (const k of ['swing', 'dash']) { const f = m[k].bind(m); m[k] = (...x) => { window.__acts.push(k); f(...x); }; } });
  await b.keyboard.press('Space');
  await until(a, () => window.__acts.includes('swing'), 'a swing is not seen');
  if (shots) { await a.bringToFront(); await a.waitForTimeout(300); await a.screenshot({ path: 'screenshots/players.png' }); await b.bringToFront(); }
  await b.keyboard.press('ShiftLeft');
  await until(a, () => window.__acts.includes('dash'), 'a dash is not seen');

  // ---- the copies are in the same places in both games
  const copies = (p) => p.evaluate(() => Object.fromEntries(window.__scene.npcs.map((n) => [n.data.name, { x: Math.round(n.x), y: Math.round(n.y), s: n.state, p: n.puppet }])));
  await a.waitForTimeout(2500);
  let off = 0;
  for (let i = 0; i < 8; i++) {
    const [x, y] = await Promise.all([copies(a), copies(b)]);
    if (i === 0) log('copies', { a: x, b: y });
    for (const k of Object.keys(x)) { if (!y[k]) { fail(`${k} is missing for Mara`); continue; } if ((x[k].s === 'below') !== (y[k].s === 'below')) continue; off = Math.max(off, x[k].s === 'below' ? 0 : Math.hypot(x[k].x - y[k].x, x[k].y - y[k].y)); if (!y[k].p || x[k].p) fail('both games run a copy'); }
    await a.waitForTimeout(400);
  }
  log('furthest apart (px)', Math.round(off));
  if (off > 60) fail('the copies stand apart in the two games');

  // ---- both gather: nothing is lost
  const before = await a.evaluate(async () => { await window.__scene.saver.flushPlanet(); return { salt: window.__scene.supplies.salt ?? 0, quartz: window.__scene.supplies.quartz ?? 0, embers: window.__scene.embers }; });
  await Promise.all([
    a.evaluate(async () => { const s = window.__scene; s.warren.add('salt', 3); s.addEmbers(5); await s.saver.flushPlanet(); }),
    b.evaluate(async () => { const s = window.__scene; s.warren.add('salt', 4); s.warren.add('quartz', 2); s.addEmbers(7); await s.saver.flushPlanet(); }),
  ]);
  const want = { salt: before.salt + 7, quartz: before.quartz + 2, embers: before.embers + 12 };
  for (const [p, who] of [[a, 'Steve'], [b, 'Mara']]) await until(p, (w) => { const s = window.__scene; return s.supplies.salt === w.salt && s.supplies.quartz === w.quartz && s.embers >= w.embers; }, `what both gathered is not in ${who}'s store`, want, 15000);
  log('store', { before, want, a: await a.evaluate(() => ({ ...window.__scene.supplies, e: window.__scene.embers })) });

  // ---- a node one strikes stands struck for the other
  const node = await b.evaluate(() => { const s = window.__scene, n = s.nodes.find((x) => x.alive && x.kind === 'salt') ?? s.nodes.find((x) => x.alive); while (n.alive) n.hit(new n.zone.body.velocity.constructor(1, 0)); return n.key; }).catch(async (e) => { fail(`node: ${e}`); return ''; });
  await until(a, (k) => !window.__scene.nodes.find((n) => n.key === k)?.alive, 'a node broken by one stands for the other', node);

  // ---- a building one chooses rises for the other, finished by either, once
  const bid = await b.evaluate(() => { const s = window.__scene, by = s.npcs[0]; s.buildings.propose(by, { type: 'building', name: 'Quiet Room', purpose: 'to sit', w: 2, h: 2, material: 'stone', roof: 'flat' }); return s.buildings.list.at(-1).id; });
  if (await until(a, (id) => window.__scene.buildings.list.some((x) => x.id === id) && window.__scene.buildings.printers.has(id), 'a building one began is not there for the other', bid)) {
    const [pa, pb] = await Promise.all([a, b].map((p) => p.evaluate((id) => { const x = window.__scene.buildings.list.find((y) => y.id === id); return [x.x, x.y]; }, bid)));
    if (pa.join() !== pb.join()) fail('the building stands in two places');
    await a.evaluate((id) => { const s = window.__scene, x = s.buildings.list.find((y) => y.id === id); x.paid = true; x.progress = 9999; s.buildings.settle(); }, bid);
    await until(b, (id) => window.__scene.buildings.list.find((x) => x.id === id)?.built, 'a building one finished is not finished for the other', bid);
    log('building', bid);
  }

  // ---- one chip on the bed: only one of them has it
  await a.evaluate(() => { const s = window.__scene, c = s.baseCenter; const x = { id: 'tchip', design: 'nouschip', name: 'Nous Chip', by: 'x', purpose: '', w: 1, h: 1, material: 'stone', roof: 'flat', x: c.x - 60, y: c.y + 70, at: Date.now(), approved: true, paid: true, built: true, cost: {}, progress: 1, helpers: [] }; s.buildings.list.push(x); s.buildings.save(); });
  await until(b, () => window.__scene.buildings.list.some((x) => x.id === 'tchip'), 'the chip is not there for the other');
  const chips = (p) => p.evaluate(() => window.__session.replicant.traits.chips ?? 0);
  const c0 = [await chips(a), await chips(b)];
  await Promise.all([a, b].map((p) => p.evaluate(() => { const s = window.__scene, x = s.buildings.list.find((y) => y.id === 'tchip'); if (x) s.player.setPosition(x.x, x.y); })));
  await a.waitForTimeout(3000);
  const c1 = [await chips(a), await chips(b)];
  log('chip', { c0, c1 });
  if (c1[0] + c1[1] !== c0[0] + c0[1] + 1) fail('one chip, but not one chip taken');

  // ---- talk: the copy stands still for both while one speaks with it
  const talked = await b.evaluate(() => { const s = window.__scene, n = s.npcs.find((x) => !x.blank && !x.below && !x.data.traits.thales) ?? s.npcs.find((x) => !x.below); s.player.setPosition(n.x + 14, n.y); s.talker.openTalk(n); return n.data.id; });
  await until(a, (id) => window.__scene.npcs.find((n) => n.data.id === id)?.state === 'talk', 'a copy the other talks to does not stop where it is run', talked);
  await b.evaluate(() => window.__scene.talker.closeTalk());
  await until(a, (id) => window.__scene.npcs.find((n) => n.data.id === id)?.state !== 'talk', 'the copy never leaves the talk', talked);

  // ---- both down in the warren
  await a.evaluate(() => { const w = window.__scene.warren; w.data.entrance.dug = true; w.save(); });
  await until(b, () => window.__scene.warren.opened, 'the way down is open for one only');
  for (const p of [a, b]) await p.evaluate(() => window.__scene.descend());
  for (const p of [a, b]) await until(p, () => window.__warren?.peers?.size === 1, 'they do not see each other in the warren');
  if (shots) await a.screenshot({ path: 'screenshots/players-warren.png' });
  // the one who runs the copies stays below, the other comes up: it takes the copies over
  await b.evaluate(() => window.__warren.ascend());
  await until(b, () => !window.__scene.sys.isPaused() && !window.__scene.others.guest, 'the one up here does not take the copies over');
  await until(a, () => window.__scene.others.guest, 'both run the copies');
  await a.evaluate(() => window.__warren.ascend());
  await until(a, () => !window.__scene.sys.isPaused() && !window.__scene.others.guest, 'the first one here does not run the copies again');

  // ---- the one who runs them leaves
  await a.close();
  await until(b, () => !window.__scene.others.guest && window.__scene.others.peers.size === 0 && window.__scene.npcs.every((n) => !n.puppet), 'nobody takes the copies over when the other leaves');
  const p0 = await copies(b);
  await b.waitForTimeout(9000);
  const p1 = await copies(b);
  if (!Object.keys(p0).some((k) => p0[k].x !== p1[k].x || p0[k].s !== p1[k].s)) fail('the copies stand still after the takeover');

  // ---- one Vessel, two tabs: the older rests
  const c = await open(b);
  await enter(c, 'Mara');
  await until(b, () => /PLAYING ELSEWHERE/.test(document.body.innerText) && window.__scene.saver.closed, 'one Vessel plays in two tabs');
  await c.waitForTimeout(1500);
  if (!(await c.evaluate(() => !window.__scene.others.guest && window.__scene.others.peers.size === 0 && !window.__scene.saver.closed))) fail('the newer tab does not play on alone');
  if (shots) await b.screenshot({ path: 'screenshots/players-elsewhere.png' });
} catch (e) { errors.push(String(e.stack ?? e)); } finally {
  await browser.close();
  try { process.kill(-server.pid); } catch { /* gone */ }
}
if (errors.length) { console.error('FAILED', errors); process.exit(1); }
console.log('ok');
