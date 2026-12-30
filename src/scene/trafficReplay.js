const columns = ['vehicle_id', 'global_time', 'local_x', 'local_y', 'v_class', 'v_length', 'v_width', 'location'];
const classes = { 1: 'Motorcycle', 2: 'Auto', 3: 'Truck' };
const feetToMetres = 0.3048;

function fields(line) {
  return Array.from(line.matchAll(/(?:^|,)("(?:[^"]|"")*"|[^,]*)/g), ([, value]) =>
    value.trim().replace(/^"|"$/g, '').replaceAll('""', '"'));
}

export async function inspectTraffic(file) {
  if (!/\.csv$/i.test(file.name)) return null;
  const header = (await file.slice(0, 8192).text()).split(/\r?\n/, 1)[0];
  const names = fields(header).map((name) => name.toLowerCase());
  if (!columns.every((name) => names.includes(name))) return null;
  if (file.size > 12 * 1024 * 1024) throw new Error('Use a bounded NGSIM export up to 12 MB for browser replay.');
  const rows = (await file.text()).split(/\r?\n/).slice(1).filter((line) => line.trim());
  const indices = columns.map((name) => names.indexOf(name));
  const sites = new Map();
  let discarded = 0;
  for (const row of rows) {
    const values = fields(row);
    const [id, timestamp, lateral, longitudinal, type, length, width, location] = indices.map((i) => values[i]);
    const numbers = [timestamp, lateral, longitudinal, length, width].map((value) => value ? Number(value) : NaN);
    const [time, x, y, vehicleLength, vehicleWidth] = numbers;
    if (!id || !location || !classes[type] || numbers.some((n) => !Number.isFinite(n)) ||
        time <= 0 || time > 8.64e15 || vehicleLength <= 0 || vehicleWidth <= 0) {
      discarded++;
      continue;
    }
    if (!sites.has(location)) sites.set(location, new Map());
    const tracks = sites.get(location);
    if (!tracks.has(id)) tracks.set(id, { id, category: classes[type], length: vehicleLength * feetToMetres,
      width: vehicleWidth * feetToMetres, samples: [] });
    const track = tracks.get(id);
    // NGSIM records the front centre. Render the visual vehicle around its centre.
    track.samples.push([time, x * feetToMetres, (y - vehicleLength / 2) * feetToMetres]);
  }
  if (!sites.size) throw new Error('No usable NGSIM trajectory observations were found.');
  return { filename: file.name, records: rows.length, discarded, sites: Array.from(sites, ([name, tracks]) => ({
    name, tracks: Array.from(tracks.values(), (track) => ({
      ...track, samples: track.samples.sort((a, b) => a[0] - b[0]),
    })),
  })) };
}

export function positionAt(samples, time) {
  if (time < samples[0][0] || time > samples.at(-1)[0]) return null;
  let low = 0;
  let high = samples.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >>> 1;
    if (samples[mid][0] <= time) low = mid;
    else high = mid - 1;
  }
  const [from, x, z] = samples[low];
  const [to, nextX, nextZ] = samples[low + 1] ?? samples[low];
  if (to - from > 500 && time !== from) return null;
  const fraction = to > from ? (time - from) / (to - from) : 0;
  const previous = samples[Math.max(0, low - 1)];
  const dx = to > from ? nextX - x : x - previous[1];
  const dz = to > from ? nextZ - z : z - previous[2];
  return [x + (nextX - x) * fraction, z + (nextZ - z) * fraction, Math.atan2(dx, dz)];
}
