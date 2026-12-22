// The real neighborhood: star lookup, distances, travel time and fuel, and the planet each star gets.
import BEACON from '../data/beacon.json';
import BIOMES from '../data/biomes.json';
import STARS from '../data/stars.json';
import TRAVEL from '../data/travel.json';
import { MIND, PLANETS, hex, type PlanetDef } from '../core/data';
import { rgb } from '../fx/textures';
import { planetAt, systemFor, type CatalogPlanet } from './system';

export interface Star { id: string; name: string; cls: string; ly: number; x: number; y: number; z: number; beacon?: boolean; planets?: CatalogPlanet[] }

export const STAR_LIST = STARS.stars as Star[];
export const BEACONS = STARS.beacons;
export { TRAVEL };

const BY_ID = new Map(STAR_LIST.map((s) => [s.id, s]));
export const starById = (id: string) => BY_ID.get(id);

/**
 * How long a letter takes between two stars, in seconds: light speed (mailSecondsPerLy), or at once along the beacon
 * lattice (beacon.json lattice): every letter once all four beacons are lit, else when both ends lie within its radius
 * of a lit beacon or of the Sun; or at once between two stars where a Cem Mind stands (scut, src/core/network.ts); or
 * hop by hop along a chain of Relay Cairns (relay: the stars where one stands, mind.json relay), when that is sooner.
 */
export function mailSeconds(from: string, to: string, lit: string[], perLy: number, scut: string[] = [], relay: string[] = [], hopLy = 15, perHop = 5) {
  if (from === to) return 0;
  if (scut.includes(from) && scut.includes(to)) return 0;
  const hops = relayHops(from, to, relay, hopLy);
  const lattice = lit.filter((b) => BEACONS.includes(b));
  if (lattice.length >= BEACONS.length) return 0;
  if (lattice.length) {
    const near = (star: string) => [...lattice, 'sol'].some((b) => distanceLy(star, b) <= BEACON.lattice.radius);
    if (near(from) && near(to)) return 0;
  }
  const light = Math.round(distanceLy(from, to) * perLy);
  return hops === null ? light : Math.min(light, hops * perHop);
}

/** Tamsin's Relay Cairn: how many hops a letter takes from one cairn star to another, each hop no longer than hopLy
 * light years and landing on a cairn star; null when either end has none or no chain joins them. */
export function relayHops(from: string, to: string, relay: string[], hopLy: number): number | null {
  if (!relay.includes(from) || !relay.includes(to)) return null;
  const seen = new Map<string, number>([[from, 0]]);
  const queue = [from];
  while (queue.length) {
    const at = queue.shift()!;
    if (at === to) return seen.get(at)!;
    for (const next of relay) {
      if (seen.has(next) || distanceLy(at, next) > hopLy) continue;
      seen.set(next, seen.get(at)! + 1);
      queue.push(next);
    }
  }
  return null;
}

export function distanceLy(a: string, b: string) {
  const s = starById(a), t = starById(b);
  if (!s || !t) return 0;
  return Math.hypot(s.x - t.x, s.y - t.y, s.z - t.z);
}

/** Trip length in milliseconds: the cruise (travel.json, secondsPerLy for every light year), fixedSeconds when above
 * 0, or real time (?fast: minutes become seconds). */
export function travelMs(ly: number, charted = false) {
  return Math.round(baseTravelMs(ly) * (charted && ly >= 0.01 ? TRAVEL.routes.timeShare : 1));
}

function baseTravelMs(ly: number) {
  if (TRAVEL.fixedSeconds > 0) return TRAVEL.fixedSeconds * 1000;
  const c = TRAVEL.cruise;
  if (c.enabled) {
    // ?fast: a cruise a twelfth as long, for tests
    const k = new URLSearchParams(location.search).has('fast') ? 1000 / 12 : 1000;
    return Math.round((ly < 0.01 ? c.inSystemSeconds : ly * c.secondsPerLy) * k);
  }
  // a hop between planets of the same star is a short trip, not a free one
  const minutes = ly < 0.01 ? TRAVEL.inSystemMinutes : TRAVEL.minutesAtRef * Math.pow(ly / TRAVEL.refLy, TRAVEL.exponent);
  const fast = new URLSearchParams(location.search).has('fast');
  return Math.round(minutes * (fast ? 1000 : 60_000));
}

/** A ship's cells (travel.json power): where it is parked, how full, since when (ms; a ship in flight charges from
 * its arrival on). Ember no longer flies a ship: it is only for Vessels. */
export interface Cells { charge: number; at: number; star: string }
export const POWER = TRAVEL.power;
/** Charge per hour from a star's light, by its spectral class. */
export function chargeRate(star: string) {
  const cls = (starById(star)?.cls ?? 'M').charAt(0).toUpperCase() as keyof typeof TRAVEL.power.chargePerHour;
  return TRAVEL.power.chargePerHour[cls] ?? TRAVEL.power.chargePerHour.M;
}
/** The cells now: what they held, plus the light of the star they wait under since then, up to full. No cells yet: full. */
export function cellsNow(cells: Cells | null | undefined, now = Date.now()) {
  if (!cells) return TRAVEL.power.cells;
  const hours = Math.max(0, now - cells.at) / 3_600_000;
  return Math.min(TRAVEL.power.cells, Math.max(0, cells.charge) + chargeRate(cells.star) * hours);
}
/** What a trip takes from the cells: a fifth on a charted route (travel.json routes). */
export const chargeFor = (ly: number, charted = false) =>
  Math.ceil((TRAVEL.power.base + TRAVEL.power.perLy * ly) * (charted ? TRAVEL.routes.costShare : 1));
/** What the Flare Almanac writes of a star (Watcher's wish, mind.json almanac): restless (a late red dwarf, flaring in
 * bursts), dim (a white or brown dwarf, still) or steady. */
export type Temper = 'restless' | 'dim' | 'steady';
export function starTemper(id: string): Temper {
  const cls = (starById(id)?.cls ?? '').toUpperCase().trim();
  if (MIND.almanac.dim.includes(cls.charAt(0))) return 'dim';
  if (cls.charAt(0) === 'M') {
    const sub = parseFloat(cls.slice(1));
    if (cls.includes('E') || (Number.isFinite(sub) && sub >= MIND.almanac.restlessFromM)) return 'restless';
  }
  return 'steady';
}
/** What a trip takes from the cells: chargeFor, a third of it (mind.json tether) when a Tether Beacon stands at
 * either end, and a cell or so more for a star the almanac knows as restless. */
export function tripCharge(ly: number, charted: boolean, tethered = false, restless = false) {
  const base = chargeFor(ly, charted);
  return (tethered ? Math.ceil(base * MIND.tether.costShare) : base) + (restless ? MIND.almanac.extraCells : 0);
}
/** A route between two stars, the same either way round. */
export const routeKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** "0.4 SEC", "40 SEC", "1 MIN 5 SEC", "45 MIN", "9 H 40 MIN", "6 DAYS 2 H" */
export function formatDuration(ms: number) {
  if (ms < 9950) return `${(Math.max(0, ms) / 1000).toFixed(1)} SEC`;
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec} SEC`;
  if (sec < 600) return sec % 60 ? `${Math.floor(sec / 60)} MIN ${sec % 60} SEC` : `${sec / 60} MIN`;
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m} MIN`;
  const h = Math.floor(m / 60), mm = m % 60;
  if (h < 48) return mm ? `${h} H ${mm} MIN` : `${h} H`;
  const d = Math.floor(h / 24), hh = h % 24;
  return hh ? `${d} DAYS ${hh} H` : `${d} DAYS`;
}

function mix(a: string, b: string, t: number) {
  const x = rgb(hex(a)), y = rgb(hex(b));
  return x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('');
}

/** Star light color for a spectral class, as [hex, strength]. */
export function starLight(cls: string): [string, number] {
  const table = TRAVEL.starLight as unknown as Record<string, [string, number]>;
  return table[cls[0]] ?? table.G;
}

/** The world you land on: a hand-made one from planets.json (Earth), else the system's planet (or a giant's moon). */
export function planetFor(starId: string, planetIndex: number): PlanetDef | undefined {
  const fixed = PLANETS.find((p) => p.star === starId && p.planetIndex === planetIndex);
  if (fixed) return fixed;
  const star = starById(starId);
  if (!star) return undefined;
  const sp = planetAt(starId, planetIndex) ?? systemFor(starId)[0];
  if (!sp) return undefined;
  const biome = BIOMES.biomes.find((b) => b.id === sp.biome) ?? BIOMES.biomes[0];
  const [light, k] = starLight(star.cls);
  const subtitle = star.beacon ? 'A BEACON BURNS HERE' : sp.moon ? `MOON OF ${sp.name}` : biome.subtitle;
  const def = {
    ...structuredClone(biome),
    name: sp.landing,
    subtitle,
    star: star.id,
    planetIndex: sp.index,
    seed: sp.seed,
    ambient: mix(biome.ambient, light, k),
    sky: biome.sky.map((c, i) => (i === 0 ? c : mix(c, light, k * 0.6))),
    intro: 'land',
    dayCycle: false,
    weather: false,
  } as unknown as PlanetDef;
  // Beacon systems hold enormous resources
  if (star.beacon) {
    def.resourceNodes *= 3;
    // the beacon itself stands on the world you land on first
    if (sp.index === defaultPlanetIndex(star.id)) def.beacon = true;
  }
  return def;
}

/** The hand-made worlds of a star (planets.json), in orbit order. */
export const madeWorlds = (starId: string) => PLANETS.filter((p) => p.star === starId).sort((a, b) => (a.planetIndex ?? 0) - (b.planetIndex ?? 0));
/** What a planet is called: a hand-made world by its own name (SILLBROOK), any other by its star and letter. */
export const worldName = (sp: { star: string; index: number; name: string }) =>
  madeWorlds(sp.star).find((p) => p.planetIndex === sp.index)?.name ?? sp.name;

/** The planet a ship lands on at a star when none was chosen: a fixed world (Earth at Sol, the homeworld at LHS 1140), else the first planet. */
export function defaultPlanetIndex(starId: string) {
  return PLANETS.find((p) => p.star === starId)?.planetIndex ?? TRAVEL.landedPlanetIndex;
}
