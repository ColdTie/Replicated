import Phaser from 'phaser';
import { sound } from '../../audio/Sound';
import { MIND, PALETTE } from '../../core/data';
import { inManny, mannyWorlds, shipFlying, worldKey } from '../../core/mannies';
import { session } from '../../core/session';
import { POWER, TRAVEL, cellsNow, distanceLy, travelMs, tripCharge } from '../../world/galaxy';
import { chart, isCharted, loadRoutes } from '../../core/routes';
import type { StarMapData } from '../StarMapScene';
import type { PlanetScene } from '../PlanetScene';
import { DEPTH } from '../PlanetScene';

/**
 * Leaving: the board ring, the star map, the hop in, lift-off, and the way back to a ship in flight.
 * Part of PlanetScene (src/scenes/PlanetScene.ts); `s` is the scene.
 */
export class Departure {
  constructor(readonly s: PlanetScene) {}

  playerOnBoardSpot() {
    const p = this.s.player;
    return Math.abs(p.x - this.s.boardSpot.x) < 13 && Math.abs(p.y - this.s.boardSpot.y) < 9;
  }

  /** Someone has to stay behind: you can launch once this planet has a copy (travel.json needCopy), from the vessel
   * (not from its empty berth while you drive a manny and it waits elsewhere). */
  canLaunch() {
    // (the beginning's trips need nobody left behind: Tutorial.free)
    return !this.s.visit && !this.s.vesselAway && (!TRAVEL.needCopy || this.s.npcs.length > 0 || this.s.tutorial.active);
  }

  /** Mannies on other worlds you could link into from here. */
  private linkable() {
    const s = this.s;
    return mannyWorlds(session.replicant).filter((w) => w.star !== s.planet.star || w.planet !== s.planet.planetIndex);
  }

  /** The board ring glows: something to do there (launch, link, go back to the vessel or the ship). */
  boardReady() {
    return this.canLaunch() || !!this.s.visit || this.s.vesselAway || (!this.s.shot && this.linkable().length > 0);
  }

  /** The ship's cells now (travel.json power). */
  charge() { return cellsNow(session.replicant?.traits.cells); }

  /** A fusion still standing here (designs.json fusion) tops the cells up from the store's hydrogen, keeping a little
   * for the husks. Returns how much hydrogen it burned. */
  fuse() {
    const r = session.replicant;
    const still = this.s.buildings.designsBuilt().get('fusion');
    if (!r || !still) return 0;
    const have = this.charge(), room = POWER.cells - have;
    const spare = Math.floor((this.s.supplies.hydrogen ?? 0) - POWER.keepHydrogen);
    const burn = Math.min(spare, Math.ceil(room / POWER.hydrogenCharge));
    if (room < 1 || burn <= 0) return 0;
    this.s.supplies.hydrogen -= burn;
    this.s.markSupplies();
    r.traits.cells = { charge: Math.min(POWER.cells, have + burn * POWER.hydrogenCharge), at: Date.now(), star: this.s.planet.star };
    void session.store?.patchTraits(r.id, { cells: r.traits.cells }).catch((e) => console.warn('cells', e));
    return burn;
  }

  /** Ember Gold's Lightkeep standing here (designs.json lightkeep): a ship short of full spends kept light, each block
   * mind.json lightkeep.cells cells, before the Fusion Still burns hydrogen. Returns how many blocks it spent. */
  keptLight() {
    const r = session.replicant;
    if (!r || !this.s.buildings.designsBuilt().get('lightkeep')) return 0;
    const have = this.charge(), room = POWER.cells - have, per = MIND.lightkeep.cells;
    const spend = Math.min(Math.floor(this.s.supplies.lightlignin ?? 0), Math.floor(room / per + 0.5));
    if (room < 1 || spend <= 0) return 0;
    this.s.supplies.lightlignin -= spend;
    this.s.markSupplies();
    r.traits.cells = { charge: Math.min(POWER.cells, have + spend * per), at: Date.now(), star: this.s.planet.star };
    void session.store?.patchTraits(r.id, { cells: r.traits.cells }).catch((e) => console.warn('cells', e));
    return spend;
  }

  /** A Tether Beacon standing here (Tamsin's wish, designs.json tether) fills a landed ship's cells. Returns whether it did. */
  tether() {
    const r = session.replicant;
    if (!r || !this.s.buildings.designsBuilt().get('tether')) return false;
    if (this.charge() >= POWER.cells - 0.5) return false;
    r.traits.cells = { charge: POWER.cells, at: Date.now(), star: this.s.planet.star };
    void session.store?.patchTraits(r.id, { cells: r.traits.cells }).catch((e) => console.warn('cells', e));
    return true;
  }

  /** What the trip to that star takes from the cells: charted, tethered (a Tether Beacon at either end) and restless
   * (the Flare Almanac knows the star flares) as galaxy.ts tripCharge says. */
  costTo(to: string) {
    const from = this.s.planet.star, tethers = this.s.tethers();
    return tripCharge(distanceLy(from, to), isCharted(from, to), tethers.includes(from) || tethers.includes(to), this.s.almanac()[to]?.temper === 'restless');
  }

  tryBoard(): boolean {
    if (this.s.visit) {
      // hologram visit: the vessel takes you back to your ship in flight
      void this.returnToShip();
      return true;
    }
    if (!this.canLaunch() && !this.s.vesselAway && !this.linkable().length) {
      sound.denied();
      this.s.tweens.add({ targets: this.s.vessel, x: this.s.vessel.x + 1, duration: 40, yoyo: true, repeat: 3 });
      // hint without words: a ghost of a copy blinks by the Replicator (or the build pad)
      const ghost = this.s.add.image(this.s.base.x + 24, this.s.base.y + 10, this.s.player.sprite.texture.key, 0).setOrigin(0.5, 1)
        .setTintFill(PALETTE[18]).setAlpha(0).setDepth(6110).setBlendMode(Phaser.BlendModes.ADD);
      this.s.tweens.add({ targets: ghost, alpha: 0.6, duration: 300, yoyo: true, repeat: 3, onComplete: () => ghost.destroy() });
      return true;
    }
    this.s.player.locked = true;
    this.s.player.body.setVelocity(0, 0);
    sound.coreHum();
    if (!this.s.vesselAway && (this.tether() || this.keptLight() + this.fuse() > 0)) sound.collect();
    void loadRoutes();
    const r = session.replicant;
    const data: StarMapData = {
      mode: this.s.vesselAway ? 'link' : 'launch',
      from: this.s.planet.star,
      fromPlanet: this.s.planet.planetIndex,
      charge: this.charge(),
      lit: this.s.litBeacons,
      tethers: this.s.tethers(),
      almanac: Object.fromEntries(Object.entries(this.s.almanac()).map(([k, v]) => [k, v.temper])),
      blocked: !this.canLaunch(),
      ...(this.s.tutorial.active ? {
        only: this.s.tutorial.allowedKeys(), free: true, gateWhy: this.s.tutorial.gateWhy, guide: this.s.tutorial.guide,
      } : this.s.vesselAway ? {} : { guide: this.s.goals.guide, guideWord: 'GOAL' }),
      mannies: mannyWorlds(r).map((w) => w.key),
      inManny: inManny(r),
      vessel: this.s.vesselAway ? r?.traits.ship ?? null : null,
      journey: this.s.vesselAway && shipFlying(r?.traits.ship) ? r!.traits.ship!.journey : undefined,
      onLaunch: (to, planet) => this.launch(to, planet),
      onLink: (to, planet) => this.s.linker.linkTo(to, planet),
      onVessel: () => this.s.linker.toVessel(),
      onClose: () => { this.s.player.locked = false; this.s.scene.resume(); },
    };
    this.s.scene.pause();
    this.s.scene.launch('starmap', data);
    return true;
  }

  async returnToShip() {
    const r = session.replicant, st = session.store;
    const j = r && st ? await st.activeJourney(r).catch(() => null) : null;
    this.s.cameras.main.fadeOut(400, 24, 20, 37);
    this.s.cameras.main.once(Phaser.Cameras.Scene2D.Events.FADE_OUT_COMPLETE, () => {
      if (j) this.s.scene.start('travel', { journey: j });
      else this.s.scene.start('planet', {});
    });
  }

  /** The cells paid (a charted route costs less), the replicant hops in, the vessel lifts off, then the flight begins. */
  launch(to: string, toPlanet: number) {
    this.s.scene.resume();
    // a word still open in the talk box (Thales' at the beginning) does not fly along
    if (this.s.talker.talk) this.s.talker.closeTalk();
    const ly = distanceLy(this.s.planet.star, to);
    const from = this.s.planet.star, charted = isCharted(from, to);
    const cost = this.s.tutorial.free(to, toPlanet) ? 0 : this.costTo(to);
    this.s.launching = true;
    // driving this world's manny: it steps back into its dock and you board in your own body
    const r = session.replicant;
    if (r && inManny(r)) {
      const key = worldKey(this.s.planet.star, this.s.planet.planetIndex);
      if (r.traits.mannies?.[key]) r.traits.mannies = { ...r.traits.mannies, [key]: { at: r.traits.mannies[key].at } };
      r.traits.ship = null;
    }
    this.s.hands.stow();
    this.s.trade.loadHold();
    this.s.trade.loadCulture();
    this.s.trade.loadGoods(to, toPlanet);
    this.s.homecoming.remember();
    // the cells pay; they charge again under the new star from the landing on, and the route is charted
    if (r) {
      r.traits.cells = { charge: Math.max(0, this.charge() - cost), at: Date.now() + travelMs(ly, charted), star: to };
      void session.store?.patchTraits(r.id, { cells: r.traits.cells }).catch((e) => console.warn('cells', e));
      if (!this.s.shot) chart(from, to, r.id);
    }
    void this.s.saver.flushPlanet();
    const pl = this.s.player, v = this.s.vessel;
    pl.locked = true;
    // hop into the vessel
    const hop = { t: 0 };
    const sx = pl.x, sy = pl.y, ex = v.x, ey = v.y - 8;
    this.s.tweens.add({
      targets: hop, t: 1, duration: 360,
      onUpdate: () => { pl.setPosition(sx + (ex - sx) * hop.t, sy + (ey - sy) * hop.t); pl.sprite.y -= Math.sin(hop.t * Math.PI) * 12; },
      onComplete: () => { pl.hide(); this.liftOff(to, toPlanet, ly, charted); },
    });
  }

  liftOff(to: string, toPlanet: number, ly: number, charted = false) {
    const v = this.s.vessel;
    const thrust = this.s.add.particles(0, 0, 'px', {
      lifespan: { min: 200, max: 500 }, speedY: { min: 60, max: 140 }, speedX: { min: -20, max: 20 },
      scale: { start: 1.6, end: 0 }, tint: [PALETTE[10], PALETTE[9], PALETTE[11]], blendMode: Phaser.BlendModes.ADD, frequency: 8,
    }).setDepth(DEPTH.fx);
    const light = this.s.lighting.add({ x: v.x, y: v.y, radius: 70, color: PALETTE[9], intensity: 1 });
    sound.launch();
    this.s.shake(900, 0.004);
    for (let i = 0; i < 8; i++) this.s.fx.dust(v.x - 20 + i * 6, v.y, 5);
    this.s.cameras.main.stopFollow();
    this.s.tweens.add({
      targets: v, y: v.y - 320, duration: 2600, ease: 'Quad.easeIn', delay: 500,
      onUpdate: () => { thrust.setPosition(v.x, v.y - 4); light.x = v.x; light.y = v.y; this.s.cameras.main.centerOn(v.x, Math.max(v.y + 40, this.s.boardSpot.y - 200)); },
    });
    this.s.time.delayedCall(2400, () => this.s.cameras.main.fadeOut(700, 24, 20, 37));
    const arrivesAt = new Date(Date.now() + travelMs(ly, charted));
    const r = session.replicant, st = session.store;
    const journeyP = r && st && !this.s.shot
      ? st.startJourney(r, to, toPlanet, arrivesAt)
      : Promise.resolve({
        id: 'local', replicant_id: r?.id ?? '', from_star: this.s.planet.star, to_star: to, from_planet: this.s.planet.planetIndex, to_planet: toPlanet,
        departs_at: new Date().toISOString(), arrives_at: arrivesAt.toISOString(),
      });
    this.s.time.delayedCall(3200, () => {
      journeyP.then((journey) => this.s.scene.start('travel', { journey, depart: true }))
        .catch((e) => {
          console.warn('launch failed', e);
          this.s.scene.start('planet', {}); // back on the ground; nothing was saved
        });
    });
  }

  // --- replication ---
}
