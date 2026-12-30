import React, { useMemo } from 'react';
import * as THREE from 'three';

const geometryCache = new Map();

/**
 * Build sculpted automotive silhouette geometries (side profile extruded along X width)
 * for distinct EV classes so zero vehicles look like plain rectangular boxes.
 */
function getCarGeometries(variant = 'sedan', spec = {}) {
  const len = spec.bodyLen || 1.92;
  const width = spec.bodyW || 0.96;
  const bodyH = spec.bodyH || 0.44;
  const cabH = spec.cabH || 0.34;
  const key = `car_geo_${variant}_${len}_${width}_${bodyH}_${cabH}`;
  if (geometryCache.has(key)) return geometryCache.get(key);

  const halfL = len * 0.5;
  const totalH = bodyH + cabH;

  // Lower sculpted body profile (in Z-Y plane, later rotated so Z is forward length)
  const bodyShape = new THREE.Shape();
  if (variant === 'delivery_van') {
    bodyShape.moveTo(-halfL, 0.14);
    bodyShape.lineTo(halfL - 0.08, 0.14);
    bodyShape.quadraticCurveTo(halfL + 0.02, 0.18, halfL + 0.01, 0.38);
    bodyShape.lineTo(halfL - 0.18, totalH * 0.94);
    bodyShape.quadraticCurveTo(halfL - 0.25, totalH, halfL - 0.42, totalH);
    bodyShape.lineTo(-halfL + 0.08, totalH);
    bodyShape.quadraticCurveTo(-halfL, totalH, -halfL, totalH - 0.12);
    bodyShape.lineTo(-halfL, 0.14);
  } else if (variant === 'suv') {
    bodyShape.moveTo(-halfL, 0.14);
    bodyShape.lineTo(halfL - 0.05, 0.14);
    bodyShape.quadraticCurveTo(halfL + 0.02, 0.24, halfL - 0.02, bodyH * 0.88);
    bodyShape.lineTo(halfL * 0.42, bodyH * 0.98);
    bodyShape.lineTo(halfL * 0.15, totalH);
    bodyShape.lineTo(-halfL * 0.72, totalH);
    bodyShape.quadraticCurveTo(-halfL * 0.94, totalH * 0.94, -halfL + 0.02, bodyH * 0.96);
    bodyShape.lineTo(-halfL, 0.14);
  } else if (variant === 'compact' || variant === 'hatchback') {
    bodyShape.moveTo(-halfL, 0.12);
    bodyShape.lineTo(halfL - 0.04, 0.12);
    bodyShape.quadraticCurveTo(halfL + 0.03, 0.22, halfL - 0.03, bodyH * 0.82);
    bodyShape.lineTo(halfL * 0.44, bodyH * 0.94);
    bodyShape.lineTo(halfL * 0.12, totalH);
    bodyShape.lineTo(-halfL * 0.56, totalH);
    bodyShape.quadraticCurveTo(-halfL * 0.88, bodyH * 1.05, -halfL + 0.02, bodyH * 0.78);
    bodyShape.lineTo(-halfL, 0.12);
  } else {
    // Sleek aero sedan / fleet_ev
    bodyShape.moveTo(-halfL, 0.12);
    bodyShape.lineTo(halfL - 0.04, 0.12);
    bodyShape.quadraticCurveTo(halfL + 0.04, 0.2, halfL - 0.04, bodyH * 0.78);
    bodyShape.lineTo(halfL * 0.45, bodyH * 0.92);
    bodyShape.lineTo(halfL * 0.12, totalH);
    bodyShape.lineTo(-halfL * 0.36, totalH);
    bodyShape.lineTo(-halfL * 0.76, bodyH * 0.94);
    bodyShape.lineTo(-halfL + 0.02, bodyH * 0.84);
    bodyShape.lineTo(-halfL, 0.12);
  }

  const bodyGeo = new THREE.ExtrudeGeometry(bodyShape, {
    depth: width * 0.88,
    bevelEnabled: true,
    bevelThickness: 0.045,
    bevelSize: 0.035,
    bevelSegments: 3,
    curveSegments: 10,
  });
  // Center extruded depth on X and orient profile along Z (forward) and Y (up)
  bodyGeo.translate(0, 0, -(width * 0.88) / 2);
  bodyGeo.rotateY(Math.PI / 2);
  bodyGeo.computeVertexNormals();

  // Greenhouse / panoramic glass canopy slightly inset
  const glassShape = new THREE.Shape();
  const gTop = totalH - 0.025;
  const gBase = bodyH * 0.88;
  if (variant === 'delivery_van') {
    glassShape.moveTo(halfL * 0.25, gBase + 0.04);
    glassShape.lineTo(halfL - 0.08, gBase + 0.04);
    glassShape.lineTo(halfL - 0.22, gTop);
    glassShape.lineTo(halfL * 0.25, gTop);
    glassShape.closePath();
  } else {
    glassShape.moveTo(-halfL * 0.68, gBase);
    glassShape.lineTo(halfL * 0.4, gBase);
    glassShape.lineTo(halfL * 0.12, gTop);
    glassShape.lineTo(-halfL * 0.42, gTop);
    glassShape.closePath();
  }

  const glassGeo = new THREE.ExtrudeGeometry(glassShape, {
    depth: width * 0.78,
    bevelEnabled: true,
    bevelThickness: 0.02,
    bevelSize: 0.015,
    bevelSegments: 2,
  });
  glassGeo.translate(0, 0, -(width * 0.78) / 2);
  glassGeo.rotateY(Math.PI / 2);
  glassGeo.computeVertexNormals();

  const built = { bodyGeo, glassGeo };
  geometryCache.set(key, built);
  return built;
}

/**
 * Sculpted, multi-part 3D electric vehicle assembly:
 * - Beveled aerodynamic extruded silhouette (distinct per vehicle class)
 * - Recessed greenhouse glazing with clearcoat
 * - 4 alloy-rim wheels with wheel-arch flares
 * - LED headlight bar, tail light bar, side mirrors, charge port indicator, roof status bar
 */
export default function CarModel({
  variant = 'sedan',
  spec = {},
  color = '#cbd5e1',
  statusColor = '#16a34a',
  isNight = false,
  isCharging = false,
  wheelRefs = null,
  indicatorMatRef = null,
  scale = 1,
}) {
  const len = spec.bodyLen || 1.92;
  const width = spec.bodyW || 0.96;
  const bodyH = spec.bodyH || 0.44;
  const cabH = spec.cabH || 0.34;
  const cabOffset = spec.cabOffset ?? -0.06;

  const { bodyGeo, glassGeo } = useMemo(
    () => getCarGeometries(variant, { bodyLen: len, bodyW: width, bodyH, cabH }),
    [variant, len, width, bodyH, cabH]
  );

  const wheelPositions = useMemo(() => {
    const wx = width * 0.47;
    const wz = len * 0.31;
    return [
      [-wx, 0.15, wz],
      [wx, 0.15, wz],
      [-wx, 0.15, -wz],
      [wx, 0.15, -wz],
    ];
  }, [width, len]);

  return (
    <group scale={scale}>
      {/* Sculpted Beveled Body Shell */}
      <mesh geometry={bodyGeo} castShadow receiveShadow>
        <meshPhysicalMaterial
          color={color}
          roughness={0.28}
          metalness={0.48}
          clearcoat={0.92}
          clearcoatRoughness={0.12}
        />
      </mesh>

      {/* Panoramic Tinted Glass Greenhouse */}
      <mesh geometry={glassGeo} castShadow>
        <meshPhysicalMaterial
          color="#16202e"
          roughness={0.12}
          metalness={0.75}
          clearcoat={1.0}
          clearcoatRoughness={0.08}
        />
      </mesh>

      {/* Lower Aero Rocker Trim */}
      <mesh position={[0, 0.13, 0]} castShadow>
        <boxGeometry args={[width * 0.95, 0.06, len * 0.94]} />
        <meshStandardMaterial color="#1e293b" roughness={0.65} metalness={0.35} />
      </mesh>

      {/* Side Mirrors */}
      {[-1, 1].map((side) => (
        <mesh
          key={`mirror_${side}`}
          position={[side * (width * 0.49), bodyH * 0.92, len * 0.16]}
          castShadow
        >
          <boxGeometry args={[0.09, 0.055, 0.07]} />
          <meshStandardMaterial color={color} roughness={0.3} metalness={0.45} />
        </mesh>
      ))}

      {/* Front LED Headlight Lightbar */}
      <mesh position={[0, 0.29, len * 0.5 + 0.012]}>
        <boxGeometry args={[width * 0.78, 0.055, 0.025]} />
        <meshStandardMaterial
          color="#f8fafc"
          emissive="#e0f2fe"
          emissiveIntensity={isNight ? 2.2 : 0.85}
        />
      </mesh>

      {/* Rear LED Tail Light Strip */}
      <mesh position={[0, 0.32, -len * 0.5 - 0.012]}>
        <boxGeometry args={[width * 0.78, 0.05, 0.025]} />
        <meshStandardMaterial
          color="#ef4444"
          emissive="#ef4444"
          emissiveIntensity={isNight ? 1.6 : 0.85}
        />
      </mesh>

      {/* Charge Port Illuminated Ring (Right Rear Quarter) */}
      <mesh position={[width * 0.48, 0.34, -len * 0.28]} rotation={[0, Math.PI / 2, 0]}>
        <ringGeometry args={[0.032, 0.055, 16]} />
        <meshBasicMaterial color={isCharging ? '#16a34a' : '#64748b'} side={THREE.DoubleSide} />
      </mesh>

      {/* Roof Semantic Coordinator Indicator */}
      <mesh position={[0, bodyH + cabH + 0.03, cabOffset]}>
        <boxGeometry args={[0.32, 0.036, 0.12]} />
        <meshStandardMaterial
          ref={indicatorMatRef}
          color={statusColor}
          emissive={statusColor}
          emissiveIntensity={0.65}
          roughness={0.35}
        />
      </mesh>

      {/* 4 Detailed Wheels + Wheel Arch Flares + Alloy Rims */}
      {wheelPositions.map((wp, idx) => (
        <group key={`wh_${idx}`} position={wp}>
          {/* Wheel Arch Flare */}
          <mesh position={[wp[0] > 0 ? -0.02 : 0.02, 0.05, 0]} rotation={[0, 0, Math.PI / 2]}>
            <cylinderGeometry args={[0.19, 0.19, 0.11, 14, 1, false, 0, Math.PI]} />
            <meshStandardMaterial color="#181a1f" roughness={0.78} />
          </mesh>
          {/* Rotating Tire + Metallic Rim */}
          <group
            ref={(el) => {
              if (wheelRefs?.current) {
                wheelRefs.current[idx] = el;
              }
            }}
          >
            <mesh rotation={[0, 0, Math.PI / 2]} castShadow>
              <cylinderGeometry args={[0.15, 0.15, 0.1, 16]} />
              <meshStandardMaterial color="#17191d" roughness={0.86} />
            </mesh>
            <mesh rotation={[0, 0, Math.PI / 2]}>
              <cylinderGeometry args={[0.095, 0.095, 0.106, 12]} />
              <meshStandardMaterial color="#cbd5e1" roughness={0.25} metalness={0.82} />
            </mesh>
            <mesh rotation={[0, 0, Math.PI / 2]}>
              <cylinderGeometry args={[0.032, 0.032, 0.112, 10]} />
              <meshStandardMaterial color={statusColor} roughness={0.3} metalness={0.6} />
            </mesh>
          </group>
        </group>
      ))}
    </group>
  );
}
