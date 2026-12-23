import type Phaser from 'phaser';
import { sound } from '../../audio/Sound';
import { PALETTE } from '../../core/data';
import { forget } from '../../core/memory';
import { session } from '../../core/session';
import type { Npc } from '../../entities/Npc';
import { planetFor } from '../../world/galaxy';
import MEMORY from '../../data/memory.json';
import TUT from '../../data/tutorial.json';
import type { PlanetScene } from '../PlanetScene';

const FADE = PALETTE[MEMORY.fade.color];
const rgb = [(FADE >> 16) & 255, (FADE >> 8) & 255, FADE & 255] as const;

/**
 * The end of the memory and the awakening (story/STORY.md The memory; src/data/memory.json): the memory fades to gold;
 * a new player's Vessel wakes for real where its maker made it, the town's lights swell, the Vessels here walk over,
 * and it names itself. A copy that steps out awake is celebrated smaller; the wakings of other players are told on a
 * landing. Part of PlanetScene; `s` is the scene.
 */
export class Awakening {
  constructor(readonly s: PlanetScene) {}

  private quietUntil = 0;
  /** nobody sings over a waking (Npc.sing) */
  get hush() { return this.s.time.now < this.quietUntil; }
  reset() { this.quietUntil = 0; }

  /** The memory is over (the stars opened in it, or it was skipped): gold, then the real waking (HomeScene goes on). */
  endMemory() {
    const s = this.s, m = session.memory;
    if (!m || m.done || s.launching) return;
    m.done = true;
    // skipped from underground: the world above goes on, to fade
    if (s.scene.isActive('warren')) { s.scene.stop('warren'); s.scene.resume(); }
    s.talker.drop();
    s.player.locked = true;
    s.launching = true; // nothing else begins, and no talk
    const ui = s.scene.get('ui') as Phaser.Scene | null;
    for (const cam of [s.cameras.main, ui?.cameras?.main]) cam?.fadeOut(MEMORY.fade.out, ...rgb);
    // the home scene takes the real session up only once this scene has shut down: nothing of the memory can be saved there
    s.time.delayedCall(MEMORY.fade.out + 150, () => s.scene.start('home'));
  }

  /** A new player's first moment: out of the gold, lying dark; `wake` puts the light in its visor, `named` asks who it is. */
  play(wake: () => void, named: () => Promise<void>, begin: () => void) {
    const s = this.s, pl = s.player, W = MEMORY.waking, all = s.time;
    s.cameras.main.fadeIn(MEMORY.fade.in, ...rgb);
    this.quietUntil = Infinity;
    this.gather(MEMORY.gather, pl, true);
    all.delayedCall(MEMORY.fade.in * 0.6, () => { wake(); s.lighting.flare(W.flare.k, W.flare.ms); sound.awaken(); });
    all.delayedCall(MEMORY.fade.in * 0.6 + W.bloomMs, () => pl.setGrowth(TUT.grow.levels, true));
    all.delayedCall(MEMORY.fade.in * 0.6 + W.nameMs, () => void named().then(() => { this.woken(); begin(); }));
  }

  /** It has a name: it is remembered as woken (the others are told), and the Vessels around it are glad. */
  private woken() {
    const s = this.s, me = session.replicant;
    if (!me) return;
    this.quietUntil = s.time.now + 4300; // the title card's time
    const at = Date.now();
    Object.assign(me.traits, { woke: { at, star: s.planet.star, planet: s.planet.planetIndex }, heard: at });
    session.store?.patchTraits(me.id, { woke: me.traits.woke, heard: at }).catch((e) => console.warn('waking not saved', e));
    forget(me.id);
    s.mindLog.push({ t: s.mindClock, text: `${me.name} woke here for the first time, a new Vessel of the Metanoia` });
    s.game.events.emit('titlecard', me.name.toUpperCase(), `HAS WOKEN ON ${s.planet.name}`);
    s.lighting.flare(MEMORY.born.flare.k, MEMORY.born.flare.ms);
    const near = s.npcs.filter((n) => !n.below && !n.held && !n.blank && Math.hypot(n.x - s.player.x, n.y - s.player.y) < 90);
    near.forEach((n, i) => s.time.delayedCall(200 + i * 220, () => { n.thank(); s.fx.sparks(n.x, n.y - 16, n.trailColor, 8); }));
    if (near.length) s.time.delayedCall(4400, () => s.chorus(true));
  }

  /** A copy stepped out awake: its town's Vessels near by come and stand round it a while. */
  born(npc: Npc) {
    if (npc.data.traits.held) return;
    this.s.lighting.flare(MEMORY.born.flare.k, MEMORY.born.flare.ms);
    this.gather(MEMORY.born, npc, false, npc);
  }

  /** The Vessels here walk into a ring round a place. far: those a long way off (or below) set out from close by. */
  private gather(g: { max: number; fromPx: number; ringPx: number; stayMs: number; startPx?: number }, at: { x: number; y: number }, far: boolean, but?: Npc) {
    const s = this.s, d = (n: Npc) => Math.hypot(n.x - at.x, n.y - at.y);
    const come = s.npcs.filter((n) => n !== but && !n.held && !n.blank && n.state !== 'born' && (far || !n.below) && d(n) < g.fromPx).sort((a, b) => d(a) - d(b)).slice(0, g.max);
    come.forEach((n, i) => {
      if (n.below) s.warren.leave(n);
      const a = (i / Math.max(3, come.length)) * Math.PI * 2 + 0.5;
      const spot = this.open(at, a, g.ringPx);
      if (!spot) return;
      const start = g.startPx ? this.open(at, a, g.startPx) : null;
      if (far && start && d(n) > g.startPx!) n.setPosition(start.x, start.y);
      n.come(spot, at, g.stayMs);
    });
  }

  /** Open ground `r` from `at`, as near to that direction as there is some. */
  private open(at: { x: number; y: number }, a: number, r: number) {
    for (const k of [0, 0.3, -0.3, 0.7, -0.7, 1.2, -1.2, 1.9, -1.9, 3]) {
      const x = at.x + Math.cos(a + k) * r, y = at.y + Math.sin(a + k) * r * 0.6;
      if (this.s.isClear(x, y, 8, 6)) return { x, y };
    }
    return null;
  }

  /** Landed or back: the players who woke since this Vessel last heard, wherever they are. */
  async news() {
    const s = this.s, me = session.replicant, st = session.store, N = MEMORY.news;
    if (!me?.traits.awake || !st || s.shot || s.visit || session.memory) return;
    const since = Math.max(me.traits.heard ?? 0, Date.now() - N.days * 86_400_000);
    const all = await st.listReplicants().catch(() => []);
    const woken = all.filter((r) => r.id !== me.id && r.profile_id && (r.traits.woke?.at ?? 0) > since).sort((a, b) => a.traits.woke!.at - b.traits.woke!.at).slice(-N.max);
    woken.forEach((r, i) => s.time.delayedCall(N.afterMs + i * N.everyMs, () => {
      const w = r.traits.woke!;
      s.game.events.emit('notice', `${r.name.toUpperCase()} HAS WOKEN ON ${planetFor(w.star, w.planet)?.name ?? '?'}`);
      sound.chime(i);
      me.traits.heard = w.at;
      st.patchTraits(me.id, { heard: w.at }).catch((e) => console.warn('news not saved', e));
    }));
  }
}

/** The gold a new player's Vessel wakes out of (the loading screen before it too). */
export const WAKING_GOLD = FADE;
