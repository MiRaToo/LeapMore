"""Pipe-only adapter for the backend's synthetic AppService, with no network."""
import asyncio
import base64
import json
from dataclasses import replace
from pathlib import Path
import sys
import tempfile


def offline(event, _args):
    if event in {"socket.connect", "socket.bind", "socket.getaddrinfo"}:
        raise AssertionError("Phone key tests cannot access a network")


sys.addaudithook(offline)
sys.path.insert(0, str(Path.cwd() / "tests"))
from test_app_phone_keys import Lab, REF, cloud
from test_app_service import AppError, frame


async def exercise(root):
    args = json.loads(input())
    vin = "TEST0000000000000"
    lab = Lab(root)
    lab.host.vehicle.vin = lab.host.vin = lab.host.client.session.car_vin = vin
    lab.host.state = frame(vin)
    lab.binding = replace(lab.binding, phone_key=args["publicKey"])
    lab.provider.corebluetooth = True

    async def prepare(host, vehicle, phone_key, *, discovery=False):
        assert host is lab.host and vehicle["vin"] == vin
        assert discovery and phone_key == args["publicKey"]
        lab.provider.calls.append("prepare")
        return cloud.Prepared(None, "https://example.invalid", (host.client.session.account_id,
                              host.client.session.device_id, vin), base64.b64decode(phone_key))

    async def enroll(_host, _vehicle, prepared, *, before_send=None, recovery=None):
        assert recovery is None
        if before_send is not None:
            await before_send("center")
        lab.provider.calls.append("enroll")
        return cloud._activation({"code": 0, "data": {"vin": vin, "ecdhPublicKey": args["peer"],
            "passwordCard": "synthetic" * 10, "plainText": "a;b;c;d;e;f", "signResult": "YWJjZA==",
            "deviceID": prepared.installation, "protocolVersion": "1.9.0", "keyType": 0}}, prepared)

    lab.provider.prepare = prepare
    lab.provider.enroll = enroll
    for raw in sys.stdin:
        request = json.loads(raw)
        operation, body = request["operation"], request["params"]
        if operation == "test/revoke":
            lab.binding = None
            result = lab.provider.calls
        else:
            assert operation in ("bluetooth/authorize", "bluetooth/status", "bluetooth/complete")
            assert body["vehicle_ref"] == REF
            try:
                result = await lab.call(operation.split("/")[1], body)
            except AppError as exc:
                print(json.dumps({"error": {"code": exc.code}}), flush=True)
                continue
        print(json.dumps({"result": result}), flush=True)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as folder:
        asyncio.run(exercise(Path(folder)))
