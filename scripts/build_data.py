#!/usr/bin/env python3
"""Build the compact stop index from City of Toronto GTFS.

Bus and streetcar rows come from the Surface GTFS that matches BusTime, so
live predictions can join on that feed's stop_id (the public pole number is
stop_code). Subway platforms come from the merged TTC GTFS (route_type 1).
Their ids are prefixed with "s" so they do not collide with surface ids or
with the Line 1 shuttle bus. Route type 4 (operator shuttles) is left out.

Outputs:
  data/version.json
  data/stops.json
  data/trips.bin
  data/cells/<geohash6>.json
"""

from __future__ import annotations

import csv
import json
import sys
import urllib.error
import urllib.request
import zipfile
from array import array
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / ".cache"
DATA = ROOT / "data"
CKAN = "https://ckan0.cf.opendata.inter.prod-toronto.ca/api/3/action/package_show?id="
SURFACE_PACKAGE = CKAN + "surface-routes-and-schedules-for-bustime"
MERGED_PACKAGE = CKAN + "merged-gtfs-ttc-routes-and-schedules"
UA = "busroute-toronto/1.0 (+https://github.com/eddison-poon/busroute)"
GEOHASH_PRECISION = 6
BASE32 = "0123456789bcdefghjkmnpqrstuvwxyz"
ATTRIBUTION = "Contains information licensed under the Open Government Licence - Toronto"


def nice(text: str) -> str:
    collapsed = " ".join(text.split())
    letters = [ch for ch in collapsed if ch.isalpha()]
    if letters and all(ch.isupper() for ch in letters):
        return collapsed.title()
    return collapsed


def kind_for(route_id: str, route_type: str) -> str:
    if route_type == "1":
        return "subway"
    try:
        number = int(route_id)
    except ValueError:
        number = -1
    if 300 <= number <= 399:
        return "night"
    if 900 <= number <= 999:
        return "express"
    if route_type == "0" or 500 <= number <= 599:
        return "streetcar"
    if 400 <= number <= 499:
        return "community"
    return "bus"


def geohash(lat: float, lon: float, precision: int = GEOHASH_PRECISION) -> str:
    lat_range = [-90.0, 90.0]
    lon_range = [-180.0, 180.0]
    bits = (16, 8, 4, 2, 1)
    even = True
    bit = 0
    ch = 0
    out = []
    while len(out) < precision:
        if even:
            mid = (lon_range[0] + lon_range[1]) / 2
            if lon >= mid:
                ch |= bits[bit]
                lon_range[0] = mid
            else:
                lon_range[1] = mid
        else:
            mid = (lat_range[0] + lat_range[1]) / 2
            if lat >= mid:
                ch |= bits[bit]
                lat_range[0] = mid
            else:
                lat_range[1] = mid
        even = not even
        if bit < 4:
            bit += 1
        else:
            out.append(BASE32[ch])
            bit = 0
            ch = 0
    return "".join(out)


def discover_zip_url(package_url: str) -> str:
    request = urllib.request.Request(package_url, headers={"User-Agent": UA})
    with urllib.request.urlopen(request, timeout=60) as response:
        payload = json.load(response)
    resources = payload["result"]["resources"]
    zips = [
        item
        for item in resources
        if str(item.get("format", "")).upper() == "ZIP"
        or str(item.get("url", "")).lower().endswith(".zip")
    ]
    if not zips:
        raise SystemExit(f"No ZIP resource for {package_url}")
    zips.sort(key=lambda item: (0 if "surface" in item.get("url", "").lower() else 1, item.get("name") or ""))
    return zips[0]["url"]


def id_key(value: str) -> tuple:
    text = str(value)
    if text.startswith("s") and text[1:].isdigit():
        return (1, int(text[1:]))
    if text.isdigit():
        return (0, int(text))
    return (2, text)


def download(url: str, dest: Path, label: str) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    etag_path = dest.with_suffix(dest.suffix + ".etag")
    headers = {"User-Agent": UA}
    if dest.exists() and etag_path.exists():
        headers["If-None-Match"] = etag_path.read_text(encoding="utf-8").strip()
    request = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=180) as response:
            dest.write_bytes(response.read())
            etag = response.headers.get("ETag")
            if etag:
                etag_path.write_text(etag, encoding="utf-8")
            print(f"downloaded {label}: {dest.stat().st_size} bytes")
    except urllib.error.HTTPError as error:
        if error.code == 304 and dest.exists():
            print(f"using cached {label}")
            return
        raise


def to_minutes(value: str) -> int | None:
    if not value:
        return None
    parts = value.split(":")
    if len(parts) < 2:
        return None
    try:
        return int(parts[0]) * 60 + int(parts[1])
    except ValueError:
        return None


def encode_minutes(values: list[int]) -> str:
    parts = [str(values[0])]
    previous = values[0]
    for minute in values[1:]:
        parts.append(str(minute - previous))
        previous = minute
    return ",".join(parts)


def atomic_write(path: Path, payload: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_bytes(payload)
    temporary.replace(path)


def dumps(obj: object) -> bytes:
    return (json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")


def read_services(gtfs_dir: Path, prefix: str = "") -> tuple[list[dict], dict]:
    services = []
    calendar = gtfs_dir / "calendar.txt"
    with calendar.open(newline="", encoding="utf-8") as handle:
        for row in csv.DictReader(handle):
            services.append(
                {
                    "id": prefix + row["service_id"],
                    "days": [
                        int(row["monday"]),
                        int(row["tuesday"]),
                        int(row["wednesday"]),
                        int(row["thursday"]),
                        int(row["friday"]),
                        int(row["saturday"]),
                        int(row["sunday"]),
                    ],
                    "start": row["start_date"],
                    "end": row["end_date"],
                }
            )
    exceptions: dict[str, dict[str, list[str]]] = {}
    dates_path = gtfs_dir / "calendar_dates.txt"
    if dates_path.exists() and dates_path.stat().st_size > 0:
        with dates_path.open(newline="", encoding="utf-8") as handle:
            for row in csv.DictReader(handle):
                if not row.get("date"):
                    continue
                bucket = exceptions.setdefault(row["date"], {"add": [], "remove": []})
                service_id = prefix + row["service_id"]
                if row["exception_type"] == "1":
                    bucket["add"].append(service_id)
                elif row["exception_type"] == "2":
                    bucket["remove"].append(service_id)
    return services, exceptions


def read_feed_info(gtfs_dir: Path) -> dict:
    with (gtfs_dir / "feed_info.txt").open(newline="", encoding="utf-8") as handle:
        return next(csv.DictReader(handle))


def load_subway(surface_trip_ids: set[int]) -> dict:
    """Platforms and trips for route_type 1 from the merged TTC GTFS."""
    url = discover_zip_url(MERGED_PACKAGE)
    print("subway source", url)
    zip_path = CACHE / "completegtfs.zip"
    download(url, zip_path, "merged GTFS")
    gtfs_dir = CACHE / "gtfs-merged"
    if gtfs_dir.exists():
        # extractall overwrites; drop stale files from a previous feed shape
        import shutil

        shutil.rmtree(gtfs_dir)
    gtfs_dir.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(zip_path) as archive:
        archive.extractall(gtfs_dir)

    routes: dict[str, dict[str, object]] = {}
    with (gtfs_dir / "routes.txt").open(newline="", encoding="utf-8") as handle:
        for row in csv.DictReader(handle):
            if row["route_type"] != "1":
                continue
            short = row["route_short_name"] or row["route_id"]
            routes["s" + row["route_id"]] = {
                "l": nice(row["route_long_name"]),
                "k": "subway",
                "t": 1,
                "n": short,
            }
    print(f"subway routes {len(routes)}")

    stops: dict[str, dict[str, object]] = {}
    with (gtfs_dir / "stops.txt").open(newline="", encoding="utf-8") as handle:
        for row in csv.DictReader(handle):
            if not row["stop_lat"] or not row["stop_lon"]:
                continue
            location_type = row.get("location_type") or "0"
            if location_type not in {"", "0"}:
                continue
            lat = round(float(row["stop_lat"]), 6)
            lon = round(float(row["stop_lon"]), 6)
            stop_id = "s" + row["stop_id"]
            stops[stop_id] = {
                "i": stop_id,
                "c": row.get("stop_code") or row["stop_id"],
                "n": nice(row["stop_name"]),
                "a": lat,
                "o": lon,
                "g": geohash(lat, lon),
                "w": 1 if row.get("wheelchair_boarding") == "1" else 0,
                "raw": row["stop_id"],
            }

    services, exceptions = read_services(gtfs_dir, prefix="s")
    raw_routes = {key[1:]: value for key, value in routes.items()}
    trip_rows: list[tuple[int, str, str, int, str]] = []
    collided = 0
    with (gtfs_dir / "trips.txt").open(newline="", encoding="utf-8") as handle:
        for row in csv.DictReader(handle):
            if row["route_id"] not in raw_routes:
                continue
            trip_id = row["trip_id"]
            if not trip_id.isdigit():
                continue
            numeric = int(trip_id)
            if numeric in surface_trip_ids:
                collided += 1
            headsign = nice(row.get("trip_headsign") or raw_routes[row["route_id"]]["l"])
            direction = int(row["direction_id"] or "0")
            trip_rows.append((numeric, "s" + row["route_id"], "s" + row["service_id"], direction, headsign))
    print(f"subway trips {len(trip_rows)} id collisions with surface {collided}")
    feed = read_feed_info(gtfs_dir)
    return {
        "dir": gtfs_dir,
        "routes": routes,
        "stops": stops,
        "services": services,
        "exceptions": exceptions,
        "trip_rows": trip_rows,
        "feed": feed,
    }


def consume_stop_times(path: Path, trips: dict, stops: dict, flat: dict, stop_prefix: str = "") -> tuple[int, int]:
    used = 0
    missing = 0
    with path.open(newline="", encoding="utf-8") as handle:
        for index, row in enumerate(csv.DictReader(handle), start=1):
            if index % 500000 == 0:
                print(f"  stop_times {path.parent.name} {index}", flush=True)
            trip = trips.get(int(row["trip_id"])) if row["trip_id"].isdigit() else None
            if trip is None:
                missing += 1
                continue
            if row.get("pickup_type") == "1" and row.get("drop_off_type") == "1":
                continue
            minute = to_minutes(row.get("departure_time") or "")
            if minute is None:
                minute = to_minutes(row.get("arrival_time") or "")
            if minute is None or minute < 0 or minute > 65535:
                continue
            stop_id = stop_prefix + row["stop_id"]
            if stop_id not in stops:
                continue
            route_id, service_id, direction, head = trip
            key = (stop_id, route_id, direction, head, service_id)
            bucket = flat.get(key)
            if bucket is None:
                bucket = array("H")
                flat[key] = bucket
            bucket.append(minute)
            used += 1
    return used, missing


def main() -> None:
    url = discover_zip_url(SURFACE_PACKAGE)
    print("surface source", url)
    zip_path = CACHE / "surfacegtfs.zip"
    download(url, zip_path, "surface GTFS")
    gtfs_dir = CACHE / "gtfs"
    gtfs_dir.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(zip_path) as archive:
        archive.extractall(gtfs_dir)

    routes: dict[str, dict[str, object]] = {}
    with (gtfs_dir / "routes.txt").open(newline="", encoding="utf-8") as handle:
        for row in csv.DictReader(handle):
            route_type = row["route_type"]
            if route_type not in {"0", "3"}:
                continue
            route_id = row["route_id"]
            routes[route_id] = {
                "l": nice(row["route_long_name"]),
                "k": kind_for(route_id, route_type),
                "t": int(route_type),
                "n": row["route_short_name"] or route_id,
            }
    print(f"routes kept {len(routes)}")

    stops: dict[str, dict[str, object]] = {}
    with (gtfs_dir / "stops.txt").open(newline="", encoding="utf-8") as handle:
        for row in csv.DictReader(handle):
            if not row["stop_lat"] or not row["stop_lon"]:
                continue
            location_type = row.get("location_type") or "0"
            if location_type not in {"", "0"}:
                continue
            lat = round(float(row["stop_lat"]), 6)
            lon = round(float(row["stop_lon"]), 6)
            stops[row["stop_id"]] = {
                "i": row["stop_id"],
                "c": row.get("stop_code") or row["stop_id"],
                "n": nice(row["stop_name"]),
                "a": lat,
                "o": lon,
                "g": geohash(lat, lon),
                "w": 1 if row.get("wheelchair_boarding") == "1" else 0,
            }
    print(f"stops read {len(stops)}")

    services, exceptions = read_services(gtfs_dir)
    trip_rows: list[tuple[int, str, str, int, str]] = []
    with (gtfs_dir / "trips.txt").open(newline="", encoding="utf-8") as handle:
        for row in csv.DictReader(handle):
            route_id = row["route_id"]
            if route_id not in routes:
                continue
            trip_id = row["trip_id"]
            if not trip_id.isdigit():
                raise SystemExit(f"non-numeric trip_id {trip_id}")
            headsign = nice(row.get("trip_headsign") or routes[route_id]["l"])
            direction = int(row["direction_id"] or "0")
            trip_rows.append((int(trip_id), route_id, row["service_id"], direction, headsign))
    surface_trip_ids = {row[0] for row in trip_rows}
    subway = load_subway(surface_trip_ids)
    routes.update(subway["routes"])
    stops.update(subway["stops"])
    services.extend(subway["services"])
    for date, change in subway["exceptions"].items():
        bucket = exceptions.setdefault(date, {"add": [], "remove": []})
        bucket["add"].extend(change.get("add") or [])
        bucket["remove"].extend(change.get("remove") or [])
    trip_rows.extend(subway["trip_rows"])

    heads = sorted({row[4] for row in trip_rows})
    if len(heads) > 65535:
        raise SystemExit("too many headsigns for the trip index")
    head_index = {head: index for index, head in enumerate(heads)}
    surface_trips: dict[int, tuple[str, str, int, int]] = {}
    subway_trips: dict[int, tuple[str, str, int, int]] = {}
    bin_trips: dict[int, int] = {}
    for trip_id, route_id, service_id, direction, headsign in trip_rows:
        head = head_index[headsign]
        record = (route_id, service_id, direction, head)
        if str(route_id).startswith("s"):
            subway_trips[trip_id] = record
            stored = trip_id if trip_id not in surface_trip_ids else trip_id + 2_000_000_000
            if stored <= 0xFFFFFFFF:
                bin_trips[stored] = head
        else:
            surface_trips[trip_id] = record
            bin_trips[trip_id] = head
    print(f"surface trips {len(surface_trips)} subway trips {len(subway_trips)} headsigns {len(heads)}")

    flat: dict[tuple[str, str, int, int, str], array] = {}
    used, missing = consume_stop_times(gtfs_dir / "stop_times.txt", surface_trips, stops, flat)
    print(f"surface stop events {used} other rows {missing}")
    sub_used, sub_missing = consume_stop_times(
        subway["dir"] / "stop_times.txt", subway_trips, stops, flat, stop_prefix="s"
    )
    print(f"subway stop events {sub_used} other rows {sub_missing}")

    nested: dict[str, dict[tuple[str, int, int], dict[str, list[int]]]] = {}
    route_sets: dict[str, set[tuple[str, int, int]]] = defaultdict(set)
    for (stop_id, route_id, direction, head, service_id), minutes in flat.items():
        unique = sorted(set(minutes))
        pattern = nested.setdefault(stop_id, {}).setdefault((route_id, direction, head), {})
        pattern[service_id] = unique
        route_sets[stop_id].add((route_id, direction, head))
    flat.clear()

    cells: dict[str, dict[str, list]] = {}
    emitted_stops = []
    for stop_id in sorted(nested, key=id_key):
        stop = stops[stop_id]
        patterns = []
        route_rows = []
        for (route_id, direction, head) in sorted(
            route_sets[stop_id], key=lambda item: (id_key(item[0]), item[1], item[2])
        ):
            by_service = nested[stop_id][(route_id, direction, head)]
            encoded = [
                [service_id, encode_minutes(by_service[service_id])]
                for service_id in sorted(by_service, key=lambda item: (len(item), item))
            ]
            patterns.append([route_id, direction, head, encoded])
            route_rows.append([route_id, direction, head])
        record = {
            "i": stop["i"],
            "c": stop["c"],
            "n": stop["n"],
            "a": stop["a"],
            "o": stop["o"],
            "g": stop["g"],
            "r": route_rows,
        }
        if stop["w"]:
            record["w"] = 1
        emitted_stops.append(record)
        cells.setdefault(stop["g"], {})[stop_id] = patterns
    print(f"stops emitted {len(emitted_stops)} cells {len(cells)}")

    feed = read_feed_info(gtfs_dir)
    subway_feed = subway["feed"]
    built = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    version = f"{feed.get('feed_version') or 'surface'}+{subway_feed.get('feed_version') or 'subway'}"
    starts = [item for item in (feed.get("feed_start_date"), subway_feed.get("feed_start_date")) if item]
    ends = [item for item in (feed.get("feed_end_date"), subway_feed.get("feed_end_date")) if item]
    bundle = {
        "v": version,
        "start": min(starts) if starts else "",
        "end": max(ends) if ends else "",
        "built": built,
        "attribution": ATTRIBUTION,
        "services": services,
        "exceptions": exceptions,
        "heads": heads,
        "routes": dict(sorted(routes.items(), key=lambda item: id_key(item[0]))),
        "stops": emitted_stops,
    }

    cells_dir = DATA / "cells"
    cells_dir.mkdir(parents=True, exist_ok=True)
    for stale in cells_dir.glob("*.json"):
        stale.unlink()
    largest = 0
    total = 0
    for cell_id, payload in cells.items():
        raw = dumps(payload)
        total += len(raw)
        largest = max(largest, len(raw))
        atomic_write(cells_dir / f"{cell_id}.json", raw)
    atomic_write(DATA / "stops.json", dumps(bundle))
    atomic_write(
        DATA / "version.json",
        dumps({"v": version, "start": bundle["start"], "end": bundle["end"], "built": built}),
    )

    import struct

    trip_bytes = bytearray(b"TRP1")
    ordered = sorted(bin_trips.items())
    trip_bytes += struct.pack("<I", len(ordered))
    for trip_id, head in ordered:
        trip_bytes += struct.pack("<IH", trip_id, head)
    atomic_write(DATA / "trips.bin", bytes(trip_bytes))
    print(
        f"wrote stops.json { (DATA / 'stops.json').stat().st_size } bytes, "
        f"cells {total} bytes, largest {largest}, trips.bin {len(trip_bytes)}"
    )
    report_demo(bundle, cells)


def report_demo(bundle: dict, cells: dict) -> None:
    import math

    lat0, lon0 = 43.66179, -79.37667

    def distance(stop: dict) -> float:
        return math.hypot(
            (stop["a"] - lat0) * 111_320,
            (stop["o"] - lon0) * 111_320 * math.cos(math.radians(lat0)),
        )

    nearest = sorted(bundle["stops"], key=distance)[:8]
    print("demo pin 308 Jarvis Street")
    for stop in nearest:
        modes = sorted({bundle["routes"][row[0]]["k"] for row in stop["r"]})
        print(f"  {distance(stop):6.0f}m {stop['c']} {stop['n']} {modes}")
    subway_near = [stop for stop in bundle["stops"] if any(str(row[0]).startswith("s") for row in stop["r"])]
    subway_near.sort(key=distance)
    print("nearest subway")
    for stop in subway_near[:4]:
        print(f"  {distance(stop):6.0f}m {stop['c']} {stop['n']}")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(130)
