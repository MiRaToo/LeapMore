"""Read-only Python half of backend-parity.mjs. All samples arrive over stdin."""
import asyncio
from base64 import b64encode
from copy import deepcopy
import json
from pathlib import Path
import sys
from types import ModuleType, SimpleNamespace


def offline(event, _args):
    if event in {"socket.connect", "socket.bind", "socket.getaddrinfo"}:
        raise AssertionError(f"Unexpected network operation: {event}")


sys.addaudithook(offline)
package = ModuleType("_parity")
package.__path__ = [str(Path(sys.argv[1]).resolve() / "custom_components" / "leapmotor")]
sys.modules[package.__name__] = package
from _parity import api, app_models, app_queries


class Replay(api.LeapmotorClient):
    """Only the transport is replaced, including the first charge page."""

    def __init__(self, sample):
        super().__init__(api.Session(account_id="fixture", device_id="fixture"))
        self.sample = sample
        self.pending = []

    def global_call(self, path):
        assert path == api.EP_VEHICLE_LIST
        return self.sample["list"]

    def car_call(self, path, params, method="GET", **_):
        query = {k: str(v) for k, v in params.items()}
        for i, row in enumerate(self.pending):
            if row["path"] == path and row["params"] == query and row["method"] == method:
                return self.pending.pop(i)["response"]
        raise AssertionError(f"Upstream call differs: {method} {path} {query}")


async def project(sample):
    client = Replay(sample)
    vehicle, = client.get_vehicle_list()
    coord = SimpleNamespace(client=client, vin=vehicle.vin, app_received_at=sample["now"])
    binding = app_models.Binding(vehicle.car_id, "fixture", app_models.SCOPES, coord)
    car = app_models.project_vehicle(binding, vehicle)
    states = []
    for data in sample["reports"]:
        parse = api.parse_t03_car_state if data["legacy"] else api.parse_car_state
        args = (vehicle.vin,) if data["legacy"] else ()
        coord.state = parse(data["payload"], *args)
        states.append(app_models.project_state(binding, car))

    async def check():
        assert car["vin"] == coord.vin

    stats = []
    for request in sample["queries"]:
        client.pending = deepcopy(request["calls"])
        result = await app_queries.Queries().request(request["op"], request["params"], binding, car, check)
        assert not client.pending, f"Unused upstream samples for {request['op']}"
        stats.append(result)
    return {"car": car, "states": states, "stats": stats}


async def main():
    def image(url):
        # The synthetic content identifies which upstream image the parser chose.
        assert url.startswith("https://photos.invalid/")
        return "data:image/png;base64," + b64encode(url.encode()).decode()

    app_queries._picture = image
    results = []
    for sample in json.load(sys.stdin):
        app_models.now_ms = app_queries.now_ms = lambda: sample["now"]
        results.append(await project(sample))
    json.dump(results, sys.stdout, allow_nan=False)


asyncio.run(main())
