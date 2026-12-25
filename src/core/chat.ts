// The chat between players (story/STORY.md Vessel menu): what was said to you and by you, who is playing now, and the
// word that a message has arrived. One for the whole game (it goes on through a flight), kept up by the galaxy's live
// channel (GameStore.live) where there is one, and by looking every few seconds either way.
import type { GameStore, Letter, LiveLink, ReplicantSave, ReplicantSummary } from '../net/store';
import CHAT from '../data/chat.json';

const load = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const save = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private window */ } };

/** A player's Vessel you can write to: another player's, awake or not playing now. */
export const isPlayer = (r: ReplicantSummary, meId: string) => !!r.profile_id && !r.traits.held && r.id !== meId;

class Chat {
  /** newest first, as the store gives them */
  messages: Letter[] = [];
  people: ReplicantSummary[] = [];
  /** the Vessels being played right now (empty without the live channel) */
  playing = new Set<string>();
  /** the page is open: look more often */
  open = false;
  /** something changed: the open page draws itself again */
  onChange?: () => void;
  /** a message has just reached you */
  onArrive?: (m: Letter, from: ReplicantSummary) => void;

  /** this Vessel was opened on another device, which plays it now */
  onTaken?: () => void;

  private store: GameStore | null = null;
  private me = '';
  private link: LiveLink | null = null;
  private told = new Set<string>();
  private timer = 0;
  private lastLook = 0;
  private lastPeople = 0;
  private looking = false;
  private run = 0;

  /** Begins for this player (again with the same one: nothing changes). */
  begin(store: GameStore, me: ReplicantSave) {
    if (this.store === store && this.me === me.id) return;
    this.stop();
    this.store = store; this.me = me.id;
    const run = ++this.run;
    void this.look(true).then(() => { if (run === this.run) for (const m of this.arrived()) this.told.add(m.id); });
    void store.live(me.id, { playing: (ids) => { if (run !== this.run) return; this.playing = new Set(ids); this.onChange?.(); }, chat: () => { if (run === this.run) void this.look(); }, taken: () => { if (run === this.run) this.onTaken?.(); } })
      .then((l) => { if (run === this.run) this.link = l; else l?.close(); }).catch((e) => console.warn('live channel', e));
    this.timer = window.setInterval(() => this.tick(), 1000);
  }

  stop() {
    this.run++;
    window.clearInterval(this.timer);
    this.link?.close();
    this.link = null; this.store = null; this.me = '';
    this.messages = []; this.people = []; this.playing = new Set(); this.told.clear();
    this.lastLook = 0; this.lastPeople = 0; this.looking = false;
  }

  /** Reads the messages again (and who there is, now and then). */
  async look(people = false) {
    const st = this.store, run = this.run;
    if (!st || this.looking) return;
    this.looking = true;
    this.lastLook = Date.now();
    try {
      if (people || !this.people.length || Date.now() - this.lastPeople > CHAT.peopleMs) {
        const all = await st.listReplicants();
        if (run !== this.run) return;
        this.people = all.filter((r) => isPlayer(r, this.me));
        this.lastPeople = Date.now();
      }
      const list = this.people.length ? await st.chat(this.me, this.people.map((r) => r.id), CHAT.keep) : [];
      if (run !== this.run) return;
      const before = this.messages.map((m) => m.id).join();
      this.messages = list;
      if (before !== list.map((m) => m.id).join()) this.onChange?.();
    } catch (e) { console.warn('chat', e); } finally { if (run === this.run) this.looking = false; }
  }

  private tick() {
    if (Date.now() - this.lastLook > (this.open ? CHAT.openPollMs : CHAT.pollMs) && !document.hidden) void this.look();
    // (before the first look is over everything is old news)
    let any = false;
    for (const m of this.arrived()) {
      if (this.told.has(m.id) || !this.lastPeople) continue;
      this.told.add(m.id);
      any = true;
      const from = this.people.find((r) => r.id === m.from_replicant);
      // (the open page may have shown it before this look: read already, no news)
      if (from && this.isNew(m)) this.onArrive?.(m, from);
    }
    if (any || this.open) this.onChange?.();
  }

  /** Messages to you whose light has reached you. */
  private arrived() { const now = Date.now(); return this.messages.filter((m) => m.to_replicant === this.me && Date.parse(m.arrives_at) <= now); }

  /** What was said with one player, oldest first. */
  thread(id: string) { return this.messages.filter((m) => m.from_replicant === id || m.to_replicant === id).reverse(); }

  private key(id: string) { return `replicated.chat.seen.${this.me}.${id}`; }
  /** Arrived messages not yet read, from one player or from all (per device). */
  unread(id?: string) {
    return this.arrived().filter((m) => m.from_replicant && (!id || m.from_replicant === id) && this.isNew(m)).length;
  }
  private isNew(m: Letter) { return !!m.from_replicant && Date.parse(m.arrives_at) > (Number(load(this.key(m.from_replicant))) || 0); }
  markRead(id: string) {
    const last = Math.max(0, ...this.arrived().filter((m) => m.from_replicant === id).map((m) => Date.parse(m.arrives_at)));
    if (last > (Number(load(this.key(id))) || 0)) save(this.key(id), String(last));
  }

  async send(me: ReplicantSave, toId: string, text: string, delaySeconds: number) {
    const st = this.store, body = text.trim().slice(0, CHAT.max);
    if (!st || !body) return;
    await st.sendMessage(me, toId, body, delaySeconds);
    this.link?.said();
    this.looking = false; // a look already out may have missed it
    await this.look();
    this.onChange?.();
  }
}

export const chat = new Chat();
