import React, { useEffect, useMemo, useState } from 'react';
import {
  Play,
  Pause,
  Network,
  MessageSquare,
  ChevronDown,
  ChevronUp,
  Sun,
  Moon,
  Sunrise,
  Sunset,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { extractApiError, runFlRound, runNegotiation } from '../api/client';
import EmptyState from '../components/EmptyState';
import CityCanvas from '../scene/CityCanvas';
import NodeDetailPanel from '../components/NodeDetailPanel';

const SPEEDS = [1, 4, 16];

function getTimePhase(timestamp) {
  if (!timestamp) return { label: 'Daylight', Icon: Sun };
  const d = new Date(timestamp);
  if (Number.isNaN(d.getTime())) return { label: 'Daylight', Icon: Sun };
  const h = d.getHours();
  if (h >= 5 && h < 8) return { label: 'Dawn', Icon: Sunrise };
  if (h >= 8 && h < 17) return { label: 'Daylight', Icon: Sun };
  if (h >= 17 && h < 20) return { label: 'Evening Peak', Icon: Sunset };
  return { label: 'Night', Icon: Moon };
}

export default function SimulationPage() {
  const { environment, reducedMotion, addToast } = useApp();

  const frames = environment?.playback_frames || [];
  const nodes = environment?.nodes || [];

  const [frameIndex, setFrameIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [selectedNodeId, setSelectedNodeId] = useState(null);
  const [dockCollapsed, setDockCollapsed] = useState(false);

  const [flRunning, setFlRunning] = useState(false);
  const [flPulseActive, setFlPulseActive] = useState(false);

  const [negRunning, setNegRunning] = useState(false);
  const [negPulseActive, setNegPulseActive] = useState(false);
  const [negSignals, setNegSignals] = useState([]);

  // Reset frame index when a new environment is uploaded
  useEffect(() => {
    setFrameIndex(0);
    setSelectedNodeId(null);
  }, [environment?.total_rows]);

  // Playback loop advancing through dataset timestamps
  useEffect(() => {
    if (!isPlaying || frames.length <= 1) return;
    const intervalMs = Math.max(85, Math.round(900 / speed));
    const timer = setInterval(() => {
      setFrameIndex((prev) => (prev + 1) % frames.length);
    }, intervalMs);
    return () => clearInterval(timer);
  }, [isPlaying, speed, frames.length]);

  const currentFrame = frames[frameIndex] || null;
  const currentTimestamp = currentFrame?.timestamp || environment?.time_range?.start || '';
  const currentLoads = useMemo(() => currentFrame?.loads || {}, [currentFrame]);

  const totalLiveLoad = useMemo(() => {
    return Object.values(currentLoads).reduce((sum, val) => sum + Number(val || 0), 0);
  }, [currentLoads]);

  const phase = useMemo(() => getTimePhase(currentTimestamp), [currentTimestamp]);
  const PhaseIcon = phase.Icon;

  async function handleTriggerFlRound() {
    setFlRunning(true);
    setFlPulseActive(true);
    try {
      const res = await runFlRound({});
      addToast(
        'success',
        `FL Round #${res.round_number} complete`,
        `Global MAE ${res.global_mae} kWh · ${res.participants.length} sites aggregated`
      );
    } catch (err) {
      addToast('error', 'FL round failed', extractApiError(err).message);
    } finally {
      setFlRunning(false);
      setTimeout(() => setFlPulseActive(false), 5500);
    }
  }

  async function handleTriggerNegotiation() {
    setNegRunning(true);
    setNegPulseActive(true);
    try {
      const d = currentTimestamp ? new Date(currentTimestamp) : null;
      const targetHour = d && !Number.isNaN(d.getTime()) ? d.getHours() : 18;
      const res = await runNegotiation({ target_hour: targetHour, prefer_gemini: true });
      setNegSignals(res.signals || []);
      addToast(
        'success',
        `Negotiation cleared (${res.mode})`,
        `${res.coordinator_decision.total_allocated_kwh} kWh scheduled · ${res.coordinator_decision.conflicts_resolved} conflict(s) resolved`
      );
    } catch (err) {
      addToast('error', 'Negotiation failed', extractApiError(err).message);
    } finally {
      setNegRunning(false);
      setTimeout(() => setNegPulseActive(false), 6000);
    }
  }

  if (!environment?.initialized) {
    return (
      <div style={{ padding: 28 }}>
        <EmptyState />
      </div>
    );
  }

  return (
    <div className="sim-viewport">
      <CityCanvas
        nodes={nodes}
        currentTimestamp={currentTimestamp}
        currentLoads={currentLoads}
        selectedNodeId={selectedNodeId}
        onSelectNode={(node) => setSelectedNodeId(node ? node.id : null)}
        isPlaying={isPlaying}
        speed={speed}
        flPulseActive={flPulseActive}
        negPulseActive={negPulseActive}
        negSignals={negSignals}
        reducedMotion={reducedMotion}
      />

      {/* Top-Left Compact Clock & Grid Load HUD */}
      <div className="sim-hud-clock" aria-label="Simulation clock and aggregate load">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
          <PhaseIcon size={16} color="#22d3ee" />
          <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--accent-cyan)' }}>
            {phase.label}
          </span>
          <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>·</span>
          <span className="tabular" style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
            Frame {frameIndex + 1}/{Math.max(1, frames.length)}
          </span>
        </div>

        <div className="tabular" style={{ fontSize: 18, fontWeight: 600, color: 'var(--text-primary)' }}>
          {currentTimestamp ? currentTimestamp.replace('T', ' ').slice(0, 16) : '—'}
        </div>

        <div className="sim-hud-metrics">
          <div>
            <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>Live City Load</span>
            <div className="tabular" style={{ fontSize: 15, fontWeight: 600, color: 'var(--accent-green)' }}>
              {totalLiveLoad.toFixed(1)} kWh
            </div>
          </div>
          <div>
            <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>Grid Limit</span>
            <div className="tabular" style={{ fontSize: 15, fontWeight: 600 }}>
              {environment.grid_capacity_kwh} kWh
            </div>
          </div>
        </div>

        <div className="sim-hud-hint">
          Click any building to inspect site metrics & local chart.
        </div>
      </div>

      {/* Right Slide-Over Node Detail Drawer */}
      {selectedNodeId && (
        <NodeDetailPanel
          nodeId={selectedNodeId}
          currentKwh={currentLoads[selectedNodeId]}
          onClose={() => setSelectedNodeId(null)}
        />
      )}

      {/* Collapsible Bottom Playback & Action Dock */}
      <div className={`sim-dock-wrap ${dockCollapsed ? 'collapsed' : ''}`}>
        <button
          type="button"
          className="sim-dock-toggle"
          onClick={() => setDockCollapsed((prev) => !prev)}
          aria-expanded={!dockCollapsed}
        >
          {dockCollapsed ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          <span>{dockCollapsed ? 'Show Controls' : 'Hide Controls'}</span>
        </button>

        {!dockCollapsed && (
          <div className="sim-dock">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setIsPlaying((prev) => !prev)}
              aria-label={isPlaying ? 'Pause simulation' : 'Play simulation'}
            >
              {isPlaying ? <Pause size={15} /> : <Play size={15} />}
              <span>{isPlaying ? 'Pause' : 'Play'}</span>
            </button>

            <div className="sim-speed-group" role="group" aria-label="Playback speed">
              {SPEEDS.map((spd) => (
                <button
                  key={spd}
                  type="button"
                  onClick={() => setSpeed(spd)}
                  className={`sim-speed-btn ${speed === spd ? 'active' : ''}`}
                >
                  {spd}x
                </button>
              ))}
            </div>

            <input
              type="range"
              className="sim-scrubber"
              min={0}
              max={Math.max(0, frames.length - 1)}
              value={frameIndex}
              onChange={(e) => setFrameIndex(Number(e.target.value))}
              aria-label="Timeline scrubber"
            />

            <button
              type="button"
              className="btn btn-secondary"
              onClick={handleTriggerFlRound}
              disabled={flRunning}
            >
              <Network size={15} />
              <span>{flRunning ? 'Aggregating...' : 'Run FL Round'}</span>
            </button>

            <button
              type="button"
              className="btn btn-primary"
              onClick={handleTriggerNegotiation}
              disabled={negRunning}
            >
              <MessageSquare size={15} />
              <span>{negRunning ? 'Negotiating...' : 'Negotiate'}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
