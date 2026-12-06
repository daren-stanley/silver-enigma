import * as THREE from 'three';

/**
 * Small portraits of companion packages for the character bar: each package
 * is built once off-screen, standing, and rendered to an image. One shared
 * renderer, created on first use.
 */
export class Thumbnails {
  constructor(library, { width = 160, height = 200 } = {}) {
    this.library = library;
    this.width = width;
    this.height = height;
    this.cache = new Map(); // package id -> data URL
  }

  _setup() {
    if (this.renderer) return;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    this.renderer.setSize(this.width, this.height, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.scene = new THREE.Scene();
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x556070, 2));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(1, 3, 2);
    this.scene.add(sun);
    this.camera = new THREE.PerspectiveCamera(30, this.width / this.height, 0.01, 50);
  }

  /** Data URL of a package's portrait ('' if it can't be drawn). */
  get(id) {
    if (this.cache.has(id)) return this.cache.get(id);
    let url = '';
    let companion = null;
    try {
      this._setup();
      companion = this.library.create(id, { pose: 'stand' });
      companion.lookAtUser = false;
      companion.breathing = false;
      companion.update(0);
      this.scene.add(companion.root);
      companion.root.updateMatrixWorld(true);
      const box = new THREE.Box3();
      companion.root.traverse(node => { if ((node.isMesh || node.isLine) && node.visible && node !== companion.hitProxy && node !== companion.ring) box.expandByObject(node, true); });
      if (box.isEmpty()) box.setFromCenterAndSize(new THREE.Vector3(0, 0.9, 0), new THREE.Vector3(0.6, 1.8, 0.4));
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      const fov = THREE.MathUtils.degToRad(this.camera.fov);
      const distance = (Math.max(size.y, size.x * this.height / this.width) / 2) / Math.tan(fov / 2) * 1.15;
      this.camera.position.set(center.x, center.y + size.y * 0.05, center.z + distance);
      this.camera.lookAt(center);
      this.renderer.render(this.scene, this.camera);
      url = this.renderer.domElement.toDataURL('image/png');
    } catch (error) {
      console.warn(`[thumbnails] ${id}:`, error);
    } finally {
      if (companion) {
        this.scene.remove(companion.root);
        companion.dispose();
      }
    }
    this.cache.set(id, url);
    return url;
  }

  forget(id) { this.cache.delete(id); }
}
