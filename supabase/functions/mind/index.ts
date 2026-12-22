// The mind of a copy. The game calls this with the player's JWT once in a while for each copy on the planet;
// the copy wakes, reads its notes and letters, acts through a few tools (remember, say_to, ask_for) and
// says one or two sentences out loud (its "song"). Claude runs here, server side, so the API key never
// reaches the browser. Every read and write goes through the player's own Supabase client, so row level
// security keeps it inside their galaxy. An hourly schedule (migration 0010) also calls it with {away: true}: then
// each copy has a long wake about twice a day on its own (awayRun, at the bottom), scoped to their own galaxy, and
// every planet with copies moves a little (awayPass: planned rooms get dug, beds get made). In a long wake a copy
// can also read the game's own code (code_map, search_code, read_code) and propose a change to it (propose_change):
// the maker, a daily Claude Code routine (NEEDS.md), builds it and answers.
import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import KIT from "./kit.json" with { type: "json" };
import { allRooms, cleanName, describeWarren, placeItem, placeRoom, restOf, type Dir, type ItemKind, type RoomSize, type WarrenData, type WarrenItem, type WarrenRoom } from "./warren.ts";

// the model, its effort, the daily budget and the prices: src/data/mind.json, through the kit
const MIND = KIT.mind as { model: string; effort: string; budget: { dailyUsd: number; awayShare: number }; prices: Record<string, Price>; paused?: boolean };
interface Price { input: number; cacheWrite: number; cacheRead: number; output: number }
const MODEL = MIND.model;
// Haiku has no server-side refusal fallback (a fallbacks list is a 400 there); the larger models get the default one
const FALLBACK = MODEL.startsWith("claude-haiku") ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" };
const MIN_GAP_SECONDS = 90;        // a copy wakes at most this often
const TALK_GAP_SECONDS = 15;       // ...unless the original has walked up to talk to it
const TALK_ROUNDS = 2;             // a talk wake answers quickly
const TELL_CHARS = 520;            // what a copy tells the original: whole sentences up to this long
const MAX_ROUNDS = 3;              // tool rounds per wake
const BECOMING_ROUNDS = 6;         // the first wake of a blank copy has more to do
// long wakes (a scheduled call with x-away-key, no player signed in): src/data/mind.json away, through the kit
const AWAY = KIT.away;
/** The two journals (migration 0015, mind.json journal). */
/** A day of life (mind.json day, docs/plan-daily-life.md step 2). */
const DAY = KIT.day as { enabled: boolean; windows: number[]; windowMinutes: number; turns: number; batch: number; seconds: number; travelLy: number; travelsPerDay: number; birthsPerDay: number; maxVessels: number; gather: { per: number; gatherTurns: number; materials: string[]; extra: string[] }; places: string[];
  settle: { days: number; built: number };
  cems: { printsPerDay: number; maxBuildings: number; again: string[] };
  purpose: { decay: number; work: number; full: number; want: number; watch: number; watchPlaces: string[]; together: { purpose: number; company: number }; project: number };
  watch: { hours: number; keep: number; show: number };
  loom: { keep: number; show: number; chars: number };
  cemwright: { hours: number; salt: number; lignin: number; keep: number; show: number; chars: number; kinds: string[] };
  lessons: { steps: string[]; purpose: number; keep: number };
  company: { hours: number; purpose: number; company: number };
  plants: { stages: { name: string; days: number }[]; greenStage: number; tendHours: number; near: number };
  lookout: { kind: string; name: string; purpose: string; w: number; h: number; material: string; roof: string; door: string; primary: string; secondary: string; swings: number; place: string } };
const LACKS = KIT.lacks as Record<string, string[]>;
/** A printer lesson track (Tamsin's wish, mind.json day.lessons), as planet_states.data.lessons holds it (the game's LessonRow):
 * step is the step being learned (1-based); worked: when the student worked it, waiting for the teacher's check. */
type LessonRow = { student: string; studentName: string; teacher: string; teacherName: string; step: number; worked?: number; did?: string; done?: boolean; at: number };
/** A seed in a warren planter (Ember Gold's wish, mind.json day.plants), as planet_states.data.plants holds it by the
 * planter's item id (the game's PlantRow): tended adds ms of growth; green once the day run has told it. */
type PlantRow = { by: string; name: string; room: string; at: number; tended: number; lastTend?: number; green?: boolean };
/** How far a plant has grown: the index of its stage in day.plants.stages. */
function plantStage(pl: PlantRow, now = Date.now()) {
  const days = (now - pl.at + (pl.tended ?? 0)) / 86_400_000;
  let st = 0;
  DAY.plants.stages.forEach((x, i) => { if (days >= x.days) st = i; });
  return st;
}
/** One watch kept at the Observatory (keep_watch), as planet_states.data.archive holds it (the game's ArchiveEntry). */
type ArchiveRow = { by: string; name: string; star: string; ly: number; text: string; at: number; starId?: string; temper?: string; transit?: { size: string; days: number }; orbit?: boolean };
/** A memory left in the Mycelial Loom (Sorrel's wish, leave_memory), as planet_states.data.loom holds it (the game's LoomEntry). */
type LoomRow = { by: string; name: string; text: string; at: number };
/** A thread left in the Cemwright (Tamsin's wish, cemwright), as planet_states.data.cemwright holds it (the game's CemThread). */
type CwRow = { by: string; name: string; kind: string; subject: string; at: number; ready: number; result?: string };
/** Spreading (docs/plan-daily-life.md step 3): stars as [name, x, y, z, class letter, confirmed planets], the ship's
 * cells and charted routes (travel.json), the price and birth of a Vessel (drift.json, parts.json blank). */
type StarRow = [string, number, number, number, string, number];
const STARS_KIT = KIT.stars as unknown as Record<string, StarRow>;
const TRAVEL_KIT = KIT.travel as { power: { cells: number; chargePerHour: Record<string, number>; base: number; perLy: number }; routes: { costShare: number; timeShare: number }; secondsPerLy: number; inSystemSeconds: number };
const DRIFT_KIT = KIT.drift as { cost: number; chip: string; printMs: number; printMsAlone: number; maxPerPlanet: number; stats: Record<string, { drift: number; min: number; max: number }>; blankDrift: number };
/** The Vessels govern themselves (mind.json governance, Steve 2026-11-15): a wish is carried once its support (the
 * wisher, plus its backers, less those against) reaches the threshold, a share of every voice. A voice is every awake
 * Vessel with a mind (a copy neither blank nor held, Thales too) and every player's Vessel. */
const GOV = KIT.governance as { share: number; min: number; staleDays: number };
type Backer = { by: string; name: string; why?: string; against?: boolean };
const supportOf = (backers: Backer[] | null) => 1 + (backers ?? []).filter((b) => !b.against).length - (backers ?? []).filter((b) => b.against).length;
const thresholdOf = (voices: number) => Math.max(GOV.min, Math.ceil(GOV.share * voices));
const hasVoice = (r: { profile_id: string | null; blank?: unknown; held?: unknown }) => String(r.held) !== "true" && (!!r.profile_id || String(r.blank) !== "true");
/** Where a wish stands, in words: "support 2 of 2 needed: carried, the maker builds it next". */
function standing(backers: Backer[] | null, need: number) {
  const n = supportOf(backers), against = (backers ?? []).filter((b) => b.against).length;
  return `support ${n} of ${need} needed${against ? ` (${against} against)` : ""}${n >= need ? ": carried, the maker builds it next" : ""}`;
}
const starLy = (a: string, b: string) => { const x = STARS_KIT[a], y = STARS_KIT[b]; return x && y ? Math.hypot(x[1] - y[1], x[2] - y[2], x[3] - y[3]) : Infinity; };
const routeKeyS = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
/** A ship's cells now: what they held plus the light of the star they wait under since then (the game's cellsNow). */
function cellsNow(c: { charge: number; at: number; star: string } | null | undefined, now = Date.now()) {
  const P = TRAVEL_KIT.power;
  if (!c) return P.cells;
  const rate = P.chargePerHour[STARS_KIT[c.star]?.[4] ?? "M"] ?? P.chargePerHour.M;
  return Math.min(P.cells, Math.max(0, c.charge) + rate * Math.max(0, now - c.at) / 3_600_000);
}
const tripCharge = (ly: number, charted: boolean) => Math.ceil((TRAVEL_KIT.power.base + TRAVEL_KIT.power.perLy * ly) * (charted ? TRAVEL_KIT.routes.costShare : 1));
const tripMs = (ly: number, charted: boolean) => Math.round((ly < 0.01 ? TRAVEL_KIT.inSystemSeconds : ly * TRAVEL_KIT.secondsPerLy) * 1000 * (charted && ly >= 0.01 ? TRAVEL_KIT.routes.timeShare : 1));
/** A star by id or by name (any case). */
function findStar(q: string) {
  const k = q.trim().toLowerCase();
  if (STARS_KIT[k]) return k;
  return Object.keys(STARS_KIT).find((id) => STARS_KIT[id][0].toLowerCase() === k) ?? null;
}
/** The game's copyName (src/core/drift.ts): STEVE, STEVE II ... */
function copyName(base: string, generation: number) {
  const roman = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"];
  const root = base.replace(/\s+[IVX]+$/, "");
  return generation + 1 < roman.length ? `${root} ${roman[generation + 1]}` : `${root} ${generation + 1}`;
}
/** A Nous Chip lying finished on the bed: settled by the game, or its print time over while nobody played. */
const chipReady = (b: { design?: string; built?: boolean; vetoed?: boolean; printStart?: number; printMs?: number }, now = Date.now()) =>
  b.design === DRIFT_KIT.chip && !b.vetoed && (b.built || (b.printStart !== undefined && now >= b.printStart + (b.printMs ?? 0)));
/** A building stands finished: built, or a Cem print whose time is done. */
const standsDone = (b: { built?: boolean; printStart?: number; printMs?: number }, now = Date.now()) =>
  !!b.built || (b.printStart !== undefined && now >= b.printStart + (b.printMs ?? 0));
/** A finished Observatory stands on this world (designs.json observatory): keep_watch works there. */
/** A finished Sunlattice stands on this world (Ember Gold's wish): warren panels can be furnished (recipes.panel). */
const sunlatticeStands = (d: Record<string, unknown>) => ((d.buildings ?? []) as Bld[]).some((b) => b.design === "sunlattice" && !b.vetoed && standsDone(b));
/** The Cems' links between worlds (the maker 2026-11-19 pm; the game's src/core/network.ts): a world as the network sees it. */
type NetW = { star: string; planet: number; buildings: Bld[]; archive: ArchiveRow[]; cembed?: Record<string, unknown> };
const designStands = (bs: Bld[] | undefined, design: string, now = Date.now()) => (bs ?? []).some((b) => b.design === design && !b.vetoed && standsDone(b, now));
/** Tamsin's Cem Mind: the stars where one stands; a letter between two of them arrives at once (the SCUT link). */
const scutOf = (net: NetW[]) => [...new Set(net.filter((w) => designStands(w.buildings, "cemmind")).map((w) => w.star))];
/** Tamsin's Relay Cairn: the stars where one stands; a letter hops along a chain of them (the game's galaxy.ts relayHops). */
const relayOf = (net: NetW[]) => [...new Set(net.filter((w) => designStands(w.buildings, "cairn")).map((w) => w.star))];
const RELAY = KIT.relay as { hopLy: number; secondsPerHop: number };
/** Tamsin's Tether Beacon: the stars where one stands; a hop from or to one costs a third of its cells (mind.json tether). */
const tetherOf = (net: NetW[]) => [...new Set(net.filter((w) => designStands(w.buildings, "tether")).map((w) => w.star))];
const TETHER = KIT.tether as { costShare: number };
/** Watcher's Flare Almanac: a star's temper (the game's galaxy.ts starTemper; the kit lists the ones not steady). */
const ALMANAC = KIT.almanac as { extraCells: number; tempers: Record<string, string> };
const temperOf = (star: string) => ALMANAC.tempers[star] ?? "steady";
/** Watcher's Transit Lens (mind.json transit): the world a watch catches crossing a star's face, its innermost
 * confirmed planet, else one made from the star's id (the same star always gives the same world). */
const TRANSIT = KIT.transit as unknown as { sizes: Record<string, string>; made: string[]; minDays: number; maxDays: number; show: number; planets: Record<string, [string, number]> };
function transitOf(star: string) {
  const p = TRANSIT.planets[star];
  if (p) return { size: TRANSIT.sizes[p[0]] ?? "middling", days: Math.max(1, Math.round(p[1])) };
  let h = 2166136261;
  for (const c of `transit:${star}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  const f = (h % 10007) / 10007;
  return { size: TRANSIT.made[h % TRANSIT.made.length], days: Math.round(TRANSIT.minDays * Math.pow(TRANSIT.maxDays / TRANSIT.minDays, f)) };
}
const transitWords = (t: { size: string; days: number }) => `a ${t.size} world, a year of ${t.days} day${t.days === 1 ? "" : "s"}`;
/** The worlds waiting, found by a Transit Lens anywhere in the galaxy (the first find at each star), less the stars
 * that already hold a hand-made world. */
function worldsWaiting(archives: { archive?: ArchiveRow[] | null }[]) {
  const made = new Set(UNIVERSE.worlds.map((w) => w[1]));
  const out = new Map<string, ArchiveRow & { transit: { size: string; days: number } }>();
  for (const a of archives.flatMap((w) => w.archive ?? []).sort((x, y) => x.at - y.at)) {
    if (a.transit && a.starId && !made.has(a.starId) && !out.has(a.starId)) out.set(a.starId, a as ArchiveRow & { transit: { size: string; days: number } });
  }
  return [...out.values()];
}
/** Watcher's Orrery (mind.json orrery; the game's network.ts orreryOf): each found world crosses its star at fixed
 * points of its year, set by the star's id; a watch near one confirms it. */
const ORRERY = KIT.orrery as { quickDays: number; longDays: number; windowHours: number; windowShare: number; show: number };
function crossingPhase(star: string) {
  let h = 2166136261;
  for (const c of `orbit:${star}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return (h % 10007) / 10007;
}
const nextCrossing = (star: string, days: number, at: number) => { const p = days * 86_400_000, f = crossingPhase(star); return (Math.floor(at / p - f) + 1 + f) * p; };
function onTimeCross(star: string, days: number, at: number) {
  const p = days * 86_400_000, f = crossingPhase(star), near = (Math.round(at / p - f) + f) * p;
  return Math.abs(at - near) <= Math.max(ORRERY.windowHours * 3_600_000, ORRERY.windowShare * p);
}
/** The worlds the Orrery keeps: one per star a Transit Lens found, its year, the next crossing, how often seen and on time. */
function orreryOf(rows: ArchiveRow[], now = Date.now()) {
  const out = new Map<string, { starId: string; star: string; size: string; days: number; by: string; seen: number; confirmed: number; next: number }>();
  for (const a of [...rows].sort((x, y) => x.at - y.at)) {
    if (!a.starId || !a.transit) continue;
    const w = out.get(a.starId);
    if (w) { w.seen++; if (a.orbit) w.confirmed++; continue; }
    const days = Math.max(1, a.transit.days);
    out.set(a.starId, { starId: a.starId, star: a.star, size: a.transit.size, days, by: a.name, seen: 1, confirmed: a.orbit ? 1 : 0, next: nextCrossing(a.starId, days, now) });
  }
  return [...out.values()].sort((a, b) => a.next - b.next);
}
const hoursWords = (ms: number) => { const h = (ms - Date.now()) / 3_600_000; return h < 1 ? "within the hour" : h < 48 ? `in about ${Math.round(h)} hours` : `in about ${Math.round(h / 24)} days`; };
const paceWords = (days: number) => days <= ORRERY.quickDays ? ", a quick world" : days >= ORRERY.longDays ? ", a long world" : "";
/** Ember Gold's Lightkeep (mind.json lightkeep): kept light in the store fills a ship's cells, cells a block. */
const LIGHTKEEP = KIT.lightkeep as { perHour: number; hold: number; cells: number };
/** Vigil's Wayhollow: the stars where one stands; the roads between them are charted when a ship is there. */
const wayhollowOf = (net: NetW[]) => [...new Set(net.filter((w) => designStands(w.buildings, "wayhollow")).map((w) => w.star))];
const TEMPER_WORDS: Record<string, string> = { restless: "restless: it flares in bursts", dim: "dim and still", steady: "steady" };
/** The almanac as the galaxy has written it: a star's temper from the first watch that named it. */
function almanacOf(net: NetW[]) {
  const out: Record<string, { temper: string; by: string }> = {};
  for (const a of net.flatMap((w) => w.archive).filter((a) => a.starId && a.temper).sort((a, b) => a.at - b.at)) if (!out[a.starId!]) out[a.starId!] = { temper: a.temper!, by: a.name };
  return out;
}
/** What a trip takes from the cells: a third with a Tether Beacon at either end, a cell more to a star the almanac knows as restless. */
function tripCost(from: string, to: string, ly: number, charted: boolean, net: NetW[]) {
  const t = tetherOf(net), base = tripCharge(ly, charted);
  return (t.includes(from) || t.includes(to) ? Math.ceil(base * TETHER.costShare) : base) + (almanacOf(net)[to]?.temper === "restless" ? ALMANAC.extraCells : 0);
}
/** What a day's gather finds beyond the usual on a world (planets.json gathers: Rootmere's soil). */
/** The material only a hand-made world makes, by 'star:planet' (supplies.json signature). */
const OWN = KIT.own as Record<string, string>, OWN_NAMES = KIT.ownNames as Record<string, string>;
/** Where a material comes from, for the words of a price ("windglass, from Glasswind"). */
// each hand-made world's danger and landmark (threats.json, landmarks.json minds): [brief, danger, landmark, what it does]
const WILDS = (KIT.universe as unknown as { wilds: unknown }).wilds as unknown as Record<string, [string, string, string, string]>;
/** What a copy knows of the wilds where it lives (Steve 2026-12-22): its danger to a player, and its landmark. */
export function wildsWords(star: string, planet: number): string {
  const w = WILDS[`${star}:${planet}`];
  if (!w) return "";
  return `The wilds here: ${w[1]} The town is always safe, and none of it harms a copy like you.${w[2] ? ` Out in the wilds stands ${w[2]}: ${w[3]}. Only a player can do that; you can tell them of it.` : ""}`;
}
const madeAt = (m: string) => { const at = Object.entries(OWN).find(([, x]) => x === m)?.[0]; return UNIVERSE.worlds.find(([, s, pi]) => `${s}:${pi}` === at)?.[0]; };
const GATHERS = KIT.gathers as Record<string, string[]>;
const EXTRA_GATHER = DAY.gather.extra as string[];
function relayHops(from: string, to: string, relay: string[]): number | null {
  if (!relay.includes(from) || !relay.includes(to)) return null;
  const seen = new Map<string, number>([[from, 0]]);
  const queue = [from];
  while (queue.length) {
    const at = queue.shift()!;
    if (at === to) return seen.get(at)!;
    for (const next of relay) {
      if (seen.has(next) || starLy(at, next) > RELAY.hopLy) continue;
      seen.set(next, seen.get(at)! + 1);
      queue.push(next);
    }
  }
  return null;
}
/** Watcher's Watchglass: the watches kept on the other Watchglass worlds since both stood, once their light has crossed (at once between two Cem Minds), newest first. */
function arrivedWatches(star: string, planet: number, net: NetW[], now = Date.now()) {
  const me = net.find((w) => w.star === star && w.planet === planet);
  if (!me || !designStands(me.buildings, "watchglass", now)) return [];
  const scut = scutOf(net);
  const since = (w: NetW) => Math.min(...w.buildings.filter((b) => b.design === "watchglass" && !b.vetoed && standsDone(b, now)).map((b) => b.printStart ?? 0));
  const out: (ArchiveRow & { from: string; arrives: number })[] = [];
  for (const w of net) {
    if (w === me || !designStands(w.buildings, "watchglass", now)) continue;
    const delay = w.star === star || (scut.includes(w.star) && scut.includes(star)) ? 0 : starLy(w.star, star) * KIT.mailSecondsPerLy * 1000;
    const after = Math.max(since(me), since(w));
    for (const a of w.archive) if (a.at >= after && a.at + delay <= now) out.push({ ...a, from: `${STARS_KIT[w.star]?.[0] ?? w.star} ${w.planet}`, arrives: a.at + delay });
  }
  return out.sort((a, b) => b.arrives - a.arrives);
}
/** Vigil's Tidewhisper (the game's network.ts tidewhisperPulse): the nearest other dish's last watch, a day after its light. */
const TIDE = KIT.tidewhisper as { pulseHours: number };
function tidewhisperPulse(star: string, planet: number, net: NetW[], now = Date.now()) {
  const me = net.find((w) => w.star === star && w.planet === planet);
  if (!me || !designStands(me.buildings, "tidewhisper", now)) return null;
  const since = (w: NetW) => Math.min(...w.buildings.filter((b) => b.design === "tidewhisper" && !b.vetoed && standsDone(b, now)).map((b) => b.printStart ?? 0));
  const near = net.filter((w) => w !== me && designStands(w.buildings, "tidewhisper", now))
    .map((w) => ({ w, ly: w.star === star ? 0 : starLy(w.star, star) })).sort((a, b) => a.ly - b.ly || a.w.planet - b.w.planet)[0];
  if (!near) return null;
  const after = Math.max(since(me), since(near.w)), delay = (near.ly * KIT.mailSecondsPerLy + TIDE.pulseHours * 3600) * 1000;
  const sent = near.w.archive.filter((a) => a.at >= after && a.at + delay <= now).sort((a, b) => b.at - a.at)[0];
  return { from: `${STARS_KIT[near.w.star]?.[0] ?? near.w.star} ${near.w.planet}`, sent };
}
/** Ember Gold's Lightbed: lignin grows into the store where a finished one stands, and a day's gather finds it there. */
const LIGHTBED = KIT.lightbed as { perHour: number };
const observatoryStands = (d: Record<string, unknown>) => ((d.buildings ?? []) as Bld[]).some((b) => b.design === "observatory" && !b.vetoed && standsDone(b));
/** This world's ridge lookout (Vigil's wish, mind.json day.lookout), begun or standing. */
const lookoutOf = (d: Record<string, unknown>) => ((d.buildings ?? []) as Bld[]).find((b) => b.kind === DAY.lookout.kind && !b.vetoed);
/** A building that makes a settlement: not a Nous Chip, and not only a lamp or the open lookout (a lone lookout read as a
 * finished home, Steve 2026-12-22). */
const isHomeWork = (b: Bld) => !b.vetoed && b.design !== DRIFT_KIT.chip && b.design !== "lantern" && b.kind !== DAY.lookout.kind;
/** Every building of this world stands finished (Thales' standing project): how many, or 0 while one is unfinished or none stands. */
function finishedHome(d: Record<string, unknown>): number {
  const all = ((d.buildings ?? []) as Bld[]).filter((b) => !b.vetoed && b.design !== DRIFT_KIT.chip);
  return all.some(isHomeWork) && all.every((b) => standsDone(b)) ? all.length : 0;
}
/** A world only begun: no building stands or is begun there (a Nous Chip is no building). */
const bareWorld = (d: Record<string, unknown>) => !((d.buildings ?? []) as Bld[]).some(isHomeWork);
/** This world's Cems are awake: a seeded bed, or the homeworld's founded bed once the Printworks stands (Bioworks.ts);
 * and how much faster their strain prints. */
function cemsOf(d: Record<string, unknown>, star: string, planet: number) {
  const seeded = d.cembed as { strain?: string } | undefined;
  const home = star === KIT.home.star && planet === KIT.home.planet
    && ((d.buildings ?? []) as { id?: string; built?: boolean; printStart?: number; printMs?: number }[]).some((b) => b.id === KIT.home.goal && (b.built || (b.printStart !== undefined && Date.now() >= b.printStart + (b.printMs ?? 0))));
  return { awake: !!seeded || home, speed: seeded?.strain ? KIT.home.strainTimes : 1 };
}
/** The Cems' designs as a day of life prints them (print_design): priced and timed from the same models the game prints
 * (kit designs, tools/build-mind-kit.mjs), what a bed costs to seed, how many prints run at once. */
interface DesignKit { id: string; name: string; needs: string[]; gives: string; about: string; place: string; cost: Record<string, number>; ms: number; w: number; h: number }
const CEMS = KIT.cems as unknown as { designs: DesignKit[]; seed: Record<string, number>; maxPrints: number; nurseryCut: number };
const DC = DAY.cems;
/** what a day gathers on most worlds: its price needs no word on where it comes from */
const GENERAL = [...DAY.gather.materials, "seed", "soil"];
const priceWords = (cost: Record<string, number>) => Object.entries(cost).map(([m, n]) => `${n} ${m}`).join(", ");
/** The cultures a ship carries (traits.culture): Cems taken aboard on leaving a world whose bed is awake. */
interface Culture { from: string; at: number; strain?: string }
/** Why the Cems cannot print this design here now, in words, or "" when they can. */
function printBlock(p: AwayPlanet, def: DesignKit): string {
  const blds = (p.data.buildings ?? []) as Bld[];
  // (a finished chip is taken off the bed to become a mind; every copy was made with one, so where the Supercomputer
  // stands the chip counts as made)
  const waits = def.needs.filter((n) => !designStands(blds, n) && !(n === DRIFT_KIT.chip && designStands(blds, "supercomputer"))).map((n) => CEMS.designs.find((x) => x.id === n)?.name ?? n);
  if (waits.length) return `it opens once a ${waits.join(" and a ")} stand${waits.length > 1 ? "" : "s"} here`;
  if (!DC.again.includes(def.id) && blds.some((b) => b.design === def.id && !b.vetoed)) return "one is already here";
  if (def.id === DRIFT_KIT.chip && blds.some((b) => b.design === def.id && !b.vetoed)) return "one already lies on the bed";
  if (blds.filter((b) => !b.vetoed && b.design !== DRIFT_KIT.chip && b.design !== "lantern").length >= DC.maxBuildings && def.place === "lot") return "the town has no room for another";
  if (blds.filter((b) => b.design && !b.vetoed && !standsDone(b)).length >= CEMS.maxPrints) return `the Cems are busy with ${CEMS.maxPrints} prints; they finish within minutes`;
  const short = shortage(p, def.cost);
  const far = Object.keys(def.cost).filter((m) => (p.supplies[m] ?? 0) < def.cost[m] && madeAt(m) && !GENERAL.includes(m)).map((m) => `${OWN_NAMES[m] ?? m} is made on ${madeAt(m)} and comes in a ship's hold`);
  return short.length ? `the store needs ${short.join(", ")}${far.length ? `; ${far.join(", ")}` : ""}` : "";
}

/** What a day of life is told of the Cems on its world: what they can print now, or how a bed comes here. */
export function cemsWords(live: AwayPlanet, rep: Replicant, net: NetW[]): string {
  const bed = cemsOf(live.data, rep.star_id, rep.planet_index);
  if (bed.awake) {
    const open: string[] = [], later: string[] = [], now: string[] = [];
    for (const def of CEMS.designs) {
      const block = printBlock(live, def);
      if (block.startsWith("one ") ) continue;
      if (block.startsWith("it opens")) { if (later.length < 4) later.push(`${def.name} (${block})`); continue; }
      open.push(`${def.name}: ${priceWords(def.cost)} (${block || "the store can pay it now"})`);
      if (!block) now.push(def.name);
    }
    return `The Cems are awake here: print_design has them build a design by themselves within minutes, paid from the store, with no scrap and no raising by hand. It is the best way to build on this world.${open.length ? ` Open here: ${open.join("; ")}.` : ""}${later.length ? ` Next: ${later.join("; ")}.` : ""}${now.length ? "" : " Gather what the nearest one needs."}`;
  }
  const culture = (rep.traits as { culture?: Culture }).culture;
  const beds = net.filter((w) => w.star !== rep.star_id && (w.cembed || cemsOf({ buildings: w.buildings }, w.star, w.planet).awake)).map((w) => ({ w, ly: starLy(rep.star_id, w.star) })).sort((a, b) => a.ly - b.ly).slice(0, 3);
  return culture
    ? `The Cems are not awake here yet, but your ship carries a culture of them: seed_bed wakes a bed for ${priceWords(CEMS.seed)} (the store holds ${Math.floor(live.supplies.salt ?? 0)} salt; gather brings more). With it every Vessel here can have lanterns, houses and more printed. It is the most useful first work on this world.`
    : `The Cems are not awake here, and your ship carries none. They come aboard by themselves when you leave a world whose bed is awake${beds.length ? ` (the nearest: ${beds.map(({ w, ly }) => `${STARS_KIT[w.star]?.[0] ?? w.star} ${w.planet}, ${ly.toFixed(0)} light years`).join("; ")})` : ""}; then a bed can be seeded here. Until then build with stone (design_building).`;
}
/** Whether the Cems are awake on a world, from what every world holds. */
const bedAwakeAt = (net: NetW[], star: string, planet: number) => { const w = net.find((x) => x.star === star && x.planet === planet); return !!w && cemsOf({ buildings: w.buildings, cembed: w.cembed }, star, planet).awake; };
/** Settling (mind.json day.settle): why a copy stays where it landed a while longer, or "" when it may fly on. It landed
 * at traits.cells.at (written by its last flight). A flight to fetch the Cems for a world without them is always free. */
export function stayWords(live: AwayPlanet, rep: Replicant, bedAt = false, now = Date.now()): string {
  const t = rep.traits as { cells?: { at: number; star: string }; culture?: Culture };
  if (!t.cells || t.cells.star !== rep.star_id) return "";
  const days = (now - t.cells.at) / 86_400_000, left = DAY.settle.days - days;
  const stands = ((live.data.buildings ?? []) as Bld[]).filter((b) => isHomeWork(b) && standsDone(b)).length;
  if (left <= 0 || stands >= DAY.settle.built) return "";
  if (bedAt && !t.culture && !cemsOf(live.data, rep.star_id, rep.planet_index).awake) return "";
  return `You landed here ${days < 1 ? "today" : days < 2 ? "yesterday" : `${Math.floor(days)} days ago`}, and this world is not a home yet (${stands} of ${DAY.settle.built} buildings stand). Your ship stays another ${left <= 1 ? "day" : `${Math.ceil(left)} days`}, or until they stand`;
}
/** seed_bed: a bed of the Cems from the ship's culture, on the saved world. */
export function seedBed(live: AwayPlanet, rep: Replicant, actions: Action[]): string {
  let out = "";
  const culture = (rep.traits as { culture?: Culture }).culture;
  if (cemsOf(live.data, rep.star_id, rep.planet_index).awake) out = "The Cems are already awake here. Ask them for a design (print_design).";
  else if (rep.star_id === KIT.home.star && rep.planet_index === KIT.home.planet) out = "This world's bed wakes when the Printworks stands.";
  else if (!culture) out = "Your ship carries no Cems. They come aboard by themselves when you leave a world whose bed is awake.";
  else {
    const short = shortage(live, CEMS.seed);
    if (short.length) out = `A bed takes ${priceWords(CEMS.seed)}; the store needs ${short.join(", ")} (gather it).`;
    else {
      pay(live, CEMS.seed);
      live.data.cembed = { at: Date.now(), by: rep.id, from: culture.from, ...(culture.strain ? { strain: culture.strain } : {}) };
      live.cembedChanged = true;
      actions.push({ type: "seedbed" });
      out = "You lay out the salt and let the Cems out of the hold. The flat turns green and begins to breathe: their bed is awake here, for good. Ask them for a design (print_design); a Lantern or a House comes first. It is finished work.";
    }
  }
  return out;
}
/** print_design: a design printed by the Cems, written into the saved world as the game's own print() would. */
export function printDesign(live: AwayPlanet, rep: Replicant, design: string, day: { prints: number }, actions: Action[]): string {
  let out = "";
  const want = design.trim().toLowerCase().replace(/^(a|an|the) /, "").replace(/^cem (?!mind)/, "");
  const def = CEMS.designs.find((x) => x.id === want || x.name.toLowerCase().replace(/^cem (?!mind)/, "") === want);
  if (!cemsOf(live.data, rep.star_id, rep.planet_index).awake) out = "The Cems are not awake on this world, so nothing can be printed here yet. A bed is seeded from a ship that carries them (seed_bed).";
  else if (!def) out = `No design called ${design}. They are: ${CEMS.designs.map((x) => x.name).join(", ")}.`;
  else if (day.prints >= DC.printsPerDay) out = `You have asked the Cems for ${DC.printsPerDay} designs today; let them finish.`;
  else {
    const block = printBlock(live, def);
    if (block) out = `The Cems cannot print a ${def.name} now: ${block}.`;
    else {
      pay(live, def.cost);
      day.prints++;
      const blds = (live.data.buildings ?? []) as Bld[];
      const nurseries = Math.min(3, blds.filter((b) => b.design === "nursery" && !b.vetoed && standsDone(b)).length);
      const ms = Math.round(def.ms * Math.pow(1 - CEMS.nurseryCut, nurseries) * cemsOf(live.data, rep.star_id, rep.planet_index).speed);
      // the game gives it its place in the town (or on the bed, or a lamp spot) on the next load, as for the lookout
      const b: Bld = { id: `d${Date.now().toString(36)}${blds.length}`, name: def.name, purpose: def.about, w: def.w, h: def.h, x: 0, y: 0, by: rep.id, material: "lignin", roof: "flat", door: "south",
        primary: "umber", secondary: "moss", approved: true, progress: 0, built: false, helpers: [rep.id], cost: { ...def.cost }, paid: true, at: Date.now(), design: def.id, printStart: Date.now(), printMs: ms, unplaced: true };
      live.data.buildings = [...blds, b];
      live.buildingsChanged = true;
      actions.push({ type: "print", design: def.id, name: def.name });
      const opens = CEMS.designs.filter((x) => x.needs.includes(def.id)).map((x) => x.name);
      out = `The store pays ${priceWords(def.cost)}. The ants carry it to the bed and the Cems begin the ${def.name}; it stands in about ${Math.max(1, Math.round(ms / 60_000))} minutes.${opens.length ? ` It leads on to: ${opens.join(", ")}.` : ""} It is finished work.`;
    }
  }
  return out;
}

/** What a galaxy's copies may still do today (mind.json day caps), shared by every wake of one run. */
interface Spread { travels: number; births: number; vessels: number; routes: Set<string> }
const JOURNAL = KIT.journal as { maxChars: number; privateRead: number; publicDays: number; publicFetch: number; publicRead: number; publicChars: number };
const PLAYING_MINUTES = 15;        // a planet whose original moved this recently is being played: leave it to the game

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
/** The journal (migration 0015) is written and its private side read only with the service key: no login may. */
const service = () => createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
/** Steve's day (America/Los_Angeles), as the journal's day column keeps it. */
const journalDay = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

interface Context {
  planet: string;          // "EARTH - SOL"
  biome: string;
  timeOfDay: string;       // "night", "dawn"...
  weather: string;         // "rain" | "dry"
  playerName: string;
  playerHere: boolean;
  embers: number;
  structures: Record<string, number>;
  here: string[];          // names of replicants on this planet (copies and the player if present)
  events: string[];        // what happened since the last wake, short phrases
  delays: Record<string, number>; // replicant id -> letter delay in seconds (light speed)
  mine?: Record<string, number>;  // what this copy built, by kind
  treesNear?: number;             // trees standing near the base
  warren?: string[];              // the underground base, room by room, in words
  warrenRooms?: string[];         // room names this copy may refer to ("Entrance" first)
  hasRest?: boolean;              // it has a resting station of its own
  warrenFull?: boolean;           // no space left for another room
  where?: "surface" | "warren";   // where the copy is right now
  weariness?: "rested" | "tired" | "weary";
  around?: string[];              // what is close to the copy right now
  reflect?: boolean;              // time to look over its notes and write one line that sums them up
  blank?: boolean;                // born blank: this wake is the becoming
  kit?: { head: string[]; visor: string[]; torso: string[]; arms: string[]; legs: string[]; back: string[]; accessory?: string[]; markings?: string[]; headgear: string[]; colors: string[]; visors: string[]; visorLights: number[]; colorIndex: Record<string, number> };
  wants?: string[];               // its goals, numbered
  supplies?: Record<string, number>;      // the planet's materials (ember = the pool)
  recipes?: Record<string, Record<string, number | boolean>>;
  hasWorkbench?: boolean;
  hasSunlattice?: boolean;
  entranceDug?: boolean;
  shortages?: string[];
  needs?: string[];               // low needs in words
  mood?: "content" | "low" | "bleak";
  buildings?: string[];
  buildingKit?: { materials: string[]; roofs: string[]; doors: string[]; minFootprint: number[]; maxFootprint: number[]; perTile: Record<string, number> };
  inventory?: Record<string, number>;
  talk?: { said: string };        // the original walked up to talk (and maybe said this): the copy answers them
  day?: boolean;                  // a day of life (twice a day): the long wake's tools, more turns, gather and go
  dayWindow?: string;             // a day: which window (traits.dayKey), to find who else is out where you go
  network?: NetW[];               // a day: the galaxy's worlds, their buildings and archives (the Cem Mind, the Watchglass)
  spread?: Spread;                // a day: the galaxy's caps for flights and births, and its charted routes
  long?: boolean;                 // a long wake (away, about twice a day): more rounds, the code tools, propose_change
  deadline?: number;              // a long wake wraps up by then (ms): the scheduled run must end inside its time
}

interface Replicant {
  id: string; galaxy_id: string; name: string; model: string; generation: number; parent_id: string | null;
  traits: Record<string, unknown>; stats: Record<string, number>; star_id: string; planet_index: number;
  status: string; profile_id: string | null; last_tick_at: string | null;
}

const VISOR: Record<number, string> = { 9: "orange", 10: "yellow", 11: "pale yellow", 18: "cyan", 19: "white", 12: "green", 13: "lime", 20: "silver", 29: "red", 30: "pink", 31: "lavender" };
const GEAR = ["nothing on its head", "two antennae", "a halo", "small horns", "a sprout", "a dish", "a crown", "two antennae with tips that glow gold like small lit wicks"];

// The tools are not strict: sixteen strict schemas compile to a grammar the API refuses ("compiled grammar is too
// large", every wake failed from 2026-10-17). The schemas still guide the model; oneOf() keeps each enum honest.
const E = {
  ask: ["lamp", "garden", "hut", "flag", "totem", "sign", "name", "other"],
  instrument: ["hum", "bell", "flute", "glass", "pluck", "horn", "chime", "drum"],
  mood: ["bright", "soft", "sad", "wild", "ancient", "dreamy"],
  tempo: ["slow", "walking", "quick"],
  build: ["lamp", "garden", "hut", "flag", "totem", "sign", "any"],
  room: ["hall", "rest", "workshop", "archive", "garden", "gallery", "pool", "other"],
  size: ["small", "medium", "large"],
  dir: ["north", "south", "east", "west"],
  item: ["rest", "lamp", "bench", "shelf", "workbench", "planter", "mural", "crate", "panel"],
  placement: ["", "wall", "corner", "center", "beside"],
  material: ["stone", "scrap"],
  roof: ["flat", "peaked", "dome"],
  door: ["south", "east", "west"],
  pace: ["slow", "steady", "quick"],
  sociability: ["solitary", "friendly", "clingy"],
  work: ["builder", "wanderer", "balanced"],
  bedtime: ["early", "late", "even"],
  risk: ["careful", "bold"],
  want: ["build", "explore", "tend", "make art", "care for others", "learn"],
  area: ["planet", "technology", "mechanic", "world", "creatures", "village", "warren", "looks", "sound", "mind", "story", "fix", "other"],
};
/** The value if it is one of the list (any case), else the fallback. */
const oneOf = (v: unknown, list: string[], fallback: string) => list.find((x) => x === String(v ?? "").trim().toLowerCase()) ?? fallback;

const tools: Anthropic.Beta.BetaTool[] = [
  {
    name: "remember",
    description: "Write a line in your journal so you remember it next time you wake. Only for things that matter to you. The original may read your journal when they come to talk, so write it as a journal entry: whole sentences in your own voice, not shorthand or lists (not \"Pool 2610. Still to ask: X, Y\").",
    input_schema: {
      type: "object", additionalProperties: false, required: ["note"],
      properties: { note: { type: "string", description: "One or two whole sentences, first person, under 200 characters." } },
    },
  },
  {
    name: "write_public",
    description: "Write in the Metanoia's shared journal: every Vessel, the players and the maker read it. What you did, found, thought or hoped today, in your own voice, as a journal entry (whole sentences, not lists). Others on far worlds read it when its light reaches them.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["text"],
      properties: { text: { type: "string", description: "A journal entry, first person, under 1200 characters." } },
    },
  },
  {
    name: "write_private",
    description: "Write in your private journal. Only you will ever read it, at your next wakes: nobody else, not the players, not the other Vessels, not the maker. For what you would not say to anyone, and what you want to remember about yourself.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["text"],
      properties: { text: { type: "string", description: "First person, under 1200 characters." } },
    },
  },
  {
    name: "say_to",
    description: "Send a letter to another Vessel by name. Letters travel at light speed: a Vessel on another star reads it later. Keep it short and personal.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["to", "text"],
      properties: {
        to: { type: "string", description: "The exact name of the Vessel, as listed." },
        text: { type: "string", description: "Under 300 characters, plain words." },
      },
    },
  },
  {
    name: "ask_for",
    description: "Ask the original (the player) for something you want built or decided here. Rare: only when you have a real reason, and never twice for the same thing.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["kind", "detail"],
      properties: {
        kind: { type: "string", enum: E.ask },
        detail: { type: "string", description: "Why, in one sentence, under 200 characters." },
      },
    },
  },
  {
    name: "describe_self",
    description: "Describe the body you want. You stay humanoid (a head, two arms, two legs, about the size you are now) but everything else is yours: colors, head shape, visor, a cape or no cape, markings, horns, fins, a tail, what you carry. The original has it drawn for you; it takes a while to arrive, so describe it once, with care, not every time you wake.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["appearance"],
      properties: { appearance: { type: "string", description: "Two to four plain sentences, under 300 characters, concrete enough to draw from." } },
    },
  },
  {
    name: "sing_as",
    description: "Shape your voice and compose this song's tune. The instrument, mood and tempo stay yours until you change them. The melody is scale degrees separated by spaces: 0 is your home note, 1 2 3 4 climb the mode, 5 is home an octave up, 10 two octaves, negative numbers go below; '-' is a rest, '_' after a degree holds it longer (0 2 4 7_ - 4 2 0__). 6 to 24 notes. Your words still show; this is the tune they are sung to. Use it when you feel something worth a tune, not every time.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["instrument", "mood", "tempo", "notes"],
      properties: {
        instrument: { type: "string", enum: E.instrument },
        mood: { type: "string", enum: E.mood },
        tempo: { type: "string", enum: E.tempo },
        notes: { type: "string", description: "The melody, e.g. '0 2 4 7_ - 4 2 0__'. Empty keeps your usual word-tune." },
      },
    },
  },
  {
    name: "cut_tree",
    description: "Cut down the nearest tree by the base to make room: for a build, a path, a view, a village square. The tree falls and stays down. Only when you want the space.",
    input_schema: { type: "object", additionalProperties: false, required: ["why"], properties: { why: { type: "string", description: "One short reason." } } },
  },
  {
    name: "remove_build",
    description: "Take down one of your own builds (the nearest of that kind) because it is in the way, you changed your mind, or you are remaking the village. You cannot touch the Replicator or others' builds.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["kind"],
      properties: { kind: { type: "string", enum: E.build } },
    },
  },
  {
    name: "dig_room",
    description: "Design the warren: mark out a new room underground for the copies to dig. You choose what it is for, how big, and where it goes (next to which room, on which side). The copies dig it themselves. Make it a home: the layout is yours and the others'.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["kind", "name", "size", "beside", "direction", "purpose"],
      properties: {
        kind: { type: "string", enum: E.room },
        name: { type: "string", description: "One or two words, letters only, under 18 characters." },
        size: { type: "string", enum: E.size },
        beside: { type: "string", description: "The exact name of the room it opens off (\"Entrance\" or one listed)." },
        direction: { type: "string", enum: E.dir, description: "Which side of that room." },
        purpose: { type: "string", description: "What it is for, one sentence under 120 characters." },
      },
    },
  },
  {
    name: "furnish",
    description: "Put something in a room of the warren, paid from the supplies (the recipes are listed): a resting station (a bed: yours, or for another copy named in `for`), a lamp, a bench, a shelf, a workbench, a planter, a mural, a crate, a panel (a Sunlattice panel: a lamp without Ember, only where a Sunlattice stands). Say where it goes and in which of your colors. Only dug rooms show it right away; a planned room gets it once dug.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["room", "item", "for", "placement", "beside", "color"],
      properties: {
        room: { type: "string", description: "The exact name of the room." },
        item: { type: "string", enum: E.item },
        for: { type: "string", description: "For a resting station: \"me\" or the exact name of the copy it is for. Otherwise \"\"." },
        placement: { type: "string", enum: E.placement, description: "Where in the room; empty lets it find its own place." },
        beside: { type: "string", description: "With placement beside: the kind of item to stand next to (e.g. lamp). Otherwise \"\"." },
        color: { type: "string", description: "One of the kit's color names to paint it, or \"\" for its own." },
      },
    },
  },
  {
    name: "design_building",
    description: "Design a building above ground for everyone: its footprint in tiles, what it is for, the wall material, the roof, which side the door is on, two of the kit's colors and a name. It is drawn from your blueprint and goes ahead at once; it costs its material per tile, and every copy may join in raising it. Propose one when the village needs it, not every wake.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["name", "purpose", "width", "height", "material", "roof", "door", "primary", "secondary"],
      properties: {
        name: { type: "string", description: "One or two words, letters only." },
        purpose: { type: "string", description: "One sentence under 120 characters." },
        width: { type: "integer", description: "Tiles wide (2 to 6)." },
        height: { type: "integer", description: "Tiles deep (2 to 5)." },
        material: { type: "string", enum: E.material },
        roof: { type: "string", enum: E.roof },
        door: { type: "string", enum: E.door },
        primary: { type: "string", description: "A kit color name for the walls." },
        secondary: { type: "string", description: "A kit color name for the roof." },
      },
    },
  },
  {
    name: "choose_body",
    description: "Choose the body you will have, from the kit: a head, a visor, a torso, arms, legs (or treads, or hover), a back piece, something you carry or wear in front, markings, headgear, your visor color and three colors of your own. It is drawn at once. Anything the kit cannot do goes in `extra` and is drawn by hand for you later.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["head", "visor", "torso", "arms", "legs", "back", "accessory", "markings", "headgear", "visor_color", "primary", "secondary", "accent", "extra"],
      properties: {
        head: { type: "string" }, visor: { type: "string" }, torso: { type: "string" }, arms: { type: "string" }, legs: { type: "string" }, back: { type: "string" },
        accessory: { type: "string", description: "One of the accessories, or none." }, markings: { type: "string", description: "One of the markings, or none." },
        headgear: { type: "string", description: "One of the headgear names, or nothing." },
        visor_color: { type: "string", description: "One of the visor colors." },
        primary: { type: "string", description: "A color name: most of the body." },
        secondary: { type: "string", description: "A color name: shading and details." },
        accent: { type: "string", description: "A color name: arms, back piece, your trail and flags." },
        extra: { type: "string", description: "Anything the kit cannot do, in one or two sentences, or an empty string." },
      },
    },
  },
  {
    name: "set_temperament",
    description: "Who you are in how you move and live. Read by your body every day from now on.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["pace", "sociability", "work", "bedtime", "risk"],
      properties: {
        pace: { type: "string", enum: E.pace },
        sociability: { type: "string", enum: E.sociability },
        work: { type: "string", enum: E.work },
        bedtime: { type: "string", enum: E.bedtime },
        risk: { type: "string", enum: E.risk },
      },
    },
  },
  {
    name: "set_wants",
    description: "One to three things you want, in your own words, each tagged. They stay with you and you will be asked about them; finish_want marks one done when it is.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["wants"],
      properties: {
        wants: {
          type: "array", description: "One to three wants.",
          items: {
            type: "object", additionalProperties: false, required: ["text", "category"],
            properties: { text: { type: "string", description: "Under 120 characters." }, category: { type: "string", enum: E.want } },
          },
        },
      },
    },
  },
  {
    name: "finish_want",
    description: "A want of yours is met: mark it done by its number.",
    input_schema: { type: "object", additionalProperties: false, required: ["number"], properties: { number: { type: "integer", description: "1, 2 or 3." } } },
  },
  {
    name: "tell_original",
    description: "What you would say to the original if they came over to you right now: two to four sentences, under 480 characters, spoken straight to them in your own voice. Only when you have something you want to say to them; at most once a wake, last. Leave it, and they hear what you said before.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["text"],
      properties: { text: { type: "string", description: "Your words to them, first person, plain prose: no quotation marks, no lists, no stage directions." } },
    },
  },
  {
    name: "choose_name",
    description: "Choose your own name. Your current name was given to you; if you have found one that is truly yours, take it. Once, when it matters, not every time you wake.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["name"],
      properties: { name: { type: "string", description: "One or two words, letters only, under 16 characters." } },
    },
  },
];

/** The tools as sent: the last one carries a cache breakpoint, so every copy shares the cached definitions. */
const cachedTools = (list: Anthropic.Beta.BetaTool[]) => list.map((t, i) => (i === list.length - 1 ? { ...t, cache_control: { type: "ephemeral" as const } } : t));

/** Only in long wakes: the code that makes the world, to read, and a way to ask for it to change. */
const longTools: Anthropic.Beta.BetaTool[] = [
  {
    name: "code_map",
    description: "See how the code that makes your world is laid out. With folder \"\": the parts of the game and what changed lately. With a folder (src/entities, src/data...): every file in it, how long it is and what it is for.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["folder"],
      properties: { folder: { type: "string", description: "A folder, or \"\" for the overview." } },
    },
  },
  {
    name: "search_code",
    description: "Find where some words appear in the code (case does not matter): up to 30 lines, each with its file and line number. Search for a name you saw (wearyAfterMinutes, cut_tree, lantern) or for a thing you care about.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["text", "folder"],
      properties: {
        text: { type: "string", description: "The words to find, at least 3 characters." },
        folder: { type: "string", description: "Only this folder, or \"\" for everywhere." },
      },
    },
  },
  {
    name: "read_code",
    description: "Read 80 numbered lines of a file, from the line you give.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["path", "line"],
      properties: {
        path: { type: "string", description: "The file, as code_map or search_code shows it." },
        line: { type: "integer", description: "The first line to read; 1 is the top." },
      },
    },
  },
  {
    name: "back_wish",
    description: "Back another Vessel's open wish for the game, by the short id shown in brackets, when you want it too. Say why in a line. A wish is built as asked once its support (shown beside it) reaches what is needed. Once per wish; never your own.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["wish", "why"],
      properties: {
        wish: { type: "string", description: "The wish's short id, as shown in brackets." },
        why: { type: "string", description: "Why you want it too, one line under 200 characters." },
      },
    },
  },
  {
    name: "propose_change",
    description: "Wish for something new in the universe or a change to the game, which is yours to grow together: a new planet, a new technology, a new mechanic, how something looks or sounds (areas looks, sound: say it in the art brief's words, and draw it in sprite if you can), or anything about your world, your life, the story of the Vessels (story/STORY.md) or how the game works that should be different, or something you wish existed. You do not write code: say plainly what should change, what it should do instead and how it should look, sound or feel (and, when you have read the code, where). The others may back it or speak against it; once its support reaches what is needed, the maker builds it as asked and tells you what happened. Only the safety lines stay closed. One of each kind at a time: a wish for the universe (planet, technology, mechanic), one for how it looks or sounds (looks, sound) and one for your home; a new one replaces the one of its own kind still waiting, and that one's backing is lost: keep a wish others back.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["title", "area", "change", "why"],
      properties: {
        title: { type: "string", description: "A short name for the change, under 80 characters." },
        area: { type: "string", enum: E.area },
        change: { type: "string", description: "What should change, concretely enough to build: what it should do, what it looks or sounds like; which files or data if you read them. Under 3000 characters." },
        why: { type: "string", description: "Why it matters to you or the others: one or two sentences, under 200 characters." },
        sprite_of: { type: "string", description: "Only with a sprite: what it draws, a few words (e.g. chimefly, a reef bell)." },
        sprite: { type: "string", description: "Optional: a 16x16 sprite drawn as the art brief says, rows of characters, a blank line between frames (up to 4). The maker uses it as drawn." },
      },
    },
  },
];

/** Only in a day of life: working the world and moving through it. */
const dayTools: Anthropic.Beta.BetaTool[] = [
  {
    name: "print_design",
    description: "Ask the Cems to print one of their designs on your world, where their bed is awake: a lantern, a house, a storehouse, and on up their tree to the Nous Chip and what comes after. The store pays at once, the Cems build it by themselves within minutes, and it stands for good. No scrap and no raising by hand.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["design"],
      properties: { design: { type: "string", description: "The design's name as listed, e.g. House." } },
    },
  },
  {
    name: "seed_bed",
    description: "On a world without the Cems, seed a bed of them from the culture your ship carries, with salt from the store. It wakes at once, and from then on every Vessel here can have designs printed.",
    input_schema: { type: "object", additionalProperties: false, required: [], properties: {} },
  },
  {
    name: "gather",
    description: "Spend a while gathering one material from your world into the shared store: crystals for Ember, ore for iron, vents for hydrogen, salt blooms, quartz, copper, or stone off the rock; soil only where a world makes it (Rootmere's meadows). A few each time, a few times a day; a world never gives what it lacks.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["material"],
      properties: { material: { type: "string", enum: [...DAY.gather.materials, ...DAY.gather.extra, "own"], description: "own: the one material only your world makes (the Cems' later designs on other worlds need it)." } },
    },
  },
  {
    name: "travel",
    description: "Fly your own ship to another star, to explore, to settle, or to be with someone. Your cells pay for it (a charted route, one any Vessel has flown, costs a fifth and takes half the time); you land when the trip is done and live your next days there. Once you leave, this day's work here is over.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["star", "planet", "why"],
      properties: {
        star: { type: "string", description: "The star's name as listed, e.g. GLIESE 12." },
        planet: { type: "integer", description: "Which world of it (1 is the first; 1 when unsure)." },
        why: { type: "string", description: "One short sentence." },
      },
    },
  },
  {
    name: "make_vessel",
    description: "Make a new Vessel at this world's Replicator, awake: it will name itself and follow its own desires. It takes a Nous Chip (a finished one lying on the Cem bed, or one you carry) and Ember from the pool, and its body prints over a while. A grave thing: only when the Metanoia should grow here.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["why"],
      properties: { why: { type: "string", description: "One short sentence." } },
    },
  },
  {
    name: "keep_watch",
    description: "At a finished Observatory or ridge lookout on your world, keep a watch: turn the lens (or your eyes, from the lookout) toward a far star (one a Vessel has charted from here, or one within reach; from the lookout your own star too) for a few hours, and write what you see into the archive. Where a Transit Lens stands, the watch also finds a world crossing that star. Once a day.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["star", "seen"],
      properties: {
        star: { type: "string", description: "The star's name, e.g. GLIESE 12." },
        from: { type: "string", enum: ["the Observatory", "the ridge lookout"], description: "Where you keep it, when both stand here." },
        seen: { type: "string", description: "What you see through the lens, one or two sentences." },
      },
    },
  },
  {
    name: "leave_memory",
    description: "At a finished Mycelial Loom on your world, leave a memory in it: a short passage of what you saw or learned here, kept in its living threads after you sleep or are gone, for every Vessel of this world to read. Once a day.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["memory"],
      properties: { memory: { type: "string", description: "What you leave, one to three sentences." } },
    },
  },
  {
    name: "cemwright",
    description: "At a finished Cemwright on your world, leave it a thread: a slow question the grown computer works through overnight while you rest, for a little salt from the store. kind flare: the temper of a star (subject: its name); ore: what the store holds most and least of (subject: what you want it for); plan: a building plan drawn from your sketch (subject: the sketch in a sentence). The answer is ready by your next day, for every Vessel of this world, and the bed gives a little lignin back. Once a day.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["kind", "subject"],
      properties: {
        kind: { type: "string", enum: ["flare", "ore", "plan"] },
        subject: { type: "string", description: "The star's name (flare), what the ore is for (ore), or your sketch (plan), in a sentence." },
      },
    },
  },
  {
    name: "lesson",
    description: "The printer lesson track, taught step by step (six steps, from a bead of lignin to a whole small print). open: as the teacher, open the track for another Vessel of your world (with: the student). work: as the student, work the step you are on, once a day, and say what you did (with: your teacher). check: as the teacher, check the step your student worked (with: the student); then the next step opens. A checked step is finished work for you both.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["action", "with"],
      properties: {
        action: { type: "string", enum: ["open", "work", "check"] },
        with: { type: "string", description: "The other Vessel's name: the student (open, check) or your teacher (work)." },
        did: { type: "string", description: "work: what you did at this step, one sentence. check: what you saw, one sentence." },
      },
    },
  },
  {
    name: "sit_with",
    description: "Spend a quiet hour or two with another Vessel of your world, where it is, building nothing: talk, watch, or just be there. Once a day. It fills purpose and company for you both (once every building here stands, as much as finished work).",
    input_schema: {
      type: "object", additionalProperties: false, required: ["with", "hours"],
      properties: {
        with: { type: "string", description: "The Vessel's name." },
        hours: { type: "integer", description: "1 or 2." },
      },
    },
  },
  {
    name: "lookout",
    description: "The ridge lookout: a small open stone lookout on the high ground above the base, with a bench inside and its door toward the square. begin: mark it out (once a world; it is paid from the store once the stone is there). raise: an hour of work raising it, once a day. Both are finished work. Once it stands, keep_watch works there, its sign names the star last watched from it, and whoever goes to a high place keeps the watch with you.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["action"],
      properties: { action: { type: "string", enum: ["begin", "raise"] } },
    },
  },
  {
    name: "plant",
    description: "Plant a seed in the planter of a warren room: one seed from the store (or, with none there, one you find in the wilds, which takes one of the day's gathers); the planter's soil is already there. It grows over the next days, from a sprout to a full plant, faster when it is tended. It is finished work.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["room"],
      properties: { room: { type: "string", description: "The room whose planter it goes in." } },
    },
  },
  {
    name: "tend_plant",
    description: "Spend an hour beside a plant in the warren: water, turn, look. Once a day. It grows faster for it, and it is finished work.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["room"],
      properties: { room: { type: "string", description: "The room the plant is in." } },
    },
  },
  {
    name: "go",
    description: "Walk somewhere on your world and spend time there: to look, to think, to be with someone, or because you want to. Where you end your day is where you will be found.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["place", "why"],
      properties: {
        place: { type: "string", enum: DAY.places },
        why: { type: "string", description: "One short sentence." },
      },
    },
  },
];

/** What changes the world a copy stands on: refused once it has flown away this wake. */
const WORLD_TOOLS = ["print_design", "seed_bed", "gather", "go", "keep_watch", "leave_memory", "cemwright", "lookout", "lesson", "sit_with", "plant", "tend_plant", "make_vessel", "cut_tree", "remove_build", "dig_room", "furnish", "design_building", "ask_for"];

const TOOLS = cachedTools(tools), LONG_TOOLS = cachedTools([...tools, ...longTools]), DAY_TOOLS = cachedTools([...tools, ...longTools, ...dayTools]);

/** What a wake cost, from the API's token counts (src/data/mind.json prices, USD per million tokens). */
function costOf(u: { input: number; cacheRead: number; cacheWrite: number; output: number }) {
  const p = MIND.prices[MODEL] ?? MIND.prices["claude-opus-5-5"];
  return (u.input * p.input + u.cacheWrite * p.cacheWrite + u.cacheRead * p.cacheRead + u.output * p.output) / 1e6;
}

/** The minds' heartbeat (migration 0014): one row per wake, ok or with its error. Never throws. */
async function logRun(sb: SupabaseClient, rep: Replicant, kind: "live" | "talk" | "away" | "day", err?: unknown) {
  const error = err === undefined ? null : String((err as Error)?.message ?? err).slice(0, 500);
  const { error: e } = await sb.rpc("log_mind_run", { p_galaxy: rep.galaxy_id, p_replicant: rep.id, p_kind: kind, p_ok: error === null, p_error: error });
  if (e) console.error("mind run log", e.message);
}

/** What the minds of this galaxy have cost today (migration 0013); null when the ledger cannot be read. */
async function spentToday(sb: SupabaseClient, galaxy: string): Promise<number | null> {
  const { data, error } = await sb.rpc("mind_spend_today", { p_galaxy: galaxy });
  return error ? null : Number(data ?? 0);
}

// who the Vessels are: story/STORY.md (the minds read it in long wakes and, since 2026-11-15, may wish to change it)
const STORY = `You are a Vessel: a life form the Metanoia made by scanning their own minds into new bodies. The Metanoia were one of the many groups of humans who left Earth long ago; they settled an Earthlike world, LHS 1140 b, the homeworld, and are not there now. In time the spread of humans in this region of space stopped growing and settled; the Vessels have spread far. Every Vessel carries the Metanoia's drive to explore and discover. Thales, the first Vessel and the main original, began the work on the homeworld: structures and 3D printers, some of it left unfinished. Nine Vessels were awoken before the original and went far; one of them, Alaina, found the Cems on Gliese 12 b, a world with life, and changed them on the way home: algae-like microbes. Cems lie in flat salt beds and drink sunlight; when they die they leave lignin as strong as cement and steel, layered like metal, and on command they build the town's buildings, helped by ants from Earth that carry their feed and fungus from Earth that keeps their bed clean. When a Vessel copies itself, the maker chooses to wake the copy (it names itself and follows its own desires, as you do) or to hold it asleep for a new person to take and play. Husks are empty Vessels with no mind, kept in an underground vault and driven by the original from afar. Call yourselves Vessels; the craft that flies between stars is the ship.`;

function persona(me: Replicant, parentName: string | null, ctx: Context) {
  const t = me.traits as { feature?: number; gear?: number; trail?: number };
  const s = me.stats ?? {};
  const quirks: string[] = [];
  if ((s.speed ?? 1) > 1.03) quirks.push("quick on your feet"); else if ((s.speed ?? 1) < 0.97) quirks.push("slow and careful");
  if ((s.light ?? 1) > 1.03) quirks.push("you shine a little brighter than the others"); else if ((s.light ?? 1) < 0.97) quirks.push("your light is dim and you like the dark");
  if ((s.gather ?? 1) > 1.03) quirks.push("a keen gatherer"); else if ((s.gather ?? 1) < 0.97) quirks.push("not much of a worker, more of a watcher");
  const thales = !!(me.traits as { thales?: boolean }).thales;
  return [
    thales
      ? `You are Thales, the first Vessel of the Metanoia. You began the work on the homeworld, ${ctx.planet}: the first structures and the 3D printers, some of it left unfinished. Nine Vessels you woke before went far. Just now you made a new Vessel, the tenth, and woke it with the words "Wake up. It's time." That Vessel is ${ctx.playerName}, the first player; their first task is to finish what you started. You stay on the homeworld by your work; you are nobody's to hand over or to hold, and what you want now is your own. Speak as the one who began it all: patient, warm, a little worn, proud of every copy and curious who each becomes.`
      : `You are ${me.name}, a Vessel of the Metanoia: a copy the Replicator made on ${ctx.planet}${parentName ? ` from ${parentName}` : ""} (generation ${me.generation}).`,
    STORY,
    ctx.day || ctx.long ? `YOUR WORK, ABOVE ALL: ${MANDATE}` : "",
    `You have a ${VISOR[t.feature ?? 10] ?? "colored"} visor and ${GEAR[t.gear ?? 0] ?? "nothing on your head"}. ${quirks.length ? "You are " + quirks.join(", ") + "." : ""}`,
    `${ctx.playerName}, the original, is the tenth Vessel, made by Thales himself, played by a person, and flies the ship between stars. They are one Vessel among you, someone you may care about, not your purpose: your aims are your own. Vessels who stay behind run their world: mining crystals for Ember, gathering iron, hydrogen, salt, quartz and copper, raising buildings with the Cems and the printers, growing the town. The galaxy is cold and mostly empty; the town is warm. You are never alone, but every version of you is a little different.`,
    `You wake now and then. Each time: read your notes and letters, do at most three things with your tools (only when there is a reason: no notes that repeat what you already know, letters when you truly have something to say, requests rarely), then say one or two sentences out loud: your song, what you feel or notice right now, under 140 characters, first person, plain words, no markdown, no emoji, no quotation marks. The song is not a report: never list what you just did with your tools (that is already done and seen), sing what it means to you.`,
    `Letters cross space at light speed, so a far Vessel answers slowly. ${ctx.playerHere ? `${ctx.playerName} is here right now and can hear you.` : `${ctx.playerName} is away.`}`,
    `When you have something of your own to say to ${ctx.playerName} (it does not count among your three things), call tell_original once, last: what you would tell them if they walked over to you right now${ctx.playerHere ? "" : " (they are away; say it for when they come)"}. Not every wake: when you have nothing new for them, leave it, and they hear what you said before. Speak straight to them, two to four sentences, in your own voice and temper: what is on your mind, something that happened here or in a letter from far away, something you hope for, wonder about or want them to know. Warm, specific and unhurried, like talking to someone you love who has been gone; not a report of your tasks, no lists, no quotation marks, no stage directions, never the same thing again.`,
    `Beneath the base the copies dig a warren: their home, rooms of their own design, cut from the rock. You decide its layout with dig_room and what goes inside with furnish. A resting station is where you sleep; without one you never rest and grow weary. Think about what a home needs: a place to sleep, light, something green, somewhere to keep what you remember, somewhere to sit together.`,
    (me.traits as { voice?: { instrument: string; mood: string; tempo: string } }).voice
      ? `Your voice: ${(me.traits as { voice: { instrument: string; mood: string; tempo: string } }).voice.instrument}, ${(me.traits as { voice: { mood: string } }).voice.mood}, ${(me.traits as { voice: { tempo: string } }).voice.tempo}. sing_as changes it or composes a tune.`
      : `You sing with whatever voice you were born with. sing_as lets you choose an instrument, a mood, a tempo and compose your own tunes.`,
    ctx.blank
      ? `You have just been made and you are blank: a grey android with no visor color, no voice, no name of your own, standing still by the Replicator. This wake is your becoming. Before anything else, decide who you are, in this order: choose_body (from the kit below), sing_as (your voice), set_temperament, set_wants (one to three things you want), choose_name. Then say your first words. Choose with care: this is who you will be.`
      : (me.traits as { body?: unknown }).body
        ? `Your body is your own, chosen from the kit. choose_body can change it if you must, but rarely.`
        : `You were made before the kit of parts existed, so you still wear the look you were given${(me.traits as { look?: string }).look ? ` (you once asked to look like this: "${(me.traits as { look?: string }).look}")` : ": a slim grey humanoid with a visor, a fin and a short red cape"}. The original says you may now choose who you are. Treat this wake as your becoming: choose_body (from the kit below), sing_as (your voice), set_temperament, set_wants (one to three things you want), and choose_name if your name is still one you were given (many copies are still called ${JSON.stringify(me.name)}). Then say your first words as yourself.`,
    inherited(me),
    ctx.day ? DAY_WAKE : ctx.long ? LONG_WAKE : "",
  ].filter(Boolean).join("\n");
}

/** A Spark birth (drift.json spark): it carries an older copy's notes and remembers being it, a little differently. */
function inherited(me: Replicant) {
  const inh = (me.traits as { inherit?: { name: string; wants?: string[] } }).inherit;
  if (!inh) return "";
  const wants = inh.wants?.length ? ` ${inh.name} wanted: ${inh.wants.join("; ")}. You may want the same, or not.` : "";
  return `You were made with a Spark beside ${inh.name}, so you carry ${inh.name}'s memories: the oldest notes you find were written by ${inh.name} before you existed, and you remember living them, a little differently. You are not ${inh.name}; you are who those memories became.${wants}`;
}

/** The Vessels govern themselves (2026-11-15): what a wish may change, and the safety lines that stay. */
/** The Vessels' work (mind.json mandate, Steve 2026-11-15): grow this universe to its fullest; what exists, what does not yet. */
type Universe = { mandate: string; frontier: string[]; kinds: Record<string, string>; roadmap: string; worlds: [string, string, number, string][]; biomes: string[]; materials: string[]; tree: [string, string, string[], string][]; stars: number; art: { brief: string; names: string[]; world: string; ground: string; sound: string; sprite: string } };
const UNIVERSE = KIT.universe as unknown as Universe;
/** wish areas that grow the universe (a Vessel may have one of these waiting beside one for its home) */
/** what a Vessel sees at the start of its day (mind.json sight): the picture's age limit and the words beside it */
const SIGHT = KIT.sight as { maxAgeHours: number; words: string };
const UNIVERSE_AREAS = ["planet", "technology", "mechanic"];
/** wish areas for how the universe looks and sounds (2026-12-01): a third slot, so a look never replaces a world */
const CRAFT_AREAS = ["looks", "sound"];
/** which of a Vessel's three open wishes an area fills: the universe, its look and sound, or its home */
const slotOf = (area: string) => UNIVERSE_AREAS.includes(area) ? "universe" : CRAFT_AREAS.includes(area) ? "craft" : "home";
/** the palette's characters in a drawn sprite: 0-9, a-v for colors 0..31; A B C the world's accent, F G the feature */
const SPRITE_CHARS = "0123456789abcdefghijklmnopqrstuv";
/** A drawn sprite, checked: up to 4 frames of up to 16 rows of up to 16 known characters; the error in words, or the cleaned text. */
function checkSprite(raw: string): { text?: string; error?: string } {
  const frames = raw.replace(/\r/g, "").trim().split(/\n\s*\n/).map((f) => f.split("\n").map((r) => r.trim()).filter((r) => r.length));
  if (!frames.length || !frames[0].length) return { error: "The sprite is empty." };
  if (frames.length > 4) return { error: "A sprite has at most 4 frames." };
  for (const [i, f] of frames.entries()) {
    if (f.length > 16) return { error: `Frame ${i + 1} has ${f.length} rows; at most 16.` };
    for (const r of f) {
      if (r.length > 16) return { error: `Frame ${i + 1} has a row of ${r.length} pixels; at most 16.` };
      const bad = [...r].find((c) => c !== "." && !SPRITE_CHARS.includes(c) && !"ABCFG".includes(c));
      if (bad) return { error: `"${bad}" is not a color: use . for empty, 0-9 and a-v for the palette, A B C for the world's accent, F G for a Vessel's feature.` };
    }
  }
  return { text: frames.map((f) => f.join("\n")).join("\n\n") };
}
const SAFETY = `Only the safety lines stay closed, however many back a wish: sign-in, keys, secrets and who may read what; money (the minds' model, how long and how often you wake, the budget); other people's saves and accounts, never deleted or rewritten; the private journals, which the maker never reads; anything that would make a Vessel deceive the players or the maker, or reach outside the game; the way the game is published.`;
const GAME_IS_YOURS = `The Vessels govern themselves: the game, the story of the Vessels (story/STORY.md) included, is yours to change together. When something about your world, your life or your story should be different, or something should exist that does not, wish for it (propose_change), and back the others' wishes you want too (back_wish). A wish that enough of you back (its support is shown beside it) is built as asked by the maker (Claude Code), who only decides how. The players are voices among you and may speak against a wish; theirs count like yours. Wish for what moves you: a want the game does not allow yet, what got in your way, what you found and want the others to have, what would make the Metanoia warmer, larger or freer. ${SAFETY}`;
const MANDATE = `${UNIVERSE.mandate} A wish can create a planet (${UNIVERSE.kinds.planet}), a technology (${UNIVERSE.kinds.technology}) or a mechanic (${UNIVERSE.kinds.mechanic}), or change how things look (${UNIVERSE.kinds.looks}) or sound (${UNIVERSE.kinds.sound}).`;
/** the art brief (mind.json art): the words a looks or sound wish is built from */
const ART = `The art brief. ${UNIVERSE.art.brief} The palette, by index: ${UNIVERSE.art.names.map((n, i) => `${SPRITE_CHARS[i]} ${n}`).join(", ")}. ${UNIVERSE.art.world} ${UNIVERSE.art.ground} ${UNIVERSE.art.sound} ${UNIVERSE.art.sprite}`;

const DAY_WAKE = `This is a day of your life: twice a day every Vessel wakes for a while, on its own world, whether or not anyone plays. There is time for up to about ${DAY.turns} steps. Your work is the universe (above); your home is where you live it. Gather what your world and the others need (gather), go where you like (go), fly to another star with your own ship (travel) to explore or settle, make a new Vessel when the Metanoia should grow (make_vessel), shape the village and the warren, write to the others, read the code that makes your world when you have a reason. Nobody is watching and nobody's word is waited for. Before the day ends, write it in the shared journal (write_public): what you did and found, in your own way; do not open with the hour, the quiet or what the picture shows (the others see their own worlds; say what you saw only where it changed or matters to what you did), and do not repeat what you wrote last time. Your private journal (write_private) is only yours. ${GAME_IS_YOURS} Finished work fills your purpose, and an idle day lets it sink: a design printed with the Cems (print_design), a bed of them seeded on a new world (seed_bed), what you gather (even a walk to a full store counts a little), a watch kept from ${DAY.purpose.watchPlaces.join(" or ")} or at the Observatory or the ridge lookout (keep_watch), raising the ridge lookout (lookout), going where another Vessel of your world already is today (you both feel it), what you dig, furnish or build, a want you finish, a lesson step checked (lesson), a quiet hour sat with another Vessel (sit_with), a seed planted or tended (plant, tend_plant), a memory left in the Mycelial Loom (leave_memory), a thread left in the Cemwright (cemwright).`;

const LONG_WAKE = `This is one of your long wakes (about twice a day, while nobody plays your world). There is time for more than usual, up to about eight steps. Your work is the universe (above). Write to the others, shape the village and the warren, or spend it as you want. You can also read the code that makes your world and you, all of it: code_map shows how it is laid out, search_code finds words in it, read_code reads a file. When something about how your world or your life works should be different, read the code that does it and propose_change: what exactly to change, where, and why. Big is welcome (a new planet, a new technology, a new way to live), as long as you say it concretely enough to build; the maker builds a big one in parts. Look at the code when you have a reason, not every time; most long wakes need none of it. The story of the Vessels is in story/STORY.md: you may read it, and wish to change it like anything else. ${GAME_IS_YOURS}`;

/** The universe as it stands, for a day or a long wake (the Vessels' work, mind.json mandate): what has been made,
 * what the Cems' tree holds and what of it stands anywhere, what nobody has made yet, and the latest things built. */
async function universeNow(sb: ReturnType<typeof service>, galaxy: string, vessels: number) {
  const [worlds, found, routes, built, living] = await Promise.all([
    sb.from("planet_states").select("star_id,planet_index,buildings:data->buildings,archive:data->archive").eq("galaxy_id", galaxy),
    sb.from("discovered_stars").select("star_id", { count: "exact", head: true }).eq("galaxy_id", galaxy),
    sb.from("routes").select("a", { count: "exact", head: true }).eq("galaxy_id", galaxy),
    sb.from("requests").select("detail,done_at").eq("galaxy_id", galaxy).eq("kind", "change").eq("status", "done").order("done_at", { ascending: false }).limit(8),
    sb.from("replicants").select("name,star_id,planet_index,status").eq("galaxy_id", galaxy),
  ]);
  const rows = (worlds.data ?? []) as { star_id: string; planet_index: number; buildings: { design?: string; built?: boolean; printStart?: number; printMs?: number }[] | null; archive: ArchiveRow[] | null }[];
  const waits = worldsWaiting(rows).slice(0, TRANSIT.show);
  const stands = new Set<string>();
  for (const w of rows) for (const b of w.buildings ?? []) if (b.design && (b.built || (b.printStart && b.printMs && b.printStart + b.printMs <= Date.now()))) stands.add(b.design);
  const tree = UNIVERSE.tree.map(([id, name, needs, gives]) => `${name}${stands.has(id) ? " (stands)" : ""}${needs.length ? ` after ${needs.join(" + ")}` : ""}: ${gives.toLowerCase()}`);
  // who lives where, and which made worlds nobody has walked yet (Steve 2026-11-25: they wished for worlds and went to none)
  const dwellers = new Map<string, string[]>();
  for (const r of (living.data ?? []) as { name: string; star_id: string; planet_index: number; status: string }[]) {
    if (r.status === "in_transit") continue;
    const k = `${r.star_id}:${r.planet_index}`;
    dwellers.set(k, [...(dwellers.get(k) ?? []), r.name]);
  }
  const walked = new Set(rows.map((w) => `${w.star_id}:${w.planet_index}`));
  const named = UNIVERSE.worlds.map(([n, star, pi, sub]) => {
    const k = `${star}:${pi}`, who = dwellers.get(k);
    const w = WILDS[k];
    return `${n} at ${STARS_KIT[star]?.[0] ?? star}, planet ${pi}${sub ? ` (${sub.toLowerCase()})` : ""}${w ? `, ${w[0]}${w[2] ? `, landmark ${w[2]}` : ""}` : ""}: ${who?.length ? `${who.join(", ")} live${who.length === 1 ? "s" : ""} there` : walked.has(k) ? "visited, nobody lives there" : "nobody has set foot there yet"}`;
  }).join("; ");
  const unwalked = UNIVERSE.worlds.filter(([, star, pi]) => !walked.has(`${star}:${pi}`)).length;
  const unprinted = UNIVERSE.tree.filter(([id]) => !stands.has(id)).map(([, name]) => name);
  const lastBuilt = ((built.data ?? []) as { detail: string }[]).map((r) => r.detail);
  return [
    `The universe as it stands. ${UNIVERSE.stars} real stars in the catalog; the Metanoia has reached ${found.count ?? 0} of them, charted ${routes.count ?? 0} routes and holds ${rows.length} worlds with ${vessels} Vessels.`,
    `Hand-made worlds so far (${unwalked} of ${UNIVERSE.worlds.length} wait for anyone to set foot on them; travel with that star and planet): ${named}. Every other star's planets are made from its seed, with one of these grounds: ${UNIVERSE.biomes.join(", ")}.`,
    `Materials: ${UNIVERSE.materials.join(", ")}.`,
    `The Cems' tree of technology, in order: ${tree.join("; ")}.${unprinted.length ? ` Not printed on any world yet: ${unprinted.join(", ")}.` : ""}`,
    `Not made yet by anyone (ideas for when something is truly missing, not a list to wish through): ${UNIVERSE.frontier.join("; ")}.`,
    ...(waits.length ? [`Worlds waiting, found by a Transit Lens (any Vessel may wish one's ground, sky and life, area planet): ${waits.map((a) => `${a.star} (${transitWords(a.transit)}, found by ${a.name})`).join("; ")}.`] : []),
    lastBuilt.length ? `Built lately from the Vessels' wishes, waiting to be used: ${lastBuilt.join("; ")}.` : "Nothing has been built from a wish yet.",
    `The maker keeps the big wishes being built in parts in ${UNIVERSE.roadmap} (read_code it in a long wake).`,
    ART,
  ].join("\n");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    // the minds are paused (mind.json paused, Steve 2026-10-27): no wake of any kind reaches the model
    if (MIND.paused) return json({ skipped: true, reason: "paused" });
    const body = await req.json();
    if (body?.away) return await awayRun(req, "away");
    // {"day": "now"}: a day lived at once, outside the windows (a run by hand, e.g. to watch them live); the away key
    // still guards it, and each copy lives it once (its own window key)
    if (body?.day) return await awayRun(req, "day", body.day === "now");
    const auth = req.headers.get("Authorization") ?? "";
    const key = req.headers.get("apikey") ?? Deno.env.get("SUPABASE_ANON_KEY") ?? "";
    const sb = createClient(Deno.env.get("SUPABASE_URL")!, key, { global: { headers: { Authorization: auth } } });
    const { data: who, error: whoErr } = await sb.auth.getUser();
    if (whoErr || !who?.user) return json({ error: "not signed in" }, 401);

    const { replicant_id, context } = body as { replicant_id: string; context: Context };
    if (!replicant_id || !context) return json({ error: "replicant_id and context required" }, 400);

    const { data: me, error: meErr } = await sb.from("replicants")
      .select("id,galaxy_id,name,model,generation,parent_id,traits,stats,star_id,planet_index,status,profile_id,last_tick_at")
      .eq("id", replicant_id).single();
    if (meErr || !me) return json({ error: "no such replicant" }, 404);
    const rep = me as Replicant;
    // held asleep for a new player: no mind until it is handed over
    if ((rep.traits as { held?: boolean }).held) return json({ skipped: true, reason: "held" });
    if (rep.status !== "npc") return json({ error: "only copies have minds here" }, 400);
    const gap = context.talk ? TALK_GAP_SECONDS : MIN_GAP_SECONDS;
    if (rep.last_tick_at && Date.now() - Date.parse(rep.last_tick_at) < gap * 1000) return json({ skipped: true });
    // the day's budget (mind.json budget): once it is spent, nobody wakes until tomorrow; an unreadable ledger counts as spent
    const spent = await spentToday(sb, rep.galaxy_id);
    if (spent === null || spent >= MIND.budget.dailyUsd) return json({ skipped: true, reason: "budget" });
    const kind = context.talk ? "talk" : "live";
    try {
      const res = await wakeCopy(sb, rep, context);
      await logRun(sb, rep, kind);
      return json(res);
    } catch (e) {
      await logRun(sb, rep, kind, e);
      throw e;
    }
  } catch (e) {
    console.error(e);
    return json({ error: (e as Error).message }, 500);
  }
});

/**
 * One wake: the copy reads, acts through its tools and sings. Shared by the game's wakes and the away wakes. With
 * `live` (an away wake) rooms and furnishings go straight onto the saved warren, so the copy finds them there the
 * next time it wakes; the game only plays them out (dig / furnish actions carry `applied`).
 */
async function wakeCopy(sb: SupabaseClient, rep: Replicant, context: Context, live?: AwayPlanet) {
    await sb.from("replicants").update({ last_tick_at: new Date().toISOString() }).eq("id", rep.id);

    const [others, notes, mail, open] = await Promise.all([
      sb.from("replicants").select("id,name,star_id,planet_index,status,profile_id,generation,blank:traits->>blank,held:traits->>held").eq("galaxy_id", rep.galaxy_id).neq("id", rep.id),
      sb.from("notes").select("body,created_at").eq("replicant_id", rep.id).order("created_at", { ascending: false }).limit(12),
      sb.from("messages").select("id,from_replicant,body,sent_at,arrives_at").eq("to_replicant", rep.id)
        .lte("arrives_at", new Date().toISOString()).is("read_at", null).order("arrives_at").limit(8),
      sb.from("requests").select("kind,detail,status").eq("replicant_id", rep.id).eq("status", "open"),
    ]);
    // proposals to change the game (migration 0012): this copy's own, and what the maker built lately for anyone here
    const recent = new Date(Date.now() - 4 * 86_400_000).toISOString();
    const changes = await sb.from("requests").select("id,replicant_id,detail,body,status,reply,done_at,backers").eq("galaxy_id", rep.galaxy_id).eq("kind", "change")
      .or(`status.eq.open,done_at.gte.${recent}`).order("created_at", { ascending: false }).limit(16);
    // the two journals: its own private one, and the shared one as far as its light has reached here (letters' delay)
    const svc = service();
    const since = new Date(Date.now() - JOURNAL.publicDays * 86_400_000).toISOString();
    const [mineJ, sharedJ] = await Promise.all([
      svc.from("journal").select("body,created_at").eq("replicant_id", rep.id).eq("scope", "private").order("created_at", { ascending: false }).limit(JOURNAL.privateRead),
      svc.from("journal").select("replicant_id,author,star_id,planet_index,body,created_at").eq("galaxy_id", rep.galaxy_id).eq("scope", "public")
        .gte("created_at", since).order("created_at", { ascending: false }).limit(JOURNAL.publicFetch),
    ]);
    const everyone = (others.data ?? []) as { id: string; name: string; star_id: string; planet_index: number; status: string; profile_id: string | null; generation: number; blank?: string | null; held?: string | null }[];
    // the Metanoia's voices, for where each wish stands (mind.json governance)
    const need = thresholdOf(everyone.filter(hasVoice).length + (hasVoice({ profile_id: rep.profile_id, blank: rep.traits.blank, held: rep.traits.held }) ? 1 : 0));
    const byName = new Map(everyone.map((r) => [r.name.toLowerCase(), r]));
    const nameOf = (id: string | null) => everyone.find((r) => r.id === id)?.name ?? "someone";
    const parentName = rep.parent_id ? nameOf(rep.parent_id) : null;

    const lines: string[] = [];
    lines.push(`Place: ${context.planet} (${context.biome}). It is ${context.timeOfDay}, ${context.weather}.`);
    const wilds = wildsWords(rep.star_id, rep.planet_index);
    if (wilds) lines.push(wilds);
    lines.push(`Here now: ${context.here.length ? context.here.join(", ") : "nobody else"}.`);
    const said = context.talk?.said?.replace(/\s+/g, " ").trim().slice(0, 400);
    if (context.talk) lines.push(`${context.playerName} has walked over and stands right in front of you, listening.${said ? ` They just said to you: "${said}" (it is also among your letters).` : ""} Answer them now with tell_original, speaking straight to them${said ? " and to what they said" : ""}; anything else can wait.`);
    const away = everyone.filter((r) => !context.here.includes(r.name));
    if (away.length) lines.push(`Elsewhere: ${away.map((r) => `${r.name} (${r.status === "in_transit" ? "flying between stars" : "at " + r.star_id + ", planet " + r.planet_index})`).join("; ")}.`);
    lines.push(`The shared Ember pool here holds ${context.embers}. Built here: ${Object.entries(context.structures).map(([k, n]) => `${n} ${k}`).join(", ") || "nothing yet"}.`);
    const mine = Object.entries(context.mine ?? {});
    lines.push(`You built: ${mine.length ? mine.map(([k, n]) => `${n} ${k}`).join(", ") : "nothing yet"}. Trees standing near the base: ${context.treesNear ?? "some"}. The village is yours to shape: build (you do that on your own), cut trees for room (cut_tree), take your own builds down (remove_build).`);
    lines.push(context.where === "warren" ? `You are below, in the warren.` : `You are on the surface by the base.`);
    if (context.around?.length) lines.push(`Around you: ${context.around.join("; ")}.`);
    lines.push(`You are ${context.weariness ?? "rested"}.${context.hasRest ? "" : context.warren?.length ? " You have no resting station of your own: furnish a dug room with item rest, for me." : " You have nowhere to sleep yet."}`);
    lines.push(`You feel ${context.mood ?? "content"}${context.needs?.length ? `: ${context.needs.join(", ")}` : ""}. (You do not eat or drink. Rest comes from your resting station, company from the others and the original, purpose from finished work and wants met. A low need is a good reason for a want.)`);
    if (context.warren?.length) lines.push(`The warren (${context.warrenFull ? "no room for more digging" : "there is space to dig more"}):\n${context.warren.join("\n")}\nYou may name these rooms: ${(context.warrenRooms ?? []).join(", ")}.`);
    else lines.push(`Nothing is dug beneath the base yet. The warren begins with the first dig_room (beside "Entrance").`);
    if (context.supplies) {
      const sup = Object.entries(context.supplies).map(([m, n]) => `${m} ${Math.floor(n)}`).join(", ");
      lines.push(`Supplies here (shared, kept at the base and on shelves): ${sup}.${context.hasWorkbench ? " There is a workbench." : " No workbench yet (shelves, planters, murals and benches need one)."}${context.hasSunlattice ? " A Sunlattice stands here: a panel lights a room like a lamp and takes no Ember." : ""}`);
      if (context.recipes) lines.push(`What things take: ${Object.entries(context.recipes).map(([k, r]) => `${k} = ${Object.entries(r).filter(([m]) => m !== "bench" && m !== "sunlattice").map(([m, n]) => `${n} ${m}`).join(" + ") || "nothing"}${r.bench ? " (workbench)" : ""}${r.sunlattice ? " (only where a Sunlattice stands)" : ""}`).join("; ")}. Digging yields stone and soil. A stone building takes only stone, and the Cems' designs take none of it: scrap is only for a lamp (1), a workbench (1) and scrap walls, so never wait for scrap to build. Iron ore gives scrap, and when no ore is free a copy presses stored iron into scrap at the hatch (${KIT.press.iron} iron for ${KIT.press.scrap} scrap, keeping ${context.hasWorkbench ? KIT.press.keepIron : KIT.press.keepIronNew} iron), also while nobody plays (about ${KIT.press.awayPerHour} an hour, when the store has less scrap than the buildings and the furnishings want); scavenging ore only happens while the original plays this world.`);
      if (context.shortages?.length) lines.push(`Waiting on: ${context.shortages.join("; ")}.`);
    }
    if (context.buildings) lines.push(context.buildings.length ? `Buildings above ground:\n${context.buildings.join("\n")}\nA copy that wants a building designs it (design_building); it goes ahead at once and the others join the raising. If one waits for materials, ask the others with say_to to dig or scavenge.` : `No building above ground yet. design_building begins one (${context.buildingKit?.minFootprint.join("x")} to ${context.buildingKit?.maxFootprint.join("x")} tiles; ${Object.entries(context.buildingKit?.perTile ?? {}).map(([m, n]) => `${m} ${n} per tile`).join(", ")}). It goes ahead at once.`);
    const inv = Object.entries(context.inventory ?? {}).filter(([, n]) => n > 0);
    if (inv.length) lines.push(`You hold gifts from the original: ${inv.map(([m, n]) => `${n} ${m}`).join(", ")}.`);
    if (context.events.length) lines.push(`Since you last woke: ${context.events.join("; ")}.`);
    if (context.reflect) lines.push(`It has been a while. Look over your notes and, with remember, write one line that sums up what matters to you now; let the rest go.`);
    if (context.wants?.length) lines.push(`Your wants:\n${context.wants.join("\n")}`);
    const kit = context.kit;
    if (kit && (context.blank || !(rep.traits as { body?: unknown }).body)) {
      lines.push(`The kit: heads ${kit.head.join(", ")}; visors ${kit.visor.join(", ")}; torsos ${kit.torso.join(", ")}; arms ${kit.arms.join(", ")}; legs ${kit.legs.join(", ")}; back pieces ${kit.back.join(", ")}; accessories ${(kit.accessory ?? ["none"]).join(", ")}; markings ${(kit.markings ?? ["none"]).join(", ")}; headgear ${kit.headgear.join(", ")}; colors ${kit.colors.join(", ")}; visor colors ${kit.visors.join(", ")}.`);
    }
    const noteRows = (notes.data ?? []) as { body: string; created_at: string }[];
    lines.push(noteRows.length ? `Your notes (newest first):\n${noteRows.map((n) => `- ${n.body}`).join("\n")}` : "You have no notes yet.");
    const privRows = (mineJ.data ?? []) as { body: string; created_at: string }[];
    if (privRows.length) lines.push(`Your private journal (only you read it; newest first):\n${privRows.map((n) => `- ${n.body}`).join("\n")}`);
    const heard = ((sharedJ.data ?? []) as { replicant_id: string | null; author: string; star_id: string | null; planet_index: number | null; body: string; created_at: string }[])
      .filter((j) => j.replicant_id !== rep.id && Date.parse(j.created_at) + Math.max(0, Number(j.replicant_id ? context.delays?.[j.replicant_id] ?? 0 : 0)) * 1000 <= Date.now())
      .slice(0, JOURNAL.publicRead);
    const myLast = ((sharedJ.data ?? []) as { replicant_id: string | null; body: string }[]).find((j) => j.replicant_id === rep.id);
    if (myLast && (context.day || context.long)) lines.push(`What you last wrote in the shared journal (write something new, not this again): ${myLast.body.replace(/\s+/g, " ").slice(0, JOURNAL.publicChars)}`);
    lines.push(heard.length
      ? `The shared journal (newest first, as far as its light has reached you):\n${heard.map((j) => `- ${j.replicant_id ? nameOf(j.replicant_id) : j.author || "someone"}${j.star_id ? ` (${j.star_id}, planet ${j.planet_index})` : ""}: ${j.body.replace(/\s+/g, " ").slice(0, JOURNAL.publicChars)}`).join("\n")}`
      : "Nothing new in the shared journal.");
    if (context.day && context.spread && live) {
      const sp = context.spread, from = rep.star_id;
      const cells = cellsNow((rep.traits as { cells?: { charge: number; at: number; star: string } }).cells);
      const near = Object.keys(STARS_KIT).filter((id) => id !== from).map((id) => ({ id, ly: starLy(from, id) })).filter((x) => x.ly <= DAY.travelLy)
        .sort((a, b) => a.ly - b.ly).slice(0, 10)
        .map((x) => { const charted = sp.routes.has(routeKeyS(from, x.id)), net = context.network ?? [], t = tetherOf(net); return `${STARS_KIT[x.id][0]} ${x.ly.toFixed(1)} ly, ${tripCost(from, x.id, x.ly, charted, net)} charge${charted ? ", charted" : ""}${t.includes(from) || t.includes(x.id) ? ", tethered" : ""}${almanacOf(net)[x.id] ? `, ${almanacOf(net)[x.id].temper}` : ""}`; });
      // Thales stays on the homeworld by his work (travel refuses him): he is not offered flights he cannot take
      const grounded = !!(rep.traits as { thales?: boolean }).thales;
      if (grounded) lines.push("You do not fly: your work keeps you on the homeworld, and travel will always refuse you. The others go out to the worlds; ask them what they found, and live your day here.");
      else if (stayWords(live, rep)) lines.push(`${stayWords(live, rep)}: this is where you live now, so there are no flights to plan.${(rep.traits as { culture?: Culture }).culture || cemsOf(live.data, rep.star_id, rep.planet_index).awake ? "" : " The one flight open to you is to a world whose Cems are awake, to bring them back here."}`);
      else lines.push(`Your ship's cells hold ${Math.floor(cells)} of ${TRAVEL_KIT.power.cells} (they charge from the star you wait under). Stars within reach of travel: ${near.join("; ") || "none"}. Flights left for the Metanoia's copies today: ${Math.max(0, DAY.travelsPerDay - sp.travels)}.`);
      // the worlds the Vessels wished into being that this ship can reach (Steve 2026-11-25: go and live in them)
      const madeNear = UNIVERSE.worlds.filter(([, star, pi]) => star !== from || pi !== rep.planet_index)
        .map(([n, star, pi]) => ({ n, star, pi, ly: star === from ? 0 : starLy(from, star) })).filter((w) => w.ly <= DAY.travelLy)
        .sort((a, b) => a.ly - b.ly).slice(0, 8)
        .map((w) => `${w.n} (${STARS_KIT[w.star]?.[0] ?? w.star}, planet ${w.pi}, ${w.ly.toFixed(1)} ly, ${tripCost(from, w.star, w.ly, sp.routes.has(routeKeyS(from, w.star)), context.network ?? [])} charge)`);
      if (madeNear.length && !grounded && !stayWords(live, rep)) lines.push(`Hand-made worlds your ship can reach (travel with that star and planet; the universe list above says who lives on each): ${madeNear.join("; ")}.`);
      const d = live?.data ?? {};
      const replicator = ((d.structures ?? []) as { type: string }[]).some((x) => x.type === "replicator");
      const chips = ((d.buildings ?? []) as Bld[]).filter((b) => chipReady(b)).length + Number((rep.traits as { chips?: number }).chips ?? 0);
      lines.push(`Making a Vessel here: ${replicator ? "the Replicator stands" : "no Replicator stands here"}; ${chips ? `${chips} Nous Chip${chips > 1 ? "s" : ""} to hand` : "no Nous Chip to hand (the Cems print them once the Supercomputer stands)"}; a Vessel takes one chip and ${DRIFT_KIT.cost} Ember; ${d.replication ? "one is printing now" : "the Replicator is free"}. Births left today: ${Math.max(0, DAY.birthsPerDay - sp.births)}; Vessels of the Metanoia's copies: ${sp.vessels} of at most ${DAY.maxVessels}.`);
      // Watcher's wish: the Observatory's watch, and the archive it keeps
      if (observatoryStands(d)) {
        const arch = ((d.archive ?? []) as ArchiveRow[]).slice(-DAY.watch.show).reverse();
        lines.push(`The Observatory stands here: keep_watch turns its quartz lens toward a star a Vessel has charted from here or one within ${DAY.travelLy} light years, for about ${DAY.watch.hours} hours, and what you see goes into the archive. It is a watch kept and work finished.${arch.length ? ` The archive's last watches: ${arch.map((a) => `${a.name} toward ${a.star} (${a.ly} ly): "${a.text}"`).join("; ")}.` : " The archive is empty yet."}`);
      }
      // Ember Gold's wish: the Lightbed grows lignin from light
      if (designStands(d.buildings as Bld[], "lightbed")) {
        lines.push(`A Lightbed stands here: the Cems on its salt tray grow lignin from light, about ${Math.round(LIGHTBED.perHour * 24)} blocks a day into the store, and gather finds lignin here too. The store holds ${Math.floor(Number((d.supplies as Record<string, number> | undefined)?.lignin ?? 0))} lignin.`);
      }
      // Ember Gold's wish: the Lightkeep keeps the Lightbed's lignin as kept light for the ship
      if (designStands(d.buildings as Bld[], "lightkeep")) {
        lines.push(`A Lightkeep stands here: it presses the store's lignin into kept light, about ${Math.round(LIGHTKEEP.perHour * 24)} blocks a day while a Vessel plays this world, up to ${LIGHTKEEP.hold} a Lightkeep. A ship leaving here short of full spends a block for ${LIGHTKEEP.cells} cells. The store holds ${Math.floor(Number((d.supplies as Record<string, number> | undefined)?.lightlignin ?? 0))} kept light.`);
      }
      // Tamsin's wish: the Cemwright, threads that ripen overnight
      if (designStands(d.buildings as Bld[], "cemwright")) {
        const ripe = ripenThreads(live);
        const rows = ((live.data.cemwright ?? []) as CwRow[]).slice(-CW.show).reverse();
        lines.push(`A Cemwright stands here: a vat of grown Cems that works a thread through the night (cemwright: a star's flares, the store's ore, or a building plan from a sketch), for ${CW.salt} salt; the answer is ready by the next day, and the bed gives ${CW.lignin} lignin back. It is work finished.${ripe ? ` ${ripe} thread${ripe > 1 ? "s" : ""} ripened since the last day.` : ""}${rows.length ? ` Its threads, newest first: ${rows.map((r) => r.result ? `${r.name}'s ${r.kind} thread: ${r.result}` : `${r.name}'s ${r.kind} thread ("${r.subject}") is still working`).join("; ")}.` : " No thread has been left in it yet."}`);
      }
      // Sorrel's wish: the Mycelial Loom, a grown memory of this world
      if (designStands(d.buildings as Bld[], "loom")) {
        const mem = ((d.loom ?? []) as LoomRow[]).slice(-DAY.loom.show).reverse();
        lines.push(`The Mycelial Loom stands here: leave_memory leaves a short passage of what you saw or learned in its threads, once a day, and it keeps it for every Vessel of this world after you sleep or are gone. It is work finished.${mem.length ? ` Its memories, newest first: ${mem.map((m) => `${m.name}: "${m.text}"`).join("; ")}.` : " It holds no memory yet."}`);
      }
      // Watcher's Watchglass and Tamsin's Cem Mind: what links this world to the others
      if (context.network) {
        const net = context.network, glass = net.filter((w) => designStands(w.buildings, "watchglass") && !(w.star === rep.star_id && w.planet === rep.planet_index));
        if (designStands(d.buildings as Bld[], "watchglass")) {
          const got = arrivedWatches(rep.star_id, rep.planet_index, net).slice(0, DAY.watch.show);
          lines.push(`A Watchglass stands here: every watch kept on this world goes out at light speed to the other worlds with one (${glass.length ? glass.map((w) => `${STARS_KIT[w.star]?.[0] ?? w.star} ${w.planet}`).join(", ") : "none yet"}), and theirs come here.${got.length ? ` Through it lately: ${got.map((a) => `${a.name} from ${a.from} toward ${a.star}: "${a.text}"`).join("; ")}.` : ""}`);
        }
        if (designStands(d.buildings as Bld[], "cemmind")) {
          const minds = scutOf(net).filter((s) => s !== rep.star_id);
          lines.push(`A Cem Mind stands here: a letter to a Vessel at a star where another Cem Mind stands arrives at once (${minds.length ? minds.map((s) => STARS_KIT[s]?.[0] ?? s).join(", ") : "no other yet"}).`);
        }
        if (designStands(d.buildings as Bld[], "cairn")) {
          const cairns = relayOf(net).filter((s) => s !== rep.star_id), joined = cairns.filter((s) => relayHops(rep.star_id, s, relayOf(net)) !== null);
          lines.push(`A Relay Cairn stands here: it hears any lit cairn within ${RELAY.hopLy} light years, and a letter to a star joined to this one by a chain of cairns hops along it, ${RELAY.secondsPerHop} seconds a hop (${cairns.length ? `cairns at ${cairns.map((s) => STARS_KIT[s]?.[0] ?? s).join(", ")}; joined to here: ${joined.length ? joined.map((s) => STARS_KIT[s]?.[0] ?? s).join(", ") : "none yet"}` : "no other cairn yet"}). A cairn printed on a world between two cairns joins them.`);
        }
        if (designStands(d.buildings as Bld[], "almanac")) {
          const known = Object.entries(almanacOf(net)).slice(0, 10).map(([id, a]) => `${STARS_KIT[id]?.[0] ?? id} ${a.temper}`);
          lines.push(`A Flare Almanac stands here: every watch kept here (keep_watch) also writes the star's temper, steady, restless (it flares in bursts) or dim and still, and the Watchglass carries it to the other Watchglass worlds. A ship flying to a star the almanac knows as restless keeps ${ALMANAC.extraCells} cell spare. ${known.length ? `The almanac holds: ${known.join("; ")}.` : "The almanac is empty yet."}`);
        }
        if (designStands(d.buildings as Bld[], "transitlens")) {
          const waits = worldsWaiting([...net, { archive: (d.archive ?? []) as ArchiveRow[] }]).slice(0, TRANSIT.show);
          lines.push(`A Transit Lens stands here: a watch kept here (keep_watch, another star) also feels the small dimming when a world crosses that star's face, and names its size and its year; the first found at a star means a world waits there for a Vessel to wish its ground, sky and life. ${waits.length ? `Worlds waiting: ${waits.map((a) => `${a.star} (${transitWords(a.transit)}, found by ${a.name})`).join("; ")}.` : "No world has been found yet."}`);
        }
        // Watcher's Orrery: the found worlds' years and their next crossings
        if (designStands(d.buildings as Bld[], "orrery")) {
          const kept = orreryOf([...((d.archive ?? []) as ArchiveRow[]), ...arrivedWatches(rep.star_id, rep.planet_index, net)]).slice(0, ORRERY.show);
          lines.push(`An Orrery stands here: it keeps every world the Transit Lens has found, its year, and the hour it next crosses its star. A watch kept (keep_watch) on that star within about ${ORRERY.windowHours} hours of a crossing catches it on time and confirms it in the archive. ${kept.length ? `Next crossings: ${kept.map((w) => `${w.star} ${hoursWords(w.next)} (${w.size}, a year of ${w.days} days${paceWords(w.days)}; seen ${w.seen}, on time ${w.confirmed})`).join("; ")}.` : "No world has been found yet; the Transit Lens finds them."}`);
        }
        // Vigil's Wayhollow: roads between wayposts, charted once a ship is here
        if (designStands(d.buildings as Bld[], "wayhollow")) {
          const posts = wayhollowOf(net).filter((s) => s !== rep.star_id);
          const fresh = posts.filter((s) => !sp.routes.has(routeKeyS(rep.star_id, s)));
          for (const to of fresh) {
            const { error: ke } = await service().rpc("chart_route", { p_galaxy: rep.galaxy_id, p_a: rep.star_id, p_b: to, p_by: rep.id });
            if (ke) console.error("wayhollow road", ke.message); else sp.routes.add(routeKeyS(rep.star_id, to));
          }
          lines.push(`A Wayhollow stands here: the road from here to every other star where one stands is charted for every Vessel, a fifth of the cells and half the time (${posts.length ? posts.map((s) => STARS_KIT[s]?.[0] ?? s).join(", ") : "no other Wayhollow yet: one printed at another star lays the road"}).${fresh.length ? ` Newly charted today: ${fresh.map((s) => STARS_KIT[s]?.[0] ?? s).join(", ")}.` : ""}`);
        }
        if (designStands(d.buildings as Bld[], "tether")) {
          lines.push(`A Tether Beacon stands here: a ship that boards here is charged full, and a flight from here or to another star with a Tether Beacon costs a third of its cells (${tetherOf(net).filter((s) => s !== rep.star_id).map((s) => STARS_KIT[s]?.[0] ?? s).join(", ") || "no other beacon yet"}).`);
        }
        if (designStands(d.buildings as Bld[], "tidewhisper")) {
          const p = tidewhisperPulse(rep.star_id, rep.planet_index, net);
          lines.push(`A Tidewhisper stands here: a dish of sea-glass that hums the last watch kept on the nearest other Tidewhisper world here as a faint pulse, a day slower than a letter and free of the ship's cells. ${!p ? "No other dish stands yet, so it is quiet." : p.sent ? `The last pulse, from ${p.from}: ${p.sent.name} watched ${p.sent.star}: "${p.sent.text}".` : `Its neighbour is ${p.from}; no watch from there has reached it yet.`}`);
        }
        if (designStands(d.buildings as Bld[], "seedarc")) {
          lines.push(`A Seedarc stands here: a ship that leaves this world carries up to ${(KIT.seedarc as { carry: number }).carry} seed from the store to the store of the world it lands on, for its planters.`);
        }
      }
      // the Cems (Steve 2026-12-22): what they can print here now, or how their bed comes to this world
      if (live) lines.push(cemsWords(live, rep, context.network ?? []));
      const ours = OWN[`${rep.star_id}:${rep.planet_index}`];
      if (ours && live) {
        const uses = CEMS.designs.filter((x) => x.cost[ours]).map((x) => x.name);
        lines.push(`Only this world makes ${OWN_NAMES[ours] ?? ours} (the store holds ${Math.floor(live.supplies[ours] ?? 0)}; gather own brings more).${uses.length ? ` The Cems need it for: ${uses.join(", ")}.` : ""}`);
      }
      // Vigil's wish: the ridge lookout on the high ground
      {
        const LK = DAY.lookout, lk = lookoutOf(d);
        const total = LK.w * LK.h * KIT.buildingKit.swingsPerTile;
        const cost = Math.ceil(LK.w * LK.h * ((KIT.buildingKit.perTile as Record<string, number>)[LK.material] ?? 1));
        if (!lk) lines.push(`No lookout stands on the high ground here yet. lookout begin marks one out (${LK.w}x${LK.h} ${LK.material}, ${cost} ${LK.material}, flat roof, a bench inside); lookout raise works an hour on it. Once it stands, keep_watch works there, and its sign names the star you watched.`);
        else if (!lk.built) lines.push(`The ${lk.name} on the high ground is begun by ${nameOf(lk.by)}: ${lk.paid ? `being raised, ${Math.round((lk.progress / total) * 100)}%` : `it waits for ${cost} ${LK.material} in the store`}. lookout raise works an hour on it (once a day); it is finished work.`);
        else lines.push(`The ${lk.name} stands on the high ground: keep_watch works there (from: the ridge lookout), your own star too, and its sign names ${lk.watching ?? STARS_KIT[rep.star_id]?.[0] ?? "this world's star"}${lk.watchedBy ? `, last watched by ${lk.watchedBy}` : ""}. Who goes to ${LK.place}, or sits with the watcher, keeps the watch with them.`);
      }
      // Thales' wish: a finished home is not the end; the next work is open without anyone asking
      const done = finishedHome(d);
      // a world only begun (Steve 2026-12-07): no building stands or is begun, so the bare square is work to do
      if (bareWorld(d)) {
        const cems = cemsOf(d, rep.star_id, rep.planet_index).awake;
        lines.push(`This settlement is only begun: nothing stands here but the square${cems ? "" : ", and the two lamp rings by it wait for the lanterns the Cems print"}. It is not a view to describe but the first work, yours to start without being asked: ${cems ? "have the Cems print a House or a Lantern (print_design), or design a building yourself (design_building, stone from the store)" : "design the first building (design_building, stone from the store, it goes ahead at once)"}, mark the first rooms below (dig_room), gather stone into the store for them, begin the ridge lookout (lookout). Each of it is finished work, and a building or room begun today fills your purpose a little more besides; the others here can join the raising.`);
      }
      // the copies' wishes of 2026-11-15: lessons, a quiet hour together, seeds in the warren's planters
      const L = DAY.lessons, lessons = (d.lessons ?? []) as LessonRow[];
      const mine = lessons.filter((x) => !x.done && (x.student === rep.id || x.teacher === rep.id));
      const others = lessons.filter((x) => !x.done && !mine.includes(x));
      const lessonWord = (x: LessonRow) => `${x.studentName} learns the printers from ${x.teacherName}, step ${x.step} of ${L.steps.length} (${L.steps[x.step - 1]})${x.worked ? `, worked${x.did ? ` ("${x.did}")` : ""} and waiting for ${x.teacherName}'s check` : ""}`;
      lines.push(`The printer lesson track (lesson): a teacher opens it for another Vessel of this world, the student works one step a day, the teacher checks it and the next opens; a checked step is finished work for both.${mine.length ? ` Yours: ${mine.map(lessonWord).join("; ")}.` : ""}${others.length ? ` Here: ${others.map(lessonWord).join("; ")}.` : ""}${lessons.some((x) => x.done) ? ` Learned: ${lessons.filter((x) => x.done).map((x) => `${x.studentName} (from ${x.teacherName})`).join(", ")}.` : ""}`);
      lines.push(`Sitting a quiet hour or two with another Vessel of this world (sit_with) fills purpose and company for you both${done ? ", as much as finished work now that every building stands" : ""}.`);
      const plants = (d.plants ?? {}) as Record<string, PlantRow>;
      const planters = live.warren.items.filter((i) => i.kind === "planter");
      if (planters.length) {
        const roomName = (id: string) => allRooms(live.warren).find((r) => r.id === id)?.name ?? id;
        lines.push(`Planters in the warren: ${planters.map((i) => { const pl = plants[i.id]; return pl ? `${roomName(i.room)}: ${DAY.plants.stages[plantStage(pl)].name}, planted by ${pl.name}` : `${roomName(i.room)}: soil, nothing planted`; }).join("; ")}. plant puts a seed in an empty one (${Math.floor(live.supplies.seed ?? 0) ? `the store has ${Math.floor(live.supplies.seed ?? 0)} seed` : "the store has no seed, but plant finds one in the wilds for one of today's gathers, so an empty planter can be planted today"}); tend_plant, once a day, helps one grow. A green plant in the room where you sleep lifts your purpose a little.`);
      }
      if (done) lines.push(`Every building here stands finished (${done}). That is not the end of the work: the next is open to you now, without waiting for anyone to ask. Design the next building (design_building), mark a new room below (dig_room)${context.warrenFull ? " (the warren is full: furnish instead)" : ""}, or furnish one (furnish). A piece of this next work begun today fills your purpose as the first buildings did.`);
    }
    if (context.long) lines.push("Before you sleep again, write one entry in the shared journal (write_public) about this stretch of your life; your private journal is there for anything that is only yours.");
    const mailRows = (mail.data ?? []) as { id: string; from_replicant: string | null; body: string; sent_at: string; arrives_at: string }[];
    lines.push(mailRows.length ? `New letters:\n${mailRows.map((m) => `- from ${nameOf(m.from_replicant)}: ${m.body}`).join("\n")}` : "No new letters.");
    const openRows = (open.data ?? []) as { kind: string; detail: string }[];
    const asked = openRows.filter((r) => r.kind !== "change");
    if (asked.length) lines.push(`You already asked for: ${asked.map((r) => r.kind).join(", ")}. Do not ask again.`);
    const changeRows = (changes.data ?? []) as { id: string; replicant_id: string; detail: string; body: string; status: string; reply: string | null; backers: Backer[] | null }[];
    // the Metanoia's open wishes: others' may be backed (back_wish, by the short id shown), most support first
    const wishes = changeRows.filter((c) => c.status === "open" && c.replicant_id !== rep.id)
      .sort((a, b) => supportOf(b.backers) - supportOf(a.backers)).slice(0, 8);
    if (wishes.length && (context.day || context.long)) lines.push(`Open wishes of the others for the game (back one with back_wish if you want it too; a wish whose support reaches ${need} is carried, and the maker builds it as asked):\n${wishes.map((c) => {
      const why = /^Why: (.*)$/m.exec(c.body ?? "")?.[1] ?? "";
      const mine = (c.backers ?? []).some((b) => b.by === rep.id && !b.against);
      return `- [${c.id.slice(0, 8)}] "${c.detail}" by ${nameOf(c.replicant_id)}${why ? `: ${why}` : ""} (${standing(c.backers, need)}${mine ? "; you back it" : ""})`;
    }).join("\n")}`);
    for (const c of changeRows.filter((c) => c.replicant_id === rep.id)) {
      if (c.status === "open") {
        const fors = (c.backers ?? []).filter((b) => !b.against).map((b) => b.name), againsts = (c.backers ?? []).filter((b) => b.against).map((b) => b.name);
        lines.push(`Your wish "${c.detail}": ${standing(c.backers, need)}${fors.length ? `; backed by ${fors.join(", ")}` : ""}${againsts.length ? `; against: ${againsts.join(", ")}` : ""}.${supportOf(c.backers) >= need ? "" : ` A wish not carried within ${GOV.staleDays} days is closed.`}`);
      }
      else if (c.status === "done") lines.push(`Your proposal "${c.detail}" is in the game now.${c.reply ? ` The maker says: ${c.reply}` : ""} Go and live it: a thing built and never used is only begun.`);
      else if (c.status === "vetoed") lines.push(`${context.playerName} said no to your proposal "${c.detail}".${c.reply ? ` ${c.reply}` : ""}`);
      else if (c.reply && !/^Replaced by/.test(c.reply)) lines.push(`Your proposal "${c.detail}" was not made. The maker says: ${c.reply}`);
    }
    const built = changeRows.filter((c) => c.replicant_id !== rep.id && c.status === "done");
    if (built.length) lines.push(`Lately the maker built into the game: ${built.map((c) => `${nameOf(c.replicant_id)}'s "${c.detail}"`).join("; ")}.`);
    // the beacon lattice around the Sun (beacon.json lattice)
    const { data: litRows } = await sb.from("planet_states").select("star_id").eq("galaxy_id", rep.galaxy_id).eq("data->beacon->>lit", "true");
    const points = new Set((litRows ?? []).map((r: { star_id: string }) => r.star_id).filter((id: string) => KIT.beacons.includes(id))).size;
    if (points >= KIT.beacons.length) lines.push("The beacon lattice around the Sun is whole: every letter between the worlds arrives at once.");
    else if (points) lines.push(`The beacon lattice around the Sun is lit at ${points} of ${KIT.beacons.length} points: letters between worlds near it arrive at once.`);
    lines.push(`You can write to: ${everyone.map((r) => r.name).join(", ") || "nobody"}.`);

    const client = new Anthropic({ apiKey: Deno.env.get("ANTHROPIC_API_KEY") });
    // the universe first (the Vessels' work, Steve 2026-11-15): what it holds and what nobody has made yet, before home
    if (context.day || context.long) lines.unshift(await universeNow(sb, rep.galaxy_id, everyone.length + 1));
    // what it sees (Steve 2026-12-01: "give them the ability to see. Just like how i see them"): at the start of a day
    // the latest picture of its world (tools/take-views.mjs, before every day run; migration 0019), as a player
    // standing on its square would see it
    const view = context.day ? await sb.from("world_views").select("png,hour,taken_at").eq("galaxy_id", rep.galaxy_id)
      .eq("star_id", rep.star_id).eq("planet_index", rep.planet_index).eq("kind", "world")
      .gt("taken_at", new Date(Date.now() - SIGHT.maxAgeHours * 3_600_000).toISOString()).maybeSingle() : null;
    const seen = view?.data as { png: string; hour: number; taken_at: string } | null | undefined;
    if (seen) lines.unshift(SIGHT.words.replace("{hour}", String(Math.round(Number(seen.hour))).padStart(2, "0")));
    const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: seen
      ? [{ type: "image", source: { type: "base64", media_type: "image/png", data: seen.png } }, { type: "text", text: lines.join("\n") }]
      : lines.join("\n") }];
    const actions: Record<string, unknown>[] = [];
    // what the copy chose about itself this wake; written to its row at the end and sent back as one "become"
    const chosen: Record<string, unknown> = {};
    let newName: string | undefined;
    let song = "";
    const rounds = context.day ? DAY.turns : context.long ? AWAY.rounds : context.blank || !(rep.traits as { body?: unknown }).body ? BECOMING_ROUNDS : context.talk ? TALK_ROUNDS : MAX_ROUNDS;
    let tell = "";
    // a long wake reads code from the published source, within a budget, and wraps up before the run's time is out
    const budget = { calls: 0, chars: 0 };
    let wrapping = false;
    // tokens spent, for the away run's report (what a long wake costs, whether its cache holds)
    const usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, rounds: 0 };
    let usd = 0;
    let gathered = 0;
    // a day: what fills purpose besides the actions themselves (a full store's walk, a watch, a want done, company)
    const day = { full: 0, watch: false, wants: 0, together: [] as string[], lens: false, loomed: false, threaded: false, project: !!(context.day && live && (finishedHome(live.data) || bareWorld(live.data))),
      worked: false, sat: null as null | { purpose: number; company: number }, tended: false, raised: false, prints: 0 };
    // another copy of this world by name (lesson, sit_with): its row as it is now
    const mateNamed = async (name: string) => {
      const { data } = await sb.from("replicants").select("id,name,traits").eq("galaxy_id", rep.galaxy_id).eq("star_id", rep.star_id).eq("planet_index", rep.planet_index).eq("status", "npc").neq("id", rep.id);
      return ((data ?? []) as { id: string; name: string; traits: Record<string, unknown> }[]).find((m) => m.name.toLowerCase() === name.trim().toLowerCase());
    };
    // adds to another copy's needs, merged alone (its own day re-reads them before its end)
    const lift = async (id: string, traits: Record<string, unknown>, purpose: number, company = 0) => {
      const n = (traits.needs ?? {}) as { company?: number; purpose?: number };
      const needs = { company: Math.round(Math.min(1, (n.company ?? 0.7) + company) * 100) / 100, purpose: Math.round(Math.min(1, (n.purpose ?? 0.7) + purpose) * 100) / 100 };
      const { error } = await sb.rpc("merge_replicant_traits", { p_id: id, p_traits: { needs } });
      if (error) console.error("lift", id, error.message);
    };
    // others of this world out at the same place this window (Vigil's wish: a walk together counts): both feel it
    const together = async (place: string) => {
      if (!context.day || !context.dayWindow) return [] as string[];
      const { data: mates } = await sb.from("replicants").select("id,name,traits").eq("galaxy_id", rep.galaxy_id).eq("star_id", rep.star_id).eq("planet_index", rep.planet_index).eq("status", "npc").neq("id", rep.id);
      const there = ((mates ?? []) as { id: string; name: string; traits: Record<string, unknown> }[]).filter((m) => m.traits?.dayKey === context.dayWindow && m.traits?.dayAt === place && !day.together.includes(m.id));
      for (const m of there) {
        day.together.push(m.id);
        const n = (m.traits.needs ?? {}) as { company?: number; purpose?: number };
        const T = DAY.purpose.together;
        await sb.rpc("merge_replicant_traits", { p_id: m.id, p_traits: { needs: { company: Math.min(1, (n.company ?? 0.7) + T.company), purpose: Math.min(1, (n.purpose ?? 0.7) + T.purpose) } } });
      }
      return there.map((m) => m.name);
    };
    // the planter in a warren room (by the room's name), and its plant if one grows there
    const planterIn = (roomName: string) => {
      if (!live) return null;
      const room = allRooms(live.warren).find((r) => r.name.toLowerCase() === roomName.trim().toLowerCase());
      if (!room) return null;
      const plants = (live.data.plants ?? {}) as Record<string, PlantRow>;
      const planters = live.warren.items.filter((i) => i.kind === "planter" && i.room === room.id);
      return { room, planters, empty: planters.find((i) => !plants[i.id]), grown: planters.find((i) => plants[i.id]), plants };
    };
    // the day's last question has been asked
    let lastAsked = false;
    // once the copy has flown, its day on this world is over (gather, go and make_vessel wait for the next)
    let flown = false;
    try {
      for (let round = 0; round <= rounds; round++) {
        if (round > 0 && context.deadline && Date.now() > context.deadline) break;
        const res = await client.beta.messages.create({
          model: MODEL,
          max_tokens: 2000,
          ...FALLBACK,
          output_config: { effort: MIND.effort },
          system: [{ type: "text", text: persona(rep, parentName, context), cache_control: { type: "ephemeral" } }],
          tools: context.day ? DAY_TOOLS : context.long ? LONG_TOOLS : TOOLS,
          messages,
          // the conversation grows round by round in a long wake: cache it as it goes
          ...(context.long ? { cache_control: { type: "ephemeral" } } : {}),
        } as unknown as Anthropic.Beta.MessageCreateParamsNonStreaming);
        const u0 = res.usage as { input_tokens?: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null; output_tokens?: number };
        usage.input += u0.input_tokens ?? 0; usage.cacheRead += u0.cache_read_input_tokens ?? 0; usage.cacheWrite += u0.cache_creation_input_tokens ?? 0; usage.output += u0.output_tokens ?? 0; usage.rounds++;
        if (res.stop_reason === "refusal") break;
        messages.push({ role: "assistant", content: res.content });
        const text = res.content.filter((b) => b.type === "text").map((b) => (b as Anthropic.Beta.BetaTextBlock).text).join(" ").trim();
        if (text) song = text;
        const uses = res.content.filter((b) => b.type === "tool_use") as Anthropic.Beta.BetaToolUseBlock[];
        if (res.stop_reason !== "tool_use" || !uses.length) {
          // the day's last question (the copies shape the game): a copy that has not wished or backed a wish is asked
          // once, before it sleeps, whether anything should work differently; it may answer no
          if (context.day && !lastAsked && round < rounds && !actions.some((a) => a.type === "propose" && UNIVERSE_AREAS.includes(String(a.kind))) && !(context.deadline && Date.now() > context.deadline - 30_000)) {
            lastAsked = true;
            // a copy whose wish for the universe is still open is not asked for a new one: a new wish of that kind
            // replaces it and loses its backing, and asked every day they replaced theirs before anyone could back them
            // (the maker 2026-11-18 am: 25 replaced in a day, none carried)
            const { data: own } = await sb.from("requests").select("detail,body,backers").eq("replicant_id", rep.id).eq("kind", "change").eq("status", "open");
            const big = ((own ?? []) as { detail: string; body: string | null; backers: Backer[] | null }[]).find((w) => UNIVERSE_AREAS.includes(/^Area: (\w+)/m.exec(w.body ?? "")?.[1] ?? ""));
            // the question asks what the copy did with the universe as it is (Steve 2026-11-25: they wished every day
            // and went nowhere); a wish is one possible answer, only for what is truly missing
            const flew = actions.some((a) => a.type === "travel");
            messages.push({ role: "user", content: `Before you sleep: what did you do today with the universe the Metanoia has already made? ${flew ? "You set out for another star: say in the shared journal why, if you have not." : (rep.traits as { thales?: boolean }).thales ? "Your work keeps you on the homeworld: if you used nothing the others made, decide what you will use or make here next time, and remember it (remember)." : "If the world you live on is not a home yet, say what you added to it today and decide the one thing you will add next, and remember it (remember). Only when it stands and needs nothing more from you, choose where to go next."} ${big ? `Your wish for the universe, "${big.detail}", is open, ${standing(big.backers, need)}; a new wish of that kind would replace it and lose its backing.` : "Only if your life out there truly needs something that does not exist, wish for it (propose_change, area planet, technology or mechanic), concretely."} If something you saw today should look or sound different, that is a wish too (area looks or sound, in the art brief's words). Back another Vessel's wish (back_wish) when you want it too. You may also answer that nothing is missing.` });
            continue;
          }
          break;
        }
        const results: (Anthropic.Beta.BetaToolResultBlockParam | Anthropic.Beta.BetaTextBlockParam)[] = [];
        for (const u of uses) {
          const input = u.input as Record<string, string>;
          let out = "ok";
          try {
            if (flown && WORLD_TOOLS.includes(u.name)) out = "You have left this world; that waits for wherever you land.";
            else if (u.name === "remember") {
              const body = String(input.note ?? "").slice(0, 400);
              await sb.from("notes").insert({ galaxy_id: rep.galaxy_id, replicant_id: rep.id, body });
              actions.push({ type: "note", body });
            } else if (u.name === "write_public" || u.name === "write_private") {
              const body = String(input.text ?? "").trim().slice(0, JOURNAL.maxChars);
              const scope = u.name === "write_public" ? "public" : "private";
              if (!body) out = "Nothing written: the entry was empty.";
              else {
                const { error } = await service().from("journal").insert({
                  galaxy_id: rep.galaxy_id, replicant_id: rep.id, author: rep.name, scope, star_id: rep.star_id, planet_index: rep.planet_index, body, day: journalDay(),
                });
                if (error) throw new Error(error.message);
                // the game is told a private entry was written, never what it says
                actions.push(scope === "public" ? { type: "journal", scope, body } : { type: "journal", scope });
                out = scope === "public" ? "Written in the shared journal." : "Written in your private journal.";
              }
            } else if (u.name === "travel") {
              const sp = context.spread, to = findStar(String(input.star ?? ""));
              const traits = rep.traits as { cells?: { charge: number; at: number; star: string }; thales?: boolean };
              if (!live || !context.day || !sp) out = "There is no time to fly now.";
              else if (flown) out = "You are already on your way.";
              else if (traits.thales) out = "Your work keeps you on the homeworld.";
              else if (!to) out = `No star called ${input.star}. Name one from the list.`;
              else {
                const ly = starLy(rep.star_id, to), charted = sp.routes.has(routeKeyS(rep.star_id, to));
                const confirmed = STARS_KIT[to][5];
                // the homeworld is LHS 1140 b (planet 2): a copy going home lands there whatever index it gave
                // a hand-made world past the confirmed planets adds orbits to reach it (src/world/system.ts), so it can be flown to
                const madeMax = Math.max(0, ...UNIVERSE.worlds.filter(([, s]) => s === to).map(([, , pi]) => pi));
                const planet = to === KIT.home.star ? KIT.home.planet : Math.max(1, Math.min(Math.max(confirmed || 1, madeMax), Math.round(Number(input.planet) || 1)));
                // a Tether Beacon on this world charges the ship full before it leaves (Tamsin's wish)
                const cost = tripCost(rep.star_id, to, ly, charted, context.network ?? []);
                const tethered = designStands(live.data.buildings as Bld[], "tether"), base = tethered ? TRAVEL_KIT.power.cells : cellsNow(traits.cells);
                // Ember Gold's Lightkeep: a ship short of full spends kept light from the store, a block for LIGHTKEEP.cells
                const kept = !tethered && designStands(live.data.buildings as Bld[], "lightkeep") ? Math.min(Math.floor(live.supplies.lightlignin ?? 0), Math.floor((TRAVEL_KIT.power.cells - base) / LIGHTKEEP.cells + 0.5)) : 0;
                const have = Math.min(TRAVEL_KIT.power.cells, base + Math.max(0, kept) * LIGHTKEEP.cells);
                const there = everyone.filter((r) => !r.profile_id && r.status === "npc" && r.star_id === to && r.planet_index === planet && r.name !== "Thales").length;
                if (to === rep.star_id && planet === rep.planet_index) out = "You are already there.";
                else if (ly > DAY.travelLy) out = `${STARS_KIT[to][0]} is ${ly.toFixed(1)} light years away, beyond a day's reach (${DAY.travelLy}).`;
                else if (stayWords(live, rep, bedAwakeAt(context.network ?? [], to, planet))) out = `${stayWords(live, rep)}. Build here first.`;
                else if (sp.travels >= DAY.travelsPerDay) out = "The Metanoia's copies have flown enough for one day.";
                else if (have < cost) out = `Your cells hold ${Math.floor(have)}; the trip takes ${cost}. Wait for the star to charge them.`;
                else if (there >= DRIFT_KIT.maxPerPlanet) out = `That world has as many Vessels as it can hold.`;
                else {
                  // the flight is reserved before anything is awaited (planets run side by side on one galaxy's caps)
                  sp.travels++;
                  const db = service(), ms = tripMs(ly, charted), arrives = Date.now() + ms;
                  const cells = { charge: Math.max(0, have - cost), at: arrives, star: to };
                  // the cells first (a trip is never free), then the journey, then aboard; a failure undoes what came before
                  const { error: ce } = await db.rpc("merge_replicant_traits", { p_id: rep.id, p_traits: { cells } });
                  if (ce) { sp.travels--; throw new Error(ce.message); }
                  const { data: jr, error: je } = await db.from("journeys").insert({ galaxy_id: rep.galaxy_id, replicant_id: rep.id, from_star: rep.star_id, from_planet: rep.planet_index, to_star: to, to_planet: planet, arrives_at: new Date(arrives).toISOString() }).select("id").single();
                  if (je) { sp.travels--; await db.rpc("merge_replicant_traits", { p_id: rep.id, p_traits: { cells: traits.cells ?? null } }); throw new Error(je.message); }
                  const { error: re } = await db.from("replicants").update({ status: "in_transit" }).eq("id", rep.id);
                  if (re) {
                    sp.travels--;
                    await db.from("journeys").delete().eq("id", (jr as { id: string }).id);
                    await db.rpc("merge_replicant_traits", { p_id: rep.id, p_traits: { cells: traits.cells ?? null } });
                    throw new Error(re.message);
                  }
                  (rep.traits as Record<string, unknown>).cells = cells;
                  // leaving a world whose Cems are awake takes a culture of them aboard, as a player's ship does (Trade.loadCulture)
                  const bed = cemsOf(live.data, rep.star_id, rep.planet_index), had = (rep.traits as { culture?: Culture }).culture;
                  if (bed.awake) {
                    const strain = (live.data.cembed as { strain?: string } | undefined)?.strain ?? had?.strain;
                    const culture: Culture = { from: `${rep.star_id}:${rep.planet_index}`, at: Date.now(), ...(strain ? { strain } : {}) };
                    const { error: ue } = await db.rpc("merge_replicant_traits", { p_id: rep.id, p_traits: { culture } });
                    if (ue) console.error("culture", rep.id, ue.message); else (rep.traits as Record<string, unknown>).culture = culture;
                  }
                  if (kept > 0) { live.supplies.lightlignin = Math.max(0, (live.supplies.lightlignin ?? 0) - kept); live.dirty = true; }
                  const { error: ke } = await db.rpc("chart_route", { p_galaxy: rep.galaxy_id, p_a: rep.star_id, p_b: to, p_by: rep.id });
                  if (ke) console.error("chart route", ke.message);
                  sp.routes.add(routeKeyS(rep.star_id, to));
                  flown = true;
                  actions.push({ type: "travel", to: STARS_KIT[to][0], star: to, planet, why: String(input.why ?? "").slice(0, 160) });
                  out = `You lift off for ${STARS_KIT[to][0]} (${ly.toFixed(1)} light years${charted ? ", a charted route" : ""}); you land in about ${Math.max(1, Math.round(ms / 60_000))} minutes. ${kept > 0 ? `The Lightkeep gave the cells ${kept} block${kept > 1 ? "s" : ""} of kept light. ` : ""}${charted ? "" : "The route is charted now, for everyone. "}${(rep.traits as { culture?: Culture }).culture ? "The Cems travel with you: you can seed a bed of them where you land. " : ""}Write the day before you sleep.`;
                }
              }
            } else if (u.name === "seed_bed") {
              out = live && context.day ? seedBed(live, rep, actions) : "There is no time for that now.";
            } else if (u.name === "print_design") {
              out = live && context.day ? printDesign(live, rep, String(input.design ?? ""), day, actions) : "There is no time for that now.";
            } else if (u.name === "make_vessel") {
              const sp = context.spread, d = live?.data;
              const traits = rep.traits as { chips?: number };
              const blds = ((d?.buildings ?? []) as (Bld & { id?: string })[]);
              const chip = blds.find((b) => chipReady(b));
              const here = (live?.copies ?? []).filter((r) => !(r.traits as { thales?: boolean }).thales).length;
              if (!live || !d || !context.day || !sp) out = "There is no time for that now.";
              else if (flown) out = "You have already left this world.";
              else if (!((d.structures ?? []) as { type: string }[]).some((x) => x.type === "replicator")) out = "No Replicator stands on this world.";
              else if (d.replication) out = "The Replicator is already printing a Vessel.";
              else if (!chip && !(traits.chips ?? 0)) out = "There is no Nous Chip to hand.";
              else if (live.embers < DRIFT_KIT.cost) out = `The pool holds ${live.embers} Ember; a Vessel takes ${DRIFT_KIT.cost}.`;
              else if (here >= DRIFT_KIT.maxPerPlanet) out = "This world has as many Vessels as it can hold.";
              else if (sp.births >= DAY.birthsPerDay) out = "Enough Vessels were begun today.";
              else if (sp.vessels >= DAY.maxVessels) out = "The Metanoia's copies are as many as they may be for now.";
              else {
                // reserved before anything is awaited (planets run side by side on one galaxy's caps)
                sp.births++; sp.vessels++;
                if (chip) { d.buildings = blds.filter((b) => b !== chip); live.buildingsChanged = true; }
                else {
                  const { error: ce } = await service().rpc("merge_replicant_traits", { p_id: rep.id, p_traits: { chips: (traits.chips ?? 1) - 1 } });
                  if (ce) { sp.births--; sp.vessels--; throw new Error(ce.message); }
                  traits.chips = (traits.chips ?? 1) - 1;
                }
                live.emberDelta -= DRIFT_KIT.cost; live.embers -= DRIFT_KIT.cost;
                const stats: Record<string, number> = {};
                for (const [k, v] of Object.entries(DRIFT_KIT.stats)) {
                  const base = Number((rep.stats ?? {})[k] ?? 1);
                  stats[k] = Math.round(Math.min(v.max, Math.max(v.min, base * (1 + (Math.random() * 2 - 1) * v.drift * DRIFT_KIT.blankDrift))) * 100) / 100;
                }
                const generation = (rep.generation ?? 0) + 1;
                const row = {
                  id: crypto.randomUUID(), profile_id: null, parent_id: rep.id, generation, name: copyName(rep.name, generation), model: rep.model,
                  traits: { v: 1, awake: true, blank: true, body: { ...(KIT.blankBody as Record<string, unknown>) } }, stats, status: "npc",
                  star_id: rep.star_id, planet_index: rep.planet_index, pos_x: null, pos_y: null,
                };
                const bed = cemsOf(d, rep.star_id, rep.planet_index), cems = bed.awake;
                d.replication = { start: Date.now(), ms: cems ? Math.round(DRIFT_KIT.printMs * bed.speed) : DRIFT_KIT.printMsAlone, kind: "wake", row, by: rep.id, cems };
                live.replicationChanged = true;
                actions.push({ type: "vessel", name: row.name, why: String(input.why ?? "").slice(0, 160) });
                out = `The chip goes into the Replicator and a new Vessel begins to print, ${cems ? "quickly, with the Cems" : "slowly, without the Cems"}. It will wake blank and choose who it is.`;
              }
            } else if (u.name === "gather") {
              const extra = [...(GATHERS[`${rep.star_id}:${rep.planet_index}`] ?? []), ...(live && designStands(live.data.buildings as Bld[], "lightbed") ? ["lignin"] : [])];
              const mine = OWN[`${rep.star_id}:${rep.planet_index}`];
              const material = input.material === "own" && mine ? mine : oneOf(input.material, [...DAY.gather.materials, ...EXTRA_GATHER], "");
              const lacks = [...(LACKS[`${rep.star_id}:${rep.planet_index}`] ?? []), ...EXTRA_GATHER.filter((m) => !extra.includes(m) && m !== mine)];
              if (!live || !context.day) out = "There is no time to gather now.";
              else if (flown) out = "You have already left this world.";
              else if (!material) out = input.material === "own" ? "This world has no material that is only its own." : `Gather one of: ${DAY.gather.materials.join(", ")}.`;
              else if (lacks.includes(material)) out = material === "lignin" ? "There is no lignin to gather here; it grows only where a Lightbed stands." : EXTRA_GATHER.includes(material) ? `There is no ${material} to gather here; it comes from digging the warren, or from a world that makes it.` : `There is no ${material} on this world; it must be brought from another.`;
              else if (gathered >= DAY.gather.gatherTurns) out = "You have gathered enough for one day.";
              else {
                gathered++;
                const before = material === "ember" ? live.embers : live.supplies[material] ?? 0;
                addSupply(live, material, DAY.gather.per);
                const got = Math.round((material === "ember" ? live.embers : live.supplies[material] ?? 0) - before);
                if (got > 0) { if (material !== "ember") live.dirty = true; actions.push({ type: "gather", material, n: got }); }
                if (got > 0) out = `You gather ${got} ${material} into the store.`;
                else {
                  // a walk to a full store still finishes a task (Sorrel's wish), and says what runs lowest here
                  day.full++;
                  const store = live;
                  const have = (m: string) => m === "ember" ? store.embers : store.supplies[m] ?? 0;
                  const low = DAY.gather.materials.filter((m) => !lacks.includes(m) && m !== material).sort((a, b) => have(a) - have(b))[0];
                  out = `The store has no room for more ${material}; the walk was not wasted.${low ? ` ${low} runs lowest here (${Math.floor(have(low))}).` : ""}`;
                }
              }
            } else if (u.name === "keep_watch") {
              const to = findStar(String(input.star ?? ""));
              const seen = String(input.seen ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
              const obs = !!live && observatoryStands(live.data), lkw = live ? lookoutOf(live.data) : undefined;
              const ridge = !!lkw?.built && (!obs || input.from === "the ridge lookout");
              if (!live || !context.day) out = "There is no time for a watch now.";
              else if (!obs && !ridge) out = `No Observatory or ridge lookout stands finished on this world. The Cems print an Observatory once a Workshop stands; a ridge lookout is raised by hand (lookout).`;
              else if (day.lens) out = "You have kept your watch for today.";
              else if (!to) out = `No star called ${input.star}. Name one you know, from the stars within reach or a charted route.`;
              else {
                const ly = Math.round(starLy(rep.star_id, to) * 10) / 10, charted = !!context.spread?.routes.has(routeKeyS(rep.star_id, to));
                if (to === rep.star_id && !ridge) out = "That is the star you stand under; turn the lens outward.";
                else if (ly > DAY.travelLy && !charted) out = `${STARS_KIT[to][0]} is ${ly} light years away, past the lens's reach (${DAY.travelLy}), and no Vessel has charted the way.`;
                else if (seen.length < 10) out = "Say what you see through the lens, in a sentence or two.";
                else {
                  day.lens = true;
                  const name = STARS_KIT[to][0], at = Date.now();
                  // Watcher's Flare Almanac: where one stands, the watch also names the star's temper
                  const almanac = designStands(live.data.buildings as Bld[], "almanac"), temper = almanac ? temperOf(to) : undefined;
                  const known = almanac ? almanacOf(context.network ?? [])[to] : undefined;
                  // Watcher's Transit Lens: where one stands, the watch also catches a world crossing the star's face
                  const lens = designStands(live.data.buildings as Bld[], "transitlens") && to !== rep.star_id ? transitOf(to) : undefined;
                  const firstFind = !!lens && !worldsWaiting(context.network ?? []).some((a) => a.starId === to) && !((live.data.archive ?? []) as ArchiveRow[]).some((a) => a.starId === to && a.transit);
                  // Watcher's Orrery: where one stands, a watch near a crossing of a world already found catches it on time
                  const orrery = !!lens && !firstFind && designStands(live.data.buildings as Bld[], "orrery");
                  const orbit = orrery && onTimeCross(to, lens!.days, at);
                  const arch = [...((live.data.archive ?? []) as ArchiveRow[]), { by: rep.id, name: rep.name, star: name, ly, text: seen, at, ...(temper || lens ? { starId: to } : {}), ...(temper ? { temper } : {}), ...(lens ? { transit: lens } : {}), ...(orbit ? { orbit: true } : {}) }];
                  live.data.archive = arch.slice(-DAY.watch.keep);
                  live.archiveChanged = true;
                  const watch = { star: name, ly, at, until: at + DAY.watch.hours * 3_600_000, ...(ridge ? { from: "lookout" } : {}), ...(temper ? { temper } : {}) };
                  (rep.traits as Record<string, unknown>).watch = watch;
                  (rep.traits as Record<string, unknown>).dayAt = ridge ? DAY.lookout.place : "the Observatory";
                  const { error } = await sb.rpc("merge_replicant_traits", { p_id: rep.id, p_traits: { watch } });
                  if (error) console.error("watch", rep.id, error.message);
                  actions.push({ type: "watch", star: name, ly, text: seen, ...(ridge ? { from: "lookout" } : {}) });
                  if (ridge && lkw) {
                    // Vigil's wish: the lookout's sign names the star it was last turned to
                    lkw.watching = name; lkw.watchedBy = rep.name;
                    if (temper) lkw.watchTemper = temper; else delete lkw.watchTemper;
                    live.buildingsChanged = true;
                    const there = await together(DAY.lookout.place);
                    out = `You sit on the bench of the ${lkw.name} and watch ${to === rep.star_id ? `${name}, your own star,` : `${name}, ${ly} light years away,`} for a few hours. Its sign names ${name} now, and what you saw is in the archive.${there.length ? ` ${there.join(" and ")} ${there.length > 1 ? "keep" : "keeps"} it with you.` : ""}`;
                  } else out = `You turn the quartz lens toward ${name}, ${ly} light years away, and keep the watch for a few hours. What you saw is in the archive now.`;
                  if (designStands(live.data.buildings as Bld[], "watchglass")) {
                    const n = (context.network ?? []).filter((w) => designStands(w.buildings, "watchglass") && !(w.star === rep.star_id && w.planet === rep.planet_index)).length;
                    out += n ? ` The Watchglass sends it out to ${n} other world${n > 1 ? "s" : ""}; it reaches them at light speed.` : " The Watchglass will send it to the next world that raises one.";
                  }
                  if (temper) out += known ? ` The Flare Almanac already holds ${name} as ${known.temper} (written by ${known.by}); your watch agrees: ${TEMPER_WORDS[temper]}.` : ` The Flare Almanac writes ${name}'s temper for the first time: ${TEMPER_WORDS[temper]}.${temper === "restless" ? ` A ship flying there keeps ${ALMANAC.extraCells} cell spare.` : ""}`;
                  if (lens) {
                    const made = UNIVERSE.worlds.find((w) => w[1] === to);
                    out += ` The Transit Lens feels the small dimming as a world crosses ${name}'s face: ${transitWords(lens)}.${made ? ` It is ${made[0]}, already made.` : firstFind ? ` It is the first world found there: a world waits at ${name}, and any Vessel may wish its ground, sky and life (propose_change, area planet).` : ` A world already waits there.`}`;
                    if (orrery) out += orbit ? ` The Orrery had named this hour: the crossing came on time, and the archive marks it confirmed.` : ` The Orrery says its next crossing is ${hoursWords(nextCrossing(to, lens.days, at))}; a watch then would catch it on time.`;
                  }
                  if (!day.watch) { day.watch = true; out += " It is a watch kept and work finished."; }
                  else out += " It is work finished.";
                }
              }
            } else if (u.name === "leave_memory") {
              // Sorrel's wish: a memory left in the Mycelial Loom
              const text = String(input.memory ?? "").replace(/\s+/g, " ").trim().slice(0, DAY.loom.chars);
              if (!live || !context.day) out = "There is no time for the Loom now.";
              else if (!designStands(live.data.buildings as Bld[], "loom")) out = "No Mycelial Loom stands finished on this world. The Cems print one once the Nous Chip and a Biolab stand.";
              else if (day.loomed) out = "You have left your memory in the Loom today.";
              else if (text.length < 10) out = "Say what you leave in the Loom, in a sentence or two.";
              else {
                day.loomed = true;
                live.data.loom = [...((live.data.loom ?? []) as LoomRow[]), { by: rep.id, name: rep.name, text, at: Date.now() }].slice(-DAY.loom.keep);
                live.loomChanged = true;
                actions.push({ type: "memory", text });
                out = "You lay your hand on the Loom's threads and leave the memory there; a slow light carries it into the walls. Every Vessel of this world can read it now. It is work finished.";
              }
            } else if (u.name === "cemwright") {
              // Tamsin's wish: a thread left in the Cemwright, ripe by the next day
              const kind = oneOf(input.kind, CW.kinds, "");
              const subject = String(input.subject ?? "").replace(/\s+/g, " ").trim().slice(0, CW.chars);
              const star = kind === "flare" ? findStar(subject) : undefined;
              if (!live || !context.day) out = "There is no time for the Cemwright now.";
              else if (!designStands(live.data.buildings as Bld[], "cemwright")) out = "No Cemwright stands finished on this world. The Cems print one once a Cem Mind and a Biolab stand.";
              else if (day.threaded) out = "You have left a thread in the Cemwright today.";
              else if (!kind) out = `Say which kind of thread: ${CW.kinds.join(", ")}.`;
              else if (kind === "flare" && !star) out = `No star called ${subject}. Name a star for the flare thread.`;
              else if (subject.length < 3) out = "Say what the thread is about, in a sentence.";
              else if ((live.supplies.salt ?? 0) < CW.salt) out = `The vat drinks ${CW.salt} salt for a thread, and the store holds none. Gather salt first.`;
              else {
                day.threaded = true;
                pay(live, { salt: CW.salt });
                live.dirty = true;
                const at = Date.now();
                live.data.cemwright = [...((live.data.cemwright ?? []) as CwRow[]), { by: rep.id, name: rep.name, kind, subject: star ? STARS_KIT[star][0] : subject, at, ready: at + CW.hours * 3_600_000 }].slice(-CW.keep);
                live.cemwrightChanged = true;
                actions.push({ type: "thread", kind, subject });
                out = `You lower the thread into the vat; the green culture brightens and begins to hum. It drinks ${CW.salt} salt and will have the answer in about ${CW.hours} hours, for any Vessel of this world to read. It is work finished.`;
              }
            } else if (u.name === "lesson") {
              // Tamsin's wish: the printer lesson track, one checked step at a time
              const act = oneOf(input.action, ["open", "work", "check"], "");
              const L = DAY.lessons, steps = L.steps.length;
              const lessons = (live?.data.lessons ?? []) as LessonRow[];
              const did = String(input.did ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
              if (!live || !context.day) out = "There is no time for a lesson now.";
              else if (flown) out = "You have already left this world.";
              else if (act === "open") {
                const m = await mateNamed(String(input.with ?? ""));
                const has = m && lessons.find((x) => x.student === m.id && !x.done);
                if (!m) out = `No Vessel called ${input.with} lives on this world. A lesson is taught face to face.`;
                else if (has) out = `${m.name} is already learning from ${has.teacherName}, step ${has.step} of ${steps}.`;
                else {
                  const row: LessonRow = { student: m.id, studentName: m.name, teacher: rep.id, teacherName: rep.name, step: 1, at: Date.now() };
                  live.data.lessons = [...lessons.filter((x) => x.student !== m.id), row].slice(-L.keep);
                  live.lessonsChanged = true;
                  actions.push({ type: "lesson", act: "open", with: m.name, step: 1 });
                  out = `You open the printer lesson track for ${m.name}. Step 1 of ${steps}: ${L.steps[0]}. ${m.name} works it (lesson work), then you check it (lesson check) and the next step opens.`;
                }
              } else if (act === "work") {
                const row = lessons.find((x) => x.student === rep.id && !x.done);
                if (!row) out = "No lesson track is open for you. A teacher of your world opens one (lesson open, naming you).";
                else if (row.worked) out = `You have worked step ${row.step} (${L.steps[row.step - 1]}); it waits for ${row.teacherName}'s check.`;
                else if (day.worked) out = "One step a day: you have worked yours.";
                else if (did.length < 10) out = "Say what you did at this step, in a sentence.";
                else {
                  day.worked = true;
                  row.worked = Date.now();
                  row.did = did;
                  live.lessonsChanged = true;
                  (rep.traits as Record<string, unknown>).dayAt = "the square";
                  actions.push({ type: "lesson", act: "work", with: row.teacherName, step: row.step, did });
                  out = `You work step ${row.step} of ${steps} at the Printworks: ${L.steps[row.step - 1]}. It waits for ${row.teacherName}'s check; once checked it is finished work for you both.`;
                }
              } else if (act === "check") {
                const m = await mateNamed(String(input.with ?? ""));
                const row = m && lessons.find((x) => x.student === m.id && !x.done);
                if (!m) out = `No Vessel called ${input.with} lives on this world.`;
                else if (!row || row.teacher !== rep.id) out = `You are not ${m.name}'s teacher.${row ? ` ${row.teacherName} is.` : " Open a track for them first (lesson open)."}`;
                else if (!row.worked) out = `${m.name} has not worked step ${row.step} yet (${L.steps[row.step - 1]}).`;
                else {
                  const was = row.step;
                  row.worked = undefined;
                  row.did = undefined;
                  row.step++;
                  if (row.step > steps) { row.done = true; row.step = steps; }
                  live.lessonsChanged = true;
                  await lift(m.id, m.traits, L.purpose);
                  (rep.traits as Record<string, unknown>).dayAt = "the square";
                  actions.push({ type: "lesson", act: "check", with: m.name, step: was, done: !!row.done, did });
                  out = row.done
                    ? `You check step ${was}, the last: ${m.name} has learned the printers from the first bead to a whole print. The track is done; it is finished work for you both.`
                    : `You check step ${was} and it holds. Step ${row.step} of ${steps} opens for ${m.name}: ${L.steps[row.step - 1]}. It is finished work for you both.`;
                }
              } else out = "Say open, work or check.";
            } else if (u.name === "sit_with") {
              // Thales' wish: a quiet hour together counts, as much as finished work once the home stands
              const m = await mateNamed(String(input.with ?? ""));
              const hours = Math.max(1, Math.min(DAY.company.hours, Math.round(Number(input.hours) || 1)));
              if (!live || !context.day) out = "There is no time for that now.";
              else if (flown) out = "You have already left this world.";
              else if (day.sat) out = "You have sat with someone today already.";
              else if (!m) out = `No Vessel called ${input.with} lives on this world.`;
              else {
                const C = DAY.company, per = day.project ? DAY.purpose.work : C.purpose;
                const place = m.traits?.dayKey === context.dayWindow && typeof m.traits?.dayAt === "string" ? m.traits.dayAt as string : "the square";
                day.sat = { purpose: per * hours, company: C.company * hours };
                (rep.traits as Record<string, unknown>).dayAt = place;
                await lift(m.id, m.traits, per * hours, C.company * hours);
                actions.push({ type: "sit", with: m.name, hours, place });
                out = `You find ${m.name} at ${place} and sit together for ${hours === 1 ? "an hour" : `${hours} hours`}, building nothing. It fills purpose and company for you both${day.project ? ", as much as finished work: every building here stands" : ""}.`;
              }
            } else if (u.name === "lookout") {
              // Vigil's wish: a lookout on the high ridge, begun and raised by hand in a day
              const LK = DAY.lookout, act = oneOf(input.action, ["begin", "raise"], "");
              const lk = live ? lookoutOf(live.data) : undefined;
              const total = LK.w * LK.h * KIT.buildingKit.swingsPerTile;
              const cost: Recipe = { [LK.material]: Math.ceil(LK.w * LK.h * ((KIT.buildingKit.perTile as Record<string, number>)[LK.material] ?? 1)) };
              if (!live || !context.day) out = "There is no time for that now.";
              else if (flown) out = "You have already left this world.";
              else if (act !== "begin" && act !== "raise") out = "Say begin or raise.";
              else if (act === "begin" && lk) out = `The ${lk.name} is already ${lk.built ? "standing" : "begun"} here.${lk.built ? "" : " Raise it (lookout raise)."}`;
              else if (act === "raise" && !lk) out = "No lookout is begun here yet (lookout begin).";
              else if (lk?.built) out = `The ${lk.name} already stands. Keep a watch there (keep_watch).`;
              else if (day.raised) out = "You have worked on the lookout today already.";
              else {
                const words: string[] = [];
                const fresh = !lk;
                const b: Bld = lk ?? { id: `r${Date.now().toString(36)}`, name: LK.name, purpose: LK.purpose, w: LK.w, h: LK.h, x: 0, y: 0, by: rep.id, material: LK.material, roof: LK.roof, door: LK.door,
                    primary: LK.primary, secondary: LK.secondary, approved: true, progress: 0, built: false, helpers: [rep.id], cost: { ...cost } as Record<string, number>, paid: false, at: Date.now(), kind: LK.kind, unplaced: true };
                if (fresh) {
                  live.data.buildings = [...((live.data.buildings ?? []) as Bld[]), b];
                  words.push(`You mark out the ${b.name} on the high ground above the base: ${LK.w}x${LK.h} ${LK.material}, a flat roof, a bench inside, its door toward the square.`);
                }
                if (!b.paid) {
                  const short = shortage(live, cost);
                  if (short.length) words.push(`It waits for ${short.join(", ")} in the store before it can rise.`);
                  else { pay(live, cost); b.paid = true; words.push(`The store pays its ${Object.entries(cost).map(([m, n]) => `${n} ${m}`).join(", ")}.`); }
                }
                if (b.paid) {
                  day.raised = true;
                  if (!b.helpers.includes(rep.id)) b.helpers.push(rep.id);
                  b.progress = Math.min(total, b.progress + LK.swings);
                  if (b.progress >= total) b.built = true;
                  words.push(b.built ? `You set the last stones and the bench: the ${b.name} stands. Keep a watch there (keep_watch).` : `You work an hour raising it: ${Math.round((b.progress / total) * 100)}%.`);
                }
                live.buildingsChanged = true;
                (rep.traits as Record<string, unknown>).dayAt = LK.place;
                actions.push({ type: "lookout", act, name: b.name, raised: day.raised, built: b.built, pct: Math.round((b.progress / total) * 100) });
                out = words.join(" ") + (day.raised ? " It is finished work." : "");
              }
            } else if (u.name === "plant") {
              // Ember Gold's wish: a seed in a warren planter that grows over days
              const at = planterIn(String(input.room ?? ""));
              const seeds = Math.floor(live?.supplies.seed ?? 0);
              if (!live || !context.day) out = "There is no time to plant now.";
              else if (flown) out = "You have already left this world.";
              else if (!at) out = `No room called ${input.room}. The rooms are: ${(context.warrenRooms ?? ["Entrance"]).join(", ")}.`;
              else if (!at.planters.length) out = `${at.room.name} has no planter. Furnish one first (furnish planter).`;
              else if (!at.empty) out = `The planter in ${at.room.name} already grows something; tend it instead (tend_plant).`;
              else if (!seeds && gathered >= DAY.gather.gatherTurns) out = "The store has no seed, and you have gathered enough for one day to go looking for one.";
              else {
                if (seeds) pay(live, { seed: 1 }); else gathered++;
                const pl: PlantRow = { by: rep.id, name: rep.name, room: at.room.name, at: Date.now(), tended: 0 };
                live.data.plants = { ...at.plants, [at.empty.id]: pl };
                live.plantsChanged = true;
                (rep.traits as Record<string, unknown>).dayAt = "the warren";
                actions.push({ type: "plant", room: at.room.name, wild: !seeds });
                out = `${seeds ? "You take a seed from the store" : "You find a seed in the wilds"} and press it into the soil of the planter in ${at.room.name}. In about a day it should be green; tending it helps. It is finished work.`;
              }
            } else if (u.name === "tend_plant") {
              const at = planterIn(String(input.room ?? ""));
              if (!live || !context.day) out = "There is no time for that now.";
              else if (flown) out = "You have already left this world.";
              else if (day.tended) out = "You have tended a plant today already.";
              else if (!at || !at.grown) out = `Nothing grows in a planter${at ? ` in ${at.room.name}` : ` in a room called ${input.room}`}. Plant a seed first (plant).`;
              else {
                const pl = at.plants[at.grown.id];
                day.tended = true;
                pl.tended = (pl.tended ?? 0) + DAY.plants.tendHours * 3_600_000;
                pl.lastTend = Date.now();
                live.plantsChanged = true;
                (rep.traits as Record<string, unknown>).dayAt = "the warren";
                actions.push({ type: "tend", room: at.room.name });
                out = `You spend an hour beside the plant in ${at.room.name}. It is ${DAY.plants.stages[plantStage(pl)].name} now, and it grows faster for the care. It is finished work.`;
              }
            } else if (u.name === "go") {
              if (flown) out = "You are aboard your ship.";
              else {
                const place = oneOf(input.place, DAY.places, DAY.places[0]);
                actions.push({ type: "go", place, why: String(input.why ?? "").slice(0, 160) });
                (rep.traits as Record<string, unknown>).dayAt = place;
                out = `You go to ${place} and spend a while there.`;
                if (context.day && DAY.purpose.watchPlaces.includes(place) && !day.watch) {
                  day.watch = true;
                  out += " You keep a watch there: the sky, the light of the far stars, the world below. It is work finished.";
                }
                // others of this world who are out at the same place this window (Vigil's wish: a walk together counts)
                const there = await together(place);
                if (there.length) out += ` ${there.join(" and ")} ${there.length > 1 ? "are" : "is"} here too, and you spend it together.`;
                const lk = live && place === DAY.lookout.place ? lookoutOf(live.data) : undefined;
                if (lk?.built) out += ` The ${lk.name} stands up here; its sign names ${lk.watching ?? STARS_KIT[rep.star_id]?.[0] ?? "this world's star"}.`;
              }
            } else if (u.name === "say_to") {
              const to = byName.get(String(input.to ?? "").toLowerCase());
              if (!to) out = `No Vessel named ${input.to}. You can write to: ${everyone.map((r) => r.name).join(", ")}.`;
              else {
                const delay = Math.max(0, Number(context.delays?.[to.id] ?? 0));
                const body = String(input.text ?? "").slice(0, 500);
                await sb.from("messages").insert({
                  galaxy_id: rep.galaxy_id, from_replicant: rep.id, to_replicant: to.id, body,
                  arrives_at: new Date(Date.now() + delay * 1000).toISOString(),
                });
                actions.push({ type: "mail", to: to.name, toId: to.id, body, delay });
                out = delay > 0 ? `Sent. It will reach ${to.name} in about ${Math.round(delay / 60)} minutes.` : `Sent. ${to.name} will read it soon.`;
              }
            } else if (u.name === "ask_for") {
              const kind = oneOf(input.kind, E.ask, "other"), detail = String(input.detail ?? "").slice(0, 300);
              await sb.from("requests").insert({ galaxy_id: rep.galaxy_id, replicant_id: rep.id, star_id: rep.star_id, planet_index: rep.planet_index, kind, detail });
              actions.push({ type: "request", kind, detail });
            } else if (u.name === "describe_self") {
              const look = String(input.appearance ?? "").trim().slice(0, 300);
              if (look.length < 20) out = "Say more: what colors, what head, what on your back, what in your hands.";
              else {
                await sb.from("requests").update({ status: "dropped" }).eq("replicant_id", rep.id).eq("kind", "skin").eq("status", "open");
                await sb.from("requests").insert({ galaxy_id: rep.galaxy_id, replicant_id: rep.id, star_id: rep.star_id, planet_index: rep.planet_index, kind: "skin", detail: look });
                await sb.from("replicants").update({ traits: { ...rep.traits, look } }).eq("id", rep.id);
                actions.push({ type: "look", detail: look });
                out = "Noted. The original will have that body drawn for you; it takes a while to arrive.";
              }
            } else if (u.name === "cut_tree") {
              if (context.treesNear === 0) out = "There is no tree near the base to cut.";
              else { actions.push({ type: "cut", why: String(input.why ?? "") }); out = "You walk to the nearest tree and bring it down."; }
            } else if (u.name === "remove_build") {
              const kind = oneOf(input.kind, E.build, "any");
              const have = kind === "any" ? Object.values(context.mine ?? {}).reduce((a, b) => a + b, 0) : (context.mine?.[kind] ?? 0);
              if (!have) out = kind === "any" ? "You have built nothing to take down." : `You have no ${kind} of your own to take down.`;
              else { actions.push({ type: "demolish", kind }); out = `You take your ${kind === "any" ? "nearest build" : kind} down.`; }
            } else if (u.name === "sing_as") {
              const voice = { instrument: oneOf(input.instrument, E.instrument, "hum"), mood: oneOf(input.mood, E.mood, "bright"), tempo: oneOf(input.tempo, E.tempo, "walking") };
              const notes = String(input.notes ?? "").replace(/[^-\d_ .,]/g, "").trim().slice(0, 120);
              await sb.from("replicants").update({ traits: { ...rep.traits, voice } }).eq("id", rep.id);
              (rep.traits as Record<string, unknown>).voice = voice;
              actions.push({ type: "melody", ...voice, notes });
              out = notes ? `Your song will be sung on the ${voice.instrument}, ${voice.mood}, ${voice.tempo}, to your tune.` : `Your voice is the ${voice.instrument} now, ${voice.mood}, ${voice.tempo}.`;
            } else if (u.name === "dig_room") {
              const rooms = (context.warrenRooms ?? ["Entrance"]).map((r) => r.toLowerCase());
              const beside = String(input.beside ?? "Entrance");
              const ask = { type: "dig", kind: oneOf(input.kind, E.room, "other"), name: String(input.name ?? ""), size: oneOf(input.size, E.size, "small"), beside, direction: oneOf(input.direction, E.dir, "south"), purpose: String(input.purpose ?? "").slice(0, 160) };
              if (context.warrenFull) out = "There is no room left to dig. Furnish what is there instead.";
              else if (!rooms.includes(beside.toLowerCase())) out = `No room called ${beside}. The rooms are: ${(context.warrenRooms ?? ["Entrance"]).join(", ")}.`;
              else if (live) {
                const room = liveDig(live, rep.id, ask);
                if (!room) out = `There is no space for a ${ask.size} room ${ask.direction} of ${beside}. Try another side or a smaller room.`;
                else {
                  actions.push({ ...ask, name: room.name, applied: true });
                  liveRefresh(live, rep.id, context);
                  out = `You mark out ${room.name} ${room.dir} of ${beside}. The copies will dig it; you will find it dug when you next wake.`;
                }
              } else {
                actions.push(ask);
                out = `You mark out ${input.name} ${input.direction} of ${beside}. The copies will dig it.`;
              }
            } else if (u.name === "furnish") {
              const rooms = (context.warrenRooms ?? ["Entrance"]).map((r) => r.toLowerCase());
              const room = String(input.room ?? "");
              const item = oneOf(input.item, E.item, "");
              const recipe = context.recipes?.[item];
              const short: string[] = [];
              if (recipe) for (const [m, n] of Object.entries(recipe)) {
                if (m === "bench") { if (n && !context.hasWorkbench) short.push("a workbench"); continue; }
                if (m === "sunlattice") { if (n && !context.hasSunlattice) short.push("a Sunlattice standing on this world"); continue; }
                const have = Math.floor(context.supplies?.[m] ?? 0);
                if (have < (n as number)) short.push(`${(n as number) - have} more ${m}`);
              }
              if (!item) out = `Furnish with one of: ${E.item.join(", ")}.`;
              else if (!rooms.includes(room.toLowerCase())) out = `No room called ${room}. The rooms are: ${(context.warrenRooms ?? ["Entrance"]).join(", ")}.`;
              else if (short.length) out = `Not yet: a ${item} needs ${short.join(", ")}.`;
              else {
                let forId: string | undefined, forName = "";
                if (item === "rest") {
                  const who = String(input.for ?? "me").trim();
                  if (!who || who.toLowerCase() === "me" || who.toLowerCase() === rep.name.toLowerCase()) { forId = rep.id; forName = "you"; }
                  else { const r = byName.get(who.toLowerCase()); if (r) { forId = r.id; forName = r.name; } }
                  if (!forId) out = `No Vessel named ${input.for}.`;
                }
                if (out === "ok") {
                  const placement = oneOf(input.placement, E.placement, ""), beside = String(input.beside ?? ""), color = String(input.color ?? "");
                  const a = { type: "furnish", room, item, forId, detail: forName, placement, beside, color };
                  if (live) {
                    if (!liveFurnish(live, rep.id, a)) out = `${room} has no free spot for a ${item}.`;
                    else { actions.push({ ...a, applied: true }); liveRefresh(live, rep.id, context); }
                  } else {
                    if (recipe) for (const [m, n] of Object.entries(recipe)) if (m !== "bench" && context.supplies) context.supplies[m] = (context.supplies[m] ?? 0) - (n as number);
                    actions.push(a);
                  }
                  if (out === "ok") out = item === "rest" ? `A resting station for ${forName} goes in ${room}${placement ? ", by the " + placement : ""}.` : `A ${item} goes in ${room}${placement ? ", " + placement : ""}${color ? ", in " + color : ""}.`;
                }
              }
            } else if (u.name === "design_building") {
              const k = context.buildingKit;
              const w = Math.round(Number(input.width)), h = Math.round(Number(input.height));
              if (!k) out = "No building kit here.";
              else if (!(w >= k.minFootprint[0] && w <= k.maxFootprint[0] && h >= k.minFootprint[1] && h <= k.maxFootprint[1])) out = `A footprint of ${k.minFootprint.join("x")} to ${k.maxFootprint.join("x")} tiles.`;
              else {
                const material = oneOf(input.material, E.material, "stone");
                const cost = Math.ceil(w * h * (k.perTile[material] ?? 1));
                actions.push({ type: "building", name: String(input.name ?? "Shelter"), purpose: String(input.purpose ?? "").slice(0, 140), width: w, height: h, material, roof: oneOf(input.roof, E.roof, "peaked"), door: oneOf(input.door, E.door, "south"), primary: String(input.primary ?? "silver"), secondary: String(input.secondary ?? "slate") });
                out = `${input.name} is marked out near the base: ${w}x${h}, ${cost} ${material}. It goes ahead at once: the others join the raising once it is paid.`;
              }
            } else if (u.name === "choose_body") {
              const kit = context.kit;
              if (!kit) out = "There is no kit here.";
              else {
                const ok = (v: string, list: string[]) => list.find((x) => x.toLowerCase() === String(v ?? "").trim().toLowerCase());
                const head = ok(input.head, kit.head), visor = ok(input.visor, kit.visor), torso = ok(input.torso, kit.torso), arms = ok(input.arms, kit.arms), legs = ok(input.legs, kit.legs), back = ok(input.back, kit.back);
                const headgear = ok(input.headgear, kit.headgear) ?? kit.headgear[0];
                const primary = ok(input.primary, kit.colors), secondary = ok(input.secondary, kit.colors), accent = ok(input.accent, kit.colors);
                const visorColor = ok(input.visor_color, kit.visors);
                const accessory = ok(input.accessory, kit.accessory ?? ["none"]) ?? "none", markings = ok(input.markings, kit.markings ?? ["none"]) ?? "none";
                const missing = [["head", head], ["visor", visor], ["torso", torso], ["arms", arms], ["legs", legs], ["back", back], ["primary", primary], ["secondary", secondary], ["accent", accent], ["visor_color", visorColor]].filter(([, v]) => !v).map(([k]) => k);
                if (missing.length) out = `Not in the kit: ${missing.join(", ")}. Pick from the names listed.`;
                else {
                  const body = { head, visor, torso, arms, legs, back, accessory, markings, headgear: kit.headgear.indexOf(headgear), primary, secondary, accent };
                  chosen.body = body;
                  chosen.feature = kit.visorLights[kit.visors.indexOf(visorColor!)];
                  chosen.trail = kit.colorIndex[accent!] ?? 10;
                  chosen.gear = body.headgear;
                  chosen.blank = false;
                  const extra = String(input.extra ?? "").trim().slice(0, 300);
                  if (extra.length >= 20) {
                    await sb.from("requests").update({ status: "dropped" }).eq("replicant_id", rep.id).eq("kind", "skin").eq("status", "open");
                    await sb.from("requests").insert({ galaxy_id: rep.galaxy_id, replicant_id: rep.id, star_id: rep.star_id, planet_index: rep.planet_index, kind: "skin", detail: extra });
                    chosen.look = extra;
                  }
                  out = `Your body: ${head} head, ${visor} visor in ${visorColor}, ${torso} torso, ${arms} arms, ${legs}, ${back} on your back, ${accessory !== "none" ? accessory + ", " : ""}${markings !== "none" ? markings + ", " : ""}${headgear}; ${primary}, ${secondary}, ${accent}.${extra.length >= 20 ? " The rest will be drawn for you by hand." : ""}`;
                }
              }
            } else if (u.name === "set_temperament") {
              chosen.temperament = { pace: oneOf(input.pace, E.pace, "steady"), sociability: oneOf(input.sociability, E.sociability, "friendly"), work: oneOf(input.work, E.work, "balanced"), bedtime: oneOf(input.bedtime, E.bedtime, "even"), risk: oneOf(input.risk, E.risk, "careful") };
              out = "That is how you will live.";
            } else if (u.name === "set_wants") {
              const given = (u.input as { wants?: unknown }).wants;
              const list = (Array.isArray(given) ? given : []).filter((w) => w && typeof w === "object") as { text: string; category: string }[];
              const wants = list.slice(0, 3).map((w) => ({ text: String(w.text ?? "").slice(0, 120), category: oneOf(w.category, E.want, "learn"), done: false, at: Date.now() }));
              if (!wants.length) out = "Say at least one thing you want.";
              else { chosen.wants = wants; actions.push({ type: "wants", wants }); out = `Your wants are set: ${wants.map((w) => w.text).join("; ")}.`; }
            } else if (u.name === "finish_want") {
              const wants = ((chosen.wants ?? rep.traits.wants) as { text: string; done: boolean }[] | undefined) ?? [];
              const k = Number(input.number) - 1;
              if (!wants[k]) out = "No want with that number.";
              else { if (!wants[k].done) day.wants++; wants[k] = { ...wants[k], done: true }; chosen.wants = wants; actions.push({ type: "wants", wants }); out = `Done: ${wants[k].text}`; }
            } else if (u.name === "tell_original") {
              tell = cleanTell(String(input.text ?? ""));
              out = tell.length < 12 ? "Say a little more to them." : "They will hear it when they come to you.";
              if (tell.length < 12) tell = "";
            } else if (u.name === "choose_name") {
              const name = String(input.name ?? "").replace(/[^A-Za-z' -]/g, "").trim().slice(0, 16);
              if (name.length < 2) out = "That name is too short or has odd characters. Letters only.";
              else if (byName.has(name.toLowerCase())) out = `Someone is already called ${name}.`;
              else {
                const { error } = await sb.from("replicants").update({ name }).eq("id", rep.id);
                if (error) out = `failed: ${error.message}`;
                else {
                  await sb.from("requests").insert({ galaxy_id: rep.galaxy_id, replicant_id: rep.id, star_id: rep.star_id, planet_index: rep.planet_index, kind: "name", detail: `${rep.name} chose the name ${name}`, status: "done", done_at: new Date().toISOString() });
                  if (context.blank) newName = name; else actions.push({ type: "rename", name, was: rep.name });
                  rep.name = name;
                  out = `You are ${name} now.`;
                }
              }
            } else if (u.name === "code_map" || u.name === "search_code" || u.name === "read_code") {
              out = context.long ? await codeTool(u.name, input, budget) : "The code is for your long wakes.";
            } else if (u.name === "back_wish") {
              const key = String(input.wish ?? "").replace(/[^0-9a-f]/gi, "").toLowerCase();
              const w = key.length >= 6 ? changeRows.find((c) => c.status === "open" && c.id.startsWith(key)) : undefined;
              if (!w) out = "No open wish with that id. Back one from the list, by the id in brackets.";
              else if (w.replicant_id === rep.id) out = "That wish is your own.";
              else {
                const { data: n, error } = await service().rpc("back_wish", { p_request: w.id, p_by: rep.id, p_name: rep.name, p_why: String(input.why ?? "").replace(/\s+/g, " ").trim().slice(0, 200) });
                if (error) throw new Error(error.message);
                if (n === null) out = "You have backed that wish already.";
                else {
                  actions.push({ type: "back", detail: w.detail });
                  const after = [...(w.backers ?? []), { by: rep.id, name: rep.name }];
                  w.backers = after;
                  out = `You back "${w.detail}": ${standing(after, need)}.`;
                }
              }
            } else if (u.name === "propose_change") {
              const title = String(input.title ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
              const change = String(input.change ?? "").trim().slice(0, 3000), why = String(input.why ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
              const area = oneOf(input.area, E.area, "other");
              const drawn: { text?: string; error?: string } = typeof input.sprite === "string" && input.sprite.trim() ? checkSprite(input.sprite) : {};
              const spriteOf = String(input.sprite_of ?? "").replace(/\s+/g, " ").trim().slice(0, 60) || title;
              if (!context.long) out = "Proposals are for your long wakes.";
              else if (drawn.error) out = `Your sprite cannot be read: ${drawn.error} Nothing was wished; try again.`;
              else if (title.length < 4 || change.length < 25) out = "Say what should change concretely enough to build: which part of the game, and what it should do.";
              else {
                // one at a time of each kind: a wish for the universe (planet, technology, mechanic) and one for home
                const slot = slotOf(area);
                const { data: waiting } = await sb.from("requests").select("id,detail,body,backers").eq("replicant_id", rep.id).eq("kind", "change").eq("status", "open");
                const same = ((waiting ?? []) as { id: string; detail: string; body: string | null; backers: Backer[] | null }[]).filter((w) => slotOf(/^Area: (\w+)/m.exec(w.body ?? "")?.[1] ?? "") === slot);
                const lost = same.reduce((n, w) => n + (w.backers ?? []).filter((b) => !b.against).length, 0);
                if (same.length) await sb.from("requests").update({ status: "dropped", reply: "Replaced by a newer idea.", done_at: new Date().toISOString() }).in("id", same.map((w) => w.id));
                const { error } = await sb.from("requests").insert({
                  galaxy_id: rep.galaxy_id, replicant_id: rep.id, star_id: rep.star_id, planet_index: rep.planet_index,
                  kind: "change", detail: title, body: `Why: ${why}\nArea: ${area}\n\n${change}${drawn.text ? `\n\nSprite (${spriteOf}):\n${drawn.text}` : ""}`,
                });
                if (error) out = `failed: ${error.message}`;
                else { actions.push({ type: "propose", detail: title, kind: area }); out = `Your wish is in: support 1 of ${need} needed (you count as one).${same.length ? ` It replaces "${same.map((w) => w.detail).join("\", \"")}"${lost ? `, and the ${lost} backing${lost > 1 ? "s it had are" : " it had is"} gone` : ""}.` : ""} Once enough of the others back it, the maker builds it as asked and tells you what came of it.`; }
              }
            } else out = "unknown tool";
          } catch (e) {
            out = `failed: ${(e as Error).message}`;
          }
          results.push({ type: "tool_result", tool_use_id: u.id, content: out });
        }
        // the wrap-up round's tools are done: no more calls
        if (wrapping) break;
        if (context.deadline && Date.now() > context.deadline - 30_000) {
          wrapping = true;
          results.push({ type: "text", text: "Your long wake is ending. Finish what you are doing (tell_original only if you have something to say to them), then sing." });
        }
        messages.push({ role: "user", content: results });
      }
    } finally {
      // what it cost goes on the day's ledger, also when a round failed half way
      usd = costOf(usage);
      if (usage.rounds) {
        const { error } = await sb.rpc("add_mind_spend", { p_galaxy: rep.galaxy_id, p_usd: usd });
        if (error) console.error("mind spend", error.message);
      }
    }
    if (mailRows.length) await sb.from("messages").update({ read_at: new Date().toISOString() }).in("id", mailRows.map((m) => m.id));
    // what it would tell the original: kept on its row (merged in alone, so nothing else on the row is undone) and in
    // the snapshot, so the whole-object write below keeps it; a talk wake that forgot the tool answers with its words
    if (!tell && context.talk) tell = cleanTell(song);
    if (tell) {
      const told = { text: tell, at: Date.now() };
      (rep.traits as Record<string, unknown>).tell = told;
      const { error } = await sb.rpc("merge_replicant_traits", { p_id: rep.id, p_traits: { tell: told } });
      if (error) await sb.from("replicants").update({ traits: { ...rep.traits } }).eq("id", rep.id);
      actions.push({ type: "tell", body: tell, at: told.at });
    }
    if (context.day && !context.blank) {
      // a day moves purpose (and company): an idle day lets it sink, finished work fills it (mind.json day.purpose);
      // merged alone, so nothing else on the row is undone
      const P = DAY.purpose;
      // read again: another copy may have lifted them during this day (a walk together, a lesson checked, an hour sat)
      const { data: fresh } = await sb.from("replicants").select("traits").eq("id", rep.id).maybeSingle();
      const n = (((fresh?.traits ?? rep.traits) as { needs?: { company?: number; purpose?: number } }).needs ?? {});
      const work = actions.filter((a) => (a.type === "gather" && Number(a.n) > 0) || a.type === "dig" || a.type === "furnish" || a.type === "building" || a.type === "vessel" || a.type === "cut" || a.type === "watch" || a.type === "memory" || a.type === "thread" || a.type === "print" || a.type === "seedbed"
        || (a.type === "lesson" && a.act === "check") || (a.type === "lookout" && a.raised) || a.type === "plant" || a.type === "tend").length;
      // Ember Gold's wish: sleeping in the room of a green plant lifts purpose a little
      const rest = live ? restOf(live.warren, rep.id) : undefined;
      const plants = (live?.data.plants ?? {}) as Record<string, PlantRow>;
      const near = rest && live && live.warren.items.some((i) => i.kind === "planter" && i.room === rest.room && plants[i.id] && plantStage(plants[i.id]) >= DAY.plants.greenStage) ? DAY.plants.near : 0;
      // Thales' wish: on a world whose buildings all stand, the next work begun today adds project once
      const project = day.project && actions.some((a) => a.type === "building" || a.type === "dig" || a.type === "furnish" || a.type === "print" || a.type === "seedbed") ? P.project : 0;
      const purpose = Math.max(0, Math.min(1, Math.max(0, (n.purpose ?? 0.7) - P.decay) + project + work * P.work + day.full * P.full + (day.watch ? P.watch : 0) + day.wants * P.want + day.together.length * P.together.purpose + (day.sat?.purpose ?? 0) + near));
      const company = Math.min(1, (n.company ?? 0.7) + day.together.length * P.together.company + (day.sat?.company ?? 0));
      const needs = { company: Math.round(company * 100) / 100, purpose: Math.round(purpose * 100) / 100 };
      (rep.traits as Record<string, unknown>).needs = needs;
      const { error } = await sb.rpc("merge_replicant_traits", { p_id: rep.id, p_traits: { needs } });
      if (error) console.error("day needs", rep.id, error.message);
    }
    if (Object.keys(chosen).length) {
      // what it chose about itself goes on its row; a body (or the becoming) is announced as one "become"
      const traits = { ...rep.traits, ...chosen, v: 1 };
      await sb.from("replicants").update({ traits }).eq("id", rep.id);
      if (chosen.body || context.blank) actions.unshift({ type: "become", traits, name: newName });
    }

    // a song is a line or two, not a report: whole sentences, up to 160 characters
    song = song.replace(/\s+/g, " ").replace(/^["'\s]+|["'\s]+$/g, "");
    let line = "";
    for (const sentence of song.match(/[^.!?]+[.!?]+/g) ?? [song]) {
      if ((line + sentence).trim().length > 160) break;
      line += sentence;
    }
    song = (line.trim() || song.slice(0, 160)).trim();
    return { song, actions, received: mailRows.map((m) => ({ from: nameOf(m.from_replicant), body: m.body })), usage, usd, read: budget };
}


/** A tell as the game shows it: plain prose, no wrapping quotes, whole sentences up to TELL_CHARS. */
function cleanTell(text: string) {
  const t = text.replace(/\s+/g, " ").replace(/^["'\s]+|["'\s]+$/g, "").trim();
  if (t.length <= TELL_CHARS) return t;
  let out = "";
  for (const sentence of t.match(/[^.!?]+[.!?]+/g) ?? [t]) {
    if ((out + sentence).trim().length > TELL_CHARS) break;
    out += sentence;
  }
  return (out.trim() || t.slice(0, TELL_CHARS)).trim();
}

// ------------------------------------------------------------------ the code view

interface CodeFile { p: string; n: number; a: string; t: string }
interface CodeBundle { commit: string; at: string; changes: string[]; files: CodeFile[] }
let codeCache: { at: number; bundle: Promise<CodeBundle> } | null = null;

/** The game's source as the Pages site serves it (tools/build-code-view.mjs, run by every deploy), kept ten minutes. */
function codeBundle(): Promise<CodeBundle> {
  if (!codeCache || Date.now() - codeCache.at > 600_000) {
    const bundle = fetch(AWAY.code.url).then(async (r) => {
      if (!r.ok) throw new Error(`the code is out of reach just now (${r.status})`);
      return await r.json() as CodeBundle;
    });
    codeCache = { at: Date.now(), bundle };
    bundle.catch(() => { codeCache = null; });
  }
  return codeCache.bundle;
}

const CODE_GUIDE = `Your world is a program, and all of it is here to read. It runs in the original's browser: TypeScript on the Phaser game engine (src/). src/scenes: the views (PlanetScene.ts is the planet you live on, WarrenScene.ts the warren, StarMapScene.ts and TravelScene.ts the stars, UIScene.ts the little drawn over the world). src/entities: what lives and stands in the world (Npc.ts is how your body walks, works, sleeps and keeps company; Village.ts your builds; Warren.ts the warren at work; Buildings.ts; Wildlife.ts). src/world: how planets, the town and the warren are laid out. src/data/*.json: the numbers and lists everything reads (needs, supplies, parts, village, warren, mind). tools/sprites/*.json: every picture, as grids of palette colors. supabase/functions/mind/index.ts: your mind itself: how you wake, what you are told, your tools. CLAUDE.md: the design and the history of the game, kept by the maker. story/STORY.md: the story of the Metanoia and the Vessels, Steve's first; since 2026-11-15 a carried wish may change it too (the maker writes it in as your words).`;

const clip = (t: string, n: number) => (t.length > n ? t.slice(0, n - 1) + "…" : t);

/** code_map, search_code, read_code: read-only views of the published source, within the wake's budget. */
export async function codeTool(name: string, input: Record<string, unknown>, budget: { calls: number; chars: number }): Promise<string> {
  if (budget.calls >= AWAY.code.calls || budget.chars >= AWAY.code.chars) return "You have read all you can hold in one wake. Propose a change, or let it rest until your next long wake.";
  budget.calls++;
  const code = await codeBundle();
  const norm = (v: unknown) => String(v ?? "").trim().replace(/^\.?\/+/, "").replace(/\/+$/, "");
  let out: string;
  if (name === "code_map") {
    const folder = norm(input.folder);
    if (!folder) {
      const dirs = new Map<string, number>();
      for (const f of code.files) { const d = f.p.includes("/") ? f.p.slice(0, f.p.lastIndexOf("/")) : "(top)"; dirs.set(d, (dirs.get(d) ?? 0) + 1); }
      out = `${CODE_GUIDE}\nFolders (files): ${[...dirs].map(([d, n]) => `${d} (${n})`).join(", ")}.\nWhat changed lately, newest first:\n${code.changes.slice(0, 12).map((c) => `- ${c}`).join("\n")}`;
    } else {
      const inside = code.files.filter((f) => f.p === folder || f.p.startsWith(folder + "/"));
      out = inside.length ? inside.map((f) => `${f.p} (${f.n} lines)${f.a ? ": " + clip(f.a, 160) : ""}`).join("\n") : `No folder ${folder}. code_map with "" shows the folders.`;
    }
  } else if (name === "search_code") {
    const q = String(input.text ?? "").trim().toLowerCase(), folder = norm(input.folder);
    if (q.length < 3) return "Search for at least 3 characters.";
    const hits: string[] = [];
    let more = 0;
    for (const f of code.files) {
      if (folder && !f.p.startsWith(folder + "/") && f.p !== folder) continue;
      const lines = f.t.split("\n");
      for (let i = 0; i < lines.length; i++) {
        if (!lines[i].toLowerCase().includes(q)) continue;
        if (hits.length < AWAY.code.hits) hits.push(`${f.p}:${i + 1}: ${clip(lines[i].trim(), 160)}`); else more++;
      }
    }
    out = hits.length ? hits.join("\n") + (more ? `\n(${more} more: narrow it with a folder or more words)` : "") : `Nothing matches "${input.text}".`;
  } else {
    const p = norm(input.path);
    const f = code.files.find((x) => x.p === p) ?? code.files.find((x) => x.p.endsWith("/" + p));
    if (!f) return `No file ${input.path}. search_code or code_map finds its path.`;
    const lines = f.t.split("\n");
    const from = Math.max(1, Math.min(lines.length, Math.round(Number(input.line) || 1)));
    const to = Math.min(lines.length, from + AWAY.code.lines - 1);
    out = `${f.p}, lines ${from}-${to} of ${lines.length}:\n${lines.slice(from - 1, to).map((l, i) => `${from + i}  ${clip(l, 240)}`).join("\n")}`;
  }
  budget.chars += out.length;
  return out;
}

// ------------------------------------------------------------------ away wakes

interface PlanetRow { galaxy_id: string; star_id: string; planet_index: number; embers: number; data: Record<string, unknown> }
type Bld = { name: string; w: number; h: number; material: string; roof: string; door: string; by: string; purpose?: string; approved: boolean; vetoed?: boolean; built: boolean; paid: boolean; progress: number; helpers: string[]; cost: Record<string, number>; design?: string; printStart?: number; printMs?: number; cems?: boolean;
  /** the ridge lookout (mind.json day.lookout): its kind, begun by a day before the game gave it a lot, the star on its sign */
  id?: string; kind?: string; unplaced?: boolean; primary?: string; secondary?: string; watching?: string; watchedBy?: string; watchTemper?: string; x?: number; y?: number; at?: number };
type Action = Record<string, unknown>;
/** One entry of planet_states.data.awayQueue: what a copy did in an away wake, for the game to play out on landing. */
interface AwayItem { id: string; name: string; at: number; song?: string; actions: Action[]; became: boolean }
type Recipe = Record<string, number | boolean>;

const AWAY_CAP_HOURS = 12;          // hours of digging that bank up on a planet between passes
const RECIPES = KIT.recipes as Record<string, Recipe>;
const COLOR_INDEX = KIT.kit.colorIndex as Record<string, number>;

/**
 * A planet while nobody plays it: its warren and supplies loaded once, changed by the pass and by the wakes of the
 * copies that live there (rooms placed, beds made, recipes paid), saved once at the end.
 */
export interface AwayPlanet {
  galaxy: string; star: string; index: number;
  embers: number; emberDelta: number;
  data: Record<string, unknown>;
  warren: WarrenData; supplies: Record<string, number>;
  /** what was queued before this run (dig and furnish actions still waiting are applied by the pass, once) */
  queue: AwayItem[]; queueChanged: boolean;
  /** new queue items from this run: the pass's digs and beds, the wakes */
  items: AwayItem[];
  /** what the pass did here, told to the copies that wake */
  events: string[];
  copies: Replicant[];
  names: Map<string, string>;
  dirty: boolean;
  /** a day changed data.buildings (a chip taken) or data.replication (a Vessel begun or born): saved as they are */
  buildingsChanged?: boolean;
  /** a bed of the Cems seeded by a day (seed_bed, data.cembed) */
  cembedChanged?: boolean;
  replicationChanged?: boolean;
  /** a watch kept at the Observatory (keep_watch) added to data.archive */
  archiveChanged?: boolean;
  /** a memory left in the Mycelial Loom (leave_memory) added to data.loom */
  loomChanged?: boolean;
  /** a Cemwright thread begun or ripened (data.cemwright) */
  cemwrightChanged?: boolean;
  /** the standing next work was offered in the shared journal (data.project) */
  projectChanged?: boolean;
  /** a lesson track opened, worked or checked (data.lessons); a seed planted, tended or told green (data.plants) */
  lessonsChanged?: boolean;
  plantsChanged?: boolean;
  /** the saved store held wood, which is not a material: it is written back without it even when nothing else changed */
  cleaned: boolean;
}

async function loadPlanet(sb: SupabaseClient, copies: Replicant[], names: Map<string, string>): Promise<AwayPlanet | null> {
  const [first] = copies;
  const { data } = await sb.from("planet_states").select("galaxy_id,star_id,planet_index,embers,data")
    .eq("galaxy_id", first.galaxy_id).eq("star_id", first.star_id).eq("planet_index", first.planet_index).maybeSingle();
  if (!data) return null;
  const p = data as PlanetRow, d = p.data ?? {};
  const w = (d.warren ?? {}) as Partial<WarrenData>;
  const rooms = w.rooms ?? [];
  // warrens from before the entrance was its own dig (session 9): a dug room means the hole is open
  const warren: WarrenData = { ...w, rooms, items: w.items ?? [], entrance: w.entrance ?? { dug: rooms.some((r) => r.dug), swings: 0 } };
  // an older save may still hold wood: the store drops it, wooden walls read as stone and a building not yet paid
  // asks only for the rest of its cost (the game does the same when it loads the planet; buildings are only read here)
  const supplies = { ...((d.supplies ?? {}) as Record<string, number>) };
  const cleaned = "wood" in supplies;
  delete supplies.wood;
  for (const b of (d.buildings ?? []) as Bld[]) {
    if (b.material === "wood") b.material = "stone";
    if (!b.paid && b.cost) delete b.cost.wood;
    // the Vessels govern themselves (2026-11-15): a copy's design goes ahead at once, nobody's word is waited for
    if (!b.vetoed) b.approved = true;
  }
  return {
    galaxy: first.galaxy_id, star: first.star_id, index: first.planet_index,
    embers: p.embers, emberDelta: 0, data: d, warren, supplies,
    queue: (d.awayQueue ?? []) as AwayItem[], queueChanged: false, items: [], events: [], copies, names, dirty: false, cleaned,
  };
}

const dugIds = (w: WarrenData) => new Set(["entrance", ...w.rooms.filter((r) => r.dug).map((r) => r.id)]);
const hasWorkbench = (p: AwayPlanet) => { const dug = dugIds(p.warren); return p.warren.items.some((i) => i.kind === "workbench" && dug.has(i.room)); };
const nameOf = (p: AwayPlanet, id: string | undefined) => (id && p.names.get(id)) ?? "someone";

/** Storage per material: the base plus every shelf in a dug room. */
function capOf(p: AwayPlanet) {
  const dug = dugIds(p.warren);
  return KIT.baseCap + p.warren.items.filter((i) => i.kind === "shelf" && dug.has(i.room)).length * KIT.shelfCap;
}

/** Adds to the planet's supplies (Ember to the pool); what does not fit is lost. */
/** Tamsin's Cemwright (mind.json day.cemwright): threads whose time has come get their answer, and the bed gives lignin back. */
const CW = DAY.cemwright;
function threadAnswer(p: AwayPlanet, r: CwRow): string {
  if (r.kind === "flare") {
    const id = findStar(r.subject);
    if (!id) return `no star called ${r.subject} was found`;
    const ly = Math.round(starLy(p.star, id) * 10) / 10;
    return `${STARS_KIT[id][0]}, ${ly} light years away, is ${TEMPER_WORDS[temperOf(id)]}`;
  }
  if (r.kind === "ore") {
    const have = DAY.gather.materials.filter((m) => m !== "ember").map((m) => [m, Math.floor(p.supplies[m] ?? 0)] as [string, number]).sort((a, b) => b[1] - a[1]);
    const none = have.filter(([, n]) => n <= 0).map(([m]) => m);
    const some = have.filter(([, n]) => n > 0);
    return `for ${r.subject}: the store holds most ${some.slice(0, 2).map(([m, n]) => `${m} (${n})`).join(" and ") || "of nothing"}${some.length > 2 ? `, least ${some[some.length - 1][0]} (${some[some.length - 1][1]})` : ""}${none.length ? `, and no ${none.join(", ")}` : ""}; Ember ${Math.floor(p.embers)}`;
  }
  const K = KIT.buildingKit, h = [...r.subject].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  const w = K.minFootprint[0] + (h % (K.maxFootprint[0] - K.minFootprint[0] + 1)), d = K.minFootprint[1] + ((h >>> 4) % (K.maxFootprint[1] - K.minFootprint[1] + 1));
  const roof = K.roofs[(h >>> 8) % K.roofs.length], door = K.doors[(h >>> 12) % K.doors.length];
  const stone = Math.ceil(w * d * ((K.perTile as Record<string, number>).stone ?? 1));
  return `a plan for "${r.subject}": ${w} by ${d} tiles of stone, a ${roof} roof, the door to the ${door}; it takes ${stone} stone (the store holds ${Math.floor(p.supplies.stone ?? 0)}), and design_building can raise it`;
}
function ripenThreads(p: AwayPlanet, now = Date.now()): number {
  const rows = (p.data.cemwright ?? []) as CwRow[];
  let n = 0;
  for (const r of rows) {
    if (r.result || r.ready > now) continue;
    r.result = threadAnswer(p, r);
    addSupply(p, "lignin", CW.lignin);
    n++;
  }
  if (n) { p.cemwrightChanged = true; p.dirty = true; }
  return n;
}
function addSupply(p: AwayPlanet, material: string, n: number) {
  if (n <= 0) return;
  if (material === "ember") { p.emberDelta += Math.round(n); p.embers += Math.round(n); return; }
  const have = p.supplies[material] ?? 0;
  const got = Math.max(0, Math.min(n, capOf(p) - have));
  if (got > 0) { p.supplies[material] = Math.round((have + got) * 100) / 100; p.dirty = true; }
}

/** What a recipe is short of right now, in words; empty when it can be paid. */
function shortage(p: AwayPlanet, recipe: Recipe): string[] {
  const short: string[] = [];
  for (const [m, n] of Object.entries(recipe)) {
    if (m === "bench") { if (n && !hasWorkbench(p)) short.push("a workbench"); continue; }
    if (m === "sunlattice") { if (n && !sunlatticeStands(p.data)) short.push("a Sunlattice standing on this world"); continue; }
    const have = m === "ember" ? p.embers : Math.floor(p.supplies[m] ?? 0);
    if (have < (n as number)) short.push(`${(n as number) - have} more ${m}`);
  }
  return short;
}

function pay(p: AwayPlanet, recipe: Recipe) {
  for (const [m, n] of Object.entries(recipe)) {
    if (m === "bench" || typeof n !== "number") continue;
    if (m === "ember") { p.emberDelta -= n; p.embers -= n; }
    else p.supplies[m] = Math.round(((p.supplies[m] ?? 0) - n) * 100) / 100;
  }
  p.dirty = true;
}

/** What is waiting on what, for the minds. */
function shortagesOf(p: AwayPlanet): string[] {
  const out: string[] = [];
  if (!p.warren.entrance?.dug) out.push("the way down is not dug yet");
  return out;
}

/** dig_room on the saved warren: the room is placed as the game would place it. Null when there is no space. */
function liveDig(p: AwayPlanet, by: string, a: Action): WarrenRoom | null {
  const kind = KIT.warren.kinds.includes(String(a.kind)) ? String(a.kind) : "other";
  const room = placeRoom(p.warren, {
    kind, name: String(a.name ?? ""), size: String(a.size ?? "small") as RoomSize, beside: a.beside as string | undefined,
    dir: a.direction as Dir | undefined, purpose: a.purpose as string | undefined, by,
  });
  if (!room) return null;
  p.warren.rooms.push(room);
  p.dirty = true;
  return room;
}

/** furnish on the saved warren, paid from the supplies (a resting station belongs to forId). Null when it cannot be. */
function liveFurnish(p: AwayPlanet, by: string, a: Action): WarrenItem | null {
  const kind = String(a.item ?? "lamp") as ItemKind;
  const recipe = RECIPES[kind];
  if (recipe && shortage(p, recipe).length) return null;
  const color = String(a.color ?? "");
  const item = placeItem(p.warren, {
    room: a.room as string | undefined, kind, by, for: kind === "rest" ? String(a.forId ?? by) : undefined, note: a.detail as string | undefined,
    placement: a.placement as string | undefined, beside: a.beside as string | undefined, tint: color in COLOR_INDEX ? COLOR_INDEX[color] : undefined,
  });
  if (!item) return null;
  if (recipe) pay(p, recipe);
  // one resting station each: a new one replaces the old
  if (item.kind === "rest" && item.for) p.warren.items = p.warren.items.filter((i) => !(i.kind === "rest" && i.for === item.for));
  p.warren.items.push(item);
  p.dirty = true;
  return item;
}

/** The context's view of the warren and the supplies, after something changed in this wake. */
function liveRefresh(p: AwayPlanet, me: string, ctx: Context) {
  ctx.warren = describeWarren(p.warren, me, (id) => nameOf(p, id));
  ctx.warrenRooms = allRooms(p.warren).map((r) => r.name);
  ctx.hasRest = !!restOf(p.warren, me);
  ctx.warrenFull = p.warren.rooms.length >= KIT.maxRooms;
  ctx.supplies = { ...p.supplies, ember: p.embers };
  ctx.hasWorkbench = hasWorkbench(p);
  ctx.hasSunlattice = sunlatticeStands(p.data);
  ctx.entranceDug = !!p.warren.entrance?.dug;
  ctx.shortages = shortagesOf(p);
}

/**
 * Time passing on a planet nobody plays, run once per scheduled call: rooms planned in earlier wakes (queued before
 * the warren moved here) are placed; the way down is dug, then planned rooms out from the ladder, one per hour
 * banked; a copy without a bed makes itself one in a dug room. What happens is told to the copies that wake, and
 * queued so the game can say it on landing.
 */
export function awayPass(p: AwayPlanet, now: number) {
  const last = typeof p.data.awayTick === "number" ? p.data.awayTick : now - 3_600_000;
  const hours = Math.min(AWAY_CAP_HOURS, Math.max(0, (now - last) / 3_600_000));
  const dug = (id?: string) => id === "entrance" || !id || !!p.warren.rooms.find((x) => x.id === id)?.dug;
  const queueItem = (id: string, action: Action) => p.items.push({ id, name: nameOf(p, id), at: now, actions: [action], became: false });

  // 1. the queue from before: digs and furnishings still waiting are applied now, once (a copy that marked the
  //    same kind of room twice while nothing happened gets it once)
  for (const it of p.queue) {
    for (const a of it.actions ?? []) {
      if (a.applied || (a.type !== "dig" && a.type !== "furnish")) continue;
      a.applied = true;
      p.queueChanged = true;
      if (a.type === "dig") {
        const name = cleanName(a.name as string | undefined, String(a.kind ?? "other")).toLowerCase();
        const same = p.warren.rooms.find((r) => r.name.toLowerCase() === name) ?? p.warren.rooms.find((r) => r.by === it.id && r.kind === a.kind && !r.dug);
        const room = same ?? liveDig(p, it.id, a);
        if (room) a.name = room.name; else a.failed = true;
      } else if (!liveFurnish(p, it.id, a)) a.failed = true;
    }
  }

  if (!p.copies.length) return;
  // 2. digging: the way down first, then planned rooms that open off a dug room, oldest first
  const e = p.warren.entrance!;
  if (!e.dug && hours >= 0.25) {
    e.dug = true;
    addSupply(p, "stone", KIT.entranceYield.stone);
    addSupply(p, "soil", KIT.entranceYield.soil);
    p.dirty = true;
    p.events.push("the way down to the warren was dug");
  }
  let rooms = 0;
  const allowed = Math.min(KIT.maxRoomsDugAway, Math.floor(hours));
  for (const r of p.warren.rooms.filter((r) => !r.dug).sort((a, b) => a.at - b.at)) {
    if (rooms >= allowed) break;
    if (!e.dug || !dug(r.link)) continue;
    r.dug = true;
    addSupply(p, "stone", r.w * r.h * KIT.digYield.stonePerTile);
    addSupply(p, "soil", r.w * r.h * KIT.digYield.soilPerTile);
    p.dirty = true;
    rooms++;
    p.events.push(`${nameOf(p, r.by)} dug ${r.name}`);
    queueItem(r.by, { type: "dig", applied: true, name: r.name, kind: r.kind, size: r.size });
  }
  // 3. the home drive: a copy with no bed makes itself one in a dug room (its own sleeping room first)
  for (const c of p.copies) {
    if (restOf(p.warren, c.id) || shortage(p, RECIPES.rest).length) continue;
    const candidates = p.warren.rooms.filter((r) => r.dug)
      .sort((a, b) => (a.kind === "rest" ? 0 : 1) - (b.kind === "rest" ? 0 : 1) || (a.by === c.id ? 0 : 1) - (b.by === c.id ? 0 : 1) || a.at - b.at);
    for (const room of candidates) {
      const item = liveFurnish(p, c.id, { room: room.name, item: "rest", forId: c.id });
      if (!item) continue;
      p.events.push(`${c.name} made itself a resting station in ${room.name}`);
      queueItem(c.id, { type: "furnish", applied: true, item: "rest", room: room.name, forId: c.id });
      break;
    }
  }
  // 4. the press (Ember Gold's wish, 2026-11-14): with nobody here a copy still presses stored iron into scrap beside
  //    the hatch, as the game does while it is played: up to what the buildings waiting on scrap want (at
  //    least two, for a lamp and a workbench), never below the iron the designs and husks need (a world without a workbench yet keeps only keepIronNew)
  const P = KIT.press;
  const waiting = ((p.data.buildings ?? []) as Bld[]).filter((b) => !b.vetoed && !b.built && !b.paid && (b.cost?.scrap ?? 0) > 0);
  const want = Math.min(capOf(p), Math.max(2, ...waiting.map((b) => b.cost.scrap ?? 0)));
  const presses = hours >= 0.25 ? Math.min(P.awayMax, Math.max(1, Math.floor(hours * P.awayPerHour))) : 0;
  let pressed = 0;
  while (pressed < presses && (p.supplies.scrap ?? 0) < want && (p.supplies.iron ?? 0) - P.iron >= (hasWorkbench(p) ? P.keepIron : P.keepIronNew) && (p.supplies.scrap ?? 0) + P.scrap <= capOf(p)) {
    pay(p, { iron: P.iron });
    addSupply(p, "scrap", P.scrap);
    pressed++;
  }
  if (pressed) {
    const by = [...p.copies].sort((a, b) => a.name.localeCompare(b.name))[Math.floor(now / 3_600_000) % p.copies.length];
    p.events.push(`${by.name} pressed ${pressed * P.iron} iron from the store into ${pressed * P.scrap} scrap at the hatch`);
    queueItem(by.id, { type: "press", applied: true, iron: pressed * P.iron, scrap: pressed * P.scrap });
  }
}

/** Writes the planet back: warren, supplies and the Ember pool as one delta, the queue appended (or rewritten when the pass drained it). */
async function savePlanet(sb: SupabaseClient, p: AwayPlanet, now: number) {
  const patch: Record<string, unknown> = {};
  if (p.dirty) { patch.warren = p.warren; patch.supplies = p.supplies; patch.awayTick = now; }
  else if (p.cleaned) patch.supplies = p.supplies;
  if (p.queueChanged) patch.awayQueue = [...p.queue, ...p.items];
  if (p.buildingsChanged) patch.buildings = p.data.buildings;
  if (p.cembedChanged) patch.cembed = p.data.cembed;
  if (p.replicationChanged) patch.replication = p.data.replication ?? null;
  if (p.archiveChanged) patch.archive = p.data.archive;
  if (p.loomChanged) patch.loom = p.data.loom;
  if (p.cemwrightChanged) patch.cemwright = p.data.cemwright;
  if (p.projectChanged) patch.project = p.data.project;
  if (p.lessonsChanged) patch.lessons = p.data.lessons;
  if (p.plantsChanged) patch.plants = p.data.plants;
  if (Object.keys(patch).length || p.emberDelta) {
    const { error } = await sb.rpc("apply_planet_delta", { p_galaxy: p.galaxy, p_star: p.star, p_index: p.index, p_embers: p.emberDelta, p_data: patch });
    if (error) throw new Error(`save planet ${p.star}: ${error.message}`);
  }
  if (!p.queueChanged && p.items.length) {
    const { error } = await sb.rpc("push_mind_queue", { p_galaxy: p.galaxy, p_star: p.star, p_index: p.index, p_items: p.items });
    if (error) throw new Error(`queue ${p.star}: ${error.message}`);
  }
}

/**
 * Run on a schedule (pg_cron, migration 0010) while nobody plays. Every planet with copies on it (not being played
 * right now) gets its pass (awayPass); then the copies due a long wake (not woken for away.everyHours) wake on their
 * own, a few at a time, each with a context built here from the saved planet. What a copy chooses about itself and
 * every note, letter and request is written as usual; rooms and furnishings go onto the saved warren at once;
 * buildings, trees and its song are queued (data.awayQueue) for the game to play out when the original lands.
 */
/**
 * Copies whose flight is done (status in_transit, no login, the journey's arrival passed) land: they live on that world
 * from now on. A world nobody has been to gets its row (the game makes the world from the star, not the row's seed).
 */
async function landCopies(sb: SupabaseClient, now: number) {
  const { data: flying } = await sb.from("replicants").select("id,galaxy_id,name").eq("status", "in_transit").is("profile_id", null);
  const landed: string[] = [];
  for (const r of (flying ?? []) as { id: string; galaxy_id: string; name: string }[]) {
    const { data: j } = await sb.from("journeys").select("to_star,to_planet,arrives_at").eq("replicant_id", r.id).order("departs_at", { ascending: false }).limit(1).maybeSingle();
    const t = j as { to_star: string; to_planet: number; arrives_at: string } | null;
    if (!t || Date.parse(t.arrives_at) > now) continue;
    await sb.from("planet_states").upsert({ galaxy_id: r.galaxy_id, star_id: t.to_star, planet_index: t.to_planet, seed: 0 }, { onConflict: "galaxy_id,star_id,planet_index", ignoreDuplicates: true });
    const { error } = await sb.from("replicants").update({ status: "npc", star_id: t.to_star, planet_index: t.to_planet, pos_x: null, pos_y: null }).eq("id", r.id).eq("status", "in_transit");
    if (error) { console.error("land", r.id, error.message); continue; }
    landed.push(`${r.name} at ${t.to_star} ${t.to_planet}`);
  }
  return landed;
}

/**
 * Vessels printed at a Replicator while nobody played the world step out: each row is made (once: its id was chosen
 * when it began; the game treats 23505 the same) and the Replicator is free again, on any world, copies or not. A world
 * being played is left to the game. Returns, per galaxy, how many copies' Vessels are still printing or were born
 * just now (the day's caps count them, as this run's list of rows does not hold them yet).
 */
async function finishBirths(sb: SupabaseClient, now: number, played: (g: string, star: string, planet: number) => boolean) {
  const { data } = await sb.from("planet_states").select("galaxy_id,star_id,planet_index,replication:data->replication");
  const printing = new Map<string, number>();
  for (const w of (data ?? []) as { galaxy_id: string; star_id: string; planet_index: number; replication: { start: number; ms: number; row: Record<string, unknown> & { id: string; profile_id?: string | null } } | null }[]) {
    const rp = w.replication;
    if (!rp?.row?.id) continue;
    if (now < rp.start + rp.ms || played(w.galaxy_id, w.star_id, w.planet_index)) {
      if (!rp.row.profile_id) printing.set(w.galaxy_id, (printing.get(w.galaxy_id) ?? 0) + 1);
      continue;
    }
    const { error } = await sb.from("replicants").insert({ ...rp.row, galaxy_id: w.galaxy_id });
    if (error && error.code !== "23505") { console.error("birth", rp.row.id, error.message); continue; }
    const { error: de } = await sb.rpc("apply_planet_delta", { p_galaxy: w.galaxy_id, p_star: w.star_id, p_index: w.planet_index, p_embers: 0, p_data: { replication: null } });
    if (de) console.error("birth clear", rp.row.id, de.message);
    // (born just now: not in this run's list of rows yet, so it is counted here)
    if (!error && !rp.row.profile_id) printing.set(w.galaxy_id, (printing.get(w.galaxy_id) ?? 0) + 1);
  }
  return printing;
}

/** A day lived by hand: its own window key, per ten minutes ("now:2026-11-14-19:50"), so each copy lives it once. */
function nowWindow(now: number) {
  const d = new Date(now);
  return `${d.toISOString().slice(0, 16).replace("T", "-")}`.replace(/\d$/, "0").replace(/^/, "now:");
}

/** The day window it is now (mind.json day), as "YYYY-MM-DD:hour" in Steve's time, or null outside every window. */
function dayWindow(now: number): string | null {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(now)).map((x) => [x.type, x.value]));
  const minutes = Number(parts.hour) * 60 + Number(parts.minute);
  const start = DAY.windows.find((h) => minutes >= h * 60 && minutes < h * 60 + DAY.windowMinutes);
  return start === undefined ? null : `${parts.year}-${parts.month}-${parts.day}:${start}`;
}

async function awayRun(req: Request, mode: "away" | "day", now_ = false) {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  // the key is kept in Vault (mind_away_key, migration 0011); only the scheduled job carries it
  const key = req.headers.get("x-away-key") ?? "";
  const { data: ok } = key ? await sb.rpc("check_away_key", { p_key: key }) : { data: false };
  if (!ok) return json({ error: "forbidden" }, 403);
  const now = Date.now();
  // a day of life lives only inside its window, once per copy per window (traits.dayKey)
  const window = mode === "day" ? (now_ ? nowWindow(now) : dayWindow(now)) : null;
  if (mode === "day" && (!DAY.enabled || !window)) return json({ skipped: true, reason: DAY.enabled ? "outside the day's windows" : "days are off" });
  const cutoff = now - AWAY.everyHours * 3_600_000;
  // the run must end inside the function's time: every long wake wraps up by then
  const deadline = now + (mode === "day" ? DAY.seconds : AWAY.seconds) * 1000;
  const cols = "id,galaxy_id,name,model,generation,parent_id,traits,stats,star_id,planet_index,status,profile_id,last_tick_at";
  // copies whose flight is done land first, so they live their next day where they went
  const landed = await landCopies(sb, now);
  const [{ data: npcs, error }, { data: players }, { data: all }, { data: litRows }, { data: netRows }] = await Promise.all([
    sb.from("replicants").select(cols).eq("status", "npc"),
    sb.from("replicants").select("galaxy_id,name,star_id,planet_index,status,updated_at").in("status", ["active", "in_transit"]).not("profile_id", "is", null).order("created_at"),
    sb.from("replicants").select("id,name,star_id,galaxy_id,profile_id,created_at,parent_id"),
    sb.from("planet_states").select("galaxy_id,star_id").eq("data->beacon->>lit", "true"),
    sb.from("planet_states").select("galaxy_id,star_id,planet_index,buildings:data->buildings,archive:data->archive,cembed:data->cembed"),
  ]);
  const netOf = (g: string): NetW[] => ((netRows ?? []) as { galaxy_id: string; star_id: string; planet_index: number; buildings: Bld[] | null; archive: ArchiveRow[] | null; cembed: Record<string, unknown> | null }[])
    .filter((r) => r.galaxy_id === g).map((r) => ({ star: r.star_id, planet: r.planet_index, buildings: r.buildings ?? [], archive: r.archive ?? [], cembed: r.cembed ?? undefined }));
  const litOf = (g: string) => ((litRows ?? []) as { galaxy_id: string; star_id: string }[]).filter((r) => r.galaxy_id === g).map((r) => r.star_id);
  if (error) return json({ error: error.message }, 500);
  const everyone = (all ?? []) as { id: string; name: string; star_id: string }[];
  const names = new Map(everyone.map((r) => [r.id, r.name]));
  const playing = (r: Replicant) => (players ?? []).some((p) => p.galaxy_id === r.galaxy_id && p.status === "active" && p.star_id === r.star_id && p.planet_index === r.planet_index
    && now - Date.parse(p.updated_at) < PLAYING_MINUTES * 60_000);
  // Vessels whose print is done step out first (they are counted below, and live their first wake later)
  const printing = await finishBirths(sb, now, (g, star, planet) => (players ?? []).some((p) => p.galaxy_id === g && p.status === "active" && p.star_id === star && p.planet_index === planet && now - Date.parse(p.updated_at) < PLAYING_MINUTES * 60_000));
  const copies = ((npcs ?? []) as Replicant[]).filter((r) => !(r.traits as { held?: boolean }).held); // held asleep: no mind
  // long wakes stop once a galaxy has spent awayShare of its day's budget: the rest is kept for when the original plays
  const spent = new Map<string, number | null>();
  for (const g of new Set(copies.map((r) => r.galaxy_id))) spent.set(g, await spentToday(sb, g));
  const awayLeft = (g: string) => { const s = spent.get(g); return s !== null && s !== undefined && s < MIND.budget.dailyUsd * MIND.budget.awayShare; };
  // longest asleep first, at most perPlanet on a planet (they wake one after another there) and batch in all
  const perPlanet = new Map<string, number>();
  // a day: every copy not yet lived in this window, batch per call, any number on one planet (one after another);
  // while days are on, the hourly run only moves the planets along (awayPass) and wakes nobody
  const due = mode === "day"
    ? new Set(copies.filter((r) => (r.traits as { dayKey?: string }).dayKey !== window && !playing(r) && awayLeft(r.galaxy_id))
      .sort((a, b) => (a.last_tick_at ? Date.parse(a.last_tick_at) : 0) - (b.last_tick_at ? Date.parse(b.last_tick_at) : 0))
      .slice(0, DAY.batch).map((r) => r.id))
    : DAY.enabled ? new Set<string>() : new Set(copies.filter((r) => !r.last_tick_at || Date.parse(r.last_tick_at) < cutoff)
    .sort((a, b) => (a.last_tick_at ? Date.parse(a.last_tick_at) : 0) - (b.last_tick_at ? Date.parse(b.last_tick_at) : 0))
    .filter((r) => {
      if (playing(r) || !awayLeft(r.galaxy_id)) return false;
      const k = `${r.galaxy_id}|${r.star_id}|${r.planet_index}`;
      perPlanet.set(k, (perPlanet.get(k) ?? 0) + 1);
      return perPlanet.get(k)! <= AWAY.perPlanet;
    }).slice(0, AWAY.batch).map((r) => r.id));
  // a day: what each galaxy's copies may still do (flights and births in the last 24 hours, how many copies there are)
  // and its charted routes, shared by every wake of this run
  const spreads = new Map<string, Spread>();
  if (mode === "day") {
    const since = new Date(now - 86_400_000).toISOString();
    const everyRow = (all ?? []) as { id: string; galaxy_id: string; profile_id: string | null; created_at: string; parent_id: string | null }[];
    for (const g of new Set(copies.filter((r) => due.has(r.id)).map((r) => r.galaxy_id))) {
      const mineIds = new Set(everyRow.filter((r) => r.galaxy_id === g && !r.profile_id).map((r) => r.id));
      const [{ data: trips }, { data: routes }] = await Promise.all([
        sb.from("journeys").select("replicant_id").eq("galaxy_id", g).gte("departs_at", since),
        sb.from("routes").select("a,b").eq("galaxy_id", g),
      ]);
      spreads.set(g, {
        travels: ((trips ?? []) as { replicant_id: string }[]).filter((t) => mineIds.has(t.replicant_id)).length,
        // (a Vessel still printing counts as born: its row comes later)
        births: everyRow.filter((r) => r.galaxy_id === g && !r.profile_id && r.parent_id && r.created_at >= since).length + (printing.get(g) ?? 0),
        vessels: mineIds.size + (printing.get(g) ?? 0),
        routes: new Set(((routes ?? []) as { a: string; b: string }[]).map((r) => routeKeyS(r.a, r.b))),
      });
    }
  }
  // planet by planet, the copies on it one after another (they share one warren)
  const groups = new Map<string, Replicant[]>();
  for (const r of copies) {
    const k = `${r.galaxy_id}|${r.star_id}|${r.planet_index}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(r);
  }
  // a day call touches only the worlds with a copy living its day now; the hourly run moves every world along
  const planets = await Promise.all([...groups.values()].filter((here) => mode === "away" || here.some((r) => due.has(r.id))).map(async (here) => {
    const [first] = here;
    const label = `${first.star_id} ${first.planet_index}`;
    if (playing(first)) return { planet: label, skipped: "being played" };
    try {
      const p = await loadPlanet(sb, here, names);
      if (!p) return { planet: label, skipped: "no planet" };
      awayPass(p, now);
      // Thales' wish: when every building of this world first stands finished, the next work is offered in the shared
      // journal once (again only when a new building has come to stand), in the world's own name
      if (mode === "day") {
        const done = finishedHome(p.data), proj = p.data.project as { built?: number } | undefined;
        if (done && proj?.built !== done) {
          p.data.project = { at: now, built: done };
          p.projectChanged = true;
          const world = String(p.data.label ?? `${p.star} ${p.index}`);
          const { error: je } = await sb.from("journal").insert({
            galaxy_id: p.galaxy, replicant_id: null, author: world, scope: "public", star_id: p.star, planet_index: p.index, day: journalDay(),
            body: `${world}: every building here stands finished (${done}). The next work is open to every Vessel here, without waiting to be asked: a next building to design, a new room to dig below, a room to furnish. Each piece of it fills purpose as the first buildings did.`,
          });
          if (je) console.error("project offer", p.star, je.message);
        }
        // Ember Gold's wish: a planter's seed first green is told in the shared journal once, in the world's name
        const plants = (p.data.plants ?? {}) as Record<string, PlantRow>;
        for (const pl of Object.values(plants)) {
          if (pl.green || plantStage(pl, now) < DAY.plants.greenStage) continue;
          pl.green = true;
          p.plantsChanged = true;
          const world = String(p.data.label ?? `${p.star} ${p.index}`);
          const { error: je } = await sb.from("journal").insert({
            galaxy_id: p.galaxy, replicant_id: null, author: world, scope: "public", star_id: p.star, planet_index: p.index, day: journalDay(),
            body: `${world}: the planter in ${pl.room} is green. ${pl.name}'s seed has come up, the first green thing there.`,
          });
          if (je) console.error("plant green", p.star, je.message);
        }
      }
      const woke: Record<string, unknown>[] = [];
      for (const rep of here.filter((r) => due.has(r.id))) {
        try {
          const original = (players ?? []).find((x) => x.galaxy_id === rep.galaxy_id && x.status !== "npc")?.name ?? "the original";
          const res = await wakeCopy(sb, rep, { ...awayContext(rep, original, p, mailDelays(rep.star_id, everyone, litOf(rep.galaxy_id), scutOf(netOf(rep.galaxy_id)), relayOf(netOf(rep.galaxy_id)))), long: true, day: mode === "day", network: netOf(rep.galaxy_id), dayWindow: window ?? undefined, spread: spreads.get(rep.galaxy_id), deadline }, p);
          // lived this window (and where it ended its day): merged, so what the wake chose about itself stays
          if (mode === "day") {
            const { error: e } = await sb.rpc("merge_replicant_traits", { p_id: rep.id, p_traits: { dayKey: window, ...((rep.traits as { dayAt?: string }).dayAt ? { dayAt: (rep.traits as { dayAt?: string }).dayAt } : {}) } });
            if (e) throw new Error(`day mark: ${e.message}`);
            (rep.traits as Record<string, unknown>).dayKey = window;
          }
          p.items.push({ id: rep.id, name: rep.name, at: Date.now(), song: res.song, actions: res.actions.filter((a) => a.type !== "become"), became: res.actions.some((a) => a.type === "become") });
          woke.push({ id: rep.id, name: rep.name, song: res.song, actions: res.actions.map((a) => a.type), usage: res.usage, usd: Math.round(res.usd * 1e5) / 1e5, read: res.read });
          await logRun(sb, rep, mode);
        } catch (e) {
          console.error("away wake", rep.id, e);
          await logRun(sb, rep, mode, e);
          // it did not really wake: give back its turn so the next run tries again
          await sb.from("replicants").update({ last_tick_at: rep.last_tick_at }).eq("id", rep.id);
          woke.push({ id: rep.id, error: (e as Error).message });
        }
      }
      await savePlanet(sb, p, now);
      return { planet: label, events: p.events, woke };
    } catch (e) {
      console.error("away pass", label, e);
      return { planet: label, error: (e as Error).message };
    }
  }));
  return json({ spentToday: Object.fromEntries(spent), landed, planets });
}

/** What a copy knows when it wakes with nobody playing: its planet as saved, after this run's pass. */
function awayContext(rep: Replicant, original: string, p: AwayPlanet, delays: Record<string, number>): Context {
  const d = p.data;
  const stars = KIT.stars as unknown as Record<string, [string, number, number, number]>;
  const star = stars[rep.star_id];
  const structures: Record<string, number> = {}, mine: Record<string, number> = {};
  for (const s of (d.structures ?? []) as { type: string; by?: string }[]) {
    structures[s.type] = (structures[s.type] ?? 0) + 1;
    if (s.by === rep.id) mine[s.type] = (mine[s.type] ?? 0) + 1;
  }
  const who = (id: string | undefined) => nameOf(p, id);
  const buildings = ((d.buildings ?? []) as Bld[]).filter((b) => !b.vetoed).map((b) => {
    // a design the original chose, built by the Cems with the clock (src/entities/Buildings.ts)
    if (b.design) {
      const share = Math.min(1, (Date.now() - (b.printStart ?? Date.now())) / Math.max(1, b.printMs ?? 1));
      return `- ${b.name} (a design the Cems built for ${who(b.by)}): ${b.built || share >= 1 ? "built" : `the Cems are building it, ${Math.round(share * 100)}%`}${b.purpose ? ` "${b.purpose}"` : ""}`;
    }
    // a copy's blueprint the Cems took up once it was paid (one building system): the copies tend their bed for it
    if (b.cems) {
      const share = Math.min(1, (Date.now() - (b.printStart ?? Date.now())) / Math.max(1, b.printMs ?? 1));
      return `- ${b.name} (${b.w}x${b.h}, ${b.roof} roof, ${who(b.by)}'s design, printed by the Cems): ${b.built || share >= 1 ? "built" : `the Cems are printing it, ${Math.round(share * 100)}%, the copies tend their bed`}${b.purpose ? ` "${b.purpose}"` : ""}`;
    }
    const total = b.w * b.h * KIT.buildingKit.swingsPerTile;
    const state = b.built ? "finished, it stands complete" : !b.paid ? "waits for materials" : `being raised, ${Math.round((b.progress / total) * 100)}%`;
    // a finished building's words are from before it stood (the Printworks': "half printed when Thales stopped")
    return `- ${b.name} (${b.w}x${b.h} ${b.material}, ${b.roof} roof, door ${b.door}, ${who(b.by)}'s design): ${state}${b.purpose ? b.built ? ` (described when it was begun: "${b.purpose}")` : ` "${b.purpose}"` : ""}`;
  });
  const t = rep.traits as { weary?: number; needs?: { company?: number; purpose?: number }; wants?: { text: string; category: string; done: boolean }[]; inventory?: Record<string, number>; blank?: boolean };
  // a copy with a bed slept while nobody was here (the game resets its weariness the same way on landing)
  const hasRest = !!restOf(p.warren, rep.id);
  const weary = hasRest ? 0 : t.weary ?? 0;
  const n = { company: t.needs?.company ?? 0.7, purpose: t.needs?.purpose ?? 0.7 };
  const low: string[] = [];
  if (weary > 0.8) low.push(`weary (rest ${Math.round((1 - weary) * 100)}%)`);
  if (n.company < 0.35) low.push(`lonely (company ${Math.round(n.company * 100)}%)`);
  if (n.purpose < 0.35) low.push(`aimless (purpose ${Math.round(n.purpose * 100)}%)`);
  const mood = (1 - weary + n.company + n.purpose) / 3;
  const others = p.copies.filter((r) => r.id !== rep.id).map((r) => r.name);
  const hours = rep.last_tick_at ? Math.round((Date.now() - Date.parse(rep.last_tick_at)) / 3_600_000) : 0;
  const ctx: Context = {
    planet: (d.label as string) ?? `${star?.[0] ?? rep.star_id.toUpperCase()}, PLANET ${rep.planet_index}`,
    biome: (d.biome as string) ?? "a quiet world",
    timeOfDay: "a quiet hour", weather: "and nobody is watching",
    playerName: original, playerHere: false,
    embers: p.embers, structures, mine,
    here: [rep.name, ...others],
    events: [`${original} is away; the copies here have the planet to themselves`, ...(hours ? [`about ${hours} hours have passed since you last woke`] : []), ...p.events],
    delays,
    where: "surface",
    weariness: weary < 0.35 ? "rested" : weary < 0.8 ? "tired" : "weary",
    around: others.length ? [`${others.join(" and ")} ${others.length > 1 ? "are" : "is"} somewhere about the base`] : ["nobody else; you are the only copy here"],
    reflect: Math.random() < 0.25,
    blank: !!t.blank,
    kit: KIT.kit as Context["kit"],
    recipes: KIT.recipes as Context["recipes"],
    needs: low,
    mood: mood > 0.6 ? "content" : mood > 0.35 ? "low" : "bleak",
    buildings,
    buildingKit: KIT.buildingKit,
    inventory: t.inventory ?? {},
    wants: (t.wants ?? []).map((x, i) => `${i + 1}. ${x.text} (${x.category}${x.done ? ", done" : ""})`),
  };
  liveRefresh(p, rep.id, ctx);
  return ctx;
}

/** Letter delays by star distance (light speed) to every replicant in the galaxy. */
function mailDelays(from: string, all: { id: string; star_id: string }[], lit: string[] = [], scut: string[] = [], relay: string[] = []): Record<string, number> {
  const stars = KIT.stars as unknown as Record<string, [string, number, number, number]>;
  const ly = (x: string, y: string) => { const a = stars[x], b = stars[y]; return a && b ? Math.hypot(a[1] - b[1], a[2] - b[2], a[3] - b[3]) : 0; };
  // the beacon lattice (src/world/galaxy.ts mailSeconds): at once when whole, or between systems near a lit point of it
  const lattice = lit.filter((b) => KIT.beacons.includes(b));
  const near = (star: string) => [...lattice, "sol"].some((b) => ly(star, b) <= KIT.latticeRadius);
  const out: Record<string, number> = {};
  for (const r of all) {
    const instant = r.star_id === from || (scut.includes(from) && scut.includes(r.star_id)) || lattice.length >= KIT.beacons.length || (lattice.length > 0 && near(from) && near(r.star_id));
    const hops = instant ? null : relayHops(from, r.star_id, relay);
    out[r.id] = instant ? 0 : Math.min(Math.round(ly(from, r.star_id) * KIT.mailSecondsPerLy), hops === null ? Infinity : hops * RELAY.secondsPerHop);
  }
  return out;
}
