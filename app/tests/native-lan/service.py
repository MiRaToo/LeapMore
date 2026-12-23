"""Feed native packets into the sibling LeapToHA manager without a socket or a real HA."""
import asyncio
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

import pytest


def offline(event, _args):
    if event in {"socket.connect", "socket.bind", "socket.getaddrinfo"}:
        raise AssertionError("Unexpected network operation")


sys.addaudithook(offline)
sys.path.insert(0, str(Path(sys.argv[1]).resolve(strict=True) / "tests"))
from test_app_lan import Post, enroll, fixture, request, rpc


async def run():
    with TemporaryDirectory() as work, pytest.MonkeyPatch.context() as patch:
        host = fixture.__wrapped__(Path(work), patch)
        manager = host.manager
        device = await enroll(host)
        cars = await rpc(manager, device["token"], "vehicles", {})
        # This pipe is read by check.mjs only. It contains ephemeral test data.
        print(json.dumps({"device": device, "cars": cars, "command": request({"kind": "find"})}), flush=True)
        for line in sys.stdin:
            item = json.loads(line)
            if item.get("revoke"):
                await manager.configure(host.entry, host.entry.options, revoke=[device["device_id"]])
            body = item["body"].encode("utf-8")
            envelope = await manager.lan.handle(Post(body, raw=True, local="100.84.5.10", peer="100.86.1.20"))
            assert envelope is not None
            assert await manager.lan.handle(Post(body, raw=True, local="100.84.5.10", peer="100.86.1.20")) is None
            print(json.dumps(envelope), flush=True)
        assert host.host.client.calls.count("pin") == 1
        assert sum(type(item) is tuple and type(item[0]) is int for item in host.host.client.calls) == 1


if __name__ == "__main__":
    asyncio.run(run())
