// The Vessel menu (docs/plan-metanoia.md step 4): Tab opens it at once on VESSELS (your name, the Vessels you made), your
// Vessel stands still and nothing hurts it, a new name is kept; I opens the journal; CHAT: words to a player on another
// world cross space on the travel scale, words on their way to you are not shown before they arrive, then the HUD tells
// you once and the button by the speaker opens them; markup in a message stays text.
//   npm run build && node tools/playtest-menu.mjs [--port 4243]
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const port = Number(process.argv[process.argv.indexOf('--port') + 1]) || 4243;
const server = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], { stdio: 'ignore', detached: true });
await new Promise((r) => setTimeout(r, 1500));
const base = `http://localhost:${port}/Replicated/`;
const errors = [];
const log = (k, v) => console.log(k, typeof v === 'string' ? v : JSON.stringify(v));
const fail = (m) => { errors.push(m); console.log('FAIL', m); };
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  page.on('pageerror', (e) => errors.push(String(e)));
  const ev = (f, a) => page.evaluate(f, a);
  const url = `${base}?local&hour=13&rain=0`;
  const until = (f, why, a, timeout = 20000) => page.waitForFunction(f, a, { timeout }).catch(() => fail(why));
  await page.goto(url);
  await page.waitForFunction(() => !!window.__scene?.player, null, { timeout: 40000 });
  // the player past the opening; a copy it made here, one held asleep, one handed to Mara, who is 37 light years off
  const ids = await ev(async () => {
    const st = window.__session.store, me = window.__session.replicant;
    me.traits = { ...me.traits, awake: true, unnamed: false, tutorial: { step: 'open', grown: 5, printed: [], told: ['opening', 'printer', 'awake', 'open'] } }; me.name = 'Steve';
    await st.saveReplicant(me); await st.renameSelf(me, 'Steve');
    const { id: _, ...row } = me;
    const born = { ...row, profile_id: null, parent_id: me.id, status: 'npc', generation: 1, pos_x: null, pos_y: null };
    await st.createReplicant({ ...born, name: 'Glint', traits: { feature: 12, body: me.traits.body } });
    await st.createReplicant({ ...born, name: 'Steve II', traits: { held: true, feature: 9, body: me.traits.body } });
    const mara = await st.createReplicant({ ...born, name: 'Mara', star_id: 'tau-ceti', planet_index: 2, traits: { held: true, feature: 28, body: me.traits.body } });
    await st.wakeHeld(mara.id);
    return { me: me.id, mara: mara.id };
  });
  // back in as Steve (two players now: the home screen asks who)
  await page.goto(url);
  await page.waitForFunction(() => window.__game?.scene.isActive('home') && window.__game.scene.getScene('home').cards.length >= 2 || !!window.__scene?.player, null, { timeout: 40000 });
  if (await ev(() => !window.__scene?.player)) await ev(() => { const h = window.__game.scene.getScene('home'); h.cards[0].emit('pointerdown'); h.cards[0].emit('pointerup'); });
  await page.waitForFunction((id) => !!window.__scene?.player && window.__session.replicant?.id === id, ids.me, { timeout: 40000 });
  await page.waitForTimeout(1500);

  const text = () => ev(() => document.querySelector('.jn .page.on')?.innerText ?? '');
  const tab = () => ev(() => document.querySelector('.jn [data-tab].on')?.dataset.tab ?? null);
  // ---- Tab: VESSELS
  await page.keyboard.press('Tab');
  await until(() => !!document.querySelector('.jn'), 'Tab does not open the menu');
  const v = await text();
  log('menu', v.slice(0, 260).replace(/\n+/g, ' | '));
  if (await tab() !== 'vessels') fail('the menu does not open on VESSELS');
  if (!/YOU HAVE MADE 3 VESSELS/.test(v) || !/1 awake/.test(v) || !/1 held asleep/.test(v) || !/1 handed to a player/.test(v)) fail('the snapshot is wrong');
  await page.screenshot({ path: 'screenshots/menu-vessels.png' });

  // ---- a pause: standing still, safe, and a moment longer; the arrows turn the pages
  const at = () => ev(() => { const p = window.__scene.player; return { x: p.x, y: p.y, hp: p.hp }; });
  const a = await at();
  await page.keyboard.down('KeyS'); await page.waitForTimeout(500); await page.keyboard.up('KeyS');
  await ev(() => { const p = window.__scene.player; p.hurt(p.x + 5, p.y, 1); });
  const b = await at();
  if (Math.hypot(a.x - b.x, a.y - b.y) > 2) fail('it walks while the menu is open');
  if (b.hp < a.hp) fail('it is hurt while the menu is open');
  await page.keyboard.press('ArrowRight');
  await until(() => document.querySelector('.jn [data-tab].on')?.dataset.tab === 'chat', 'the right arrow does not turn the page');
  await page.keyboard.press('Escape');
  await until(() => !document.querySelector('.jn'), 'Esc does not close the menu');
  await ev(() => { const p = window.__scene.player; p.hurt(p.x + 5, p.y, 1); });
  if ((await at()).hp < a.hp) fail('no moment of safety after the menu');
  await page.waitForTimeout(1800);
  await ev(() => { const p = window.__scene.player; p.invulnUntil = 0; p.hurt(p.x + 5, p.y, 1); });
  if ((await at()).hp >= a.hp) fail('it cannot be hurt after the menu any more');

  // ---- I: the journal
  await page.keyboard.press('KeyI');
  await until(() => !!document.querySelector('.jn'), 'I does not open the journal');
  await page.click('.jn [data-tab=days]');
  await page.keyboard.press('KeyI');
  await until(() => !document.querySelector('.jn'), 'I does not close the journal');

  // ---- a new name
  await page.keyboard.press('Tab');
  await page.waitForSelector('.jn [data-newname]');
  await page.fill('.jn [data-newname]', '  Cold   One ');
  await page.press('.jn [data-newname]', 'Enter');
  await until(() => /COLD ONE/.test(document.querySelector('.jn .page.on h3')?.textContent ?? ''), 'the menu does not show the new name');
  const kept = await ev(async () => ({ row: (await window.__session.store.listReplicants()).find((r) => r.id === window.__session.replicant.id).name, profile: (await window.__session.store.listProfiles())[0].name }));
  log('name', kept);
  if (kept.row !== 'Cold One' || kept.profile !== 'Cold One') fail('the name was not kept');

  // ---- chat: to Mara, across space on the travel scale
  await page.click('.jn [data-tab=chat]');
  await until(() => /MARA/.test(document.querySelector('.jn [data-people]')?.textContent ?? ''), 'Mara is not in the chat');
  if (await ev(() => /GLINT|STEVE II/.test(document.querySelector('.jn [data-people]').textContent))) fail('a copy is in the players\' chat');
  await page.fill('.jn [data-say]', 'are you <b>there</b>?');
  await page.press('.jn [data-say]', 'Enter');
  await until(() => /are you <b>there<\/b>\?/.test(document.querySelector('.jn [data-log]')?.innerText ?? ''), 'what you said is not in the thread');
  const sent = await ev(async (id) => { const m = (await window.__session.store.chat(window.__session.replicant.id, [id], 5))[0]; return (Date.parse(m.arrives_at) - Date.parse(m.sent_at)) / 1000; }, ids.mara);
  log('crossing', `${sent} s`);
  if (sent < 70 || sent > 80) fail('a message to Tau Ceti (37 ly) does not take about 75 s');
  if (await page.inputValue('.jn [data-say]')) fail('the line is not empty after sending');
  // her answer, 6 s away: on its way, not read yet
  await ev((id) => window.__session.store.sendMessage({ id }, window.__session.replicant.id, 'I am here, Steve.', 6), ids.mara);
  await until(() => /are on their way/.test(document.querySelector('.jn [data-log]')?.innerText ?? ''), 'words on their way are not told', null, 5500);
  if (/I am here/.test(await text())) fail('a message is read before it arrives');
  await until(() => /I am here, Steve/.test(document.querySelector('.jn [data-log]')?.innerText ?? ''), 'the answer does not arrive', null, 12000);
  await page.screenshot({ path: 'screenshots/menu-chat.png' });
  if (await ev(() => !!window.__game.scene.getScene('ui').said)) fail('the HUD tells of a message you are reading');
  // Tab from the line closes; the letters page has none of it
  await page.click('.jn [data-tab=letters]');
  if (/I am here/.test(await text())) fail('the players\' chat is among the copies\' letters');
  await page.click('.jn [data-tab=chat]');
  await page.focus('.jn [data-say]');
  await page.keyboard.press('Tab');
  await until(() => !document.querySelector('.jn'), 'Tab does not close the menu from the line');

  // ---- a message the page showed before the chat's own look at what arrived is read: not told as new
  const news = await ev(async (id) => {
    const chat = window.__chat, ui = window.__game.scene.getScene('ui');
    await window.__session.store.sendMessage({ id }, window.__session.replicant.id, 'Read at once.', 0);
    await chat.look(); chat.markRead(id);
    await new Promise((r) => setTimeout(r, 2500));
    return ui.said ? 'told' : 'quiet';
  }, ids.mara);
  if (news !== 'quiet') fail(`a message already read is told as new (${news})`);

  // ---- a message while playing: told once, the button opens it
  await ev((id) => window.__session.store.sendMessage({ id }, window.__session.replicant.id, 'Come and see the tides, they turn at dusk and the whole reef sings.', 1), ids.mara);
  await until(() => !!window.__game.scene.getScene('ui').said, 'the HUD does not tell of a message', null, 25000);
  await page.waitForTimeout(400);
  await page.screenshot({ path: 'screenshots/menu-said.png' });
  await page.mouse.click(960 - 36 * 2, 18);
  await until(() => /the whole reef sings/.test(document.querySelector('.jn .page.on [data-log]')?.innerText ?? ''), 'the button does not open the new message');
  if (await ev(() => !!document.querySelector('.jn [data-tab=chat] b'))) fail('a read message still counts as new');
  await page.keyboard.press('Escape');
  await until(() => !document.querySelector('.jn'), 'Esc from the line does not close the menu');

  // ---- a phone held sideways
  await page.setViewportSize({ width: 740, height: 340 });
  await page.keyboard.press('Tab');
  await page.waitForSelector('.jn');
  await page.click('.jn [data-tab=chat]');
  await page.waitForTimeout(300);
  const box = await page.locator('.jn [data-say]').boundingBox();
  if (!box || box.y + box.height > 340) fail('the line to write in is off a phone\'s screen');
  await page.screenshot({ path: 'screenshots/menu-phone.png' });
} catch (e) { errors.push(String(e)); } finally {
  await browser.close();
  try { process.kill(-server.pid); } catch { /* gone */ }
}
console.log('errors', errors);
process.exit(errors.length ? 1 : 0);
