import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import type { FedGridStore } from './fedGridStore.ts';
import {
  ACTIVE_TOKEN_STATUSES,
  CONFIRMED_ACTIVE_STATUSES,
  CATEGORY_SHORT_CODE,
  buildStationBayIds,
  compareCompetingTokens,
  computeStationTokenSchedule,
  defaultStationPolicy,
  findOverlappingBooking,
  isTimeRangeOverlapping,
  type AllocationPolicy,
  type StationCategory,
  type TokenRecord,
  type TokenSituation,
  type UserPriority,
} from './tokenScheduler.ts';
import {
  HABIT_PROMPT_WINDOW_MS,
  MAX_BONUS_REDEEM_PER_BOOKING,
  buildPrivacySafeAuditHash,
  clampRedeemedBonusPoints,
  computeLearnedHabitsFromTokens,
  computeMinimumChargeEstimate,
  detectHabitDrift,
  estimateSkipDayReward,
  evaluateCancellationRule,
  evaluateConfirmationGate,
  evaluateSchedulerBaselines,
  selectGridPowerLevel,
} from './bookingEngine.ts';

const VALID_CATEGORIES = new Set<StationCategory>(['apartment', 'mall', 'office', 'public_hub']);
const VALID_CONNECTORS = new Set(['CCS2', 'Type2', 'CHAdeMO']);
const VALID_SITUATIONS = new Set<TokenSituation>([
  'regular',
  'work',
  'long_trip',
  'fleet_dispatch',
  'medical',
  'emergency',
]);
const VALID_PRIORITIES = new Set<UserPriority>(['low', 'normal', 'high', 'critical']);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SESSION_TTL_MS = 7 * 24 * 3600_000;

const ALLOWED_START_REMINDERS = new Set([5, 10, 15, 30]);
const ALLOWED_END_REMINDERS = new Set([5, 10, 15]);
const PENALTY_BASE_INR = 25;
const PENALTY_PER_MIN_INR = 5;
const DEFAULT_GRACE_MIN = 5;

interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: 'driver' | 'operator';
  phone: string;
  default_station_category: StationCategory;
  notify_before_start_min: number;
  notify_before_end_min: number;
  bonus_points: number;
  created_at: string;
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(password, salt, keyBuf.length);
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

function maskPlate(plate: string): string {
  const cleaned = plate.trim();
  if (!cleaned) return 'EV';
  if (cleaned.length <= 4) return cleaned;
  return `•••• ${cleaned.slice(-4)}`;
}

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function sanitizeUser(row: any): AuthUser {
  const startMin = Number(row.notify_before_start_min ?? 10);
  const endMin = Number(row.notify_before_end_min ?? 5);
  return {
    id: String(row.id),
    name: String(row.name),
    email: String(row.email),
    role: row.role === 'operator' ? 'operator' : 'driver',
    phone: String(row.phone || ''),
    default_station_category: (VALID_CATEGORIES.has(row.default_station_category)
      ? row.default_station_category
      : 'mall') as StationCategory,
    notify_before_start_min: ALLOWED_START_REMINDERS.has(startMin) ? startMin : 10,
    notify_before_end_min: ALLOWED_END_REMINDERS.has(endMin) ? endMin : 5,
    bonus_points: Number(row.bonus_points ?? 0),
    created_at: String(row.created_at),
  };
}

function formatPublicToken(token: TokenRecord, viewerUserId: string | null, viewerRole: string | null) {
  const isOwner = Boolean(viewerUserId && token.user_id === viewerUserId);
  const isOperator = viewerRole === 'operator';
  if (isOwner || isOperator) {
    return { ...token, is_mine: isOwner };
  }
  return {
    id: token.id,
    token_code: token.token_code,
    station_id: token.station_id,
    station_name: token.station_name,
    station_category: token.station_category,
    vehicle_label: token.vehicle_label,
    plate_number: maskPlate(token.plate_number),
    connector_type: token.connector_type,
    energy_needed_kwh: token.energy_needed_kwh,
    situation: token.situation,
    user_priority: token.user_priority,
    departure_deadline: token.departure_deadline,
    requested_at: token.requested_at,
    slot_start: token.slot_start,
    slot_end: token.slot_end,
    assigned_bay: token.assigned_bay,
    allocated_kw: token.allocated_kw,
    estimated_minutes: token.estimated_minutes,
    priority_score: token.priority_score,
    priority_band: token.priority_band,
    queue_position: token.queue_position,
    priority_breakdown: token.priority_breakdown,
    explanation: token.explanation,
    min_charge_warning: Boolean(token.min_charge_warning) ? 'Minimum charge deadline tight' : null,
    fairness_boost: token.fairness_boost,
    status: token.status,
    completed_kwh: token.completed_kwh,
    completed_at: token.completed_at,
    updated_at: token.updated_at,
    ledger_hash: token.ledger_hash,
    slot_locked: Number(token.slot_locked || 0),
    power_level: token.power_level || 'HIGH',
    estimated_cost_inr: token.estimated_cost_inr || 0,
    readiness_status: token.readiness_status || 'on_track',
    confirm_after: token.confirm_after || null,
    pending_reason: token.pending_reason || null,
    is_mine: false,
  };
}

export type LedgerEventCallback = (
  type: 'ENERGY_TRANSACTION' | 'MODEL_UPDATE' | 'NEGOTIATION_DECISION' | 'SCHEDULE_APPROVED',
  payload: Record<string, unknown>
) => string | null;

const VALID_POLICIES = new Set<AllocationPolicy>(['cost_first', 'green_first', 'battery_preserving']);

export function registerRealAppRoutes(
  app: Express,
  getStore: () => FedGridStore,
  onLedgerEvent?: LedgerEventCallback
) {
  // Real-time Server-Sent Events subscribers
  const sseClients = new Set<Response>();

  function broadcastUpdate(event: string, payload: Record<string, unknown>) {
    const data = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(data);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  function getViewer(req: Request): AuthUser | null {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) return null;
    const rawToken = header.slice(7).trim();
    if (!rawToken || rawToken.length < 16) return null;
    const tokenHash = hashSessionToken(rawToken);
    const store = getStore();
    const row = store.db
      .prepare(
        `SELECT u.*, s.expires_at FROM ev_sessions s JOIN ev_users u ON u.id=s.user_id WHERE s.token_hash=?`
      )
      .get(tokenHash);
    if (!row) return null;
    if (Date.parse(String(row.expires_at)) <= Date.now()) {
      store.db.prepare('DELETE FROM ev_sessions WHERE token_hash=?').run(tokenHash);
      return null;
    }
    return sanitizeUser(row);
  }

  function requireAuth(req: Request, res: Response): AuthUser | null {
    const user = getViewer(req);
    if (!user) {
      res.status(401).json({ message: 'Please sign in to continue.' });
      return null;
    }
    return user;
  }

  function createSession(store: FedGridStore, userId: string): string {
    const rawToken = crypto.randomBytes(32).toString('base64url');
    const now = new Date();
    const expires = new Date(now.getTime() + SESSION_TTL_MS);
    store.db
      .prepare('INSERT INTO ev_sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .run(hashSessionToken(rawToken), userId, expires.toISOString(), now.toISOString());
    return rawToken;
  }

  function getStationPolicy(store: FedGridStore, station: { id: string; category: StationCategory }): AllocationPolicy {
    const row = store.db
      .prepare('SELECT value FROM store_meta WHERE key=?')
      .get(`station_policy:${station.id}`);
    const val = row ? String(row.value) : '';
    if (VALID_POLICIES.has(val as AllocationPolicy)) return val as AllocationPolicy;
    return defaultStationPolicy(station.category);
  }

  function setStationPolicy(store: FedGridStore, stationId: string, policy: AllocationPolicy) {
    store.db
      .prepare(
        'INSERT INTO store_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value'
      )
      .run(`station_policy:${stationId}`, policy);
  }

  function findBayOccupant(
    store: FedGridStore,
    stationId: string,
    bayId: string | null,
    excludeTokenId: number
  ): TokenRecord | null {
    if (!bayId) return null;
    const active = store.getActiveTokensForStation(stationId);
    return (
      active.find(
        (t) =>
          t.id !== excludeTokenId &&
          t.assigned_bay === bayId &&
          (t.status === 'charging' || t.status === 'checked_in' || t.status === 'paused')
      ) || null
    );
  }

  function rebalanceStation(store: FedGridStore, stationId: string) {
    const station = store.getStation(stationId);
    if (!station) return [];
    const policy = getStationPolicy(store, station);
    const before = new Map(store.getActiveTokensForStation(stationId).map((t) => [t.id, t]));
    const activeTokens = [...before.values()];
    const updates = computeStationTokenSchedule(station, activeTokens, Date.now(), policy);
    if (updates.length > 0) {
      store.applyScheduleUpdates(updates);
      const nowIso = new Date().toISOString();
      for (const u of updates) {
        const prev = before.get(u.id);
        if (prev && prev.status === 'booking_pending' && (u.status === 'waiting' || u.status === 'scheduled')) {
          const agentHash =
            onLedgerEvent?.('SCHEDULE_APPROVED', {
              event: 'AGENT_AUTO_CONFIRM',
              decided_by: 'fedgrid_station_agent',
              station_id: stationId,
              bay_id: u.assigned_bay,
              policy,
              token_code: prev.token_code,
              priority_score: u.priority_score,
            }) ?? null;
          if (agentHash) {
            store.db.prepare('UPDATE ev_tokens SET ledger_hash=? WHERE id=?').run(agentHash, prev.id);
          }
          store.db
            .prepare(
              `INSERT OR IGNORE INTO ev_notifications
                (user_id, token_code, type, severity, title, message, dedupe_key, action_petition_id, is_read, created_at)
               VALUES (?, ?, 'booking_confirmed', 'success', ?, ?, ?, NULL, 0, ?)`
            )
            .run(
              prev.user_id,
              prev.token_code,
              `Agent confirmed · ${u.assigned_bay || 'Bay'}`,
              `FedGrid Agent confirmed ${prev.token_code} at ${station.name} under ${policy.replace('_', ' ')} policy.`,
              `agent_confirm:${prev.token_code}:${u.assigned_bay || 'bay'}`,
              nowIso
            );
        }
      }
    }
    return store.getActiveTokensForStation(stationId);
  }

  // Autonomous FedGrid Agent sweep: checks pending bookings inside 24h window and confirms winners
  const agentInterval = setInterval(() => {
    try {
      const store = getStore();
      const pendingStations = store.db
        .prepare("SELECT DISTINCT station_id FROM ev_tokens WHERE status='booking_pending'")
        .all()
        .map((r: any) => String(r.station_id));
      if (pendingStations.length > 0) {
        store.transaction(() => {
          for (const sid of pendingStations) rebalanceStation(store, sid);
        });
        for (const sid of pendingStations) {
          broadcastUpdate('queue_updated', { station_id: sid, action: 'agent_sweep' });
        }
      }
    } catch {
      // Ignore transient sweep errors while server initializes
    }
  }, 30_000);
  if (typeof agentInterval.unref === 'function') agentInterval.unref();

  // -------------------- Real-Time SSE Stream --------------------

  app.get('/api/tokens/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, timestamp: new Date().toISOString() })}\n\n`);
    sseClients.add(res);

    const heartbeat = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(heartbeat);
        sseClients.delete(res);
      }
    }, 25000);

    req.on('close', () => {
      clearInterval(heartbeat);
      sseClients.delete(res);
    });
  });

  // -------------------- Auth Routes --------------------

  app.post('/api/auth/register', (req, res) => {
    try {
      const store = getStore();
      const name = String(req.body?.name || '').trim();
      const email = String(req.body?.email || '').trim().toLowerCase();
      const password = String(req.body?.password || '');
      const phone = String(req.body?.phone || '').trim().slice(0, 24);
      const prefRaw = String(req.body?.default_station_category || 'mall') as StationCategory;
      const defaultCategory: StationCategory = VALID_CATEGORIES.has(prefRaw) ? prefRaw : 'mall';

      if (name.length < 2 || name.length > 80) {
        return res.status(422).json({ message: 'Name must be between 2 and 80 characters.' });
      }
      if (!EMAIL_RE.test(email)) {
        return res.status(422).json({ message: 'Enter a valid email address.' });
      }
      if (password.length < 6 || password.length > 128) {
        return res.status(422).json({ message: 'Password must be at least 6 characters.' });
      }

      const existing = store.db.prepare('SELECT id FROM ev_users WHERE email=?').get(email);
      if (existing) {
        return res.status(409).json({ message: 'An account with this email already exists.' });
      }

      const userId = crypto.randomUUID();
      const createdAt = new Date().toISOString();
      const passwordHash = hashPassword(password);
      const role: 'driver' | 'operator' = 'driver';

      const token = store.transaction(() => {
        store.db
          .prepare(
            `INSERT INTO ev_users (id, name, email, password_hash, role, phone, default_station_category, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(userId, name, email, passwordHash, role, phone, defaultCategory, createdAt);
        return createSession(store, userId);
      });

      const userRow = store.db.prepare('SELECT * FROM ev_users WHERE id=?').get(userId);
      res.status(201).json({
        token,
        user: sanitizeUser(userRow),
        vehicles: [],
      });
    } catch (err: any) {
      res.status(400).json({ message: err.message || 'Registration failed.' });
    }
  });

  app.post('/api/auth/login', (req, res) => {
    try {
      const store = getStore();
      const email = String(req.body?.email || '').trim().toLowerCase();
      const password = String(req.body?.password || '');
      if (!email || !password) {
        return res.status(422).json({ message: 'Email and password are required.' });
      }
      const userRow = store.db.prepare('SELECT * FROM ev_users WHERE email=?').get(email);
      if (!userRow || !verifyPassword(password, String(userRow.password_hash))) {
        return res.status(401).json({ message: 'Incorrect email or password.' });
      }
      const user = sanitizeUser(userRow);
      const token = createSession(store, user.id);
      const vehicles = store.listUserVehicles(user.id);
      res.json({ token, user, vehicles });
    } catch (err: any) {
      res.status(400).json({ message: err.message || 'Sign in failed.' });
    }
  });

  app.post('/api/auth/logout', (req, res) => {
    const header = req.headers.authorization;
    if (header && header.startsWith('Bearer ')) {
      const rawToken = header.slice(7).trim();
      getStore().db.prepare('DELETE FROM ev_sessions WHERE token_hash=?').run(hashSessionToken(rawToken));
    }
    res.json({ ok: true });
  });

  app.get('/api/auth/me', (req, res) => {
    const user = getViewer(req);
    if (!user) return res.status(401).json({ message: 'Not signed in.' });
    const vehicles = getStore().listUserVehicles(user.id);
    res.json({ user, vehicles });
  });

  // -------------------- Profile & Vehicles --------------------

  app.put('/api/profile', (req, res) => {
    const user = requireAuth(req, res);
    if (!user) return;
    const store = getStore();
    const name = req.body?.name !== undefined ? String(req.body.name).trim() : user.name;
    const phone = req.body?.phone !== undefined ? String(req.body.phone).trim().slice(0, 24) : user.phone;
    const catRaw = req.body?.default_station_category !== undefined
      ? (String(req.body.default_station_category) as StationCategory)
      : user.default_station_category;
    const startReminderRaw = req.body?.notify_before_start_min !== undefined
      ? Number(req.body.notify_before_start_min)
      : user.notify_before_start_min;
    const endReminderRaw = req.body?.notify_before_end_min !== undefined
      ? Number(req.body.notify_before_end_min)
      : user.notify_before_end_min;

    if (name.length < 2 || name.length > 80) {
      return res.status(422).json({ message: 'Name must be between 2 and 80 characters.' });
    }
    if (!VALID_CATEGORIES.has(catRaw)) {
      return res.status(422).json({ message: 'Invalid station preference.' });
    }
    if (!ALLOWED_START_REMINDERS.has(startReminderRaw)) {
      return res.status(422).json({ message: 'Start reminder must be 5, 10, 15, or 30 minutes.' });
    }
    if (!ALLOWED_END_REMINDERS.has(endReminderRaw)) {
      return res.status(422).json({ message: 'End reminder must be 5, 10, or 15 minutes.' });
    }

    store.db
      .prepare(
        'UPDATE ev_users SET name=?, phone=?, default_station_category=?, notify_before_start_min=?, notify_before_end_min=? WHERE id=?'
      )
      .run(name, phone, catRaw, startReminderRaw, endReminderRaw, user.id);
    const updated = store.db.prepare('SELECT * FROM ev_users WHERE id=?').get(user.id);
    res.json({ user: sanitizeUser(updated) });
  });

  app.get('/api/profile/vehicles', (req, res) => {
    const user = requireAuth(req, res);
    if (!user) return;
    res.json({ vehicles: getStore().listUserVehicles(user.id) });
  });

  app.post('/api/profile/vehicles', (req, res) => {
    const user = requireAuth(req, res);
    if (!user) return;
    const store = getStore();
    const label = String(req.body?.label || '').trim();
    const plateNumber = String(req.body?.plate_number || '').trim().toUpperCase().slice(0, 20);
    const connectorType = String(req.body?.connector_type || 'CCS2');
    const batteryCapacityKwh = Number(req.body?.battery_capacity_kwh);
    const maxAcceptKw = Number(req.body?.max_accept_kw);
    const defaultTargetSoc = clamp(Number(req.body?.default_target_soc ?? 100), 10, 100);
    const defaultMinSoc = clamp(Number(req.body?.default_min_soc ?? 40), 5, defaultTargetSoc);
    const isPrimary = Boolean(req.body?.is_primary);

    if (label.length < 2 || label.length > 60) {
      return res.status(422).json({ message: 'Vehicle name must be 2–60 characters.' });
    }
    if (!VALID_CONNECTORS.has(connectorType)) {
      return res.status(422).json({ message: 'Invalid connector type.' });
    }
    if (!Number.isFinite(batteryCapacityKwh) || batteryCapacityKwh < 5 || batteryCapacityKwh > 250) {
      return res.status(422).json({ message: 'Battery capacity must be between 5 and 250 kWh.' });
    }
    if (!Number.isFinite(maxAcceptKw) || maxAcceptKw < 1 || maxAcceptKw > 350) {
      return res.status(422).json({ message: 'Max charge rate must be between 1 and 350 kW.' });
    }

    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    store.transaction(() => {
      const existingCount = Number(
        store.db.prepare('SELECT COUNT(*) AS c FROM ev_vehicles WHERE user_id=?').get(user.id)!.c
      );
      const makePrimary = isPrimary || existingCount === 0 ? 1 : 0;
      if (makePrimary) {
        store.db.prepare('UPDATE ev_vehicles SET is_primary=0 WHERE user_id=?').run(user.id);
      }
      store.db
        .prepare(
          `INSERT INTO ev_vehicles (id, user_id, label, plate_number, connector_type, battery_capacity_kwh, max_accept_kw, default_target_soc, default_min_soc, is_primary, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          user.id,
          label,
          plateNumber,
          connectorType,
          batteryCapacityKwh,
          maxAcceptKw,
          defaultTargetSoc,
          defaultMinSoc,
          makePrimary,
          createdAt
        );
    });
    res.status(201).json({ vehicles: store.listUserVehicles(user.id) });
  });

  app.put('/api/profile/vehicles/:id', (req, res) => {
    const user = requireAuth(req, res);
    if (!user) return;
    const store = getStore();
    const existing = store.db
      .prepare('SELECT * FROM ev_vehicles WHERE id=? AND user_id=?')
      .get(req.params.id, user.id);
    if (!existing) return res.status(404).json({ message: 'Vehicle not found.' });

    const label = req.body?.label !== undefined ? String(req.body.label).trim() : String(existing.label);
    const plateNumber = req.body?.plate_number !== undefined
      ? String(req.body.plate_number).trim().toUpperCase().slice(0, 20)
      : String(existing.plate_number || '');
    const connectorType = req.body?.connector_type !== undefined
      ? String(req.body.connector_type)
      : String(existing.connector_type);
    const batteryCapacityKwh = req.body?.battery_capacity_kwh !== undefined
      ? Number(req.body.battery_capacity_kwh)
      : Number(existing.battery_capacity_kwh);
    const maxAcceptKw = req.body?.max_accept_kw !== undefined
      ? Number(req.body.max_accept_kw)
      : Number(existing.max_accept_kw);
    const defaultTargetSoc = clamp(
      Number(req.body?.default_target_soc ?? existing.default_target_soc),
      10,
      100
    );
    const defaultMinSoc = clamp(
      Number(req.body?.default_min_soc ?? existing.default_min_soc),
      5,
      defaultTargetSoc
    );
    const makePrimary = req.body?.is_primary === true;

    if (label.length < 2 || label.length > 60) {
      return res.status(422).json({ message: 'Vehicle name must be 2–60 characters.' });
    }
    if (!VALID_CONNECTORS.has(connectorType)) {
      return res.status(422).json({ message: 'Invalid connector type.' });
    }
    if (!Number.isFinite(batteryCapacityKwh) || batteryCapacityKwh < 5 || batteryCapacityKwh > 250) {
      return res.status(422).json({ message: 'Battery capacity must be between 5 and 250 kWh.' });
    }
    if (!Number.isFinite(maxAcceptKw) || maxAcceptKw < 1 || maxAcceptKw > 350) {
      return res.status(422).json({ message: 'Max charge rate must be between 1 and 350 kW.' });
    }

    store.transaction(() => {
      if (makePrimary) {
        store.db.prepare('UPDATE ev_vehicles SET is_primary=0 WHERE user_id=?').run(user.id);
      }
      store.db
        .prepare(
          `UPDATE ev_vehicles SET label=?, plate_number=?, connector_type=?, battery_capacity_kwh=?, max_accept_kw=?, default_target_soc=?, default_min_soc=?, is_primary=?
           WHERE id=? AND user_id=?`
        )
        .run(
          label,
          plateNumber,
          connectorType,
          batteryCapacityKwh,
          maxAcceptKw,
          defaultTargetSoc,
          defaultMinSoc,
          makePrimary ? 1 : Number(existing.is_primary),
          req.params.id,
          user.id
        );
    });
    res.json({ vehicles: store.listUserVehicles(user.id) });
  });

  app.delete('/api/profile/vehicles/:id', (req, res) => {
    const user = requireAuth(req, res);
    if (!user) return;
    const store = getStore();
    const result = store.db
      .prepare('DELETE FROM ev_vehicles WHERE id=? AND user_id=?')
      .run(req.params.id, user.id);
    if (!result.changes) return res.status(404).json({ message: 'Vehicle not found.' });
    res.json({ vehicles: store.listUserVehicles(user.id) });
  });

  // -------------------- Stations & Live Queues --------------------

  app.get('/api/stations/dataset', (req, res) => {
    const store = getStore();
    const stations = store.listStations();
    if (String(req.query.format || '').toLowerCase() === 'csv') {
      const header = 'id,name,category,address,total_bays,grid_capacity_kw,max_bay_kw,connector_types,tariff_per_kwh,open_hour,close_hour,status';
      const esc = (v: unknown) => `"${String(v).replace(/"/g, '""')}"`;
      const lines = stations.map((s) =>
        [
          s.id,
          esc(s.name),
          s.category,
          esc(s.address),
          s.total_bays,
          s.grid_capacity_kw,
          s.max_bay_kw,
          esc(s.connector_types.join('|')),
          s.tariff_per_kwh,
          s.open_hour,
          s.close_hour,
          s.status,
        ].join(',')
      );
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="ev_stations.csv"');
      return res.send([header, ...lines].join('\n') + '\n');
    }
    const enriched = stations.map((s) => ({
      ...s,
      bays: buildStationBayIds(s.total_bays).map((bayId, idx) => ({
        bay_id: bayId,
        connector_type: s.connector_types[idx % s.connector_types.length],
        max_kw: s.max_bay_kw,
      })),
    }));
    res.json({
      version: 1,
      total_stations: enriched.length,
      total_bays: enriched.reduce((sum, s) => sum + s.total_bays, 0),
      stations: enriched,
    });
  });

  app.get('/api/stations', (_req, res) => {
    const store = getStore();
    const stations = store.listStations();
    const activeTokens = store.getAllActiveTokens();
    const nowMs = Date.now();

    const byStation = new Map<string, TokenRecord[]>();
    for (const t of activeTokens) {
      if (!byStation.has(t.station_id)) byStation.set(t.station_id, []);
      byStation.get(t.station_id)!.push(t);
    }

    const enriched = stations.map((s) => {
      const list = byStation.get(s.id) || [];
      const charging = list.filter((t) => t.status === 'charging');
      const checkedIn = list.filter((t) => t.status === 'checked_in');
      const scheduled = list.filter((t) => t.status === 'scheduled');
      const waiting = list.filter((t) => t.status === 'waiting');
      const occupiedBays = new Set(
        [...charging, ...checkedIn].map((t) => t.assigned_bay).filter(Boolean)
      ).size;
      const activeLoadKw = Number(
        charging.reduce((sum, t) => sum + (Number(t.allocated_kw) || 0), 0).toFixed(1)
      );
      const nextSlotMs = list.length < s.total_bays
        ? nowMs
        : Math.min(
            ...list
              .map((t) => (t.slot_end ? Date.parse(t.slot_end) : nowMs + 15 * 60_000))
              .filter(Number.isFinite)
          );
      const estWaitMinutes = Math.max(0, Math.round((nextSlotMs - nowMs) / 60_000));

      return {
        ...s,
        allocation_policy: getStationPolicy(store, s),
        occupied_bays: occupiedBays,
        available_bays: Math.max(0, s.total_bays - occupiedBays),
        active_load_kw: activeLoadKw,
        headroom_kw: Number(Math.max(0, s.grid_capacity_kw - activeLoadKw).toFixed(1)),
        charging_count: charging.length,
        checked_in_count: checkedIn.length,
        scheduled_count: scheduled.length,
        waiting_count: waiting.length,
        pending_count: list.filter((t) => t.status === 'booking_pending').length,
        active_tokens_count: list.length,
        next_open_minutes: estWaitMinutes,
        warnings_count: list.filter((t) => Boolean(t.min_charge_warning)).length,
      };
    });

    res.json({ stations: enriched });
  });

  app.get('/api/stations/:id/queue', (req, res) => {
    const store = getStore();
    const viewer = getViewer(req);
    const station = store.getStation(req.params.id);
    if (!station) return res.status(404).json({ message: 'Station not found.' });

    const active = store.transaction(() => rebalanceStation(store, station.id));
    const bayMap = new Map<string, TokenRecord>();
    for (const t of active) {
      if (t.status === 'booking_pending') continue;
      if ((t.status === 'charging' || t.status === 'checked_in' || t.status === 'paused') && t.assigned_bay) {
        bayMap.set(t.assigned_bay, t);
      } else if (t.status === 'scheduled' && t.assigned_bay && !bayMap.has(t.assigned_bay)) {
        bayMap.set(t.assigned_bay, t);
      }
    }

    const bays = Array.from({ length: station.total_bays }, (_, idx) => {
      const bayId = `Bay ${String(idx + 1).padStart(2, '0')}`;
      const holder = bayMap.get(bayId) || null;
      return {
        bay_id: bayId,
        connector_type: station.connector_types[idx % station.connector_types.length] || 'CCS2',
        max_kw: station.max_bay_kw,
        state: holder
          ? holder.status === 'charging'
            ? 'charging'
            : holder.status === 'checked_in'
              ? 'checked_in'
              : holder.status === 'paused'
                ? 'paused'
                : 'reserved'
          : 'available',
        token_code: holder?.token_code || null,
        allocated_kw: holder?.allocated_kw || 0,
        slot_start: holder?.slot_start || null,
        slot_end: holder?.slot_end || null,
        is_mine: Boolean(holder && viewer && holder.user_id === viewer.id),
      };
    });

    res.json({
      station: { ...station, allocation_policy: getStationPolicy(store, station) },
      bays,
      queue: active.map((t) => formatPublicToken(t, viewer?.id ?? null, viewer?.role ?? null)),
    });
  });

  app.put('/api/stations/:id/policy', (req, res) => {
    const store = getStore();
    const station = store.getStation(req.params.id);
    if (!station) return res.status(404).json({ message: 'Station not found.' });
    const policyRaw = String(req.body?.policy || '') as AllocationPolicy;
    if (!VALID_POLICIES.has(policyRaw)) {
      return res.status(422).json({ message: 'Policy must be cost_first, green_first, or battery_preserving.' });
    }
    const updated = store.transaction(() => {
      setStationPolicy(store, station.id, policyRaw);
      return rebalanceStation(store, station.id);
    });
    const ledgerHash = onLedgerEvent?.('SCHEDULE_APPROVED', {
      event: 'STATION_POLICY_UPDATED',
      station_id: station.id,
      policy: policyRaw,
      active_tokens: updated.length,
      updated_at: new Date().toISOString(),
    }) ?? null;
    broadcastUpdate('queue_updated', { station_id: station.id, policy: policyRaw, action: 'policy_changed' });
    res.json({
      station: { ...station, allocation_policy: policyRaw },
      policy: policyRaw,
      ledger_hash: ledgerHash,
      active_tokens: updated.length,
    });
  });

  app.get('/api/stations/:id/availability', (req, res) => {
    const store = getStore();
    const viewer = getViewer(req);
    const station = store.getStation(req.params.id);
    if (!station) return res.status(404).json({ message: 'Station not found.' });

    const active = store.getActiveTokensForStation(station.id);
    const bayIds = buildStationBayIds(station.total_bays);

    const startRaw = typeof req.query.start === 'string' ? req.query.start : '';
    const endRaw = typeof req.query.end === 'string' ? req.query.end : '';
    const dateRaw = typeof req.query.date === 'string' ? req.query.date : '';
    const startMs = startRaw ? Date.parse(startRaw) : NaN;
    const endMs = endRaw ? Date.parse(endRaw) : NaN;
    const hasWindow = Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs;

    const dayStartMs = /^\d{4}-\d{2}-\d{2}$/.test(dateRaw)
      ? Date.parse(`${dateRaw}T00:00:00.000Z`) - 14 * 3600_000
      : Date.now() - 3600_000;
    const dayEndMs = dayStartMs + 48 * 3600_000;

    const reservations = active
      .filter((t) => {
        if (!t.slot_start || !t.slot_end || !t.assigned_bay) return false;
        const ts = Date.parse(t.slot_start);
        const te = Date.parse(t.slot_end);
        return Number.isFinite(ts) && Number.isFinite(te) && isTimeRangeOverlapping(ts, te, dayStartMs, dayEndMs);
      })
      .map((t) => ({
        token_code: t.token_code,
        assigned_bay: t.assigned_bay,
        slot_start: t.slot_start,
        slot_end: t.slot_end,
        status: t.status,
        slot_locked: Number(t.slot_locked || 0),
        is_mine: Boolean(viewer && t.user_id === viewer.id),
      }))
      .sort((a, b) => Date.parse(a.slot_start!) - Date.parse(b.slot_start!));

    const bays = bayIds.map((bayId, idx) => {
      const bayReservations = reservations.filter((r) => r.assigned_bay === bayId);
      const conflict = hasWindow
        ? findOverlappingBooking(active, bayId, startMs, endMs)
        : null;
      return {
        bay_id: bayId,
        connector_type: station.connector_types[idx % station.connector_types.length] || 'CCS2',
        max_kw: station.max_bay_kw,
        available: !conflict,
        conflict: conflict
          ? {
              token_code: conflict.token_code,
              slot_start: conflict.slot_start,
              slot_end: conflict.slot_end,
              is_mine: Boolean(viewer && conflict.user_id === viewer.id),
            }
          : null,
        bookings: bayReservations,
      };
    });

    res.json({
      station,
      window: hasWindow
        ? { start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString() }
        : null,
      bays,
      reservations,
    });
  });

  app.post('/api/stations/:id/rebalance', (req, res) => {
    const user = requireAuth(req, res);
    if (!user) return;
    const store = getStore();
    const station = store.getStation(req.params.id);
    if (!station) return res.status(404).json({ message: 'Station not found.' });
    const updated = store.transaction(() => rebalanceStation(store, station.id));
    broadcastUpdate('queue_updated', { station_id: station.id, active_count: updated.length });
    res.json({
      station,
      queue: updated.map((t) => formatPublicToken(t, user.id, user.role)),
    });
  });

  // -------------------- Token Lifecycle --------------------

  app.get('/api/tokens/mine', (req, res) => {
    const user = requireAuth(req, res);
    if (!user) return;
    const store = getStore();
    // Auto-check 24h pending queue promotion for user's stations
    const userStationIds = [...new Set(store.getTokensByUser(user.id).filter((t) => t.status === 'booking_pending').map((t) => t.station_id))];
    if (userStationIds.length > 0) {
      store.transaction(() => {
        for (const sid of userStationIds) rebalanceStation(store, sid);
      });
    }
    syncUserNotificationsAndPenalties(store, user);
    const tokens = store.getTokensByUser(user.id).map((t) => ({ ...t, is_mine: true }));
    res.json({
      active: tokens.filter((t) => ACTIVE_TOKEN_STATUSES.includes(t.status)),
      history: tokens.filter((t) => !ACTIVE_TOKEN_STATUSES.includes(t.status)),
    });
  });

  app.get('/api/tokens/:idOrCode', (req, res) => {
    const store = getStore();
    const viewer = getViewer(req);
    const token = store.getTokenByIdOrCode(req.params.idOrCode);
    if (!token) return res.status(404).json({ message: 'Token not found.' });
    res.json({ token: formatPublicToken(token, viewer?.id ?? null, viewer?.role ?? null) });
  });

  app.post('/api/tokens/preview', (req, res) => {
    const user = getViewer(req);
    const store = getStore();
    const body = req.body || {};
    const station = store.getStation(String(body.station_id || ''));
    if (!station) return res.status(404).json({ message: 'Selected charging station was not found.' });

    const nowMs = Date.now();
    const batteryCapacityKwh = clamp(Number(body.battery_capacity_kwh ?? 60) || 60, 5, 250);
    const maxAcceptKw = clamp(Number(body.max_accept_kw ?? 60) || 60, 1, 350);
    const currentSocPct = clamp(Number(body.current_soc_pct ?? 30) || 30, 0, 99);
    const targetSocPct =
      body.target_soc_pct !== undefined && body.target_soc_pct !== null && body.target_soc_pct !== ''
        ? clamp(Number(body.target_soc_pct), currentSocPct + 1, 100)
        : 100;
    const requestedMinSoc =
      body.min_required_soc_pct !== undefined && body.min_required_soc_pct !== null && body.min_required_soc_pct !== ''
        ? clamp(Number(body.min_required_soc_pct), 0, targetSocPct)
        : undefined;
    const situationRaw = String(body.situation || 'regular') as TokenSituation;
    const situation: TokenSituation = VALID_SITUATIONS.has(situationRaw) ? situationRaw : 'regular';
    const tripDistanceKm = clamp(Number(body.trip_distance_km ?? 0) || 0, 0, 2000);
    const rawSlotStart = typeof body.slot_start === 'string' && body.slot_start.trim() ? body.slot_start.trim() : '';
    const rawSlotEnd = typeof body.slot_end === 'string' && body.slot_end.trim() ? body.slot_end.trim() : '';
    const rawBay = typeof body.assigned_bay === 'string' && body.assigned_bay.trim() ? body.assigned_bay.trim() : '';

    const slotStartMs = rawSlotStart && Number.isFinite(Date.parse(rawSlotStart)) ? Date.parse(rawSlotStart) : nowMs + 5 * 60_000;
    const slotEndMs =
      rawSlotEnd && Number.isFinite(Date.parse(rawSlotEnd)) && Date.parse(rawSlotEnd) > slotStartMs
        ? Date.parse(rawSlotEnd)
        : slotStartMs + 60 * 60_000;
    const availMin = Math.max(15, Math.round((slotEndMs - slotStartMs) / 60_000));

    const activeAtStation = store.getActiveTokensForStation(station.id);
    const activeLoadKw = activeAtStation
      .filter((t) => t.status === 'charging')
      .reduce((s, t) => s + t.allocated_kw, 0);
    const grid = selectGridPowerLevel({ station, activeLoadKw, vehicleMaxAcceptKw: maxAcceptKw });

    const habit = user ? store.getUserHabit(user.id) : null;
    const activeTempPrefs = user ? store.listActiveTempPreferences(user.id) : [];
    const minEval = computeMinimumChargeEstimate({
      batteryCapacityKwh,
      currentSocPct,
      targetSocPct,
      requestedMinSocPct: requestedMinSoc,
      tripDistanceKm,
      situation,
      availableMinutes: availMin,
      safeKw: grid.safeKw,
      habit,
    });

    const energyNeededKwh = Number(((batteryCapacityKwh * (targetSocPct - currentSocPct)) / 100).toFixed(2));
    const estMinutes = Math.max(10, Math.ceil((energyNeededKwh / (Math.max(1, grid.safeKw) * 0.92)) * 60));
    const estCostInr = Number((energyNeededKwh * grid.dynamicTariff).toFixed(2));

    const validBays = buildStationBayIds(station.total_bays);
    const activePolicy = getStationPolicy(store, station);
    const overlapping = rawBay
      ? findOverlappingBooking(activeAtStation, rawBay, slotStartMs, slotEndMs)
      : null;
    const hasFreeCompatibleBay = rawBay
      ? !overlapping
      : validBays.some((b) => !findOverlappingBooking(activeAtStation, b, slotStartMs, slotEndMs));
    const isPhysicallyLocked = Boolean(
      overlapping && ['charging', 'checked_in', 'paused'].includes(overlapping.status)
    );
    const hasCompetingPending = activeAtStation.some(
      (t) => t.status === 'booking_pending' && Date.parse(t.requested_start || t.slot_start || '') <= slotStartMs
    );
    const gate = evaluateConfirmationGate(slotStartMs, nowMs, hasFreeCompatibleBay, hasCompetingPending);
    const canContend = Boolean(overlapping && !isPhysicallyLocked && slotStartMs - nowMs <= 24 * 3_600_000);

    const availBonus = user ? store.getUserBonusPoints(user.id) : 0;
    const requestedRedeem = Number(body.redeem_bonus_points ?? 0);
    const bonusEval = clampRedeemedBonusPoints(requestedRedeem, availBonus);
    const skipDay = estimateSkipDayReward({
      stationUtilizationPct: grid.utilizationPct,
      deferredKwh: energyNeededKwh,
      tariffPerKwh: station.tariff_per_kwh,
    });

    const readiness = minEval.shortfallWarning
      ? 'at_risk'
      : !gate.canConfirm
        ? 'pending_24h'
        : estMinutes <= availMin
          ? 'ready'
          : 'tight';

    res.json({
      allocation_policy: activePolicy,
      target_soc_pct: targetSocPct,
      energy_needed_kwh: energyNeededKwh,
      estimated_minutes: estMinutes,
      available_minutes: availMin,
      estimated_cost_inr: estCostInr,
      dynamic_tariff_per_kwh: grid.dynamicTariff,
      power_level: grid.powerLevel,
      safe_kw: grid.safeKw,
      grid_utilization_pct: grid.utilizationPct,
      headroom_kw: grid.headroomKw,
      min_charge: minEval,
      readiness_status: readiness,
      confirmation_gate: gate,
      contention_preview: overlapping
        ? {
            contested: true,
            bay_id: rawBay || overlapping.assigned_bay,
            existing_token_code: overlapping.token_code,
            existing_status: overlapping.status,
            existing_priority_score: overlapping.priority_score,
            existing_slot_start: overlapping.slot_start,
            existing_slot_end: overlapping.slot_end,
            can_contend_algorithm: canContend,
            physically_locked: isPhysicallyLocked,
          }
        : { contested: false, can_contend_algorithm: false, physically_locked: false },
      bonus: {
        available_points: availBonus,
        redeemed_points: bonusEval.redeemed,
        priority_boost: bonusEval.priorityBoost,
        max_redeemable: MAX_BONUS_REDEEM_PER_BOOKING,
        skip_day_estimate: skipDay,
      },
      active_temp_preferences: activeTempPrefs,
    });
  });

  app.post('/api/tokens', (req, res) => {
    const user = requireAuth(req, res);
    if (!user) return;
    try {
      const store = getStore();
      const body = req.body || {};
      const station = store.getStation(String(body.station_id || ''));
      if (!station) return res.status(404).json({ message: 'Selected charging station was not found.' });

      let vehicleLabel = String(body.vehicle_label || '').trim();
      let plateNumber = String(body.plate_number || '').trim().toUpperCase().slice(0, 20);
      let connectorType = String(body.connector_type || station.connector_types[0] || 'CCS2');
      let batteryCapacityKwh = Number(body.battery_capacity_kwh ?? 60);
      let maxAcceptKw = Number(body.max_accept_kw ?? 60);
      let vehicleId: string | null = null;

      if (body.vehicle_id) {
        const saved = store.db
          .prepare('SELECT * FROM ev_vehicles WHERE id=? AND user_id=?')
          .get(String(body.vehicle_id), user.id);
        if (!saved) return res.status(404).json({ message: 'Saved vehicle not found.' });
        vehicleId = String(saved.id);
        vehicleLabel = String(saved.label);
        plateNumber = String(saved.plate_number || '');
        connectorType = String(saved.connector_type);
        batteryCapacityKwh = Number(saved.battery_capacity_kwh);
        maxAcceptKw = Number(saved.max_accept_kw);
      }

      if (!vehicleLabel) vehicleLabel = 'Electric Vehicle';
      if (!VALID_CONNECTORS.has(connectorType)) {
        return res.status(422).json({ message: 'Invalid connector type.' });
      }
      if (!Number.isFinite(batteryCapacityKwh) || batteryCapacityKwh < 5 || batteryCapacityKwh > 250) {
        return res.status(422).json({ message: 'Battery capacity must be between 5 and 250 kWh.' });
      }
      if (!Number.isFinite(maxAcceptKw) || maxAcceptKw < 1 || maxAcceptKw > 350) {
        return res.status(422).json({ message: 'Vehicle max charging rate must be between 1 and 350 kW.' });
      }

      // Step 1: Collect inputs & default target_soc_pct to 100% if omitted
      const currentSocPct = Number(body.current_soc_pct);
      const activeTempPrefs = store.listActiveTempPreferences(user.id);
      const tempTarget = activeTempPrefs.find((p) => p.target_soc_pct !== null)?.target_soc_pct ?? null;
      const targetSocPct =
        body.target_soc_pct !== undefined && body.target_soc_pct !== null && body.target_soc_pct !== ''
          ? Number(body.target_soc_pct)
          : tempTarget !== null && tempTarget > currentSocPct
            ? tempTarget
            : 100;

      if (!Number.isFinite(currentSocPct) || currentSocPct < 0 || currentSocPct >= 100) {
        return res.status(422).json({ message: 'Current battery level must be between 0% and 99%.' });
      }
      if (!Number.isFinite(targetSocPct) || targetSocPct <= currentSocPct || targetSocPct > 100) {
        return res.status(422).json({ message: 'Target charge must be greater than current battery level and up to 100%.' });
      }

      const rawRequestedMin =
        body.min_required_soc_pct !== undefined && body.min_required_soc_pct !== null && body.min_required_soc_pct !== ''
          ? Number(body.min_required_soc_pct)
          : undefined;
      if (rawRequestedMin !== undefined && (!Number.isFinite(rawRequestedMin) || rawRequestedMin < 0 || rawRequestedMin > targetSocPct)) {
        return res.status(422).json({ message: 'Minimum required charge must be between 0% and your target charge.' });
      }

      const situationRaw = String(body.situation || 'regular') as TokenSituation;
      const situation: TokenSituation = VALID_SITUATIONS.has(situationRaw) ? situationRaw : 'regular';
      const priorityRaw = String(body.user_priority || 'normal') as UserPriority;
      const userPriority: UserPriority = VALID_PRIORITIES.has(priorityRaw) ? priorityRaw : 'normal';
      const tripDistanceKm = clamp(Number(body.trip_distance_km ?? 0) || 0, 0, 2000);
      const skipDayOptIn = Boolean(body.skip_day_opt_in);

      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();

      const rawSlotStart = typeof body.slot_start === 'string' && body.slot_start.trim() ? body.slot_start.trim() : '';
      const rawSlotEnd = typeof body.slot_end === 'string' && body.slot_end.trim() ? body.slot_end.trim() : '';
      const rawBay = typeof body.assigned_bay === 'string' && body.assigned_bay.trim() ? body.assigned_bay.trim() : '';
      const hasExplicitSlot = Boolean(rawSlotStart || rawSlotEnd);

      let explicitStartIso: string | null = null;
      let explicitEndIso: string | null = null;
      let explicitStartMs = 0;
      let explicitEndMs = 0;

      if (hasExplicitSlot) {
        explicitStartMs = Date.parse(rawSlotStart);
        explicitEndMs = Date.parse(rawSlotEnd);
        if (!Number.isFinite(explicitStartMs) || !Number.isFinite(explicitEndMs)) {
          return res.status(422).json({ message: 'Select a valid start and end time for your charging slot.' });
        }
        if (explicitEndMs <= explicitStartMs) {
          return res.status(422).json({ message: 'Slot end time must be after start time.' });
        }
        const durationMin = (explicitEndMs - explicitStartMs) / 60_000;
        if (durationMin < 15 || durationMin > 12 * 60) {
          return res.status(422).json({ message: 'Charging slot duration must be between 15 minutes and 12 hours.' });
        }
        if (explicitStartMs < nowMs - 5 * 60_000) {
          return res.status(422).json({ message: 'Slot start time cannot be in the past.' });
        }
        explicitStartIso = new Date(explicitStartMs).toISOString();
        explicitEndIso = new Date(explicitEndMs).toISOString();
      }

      const validBays = buildStationBayIds(station.total_bays);
      if (rawBay && !validBays.includes(rawBay)) {
        return res.status(422).json({ message: `Selected bay '${rawBay}' does not exist at ${station.name}.` });
      }

      let deadlineIso = String(body.departure_deadline || '');
      const parsedDeadline = Date.parse(deadlineIso);
      if (!Number.isFinite(parsedDeadline) || parsedDeadline <= nowMs + 5 * 60_000) {
        deadlineIso = explicitEndIso || new Date(nowMs + 2 * 3600_000).toISOString();
      } else {
        deadlineIso = new Date(parsedDeadline).toISOString();
      }

      const fmtWindow = (sIso: string | null, eIso: string | null) => {
        if (!sIso || !eIso) return 'that time';
        const fmt = (iso: string) =>
          new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
        return `${fmt(sIso)}–${fmt(eIso)}`;
      };

      const energyNeededKwh = Number(((batteryCapacityKwh * (targetSocPct - currentSocPct)) / 100).toFixed(2));
      const habit = store.getUserHabit(user.id);

      const createdToken = store.transaction(() => {
        const activeAtStation = store.getActiveTokensForStation(station.id);
        const activeLoadKw = activeAtStation
          .filter((t) => t.status === 'charging')
          .reduce((s, t) => s + t.allocated_kw, 0);
        const grid = selectGridPowerLevel({ station, activeLoadKw, vehicleMaxAcceptKw: maxAcceptKw });
        const availMin = hasExplicitSlot
          ? Math.round((explicitEndMs - explicitStartMs) / 60_000)
          : Math.max(30, Math.round((Date.parse(deadlineIso) - nowMs) / 60_000));

        // Step 4: Minimum required charge estimate with safety margin & feasibility cap
        const minEval = computeMinimumChargeEstimate({
          batteryCapacityKwh,
          currentSocPct,
          targetSocPct,
          requestedMinSocPct: rawRequestedMin,
          tripDistanceKm,
          situation,
          availableMinutes: availMin,
          safeKw: grid.safeKw,
          habit,
        });
        const minRequiredSocPct =
          rawRequestedMin !== undefined ? rawRequestedMin : minEval.effectiveMinSocPct;
        const minEnergyNeededKwh = Number(
          ((batteryCapacityKwh * Math.max(0, minRequiredSocPct - currentSocPct)) / 100).toFixed(2)
        );

        // Step 10: Bonus points redemption (strictly capped, never bypasses safety)
        const availBonus = store.getUserBonusPoints(user.id);
        const { redeemed: bonusRedeemed, priorityBoost } = clampRedeemedBonusPoints(
          Number(body.redeem_bonus_points ?? 0),
          availBonus
        );

        const effectiveStartMs = hasExplicitSlot ? explicitStartMs : nowMs + 5 * 60_000;
        const effectiveEndMs = hasExplicitSlot ? explicitEndMs : effectiveStartMs + Math.max(30, Math.ceil((energyNeededKwh / (Math.max(1, grid.safeKw) * 0.92)) * 60)) * 60_000;

        const activePolicy = getStationPolicy(store, station);
        let chosenBay: string | null = null;
        let hasFreeCompatibleBay = true;
        let overlappingHolder: TokenRecord | null = null;
        let allowContentionQueue = body.allow_contention !== false;

        if (hasExplicitSlot) {
          if (rawBay) {
            overlappingHolder = findOverlappingBooking(activeAtStation, rawBay, explicitStartMs, explicitEndMs) || null;
            if (overlappingHolder && !allowContentionQueue && effectiveStartMs - nowMs <= 24 * 3_600_000) {
              const err: any = new Error(
                `${rawBay} at ${station.name} is already booked (${fmtWindow(overlappingHolder.slot_start, overlappingHolder.slot_end)}). Choose another bay, another station, or enable algorithm contention.`
              );
              err.statusCode = 409;
              err.conflict = {
                bay_id: rawBay,
                token_code: overlappingHolder.token_code,
                slot_start: overlappingHolder.slot_start,
                slot_end: overlappingHolder.slot_end,
              };
              throw err;
            }
            hasFreeCompatibleBay = !overlappingHolder;
            chosenBay = rawBay;
          } else {
            const openBay = validBays.find(
              (bayId) => !findOverlappingBooking(activeAtStation, bayId, explicitStartMs, explicitEndMs)
            );
            if (!openBay && effectiveStartMs - nowMs <= 24 * 3_600_000) {
              // All bays busy: pick Bay 01 or lowest-priority unstarted booking to contend via the algorithm
              const unstartedCandidate = activeAtStation.find(
                (t) =>
                  !['charging', 'checked_in', 'paused', 'booking_pending'].includes(t.status) &&
                  t.slot_start &&
                  t.slot_end &&
                  isTimeRangeOverlapping(Date.parse(t.slot_start), Date.parse(t.slot_end), explicitStartMs, explicitEndMs)
              );
              if (unstartedCandidate) {
                overlappingHolder = unstartedCandidate;
                chosenBay = unstartedCandidate.assigned_bay || validBays[0];
              } else {
                chosenBay = validBays[0];
              }
              hasFreeCompatibleBay = false;
            } else {
              hasFreeCompatibleBay = Boolean(openBay);
              chosenBay = openBay || validBays[0];
            }
          }
        } else {
          hasFreeCompatibleBay = activeAtStation.filter((t) => CONFIRMED_ACTIVE_STATUSES.includes(t.status)).length < station.total_bays * 2;
        }

        // Enforce 24-hour confirmation gate & pending queue
        const hasCompetingPending = activeAtStation.some(
          (t) =>
            t.status === 'booking_pending' &&
            effectiveStartMs - nowMs <= 24 * 3_600_000 &&
            Date.parse(t.requested_start || t.slot_start || nowIso) <= effectiveStartMs
        );
        const gate = evaluateConfirmationGate(
          effectiveStartMs,
          nowMs,
          hasFreeCompatibleBay,
          hasExplicitSlot ? hasCompetingPending && !overlappingHolder : false
        );

        const nextNum = store.nextTokenNumber();
        const prefix = CATEGORY_SHORT_CODE[station.category] || 'EV';
        const tokenCode = `FG-${prefix}-${String(nextNum).padStart(4, '0')}`;

        // Step 13: Privacy-preserving blockchain audit hash (no PII)
        const evalSnapshot = {
          power_level: grid.powerLevel,
          dynamic_tariff: grid.dynamicTariff,
          min_charge_est_pct: minEval.estimatedMinSocPct,
          shortfall_warning: minEval.shortfallWarning,
          uncertainty_note: minEval.uncertaintyNote,
          bonus_priority_boost: priorityBoost,
          within_24h_window: gate.within24h,
        };
        const decisionHash = buildPrivacySafeAuditHash('BOOKING_DECISION', {
          token_code: tokenCode,
          station_id: station.id,
          energy_needed_kwh: energyNeededKwh,
          power_level: grid.powerLevel,
          status: gate.initialStatus,
          bonus_redeemed: bonusRedeemed,
          ts: nowIso,
        });

        const estCostInr = Number((energyNeededKwh * grid.dynamicTariff).toFixed(2));
        const initReadiness = minEval.shortfallWarning
          ? 'at_risk'
          : !gate.canConfirm
            ? 'pending_24h'
            : 'on_track';

        store.db
          .prepare(
            `INSERT INTO ev_tokens (
              token_code, user_id, vehicle_id, station_id, station_name, station_category,
              vehicle_label, plate_number, connector_type, battery_capacity_kwh, max_accept_kw,
              current_soc_pct, min_required_soc_pct, target_soc_pct, energy_needed_kwh, min_energy_needed_kwh,
              situation, trip_distance_km, user_priority, departure_deadline, requested_at,
              slot_start, slot_end, assigned_bay, slot_locked, requested_start, requested_end,
              status, updated_at, ledger_hash,
              bonus_points_redeemed, skip_day_opt_in, power_level, estimated_cost_inr,
              readiness_status, confirm_after, pending_reason, evaluation_snapshot
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            tokenCode,
            user.id,
            vehicleId,
            station.id,
            station.name,
            station.category,
            vehicleLabel.slice(0, 60),
            plateNumber,
            connectorType,
            batteryCapacityKwh,
            maxAcceptKw,
            currentSocPct,
            minRequiredSocPct,
            targetSocPct,
            energyNeededKwh,
            minEnergyNeededKwh,
            situation,
            tripDistanceKm,
            userPriority,
            deadlineIso,
            nowIso,
            explicitStartIso || new Date(effectiveStartMs).toISOString(),
            explicitEndIso || new Date(effectiveEndMs).toISOString(),
            chosenBay,
            hasExplicitSlot && gate.canConfirm ? 1 : 0,
            explicitStartIso || new Date(effectiveStartMs).toISOString(),
            explicitEndIso || new Date(effectiveEndMs).toISOString(),
            gate.initialStatus,
            nowIso,
            decisionHash,
            bonusRedeemed,
            skipDayOptIn ? 1 : 0,
            grid.powerLevel,
            estCostInr,
            initReadiness,
            gate.confirmAfterIso,
            gate.reason,
            JSON.stringify(evalSnapshot)
          );

        if (bonusRedeemed > 0) {
          store.db
            .prepare('UPDATE ev_users SET bonus_points = MAX(0, bonus_points - ?) WHERE id=?')
            .run(bonusRedeemed, user.id);
          const redeemHash = buildPrivacySafeAuditHash('BONUS_REDEEM', {
            token_code: tokenCode,
            delta_points: -bonusRedeemed,
            ts: nowIso,
          });
          store.db
            .prepare(
              `INSERT INTO ev_bonus_ledger (user_id, delta_points, kind, reason, dedupe_key, token_code, ledger_hash, created_at)
               VALUES (?, ?, 'redeem', ?, ?, ?, ?, ?)`
            )
            .run(
              user.id,
              -bonusRedeemed,
              `Redeemed for +${priorityBoost} priority boost on ${tokenCode}`,
              `redeem:${tokenCode}`,
              tokenCode,
              redeemHash,
              nowIso
            );
        }

        // Unified simulation-style arbitration when two vehicles contend for the same bay/window inside 24h
        let contentionResult: Record<string, unknown> | null = null;
        const canArbitrate =
          Boolean(overlappingHolder) &&
          effectiveStartMs - nowMs <= 24 * 3_600_000 &&
          !['charging', 'checked_in', 'paused'].includes(overlappingHolder!.status);

        if (canArbitrate && overlappingHolder) {
          const newRecord = store.getTokenByIdOrCode(tokenCode)!;
          const ranked = compareCompetingTokens(station, [overlappingHolder, newRecord], nowMs, activePolicy);
          const winner = ranked[0];
          const runnerUp = ranked[1];
          const winStatus = effectiveStartMs <= nowMs + 10 * 60_000 ? 'scheduled' : 'waiting';
          const decisionReason = `Algorithm (${activePolicy.replace('_', ' ')}) selected ${winner.token.token_code} (${winner.priorityScore} pts: ${winner.factorSummary}) over ${runnerUp.token.token_code} (${runnerUp.priorityScore} pts: ${runnerUp.factorSummary}).`;

          // Lock winner on the contested bay, queue runner-up as booking_pending with exact explanation
          store.db
            .prepare(
              "UPDATE ev_tokens SET status=?, slot_locked=1, confirm_after=NULL, pending_reason=NULL, readiness_status='on_track', updated_at=? WHERE id=?"
            )
            .run(winStatus, nowIso, winner.token.id);
          store.db
            .prepare(
              "UPDATE ev_tokens SET status='booking_pending', slot_locked=0, pending_reason=?, readiness_status='pending_24h', updated_at=? WHERE id=?"
            )
            .run(
              `Outranked by ${winner.token.token_code} (${winner.priorityScore} vs ${runnerUp.priorityScore} pts — ${winner.factorSummary}) on ${chosenBay}.`,
              nowIso,
              runnerUp.token.id
            );

          const ledgerBlockHash =
            onLedgerEvent?.('NEGOTIATION_DECISION', {
              event: 'BAY_CONTENTION_ARBITRATION',
              station_id: station.id,
              bay_id: chosenBay,
              policy: activePolicy,
              winner_token: winner.token.token_code,
              winner_score: winner.priorityScore,
              runner_up_token: runnerUp.token.token_code,
              runner_up_score: runnerUp.priorityScore,
              reason: decisionReason,
            }) ?? null;
          if (ledgerBlockHash) {
            store.db
              .prepare('UPDATE ev_tokens SET ledger_hash=? WHERE id IN (?, ?)')
              .run(ledgerBlockHash, winner.token.id, runnerUp.token.id);
          }

          if (runnerUp.token.user_id !== user.id) {
            insertNotification(store, {
              userId: runnerUp.token.user_id,
              tokenCode: runnerUp.token.token_code,
              type: 'booking_pending',
              severity: 'warning',
              title: `Moved to pending · ${chosenBay}`,
              message: decisionReason,
              nowIso,
            });
          }

          contentionResult = {
            contested: true,
            policy: activePolicy,
            bay_id: chosenBay,
            winner_code: winner.token.token_code,
            winner_score: winner.priorityScore,
            runner_up_code: runnerUp.token.token_code,
            runner_up_score: runnerUp.priorityScore,
            you_won: winner.token.token_code === tokenCode,
            decision_reason: decisionReason,
            ledger_hash: ledgerBlockHash,
          };
        } else if (gate.canConfirm) {
          const ledgerBlockHash =
            onLedgerEvent?.('SCHEDULE_APPROVED', {
              event: 'SLOT_CONFIRMED',
              station_id: station.id,
              bay_id: chosenBay,
              policy: activePolicy,
              token_code: tokenCode,
              energy_needed_kwh: energyNeededKwh,
              power_level: grid.powerLevel,
            }) ?? null;
          if (ledgerBlockHash) {
            store.db.prepare('UPDATE ev_tokens SET ledger_hash=? WHERE token_code=?').run(ledgerBlockHash, tokenCode);
          }
        }

        rebalanceStation(store, station.id);
        const finalToken = store.getTokenByIdOrCode(tokenCode)!;
        const isPending = finalToken.status === 'booking_pending';
        const startLabel = finalToken.slot_start
          ? new Date(finalToken.slot_start).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
          : 'next open';
        const endLabel = finalToken.slot_end
          ? new Date(finalToken.slot_end).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
          : '';

        store.db
          .prepare(
            `INSERT OR IGNORE INTO ev_notifications
              (user_id, token_code, type, severity, title, message, dedupe_key, action_petition_id, is_read, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 0, ?)`
          )
          .run(
            user.id,
            tokenCode,
            isPending ? 'booking_pending' : 'booking_confirmed',
            isPending ? 'warning' : 'success',
            isPending
              ? `Booking pending · ${finalToken.token_code}`
              : `Slot booked · ${finalToken.assigned_bay || 'Bay pending'}`,
            isPending
              ? `${station.name} (${startLabel}${endLabel ? `–${endLabel}` : ''}). ${finalToken.pending_reason || 'Will confirm inside the 24-hour window if a bay is free.'}`
              : `${station.name} (${startLabel}${endLabel ? `–${endLabel}` : ''}). We'll remind you ${user.notify_before_start_min} min before it starts.`,
            `booked:${tokenCode}`,
            nowIso
          );
        return { token: finalToken, contention_result: contentionResult };
      });

      broadcastUpdate('queue_updated', {
        station_id: station.id,
        token_code: createdToken.token.token_code,
        action: createdToken.contention_result ? 'contention_resolved' : 'created',
      });
      broadcastUpdate('notification_updated', { user_id: user.id });

      res.status(201).json({
        token: { ...createdToken.token, is_mine: true },
        contention_result: createdToken.contention_result,
      });
    } catch (err: any) {
      res.status(err.statusCode || 400).json({
        message: err.message || 'Could not issue charging token.',
        ...(err.conflict ? { conflict: err.conflict } : {}),
      });
    }
  });

  function mutateOwnedToken(
    req: Request,
    res: Response,
    handler: (store: FedGridStore, token: TokenRecord) => { status?: string; completedKwh?: number } | { error: string; statusCode: number }
  ) {
    const user = requireAuth(req, res);
    if (!user) return;
    const store = getStore();
    const token = store.getTokenByIdOrCode(req.params.idOrCode);
    if (!token) return res.status(404).json({ message: 'Token not found.' });
    if (token.user_id !== user.id && user.role !== 'operator') {
      return res.status(403).json({ message: 'You can only update your own charging tokens.' });
    }

    const updated = store.transaction(() => {
      const outcome = handler(store, token);
      if ('error' in outcome) return outcome;
      rebalanceStation(store, token.station_id);
      return { token: store.getTokenByIdOrCode(String(token.id))! };
    });

    if ('error' in updated) {
      return res.status(updated.statusCode).json({ message: updated.error });
    }
    broadcastUpdate('queue_updated', {
      station_id: token.station_id,
      token_code: token.token_code,
      action: updated.token.status,
    });
    res.json({ token: { ...updated.token, is_mine: true } });
  }

  app.post('/api/tokens/:idOrCode/confirm', (_req, res) => {
    res.status(403).json({
      message:
        'Booking confirmation is handled autonomously by FedGrid scheduling agents inside the 24-hour window. Drivers cannot manually confirm slots.',
    });
  });

  app.post('/api/tokens/:idOrCode/checkin', (req, res) => {
    mutateOwnedToken(req, res, (store, token) => {
      if (token.status !== 'scheduled' && token.status !== 'waiting') {
        return {
          error:
            token.status === 'booking_pending'
              ? 'This booking is awaiting autonomous confirmation by the FedGrid Agent (within 24h of start).'
              : `Cannot check in a token that is ${token.status}.`,
          statusCode: 409,
        };
      }
      const occupant = findBayOccupant(store, token.station_id, token.assigned_bay, token.id);
      if (occupant) {
        return {
          error: `${token.assigned_bay} is currently occupied by ${occupant.token_code}. Two vehicles cannot charge at the same bay at the same time.`,
          statusCode: 409,
        };
      }
      store.db
        .prepare("UPDATE ev_tokens SET status='checked_in', updated_at=? WHERE id=?")
        .run(new Date().toISOString(), token.id);
      return { status: 'checked_in' };
    });
  });

  app.post('/api/tokens/:idOrCode/start', (req, res) => {
    mutateOwnedToken(req, res, (store, token) => {
      if (!['scheduled', 'waiting', 'checked_in', 'paused'].includes(token.status)) {
        return {
          error:
            token.status === 'booking_pending'
              ? 'Awaiting autonomous confirmation by the FedGrid Agent before charging can start.'
              : `Cannot start charging when token is ${token.status}.`,
          statusCode: 409,
        };
      }
      const occupant = findBayOccupant(store, token.station_id, token.assigned_bay, token.id);
      if (occupant) {
        return {
          error: `${token.assigned_bay} is currently occupied by ${occupant.token_code}. Two vehicles cannot charge at the same bay at the same time.`,
          statusCode: 409,
        };
      }
      const nowIso = new Date().toISOString();
      store.db
        .prepare("UPDATE ev_tokens SET status='charging', slot_start=?, updated_at=? WHERE id=?")
        .run(token.status === 'paused' && token.slot_start ? token.slot_start : nowIso, nowIso, token.id);
      return { status: 'charging' };
    });
  });

  app.post('/api/tokens/:idOrCode/pause', (req, res) => {
    mutateOwnedToken(req, res, (store, token) => {
      if (token.status !== 'charging') {
        return { error: `Only actively charging sessions can be paused (currently ${token.status}).`, statusCode: 409 };
      }
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const startMs = token.slot_start ? Date.parse(token.slot_start) : nowMs;
      const elapsedHrs = Math.max(0, (nowMs - startMs) / 3_600_000);
      const estimatedDelivered = Math.min(
        token.energy_needed_kwh,
        Number(((token.paused_kwh || 0) + elapsedHrs * Math.max(1, token.allocated_kw) * 0.92).toFixed(2))
      );
      const explicitKwh =
        req.body?.delivered_kwh !== undefined ? Number(req.body.delivered_kwh) : estimatedDelivered;
      const savedKwh = Number.isFinite(explicitKwh)
        ? clamp(Number(explicitKwh.toFixed(2)), token.paused_kwh || 0, token.energy_needed_kwh)
        : estimatedDelivered;
      const pauseHash = buildPrivacySafeAuditHash('CHARGING_PAUSED', {
        token_code: token.token_code,
        station_id: token.station_id,
        saved_kwh: savedKwh,
        ts: nowIso,
      });
      store.db
        .prepare(
          "UPDATE ev_tokens SET status='paused', paused_kwh=?, ledger_hash=?, updated_at=? WHERE id=?"
        )
        .run(savedKwh, pauseHash, nowIso, token.id);
      return { status: 'paused' };
    });
  });

  app.post('/api/tokens/:idOrCode/resume', (req, res) => {
    mutateOwnedToken(req, res, (store, token) => {
      if (token.status !== 'paused') {
        return { error: `Only paused sessions can be resumed (currently ${token.status}).`, statusCode: 409 };
      }
      const occupant = findBayOccupant(store, token.station_id, token.assigned_bay, token.id);
      if (occupant) {
        return {
          error: `${token.assigned_bay} is currently occupied by ${occupant.token_code}. Two vehicles cannot charge at the same bay at the same time.`,
          statusCode: 409,
        };
      }
      const nowIso = new Date().toISOString();
      const resumeHash = buildPrivacySafeAuditHash('CHARGING_RESUMED', {
        token_code: token.token_code,
        station_id: token.station_id,
        resumed_from_kwh: token.paused_kwh || 0,
        ts: nowIso,
      });
      store.db
        .prepare("UPDATE ev_tokens SET status='charging', ledger_hash=?, updated_at=? WHERE id=?")
        .run(resumeHash, nowIso, token.id);
      return { status: 'charging' };
    });
  });

  app.post('/api/tokens/:idOrCode/complete', (req, res) => {
    mutateOwnedToken(req, res, (store, token) => {
      if (!['charging', 'checked_in', 'scheduled', 'paused'].includes(token.status)) {
        return { error: `Cannot complete a token that is ${token.status}.`, statusCode: 409 };
      }
      const rawKwh = req.body?.delivered_kwh !== undefined ? Number(req.body.delivered_kwh) : token.energy_needed_kwh;
      const deliveredKwh = Number.isFinite(rawKwh) && rawKwh >= 0 ? Number(rawKwh.toFixed(2)) : token.energy_needed_kwh;
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      // Privacy-preserving blockchain audit hash (no PII)
      const receiptHash = buildPrivacySafeAuditHash('ENERGY_TRANSACTION', {
        token_code: token.token_code,
        station_id: token.station_id,
        assigned_bay: token.assigned_bay,
        delivered_kwh: deliveredKwh,
        power_level: token.power_level || 'HIGH',
        completed_at: nowIso,
      });

      store.db
        .prepare(
          "UPDATE ev_tokens SET status='completed', completed_kwh=?, completed_at=?, updated_at=?, ledger_hash=? WHERE id=?"
        )
        .run(deliveredKwh, nowIso, nowIso, receiptHash, token.id);

      // Step 2 & 11: Continual habit learning + 48-hour confirmation prompt on persistent drift
      const allCompleted = store.getTokensByUser(token.user_id).filter((t) => t.status === 'completed');
      const existingHabit = store.getUserHabit(token.user_id);
      const drift = detectHabitDrift(existingHabit, allCompleted);
      if (drift) {
        const hasPending = store.db
          .prepare("SELECT id FROM ev_habit_change_prompts WHERE user_id=? AND status='pending' LIMIT 1")
          .get(token.user_id);
        if (!hasPending) {
          const expiresIso = new Date(nowMs + HABIT_PROMPT_WINDOW_MS).toISOString();
          store.db
            .prepare(
              `INSERT INTO ev_habit_change_prompts (user_id, detected_summary, proposed_json, expires_at, status, created_at)
               VALUES (?, ?, ?, ?, 'pending', ?)`
            )
            .run(token.user_id, drift.summary, JSON.stringify(drift.proposed), expiresIso, nowIso);
        }
      } else {
        const updatedHabit = computeLearnedHabitsFromTokens(
          token.user_id,
          allCompleted,
          existingHabit?.confirmed_notes || ''
        );
        store.upsertUserHabit(updatedHabit);
      }

      return { status: 'completed', completedKwh: deliveredKwh };
    });
  });

  app.post('/api/tokens/:idOrCode/cancel', (req, res) => {
    mutateOwnedToken(req, res, (store, token) => {
      const startMs = token.slot_start ? Date.parse(token.slot_start) : null;
      const rule = evaluateCancellationRule(token.status, startMs, Date.now());
      if (!rule.allowed) {
        return { error: rule.reason || 'Booking cannot be cancelled at this time.', statusCode: 409 };
      }
      store.db
        .prepare("UPDATE ev_tokens SET status='cancelled', queue_position=NULL, updated_at=? WHERE id=?")
        .run(new Date().toISOString(), token.id);
      return { status: 'cancelled' };
    });
  });

  // -------------------- Real SQLite Statistics & Analytics --------------------

  app.get('/api/stats/overview', (req, res) => {
    const store = getStore();
    const viewer = getViewer(req);
    const stations = store.listStations();
    const allTokens = store.getAllTokens(1000);

    const activeTokens = allTokens.filter((t) => ACTIVE_TOKEN_STATUSES.includes(t.status));
    const completedTokens = allTokens.filter((t) => t.status === 'completed');
    const cancelledTokens = allTokens.filter((t) => t.status === 'cancelled');

    const totalBays = stations.reduce((sum, s) => sum + s.total_bays, 0);
    const occupiedBays = activeTokens.filter(
      (t) => t.status === 'charging' || t.status === 'checked_in'
    ).length;
    const availableBays = Math.max(0, totalBays - occupiedBays);
    const totalGridCapacityKw = stations.reduce((sum, s) => sum + s.grid_capacity_kw, 0);
    const activeLoadKw = Number(
      activeTokens
        .filter((t) => t.status === 'charging')
        .reduce((sum, t) => sum + t.allocated_kw, 0)
        .toFixed(1)
    );

    const totalEnergyDeliveredKwh = Number(
      completedTokens
        .reduce((sum, t) => sum + (t.completed_kwh ?? t.energy_needed_kwh), 0)
        .toFixed(1)
    );

    const waitMinutesList = activeTokens.map((t) => {
      const startMs = t.slot_start ? Date.parse(t.slot_start) : Date.now();
      return Math.max(0, Math.round((startMs - Date.parse(t.requested_at)) / 60_000));
    });
    const avgWaitMinutes = waitMinutesList.length
      ? Math.round(waitMinutesList.reduce((a, b) => a + b, 0) / waitMinutesList.length)
      : 0;

    const fairnessProtectedCount = allTokens.filter((t) => t.fairness_boost >= 10).length;
    const minChargeWarningCount = activeTokens.filter((t) => Boolean(t.min_charge_warning)).length;
    const onTimeCount = completedTokens.filter((t) => {
      if (!t.completed_at) return true;
      return Date.parse(t.completed_at) <= Date.parse(t.departure_deadline) + 5 * 60_000;
    }).length;
    const onTimePct = completedTokens.length
      ? Math.round((onTimeCount / completedTokens.length) * 100)
      : null;

    // Breakdown by station category
    const categories: StationCategory[] = ['apartment', 'mall', 'office', 'public_hub'];
    const byCategory = categories.map((cat) => {
      const catStations = stations.filter((s) => s.category === cat);
      const catTokens = allTokens.filter((t) => t.station_category === cat);
      const catCompleted = catTokens.filter((t) => t.status === 'completed');
      const catActive = catTokens.filter((t) => ACTIVE_TOKEN_STATUSES.includes(t.status));
      return {
        category: cat,
        stations: catStations.length,
        bays: catStations.reduce((s, st) => s + st.total_bays, 0),
        active_tokens: catActive.length,
        completed_sessions: catCompleted.length,
        energy_kwh: Number(
          catCompleted.reduce((s, t) => s + (t.completed_kwh ?? t.energy_needed_kwh), 0).toFixed(1)
        ),
      };
    });

    // Priority distribution
    const priorities: UserPriority[] = ['low', 'normal', 'high', 'critical'];
    const byPriority = priorities.map((p) => ({
      priority: p,
      count: allTokens.filter((t) => t.user_priority === p).length,
      active: activeTokens.filter((t) => t.user_priority === p).length,
    }));

    // Demand by hour of day (requested_at)
    const hourly = Array.from({ length: 24 }, (_, hour) => ({
      hour: `${String(hour).padStart(2, '0')}:00`,
      tokens: 0,
      energy_kwh: 0,
    }));
    for (const t of allTokens) {
      const d = new Date(t.requested_at);
      if (Number.isFinite(d.getTime())) {
        const h = d.getHours();
        hourly[h].tokens += 1;
        hourly[h].energy_kwh = Number(
          (hourly[h].energy_kwh + (t.completed_kwh ?? t.energy_needed_kwh)).toFixed(1)
        );
      }
    }

    // Recent completed receipts (anonymized unless owner/operator)
    const recentCompleted = completedTokens.slice(0, 12).map((t) => ({
      token_code: t.token_code,
      station_name: t.station_name,
      station_category: t.station_category,
      assigned_bay: t.assigned_bay,
      delivered_kwh: t.completed_kwh ?? t.energy_needed_kwh,
      estimated_minutes: t.estimated_minutes,
      user_priority: t.user_priority,
      situation: t.situation,
      completed_at: t.completed_at,
      ledger_hash: t.ledger_hash,
      is_mine: Boolean(viewer && t.user_id === viewer.id),
    }));

    // Personal stats if authenticated
    let personal = null;
    if (viewer) {
      const mine = store.getTokensByUser(viewer.id);
      const myCompleted = mine.filter((t) => t.status === 'completed');
      const myActive = mine.filter((t) => ACTIVE_TOKEN_STATUSES.includes(t.status));
      personal = {
        total_tokens: mine.length,
        active_tokens: myActive.length,
        completed_sessions: myCompleted.length,
        cancelled_tokens: mine.filter((t) => t.status === 'cancelled').length,
        energy_charged_kwh: Number(
          myCompleted.reduce((s, t) => s + (t.completed_kwh ?? t.energy_needed_kwh), 0).toFixed(1)
        ),
        avg_target_soc: mine.length
          ? Math.round(mine.reduce((s, t) => s + t.target_soc_pct, 0) / mine.length)
          : 100,
      };
    }

    res.json({
      summary: {
        total_stations: stations.length,
        total_bays: totalBays,
        occupied_bays: occupiedBays,
        available_bays: availableBays,
        total_grid_capacity_kw: totalGridCapacityKw,
        active_load_kw: activeLoadKw,
        active_tokens: activeTokens.length,
        total_tokens: allTokens.length,
        completed_sessions: completedTokens.length,
        cancelled_tokens: cancelledTokens.length,
        total_energy_delivered_kwh: totalEnergyDeliveredKwh,
        avg_wait_minutes: avgWaitMinutes,
        fairness_protected_count: fairnessProtectedCount,
        min_charge_warnings: minChargeWarningCount,
        on_time_min_charge_pct: onTimePct,
      },
      by_category: byCategory,
      by_priority: byPriority,
      hourly_demand: hourly,
      recent_completed: recentCompleted,
      personal,
    });
  });

  // -------------------- Notifications, Reminders, Penalties & Extensions --------------------

  function insertNotification(
    store: FedGridStore,
    params: {
      userId: string;
      tokenCode?: string | null;
      type: string;
      severity: 'info' | 'success' | 'warning' | 'danger';
      title: string;
      message: string;
      dedupeKey?: string | null;
      actionPetitionId?: number | null;
      nowIso: string;
    }
  ) {
    store.db
      .prepare(
        `INSERT OR IGNORE INTO ev_notifications
          (user_id, token_code, type, severity, title, message, dedupe_key, action_petition_id, is_read, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
      )
      .run(
        params.userId,
        params.tokenCode ?? null,
        params.type,
        params.severity,
        params.title,
        params.message,
        params.dedupeKey ?? null,
        params.actionPetitionId ?? null,
        params.nowIso
      );
  }

  function formatShortLocal(iso: string | null): string {
    if (!iso) return '—';
    const d = new Date(iso);
    if (!Number.isFinite(d.getTime())) return '—';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function computeOverstayPenalty(endMs: number, nowMs: number, graceMin = DEFAULT_GRACE_MIN) {
    const graceMs = graceMin * 60_000;
    const rawOverMs = nowMs - endMs;
    if (rawOverMs <= 0) {
      return { overstayMinutes: 0, penaltyAmount: 0, pastGrace: false };
    }
    const overstayMinutes = Math.ceil(rawOverMs / 60_000);
    if (rawOverMs <= graceMs) {
      return { overstayMinutes, penaltyAmount: 0, pastGrace: false };
    }
    const billableMin = Math.ceil((rawOverMs - graceMs) / 60_000);
    return {
      overstayMinutes,
      penaltyAmount: PENALTY_BASE_INR + billableMin * PENALTY_PER_MIN_INR,
      pastGrace: true,
    };
  }

  function syncUserNotificationsAndPenalties(store: FedGridStore, user: AuthUser) {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const tokens = store.getTokensByUser(user.id).filter((t) => ACTIVE_TOKEN_STATUSES.includes(t.status));

    const activeTimers: Array<Record<string, unknown>> = [];

    for (const t of tokens) {
      if (!t.slot_start || !t.slot_end) continue;
      const startMs = Date.parse(t.slot_start);
      const endMs = Date.parse(t.slot_end);
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) continue;

      const minToStart = Math.ceil((startMs - nowMs) / 60_000);
      const minToEnd = Math.ceil((endMs - nowMs) / 60_000);
      const graceMin = t.grace_period_min ?? DEFAULT_GRACE_MIN;

      // 1. Before-start reminder (user's chosen lead time: 5 / 10 / 15 / 30 min)
      if (
        (t.status === 'scheduled' || t.status === 'waiting') &&
        startMs > nowMs &&
        minToStart <= user.notify_before_start_min
      ) {
        insertNotification(store, {
          userId: user.id,
          tokenCode: t.token_code,
          type: 'start_reminder',
          severity: 'info',
          title: `Starts in ${minToStart} min · ${t.assigned_bay || 'Bay'}`,
          message: `Your slot at ${t.station_name} (${formatShortLocal(t.slot_start)}–${formatShortLocal(t.slot_end)}) starts soon. Head to the bay with token ${t.token_code}.`,
          dedupeKey: `start:${t.token_code}:${t.slot_start}:${user.notify_before_start_min}`,
          nowIso,
        });
      }

      // 2. While charging: end reminder (user's chosen lead time: 5 / 10 / 15 min)
      if (
        (t.status === 'charging' || t.status === 'checked_in') &&
        endMs > nowMs &&
        minToEnd <= user.notify_before_end_min
      ) {
        insertNotification(store, {
          userId: user.id,
          tokenCode: t.token_code,
          type: 'end_reminder',
          severity: 'warning',
          title: `${minToEnd} min left · ${t.assigned_bay || 'Bay'}`,
          message: `Your scheduled charging time at ${t.station_name} ends at ${formatShortLocal(t.slot_end)}. Finish soon or request an extension to avoid a late fee.`,
          dedupeKey: `end:${t.token_code}:${t.slot_end}:${user.notify_before_end_min}`,
          nowIso,
        });
      }

      // 3. Time finished & overstay penalty enforcement
      const { overstayMinutes, penaltyAmount, pastGrace } = computeOverstayPenalty(endMs, nowMs, graceMin);
      if (nowMs >= endMs && ['charging', 'checked_in', 'scheduled'].includes(t.status)) {
        insertNotification(store, {
          userId: user.id,
          tokenCode: t.token_code,
          type: 'time_finished',
          severity: 'danger',
          title: `Time finished — remove your vehicle`,
          message: `Your slot at ${t.station_name} (${t.assigned_bay || 'Bay'}) ended at ${formatShortLocal(t.slot_end)}. Please unplug now or request an extension. After ${graceMin} min grace, a ₹${PENALTY_BASE_INR} + ₹${PENALTY_PER_MIN_INR}/min late fee applies.`,
          dedupeKey: `finished:${t.token_code}:${t.slot_end}`,
          nowIso,
        });

        if (overstayMinutes !== (t.overstay_minutes || 0) || penaltyAmount !== (t.penalty_amount || 0)) {
          store.db
            .prepare('UPDATE ev_tokens SET overstay_minutes=?, penalty_amount=?, updated_at=? WHERE id=?')
            .run(overstayMinutes, penaltyAmount, nowIso, t.id);
        }

        if (pastGrace && penaltyAmount > 0) {
          const existingPenaltyNote = store.db
            .prepare("SELECT id FROM ev_notifications WHERE user_id=? AND token_code=? AND type='overstay_penalty' LIMIT 1")
            .get(user.id, t.token_code);
          const penaltyMsg = `You are ${overstayMinutes} min past your slot at ${t.station_name} (${t.assigned_bay || 'Bay'}). Current late fee: ₹${penaltyAmount} (₹${PENALTY_BASE_INR} base + ₹${PENALTY_PER_MIN_INR}/min). Remove your vehicle or request an extension immediately.`;
          if (existingPenaltyNote) {
            store.db
              .prepare('UPDATE ev_notifications SET title=?, message=?, is_read=0, created_at=? WHERE id=?')
              .run(`Overstay penalty: ₹${penaltyAmount}`, penaltyMsg, nowIso, Number(existingPenaltyNote.id));
          } else {
            insertNotification(store, {
              userId: user.id,
              tokenCode: t.token_code,
              type: 'overstay_penalty',
              severity: 'danger',
              title: `Overstay penalty: ₹${penaltyAmount}`,
              message: penaltyMsg,
              dedupeKey: `penalty:${t.token_code}:${t.slot_end}`,
              nowIso,
            });
          }
        }
      }

      const phase =
        nowMs >= endMs
          ? pastGrace
            ? 'penalty'
            : 'grace'
          : nowMs >= startMs || t.status === 'charging'
            ? minToEnd <= user.notify_before_end_min
              ? 'ending_soon'
              : 'charging'
            : minToStart <= user.notify_before_start_min
              ? 'starting_soon'
              : 'upcoming';

      activeTimers.push({
        token_code: t.token_code,
        station_name: t.station_name,
        assigned_bay: t.assigned_bay,
        status: t.status,
        slot_start: t.slot_start,
        slot_end: t.slot_end,
        phase,
        minutes_to_start: Math.max(0, minToStart),
        minutes_to_end: Math.max(0, minToEnd),
        overstay_minutes: overstayMinutes,
        penalty_amount: penaltyAmount,
        grace_period_min: graceMin,
        extended_minutes: t.extended_minutes || 0,
      });
    }

    return activeTimers;
  }

  function mapPetitionRow(row: any) {
    return {
      id: Number(row.id),
      requester_token_code: String(row.requester_token_code),
      requester_user_id: String(row.requester_user_id),
      station_id: String(row.station_id),
      bay_id: String(row.bay_id),
      extra_minutes: Number(row.extra_minutes),
      requested_new_end: String(row.requested_new_end),
      reason: String(row.reason || ''),
      target_token_code: row.target_token_code ? String(row.target_token_code) : null,
      target_user_id: row.target_user_id ? String(row.target_user_id) : null,
      status: String(row.status),
      response_note: String(row.response_note || ''),
      created_at: String(row.created_at),
      resolved_at: row.resolved_at ? String(row.resolved_at) : null,
    };
  }

  app.get('/api/notifications', (req, res) => {
    const user = requireAuth(req, res);
    if (!user) return;
    const store = getStore();
    const activeTimers = syncUserNotificationsAndPenalties(store, user);

    const notifications = store.db
      .prepare('SELECT * FROM ev_notifications WHERE user_id=? ORDER BY id DESC LIMIT 40')
      .all(user.id)
      .map((r: any) => ({
        id: Number(r.id),
        token_code: r.token_code ? String(r.token_code) : null,
        type: String(r.type),
        severity: String(r.severity),
        title: String(r.title),
        message: String(r.message),
        action_petition_id: r.action_petition_id !== null && r.action_petition_id !== undefined ? Number(r.action_petition_id) : null,
        is_read: Boolean(r.is_read),
        created_at: String(r.created_at),
      }));

    const unreadCount = notifications.filter((n) => !n.is_read).length;

    const incomingPetitions = store.db
      .prepare("SELECT * FROM ev_extension_petitions WHERE target_user_id=? AND status='pending' ORDER BY id DESC")
      .all(user.id)
      .map(mapPetitionRow);

    const outgoingPetitions = store.db
      .prepare('SELECT * FROM ev_extension_petitions WHERE requester_user_id=? ORDER BY id DESC LIMIT 10')
      .all(user.id)
      .map(mapPetitionRow);

    res.json({
      notifications,
      unread_count: unreadCount,
      incoming_petitions: incomingPetitions,
      outgoing_petitions: outgoingPetitions,
      active_timers: activeTimers,
      penalty_policy: {
        grace_period_min: DEFAULT_GRACE_MIN,
        base_fee_inr: PENALTY_BASE_INR,
        per_minute_inr: PENALTY_PER_MIN_INR,
      },
      preferences: {
        notify_before_start_min: user.notify_before_start_min,
        notify_before_end_min: user.notify_before_end_min,
      },
    });
  });

  app.post('/api/notifications/read-all', (req, res) => {
    const user = requireAuth(req, res);
    if (!user) return;
    getStore().db.prepare('UPDATE ev_notifications SET is_read=1 WHERE user_id=?').run(user.id);
    res.json({ ok: true });
  });

  app.post('/api/notifications/:id/read', (req, res) => {
    const user = requireAuth(req, res);
    if (!user) return;
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ message: 'Invalid notification id.' });
    getStore().db.prepare('UPDATE ev_notifications SET is_read=1 WHERE id=? AND user_id=?').run(id, user.id);
    res.json({ ok: true });
  });

  app.post('/api/tokens/:idOrCode/extend', (req, res) => {
    const user = requireAuth(req, res);
    if (!user) return;
    const store = getStore();
    const token = store.getTokenByIdOrCode(req.params.idOrCode);
    if (!token) return res.status(404).json({ message: 'Booking not found.' });
    if (token.user_id !== user.id) {
      return res.status(403).json({ message: 'You can only request an extension for your own booking.' });
    }
    if (!ACTIVE_TOKEN_STATUSES.includes(token.status)) {
      return res.status(409).json({ message: `Cannot extend a booking that is ${token.status}.` });
    }
    if (!token.slot_end || !token.assigned_bay) {
      return res.status(409).json({ message: 'This booking does not have an assigned bay slot yet.' });
    }

    const extraMinutes = Math.round(Number(req.body?.extra_minutes || 15));
    if (!Number.isFinite(extraMinutes) || extraMinutes < 5 || extraMinutes > 120) {
      return res.status(422).json({ message: 'Extension must be between 5 and 120 minutes.' });
    }
    const reason = String(req.body?.reason || '').trim().slice(0, 180);

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const currentEndMs = Date.parse(token.slot_end);
    const baseEndMs = Math.max(currentEndMs, nowMs);
    const proposedEndMs = baseEndMs + extraMinutes * 60_000;
    const proposedEndIso = new Date(proposedEndMs).toISOString();

    const result = store.transaction(() => {
      const stationActive = store.getActiveTokensForStation(token.station_id);
      const conflict = findOverlappingBooking(
        stationActive,
        token.assigned_bay!,
        currentEndMs,
        proposedEndMs,
        token.id
      );

      if (!conflict) {
        // No next user on this bay — approve automatically right away!
        const newExtended = (token.extended_minutes || 0) + extraMinutes;
        store.db
          .prepare(
            `UPDATE ev_tokens SET slot_end=?, departure_deadline=?, extended_minutes=?, overstay_minutes=0, penalty_amount=0, updated_at=? WHERE id=?`
          )
          .run(proposedEndIso, proposedEndIso, newExtended, nowIso, token.id);

        const petRes = store.db
          .prepare(
            `INSERT INTO ev_extension_petitions
              (requester_token_code, requester_user_id, station_id, bay_id, extra_minutes, requested_new_end, reason, target_token_code, target_user_id, status, response_note, created_at, resolved_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'auto_approved', 'No conflicting booking on this bay.', ?, ?)`
          )
          .run(token.token_code, user.id, token.station_id, token.assigned_bay!, extraMinutes, proposedEndIso, reason, nowIso, nowIso);

        insertNotification(store, {
          userId: user.id,
          tokenCode: token.token_code,
          type: 'extension_auto_approved',
          severity: 'success',
          title: `Extended by +${extraMinutes} min`,
          message: `No other driver has booked ${token.assigned_bay} after you. Your slot at ${token.station_name} now runs until ${formatShortLocal(proposedEndIso)}.`,
          nowIso,
        });

        return {
          outcome: 'auto_approved' as const,
          token: store.getTokenByIdOrCode(token.token_code)!,
          petition: mapPetitionRow(
            store.db.prepare('SELECT * FROM ev_extension_petitions WHERE id=?').get(Number(petRes.lastInsertRowid))
          ),
        };
      }

      // Check for existing pending petition for the same requester token
      const existing = store.db
        .prepare("SELECT * FROM ev_extension_petitions WHERE requester_token_code=? AND status='pending' LIMIT 1")
        .get(token.token_code);
      if (existing) {
        return {
          outcome: 'already_pending' as const,
          petition: mapPetitionRow(existing),
        };
      }

      // Create pending petition sent straight to the next user booked on this bay
      const petRes = store.db
        .prepare(
          `INSERT INTO ev_extension_petitions
            (requester_token_code, requester_user_id, station_id, bay_id, extra_minutes, requested_new_end, reason, target_token_code, target_user_id, status, response_note, created_at, resolved_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', '', ?, NULL)`
        )
        .run(
          token.token_code,
          user.id,
          token.station_id,
          token.assigned_bay!,
          extraMinutes,
          proposedEndIso,
          reason,
          conflict.token_code,
          conflict.user_id,
          nowIso
        );
      const petitionId = Number(petRes.lastInsertRowid);
      const petition = mapPetitionRow(
        store.db.prepare('SELECT * FROM ev_extension_petitions WHERE id=?').get(petitionId)
      );

      insertNotification(store, {
        userId: conflict.user_id,
        tokenCode: conflict.token_code,
        type: 'extension_requested',
        severity: 'warning',
        title: `Extension request on ${token.assigned_bay}`,
        message: `The driver currently booked on ${token.assigned_bay} asked for +${extraMinutes} min${reason ? ` ("${reason}")` : ''}. Accept to shift your slot to start at ${formatShortLocal(proposedEndIso)}, or decline to keep your time.`,
        actionPetitionId: petitionId,
        nowIso,
      });

      insertNotification(store, {
        userId: user.id,
        tokenCode: token.token_code,
        type: 'info',
        severity: 'info',
        title: `Extension sent to next driver`,
        message: `We asked the next driver booked on ${token.assigned_bay} for +${extraMinutes} min. Until they accept, please plan to finish by ${formatShortLocal(token.slot_end)}.`,
        nowIso,
      });

      return {
        outcome: 'pending_approval' as const,
        petition,
        next_user_id: conflict.user_id,
        target_slot: {
          bay_id: conflict.assigned_bay,
          slot_start: conflict.slot_start,
          slot_end: conflict.slot_end,
        },
      };
    });

    if (result.outcome === 'already_pending') {
      return res.status(409).json({
        message: 'You already have a pending extension request awaiting the next driver.',
        petition: result.petition,
      });
    }

    broadcastUpdate('queue_updated', { station_id: token.station_id, action: 'extension' });
    broadcastUpdate('notification_updated', { user_id: user.id });
    if (result.outcome === 'pending_approval' && result.next_user_id) {
      broadcastUpdate('notification_updated', { user_id: result.next_user_id });
    }

    res.status(result.outcome === 'auto_approved' ? 200 : 202).json(result);
  });

  app.post('/api/extensions/:petitionId/respond', (req, res) => {
    const user = requireAuth(req, res);
    if (!user) return;
    const petitionId = Number(req.params.petitionId);
    if (!Number.isInteger(petitionId)) {
      return res.status(400).json({ message: 'Invalid petition ID.' });
    }
    const decision = String(req.body?.decision || '').toLowerCase();
    if (decision !== 'accept' && decision !== 'decline') {
      return res.status(422).json({ message: 'Decision must be "accept" or "decline".' });
    }
    const note = String(req.body?.note || '').trim().slice(0, 180);

    const store = getStore();
    const outcome = store.transaction(() => {
      const row = store.db.prepare('SELECT * FROM ev_extension_petitions WHERE id=?').get(petitionId);
      if (!row) return { error: 'Extension request not found.', statusCode: 404 as const };
      const petition = mapPetitionRow(row);
      if (petition.target_user_id !== user.id) {
        return { error: 'Only the next booked driver can respond to this request.', statusCode: 403 as const };
      }
      if (petition.status !== 'pending') {
        return { error: `This request has already been ${petition.status}.`, statusCode: 409 as const };
      }

      const nowIso = new Date().toISOString();
      const requesterToken = store.getTokenByIdOrCode(petition.requester_token_code);
      const targetToken = petition.target_token_code
        ? store.getTokenByIdOrCode(petition.target_token_code)
        : undefined;

      if (decision === 'decline' || !requesterToken || !targetToken || !targetToken.slot_start || !targetToken.slot_end) {
        store.db
          .prepare("UPDATE ev_extension_petitions SET status='declined', response_note=?, resolved_at=? WHERE id=?")
          .run(note || 'Declined by next driver.', nowIso, petitionId);

        if (requesterToken) {
          insertNotification(store, {
            userId: requesterToken.user_id,
            tokenCode: requesterToken.token_code,
            type: 'extension_declined',
            severity: 'danger',
            title: `Extension declined — remove vehicle`,
            message: `The next driver kept their slot on ${petition.bay_id}. Please remove your vehicle by ${formatShortLocal(requesterToken.slot_end)} to avoid late penalties.`,
            nowIso,
          });
        }
        return {
          status: 'declined' as const,
          requester_user_id: petition.requester_user_id,
          station_id: petition.station_id,
          petition: mapPetitionRow(store.db.prepare('SELECT * FROM ev_extension_petitions WHERE id=?').get(petitionId)),
        };
      }

      // Accept: shift next driver forward while keeping their full duration
      const targetStartMs = Date.parse(targetToken.slot_start);
      const targetEndMs = Date.parse(targetToken.slot_end);
      const targetDurationMs = Math.max(15 * 60_000, targetEndMs - targetStartMs);
      const newReqEndMs = Date.parse(petition.requested_new_end);
      const newTargetStartMs = Math.max(targetStartMs, newReqEndMs);
      const newTargetEndMs = newTargetStartMs + targetDurationMs;

      // Ensure shifted target slot does not collide with a 3rd driver
      const stationActive = store.getActiveTokensForStation(petition.station_id);
      const thirdConflict = stationActive.find((t) => {
        if (t.id === requesterToken.id || t.id === targetToken.id) return false;
        if (t.assigned_bay !== petition.bay_id || !t.slot_start || !t.slot_end) return false;
        return isTimeRangeOverlapping(Date.parse(t.slot_start), Date.parse(t.slot_end), newTargetStartMs, newTargetEndMs);
      });
      if (thirdConflict) {
        return {
          error: `Shifting your slot would overlap another booking on ${petition.bay_id}. Please decline so schedules stay clear.`,
          statusCode: 409 as const,
        };
      }

      const newReqEndIso = new Date(newReqEndMs).toISOString();
      const newTargetStartIso = new Date(newTargetStartMs).toISOString();
      const newTargetEndIso = new Date(newTargetEndMs).toISOString();

      store.db
        .prepare(
          `UPDATE ev_tokens SET slot_end=?, departure_deadline=?, extended_minutes=?, overstay_minutes=0, penalty_amount=0, updated_at=? WHERE id=?`
        )
        .run(
          newReqEndIso,
          newReqEndIso,
          (requesterToken.extended_minutes || 0) + petition.extra_minutes,
          nowIso,
          requesterToken.id
        );

      store.db
        .prepare(
          `UPDATE ev_tokens SET slot_start=?, slot_end=?, departure_deadline=?, updated_at=? WHERE id=?`
        )
        .run(newTargetStartIso, newTargetEndIso, newTargetEndIso, nowIso, targetToken.id);

      store.db
        .prepare("UPDATE ev_extension_petitions SET status='accepted', response_note=?, resolved_at=? WHERE id=?")
        .run(note || 'Accepted by next driver.', nowIso, petitionId);

      insertNotification(store, {
        userId: requesterToken.user_id,
        tokenCode: requesterToken.token_code,
        type: 'extension_approved',
        severity: 'success',
        title: `Extension approved (+${petition.extra_minutes} min)`,
        message: `The next driver agreed! Your slot on ${petition.bay_id} now runs until ${formatShortLocal(newReqEndIso)}.`,
        nowIso,
      });
      insertNotification(store, {
        userId: user.id,
        tokenCode: targetToken.token_code,
        type: 'info',
        severity: 'success',
        title: `Your slot shifted smoothly`,
        message: `Thanks for helping out! Your booking on ${petition.bay_id} now runs ${formatShortLocal(newTargetStartIso)}–${formatShortLocal(newTargetEndIso)}.`,
        nowIso,
      });

      return {
        status: 'accepted' as const,
        requester_user_id: petition.requester_user_id,
        station_id: petition.station_id,
        petition: mapPetitionRow(store.db.prepare('SELECT * FROM ev_extension_petitions WHERE id=?').get(petitionId)),
        requester_token: store.getTokenByIdOrCode(requesterToken.token_code),
        target_token: store.getTokenByIdOrCode(targetToken.token_code),
      };
    });

    if ('error' in outcome) {
      return res.status(outcome.statusCode ?? 400).json({ message: outcome.error });
    }

    broadcastUpdate('queue_updated', { station_id: outcome.station_id, action: 'extension_' + outcome.status });
    broadcastUpdate('notification_updated', { user_id: user.id });
    broadcastUpdate('notification_updated', { user_id: outcome.requester_user_id });

    res.json(outcome);
  });

  // -------------------- Skip-Day Rewards, Habits, Temp Preferences & Evaluation --------------------

  app.post('/api/skip-day', (req, res) => {
    const user = requireAuth(req, res);
    if (!user) return;
    const store = getStore();
    const todayKey = new Date().toISOString().slice(0, 10);
    const dedupeKey = `skip_day:${user.id}:${todayKey}`;
    const existing = store.db.prepare('SELECT id FROM ev_bonus_ledger WHERE dedupe_key=?').get(dedupeKey);
    if (existing) {
      return res.status(409).json({
        message: 'Skip-day reward has already been claimed for today. Come back tomorrow to earn more bonus points.',
      });
    }
    const stationId = String(req.body?.station_id || '');
    const station = stationId ? store.getStation(stationId) : store.listStations()[0];
    const activeAtStation = station ? store.getActiveTokensForStation(station.id) : [];
    const activeLoadKw = activeAtStation
      .filter((t) => t.status === 'charging')
      .reduce((s, t) => s + t.allocated_kw, 0);
    const utilPct = station && station.grid_capacity_kw > 0 ? Math.round((activeLoadKw / station.grid_capacity_kw) * 100) : 40;
    const deferredKwh = Number(req.body?.deferred_kwh ?? 20) || 20;
    const reward = estimateSkipDayReward({
      stationUtilizationPct: utilPct,
      deferredKwh,
      tariffPerKwh: station?.tariff_per_kwh ?? 12,
    });
    const nowIso = new Date().toISOString();
    const ledgerHash = buildPrivacySafeAuditHash('SKIP_DAY_REWARD', {
      day: todayKey,
      station_id: station?.id ?? 'network',
      bonus_points: reward.bonusPoints,
      grid_savings_inr: reward.estimatedGridSavingsInr,
      ts: nowIso,
    });

    store.transaction(() => {
      store.db
        .prepare('UPDATE ev_users SET bonus_points = bonus_points + ? WHERE id=?')
        .run(reward.bonusPoints, user.id);
      store.db
        .prepare(
          `INSERT INTO ev_bonus_ledger (user_id, delta_points, kind, reason, dedupe_key, token_code, ledger_hash, created_at)
           VALUES (?, ?, 'skip_day', ?, ?, NULL, ?, ?)`
        )
        .run(user.id, reward.bonusPoints, reward.reason, dedupeKey, ledgerHash, nowIso);
    });

    res.status(201).json({
      awarded_points: reward.bonusPoints,
      estimated_grid_savings_inr: reward.estimatedGridSavingsInr,
      bonus_points: store.getUserBonusPoints(user.id),
      reason: reward.reason,
      ledger_hash: ledgerHash,
    });
  });

  app.get('/api/profile/habits', (req, res) => {
    const user = requireAuth(req, res);
    if (!user) return;
    const store = getStore();
    const habit = store.getUserHabit(user.id) || computeLearnedHabitsFromTokens(
      user.id,
      store.getTokensByUser(user.id).filter((t) => t.status === 'completed')
    );
    const tempPreferences = store.listActiveTempPreferences(user.id);
    const pendingPrompts = store.listPendingHabitPrompts(user.id);
    const bonusPoints = store.getUserBonusPoints(user.id);
    const bonusLedger = store.listBonusLedger(user.id, 15);
    res.json({
      habit,
      temp_preferences: tempPreferences,
      pending_prompts: pendingPrompts,
      bonus_points: bonusPoints,
      bonus_ledger: bonusLedger,
      max_redeem_per_booking: MAX_BONUS_REDEEM_PER_BOOKING,
    });
  });

  app.put('/api/profile/habits', (req, res) => {
    const user = requireAuth(req, res);
    if (!user) return;
    const store = getStore();
    const body = req.body || {};
    const existing = store.getUserHabit(user.id);
    const next = {
      user_id: user.id,
      usual_charge_hour:
        body.usual_charge_hour !== undefined && body.usual_charge_hour !== null
          ? clamp(Math.round(Number(body.usual_charge_hour)), 0, 23)
          : existing?.usual_charge_hour ?? null,
      usual_departure_hour:
        body.usual_departure_hour !== undefined && body.usual_departure_hour !== null
          ? clamp(Math.round(Number(body.usual_departure_hour)), 0, 23)
          : existing?.usual_departure_hour ?? null,
      avg_kwh_per_km:
        body.avg_kwh_per_km !== undefined
          ? clamp(Number(body.avg_kwh_per_km), 0.08, 0.45)
          : existing?.avg_kwh_per_km ?? 0.16,
      avg_trip_km:
        body.avg_trip_km !== undefined
          ? clamp(Number(body.avg_trip_km), 0, 1500)
          : existing?.avg_trip_km ?? 0,
      avg_target_soc:
        body.avg_target_soc !== undefined
          ? clamp(Math.round(Number(body.avg_target_soc)), 20, 100)
          : existing?.avg_target_soc ?? 100,
      sample_count: Math.max(1, existing?.sample_count ?? 1),
      confirmed_notes: typeof body.confirmed_notes === 'string' ? body.confirmed_notes.slice(0, 200) : existing?.confirmed_notes ?? '',
      updated_at: new Date().toISOString(),
    };
    store.upsertUserHabit(next);
    res.json({ habit: next });
  });

  app.post('/api/profile/temp-preferences', (req, res) => {
    const user = requireAuth(req, res);
    if (!user) return;
    const store = getStore();
    const body = req.body || {};
    const label = String(body.label || 'Temporary preference').trim().slice(0, 80);
    const expiresAtMs = Date.parse(String(body.expires_at || ''));
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
      return res.status(422).json({ message: 'Select an end date in the future for temporary preferences.' });
    }
    const targetSoc =
      body.target_soc_pct !== undefined && body.target_soc_pct !== '' ? clamp(Number(body.target_soc_pct), 20, 100) : null;
    const minSoc =
      body.min_soc_pct !== undefined && body.min_soc_pct !== '' ? clamp(Number(body.min_soc_pct), 10, 95) : null;
    const startH =
      body.preferred_start_hour !== undefined && body.preferred_start_hour !== ''
        ? clamp(Math.round(Number(body.preferred_start_hour)), 0, 23)
        : null;
    const endH =
      body.preferred_end_hour !== undefined && body.preferred_end_hour !== ''
        ? clamp(Math.round(Number(body.preferred_end_hour)), 0, 23)
        : null;
    const nowIso = new Date().toISOString();
    store.db
      .prepare(
        `INSERT INTO ev_temp_preferences (user_id, label, target_soc_pct, min_soc_pct, preferred_start_hour, preferred_end_hour, expires_at, active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`
      )
      .run(user.id, label, targetSoc, minSoc, startH, endH, new Date(expiresAtMs).toISOString(), nowIso);
    res.status(201).json({ temp_preferences: store.listActiveTempPreferences(user.id) });
  });

  app.delete('/api/profile/temp-preferences/:id', (req, res) => {
    const user = requireAuth(req, res);
    if (!user) return;
    const store = getStore();
    store.db
      .prepare('UPDATE ev_temp_preferences SET active=0 WHERE id=? AND user_id=?')
      .run(Number(req.params.id), user.id);
    res.json({ temp_preferences: store.listActiveTempPreferences(user.id) });
  });

  app.post('/api/profile/habit-prompts/:id/respond', (req, res) => {
    const user = requireAuth(req, res);
    if (!user) return;
    const store = getStore();
    const promptId = Number(req.params.id);
    const decision = String(req.body?.decision || '');
    if (decision !== 'accept' && decision !== 'discard') {
      return res.status(422).json({ message: "Decision must be 'accept' or 'discard'." });
    }
    const prompt = store.db
      .prepare("SELECT * FROM ev_habit_change_prompts WHERE id=? AND user_id=? AND status='pending'")
      .get(promptId, user.id);
    if (!prompt) return res.status(404).json({ message: 'Pending habit prompt not found or expired.' });

    if (decision === 'accept') {
      const proposed = JSON.parse(String(prompt.proposed_json || '{}'));
      const existing = store.getUserHabit(user.id) || computeLearnedHabitsFromTokens(user.id, []);
      store.upsertUserHabit({
        ...existing,
        usual_charge_hour:
          proposed.usual_charge_hour !== undefined ? Number(proposed.usual_charge_hour) : existing.usual_charge_hour,
        usual_departure_hour:
          proposed.usual_departure_hour !== undefined ? Number(proposed.usual_departure_hour) : existing.usual_departure_hour,
        avg_trip_km: proposed.avg_trip_km !== undefined ? Number(proposed.avg_trip_km) : existing.avg_trip_km,
        updated_at: new Date().toISOString(),
      });
      store.db.prepare("UPDATE ev_habit_change_prompts SET status='accepted' WHERE id=?").run(promptId);
    } else {
      store.db.prepare("UPDATE ev_habit_change_prompts SET status='discarded' WHERE id=?").run(promptId);
    }

    res.json({
      status: decision === 'accept' ? 'accepted' : 'discarded',
      habit: store.getUserHabit(user.id),
      pending_prompts: store.listPendingHabitPrompts(user.id),
    });
  });

  app.get('/api/stats/evaluation', (_req, res) => {
    const store = getStore();
    const stations = store.listStations();
    const tokens = store.getAllTokens(500);
    const evaluation = evaluateSchedulerBaselines(stations, tokens);
    res.json({
      ...evaluation,
      pending_count: tokens.filter((t) => t.status === 'booking_pending').length,
      confirmed_active_count: tokens.filter((t) => CONFIRMED_ACTIVE_STATUSES.includes(t.status)).length,
      generated_at: new Date().toISOString(),
    });
  });
}
