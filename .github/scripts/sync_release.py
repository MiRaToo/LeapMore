"""Mirror the latest public release and link the verified packages from Pages."""

import hashlib
import json
import re
import subprocess
import sys
import tempfile
from html import escape
from pathlib import Path
from textwrap import indent
from urllib.parse import quote

REPO = "https://github.com/MiRaToo/LeapMore"
QUARK = "https://pan.quark.cn/s/9e6168a73f21"
PLATFORMS = (
    ("android", "Android 安装包", "APK"),
    ("ios", "iPhone / iPad 安装包", "IPA"),
    ("harmony", "鸿蒙安装包", "HAP"),
)


def package_assets(release, extension):
    # Use actual uploaded assets. A release may also contain a superseded -build1 copy.
    prefix = f"{REPO}/releases/download/{quote(release['tag_name'], safe='')}/"
    files = []
    for asset in release["assets"]:
        name = asset["name"]
        if (asset["state"] == "uploaded" and asset["size"] > 0
                and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._+-]*", name)
                and name.lower().endswith("." + extension.lower())
                and asset["browser_download_url"] == prefix + quote(name, safe="")):
            files.append(asset)
    current = [asset for asset in files if not re.search(r"-build\d+\b", asset["name"], re.I)]
    return current or files


def select_packages(release):
    packages = {}
    for platform, _, extension in PLATFORMS:
        files = package_assets(release, extension)
        if len(files) != 1:
            raise ValueError(f"Expected one current {extension}, found {len(files)}. Keeping the previous release.")
        asset = files[0]
        if not re.fullmatch(r"sha256:[0-9a-f]{64}", asset.get("digest") or ""):
            raise ValueError(f"Missing SHA-256 for {asset['name']}")
        packages[platform] = asset
    return packages


def verified(path, asset):
    if not path.is_file() or path.stat().st_size != asset["size"]:
        return False
    digest = hashlib.sha256()
    with path.open("rb") as package:
        for chunk in iter(lambda: package.read(1024 * 1024), b""):
            digest.update(chunk)
    return "sha256:" + digest.hexdigest() == asset["digest"]


def mirror_packages(packages, directory):
    directory.mkdir(exist_ok=True)
    current = {asset["name"] for asset in packages.values()}
    # Keep the working copy intact until every new or replaced asset verifies.
    with tempfile.TemporaryDirectory(dir=directory) as staging:
        for asset in packages.values():
            name = asset["name"]
            if verified(directory / name, asset):
                continue
            pending = Path(staging) / name
            subprocess.run([
                "curl", "--fail", "--silent", "--show-error", "--location",
                "--proto", "=https", "--retry", "3", "--max-time", "120",
                "--output", str(pending), asset["browser_download_url"],
            ], check=True)
            if not verified(pending, asset):
                raise ValueError(f"Size or SHA-256 mismatch for {name}")
        for pending in Path(staging).iterdir():
            pending.replace(directory / pending.name)
    extensions = {"." + ext.lower() for _, _, ext in PLATFORMS}
    for path in directory.iterdir():
        if path.is_file() and path.suffix.lower() in extensions and path.name not in current:
            path.unlink()


def system_requirements(body, platform):
    # The release's installation table puts the platform and minimum OS in its first column.
    prefix = {"android": "Android", "ios": "iOS", "harmony": "HarmonyOS"}[platform]
    for line in body.splitlines():
        columns = line.strip().split("|")
        if len(columns) >= 4 and not columns[0] and columns[1].strip().startswith(prefix):
            return columns[1].strip()
    return ""


def platform_card(release, platform, title, extension, label, asset):
    details = [label]
    minimum = system_requirements(release["body"], platform)
    if minimum:
        details.append(minimum)
    details.append(f"{asset['size'] / 1048576:.1f} MiB")
    title_id = "platform-title" if platform == "android" else platform + "-title"
    lines = [
        f'<article class="platform-panel" id="download-{platform}" aria-labelledby="{title_id}">',
        '  <div class="install-content"><img src="./assets/app-icon.png" width="56" height="56" alt="" loading="lazy">'
        f'<div><h3 id="{title_id}">{title}</h3><p>{escape(" · ".join(details))}</p></div></div>',
    ]
    # These versions have a documented additional OS requirement for the small widget.
    if platform == "ios" and release["tag_name"] in {"v0.1.0", "v0.1.1"}:
        lines.append('  <p class="requirements">小号桌面小组件的交互按钮需要 iOS / iPadOS 17.0 或以上。</p>')
    unsigned = re.search(r"[-_.]unsigned[-_.]", asset["name"], re.I)
    description = ""
    if unsigned:
        testing = {"v0.1.0": "尚未进行真机安装测试。",
                   "v0.1.1": "本版发布说明未提供真机安装测试结果。"}.get(
                       release["tag_name"], "请核对本版发布说明中的安装要求。")
        lines.append(f'  <p class="signing-note" id="{platform}-signing">此 {extension} 未签名，真机安装前需自行签名。{testing}</p>')
        description = f' aria-describedby="{platform}-signing"'
    # A replacement build may reuse both the tag and the filename.
    revision = asset["digest"].split(":")[1][:16]
    target = f"./downloads/{quote(asset['name'], safe='')}?v={revision}"
    action = f'下载未签名 {extension}' if unsigned else f'免费下载 {extension}'
    button_id = ' id="platform-link"' if platform == "android" else ""
    lines.append(f'  <a class="button primary"{button_id}{description} download href="{escape(target)}">'
                 f'<svg class="icon" aria-hidden="true"><use href="#i-download"/></svg>{action}</a>')
    if platform == "ios":
        lines.append('  <div class="ios-install-help">')
        lines.append('    <p>iPhone 和 iPad 需要侧载安装 IPA。如果设备上已安装巨魔商店（TrollStore），可用它打开下载的 IPA。也可以按下方教程使用 SideStore 侧载。</p>')
        if "Keep App Extensions" in release["body"]:
            lines.append('    <p>需要桌面小组件时，请在 SideStore 导入 IPA 时选择「Keep App Extensions」。</p>')
        lines.append('    <div class="tutorial-links">'
                     '<a href="https://www.bilibili.com/video/BV1Vbs167Eib">iOS 侧载教程</a>'
                     '<a href="https://www.bilibili.com/video/BV1VEsE6gEE8">SideStore 自动续签教程</a></div>')
        lines.append('  </div>')
    if platform in {"ios", "harmony"}:
        guide = f"{REPO}/blob/{quote(release['tag_name'], safe='')}/app/README.md"
        anchor, name = ("ios", "iOS") if platform == "ios" else ("鸿蒙", "鸿蒙")
        lines.append(f'  <a class="build-guide" href="{guide}#{anchor}">{name} 源码构建指南</a>')
    lines.append("</article>")
    return "\n".join(lines)


def replace_block(page, name, content):
    pattern = rf"^( *)<!-- release:{name} -->\n.*?^\1<!-- /release:{name} -->"
    def replace(match):
        block = f"<!-- release:{name} -->\n{content}\n<!-- /release:{name} -->"
        return indent(block, match[1])
    page, count = re.subn(pattern, replace, page, flags=re.M | re.S)
    if count != 1:
        raise ValueError(f"Expected exactly one release block named {name}")
    return page


def render(page, release, packages):
    tag = release["tag_name"]
    if not tag or release["draft"] or release["prerelease"]:
        raise ValueError("Expected the published release marked latest on GitHub")
    release_url = f"{REPO}/releases/tag/{quote(tag, safe='')}"
    label = f"{tag} 正式版"
    version = f'<a class="version" href="{release_url}">{escape(label)} · 版本说明</a>'
    cards = [platform_card(release, *platform, label, packages[platform[0]]) for platform in PLATFORMS]
    mirror = re.search(r"https://pan\.quark\.cn/s/[a-zA-Z0-9_-]+\b", release["body"] or "")
    mirror_url = mirror[0] if mirror else QUARK
    cards.append(f'<a class="button secondary mirror-download" href="{mirror_url}">'
                 '<svg class="icon" aria-hidden="true"><use href="#i-cloud"/></svg>夸克网盘下载</a>')
    return replace_block(replace_block(page, "version", version), "downloads", "\n".join(cards))


if __name__ == "__main__":
    path = Path("index.html")
    source = path.read_text(encoding="utf-8")
    release = json.load(sys.stdin)
    release["body"] = release.get("body") or ""
    packages = select_packages(release)
    rendered = render(source, release, packages)
    mirror_packages(packages, Path("downloads"))
    if rendered != source:
        path.write_text(rendered, encoding="utf-8")
    print("Latest release:", release["tag_name"])
