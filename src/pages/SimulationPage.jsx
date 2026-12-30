import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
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
  Layers,
  Info,
  Compass,
  RotateCcw,
  Maximize2,
  Minimize2,
  ShieldCheck,
  ShieldAlert,
  Car,
  Zap,
  Activity,
  X,
  Clock,
  AlertTriangle,
  RefreshCw,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import {
  extractApiError,
  getFlMetrics,
  getNegotiations,
  recordChargingLedgerEvent,
  recordChargingSessionEvent,
  interruptChargingRun,
  runFlRound,
  runNegotiation,
  verifyLedgerChain,
} from '../api/client';
import EmptyState from '../components/EmptyState';
import CityCanvas from '../scene/CityCanvas';
import HistoricalCharging from './HistoricalCharging';
import { CHARGING_BAYS } from '../scene/cityLayout';
import NodeDetailPanel from '../components/NodeDetailPanel';
import {
  applyCoordinationSchedule,
  buildSeedLifecycleEvents,
  computeOperationalSummary,
  createInitialSimulationState,
  EV_STATES,
  updateVehicleSchedulingPreferences,
} from '../scene/evSimulationEngine';

// Real-life speed run presets (at speed=1, 1 simulated hour = 50 real seconds)
const SPEED_PRESETS = [
  { id: '10s', label: '1 hr = 10s', speed: 5 },
  { id: '60s', label: '1 hr = 1 min', speed: 50 / 60 },
  { id: '90s', label: '1 hr = 1m 30s', speed: 50 / 90 },
];

const STATE_BADGE_CLASS = {
  [EV_STATES.APPROACHING]: 'neutral',
  [EV_STATES.QUEUED]: 'warning',
  [EV_STATES.ASSIGNED]: 'cyan',
  [EV_STATES.PARKING]: 'cyan',
  [EV_STATES.CONNECTING]: 'cyan',
  [EV_STATES.CHARGING]: 'success',
  [EV_STATES.PAUSED]: 'warning',
  [EV_STATES.COMPLETED]: 'success',
  [EV_STATES.DEPARTING]: 'neutral',
};

function getTimePhase(timestamp, manualHour) {
  let h = 13.5;
  if (manualHour !== null && Number.isFinite(manualHour)) {
    h = manualHour;
  } else if (timestamp) {
    const d = new Date(timestamp);
    if (!Number.isNaN(d.getTime())) {
      h = d.getUTCHours() + d.getMinutes() / 60;
    }
  }
  if (h >= 5.5 && h < 9) return { label: 'Morning', Icon: Sunrise };
  if (h >= 9 && h < 17) return { label: 'Daylight', Icon: Sun };
  if (h >= 17 && h < 19.5) return { label: 'Dusk', Icon: Sunset };
  return { label: 'Evening', Icon: Moon };
}

function formatHourLabel(hourFloat) {
  const hrs = Math.floor(hourFloat) % 24;
  const mins = Math.round((hourFloat - Math.floor(hourFloat)) * 60) % 60;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
}

function EnergySimulation({ openHistory, onSceneReady, onSceneError }) {
  const { environment, reducedMotion, addToast } = useApp();
  const viewportRef = useRef(null);
  const flTimersRef = useRef([]);
  const persistenceQueue = useRef(Promise.resolve());

  const datasetId = environment?.dataset_id;
  const activeDatasetId = useRef(datasetId);
  activeDatasetId.current = datasetId;
  const frames = environment?.playback_frames || [];
  const cityLearnBenchmark = environment?.data_provenance?.benchmark_source === 'citylearn_2022_plus_evs';
  const initialScenarioMode = cityLearnBenchmark || environment?.dataset_name === 'sample_energy.csv' ? 'simulated_ev' : 'data_only';
  const nodes = useMemo(() => (environment?.nodes || []).map((node) =>
    environment?.data_provenance?.research_import?.source?.startsWith('Open Power System Data') &&
    /^DE_.*_industrial/i.test(node.id) ? { ...node, node_type: 'industrial' } : node
  ), [environment]);
  const gridCapacityKw = environment?.initialized
    ? environment.grid_capacity_kw ?? environment.grid_capacity_kwh
    : 220;

  const sourceChargerCount = environment?.data_provenance?.real_fields?.some((key) =>
    /charger_count|chargers|evse_count/i.test(key)) ?
    nodes.filter((node) => node.node_type === 'charging_station').reduce((sum, node) => sum + node.charger_count, 0) : 0;
  const [bayCount, setBayCount] = useState(4);
  const [bayRate, setBayRate] = useState(50);
  const [appliedInfrastructure, setAppliedInfrastructure] = useState({ count: 4, rate: 50 });
  const infrastructure = useMemo(() => ({
    seedVehicles: true,
    bays: CHARGING_BAYS.slice(0, appliedInfrastructure.count).map((bay) => ({
      ...bay, ratedKw: appliedInfrastructure.rate, stationId: 'SYNTHETIC-PLAZA',
    })),
  }), [appliedInfrastructure]);
  const startTimestamp = environment?.time_range?.start || '';
  const simStateRef = useRef(null);
  if (!simStateRef.current) simStateRef.current = createInitialSimulationState(startTimestamp, infrastructure);
  const [simSnapshot, setSimSnapshot] = useState(() => ({
    summary: computeOperationalSummary(simStateRef.current, gridCapacityKw, 80, 'simulated_ev'),
    vehicles: simStateRef.current.vehicles.map((v) => ({ ...v })),
    chargers: simStateRef.current.chargers.map((c) => ({ ...c })),
  }));

  const [frameIndex, setFrameIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(true);
  const [speed, setSpeed] = useState(50 / 60); // Default: 1 hr charging = 1 min real time
  const [manualHour, setManualHour] = useState(null);
  const [scenarioMode, setScenarioMode] = useState(initialScenarioMode);

  // Unified contextual selection: { kind: 'building' | 'vehicle' | 'charger' | 'bay' | 'hub', id: string }
  const [selection, setSelection] = useState(null);
  const [hoverInfo, setHoverInfo] = useState(null);

  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  const [activePopover, setActivePopover] = useState(null); // 'layers' | 'legend' | null
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [simplified, setSimplified] = useState(false);

  const [layers, setLayers] = useState({
    vehicles: true,
    chargers: true,
    buildings: true,
    energyFlows: true,
    agentComms: true,
    modelUpdates: true,
    labels: false,
    environment: true,
  });

  const [cameraPresetRequest, setCameraPresetRequest] = useState(null);

  // Real backend operational telemetry
  const [flMetrics, setFlMetrics] = useState(null);
  const [flRunning, setFlRunning] = useState(false);
  const [flPhase, setFlPhase] = useState('idle');
  const [flParticipants, setFlParticipants] = useState([]);

  const [negRunning, setNegRunning] = useState(false);
  const [negPulseActive, setNegPulseActive] = useState(false);
  const [negSignals, setNegSignals] = useState([]);
  const [negotiations, setNegotiations] = useState([]);

  const [ledgerVerify, setLedgerVerify] = useState(null);
  const [activityLog, setActivityLog] = useState([]);

  const appendActivity = useCallback((kind, title, detail) => {
    const time = new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    setActivityLog((prev) =>
      [{ id: `${Date.now()}_${Math.random()}`, time, kind, title, detail }, ...prev].slice(0, 20)
    );
  }, []);

  const refreshOperationalState = useCallback(async () => {
    const requestDatasetId = activeDatasetId.current;
    try {
      const [flRes, negRes, verifyRes] = await Promise.all([
        getFlMetrics().catch(() => null),
        getNegotiations().catch(() => []),
        verifyLedgerChain().catch(() => null),
      ]);
      if (requestDatasetId !== activeDatasetId.current) return;
      if (flRes) setFlMetrics(flRes);
      if (Array.isArray(negRes)) {
        const currentRounds = negRes.filter((round) => round.dataset_id === requestDatasetId);
        setNegotiations(currentRounds);
        if (currentRounds[0]?.validation.passed) {
          applyCoordinationSchedule(simStateRef.current, currentRounds[0]);
        }
      }
      if (verifyRes) setLedgerVerify(verifyRes);
    } catch {
      // Errors isolated per endpoint
    }
  }, []);

  const queueChargingWrite = useCallback((write, runId) => {
    persistenceQueue.current = persistenceQueue.current.then(write).catch((error) => {
      if (simStateRef.current?.runId === runId) {
        setIsPlaying(false);
        appendActivity('warning', 'Charging persistence paused', extractApiError(error).message);
      }
    });
  }, [appendActivity]);

  const closeChargingRun = useCallback((id, runId) => {
    if (id && runId) queueChargingWrite(() => interruptChargingRun(id, runId), runId);
  }, [queueChargingWrite]);

  const persistSeedEvents = useCallback((initialState, targetDatasetId, baseTs) => {
    if (!targetDatasetId || !initialState?.runId) return;
    const seedEvents = buildSeedLifecycleEvents(initialState, baseTs);
    for (const ev of seedEvents) {
      queueChargingWrite(() => recordChargingSessionEvent({
        dataset_id: targetDatasetId,
        run_id: ev.runId,
        session_id: ev.sessionId,
        event_type: ev.type,
        vehicle_id: ev.vehicleId,
        station_id: ev.bayId ? 'SYNTHETIC-PLAZA' : undefined,
        charger_id: ev.chargerId,
        bay_id: ev.bayId,
        simulated_timestamp: ev.simulatedTimestamp,
        delivered_kwh: ev.deliveredKwh,
        power_kw: ev.powerKw,
        policy: ev.policy,
        rated_kw: ev.ratedKw,
      }), ev.runId);
    }
  }, [queueChargingWrite]);

  const resetSimulationState = useCallback(() => {
    closeChargingRun(datasetId, simStateRef.current.runId);
    const initial = createInitialSimulationState(startTimestamp, infrastructure);
    simStateRef.current = initial;
    if (environment?.initialized) {
      persistSeedEvents(initial, datasetId, startTimestamp);
    }
    setSimSnapshot({
      summary: computeOperationalSummary(initial, gridCapacityKw, 80, scenarioMode),
      vehicles: initial.vehicles.map((v) => ({ ...v })),
      chargers: initial.chargers.map((c) => ({ ...c })),
    });
    setFrameIndex(0);
    setSelection(null);
    setIsPlaying(true);
    appendActivity('info', 'Simulation Reset', 'EV plaza and charger states restored to initial window.');
  }, [startTimestamp, infrastructure, gridCapacityKw, scenarioMode, appendActivity, closeChargingRun, datasetId, environment?.initialized, persistSeedEvents]);

  useEffect(() => {
    const count = Math.min(8, sourceChargerCount || 4);
    setScenarioMode(initialScenarioMode);
    setBayCount(count);
    setBayRate(50);
    setAppliedInfrastructure({ count, rate: 50 });
  }, [datasetId, sourceChargerCount]);

  // Re-initialize deterministic EV plaza state when uploaded dataset changes
  useEffect(() => {
    const initial = createInitialSimulationState(startTimestamp, infrastructure);
    const runId = initial.runId;
    simStateRef.current = initial;
    const nextMode = scenarioMode;
    setSimSnapshot({
      summary: computeOperationalSummary(initial, gridCapacityKw, 80, nextMode),
      vehicles: initial.vehicles.map((v) => ({ ...v })),
      chargers: initial.chargers.map((c) => ({ ...c })),
    });
    setFrameIndex(0);
    setSelection(null);
    setHoverInfo(null);
    setFlMetrics(null);
    setNegotiations([]);
    setNegSignals([]);
    setNegPulseActive(false);
    setFlParticipants([]);
    setFlPhase('idle');
    setActivityLog([]);
    flTimersRef.current.forEach(clearTimeout);
    flTimersRef.current = [];


    if (environment?.initialized) {
      persistSeedEvents(initial, datasetId, startTimestamp);
      refreshOperationalState();
      appendActivity(
        'info',
        'Grid Environment Ready',
        `${environment.nodes.length} site agents · ${initial.chargers.length} plaza bays initialized`
      );
    }
    return () => closeChargingRun(datasetId, runId);
  }, [
    environment?.initialized,
    datasetId,
    environment?.nodes?.length,
    infrastructure,
    environment?.time_range?.start,
    gridCapacityKw,
    refreshOperationalState,
    appendActivity,
    closeChargingRun,
    persistSeedEvents,
  ]);

  useEffect(() => {
    function onFsChange() {
      setIsFullscreen(Boolean(document.fullscreenElement));
    }
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    return () => {
      flTimersRef.current.forEach((id) => clearTimeout(id));
    };
  }, []);

  // Dataset timeline clock advancement (respects Play / Pause)
  useEffect(() => {
    if (!isPlaying || frames.length <= 1) return;
    const intervalMs = Math.max(120, Math.round((scenarioMode === 'simulated_ev' ? 50_000 : 1200) / speed));
    const timer = setInterval(() => {
      setFrameIndex((prev) => (prev + 1) % frames.length);
    }, intervalMs);
    return () => clearInterval(timer);
  }, [isPlaying, speed, frames.length, scenarioMode]);

  const currentFrame = frames[frameIndex] || null;
  const currentTimestamp = currentFrame?.timestamp || environment?.time_range?.start || '';
  const currentLoads = useMemo(() => currentFrame?.loads || {}, [currentFrame]);

  const buildingLoadKw = useMemo(() => {
    return Object.values(currentLoads).reduce((sum, val) => sum + Number(val || 0), 0) / (environment?.interval_hours ?? 1);
  }, [currentLoads, environment?.interval_hours]);

  const dominantPolicy = useMemo(() => {
    if (nodes.length === 0) return 'green_first';
    const counts = {};
    nodes.forEach((n) => {
      counts[n.policy] = (counts[n.policy] || 0) + 1;
    });
    return Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] || 'green_first';
  }, [nodes]);

  const phase = useMemo(
    () => getTimePhase(currentTimestamp, manualHour),
    [currentTimestamp, manualHour]
  );
  const PhaseIcon = phase.Icon;

  const handleSimEvent = useCallback(
    (ev) => {
      const validTimestamp = Number.isFinite(Date.parse(ev.simulatedTimestamp))
        ? new Date(Date.parse(ev.simulatedTimestamp)).toISOString()
        : (Number.isFinite(Date.parse(startTimestamp)) ? new Date(Date.parse(startTimestamp)).toISOString() : new Date().toISOString());
      const payload = {
        dataset_id: datasetId, run_id: ev.runId, session_id: ev.sessionId,
        event_type: ev.type, vehicle_id: ev.vehicleId,
        station_id: ev.bayId ? 'SYNTHETIC-PLAZA' : undefined,
        charger_id: ev.chargerId, bay_id: ev.bayId,
        negotiation_id: ev.negotiationId, simulated_timestamp: validTimestamp,
        delivered_kwh: ev.deliveredKwh, power_kw: ev.powerKw, policy: ev.policy, rated_kw: ev.ratedKw,
      };
      if (ev.sessionId && ['VEHICLE_ARRIVED', 'CHARGER_ASSIGNED', 'CHARGING_SESSION_STARTED',
        'CHARGING_PROGRESS', 'BAY_RELEASED'].includes(ev.type)) {
        queueChargingWrite(() => recordChargingSessionEvent(payload), ev.runId);
      }
      if (ev.type === 'VEHICLE_ARRIVED') {
        appendActivity('info', `${ev.vehicleId} entered the site.`, `Type: ${ev.variant.replace('_', ' ')}`);
      } else if (ev.type === 'CHARGER_ASSIGNED') {
        appendActivity('cyan', `${ev.chargerId} assigned to ${ev.vehicleId}.`, `Bay ${ev.bayId} locked`);
      } else if (ev.type === 'SCHEDULE_ADJUSTED') {
        appendActivity(
          'warning',
          'Schedule adjusted to remain within grid capacity.',
          `Throttled to ${ev.throttlePct}% (${ev.availableGridKw} kW headroom)`
        );
      } else if (ev.type === 'CHARGING_SESSION_STARTED') {
        appendActivity(
          'cyan',
          `${ev.vehicleId} charging at ${ev.powerKw} kW.`,
          `${ev.chargerId} (${ev.bayId})`
        );
      } else if (ev.type === 'VEHICLE_PARKED') {
        appendActivity('cyan', `${ev.vehicleId} parked`, ev.bayId);
      } else if (ev.type === 'BAY_RELEASED') {
        appendActivity('info', `${ev.vehicleId} departing`, `${ev.bayId} released`);
      } else if (ev.type === 'CHARGING_PAUSED') {
        appendActivity('warning', `${ev.vehicleId} charging paused.`, ev.reason || ev.bayId);
      } else if (ev.type === 'CHARGING_RESUMED') {
        appendActivity('success', `${ev.vehicleId} resumed at ${ev.powerKw} kW.`, ev.reason || ev.bayId);
      } else if (ev.type === 'VEHICLE_PREEMPTED') {
        appendActivity('warning', `${ev.vehicleId} preempted on ${ev.bayId}.`, `Yielding to ${ev.incomingVehicleId}`);
      } else if (ev.type === 'MIN_CHARGE_WARNING') {
        appendActivity('danger', `Min charge alert: ${ev.vehicleId}`, ev.warning);
      } else if (ev.type === 'CHARGING_SESSION_COMPLETED') {
        appendActivity(
          'success',
          `${ev.vehicleId} completed charging (${ev.deliveredKwh.toFixed(1)} kWh).`,
          `${ev.chargerId} · awaiting disconnect`
        );
        queueChargingWrite(async () => {
          await recordChargingLedgerEvent(payload);
          const verification = await verifyLedgerChain();
          setLedgerVerify(verification);
        }, ev.runId);
      }
    },
    [appendActivity, datasetId, queueChargingWrite, startTimestamp]
  );

  async function handleTriggerFlRound() {
    flTimersRef.current.forEach((id) => clearTimeout(id));
    flTimersRef.current = [];
    setFlRunning(true);
    setFlPhase('local_training');
    setFlParticipants([]);
    appendActivity('cyan', 'FL Round Requested', 'The server is training and evaluating the round.');
    try {
      const res = await runFlRound({});
      if (datasetId !== activeDatasetId.current) return;
      setFlParticipants(res.participants || []);
      setFlPhase('training');
      const relay = setTimeout(() => setFlPhase('transmitting'), 350);
      const aggregate = setTimeout(() => setFlPhase('aggregating'), 800);
      flTimersRef.current.push(relay, aggregate);
      appendActivity('cyan', 'Model Update Replay', 'Visualizing the completed round and its actual participants.');
      appendActivity(
        'success',
        `FL Round #${res.round_number} (${res.model_version || `v${res.round_number}`}) aggregated`,
        `Global MAE ${res.global_mae} kWh · ${res.participants.length} site vectors averaged`
      );
      await refreshOperationalState();
      addToast(
        'success',
        `FL Round #${res.round_number} complete`,
        `Global MAE ${res.global_mae} kWh · audited on ledger`
      );
      const t2 = setTimeout(() => setFlPhase('complete'), 1200);
      const t3 = setTimeout(() => setFlPhase('idle'), 3600);
      flTimersRef.current.push(t2, t3);
    } catch (err) {
      setFlPhase('idle');
      addToast('error', 'FL round failed', extractApiError(err).message);
    } finally {
      setFlRunning(false);
    }
  }

  async function handleTriggerNegotiation() {
    setNegRunning(true);
    setNegPulseActive(true);
    try {
      const d = currentTimestamp ? new Date(currentTimestamp) : null;
      const targetHour =
        manualHour !== null
          ? Math.floor(manualHour)
          : d && !Number.isNaN(d.getTime())
            ? (d.getUTCHours() + (cityLearnBenchmark ? 1 : 0)) % 24
            : 18;

      const res = await runNegotiation({
        target_hour: targetHour,
        prefer_gemini: false,
        sim_context: {
          forecast_origin: currentTimestamp,
          available_grid_kw: Math.max(0, gridCapacityKw - buildingLoadKw),
          active_sessions: simSnapshot.summary.activeSessions,
          queued_count: simSnapshot.summary.queuedCount,
        },
      });

      if (res.dataset_id !== activeDatasetId.current) return;
      setNegSignals(res.signals || []);
      if (res.validation?.passed) {
        applyCoordinationSchedule(simStateRef.current, res);
      }

      await refreshOperationalState();
      const sourceLabel = res.recommendation_source === 'gemini' ? 'Gemini + Validated' : 'Rules Validated';
      appendActivity(
        'success',
        `Coordination Cleared (${sourceLabel})`,
        `${res.coordinator_decision.total_allocated_kwh} kWh allocated · ${res.coordinator_decision.conflicts_resolved} conflict(s)`
      );
      addToast(
        'success',
        'Grid Coordination Cleared',
        `${res.coordinator_decision.total_allocated_kwh} kWh allocated · constraint check ${res.validation?.passed ? 'passed' : 'flagged'}`
      );
    } catch (err) {
      addToast('error', 'Negotiation failed', extractApiError(err).message);
    } finally {
      setNegRunning(false);
      setTimeout(() => setNegPulseActive(false), 5500);
    }
  }

  async function handleToggleFullscreen() {
    if (!viewportRef.current) return;
    try {
      if (!document.fullscreenElement) {
        await viewportRef.current.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Ignore fullscreen denial in restricted iframes
    }
  }

  function toggleLayer(key) {
    setLayers((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  function handleScenarioModeToggle(nextMode) {
    setScenarioMode(nextMode);
    const updated = computeOperationalSummary(simStateRef.current, gridCapacityKw, buildingLoadKw, nextMode);
    setSimSnapshot((prev) => ({ ...prev, summary: updated }));
    if (nextMode === 'data_only' && ['vehicle', 'charger', 'bay', 'hub'].includes(selection?.kind)) {
      setSelection(null);
    }
  }

  if (!environment?.initialized) {
    return (
      <div style={{ padding: 28 }}>
        <EmptyState />
        <button type="button" className="btn btn-secondary" onClick={openHistory}>ACN replay</button>
      </div>
    );
  }

  const summary = simSnapshot.summary;
  const latestRound = flMetrics?.latest_round || null;
  const latestNeg = negotiations[0] || null;
  const demandForecast = latestNeg?.coordinator_decision?.demand_forecast;
  const verificationValid = ledgerVerify ? Boolean(ledgerVerify.valid) : null;

  const selectedVehicle =
    selection?.kind === 'vehicle' && scenarioMode === 'simulated_ev'
      ? simSnapshot.vehicles.find((v) => v.id === selection.id) || null
      : null;

  const selectedCharger =
    selection?.kind === 'charger'
      ? simSnapshot.chargers.find((c) => c.chargerId === selection.id) || null
      : selection?.kind === 'bay'
        ? simSnapshot.chargers.find((c) => c.bayId === selection.id) || null
        : null;

  const chargerVehicle =
    scenarioMode === 'simulated_ev' && selectedCharger?.activeVehicleId
      ? simSnapshot.vehicles.find((v) => v.id === selectedCharger.activeVehicleId) || null
      : null;

  return (
    <div
      ref={viewportRef}
      className={`sim-viewport ${isFullscreen ? 'is-fullscreen' : ''}`}
    >
      <CityCanvas
        key={datasetId}
        onSceneReady={onSceneReady}
        onSceneError={onSceneError}
        simStateRef={simStateRef}
        vehiclesSnapshot={simSnapshot.vehicles}
        chargersSnapshot={simSnapshot.chargers}
        onSnapshot={setSimSnapshot}
        onSimEvent={handleSimEvent}
        nodes={nodes}
        currentTimestamp={currentTimestamp}
        manualHour={manualHour}
        currentLoads={currentLoads}
        gridCapacityKw={gridCapacityKw}
        buildingLoadKw={buildingLoadKw}
        dominantPolicy={dominantPolicy}
        scenarioMode={scenarioMode}
        selection={selection}
        onSelect={(sel) => {
          setSelection(sel);
          setActivePopover(null);
        }}
        onHover={setHoverInfo}
        isPlaying={isPlaying}
        speed={speed}
        flPhase={flPhase}
        flParticipants={flParticipants}
        negPulseActive={negPulseActive}
        negSignals={negSignals}
        layers={layers}
        simplified={simplified}
        reducedMotion={reducedMotion}
        cameraPresetRequest={cameraPresetRequest}
      />

      {/* Top-Left Operational Metrics, Scenario Disclosure & Simulation Clock */}
      <div className="sim-hud-clock" aria-label="Simulation clock and operational status">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 4 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <PhaseIcon size={14} color="#2563eb" />
            <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--accent-cyan)' }}>
              {phase.label}
            </span>
          </div>
          <span className="tabular" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            Slot {frameIndex + 1}/{Math.max(1, frames.length)}
          </span>
        </div>

        <div className="tabular" style={{ fontSize: 16.5, fontWeight: 700, color: 'var(--text-primary)' }}>
          {manualHour !== null
            ? `Sky Preview · ${formatHourLabel(manualHour)}`
            : currentTimestamp
              ? currentTimestamp.replace('T', ' ').slice(0, 16)
              : 'No timestamp'}
        </div>

        {/* Data-Driven vs Simulated EV Scenario Mode Switcher */}
        <div
          style={{
            marginTop: 8,
            display: 'flex',
            background: 'var(--bg-surface-muted)',
            borderRadius: 6,
            padding: 2,
            border: '1px solid var(--border-subtle)',
          }}
          role="group"
          aria-label="Simulation data mode"
        >
          <button
            type="button"
            onClick={() => handleScenarioModeToggle('simulated_ev')}
            style={{
              flex: 1,
              border: 'none',
              borderRadius: 5,
              padding: '4px 6px',
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer',
              background: scenarioMode === 'simulated_ev' ? '#ffffff' : 'transparent',
              color: scenarioMode === 'simulated_ev' ? 'var(--accent-green)' : 'var(--text-muted)',
            }}
          >
            Simulated EV Scenario
          </button>
          <button
            type="button"
            onClick={() => handleScenarioModeToggle('data_only')}
            style={{
              flex: 1,
              border: 'none',
              borderRadius: 5,
              padding: '4px 6px',
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer',
              background: scenarioMode === 'data_only' ? '#ffffff' : 'transparent',
              color: scenarioMode === 'data_only' ? 'var(--accent-cyan)' : 'var(--text-muted)',
            }}
          >
            Data-Driven Only
          </button>
        </div>
        <div className="control-cluster" style={{ marginTop: 6, flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-ghost" onClick={openHistory}>ACN replay</button>
        </div>
        {scenarioMode === 'simulated_ev' && (
          <details>
            <summary>Synthetic chargers · {appliedInfrastructure.count} × {appliedInfrastructure.rate} kW</summary>
            <div className="stack-sm">
              <label>Shared plaza bays <input aria-label="Shared plaza bays" type="number" min="1" max="8" value={bayCount}
                onChange={(e) => setBayCount(Number(e.target.value))} /></label>
              <label>Per-bay kW <input aria-label="Per-bay kW" type="number" min="1" max="350" value={bayRate}
                onChange={(e) => setBayRate(Number(e.target.value))} /></label>
              <button type="button" className="btn btn-secondary" onClick={() => setAppliedInfrastructure({ count: bayCount, rate: bayRate })}
                disabled={!Number.isInteger(bayCount) || bayCount < 1 || bayCount > 8 || bayRate < 1 || bayRate > 350}>Apply charger configuration</button>
              <small>Shared synthetic plaza. Applying resets the synthetic fleet.</small>
            </div>
          </details>
        )}
        {scenarioMode === 'simulated_ev' && (
          <div className="stack-sm" style={{ marginTop: 4 }}>
            {demandForecast && <p className="panel-subtitle">
              FedAvg round {demandForecast.model_round} predicts {demandForecast.predicted_demand_kw.toFixed(1)} kW
              {' '}at {demandForecast.timestamp.slice(11, 16)} UTC.
              {' '}Scheduled charging {latestNeg.coordinator_decision.slot_totals_kwh[demandForecast.timestamp.slice(11, 16)] ?? 0} kW
              {' '}of {latestNeg.coordinator_decision.slot_limits_kwh[demandForecast.timestamp.slice(11, 16)] ?? 0} kW available.
              {' '}{latestNeg.coordinator_decision.total_requested_kwh} kWh requested across the schedule.
              {currentTimestamp === demandForecast.timestamp && <> Benchmark load at this interval was {buildingLoadKw.toFixed(1)} kW.</>}
            </p>}
            {cityLearnBenchmark && <button type="button" className="btn btn-ghost" onClick={() => {
              setIsPlaying(false);
              setFrameIndex(Math.floor(frames.length * 0.8));
            }}>Jump to evaluation period</button>}
            <p className="panel-subtitle">
              {simStateRef.current.coordinationDirective ? 'Charging follows the approved UTC schedule.' : 'Run negotiation to authorize charging.'}
              {simSnapshot.vehicles.find((vehicle) => vehicle.state === EV_STATES.QUEUED)?.stateReason && (
                <span> {simSnapshot.vehicles.find((vehicle) => vehicle.state === EV_STATES.QUEUED).stateReason}</span>
              )}
            </p>
            {simStateRef.current.coordinationDirective && <button type="button" className="btn btn-ghost" onClick={() => {
              const totals = simStateRef.current.coordinationDirective.slotTotalsKwh;
              const next = frames.findIndex((frame, index) => index > frameIndex && totals?.[frame.timestamp.slice(11, 16)] > 0);
              if (next >= 0) setFrameIndex(next);
              else appendActivity('warning', 'No later authorized slot in this dataset', 'Run negotiation for another hour or use the timeline.');
            }}>Next authorized slot</button>}
          </div>
        )}

        <div className="sim-hud-metrics">
          <div>
            <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>Active Sessions</span>
            <div className="tabular" style={{ fontSize: 15, fontWeight: 700, color: 'var(--accent-cyan)' }}>
              {summary.activeSessions} EVs
            </div>
          </div>
          <div>
            <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>Charging Demand</span>
            <div className="tabular" style={{ fontSize: 15, fontWeight: 700, color: 'var(--accent-green)' }}>
              {summary.chargingDemandKw.toFixed(1)} kW
            </div>
          </div>
          <div>
            <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>Grid Headroom</span>
            <div
              className="tabular"
              style={{
                fontSize: 14.5,
                fontWeight: 600,
                color: summary.availableGridKw < 30 ? 'var(--status-warning)' : 'var(--text-primary)',
              }}
            >
              {summary.availableGridKw.toFixed(1)} / {gridCapacityKw} kW
            </div>
          </div>
          <div>
            <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>Available Bays</span>
            <div className="tabular" style={{ fontSize: 14.5, fontWeight: 600, color: 'var(--text-primary)' }}>
              {summary.availableBays} / {summary.totalBays}
            </div>
          </div>
          <div>
            <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>Completed Handovers</span>
            <div className="tabular" style={{ fontSize: 14.5, fontWeight: 600, color: 'var(--accent-green)' }}>
              {summary.completedHandovers ?? 0} EVs
            </div>
          </div>
          <div>
            <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>Speed Run</span>
            <div className="tabular" style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-primary)' }}>
              {SPEED_PRESETS.find((p) => Math.abs(p.speed - speed) < 0.01)?.label || `${speed.toFixed(1)}x`}
            </div>
          </div>
        </div>

        <div className="sim-load-bar" aria-label={`Grid utilization ${summary.utilizationPct}%`}>
          <div
            className="sim-load-bar-fill"
            style={{
              width: `${Math.min(100, summary.utilizationPct)}%`,
              backgroundColor:
                summary.utilizationPct > 94
                  ? '#dc2626'
                  : summary.utilizationPct > 78
                    ? '#b45309'
                    : '#15803d',
            }}
          />
        </div>

        {(summary.throttledCount > 0 || summary.queuedCount > 0 || summary.pausedSessions > 0) && (
          <div className="sim-capacity-alert">
            <AlertTriangle size={12} style={{ verticalAlign: 'middle', marginRight: 5 }} />
            {summary.pausedSessions > 0
              ? `${summary.pausedSessions} EV(s) paused · adaptive grid limit`
              : summary.throttledCount > 0
                ? `Grid limit active: ${summary.throttledCount} bay(s) throttled`
                : `${summary.queuedCount} EV(s) queued awaiting dispatch slot`}
          </div>
        )}

        {scenarioMode === 'simulated_ev' && simSnapshot.scheduler?.warnings?.length > 0 && (
          <div className="callout callout-danger" role="alert" style={{ marginTop: 8, padding: '7px 9px', fontSize: 11.5 }}>
            <div style={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: 5 }}>
              <AlertTriangle size={12} />
              <span>Min Charge At Risk ({simSnapshot.scheduler.warnings.length})</span>
            </div>
            {simSnapshot.scheduler.warnings.slice(0, 2).map((w) => (
              <div key={w.vehicleId} style={{ marginTop: 3 }}>
                <button
                  type="button"
                  className="sim-link-btn"
                  style={{ padding: 0, color: 'inherit', textDecoration: 'underline' }}
                  onClick={() => setSelection({ kind: 'vehicle', id: w.vehicleId })}
                >
                  {w.vehicleId}
                </button>
                : {w.socPct.toFixed(0)}% / min {w.minRequiredSocPct}% ({Math.round(w.timeToDepartureHours * 60)}m left)
              </div>
            ))}
          </div>
        )}

        {scenarioMode === 'simulated_ev' && (
          <div style={{ marginTop: 6 }}>
            <button
              type="button"
              className="sim-link-btn"
              style={{ padding: 0 }}
              onClick={() => setSelection({ kind: 'hub', id: 'GRID-SUBSTATION' })}
            >
              Inspect Adaptive Scheduler ({simSnapshot.scheduler?.decisions?.length ?? simSnapshot.vehicles.length} EVs)
            </button>
          </div>
        )}

        <div className="sim-time-override">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11.5 }}>
            <span style={{ color: 'var(--text-muted)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <Clock size={12} />
              {manualHour !== null ? 'Sky Preview' : 'Dataset Clock'}
            </span>
            <button
              type="button"
              className="sim-link-btn"
              onClick={() => setManualHour((prev) => (prev === null ? 18.0 : null))}
            >
              {manualHour !== null ? 'Use Dataset' : 'Preview Sky'}
            </button>
          </div>
          {manualHour !== null && (
            <input
              type="range"
              min={0}
              max={23.5}
              step={0.5}
              value={manualHour}
              onChange={(e) => setManualHour(Number(e.target.value))}
              aria-label="Sky preview hour slider"
              style={{ width: '100%', accentColor: '#2563eb', marginTop: 6 }}
            />
          )}
        </div>
      </div>

      {/* Top-Right Compact Controls Toolbar */}
      <div className="sim-top-controls">
        <button
          type="button"
          className={`sim-tool-btn ${activePopover === 'layers' ? 'active' : ''}`}
          onClick={() => setActivePopover((p) => (p === 'layers' ? null : 'layers'))}
        >
          <Layers size={15} />
          <span>Layers</span>
        </button>

        <button
          type="button"
          className={`sim-tool-btn ${activePopover === 'legend' ? 'active' : ''}`}
          onClick={() => setActivePopover((p) => (p === 'legend' ? null : 'legend'))}
        >
          <Info size={15} />
          <span>Legend</span>
        </button>

        <button
          type="button"
          className="sim-tool-btn"
          onClick={() => setCameraPresetRequest({ mode: 'isometric', nonce: Date.now() })}
          title="Snap to isometric plaza view"
        >
          <Compass size={15} />
          <span>Iso</span>
        </button>

        <button
          type="button"
          className="sim-tool-btn"
          onClick={() => setCameraPresetRequest({ mode: 'reset', nonce: Date.now() })}
          title="Reset camera overview"
        >
          <RotateCcw size={15} />
        </button>

        <button
          type="button"
          className="sim-tool-btn"
          onClick={handleToggleFullscreen}
          title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
        >
          {isFullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
        </button>

        <button
          type="button"
          className={`sim-tool-btn ${activityOpen && !selection ? 'active' : ''}`}
          onClick={() => {
            setSelection(null);
            setActivityOpen((prev) => !prev);
          }}
          title="Toggle activity log"
        >
          <Activity size={15} />
          <span>Activity</span>
        </button>

        {activePopover === 'layers' && (
          <div className="sim-popover" role="dialog" aria-label="Scene layers">
            <div className="sim-popover-title">Scene Layers</div>
            {[
              { key: 'vehicles', label: 'EV Vehicles' },
              { key: 'chargers', label: 'Charging Kiosks & Cables' },
              { key: 'buildings', label: 'Site Buildings' },
              { key: 'energyFlows', label: 'Grid Feeder Conduits' },
              { key: 'agentComms', label: 'Coordination Signals' },
              { key: 'modelUpdates', label: 'FL Weight Packets' },
              { key: 'labels', label: 'Site Parcel Labels' },
              { key: 'environment', label: 'Trees & Streetlights' },
            ].map((item) => (
              <label key={item.key} className="sim-toggle-row">
                <span>{item.label}</span>
                <input
                  type="checkbox"
                  checked={layers[item.key]}
                  onChange={() => toggleLayer(item.key)}
                />
              </label>
            ))}
            <div className="sim-popover-divider" />
            <label className="sim-toggle-row">
              <span>Simplified Shadows</span>
              <input
                type="checkbox"
                checked={simplified}
                onChange={(e) => setSimplified(e.target.checked)}
              />
            </label>
          </div>
        )}

        {activePopover === 'legend' && (
          <div className="sim-popover" role="dialog" aria-label="Charger and vehicle legend">
            <div className="sim-popover-title">Charger &amp; Grid States</div>
            <div className="sim-legend-item">
              <span className="sim-swatch" style={{ background: '#16a34a' }} />
              <span>Available Bay / Active Charging</span>
            </div>
            <div className="sim-legend-item">
              <span className="sim-swatch" style={{ background: '#2563eb' }} />
              <span>Occupied / Parking / Connecting</span>
            </div>
            <div className="sim-legend-item">
              <span className="sim-swatch" style={{ background: '#d97706' }} />
              <span>Queued / Grid-Throttled Session</span>
            </div>
            <div className="sim-legend-item">
              <span className="sim-swatch" style={{ background: '#dc2626' }} />
              <span>Unavailable Bay (Maintenance)</span>
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 6 }}>
              Click any EV, numbered bay, charging kiosk, building, or the Substation Beacon Hub to inspect live telemetry.
            </div>
          </div>
        )}
      </div>

      {/* Compact Hover Tooltip */}
      {hoverInfo && (
        <div className="sim-hover-tooltip" role="status">
          <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-primary)' }} className="tabular">
            {hoverInfo.title}
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 2 }}>
            {hoverInfo.subtitle}
          </div>
        </div>
      )}

      {/* Optional Collapsible Activity Log (Only when no entity inspector is open) */}
      {activityOpen && !selection && (
        <aside className="sim-activity-drawer" aria-label="Simulation activity log">
          <div className="panel-header" style={{ marginBottom: 4 }}>
            <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>
              Operations Log
            </span>
            <button
              type="button"
              className="toast-close"
              onClick={() => setActivityOpen(false)}
              aria-label="Close activity log"
            >
              <X size={16} />
            </button>
          </div>
          <div className="sim-activity-list">
            {activityLog.length === 0 ? (
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                Events appear as EVs enter/charge/complete, FL rounds train, or coordination runs.
              </div>
            ) : (
              activityLog.map((ev) => (
                <div key={ev.id} className="sim-activity-item">
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                    <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-primary)' }}>
                      {ev.title}
                    </span>
                    <span className="tabular" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      {ev.time}
                    </span>
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 2 }}>
                    {ev.detail}
                  </div>
                </div>
              ))
            )}
          </div>
        </aside>
      )}

      {/* Unified Contextual Inspector: Building / Site */}
      {selection?.kind === 'building' && (
        <NodeDetailPanel
          nodeId={selection.id}
          currentKwh={currentLoads[selection.id]}
          onClose={() => setSelection(null)}
        />
      )}

      {/* Unified Contextual Inspector: Vehicle */}
      {selectedVehicle && (
        <aside className="sim-inspector-card" aria-label={`Vehicle inspector for ${selectedVehicle.id}`}>
          <div className="panel-header" style={{ marginBottom: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Car size={18} color="#2563eb" />
              <div>
                <h2 className="panel-title tabular">{selectedVehicle.bookingId || selectedVehicle.id}</h2>
                <p className="panel-subtitle" style={{ textTransform: 'capitalize' }}>
                  {selectedVehicle.id} · {selectedVehicle.variant.replace('_', ' ')} · {selectedVehicle.connectorType}
                </p>
              </div>
            </div>
            <button
              type="button"
              className="toast-close"
              onClick={() => setSelection(null)}
              aria-label="Close vehicle inspector"
            >
              <X size={18} />
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
            <span className={`status-tag ${STATE_BADGE_CLASS[selectedVehicle.state] || 'neutral'}`}>
              {selectedVehicle.state}
            </span>
            <span className="tabular" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
              Arrived {selectedVehicle.arrivalTimeLabel}
            </span>
          </div>

          {/* Booking Ticket Summary */}
          <div
            style={{
              padding: '10px 12px',
              marginBottom: 12,
              borderRadius: 8,
              background: 'var(--bg-surface-muted)',
              border: '1px solid var(--border-subtle)',
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: '8px 12px',
            }}
          >
            <div>
              <div className="kpi-label">Booking ID</div>
              <div className="tabular" style={{ fontSize: 14, fontWeight: 700, fontFamily: 'var(--font-mono)', color: 'var(--text-primary)' }}>
                {selectedVehicle.bookingId || selectedVehicle.id}
              </div>
            </div>
            <div>
              <div className="kpi-label">Booking Slot</div>
              <div className="tabular" style={{ fontSize: 14, fontWeight: 700, color: 'var(--accent-green)' }}>
                {selectedVehicle.bookingSlotNumber ||
                  (selectedVehicle.assignedBayId ? selectedVehicle.assignedBayId : `Queue #${(selectedVehicle.queueSlotIndex ?? 0) + 1}`)}
              </div>
            </div>
            <div>
              <div className="kpi-label">Booked Time</div>
              <div className="tabular" style={{ fontSize: 13, fontWeight: 600 }}>
                {selectedVehicle.bookedStartLabel || selectedVehicle.arrivalTimeLabel}–{selectedVehicle.bookedEndLabel || '—'}
              </div>
            </div>
            <div>
              <div className="kpi-label">Time Taken</div>
              <div className="tabular" style={{ fontSize: 13, fontWeight: 600 }}>
                {selectedVehicle.chargingElapsedMinutes ?? 0} min
                {selectedVehicle.slotRemainingMinutes > 0
                  ? ` · ${selectedVehicle.slotRemainingMinutes}m left`
                  : selectedVehicle.state === EV_STATES.COMPLETED || selectedVehicle.state === EV_STATES.DEPARTING
                    ? ' · Done'
                    : ''}
              </div>
            </div>
          </div>

          <div className="detail-stat-grid">
            <div>
              <div className="kpi-label">Battery SoC / Target</div>
              <div className="tabular" style={{ fontSize: 15, fontWeight: 700, color: 'var(--accent-green)' }}>
                {selectedVehicle.socPct.toFixed(1)}% / {selectedVehicle.targetSocPct}%
              </div>
              <div className="tabular" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                Min required: {selectedVehicle.minRequiredSocPct}%
              </div>
            </div>
            <div>
              <div className="kpi-label">Charging Power</div>
              <div className="tabular" style={{ fontSize: 15, fontWeight: 700 }}>
                {selectedVehicle.chargingPowerKw.toFixed(1)} kW
              </div>
              <div className="tabular" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                Max {selectedVehicle.maxAcceptKw} kW · {Math.round((selectedVehicle.chargingEfficiency ?? 0.92) * 100)}% eff.
              </div>
            </div>
            <div>
              <div className="kpi-label">Energy Needed</div>
              <div className="tabular" style={{ fontSize: 14, fontWeight: 600 }}>
                {(selectedVehicle.energyNeededKwh ?? 0).toFixed(1)} kWh
              </div>
              <div className="tabular" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                Delivered: {selectedVehicle.deliveredKwh.toFixed(2)} kWh
              </div>
            </div>
            <div>
              <div className="kpi-label">Priority / Est. Time</div>
              <div className="tabular" style={{ fontSize: 14, fontWeight: 600 }}>
                #{selectedVehicle.schedulerRank ?? '—'} · {(selectedVehicle.priorityScore ?? 0).toFixed(1)} pts
              </div>
              <div className="tabular" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                ETA {selectedVehicle.etaMinutes > 0 ? `${selectedVehicle.etaMinutes}m` : selectedVehicle.estimatedTimeMinutes ? `${selectedVehicle.estimatedTimeMinutes}m` : '—'}
              </div>
            </div>
          </div>

          {selectedVehicle.minChargeWarning && (
            <div className="callout callout-danger" role="alert" style={{ marginTop: 10, padding: '8px 10px', fontSize: 12 }}>
              <strong>Min Charge Warning:</strong> {selectedVehicle.minChargeWarning}
            </div>
          )}

          <div style={{ marginTop: 10, fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
            <div><strong>Scheduler:</strong> {selectedVehicle.schedulerReason || selectedVehicle.stateReason}</div>
            {selectedVehicle.priorityBreakdown && (
              <div className="tabular" style={{ marginTop: 6, fontSize: 11, color: 'var(--text-muted)' }}>
                Score: Base {selectedVehicle.priorityBreakdown.basePriority} · Min {selectedVehicle.priorityBreakdown.minChargeProtection} · Deadline {selectedVehicle.priorityBreakdown.deadlineUrgency} · Trip/Event {selectedVehicle.priorityBreakdown.tripAndEvent} · Wait {selectedVehicle.priorityBreakdown.fairnessAging}
                {selectedVehicle.starvationProtected ? ' · Starvation Protected' : ''}
              </div>
            )}

            <details style={{ marginTop: 8 }}>
              <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: 12 }}>
                Scheduling Preferences &amp; Targets
              </summary>
              <div className="stack-sm" style={{ marginTop: 8 }}>
                <label className="field-label" style={{ marginBottom: 0 }}>
                  User Target SoC ({selectedVehicle.targetSocPct}%)
                  <input
                    type="range"
                    min={Math.max(10, Math.ceil(selectedVehicle.socPct))}
                    max={100}
                    value={selectedVehicle.targetSocPct}
                    onChange={(e) => {
                      updateVehicleSchedulingPreferences(simStateRef.current, selectedVehicle.id, {
                        targetSocPct: Number(e.target.value),
                      });
                      setSimSnapshot((prev) => ({
                        ...prev,
                        vehicles: simStateRef.current.vehicles.map((v) => ({ ...v })),
                      }));
                    }}
                    style={{ width: '100%' }}
                  />
                </label>
                <label className="field-label" style={{ marginBottom: 0 }}>
                  Min Required SoC ({selectedVehicle.minRequiredSocPct}%)
                  <input
                    type="range"
                    min={10}
                    max={100}
                    value={selectedVehicle.minRequiredSocPct}
                    onChange={(e) => {
                      updateVehicleSchedulingPreferences(simStateRef.current, selectedVehicle.id, {
                        minRequiredSocPct: Number(e.target.value),
                      });
                      setSimSnapshot((prev) => ({
                        ...prev,
                        vehicles: simStateRef.current.vehicles.map((v) => ({ ...v })),
                      }));
                    }}
                    style={{ width: '100%' }}
                  />
                </label>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  <label className="field-label" style={{ marginBottom: 0 }}>
                    Priority
                    <select
                      className="select-input"
                      style={{ minHeight: 30, padding: '3px 6px', fontSize: 12 }}
                      value={selectedVehicle.userPriority || 'normal'}
                      onChange={(e) => {
                        updateVehicleSchedulingPreferences(simStateRef.current, selectedVehicle.id, {
                          userPriority: e.target.value,
                        });
                        setSimSnapshot((prev) => ({
                          ...prev,
                          vehicles: simStateRef.current.vehicles.map((v) => ({ ...v })),
                        }));
                      }}
                    >
                      <option value="low">Low</option>
                      <option value="normal">Normal</option>
                      <option value="high">High</option>
                      <option value="critical">Critical</option>
                    </select>
                  </label>
                  <label className="field-label" style={{ marginBottom: 0 }}>
                    Event
                    <select
                      className="select-input"
                      style={{ minHeight: 30, padding: '3px 6px', fontSize: 12 }}
                      value={selectedVehicle.eventImportance || 'none'}
                      onChange={(e) => {
                        updateVehicleSchedulingPreferences(simStateRef.current, selectedVehicle.id, {
                          eventImportance: e.target.value,
                        });
                        setSimSnapshot((prev) => ({
                          ...prev,
                          vehicles: simStateRef.current.vehicles.map((v) => ({ ...v })),
                        }));
                      }}
                    >
                      <option value="none">Standard</option>
                      <option value="work">Work Commute</option>
                      <option value="fleet_dispatch">Fleet Dispatch</option>
                      <option value="medical">Medical</option>
                      <option value="emergency">Emergency</option>
                    </select>
                  </label>
                </div>
              </div>
            </details>

            {selectedVehicle.assignedChargerId && (
              <div style={{ marginTop: 8 }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ width: '100%' }}
                  onClick={() =>
                    setSelection({ kind: 'charger', id: selectedVehicle.assignedChargerId })
                  }
                >
                  Inspect {selectedVehicle.assignedChargerId} ({selectedVehicle.assignedBayId})
                </button>
              </div>
            )}
          </div>
        </aside>
      )}

      {/* Unified Contextual Inspector: Charger & Parking Bay */}
      {selectedCharger && (
        <aside className="sim-inspector-card" aria-label={`Charger inspector for ${selectedCharger.chargerId}`}>
          <div className="panel-header" style={{ marginBottom: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Zap size={18} color="#15803d" />
              <div>
                <h2 className="panel-title tabular">
                  {selectedCharger.chargerId} · {selectedCharger.bayId}
                </h2>
                <p className="panel-subtitle">
                  {selectedCharger.ratedKw} kW {selectedCharger.connectorType} Kiosk
                </p>
              </div>
            </div>
            <button
              type="button"
              className="toast-close"
              onClick={() => setSelection(null)}
              aria-label="Close charger inspector"
            >
              <X size={18} />
            </button>
          </div>

          <div style={{ marginBottom: 10 }}>
            <span
              className={`status-tag ${
                selectedCharger.status === 'unavailable'
                  ? 'danger'
                  : selectedCharger.throttledReason
                    ? 'warning'
                    : selectedCharger.status === 'occupied'
                      ? 'cyan'
                      : 'success'
              }`}
            >
              {selectedCharger.throttledReason
                ? 'Occupied · Throttled'
                : selectedCharger.status.toUpperCase()}
            </span>
          </div>

          <div className="detail-stat-grid">
            <div>
              <div className="kpi-label">Live Output</div>
              <div className="tabular" style={{ fontSize: 16, fontWeight: 700, color: 'var(--accent-green)' }}>
                {selectedCharger.currentPowerKw.toFixed(1)} kW
              </div>
            </div>
            <div>
              <div className="kpi-label">Session Energy</div>
              <div className="tabular" style={{ fontSize: 16, fontWeight: 700 }}>
                {selectedCharger.deliveredKwh.toFixed(2)} kWh
              </div>
            </div>
            <div>
              <div className="kpi-label">Current Vehicle</div>
              <div className="tabular" style={{ fontSize: 14, fontWeight: 600 }}>
                {selectedCharger.activeVehicleId || 'None'}
              </div>
            </div>
            <div>
              <div className="kpi-label">Session Progress</div>
              <div className="tabular" style={{ fontSize: 14, fontWeight: 600 }}>
                {selectedCharger.sessionProgressPct}%
              </div>
            </div>
          </div>

          {selectedCharger.throttledReason && (
            <div className="callout callout-warning" style={{ marginTop: 10, padding: '8px 10px', fontSize: 12 }}>
              {selectedCharger.throttledReason}
            </div>
          )}

          {chargerVehicle && (
            <div style={{ marginTop: 10 }}>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ width: '100%' }}
                onClick={() => setSelection({ kind: 'vehicle', id: chargerVehicle.id })}
              >
                Inspect Vehicle {chargerVehicle.id} ({Math.round(chargerVehicle.socPct)}%)
              </button>
            </div>
          )}
        </aside>
      )}

      {/* Unified Contextual Inspector: Grid Substation & Coordinator */}
      {selection?.kind === 'hub' && (
        <aside className="sim-inspector-card" aria-label="Grid Substation and Coordinator Inspector">
          <div className="panel-header" style={{ marginBottom: 12 }}>
            <div>
              <h2 className="panel-title">Grid Substation &amp; Coordinator</h2>
              <p className="panel-subtitle">Transformer, Battery &amp; FL Aggregator</p>
            </div>
            <button
              type="button"
              className="toast-close"
              onClick={() => setSelection(null)}
              aria-label="Close substation inspector"
            >
              <X size={18} />
            </button>
          </div>

          <div className="detail-stat-grid">
            <div>
              <div className="kpi-label">Grid Limit</div>
              <div className="tabular" style={{ fontSize: 15.5, fontWeight: 700 }}>
                {gridCapacityKw} kW
              </div>
            </div>
            <div>
              <div className="kpi-label">Total Demand</div>
              <div className="tabular" style={{ fontSize: 15.5, fontWeight: 700, color: 'var(--accent-green)' }}>
                {summary.totalDemandKw.toFixed(1)} kW
              </div>
            </div>
            <div>
              <div className="kpi-label">FL Model Status</div>
              <div className="tabular" style={{ fontSize: 13.5, fontWeight: 600 }}>
                {latestRound
                  ? `${latestRound.model_version || `R${latestRound.round_number}`} · ${latestRound.global_mae} kWh MAE`
                  : 'Not trained'}
              </div>
            </div>
            <div>
              <div className="kpi-label">Ledger Integrity</div>
              <div
                style={{
                  fontSize: 13.5,
                  fontWeight: 600,
                  color: verificationValid ? 'var(--accent-green)' : 'var(--status-danger)',
                }}
              >
                {verificationValid === true ? (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <ShieldCheck size={14} /> Verified
                  </span>
                ) : verificationValid === false ? (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <ShieldAlert size={14} /> Invalid
                  </span>
                ) : (
                  'Checking'
                )}
              </div>
            </div>
          </div>

          <p style={{ marginTop: 10, fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
            {simStateRef.current.coordinatorExplanation}
          </p>

          {simSnapshot.scheduler?.decisions?.length > 0 && (
            <div style={{ marginTop: 10 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 6 }}>
                Adaptive Scheduler Queue ({simSnapshot.scheduler.decisions.length} EVs · {simSnapshot.scheduler.preemptionsCount || 0} switches)
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 220, overflowY: 'auto' }}>
                {simSnapshot.scheduler.decisions.map((d) => (
                  <div
                    key={d.vehicleId}
                    onClick={() => setSelection({ kind: 'vehicle', id: d.vehicleId })}
                    style={{
                      padding: '6px 8px',
                      borderRadius: 6,
                      border: `1px solid ${d.minChargeAchievable ? 'var(--border-subtle)' : 'rgba(220, 38, 38, 0.45)'}`,
                      background: 'var(--bg-surface-muted)',
                      fontSize: 11.5,
                      cursor: 'pointer',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                      <strong className="tabular">#{d.rank} {d.vehicleId}</strong>
                      <span className="tabular" style={{ color: 'var(--text-muted)' }}>
                        {d.decision} · {d.allocatedKw > 0 ? `${d.allocatedKw} kW` : `${d.energyNeededKwh.toFixed(1)} kWh`} · {d.priorityScore.toFixed(0)}pts
                      </span>
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
                      {d.reason}
                    </div>
                    {!d.minChargeAchievable && d.minChargeWarning && (
                      <div style={{ fontSize: 11, color: 'var(--status-danger)', marginTop: 2 }}>
                        {d.minChargeWarning}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {latestNeg && (
            <div style={{ marginTop: 8, fontSize: 11.5, color: 'var(--text-muted)' }}>
              Last Negotiation: {latestNeg.coordinator_decision.total_allocated_kwh} kWh allocated ·{' '}
              Validation {latestNeg.validation?.passed ? 'passed' : 'checked'}
            </div>
          )}

          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <Link to="/federated" className="btn btn-secondary" style={{ flex: 1 }}>
              FL Console
            </Link>
            <Link to="/negotiation" className="btn btn-secondary" style={{ flex: 1 }}>
              Negotiation
            </Link>
            <Link to="/ledger" className="btn btn-secondary" style={{ flex: 1 }}>
              Ledger
            </Link>
          </div>
        </aside>
      )}

      {/* Collapsible Bottom Playback & Coordination Dock */}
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

            <button
              type="button"
              className="btn btn-ghost"
              onClick={resetSimulationState}
              title="Reset EV simulation to initial window"
            >
              <RefreshCw size={14} />
              <span>Reset</span>
            </button>

            <div className="sim-speed-group" role="group" aria-label="Real-life charging speed run">
              {SPEED_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => setSpeed(preset.speed)}
                  className={`sim-speed-btn ${Math.abs(speed - preset.speed) < 0.01 ? 'active' : ''}`}
                  style={{ whiteSpace: 'nowrap', padding: '5px 10px' }}
                >
                  {preset.label}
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
              aria-label="Dataset timeline scrubber"
            />

            <button
              type="button"
              className="btn btn-secondary"
              onClick={handleTriggerFlRound}
              disabled={flRunning}
            >
              <Network size={15} />
              <span>{flRunning ? 'Training...' : 'Run FL Round'}</span>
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

import TrafficReplay from './TrafficReplay';

function SimulationView({ replay, handoff }) {
  const navigate = useNavigate();
  const [status, setStatus] = useState({ ready: false, error: '' });
  const { environment, addToast } = useApp();
  const validHandoff = handoff?.freshImport && (replay || environment?.dataset_id === handoff.datasetId);
  const ready = useCallback(() => {
    setStatus({ ready: true, error: '' });
    addToast('success', replay ? 'ACN replay ready' : 'City environment ready', 'The 3D environment has rendered.');
  }, [addToast, replay]);
  const failed = useCallback((error) => setStatus({ ready: false, error }), []);
  return <div style={replay ? { height: '100%', overflow: 'auto' } : {
    height: '100%', display: 'grid', gridTemplateRows: validHandoff ? 'auto minmax(0, 1fr)' : 'minmax(0, 1fr)',
  }}>
    {validHandoff && (
      <div className={`callout ${status.error ? 'callout-danger' : status.ready ? 'callout-success' : ''}`}
        role={status.error ? 'alert' : 'status'} style={{ margin: '8px 12px' }}>
        {status.error || (status.ready ? '3D environment ready.' : 'Dataset validated and saved. Initializing the 3D environment…')}
        {handoff.warnings?.length > 0 && <details><summary>Import notes</summary><ul>
          {handoff.warnings.map((warning) => <li key={warning}>{warning}</li>)}
        </ul></details>}
      </div>
    )}
    {replay
      ? <HistoricalCharging importId={replay === 'latest' ? undefined : replay} onBack={() => navigate('/simulation')}
          onSceneReady={validHandoff ? ready : undefined} onSceneError={failed} />
      : <EnergySimulation openHistory={() => navigate('/simulation?replay=latest')}
          onSceneReady={validHandoff ? ready : undefined} onSceneError={failed} />}
  </div>;
}

export default function SimulationPage() {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  if (params.get('mode') === 'traffic' && location.state?.traffic) {
    return <TrafficReplay key={location.key} dataset={location.state.traffic} selectedSite={location.state.trafficSite} />;
  }
  return <SimulationView key={location.key} replay={params.get('replay')} handoff={location.state} />;
}
