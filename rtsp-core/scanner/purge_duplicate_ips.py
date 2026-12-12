#!/usr/bin/env python3

import shutil
import subprocess
import sys
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse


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


def hostname(url: str) -> str | None:
    try:
        return urlparse(url).hostname
    except ValueError:
        return None


def path_rank(url: str) -> tuple[int, str]:
    parsed = urlparse(url)
    path = parsed.path or "/"
    query = parsed.query or ""

    if path == "/ch1/main/av_stream":
        return (0, url)
    if path == "/cam/realmonitor" and query == "channel=1&subtype=0":
        return (1, url)
    if path == "/11":
        return (2, url)
    if path == "/stream1":
        return (3, url)
    if path == "/live.sdp":
        return (4, url)
    if path == "/10":
        return (5, url)
    if path == "/12":
        return (6, url)
    if path == "/":
        return (7, url)
    if path.startswith("/ch"):
        return (8, url)
    if path == "/cam/realmonitor":
        return (9, url)
    return (10, url)


def backup(path: Path, stamp: str) -> None:
    if path.exists():
        shutil.copy2(path, path.with_name(f"{path.name}.{stamp}.bak"))


def main() -> int:
    valid_urls = load_lines(VALID_STREAMS)
    if not valid_urls:
        print("Nenhum stream em valid_streams.txt")
        return 1

    by_ip: dict[str, list[str]] = defaultdict(list)
    for url in valid_urls:
        ip = hostname(url)
        if ip:
            by_ip[ip].append(url)

    selected: list[str] = []
    removed: list[tuple[str, list[str]]] = []

    for ip, urls in sorted(by_ip.items()):
        ordered = sorted(dict.fromkeys(urls), key=path_rank)
        selected.append(ordered[0])
        if len(ordered) > 1:
            removed.append((ip, ordered[1:]))

    selected = sorted(dict.fromkeys(selected))
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")

    backup(VALID_STREAMS, stamp)
    backup(ATIVOS, stamp)
    backup(DATABASE, stamp)

    save_lines(VALID_STREAMS, selected)

    ativos = load_lines(ATIVOS)
    ativos_by_ip: dict[str, list[str]] = defaultdict(list)
    for url in ativos + selected:
        ip = hostname(url)
        if ip:
            ativos_by_ip[ip].append(url)

    ativos_selected = [sorted(dict.fromkeys(urls), key=path_rank)[0] for _, urls in sorted(ativos_by_ip.items())]
    save_lines(ATIVOS, sorted(dict.fromkeys(ativos_selected)))

    print(f"IPs unicos mantidos: {len(selected)}")
    print(f"Streams removidos: {sum(len(items) for _, items in removed)}")
    for ip, urls in removed:
        print(f"- {ip}: removidos {len(urls)}")

    status = subprocess.run([sys.executable, str(UPDATE_DB)], cwd=BASE, check=False)
    return status.returncode


if __name__ == "__main__":
    raise SystemExit(main())
