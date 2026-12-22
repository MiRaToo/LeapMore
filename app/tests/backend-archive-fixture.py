"""Seed the real standalone archive from a week of clock-driven simulated polls.

Only browser-backend-archive.mjs creates the temporary configuration. No existing
database, account or network transport can be used by this seed process.
"""
import asyncio
from contextlib import ExitStack
import json
from pathlib import Path
import sys
import time
from unittest.mock import patch


def offline(event, _args):
    if event in {"socket.connect", "socket.bind", "socket.getaddrinfo"}:
        raise RuntimeError("Unexpected network access while seeding simulated archive")


sys.addaudithook(offline)
sys.path.insert(0, str(Path(sys.argv[1]).resolve()))
from tools.check_recorder_timeline import Clock
from server import account, collector, runtime, simulation
from server.storage import Config


async def main():
    start = time.monotonic()
    config = Config.from_env()
    if not (config.simulation and config.scenario == "commute"
            and config.directory.parent.name.startswith("leapmore-archive-")
            and not config.directory.exists()):
        raise RuntimeError("Only an empty, isolated commute simulation can be seeded")
    end = int(time.time())
    clock = Clock(end - 7 * 86400)
    with ExitStack() as stack:
        for module in (runtime, account, collector, simulation):
            stack.enter_context(patch.object(module, "time", clock))
        rt = runtime.Runtime(config)
        try:
            assert isinstance(rt.account.client, simulation.FakeClient)
            # The HTTP server will see both default demo vehicles on restart.
            # Deliberately keep the large archive on just one of them.
            rt.account.client.vehicles = [simulation.sample_vehicle()]
            await rt.start(polling=False)
            car, = rt.vehicles.values()
            assert not rt.problem and rt.account.client.started == clock.now
            for day in range(1, 8):
                while clock.now < end - (7 - day) * 86400:
                    await rt.poll_once()
                    assert not car.record_problem and not car.car_state_problem and car._next > clock.now
                    clock.now = car._next
                stats = dict(day=day, polls=car.sampling["samples"], trips=len(car.trips.trips),
                             charges=len(car.charges.sessions), gaps=car.sampling.get("gaps", 0),
                             seconds=round(time.monotonic() - start, 2))
                assert stats["trips"] == day * 2 and stats["charges"] == day
                assert not car.trips.active and not car.charges.active and not stats["gaps"]
                assert 2500 * day <= stats["polls"] <= 2700 * day
                assert all(40 <= row.distance_km <= 43 and not row.frozen for row in car.trips.trips)
                print(json.dumps(stats), flush=True)
            assert not rt.account.client.sent
        finally:
            await rt.close()


asyncio.run(main())
