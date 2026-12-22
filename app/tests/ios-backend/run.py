"""Local iOS UI test with a fresh simulator and a temporary synthetic service or HA."""
from argparse import ArgumentParser
import asyncio
import json
import os
from pathlib import Path
import plistlib
import secrets
import subprocess
import sys
from tempfile import NamedTemporaryFile, TemporaryDirectory

from aiohttp import web


def target(device):
    lines = subprocess.check_output(["xcrun", "simctl", "list", "devices", "available", "-j"])
    devices = json.loads(lines)["devices"]
    return next((row for runtime, group in devices.items() if ".iOS-" in runtime for row in group
                 if row["udid"] == device and row["name"].startswith("LeapMore-Backend-")), None)


def local_archives(root):
    return [p for p in root.rglob("leapmore-archive-*.txt")
            if p.is_file() and not p.is_symlink() and p.resolve().is_relative_to(root)]


async def run_ui(options, code, port, ha_token=None):
    xcrun = options.build.resolve(strict=True)
    spec = plistlib.loads(xcrun.read_bytes())
    fixture = spec["BackendUITests"]
    assert fixture["IsUITestBundle"] and "iphonesimulator" in xcrun.name
    fixture["EnvironmentVariables"].update(LEAPMORE_CHECK_CODE=code,
                                           LEAPMORE_CHECK_PORT=str(port))
    if options.lan:
        assert ha_token is None and port == 18123
        assert (options.lan.resolve(strict=True) / ".lan-loopback-only").is_file()
        fixture["EnvironmentVariables"]["LEAPMORE_CHECK_LAN"] = "1"
    if ha_token:
        fixture["EnvironmentVariables"]["LEAPMORE_CHECK_HA"] = ha_token
    fixture["EnvironmentVariables"]["LEAPMORE_LOCAL_ARCHIVE_CHECK"] = "1" if options.save_local else "0"
    with NamedTemporaryFile(dir=xcrun.parent, suffix=".xctestrun") as f:
        plistlib.dump(spec, f)
        f.flush()
        task = await asyncio.create_subprocess_exec(
            "xcodebuild", "test-without-building", "-xctestrun", f.name, "-destination",
            "platform=iOS Simulator,id=" + options.device, "-parallel-testing-enabled", "NO",
            "-resultBundlePath", str(options.result.absolute()), stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT)
        output, _ = await task.communicate()
    for line in output.decode(errors="replace").splitlines():
        if "error:" in line or "Test Case '" in line or "TEST " in line:
            print(line.replace(ha_token or "[unused]", "[local fixture]").replace(code, "[one-use fixture]")[:320])
    if task.returncode:
        raise SystemExit(task.returncode)


def verify_archive(shared):
    from tools.check_history_export import check
    files = local_archives(shared)
    assert len(files) == 1, f"expected one simulator archive, got {len(files)}"
    counts = check(files[0])
    assert counts["samples"] and counts["trips"] == counts["charges"] == 1 and counts["links"]
    print("PASS iOS local picker and offline archive verification", counts["samples"], counts["links"])


async def run_ha(options, scratch):
    credentials = scratch / "invitation.json"
    service = await asyncio.create_subprocess_exec(
        str(options.ha_python.absolute()), "-B", "tools/check_app_ha.py", "--serve",
        "--origin", "capacitor://localhost", "--credentials", str(credentials), "--duration", "480",
        *(["--lan"] if options.lan else []),
        cwd=options.service.resolve(strict=True), env={"HOME": str(scratch), "TMPDIR": str(scratch),
                                                     "PATH": os.environ["PATH"]},
        stdout=asyncio.subprocess.PIPE if options.lan else asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE)
    try:
        async with asyncio.timeout(60):
            while not credentials.exists():
                if service.returncode is not None:
                    raise SystemExit("isolated HA exited before setup")
                await asyncio.sleep(0.2)
        assert credentials.stat().st_mode & 0o777 == 0o600 and not credentials.is_symlink()
        data = json.loads(credentials.read_text())
        assert data["url"] == "http://127.0.0.1:18123"
        assert bool(data.get("lan")) == bool(options.lan)
        assert ("ha_token" in data) != bool(options.lan)
        await run_ui(options, data["code"], 18123, data.get("ha_token"))
        assert service.returncode is None
        print("PASS isolated HA native authorization, simulated vehicle, restart and history")
    finally:
        if service.returncode is None:
            service.terminate()
        output, _ = await service.communicate()
    if options.lan:
        operations = [json.loads(line[9:])["op"] for line in output.splitlines() if line.startswith(b"LAN_TEST ")]
        assert operations.count("pair") == 1 and operations.count("state") >= 2, operations
        assert "history/v1/bootstrap" in operations and not any(op.startswith("control/") for op in operations)
        print("PASS iOS LAN uses one enrollment and no HA login, state reads", operations.count("state"))


async def run(options, scratch):
    sys.path.insert(0, str(options.service.resolve(strict=True)))
    from server.http import create_app, _RUNTIME
    from server.storage import Config

    device = target(options.device)
    if not device:
        raise SystemExit("Create a fresh iOS simulator named LeapMore-Backend-… and pass its UDID.")
    if options.save_local:
        data = Path(device["dataPath"]).resolve(strict=True)
        if data.name != "data" or data.parent.name != options.device or device["state"] != "Booted":
            raise SystemExit("Local save requires a dedicated, booted simulator.")
        shared = data / "Containers/Shared/AppGroup"
        if local_archives(shared):
            raise SystemExit("The test simulator already has an exported archive.")
    if options.ha_python:
        await run_ha(options, scratch)
        if options.save_local:
            verify_archive(shared)
        return
    config = Config(scratch / "simulation", secrets.token_bytes(32), secrets.token_urlsafe(32), True)
    app = create_app(config)
    requests = []

    async def observe(request, _response):
        if request.path.startswith("/api/v1/"):
            requests.append(request.path.removeprefix("/api/v1/"))

    app.on_response_prepare.append(observe)
    runner = web.AppRunner(app, access_log=None)
    await runner.setup()
    try:
        await web.TCPSite(runner, "127.0.0.1", 0).start()
        runtime = app[_RUNTIME]
        ref = list(runtime.vehicles)[1]
        assert runtime.config.simulation and not runtime.db.devices()
        ticket = await runtime.admin("invite", {"grants": {ref: ["state", "mileage"]}})
        await run_ui(options, ticket["code"], runner.addresses[0][1])
        print("Simulated endpoint counts:", {op: requests.count(op) for op in sorted(set(requests))})
        assert requests.count("pair") == 1 and requests.count("state") >= 2
        assert "history/v1/bootstrap" in requests and requests.count("history/v1/pull") >= 2
        assert not any(item.startswith(("media/", "control/", "bluetooth/")) for item in requests)
        assert len(runtime.db.devices()) == 1 and not runtime.account.client.sent
        if options.save_local:
            verify_archive(shared)
    finally:
        await runner.cleanup()


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--service", type=Path, required=True, help="Local LeapToHA checkout")
    parser.add_argument("--device", required=True, help="Temporary simulator only")
    parser.add_argument("--build", type=Path, required=True, help="BackendUITests .xctestrun")
    parser.add_argument("--result", type=Path, required=True, help="New .xcresult directory")
    parser.add_argument("--ha-python", type=Path, help="Use isolated HA with temporary credentials via this interpreter")
    parser.add_argument("--save-local", action="store_true", help="Also save to On My iPhone on this fresh simulator")
    parser.add_argument("--lan", type=Path, help="The test copy produced by project.rb <staging> --lan")
    args = parser.parse_args()
    if args.lan and not args.ha_python:
        parser.error("--lan requires --ha-python")
    os.umask(0o077)
    with TemporaryDirectory(prefix="leapmore-ios-") as directory:
        asyncio.run(run(args, Path(directory)))
