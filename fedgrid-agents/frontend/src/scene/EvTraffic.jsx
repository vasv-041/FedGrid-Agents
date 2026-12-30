import React, { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';

const ROAD_LANES = [-16.5, -5.5, 5.5, 16.5];
const EV_COUNT = 32;
const _dummy = new THREE.Object3D();

/**
 * Instanced EV particles cruising smoothly along the horizontal & vertical road lanes.
 */
export default function EvTraffic({ isPlaying = true, speed = 1, reducedMotion = false }) {
  const meshRef = useRef(null);

  const vehicles = useMemo(() => {
    const list = [];
    for (let i = 0; i < EV_COUNT; i++) {
      const axis = i % 2 === 0 ? 'x' : 'z';
      const lane = ROAD_LANES[i % ROAD_LANES.length];
      const dir = i % 4 < 2 ? 1 : -1;
      const laneOffset = dir * 0.48;
      const startPos = -24 + ((i * 7.3) % 48);
      const baseSpeed = 2.4 + (i % 5) * 0.45;
      list.push({ axis, lane, laneOffset, dir, pos: startPos, baseSpeed });
    }
    return list;
  }, []);

  const colors = useMemo(() => {
    const palette = [
      new THREE.Color('#00e5a0'),
      new THREE.Color('#22d3ee'),
      new THREE.Color('#38bdf8'),
      new THREE.Color('#a7f3d0'),
    ];
    return Array.from({ length: EV_COUNT }, (_, i) => palette[i % palette.length]);
  }, []);

  useFrame((_, delta) => {
    const mesh = meshRef.current;
    if (!mesh) return;

    const dt = Math.min(delta, 0.05);
    const speedFactor = isPlaying && !reducedMotion ? Math.min(speed, 16) * 0.45 + 0.55 : 0;

    for (let i = 0; i < EV_COUNT; i++) {
      const v = vehicles[i];
      if (speedFactor > 0) {
        v.pos += v.dir * v.baseSpeed * speedFactor * dt;
        if (v.pos > 24) v.pos = -24;
        if (v.pos < -24) v.pos = 24;
      }

      if (v.axis === 'x') {
        _dummy.position.set(v.pos, 0.19, v.lane + v.laneOffset);
        _dummy.rotation.set(0, v.dir > 0 ? 0 : Math.PI, 0);
      } else {
        _dummy.position.set(v.lane + v.laneOffset, 0.19, v.pos);
        _dummy.rotation.set(0, v.dir > 0 ? Math.PI / 2 : -Math.PI / 2, 0);
      }

      _dummy.scale.set(1, 1, 1);
      _dummy.updateMatrix();
      mesh.setMatrixAt(i, _dummy.matrix);
      mesh.setColorAt(i, colors[i]);
    }

    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  });

  return (
    <instancedMesh ref={meshRef} args={[null, null, EV_COUNT]} frustumCulled={false}>
      <boxGeometry args={[0.72, 0.24, 0.38]} />
      <meshStandardMaterial
        color="#ffffff"
        emissive="#22d3ee"
        emissiveIntensity={0.65}
        roughness={0.25}
        metalness={0.6}
      />
    </instancedMesh>
  );
}
