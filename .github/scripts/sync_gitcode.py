"""Publish verified attachments after GitCode has mirrored the GitHub release tag."""
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
from urllib.error import HTTPError
from urllib.parse import urlencode, urlsplit
from urllib.request import build_opener, HTTPRedirectHandler, Request

from update_manifest import generate, PLATFORMS

BACKEND = os.environ.get("SYNC_COMPANION") == "1"
REPO = "ha-leapmotor-cn" if BACKEND else "LeapMore"
PROJECT = "MiraRato/" + REPO
REMOTE = "https://gitcode.com/" + PROJECT
API = "https://api.gitcode.com/api/v5/repos/" + PROJECT + "/releases"
UPSTREAM = "https://github.com/MiRaToo/" + REPO
SOURCE = UPSTREAM + "/releases/download/"


class PendingTag(RuntimeError):
    """The GitCode read-only mirror has not fetched this release yet."""


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def call(method, url, data=None, headers=None, missing=False):
    req = Request(url, method=method, data=data, headers=headers or {})
    try:
        with build_opener(NoRedirect()).open(req, timeout=150) as result:
            body = result.read()
    except HTTPError as exc:
        if missing and exc.code == 404:
            return None
        # Never log a signed URL, authentication header, or upload callback.
        raise RuntimeError(f"{method} {urlsplit(url).hostname} HTTP {exc.code}") from None
    if method not in ("PUT", "DELETE") and body:
        return json.loads(body)


def api(method, path, data=None, missing=False):
    headers = {"Authorization": "Bearer " + os.environ["GITCODE_TOKEN"],
               "Content-Type": "application/json"}
    return call(method, API + path, json.dumps(data).encode() if data else None, headers, missing)


def git(*args):
    return subprocess.check_output(["git", *args], text=True).strip()


def remote_tag(url, ref):
    refs = {r: h for h, r in (line.split() for line in git(
        "ls-remote", url + ".git", ref, ref + "^{}").splitlines())}
    return refs.get(ref + "^{}", refs.get(ref))


def verify_tag(tag):
    ref = "refs/tags/" + tag
    if BACKEND:
        # Never check out or run companion code in the job holding the mirror token.
        sha = remote_tag(UPSTREAM, ref)
        if not sha or not re.fullmatch(r"[a-f0-9]{40}", sha):
            raise ValueError("Missing GitHub backend tag")
    else:
        sha = git("rev-parse", "--verify", ref + "^{commit}")
        git("merge-base", "--is-ancestor", sha, "HEAD")
    # GitCode manages Git refs for this read-only GitHub mirror (CH.00905403).
    # Publishing against main while it is behind would associate the wrong source.
    previous = remote_tag(REMOTE, ref)
    if not previous:
        raise PendingTag(f"GitCode has not mirrored {tag} yet. The next scheduled run will retry.")
    if previous != sha:
        raise ValueError(f"Conflicting GitCode tag {tag}, refusing to publish")
    print("GitCode release commit", sha)
    return sha


def select(release):
    tag = release["tag_name"]
    if not re.fullmatch(r"v\d+\.\d+\.\d+", tag) or release["draft"] or release["prerelease"]:
        raise ValueError("A stable published release is required")
    selected = {}
    backend_assets = {f"LeapToHA-{tag}-HomeAssistant.zip", "SHA256SUMS"} | {
        f"LeapMore-{tag}-{suffix}" for suffix in
        ("Docker.zip", "ModelScope.zip", "ModelScope-Upload.zip", "ModelScope-Setup.html")}
    for asset in release["assets"]:
        name = asset["name"]
        ext = name.rsplit(".", 1)[-1].lower()
        if BACKEND and name not in backend_assets:
            raise ValueError("Unexpected backend asset")
        if not BACKEND and ext not in PLATFORMS and name not in ("SHA256SUMS", f"LeapMore-{tag}-source.zip"):
            continue
        if (name in selected or asset.get("state") != "uploaded" or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.+-]*", name)
                or asset["browser_download_url"] != SOURCE + tag + "/" + name
                or not re.fullmatch(r"sha256:[a-f0-9]{64}", asset.get("digest") or "")):
            raise ValueError("Unverified GitHub asset")
        selected[name] = asset["digest"]
    if BACKEND:
        if selected.keys() != backend_assets:
            raise ValueError("Incomplete backend release")
        return selected
    for ext in PLATFORMS:
        files = [n for n in selected if n.lower().endswith("." + ext)]
        current = [n for n in files if not re.search(r"-build\d+\b", n, re.I)] or files
        if len(current) != 1:
            raise ValueError(f"Expected one current {ext}")
        for name in set(files) - set(current):
            del selected[name]
    return selected


def download(url, file, digest):
    subprocess.run(["curl", "--fail", "--location", "--silent", "--show-error", "--retry", "3",
                    "--proto", "=https", "--max-time", "180", "--output", str(file), url], check=True)
    if "sha256:" + hashlib.sha256(file.read_bytes()).hexdigest() != digest:
        raise ValueError("Checksum mismatch for " + file.name)


def upload(tag, file):
    target = api("GET", f"/{tag}/upload_url?" + urlencode({"file_name": file.name}))
    parsed = urlsplit(target["url"])
    if parsed.scheme != "https" or not parsed.hostname:
        raise ValueError("Invalid GitCode upload destination")
    call("PUT", target["url"], file.read_bytes(), target["headers"])


def attachments(release):
    return {a["name"]: a for a in (release or {}).get("assets", []) if a.get("type") == "attach"}


def replace(tag, path, old):
    if not old:
        upload(tag, path)
        return
    # Only replace the exact file, after retaining a verified copy for rollback.
    if not re.fullmatch(r"sha256:[a-f0-9]{64}", old.get("digest") or ""):
        raise ValueError("Cannot safely replace an unverified attachment")
    with tempfile.TemporaryDirectory() as tmp:
        backup = Path(tmp) / path.name
        download(f"{REMOTE}/releases/download/{tag}/{path.name}", backup, old["digest"])
        current = attachments(api("GET", "/tags/" + tag)).get(path.name)
        if not current or current.get("id") != old["id"] or current.get("digest") != old["digest"]:
            raise ValueError("GitCode attachment changed during verification")
        api("DELETE", f"/{tag}/attach_files/{int(old['id'])}")
        try:
            upload(tag, path)
        except Exception:
            if path.name not in attachments(api("GET", "/tags/" + tag)):
                upload(tag, backup)
            raise


def verify_public(tag, wanted):
    for delay in (0, 4, 10, 20, 40):
        time.sleep(delay)
        listing = call("GET", API + "?direction=desc&per_page=30")
        release = next((r for r in listing if r["tag_name"] == tag), None)
        assets = attachments(release)
        if (release and not release.get("draft") and not release.get("prerelease")
                and release.get("release_status") not in ("draft", "pre")
                and all(assets.get(n, {}).get("digest") == digest
                        and assets[n].get("state") in (None, "uploaded")
                        and assets[n].get("browser_download_url") == f"{REMOTE}/releases/download/{tag}/{n}"
                        for n, digest in wanted.items())):
            print("Public GitCode list verified:", tag, *sorted(wanted))
            return
    raise ValueError("Public GitCode release missing or digest mismatch")


def sync(release):
    wanted = select(release)
    if not os.environ.get("GITCODE_TOKEN"):
        raise ValueError("Set the GITCODE_TOKEN repository secret")
    tag = release["tag_name"]
    data = {"name": release["name"] or tag, "body": release["body"] or tag, "release_status": "latest"}
    sha = verify_tag(tag)
    prior = api("GET", "/tags/" + tag, missing=True)
    previous = attachments(prior)
    changes = [name for name, digest in wanted.items() if previous.get(name, {}).get("digest") != digest]
    with tempfile.TemporaryDirectory() as tmp:
        directory = Path(tmp)
        if changes:
            for name, digest in wanted.items():
                download(SOURCE + tag + "/" + name, directory / name, digest)
            if BACKEND:
                checksums = (directory / "SHA256SUMS").read_text().splitlines()
                expected = [digest[7:] + "  " + name for name, digest in wanted.items() if name != "SHA256SUMS"]
                if sorted(checksums) != sorted(expected):
                    raise ValueError("Backend checksum list mismatch")
            else:
                generate(directory, release)
        if not prior:
            api("POST", "", dict(data, tag_name=tag, target_commitish=sha))
        for name in changes:
            print("Uploading", name)
            replace(tag, directory / name, previous.get(name))
        if prior and any(prior.get(k) != v for k, v in data.items()):
            api("PATCH", "/" + tag, data)
    verify_public(tag, wanted)


if __name__ == "__main__":
    release = json.loads(Path(sys.argv[1]).read_text())
    try:
        sync(release)
    except PendingTag as exc:
        # Avoid spurious failure alerts while the upstream mirror is catching up.
        published = datetime.fromisoformat(release["published_at"])
        if datetime.now(timezone.utc) - published > timedelta(days=1) or not os.getenv("GITHUB_OUTPUT"):
            raise
        print(f"::warning::{exc}")
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            print("pending=true", file=output)
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as summary:
            print("Waiting for the GitCode mirror. No release has been published by this run.", file=summary)
