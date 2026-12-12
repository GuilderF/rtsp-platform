#!/usr/bin/env python3

import argparse
import json
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

from camera_inventory import deduplicate_urls_by_ip, hostname_from_url


BASE = Path(__file__).resolve().parent
VALID_STREAMS = BASE / "valid_streams.txt"
ATIVOS = BASE / "ativos.txt"
DATABASE = BASE / "database.json"
UPDATE_DB = BASE / "update_db.py"


def load_lines(path: Path) -> list[str]:
    if not path.exists():
        return []
    return [line.strip() for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def save_lines(path: Path, lines: list[str]) -> None:
    payload = "\n".join(lines)
    if payload:
        payload += "\n"
    path.write_text(payload, encoding="utf-8")


def backup_file(path: Path, stamp: str) -> Path | None:
    if not path.exists():
        return None
    backup = path.with_name(f"{path.name}.{stamp}.bak")
    shutil.copy2(path, backup)
    return backup


def rebuild_tracked_urls(sanitized_urls: list[str]) -> list[str]:
    sanitized_ips = {hostname_from_url(url) for url in sanitized_urls}
    merged = [
        url
        for url in load_lines(ATIVOS)
        if hostname_from_url(url) not in sanitized_ips
    ]
    merged.extend(sanitized_urls)
    return sorted(dict.fromkeys(merged))


def run_update_db() -> int:
    proc = subprocess.run([sys.executable, str(UPDATE_DB)], cwd=BASE)
    return proc.returncode


def serialize_analysis(analysis: dict) -> dict:
    payload = {}
    for ip, item in analysis.items():
        payload[ip] = {
            "pathCount": item.path_count,
            "distinctCameraCount": item.distinct_camera_count,
            "isRealDvr": item.is_real_dvr,
            "suspectedFalseDvr": item.suspected_false_dvr,
            "clusters": [
                {
                    "representativeUrl": cluster.representative_url,
                    "urls": list(cluster.urls),
                    "channelLabels": list(cluster.channel_labels),
                    "fingerprinted": cluster.fingerprint is not None,
                }
                for cluster in item.clusters
            ],
        }
    return payload


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Reclassifica a base atual separando DVR real de camera espelhada em varios paths."
    )
    parser.add_argument(
        "--timeout",
        type=int,
        default=4,
        help="timeout por stream para fingerprint (padrao: 4)",
    )
    parser.add_argument(
        "--jobs",
        type=int,
        default=16,
        help="quantidade de fingerprints em paralelo (padrao: 16)",
    )
    parser.add_argument(
        "--apply",
        action="store_true",
        help="aplica a reclassificacao em valid_streams.txt, ativos.txt e database.json",
    )
    parser.add_argument(
        "--report",
        default="camera_reclassification_report.json",
        help="arquivo JSON de relatorio (padrao: camera_reclassification_report.json)",
    )
    args = parser.parse_args()

    urls = load_lines(VALID_STREAMS)
    if not urls:
        print("Nenhum stream em valid_streams.txt")
        return 1

    sanitized_urls, duplicates, analysis = deduplicate_urls_by_ip(urls, args.timeout, args.jobs)
    report_path = BASE / args.report
    report_path.write_text(
        json.dumps(serialize_analysis(analysis), ensure_ascii=True, indent=2),
        encoding="utf-8",
    )

    false_dvrs = [item for item in analysis.values() if item.suspected_false_dvr]
    real_dvrs = [item for item in analysis.values() if item.is_real_dvr]

    print(f"Total original: {len(urls)}")
    print(f"Total saneado: {len(sanitized_urls)}")
    print(f"Duplicados removidos: {len(duplicates)}")
    print(f"DVRs reais: {len(real_dvrs)}")
    print(f"Falsos DVRs: {len(false_dvrs)}")
    print(f"Relatorio: {report_path}")

    if false_dvrs:
        print("")
        print("Exemplos de falsos DVRs:")
        for item in false_dvrs[:20]:
            print(
                f"- {item.ip}: paths={item.path_count} cameras_distintas={item.distinct_camera_count}"
            )

    if not args.apply:
        print("")
        print("Nada foi alterado na base principal.")
        return 0

    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    backup_file(VALID_STREAMS, stamp)
    backup_file(ATIVOS, stamp)
    backup_file(DATABASE, stamp)

    save_lines(VALID_STREAMS, sanitized_urls)
    save_lines(ATIVOS, rebuild_tracked_urls(sanitized_urls))

    status = run_update_db()
    if status != 0:
        print(f"Falha ao executar update_db.py (codigo {status})")
        return status

    print("")
    print("Base reclassificada com sucesso.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
