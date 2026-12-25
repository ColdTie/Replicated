// Scripted headless playtest of the memory and the awakening (story/STORY.md The memory; src/core/memory.ts,
// src/scenes/planet/Awakening.ts), on this device's storage. A Vessel held asleep on Earth is picked: the beginning plays
// on the homeworld in a save of its own, washed in gold and softened, and the galaxy's save does not change by a letter; a
// reload goes on where it was; when the stars open in it the Vessel wakes for real on Earth, fully grown, the copies there
// round it, and names itself. In a second browser SKIP MEMORY does it in two taps; back as the first player, the waking is
// told on the landing, once. A copy that steps out awake is celebrated smaller.
// Usage: npm run build && node tools/playtest-memory.mjs
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
const port = 4291, URL = `http://localhost:${port}/Replicated/?local&hour=13&rain=0`;
const server = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], { stdio: 'ignore', detached: true });
for (;;) { try { if ((await fetch(URL)).ok) break; } catch { /* not up yet */ } await new Promise((r) => setTimeout(r, 200)); }
const errors = [];
const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'] });
const log = (...a) => console.log(...a);
const fail = (m) => { errors.push(m); log('FAIL', m); };

/** Steve on Earth, two copies there (one far off), and a Vessel held asleep. */
async function open(tag) {
  const page = await (await b.newContext({ viewport: { width: 960, height: 540 } })).newPage();
  page.on('pageerror', (e) => errors.push(`${tag}: ${e}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${tag}: ${m.text()}`); });
  const t = {
    page, tag, ev: (f, a) => page.evaluate(f, a),
    until: (f, a, what, ms = 25000) => page.waitForFunction(f, a, { timeout: ms }).then(() => true, () => { fail(`${tag}: ${what}`); return false; }),
    db: () => page.evaluate(() => localStorage.getItem('replicated.local.v1')),
    pick: async (i) => {
      await t.until(() => window.__game?.scene.isActive('home') && window.__game.scene.getScene('home').cards.length > 1, null, 'no cards');
      await page.waitForTimeout(500);
      const at = await t.ev((i) => { const c = window.__game.scene.getScene('home').cards[i]; return { x: c.x * 2, y: c.y * 2 }; }, i);
      await page.mouse.click(at.x, at.y);
    },
  };
  await page.goto(URL);
  await t.until(() => !!window.__scene?.player, null, 'the game did not start');
  t.ids = await t.ev(async () => {
    const st = window.__session.store, me = window.__session.replicant;
    Object.assign(me, { name: 'Steve', star_id: 'sol', planet_index: 3, pos_x: null, pos_y: null });
    me.traits = { ...me.traits, awake: true, unnamed: false }; delete me.traits.tutorial;
    // (the running world must not write the row back)
    window.__scene.saver.saveReplicant = async () => {}; window.__scene.saver.flushPlanet = async () => {};
    await st.saveReplicant(me);
    const { id: _, ...row } = me;
    const copy = (name, traits) => st.createReplicant({ ...row, profile_id: null, parent_id: me.id, status: 'npc', name, generation: 1, traits: { body: me.traits.body, ...traits } });
    const held = await copy('Steve II', { held: true, feature: 12 });
    await copy('Tamsin', { feature: 13, needs: { company: 1, purpose: 1 } }); await copy('Vigil', { feature: 18, needs: { company: 1, purpose: 1 } });
    return { me: me.id, held: held.id };
  });
  await page.goto(URL);
  return t;
}
const look = (t) => t.ev(() => {
  const s = window.__scene, r = window.__session.replicant, snd = window.__sound;
  return { memory: !!window.__session.memory, star: s.planet.star, id: r.id, name: r.name, tut: r.traits.tutorial ?? null, npcs: s.npcs.map((n) => n.data.name), hz: snd.veil ? Math.round(snd.veil.frequency.value) : null };
});
/** Thales' words: Enter through them. */
const listen = async (t, what) => {
  await t.until(() => !!window.__scene.talker.talk?.script, null, `Thales did not speak (${what})`);
  await t.page.waitForTimeout(900);
  for (let i = 0; i < 16 && (await t.ev(() => !!window.__scene.talker.talk)); i++) { await t.page.keyboard.press('Enter'); await t.page.waitForTimeout(400); }
};
const inMemory = async (t) => {
  await t.until(() => !!window.__session.memory && !!window.__scene?.player && window.__scene.planet.star === 'lhs-1140', null, 'the memory did not begin on the homeworld', 40000);
  return look(t);
};
/** The real waking: on Earth, out of the gold, the copies come, the name, everyone glad. */
const wakes = async (t, name) => {
  await t.until(() => !window.__session.memory && window.__scene?.planet.star === 'sol' && !!window.__scene.player, null, 'it did not wake on Earth', 40000);
  await t.until(() => window.__scene.player.grown === 5, null, 'it did not bloom', 20000);
  if (t.tag === 'whole') { await t.page.waitForTimeout(700); await t.page.screenshot({ path: 'screenshots/awakening.png' }); }
  await t.until(() => /WHO ARE YOU/.test(document.querySelector('.ov form')?.textContent ?? ''), null, 'it was not asked its name', 30000);
  await t.until(() => { const s = window.__scene; return s.npcs.every((n) => n.state === 'visit' || Math.hypot(n.x - s.player.x, n.y - s.player.y) < 40); }, null, 'the copies did not come', 12000);
  const round = await t.ev(() => { const s = window.__scene; return s.npcs.map((n) => ({ name: n.data.name, d: Math.round(Math.hypot(n.x - s.player.x, n.y - s.player.y)), state: n.state })); });
  log(t.tag, 'round it', JSON.stringify(round));
  if (round.length !== 2 || round.some((n) => n.d > 60)) fail(`${t.tag}: the copies did not come to it`);
  await t.page.type('.ov input', name); await t.page.click('.ov button');
  await t.until(() => !window.__scene.player.locked, null, 'it stays locked after its name', 10000);
  await t.page.waitForTimeout(1100);
  if (t.tag === 'whole') await t.page.screenshot({ path: 'screenshots/awakening-named.png' });
  const now = await t.ev(async () => { await window.__scene.saver.saveReplicant(); const s = window.__scene, r = window.__session.replicant; return { id: r.id, name: r.name, awake: r.traits.awake, tut: r.traits.tutorial, culture: !!r.traits.culture, woke: r.traits.woke, orbit: s.player.orbit.length, free: s.tutorial.allows('sirius', 1), left: Object.keys(localStorage).filter((k) => k.includes('memory')) }; });
  log(t.tag, 'woken', JSON.stringify(now));
  if (now.id !== t.ids.held || now.name !== name || !now.awake) fail(`${t.tag}: not the held Vessel, named and awake`);
  if (now.tut?.step !== 'open' || now.tut.grown !== 5 || now.orbit !== 2 || !now.free || !now.culture) fail(`${t.tag}: not fully grown with the stars open and the Cems aboard`);
  if (now.woke?.star !== 'sol' || now.left.length) fail(`${t.tag}: the waking is not remembered, or the memory is still kept`);
};
/** The galaxy's save without the Vessel being woken (its profile and row change when it is picked). */
const galaxy = async (t) => await t.db();

async function whole() {
  const t = await open('whole');
  await t.pick(1);
  await inMemory(t);
  const before = await galaxy(t);
  await listen(t, 'opening');
  await t.until(() => !window.__scene.player.locked, null, 'locked after the opening', 10000);
  if (await t.ev(() => !!document.querySelector('.ov input'))) fail('the memory asks for a name');
  await t.until(() => window.__session.replicant.traits.tutorial?.grown === 1, null, 'it did not grow in the memory', 10000);
  const m = await look(t);
  log('memory', JSON.stringify(m));
  if (m.name !== 'Steve II' || m.id === t.ids.held || m.tut?.step !== 'printer' || m.npcs.join() !== 'Thales') fail('the memory is not the beginning of its own');
  if (m.hz === null || m.hz > 6000) fail(`the memory does not sound softened (${m.hz} Hz)`);
  await t.ev(async () => { const s = window.__scene; s.supplies.salt = 7; s.markSupplies(); s.addEmbers(9); s.player.setPosition(s.baseCenter.x + 30, s.baseCenter.y + 40); await s.saver.flushPlanet(); await s.saver.saveReplicant(); });
  await t.page.waitForTimeout(900);
  await t.page.screenshot({ path: 'screenshots/memory.png' });
  // the first tap on SKIP only asks
  await t.page.mouse.click((480 - 66) * 2, 22);
  await t.page.waitForTimeout(500);
  if (!(await t.ev(() => !!window.__session.memory && !window.__session.memory.done))) fail('one tap on SKIP ended the memory');
  // a reload: the cards again, and the memory goes on
  await t.page.goto(URL);
  await t.pick(1);
  const again = await inMemory(t);
  const kept = await t.ev(() => ({ salt: window.__scene.supplies.salt, embers: window.__scene.embers }));
  log('reload', JSON.stringify({ step: again.tut?.step, ...kept }));
  if (again.tut?.step !== 'printer' || kept.salt !== 7 || kept.embers !== 9) fail('the memory did not go on after a reload');
  await t.until(() => !window.__scene.player.locked, null, 'locked after the reload', 10000);
  // the last step of the beginning (playtest-tutorial plays them all): the stars open, Thales' last word, and it wakes
  await t.ev(() => { const s = window.__scene; s.tutorial.state.step = 'designs'; s.tutorial.open(); });
  await listen(t, 'open');
  await t.until(() => !!window.__session.memory?.done, null, 'the memory did not end when the stars opened');
  if ((await galaxy(t)) !== before) fail('the memory changed the galaxy');
  await wakes(t, 'Wren');
  // a second load: awake, no memory
  await t.page.goto(URL);
  await t.pick(1);
  await t.until(() => window.__scene?.planet.star === 'sol' && !!window.__scene.player && !window.__scene.player.locked, null, 'it did not come back to Earth', 30000);
  if ((await look(t)).memory) fail('it remembers a second time');
}

/** A reload on the way to Gliese 12 b in the memory. */
async function flight() {
  const t = await open('flight');
  await t.pick(1);
  await inMemory(t);
  await listen(t, 'opening');
  await t.until(() => !window.__scene.player.locked, null, 'locked after the opening', 10000);
  await t.ev(async () => { const S = window.__session, r = S.replicant; window.__scene.saver.saveReplicant = async () => {}; await S.store.startJourney(r, 'gliese-12', 1, new Date(Date.now() + 1000)); await S.store.saveReplicant(r); });
  await t.page.goto(URL);
  await t.pick(1);
  await t.until(() => !!window.__session.memory && window.__scene?.planet.star === 'gliese-12' && !!window.__scene.player && !window.__scene.launching, null, 'the flight in the memory was lost by a reload', 40000);
  await t.until(() => !window.__scene.player.locked, null, 'locked after the landing', 20000);
  if (!(await look(t)).memory) fail('the flight left the memory');
}

async function skipped() {
  const t = await open('skip');
  await t.pick(1);
  await inMemory(t);
  const before = await galaxy(t);
  // while Thales still speaks: his word must not go on in the real waking
  await t.until(() => !!window.__scene.talker.talk?.script, null, 'Thales did not speak');
  const tap = () => t.page.mouse.click((480 - 66) * 2, 22);
  // from underground too
  await t.ev(() => window.__scene.descend());
  await t.until(() => window.__scene.scene.isActive('warren'), null, 'not underground', 10000);
  await t.page.waitForTimeout(500);
  await tap(); await t.page.waitForTimeout(400); await tap();
  await t.until(() => !!window.__session.memory?.done, null, 'SKIP did not end the memory');
  if ((await galaxy(t)) !== before) fail('a skipped memory changed the galaxy');
  await wakes(t, 'Ash');
  // Steve comes back: he is told, once
  for (const want of [1, 0]) {
    await t.page.goto(URL);
    await t.pick(0);
    await t.until(() => window.__session.replicant?.name === 'Steve' && !!window.__scene?.player, null, 'Steve did not load', 30000);
    await t.ev(() => { window.__said = []; window.__game.events.on('notice', (x) => window.__said.push(x)); window.__scene.time.delayedCall(8500, () => { window.__later = true; }); });
    // by a timer of the game's own (memory.json news.afterMs 6000): its timers run on frames, slower on a slow machine
    await t.until(() => window.__later, null, 'the landing does not go on', 90000);
    const said = (await t.ev(() => window.__said)).filter((x) => /HAS WOKEN/.test(x));
    log('told', JSON.stringify(said));
    if (said.length !== want || (want && said[0] !== 'ASH HAS WOKEN ON EARTH')) fail(`Steve heard of the waking ${said.length} times, not ${want}`);
  }
  // a copy steps out awake: a copy near by comes to it
  const born = await t.ev(() => {
    const s = window.__scene, x = s.base.x, y = s.base.y + 14, near = s.npcs.find((n) => n.data.name === 'Tamsin');
    if (near.below) s.warren.leave(near);
    near.setPosition(x + 70, y + 20);
    const { id: _, ...row } = structuredClone(near.data);
    s.bornAt({ ...row, id: crypto.randomUUID(), name: 'Lark' }, x, y);
    return { x, y };
  });
  await t.until((p) => { const n = window.__scene.npcs.find((n) => n.data.name === 'Tamsin'); return n.state === 'visit' && Math.hypot(n.x - p.x, n.y - p.y) < 40; }, born, 'nobody came to the newborn', 12000);
}
// one after another, each one's game closed behind it: three at once starve each other on a small machine
try { for (const play of [whole, skipped, flight]) { await play(); for (const c of b.contexts()) await c.close(); } } catch (e) { fail(String(e)); } finally { await b.close(); try { process.kill(-server.pid); } catch { /* already stopped */ } }
log('errors', JSON.stringify(errors));
process.exit(errors.length ? 1 : 0);
