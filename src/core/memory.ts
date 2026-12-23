// The memory (story/STORY.md): a new player who picks a Vessel held asleep remembers the beginning before it wakes. It is
// the beginning as it is (Tutorial.ts) in a save of its own on this device, one per Vessel, so nothing of it reaches
// the shared galaxy; a reload goes on where it was. While it lasts, session.store / profile / replicant are the memory's
// and session.memory holds the real ones.
import { CloudStore, LocalStore, type GameStore, type Profile, type ReplicantSave } from '../net/store';
import { PLAYER } from './data';
import { HOME } from './home';
import { session } from './session';
import TUT from '../data/tutorial.json';

const keyOf = (id: string) => `replicated.memory.${id}`;
/** a Vessel handed over that has not woken yet */
export const isWaking = (r: ReplicantSave) => !!r.traits.handedBy && !r.traits.awake;
/** ... and has not remembered the beginning */
const toRemember = (r: ReplicantSave) => isWaking(r) && r.traits.tutorial?.step !== 'open';

/** What remembering leaves a Vessel with: fully grown, the stars open, the Cems aboard (they go wherever it goes). */
const REMEMBERED = (r: ReplicantSave): Partial<ReplicantSave['traits']> => ({
  tutorial: { step: 'open', grown: TUT.grow.levels, printed: [], told: Object.keys(TUT.lines) },
  culture: r.traits.culture ?? { from: `${HOME.star}:${HOME.planet}`, at: Date.now() },
});

/**
 * The Vessel just loaded into the session: true if it has the beginning to remember (the session is now the memory's).
 * done: the memory just ended, or was skipped.
 */
export async function remember(store: GameStore, profile: Profile, me: ReplicantSave, done: boolean): Promise<boolean> {
  session.memory = null;
  if (!toRemember(me) || !(store instanceof CloudStore || store instanceof LocalStore)) return false;
  const mem = new LocalStore(true, keyOf(me.id));
  // nobody's mind wakes in a memory: Thales says the words he said
  mem.mindTick = async () => null;
  const p = (await mem.listProfiles())[0] ?? await mem.createProfile({ name: me.name, kid_mode: false, feature_color: me.traits.feature ?? PLAYER.feature[1], sort: 0 });
  const was = await mem.loadReplicant(p);
  if (done || was.traits.tutorial?.step === 'open') {
    const traits = REMEMBERED(me);
    me.traits = { ...me.traits, ...traits };
    // (a save that fails here is made up for by the next one: the whole row goes with it)
    await store.patchTraits(me.id, traits).catch((e) => console.warn('memory end not saved', e));
    return false;
  }
  if (!was.traits.body || was.model !== me.model || was.name !== me.name || was.traits.unnamed) {
    // the body it wakes in later, and no name asked: it names itself at the real waking
    const { feature, gear, trail, body, voice } = me.traits;
    Object.assign(was, { name: me.name, model: me.model, traits: { ...was.traits, feature, gear, trail, body, voice, unnamed: false } });
    await mem.saveReplicant(was);
  }
  session.memory = { store, profile, done: false };
  session.store = mem; session.profile = p; session.replicant = was;
  return true;
}

/** It has woken: the memory's save is no longer needed. */
export function forget(id: string) {
  try { localStorage.removeItem(keyOf(id)); } catch { /* storage blocked */ }
}
