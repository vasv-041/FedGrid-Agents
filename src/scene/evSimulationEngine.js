/**
 * Deterministic EV Charging Lifecycle & Adaptive Grid-Aware Coordinator Engine.
 * Single source of truth for vehicle states, charger occupancy, queue management,
 * delivered kWh, and adaptive priority/SJF/FIFO/fairness scheduling.
 *
 * Lifecycle States:
 *   1. APPROACHING -> follows entry road toward plaza apron
 *   2. QUEUED      -> waits in designated queue lane when bays or grid capacity are constrained
 *   3. ASSIGNED    -> coordinator locks compatible free charger & power schedule
 *   4. PARKING     -> follows smooth drive-aisle waypoints into assigned numbered bay
 *   5. CONNECTING  -> stationary in bay, attaches charging connector
 *   6. CHARGING    -> updates SoC %, delivered kWh, kW rate, ETA while parked
 *   7. PAUSED      -> connected in bay but temporarily paused by adaptive scheduler
 *   8. COMPLETED   -> reaches target SoC, logs session completion
 *   9. DEPARTING   -> disconnects, frees charger, exits bay onto exit road and leaves scene
 */

import { CHARGING_BAYS, QUEUE_SLOTS, ROADS } from './cityLayout.js';
import {
  calculateEnergyNeededKwh,
  computeSafeChargingPowerKw,
  estimateChargingTimeHours,
  runAdaptiveScheduleCycle,
  SCHEDULER_DEFAULTS,
} from './adaptiveChargingScheduler.js';

export const EV_STATES = {
  APPROACHING: 'APPROACHING',
  QUEUED: 'QUEUED',
  ASSIGNED: 'ASSIGNED',
  PARKING: 'PARKING',
  CONNECTING: 'CONNECTING',
  CHARGING: 'CHARGING',
  PAUSED: 'PAUSED',
  COMPLETED: 'COMPLETED',
  DEPARTING: 'DEPARTING',
};

const VEHICLE_VARIANTS = [
  { type: 'compact', color: '#475569', bodyLen: 1.65, bodyW: 0.92, bodyH: 0.44, cabLen: 0.94, cabH: 0.34, cabOffset: -0.08, batteryKwh: 52, compatibleConnectors: ['CCS2', 'Type2'], maxAcceptKw: 75 },
  { type: 'sedan', color: '#cbd5e1', bodyLen: 1.92, bodyW: 0.96, bodyH: 0.42, cabLen: 1.02, cabH: 0.34, cabOffset: -0.06, batteryKwh: 68, compatibleConnectors: ['CCS2', 'Type2'], maxAcceptKw: 150 },
  { type: 'suv', color: '#334155', bodyLen: 1.98, bodyW: 1.04, bodyH: 0.5, cabLen: 1.2, cabH: 0.4, cabOffset: -0.1, batteryKwh: 82, compatibleConnectors: ['CCS2', 'Type2'], maxAcceptKw: 150 },
  { type: 'hatchback', color: '#2563eb', bodyLen: 1.72, bodyW: 0.94, bodyH: 0.44, cabLen: 1.04, cabH: 0.36, cabOffset: -0.14, batteryKwh: 58, compatibleConnectors: ['CCS2', 'Type2'], maxAcceptKw: 100 },
  { type: 'delivery_van', color: '#e2e8f0', bodyLen: 2.15, bodyW: 1.04, bodyH: 0.68, cabLen: 0.62, cabH: 0.42, cabOffset: 0.55, batteryKwh: 90, compatibleConnectors: ['CCS2'], maxAcceptKw: 150 },
  { type: 'fleet_ev', color: '#15803d', bodyLen: 1.88, bodyW: 0.96, bodyH: 0.44, cabLen: 1.0, cabH: 0.35, cabOffset: -0.05, batteryKwh: 64, compatibleConnectors: ['CCS2', 'Type2'], maxAcceptKw: 110 },
];

const PRIORITY_CYCLE = ['normal', 'high', 'normal', 'low', 'critical', 'normal', 'high'];
const EVENT_CYCLE = ['none', 'work', 'none', 'fleet_dispatch', 'medical', 'none', 'work'];

function dist2D(ax, az, bx, bz) {
  return Math.hypot(bx - ax, bz - az);
}

function normalizeAngleDiff(target, current) {
  let diff = target - current;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

function buildApproachPath() {
  return [
    { x: -23.0, z: ROADS.southMainZ + 0.78 },
    { x: -12.0, z: ROADS.southMainZ + 0.78 },
    { x: -7.0, z: ROADS.southMainZ + 0.78 },
    { x: -7.0, z: 7.4 },
  ];
}

function buildParkingPath(bay, vehicle) {
  const aisleZ = 0.75;
  // If coming from behind QUEUE-01 along x=-7.0, swing smoothly into the open bypass lane at x=-5.4
  // (clear of BAY-01/BAY-05 west edge at -4.575) so waiting cars never deadlock a newly assigned EV.
  const behindFrontQueue = vehicle.x <= -6.1 && vehicle.z > 0.9;
  if (behindFrontQueue) {
    return [
      { x: -5.4, z: Math.max(aisleZ, vehicle.z - 0.5) },
      { x: -5.4, z: aisleZ },
      { x: bay.x, z: aisleZ },
      { x: bay.x, z: bay.z },
    ];
  }
  const atAisle = Math.abs(vehicle.x + 7) < 0.4 && Math.abs(vehicle.z) <= 0.85;
  return [
    ...(atAisle ? [] : [{ x: -7.0, z: aisleZ }]),
    { x: bay.x, z: aisleZ },
    { x: bay.x, z: bay.z },
  ];
}

function buildReturnToQueuePath(bay, slot) {
  // Route back to queue on the west bypass (-8.4) so returning EVs never block QUEUE-01 head-on.
  return [
    { x: bay.x, z: -0.75 },
    { x: -8.4, z: -0.75 },
    { x: -8.4, z: slot.z + 0.9 },
    { x: slot.x, z: slot.z },
  ];
}

function buildDeparturePath(bay) {
  return [
    { x: bay.x, z: 0.0 },
    { x: 7.4, z: 0.0 },
    { x: 7.4, z: ROADS.southMainZ + 0.78 },
    { x: 24.5, z: ROADS.southMainZ + 0.78 },
  ];
}

function parseBaseMinutes(timeLabel = '08:00') {
  const match = /^(\d{1,2}):(\d{2})/.exec(String(timeLabel || ''));
  if (!match) return 8 * 60;
  return (Number(match[1]) % 24) * 60 + (Number(match[2]) % 60);
}

export function formatSimClockLabel(baseTimeLabel = '08:00', offsetHours = 0) {
  const totalMins = Math.round(parseBaseMinutes(baseTimeLabel) + Math.max(0, offsetHours) * 60);
  const minsInDay = ((totalMins % 1440) + 1440) % 1440;
  const hh = String(Math.floor(minsInDay / 60)).padStart(2, '0');
  const mm = String(minsInDay % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function createVehicle(seqNum, overrides = {}) {
  const variant = VEHICLE_VARIANTS[(seqNum - 1) % VEHICLE_VARIANTS.length];
  const initialSoc = overrides.socPct ?? (26 + ((seqNum * 11) % 32));
  const targetSoc = overrides.targetSocPct ?? SCHEDULER_DEFAULTS.defaultTargetSocPct;
  const minRequiredSoc =
    overrides.minRequiredSocPct ?? Math.min(targetSoc, 38 + ((seqNum * 7) % 22));
  const batteryKwh = overrides.batteryCapacityKwh ?? variant.batteryKwh;
  const arrivalSimHours = overrides.arrivalSimHours ?? 0;
  const stayDurationHours =
    overrides.stayDurationHours ?? Number((1.35 + ((seqNum * 0.55) % 2.5)).toFixed(2));
  const departureDeadlineHours =
    overrides.departureDeadlineHours ?? Number((arrivalSimHours + stayDurationHours).toFixed(2));
  const tripDistanceKm =
    overrides.tripDistanceKm ?? (seqNum % 4 === 0 ? 210 : 40 + ((seqNum * 27) % 130));
  const isLongTrip = overrides.isLongTrip ?? tripDistanceKm >= 150;
  const userPriority = overrides.userPriority ?? PRIORITY_CYCLE[seqNum % PRIORITY_CYCLE.length];
  const eventImportance = overrides.eventImportance ?? EVENT_CYCLE[seqNum % EVENT_CYCLE.length];
  const chargingEfficiency = overrides.chargingEfficiency ?? SCHEDULER_DEFAULTS.defaultEfficiency;
  const energyNeededKwh = calculateEnergyNeededKwh(batteryKwh, initialSoc, targetSoc);
  const minEnergyNeededKwh = calculateEnergyNeededKwh(batteryKwh, initialSoc, minRequiredSoc);

  const bookingId = overrides.bookingId || `FG-${1000 + seqNum}`;
  const estHours = Math.max(
    0.25,
    estimateChargingTimeHours(energyNeededKwh, Math.min(50, variant.maxAcceptKw), chargingEfficiency)
  );
  const slotDurationMinutes =
    overrides.slotDurationMinutes ?? Math.max(15, Math.round((estHours * 60) / 5) * 5);
  const bookedStartLabel = overrides.bookedStartLabel || overrides.arrivalTimeLabel || '08:00';
  const bookedEndLabel =
    overrides.bookedEndLabel || formatSimClockLabel(bookedStartLabel, slotDurationMinutes / 60);

  return {
    id: overrides.id || `EV-${100 + seqNum}`,
    bookingId,
    bookingSlotNumber: overrides.bookingSlotNumber ?? null,
    bookedStartLabel,
    bookedEndLabel,
    slotDurationMinutes,
    chargingElapsedHours: overrides.chargingElapsedHours ?? 0,
    chargingElapsedMinutes: overrides.chargingElapsedMinutes ?? 0,
    slotRemainingMinutes: overrides.slotRemainingMinutes ?? slotDurationMinutes,
    slotCompletedLabel: overrides.slotCompletedLabel ?? null,
    variant: variant.type,
    spec: variant,
    connectorType: variant.compatibleConnectors[0],
    compatibleConnectors: variant.compatibleConnectors,
    maxAcceptKw: variant.maxAcceptKw,
    batteryCapacityKwh: batteryKwh,
    chargingEfficiency,
    socPct: initialSoc,
    minRequiredSocPct: minRequiredSoc,
    targetSocPct: targetSoc,
    energyNeededKwh,
    minEnergyNeededKwh,
    deliveredKwh: 0,
    chargingPowerKw: 0,
    etaMinutes: 0,
    assignedBayId: null,
    assignedChargerId: null,
    queueSlotIndex: null,
    state: EV_STATES.APPROACHING,
    stateReason: 'Inbound along Main Avenue',
    arrivalTimeLabel: overrides.arrivalTimeLabel || '08:00',
    arrivalSeq: overrides.arrivalSeq ?? seqNum,
    arrivalSimHours,
    stayDurationHours,
    departureDeadlineHours,
    userPriority,
    tripDistanceKm,
    isLongTrip,
    eventImportance,
    waitingHours: 0,
    preemptedCount: 0,
    lastSwitchSimHours: arrivalSimHours,
    isPaused: false,
    priorityScore: 0,
    priorityBand: 0,
    schedulerRank: null,
    priorityBreakdown: null,
    minChargeAchievable: true,
    minChargeWarning: null,
    starvationProtected: false,
    schedulerDecision: 'APPROACHING',
    schedulerReason: 'Inbound along Main Avenue',
    x: -22.5,
    z: ROADS.southMainZ + 0.78,
    yaw: Math.PI / 2,
    speed: 3.4,
    waypoints: buildApproachPath(),
    waypointIdx: 0,
    phaseTimer: 0,
    sessionLoggedStart: false,
    sessionLoggedComplete: false,
    ...overrides,
  };
}

/**
 * Create initial deterministic simulation state with staggered active EVs so the plaza
 * opens populated across Approaching, Queued, Charging, and Departing lifecycle stages.
 */
export function createInitialSimulationState(startTimestamp = '', infrastructure = null) {
  const bays = infrastructure?.bays ?? CHARGING_BAYS;
  const chargers = bays.map((bay, idx) => ({
    ...bay,
    status: !infrastructure && idx === 7 ? 'unavailable' : 'available', // 1 maintenance bay demonstrates unavailable handling
    activeVehicleId: null,
    reservedForVehicleId: null,
    currentPowerKw: 0,
    deliveredKwh: 0,
    sessionProgressPct: 0,
    throttledReason: null,
    pausedReason: null,
  }));

  const timeShort = startTimestamp ? startTimestamp.slice(11, 16) : '08:00';
  const vehicles = [];
  if (infrastructure && !infrastructure.seedVehicles) {
    return {
      nextSeq: 1,
      vehicles,
      chargers,
      baseTimeLabel: timeShort,
      completedHandovers: 0,
      simElapsedHours: 0,
      lastRecalculatedHours: -1,
      recalculationCount: 0,
      preemptionsCount: 0,
      schedulerSummary: null,
      activeWarnings: new Set(),
      coordinationDirective: null,
      coordinatorExplanation:
        'Adaptive scheduler coordinates priority, SJF, FIFO, min-charge protection, and grid limits.',
      wasThrottled: false,
      events: [],
      slotEnergy: new Map(),
      runId: crypto.randomUUID(),
    };
  }

  // 4 vehicles already in active CHARGING / CONNECTING states in Bays 01, 02, 05, 07
  const seededBays = [
    {
      seq: 1,
      bayIdx: 0,
      soc: 68,
      minRequiredSocPct: 45,
      targetSocPct: 100,
      userPriority: 'normal',
      eventImportance: 'work',
      stayDurationHours: 2.2,
      delivered: 18.4,
      state: EV_STATES.CHARGING,
    },
    {
      seq: 2,
      bayIdx: 1,
      soc: 52,
      minRequiredSocPct: 40,
      targetSocPct: 100,
      userPriority: 'low',
      eventImportance: 'none',
      stayDurationHours: 3.4,
      delivered: 12.1,
      state: EV_STATES.CHARGING,
    },
    {
      seq: 3,
      bayIdx: 4,
      soc: 74,
      minRequiredSocPct: 50,
      targetSocPct: 100,
      userPriority: 'high',
      eventImportance: 'none',
      stayDurationHours: 1.4,
      delivered: 9.6,
      state: EV_STATES.CHARGING,
    },
    {
      seq: 4,
      bayIdx: 6,
      soc: 31,
      minRequiredSocPct: 55,
      targetSocPct: 100,
      userPriority: 'critical',
      eventImportance: 'medical',
      tripDistanceKm: 230,
      isLongTrip: true,
      stayDurationHours: 0.9,
      delivered: 3.2,
      state: EV_STATES.CONNECTING,
    },
  ];

  seededBays.forEach((sb) => {
    const bay = chargers[sb.bayIdx];
    if (!bay || bay.status === 'unavailable') return;
    const estHours = Math.max(
      0.25,
      estimateChargingTimeHours(
        calculateEnergyNeededKwh(VEHICLE_VARIANTS[(sb.seq - 1) % VEHICLE_VARIANTS.length].batteryKwh, sb.soc, sb.targetSocPct),
        Math.min(bay.ratedKw, VEHICLE_VARIANTS[(sb.seq - 1) % VEHICLE_VARIANTS.length].maxAcceptKw),
        SCHEDULER_DEFAULTS.defaultEfficiency
      )
    );
    const slotDurationMinutes = Math.max(20, Math.round(((estHours + 0.35) * 60) / 5) * 5);
    const bookedStartLabel = timeShort;
    const v = createVehicle(sb.seq, {
      socPct: sb.soc,
      minRequiredSocPct: sb.minRequiredSocPct,
      targetSocPct: sb.targetSocPct,
      userPriority: sb.userPriority,
      eventImportance: sb.eventImportance,
      tripDistanceKm: sb.tripDistanceKm,
      isLongTrip: sb.isLongTrip,
      stayDurationHours: sb.stayDurationHours,
      departureDeadlineHours: sb.stayDurationHours,
      deliveredKwh: sb.delivered,
      state: sb.state,
      assignedBayId: bay.bayId,
      assignedChargerId: bay.chargerId,
      bookingSlotNumber: `Slot ${bay.bayNumber}`,
      bookedStartLabel,
      bookedEndLabel: formatSimClockLabel(bookedStartLabel, slotDurationMinutes / 60),
      slotDurationMinutes,
      chargingElapsedHours: sb.state === EV_STATES.CHARGING ? 0.32 : 0,
      chargingElapsedMinutes: sb.state === EV_STATES.CHARGING ? 19 : 0,
      slotRemainingMinutes: Math.max(5, slotDurationMinutes - (sb.state === EV_STATES.CHARGING ? 19 : 0)),
      x: bay.x,
      z: bay.z,
      yaw: bay.yaw,
      speed: 0,
      waypoints: [],
      waypointIdx: 0,
      phaseTimer: sb.state === EV_STATES.CONNECTING ? 0.8 : 0,
      arrivalTimeLabel: timeShort,
      stateReason:
        sb.state === EV_STATES.CHARGING
          ? `Charging at ${bay.chargerId} (${bay.ratedKw} kW)`
          : `Securing ${bay.connectorType} cable at ${bay.chargerId}`,
      sessionLoggedStart: sb.state === EV_STATES.CHARGING,
    });
    bay.status = 'occupied';
    bay.activeVehicleId = v.id;
    vehicles.push(v);
  });

  // 2 vehicles APPROACHING cleanly staggered on Main Avenue
  vehicles.push(
    createVehicle(5, {
      x: -16.0,
      z: ROADS.southMainZ + 0.78,
      yaw: Math.PI / 2,
      waypointIdx: 1,
      arrivalTimeLabel: timeShort,
      userPriority: 'normal',
      stayDurationHours: 2.5,
      departureDeadlineHours: 2.5,
    }),
    createVehicle(6, {
      x: -22.0,
      z: ROADS.southMainZ + 0.78,
      yaw: Math.PI / 2,
      waypointIdx: 0,
      arrivalTimeLabel: timeShort,
      userPriority: 'high',
      eventImportance: 'fleet_dispatch',
      stayDurationHours: 1.6,
      departureDeadlineHours: 1.6,
    })
  );

  // 1 vehicle QUEUED at QUEUE-01 waiting for coordination / slot
  vehicles.push(
    createVehicle(7, {
      state: EV_STATES.QUEUED,
      queueSlotIndex: 0,
      x: QUEUE_SLOTS[0].x,
      z: QUEUE_SLOTS[0].z,
      yaw: QUEUE_SLOTS[0].yaw,
      speed: 0,
      waypoints: [],
      arrivalTimeLabel: timeShort,
      minRequiredSocPct: 50,
      socPct: 34,
      userPriority: 'high',
      stayDurationHours: 1.2,
      departureDeadlineHours: 1.2,
      stateReason: 'Waiting in queue for next scheduled dispatch slot',
    })
  );

  return {
    nextSeq: 8,
    baseTimeLabel: timeShort,
    completedHandovers: 0,
    simElapsedHours: 0,
    lastRecalculatedHours: -1,
    recalculationCount: 0,
    preemptionsCount: 0,
    schedulerSummary: null,
    activeWarnings: new Set(),
    vehicles,
    chargers,
    coordinationDirective: null,
    coordinatorExplanation:
      'Adaptive scheduler balances priority, SJF, FIFO, minimum charge protection, and grid limits.',
    wasThrottled: false,
    events: [],
    slotEnergy: new Map(),
    runId: crypto.randomUUID(),
  };
}

/**
 * Produce ordered lifecycle persistence events for vehicles that start already
 * inside the plaza (when `seedVehicles: true`) so SQLite session tracking never
 * rejects subsequent tick updates with HTTP 409.
 */
export function buildSeedLifecycleEvents(simState, baseTimestamp = '') {
  if (!simState?.runId || !Array.isArray(simState.vehicles)) return [];
  const validIso = Number.isFinite(Date.parse(baseTimestamp))
    ? new Date(Date.parse(baseTimestamp)).toISOString()
    : new Date().toISOString();
  const events = [];
  for (const v of simState.vehicles) {
    const base = {
      runId: simState.runId,
      sessionId: `${simState.runId}:${v.id}`,
      vehicleId: v.id,
      simulatedTimestamp: validIso,
      policy: 'green_first',
    };
    events.push({
      ...base,
      type: 'VEHICLE_ARRIVED',
      variant: v.variant,
      deliveredKwh: 0,
      powerKw: 0,
    });
    if (v.assignedBayId && v.assignedChargerId) {
      const chg = simState.chargers?.find((c) => c.bayId === v.assignedBayId);
      events.push({
        ...base,
        type: 'CHARGER_ASSIGNED',
        chargerId: v.assignedChargerId,
        bayId: v.assignedBayId,
        ratedKw: chg?.ratedKw || 50,
        deliveredKwh: 0,
        powerKw: 0,
      });
    }
    if (v.state === EV_STATES.CHARGING && v.assignedBayId && v.assignedChargerId) {
      const chg = simState.chargers?.find((c) => c.bayId === v.assignedBayId);
      events.push({
        ...base,
        type: 'CHARGING_SESSION_STARTED',
        chargerId: v.assignedChargerId,
        bayId: v.assignedBayId,
        ratedKw: chg?.ratedKw || 50,
        deliveredKwh: Number(v.deliveredKwh || 0),
        powerKw: Number(Math.min(chg?.ratedKw || 50, v.maxAcceptKw || 50).toFixed(1)),
      });
    }
  }
  return events;
}

/**
 * Update a vehicle's user-selected scheduling parameters live and trigger recalculation.
 */
export function updateVehicleSchedulingPreferences(simState, vehicleId, updates = {}) {
  const vehicle = simState?.vehicles?.find((v) => v.id === vehicleId);
  if (!vehicle) return null;

  if (updates.targetSocPct !== undefined) {
    const val = Number(updates.targetSocPct);
    if (Number.isFinite(val)) {
      vehicle.targetSocPct = Math.min(100, Math.max(Math.ceil(vehicle.socPct), Math.max(5, val)));
    }
  }
  if (updates.minRequiredSocPct !== undefined) {
    const val = Number(updates.minRequiredSocPct);
    if (Number.isFinite(val)) {
      vehicle.minRequiredSocPct = Math.min(100, Math.max(0, val));
    }
  }
  if (updates.userPriority !== undefined) {
    vehicle.userPriority = updates.userPriority;
  }
  if (updates.eventImportance !== undefined) {
    vehicle.eventImportance = updates.eventImportance;
  }
  if (updates.tripDistanceKm !== undefined) {
    const km = Math.max(0, Number(updates.tripDistanceKm) || 0);
    vehicle.tripDistanceKm = km;
    vehicle.isLongTrip = km >= 150;
  }
  if (updates.isLongTrip !== undefined) {
    vehicle.isLongTrip = Boolean(updates.isLongTrip);
  }
  if (updates.stayDurationHours !== undefined) {
    const stay = Math.max(0.15, Number(updates.stayDurationHours) || 1);
    vehicle.stayDurationHours = stay;
    vehicle.departureDeadlineHours = Number((vehicle.arrivalSimHours + stay).toFixed(3));
  }
  if (updates.departureDeadlineHours !== undefined) {
    const dl = Number(updates.departureDeadlineHours);
    if (Number.isFinite(dl)) vehicle.departureDeadlineHours = Math.max(0, dl);
  }

  vehicle.energyNeededKwh = calculateEnergyNeededKwh(
    vehicle.batteryCapacityKwh,
    vehicle.socPct,
    vehicle.targetSocPct
  );
  vehicle.minEnergyNeededKwh = calculateEnergyNeededKwh(
    vehicle.batteryCapacityKwh,
    vehicle.socPct,
    vehicle.minRequiredSocPct
  );
  simState.lastRecalculatedHours = -1;
  return vehicle;
}

/**
 * Apply a validated coordination schedule from /api/negotiate onto the simulation.
 */
export function applyCoordinationSchedule(simState, negotiationResult) {
  if (!negotiationResult || !negotiationResult.validation?.passed) {
    return simState;
  }

  const schedule = negotiationResult.schedule || [];
  const totalAllocated = Number(negotiationResult.coordinator_decision?.total_allocated_kwh || 0);
  const totalRequested = Math.max(1, Number(negotiationResult.coordinator_decision?.total_requested_kwh || 1));
  const allocationRatio = Math.min(1, totalAllocated / totalRequested);

  const preferredPolicy = schedule[0]?.policy || 'green_first';

  simState.coordinationDirective = {
    id: negotiationResult.id,
    mode: negotiationResult.mode,
    allocationRatio,
    slotTotalsKwh: negotiationResult.coordinator_decision?.slot_totals_kwh,
    preferredPolicy,
    deferredSites: schedule.filter((s) => s.deferred_kwh > 0).map((s) => s.node_id),
    clearedAt: negotiationResult.timestamp,
  };
  simState.coordinatorExplanation = negotiationResult.explanation;
  simState.lastRecalculatedHours = -1;
  return simState;
}

/**
 * Advance the entire EV lifecycle state machine deterministically by `dtSeconds` (real frame delta).
 * When paused (`!isPlaying`), callers do not invoke this function, guaranteeing everything stops cleanly.
 */
export function stepEvSimulation(simState, dtSeconds, context) {
  const {
    speedMultiplier = 1,
    gridCapacityKw = 220,
    buildingLoadKw = 100,
    timestampLabel = '00:00',
    timestamp = '',
    requireAuthorization = false,
    dominantPolicy = 'green_first',
    scenarioMode = 'simulated_ev',
    onEvent: emitEvent = null,
  } = context;

  const onEvent = emitEvent && ((event) => emitEvent({
    ...event,
    ...(simState.runId && event.vehicleId ? {
      runId: simState.runId,
      sessionId: `${simState.runId}:${event.vehicleId}`,
      simulatedTimestamp: timestamp || event.simulatedTimestamp,
    } : {}),
  }));

  if (scenarioMode === 'data_only' || dtSeconds <= 0) {
    return computeOperationalSummary(simState, gridCapacityKw, buildingLoadKw, scenarioMode);
  }

  // At 1x speed: 1 real second = 1.2 simulated minutes (0.02 sim hours)
  // So: 1 hr = 10s -> speed 5 | 1 hr = 1m -> speed 50/60 (0.8333) | 1 hr = 1m 30s -> speed 50/90 (0.5556)
  const clampedDt = Math.min(dtSeconds, 0.05);
  const simDeltaSec = clampedDt * speedMultiplier;
  const visualDeltaSec = clampedDt * Math.max(1, Math.min(speedMultiplier, 8));
  const simDeltaHours = simDeltaSec * 0.02;
  const moveDt = clampedDt * Math.max(1.15, Math.min(speedMultiplier, 3.2));
  simState.simElapsedHours += simDeltaHours;
  const baseClock = simState.baseTimeLabel || timestampLabel || '08:00';

  const chargers = simState.chargers;
  const vehicles = simState.vehicles;

  const directive = simState.coordinationDirective;
  const effectivePolicy = directive?.preferredPolicy || dominantPolicy;
  const directiveRatio = directive?.allocationRatio ?? 1.0;

  // Compute remaining grid headroom available for EV charging
  const gridHeadroomKw = Math.max(0, gridCapacityKw - buildingLoadKw);
  const scheduledKw = directive?.slotTotalsKwh
    ? directive.slotTotalsKwh[timestampLabel] ?? 0
    : requireAuthorization ? 0 : gridHeadroomKw;
  const slotKey = timestamp ? timestamp.slice(0, 13) : '';
  const spent = slotKey ? simState.slotEnergy?.get(slotKey) ?? 0 : 0;
  const budgetKw = slotKey && directive ? Math.max(0, scheduledKw - spent) / simDeltaHours : scheduledKw;
  const availableGridKw = Math.min(gridHeadroomKw, scheduledKw, budgetKw);
  const waitReason = !directive && requireAuthorization ? 'Run agent negotiation to authorize charging'
    : scheduledKw <= 0 ? 'No approved allocation in this hour'
    : budgetKw <= 0 ? 'Approved energy for this hour has been delivered'
    : gridHeadroomKw <= 0 ? 'Waiting for available grid power' : 'Waiting for a compatible free charging bay';

  // Accumulate waiting time for fairness & starvation prevention
  for (const v of vehicles) {
    if (v.state === EV_STATES.QUEUED || v.state === EV_STATES.PAUSED) {
      v.waitingHours = (v.waitingHours || 0) + simDeltaHours;
    } else if (v.state === EV_STATES.APPROACHING && v.speed < 0.2) {
      v.waitingHours = (v.waitingHours || 0) + simDeltaHours;
    }
    v.energyNeededKwh = calculateEnergyNeededKwh(v.batteryCapacityKwh, v.socPct, v.targetSocPct);
    v.minEnergyNeededKwh = calculateEnergyNeededKwh(v.batteryCapacityKwh, v.socPct, v.minRequiredSocPct);
  }

  // Periodic recalculation OR immediate recalculation on grid/state changes
  const stateSig = `${vehicles.map((v) => `${v.id}:${v.state}`).join('|')}#${chargers.map((c) => c.status).join('|')}`;
  const gridChanged = Math.abs(availableGridKw - (simState._lastSchedulerGridKw ?? -1)) > 0.25;
  const periodicDue =
    simState.lastRecalculatedHours === undefined ||
    simState.lastRecalculatedHours < 0 ||
    simState.simElapsedHours - simState.lastRecalculatedHours >= SCHEDULER_DEFAULTS.recalculationIntervalHours;

  if (periodicDue || gridChanged || stateSig !== simState._lastSchedulerSig || !simState._lastCycle) {
    simState.lastRecalculatedHours = simState.simElapsedHours;
    simState.recalculationCount = (simState.recalculationCount || 0) + 1;
    simState._lastSchedulerGridKw = availableGridKw;
    simState._lastSchedulerSig = stateSig;
    simState._lastCycle = runAdaptiveScheduleCycle({
      vehicles,
      chargers,
      availableGridKw,
      simElapsedHours: simState.simElapsedHours,
      policy: effectivePolicy,
      allocationRatio: directiveRatio,
      waitReason,
    });
  }

  const cycle = simState._lastCycle;

  // Apply evaluated priority scores, breakdowns, warnings & decision explanations to vehicle objects
  const decisionById = new Map(cycle.decisions.map((d) => [d.vehicleId, d]));
  for (const v of vehicles) {
    const dec = decisionById.get(v.id);
    if (!dec) continue;
    v.priorityScore = dec.priorityScore;
    v.priorityBand = dec.priorityBand;
    v.schedulerRank = dec.rank;
    v.priorityBreakdown = dec.priorityBreakdown;
    v.estimatedTimeMinutes = dec.estimatedTimeMinutes;
    v.minChargeAchievable = dec.minChargeAchievable;
    v.minChargeWarning = dec.minChargeWarning;
    v.starvationProtected = dec.starvationProtected;
    v.schedulerDecision = dec.decision;
    v.schedulerReason = dec.reason;
  }

  // Emit minimum-charge feasibility warnings once per active warning onset
  simState.activeWarnings ??= new Set();
  const currentWarningIds = new Set(cycle.warnings.map((w) => w.vehicleId));
  for (const id of [...simState.activeWarnings]) {
    if (!currentWarningIds.has(id)) simState.activeWarnings.delete(id);
  }
  for (const w of cycle.warnings) {
    if (!simState.activeWarnings.has(w.vehicleId)) {
      simState.activeWarnings.add(w.vehicleId);
      onEvent?.({
        type: 'MIN_CHARGE_WARNING',
        vehicleId: w.vehicleId,
        warning: w.warning,
        timestamp: timestampLabel,
      });
    }
  }

  // Apply Safe Preemptions (only if queue has room or can swap safely)
  if (cycle.preemptions.length > 0) {
    for (const p of cycle.preemptions) {
      const victim = vehicles.find((v) => v.id === p.preemptedVehicleId);
      const chg = chargers.find((c) => c.chargerId === p.chargerId);
      const incoming = vehicles.find((v) => v.id === p.incomingVehicleId);
      if (!victim || !chg || !incoming) continue;
      if (victim.state !== EV_STATES.CHARGING && victim.state !== EV_STATES.PAUSED) continue;

      const swapSlotIdx =
        incoming.queueSlotIndex !== null && incoming.queueSlotIndex !== undefined
          ? incoming.queueSlotIndex
          : Math.min(
              QUEUE_SLOTS.length - 1,
              vehicles.filter((o) => o.state === EV_STATES.QUEUED).length
            );
      const targetSlot = QUEUE_SLOTS[swapSlotIdx] || QUEUE_SLOTS[0];

      // Release charger safely & reserve it for incoming priority EV
      chg.status = 'available';
      chg.activeVehicleId = null;
      chg.reservedForVehicleId = incoming.id;
      chg.currentPowerKw = 0;
      chg.throttledReason = null;
      chg.pausedReason = null;

      victim.assignedBayId = null;
      victim.assignedChargerId = null;
      victim.chargingPowerKw = 0;
      victim.isPaused = true;
      victim.preemptedCount = (victim.preemptedCount || 0) + 1;
      victim.lastSwitchSimHours = simState.simElapsedHours;
      victim.state = EV_STATES.QUEUED;
      victim.queueSlotIndex = swapSlotIdx;
      victim.waypoints = buildReturnToQueuePath(chg, targetSlot);
      victim.waypointIdx = 0;
      victim.stateReason = p.preemptedReason;
      victim.schedulerDecision = 'PREEMPTED';
      victim.schedulerReason = p.preemptedReason;

      simState.preemptionsCount = (simState.preemptionsCount || 0) + 1;
      simState.lastRecalculatedHours = -1;

      onEvent?.({
        type: 'VEHICLE_PREEMPTED',
        vehicleId: victim.id,
        incomingVehicleId: incoming.id,
        chargerId: chg.chargerId,
        bayId: chg.bayId,
        reason: p.preemptedReason,
        timestamp: timestampLabel,
      });
    }
  }

  // Track throttling across active bays
  let anyThrottled = false;

  // Compute live strictly-bounded per-vehicle power for this tick
  let remainingTickGridKw = Math.max(0, availableGridKw);
  const tickPowerById = new Map();
  const orderedConnected = cycle.decisions.filter((d) => {
    const v = vehicles.find((item) => item.id === d.vehicleId);
    return v && (v.state === EV_STATES.CHARGING || v.state === EV_STATES.PAUSED) && v.assignedChargerId;
  });

  // First honor scheduler power plan while clamping strictly to live availableGridKw, charger.ratedKw, and vehicle.maxAcceptKw
  for (const d of orderedConnected) {
    const v = vehicles.find((item) => item.id === d.vehicleId);
    const chg = chargers.find((c) => c.chargerId === v.assignedChargerId);
    if (!v || !chg) continue;
    const plan = cycle.powerPlanById.get(v.id);
    const safeCap = computeSafeChargingPowerKw({
      chargerRatedKw: chg.ratedKw,
      vehicleMaxAcceptKw: v.maxAcceptKw || 150,
      policy: effectivePolicy,
      allocationRatio: directiveRatio,
    });
    const desired = plan ? Math.min(plan.assignedKw, safeCap) : 0;
    const clamped = Math.min(desired, remainingTickGridKw);
    const activeKw = clamped >= SCHEDULER_DEFAULTS.minActivePowerKw ? clamped : 0;
    tickPowerById.set(v.id, { activeKw, safeCap, paused: activeKw <= 0, plan });
    remainingTickGridKw = Math.max(0, remainingTickGridKw - activeKw);
  }

  // 1. Update ASSIGNED / CONNECTING / CHARGING / PAUSED / COMPLETED vehicles & charger outputs
  vehicles.forEach((v) => {
    const chg = v.assignedChargerId
      ? chargers.find((c) => c.chargerId === v.assignedChargerId)
      : null;

    if (v.state === EV_STATES.ASSIGNED) {
      v.phaseTimer += visualDeltaSec;
      v.speed = 0;
      if (v.phaseTimer >= 0.45) {
        v.phaseTimer = 0;
        v.state = EV_STATES.PARKING;
        v.stateReason = `Routing to ${v.assignedBayId} (${v.assignedChargerId})`;
      }
      return;
    }

    if (v.state === EV_STATES.CONNECTING) {
      v.phaseTimer += visualDeltaSec;
      v.chargingPowerKw = 0;
      if (availableGridKw <= 0) {
        v.stateReason = waitReason;
        return;
      }
      if (v.phaseTimer >= 1.1) {
        v.state = EV_STATES.CHARGING;
        v.isPaused = false;
        v.lastSwitchSimHours = simState.simElapsedHours;
        v.phaseTimer = 0;
        const startClock = formatSimClockLabel(baseClock, simState.simElapsedHours);
        v.bookedStartLabel = startClock;
        const safeCap = computeSafeChargingPowerKw({
          chargerRatedKw: chg ? chg.ratedKw : 50,
          vehicleMaxAcceptKw: v.maxAcceptKw || 150,
          policy: effectivePolicy,
          allocationRatio: directiveRatio,
        });
        const estHrs = Math.max(
          0.1,
          estimateChargingTimeHours(v.energyNeededKwh, Math.max(10, safeCap), v.chargingEfficiency ?? 0.92)
        );
        v.slotDurationMinutes = Math.max(10, Math.round(estHrs * 60));
        v.bookedEndLabel = formatSimClockLabel(startClock, v.slotDurationMinutes / 60);
        v.slotRemainingMinutes = v.slotDurationMinutes;
        const initialKw = Number(Math.min(remainingTickGridKw, safeCap).toFixed(1));
        v.stateReason = `Charging at ${initialKw} kW`;
        if (!v.sessionLoggedStart && onEvent) {
          v.sessionLoggedStart = true;
          onEvent({
            type: 'CHARGING_SESSION_STARTED',
            vehicleId: v.id,
            chargerId: v.assignedChargerId,
            bayId: v.assignedBayId,
            deliveredKwh: v.deliveredKwh,
            powerKw: initialKw,
            policy: effectivePolicy,
            negotiationId: directive?.id,
            timestamp: timestampLabel,
          });
        }
      }
      return;
    }

    if ((v.state === EV_STATES.CHARGING || v.state === EV_STATES.PAUSED) && chg) {
      const alloc = tickPowerById.get(v.id);
      const actualKw = alloc ? alloc.activeKw : 0;
      const safeCap = alloc ? alloc.safeCap : chg.ratedKw;
      const shouldPause = !alloc || alloc.paused || actualKw <= 0;

      if (shouldPause) {
        const wasCharging = v.state === EV_STATES.CHARGING;
        v.state = EV_STATES.PAUSED;
        v.isPaused = true;
        v.chargingPowerKw = 0;
        v.etaMinutes = 0;
        const pauseMsg = alloc?.plan?.reason || waitReason;
        v.stateReason = pauseMsg;
        v.schedulerDecision = 'PAUSED';
        v.schedulerReason = pauseMsg;
        chg.currentPowerKw = 0;
        chg.throttledReason = null;
        chg.pausedReason = pauseMsg;

        if (wasCharging) {
          onEvent?.({
            type: 'CHARGING_PAUSED',
            vehicleId: v.id,
            chargerId: v.assignedChargerId,
            bayId: v.assignedBayId,
            reason: pauseMsg,
            timestamp: timestampLabel,
          });
        }
        return;
      }

      // Actively charging (or resuming from PAUSED)
      if (v.state === EV_STATES.PAUSED) {
        v.state = EV_STATES.CHARGING;
        v.isPaused = false;
        v.lastSwitchSimHours = simState.simElapsedHours;
        chg.pausedReason = null;
        const resumeMsg = alloc?.plan?.reason || `Resumed at ${actualKw.toFixed(1)} kW`;
        onEvent?.({
          type: 'CHARGING_RESUMED',
          vehicleId: v.id,
          chargerId: v.assignedChargerId,
          bayId: v.assignedBayId,
          powerKw: Number(actualKw.toFixed(1)),
          reason: resumeMsg,
          timestamp: timestampLabel,
        });
      }

      v.chargingPowerKw = actualKw;
      const efficiency = v.chargingEfficiency ?? SCHEDULER_DEFAULTS.defaultEfficiency;
      const energyToTarget = calculateEnergyNeededKwh(
        v.batteryCapacityKwh,
        v.socPct,
        v.targetSocPct
      );
      const maxGridForTarget = energyToTarget / efficiency;
      const gridDrawKwh = Math.min(maxGridForTarget, actualKw * simDeltaHours);
      const addedBatteryKwh = gridDrawKwh * efficiency;

      v.deliveredKwh += gridDrawKwh;
      v.chargingElapsedHours = (v.chargingElapsedHours || 0) + simDeltaHours;
      v.chargingElapsedMinutes = Math.round(v.chargingElapsedHours * 60);
      v.negotiationId = gridDrawKwh > 0 && directive ? directive.id : v.negotiationId;
      if (
        simState.runId &&
        gridDrawKwh > 0 &&
        Math.floor(v.deliveredKwh) > Math.floor(v.deliveredKwh - gridDrawKwh)
      ) {
        onEvent?.({
          type: 'CHARGING_PROGRESS',
          vehicleId: v.id,
          chargerId: v.assignedChargerId,
          bayId: v.assignedBayId,
          deliveredKwh: v.deliveredKwh,
          negotiationId: v.negotiationId,
        });
      }
      if (slotKey && gridDrawKwh > 0) {
        simState.slotEnergy ??= new Map();
        simState.slotEnergy.set(slotKey, (simState.slotEnergy.get(slotKey) ?? 0) + gridDrawKwh);
      }

      v.socPct =
        gridDrawKwh >= maxGridForTarget - 1e-9
          ? v.targetSocPct
          : Math.min(v.targetSocPct, v.socPct + (addedBatteryKwh / v.batteryCapacityKwh) * 100);

      const remainingBatteryKwh = calculateEnergyNeededKwh(
        v.batteryCapacityKwh,
        v.socPct,
        v.targetSocPct
      );
      v.etaMinutes =
        actualKw > 0
          ? Math.max(1, Math.round(estimateChargingTimeHours(remainingBatteryKwh, actualKw, efficiency) * 60))
          : 0;
      v.slotRemainingMinutes = v.etaMinutes;
      v.bookedEndLabel = formatSimClockLabel(baseClock, simState.simElapsedHours + v.etaMinutes / 60);

      const isGridCapped = actualKw < safeCap - 0.25;
      if (isGridCapped) anyThrottled = true;

      chg.currentPowerKw = actualKw;
      chg.deliveredKwh = v.deliveredKwh;
      chg.sessionProgressPct = Math.min(100, Math.round((v.socPct / v.targetSocPct) * 100));
      chg.pausedReason = null;
      chg.throttledReason = isGridCapped
        ? `Adaptive limit ${actualKw.toFixed(1)} / ${safeCap.toFixed(0)} kW (Rank #${v.schedulerRank ?? '—'})`
        : null;

      v.stateReason = isGridCapped
        ? `Charging (${actualKw.toFixed(1)} kW · grid-aware Rank #${v.schedulerRank ?? '—'})`
        : `Charging at ${actualKw.toFixed(1)} kW (Rank #${v.schedulerRank ?? '—'} · ${effectivePolicy.replace('_', ' ')})`;

      if (v.socPct >= v.targetSocPct - 1e-6) {
        v.socPct = v.targetSocPct;
        v.state = EV_STATES.COMPLETED;
        v.isPaused = false;
        v.chargingPowerKw = 0;
        v.etaMinutes = 0;
        v.slotRemainingMinutes = 0;
        v.slotCompletedLabel = formatSimClockLabel(baseClock, simState.simElapsedHours);
        v.bookedEndLabel = v.slotCompletedLabel;
        v.phaseTimer = 0;
        v.schedulerDecision = 'COMPLETED';
        v.stateReason = `Target ${v.targetSocPct}% reached (${v.deliveredKwh.toFixed(1)} kWh delivered)`;
        v.schedulerReason = v.stateReason;
        chg.currentPowerKw = 0;
        chg.sessionProgressPct = 100;
        chg.throttledReason = null;
        chg.pausedReason = null;

        if (!v.sessionLoggedComplete && onEvent) {
          v.sessionLoggedComplete = true;
          onEvent({
            type: 'CHARGING_SESSION_COMPLETED',
            sessionId: simState.runId ? `${simState.runId}:${v.id}` : undefined,
            negotiationId: v.negotiationId,
            simulatedTimestamp: timestamp || timestampLabel,
            vehicleId: v.id,
            chargerId: v.assignedChargerId,
            bayId: v.assignedBayId,
            deliveredKwh: v.deliveredKwh,
            powerKw: actualKw,
            policy: effectivePolicy,
            timestamp: timestampLabel,
          });
        }
      }
      return;
    }

    if (v.state === EV_STATES.COMPLETED) {
      v.phaseTimer += visualDeltaSec;
      if (v.phaseTimer >= 1.3) {
        const bayObj = chargers.find((b) => b.bayId === v.assignedBayId);
        if (chg) {
          chg.status = 'available';
          chg.activeVehicleId = null;
          onEvent?.({ type: 'BAY_RELEASED', vehicleId: v.id, bayId: chg.bayId, chargerId: chg.chargerId });
          chg.currentPowerKw = 0;
          chg.deliveredKwh = 0;
          chg.sessionProgressPct = 0;
          chg.throttledReason = null;
          chg.pausedReason = null;
        }
        simState.completedHandovers = (simState.completedHandovers || 0) + 1;
        v.assignedBayId = null;
        v.assignedChargerId = null;
        v.state = EV_STATES.DEPARTING;
        v.stateReason = `Slot ${v.bookingSlotNumber || ''} finished · exiting plaza`.trim();
        v.waypoints = bayObj ? buildDeparturePath(bayObj) : [{ x: 24.5, z: ROADS.southMainZ + 0.78 }];
        v.waypointIdx = 0;
      }
    }
  });

  if (anyThrottled && !simState.wasThrottled && onEvent) {
    onEvent({
      type: 'SCHEDULE_ADJUSTED',
      availableGridKw: Number(availableGridKw.toFixed(1)),
      throttlePct: Math.round((availableGridKw / Math.max(1, gridCapacityKw)) * 100),
      timestamp: timestampLabel,
    });
  }
  simState.wasThrottled = anyThrottled;

  // 2. Coordinator assignment: assign QUEUED vehicles in adaptive scheduler ranked order
  const tryAssignVehicle = (v, preferredChargerId = null, assignReason = null) => {
    const currentChargingKw = chargers.reduce((s, c) => s + (c.currentPowerKw || 0), 0);
    if (availableGridKw < SCHEDULER_DEFAULTS.minActivePowerKw && availableGridKw <= 0) {
      return false;
    }
    if (availableGridKw <= 0 || currentChargingKw > availableGridKw * 1.05) {
      return false;
    }

    const eligible = chargers.filter(
      (c) =>
        c.status === 'available' &&
        !c.activeVehicleId &&
        (!c.reservedForVehicleId || c.reservedForVehicleId === v.id) &&
        v.compatibleConnectors.includes(c.connectorType) &&
        !vehicles.some(
          (o) =>
            (o.state === EV_STATES.DEPARTING ||
              (o.state === EV_STATES.QUEUED && o.waypoints.length > 0)) &&
            dist2D(o.x, o.z, c.x, c.z) < 2.4
        )
    );
    if (eligible.length === 0) return false;

    const freeCharger =
      (preferredChargerId && eligible.find((c) => c.chargerId === preferredChargerId)) ||
      eligible.sort((a, b) => {
        const aEff = Math.min(a.ratedKw, v.maxAcceptKw || 150);
        const bEff = Math.min(b.ratedKw, v.maxAcceptKw || 150);
        if (bEff !== aEff) return bEff - aEff;
        return a.chargerId.localeCompare(b.chargerId);
      })[0];

    if (!freeCharger) return false;

    freeCharger.status = 'occupied';
    freeCharger.activeVehicleId = v.id;
    freeCharger.reservedForVehicleId = null;
    freeCharger.deliveredKwh = v.deliveredKwh || 0;
    freeCharger.sessionProgressPct = Math.min(100, Math.round((v.socPct / v.targetSocPct) * 100));

    v.assignedBayId = freeCharger.bayId;
    v.assignedChargerId = freeCharger.chargerId;
    v.bookingSlotNumber = `Slot ${freeCharger.bayNumber}`;
    v.bookedStartLabel = formatSimClockLabel(baseClock, simState.simElapsedHours);
    v.bookedEndLabel = formatSimClockLabel(baseClock, simState.simElapsedHours + (v.slotDurationMinutes || 45) / 60);
    v.queueSlotIndex = null;
    v.isPaused = false;
    v.state = EV_STATES.ASSIGNED;
    v.phaseTimer = 0;
    v.lastSwitchSimHours = simState.simElapsedHours;
    v.waypoints = buildParkingPath(freeCharger, v);
    v.waypointIdx = 0;
    v.stateReason =
      assignReason ||
      `Selected ${freeCharger.chargerId} (${freeCharger.bayId}) · Rank #${v.schedulerRank ?? '—'}`;
    v.schedulerDecision = 'SELECTED';
    v.schedulerReason = v.stateReason;

    if (onEvent) {
      onEvent({
        type: 'CHARGER_ASSIGNED',
        vehicleId: v.id,
        chargerId: freeCharger.chargerId,
        bayId: freeCharger.bayId,
        negotiationId: directive?.id,
        ratedKw: freeCharger.ratedKw,
        timestamp: timestampLabel,
      });
    }
    return true;
  };

  // First honor any reserved preemption chargers whose bay just cleared
  for (const c of chargers) {
    if (c.reservedForVehicleId && c.status === 'available' && !c.activeVehicleId) {
      const targetV = vehicles.find((v) => v.id === c.reservedForVehicleId && v.state === EV_STATES.QUEUED);
      if (targetV) {
        tryAssignVehicle(targetV, c.chargerId, `Selected ${c.chargerId} (${c.bayId}) via safe preemption`);
      } else if (!vehicles.some((v) => v.id === c.reservedForVehicleId)) {
        c.reservedForVehicleId = null;
      }
    }
  }

  // Assign scheduled queued vehicles in strict scheduler rank order
  const rankedQueued = vehicles
    .filter((v) => v.state === EV_STATES.QUEUED && v.waypoints.length === 0)
    .sort((a, b) => (a.schedulerRank ?? 999) - (b.schedulerRank ?? 999) || (a.queueSlotIndex ?? 99) - (b.queueSlotIndex ?? 99));

  const assignmentMap = new Map(cycle.assignments.map((a) => [a.vehicleId, a]));
  rankedQueued.forEach((qv) => {
    const rec = assignmentMap.get(qv.id);
    if (rec && tryAssignVehicle(qv, rec.chargerId, rec.reason)) {
      return;
    }
    if (!tryAssignVehicle(qv)) {
      qv.stateReason = decisionById.get(qv.id)?.reason || waitReason;
    }
  });

  // Re-compact remaining settled queued vehicles to front queue slots without disturbing returning vehicles
  const settledQueued = vehicles
    .filter((v) => v.state === EV_STATES.QUEUED && v.waypoints.length === 0)
    .sort((a, b) => (a.queueSlotIndex ?? 99) - (b.queueSlotIndex ?? 99));
  const usedQueueIndices = new Set(
    vehicles
      .filter((v) => v.state === EV_STATES.QUEUED && v.waypoints.length > 0 && v.queueSlotIndex !== null)
      .map((v) => v.queueSlotIndex)
  );
  let nextFreeSlot = 0;
  settledQueued.forEach((qv) => {
    while (usedQueueIndices.has(nextFreeSlot) && nextFreeSlot < QUEUE_SLOTS.length) {
      nextFreeSlot += 1;
    }
    const slot = QUEUE_SLOTS[nextFreeSlot];
    if (slot) {
      usedQueueIndices.add(nextFreeSlot);
      if (qv.queueSlotIndex !== nextFreeSlot && dist2D(qv.x, qv.z, slot.x, slot.z) > 0.2) {
        qv.waypoints = [{ x: slot.x, z: slot.z }];
        qv.waypointIdx = 0;
      }
      qv.queueSlotIndex = nextFreeSlot;
      nextFreeSlot += 1;
    }
  });

  // 3. Move vehicles along waypoints with longitudinal & lane-aware headway separation
  vehicles.forEach((v, idx) => {
    if (
      v.state !== EV_STATES.APPROACHING &&
      v.state !== EV_STATES.PARKING &&
      v.state !== EV_STATES.DEPARTING &&
      !(v.state === EV_STATES.QUEUED && v.waypoints.length > 0)
    ) {
      v.speed = 0;
      return;
    }

    const wp = v.waypoints[v.waypointIdx];
    if (!wp) return;

    const dx = wp.x - v.x;
    const dz = wp.z - v.z;
    const d = Math.hypot(dx, dz);

    let blockedAhead = false;
    const dirX = d > 0.001 ? dx / d : Math.sin(v.yaw);
    const dirZ = d > 0.001 ? dz / d : Math.cos(v.yaw);

    for (let j = 0; j < vehicles.length; j += 1) {
      if (j === idx) continue;
      const other = vehicles[j];
      if (
        other.state === EV_STATES.CHARGING ||
        other.state === EV_STATES.PAUSED ||
        other.state === EV_STATES.CONNECTING ||
        other.state === EV_STATES.COMPLETED
      ) {
        continue;
      }
      // Assigned EVs entering bays have right-of-way over queued/returning EVs in adjacent lanes
      if (v.state === EV_STATES.PARKING && other.state === EV_STATES.QUEUED) {
        continue;
      }
      const ox = other.x - v.x;
      const oz = other.z - v.z;
      const forward = ox * dirX + oz * dirZ;
      const lateral = Math.abs(ox * dirZ - oz * dirX);
      if (forward > 0.35 && forward < 2.2 && lateral < 0.88) {
        blockedAhead = true;
        break;
      }
    }

    const cruiseSpeed = v.state === EV_STATES.PARKING ? 2.6 : 3.8;
    const targetSpeed = blockedAhead ? 0 : cruiseSpeed;
    v.speed += (targetSpeed - v.speed) * Math.min(1, moveDt * 8);

    if (d <= 0.14) {
      v.x = wp.x;
      v.z = wp.z;
      if (v.waypointIdx < v.waypoints.length - 1) {
        v.waypointIdx += 1;
      } else {
        if (v.state === EV_STATES.APPROACHING) {
          const assigned = tryAssignVehicle(v);
          if (!assigned) {
            const occupiedQueueCount = vehicles.filter((o) => o.state === EV_STATES.QUEUED).length;
            if (occupiedQueueCount >= QUEUE_SLOTS.length) {
              v.speed = 0;
              v.stateReason = waitReason;
              return;
            }
            let slotIdx = 0;
            const taken = new Set(
              vehicles
                .filter((o) => o.state === EV_STATES.QUEUED && o.queueSlotIndex !== null)
                .map((o) => o.queueSlotIndex)
            );
            while (taken.has(slotIdx) && slotIdx < QUEUE_SLOTS.length) slotIdx += 1;
            const slot = QUEUE_SLOTS[slotIdx] || QUEUE_SLOTS[occupiedQueueCount];
            v.state = EV_STATES.QUEUED;
            v.queueSlotIndex = slotIdx;
            v.waypoints = [{ x: slot.x, z: slot.z }];
            v.waypointIdx = 0;
            v.stateReason = waitReason;
          }
        } else if (v.state === EV_STATES.PARKING) {
          const bayObj = chargers.find((b) => b.bayId === v.assignedBayId);
          v.yaw = bayObj ? bayObj.yaw : v.yaw;
          v.speed = 0;
          v.state = EV_STATES.CONNECTING;
          onEvent?.({ type: 'VEHICLE_PARKED', vehicleId: v.id, bayId: v.assignedBayId });
          v.phaseTimer = 0;
          v.stateReason = `Connecting ${v.connectorType} cable at ${v.assignedChargerId}`;
        } else if (v.state === EV_STATES.QUEUED) {
          v.yaw = Math.PI;
          v.speed = 0;
          v.waypoints = [];
        } else if (v.state === EV_STATES.DEPARTING) {
          v.state = 'EXITED';
        }
      }
    } else if (v.speed > 0.01) {
      const stepDist = Math.min(d, v.speed * moveDt);
      v.x += (dx / d) * stepDist;
      v.z += (dz / d) * stepDist;
      const targetYaw = Math.atan2(dx, dz);
      v.yaw += normalizeAngleDiff(targetYaw, v.yaw) * Math.min(1, moveDt * 10);
    }
  });

  // 4. Remove exited vehicles and spawn new approaching EV when fleet count < target
  for (let i = simState.vehicles.length - 1; i >= 0; i -= 1) {
    if (simState.vehicles[i].state === 'EXITED') {
      simState.vehicles.splice(i, 1);
    }
  }

  const entryClear = !simState.vehicles.some((v) => dist2D(v.x, v.z, -23.0, ROADS.southMainZ + 0.78) < 4.5);
  if (chargers.length && simState.vehicles.length < Math.max(7, chargers.length + QUEUE_SLOTS.length) && entryClear) {
    const arrivalClock = formatSimClockLabel(baseClock, simState.simElapsedHours);
    const newEv = createVehicle(simState.nextSeq, {
      arrivalTimeLabel: arrivalClock,
      bookedStartLabel: arrivalClock,
      arrivalSimHours: simState.simElapsedHours,
    });
    simState.nextSeq += 1;
    simState.vehicles.push(newEv);
    if (onEvent) {
      onEvent({
        type: 'VEHICLE_ARRIVED',
        vehicleId: newEv.id,
        bookingId: newEv.bookingId,
        variant: newEv.variant,
        timestamp: arrivalClock,
      });
    }
  }

  simState.schedulerSummary = {
    lastRecalculatedHours: Number((simState.lastRecalculatedHours ?? 0).toFixed(3)),
    recalculationCount: simState.recalculationCount || 0,
    preemptionsCount: simState.preemptionsCount || 0,
    pausedCount: cycle.pausedCount,
    starvationProtectedCount: cycle.starvationProtectedCount,
    warnings: cycle.warnings,
    decisions: cycle.decisions,
  };

  return computeOperationalSummary(simState, gridCapacityKw, buildingLoadKw, scenarioMode);
}

export function computeOperationalSummary(
  simState,
  gridCapacityKw = 220,
  buildingLoadKw = 100,
  scenarioMode = 'simulated_ev'
) {
  const chargers = simState.chargers;
  const vehicles = simState.vehicles;

  if (scenarioMode === 'data_only') {
    const totalDemandKw = Number(buildingLoadKw.toFixed(1));
    return {
      activeSessions: 0,
      pausedSessions: 0,
      queuedCount: 0,
      chargingDemandKw: 0,
      availableGridKw: Number(Math.max(0, gridCapacityKw - totalDemandKw).toFixed(1)),
      availableBays: 0,
      totalBays: 0,
      totalDemandKw,
      utilizationPct: Math.min(130, Math.round((totalDemandKw / Math.max(1, gridCapacityKw)) * 100)),
      throttledCount: 0,
      warningCount: 0,
    };
  }

  const activeSessions = vehicles.filter(
    (v) => v.state === EV_STATES.CHARGING || v.state === EV_STATES.CONNECTING
  ).length;
  const pausedSessions = vehicles.filter((v) => v.state === EV_STATES.PAUSED).length;
  const queuedCount = vehicles.filter((v) => v.state === EV_STATES.QUEUED).length;
  const chargingDemandKw = Number(
    chargers.reduce((sum, c) => sum + (c.currentPowerKw || 0), 0).toFixed(1)
  );
  const availableBays = chargers.filter((c) => c.status === 'available').length;
  const totalDemandKw = Number((chargingDemandKw + buildingLoadKw).toFixed(1));
  const availableGridKw = Number(Math.max(0, gridCapacityKw - totalDemandKw).toFixed(1));
  const utilizationPct = Math.min(130, Math.round((totalDemandKw / Math.max(1, gridCapacityKw)) * 100));
  const throttledCount = chargers.filter((c) => Boolean(c.throttledReason || c.pausedReason)).length;
  const warningCount = vehicles.filter((v) => v.minChargeAchievable === false).length;

  return {
    activeSessions,
    pausedSessions,
    queuedCount,
    chargingDemandKw,
    availableGridKw,
    availableBays,
    totalBays: chargers.length,
    totalDemandKw,
    utilizationPct,
    throttledCount,
    warningCount,
    completedHandovers: simState.completedHandovers || 0,
  };
}
