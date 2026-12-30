import React, { Suspense, useEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { useGLTF } from '@react-three/drei';
import { CubicBezierCurve3, LineCurve3, MeshPhysicalMaterial, PCFShadowMap, Quaternion, Vector3 } from 'three';
import { gsap } from 'gsap';
import CinematicSet from './CinematicSet';
import ChargingPerformance from './ChargingPerformance';
import { articulateDriverDoor } from './cinematicArticulation';
import { STORY } from './cinematicStory';

const CAR_URL = '/assets/models/vehicles/intro-ev-hatchback.glb';
const ARRIVAL_END = 3;
const PARKED = 6;
const TIRE_RADIUS = 0.325;
const STOP = new Vector3(4.12, 0.025, 3.875);
const ARRIVAL = new LineCurve3(new Vector3(-3.5, 0.025, -25), new Vector3(-3.5, 0.025, -5));
const PARKING = new CubicBezierCurve3(
  ARRIVAL.v2,
  new Vector3(-3.5, 0.025, 0.9),
  new Vector3(-0.5, 0.025, STOP.z),
  STOP,
);
const ARRIVAL_DISTANCE = ARRIVAL.getLength();
const PARKING_DISTANCE = PARKING.getLength();
const TRACKING_ANGLE = Math.atan2(5.8, 8.4);
const PARKED_ANGLE = Math.atan2(5.68, -7.175);
const TRACKING_DISTANCE = Math.hypot(5.8, 8.4);
const PARKED_DISTANCE = Math.hypot(5.68, 7.175);

function Headlight({ x }) {
  const light = useRef(null);
  const target = useRef(null);
  useEffect(() => {
    light.current.target = target.current;
  }, []);

  return (
    <>
      <object3D ref={target} position={[x * 1.5, 0.04, 10]} />
      <spotLight ref={light} position={[x, 0.68, 2.09]} color="#d9eeff" intensity={125} angle={0.36} penumbra={0.8} distance={19} />
    </>
  );
}

function VehicleShot({ reducedMotion, onPhase, audio }) {
  const { scene } = useGLTF(CAR_URL);
  const { camera, setFrameloop } = useThree();
  const vehicle = useRef(null);
  const elapsed = useRef(0);
  const previousDistance = useRef(0);
  const lastPhase = useRef('');
  const shot = useMemo(() => ({ distance: 0, cameraBlend: 0 }), []);
  const timeline = useRef(null);
  const work = useMemo(() => ({
    tangent: new Vector3(), look: new Vector3(), nextTangent: new Vector3(),
    steering: new Quaternion(), up: new Vector3(0, 1, 0),
  }), []);

  const { model, paint, wheels, hinge, disposeDoor } = useMemo(() => {
    const model = scene.clone(true);
    const { hinge, dispose: disposeDoor } = articulateDriverDoor(model);
    const paint = new MeshPhysicalMaterial({
      color: '#166a9d', metalness: 0.62, roughness: 0.26, clearcoat: 0.95,
      clearcoatRoughness: 0.18, iridescence: 0.38, iridescenceIOR: 1.38,
    });
    model.traverse((object) => {
      if (!object.isMesh) return;
      object.castShadow = true;
      if (Array.isArray(object.material)) {
        object.material = object.material.map((material) => material.name === 'Paint_Glacier' ? paint : material);
      } else if (object.material.name === 'Paint_Glacier') {
        object.material = paint;
      }
    });
    const wheels = ['FL', 'FR', 'RL', 'RR'].map((corner) => {
      const hub = model.getObjectByName(`Wheel_${corner}`);
      if (!hub) throw new Error(`EV wheel Wheel_${corner} is missing.`);
      return { hub, orientation: hub.quaternion.clone(), front: corner[0] === 'F', spinDirection: corner[1] === 'L' ? 1 : -1 };
    });
    return { model, paint, wheels, hinge, disposeDoor };
  }, [scene]);

  useEffect(() => {
    const controller = gsap.timeline({ paused: true });
    controller.to(shot, { distance: ARRIVAL_DISTANCE, duration: ARRIVAL_END, ease: 'none' }, 0);
    const entrySlope = (ARRIVAL_DISTANCE / ARRIVAL_END) * (PARKED - ARRIVAL_END) / PARKING_DISTANCE;
    const brakeEase = (u) => ((entrySlope - 2) * u + (3 - 2 * entrySlope)) * u * u + entrySlope * u;
    controller.to(shot, { distance: ARRIVAL_DISTANCE + PARKING_DISTANCE, duration: PARKED - ARRIVAL_END, ease: brakeEase }, ARRIVAL_END);
    controller.to(shot, { cameraBlend: 1, duration: 3.6, ease: 'power2.inOut' }, 2.4);
    controller.to({}, { duration: STORY.end - STORY.parked }, STORY.parked);
    timeline.current = controller;
    return () => {
      controller.kill();
      timeline.current = null;
    };
  }, [shot]);

  const spinAxis = useMemo(() => new Vector3(1, 0, 0), []);
  useEffect(() => () => { paint.dispose(); disposeDoor(); }, [paint, disposeDoor]);

  useFrame((_, dt) => {
    if (!timeline.current || !vehicle.current) return;
    const delta = Math.min(dt, 0.25);
    elapsed.current = reducedMotion ? STORY.end : Math.min(STORY.end, elapsed.current + delta);
    timeline.current.time(elapsed.current);
    const { distance, cameraBlend } = shot;
    const parking = distance >= ARRIVAL_DISTANCE;
    const curve = parking ? PARKING : ARRIVAL;
    const u = parking ? Math.min(1, (distance - ARRIVAL_DISTANCE) / PARKING_DISTANCE) : distance / ARRIVAL_DISTANCE;
    curve.getPointAt(u, vehicle.current.position);
    curve.getTangentAt(u, work.tangent);
    vehicle.current.rotation.y = Math.atan2(work.tangent.x, work.tangent.z);
    curve.getTangentAt(Math.min(1, u + 0.055), work.nextTangent);
    const turn = Math.atan2(work.nextTangent.x, work.nextTangent.z) - vehicle.current.rotation.y;
    const spin = (distance / TIRE_RADIUS) % (Math.PI * 2);
    work.steering.setFromAxisAngle(work.up, turn);
    for (const { hub, orientation, front, spinDirection } of wheels) {
      hub.quaternion.copy(orientation);
      if (front) hub.quaternion.premultiply(work.steering);
      hub.rotateOnAxis(spinAxis, spin * spinDirection);
    }

    const position = vehicle.current.position;
    const angle = TRACKING_ANGLE + (PARKED_ANGLE - TRACKING_ANGLE) * cameraBlend;
    const radius = TRACKING_DISTANCE + (PARKED_DISTANCE - TRACKING_DISTANCE) * cameraBlend;
    camera.position.set(
      position.x + Math.sin(angle) * radius,
      2.35 + 0.95 * cameraBlend,
      position.z + Math.cos(angle) * radius,
    );
    work.look.set(position.x + 0.1 + 0.68 * cameraBlend, 0.86 + 0.09 * cameraBlend, position.z + 0.42);
    const t = elapsed.current;
    const clamp = (value) => Math.min(1, Math.max(0, value));
    const opening = gsap.parseEase('power2.inOut')(clamp((t - PARKED) / (STORY.doorOpen - PARKED)));
    const closing = gsap.parseEase('power2.inOut')(clamp((t - STORY.out) / (STORY.doorClosed - STORY.out)));
    hinge.rotation.y = -1.28 * (opening - closing);

    if (!reducedMotion && t >= STORY.plugged && t < STORY.title) {
      const strength = (1 - (t - STORY.plugged)) * 0.11;
      camera.position.y += Math.sin(t * 96) * strength;
      camera.position.x += Math.sin(t * 79) * strength;
    }
    if (t >= STORY.title) {
      const reveal = gsap.parseEase('power2.out')(clamp((t - STORY.title) / (STORY.end - STORY.title)));
      camera.position.x += 2.5 * reveal;
      camera.position.z -= 2.7 * reveal;
      camera.position.y += 1.9 * reveal;
    }
    camera.lookAt(work.look);

    const speed = delta > 0 ? (distance - previousDistance.current) / delta : 0;
    previousDistance.current = distance;
    audio.current?.update(t, speed);
    const phase = t >= STORY.end ? 'complete' : t >= STORY.title ? 'title'
      : t >= STORY.plugged ? 'shock' : t >= STORY.doorClosed ? 'charging'
      : t >= STORY.parked ? 'exit' : t >= ARRIVAL_END ? 'parking' : 'arrival';
    if (lastPhase.current !== phase) {
      lastPhase.current = phase;
      onPhase(phase);
    }
    if (phase === 'complete') setFrameloop('demand');
  }, -1);

  return (
    <>
    <group ref={vehicle}>
      <primitive object={model} />
      <Headlight x={-0.68} />
      <Headlight x={0.68} />
    </group>
    <ChargingPerformance clock={elapsed} vehicle={vehicle} />
    </>
  );
}

export default function IntroCanvas(props) {
  return (
    <Canvas
      className="cinematic-canvas"
      dpr={[1, 1.5]}
      shadows={{ type: PCFShadowMap }}
      camera={{ fov: 37, near: 0.1, far: 165, position: [2.3, 2.35, -16.6] }}
      gl={{ antialias: true, powerPreference: 'high-performance' }}
    >
      <color attach="background" args={['#9fb5c0']} />
      <Suspense fallback={null}>
        <CinematicSet />
        <VehicleShot {...props} />
      </Suspense>
    </Canvas>
  );
}
