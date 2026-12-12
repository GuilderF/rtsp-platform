#!/usr/bin/env python3

import subprocess


FRAME_WIDTH = 17
FRAME_HEIGHT = 16
FRAME_PIXELS = FRAME_WIDTH * FRAME_HEIGHT
FINGERPRINT_FRAMES = 5
MIN_SIMILARITY_THRESHOLD = 30
SIMILARITY_THRESHOLD_RATIO = 0.06


def fingerprint_stream(url: str, timeout_seconds: int) -> str | None:
    cmd = [
        "ffmpeg",
        "-v",
        "error",
        "-rtsp_transport",
        "tcp",
        "-analyzeduration",
        "1000000",
        "-probesize",
        "32768",
        "-i",
        url,
        "-map",
        "0:v:0",
        "-frames:v",
        str(FINGERPRINT_FRAMES),
        "-vf",
        f"fps=1,scale={FRAME_WIDTH}:{FRAME_HEIGHT}:flags=bilinear,format=gray",
        "-f",
        "rawvideo",
        "-",
    ]

    try:
        proc = subprocess.run(
            cmd,
            capture_output=True,
            timeout=timeout_seconds,
            check=False,
        )
    except (subprocess.TimeoutExpired, OSError):
        return None

    frame_bytes = proc.stdout
    if proc.returncode != 0 or not frame_bytes:
        return None

    frame_count = len(frame_bytes) // FRAME_PIXELS
    if frame_count == 0:
        return None

    parts: list[str] = []
    for index in range(frame_count):
        offset = index * FRAME_PIXELS
        frame = frame_bytes[offset : offset + FRAME_PIXELS]
        if len(frame) != FRAME_PIXELS:
            break
        parts.append(_dhash_frame(frame))

    if not parts:
        return None

    return "".join(parts)


def fingerprints_match(left: str, right: str, threshold: int | None = None) -> bool:
    if not left or not right or len(left) != len(right):
        return False

    distance = hamming_distance(left, right)
    total_bits = len(left) * 4
    effective_threshold = (
        threshold
        if threshold is not None
        else max(MIN_SIMILARITY_THRESHOLD, int(total_bits * SIMILARITY_THRESHOLD_RATIO))
    )
    return distance <= effective_threshold


def hamming_distance(left: str, right: str) -> int:
    return (int(left, 16) ^ int(right, 16)).bit_count()


def _dhash_frame(frame: bytes) -> str:
    bits: list[str] = []
    for row in range(FRAME_HEIGHT):
        offset = row * FRAME_WIDTH
        line = frame[offset : offset + FRAME_WIDTH]
        for col in range(FRAME_WIDTH - 1):
            bits.append("1" if line[col] > line[col + 1] else "0")

    fingerprint = "".join(bits)
    return f"{int(fingerprint, 2):064x}"
