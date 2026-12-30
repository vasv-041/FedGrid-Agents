import type { User } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  OperationType,
  db,
  handleFirestoreError,
} from './config';

const ID_RE = /^[a-zA-Z0-9_\-]+$/;
const VALID_CATEGORIES = new Set(['apartment', 'mall', 'office', 'public_hub']);
const VALID_STATUSES = new Set(['active', 'maintenance', 'inactive']);
const VALID_CONNECTORS = new Set(['CCS2', 'Type2', 'CHAdeMO']);
const VALID_NODE_TYPES = new Set([
  'apartment',
  'office',
  'mall',
  'charging_station',
  'industrial',
  'generic',
]);
const VALID_POLICIES = new Set(['cost_first', 'green_first', 'battery_preserving']);

function sanitizeId(raw: string, fallback = 'item'): string {
  const cleaned = String(raw || fallback)
    .replace(/[^a-zA-Z0-9_\-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 128);
  return ID_RE.test(cleaned) && cleaned.length > 0 ? cleaned : fallback;
}

function clampStr(raw: unknown, maxLen: number, fallback = ''): string {
  return String(raw ?? fallback).trim().slice(0, maxLen);
}

function clampNum(raw: unknown, min: number, max: number, fallback = 0): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export interface SyncStatus {
  stationCount: number;
  bayCount: number;
  datasetCount: number;
  nodeCount: number;
  frameCount: number;
  totalEnergyRows: number;
  syncedBy: string;
  syncedAt: string | null;
}

export interface FirestoreStationSummary {
  id: string;
  name: string;
  category: string;
  address: string;
  totalBays: number;
  gridCapacityKw: number;
  maxBayKw: number;
  connectorTypes: string[];
  tariffPerKwh: number;
  openHour: number;
  closeHour: number;
  status: string;
}

export interface FirestoreDatasetSummary {
  id: string;
  name: string;
  kind: string;
  description: string;
  totalRows: number;
  nodeCount: number;
  gridCapacityKw: number;
  sourcePath?: string;
  timeRangeStart?: string;
  timeRangeEnd?: string;
}

export interface FirestoreSimulationRun {
  id: string;
  ownerId: string;
  datasetId: string;
  speedLabel: string;
  simElapsedHours: number;
  completedHandovers: number;
  activeVehicles: number;
  status: 'running' | 'completed';
}

export async function syncUserProfile(user: User): Promise<void> {
  if (!user.uid || !user.email || !user.emailVerified) return;
  const uid = sanitizeId(user.uid, 'user');
  const path = `users/${uid}`;
  const ref = doc(db, 'users', uid);
  try {
    const existing = await getDoc(ref);
    const displayName = clampStr(user.displayName || user.email.split('@')[0], 120, 'Driver');
    const photoUrl = clampStr(user.photoURL || '', 500);
    if (!existing.exists()) {
      await setDoc(ref, {
        ownerId: uid,
        displayName,
        email: clampStr(user.email, 200),
        ...(photoUrl ? { photoUrl } : {}),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(
        ref,
        {
          ownerId: uid,
          displayName,
          email: clampStr(existing.data().email || user.email, 200),
          ...(photoUrl ? { photoUrl } : {}),
          createdAt: existing.data().createdAt,
          updatedAt: serverTimestamp(),
        },
        { merge: false }
      );
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function loadSyncStatusFromFirestore(): Promise<SyncStatus | null> {
  const path = 'dataset_sync_meta/current';
  try {
    const snap = await getDoc(doc(db, 'dataset_sync_meta', 'current'));
    if (!snap.exists()) return null;
    const d = snap.data();
    const syncedAtVal = d.syncedAt?.toDate ? d.syncedAt.toDate().toISOString() : null;
    return {
      stationCount: Number(d.stationCount || 0),
      bayCount: Number(d.bayCount || 0),
      datasetCount: Number(d.datasetCount || 0),
      nodeCount: Number(d.nodeCount || 0),
      frameCount: Number(d.frameCount || 0),
      totalEnergyRows: Number(d.totalEnergyRows || 0),
      syncedBy: String(d.syncedBy || ''),
      syncedAt: syncedAtVal,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function loadStationsFromFirestore(): Promise<FirestoreStationSummary[]> {
  const path = 'stations';
  try {
    const q = query(
      collection(db, path),
      where('status', 'in', ['active', 'maintenance', 'inactive']),
      limit(50)
    );
    const snap = await getDocs(q);
    return snap.docs.map((docSnap) => {
      const d = docSnap.data();
      return {
        id: String(d.id || docSnap.id),
        name: String(d.name || ''),
        category: String(d.category || 'mall'),
        address: String(d.address || ''),
        totalBays: Number(d.totalBays || 0),
        gridCapacityKw: Number(d.gridCapacityKw || 0),
        maxBayKw: Number(d.maxBayKw || 0),
        connectorTypes: Array.isArray(d.connectorTypes) ? d.connectorTypes.map(String) : [],
        tariffPerKwh: Number(d.tariffPerKwh || 0),
        openHour: Number(d.openHour ?? 0),
        closeHour: Number(d.closeHour ?? 24),
        status: String(d.status || 'active'),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function loadDatasetsFromFirestore(): Promise<FirestoreDatasetSummary[]> {
  const path = 'datasets';
  try {
    const q = query(
      collection(db, path),
      where('kind', 'in', ['energy_timeseries', 'ev_stations', 'simulation_config', 'acn_sessions']),
      limit(50)
    );
    const snap = await getDocs(q);
    return snap.docs.map((docSnap) => {
      const d = docSnap.data();
      return {
        id: String(d.id || docSnap.id),
        name: String(d.name || ''),
        kind: String(d.kind || ''),
        description: String(d.description || ''),
        totalRows: Number(d.totalRows || 0),
        nodeCount: Number(d.nodeCount || 0),
        gridCapacityKw: Number(d.gridCapacityKw || 0),
        sourcePath: d.sourcePath ? String(d.sourcePath) : undefined,
        timeRangeStart: d.timeRangeStart ? String(d.timeRangeStart) : undefined,
        timeRangeEnd: d.timeRangeEnd ? String(d.timeRangeEnd) : undefined,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function loadMySimulationRunsFromFirestore(user: User): Promise<FirestoreSimulationRun[]> {
  if (!user?.uid) return [];
  const path = 'simulation_runs';
  try {
    const q = query(
      collection(db, path),
      where('ownerId', '==', user.uid),
      limit(20)
    );
    const snap = await getDocs(q);
    return snap.docs.map((docSnap) => {
      const d = docSnap.data();
      return {
        id: docSnap.id,
        ownerId: String(d.ownerId || ''),
        datasetId: String(d.datasetId || ''),
        speedLabel: String(d.speedLabel || ''),
        simElapsedHours: Number(d.simElapsedHours || 0),
        completedHandovers: Number(d.completedHandovers || 0),
        activeVehicles: Number(d.activeVehicles || 0),
        status: d.status === 'completed' ? 'completed' : 'running',
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveSimulationRunToFirestore(
  user: User,
  payload: {
    runId: string;
    datasetId?: string;
    speedLabel: string;
    simElapsedHours: number;
    completedHandovers: number;
    activeVehicles: number;
    status?: 'running' | 'completed';
  }
): Promise<string> {
  const runId = sanitizeId(payload.runId, `run_${Date.now()}`);
  const datasetId = sanitizeId(payload.datasetId || 'sample_energy_csv', 'sample_energy_csv');
  const path = `simulation_runs/${runId}`;
  try {
    await setDoc(doc(db, 'simulation_runs', runId), {
      ownerId: sanitizeId(user.uid, 'user'),
      datasetId,
      speedLabel: clampStr(payload.speedLabel || '1 hr = 1 min', 40, '1 hr = 1 min'),
      simElapsedHours: clampNum(payload.simElapsedHours, 0, 100000, 0),
      completedHandovers: Math.round(clampNum(payload.completedHandovers, 0, 100000, 0)),
      activeVehicles: Math.round(clampNum(payload.activeVehicles, 0, 1000, 0)),
      status: payload.status === 'running' ? 'running' : 'completed',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return runId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

/**
 * Push all currently active EV stations, physical bays, energy dataset catalog,
 * site agent nodes, 24 sampled hourly simulation frames, plaza config, and sync
 * sentinel into Cloud Firestore using atomic batched writes.
 */
export async function pushAllDatasetsToFirestore(user: User): Promise<SyncStatus> {
  const uid = sanitizeId(user.uid, 'admin');
  const [stationsRes, envRes] = await Promise.all([
    fetch('/api/stations/dataset'),
    fetch('/api/environment'),
  ]);
  if (!stationsRes.ok) {
    throw new Error(`Could not read EV stations dataset (HTTP ${stationsRes.status}).`);
  }
  if (!envRes.ok) {
    throw new Error(`Could not read energy simulation dataset (HTTP ${envRes.status}).`);
  }

  const stationsData = await stationsRes.json();
  const envData = await envRes.json();
  const stationsList: any[] = Array.isArray(stationsData?.stations) ? stationsData.stations : [];
  const nodesList: any[] = Array.isArray(envData?.nodes) ? envData.nodes : [];
  const allFrames: any[] = Array.isArray(envData?.playback_frames) ? envData.playback_frames : [];

  // Sample up to 24 evenly-spaced hourly frames to cover a full day cycle within quota
  const targetFrames = Math.min(24, allFrames.length);
  const sampledFrames: Array<{ idx: number; frame: any }> = [];
  if (targetFrames > 0) {
    const stride = allFrames.length / targetFrames;
    for (let i = 0; i < targetFrames; i += 1) {
      const idx = Math.min(allFrames.length - 1, Math.floor(i * stride));
      sampledFrames.push({ idx, frame: allFrames[idx] });
    }
  }

  const energyDatasetId = 'sample_energy_csv';
  const stationsDatasetId = 'ev_stations_v1';
  const plazaDatasetId = 'simulation_plaza_config';
  let bayCount = 0;

  try {
    // Batch 1: Stations + Bays
    const stationBatch = writeBatch(db);
    for (const s of stationsList) {
      const stationId = sanitizeId(s.id, 'station');
      const connectors = (Array.isArray(s.connector_types) ? s.connector_types : ['CCS2'])
        .map((c: unknown) => String(c))
        .filter((c: string) => VALID_CONNECTORS.has(c))
        .slice(0, 6);
      const category = VALID_CATEGORIES.has(s.category) ? s.category : 'mall';
      const status = VALID_STATUSES.has(s.status) ? s.status : 'active';
      const totalBays = Math.round(clampNum(s.total_bays, 1, 100, 1));

      stationBatch.set(doc(db, 'stations', stationId), {
        id: stationId,
        name: clampStr(s.name, 160, stationId),
        category,
        address: clampStr(s.address, 240, 'City EV Hub'),
        totalBays,
        gridCapacityKw: clampNum(s.grid_capacity_kw, 1, 10000, 50),
        maxBayKw: clampNum(s.max_bay_kw, 1, 1000, 22),
        connectorTypes: connectors.length > 0 ? connectors : ['CCS2'],
        tariffPerKwh: clampNum(s.tariff_per_kwh, 0, 1000, 10),
        openHour: clampNum(s.open_hour, 0, 24, 0),
        closeHour: clampNum(s.close_hour, 0, 24, 24),
        status,
        updatedBy: uid,
        updatedAt: serverTimestamp(),
      });

      const bays: any[] = Array.isArray(s.bays) ? s.bays : [];
      for (const b of bays) {
        const bayId = sanitizeId(String(b.bay_id || '').toLowerCase().replace(/\s+/g, '-'), 'bay-01');
        const connectorType = VALID_CONNECTORS.has(b.connector_type) ? b.connector_type : 'CCS2';
        stationBatch.set(doc(db, 'stations', stationId, 'bays', bayId), {
          bayId,
          label: clampStr(b.bay_id || bayId, 64, bayId),
          stationId,
          connectorType,
          maxKw: clampNum(b.max_kw, 1, 1000, s.max_bay_kw || 22),
          updatedBy: uid,
          updatedAt: serverTimestamp(),
        });
        bayCount += 1;
      }
    }
    await stationBatch.commit();

    // Batch 2: Dataset Catalog + Nodes + Sampled Frames + Sync Sentinel
    const datasetBatch = writeBatch(db);
    const totalEnergyRows = Math.round(clampNum(envData?.total_rows, 0, 10000000, 0));
    const gridCapacityKw = clampNum(
      envData?.grid_capacity_kw ?? envData?.grid_capacity_kwh,
      0,
      1000000,
      0
    );

    datasetBatch.set(doc(db, 'datasets', energyDatasetId), {
      id: energyDatasetId,
      name: clampStr(envData?.dataset_name || 'sample_energy.csv', 160, 'sample_energy.csv'),
      kind: 'energy_timeseries',
      description: 'Hourly multi-site energy load dataset powering FedGrid 3D simulation, FL training, and negotiation.',
      totalRows: totalEnergyRows,
      nodeCount: nodesList.length,
      gridCapacityKw,
      sourceHash: clampStr(envData?.data_provenance?.upload_sha256 || '', 128),
      timeRangeStart: clampStr(envData?.time_range?.start || '', 64),
      timeRangeEnd: clampStr(envData?.time_range?.end || '', 64),
      sourcePath: '/datasets/sample_energy.csv',
      updatedBy: uid,
      updatedAt: serverTimestamp(),
    });

    datasetBatch.set(doc(db, 'datasets', stationsDatasetId), {
      id: stationsDatasetId,
      name: 'ev_stations.json',
      kind: 'ev_stations',
      description: 'Real-time EV charging stations catalog (apartments, malls, offices, highway hub) and bay ratings.',
      totalRows: stationsList.length,
      nodeCount: bayCount,
      gridCapacityKw: stationsList.reduce((sum, s) => sum + Number(s.grid_capacity_kw || 0), 0),
      sourcePath: '/datasets/ev_stations.json',
      updatedBy: uid,
      updatedAt: serverTimestamp(),
    });

    datasetBatch.set(doc(db, 'datasets', plazaDatasetId), {
      id: plazaDatasetId,
      name: '3D Simulation Plaza Config',
      kind: 'simulation_config',
      description: '4–8 bay 3D plaza presets, speed-run ratios (1 hr = 10s / 1m / 1m30s), and adaptive EV scheduler rules.',
      totalRows: bayCount,
      nodeCount: 4,
      gridCapacityKw: 400,
      sourcePath: '/datasets/ev_stations.csv',
      updatedBy: uid,
      updatedAt: serverTimestamp(),
    });

    for (const node of nodesList) {
      const nodeId = sanitizeId(node.id, 'node');
      const nodeType = VALID_NODE_TYPES.has(node.node_type) ? node.node_type : 'generic';
      const policy = VALID_POLICIES.has(node.policy) ? node.policy : 'green_first';
      datasetBatch.set(doc(db, 'datasets', energyDatasetId, 'nodes', nodeId), {
        nodeId,
        datasetId: energyDatasetId,
        nodeType,
        avgKwh: clampNum(node.avg_kwh, 0, 1000000, 0),
        peakKwh: clampNum(node.peak_kwh, 0, 1000000, 0),
        minKwh: clampNum(node.min_kwh, 0, 1000000, 0),
        sampleCount: Math.round(clampNum(node.sample_count, 0, 10000000, 0)),
        chargerCount: Math.round(clampNum(node.charger_count, 0, 1000, 0)),
        batteryCapacityKwh: clampNum(node.battery_capacity_kwh, 0, 1000000, 0),
        policy,
        updatedBy: uid,
        updatedAt: serverTimestamp(),
      });
    }

    for (const { idx, frame } of sampledFrames) {
      const frameId = `frame_${String(idx).padStart(4, '0')}`;
      const rawLoads = frame?.loads && typeof frame.loads === 'object' ? frame.loads : {};
      const loads: Record<string, number> = {};
      let totalLoadKw = 0;
      for (const [k, v] of Object.entries(rawLoads).slice(0, 100)) {
        const cleanVal = clampNum(v, 0, 1000000, 0);
        loads[sanitizeId(k, 'site')] = Number(cleanVal.toFixed(2));
        totalLoadKw += cleanVal;
      }
      datasetBatch.set(doc(db, 'datasets', energyDatasetId, 'frames', frameId), {
        frameIndex: idx,
        datasetId: energyDatasetId,
        timestamp: clampStr(frame?.timestamp || new Date().toISOString(), 64),
        totalLoadKw: Number(clampNum(totalLoadKw, 0, 1000000, 0).toFixed(2)),
        loads,
        updatedBy: uid,
        updatedAt: serverTimestamp(),
      });
    }

    datasetBatch.set(doc(db, 'dataset_sync_meta', 'current'), {
      stationCount: stationsList.length,
      bayCount,
      datasetCount: 3,
      nodeCount: nodesList.length,
      frameCount: sampledFrames.length,
      totalEnergyRows,
      syncedBy: uid,
      syncedAt: serverTimestamp(),
    });

    await datasetBatch.commit();

    return {
      stationCount: stationsList.length,
      bayCount,
      datasetCount: 3,
      nodeCount: nodesList.length,
      frameCount: sampledFrames.length,
      totalEnergyRows,
      syncedBy: uid,
      syncedAt: new Date().toISOString(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'stations+datasets');
  }
}
