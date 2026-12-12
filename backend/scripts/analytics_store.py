#!/usr/bin/env python3

from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path


SCRIPT_DIR = Path(__file__).resolve().parent
BACKEND_DIR = SCRIPT_DIR.parent
DEFAULT_SCHEMA = BACKEND_DIR / "analytics_schema.sql"


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def parse_iso(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


def clamp_status(value: str | None) -> str:
    normalized = (value or "checking").strip().lower()
    if normalized in {"online", "offline", "checking"}:
        return normalized
    return "checking"


def load_json_array(path: Path) -> list[dict]:
    if not path.exists():
        return []
    payload = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(payload, list):
        raise ValueError(f"{path} precisa conter uma lista JSON")
    return [item for item in payload if isinstance(item, dict)]


def connect(db_path: Path) -> sqlite3.Connection:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    schema = DEFAULT_SCHEMA.read_text(encoding="utf-8")
    conn.executescript(schema)
    return conn


def load_json_object_relaxed(path: Path) -> dict | None:
    if not path.exists():
        return None

    raw = path.read_text(encoding="utf-8").strip()
    if not raw:
        return None

    if raw.endswith("\\n"):
        raw = raw[:-2].rstrip()

    decoder = json.JSONDecoder()
    try:
        payload, _ = decoder.raw_decode(raw)
    except json.JSONDecodeError:
        return None

    return payload if isinstance(payload, dict) else None


def parse_run_id_timestamp(run_id: str | None) -> str | None:
    if not run_id:
        return None

    try:
        return datetime.strptime(run_id, "%Y%m%dT%H%M%S%z").isoformat()
    except ValueError:
        return None


def sync_database(
    cameras: list[dict], analytics_db: Path, checks: list[dict], source_path: Path | None = None
) -> dict:
    imported_at = utc_now_iso()
    current_cameras: dict[str, dict] = {}

    for raw in cameras:
        camera_id = str(raw.get("id") or raw.get("url") or raw.get("ip") or "").strip()
        url = str(raw.get("url") or "").strip()
        ip = str(raw.get("ip") or "").strip()
        if not camera_id or not url or not ip:
            continue

        status = clamp_status(raw.get("status"))
        checked_at = raw.get("lastCheckedAt") or raw.get("lastSeenAt")
        if source_path is not None:
            checked_at = raw.get("lastCheckedAt") or raw.get("updatedAt") or checked_at or imported_at
        updated_at = raw.get("updatedAt") or checked_at or imported_at

        current_cameras[camera_id] = {
            "camera_id": camera_id,
            "ip": ip,
            "url": url,
            "port": raw.get("port") or 554,
            "path": raw.get("path") or "/",
            "country": raw.get("country") or "Unknown",
            "city": raw.get("city") or "Unknown",
            "asn": raw.get("asn"),
            "org": raw.get("org"),
            "group_id": raw.get("groupId"),
            "group_size": int(raw.get("groupSize") or 1),
            "is_dvr": 1 if raw.get("isDvr") else 0,
            "status": status,
            "response_time_ms": raw.get("responseTimeMs"),
            "first_seen": raw.get("firstSeen"),
            "last_seen_at": raw.get("lastSeenAt"),
            "last_checked_at": checked_at,
            "updated_at": updated_at,
            "imported_at": imported_at,
            "error": raw.get("lastError"),
        }

    with connect(analytics_db) as conn:
        conn.execute("BEGIN")
        camera_ids = list(current_cameras.keys())

        if camera_ids:
            placeholders = ", ".join("?" for _ in camera_ids)
            conn.execute(
                f"DELETE FROM camera_checks WHERE camera_id NOT IN ({placeholders})",
                camera_ids,
            )
            conn.execute(
                f"DELETE FROM cameras_current WHERE camera_id NOT IN ({placeholders})",
                camera_ids,
            )
        else:
            conn.execute("DELETE FROM camera_checks")
            conn.execute("DELETE FROM cameras_current")

        for camera in current_cameras.values():
            existing = conn.execute(
                "SELECT first_seen FROM cameras_current WHERE camera_id = ?",
                (camera["camera_id"],),
            ).fetchone()
            first_seen = camera["first_seen"] or (existing["first_seen"] if existing else None)

            conn.execute(
                """
                INSERT INTO cameras_current (
                  camera_id, ip, url, port, path, country, city, asn, org, group_id,
                  group_size, is_dvr, status, response_time_ms, first_seen, last_seen_at,
                  last_checked_at, updated_at, imported_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(camera_id) DO UPDATE SET
                  ip = excluded.ip,
                  url = excluded.url,
                  port = excluded.port,
                  path = excluded.path,
                  country = excluded.country,
                  city = excluded.city,
                  asn = excluded.asn,
                  org = excluded.org,
                  group_id = excluded.group_id,
                  group_size = excluded.group_size,
                  is_dvr = excluded.is_dvr,
                  status = excluded.status,
                  response_time_ms = excluded.response_time_ms,
                  first_seen = COALESCE(cameras_current.first_seen, excluded.first_seen),
                  last_seen_at = excluded.last_seen_at,
                  last_checked_at = excluded.last_checked_at,
                  updated_at = excluded.updated_at,
                  imported_at = excluded.imported_at
                """,
                (
                    camera["camera_id"],
                    camera["ip"],
                    camera["url"],
                    camera["port"],
                    camera["path"],
                    camera["country"],
                    camera["city"],
                    camera["asn"],
                    camera["org"],
                    camera["group_id"],
                    camera["group_size"],
                    camera["is_dvr"],
                    camera["status"],
                    camera["response_time_ms"],
                    first_seen,
                    camera["last_seen_at"],
                    camera["last_checked_at"],
                    camera["updated_at"],
                    camera["imported_at"],
                ),
            )

        pending = [check for check in checks if check["cameraId"] in current_cameras]
        checked_ids = {check["cameraId"] for check in pending}
        for camera in current_cameras.values():
            camera_id = camera["camera_id"]
            if camera_id in checked_ids or not camera["last_checked_at"]:
                continue
            if source_path is None and conn.execute(
                "SELECT 1 FROM camera_checks WHERE camera_id = ? LIMIT 1", (camera_id,)
            ).fetchone():
                continue
            pending.append({
                "cameraId": camera_id,
                "checkedAt": camera["last_checked_at"],
                "status": camera["status"],
                "responseTimeMs": camera["response_time_ms"],
                "error": camera["error"],
                "source": "sync",
            })

        conn.executemany(
            """
            INSERT OR IGNORE INTO camera_checks (
              camera_id, checked_at, status, response_time_ms, error, source, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                (
                    check["cameraId"],
                    check["checkedAt"],
                    clamp_status(check["status"]),
                    check.get("responseTimeMs"),
                    check.get("error"),
                    check["source"],
                    imported_at,
                )
                for check in pending
            ),
        )

        conn.commit()

    return {
        "ok": True,
        "importedAt": imported_at,
        "count": len(current_cameras),
        "dbFile": str(source_path) if source_path else None,
        "analyticsDb": str(analytics_db),
    }


def query_overview(analytics_db: Path) -> dict:
    now = datetime.now(timezone.utc)
    day_ago = (now - timedelta(days=1)).replace(microsecond=0).isoformat()

    with connect(analytics_db) as conn:
        row = conn.execute(
            """
            SELECT
              COUNT(*) AS total,
              SUM(CASE WHEN status = 'online' THEN 1 ELSE 0 END) AS online,
              SUM(CASE WHEN status = 'offline' THEN 1 ELSE 0 END) AS offline,
              SUM(CASE WHEN status = 'checking' THEN 1 ELSE 0 END) AS checking,
              COUNT(DISTINCT ip) AS unique_ips,
              COUNT(DISTINCT country) AS countries,
              COUNT(DISTINCT CASE WHEN asn IS NOT NULL AND TRIM(asn) <> '' THEN asn END) AS asn_count,
              AVG(response_time_ms) AS avg_response_time_ms,
              SUM(CASE WHEN first_seen >= ? THEN 1 ELSE 0 END) AS new_last_24h,
              SUM(CASE WHEN last_seen_at >= ? THEN 1 ELSE 0 END) AS seen_last_24h
            FROM cameras_current
            """,
            (day_ago, day_ago),
        ).fetchone()

        row = dict(row or {})
        total = int(row.get("total") or 0)
        online = int(row.get("online") or 0)

        return {
            "generatedAt": utc_now_iso(),
            "total": total,
            "online": online,
            "offline": int(row.get("offline") or 0),
            "checking": int(row.get("checking") or 0),
            "uniqueIps": int(row.get("unique_ips") or 0),
            "countries": int(row.get("countries") or 0),
            "asnCount": int(row.get("asn_count") or 0),
            "avgResponseTimeMs": row.get("avg_response_time_ms"),
            "onlineRate": round((online / total) * 100, 2) if total else 0,
            "newLast24h": int(row.get("new_last_24h") or 0),
            "seenLast24h": int(row.get("seen_last_24h") or 0),
        }


def query_history(analytics_db: Path, days: int) -> dict:
    now = datetime.now(timezone.utc)
    since = (now - timedelta(days=max(1, days) - 1)).date().isoformat()

    with connect(analytics_db) as conn:
        rows = conn.execute(
            """
            WITH ranked AS (
              SELECT
                camera_id,
                substr(checked_at, 1, 10) AS day,
                status,
                checked_at,
                ROW_NUMBER() OVER (
                  PARTITION BY camera_id, substr(checked_at, 1, 10)
                  ORDER BY checked_at DESC
                ) AS rn
              FROM camera_checks
              WHERE substr(checked_at, 1, 10) >= ?
            )
            SELECT
              day,
              COUNT(*) AS total,
              SUM(CASE WHEN status = 'online' THEN 1 ELSE 0 END) AS online,
              SUM(CASE WHEN status = 'offline' THEN 1 ELSE 0 END) AS offline,
              SUM(CASE WHEN status = 'checking' THEN 1 ELSE 0 END) AS checking
            FROM ranked
            WHERE rn = 1
            GROUP BY day
            ORDER BY day ASC
            """,
            (since,),
        ).fetchall()

        return {
            "generatedAt": utc_now_iso(),
            "days": days,
            "items": [
                {
                    "day": row["day"],
                    "total": int(row["total"] or 0),
                    "online": int(row["online"] or 0),
                    "offline": int(row["offline"] or 0),
                    "checking": int(row["checking"] or 0),
                }
                for row in rows
            ],
        }


def query_countries(analytics_db: Path, limit: int) -> dict:
    with connect(analytics_db) as conn:
        totals = conn.execute(
            """
            SELECT
              COUNT(*) AS total,
              COUNT(DISTINCT ip) AS unique_ips
            FROM cameras_current
            """
        ).fetchone()
        grand_total = int(totals["total"] or 0) if totals else 0
        grand_unique_ips = int(totals["unique_ips"] or 0) if totals else 0

        rows = conn.execute(
            """
            SELECT
              COALESCE(NULLIF(TRIM(country), ''), 'Unknown') AS country,
              COUNT(*) AS total,
              SUM(CASE WHEN status = 'online' THEN 1 ELSE 0 END) AS online,
              SUM(CASE WHEN status = 'offline' THEN 1 ELSE 0 END) AS offline,
              SUM(CASE WHEN status = 'checking' THEN 1 ELSE 0 END) AS checking,
              COUNT(DISTINCT ip) AS unique_ips,
              AVG(response_time_ms) AS avg_response_time_ms
            FROM cameras_current
            GROUP BY country
            ORDER BY total DESC, country ASC
            LIMIT ?
            """,
            (max(1, limit),),
        ).fetchall()

        items = []
        for row in rows:
            total = int(row["total"] or 0)
            online = int(row["online"] or 0)
            items.append(
                {
                    "country": row["country"],
                    "total": total,
                    "online": online,
                    "offline": int(row["offline"] or 0),
                    "checking": int(row["checking"] or 0),
                    "uniqueIps": int(row["unique_ips"] or 0),
                    "avgResponseTimeMs": row["avg_response_time_ms"],
                    "onlineRate": round((online / total) * 100, 2) if total else 0,
                    "shareOfTotal": round((total / grand_total) * 100, 2)
                    if grand_total
                    else 0,
                    "shareOfUniqueIps": round(
                        ((row["unique_ips"] or 0) / grand_unique_ips) * 100, 2
                    )
                    if grand_unique_ips
                    else 0,
                }
            )

        return {
            "generatedAt": utc_now_iso(),
            "limit": limit,
            "items": items,
        }


def query_asns(analytics_db: Path, limit: int) -> dict:
    with connect(analytics_db) as conn:
        rows = conn.execute(
            """
            SELECT
              COALESCE(NULLIF(TRIM(asn), ''), 'Unknown') AS asn,
              COALESCE(NULLIF(TRIM(org), ''), 'Unknown') AS org,
              COUNT(*) AS total,
              SUM(CASE WHEN status = 'online' THEN 1 ELSE 0 END) AS online,
              SUM(CASE WHEN status = 'offline' THEN 1 ELSE 0 END) AS offline,
              SUM(CASE WHEN status = 'checking' THEN 1 ELSE 0 END) AS checking,
              COUNT(DISTINCT ip) AS unique_ips,
              AVG(response_time_ms) AS avg_response_time_ms
            FROM cameras_current
            GROUP BY asn, org
            ORDER BY total DESC, asn ASC, org ASC
            LIMIT ?
            """,
            (max(1, limit),),
        ).fetchall()

        items = []
        for row in rows:
            total = int(row["total"] or 0)
            online = int(row["online"] or 0)
            items.append(
                {
                    "asn": row["asn"],
                    "org": row["org"],
                    "total": total,
                    "online": online,
                    "offline": int(row["offline"] or 0),
                    "checking": int(row["checking"] or 0),
                    "uniqueIps": int(row["unique_ips"] or 0),
                    "avgResponseTimeMs": row["avg_response_time_ms"],
                    "onlineRate": round((online / total) * 100, 2) if total else 0,
                }
            )

        return {
            "generatedAt": utc_now_iso(),
            "limit": limit,
            "items": items,
        }


def query_camera_history(analytics_db: Path, camera_id: str, limit: int) -> dict:
    with connect(analytics_db) as conn:
        current = conn.execute(
            """
            SELECT camera_id, ip, url, country, city, asn, org, status, first_seen, last_seen_at,
                   last_checked_at, response_time_ms
            FROM cameras_current
            WHERE camera_id = ?
            """,
            (camera_id,),
        ).fetchone()

        rows = conn.execute(
            """
            SELECT checked_at, status, response_time_ms, error, source
            FROM camera_checks
            WHERE camera_id = ?
            ORDER BY checked_at DESC
            LIMIT ?
            """,
            (camera_id, max(1, limit)),
        ).fetchall()

        last_failure = conn.execute(
            """
            SELECT checked_at, status, error
            FROM camera_checks
            WHERE camera_id = ? AND status = 'offline'
            ORDER BY checked_at DESC
            LIMIT 1
            """,
            (camera_id,),
        ).fetchone()

        return {
            "generatedAt": utc_now_iso(),
            "camera": dict(current) if current else None,
            "items": [dict(row) for row in rows],
            "lastFailure": dict(last_failure) if last_failure else None,
        }


def query_rankings(analytics_db: Path, limit: int, checks: int, min_checks: int) -> dict:
    with connect(analytics_db) as conn:
        stable_rows = conn.execute(
            """
            WITH recent_checks AS (
              SELECT
                cc.camera_id,
                cc.checked_at,
                cc.status,
                cc.response_time_ms,
                ROW_NUMBER() OVER (
                  PARTITION BY cc.camera_id
                  ORDER BY cc.checked_at DESC
                ) AS rn
              FROM camera_checks cc
            ),
            sliced AS (
              SELECT * FROM recent_checks WHERE rn <= ?
            ),
            scored AS (
              SELECT
                cur.camera_id,
                cur.ip,
                cur.country,
                cur.city,
                cur.status,
                cur.response_time_ms,
                COUNT(*) AS checks,
                SUM(CASE WHEN sliced.status = 'online' THEN 1 ELSE 0 END) AS online_checks,
                AVG(CASE WHEN sliced.status = 'online' THEN sliced.response_time_ms END) AS avg_online_response_ms
              FROM sliced
              JOIN cameras_current cur ON cur.camera_id = sliced.camera_id
              GROUP BY cur.camera_id, cur.ip, cur.country, cur.city, cur.status, cur.response_time_ms
            )
            SELECT
              *,
              CAST(online_checks AS REAL) / checks AS stability_ratio,
              CASE
                WHEN avg_online_response_ms IS NULL THEN 0.0
                ELSE MAX(0.0, 1.0 - (MIN(avg_online_response_ms, 5000.0) / 5000.0))
              END AS latency_ratio,
              (
                ((CAST(online_checks AS REAL) / checks) * 0.85) +
                (
                  CASE
                    WHEN avg_online_response_ms IS NULL THEN 0.0
                    ELSE MAX(0.0, 1.0 - (MIN(avg_online_response_ms, 5000.0) / 5000.0))
                  END * 0.15
                )
              ) * 100.0 AS composite_score
            FROM scored
            WHERE checks >= ?
            ORDER BY
              composite_score DESC,
              stability_ratio DESC,
              checks DESC,
              avg_online_response_ms ASC,
              ip ASC
            LIMIT ?
            """,
            (max(1, checks), max(1, min_checks), max(1, limit)),
        ).fetchall()

        latency_rows = conn.execute(
            """
            WITH recent_checks AS (
              SELECT
                cc.camera_id,
                cc.checked_at,
                cc.status,
                cc.response_time_ms,
                ROW_NUMBER() OVER (
                  PARTITION BY cc.camera_id
                  ORDER BY cc.checked_at DESC
                ) AS rn
              FROM camera_checks cc
            ),
            sliced AS (
              SELECT * FROM recent_checks WHERE rn <= ?
            )
            SELECT
              cur.camera_id,
              cur.ip,
              cur.country,
              cur.city,
              cur.status,
              COUNT(*) AS checks,
              AVG(CASE WHEN sliced.status = 'online' THEN sliced.response_time_ms END) AS avg_online_response_ms
            FROM sliced
            JOIN cameras_current cur ON cur.camera_id = sliced.camera_id
            GROUP BY cur.camera_id, cur.ip, cur.country, cur.city, cur.status
            HAVING COUNT(*) >= ? AND AVG(CASE WHEN sliced.status = 'online' THEN sliced.response_time_ms END) IS NOT NULL
            ORDER BY avg_online_response_ms DESC, checks DESC, ip ASC
            LIMIT ?
            """,
            (max(1, checks), max(1, min_checks), max(1, limit)),
        ).fetchall()

        return {
            "generatedAt": utc_now_iso(),
            "limit": limit,
            "checks": checks,
            "minChecks": min_checks,
            "stability": [
                {
                    "cameraId": row["camera_id"],
                    "ip": row["ip"],
                    "country": row["country"],
                    "city": row["city"],
                    "status": row["status"],
                    "responseTimeMs": row["response_time_ms"],
                    "checks": int(row["checks"] or 0),
                    "onlineChecks": int(row["online_checks"] or 0),
                    "stabilityScore": round(
                        ((row["online_checks"] or 0) / (row["checks"] or 1)) * 100, 2
                    ),
                    "compositeScore": round(row["composite_score"] or 0.0, 2),
                    "avgOnlineResponseMs": row["avg_online_response_ms"],
                }
                for row in stable_rows
            ],
            "latency": [
                {
                    "cameraId": row["camera_id"],
                    "ip": row["ip"],
                    "country": row["country"],
                    "city": row["city"],
                    "status": row["status"],
                    "checks": int(row["checks"] or 0),
                    "responseTimeMs": row["avg_online_response_ms"],
                }
                for row in latency_rows
            ],
        }


def query_growth(analytics_db: Path, limit: int) -> dict:
    scan_reports_dir = analytics_db.parent / "scan_reports"
    payloads: list[dict] = []

    for report_path in sorted(scan_reports_dir.glob("scan_report_*.json"), reverse=True):
        payload = load_json_object_relaxed(report_path)
        if not payload:
            continue

        discovered_ips = int(payload.get("discovered_ips") or 0)
        validated_ips = int(payload.get("ips_selected_for_validation") or 0)
        valid_streams = int(payload.get("valid_streams_after_sanitize") or 0)
        duplicates_removed = int(payload.get("sanitized_duplicates_removed") or 0)
        new_standalone = int(payload.get("new_standalone_cameras") or 0)
        new_dvrs = int(payload.get("new_dvrs") or 0)
        new_dvr_streams = int(payload.get("new_dvr_streams") or 0)
        selected_target_hosts = int(payload.get("selected_target_hosts") or 0)
        source_target_hosts = int(payload.get("source_target_hosts") or 0)

        yield_rate = round((valid_streams / validated_ips) * 100, 2) if validated_ips else 0.0
        duplicate_rate = (
            round((duplicates_removed / (valid_streams + duplicates_removed)) * 100, 2)
            if (valid_streams + duplicates_removed) > 0
            else 0.0
        )
        coverage_rate = (
            round((selected_target_hosts / source_target_hosts) * 100, 2)
            if source_target_hosts > 0
            else 0.0
        )

        payloads.append(
            {
                "runId": payload.get("run_id"),
                "startedAt": parse_run_id_timestamp(payload.get("run_id")),
                "mode": payload.get("mode"),
                "discoveryStatus": payload.get("discovery_status"),
                "validationStatus": payload.get("validation_status"),
                "databaseUpdateStatus": payload.get("database_update_status"),
                "discoveredIps": discovered_ips,
                "validatedIps": validated_ips,
                "validStreams": valid_streams,
                "duplicatesRemoved": duplicates_removed,
                "newStandaloneCameras": new_standalone,
                "newDvrs": new_dvrs,
                "newDvrStreams": new_dvr_streams,
                "newAssetsTotal": new_standalone + new_dvrs + new_dvr_streams,
                "yieldRate": yield_rate,
                "duplicateRate": duplicate_rate,
                "coverageRate": coverage_rate,
                "selectedTargetHosts": selected_target_hosts,
                "sourceTargetHosts": source_target_hosts,
            }
        )

    recent_runs = payloads[: max(1, limit)]
    completed_runs = [
        item
        for item in payloads
        if item["discoveryStatus"] in {"completed", "timeout", "reused"}
        and item["validationStatus"] in {"completed", "partial_error", "partial_operator_interrupted"}
    ]

    def average(metric: str) -> float:
        values = [float(item.get(metric) or 0.0) for item in recent_runs]
        return round(sum(values) / len(values), 2) if values else 0.0

    latest_run = recent_runs[0] if recent_runs else None

    return {
        "generatedAt": utc_now_iso(),
        "scanReportsDir": str(scan_reports_dir),
        "summary": {
            "recentRunsCount": len(recent_runs),
            "completedRunsCount": len(completed_runs),
            "avgYieldRate": average("yieldRate"),
            "avgDuplicateRate": average("duplicateRate"),
            "avgCoverageRate": average("coverageRate"),
            "totalDiscoveredIps": sum(item["discoveredIps"] for item in recent_runs),
            "totalValidatedIps": sum(item["validatedIps"] for item in recent_runs),
            "totalValidStreams": sum(item["validStreams"] for item in recent_runs),
            "totalNewAssets": sum(item["newAssetsTotal"] for item in recent_runs),
            "bestYieldRate": max((item["yieldRate"] for item in recent_runs), default=0.0),
            "latestMode": latest_run["mode"] if latest_run else None,
            "latestStartedAt": latest_run["startedAt"] if latest_run else None,
        },
        "latestRun": latest_run,
        "recentRuns": recent_runs,
    }


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Analytics store for RTSP inventory.")
    subparsers = parser.add_subparsers(dest="command", required=True)

    sync_parser = subparsers.add_parser("sync")
    sync_input = sync_parser.add_mutually_exclusive_group(required=True)
    sync_input.add_argument("--db-file", type=Path)
    sync_input.add_argument("--stdin", action="store_true")
    sync_parser.add_argument("--analytics-db", required=True)

    overview_parser = subparsers.add_parser("query-overview")
    overview_parser.add_argument("--analytics-db", required=True)

    history_parser = subparsers.add_parser("query-history")
    history_parser.add_argument("--analytics-db", required=True)
    history_parser.add_argument("--days", type=int, default=30)

    countries_parser = subparsers.add_parser("query-countries")
    countries_parser.add_argument("--analytics-db", required=True)
    countries_parser.add_argument("--limit", type=int, default=20)

    asns_parser = subparsers.add_parser("query-asns")
    asns_parser.add_argument("--analytics-db", required=True)
    asns_parser.add_argument("--limit", type=int, default=20)

    camera_history_parser = subparsers.add_parser("query-camera-history")
    camera_history_parser.add_argument("--analytics-db", required=True)
    camera_history_parser.add_argument("--camera-id", required=True)
    camera_history_parser.add_argument("--limit", type=int, default=50)

    rankings_parser = subparsers.add_parser("query-rankings")
    rankings_parser.add_argument("--analytics-db", required=True)
    rankings_parser.add_argument("--limit", type=int, default=10)
    rankings_parser.add_argument("--checks", type=int, default=10)
    rankings_parser.add_argument("--min-checks", type=int, default=3)

    growth_parser = subparsers.add_parser("query-growth")
    growth_parser.add_argument("--analytics-db", required=True)
    growth_parser.add_argument("--limit", type=int, default=10)

    return parser


def main() -> int:
    args = build_parser().parse_args()

    try:
        if args.command == "sync":
            if args.stdin:
                incoming = json.load(sys.stdin)
                payload = sync_database(incoming["cameras"], Path(args.analytics_db), incoming["checks"])
            else:
                payload = sync_database(load_json_array(args.db_file), Path(args.analytics_db), [], args.db_file)
        elif args.command == "query-overview":
            payload = query_overview(Path(args.analytics_db))
        elif args.command == "query-history":
            payload = query_history(Path(args.analytics_db), args.days)
        elif args.command == "query-countries":
            payload = query_countries(Path(args.analytics_db), args.limit)
        elif args.command == "query-asns":
            payload = query_asns(Path(args.analytics_db), args.limit)
        elif args.command == "query-camera-history":
            payload = query_camera_history(Path(args.analytics_db), args.camera_id, args.limit)
        elif args.command == "query-rankings":
            payload = query_rankings(
                Path(args.analytics_db), args.limit, args.checks, args.min_checks
            )
        elif args.command == "query-growth":
            payload = query_growth(Path(args.analytics_db), args.limit)
        else:
            raise ValueError(f"Comando desconhecido: {args.command}")
    except Exception as error:  # pragma: no cover - CLI defensive path
        json.dump({"ok": False, "error": str(error)}, sys.stdout, ensure_ascii=False)
        sys.stdout.write("\n")
        return 1

    json.dump(payload, sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
