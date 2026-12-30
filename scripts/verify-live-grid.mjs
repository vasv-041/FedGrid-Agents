import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { buildCityParcels } from '../src/scene/cityLayout.js';
import { applyCoordinationSchedule, createInitialSimulationState, stepEvSimulation } from '../src/scene/evSimulationEngine.js';

import { aggregateFedAvg } from '../src/fedAvg.ts';

assert.deepEqual(aggregateFedAvg([{ w: [1, 5], b: 2, samples: 1 }, { w: [5, 1], b: 6, samples: 3 }]), { weights: [4, 2], bias: 5 });
assert.throws(() => aggregateFedAvg([{ w: [1], b: 0, samples: 0 }]));
console.log('PASS numeric sample-weighted FedAvg');

const directory = await mkdtemp(join(tmpdir(), 'fedgrid-check-'));
const ledgerPath = join(directory, 'chain.json');
let server;
let base;
async function start() {
  server = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
    env: { ...process.env, PORT: '0', HOST: '127.0.0.1', NODE_ENV: 'production', LEDGER_PATH: ledgerPath, FEDGRID_DB_PATH: ledgerPath + '.sqlite' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Server startup timed out')), 15000);
    server.stdout.on('data', (chunk) => {
      const match = /running on (http:\/\/127\.0\.0\.1:\d+)/.exec(String(chunk));
      if (match && !match[1].endsWith(':0')) {
        base = match[1];
        clearTimeout(timeout);
        resolve();
      }
    });
    server.once('error', (err) => { clearTimeout(timeout); reject(err); });
    server.once('exit', (code) => { clearTimeout(timeout); reject(new Error(`Server exited ${code}`)); });
  });
}

async function stop() {
  if (!server || server.exitCode !== null) return;
  const done = new Promise((resolve) => server.once('exit', resolve));
  server.kill();
  await done;
}

async function request(path, { body, method = 'GET', status = 200 } = {}) {
  const multipart = body instanceof FormData;
  const response = await fetch(base + '/api' + path, {
    method,
    headers: body && !multipart ? { 'Content-Type': 'application/json' } : {},
    body: multipart ? body : body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  assert.equal(response.status, status, JSON.stringify(data).slice(0, 450));
  return data;
}

async function upload(contents, status = 200, name = 'variant.csv') {
  const body = new FormData();
  body.append('file', new Blob([contents], { type: 'text/csv' }), name);
  return request('/dataset/upload', { method: 'POST', body, status });
}

try {
  await start();
  const sample = await readFile('fedgrid-agents/sample-data/sample_energy.csv', 'utf8');
  const { environment: initial } = await upload(sample, 200, 'sample_energy.csv');
  assert.equal(initial.nodes.length, 7);
  const first = await request('/fl/round', { method: 'POST', body: {} });
  assert.ok(Number.isFinite(first.global_mae) && Number.isFinite(first.global_rmse));
  const multi = await request('/fl/run', { method: 'POST', body: { rounds: 2 } });
  assert.equal(multi.latest_round.round_number, first.round_number + 2);
  assert.ok(multi.baselines);
  const model = await request('/fl/model');
  assert.ok(model.weights.some((weight) => weight !== 0));

  const nodeId = initial.nodes[0].id;
  const negotiate = () => request('/negotiate', { method: 'POST', body: { target_hour: 18, prefer_gemini: false } });
  const prior = await negotiate();
  const original = prior.bids.find((bid) => bid.node_id === nodeId);
  const updatedPolicy = original.policy === 'battery_preserving' ? 'cost_first' : 'battery_preserving';
  await request(`/nodes/${encodeURIComponent(nodeId)}/policy`, { method: 'PUT', body: { policy: updatedPolicy } });
  const adjusted = await negotiate();
  const revised = adjusted.bids.find((bid) => bid.node_id === nodeId);
  assert.equal(revised.policy, updatedPolicy);
  assert.notDeepEqual({ ...original, policy: undefined }, { ...revised, policy: undefined });
  assert.equal(adjusted.validation.passed, true);
  for (const [slot, load] of Object.entries(adjusted.coordinator_decision.slot_totals_kwh)) {
    assert.ok(load <= adjusted.coordinator_decision.slot_limits_kwh[slot]);
  }
  const dispatch = createInitialSimulationState();
  applyCoordinationSchedule(dispatch, adjusted);
  assert.equal(dispatch.coordinationDirective.id, adjusted.id);
  const unscheduledHour = Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, '0')}:00`)
    .find((slot) => !(slot in adjusted.coordinator_decision.slot_totals_kwh));
  assert.ok(unscheduledHour);
  stepEvSimulation(dispatch, 0.1, { timestampLabel: unscheduledHour, gridCapacityKw: 200, buildingLoadKw: 50 });
  assert.ok(dispatch.vehicles.every((vehicle) => !vehicle.chargingPowerKw));
  console.log('PASS sample upload, one and multiple FL rounds, finite held-out metrics, policy-sensitive bids, slot limits');

  const header = 'node_id,timestamp,kwh,node_type,x,z';
  await upload(header + '\n"unterminated', 400);
  await upload(header + '\nInvalid,2025-01-01T00:00:00Z,-3,office,0,0', 422);
  await upload(header + '\nInvalid,2025-02-30T00:00:00Z,3,office,0,0', 422);
  const types = ['apartment', 'apartment', 'apartment', 'office', 'office', 'mall', 'charging_station', 'charging_station'];
  const rows = types.map((type, i) => `SITE-${i},2025-01-01T00:00:00Z,${i + 1},${type},0,0`);
  const replacement = (await upload([header, ...rows, rows[0]].join('\n'))).environment;
  assert.equal(replacement.nodes.length, 8);
  assert.equal(replacement.validation.dropped_rows, 1);
  assert.notEqual(replacement.dataset_id, initial.dataset_id);
  assert.equal((await request('/fl/metrics')).rounds.length, 0);
  assert.deepEqual(await request('/negotiations'), []);
  await request('/ledger/charging-event', { method: 'POST', status: 409, body: { dataset_id: initial.dataset_id } });
  const parcels = buildCityParcels(replacement.nodes);
  assert.deepEqual(parcels, buildCityParcels([...replacement.nodes].reverse()));
  assert.equal(new Set(parcels.map(({ parcel }) => `${parcel.x},${parcel.z}`)).size, 8);
  const expanded = buildCityParcels(Array.from({ length: 42 }, (_, id) => ({ id: String(id), node_type: 'office' })));
  assert.equal(new Set(expanded.map(({ parcel }) => `${parcel.x},${parcel.z}`)).size, 42);
  console.log('PASS malformed and invalid uploads, duplicate validation, eight-site replacement, cleared model and schedules, deterministic distinct parcels at scale');

  const sim = createInitialSimulationState();
  const events = [];
  const priorSoc = new Map();
  let sawQueue = false;
  let sawRisingBattery = false;
  for (let step = 0; step < 4500; step++) {
    stepEvSimulation(sim, 0.1, {
      speedMultiplier: 2, gridCapacityKw: 180, buildingLoadKw: 65, timestampLabel: '12:00',
      dominantPolicy: 'green_first', scenarioMode: 'simulated_ev', onEvent: (event) => events.push(event),
    });
    const occupied = sim.chargers.map((charger) => charger.activeVehicleId).filter(Boolean);
    assert.equal(new Set(occupied).size, occupied.length);
    const powerKw = sim.vehicles.reduce((total, vehicle) => total + (vehicle.chargingPowerKw || 0), 0);
    assert.ok(powerKw <= 115.01);
    for (const vehicle of sim.vehicles) {
      if (vehicle.state === 'QUEUED') sawQueue = true;
      if (vehicle.deliveredKwh > (priorSoc.get(vehicle.id)?.energy ?? Infinity)) {
        assert.ok(vehicle.socPct >= priorSoc.get(vehicle.id).soc);
        sawRisingBattery ||= vehicle.socPct > priorSoc.get(vehicle.id).soc;
      }
      priorSoc.set(vehicle.id, { energy: vehicle.deliveredKwh, soc: vehicle.socPct });
    }
    if (sawQueue && sawRisingBattery && events.some(({ type }) => type === 'CHARGING_SESSION_COMPLETED')) break;
  }
  const completed = events.find(({ type }) => type === 'CHARGING_SESSION_COMPLETED');
  assert.ok(sawQueue && sawRisingBattery && completed);
  const recorded = await request('/ledger/charging-event', {
    method: 'POST',
    body: { dataset_id: replacement.dataset_id, vehicle_id: completed.vehicleId, charger_id: completed.chargerId, delivered_kwh: completed.deliveredKwh },
  });
  assert.equal(recorded.block.payload.dataset_id, replacement.dataset_id);
  assert.equal((await request('/ledger/verify')).valid, true);
  const chain = await request('/ledger/chain');
  assert.ok(chain.blocks.some((block) => block.type === 'MODEL_UPDATE' && block.payload.dataset_id === initial.dataset_id));
  assert.ok(chain.blocks.some((block) => block.type === 'NEGOTIATION_DECISION'));
  await stop();
  await delay(100);
  await start();
  assert.equal((await request('/ledger/chain')).length, chain.length);
  assert.equal((await request('/ledger/verify')).valid, true);
  assert.equal((await request('/environment')).dataset_id, replacement.dataset_id);
  for (const file of process.argv.slice(2)) {
    const name = basename(file);
    const csv = await readFile(file, 'utf8');
    const { environment: experiment } = await upload(csv, 200, name);
    const benchmarkSites = { 'citylearn-residential.csv': 5, 'citylearn-commercial.csv': 6 };
    const expectedSites = benchmarkSites[name] ?? 10;
    assert.equal(experiment.nodes.length, expectedSites);
    assert.equal(experiment.total_rows, 720 * expectedSites);
    assert.equal(experiment.forecast_ready_sites, expectedSites);
    assert.equal(buildCityParcels(experiment.nodes).length, expectedSites);
    assert.deepEqual(await request('/negotiations'), []);
    assert.equal((await request('/fl/metrics')).rounds.length, 0);
    const { latest_round: round, baselines } = await request('/fl/run', { method: 'POST', body: { rounds: 3 } });
    assert.equal(round.participants.length, expectedSites);
    assert.ok(Number.isFinite(round.global_mae) && Number.isFinite(round.global_rmse));
    assert.ok(Number.isFinite(baselines.persistence_mae) && Number.isFinite(baselines.persistence_rmse));
    if (benchmarkSites[name]) {
      const origin = experiment.playback_frames[576].timestamp;
      const timestamp = experiment.playback_frames[577].timestamp;
      const slot = timestamp.slice(11, 16);
      const body = { target_hour: Number(slot.slice(0, 2)), prefer_gemini: false };
      const historical = await request('/negotiate', { method: 'POST', body });
      const planned = await request('/negotiate', { method: 'POST', body: { ...body, sim_context: { forecast_origin: origin } } });
      const { demand_forecast: forecast, slot_limits_kwh: limits, slot_totals_kwh: totals } = planned.coordinator_decision;
      assert.equal(forecast.timestamp, timestamp);
      assert.equal(Object.keys(forecast.predicted_site_kwh).length, expectedSites);
      assert.ok(totals[slot] <= limits[slot] + 1e-9);
      assert.ok(limits[slot] + forecast.predicted_demand_kw <= experiment.grid_capacity_kw + 1e-9);
      assert.notEqual(limits[slot], historical.coordinator_decision.slot_limits_kwh[slot]);
      const forecastRun = createInitialSimulationState(timestamp);
      applyCoordinationSchedule(forecastRun, planned);
      assert.equal(forecastRun.coordinationDirective.slotTotalsKwh[slot], totals[slot]);
      console.log(JSON.stringify({ dataset: name, forecast_kw: forecast.predicted_demand_kw, target: timestamp,
        historical_limit_kw: historical.coordinator_decision.slot_limits_kwh[slot], forecast_limit_kw: limits[slot],
        approved_kw: totals[slot] ?? 0 }));
    }
    const policySite = experiment.nodes[0].id;
    await request(`/nodes/${encodeURIComponent(policySite)}/policy`, { method: 'PUT', body: { policy: 'battery_preserving' } });
    const decision = await negotiate();
    assert.equal(decision.validation.passed, true);
    assert.equal(decision.dataset_id, experiment.dataset_id);

    const activeSlot = Object.entries(decision.coordinator_decision.slot_totals_kwh)
      .sort(([, a], [, b]) => b - a)[0]?.[0];
    assert.ok(activeSlot);
    const observed = experiment.playback_frames.find((frame) => frame.timestamp.slice(11, 16) === activeSlot);
    assert.ok(observed);
    const observedLoad = Object.values(observed.loads).reduce((total, kwh) => total + kwh, 0);
    const run = createInitialSimulationState(observed.timestamp);
    applyCoordinationSchedule(run, decision);
    const visited = new Map();
    let transaction;
    for (let tick = 0; tick < 4500 && !transaction; tick++) {
      stepEvSimulation(run, 0.1, {
        speedMultiplier: 2, gridCapacityKw: experiment.grid_capacity_kw, buildingLoadKw: observedLoad,
        timestampLabel: activeSlot, scenarioMode: 'simulated_ev',
        onEvent: (event) => { if (event.type === 'CHARGING_SESSION_COMPLETED') transaction = event; },
      });
      for (const vehicle of run.vehicles) {
        if (!visited.has(vehicle.id)) visited.set(vehicle.id, new Set());
        visited.get(vehicle.id).add(vehicle.state);
      }
      assert.ok(run.vehicles.reduce((total, vehicle) => total + vehicle.chargingPowerKw, 0)
        <= Math.min(experiment.grid_capacity_kw - observedLoad, decision.coordinator_decision.slot_totals_kwh[activeSlot]) + 0.1);
    }
    assert.ok(transaction);
    assert.ok(visited.get(transaction.vehicleId)?.has('CHARGING'));
    for (let tick = 0; tick < 1500 && run.vehicles.some(({ id }) => id === transaction.vehicleId); tick++) {
      stepEvSimulation(run, 0.05, {
        speedMultiplier: 2, gridCapacityKw: experiment.grid_capacity_kw, buildingLoadKw: observedLoad,
        timestampLabel: activeSlot, scenarioMode: 'simulated_ev',
      });
      const vehicle = run.vehicles.find(({ id }) => id === transaction.vehicleId);
      if (vehicle) visited.get(vehicle.id).add(vehicle.state);
    }
    assert.ok(visited.get(transaction.vehicleId).has('DEPARTING'));
    assert.ok(!run.vehicles.some(({ id }) => id === transaction.vehicleId));
    const transactionBody = {
      dataset_id: experiment.dataset_id, vehicle_id: transaction.vehicleId, charger_id: transaction.chargerId,
      bay_id: transaction.bayId, delivered_kwh: transaction.deliveredKwh, power_kw: transaction.powerKw,
      event_type: 'CHARGING_SESSION_COMPLETED', simulated_timestamp: observed.timestamp,
      station_id: 'SYNTHETIC-PLAZA', session_id: experiment.dataset_id + ':' + transaction.vehicleId,
      negotiation_id: decision.id,
    };
    const ledgerRecord = await request('/ledger/charging-event', { method: 'POST', body: transactionBody });
    assert.equal(ledgerRecord.block.payload.dataset_id, experiment.dataset_id);
    assert.equal(ledgerRecord.block.payload.negotiation_id, decision.id);
    const retry = await request('/ledger/charging-event', { method: 'POST', body: transactionBody });
    assert.equal(retry.duplicate, true);
    assert.equal(retry.block.hash, ledgerRecord.block.hash);

    const savedModel = await request('/fl/model');
    await stop();
    await start();
    assert.equal((await request('/environment')).dataset_id, experiment.dataset_id);
    assert.deepEqual(await request('/fl/model'), savedModel);
    assert.equal((await request('/negotiations'))[0].id, decision.id);
    assert.equal((await request('/environment/nodes/' + encodeURIComponent(policySite))).node.policy, 'battery_preserving');

    const { environment: duplicate } = await upload(csv, 200, name);
    assert.notEqual(duplicate.dataset_id, experiment.dataset_id);
    assert.equal(duplicate.data_provenance.upload_sha256, experiment.data_provenance.upload_sha256);
    assert.equal((await request('/fl/metrics')).rounds.length, 0);
    const db = new DatabaseSync(ledgerPath + '.sqlite', { readOnly: true });
    try {
      assert.equal(db.prepare('SELECT count(DISTINCT site_id) AS n FROM observations WHERE dataset_id=?').get(experiment.dataset_id).n, expectedSites);
      assert.equal(db.prepare('SELECT count(*) AS n FROM fl_rounds WHERE dataset_id=?').get(experiment.dataset_id).n, 3);
      assert.equal(db.prepare('SELECT count(*) AS n FROM local_model_updates WHERE dataset_id=? AND training_samples=559').get(experiment.dataset_id).n, 3 * expectedSites);
      assert.equal(db.prepare('SELECT count(*) AS n FROM global_models WHERE dataset_id=?').get(experiment.dataset_id).n, 3);
      assert.equal(db.prepare('SELECT policy FROM policies WHERE dataset_id=? AND site_id=?').get(experiment.dataset_id, policySite).policy, 'battery_preserving');
      assert.equal(db.prepare('SELECT id FROM negotiations WHERE dataset_id=? AND id=?').get(experiment.dataset_id, decision.id).id, decision.id);
    } finally { db.close(); }
    await request('/datasets/' + experiment.dataset_id + '/activate', { method: 'POST' });
    assert.deepEqual(await request('/fl/model'), savedModel);
    assert.equal((await request('/environment')).dataset_id, experiment.dataset_id);
    await request('/datasets/' + duplicate.dataset_id + '/activate', { method: 'POST' });

    await stop();
    await start();
    assert.equal((await request('/environment')).dataset_id, duplicate.dataset_id);
    assert.equal((await request('/ledger/verify')).valid, true);
    console.log(JSON.stringify({ dataset: name, rows: experiment.total_rows, sites: experiment.nodes.length,
      mae: round.global_mae, rmse: round.global_rmse, baselines, schedule_kwh: decision.coordinator_decision.total_allocated_kwh,
      synthetic_charge_kwh: ledgerRecord.block.payload.delivered_kwh, lifecycle: [...visited.get(transaction.vehicleId)] }));
  }
  await request('/ledger/admin/tamper/1', { method: 'POST' });
  assert.equal((await request('/ledger/verify')).valid, false);
  console.log('PASS EV queue, charger exclusivity, power ceiling, battery gain, completed transaction, ledger persistence and tamper detection');
} finally {
  await stop();
  await rm(directory, { recursive: true, force: true });
}
