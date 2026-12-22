import Phaser from 'phaser';
import { sound } from '../audio/Sound';
import { MAX_W } from '../core/viewport';
import { PALETTE, threatOf, THREATS } from '../core/data';
import { Trade } from '../scenes/planet/Trade';
import type { PlanetScene } from '../scenes/PlanetScene';

const T = THREATS.storm;
const between = (r: number[]) => r[0] + Math.random() * (r[1] - r[0]);

/**
 * A storm that crosses some worlds' wilds (src/data/threats.json): the wind rises and says so, then blows; in the open
 * it pushes you and hurts, beside a rock, a tree, a wall or in the town it does not. Out in it to the end, you find
 * what it uncovered: the world's own material, lying around you.
 */
export class Storm {
  state: 'calm' | 'warn' | 'blow' = 'calm';
  private until = 0;
  private started = false;
  private hurtAt = 0;
  private outMs = 0;
  private nextLee = 0;
  /** beside something that breaks the wind */
  lee = false;
  private streaks: Phaser.GameObjects.Particles.ParticleEmitter;
  private veil: Phaser.GameObjects.Rectangle;
  private gustAt = 0;

  constructor(private s: PlanetScene, readonly name: string, color: number) {
    const col = PALETTE[color];
    this.streaks = s.add.particles(0, 0, 'px', {
      emitZone: { type: 'random', source: new Phaser.Geom.Rectangle(0, -20, MAX_W + 160, 310), quantity: 1 } as Phaser.Types.GameObjects.Particles.EmitZoneData,
      lifespan: { min: 500, max: 900 }, speedX: { min: -420, max: -260 }, speedY: { min: 20, max: 60 },
      scaleX: { min: 3, max: 9 }, scaleY: { min: 0.5, max: 1 }, alpha: { start: 0.75, end: 0 }, tint: [col, PALETTE[19], col],
      frequency: 60, quantity: 1, emitting: false,
    }).setDepth(6135);
    this.veil = s.add.rectangle(0, 0, MAX_W, 280, col).setOrigin(0).setScrollFactor(0).setDepth(6128).setAlpha(0);
  }

  /** The wind lies down for as long as you stay (Glasswind's arch). */
  still() { this.started = true; this.state = 'calm'; this.until = Infinity; this.lee = false; this.streaks.stop(); }

  /** Brings the next one now (playtests, screenshots). */
  now() { this.started = true; this.state = 'calm'; this.until = 0; }

  private get sheltered() { return this.s.playerSafe || this.lee; }

  private findLee() {
    const p = this.s.player;
    for (const r of [T.lee * 0.6, T.lee]) for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      if (this.s.blockedAt(p.x + Math.cos(a) * r, p.y + Math.sin(a) * r)) return true;
    }
    return false;
  }

  update(time: number, dt: number) {
    const s = this.s, p = s.player;
    if (!this.started) { this.started = true; this.until = time + between(T.firstMs); }
    const cam = s.cameras.main;
    this.streaks.setPosition(cam.scrollX, cam.scrollY);
    const want = this.state === 'blow' ? 0.24 : this.state === 'warn' ? 0.06 : 0;
    this.veil.setAlpha(this.veil.alpha + (want - this.veil.alpha) * Math.min(1, dt / 700));
    if (this.state !== 'calm' && time > this.gustAt) { this.gustAt = time + 900; sound.gust(this.state === 'blow' ? 1 : 0.45); }
    if (time > this.until) this.next(time);
    if (this.state !== 'blow') return;
    if (time > this.nextLee) { this.nextLee = time + 200; this.lee = this.findLee(); }
    if (!s.playerSafe) this.outMs += dt;
    if (this.sheltered || !p.alive || p.locked) { this.hurtAt = Math.max(this.hurtAt, time + T.graceMs); return; }
    p.body.velocity.x -= T.push;
    if (time > this.hurtAt) { this.hurtAt = time + T.hurtMs; p.hurt(p.x + 20, p.y - 4, 1); }
  }

  private next(time: number) {
    const s = this.s;
    if (this.state === 'calm') {
      this.state = 'warn'; this.until = time + T.warnMs;
      this.streaks.setFrequency(60).start();
      s.game.events.emit('notice', `${this.name} COMING: GET BESIDE A ROCK`);
    } else if (this.state === 'warn') {
      this.state = 'blow'; this.until = time + T.blowMs; this.hurtAt = time + T.graceMs; this.outMs = 0;
      this.streaks.setFrequency(5);
    } else {
      this.state = 'calm'; this.until = time + between(T.everyMs); this.lee = false;
      this.streaks.stop();
      if (this.outMs > T.blowMs * 0.6 && s.player.alive) this.uncover();
    }
  }

  /** What the storm laid bare around you. */
  private uncover() {
    const s = this.s, p = s.player;
    let n = 0;
    for (let k = 0; k < 60 && n < T.loot; k++) {
      const a = Math.random() * Math.PI * 2, r = between(T.lootPx), x = p.x + Math.cos(a) * r, y = p.y + Math.sin(a) * r;
      if (s.blockedAt(x, y)) continue;
      s.spawnShard(x, y, undefined, 'own'); n++;
    }
    if (n) s.game.events.emit('notice', `THE STORM UNCOVERED ${Trade.nameOf(s.trade.own).toUpperCase()}`);
  }

  static for(s: PlanetScene) {
    const t = threatOf(s.planet.id);
    return t?.kind === 'storm' ? new Storm(s, t.name!, t.color!) : undefined;
  }
}
