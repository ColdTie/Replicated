// Who is playing right now: the save store, the picked profile, their replicant and the planet save.
import type { GameStore, PlanetSave, Profile, ReplicantSave } from '../net/store';

export const session: {
  store: GameStore | null;
  profile: Profile | null;
  replicant: ReplicantSave | null;
  planet: PlanetSave | null;
  /** a new player is remembering the beginning (src/core/memory.ts): the real store and profile, waiting; done: it
   * ended, the Vessel wakes next */
  memory: { store: GameStore; profile: Profile; done: boolean } | null;
} = { store: null, profile: null, replicant: null, planet: null, memory: null };
