import React, { useEffect, useMemo, useState } from 'react';
import * as THREE from 'three';
import SceneModel from './SceneModel';
import { getSolarTexture, getWindowTexture } from './proceduralTextures';

const POLICY_COLOR = {
  cost_first: '#2563eb',
  green_first: '#15803d',
  battery_preserving: '#b45309',
};

function createBuildingLabelTexture(nodeId, kwhText, policyColor) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 68;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
  ctx.strokeStyle = policyColor;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(6, 6, 244, 56, 10);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#181a1f';
  ctx.font = '600 20px Plus Jakarta Sans, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(nodeId.slice(0, 18), 128, 30);

  ctx.fillStyle = '#15803d';
  ctx.font = '600 17px JetBrains Mono, monospace';
  ctx.fillText(kwhText, 128, 52);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Architectural miniature perimeter buildings representing energy-consuming site nodes.
 * Uses calm stone, brick, and glass daylight finishes with no neon windows.
 */
export default function CityBuilding({
  node,
  currentKwh,
  isSelected,
  showLabels = false,
  onSelect,
  onHover,
}) {
  const [hovered, setHovered] = useState(false);

  const windowTex = useMemo(() => getWindowTexture(node.node_type), [node.node_type]);
  const solarTex = useMemo(() => getSolarTexture(), []);

  const parcel = node.parcel || { x: node.position.x, z: node.position.z, rotY: 0, seed: 1 };
  const heightVariance = 0.9 + ((parcel.seed % 4) * 0.08);

  const policyHex = POLICY_COLOR[node.policy] || '#2563eb';
  const displayKwh = `${(currentKwh ?? node.avg_kwh).toFixed(1)} kWh`;

  const shouldShowLabel = showLabels || isSelected;
  const labelTex = useMemo(() => {
    if (!shouldShowLabel) return null;
    return createBuildingLabelTexture(node.id, displayKwh, isSelected ? '#15803d' : policyHex);
  }, [shouldShowLabel, node.id, displayKwh, isSelected, policyHex]);

  useEffect(() => {
    return () => {
      if (labelTex) labelTex.dispose();
    };
  }, [labelTex]);

  const labelHeight =
    node.node_type === 'office'
      ? 5.6 * heightVariance + 1.0
      : node.node_type === 'apartment'
        ? 4.4 * heightVariance + 1.0
        : 3.4;

  return (
    <group
      position={[parcel.x, 0.04, parcel.z]}
      rotation={[0, parcel.rotY, 0]}
      onClick={(e) => {
        e.stopPropagation();
        onSelect?.(node);
      }}
      onPointerOver={(e) => {
        e.stopPropagation();
        setHovered(true);
        document.body.style.cursor = 'pointer';
        onHover?.({
          kind: 'building',
          id: node.id,
          title: `${node.id} (${node.node_type.replace('_', ' ')})`,
          subtitle: `Demand: ${displayKwh} · Policy: ${node.policy.replace('_', ' ')}`,
        });
      }}
      onPointerOut={() => {
        setHovered(false);
        document.body.style.cursor = 'auto';
        onHover?.(null);
      }}
    >
      {/* Stone sidewalk base */}
      <mesh position={[0, 0.04, 0]} receiveShadow>
        <boxGeometry args={[5.4, 0.08, 4.6]} />
        <meshStandardMaterial color="#e5e3dc" roughness={0.85} />
      </mesh>

      {/* Subtle Selection Ring */}
      {(isSelected || hovered) && (
        <mesh position={[0, 0.09, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[2.55, 2.75, 4]} />
          <meshBasicMaterial color={isSelected ? '#15803d' : policyHex} />
        </mesh>
      )}

      {/* ==================== APARTMENT BUILDING ==================== */}
      {node.node_type === 'apartment' && (
        <SceneModel
          url={`/assets/models/buildings/building-type-${parcel.seed % 2 ? 'a' : 'e'}.glb`}
          width={4.2}
          height={4.4 * heightVariance}
          depth={3.9}
          lift={0.1}
          fallback={
            <group>
              <mesh position={[0, 0.42, 0]} castShadow receiveShadow>
                <boxGeometry args={[3.4, 0.72, 2.8]} />
                <meshStandardMaterial color="#d6d3cb" roughness={0.82} />
              </mesh>
              <mesh position={[0, 0.78 + 1.55 * heightVariance, 0]} castShadow receiveShadow>
                <boxGeometry args={[2.8, 3.1 * heightVariance, 2.3]} />
                <meshStandardMaterial map={windowTex} roughness={0.68} />
              </mesh>
              {[1.4, 2.2, 3.0].map((by, bi) => (
                <mesh key={bi} position={[0, by * heightVariance, 1.24]} castShadow>
                  <boxGeometry args={[2.1, 0.12, 0.28]} />
                  <meshStandardMaterial color="#cbd5e1" roughness={0.65} />
                </mesh>
              ))}
              <mesh position={[0, 0.84 + 3.1 * heightVariance, 0]} castShadow>
                <boxGeometry args={[2.92, 0.14, 2.42]} />
                <meshStandardMaterial color="#94a3b8" roughness={0.7} />
              </mesh>
              <mesh position={[0.45, 0.98 + 3.1 * heightVariance, 0.1]} rotation={[-0.12, 0, 0]}>
                <boxGeometry args={[1.15, 0.07, 0.95]} />
                <meshStandardMaterial map={solarTex} roughness={0.3} metalness={0.65} />
              </mesh>
            </group>
          }
        />
      )}

      {/* ==================== OFFICE TOWER ==================== */}
      {node.node_type === 'office' && (
        <SceneModel
          url="/assets/models/buildings/commercial/building-skyscraper-a.glb"
          width={4.2}
          height={5.6 * heightVariance}
          depth={3.9}
          lift={0.1}
          fallback={
            <group>
              <mesh position={[0, 0.48, 0]} castShadow receiveShadow>
                <boxGeometry args={[3.6, 0.88, 3.1]} />
                <meshStandardMaterial color="#cbd5e1" roughness={0.45} metalness={0.25} />
              </mesh>
              <mesh position={[-0.25, 0.92 + 2.0 * heightVariance, -0.1]} castShadow receiveShadow>
                <boxGeometry args={[2.3, 4.0 * heightVariance, 2.2]} />
                <meshStandardMaterial map={windowTex} roughness={0.24} metalness={0.55} />
              </mesh>
              <mesh position={[0.8, 0.92 + 1.35 * heightVariance, 0.45]} castShadow receiveShadow>
                <boxGeometry args={[1.1, 2.7 * heightVariance, 1.25]} />
                <meshStandardMaterial color="#94a3b8" roughness={0.3} metalness={0.45} />
              </mesh>
              <mesh position={[-0.25, 0.98 + 4.0 * heightVariance, -0.1]}>
                <boxGeometry args={[2.38, 0.12, 2.28]} />
                <meshStandardMaterial color={policyHex} roughness={0.4} />
              </mesh>
              <mesh position={[-0.35, 1.12 + 4.0 * heightVariance, -0.1]} rotation={[-0.15, 0, 0]}>
                <boxGeometry args={[1.45, 0.08, 1.2]} />
                <meshStandardMaterial map={solarTex} roughness={0.25} metalness={0.65} />
              </mesh>
            </group>
          }
        />
      )}

      {/* ==================== COMMERCIAL / RETAIL BUILDING ==================== */}
      {(node.node_type === 'mall' || node.node_type === 'charging_station' || node.node_type === 'generic' || node.node_type === 'industrial') && (
        <SceneModel
          url={`/assets/models/buildings/commercial/building-${['mall', 'industrial'].includes(node.node_type) ? 'i' : 'a'}.glb`}
          width={4.65}
          height={2.75}
          depth={3.9}
          lift={0.1}
          fallback={
            <group>
              <mesh position={[0, 1.0, -0.25]} castShadow receiveShadow>
                <boxGeometry args={[4.1, 1.9, 2.7]} />
                <meshStandardMaterial map={windowTex} roughness={0.55} />
              </mesh>
              <mesh position={[0, 2.1, -0.25]} castShadow>
                <boxGeometry args={[2.4, 0.34, 1.35]} />
                <meshStandardMaterial color="#64748b" roughness={0.28} metalness={0.5} />
              </mesh>
              <mesh position={[0, 0.88, 1.25]} castShadow>
                <boxGeometry args={[2.2, 0.14, 0.6]} />
                <meshStandardMaterial color="#475569" roughness={0.5} />
              </mesh>
              <mesh position={[0, 1.98, -0.25]}>
                <boxGeometry args={[4.2, 0.1, 2.8]} />
                <meshStandardMaterial color={policyHex} roughness={0.45} />
              </mesh>
            </group>
          }
        />
      )}

      {/* Crisp Sprite Label (Only when Labels toggle is ON or Building Selected) */}
      {labelTex && (
        <sprite position={[0, labelHeight, 0]} scale={[3.3, 0.88, 1]}>
          <spriteMaterial map={labelTex} transparent depthTest={false} />
        </sprite>
      )}
    </group>
  );
}
