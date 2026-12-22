// The title and the way in: a player signs in once per device (an emailed link, or a password) and goes straight to its
// own Vessel. ?join=<code> is an invite link (docs/plan-metanoia.md step 2): it shows the Vessel held asleep for whoever
// opens it. ?local plays from this device's storage without signing in, with a card per profile.
import Phaser from 'phaser';
import { anim, featureTex } from '../core/assets';
import { PALETTE, PLAYER } from '../core/data';
import { session } from '../core/session';
import { copyName } from '../core/drift';
import HOMEWORLD from '../data/homeworld.json';
import { makeSky, makeStars } from '../fx/textures';
import { bodyFor } from '../core/body';
import { CloudStore, LocalStore, currentSession, peekInvite, redeemInvite, sendSignInLink, signIn, signOut, type GameStore, type InvitePeek, type Profile, type ReplicantSave } from '../net/store';
import { el, openOverlay, overlayBusy } from '../ui/overlay';

const CARD_W = 76, CARD_H = 100;
/** the first player's name until it names itself at its first wake: the tenth Vessel, made by Thales himself */
const FIRST_COPY = copyName(HOMEWORLD.thales.name, HOMEWORLD.playerNumber - 1).toUpperCase();

const CLOSED = 'It was used already, or taken back. Ask the player who sent it for a new one.';

export class HomeScene extends Phaser.Scene {
  private cards: Phaser.GameObjects.Container[] = [];
  private status!: Phaser.GameObjects.BitmapText;
  private picking = false;

  constructor() { super('home'); }

  create() {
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
      const code = params.get('join');
      if (code) {
        const peek = await store.peekInvite(code);
        if (!peek.open) return this.say('THIS LINK IS CLOSED', CLOSED, 'CONTINUE', () => { this.forgetLink(); void this.showProfiles(store); });
        return this.showJoin(peek, async () => { const p = await store.redeemInvite(code); this.forgetLink(); await this.play(store, p); });
      }
      return this.showProfiles(store);
    }
    this.status.setText('CONNECTING...');
    // an emailed link that ran out comes back with the reason in the address
    const mailError = new URLSearchParams(location.hash.slice(1)).get('error_description') ?? '';
    const code = params.get('join');
    try {
      const signedIn = !!(await currentSession());
      if (code) return await this.join(code, signedIn, mailError);
      if (!signedIn) return this.showSignIn(mailError);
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
    const mine = store && (await store.listProfiles())[0];
    if (store && mine) return this.play(store, mine);
    this.status.setText('');
    this.say('NO VESSEL YET', 'You join by being handed a Vessel. Ask a player to send you a link, then open it on this device.', 'SIGN OUT', async () => { await signOut(); location.reload(); });
  }

  /** An invite link: signed in, the Vessel is taken at once; else the landing shows it and asks for an email. */
  private async join(code: string, signedIn: boolean, mailError: string) {
    if (signedIn) {
      try { await redeemInvite(code); } catch (e) {
        const why = (e as Error).message ?? '';
        if (!/already has a Vessel|invite closed/.test(why)) throw e;
        this.status.setText('');
        const has = /already/.test(why);
        return this.say(has ? 'YOU HAVE A VESSEL' : 'THIS LINK IS CLOSED', has ? 'One person, one Vessel. This link is still open for someone else.' : CLOSED, 'CONTINUE', () => { this.forgetLink(); void this.openCloud().catch(() => this.status.setText('COULD NOT LOAD - CHECK CONNECTION')); });
      }
      this.forgetLink();
      return this.openCloud();
    }
    const peek = await peekInvite(code);
    this.status.setText('');
    if (!peek.open) return this.say('THIS LINK IS CLOSED', CLOSED, 'SIGN IN', () => { this.forgetLink(); this.showSignIn(); });
    this.showJoin(peek, null, code, mailError);
  }

  /** The address no longer names the invite: a reload plays on. */
  private forgetLink() {
    const q = new URLSearchParams(location.search);
    q.delete('join');
    const rest = q.toString().replace(/=(?=&|$)/g, '');
    history.replaceState(null, '', `${location.pathname}${rest ? `?${rest}` : ''}`);
  }

  private say(title: string, text: string, button: string, then: () => void) {
    openOverlay((form, close) => {
      const ok = el('button', { type: 'submit' }, button) as HTMLButtonElement;
      form.append(el('h2', {}, title), el('p', {}, text), ok);
      ok.onclick = () => { close(); then(); };
    });
  }

  /**
   * The landing of an invite: the Vessel asleep, dimmed, and who made it. On this device's storage WAKE takes it
   * (`take`); else an email is asked for and a sign-in link sent, which comes back here signed in.
   */
  private showJoin(peek: InvitePeek, take: (() => Promise<void>) | null, code = '', mailError = '') {
    const { width: w, height: h } = this.scale;
    const { key } = bodyFor(this, { model: peek.model ?? PLAYER.model, traits: peek.traits ?? {} } as ReplicantSave);
    const body = this.add.sprite(w / 2 - 150, h / 2 + 44, key).setOrigin(0.5, 1).setScale(4).setTint(0x6a7096);
    body.play(anim(key, 'idle'));
    this.tweens.add({ targets: body, alpha: { from: 0.65, to: 1 }, duration: 1900, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
    openOverlay((form, close) => {
      form.parentElement!.classList.add('side');
      form.append(el('h2', {}, 'A VESSEL WAITS'), el('p', {}, `${peek.maker ?? 'A Vessel'} made this body and holds it asleep for you.`));
      if (take) {
        const go = el('button', { type: 'submit' }, 'WAKE') as HTMLButtonElement;
        form.append(go);
        go.onclick = () => { go.disabled = true; body.destroy(); close(); void take(); };
        return;
      }
      this.emailForm(form, 'Give your email. A sign-in link comes to you there; open it and you wake.', code, mailError);
    });
  }

  /** An email field and SEND LINK (no password). */
  private emailForm(form: HTMLFormElement, words: string, code: string | undefined, first = '') {
    const email = el('input', { type: 'email', placeholder: 'your email', autocomplete: 'email', required: true }) as HTMLInputElement;
    const msg = el('div', { className: 'msg' }, first ? `${first}. Ask for a new one here.` : '');
    const go = el('button', { type: 'submit' }, 'SEND LINK') as HTMLButtonElement;
    form.append(el('p', {}, words), email, msg, go);
    go.onclick = async () => {
      if (!email.reportValidity()) return;
      go.disabled = true; msg.textContent = '';
      try {
        await sendSignInLink(email.value.trim(), code);
        msg.textContent = 'Sent. Open the link in that email to come in. You can close this page.';
        window.setTimeout(() => { go.disabled = false; go.textContent = 'SEND AGAIN'; }, 60_000);
      } catch (e) {
        go.disabled = false;
        const why = (e as Error).message ?? String(e);
        msg.textContent = /signups not allowed/i.test(why) ? 'No Vessel wakes to that email yet. You join by a link from a player.'
          : /not authorized/i.test(why) ? 'The game cannot send mail to that address yet. Tell the player who sent you the link.'
          : /rate limit|security purposes/i.test(why) ? 'Too many links were sent just now. Try again in a while.' : why;
      }
    };
    return email;
  }

  private showSignIn(mailError = '') {
    this.status.setText('');
    openOverlay((form, close) => {
      form.append(el('h2', {}, 'SIGN IN'));
      const email = this.emailForm(form, 'A sign-in link comes to your email.', undefined, mailError);
      const pass = el('input', { type: 'password', placeholder: 'password', autocomplete: 'current-password' }) as HTMLInputElement;
      const msg = el('div', { className: 'msg' });
      const go = el('button', { type: 'button', className: 'alt' }, 'SIGN IN WITH A PASSWORD') as HTMLButtonElement;
      const offline = el('button', { type: 'button', className: 'link' }, 'play on this device without signing in');
      let shown = false;
      form.append(go, offline);
      const enter = async () => {
        // the first press shows the password field
        if (!shown) { shown = true; go.before(pass, msg); go.textContent = 'SIGN IN'; (email.value ? pass : email).focus(); return; }
        if (!email.reportValidity() || !pass.value) return;
        go.disabled = true; msg.textContent = '';
        try { await signIn(email.value.trim(), pass.value); close(); } catch (e) { go.disabled = false; msg.textContent = (e as Error).message ?? String(e); return; }
        await this.openCloud().catch((e) => { console.warn(e); this.status.setText('COULD NOT LOAD - CHECK CONNECTION'); });
      };
      go.onclick = () => void enter();
      // Enter in the password field signs in; in the email field it sends the link
      pass.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void enter(); } });
      offline.onclick = () => { close(); void this.showProfiles(new LocalStore()); };
      email.focus();
    });
  }

  /** This device's profiles, a card each. */
  private async showProfiles(store: LocalStore) {
    this.status.setText('');
    this.cards.forEach((c) => c.destroy());
    this.cards = [];
    let profiles: Profile[];
    try { profiles = await store.listProfiles(); } catch (e) { console.warn(e); this.status.setText('COULD NOT LOAD PROFILES'); return; }
    // nobody can join except as a copy made and handed over (story/STORY.md): the very first player is the tenth
    // Vessel, the one Thales makes at the opening, made here by itself; it names itself when it wakes
    if (!profiles.length) {
      try { return await this.play(store, await store.createProfile({ name: FIRST_COPY, kid_mode: false, feature_color: PLAYER.feature[1], sort: 0 })); }
      catch (e) { console.warn(e); this.status.setText('COULD NOT WAKE'); return; }
    }
    const { width: w, height: h } = this.scale;
    const count = profiles.length;
    const gap = 10;
    const total = count * CARD_W + (count - 1) * gap;
    let x = (w - total) / 2 + CARD_W / 2;
    const y = h / 2 + 12;
    for (const p of profiles) {
      this.cards.push(this.profileCard(x, y, p, () => this.play(store, p)));
      x += CARD_W + gap;
    }

    this.status.setText('PLAYING ON THIS DEVICE ONLY');
  }

  private cardFrame(x: number, y: number, color: number) {
    const g = this.add.graphics();
    g.fillStyle(PALETTE[24], 0.9).fillRect(-CARD_W / 2, -CARD_H / 2, CARD_W, CARD_H);
    g.lineStyle(2, color, 1).strokeRect(-CARD_W / 2, -CARD_H / 2, CARD_W, CARD_H);
    const c = this.add.container(x, y, [g]);
    c.setSize(CARD_W, CARD_H).setInteractive({ useHandCursor: true });
    c.on('pointerover', () => c.setScale(1.05));
    c.on('pointerout', () => c.setScale(1));
    return c;
  }

  private profileCard(x: number, y: number, p: Profile, onPick: () => void) {
    const c = this.cardFrame(x, y, PALETTE[p.feature_color] ?? PALETTE[10]);
    const key = featureTex(PLAYER.models[PLAYER.model as keyof typeof PLAYER.models].sprite, p.feature_color);
    const body = this.add.sprite(0, 18, key).setOrigin(0.5, 1).setScale(3);
    body.play(anim(key, 'idle'));
    const name = this.add.bitmapText(0, CARD_H / 2 - 16, 'pixel', p.name.toUpperCase().slice(0, 10)).setOrigin(0.5);
    c.add([body, name]);
    c.on('pointerdown', () => {
      if (overlayBusy() || this.picking) return;
      this.picking = true;
      this.tweens.add({ targets: c, scale: 0.92, duration: 70, yoyo: true, onComplete: onPick });
    });
    return c;
  }

  private async play(store: GameStore, profile: Profile) {
    this.status.setText('WAKING UP...');
    try {
      session.store = store;
      session.profile = profile;
      session.replicant = await store.loadReplicant(profile);
    } catch (e) {
      console.warn(e);
      this.status.setText('COULD NOT LOAD - CHECK CONNECTION');
      this.picking = false;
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
      const j = await store.activeJourney(session.replicant).catch(() => null);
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
