#!/usr/bin/env python3

import re
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from urllib.parse import urlparse

from stream_fingerprint import fingerprint_stream, fingerprints_match


GENERIC_PATH_ORDER = {
    "/": 0,
    "": 0,
    "/11": 1,
    "/12": 2,
    "/10": 3,
    "/live.sdp": 4,
    "/stream1": 5,
}

CHANNEL_PATTERNS = (
    re.compile(r"/ch(?P<channel>\d+)(?:/|$)", re.IGNORECASE),
    re.compile(r"channel=(?P<channel>\d+)", re.IGNORECASE),
)


@dataclass(frozen=True)
class CameraCluster:
    representative_url: str
    urls: tuple[str, ...]
    fingerprint: str | None
    channel_labels: tuple[str, ...]


@dataclass(frozen=True)
class IpAnalysis:
    ip: str
    path_count: int
    distinct_camera_count: int
    clusters: tuple[CameraCluster, ...]

    @property
    def is_real_dvr(self) -> bool:
        return self.distinct_camera_count > 1

    @property
    def suspected_false_dvr(self) -> bool:
        return self.path_count > 1 and self.distinct_camera_count <= 1


def hostname_from_url(url: str) -> str | None:
    try:
        return urlparse(url).hostname
    except ValueError:
        return None


def detect_channel_label_from_url(url: str) -> str | None:
    try:
        parsed = urlparse(url)
    except ValueError:
        return None

    path = parsed.path or "/"
    if parsed.query:
        path = f"{path}?{parsed.query}"

    for pattern in CHANNEL_PATTERNS:
        match = pattern.search(path)
        if not match:
            continue
        return f"ch{int(match.group('channel'))}"

    return None


def build_fingerprint_map(
    urls: list[str],
    timeout_seconds: int,
    jobs: int,
) -> dict[str, str | None]:
    if jobs <= 1:
        return {url: fingerprint_stream(url, timeout_seconds) for url in urls}

    with ThreadPoolExecutor(max_workers=jobs) as executor:
        fingerprints = executor.map(
            lambda url: (url, fingerprint_stream(url, timeout_seconds)),
            urls,
        )
        return dict(fingerprints)


def analyze_urls_by_ip(
    urls: list[str],
    timeout_seconds: int,
    jobs: int = 16,
) -> dict[str, IpAnalysis]:
    grouped: dict[str, list[str]] = {}
    for url in urls:
        ip = hostname_from_url(url)
        if not ip:
            continue
        grouped.setdefault(ip, []).append(url)

    fingerprint_map = build_fingerprint_map(urls, timeout_seconds, jobs)
    analysis: dict[str, IpAnalysis] = {}

    for ip, ip_urls in sorted(grouped.items()):
        clusters = _cluster_urls(ip_urls, fingerprint_map)
        analysis[ip] = IpAnalysis(
            ip=ip,
            path_count=len(ip_urls),
            distinct_camera_count=len(clusters),
            clusters=tuple(clusters),
        )

    return analysis


def deduplicate_urls_by_ip(
    urls: list[str],
    timeout_seconds: int,
    jobs: int = 16,
) -> tuple[list[str], list[tuple[str, str, str]], dict[str, IpAnalysis]]:
    analysis = analyze_urls_by_ip(urls, timeout_seconds, jobs)
    kept: list[str] = []
    duplicates: list[tuple[str, str, str]] = []

    for ip, ip_analysis in analysis.items():
        for cluster in ip_analysis.clusters:
            kept.append(cluster.representative_url)
            for url in cluster.urls:
                if url == cluster.representative_url:
                    continue
                duplicates.append((ip, url, cluster.representative_url))

    return sorted(dict.fromkeys(kept)), duplicates, analysis


def _cluster_urls(
    urls: list[str],
    fingerprint_map: dict[str, str | None],
) -> list[CameraCluster]:
    raw_clusters: list[dict] = []

    for url in sorted(urls, key=_url_priority):
        fingerprint = fingerprint_map.get(url)
        channel_label = detect_channel_label_from_url(url)

        if fingerprint is None:
            raw_clusters.append(
                {
                    "representative_url": url,
                    "fingerprint": None,
                    "urls": [url],
                    "channel_labels": [channel_label] if channel_label else [],
                }
            )
            continue

        matched = None
        for cluster in raw_clusters:
            cluster_fingerprint = cluster["fingerprint"]
            if cluster_fingerprint is None:
                continue
            if fingerprints_match(fingerprint, cluster_fingerprint):
                matched = cluster
                break

        if matched is None:
            raw_clusters.append(
                {
                    "representative_url": url,
                    "fingerprint": fingerprint,
                    "urls": [url],
                    "channel_labels": [channel_label] if channel_label else [],
                }
            )
            continue

        matched["urls"].append(url)
        if channel_label:
            matched["channel_labels"].append(channel_label)

    return [
        CameraCluster(
            representative_url=cluster["representative_url"],
            urls=tuple(cluster["urls"]),
            fingerprint=cluster["fingerprint"],
            channel_labels=tuple(sorted(dict.fromkeys(cluster["channel_labels"]))),
        )
        for cluster in raw_clusters
    ]


def _url_priority(url: str) -> tuple[int, int, str]:
    channel_label = detect_channel_label_from_url(url)
    if channel_label:
        return (0, int(channel_label[2:]), url)

    try:
        parsed = urlparse(url)
    except ValueError:
        return (9, 9999, url)

    path = parsed.path or "/"
    if parsed.query:
        path = f"{path}?{parsed.query}"
    return (1, GENERIC_PATH_ORDER.get(path, 9999), url)
