"""Exercise the unmodified Android debug APK against a disposable local simulator.

Requires an empty, offline, dedicated AOSP AVD. See README.md for isolation.
"""
import asyncio
from collections import Counter
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import secrets
import shlex
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlencode
from xml.etree import ElementTree

from aiohttp import ClientSession, web

APP = Path(__file__).resolve().parents[2]
APK = APP / "android/app/build/outputs/apk/debug/app-debug.apk"
PACKAGE = "com.leapmore.app"
ADB = Path(os.environ["ANDROID_HOME"]).resolve() / "platform-tools/adb"
SERIAL = os.environ["ANDROID_SERIAL"]
NAME = os.environ["AVD_NAME"]
OUT = Path(os.environ["LEAPMORE_ANDROID_EVIDENCE"]).resolve()
sys.path.insert(0, str(Path(os.environ["LEAPMORE_SERVICE_ROOT"]).resolve()))
from server.http import create_app
from server.storage import Config
from tools.check_history_export import check as check_archive


def check(condition, label):
    if not condition:
        raise RuntimeError(label)


async def adb(*args, target=True, binary=False, stdin=None, allow=(0,)):
    cmd = [str(ADB), *(["-s", SERIAL] if target else []), *args]
    result = await asyncio.to_thread(subprocess.run, cmd, input=stdin, capture_output=True, timeout=60)
    check(result.returncode in allow, "adb failed: " + args[0])
    return result.stdout if binary else result.stdout.decode().strip()


async def shell(*args, **kwargs):
    return await adb("shell", *args, **kwargs)


async def preflight():
    port = os.environ["ANDROID_ADB_SERVER_PORT"]
    check(port.isdigit() and 1024 < int(port) < 65536 and port != "5037" and
          os.environ["ADB_SERVER_SOCKET"] == "tcp:127.0.0.1:" + port and
          os.environ["ADB_USB"] == os.environ["ADB_MDNS"] == "0" and
          os.environ["ADB_LOCAL_TRANSPORT_MAX_PORT"] == "1", "requires an isolated loopback adb")
    check(re.fullmatch(r"emulator-\d+", SERIAL) and NAME.startswith("LeapMore"), "test AVD only")
    server = await adb("server-status", target=False)
    check(all(value in server for value in (
        "usb_backend: USB_DISABLED", "mdns_backend: MDNS_DISABLED", "mdns_enabled: false",
        f'executable_absolute_path: "{ADB}"', f'log_absolute_path: "{Path(os.environ["TMPDIR"]).resolve()}/',
    )), "adb server is not isolated")
    devices = (await adb("devices", target=False)).splitlines()
    check(devices[1:] == [SERIAL + "\tdevice"], "requires exactly one live test emulator")
    for prop, expected in (("ro.boot.qemu", "1"), ("ro.boot.qemu.avd_name", NAME),
                           ("ro.build.version.sdk", "36"), ("ro.product.cpu.abi", "arm64-v8a"),
                           ("sys.boot_completed", "1")):
        check(await shell("getprop", prop) == expected, "unexpected AVD " + prop)
    check(await shell("settings", "get", "global", "airplane_mode_on") == "1", "airplane mode required")
    check(not await shell("ip", "route") and not await shell("ip", "-6", "route") and
          not await adb("reverse", "--list"), "AVD not isolated")
    check(not await shell("pm", "list", "packages", PACKAGE), "fresh installation required")
    check(APK.is_file(), "missing debug APK")


class Screen:
    """Read accessibility labels from Android, without debugging the WebView."""
    def __init__(self, xml, package=PACKAGE):
        self.labels = {}
        for node in xml.iter("node"):
            if node.get("package") != package:
                continue
            for attr in ("text", "content-desc"):
                label = node.get(attr, "").strip()
                if label:
                    self.labels[label] = node
        self.text = " ".join(self.labels)

    async def tap(self, label):
        node = self.labels.get(label)
        check(node is not None and node.get("enabled") == "true", "button unavailable: " + label)
        x1, y1, x2, y2 = map(int, re.findall(r"-?\d+", node.get("bounds")))
        check(0 <= x1 < x2 and 0 <= y1 < y2, "invisible button: " + label)
        await shell("input", "tap", str((x1 + x2) // 2), str((y1 + y2) // 2))


async def wait_for(*patterns, timeout=28, package=PACKAGE):
    until = time.monotonic() + timeout
    while time.monotonic() < until:
        await asyncio.sleep(0.5)
        data = await adb("exec-out", "uiautomator", "dump", "/dev/tty", allow=(0, 1))
        match = re.search(r"<hierarchy\b.*?</hierarchy>", data, flags=re.S)
        if match:
            screen = Screen(ElementTree.fromstring(match.group()), package)
            if all(re.search(pattern, screen.text) for pattern in patterns):
                return screen
    raise RuntimeError("missing screen: " + ", ".join(patterns))


async def capture(name):
    png = await adb("exec-out", "screencap", "-p", binary=True)
    check(png.startswith(b"\x89PNG\r\n"), "screenshot unavailable")
    (OUT / (name + ".png")).write_bytes(png)
    print("PASS", name, flush=True)


async def launch():
    result = await shell("am", "start", "-W", "-n", PACKAGE + "/.MainActivity")
    check("Status: ok" in result, "launch failed")


async def stop():
    await shell("am", "force-stop", PACKAGE)
    check(not await shell("pidof", PACKAGE, allow=(0, 1)), "process still running")


class Traffic:
    """Observe production responses after authorization, without retaining payloads."""
    def __init__(self):
        self.car = None
        self.requests = Counter()
        self.violations = set()
        self.revoked = False

    def expect(self, condition, label):
        if not condition:
            self.violations.add(label)

    async def observe(self, request, response):
        if not request.path.startswith("/api/v1/"):
            return
        op = request.path.removeprefix("/api/v1/")
        self.requests[op, response.status] += 1
        self.expect(not op.startswith(("control/", "media/", "bluetooth/")), "unexpected privileged request")
        try:
            result = json.loads(response.body)
            if self.revoked:
                self.expect(response.status == 401 and result["error"]["code"] == "unauthorized",
                            "request accepted after revoke")
                return
            self.expect(response.status == 200, "request failed before revoke")
            body = result["result"]
            if op == "vehicles":
                self.expect(len(body) == 1 and body[0]["id"] == self.car and
                            body[0]["grants"] == {"location": False, "mileage": True, "control": False},
                            "vehicle grant mismatch")
            if op == "state":
                self.expect(body["vehicleId"] == self.car and body["mileageAllowed"] is True and
                            body["controlAllowed"] is body["locationAllowed"] is False and
                            body["latitude"] is body["longitude"] is body["coordinateSystem"] is None,
                            "state outside grant")
            if op.startswith("history/"):
                params = await request.json()
                self.expect(params["vehicle_ref"] == self.car and params["omit_location"] is True and
                            op != "history/trips/track", "history outside grant")
        except (KeyError, IndexError, ValueError, TypeError):
            self.violations.add("unexpected response shape")

    def report(self):
        return {f"{op} {status}": n for (op, status), n in sorted(self.requests.items())}


async def save_archive(screen):
    await screen.tap("记录设置")
    await wait_for("记录同步")
    await shell("input", "swipe", "540", "1540", "540", "480", "450")
    # Accessibility may expose the target while the WebView still scrolls.
    bounds = None
    for _ in range(5):
        screen = await wait_for("导出历史档案")
        # WebView also exposes all text in a single node covering the whole page.
        label = next((key for key in screen.labels if key.startswith("导出历史档案")), None)
        if not label:
            continue
        current = screen.labels[label].get("bounds")
        if current and current == bounds:
            await capture("07-settings")
            await screen.tap(label)
            break
        bounds = current
    else:
        raise RuntimeError("archive row did not settle")
    screen = await wait_for("同步并核对")
    await screen.tap("同步并核对")
    screen = await wait_for("已核对", "1 段行程", "1 次充电", "保存档案")
    await capture("07-archive")
    await screen.tap("保存档案")
    # The test VM has no accounts, network, files, or cloud storage providers.
    picker = await wait_for("leapmore-archive-", "(?i)save|保存", package="com.android.documentsui")
    await capture("07-save")
    await picker.tap(next(label for label in picker.labels if label.lower() in ("save", "保存")))
    screen = await wait_for("导出本机记录 CSV", "导出历史档案")
    listing = (await shell("ls", "/sdcard/Download")).splitlines()
    files = [name for name in listing if re.fullmatch(r"leapmore-archive-\d{8}-\d{6}\.txt", name)]
    check(len(files) == 1, "local archive was not saved exactly once")
    raw = await adb("exec-out", "cat", "/sdcard/Download/" + files[0], binary=True)
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "history.txt"
        path.write_bytes(raw)
        counts = check_archive(path)
    check(counts["samples"] and counts["trips"] == counts["charges"] == 1 and counts["links"],
          "incomplete native archive")
    print("PASS Android picker and offline archive verification", counts["samples"], counts["links"])
    await shell("input", "keyevent", "KEYCODE_BACK")
    return await wait_for("车辆", "充电", "kWh")


async def exercise(admin, base, traffic):
    status = await admin("status")
    check(status["simulated"] and status["scenario"] == "demo" and not status["devices"],
          "requires a fresh two-car demo")
    cars = {c["suffix"]: c for c in status["vehicles"]}
    check(set(cars) == {"0001", "0002"} and cars["0002"]["trips"] and cars["0002"]["charges"],
          "missing simulator records")
    traffic.car = cars["0002"]["vehicle_ref"]
    grants = {traffic.car: ["state", "mileage"]}

    await launch()
    screen = await wait_for("我知道了|连接个人后端")
    if "我知道了" in screen.labels:
        await screen.tap("我知道了")
        await wait_for("连接个人后端")
    await capture("01-login")

    code = (await admin("invite", grants=grants))["code"]
    link = "com.leapmore.app://pair#" + urlencode({"kind": "server", "url": base, "code": code})
    command = shlex.join(["am", "start", "-W", "-a", "android.intent.action.VIEW", "-c",
                          "android.intent.category.BROWSABLE", "-d", link, "-p", PACKAGE])
    # Never expose the invitation in host command arguments, logs, or screenshots.
    output = await adb("shell", "-T", stdin=(command + "\n").encode())
    check("Status: ok" in output, "pairing link not accepted")
    screen = await wait_for("验证并查看车辆", "127.0.0.1")
    check(not traffic.requests and not (await admin("status"))["devices"], "link authorized silently")
    await screen.tap("验证并查看车辆")
    screen = await wait_for("确认授权范围", "0002", "无车控权限", "无定位", "可读里程", "确认连接")
    check("0001" not in screen.text, "ungranted vehicle in review")
    devices = (await admin("status"))["devices"]
    check(len(devices) == 1 and devices[0]["grants"] == grants and not devices[0]["history_only"],
          "expected one state+mileage device")
    await capture("02-review")
    await screen.tap("确认连接")
    screen = await wait_for("授权车辆", "1 辆", "模拟车 2", "0002", "进入车辆")
    check("0001" not in screen.text, "ungranted vehicle in picker")
    await capture("03-vehicle")
    await screen.tap("进入车辆")
    screen = await wait_for("稍后设置|后端接收")
    if "稍后设置" in screen.labels:
        await screen.tap("稍后设置")
    home = ("模拟车 2", "后端接收", "车辆定位未授权", "车辆控制未授权", "341km", r"70\s*%", "记录")
    await wait_for(*home)
    await capture("04-home")
    first = await shell("pidof", PACKAGE)
    n = traffic.requests["state", 200]
    check(first and n and traffic.requests["vehicles", 200], "missing authenticated native requests")

    await stop()
    await launch()
    screen = await wait_for(*home)
    second = await shell("pidof", PACKAGE)
    check(second and second != first and traffic.requests["state", 200] > n, "no fresh cold-start state")
    check((await admin("status"))["devices"] == devices and traffic.requests["pair", 200] == 1,
          "unexpected re-pairing")
    await capture("05-cold")
    await screen.tap("记录")
    screen = await wait_for(r"3\.6", "充电")
    await capture("06-trips")
    await screen.tap("充电")
    screen = await wait_for("kWh", "交流|AC")
    await capture("07-charges")
    for op in ("v1/info", "v1/bootstrap", "trips/list", "charging/history"):
        check(traffic.requests["history/" + op, 200], "missing authorized history: " + op)

    try:
        screen = await save_archive(screen)
    except Exception:
        await capture("07-export-failed")
        raise
    await screen.tap("车辆")
    screen = await wait_for("后端接收", "刷新")
    result = await admin("revoke", device_id=devices[0]["device_id"])
    traffic.revoked = True
    check(result["revoked"] and not (await admin("status"))["devices"], "device not revoked")
    await screen.tap("刷新")
    expired = ("本机授权已失效", "检查连接", "需授权")
    await wait_for(*expired)
    check(traffic.requests["state", 401], "missing state 401 after revocation")
    await capture("08-revoked")
    await stop()
    await launch()
    screen = await wait_for("本机授权已失效|会话已失效")
    await capture("09-revoked-cold")
    if "管理后端连接" in screen.labels:
        check("进入车辆" not in screen.text, "revoked vehicle still selectable")
        await screen.tap("管理后端连接")
    screen = await wait_for(*expired)
    check("选择车辆" not in screen.text and "记录同步" not in screen.text and "记录与数据源" not in screen.text,
          "restricted navigation restored after revocation")
    rejected = traffic.requests["vehicles", 401]
    await screen.tap("检查连接")
    await wait_for(*expired)
    check(traffic.requests["vehicles", 401] > rejected and not (await admin("status"))["devices"],
          "connection retry did not reject revoked device")
    check(traffic.requests["pair", 200] == 1, "unexpected second authorization")
    await capture("10-revoked-retry")
    check(not traffic.violations, ", ".join(sorted(traffic.violations)))


async def run():
    await preflight()
    OUT.mkdir(mode=0o700, parents=False, exist_ok=False)
    traffic = Traffic()
    started = time.monotonic()
    with tempfile.TemporaryDirectory(prefix="leapmore-demo-") as path:
        config = Config(Path(path) / "simulation", secrets.token_bytes(32), secrets.token_urlsafe(32),
                        simulation=True)
        app = create_app(config)
        app.on_response_prepare.append(traffic.observe)
        runner = web.AppRunner(app, access_log=None)
        await runner.setup()
        try:
            site = web.TCPSite(runner, "127.0.0.1", 0)
            await site.start()
            port = runner.addresses[0][1]
            base = f"http://127.0.0.1:{port}"
            endpoint = f"tcp:{port}"
            await adb("reverse", "--no-rebind", endpoint, endpoint)
            try:
                check("Success" in await adb("install", "-t", str(APK)), "fresh APK installation failed")
                print("PASS offline Android 16 fresh install", flush=True)
                async with ClientSession(headers={"Authorization": "Bearer " + config.admin},
                                         trust_env=False) as session:
                    async def admin(action, **params):
                        async with session.post(base + "/admin/v1/" + action, json=params,
                                                allow_redirects=False) as response:
                            check(response.status == 200, "local admin failed: " + action)
                            return (await response.json())["result"]

                    await exercise(admin, base, traffic)
            finally:
                await adb("reverse", "--remove", endpoint)
                await stop()
        finally:
            await runner.cleanup()
            print(json.dumps(traffic.report(), sort_keys=True), flush=True)
    check(not await adb("reverse", "--list"), "unexpected reverse tunnel")
    report = {
        "android": "AOSP 36 arm64-v8a", "apk_sha256": sha256(APK.read_bytes()).hexdigest(),
        "checks": ["fresh_install", "explicit_pair", "only_second_vehicle", "no_control_or_location",
                   "state_after_process_kill", "same_device", "trips", "charges", "archive_file", "revoked_401",
                   "revoked_after_process_kill", "retry_401"],
        "requests": traffic.report(), "elapsed_s": round(time.monotonic() - started, 2),
    }
    (OUT / "summary.json").write_text(json.dumps(report, indent=2) + "\n")
    print("PASS synthetic Android pairing and revocation, seconds", report["elapsed_s"])


if __name__ == "__main__":
    asyncio.run(run())
