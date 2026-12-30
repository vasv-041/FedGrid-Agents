import assert from 'node:assert/strict';
import { CHARGING_BAYS, buildCityParcels, cityHalfWidth } from '../src/scene/cityLayout.js';
import { createInitialSimulationState, applyCoordinationSchedule, stepEvSimulation } from '../src/scene/evSimulationEngine.js';
import { historicalLayout, replayBayAt, measuredCurrentAt } from '../src/scene/historicalCharging.js';

for (const count of [1, 5, 10, 20, 39, 128]) {
  const nodes = Array.from({ length: count }, (_, i) => ({ id: `site-${i}`, node_type: 'generic' }));
  const placed = buildCityParcels(nodes);
  assert.equal(placed.length, count);
  const width = cityHalfWidth(placed);
  for (const [i, { parcel }] of placed.entries()) {
    assert.ok(Math.abs(parcel.x) + 5 <= width);
    assert.ok(placed.slice(i + 1).every(({ parcel: other }) => Math.hypot(parcel.x - other.x, parcel.z - other.z) >= 8));
  }
}
console.log('PASS 1, 5, 10, 20, 39 and 128 site layouts, parcel spacing and framing bounds');

const connected = Date.UTC(2020, 0, 1, 1);
const disconnected = connected + 3_600_000;
const historical = historicalLayout(Array.from({ length: 39 }, (_, i) => ({
  session_id: String(i), site_id: 'caltech', station_id: `station-${i}`, space_id: `bay-${i}`,
  connected_at: new Date(connected).toISOString(), disconnected_at: new Date(disconnected).toISOString(), delivered_kwh: 9.5,
  measured_current: [{ timestamp: new Date(connected + 60_000).toISOString(), amperes: 12.4 }],
})));
assert.equal(historical.bays.length, 39);
assert.equal(new Set(historical.bays.map(({ x, z }) => `${x},${z}`)).size, 39);
const sampleBay = historical.bays[0];
assert.equal(replayBayAt(sampleBay, connected - 60_000).status, 'Arrival visualization');
assert.equal(replayBayAt(sampleBay, connected).status, 'Connected');
assert.equal(measuredCurrentAt(replayBayAt(sampleBay, connected + 60_000).session, connected + 60_000).amperes, 12.4);
assert.equal(replayBayAt(sampleBay, disconnected).status, 'Departure visualization');
assert.equal(replayBayAt(sampleBay, disconnected + 120_000), null);
console.log('PASS 39 historical stations, source clock, arrival/departure and measured current lookup');

const state = createInitialSimulationState('2016-06-01T00:00:00Z', { bays: [{ ...CHARGING_BAYS[0], ratedKw: 20 }] });
const events = [];
const tick = (timestamp, duration) => {
  for (let i = 0; i < duration; i++) {
    stepEvSimulation(state, 0.05, { requireAuthorization: true, timestamp, timestampLabel: timestamp.slice(11, 16),
      speedMultiplier: 8, gridCapacityKw: 100, buildingLoadKw: 95, onEvent: (event) => events.push(event) });
    assert.ok(state.chargers[0].currentPowerKw <= 5 + 1e-9);
    assert.ok(state.vehicles.filter(({ assignedBayId, state: phase }) => assignedBayId === CHARGING_BAYS[0].bayId && phase !== 'DEPARTING').length <= 1);
  }
};
tick('2016-06-01T00:00:00Z', 420);
assert.ok(events.some(({ type }) => type === 'VEHICLE_ARRIVED'));
assert.ok(state.vehicles.some(({ state: phase }) => phase === 'QUEUED'));
assert.ok(!events.some(({ type }) => type === 'CHARGING_SESSION_STARTED'));
applyCoordinationSchedule(state, { id: 'verified-test-plan', validation: { passed: true },
  coordinator_decision: { slot_totals_kwh: { '02:00': 3 } }, schedule: [] });
tick('2016-06-01T01:00:00Z', 420);
assert.ok(!events.some(({ type }) => type === 'CHARGING_SESSION_STARTED'));
tick('2016-06-01T02:00:00Z', 800);
assert.ok(events.some(({ type }) => type === 'VEHICLE_PARKED'));
assert.ok(events.some(({ type }) => type === 'CHARGING_SESSION_STARTED'));
assert.ok(Math.abs(state.slotEnergy.get('2016-06-01T02') - 3) < 1e-8);
tick('2016-06-01T02:00:00Z', 800);
assert.ok(Math.abs(state.slotEnergy.get('2016-06-01T02') - 3) < 1e-8);
assert.ok(!events.some(({ type }) => type === 'CHARGING_SESSION_COMPLETED'));
console.log('PASS configured bay, authorization, parking, grid capacity and non-replenishing hourly allocation');
