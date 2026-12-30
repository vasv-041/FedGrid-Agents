import React, { useMemo } from 'react';
import { ROADS, ROAD_WIDTH } from './cityLayout';
import { getRoadMarkingTexture } from './proceduralTextures';

const STREET_TREES = [
  [-16.4, -10.8, 0.92],
  [-16.4, 0.0, 1.0],
  [-16.4, 13.8, 0.88],
  [16.4, -10.8, 0.95],
  [16.4, 0.0, 1.05],
  [16.4, 13.8, 0.9],
  [-4.2, -13.2, 0.9],
  [4.2, -13.2, 0.96],
  [-4.2, 13.4, 0.88],
  [4.2, 13.4, 0.92],
  [-10.4, -8.2, 0.82],
  [10.4, -8.2, 0.82],
];

const STREET_LAMPS = [
  [-11.4, 8.6],
  [-3.2, 8.6],
  [3.2, 8.6],
  [11.4, 8.6],
  [-11.4, -8.6],
  [0.0, -8.6],
  [11.4, -8.6],
  [-11.4, 0.0],
  [11.4, 0.0],
];

function RoadArrow({ position, rotationY }) {
  return (
    <group position={position} rotation={[0, rotationY, 0]}>
      <mesh position={[0, 0.004, 0.12]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[0.16, 0.55]} />
        <meshBasicMaterial color="#e2e8f0" transparent opacity={0.8} />
      </mesh>
      <mesh position={[0, 0.004, -0.22]} rotation={[-Math.PI / 2, 0, Math.PI]}>
        <circleGeometry args={[0.26, 3]} />
        <meshBasicMaterial color="#e2e8f0" transparent opacity={0.8} />
      </mesh>
    </group>
  );
}

/**
 * Crisp architectural urban base: warm-grey landscaped ground, dark asphalt 2-lane road network,
 * directional lane arrows, stone curbs & sidewalks, crosswalks, streetlights, benches, and trees.
 */
export default function CityEnvironment({
  parcels = [],
  halfWidth = 26,
  isNight = false,
  isDusk = false,
  showEnvironment = true,
  simplified = false,
}) {
  const dashTexture = useMemo(() => getRoadMarkingTexture(), []);
  const lampIntensity = isNight ? 1.5 : isDusk ? 0.85 : 0.05;

  return (
    <group>
      {/* Extended warm limestone/earth horizon terrain */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.02, 0]} receiveShadow>
        <planeGeometry args={[Math.max(260, halfWidth * 2 + 40), 260]} />
        <meshStandardMaterial color="#d8d6ce" roughness={0.95} metalness={0.02} />
      </mesh>

      {/* Landscaped green turf pads around outer blocks */}
      {[
        [-19.2, 0, 7.6, 20.0],
        [19.2, 0, 7.6, 20.0],
        [0, -16.8, 26.0, 8.4],
        [0, 16.8, 26.0, 8.4],
      ].map(([gx, gz, gw, gd], idx) => (
        <mesh key={`turf_${idx}`} position={[gx, 0.02, gz]} receiveShadow>
          <boxGeometry args={[gw, 0.05, gd]} />
          <meshStandardMaterial color="#b5c9ac" roughness={0.92} />
        </mesh>
      ))}

      {/* Raised stone sidewalk curbs framing the central charging plaza & outer streets */}
      <mesh position={[0, 0.03, 0]} receiveShadow>
        <boxGeometry args={[23.6, 0.06, 17.6]} />
        <meshStandardMaterial color="#e5e3dc" roughness={0.85} />
      </mesh>

      {/* ==================== ASPHALT ROAD NETWORK ==================== */}
      {/* South Main Boulevard (Entry/Exit Road Z = 10.5) */}
      <mesh position={[0, 0.015, ROADS.southMainZ]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[halfWidth * 2, ROAD_WIDTH]} />
        <meshStandardMaterial color="#364152" roughness={0.88} metalness={0.06} />
      </mesh>
      <mesh position={[0, 0.022, ROADS.southMainZ]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[halfWidth * 2, 0.1]} />
        <meshBasicMaterial map={dashTexture} transparent opacity={0.85} />
      </mesh>

      {/* North Cross Street (Z = -10.5) */}
      <mesh position={[0, 0.015, ROADS.northCrossZ]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[halfWidth * 2, ROAD_WIDTH]} />
        <meshStandardMaterial color="#364152" roughness={0.88} metalness={0.06} />
      </mesh>
      <mesh position={[0, 0.022, ROADS.northCrossZ]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[halfWidth * 2, 0.1]} />
        <meshBasicMaterial map={dashTexture} transparent opacity={0.85} />
      </mesh>

      {parcels.map(({ id, parcel: { x, z, roadZ } }) => {
        const direction = Math.sign(z - roadZ);
        return (
          <group key={id}>
            <mesh position={[x, 0.06, z]} receiveShadow>
              <boxGeometry args={[7.4, 0.1, 7.5]} />
              <meshStandardMaterial color="#b5c9ac" roughness={0.93} />
            </mesh>
            <mesh position={[x, 0.12, z - direction * 4.25]} receiveShadow>
              <boxGeometry args={[7.8, 0.12, 0.75]} />
              <meshStandardMaterial color="#e5e3dc" roughness={0.85} />
            </mesh>
            <mesh position={[x, 0.19, roadZ + direction * 3.25]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
              <planeGeometry args={[1.84, 3.3]} />
              <meshStandardMaterial color="#364152" roughness={0.88} />
            </mesh>
          </group>
        );
      })}

      {/* West Avenue (X = -13.5) */}
      <mesh position={[ROADS.westAveX, 0.016, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[ROAD_WIDTH, 24.2]} />
        <meshStandardMaterial color="#364152" roughness={0.88} metalness={0.06} />
      </mesh>
      <mesh position={[ROADS.westAveX, 0.023, 0]} rotation={[-Math.PI / 2, 0, Math.PI / 2]}>
        <planeGeometry args={[22, 0.1]} />
        <meshBasicMaterial map={dashTexture} transparent opacity={0.85} />
      </mesh>

      {/* East Avenue (X = +13.5) */}
      <mesh position={[ROADS.eastAveX, 0.016, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[ROAD_WIDTH, 24.2]} />
        <meshStandardMaterial color="#364152" roughness={0.88} metalness={0.06} />
      </mesh>
      <mesh position={[ROADS.eastAveX, 0.023, 0]} rotation={[-Math.PI / 2, 0, Math.PI / 2]}>
        <planeGeometry args={[22, 0.1]} />
        <meshBasicMaterial map={dashTexture} transparent opacity={0.85} />
      </mesh>

      {/* Directional Road Arrows (Inbound Eastbound, Entry Turn, Exit Merge) */}
      <RoadArrow position={[-18.0, 0.024, ROADS.southMainZ + 0.78]} rotationY={-Math.PI / 2} />
      <RoadArrow position={[-10.2, 0.024, ROADS.southMainZ + 0.78]} rotationY={-Math.PI / 2} />
      <RoadArrow position={[-7.0, 0.024, 8.6]} rotationY={0} />
      <RoadArrow position={[7.4, 0.024, 8.6]} rotationY={Math.PI} />
      <RoadArrow position={[11.2, 0.024, ROADS.southMainZ + 0.78]} rotationY={-Math.PI / 2} />
      <RoadArrow position={[18.5, 0.024, ROADS.southMainZ + 0.78]} rotationY={-Math.PI / 2} />

      {/* Intersection Crosswalks */}
      {[
        [ROADS.westAveX, ROADS.southMainZ],
        [ROADS.eastAveX, ROADS.southMainZ],
        [ROADS.westAveX, ROADS.northCrossZ],
        [ROADS.eastAveX, ROADS.northCrossZ],
      ].map(([ix, iz], idx) => (
        <group key={`xw_${idx}`} position={[ix, 0.024, iz]}>
          {[-0.95, -0.32, 0.32, 0.95].map((stripe, sIdx) => (
            <React.Fragment key={sIdx}>
              <mesh position={[stripe, 0, 1.85]} rotation={[-Math.PI / 2, 0, 0]}>
                <planeGeometry args={[0.26, 0.45]} />
                <meshBasicMaterial color="#f1f5f9" transparent opacity={0.78} />
              </mesh>
              <mesh position={[stripe, 0, -1.85]} rotation={[-Math.PI / 2, 0, 0]}>
                <planeGeometry args={[0.26, 0.45]} />
                <meshBasicMaterial color="#f1f5f9" transparent opacity={0.78} />
              </mesh>
            </React.Fragment>
          ))}
        </group>
      ))}

      {/* Architectural Trees & Street Benches */}
      {showEnvironment &&
        STREET_TREES.map(([tx, tz, sc], idx) => (
          <group key={`st_tree_${idx}`} position={[tx, 0.05, tz]} scale={sc}>
            <mesh position={[0, 0.45, 0]} castShadow>
              <cylinderGeometry args={[0.1, 0.14, 0.9, 7]} />
              <meshStandardMaterial color="#6b4f3a" roughness={0.92} />
            </mesh>
            <mesh position={[0, 1.25, 0]} castShadow>
              <dodecahedronGeometry args={[0.68, 1]} />
              <meshStandardMaterial color={idx % 2 === 0 ? '#4d7c5b' : '#5f8d68'} roughness={0.82} />
            </mesh>
          </group>
        ))}

      {/* Streetlights (subtle matte slate poles, warm glow only at dusk/night) */}
      {showEnvironment &&
        !simplified &&
        STREET_LAMPS.map(([lx, lz], idx) => (
          <group key={`sl_${idx}`} position={[lx, 0.06, lz]}>
            <mesh position={[0, 0.85, 0]} castShadow>
              <cylinderGeometry args={[0.04, 0.06, 1.7, 8]} />
              <meshStandardMaterial color="#475569" roughness={0.5} metalness={0.55} />
            </mesh>
            <mesh position={[0, 1.72, 0]}>
              <sphereGeometry args={[0.11, 10, 10]} />
              <meshStandardMaterial
                color="#fef3c7"
                emissive="#f59e0b"
                emissiveIntensity={lampIntensity}
                roughness={0.3}
              />
            </mesh>
          </group>
        ))}
    </group>
  );
}
