import React, { useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import { Html } from '@react-three/drei';
import * as THREE from 'three';
import { getSolarTexture, getWindowTexture } from './proceduralTextures';

const TYPE_ACCENT = {
  apartment: '#fbbf24',
  office: '#22d3ee',
  mall: '#34d399',
  charging_station: '#00e5a0',
};

const POLICY_COLOR = {
  cost_first: '#22d3ee',
  green_first: '#00e5a0',
  battery_preserving: '#f59e0b',
};

/**
 * Procedural multi-part building representing one isolated site node.
 * Height and window/trim emissive glow dynamically track live kWh.
 */
export default function CityBuilding({
  node,
  currentKwh,
  isSelected,
  isNight,
  onSelect,
}) {
  const [hovered, setHovered] = useState(false);
  const scaleGroupRef = useRef(null);
  const facadeMatRef = useRef(null);
  const trimMatRef = useRef(null);

  const windowTex = useMemo(() => getWindowTexture(node.node_type), [node.node_type]);
  const solarTex = useMemo(() => getSolarTexture(), []);

  const loadRatio = useMemo(() => {
    const peak = Math.max(10, node.peak_kwh || 50);
    return THREE.MathUtils.clamp((currentKwh ?? node.avg_kwh) / peak, 0.18, 1.3);
  }, [currentKwh, node.avg_kwh, node.peak_kwh]);

  const accentHex = TYPE_ACCENT[node.node_type] || '#22d3ee';
  const policyHex = POLICY_COLOR[node.policy] || '#22d3ee';

  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.05);

    if (scaleGroupRef.current) {
      // Buildings scale gently upward from y = 0 based on live kWh demand
      const targetScaleY = 0.78 + loadRatio * 0.48;
      scaleGroupRef.current.scale.y = THREE.MathUtils.damp(
        scaleGroupRef.current.scale.y,
        targetScaleY,
        4.5,
        dt
      );
    }

    const nightBoost = isNight ? 0.55 : 0.0;
    const targetGlow = 0.35 + loadRatio * 0.95 + nightBoost + (hovered || isSelected ? 0.45 : 0);

    if (facadeMatRef.current) {
      facadeMatRef.current.emissiveIntensity = THREE.MathUtils.damp(
        facadeMatRef.current.emissiveIntensity,
        targetGlow,
        5,
        dt
      );
    }

    if (trimMatRef.current) {
      trimMatRef.current.emissiveIntensity = THREE.MathUtils.damp(
        trimMatRef.current.emissiveIntensity,
        0.55 + loadRatio * 1.15 + (isSelected ? 0.7 : 0),
        6,
        dt
      );
    }
  });

  const handleClick = (e) => {
    e.stopPropagation();
    onSelect(node);
  };

  const handlePointerOver = (e) => {
    e.stopPropagation();
    setHovered(true);
    document.body.style.cursor = 'pointer';
  };

  const handlePointerOut = () => {
    setHovered(false);
    document.body.style.cursor = 'auto';
  };

  const displayKwh = (currentKwh ?? node.avg_kwh).toFixed(1);

  return (
    <group
      position={[node.position.x, 0, node.position.z]}
      onClick={handleClick}
      onPointerOver={handlePointerOver}
      onPointerOut={handlePointerOut}
    >
      {/* Ground lot pad */}
      <mesh position={[0, 0.04, 0]} receiveShadow>
        <boxGeometry args={[5.4, 0.08, 5.4]} />
        <meshStandardMaterial color="#162133" roughness={0.85} metalness={0.15} />
      </mesh>

      {/* Policy-colored perimeter ring (brighter when selected/hovered) */}
      <mesh position={[0, 0.09, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[2.85, isSelected || hovered ? 3.2 : 3.0, 28]} />
        <meshBasicMaterial
          color={isSelected ? '#00e5a0' : policyHex}
          transparent
          opacity={isSelected || hovered ? 0.92 : 0.38}
        />
      </mesh>

      {/* Scalable architectural group pivoted at y = 0 */}
      <group ref={scaleGroupRef} position={[0, 0, 0]}>
        {node.node_type === 'apartment' && (
          <>
            {/* Lobby plinth */}
            <mesh position={[0, 0.45, 0]} castShadow receiveShadow>
              <boxGeometry args={[3.4, 0.9, 3.0]} />
              <meshStandardMaterial color="#1e293b" roughness={0.7} metalness={0.25} />
            </mesh>
            {/* Main residential tower with glowing windows */}
            <mesh position={[0, 2.75, 0]} castShadow receiveShadow>
              <boxGeometry args={[2.85, 3.8, 2.55]} />
              <meshStandardMaterial
                ref={facadeMatRef}
                map={windowTex}
                emissiveMap={windowTex}
                emissive="#fbbf24"
                emissiveIntensity={0.6}
                roughness={0.45}
                metalness={0.2}
              />
            </mesh>
            {/* Penthouse setback */}
            <mesh position={[0, 4.95, 0]} castShadow>
              <boxGeometry args={[1.9, 0.65, 1.7]} />
              <meshStandardMaterial color="#273549" roughness={0.55} metalness={0.35} />
            </mesh>
            {/* Rooftop solar array */}
            <mesh position={[0, 5.32, 0]} rotation={[-0.12, 0, 0]}>
              <boxGeometry args={[1.5, 0.08, 1.1]} />
              <meshStandardMaterial map={solarTex} roughness={0.25} metalness={0.75} />
            </mesh>
            {/* Glowing roof trim */}
            <mesh position={[0, 4.66, 0]}>
              <boxGeometry args={[2.95, 0.1, 2.65]} />
              <meshStandardMaterial
                ref={trimMatRef}
                color={accentHex}
                emissive={accentHex}
                emissiveIntensity={0.8}
                roughness={0.3}
              />
            </mesh>
          </>
        )}

        {node.node_type === 'office' && (
          <>
            {/* Commercial podium */}
            <mesh position={[0, 0.55, 0]} castShadow receiveShadow>
              <boxGeometry args={[3.8, 1.1, 3.4]} />
              <meshStandardMaterial color="#17253b" roughness={0.5} metalness={0.55} />
            </mesh>
            {/* Tall curtain-wall office tower */}
            <mesh position={[0, 3.5, 0]} castShadow receiveShadow>
              <boxGeometry args={[2.65, 5.0, 2.65]} />
              <meshStandardMaterial
                ref={facadeMatRef}
                map={windowTex}
                emissiveMap={windowTex}
                emissive="#22d3ee"
                emissiveIntensity={0.7}
                roughness={0.22}
                metalness={0.65}
              />
            </mesh>
            {/* Rooftop crown */}
            <mesh position={[0, 6.18, 0]} castShadow>
              <boxGeometry args={[2.1, 0.45, 2.1]} />
              <meshStandardMaterial color="#1e293b" roughness={0.35} metalness={0.75} />
            </mesh>
            {/* Glowing cyan cornice band & spire */}
            <mesh position={[0, 5.95, 0]}>
              <boxGeometry args={[2.75, 0.14, 2.75]} />
              <meshStandardMaterial
                ref={trimMatRef}
                color={accentHex}
                emissive={accentHex}
                emissiveIntensity={1.0}
                roughness={0.2}
              />
            </mesh>
            <mesh position={[0, 6.9, 0]}>
              <cylinderGeometry args={[0.04, 0.08, 1.1, 6]} />
              <meshStandardMaterial
                color="#e2e8f0"
                emissive="#22d3ee"
                emissiveIntensity={1.2}
              />
            </mesh>
          </>
        )}

        {node.node_type === 'mall' && (
          <>
            {/* Wide retail complex */}
            <mesh position={[0, 1.25, 0]} castShadow receiveShadow>
              <boxGeometry args={[4.4, 2.5, 3.8]} />
              <meshStandardMaterial
                ref={facadeMatRef}
                map={windowTex}
                emissiveMap={windowTex}
                emissive="#34d399"
                emissiveIntensity={0.65}
                roughness={0.38}
                metalness={0.35}
              />
            </mesh>
            {/* Entrance canopy */}
            <mesh position={[0, 0.85, 2.05]} castShadow>
              <boxGeometry args={[2.6, 0.16, 0.85]} />
              <meshStandardMaterial color="#273549" roughness={0.4} metalness={0.6} />
            </mesh>
            {/* Mezzanine skylight */}
            <mesh position={[0, 2.75, 0]} castShadow>
              <boxGeometry args={[2.8, 0.55, 2.3]} />
              <meshStandardMaterial color="#1b3a4b" roughness={0.25} metalness={0.7} />
            </mesh>
            {/* Neon storefront fascia */}
            <mesh position={[0, 2.52, 0]}>
              <boxGeometry args={[4.5, 0.14, 3.9]} />
              <meshStandardMaterial
                ref={trimMatRef}
                color={accentHex}
                emissive={accentHex}
                emissiveIntensity={0.9}
                roughness={0.25}
              />
            </mesh>
          </>
        )}

        {node.node_type === 'charging_station' && (
          <>
            {/* Support pillars */}
            {[
              [-1.6, -1.2],
              [1.6, -1.2],
              [-1.6, 1.2],
              [1.6, 1.2],
            ].map(([px, pz], idx) => (
              <mesh key={idx} position={[px, 1.2, pz]} castShadow>
                <cylinderGeometry args={[0.14, 0.18, 2.4, 8]} />
                <meshStandardMaterial color="#334155" roughness={0.4} metalness={0.7} />
              </mesh>
            ))}

            {/* Charging canopy roof */}
            <mesh position={[0, 2.5, 0]} castShadow receiveShadow>
              <boxGeometry args={[4.4, 0.28, 3.4]} />
              <meshStandardMaterial color="#182739" roughness={0.35} metalness={0.65} />
            </mesh>

            {/* Solar array covering canopy */}
            <mesh position={[0, 2.7, 0]}>
              <boxGeometry args={[4.0, 0.08, 3.0]} />
              <meshStandardMaterial
                ref={facadeMatRef}
                map={solarTex}
                emissive="#00e5a0"
                emissiveMap={solarTex}
                emissiveIntensity={0.45}
                roughness={0.2}
                metalness={0.8}
              />
            </mesh>

            {/* Electric-green canopy perimeter glow band */}
            <mesh position={[0, 2.42, 0]}>
              <boxGeometry args={[4.5, 0.1, 3.5]} />
              <meshStandardMaterial
                ref={trimMatRef}
                color="#00e5a0"
                emissive="#00e5a0"
                emissiveIntensity={1.25}
                roughness={0.2}
              />
            </mesh>

            {/* 3 Fast-charger dispensers underneath */}
            {[-1.1, 0, 1.1].map((cx, idx) => (
              <mesh key={idx} position={[cx, 0.65, 0]} castShadow>
                <boxGeometry args={[0.42, 1.2, 0.36]} />
                <meshStandardMaterial
                  color="#0f2925"
                  emissive="#00e5a0"
                  emissiveIntensity={0.9}
                  roughness={0.3}
                  metalness={0.5}
                />
              </mesh>
            ))}
          </>
        )}
      </group>

      {(hovered || isSelected) && (
        <Html position={[0, 7.1, 0]} center distanceFactor={26} zIndexRange={[10, 0]}>
          <div className={`scene-label ${isSelected ? 'selected' : ''}`}>
            <span>{node.id}</span>
            <span className="tabular" style={{ color: '#00e5a0', marginLeft: 6 }}>
              {displayKwh} kWh
            </span>
          </div>
        </Html>
      )}
    </group>
  );
}
