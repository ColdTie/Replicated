import Phaser from 'phaser';
import { session } from '../../core/session';
import { applyInto, applyPatch, diff, MERGED, type Patch } from '../../core/merge';
import type { PlanetData, PlanetSave } from '../../net/store';
import type { PlanetScene } from '../PlanetScene';

/**
 * Saving: what changed on the planet every few seconds (and what others changed, taken up) and when the page hides, and the replicant row.
 * Part of PlanetScene (src/scenes/PlanetScene.ts); `s` is the scene.
 */
export class Saving {
  constructor(readonly s: PlanetScene) {}

  npcTickAt = 0;
  saving = false;
  /** a flush asked for while one was out (a print begun, the page hidden): it runs once that one is back */
  private again = false;
  lastSaveAt = 0;
  lastPosSaveAt = 0;

  setupSaving() {
    const flushAll = () => { void this.flushPlanet(); void this.saveReplicant(); };
    // closing the page: a carried load goes into the store first
    const onLeave = () => { this.s.hands.stow(); this.s.homecoming.remember(); flushAll(); };
    const onHide = () => { if (document.visibilityState === 'hidden') flushAll(); };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onLeave);
    this.s.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onLeave);
    });
  }

  markAwake() {
    const r = session.replicant;
    if (!r || r.traits.awake) return;
    r.traits.awake = true;
    void this.saveReplicant();
  }

  async saveReplicant() {
    const r = session.replicant, st = session.store;
    if (!r || !st || this.closed || this.s.shot || this.s.visit || this.s.launching || !this.s.player.alive || this.s.player.locked) return;
    r.star_id = this.s.planet.star;
    r.planet_index = this.s.planet.planetIndex;
    r.pos_x = Math.round(this.s.player.x);
    r.pos_y = Math.round(this.s.player.y);
    try { await st.saveReplicant(r); } catch (e) { console.warn('replicant save failed', e); }
  }

  // --- the world's save, shared with whoever else is here (src/core/merge.ts) ---

  /** the world as this game last read it: what is sent is the difference from here */
  private base: PlanetData = {};
  /** a save whose answer never came: sent again as it was, before anything newer */
  private unsent: { op: string; embers: number; patch: Patch; keys: string[] } | null = null;
  /** another player saved something: read the world again (soon: something you can see) */
  private stale: '' | 'later' | 'soon' = '';
  /** this Vessel is played on another device now: nothing more is saved from here */
  closed = false;

  /** The world as it was loaded, before anything here changed it. */
  begin(data: PlanetData | undefined) {
    this.base = structuredClone(data ?? {});
    this.unsent = null; this.stale = ''; this.closed = false;
  }

  /** Another player here saved these parts of the world. */
  changed(keys: string[]) {
    const soon = keys.some((k) => SEEN_AT_ONCE.includes(k));
    if (soon) this.stale = 'soon'; else this.stale ||= 'later';
    if (soon) void this.flushPlanet();
  }

  /** What is waiting to be saved, as a patch on the world last read; null when there is nothing. */
  private takePending() {
    const p = this.s.pending, { embers, nodes, npcTick: _t, founded, ...rest } = p;
    const o: Record<string, Patch> = {};
    const now: PlanetData = { ...rest, ...(founded ? { founded: true } : {}), ...(p.npcTick !== undefined ? { npcTick: p.npcTick } : {}) };
    for (const [k, v] of Object.entries(now)) {
      const q = diff((this.base as Record<string, unknown>)[k], v, [k]);
      // (a list written again as it was has nothing to say)
      if (q && !('i' in q && !q.i.length && !q.x) && !('u' in q && !q.u.length) && !('o' in q && !Object.keys(q.o).length && !q.d)) o[k] = q;
    }
    if (Object.keys(nodes).length) o.nodes = { o: Object.fromEntries(Object.entries(nodes).map(([k, v]) => [k, { v }])) };
    this.s.pending = { embers: 0, nodes: {} };
    if (!embers && !Object.keys(o).length) return null;
    return { op: crypto.randomUUID(), embers, patch: { o } as Patch, keys: Object.keys(o) };
  }

  /**
   * Sends what changed here and takes up what others changed meanwhile. Only the difference travels, so two players in
   * one town add to the same store and build in the same streets; a save sent twice counts once.
   */
  async flushPlanet() {
    const st = session.store, s = this.s;
    if (!st || s.shot || s.loadFailed || this.closed) return;
    if (this.saving) { this.again = true; return; }
    const p = s.pending;
    // playing time is counted live (copies carry Embers in), so keep the offline clock fresh about once a minute
    if (s.npcs.length && p.npcTick === undefined && Date.now() - this.npcTickAt > 60_000) p.npcTick = Date.now();
    if (p.npcTick !== undefined) this.npcTickAt = Date.now();
    const again = !!this.unsent, out = this.unsent ?? this.takePending();
    if (!out && !this.stale) return;
    this.saving = true;
    const { star, planetIndex, seed } = s.planet;
    const stale = this.stale;
    this.stale = '';
    try {
      let row: PlanetSave | null, sent: PlanetData = this.base;
      if (out) {
        this.unsent = out;
        row = await st.mergePlanet(star, planetIndex, out.op, out.embers, out.patch);
        // (a world whose row is not there yet)
        if (!row) { await st.loadPlanet(star, planetIndex, seed); row = await st.mergePlanet(star, planetIndex, out.op, out.embers, out.patch); }
        this.unsent = null;
        if (again) this.again = true; // what was done since goes right after
        sent = applyPatch(this.base, out.patch);
      } else row = await st.loadPlanet(star, planetIndex, seed);
      // (the scene is made once: this answer may come back to another world)
      if (row && s.planet.star === star && s.planet.planetIndex === planetIndex) {
        const theirs: Record<string, Patch> = {};
        for (const k of ADOPTED) {
          const q = diff((sent as Record<string, unknown>)[k], (row.data as Record<string, unknown>)[k], [k]);
          if (q && !('i' in q && !q.i.length && !q.x) && !('o' in q && !Object.keys(q.o).length && !q.d)) theirs[k] = q;
        }
        this.base = structuredClone(row.data);
        session.planet = row;
        s.embers = Math.max(0, row.embers + s.pending.embers);
        s.game.events.emit('embers', s.embers, true);
        if (Object.keys(theirs).length && s.player) this.adopt(theirs, row.data);
        if (out) { const keys = out.keys.filter((k) => ADOPTED.includes(k)); if (keys.length || out.embers) s.others.say('saved', keys); }
      }
    } catch (e) {
      console.warn('planet save failed, will retry', e);
      this.stale ||= stale;
    } finally {
      this.saving = false;
      if (this.again) { this.again = false; void this.flushPlanet(); }
    }
  }

  /** What other players changed here comes into the world as it stands, and into what still waits to be saved. */
  private adopt(theirs: Record<string, Patch>, d: PlanetData) {
    const s = this.s, wait = s.pending as unknown as Record<string, unknown>;
    // what waits here is a whole copy of its part of the world: it takes up their change too, or it would undo it
    for (const [k, q] of Object.entries(theirs)) if (MERGED.includes(k) && k !== 'nodes' && wait[k] !== undefined) wait[k] = applyInto(wait[k], q);
    if (theirs.town) applyInto(s.townState, theirs.town);
    if (theirs.supplies) { applyInto(s.supplies, theirs.supplies); s.game.events.emit('supplies', s.supplies); }
    if (theirs.cembed) s.bioworks?.takeUp(d);
    if (theirs.structures) s.village.takeUp(theirs.structures);
    if (theirs.warren) s.warren.takeUp(theirs.warren);
    if (theirs.buildings) s.buildings.takeUp(theirs.buildings);
    if (theirs.replication && s.pending.replication === undefined) s.replication.takeUp(d.replication ?? null);
    if (theirs.felled) for (const t of s.trees) if (t.alive && d.felled?.includes(t.index)) s.minds.comeDown(t, t.x - 1);
    if (theirs.village && !s.pending.village && d.village && s.others.guest) s.village.work = d.village.work;
    if (theirs.nodes && 'o' in theirs.nodes) for (const k of Object.keys(theirs.nodes.o)) {
      if (!s.pending.nodes[k]) s.nodes.find((n) => n.key === k)?.setHits(d.nodes?.[k]?.hits ?? 0);
    }
    if (theirs.archive) s.archive = d.archive ?? [];
    if (theirs.loom) s.loom = d.loom ?? [];
    if (theirs.cemwright) s.cemwright = d.cemwright ?? [];
    if (theirs.lessons) s.lessons = d.lessons ?? [];
    if (theirs.plants) s.plants = d.plants ?? {};
    // two of us may have settled the same lot, or laid the last layer together: one game puts it right
    if (!s.others.guest) s.buildings.settle();
  }
}

/** The parts of a world's save that come into a game already running (the rest is read when a world loads). */
const ADOPTED = ['supplies', 'buildings', 'structures', 'warren', 'town', 'felled', 'cembed', 'nodes', 'village', 'replication', 'archive', 'loom', 'cemwright', 'lessons', 'plants'];
/** What you would see change: taken up at once instead of with the next save. */
const SEEN_AT_ONCE = ['buildings', 'structures', 'town', 'cembed', 'replication', 'warren'];
