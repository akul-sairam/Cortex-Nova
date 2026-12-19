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
SCHEMA_VERSION = 1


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
    title: str,
    transcript: str,
    payload_hash: str,
    previous_hash: str,
) -> str:
    """Hash all immutable block fields using canonical JSON array (no delimiter ambiguity)."""
    encoded = canonical_json(
        [
            "v2",
            encounter_id,
            timestamp,
            unit,
            clinician,
            title,
            transcript,
            payload_hash,
            previous_hash,
        ]
    )
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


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
            conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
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
                       transcript, payload_json, payload_hash, previous_hash, block_hash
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
                        "transcript": existing["transcript"],
                        "payload": json.loads(existing["payload_json"]),
                        "payload_hash": existing["payload_hash"],
                        "previous_hash": existing["previous_hash"],
                        "block_hash": existing["block_hash"],
                        "idempotent_replay": True,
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
                title=title,
                transcript=transcript,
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
            "transcript": transcript,
            "payload": payload,
            "payload_hash": payload_hash,
            "previous_hash": previous_hash,
            "block_hash": block_hash,
            "idempotent_replay": False,
        }

    def get_record(self, encounter_id: str) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                """
                SELECT id, encounter_id, timestamp, unit, clinician, title,
                       transcript, payload_json, payload_hash, previous_hash, block_hash
                FROM ledger_blocks
                WHERE encounter_id = ?
                LIMIT 1
                """,
                (encounter_id,),
            ).fetchone()
        if row is None:
            return None
        verification = self.verify_chain()
        return {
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
            "status": "verified" if verification["valid"] else "unverified",
            "verification": verification,
        }

    def next_amendment_id(self, base_encounter_id: str) -> str:
        """Compute next append-only versioned ID (e.g., ENC-1#v2, ENC-1#v3)."""
        root_id = base_encounter_id.split("#v", 1)[0]
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT encounter_id FROM ledger_blocks WHERE encounter_id = ? OR encounter_id LIKE ?",
                (root_id, f"{root_id}#v%"),
            ).fetchall()
        max_ver = 1
        for row in rows:
            eid = str(row["encounter_id"])
            if "#v" in eid:
                try:
                    max_ver = max(max_ver, int(eid.split("#v", 1)[1]))
                except ValueError:
                    continue
        return f"{root_id}#v{max_ver + 1}"

    def list_records_with_verification(
        self,
        limit: int = 100,
        offset: int = 0,
        search: str | None = None,
    ) -> tuple[list[dict[str, Any]], dict[str, Any], int]:
        safe_limit = max(1, min(500, int(limit)))
        safe_offset = max(0, int(offset))
        verification = self.verify_chain()
        chain_valid = bool(verification["valid"])

        where_sql = ""
        params: list[Any] = []
        if search and search.strip():
            needle = f"%{search.strip()}%"
            where_sql = "WHERE encounter_id LIKE ? OR title LIKE ? OR transcript LIKE ? OR clinician LIKE ? OR unit LIKE ?"
            params.extend([needle, needle, needle, needle, needle])

        with self._lock, self._connect() as conn:
            total_row = conn.execute(
                f"SELECT COUNT(*) AS cnt FROM ledger_blocks {where_sql}",
                tuple(params),
            ).fetchone()
            total_count = int(total_row["cnt"]) if total_row else 0
            rows = conn.execute(
                f"""
                SELECT id, encounter_id, timestamp, unit, clinician, title,
                       transcript, payload_json, payload_hash, previous_hash, block_hash
                FROM ledger_blocks
                {where_sql}
                ORDER BY id DESC
                LIMIT ? OFFSET ?
                """,
                tuple([*params, safe_limit, safe_offset]),
            ).fetchall()

        invalid_ids = set(verification.get("invalid_blocks") or [])
        out: list[dict[str, Any]] = []
        for row in rows:
            block_id = int(row["id"])
            block_ok = chain_valid and block_id not in invalid_ids
            out.append(
                {
                    "id": str(block_id),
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
                    "status": "verified" if block_ok else "unverified",
                }
            )
        return out, verification, total_count

    def list_records(self, limit: int = 100) -> list[dict[str, Any]]:
        records, _, _ = self.list_records_with_verification(limit=limit)
        return records

    def count_blocks(self) -> int:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT COUNT(*) AS cnt FROM ledger_blocks").fetchone()
            return int(row["cnt"]) if row else 0

    def verify_chain(self) -> dict[str, Any]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                """
                SELECT id, encounter_id, timestamp, unit, clinician, title,
                       transcript, payload_json, payload_hash, previous_hash, block_hash
                FROM ledger_blocks
                ORDER BY id ASC
                """
            ).fetchall()

        expected_prev = GENESIS_HASH
        head_hash = GENESIS_HASH
        invalid_blocks: list[int] = []
        reasons: list[str] = []

        for row in rows:
            block_id = int(row["id"])
            try:
                parsed_payload = json.loads(row["payload_json"])
                recomputed_payload = compute_sha256_json(parsed_payload)
            except Exception:
                parsed_payload = None
                recomputed_payload = hashlib.sha256(
                    row["payload_json"].encode("utf-8")
                ).hexdigest()

            block_failed = False
            if row["payload_hash"] != recomputed_payload:
                invalid_blocks.append(block_id)
                reasons.append(f"Payload hash mismatch on block {block_id}")
                block_failed = True
            elif isinstance(parsed_payload, dict) and "transcript" in parsed_payload:
                if parsed_payload.get("transcript") != row["transcript"]:
                    invalid_blocks.append(block_id)
                    reasons.append(f"Transcript column mismatch on block {block_id}")
                    block_failed = True

            if not block_failed and row["previous_hash"] != expected_prev:
                invalid_blocks.append(block_id)
                reasons.append(f"Previous hash broken on block {block_id}")
                block_failed = True

            if not block_failed:
                expected_block = compute_block_hash(
                    encounter_id=row["encounter_id"],
                    timestamp=row["timestamp"],
                    unit=row["unit"],
                    clinician=row["clinician"],
                    title=row["title"],
                    transcript=row["transcript"],
                    payload_hash=row["payload_hash"],
                    previous_hash=row["previous_hash"],
                )
                if row["block_hash"] != expected_block:
                    invalid_blocks.append(block_id)
                    reasons.append(f"Block hash mismatch on block {block_id}")

            expected_prev = row["block_hash"]
            head_hash = row["block_hash"]

        if invalid_blocks:
            return {
                "valid": False,
                "block_count": len(rows),
                "head_hash": head_hash,
                "invalid_block_id": invalid_blocks[0],
                "invalid_blocks": invalid_blocks,
                "reason": reasons[0],
                "reasons": reasons,
            }

        return {
            "valid": True,
            "block_count": len(rows),
            "head_hash": head_hash if rows else GENESIS_HASH,
            "invalid_block_id": None,
            "invalid_blocks": [],
            "reason": None,
            "reasons": [],
        }
