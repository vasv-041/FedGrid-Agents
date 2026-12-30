import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dir = await mkdtemp(join(tmpdir(), 'fedgrid-real-app-'));
const ledger = join(dir, 'ledger.json');
const dbPath = join(dir, 'fedgrid.sqlite');

let server;
let base;

async function start() {
  server = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
    env: {
      ...process.env,
      PORT: '0',
      HOST: '127.0.0.1',
      NODE_ENV: 'production',
      LEDGER_PATH: ledger,
      FEDGRID_DB_PATH: dbPath,
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const timer = setTimeout(() => server.kill(), 15000);
  try {
    for await (const chunk of server.stdout) {
      const m = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/);
      if (m) {
        base = m[0];
        return;
      }
    }
    throw new Error('Server did not start');
  } finally {
    clearTimeout(timer);
  }
}

async function stop() {
  if (!server || server.exitCode !== null) return;
  const done = once(server, 'exit');
  server.kill();
  await done;
}

async function api(route, { method = 'GET', token = '', body } = {}, expected = 200) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${base}/api${route}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  assert.equal(res.status, expected, `${method} ${route} expected ${expected}, got ${res.status}: ${JSON.stringify(data)}`);
  return data;
}

try {
  await start();

  // 1. Pre-seeded stations across all 4 categories
  const { stations } = await api('/stations');
  assert.equal(stations.length, 4);
  const categories = new Set(stations.map((s) => s.category));
  for (const cat of ['apartment', 'mall', 'office', 'public_hub']) {
    assert.ok(categories.has(cat), `Missing category ${cat}`);
  }
  const aptStation = stations.find((s) => s.category === 'apartment');
  console.log('PASS pre-seeded apartment, mall, office, and public hub stations');

  // 2. Register two users & verify auth rules
  const u1 = await api('/auth/register', {
    method: 'POST',
    body: { name: 'Asha Rao', email: 'asha@example.com', password: 'password123', phone: '9999900001' },
  }, 201);
  assert.ok(u1.token);
  assert.equal(u1.user.email, 'asha@example.com');
  assert.equal(u1.user.password_hash, undefined);

  await api('/auth/register', {
    method: 'POST',
    body: { name: 'Dup', email: 'asha@example.com', password: 'password123' },
  }, 409);
  await api('/auth/login', {
    method: 'POST',
    body: { email: 'asha@example.com', password: 'wrongpassword' },
  }, 401);
  const u2 = await api('/auth/register', {
    method: 'POST',
    body: { name: 'Vikram Dev', email: 'vikram@example.com', password: 'password456' },
  }, 201);
  console.log('PASS account registration, scrypt password check, duplicate rejection');

  // 3. Vehicle management + ownership enforcement
  const { vehicles: u1Vehicles } = await api('/profile/vehicles', {
    method: 'POST',
    token: u1.token,
    body: {
      label: 'Tata Nexon EV',
      plate_number: 'KA-01-EV-9012',
      connector_type: 'CCS2',
      battery_capacity_kwh: 40,
      max_accept_kw: 30,
      default_target_soc: 100,
      default_min_soc: 45,
    },
  }, 201);
  assert.equal(u1Vehicles.length, 1);
  assert.equal(u1Vehicles[0].is_primary, true);
  await api(`/profile/vehicles/${u1Vehicles[0].id}`, { method: 'DELETE', token: u2.token }, 404);
  console.log('PASS vehicle CRUD and ownership check');

  // 4. Multi-user token booking & priority ranking
  const inTwoHours = new Date(Date.now() + 2 * 3600_000).toISOString();
  const inFortyMin = new Date(Date.now() + 40 * 60_000).toISOString();

  const regularTok = await api('/tokens', {
    method: 'POST',
    token: u1.token,
    body: {
      station_id: aptStation.id,
      vehicle_id: u1Vehicles[0].id,
      current_soc_pct: 60,
      min_required_soc_pct: 40,
      target_soc_pct: 100,
      situation: 'regular',
      user_priority: 'low',
      departure_deadline: inTwoHours,
    },
  }, 201);
  assert.match(regularTok.token.token_code, /^FG-APT-\d{4}$/);
  assert.equal(regularTok.token.energy_needed_kwh, 16);

  const urgentTok = await api('/tokens', {
    method: 'POST',
    token: u2.token,
    body: {
      station_id: aptStation.id,
      vehicle_label: 'MG ZS EV',
      plate_number: 'KA-05-EV-7777',
      connector_type: 'CCS2',
      battery_capacity_kwh: 50,
      max_accept_kw: 50,
      current_soc_pct: 18,
      min_required_soc_pct: 50,
      target_soc_pct: 100,
      situation: 'medical',
      user_priority: 'critical',
      trip_distance_km: 180,
      departure_deadline: inFortyMin,
    },
  }, 201);
  assert.ok(urgentTok.token.priority_score > regularTok.token.priority_score);
  assert.equal(urgentTok.token.queue_position, 1);
  assert.ok(urgentTok.token.min_charge_warning, 'Expected min-charge deadline warning for tight medical window');
  console.log('PASS need-based priority ordering, energy formula, and min-charge warning');

  // 5. Public queue anonymization
  const pubQueue = await api(`/stations/${aptStation.id}/queue`);
  const maskedRegular = pubQueue.queue.find((t) => t.token_code === regularTok.token.token_code);
  assert.equal(maskedRegular.user_id, undefined);
  assert.equal(maskedRegular.plate_number, '•••• 9012');

  // Owner sees full plate
  const ownQueue = await api(`/stations/${aptStation.id}/queue`, { token: u1.token });
  const unmaskedRegular = ownQueue.queue.find((t) => t.token_code === regularTok.token.token_code);
  assert.equal(unmaskedRegular.plate_number, 'KA-01-EV-9012');
  assert.equal(unmaskedRegular.is_mine, true);
  console.log('PASS queue anonymization for public viewers vs full view for owners');

  // 6. Ownership check on token mutation & lifecycle completion + receipt hash
  await api(`/tokens/${urgentTok.token.token_code}/cancel`, { method: 'POST', token: u1.token }, 403);
  await api(`/tokens/${urgentTok.token.token_code}/checkin`, { method: 'POST', token: u2.token });
  await api(`/tokens/${urgentTok.token.token_code}/start`, { method: 'POST', token: u2.token });
  const completed = await api(`/tokens/${urgentTok.token.token_code}/complete`, {
    method: 'POST',
    token: u2.token,
    body: { delivered_kwh: 24.5 },
  });
  assert.equal(completed.token.status, 'completed');
  assert.equal(completed.token.completed_kwh, 24.5);
  assert.ok(completed.token.ledger_hash && completed.token.ledger_hash.length === 64);

  // Regular token automatically re-packed to #1
  const afterComplete = await api(`/tokens/${regularTok.token.token_code}`, { token: u1.token });
  assert.equal(afterComplete.token.queue_position, 1);
  console.log('PASS ownership enforcement, lifecycle transitions, SHA-256 receipt, and automatic queue rebalance');

  // 7. Stats overview reflects real SQLite data
  const stats = await api('/stats/overview', { token: u2.token });
  assert.equal(stats.summary.total_tokens, 2);
  assert.equal(stats.summary.completed_sessions, 1);
  assert.equal(stats.summary.total_energy_delivered_kwh, 24.5);
  assert.equal(stats.personal.completed_sessions, 1);
  assert.equal(stats.personal.energy_charged_kwh, 24.5);
  console.log('PASS aggregate and personal statistics');

  // 8. Persistence across restart
  await stop();
  await start();
  const persistedStats = await api('/stats/overview');
  assert.equal(persistedStats.summary.total_tokens, 2);
  assert.equal(persistedStats.summary.total_energy_delivered_kwh, 24.5);
  const persistedTok = await api(`/tokens/${urgentTok.token.token_code}`);
  assert.equal(persistedTok.token.status, 'completed');
  console.log('PASS SQLite persistence across server restart');

  // 9. Strict per-bay time-slot exclusivity (exact, partial, adjacent, different bay, different station, race)
  const mallStation = stations.find((s) => s.category === 'mall');
  const officeStation = stations.find((s) => s.category === 'office');
  const baseMs = Math.ceil((Date.now() + 60 * 60_000) / 60_000) * 60_000;
  const isoAt = (offsetMin) => new Date(baseMs + offsetMin * 60_000).toISOString();

  // Place A (mall), Bay 01, 4:00 - 5:00
  const slotPayload = (stationId, bayId, startMin, endMin, plate = 'KA-02-EV-1001') => ({
    station_id: stationId,
    assigned_bay: bayId,
    slot_start: isoAt(startMin),
    slot_end: isoAt(endMin),
    vehicle_label: 'Hyundai Ioniq 5',
    plate_number: plate,
    connector_type: 'CCS2',
    battery_capacity_kwh: 72,
    max_accept_kw: 50,
    current_soc_pct: 30,
    min_required_soc_pct: 50,
    target_soc_pct: 80,
    situation: 'regular',
    user_priority: 'normal',
  });

  const bookedA1 = await api('/tokens', {
    method: 'POST',
    token: u1.token,
    body: slotPayload(mallStation.id, 'Bay 01', 0, 60, 'KA-02-EV-1001'),
  }, 201);
  assert.equal(bookedA1.token.slot_locked, 1);
  assert.equal(bookedA1.token.assigned_bay, 'Bay 01');
  assert.equal(bookedA1.token.slot_start, isoAt(0));
  assert.equal(bookedA1.token.slot_end, isoAt(60));

  // Exact same window on Place A, Bay 01 -> 409 Conflict
  const exactConflict = await api('/tokens', {
    method: 'POST',
    token: u2.token,
    body: slotPayload(mallStation.id, 'Bay 01', 0, 60, 'KA-02-EV-2002'),
  }, 409);
  assert.ok(exactConflict.conflict);
  assert.equal(exactConflict.conflict.bay_id, 'Bay 01');

  // Partial overlap (4:45 - 5:45) on Place A, Bay 01 -> 409 Conflict
  const partialConflict = await api('/tokens', {
    method: 'POST',
    token: u2.token,
    body: slotPayload(mallStation.id, 'Bay 01', 45, 105, 'KA-02-EV-2003'),
  }, 409);
  assert.ok(partialConflict.conflict);
  assert.equal(partialConflict.conflict.bay_id, 'Bay 01');

  // Back-to-back adjacent window (5:00 - 6:00) on Place A, Bay 01 -> 201 Created
  const adjacentOk = await api('/tokens', {
    method: 'POST',
    token: u2.token,
    body: slotPayload(mallStation.id, 'Bay 01', 60, 120, 'KA-02-EV-2004'),
  }, 201);
  assert.equal(adjacentOk.token.assigned_bay, 'Bay 01');
  assert.equal(adjacentOk.token.slot_locked, 1);

  // Same window (4:00 - 5:00) on Place A, Bay 02 (different bay) -> 201 Created
  const diffBayOk = await api('/tokens', {
    method: 'POST',
    token: u2.token,
    body: slotPayload(mallStation.id, 'Bay 02', 0, 60, 'KA-02-EV-2005'),
  }, 201);
  assert.equal(diffBayOk.token.assigned_bay, 'Bay 02');

  // Same window (4:00 - 5:00) on Place B (office), Bay 01 (different station) -> 201 Created
  const diffStationOk = await api('/tokens', {
    method: 'POST',
    token: u2.token,
    body: slotPayload(officeStation.id, 'Bay 01', 0, 60, 'KA-02-EV-2006'),
  }, 201);
  assert.equal(diffStationOk.token.station_id, officeStation.id);
  assert.equal(diffStationOk.token.assigned_bay, 'Bay 01');

  // Availability endpoint reports Bay 01 unavailable with conflict, Bay 03 available
  const availQuery = new URLSearchParams({ start: isoAt(0), end: isoAt(60) }).toString();
  const avail = await api(`/stations/${mallStation.id}/availability?${availQuery}`);
  const bay01 = avail.bays.find((b) => b.bay_id === 'Bay 01');
  const bay03 = avail.bays.find((b) => b.bay_id === 'Bay 03');
  assert.equal(bay01.available, false);
  assert.ok(bay01.conflict);
  assert.equal(bay03.available, true);
  assert.equal(bay03.conflict, null);

  // Cancelling first booking frees Place A, Bay 01, 4:00 - 5:00 immediately
  await api(`/tokens/${bookedA1.token.token_code}/cancel`, { method: 'POST', token: u1.token });
  const rebookedA1 = await api('/tokens', {
    method: 'POST',
    token: u2.token,
    body: slotPayload(mallStation.id, 'Bay 01', 0, 60, 'KA-02-EV-2007'),
  }, 201);
  assert.equal(rebookedA1.token.assigned_bay, 'Bay 01');

  // Concurrent race test: two simultaneous requests for Bay 04, [3h, 4h]
  const racePayload = slotPayload(mallStation.id, 'Bay 04', 120, 180, 'KA-02-EV-3001');
  const [r1, r2] = await Promise.all([
    fetch(`${base}/api/tokens`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${u1.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(racePayload),
    }),
    fetch(`${base}/api/tokens`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${u2.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...racePayload, plate_number: 'KA-02-EV-3002' }),
    }),
  ]);
  const statuses = [r1.status, r2.status].sort();
  assert.deepEqual(statuses, [201, 409], `Expected strictly [201, 409] for concurrent booking race, got ${statuses}`);
  console.log('PASS strict per-bay slot exclusivity (exact, partial, adjacent, cross-bay, cross-station, availability, cancel release, concurrent race)');

  // 10. Reminders, user preferences, overstay penalties & extension petitions
  const updatedProf = await api('/profile', {
    method: 'PUT',
    token: u1.token,
    body: { notify_before_start_min: 15, notify_before_end_min: 10 },
  });
  assert.equal(updatedProf.user.notify_before_start_min, 15);
  assert.equal(updatedProf.user.notify_before_end_min, 10);
  await api('/profile', {
    method: 'PUT',
    token: u1.token,
    body: { notify_before_start_min: 7 },
  }, 422);

  // Create a booking on Bay 05 at mallStation (no next user -> test auto-approve & reminders)
  const nhHub = stations.find((s) => s.category === 'public_hub');
  const bay05Tok = await api('/tokens', {
    method: 'POST',
    token: u1.token,
    body: slotPayload(nhHub.id, 'Bay 05', 0, 60, 'KA-03-EV-5005'),
  }, 201);

  // Simulate upcoming start in 10 min (inside u1's 15-min preference) directly on temp DB
  const testDb = new DatabaseSync(dbPath);
  try {
    const startIn10 = new Date(Date.now() + 10 * 60_000).toISOString();
    const endIn70 = new Date(Date.now() + 70 * 60_000).toISOString();
    testDb.prepare("UPDATE ev_tokens SET slot_start=?, slot_end=?, status='scheduled' WHERE token_code=?")
      .run(startIn10, endIn70, bay05Tok.token.token_code);
  } finally {
    testDb.close();
  }
  const n1 = await api('/notifications', { token: u1.token });
  assert.ok(n1.notifications.some((n) => n.type === 'booking_confirmed'), 'Expected booking confirmed notification');
  assert.ok(n1.notifications.some((n) => n.type === 'start_reminder'), 'Expected before-start reminder');

  // Simulate charging with 8 min remaining (inside u1's 10-min end preference)
  const testDb2 = new DatabaseSync(dbPath);
  try {
    const startPast = new Date(Date.now() - 52 * 60_000).toISOString();
    const endIn8 = new Date(Date.now() + 8 * 60_000).toISOString();
    testDb2.prepare("UPDATE ev_tokens SET slot_start=?, slot_end=?, status='charging' WHERE token_code=?")
      .run(startPast, endIn8, bay05Tok.token.token_code);
  } finally {
    testDb2.close();
  }
  const n2 = await api('/notifications', { token: u1.token });
  assert.ok(n2.notifications.some((n) => n.type === 'end_reminder'), 'Expected before-end charging reminder');

  // Simulate 12 min overstay (past 5-min grace -> ₹25 + 7*5 = ₹60 penalty)
  const testDb3 = new DatabaseSync(dbPath);
  try {
    const startPast = new Date(Date.now() - 72 * 60_000).toISOString();
    const endPast12 = new Date(Date.now() - 12 * 60_000).toISOString();
    testDb3.prepare("UPDATE ev_tokens SET slot_start=?, slot_end=?, status='charging' WHERE token_code=?")
      .run(startPast, endPast12, bay05Tok.token.token_code);
  } finally {
    testDb3.close();
  }
  const n3 = await api('/notifications', { token: u1.token });
  assert.ok(n3.notifications.some((n) => n.type === 'time_finished'), 'Expected time finished alert');
  assert.ok(n3.notifications.some((n) => n.type === 'overstay_penalty'), 'Expected overstay penalty alert');
  const bay05Timer = n3.active_timers.find((t) => t.token_code === bay05Tok.token.token_code);
  assert.ok(bay05Timer.penalty_amount >= 55, `Expected penalty >= 55 INR, got ${bay05Timer.penalty_amount}`);

  // Auto-approve extension when NO next user is booked on Bay 05
  const autoExt = await api(`/tokens/${bay05Tok.token.token_code}/extend`, {
    method: 'POST',
    token: u1.token,
    body: { extra_minutes: 30, reason: 'Waiting for 90%' },
  }, 200);
  assert.equal(autoExt.outcome, 'auto_approved');
  assert.equal(autoExt.token.penalty_amount, 0);
  assert.equal(autoExt.token.extended_minutes, 30);

  // Peer extension petition when a next user IS booked back-to-back on Bay 06
  const leadTok = await api('/tokens', {
    method: 'POST',
    token: u1.token,
    body: slotPayload(nhHub.id, 'Bay 06', 180, 240, 'KA-03-EV-6001'),
  }, 201);
  const nextTok = await api('/tokens', {
    method: 'POST',
    token: u2.token,
    body: slotPayload(nhHub.id, 'Bay 06', 240, 300, 'KA-03-EV-6002'),
  }, 201);

  const pendingPet1 = await api(`/tokens/${leadTok.token.token_code}/extend`, {
    method: 'POST',
    token: u1.token,
    body: { extra_minutes: 15, reason: 'Running 10 min behind' },
  }, 202);
  assert.equal(pendingPet1.outcome, 'pending_approval');

  // Requester cannot approve their own petition
  await api(`/extensions/${pendingPet1.petition.id}/respond`, {
    method: 'POST',
    token: u1.token,
    body: { decision: 'accept' },
  }, 403);

  // Next driver sees the incoming petition and declines
  const u2Notifs = await api('/notifications', { token: u2.token });
  assert.ok(u2Notifs.incoming_petitions.some((p) => p.id === pendingPet1.petition.id));
  await api(`/extensions/${pendingPet1.petition.id}/respond`, {
    method: 'POST',
    token: u2.token,
    body: { decision: 'decline', note: 'Have a meeting' },
  });
  const u1AfterDecline = await api('/notifications', { token: u1.token });
  assert.ok(u1AfterDecline.notifications.some((n) => n.type === 'extension_declined'));

  // Fresh petition -> Next driver accepts -> both slots shift cleanly without overlap
  const pendingPet2 = await api(`/tokens/${leadTok.token.token_code}/extend`, {
    method: 'POST',
    token: u1.token,
    body: { extra_minutes: 20, reason: 'Need quick extra 20m' },
  }, 202);
  const accepted = await api(`/extensions/${pendingPet2.petition.id}/respond`, {
    method: 'POST',
    token: u2.token,
    body: { decision: 'accept' },
  });
  assert.equal(accepted.status, 'accepted');
  assert.equal(accepted.requester_token.extended_minutes, 20);
  assert.equal(accepted.target_token.slot_start, accepted.requester_token.slot_end);
  assert.ok(Date.parse(accepted.target_token.slot_start) > Date.parse(nextTok.token.slot_start));

  // Mark all read
  await api('/notifications/read-all', { method: 'POST', token: u1.token });
  const u1Cleared = await api('/notifications', { token: u1.token });
  assert.equal(u1Cleared.unread_count, 0);
  console.log('PASS reminders, custom preferences, time-finished alerts, overstay penalties, auto-extend, and peer petition accept/decline');
} finally {
  await stop();
  await rm(dir, { recursive: true, force: true });
}
