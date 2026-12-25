"""Exercise the mirror without contacting GitHub or GitCode."""
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import sync_gitcode as mirror


def sample():
    files = ["LeapMore-v0.2.1-" + suffix for suffix in
             ("android.apk", "ios.ipa", "harmonyos-unsigned.hap", "source.zip")] + ["SHA256SUMS"]
    return dict(tag_name="v0.2.1", name="LeapMore v0.2.1", draft=False, prerelease=False,
                body="发布说明", assets=[
                    dict(name=name, state="uploaded", digest="sha256:" + str(i)*64,
                         browser_download_url=mirror.SOURCE + "v0.2.1/" + name)
                    for i, name in enumerate(files)])


def existing():
    return dict(tag_name="v0.2.1", name="LeapMore v0.2.1", release_status="latest", body="发布说明",
                assets=[dict(type="attach", id=i, name=a["name"], digest=a["digest"],
                             browser_download_url=mirror.REMOTE + "/releases/download/v0.2.1/" + a["name"])
                        for i, a in enumerate(sample()["assets"])])


class MirrorTests(unittest.TestCase):
    @patch.object(mirror, "BACKEND", True)
    def test_backend_requires_release_set(self):
        release = sample()
        tag = release["tag_name"]
        files = ["SHA256SUMS", f"LeapToHA-{tag}-HomeAssistant.zip"] + [
            f"LeapMore-{tag}-{suffix}" for suffix in
            ("Docker.zip", "ModelScope.zip", "ModelScope-Upload.zip", "ModelScope-Setup.html")]
        release["assets"] = [dict(release["assets"][0], name=name,
                                  browser_download_url=mirror.SOURCE + tag + "/" + name) for name in files]
        self.assertEqual(set(mirror.select(release)), set(files))
        for assets in (release["assets"][:-1], release["assets"] + sample()["assets"]):
            with self.assertRaises(ValueError):
                mirror.select(dict(release, assets=assets))
        self.api.assert_not_called()

    def setUp(self):
        self.enterContext(patch.dict(os.environ, GITCODE_TOKEN="synthetic"))
        for key in ("api", "call", "verify_tag", "download", "generate", "upload"):
            setattr(self, key, self.enterContext(patch.object(mirror, key)))
        self.call.return_value = [existing()]
        self.api.return_value = existing()

    def test_incomplete_draft_ambiguous_and_untrusted_releases_do_not_write(self):
        for bad in [dict(draft=True), dict(prerelease=True), dict(tag_name="../outside"),
                    dict(assets=sample()["assets"][1:]),
                    dict(assets=sample()["assets"] + [sample()["assets"][0]])]:
            with self.assertRaises(ValueError):
                mirror.sync(dict(sample(), **bad))
        for key, value in [("browser_download_url", "https://example.org/other"),
                           ("digest", None), ("state", "new")]:
            release = sample()
            release["assets"][0][key] = value
            with self.assertRaises(ValueError):
                mirror.sync(release)
        self.api.assert_not_called()
        self.verify_tag.assert_not_called()

    def test_first_sync(self):
        self.api.return_value = None
        self.verify_tag.return_value = "a" * 40
        mirror.sync(sample())
        self.api.assert_called_with("POST", "", dict(name="LeapMore v0.2.1", body="发布说明",
            target_commitish="a"*40, tag_name="v0.2.1", release_status="latest"))
        self.assertEqual(self.upload.call_count, 5)
        self.call.assert_called_once_with("GET", mirror.API + "?direction=desc&per_page=30")

    def test_repeat_is_read_only(self):
        mirror.sync(sample())
        self.api.assert_called_once_with("GET", "/tags/v0.2.1", missing=True)
        self.download.assert_not_called()
        self.upload.assert_not_called()

    @patch.object(mirror.time, "sleep")
    def test_unusable_public_download_is_rejected(self, sleep):
        self.call.return_value[0]["assets"][0]["browser_download_url"] = "https://example.org/"
        with self.assertRaisesRegex(ValueError, "Public GitCode"):
            mirror.sync(sample())

    def test_body_change_only(self):
        mirror.sync(dict(sample(), body="更新说明"))
        self.api.assert_called_with("PATCH", "/v0.2.1", dict(
            name="LeapMore v0.2.1", release_status="latest", body="更新说明"))
        self.upload.assert_not_called()

    def test_replace_ios_only(self):
        remote = existing()
        remote["assets"][1]["digest"] = "sha256:" + "b"*64
        self.api.return_value = remote
        mirror.sync(sample())
        self.assertEqual(self.upload.call_count, 1)
        self.assertEqual(self.upload.call_args.args[1].name, "LeapMore-v0.2.1-ios.ipa")
        self.api.assert_called_with("DELETE", "/v0.2.1/attach_files/1")

    def test_failed_download_prevents_creation(self):
        self.api.return_value = None
        self.download.side_effect = ValueError("Checksum mismatch")
        with self.assertRaisesRegex(ValueError, "Checksum"):
            mirror.sync(sample())
        self.verify_tag.assert_called_once()
        self.upload.assert_not_called()

    def test_missing_mirror_tag_blocks_all_writes(self):
        with patch.object(mirror, "git", side_effect=["a"*40, "", ""]):
            self.verify_tag.side_effect = original_verify_tag
            with self.assertRaisesRegex(RuntimeError, "not mirrored"):
                mirror.sync(sample())
        self.api.assert_not_called()
        self.download.assert_not_called()

    def test_annotated_tag_uses_peeled_commit(self):
        refs = "b"*40 + "\trefs/tags/v0.2.1\n" + "a"*40 + "\trefs/tags/v0.2.1^{}"
        with patch.object(mirror, "git", side_effect=["a"*40, "", refs]):
            self.assertEqual(original_verify_tag("v0.2.1"), "a"*40)

    def test_conflicting_tag_is_never_moved(self):
        with patch.object(mirror, "git", side_effect=["a"*40, "", "b"*40 + "\trefs/tags/v0.2.1"]) as git:
            with self.assertRaisesRegex(ValueError, "Conflicting"):
                original_verify_tag("v0.2.1")
            self.assertEqual(git.call_count, 3)

    def test_failed_replacement_attempts_rollback(self):
        old = existing()
        self.api.side_effect = [old, None, None]
        self.upload.side_effect = [RuntimeError("interrupted"), None]
        with self.assertRaisesRegex(RuntimeError, "interrupted"):
            mirror.replace("v0.2.1", Path(old["assets"][0]["name"]), old["assets"][0])
        self.assertEqual(self.upload.call_count, 2)

    def test_upload_only_passes_presigned_headers(self):
        self.api.return_value = dict(url="https://storage.example/file", headers={"x-obs-acl": "fixture"})
        with tempfile.TemporaryDirectory() as tmp:
            file = Path(tmp, "test.ipa")
            file.write_bytes(b"ipa")
            original_upload("v0.2.1", file)
        self.call.assert_called_once_with("PUT", "https://storage.example/file", b"ipa",
                                          {"x-obs-acl": "fixture"})


original_verify_tag = mirror.verify_tag
original_upload = mirror.upload

if __name__ == "__main__":
    unittest.main()
