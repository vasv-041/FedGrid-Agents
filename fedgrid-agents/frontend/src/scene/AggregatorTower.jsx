import React, { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Html } from '@react-three/drei';
import * as THREE from 'three';

const _greenColor = new THREE.Color('#00e5a0');
const _cyanColor = new THREE.Color('#22d3ee');

/**
 * Central Federated Learning Aggregator & Grid Coordinator Tower at (0, 0, 0).
 * Pulses brighter whenever an FL round or negotiation animation is active.
 */
export default function AggregatorTower({ activeBurst = null, reducedMotion = false }) {
  const ringRef = useRef(null);
  const coreMatRef = useRef(null);

  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.05);
    if (ringRef.current && !reducedMotion) {
      const spinSpeed = activeBurst ? 2.4 : 0.65;
      ringRef.current.rotation.y += dt * spinSpeed;
      ringRef.current.rotation.z = Math.sin(performance.now() * 0.0012) * 0.14;
    }

    if (coreMatRef.current) {
      const targetIntensity = activeBurst === 'fl' ? 2.4 : activeBurst === 'negotiation' ? 2.0 : 0.95;
      coreMatRef.current.emissiveIntensity = THREE.MathUtils.damp(
        coreMatRef.current.emissiveIntensity,
        targetIntensity,
        6,
        dt
      );
      const targetColor = activeBurst === 'negotiation' ? _greenColor : _cyanColor;
      coreMatRef.current.emissive.lerp(targetColor, 1 - Math.exp(-6 * dt));
    }
  });

  return (
    <group position={[0, 0, 0]}>
      {/* Base plaza plinth */}
      <mesh position={[0, 0.25, 0]} receiveShadow castShadow>
        <cylinderGeometry args={[2.1, 2.4, 0.5, 8]} />
        <meshStandardMaterial color="#141e30" roughness={0.6} metalness={0.5} />
      </mesh>

      {/* Secondary structural collar */}
      <mesh position={[0, 0.75, 0]} castShadow>
        <cylinderGeometry args={[1.35, 1.7, 0.5, 8]} />
        <meshStandardMaterial color="#1b2940" roughness={0.45} metalness={0.65} />
      </mesh>

      {/* Glowing telemetry core */}
      <mesh position={[0, 2.8, 0]} castShadow>
        <cylinderGeometry args={[0.68, 0.85, 3.6, 8]} />
        <meshStandardMaterial
          ref={coreMatRef}
          color="#0f293a"
          emissive="#22d3ee"
          emissiveIntensity={0.95}
          roughness={0.25}
          metalness={0.75}
        />
      </mesh>

      {/* Upper crown cap & antenna spire */}
      <mesh position={[0, 4.9, 0]} castShadow>
        <cylinderGeometry args={[0.25, 0.8, 0.65, 8]} />
        <meshStandardMaterial color="#1e293b" roughness={0.35} metalness={0.8} />
      </mesh>
      <mesh position={[0, 6.0, 0]}>
        <cylinderGeometry args={[0.05, 0.09, 1.7, 6]} />
        <meshStandardMaterial
          color="#e2e8f0"
          emissive="#00e5a0"
          emissiveIntensity={1.4}
          roughness={0.2}
          metalness={0.9}
        />
      </mesh>

      {/* Orbiting aggregator ring */}
      <mesh ref={ringRef} position={[0, 3.3, 0]} rotation={[Math.PI / 2.3, 0, 0]}>
        <torusGeometry args={[1.55, 0.06, 10, 36]} />
        <meshStandardMaterial
          color="#22d3ee"
          emissive="#22d3ee"
          emissiveIntensity={1.25}
          roughness={0.2}
          metalness={0.85}
        />
      </mesh>

      <Html position={[0, 7.2, 0]} center distanceFactor={28} zIndexRange={[5, 0]}>
        <div className="scene-label hub">FL Aggregator & Coordinator</div>
      </Html>
    </group>
  );
}
