#!/usr/bin/env python3

import argparse
import fcntl
import ipaddress
import json
import pathlib
import random
import re


def read_lines(path: pathlib.Path) -> list[str]:
    if not path.exists():
        return []
    return [line.strip() for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def write_lines(path: pathlib.Path, lines: list[str]) -> None:
    path.write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")


def collect_processed_ips_from_log(args: argparse.Namespace) -> None:
    pattern = re.compile(r"^\[\*\] Testando \((\d+)/(\d+)\): (.+)$")
    processed = []

    for raw_line in args.log_path.read_text(encoding="utf-8", errors="ignore").splitlines():
        match = pattern.match(raw_line.strip())
        if not match:
            continue
        processed.append(match.group(3).strip())

    unique_processed = list(dict.fromkeys(ip for ip in processed if ip))
    write_lines(args.target_path, unique_processed)
    print(len(unique_processed))


def filter_remaining_ips(args: argparse.Namespace) -> None:
    ips = read_lines(args.ips_path)
    processed = set(read_lines(args.processed_path))
    remaining = [ip for ip in ips if ip not in processed]
    write_lines(args.remaining_path, remaining)
    print(len(remaining))


def slice_ips_from_index(args: argparse.Namespace) -> None:
    ips = read_lines(args.ips_path)
    remaining = ips[args.start_index :]
    write_lines(args.target_path, remaining)
    print(len(remaining))


def estimate_hosts_from_ranges(args: argparse.Namespace) -> None:
    total = 0
    count = 0

    for line in read_lines(args.ranges_path):
        count += 1
        total += ipaddress.ip_network(line, strict=False).num_addresses

    print(f"{count} {total}")


def select_rotating_ranges(args: argparse.Namespace) -> None:
    ranges = []
    hosts_per_range = []
    for line in read_lines(args.source_path):
        ranges.append(line)
        hosts_per_range.append(ipaddress.ip_network(line, strict=False).num_addresses)

    total_ranges = len(ranges)
    total_hosts = sum(hosts_per_range)

    if total_ranges == 0:
        args.target_path.write_text("", encoding="utf-8")
        args.cursor_path.write_text("0", encoding="utf-8")
        print("0 0 0 0 0 0 0")
        return

    try:
        start_index = int(args.cursor_path.read_text(encoding="utf-8").strip() or "0")
    except Exception:
        start_index = 0

    start_index %= total_ranges
    selected = []
    selected_hosts = 0
    index = start_index
    wrapped = 0
    visited = 0

    while visited < total_ranges:
        range_hosts = hosts_per_range[index]
        if selected and selected_hosts + range_hosts > args.host_budget:
            break
        selected.append(ranges[index])
        selected_hosts += range_hosts
        index = (index + 1) % total_ranges
        visited += 1
        if index == 0 and visited < total_ranges:
            wrapped = 1
        if selected_hosts >= args.host_budget:
            break

    if not selected:
        selected.append(ranges[start_index])
        selected_hosts = hosts_per_range[start_index]
        index = (start_index + 1) % total_ranges

    write_lines(args.target_path, selected)
    args.cursor_path.write_text(str(index), encoding="utf-8")
    print(
        total_ranges,
        total_hosts,
        len(selected),
        selected_hosts,
        wrapped,
        start_index,
        index,
    )


def sanitize_ranges_file(args: argparse.Namespace) -> None:
    valid = []
    invalid = 0

    for line in read_lines(args.source_path):
        try:
            ipaddress.ip_network(line, strict=False)
            valid.append(line)
        except ValueError:
            invalid += 1

    write_lines(args.target_path, list(dict.fromkeys(valid)))
    print(f"{len(valid)} {invalid}")


def compute_coverage(args: argparse.Namespace) -> None:
    total = args.total_hosts
    selected = args.selected_hosts
    print(f"{(selected / total) * 100:.2f}" if total else "0.00")


def random_sample(args: argparse.Namespace) -> None:
    lines = read_lines(args.source_path)
    random.shuffle(lines)
    write_lines(args.target_path, lines[: args.sample_size])


def next_progress_value(args: argparse.Namespace) -> None:
    args.progress_path.touch(exist_ok=True)
    args.lock_path.touch(exist_ok=True)

    with args.lock_path.open("r+", encoding="utf-8") as lock_file:
        fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
        raw = args.progress_path.read_text(encoding="utf-8").strip()
        current = int(raw) if raw else 0
        current += 1
        args.progress_path.write_text(str(current), encoding="utf-8")
        print(current)
        fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)


def summarize_new_cameras(args: argparse.Namespace) -> None:
    try:
        payload = json.loads(args.database_path.read_text(encoding="utf-8"))
    except Exception:
        print("0 0 0")
        return

    if not isinstance(payload, list) or not payload:
        print("0 0 0")
        return

    latest_first_seen = max((item.get("firstSeen") or "") for item in payload)
    new_items = [
        item
        for item in payload
        if isinstance(item, dict) and (item.get("firstSeen") or "") == latest_first_seen
    ]

    standalone_cameras = sum(1 for item in new_items if not item.get("isDvr"))
    dvr_ips = {item.get("ip") for item in new_items if item.get("isDvr") and item.get("ip")}
    dvr_streams = sum(1 for item in new_items if item.get("isDvr"))
    print(f"{standalone_cameras} {len(dvr_ips)} {dvr_streams}")


def write_run_report(args: argparse.Namespace) -> None:
    report = {
        "run_id": args.run_id,
        "mode": args.mode,
        "range_source": args.range_source,
        "discovery_status": args.discovery_status,
        "validation_status": args.validation_status,
        "database_update_status": args.database_update_status,
        "masscan_exit_code": args.masscan_exit_code,
        "validation_exit_code": args.validation_exit_code,
        "source_range_lines": args.source_range_lines,
        "source_target_hosts": args.source_target_hosts,
        "selected_range_lines": args.selected_range_lines,
        "selected_target_hosts": args.selected_target_hosts,
        "range_rotation_wrapped": args.range_rotation_wrapped,
        "range_rotation_start_index": args.range_rotation_start_index,
        "range_rotation_next_index": args.range_rotation_next_index,
        "discovered_ips": args.discovered_ips,
        "ips_selected_for_validation": args.ips_selected_for_validation,
        "valid_streams_before_sanitize": args.valid_streams_before_sanitize,
        "valid_streams_after_sanitize": args.valid_streams_after_sanitize,
        "sanitized_duplicates_removed": args.sanitized_duplicates_removed,
        "new_standalone_cameras": args.new_standalone_cameras,
        "new_dvrs": args.new_dvrs,
        "new_dvr_streams": args.new_dvr_streams,
        "report_file": str(args.report_file),
        "reclassification_report_file": args.reclassification_report_file,
    }

    args.report_file.write_text(
        json.dumps(report, indent=2, ensure_ascii=True) + "\n",
        encoding="utf-8",
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Scanner helper utilities.")
    subparsers = parser.add_subparsers(dest="command", required=True)

    collect = subparsers.add_parser("collect-processed-ips")
    collect.add_argument("log_path", type=pathlib.Path)
    collect.add_argument("target_path", type=pathlib.Path)
    collect.set_defaults(func=collect_processed_ips_from_log)

    remaining = subparsers.add_parser("filter-remaining-ips")
    remaining.add_argument("ips_path", type=pathlib.Path)
    remaining.add_argument("processed_path", type=pathlib.Path)
    remaining.add_argument("remaining_path", type=pathlib.Path)
    remaining.set_defaults(func=filter_remaining_ips)

    slicer = subparsers.add_parser("slice-ips")
    slicer.add_argument("ips_path", type=pathlib.Path)
    slicer.add_argument("start_index", type=int)
    slicer.add_argument("target_path", type=pathlib.Path)
    slicer.set_defaults(func=slice_ips_from_index)

    estimate = subparsers.add_parser("estimate-hosts")
    estimate.add_argument("ranges_path", type=pathlib.Path)
    estimate.set_defaults(func=estimate_hosts_from_ranges)

    select = subparsers.add_parser("select-rotating-ranges")
    select.add_argument("source_path", type=pathlib.Path)
    select.add_argument("target_path", type=pathlib.Path)
    select.add_argument("cursor_path", type=pathlib.Path)
    select.add_argument("host_budget", type=int)
    select.set_defaults(func=select_rotating_ranges)

    sanitize = subparsers.add_parser("sanitize-ranges")
    sanitize.add_argument("source_path", type=pathlib.Path)
    sanitize.add_argument("target_path", type=pathlib.Path)
    sanitize.set_defaults(func=sanitize_ranges_file)

    coverage = subparsers.add_parser("compute-coverage")
    coverage.add_argument("selected_hosts", type=int)
    coverage.add_argument("total_hosts", type=int)
    coverage.set_defaults(func=compute_coverage)

    sample = subparsers.add_parser("random-sample")
    sample.add_argument("source_path", type=pathlib.Path)
    sample.add_argument("target_path", type=pathlib.Path)
    sample.add_argument("sample_size", type=int)
    sample.set_defaults(func=random_sample)

    progress = subparsers.add_parser("next-progress")
    progress.add_argument("progress_path", type=pathlib.Path)
    progress.add_argument("lock_path", type=pathlib.Path)
    progress.set_defaults(func=next_progress_value)

    summary = subparsers.add_parser("summarize-new-cameras")
    summary.add_argument("database_path", type=pathlib.Path)
    summary.set_defaults(func=summarize_new_cameras)

    report = subparsers.add_parser("write-run-report")
    report.add_argument("report_file", type=pathlib.Path)
    report.add_argument("run_id")
    report.add_argument("mode")
    report.add_argument("range_source")
    report.add_argument("discovery_status")
    report.add_argument("validation_status")
    report.add_argument("database_update_status")
    report.add_argument("masscan_exit_code", type=int)
    report.add_argument("validation_exit_code", type=int)
    report.add_argument("source_range_lines", type=int)
    report.add_argument("source_target_hosts", type=int)
    report.add_argument("selected_range_lines", type=int)
    report.add_argument("selected_target_hosts", type=int)
    report.add_argument("range_rotation_wrapped", type=int)
    report.add_argument("range_rotation_start_index", type=int)
    report.add_argument("range_rotation_next_index", type=int)
    report.add_argument("discovered_ips", type=int)
    report.add_argument("ips_selected_for_validation", type=int)
    report.add_argument("valid_streams_before_sanitize", type=int)
    report.add_argument("valid_streams_after_sanitize", type=int)
    report.add_argument("sanitized_duplicates_removed", type=int)
    report.add_argument("new_standalone_cameras", type=int)
    report.add_argument("new_dvrs", type=int)
    report.add_argument("new_dvr_streams", type=int)
    report.add_argument("reclassification_report_file")
    report.set_defaults(func=write_run_report)

    return parser


def main() -> None:
    parser = build_parser()
    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
