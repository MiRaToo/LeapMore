"""Repeat a synthetic HA pairing on existing simulators without touching the user's App."""
from argparse import ArgumentParser
from collections import Counter
from contextlib import contextmanager
import json
import os
from pathlib import Path
import signal
import socket
from subprocess import Popen, TimeoutExpired
import tempfile
import time

APP = Path(__file__).resolve().parents[2]
STEPS = (
    ("offline", signal.SIGHUP, "HA test vehicle list offline"),
    ("online", signal.SIGHUP, "HA test vehicle list online"),
    ("off", signal.SIGUSR1, "HA same device control off"),
    ("on", signal.SIGUSR2, "HA same device control on"),
)
VIEW_STEPS = (
    ("on", signal.SIGUSR2, "HA same device views on"),
    ("off", signal.SIGUSR1, "HA same device views off"),
    ("on", signal.SIGUSR2, "HA same device views on"),
)


def wait_for(test, seconds, message):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        if result := test():
            return result
        time.sleep(0.2)
    raise RuntimeError(message)


class TestHA:
    def __init__(self, work, server, ticket, views):
        self.views = views
        self.steps = VIEW_STEPS if views else STEPS
        self.log = work / "ha.log"
        self.server = server
        self.index = 0
        assert ticket["url"] == "http://127.0.0.1:18123" and ticket["lan"]
        assert "ha_token" not in ticket and not ticket.get("history_only")
        self.code = ticket["code"]
        self.pin = ticket["pin"]
        assert self.code.startswith("lmi1.") and self.pin.isdigit() and len(self.pin) == 6

    def events(self):
        assert self.server.poll() is None, "test HA stopped"
        lines = self.log.read_text(errors="replace").splitlines()
        return [json.loads(line[9:]) for line in lines if line.startswith("LAN_TEST ") and line.endswith("}")]

    def counts(self):
        return Counter(event["op"] for event in self.events())

    def foreground(self):
        def cadence():
            times = [event["at_ms"] for event in self.events() if event.get("view")]
            return next((b - a for a, b in zip(times, times[1:]) if 5000 <= b - a <= 9500), 0)
        wait_for(cadence, 16, "no foreground renewal at six seconds")
        print("PASS native foreground renewal", cadence(), "ms", flush=True)
        self.home_end = len(self.events())

    def manual(self):
        def forced():
            return [e for e in self.events()[self.home_end:] if e.get("view") and e.get("refresh")]
        wait_for(forced, 8, "the refresh button did not request an upstream read")
        assert len(forced()) == 1 and not self.counts()["control/submit"]
        print("PASS native manual refresh requested a fresh frame without a command", flush=True)

    def away_from_home(self):
        # Wait for two new reads while the native app is showing its access page.
        start = len(self.events())
        def new_reads():
            return [e["at_ms"] for e in self.events()[start:] if e.get("view")]
        wait_for(lambda: len(new_reads()) >= 2, 18, "no foreground renewal away from home")
        gap = new_reads()[1] - new_reads()[0]
        assert 5000 <= gap <= 9500, gap
        assert not any(e.get("end_view") for e in self.events()[self.home_end:])
        self.background_start = len(self.events())
        print("PASS native navigation kept the same view", gap, "ms", flush=True)

    def background(self):
        def released():
            return any(e.get("end_view") for e in self.events()[self.background_start:])
        wait_for(released, 8, "native app did not release its view on backgrounding")
        start = len(self.events())
        time.sleep(6.5)
        assert not any(e.get("view") for e in self.events()[start:])
        self.background_end = len(self.events())
        # Both timestamps come from the same simulated host, independent of
        # the launcher's Python/monotonic epoch. Include the launcher overhead.
        self.resume_start = next(e["at_ms"] for e in self.events()[self.background_start:]
                                 if e.get("end_view")) + 6500
        print("PASS returning to the launcher stopped foreground polling", flush=True)

    def resumed(self):
        def resumed_reads():
            return [e for e in self.events()[self.background_end:] if e.get("view")]
        try:
            wait_for(resumed_reads, 14, "returning to the access page did not resume foreground reads")
        finally:
            trace = [(e["at_ms"] - self.resume_start, "end" if e["end_view"] else "view" if e["view"] else "read")
                     for e in self.events()[self.background_end:] if e["op"] == "state"]
            print("Native resume (ms, state request)", trace, flush=True)
        assert trace[0][1] == "view" and trace[0][0] < 5000, "resume waited for the next scheduled poll"
        assert self.counts()["pair"] == 1 and not self.counts()["control/submit"]
        print("PASS resume outside home, same pairing, no controls", flush=True)

    def recorder_foreground(self):
        start = len(self.events())
        def samples():
            return [e for e in self.events()[start:] if e.get("view")]
        wait_for(lambda: len(samples()) >= 2, 18, "recorder did not take over the foreground cadence")
        first, second = samples()[:2]
        gap = second["at_ms"] - first["at_ms"]
        assert 5000 <= gap <= 9500, gap
        assert not any(e["op"] == "state" and not e.get("view") for e in self.events()[start:])
        self.last_recorded = second["at_ms"]
        self.background_start = len(self.events())
        print("PASS phone recording owns one foreground read every", gap, "ms", flush=True)

    def recorded_in_background(self):
        self.background()
        def reads():
            return [e for e in self.events()[self.background_end:] if e["op"] == "state"]
        wait_for(reads, 66, "parked recording did not continue on the launcher")
        row = reads()[0]
        gap = row["at_ms"] - self.last_recorded
        assert not row["view"] and not row["end_view"] and 57000 <= gap <= 69000, (row, gap)
        print("PASS parked background recording continued after", gap, "ms, no fast view", flush=True)
        self.background_end = len(self.events())
        self.resume_start = row["at_ms"]

    def change(self, action):
        expected, change_signal, label = self.steps[self.index]
        assert expected == action
        assert self.counts()["pair"] == 1
        assert not self.counts()["control/submit"]
        previous = self.log.stat().st_size
        self.server.send_signal(change_signal)
        wait_for(lambda: label.encode() in self.log.read_bytes()[previous:], 12, "HA edit failed")
        self.index += 1
        print("PASS HA test device", action, flush=True)

    def verify(self, *, diagnostics=True):
        assert self.index == len(self.steps)
        assert hasattr(self, "background_end"), "background check did not run"
        assert [event.get("phone_key_present") for event in self.events() if event["op"] == "pair"] == [True], (
            "expected a single pairing with the native installation public key")
        print("PASS native installation key included in the first pairing", flush=True)
        if self.views:
            counts = self.counts()
            assert counts["pair"] == 1 and counts["devices/access"] >= len(self.steps)
            assert counts["state"] >= 2 and counts["vehicles"] >= 4
            if diagnostics:
                assert counts["diagnostics/summary"] == 1
                print("PASS one read-only diagnostic summary on this registration", flush=True)
            assert not any(item.startswith(("control/", "bluetooth/", "devices/revoke")) for item in counts)
            print("PASS same registration, read-only requests", {k: counts[k] for k in (
                "pair", "vehicles", "state", "devices/access", "control/submit", "bluetooth/authorize")}, flush=True)
            return
        wait_for(lambda: self.counts()["control/status"], 15, "no simulated control receipt")
        counts = self.counts()
        assert "HA test delayed first device switch" in self.log.read_text(errors="replace")
        assert "HA test report fresh" not in self.log.read_text(errors="replace")
        assert counts["pair"] == counts["control/submit"] == 1
        assert counts["state"] >= 2 and counts["devices/access"] >= 4
        assert counts["history/v1/bootstrap"] and counts["history/v1/pull"]
        assert not any(item.startswith(("bluetooth/", "media/", "devices/revoke")) for item in counts)
        print("PASS synthetic requests", {k: counts[k] for k in (
            "pair", "state", "devices/access", "control/submit", "control/status", "bluetooth/authorize")}, flush=True)


@contextmanager
def fixture(options, work, platform):
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        probe.bind(("127.0.0.1", 18123))
    credentials = work / "invitation.json"
    origin = "capacitor://localhost" if platform == "ios" else "http://127.0.0.1:5200"
    command = [str(options.ha_python.absolute()), "-B", "-u", "tools/check_app_ha.py", "--serve",
               "--origin", origin, "--credentials", str(credentials), "--duration", "600",
               "--lan"]
    command.extend(["--view-edits"] if options.views else ["--control-edits", "--slow-device-access", "--stale-report"])
    env = {"HOME": str(work), "TMPDIR": str(work), "PATH": os.environ["PATH"]}
    with (work / "ha.log").open("wb") as log:
        proc = Popen(command, cwd=options.service, env=env, stdout=log, stderr=log)
        try:
            wait_for(lambda: credentials.exists() or proc.poll() is not None, 75, "HA fixture start timed out")
            assert proc.poll() is None and not credentials.is_symlink(), "HA fixture failed"
            assert credentials.stat().st_mode & 0o777 == 0o600
            ha = TestHA(work, proc, json.loads(credentials.read_text()), options.views)
            yield ha
            ha.verify(diagnostics=not (platform == "android" and options.phone_recording))
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(10)
                except TimeoutExpired:
                    proc.kill()
                    proc.wait()


def main():
    if not __debug__:
        raise SystemExit("Assertions are required. Run without -O.")
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--service", type=Path, default=APP.parent.parent / "LeapToHA")
    parser.add_argument("--ha-python", type=Path, required=True)
    parser.add_argument("--platform", choices=["android", "ios", "both"], default="both")
    parser.add_argument("--android-avd", default="LeapMore_API_35")
    parser.add_argument("--serial", default="emulator-5738")
    parser.add_argument("--adb-port", type=int, default=5786)
    parser.add_argument("--ios-device", default="LeapMore UI · iPhone 17")
    parser.add_argument("--swift-cache", type=Path)
    parser.add_argument("--views", action="store_true",
                        help="Check location and media on the original test pairing without sending a command")
    parser.add_argument("--phone-recording", action="store_true",
                        help="Also measure a full parked recording interval on the Android launcher")
    args = parser.parse_args()
    if args.phone_recording and (not args.views or args.platform == "ios"):
        parser.error("--phone-recording requires --views with Android")
    args.service = args.service.resolve(strict=True)
    assert (args.service / "tools/check_app_ha.py").is_file() and args.ha_python.is_file()
    os.umask(0o077)
    for platform in (("android", "ios") if args.platform == "both" else (args.platform,)):
        if platform == "android":
            from android_qa import run
        else:
            from ios_qa import run
        print("Starting", platform, "simulator test", flush=True)
        with tempfile.TemporaryDirectory(prefix="leapmore-sim-") as directory:
            run(APP, args, Path(directory).resolve(), fixture)
        outcome = ("location and media on/off/on, same pairing after relaunch" if args.views else
                   "isolated pairing, cloud recovery, control off/on, cold launch, delayed parked report and simulated receipt")
        print("PASS", platform, outcome, flush=True)


if __name__ == "__main__":
    main()
