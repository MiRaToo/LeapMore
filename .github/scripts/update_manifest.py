"""Generate the native update feed from the three verified website packages."""
import hashlib
import json
import os
import shutil
import subprocess
from pathlib import Path
import plistlib
import re
import sys
import zipfile

PLATFORMS = {"apk": "android", "ipa": "ios", "hap": "openharmony"}


def identity(path):
    suffix = path.suffix.lower()
    if suffix == ".apk":
        sdk = Path(os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT") or "/nonexistent")
        tools = sorted(sdk.glob("build-tools/*/aapt2"), reverse=True)
        aapt = shutil.which("aapt2") or (tools[0] if tools else None)
        if aapt:
            output = subprocess.check_output([aapt, "dump", "badging", path], text=True, timeout=30)
            line = next(line for line in output.splitlines() if line.startswith("package:"))
            fields = dict(re.findall(r"(\w+)='([^']*)'", line))
            return fields["versionName"], int(fields["versionCode"])
    with zipfile.ZipFile(path) as archive:
        if suffix == ".ipa":
            names = [n for n in archive.namelist() if re.fullmatch(r"Payload/[^/]+\.app/Info\.plist", n)]
        elif suffix == ".hap":
            names = ["module.json"]
        else:
            # SDK-free runner. The same package.json sets versionCode and this asset.
            names = ["assets/public/leapmore-build.json"]
        if len(names) != 1 or archive.getinfo(names[0]).file_size > 1024 * 1024:
            raise ValueError(f"Missing or ambiguous build identity in {path.name}")
        data = archive.read(names[0])
        if suffix == ".ipa":
            plist = plistlib.loads(data)
            return plist["CFBundleShortVersionString"], int(plist["CFBundleVersion"])
        if suffix == ".hap":
            info = json.loads(data)["app"]
            return info["versionName"], info["versionCode"] - 1_000_000
        info = json.loads(data)
        return info["version"], info["buildNumber"]


def generate(directory, release):
    tag = release["tag_name"]
    if not re.fullmatch(r"v\d+\.\d+\.\d+", tag) or release.get("draft") or release.get("prerelease"):
        raise ValueError("Expected a stable public release")
    packages = {}
    for path in sorted(directory.iterdir()):
        platform = PLATFORMS.get(path.suffix.lower().lstrip("."))
        if not platform:
            continue
        if platform in packages or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._+-]*", path.name):
            raise ValueError(f"Unexpected download {path.name}")
        with path.open("rb") as package:
            checksum = hashlib.sha256()
            for part in iter(lambda: package.read(1024 * 1024), b""):
                checksum.update(part)
            digest = checksum.hexdigest()
        if not any(a["name"] == path.name and a.get("digest") == "sha256:" + digest for a in release["assets"]):
            raise ValueError(f"Package differs from release: {path.name}")
        version, build = identity(path)
        if "v" + version != tag or type(build) is not int or not 0 < build < 2**31:
            raise ValueError(f"Package version/build mismatch: {path.name}")
        packages[platform] = {"name": path.name, "buildNumber": build, "revision": digest[:16]}
    if set(packages) != set(PLATFORMS.values()):
        raise ValueError("Expected one installer per platform")
    return {"tag": tag, "notes": (release.get("body") or "").strip(), "packages": packages}


if __name__ == "__main__":
    release = json.load(sys.stdin)
    directory = Path("downloads")
    target = directory / "latest.json"
    if re.fullmatch(r"v\d+\.\d+\.\d+", release["tag_name"]) and tuple(map(int, release["tag_name"][1:].split("."))) >= (0, 2, 1):
        feed = generate(directory, release)
        target.write_text(json.dumps(feed, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    else:
        # An intentional rollback to packages that predate the feed.
        target.unlink(missing_ok=True)
