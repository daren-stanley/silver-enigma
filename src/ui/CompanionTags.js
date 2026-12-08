import * as THREE from 'three';

/**
 * Floating tags above companions so you can tell them apart: a number when
 * more than one is in the room (it matches the wrist picker and the Room
 * tab), and a bobbing yellow ▼ over the selected one — the one the
 * controls act on.
 */
export class CompanionTags {
  constructor(scene, companions) {
    this.companions = companions;
    this.group = new THREE.Group();
    this.group.name = 'companion-tags';
    scene.add(this.group);
    this.sprites = new Map(); // companion -> { sprite, key }
    this.box = new THREE.Box3();
    this.time = 0;
  }

  _texture(text, selected) {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 10;
    ctx.strokeStyle = 'rgba(11,16,32,0.85)';
    ctx.fillStyle = selected ? '#fde047' : '#e2e8f0';
    if (text) {
      ctx.font = '700 96px system-ui, sans-serif';
      ctx.strokeText(text, 128, 80);
      ctx.fillText(text, 128, 80);
    }
    if (selected) {
      ctx.beginPath();
      ctx.moveTo(78, 150); ctx.lineTo(178, 150); ctx.lineTo(128, 230); ctx.closePath();
      ctx.stroke();
      ctx.fill();
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  }

  update(delta) {
    this.time += delta;
    const items = this.companions.items;
    const many = items.length > 1;
    for (const [companion, tag] of this.sprites) {
      if (!items.includes(companion)) { this._drop(companion, tag); }
    }
    items.forEach((companion, i) => {
      const selected = companion === this.companions.selected;
      const key = `${many ? i + 1 : ''}|${selected}`;
      let tag = this.sprites.get(companion);
      if (tag && tag.key !== key) { this._drop(companion, tag); tag = null; }
      if ((!many && !selected) || companion.hidden) { if (tag) this._drop(companion, tag); return; }
      if (!tag) {
        const material = new THREE.SpriteMaterial({ map: this._texture(many ? `${i + 1}` : '', selected), depthTest: false, transparent: true });
        const sprite = new THREE.Sprite(material);
        sprite.renderOrder = 998;
        sprite.scale.setScalar(0.22);
        this.group.add(sprite);
        tag = { sprite, key };
        this.sprites.set(companion, tag);
      }
      // Just above the head: the top of the companion's hit box.
      const proxy = companion.hitProxy;
      const top = proxy.position.y + proxy.scale.y / 2;
      tag.sprite.position.set(proxy.position.x, top + 0.2 + (selected ? Math.sin(this.time * 3) * 0.025 : 0), proxy.position.z);
      companion.root.localToWorld(tag.sprite.position);
    });
  }

  _drop(companion, tag) {
    this.group.remove(tag.sprite);
    tag.sprite.material.map.dispose();
    tag.sprite.material.dispose();
    this.sprites.delete(companion);
  }
}
