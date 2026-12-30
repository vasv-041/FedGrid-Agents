import React, { useCallback, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { Link } from 'react-router-dom';
import SceneModel from '../scene/SceneModel';
import { SceneErrorBoundary, SceneRendered, SceneUnavailable } from '../scene/SceneReadiness';
import { positionAt } from '../scene/trafficReplay';

function TrafficVehicle({ track, clock, centre }) {
  const ref = useRef(null);
  useFrame(() => {
    const sample = positionAt(track.samples, clock.current);
    ref.current.visible = Boolean(sample);
    if (!sample) return;
    const [x, z, yaw] = sample;
    ref.current.position.set(x - centre[0], 0.025, z - centre[1]);
    ref.current.rotation.y = yaw;
  });
  const model = track.category === 'Truck' ? 'van' : 'sedan';
  return <group ref={ref} visible={false}>
    <SceneModel url={'/assets/models/vehicles/' + model + '.glb'}
      width={track.width} height={model === 'van' ? 3.1 : 1.65} depth={track.length} />
  </group>;
}

function RoadReplay({ tracks, bounds, clock, onReady }) {
  const width = bounds.x1 - bounds.x0 + 10;
  const depth = bounds.z1 - bounds.z0 + 16;
  const centre = [(bounds.x0 + bounds.x1) / 2, (bounds.z0 + bounds.z1) / 2];
  return <>
    <color attach="background" args={['#b0c4d2']} />
    <hemisphereLight args={['#edf8ff', '#74825d', 2]} />
    <directionalLight position={[20, 35, 10]} intensity={2} />
    <mesh position={[0, -0.16, 0]}>
      <boxGeometry args={[width + 26, 0.2, depth + 24]} /><meshStandardMaterial color="#52694b" />
    </mesh>
    <mesh position={[0, -0.045, 0]}>
      <boxGeometry args={[width, 0.08, depth]} /><meshStandardMaterial color="#343e49" />
    </mesh>
    {[-1, 1].map((side) => <mesh key={side} position={[side * (width / 2 - 0.45), 0, 0]}>
      <boxGeometry args={[0.14, 0.012, depth]} /><meshStandardMaterial color="#eae6cd" />
    </mesh>)}
    <OrbitControls makeDefault minDistance={12} maxPolarAngle={Math.PI / 2.2} />
    {tracks.map((track) => <TrafficVehicle key={track.id} track={track} centre={centre} clock={clock} />)}
    <SceneRendered onReady={onReady} />
  </>;
}

function Playback({ clock, start, end, playing, onTime }) {
  const lastUpdate = useRef(0);
  useFrame((_, delta) => {
    if (!playing) return;
    clock.current = clock.current >= end ? start : Math.min(end, clock.current + delta * 1000);
    if (Math.abs(clock.current - lastUpdate.current) < 100) return;
    lastUpdate.current = clock.current;
    onTime(clock.current);
  });
  return null;
}

export default function TrafficReplay({ dataset, selectedSite }) {
  const site = dataset.sites.find(({ name }) => name === selectedSite);
  const bounds = useMemo(() => {
    const result = { start: Infinity, end: -Infinity, x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity };
    for (const { samples } of site.tracks) for (const [time, x, z] of samples) {
      result.start = Math.min(result.start, time); result.end = Math.max(result.end, time);
      result.x0 = Math.min(result.x0, x); result.x1 = Math.max(result.x1, x);
      result.z0 = Math.min(result.z0, z); result.z1 = Math.max(result.z1, z);
    }
    return result;
  }, [site]);
  const clock = useRef(bounds.start);
  const [time, setTime] = useState(bounds.start);
  const [playing, setPlaying] = useState(true);
  const [status, setStatus] = useState('Generating road and initializing trajectory playback…');
  const [error, setError] = useState('');
  const ready = useCallback(() => {
    setError('');
    setStatus('3D traffic environment ready.');
  }, []);
  const distance = Math.max(32, Math.min(130, (bounds.z1 - bounds.z0) * 0.45));
  return <section className="glass-panel stack-md" style={{ height: '100%', overflow: 'auto', padding: 16 }}>
    <Link to="/upload">Back to datasets</Link>
    <h2 className="panel-title">NGSIM traffic replay · {site.name}</h2>
    <p>{dataset.filename} · {site.tracks.reduce((sum, track) => sum + track.samples.length, 0).toLocaleString()} recorded positions · {site.tracks.length} tracked vehicles</p>
    <p>Measured vehicle positions and classes. Road surface and vehicle models are illustrative. Powertrain and charging are unavailable for this source.</p>
    <p role={error ? 'alert' : 'status'}>{error || status}</p>
    <div style={{ height: 'min(56vh, 550px)', minHeight: 270 }}>
      <SceneErrorBoundary onError={setError}>
        <Canvas camera={{ position: [distance * 0.75, distance, distance * 0.8], far: 6000 }}
          fallback={<SceneUnavailable onError={setError} />}
          onCreated={({ gl }) => {
            gl.domElement.addEventListener('webglcontextlost', () => setError('The browser lost the WebGL context.'), { once: true });
          }}>
          <RoadReplay tracks={site.tracks} bounds={bounds} clock={clock} onReady={ready} />
          <Playback clock={clock} start={bounds.start} end={bounds.end} playing={playing} onTime={setTime} />
        </Canvas>
      </SceneErrorBoundary>
    </div>
    <div className="control-cluster">
      <button type="button" className="btn btn-secondary" onClick={() => setPlaying(!playing)}>{playing ? 'Pause' : 'Play'}</button>
      <input aria-label="Recorded traffic time" type="range" min={bounds.start} max={bounds.end} step="1" value={time}
        onChange={({ target }) => { clock.current = Number(target.value); setTime(clock.current); }} />
      <time>{new Date(time).toISOString()}</time>
    </div>
  </section>;
}
