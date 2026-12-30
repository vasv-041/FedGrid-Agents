import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { useGLTF } from '@react-three/drei';
import { AnimationMixer, CatmullRomCurve3, MathUtils, Quaternion, Shape, TubeGeometry, Vector3 } from 'three';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { articulateConnector } from './cinematicArticulation';
import { STORY } from './cinematicStory';
import mascotUrl from '../../design-references/intro/review-assets/fedgrid-mascot.glb?url';

const KIOSK = new Vector3(7.25, 0.07, 4.75);
const DOCK = new Vector3(7.73, 1.11, 4.62);
const BASE = new Vector3(7.705, 1.60, 4.877);
// Center of the hatchback GLB charge flap, transformed from its parked pose.
const PORT = new Vector3(2.64, 0.875, 2.984);
const OUTSIDE = new Vector3(4.04, 0, 2.43);
const PICKUP = new Vector3(7.72, 0.013, 4.04);
const AT_PORT = new Vector3(2.57, 0.013, 2.36);
const WAY_TO_STATION = new CatmullRomCurve3([OUTSIDE, new Vector3(5.65, 0, 2.26), new Vector3(7.14, 0, 3.08), PICKUP]);
const WAY_TO_PORT = new CatmullRomCurve3([PICKUP, new Vector3(6.82, 0, 2.15), new Vector3(5.13, 0, 1.96), AT_PORT]);
const COLORS = ['#ff922f', '#ffcf36', '#69eafb', '#d7fc70', '#fff6dc'];

class AisleCableCurve extends CatmullRomCurve3 {
  getPoint(t, target) {
    const point = super.getPoint(t, target);
    point.y = Math.max(0.057, point.y);
    return point;
  }
}

function progress(t, a, b) { return MathUtils.clamp((t - a) / (b - a), 0, 1); }
function smooth(t, a, b) { const x = progress(t, a, b); return x * x * (3 - 2 * x); }

function aimJoint(bone, palm, target, scratch, weight) {
  if (!bone?.parent || !palm || weight <= 0) return;
  bone.getWorldPosition(scratch.origin);
  palm.getWorldPosition(scratch.direction);
  scratch.direction.sub(scratch.origin).normalize();
  scratch.desired.copy(target).sub(scratch.origin).normalize();
  scratch.turn.setFromUnitVectors(scratch.direction, scratch.desired);
  scratch.turn.slerp(scratch.identity, 1 - weight);
  bone.parent.getWorldQuaternion(scratch.parent);
  scratch.turn.premultiply(scratch.inverse.copy(scratch.parent).invert()).multiply(scratch.parent);
  bone.quaternion.premultiply(scratch.turn);
  bone.updateWorldMatrix(false, true);
}

function Effects({ clock }) {
  const effect = useRef(null);
  const waves = useRef([]);
  const sparks = useRef([]);
  useFrame(() => {
    const t = clock.current;
    const shock = t - STORY.plugged;
    if (!effect.current) return;
    effect.current.visible = shock >= 0 && t < STORY.end;
    if (!effect.current.visible) return;
    waves.current.forEach((wave, index) => {
      const age = progress(shock, 0.25 + index * 0.17, 1.4 + index * 0.24);
      wave.visible = age > 0 && age < 1;
      wave.scale.setScalar(0.15 + age * 8.2);
      wave.material.opacity = (1 - age) * 0.82;
    });
    sparks.current.forEach((spark, index) => {
      spark.visible = shock < 1 && (Math.floor(shock * 24) + index) % 4 !== 1;
      spark.rotation.y = index * 1.28 + shock * (index % 2 ? 9 : -10);
      spark.scale.setScalar(0.65 + (index % 3) * 0.2 + Math.sin(shock * 53 + index) * 0.18);
    });
  });
  return (
    <group ref={effect} visible={false}>
      {COLORS.map((color, index) => (
        <mesh key={color} ref={(node) => { waves.current[index] = node; }} position={[KIOSK.x, 0.045 + index * 0.012, KIOSK.z]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[0.95, 1.01, 64]} />
          <meshBasicMaterial color={color} transparent depthWrite={false} toneMapped={false} />
        </mesh>
      ))}
      {Array.from({ length: 7 }, (_, index) => (
        <group key={index} ref={(node) => { sparks.current[index] = node; }} position={[AT_PORT.x, 0.68, AT_PORT.z]}>
          <mesh position={[0.5, (index % 4) * 0.25, 0]}>
            <shapeGeometry args={[boltShape]} />
            <meshBasicMaterial color={COLORS[index % COLORS.length]} transparent opacity={0.95} side={2} toneMapped={false} />
          </mesh>
        </group>
      ))}
    </group>
  );
}

const boltShape = new Shape();
boltShape.moveTo(-0.09, 0.6);
boltShape.lineTo(0.12, 0.29);
boltShape.lineTo(0.005, 0.29);
boltShape.lineTo(0.16, -0.12);
boltShape.lineTo(-0.13, 0.23);
boltShape.lineTo(-0.02, 0.25);
boltShape.closePath();

export default function ChargingPerformance({ clock, vehicle }) {
  const human = useGLTF(mascotUrl);
  const station = useGLTF('/assets/models/chargers/dc-fast-charger.glb');
  const driver = useRef(null);
  const cable = useRef(null);
  const lastCable = useRef(-1);
  const cableGeometry = useRef(null);
  const scratch = useMemo(() => ({
    seat: new Vector3(), left: new Vector3(), travel: new Vector3(), direction: new Vector3(),
    origin: new Vector3(), desired: new Vector3(), hand: new Vector3(), end: new Vector3(),
    turn: new Quaternion(), parent: new Quaternion(), inverse: new Quaternion(), identity: new Quaternion(),
    target: new Vector3(),
  }), []);
  const { rig, mixer, poses, palm, elbow, shoulder, head, left, eyes, seatedBody, seatedFeet, proceduralBones } = useMemo(() => {
    const rig = clone(human.scene);
    const eyes = [];
    rig.traverse((object) => {
      if (object.isSkinnedMesh) {
        object.castShadow = true;
        object.receiveShadow = true;
        // Static bind-pose bounds can clip the posed character at the edge of a shot.
        object.frustumCulled = false;
      }
      const targets = object.morphTargetDictionary;
      if (targets?.Blink !== undefined && targets?.Surprise !== undefined) {
        eyes.push({ weights: object.morphTargetInfluences, blink: targets.Blink, surprise: targets.Surprise });
      }
    });
    const mixer = new AnimationMixer(rig);
    const clips = { Sitting: 'SitDown', Standing: 'StandUp', Idle: 'Idle', Walk: 'Walk', Jump: 'Jump' };
    const poses = Object.fromEntries(Object.entries(clips).map(([pose, name]) => {
      const clip = human.animations.find((item) => item.name === name);
      if (!clip) throw new Error(`Mascot animation missing: ${name}`);
      return [pose, mixer.clipAction(clip).play()];
    }));
    const seatedBody = rig.getObjectByName('Body_1');
    const seatedFeet = ['FootL', 'FootR'].map((name) => rig.getObjectByName(name));
    const proceduralBones = ['Head', 'LowerArmR', 'UpperArmR', 'UpperArmL', 'LowerArmL', 'Body_1', 'FootL', 'FootR']
      .map((name) => ({ bone: rig.getObjectByName(name), position: new Vector3(), rotation: new Quaternion() }));
    return {
      rig, mixer, poses, eyes, seatedBody, seatedFeet, proceduralBones,
      palm: rig.getObjectByName('FistR'),
      elbow: rig.getObjectByName('LowerArmR'),
      shoulder: rig.getObjectByName('UpperArmR'),
      head: rig.getObjectByName('Head'),
      left: ['UpperArmL', 'LowerArmL', 'FistL'].map((name) => rig.getObjectByName(name)),
    };
  }, [human]);
  const { kiosk, plug, dispose } = useMemo(() => {
    const kiosk = station.scene.clone(true);
    kiosk.traverse((object) => { if (object.isMesh) { object.castShadow = true; object.receiveShadow = true; } });
    kiosk.position.copy(KIOSK);
    kiosk.rotation.y = Math.PI;
    return { kiosk, ...articulateConnector(kiosk) };
  }, [station]);
  useEffect(() => () => {
    mixer.stopAllAction();
    mixer.uncacheRoot(rig);
    dispose();
    cableGeometry.current?.dispose();
  }, [mixer, rig, dispose]);

  useFrame(() => {
    if (!driver.current || !vehicle.current || !cable.current) return;
    const t = clock.current;
    const root = driver.current;
    const exit = smooth(t, STORY.doorOpen, STORY.out);
    const stand = smooth(t, 7.53, STORY.out);
    const reaction = progress(t, STORY.plugged, STORY.title);
    const shock = t >= STORY.plugged && t < STORY.title;
    const inbound = t >= STORY.walkToStation && t < STORY.station;
    const outbound = t >= STORY.grab && t < STORY.port;
    vehicle.current.updateWorldMatrix(true, false);
    scratch.seat.set(0.30, 0.0, 0.23);
    vehicle.current.localToWorld(scratch.seat);

    if (t < STORY.out) {
      root.position.copy(scratch.seat).lerp(OUTSIDE, exit);
      root.rotation.y = vehicle.current.rotation.y + exit * Math.PI / 2;
    } else if (inbound || outbound) {
      const curve = inbound ? WAY_TO_STATION : WAY_TO_PORT;
      const u = inbound ? progress(t, STORY.walkToStation, STORY.station) : progress(t, STORY.grab, STORY.port);
      curve.getPointAt(u, root.position);
      curve.getTangentAt(u, scratch.travel);
      root.rotation.y = Math.atan2(scratch.travel.x, scratch.travel.z);
    } else if (t < STORY.walkToStation) {
      root.position.copy(OUTSIDE);
      root.rotation.y = 1.8;
    } else if (t < STORY.grab) {
      root.position.copy(PICKUP);
      root.rotation.y = 0.44;
    } else {
      root.position.copy(AT_PORT);
      const turnToTitle = smooth(t, STORY.title, STORY.title + 0.62);
      root.rotation.y = shock ? 0.14 + Math.sin(reaction * 49) * 0.1 * (1 - reaction)
        : MathUtils.lerp(0.14, 2.55, turnToTitle);
    }

    const walk = inbound || outbound ? 1 : 0;
    const weights = {
      Sitting: 1 - stand,
      Standing: t > 7 && t < STORY.out ? stand * (1 - stand) : 0,
      Idle: stand * (1 - walk) * (shock ? 0 : 1),
      Walk: walk,
      Jump: shock ? 1 : 0,
    };
    for (const [name, action] of Object.entries(poses)) {
      action.enabled = true;
      action.setEffectiveWeight(weights[name]);
      const duration = action.getClip().duration;
      action.time = name === 'Jump' ? Math.min(duration - 0.001, reaction * duration)
        : name === 'Sitting' ? Math.max(0, duration - 0.055)
        : name === 'Standing' ? Math.min(duration - 0.001, stand * duration)
        : ((t - (inbound ? STORY.walkToStation : outbound ? STORY.grab : 0)) * 1.65) % duration;
    }
    for (const entry of proceduralBones) {
      if (!entry.sampled) continue;
      entry.bone.position.copy(entry.position);
      entry.bone.quaternion.copy(entry.rotation);
    }
    mixer.update(0);
    for (const entry of proceduralBones) {
      entry.position.copy(entry.bone.position);
      entry.rotation.copy(entry.bone.quaternion);
      entry.sampled = true;
    }
    // Keep the bun under the sloped roof and the sneakers in the footwell.
    const seated = 1 - smooth(t, STORY.doorOpen + 0.2, STORY.out);
    seatedBody.position.y -= 0.17 * seated;
    seatedFeet.forEach((foot) => { foot.position.y += 0.16 * seated; });
    if (shock && head) {
      head.rotateZ(Math.sin(reaction * 52) * 0.18 * (1 - reaction));
      root.position.y += Math.sin(reaction * Math.PI) ** 2 * 0.12;
    }
    const turning = smooth(t, STORY.title, STORY.title + 0.65);
    const adjusting = smooth(t, STORY.doorClosed, STORY.doorClosed + 0.26)
      * (1 - smooth(t, STORY.walkToStation - 0.3, STORY.walkToStation));
    head.rotateY(Math.sin(t * 2.1) * 0.055 - 0.20 * turning);
    head.rotateX(-0.20 * turning + adjusting * 0.13);
    const blinkTime = (t + 0.72) % 3.2;
    const blinkWeight = Math.max(0, 1 - Math.abs(blinkTime - 0.12) / 0.082);
    for (const eye of eyes) {
      eye.weights[eye.blink] = shock ? 0 : blinkWeight;
      eye.weights[eye.surprise] = shock ? 1 - reaction * reaction : 0;
    }
    root.updateWorldMatrix(true, true);

    const picking = t >= STORY.station && t < STORY.grab;
    const attaching = t >= STORY.port && t < STORY.plugged;
    if (t < STORY.parked) {
      scratch.target.set(0.22, 0.84, 0.23);
      vehicle.current.localToWorld(scratch.target);
      aimJoint(shoulder, palm, scratch.target, scratch, 0.72);
      aimJoint(elbow, palm, scratch.target, scratch, 0.8);
      scratch.target.set(0.50, 0.84, 0.23);
      vehicle.current.localToWorld(scratch.target);
      aimJoint(left[0], left[2], scratch.target, scratch, 0.72);
      aimJoint(left[1], left[2], scratch.target, scratch, 0.8);
    }
    if (adjusting > 0) {
      head.getWorldPosition(scratch.target);
      scratch.direction.set(-0.13, 0.10, 0).applyQuaternion(root.quaternion);
      scratch.target.add(scratch.direction);
      for (let i = 0; i < 3; i++) {
        aimJoint(shoulder, palm, scratch.target, scratch, adjusting);
        aimJoint(elbow, palm, scratch.target, scratch, adjusting);
      }
    }

    const point = smooth(t, STORY.title + 0.12, STORY.title + 0.78);
    if (point > 0) {
      scratch.target.set(3.15, 1.88, 2.58);
      for (let i = 0; i < 3; i++) {
        aimJoint(shoulder, palm, scratch.target, scratch, point * 0.8);
        aimJoint(elbow, palm, scratch.target, scratch, point * 0.85);
      }
    }
    if (picking || attaching) {
      const target = scratch.target.copy(picking ? DOCK : PORT);
      const weight = picking ? smooth(t, STORY.station, STORY.grab) : smooth(t, STORY.port, STORY.plugged);
      for (let i = 0; i < 3; i++) {
        aimJoint(elbow, palm, target, scratch, weight);
        aimJoint(shoulder, palm, target, scratch, weight);
      }
    }
    if (t >= STORY.grab && t < STORY.plugged && palm) {
      palm.getWorldPosition(scratch.hand);
      const dockRelease = 1 - smooth(t, STORY.grab, STORY.grab + 0.22);
      const insert = smooth(t, STORY.port + 0.15, STORY.plugged);
      scratch.end.copy(scratch.hand).lerp(DOCK, dockRelease).lerp(PORT, insert);
    } else {
      scratch.end.copy(t < STORY.grab ? DOCK : PORT);
    }
    plug.position.copy(scratch.end);
    plug.rotation.set(0, t < STORY.grab ? Math.PI : t >= STORY.port ? 0 : root.rotation.y, 0);

    if (lastCable.current === -1 || t < lastCable.current || (t >= STORY.grab && t <= STORY.plugged + 0.1 && t - lastCable.current >= 1 / 30)) {
      const end = scratch.end.clone();
      const route = [BASE, new Vector3(7.98, 0.42, 4.67)];
      if (end.x < 7.15) {
        // Keep the slack in the access aisle rather than passing beneath the car.
        route.push(new Vector3(7.63, 0.12, 2.75));
        route.push(new Vector3(Math.min(7.25, end.x + 0.58), 0.10, Math.min(2.13, end.z - 0.28)));
      } else {
        route.push(new Vector3(Math.max(7.64, end.x), 0.27, end.z - 0.14));
      }
      route.push(end);
      const curve = new AisleCableCurve(route);
      cable.current.geometry.dispose();
      cableGeometry.current = new TubeGeometry(curve, 28, 0.026, 6, false);
      cable.current.geometry = cableGeometry.current;
      lastCable.current = t;
    }
  });

  return (
    <>
      <primitive object={kiosk} />
      <primitive object={plug} />
      <mesh ref={cable} castShadow>
        <bufferGeometry />
        <meshStandardMaterial color="#141c20" roughness={0.65} />
      </mesh>
      <group ref={driver}>
        <group scale={0.86}><primitive object={rig} /></group>
      </group>
      <Effects clock={clock} />
    </>
  );
}
