"""Offline HA and standalone adapters for the shared raw reports in recording-parity.mjs."""
from __future__ import annotations

import asyncio
from contextlib import nullcontext
from datetime import timedelta
import json
import logging
from pathlib import Path
import secrets
import sys
import tempfile
import time
from types import SimpleNamespace
from unittest.mock import patch
from zoneinfo import ZoneInfo


def offline(event, _args):
    if event in {"socket.connect", "socket.bind", "socket.getaddrinfo"}:
        raise AssertionError(f"Unexpected network operation: {event}")


sys.addaudithook(offline)
root = Path(sys.argv[1]).resolve()
sys.path[:0] = [str(root / part) for part in (".", "poller", "tests")]

from server.leap import api, app_history, const
from server.leap.app_models import AppError
from server.leap.charging import ChargeRecorder
from server.leap.sync_archive import SyncArchive
from server.leap.trips import TripRecorder, _MemoryStore
from server.runtime import Runtime
from server.storage import Config
from test_sync_collection import bind_group_helpers
from test_t03_compat import coordinator_runtime

# The reconstructed-mileage fixture deliberately emits the recorder's warning.
logging.getLogger("server.leap.trips").setLevel(logging.ERROR)


async def home_assistant(vehicle, archive, capacity, interval):
    # These backend test adapters extract the production coordinator methods,
    # leaving the HA scheduler and network client out of the test process.
    c = coordinator_runtime(SimpleNamespace(session=None))
    bind_group_helpers(c)
    c._refresh_car_data.__globals__.update(
        PHOTO_RETRY_WINDOW_SECONDS=const.PHOTO_RETRY_WINDOW_SECONDS,
        CONF_SHORT_STOP_SECONDS=const.CONF_SHORT_STOP_SECONDS,
        DEFAULT_SHORT_STOP_SECONDS=const.DEFAULT_SHORT_STOP_SECONDS,
    )
    c.vin, c.reev, c._trips_usage_at = vehicle, False, 0
    c.entry = SimpleNamespace(entry_id="offline", options={})
    c.async_update_listeners = lambda: None
    c.update_interval = timedelta(seconds=interval)
    c.sync_archive = archive
    c.sync_vehicle_id = archive.run("ensure_vehicle", vehicle)
    c.trips = TripRecorder(c.hass, vehicle, capacity, lambda: interval, store=_MemoryStore(),
                           shard_store_factory=lambda _month: _MemoryStore())
    c.charges = ChargeRecorder(None, vehicle, capacity, store=_MemoryStore(), timezone=ZoneInfo("Asia/Shanghai"))
    await c.trips.async_load()
    await c.charges.async_load()
    c._poll = getattr(c.trips, "transition_lock", None)
    return c


def ledger(c, base, now, manual):
    def at(value):
        return round(value - base, 3) if value else None

    def energy(value):
        return round(value, 6) if value is not None else None

    trips = [{"start": at(t.started_at), "end": at(t.ended_at), "km": t.distance_km,
              "soc": [t.start_soc, t.end_soc], "kwh": energy(t.energy_kwh),
              "manual": t.manually_ended, "reconstructed": t.reconstructed} for t in c.trips.trips]
    charges = []
    for session in c.charges.sessions:
        row = c.charges.session_record(session, now=now)
        charges.append({"start": at(row["started_at"]), "end": at(row["ended_at"]),
                        "soc": [row["soc_start"], row["soc_end"]], "kwh": energy(row["kwh"]),
                        "samples": len(row["power_samples"])})
    return {"active": at(c.trips.active.started_at) if c.trips.active else None,
            "trips": trips, "charging": at(c.charges.active["started_at"]) if c.charges.active else None,
            "charges": charges, "manualResult": manual}


async def replay(c, events, base, standalone):
    result, ids = [], {}
    for event in events:
        now = (base + event["received"]) / 1000
        manual = None
        with patch.object(time, "time", return_value=now):
            if "payload" in event:
                state = api.parse_car_state(event["payload"])
                assert state.vin == c.vin and state.raw
                if standalone:
                    async with c._poll:
                        # Mirror the collector's transition to the short-stop
                        # cadence before the recorder reads its confirmation window.
                        was_driving = c._driving()
                        c.state = state
                        c._adapt(was_driving)
                        await c.capture(state, now, location=True)
                else:
                    c.client.get_car_state = lambda _vin: state
                    await c._refresh_car_data()
            elif "manual" in event:
                tid = ids.get(event["manual"], "unrelated-trip")
                # The same paired-phone handler is used by HA and the service.
                async with c._poll or nullcontext():
                    try:
                        response = await app_history._trips("trips/end", c, {"trip_id": tid}, True, False)
                        manual = response["ended"]
                    except AppError as error:
                        if error.code != "conflict":
                            raise
                        manual = False
            elif not standalone and hasattr(c, "_async_expire_trip"):
                # HA's 15-second watcher runs without a new poll. Standalone
                # checks the gap when the next frame arrives.
                async with c._poll:
                    await c._async_expire_trip(now)
        if active := c.trips.active:
            ids[round(active.started_at * 1000 - base)] = active.id
        result.append(ledger(c, base / 1000, now, manual))

    archive, vid = c.sync_archive, c.sync_vehicle_id
    assert archive.ready
    archived = archive.run("records_page", vid)["records"]
    groups = {(r["kind"], r["record_id"]): r for r in archived}
    def receipts(kind, rid):
        if (kind, rid) not in groups:
            return None
        page = archive.run("observations", vid, None, 100, rid, kind)
        assert not page["has_more"] and len(page["points"]) == groups[kind, rid]["observation_count"]
        return [(row["received_at_ms"] - base) / 1000 for row in page["points"]]

    tracks = [t.point_count for t in c.trips.trips]
    members = [receipts("trip", t.id) for t in c.trips.trips]
    phases = [groups.get(("trip", t.id), {}).get("phase") for t in c.trips.trips]
    charge_members = [receipts("charge", s["id"]) for s in c.charges.sessions]
    charge_phases = [groups.get(("charge", s["id"]), {}).get("phase") for s in c.charges.sessions]
    return {"steps": result, "tracks": tracks, "members": members, "phases": phases,
            "chargeMembers": charge_members, "chargePhases": charge_phases,
            "raw": len(archive.run("observations", vid)["points"]),
            "groups": len(groups)}


async def run(fixtures):
    output = {}
    interval = fixtures["interval"]
    for name, events in fixtures["cases"].items():
        with tempfile.TemporaryDirectory(prefix="recording-parity-") as tmp:
            folder = Path(tmp)
            cfg = Config(folder / "commute", secrets.token_bytes(32), secrets.token_urlsafe(32),
                         simulation=True, scenario="commute", driving_seconds=interval)
            service = Runtime(cfg)
            archive = SyncArchive(folder / "ha.sqlite", ha_compat=True)
            try:
                await service.start(polling=False)
                car = next(iter(service.vehicles.values()))
                assert car.vin == fixtures["vin"] and car.trips.capacity_kwh == fixtures["capacity"]
                assert not car.trips.trips and not car.charges.sessions
                archive.run("open")
                ha = await home_assistant(car.vin, archive, fixtures["capacity"], interval)
                output[name] = {"ha": await replay(ha, events, fixtures["base"], False),
                                "standalone": await replay(car, events, fixtures["base"], True)}
            finally:
                archive.run("close")
                archive.shutdown()
                await service.close()
    return output


json.dump(asyncio.run(run(json.load(sys.stdin))), sys.stdout, allow_nan=False)
