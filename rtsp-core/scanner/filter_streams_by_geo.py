#!/usr/bin/env python3

import argparse
import ipaddress
import json
import unicodedata
from pathlib import Path
from urllib.parse import urlparse

import geoip2.database


BASE = Path(__file__).resolve().parent
GEO_DIR = BASE / "geo"
GEO = GEO_DIR / "GeoLite2-City.mmdb"


def resolve_mmdb(preferred: Path, prefix: str) -> Path | None:
    if preferred.exists():
        return preferred

    matches = sorted(preferred.parent.glob(f"{prefix}*.mmdb"))
    return matches[0] if matches else None


def normalize_text(value: str | None) -> str:
    if not value:
        return ""

    normalized = unicodedata.normalize("NFKD", value)
    ascii_only = "".join(char for char in normalized if not unicodedata.combining(char))
    collapsed = " ".join(ascii_only.strip().lower().split())
    return collapsed


def split_filters(raw_value: str | None) -> list[str]:
    if not raw_value:
        return []

    return [normalize_text(part) for part in raw_value.split(",") if normalize_text(part)]


def parse_ip_from_stream(url: str) -> str | None:
    try:
        parsed = urlparse(url)
    except ValueError:
        return None
    return parsed.hostname


def lookup_geo(reader, ip: str) -> dict:
    try:
        response = reader.city(ip)
    except Exception:
        return {
            "city": "Unknown",
            "country": "Unknown",
            "country_name": "Unknown",
            "country_code": None,
            "subdivision": "Unknown",
            "subdivision_name": "Unknown",
            "subdivision_code": None,
        }

    return {
        "city": response.city.name or "Unknown",
        "country": response.country.iso_code or response.country.name or "Unknown",
        "country_name": response.country.name or "Unknown",
        "country_code": response.country.iso_code or None,
        "subdivision": response.subdivisions.most_specific.name
        or response.subdivisions.most_specific.iso_code
        or "Unknown",
        "subdivision_name": response.subdivisions.most_specific.name or "Unknown",
        "subdivision_code": response.subdivisions.most_specific.iso_code or None,
    }


def field_matches(values: list[str | None], allowed: list[str], match_mode: str) -> bool:
    if not allowed:
        return True

    normalized_values = [normalize_text(value) for value in values if normalize_text(value)]
    if not normalized_values:
        return False

    if match_mode == "exact":
        return any(value in allowed for value in normalized_values)

    return any(option in value for option in allowed for value in normalized_values)


def build_ip_filter(reader, match_mode: str, city: list[str], country: list[str], subdivision: list[str]):
    cache: dict[str, tuple[bool, dict]] = {}

    def matches(ip: str) -> tuple[bool, dict]:
        if ip in cache:
            return cache[ip]

        geo = lookup_geo(reader, ip)
        matched = (
            field_matches([geo["city"]], city, match_mode)
            and field_matches([geo["country"], geo["country_name"], geo["country_code"]], country, match_mode)
            and field_matches([geo["subdivision"], geo["subdivision_name"], geo["subdivision_code"]], subdivision, match_mode)
        )
        cache[ip] = (matched, geo)
        return cache[ip]

    return matches


def write_lines(path: Path, lines: list[str]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Filtra streams RTSP e IPs descobertos por cidade/pais/regiao usando GeoIP."
    )
    parser.add_argument("--valid-streams-input", help="arquivo com URLs RTSP validas")
    parser.add_argument("--valid-streams-output", help="arquivo filtrado de URLs RTSP validas")
    parser.add_argument("--ips-input", help="arquivo com IPs descobertos")
    parser.add_argument("--ips-output", help="arquivo filtrado de IPs descobertos")
    parser.add_argument("--city", help="cidade alvo; aceita multiplos valores separados por virgula")
    parser.add_argument("--country", help="pais alvo; aceita codigo ISO ou nome, separados por virgula")
    parser.add_argument("--subdivision", help="estado/regiao alvo; aceita multiplos valores separados por virgula")
    parser.add_argument(
        "--match-mode",
        choices=("exact", "contains"),
        default="contains",
        help="modo de comparacao textual dos campos geograficos",
    )
    parser.add_argument("--report", help="arquivo JSON de relatorio opcional")
    args = parser.parse_args()

    geo_path = resolve_mmdb(GEO, "GeoLite2-City")
    if not geo_path:
        raise SystemExit("[erro] GeoLite2-City.mmdb nao encontrado; filtro geografico indisponivel.")

    city_filters = split_filters(args.city)
    country_filters = split_filters(args.country)
    subdivision_filters = split_filters(args.subdivision)

    if not city_filters and not country_filters and not subdivision_filters:
        raise SystemExit("[erro] Informe ao menos um filtro geografico (--city/--country/--subdivision).")

    if not args.valid_streams_input and not args.ips_input:
        raise SystemExit("[erro] Informe ao menos uma entrada: --valid-streams-input ou --ips-input.")
    if bool(args.valid_streams_input) != bool(args.valid_streams_output):
        raise SystemExit("[erro] Use --valid-streams-input e --valid-streams-output juntos.")
    if bool(args.ips_input) != bool(args.ips_output):
        raise SystemExit("[erro] Use --ips-input e --ips-output juntos.")

    valid_streams_input = Path(args.valid_streams_input) if args.valid_streams_input else None
    valid_streams_output = Path(args.valid_streams_output) if args.valid_streams_output else None
    ips_input = Path(args.ips_input) if args.ips_input else None
    ips_output = Path(args.ips_output) if args.ips_output else None

    valid_urls = [
        line.strip()
        for line in valid_streams_input.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ] if valid_streams_input and valid_streams_input.exists() else []
    discovered_ips = [
        line.strip()
        for line in ips_input.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ] if ips_input and ips_input.exists() else []

    with geoip2.database.Reader(str(geo_path)) as reader:
        matches_ip = build_ip_filter(
            reader,
            args.match_mode,
            city_filters,
            country_filters,
            subdivision_filters,
        )

        filtered_urls: list[str] = []
        skipped_urls: list[dict] = []
        matched_ip_details: dict[str, dict] = {}
        filtered_ips: list[str] = []
        skipped_ip_count = 0

        for raw_ip in discovered_ips:
            try:
                ipaddress.ip_address(raw_ip)
            except ValueError:
                skipped_ip_count += 1
                continue

            matched, geo = matches_ip(raw_ip)
            if matched:
                filtered_ips.append(raw_ip)
                matched_ip_details.setdefault(raw_ip, geo)
            else:
                skipped_ip_count += 1

        for url in valid_urls:
            ip = parse_ip_from_stream(url)
            if not ip:
                skipped_urls.append({"url": url, "reason": "invalid_url"})
                continue

            matched, geo = matches_ip(ip)
            if matched:
                filtered_urls.append(url)
                matched_ip_details.setdefault(ip, geo)
                continue

            skipped_urls.append(
                {
                    "url": url,
                    "ip": ip,
                    "city": geo["city"],
                    "country": geo["country"],
                    "subdivision": geo["subdivision"],
                    "reason": "geo_mismatch",
                }
            )

    if valid_streams_output:
        write_lines(valid_streams_output, filtered_urls)
    if ips_output:
        write_lines(ips_output, filtered_ips)

    report = {
        "match_mode": args.match_mode,
        "filters": {
            "city": city_filters,
            "country": country_filters,
            "subdivision": subdivision_filters,
        },
        "valid_streams_input_total": len(valid_urls),
        "valid_streams_matched_total": len(filtered_urls),
        "valid_streams_skipped_total": len(skipped_urls),
        "discovered_ips_input_total": len(discovered_ips),
        "discovered_ips_matched_total": len(filtered_ips),
        "discovered_ips_skipped_total": skipped_ip_count,
        "matched_ip_samples": [
            {
                "ip": ip,
                "city": geo["city"],
                "country": geo["country"],
                "subdivision": geo["subdivision"],
            }
            for ip, geo in sorted(matched_ip_details.items())[:25]
        ],
        "skipped_stream_samples": skipped_urls[:25],
    }

    if args.report:
        report_path = Path(args.report)
        report_path.parent.mkdir(parents=True, exist_ok=True)
        report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    summary_parts = []
    if valid_streams_output:
        summary_parts.append(f"{len(filtered_urls)}/{len(valid_urls)} streams mantidos")
    if ips_output:
        summary_parts.append(f"{len(filtered_ips)}/{len(discovered_ips)} IPs mantidos")

    print("[ok] filtro geo aplicado: " + " | ".join(summary_parts))


if __name__ == "__main__":
    main()
