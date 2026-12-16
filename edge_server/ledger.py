"""Thread-safe SQLite SHA-256 hash-chain audit ledger for clinical encounters."""

from __future__ import annotations

import hashlib
import json
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

GENESIS_HASH = "0" * 64


def canonical_json(obj: Any) -> str:
    """Serialize obj deterministically for cryptographic hashing."""
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def compute_sha256_json(obj: Any) -> str:
    return hashlib.sha256(canonical_json(obj).encode("utf-8")).hexdigest()


def compute_block_hash(
    encounter_id: str,
    timestamp: str,
    unit: str,
    clinician: str,
    payload_hash: str,
    previous_hash: str,
) -> str:
    raw = f"{encounter_id}|{timestamp}|{unit}|{clinician}|{payload_hash}|{previous_hash}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


class AuditLedger:
    """Append-only SQLite SHA-256 hash-chain ledger."""

    def __init__(self, db_path: Path | str) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=10.0)
        conn.row_factory = sqlite3.Row
        return conn

    def _init_db(self) -> None:
        with self._lock, self._connect() as conn:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("PRAGMA synchronous=NORMAL")
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS ledger_blocks (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    encounter_id TEXT NOT NULL UNIQUE,
                    timestamp TEXT NOT NULL,
                    unit TEXT NOT NULL,
                    clinician TEXT NOT NULL,
                    title TEXT NOT NULL,
                    transcript TEXT NOT NULL,
                    payload_json TEXT NOT NULL,
                    payload_hash TEXT NOT NULL,
                    previous_hash TEXT NOT NULL,
                    block_hash TEXT NOT NULL
                )
                """
            )
            conn.commit()

    def append_record(
        self,
        encounter_id: str,
        unit: str,
        clinician: str,
        title: str,
        transcript: str,
        payload: dict[str, Any],
        timestamp: str | None = None,
    ) -> dict[str, Any]:
        ts = timestamp or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        payload_str = canonical_json(payload)
        payload_hash = hashlib.sha256(payload_str.encode("utf-8")).hexdigest()

        with self._lock, self._connect() as conn:
            existing = conn.execute(
                """
                SELECT id, encounter_id, timestamp, unit, clinician, title,
                       transcript, payload_hash, previous_hash, block_hash
                FROM ledger_blocks
                WHERE encounter_id = ?
                LIMIT 1
                """,
                (encounter_id,),
            ).fetchone()
            if existing is not None:
                if (
                    existing["transcript"] == transcript
                    and existing["unit"] == unit
                    and existing["clinician"] == clinician
                ):
                    return {
                        "block_id": int(existing["id"]),
                        "encounter_id": existing["encounter_id"],
                        "timestamp": existing["timestamp"],
                        "unit": existing["unit"],
                        "clinician": existing["clinician"],
                        "title": existing["title"],
                        "payload_hash": existing["payload_hash"],
                        "previous_hash": existing["previous_hash"],
                        "block_hash": existing["block_hash"],
                    }
                raise ValueError(
                    f"Encounter '{encounter_id}' is already sealed in the audit ledger with different clinical content."
                )

            row = conn.execute(
                "SELECT block_hash FROM ledger_blocks ORDER BY id DESC LIMIT 1"
            ).fetchone()
            previous_hash = row["block_hash"] if row else GENESIS_HASH
            block_hash = compute_block_hash(
                encounter_id=encounter_id,
                timestamp=ts,
                unit=unit,
                clinician=clinician,
                payload_hash=payload_hash,
                previous_hash=previous_hash,
            )
            cur = conn.execute(
                """
                INSERT INTO ledger_blocks (
                    encounter_id, timestamp, unit, clinician, title,
                    transcript, payload_json, payload_hash, previous_hash, block_hash
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    encounter_id,
                    ts,
                    unit,
                    clinician,
                    title,
                    transcript,
                    payload_str,
                    payload_hash,
                    previous_hash,
                    block_hash,
                ),
            )
            conn.commit()
            block_id = int(cur.lastrowid)

        return {
            "block_id": block_id,
            "encounter_id": encounter_id,
            "timestamp": ts,
            "unit": unit,
            "clinician": clinician,
            "title": title,
            "payload_hash": payload_hash,
            "previous_hash": previous_hash,
            "block_hash": block_hash,
        }

    def list_records_with_verification(
        self,
        limit: int = 100,
    ) -> tuple[list[dict[str, Any]], dict[str, Any]]:
        verification = self.verify_chain()
        chain_valid = bool(verification["valid"])
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                """
                SELECT id, encounter_id, timestamp, unit, clinician, title,
                       transcript, payload_json, payload_hash, previous_hash, block_hash
                FROM ledger_blocks
                ORDER BY id DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()

        status = "verified" if chain_valid else "unverified"
        out: list[dict[str, Any]] = []
        for row in rows:
            out.append(
                {
                    "id": str(row["id"]),
                    "encounter_id": row["encounter_id"],
                    "timestamp": row["timestamp"],
                    "unit": row["unit"],
                    "clinician": row["clinician"],
                    "title": row["title"],
                    "transcript": row["transcript"],
                    "payload": json.loads(row["payload_json"]),
                    "payload_hash": row["payload_hash"],
                    "previous_hash": row["previous_hash"],
                    "block_hash": row["block_hash"],
                    "status": status,
                }
            )
        return out, verification

    def list_records(self, limit: int = 100) -> list[dict[str, Any]]:
        records, _ = self.list_records_with_verification(limit=limit)
        return records

    def count_blocks(self) -> int:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT COUNT(*) AS cnt FROM ledger_blocks").fetchone()
            return int(row["cnt"]) if row else 0

    def verify_chain(self) -> dict[str, Any]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                """
                SELECT id, encounter_id, timestamp, unit, clinician,
                       payload_json, payload_hash, previous_hash, block_hash
                FROM ledger_blocks
                ORDER BY id ASC
                """
            ).fetchall()

        expected_prev = GENESIS_HASH
        head_hash = GENESIS_HASH
        for row in rows:
            try:
                recomputed_payload = compute_sha256_json(json.loads(row["payload_json"]))
            except Exception:
                recomputed_payload = hashlib.sha256(
                    row["payload_json"].encode("utf-8")
                ).hexdigest()

            if row["payload_hash"] != recomputed_payload:
                return {
                    "valid": False,
                    "block_count": len(rows),
                    "head_hash": head_hash,
                    "invalid_block_id": int(row["id"]),
                    "reason": f"Payload hash mismatch on block {row['id']}",
                }

            if row["previous_hash"] != expected_prev:
                return {
                    "valid": False,
                    "block_count": len(rows),
                    "head_hash": head_hash,
                    "invalid_block_id": int(row["id"]),
                    "reason": f"Previous hash broken on block {row['id']}",
                }

            expected_block = compute_block_hash(
                encounter_id=row["encounter_id"],
                timestamp=row["timestamp"],
                unit=row["unit"],
                clinician=row["clinician"],
                payload_hash=row["payload_hash"],
                previous_hash=row["previous_hash"],
            )
            if row["block_hash"] != expected_block:
                return {
                    "valid": False,
                    "block_count": len(rows),
                    "head_hash": head_hash,
                    "invalid_block_id": int(row["id"]),
                    "reason": f"Block hash mismatch on block {row['id']}",
                }

            expected_prev = row["block_hash"]
            head_hash = row["block_hash"]

        return {
            "valid": True,
            "block_count": len(rows),
            "head_hash": head_hash if rows else GENESIS_HASH,
            "invalid_block_id": None,
            "reason": None,
        }
