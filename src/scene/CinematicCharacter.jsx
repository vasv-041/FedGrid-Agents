import React, { Suspense, useRef } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import RiggedCharacter from './RiggedCharacter';
import { AssetBoundary } from './SceneModel';

function ChargerApproach({ clip, active }) {
  const actor = useRef(null);
  const elapsed = useRef(0);
  useFrame((_, delta) => {
    if (!actor.current || !active) return;
    elapsed.current += delta;
    actor.current.position.x = Math.max(-0.18, 1.26 - elapsed.current * 1.05);
    actor.current.position.z = Math.max(-0.28, 0.24 - elapsed.current * 0.27);
    actor.current.rotation.y = clip === 'RecieveHit' ? -1.04 : -1.25;
  });
  return (
    <group ref={actor} position={[1.26, -0.92, 0.24]}>
      <RiggedCharacter clip={clip} height={1.22} speed={clip === 'PickUp' ? 1.5 : 1} />
    </group>
  );
}

export default function CinematicCharacter({ clip, active }) {
  return (
    <div className="cinematic-character" style={{ visibility: active ? 'visible' : 'hidden' }} aria-hidden="true">
      <AssetBoundary fallback={null}>
        <Canvas orthographic camera={{ position: [0, 0.75, 7], zoom: 108 }} dpr={[1, 1.5]}>
          <ambientLight intensity={1.4} color="#ffe4bd" />
          <directionalLight intensity={2.8} position={[4, 1.5, 2]} color="#ff9d5d" />
          <directionalLight intensity={0.85} position={[-3, 2, 1]} color="#89cadb" />
          <Suspense fallback={null}>
            <ChargerApproach clip={clip} active={active} />
          </Suspense>
        </Canvas>
      </AssetBoundary>
    </div>
  );
}
