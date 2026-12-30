"""SQLite persistence layer for FedGrid Agents ml-service.

All queries use parameterized SQL statements. Node energy readings are stored
with explicit node_id partitioning and queried strictly per node during FL.
"""

import json
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

from app.config import settings


def get_db_path() -> Path:
    """Resolve and ensure parent directory exists for SQLite database."""
    path = Path(settings.db_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


@contextmanager
def get_connection() -> Iterator[sqlite3.Connection]:
    """Yield a SQLite connection with row_factory enabled and safe commit/rollback."""
    conn = sqlite3.connect(str(get_db_path()), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db() -> None:
    """Create database tables and indexes if they do not exist."""
    with get_connection() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS nodes (
                id TEXT PRIMARY KEY,
                node_type TEXT NOT NULL,
                charger_count INTEGER NOT NULL,
                battery_capacity_kwh REAL NOT NULL,
                battery_level REAL NOT NULL,
                policy TEXT NOT NULL,
                sample_count INTEGER NOT NULL,
                avg_kwh REAL NOT NULL,
                peak_kwh REAL NOT NULL,
                min_kwh REAL NOT NULL,
                pos_x REAL NOT NULL,
                pos_z REAL NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS node_partitions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                node_id TEXT NOT NULL,
                timestamp TEXT NOT NULL,
                kwh REAL NOT NULL,
                FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_partitions_node_ts
                ON node_partitions(node_id, timestamp);

            CREATE TABLE IF NOT EXISTS fl_rounds (
                round_number INTEGER PRIMARY KEY,
                global_mae REAL NOT NULL,
                global_rmse REAL NOT NULL,
                local_avg_mae REAL NOT NULL,
                centralized_mae REAL NOT NULL,
                centralized_rmse REAL NOT NULL,
                per_node_error_json TEXT NOT NULL,
                participants_json TEXT NOT NULL,
                update_bytes INTEGER NOT NULL,
                model_hash TEXT NOT NULL,
                weights_json TEXT NOT NULL,
                bias REAL NOT NULL,
                timestamp TEXT NOT NULL,
                ledger_block_index INTEGER
            );

            CREATE TABLE IF NOT EXISTS environment_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS negotiations (
                id TEXT PRIMARY KEY,
                timestamp TEXT NOT NULL,
                bids_json TEXT NOT NULL,
                coordinator_decision_json TEXT NOT NULL,
                schedule_json TEXT NOT NULL,
                explanation TEXT NOT NULL,
                mode TEXT NOT NULL,
                ledger_block_index INTEGER
            );
            """
        )
        # Safe schema migration if DB was created prior to Stage 3
        cols = [r["name"] for r in conn.execute("PRAGMA table_info(fl_rounds)").fetchall()]
        if "ledger_block_index" not in cols:
            conn.execute("ALTER TABLE fl_rounds ADD COLUMN ledger_block_index INTEGER")


def clear_environment_data() -> None:
    """Reset environment, partitions, FL rounds, and negotiation history on new upload."""
    with get_connection() as conn:
        conn.execute("DELETE FROM node_partitions")
        conn.execute("DELETE FROM nodes")
        conn.execute("DELETE FROM fl_rounds")
        conn.execute("DELETE FROM environment_meta")
        conn.execute("DELETE FROM negotiations")


def set_meta(key: str, value: object) -> None:
    """Persist a JSON-encoded environment metadata entry."""
    encoded = json.dumps(value)
    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO environment_meta (key, value)
            VALUES (?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
            """,
            (key, encoded),
        )


def get_meta(key: str, default: object = None) -> object:
    """Retrieve and decode a metadata entry, or return default if missing."""
    with get_connection() as conn:
        row = conn.execute(
            "SELECT value FROM environment_meta WHERE key = ?",
            (key,),
        ).fetchone()
    if row is None:
        return default
    return json.loads(row["value"])
