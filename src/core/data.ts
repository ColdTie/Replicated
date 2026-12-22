// Typed access to the JSON content under src/data.
import paletteJson from '../data/palette.json';
import planetsJson from '../data/planets.json';
import playerJson from '../data/player.json';
import enemiesJson from '../data/enemies.json';
import itemsJson from '../data/items.json';
import structuresJson from '../data/structures.json';
import backendJson from '../data/backend.json';
import dayJson from '../data/daycycle.json';
import villageJson from '../data/village.json';
import beaconJson from '../data/beacon.json';
import mindJson from '../data/mind.json';
import warrenJson from '../data/warren.json';
import suppliesJson from '../data/supplies.json';
import needsJson from '../data/needs.json';
import buildingsJson from '../data/buildings.json';
import mannyJson from '../data/manny.json';
import threatsJson from '../data/threats.json';
import landmarksJson from '../data/landmarks.json';

export interface PlanetDef {
  id: string;
  name: string;
  subtitle: string;
  star: string;
  planetIndex: number;
  seed: number;
  accent: [number, number, number];
  ground?: [number, number, number];
  ambient: string;
  sky: string[];
  size: [number, number];
  islandRadius: number;
  rockThreshold: number;
  /** ruins the world once had: none are built now, their old placement still draws its numbers (planetGen) */
  ruins: number;
  resourceNodes: number;
  enemies: Record<string, number>;
  decorDensity: number;
  sporeRate: number;
  trees: number;
  towers: number;
  intro: 'scan' | 'land';
  /** multiplies the day cycle's light and sky (hex; a red dwarf's day); the night keeps a share of it (light.json nightSun) */
  sunTint?: string;
  /** surface gravity in Earth g (1 when missing) */
  gravity?: number;
  dayCycle?: boolean;
  ponds?: number;
  flowers?: number;
  wildlife?: { grazers: number; birds: number; butterflies: number };
  weather?: boolean;
  /** Polar caps seen from orbit: size 0..1 of the way from equator to pole, colors = [edge, core] palette indexes. Missing = none. */
  poles?: { size: number; colors: [number, number] };
  /** A beacon world: the plaza, the monolith and its keeper are placed on it (set by planetFor) */
  beacon?: boolean;
  /** Its creatures never attack: they flee from you (planets.json; Earth) */
  shy?: boolean;
  /** Fields of wild Cems on the salt (planets.json; the Cems' world, src/entities/WildCems.ts) */
  wildCems?: { fields: number; perField: [number, number]; blooms: number };
  /** a night aurora (Vigil's Murrowfell): palette color and its strength at full night (src/fx/Environment.ts) */
  aurora?: { color: number; alpha: number };
  /** materials this world has no nodes of (planets.json; the homeworld gave its copper and quartz to the founding) */
  lacks?: string[];
}

/** bold: a world's threat (threats.json), which comes at you on a shy world too; night: it sleeps by day */
type Threatening = { bold?: boolean; night?: boolean; drops: { ember: number; own?: number } };
export type SkitterDef = (typeof enemiesJson)['skitter'] & Threatening;
export type HopperDef = (typeof enemiesJson)['hopper'] & Threatening;
export type SpitterDef = (typeof enemiesJson)['spitter'] & Threatening;
export type EnemyDef = SkitterDef | HopperDef | SpitterDef;

export const PALETTE: number[] = paletteJson.colors.map((h) => parseInt(h, 16));
export const PLANETS = planetsJson.planets as unknown as PlanetDef[];
export const PLAYER = playerJson;
export const ENEMIES = enemiesJson as unknown as Record<string, EnemyDef>;
/** Tiles around the town where no creature goes after you (enemies.json townSafe). */
export const TOWN_SAFE_TILES = (enemiesJson as unknown as { townSafe: number }).townSafe;
export const THREATS = threatsJson;
export interface Threat { kind: 'creatures' | 'night' | 'storm'; enemies?: Record<string, number>; name?: string; color?: number }
/** The one threat of a hand-made world (threats.json), if it has one. */
export const threatOf = (id: string) => (threatsJson.worlds as Record<string, Threat>)[id] as Threat | undefined;
export const LANDMARKS = landmarksJson;
export interface LandmarkDef { kind: 'chimes' | 'mirror' | 'vent' | 'moth' | 'dowse'; say: string; gives: number; perDay: number; notes?: number; everyMs?: number; ember?: number; n?: number; lanterns?: number; farPx?: number[]; digPx?: number; extra?: Record<string, number> }
/** The landmark of a hand-made world (landmarks.json), if it has one. */
export const landmarkOf = (id: string) => (landmarksJson.worlds as Record<string, LandmarkDef>)[id] as LandmarkDef | undefined;
export const ITEMS = itemsJson;
export const STRUCTURES = structuresJson;
export const BACKEND = backendJson;
export const DAYCYCLE = dayJson;
export const VILLAGE = villageJson;
export const WARREN = warrenJson;
export const SUPPLIES = suppliesJson;
export const NEEDS = needsJson;
export const BUILDINGS = buildingsJson;
export const BEACON = beaconJson;
export const MIND = mindJson;
export const MANNY = mannyJson;
export type GuardianDef = (typeof beaconJson)['guardian'];

export const hex = (s: string) => parseInt(s, 16);

/** A material in capitals for the menus ("WINDGLASS", "TIDAL LIGNIN"). */
export const materialName = (m: string) => ((SUPPLIES.signature.names as Record<string, string>)[m] ?? m).toUpperCase();
/** The hand-made world that makes a material ("GLASSWIND"), or "ANOTHER WORLD". */
export function madeAt(m: string) {
  const id = Object.entries(SUPPLIES.signature.byWorld as Record<string, string>).find(([w, x]) => x === m && PLANETS.some((p) => p.id === w))?.[0];
  return PLANETS.find((p) => p.id === id)?.name ?? 'ANOTHER WORLD';
}
