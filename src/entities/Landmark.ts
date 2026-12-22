import Phaser from 'phaser';
import { sound } from '../audio/Sound';
import { anim, tex } from '../core/assets';
import { bodyFor } from '../core/body';
import { landmarkOf, materialName, PALETTE, PLANETS, SUPPLIES, type LandmarkDef } from '../core/data';
import { DESIGNS } from '../core/designs';
import { session } from '../core/session';
import type { Light } from '../fx/Lighting';
import type { ReplicantSave } from '../net/store';
import type { PlanetScene } from '../scenes/PlanetScene';
import { ink } from '../ui/ink';
import { planetFor, starById } from '../world/galaxy';

type Pt = { x: number; y: number };
const dayKey = () => { const d = new Date(); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
const WAYS = ['EAST', 'SOUTH EAST', 'SOUTH', 'SOUTH WEST', 'WEST', 'NORTH WEST', 'NORTH', 'NORTH EAST'];
const ADD = Phaser.BlendModes.ADD;

/**
 * A world's landmark and the one thing you can only do there (src/data/landmarks.json): the base of the five kinds.
 * strike(): a swing landed at a point; true when the landmark took it.
 */
export abstract class Landmark {
  protected light: Light;
  constructor(protected s: PlanetScene, readonly def: LandmarkDef, readonly at: Pt, lit: { color: number; radius: number }) {
    this.light = s.lighting.add({ x: at.x, y: at.y - 14, radius: lit.radius, color: lit.color, intensity: 0.8, flicker: 0.08 });
  }

  /** Which way it lies from the square, said once on landing. */
  announce() {
    const c = this.s.map.base.center, a = Math.atan2(this.at.y - c.y, this.at.x - c.x);
    this.s.game.events.emit('notice', `${this.def.say} LIES TO THE ${WAYS[(Math.round(a / (Math.PI / 4)) + 8) % 8]}`);
  }

  /** How often it still pays today. */
  protected get left() {
    const m = session.replicant?.traits.marks?.[this.s.planet.id];
    return this.def.perDay - (m?.day === dayKey() ? m.n : 0);
  }

  /** Counts one payment and throws out the world's own material. */
  protected pay(at: Pt) {
    const s = this.s, me = session.replicant;
    if (!me || this.left <= 0) return false;
    const m = me.traits.marks?.[s.planet.id], n = (m?.day === dayKey() ? m.n : 0) + 1;
    me.traits.marks = { ...me.traits.marks, [s.planet.id]: { day: dayKey(), n } };
    if (!s.shot) session.store?.patchTraits(me.id, { marks: me.traits.marks }).catch((e) => console.warn('landmark save failed', e));
    for (let i = 0; i < this.def.gives; i++) s.spawnShard(at.x, at.y, undefined, 'own');
    return true;
  }

  protected near(p: Pt, r: number) { return Math.hypot(this.s.player.x - p.x, this.s.player.y - p.y) < r; }
  protected ring(at: Pt, color: number, r = 60) {
    const s = this.s, g = s.add.graphics().setDepth(6150).setBlendMode(ADD), t = { r: 4 };
    s.tweens.add({ targets: t, r, duration: 900, ease: 'Cubic.easeOut', onUpdate: (tw) => { g.clear(); g.lineStyle(1, color, 1 - tw.progress).strokeEllipse(at.x, at.y, t.r * 2, t.r * 0.9); }, onComplete: () => g.destroy() });
  }
  protected sprite(key: string, x = this.at.x, y = this.at.y, frame = 0) {
    return this.s.add.sprite(x, y, key, frame).setOrigin(0.5, 1).setDepth(100 + y);
  }

  strike(_x: number, _y: number, _r: number): boolean { return false; }
  abstract update(time: number, dt: number): void;

  static for(s: PlanetScene): Landmark | undefined {
    const def = landmarkOf(s.planet.id), at = s.map.landmark;
    if (!def || !at || s.visit) return undefined;
    const p = { x: at.x * 16 + 8, y: at.y * 16 + 8 };
    if (def.kind === 'chimes') return new SingingArch(s, def, p);
    if (def.kind === 'mirror') return new FarMirror(s, def, p);
    if (def.kind === 'vent') return new Ashmaw(s, def, p);
    if (def.kind === 'moth') return new GreatMoth(s, def, p, at.lanterns ?? []);
    return new DowsingRing(s, def, p);
  }
}

/** Glasswind: strike a chime, hear the arch's tune, play it back; the wind lies down while you stay. */
export class SingingArch extends Landmark {
  readonly chimes: { sprite: Phaser.GameObjects.Sprite; x: number; y: number }[] = [];
  tune: number[] = [];
  state: 'idle' | 'plays' | 'listens' | 'done' = 'idle';
  private heard = 0;
  private until = 0;

  constructor(s: PlanetScene, def: LandmarkDef, at: Pt) {
    super(s, def, at, { color: PALETTE[18], radius: 90 });
    this.sprite('lm_arch');
    s.addSolid(at.x - 32, at.y - 4, 12, 8); s.addSolid(at.x + 32, at.y - 4, 12, 8);
    for (let i = 0; i < 5; i++) {
      const x = at.x + (i - 2) * 20, y = at.y + 22 + (i % 2) * 6;
      this.chimes.push({ sprite: this.sprite('lm_chime', x, y), x, y });
      s.addSolid(x, y - 2, 7, 4);
    }
  }

  private ringChime(i: number) {
    const c = this.chimes[i];
    sound.chime(i);
    c.sprite.setFrame(1);
    this.s.time.delayedCall(320, () => c.sprite.setFrame(0));
    this.s.fx.sparks(c.x, c.y - 20, PALETTE[18], 4);
  }

  private play() {
    this.state = 'plays'; this.heard = 0;
    this.tune.forEach((n, i) => this.s.time.delayedCall(700 + i * 520, () => this.ringChime(n)));
    this.s.time.delayedCall(700 + this.tune.length * 520, () => { if (this.state === 'plays') { this.state = 'listens'; this.until = this.s.time.now + 15000; } });
  }

  strike(x: number, y: number, r: number) {
    const i = this.chimes.findIndex((c) => Math.hypot(c.x - x, c.y - 8 - y) < r + 5);
    if (i < 0) return false;
    if (this.state === 'plays') return true;
    this.ringChime(i);
    if (this.state === 'idle') {
      this.tune = Array.from({ length: this.def.notes ?? 4 }, () => Math.floor(Math.random() * 5));
      this.play();
    } else if (this.state === 'listens') {
      this.until = this.s.time.now + 15000;
      if (this.tune[this.heard] !== i) { this.s.time.delayedCall(350, () => { sound.denied(); this.play(); }); this.state = 'plays'; }
      else if (++this.heard === this.tune.length) this.solved();
    }
    return true;
  }

  private solved() {
    this.state = 'done';
    const s = this.s;
    s.time.delayedCall(450, () => {
      this.chimes.forEach((_, i) => s.time.delayedCall(i * 90, () => this.ringChime(i)));
      this.ring(this.at, PALETTE[18], 110);
      s.storm?.still();
      this.pay({ x: this.at.x, y: this.at.y + 34 });
      s.game.events.emit('notice', 'THE ARCH ANSWERS: THE WIND LIES DOWN');
      s.time.delayedCall(9000, () => { this.state = 'idle'; });
    });
  }

  update(time: number) { if (this.state === 'listens' && time > this.until) this.state = 'idle'; }
}

/** Mirrorfen: the pool shows the Vessels far away, one after another, and what each would tell you. */
export class FarMirror extends Landmark {
  shown: string | null = null;
  private index = 0;
  private nextAt = 0;
  private image?: Phaser.GameObjects.Container;

  constructor(s: PlanetScene, def: LandmarkDef, at: Pt) {
    super(s, def, at, { color: PALETTE[2], radius: 70 });
    s.add.image(at.x, at.y, 'lm_pool').setDepth(1.7);
    s.addSolid(at.x, at.y, 64, 24);
  }

  private far() {
    const here = new Set(this.s.npcs.map((n) => n.data.id));
    return this.s.minds.everyone.filter((r) => r.id !== session.replicant?.id && !here.has(r.id) && !r.traits.blank && !r.traits.held);
  }

  private show(next: boolean) {
    const list = this.far(), s = this.s;
    this.clear();
    if (!list.length) return;
    if (next) this.index++;
    const r = list[this.index % list.length];
    this.shown = r.name;
    const look = bodyFor(s, { ...r } as unknown as ReplicantSave);
    const where = r.status === 'in_transit' ? 'BETWEEN THE STARS' : `ON ${(PLANETS.find((p) => p.star === r.star_id && p.planetIndex === r.planet_index)?.name ?? planetFor(r.star_id, r.planet_index)?.name ?? starById(r.star_id)?.name ?? '?').toUpperCase()}`;
    const body = s.add.sprite(0, 12, look.key, 0).setOrigin(0.5, 1).setAlpha(0.85);
    const title = ink(s.add.bitmapText(0, -44, 'pixel', `${r.name.toUpperCase()}, ${where}`).setOrigin(0.5, 1).setTint(PALETTE[2]));
    const words = r.traits.tell?.text ?? '';
    const say = ink(s.add.bitmapText(0, -26, 'prose', words.length > 170 ? `${words.slice(0, 167)}...` : words).setOrigin(0.5, 1).setCenterAlign().setMaxWidth(230).setTint(PALETTE[20]));
    title.setY(-30 - say.height);
    this.image = s.add.container(this.at.x, this.at.y, [body, title, say]).setDepth(6200).setAlpha(0);
    s.tweens.add({ targets: this.image, alpha: 1, duration: 500 });
    s.tweens.add({ targets: body, scaleX: { from: 0.94, to: 1.06 }, duration: 900, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
    this.ring(this.at, PALETTE[2], 44);
    sound.chime(this.index % 5);
  }

  private clear() { this.image?.destroy(); this.image = undefined; this.shown = null; }

  strike(x: number, y: number, r: number) {
    if (Math.abs(x - this.at.x) > 44 + r || Math.abs(y - this.at.y) > 22 + r) return false;
    this.nextAt = this.s.time.now + (this.def.everyMs ?? 7000);
    this.show(true);
    return true;
  }

  update(time: number) {
    if (!this.near(this.at, 74)) { if (this.image) this.clear(); this.nextAt = 0; return; }
    if (time < this.nextAt) return;
    this.nextAt = time + (this.def.everyMs ?? 7000);
    this.show(!!this.image);
  }
}

/** Cinderwake: feed it Ember and it throws out a glass the Cems' designs need, from any world. */
export class Ashmaw extends Landmark {
  gave: string | null = null;
  private busy = false;
  private price: Phaser.GameObjects.Container;

  constructor(s: PlanetScene, def: LandmarkDef, at: Pt) {
    super(s, def, at, { color: PALETTE[9], radius: 110 });
    this.sprite('lm_vent').play(anim('lm_vent', 'glow'));
    s.addSolid(at.x, at.y - 6, 48, 14);
    s.add.particles(at.x, at.y - 28, 'px', { lifespan: 1500, speedY: { min: -30, max: -12 }, speedX: { min: -6, max: 6 }, x: { min: -6, max: 6 }, alpha: { start: 0.8, end: 0 }, tint: [PALETTE[9], PALETTE[10], PALETTE[23]], frequency: 140, blendMode: ADD }).setDepth(6120);
    this.price = s.add.container(at.x, at.y - 44, [s.add.image(-8, 0, 'shard'), ink(s.add.bitmapText(2, -3, 'pixel', String(def.ember)).setTint(PALETTE[11]))]).setDepth(6200).setAlpha(0);
  }

  strike(x: number, y: number, r: number) {
    if (Math.abs(x - this.at.x) > 26 + r || Math.abs(y - (this.at.y - 8)) > 14 + r) return false;
    if (this.busy) return true;
    const s = this.s, cost = this.def.ember ?? 20, throat = { x: this.at.x, y: this.at.y - 28 };
    if (s.embers < cost) { sound.denied(); s.game.events.emit('notice', `IT WANTS ${cost} EMBER`); return true; }
    this.busy = true;
    s.addEmbers(-cost);
    for (let i = 0; i < 8; i++) {
      const im = s.add.image(s.player.x, s.player.y - 10, 'shard').setDepth(6300);
      s.tweens.add({ targets: im, x: throat.x, y: throat.y, delay: i * 70, duration: 360, ease: 'Quad.easeIn', onComplete: () => im.destroy() });
    }
    s.time.delayedCall(1300, () => {
      const pool = [...new Set(DESIGNS.flatMap((d) => Object.keys(d.from ?? {})))].filter((m) => m !== s.trade.own);
      const m = this.gave = pool[Math.floor(Math.random() * pool.length)];
      s.shake(420, 0.006); sound.erupt();
      s.fx.sparks(throat.x, throat.y, PALETTE[10], 26); s.fx.sparks(throat.x, throat.y, PALETTE[(SUPPLIES.materials as Record<string, { color: number }>)[m].color], 14);
      this.ring(this.at, PALETTE[9], 80);
      s.flyMaterial(m, throat, s.player, this.def.n ?? 3);
      s.game.events.emit('notice', `THE ASHMAW GIVES ${this.def.n} ${materialName(m)}`);
      s.time.delayedCall(900, () => { this.busy = false; });
    });
    return true;
  }

  update() { this.price.setAlpha(this.near(this.at, 60) && !this.busy ? 1 : 0); }
}

/** Lanternfen: follow the great moth from lantern to lantern; at the last it goes with you. */
export class GreatMoth extends Landmark {
  readonly spots: Pt[];
  leg = 0;
  private moth: Phaser.GameObjects.Sprite;
  private flying = false;
  private glow: Light;
  private lamps: { sprite: Phaser.GameObjects.Sprite; light: Light }[] = [];

  constructor(s: PlanetScene, def: LandmarkDef, at: Pt, lanterns: Pt[]) {
    super(s, def, at, { color: PALETTE[18], radius: 40 });
    this.spots = [at, ...lanterns.map((p) => ({ x: p.x * 16 + 8, y: p.y * 16 + 8 }))];
    for (const p of this.spots) {
      this.lamps.push({ sprite: this.sprite('lamp', p.x, p.y).setTint(0x7a8fb0), light: s.lighting.add({ x: p.x, y: p.y - 14, radius: 60, color: PALETTE[2], intensity: 0, flicker: 0.12 }) });
      s.addSolid(p.x, p.y - 2, 6, 4);
    }
    const key = tex('moth', s.planet.id);
    this.moth = s.add.sprite(at.x, at.y - 28, key).setScale(1.5).setDepth(6140).play(anim(key, 'fly'));
    this.glow = s.lighting.add({ x: at.x, y: at.y - 28, radius: 84, color: PALETTE[2], intensity: 1, flicker: 0.1 });
    if (this.left <= 0) this.rest();
  }

  /** It has been followed today: every lantern stays lit and it sleeps above the first. */
  private rest() { this.leg = this.spots.length; for (const l of this.lamps) this.kindle(l); }
  private kindle(l: { sprite: Phaser.GameObjects.Sprite; light: Light }) { l.sprite.clearTint(); this.s.tweens.add({ targets: l.light, intensity: 0.9, duration: 700 }); }

  update(time: number) {
    this.moth.y += Math.sin(time / 260) * 0.12;
    this.glow.x = this.moth.x; this.glow.y = this.moth.y;
    if (this.flying || this.leg >= this.spots.length || !this.near(this.spots[this.leg], 36)) return;
    this.kindle(this.lamps[this.leg]);
    sound.chime(this.leg);
    this.leg++;
    if (this.leg >= this.spots.length) { this.follow(); return; }
    const to = this.spots[this.leg], d = Math.hypot(to.x - this.moth.x, to.y - this.moth.y);
    this.flying = true;
    this.moth.setFlipX(to.x < this.moth.x);
    // slow enough to run after it, and it waits at the next lantern
    this.s.tweens.add({ targets: this.moth, x: to.x, y: to.y - 28, duration: d * 9, ease: 'Sine.easeInOut', onComplete: () => { this.flying = false; } });
  }

  private follow() {
    const s = this.s, me = session.replicant, last = this.spots[this.spots.length - 1];
    this.ring(last, PALETTE[2], 90);
    this.pay({ x: last.x, y: last.y + 12 });
    if (me && !me.traits.moth) {
      me.traits.moth = true;
      if (!s.shot) session.store?.patchTraits(me.id, { moth: true }).catch((e) => console.warn('moth save failed', e));
      s.companion = new Companion(s);
      s.game.events.emit('titlecard', 'A MOTH GOES WITH YOU', 'IT WILL FOLLOW YOUR LIGHT ANYWHERE');
      s.mindLog.push({ t: s.mindClock, text: `${me.name} followed the great moth through the dark, and a small one goes with it now` });
    } else s.game.events.emit('notice', 'EVERY LANTERN BURNS');
  }
}

/** The small moth of Lanternfen that follows you on every world (traits.moth). */
export class Companion {
  readonly sprite: Phaser.GameObjects.Sprite;
  private light: Light;
  constructor(private s: PlanetScene) {
    const key = tex('moth', s.planet.id), p = s.player;
    this.sprite = s.add.sprite(p.x, p.y - 26, key).setScale(0.5).setDepth(6101).play(anim(key, 'fly'));
    this.light = s.lighting.add({ x: p.x, y: p.y, radius: 26, color: PALETTE[2], intensity: 0.5, flicker: 0.1 });
  }
  update(time: number, dt: number) {
    const p = this.s.player, k = Math.min(1, dt / 260);
    const x = p.x + Math.cos(time / 700) * 16, y = p.y - 22 + Math.sin(time / 430) * 6;
    this.sprite.setFlipX(x < this.sprite.x).setVisible(!p.isHidden);
    this.sprite.x += (x - this.sprite.x) * k; this.sprite.y += (y - this.sprite.y) * k;
    this.light.x = this.sprite.x; this.light.y = this.sprite.y; this.light.intensity = p.isHidden ? 0 : 0.5;
  }
}

/** Sunsilt: the ring hums for something buried; the hum quickens as you near it; a swing on the spot digs it up. */
export class DowsingRing extends Landmark {
  buried: Pt | null = null;
  private nextHum = 0;

  constructor(s: PlanetScene, def: LandmarkDef, at: Pt) {
    super(s, def, at, { color: PALETTE[11], radius: 80 });
    this.sprite(tex('lm_ring', s.planet.id));
    s.addSolid(at.x, at.y - 4, 28, 8);
  }

  strike(x: number, y: number, r: number) {
    const s = this.s, b = this.buried, p = s.player;
    if (b && Math.hypot(p.x - b.x, p.y - b.y) < (this.def.digPx ?? 18)) { this.dig(b); return true; }
    if (Math.abs(x - this.at.x) > 20 + r || Math.abs(y - (this.at.y - 14)) > 20 + r) return false;
    if (this.left <= 0) { sound.denied(); s.game.events.emit('notice', 'THE RING IS QUIET UNTIL TOMORROW'); return true; }
    this.buried ??= this.hide();
    this.ring(this.at, PALETTE[11], 120);
    sound.chime(0);
    s.game.events.emit('notice', 'SOMETHING IS BURIED: FOLLOW THE HUM');
    return true;
  }

  private hide(): Pt | null {
    const s = this.s, [a, b] = this.def.farPx ?? [190, 420];
    for (let k = 0; k < 800; k++) {
      const t = Math.random() * Math.PI * 2, d = a + Math.random() * (b - a), x = this.at.x + Math.cos(t) * d, y = this.at.y + Math.sin(t) * d;
      if (s.isWalkable(x, y) && s.isClear(x, y, 28, 20) && !s.inTown(x, y) && !s.blockedAt(x, y)) return { x: Math.round(x), y: Math.round(y) };
    }
    return null;
  }

  private dig(b: Pt) {
    const s = this.s;
    this.buried = null;
    s.shake(200, 0.004); sound.erupt(0.5);
    for (let i = 0; i < 5; i++) s.fx.dust(b.x - 10 + i * 5, b.y, 5);
    s.add.ellipse(b.x, b.y + 2, 20, 8, PALETTE[6], 0.5).setDepth(1.6);
    this.pay(b);
    for (const [m, n] of Object.entries(this.def.extra ?? {})) for (let i = 0; i < n; i++) s.spawnShard(b.x, b.y, undefined, m as 'quartz');
    this.ring(b, PALETTE[11], 50);
    s.game.events.emit('notice', this.left > 0 ? 'THE SILT GIVES IT UP: THE RING HOLDS MORE' : 'THE SILT GIVES IT UP');
  }

  update(time: number) {
    const b = this.buried, p = this.s.player;
    if (!b || time < this.nextHum) return;
    const d = Math.hypot(p.x - b.x, p.y - b.y), k = 1 - Math.min(1, d / 420);
    this.nextHum = time + 150 + (1 - k) * 1450;
    sound.hum(k);
    // the closer, the warmer the light it raises at your feet
    const g = this.s.add.image(p.x, p.y, 'glow').setBlendMode(ADD).setTint(PALETTE[k > 0.93 ? 11 : k > 0.7 ? 10 : 9]).setAlpha(0.25 + 0.5 * k).setScale(0.3 + 0.6 * k, 0.15 + 0.3 * k).setDepth(6110);
    this.s.tweens.add({ targets: g, alpha: 0, duration: 360, onComplete: () => g.destroy() });
  }
}
