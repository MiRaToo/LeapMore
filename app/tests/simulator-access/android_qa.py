"""ADB is restricted to the running emulator and to the isolated QA package."""
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import time
from xml.etree import ElementTree

PACKAGE = "com.leapmore.app.controlqa"
COMPONENT = PACKAGE + "/com.leapmore.app.MainActivity"
ADDRESS = "http://192.168.8.25:18123"
PORT = "tcp:18123"


def build(app, work, *, old_phone_recording=False):
    (work / "node_modules").symlink_to(app / "node_modules", target_is_directory=True)
    project = work / "android"
    shutil.copytree(app / "android", project, ignore=shutil.ignore_patterns(".gradle", "build", ".cxx", "local.properties"))

    def replace(file, old, new, count=1):
        path = project / "app" / file
        data = path.read_text()
        assert data.count(old) == count, "Review synthetic route in " + file
        path.write_text(data.replace(old, new))

    replace("build.gradle", 'applicationId "com.leapmore.app"', f'applicationId "{PACKAGE}"')
    replace("src/main/res/values/strings.xml", ">LeapMore<", ">LeapMore QA<", 2)
    replace("src/main/res/values/strings.xml", ">com.leapmore.app<", f">{PACKAGE}<", 2)
    if old_phone_recording:
        # Only the disposable QA copy receives a legacy opt-in on its first paired cold launch.
        assets = project / "app/src/main/assets/public"
        replace("src/main/assets/public/index.html", "<head>",
                '<head>\n<script src="./qa-legacy-recording.js"></script>')
        (assets / "qa-legacy-recording.js").write_text("""
if (localStorage.getItem('leapmore.mode') === JSON.stringify('backend') &&
    !localStorage.getItem('qa.legacyRecording')) {
  localStorage.setItem('leapmore.backend.source', JSON.stringify('hybrid'));
  localStorage.setItem('leapmore.backend.chosePhoneRecording', 'true');
  localStorage.setItem('qa.legacyRecording', '1');
}
""")
    # Apply only after the original LAN IP validation. This copy cannot reach a real LAN endpoint.
    replace("src/main/java/com/leapmore/app/BackendTransport.java",
            'Request request = new Request.Builder().url(base + "/api/leapmotor/lan/v1")',
            f'if (!base.equals("{ADDRESS}")) throw new Failure("unavailable");\n'
            '        Request request = new Request.Builder().url("http://127.0.0.1:18123/api/leapmotor/lan/v1")', 2)
    subprocess.run(["./gradlew", "--offline", "--no-daemon", "--max-workers", "3", "--console=plain",
                    "--quiet", ":app:assembleDebug"], cwd=project, check=True)
    apk = project / "app/build/outputs/apk/debug/app-debug.apk"
    tools = Path(os.environ["ANDROID_HOME"]) / "build-tools"
    aapt = next(path for path in sorted(tools.glob("*/aapt2"), reverse=True) if path.is_file())
    info = subprocess.check_output([aapt, "dump", "badging", apk])
    assert f"package: name='{PACKAGE}'".encode() in info
    return apk


def label(node):
    return (node.get("text") or node.get("content-desc") or "").strip()


def contains(nodes, text):
    return any(text in label(n) for n in nodes)


class Emulator:
    def __init__(self, options):
        assert re.fullmatch(r"emulator-[0-9]+", options.serial) and 1024 <= options.adb_port <= 65535
        with socket.create_connection(("127.0.0.1", options.adb_port), 2):
            pass
        self.adb = Path(os.environ.get("LEAPMORE_ADB", Path(os.environ["ANDROID_HOME"]) / "platform-tools/adb"))
        self.serial = options.serial
        self.env = dict(os.environ, ADB_SERVER_SOCKET=f"tcp:127.0.0.1:{options.adb_port}", ADB_USB="0",
                        ADB_MDNS="0", ANDROID_ADB_SERVER_PORT=str(options.adb_port))
        assert self.shell("getprop", "ro.boot.qemu") == "1"
        assert self.shell("getprop", "ro.boot.qemu.avd_name") == options.android_avd
        assert self.shell("getprop", "sys.boot_completed") == "1"
        assert not self.shell("pm", "path", PACKAGE, check=False), "QA application is already installed"
        assert PORT not in self.call("reverse", "--list")

    def call(self, *args, payload=None, check=True):
        result = subprocess.run([self.adb, "-s", self.serial, *args], input=payload, env=self.env,
                                capture_output=True, timeout=90)
        if check and result.returncode:
            raise RuntimeError("Test ADB failed on " + args[0])
        return result.stdout.decode(errors="replace").strip()

    def shell(self, *args, **kwargs):
        return self.call("shell", *args, **kwargs)

    def launch(self):
        assert "Status: ok" in self.shell("am", "start", "-W", "-n", COMPONENT)
        self.check_focus()

    def check_focus(self):
        current = self.shell("dumpsys window | grep mCurrentFocus", check=False)
        assert PACKAGE + "/" in current, "QA lost focus, stopping UI input"

    def screen(self, *choices, timeout=32, also=()):
        until = time.monotonic() + timeout
        while time.monotonic() < until:
            self.check_focus()
            raw = self.call("exec-out", "uiautomator", "dump", "/dev/tty", check=False)
            tree = re.search(r"<hierarchy\b.*?</hierarchy>", raw, flags=re.S)
            if tree:
                rows = [n.attrib for n in ElementTree.fromstring(tree.group()).iter("node") if n.get("package") == PACKAGE]
                if any(label(node) in choices for node in rows) and all(contains(rows, text) for text in also):
                    return rows
            time.sleep(.25)
        raise RuntimeError("Missing QA screen " + " / ".join(choices))

    def tap(self, node):
        x, y, u, v = map(int, re.findall(r"-?\d+", node["bounds"]))
        assert node["package"] == PACKAGE and node["enabled"] == "true" and 0 <= x < u and 0 <= y < v
        self.check_focus()
        self.shell("input", "tap", str((x + u) // 2), str((y + v) // 2))
        time.sleep(.45)

    def press(self, name, rows=None):
        nodes = rows or self.screen(name)
        hits = [n for n in nodes if label(n) == name and n["enabled"] == "true"]
        assert hits, "Disabled or missing " + name
        self.tap(next((n for n in hits if n["clickable"] == "true"), hits[0]))

    def fill(self, nodes, index, value):
        assert value == ADDRESS or re.fullmatch(r"lmi1\.[a-f0-9]{32}\.[a-f0-9]{64}|[0-9]{6}", value)
        fields = [n for n in nodes if n["class"] == "android.widget.EditText"]
        self.tap(fields[index])
        self.check_focus()
        self.call("shell", "-T", "sh", payload=("input text " + value + "\n").encode())
        if "mInputShown=true" in self.shell("dumpsys", "input_method"):
            self.check_focus()
            self.shell("input", "keyevent", "4")
        time.sleep(.6)

    def scroll_to(self, name):
        size = self.shell("wm", "size")
        w, h = map(int, re.findall(r"(\d+)x(\d+)", size)[-1])
        def visible(node):
            if label(node) != name or node["enabled"] != "true":
                return False
            x, y, u, v = map(int, re.findall(r"-?\d+", node["bounds"]))
            return 0 <= x < u <= w and .08 * h < y < v < .91 * h
        for attempt in range(4):
            try:
                rows = [node for node in self.screen(name, timeout=3) if visible(node)]
                if not rows:
                    raise RuntimeError("Missing QA screen target in visible region " + name)
            except RuntimeError as error:
                if attempt == 3 or "Missing QA screen" not in str(error):
                    raise
                self.check_focus()
                self.shell("input", "swipe", str(w // 2), str(h * 3 // 4), str(w // 2), str(h * 2 // 5), "550")
                time.sleep(.45)
                continue
            self.press(name, rows)
            return

    def exercise(self, ha, phone_recording=False):
        self.launch()
        for prompt in ("我知道了", "连接个人后端", "Home Assistant", "局域网 HTTP"):
            self.press(prompt)
        self.fill(self.screen("局域网加密配对码"), 0, ADDRESS)
        self.fill(self.screen("局域网加密配对码"), 1, ha.code)
        self.press("验证并查看车辆")
        warning = self.screen("使用局域网 HTTP？")
        assert contains(warning, ADDRESS)
        self.press("确认并配对", warning)
        preview = self.screen("确认授权范围", timeout=60)
        assert contains(preview, "模拟车 1") and contains(preview, "可控车")
        self.press("确认连接", preview)
        self.press("进入车辆")
        self.press("稍后设置")
        home = self.screen("基础车况")
        assert contains(home, "车图未授权") and contains(home, "模拟车 1")
        assert not any(contains(home, x) for x in ("车辆上报", "后端接收"))
        ha.foreground()
        self.check_focus()
        w, h = map(int, re.findall(r"(\d+)x(\d+)", self.shell("wm", "size"))[-1])
        self.shell("input", "swipe", str(w * 2 // 3), str(h // 6), str(w * 2 // 3), str(h // 2), "520")
        ha.manual()
        self.press("车图未授权")
        granted, denied = "后端已允许本机控车", "后端未允许本机控车"
        page = self.screen(granted)
        ha.away_from_home()
        self.check_focus()
        self.shell("input", "keyevent", "KEYCODE_HOME")
        ha.background()
        self.launch()
        ha.resumed()
        page = self.screen(granted)
        if ha.views:
            def check(rows, enabled):
                assert contains(rows, granted)
                names = [label(n) for n in rows]
                for name in ("车辆定位", "车图和媒体", "车辆控制", "里程能耗"):
                    index = names.index(name)
                    allowed = enabled or name in ("车辆控制", "里程能耗")
                    status = next(v for v in names[index + 1:] if v in ("已授权", "未授权", "待核实"))
                    assert status == ("已授权" if allowed else "未授权"), (name, status, enabled)
            check(page, False)
            for action in ("on", "off", "on"):
                ha.change(action)
                self.press("刷新授权", page)
                page = self.screen("授权已刷新。")
                check(page, action == "on")
            self.shell("am", "force-stop", PACKAGE)
            self.launch()
            home = self.screen("查看车辆位置")
            assert contains(home, "模拟车 1") and not contains(home, "车图未授权")
            assert not contains(home, "车辆定位未授权")
            if not phone_recording:
                self.press("我的", home)
                self.scroll_to("故障诊断")
                self.scroll_to("读取后端诊断")
                self.screen("读取后端诊断", also=("本车授权已核验",))
                assert ha.counts()["diagnostics/summary"] == 1
                print("PASS Android reads diagnostics for this pairing", flush=True)
            if phone_recording:
                self.press("我的", home)
                self.press("记录同步")
                self.screen("后端采集")
                ha.recorder_foreground()
                self.check_focus()
                self.shell("input", "keyevent", "KEYCODE_HOME")
                ha.recorded_in_background()
                self.launch()
                ha.recorder_foreground()
                assert not ha.counts()["control/submit"]
            return
        for action in ("offline", "online", "off", "on"):
            ha.change(action)
            self.press("刷新授权", page)
            # The pending badge alone is also shown during the asynchronous device read.
            page = (self.screen("刷新授权", also=("待核实", "零跑云暂时无法核实车辆权限", granted))
                    if action == "offline" else self.screen("授权已刷新。"))
            assert contains(page, denied if action == "off" else granted)
            if action == "offline":
                assert contains(page, "零跑云暂时无法核实车辆权限")
            else:
                statuses = [label(n) for n in page if label(n) in ("已授权", "未授权")]
                assert statuses[:2] == ["已授权", "未授权" if action == "off" else "已授权"]
        self.shell("am", "force-stop", PACKAGE)
        self.launch()
        home = self.screen("基础车况")
        assert contains(home, "模拟车 1") and not contains(home, "后端接收")
        assert not contains(home, "上报延迟") and not contains(home, "车辆上报")
        for _ in range(5):
            if any(label(n) == "鸣笛寻车" and n["enabled"] == "true" for n in home):
                break
            home = self.screen("基础车况")
        else:
            raise AssertionError("A delayed parked report must allow automatic backend preflight")
        assert not contains(home, "上报延迟") and not contains(home, "请先刷新车况")
        self.press("车窗", home)
        choices = self.screen("微开")
        assert contains(choices, "半开") and contains(choices, "全关")
        self.press("全关", choices)  # already selected on the synthetic C10
        home = self.screen("鸣笛寻车")
        assert ha.counts()["pair"] == 1 and not ha.counts()["control/submit"]
        self.press("鸣笛寻车", home)
        confirm = self.screen("确认发送")
        assert contains(confirm, "后端会在发送前自动查询车况")
        if any(n["class"] == "android.widget.EditText" for n in confirm):
            self.fill(confirm, 0, ha.pin)
        self.press("确认发送")


def run(app, options, work, fixture):
    device = Emulator(options)
    apk = build(app, work, old_phone_recording=options.phone_recording)
    # Never replace an installation or a reverse mapping, even if another run started during the build.
    assert not device.shell("pm", "path", PACKAGE, check=False)
    assert "Success" in device.call("install", "--no-streaming", "-t", apk)
    try:
        device.call("reverse", "--no-rebind", PORT, PORT)
        try:
            with fixture(options, work, "android") as ha:
                if options.phone_recording:
                    device.shell("pm", "grant", PACKAGE, "android.permission.POST_NOTIFICATIONS")
                device.exercise(ha, options.phone_recording)
        finally:
            device.call("reverse", "--remove", PORT)
    finally:
        assert "Success" in device.call("uninstall", PACKAGE)
