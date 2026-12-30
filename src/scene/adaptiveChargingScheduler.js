/**
 * FedGrid Adaptive EV Charging Scheduler
 *
 * Modular, deterministic vehicle-level charging coordinator combining:
 *  1. Priority scheduling (base priority tiers)
 *  2. Shortest Job First (SJF) among comparable priority bands
 *  3. FIFO tie-breaking (arrival time & monotonic sequence)
 *  4. Departure deadline urgency
 *  5. Minimum required charge protection (separate from user target SoC)
 *  6. User-selected target charge (defaulting to 100%)
 *  7. Long-trip and event importance
 *  8. Waiting-time fairness & starvation prevention (aging + starvation guard)
 *  9. Dynamic grid-aware power allocation (strict grid, charger, and vehicle limits)
 * 10. Safe preemption, switching, pausing, and resuming with anti-thrashing hysteresis
 */

export const PRIORITY_TIERS = {
  low: { label: 'Low', score: 0 },
  normal: { label: 'Normal', score: 12 },
  high: { label: 'High', score: 26 },
  critical: { label: 'Critical', score: 44 },
};

export const EVENT_IMPORTANCE_WEIGHTS = {
  none: 0,
  work: 8,
  fleet_dispatch: 15,
  medical: 24,
  emergency: 32,
};

export const SCHEDULER_DEFAULTS = {
  defaultTargetSocPct: 100,
  defaultMinRequiredSocPct: 45,
  defaultEfficiency: 0.92,
  recalculationIntervalHours: 0.005, // ~18 simulated seconds (~0.25s real at 1x)
  priorityBandWidth: 10,
  sjfEpsilonHours: 0.002,
  minActivePowerKw: 1.0,
  minDwellBeforePreemptHours: 0.04,
  preemptionCooldownHours: 0.05,
  preemptionScoreMargin: 12,
  starvationThresholdHours: 1.25,
  starvationBoost: 24,
  fairnessMaxPoints: 40,
  fairnessPointsPerHour: 18,
};

function clamp(val, min, max) {
  return Math.min(max, Math.max(min, val));
}

function roundTo(val, decimals = 2) {
  const factor = 10 ** decimals;
  return Math.round((Number(val) + Number.EPSILON) * factor) / factor;
}

/**
 * Exact energy required formula:
 * energy_needed_kWh = battery_capacity_kWh * (target_percentage - current_percentage) / 100
 */
export function calculateEnergyNeededKwh(
  batteryCapacityKwh,
  currentPercentage,
  targetPercentage = SCHEDULER_DEFAULTS.defaultTargetSocPct
) {
  const cap = Math.max(0, Number(batteryCapacityKwh) || 0);
  const current = clamp(Number(currentPercentage) || 0, 0, 100);
  const target = clamp(Number(targetPercentage) ?? SCHEDULER_DEFAULTS.defaultTargetSocPct, 0, 100);
  const deltaPct = Math.max(0, target - current);
  return (cap * deltaPct) / 100;
}

/**
 * Safe charging power ceiling bounded by charger, vehicle, and optional policy cap.
 */
export function computeSafeChargingPowerKw({
  chargerRatedKw = 50,
  vehicleMaxAcceptKw = 150,
  policy = 'green_first',
  allocationRatio = 1.0,
  gridCapKw = Infinity,
}) {
  const hardwareCeiling = Math.max(0, Math.min(Number(chargerRatedKw) || 0, Number(vehicleMaxAcceptKw) || 0));
  let policyCeiling = hardwareCeiling;
  if (policy === 'battery_preserving') {
    policyCeiling = Math.min(hardwareCeiling, 35);
  } else if (policy === 'cost_first') {
    policyCeiling = Math.min(hardwareCeiling, hardwareCeiling * Math.max(0.75, Number(allocationRatio) || 1));
  }
  const boundedGrid = Number.isFinite(gridCapKw) ? Math.max(0, gridCapKw) : Infinity;
  return Math.min(hardwareCeiling, policyCeiling, boundedGrid);
}

/**
 * Estimate charging duration (hours) given energy needed (kWh), safe charging power (kW), and efficiency (0..1].
 */
export function estimateChargingTimeHours(
  energyNeededKwh,
  safeChargingPowerKw,
  chargingEfficiency = SCHEDULER_DEFAULTS.defaultEfficiency
) {
  const energy = Math.max(0, Number(energyNeededKwh) || 0);
  if (energy <= 1e-9) return 0;
  const eff = clamp(Number(chargingEfficiency) || SCHEDULER_DEFAULTS.defaultEfficiency, 0.5, 1.0);
  const effectiveBatteryRateKw = Math.max(0, Number(safeChargingPowerKw) || 0) * eff;
  if (effectiveBatteryRateKw <= 1e-9) return Infinity;
  return energy / effectiveBatteryRateKw;
}

/**
 * Compute deterministic multi-factor priority score, feasibility warnings, and breakdown for a vehicle.
 */
export function evaluateVehiclePriority(vehicle, context = {}) {
  const {
    simElapsedHours = 0,
    policy = 'green_first',
    allocationRatio = 1.0,
    availableGridKw = 100,
    chargers = [],
    config = SCHEDULER_DEFAULTS,
  } = context;

  const batteryCapacityKwh = Math.max(1, Number(vehicle.batteryCapacityKwh) || 60);
  const socPct = clamp(Number(vehicle.socPct) || 0, 0, 100);
  const targetSocPct = clamp(
    vehicle.targetSocPct !== undefined && vehicle.targetSocPct !== null
      ? Number(vehicle.targetSocPct)
      : config.defaultTargetSocPct,
    0,
    100
  );
  const minRequiredSocPct = clamp(
    vehicle.minRequiredSocPct !== undefined && vehicle.minRequiredSocPct !== null
      ? Number(vehicle.minRequiredSocPct)
      : Math.min(config.defaultMinRequiredSocPct, targetSocPct),
    0,
    100
  );
  const efficiency = clamp(Number(vehicle.chargingEfficiency) || config.defaultEfficiency, 0.5, 1.0);

  const energyNeededKwh = calculateEnergyNeededKwh(batteryCapacityKwh, socPct, targetSocPct);
  const minEnergyNeededKwh = calculateEnergyNeededKwh(batteryCapacityKwh, socPct, minRequiredSocPct);

  // Determine best compatible charger power for estimation (or assigned charger if connected)
  const assignedCharger = vehicle.assignedChargerId
    ? chargers.find((c) => c.chargerId === vehicle.assignedChargerId)
    : null;
  const compatibleChargers = chargers.filter(
    (c) =>
      c.status !== 'unavailable' &&
      (!vehicle.compatibleConnectors || vehicle.compatibleConnectors.includes(c.connectorType))
  );
  const maxCompatibleChargerKw = assignedCharger
    ? assignedCharger.ratedKw
    : compatibleChargers.length > 0
      ? Math.max(...compatibleChargers.map((c) => c.ratedKw))
      : 50;

  const referenceSafeKw = computeSafeChargingPowerKw({
    chargerRatedKw: maxCompatibleChargerKw,
    vehicleMaxAcceptKw: vehicle.maxAcceptKw || 150,
    policy,
    allocationRatio,
  });

  // For feasibility warning, bound by actual available grid if currently positive, or reference safe rate
  const feasiblePowerKw =
    availableGridKw > 0 ? Math.min(referenceSafeKw, availableGridKw) : 0;

  const estimatedTimeHours = estimateChargingTimeHours(energyNeededKwh, referenceSafeKw, efficiency);
  const minTimeAtSafeKw = estimateChargingTimeHours(minEnergyNeededKwh, referenceSafeKw, efficiency);
  const minTimeAtFeasibleKw =
    feasiblePowerKw > 0
      ? estimateChargingTimeHours(minEnergyNeededKwh, feasiblePowerKw, efficiency)
      : Infinity;

  const arrivalSimHours = Number(vehicle.arrivalSimHours ?? 0);
  const stayDurationHours = Math.max(0.25, Number(vehicle.stayDurationHours ?? 2.0));
  const departureDeadlineHours = Number(
    vehicle.departureDeadlineHours ?? arrivalSimHours + stayDurationHours
  );
  const timeToDepartureHours = Math.max(0, departureDeadlineHours - simElapsedHours);

  // 1. Base priority tier
  const tierKey = PRIORITY_TIERS[vehicle.userPriority] ? vehicle.userPriority : 'normal';
  const basePriorityScore = PRIORITY_TIERS[tierKey].score;

  // 2. Minimum required charge protection & feasibility check
  const minDeficitPct = Math.max(0, minRequiredSocPct - socPct);
  const needsMinProtection = minDeficitPct > 0.05;
  const minSlackHours = timeToDepartureHours - minTimeAtSafeKw;
  let minChargeProtectionScore = 0;
  if (needsMinProtection) {
    minChargeProtectionScore = 32 + Math.min(22, minDeficitPct * 0.55);
    if (minSlackHours <= 0.4) {
      minChargeProtectionScore += 28;
    } else if (minSlackHours <= 1.0) {
      minChargeProtectionScore += 14;
    }
  }

  // Warning if minimum required charge cannot be achieved before departure
  let minChargeAchievable = true;
  let minChargeWarning = null;
  if (needsMinProtection) {
    if (timeToDepartureHours <= 0.001) {
      minChargeAchievable = false;
      minChargeWarning = `Minimum required charge (${Math.round(minRequiredSocPct)}%) missed: departure deadline reached at ${roundTo(socPct, 1)}% SoC.`;
    } else if (minTimeAtSafeKw > timeToDepartureHours + 1e-4) {
      minChargeAchievable = false;
      minChargeWarning = `Minimum required charge (${Math.round(minRequiredSocPct)}%) cannot be achieved before departure: needs ${roundTo(minTimeAtSafeKw * 60, 0)} min (${roundTo(minEnergyNeededKwh, 1)} kWh) at max safe ${roundTo(referenceSafeKw, 0)} kW, only ${roundTo(timeToDepartureHours * 60, 0)} min left.`;
    } else if (availableGridKw <= 0.05) {
      minChargeAchievable = false;
      minChargeWarning = `Minimum required charge (${Math.round(minRequiredSocPct)}%) is at risk: zero grid allocation/headroom available (${roundTo(timeToDepartureHours * 60, 0)} min until departure).`;
    } else if (minTimeAtFeasibleKw > timeToDepartureHours + 1e-4) {
      minChargeAchievable = false;
      minChargeWarning = `Minimum required charge (${Math.round(minRequiredSocPct)}%) cannot be achieved under current ${roundTo(feasiblePowerKw, 1)} kW grid limit (${roundTo(minTimeAtFeasibleKw * 60, 0)} min needed vs ${roundTo(timeToDepartureHours * 60, 0)} min left).`;
    }
  }

  // 3. Departure deadline urgency
  const targetSlackHours = timeToDepartureHours - estimatedTimeHours;
  let deadlineUrgencyScore = 0;
  if (energyNeededKwh > 0.01) {
    const windowPressure = clamp(1.2 / Math.max(0.2, timeToDepartureHours), 0, 2.2);
    deadlineUrgencyScore += windowPressure * 12;
    if (targetSlackHours <= 0.25) {
      deadlineUrgencyScore += 18;
    } else if (targetSlackHours <= 0.75) {
      deadlineUrgencyScore += 9;
    }
  }

  // 4. Long-trip & event importance
  const tripDistanceKm = Math.max(0, Number(vehicle.tripDistanceKm) || 0);
  const isLongTrip = Boolean(vehicle.isLongTrip) || tripDistanceKm >= 150;
  const longTripBonus = isLongTrip ? 8 + Math.min(8, (tripDistanceKm - 150) / 30) : 0;
  const eventKey = EVENT_IMPORTANCE_WEIGHTS[vehicle.eventImportance] !== undefined
    ? vehicle.eventImportance
    : 'none';
  const eventBonus = EVENT_IMPORTANCE_WEIGHTS[eventKey];
  const tripAndEventScore = longTripBonus + eventBonus;

  // 5. Waiting-time fairness & starvation prevention
  const waitingHours = Math.max(0, Number(vehicle.waitingHours) || 0);
  const starvationProtected = waitingHours >= config.starvationThresholdHours;
  const fairnessAgingScore =
    Math.min(config.fairnessMaxPoints, waitingHours * config.fairnessPointsPerHour) +
    (starvationProtected ? config.starvationBoost : 0);

  const priorityScore = roundTo(
    basePriorityScore +
      minChargeProtectionScore +
      deadlineUrgencyScore +
      tripAndEventScore +
      fairnessAgingScore,
    2
  );
  const priorityBand = Math.floor(priorityScore / config.priorityBandWidth);

  return {
    vehicleId: vehicle.id,
    socPct: roundTo(socPct, 2),
    minRequiredSocPct: roundTo(minRequiredSocPct, 1),
    targetSocPct: roundTo(targetSocPct, 1),
    needsMinProtection,
    minEnergyNeededKwh: roundTo(minEnergyNeededKwh, 3),
    energyNeededKwh: roundTo(energyNeededKwh, 3),
    safePowerKw: roundTo(referenceSafeKw, 2),
    efficiency,
    estimatedTimeHours: Number.isFinite(estimatedTimeHours) ? roundTo(estimatedTimeHours, 4) : Infinity,
    estimatedTimeMinutes: Number.isFinite(estimatedTimeHours)
      ? Math.ceil(estimatedTimeHours * 60)
      : null,
    minEstimatedTimeHours: Number.isFinite(minTimeAtSafeKw) ? roundTo(minTimeAtSafeKw, 4) : Infinity,
    timeToDepartureHours: roundTo(timeToDepartureHours, 3),
    departureDeadlineHours: roundTo(departureDeadlineHours, 3),
    minChargeAchievable,
    minChargeWarning,
    starvationProtected,
    waitingHours: roundTo(waitingHours, 3),
    priorityScore,
    priorityBand,
    arrivalSimHours,
    arrivalSeq: Number(vehicle.arrivalSeq ?? 0),
    priorityBreakdown: {
      basePriority: roundTo(basePriorityScore, 2),
      minChargeProtection: roundTo(minChargeProtectionScore, 2),
      deadlineUrgency: roundTo(deadlineUrgencyScore, 2),
      tripAndEvent: roundTo(tripAndEventScore, 2),
      fairnessAging: roundTo(fairnessAgingScore, 2),
      bonusPointsBoost: 0,
    },
  };
}

/**
 * Strict deterministic total-order comparator:
 *  1. Higher priorityBand first (Priority scheduling + Min-Charge + Deadline + Trip/Event + Fairness)
 *  2. Shortest Job First (SJF) among comparable priority bands
 *  3. FIFO tie-breaking (earlier arrival time, then arrivalSeq, then ID)
 */
export function compareScheduledVehicles(aEval, bEval, config = SCHEDULER_DEFAULTS) {
  if (aEval.priorityBand !== bEval.priorityBand) {
    return bEval.priorityBand - aEval.priorityBand;
  }
  const timeDiff = aEval.estimatedTimeHours - bEval.estimatedTimeHours;
  if (Math.abs(timeDiff) > config.sjfEpsilonHours) {
    return timeDiff;
  }
  if (Math.abs(aEval.arrivalSimHours - bEval.arrivalSimHours) > 1e-6) {
    return aEval.arrivalSimHours - bEval.arrivalSimHours;
  }
  if (aEval.arrivalSeq !== bEval.arrivalSeq) {
    return aEval.arrivalSeq - bEval.arrivalSeq;
  }
  return String(aEval.vehicleId).localeCompare(String(bEval.vehicleId));
}

function buildFactorHighlights(ev) {
  const b = ev.priorityBreakdown;
  const tags = [];
  if (ev.needsMinProtection) tags.push(`min-charge protection (<${ev.minRequiredSocPct}%)`);
  if (b.deadlineUrgency >= 15) tags.push(`tight departure (${roundTo(ev.timeToDepartureHours * 60, 0)}m left)`);
  if (ev.starvationProtected) tags.push(`starvation-prevented (${roundTo(ev.waitingHours * 60, 0)}m wait)`);
  else if (b.fairnessAging >= 6) tags.push(`wait aging +${roundTo(b.fairnessAging, 0)}`);
  if (b.tripAndEvent > 0) tags.push(`trip/event +${roundTo(b.tripAndEvent, 0)}`);
  if (b.basePriority > 12) tags.push(`priority tier`);
  if (tags.length === 0) tags.push(`SJF ${ev.estimatedTimeMinutes ?? '—'}m · FIFO #${ev.arrivalSeq}`);
  return tags.join(', ');
}

/**
 * Evaluate the entire vehicle fleet & charger pool deterministically and produce:
 *  - ranked evaluations for every active/waiting vehicle
 *  - dynamic grid-aware power allocations per connected vehicle (protecting min-charge first)
 *  - pause / resume actions for connected vehicles
 *  - bay assignment recommendations for queued vehicles (selecting highest-rated compatible charger)
 *  - safe preemption / vehicle-switching actions when urgent queued EVs cannot fit in free bays
 *  - explicit explanation for why each vehicle was selected, delayed, paused, preempted, or resumed
 */
export function runAdaptiveScheduleCycle({
  vehicles = [],
  chargers = [],
  availableGridKw = 0,
  simElapsedHours = 0,
  policy = 'green_first',
  allocationRatio = 1.0,
  waitReason = 'Waiting for available grid power or compatible charger',
  config = SCHEDULER_DEFAULTS,
}) {
  const EV_CHARGING = 'CHARGING';
  const EV_PAUSED = 'PAUSED';
  const EV_CONNECTING = 'CONNECTING';
  const EV_ASSIGNED = 'ASSIGNED';
  const EV_PARKING = 'PARKING';
  const EV_QUEUED = 'QUEUED';
  const EV_APPROACHING = 'APPROACHING';

  const activeCandidates = vehicles.filter((v) =>
    [
      EV_CHARGING,
      EV_PAUSED,
      EV_CONNECTING,
      EV_ASSIGNED,
      EV_PARKING,
      EV_QUEUED,
      EV_APPROACHING,
    ].includes(v.state)
  );

  // 1. Evaluate and rank all active/waiting vehicles deterministically
  const evalById = new Map();
  const evaluations = activeCandidates.map((v) => {
    const ev = evaluateVehiclePriority(v, {
      simElapsedHours,
      policy,
      allocationRatio,
      availableGridKw,
      chargers,
      config,
    });
    evalById.set(v.id, ev);
    return ev;
  });

  evaluations.sort((a, b) => compareScheduledVehicles(a, b, config));
  evaluations.forEach((ev, idx) => {
    ev.rank = idx + 1;
  });

  const vehicleById = new Map(vehicles.map((v) => [v.id, v]));
  const chargerById = new Map(chargers.map((c) => [c.chargerId, c]));

  // 2. Dynamic grid-aware power allocation for connected vehicles (CHARGING or PAUSED in a bay)
  const connectedEvals = evaluations.filter((ev) => {
    const v = vehicleById.get(ev.vehicleId);
    return v && (v.state === EV_CHARGING || v.state === EV_PAUSED) && v.assignedChargerId;
  });

  const powerPlanById = new Map(); // vehicleId -> { targetKw, paused, decision, reason }
  let remainingGridKw = Math.max(0, Number(availableGridKw) || 0);

  // Compute each connected vehicle's exact safe hardware/policy ceiling
  const connectedCaps = new Map();
  for (const ev of connectedEvals) {
    const v = vehicleById.get(ev.vehicleId);
    const chg = chargerById.get(v.assignedChargerId);
    const safeKw = computeSafeChargingPowerKw({
      chargerRatedKw: chg ? chg.ratedKw : 50,
      vehicleMaxAcceptKw: v.maxAcceptKw || 150,
      policy,
      allocationRatio,
    });
    connectedCaps.set(v.id, safeKw);
    powerPlanById.set(v.id, {
      assignedKw: 0,
      safeCapKw: safeKw,
      paused: true,
      decision: 'PAUSED',
      reason: '',
    });
  }

  // Pass A: Protect minimum required charge vehicles first (in ranked priority order)
  for (const ev of connectedEvals) {
    if (!ev.needsMinProtection) continue;
    const plan = powerPlanById.get(ev.vehicleId);
    if (remainingGridKw >= config.minActivePowerKw) {
      const grant = Math.min(plan.safeCapKw, remainingGridKw);
      if (grant >= config.minActivePowerKw) {
        plan.assignedKw = roundTo(grant, 3);
        plan.paused = false;
        remainingGridKw = Math.max(0, remainingGridKw - plan.assignedKw);
      }
    }
  }

  // Pass B: Allocate remaining grid headroom to remaining connected vehicles (in ranked priority order)
  for (const ev of connectedEvals) {
    const plan = powerPlanById.get(ev.vehicleId);
    const already = plan.assignedKw;
    const neededMore = Math.max(0, plan.safeCapKw - already);
    if (neededMore <= 1e-6 || remainingGridKw < config.minActivePowerKw) continue;
    const grant = Math.min(neededMore, remainingGridKw);
    if (already + grant >= config.minActivePowerKw) {
      plan.assignedKw = roundTo(already + grant, 3);
      plan.paused = false;
      remainingGridKw = Math.max(0, remainingGridKw - grant);
    }
  }

  // Annotate connected power decisions (SELECTED / CHARGING / PAUSED / RESUMED)
  const higherPriorityCharging = connectedEvals
    .filter((ev) => !powerPlanById.get(ev.vehicleId).paused)
    .map((ev) => ev.vehicleId);

  for (const ev of connectedEvals) {
    const v = vehicleById.get(ev.vehicleId);
    const plan = powerPlanById.get(ev.vehicleId);
    const wasPaused = v.state === EV_PAUSED || Boolean(v.isPaused);

    if (plan.paused) {
      plan.decision = 'PAUSED';
      if (availableGridKw < config.minActivePowerKw) {
        plan.reason = `Paused: ${waitReason}`;
      } else {
        const blockerText =
          higherPriorityCharging.length > 0
            ? `higher-priority EV(s) (${higherPriorityCharging.slice(0, 2).join(', ')})`
            : 'grid power limit';
        plan.reason = `Paused at ${roundTo(ev.socPct, 1)}% SoC to reserve grid power for ${blockerText} (Rank #${ev.rank}, score ${ev.priorityScore}).`;
      }
    } else if (wasPaused) {
      plan.decision = 'RESUMED';
      plan.reason = `Resumed at ${plan.assignedKw.toFixed(1)} kW (Rank #${ev.rank}, score ${ev.priorityScore} · ${buildFactorHighlights(ev)}).`;
    } else if (plan.assignedKw < plan.safeCapKw - 0.1) {
      plan.decision = 'CHARGING';
      plan.reason = `Charging at ${plan.assignedKw.toFixed(1)} kW (grid-capped from ${plan.safeCapKw.toFixed(0)} kW · Rank #${ev.rank}).`;
    } else {
      plan.decision = 'CHARGING';
      plan.reason = `Charging at ${plan.assignedKw.toFixed(1)} kW (Rank #${ev.rank}, score ${ev.priorityScore} · ${buildFactorHighlights(ev)}).`;
    }
  }

  // 3. Bay assignment & Safe Preemption / Vehicle Switching for QUEUED vehicles
  // Only evaluate queued vehicles that have settled into queue (not actively driving back)
  const queuedEvals = evaluations.filter((ev) => {
    const v = vehicleById.get(ev.vehicleId);
    return v && v.state === EV_QUEUED && (!v.waypoints || v.waypoints.length === 0);
  });

  // Track which chargers are currently free (compatible & not physically blocked)
  const freeChargers = chargers.filter(
    (c) => c.status === 'available' && !c.activeVehicleId
  );
  const assignedChargerIds = new Set();
  const assignments = []; // { vehicleId, chargerId, decision, reason }
  const preemptions = []; // { preemptedVehicleId, incomingVehicleId, chargerId, bayId, reason }
  const delayedById = new Map();

  // Compute total power currently committed (connected + newly assigned)
  let projectedCommittedKw = connectedEvals.reduce(
    (sum, ev) => sum + (powerPlanById.get(ev.vehicleId)?.assignedKw || 0),
    0
  );

  for (const qEv of queuedEvals) {
    const qv = vehicleById.get(qEv.vehicleId);
    const hasGridForNew = availableGridKw >= config.minActivePowerKw &&
      (remainingGridKw >= config.minActivePowerKw || qEv.needsMinProtection);

    // Find best compatible free charger (prefer fastest compatible charger up to vehicle's maxAcceptKw)
    const compatibleFree = freeChargers
      .filter(
        (c) =>
          !assignedChargerIds.has(c.chargerId) &&
          (!qv.compatibleConnectors || qv.compatibleConnectors.includes(c.connectorType))
      )
      .sort((a, b) => {
        // Prefer charger closest to or >= vehicle maxAcceptKw, higher ratedKw first for urgent/high-accept vehicles
        const aEff = Math.min(a.ratedKw, qv.maxAcceptKw || 150);
        const bEff = Math.min(b.ratedKw, qv.maxAcceptKw || 150);
        if (bEff !== aEff) return bEff - aEff;
        return a.chargerId.localeCompare(b.chargerId);
      });

    if (compatibleFree.length > 0 && availableGridKw >= config.minActivePowerKw && projectedCommittedKw <= availableGridKw + 1e-6) {
      const chosen = compatibleFree[0];
      assignedChargerIds.add(chosen.chargerId);
      const expectedKw = Math.min(
        computeSafeChargingPowerKw({
          chargerRatedKw: chosen.ratedKw,
          vehicleMaxAcceptKw: qv.maxAcceptKw || 150,
          policy,
          allocationRatio,
        }),
        Math.max(config.minActivePowerKw, remainingGridKw)
      );
      projectedCommittedKw += expectedKw;
      remainingGridKw = Math.max(0, remainingGridKw - expectedKw);

      assignments.push({
        vehicleId: qv.id,
        chargerId: chosen.chargerId,
        bayId: chosen.bayId,
        decision: 'SELECTED',
        reason: `Selected for ${chosen.bayId} (${chosen.chargerId}, ${chosen.ratedKw} kW) — Rank #${qEv.rank}, score ${qEv.priorityScore} (${buildFactorHighlights(qEv)}).`,
      });
      continue;
    }

    // No free compatible bay (or grid headroom tight): check if safe preemption is warranted!
    if (compatibleFree.length === 0 && availableGridKw >= config.minActivePowerKw) {
      // Find lowest-priority parked vehicle on a compatible charger that is safe to preempt
      const preemptCandidates = connectedEvals
        .filter((pEv) => {
          const pv = vehicleById.get(pEv.vehicleId);
          if (!pv || !pv.assignedChargerId) return false;
          const chg = chargerById.get(pv.assignedChargerId);
          if (!chg) return false;
          if (qv.compatibleConnectors && !qv.compatibleConnectors.includes(chg.connectorType)) {
            return false;
          }
          // Protect minimum required charge! Never preempt a vehicle still below its minRequiredSocPct
          // unless the queued vehicle has a higher priority band AND is also below minRequiredSocPct with worse risk.
          if (pEv.needsMinProtection && !(qEv.needsMinProtection && !qEv.minChargeAchievable && pEv.minChargeAchievable)) {
            return false;
          }
          // Anti-thrashing hysteresis: minimum dwell time since last switch/start
          const dwellHours = simElapsedHours - Number(pv.lastSwitchSimHours ?? pv.arrivalSimHours ?? 0);
          if (dwellHours < config.minDwellBeforePreemptHours) return false;
          // Do not preempt if parked vehicle is nearly done (> 94% of target)
          if (pv.socPct >= pEv.targetSocPct - 4) return false;
          // Require clear priority dominance (strictly higher band & score margin, or urgent min-charge rescue)
          const clearDominance =
            qEv.priorityBand > pEv.priorityBand &&
            qEv.priorityScore - pEv.priorityScore >= config.preemptionScoreMargin;
          const minChargeRescue =
            qEv.needsMinProtection && !pEv.needsMinProtection && qEv.priorityScore > pEv.priorityScore;
          return clearDominance || minChargeRescue;
        })
        .sort((a, b) => a.priorityScore - b.priorityScore || b.arrivalSeq - a.arrivalSeq);

      const victimEval = preemptCandidates[0];
      if (victimEval) {
        const victim = vehicleById.get(victimEval.vehicleId);
        const chg = chargerById.get(victim.assignedChargerId);
        // Prevent double-preempting the same charger in one tick
        if (chg && !preemptions.some((p) => p.chargerId === chg.chargerId)) {
          preemptions.push({
            preemptedVehicleId: victim.id,
            incomingVehicleId: qv.id,
            chargerId: chg.chargerId,
            bayId: chg.bayId,
            preemptedReason: `Preempted on ${chg.bayId} for urgent ${qv.id} (score ${qEv.priorityScore} vs ${victimEval.priorityScore}); min ${victimEval.minRequiredSocPct}% SoC protected.`,
            incomingReason: `Queued for ${chg.bayId} after safe preemption of ${victim.id} (${buildFactorHighlights(qEv)}).`,
          });
          // Reallocate victim's power plan to 0 in this tick
          const vPlan = powerPlanById.get(victim.id);
          if (vPlan) {
            vPlan.assignedKw = 0;
            vPlan.paused = true;
            vPlan.decision = 'PREEMPTED';
            vPlan.reason = `Preempted on ${chg.bayId} for urgent ${qv.id}; returning to queue to resume when bay opens.`;
          }
          continue;
        }
      }
    }

    // Otherwise delayed in queue
    const aheadQueued = queuedEvals.filter((other) => other.rank < qEv.rank).map((o) => o.vehicleId);
    const delayCause =
      availableGridKw < config.minActivePowerKw
        ? waitReason
        : aheadQueued.length > 0
          ? `Delayed behind higher-ranked EV(s) ${aheadQueued.slice(0, 2).join(', ')} (Rank #${qEv.rank}, score ${qEv.priorityScore})`
          : !hasGridForNew
            ? `Delayed: insufficient grid headroom (${availableGridKw.toFixed(1)} kW left)`
            : `Delayed: all compatible bays occupied (${buildFactorHighlights(qEv)})`;
    delayedById.set(qv.id, {
      decision: 'DELAYED',
      reason: delayCause,
    });
  }

  // 4. Build complete explainable decisions list across all evaluated vehicles
  const decisions = evaluations.map((ev) => {
    const v = vehicleById.get(ev.vehicleId);
    const powerPlan = powerPlanById.get(ev.vehicleId);
    const assigned = assignments.find((a) => a.vehicleId === ev.vehicleId);
    const delayed = delayedById.get(ev.vehicleId);
    const preemptTarget = preemptions.find((p) => p.incomingVehicleId === ev.vehicleId);

    let decision = 'DELAYED';
    let reason = v?.stateReason || 'Inbound';
    let allocatedKw = 0;

    if (powerPlan) {
      decision = powerPlan.decision;
      reason = powerPlan.reason;
      allocatedKw = powerPlan.assignedKw;
    } else if (assigned) {
      decision = assigned.decision;
      reason = assigned.reason;
    } else if (preemptTarget) {
      decision = 'SELECTED';
      reason = preemptTarget.incomingReason;
    } else if (delayed) {
      decision = delayed.decision;
      reason = delayed.reason;
    } else if (v?.state === EV_ASSIGNED || v?.state === EV_PARKING || v?.state === EV_CONNECTING) {
      decision = 'SELECTED';
      reason = `Selected for ${v.assignedBayId} (${v.assignedChargerId}) — Rank #${ev.rank}, score ${ev.priorityScore}.`;
    } else if (v?.state === EV_APPROACHING) {
      decision = 'APPROACHING';
      reason = `Inbound (Rank #${ev.rank}, est. ${ev.estimatedTimeMinutes ?? 0}m to ${ev.targetSocPct}% · ${buildFactorHighlights(ev)}).`;
    }

    return {
      ...ev,
      state: v?.state,
      assignedBayId: v?.assignedBayId || null,
      assignedChargerId: v?.assignedChargerId || null,
      allocatedKw: roundTo(allocatedKw, 2),
      decision,
      reason,
    };
  });

  const warnings = decisions
    .filter((d) => !d.minChargeAchievable && d.minChargeWarning)
    .map((d) => ({
      vehicleId: d.vehicleId,
      socPct: d.socPct,
      minRequiredSocPct: d.minRequiredSocPct,
      targetSocPct: d.targetSocPct,
      timeToDepartureHours: d.timeToDepartureHours,
      warning: d.minChargeWarning,
    }));

  return {
    evalById,
    powerPlanById,
    assignments,
    preemptions,
    decisions,
    warnings,
    pausedCount: decisions.filter((d) => d.decision === 'PAUSED').length,
    starvationProtectedCount: decisions.filter((d) => d.starvationProtected).length,
  };
}
