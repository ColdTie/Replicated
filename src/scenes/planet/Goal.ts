import { materialName, PLANETS } from '../../core/data';
import { designModel } from '../../core/designs';
import { goalDone, goalLoad, goalsNow, goalStep, type Goal, type Step } from '../../core/goals';
import { session } from '../../core/session';
import { sound } from '../../audio/Sound';
import { planetFor, starById } from '../../world/galaxy';
import GOALS from '../../data/goals.json';
import type { ReplicantSummary } from '../../net/store';
import type { PlanetScene } from '../PlanetScene';

/** "HUSHFEN", or the star's name for a world without one of its own. */
const worldOf = (star: string, planet: number) => (PLANETS.find((p) => p.star === star && p.planetIndex === planet)?.name ?? planetFor(star, planet)?.name ?? starById(star)?.name ?? star).toUpperCase();

/**
 * The player's one current goal once the beginning is done (tunables src/data/goals.json, the working out in
 * src/core/goals.ts): shown at the foot of the screen with its next step, led to by the mote of light, ringed on the
 * star map. When it is met the Vessel who asked is glad, its world shows it, and the next goal comes.
 * Part of PlanetScene (src/scenes/PlanetScene.ts); `s` is the scene.
 */
export class GoalKeeper {
  constructor(readonly s: PlanetScene) {}

  goal: Goal | null = null;
  step: Step | null = null;
  private vessels: ReplicantSummary[] = [];
  private ready = false;
  private nextAt = 0;
  private shown = '';

  reset() { this.goal = null; this.step = null; this.vessels = []; this.ready = false; this.nextAt = 0; this.shown = ''; }

  private get here() { return { star: this.s.planet.star, planet: this.s.planet.planetIndex }; }
  private get on() { return !this.s.visit && !this.s.shot && !session.memory && !this.s.tutorial.active && !!session.replicant?.traits.awake; }

  /** The galaxy's worlds and Vessels have been read: the goal can be worked out. */
  async load() {
    if (!session.store || this.s.shot || this.s.visit) return;
    this.vessels = await session.store.listReplicants();
    this.ready = true;
    this.nextAt = Math.max(this.nextAt, this.s.time.now + 400);
  }

  /** The Vessels as they stand now: those here from the scene, the rest as last read. */
  private everyone(): ReplicantSummary[] {
    const here = this.s.npcs.filter((n) => n.state !== 'born').map((n) => n.data);
    return [...this.vessels.filter((v) => !here.some((h) => h.id === v.id)), ...here.map((d) => ({ id: d.id, name: d.name, profile_id: d.profile_id, status: d.status, star_id: d.star_id, planet_index: d.planet_index, traits: d.traits }))];
  }

  private save(patch: { key?: string; done?: number; skip?: string[] }) {
    const me = session.replicant;
    if (!me) return;
    me.traits.goal = { key: '', done: 0, skip: [], ...me.traits.goal, ...patch };
    session.store?.patchTraits(me.id, { goal: me.traits.goal }).catch((e) => console.warn('goal save failed', e));
  }

  update(time: number) {
    if (!this.on || !this.ready) { if (this.shown) this.show(null); return; }
    if (time < this.nextAt) return;
    this.nextAt = time + 500;
    const me = session.replicant!, net = this.s.netWorlds(), all = this.everyone();
    if (this.goal && goalDone(this.goal, net, all, me)) { this.met(this.goal); return; }
    if (!this.goal) {
      const list = goalsNow(net, all, me, this.here);
      this.goal = list.find((g) => g.key === me.traits.goal?.key) ?? list[0] ?? null;
      if (this.goal && this.goal.key !== me.traits.goal?.key) this.save({ key: this.goal.key });
    }
    this.step = this.goal ? goalStep(this.goal, net, me, this.here) : null;
    this.show(this.goal);
  }

  /** The goal in words: what it is, and what to do next. */
  words(): { what: string; next: string } | null {
    const g = this.goal, st = this.step;
    if (!g || !st) return null;
    const there = g.star === this.here.star && g.planet === this.here.planet;
    const at = there ? 'HERE' : `ON ${worldOf(g.star, g.planet)}`, who = g.who?.name.toUpperCase();
    const design = g.design ? designModel(g.design)?.def.name.toUpperCase() ?? '' : '';
    const an = /^[AEIOU]/.test(design) ? 'AN' : 'A';
    const what = g.kind === 'cems' ? `${who} NEEDS THE CEMS ${at}`
      : g.kind === 'ember' ? `${who} NEEDS ${g.n} EMBER ${at}`
      : g.kind === 'vessel' ? 'YOU CARRY A MIND: MAKE A VESSEL'
      : g.kind === 'house' ? `${who} WANTS A HOUSE ${at}`
      : `NOBODY HAS MADE ${an} ${design} YET`;
    const next = st.do === 'gather' ? `GATHER ${materialName(st.material)} ${st.have}/${st.need}`
      : st.do === 'fly' ? `${st.carry ? `TAKE THE ${materialName(st.carry)}` : 'FLY'} TO ${worldOf(st.star, st.planet)}`
      : st.do === 'seed' ? 'LAY THE BED BY THE SQUARE'
      : st.do === 'print' ? 'PRINT IT WITH THE CEMS'
      : st.do === 'replicate' ? 'TAKE THE CHIP TO THE REPLICATOR' : 'IT IS ON ITS WAY';
    return { what, next };
  }

  private show(g: Goal | null) {
    const w = g ? this.words() : null, key = w ? `${w.what}|${w.next}` : '';
    if (key === this.shown) return;
    this.shown = key;
    this.s.game.events.emit('goal', w);
  }
  /** Sends the words again (the UI scene started after them). */
  announce() { this.shown = ''; if (this.goal) this.show(this.goal); }

  /** Where on this world the next step is (the mote of light leads there), or null. */
  target(): { x: number; y: number } | null {
    const s = this.s, st = this.step;
    if (!this.on || !st || s.talker.talk || s.player.locked) return null;
    if (st.do === 'gather') return s.tutorial.nearestSource([st.material === s.trade.own ? 'own' : st.material, st.material]);
    if (st.do === 'fly') return s.boardSpot;
    if (st.do === 'seed') return s.bioworks?.ghostSpot ?? null;
    if (st.do === 'print') return s.bioworks?.menuSpot ?? null;
    if (st.do === 'replicate') return s.replicatorSpot;
    return null;
  }

  /** The world the star map rings for it, or null. */
  get guide(): { star: string; planet: number } | null {
    return this.on && this.step?.do === 'fly' ? { star: this.step.star, planet: this.step.planet } : null;
  }

  /** What the hold should take along for it on a flight there. */
  load4(to: string, toPlanet: number) {
    return this.on && this.goal ? goalLoad(this.goal, this.s.netWorlds(), { star: to, planet: toPlanet }) : {};
  }

  /** The player would rather do something else: this one is passed over for a while. */
  skip() {
    const g = this.goal;
    if (!g) return;
    this.save({ key: '', skip: [...(session.replicant?.traits.goal?.skip ?? []), g.key].slice(-GOALS.skips) });
    this.goal = null; this.step = null; this.nextAt = 0;
  }

  /** Met: the one who asked is glad, the world shows it, and the next goal comes. */
  private met(g: Goal) {
    const s = this.s, me = session.replicant!, T = GOALS.thanks;
    this.goal = null; this.step = null;
    this.nextAt = s.time.now + GOALS.nextMs;
    const n = (me.traits.goal?.done ?? 0) + 1;
    this.save({ key: '', done: n });
    const there = g.star === this.here.star && g.planet === this.here.planet;
    const npc = there ? s.npcs.find((x) => x.data.id === g.who?.id) : undefined;
    if (g.kind === 'ember' && there && g.who) s.towner.grantGifts([...(s.pending.gifts ?? []), { id: `goal-${n}`, type: 'lamp', by: g.who.id, count: T.lamps, ring: T.ring, near: 'square', why: 'lamps for the square' }]);
    if (npc && g.kind !== 'design' && g.kind !== 'vessel') {
      npc.needs.purpose = Math.min(1, npc.needs.purpose + T.needs);
      npc.needs.company = Math.min(1, npc.needs.company + T.needs);
      npc.data.traits.needs = { ...npc.needs };
      session.store?.patchTraits(npc.data.id, { needs: npc.data.traits.needs }).catch((e) => console.warn('needs save failed', e));
      s.time.delayedCall(900, () => { if (s.npcs.includes(npc)) npc.sing(T.words[n % T.words.length]); });
    }
    s.player.setGrowth(me.traits.tutorial?.grown ?? 0, true);
    sound.collect();
    s.mindLog.push({ t: s.mindClock, text: `${me.name} did what was asked: ${g.kind === 'cems' ? `the Cems are awake on ${worldOf(g.star, g.planet)}` : g.kind === 'ember' ? `${g.n} Ember for ${g.who?.name}` : g.design ? `${designModel(g.design)?.def.name} stands` : 'a new Vessel'}` });
    this.shown = 'done';
    s.game.events.emit('goal', { what: g.who && g.kind !== 'design' && g.kind !== 'vessel' ? `${g.who.name.toUpperCase()} THANKS YOU` : 'DONE', next: '', done: true });
  }
}
