import React, { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { QUEUE_SLOTS, SUBSTATION_POS } from './cityLayout';
import { EV_STATES } from './evSimulationEngine';
import { getBayNumberTexture, getSolarTexture } from './proceduralTextures';
import ChargerUnit from './ChargerUnit';

const STATUS_COLORS = {
  available: '#16a34a',
  occupied: '#2563eb',
  throttled: '#d97706',
  unavailable: '#dc2626',
};

function ChargingBayAndPedestal({
  bay,
  chargerState,
  vehicleInBay,
  isSelectedCharger,
  isSelectedBay,
  showChargers = true,
  onSelectCharger,
  onSelectBay,
  onHover,
  isPlaying = true,
  reducedMotion = false,
}) {
  const statusKey =
    chargerState?.status === 'unavailable'
      ? 'unavailable'
      : chargerState?.pausedReason
        ? 'paused'
        : chargerState?.throttledReason
          ? 'throttled'
          : chargerState?.status || 'available';

  const badgeColor = STATUS_COLORS[statusKey] || '#d97706';
  const bayTex = useMemo(
    () => getBayNumberTexture(bay.bayNumber, chargerState?.status || 'available'),
    [bay.bayNumber, chargerState?.status]
  );

  const isConnectingOrCharging =
    vehicleInBay &&
    (vehicleInBay.state === EV_STATES.CONNECTING ||
      vehicleInBay.state === EV_STATES.CHARGING ||
      vehicleInBay.state === EV_STATES.PAUSED);

  const isActivelyCharging = vehicleInBay && vehicleInBay.state === EV_STATES.CHARGING;

  const pulseRef = useRef(null);
  const pulsePhaseRef = useRef(0);
  const cableCurve = useMemo(() => {
    const start = new THREE.Vector3(bay.pedestalX, 0.72, bay.pedestalZ);
    const portZ = bay.row === 'north' ? bay.z - 0.65 : bay.z + 0.65;
    const end = new THREE.Vector3(bay.x + 0.42, 0.38, portZ);
    const mid = new THREE.Vector3(
      (start.x + end.x) * 0.5 + 0.16,
      0.46,
      (start.z + end.z) * 0.5
    );
    return new THREE.QuadraticBezierCurve3(start, mid, end);
  }, [bay]);

  const cableGeo = useMemo(() => new THREE.TubeGeometry(cableCurve, 14, 0.032, 6, false), [cableCurve]);

  useFrame((_, delta) => {
    if (pulseRef.current && isActivelyCharging) {
      if (isPlaying && !reducedMotion) {
        pulsePhaseRef.current = (pulsePhaseRef.current + Math.min(delta, 0.05) * 0.9) % 1;
      }
      const pt = cableCurve.getPoint(pulsePhaseRef.current);
      pulseRef.current.position.copy(pt);
    }
  });

  const wheelStopZ = bay.row === 'north' ? bay.z - 1.15 : bay.z + 1.15;

  return (
    <group>
      {/* Numbered Parking Bay Surface */}
      <mesh
        position={[bay.x, 0.072, bay.z]}
        rotation={[-Math.PI / 2, 0, bay.row === 'north' ? 0 : Math.PI]}
        receiveShadow
        onClick={(e) => {
          e.stopPropagation();
          onSelectBay?.(bay.bayId);
        }}
        onPointerOver={(e) => {
          e.stopPropagation();
          document.body.style.cursor = 'pointer';
          onHover?.({
            kind: 'bay',
            id: bay.bayId,
            title: `${bay.bayId} · ${bay.chargerId}`,
            subtitle:
              chargerState?.status === 'occupied'
                ? `Occupied by ${chargerState.activeVehicleId} (${chargerState.currentPowerKw} kW)`
                : `${bay.ratedKw} kW ${bay.connectorType} · ${chargerState?.status || 'available'}`,
          });
        }}
        onPointerOut={() => {
          document.body.style.cursor = 'auto';
          onHover?.(null);
        }}
      >
        <planeGeometry args={[1.95, 2.75]} />
        <meshStandardMaterial map={bayTex} roughness={0.85} />
      </mesh>

      {/* Bay Selection Outline */}
      {isSelectedBay && (
        <mesh position={[bay.x, 0.08, bay.z]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[1.25, 1.4, 4]} />
          <meshBasicMaterial color="#2563eb" />
        </mesh>
      )}

      {/* Concrete Wheel Stop */}
      <mesh position={[bay.x, 0.12, wheelStopZ]} castShadow receiveShadow>
        <boxGeometry args={[1.35, 0.1, 0.18]} />
        <meshStandardMaterial color="#cbd5e1" roughness={0.8} />
      </mesh>

      {/* Sculpted EV Fast-Charging Kiosk Beside Bay */}
      {showChargers && (
        <group position={[bay.pedestalX, 0.06, bay.pedestalZ]}>
          <ChargerUnit
            chargerId={bay.chargerId}
            ratedKw={bay.ratedKw}
            statusKey={statusKey}
            badgeColor={badgeColor}
            facingSign={bay.row === 'north' ? 1 : -1}
            isSelected={isSelectedCharger}
            isConnected={isConnectingOrCharging}
            onClick={(e) => {
              e.stopPropagation();
              onSelectCharger?.(bay.chargerId);
            }}
            onPointerOver={(e) => {
              e.stopPropagation();
              document.body.style.cursor = 'pointer';
              onHover?.({
                kind: 'charger',
                id: bay.chargerId,
                title: `${bay.chargerId} (${bay.ratedKw} kW ${bay.connectorType})`,
                subtitle:
                  chargerState?.status === 'occupied'
                    ? `Serving ${chargerState.activeVehicleId} · ${chargerState.currentPowerKw} kW`
                    : chargerState?.status === 'unavailable'
                      ? 'Unavailable (Maintenance)'
                      : `Available at ${bay.bayId}`,
              });
            }}
            onPointerOut={() => {
              document.body.style.cursor = 'auto';
              onHover?.(null);
            }}
          />
        </group>
      )}

      {/* Physical Charging Cable & Restrained Animated Energy Pulse when Connected/Charging */}
      {showChargers && isConnectingOrCharging && (
        <group>
          <mesh geometry={cableGeo} castShadow>
            <meshStandardMaterial color="#1e293b" roughness={0.65} />
          </mesh>
          {isActivelyCharging && (
            <mesh ref={pulseRef}>
              <sphereGeometry args={[0.075, 10, 10]} />
              <meshBasicMaterial color={chargerState?.throttledReason ? '#d97706' : '#16a34a'} />
            </mesh>
          )}
        </group>
      )}
    </group>
  );
}

/**
 * Central EV Charging Plaza & Grid Coordination Hub:
 * - Concrete plaza apron with entry & exit road cuts
 * - Designated numbered waiting queue slots (QUEUE-01..03)
 * - 8 numbered parking bays with sculpted ChargerUnit kiosks
 * - Overhead solar canopy over fast DC bays
 * - Grid Transformer, Stationary Battery & Central Coordination Beacon Hub
 */
export default function ChargingPlaza({
  chargers = [],
  vehicles = [],
  selection = null,
  isPlaying = true,
  reducedMotion = false,
  showChargers = true,
  onSelectCharger,
  onSelectBay,
  onSelectHub,
  onHover,
}) {
  const solarTex = useMemo(() => getSolarTexture(), []);
  const hubRingRef = useRef(null);

  useFrame((_, delta) => {
    if (hubRingRef.current && isPlaying && !reducedMotion) {
      hubRingRef.current.rotation.z += Math.min(delta, 0.05) * 0.45;
    }
  });

  const chargerMap = useMemo(() => {
    const map = {};
    chargers.forEach((c) => {
      map[c.chargerId] = c;
    });
    return map;
  }, [chargers]);

  const vehicleByBay = useMemo(() => {
    const map = {};
    vehicles.forEach((v) => {
      if (v.assignedBayId) map[v.assignedBayId] = v;
    });
    return map;
  }, [vehicles]);

  return (
    <group>
      {/* Concrete Charging Plaza Pad */}
      <mesh position={[0, 0.045, 0]} receiveShadow>
        <boxGeometry args={[20.8, 0.05, 13.8]} />
        <meshStandardMaterial color="#e7e5de" roughness={0.86} />
      </mesh>

      {/* Asphalt Central Drive Aisle & Entry/Exit Aprons */}
      <mesh position={[0.2, 0.073, 0.0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[15.8, 3.0]} />
        <meshStandardMaterial color="#3b4758" roughness={0.88} />
      </mesh>
      {/* West Entry Lane connecting Main Ave (Z=10.5) into Queue & Drive Aisle */}
      <mesh position={[-7.0, 0.073, 4.2]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[2.5, 11.2]} />
        <meshStandardMaterial color="#3b4758" roughness={0.88} />
      </mesh>
      {/* East Exit Lane connecting Drive Aisle back to Main Ave (Z=10.5) */}
      <mesh position={[7.4, 0.073, 4.2]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[2.5, 11.2]} />
        <meshStandardMaterial color="#3b4758" roughness={0.88} />
      </mesh>

      {/* Painted Directional Lane Guides (Entry -> Aisle -> Exit) */}
      <group position={[0, 0.077, 0]}>
        {/* Dashed guide along Central Drive Aisle */}
        {[-5.2, -3.2, -1.2, 0.8, 2.8, 4.8].map((ax) => (
          <mesh key={`aisle_dash_${ax}`} position={[ax, 0, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <planeGeometry args={[0.9, 0.1]} />
            <meshBasicMaterial color="#e2e8f0" transparent opacity={0.7} />
          </mesh>
        ))}
        {/* Entry arrows pointing North (-Z) into plaza */}
        {[8.4, 6.2].map((ez) => (
          <mesh key={`entry_arrow_${ez}`} position={[-7.0, 0, ez]} rotation={[-Math.PI / 2, 0, 0]} scale={[1, 1, 0.06]}>
            <coneGeometry args={[0.32, 0.55, 3]} />
            <meshBasicMaterial color="#d7fc70" transparent opacity={0.85} />
          </mesh>
        ))}
        {/* Central aisle arrows pointing East (+X) toward bays and exit */}
        {[-2.2, 3.8].map((ax) => (
          <mesh key={`aisle_arrow_${ax}`} position={[ax, 0, 0]} rotation={[-Math.PI / 2, 0, -Math.PI / 2]} scale={[1, 1, 0.06]}>
            <coneGeometry args={[0.28, 0.5, 3]} />
            <meshBasicMaterial color="#d7fc70" transparent opacity={0.8} />
          </mesh>
        ))}
        {/* Exit arrows pointing South (+Z) back onto Main Ave */}
        {[3.2, 6.4].map((ez) => (
          <mesh key={`exit_arrow_${ez}`} position={[7.4, 0, ez]} rotation={[-Math.PI / 2, 0, Math.PI]} scale={[1, 1, 0.06]}>
            <coneGeometry args={[0.32, 0.55, 3]} />
            <meshBasicMaterial color="#f8fafc" transparent opacity={0.85} />
          </mesh>
        ))}
      </group>

      {/* Designated Waiting Queue Stalls (QUEUE-01..03) */}
      {QUEUE_SLOTS.map((slot) => (
        <group key={slot.id} position={[slot.x, 0.076, slot.z]}>
          <mesh rotation={[-Math.PI / 2, 0, 0]}>
            <planeGeometry args={[1.65, 2.25]} />
            <meshBasicMaterial color="#f59e0b" transparent opacity={0.18} />
          </mesh>
        </group>
      ))}

      {/* Queue Area Signpost */}
      <group position={[-8.6, 0.07, 2.4]}>
        <mesh position={[0, 0.55, 0]} castShadow>
          <cylinderGeometry args={[0.04, 0.05, 1.1, 8]} />
          <meshStandardMaterial color="#475569" metalness={0.5} roughness={0.5} />
        </mesh>
        <mesh position={[0, 1.1, 0]} castShadow>
          <boxGeometry args={[0.1, 0.42, 0.72]} />
          <meshStandardMaterial color="#1e3a5f" roughness={0.4} />
        </mesh>
      </group>

      {/* Solar Canopy Over North Fast-Charge Row (BAY-01..04) */}
      <group position={[0.6, 0.07, -4.15]}>
        {[-4.2, 0.6, 5.4].map((px, idx) => (
          <mesh key={idx} position={[px, 1.35, 0]} castShadow>
            <cylinderGeometry args={[0.1, 0.12, 2.7, 8]} />
            <meshStandardMaterial color="#475569" roughness={0.45} metalness={0.65} />
          </mesh>
        ))}
        <mesh position={[0.6, 2.75, 0.45]} rotation={[0.08, 0, 0]} castShadow receiveShadow>
          <boxGeometry args={[11.4, 0.14, 3.6]} />
          <meshStandardMaterial color="#f1f5f9" roughness={0.45} metalness={0.2} />
        </mesh>
        <mesh position={[0.6, 2.84, 0.45]} rotation={[0.08, 0, 0]}>
          <boxGeometry args={[10.8, 0.05, 3.1]} />
          <meshStandardMaterial map={solarTex} roughness={0.28} metalness={0.65} />
        </mesh>
      </group>

      {/* 8 Numbered EV Parking Bays + Adjacent Sculpted Charger Kiosks */}
      {chargers.map((bay) => (
        <ChargingBayAndPedestal
          key={bay.bayId}
          bay={bay}
          chargerState={chargerMap[bay.chargerId]}
          vehicleInBay={vehicleByBay[bay.bayId]}
          isSelectedCharger={selection?.kind === 'charger' && selection.id === bay.chargerId}
          isSelectedBay={selection?.kind === 'bay' && selection.id === bay.bayId}
          showChargers={showChargers}
          isPlaying={isPlaying}
          reducedMotion={reducedMotion}
          onSelectCharger={onSelectCharger}
          onSelectBay={onSelectBay}
          onHover={onHover}
        />
      ))}

      {/* Grid Transformer, Battery Storage & Architectural Coordination Hub (East side of Plaza) */}
      <group
        position={[SUBSTATION_POS.x, 0.07, SUBSTATION_POS.z]}
        onClick={(e) => {
          e.stopPropagation();
          onSelectHub?.();
        }}
        onPointerOver={(e) => {
          e.stopPropagation();
          document.body.style.cursor = 'pointer';
          onHover?.({
            kind: 'hub',
            id: 'GRID-SUBSTATION',
            title: 'Grid Substation & Coordination Hub',
            subtitle: 'Transformer, stationary battery & FL aggregator node',
          });
        }}
        onPointerOut={() => {
          document.body.style.cursor = 'auto';
          onHover?.(null);
        }}
      >
        {selection?.kind === 'hub' && (
          <mesh position={[0, 0.03, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[2.3, 2.55, 28]} />
            <meshBasicMaterial color="#15803d" />
          </mesh>
        )}

        {/* Substation concrete plinth */}
        <mesh position={[0, 0.08, 0]} receiveShadow castShadow>
          <boxGeometry args={[2.7, 0.16, 4.4]} />
          <meshStandardMaterial color="#cbd5e1" roughness={0.8} />
        </mesh>

        {/* Main Step-Down Transformer Unit */}
        <mesh position={[0, 0.72, -1.0]} castShadow receiveShadow>
          <boxGeometry args={[1.65, 1.15, 1.5]} />
          <meshStandardMaterial color="#64748b" roughness={0.45} metalness={0.45} />
        </mesh>
        {[-0.5, 0, 0.5].map((fz, i) => (
          <mesh key={i} position={[0.88, 0.72, -1.0 + fz * 0.6]} castShadow>
            <boxGeometry args={[0.16, 0.9, 0.12]} />
            <meshStandardMaterial color="#475569" roughness={0.4} metalness={0.6} />
          </mesh>
        ))}

        {/* Battery Storage Cabinets */}
        <mesh position={[0, 0.64, 1.05]} castShadow receiveShadow>
          <boxGeometry args={[1.65, 0.98, 1.65]} />
          <meshStandardMaterial color="#f8fafc" roughness={0.4} metalness={0.18} />
        </mesh>
        <mesh position={[0, 1.16, 1.05]}>
          <boxGeometry args={[1.5, 0.08, 1.5]} />
          <meshStandardMaterial color="#15803d" roughness={0.35} />
        </mesh>

        {/* Architectural Coordinator Beacon Tower */}
        <group position={[0, 1.3, -1.0]}>
          <mesh position={[0, 0.55, 0]} castShadow>
            <cylinderGeometry args={[0.28, 0.38, 1.1, 16]} />
            <meshStandardMaterial color="#334155" roughness={0.38} metalness={0.55} />
          </mesh>
          <mesh position={[0, 1.25, 0]}>
            <cylinderGeometry args={[0.18, 0.22, 0.34, 16]} />
            <meshStandardMaterial
              color="#15803d"
              emissive="#15803d"
              emissiveIntensity={0.6}
              roughness={0.3}
            />
          </mesh>
          <mesh ref={hubRingRef} position={[0, 1.25, 0]} rotation={[Math.PI / 2, 0, 0]}>
            <torusGeometry args={[0.42, 0.025, 8, 28]} />
            <meshStandardMaterial color="#2563eb" emissive="#2563eb" emissiveIntensity={0.4} />
          </mesh>
        </group>
      </group>

      {/* Visible Feeder Conduit Strip linking Substation to Charging Rows */}
      <mesh position={[3.2, 0.075, -4.45]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[11.2, 0.16]} />
        <meshBasicMaterial color="#15803d" transparent opacity={0.55} />
      </mesh>
      <mesh position={[3.2, 0.075, 4.45]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[11.2, 0.16]} />
        <meshBasicMaterial color="#2563eb" transparent opacity={0.45} />
      </mesh>
      <mesh position={[8.6, 0.075, 0.0]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[0.16, 9.05]} />
        <meshBasicMaterial color="#15803d" transparent opacity={0.5} />
      </mesh>
    </group>
  );
}
