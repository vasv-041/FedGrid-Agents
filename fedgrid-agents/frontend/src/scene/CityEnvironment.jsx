import React, { useMemo } from 'react';
import * as THREE from 'three';

const ROAD_COORDS = [-16.5, -5.5, 5.5, 16.5];

/**
 * Ground plane, asphalt road network, lane dividers, and procedural low-poly trees.
 */
export default function CityEnvironment() {
  const trees = useMemo(() => {
    const items = [];
    const offsets = [-21, -11, 0, 11, 21];
    offsets.forEach((x, xi) => {
      offsets.forEach((z, zi) => {
        if (Math.abs(x) < 3 && Math.abs(z) < 3) return;
        if ((xi + zi) % 2 !== 0) return;
        items.push({
          x: x + (xi % 2 === 0 ? 2.4 : -2.4),
          z: z + (zi % 2 === 0 ? -2.4 : 2.4),
          scale: 0.75 + ((xi * 7 + zi * 3) % 5) * 0.08,
        });
      });
    });
    return items;
  }, []);

  return (
    <group>
      {/* Extended horizon terrain */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0]} receiveShadow>
        <planeGeometry args={[260, 260]} />
        <meshStandardMaterial color="#0b1220" roughness={0.95} metalness={0.05} />
      </mesh>

      {/* Subtle architectural city plaza pad */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.01, 0]} receiveShadow>
        <planeGeometry args={[52, 52]} />
        <meshStandardMaterial
          color="#10192b"
          roughness={0.88}
          metalness={0.1}
          polygonOffset
          polygonOffsetFactor={-1}
        />
      </mesh>

      {/* Subtle grid lines across the city pad */}
      <gridHelper args={[52, 26, '#1e3a5f', '#152238']} position={[0, 0.018, 0]} />

      {/* East-West and North-South asphalt road ribbons */}
      {ROAD_COORDS.map((coord) => (
        <group key={`roads-${coord}`}>
          {/* Horizontal road (along X) */}
          <mesh position={[0, 0.025, coord]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
            <planeGeometry args={[50, 2.2]} />
            <meshStandardMaterial color="#182234" roughness={0.85} metalness={0.1} />
          </mesh>
          {/* Dashed center accent */}
          <mesh position={[0, 0.03, coord]} rotation={[-Math.PI / 2, 0, 0]}>
            <planeGeometry args={[48, 0.09]} />
            <meshBasicMaterial color="#22d3ee" transparent opacity={0.35} />
          </mesh>

          {/* Vertical road (along Z) */}
          <mesh position={[coord, 0.026, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
            <planeGeometry args={[2.2, 50]} />
            <meshStandardMaterial color="#182234" roughness={0.85} metalness={0.1} />
          </mesh>
          <mesh position={[coord, 0.031, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <planeGeometry args={[0.09, 48]} />
            <meshBasicMaterial color="#00e5a0" transparent opacity={0.32} />
          </mesh>
        </group>
      ))}

      {/* Procedural stylized trees around city perimeter blocks */}
      {trees.map((tree, idx) => (
        <group key={idx} position={[tree.x, 0, tree.z]} scale={tree.scale}>
          <mesh position={[0, 0.4, 0]} castShadow>
            <cylinderGeometry args={[0.12, 0.16, 0.8, 6]} />
            <meshStandardMaterial color="#3b2f2f" roughness={0.9} />
          </mesh>
          <mesh position={[0, 1.15, 0]} castShadow>
            <coneGeometry args={[0.62, 1.3, 7]} />
            <meshStandardMaterial color="#0f5132" roughness={0.78} />
          </mesh>
          <mesh position={[0, 1.75, 0]} castShadow>
            <coneGeometry args={[0.44, 1.0, 7]} />
            <meshStandardMaterial color="#157347" roughness={0.75} />
          </mesh>
        </group>
      ))}
    </group>
  );
}
