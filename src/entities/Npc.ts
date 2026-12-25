// A copy left behind to run the planet. It lives on its own lot in the town (src/world/town.ts), strolls around its
// home and its street, mines crystals near home, carries Embers back to the Replicator, and greets you when you come
// close. Its drift (visor, headgear, trail) tells it apart at a glance.
import Phaser from 'phaser';
import HOMEWORLD from '../data/homeworld.json';
import { sound, type Instrument, type Mood, type Tempo } from '../audio/Sound';
import { anim } from '../core/assets';
import { bodyFor, ensureBodyTexture, kitColor } from '../core/body';
import { BUILDINGS, MIND, NEEDS, PALETTE, PLAYER, SUPPLIES, VILLAGE, WARREN } from '../core/data';
import { TOWN_TUNING, surfaceRoute } from '../world/town';
import { DRIFT, stat } from '../core/drift';
import { session } from '../core/session';
import type { Light } from '../fx/Lighting';
import type { ReplicantSave } from '../net/store';
import type { PlanetScene } from '../scenes/PlanetScene';
import { Gear } from './Gear';
import type { BuildJob } from './Village';
import type { BelowTask } from './Warren';
import type { WarrenRoom } from '../net/store';
import { squash } from './Player';
import OTHERS from '../data/others.json';
import type { CopyWord } from '../scenes/planet/Others';

type State = 'idle' | 'walk' | 'mine' | 'carry' | 'greet' | 'born' | 'hammer' | 'chore' | 'below' | 'blank' | 'held' | 'visit' | 'talk';
/** Something a copy decided to do with its hands: walk there, swing a few times, then it happens. */
interface Chore { x: number; y: number; swings: number; swing: () => void; done: () => void }
type Pt = { x: number; y: number };

const THALES_KEEP = HOMEWORLD.thales.keepPx;

export class Npc {
  readonly sprite: Phaser.GameObjects.Sprite;
  private shadow: Phaser.GameObjects.Image;
  private gear: Gear;
  private light: Light;
  private carried?: Phaser.GameObjects.Image;
  private key: string;
  trailColor: number;
  x: number; y: number;
  state: State = 'idle';
  private target: Pt | null = null;
  private until = 0;
  private nextTrip: number;
  private nextGreet = 0;
  private nextSparkle = 0;
  private swings = 0;
  private mineAt: Pt | null = null;
  private job: BuildJob | null = null;
  private chore: Chore | null = null;
  /** what a hello interrupted, taken up again after it */
  private afterGreet: State = 'idle';
  /** heading for the hatch to go down and do this */
  private descent: { task: BelowTask; room?: WarrenRoom } | null = null;
  private nextBuild: number;
  /** lonely: walking over to someone (or the Meeting Hall) to stand together a while */
  private seek: { who?: Npc; player?: boolean } | null = null;
  private nextSeek = 0;
  private visitWith?: Npc;
  /** called to someone's waking: whom to face there, how long to stay (Awakening) */
  private called: { face: Pt; ms: number } | null = null;
  /** hop height, added on top of the walking position */
  z = 0;
  /** where it lives: the yard of its lot in the town (px); strolls and crystal trips start from here */
  home?: Pt;
  /** stands where it is put (the opening holds Thales beside you) */
  hold = false;
  /** a way round something in the way (waypoints over open ground) toward `routeFor` */
  private route: Pt[] | null = null;
  private routeFor: Pt | null = null;
  private reroutes = 0;
  /** 0 rested .. 1 weary: climbs while awake, cleared by a sleep in a resting station */
  weary = 0;
  /** company and purpose: 0 empty .. 1 full (src/data/needs.json); rest is 1 - weary. They do not eat or drink. */
  needs: { company: number; purpose: number };
  private nextNeedsSave = 0;
  private nextYawn = 0;
  /** the night level at which this copy turns in: its chosen bedtime, else early birds and night owls from its id */
  private seedNight: number;
  get temper() { return this.data.traits.temperament; }
  get nightFrom() {
    const b = this.temper?.bedtime;
    return b === 'early' ? 0.4 : b === 'late' ? 0.8 : b === 'even' ? 0.6 : this.seedNight;
  }
  /** walking pace from its temperament */
  get pace() { const p = this.temper?.pace; return p === 'slow' ? 0.85 : p === 'quick' ? 1.15 : 1; }

  /** the row this copy becomes, while that row is still being written (data.id is 'pending' then) */
  birthId?: string;
  /** another player's game runs the copies here: this one only follows what it says (planet/Others.ts) */
  puppet = false;
  private glide: { from: Pt; to: Pt; t0: number; ms: number } | null = null;

  constructor(private scene: PlanetScene, readonly data: ReplicantSave, x: number, y: number) {
    this.x = x; this.y = y;
    const look = bodyFor(scene, data);
    this.key = look.key;
    this.trailColor = data.traits.blank ? PALETTE[21] : PALETTE[data.traits.trail ?? kitColor(data.traits.body?.accent, 10)];
    this.shadow = scene.add.image(x, y, 'shadow').setAlpha(0.45).setTint(PALETTE[25]).setDepth(50);
    this.sprite = scene.add.sprite(x, y, this.key).setOrigin(0.5, 1).play(anim(this.key, 'idle'));
    this.sprite.anims.setProgress(Math.random());
    this.gear = new Gear(scene, this.sprite, look.model, data.traits.blank ? 0 : data.traits.gear ?? 0, this.trailColor, look.anchors);
    // a small warm light: copies are "ours", like the base
    this.light = scene.lighting.add({ x, y, radius: 34 * stat(data, 'light'), color: 0xffe2b8, intensity: 0.75 });
    this.nextTrip = scene.time.now + DRIFT.tripMs * (0.5 + Math.random()) / stat(data, 'gather');
    // copies get to work soon after you arrive, one after another
    this.nextBuild = scene.time.now + 3500 + Math.random() * 5000;
    const [lo, hi] = WARREN.rest.nightFrom;
    this.seedNight = lo + ((this.voiceSeed >>> 8) % 100) / 100 * (hi - lo);
    // how tired it is carries over; a copy that slept while you were away comes back rested (Warren checks the bed)
    this.weary = data.traits.weary ?? Math.min(0.6, ((this.voiceSeed >>> 16) % 100) / 160);
    const saved = data.traits.needs as { company?: number; purpose?: number } | undefined;
    this.needs = { company: saved?.company ?? 0.7, purpose: saved?.purpose ?? 0.7 };
    this.sync();
    if (data.traits.blank) this.setBlank();
    else if (data.traits.held) this.setHeld();
  }

  /** rest, company and purpose averaged, lifted a little by the warren's murals. */
  get mood() {
    const n = this.needs;
    const base = (1 - this.weary + n.company + n.purpose) / 3;
    const w = this.scene.warren;
    const finer = Math.min(SUPPLIES.upgrade.moodMax, w.upgradeLevels * SUPPLIES.upgrade.moodPerLevel);
    // things from other worlds in the store (supplies.json signature)
    return Math.min(1, base + Math.min(NEEDS.muralMoodMax, w.muralCount * NEEDS.muralMood) + finer + this.scene.trade.importMood + (this.scene.buildings?.homeMood ?? 0));
  }
  get moodWord(): 'content' | 'low' | 'bleak' { const m = this.mood; return m > 0.6 ? 'content' : m > 0.35 ? 'low' : 'bleak'; }
  /** Which needs are low, in words ("lonely (company 20%)"). */
  lowNeeds(): string[] {
    const out: string[] = [];
    const n = this.needs, pct = (v: number) => `${Math.round(v * 100)}%`;
    if (this.weary > 0.8) out.push(`weary (rest ${pct(1 - this.weary)})`);
    if (n.company < NEEDS.lowBelow) out.push(`lonely (company ${pct(n.company)})`);
    if (n.purpose < NEEDS.lowBelow) out.push(`aimless (purpose ${pct(n.purpose)})`);
    return out;
  }

  /** Finished something: purpose fills (more for a want met). */
  onWorked(want = false) {
    const shop = this.scene.buildings?.has('workshop') ? BUILDINGS.communal.workshopPurpose : 1;
    this.needs.purpose = Math.min(1, this.needs.purpose + (want ? NEEDS.purposeOnWant : NEEDS.purposeOnWork) * shop);
  }

  /** Needs change with time, here or while nobody was here (hours). */
  advanceNeeds(hours: number) {
    const n = this.needs, d = NEEDS.decayHours;
    n.purpose = Math.max(0, n.purpose - hours / d.purpose);
    const soc = this.temper?.sociability;
    // on load the copies' away-time is counted before the original exists: no player yet means nobody near
    const p = this.scene.others.nearest(this) as { x: number; y: number; alive: boolean } | undefined;
    const near = (!this.scene.visit && !!p?.alive && Math.hypot(p.x - this.x, p.y - this.y) < NEEDS.companyNearPx)
      || this.scene.npcs.some((o) => o !== this && !o.below && Math.hypot(o.x - this.x, o.y - this.y) < NEEDS.companyNearPx * 0.7);
    const rate = soc === 'solitary' ? 0.5 : soc === 'clingy' ? 1.5 : 1;
    if (hours >= 0.01) {
      // time away: copies that share a planet keep each other company; one alone grows lonely
      const others = this.scene.npcs.some((o) => o !== this);
      if (others) n.company += (Math.max(n.company, NEEDS.togetherCompany) - n.company) * Math.min(1, hours / 2);
      else n.company = Math.max(0, n.company - (hours * rate) / d.company);
      return;
    }
    const gain = this.state === 'visit' ? NEEDS.seek.gainPerHour : NEEDS.companyGainPerHour;
    n.company = near ? Math.min(1, n.company + (hours * gain) / rate) : Math.max(0, n.company - (hours * rate) / d.company);
  }

  /** Writes needs and weariness to its row now and then (not for screenshot copies). */
  private saveNeeds(time: number, force = false) {
    if (!force && time < this.nextNeedsSave) return;
    this.nextNeedsSave = time + 180_000;
    const st = session.store;
    if (!st || this.scene.shot || this.data.id.startsWith('fake') || this.data.id === 'pending') return;
    this.data.traits.needs = { ...this.needs };
    this.data.traits.weary = Math.round(this.weary * 100) / 100;
    st.patchTraits(this.data.id, { needs: this.data.traits.needs, weary: this.data.traits.weary }, this.below ? undefined : { x: this.x, y: this.y }).catch(() => undefined);
  }

  /** Born blank: grey, dim and still by the Replicator until its first wake makes it itself. */
  get blank() { return this.state === 'blank' || this.state === 'held'; }
  /** Held asleep for a new player (wake or hold at the Replicator): dim, still, its visor dark, no mind. */
  get held() { return this.state === 'held'; }
  private setHeld() {
    this.state = 'held';
    this.sprite.setTint(0x6a7096);
    this.sprite.anims.pause();
    this.gear.image.setAlpha(0.4);
    this.light.intensity = 0.18;
    this.light.active = true;
    this.scene.tweens.add({ targets: this.light, intensity: 0.32, duration: 2600, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
  }
  private setBlank() {
    this.state = 'blank';
    this.sprite.setTint(0x7a7f96);
    this.light.intensity = 0.25;
    this.light.active = true;
  }

  /**
   * The becoming: the copy chose its body, voice, temperament, wants and name. The parts snap on in a white flash,
   * the visor flickers through the colors and lights in its own, and it moves for the first time.
   */
  become(traits: ReplicantSave['traits'], name?: string) {
    Object.assign(this.data.traits, traits, { blank: false, v: 1 });
    if (name) this.data.name = name;
    const sc = this.scene, s = this.sprite;
    const look = bodyFor(sc, this.data);
    this.trailColor = PALETTE[this.data.traits.trail ?? kitColor(this.data.traits.body?.accent, 10)];
    this.state = 'born';
    s.clearTint();
    s.setTintFill(0xffffff);
    sound.birth();
    sc.fx.sparks(this.x, this.y - 10, this.trailColor, 16);
    sc.time.delayedCall(140, () => {
      this.key = look.key;
      s.setTexture(look.key, 0);
      s.clearTint();
      squash(sc, s, 1.3, 0.75, 140);
      this.gear.setAnchors(look.anchors);
      this.gear.setFrame(this.data.traits.gear ?? 0, this.trailColor);
      this.light.intensity = 0.75;
      // the visor flickers through every color and settles on its own
      const keys = this.data.traits.body ? PLAYER.featureColors.map((f) => ensureBodyTexture(sc, this.data.traits.body, f[1])) : [look.key];
      let i = 0;
      const flick = sc.time.addEvent({
        delay: 70, repeat: 8,
        callback: () => {
          i++;
          s.setTexture(i > 8 ? look.key : keys[i % keys.length], 0);
          if (i > 8) { s.play(anim(look.key, 'idle')); flick.remove(); this.state = 'greet'; this.until = sc.time.now + 1200; this.hop(); sc.fx.sparks(this.x, this.y - 12, PALETTE[this.data.traits.feature ?? 10], 10); }
        },
      });
    });
  }

  get weariness(): 'rested' | 'tired' | 'weary' { return this.weary < 0.35 ? 'rested' : this.weary < 0.8 ? 'tired' : 'weary'; }

  /** Building-up effect as this copy steps out of the Replicator, its body whole. Calls done() when it can walk. */
  playBirth(done: () => void) {
    this.state = 'born';
    const s = this.sprite;
    const h = s.height;
    const line = this.scene.add.rectangle(s.x, s.y, 16, 1, this.trailColor).setBlendMode(Phaser.BlendModes.ADD).setDepth(6150);
    const shown = { rows: 0 };
    this.gear.image.setAlpha(0);
    s.setTintFill(0xffffff);
    this.scene.tweens.add({
      targets: shown, rows: h, duration: 1400, ease: 'Linear',
      onUpdate: () => {
        const r = Math.floor(shown.rows);
        s.setCrop(0, h - r, s.width, r);
        line.setPosition(s.x, s.y - r);
        if (Math.random() < 0.4) this.scene.fx.sparks(s.x + (Math.random() - 0.5) * 12, s.y - r, this.trailColor, 1);
      },
      onComplete: () => {
        line.destroy();
        s.setCrop();
        s.clearTint();
        squash(this.scene, s, 1.3, 0.75, 140);
        this.scene.fx.sparks(s.x, s.y - 10, this.trailColor, 18);
        this.gear.image.setAlpha(1);
        if (this.data.traits.blank) { s.play(anim(this.key, 'idle')); this.setBlank(); done(); return; }
        if (this.data.traits.held) { s.play(anim(this.key, 'idle')); this.setHeld(); done(); return; }
        // the visor flickers through colors and settles on its own drift color (copies born before session 9)
        const keys = PLAYER.featureColors.map((f) => bodyFor(this.scene, { ...this.data, traits: { ...this.data.traits, feature: f[1] } }).key);
        let i = 0;
        const flick = this.scene.time.addEvent({
          delay: 70, repeat: 8,
          callback: () => {
            i++;
            const k = i > 8 ? this.key : keys[i % keys.length];
            s.setTexture(k, s.frame.name);
            if (i > 8) { s.play(anim(this.key, 'idle')); flick.remove(); this.state = 'greet'; this.until = this.scene.time.now + 900; this.hop(); done(); }
          },
        });
      },
    });
  }

  /** The original handed it something, or works beside it: it turns to them and hops. */
  thank() {
    if (this.state === 'born' || this.state === 'below' || this.blank) return;
    this.sprite.setFlipX(this.scene.player.x < this.x);
    this.hop();
    sound.pet();
  }

  private hop() {
    this.scene.tweens.add({ targets: this, z: 6, duration: 140, yoyo: true, ease: 'Quad.easeOut' });
    squash(this.scene, this.sprite, 0.8, 1.2, 120);
  }

  /** Down in the warren (digging or asleep): nothing of the copy is on the surface. */
  get below() { return this.state === 'below'; }

  update(time: number, dt: number) {
    if (this.state === 'born' || this.state === 'blank' || this.state === 'held') { this.sync(); return; }
    if (this.state === 'below') return;
    if (this.puppet) { this.updatePuppet(time); return; }
    const p = this.scene.others.nearest(this);
    const dp = Math.hypot(p.x - this.x, p.y - this.y);

    // say hello when you come close: turn, hop, chirp (a solitary copy waits for you to come closer)
    const soc = this.temper?.sociability;
    const greetAt = soc === 'solitary' ? 18 : soc === 'clingy' ? 44 : 30;
    if (dp < greetAt && time > this.nextGreet && p.alive && this.state !== 'mine' && this.state !== 'talk') {
      this.nextGreet = time + (soc === 'solitary' ? 34_000 : soc === 'clingy' ? 11_000 : 20_000);
      // a hello never drops what it was on its way to do (a chore left pending would be done wherever it walked next)
      if (this.state !== 'greet') this.afterGreet = ['walk', 'carry', 'chore', 'hammer'].includes(this.state) ? this.state : 'idle';
      this.state = 'greet';
      this.until = time + 900;
      this.sprite.setFlipX(p.x < this.x);
      this.hop();
      sound.pet();
    }

    switch (this.state) {
      case 'greet':
        if (time > this.until) { this.state = this.afterGreet; this.afterGreet = 'idle'; }
        break;
      case 'idle':
        if (time > this.until) this.think(time);
        break;
      case 'visit':
        this.updateVisit(time);
        break;
      case 'walk':
      case 'carry':
        // going to be with someone: follow them if they have moved on
        if (this.seek?.who && this.target) {
          const w = this.seek.who, to = { x: w.x + (this.x < w.x ? -14 : 14), y: w.y + 2 };
          if (Math.hypot(to.x - this.target.x, to.y - this.target.y) > 20 && this.scene.isWalkable(to.x, to.y)) this.target = to;
        }
        if (this.target && this.walkTo(this.target, dt)) {
          if (this.state === 'carry') this.deliver(time);
          else if (this.mineAt) { this.state = 'mine'; this.swings = 0; this.until = time; }
          else if (this.chore) { this.state = 'chore'; this.swings = 0; this.until = time; }
          else if (this.descent) { const d = this.descent; this.descent = null; this.scene.warren.enter(this, d.task, d.room); return; }
          else if (this.job) { this.state = 'hammer'; this.swings = 0; this.until = time; this.scene.village.showGhost(this.job, 0); }
          else if (this.called) { this.state = 'visit'; this.until = time + this.called.ms; this.sprite.setFlipX(this.called.face.x < this.x); this.called = null; this.hop(); }
          else if (this.seek) this.arriveVisit(time);
          else { this.state = 'idle'; this.until = time + 800 + Math.random() * 2500; }
        } else if (!this.target) {
          if (this.job) { this.scene.village.release(this.job); this.job = null; this.nextBuild = time + 5000; }
          if (this.descent) { this.scene.warren.release(this); this.descent = null; }
          this.chore = null;
          this.seek = null;
          this.called = null;
          this.state = 'idle';
        }
        break;
      case 'chore':
        if (time > this.until) {
          const c = this.chore;
          if (!c) { this.state = 'idle'; break; }
          if (this.swings >= c.swings) {
            this.chore = null;
            c.done();
            this.onWorked();
            this.hop();
            this.state = 'idle';
            this.until = time + 1500;
            break;
          }
          this.swings++;
          this.until = time + VILLAGE.hammerMs;
          this.sprite.play(anim(this.key, 'attack'), true);
          this.sprite.setFlipX(c.x < this.x);
          c.swing();
        }
        break;
      case 'hammer':
        if (time > this.until) {
          const job = this.job!;
          if (this.swings >= VILLAGE.hammerSwings) {
            this.scene.village.complete(job);
            this.onWorked();
            this.job = null;
            sound.build({ x: this.x, y: this.y });
            this.hop();
            this.state = 'idle';
            this.until = time + 1500;
            this.nextBuild = time + 4000 + Math.random() * 6000;
            break;
          }
          this.swings++;
          this.until = time + VILLAGE.hammerMs;
          this.sprite.play(anim(this.key, 'attack'), true);
          this.sprite.setFlipX(job.x < this.x);
          this.scene.fx.sparks(job.x + (Math.random() - 0.5) * 8, job.y - 6 - Math.random() * 10, job.tint !== undefined ? PALETTE[job.tint] : PALETTE[10], 3);
          this.scene.village.showGhost(job, this.swings / VILLAGE.hammerSwings);
          sound.hit(false, { x: this.x, y: this.y });
        }
        break;
      case 'mine':
        if (time > this.until) {
          if (this.swings++ >= 3) { this.pickUp(); break; }
          this.until = time + 450;
          this.sprite.play(anim(this.key, 'attack'), true);
          this.sprite.setFlipX(this.mineAt!.x < this.x);
          this.scene.fx.sparks(this.mineAt!.x, this.mineAt!.y - 6, PALETTE[10], 3);
          sound.crystal({ x: this.x, y: this.y });
        }
        break;
    }

    // weariness builds while awake (lamps in the warren slow it); needs tick; the light shows the mood
    const lampBonus = Math.min(NEEDS.lampWakeMax, this.scene.warren.lampCount * NEEDS.lampWakeBonus);
    this.weary = Math.min(1, this.weary + ((1 - lampBonus) * dt) / (WARREN.rest.wearyAfterMinutes * 60_000));
    this.advanceNeeds(dt / 3_600_000);
    this.saveNeeds(time);
    const [lo, hi] = NEEDS.moodLight;
    this.light.intensity = 0.75 * (lo + (hi - lo) * this.mood) * (1 - 0.3 * this.weary);
    if (this.weary > 0.7 && time > this.nextYawn && (this.state === 'idle' || this.state === 'walk')) {
      this.nextYawn = time + 9000 + Math.random() * 12000;
      squash(this.scene, this.sprite, 0.9, 1.12, 260);
      const puff = this.scene.add.image(this.x + (this.sprite.flipX ? -5 : 5), this.y - 16, 'px').setTint(PALETTE[21]).setAlpha(0.5).setDepth(6090);
      this.scene.tweens.add({ targets: puff, y: puff.y - 8, alpha: 0, scale: 2, duration: 900, onComplete: () => puff.destroy() });
    }
    const moving = this.state === 'walk' || this.state === 'carry';
    const working = this.state === 'mine' || this.state === 'hammer';
    if (!working || time > this.until - 300) {
      const want = anim(this.key, moving ? 'walk' : 'idle');
      if (this.sprite.anims.currentAnim?.key !== want && !working) this.sprite.play(want);
    }
    // trail: little sparkles in the copy's own color when it walks
    if (moving && time > this.nextSparkle) {
      this.nextSparkle = time + 160;
      this.scene.fx.sparks(this.x, this.y, this.trailColor, 1);
    }
    this.sync();
  }

  // --- run by another player's game ---

  /** Handed to another player's game (on), or taken over from it: it drops what it was doing either way. */
  setPuppet(on: boolean) {
    if (on === this.puppet) return;
    this.puppet = on;
    this.glide = null;
    this.drop();
    this.target = null; this.afterGreet = 'idle';
    if (['born', 'blank', 'held', 'below'].includes(this.state)) return;
    if (this.state === 'talk' && this.scene.talker.talk?.npc === this) { this.talkResume = { state: 'idle', left: 800 }; return; }
    this.state = 'idle';
    this.until = this.scene.time.now + 400 + Math.random() * 1600;
  }

  /** Lets go of its work, its errand, whom it was going to and what it carries. */
  private drop() {
    if (this.job) { this.scene.village.release(this.job); this.job = null; }
    if (this.descent) { this.scene.warren.release(this); this.descent = null; }
    if (this.carried) { this.carried.destroy(); this.carried = undefined; }
    this.mineAt = null; this.chore = null; this.seek = null; this.called = null;
    this.endVisit();
  }

  /** What the game that runs it says it does now. */
  follow([, x, y, state, left, task, where]: CopyWord) {
    if (!this.puppet || this.state === 'born') return;
    if (this.blank) { this.x = x; this.y = y; return; }
    if (state === 'below') { this.glide = null; this.scene.warren.mirror(this, (task ?? 'idle') as BelowTask, where); return; }
    if (state === 'blank' || state === 'held') return;
    if (this.state === 'below') this.scene.warren.leave(this);
    if (this.scene.talker.talk?.npc === this) return; // it stands with you
    const t = performance.now(), far = Math.hypot(x - this.x, y - this.y) > OTHERS.snapPx;
    if (far) { this.x = x; this.y = y; }
    this.glide = { from: { x: this.x, y: this.y }, to: { x, y }, t0: t, ms: OTHERS.copiesMs * 1.15 };
    const was = this.state;
    this.state = state as State;
    if (Math.abs(x - this.x) < 1) this.sprite.setFlipX(!!left); else this.sprite.setFlipX(x < this.x);
    if (this.state === was) return;
    if (this.state === 'greet') { this.hop(); sound.pet(); }
    if (this.state === 'carry') this.carried ??= this.scene.add.image(this.x, this.y - 22, 'shard').setDepth(6090);
    else if (this.carried) {
      const c = this.carried, r = this.scene.replicatorSpot;
      this.carried = undefined;
      this.scene.tweens.add({ targets: c, x: r.x, y: r.y - 12, duration: 300, ease: 'Quad.easeIn', onComplete: () => c.destroy() });
    }
  }

  private updatePuppet(time: number) {
    const g = this.glide;
    const k = g ? Math.min(1, (performance.now() - g.t0) / g.ms) : 1;
    if (g) { this.x = g.from.x + (g.to.x - g.from.x) * k; this.y = g.from.y + (g.to.y - g.from.y) * k; }
    const moving = !!g && k < 1 && Math.hypot(g.to.x - g.from.x, g.to.y - g.from.y) > 0.8;
    if (this.state === 'mine' || this.state === 'hammer' || this.state === 'chore') {
      if (time > this.until) {
        this.until = time + VILLAGE.hammerMs;
        this.sprite.play(anim(this.key, 'attack'), true);
        this.scene.fx.sparks(this.x + (this.sprite.flipX ? -10 : 10), this.y - 6 - Math.random() * 6, PALETTE[10], 2);
        sound.hit(false, { x: this.x, y: this.y });
      }
    } else {
      const want = anim(this.key, moving ? 'walk' : 'idle');
      if (this.sprite.anims.currentAnim?.key !== want) this.sprite.play(want);
    }
    const [lo, hi] = NEEDS.moodLight;
    this.light.intensity = 0.75 * (lo + (hi - lo) * this.mood) * (1 - 0.3 * this.weary);
    if (moving && time > this.nextSparkle) { this.nextSparkle = time + 160; this.scene.fx.sparks(this.x, this.y, this.trailColor, 1); }
    this.sync();
  }

  /** Its needs as its row has them (the game that runs it keeps them). */
  takeNeeds(t: ReplicantSave['traits']) {
    const n = t.needs as { company?: number; purpose?: number } | undefined;
    if (n) this.needs = { company: n.company ?? this.needs.company, purpose: n.purpose ?? this.needs.purpose };
    this.weary = t.weary ?? this.weary;
  }

  private think(time: number) {
    const base = this.scene.baseCenter;
    const home = this.home ?? { x: base.x, y: base.y + 20 };
    if (this.hold) { this.until = time + 1000; return; }
    // Thales keeps near his work (homeworld.json keepPx): a few slow steps, long looks
    if (this.data.traits.thales) {
      if (Math.random() < 0.55 && Math.hypot(this.x - home.x, this.y - home.y) < THALES_KEEP) { this.until = time + 2500 + Math.random() * 4000; return; }
      const a = Math.random() * Math.PI * 2, r = Math.random() * THALES_KEEP;
      this.target = { x: home.x + Math.cos(a) * r, y: home.y + Math.sin(a) * r * 0.5 };
      this.state = 'walk';
      return;
    }
    // the warren first: a room waiting to be dug, or bed when it is night and there is a bed
    const down = this.scene.warren.pickTask(this, this.scene.env.night);
    if (down?.task === 'entrance') { this.scene.warren.digEntrance(this); return; }
    if (down?.task === 'scavenge') { this.scene.warren.scavenge(this, down.oreIndex ?? 0); return; }
    if (down?.task === 'press') { this.scene.warren.press(this); return; }
    else if (down) {
      this.descent = { task: down.task, room: down.room };
      this.mineAt = null;
      const h = this.scene.warren.hatch;
      this.target = { x: h.x, y: h.y + 2 };
      this.state = 'walk';
      return;
    }
    // lonely: go and stand with someone for a while (solitary copies only when very lonely)
    const seekBelow = this.temper?.sociability === 'solitary' ? NEEDS.seek.below * 0.4 : this.temper?.sociability === 'clingy' ? NEEDS.seek.below * 1.4 : NEEDS.seek.below;
    if (this.needs.company < seekBelow && time > this.nextSeek && this.startSeek(time)) return;
    // a building the others are raising? builders join first; then village work; wanderers often skip both
    const work = this.temper?.work;
    if (time > this.nextBuild && !(work === 'wanderer' && Math.random() < 0.5)) {
      const site = this.scene.buildings.pickJob(this);
      if (site && this.scene.buildings.work(this, site)) { this.nextBuild = time + (work === 'builder' ? 2000 : 6000); return; }
      const job = this.scene.village.requestJob(this);
      if (job) {
        this.job = job;
        this.mineAt = null;
        this.target = { x: job.x + (this.x < job.x ? -13 : 13), y: job.y + 4 };
        this.state = 'walk';
        return;
      }
      this.nextBuild = time + (work === 'builder' ? 4000 : 9000) + Math.random() * 6000;
    }
    // time for a trip: go mine the nearest healthy crystal near home (bold copies range further)
    const risk = this.temper?.risk;
    const range = risk === 'bold' ? 330 : risk === 'careful' ? 150 : 220;
    if (time > this.nextTrip) {
      this.nextTrip = time + DRIFT.tripMs / stat(this.data, 'gather');
      // stand on the open side of it (crystals like to grow against rock); one walled in on both sides is skipped
      const standAt = (n: { x: number; y: number }) => {
        const sides = this.x < n.x ? [-12, 12] : [12, -12];
        const dx = sides.find((d) => this.scene.isWalkable(n.x + d, n.y + 4) && this.scene.surfaceAt(n.x + d, n.y + 4) !== 'void');
        return dx === undefined ? null : { x: n.x + dx, y: n.y + 4 };
      };
      const node = this.scene.nodes.filter((n) => n.alive && n.kind === 'ember' && Math.hypot(n.x - home.x, n.y - home.y) < range && standAt(n))
        .sort((a, b) => Math.hypot(a.x - this.x, a.y - this.y) - Math.hypot(b.x - this.x, b.y - this.y))[0];
      if (node) {
        this.mineAt = { x: node.x, y: node.y };
        this.target = standAt(node)!;
        this.state = 'walk';
        return;
      }
    }
    this.mineAt = null;
    const lot = this.scene.homeLot(this.data.id);
    if (lot && Math.random() < TOWN_TUNING.streetStroll * (work === 'wanderer' ? 1.8 : 1)) {
      // a stroll down its street toward the square
      const k = Math.random(), sq = this.scene.map.town.square;
      const to = { x: (sq.x + sq.w / 2) * 16, y: (sq.y + sq.h / 2) * 16 + 16 };
      this.target = { x: lot.front.x + (to.x - lot.front.x) * k + (Math.random() - 0.5) * 12, y: lot.front.y + (to.y - lot.front.y) * k + (Math.random() - 0.5) * 8 };
    } else {
      const [lo, hi] = TOWN_TUNING.homeWander;
      const a = Math.random() * Math.PI * 2, r = (lo + Math.random() * (hi - lo)) * (work === 'wanderer' ? 1.9 : 1);
      this.target = { x: home.x + Math.cos(a) * r, y: home.y + Math.sin(a) * r * 0.6 };
    }
    this.state = 'walk';
  }

  /**
   * Steps toward a point; true when arrived. When rock is in the way it finds a way round over open
   * ground once (src/world/town.ts surfaceRoute) and follows it; it gives up (clears target) only when there is none.
   */
  private walkTo(t: Pt, dt: number) {
    if (this.routeFor !== t) { this.route = null; this.routeFor = t; this.reroutes = 0; }
    const goal = this.route?.[0] ?? t;
    const dx = goal.x - this.x, dy = goal.y - this.y, d = Math.hypot(dx, dy);
    if (d < 3) {
      if (!this.route) return true;
      this.route.shift();
      if (!this.route.length) { this.route = null; return Math.hypot(t.x - this.x, t.y - this.y) < 3; }
      return false;
    }
    const speed = PLAYER.speed * 0.55 * stat(this.data, 'speed') * this.pace * (1 - 0.3 * this.weary);
    const step = Math.min(d, speed * dt / 1000);
    const nx = this.x + (dx / d) * step, ny = this.y + (dy / d) * step;
    // slide along what is in the way, unless the slide barely moves (a wall almost square across the way): then
    // find a way round, so nobody inches along rock for ever
    if (this.scene.isWalkable(nx, ny) && this.scene.surfaceAt(nx, ny) !== 'void') {
      this.x = nx; this.y = ny;
      if (Math.abs(dx) > 1) this.sprite.setFlipX(dx < 0);
    } else if (this.scene.isWalkable(nx, this.y) && Math.abs(nx - this.x) > step * 0.25) this.x = nx;
    else if (this.scene.isWalkable(this.x, ny) && Math.abs(ny - this.y) > step * 0.25) this.y = ny;
    else {
      const way = this.reroutes < 3 ? surfaceRoute(this.scene.map, this, t) : null;
      if (way) { this.route = way; this.reroutes++; return false; }
      this.route = null; this.target = null; this.mineAt = null;
    }
    return false;
  }

  private pickUp() {
    this.mineAt = null;
    this.carried = this.scene.add.image(this.x, this.y - 22, 'shard').setDepth(6090);
    const r = this.scene.replicatorSpot;
    this.target = { x: r.x + (Math.random() - 0.5) * 20, y: r.y + 14 };
    this.state = 'carry';
  }

  private deliver(time: number) {
    const r = this.scene.replicatorSpot;
    const c = this.carried;
    this.carried = undefined;
    if (c) {
      this.scene.tweens.add({
        targets: c, x: r.x, y: r.y - 12, duration: 300, ease: 'Quad.easeIn',
        onComplete: () => { c.destroy(); this.scene.npcDelivered(this, r.x, r.y - 10); },
      });
    }
    this.state = 'idle';
    this.until = time + 1200;
  }

  /** Who to go and be with: the Meeting Hall when there is one, else the nearest copy up here, else the original. */
  private startSeek(time: number) {
    this.nextSeek = time + NEEDS.seek.cooldownMs * (0.7 + Math.random() * 0.6);
    const hall = this.scene.buildings.gatheringSpot();
    const d = (p: Pt) => Math.hypot(p.x - this.x, p.y - this.y);
    const others = this.scene.npcs.filter((o) => o !== this && !o.below && d(o) < NEEDS.seek.reachPx && (o.state === 'idle' || o.state === 'walk' || o.state === 'greet' || o.state === 'visit'));
    const p = this.scene.others.nearest(this);
    let spot: Pt | null = null;
    if (hall) { spot = { x: hall.x + (Math.random() - 0.5) * 36, y: hall.y + 8 + Math.random() * 10 }; this.seek = {}; }
    else if (others.length) {
      const who = others.sort((a, b) => d(a) - d(b))[0];
      spot = { x: who.x + (this.x < who.x ? -14 : 14), y: who.y + 2 };
      this.seek = { who };
      // the one it goes to waits for it (homes stand a street apart)
      who.joinVisit(this, time + NEEDS.seek.waitMs);
    } else if (p?.alive && !this.scene.visit && d(p) < 300) { spot = { x: p.x + (this.x < p.x ? -16 : 16), y: p.y + 2 }; this.seek = { player: true }; }
    if (!spot || !this.scene.isWalkable(spot.x, spot.y)) { this.seek = null; return false; }
    this.mineAt = null;
    this.chore = null;
    this.target = spot;
    this.state = 'walk';
    return true;
  }

  /** Arrived beside someone: they stand together a while; the other turns to meet it if it is free. */
  private arriveVisit(time: number) {
    const s = this.seek!;
    const [lo, hi] = NEEDS.seek.visitMs;
    this.state = 'visit';
    this.until = time + lo + Math.random() * (hi - lo);
    const who = s.who && this.scene.npcs.includes(s.who) ? s.who : undefined;
    if (who) { this.sprite.setFlipX(who.x < this.x); who.joinVisit(this, this.until); }
    else if (s.player) this.sprite.setFlipX(this.scene.others.nearest(this).x < this.x);
    else {
      // at the hall: turn toward whoever else is there
      const mate = this.scene.npcs.find((o) => o !== this && o.state === 'visit' && Math.hypot(o.x - this.x, o.y - this.y) < 60);
      if (mate) this.sprite.setFlipX(mate.x < this.x);
    }
    this.visitWith = who;
    this.hop();
    this.scene.fx.sparks(this.x, this.y - 16, this.trailColor, 4);
    if (Math.random() < NEEDS.seek.humChance) {
      const hums = MIND.hums;
      this.scene.time.delayedCall(1200 + Math.random() * 2500, () => { if (this.state === 'visit') this.sing(hums[Math.floor(Math.random() * hums.length)], { harmony: true }); });
    }
    this.scene.mindLog.push({ t: this.scene.mindClock, text: `${this.data.name} felt lonely and went to ${who ? `be with ${who.data.name}` : s.player ? `stand by ${session.replicant?.name ?? 'the original'}` : 'the Meeting Hall'}` });
    this.seek = null;
  }

  /** Someone lonely came over: stop and stand with it (only when not busy). */
  joinVisit(other: Npc, until: number) {
    // already waiting for this one: it has arrived, stay as long as it does
    if (this.state === 'visit' && this.visitWith === other) { this.until = until; return; }
    if (this.state !== 'idle' && this.state !== 'walk' && this.state !== 'greet') return;
    this.target = null; this.mineAt = null;
    if (this.job) { this.scene.village.release(this.job); this.job = null; }
    this.state = 'visit';
    this.until = until;
    this.visitWith = other;
    this.sprite.setFlipX(other.x < this.x);
    this.scene.time.delayedCall(300, () => { if (this.state === 'visit') this.hop(); });
  }

  private updateVisit(time: number) {
    const w = this.visitWith;
    if (w && (!this.scene.npcs.includes(w) || w.below)) this.visitWith = undefined;
    if (time > this.until) { this.endVisit(); this.state = 'idle'; this.until = time + 600; return; }
    // a small sway and the odd glint while they stand together
    if (Math.random() < 0.004) { this.hop(); this.scene.fx.sparks(this.x, this.y - 18, this.trailColor, 2); }
  }

  private endVisit() { this.visitWith = undefined; }

  /** Drops what it was doing and walks to `to`, to stand there a while and look at `face`: someone wakes. */
  come(to: Pt, face: Pt, ms: number) {
    if (this.puppet) { this.scene.others.ask('come', this.data.id, { to: { x: to.x, y: to.y }, face: { x: face.x, y: face.y }, ms }); return; }
    if (this.state === 'born' || this.state === 'below' || this.blank || this.held || this.state === 'talk') return;
    this.drop();
    this.called = { face, ms };
    this.target = to;
    this.state = 'walk';
  }

  /** Go and do something by hand (cut a tree, take a build down). Drops whatever it was doing. */
  startChore(c: Chore) {
    if (this.puppet || this.state === 'born' || this.state === 'below' || this.blank || this.state === 'talk') return false;
    if (this.job) { this.scene.village.release(this.job); this.job = null; }
    if (this.carried) { this.carried.destroy(); this.carried = undefined; }
    this.mineAt = null;
    this.seek = null;
    this.endVisit();
    this.chore = c;
    this.target = { x: c.x + (this.x < c.x ? -12 : 12), y: c.y + 3 };
    this.state = 'walk';
    return true;
  }

  /**
   * Awakened by a Spark: it rises in a column of white light and is gone from the planet as a copy (it plays as
   * itself now, from the home screen). Everything of it here is cleaned up.
   */
  ascend(done?: () => void) {
    const sc = this.scene, s = this.sprite;
    if (this.job) { sc.village.release(this.job); this.job = null; }
    this.carried?.destroy(); this.carried = undefined;
    this.bubble?.destroy(); this.bubble = undefined;
    this.talkHint?.destroy(); this.talkHint = undefined;
    this.state = 'born';
    const beam = sc.add.rectangle(this.x, this.y + 2, 10, 260, 0xffffff, 0).setOrigin(0.5, 1).setBlendMode(Phaser.BlendModes.ADD).setDepth(6150);
    sc.tweens.add({ targets: beam, fillAlpha: 0.55, duration: 500, yoyo: true, hold: 900, onComplete: () => beam.destroy() });
    s.setTintFill(0xffffff);
    sc.fx.sparks(this.x, this.y - 10, 0xffffff, 18);
    sc.tweens.add({
      targets: [s, this.gear.image], y: '-=40', alpha: 0, delay: 600, duration: 1100, ease: 'Quad.easeIn',
      onComplete: () => {
        s.destroy(); this.shadow.destroy(); this.gear.destroy();
        sc.lighting.remove(this.light);
        done?.();
      },
    });
    sc.tweens.add({ targets: this.shadow, alpha: 0, duration: 900, delay: 600 });
  }

  /** Drops into the hatch: everything on the surface goes until it comes back up. */
  hideBelow() {
    if (this.job) { this.scene.village.release(this.job); this.job = null; }
    if (this.carried) { this.carried.destroy(); this.carried = undefined; }
    this.chore = null; this.mineAt = null; this.target = null; this.descent = null; this.seek = null;
    this.endVisit();
    this.bubble?.destroy(); this.bubble = undefined;
    this.sprite.setVisible(false); this.shadow.setVisible(false); this.gear.image.setVisible(false);
    this.light.active = false;
    this.state = 'below';
  }

  /** Climbs out of the hatch. */
  surface(x: number, y: number) {
    this.x = x; this.y = y;
    this.sprite.setVisible(true); this.shadow.setVisible(true); this.gear.image.setVisible(true);
    this.light.active = true;
    this.state = 'idle';
    this.until = this.scene.time.now + 1200;
    this.nextBuild = this.scene.time.now + 3000;
    this.sync();
    this.hop();
  }

  // --- talking with the original ---

  /** what it was doing when the original stopped to talk, and how long that had left */
  private talkResume: { state: State; left: number } | null = null;
  private talkHint?: Phaser.GameObjects.Image;
  private hintShown = 0;

  /** The original stops to talk: it leaves what it was doing as it is, turns to face them, hops and chirps. */
  startTalk(who: Pt = this.scene.player) {
    if (this.state === 'born' || this.state === 'below' || this.blank || this.state === 'talk') return false;
    const now = this.scene.time.now;
    this.talkResume = { state: this.state, left: Math.max(0, this.until - now) };
    this.state = 'talk';
    // what it was saying out loud gives way to the talk box (the same voice twice, one over the other)
    this.bubbleUntil = 0;
    this.sprite.setFlipX(who.x < this.x);
    this.sprite.play(anim(this.key, 'idle'), true);
    if (this.puppet) { this.glide = null; this.scene.others.ask('talk', this.data.id); }
    this.hop();
    sound.pet();
    return true;
  }

  /** The talk is over: back to exactly what it was doing (no greeting straight away). */
  endTalk() {
    const r = this.talkResume;
    this.talkResume = null;
    if (this.state !== 'talk') return;
    if (this.puppet) this.scene.others.ask('untalk', this.data.id);
    const now = this.scene.time.now;
    this.state = r?.state ?? 'idle';
    this.until = now + (r?.left ?? 800);
    this.nextGreet = Math.max(this.nextGreet, now + 20_000);
  }

  /** The little speech bubble over the head of the copy you can talk to, in its visor color. */
  setTalkHint(on: boolean) {
    if (on && !this.talkHint) {
      this.talkHint = this.scene.add.image(0, 0, 'talkhint').setOrigin(0.5, 1).setDepth(6210).setAlpha(0);
    }
    if (!this.talkHint) return;
    this.hintShown = on ? 1 : 0;
    this.talkHint.setTint(this.data.traits.blank ? PALETTE[21] : PALETTE[this.data.traits.feature ?? 10]);
    this.scene.tweens.killTweensOf(this.talkHint);
    this.scene.tweens.add({ targets: this.talkHint, alpha: this.hintShown, duration: on ? 160 : 120 });
  }

  // --- the copy's voice ---

  private bubble?: Phaser.GameObjects.Container;
  private bubbleUntil = 0;

  /** Every copy sounds like itself: a seed from its id. */
  get voiceSeed() {
    let h = 2166136261;
    for (const c of this.data.id) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
    return h;
  }

  /**
   * Say something out loud: the song plays and a bubble with the words floats over the head. `silent` shows the
   * bubble without the song (the chorus plays its own sound).
   */
  sing(text: string, opts: { silent?: boolean; harmony?: boolean; notes?: string } = {}) {
    this.scene.others.sang(this, text, opts);
    if (this.state === 'below') { this.scene.warren.view?.sing(this, text, opts); return; } // sung down in the warren
    // its own talk box is open: the box has its voice (a wake that lands mid-talk would sing and float its words over it)
    // ... or a new player is waking, or its name stands over the world
    if (this.state === 'talk' || this.scene.awakening.hush) return;
    const sc = this.scene;
    const p = sc.player;
    const dp = Math.hypot(p.x - this.x, p.y - this.y);
    const v = this.data.traits.voice;
    const len = opts.silent ? 2 : (dp < 260 ? sound.sing(this.voiceSeed, text, {
      harmony: opts.harmony, pan: Math.max(-0.7, Math.min(0.7, (this.x - p.x) / 200)), notes: opts.notes,
      instrument: v?.instrument as Instrument | undefined, mood: v?.mood as Mood | undefined, tempo: v?.tempo as Tempo | undefined,
    }) : 0);
    if (this.state === 'idle' || this.state === 'walk' || this.state === 'greet') {
      this.state = 'greet';
      this.until = sc.time.now + Math.max(900, len * 1000);
      this.sprite.setFlipX(p.x < this.x);
      this.hop();
    }
    this.bubble?.destroy();
    this.bubble = makeBubble(sc, text, this.trailColor);
    this.bubbleUntil = sc.time.now + MIND.bubbleMs * (0.8 + text.length / 90);
    this.sync();
  }

  /** A letter reached this copy: a small glint over its head. */
  receiveLetter() {
    const p = this.scene.player;
    if (Math.hypot(p.x - this.x, p.y - this.y) < 260) sound.letter();
    this.scene.fx.sparks(this.x, this.y - 18, this.trailColor, 6);
  }

  private updateBubble(time: number) {
    if (!this.bubble) return;
    if (time > this.bubbleUntil) {
      const b = this.bubble;
      this.bubble = undefined;
      this.scene.tweens.add({ targets: b, alpha: 0, y: b.y - 4, duration: 400, onComplete: () => b.destroy() });
    }
  }

  setPosition(x: number, y: number) {
    this.x = x; this.y = y;
    this.target = null;
    this.sync();
  }

  sync() {
    const x = Math.round(this.x), y = Math.round(this.y);
    this.sprite.setPosition(x, y + 3 - Math.round(this.z));
    this.sprite.setDepth(100 + y);
    this.shadow.setPosition(x, y + 2);
    this.carried?.setPosition(x, y - 22 + Math.sin(this.scene.time.now / 200));
    this.light.x = x; this.light.y = y - 9;
    this.gear.sync();
    this.bubble?.setPosition(x, y - 24 - Math.round(this.z));
    this.updateBubble(this.scene.time.now);
    if (this.talkHint) {
      // above the head (or above its song bubble), bobbing a pixel
      const top = this.bubble ? this.bubble.y - (this.bubble.getBounds().height || 12) - 2 : y - 23 - Math.round(this.z);
      this.talkHint.setPosition(x + 1, top + Math.round(Math.sin(this.scene.time.now / 320)));
      this.talkHint.setVisible(this.sprite.visible);
    }
  }
}

/** A song bubble: the words in the pixel font, in a box edged in the singer's color. */
export function makeBubble(sc: Phaser.Scene, text: string, color: number) {
  // bubbleScale shrinks the box (padding, width) rather than the font: the 5x7 font drops rows when scaled
  const k = MIND.bubbleScale;
  const t = sc.add.bitmapText(0, -3 + Math.round((1 - k) * 4), 'pixel', text.toUpperCase()).setMaxWidth(Math.round(118 * k)).setTint(PALETTE[20]).setOrigin(0.5, 1).setCenterAlign();
  const w = t.width + Math.round(8 * k), h = t.height + Math.round(6 * k);
  const box = sc.add.rectangle(0, 0, w, h, PALETTE[25], 0.88).setOrigin(0.5, 1).setStrokeStyle(1, color, 0.9);
  const tail = sc.add.rectangle(0, 1, 2, 2, color, 0.9).setOrigin(0.5, 0);
  const bubble = sc.add.container(0, 0, [box, tail, t]).setDepth(6200).setAlpha(0);
  sc.tweens.add({ targets: bubble, alpha: 1, duration: 200 });
  return bubble;
}
