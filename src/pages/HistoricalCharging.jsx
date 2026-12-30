import React, { Suspense, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Canvas } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { getChargingImports, getChargingImport } from '../api/client';
import { SceneErrorBoundary, SceneRendered, SceneUnavailable } from '../scene/SceneReadiness';
import SceneModel from '../scene/SceneModel';
import { historicalLayout, measuredCurrentAt, replayBayAt } from '../scene/historicalCharging';

const NO_SESSIONS = [];

function ReplayPlaza({ layout, vehicles, selectedKey, onSelect, onSceneReady, onSceneError }) {
  const { cols, rows, bays } = layout;
  const width = cols * 3.5 + 4;
  const depth = rows * 8 + 6;
  const distance = Math.hypot(width, depth) * 0.95;
  return (
    <div style={{ height: 'min(54vh, 560px)', minHeight: 270, borderRadius: 10, overflow: 'hidden' }}>
      <SceneErrorBoundary onError={onSceneError}>
      <Canvas fallback={<SceneUnavailable onError={onSceneError} />} onCreated={({ gl }) => {
        gl.domElement.addEventListener('webglcontextlost', () => onSceneError?.('The browser lost the WebGL context.'), { once: true });
      }} camera={{ position: [distance * 0.65, distance * 0.8, distance * 0.75], fov: 42, far: distance * 8 }}>
        <color attach="background" args={['#dce5e9']} />
        <hemisphereLight args={['#ffffff', '#acb4a5', 2.5]} />
        <directionalLight position={[5, 15, 7]} intensity={2} />
        <mesh position={[0, -0.07, -1.6]}><boxGeometry args={[width, 0.12, depth]} /><meshStandardMaterial color="#465159" /></mesh>
        {Array.from({ length: rows }, (_, index) => (
          <mesh key={index} position={[0, 0.001, (index - (rows - 1) / 2) * 8 - 4.2]}>
            <boxGeometry args={[width, 0.015, 2.4]} /><meshStandardMaterial color="#38434c" />
          </mesh>
        ))}
        <OrbitControls maxPolarAngle={Math.PI / 2.2} minDistance={5} maxDistance={distance * 3} makeDefault />
        <Suspense>
          {bays.map((bay) => {
            const car = vehicles.get(bay.key);
            return (
              <group key={bay.key}>
                <mesh position={[bay.x, 0.02, bay.z]} onClick={(event) => { event.stopPropagation(); onSelect(bay.key); }}>
                  <boxGeometry args={[2.8, 0.04, 4.4]} />
                  <meshStandardMaterial color={selectedKey === bay.key ? '#efad68' : car ? '#89a566' : '#879aa0'} />
                </mesh>
                <group position={[bay.x + 0.95, 0.04, bay.z + 1.6]}>
                  <SceneModel url="/assets/models/chargers/dc-fast-charger.glb" width={0.42} height={1.25} depth={0.42} />
                </group>
                {car && <group position={[bay.x, 0.04, car.z]} rotation={[0, car.yaw, 0]}
                  onClick={(event) => { event.stopPropagation(); onSelect(bay.key); }}>
                  <SceneModel url="/assets/models/vehicles/sedan.glb" width={1.48} height={0.94} depth={3.1} />
                </group>}
              </group>
            );
          })}
          <SceneRendered onReady={onSceneReady} />
        </Suspense>
      </Canvas>
      </SceneErrorBoundary>
    </div>
  );
}

export default function HistoricalCharging({ onBack, importId, onSceneReady, onSceneError }) {
  const [imports, setImports] = useState(null);
  const [selected, setSelected] = useState(importId || '');
  const [record, setRecord] = useState(null);
  const [bayKey, setBayKey] = useState('');
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    getChargingImports().then((items) => {
      if (active) { setImports(items); setSelected((current) => current || items[0]?.import_id || ''); }
    }).catch((err) => { if (active) setError(err.message); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!selected) return;
    let active = true;
    setPlaying(false);
    setError('');
    setRecord(null);
    setBayKey('');
    getChargingImport(selected).then((data) => {
      if (!active) return;
      setRecord(data);
      setTime(Date.parse(data.time_range.start));
    }).catch((err) => { if (active) { const message = err.response?.data?.message || err.message; setError(message); if (selected === importId) onSceneError?.(message); } });
    return () => { active = false; };
  }, [selected, importId, onSceneError]);
  const sessions = record?.sessions ?? NO_SESSIONS;
  const layout = useMemo(() => historicalLayout(sessions), [sessions]);
  const end = record ? Date.parse(record.time_range.end) + 120_000 : 0;
  const events = useMemo(() => Array.from(new Set(sessions.flatMap((item) => [
    Date.parse(item.connected_at), Date.parse(item.disconnected_at),
    ...(item.charging_done_at ? [Date.parse(item.charging_done_at)] : []),
  ]))).sort((a, b) => a - b), [sessions]);

  useEffect(() => {
    if (!playing || !end) return;
    const timer = setInterval(() => setTime((t) => Math.min(end, t + 60_000)), 250);
    return () => clearInterval(timer);
  }, [playing, end]);

  const vehicles = new Map(layout.bays.map((bay) => [bay.key, replayBayAt(bay, time)]).filter(([, car]) => car));
  const bay = layout.bays.find((item) => item.key === bayKey) || layout.bays.find((item) => vehicles.has(item.key));
  const car = bay ? vehicles.get(bay.key) : null;
  const sample = measuredCurrentAt(car?.session, time);
  const next = events.find((event) => event > time);
  return (
    <section className="stack-md" style={{ padding: 20 }}>
      <div className="toolbar-row">
        <div>
          <h2 className="panel-title">Historical ACN replay</h2>
          <p className="panel-subtitle">Recorded connection, charging completion and disconnection times. Vehicle movement is illustrative. Replay creates no ledger transactions.</p>
        </div>
        <button type="button" className="btn btn-secondary" onClick={onBack}>Return to energy grid</button>
      </div>
      {error && <div role="alert" className="callout callout-danger">{error}</div>}
      {imports?.length === 0 && <p>No imported sessions. <Link to="/upload">Import ACN JSON</Link></p>}
      {Boolean(imports?.length) && <label>Charging dataset <select value={selected} onChange={(event) => setSelected(event.target.value)}>
        {imports.map((item) => <option key={item.import_id} value={item.import_id}>{item.filename} · {item.row_count} sessions · {item.imported_at}</option>)}
      </select></label>}
      {record && <>
        <div className="control-cluster" style={{ flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-primary" onClick={() => setPlaying(!playing)}>{playing ? 'Pause replay' : 'Play replay'}</button>
          <button type="button" className="btn btn-secondary" disabled={!next} onClick={() => { setPlaying(false); setTime(next); }}>Next recorded event</button>
          <output aria-label="Replay UTC time" className="tabular">{new Date(time).toISOString()}</output>
          <span>{record.station_count} recorded stations · {layout.bays.length} mapped bays · {vehicles.size} visible vehicles</span>
        </div>
        <input aria-label="Historical replay timeline" type="range" min={Date.parse(record.time_range.start) - 120_000} max={end}
          step={1000} value={time} onChange={(event) => { setPlaying(false); setTime(Number(event.target.value)); }} />
        {(layout.overlapCount > 0 || layout.unmapped > 0) && <p role="status" className="callout callout-warning">
          {layout.overlapCount} overlapping source sessions · {layout.unmapped} sessions without a mappable space or station.
          An occupied bay displays a single vehicle. Source records remain intact.
        </p>}
        <ReplayPlaza key={record.import_id} onSceneReady={selected === importId ? onSceneReady : undefined} onSceneError={onSceneError} layout={layout} vehicles={vehicles} selectedKey={bay?.key} onSelect={setBayKey} />
        <label>Parking space <select value={bay?.key || ''} onChange={(event) => setBayKey(event.target.value)}>
          <option value="">Follow visible vehicle</option>
          {layout.bays.map((item) => <option key={item.key} value={item.key}>{item.id}</option>)}
        </select></label>
        {bay && <div className="glass-panel" aria-label="Historical session details">
          <strong>{bay.id} · {car?.status || 'Unoccupied'}</strong>
          {car && <p>Session {car.session.session_id} · Station {car.session.station_id || 'unknown'} · Recorded session total {car.session.delivered_kwh} kWh.
            {sample ? ` Measured current: ${sample.amperes} A at ${sample.timestamp}.` : ' No current observation available at this time.'}
          </p>}
          <p className="panel-subtitle">Session totals are measured. Instantaneous kW, cumulative replay kWh and vehicle state of charge are unavailable.</p>
        </div>}
      </>}
    </section>
  );
}
