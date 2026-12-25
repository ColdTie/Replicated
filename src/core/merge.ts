// Two players on one world: each saves only what it changed, so nobody's work is lost (docs/plan-metanoia.md step 5).
// A patch is the difference between the world as this game last read it and as it stands now; the store applies it to
// whatever is saved by then. supabase/migrations/0023_worlds_together.sql has the same rules in SQL
// (private.merge_patch); tools/check-merge.mjs runs both over the same cases.
// Pure: no imports, so Node can run it as it is.

export type Patch =
  /** this value */
  | { v: unknown }
  /** a count that went up or down by n (never below zero) */
  | { n: number }
  /** these joined a list */
  | { u: unknown[] }
  /** an object: changed keys, removed keys */
  | { o: Record<string, Patch>; d?: string[] }
  /** a list of things with an id: changed or new ones, removed ones */
  | { i: [string, Patch][]; x?: string[] };

type Obj = Record<string, unknown>;

/** Counts that several games add to and take from: only the difference travels. */
const isCount = (path: string[]) => path[0] === 'supplies' && path.length === 2 || path[path.length - 1] === 'progress';
/** Lists that only grow, in any order. */
const isUnion = (path: string[]) => path[0] === 'felled' || path[path.length - 1] === 'helpers';
/** Lists of things with an id of their own (a structure's is what it is and where it stands). */
const isList = (path: string[]) => path.length === 1 ? path[0] === 'buildings' || path[0] === 'structures'
  : path[0] === 'warren' && path.length === 2 && (path[1] === 'rooms' || path[1] === 'items');
/** What is merged key by key; anything else at the top of a world's save is one value, the last writer's. */
export const MERGED = ['supplies', 'buildings', 'structures', 'warren', 'town', 'felled', 'cembed', 'nodes'];

const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const round = (n: number) => Math.round(n * 1e4) / 1e4;

/** The same value, whatever the order of its keys (the database keeps its own order). */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (!isObj(a) || !isObj(b)) return false;
  const ka = Object.keys(a).filter((k) => a[k] !== undefined), kb = Object.keys(b).filter((k) => b[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => same(a[k], b[k]));
}

export function idOf(e: unknown): string {
  const o = e as Obj;
  return typeof o?.id === 'string' ? o.id : `${o?.type}@${o?.x},${o?.y}`;
}
const uniqueIds = (list: unknown[]) => list.every(isObj) && new Set(list.map(idOf)).size === list.length;

/** What turns `was` into `now`, or null when they are the same. */
export function diff(was: unknown, now: unknown, path: string[] = []): Patch | null {
  if (now === undefined || same(was, now)) return null;
  if (path.length && !MERGED.includes(path[0])) return { v: now };
  if (typeof now === 'number' && isCount(path)) {
    const n = round(now - (typeof was === 'number' ? was : 0));
    return Math.abs(n) < 1e-6 ? null : { n };
  }
  if (Array.isArray(now)) {
    const before = Array.isArray(was) ? was : [];
    if (isUnion(path)) {
      const has = (list: unknown[], x: unknown) => list.some((y) => same(x, y));
      if (before.every((x) => has(now, x))) return { u: now.filter((x) => !has(before, x)) };
      return { v: now };
    }
    if (!isList(path) || !uniqueIds(now) || !uniqueIds(before)) return { v: now };
    const old = new Map(before.map((e) => [idOf(e), e])), ids = new Set(now.map(idOf));
    const i: [string, Patch][] = [];
    for (const e of now) {
      const id = idOf(e), p = old.has(id) ? diff(old.get(id), e, [...path, id]) : { v: e };
      if (p) i.push([id, p]);
    }
    const x = [...old.keys()].filter((id) => !ids.has(id));
    return { i, ...(x.length ? { x } : {}) };
  }
  if (isObj(now)) {
    const before = isObj(was) ? was : {};
    const o: Record<string, Patch> = {};
    for (const k of Object.keys(now)) { const p = diff(before[k], now[k], [...path, k]); if (p) o[k] = p; }
    const d = Object.keys(before).filter((k) => before[k] !== undefined && now[k] === undefined);
    return { o, ...(d.length ? { d } : {}) };
  }
  return { v: now };
}

/** Applies a patch, changing `cur` where it stands (things keep being the same objects), and returns the result. */
export function applyInto(cur: unknown, p: Patch): unknown {
  if ('v' in p) {
    const v = structuredClone(p.v);
    if (isObj(cur) && isObj(v)) { for (const k of Object.keys(cur)) delete cur[k]; return Object.assign(cur, v); }
    if (Array.isArray(cur) && Array.isArray(v)) { cur.splice(0, cur.length, ...v); return cur; }
    return v;
  }
  if ('n' in p) return Math.max(0, round((typeof cur === 'number' ? cur : 0) + p.n));
  if ('u' in p) {
    const list = Array.isArray(cur) ? cur : [];
    for (const x of p.u) if (!list.some((y) => same(x, y))) list.push(structuredClone(x));
    return list;
  }
  if ('i' in p) {
    const list = Array.isArray(cur) ? cur : [];
    if (p.x) for (let k = list.length - 1; k >= 0; k--) if (p.x.includes(idOf(list[k]))) list.splice(k, 1);
    for (const [id, q] of p.i) {
      const k = list.findIndex((e) => idOf(e) === id);
      if (k >= 0) list[k] = applyInto(list[k], q);
      // a change to something another player has taken away meanwhile is dropped with it
      else if ('v' in q) list.push(applyInto(undefined, q));
    }
    return list;
  }
  const out: Obj = isObj(cur) ? cur : {};
  for (const k of p.d ?? []) delete out[k];
  for (const [k, q] of Object.entries(p.o)) out[k] = applyInto(out[k], q);
  return out;
}

export const applyPatch = <T>(cur: T, p: Patch): T => applyInto(structuredClone(cur), p) as T;
