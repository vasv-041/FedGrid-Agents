import React, { Component, useMemo, useState } from 'react';
import { Canvas } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import SkyAndLighting from './SkyAndLighting';
import CityEnvironment from './CityEnvironment';
import AggregatorTower from './AggregatorTower';
import CityBuilding from './CityBuilding';
import EvTraffic from './EvTraffic';
import NetworkFlows from './NetworkFlows';

class WebGLErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="empty-state glass-panel" style={{ marginTop: 64 }}>
          <h2>3D Viewport Unavailable</h2>
          <p style={{ color: 'var(--text-muted)', marginTop: 8 }}>
            WebGL rendering could not be initialized in this browser session.
          </p>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function CityCanvas({
  nodes,
  currentTimestamp,
  currentLoads,
  selectedNodeId,
  onSelectNode,
  isPlaying,
  speed,
  flPulseActive,
  negPulseActive,
  negSignals,
  reducedMotion,
}) {
  const [contextLost, setContextLost] = useState(false);

  const isNight = useMemo(() => {
    if (!currentTimestamp) return true;
    const d = new Date(currentTimestamp);
    if (Number.isNaN(d.getTime())) return true;
    const h = d.getHours();
    return h < 6 || h >= 19;
  }, [currentTimestamp]);

  const activeBurst = flPulseActive ? 'fl' : negPulseActive ? 'negotiation' : null;

  if (contextLost) {
    return (
      <div className="empty-state glass-panel" style={{ marginTop: 64 }}>
        <h2>WebGL Context Paused</h2>
        <p style={{ color: 'var(--text-muted)', marginTop: 8 }}>
          The browser suspended 3D graphics. Reload the page or restore GPU context to continue.
        </p>
      </div>
    );
  }

  return (
    <WebGLErrorBoundary>
      <Canvas
        shadows
        dpr={[1, 1.75]}
        camera={{ position: [24, 21, 27], fov: 44, near: 0.5, far: 220 }}
        onPointerMissed={() => onSelectNode(null)}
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
        <SkyAndLighting timestamp={currentTimestamp} />
        <CityEnvironment />
        <AggregatorTower activeBurst={activeBurst} reducedMotion={reducedMotion} />

        {nodes.map((node) => (
          <CityBuilding
            key={node.id}
            node={node}
            currentKwh={currentLoads?.[node.id] ?? node.avg_kwh}
            isSelected={selectedNodeId === node.id}
            isNight={isNight}
            onSelect={onSelectNode}
          />
        ))}

        <EvTraffic isPlaying={isPlaying} speed={speed} reducedMotion={reducedMotion} />

        <NetworkFlows
          nodes={nodes}
          currentLoads={currentLoads}
          flPulseActive={flPulseActive}
          negPulseActive={negPulseActive}
          negSignals={negSignals}
          reducedMotion={reducedMotion}
        />

        <OrbitControls
          enableDamping={!reducedMotion}
          dampingFactor={0.07}
          maxPolarAngle={Math.PI / 2.15}
          minDistance={12}
          maxDistance={68}
          target={[0, 1.5, 0]}
        />
      </Canvas>
    </WebGLErrorBoundary>
  );
}
