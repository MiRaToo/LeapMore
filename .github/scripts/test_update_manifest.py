import hashlib
import json
from pathlib import Path
import plistlib
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import zipfile

from update_manifest import generate


class UpdateFeedTest(unittest.TestCase):
    @patch.dict("os.environ", {"ANDROID_HOME": "/nonexistent"})
    @patch("shutil.which", return_value=None)
    def test_replacing_only_ios(self, _which):
        with TemporaryDirectory() as temp:
            folder = Path(temp)
            release = {"tag_name": "v0.2.1", "assets": []}

            def package(name, entry, data):
                path = folder / name
                with zipfile.ZipFile(path, "w") as archive:
                    archive.writestr(entry, data)
                digest = hashlib.sha256(path.read_bytes()).hexdigest()
                release["assets"] = [a for a in release["assets"] if a["name"] != name]
                release["assets"].append({"name": name, "digest": "sha256:" + digest})

            def ios(build):
                package("ios.ipa", "Payload/App.app/Info.plist", plistlib.dumps(
                    {"CFBundleVersion": str(build), "CFBundleShortVersionString": "0.2.1"}, fmt=plistlib.FMT_BINARY))

            package("android.apk", "assets/public/leapmore-build.json", json.dumps({"version": "0.2.1", "buildNumber": 38}))
            package("harmony.hap", "module.json", json.dumps({"app": {"versionName": "0.2.1", "versionCode": 1000038}}))
            ios(38)
            old = generate(folder, release)["packages"]
            ios(39)
            new = generate(folder, release)["packages"]
            self.assertEqual({k: v["buildNumber"] for k, v in new.items()}, {"ios": 39, "android": 38, "openharmony": 38})
            self.assertNotEqual(old.pop("ios")["revision"], new.pop("ios")["revision"])
            self.assertEqual(old, new)
            with self.assertRaises(ValueError):
                generate(folder, {**release, "tag_name": "v0.2.2"})
            (folder / "ios.ipa").write_bytes(b"incomplete replacement")
            with self.assertRaises(ValueError):
                generate(folder, release)


if __name__ == "__main__":
    unittest.main()
