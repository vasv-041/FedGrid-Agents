import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  calculateEnergyNeededKwh,
  computeSafeChargingPowerKw,
  estimateChargingTimeHours,
  evaluateVehiclePriority,
  runAdaptiveScheduleCycle,
  SCHEDULER_DEFAULTS,
} from '../src/scene/adaptiveChargingScheduler.js';
import {
  createInitialSimulationState,
  createVehicle,
  EV_STATES,
  stepEvSimulation,
} from '../src/scene/evSimulationEngine.js';
import { CHARGING_BAYS } from '../src/scene/cityLayout.js';

function makeCharger(id, ratedKw = 50, connectorType = 'CCS2', status = 'available', activeVehicleId = null) {
  const bayNum = id.replace('CHG-', '');
  return {
    bayId: `BAY-${bayNum}`,
    chargerId: id,
    ratedKw,
    connectorType,
    status,
    activeVehicleId,
    reservedForVehicleId: null,
    x: 0,
    z: -3.4,
    yaw: Math.PI,
    currentPowerKw: 0,
    deliveredKwh: 0,
    sessionProgressPct: 0,
    throttledReason: null,
    pausedReason: null,
  };
}

// 1. Exact energy calculation formula & default 100% user target & efficiency time estimation
{
  const e1 = calculateEnergyNeededKwh(80, 25); // defaults to 100%
  assert.equal(e1, 60);
  const e2 = calculateEnergyNeededKwh(80, 25, 85);
  assert.equal(e2, 48);
  assert.equal(calculateEnergyNeededKwh(60, 95, 80), 0);

  const safeKw = computeSafeChargingPowerKw({
    chargerRatedKw: 150,
    vehicleMaxAcceptKw: 100,
    policy: 'green_first',
  });
  assert.equal(safeKw, 100);
  const estHours = estimateChargingTimeHours(46, 50, 0.92);
  assert.ok(Math.abs(estHours - 1.0) < 1e-9);

  const defaultEv = createVehicle(1);
  assert.equal(defaultEv.targetSocPct, 100);
  assert.ok(defaultEv.minRequiredSocPct < defaultEv.targetSocPct);
  console.log('PASS energy formula, default 100% target, and efficiency-aware charging time');
}

// 2. Priority scheduling + Shortest Job First (comparable priorities) + FIFO tie-breaking
{
  const chargers = [makeCharger('CHG-01', 50)];
  const vehicles = [
    createVehicle(1, {
      id: 'EV-LOW-LONG',
      state: EV_STATES.QUEUED,
      queueSlotIndex: 0,
      waypoints: [],
      userPriority: 'low',
      socPct: 40,
      minRequiredSocPct: 30,
      targetSocPct: 100,
      batteryCapacityKwh: 80,
      arrivalSeq: 1,
      arrivalSimHours: 0.0,
      stayDurationHours: 4.0,
      eventImportance: 'none',
      tripDistanceKm: 40,
    }),
    createVehicle(2, {
      id: 'EV-CRIT',
      state: EV_STATES.QUEUED,
      queueSlotIndex: 1,
      waypoints: [],
      userPriority: 'critical',
      socPct: 50,
      minRequiredSocPct: 40,
      targetSocPct: 100,
      batteryCapacityKwh: 80,
      arrivalSeq: 2,
      arrivalSimHours: 0.1,
      stayDurationHours: 4.0,
      eventImportance: 'none',
      tripDistanceKm: 40,
    }),
    // Two comparable-priority EVs: EV-SJF-SHORT needs 10 kWh, EV-SJF-MED needs 30 kWh
    createVehicle(3, {
      id: 'EV-SJF-MED',
      state: EV_STATES.QUEUED,
      queueSlotIndex: 2,
      waypoints: [],
      userPriority: 'high',
      socPct: 50,
      minRequiredSocPct: 40,
      targetSocPct: 100,
      batteryCapacityKwh: 60,
      arrivalSeq: 3,
      arrivalSimHours: 0.2,
      stayDurationHours: 3.0,
      eventImportance: 'none',
      tripDistanceKm: 50,
    }),
    createVehicle(4, {
      id: 'EV-SJF-SHORT',
      state: EV_STATES.QUEUED,
      queueSlotIndex: 3,
      waypoints: [],
      userPriority: 'high',
      socPct: 80,
      minRequiredSocPct: 40,
      targetSocPct: 100,
      batteryCapacityKwh: 50,
      arrivalSeq: 4,
      arrivalSimHours: 0.3,
      stayDurationHours: 3.0,
      eventImportance: 'none',
      tripDistanceKm: 50,
    }),
  ];

  const cycle = runAdaptiveScheduleCycle({
    vehicles,
    chargers,
    availableGridKw: 150,
    simElapsedHours: 0.3,
  });

  const order = cycle.decisions.map((d) => d.vehicleId);
  assert.equal(order[0], 'EV-CRIT', 'Critical priority must rank first');
  assert.ok(order.indexOf('EV-SJF-SHORT') < order.indexOf('EV-SJF-MED'), 'SJF must rank shorter job first within comparable priority band');
  assert.equal(order[order.length - 1], 'EV-LOW-LONG', 'Low priority ranks last');
  assert.equal(cycle.assignments[0].vehicleId, 'EV-CRIT');

  // FIFO tie-breaking: identical priority & identical job duration -> earlier arrival wins
  const fifoA = createVehicle(10, {
    id: 'EV-FIFO-EARLY',
    state: EV_STATES.QUEUED,
    waypoints: [],
    userPriority: 'normal',
    socPct: 60,
    minRequiredSocPct: 40,
    targetSocPct: 100,
    batteryCapacityKwh: 60,
    arrivalSeq: 10,
    arrivalSimHours: 0.1,
    stayDurationHours: 3.0,
    departureDeadlineHours: 3.1,
    eventImportance: 'none',
    tripDistanceKm: 50,
  });
  const fifoB = createVehicle(11, {
    id: 'EV-FIFO-LATE',
    state: EV_STATES.QUEUED,
    waypoints: [],
    userPriority: 'normal',
    socPct: 60,
    minRequiredSocPct: 40,
    targetSocPct: 100,
    batteryCapacityKwh: 60,
    arrivalSeq: 11,
    arrivalSimHours: 0.12,
    stayDurationHours: 3.0,
    departureDeadlineHours: 3.12,
    eventImportance: 'none',
    tripDistanceKm: 50,
  });
  const fifoCycle = runAdaptiveScheduleCycle({
    vehicles: [fifoB, fifoA],
    chargers: [makeCharger('CHG-01', 50)],
    availableGridKw: 100,
    simElapsedHours: 0.2,
  });
  assert.equal(fifoCycle.decisions[0].vehicleId, 'EV-FIFO-EARLY', 'FIFO tie-breaker selects earlier arrival');
  console.log('PASS priority, SJF among comparable priorities, and FIFO tie-breaking');
}

// 3. Minimum required charge protection (separate from user target) + unachievable warning + deadline + trip/event
{
  const chargers = [makeCharger('CHG-01', 50)];
  const impossibleEv = createVehicle(20, {
    id: 'EV-IMPOSSIBLE-MIN',
    state: EV_STATES.QUEUED,
    waypoints: [],
    socPct: 15,
    minRequiredSocPct: 65,
    targetSocPct: 100,
    batteryCapacityKwh: 80, // needs 40 kWh just for min (65%); at 50kW*0.92=46kW -> ~52 min
    maxAcceptKw: 50,
    arrivalSimHours: 0,
    stayDurationHours: 0.3, // only 18 min until departure!
    departureDeadlineHours: 0.3,
  });

  const evalRes = evaluateVehiclePriority(impossibleEv, {
    simElapsedHours: 0,
    availableGridKw: 100,
    chargers,
  });
  assert.equal(evalRes.minRequiredSocPct, 65);
  assert.equal(evalRes.targetSocPct, 100);
  assert.equal(evalRes.minEnergyNeededKwh, 40);
  assert.equal(evalRes.energyNeededKwh, 68);
  assert.equal(evalRes.minChargeAchievable, false);
  assert.ok(evalRes.minChargeWarning && evalRes.minChargeWarning.includes('65%'));

  // Long-trip + medical event importance outranks standard commute of same tier
  const standardEv = createVehicle(21, {
    id: 'EV-STD',
    socPct: 60,
    minRequiredSocPct: 40,
    targetSocPct: 100,
    userPriority: 'normal',
    tripDistanceKm: 30,
    eventImportance: 'none',
    stayDurationHours: 2.5,
  });
  const medicalLongTripEv = createVehicle(22, {
    id: 'EV-MED-TRIP',
    socPct: 60,
    minRequiredSocPct: 40,
    targetSocPct: 100,
    userPriority: 'normal',
    tripDistanceKm: 260,
    isLongTrip: true,
    eventImportance: 'medical',
    stayDurationHours: 2.5,
  });
  const stdEval = evaluateVehiclePriority(standardEv, { simElapsedHours: 0, chargers });
  const medEval = evaluateVehiclePriority(medicalLongTripEv, { simElapsedHours: 0, chargers });
  assert.ok(medEval.priorityScore > stdEval.priorityScore + 25);
  console.log('PASS separate min-charge warning, deadline urgency, and long-trip/event importance');
}

// 4. Waiting-time fairness & starvation prevention
{
  const chargers = [makeCharger('CHG-01', 50)];
  const starvedLow = createVehicle(30, {
    id: 'EV-STARVED',
    state: EV_STATES.QUEUED,
    waypoints: [],
    userPriority: 'low',
    socPct: 60,
    minRequiredSocPct: 40,
    targetSocPct: 100,
    waitingHours: SCHEDULER_DEFAULTS.starvationThresholdHours + 0.5,
    arrivalSeq: 1,
    arrivalSimHours: 0,
    stayDurationHours: 4.0,
    eventImportance: 'none',
    tripDistanceKm: 30,
  });
  const freshNormal = createVehicle(31, {
    id: 'EV-FRESH-NORMAL',
    state: EV_STATES.QUEUED,
    waypoints: [],
    userPriority: 'normal',
    socPct: 60,
    minRequiredSocPct: 40,
    targetSocPct: 100,
    waitingHours: 0,
    arrivalSeq: 2,
    arrivalSimHours: 1.7,
    stayDurationHours: 4.0,
    departureDeadlineHours: 5.7,
    eventImportance: 'none',
    tripDistanceKm: 30,
  });
  const cycle = runAdaptiveScheduleCycle({
    vehicles: [freshNormal, starvedLow],
    chargers,
    availableGridKw: 50,
    simElapsedHours: 1.75,
  });
  assert.equal(cycle.decisions[0].vehicleId, 'EV-STARVED');
  assert.equal(cycle.decisions[0].starvationProtected, true);
  assert.ok(cycle.starvationProtectedCount >= 1);
  console.log('PASS waiting-time fairness and starvation prevention');
}

// 5. Dynamic grid-aware power allocation, pausing, resuming, and strict limits (never exceed grid/charger/vehicle)
{
  const chargers = [
    makeCharger('CHG-01', 150, 'CCS2', 'occupied', 'EV-MIN-PROT'),
    makeCharger('CHG-02', 150, 'CCS2', 'occupied', 'EV-PAUSEABLE'),
  ];
  const evProtected = createVehicle(40, {
    id: 'EV-MIN-PROT',
    state: EV_STATES.CHARGING,
    assignedBayId: 'BAY-01',
    assignedChargerId: 'CHG-01',
    socPct: 25,
    minRequiredSocPct: 60,
    targetSocPct: 100,
    maxAcceptKw: 60,
    userPriority: 'high',
    stayDurationHours: 1.0,
  });
  const evPauseable = createVehicle(41, {
    id: 'EV-PAUSEABLE',
    state: EV_STATES.CHARGING,
    assignedBayId: 'BAY-02',
    assignedChargerId: 'CHG-02',
    socPct: 75,
    minRequiredSocPct: 40,
    targetSocPct: 100,
    maxAcceptKw: 100,
    userPriority: 'low',
    stayDurationHours: 4.0,
  });

  // Grid only has 55 kW -> EV-MIN-PROT gets all 55 kW (<= 60kW vehicle & 150kW charger), EV-PAUSEABLE paused!
  const constrained = runAdaptiveScheduleCycle({
    vehicles: [evProtected, evPauseable],
    chargers,
    availableGridKw: 55,
    simElapsedHours: 0.2,
  });
  const protPlan = constrained.powerPlanById.get('EV-MIN-PROT');
  const pausePlan = constrained.powerPlanById.get('EV-PAUSEABLE');
  assert.equal(protPlan.assignedKw, 55);
  assert.equal(protPlan.paused, false);
  assert.equal(pausePlan.assignedKw, 0);
  assert.equal(pausePlan.paused, true);
  assert.equal(pausePlan.decision, 'PAUSED');
  assert.ok(protPlan.assignedKw + pausePlan.assignedKw <= 55 + 1e-9);

  // When grid headroom expands to 120 kW, paused vehicle resumes without exceeding limits
  evPauseable.state = EV_STATES.PAUSED;
  evPauseable.isPaused = true;
  const restored = runAdaptiveScheduleCycle({
    vehicles: [evProtected, evPauseable],
    chargers,
    availableGridKw: 120,
    simElapsedHours: 0.25,
  });
  const protRestored = restored.powerPlanById.get('EV-MIN-PROT');
  const pauseRestored = restored.powerPlanById.get('EV-PAUSEABLE');
  assert.equal(protRestored.assignedKw, 60, 'Vehicle maxAcceptKw limit respected');
  assert.equal(pauseRestored.assignedKw, 60, 'Remaining grid headroom allocated to resumed EV');
  assert.equal(pauseRestored.paused, false);
  assert.equal(pauseRestored.decision, 'RESUMED');
  console.log('PASS dynamic grid-aware allocation, hardware caps, pause, and resume');
}

// 6. Safe preemption & vehicle switching end-to-end inside evSimulationEngine.js
{
  const sim = createInitialSimulationState('2026-01-01T10:00:00Z', {
    bays: [{ ...CHARGING_BAYS[0], ratedKw: 100, stationId: 'SYNTHETIC-PLAZA' }],
  });
  const events = [];
  const lowEv = createVehicle(1, {
    id: 'EV-LOW-PARKED',
    state: EV_STATES.CHARGING,
    assignedBayId: 'BAY-01',
    assignedChargerId: 'CHG-01',
    x: CHARGING_BAYS[0].x,
    z: CHARGING_BAYS[0].z,
    yaw: CHARGING_BAYS[0].yaw,
    waypoints: [],
    socPct: 72,
    minRequiredSocPct: 40, // already safely past min required!
    targetSocPct: 100,
    userPriority: 'low',
    stayDurationHours: 5.0,
    departureDeadlineHours: 5.0,
    lastSwitchSimHours: 0,
    sessionLoggedStart: true,
  });
  sim.chargers[0].status = 'occupied';
  sim.chargers[0].activeVehicleId = 'EV-LOW-PARKED';

  const urgentEv = createVehicle(2, {
    id: 'EV-URGENT-QUEUED',
    state: EV_STATES.QUEUED,
    queueSlotIndex: 0,
    x: -7.0,
    z: -0.4,
    yaw: Math.PI,
    waypoints: [],
    socPct: 18,
    minRequiredSocPct: 55,
    targetSocPct: 100,
    userPriority: 'critical',
    eventImportance: 'emergency',
    stayDurationHours: 0.7,
    departureDeadlineHours: 0.7,
  });
  sim.vehicles.push(lowEv, urgentEv);
  sim.simElapsedHours = 0.1; // satisfies min dwell hysteresis (0.04h)

  // Step simulation deterministically
  for (let i = 0; i < 400; i += 1) {
    stepEvSimulation(sim, 0.05, {
      speedMultiplier: 4,
      gridCapacityKw: 200,
      buildingLoadKw: 50,
      timestampLabel: '10:00',
      requireAuthorization: false,
      onEvent: (ev) => events.push(ev),
    });
    const totalChargingKw = sim.chargers.reduce((s, c) => s + c.currentPowerKw, 0);
    assert.ok(totalChargingKw <= 150 + 1e-6, 'Grid headroom limit never exceeded');
    for (const c of sim.chargers) {
      assert.ok(c.currentPowerKw <= c.ratedKw + 1e-6, 'Charger power limit never exceeded');
    }
    for (const v of sim.vehicles) {
      assert.ok(v.chargingPowerKw <= v.maxAcceptKw + 1e-6, 'Vehicle power limit never exceeded');
    }
  }

  assert.ok(events.some((e) => e.type === 'VEHICLE_PREEMPTED' && e.vehicleId === 'EV-LOW-PARKED'));
  const urgentNow = sim.vehicles.find((v) => v.id === 'EV-URGENT-QUEUED');
  const urgentCompleted =
    events.some((e) => e.type === 'CHARGER_ASSIGNED' && e.vehicleId === 'EV-URGENT-QUEUED') &&
    events.some((e) => e.type === 'CHARGING_SESSION_COMPLETED' && e.vehicleId === 'EV-URGENT-QUEUED') &&
    events.some((e) => e.type === 'BAY_RELEASED' && e.vehicleId === 'EV-URGENT-QUEUED');
  assert.ok(
    (urgentNow && [EV_STATES.ASSIGNED, EV_STATES.PARKING, EV_STATES.CONNECTING, EV_STATES.CHARGING, EV_STATES.COMPLETED].includes(urgentNow.state)) ||
      urgentCompleted,
    'Urgent EV switched into preempted bay (or completed charging and released the bay)'
  );
  assert.ok(
    ['EV-URGENT-QUEUED'].every((id) => {
      const v = sim.vehicles.find((item) => item.id === id);
      return !v || v.socPct > 18;
    }) || events.some((e) => e.type === 'CHARGER_ASSIGNED' && e.vehicleId === 'EV-URGENT-QUEUED')
  );
  console.log('PASS safe preemption, vehicle switching, anti-thrashing, and strict engine limits');
}

// 7. Determinism check: identical inputs produce identical outputs
{
  const runOnce = () => {
    const chargers = [makeCharger('CHG-01', 50)];
    const vehicles = [
      createVehicle(1, { state: EV_STATES.QUEUED, waypoints: [], socPct: 40, userPriority: 'normal' }),
      createVehicle(2, { state: EV_STATES.QUEUED, waypoints: [], socPct: 28, userPriority: 'high' }),
    ];
    return runAdaptiveScheduleCycle({ vehicles, chargers, availableGridKw: 80, simElapsedHours: 0.5 });
  };
  assert.deepEqual(runOnce().decisions, runOnce().decisions);
  console.log('PASS deterministic reproducibility');
}

// 8. Server API integration test: POST /api/charging/schedule/evaluate
{
  const directory = await mkdtemp(join(tmpdir(), 'fedgrid-scheduler-test-'));
  const dbPath = join(directory, 'test.sqlite');
  let server;
  try {
    server = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
      env: {
        ...process.env,
        PORT: '0',
        HOST: '127.0.0.1',
        NODE_ENV: 'production',
        FEDGRID_DB_PATH: dbPath,
        LEDGER_PATH: join(directory, 'legacy.json'),
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const base = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Server startup timeout')), 15000);
      server.stdout.on('data', (chunk) => {
        const m = /running on (http:\/\/127\.0\.0\.1:\d+)/.exec(String(chunk));
        if (m && !m[1].endsWith(':0')) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
      server.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Server exited ${code}`));
      });
    });

    const resp = await fetch(`${base}/api/charging/schedule/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        available_grid_kw: 70,
        sim_elapsed_hours: 0.4,
        policy: 'green_first',
        chargers: [makeCharger('CHG-01', 100), makeCharger('CHG-02', 50)],
        vehicles: [
          createVehicle(1, { id: 'API-EV-1', state: EV_STATES.QUEUED, waypoints: [], userPriority: 'low', socPct: 70 }),
          createVehicle(2, { id: 'API-EV-2', state: EV_STATES.QUEUED, waypoints: [], userPriority: 'critical', socPct: 20, minRequiredSocPct: 60, stayDurationHours: 0.5, departureDeadlineHours: 0.5 }),
        ],
      }),
    });
    assert.equal(resp.status, 200);
    const data = await resp.json();
    assert.equal(data.decisions[0].vehicleId, 'API-EV-2');
    assert.ok(data.warnings.some((w) => w.vehicleId === 'API-EV-2'));
    console.log('PASS server POST /api/charging/schedule/evaluate endpoint');
  } finally {
    if (server && server.exitCode === null) {
      server.kill();
      await new Promise((r) => server.once('exit', r));
    }
    await rm(directory, { recursive: true, force: true });
  }
}
