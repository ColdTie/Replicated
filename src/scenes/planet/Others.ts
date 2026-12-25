import Phaser from 'phaser';
import { sound } from '../../audio/Sound';
import { anim } from '../../core/assets';
import { bodyFor } from '../../core/body';
import { chat } from '../../core/chat';
import { PALETTE, PLAYER } from '../../core/data';
import { session } from '../../core/session';
import OTHERS from '../../data/others.json';
import { Gear } from '../../entities/Gear';
import type { Npc } from '../../entities/Npc';
import { squash } from '../../entities/Player';
import type { Light } from '../../fx/Lighting';
import type { ReplicantSave, WorldLink } from '../../net/store';
import { ink } from '../../ui/ink';
import { el, openOverlay } from '../../ui/overlay';
import type { PlanetScene } from '../PlanetScene';

type Pt = { x: number; y: number };
/** Where a player is: up here, down in the warren, or in a menu that holds its world still (the star map, the designs). */
type Place = 'up' | 'warren' | 'menu';
/** What a player says of itself: its Vessel's look, since when it has been here, whether it has only just come. */
interface Hello { who: Pick<ReplicantSave, 'id' | 'name' | 'model'> & { traits: Partial<ReplicantSave['traits']> }; since: number; fresh: boolean; me: Me }
/** Where it is and what it does. */
interface Me { x: number; y: number; f: boolean; m: boolean; p: Place }

/** Another player here, as this game knows them. */
export interface Peer extends Hello {
  dev: string;
  seen: number;
  /** where they are drawn now, and the glide to where they last said they are */
  x: number; y: number;
  from: Pt; to: Pt; t0: number; ms: number;
  body?: PeerBody;
}

/** What a copy does, as the game that runs it says: id, x, y, state, facing left, what it does below and where. */
export type CopyWord = [string, number, number, string, 0 | 1, string?, string?];

/** Another player's Vessel in the world: its body, light, name, trail. */
class PeerBody {
  readonly sprite: Phaser.GameObjects.Sprite;
  private shadow: Phaser.GameObjects.Image;
  private gear: Gear;
  private light: Light;
  private name: Phaser.GameObjects.BitmapText;
  private key: string;
  private headY: number;
  readonly color: number;
  private busyUntil = 0;
  private dashUntil = 0;
  private nextGhost = 0;
  private nextStep = 0;

  constructor(private s: PlanetScene, p: Peer) {
    const data = p.who as unknown as ReplicantSave;
    const look = bodyFor(s, data);
    this.key = look.key; this.headY = look.headY;
    this.color = PALETTE[data.traits.trail ?? data.traits.feature ?? PLAYER.feature[1]] ?? PALETTE[10];
    this.shadow = s.add.image(p.x, p.y, 'shadow').setAlpha(0.45).setTint(PALETTE[25]).setDepth(50);
    this.sprite = s.add.sprite(p.x, p.y, this.key).setOrigin(0.5, 1).play(anim(this.key, 'idle'));
    this.gear = new Gear(s, this.sprite, look.model, data.traits.gear ?? 0, this.color, look.anchors);
    this.light = s.lighting.add({ x: p.x, y: p.y, radius: OTHERS.light, color: 0xffe2b8, intensity: 0.9 });
    this.name = ink(s.add.bitmapText(p.x, p.y, 'pixel', p.who.name.toUpperCase()).setOrigin(0.5, 1).setTint(PALETTE[data.traits.feature ?? PLAYER.feature[1]] ?? PALETTE[10]).setDepth(6200).setAlpha(0.85));
    s.fx.sparks(p.x, p.y - 8, this.color, 10);
  }

  sync(p: Peer, time: number) {
    const up = p.me.p !== 'warren', x = Math.round(p.x), y = Math.round(p.y), s = this.s;
    for (const o of [this.sprite, this.shadow, this.name]) o.setVisible(up);
    this.light.active = up;
    this.sprite.setPosition(x, y + 3).setDepth(100 + y);
    this.shadow.setPosition(x, y + 2);
    this.light.x = x; this.light.y = y + this.headY;
    this.name.setPosition(x, y - 23);
    this.gear.image.setVisible(up && (p.who.traits.gear ?? 0) > 0);
    this.gear.sync();
    if (!up) return;
    const gliding = time < p.t0 + p.ms && Math.hypot(p.to.x - p.from.x, p.to.y - p.from.y) > 2;
    if (time > this.busyUntil) {
      this.sprite.setFlipX(p.me.f);
      const want = anim(this.key, p.me.m || gliding ? 'walk' : 'idle');
      if (this.sprite.anims.currentAnim?.key !== want) this.sprite.play(want);
    }
    if (time < this.dashUntil && time > this.nextGhost) {
      this.nextGhost = time + PLAYER.dash.afterimageEveryMs;
      const g = s.add.image(x, y + 3, this.sprite.texture.key, this.sprite.frame.name).setOrigin(0.5, 1).setFlipX(this.sprite.flipX)
        .setTintFill(this.color).setBlendMode(Phaser.BlendModes.ADD).setAlpha(0.55).setDepth(99 + y);
      s.tweens.add({ targets: g, alpha: 0, duration: 220, onComplete: () => g.destroy() });
    }
    if (gliding && time > this.nextStep) { this.nextStep = time + 340; s.fx.dust(x, y + 2, 2); }
  }

  swing(p: Peer, a: { x: number; y: number; h?: boolean; b?: boolean }, time: number) {
    const s = this.s, r = PLAYER.attack.reach * (a.h ? 1.2 : 1);
    this.busyUntil = time + (a.h ? 220 : 150);
    if (Math.abs(a.x) > 0.2) this.sprite.setFlipX(a.x < 0);
    this.sprite.play(anim(this.key, 'attack'), true);
    s.fx.slash(p.x + a.x * r, p.y - 5 + a.y * r, new Phaser.Math.Vector2(a.x, a.y), a.h ? 1.45 : 1, !!a.b);
    squash(s, this.sprite, a.h ? 1.35 : 1.2, a.h ? 0.75 : 0.85, a.h ? 120 : 90);
  }

  dash(time: number) { this.dashUntil = time + PLAYER.dash.ms; this.nextGhost = 0; squash(this.s, this.sprite, 1.4, 0.7, 100); }

  destroy(quiet = false) {
    if (!quiet) this.s.fx.sparks(this.sprite.x, this.sprite.y - 8, this.color, 10);
    this.sprite.destroy(); this.shadow.destroy(); this.gear.destroy(); this.name.destroy();
    this.s.lighting.remove(this.light);
  }
}

const RANK: Record<Place, number> = { up: 0, warren: 1, menu: 2 };

/**
 * The other players on this world (docs/plan-metanoia.md step 5): each game says where its player is over the world's
 * live channel and draws the others. One game runs the town's copies (the first here that is up and about; `guest`
 * is false in it) and says where they are; in the others they only follow. When it leaves, the next takes over.
 * Creatures and storms stay each player's own. What anyone builds or gathers travels through the saves
 * (planet/Saving.ts); the channel only says that there is something to read. Part of PlanetScene; `s` is the scene.
 */
export class Others {
  constructor(readonly s: PlanetScene) {}

  peers = new Map<string, Peer>();
  /** another player's game runs the copies here */
  guest = false;
  private link: WorldLink | null = null;
  private run = 0;
  private timer = 0;
  private since = 0;
  private freshUntil = 0;
  private hidden = false;
  private open = false;
  private place: Place = 'up';
  /** where you stand down in the warren (WarrenScene says) */
  private under: Me | null = null;
  private said?: Me;
  private saidAt = 0;
  private helloAt = 0;
  private copiesAt = 0;
  private readAt = 0;
  private allAt = 0;
  private copies = new Map<string, string>();
  private taken = new Map<string, number>();
  /** copies another player is talking to, by who */
  private talking = new Map<string, string>();
  private reading = false;
  private rowsAt = 0;

  reset() { this.leave(); this.guest = false; this.under = null; this.place = 'up'; }

  /** The world stands: join its channel. */
  begin() {
    const s = this.s, st = session.store, me = session.replicant;
    if (!st || !me || s.shot || s.visit || s.loadFailed || session.memory) return;
    const run = ++this.run;
    void st.world(s.planet.star, s.planet.planetIndex, {
      message: (from, ev, d) => { if (run === this.run) try { this.hear(from, ev, d); } catch (e) { console.warn('world channel', ev, e); } },
      up: () => { if (run === this.run) this.arrive(); },
    }).then((l) => { if (run !== this.run) { l?.close(); return; } this.link = l; if (this.open) this.arrive(); }).catch((e) => console.warn('world channel', e));
    this.timer = window.setInterval(() => this.keep(), 250);
    const onHide = () => {
      if (document.visibilityState === 'hidden') { this.hidden = true; this.say('bye', 0, true); }
      else if (this.hidden) { this.hidden = false; this.arrive(); s.saver.changed([]); }
    };
    const onLeave = () => this.say('bye', 0, true);
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onLeave);
    s.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onLeave);
      this.leave();
    });
  }

  /** Leaves the world's channel. */
  leave() {
    this.run++;
    window.clearInterval(this.timer);
    this.say('bye', 0, true);
    this.link?.close();
    this.link = null; this.open = false;
    for (const p of this.peers.values()) p.body = undefined; // (the scene that drew them is going)
    this.peers.clear(); this.copies.clear(); this.taken.clear(); this.talking.clear();
    this.said = undefined;
  }

  /** (Again) on the channel: those already here come before you. */
  private arrive() {
    this.open = true;
    if (!this.link) return; // (the channel can open before its handle is here)
    this.since = Date.now();
    this.freshUntil = Date.now() + OTHERS.joinMs;
    this.hello('hello');
  }

  private get fresh() { return Date.now() < this.freshUntil; }

  private me(): Me {
    if (this.place === 'warren' && this.under) return this.under;
    const p = this.s.player;
    return { x: Math.round(p?.x ?? 0), y: Math.round(p?.y ?? 0), f: (p?.facing ?? 1) < 0, m: !!p && !p.locked && this.place === 'up' && p.body.velocity.length() > 12, p: this.place };
  }

  /** Your name or look changed: the others hear it. */
  announce() { if (this.peers.size) this.hello('hi'); }

  private hello(ev: 'hello' | 'hi') {
    const r = session.replicant;
    if (!r) return;
    this.helloAt = Date.now();
    const { body, feature, trail, gear } = r.traits;
    this.say(ev, { who: { id: r.id, name: r.name, model: r.model, traits: { body, feature, trail, gear } }, since: this.since, fresh: this.fresh, me: this.me() } satisfies Hello, true);
  }

  /** Tells the others on this world something (nothing is sent while you are alone). */
  say(ev: string, d: unknown, always = false) { if (this.link && (always || (this.peers.size && !this.hidden))) this.link.send(ev, d); }

  /** Asks the game that runs the copies to have one of them do something. */
  ask(what: string, id: string, more?: unknown) { this.say('ask', { what, id, more }); }

  // ------------------------------------------------------------ who is here

  /** The player nearest a point: you, or another (up here). */
  nearest(at: Pt): { x: number; y: number; alive: boolean } {
    const me = this.s.player;
    let best: { x: number; y: number; alive: boolean } = me, bd = me ? Math.hypot(me.x - at.x, me.y - at.y) : Infinity;
    if (this.place !== 'up' && this.peers.size) bd = Infinity;
    for (const p of this.peers.values()) {
      const d = Math.hypot(p.x - at.x, p.y - at.y);
      if (p.me.p !== 'warren' && !this.mine(p) && d < bd) { bd = d; best = { x: p.x, y: p.y, alive: true }; }
    }
    return best;
  }

  /** The same Vessel, open on another device (one of the two is about to rest). */
  private mine(p: Peer) { return p.who.id === session.replicant?.id; }

  /** Who else is here, for the corner label. */
  get here() { return [...this.peers.values()].filter((p) => !this.mine(p)).map((p) => ({ name: p.who.name.toUpperCase(), color: PALETTE[p.who.traits.feature ?? PLAYER.feature[1]] ?? PALETTE[10] })); }

  /** Down in the warren: where you stand there. */
  below(x: number, y: number, f: boolean, m: boolean) { this.under = { x: Math.round(x), y: Math.round(y), f, m, p: 'warren' }; }

  /** Those down in the warren with you, for its view. */
  get underground() { return [...this.peers.values()].filter((p) => p.me.p === 'warren' && !this.mine(p)); }

  /** A few times a second, also while a menu or the warren holds this scene still. */
  private keep() {
    const s = this.s, now = Date.now();
    if (!this.link || this.hidden || !s.player) return;
    this.place = !s.sys.isPaused() ? 'up' : s.scene.isActive('warren') ? 'warren' : 'menu';
    if (this.place !== 'warren') this.under = null;
    for (const p of [...this.peers.values()]) if (now - p.seen > OTHERS.goneMs) this.gone(p);
    if (!this.peers.size && now - this.helloAt > OTHERS.helloMs) this.hello('hello');
    this.choose();
    this.tellMe();
    if (this.place === 'menu') this.tellCopies();
    // what the others saved, read also while this scene stands still
    if (this.place !== 'up' && this.peers.size && now - this.readAt > 4000) { this.readAt = now; void s.saver.flushPlanet(); }
  }

  /** Whose game runs the copies: one up here before one down in the warren before one in a menu; then who came first. */
  private choose() {
    const key = (p: Place, since: number, dev: string) => [RANK[p], since, dev] as const;
    const mine = key(this.place, this.since, this.link?.id ?? '');
    const before = (a: readonly [number, number, string], b: readonly [number, number, string]) => a[0] - b[0] || a[1] - b[1] || (a[2] < b[2] ? -1 : 1);
    const guest = [...this.peers.values()].some((p) => before(key(p.me.p, p.since, p.dev), mine) < 0);
    if (guest === this.guest) return;
    this.guest = guest;
    const s = this.s;
    if (guest) { s.buildings.clearWorkers(); s.warren.toGuest(); } else s.warren.toHost();
    for (const n of s.npcs) n.setPuppet(guest);
    this.copies.clear(); this.talking.clear();
    if (!guest) s.saver.changed([]);
  }

  /** Where you are and what you do, as often as it matters to those who could see it. */
  private tellMe() {
    if (!this.peers.size) return;
    const now = Date.now(), me = this.me(), l = this.said;
    const changed = !l || l.x !== me.x || l.y !== me.y || l.f !== me.f || l.m !== me.m || l.p !== me.p;
    const near = [...this.peers.values()].some((p) => p.me.p === me.p && Math.hypot(p.x - me.x, p.y - me.y) < OTHERS.farPx);
    const urgent = !!l && (l.p !== me.p || (near && l.m && !me.m));
    if (!urgent && now - this.saidAt < (!changed ? OTHERS.stillMs : near ? OTHERS.nearMs : OTHERS.farMs)) return;
    this.said = me; this.saidAt = now;
    this.say('me', me);
  }

  /** You swung or dashed: those near see it at once. */
  act(k: 'swing' | 'dash', a: { x: number; y: number; h?: boolean; b?: boolean }) {
    if (!this.peers.size || ![...this.peers.values()].some((p) => p.me.p === 'up' && Math.hypot(p.x - this.s.player.x, p.y - this.s.player.y) < OTHERS.farPx)) return;
    this.say('act', { k, a: { ...a, x: Math.round(a.x * 100) / 100, y: Math.round(a.y * 100) / 100 }, me: this.me() });
  }

  private gone(p: Peer) {
    this.peers.delete(p.dev);
    p.body?.destroy();
    for (const [id, dev] of this.talking) if (dev === p.dev) this.endTalk(id);
    if (this.mine(p)) return;
    this.s.announceLocation();
    this.s.game.events.emit('notice', `${p.who.name.toUpperCase()} HAS GONE`);
  }

  // ------------------------------------------------------------ what the others say

  private hear(dev: string, ev: string, d: any) {
    const s = this.s, now = Date.now();
    if (!s.player || this.hidden) return;
    const p = this.peers.get(dev);
    if (p) p.seen = now;
    if (ev === 'hello' || ev === 'hi') { this.meet(dev, d as Hello, ev === 'hello'); return; }
    if (ev === 'bye') { if (p) { this.gone(p); this.choose(); } return; }
    // someone we have not met (their hello was lost): ask
    if (!p) { if (now - this.helloAt > 1500) this.hello('hello'); return; }
    if (ev === 'me') this.moved(p, d as Me);
    else if (ev === 'act') {
      this.moved(p, d.me);
      if (p.body && p.me.p === 'up') { if (d.k === 'dash') p.body.dash(performance.now()); else p.body.swing(p, d.a, performance.now()); }
    }
    else if (ev === 'npcs') this.follow(d as CopyWord[]);
    else if (ev === 'node') { const n = s.nodes.find((x) => x.key === d[0]); if (n && d[1] > n.hits) n.setHits(d[1]); }
    else if (ev === 'saved') s.saver.changed(Array.isArray(d) ? d : []);
    else if (ev === 'take') this.tookToo(dev, String(d));
    else if (ev === 'rows') void this.readRows();
    else if (ev === 'sing') { const n = s.npcs.find((x) => x.data.id === d.id); if (n && this.guest) n.sing(String(d.text), { silent: !!d.silent, notes: d.notes }); }
    else if (ev === 'ask' && !this.guest) this.asked(dev, d);
  }

  private meet(dev: string, h: Hello, asks: boolean) {
    const now = Date.now(), old = this.peers.get(dev);
    let since = h.since;
    // clocks differ: whoever has only just come stands after whoever was here
    if (h.fresh && !this.fresh) since = Math.max(since, this.since + 1);
    else if (!h.fresh && this.fresh && this.since <= since) { this.since = since + 1; asks = true; }
    const p: Peer = old ?? { ...h, dev, seen: now, x: h.me.x, y: h.me.y, from: { ...h.me }, to: { ...h.me }, t0: 0, ms: 1 };
    const looks = old && JSON.stringify(old.who) !== JSON.stringify(h.who);
    Object.assign(p, { who: h.who, since, fresh: h.fresh, seen: now });
    if (looks) { p.body?.destroy(true); p.body = undefined; }
    this.moved(p, h.me);
    this.peers.set(dev, p);
    if (!old) this.copies.clear(); // a newcomer hears where every copy is
    if (asks) this.hello('hi');
    this.choose();
    if (this.mine(p)) return;
    if (!old || looks) this.s.announceLocation();
    if (!old) { this.s.game.events.emit('notice', `${h.who.name.toUpperCase()} IS HERE`); sound.letter(); }
  }

  private moved(p: Peer, me: Me) {
    const t = performance.now(), place = p.me.p;
    p.me = me;
    const [lo, hi] = OTHERS.lerpMs;
    const far = place !== me.p || Math.hypot(me.x - p.x, me.y - p.y) > OTHERS.snapPx;
    if (far) { p.x = me.x; p.y = me.y; }
    p.ms = Math.max(lo, Math.min(hi, (t - p.t0) * 1.1));
    p.from = { x: p.x, y: p.y }; p.to = { x: me.x, y: me.y }; p.t0 = t;
  }

  /** Glides everyone toward where they last said they are. */
  glide() {
    const t = performance.now();
    for (const p of this.peers.values()) {
      const k = Math.min(1, (t - p.t0) / p.ms);
      p.x = p.from.x + (p.to.x - p.from.x) * k; p.y = p.from.y + (p.to.y - p.from.y) * k;
    }
  }

  /** Every frame, up here or down in the warren: where everyone is, both ways. */
  tick() {
    if (!this.peers.size) return;
    this.glide();
    this.tellMe();
    this.tellCopies();
  }

  /** Every frame up here. */
  update() {
    if (!this.peers.size) return;
    this.tick();
    const t = performance.now();
    for (const p of this.peers.values()) {
      if (this.mine(p)) continue;
      p.body ??= new PeerBody(this.s, p);
      p.body.sync(p, t);
    }
  }

  // ------------------------------------------------------------ the copies

  /** The game that runs them says where the copies are (those that changed; all of them now and then). */
  tellCopies() {
    const now = Date.now();
    if (this.guest || !this.peers.size || now - this.copiesAt < OTHERS.copiesMs) return;
    this.copiesAt = now;
    if (now - this.allAt > OTHERS.copiesAllMs) { this.allAt = now; this.copies.clear(); }
    const out: CopyWord[] = [];
    for (const n of this.s.npcs) {
      if (n.data.id === 'pending' || n.state === 'born') continue;
      const b = this.s.warren.below.get(n);
      const w: CopyWord = [n.data.id, Math.round(n.x), Math.round(n.y), n.state, n.sprite.flipX ? 1 : 0];
      if (b) w.push(b.task, b.room?.id ?? b.item?.id ?? '');
      const k = JSON.stringify(w);
      if (this.copies.get(n.data.id) === k) continue;
      this.copies.set(n.data.id, k);
      out.push(w);
    }
    if (out.length) this.say('npcs', out);
  }

  private follow(list: CopyWord[]) {
    if (!this.guest) return;
    for (const w of list) {
      const n = this.s.npcs.find((x) => x.data.id === w[0] || x.birthId === w[0]);
      n?.follow(w);
      // one we do not know, or one that has become itself since: its row says who it is
      if ((!n || (n.state === 'blank' && w[3] !== 'blank')) && Date.now() - this.rowsAt > 5000) void this.readRows();
    }
  }

  /** Another player asks something of a copy this game runs. */
  private asked(dev: string, d: { what: string; id: string; more?: any }) {
    const s = this.s, n = s.npcs.find((x) => x.data.id === d.id), p = this.peers.get(dev);
    if (!n || !p) return;
    if (d.what === 'talk') { if (n.startTalk(p)) this.talking.set(d.id, dev); }
    else if (d.what === 'untalk') { if (this.talking.get(d.id) === dev) this.endTalk(d.id); }
    else if (d.what === 'cut') s.minds.cutTree(n);
    else if (d.what === 'demolish') s.minds.demolish(n, String(d.more ?? 'any'));
    else if (d.what === 'come') { if (n.below) s.warren.leave(n); n.come(d.more.to, d.more.face, d.more.ms); }
  }

  private endTalk(id: string) {
    this.talking.delete(id);
    const n = this.s.npcs.find((x) => x.data.id === id);
    if (n && this.s.talker.talk?.npc !== n) n.endTalk();
  }

  /** A copy sang here: the others hear it too. */
  sang(n: Npc, text: string, o: { silent?: boolean; notes?: string }) { if (!this.guest) this.say('sing', { id: n.data.id, text, silent: o.silent, notes: o.notes }); }

  /** The copies' rows changed (a name, a becoming, a wish, a word for you; one born, landed or gone). */
  private async readRows() {
    const s = this.s, st = session.store;
    if (!st || this.reading) return;
    this.reading = true;
    this.rowsAt = Date.now();
    try {
      const { star, planetIndex } = s.planet, run = this.run;
      const rows = await st.listNpcs(star, planetIndex);
      if (run !== this.run) return;
      for (const r of rows) {
        const n = s.npcs.find((x) => x.data.id === r.id || x.birthId === r.id);
        if (!n) { s.settle(r); continue; }
        if (n.data.id === 'pending' || n.state === 'born') continue;
        const t = r.traits, was = n.data.name;
        if (n.data.traits.blank && !t.blank) { n.become(t, r.name); s.time.delayedCall(900, () => s.floatName(n)); }
        else {
          n.data.name = r.name;
          Object.assign(n.data.traits, { wants: t.wants, tell: t.tell, voice: t.voice, temperament: t.temperament, inventory: t.inventory });
          if (this.guest) n.takeNeeds(t);
        }
        if (was !== r.name) s.announceLocation();
      }
      for (const n of [...s.npcs]) if (n.data.id !== 'pending' && n.data.id !== 'thales' && !rows.some((r) => r.id === n.data.id)) s.unsettle(n);
    } catch (e) { console.warn('copies', e); } finally { this.reading = false; }
  }

  // ------------------------------------------------------------ taking things

  /** You picked something up that lay in the world for anyone (a Nous Chip). */
  took(id: string) { this.taken.set(id, Date.now()); this.say('take', id); }

  /** Someone else took it: it is gone here. If both reached for it at once, one of the two gives it back. */
  private tookToo(dev: string, id: string) {
    const s = this.s, mine = this.taken.get(id);
    if (mine && Date.now() - mine < OTHERS.takeMs) {
      const r = session.replicant;
      if (!r || dev > (this.link?.id ?? '')) return;
      this.taken.delete(id);
      r.traits.chips = Math.max(0, (r.traits.chips ?? 0) - 1);
      s.game.events.emit('chips', r.traits.chips);
      session.store?.patchTraits(r.id, { chips: r.traits.chips }).catch((e) => console.warn('chip save failed', e));
      return;
    }
    s.buildings.gone(id);
  }

  // ------------------------------------------------------------ one Vessel, one device

  /** Your Vessel was opened on another device: this one saves what it had, says so and rests. */
  async rest() {
    const s = this.s;
    if (s.saver.closed) return;
    const last = s.player ? s.saver.flushPlanet() : Promise.resolve();
    this.leave();
    chat.stop();
    s.talker.drop();
    await Promise.race([last, new Promise((r) => setTimeout(r, 4000))]);
    s.saver.closed = true;
    sound.rest();
    s.game.loop.sleep();
    openOverlay((form) => {
      form.append(el('h2', { textContent: 'PLAYING ELSEWHERE' }),
        el('p', { textContent: `${session.replicant?.name ?? 'This Vessel'} was opened on another device or in another tab. It can be in one place at a time.` }),
        el('button', { type: 'button', textContent: 'PLAY HERE', onclick: () => location.reload() }));
    });
  }
}
