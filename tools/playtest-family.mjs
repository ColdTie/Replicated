// Scripted headless playtest of the family link (migration 0021). On this device's storage: a Vessel held asleep has a
// card of its own on the home screen; picking it wakes it where it was made and it names itself; the journal goes back
// to the cards. Then the cloud's screens with its answers played by the test (no real server): the family link lets a
// device in without an account, shows a card for everyone and leaves the address; an old link and a device outside the
// family are told so. Usage: npm run build && node tools/playtest-family.mjs
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
const port = 4283, base = `http://localhost:${port}/Replicated/`;
const server = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], { stdio: 'ignore', detached: true });
for (;;) { try { if ((await fetch(base)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 200)); }
const errors = [];
const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'] });
const log = (...a) => console.log(...a);
const fail = (m) => { errors.push(m); log('FAIL', m); };
const size = { viewport: { width: 960, height: 540 } };
const text = (page) => page.evaluate(() => document.querySelector('.ov form')?.textContent ?? '');
const wait = (page, re) => page.waitForFunction((r) => new RegExp(r).test(document.querySelector('.ov form')?.textContent ?? ''), re, { timeout: 20000 }).catch(async () => fail(`no screen saying ${re}: ${await text(page)}`));

async function device() {
  const page = await b.newPage(size);
  page.on('pageerror', (e) => errors.push(String(e)));
  const ev = (f, arg) => page.evaluate(f, arg);
  await page.goto(`${base}?local&hour=13&rain=0`);
  await page.waitForFunction(() => !!window.__scene?.player, null, { timeout: 30000 });
  // the player past its opening, a Vessel held asleep beside the Replicator
  const held = await ev(async () => {
    const st = window.__session.store, me = window.__session.replicant;
    me.traits = { ...me.traits, awake: true, unnamed: false }; me.name = 'Steve';
    await st.saveReplicant(me);
    const { id: _, ...row } = me;
    const r = await st.createReplicant({ ...row, profile_id: null, parent_id: me.id, status: 'npc', name: 'Steve II', generation: 1, pos_x: null, pos_y: null, traits: { held: true, feature: 12, body: me.traits.body } });
    return { id: r.id, star: r.star_id, me: me.id };
  });
  await page.goto(`${base}?local&hour=13&rain=0`);
  await page.waitForFunction(() => window.__game?.scene.isActive('home') && window.__game.scene.getScene('home').cards.length === 2, null, { timeout: 30000 });
  await page.waitForTimeout(500);
  await page.mouse.click(394, 294);
  await page.waitForFunction(() => window.__scene?.npcs?.some((n) => n.held), null, { timeout: 30000 });
  await ev(() => window.__scene.toggleJournal('vessels'));
  if (!(await ev(() => /Whoever picks its card/.test(document.querySelector('.jn')?.textContent ?? '')))) fail('the journal does not say how a held Vessel wakes');
  await page.click('.jn [data-tab=here]');
  await page.click('.jn [data-change]');
  await page.waitForFunction(() => window.__game?.scene.isActive('home') && window.__game.scene.getScene('home').cards.length === 2, null, { timeout: 30000 }).catch(() => fail('no card for the Vessel held asleep'));
  await page.waitForTimeout(600);
  await page.screenshot({ path: 'screenshots/home-cards.png' });
  await page.mouse.click(566, 294);
  // the beginning is remembered first (playtest-memory): SKIP MEMORY, twice
  await page.waitForFunction(() => !!window.__session.memory && !!window.__scene?.player && window.__scene.planet.star === 'lhs-1140', null, { timeout: 40000 }).catch(() => fail('no memory before the waking'));
  await page.waitForTimeout(1200);
  await page.mouse.click(828, 22); await page.waitForTimeout(400); await page.mouse.click(828, 22);
  await page.waitForFunction(() => /WHO ARE YOU/.test(document.querySelector('.ov form')?.textContent ?? ''), null, { timeout: 40000 }).catch(() => fail('the new player was not asked its name'));
  await page.type('.ov input', 'Wren'); await page.click('.ov button');
  await page.waitForFunction(() => !window.__scene.player.locked, null, { timeout: 8000 }).catch(() => fail('the new player stays locked'));
  const now = await ev(() => { const r = window.__session.replicant; return { id: r.id, name: r.name, star: r.star_id, by: r.traits.handedBy, held: r.traits.held, npc: window.__scene.npcs.some((n) => n.data.id === r.id) }; });
  log('new player', JSON.stringify(now));
  if (now.id !== held.id || now.name !== 'Wren' || now.star !== held.star || now.by !== held.me || now.held || now.npc) fail('the held Vessel did not wake where it was made');
  await page.close();
}

async function cloud() {
  const jwt = (o) => ['{"alg":"HS256"}', JSON.stringify(o), 'x'].map((x) => Buffer.from(x).toString('base64url')).join('.');
  const open = async (path, { user, answers = {} }) => {
    const ctx = await b.newContext(size), page = await ctx.newPage(), sent = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.route(/supabase\.co/, async (route) => {
      const q = route.request(), u = new URL(q.url()), cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
      if (q.method() === 'OPTIONS') return route.fulfill({ status: 200, headers: cors });
      const name = u.pathname.split('/').pop();
      sent.push({ name, body: q.postDataJSON?.() ?? null, to: u.searchParams.get('redirect_to') });
      const a = answers[name] ?? { json: name === 'profiles' ? [] : null };
      return route.fulfill({ status: a.status ?? 200, headers: cors, contentType: 'application/json', body: JSON.stringify(a.json) });
    });
    if (user) {
      const exp = Math.floor(Date.now() / 1000) + 3600, u = { id: user, aud: 'authenticated', email: 't@example.invalid' };
      await page.addInitScript((s) => localStorage.setItem('replicated.auth', s), JSON.stringify({ access_token: jwt({ sub: user, exp, role: 'authenticated' }), refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: exp, user: u }));
    }
    await page.goto(base + path);
    return { page, sent };
  };
  const refused = (message) => ({ status: 400, json: { code: 'P0001', message } });
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const signup = { json: { access_token: jwt({ sub: 'dev', exp, role: 'authenticated', is_anonymous: true }), refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: exp, user: { id: 'dev', aud: 'authenticated', is_anonymous: true } } };
  const vessel = (id, profile_id, name, traits) => ({ id, profile_id, parent_id: null, generation: 1, name, model: 'replicant', traits, stats: {}, status: profile_id ? 'active' : 'npc', star_id: 'gliese-12', planet_index: 1, pos_x: null, pos_y: null });
  const profiles = { json: ['Steve', 'Linda', 'Freya', 'Wren', 'Ash'].map((name, i) => ({ id: `p${i}`, name, kid_mode: false, feature_color: 10 + i, sort: i })) };
  const replicants = { json: [...profiles.json.map((p, i) => vessel(`v${i}`, p.id, p.name, { feature: 10 + i, awake: true })), vessel('h', null, 'Steve II', { held: true, feature: 12 }), vessel('n', null, 'Tamsin', {})] };
  const cards = (page) => page.evaluate(() => window.__game.scene.getScene('home').cards.length);
  await Promise.all([
    (async () => {
      const { page, sent } = await open('?family=abc-_1', { answers: { signup, join_family: { json: 'g' }, ensure_family_galaxy: { json: 'g' }, profiles, replicants } });
      await page.waitForFunction(() => window.__game?.scene.getScene('home').cards.length > 0, null, { timeout: 20000 }).catch(() => fail('the family link shows no cards'));
      await page.waitForTimeout(500);
      await page.screenshot({ path: 'screenshots/home-family.png' });
      // five players, one asleep, SIGN OUT
      if ((await cards(page)) !== 7) fail(`not a card for everyone (${await cards(page)})`);
      const up = sent.find((x) => x.name === 'signup'), join = sent.find((x) => x.name === 'join_family');
      log('family link', JSON.stringify(up?.body), JSON.stringify(join?.body));
      if (!up || up.body?.email || join?.body?.p_code !== 'abc-_1') fail('the link did not let the device in without an account');
      if (/family/.test(page.url())) fail('the address still carries the secret');
    })(),
    (async () => {
      const { page } = await open('?family=old', { answers: { signup, join_family: refused('link closed') } });
      await wait(page, 'THIS LINK IS OLD');
      await page.click('.ov button'); await wait(page, 'OPEN THE FAMILY LINK.*SIGN IN');
      await page.screenshot({ path: 'screenshots/sign-in.png' });
    })(),
    (async () => {
      const { page, sent } = await open('', { user: 'u2', answers: {} });
      await wait(page, 'not in the family yet');
      if (sent.some((x) => x.name === 'signup')) fail('a device without the link made a sign-in');
    })(),
  ]);
}
try { await device(); await cloud(); } catch (e) { fail(String(e)); } finally { await b.close(); try { process.kill(-server.pid); } catch {} }
log('errors', JSON.stringify(errors));
process.exit(errors.length ? 1 : 0);
