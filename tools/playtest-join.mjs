// Scripted headless playtest of joining by invite link (docs/plan-metanoia.md step 2). On this device's storage: GIVE on
// a Vessel held asleep makes a link in the journal, TAKE BACK closes it, a new one opens the landing (the Vessel and its
// maker), WAKE takes it where it was made and it names itself, the used link is closed. Then the cloud's screens with
// its answers played by the test (no real server): the landing asks for an email and sends a link that comes back with
// the code and may make a login, a plain sign-in may not; a login with a Vessel is refused, one without waits.
// Usage: npm run build && node tools/playtest-join.mjs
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
  await page.waitForFunction(() => window.__game?.scene.isActive('home') && window.__game.scene.getScene('home').cards.length === 1, null, { timeout: 30000 });
  await page.waitForTimeout(500);
  await page.mouse.click(480, 294);
  await page.waitForFunction(() => window.__scene?.npcs?.some((n) => n.held), null, { timeout: 30000 });
  await ev(() => window.__scene.toggleJournal('vessels'));
  const link = () => ev(() => document.querySelector('.jn [data-link]')?.value ?? null);
  await page.click('.jn [data-invite]');
  await page.waitForSelector('.jn [data-link]', { timeout: 5000 }).catch(() => fail('GIVE made no link'));
  const first = await link();
  await page.screenshot({ path: 'screenshots/invite-link.png' });
  if (!(await ev(() => window.__scene.npcs.some((n) => n.held)))) fail('the Vessel left before anyone took it');
  await page.click('.jn [data-takeback]');
  await page.waitForSelector('.jn [data-invite]', { timeout: 5000 }).catch(() => fail('TAKE BACK did not close the link'));
  await page.click('.jn [data-invite]');
  await page.waitForSelector('.jn [data-link]', { timeout: 5000 }).catch(() => fail('no second link'));
  const second = await link();
  log('links', first !== second, /\?local&join=\w{24}$/.test(second));
  if (first === second || !/\?local&join=\w{24}$/.test(second ?? '')) fail(`bad link ${second}`);
  await ev(() => window.__scene.saver.flushPlanet());
  await page.goto(first); await wait(page, 'THIS LINK IS CLOSED');
  await page.goto(second); await wait(page, 'A VESSEL WAITS.*Steve made this body.*WAKE');
  await page.waitForTimeout(400);
  await page.screenshot({ path: 'screenshots/invite-landing.png' });
  await page.click('.ov button');
  await page.waitForFunction(() => /WHO ARE YOU/.test(document.querySelector('.ov form')?.textContent ?? ''), null, { timeout: 40000 }).catch(() => fail('the new player was not asked its name'));
  await page.type('.ov input', 'Wren'); await page.click('.ov button');
  await page.waitForFunction(() => !window.__scene.player.locked, null, { timeout: 8000 }).catch(() => fail('the new player stays locked'));
  const now = await ev(() => { const r = window.__session.replicant; return { id: r.id, name: r.name, star: r.star_id, by: r.traits.handedBy, held: r.traits.held, url: location.search, npc: window.__scene.npcs.some((n) => n.data.id === r.id) }; });
  log('new player', JSON.stringify(now));
  if (now.id !== held.id || now.name !== 'Wren' || now.star !== held.star || now.by !== held.me || now.held || now.npc) fail('the Vessel was not taken where it was made');
  if (/join/.test(now.url)) fail('the address still names the invite');
  await page.goto(second); await wait(page, 'THIS LINK IS CLOSED');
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
  const peek_invite = { json: { open: true, name: 'Steve II', maker: 'Steve', model: 'replicant', traits: { feature: 12 } } };
  const refused = (message) => ({ status: 400, json: { code: 'P0001', message } });
  await Promise.all([
    (async () => {
      const { page, sent } = await open('?join=abc-_1', { answers: { peek_invite, otp: { json: {} } } });
      await wait(page, 'A VESSEL WAITS.*Steve made this body');
      await page.type('.ov input[type=email]', 'new@example.invalid'); await page.waitForTimeout(300);
      await page.screenshot({ path: 'screenshots/invite-email.png' });
      await page.click('.ov button'); await wait(page, 'Sent\\.');
      const o = sent.find((x) => x.name === 'otp');
      log('invite email', JSON.stringify(o));
      if (!o?.body?.create_user || o.to !== `${base}?join=abc-_1`) fail('the emailed link does not come back with the invite');
    })(),
    (async () => {
      const { page, sent } = await open('', { answers: { otp: { status: 422, json: { code: 'otp_disabled', msg: 'Signups not allowed for otp' } } } });
      await wait(page, 'SIGN IN');
      await page.type('.ov input[type=email]', 'nobody@example.invalid'); await page.click('.ov button[type=submit]');
      await wait(page, 'No Vessel wakes to that email');
      if (sent.find((x) => x.name === 'otp')?.body?.create_user !== false) fail('a plain sign-in could make a login');
      await page.click('.ov button.alt');
      if (!(await page.$('.ov input[type=password]'))) fail('no way to sign in with a password');
      await page.screenshot({ path: 'screenshots/sign-in.png' });
    })(),
    (async () => {
      const { page } = await open('?join=abc', { user: 'u1', answers: { redeem_invite: refused('already has a Vessel') } });
      await wait(page, 'YOU HAVE A VESSEL');
    })(),
    (async () => {
      const { page } = await open('?join=abc', { user: 'u2', answers: { redeem_invite: refused('invite closed') } });
      await wait(page, 'THIS LINK IS CLOSED');
      await page.click('.ov button'); await wait(page, 'NO VESSEL YET');
    })(),
    (async () => {
      const { page, sent } = await open('?join=abc', { user: 'u3', answers: { redeem_invite: { json: 'g' }, ensure_family_galaxy: { json: 'g' }, profiles: { json: [{ id: 'p', name: 'Steve II', kid_mode: false, feature_color: 12, sort: 1 }] }, replicants: { json: [{ id: 'v', profile_id: 'p', parent_id: null, generation: 1, name: 'Steve II', model: 'replicant', traits: { held: false, awake: false, unnamed: true, handedBy: 'm' }, stats: {}, status: 'active', star_id: 'gliese-12', planet_index: 1, pos_x: null, pos_y: null }] } } });
      await page.waitForFunction(() => window.__session?.profile?.id === 'p', null, { timeout: 20000 }).catch(() => fail('a taken Vessel does not load'));
      if (sent.find((x) => x.name === 'redeem_invite')?.body?.p_code !== 'abc' || /join/.test(page.url())) fail('the invite was not taken from the address');
    })(),
    (async () => {
      const { page } = await open('?join=abc#error=access_denied&error_description=Email+link+is+invalid+or+has+expired', { answers: { peek_invite } });
      await wait(page, 'A VESSEL WAITS.*expired\\. Ask for a new one here');
    })(),
  ]);
}
try { await device(); await cloud(); } catch (e) { fail(String(e)); } finally { await b.close(); try { process.kill(-server.pid); } catch {} }
log('errors', JSON.stringify(errors));
process.exit(errors.length ? 1 : 0);
