// The title and the way in: a card for every player and for every Vessel held asleep; anyone here can pick any of them.
// A device gets in once by the family link (?family=<code>, migration 0021) or by Steve's email and password.
// ?local plays from this device's storage without signing in.
import Phaser from 'phaser';
import { anim } from '../core/assets';
import { PALETTE, PLAYER } from '../core/data';
import { session } from '../core/session';
import { remember } from '../core/memory';
import { WAKING_GOLD } from './planet/Awakening';
import { copyName } from '../core/drift';
import HOMEWORLD from '../data/homeworld.json';
import { makeSky, makeStars } from '../fx/textures';
import { bodyFor } from '../core/body';
import { CloudStore, LocalStore, currentSession, joinFamily, signIn, signOut, type GameStore, type Profile, type ReplicantSave, type ReplicantSummary } from '../net/store';
import { el, openOverlay, overlayBusy } from '../ui/overlay';

const CARD_W = 76, CARD_H = 100;
/** the first player's name until it names itself at its first wake: the tenth Vessel, made by Thales himself */
const FIRST_COPY = copyName(HOMEWORLD.thales.name, HOMEWORLD.playerNumber - 1).toUpperCase();

export class HomeScene extends Phaser.Scene {
  private cards: Phaser.GameObjects.Container[] = [];
  private status!: Phaser.GameObjects.BitmapText;
  private picking = false;

  constructor() { super('home'); }

  create() {
    // the memory ended (src/scenes/planet/Awakening.ts endMemory): straight on to the real waking, out of its gold
    const m = session.memory;
    if (m?.done) {
      this.cameras.main.setBackgroundColor(WAKING_GOLD);
      this.status = this.add.bitmapText(this.scale.width / 2, this.scale.height - 18, 'pixel', '').setOrigin(0.5).setTint(PALETTE[24]);
      void this.play(m.store, m.profile, true);
      return;
    }
    const { width: w, height: h } = this.scale;
    makeSky(this, 'sky.home', [0x181425, 0x262b44, 0x124e89], w, h);
    makeStars(this, 'stars.home', 160, 40, 42, PALETTE[18]);
    this.add.image(0, 0, 'sky.home').setOrigin(0);
    const stars = this.add.tileSprite(0, 0, w, h, 'stars.home').setOrigin(0);
    this.events.on('update', (_t: number, dt: number) => { stars.tilePositionX += dt * 0.004; });

    this.add.bitmapText(w / 2, 28, 'pixel', 'V E S S E L   M E T A N O I A').setOrigin(0.5).setTint(PALETTE[2]);
    this.add.bitmapText(w / 2, 42, 'pixel', 'REPLICANTS').setOrigin(0.5).setTint(PALETTE[9]);
    this.status = this.add.bitmapText(w / 2, h - 18, 'pixel', '').setOrigin(0.5).setTint(PALETTE[21]);

    void this.start();
  }

  private async start() {
    const params = new URLSearchParams(location.search);
    if (params.has('shot') || params.has('local') || params.has('sim')) {
      // Screenshots and offline play: device storage, auto-create a profile if needed
      const store = new LocalStore(!params.has('shot'));
      // ?sim (tools/sim-live.mjs): play straight in from storage the script seeded; the copies act on their own
      // plans with their minds asleep (no canned decisions put words in their mouths)
      if (params.has('sim')) {
        store.mindTick = async () => null;
        const p = (await store.listProfiles())[0];
        if (p) return this.play(store, p);
      }
      if (params.has('shot')) {
        const p = (await store.listProfiles())[0] ?? await store.createProfile({ name: 'STEVE', kid_mode: false, feature_color: 10, sort: 0 });
        return this.play(store, p);
      }
      return this.showProfiles(store);
    }
    this.status.setText('CONNECTING...');
    const code = params.get('family');
    try {
      if (code) {
        const ok = await joinFamily(code);
        // the address no longer carries the secret: this device remembers it
        history.replaceState(null, '', location.pathname);
        if (!ok) return this.say('THIS LINK IS OLD', 'Ask your family for the new one.', 'CONTINUE', () => location.reload());
      } else if (!(await currentSession())) return this.showSignIn();
      await this.openCloud();
    } catch (e) {
      console.warn(e);
      this.status.setText('OFFLINE - TAP TO PLAY ON THIS DEVICE');
      this.input.once('pointerdown', () => this.showProfiles(new LocalStore()));
    }
  }

  private async openCloud() {
    this.status.setText('CONNECTING...');
    const store = await CloudStore.open();
    if (store) return this.showProfiles(store);
    this.status.setText('');
    this.say('OPEN THE FAMILY LINK', 'This device is not in the family yet. Ask for the link and open it here.', 'SIGN OUT', async () => { await signOut(); location.reload(); });
  }

  private say(title: string, text: string, button: string, then: () => void) {
    openOverlay((form, close) => {
      const ok = el('button', { type: 'submit' }, button) as HTMLButtonElement;
      form.append(el('h2', {}, title), el('p', {}, text), ok);
      ok.onclick = () => { close(); then(); };
    });
  }

  private showSignIn() {
    this.status.setText('');
    openOverlay((form, close) => {
      const email = el('input', { type: 'email', placeholder: 'email', autocomplete: 'email', required: true }) as HTMLInputElement;
      const pass = el('input', { type: 'password', placeholder: 'password', autocomplete: 'current-password', required: true }) as HTMLInputElement;
      const msg = el('div', { className: 'msg' });
      const go = el('button', { type: 'submit' }, 'SIGN IN') as HTMLButtonElement;
      const offline = el('button', { type: 'button', className: 'link' }, 'play on this device without signing in');
      form.append(el('h2', {}, 'OPEN THE FAMILY LINK'), el('p', {}, 'Open the link your family sent you on this device: no password needed. Or sign in here.'), email, pass, msg, go, offline);
      go.onclick = async () => {
        if (!form.reportValidity()) return;
        go.disabled = true; msg.textContent = '';
        try { await signIn(email.value.trim(), pass.value); close(); } catch (e) { go.disabled = false; msg.textContent = (e as Error).message ?? String(e); return; }
        await this.openCloud().catch((e) => { console.warn(e); this.status.setText('COULD NOT LOAD - CHECK CONNECTION'); });
      };
      offline.onclick = () => { close(); void this.showProfiles(new LocalStore()); };
    });
  }

  /** A card for every player, then one for every Vessel held asleep (picked: it wakes and names itself). */
  private async showProfiles(store: LocalStore | CloudStore) {
    this.status.setText('');
    this.cards.forEach((c) => c.destroy());
    this.cards = [];
    this.picking = false;
    let profiles: Profile[], all: ReplicantSummary[];
    try { [profiles, all] = await Promise.all([store.listProfiles(), store.listReplicants()]); } catch (e) { console.warn(e); this.status.setText('COULD NOT LOAD PROFILES'); return; }
    // nobody can join except as a copy made and handed over (story/STORY.md): the very first player is the tenth
    // Vessel, the one Thales makes at the opening, made here by itself; it names itself when it wakes
    if (!profiles.length && store.mode === 'local') {
      try { return await this.play(store, await store.createProfile({ name: FIRST_COPY, kid_mode: false, feature_color: PLAYER.feature[1], sort: 0 })); }
      catch (e) { console.warn(e); this.status.setText('COULD NOT WAKE'); return; }
    }
    const { width: w, height: h } = this.scale;
    const held = all.filter((r) => r.traits.held && !r.profile_id);
    // up to five in a row; more go smaller, seven to a row
    const count = profiles.length + held.length, scale = count > 5 ? 0.7 : 1, perRow = count > 5 ? 7 : 5;
    const stepX = (CARD_W + 10) * scale, stepY = (CARD_H + 10) * scale, rows = Math.ceil(count / perRow);
    const at = (i: number) => {
      const row = Math.floor(i / perRow), inRow = Math.min(perRow, count - row * perRow);
      return { x: w / 2 + ((i % perRow) - (inRow - 1) / 2) * stepX, y: h / 2 + 12 + (row - (rows - 1) / 2) * stepY, scale };
    };
    profiles.forEach((p, i) => this.cards.push(this.card(at(i), p.name, p.feature_color, all.find((r) => r.profile_id === p.id), false, () => this.play(store, p))));
    held.forEach((r, i) => this.cards.push(this.card(at(profiles.length + i), 'ASLEEP', r.traits.feature ?? 10, r, true, () => void this.wake(store, r))));
    if (store.mode === 'cloud') {
      const out = this.add.bitmapText(w - 8, h - 10, 'pixel', 'SIGN OUT').setOrigin(1, 1).setTint(PALETTE[22]).setInteractive({ useHandCursor: true });
      out.on('pointerdown', async () => { await store.signOut(); location.reload(); });
      this.cards.push(this.add.container(0, 0, [out]));
      this.status.setText('WHO ARE YOU TODAY');
    } else this.status.setText('PLAYING ON THIS DEVICE ONLY');
  }

  /** A Vessel held asleep becomes a player's: this one's, unless someone else just picked it. */
  private async wake(store: LocalStore | CloudStore, r: ReplicantSummary) {
    let p: Profile;
    try { p = await store.wakeHeld(r.id); } catch (e) { console.warn(e); return this.showProfiles(store); }
    await this.play(store, p);
  }

  private cardFrame(x: number, y: number, scale: number, color: number) {
    const g = this.add.graphics();
    g.fillStyle(PALETTE[24], 0.9).fillRect(-CARD_W / 2, -CARD_H / 2, CARD_W, CARD_H);
    g.lineStyle(2, color, 1).strokeRect(-CARD_W / 2, -CARD_H / 2, CARD_W, CARD_H);
    const c = this.add.container(x, y, [g]);
    c.setScale(scale).setSize(CARD_W, CARD_H).setInteractive({ useHandCursor: true });
    c.on('pointerover', () => c.setScale(scale * 1.05));
    c.on('pointerout', () => c.setScale(scale));
    return c;
  }

  private card(at: { x: number; y: number; scale: number }, label: string, color: number, look: ReplicantSummary | undefined, asleep: boolean, onPick: () => void) {
    const c = this.cardFrame(at.x, at.y, at.scale, PALETTE[color] ?? PALETTE[10]);
    const { key } = bodyFor(this, { model: PLAYER.model, traits: { feature: color, ...look?.traits } } as ReplicantSave);
    const body = this.add.sprite(0, 22, key).setOrigin(0.5, 1).setScale(3);
    body.play(anim(key, 'idle'));
    if (asleep) {
      body.setTint(0x6a7096);
      this.tweens.add({ targets: body, alpha: { from: 0.65, to: 1 }, duration: 1900, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
    }
    // the pixel font only reads at its own size, also on a smaller card
    const name = this.add.bitmapText(0, CARD_H / 2 - 16, 'pixel', label.toUpperCase().slice(0, at.scale < 1 ? 8 : 10)).setOrigin(0.5).setScale(1 / at.scale);
    c.add([body, name]);
    c.on('pointerdown', () => {
      if (overlayBusy() || this.picking) return;
      this.picking = true;
      this.tweens.add({ targets: c, scale: at.scale * 0.92, duration: 70, yoyo: true, onComplete: onPick });
    });
    return c;
  }

  private async play(store: GameStore, profile: Profile, remembered = false) {
    if (!remembered) this.status.setText('WAKING UP...');
    try {
      session.store = store;
      session.profile = profile;
      session.replicant = await store.loadReplicant(profile);
      // a Vessel just handed over: it remembers the beginning first
      if (!new URLSearchParams(location.search).has('shot')) await remember(store, profile, session.replicant, remembered);
    } catch (e) {
      console.warn(e);
      this.status.setText('COULD NOT LOAD - CHECK CONNECTION');
      this.picking = false;
      if (remembered) { this.status.setText('COULD NOT LOAD - TAP TO TRY AGAIN'); this.input.once('pointerdown', () => void this.play(store, profile, true)); }
      return;
    }
    const params = new URLSearchParams(location.search);
    // Screenshots and headless tests: ?shot=1&at=<star>&pi=<planet> starts the replicant on another world
    if (params.has('shot') && params.get('at')) {
      const r = session.replicant;
      r.star_id = params.get('at')!;
      r.planet_index = Number(params.get('pi') ?? 1);
      r.pos_x = null; r.pos_y = null;
      r.traits.awake = true;
    }
    // Flying between stars: go to the ship (it lands by itself if it arrived while you were away)
    if (session.replicant.status === 'in_transit') {
      const j = await session.store.activeJourney(session.replicant).catch(() => null);
      if (j) { this.scene.start('travel', { journey: j }); return; }
      session.replicant.status = 'active';
    }
    this.scene.start('planet', {
      visit: params.get('star') ? { star: params.get('star')!, planetIndex: Number(params.get('pi') ?? 1) } : undefined,
      planetId: params.get('planet') ?? undefined,
      seed: params.get('seed') ? Number(params.get('seed')) : undefined,
      shot: params.has('shot'),
    });
  }
}
