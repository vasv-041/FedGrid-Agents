import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Vector3 } from 'three';
import { OrbitControls } from '@react-three/drei';
import { buildCityParcels, cityHalfWidth } from './cityLayout';
import { stepEvSimulation } from './evSimulationEngine';
import SkyAndLighting from './SkyAndLighting';
import CityEnvironment from './CityEnvironment';
import ChargingPlaza from './ChargingPlaza';
import CityBuilding from './CityBuilding';
import EvVehicles from './EvVehicles';
import Pedestrians from './Pedestrians';
import NetworkFlows from './NetworkFlows';

import { SceneErrorBoundary, SceneRendered, SceneUnavailable } from './SceneReadiness';
 
function SimulationTicker({
  simStateRef,
  isPlaying,
  speed,
  reducedMotion,
  gridCapacityKw,
  buildingLoadKw,
  timestampLabel,
  timestamp,
  dominantPolicy,
  scenarioMode,
  onSimEvent,
  onSnapshot,
}) {
  const accumRef = useRef(0);
  const lastSigRef = useRef('');

  useFrame((_, delta) => {
    if (!simStateRef?.current || !isPlaying || reducedMotion) return;

    const summary = stepEvSimulation(simStateRef.current, delta, {
      speedMultiplier: speed,
      gridCapacityKw,
      buildingLoadKw,
      timestampLabel,
      timestamp,
      requireAuthorization: false,
      dominantPolicy,
      scenarioMode,
      onEvent: onSimEvent,
    });

    accumRef.current += delta;
    const sig = `${scenarioMode}#${simStateRef.current.vehicles.map((v) => `${v.id}:${v.state}`).join('|')}#${simStateRef.current.chargers.map((c) => c.status).join('|')}`;

    if (accumRef.current >= 0.18 || sig !== lastSigRef.current) {
      accumRef.current = 0;
      lastSigRef.current = sig;
      onSnapshot?.({
        summary,
        vehicles: simStateRef.current.vehicles.map((v) => ({ ...v })),
        chargers: simStateRef.current.chargers.map((c) => ({ ...c })),
        scheduler: simStateRef.current.schedulerSummary || null,
      });
    }
  });

  return null;
}

function CameraRig({ cameraPresetRequest, reducedMotion, halfWidth }) {
  const controlsRef = useRef(null);
  const { camera, size } = useThree();

  useEffect(() => {
    if (!controlsRef.current || !size.height) return;
    const target = controlsRef.current.target;
    target.set(0, 2, 0);
    const aspect = size.width / size.height;
    const halfFov = camera.fov * Math.PI / 360;
    const vertical = Math.tan(halfFov);
    const isometric = cameraPresetRequest?.mode === 'isometric';
    const back = new Vector3(1, isometric ? 1 : 0.82, 1).normalize();
    const right = new Vector3(0, 1, 0).cross(back).normalize();
    const up = back.clone().cross(right);
    let distance = 0;
    for (const x of [-halfWidth, halfWidth]) {
      for (const y of [-2, 6]) {
        for (const z of [-22, 22]) {
          const corner = new Vector3(x, y, z);
          const fit = Math.max(Math.abs(corner.dot(up)) / vertical, Math.abs(corner.dot(right)) / (vertical * aspect));
          distance = Math.max(distance, corner.dot(back) + fit * 1.12);
        }
      }
    }
    camera.position.copy(back).multiplyScalar(distance).add(target);
    camera.far = Math.max(220, distance * 4);
    camera.updateProjectionMatrix();
    controlsRef.current.maxDistance = distance * 1.5;
    controlsRef.current.update();
  }, [cameraPresetRequest, camera, halfWidth, size.width, size.height]);

  return (
    <OrbitControls
      ref={controlsRef}
      enableDamping={!reducedMotion}
      dampingFactor={0.07}
      maxPolarAngle={Math.PI / 2.25}
      minPolarAngle={0.22}
      minDistance={17}
      target={[0, 0.4, 0]}
    />
  );
}

export default function CityCanvas({
  simStateRef,
  vehiclesSnapshot = [],
  chargersSnapshot = [],
  onSnapshot,
  onSimEvent,
  nodes = [],
  currentTimestamp = '',
  manualHour = null,
  currentLoads = {},
  gridCapacityKw = 220,
  buildingLoadKw = 100,
  dominantPolicy = 'green_first',
  scenarioMode = 'simulated_ev',
  selection = null,
  onSelect,
  onHover,
  isPlaying = true,
  speed = 1,
  flPhase = 'idle',
  flParticipants = [],
  negPulseActive = false,
  negSignals = [],
  layers = {
    vehicles: true,
    chargers: true,
    buildings: true,
    energyFlows: true,
    agentComms: true,
    modelUpdates: true,
    labels: false,
    environment: true,
  },
  simplified = false,
  reducedMotion = false,
  cameraPresetRequest = null,
  onSceneReady,
  onSceneError,
}) {
  const [contextLost, setContextLost] = useState(false);

  const placedNodes = useMemo(() => buildCityParcels(nodes), [nodes]);

  const halfWidth = cityHalfWidth(placedNodes);

  const hourFloat = useMemo(() => {
    if (manualHour !== null && Number.isFinite(manualHour)) {
      return manualHour;
    }
    if (!currentTimestamp) return 13.5;
    const d = new Date(currentTimestamp);
    if (Number.isNaN(d.getTime())) return 13.5;
    return d.getUTCHours() + d.getUTCMinutes() / 60;
  }, [currentTimestamp, manualHour]);

  const isNight = hourFloat < 6 || hourFloat >= 19.5;
  const isDusk = (hourFloat >= 17 && hourFloat < 19.5) || (hourFloat >= 5.5 && hourFloat < 7.5);
  const timestampShort = currentTimestamp ? currentTimestamp.slice(11, 16) : '08:00';

  if (contextLost) return <SceneUnavailable onError={onSceneError} message="The browser lost the WebGL context." />;

  return (
    <SceneErrorBoundary onError={onSceneError}>
      <Canvas fallback={<SceneUnavailable onError={onSceneError} />}
        shadows={!simplified}
        dpr={simplified ? 1 : [1, 1.75]}
        camera={{ position: [22, 17, 22], fov: 40, near: 0.5, far: 220 }}
        onPointerMissed={() => {
          onSelect?.(null);
        }}
        onCreated={({ gl }) => {
          const canvas = gl.domElement;
          canvas.addEventListener('webglcontextlost', (e) => {
            e.preventDefault();
            setContextLost(true);
          });
          canvas.addEventListener('webglcontextrestored', () => {
            setContextLost(false);
          });
        }}
      >
        <SimulationTicker
          simStateRef={simStateRef}
          isPlaying={isPlaying}
          speed={speed}
          reducedMotion={reducedMotion}
          gridCapacityKw={gridCapacityKw}
          buildingLoadKw={buildingLoadKw}
          timestampLabel={timestampShort}
          timestamp={currentTimestamp}
          dominantPolicy={dominantPolicy}
          scenarioMode={scenarioMode}
          onSimEvent={onSimEvent}
          onSnapshot={onSnapshot}
        />

        <SkyAndLighting
          timestamp={currentTimestamp}
          manualHour={manualHour}
          isPlaying={isPlaying}
          showEnvironment={layers.environment}
          reducedMotion={reducedMotion}
          simplified={simplified}
        />

        <CityEnvironment
          parcels={placedNodes}
          halfWidth={halfWidth}
          isNight={isNight}
          isDusk={isDusk}
          showEnvironment={layers.environment}
          simplified={simplified}
        />

        {scenarioMode === 'simulated_ev' && <ChargingPlaza
          chargers={chargersSnapshot}
          vehicles={scenarioMode === 'data_only' ? [] : vehiclesSnapshot}
          selection={selection}
          isPlaying={isPlaying}
          reducedMotion={reducedMotion}
          showChargers={layers.chargers !== false}
          onSelectCharger={(chargerId) => onSelect?.({ kind: 'charger', id: chargerId })}
          onSelectBay={(bayId) => onSelect?.({ kind: 'bay', id: bayId })}
          onSelectHub={() => onSelect?.({ kind: 'hub', id: 'GRID-SUBSTATION' })}
          onHover={onHover}
        />}

        {layers.buildings !== false &&
          placedNodes.map((node) => (
            <CityBuilding
              key={node.id}
              node={node}
              currentKwh={currentLoads?.[node.id] ?? node.avg_kwh}
              isSelected={selection?.kind === 'building' && selection.id === node.id}
              showLabels={layers.labels}
              onSelect={(n) => onSelect?.({ kind: 'building', id: n.id })}
              onHover={onHover}
            />
          ))}

        <EvVehicles
          vehicles={vehiclesSnapshot}
          simStateRef={simStateRef}
          selectedVehicleId={selection?.kind === 'vehicle' ? selection.id : null}
          isNight={isNight}
          visible={layers.vehicles !== false && scenarioMode !== 'data_only'}
          onSelectVehicle={(vehicleId) => onSelect?.({ kind: 'vehicle', id: vehicleId })}
          onHover={onHover}
        />

        <Pedestrians
          isPlaying={isPlaying}
          speed={speed}
          reducedMotion={reducedMotion}
          simplified={simplified}
        />

        <NetworkFlows
          nodes={placedNodes}
          currentLoads={currentLoads}
          flPhase={flPhase}
          flParticipants={flParticipants}
          negPulseActive={negPulseActive}
          negSignals={negSignals}
          showEnergyFlows={layers.energyFlows}
          showAgentComms={layers.agentComms}
          showModelUpdates={layers.modelUpdates}
          isPlaying={isPlaying}
          reducedMotion={reducedMotion}
        />

        <CameraRig
          halfWidth={halfWidth}
          cameraPresetRequest={cameraPresetRequest}
          reducedMotion={reducedMotion}
        />
        <SceneRendered onReady={onSceneReady} />
      </Canvas>
    </SceneErrorBoundary>
  );
}
