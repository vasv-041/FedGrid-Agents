import {
  doublePrecision,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  displayName: text('display_name').notNull().default('Driver'),
  photoUrl: text('photo_url'),
  role: text('role').notNull().default('driver'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const stations = pgTable('stations', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  category: text('category').notNull(),
  address: text('address').notNull(),
  totalBays: integer('total_bays').notNull(),
  gridCapacityKw: doublePrecision('grid_capacity_kw').notNull(),
  maxBayKw: doublePrecision('max_bay_kw').notNull(),
  connectorTypes: jsonb('connector_types').$type<string[]>().notNull(),
  tariffPerKwh: doublePrecision('tariff_per_kwh').notNull(),
  openHour: integer('open_hour').notNull().default(0),
  closeHour: integer('close_hour').notNull().default(24),
  status: text('status').notNull().default('active'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const stationBays = pgTable(
  'station_bays',
  {
    id: serial('id').primaryKey(),
    stationId: text('station_id')
      .notNull()
      .references(() => stations.id, { onDelete: 'cascade' }),
    bayId: text('bay_id').notNull(),
    label: text('label').notNull(),
    connectorType: text('connector_type').notNull(),
    maxKw: doublePrecision('max_kw').notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [uniqueIndex('station_bays_station_bay_uidx').on(table.stationId, table.bayId)]
);

export const demoUsers = pgTable('demo_users', {
  id: text('id').primaryKey(),
  displayName: text('display_name').notNull(),
  role: text('role').notNull(),
  vehicleLabel: text('vehicle_label').notNull(),
  plateMask: text('plate_mask').notNull(),
  connectorType: text('connector_type').notNull(),
  batteryCapacityKwh: doublePrecision('battery_capacity_kwh').notNull(),
  preferredCategory: text('preferred_category').notNull(),
  totalSessions: integer('total_sessions').notNull().default(0),
  energyChargedKwh: doublePrecision('energy_charged_kwh').notNull().default(0),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const chargingSlots = pgTable('charging_slots', {
  id: text('id').primaryKey(),
  stationId: text('station_id')
    .notNull()
    .references(() => stations.id, { onDelete: 'cascade' }),
  bayId: text('bay_id').notNull(),
  bayLabel: text('bay_label').notNull(),
  connectorType: text('connector_type').notNull(),
  slotDate: text('slot_date').notNull(),
  slotStartLabel: text('slot_start_label').notNull(),
  slotEndLabel: text('slot_end_label').notNull(),
  status: text('status').notNull(),
  bookedByUserId: text('booked_by_user_id').references(() => demoUsers.id, {
    onDelete: 'set null',
  }),
  bookedByName: text('booked_by_name'),
  vehicleLabel: text('vehicle_label'),
  tokenCode: text('token_code'),
  priority: text('priority').notNull().default('normal'),
  allocatedKw: doublePrecision('allocated_kw').notNull().default(0),
  energyKwh: doublePrecision('energy_kwh').notNull().default(0),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const datasets = pgTable('datasets', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  kind: text('kind').notNull(),
  description: text('description').notNull(),
  totalRows: integer('total_rows').notNull().default(0),
  nodeCount: integer('node_count').notNull().default(0),
  gridCapacityKw: doublePrecision('grid_capacity_kw').notNull().default(0),
  sourcePath: text('source_path'),
  timeRangeStart: text('time_range_start'),
  timeRangeEnd: text('time_range_end'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const datasetNodes = pgTable(
  'dataset_nodes',
  {
    id: serial('id').primaryKey(),
    datasetId: text('dataset_id')
      .notNull()
      .references(() => datasets.id, { onDelete: 'cascade' }),
    nodeId: text('node_id').notNull(),
    nodeType: text('node_type').notNull(),
    avgKwh: doublePrecision('avg_kwh').notNull().default(0),
    peakKwh: doublePrecision('peak_kwh').notNull().default(0),
    minKwh: doublePrecision('min_kwh').notNull().default(0),
    sampleCount: integer('sample_count').notNull().default(0),
    chargerCount: integer('charger_count').notNull().default(0),
    batteryCapacityKwh: doublePrecision('battery_capacity_kwh').notNull().default(0),
    policy: text('policy').notNull().default('green_first'),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [uniqueIndex('dataset_nodes_dataset_node_uidx').on(table.datasetId, table.nodeId)]
);

export const simulationFrames = pgTable(
  'simulation_frames',
  {
    id: serial('id').primaryKey(),
    datasetId: text('dataset_id')
      .notNull()
      .references(() => datasets.id, { onDelete: 'cascade' }),
    frameIndex: integer('frame_index').notNull(),
    timestamp: text('timestamp').notNull(),
    totalLoadKw: doublePrecision('total_load_kw').notNull().default(0),
    loads: jsonb('loads').$type<Record<string, number>>().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [uniqueIndex('simulation_frames_dataset_idx_uidx').on(table.datasetId, table.frameIndex)]
);

export const simulationRuns = pgTable('simulation_runs', {
  id: text('id').primaryKey(),
  ownerUid: text('owner_uid').notNull(),
  datasetId: text('dataset_id')
    .notNull()
    .references(() => datasets.id, { onDelete: 'cascade' }),
  speedLabel: text('speed_label').notNull(),
  simElapsedHours: doublePrecision('sim_elapsed_hours').notNull().default(0),
  completedHandovers: integer('completed_handovers').notNull().default(0),
  activeVehicles: integer('active_vehicles').notNull().default(0),
  status: text('status').notNull().default('completed'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});
