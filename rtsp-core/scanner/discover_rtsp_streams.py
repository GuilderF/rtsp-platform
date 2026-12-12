#!/usr/bin/env python3

import argparse
import subprocess
import sys
import urllib.request
import urllib.error
import ssl
import base64
import re
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from typing import Optional
import os

from stream_fingerprint import fingerprint_stream, fingerprints_match

# Thread pool para probes paralelos por IP.
# Mantemos configuravel para acelerar a descoberta sem reduzir timeout.
DEFAULT_PROBE_WORKERS = max(1, int(os.getenv("RTSP_DISCOVER_WORKERS", "8")))

# ═══════════════════════════════════════════════════════════
# RTSP PORTS — fluxo principal voltou a focar na 554
# ═══════════════════════════════════════════════════════════
RTSP_PORTS = (554,)

# ═══════════════════════════════════════════════════════════
# PATHS DE STREAM — RTSP + HTTP
# ═══════════════════════════════════════════════════════════

# RTSP paths genericos
GENERIC_RTSP_PATHS = (
    "",
    "/11",
    "/12",
    "/10",
    "/live.sdp",
    "/stream1",
    "/live",
    "/cam/realmonitor",
    "/h264",
    "/h264ESVideoTrack",
    "/videoMain",
    "/live/ch00_0",
    "/live/ch00_1",
    "/streaming/channels/1",
    "/streaming/channels/101",
    "/Streaming/Channels/1",
    "/Streaming/Channels/101",
    "/media/video1",
    "/media/video2",
    "/onvif1",
    "/onvif2",
    "/profile1",
    "/profile2",
)

CHANNEL_FAMILIES = (
    ("hikvision_main", "/ch{channel}/main/av_stream", 1, 16),
    ("hikvision_sub", "/ch{channel}/sub/av_stream", 1, 16),
    ("dahua_main", "/cam/realmonitor?channel={channel}&subtype=0", 1, 16),
    ("dahua_sub", "/cam/realmonitor?channel={channel}&subtype=1", 1, 16),
    ("generic_ch", "/live/ch{channel}", 0, 8),
    ("onvif_ch", "/onvif{channel}", 1, 8),
)

# HTTP MJPEG / video paths (probe via HTTP, nao RTSP)
HTTP_STREAM_PATHS = (
    "/mjpg/video.mjpg",
    "/mjpeg.cgi",
    "/videostream.cgi",
    "/video.cgi",
    "/snapshot.cgi",
    "/cgi-bin/snapshot.cgi",
    "/img/video.mjpeg",
    "/axis-cgi/mjpg/video.cgi",
    "/mjpg/1/video.mjpg",
    "/Streaming/channels/1/preview",
    "/streaming/channels/1/preview",
    "/webcam/video.cgi",
    "/GetData.cgi",
    "/video/mjpg.cgi",
    "/cgi-bin/viewer/video.jpg",
    "/cgi-bin/mjpg/video.cgi",
)

# ═══════════════════════════════════════════════════════════
# CREDENCIAIS PADRÃO DE CÂMERAS
# ═══════════════════════════════════════════════════════════
DEFAULT_CREDENTIALS = (
    ("admin", ""),
    ("admin", "admin"),
    ("admin", "12345"),
    ("admin", "123456"),
    ("admin", "password"),
    ("admin", "admin123"),
    ("admin", "888888"),
    ("admin", "666666"),
    ("root", "root"),
    ("root", "admin"),
    ("root", "pass"),
    ("root", "password"),
    ("root", "12345"),
    ("service", "service"),
    ("user", "user"),
    ("guest", "guest"),
    ("admin", "1111111"),
    ("admin", "4321"),
    ("admin", "1234"),
    ("admin", "7ujMko0admin"),
    ("ubnt", "ubnt"),
)

# ═══════════════════════════════════════════════════════════
# DATA CLASSES
# ═══════════════════════════════════════════════════════════

@dataclass(frozen=True)
class Candidate:
    url: str
    family: str
    channel: int | None
    score: int
    port: int = 554
    protocol: str = "rtsp"  # rtsp | http
    credentials: Optional[tuple[str, str]] = None


# ═══════════════════════════════════════════════════════════
# PROBES
# ═══════════════════════════════════════════════════════════

def probe_rtsp(url: str, timeout_seconds: int) -> bool:
    """Verifica se uma URL RTSP retorna stream de video valido."""
    cmd = [
        "ffprobe",
        "-v", "error",
        "-rtsp_transport", "tcp",
        "-analyzeduration", "1000000",
        "-probesize", "32768",
        "-select_streams", "v:0",
        "-show_entries", "stream=codec_type",
        "-of", "csv=p=0",
        url,
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout_seconds, check=False)
        return proc.returncode == 0
    except (subprocess.TimeoutExpired, OSError):
        return False


def probe_rtsp_auth_error(url: str, timeout_seconds: int) -> bool:
    """Verifica se o erro eh de autenticacao (401/403)."""
    cmd = [
        "ffprobe",
        "-v", "error",
        "-rtsp_transport", "tcp",
        "-analyzeduration", "1000000",
        "-probesize", "32768",
        "-select_streams", "v:0",
        "-show_entries", "stream=codec_type",
        "-of", "csv=p=0",
        url,
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout_seconds, check=False)
        stderr = proc.stderr.lower()
        # RTSP 401 Unauthorized patterns
        auth_patterns = ("401", "unauthorized", "forbidden", "403", "authentication", "credentials")
        return any(p in stderr for p in auth_patterns)
    except (subprocess.TimeoutExpired, OSError):
        return False


def probe_http_stream(url: str, timeout_seconds: int, credentials: Optional[tuple[str, str]] = None) -> bool:
    """Verifica se uma URL HTTP retorna MJPEG ou snapshot."""
    try:
        req = urllib.request.Request(url)
        if credentials:
            user, pwd = credentials
            if user:
                auth_str = base64.b64encode(f"{user}:{pwd}".encode()).decode()
                req.add_header("Authorization", f"Basic {auth_str}")
        
        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        
        resp = urllib.request.urlopen(req, timeout=timeout_seconds, context=ctx)
        content_type = resp.headers.get("Content-Type", "").lower()
        data = resp.read(4096)
        
        # MJPEG boundary
        if b"boundary" in data[:200] or b"mjpg" in data[:200].lower() or b"mjpeg" in data[:200].lower():
            return True
        if "multipart" in content_type:
            return True
        # Snapshot JPEG
        if data[:4] == b"\xff\xd8\xff":
            return True
        return False
    except urllib.error.HTTPError as e:
        if e.code in (401, 403):
            return "auth_required"
        return False
    except Exception:
        return False


# ═══════════════════════════════════════════════════════════
# DISCOVER
# ═══════════════════════════════════════════════════════════

def candidate_priority(candidate: Candidate) -> tuple[int, int, int, str]:
    # Preferimos manter primeiro streams abertos e deixar brute force por ultimo.
    auth_bucket = 1 if candidate.credentials else 0
    return (auth_bucket, candidate.score, candidate.channel or 0, candidate.url)


def collect_rtsp_candidates(
    ip: str, probe_timeout: int, probe_workers: int
) -> list[Candidate]:
    candidates: list[Candidate] = []
    rtsp_urls_to_probe = []

    for port in RTSP_PORTS:
        for index, path in enumerate(GENERIC_RTSP_PATHS):
            rtsp_urls_to_probe.append((f"rtsp://{ip}:{port}{path}", port, "generic", index, None))
        for family_name, template, first_channel, _last_channel in CHANNEL_FAMILIES:
            path = template.format(channel=first_channel)
            rtsp_urls_to_probe.append(
                (f"rtsp://{ip}:{port}{path}", port, family_name, first_channel, first_channel)
            )

    with ThreadPoolExecutor(max_workers=probe_workers) as executor:
        futures = {
            executor.submit(probe_rtsp, url, probe_timeout): (
                url,
                port,
                family,
                score_idx,
                channel,
            )
            for url, port, family, score_idx, channel in rtsp_urls_to_probe
        }

        for future in as_completed(futures):
            url, port, family, score_idx, channel = futures[future]
            try:
                if not future.result():
                    continue
            except Exception:
                continue

            score = 200 + score_idx if family == "generic" else 10
            candidates.append(
                Candidate(
                    url=url,
                    family=family,
                    channel=channel,
                    score=score,
                    port=port,
                    protocol="rtsp",
                )
            )

    return candidates


def collect_http_candidates(
    ip: str, probe_timeout: int, probe_workers: int
) -> list[Candidate]:
    candidates: list[Candidate] = []
    http_urls_to_probe = []

    for port in (80, 8080, 8081, 8000):
        for path in HTTP_STREAM_PATHS:
            http_urls_to_probe.append((f"http://{ip}:{port}{path}", port))

    with ThreadPoolExecutor(max_workers=probe_workers) as executor:
        futures = {
            executor.submit(probe_http_stream, url, probe_timeout): (url, port)
            for url, port in http_urls_to_probe
        }

        for future in as_completed(futures):
            url, port = futures[future]
            try:
                if future.result() is not True:
                    continue
            except Exception:
                continue

            candidates.append(
                Candidate(
                    url=url,
                    family="http_mjpg",
                    channel=None,
                    score=50,
                    port=port,
                    protocol="http",
                )
            )

    return candidates


def deduplicate(candidates: list[Candidate], fingerprint_timeout: int) -> list[Candidate]:
    kept: list[Candidate] = []
    kept_fingerprints: list[tuple[Candidate, str]] = []

    for candidate in sorted(candidates, key=candidate_priority):
        fingerprint = fingerprint_stream(candidate.url, fingerprint_timeout)
        if fingerprint is None:
            if candidate not in kept:
                kept.append(candidate)
            continue

        duplicate = False
        for kept_candidate, kept_fingerprint in kept_fingerprints:
            if fingerprints_match(fingerprint, kept_fingerprint):
                duplicate = True
                break

        if duplicate:
            continue

        kept.append(candidate)
        kept_fingerprints.append((candidate, fingerprint))

    return kept


def discover(ip: str, probe_timeout: int, fingerprint_timeout: int, probe_workers: int) -> list[Candidate]:
    open_discovered: list[Candidate] = []
    auth_discovered: list[Candidate] = []
    has_open_stream = False  # #2: so faz brute force se nenhum stream aberto encontrado

    # Primeiro tenta RTSP. Isso evita abrir centenas de probes HTTP desnecessarios
    # quando o IP ja responde por RTSP, reduzindo pressao na maquina e na rede local.
    open_discovered.extend(collect_rtsp_candidates(ip, probe_timeout, probe_workers))
    has_open_stream = bool(open_discovered)

    # Channel expansion (sequencial, so para familias que o seed funcionou)
    for port in RTSP_PORTS:
        base = f"rtsp://{ip}:{port}"
        for family_name, template, first_channel, last_channel in CHANNEL_FAMILIES:
            seed_url = f"{base}{template.format(channel=first_channel)}"
            seed_found = any(c.url == seed_url for c in open_discovered)
            if not seed_found:
                continue

            consecutive_misses = 0
            for channel in range(first_channel + 1, last_channel + 1):
                url = f"{base}{template.format(channel=channel)}"
                if probe_rtsp(url, probe_timeout):
                    open_discovered.append(
                        Candidate(url=url, family=family_name, channel=channel,
                                  score=10 + channel, port=port, protocol="rtsp")
                    )
                    consecutive_misses = 0
                    continue
                consecutive_misses += 1
                if channel >= 4 and consecutive_misses >= 3:
                    break

    has_open_stream = bool(open_discovered)

    # HTTP vira fallback. So testamos quando RTSP nao achou nada aberto.
    if not has_open_stream:
        open_discovered.extend(collect_http_candidates(ip, probe_timeout, probe_workers))
        has_open_stream = bool(open_discovered)

    # ── FASE 3: Brute force (SO SE nao achou NENHUM stream aberto) #2 ──
    if not has_open_stream:
        # RTSP auth paths com brute force (paralelo)
        rtsp_auth_paths = (
            "/Streaming/Channels/1",
            "/streaming/channels/101",
            "/cam/realmonitor?channel=1&subtype=0",
            "/live/ch00_0",
            "/ch1/main/av_stream",
        )

        auth_tasks = []
        for port in RTSP_PORTS:
            for path in rtsp_auth_paths:
                url = f"rtsp://{ip}:{port}{path}"
                auth_tasks.append((port, path, url))

        # Primeiro verifica quais URLs realmente pedem auth (paralelo)
        auth_urls_needing_creds = []
        with ThreadPoolExecutor(max_workers=probe_workers) as executor:
            auth_check_futures = {
                executor.submit(probe_rtsp_auth_error, url, probe_timeout): (port, path, url)
                for port, path, url in auth_tasks
            }
            for future in as_completed(auth_check_futures):
                port, path, url = auth_check_futures[future]
                try:
                    if future.result():
                        auth_urls_needing_creds.append((port, path, url))
                except Exception:
                    pass

        # Brute force paralelo nas URLs que pedem auth
        if auth_urls_needing_creds:
            with ThreadPoolExecutor(max_workers=probe_workers) as executor:
                bf_futures = {}
                for port, path, base_url in auth_urls_needing_creds:
                    for user, pwd in DEFAULT_CREDENTIALS:
                        auth_url = f"rtsp://{user}:{pwd}@{ip}:{port}{path}"
                        bf_futures[executor.submit(probe_rtsp, auth_url, probe_timeout)] = (auth_url, port, user, pwd)

                for future in as_completed(bf_futures):
                    auth_url, port, user, pwd = bf_futures[future]
                    try:
                        if future.result():
                            auth_discovered.append(Candidate(
                                url=auth_url, family="bruteforced", channel=None,
                                score=500, port=port, protocol="rtsp",
                                credentials=(user, pwd)
                            ))
                    except Exception:
                        pass

        # HTTP auth brute force
        http_auth_tasks = []
        for port in (80, 8080, 8081, 8000):
            for path in HTTP_STREAM_PATHS:
                url = f"http://{ip}:{port}{path}"
                http_auth_tasks.append((port, path, url))

        if http_auth_tasks:
            with ThreadPoolExecutor(max_workers=probe_workers) as executor:
                http_bf_futures = {}
                for port, path, url in http_auth_tasks:
                    for user, pwd in DEFAULT_CREDENTIALS:
                        http_bf_futures[executor.submit(probe_http_stream, url, probe_timeout, (user, pwd))] = (url, port, user, pwd)

                for future in as_completed(http_bf_futures):
                    url, port, user, pwd = http_bf_futures[future]
                    try:
                        if future.result() is True:
                            auth_discovered.append(Candidate(
                                url=url, family="http_mjpg", channel=None,
                                score=500, port=port, protocol="http",
                                credentials=(user, pwd)
                            ))
                    except Exception:
                        pass

    discovered = open_discovered + auth_discovered
    if not discovered:
        return []

    deduped = deduplicate(discovered, fingerprint_timeout)
    return sorted(deduped, key=candidate_priority)


def main() -> int:
    parser = argparse.ArgumentParser(description="Descobre streams RTSP/HTTP por IP com dedupe perceptual + brute force leve.")
    parser.add_argument("--ip", required=True, help="IP alvo")
    parser.add_argument("--probe-timeout", type=int, default=4, help="timeout do ffprobe/HTTP")
    parser.add_argument(
        "--probe-workers",
        type=int,
        default=DEFAULT_PROBE_WORKERS,
        help="quantidade de probes paralelos por IP",
    )
    parser.add_argument(
        "--fingerprint-timeout",
        type=int,
        default=6,
        help="timeout do ffmpeg para hash perceptual",
    )
    args = parser.parse_args()

    results = discover(
        args.ip,
        args.probe_timeout,
        args.fingerprint_timeout,
        max(1, args.probe_workers),
    )
    for candidate in results:
        print(candidate.url)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
