// What the Vessels see (Steve 2026-12-01: "We should give them the ability to see. Just like how i see them."):
// draws every world a Vessel lives on with the game itself, from its live save, as a player standing on its square
// would see it, by daylight at midday (mind.json sight.hour), and keeps the latest
// picture in world_views (migration 0019). The mind function shows it to each Vessel there when its day begins.
// The game runs in ?sim (device storage seeded with the world, the copies' minds asleep); the player is hidden.
//
// Usage: npm run build && node tools/take-views.mjs [--hour 13 | --window] [--only star:planet] [--out dir] [--dry]
//   SUPABASE_SERVICE_ROLE_KEY set: reads and writes with the service key (the GitHub Actions job, views.yml).
//   --mgmt: reads and writes through the Supabase management API instead (a session whose proxy holds the token).
//   --dry: takes the pictures (into --out, default screenshots/views) and writes nothing to the database.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { chromium } from 'playwright';

const BACKEND = JSON.parse(fs.readFileSync(new URL('../src/data/backend.json', import.meta.url), 'utf8'));
const MIND = JSON.parse(fs.readFileSync(new URL('../src/data/mind.json', import.meta.url), 'utf8'));
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const flag = (k) => process.argv.includes(`--${k}`);
const URL_ = process.env.SUPABASE_URL ?? BACKEND.url;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const REF = new URL(URL_).hostname.split('.')[0];
const dry = flag('dry'), mgmt = flag('mgmt');
const outDir = arg('out', 'screenshots/views');
const only = arg('only', null);
const port = Number(arg('port', 4198));
const SCALE = 2; // the picture is the game's 480x270 drawn at twice the size: every pixel stays sharp
if (!dry && !mgmt && !KEY) { console.error('SUPABASE_SERVICE_ROLE_KEY is not set (or pass --mgmt / --dry)'); process.exit(1); }

/** The hour the next day of life begins, in Steve's time (America/Los_Angeles), as the game's clock reads it. */
function nextWindowHour() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date()).map((p) => [p.type, p.value]));
  const now = Number(parts.hour) + Number(parts.minute) / 60;
  const windows = [...MIND.day.windows].sort((a, b) => a - b);
  return windows.find((h) => h + MIND.day.windowMinutes / 60 > now) ?? windows[0];
}
// by daylight (mind.json sight.hour, Steve 2026-12-01: "Take every picture at midday instead"); --window: the next day's hour
const hour = Number(arg('hour', flag('window') ? nextWindowHour() : MIND.sight.hour));

const sqlStr = (s) => `'${String(s).replace(/'/g, "''")}'`;
async function mgmtQuery(query) {
  const r = await fetch(`https://api.supabase.com/v1/projects/${REF}/database/query`, {
    method: 'POST', headers: { Authorization: `Bearer ${process.env.SUPABASE_ACCESS_TOKEN ?? 'sbp_' + '0'.repeat(40)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
  });
  if (!r.ok) throw new Error(`management API ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return r.json();
}
async function rest(path, init = {}) {
  const r = await fetch(`${URL_}/rest/v1/${path}`, { ...init, headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) } });
  if (!r.ok) throw new Error(`${path.split('?')[0]} ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return r.status === 204 || init.method === 'POST' ? null : r.json();
}

const REP_COLS = 'id,galaxy_id,profile_id,name,model,traits,status,star_id,planet_index,pos_x,pos_y,parent_id,generation,stats';
async function loadReplicants() {
  if (mgmt) return mgmtQuery(`select ${REP_COLS} from public.replicants`);
  return rest(`replicants?select=${REP_COLS}`);
}
async function loadPlanet(g, star, pi) {
  const rows = mgmt
    ? await mgmtQuery(`select seed, embers, data from public.planet_states where galaxy_id = ${sqlStr(g)} and star_id = ${sqlStr(star)} and planet_index = ${Number(pi)}`)
    : await rest(`planet_states?select=seed,embers,data&galaxy_id=eq.${g}&star_id=eq.${encodeURIComponent(star)}&planet_index=eq.${pi}`);
  return rows[0] ?? null;
}
async function saveView(v) {
  if (mgmt) {
    await mgmtQuery(`insert into public.world_views (galaxy_id, star_id, planet_index, kind, png, width, height, hour, taken_at)
      values (${sqlStr(v.galaxy_id)}, ${sqlStr(v.star_id)}, ${v.planet_index}, 'world', ${sqlStr(v.png)}, ${v.width}, ${v.height}, ${v.hour}, now())
      on conflict (galaxy_id, star_id, planet_index, kind) do update set png = excluded.png, width = excluded.width, height = excluded.height, hour = excluded.hour, taken_at = now()`);
    return;
  }
  await rest('world_views?on_conflict=galaxy_id,star_id,planet_index,kind', {
    method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ ...v, kind: 'world', taken_at: new Date().toISOString() }),
  });
}

// every world a Vessel lives on: copies with a mind (not held asleep, not flying) and players' Vessels
const reps = await loadReplicants();
const living = reps.filter((r) => r.status !== 'in_transit' && !r.traits?.held);
const worlds = new Map();
for (const r of living) {
  const k = `${r.galaxy_id}|${r.star_id}|${r.planet_index}`;
  if (!worlds.has(k)) worlds.set(k, { galaxy: r.galaxy_id, star: r.star_id, pi: r.planet_index, names: [] });
  worlds.get(k).names.push(r.name);
}
const todo = [...worlds.values()].filter((w) => !only || `${w.star}:${w.pi}` === only);
console.log(`hour ${hour}: ${todo.length} worlds`);

const server = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], { stdio: 'ignore', detached: true });
for (let i = 0; ; i++) {
  try { if ((await fetch(`http://localhost:${port}/Replicated/`)).ok) break; } catch {}
  if (i > 150 || server.exitCode !== null) { console.error(`preview server did not start on ${port}`); process.exit(1); }
  await new Promise((r) => setTimeout(r, 200));
}
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
fs.mkdirSync(outDir, { recursive: true });
const VIEWER = '00000000-0000-4000-8000-00000000a1e5';
let failed = 0;

async function take(w) {
  const planet = await loadPlanet(w.galaxy, w.star, w.pi);
  if (!planet) { console.log(`  ${w.star}:${w.pi} has no save yet; skipped`); return; }
  // the world as it was last saved, without the tour of what changed (data.seen) or the replay of away wakes
  const { seen: _s, awayQueue: _a, ...data } = planet.data ?? {};
  const npcs = reps.filter((r) => r.galaxy_id === w.galaxy && r.star_id === w.star && r.planet_index === w.pi && r.status !== 'in_transit')
    .map((r) => ({ ...r, profile_id: null, status: 'npc' }));
  const db = {
    profiles: [{ id: 'viewer', name: 'VIEW', kid_mode: false, feature_color: 10, sort: 0 }],
    replicants: [
      { id: VIEWER, profile_id: 'viewer', name: 'View', model: 'replicant', traits: { awake: true, feature: 10 }, status: 'active', star_id: w.star, planet_index: w.pi, pos_x: null, pos_y: null },
      ...npcs,
    ],
    planets: { [`${w.star}:${w.pi}`]: { star_id: w.star, planet_index: w.pi, seed: planet.seed, embers: planet.embers, data } },
    journeys: [], discovered: ['sol', w.star], notes: [], mail: [], requests: [],
  };
  const ctx = await browser.newContext({ viewport: { width: 480, height: 270 }, deviceScaleFactor: SCALE });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript((d) => { localStorage.setItem('replicated.local.v1', d); localStorage.setItem('mute', '1'); }, JSON.stringify(db));
  try {
    await page.goto(`http://localhost:${port}/Replicated/?sim&hour=${hour}`);
    await page.waitForFunction(() => !!window.__scene?.player && !!window.__scene.warren, null, { timeout: 90_000 });
    // nobody stands in for the player: hide it and its light, and look from the square
    await page.evaluate(() => {
      const s = window.__scene, c = s.baseCenter;
      const p = s.player;
      p.setPosition(c.x, c.y + 24);
      // every frame, after the player has drawn itself: its body, shadow, glow and lights out of sight
      const hide = () => {
        for (const v of Object.values(p)) {
          if (v && typeof v.setVisible === 'function' && v !== p.zone) v.setVisible(false);
          else if (v && typeof v === 'object' && 'intensity' in v && 'radius' in v) v.intensity = 0;
        }
      };
      s.events.on('postupdate', hide);
      hide();
      // the corner label names who lives here: not the stand-in
      const ev = s.game.events, emit = ev.emit.bind(ev);
      ev.emit = (name, ...rest) => name === 'location' ? emit(name, rest[0], (rest[1] ?? []).filter((w) => w.name !== 'VIEW')) : emit(name, ...rest);
      s.announceLocation();
    });
    await page.waitForTimeout(6000); // the sky, the fog and the motes settle; title cards fade
    const shot = await page.screenshot({ type: 'png' });
    fs.writeFileSync(`${outDir}/${w.star}-${w.pi}.png`, shot);
    if (!dry) await saveView({ galaxy_id: w.galaxy, star_id: w.star, planet_index: w.pi, png: shot.toString('base64'), width: 480 * SCALE, height: 270 * SCALE, hour });
    console.log(`  ${w.star}:${w.pi} (${w.names.join(', ')}): ${Math.round(shot.length / 1024)} KB${errors.length ? `, ${errors.length} page errors: ${errors[0]}` : ''}`);
  } catch (e) {
    failed++;
    console.log(`  ${w.star}:${w.pi} failed: ${e.message}${errors.length ? ` (${errors[0]})` : ''}`);
  } finally { await ctx.close(); }
}

try { for (const w of todo) await take(w); }
finally { await browser.close(); try { process.kill(-server.pid); } catch {} }
if (failed) { console.log(`${failed} of ${todo.length} failed`); process.exit(1); }
