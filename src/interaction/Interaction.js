import * as THREE from 'three';

const MAX_COMPANIONS = 6;
const SEAT_MIN = 0.25;   // metres: surfaces in this band count as seats
const SEAT_MAX = 0.85;
const FLOOR_SNAP = 0.12;
const LIMB_REACH = 0.14;     // metres from the controller to a joint to grab it directly
const LIMB_RAY_REACH = 0.1;  // metres from the ray hit to a joint to grab it from afar
const SHOW_JOINTS = 0.5;     // metres: joint dots show when a controller is this close to a body

/**
 * Turns controller input into companion actions.
 *
 *   Trigger / pinch   aim at a surface: move the selected companion there
 *                     aim at a companion: select it (again: next pose)
 *   Grip (hold)       near a joint (or aiming at one): move it like you'd move a
 *                     person — hand/foot (the arm/leg follows; turn the
 *                     controller to turn the hand), elbow, knee, head, chest.
 *                     It stays where you let go until the pose changes;
 *                     "Save pose" in the Poses menu keeps it for every companion.
 *                     Anywhere else on a companion: carry it;
 *                     thumbstick up/down pushes/pulls, left/right turns it
 *   Thumbstick L/R    turn the selected companion
 *   A / B             next / previous pose (right controller)
 *   X                 add another companion (left controller)
 *   Y                 swap the selected companion's package (left controller)
 *   Left stick click  show / hide the wrist panel
 *   Right stick click turn the selected companion to face you
 */
export class Interaction {
  constructor({ runtime, input, companions, library, hud, report, poses }) {
    this.runtime = runtime;
    this.customPoses = poses;
    this.input = input;
    this.companions = companions;
    this.library = library;
    this.hud = hud;
    this.report = report;
    this.grabs = new Map(); // hand -> grab state
    this._dirty = false;
    this._sinceSave = 0;

    input.raycastTargets = () => companions.hitTargets();
    this._buildJointMarkers();
    input.on('press', (hand, button) => this.press(hand, button));
    input.on('release', (hand, button) => this.release(hand, button));
  }

  press(hand, button) {
    if (hand.ui) {
      // The ray is on a menu: the trigger clicks it; nothing else goes through.
      if (button === 'trigger') hand.ui.panel.click(hand.ui.id);
      return;
    }
    const left = hand.handedness === 'left';
    switch (button) {
      case 'trigger': return this.trigger(hand);
      case 'grip': return this.startGrab(hand);
      case 'primary': return left ? this.addCompanion() : this.cyclePose(1);
      case 'secondary': return left ? this.swapCompanion() : this.cyclePose(-1);
      case 'stick': return left ? this.hud?.toggle() : this.faceMe();
    }
  }

  release(hand, button) {
    if (button === 'grip') this.endGrab(hand);
  }

  // -------------------------------------------------------------- actions --
  trigger(hand) {
    const selected = this.companions.selected;
    if (hand.companion) {
      if (hand.companion !== selected) {
        this.companions.select(hand.companion);
        return this.report(`Selected ${hand.companion.name}. Trigger again to change pose.`);
      }
      return this.cyclePose(1);
    }
    if (!hand.surface) return this.report('Nothing to place on. Aim at the floor, sofa or a table.');
    if (!hand.surface.horizontal) return this.report('That surface is too steep. Aim at a floor, seat or table.');
    this.placeAt(hand.surface.point);
  }

  placeAt(point, companion = this.companions.selected) {
    if (!companion) {
      if (this.companions.items.length >= MAX_COMPANIONS) return;
      companion = this.companions.add(this._nextPackageId());
    }
    companion.root.position.copy(point);
    if (companion.root.position.y < FLOOR_SNAP) companion.root.position.y = 0;
    companion.faceTowards(this.runtime.getViewerPosition());
    const where = this._settle(companion);
    this.companions.changed('place');
    this.report(`${companion.name} placed ${where} — ${companion.poseLabel}.`);
    return companion;
  }

  addCompanion() {
    if (this.companions.items.length >= MAX_COMPANIONS) return this.report(`That's the maximum of ${MAX_COMPANIONS} companions.`);
    const viewer = this.runtime.getViewerPosition().clone();
    const forward = this.runtime.getViewerForward();
    const side = new THREE.Vector3(-forward.z, 0, forward.x).multiplyScalar((this.companions.items.length % 3 - 1) * 0.7);
    const position = viewer.addScaledVector(forward, 1.6).add(side).setY(0);
    const companion = this.companions.add(this._nextPackageId(), { position: position.toArray() });
    companion.faceTowards(this.runtime.getViewerPosition());
    this._settle(companion);
    this.companions.changed('add');
    this.report(`Added ${companion.name}. Aim and pull the trigger to place them.`);
    return companion;
  }

  swapCompanion() {
    const current = this.companions.selected;
    if (!current) return this.report('Select a companion first.');
    if (this.library.packages.length < 2) return this.report('Only one companion package is installed.');
    const next = this.companions.swap(current);
    this.report(`Swapped to ${next.name}.`);
  }

  removeCompanion() {
    const current = this.companions.selected;
    if (!current) return;
    this.companions.remove(current);
    this.report(`Removed ${current.name}.`);
  }

  cyclePose(step) {
    const companion = this.companions.selected;
    if (!companion) return this.report('Place or select a companion first.');
    companion.cyclePose(step);
    this.companions.changed('pose');
    this.report(`${companion.name}: ${companion.poseLabel}`);
  }

  setPose(key) {
    const companion = this.companions.selected;
    if (!companion) return;
    companion.setPose(key);
    this.companions.changed('pose');
    this.report(`${companion.name}: ${companion.poseLabel}`);
  }

  /** Keep the selected companion's current pose (moved joints included) for every companion. */
  savePose() {
    const companion = this.companions.selected;
    if (!companion) return this.report('Select a companion first.');
    if (!this.customPoses) return;
    const key = this.customPoses.add(companion.capturePose());
    companion.setPose(key, true);
    this.companions.changed('pose');
    this.report(`Saved "${companion.poseLabel}". Every companion can use it (Poses menu, A/B).`);
    return key;
  }

  deletePose(key = this.companions.selected?.poseKey) {
    if (!this.customPoses?.has(key)) return;
    const label = this.customPoses.poses[key].label;
    this.customPoses.remove(key);
    for (const companion of this.companions.items) if (companion.poseKey === key) companion.setPose(companion.poseOrder[0]);
    this.companions.changed('pose');
    this.report(`Deleted "${label}".`);
  }

  setAccessory(slot, id) {
    const companion = this.companions.selected;
    if (!companion) return;
    this.companions.equip(companion, slot, id);
    const item = id && this.companions.accessories.get(id);
    this.report(item ? `${companion.name}: ${item.name} on.` : `${companion.name}: ${slot} accessory off.`);
  }

  setAccessoryColor(slot, color) {
    const companion = this.companions.selected;
    if (!companion) return;
    companion.setAccessoryColor(slot, color);
    this.companions.changed('style');
  }

  setOutfitColor(zone, color) {
    const companion = this.companions.selected;
    if (!companion) return;
    companion.setOutfitColor(zone, color);
    this.companions.changed('style');
    const label = companion.outfitZones.find(z => z.id === zone)?.label ?? zone;
    this.report(color ? `${companion.name}: ${label} recoloured.` : `${companion.name}: ${label} back to original.`);
  }

  /** Take off / put on one clothing part; id "all" puts everything back on. */
  toggleGarment(id) {
    const companion = this.companions.selected;
    if (!companion) return;
    if (id === 'all') {
      for (const garment of companion.garments) companion.setGarment(garment.id, true);
      this.companions.changed('style');
      return this.report(`${companion.name}: all clothes on.`);
    }
    const garment = companion.garments.find(g => g.id === id);
    if (!garment) return;
    const worn = !companion.isWorn(id);
    companion.setGarment(id, worn);
    this.companions.changed('style');
    this.report(`${companion.name}: ${garment.label} ${worn ? 'on' : 'off'}.`);
  }

  faceMe() {
    const companion = this.companions.selected;
    if (!companion) return;
    companion.faceTowards(this.runtime.getViewerPosition());
    this.companions.changed('rotate');
    this.report(`${companion.name} turned to face you.`);
  }

  // ---------------------------------------------------------------- grabs --
  startGrab(hand) {
    if (this.startLimbGrab(hand)) return;
    const companion = hand.companion;
    if (!companion) return this.report('Aim the ray at a companion, then hold grip to move them.');
    for (const [other, grab] of this.grabs) if (grab.companion === companion) this.grabs.delete(other);
    this.companions.select(companion);
    const hitPoint = hand.companionPoint.clone();
    this.grabs.set(hand, {
      companion,
      distance: hand.companionDistance,
      offset: companion.root.position.clone().sub(hitPoint)
    });
    this.report(`Moving ${companion.name}. Stick up/down: push/pull, left/right: turn. Release grip to drop.`);
  }

  /**
   * The joint a grip would take: the one closest to the controller, or else
   * the one the ray hits next to. Null when neither is close enough.
   */
  findGrabJoint(hand) {
    let found = null;
    for (const companion of this.companions.items) {
      const near = companion.nearestGrabJoint(hand.origin, LIMB_REACH);
      if (near && (!found || near.distance < found.distance)) found = { companion, joint: near.joint, distance: near.distance, ray: false };
    }
    if (!found && hand.companion && hand.companionPoint) {
      const near = hand.companion.nearestGrabJoint(hand.companionPoint, LIMB_RAY_REACH, { ray: true });
      if (near) found = { companion: hand.companion, joint: near.joint, distance: near.distance, ray: true };
    }
    return found;
  }

  /** Grab a joint and move it (see findGrabJoint). Returns false when none is close enough. */
  startLimbGrab(hand) {
    const found = this.findGrabJoint(hand);
    if (!found) return false;
    const { companion, joint } = found;
    for (const [other, grab] of this.grabs) if (grab.companion === companion) this.grabs.delete(other);
    this.companions.select(companion);
    const jointPoint = companion.grabJointWorld(joint);
    // Directly: the limb follows the controller. From afar: it rides the ray.
    const distance = found.ray ? hand.companionDistance : 0;
    const offset = jointPoint.clone().sub(hand.origin).addScaledVector(hand.direction, -distance);
    companion.startLimbDrag(joint, controllerQuaternion(hand));
    this.grabs.set(hand, { companion, joint, distance, offset });
    this.report(`Moving ${companion.name}'s ${companion.constructor.limbLabel(joint)}. Release grip to leave it there; Poses menu → Save pose to keep it.`);
    return true;
  }

  endGrab(hand) {
    const grab = this.grabs.get(hand);
    if (!grab) return;
    this.grabs.delete(hand);
    if (grab.joint) {
      grab.companion.endLimbDrag();
      this.companions.changed('pose');
      return this.report(`${grab.companion.name}'s ${grab.companion.constructor.limbLabel(grab.joint)} stays there. Poses menu → Save pose keeps it; A/B resets.`);
    }
    const where = this._settle(grab.companion);
    this.companions.changed('move');
    this.report(`${grab.companion.name} dropped ${where} — ${grab.companion.poseLabel}.`);
  }

  /** Snap to the floor and pick sit/stand to match the height reached. */
  _settle(companion) {
    const p = companion.root.position;
    if (p.y < FLOOR_SNAP) p.y = 0;
    const seat = p.y >= SEAT_MIN && p.y <= SEAT_MAX;
    const pose = companion.pose ?? {};
    if (companion.manifest.autoPose !== false) {
      if (seat && !pose.seated) companion.setPose(firstPose(companion, p => p.seated) ?? companion.poseKey);
      else if (p.y === 0 && pose.seated) companion.setPose(firstPose(companion, p => !p.seated && !(p.hipsHeight < 0.5)) ?? companion.poseKey);
    }
    if (p.y === 0) return 'on the floor';
    return seat ? `on a seat (${Math.round(p.y * 100)} cm)` : `on a surface (${Math.round(p.y * 100)} cm)`;
  }

  /** Cycle through installed packages: the one after the newest companion. */
  _nextPackageId() {
    const last = this.companions.items.at(-1);
    return last ? this.library.next(last.packageId).id : this.library.packages[0].id;
  }

  // ------------------------------------------------------------ per frame --
  update(delta) {
    const point = new THREE.Vector3();
    for (const [hand, grab] of this.grabs) {
      if (!hand.source) { this.grabs.delete(hand); grab.companion.endLimbDrag?.(); continue; }
      if (grab.joint) {
        if (grab.distance) grab.distance = THREE.MathUtils.clamp(grab.distance - hand.axes.y * 1.0 * delta, 0.15, 8);
        point.copy(hand.origin).addScaledVector(hand.direction, grab.distance).add(grab.offset);
        grab.companion.dragLimb(point, controllerQuaternion(hand));
        continue;
      }
      grab.distance = THREE.MathUtils.clamp(grab.distance - hand.axes.y * 2.0 * delta, 0.25, 8);
      point.copy(hand.origin).addScaledVector(hand.direction, grab.distance).add(grab.offset);
      point.y = Math.max(0, point.y);
      grab.companion.root.position.copy(point);
      grab.companion.root.rotation.y -= hand.axes.x * 2.4 * delta;
    }
    this._updateJointMarkers();
    const selected = this.companions.selected;
    if (selected) {
      for (const hand of this.input.hands) {
        if (!hand.source || this.grabs.has(hand) || !hand.axes.x) continue;
        selected.root.rotation.y -= hand.axes.x * 2.2 * delta;
        this._dirty = true;
      }
    }
    this._sinceSave += delta;
    if (this._dirty && this._sinceSave > 0.6) {
      this._dirty = false;
      this._sinceSave = 0;
      this.companions.changed('rotate');
    }
  }

  // -------------------------------------------------------- joint markers --
  /**
   * Dots on every grabbable joint of a companion you reach towards or aim at,
   * and a bigger dot on the one a grip would take. Drawn on top, so they show
   * through clothes and hair.
   */
  _buildJointMarkers() {
    this.markers = new THREE.Group();
    this.markers.name = 'joint-markers';
    this.runtime.scene?.add(this.markers);
    const material = color => new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, depthTest: false });
    this._dotGeometry = new THREE.SphereGeometry(0.016, 10, 8);
    this._dotMaterial = material('#ffffff');
    this._hotMaterial = material('#fde047');
    this._dots = [];
    this.markers.renderOrder = 999;
  }

  _dot(i) {
    if (!this._dots[i]) {
      const dot = new THREE.Mesh(this._dotGeometry, this._dotMaterial);
      dot.renderOrder = 999;
      this.markers.add(dot);
      this._dots[i] = dot;
    }
    return this._dots[i];
  }

  _updateJointMarkers() {
    if (!this.markers) return;
    const shown = new Map(); // companion -> joint to highlight (or null)
    const p = new THREE.Vector3();
    for (const hand of this.input.hands) {
      if (!hand.source || hand.ui) continue;
      const grab = this.grabs.get(hand);
      if (grab) { if (grab.joint) shown.set(grab.companion, grab.joint); continue; }
      const found = this.findGrabJoint(hand);
      if (found) shown.set(found.companion, found.joint);
      if (hand.companion && !shown.has(hand.companion)) shown.set(hand.companion, null);
      for (const companion of this.companions.items) {
        if (shown.has(companion)) continue;
        if (companion.nearestGrabJoint(hand.origin, SHOW_JOINTS)) shown.set(companion, null);
      }
    }
    let i = 0;
    for (const [companion, hot] of shown) {
      for (const joint of companion.constructor.grabJoints) {
        const dot = this._dot(i++);
        dot.visible = true;
        companion.grabJointWorld(joint, p);
        dot.position.copy(p);
        const isHot = joint === hot;
        dot.material = isHot ? this._hotMaterial : this._dotMaterial;
        dot.scale.setScalar(isHot ? 1.8 : 1);
      }
    }
    for (; i < this._dots.length; i++) this._dots[i].visible = false;
  }
}

function controllerQuaternion(hand) {
  return hand.controller?.getWorldQuaternion(new THREE.Quaternion());
}

function firstPose(companion, test) {
  return companion.poseOrder.find(key => test(companion.poses[key]));
}
