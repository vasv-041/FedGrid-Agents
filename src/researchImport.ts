import { createReadStream } from 'node:fs';
import { open, readFile, stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { crc32, createInflateRaw } from 'node:zlib';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const QUARTER = HOUR / 4;
const MAX_MEMBER = 720 * 1024 * 1024;
const MAX_JSON = 32 * 1024 * 1024;
const lisbon = new Intl.DateTimeFormat('en', { timeZone: 'Europe/Lisbon', timeZoneName: 'shortOffset' });

type Selection = { start?: string; end?: string; site_limit?: number; site_ids?: string[] };
type Row = { id: string; time: number; kwh: number; type: string };
type Interval = { start: number; end: number };
type JsonRecord = Record<string, unknown>;

export function importError(message: string, statusCode = 422) {
  return Object.assign(new Error(message), { statusCode });
}

function iso(time: number) { return new Date(time).toISOString(); }
function dayLabel(time: number) { return iso(time).slice(0, 10); }
function dateValue(label: string) {
  const time = Date.parse(label + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(label) || !Number.isFinite(time) || dayLabel(time) !== label) {
    throw importError('Choose valid dates in YYYY-MM-DD format.');
  }
  return time;
}

function exactUtc(text: string) {
  const time = Date.parse(text);
  return Number.isFinite(time) && iso(time).slice(0, 19) === text.slice(0, 19) ? time : NaN;
}

function selectedWindow(selection: Selection, fallback: number): Interval {
  const start = selection.start ? dateValue(selection.start) : Math.floor(fallback / DAY) * DAY;
  const end = selection.end ? dateValue(selection.end) + DAY : start + 30 * DAY;
  if (end <= start || end - start > 90 * DAY) throw importError('Select a date range of 1 to 90 days.');
  return { start, end };
}

function selectSites(selection: Selection, available: string[]) {
  const limit = selection.site_limit ?? 10;
  if (!Number.isInteger(limit) || limit < 1 || limit > 15) throw importError('Choose between 1 and 15 sites.');
  const requested = selection.site_ids;
  if (requested !== undefined && (!Array.isArray(requested) || !requested.length ||
      requested.length > limit || new Set(requested).size !== requested.length ||
      requested.some((id) => !available.includes(id)))) {
    throw importError('Selected site identifiers must be unique, present in the source, and within the site limit.');
  }
  return { limit, requested };
}

function amount(raw: string, comma = false) {
  const token = raw?.trim();
  if (!token || !/^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:e[+-]?\d+)?$/i.test(token)) return NaN;
  const n = Number(comma ? token.replace(',', '.') : token);
  return Number.isFinite(n) && n >= 0 ? n : NaN;
}

function fields(line: string, separator: string) {
  // The official research tables use simple numeric cells and optional quoted headers.
  return line.split(separator).map((s) => s.trim().replace(/^"(.*)"$/, '$1'));
}

function trimHeader(line: string) { return line.replace(/^\uFEFF/, ''); }

async function archiveMember(path: string) {
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    const length = Math.min(65_557, size);
    const tail = Buffer.alloc(length);
    await file.read(tail, 0, length, size - length);
    let end = tail.length - 22;
    while (end >= 0 && (tail.readUInt32LE(end) !== 0x06054b50 || end + 22 + tail.readUInt16LE(end + 20) !== length)) end--;
    if (end < 0) throw importError('Incomplete or invalid ZIP: the end of the central directory is missing. Download the complete UCI archive.');
    const count = tail.readUInt16LE(end + 10);
    const span = tail.readUInt32LE(end + 12);
    const offset = tail.readUInt32LE(end + 16);
    if (tail.readUInt16LE(end + 4) || tail.readUInt16LE(end + 6) ||
        tail.readUInt16LE(end + 8) !== count || count > 32 || span > 128 * 1024 ||
        offset + span !== size - length + end) {
      throw importError('Unsupported or invalid ZIP directory.');
    }
    const directory = Buffer.alloc(span);
    await file.read(directory, 0, span, offset);
    let position = 0;
    let member: { name: string; method: number; flags: number; checksum: number; compressed: number; expanded: number; start: number } | undefined;
    for (let i = 0; i < count; i++) {
      if (position + 46 > span || directory.readUInt32LE(position) !== 0x02014b50) throw importError('Invalid ZIP member directory.');
      const nameLength = directory.readUInt16LE(position + 28);
      const next = position + 46 + nameLength + directory.readUInt16LE(position + 30) + directory.readUInt16LE(position + 32);
      if (next > span) throw importError('Truncated ZIP member directory.');
      const name = directory.toString('utf8', position + 46, position + 46 + nameLength);
      if (name.startsWith('/') || name.includes('\\') || name.includes(':') || name.split('/').includes('..')) {
        throw importError('Unsafe ZIP member path.');
      }
      if (!name.startsWith('__MACOSX/') && /^LD2011_2014\.txt$/i.test(name.split('/').at(-1) ?? '')) {
        if (member) throw importError('ZIP contains multiple UCI data members.');
        member = { name, method: directory.readUInt16LE(position + 10), flags: directory.readUInt16LE(position + 8),
          checksum: directory.readUInt32LE(position + 16), compressed: directory.readUInt32LE(position + 20),
          expanded: directory.readUInt32LE(position + 24), start: directory.readUInt32LE(position + 42) };
      }
      position = next;
    }
    if (position !== span || !member) throw importError('Expected LD2011_2014.txt in the complete UCI ZIP.');
    if ((member.flags & 0x41) || ![0, 8].includes(member.method) ||
        !member.compressed || member.expanded > MAX_MEMBER || member.start + 30 > offset) {
      throw importError('Unsupported UCI ZIP member or expanded size exceeds 720 MiB.');
    }
    const header = Buffer.alloc(30);
    await file.read(header, 0, 30, member.start);
    const nameLength = header.readUInt16LE(26);
    const filename = Buffer.alloc(nameLength);
    await file.read(filename, 0, nameLength, member.start + 30);
    if (header.readUInt32LE(0) !== 0x04034b50 || header.readUInt16LE(6) !== member.flags ||
        header.readUInt16LE(8) !== member.method || filename.toString('utf8') !== member.name) {
      throw importError('UCI ZIP local header does not match its directory.');
    }
    member.start += 30 + nameLength + header.readUInt16LE(28);
    if (member.start + member.compressed > offset) throw importError('Incomplete UCI ZIP member.');
    return member;
  } finally {
    await file.close();
  }
}

async function* zipBytes(path: string) {
  const member = await archiveMember(path);
  const source = createReadStream(path, { start: member.start, end: member.start + member.compressed - 1 });
  const data = member.method === 8 ? source.pipe(createInflateRaw()) : source;
  if (data !== source) source.on('error', (err) => data.destroy(err));
  let size = 0;
  let checksum = 0;
  try {
    for await (const chunk of data) {
      size += chunk.length;
      if (size > member.expanded || size > MAX_MEMBER) throw importError('UCI ZIP expanded size exceeds its declared limit.');
      checksum = crc32(chunk, checksum);
      yield chunk;
    }
    if (size !== member.expanded || checksum !== member.checksum) throw importError('UCI ZIP integrity check failed (size or CRC-32 mismatch).');
  } catch (err) {
    if ((err as { statusCode?: number }).statusCode) throw err;
    throw importError('Incomplete or corrupt UCI ZIP: extraction failed.');
  } finally {
    source.destroy();
    data.destroy();
  }
}

// Bound line length before decoding to keep malformed sources from exhausting memory.
async function* linesFrom(input: Readable) {
  let pending = '';
  input.setEncoding('utf8');
  try {
    for await (const chunk of input) {
      const lines = (pending + chunk).split('\n');
      pending = lines.pop()!;
      if (pending.length > 128 * 1024) throw importError('Research file contains an oversized row.');
      for (const line of lines) {
        if (line.length > 128 * 1024) throw importError('Research file contains an oversized row.');
        if (line.trim()) yield line.trimEnd();
      }
    }
    if (pending.trim()) yield pending.trimEnd();
  } finally {
    input.destroy();
  }
}

function forecastingSites(rows: Row[]) {
  const bySite = new Map<string, number[]>();
  for (const row of rows) {
    if (!bySite.has(row.id)) bySite.set(row.id, []);
    bySite.get(row.id)!.push(row.time);
  }
  return Array.from(bySite.values()).filter((times) => {
    times.sort((a, b) => a - b);
    return times.filter((time, i) => i >= 3 && time - times[i - 3] === 3 * HOUR).length >= 3;
  }).length;
}

function energyResult(source: string, format: string, units: string, rows: Row[], sourceRows: number,
  available: string[], earliest: number, latest: number, window: Interval, warnings: string[], steps: string[],
  invalid: number, missing: number) {
  if (!rows.length) throw importError('The selected date range and sites contain no usable hourly energy readings.');
  rows.sort((a, b) => a.time - b.time || a.id.localeCompare(b.id));
  return {
    kind: 'research_energy' as const,
    metadata: { source, format, units, warnings, steps, invalid_count: invalid, missing_count: missing,
      row_count: rows.length, source_row_count: sourceRows, site_count: new Set(rows.map((row) => row.id)).size,
      available_sites: available, forecast_ready_sites: forecastingSites(rows),
      time_range: { start: iso(rows[0].time), end: iso(rows.at(-1)!.time) },
      source_time_range: { start: iso(earliest), end: iso(latest) },
      selection: { start: dayLabel(window.start), end: dayLabel(window.end - DAY) },
    },
    csv: ['node_id,timestamp,kwh,node_type', ...rows.map((row) =>
      [row.id, iso(row.time), row.kwh.toFixed(6), row.type].join(','))].join('\n'),
  };
}

async function opsd(path: string, selection: Selection) {
  const input = linesFrom(createReadStream(path));
  const header = fields(trimHeader((await input.next()).value ?? ''), ',');
  const timeColumn = header.indexOf('utc_timestamp');
  const meters = new Map(header.flatMap((label, index) => {
    const match = /^(DE_[A-Za-z0-9_]+)_grid_import$/i.exec(label);
    return match ? [[match[1], index] as const] : [];
  }));
  const available = [...meters.keys()];
  const { limit, requested } = selectSites(selection, available);
  const chosen = requested ?? available;
  const rows: Row[] = [];
  let earliest = Infinity, latest = -Infinity, sourceRows = 0, resets = 0, missing = 0, invalid = 0;
  let previous: { time: number; values: number[]; blanks: boolean[] } | undefined;
  let selected: Interval | undefined;
  try {
    for await (const line of input) {
      const cells = fields(line, ',');
      const stamp = cells[timeColumn] ?? '';
      const hourly = /^(\d{4}-\d\d-\d\dT\d\d):00(?::00)?(?:Z|\+00:00)$/.exec(stamp);
      const time = hourly ? exactUtc(hourly[1] + ':00:00Z') : NaN;
      sourceRows++;
      if (!Number.isFinite(time) || time <= latest || cells.length !== header.length) { invalid++; continue; }
      earliest = Math.min(earliest, time);
      latest = time;
      const cellsBySite = chosen.map((id) => cells[meters.get(id)!]);
      const values = cellsBySite.map((cell) => amount(cell));
      const blanks = cellsBySite.map((cell) => !cell);
      // The published release has a well-covered June 2016 window; cropped exports start at their first reading.
      selected ??= selectedWindow(selection, time <= Date.UTC(2016, 5, 1) && time >= Date.UTC(2014, 0, 1)
        && dayLabel(time) === '2014-12-11' ? Date.UTC(2016, 5, 1) : time);
      if (previous && previous.time >= selected.start && previous.time < selected.end) {
        for (let i = 0; i < chosen.length; i++) {
          if (time - previous.time !== HOUR || previous.blanks[i] || blanks[i]) { missing++; continue; }
          if (!Number.isFinite(previous.values[i]) || !Number.isFinite(values[i])) { invalid++; continue; }
          if (values[i] < previous.values[i]) { resets++; continue; }
          const id = chosen[i];
          rows.push({ id, time: previous.time, kwh: values[i] - previous.values[i], type: /_residential/i.test(id) ? 'apartment' : 'generic' });
        }
      }
      previous = { time, values, blanks };
    }
  } finally { await input.return(undefined); }
  if (!selected) throw importError('The OPSD file has no valid hourly UTC records.');
  const present = new Set(rows.map((row) => row.id));
  const imported = new Set(chosen.filter((id) => present.has(id)).slice(0, limit));
  const warnings = ['Only grid-import registers become building demand. Solar generation and individual equipment meters remain outside the demand model.',
    'Residential source labels use the apartment asset. Other sites use the generic category.'];
  if (resets) warnings.push(`Skipped ${resets} decreasing intervals due to meter resets or register corrections.`);
  if (missing) warnings.push(`Skipped ${missing} intervals with missing values or non-hourly gaps.`);
  return energyResult('Open Power System Data — Household Data', 'CSV', 'Cumulative grid import (kWh)', rows.filter((row) => imported.has(row.id)),
    sourceRows, available, earliest, latest, selected, warnings,
    ['Read utc_timestamp', 'Subtract consecutive hourly meter readings', 'Convert site columns to hourly rows'],
    invalid + resets, missing);
}

function localOffset(time: number) {
  const label = lisbon.formatToParts(new Date(time)).find((part) => part.type === 'timeZoneName')?.value;
  if (label === 'GMT') return 0;
  const parts = /^GMT([+-])(\d+)(?::(\d+))?$/.exec(label ?? '');
  if (!parts) throw importError('Unable to resolve the Portugal time zone.');
  return (parts[1] === '+' ? 1 : -1) * (Number(parts[2]) * HOUR + Number(parts[3] ?? 0) * 60_000);
}

async function uci(path: string, archive: boolean, selection: Selection) {
  const input = linesFrom(archive ? Readable.from(zipBytes(path), { objectMode: false }) : createReadStream(path));
  try {
    const header = fields(trimHeader((await input.next()).value ?? ''), ';');
    const clients = header.slice(1);
    if (!clients.length || clients.some((id) => !/^MT_\d+$/.test(id)) || new Set(clients).size !== clients.length) {
      throw importError('Expected the original semicolon-delimited UCI table with unique MT_ client columns.');
    }
    const { limit, requested } = selectSites(selection, clients);
    const chosen = requested ?? clients;
    const indices = chosen.map((id) => clients.indexOf(id) + 1);
    const buckets = new Map<number, number[][]>();
    const offsets = new Map<number, number | null>();
    let start = Infinity, end = -Infinity, sourceRows = 0, invalid = 0, skippedDst = 0;
    let window: Interval | undefined;
    for await (const line of input) {
      sourceRows++;
      const semicolon = line.indexOf(';');
      const stamp = line.slice(0, semicolon).trim().replace(/^"(.*)"$/, '$1');
      const time = /^\d{4}-\d\d-\d\d [0-2]\d:[0-5]\d:00$/.test(stamp)
        ? exactUtc(stamp.replace(' ', 'T') + 'Z') - QUARTER : NaN;
      if (!Number.isFinite(time) || time % QUARTER) { invalid++; continue; }
      const day = Math.floor(time / DAY) * DAY;
      if (!offsets.has(day)) {
        const offset = localOffset(day);
        offsets.set(day, offset === localOffset(day + DAY) ? offset : null);
      }
      const shift = offsets.get(day);
      if (shift == null) { skippedDst++; continue; }
      const utc = time - shift;
      start = Math.min(start, utc);
      end = Math.max(end, utc);
      window ??= selectedWindow(selection, utc);
      if (utc < window.start || utc >= window.end) continue;
      const hour = Math.floor(utc / HOUR) * HOUR;
      const quarter = (utc - hour) / QUARTER;
      const values = buckets.get(hour) ?? new Array<number[]>(4);
      buckets.set(hour, values);
      if (values[quarter]) { invalid++; values[quarter] = []; continue; }
      const cells = fields(line, ';');
      if (cells.length !== header.length) { invalid++; values[quarter] = []; continue; }
      values[quarter] = indices.map((index) => amount(cells[index], true));
    }
    if (!window) throw importError('No valid UCI quarter-hour timestamps.');
    const rowsByClient = chosen.map(() => [] as Row[]);
    const missingByClient = chosen.map(() => 0);
    for (const [time, values] of buckets) {
      for (let i = 0; i < chosen.length; i++) {
        const quarters = [0, 1, 2, 3].map((q) => values[q]?.[i]);
        if (quarters.some((n) => !Number.isFinite(n))) { missingByClient[i]++; continue; }
        rowsByClient[i].push({ id: chosen[i], time, kwh: quarters.reduce((sum, n) => sum + n * 0.25, 0), type: 'generic' });
      }
    }
    const picked = chosen.map((_, i) => i).filter((i) => requested || rowsByClient[i].some((row) => row.kwh > 0)).slice(0, limit);
    const missing = picked.reduce((sum, index) => sum + missingByClient[index], 0);
    const warnings = ['UCI clients use the generic building category. Automatic selection skips clients with no positive load in the chosen window.'];
    if (skippedDst) warnings.push(`Excluded ${skippedDst} source rows on Lisbon daylight-saving transition dates because the published day uses padded or merged readings.`);
    if (missing) warnings.push(`Skipped ${missing} site-hours with missing, duplicate, or invalid quarters.`);
    return energyResult('UCI Electricity Load Diagrams', archive ? 'ZIP / semicolon TXT' : 'Semicolon TXT',
      '15-minute average power (kW)', picked.flatMap((index) => rowsByClient[index]), sourceRows,
      clients, start, end, window, warnings, ['Read decimal commas', 'Convert Portuguese local quarter ends to UTC',
        'Multiply kW by 0.25 hours; sum four valid quarters per hourly kWh observation'], invalid, missing);
  } finally { await input.return(undefined); }
}

function object(value: unknown): JsonRecord {
  return value && typeof value === 'object' ? value as JsonRecord : {};
}
function identifier(value: unknown) {
  return typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
}
function acnDate(value: unknown) {
  if (typeof value !== 'string' || !/(?:GMT|Z|[+-]\d{2}:?\d{2})$/i.test(value.trim())) return NaN;
  return Date.parse(value);
}

async function acn(path: string) {
  if ((await stat(path)).size > MAX_JSON) throw importError('ACN JSON exceeds 32 MiB. Export a shorter date range.', 413);
  let json: unknown;
  try { json = JSON.parse(trimHeader(await readFile(path, 'utf8'))); }
  catch { throw importError('Invalid or incomplete JSON file.'); }
  const records = Array.isArray(json) ? json : object(json)._items;
  if (!Array.isArray(records) || !records.some((item) => 'connectionTime' in object(item) && 'kWhDelivered' in object(item))) {
    throw importError('Expected an original Caltech ACN JSON session array or API _items export.');
  }
  type Session = { session_id: string; site_id: string | null; station_id: string | null; space_id: string | null;
    connected_at: string; disconnected_at: string; charging_done_at: string | null; delivered_kwh: number;
    measured_current?: { timestamp: string; amperes: number }[] };
  const sessions = new Map<string, Session>();
  let invalid = 0, missing = 0, duplicates = 0, invalidSamples = 0;
  for (const entry of records) {
    const record = object(entry);
    const id = identifier(record.sessionID) || identifier(record._id);
    const connected = acnDate(record.connectionTime), disconnected = acnDate(record.disconnectTime);
    const kwh = typeof record.kWhDelivered === 'number' ? record.kWhDelivered : amount(identifier(record.kWhDelivered));
    if (!id || !Number.isFinite(connected) || !Number.isFinite(disconnected) || disconnected <= connected ||
        !Number.isFinite(kwh) || kwh < 0) { invalid++; continue; }
    let done = acnDate(record.doneChargingTime);
    if (record.doneChargingTime && (!(done >= connected) || done > disconnected)) { invalidSamples++; done = NaN; }
    const site_id = identifier(record.siteID) || null;
    const station_id = identifier(record.stationID) || null;
    const space_id = identifier(record.spaceID) || null;
    if (!site_id || !station_id || !space_id || !Number.isFinite(done)) missing++;
    const key = JSON.stringify([site_id, id]);
    if (sessions.has(key)) { duplicates++; continue; }
    const series = object(record.chargingCurrent);
    const times = series.timestamps, values = series.current;
    const samples = new Map<number, number>();
    if (Array.isArray(times) && Array.isArray(values)) {
      invalidSamples += Math.abs(times.length - values.length);
      for (let i = 0; i < Math.min(times.length, values.length); i++) {
        const time = acnDate(times[i]), current = values[i];
        if (time >= connected && time <= disconnected && typeof current === 'number' && Number.isFinite(current) && current >= 0 && !samples.has(time)) {
          samples.set(time, current);
        } else invalidSamples++;
      }
    }
    sessions.set(key, { session_id: id, site_id, station_id, space_id, connected_at: iso(connected),
      disconnected_at: iso(disconnected), charging_done_at: Number.isFinite(done) ? iso(done) : null, delivered_kwh: kwh,
      ...(samples.size ? { measured_current: [...samples].sort(([a], [b]) => a - b)
        .map(([time, amperes]) => ({ timestamp: iso(time), amperes })) } : {}) });
  }
  const rows = [...sessions.values()].sort((a, b) => a.connected_at.localeCompare(b.connected_at));
  if (!rows.length) throw importError('The ACN file contains no valid charging sessions.');
  const sampleCount = rows.reduce((sum, row) => sum + (row.measured_current?.length ?? 0), 0);
  const stations = new Set(rows.filter((row) => row.station_id).map((row) => JSON.stringify([row.site_id, row.station_id])));
  return { kind: 'charging_sessions' as const, sessions: rows, metadata: {
    source: 'Caltech ACN-Data', format: 'JSON', units: sampleCount ? 'Session kWh; measured charging current (A)' : 'Delivered energy per session (kWh)',
    source_row_count: records.length, row_count: rows.length, time_range: { start: rows[0].connected_at,
      end: rows.reduce((last, row) => row.disconnected_at > last ? row.disconnected_at : last, '') },
    site_count: new Set(rows.map((row) => row.site_id).filter(Boolean)).size, station_count: stations.size,
    measured_sample_count: sampleCount, invalid_count: invalid + duplicates, missing_count: missing,
    forecast_ready_sites: 0, steps: ['Normalize session timestamps to UTC', 'Keep measured session energy and available current samples'],
    warnings: [
      'Sessions are stored separately from building demand and the synthetic EV simulation. Session energy is not an hourly load.',
      sampleCount ? 'Measured current is retained in amperes. No power or energy is inferred without electrical measurements.'
        : 'No measured current time series was present. Only session-level observations are available.',
      'Battery capacity and state of charge are not inferred.',
      ...(duplicates ? [`Skipped ${duplicates} duplicate session identifiers.`] : []),
      ...(invalidSamples ? [`Skipped ${invalidSamples} invalid charging completion timestamps or measured samples.`] : []),
    ],
  } };
}

export async function inspectResearchFile(path: string, name: string, selection: Selection = {}) {
  const file = await open(path, 'r');
  const head = Buffer.alloc(64 * 1024);
  let count: number;
  try { count = (await file.read(head, 0, head.length, 0)).bytesRead; }
  finally { await file.close(); }
  const prefix = trimHeader(head.toString('utf8', 0, count)).trimStart();
  if (head.subarray(0, 2).toString() === 'PK' || /\.zip$/i.test(name)) return uci(path, true, selection);
  if (/^[\[{]/.test(prefix) || /\.json$/i.test(name)) return acn(path);
  const header = prefix.split(/\r?\n/, 1)[0];
  if (/^(?:"?utc_timestamp"?),/i.test(header) && /_grid_import"?(?:,|$)/i.test(header + ',')) return opsd(path, selection);
  if (/;\s*"?MT_\d+/i.test(header)) return uci(path, false, selection);
  return null;
}

