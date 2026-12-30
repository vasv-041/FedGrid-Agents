import { and, asc, eq, sql } from 'drizzle-orm';
import { db } from './index.ts';
import {
  chargingSlots,
  datasetNodes,
  datasets,
  demoUsers,
  simulationFrames,
  simulationRuns,
  stationBays,
  stations,
  users,
} from './schema.ts';

function wrapDbError(label: string, error: unknown): never {
  console.error(`Database error (${label}):`, error);
  throw new Error('Database query failed. Please try again later.', { cause: error });
}

export async function getOrCreateUser(
  uid: string,
  email: string,
  displayName?: string,
  photoUrl?: string | null
) {
  try {
    const cleanName = (displayName || email.split('@')[0] || 'Driver').trim().slice(0, 120);
    const result = await db
      .insert(users)
      .values({
        uid,
        email,
        displayName: cleanName,
        photoUrl: photoUrl || null,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email,
          displayName: cleanName,
          photoUrl: photoUrl || null,
          updatedAt: new Date(),
        },
      })
      .returning({
        id: users.id,
        uid: users.uid,
        email: users.email,
        displayName: users.displayName,
        photoUrl: users.photoUrl,
        role: users.role,
      });
    return result[0];
  } catch (error) {
    wrapDbError('getOrCreateUser', error);
  }
}

export async function getCloudOverview() {
  try {
    const [
      stationCountRows,
      bayCountRows,
      demoUserCountRows,
      datasetCountRows,
      nodeCountRows,
      frameCountRows,
      slotStatusRows,
      runCountRows,
    ] = await Promise.all([
      db.select({ count: sql<number>`count(*)::int` }).from(stations),
      db.select({ count: sql<number>`count(*)::int` }).from(stationBays),
      db.select({ count: sql<number>`count(*)::int` }).from(demoUsers),
      db.select({ count: sql<number>`count(*)::int` }).from(datasets),
      db.select({ count: sql<number>`count(*)::int` }).from(datasetNodes),
      db.select({ count: sql<number>`count(*)::int` }).from(simulationFrames),
      db
        .select({
          status: chargingSlots.status,
          count: sql<number>`count(*)::int`,
        })
        .from(chargingSlots)
        .groupBy(chargingSlots.status),
      db.select({ count: sql<number>`count(*)::int` }).from(simulationRuns),
    ]);

    const statusCounts: Record<string, number> = {};
    for (const row of slotStatusRows) {
      statusCounts[row.status] = Number(row.count || 0);
    }

    return {
      stationCount: stationCountRows[0]?.count ?? 0,
      bayCount: bayCountRows[0]?.count ?? 0,
      demoUserCount: demoUserCountRows[0]?.count ?? 0,
      datasetCount: datasetCountRows[0]?.count ?? 0,
      nodeCount: nodeCountRows[0]?.count ?? 0,
      frameCount: frameCountRows[0]?.count ?? 0,
      bookedSlotCount: (statusCounts.booked ?? 0) + (statusCounts.charging ?? 0),
      availableSlotCount: statusCounts.available ?? 0,
      completedSlotCount: statusCounts.completed ?? 0,
      simulationRunCount: runCountRows[0]?.count ?? 0,
    };
  } catch (error) {
    wrapDbError('getCloudOverview', error);
  }
}

export async function listStations() {
  try {
    return await db.select().from(stations).orderBy(asc(stations.name));
  } catch (error) {
    wrapDbError('listStations', error);
  }
}

export async function listStationBays(stationId: string) {
  try {
    return await db
      .select({
        id: stationBays.id,
        stationId: stationBays.stationId,
        bayId: stationBays.bayId,
        label: stationBays.label,
        connectorType: stationBays.connectorType,
        maxKw: stationBays.maxKw,
      })
      .from(stationBays)
      .where(eq(stationBays.stationId, stationId))
      .orderBy(asc(stationBays.label));
  } catch (error) {
    wrapDbError('listStationBays', error);
  }
}

export async function listStationSlots(stationId: string, statusFilter?: string) {
  try {
    const validStatus =
      statusFilter && ['available', 'booked', 'charging', 'completed'].includes(statusFilter)
        ? statusFilter
        : null;
    const whereClause = validStatus
      ? and(eq(chargingSlots.stationId, stationId), eq(chargingSlots.status, validStatus))
      : eq(chargingSlots.stationId, stationId);

    return await db
      .select()
      .from(chargingSlots)
      .where(whereClause)
      .orderBy(asc(chargingSlots.slotDate), asc(chargingSlots.slotStartLabel), asc(chargingSlots.bayLabel));
  } catch (error) {
    wrapDbError('listStationSlots', error);
  }
}

export async function updateSlotBookingStatus(
  slotId: string,
  nextStatus: 'available' | 'booked',
  bookedByName: string
) {
  try {
    const existingRows = await db
      .select()
      .from(chargingSlots)
      .where(eq(chargingSlots.id, slotId))
      .limit(1);
    const existing = existingRows[0];
    if (!existing) return null;

    if (nextStatus === 'available') {
      const updated = await db
        .update(chargingSlots)
        .set({
          status: 'available',
          bookedByUserId: null,
          bookedByName: null,
          vehicleLabel: null,
          tokenCode: null,
          allocatedKw: 0,
          energyKwh: 0,
          updatedAt: new Date(),
        })
        .where(eq(chargingSlots.id, slotId))
        .returning();
      return updated[0];
    }

    const tokenSuffix = String(Math.floor(1000 + Math.random() * 8999));
    const updated = await db
      .update(chargingSlots)
      .set({
        status: 'booked',
        bookedByUserId: null,
        bookedByName: bookedByName.trim().slice(0, 120) || 'Signed-in Driver',
        vehicleLabel: 'Connected EV',
        tokenCode: `FG-${tokenSuffix}`,
        allocatedKw: existing.allocatedKw > 0 ? existing.allocatedKw : 22,
        energyKwh: existing.energyKwh > 0 ? existing.energyKwh : 16,
        updatedAt: new Date(),
      })
      .where(eq(chargingSlots.id, slotId))
      .returning();
    return updated[0];
  } catch (error) {
    wrapDbError('updateSlotBookingStatus', error);
  }
}

export async function listDemoUsers() {
  try {
    return await db.select().from(demoUsers).orderBy(asc(demoUsers.displayName));
  } catch (error) {
    wrapDbError('listDemoUsers', error);
  }
}

export async function listDatasets() {
  try {
    return await db.select().from(datasets).orderBy(asc(datasets.name));
  } catch (error) {
    wrapDbError('listDatasets', error);
  }
}

export async function listSimulationRunsForOwner(ownerUid: string) {
  try {
    return await db
      .select()
      .from(simulationRuns)
      .where(eq(simulationRuns.ownerUid, ownerUid))
      .orderBy(asc(simulationRuns.id));
  } catch (error) {
    wrapDbError('listSimulationRunsForOwner', error);
  }
}

const SAMPLE_STATIONS = [
  {
    id: 'stn-greenview-apt',
    name: 'Greenview Apartments — Wing B',
    category: 'apartment',
    address: 'Indiranagar 12th Main, Residential Block B',
    totalBays: 6,
    gridCapacityKw: 44,
    maxBayKw: 11,
    connectorTypes: ['Type2', 'CCS2'],
    tariffPerKwh: 8.5,
    openHour: 0,
    closeHour: 24,
    status: 'active',
  },
  {
    id: 'stn-orion-mall',
    name: 'Orion Central Mall — P2 EV Zone',
    category: 'mall',
    address: 'Brigade Gateway, Basement P2 Pillars D1-D10',
    totalBays: 10,
    gridCapacityKw: 180,
    maxBayKw: 60,
    connectorTypes: ['CCS2', 'Type2'],
    tariffPerKwh: 14,
    openHour: 8,
    closeHour: 23,
    status: 'active',
  },
  {
    id: 'stn-techpark-ofc',
    name: 'TechPark Offices — Tower A Deck',
    category: 'office',
    address: 'Outer Ring Road, Tower A Level 1',
    totalBays: 8,
    gridCapacityKw: 120,
    maxBayKw: 22,
    connectorTypes: ['Type2', 'CCS2'],
    tariffPerKwh: 10.5,
    openHour: 6,
    closeHour: 22,
    status: 'active',
  },
  {
    id: 'stn-nh44-hub',
    name: 'NH-44 Highway Fast Hub',
    category: 'public_hub',
    address: 'Exit 14 Service Lane, Northbound Plaza',
    totalBays: 12,
    gridCapacityKw: 480,
    maxBayKw: 120,
    connectorTypes: ['CCS2', 'CHAdeMO'],
    tariffPerKwh: 16.5,
    openHour: 0,
    closeHour: 24,
    status: 'active',
  },
  {
    id: 'stn-airport-express',
    name: 'Kempegowda Airport Fast Hub',
    category: 'public_hub',
    address: 'Terminal 2 East Drop-Off, Solar Canopy',
    totalBays: 6,
    gridCapacityKw: 360,
    maxBayKw: 120,
    connectorTypes: ['CCS2', 'CHAdeMO'],
    tariffPerKwh: 17.5,
    openHour: 0,
    closeHour: 24,
    status: 'active',
  },
  {
    id: 'stn-riverside-plaza',
    name: 'Riverside Metro Plaza',
    category: 'mall',
    address: 'MG Road Promenade, West Level B1',
    totalBays: 4,
    gridCapacityKw: 110,
    maxBayKw: 30,
    connectorTypes: ['Type2', 'CCS2'],
    tariffPerKwh: 12,
    openHour: 7,
    closeHour: 23,
    status: 'active',
  },
];

const SAMPLE_DEMO_USERS = [
  { id: 'demo_user_aarav', displayName: 'Aarav Mehta', role: 'driver', vehicleLabel: 'Tata Nexon EV Max', plateMask: 'KA-03-**-4821', connectorType: 'CCS2', batteryCapacityKwh: 40.5, preferredCategory: 'apartment', totalSessions: 42, energyChargedKwh: 1184.6 },
  { id: 'demo_user_diya', displayName: 'Diya Nair', role: 'driver', vehicleLabel: 'Hyundai Ioniq 5', plateMask: 'KA-01-**-9014', connectorType: 'CCS2', batteryCapacityKwh: 72.6, preferredCategory: 'mall', totalSessions: 31, energyChargedKwh: 1620.4 },
  { id: 'demo_user_rohan', displayName: 'Rohan Kulkarni', role: 'fleet', vehicleLabel: 'MG ZS EV', plateMask: 'KA-05-**-2279', connectorType: 'Type2', batteryCapacityKwh: 50.3, preferredCategory: 'office', totalSessions: 88, energyChargedKwh: 3125.0 },
  { id: 'demo_user_meera', displayName: 'Meera Iyer', role: 'driver', vehicleLabel: 'BYD Atto 3', plateMask: 'KA-04-**-6630', connectorType: 'CCS2', batteryCapacityKwh: 60.5, preferredCategory: 'public_hub', totalSessions: 27, energyChargedKwh: 1098.2 },
  { id: 'demo_user_kabir', displayName: 'Kabir Sharma', role: 'operator', vehicleLabel: 'Kia EV6 GT-Line', plateMask: 'KA-02-**-7755', connectorType: 'CCS2', batteryCapacityKwh: 77.4, preferredCategory: 'public_hub', totalSessions: 64, energyChargedKwh: 3480.8 },
  { id: 'demo_user_ananya', displayName: 'Ananya Rao', role: 'driver', vehicleLabel: 'Mahindra XUV400', plateMask: 'KA-51-**-3198', connectorType: 'Type2', batteryCapacityKwh: 39.4, preferredCategory: 'apartment', totalSessions: 19, energyChargedKwh: 512.3 },
  { id: 'demo_user_vikram', displayName: 'Vikram Joshi', role: 'fleet', vehicleLabel: 'Nissan Leaf e+', plateMask: 'KA-03-**-8402', connectorType: 'CHAdeMO', batteryCapacityKwh: 62.0, preferredCategory: 'public_hub', totalSessions: 53, energyChargedKwh: 2044.1 },
  { id: 'demo_user_sana', displayName: 'Sana Kapoor', role: 'driver', vehicleLabel: 'Volvo XC40 Recharge', plateMask: 'KA-01-**-5517', connectorType: 'CCS2', batteryCapacityKwh: 78.0, preferredCategory: 'office', totalSessions: 36, energyChargedKwh: 1892.5 },
];

export async function seedSampleCloudData(ownerUid: string) {
  try {
    for (const s of SAMPLE_STATIONS) {
      await db.insert(stations).values(s).onConflictDoNothing({ target: stations.id });
      for (let i = 1; i <= s.totalBays; i += 1) {
        const bayId = `bay-${String(i).padStart(2, '0')}`;
        await db
          .insert(stationBays)
          .values({
            stationId: s.id,
            bayId,
            label: `Bay ${String(i).padStart(2, '0')}`,
            connectorType: s.connectorTypes[(i - 1) % s.connectorTypes.length],
            maxKw: s.maxBayKw,
          })
          .onConflictDoNothing({ target: [stationBays.stationId, stationBays.bayId] });
      }
    }

    for (const u of SAMPLE_DEMO_USERS) {
      await db.insert(demoUsers).values(u).onConflictDoNothing({ target: demoUsers.id });
    }

    await db
      .insert(datasets)
      .values([
        {
          id: 'sample_energy_csv',
          name: 'sample_energy.csv',
          kind: 'energy_timeseries',
          description: 'Hourly multi-site energy load dataset powering FedGrid 3D simulation, FL training, and negotiation.',
          totalRows: 1488,
          nodeCount: 7,
          gridCapacityKw: 951.3,
          sourcePath: '/datasets/sample_energy.csv',
        },
        {
          id: 'ev_stations_v1',
          name: 'ev_stations.json',
          kind: 'ev_stations',
          description: 'EV charging stations catalog (apartments, malls, offices, highway & airport hubs) and bay ratings.',
          totalRows: 6,
          nodeCount: 46,
          gridCapacityKw: 1294,
          sourcePath: '/datasets/ev_stations.json',
        },
        {
          id: 'simulation_plaza_config',
          name: '3D Simulation Plaza Config',
          kind: 'simulation_config',
          description: '4-8 bay 3D plaza presets, speed-run ratios, and adaptive EV scheduler rules.',
          totalRows: 46,
          nodeCount: 4,
          gridCapacityKw: 400,
          sourcePath: '/datasets/ev_stations.csv',
        },
      ])
      .onConflictDoNothing({ target: datasets.id });

    const uidTag = ownerUid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) || 'user';
    await db
      .insert(simulationRuns)
      .values([
        {
          id: `sim_run_${uidTag}_peak`,
          ownerUid,
          datasetId: 'sample_energy_csv',
          speedLabel: '1 hr = 10 sec',
          simElapsedHours: 24,
          completedHandovers: 38,
          activeVehicles: 6,
          status: 'completed',
        },
        {
          id: `sim_run_${uidTag}_green`,
          ownerUid,
          datasetId: 'sample_energy_csv',
          speedLabel: '1 hr = 1 min',
          simElapsedHours: 12.5,
          completedHandovers: 19,
          activeVehicles: 4,
          status: 'completed',
        },
        {
          id: `sim_run_${uidTag}_live`,
          ownerUid,
          datasetId: 'simulation_plaza_config',
          speedLabel: '1 hr = 1 min 30 sec',
          simElapsedHours: 4.2,
          completedHandovers: 7,
          activeVehicles: 5,
          status: 'running',
        },
      ])
      .onConflictDoNothing({ target: simulationRuns.id });

    return await getCloudOverview();
  } catch (error) {
    wrapDbError('seedSampleCloudData', error);
  }
}
