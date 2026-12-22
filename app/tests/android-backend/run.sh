#!/usr/bin/env bash
# macOS arm64. Run from app/ with the dedicated SDK and a prebuilt Debug APK.
set -euo pipefail
: "${ANDROID_HOME:?}" "${JAVA_HOME:?}" "${LEAPMORE_PYTHON:?}"
export LEAPMORE_SERVICE_ROOT="${LEAPMORE_SERVICE_ROOT:-$PWD/../../LeapToHA}"
export PATH="$ANDROID_HOME/platform-tools:$JAVA_HOME/bin:$PATH"
if lsof -nP -iTCP:5686 -iTCP:5658 -iTCP:5659 -sTCP:LISTEN; then exit 1; fi
work="$(mktemp -d /private/tmp/LeapMore-AndroidPair.XXXXXX)"
printf '临时目录 %s\n' "$work"
export TMPDIR="$work/tmp" HOME="$work/home" LEAPMORE_ANDROID_EVIDENCE="$work/report"
export ANDROID_USER_HOME="$HOME/.android" ANDROID_SDK_HOME="$HOME"
export ANDROID_EMULATOR_HOME="$ANDROID_USER_HOME" ANDROID_AVD_HOME="$ANDROID_USER_HOME/avd"
export ANDROID_SDK_ROOT="$ANDROID_HOME" AVD_NAME=LeapMorePairAVD ANDROID_SERIAL=emulator-5658
export XDG_CONFIG_HOME="$HOME/.config" XDG_CACHE_HOME="$HOME/.cache" XDG_DATA_HOME="$HOME/.local/share"
export ANDROID_ADB_SERVER_PORT=5686 ADB_SERVER_SOCKET=tcp:127.0.0.1:5686
export ADB_USB=0 ADB_LIBUSB=0 ADB_MDNS=0 ADB_MDNS_AUTO_CONNECT=0 ADB_LOCAL_TRANSPORT_MAX_PORT=1
mkdir -p "$TMPDIR" "$ANDROID_AVD_HOME"
printf 'no\n' | JAVA_TOOL_OPTIONS="-Duser.home=$HOME" "$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager" \
  create avd -n "$AVD_NAME" -k 'system-images;android-36;default;arm64-v8a' -d pixel_4
# Reserve 6 GiB of guest data for this test instead of the SDK's 10 GiB default.
config="$ANDROID_AVD_HOME/$AVD_NAME.avd/config.ini"
sed -i '' 's/^disk\.dataPartition\.size[[:space:]]*=.*/disk.dataPartition.size=6G/' "$config"
grep -q '^disk\.dataPartition\.size=6G$' "$config"
env -u ADB_SERVER_SOCKET adb -L tcp:5686 nodaemon server > "$work/adb.log" 2>&1 &
server_pid=$!
cleanup_pair_test() {
  if [ -n "${emu_pid:-}" ]; then
    kill "$emu_pid" 2>/dev/null || true
    wait "$emu_pid" 2>/dev/null || true
  fi
  kill "$server_pid" 2>/dev/null || true
  wait "$server_pid" 2>/dev/null || true
}
trap cleanup_pair_test EXIT
sleep 1
test "$(lsof -nP -t -iTCP@127.0.0.1:5686 -sTCP:LISTEN)" = "$server_pid"
adb server-status | grep 'usb_backend: USB_DISABLED'
adb server-status | grep 'mdns_backend: MDNS_DISABLED'
test -z "$(adb devices | tail -n +2)"
"$ANDROID_HOME/emulator/emulator" -avd "$AVD_NAME" -ports 5658,5659 \
  -adb-path "$ANDROID_HOME/platform-tools/adb" -no-snapshot -no-window -no-audio -no-boot-anim \
  -no-passive-gps -no-metrics -no-location-ui -crash-report-mode disabled -no-sim \
  -camera-front none -camera-back none -gpu swiftshader -cores 2 -memory 2048 -partition-size 6144 \
  -feature -Wifi -feature -WiFiPacketStream -feature -NetsimWebUi -feature -NetsimCliUi \
  -network-user-mode-options restrict=on,ipv6=off -wifi-user-mode-options restrict=on,ipv6=off \
  -dns-server 127.0.0.1 > "$work/emulator.log" 2>&1 &
emu_pid=$!
pair_test_shell() { adb -s "$ANDROID_SERIAL" shell "$@"; }
for i in $(seq 1 90); do
  if ! kill -0 "$emu_pid" 2>/dev/null; then
    tail -10 "$work/emulator.log" >&2
    exit 1
  fi
  if [ "$(pair_test_shell getprop sys.boot_completed 2>/dev/null)" = 1 ]; then break; fi
  sleep 1
done
test "$(pair_test_shell getprop sys.boot_completed)" = 1
test "$(pair_test_shell getprop ro.boot.qemu)" = 1
test "$(pair_test_shell getprop ro.boot.qemu.avd_name)" = "$AVD_NAME"
pair_test_shell cmd connectivity airplane-mode enable
pair_test_shell svc wifi disable
pair_test_shell svc data disable
pair_test_shell wm dismiss-keyguard
sleep 1
"$LEAPMORE_PYTHON" -I -B tests/android-backend/verify.py
if [ "${LEAPMORE_ANDROID_INSTRUMENTED:-0}" = 1 ]; then
  test "$(pair_test_shell getprop ro.boot.qemu)" = 1
  test "$(pair_test_shell getprop ro.boot.qemu.avd_name)" = "$AVD_NAME"
  # The revoked-device regression intentionally leaves an expired pairing in the
  # vault. The foreground-service tests simulate a separate fresh direct login.
  test "$(pair_test_shell pm clear com.leapmore.app)" = Success
  adb -s "$ANDROID_SERIAL" install -t android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
  pair_test_shell am instrument -w -r -e widgetSnapshots true com.leapmore.app.test/androidx.test.runner.AndroidJUnitRunner > "$work/instrumented.log"
  ! grep -q '^INSTRUMENTATION_STATUS_CODE: -[34]' "$work/instrumented.log" || exit 1
  grep -E '^OK \([0-9]+ tests\)' "$work/instrumented.log" | tee "$work/report/instrumented.txt"
fi
