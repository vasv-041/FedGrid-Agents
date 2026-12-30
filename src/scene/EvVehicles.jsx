import React, { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { EV_STATES } from './evSimulationEngine';
import CarModel from './CarModel';
import SceneModel from './SceneModel';

const MODEL_BY_VARIANT = {
  compact: 'hatchback-sports',
  sedan: 'sedan',
  suv: 'suv',
  hatchback: 'hatchback-sports',
  delivery_van: 'van',
  fleet_ev: 'sedan-sports',
};

const STATE_INDICATOR_COLOR = {
  [EV_STATES.APPROACHING]: '#64748b',
  [EV_STATES.QUEUED]: '#ff914d',
  [EV_STATES.ASSIGNED]: '#2563eb',
  [EV_STATES.PARKING]: '#2563eb',
  [EV_STATES.CONNECTING]: '#2563eb',
  [EV_STATES.CHARGING]: '#d7fc70',
  [EV_STATES.PAUSED]: '#f59e0b',
  [EV_STATES.COMPLETED]: '#15803d',
  [EV_STATES.DEPARTING]: '#64748b',
};

function EvVehicleMesh({
  vehicleSnapshot,
  simStateRef,
  isSelected,
  isNight,
  onSelectVehicle,
  onHover,
}) {
  const groupRef = useRef(null);
  const wheelRefs = useRef([]);
  const spinRef = useRef(0);
  const indicatorMatRef = useRef(null);

  const spec = vehicleSnapshot.spec;
  const initialColor = STATE_INDICATOR_COLOR[vehicleSnapshot.state] || '#64748b';

  useFrame((_, delta) => {
    const live = simStateRef?.current?.vehicles?.find((v) => v.id === vehicleSnapshot.id);
    if (!live || !groupRef.current) return;

    groupRef.current.position.set(live.x, 0.06, live.z);
    groupRef.current.rotation.y = live.yaw;

    if (live.speed > 0.05) {
      spinRef.current += live.speed * Math.min(delta, 0.05) * 4.8;
      for (let i = 0; i < 4; i += 1) {
        if (wheelRefs.current[i]) {
          wheelRefs.current[i].rotation.x = spinRef.current;
        }
      }
    }

    if (indicatorMatRef.current) {
      const targetHex = STATE_INDICATOR_COLOR[live.state] || '#64748b';
      indicatorMatRef.current.color.set(targetHex);
      indicatorMatRef.current.emissive.set(targetHex);
    }
  });

  return (
    <group
      ref={groupRef}
      position={[vehicleSnapshot.x, 0.06, vehicleSnapshot.z]}
      rotation={[0, vehicleSnapshot.yaw, 0]}
      onClick={(e) => {
        e.stopPropagation();
        onSelectVehicle?.(vehicleSnapshot.id);
      }}
      onPointerOver={(e) => {
        e.stopPropagation();
        document.body.style.cursor = 'pointer';
        const live = simStateRef?.current?.vehicles?.find((v) => v.id === vehicleSnapshot.id) || vehicleSnapshot;
        const slotTxt = live.bookingSlotNumber || live.assignedBayId || 'Queue';
        onHover?.({
          kind: 'vehicle',
          id: live.id,
          title: `${live.bookingId || live.id} · ${slotTxt} · ${live.state}`,
          subtitle: `${live.bookedStartLabel || '—'}–${live.bookedEndLabel || '—'} · SoC ${Math.round(live.socPct)}% · ${live.chargingElapsedMinutes || 0}m taken`,
        });
      }}
      onPointerOut={() => {
        document.body.style.cursor = 'auto';
        onHover?.(null);
      }}
    >
      {/* Generous invisible hit box so moving and parked vehicles select reliably on click */}
      <mesh position={[0, (spec.bodyH + spec.cabH) * 0.5 + 0.1, 0]}>
        <boxGeometry args={[spec.bodyW + 0.5, spec.bodyH + spec.cabH + 0.45, spec.bodyLen + 0.5]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
      </mesh>

      {/* Subtle Selection Halo */}
      {isSelected && (
        <mesh position={[0, 0.025, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[1.12, 1.3, 28]} />
          <meshBasicMaterial color="#2563eb" />
        </mesh>
      )}

      <SceneModel
        url={`/assets/models/vehicles/${MODEL_BY_VARIANT[vehicleSnapshot.variant] || 'sedan'}.glb`}
        width={spec.bodyW}
        height={spec.bodyH + spec.cabH}
        depth={spec.bodyLen}
        wheelRefs={wheelRefs}
        fallback={
          <CarModel
            variant={vehicleSnapshot.variant}
            spec={spec}
            color={spec.color}
            statusColor={initialColor}
            isNight={isNight}
            isCharging={vehicleSnapshot.state === EV_STATES.CHARGING}
            wheelRefs={wheelRefs}
          />
        }
      />
      <mesh position={[0, 0.025, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.52, 0.58, 24]} />
        <meshStandardMaterial ref={indicatorMatRef} color={initialColor} emissive={initialColor} emissiveIntensity={0.45} />
      </mesh>
    </group>
  );
}

/**
 * Renders all active EVs directly synchronized with the deterministic evSimulationEngine state.
 */
export default function EvVehicles({
  vehicles = [],
  simStateRef,
  selectedVehicleId = null,
  isNight = false,
  visible = true,
  onSelectVehicle,
  onHover,
}) {
  if (!visible) return null;

  return (
    <group>
      {vehicles.map((v) => (
        <EvVehicleMesh
          key={v.id}
          vehicleSnapshot={v}
          simStateRef={simStateRef}
          isSelected={selectedVehicleId === v.id}
          isNight={isNight}
          onSelectVehicle={onSelectVehicle}
          onHover={onHover}
        />
      ))}
    </group>
  );
}
