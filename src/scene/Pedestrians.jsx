import React, { Suspense, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { PEDESTRIAN_LOOPS } from './cityLayout';

import RiggedCharacter from './RiggedCharacter';
import { AssetBoundary } from './SceneModel';

/**
 * Stylized low-poly pedestrians walking smoothly along elevated sidewalk loops.
 * Pauses cleanly when simulation is paused or reduced-motion is enabled.
 */
export default function Pedestrians({
  isPlaying = true,
  speed = 1,
  reducedMotion = false,
  simplified = false,
}) {
  const pedRefs = useRef([]);

  const walkers = useMemo(() => {
    const count = simplified ? 5 : 9;
    return Array.from({ length: count }, (_, i) => {
      const loop = PEDESTRIAN_LOOPS[i % PEDESTRIAN_LOOPS.length];
      return {
        loop,
        tOffset: (i * 0.19) % 1,
        walkSpeed: 0.02 + (i % 4) * 0.004,
        phase: i * 1.1,
      };
    });
  }, [simplified]);

  const progressRef = useRef([]);
  if (progressRef.current.length !== walkers.length) {
    progressRef.current = walkers.map((w) => w.tOffset);
  }

  const activeScale = isPlaying && !reducedMotion ? Math.min(speed, 16) * 0.24 + 0.76 : 0;
  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.05);

    for (let i = 0; i < walkers.length; i += 1) {
      const w = walkers[i];
      if (activeScale > 0) {
        progressRef.current[i] = (progressRef.current[i] + w.walkSpeed * activeScale * dt) % 1;
      }

      const u = progressRef.current[i];
      const pts = w.loop;
      const segTotal = pts.length;
      const segFloat = u * segTotal;
      const segIdx = Math.floor(segFloat) % segTotal;
      const nextIdx = (segIdx + 1) % segTotal;
      const localU = segFloat - Math.floor(segFloat);

      const ax = pts[segIdx][0];
      const az = pts[segIdx][1];
      const bx = pts[nextIdx][0];
      const bz = pts[nextIdx][1];

      const x = ax + (bx - ax) * localU;
      const z = az + (bz - az) * localU;
      const yaw = Math.atan2(bx - ax, bz - az);

      const grp = pedRefs.current[i];
      if (grp) {
        grp.position.set(x, 0.07, z);
        grp.rotation.y = yaw;
      }
    }
  });

  return (
    <AssetBoundary fallback={null}>
      <Suspense fallback={null}>
        {walkers.map((w, idx) => (
          <group
            key={idx}
            ref={(el) => {
              pedRefs.current[idx] = el;
            }}
            position={[w.loop[0][0], 0.07, w.loop[0][1]]}
          >
            <RiggedCharacter clip={activeScale > 0 ? 'Walk' : 'Idle'} height={0.55} speed={activeScale} phase={w.phase} />
          </group>
        ))}
      </Suspense>
    </AssetBoundary>
  );
}
