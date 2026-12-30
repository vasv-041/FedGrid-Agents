import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { DEFAULT_STATIONS, ACTIVE_TOKEN_STATUSES, type StationRecord, type TokenRecord, type ComputedTokenUpdate } from './tokenScheduler.ts';

const json = (value: unknown) => JSON.stringify(value);
const decode = (value: unknown) => JSON.parse(String(value));
const UUID = /^[a-f0-9-]{36}$/i;

export class FedGridStore {
  readonly db: DatabaseSync;
  private inTransaction = false;

  constructor(filename: string) {
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    this.db = new DatabaseSync(filename);
    this.db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;');
    const version = Number(this.db.prepare('PRAGMA user_version').get()!.user_version);
    if (version > 5) throw new Error('FedGrid database schema is newer than this application.');
    if (version < 1) this.transaction(() => this.db.exec(`
      CREATE TABLE store_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE datasets (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, content_hash TEXT, provenance TEXT, metadata TEXT NOT NULL
      );
      CREATE INDEX datasets_by_content ON datasets(content_hash);
      CREATE TABLE active_dataset (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), dataset_id TEXT NOT NULL REFERENCES datasets(id)
      );
      CREATE TABLE sites (
        dataset_id TEXT NOT NULL REFERENCES datasets(id), site_id TEXT NOT NULL,
        ordinal INTEGER NOT NULL, category TEXT NOT NULL, metadata TEXT NOT NULL,
        PRIMARY KEY(dataset_id,site_id), UNIQUE(dataset_id,ordinal)
      );
      CREATE TABLE policies (
        dataset_id TEXT NOT NULL, site_id TEXT NOT NULL, policy TEXT NOT NULL,
        PRIMARY KEY(dataset_id,site_id), FOREIGN KEY(dataset_id,site_id) REFERENCES sites(dataset_id,site_id)
      );
      CREATE TABLE observations (
        dataset_id TEXT NOT NULL, site_id TEXT NOT NULL, timestamp TEXT NOT NULL, kwh REAL NOT NULL CHECK(kwh>=0), category TEXT NOT NULL,
        PRIMARY KEY(dataset_id,site_id,timestamp), FOREIGN KEY(dataset_id,site_id) REFERENCES sites(dataset_id,site_id)
      );
      CREATE INDEX observations_by_time ON observations(dataset_id,timestamp);
      CREATE TABLE fl_rounds (
        dataset_id TEXT NOT NULL REFERENCES datasets(id), run_id TEXT NOT NULL, round_number INTEGER NOT NULL,
        model_hash TEXT NOT NULL, details TEXT NOT NULL, PRIMARY KEY(dataset_id,run_id,round_number)
      );
      CREATE TABLE local_model_updates (
        dataset_id TEXT NOT NULL, run_id TEXT NOT NULL, round_number INTEGER NOT NULL, site_id TEXT NOT NULL,
        weights TEXT NOT NULL, bias REAL NOT NULL, training_samples INTEGER NOT NULL CHECK(training_samples>0),
        PRIMARY KEY(dataset_id,run_id,round_number,site_id),
        FOREIGN KEY(dataset_id,run_id,round_number) REFERENCES fl_rounds(dataset_id,run_id,round_number),
        FOREIGN KEY(dataset_id,site_id) REFERENCES sites(dataset_id,site_id)
      );
      CREATE TABLE global_models (
        dataset_id TEXT NOT NULL, run_id TEXT NOT NULL, round_number INTEGER NOT NULL,
        weights TEXT NOT NULL, bias REAL NOT NULL, PRIMARY KEY(dataset_id,run_id,round_number),
        FOREIGN KEY(dataset_id,run_id,round_number) REFERENCES fl_rounds(dataset_id,run_id,round_number)
      );
      CREATE TABLE forecasting_metrics (
        dataset_id TEXT NOT NULL, run_id TEXT NOT NULL, round_number INTEGER NOT NULL, site_id TEXT NOT NULL,
        mae REAL NOT NULL, rmse REAL NOT NULL, training_samples INTEGER NOT NULL, test_samples INTEGER NOT NULL,
        PRIMARY KEY(dataset_id,run_id,round_number,site_id),
        FOREIGN KEY(dataset_id,run_id,round_number) REFERENCES fl_rounds(dataset_id,run_id,round_number),
        FOREIGN KEY(dataset_id,site_id) REFERENCES sites(dataset_id,site_id)
      );
      CREATE TABLE negotiations (
        dataset_id TEXT NOT NULL REFERENCES datasets(id), id TEXT NOT NULL, timestamp TEXT NOT NULL,
        details TEXT NOT NULL, PRIMARY KEY(dataset_id,id)
      );
      CREATE INDEX negotiations_by_time ON negotiations(dataset_id,timestamp);
      CREATE TABLE charging_allocations (
        dataset_id TEXT NOT NULL, negotiation_id TEXT NOT NULL, site_id TEXT NOT NULL, slot TEXT NOT NULL, kwh REAL NOT NULL CHECK(kwh>=0),
        PRIMARY KEY(dataset_id,negotiation_id,site_id,slot),
        FOREIGN KEY(dataset_id,negotiation_id) REFERENCES negotiations(dataset_id,id),
        FOREIGN KEY(dataset_id,site_id) REFERENCES sites(dataset_id,site_id)
      );
      CREATE TABLE acn_imports (id TEXT PRIMARY KEY, imported_at TEXT NOT NULL, metadata TEXT NOT NULL);
      CREATE TABLE historical_stations (
        import_id TEXT NOT NULL REFERENCES acn_imports(id), site_id TEXT NOT NULL, station_id TEXT NOT NULL,
        PRIMARY KEY(import_id,site_id,station_id)
      );
      CREATE TABLE historical_bays (
        import_id TEXT NOT NULL REFERENCES acn_imports(id), site_id TEXT NOT NULL, bay_id TEXT NOT NULL,
        PRIMARY KEY(import_id,site_id,bay_id)
      );
      CREATE TABLE historical_sessions (
        import_id TEXT NOT NULL REFERENCES acn_imports(id), site_id TEXT NOT NULL, session_id TEXT NOT NULL,
        station_id TEXT, bay_id TEXT, connected_at TEXT NOT NULL, disconnected_at TEXT NOT NULL, delivered_kwh REAL NOT NULL,
        details TEXT NOT NULL, PRIMARY KEY(import_id,site_id,session_id),
        FOREIGN KEY(import_id,site_id,station_id) REFERENCES historical_stations(import_id,site_id,station_id),
        FOREIGN KEY(import_id,site_id,bay_id) REFERENCES historical_bays(import_id,site_id,bay_id)
      );
      CREATE INDEX historical_by_time ON historical_sessions(import_id,connected_at);
      CREATE TABLE simulated_stations (
        dataset_id TEXT NOT NULL REFERENCES datasets(id), station_id TEXT NOT NULL, PRIMARY KEY(dataset_id,station_id)
      );
      CREATE TABLE simulated_bays (
        dataset_id TEXT NOT NULL, station_id TEXT NOT NULL, bay_id TEXT NOT NULL, charger_id TEXT NOT NULL, rated_kw REAL CHECK(rated_kw>0),
        PRIMARY KEY(dataset_id,station_id,bay_id),
        FOREIGN KEY(dataset_id,station_id) REFERENCES simulated_stations(dataset_id,station_id)
      );
      CREATE TABLE simulated_sessions (
        dataset_id TEXT NOT NULL REFERENCES datasets(id), session_id TEXT NOT NULL, run_id TEXT,
        vehicle_id TEXT NOT NULL, station_id TEXT, bay_id TEXT, negotiation_id TEXT,
        arrived_at TEXT, started_at TEXT, completed_at TEXT, departed_at TEXT, interrupted_at TEXT,
        authorized INTEGER NOT NULL DEFAULT 0 CHECK(authorized IN (0,1)),
        delivered_kwh REAL NOT NULL DEFAULT 0 CHECK(delivered_kwh>=0),
        status TEXT NOT NULL CHECK(status IN ('arrived','assigned','charging','completed','departed','interrupted')),
        PRIMARY KEY(dataset_id,session_id),
        FOREIGN KEY(dataset_id,station_id,bay_id) REFERENCES simulated_bays(dataset_id,station_id,bay_id),
        FOREIGN KEY(dataset_id,negotiation_id) REFERENCES negotiations(dataset_id,id)
      );
      CREATE INDEX simulated_by_run ON simulated_sessions(dataset_id,run_id,status);
      CREATE TABLE ledger_entries (hash TEXT PRIMARY KEY, block TEXT NOT NULL);
      CREATE TABLE ledger_chain (
        position INTEGER PRIMARY KEY, hash TEXT NOT NULL REFERENCES ledger_entries(hash), override_block TEXT
      );
      CREATE TABLE energy_transactions (
        block_hash TEXT PRIMARY KEY REFERENCES ledger_entries(hash), dataset_id TEXT REFERENCES datasets(id),
        session_id TEXT, delivered_kwh REAL, timestamp TEXT NOT NULL,
        FOREIGN KEY(dataset_id,session_id) REFERENCES simulated_sessions(dataset_id,session_id),
        UNIQUE(dataset_id,session_id)
      );
      PRAGMA user_version=1;
    `));
    if (version < 2) this.transaction(() => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS ev_users (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          email TEXT NOT NULL UNIQUE,
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'driver' CHECK(role IN ('driver','operator')),
          phone TEXT NOT NULL DEFAULT '',
          default_station_category TEXT NOT NULL DEFAULT 'mall' CHECK(default_station_category IN ('apartment','mall','office','public_hub')),
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS ev_sessions (
          token_hash TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES ev_users(id) ON DELETE CASCADE,
          expires_at TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS ev_sessions_by_user ON ev_sessions(user_id);
        CREATE TABLE IF NOT EXISTS ev_vehicles (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES ev_users(id) ON DELETE CASCADE,
          label TEXT NOT NULL,
          plate_number TEXT NOT NULL DEFAULT '',
          connector_type TEXT NOT NULL CHECK(connector_type IN ('CCS2','Type2','CHAdeMO')),
          battery_capacity_kwh REAL NOT NULL CHECK(battery_capacity_kwh > 0),
          max_accept_kw REAL NOT NULL CHECK(max_accept_kw > 0),
          default_target_soc REAL NOT NULL DEFAULT 100 CHECK(default_target_soc BETWEEN 10 AND 100),
          default_min_soc REAL NOT NULL DEFAULT 40 CHECK(default_min_soc BETWEEN 5 AND 100),
          is_primary INTEGER NOT NULL DEFAULT 0 CHECK(is_primary IN (0,1)),
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS ev_vehicles_by_user ON ev_vehicles(user_id);
        CREATE TABLE IF NOT EXISTS ev_stations (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          category TEXT NOT NULL CHECK(category IN ('apartment','mall','office','public_hub')),
          address TEXT NOT NULL,
          total_bays INTEGER NOT NULL CHECK(total_bays > 0),
          grid_capacity_kw REAL NOT NULL CHECK(grid_capacity_kw > 0),
          max_bay_kw REAL NOT NULL CHECK(max_bay_kw > 0),
          connector_types TEXT NOT NULL,
          tariff_per_kwh REAL NOT NULL CHECK(tariff_per_kwh >= 0),
          open_hour INTEGER NOT NULL DEFAULT 0,
          close_hour INTEGER NOT NULL DEFAULT 24,
          status TEXT NOT NULL DEFAULT 'active'
        );
        CREATE TABLE IF NOT EXISTS ev_tokens (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          token_code TEXT NOT NULL UNIQUE,
          user_id TEXT NOT NULL REFERENCES ev_users(id),
          vehicle_id TEXT REFERENCES ev_vehicles(id) ON DELETE SET NULL,
          station_id TEXT NOT NULL REFERENCES ev_stations(id),
          station_name TEXT NOT NULL,
          station_category TEXT NOT NULL,
          vehicle_label TEXT NOT NULL,
          plate_number TEXT NOT NULL DEFAULT '',
          connector_type TEXT NOT NULL,
          battery_capacity_kwh REAL NOT NULL,
          max_accept_kw REAL NOT NULL,
          current_soc_pct REAL NOT NULL,
          min_required_soc_pct REAL NOT NULL,
          target_soc_pct REAL NOT NULL DEFAULT 100,
          energy_needed_kwh REAL NOT NULL,
          min_energy_needed_kwh REAL NOT NULL,
          situation TEXT NOT NULL,
          trip_distance_km REAL NOT NULL DEFAULT 0,
          user_priority TEXT NOT NULL,
          departure_deadline TEXT NOT NULL,
          requested_at TEXT NOT NULL,
          slot_start TEXT,
          slot_end TEXT,
          assigned_bay TEXT,
          allocated_kw REAL NOT NULL DEFAULT 0,
          estimated_minutes INTEGER NOT NULL DEFAULT 0,
          priority_score REAL NOT NULL DEFAULT 0,
          priority_band INTEGER NOT NULL DEFAULT 0,
          queue_position INTEGER,
          priority_breakdown TEXT,
          explanation TEXT NOT NULL DEFAULT '',
          min_charge_warning TEXT,
          fairness_boost REAL NOT NULL DEFAULT 0,
          status TEXT NOT NULL CHECK(status IN ('scheduled','waiting','checked_in','charging','completed','cancelled','expired')),
          completed_kwh REAL,
          completed_at TEXT,
          updated_at TEXT NOT NULL,
          ledger_hash TEXT
        );
        CREATE INDEX IF NOT EXISTS ev_tokens_by_station_status ON ev_tokens(station_id, status);
        CREATE INDEX IF NOT EXISTS ev_tokens_by_user ON ev_tokens(user_id, requested_at DESC);
      `);
      const count = Number(this.db.prepare('SELECT COUNT(*) AS c FROM ev_stations').get()!.c);
      if (count === 0) {
        const insertStation = this.db.prepare(`
          INSERT INTO ev_stations (id, name, category, address, total_bays, grid_capacity_kw, max_bay_kw, connector_types, tariff_per_kwh, open_hour, close_hour, status)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const s of DEFAULT_STATIONS) {
          insertStation.run(
            s.id, s.name, s.category, s.address, s.total_bays,
            s.grid_capacity_kw, s.max_bay_kw, json(s.connector_types),
            s.tariff_per_kwh, s.open_hour, s.close_hour, s.status
          );
        }
      }
      this.db.exec('PRAGMA user_version=2;');
    });
    if (version < 3) this.transaction(() => {
      const cols = new Set(
        this.db.prepare('PRAGMA table_info(ev_tokens)').all().map((r) => String(r.name))
      );
      if (!cols.has('slot_locked')) {
        this.db.exec('ALTER TABLE ev_tokens ADD COLUMN slot_locked INTEGER NOT NULL DEFAULT 0 CHECK(slot_locked IN (0,1));');
      }
      if (!cols.has('requested_start')) {
        this.db.exec('ALTER TABLE ev_tokens ADD COLUMN requested_start TEXT;');
      }
      if (!cols.has('requested_end')) {
        this.db.exec('ALTER TABLE ev_tokens ADD COLUMN requested_end TEXT;');
      }
      this.db.exec('CREATE INDEX IF NOT EXISTS ev_tokens_by_bay_slot ON ev_tokens(station_id, assigned_bay, status);');
      this.db.exec('PRAGMA user_version=3;');
    });
    if (version < 4) this.transaction(() => {
      const userCols = new Set(
        this.db.prepare('PRAGMA table_info(ev_users)').all().map((r) => String(r.name))
      );
      if (!userCols.has('notify_before_start_min')) {
        this.db.exec('ALTER TABLE ev_users ADD COLUMN notify_before_start_min INTEGER NOT NULL DEFAULT 10;');
      }
      if (!userCols.has('notify_before_end_min')) {
        this.db.exec('ALTER TABLE ev_users ADD COLUMN notify_before_end_min INTEGER NOT NULL DEFAULT 5;');
      }

      const tokenCols = new Set(
        this.db.prepare('PRAGMA table_info(ev_tokens)').all().map((r) => String(r.name))
      );
      if (!tokenCols.has('penalty_amount')) {
        this.db.exec('ALTER TABLE ev_tokens ADD COLUMN penalty_amount REAL NOT NULL DEFAULT 0;');
      }
      if (!tokenCols.has('overstay_minutes')) {
        this.db.exec('ALTER TABLE ev_tokens ADD COLUMN overstay_minutes INTEGER NOT NULL DEFAULT 0;');
      }
      if (!tokenCols.has('grace_period_min')) {
        this.db.exec('ALTER TABLE ev_tokens ADD COLUMN grace_period_min INTEGER NOT NULL DEFAULT 5;');
      }
      if (!tokenCols.has('extended_minutes')) {
        this.db.exec('ALTER TABLE ev_tokens ADD COLUMN extended_minutes INTEGER NOT NULL DEFAULT 0;');
      }

      this.db.exec(`
        CREATE TABLE IF NOT EXISTS ev_notifications (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id TEXT NOT NULL REFERENCES ev_users(id) ON DELETE CASCADE,
          token_code TEXT,
          type TEXT NOT NULL,
          severity TEXT NOT NULL DEFAULT 'info' CHECK(severity IN ('info','success','warning','danger')),
          title TEXT NOT NULL,
          message TEXT NOT NULL,
          dedupe_key TEXT UNIQUE,
          action_petition_id INTEGER,
          is_read INTEGER NOT NULL DEFAULT 0 CHECK(is_read IN (0,1)),
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS ev_notifications_by_user ON ev_notifications(user_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS ev_extension_petitions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          requester_token_code TEXT NOT NULL,
          requester_user_id TEXT NOT NULL REFERENCES ev_users(id) ON DELETE CASCADE,
          station_id TEXT NOT NULL,
          bay_id TEXT NOT NULL,
          extra_minutes INTEGER NOT NULL CHECK(extra_minutes BETWEEN 5 AND 120),
          requested_new_end TEXT NOT NULL,
          reason TEXT NOT NULL DEFAULT '',
          target_token_code TEXT,
          target_user_id TEXT REFERENCES ev_users(id) ON DELETE SET NULL,
          status TEXT NOT NULL CHECK(status IN ('pending','accepted','declined','auto_approved','cancelled')),
          response_note TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          resolved_at TEXT
        );
        CREATE INDEX IF NOT EXISTS ev_petitions_by_target ON ev_extension_petitions(target_user_id, status);
        CREATE INDEX IF NOT EXISTS ev_petitions_by_requester ON ev_extension_petitions(requester_user_id, status);
      `);
      this.db.exec('PRAGMA user_version=4;');
    });
    if (version < 5) {
      this.db.exec('PRAGMA foreign_keys=OFF;');
      try {
        this.transaction(() => {
          const userCols = new Set(
            this.db.prepare('PRAGMA table_info(ev_users)').all().map((r) => String(r.name))
          );
          if (!userCols.has('bonus_points')) {
            this.db.exec('ALTER TABLE ev_users ADD COLUMN bonus_points INTEGER NOT NULL DEFAULT 0;');
          }

          // Rebuild ev_tokens cleanly to allow 'booking_pending' and 'paused' statuses and add v5 columns
          const existingCols = this.db
            .prepare('PRAGMA table_info(ev_tokens)')
            .all()
            .map((r) => String(r.name));
          const colSet = new Set(existingCols);
          const sel = (name: string, fallback: string) => (colSet.has(name) ? name : `${fallback} AS ${name}`);

          this.db.exec(`
            CREATE TABLE ev_tokens_v5 (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              token_code TEXT NOT NULL UNIQUE,
              user_id TEXT NOT NULL REFERENCES ev_users(id),
              vehicle_id TEXT REFERENCES ev_vehicles(id) ON DELETE SET NULL,
              station_id TEXT NOT NULL REFERENCES ev_stations(id),
              station_name TEXT NOT NULL,
              station_category TEXT NOT NULL,
              vehicle_label TEXT NOT NULL,
              plate_number TEXT NOT NULL DEFAULT '',
              connector_type TEXT NOT NULL,
              battery_capacity_kwh REAL NOT NULL,
              max_accept_kw REAL NOT NULL,
              current_soc_pct REAL NOT NULL,
              min_required_soc_pct REAL NOT NULL,
              target_soc_pct REAL NOT NULL DEFAULT 100,
              energy_needed_kwh REAL NOT NULL,
              min_energy_needed_kwh REAL NOT NULL,
              situation TEXT NOT NULL,
              trip_distance_km REAL NOT NULL DEFAULT 0,
              user_priority TEXT NOT NULL,
              departure_deadline TEXT NOT NULL,
              requested_at TEXT NOT NULL,
              slot_start TEXT,
              slot_end TEXT,
              assigned_bay TEXT,
              allocated_kw REAL NOT NULL DEFAULT 0,
              estimated_minutes INTEGER NOT NULL DEFAULT 0,
              priority_score REAL NOT NULL DEFAULT 0,
              priority_band INTEGER NOT NULL DEFAULT 0,
              queue_position INTEGER,
              priority_breakdown TEXT,
              explanation TEXT NOT NULL DEFAULT '',
              min_charge_warning TEXT,
              fairness_boost REAL NOT NULL DEFAULT 0,
              status TEXT NOT NULL CHECK(status IN ('booking_pending','scheduled','waiting','checked_in','charging','paused','completed','cancelled','expired')),
              completed_kwh REAL,
              completed_at TEXT,
              updated_at TEXT NOT NULL,
              ledger_hash TEXT,
              slot_locked INTEGER NOT NULL DEFAULT 0 CHECK(slot_locked IN (0,1)),
              requested_start TEXT,
              requested_end TEXT,
              penalty_amount REAL NOT NULL DEFAULT 0,
              overstay_minutes INTEGER NOT NULL DEFAULT 0,
              grace_period_min INTEGER NOT NULL DEFAULT 5,
              extended_minutes INTEGER NOT NULL DEFAULT 0,
              bonus_points_redeemed INTEGER NOT NULL DEFAULT 0,
              skip_day_opt_in INTEGER NOT NULL DEFAULT 0 CHECK(skip_day_opt_in IN (0,1)),
              power_level TEXT NOT NULL DEFAULT 'HIGH' CHECK(power_level IN ('HIGH','MEDIUM','LOW')),
              estimated_cost_inr REAL NOT NULL DEFAULT 0,
              readiness_status TEXT NOT NULL DEFAULT 'on_track',
              confirm_after TEXT,
              pending_reason TEXT,
              evaluation_snapshot TEXT,
              paused_kwh REAL NOT NULL DEFAULT 0
            );
          `);

          this.db.exec(`
            INSERT INTO ev_tokens_v5 (
              id, token_code, user_id, vehicle_id, station_id, station_name, station_category,
              vehicle_label, plate_number, connector_type, battery_capacity_kwh, max_accept_kw,
              current_soc_pct, min_required_soc_pct, target_soc_pct, energy_needed_kwh, min_energy_needed_kwh,
              situation, trip_distance_km, user_priority, departure_deadline, requested_at,
              slot_start, slot_end, assigned_bay, allocated_kw, estimated_minutes,
              priority_score, priority_band, queue_position, priority_breakdown, explanation,
              min_charge_warning, fairness_boost, status, completed_kwh, completed_at, updated_at, ledger_hash,
              slot_locked, requested_start, requested_end, penalty_amount, overstay_minutes, grace_period_min, extended_minutes
            )
            SELECT
              id, token_code, user_id, vehicle_id, station_id, station_name, station_category,
              vehicle_label, plate_number, connector_type, battery_capacity_kwh, max_accept_kw,
              current_soc_pct, min_required_soc_pct, target_soc_pct, energy_needed_kwh, min_energy_needed_kwh,
              situation, trip_distance_km, user_priority, departure_deadline, requested_at,
              slot_start, slot_end, assigned_bay, allocated_kw, estimated_minutes,
              priority_score, priority_band, queue_position, priority_breakdown, explanation,
              min_charge_warning, fairness_boost, status, completed_kwh, completed_at, updated_at, ledger_hash,
              ${sel('slot_locked', '0')}, ${sel('requested_start', 'NULL')}, ${sel('requested_end', 'NULL')},
              ${sel('penalty_amount', '0')}, ${sel('overstay_minutes', '0')}, ${sel('grace_period_min', '5')}, ${sel('extended_minutes', '0')}
            FROM ev_tokens;
            DROP TABLE ev_tokens;
            ALTER TABLE ev_tokens_v5 RENAME TO ev_tokens;
            CREATE INDEX IF NOT EXISTS ev_tokens_by_station_status ON ev_tokens(station_id, status);
            CREATE INDEX IF NOT EXISTS ev_tokens_by_user ON ev_tokens(user_id, requested_at DESC);
            CREATE INDEX IF NOT EXISTS ev_tokens_by_bay_slot ON ev_tokens(station_id, assigned_bay, status);

            CREATE TABLE IF NOT EXISTS ev_user_habits (
              user_id TEXT PRIMARY KEY REFERENCES ev_users(id) ON DELETE CASCADE,
              usual_charge_hour INTEGER,
              usual_departure_hour INTEGER,
              avg_kwh_per_km REAL NOT NULL DEFAULT 0.16,
              avg_trip_km REAL NOT NULL DEFAULT 0,
              avg_target_soc INTEGER NOT NULL DEFAULT 100,
              sample_count INTEGER NOT NULL DEFAULT 0,
              confirmed_notes TEXT NOT NULL DEFAULT '',
              updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS ev_temp_preferences (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              user_id TEXT NOT NULL REFERENCES ev_users(id) ON DELETE CASCADE,
              label TEXT NOT NULL,
              target_soc_pct REAL,
              min_soc_pct REAL,
              preferred_start_hour INTEGER,
              preferred_end_hour INTEGER,
              expires_at TEXT NOT NULL,
              active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
              created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS ev_temp_prefs_by_user ON ev_temp_preferences(user_id, active, expires_at);

            CREATE TABLE IF NOT EXISTS ev_habit_change_prompts (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              user_id TEXT NOT NULL REFERENCES ev_users(id) ON DELETE CASCADE,
              detected_summary TEXT NOT NULL,
              proposed_json TEXT NOT NULL,
              expires_at TEXT NOT NULL,
              status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','discarded')),
              created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS ev_habit_prompts_by_user ON ev_habit_change_prompts(user_id, status);

            CREATE TABLE IF NOT EXISTS ev_bonus_ledger (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              user_id TEXT NOT NULL REFERENCES ev_users(id) ON DELETE CASCADE,
              delta_points INTEGER NOT NULL,
              kind TEXT NOT NULL CHECK(kind IN ('skip_day','redeem')),
              reason TEXT NOT NULL,
              dedupe_key TEXT UNIQUE,
              token_code TEXT,
              ledger_hash TEXT NOT NULL,
              created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS ev_bonus_by_user ON ev_bonus_ledger(user_id, created_at DESC);

            PRAGMA user_version=5;
          `);
        });
      } finally {
        this.db.exec('PRAGMA foreign_keys=ON;');
      }
    }
  }

  transaction<T>(work: () => T): T {
    if (this.inTransaction) return work();
    this.db.exec('BEGIN IMMEDIATE');
    this.inTransaction = true;
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    } finally {
      this.inTransaction = false;
    }
  }

  activeId() {
    return this.db.prepare('SELECT dataset_id FROM active_dataset WHERE singleton=1').get()?.dataset_id as string | undefined;
  }

  activate(id: string) {
    this.db.prepare('INSERT INTO active_dataset VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET dataset_id=excluded.dataset_id').run(id);
  }

  listDatasets() {
    return this.db.prepare('SELECT id,name,content_hash FROM datasets ORDER BY rowid DESC').all();
  }

  saveDataset(snapshot: any, activate = true) {
    const { datasetId, datasetName, dataProvenance, nodes, partitions, playbackFrames: _frames,
      flRounds, globalWeights, globalBias, negotiations, ...metadata } = snapshot;
    const id = datasetId;
    const exists = Boolean(this.db.prepare('SELECT 1 FROM datasets WHERE id=?').get(id));
    this.db.prepare(`INSERT INTO datasets VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      name=excluded.name,content_hash=excluded.content_hash,provenance=excluded.provenance,metadata=excluded.metadata`)
      .run(id, datasetName, dataProvenance?.upload_sha256 ?? null, json(dataProvenance ?? null), json({ ...metadata, partitionOrder: partitions.map(([site]: [string]) => site), negotiationOrder: negotiations.map((decision: any) => decision.id) }));
    const putSite = this.db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)');
    const putPolicy = this.db.prepare('INSERT INTO policies VALUES(?,?,?) ON CONFLICT(dataset_id,site_id) DO UPDATE SET policy=excluded.policy');
    for (const [i, site] of nodes.entries()) {
      const { policy, ...details } = site;
      if (!exists) putSite.run(id, site.id, i, site.node_type, json(details));
      putPolicy.run(id, site.id, policy);
    }
    if (!exists) {
      const put = this.db.prepare('INSERT INTO observations VALUES(?,?,?,?,?)');
      for (const [site, rows] of partitions) {
        for (const row of rows) put.run(id, site, row.timestamp, row.kwh, row.node_type);
      }
    }
    for (const round of flRounds) this.saveRound(id, metadata.trainingRunId, round);
    if (flRounds.length) this.saveGlobal(id, metadata.trainingRunId, flRounds.at(-1).round_number, globalWeights, globalBias);
    for (const decision of negotiations) this.saveNegotiation(id, decision);
    if (activate) this.activate(id);
  }

  saveRound(id: string, run: string, round: any, updates: { site: string; w: number[]; b: number; samples: number }[] = []) {
    const inserted = this.db.prepare('INSERT OR IGNORE INTO fl_rounds VALUES(?,?,?,?,?)')
      .run(id, run, round.round_number, round.model_hash, json(round));
    if (!inserted.changes) return;
    const metrics = this.db.prepare('INSERT INTO forecasting_metrics VALUES(?,?,?,?,?,?,?,?)');
    for (const [site, values] of Object.entries<any>(round.per_node_error ?? {})) {
      metrics.run(id, run, round.round_number, site, values.mae, values.rmse, values.train_samples, values.test_samples);
    }
    const put = this.db.prepare('INSERT INTO local_model_updates VALUES(?,?,?,?,?,?,?)');
    for (const update of updates) put.run(id, run, round.round_number, update.site, json(update.w), update.b, update.samples);
  }

  saveGlobal(id: string, run: string, round: number, weights: number[], bias: number) {
    this.db.prepare('INSERT OR IGNORE INTO global_models VALUES(?,?,?,?,?)').run(id, run, round, json(weights), bias);
  }

  private saveNegotiation(id: string, decision: any) {
    const inserted = this.db.prepare('INSERT OR IGNORE INTO negotiations VALUES(?,?,?,?)')
      .run(id, decision.id, decision.timestamp, json(decision));
    if (!inserted.changes) return;
    const put = this.db.prepare('INSERT INTO charging_allocations VALUES(?,?,?,?,?)');
    for (const item of decision.schedule ?? []) {
      for (const [slot, kwh] of Object.entries<number>(item.allocations_kwh ?? {})) put.run(id, decision.id, item.node_id, slot, kwh);
    }
  }

  readDataset(id: string) {
    const dataset = this.db.prepare('SELECT * FROM datasets WHERE id=?').get(id);
    if (!dataset) return undefined;
    const { partitionOrder, negotiationOrder, ...metadata } = decode(dataset.metadata);
    const nodes = this.db.prepare(`SELECT s.metadata,p.policy FROM sites s JOIN policies p USING(dataset_id,site_id)
      WHERE s.dataset_id=? ORDER BY ordinal`).all(id).map((row) => ({ ...decode(row.metadata), policy: row.policy }));
    const partitions = new Map<string, any[]>(nodes.map((node) => [node.id, []]));
    const frames = new Map<string, Record<string, number>>();
    for (const row of this.db.prepare('SELECT * FROM observations WHERE dataset_id=? ORDER BY timestamp,site_id').iterate(id)) {
      const timestamp = String(row.timestamp);
      const site = String(row.site_id);
      partitions.get(site)!.push({ timestamp, kwh: Number(row.kwh), node_type: row.category });
      if (!frames.has(timestamp)) frames.set(timestamp, Object.create(null));
      frames.get(timestamp)![site] = Number(row.kwh);
    }
    const flRounds = this.db.prepare('SELECT details FROM fl_rounds WHERE dataset_id=? AND run_id=? ORDER BY round_number')
      .all(id, metadata.trainingRunId).map((row) => decode(row.details));
    const model = this.db.prepare('SELECT weights,bias FROM global_models WHERE dataset_id=? AND run_id=? ORDER BY round_number DESC LIMIT 1')
      .get(id, metadata.trainingRunId);
    const decisions = new Map(this.db.prepare('SELECT id,details FROM negotiations WHERE dataset_id=?').all(id)
      .map((row) => [row.id, decode(row.details)]));
    return { ...metadata, datasetId: id, datasetName: dataset.name, dataProvenance: decode(dataset.provenance),
      nodes, partitions: partitionOrder.map((site: string) => [site, partitions.get(site)]), playbackFrames: [...frames].map(([timestamp, loads]) => ({ timestamp, loads })),
      flRounds, globalWeights: model ? decode(model.weights) : Array(17).fill(0), globalBias: model?.bias ?? 0,
      negotiations: negotiationOrder.map((key: string) => decisions.get(key)),
    };
  }

  saveAcn(record: any) {
    const { sessions, ...metadata } = record;
    this.db.prepare('INSERT INTO acn_imports VALUES(?,?,?)').run(record.import_id, record.imported_at, json(metadata));
    const putStation = this.db.prepare('INSERT OR IGNORE INTO historical_stations VALUES(?,?,?)');
    const putBay = this.db.prepare('INSERT OR IGNORE INTO historical_bays VALUES(?,?,?)');
    const putSession = this.db.prepare('INSERT INTO historical_sessions VALUES(?,?,?,?,?,?,?,?,?)');
    for (const item of sessions) {
      const site = item.site_id ?? '';
      if (item.station_id) putStation.run(record.import_id, site, item.station_id);
      if (item.space_id) putBay.run(record.import_id, site, item.space_id);
      putSession.run(record.import_id, site, item.session_id, item.station_id ?? null, item.space_id ?? null,
        item.connected_at, item.disconnected_at, item.delivered_kwh, json(item));
    }
  }

  listAcn() {
    return this.db.prepare('SELECT metadata FROM acn_imports ORDER BY imported_at DESC').all().map((row) => decode(row.metadata));
  }

  readAcn(id: string) {
    const record = this.db.prepare('SELECT metadata FROM acn_imports WHERE id=?').get(id);
    if (!record) return undefined;
    return { ...decode(record.metadata), sessions: this.db.prepare('SELECT details FROM historical_sessions WHERE import_id=? ORDER BY rowid')
      .all(id).map((row) => decode(row.details)) };
  }

  saveBlock(position: number, block: any) {
    const original = json(block);
    this.db.prepare('INSERT OR IGNORE INTO ledger_entries VALUES(?,?)').run(block.hash, original);
    const stored = this.db.prepare('SELECT block FROM ledger_entries WHERE hash=?').get(block.hash)!.block;
    this.db.prepare(`INSERT INTO ledger_chain VALUES(?,?,?) ON CONFLICT(position) DO UPDATE SET
      hash=excluded.hash,override_block=excluded.override_block`)
      .run(position, block.hash, stored === original ? null : original);
  }

  replaceChain(blocks: any[]) {
    this.db.prepare('DELETE FROM ledger_chain').run();
    for (const [index, block] of blocks.entries()) this.saveBlock(index, block);
  }

  readChain() {
    return this.db.prepare(`SELECT COALESCE(c.override_block,e.block) AS block FROM ledger_chain c
      JOIN ledger_entries e USING(hash) ORDER BY c.position`).all().map((row) => decode(row.block));
  }

  session(dataset: string, id: string) {
    return this.db.prepare('SELECT * FROM simulated_sessions WHERE dataset_id=? AND session_id=?').get(dataset, id);
  }

  interrupt(dataset?: string, run?: string) {
    this.db.prepare(`UPDATE simulated_sessions SET status='interrupted',interrupted_at=? WHERE status IN ('arrived','assigned','charging')
      AND (? IS NULL OR dataset_id=?) AND (? IS NULL OR run_id=?)`)
      .run(new Date().toISOString(), dataset ?? null, dataset ?? null, run ?? null, run ?? null);
  }

  updateSession(dataset: string, id: string, input: any) {
    const existing = this.session(dataset, id);
    if (existing?.status === 'departed' || existing?.status === 'interrupted' ||
        (existing?.status === 'completed' && input.status !== 'departed')) return existing;
    const ranks = ['arrived', 'assigned', 'charging', 'completed', 'departed'];
    if (existing && ranks.indexOf(input.status) < ranks.indexOf(String(existing.status))) return existing;
    const station = input.station_id || existing?.station_id || null;
    const bay = input.bay_id || existing?.bay_id || null;
    if (station) this.db.prepare('INSERT OR IGNORE INTO simulated_stations VALUES(?,?)').run(dataset, station);
    if (station && bay) this.db.prepare(`INSERT INTO simulated_bays VALUES(?,?,?,?,?) ON CONFLICT(dataset_id,station_id,bay_id)
      DO UPDATE SET rated_kw=COALESCE(excluded.rated_kw,simulated_bays.rated_kw)`)
      .run(dataset, station, bay, input.charger_id ?? bay, input.rated_kw ?? null);
    this.db.prepare(`INSERT INTO simulated_sessions
      (dataset_id,session_id,run_id,vehicle_id,station_id,bay_id,negotiation_id,arrived_at,started_at,
      completed_at,departed_at,authorized,delivered_kwh,status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(dataset_id,session_id) DO UPDATE SET station_id=excluded.station_id,bay_id=excluded.bay_id,
      negotiation_id=excluded.negotiation_id,arrived_at=excluded.arrived_at,started_at=excluded.started_at,
      completed_at=excluded.completed_at,departed_at=excluded.departed_at,authorized=excluded.authorized,
      delivered_kwh=excluded.delivered_kwh,status=excluded.status`)
      .run(dataset, id, input.run_id ?? existing?.run_id ?? null, input.vehicle_id, station, bay,
        input.negotiation_id || existing?.negotiation_id || null,
        existing?.arrived_at ?? (input.status === 'arrived' ? input.timestamp : null),
        existing?.started_at ?? (input.status === 'charging' ? input.timestamp : null),
        existing?.completed_at ?? (input.status === 'completed' ? input.timestamp : null),
        existing?.departed_at ?? (input.status === 'departed' ? input.timestamp : null),
        input.negotiation_id || existing?.authorized ? 1 : 0,
        Math.max(Number(existing?.delivered_kwh ?? 0), Number(input.delivered_kwh ?? 0)), input.status);
    return this.session(dataset, id);
  }

  transactionBlock(dataset: string, session: string) {
    const row = this.db.prepare(`SELECT e.block FROM energy_transactions t JOIN ledger_entries e ON e.hash=t.block_hash
      WHERE t.dataset_id=? AND t.session_id=?`).get(dataset, session);
    return row ? decode(row.block) : undefined;
  }

  addEnergyTransaction(block: any, dataset: string | null, session: string | null) {
    this.db.prepare('INSERT INTO energy_transactions VALUES(?,?,?,?,?)')
      .run(block.hash, dataset, session, block.payload.delivered_kwh ?? block.payload.energy_kwh ?? null, block.timestamp);
  }

  migrateLegacy(ledgerPath: string, datasets: string) {
    if (this.db.prepare("SELECT 1 FROM store_meta WHERE key='json_migration'").get()) return;
    const names = fs.existsSync(datasets) ? fs.readdirSync(datasets).filter((name) =>
      name === 'active.json' || UUID.test(name.replace(/^acn-/, '').replace(/\.json$/, '')) && name.endsWith('.json')) : [];
    const hasLedger = fs.existsSync(ledgerPath);
    const backup = hasLedger || names.length ? fs.mkdtempSync(ledgerPath + '.backup-') : null;
    if (backup) {
      if (hasLedger) fs.copyFileSync(ledgerPath, path.join(backup, 'ledger.json'), fs.constants.COPYFILE_EXCL);
      for (const name of names) fs.copyFileSync(path.join(datasets, name), path.join(backup, name), fs.constants.COPYFILE_EXCL);
    }
    const load = (name: string) => decode(fs.readFileSync(path.join(backup!, name), 'utf8'));
    return this.transaction(() => {
      if (this.db.prepare("SELECT 1 FROM store_meta WHERE key='json_migration'").get()) return;
      const report = { backup, datasets: 0, sites: 0, observations: 0, rounds: 0, negotiations: 0, historicalSessions: 0, blocks: 0 };
      for (const name of names.filter((name) => name !== 'active.json' && !name.startsWith('acn-'))) {
        const original = load(name);
        if (original.version !== 1 || original.datasetId + '.json' !== name) throw new Error('Invalid legacy dataset: ' + name);
        const converted = { ...original, trainingRunId: original.trainingRunId ?? 'legacy' };
        this.saveDataset(converted, false);
        const restored = this.readDataset(original.datasetId);
        // Canonicalize object ordering only; every stored number and timestamp remains unchanged.
        if (!isDeepStrictEqual(decode(json(restored)), decode(json(converted)))) throw new Error('Migrated dataset differs: ' + name);
        report.datasets++;
        report.sites += original.nodes.length;
        report.observations += original.partitions.reduce((sum: number, [, rows]: any) => sum + rows.length, 0);
        report.rounds += original.flRounds.length;
        report.negotiations += original.negotiations.length;
      }
      for (const name of names.filter((name) => name.startsWith('acn-'))) {
        const original = load(name);
        this.saveAcn(original);
        if (!isDeepStrictEqual(this.readAcn(original.import_id), original)) throw new Error('Migrated ACN import differs: ' + name);
        report.historicalSessions += original.sessions.length;
      }
      if (names.includes('active.json')) this.activate(load('active.json').dataset_id);
      if (hasLedger) {
        const raw = fs.readFileSync(path.join(backup!, 'ledger.json'), 'utf8');
        const blocks = raw.trim() ? decode(raw) : [];
        if (!Array.isArray(blocks)) throw new Error('Legacy ledger must be a block array.');
        this.replaceChain(blocks);
        if (!isDeepStrictEqual(this.readChain(), blocks)) throw new Error('Migrated ledger differs from original.');
        report.blocks = blocks.length;
        for (const block of blocks.filter((block: any) => block.type === 'ENERGY_TRANSACTION' && block.payload.event_type === 'CHARGING_SESSION_COMPLETED')) {
          const p = block.payload;
          const dataset = this.db.prepare('SELECT id FROM datasets WHERE id=?').get(p.dataset_id ?? '') ? p.dataset_id : null;
          const session = dataset && p.session_id ? String(p.session_id) : null;
          if (dataset && session) {
            if (this.transactionBlock(dataset, session)) continue;
            const negotiation = p.negotiation_id && this.db.prepare('SELECT 1 FROM negotiations WHERE dataset_id=? AND id=?').get(dataset, p.negotiation_id);
            this.updateSession(dataset, session, { ...p, status: 'completed', timestamp: p.simulated_timestamp || block.timestamp,
              negotiation_id: negotiation ? p.negotiation_id : null });
          }
          this.addEnergyTransaction(block, dataset, session);
        }
      }
      this.db.prepare("INSERT INTO store_meta VALUES('json_migration',?)").run(json(report));
      return report;
    });
  }

  // -------------------- Real-Time EV App Methods (v2) --------------------

  listStations(): StationRecord[] {
    return this.db.prepare('SELECT * FROM ev_stations ORDER BY category, name').all().map((row) => ({
      id: String(row.id),
      name: String(row.name),
      category: row.category as StationRecord['category'],
      address: String(row.address),
      total_bays: Number(row.total_bays),
      grid_capacity_kw: Number(row.grid_capacity_kw),
      max_bay_kw: Number(row.max_bay_kw),
      connector_types: decode(row.connector_types),
      tariff_per_kwh: Number(row.tariff_per_kwh),
      open_hour: Number(row.open_hour),
      close_hour: Number(row.close_hour),
      status: String(row.status),
    }));
  }

  getStation(id: string): StationRecord | undefined {
    const row = this.db.prepare('SELECT * FROM ev_stations WHERE id=?').get(id);
    if (!row) return undefined;
    return {
      id: String(row.id),
      name: String(row.name),
      category: row.category as StationRecord['category'],
      address: String(row.address),
      total_bays: Number(row.total_bays),
      grid_capacity_kw: Number(row.grid_capacity_kw),
      max_bay_kw: Number(row.max_bay_kw),
      connector_types: decode(row.connector_types),
      tariff_per_kwh: Number(row.tariff_per_kwh),
      open_hour: Number(row.open_hour),
      close_hour: Number(row.close_hour),
      status: String(row.status),
    };
  }

  private mapTokenRow(row: any): TokenRecord {
    return {
      id: Number(row.id),
      token_code: String(row.token_code),
      user_id: String(row.user_id),
      vehicle_id: row.vehicle_id ? String(row.vehicle_id) : null,
      station_id: String(row.station_id),
      station_name: String(row.station_name),
      station_category: row.station_category as TokenRecord['station_category'],
      vehicle_label: String(row.vehicle_label),
      plate_number: String(row.plate_number || ''),
      connector_type: String(row.connector_type),
      battery_capacity_kwh: Number(row.battery_capacity_kwh),
      max_accept_kw: Number(row.max_accept_kw),
      current_soc_pct: Number(row.current_soc_pct),
      min_required_soc_pct: Number(row.min_required_soc_pct),
      target_soc_pct: Number(row.target_soc_pct),
      energy_needed_kwh: Number(row.energy_needed_kwh),
      min_energy_needed_kwh: Number(row.min_energy_needed_kwh),
      situation: row.situation as TokenRecord['situation'],
      trip_distance_km: Number(row.trip_distance_km),
      user_priority: row.user_priority as TokenRecord['user_priority'],
      departure_deadline: String(row.departure_deadline),
      requested_at: String(row.requested_at),
      slot_start: row.slot_start ? String(row.slot_start) : null,
      slot_end: row.slot_end ? String(row.slot_end) : null,
      assigned_bay: row.assigned_bay ? String(row.assigned_bay) : null,
      allocated_kw: Number(row.allocated_kw),
      estimated_minutes: Number(row.estimated_minutes),
      priority_score: Number(row.priority_score),
      priority_band: Number(row.priority_band),
      queue_position: row.queue_position !== null && row.queue_position !== undefined ? Number(row.queue_position) : null,
      priority_breakdown: row.priority_breakdown ? decode(row.priority_breakdown) : null,
      explanation: String(row.explanation || ''),
      min_charge_warning: row.min_charge_warning ? String(row.min_charge_warning) : null,
      fairness_boost: Number(row.fairness_boost || 0),
      status: row.status as TokenRecord['status'],
      completed_kwh: row.completed_kwh !== null && row.completed_kwh !== undefined ? Number(row.completed_kwh) : null,
      completed_at: row.completed_at ? String(row.completed_at) : null,
      updated_at: String(row.updated_at),
      ledger_hash: row.ledger_hash ? String(row.ledger_hash) : null,
      slot_locked: Number(row.slot_locked || 0),
      requested_start: row.requested_start ? String(row.requested_start) : null,
      requested_end: row.requested_end ? String(row.requested_end) : null,
      penalty_amount: Number(row.penalty_amount || 0),
      overstay_minutes: Number(row.overstay_minutes || 0),
      grace_period_min: Number(row.grace_period_min ?? 5),
      extended_minutes: Number(row.extended_minutes || 0),
      bonus_points_redeemed: Number(row.bonus_points_redeemed || 0),
      skip_day_opt_in: Number(row.skip_day_opt_in || 0),
      power_level: (row.power_level === 'LOW' || row.power_level === 'MEDIUM' ? row.power_level : 'HIGH') as 'HIGH' | 'MEDIUM' | 'LOW',
      estimated_cost_inr: Number(row.estimated_cost_inr || 0),
      readiness_status: String(row.readiness_status || 'on_track'),
      confirm_after: row.confirm_after ? String(row.confirm_after) : null,
      pending_reason: row.pending_reason ? String(row.pending_reason) : null,
      evaluation_snapshot: row.evaluation_snapshot ? decode(row.evaluation_snapshot) : null,
      paused_kwh: Number(row.paused_kwh || 0),
    };
  }

  getActiveTokensForStation(stationId: string): TokenRecord[] {
    const placeholders = ACTIVE_TOKEN_STATUSES.map(() => '?').join(',');
    return this.db
      .prepare(`SELECT * FROM ev_tokens WHERE station_id=? AND status IN (${placeholders}) ORDER BY COALESCE(queue_position, 999999), requested_at, id`)
      .all(stationId, ...ACTIVE_TOKEN_STATUSES)
      .map((row) => this.mapTokenRow(row));
  }

  getAllActiveTokens(): TokenRecord[] {
    const placeholders = ACTIVE_TOKEN_STATUSES.map(() => '?').join(',');
    return this.db
      .prepare(`SELECT * FROM ev_tokens WHERE status IN (${placeholders}) ORDER BY station_id, COALESCE(queue_position, 999999), requested_at, id`)
      .all(...ACTIVE_TOKEN_STATUSES)
      .map((row) => this.mapTokenRow(row));
  }

  getAllTokens(limit = 500): TokenRecord[] {
    return this.db
      .prepare('SELECT * FROM ev_tokens ORDER BY requested_at DESC, id DESC LIMIT ?')
      .all(limit)
      .map((row) => this.mapTokenRow(row));
  }

  getTokensByUser(userId: string): TokenRecord[] {
    return this.db
      .prepare('SELECT * FROM ev_tokens WHERE user_id=? ORDER BY requested_at DESC, id DESC')
      .all(userId)
      .map((row) => this.mapTokenRow(row));
  }

  getTokenByIdOrCode(idOrCode: string): TokenRecord | undefined {
    const row = /^\d+$/.test(idOrCode)
      ? this.db.prepare('SELECT * FROM ev_tokens WHERE id=?').get(Number(idOrCode))
      : this.db.prepare('SELECT * FROM ev_tokens WHERE token_code=?').get(idOrCode.toUpperCase());
    return row ? this.mapTokenRow(row) : undefined;
  }

  applyScheduleUpdates(updates: ComputedTokenUpdate[], nowIso = new Date().toISOString()) {
    const stmt = this.db.prepare(`
      UPDATE ev_tokens SET
        energy_needed_kwh=?,
        min_energy_needed_kwh=?,
        slot_start=?,
        slot_end=?,
        assigned_bay=?,
        allocated_kw=?,
        estimated_minutes=?,
        priority_score=?,
        priority_band=?,
        queue_position=?,
        priority_breakdown=?,
        explanation=?,
        min_charge_warning=?,
        fairness_boost=?,
        status=?,
        power_level=?,
        estimated_cost_inr=?,
        readiness_status=?,
        confirm_after=?,
        pending_reason=?,
        updated_at=?
      WHERE id=?
    `);
    for (const u of updates) {
      stmt.run(
        u.energy_needed_kwh,
        u.min_energy_needed_kwh,
        u.slot_start,
        u.slot_end,
        u.assigned_bay,
        u.allocated_kw,
        u.estimated_minutes,
        u.priority_score,
        u.priority_band,
        u.queue_position,
        json(u.priority_breakdown),
        u.explanation,
        u.min_charge_warning,
        u.fairness_boost,
        u.status,
        u.power_level,
        u.estimated_cost_inr,
        u.readiness_status,
        u.confirm_after,
        u.pending_reason,
        nowIso,
        u.id
      );
    }
  }

  nextTokenNumber(): number {
    const row = this.db.prepare('SELECT COALESCE(MAX(id), 0) AS max_id FROM ev_tokens').get();
    return Number(row?.max_id ?? 0) + 1;
  }

  listUserVehicles(userId: string) {
    return this.db
      .prepare('SELECT * FROM ev_vehicles WHERE user_id=? ORDER BY is_primary DESC, created_at ASC')
      .all(userId)
      .map((row) => ({
        id: String(row.id),
        user_id: String(row.user_id),
        label: String(row.label),
        plate_number: String(row.plate_number || ''),
        connector_type: String(row.connector_type),
        battery_capacity_kwh: Number(row.battery_capacity_kwh),
        max_accept_kw: Number(row.max_accept_kw),
        default_target_soc: Number(row.default_target_soc),
        default_min_soc: Number(row.default_min_soc),
        is_primary: Boolean(row.is_primary),
        created_at: String(row.created_at),
      }));
  }

  getUserBonusPoints(userId: string): number {
    const row = this.db.prepare('SELECT bonus_points FROM ev_users WHERE id=?').get(userId);
    return Number(row?.bonus_points ?? 0);
  }

  listBonusLedger(userId: string, limit = 25) {
    return this.db
      .prepare('SELECT * FROM ev_bonus_ledger WHERE user_id=? ORDER BY created_at DESC, id DESC LIMIT ?')
      .all(userId, limit)
      .map((r) => ({
        id: Number(r.id),
        delta_points: Number(r.delta_points),
        kind: String(r.kind),
        reason: String(r.reason),
        token_code: r.token_code ? String(r.token_code) : null,
        ledger_hash: String(r.ledger_hash),
        created_at: String(r.created_at),
      }));
  }

  getUserHabit(userId: string) {
    const r = this.db.prepare('SELECT * FROM ev_user_habits WHERE user_id=?').get(userId);
    if (!r) return null;
    return {
      user_id: String(r.user_id),
      usual_charge_hour: r.usual_charge_hour !== null && r.usual_charge_hour !== undefined ? Number(r.usual_charge_hour) : null,
      usual_departure_hour: r.usual_departure_hour !== null && r.usual_departure_hour !== undefined ? Number(r.usual_departure_hour) : null,
      avg_kwh_per_km: Number(r.avg_kwh_per_km),
      avg_trip_km: Number(r.avg_trip_km),
      avg_target_soc: Number(r.avg_target_soc),
      sample_count: Number(r.sample_count),
      confirmed_notes: String(r.confirmed_notes || ''),
      updated_at: String(r.updated_at),
    };
  }

  upsertUserHabit(habit: {
    user_id: string;
    usual_charge_hour: number | null;
    usual_departure_hour: number | null;
    avg_kwh_per_km: number;
    avg_trip_km: number;
    avg_target_soc: number;
    sample_count: number;
    confirmed_notes: string;
    updated_at: string;
  }) {
    this.db
      .prepare(
        `INSERT INTO ev_user_habits
          (user_id, usual_charge_hour, usual_departure_hour, avg_kwh_per_km, avg_trip_km, avg_target_soc, sample_count, confirmed_notes, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           usual_charge_hour=excluded.usual_charge_hour,
           usual_departure_hour=excluded.usual_departure_hour,
           avg_kwh_per_km=excluded.avg_kwh_per_km,
           avg_trip_km=excluded.avg_trip_km,
           avg_target_soc=excluded.avg_target_soc,
           sample_count=excluded.sample_count,
           confirmed_notes=excluded.confirmed_notes,
           updated_at=excluded.updated_at`
      )
      .run(
        habit.user_id,
        habit.usual_charge_hour,
        habit.usual_departure_hour,
        habit.avg_kwh_per_km,
        habit.avg_trip_km,
        habit.avg_target_soc,
        habit.sample_count,
        habit.confirmed_notes,
        habit.updated_at
      );
  }

  listActiveTempPreferences(userId: string, nowIso = new Date().toISOString()) {
    // Auto-expire past end date
    this.db
      .prepare('UPDATE ev_temp_preferences SET active=0 WHERE user_id=? AND active=1 AND expires_at<=?')
      .run(userId, nowIso);
    return this.db
      .prepare('SELECT * FROM ev_temp_preferences WHERE user_id=? AND active=1 ORDER BY expires_at ASC')
      .all(userId)
      .map((r) => ({
        id: Number(r.id),
        user_id: String(r.user_id),
        label: String(r.label),
        target_soc_pct: r.target_soc_pct !== null && r.target_soc_pct !== undefined ? Number(r.target_soc_pct) : null,
        min_soc_pct: r.min_soc_pct !== null && r.min_soc_pct !== undefined ? Number(r.min_soc_pct) : null,
        preferred_start_hour: r.preferred_start_hour !== null && r.preferred_start_hour !== undefined ? Number(r.preferred_start_hour) : null,
        preferred_end_hour: r.preferred_end_hour !== null && r.preferred_end_hour !== undefined ? Number(r.preferred_end_hour) : null,
        expires_at: String(r.expires_at),
        active: Number(r.active),
        created_at: String(r.created_at),
      }));
  }

  listPendingHabitPrompts(userId: string, nowIso = new Date().toISOString()) {
    // Auto-discard prompts whose 48h response window has expired without erasing learned profile
    this.db
      .prepare("UPDATE ev_habit_change_prompts SET status='discarded' WHERE user_id=? AND status='pending' AND expires_at<=?")
      .run(userId, nowIso);
    return this.db
      .prepare("SELECT * FROM ev_habit_change_prompts WHERE user_id=? AND status='pending' ORDER BY created_at DESC")
      .all(userId)
      .map((r) => ({
        id: Number(r.id),
        user_id: String(r.user_id),
        detected_summary: String(r.detected_summary),
        proposed_json: decode(r.proposed_json),
        expires_at: String(r.expires_at),
        status: String(r.status),
        created_at: String(r.created_at),
      }));
  }
}
