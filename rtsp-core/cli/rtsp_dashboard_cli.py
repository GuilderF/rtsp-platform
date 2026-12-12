#!/usr/bin/env python3

from __future__ import annotations

import argparse
import base64
import curses
import json
import sqlite3
import sys
import textwrap
from contextlib import suppress
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any


DEFAULT_DB_PATH = (
    Path(__file__).resolve().parents[1] / "scanner" / "database.json"
)

ASCII_BANNER = [
    " ____   ____  _____  ____  _____  ____  _____ ",
    "/ ___| |  _ \\| ____|/ ___||_   _||  _ \\| ____|",
    "\\___ \\ | |_) |  _| | |      | |  | |_) |  _|  ",
    " ___) ||  __/| |___| |___   | |  |  _ <| |___ ",
    "|____/ |_|   |_____|\\____|  |_|  |_| \\_\\_____|",
]


COLOR_BASE = 1
COLOR_HEADER = 2
COLOR_ACCENT = 3
COLOR_SUCCESS = 4
COLOR_WARNING = 5
COLOR_DANGER = 6
COLOR_DIM = 7
COLOR_SELECTED = 8
COLOR_POPUP = 9


def safe_text(value: Any, fallback: str = "-") -> str:
    if value is None:
        return fallback
    text = str(value).strip()
    return text if text else fallback


def short_text(value: str, width: int) -> str:
    if width <= 0:
        return ""
    if len(value) <= width:
        return value
    if width <= 3:
        return value[:width]
    return value[: width - 3] + "..."


def add_line(
    stdscr: curses.window,
    row: int,
    col: int,
    text: str,
    width: int,
    attr: int = 0,
) -> None:
    if width <= 0 or row < 0 or col < 0:
        return
    with suppress(curses.error):
        stdscr.addnstr(row, col, text, width, attr)


def draw_box(
    stdscr: curses.window,
    top: int,
    left: int,
    height: int,
    width: int,
    title: str = "",
    attr: int = 0,
) -> None:
    if height < 2 or width < 2:
        return

    horizontal = "─" * max(0, width - 2)
    add_line(stdscr, top, left, f"┌{horizontal}┐", width, attr)
    for row in range(top + 1, top + height - 1):
        add_line(stdscr, row, left, "│", 1, attr)
        add_line(stdscr, row, left + width - 1, "│", 1, attr)
    add_line(stdscr, top + height - 1, left, f"└{horizontal}┘", width, attr)

    if title and width > 6:
        label = f" {title} "
        add_line(stdscr, top, left + 2, short_text(label, width - 4), width - 4, attr)


def status_label(status: str) -> str:
    return {
        "online": "ONLINE",
        "offline": "OFFLINE",
        "checking": "CHECKING",
    }.get(status, status.upper())


def status_color(status: str) -> int:
    return {
        "online": curses.color_pair(COLOR_SUCCESS),
        "offline": curses.color_pair(COLOR_DANGER),
        "checking": curses.color_pair(COLOR_WARNING),
    }.get(status, curses.color_pair(COLOR_DIM))


def init_theme() -> None:
    curses.start_color()
    curses.use_default_colors()
    curses.init_pair(COLOR_BASE, curses.COLOR_WHITE, -1)
    curses.init_pair(COLOR_HEADER, curses.COLOR_CYAN, -1)
    curses.init_pair(COLOR_ACCENT, curses.COLOR_BLUE, -1)
    curses.init_pair(COLOR_SUCCESS, curses.COLOR_GREEN, -1)
    curses.init_pair(COLOR_WARNING, curses.COLOR_YELLOW, -1)
    curses.init_pair(COLOR_DANGER, curses.COLOR_RED, -1)
    curses.init_pair(COLOR_DIM, curses.COLOR_BLACK, -1)
    curses.init_pair(COLOR_SELECTED, curses.COLOR_BLACK, curses.COLOR_CYAN)
    curses.init_pair(COLOR_POPUP, curses.COLOR_WHITE, curses.COLOR_BLUE)


def format_timestamp(value: str | None) -> str:
    if not value:
        return "-"
    try:
        timestamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return value
    return timestamp.astimezone().strftime("%Y-%m-%d %H:%M:%S")


def status_weight(status: str) -> int:
    return {
        "online": 0,
        "checking": 1,
        "offline": 2,
    }.get(status, 3)


def normalize_status(status: str | None) -> str:
    raw = safe_text(status, "checking").lower()
    if raw in {"online", "offline", "checking"}:
        return raw
    return "checking"


def to_powershell_string(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


@dataclass(slots=True)
class StreamRecord:
    id: str
    ip: str
    country: str
    city: str
    status: str
    url: str
    path: str
    channel_label: str
    group_id: str
    group_size: int
    is_dvr: bool
    response_time_ms: int | None
    updated_at: str
    last_seen_at: str
    last_checked_at: str
    asn: str
    org: str

    @property
    def location(self) -> str:
        return f"{self.country} / {self.city}"


@dataclass(slots=True)
class DeviceRecord:
    id: str
    ip: str
    country: str
    city: str
    status: str
    stream_count: int
    is_dvr: bool
    online_count: int
    offline_count: int
    checking_count: int
    urls: list[str]
    channels: list[str]
    asn: str
    org: str
    updated_at: str
    last_seen_at: str
    last_checked_at: str

    @property
    def location(self) -> str:
        return f"{self.country} / {self.city}"


def build_stream_entries(record: StreamRecord | DeviceRecord) -> list[tuple[str, str]]:
    if isinstance(record, DeviceRecord):
        entries: list[tuple[str, str]] = []
        for index, url in enumerate(record.urls):
            channel = (
                record.channels[index]
                if index < len(record.channels)
                else f"canal-{index + 1}"
            )
            entries.append((channel, url))
        return entries

    channel = record.channel_label if record.channel_label != "-" else record.path
    return [(channel, record.url)]


def build_powershell_script(record: StreamRecord | DeviceRecord) -> list[str]:
    entries = build_stream_entries(record)
    if not entries:
        raise ValueError("Nenhuma stream disponivel para gerar o PowerShell")

    label = f"{record.ip} ({record.country}/{record.city})"
    stream_lines: list[str] = ["$streams = @("]
    for channel, url in entries:
        title = f"{record.ip} - {channel}"
        stream_lines.append(
            "  @{"
            + "Title="
            + to_powershell_string(title)
            + "; "
            + "Url="
            + to_powershell_string(url)
            + "}"
        )
    stream_lines.append(")")

    return [
        "# Cole a linha abaixo no PowerShell do Windows",
        f"# Origem: {label} | Data: {datetime.now().isoformat(timespec='seconds')}",
        "$ErrorActionPreference = 'Stop'",
        "$pf86 = (Get-Item 'env:ProgramFiles(x86)' -ErrorAction SilentlyContinue).Value",
        "if (-not (Test-Path variable:VlcPath) -or [string]::IsNullOrWhiteSpace($VlcPath)) {",
        '  $candidates = @("$env:ProgramFiles\\VideoLAN\\VLC\\vlc.exe")',
        '  if ($pf86) { $candidates += "$pf86\\VideoLAN\\VLC\\vlc.exe" }',
        "  $vlcFromPath = (Get-Command vlc.exe -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -First 1)",
        "  if ($vlcFromPath) { $candidates += $vlcFromPath }",
        "  $VlcPath = ($candidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1)",
        "}",
        "if (-not (Test-Path variable:VlcPath) -or [string]::IsNullOrWhiteSpace($VlcPath) -or -not (Test-Path $VlcPath)) {",
        "  throw 'VLC nao encontrado. Defina $VlcPath antes de executar, ex.: $VlcPath = \"C:\\Program Files\\VideoLAN\\VLC\\vlc.exe\"'",
        "}",
        *stream_lines,
        "foreach ($stream in $streams) {",
        "  $escapedTitle = $stream.Title.Replace('\"', '\\\"')",
        "  $escapedUrl = $stream.Url.Replace('\"', '\\\"')",
        "  $vlcArgs = @(",
        "    '--no-one-instance',",
        "    '--qt-start-minimized',",
        "    ('--meta-title=\"' + $escapedTitle + '\"'),",
        "    ('\"' + $escapedUrl + '\"')",
        "  )",
        "  Start-Process -FilePath $VlcPath -ArgumentList $vlcArgs",
        "  Start-Sleep -Milliseconds 150",
        "}",
        'Write-Host ("Abrindo {0} janela(s) no VLC" -f $streams.Count)',
    ]


def copy_text_to_clipboard(text: str) -> bool:
    if not text:
        return False

    payload = base64.b64encode(text.encode("utf-8")).decode("ascii")
    sequence = f"\033]52;c;{payload}\a"
    try:
        curses.def_prog_mode()
        curses.endwin()
        sys.stdout.write(sequence)
        sys.stdout.flush()
        curses.reset_prog_mode()
        return True
    except Exception:
        with suppress(Exception):
            curses.reset_prog_mode()
        return False


def show_plain_text_for_copy(lines: list[str]) -> None:
    text = "\n".join(lines)
    prompt = "\n\n[Selecione apenas o script acima, copie e pressione Enter para voltar]"
    try:
        curses.def_prog_mode()
        curses.endwin()
        sys.stdout.write("\033[2J\033[H")
        sys.stdout.write(text)
        sys.stdout.write(prompt)
        sys.stdout.flush()
        sys.stdin.readline()
    finally:
        with suppress(Exception):
            sys.stdout.write("\033[2J\033[H")
            sys.stdout.flush()
        with suppress(Exception):
            curses.reset_prog_mode()


def load_streams(db_path: Path) -> list[StreamRecord]:
    payload = json.loads(db_path.read_text(encoding="utf-8"))
    if not isinstance(payload, list):
        raise ValueError("database.json precisa ser uma lista")

    streams: list[StreamRecord] = []
    for raw in payload:
        if not isinstance(raw, dict):
            continue
        ip = safe_text(raw.get("ip"), "")
        url = safe_text(raw.get("url"), "")
        if not ip or not url:
            continue
        streams.append(
            StreamRecord(
                id=safe_text(raw.get("id"), url),
                ip=ip,
                country=safe_text(raw.get("country"), "Unknown"),
                city=safe_text(raw.get("city"), "Unknown"),
                status=normalize_status(raw.get("status")),
                url=url,
                path=safe_text(raw.get("path"), "/"),
                channel_label=safe_text(raw.get("channelLabel")),
                group_id=safe_text(raw.get("groupId"), ip),
                group_size=int(raw.get("groupSize") or 1),
                is_dvr=bool(raw.get("isDvr")),
                response_time_ms=(
                    int(raw["responseTimeMs"])
                    if isinstance(raw.get("responseTimeMs"), int)
                    else None
                ),
                updated_at=safe_text(raw.get("updatedAt"), ""),
                last_seen_at=safe_text(raw.get("lastSeenAt"), ""),
                last_checked_at=safe_text(raw.get("lastCheckedAt"), ""),
                asn=safe_text(raw.get("asn"), "-"),
                org=safe_text(raw.get("org"), "-"),
            )
        )

    streams.sort(
        key=lambda item: (
            status_weight(item.status),
            item.country,
            item.city,
            item.ip,
            item.channel_label,
            item.path,
        )
    )
    return streams


def build_devices(streams: list[StreamRecord]) -> list[DeviceRecord]:
    grouped: dict[str, list[StreamRecord]] = {}
    for stream in streams:
        key = stream.group_id or stream.ip
        grouped.setdefault(key, []).append(stream)

    devices: list[DeviceRecord] = []
    for key, members in grouped.items():
        members.sort(
            key=lambda item: (
                status_weight(item.status),
                item.channel_label,
                item.path,
                item.url,
            )
        )
        status = min(members, key=lambda item: status_weight(item.status)).status
        devices.append(
            DeviceRecord(
                id=key,
                ip=members[0].ip,
                country=members[0].country,
                city=members[0].city,
                status=status,
                stream_count=len(members),
                is_dvr=len(members) > 1 or any(item.is_dvr for item in members),
                online_count=sum(1 for item in members if item.status == "online"),
                offline_count=sum(1 for item in members if item.status == "offline"),
                checking_count=sum(1 for item in members if item.status == "checking"),
                urls=[item.url for item in members],
                channels=[
                    item.channel_label if item.channel_label != "-" else item.path
                    for item in members
                ],
                asn=members[0].asn,
                org=members[0].org,
                updated_at=max((item.updated_at for item in members), default=""),
                last_seen_at=max((item.last_seen_at for item in members), default=""),
                last_checked_at=max(
                    (item.last_checked_at for item in members), default=""
                ),
            )
        )

    devices.sort(
        key=lambda item: (
            status_weight(item.status),
            item.country,
            item.city,
            item.ip,
        )
    )
    return devices


class DashboardState:
    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        self.analytics_db_path = db_path.with_name("analytics.db")
        self.streams: list[StreamRecord] = []
        self.devices: list[DeviceRecord] = []
        self.analytics_available = False
        self.analytics_overview: dict[str, Any] = {}
        self.view_mode = "devices"
        self.search = ""
        self.country = "all"
        self.city = "all"
        self.status = "all"
        self.sort_mode = "default"
        self.dvr_only = False
        self.selected_index = 0
        self.scroll_offset = 0
        self.message = ""
        self.last_loaded_at = ""
        self.reload()

    def reload(self) -> None:
        self.streams = load_streams(self.db_path)
        self.devices = build_devices(self.streams)
        self.load_analytics()
        self.selected_index = 0
        self.scroll_offset = 0
        self.last_loaded_at = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        self.message = f"Base recarregada de {self.db_path}"

    def load_analytics(self) -> None:
        self.analytics_available = False
        self.analytics_overview = {}
        self.stability_scores: dict[str, float] = {}
        self.latency_scores: dict[str, float] = {}
        if not self.analytics_db_path.exists():
            return

        try:
            with sqlite3.connect(self.analytics_db_path) as conn:
                conn.row_factory = sqlite3.Row
                row = conn.execute(
                    """
                    SELECT
                      COUNT(*) AS total,
                      SUM(CASE WHEN status = 'online' THEN 1 ELSE 0 END) AS online,
                      SUM(CASE WHEN status = 'offline' THEN 1 ELSE 0 END) AS offline,
                      SUM(CASE WHEN status = 'checking' THEN 1 ELSE 0 END) AS checking,
                      COUNT(DISTINCT ip) AS unique_ips,
                      AVG(response_time_ms) AS avg_response_time_ms
                    FROM cameras_current
                    """
                ).fetchone()
                self.analytics_overview = dict(row or {})
                ranking_rows = conn.execute(
                    """
                    WITH recent_checks AS (
                      SELECT
                        camera_id,
                        status,
                        response_time_ms,
                        ROW_NUMBER() OVER (
                          PARTITION BY camera_id
                          ORDER BY checked_at DESC
                        ) AS rn
                      FROM camera_checks
                    ),
                    sliced AS (
                      SELECT * FROM recent_checks WHERE rn <= 10
                    )
                    SELECT
                      camera_id,
                      CAST(SUM(CASE WHEN status = 'online' THEN 1 ELSE 0 END) AS REAL) / COUNT(*) AS stability_score,
                      AVG(CASE WHEN status = 'online' THEN response_time_ms END) AS avg_online_response_ms
                    FROM sliced
                    GROUP BY camera_id
                    """
                ).fetchall()
                self.stability_scores = {
                    str(row["camera_id"]): float(row["stability_score"] or 0.0)
                    for row in ranking_rows
                }
                self.latency_scores = {
                    str(row["camera_id"]): float(row["avg_online_response_ms"] or 0.0)
                    for row in ranking_rows
                    if row["avg_online_response_ms"] is not None
                }
                self.analytics_available = True
        except sqlite3.Error:
            self.analytics_available = False
            self.analytics_overview = {}
            self.stability_scores = {}
            self.latency_scores = {}

    def get_record_history_lines(
        self, record: StreamRecord | DeviceRecord | None, limit: int = 5
    ) -> list[str]:
        if not self.analytics_available or record is None:
            return []

        camera_ids: list[str]
        if isinstance(record, DeviceRecord):
            camera_ids = [
                item.id for item in self.streams if (item.group_id or item.ip) == record.id
            ]
        else:
            camera_ids = [record.id]

        if not camera_ids:
            return []

        placeholders = ",".join("?" for _ in camera_ids)
        try:
            with sqlite3.connect(self.analytics_db_path) as conn:
                conn.row_factory = sqlite3.Row
                rows = conn.execute(
                    f"""
                    SELECT camera_id, checked_at, status, response_time_ms
                    FROM camera_checks
                    WHERE camera_id IN ({placeholders})
                    ORDER BY checked_at DESC
                    LIMIT ?
                    """,
                    [*camera_ids, limit],
                ).fetchall()
        except sqlite3.Error:
            return []

        if not rows:
            return ["Analytics: sem historico registrado ainda."]

        lines = ["Analytics recente:"]
        for row in rows:
            response_time = (
                f"{int(row['response_time_ms'])} ms"
                if row["response_time_ms"] is not None
                else "-"
            )
            lines.append(
                f"  - {row['checked_at']} | {row['camera_id']} | {row['status']} | {response_time}"
            )
        return lines

    @property
    def active_records(self) -> list[StreamRecord | DeviceRecord]:
        source: list[StreamRecord | DeviceRecord]
        source = self.devices if self.view_mode == "devices" else self.streams
        filtered = [item for item in source if self._matches_filters(item)]
        return sorted(filtered, key=self._sort_key)

    def _sort_key(self, item: StreamRecord | DeviceRecord) -> tuple:
        if self.sort_mode == "stability":
            return (
                -self.get_stability_score(item),
                status_weight(item.status),
                item.country,
                item.city,
                item.ip,
            )
        if self.sort_mode == "latency":
            return (
                -self.get_latency_score(item),
                status_weight(item.status),
                item.country,
                item.city,
                item.ip,
            )
        return (
            status_weight(item.status),
            item.country,
            item.city,
            item.ip,
        )

    def get_stability_score(self, item: StreamRecord | DeviceRecord) -> float:
        if isinstance(item, StreamRecord):
            return self.stability_scores.get(item.id, 0.0)
        member_ids = [stream.id for stream in self.streams if (stream.group_id or stream.ip) == item.id]
        if not member_ids:
            return 0.0
        scores = [self.stability_scores.get(member_id, 0.0) for member_id in member_ids]
        return sum(scores) / len(scores)

    def get_latency_score(self, item: StreamRecord | DeviceRecord) -> float:
        if isinstance(item, StreamRecord):
            if item.response_time_ms is not None:
                return float(item.response_time_ms)
            return self.latency_scores.get(item.id, 0.0)
        member_scores = []
        for stream in self.streams:
            if (stream.group_id or stream.ip) != item.id:
                continue
            if stream.response_time_ms is not None:
                member_scores.append(float(stream.response_time_ms))
            elif stream.id in self.latency_scores:
                member_scores.append(self.latency_scores[stream.id])
        return max(member_scores) if member_scores else 0.0

    def _matches_filters(self, item: StreamRecord | DeviceRecord) -> bool:
        if self.country != "all" and item.country != self.country:
            return False
        if self.city != "all" and item.city != self.city:
            return False
        if self.status != "all" and item.status != self.status:
            return False
        if self.dvr_only and not item.is_dvr:
            return False

        query = self.search.strip().lower()
        if not query:
            return True

        base_parts = [
            item.ip,
            item.country,
            item.city,
            item.status,
            item.asn,
            item.org,
        ]
        if isinstance(item, StreamRecord):
            base_parts.extend(
                [
                    item.url,
                    item.path,
                    item.channel_label,
                ]
            )
        else:
            base_parts.extend(item.channels[:10])
            base_parts.extend(item.urls[:10])

        haystack = " ".join(base_parts).lower()
        return query in haystack

    def get_available_countries(self) -> list[str]:
        return sorted({item.country for item in self.streams})

    def get_available_cities(self) -> list[str]:
        source = self.streams
        if self.country != "all":
            source = [item for item in source if item.country == self.country]
        return sorted({item.city for item in source})

    def ensure_selection_visible(self, list_height: int) -> None:
        records = self.active_records
        if not records:
            self.selected_index = 0
            self.scroll_offset = 0
            return

        self.selected_index = max(0, min(self.selected_index, len(records) - 1))
        if self.selected_index < self.scroll_offset:
            self.scroll_offset = self.selected_index
        if self.selected_index >= self.scroll_offset + list_height:
            self.scroll_offset = self.selected_index - list_height + 1

        max_offset = max(0, len(records) - list_height)
        self.scroll_offset = max(0, min(self.scroll_offset, max_offset))

    def move_selection(self, delta: int) -> None:
        if not self.active_records:
            return
        self.selected_index = max(
            0, min(self.selected_index + delta, len(self.active_records) - 1)
        )

    def toggle_view(self) -> None:
        self.view_mode = "streams" if self.view_mode == "devices" else "devices"
        self.selected_index = 0
        self.scroll_offset = 0

    def toggle_status(self) -> None:
        sequence = ["all", "online", "offline", "checking"]
        index = sequence.index(self.status)
        self.status = sequence[(index + 1) % len(sequence)]
        self.selected_index = 0
        self.scroll_offset = 0

    def toggle_sort_mode(self) -> None:
        sequence = ["default", "stability", "latency"]
        index = sequence.index(self.sort_mode)
        self.sort_mode = sequence[(index + 1) % len(sequence)]
        self.selected_index = 0
        self.scroll_offset = 0

    def resolve_selected_stream_entries(
        self,
        record: StreamRecord | DeviceRecord | None,
    ) -> tuple[StreamRecord | DeviceRecord | None, list[tuple[str, str]]]:
        if record is None:
            return None, []
        if isinstance(record, DeviceRecord):
            return record, build_stream_entries(record)
        if record.is_dvr or record.group_size > 1:
            members = [
                item
                for item in self.streams
                if item.group_id == record.group_id or item.ip == record.group_id
            ]
            if members:
                members.sort(
                    key=lambda item: (
                        status_weight(item.status),
                        item.channel_label,
                        item.path,
                        item.url,
                    )
                )
                device = DeviceRecord(
                    id=record.group_id,
                    ip=members[0].ip,
                    country=members[0].country,
                    city=members[0].city,
                    status=min(members, key=lambda item: status_weight(item.status)).status,
                    stream_count=len(members),
                    is_dvr=True,
                    online_count=sum(1 for item in members if item.status == "online"),
                    offline_count=sum(1 for item in members if item.status == "offline"),
                    checking_count=sum(1 for item in members if item.status == "checking"),
                    urls=[item.url for item in members],
                    channels=[
                        item.channel_label if item.channel_label != "-" else item.path
                        for item in members
                    ],
                    asn=members[0].asn,
                    org=members[0].org,
                    updated_at=max((item.updated_at for item in members), default=""),
                    last_seen_at=max((item.last_seen_at for item in members), default=""),
                    last_checked_at=max(
                        (item.last_checked_at for item in members), default=""
                    ),
                )
                return device, build_stream_entries(device)
        return record, build_stream_entries(record)


def prompt_input(stdscr: curses.window, prompt: str, initial: str = "") -> str | None:
    curses.curs_set(1)
    value = initial
    while True:
        stdscr.erase()
        height, width = stdscr.getmaxyx()
        box_width = min(max(52, len(prompt) + 16), max(20, width - 4))
        box_height = 7
        top = max(1, (height - box_height) // 2)
        left = max(2, (width - box_width) // 2)
        draw_box(
            stdscr,
            top,
            left,
            box_height,
            box_width,
            title="INPUT",
            attr=curses.color_pair(COLOR_POPUP) | curses.A_BOLD,
        )
        add_line(
            stdscr,
            top + 1,
            left + 2,
            prompt,
            box_width - 4,
            curses.color_pair(COLOR_HEADER) | curses.A_BOLD,
        )
        add_line(
            stdscr,
            top + 2,
            left + 2,
            "Enter confirma | Esc cancela",
            box_width - 4,
            curses.color_pair(COLOR_DIM),
        )
        line = f"> {value}"
        add_line(
            stdscr,
            top + 4,
            left + 2,
            short_text(line, box_width - 4),
            box_width - 4,
            curses.A_BOLD,
        )
        stdscr.refresh()
        key = stdscr.get_wch()
        if key in ("\n", "\r"):
            curses.curs_set(0)
            return value.strip()
        if key == "\x1b":
            curses.curs_set(0)
            return None
        if key in ("\b", "\x7f") or key == curses.KEY_BACKSPACE:
            value = value[:-1]
            continue
        if isinstance(key, str) and key.isprintable():
            value += key


def prompt_choice(
    stdscr: curses.window,
    title: str,
    choices: list[str],
    current: str,
) -> str | None:
    if not choices:
        return None

    index = 0
    if current in choices:
        index = choices.index(current)

    curses.curs_set(0)
    while True:
        stdscr.erase()
        height, width = stdscr.getmaxyx()
        box_width = min(max(60, len(title) + 8), max(24, width - 4))
        box_height = max(10, min(height - 2, len(choices) + 5))
        top = max(1, (height - box_height) // 2)
        left = max(2, (width - box_width) // 2)
        draw_box(
            stdscr,
            top,
            left,
            box_height,
            box_width,
            title=title.upper(),
            attr=curses.color_pair(COLOR_POPUP) | curses.A_BOLD,
        )
        add_line(
            stdscr,
            top + 1,
            left + 2,
            "Setas/jk navegam | Enter confirma | Esc cancela",
            box_width - 4,
            curses.color_pair(COLOR_DIM),
        )
        visible_height = max(1, box_height - 4)
        offset = max(0, min(index - visible_height + 1, max(0, len(choices) - visible_height)))
        for row, choice in enumerate(choices[offset : offset + visible_height], start=top + 3):
            real_index = offset + (row - (top + 3))
            attr = (
                curses.color_pair(COLOR_SELECTED) | curses.A_BOLD
                if real_index == index
                else curses.A_NORMAL
            )
            prefix = ">" if real_index == index else " "
            add_line(
                stdscr,
                row,
                left + 2,
                short_text(f"{prefix} {choice}", box_width - 4),
                box_width - 4,
                attr,
            )
        stdscr.refresh()

        key = stdscr.get_wch()
        if key in ("\n", "\r"):
            return choices[index]
        if key == "\x1b":
            return None
        if key in ("j", curses.KEY_DOWN):
            index = min(index + 1, len(choices) - 1)
        elif key in ("k", curses.KEY_UP):
            index = max(index - 1, 0)
        elif key == curses.KEY_NPAGE:
            index = min(index + visible_height, len(choices) - 1)
        elif key == curses.KEY_PPAGE:
            index = max(index - visible_height, 0)


def render_header(stdscr: curses.window, state: DashboardState, width: int) -> int:
    total_streams = len(state.streams)
    online_streams = sum(1 for item in state.streams if item.status == "online")
    offline_streams = sum(1 for item in state.streams if item.status == "offline")
    checking_streams = sum(1 for item in state.streams if item.status == "checking")
    total_devices = len(state.devices)
    total_dvrs = sum(1 for item in state.devices if item.is_dvr)
    for row, line in enumerate(ASCII_BANNER):
        add_line(
            stdscr,
            row,
            2,
            short_text(line, max(1, width - 4)),
            width - 4,
            curses.color_pair(COLOR_HEADER) | curses.A_BOLD,
        )

    add_line(
        stdscr,
        len(ASCII_BANNER),
        2,
        "SPECTRE | RTSP threat surface dashboard for SSH sessions",
        width - 4,
        curses.color_pair(COLOR_DIM) | curses.A_BOLD,
    )

    card_row = len(ASCII_BANNER) + 2
    cards = [
        ("MODE", state.view_mode.upper()),
        ("STREAMS", str(total_streams)),
        ("ONLINE", str(online_streams)),
        ("OFFLINE", str(offline_streams)),
        ("DVRS", str(total_dvrs)),
    ]
    card_width = max(16, min(22, (width - 4) // max(1, len(cards))))
    for index, (label, value) in enumerate(cards):
        left = 2 + index * card_width
        if left + card_width > width - 1:
            break
        draw_box(stdscr, card_row, left, 4, card_width - 1, title=label, attr=curses.color_pair(COLOR_ACCENT))
        add_line(
            stdscr,
            card_row + 2,
            left + 2,
            short_text(value, card_width - 5),
            card_width - 5,
            curses.A_BOLD,
        )

    info_row = card_row + 5
    filter_line = (
        f"search={state.search or '*'} | country={state.country} | city={state.city} | "
        f"status={state.status} | dvr_only={'on' if state.dvr_only else 'off'} | sort={state.sort_mode}"
    )
    base_line = f"db={state.db_path} | reloaded={state.last_loaded_at}"
    add_line(stdscr, info_row, 2, short_text(base_line, width - 4), width - 4)
    add_line(
        stdscr,
        info_row + 1,
        2,
        short_text(filter_line, width - 4),
        width - 4,
        curses.color_pair(COLOR_DIM),
    )

    analytics_row = info_row + 2
    if state.analytics_available:
        online = int(state.analytics_overview.get("online") or 0)
        total = int(state.analytics_overview.get("total") or 0)
        avg_response_time = state.analytics_overview.get("avg_response_time_ms")
        avg_label = f"{int(avg_response_time)} ms" if avg_response_time is not None else "-"
        analytics_line = (
            f"analytics: {online}/{total} online | unique_ips="
            f"{int(state.analytics_overview.get('unique_ips') or 0)} | avg_latency={avg_label}"
        )
        add_line(
            stdscr,
            analytics_row,
            2,
            short_text(analytics_line, width - 4),
            width - 4,
            curses.color_pair(COLOR_SUCCESS),
        )
    else:
        add_line(
            stdscr,
            analytics_row,
            2,
            "analytics: analytics.db ausente ou indisponivel",
            width - 4,
            curses.color_pair(COLOR_WARNING),
        )
    return analytics_row + 2


def render_list(
    stdscr: curses.window,
    state: DashboardState,
    start_row: int,
    height: int,
    width: int,
    left: int = 0,
) -> None:
    records = state.active_records
    inner_height = max(3, height - 2)
    state.ensure_selection_visible(max(1, inner_height - 2))
    draw_box(
        stdscr,
        start_row,
        left,
        height,
        width,
        title="TARGET INDEX",
        attr=curses.color_pair(COLOR_ACCENT) | curses.A_BOLD,
    )

    if state.view_mode == "devices":
        columns = "IP               ST  LOCATION                 STREAMS   SPLIT"
    else:
        columns = "IP               ST  LOCATION                 CHANNEL"
    add_line(
        stdscr,
        start_row + 1,
        left + 2,
        short_text(columns, width - 4),
        width - 4,
        curses.A_UNDERLINE | curses.color_pair(COLOR_DIM),
    )

    visible_records = records[state.scroll_offset : state.scroll_offset + max(0, inner_height - 2)]
    for index, record in enumerate(visible_records, start=2):
        row = start_row + index
        real_index = state.scroll_offset + index - 2
        selected = real_index == state.selected_index
        attr = (
            curses.color_pair(COLOR_SELECTED) | curses.A_BOLD
            if selected
            else status_color(record.status)
        )
        status_abbr = record.status[:3].upper()
        location = short_text(f"{record.country}/{record.city}", 24)

        if isinstance(record, DeviceRecord):
            line = (
                f"{record.ip:<16} {status_abbr:<3} {location:<24} "
                f"{record.stream_count:>4}    {record.online_count:>2}/{record.offline_count:<2}"
            )
        else:
            channel = (
                record.channel_label
                if record.channel_label != "-"
                else record.path
            )
            line = (
                f"{record.ip:<16} {status_abbr:<3} {location:<24} "
                f"{short_text(channel, max(8, width - 50))}"
            )
        prefix = ">" if selected else " "
        add_line(
            stdscr,
            row,
            left + 2,
            short_text(f"{prefix} {line}", width - 4),
            width - 4,
            attr,
        )

    footer = f"{len(records)} item(ns) | cursor {min(state.selected_index + 1, max(1, len(records)))}/{max(1, len(records))}"
    add_line(
        stdscr,
        start_row + height - 1,
        left + 2,
        short_text(footer, width - 4),
        width - 4,
        curses.color_pair(COLOR_DIM),
    )


def detail_lines(state: DashboardState, record: StreamRecord | DeviceRecord | None) -> list[str]:
    if record is None:
        return ["Nenhum item para mostrar. Ajuste filtros ou recarregue a base."]

    if isinstance(record, DeviceRecord):
        lines = [
            f"Tipo: {'DVR/NVR' if record.is_dvr else 'Camera unica'}",
            f"IP: {record.ip}",
            f"Local: {record.country} / {record.city}",
            f"Status: {record.status}",
            f"Stability score: {state.get_stability_score(record) * 100:.1f}%",
            f"Latency score: {int(state.get_latency_score(record)) if state.get_latency_score(record) else '-'} ms",
            f"Streams: {record.stream_count}",
            f"Online/Offline/Checking: {record.online_count}/{record.offline_count}/{record.checking_count}",
            f"ASN/Org: {record.asn} / {record.org}",
            f"Last checked: {format_timestamp(record.last_checked_at)}",
            f"Last seen: {format_timestamp(record.last_seen_at)}",
            "Canais/paths:",
        ]
        for channel in record.channels[:12]:
            lines.append(f"  - {channel}")
        if len(record.channels) > 12:
            lines.append(f"  ... +{len(record.channels) - 12} restante(s)")
        lines.append("RTSPs:")
        for url in record.urls[:8]:
            lines.append(f"  - {url}")
        if len(record.urls) > 8:
            lines.append(f"  ... +{len(record.urls) - 8} restante(s)")
        lines.extend(state.get_record_history_lines(record))
        return lines

    lines = [
        f"Tipo: {'Stream de DVR/NVR' if record.is_dvr else 'Stream unico'}",
        f"IP: {record.ip}",
        f"Local: {record.country} / {record.city}",
        f"Status: {record.status}",
        f"Stability score: {state.get_stability_score(record) * 100:.1f}%",
        f"Latency score: {int(state.get_latency_score(record)) if state.get_latency_score(record) else '-'} ms",
        f"Canal: {record.channel_label}",
        f"Path: {record.path}",
        f"Group ID: {record.group_id}",
        f"Group size: {record.group_size}",
        f"ASN/Org: {record.asn} / {record.org}",
        f"Response time: {record.response_time_ms if record.response_time_ms is not None else '-'} ms",
        f"Updated at: {format_timestamp(record.updated_at)}",
        f"Last checked: {format_timestamp(record.last_checked_at)}",
        f"Last seen: {format_timestamp(record.last_seen_at)}",
        "RTSP:",
        f"  {record.url}",
    ]
    lines.extend(state.get_record_history_lines(record))
    return lines


def render_details(
    stdscr: curses.window,
    state: DashboardState,
    record: StreamRecord | DeviceRecord | None,
    start_row: int,
    height: int,
    width: int,
    left: int = 0,
) -> None:
    draw_box(
        stdscr,
        start_row,
        left,
        height,
        width,
        title="SIGNAL DETAILS",
        attr=curses.color_pair(COLOR_ACCENT) | curses.A_BOLD,
    )
    current_row = start_row + 1
    max_row = start_row + height - 2
    for raw_line in detail_lines(state, record):
        wrapped = textwrap.wrap(raw_line, width=max(20, width - 4)) or [""]
        for line in wrapped:
            if current_row > max_row:
                return
            color = curses.A_NORMAL
            lower = line.lower()
            if "online" in lower:
                color = curses.color_pair(COLOR_SUCCESS)
            elif "offline" in lower:
                color = curses.color_pair(COLOR_DANGER)
            elif "checking" in lower:
                color = curses.color_pair(COLOR_WARNING)
            elif line.startswith("RTSP") or line.startswith("Canais") or line.startswith("Tipo"):
                color = curses.A_BOLD | curses.color_pair(COLOR_HEADER)
            add_line(stdscr, current_row, left + 2, line, width - 4, color)
            current_row += 1


def render_help(stdscr: curses.window, start_row: int, width: int, message: str) -> None:
    help_line = "TAB mode  / search  c country  y city  s status  o sort  d dvr  r rtsp  p powershell  u reload  q quit"
    add_line(
        stdscr,
        start_row,
        0,
        short_text(help_line, width - 1),
        width - 1,
        curses.color_pair(COLOR_HEADER) | curses.A_BOLD,
    )
    add_line(
        stdscr,
        start_row + 1,
        0,
        short_text(message or "Ready.", width - 1),
        width - 1,
        curses.color_pair(COLOR_DIM) if not message else curses.A_BOLD,
    )


def show_popup(
    stdscr: curses.window,
    title: str,
    lines: list[str],
    copy_text: str | None = None,
) -> str:
    wrapped_lines: list[str] = []
    offset = 0
    while True:
        stdscr.erase()
        height, width = stdscr.getmaxyx()
        popup_width = min(max(72, len(title) + 8), max(24, width - 4))
        popup_height = max(10, height - 2)
        top = max(1, (height - popup_height) // 2)
        left = max(2, (width - popup_width) // 2)
        draw_box(
            stdscr,
            top,
            left,
            popup_height,
            popup_width,
            title=title.upper(),
            attr=curses.color_pair(COLOR_POPUP) | curses.A_BOLD,
        )
        add_line(
            stdscr,
            top + 1,
            left + 2,
            (
                "Esc/q fecha | j/k/PgUp/PgDn rola | c texto limpo | v clipboard"
                if copy_text
                else "Esc/q fecha | j/k ou PgUp/PgDn rola"
            ),
            popup_width - 4,
            curses.color_pair(COLOR_DIM),
        )
        wrapped_lines = []
        for raw_line in lines:
            wrapped_lines.extend(
                textwrap.wrap(
                    raw_line,
                    width=max(20, popup_width - 4),
                    replace_whitespace=False,
                    drop_whitespace=False,
                )
                or [""]
            )
        visible_height = max(1, popup_height - 4)
        max_offset = max(0, len(wrapped_lines) - visible_height)
        offset = max(0, min(offset, max_offset))
        for row, line in enumerate(
            wrapped_lines[offset : offset + visible_height],
            start=top + 3,
        ):
            add_line(stdscr, row, left + 2, line, popup_width - 4)
        stdscr.refresh()
        key = stdscr.get_wch()
        if key in ("\x1b", "q", "\n", "\r"):
            return "close"
        if copy_text and key == "c":
            return "plain"
        if copy_text and key == "v":
            copied = copy_text_to_clipboard(copy_text)
            if copied:
                return "copied"
            return "copy_failed"
        if key in ("j", curses.KEY_DOWN):
            offset = min(offset + 1, max_offset)
        elif key in ("k", curses.KEY_UP):
            offset = max(offset - 1, 0)
        elif key == curses.KEY_NPAGE:
            offset = min(offset + visible_height, max_offset)
        elif key == curses.KEY_PPAGE:
            offset = max(offset - visible_height, 0)


def selected_record(state: DashboardState) -> StreamRecord | DeviceRecord | None:
    records = state.active_records
    if not records:
        return None
    index = max(0, min(state.selected_index, len(records) - 1))
    return records[index]


def main_loop(stdscr: curses.window, state: DashboardState) -> None:
    init_theme()
    curses.curs_set(0)
    stdscr.keypad(True)

    while True:
        stdscr.erase()
        height, width = stdscr.getmaxyx()
        if height < 24 or width < 96:
            add_line(
                stdscr,
                0,
                0,
                "Terminal muito pequeno. Use pelo menos 96x24 para a experiencia completa.",
                width - 1,
                curses.color_pair(COLOR_WARNING) | curses.A_BOLD,
            )
            stdscr.refresh()
            key = stdscr.get_wch()
            if key in ("q", "\x1b"):
                return
            continue

        header_rows = render_header(stdscr, state, width)
        record = selected_record(state)
        content_top = header_rows
        content_height = max(10, height - content_top - 3)

        if width >= 150:
            list_width = max(58, width // 2 - 2)
            detail_width = width - list_width - 3
            render_list(stdscr, state, content_top, content_height, list_width, 0)
            render_details(
                stdscr,
                state,
                record,
                content_top,
                content_height,
                detail_width,
                list_width + 2,
            )
        else:
            list_height = max(8, content_height // 2)
            detail_start = content_top + list_height
            detail_height = max(8, content_height - list_height)
            render_list(stdscr, state, content_top, list_height, width)
            render_details(stdscr, state, record, detail_start, detail_height, width)

        render_help(stdscr, height - 2, width, state.message)
        stdscr.refresh()

        key = stdscr.get_wch()
        state.message = ""

        if key in ("q", "\x1b"):
            return
        if key in ("j", curses.KEY_DOWN):
            state.move_selection(1)
        elif key in ("k", curses.KEY_UP):
            state.move_selection(-1)
        elif key == curses.KEY_NPAGE:
            state.move_selection(15)
        elif key == curses.KEY_PPAGE:
            state.move_selection(-15)
        elif key == "\t":
            state.toggle_view()
            state.message = f"Visao alterada para {state.view_mode}"
        elif key == "/":
            value = prompt_input(stdscr, "Busca", state.search)
            if value is not None:
                state.search = value
                state.selected_index = 0
                state.scroll_offset = 0
                state.message = "Busca atualizada"
        elif key == "c":
            choices = ["all"] + state.get_available_countries()
            value = prompt_choice(stdscr, "Selecione o pais", choices, state.country)
            if value is not None:
                state.country = value
                if state.city != "all" and state.city not in state.get_available_cities():
                    state.city = "all"
                state.selected_index = 0
                state.scroll_offset = 0
                state.message = f"Pais = {state.country}"
        elif key == "y":
            choices = ["all"] + state.get_available_cities()
            value = prompt_choice(stdscr, "Selecione a cidade", choices, state.city)
            if value is not None:
                state.city = value
                state.selected_index = 0
                state.scroll_offset = 0
                state.message = f"Cidade = {state.city}"
        elif key == "s":
            state.toggle_status()
            state.selected_index = 0
            state.scroll_offset = 0
            state.message = f"Status = {state.status}"
        elif key == "o":
            state.toggle_sort_mode()
            state.message = f"Ordenacao = {state.sort_mode}"
        elif key == "d":
            state.dvr_only = not state.dvr_only
            state.selected_index = 0
            state.scroll_offset = 0
            state.message = f"dvr_only = {'on' if state.dvr_only else 'off'}"
        elif key == "u":
            try:
                state.reload()
            except Exception as exc:
                state.message = f"Falha ao recarregar: {exc}"
        elif key == "r":
            record = selected_record(state)
            if record is None:
                state.message = "Nenhum item selecionado"
                continue
            urls = record.urls if isinstance(record, DeviceRecord) else [record.url]
            show_popup(stdscr, "RTSPs selecionados", urls)
        elif key == "p":
            record = selected_record(state)
            if record is None:
                state.message = "Nenhum item selecionado"
                continue
            resolved_record, entries = state.resolve_selected_stream_entries(record)
            if resolved_record is None or not entries:
                state.message = "Nenhuma stream disponivel para gerar o PowerShell"
                continue
            try:
                lines = build_powershell_script(resolved_record)
            except Exception as exc:
                state.message = f"Falha ao gerar PowerShell: {exc}"
                continue
            popup_result = show_popup(
                stdscr,
                "PowerShell para copiar",
                lines,
                copy_text="\n".join(lines),
            )
            if popup_result == "copied":
                state.message = (
                    f"Script PowerShell enviado ao clipboard do terminal ({len(entries)} link(s))"
                )
            elif popup_result == "plain":
                show_plain_text_for_copy(lines)
                state.message = (
                    "PowerShell exibido em texto puro para copiar e colar no Windows"
                )
            elif popup_result == "copy_failed":
                state.message = (
                    "Clipboard do terminal indisponivel; use c para abrir o texto limpo"
                )
            else:
                state.message = (
                    f"PowerShell exibido para copiar ({len(entries)} link(s) em janelas separadas)"
                )


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Dashboard CLI/TUI para o projeto RTSP, pensado para SSH."
    )
    parser.add_argument(
        "--db",
        type=Path,
        default=DEFAULT_DB_PATH,
        help=f"Caminho do database.json (padrao: {DEFAULT_DB_PATH})",
    )
    return parser.parse_args()


def run() -> int:
    args = parse_args()
    db_path = args.db.expanduser().resolve()
    if not db_path.exists():
        raise SystemExit(f"database.json nao encontrado em {db_path}")

    state = DashboardState(db_path)
    curses.wrapper(main_loop, state)
    return 0


if __name__ == "__main__":
    raise SystemExit(run())
