// Turns a sprite a Vessel drew in a wish (propose_change sprite; src/data/mind.json art.sprite) into a sprite source
// for tools/gen-sprites.mjs. The wish body holds it after "Sprite (<what>):": rows of characters, '.' empty, 0-9 and
// a-v the Endesga 32 palette's colors 0..31, A B C the world's accent (a0 a1 a2), F G a Vessel's feature (f0 f1), a
// blank line between frames. The maker uses it as drawn: rows shorter than 16 are padded, missing rows added below.
// Usage: node tools/wish-sprite.mjs <body.txt | -> <name> [--doc "what it is"]   (writes tools/sprites/<name>.json)
import fs from 'node:fs';

const [src, name] = process.argv.slice(2);
const docAt = process.argv.indexOf('--doc');
if (!src || !name || !/^[a-z][a-z0-9]*$/.test(name)) {
  console.error('usage: node tools/wish-sprite.mjs <body.txt | -> <name> [--doc "..."]   (name: lowercase letters and digits)');
  process.exit(1);
}
const body = fs.readFileSync(src === '-' ? 0 : src, 'utf8').replace(/\r/g, '');
const m = /Sprite \(([^)]*)\):\n([\s\S]*)$/.exec(body);
const what = m ? m[1] : name;
const text = (m ? m[2] : body).trim();
const CHARS = '0123456789abcdefghijklmnopqrstuv';
const ROLES = { A: 'a0', B: 'a1', C: 'a2', F: 'f0', G: 'f1' };
const used = new Set();
const frames = text.split(/\n\s*\n/).slice(0, 4).map((f) => {
  const rows = f.split('\n').map((r) => r.trim()).filter(Boolean).slice(0, 16).map((r) => r.slice(0, 16).padEnd(16, '.'));
  while (rows.length < 16) rows.push('.'.repeat(16));
  for (const r of rows) for (const c of r) {
    if (c === '.') continue;
    if (!CHARS.includes(c) && !ROLES[c]) throw new Error(`"${c}" is not a sprite color`);
    used.add(c);
  }
  return rows;
});
const legend = { '.': null };
for (const c of [...used].sort()) legend[c] = ROLES[c] ?? CHARS.indexOf(c);
const out = {
  _doc: docAt > 0 ? process.argv[docAt + 1] : `Drawn by a Vessel in its wish: ${what}.`,
  size: [16, 16],
  tinted: Object.values(legend).some((v) => typeof v === 'string' && v.startsWith('a')),
  legend,
  ...(Object.values(legend).some((v) => typeof v === 'string' && v.startsWith('f')) ? { featured: true } : {}),
  animations: frames.length > 1 ? { idle: { frames: frames.map((_, i) => i), fps: 6 } } : {},
  frames,
};
const dest = new URL(`./sprites/${name}.json`, import.meta.url);
fs.writeFileSync(dest, JSON.stringify(out, null, 1) + '\n');
console.log(`wrote tools/sprites/${name}.json: ${frames.length} frame(s), colors ${Object.keys(legend).filter((k) => k !== '.').join(' ')}`);
