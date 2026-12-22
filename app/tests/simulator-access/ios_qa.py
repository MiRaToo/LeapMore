"""Build a private Swift simulator target. The running HA only sees synthetic data."""
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import plistlib
import re
import secrets
import subprocess
from threading import Thread


def sim(*args):
    return subprocess.check_output(["xcrun", "simctl", *args], timeout=150)


def target(name):
    devices = json.loads(sim("list", "devices", "available", "-j"))["devices"]
    matches = [row for runtime, group in devices.items() if ".iOS-" in runtime for row in group
               if name in (row["name"], row["udid"])]
    assert len(matches) == 1, "Pass the exact name or UDID of an existing iOS simulator"
    return matches[0]


def build(app, options, work, suffix, bundle, uid):
    staging = work / "staging"
    staging.mkdir()
    subprocess.run(["ruby", "tests/ios-backend/project.rb", staging, "--lan", suffix], cwd=app, check=True)
    assert (staging / ".lan-loopback-only").is_file()
    project = staging / "ios/App"
    transport = (project / "App/BackendTransport.swift").read_text()
    assert 'base == "http://192.168.8.25:18123"' in transport
    assert "http://127.0.0.1:18123/api/leapmotor/lan/v1" in transport
    cache = work / "cache"
    swift = (["-clonedSourcePackagesDirPath", options.swift_cache.resolve(strict=True),
              "-skipPackageUpdates", "-disableAutomaticPackageResolution"] if options.swift_cache else [])
    subprocess.run(["xcodebuild", "-quiet", "-project", project / "App.xcodeproj",
                    "-scheme", "BackendUITests", "-configuration", "Debug",
                    "-destination", "platform=iOS Simulator,id=" + uid, "-derivedDataPath", cache, *swift,
                    "-onlyUsePackageVersionsFromResolvedFile", "CODE_SIGN_IDENTITY=-",
                    "COMPILER_INDEX_STORE_ENABLE=NO", "ONLY_ACTIVE_ARCH=YES", "-jobs", "2", "build-for-testing"], check=True)
    products = cache / "Build/Products"
    specfile, = products.glob("BackendUITests_*iphonesimulator*.xctestrun")
    info = plistlib.loads((products / "Debug-iphonesimulator/App.app/Info.plist").read_bytes())
    assert info["CFBundleIdentifier"] == bundle
    return specfile


@contextmanager
def control_events(ha):
    nonce = secrets.token_hex(16)
    stages = {"foreground": ha.foreground, "manual": ha.manual, "away": ha.away_from_home,
              "background": ha.background, "resumed": ha.resumed}
    actions = [*("/" + name for name in stages), *("/" + step[0] for step in ha.steps)]

    class Events(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            if (self.client_address[0] != "127.0.0.1" or self.headers.get("X-Test-Run") != nonce
                    or not actions or self.path != actions[0]):
                return self.send_error(403)
            action = actions.pop(0)[1:]
            if action in stages:
                stages[action]()
            else:
                ha.change(action)
            self.send_response(204)
            self.end_headers()

    with HTTPServer(("127.0.0.1", 0), Events) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield str(server.server_port), nonce
            assert not actions
        finally:
            server.shutdown()
            thread.join(3)


def exercise(specfile, ha, uid, work):
    spec = plistlib.loads(specfile.read_bytes())
    settings = spec["BackendUITests"]
    assert settings["IsUITestBundle"]
    with control_events(ha) as (port, nonce):
        settings["EnvironmentVariables"].update(
            LEAPMORE_VIEW_EDITS="1" if ha.views else "0",
            LEAPMORE_CHECK_CODE=ha.code, LEAPMORE_CHECK_PORT="18123", LEAPMORE_CHECK_LAN="1",
            LEAPMORE_TEST_AGENT=port, LEAPMORE_TEST_NONCE=nonce, LEAPMORE_SYNTHETIC_PIN=ha.pin)
        specfile.write_bytes(plistlib.dumps(spec))
        # Raw XCTest logs and .xcresult can contain transient test inputs. Do not export them.
        result = subprocess.run(["xcodebuild", "test-without-building",
                                 "-only-testing:BackendUITests/Pairing/testPairSyntheticAndResume",
                                 "-xctestrun", specfile, "-destination", "platform=iOS Simulator,id=" + uid,
                                 "-parallel-testing-enabled", "NO", "-resultBundlePath", work / "ui.xcresult"],
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=430)
        if result.returncode:
            for line in result.stdout.decode(errors="replace").splitlines():
                if "error:" in line or "failed -" in line:
                    summary = line.split("error: ", 1)[-1]
                    location = re.search(r"Pairing\.swift:\d+", line)
                    print(location.group() if location else "XCTest",
                          summary.replace(ha.pin, "<hidden>").replace(ha.code, "<hidden>").replace(nonce, "<hidden>")[:200])
            raise RuntimeError("XCTest did not complete successfully")


def run(app, options, work, fixture):
    uid = target(options.ios_device)["udid"]
    suffix = "qa" + secrets.token_hex(6)
    bundle = "com.leapmore.app." + suffix
    runner = "com.leapmore.uitests." + suffix + ".xctrunner"
    specfile = build(app, options, work, suffix, bundle, uid)
    state = target(uid)["state"]
    assert state in ("Booted", "Shutdown")
    if state == "Shutdown":
        sim("boot", uid)
    try:
        sim("bootstatus", uid, "-b")
        installed = sim("listapps", uid).decode()
        assert bundle not in installed and runner not in installed
        try:
            with fixture(options, work, "ios") as ha:
                exercise(specfile, ha, uid, work)
        finally:
            now = sim("listapps", uid).decode()
            for package in (bundle, runner):
                if f'"{package}"' in now:
                    sim("uninstall", uid, package)
    finally:
        if state == "Shutdown":
            sim("shutdown", uid)
