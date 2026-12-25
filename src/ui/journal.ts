// The Vessel menu (Tab, gamepad Select / Start, or the button by the speaker) and the journal (I, or a tap on the corner
// label): the Metanoia as the player reads it. While it is open your Vessel stands still and is safe. An HTML panel over
// the canvas, one tab a page:
//   VESSELS  your name and a way to change it, the Vessels you made at a glance; then every Vessel in the galaxy,
//            wherever it is: what it would say to you, its wants, how it is, a word back
//   CHAT     what the players say to each other (src/core/chat.ts), who is playing now
//   LETTERS  every letter between you and the copies, by Vessel, the newest first; new ones marked since you last looked
//   DAYS     the shared journal, grouped by day of life (morning, evening), the maker's answers marked
//   WISHES   how the Vessels change the game: each wish's support against the threshold (mind.json governance); you
//            are one voice: FOR or AGAINST
//   HERE     this world: the copies here, the warren, the buildings, the supplies
// Since 2026-11-15 the Vessels govern themselves (Steve): no approve / veto here, no SAY NO; AGAINST counts as one voice.
import { chat } from '../core/chat';
import { MIND, PALETTE, PLANETS } from '../core/data';
import CHAT from '../data/chat.json';
import type { OrreryWorld } from '../core/network';
import type { Journal, ReplicantSave, ReplicantSummary, Request, SharedEntry } from '../net/store';
import { distanceLy, planetFor, starById } from '../world/galaxy';
import { paletteCss as css } from './overlay';

let styled = false;
function ensureStyle() {
  if (styled) return;
  styled = true;
  const s = document.createElement('style');
  s.textContent = `
  .jn { position: fixed; inset: 0; display: flex; align-items: center; justify-content: center; z-index: 10;
    background: ${css(PALETTE[25])}cc; font: 14px/1.45 ui-monospace, Menlo, Consolas, monospace; color: ${css(PALETTE[20])}; }
  .jn .book { background: ${css(PALETTE[24])}; border: 2px solid ${css(PALETTE[22])}; box-shadow: 0 0 0 4px ${css(PALETTE[25])};
    width: min(660px, 94vw); height: min(620px, 90vh); display: flex; flex-direction: column; }
  .jn header { display: flex; align-items: baseline; gap: 12px; padding: 12px 16px 6px; }
  .jn h2 { margin: 0; font-size: 16px; letter-spacing: 3px; color: ${css(PALETTE[2])}; }
  .jn header span { color: ${css(PALETTE[21])}; font-size: 12px; flex: 1; }
  .jn header button { font: inherit; border: none; background: none; color: ${css(PALETTE[21])}; cursor: pointer; font-size: 18px; padding: 0 4px; }
  .jn nav { display: flex; gap: 2px; padding: 0 12px; border-bottom: 1px solid ${css(PALETTE[23])}; overflow-x: auto; }
  .jn nav button { font: inherit; font-size: 12px; letter-spacing: 2px; background: none; border: none; border-bottom: 2px solid transparent;
    color: ${css(PALETTE[21])}; padding: 6px 10px; cursor: pointer; white-space: nowrap; }
  .jn nav button.on { color: ${css(PALETTE[2])}; border-bottom-color: ${css(PALETTE[2])}; }
  .jn nav b { color: ${css(PALETTE[24])}; background: ${css(PALETTE[9])}; border-radius: 7px; padding: 0 5px; font-size: 10px; margin-left: 4px; font-weight: normal; }
  .jn .pages { overflow: auto; padding: 8px 16px 18px; flex: 1; }
  .jn .page { display: none; }
  .jn .page.on { display: block; }
  .jn .lead { color: ${css(PALETTE[21])}; font-size: 12px; margin: 4px 0 10px; }
  .jn h3 { margin: 14px 0 4px; font-size: 13px; letter-spacing: 2px; }
  .jn .k { color: ${css(PALETTE[21])}; font-size: 11px; letter-spacing: 1px; margin: 8px 0 2px; }
  .jn p { margin: 2px 0 2px 10px; }
  .jn p.in { color: ${css(PALETTE[19])}; }
  .jn p.ask { color: ${css(PALETTE[9])}; }
  .jn p.done { color: ${css(PALETTE[21])}; text-decoration: line-through; }
  .jn small { color: ${css(PALETTE[22])}; font-size: 11px; margin-left: 6px; }
  .jn .mute { color: ${css(PALETTE[21])}; font-style: italic; }
  .jn .warn { color: ${css(PALETTE[10])}; }
  .jn .act { display: flex; gap: 6px; margin: 6px 0 2px 10px; align-items: center; }
  .jn .act input { flex: 1; min-width: 0; font: inherit; background: ${css(PALETTE[25])}; color: ${css(PALETTE[20])}; border: 1px solid ${css(PALETTE[22])}; padding: 3px 6px; }
  .jn button.b { font: inherit; font-size: 11px; letter-spacing: 1px; background: ${css(PALETTE[23])}; color: ${css(PALETTE[2])}; border: 1px solid ${css(PALETTE[22])}; padding: 3px 8px; cursor: pointer; }
  .jn button.b:hover { background: ${css(PALETTE[22])}; }
  .jn button.b.on { background: ${css(PALETTE[22])}; color: ${css(PALETTE[20])}; }
  .jn button.spark { color: ${css(PALETTE[19])}; border-color: ${css(PALETTE[18])}; }
  .jn details { margin: 2px 0 4px 10px; color: ${css(PALETTE[21])}; font-size: 12px; }
  .jn details summary { cursor: pointer; letter-spacing: 1px; }
  .jn details div { white-space: pre-wrap; margin: 2px 0 0; color: ${css(PALETTE[20])}; }
  .jn p.made { color: ${css(PALETTE[12])}; }
  .jn .card { border-left: 3px solid; padding: 6px 0 8px 10px; margin: 0 0 10px; background: ${css(PALETTE[25])}55; }
  .jn .card .top { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
  .jn .card .name { font-weight: bold; letter-spacing: 2px; }
  .jn .card .where { color: ${css(PALETTE[21])}; font-size: 12px; }
  .jn .card .tell { margin: 4px 10px 2px 0; }
  .jn .card .tell q:before { content: '"'; } .jn .card .tell q:after { content: '"'; }
  .jn .bars { display: inline-flex; gap: 10px; font-size: 11px; color: ${css(PALETTE[21])}; margin-left: auto; padding-right: 10px; }
  .jn .bar { display: inline-block; width: 36px; height: 5px; background: ${css(PALETTE[23])}; vertical-align: middle; margin-left: 4px; }
  .jn .bar i { display: block; height: 100%; }
  .jn .day { color: ${css(PALETTE[2])}; font-size: 12px; letter-spacing: 2px; margin: 14px 0 4px; border-bottom: 1px solid ${css(PALETTE[23])}; }
  .jn .entry { margin: 6px 0 8px 0; }
  .jn .entry .who { font-size: 12px; letter-spacing: 1px; }
  .jn .entry.maker { border-left: 3px solid ${css(PALETTE[2])}; padding-left: 8px; }
  .jn .wish { margin: 0 0 12px; padding: 6px 0 6px 10px; border-left: 3px solid ${css(PALETTE[22])}; }
  .jn .wish.carried { border-left-color: ${css(PALETTE[12])}; }
  .jn .wish .t { font-weight: bold; }
  .jn .meter { display: flex; gap: 3px; margin: 4px 0; align-items: center; font-size: 11px; color: ${css(PALETTE[21])}; }
  .jn .meter i { width: 12px; height: 8px; background: ${css(PALETTE[23])}; }
  .jn .meter i.f { background: ${css(PALETTE[12])}; }
  .jn .meter i.a { background: ${css(PALETTE[10])}; }
  .jn .page.chat.on { display: flex; flex-direction: column; height: 100%; }
  .jn .people { display: flex; flex-wrap: wrap; gap: 6px; }
  .jn .people b { color: ${css(PALETTE[24])}; background: ${css(PALETTE[9])}; border-radius: 7px; padding: 0 5px; font-size: 10px; margin-left: 5px; font-weight: normal; }
  .jn .dot { display: inline-block; width: 7px; height: 7px; background: ${css(PALETTE[22])}; margin-right: 6px; }
  .jn .people .dot { background: none; box-shadow: inset 0 0 0 1px ${css(PALETTE[21])}; }
  .jn .people .dot.live, .jn .dot.live { box-shadow: none; background: ${css(PALETTE[12])}; }
  .jn .log { flex: 1; min-height: 60px; overflow-y: auto; overflow-wrap: anywhere; margin: 4px 0; padding: 4px 0; border-top: 1px solid ${css(PALETTE[23])}; border-bottom: 1px solid ${css(PALETTE[23])}; }
  .jn .log p { margin: 4px 0; }
  .jn .mine { margin: 2px 0 2px 10px; }
  .jn .bad { color: ${css(PALETTE[10])}; font-size: 12px; }
  @media (pointer: coarse) { .jn input { font-size: 16px !important; } }
  .jn .new { color: ${css(PALETTE[9])}; font-size: 10px; letter-spacing: 1px; margin-left: 6px; }
  `;
  document.head.appendChild(s);
}

function ago(iso: string) {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}
function inFlight(iso: string) {
  const s = Math.ceil((Date.parse(iso) - Date.now()) / 1000); // (up: nothing is here before it is)
  if (s <= 0) return '';
  if (s < 90) return `arrives in ${s} s`;
  if (s < 5400) return `arrives in ${Math.round(s / 60)} min`;
  return `arrives in ${Math.round(s / 3600)} h`;
}

const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));

/** A palette color (0xRRGGBB) lifted toward the page's ink when it is too dark to read on the page. */
function readable(c: number) {
  const r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  if (lum >= 0.45) return css(c);
  const ink = PALETTE[20], k = Math.min(0.75, (0.45 - lum) * 1.8 + 0.25);
  const mix = (x: number, y: number) => Math.round(x + (y - x) * k);
  return `rgb(${mix(r, (ink >> 16) & 255)},${mix(g, (ink >> 8) & 255)},${mix(b, ink & 255)})`;
}

/** Where a Vessel is, in words. */
function worldName(star: string | null, index: number | null) {
  if (!star) return '';
  return planetFor(star, index ?? 1)?.name ?? star;
}

// ---------------------------------------------------------------- the wishes' arithmetic (mind.json governance)

/** Every awake Vessel with a mind, and every player: the voices a wish is counted against. */
/** The Transit Lens's words for a world it found (mind.json transit). */
export function transitLine(t: { size: string; days: number }) { return `TRANSIT: a ${t.size} world, a year of ${t.days} day${t.days === 1 ? '' : 's'}`; }
/** The first world found at each star by a Transit Lens, less the stars that already hold a hand-made world. */
export function worldsWaiting(rows: { starId?: string; star: string; name: string; at?: number; transit?: { size: string; days: number } }[]) {
  const made = new Set(PLANETS.map((p) => p.star));
  const out = new Map<string, (typeof rows)[number]>();
  for (const a of [...rows].sort((x, y) => (x.at ?? 0) - (y.at ?? 0))) if (a.transit && a.starId && !made.has(a.starId) && !out.has(a.starId)) out.set(a.starId, a);
  return [...out.values()];
}

/** "in 3 hours", "in 2 days": how long until a time to come. */
function until(at: number) {
  const h = (at - Date.now()) / 3_600_000;
  if (h < 1) return 'within the hour';
  if (h < 48) return `in ${Math.round(h)} hour${Math.round(h) === 1 ? '' : 's'}`;
  return `in ${Math.round(h / 24)} days`;
}

export function voices(all: ReplicantSummary[]) {
  return all.filter((r) => (r.profile_id ? !r.traits.held : !r.traits.blank && !r.traits.held)).length;
}
export function threshold(voiceCount: number) {
  const g = MIND.governance;
  return Math.max(g.min, Math.ceil(g.share * voiceCount));
}
/** 1 (the wisher) + those for it - those against it. */
export function support(r: Request) {
  const b = r.backers ?? [];
  return 1 + b.filter((x) => !x.against).length - b.filter((x) => x.against).length;
}

// ---------------------------------------------------------------- the view

export type JournalTab = 'vessels' | 'chat' | 'letters' | 'days' | 'wishes' | 'here';
const TABS: { id: JournalTab; label: string }[] = [
  { id: 'vessels', label: 'VESSELS' }, { id: 'chat', label: 'CHAT' }, { id: 'letters', label: 'LETTERS' }, { id: 'days', label: 'DAYS' },
  { id: 'wishes', label: 'WISHES' }, { id: 'here', label: 'HERE' },
];

export interface JournalView {
  place: string;
  /** the player's Vessel and where it is */
  me: { id: string; name: string; star: string; planet: number };
  /** every Vessel of the galaxy (the player's own included) */
  all: ReplicantSummary[];
  /** the copies on this planet, with their live state */
  copies: ReplicantSave[];
  /** the notes, letters and requests of every Vessel in the galaxy */
  journal: Journal;
  /** the Metanoia's shared journal, newest first (every Vessel's days, the maker's answers) */
  shared?: SharedEntry[];
  /** the warren, room by room (describeWarren); empty when nothing is dug or planned */
  warren?: string[];
  /** the planet's materials in words */
  supplies?: string;
  /** what waits on what */
  shortages?: string[];
  /** mood and low needs per copy id here */
  feelings?: Record<string, string>;
  /** surface buildings in words */
  buildings?: string[];
  /** the printer lessons here and the warren's seeds, in words (the copies' days) */
  lessons?: string[];
  garden?: string[];
  /** the Observatory's archive here, oldest first (keep_watch) */
  archive?: { name: string; star: string; ly: number; text: string; at: number; starId?: string; transit?: { size: string; days: number }; orbit?: boolean }[];
  /** the Mycelial Loom's memories here, oldest first (leave_memory) */
  loom?: { name: string; text: string; at: number }[];
  /** Tamsin's Cemwright: threads left in it, answered once ripe (planet_states.data.cemwright) */
  cemwright?: { name: string; kind: string; subject: string; at: number; ready: number; result?: string }[];
  /** watches from the other Watchglass worlds that have reached this one (src/core/network.ts), newest first */
  sharedWatches?: { name: string; star: string; ly: number; text: string; arrives: number; fromStar: string; fromPlanet: number; at?: number; starId?: string; transit?: { size: string; days: number } }[];
  /** Vigil's Tidewhisper: the faint pulse from the nearest other dish (src/core/network.ts tidewhisperPulse) */
  pulse?: { name: string; star: string; text: string; arrives: number; fromStar: string; fromPlanet: number } | null;
  /** Watcher's Orrery: the worlds the Transit Lens found, with their years and next crossings (src/core/network.ts orreryOf) */
  orrery?: OrreryWorld[];
  /** the Flare Almanac as this world knows it (Watcher's wish): a star's temper, who wrote it, by star id */
  almanac?: Record<string, { temper: string; by: string; at: number }>;
  /** the player's current goal in words (src/scenes/planet/Goal.ts) */
  goal?: { what: string; next: string } | null;
  /** the player's actions */
  actions?: { talk(id: string, text: string): void; /** a new name; false if it could not be saved */ rename?(name: string): Promise<boolean>; /** a message to a player; false if it could not be sent */ say(id: string, text: string): Promise<boolean>; /** seconds a message takes to a star */ delay(star: string): number; give(id: string): void; changePlayer(): void; vote(id: string, against: boolean | null): void; otherGoal(): void };
  /** the family link, where there is one: a device that opens it can play every Vessel */
  family?: string | null;
  /** Sparks the original holds (beacons; a Spark birth carries a copy's memories) */
  sparks?: number;
  /** what the minds have cost today, against the day's budget (mind.json budget) */
  spend?: { usd: number; cap: number };
  /** the latest wakes all failed (mind.json health): since when, and the last error */
  quiet?: { since: string; error: string };
  /** open on this page (else the last one of the journal's looked at, or LETTERS when one is new) */
  tab?: JournalTab;
  /** it was closed, by whatever way */
  onClose?(): void;
}

let open: HTMLElement | null = null;
let onClosed: (() => void) | undefined;
/** draws the CHAT page again (messages and people change while it is open) */
let drawChat: (() => void) | null = null;
/** the player whose thread is shown */
let chatWith = '';
export const refreshChat = () => drawChat?.();
/** The CHAT page is up, on this player's thread. */
export const chattingWith = (id: string) => !!open?.querySelector('[data-page=chat].on') && chatWith === id;
export const journalOpen = () => !!open;

export function closeJournal() {
  if (!open) return;
  open.remove();
  open = null;
  drawChat = null;
  chat.open = false;
  const f = onClosed;
  onClosed = undefined;
  f?.();
}

const SEEN_KEY = 'replicated.journal.lettersSeen';
const TAB_KEY = 'replicated.journal.tab';
const load = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const store = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private window */ } };

/** Letters to the player that arrived since the LETTERS page was last opened (per device). */
export function newLetters(mail: Journal['mail'], meId: string, players = new Set<string>()) {
  const seen = Date.parse(load(SEEN_KEY) ?? '') || 0;
  const now = Date.now();
  return mail.filter((m) => m.to_replicant === meId && !players.has(m.from_replicant ?? '') && Date.parse(m.arrives_at) <= now && Date.parse(m.arrives_at) > seen).length;
}

export function openJournal(v: JournalView) {
  ensureStyle();
  closeJournal();
  const byId = new Map(v.all.map((r) => [r.id, r]));
  for (const c of v.copies) byId.set(c.id, { id: c.id, name: c.name, profile_id: c.profile_id, parent_id: c.parent_id, status: c.status, star_id: c.star_id, planet_index: c.planet_index, traits: c.traits });
  const name = (id: string | null) => (id && byId.get(id)?.name) || (id === v.me.id ? v.me.name : 'someone');
  const colorOf = (id: string | null) => css(PALETTE[(id ? byId.get(id)?.traits.feature : undefined) ?? 10]);
  // a visor color as text on the dark page: the darkest ones lifted toward the page's light ink so a name reads
  const inkOf = (id: string | null) => readable(PALETTE[(id ? byId.get(id)?.traits.feature : undefined) ?? 10]);
  const here = (r: { star_id: string | null; planet_index: number | null }) => r.star_id === v.me.star && r.planet_index === v.me.planet;
  const where = (r: ReplicantSummary) => {
    if (r.status === 'in_transit') return 'between the stars';
    if (here(r)) return 'here';
    const ly = r.star_id === v.me.star ? 0 : distanceLy(v.me.star, r.star_id);
    return `${worldName(r.star_id, r.planet_index)}${ly ? `, ${ly < 10 ? ly.toFixed(1) : Math.round(ly)} ly` : ''}`;
  };
  const now = Date.now();
  const seen = Date.parse(load(SEEN_KEY) ?? '') || 0;
  const pages: Record<JournalTab, string[]> = { vessels: [], chat: [], letters: [], days: [], wishes: [], here: [] };
  const top: string[] = [];
  if (v.quiet) top.push(`<p class="warn">The minds have been quiet since ${esc(v.quiet.since)}: ${esc(v.quiet.error)}</p>`);
  if (v.spend) top.push(`<p class="mute">${v.spend.usd >= v.spend.cap ? `The minds have spent today's $${v.spend.cap.toFixed(2)} and rest until tomorrow.` : `The minds today: $${v.spend.usd.toFixed(2)} of $${v.spend.cap.toFixed(2)}.`}</p>`);
  if (v.goal) top.push(`<p>${esc(v.goal.what)}<small>${esc(v.goal.next)}</small>${v.actions ? ' <button type="button" class="b" data-goal>SOMETHING ELSE</button>' : ''}</p>`);
  const talkBox = (id: string, nm: string, give: boolean) => v.actions
    ? `<div class="act"><input type="text" maxlength="200" placeholder="write to ${esc(nm)}" data-talk="${esc(id)}"><button type="button" class="b" data-send="${esc(id)}">SEND</button>${give ? `<button type="button" class="b" data-give="${esc(id)}">GIVE 5 EMBER</button>` : ''}</div>` : '';
  const bar = (label: string, x: number | undefined) => x === undefined ? '' : `<span>${label}<span class="bar"><i style="width:${Math.round(Math.max(0, Math.min(1, x)) * 100)}%;background:${css(PALETTE[x < 0.25 ? 10 : x < 0.6 ? 9 : 12])}"></i></span></span>`;

  // ---- VESSELS: everyone but you, those with a word for you first, then nearest
  // a blank copy far away has nothing to show yet; one here is shown (it stands beside you)
  const others = [...byId.values()].filter((r) => r.id !== v.me.id && (!r.traits.blank || here(r)));
  const lastOf = (r: ReplicantSummary) => Math.max(r.traits.tell?.at ?? 0, ...v.journal.mail.filter((m) => m.from_replicant === r.id).map((m) => Date.parse(m.arrives_at)));
  others.sort((a, b) => Number(here(b)) - Number(here(a)) || lastOf(b) - lastOf(a));
  // you: your name, and the Vessels you made at a glance
  pages.vessels.push(`<h3 style="color:${inkOf(v.me.id)}">${esc(v.me.name.toUpperCase())}<small>you, on ${esc(worldName(v.me.star, v.me.planet))}</small></h3>`);
  if (v.actions?.rename) pages.vessels.push(`<div class="act"><input type="text" maxlength="12" autocomplete="off" placeholder="a new name" data-newname><button type="button" class="b" data-rename>CHANGE NAME</button></div><p class="bad" data-namebad hidden></p>`);
  const made = [...byId.values()].filter((r) => r.parent_id === v.me.id && r.id !== v.me.id);
  if (made.length) {
    const stateOf = (r: ReplicantSummary) => (r.profile_id ? 'handed to a player' : r.traits.held ? 'held asleep' : r.traits.blank ? 'not yet itself' : 'awake');
    const count = (k: string) => made.filter((r) => stateOf(r) === k).length;
    const parts = ['awake', 'not yet itself', 'held asleep', 'handed to a player'].filter((k) => count(k)).map((k) => `${count(k)} ${k}`);
    pages.vessels.push(`<div class="k">YOU HAVE MADE ${made.length} VESSEL${made.length === 1 ? '' : 'S'}: ${esc(parts.join(', '))}</div>`);
    for (const r of made) pages.vessels.push(`<p class="mine"><span class="dot" style="background:${colorOf(r.id)}"></span><span style="color:${inkOf(r.id)}">${esc(r.name)}</span><small>${esc(where(r))}${stateOf(r) === 'awake' ? '' : `, ${esc(stateOf(r))}`}</small></p>`);
  } else pages.vessels.push('<p class="mute">You have made no Vessel yet. The Replicator makes one, with a Nous Chip and Ember.</p>');
  pages.vessels.push(`<div class="k">THE METANOIA</div>`);
  pages.vessels.push(`<p class="lead">${others.length ? `${others.length} other Vessel${others.length === 1 ? '' : 's'} of the Metanoia. A word you send crosses space at the speed of light.` : 'No other Vessel yet.'}</p>`);
  for (const r of others) {
    const t = r.traits;
    const isHere = here(r);
    const state = t.held ? 'held asleep for a new player' : t.blank ? 'not yet itself' : t.thales ? 'the first Vessel' : r.profile_id ? (chat.playing.has(r.id) ? 'a player, playing now' : 'a player') : '';
    const mood = isHere ? v.feelings?.[r.id] : undefined;
    const needs = t.needs;
    const card: string[] = [];
    card.push(`<div class="card" style="border-color:${colorOf(r.id)}"><div class="top"><span class="name" style="color:${inkOf(r.id)}">${esc(r.name.toUpperCase())}</span><span class="where">${esc(where(r))}${state ? ` - ${esc(state)}` : ''}${mood ? ` - ${esc(mood)}` : ''}</span>`);
    if (needs && !t.blank && !t.held) card.push(`<span class="bars">${bar('purpose', needs.purpose)}${bar('company', needs.company)}</span>`);
    card.push(`</div>`);
    if (t.tell?.text) card.push(`<p class="tell"><q>${esc(t.tell.text)}</q><small>${ago(new Date(t.tell.at).toISOString())}</small></p>`);
    const wants = (t.wants ?? []).filter((w) => !w.done);
    if (wants.length) card.push(`<p class="mute">wants: ${wants.map((w) => esc(w.text)).join('; ')}</p>`);
    const day = v.shared?.find((e) => e.replicant_id === r.id);
    if (day) card.push(`<details><summary>its last day, ${ago(day.created_at)}</summary><div>${esc(day.body)}</div></details>`);
    const notes = v.journal.notes.filter((n) => n.replicant_id === r.id).slice(0, 6);
    if (notes.length) card.push(`<details><summary>notes (${notes.length})</summary><div>${notes.map((n) => `${esc(n.body)}  (${ago(n.created_at)})`).join('\n')}</div></details>`);
    if (t.held) card.push('<p>Whoever picks its card on the opening screen wakes in it and names it.</p>');
    else if (r.profile_id && v.actions && chat.people.some((x) => x.id === r.id)) card.push(`<div class="act"><button type="button" class="b" data-chat="${esc(r.id)}">CHAT</button></div>`);
    else if (!t.blank && !t.held && !r.profile_id) card.push(talkBox(r.id, r.name, isHere));
    card.push(`</div>`);
    pages.vessels.push(card.join(''));
  }

  // ---- LETTERS: by Vessel, the thread with the newest letter first
  // (what the players say to each other is on the CHAT page)
  const players = new Set([...byId.values()].filter((r) => r.profile_id && r.id !== v.me.id).map((r) => r.id));
  const mine = v.journal.mail.filter((m) => (m.to_replicant === v.me.id || m.from_replicant === v.me.id) && !players.has(m.from_replicant ?? '') && !players.has(m.to_replicant ?? ''));
  const fresh = newLetters(v.journal.mail, v.me.id, players);
  const threads = new Map<string, typeof mine>();
  for (const m of mine) {
    const other = m.from_replicant === v.me.id ? m.to_replicant : m.from_replicant;
    if (!other) continue;
    (threads.get(other) ?? threads.set(other, []).get(other)!).push(m);
  }
  if (!threads.size) pages.letters.push(`<p class="mute">No letters yet. Write to a Vessel on the VESSELS page.</p>`);
  const sortedThreads = [...threads.entries()].sort((a, b) => Date.parse(b[1][0].sent_at) - Date.parse(a[1][0].sent_at));
  for (const [id, list] of sortedThreads) {
    const r = byId.get(id);
    pages.letters.push(`<h3 style="color:${inkOf(id)}">${esc(name(id).toUpperCase())}${r ? `<small>${esc(where(r))}</small>` : ''}</h3>`);
    for (const m of list.slice(0, 8)) {
      const fromMe = m.from_replicant === v.me.id;
      const isNew = !fromMe && Date.parse(m.arrives_at) > seen && Date.parse(m.arrives_at) <= now;
      const flight = inFlight(m.arrives_at);
      pages.letters.push(`<p class="${fromMe ? 'mute' : 'in'}">${fromMe ? 'you: ' : ''}${esc(m.body)}<small>${flight || ago(m.arrives_at)}</small>${isNew ? '<span class="new">NEW</span>' : ''}</p>`);
    }
    if (list.length > 8) pages.letters.push(`<p class="mute">and ${list.length - 8} older</p>`);
    if (r && !r.traits.blank && !r.traits.held && !r.profile_id) pages.letters.push(talkBox(id, r.name, false));
  }

  // ---- DAYS: the shared journal grouped by day of life (the reader's own clock)
  const shared = v.shared ?? [];
  if (!shared.length) pages.days.push(`<p class="mute">Nothing in the shared journal yet. Twice a day every Vessel lives a day and writes it here.</p>`);
  let lastDay = '';
  for (const e of shared) {
    const d = new Date(e.created_at);
    const label = `${d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }).toUpperCase()} - ${d.getHours() < 12 ? 'MORNING' : 'EVENING'}`;
    if (label !== lastDay) { pages.days.push(`<div class="day">${esc(label)}</div>`); lastDay = label; }
    const maker = !e.replicant_id;
    const wh = e.star_id ? worldName(e.star_id, e.planet_index) : '';
    pages.days.push(`<div class="entry${maker ? ' maker' : ''}"><div class="who" style="color:${maker ? css(PALETTE[2]) : inkOf(e.replicant_id)}">${esc((e.author || 'someone').toUpperCase())}<small>${wh ? `${esc(wh)}, ` : ''}${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</small></div><p>${esc(e.body)}</p></div>`);
  }

  // ---- WISHES: how the Vessels change the game
  const voiceCount = voices([...byId.values()]);
  const need = threshold(voiceCount);
  const wishes = v.journal.requests.filter((r) => r.kind === 'change' && !(r.status === 'dropped' && /^Replaced by/.test(r.reply ?? '')));
  const openW = wishes.filter((r) => r.status === 'open').sort((a, b) => support(b) - support(a) || Date.parse(a.created_at) - Date.parse(b.created_at));
  const closed = wishes.filter((r) => r.status !== 'open').sort((a, b) => Date.parse(b.done_at ?? b.created_at) - Date.parse(a.done_at ?? a.created_at));
  pages.wishes.push(`<p class="lead">The Vessels change the game themselves. A wish carried by ${need} of the ${voiceCount} voices is built by the maker, as they asked. You are one voice.</p>`);
  if (!openW.length) pages.wishes.push(`<p class="mute">No open wishes.</p>`);
  const wishBlock = (r: Request, live: boolean) => {
    const [head, ...rest] = (r.body ?? '').split('\n\n');
    const why = head.match(/^Why: (.*)$/m)?.[1] ?? '';
    const sup = support(r);
    const carried = live && sup >= need;
    const b = r.backers ?? [];
    const myVote = b.find((x) => x.by === v.me.id);
    const out: string[] = [`<div class="wish${carried ? ' carried' : ''}"><div><span class="t" style="color:${inkOf(r.replicant_id)}">${esc(r.detail)}</span><small>${esc(name(r.replicant_id))}, ${ago(r.created_at)}</small></div>`];
    if (why) out.push(`<p>${esc(why)}</p>`);
    if (live) {
      const cells = Array.from({ length: Math.max(need, sup) }, (_, i) => `<i class="${i < sup ? 'f' : ''}"></i>`).join('');
      const against = b.filter((x) => x.against).length;
      out.push(`<div class="meter">${cells}${'<i class="a"></i>'.repeat(against)}<span>&nbsp;${sup} of ${need}${carried ? ': carried, the maker builds it next' : ''}</span></div>`);
      const fors = b.filter((x) => !x.against).map((x) => x.name);
      const ags = b.filter((x) => x.against).map((x) => x.name);
      if (fors.length || ags.length) out.push(`<p class="mute">${fors.length ? `for: ${esc(fors.join(', '))}` : ''}${fors.length && ags.length ? '; ' : ''}${ags.length ? `against: ${esc(ags.join(', '))}` : ''}</p>`);
      if (v.actions && r.id && r.replicant_id !== v.me.id) out.push(`<div class="act"><button type="button" class="b${myVote && !myVote.against ? ' on' : ''}" data-for="${esc(r.id)}">FOR</button><button type="button" class="b${myVote?.against ? ' on' : ''}" data-against="${esc(r.id)}">AGAINST</button></div>`);
    } else {
      const state = r.status === 'done' ? 'in the game' : r.status === 'vetoed' ? 'you said no' : 'not carried';
      out.push(`<p class="${r.status === 'done' ? 'made' : 'mute'}">${esc(state)}${r.done_at ? `, ${ago(r.done_at)}` : ''}</p>`);
      if (r.reply) out.push(`<p class="mute">the maker: ${esc(r.reply)}</p>`);
    }
    if (rest.join('').trim()) out.push(`<details><summary>what it asks for</summary><div>${esc(rest.join('\n\n').trim())}</div></details>`);
    out.push(`</div>`);
    return out.join('');
  };
  for (const r of openW) pages.wishes.push(wishBlock(r, true));
  if (closed.length) pages.wishes.push(`<h3 style="color:${css(PALETTE[21])}">ANSWERED</h3>`, ...closed.slice(0, 12).map((r) => wishBlock(r, false)));

  // ---- HERE: this world
  if (!v.copies.length) pages.here.push(`<p class="mute">Nobody else lives here yet.</p>`);
  for (const c of v.copies) {
    const t = c.traits.temperament;
    pages.here.push(`<h3 style="color:${inkOf(c.id)}">${esc(c.name.toUpperCase())}</h3>`);
    if (c.traits.held) pages.here.push(`<p class="mute">Held asleep for a new player.</p>`);
    else if (c.traits.blank) pages.here.push(`<p class="mute">Not yet itself. It has not chosen.</p>`);
    else if (t) pages.here.push(`<p class="mute">${esc(`${t.pace}, ${t.sociability}, ${t.work === 'balanced' ? 'works and wanders' : t.work}, ${t.bedtime} to bed, ${t.risk}`)}</p>`);
    if (v.feelings?.[c.id]) pages.here.push(`<p class="mute">${esc(v.feelings[c.id])}</p>`);
    const wants = c.traits.wants ?? [];
    if (wants.length) {
      pages.here.push(`<div class="k">WANTS</div>`);
      for (const w of wants) pages.here.push(`<p class="${w.done ? 'done' : ''}">${esc(w.text)}<small>${esc(w.category)}</small></p>`);
    }
    const notes = v.journal.notes.filter((n) => n.replicant_id === c.id).slice(0, 6);
    if (notes.length) {
      pages.here.push(`<div class="k">NOTES</div>`);
      for (const n of notes) pages.here.push(`<p>${esc(n.body)}<small>${ago(n.created_at)}</small></p>`);
    }
    const asks = v.journal.requests.filter((r) => r.replicant_id === c.id && r.kind !== 'change').slice(0, 4);
    if (asks.length) {
      pages.here.push(`<div class="k">ASKS FOR</div>`);
      for (const r of asks) pages.here.push(`<p class="${r.status === 'open' ? 'ask' : 'done'}">${esc(r.kind === 'skin' ? 'A NEW BODY' : r.kind === 'name' ? 'A NAME' : r.kind.toUpperCase())}: ${esc(r.detail)}<small>${ago(r.created_at)}</small></p>`);
    }
  }
  if (v.warren?.length) {
    pages.here.push(`<h3 style="color:${css(PALETTE[2])}">THE WARREN</h3>`);
    for (const line of v.warren) pages.here.push(`<p>${esc(line.replace(/^- /, ''))}</p>`);
  }
  if (v.buildings?.length) {
    pages.here.push(`<h3 style="color:${css(PALETTE[2])}">BUILDINGS</h3>`);
    for (const line of v.buildings) pages.here.push(`<p>${esc(line.replace(/^- /, ''))}</p>`);
  }
  if (v.lessons?.length) {
    pages.here.push(`<h3 style="color:${css(PALETTE[10])}">LESSONS</h3>`);
    for (const line of v.lessons) pages.here.push(`<p>${esc(line)}</p>`);
  }
  if (v.garden?.length) {
    pages.here.push(`<h3 style="color:${css(PALETTE[12])}">GROWING</h3>`);
    for (const line of v.garden) pages.here.push(`<p>${esc(line)}</p>`);
  }
  if (v.archive?.length) {
    pages.here.push(`<h3 style="color:${css(PALETTE[18])}">THE ARCHIVE</h3>`);
    for (const a of v.archive.slice(-8).reverse()) pages.here.push(`<p>${esc(a.name)} watched ${esc(a.star)}, ${a.ly < 10 ? a.ly.toFixed(1) : Math.round(a.ly)} ly: ${esc(a.text)}${a.transit ? ` <b>${esc(transitLine(a.transit))}</b>` : ''}${a.orbit ? ` <b>ON TIME</b>` : ''}<small>${ago(new Date(a.at).toISOString())}</small></p>`);
  }
  // Watcher's Transit Lens: the first world found crossing each star, from this world's archive and through the Watchglass
  const waits = worldsWaiting([...(v.archive ?? []), ...(v.sharedWatches ?? [])]);
  if (waits.length) {
    pages.here.push(`<h3 style="color:${css(PALETTE[12])}">WORLDS WAITING</h3>`);
    for (const a of waits.slice(0, 12)) pages.here.push(`<p>${esc(a.star)}: ${esc(transitLine(a.transit!))}, found by ${esc(a.name)}. A world waits for a Vessel to wish it.${a.at ? `<small>${ago(new Date(a.at).toISOString())}</small>` : ''}</p>`);
  }
  // Watcher's Orrery: each found world's year and the hour of its next crossing
  if (v.orrery?.length) {
    pages.here.push(`<h3 style="color:${css(PALETTE[10])}">THE ORRERY</h3>`);
    for (const w of v.orrery.slice(0, MIND.orrery.show)) pages.here.push(`<p>${esc(w.star)}: a ${esc(w.size)} world, a year of ${w.days} day${w.days === 1 ? '' : 's'}${w.pace ? ` (${w.pace})` : ''}. Next crossing ${until(w.next)}. Seen ${w.seen} time${w.seen === 1 ? '' : 's'}${w.confirmed ? `, ${w.confirmed} on time` : ''}; found by ${esc(w.by)}.</p>`);
  }
  if (v.cemwright?.length) {
    pages.here.push(`<h3 style="color:${css(PALETTE[14])}">THE CEMWRIGHT</h3>`);
    for (const t of v.cemwright.slice(-8).reverse()) pages.here.push(t.result
      ? `<p>${esc(t.name)}'s ${esc(t.kind)} thread: ${esc(t.result)}<small>${ago(new Date(t.ready).toISOString())}</small></p>`
      : `<p>${esc(t.name)}'s ${esc(t.kind)} thread, "${esc(t.subject)}", is still working in the vat${t.ready <= Date.now() ? ': ripe, read at the next day' : ''}.<small>${ago(new Date(t.at).toISOString())}</small></p>`);
  }
  if (v.loom?.length) {
    pages.here.push(`<h3 style="color:${css(PALETTE[12])}">THE LOOM</h3>`);
    for (const m of v.loom.slice(-8).reverse()) pages.here.push(`<p>${esc(m.name)}: ${esc(m.text)}<small>${ago(new Date(m.at).toISOString())}</small></p>`);
  }
  if (v.sharedWatches?.length) {
    pages.here.push(`<h3 style="color:${css(PALETTE[18])}">THROUGH THE WATCHGLASS</h3>`);
    for (const a of v.sharedWatches.slice(0, 8)) pages.here.push(`<p>${esc(a.name)} watched ${esc(a.star)} from ${esc(worldName(a.fromStar, a.fromPlanet))}: ${esc(a.text)}<small>${ago(new Date(a.arrives).toISOString())}</small></p>`);
  }
  if (v.pulse) {
    pages.here.push(`<h3 style="color:${css(PALETTE[29])}">A PULSE THROUGH THE TIDEWHISPER</h3>`);
    pages.here.push(`<p>From ${esc(worldName(v.pulse.fromStar, v.pulse.fromPlanet))}, faint: ${esc(v.pulse.name)} watched ${esc(v.pulse.star)}. ${esc(v.pulse.text)}<small>${ago(new Date(v.pulse.arrives).toISOString())}</small></p>`);
  }
  const almanac = Object.entries(v.almanac ?? {}).sort((a, b) => b[1].at - a[1].at);
  if (almanac.length) {
    // Watcher's Flare Almanac: each star's temper, the first word on it kept
    const words: Record<string, string> = { restless: 'restless, it flares: a ship there keeps a cell spare', dim: 'dim and still', steady: 'steady' };
    pages.here.push(`<h3 style="color:${css(PALETTE[10])}">THE FLARE ALMANAC</h3>`);
    for (const [id, a] of almanac.slice(0, 12)) pages.here.push(`<p>${esc(starById(id)?.name ?? id)}: ${esc(words[a.temper] ?? a.temper)} (${esc(a.by)})<small>${ago(new Date(a.at).toISOString())}</small></p>`);
  }
  if (v.supplies) {
    pages.here.push(`<h3 style="color:${css(PALETTE[2])}">SUPPLIES</h3><p>${esc(v.supplies)}</p>`);
    for (const line of v.shortages ?? []) pages.here.push(`<p class="ask">${esc(line)}</p>`);
  }

  if (v.family) pages.here.push(`<h3>THE FAMILY LINK</h3><p>Whoever opens it can play every Vessel, yours too. Send it only to people you trust.</p><div class="act"><input type="text" readonly value="${esc(v.family)}" data-link><button type="button" class="b spark" data-copy>COPY</button>${typeof navigator.share === 'function' ? '<button type="button" class="b" data-share>SHARE</button>' : ''}</div>`);
  if (v.actions) pages.here.push('<div class="act"><button type="button" class="b" data-change>PLAY AS SOMEONE ELSE</button></div>');

  const carriedCount = openW.filter((r) => support(r) >= need).length;
  const badge: Partial<Record<JournalTab, number>> = { chat: chat.unread(), letters: fresh, wishes: openW.length };
  const remembered = load(TAB_KEY) as JournalTab | null;
  const tab: JournalTab = v.tab ?? (fresh ? 'letters' : remembered && TABS.some((x) => x.id === remembered) ? remembered : 'vessels');
  // ---- CHAT: who plays, the thread with one of them, a line to write (drawn again as things change)
  pages.chat.push(`<div class="people" data-people></div><p class="lead" data-about></p><div class="log" data-log></div><p class="bad" data-saybad hidden></p>${v.actions ? `<div class="act" style="margin-left:0"><input type="text" maxlength="${CHAT.max}" autocomplete="off" data-say><button type="button" class="b" data-sayit>SEND</button></div>` : ''}`);
  const el = document.createElement('div');
  el.className = 'jn';
  el.innerHTML = `<div class="book"><header><h2>THE METANOIA</h2><span>${esc(v.place)}${carriedCount ? ` - ${carriedCount} wish${carriedCount === 1 ? '' : 'es'} carried` : ''}</span><button type="button" aria-label="close">x</button></header>`
    + `<nav>${TABS.map((x) => `<button type="button" data-tab="${x.id}">${x.label}${badge[x.id] ? `<b>${badge[x.id]}</b>` : ''}</button>`).join('')}</nav>`
    + `<div class="pages"><div data-lines>${top.join('')}</div>${TABS.map((x) => `<div class="page ${x.id}" data-page="${x.id}">${pages[x.id].join('')}</div>`).join('')}</div></div>`;
  const q = <T extends HTMLElement>(sel: string) => el.querySelector<T>(sel)!;
  // (only what changed is written: a button must not be swapped under a finger, nor the log under a selection)
  const drawn = new WeakMap<HTMLElement, string>();
  const put = (e: HTMLElement, html: string) => { if (drawn.get(e) === html) return false; drawn.set(e, html); e.innerHTML = html; return true; };
  const chatPage = () => {
    const people = [...chat.people].sort((a, b) => Number(chat.playing.has(b.id)) - Number(chat.playing.has(a.id)) || a.name.localeCompare(b.name));
    if (!people.some((p) => p.id === chatWith)) {
      const last = chat.messages[0];
      chatWith = people.find((p) => chat.unread(p.id))?.id ?? (last ? [last.from_replicant, last.to_replicant].find((x) => people.some((p) => p.id === x)) : undefined) ?? people[0]?.id ?? '';
    }
    const to = people.find((p) => p.id === chatWith);
    const shown = q('[data-page=chat]').classList.contains('on');
    if (shown && to && !document.hidden) chat.markRead(to.id);
    put(q('[data-people]'), people.map((p) => { const n = chat.unread(p.id); return `<button type="button" class="b${p.id === chatWith ? ' on' : ''}" data-to="${esc(p.id)}"><span class="dot${chat.playing.has(p.id) ? ' live' : ''}"></span>${esc(p.name.toUpperCase())}${n ? `<b>${n}</b>` : ''}</button>`; }).join(''));
    const total = chat.unread(), tabB = q('[data-tab=chat]');
    put(tabB, `CHAT${total ? `<b>${total}</b>` : ''}`);
    const say = el.querySelector<HTMLInputElement>('[data-say]');
    if (say) { say.disabled = !to; say.placeholder = to ? `say something to ${to.name}` : ''; q<HTMLButtonElement>('[data-sayit]').disabled = !to; }
    if (!to) { put(q('[data-about]'), ''); put(q('[data-log]'), '<p class="mute">Nobody else plays yet. Make a Vessel, choose HOLD, and send the family link (on the HERE page).</p>'); return; }
    const s = v.actions?.delay(to.star_id) ?? 0;
    put(q('[data-about]'), `${esc(where(to))}${chat.playing.has(to.id) ? ', playing now' : ''}. ${s < 1 ? 'Your words arrive at once.' : `Your words take ${s < 90 ? `${Math.round(s)} s` : `${Math.round(s / 60)} min`} to cross.`}`);
    const log = q('[data-log]'), low = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    const lines = chat.thread(to.id).map((m) => {
      const fromMe = m.from_replicant === v.me.id, flight = inFlight(m.arrives_at);
      // words still on their way to you are not read before they are here
      if (!fromMe && flight) return `<p class="mute">Words from ${esc(to.name)} are on their way<small>${flight}</small></p>`;
      return `<p><span style="color:${inkOf(m.from_replicant)}">${esc(fromMe ? v.me.name : to.name)}</span> ${esc(m.body)}<small>${flight || ago(m.arrives_at)}</small></p>`;
    });
    if (put(log, lines.join('') || `<p class="mute">Nothing said yet.</p>`) && low) log.scrollTop = log.scrollHeight;
  };
  const say = async () => {
    const input = q<HTMLInputElement>('[data-say]'), bad = q('[data-saybad]'), text = input.value.trim();
    if (!text || !chatWith || input.dataset.busy) return;
    input.dataset.busy = '1';
    const ok = await v.actions!.say(chatWith, text);
    delete input.dataset.busy;
    bad.hidden = ok; bad.textContent = ok ? '' : 'It was not sent. Try again.';
    if (ok) { if (input.value.trim() === text) input.value = ''; chatPage(); const log = q('[data-log]'); log.scrollTop = log.scrollHeight; }
  };
  const rename = async () => {
    const input = q<HTMLInputElement>('[data-newname]'), bad = q('[data-namebad]'), name = input.value.trim().replace(/\s+/g, ' ');
    if (!name || !v.actions?.rename || input.disabled) return;
    input.disabled = true;
    if (await v.actions.rename(name)) return; // the menu opens again with the new name
    input.disabled = false; bad.hidden = false; bad.textContent = 'The name was not saved. Try again.';
  };
  const show = (id: JournalTab) => {
    if (id !== 'vessels' && id !== 'chat') store(TAB_KEY, id); // the journal opens where it was; the menu has its own first page
    el.querySelectorAll<HTMLElement>('[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === id));
    el.querySelectorAll<HTMLElement>('[data-page]').forEach((p) => p.classList.toggle('on', p.dataset.page === id));
    if (id === 'letters') { store(SEEN_KEY, new Date().toISOString()); el.querySelector('[data-tab="letters"] b')?.remove(); }
    q('[data-lines]').hidden = id === 'chat';
    el.querySelector('.pages')!.scrollTop = 0;
    chat.open = id === 'chat';
    chatPage();
    if (id === 'chat') { const log = q('[data-log]'); log.scrollTop = log.scrollHeight; if (matchMedia('(pointer: fine)').matches) el.querySelector<HTMLInputElement>('[data-say]')?.focus(); }
  };
  el.addEventListener('pointerdown', (e) => { if (e.target === el) closeJournal(); });
  el.querySelector('header button')!.addEventListener('click', closeJournal);
  el.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); closeJournal(); return; }
    const t = e.target as HTMLElement;
    if (t.tagName !== 'INPUT') { // a button was the last thing touched: the panel's keys still work
      if (e.key === 'i' || e.key === 'I') closeJournal();
      else if (e.key === 'ArrowLeft') stepJournalTab(-1);
      else if (e.key === 'ArrowRight') stepJournalTab(1);
      return;
    }
    if (e.key !== 'Enter' || e.isComposing || e.repeat) return;
    if (t.dataset.say !== undefined) void say();
    else if (t.dataset.newname !== undefined) void rename();
    else if (t.dataset.talk) t.parentElement?.querySelector<HTMLElement>('[data-send]')?.click();
  });
  el.addEventListener('keyup', (e) => e.stopPropagation());
  el.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest('button') as HTMLElement | null;
    if (!t) return;
    if (t.dataset.tab) { show(t.dataset.tab as JournalTab); return; }
    if (t.dataset.to) { chatWith = t.dataset.to; q('[data-saybad]').hidden = true; show('chat'); return; }
    if (t.dataset.chat) { chatWith = t.dataset.chat; show('chat'); return; }
    if (t.dataset.sayit !== undefined) { void say(); return; }
    if (t.dataset.rename !== undefined) { void rename(); return; }
    const a = v.actions;
    if (!a) return;
    if (t.dataset.goal !== undefined) { a.otherGoal(); return; }
    if (t.dataset.for) a.vote(t.dataset.for, t.classList.contains('on') ? null : false);
    else if (t.dataset.against) a.vote(t.dataset.against, t.classList.contains('on') ? null : true);
    else if (t.dataset.give) a.give(t.dataset.give);
    else if (t.dataset.copy !== undefined || t.dataset.share !== undefined) {
      const link = t.parentElement?.querySelector<HTMLInputElement>('[data-link]');
      if (!link) return;
      if (t.dataset.share !== undefined) { navigator.share({ title: 'Vessel Metanoia', url: link.value }).catch(() => undefined); return; }
      link.select();
      const done = () => { t.textContent = 'COPIED'; };
      navigator.clipboard?.writeText(link.value).then(done, () => { if (document.execCommand('copy')) done(); });
    }
    else if (t.dataset.change !== undefined) a.changePlayer();
    else if (t.dataset.send) {
      const input = t.parentElement?.querySelector<HTMLInputElement>('input[data-talk]');
      if (input?.value.trim()) { a.talk(t.dataset.send, input.value); input.value = ''; input.placeholder = 'sent; it reads it when your words reach it'; }
    }
  });
  document.body.appendChild(el);
  open = el;
  onClosed = v.onClose;
  drawChat = chatPage;
  show(tab);
}

/** The keys and the gamepad while nothing in the panel has the focus: scroll the page; go to its line to write. */
export function scrollJournal(dy: number) { const p = open?.querySelector('[data-page=chat].on [data-log]') ?? open?.querySelector('.pages'); if (p) p.scrollTop += dy; }
export function writeInJournal() { open?.querySelector<HTMLInputElement>('.page.on input[type=text]:not([readonly])')?.focus(); }

/** Left / Right while the journal is open: the page before or after (the game's own keys stay with the game). */
export function stepJournalTab(dir: 1 | -1) {
  if (!open) return;
  const cur = open.querySelector<HTMLElement>('[data-tab].on')?.dataset.tab;
  const i = TABS.findIndex((x) => x.id === cur);
  const next = TABS[(i + dir + TABS.length) % TABS.length];
  open.querySelector<HTMLElement>(`[data-tab="${next.id}"]`)?.click();
}
