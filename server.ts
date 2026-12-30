import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { importError, inspectResearchFile } from './src/researchImport.ts';
import express from 'express';
import multer from 'multer';
import { FedGridStore } from './src/fedGridStore.ts';
import { aggregateFedAvg } from './src/fedAvg.ts';
import { runAdaptiveScheduleCycle } from './src/scene/adaptiveChargingScheduler.js';
import { registerRealAppRoutes } from './src/realAppRoutes.ts';
import { registerMobileRoutes } from './src/mobileRoutes.ts';
import { registerCloudRoutes } from './src/cloudRoutes.ts';
import { GoogleGenAI, Type } from '@google/genai';

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const PRIMARY_SAMPLE_CSV_PATH = path.resolve(
  process.cwd(),
  'public/datasets/sample_energy.csv'
);
const LEGACY_SAMPLE_CSV_PATH = path.resolve(
  process.cwd(),
  'fedgrid-agents/sample-data/sample_energy.csv'
);
const SAMPLE_CSV_PATH = fs.existsSync(PRIMARY_SAMPLE_CSV_PATH)
  ? PRIMARY_SAMPLE_CSV_PATH
  : LEGACY_SAMPLE_CSV_PATH;
const LEDGER_PERSIST_PATH = path.resolve(process.env.LEDGER_PATH || 'data/ledger-chain.json');
const DATASET_DIRECTORY = `${LEDGER_PERSIST_PATH}.datasets`;
const DB_PATH = path.resolve(process.env.FEDGRID_DB_PATH || (process.env.LEDGER_PATH
  ? `${LEDGER_PERSIST_PATH}.sqlite` : 'data/fedgrid.sqlite'));
let store: FedGridStore;

const AUTHORIZED_VALIDATORS = [
  'validator_grid_coordinator',
  'validator_fl_aggregator',
  'validator_audit_node',
  'GENESIS_AUTHORITY',
];

const FORBIDDEN_RAW_FIELDS = new Set([
  'raw_data',
  'raw_kwh',
  'kwh_series',
  'timeseries',
  'rows',
  'consumption_rows',
  'samples',
]);

const VALID_NODE_TYPES = new Set(['apartment', 'office', 'mall', 'charging_station', 'generic']);
const VALID_POLICIES = new Set(['cost_first', 'green_first', 'battery_preserving']);
const NODE_TYPE_ORDER = ['apartment', 'office', 'mall', 'charging_station'];
const FEATURE_NAMES = [
  'prev_kwh_norm',
  'roll3_kwh_norm',
  'sin_hour',
  'cos_hour',
  'is_weekend',
  'apt_x_sin',
  'apt_x_cos',
  'apt_x_wknd',
  'off_x_sin',
  'off_x_cos',
  'off_x_wknd',
  'mall_x_sin',
  'mall_x_cos',
  'mall_x_wknd',
  'chg_x_sin',
  'chg_x_cos',
  'chg_x_wknd',
];

const SITE_DEFAULTS = {
  generic: { chargers: 4, battery: 120, policy: 'cost_first' },
  apartment: { chargers: 4, battery: 120, policy: 'cost_first' },
  office: { chargers: 8, battery: 220, policy: 'green_first' },
  mall: { chargers: 14, battery: 340, policy: 'green_first' },
  charging_station: { chargers: 20, battery: 500, policy: 'battery_preserving' },
};

// In-memory isolated node state & federated / negotiation telemetry
const state = {
  initialized: false,
  datasetName: 'sample_energy.csv',
  datasetId: '',
  datasetValidation: { dropped_rows: 0, missing_site_hours: 0 },
  totalRows: 0,
  gridCapacityKwh: 0,
  peakLoadByHour: new Array<number>(24).fill(0),
  timeRange: { start: '', end: '' },
  dataProvenance: null as any,
  nodes: [] as any[],
  partitions: new Map<string, Array<{ timestamp: string; kwh: number; node_type: string }>>(),
  playbackFrames: [] as Array<{ timestamp: string; loads: Record<string, number> }>,
  trainingRunId: '',
  flRounds: [] as any[],
  flBaselines: null as any,
  globalWeights: new Array(FEATURE_NAMES.length).fill(0),
  globalBias: 0,
  targetScaleKwh: 100,
  negotiations: [] as any[],
  chain: [] as any[],
};

function datasetSnapshot() {
  const { chain: _chain, partitions, ...dataset } = state;
  return { version: 1, ...dataset, partitions: [...partitions] };
}

function restoreDataset(snapshot: ReturnType<typeof datasetSnapshot>) {
  const { version, partitions, ...dataset } = snapshot;
  if (version !== 1 || !Array.isArray(partitions)) throw new Error('Unsupported dataset snapshot');
  Object.assign(state, dataset, { partitions: new Map(partitions) });
}

function persistDataset() {
  if (state.initialized) store.saveDataset(datasetSnapshot());
}

function atomicState<T>(work: () => T): T {
  const before = structuredClone(datasetSnapshot());
  const chain = state.chain;
  try {
    return store.transaction(work);
  } catch (err) {
    restoreDataset(before);
    state.chain = chain;
    throw err;
  }
}

// -------------------- SHA-256 Proof-of-Authority Ledger --------------------

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalize(item));
  }
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = Object.create(null);
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = canonicalize((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

function computeBlockHash(block: {
  index: number;
  timestamp: string;
  type: string;
  payload: Record<string, unknown>;
  previous_hash: string;
  validator_id: string;
}): string {
  const canonical = canonicalize({
    index: block.index,
    timestamp: block.timestamp,
    type: block.type,
    payload: block.payload || {},
    previous_hash: block.previous_hash,
    validator_id: block.validator_id,
  });
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function persistLedger(chain = state.chain) {
  store.transaction(() => store.replaceChain(chain));
}

function createGenesisChain() {
  const genesisBase = {
    index: 0,
    timestamp: new Date().toISOString(),
    type: 'GENESIS',
    payload: {
      network: 'FedGrid Agents PoA Ledger',
      consensus: 'Proof-of-Authority',
      validators: AUTHORIZED_VALIDATORS,
    },
    previous_hash: '0'.repeat(64),
    validator_id: 'GENESIS_AUTHORITY',
  };
  const chain = [
    {
      ...genesisBase,
      hash: computeBlockHash(genesisBase),
    },
  ];
  persistLedger(chain);
  state.chain = chain;
}

function containsRawData(obj: unknown): boolean {
  if (Array.isArray(obj)) {
    return obj.some((item) => containsRawData(item));
  }
  if (obj !== null && typeof obj === 'object') {
    for (const [key, val] of Object.entries(obj as Record<string, unknown>)) {
      if (FORBIDDEN_RAW_FIELDS.has(key.toLowerCase())) {
        return true;
      }
      if (containsRawData(val)) {
        return true;
      }
    }
  }
  return false;
}

function appendBlock(
  type:
    | 'ENERGY_TRANSACTION'
    | 'MODEL_UPDATE'
    | 'NEGOTIATION_DECISION'
    | 'SCHEDULE_APPROVED',
  payload: Record<string, unknown>,
  validatorId: string
) {
  if (!AUTHORIZED_VALIDATORS.includes(validatorId)) {
    const err = new Error(`Validator '${validatorId}' is not authorized by PoA policy.`);
    (err as any).statusCode = 403;
    throw err;
  }
  if (type === 'MODEL_UPDATE' && containsRawData(payload)) {
    const err = new Error(
      'MODEL_UPDATE blocks may only store model_hash and metrics, never raw site consumption data.'
    );
    (err as any).statusCode = 400;
    throw err;
  }

  const prev = state.chain[state.chain.length - 1];
  const candidate = {
    index: prev.index + 1,
    timestamp: new Date().toISOString(),
    type,
    payload: canonicalize({ ...payload, dataset_id: state.datasetId, dataset_name: state.datasetName }) as Record<string, unknown>,
    previous_hash: prev.hash,
    validator_id: validatorId,
  };
  const block = { ...candidate, hash: computeBlockHash(candidate) };
  store.saveBlock(block.index, block);
  state.chain = [...state.chain, block];
  return block;
}

function verifyLedgerChain() {
  if (state.chain.length === 0) {
    return {
      valid: false,
      total_blocks: 0,
      first_invalid_index: 0,
      invalid_indices: [0],
      reason: 'Ledger chain is empty.',
    };
  }
  const invalidIndices: number[] = [];
  let firstReason: string | null = null;
  const zeroHash = '0'.repeat(64);

  for (let i = 0; i < state.chain.length; i += 1) {
    const b = state.chain[i];
    let reason: string | null = null;
    if (b.index !== i) {
      reason = `Block at position ${i} has mismatched index ${b.index}.`;
    } else if (!AUTHORIZED_VALIDATORS.includes(b.validator_id)) {
      reason = `Block #${i} references unauthorized PoA validator '${b.validator_id}'.`;
    } else if (i === 0 && b.previous_hash !== zeroHash) {
      reason = 'Genesis block previous_hash does not match zero sentinel.';
    } else if (i > 0 && state.chain[i - 1].hash !== b.previous_hash) {
      reason = `Block #${i} previous_hash link broken relative to block #${i - 1}.`;
    } else if (computeBlockHash(b) !== b.hash) {
      reason = `Block #${i} SHA-256 hash mismatch (payload or header tampered).`;
    }
    if (reason) {
      invalidIndices.push(i);
      if (!firstReason) firstReason = reason;
    }
  }

  const verifiedAt = new Date().toISOString();
  if (invalidIndices.length === 0) {
    return {
      valid: true,
      total_blocks: state.chain.length,
      first_invalid_index: null,
      invalid_indices: [],
      verified_at: verifiedAt,
      reason: `All ${state.chain.length} block(s) passed SHA-256 linkage and PoA validator verification.`,
    };
  }

  return {
    valid: false,
    total_blocks: state.chain.length,
    first_invalid_index: invalidIndices[0],
    invalid_indices: invalidIndices,
    verified_at: verifiedAt,
    reason: firstReason,
  };
}

// -------------------- CSV Parsing & Environment Builder --------------------

function parseCsvLines(text: string): { headers: string[]; rows: Record<string, string>[] } {
  const lines = text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((l) => l.trim().length > 0);
  if (lines.length < 2) {
    throw new Error('CSV must include a header row and at least one data row.');
  }

  const splitRow = (line: string): string[] => {
    const out: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    if (inQuotes) throw new Error('CSV contains an unterminated quoted field.');
    out.push(cur.trim());
    return out;
  };

  const headers = splitRow(lines[0]).map((h) => h.replace(/^\uFEFF/, ''));
  if (headers.some((header) => !header) || new Set(headers).size !== headers.length) {
    throw new Error('CSV headers must be nonempty and unique.');
  }
  const rows: Record<string, string>[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const vals = splitRow(lines[i]);
    if (vals.length !== headers.length) {
      throw new Error(`CSV record ${i + 1} has ${vals.length} columns, expected ${headers.length}.`);
    }
    const rec: Record<string, string> = Object.create(null);
    headers.forEach((h, idx) => {
      rec[h] = vals[idx] ?? '';
    });
    rows.push(rec);
  }
  return { headers, rows };
}

function suggestColumnMapping(headers: string[]) {
  const lower = new Map(headers.map((h) => [h.toLowerCase(), h]));
  const pick = (candidates: string[], fallback: string) => {
    for (const c of candidates) {
      if (lower.has(c)) return lower.get(c)!;
    }
    return fallback;
  };
  return {
    node_id: pick(['node_id', 'site_id', 'building_id', 'node', 'site'], headers[0] || 'node_id'),
    timestamp: pick(['timestamp', 'time', 'datetime', 'date', 'ts'], headers[0] || 'timestamp'),
    kwh: pick(['kwh', 'load_kwh', 'energy_kwh', 'demand', 'load'], headers[0] || 'kwh'),
    node_type: pick(['node_type', 'site_type', 'type', 'category'], headers[0] || 'node_type'),
    charger_count: pick(['charger_count', 'chargers', 'evse_count'], ''),
    coord_x: pick(['x', 'lon', 'lng', 'longitude'], ''),
    coord_z: pick(['z', 'y', 'lat', 'latitude'], ''),
  };
}

function parseTimestamp(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?$/.exec(value);
  if (!match) return new Date(NaN);
  const [, year, month, day, hour, minute, second = '0', zone = 'Z'] = match;
  const calendarDate = new Date(`${year}-${month}-01T00:00:00Z`);
  calendarDate.setUTCDate(Number(day));
  if (calendarDate.getUTCMonth() + 1 !== Number(month) || Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) {
    return new Date(NaN);
  }
  return new Date(value.replace(' ', 'T') + (match[7] ? '' : zone));
}

function inspectCsvMetadata(headers: string[], rows: Record<string, string>[]) {
  const columnTypes: Record<string, string> = {};
  const missingCounts: Record<string, number> = {};
  const timestamps: string[] = [];
  const siteIds = new Set<string>();
  const lower = new Map(headers.map((h) => [h.toLowerCase(), h]));
  const tsCol = lower.get('timestamp') || lower.get('time') || lower.get('datetime') || '';
  const nodeCol = lower.get('node_id') || lower.get('site_id') || lower.get('building_id') || '';

  for (const h of headers) {
    let missing = 0;
    let numCount = 0;
    let dateCount = 0;
    let nonEmpty = 0;
    for (const r of rows) {
      const val = (r[h] || '').trim();
      if (!val) {
        missing += 1;
        continue;
      }
      nonEmpty += 1;
      if (Number.isFinite(Number(val))) {
        numCount += 1;
      } else if (!Number.isNaN(Date.parse(val))) {
        dateCount += 1;
      }
    }
    missingCounts[h] = missing;
    if (nonEmpty === 0) columnTypes[h] = 'empty';
    else if (numCount === nonEmpty) columnTypes[h] = 'numeric';
    else if (dateCount >= nonEmpty * 0.8) columnTypes[h] = 'timestamp';
    else columnTypes[h] = 'categorical';
  }

  for (const r of rows) {
    if (nodeCol && r[nodeCol]) siteIds.add(r[nodeCol].trim());
    if (tsCol && r[tsCol]) {
      const d = parseTimestamp(r[tsCol].trim());
      if (!Number.isNaN(d.getTime())) timestamps.push(d.toISOString());
    }
  }
  timestamps.sort();

  const hasEvColumns = headers.some((h) =>
    ['vehicle_id', 'ev_id', 'soc', 'battery_soc', 'session_id', 'charger_id'].includes(h.toLowerCase())
  );
  const hasCoordinates =
    (lower.has('lat') || lower.has('latitude') || lower.has('z')) &&
    (lower.has('lon') || lower.has('lng') || lower.has('longitude') || lower.has('x'));

  return {
    row_count: rows.length,
    site_count: siteIds.size,
    column_types: columnTypes,
    missing_counts: missingCounts,
    time_range: {
      start: timestamps[0] || '',
      end: timestamps[timestamps.length - 1] || '',
    },
    has_ev_sessions: hasEvColumns,
    detected_coordinates: hasCoordinates,
  };
}

function normalizeNodeType(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (cleaned === 'ev_station' || cleaned === 'ev_hub' || cleaned === 'charger') {
    return 'charging_station';
  }
  return cleaned;
}

function stableHashInt(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function buildEnvironmentFromCsv(
  csvText: string,
  customMapping: Record<string, string> | null = null,
  datasetName = 'uploaded_dataset.csv'
) {
  const { headers, rows } = parseCsvLines(csvText);
  const required = ['node_id', 'timestamp', 'kwh', 'node_type'];
  const suggested = suggestColumnMapping(headers);
  const mapping = {
    node_id: customMapping?.node_id || 'node_id',
    timestamp: customMapping?.timestamp || 'timestamp',
    kwh: customMapping?.kwh || 'kwh',
    node_type: customMapping?.node_type || 'node_type',
    charger_count: customMapping?.charger_count || suggested.charger_count || '',
    coord_x: customMapping?.coord_x || suggested.coord_x || '',
    coord_z: customMapping?.coord_z || suggested.coord_z || '',
  };

  if (new Set(required.map((key) => mapping[key as keyof typeof mapping])).size !== required.length) {
    throw Object.assign(new Error('Map the four required fields to distinct CSV columns.'), { statusCode: 422 });
  }
  const missing = required.filter((col) => !headers.includes(mapping[col as keyof typeof mapping]));
  if (missing.length > 0) {
    const err: any = new Error(
      `Missing required columns: ${missing.join(', ')}. Use column mapping to match your CSV headers.`
    );
    err.statusCode = 422;
    err.detail = {
      message: err.message,
      missing_columns: missing,
      detected_headers: headers,
      details: [`Expected mapped headers for: ${missing.join(', ')}`],
    };
    throw err;
  }

  const partitions = new Map<
    string,
    Array<{ timestamp: string; kwh: number; node_type: string }>
  >();
  const nodeExtras = new Map<string, { chargerCount?: number; x?: number; z?: number }>();
  const warnings: string[] = [];
  let droppedRows = 0;
  const timestampsBySite = new Map<string, Set<string>>();

  for (let idx = 0; idx < rows.length; idx += 1) {
    const r = rows[idx];
    const nodeId = (r[mapping.node_id] || '').trim();
    const tsRaw = (r[mapping.timestamp] || '').trim();
    const kwhVal = r[mapping.kwh] ? Number(r[mapping.kwh]) : NaN;
    const nodeType = normalizeNodeType(r[mapping.node_type] || '');

    const parsedDate = parseTimestamp(tsRaw);
    if (parsedDate.getTime() % 3_600_000 !== 0 && Number.isFinite(parsedDate.getTime())) {
      const error = new Error('Energy readings must use hourly UTC boundaries and contain kWh per hour.');
      throw Object.assign(error, { statusCode: 422 });
    }
    if (
      !nodeId ||
      !tsRaw ||
      Number.isNaN(parsedDate.getTime()) ||
      !Number.isFinite(kwhVal) ||
      kwhVal < 0 ||
      !VALID_NODE_TYPES.has(nodeType)
    ) {
      droppedRows += 1;
      continue;
    }

    if (!partitions.has(nodeId)) {
      partitions.set(nodeId, []);
      timestampsBySite.set(nodeId, new Set());
    }
    const timestamp = parsedDate.toISOString();
    const seen = timestampsBySite.get(nodeId)!;
    const series = partitions.get(nodeId)!;
    if (seen.has(timestamp) || (series.length && series[0].node_type !== nodeType)) {
      droppedRows += 1;
      continue;
    }
    seen.add(timestamp);
    series.push({
      timestamp,
      kwh: Number(kwhVal.toFixed(3)),
      node_type: nodeType,
    });

    if (!nodeExtras.has(nodeId)) {
      const extra: { chargerCount?: number; x?: number; z?: number } = {};
      if (mapping.charger_count && r[mapping.charger_count]) {
        const ch = Number(r[mapping.charger_count]);
        if (Number.isFinite(ch) && ch > 0) extra.chargerCount = Math.round(ch);
      }
      if (mapping.coord_x && mapping.coord_z && r[mapping.coord_x] && r[mapping.coord_z]) {
        const cx = Number(r[mapping.coord_x]);
        const cz = Number(r[mapping.coord_z]);
        if (Number.isFinite(cx) && Number.isFinite(cz)) {
          extra.x = cx;
          extra.z = cz;
        }
      }
      nodeExtras.set(nodeId, extra);
    }
  }

  if (droppedRows > 0) {
    warnings.push(`Skipped ${droppedRows} invalid, duplicate, or inconsistent row(s) during validation.`);
  }
  if (partitions.size === 0) {
    const err: any = new Error('No valid consumption records remained after CSV validation.');
    err.statusCode = 422;
    throw err;
  }

  const meta = inspectCsvMetadata(headers, rows);
  const cityLearnBenchmark = rows.every((row) => row.benchmark_source === 'citylearn_2022_plus_evs');
  if (cityLearnBenchmark) {
    warnings.push('CityLearn benchmark. Site categories, scaling, UTC dates, and background charging demand are modeled. Live EVs represent additional charging on the same simulated grid.');
  } else if (!meta.has_ev_sessions) {
    warnings.push(
      'Uploaded CSV contains building energy load readings without per-vehicle EV telemetry. The 3D EV charging plaza runs an explicit Simulated EV Scenario bounded by your CSV building demand.'
    );
  }

  // Sort each partition chronologically and aggregate playback timeline
  const sortedNodeIds = Array.from(partitions.keys()).sort();
  const timestampTotals = new Map<string, Record<string, number>>();
  const builtNodes: any[] = [];
  let anyDatasetCoords = false;
  let anyDatasetChargers = false;

  sortedNodeIds.forEach((nodeId, idx) => {
    const series = partitions
      .get(nodeId)!
      .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    partitions.set(nodeId, series);

    const nodeType = series[0].node_type;
    const defaults = SITE_DEFAULTS[nodeType as keyof typeof SITE_DEFAULTS];
    const h = stableHashInt(nodeId);
    const angle = (idx / Math.max(1, sortedNodeIds.length)) * Math.PI * 2;
    const radius = 12 + (idx % 2) * 5.5;
    const extra = nodeExtras.get(nodeId) || {};

    let sum = 0;
    let peak = 0;
    let min = Infinity;
    for (const row of series) {
      sum += row.kwh;
      if (row.kwh > peak) peak = row.kwh;
      if (row.kwh < min) min = row.kwh;
      if (!timestampTotals.has(row.timestamp)) {
        timestampTotals.set(row.timestamp, Object.create(null));
      }
      timestampTotals.get(row.timestamp)![nodeId] = row.kwh;
    }

    const hasNodeCoords = Number.isFinite(extra.x) && Number.isFinite(extra.z);
    if (hasNodeCoords) anyDatasetCoords = true;
    if (extra.chargerCount) anyDatasetChargers = true;

    builtNodes.push({
      id: nodeId,
      node_type: nodeType,
      charger_count: extra.chargerCount ?? defaults.chargers + (h % 4),
      battery_capacity_kwh: defaults.battery + (h % 5) * 20,
      battery_level: Number((0.48 + ((h % 38) / 100)).toFixed(2)),
      policy: defaults.policy,
      sample_count: series.length,
      avg_kwh: Number((sum / series.length).toFixed(2)),
      peak_kwh: Number(peak.toFixed(2)),
      min_kwh: Number(min.toFixed(2)),
      coords: hasNodeCoords ? { x: extra.x!, z: extra.z! } : null,
      position: {
        x: Number((Math.cos(angle) * radius).toFixed(2)),
        z: Number((Math.sin(angle) * radius).toFixed(2)),
      },
      data_partition_ref: `partition://${nodeId}`,
    });
  });

  let missingHours = 0;
  for (const series of partitions.values()) {
    const duration = (Date.parse(series.at(-1)!.timestamp) - Date.parse(series[0].timestamp)) / 3_600_000;
    missingHours += duration + 1 - series.length;
  }
  if (missingHours) warnings.push(`${missingHours} missing site-hours. Forecast training only uses contiguous lag windows.`);

  const sortedTimestamps = Array.from(timestampTotals.keys()).sort();
  const playbackFrames = sortedTimestamps.map((ts) => ({
    timestamp: ts,
    loads: timestampTotals.get(ts)!,
  }));

  let peakAggregateLoad = 0;
  const peakLoadByHour = new Array<number>(24).fill(0);
  for (const frame of playbackFrames) {
    const total = Object.values(frame.loads).reduce((s, v) => s + v, 0);
    if (total > peakAggregateLoad) peakAggregateLoad = total;
    const hour = new Date(frame.timestamp).getUTCHours();
    peakLoadByHour[hour] = Math.max(peakLoadByHour[hour], total);
  }

  const totalRows = builtNodes.reduce((s, n) => s + n.sample_count, 0);
  state.initialized = true;
  state.datasetName = datasetName;
  state.datasetId = crypto.randomUUID();
  state.datasetValidation = { dropped_rows: droppedRows, missing_site_hours: missingHours };
  state.totalRows = totalRows;
  state.gridCapacityKwh = Number(Math.max(120, peakAggregateLoad * 1.15).toFixed(1));
  state.peakLoadByHour = peakLoadByHour;
  state.timeRange = {
    start: sortedTimestamps[0] || '',
    end: sortedTimestamps[sortedTimestamps.length - 1] || '',
  };
  state.dataProvenance = {
    dataset_name: datasetName,
    upload_sha256: crypto.createHash('sha256').update(csvText).digest('hex'),
    has_ev_sessions: meta.has_ev_sessions,
    benchmark_source: cityLearnBenchmark ? 'citylearn_2022_plus_evs' : undefined,
    spatial_source: anyDatasetCoords ? 'coordinate_ordered_parcels' : 'synthetic_deterministic',
    real_fields: [
      mapping.node_id,
      mapping.timestamp,
      mapping.kwh,
      mapping.node_type,
      ...(anyDatasetChargers ? [mapping.charger_count] : []),
      ...(anyDatasetCoords ? [mapping.coord_x, mapping.coord_z] : []),
    ],
    derived_fields: ['avg_kwh', 'peak_kwh', 'min_kwh', 'sample_count', 'grid_capacity_kwh'],
    configured_fields: ['policy', 'battery_capacity_kwh', ...(!anyDatasetChargers ? ['charger_count'] : [])],
    synthetic_fields: [
      'ev_arrivals',
      'ev_battery_soc',
      'charger_bay_assignments',
      ...(!anyDatasetCoords ? ['parcel_coordinates'] : []),
    ],
  };
  state.nodes = builtNodes;
  state.partitions = partitions;
  state.playbackFrames = playbackFrames;
  state.flRounds = [];
  state.trainingRunId = crypto.randomUUID();
  state.flBaselines = null;
  state.globalWeights = new Array(FEATURE_NAMES.length).fill(0);
  state.globalBias = 0;
  state.negotiations = [];

  return {
    message: `Initialized ${builtNodes.length} isolated site partitions from ${totalRows} validated records.`,
    node_count: builtNodes.length,
    total_rows: totalRows,
    grid_capacity_kwh: state.gridCapacityKwh,
    warnings,
    environment: getEnvironmentPayload(),
  };
}

function getEnvironmentPayload() {
  return {
    initialized: state.initialized,
    dataset_name: state.datasetName,
    dataset_id: state.datasetId,
    data_provenance: state.dataProvenance,
    nodes: state.nodes,
    total_rows: state.totalRows,
    grid_capacity_kwh: state.gridCapacityKwh,
    grid_capacity_kw: state.gridCapacityKwh,
    interval_hours: 1,
    validation: state.datasetValidation,
    forecast_ready_sites: state.nodes.filter(({ id }) => Boolean(buildNodeDataset(id))).length,
    time_range: state.timeRange,
    playback_frames: state.playbackFrames,
  };
}

// -------------------- Federated Learning Engine (Custom FedAvg) --------------------

function demandFeatures(lags: number[], timestamp: string, nodeType: string, mean: number, std: number) {
  const date = new Date(timestamp);
  const angle = 2 * Math.PI * date.getUTCHours() / 24;
  const calendar = [Math.sin(angle), Math.cos(angle), Number([0, 6].includes(date.getUTCDay()))];
  const interactions = NODE_TYPE_ORDER.flatMap((type) => calendar.map((value) => type === nodeType ? value : 0));
  return [
    (lags[2] - mean) / std,
    (lags.reduce((sum, value) => sum + value, 0) / 3 - mean) / std,
    ...calendar, ...interactions,
  ];
}

function buildNodeDataset(nodeId: string) {
  const rows = state.partitions.get(nodeId) || [];
  if (rows.length < 6) {
    return null;
  }
  const validTargets = rows.flatMap((row, index) => {
    if (index < 3) return [];
    const elapsed = Date.parse(row.timestamp) - Date.parse(rows[index - 3].timestamp);
    return elapsed === 3 * 3_600_000 ? [index] : [];
  });
  if (validTargets.length < 3) return null;
  const splitIdx = Math.min(validTargets.length - 1, Math.max(2, Math.floor(validTargets.length * 0.78)));
  const trainingEnd = validTargets[splitIdx - 1];
  const kwhValues = rows.slice(0, trainingEnd + 1).map((row) => row.kwh);
  const mean = kwhValues.reduce((s, v) => s + v, 0) / kwhValues.length;
  const variance =
    kwhValues.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(1, kwhValues.length);
  const std = Math.max(1.0, Math.sqrt(variance));

  const X: number[][] = [];
  const yNorm: number[] = [];
  const yRaw: number[] = [];

  for (const i of validTargets) {
    X.push(demandFeatures(rows.slice(i - 3, i).map((row) => row.kwh), rows[i].timestamp, rows[i].node_type, mean, std));
    yNorm.push((rows[i].kwh - mean) / std);
    yRaw.push(rows[i].kwh);
  }

  return {
    nodeId,
    mean,
    std,
    trainingEnd: Date.parse(rows[trainingEnd].timestamp),
    XTrain: X.slice(0, splitIdx),
    yTrainNorm: yNorm.slice(0, splitIdx),
    XTest: X.slice(splitIdx),
    yTestRaw: yRaw.slice(splitIdx),
  };
}

function trainLocalGd(
  X: number[][],
  y: number[],
  initW: number[],
  initB: number,
  epochs: number,
  lr: number,
  l2 = 0.02
) {
  const w = [...initW];
  let b = initB;
  const n = Math.max(1, X.length);

  for (let ep = 0; ep < epochs; ep += 1) {
    const gradW = new Array(w.length).fill(0);
    let gradB = 0;
    for (let i = 0; i < X.length; i += 1) {
      let pred = b;
      for (let j = 0; j < w.length; j += 1) {
        pred += w[j] * X[i][j];
      }
      const err = pred - y[i];
      gradB += err;
      for (let j = 0; j < w.length; j += 1) {
        gradW[j] += err * X[i][j];
      }
    }
    b -= lr * (gradB / n);
    for (let j = 0; j < w.length; j += 1) {
      w[j] -= lr * (gradW[j] / n + l2 * w[j]);
    }
  }
  return { w, b };
}

function evaluateModel(ds: NonNullable<ReturnType<typeof buildNodeDataset>>, w: number[], b: number) {
  let absSum = 0;
  let sqSum = 0;
  const m = Math.max(1, ds.XTest.length);
  for (let i = 0; i < ds.XTest.length; i += 1) {
    let predNorm = b;
    for (let j = 0; j < w.length; j += 1) {
      predNorm += w[j] * ds.XTest[i][j];
    }
    const predKwh = Math.max(0, predNorm * ds.std + ds.mean);
    const diff = predKwh - ds.yTestRaw[i];
    absSum += Math.abs(diff);
    sqSum += diff * diff;
  }
  return {
    mae: Number((absSum / m).toFixed(4)),
    rmse: Number(Math.sqrt(sqSum / m).toFixed(4)),
    train_samples: ds.XTrain.length,
    test_samples: ds.XTest.length,
  };
}

function ensureFlBaselines() {
  if (state.flBaselines) return state.flBaselines;

  const datasets = state.nodes
    .map((n) => buildNodeDataset(n.id))
    .filter((d): d is NonNullable<typeof d> => d !== null);

  const perNodeLocal: Record<string, any> = {};
  const localMaes: number[] = [];
  const localRmses: number[] = [];
  const persistenceMaes: number[] = [];
  const persistenceRmses: number[] = [];
  const pooledXTrain: number[][] = [];
  const pooledYTrain: number[] = [];

  for (const ds of datasets) {
    const localModel = trainLocalGd(
      ds.XTrain,
      ds.yTrainNorm,
      new Array(FEATURE_NAMES.length).fill(0),
      0,
      36,
      0.08
    );
    const m = evaluateModel(ds, localModel.w, localModel.b);
    perNodeLocal[ds.nodeId] = m;
    localMaes.push(m.mae);
    localRmses.push(m.rmse);
    const persistence = evaluateModel(ds, [1, ...new Array(FEATURE_NAMES.length - 1).fill(0)], 0);
    persistenceMaes.push(persistence.mae);
    persistenceRmses.push(persistence.rmse);
    pooledXTrain.push(...ds.XTrain);
    pooledYTrain.push(...ds.yTrainNorm);
  }

  const centralModel = trainLocalGd(
    pooledXTrain,
    pooledYTrain,
    new Array(FEATURE_NAMES.length).fill(0),
    0,
    70,
    0.08
  );

  const centralMaes: number[] = [];
  const centralRmses: number[] = [];
  for (const ds of datasets) {
    const m = evaluateModel(ds, centralModel.w, centralModel.b);
    centralMaes.push(m.mae);
    centralRmses.push(m.rmse);
  }

  const avg = (arr: number[]) =>
    arr.length ? Number((arr.reduce((s, v) => s + v, 0) / arr.length).toFixed(4)) : 0;

  state.flBaselines = {
    local_only_mae: avg(localMaes),
    local_only_rmse: avg(localRmses),
    per_node_local_error: perNodeLocal,
    centralized_mae: avg(centralMaes),
    centralized_rmse: avg(centralRmses),
    persistence_mae: avg(persistenceMaes),
    persistence_rmse: avg(persistenceRmses),
  };
  return state.flBaselines;
}

function executeFlRound(
  participants?: string[] | null,
  localEpochs = 8,
  learningRate = 0.08
) {
  if (!Number.isInteger(localEpochs) || localEpochs < 1 || localEpochs > 100 ||
      !Number.isFinite(learningRate) || learningRate <= 0 || learningRate > 1) {
    throw new Error('Local epochs must be 1–100 and learning rate must be above 0 and at most 1.');
  }
  if (participants != null && (!Array.isArray(participants) || participants.some((id) => typeof id !== 'string'))) {
    throw new Error('Participants must be a list of site IDs.');
  }
  const baselines = ensureFlBaselines();
  const targetIds =
    participants && participants.length > 0
      ? participants
      : state.nodes.map((n) => n.id);
  const targetSet = new Set(targetIds);

  const prevGlobalMae =
    state.flRounds.length > 0
      ? state.flRounds[state.flRounds.length - 1].global_mae
      : baselines.local_only_mae;

  const localUpdates: Array<{ site: string; w: number[]; b: number; samples: number }> = [];
  const includedIds: string[] = [];
  const excludedParticipants: Array<{ node_id: string; reason: string }> = [];

  for (const node of state.nodes) {
    if (!targetSet.has(node.id)) {
      excludedParticipants.push({ node_id: node.id, reason: 'Excluded by operator selection' });
      continue;
    }
    const ds = buildNodeDataset(node.id);
    if (!ds) {
      excludedParticipants.push({
        node_id: node.id,
        reason: `Insufficient local records (${node.sample_count} < 6 required)`,
      });
      continue;
    }
    const trained = trainLocalGd(
      ds.XTrain,
      ds.yTrainNorm,
      state.globalWeights,
      state.globalBias,
      localEpochs,
      learningRate
    );
    localUpdates.push({ site: node.id, ...trained, samples: ds.XTrain.length });
    includedIds.push(node.id);
  }

  if (localUpdates.length === 0) {
    throw new Error('No participating sites had sufficient records for local training.');
  }

  const { weights: newW, bias: newB } = aggregateFedAvg(localUpdates.map(({ w, b, samples }) => ({ w, b, samples })));

  const perNodeError: Record<string, any> = Object.create(null);
  const maes: number[] = [];
  const rmses: number[] = [];

  for (const node of state.nodes) {
    const ds = buildNodeDataset(node.id);
    if (!ds) continue;
    const metric = evaluateModel(ds, newW, newB);
    perNodeError[node.id] = metric;
    maes.push(metric.mae);
    rmses.push(metric.rmse);
  }

  if (![...newW, newB, ...maes, ...rmses].every(Number.isFinite)) {
    throw new Error('Training produced non-finite results. Reduce the learning rate.');
  }
  const globalMae = Number((maes.reduce((s, v) => s + v, 0) / Math.max(1, maes.length)).toFixed(4));
  const globalRmse = Number((rmses.reduce((s, v) => s + v, 0) / Math.max(1, rmses.length)).toFixed(4));
  const roundNumber = state.flRounds.length + 1;
  const modelVersion = `v${roundNumber}`;
  const modelHash = crypto
    .createHash('sha256')
    .update(JSON.stringify({ roundNumber, weights: newW.map((v) => Number(v.toFixed(6))), bias: Number(newB.toFixed(6)) }))
    .digest('hex');

  const updateBytes = includedIds.length * (FEATURE_NAMES.length + 1) * 8;
  return atomicState(() => {
    const block = appendBlock(
      'MODEL_UPDATE',
      {
        round_number: roundNumber,
        model_version: modelVersion,
        model_hash: modelHash,
        global_mae: globalMae,
        global_rmse: globalRmse,
        participants: includedIds,
        excluded_participants: excludedParticipants,
        participant_count: includedIds.length,
        update_bytes: updateBytes,
      },
      'validator_fl_aggregator'
    );

    const roundRecord = {
      round_number: roundNumber,
      model_version: modelVersion,
      prev_global_mae: prevGlobalMae,
      global_mae: globalMae,
      global_rmse: globalRmse,
      local_avg_mae: baselines.local_only_mae,
      centralized_mae: baselines.centralized_mae,
      centralized_rmse: baselines.centralized_rmse,
      per_node_error: perNodeError,
      participants: includedIds,
      excluded_participants: excludedParticipants,
      update_bytes: updateBytes,
      model_hash: modelHash,
      timestamp: new Date().toISOString(),
      ledger_block_index: block.index,
    };
    state.globalWeights = newW;
    state.globalBias = newB;
    state.flRounds.push(roundRecord);
    store.saveRound(state.datasetId, state.trainingRunId, roundRecord, localUpdates);
    store.saveGlobal(state.datasetId, state.trainingRunId, roundNumber, newW, newB);
    persistDataset();
    return roundRecord;
  });
}

// -------------------- Multi-Agent Negotiation (Gemini + Deterministic Fallback) --------------------

function fmtHour(h: number): string {
  const wrapped = ((h % 24) + 24) % 24;
  return `${String(wrapped).padStart(2, '0')}:00`;
}

function buildDeterministicBid(node: any, targetHour: number) {
  const baseRequest = Number(
    Math.min(node.charger_count * 7.2, Math.max(12, node.avg_kwh * 0.55)).toFixed(1)
  );
  const availBattery = Number((node.battery_capacity_kwh * node.battery_level * 0.45).toFixed(1));

  if (node.policy === 'cost_first') {
    const slots = [fmtHour(2), fmtHour(3), fmtHour(targetHour)];
    const discharge = Number((availBattery * 0.35).toFixed(1));
    return {
      node_id: node.id,
      node_type: node.node_type,
      policy: node.policy,
      preferred_slots: slots,
      requested_kwh: baseRequest,
      battery_discharge_offer_kwh: discharge,
      fl_participation: true,
      priority_score: 0.78,
      reason: `Cost-first agent targets off-peak tariffs (${slots[0]}, ${slots[1]}) and offers ${discharge} kWh battery arbitrage.`,
    };
  }

  if (node.policy === 'green_first') {
    const slots = [fmtHour(12), fmtHour(13), fmtHour(targetHour)];
    const discharge = Number((availBattery * 0.25).toFixed(1));
    return {
      node_id: node.id,
      node_type: node.node_type,
      policy: node.policy,
      preferred_slots: slots,
      requested_kwh: Number((baseRequest * 0.92).toFixed(1)),
      battery_discharge_offer_kwh: discharge,
      fl_participation: true,
      priority_score: 0.88,
      reason: `Green-first agent aligns EV charging with midday solar surplus (${slots[0]}, ${slots[1]}) and joins FL forecasting.`,
    };
  }

  // battery_preserving
  const slots = [fmtHour(targetHour), fmtHour(targetHour + 1), fmtHour(4)];
  const discharge = Number(Math.min(availBattery * 0.05, 6).toFixed(1));
  return {
    node_id: node.id,
    node_type: node.node_type,
    policy: node.policy,
    preferred_slots: slots,
    requested_kwh: Number((baseRequest * 0.55).toFixed(1)),
    battery_discharge_offer_kwh: discharge,
    fl_participation: node.sample_count >= 120,
    priority_score: 0.68,
    reason: `Battery-preserving agent caps request to 55% baseline and restricts discharge to ${discharge} kWh to minimize cycle wear.`,
  };
}

function forecastNextInterval(origin: unknown) {
  if (!state.flRounds.length || typeof origin !== 'string') return null;
  const time = Date.parse(origin);
  if (!Number.isFinite(time) || time % 3_600_000 !== 0) return null;
  const timestamp = new Date(time + 3_600_000).toISOString();
  const sites: Record<string, number> = Object.create(null);
  for (const node of state.nodes) {
    const dataset = buildNodeDataset(node.id);
    // A shared model may have seen this timestamp at another site.
    if (!dataset || time < dataset.trainingEnd) return null;
    const lags = (state.partitions.get(node.id) || []).filter(({ timestamp: observation }) => {
      const observed = Date.parse(observation);
      return observed >= time - 7_200_000 && observed <= time;
    });
    if (lags.length !== 3) return null;
    const features = demandFeatures(lags.map(({ kwh }) => kwh), timestamp, node.node_type, dataset.mean, dataset.std);
    const normalized = features.reduce((value, feature, index) => value + feature * state.globalWeights[index], state.globalBias);
    sites[node.id] = Math.max(0, normalized * dataset.std + dataset.mean);
  }
  const total = Object.values(sites).reduce((sum, value) => sum + value, 0);
  if (!Number.isFinite(total)) return null;
  return { timestamp, predicted_demand_kw: total, predicted_site_kwh: sites, model_round: state.flRounds.length };
}

function resolveScheduleDeterministic(
  bids: any[], gridCapacity: number, targetHour: number, forecast: ReturnType<typeof forecastNextInterval>
) {
  const ordered = [...bids].sort((a, b) => b.priority_score - a.priority_score || a.node_id.localeCompare(b.node_id));
  const allCandidateSlots = Array.from(
    new Set([
      fmtHour(targetHour),
      fmtHour(targetHour + 1),
      fmtHour(12),
      fmtHour(13),
      fmtHour(2),
      fmtHour(3),
      fmtHour(4),
      ...bids.flatMap((b) => b.preferred_slots),
    ])
  );

  const slotTotals: Record<string, number> = {};
  const slotLimits: Record<string, number> = {};
  for (const slot of allCandidateSlots) {
    const hour = Number(slot.slice(0, 2));
    const reservedLoad = forecast && forecast.timestamp.slice(11, 16) === slot
      ? forecast.predicted_demand_kw : state.peakLoadByHour[hour];
    const planningHeadroom = Math.max(0, state.gridCapacityKwh - reservedLoad);
    slotTotals[slot] = 0;
    slotLimits[slot] = Math.floor(Math.min(gridCapacity, planningHeadroom) * 10 + 1e-9) / 10;
  }

  const schedule: any[] = [];
  let conflictsResolved = 0;

  for (const bid of ordered) {
    let remaining = bid.requested_kwh;
    const assignedSlots: string[] = [];
    const allocations: Record<string, number> = {};
    const candidateOrder = new Set<string>(bid.preferred_slots);

    for (const slot of candidateOrder) {
      if (remaining <= 0.05) break;
      const headroom = Math.max(0, (Math.round(slotLimits[slot] * 10) - Math.round(slotTotals[slot] * 10)) / 10);
      if (headroom <= 0) {
        if (bid.preferred_slots.includes(slot)) conflictsResolved += 1;
        continue;
      }
      const grant = Number(Math.min(remaining, headroom).toFixed(1));
      if (grant > 0) {
        slotTotals[slot] = Number(((slotTotals[slot] || 0) + grant).toFixed(1));
        assignedSlots.push(slot);
        allocations[slot] = grant;
        remaining = Number((remaining - grant).toFixed(1));
      }
    }

    const allocated = Number((bid.requested_kwh - remaining).toFixed(1));
    const deferred = Number(Math.max(0, remaining).toFixed(1));
    if (deferred > 0) conflictsResolved += 1;

    const targetSlot = fmtHour(targetHour);
    const shiftedOffTarget = allocated > 0 && !assignedSlots.includes(targetSlot);
    let outcomeStatus: 'accepted' | 'reduced_power' | 'delayed' | 'rejected' = 'accepted';
    if (allocated <= 0.05) {
      outcomeStatus = 'rejected';
    } else if (deferred > 0.1) {
      outcomeStatus = 'reduced_power';
    } else if (shiftedOffTarget) {
      outcomeStatus = 'delayed';
    }

    schedule.push({
      node_id: bid.node_id,
      policy: bid.policy,
      status: outcomeStatus,
      requested_kwh: bid.requested_kwh,
      assigned_slots: assignedSlots,
      allocations_kwh: allocations,
      allocated_kwh: allocated,
      deferred_kwh: deferred,
      battery_discharge_kwh: 0,
      fl_participation: bid.fl_participation,
      notes:
        outcomeStatus === 'rejected'
          ? `Rejected ${bid.requested_kwh} kWh request: zero headroom within ${gridCapacity} kWh limit.`
          : outcomeStatus === 'reduced_power'
            ? `Reduced to ${allocated} kWh (from ${bid.requested_kwh} kWh) across ${assignedSlots.join(', ')}; ${deferred} kWh deferred.`
            : outcomeStatus === 'delayed'
              ? `Delayed to ${assignedSlots.join(', ')} (${allocated} kWh) per ${bid.policy} policy.`
              : `Accepted ${allocated} kWh in ${assignedSlots.join(', ')} respecting ${bid.policy} policy.`,
    });
  }

  const nonZeroSlots: Record<string, number> = {};
  for (const [slot, val] of Object.entries(slotTotals)) {
    if (val > 0 || bids.some((b) => b.preferred_slots[0] === slot)) {
      nonZeroSlots[slot] = Number(val.toFixed(1));
    }
  }

  const totalRequested = Number(bids.reduce((s, b) => s + b.requested_kwh, 0).toFixed(1));
  const totalAllocated = Number(schedule.reduce((s, e) => s + e.allocated_kwh, 0).toFixed(1));
  const totalDischarge = Number(schedule.reduce((s, e) => s + e.battery_discharge_kwh, 0).toFixed(1));
  const peakSlotLoad = Number(Math.max(0, ...Object.values(nonZeroSlots)).toFixed(1));
  const flParticipantsCount = schedule.filter((s) => s.fl_participation).length;

  return {
    schedule,
    decision: {
      status: 'CLEARED',
      grid_capacity_kwh: gridCapacity,
      total_requested_kwh: totalRequested,
      total_allocated_kwh: totalAllocated,
      total_battery_discharge_kwh: totalDischarge,
      peak_slot_load_kwh: peakSlotLoad,
      slot_totals_kwh: nonZeroSlots,
      slot_limits_kwh: slotLimits,
      demand_forecast: forecast,
      conflicts_resolved: conflictsResolved,
      fl_participants_count: flParticipantsCount,
    },
  };
}

async function runNegotiationRound(
  targetHour: number,
  preferGemini: boolean,
  simContext: Record<string, any> | null = null
) {
  const datasetId = state.datasetId;
  const effectiveCapacity =
    simContext && Number.isFinite(Number(simContext.available_grid_kw))
      ? Math.max(0, Number(simContext.available_grid_kw))
      : state.gridCapacityKwh;

  const bids = state.nodes.map((node) => buildDeterministicBid(node, targetHour));
  const forecast = forecastNextInterval(simContext?.forecast_origin);
  const { schedule, decision } = resolveScheduleDeterministic(
    bids,
    effectiveCapacity,
    targetHour,
    forecast
  );

  // Explicit deterministic constraint validation pass
  const peakExceeded = Object.entries(decision.slot_totals_kwh).some(([slot, load]) =>
    load > effectiveCapacity || load > decision.slot_limits_kwh[slot]
  );
  const balancesValid = schedule.every((entry) =>
    Math.round((entry.allocated_kwh + entry.deferred_kwh) * 10) === Math.round(entry.requested_kwh * 10)
  );
  const chargerLimitsBySite = new Map(state.nodes.map((node) => [node.id, node.charger_count * 7.2]));
  const chargerLimitsValid = schedule.every(({ node_id, allocations_kwh }) =>
    Object.values(allocations_kwh as Record<string, number>).every((allocation) =>
      allocation <= (chargerLimitsBySite.get(node_id) ?? 0) + 1e-9
    )
  );
  const bidsBySite = new Map(bids.map((bid) => [bid.node_id, bid]));
  const policyLimitsValid = schedule.every((entry) => {
    const bid = bidsBySite.get(entry.node_id);
    return Boolean(bid && entry.policy === bid.policy
      && entry.allocated_kwh <= bid.requested_kwh
      && entry.battery_discharge_kwh >= 0
      && entry.battery_discharge_kwh <= bid.battery_discharge_offer_kwh
      && Object.keys(entry.allocations_kwh).every((slot) => bid.preferred_slots.includes(slot)));
  });
  const validation = {
    passed: !peakExceeded && balancesValid && chargerLimitsValid && policyLimitsValid,
    checked_at: new Date().toISOString(),
    constraints_checked: [
      'grid_capacity_ceiling',
      'observed_building_load_headroom',
      'site_request_balance',
      'site_charger_capacity',
      'policy_charging_windows_and_battery_limits',
    ],
    effective_capacity_kwh: effectiveCapacity,
    peak_slot_load_kwh: decision.peak_slot_load_kwh,
    accepted_count: schedule.filter((s) => s.status === 'accepted').length,
    reduced_count: schedule.filter((s) => s.status === 'reduced_power').length,
    delayed_count: schedule.filter((s) => s.status === 'delayed').length,
    rejected_count: schedule.filter((s) => s.status === 'rejected').length,
    modified_or_deferred_count: schedule.filter((s) => s.status !== 'accepted').length,
  };

  if (!validation.passed) throw new Error('The generated schedule failed deterministic validation.');

  let mode = 'rule_based_fallback';
  let explanation = `Deterministic coordinator validated ${decision.total_allocated_kwh} kWh of ${decision.total_requested_kwh} kWh requested across ${schedule.length} sites (peak ${decision.peak_slot_load_kwh} kWh <= ${effectiveCapacity} kWh limit): ${validation.accepted_count} accepted, ${validation.reduced_count} reduced-power, ${validation.delayed_count} delayed, ${validation.rejected_count} rejected.`;

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (preferGemini && apiKey && apiKey !== 'MY_GEMINI_API_KEY') {
    try {
      const ai = new GoogleGenAI({ apiKey });
      const prompt = `You are the FedGrid Coordinator AI. Summarize and refine the plain-English negotiation rationale for this smart EV charging round at hour ${fmtHour(targetHour)} with available grid capacity ${effectiveCapacity} kWh. Bids: ${JSON.stringify(bids)}. Resolved totals: ${JSON.stringify(decision)}.`;
      const response = await ai.models.generateContent({
        model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              explanation: { type: Type.STRING },
            },
            required: ['explanation'],
          },
        },
      });
      const parsed = JSON.parse(response.text || '{}');
      if (parsed.explanation) {
        explanation = parsed.explanation;
        mode = 'gemini';
      }
    } catch {
      mode = 'rule_based_fallback';
    }
  }

  if (datasetId !== state.datasetId) {
    throw Object.assign(new Error('The dataset changed while negotiation was running. Run a new round.'), { statusCode: 409 });
  }

  const negotiationId = `neg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const signals = bids.map((bid) => ({
    from_node: bid.node_id,
    to_node: 'aggregator_hub',
    signal_type: 'POLICY_BID',
    policy: bid.policy,
  }));

  return atomicState(() => {
    const decisionBlock = appendBlock(
      'NEGOTIATION_DECISION',
      {
        negotiation_id: negotiationId,
        recommendation_source: mode,
        validation_passed: validation.passed,
        status: decision.status,
        grid_capacity_kwh: decision.grid_capacity_kwh,
        total_requested_kwh: decision.total_requested_kwh,
        total_allocated_kwh: decision.total_allocated_kwh,
        peak_slot_load_kwh: decision.peak_slot_load_kwh,
        conflicts_resolved: decision.conflicts_resolved,
        fl_participants_count: decision.fl_participants_count,
        demand_forecast: decision.demand_forecast && {
          timestamp: decision.demand_forecast.timestamp,
          predicted_demand_kw: decision.demand_forecast.predicted_demand_kw,
          model_round: decision.demand_forecast.model_round,
        },
      },
      'validator_grid_coordinator'
    );

    if (decision.total_allocated_kwh > 0) {
      appendBlock(
        'SCHEDULE_APPROVED',
        {
          negotiation_id: negotiationId,
          total_allocated_kwh: decision.total_allocated_kwh,
          total_battery_discharge_kwh: decision.total_battery_discharge_kwh,
          settlement_nodes: schedule.map((e) => ({
            node_id: e.node_id,
            policy: e.policy,
            status: e.status,
            allocated_kwh: e.allocated_kwh,
            battery_discharge_kwh: e.battery_discharge_kwh,
            slots: e.assigned_slots,
            allocations_kwh: e.allocations_kwh,
          })),
        },
        'validator_grid_coordinator'
      );
    }

    const result = {
      id: negotiationId,
      dataset_id: datasetId,
      timestamp: new Date().toISOString(),
      target_hour: targetHour,
      sim_context: simContext,
      bids,
      coordinator_decision: decision,
      validation,
      schedule,
      signals,
      explanation,
      mode,
      recommendation_source: mode,
      ledger_block_index: decisionBlock.index,
    };

    state.negotiations.unshift(result);
    persistDataset();
    return result;
  });
}

// Auto-seed sample city on boot if sample_energy.csv exists so live preview opens populated or ready
function bootstrapSampleIfAvailable() {
  try {
    if (!state.initialized && fs.existsSync(SAMPLE_CSV_PATH)) {
      const text = fs.readFileSync(SAMPLE_CSV_PATH, 'utf-8');
      atomicState(() => {
        buildEnvironmentFromCsv(text, null, 'sample_energy.csv');
        persistDataset();
      });
    }
  } catch {
    // User can still upload manually on /upload
  }
}

// -------------------- Express App & API Routes --------------------

async function startServer() {
  store = new FedGridStore(DB_PATH);
  const migration = store.migrateLegacy(LEDGER_PERSIST_PATH, DATASET_DIRECTORY);
  if (migration?.backup) console.log('FedGrid JSON migration:', JSON.stringify(migration));
  state.chain = store.readChain();
  if (!state.chain.length) createGenesisChain();
  const active = store.activeId();
  if (active) restoreDataset(store.readDataset(active));
  store.transaction(() => store.interrupt());
  bootstrapSampleIfAvailable();

  const app = express();
  const server = http.createServer(app);
  const upload = multer({
    dest: os.tmpdir(),
    limits: { fileSize: 720 * 1024 * 1024, files: 1, fields: 2, fieldSize: 8192 },
  });
  app.use(express.json({ limit: '5mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'fedgrid-agents-runtime' });
  });

  // Real-time EV charging token & slot allocation app routes
  registerRealAppRoutes(app, () => store, (type, payload) => {
    try {
      const block = appendBlock(type, payload, 'validator_grid_coordinator');
      return block.hash;
    } catch {
      return null;
    }
  });
  registerMobileRoutes(app, () => store);
  registerCloudRoutes(app);

  // Dataset & Environment
  app.get('/api/dataset/sample', (_req, res) => {
    if (!fs.existsSync(SAMPLE_CSV_PATH)) {
      return res.status(404).json({ message: 'Sample CSV not found.' });
    }
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="sample_energy.csv"');
    res.send(fs.readFileSync(SAMPLE_CSV_PATH, 'utf-8'));
  });

  async function readStandardCsv(file: Express.Multer.File) {
    if (file.size > 64 * 1024 * 1024) throw importError('Standard CSV uploads are limited to 64 MiB.', 413);
    return fs.promises.readFile(file.path, 'utf8');
  }

  function researchSelection(raw: string | undefined) {
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object' ||
        ['start', 'end'].some((key) => parsed[key] !== undefined && typeof parsed[key] !== 'string')) {
      throw importError('Invalid research dataset selection.');
    }
    return parsed;
  }

  app.post('/api/dataset/inspect', upload.single('file'), async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ message: 'No dataset file provided.' });
      const research = await inspectResearchFile(req.file.path, req.file.originalname, researchSelection(req.body?.selection));
      if (research) return res.json({ kind: research.kind, ...research.metadata, needs_mapping: false });
      const { headers, rows } = parseCsvLines(await readStandardCsv(req.file));
      const standard = ['node_id', 'timestamp', 'kwh', 'node_type'];
      res.json({
        kind: 'standard_csv',
        headers,
        sample_rows: rows.slice(0, 5),
        needs_mapping: standard.some((col) => !headers.includes(col)),
        suggested_mapping: suggestColumnMapping(headers),
        ...inspectCsvMetadata(headers, rows),
      });
    } catch (err: any) {
      res.status(err.statusCode || 400).json({ message: err.message || 'Invalid dataset file.' });
    } finally {
      if (req.file) await fs.promises.unlink(req.file.path).catch(() => {});
    }
  });

  app.post('/api/dataset/upload', upload.single('file'), async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ message: 'No dataset file provided.' });
      const name = req.file.originalname || 'uploaded_dataset.csv';
      const research = await inspectResearchFile(req.file.path, name, researchSelection(req.body?.selection));
      if (research?.kind === 'charging_sessions') {
        const id = crypto.randomUUID();
        const record = {
          kind: research.kind, import_id: id, filename: name, imported_at: new Date().toISOString(),
          ...research.metadata, sessions: research.sessions,
        };
        store.transaction(() => store.saveAcn(record));
        const { sessions, ...summary } = record;
        return res.json({ ...summary, sample_sessions: sessions.slice(0, 5).map(({ measured_current, ...session }) => ({
          ...session, measured_sample_count: measured_current?.length ?? 0,
        })) });
      }
      const text = research?.csv ?? await readStandardCsv(req.file);
      const mapping = !research && req.body?.column_mapping ? JSON.parse(req.body.column_mapping) : null;
      const result = atomicState(() => {
        if (state.initialized) store.interrupt(state.datasetId);
        const imported = buildEnvironmentFromCsv(text, mapping, name);
        if (research) {
          state.dataProvenance.research_import = research.metadata;
          imported.warnings.unshift(...research.metadata.warnings);
          imported.environment = getEnvironmentPayload();
        }
        persistDataset();
        return imported;
      });
      res.json({ ...result, kind: research?.kind ?? 'standard_csv', research: research?.metadata });
    } catch (err: any) {
      res.status(err.statusCode || 400).json(err.detail || { message: err.message });
    } finally {
      if (req.file) await fs.promises.unlink(req.file.path).catch(() => {});
    }
  });

  app.get('/api/dataset/charging-imports', (_req, res) => res.json(store.listAcn()));
  app.get('/api/dataset/charging-imports/:id', (req, res) => {
    const record = store.readAcn(req.params.id);
    if (!record) return res.status(404).json({ message: 'Charging import not found.' });
    res.json(record);
  });

  app.get('/api/datasets', (_req, res) => res.json({ active_id: store.activeId(), datasets: store.listDatasets() }));
  app.post('/api/datasets/:id/activate', (req, res) => {
    const snapshot = store.readDataset(req.params.id);
    if (!snapshot) return res.status(404).json({ message: 'Dataset not found.' });
    if (state.datasetId !== req.params.id) {
      atomicState(() => {
        if (state.initialized) store.interrupt(state.datasetId);
        restoreDataset(snapshot);
        store.activate(state.datasetId);
      });
    }
    res.json(getEnvironmentPayload());
  });

  app.get('/api/environment', (_req, res) => {
    res.json(getEnvironmentPayload());
  });

  app.get('/api/environment/nodes/:nodeId', (req, res) => {
    const node = state.nodes.find((n) => n.id === req.params.nodeId);
    if (!node) return res.status(404).json({ message: `Node '${req.params.nodeId}' not found.` });
    const rows = state.partitions.get(node.id) || [];
    res.json({
      node,
      timeseries: rows.map((r) => ({ timestamp: r.timestamp, kwh: r.kwh })),
    });
  });

  // Federated Learning
  app.post('/api/fl/round', (req, res) => {
    try {
      if (!state.initialized) {
        return res.status(400).json({ message: 'Upload a dataset first to initialize sites.' });
      }
      const { participants, local_epochs, learning_rate } = req.body || {};
      const round = executeFlRound(participants, local_epochs ?? 8, learning_rate ?? 0.08);
      res.json(round);
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  app.post('/api/fl/run', (req, res) => {
    try {
      if (!state.initialized) {
        return res.status(400).json({ message: 'Upload a dataset first to initialize sites.' });
      }
      const roundsCount = req.body?.rounds ?? 5;
      if (!Number.isInteger(roundsCount) || roundsCount < 1 || roundsCount > 30) {
        return res.status(422).json({ message: 'Rounds must be an integer from 1 to 30.' });
      }
      const { participants, local_epochs, learning_rate } = req.body || {};
      atomicState(() => {
        for (let i = 0; i < roundsCount; i += 1) {
          executeFlRound(participants, local_epochs ?? 8, learning_rate ?? 0.08);
        }
      });
      res.json({
        rounds: state.flRounds,
        baselines: ensureFlBaselines(),
        latest_round: state.flRounds[state.flRounds.length - 1] || null,
      });
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  app.get('/api/fl/metrics', (_req, res) => {
    if (!state.initialized) {
      return res.json({ rounds: [], baselines: null, latest_round: null });
    }
    res.json({
      rounds: state.flRounds,
      baselines: ensureFlBaselines(),
      latest_round: state.flRounds[state.flRounds.length - 1] || null,
    });
  });

  app.get('/api/fl/model', (_req, res) => {
    if (state.flRounds.length === 0) {
      return res.status(404).json({ message: 'No federated model trained yet.' });
    }
    const latest = state.flRounds[state.flRounds.length - 1];
    res.json({
      round_number: latest.round_number,
      feature_names: FEATURE_NAMES,
      weights: state.globalWeights,
      bias: state.globalBias,
      target_scale_kwh: state.targetScaleKwh,
      model_hash: latest.model_hash,
      timestamp: latest.timestamp,
    });
  });

  app.post('/api/fl/reset', (_req, res) => {
    atomicState(() => {
      state.flRounds = [];
      state.trainingRunId = crypto.randomUUID();
      state.globalWeights = new Array(FEATURE_NAMES.length).fill(0);
      state.globalBias = 0;
      persistDataset();
    });
    res.json({ message: 'FL history reset.' });
  });

  // Policies & Multi-Agent Negotiation
  app.put('/api/nodes/:nodeId/policy', (req, res) => {
    const policy = String(req.body?.policy || '');
    if (!VALID_POLICIES.has(policy)) {
      return res.status(400).json({ message: `Invalid policy '${policy}'.` });
    }
    const node = state.nodes.find((n) => n.id === req.params.nodeId);
    if (!node) return res.status(404).json({ message: `Node '${req.params.nodeId}' not found.` });
    atomicState(() => {
      node.policy = policy;
      persistDataset();
    });
    res.json(node);
  });

  app.post('/api/negotiate', async (req, res) => {
    try {
      if (!state.initialized) {
        return res.status(400).json({ message: 'Upload a dataset first to initialize sites.' });
      }
      const targetHour = Number(req.body?.target_hour ?? 18);
      if (!Number.isInteger(targetHour) || targetHour < 0 || targetHour > 23) {
        return res.status(422).json({ message: 'Target hour must be an integer from 0 to 23.' });
      }
      const preferGemini = req.body?.prefer_gemini !== false;
      const simContext = req.body?.sim_context || null;
      const result = await runNegotiationRound(targetHour, preferGemini, simContext);
      res.json(result);
    } catch (err: any) {
      res.status(err.statusCode || 500).json({ message: err.message || 'Negotiation failed.' });
    }
  });

  app.get('/api/negotiations', (_req, res) => {
    res.json(state.negotiations);
  });

  // Proof-of-Authority Ledger
  app.get('/api/ledger/chain', (_req, res) => {
    res.json({
      length: state.chain.length,
      validators: AUTHORIZED_VALIDATORS,
      blocks: state.chain,
    });
  });

  app.get('/api/datasets/:id/charging-sessions', (req, res) => {
    const sessions = store.db.prepare('SELECT * FROM simulated_sessions WHERE dataset_id=? ORDER BY arrived_at,session_id').all(req.params.id);
    res.json(sessions);
  });

  app.post('/api/charging/runs/:runId/interrupt', (req, res) => {
    if (!req.body?.dataset_id || !/^[a-f0-9-]{36}$/i.test(req.params.runId)) {
      return res.status(422).json({ message: 'Dataset and run identifiers are required.' });
    }
    store.transaction(() => store.interrupt(req.body.dataset_id, req.params.runId));
    res.json({ interrupted: true });
  });

  app.post('/api/charging/schedule/evaluate', (req, res) => {
    try {
      const body = req.body || {};
      const vehicles = Array.isArray(body.vehicles) ? body.vehicles : [];
      const chargers = Array.isArray(body.chargers) ? body.chargers : [];
      const availableGridKw = Number.isFinite(Number(body.available_grid_kw))
        ? Math.max(0, Number(body.available_grid_kw))
        : Math.max(0, state.gridCapacityKwh || 220);
      const simElapsedHours = Number.isFinite(Number(body.sim_elapsed_hours))
        ? Math.max(0, Number(body.sim_elapsed_hours))
        : 0;
      const policy = VALID_POLICIES.has(String(body.policy || ''))
        ? String(body.policy)
        : 'green_first';
      const allocationRatio = Number.isFinite(Number(body.allocation_ratio))
        ? Math.min(1, Math.max(0, Number(body.allocation_ratio)))
        : 1.0;

      const cycle = runAdaptiveScheduleCycle({
        vehicles,
        chargers,
        availableGridKw,
        simElapsedHours,
        policy,
        allocationRatio,
      });

      res.json({
        dataset_id: state.datasetId || null,
        available_grid_kw: availableGridKw,
        sim_elapsed_hours: simElapsedHours,
        policy,
        decisions: cycle.decisions,
        assignments: cycle.assignments,
        preemptions: cycle.preemptions,
        warnings: cycle.warnings,
        paused_count: cycle.pausedCount,
        starvation_protected_count: cycle.starvationProtectedCount,
      });
    } catch (err: any) {
      res.status(400).json({ message: err.message || 'Failed to evaluate charging schedule.' });
    }
  });

  app.post('/api/charging/session-event', (req, res) => {
    const body = req.body || {};
    const stages: Record<string, string> = {
      VEHICLE_ARRIVED: 'arrived', CHARGER_ASSIGNED: 'assigned',
      CHARGING_SESSION_STARTED: 'charging', CHARGING_PROGRESS: 'charging', BAY_RELEASED: 'departed',
    };
    const status = stages[body.event_type];
    if (body.dataset_id !== state.datasetId) return res.status(409).json({ message: 'The charging event belongs to an earlier dataset.' });
    if (!status || typeof body.run_id !== 'string' || typeof body.vehicle_id !== 'string' ||
        body.session_id !== `${body.run_id}:${body.vehicle_id}`) {
      return res.status(422).json({ message: 'Invalid simulated charging session event.' });
    }
    const known = store.session(state.datasetId, body.session_id);
    if (known?.status === 'interrupted') return res.status(409).json({ message: 'This charging run was interrupted. Reset the simulation to start a new run.' });
    if ((status === 'departed' && known?.status !== 'completed' && known?.status !== 'departed') ||
        (status !== 'arrived' && !known)) {
      return res.status(409).json({ message: 'The previous charging lifecycle stage has not been saved.' });
    }
    const energy = Number(body.delivered_kwh ?? 0);
    if (!Number.isFinite(energy) || energy < 0 || !Number.isFinite(Date.parse(body.simulated_timestamp))) {
      return res.status(422).json({ message: 'Invalid charging timestamp or energy.' });
    }
    if (body.negotiation_id && !state.negotiations.some((round) => round.id === body.negotiation_id && round.validation?.passed)) {
      return res.status(422).json({ message: 'Unknown charging authorization for this dataset.' });
    }
    const session = store.transaction(() => store.updateSession(state.datasetId, body.session_id, {
      ...body, status, delivered_kwh: energy, timestamp: body.simulated_timestamp,
    }));
    res.json({ session });
  });

  app.post('/api/ledger/charging-event', (req, res) => {
    try {
      const body = req.body || {};
      if (body.dataset_id && body.dataset_id !== state.datasetId) {
        return res.status(409).json({ message: 'The charging event belongs to an earlier dataset.' });
      }
      const eventType = String(body.event_type || 'CHARGING_SESSION_COMPLETED');
      // Older API clients did not send a session ID. Deduplicate identical completion identities.
      const legacyIdentity = body.vehicle_id && body.charger_id ? [
        String(body.vehicle_id), String(body.charger_id), String(body.bay_id || ''),
        String(body.simulated_timestamp || ''), Number(body.delivered_kwh || 0),
      ] : null;
      const sessionId = String(body.session_id || (legacyIdentity
        ? 'legacy:' + crypto.createHash('sha256').update(JSON.stringify(legacyIdentity)).digest('hex')
        : ''));
      const stationId = String(body.station_id || '');
      const negotiationId = String(body.negotiation_id || '');
      if (eventType !== 'CHARGING_SESSION_COMPLETED') {
        return res.status(422).json({ message: 'Only completed simulated charging sessions can be recorded here.' });
      }
      const existing = sessionId ? store.transactionBlock(state.datasetId, sessionId) : null;
      if (existing) return res.json({ block: existing, duplicate: true });
      const session = sessionId ? store.session(state.datasetId, sessionId) : null;
      if (session?.status === 'interrupted') {
        return res.status(409).json({ message: 'This charging run was interrupted. Reset the simulation to start a new run.' });
      }
      if (body.run_id && (!session || session.status !== 'charging' ||
          sessionId !== `${body.run_id}:${body.vehicle_id}`)) {
        return res.status(409).json({ message: 'The simulated session has no saved charging start.' });
      }
      if (negotiationId && !state.negotiations.some((round) => round.id === negotiationId && round.validation?.passed)) {
        return res.status(422).json({ message: 'The negotiation reference is not approved for the active dataset.' });
      }
      const vehicleId = String(body.vehicle_id || '');
      const chargerId = String(body.charger_id || '');
      const bayId = String(body.bay_id || '');
      const deliveredKwh = Number(body.delivered_kwh || 0);
      const powerKw = Number(body.power_kw || 0);
      const policy = String(body.policy || 'green_first');
      const simulatedTimestamp = String(body.simulated_timestamp || '');
      if (!vehicleId || !chargerId) return res.status(400).json({ message: 'vehicle_id and charger_id are required.' });
      if (![deliveredKwh, powerKw].every((value) => Number.isFinite(value) && value >= 0)) {
        return res.status(422).json({ message: 'Charging energy and power must be finite and nonnegative.' });
      }
      if (session && (session.vehicle_id !== vehicleId || deliveredKwh + 1e-9 < Number(session.delivered_kwh))) {
        return res.status(422).json({ message: 'Completion conflicts with the saved session.' });
      }
      const block = atomicState(() => {
        if (sessionId) store.updateSession(state.datasetId, sessionId, {
          ...body, vehicle_id: vehicleId, station_id: stationId, bay_id: bayId, charger_id: chargerId,
          negotiation_id: negotiationId, delivered_kwh: deliveredKwh, status: 'completed',
          timestamp: simulatedTimestamp || new Date().toISOString(),
        });
        const completed = appendBlock('ENERGY_TRANSACTION', {
          event_type: eventType, origin: 'simulated_ev',
          ...(sessionId ? { session_id: sessionId } : {}),
          ...(stationId ? { station_id: stationId } : {}),
          ...(negotiationId ? { negotiation_id: negotiationId } : {}),
          vehicle_id: vehicleId, charger_id: chargerId, bay_id: bayId,
          delivered_kwh: Number(deliveredKwh.toFixed(2)), power_kw: Number(powerKw.toFixed(1)),
          policy, simulated_timestamp: simulatedTimestamp,
        }, 'validator_grid_coordinator');
        store.addEnergyTransaction(completed, state.datasetId, sessionId || null);
        return completed;
      });
      res.json({ block });
    } catch (err: any) {
      res.status(err.statusCode || 400).json({ message: err.message || 'Failed to record ledger event.' });
    }
  });

  app.get('/api/ledger/blocks/:index', (req, res) => {
    const idx = Number(req.params.index);
    const block = state.chain[idx];
    if (!block) return res.status(404).json({ message: `Block #${idx} not found.` });
    res.json(block);
  });

  app.get('/api/ledger/verify', (_req, res) => {
    res.json(verifyLedgerChain());
  });

  app.post('/api/ledger/admin/tamper/:index', (req, res) => {
    const idx = Number(req.params.index);
    const block = state.chain[idx];
    if (!block) return res.status(404).json({ message: `Block #${idx} not found.` });
    const payload = {
      ...block.payload,
      _tampered: true,
      tamper_note: 'CORRUPTED_BY_DEMO_ADMIN',
      ...(block.payload.total_allocated_kwh !== undefined
        ? { total_allocated_kwh: 99999.99 }
        : {}),
      ...(block.payload.global_mae !== undefined ? { global_mae: 0.001 } : {}),
    };
    const updatedBlock = { ...block, payload };
    const chain = [...state.chain];
    chain[idx] = updatedBlock;
    persistLedger(chain);
    state.chain = chain;
    res.json({
      message: `Block #${idx} payload corrupted for demo verification check.`,
      block: updatedBlock,
    });
  });

  app.post('/api/ledger/admin/reset', (_req, res) => {
    createGenesisChain();
    res.json({ message: 'Ledger reset to clean genesis block.', length: 1 });
  });

  app.use('/api', (_req, res) => res.status(404).json({ message: 'API endpoint not found.' }));
  app.use('/api', (err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(err.statusCode || err.status || 500).json({ message: err.message || 'Request failed.' });
  });

  // Vite dev middleware or production static assets
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      plugins: hmrDisabled
        ? [
            {
              name: 'disable-vite-ws-client',
              enforce: 'post',
              transform(code, id) {
                if (id.includes('/vite/dist/client/client.mjs')) {
                  return code
                    .replace(
                      'transport.connect(createHMRHandler(handleMessage));',
                      '/* WebSocket disabled via DISABLE_HMR */'
                    )
                    .replace(
                      'setupForwardConsoleHandler(transport, forwardConsole);',
                      '/* console forwarding disabled via DISABLE_HMR */'
                    );
                }
                return null;
              },
            },
          ]
        : [],
      server: {
        middlewareMode: true,
        hmr: hmrDisabled ? false : undefined,
        ws: hmrDisabled ? false : { server },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, HOST, () => {
    const address = server.address();
    console.log(`FedGrid Agents live server running on http://${HOST}:${typeof address === 'object' && address ? address.port : PORT}`);
  });
}

startServer();

