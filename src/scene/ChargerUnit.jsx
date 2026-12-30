import React, { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import SceneModel from './SceneModel';

let kioskBodyGeo = null;
function getKioskBodyGeo() {
  if (kioskBodyGeo) return kioskBodyGeo;
  const shape = new THREE.Shape();
  shape.moveTo(-0.16, 0);
  shape.lineTo(0.16, 0);
  shape.lineTo(0.14, 0.94);
  shape.quadraticCurveTo(0.12, 1.06, 0.0, 1.08);
  shape.lineTo(-0.12, 1.05);
  shape.quadraticCurveTo(-0.16, 1.02, -0.16, 0.9);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.24,
    bevelEnabled: true,
    bevelThickness: 0.02,
    bevelSize: 0.018,
    bevelSegments: 2,
  });
  geo.translate(0, 0, -0.12);
  geo.rotateY(Math.PI / 2);
  geo.computeVertexNormals();
  kioskBodyGeo = geo;
  return geo;
}

function createChargerScreenTexture(chargerId, ratedKw, statusColor, statusText) {
  const canvas = document.createElement('canvas');
  canvas.width = 160;
  canvas.height = 192;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, 160, 192);

  // Top status strip
  ctx.fillStyle = statusColor;
  ctx.fillRect(0, 0, 160, 18);

  ctx.fillStyle = '#f8fafc';
  ctx.font = '700 22px JetBrains Mono, monospace';
  ctx.textAlign = 'center';
  ctx.fillText(chargerId, 80, 56);

  ctx.fillStyle = '#94a3b8';
  ctx.font = '600 18px Plus Jakarta Sans, sans-serif';
  ctx.fillText(`${ratedKw} kW`, 80, 88);

  // Lightning badge
  ctx.strokeStyle = statusColor;
  ctx.lineWidth = 4;
  ctx.strokeRect(24, 110, 112, 54);
  ctx.fillStyle = statusColor;
  ctx.font = '700 18px Plus Jakarta Sans, sans-serif';
  ctx.fillText(statusText, 80, 144);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Detailed multi-part EV charging kiosk with sculpted metallic enclosure,
 * display screen showing Charger ID + kW rating, holster/nozzle dock, status crown, and base plinth.
 */
export default function ChargerUnit({
  chargerId = 'CHG-01',
  ratedKw = 150,
  statusKey = 'available',
  badgeColor = '#16a34a',
  facingSign = 1,
  isSelected = false,
  isConnected = false,
  onClick,
  onPointerOver,
  onPointerOut,
  scale = 1,
}) {
  const bodyGeo = useMemo(() => getKioskBodyGeo(), []);
  const statusLabel =
    statusKey === 'occupied'
      ? 'CHARGING'
      : statusKey === 'paused'
        ? 'PAUSED'
        : statusKey === 'throttled'
          ? 'LIMITED'
          : statusKey === 'unavailable'
            ? 'OFFLINE'
            : 'READY';

  const screenTex = useMemo(
    () => createChargerScreenTexture(chargerId, ratedKw, badgeColor, statusLabel),
    [chargerId, ratedKw, badgeColor, statusLabel]
  );

  useEffect(() => {
    return () => {
      screenTex.dispose();
    };
  }, [screenTex]);

  return (
    <group
      scale={scale}
      onClick={onClick}
      onPointerOver={onPointerOver}
      onPointerOut={onPointerOut}
    >
      {isSelected && (
        <mesh position={[0, 0.025, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[0.38, 0.48, 22]} />
          <meshBasicMaterial color="#2563eb" />
        </mesh>
      )}

      <group rotation={[0, facingSign > 0 ? 0 : Math.PI, 0]}>
        <SceneModel
          url="/assets/models/chargers/dc-fast-charger.glb"
          width={0.84}
          height={1.2}
          depth={0.65}
          fallback={
            <group>
              {/* Chamfered Concrete/Steel Plinth */}
              <mesh position={[0, 0.06, 0]} castShadow receiveShadow>
                <boxGeometry args={[0.42, 0.12, 0.42]} />
                <meshStandardMaterial color="#475569" roughness={0.65} metalness={0.35} />
              </mesh>

              {/* Sculpted Charging Kiosk Housing */}
              <mesh geometry={bodyGeo} position={[0, 0.12, 0]} castShadow receiveShadow>
                <meshPhysicalMaterial
                  color={ratedKw >= 150 ? '#f1f5f9' : '#e2e8f0'}
                  roughness={0.34}
                  metalness={0.28}
                  clearcoat={0.4}
                />
              </mesh>

              {/* Dark Brushed Side Accent Core */}
              <mesh position={[0, 0.62, 0]} castShadow>
                <boxGeometry args={[0.31, 0.86, 0.24]} />
                <meshStandardMaterial color="#1e293b" roughness={0.42} metalness={0.55} />
              </mesh>
            </group>
          }
        />
      </group>

      {/* Illuminated Display Panel with Charger Identifier & Rating */}
      <mesh position={[0, 0.78, facingSign * 0.175]} rotation={[0, facingSign > 0 ? 0 : Math.PI, 0]}>
        <planeGeometry args={[0.21, 0.26]} />
        <meshBasicMaterial map={screenTex} />
      </mesh>

      {/* Side Cable Holster & Connector Cradle */}
      <group position={[0.17, 0.56, 0]}>
        <mesh castShadow>
          <boxGeometry args={[0.05, 0.18, 0.1]} />
          <meshStandardMaterial color="#334155" roughness={0.5} metalness={0.45} />
        </mesh>
        {!isConnected && (
          <mesh position={[0.03, -0.02, 0.02]} rotation={[0.2, 0, 0]}>
            <cylinderGeometry args={[0.028, 0.035, 0.14, 10]} />
            <meshStandardMaterial color="#0f172a" roughness={0.45} metalness={0.3} />
          </mesh>
        )}
      </group>

      {/* Overhead Status Canopy Lip */}
      <mesh position={[0, 1.21, facingSign * 0.04]} castShadow>
        <boxGeometry args={[0.36, 0.06, 0.44]} />
        <meshStandardMaterial color="#334155" roughness={0.38} metalness={0.5} />
      </mesh>

      {/* Semantic LED Status Crown */}
      <mesh position={[0, 1.16, 0]}>
        <boxGeometry args={[0.32, 0.05, 0.38]} />
        <meshStandardMaterial
          color={badgeColor}
          emissive={badgeColor}
          emissiveIntensity={0.85}
          roughness={0.3}
        />
      </mesh>
    </group>
  );
}
