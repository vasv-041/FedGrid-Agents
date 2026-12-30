export function historicalLayout(sessions) {
  const spaces = new Map();
  for (const session of sessions) {
    const id = session.space_id || session.station_id;
    if (!id) continue;
    const key = JSON.stringify([session.site_id, session.space_id ? 'space' : 'station', id]);
    if (!spaces.has(key)) spaces.set(key, { key, id, sessions: [] });
    spaces.get(key).sessions.push(session);
  }
  const cols = Math.max(1, Math.ceil(Math.sqrt(spaces.size)));
  const rows = Math.max(1, Math.ceil(spaces.size / cols));
  const bays = Array.from(spaces.values()).sort((a, b) => a.key.localeCompare(b.key)).map((bay, index) => ({
    ...bay, x: (index % cols - (cols - 1) / 2) * 3.5, z: (Math.floor(index / cols) - (rows - 1) / 2) * 8,
    sessions: bay.sessions.map((item) => ({
      ...item, startMs: Date.parse(item.connected_at), endMs: Date.parse(item.disconnected_at),
      doneMs: item.charging_done_at ? Date.parse(item.charging_done_at) : Date.parse(item.disconnected_at),
    })).sort((a, b) => a.startMs - b.startMs),
  }));
  const overlapCount = bays.reduce((total, bay) => {
    let peak = -Infinity;
    for (const session of bay.sessions) {
      if (session.startMs < peak) total++;
      peak = Math.max(peak, session.endMs);
    }
    return total;
  }, 0);
  return { bays, cols, rows, overlapCount,
    unmapped: sessions.length - bays.reduce((sum, bay) => sum + bay.sessions.length, 0) };
}

export function replayBayAt(bay, time, motionWindow = 120_000) {
  // Prefer the earlier connected vehicle if the source reports overlapping occupancy.
  const connected = bay.sessions.find((s) => s.startMs <= time && time < s.endMs);
  if (connected) return { session: connected, z: bay.z, yaw: 0,
    status: time < connected.doneMs ? 'Connected' : 'Charging ended · still parked' };
  const departing = bay.sessions.findLast((s) => time >= s.endMs && time < s.endMs + motionWindow);
  if (departing) return { session: departing, z: bay.z - 4 * (time - departing.endMs) / motionWindow,
    yaw: Math.PI, status: 'Departure visualization' };
  const arriving = bay.sessions.find((s) => time < s.startMs && time >= s.startMs - motionWindow);
  return arriving ? { session: arriving, z: bay.z - 4 * (arriving.startMs - time) / motionWindow,
    yaw: 0, status: 'Arrival visualization' } : null;
}

export function measuredCurrentAt(session, time) {
  return session?.measured_current?.findLast((sample) => Date.parse(sample.timestamp) <= time) ?? null;
}
