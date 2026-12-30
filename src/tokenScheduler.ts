/**
 * Real-world EV Charging Token & Time-Slot Scheduler.
 * Reuses the deterministic priority, SJF, FIFO, min-charge protection,
 * and waiting-time fairness scoring from adaptiveChargingScheduler.js
 * to pack real-time user tokens into physical station bays without
 * exceeding station grid capacity.
 */

import {
  calculateEnergyNeededKwh,
  computeSafeChargingPowerKw,
  estimateChargingTimeHours,
  evaluateVehiclePriority,
  compareScheduledVehicles,
  SCHEDULER_DEFAULTS,
} from './scene/adaptiveChargingScheduler.js';

export type StationCategory = 'apartment' | 'mall' | 'office' | 'public_hub';
export type TokenSituation =
  | 'regular'
  | 'work'
  | 'long_trip'
  | 'fleet_dispatch'
  | 'medical'
  | 'emergency';
export type UserPriority = 'low' | 'normal' | 'high' | 'critical';
export type TokenStatus =
  | 'scheduled'
  | 'waiting'
  | 'checked_in'
  | 'charging'
  | 'completed'
  | 'cancelled'
  | 'expired';

export interface StationRecord {
  id: string;
  name: string;
  category: StationCategory;
  address: string;
  total_bays: number;
  grid_capacity_kw: number;
  max_bay_kw: number;
  connector_types: string[];
  tariff_per_kwh: number;
  open_hour: number;
  close_hour: number;
  status: string;
}

export interface TokenRecord {
  id: number;
  token_code: string;
  user_id: string;
  vehicle_id: string | null;
  station_id: string;
  station_name: string;
  station_category: StationCategory;
  vehicle_label: string;
  plate_number: string;
  connector_type: string;
  battery_capacity_kwh: number;
  max_accept_kw: number;
  current_soc_pct: number;
  min_required_soc_pct: number;
  target_soc_pct: number;
  energy_needed_kwh: number;
  min_energy_needed_kwh: number;
  situation: TokenSituation;
  trip_distance_km: number;
  user_priority: UserPriority;
  departure_deadline: string;
  requested_at: string;
  slot_start: string | null;
  slot_end: string | null;
  assigned_bay: string | null;
  allocated_kw: number;
  estimated_minutes: number;
  priority_score: number;
  priority_band: number;
  queue_position: number | null;
  priority_breakdown: Record<string, number> | null;
  explanation: string;
  min_charge_warning: string | null;
  fairness_boost: number;
  status: TokenStatus;
  completed_kwh: number | null;
  completed_at: string | null;
  updated_at: string;
  ledger_hash: string | null;
  slot_locked?: number;
  requested_start?: string | null;
  requested_end?: string | null;
  penalty_amount?: number;
  overstay_minutes?: number;
  grace_period_min?: number;
  extended_minutes?: number;
}

export function isTimeRangeOverlapping(
  startAMs: number,
  endAMs: number,
  startBMs: number,
  endBMs: number
): boolean {
  return startAMs < endBMs && startBMs < endAMs;
}

/**
 * Find any active reservation occupying the same bay during [startMs, endMs).
 * Uses half-open intervals so 16:00-17:00 conflicts with 16:45-17:45 and 16:00-17:00,
 * while back-to-back 17:00-18:00 is allowed.
 */
export function findOverlappingBooking(
  activeTokens: TokenRecord[],
  bayId: string,
  startMs: number,
  endMs: number,
  excludeTokenId?: number
): TokenRecord | null {
  for (const token of activeTokens) {
    if (excludeTokenId !== undefined && token.id === excludeTokenId) continue;
    if (!ACTIVE_TOKEN_STATUSES.includes(token.status)) continue;
    if (!token.assigned_bay || token.assigned_bay !== bayId) continue;
    if (!token.slot_start || !token.slot_end) continue;
    const tStart = Date.parse(token.slot_start);
    const tEnd = Date.parse(token.slot_end);
    if (!Number.isFinite(tStart) || !Number.isFinite(tEnd)) continue;
    if (isTimeRangeOverlapping(startMs, endMs, tStart, tEnd)) {
      return token;
    }
  }
  return null;
}

export function buildStationBayIds(totalBays: number): string[] {
  return Array.from({ length: totalBays }, (_, i) => `Bay ${String(i + 1).padStart(2, '0')}`);
}

export const ACTIVE_TOKEN_STATUSES: TokenStatus[] = [
  'scheduled',
  'waiting',
  'checked_in',
  'charging',
];

const SITUATION_TO_EVENT: Record<TokenSituation, string> = {
  regular: 'none',
  work: 'work',
  long_trip: 'work',
  fleet_dispatch: 'fleet_dispatch',
  medical: 'medical',
  emergency: 'emergency',
};

export const SITUATION_LABELS: Record<TokenSituation, string> = {
  regular: 'Regular top-up',
  work: 'Work / Office commute',
  long_trip: 'Long trip ahead',
  fleet_dispatch: 'Fleet / Delivery dispatch',
  medical: 'Medical need',
  emergency: 'Emergency priority',
};

export const STATION_CATEGORY_LABELS: Record<StationCategory, string> = {
  apartment: 'Apartment',
  mall: 'Mall',
  office: 'Office',
  public_hub: 'Public Hub',
};

export const CATEGORY_SHORT_CODE: Record<StationCategory, string> = {
  apartment: 'APT',
  mall: 'MALL',
  office: 'OFC',
  public_hub: 'HUB',
};

export const DEFAULT_STATIONS: StationRecord[] = [
  {
    id: 'stn-greenview-apt',
    name: 'Greenview Apartments — Wing B',
    category: 'apartment',
    address: 'Indiranagar 12th Main, Residential Block B',
    total_bays: 6,
    grid_capacity_kw: 44,
    max_bay_kw: 11,
    connector_types: ['Type2', 'CCS2'],
    tariff_per_kwh: 8.5,
    open_hour: 0,
    close_hour: 24,
    status: 'active',
  },
  {
    id: 'stn-orion-mall',
    name: 'Orion Central Mall — P2 EV Zone',
    category: 'mall',
    address: 'Brigade Gateway, Basement P2 Pillars D1–D10',
    total_bays: 10,
    grid_capacity_kw: 180,
    max_bay_kw: 60,
    connector_types: ['CCS2', 'Type2'],
    tariff_per_kwh: 14.0,
    open_hour: 8,
    close_hour: 23,
    status: 'active',
  },
  {
    id: 'stn-techpark-ofc',
    name: 'TechPark Offices — Tower A Deck',
    category: 'office',
    address: 'Outer Ring Road, Tower A Level 1',
    total_bays: 8,
    grid_capacity_kw: 120,
    max_bay_kw: 22,
    connector_types: ['Type2', 'CCS2'],
    tariff_per_kwh: 10.5,
    open_hour: 6,
    close_hour: 22,
    status: 'active',
  },
  {
    id: 'stn-nh44-hub',
    name: 'NH-44 Highway Fast Hub',
    category: 'public_hub',
    address: 'Exit 14 Service Lane, Northbound Plaza',
    total_bays: 12,
    grid_capacity_kw: 480,
    max_bay_kw: 120,
    connector_types: ['CCS2', 'CHAdeMO'],
    tariff_per_kwh: 16.5,
    open_hour: 0,
    close_hour: 24,
    status: 'active',
  },
];

const FIVE_MIN_MS = 5 * 60_000;
const HOUR_MS = 3_600_000;
const MIN_DURATION_MIN = 10;
const TURNOVER_BUFFER_MS = 2 * 60_000;

function ceilTo5Min(ms: number): number {
  return Math.ceil(ms / FIVE_MIN_MS) * FIVE_MIN_MS;
}

function stationPolicy(category: StationCategory): string {
  if (category === 'apartment') return 'battery_preserving';
  if (category === 'office') return 'cost_first';
  return 'green_first';
}

function buildFactorSummary(
  token: TokenRecord,
  ev: ReturnType<typeof evaluateVehiclePriority>
): string {
  const parts: string[] = [];
  if (ev.needsMinProtection) {
    parts.push(`min-charge protection (${Math.round(token.current_soc_pct)}% → ${Math.round(token.min_required_soc_pct)}%)`);
  }
  if (token.situation === 'emergency' || token.situation === 'medical') {
    parts.push(SITUATION_LABELS[token.situation].toLowerCase());
  } else if (token.situation === 'fleet_dispatch') {
    parts.push('fleet dispatch');
  } else if (token.situation === 'long_trip' || token.trip_distance_km >= 150) {
    parts.push(`long trip (${Math.round(token.trip_distance_km)} km)`);
  } else if (token.situation === 'work') {
    parts.push('work commute');
  }
  if (ev.starvationProtected) {
    parts.push(`fairness guard (${Math.round(ev.waitingHours * 60)}m waited)`);
  } else if (ev.priorityBreakdown.fairnessAging >= 4) {
    parts.push(`wait aging +${Math.round(ev.priorityBreakdown.fairnessAging)}`);
  }
  if (ev.priorityBreakdown.deadlineUrgency >= 15) {
    parts.push(`tight deadline (${Math.round(ev.timeToDepartureHours * 60)}m left)`);
  }
  if (token.user_priority === 'critical' || token.user_priority === 'high') {
    parts.push(`${token.user_priority} tier`);
  }
  if (parts.length === 0) {
    parts.push(`SJF ${ev.estimatedTimeMinutes ?? MIN_DURATION_MIN}m · FIFO #${token.id}`);
  }
  return parts.join(', ');
}

interface PowerInterval {
  startMs: number;
  endMs: number;
  kw: number;
}

function maxPowerDuring(intervals: PowerInterval[], startMs: number, endMs: number): number {
  const events: Array<{ t: number; delta: number }> = [];
  for (const iv of intervals) {
    if (iv.endMs <= startMs || iv.startMs >= endMs) continue;
    events.push({ t: Math.max(startMs, iv.startMs), delta: iv.kw });
    events.push({ t: Math.min(endMs, iv.endMs), delta: -iv.kw });
  }
  if (events.length === 0) return 0;
  events.sort((a, b) => a.t - b.t || a.delta - b.delta);
  let cur = 0;
  let peak = 0;
  for (const e of events) {
    cur += e.delta;
    if (cur > peak) peak = cur;
  }
  return peak;
}

function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

export interface ComputedTokenUpdate {
  id: number;
  energy_needed_kwh: number;
  min_energy_needed_kwh: number;
  slot_start: string;
  slot_end: string;
  assigned_bay: string;
  allocated_kw: number;
  estimated_minutes: number;
  priority_score: number;
  priority_band: number;
  queue_position: number;
  priority_breakdown: Record<string, number>;
  explanation: string;
  min_charge_warning: string | null;
  fairness_boost: number;
  status: TokenStatus;
}

/**
 * Deterministic full schedule recomputation for one station.
 * - Locked tokens (`charging`, `checked_in`) retain their assigned bay & start time so drivers are never evicted mid-slot.
 * - Remaining active tokens (`waiting`, `scheduled`) are ranked using need-based + priority + SJF + FIFO + waiting-time fairness.
 * - Packed greedily onto the earliest non-overlapping compatible bay respecting `station.grid_capacity_kw`.
 */
export function computeStationTokenSchedule(
  station: StationRecord,
  activeTokens: TokenRecord[],
  nowMs = Date.now()
): ComputedTokenUpdate[] {
  if (activeTokens.length === 0) return [];

  const policy = stationPolicy(station.category);
  const effectiveBayRateKw = Math.max(3.3, station.max_bay_kw);
  const virtualChargers = Array.from({ length: station.total_bays }, (_, i) => ({
    chargerId: `BAY-${String(i + 1).padStart(2, '0')}`,
    bayId: `Bay ${String(i + 1).padStart(2, '0')}`,
    ratedKw: effectiveBayRateKw,
    connectorType: station.connector_types[i % station.connector_types.length] || 'CCS2',
    status: 'available',
  }));

  // 1. Evaluate every active token using the shared FedGrid adaptive scheduler
  const evalMap = new Map<number, ReturnType<typeof evaluateVehiclePriority>>();
  const tokenById = new Map<number, TokenRecord>();
  for (const token of activeTokens) {
    tokenById.set(token.id, token);
    const requestedMs = Date.parse(token.requested_at) || nowMs;
    const deadlineMs = Date.parse(token.departure_deadline) || nowMs + 2 * HOUR_MS;
    const waitingHours =
      token.status === 'charging' || token.status === 'checked_in'
        ? 0
        : Math.max(0, (nowMs - requestedMs) / HOUR_MS);
    const isLongTrip = token.situation === 'long_trip' || token.trip_distance_km >= 150;
    const ev = evaluateVehiclePriority(
      {
        id: String(token.id),
        batteryCapacityKwh: token.battery_capacity_kwh,
        socPct: token.current_soc_pct,
        minRequiredSocPct: token.min_required_soc_pct,
        targetSocPct: token.target_soc_pct,
        chargingEfficiency: SCHEDULER_DEFAULTS.defaultEfficiency,
        maxAcceptKw: token.max_accept_kw,
        compatibleConnectors: [token.connector_type],
        arrivalSimHours: requestedMs / HOUR_MS,
        stayDurationHours: Math.max(0.25, (deadlineMs - requestedMs) / HOUR_MS),
        departureDeadlineHours: deadlineMs / HOUR_MS,
        userPriority: token.user_priority,
        tripDistanceKm: token.trip_distance_km,
        isLongTrip,
        eventImportance: SITUATION_TO_EVENT[token.situation] ?? 'none',
        waitingHours,
      },
      {
        simElapsedHours: nowMs / HOUR_MS,
        policy,
        allocationRatio: 1.0,
        availableGridKw: station.grid_capacity_kw,
        chargers: virtualChargers,
        config: SCHEDULER_DEFAULTS,
      }
    );
    evalMap.set(token.id, ev);
  }

  // Split into locked (already at bay / charging OR explicit user-booked slot) vs schedulable (auto-queued)
  const isLockedToken = (t: TokenRecord) =>
    t.status === 'charging' || t.status === 'checked_in' || Boolean(t.slot_locked);
  const locked = activeTokens
    .filter(isLockedToken)
    .sort((a, b) => {
      const aS = a.slot_start ? Date.parse(a.slot_start) : 0;
      const bS = b.slot_start ? Date.parse(b.slot_start) : 0;
      return aS - bS || a.id - b.id;
    });
  const schedulable = activeTokens
    .filter((t) => !isLockedToken(t))
    .sort((a, b) => compareScheduledVehicles(evalMap.get(a.id)!, evalMap.get(b.id)!, SCHEDULER_DEFAULTS));

  const bayBookings = new Map<string, Array<{ startMs: number; endMs: number }>>();
  for (const ch of virtualChargers) bayBookings.set(ch.bayId, []);
  const gridIntervals: PowerInterval[] = [];
  const results = new Map<number, ComputedTokenUpdate>();
  const rankOrder = [...locked, ...schedulable];

  // 2. Keep locked tokens anchored to their exact bay & time window so no driver is bumped or double-booked
  for (const token of locked) {
    const ev = evalMap.get(token.id)!;
    const energyKwh = calculateEnergyNeededKwh(
      token.battery_capacity_kwh,
      token.current_soc_pct,
      token.target_soc_pct
    );
    const minEnergyKwh = calculateEnergyNeededKwh(
      token.battery_capacity_kwh,
      token.current_soc_pct,
      token.min_required_soc_pct
    );
    const safeKw = Math.max(
      1,
      Math.min(
        computeSafeChargingPowerKw({
          chargerRatedKw: effectiveBayRateKw,
          vehicleMaxAcceptKw: token.max_accept_kw,
          policy,
          gridCapKw: station.grid_capacity_kw,
        }),
        station.grid_capacity_kw
      )
    );
    const explicitLocked = Boolean(token.slot_locked) && Boolean(token.slot_start) && Boolean(token.slot_end);
    const startMs = token.slot_start ? Date.parse(token.slot_start) || nowMs : nowMs;
    const computedMin = Math.max(
      MIN_DURATION_MIN,
      Math.ceil(estimateChargingTimeHours(energyKwh, safeKw, SCHEDULER_DEFAULTS.defaultEfficiency) * 60)
    );
    const endMs = explicitLocked
      ? Date.parse(token.slot_end!)
      : Math.max(startMs + MIN_DURATION_MIN * 60_000, nowMs + Math.max(5, computedMin) * 60_000);
    const estMinutes = Math.max(1, Math.round((endMs - startMs) / 60_000));
    const bay = token.assigned_bay && bayBookings.has(token.assigned_bay)
      ? token.assigned_bay
      : virtualChargers[0].bayId;

    // Reserve exact [startMs, endMs) without inflating buffer so back-to-back explicit slots remain valid
    const reserveEndMs = explicitLocked ? endMs : endMs + TURNOVER_BUFFER_MS;
    bayBookings.get(bay)!.push({ startMs, endMs: reserveEndMs });
    gridIntervals.push({ startMs, endMs, kw: safeKw });

    const nextStatus: TokenStatus =
      token.status === 'charging' || token.status === 'checked_in'
        ? token.status
        : startMs <= nowMs + 10 * 60_000
          ? 'scheduled'
          : 'waiting';
    const explanationPrefix =
      token.status === 'charging'
        ? 'Charging'
        : token.status === 'checked_in'
          ? 'Checked in'
          : 'Reserved slot locked';

    results.set(token.id, {
      id: token.id,
      energy_needed_kwh: Number(energyKwh.toFixed(2)),
      min_energy_needed_kwh: Number(minEnergyKwh.toFixed(2)),
      slot_start: new Date(startMs).toISOString(),
      slot_end: new Date(endMs).toISOString(),
      assigned_bay: bay,
      allocated_kw: Number(safeKw.toFixed(1)),
      estimated_minutes: estMinutes,
      priority_score: ev.priorityScore,
      priority_band: ev.priorityBand,
      queue_position: rankOrder.findIndex((x) => x.id === token.id) + 1,
      priority_breakdown: ev.priorityBreakdown,
      explanation: `${explanationPrefix} at ${bay} (${safeKw.toFixed(1)} kW exclusive) · ${buildFactorSummary(token, ev)}.`,
      min_charge_warning: ev.minChargeWarning,
      fairness_boost: Number(ev.priorityBreakdown.fairnessAging.toFixed(2)),
      status: nextStatus,
    });
  }

  // 3. Pack queued/scheduled tokens onto earliest compatible bay without exceeding station grid limit
  const earliestStartMs = ceilTo5Min(nowMs);
  for (let idx = 0; idx < schedulable.length; idx += 1) {
    const token = schedulable[idx];
    const ev = evalMap.get(token.id)!;
    const energyKwh = calculateEnergyNeededKwh(
      token.battery_capacity_kwh,
      token.current_soc_pct,
      token.target_soc_pct
    );
    const minEnergyKwh = calculateEnergyNeededKwh(
      token.battery_capacity_kwh,
      token.current_soc_pct,
      token.min_required_soc_pct
    );
    const idealSafeKw = Math.max(
      1,
      computeSafeChargingPowerKw({
        chargerRatedKw: effectiveBayRateKw,
        vehicleMaxAcceptKw: token.max_accept_kw,
        policy,
        gridCapKw: station.grid_capacity_kw,
      })
    );
    const compatibleBays = virtualChargers.filter(
      (c) => station.connector_types.includes(token.connector_type) || c.connectorType === token.connector_type
    );
    const baysToTry = compatibleBays.length > 0 ? compatibleBays : virtualChargers;
    const candidateStartPoints = new Set<number>([earliestStartMs]);
    for (const bookings of bayBookings.values()) {
      for (const b of bookings) {
        if (b.endMs >= earliestStartMs) candidateStartPoints.add(ceilTo5Min(b.endMs));
      }
    }
    for (const iv of gridIntervals) {
      if (iv.endMs >= earliestStartMs) candidateStartPoints.add(ceilTo5Min(iv.endMs));
    }
    const sortedCandidates = [...candidateStartPoints].sort((a, b) => a - b);

    let chosenBay = baysToTry[0].bayId;
    let chosenStart = earliestStartMs;
    let chosenEnd = earliestStartMs + MIN_DURATION_MIN * 60_000;
    let chosenKw = idealSafeKw;
    let chosenEstMin = MIN_DURATION_MIN;
    let placed = false;

    for (const startMs of sortedCandidates) {
      // Find any free bay at startMs
      const provisionalMinutes = Math.max(
        MIN_DURATION_MIN,
        Math.ceil(estimateChargingTimeHours(energyKwh, idealSafeKw, SCHEDULER_DEFAULTS.defaultEfficiency) * 60)
      );
      const provisionalEnd = startMs + provisionalMinutes * 60_000;
      const peakGrid = maxPowerDuring(gridIntervals, startMs, provisionalEnd);
      const headroomKw = Math.max(0, station.grid_capacity_kw - peakGrid);
      const minAllowKw = Math.min(idealSafeKw, Math.max(3.3, idealSafeKw * 0.45));
      if (headroomKw < minAllowKw) continue;

      const grantKw = Math.min(idealSafeKw, headroomKw);
      const estMinutes = Math.max(
        MIN_DURATION_MIN,
        Math.ceil(estimateChargingTimeHours(energyKwh, grantKw, SCHEDULER_DEFAULTS.defaultEfficiency) * 60)
      );
      const endMs = startMs + estMinutes * 60_000;

      // Re-verify grid peak over actual endMs
      if (maxPowerDuring(gridIntervals, startMs, endMs) + grantKw > station.grid_capacity_kw + 0.05) {
        continue;
      }

      const openBay = baysToTry.find((b) =>
        bayBookings.get(b.bayId)!.every((existing) => !overlaps(startMs, endMs + TURNOVER_BUFFER_MS, existing.startMs, existing.endMs))
      );
      if (openBay) {
        chosenBay = openBay.bayId;
        chosenStart = startMs;
        chosenEnd = endMs;
        chosenKw = grantKw;
        chosenEstMin = estMinutes;
        placed = true;
        break;
      }
    }

    if (!placed) {
      // Fallback: place after the latest booking across compatible bays
      const latestEnd = Math.max(
        earliestStartMs,
        ...baysToTry.flatMap((b) => bayBookings.get(b.bayId)!.map((x) => ceilTo5Min(x.endMs)))
      );
      chosenBay = baysToTry[0].bayId;
      chosenStart = latestEnd;
      chosenKw = Math.min(idealSafeKw, station.grid_capacity_kw);
      chosenEstMin = Math.max(
        MIN_DURATION_MIN,
        Math.ceil(estimateChargingTimeHours(energyKwh, chosenKw, SCHEDULER_DEFAULTS.defaultEfficiency) * 60)
      );
      chosenEnd = chosenStart + chosenEstMin * 60_000;
    }

    bayBookings.get(chosenBay)!.push({ startMs: chosenStart, endMs: chosenEnd + TURNOVER_BUFFER_MS });
    gridIntervals.push({ startMs: chosenStart, endMs: chosenEnd, kw: chosenKw });

    // Check if min-charge is feasible relative to assigned slot end & departure deadline
    const deadlineMs = Date.parse(token.departure_deadline) || chosenEnd;
    let minChargeWarning = ev.minChargeWarning;
    if (ev.needsMinProtection && chosenEnd > deadlineMs) {
      const waitMin = Math.max(0, Math.round((chosenStart - nowMs) / 60_000));
      const minDurMin = Math.ceil(
        estimateChargingTimeHours(minEnergyKwh, chosenKw, SCHEDULER_DEFAULTS.defaultEfficiency) * 60
      );
      if (chosenStart + minDurMin * 60_000 > deadlineMs) {
        minChargeWarning = `Minimum required charge (${Math.round(token.min_required_soc_pct)}%) may miss your departure deadline due to current queue (~${waitMin}m wait, needs ${minDurMin}m charging).`;
      }
    }

    const waitMinutes = Math.max(0, Math.round((chosenStart - nowMs) / 60_000));
    const isImmediate = waitMinutes <= 5;
    const nextStatus: TokenStatus = isImmediate ? 'scheduled' : 'waiting';
    const queuePos = locked.length + idx + 1;
    const slotText = isImmediate
      ? `Ready now at ${chosenBay}`
      : `Allotted ${chosenBay} in ~${waitMinutes} min`;
    const capNote = chosenKw < idealSafeKw - 0.5 ? ` (grid-capped from ${idealSafeKw.toFixed(0)} kW)` : '';
    const explanation = `${slotText} · ${chosenKw.toFixed(1)} kW${capNote} · Rank #${queuePos} (${ev.priorityScore} pts: ${buildFactorSummary(token, ev)}).`;

    results.set(token.id, {
      id: token.id,
      energy_needed_kwh: Number(energyKwh.toFixed(2)),
      min_energy_needed_kwh: Number(minEnergyKwh.toFixed(2)),
      slot_start: new Date(chosenStart).toISOString(),
      slot_end: new Date(chosenEnd).toISOString(),
      assigned_bay: chosenBay,
      allocated_kw: Number(chosenKw.toFixed(1)),
      estimated_minutes: chosenEstMin,
      priority_score: ev.priorityScore,
      priority_band: ev.priorityBand,
      queue_position: queuePos,
      priority_breakdown: ev.priorityBreakdown,
      explanation,
      min_charge_warning: minChargeWarning,
      fairness_boost: Number(ev.priorityBreakdown.fairnessAging.toFixed(2)),
      status: nextStatus,
    });
  }

  return rankOrder.map((t) => results.get(t.id)!);
}
