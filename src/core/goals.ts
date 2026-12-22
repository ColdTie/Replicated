// What the player's one current goal is, worked out from the galaxy as it stands (src/data/goals.json; shown by
// src/scenes/planet/Goal.ts). Pure: the worlds, the Vessels and the player's own Vessel in; the goal and its next step out.
import GOALS from '../data/goals.json';
import BIO from '../data/bioworks.json';
import HOMEWORLD from '../data/homeworld.json';
import type { ReplicantSave, ReplicantSummary } from '../net/store';
import { distanceLy, planetFor } from '../world/galaxy';
import { PLANETS, SUPPLIES } from './data';
import { DESIGNS, designModel, designOpen, designsKnown } from './designs';
import { HOME, isHome } from './home';
import { standsDone, type NetWorld } from './network';

export type GoalKind = 'cems' | 'house' | 'ember' | 'design' | 'vessel';
export interface Goal { key: string; kind: GoalKind; star: string; planet: number; design?: string; n?: number; who?: { id: string; name: string } }
/** What to do next: gather a material here, fly somewhere, or do something at a place on this world. */
export type Step =
  | { do: 'gather'; material: string; have: number; need: number }
  | { do: 'fly'; star: string; planet: number; carry?: string }
  | { do: 'seed' | 'print' | 'replicate' | 'wait' };

const OWN = SUPPLIES.signature.byWorld as Record<string, string>;
/** A material only one world makes (salt is the Cems' world's own, but every world has some). */
const rare = (m: string) => m !== 'salt' && Object.values(OWN).includes(m);
const SEED = BIO.seed.cost as Record<string, number>;
const keyOf = (w: { star: string; planet: number }) => `${w.star}:${w.planet}`;
const find = (net: NetWorld[], star: string, planet: number) => net.find((w) => w.star === star && w.planet === planet);

/** The Cems are awake on this world: a seeded bed, or the homeworld's once Thales' printer stands. */
export const bedAwake = (w: NetWorld) => !!w.cembed || (isHome(w.star, w.planet) && (w.buildings ?? []).some((b) => b.id === HOMEWORLD.goal && standsDone(b)));
/** The designs that stand (or are being printed) on a world. */
const designsAt = (w: NetWorld, printing = false) => new Set((w.buildings ?? []).filter((b) => b.design && !b.vetoed && (printing || standsDone(b))).map((b) => b.design!));
const heldAt = (w: NetWorld | undefined, m: string) => Math.floor((m === 'ember' ? w?.embers : w?.supplies?.[m]) ?? 0);

/** The world that makes a material nobody else has, or the nearest that has what `lacking` lacks. */
function sourceOf(m: string, lacking: { star: string; planet: number }) {
  const made = rare(m) ? PLANETS.find((p) => OWN[p.id] === m) : undefined;
  if (made) return { star: made.star, planet: made.planetIndex };
  if ((planetFor(lacking.star, lacking.planet)?.lacks ?? []).includes(m)) return { star: 'gliese-12', planet: 1 };
  return null;
}

/** Every goal the galaxy offers now, the one to take first at the front. */
export function goalsNow(net: NetWorld[], vessels: ReplicantSummary[], me: ReplicantSave, here: { star: string; planet: number }): Goal[] {
  const asks: Goal[] = [], builds: Goal[] = [];
  const others = vessels.filter((v) => v.id !== me.id && !v.profile_id && v.status !== 'in_transit' && !v.traits.held && !v.traits.blank);
  const home = find(net, HOME.star, HOME.planet);
  if (!home || !bedAwake(home)) return [];
  const askerAt = new Map<string, ReplicantSummary>();
  for (const v of others) if (!askerAt.has(`${v.star_id}:${v.planet_index}`) || !v.traits.thales) askerAt.set(`${v.star_id}:${v.planet_index}`, v);
  for (const [k, v] of askerAt) {
    if (v.traits.thales) continue;
    const star = v.star_id, planet = v.planet_index, w = find(net, star, planet);
    const who = { id: v.id, name: v.name }, at = { star, planet, who };
    if (!w || !bedAwake(w)) asks.push({ key: `cems:${k}`, kind: 'cems', ...at });
    else if (!designsAt(w, true).has('house')) asks.push({ key: `house:${k}`, kind: 'house', design: 'house', ...at });
    else if (!isHome(star, planet) && heldAt(w, 'ember') < GOALS.ember.low && heldAt(home, 'ember') >= GOALS.ember.n + GOALS.ember.spare) asks.push({ key: `ember:${k}`, kind: 'ember', n: GOALS.ember.n, ...at });
  }
  asks.sort((a, b) => distanceLy(here.star, a.star) - distanceLy(here.star, b.star));

  const made = others.some((v) => !v.traits.thales);
  const thales = vessels.find((v) => v.traits.thales);
  const who = thales ? { id: thales.id, name: thales.name } : undefined;
  const at = { star: HOME.star, planet: HOME.planet, who };
  if (!made && (me.traits.chips ?? 0) > 0) builds.push({ key: 'vessel', kind: 'vessel', ...at });
  else {
    const stands = new Set(net.flatMap((w) => [...designsAt(w, true)])), open = designsKnown(designsAt(home), made || (me.traits.chips ?? 0) > 0);
    const next = DESIGNS.find((d) => !stands.has(d.id) && designOpen(d.id, open) && !(d.id === 'nouschip' && made));
    if (next) builds.push({ key: `design:${next.id}`, kind: 'design', design: next.id, ...at });
  }
  // a request and a design take turns
  const order = (me.traits.goal?.done ?? 0) % 2 === 0 ? [asks, builds] : [builds, asks];
  const all = [...order[0], ...order[1]], skip = me.traits.goal?.skip ?? [];
  const left = all.filter((g) => !skip.includes(g.key));
  return left.length ? left : all;
}

/** Whether a goal has been met. */
export function goalDone(g: Goal, net: NetWorld[], vessels: ReplicantSummary[], me: ReplicantSave): boolean {
  const w = find(net, g.star, g.planet);
  if (g.kind === 'cems') return !!w && bedAwake(w);
  if (g.kind === 'house') return !!w && designsAt(w).has('house');
  if (g.kind === 'design') return net.some((x) => designsAt(x).has(g.design!));
  if (g.kind === 'ember') return heldAt(w, 'ember') >= GOALS.ember.low;
  return vessels.some((v) => v.id !== me.id && !v.profile_id && !v.traits.thales);
}

/** What a goal takes on its world (the store there pays it). */
export function goalCost(g: Goal): Record<string, number> {
  if (g.kind === 'cems') return SEED;
  if (g.kind === 'ember') return { ember: g.n ?? 0 };
  return g.design ? designModel(g.design)?.cost ?? {} : {};
}

/** What the hold should take from this world's store for the goal, flying to its world: what is still short there. */
export function goalLoad(g: Goal, net: NetWorld[], to: { star: string; planet: number }): Record<string, number> {
  if (keyOf(g) !== keyOf(to)) return {};
  const w = find(net, g.star, g.planet), out: Record<string, number> = {};
  for (const [m, n] of Object.entries(goalCost(g))) {
    const short = g.kind === 'ember' ? n : n - heldAt(w, m);
    if (short > 0) out[m] = short;
  }
  return out;
}

/** The next step toward it from here. */
export function goalStep(g: Goal, net: NetWorld[], me: ReplicantSave, here: { star: string; planet: number }): Step {
  const there = keyOf(g) === keyOf(here), now = find(net, here.star, here.planet), w = find(net, g.star, g.planet);
  const fly = (x: { star: string; planet: number }, carry?: string): Step => ({ do: 'fly', star: x.star, planet: x.planet, carry });
  if (g.kind === 'vessel') return there ? { do: 'replicate' } : fly(g);
  if (g.kind === 'ember') {
    if (there) return { do: 'wait' };
    return heldAt(now, 'ember') >= (g.n ?? 0) ? fly(g, 'ember') : fly(HOME);
  }
  if (g.kind === 'cems' && !there && !me.traits.culture && !(now && bedAwake(now))) return fly(HOME);
  if (g.design && w && designsAt(w, true).has(g.design)) return there ? { do: 'wait' } : fly(g);
  let local: Step | null = null, carry: string | undefined;
  for (const [m, n] of Object.entries(goalCost(g))) {
    const short = n - heldAt(w, m);
    if (short <= 0) continue;
    const src = sourceOf(m, g);
    if (!src || keyOf(src) === keyOf(g)) { if (there) local ??= { do: 'gather', material: m, have: heldAt(w, m), need: n }; continue; }
    if (there) return fly(src);
    if (heldAt(now, m) >= short) { carry ??= m; continue; }
    if (keyOf(src) === keyOf(here) || !(planetFor(here.star, here.planet)?.lacks ?? []).includes(m) && !rare(m)) return { do: 'gather', material: m, have: heldAt(now, m), need: short };
    return fly(src);
  }
  if (!there) return fly(g, carry);
  return local ?? { do: g.kind === 'cems' ? 'seed' : 'print' };
}
