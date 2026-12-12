import json
import re
from contextlib import nullcontext
from datetime import datetime, timezone
import os
from pathlib import Path
from urllib.parse import urlparse

import geoip2.database

BASE = Path(__file__).resolve().parent
ATIVOS = Path(os.environ.get("SCANNER_ATIVOS_FILE", BASE / "ativos.txt"))
DB = Path(os.environ.get("SCANNER_DATABASE_FILE", BASE / "database.json"))
GEO_DIR = BASE / "geo"
GEO = GEO_DIR / "GeoLite2-City.mmdb"
GEO_ASN = GEO_DIR / "GeoLite2-ASN.mmdb"
DISCOVERED_IPS = Path(os.environ.get("SCANNER_DISCOVERED_IPS_FILE", BASE / "ips.txt"))
VALID_STREAMS = Path(os.environ.get("SCANNER_VALID_STREAMS_FILE", BASE / "valid_streams.txt"))


def load_lines(path: Path) -> list[str]:
    if not path.exists():
        return []

    return [line.strip() for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def parse_url(url: str) -> dict | None:
    try:
        parsed = urlparse(url)
        ip = parsed.hostname
        if not ip:
            return None

        path = parsed.path or "/"
        if parsed.query:
            path = f"{path}?{parsed.query}"

        credentials = None
        if parsed.username is not None:
            password = parsed.password or ""
            credentials = f"{parsed.username}:{password}"

        return {
            "ip": ip,
            "port": parsed.port or 554,
            "path": path,
            "credentials": credentials,
            "url": url,
        }
    except ValueError:
        return None


def stream_key_from_parts(ip: str, port: int, path: str) -> str:
    return f"{ip}:{port}{path}"


def stream_key(parsed: dict) -> str:
    return stream_key_from_parts(parsed["ip"], parsed["port"], parsed["path"])


def normalize_geo(reader, ip: str) -> dict:
    try:
        response = reader.city(ip)
        return {
            "city": response.city.name or "Unknown",
            "country": response.country.iso_code or response.country.name or "Unknown",
            "subdivision": response.subdivisions.most_specific.name or "Unknown",
            "subdivisionCode": response.subdivisions.most_specific.iso_code or None,
            "lat": response.location.latitude,
            "lon": response.location.longitude,
        }
    except Exception:
        return {
            "city": "Unknown",
            "country": "Unknown",
            "subdivision": "Unknown",
            "subdivisionCode": None,
            "lat": None,
            "lon": None,
        }


def normalize_asn(reader, ip: str) -> dict:
    try:
        response = reader.asn(ip)
        return {
            "asn": f"AS{response.autonomous_system_number}",
            "org": response.autonomous_system_organization or None,
        }
    except Exception:
        return {"asn": None, "org": None}


def detect_channel_label(path: str) -> str | None:
    patterns = (
        re.compile(r"/(ch\d+)(?:/|$)", re.IGNORECASE),
        re.compile(r"channel=(\d+)", re.IGNORECASE),
    )

    for pattern in patterns:
        match = pattern.search(path)
        if not match:
            continue

        value = match.group(1)
        if value.lower().startswith("ch"):
            return value.lower()
        return f"ch{value}"

    return None


def load_existing() -> tuple[list[dict], dict[str, dict]]:
    if not DB.exists():
        return [], {}

    try:
        payload = json.loads(DB.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return [], {}

    if not isinstance(payload, list):
        return [], {}

    indexed = {}
    for entry in payload:
        if not isinstance(entry, dict):
            continue

        ip = entry.get("ip")
        port = entry.get("port") or 554
        path = entry.get("path") or "/"
        if not ip:
            continue

        indexed[stream_key_from_parts(ip, port, path)] = entry

    return payload, indexed


def resolve_mmdb(preferred: Path, prefix: str) -> Path | None:
    if preferred.exists():
        return preferred

    matches = sorted(preferred.parent.glob(f"{prefix}*.mmdb"))
    return matches[0] if matches else None


def build_entry(
    parsed: dict,
    geo_reader,
    asn_reader,
    previous: dict,
    now_iso: str,
    status: str,
    error: str | None,
    distinct_camera_count: int,
) -> dict:
    ip = parsed["ip"]
    geo = normalize_geo(geo_reader, ip)
    asn = normalize_asn(asn_reader, ip) if asn_reader else {"asn": None, "org": None}
    channel_label = detect_channel_label(parsed["path"])
    is_dvr = distinct_camera_count > 1
    group_id = ip if is_dvr else None

    last_seen = now_iso if status == "online" else previous.get("lastSeenAt")
    last_checked = now_iso

    return {
        "id": previous.get("id") or stream_key(parsed),
        "ip": ip,
        "url": parsed["url"],
        "port": parsed["port"],
        "path": parsed["path"],
        "credentials": parsed["credentials"],
        "city": geo["city"],
        "country": geo["country"],
        "subdivision": geo["subdivision"],
        "subdivisionCode": geo["subdivisionCode"],
        "lat": geo["lat"],
        "lon": geo["lon"],
        "asn": asn["asn"],
        "org": asn["org"],
        "status": status,
        "online": status == "online",
        "firstSeen": previous.get("firstSeen") or now_iso,
        "updatedAt": now_iso,
        "lastCheckedAt": last_checked,
        "lastSeenAt": last_seen,
        "responseTimeMs": previous.get("responseTimeMs"),
        "lastError": None if status == "online" else error or previous.get("lastError"),
        "groupId": group_id,
        "groupSize": distinct_camera_count,
        "distinctCameraCount": distinct_camera_count,
        "isDvr": is_dvr,
        "channelLabel": channel_label,
    }


def recalculate_groups(payload: list[dict]) -> None:
    counts: dict[str, int] = {}
    for entry in payload:
        if not isinstance(entry, dict):
            continue
        ip = entry.get("ip")
        if not ip:
            continue
        counts[ip] = counts.get(ip, 0) + 1

    for entry in payload:
        if not isinstance(entry, dict):
            continue
        ip = entry.get("ip")
        if not ip:
            entry["groupId"] = None
            entry["groupSize"] = 1
            entry["isDvr"] = False
            continue

        group_size = counts.get(ip, 1)
        is_dvr = group_size > 1
        entry["groupId"] = ip if is_dvr else None
        entry["groupSize"] = group_size
        entry["distinctCameraCount"] = group_size
        entry["isDvr"] = is_dvr


def main() -> None:
    geo_path = resolve_mmdb(GEO, "GeoLite2-City")
    asn_path = resolve_mmdb(GEO_ASN, "GeoLite2-ASN")

    now_iso = datetime.now(timezone.utc).isoformat()
    valid_urls = load_lines(VALID_STREAMS)
    discovered_ips = set(load_lines(DISCOVERED_IPS))

    previous_payload, existing = load_existing()
    valid_by_stream: dict[str, dict] = {}
    for raw_url in valid_urls:
        parsed = parse_url(raw_url)
        if parsed:
            valid_by_stream[stream_key(parsed)] = parsed

    tracked_urls = set(load_lines(ATIVOS))
    tracked_urls.update(valid_urls)
    stream_count_by_ip: dict[str, int] = {}
    for parsed in valid_by_stream.values():
        stream_count_by_ip[parsed["ip"]] = stream_count_by_ip.get(parsed["ip"], 0) + 1

    asn_reader = geoip2.database.Reader(str(asn_path)) if asn_path else None

    try:
        next_payload: list[dict] = []
        seen_streams: set[str] = set()

        class NullGeoReader:
            def city(self, _ip):
                raise LookupError("Geo database unavailable")

        geo_context = (
            geoip2.database.Reader(str(geo_path))
            if geo_path
            else nullcontext(NullGeoReader())
        )

        with geo_context as geo_reader:
            for key, parsed in sorted(valid_by_stream.items()):
                previous = existing.get(key, {})
                next_payload.append(
                    build_entry(
                        parsed,
                        geo_reader,
                        asn_reader,
                        previous,
                        now_iso,
                        "online",
                        None,
                        stream_count_by_ip.get(parsed["ip"], 1),
                    )
                )
                seen_streams.add(key)

            for previous in previous_payload:
                if not isinstance(previous, dict):
                    continue

                ip = previous.get("ip")
                url = previous.get("url")
                port = previous.get("port") or 554
                path = previous.get("path") or "/"
                key = stream_key_from_parts(ip, port, path) if ip else None
                if not ip or not key or key in seen_streams:
                    continue

                parsed = parse_url(url) if isinstance(url, str) else None
                if not parsed:
                    continue

                if url in tracked_urls and ip in discovered_ips:
                    next_payload.append(
                        build_entry(
                            parsed,
                            geo_reader,
                            asn_reader,
                            previous,
                            now_iso,
                            "offline",
                            "Camera respondeu na porta 554, mas recusou/invalidou o RTSP.",
                            stream_count_by_ip.get(parsed["ip"], 1),
                        )
                    )
                elif url in tracked_urls:
                    entry = dict(previous)
                    entry.setdefault("id", ip)
                    entry.setdefault("status", "offline" if previous.get("online") is False else "checking")
                    entry.setdefault("online", previous.get("status") == "online")
                    entry.setdefault("firstSeen", now_iso)
                    entry.setdefault("updatedAt", previous.get("updatedAt") or now_iso)
                    next_payload.append(entry)

        next_payload.sort(
            key=lambda item: (
                item.get("status") != "online",
                item.get("country", ""),
                item.get("city", ""),
                item.get("ip", ""),
            )
        )
        recalculate_groups(next_payload)
        DB.write_text(json.dumps(next_payload, ensure_ascii=False, indent=2), encoding="utf-8")
    finally:
        if asn_reader:
            asn_reader.close()

    if tracked_urls:
        ATIVOS.write_text("\n".join(sorted(tracked_urls)) + "\n", encoding="utf-8")

    print(
        f"[ok] database atualizado: {len(next_payload)} cameras "
        f"({len(valid_by_stream)} online / {len(discovered_ips - {item['ip'] for item in valid_by_stream.values()})} offline nesta rodada) "
        f"({now_iso})"
    )

    if not geo_path:
        print("[warn] GeoLite2-City.mmdb ausente; geolocalizacao mantida como Unknown nesta rodada.")


if __name__ == "__main__":
    main()
