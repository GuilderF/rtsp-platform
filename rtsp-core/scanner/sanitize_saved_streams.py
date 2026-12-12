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
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(payload, encoding="utf-8")


def backup_file(path: Path, stamp: str) -> Path | None:
    if not path.exists():
        return None
    backup = path.with_name(f"{path.name}.{stamp}.bak")
    shutil.copy2(path, backup)
    return backup


def apply_sanitized_urls(sanitized_urls: list[str], backup_stamp: str) -> None:
    backup_file(VALID_STREAMS, backup_stamp)
    backup_file(ATIVOS, backup_stamp)
    backup_file(DATABASE, backup_stamp)

    save_lines(VALID_STREAMS, sanitized_urls)

    if ATIVOS.exists():
        sanitized_ips = {hostname_from_url(url) for url in sanitized_urls}
        ativos_filtered = [
            url
            for url in load_lines(ATIVOS)
            if hostname_from_url(url) not in sanitized_ips
        ]
        merged = sorted(dict.fromkeys(ativos_filtered + sanitized_urls))
        save_lines(ATIVOS, merged)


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
        description="Sanitiza valid_streams.txt removendo channels espelhados por fingerprint."
    )
    parser.add_argument(
        "--timeout",
        type=int,
        default=6,
        help="timeout em segundos para coletar fingerprint por stream (padrao: 6)",
    )
    parser.add_argument(
        "--apply",
        action="store_true",
        help="grava o resultado em valid_streams.txt e ativos.txt e reconstrói o database.json",
    )
    parser.add_argument(
        "--in-place",
        action="store_true",
        help="reescreve apenas o arquivo de entrada com o resultado saneado",
    )
    parser.add_argument(
        "--jobs",
        type=int,
        default=16,
        help="quantidade de fingerprints calculados em paralelo (padrao: 16)",
    )
    parser.add_argument(
        "--input",
        default=str(VALID_STREAMS),
        help="arquivo de entrada com URLs RTSP (padrao: valid_streams.txt)",
    )
    parser.add_argument(
        "--output",
        default="valid_streams.sanitized.txt",
        help="arquivo de saída quando nao usar --apply (padrao: valid_streams.sanitized.txt)",
    )
    parser.add_argument(
        "--report",
        default="camera_reclassification_report.json",
        help="arquivo JSON com a analise por IP (padrao: camera_reclassification_report.json)",
    )
    args = parser.parse_args()

    input_path = Path(args.input)
    urls = load_lines(input_path)
    if not urls:
        print(f"Nenhum stream em {input_path}")
        return 1

    sanitized_urls, duplicates, analysis = deduplicate_urls_by_ip(urls, args.timeout, args.jobs)
    report_path = Path(args.report)
    if not report_path.is_absolute():
        report_path = BASE / report_path
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(
        json.dumps(serialize_analysis(analysis), ensure_ascii=True, indent=2),
        encoding="utf-8",
    )

    print(f"Total original: {len(urls)}")
    print(f"Total saneado: {len(sanitized_urls)}")
    print(f"Duplicados removidos: {len(duplicates)}")
    false_dvrs = [item for item in analysis.values() if item.suspected_false_dvr]
    real_dvrs = [item for item in analysis.values() if item.is_real_dvr]
    print(f"DVRs reais detectados: {len(real_dvrs)}")
    print(f"Falsos DVRs detectados: {len(false_dvrs)}")
    print(f"Relatorio: {report_path}")

    if duplicates:
        print("")
        print("Duplicados detectados:")
        for ip, duplicate_url, original_url in duplicates:
            print(f"- {ip}: {duplicate_url} == {original_url}")

    if args.in_place:
        save_lines(input_path, sanitized_urls)
        print("")
        print(f"Arquivo saneado em: {input_path}")
        return 0

    if not args.apply:
        output = BASE / args.output
        save_lines(output, sanitized_urls)
        print("")
        print(f"Arquivo gerado: {output}")
        print("Nada foi alterado na base principal.")
        return 0

    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    apply_sanitized_urls(sanitized_urls, stamp)

    print("")
    print("Backups criados com sufixo .bak.")
    print("Atualizando database.json...")

    status = run_update_db()
    if status != 0:
        print(f"Falha ao executar update_db.py (codigo {status})")
        return status

    print("Base saneada com sucesso.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
