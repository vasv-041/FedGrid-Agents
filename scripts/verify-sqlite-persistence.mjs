import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const directory = await mkdtemp(join(tmpdir(), 'fedgrid-sqlite-test-'));
const dbPath = join(directory, 'test.sqlite');
let server;
let base;
async function start() {
  server = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
    env: { ...process.env, PORT: '0', HOST: '127.0.0.1', NODE_ENV: 'production',
      FEDGRID_DB_PATH: dbPath, LEDGER_PATH: join(directory, 'legacy.json') },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const timeout = setTimeout(() => server.kill(), 15000);
  try {
    for await (const chunk of server.stdout) {
      const match = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/);
      if (match) { base = match[0]; return; }
    }
    throw new Error('Server did not start');
  } finally { clearTimeout(timeout); }
}
async function stop() {
  if (!server || server.exitCode !== null) return;
  const exit = once(server, 'exit');
  server.kill();
  await exit;
}
async function request(path, method = 'GET', body, expected = 200) {
  const form = body instanceof FormData;
  const response = await fetch(base + '/api' + path, {
    method, headers: body && !form ? { 'Content-Type': 'application/json' } : {},
    body: form ? body : body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  assert.equal(response.status, expected, JSON.stringify(data));
  return data;
}
function sql(work) {
  const db = new DatabaseSync(dbPath);
  try { return work(db); } finally { db.close(); }
}

try {
  await start();
  const before = await request('/environment');
  const file = await readFile('data/research/opsd-grid-import.csv');
  const form = () => {
    const body = new FormData();
    body.append('file', new Blob([file]), 'opsd.csv');
    return body;
  };

  sql((db) => db.exec(`CREATE TRIGGER fail_observations BEFORE INSERT ON observations
    BEGIN SELECT RAISE(ABORT,'injected observation write failure'); END`));
  const failed = await request('/dataset/upload', 'POST', form(), 400);
  assert.match(failed.message, /injected observation write failure/);
  assert.equal((await request('/environment')).dataset_id, before.dataset_id);
  sql((db) => {
    assert.equal(db.prepare('SELECT count(*) AS n FROM datasets').get().n, 1);
    db.exec('DROP TRIGGER fail_observations');
  });

  const { environment } = await request('/dataset/upload', 'POST', form());
  const id = environment.dataset_id;
  const initialChain = (await request('/ledger/chain')).length;
  sql((db) => db.exec(`CREATE TRIGGER fail_local BEFORE INSERT ON local_model_updates
    BEGIN SELECT RAISE(ABORT,'injected local model failure'); END`));
  const failedRound = await request('/fl/round', 'POST', {}, 400);
  assert.match(failedRound.message, /injected local model failure/);
  assert.equal((await request('/ledger/chain')).length, initialChain);
  assert.equal((await request('/fl/metrics')).rounds.length, 0);
  sql((db) => {
    assert.equal(db.prepare('SELECT count(*) AS n FROM fl_rounds').get().n, 0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM ledger_entries').get().n, initialChain);
    db.exec('DROP TRIGGER fail_local');
  });
  await request('/fl/round', 'POST', {});
  const plan = await request('/negotiate', 'POST', { target_hour: 18, prefer_gemini: false });
  const run = 'a93bafbb-f43b-4847-a4c4-22e7b18880a2';
  const vehicle = (vehicle_id) => ({ dataset_id: id, vehicle_id, run_id: run, session_id: run + ':' + vehicle_id });
  const session = vehicle('EV-FINISH');
  const pending = vehicle('EV-INTERRUPT');
  const advance = async (identity, stage, hour, extra = {}) => request('/charging/session-event', 'POST', {
    ...identity, event_type: stage, simulated_timestamp: '2016-06-01T' + hour + ':00:00Z', ...extra,
  });
  const assigned = { station_id: 'SYNTHETIC-PLAZA', bay_id: 'BAY-01', charger_id: 'CHG-01', rated_kw: 60, negotiation_id: plan.id };
  await advance(session, 'VEHICLE_ARRIVED', '01');
  await advance(session, 'CHARGER_ASSIGNED', '02', assigned);
  await advance(session, 'CHARGING_SESSION_STARTED', '02', assigned);
  await advance(session, 'CHARGING_PROGRESS', '02', { ...assigned, delivered_kwh: 4 });
  const completion = { ...session, ...assigned, simulated_timestamp: '2016-06-01T02:00:00Z', delivered_kwh: 9.5, power_kw: 12 };
  const chainBeforeCompletion = (await request('/ledger/chain')).length;
  sql((db) => db.exec(`CREATE TRIGGER fail_settlement BEFORE INSERT ON energy_transactions
    BEGIN SELECT RAISE(ABORT,'injected settlement failure'); END`));
  const failSettlement = await request('/ledger/charging-event', 'POST', completion, 400);
  assert.match(failSettlement.message, /injected settlement failure/);
  assert.equal((await request('/ledger/chain')).length, chainBeforeCompletion);
  assert.equal((await request('/datasets/' + id + '/charging-sessions'))[0].status, 'charging');
  sql((db) => db.exec('DROP TRIGGER fail_settlement'));

  const transaction = await request('/ledger/charging-event', 'POST', completion);
  await advance(session, 'BAY_RELEASED', '03', assigned);
  await advance(pending, 'VEHICLE_ARRIVED', '03');
  await advance(pending, 'CHARGER_ASSIGNED', '04', assigned);
  await advance(pending, 'CHARGING_SESSION_STARTED', '04', assigned);
  await advance(pending, 'CHARGING_PROGRESS', '04', { ...assigned, delivered_kwh: 3.25 });
  await stop();
  await start();
  const rows = await request('/datasets/' + id + '/charging-sessions');
  const ended = rows.find((row) => row.session_id === session.session_id);
  const interrupted = rows.find((row) => row.session_id === pending.session_id);
  assert.equal(ended.status, 'departed');
  assert.equal(ended.delivered_kwh, 9.5);
  assert.equal(ended.authorized, 1);
  assert.ok(ended.arrived_at && ended.started_at && ended.completed_at && ended.departed_at);
  assert.equal(interrupted.status, 'interrupted');
  assert.equal(interrupted.delivered_kwh, 3.25);
  assert.ok(interrupted.interrupted_at);
  await request('/ledger/charging-event', 'POST', { ...completion, ...pending }, 409);
  const duplicate = await request('/ledger/charging-event', 'POST', completion);
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.block.hash, transaction.block.hash);
  assert.equal((await request('/ledger/chain')).length, chainBeforeCompletion + 1);
  assert.equal((await request('/ledger/verify')).valid, true);
  sql((db) => {
    assert.equal(db.prepare('SELECT count(*) AS n FROM energy_transactions').get().n, 1);
    assert.equal(db.prepare('SELECT rated_kw FROM simulated_bays').get().rated_kw, 60);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  });

  const duplicateUpload = (await request('/dataset/upload', 'POST', form())).environment;
  assert.notEqual(duplicateUpload.dataset_id, id);
  assert.equal(duplicateUpload.data_provenance.upload_sha256, environment.data_provenance.upload_sha256);
  await request('/fl/model', 'GET', undefined, 404);
  assert.deepEqual(await request('/datasets/' + duplicateUpload.dataset_id + '/charging-sessions'), []);
  await request('/datasets/' + id + '/activate', 'POST');
  assert.equal((await request('/fl/model')).round_number, 1);
  assert.equal((await request('/datasets/' + id + '/charging-sessions')).length, 2);
  await request('/ledger/admin/tamper/1', 'POST');
  assert.equal((await request('/ledger/verify')).valid, false);
  console.log('PASS import, model and settlement rollback; restart interruption; duplicate completion, archive isolation and tamper detection');
} finally {
  await stop();
  await rm(directory, { recursive: true, force: true });
}
