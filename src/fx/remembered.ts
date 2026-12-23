// How a memory looks (src/data/memory.json look): a gold wash over the world and a wide, soft gold edge that breathes.
import Phaser from 'phaser';
import MEMORY from '../data/memory.json';
import { PALETTE } from '../core/data';
import { onScreenSize } from '../core/viewport';
import { makeSoftEdge } from './textures';

export function rememberedLook(scene: Phaser.Scene, depth: number) {
  const L = MEMORY.look;
  const wash = scene.add.rectangle(0, 0, 1, 1, parseInt(L.wash, 16)).setOrigin(0).setScrollFactor(0).setDepth(depth).setBlendMode(Phaser.BlendModes.MULTIPLY);
  let edge: Phaser.GameObjects.Image | undefined;
  onScreenSize(scene, (w, h) => {
    wash.setSize(w, h);
    const key = `remembered.${w}x${h}`, old = edge?.texture.key;
    if (key === old) return;
    makeSoftEdge(scene, key, w, h, PALETTE[L.edge], L.from, L.edgeAlpha);
    if (edge) edge.setTexture(key); else edge = scene.add.image(0, 0, key).setOrigin(0).setScrollFactor(0).setDepth(depth + 1);
    if (old) scene.textures.remove(old);
  });
  scene.tweens.add({ targets: edge, alpha: { from: 1, to: 1 - L.breathe }, duration: L.breatheMs, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
}
