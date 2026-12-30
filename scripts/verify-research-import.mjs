import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { openAsBlob } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const directory = await mkdtemp(join(tmpdir(), 'fedgrid-research-'));
const ledger = join(directory, 'ledger.json');
let server;
let base;
async function start() {
  server = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
    env: { ...process.env, PORT: '0', HOST: '127.0.0.1', NODE_ENV: 'production', LEDGER_PATH: ledger, FEDGRID_DB_PATH: ledger + '.sqlite' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const timeout = setTimeout(() => server.kill(), 15000);
  try {
    for await (const chunk of server.stdout) {
      const match = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/);
      if (match) { base = match[0]; return; }
    }
    throw new Error('Research test server did not start');
  } finally { clearTimeout(timeout); }
}
async function stop() {
  if (!server || server.exitCode !== null) return;
  const exit = once(server, 'exit');
  server.kill();
  await exit;
}

async function request(route, options = {}, expected = 200) {
  const res = await fetch(base + '/api' + route, options);
  const result = await res.json();
  assert.equal(res.status, expected, JSON.stringify(result).slice(0, 300));
  return result;
}
async function fileRequest(action, file, filename, selection, expected) {
  const form = new FormData();
  form.append('file', await openAsBlob(file), filename);
  if (selection) form.append('selection', JSON.stringify(selection));
  return request('/dataset/' + action, { method: 'POST', body: form }, expected);
}
function assertCity(result, source, sites, rows) {
  assert.equal(result.kind, 'research_energy');
  assert.equal(result.research.source, source);
  assert.equal(result.environment.nodes.length, sites);
  assert.equal(result.environment.total_rows, rows);
  assert.equal(result.environment.forecast_ready_sites, sites);
  assert.equal(result.environment.data_provenance.research_import.source, source);
}

try {
  // Repackage complete, unchanged rows from the locally retained research prefix.
  // This archive is a test container, not the complete historical UCI release.
  const prepare = spawnSync('python', ['-c', `
import pathlib, struct, sys, zipfile, zlib
p = pathlib.Path(sys.argv[1])
raw = pathlib.Path('data/research/uci-prefix.zip').read_bytes()
n, x = struct.unpack_from('<HH', raw, 26)
rows = zlib.decompressobj(-15).decompress(raw[30+n+x:]).splitlines()
data = b'\\n'.join(rows[:2881]) + b'\\n'
(p / 'LD2011_2014.txt').write_bytes(data)
with zipfile.ZipFile(p / 'valid.zip', 'w', zipfile.ZIP_DEFLATED) as z:
    z.writestr('LD2011_2014.txt', data)
good = bytearray((p / 'valid.zip').read_bytes())
# Change the declared CRC in both headers so integrity must be checked against the stream.
central = good.rfind(b'PK\\x01\\x02')
good[14] ^= 1
good[central+16] ^= 1
(p / 'bad-crc.zip').write_bytes(good)
with zipfile.ZipFile(p / 'unsafe.zip', 'w', zipfile.ZIP_DEFLATED) as z:
    z.writestr('../LD2011_2014.txt', data[:2048])
`, directory], { encoding: 'utf8' });
  assert.equal(prepare.status, 0, prepare.stderr);
  await start();

  const opsd = 'data/research/opsd.csv';
  const inspectOpsd = await fileRequest('inspect', opsd, 'household_data_60min_singleindex.csv');
  assert.equal(inspectOpsd.needs_mapping, false);
  assert.equal(inspectOpsd.forecast_ready_sites, 10);
  const original = await fileRequest('upload', opsd, 'household_data_60min_singleindex.csv');
  assertCity(original, 'Open Power System Data — Household Data', 10, 7200);
  assert.ok(Math.abs(Object.values(original.environment.playback_frames[0].loads).reduce((sum, value) => sum + value, 0) - 80.532) < 1e-9);
  const round = await request('/fl/round', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(round.global_mae, 2.5431);
  const selected = await fileRequest('inspect', opsd, 'household_data_60min_singleindex.csv',
    { start: '2016-06-01', end: '2016-06-02', site_limit: 1, site_ids: ['DE_KN_residential1'] });
  assert.equal(selected.site_count, 1);
  assert.equal(selected.row_count, 48);
  console.log('PASS original OPSD upload, grid-import deltas, site/date selection and expected training result');

  const resetFile = join(directory, 'resets.csv');
  await writeFile(resetFile, [
    'utc_timestamp,DE_KN_residential1_grid_import',
    '2020-01-01T00:00:00Z,100',
    '2020-01-01T01:00:00Z,102',
    '2020-01-01T02:00:00Z,1',
    '2020-01-01T03:00:00Z,4',
    '2020-01-01T04:00:00Z,',
    '2020-01-01T05:00:00Z,6',
    '2020-01-01T06:00:00Z,9',
  ].join('\n'));
  const reset = await fileRequest('inspect', resetFile, 'resets.csv');
  assert.equal(reset.row_count, 3);
  assert.equal(reset.invalid_count, 1);
  assert.equal(reset.missing_count, 2);
  assert.match(reset.warnings.join(' '), /meter resets/);
  console.log('PASS OPSD resets and missing readings are excluded without bridging gaps');

  const partial = await fileRequest('upload', 'data/research/uci-prefix.zip', 'uci.zip', undefined, 422);
  assert.match(partial.message, /Incomplete or invalid ZIP/);
  const bad = await fileRequest('inspect', join(directory, 'bad-crc.zip'), 'bad-crc.zip', undefined, 422);
  assert.match(bad.message, /CRC-32/);
  const unsafe = await fileRequest('inspect', join(directory, 'unsafe.zip'), 'unsafe.zip', undefined, 422);
  assert.match(unsafe.message, /Unsafe ZIP/);
  assert.equal((await request('/environment')).dataset_id, original.environment.dataset_id);
  const uciSelected = await fileRequest('inspect', join(directory, 'LD2011_2014.txt'), 'LD2011_2014.txt',
    { start: '2011-01-02', end: '2011-01-03', site_limit: 1, site_ids: ['MT_124'] });
  assert.equal(uciSelected.row_count, 48);
  assert.equal(uciSelected.site_count, 1);

  const text = await fileRequest('upload', join(directory, 'LD2011_2014.txt'), 'LD2011_2014.txt');
  assertCity(text, 'UCI Electricity Load Diagrams', 10, 7200);
  assert.ok(Math.abs(Object.values(text.environment.playback_frames[0].loads).reduce((sum, value) => sum + value, 0) - 5353.785) < 1e-8);
  assert.ok(text.environment.nodes.every((node) => node.node_type === 'generic'));
  await request('/fl/model', {}, 404);
  const zip = await fileRequest('upload', join(directory, 'valid.zip'), 'valid.zip');
  assertCity(zip, 'UCI Electricity Load Diagrams', 10, 7200);
  assert.deepEqual(zip.environment.playback_frames, text.environment.playback_frames);
  assert.notEqual(zip.environment.dataset_id, original.environment.dataset_id);
  console.log('PASS original UCI TXT rows, complete test ZIP, incomplete ZIP, corrupt CRC and unsafe ZIP path');

  const acn = await fileRequest('upload', 'data/research/acn-download.bin', 'caltech-acn.json');
  assert.equal(acn.kind, 'charging_sessions');
  assert.equal(acn.row_count, 168);
  assert.equal(acn.station_count, 39);
  assert.equal(acn.measured_sample_count, 0);
  assert.equal((await request('/environment')).dataset_id, zip.environment.dataset_id);
  const measured = new FormData();
  measured.append('file', new Blob([JSON.stringify({ _items: [{
    sessionID: 'fixture', siteID: 'site', stationID: 'evse', spaceID: 'bay',
    connectionTime: 'Wed, 01 Jan 2020 01:00:00 GMT', disconnectTime: 'Wed, 01 Jan 2020 03:00:00 GMT',
    doneChargingTime: 'Wed, 01 Jan 2020 02:00:00 GMT', kWhDelivered: 4.5,
    chargingCurrent: { timestamps: ['Wed, 01 Jan 2020 01:02:00 GMT'], current: [20] },
  }] })]), 'measured.json');
  const measuredImport = await request('/dataset/upload', { method: 'POST', body: measured });
  await stop();
  await start();
  const saved = await request('/dataset/charging-imports/' + acn.import_id);
  assert.equal(saved.sessions.length, 168);
  const series = await request('/dataset/charging-imports/' + measuredImport.import_id);
  assert.deepEqual(series.sessions[0].measured_current, [{ timestamp: '2020-01-01T01:02:00.000Z', amperes: 20 }]);
  assert.equal((await request('/environment')).dataset_id, zip.environment.dataset_id);
  assert.equal((await request('/ledger/verify')).valid, true);
  const history = await request('/ledger/chain');
  assert.ok(history.blocks.some((block) => block.type === 'MODEL_UPDATE' && block.payload.dataset_id === original.environment.dataset_id));
  console.log('PASS real ACN sessions, measured-current fixture, restart persistence and archived OPSD ledger isolation');

  if (process.argv[2]) {
    const complete = await fileRequest('upload', process.argv[2], 'electricityloaddiagrams20112014.zip');
    assertCity(complete, 'UCI Electricity Load Diagrams', 10, 7200);
    assert.deepEqual(complete.environment.playback_frames, text.environment.playback_frames);
    console.log('PASS complete official UCI ZIP');
  }
} finally {
  await stop();
  await rm(directory, { recursive: true, force: true });
}

