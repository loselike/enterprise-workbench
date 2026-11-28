#!/usr/bin/env python3
"""Package critical public assets from the running ONLYOFFICE build."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

DOCUMENT_ROOT = "/var/www/onlyoffice/documentserver"
STARTUP_FAMILIES = {"Arial", "Courier New", "Times New Roman", "OpenSymbol", "Droid Sans Fallback"}
SDK_FILES = [f"sdkjs/{kind}/{name}" for kind in ("word", "cell", "slide")
             for name in ("sdk-all.js", "sdk-all-min.js")]
SDK_FILES += ["sdkjs/common/libfont/engine/fonts.js", "sdkjs/common/libfont/engine/fonts.wasm"]
BUILD_PATTERN = r"[0-9]+\.[0-9]+\.[0-9]+-[A-Za-z0-9_-]+"


def copy_from_editor(container, name, destination):
    subprocess.run(["docker", "cp", f"{container}:{DOCUMENT_ROOT}/{name}", str(destination)], check=True)


def startup_fonts(manifest):
    def array(key):
        result = re.search(r'window\["' + re.escape(key) + r'"\]\s*=\s*(\[.*?\]);', manifest, re.DOTALL)
        if not result:
            raise ValueError(f"ONLYOFFICE font manifest is missing {key}")
        return json.loads(result[1])

    files = array("__fonts_files")
    fonts = {}
    for name, *styles in array("__fonts_infos"):
        if name in STARTUP_FAMILIES:
            ids = [files[index] for index in styles[::2] if 0 <= index < len(files)]
            fonts[name] = [font for font in ids if re.fullmatch(r"[0-9]+", font)]
    return fonts


def prepare(args, staging):
    manifest = staging / "AllFonts.js"
    copy_from_editor(args.container, "sdkjs/common/AllFonts.js", manifest)
    fonts = startup_fonts(manifest.read_text(encoding="utf-8-sig"))
    assets = staging / "office-assets" / args.version
    hints = staging / "office-asset-hints"
    hints.mkdir()
    names = SDK_FILES + sorted({f"fonts/{font}" for ids in fonts.values() for font in ids})

    def package(name):
        target = assets / name
        target.parent.mkdir(parents=True, exist_ok=True)
        gzip = target.with_name(target.name + ".gz")
        compressed = target.with_name(target.name + ".br")
        copy_from_editor(args.container, name, target)
        copy_from_editor(args.container, name + ".gz", gzip)
        subprocess.run([args.brotli, "-q", "10", "-o", str(compressed), str(target)], check=True)
        gzip_size = gzip.stat().st_size
        brotli_size = compressed.stat().st_size
        if brotli_size >= gzip_size:
            compressed.unlink()
            brotli_size = None
        else:
            compressed.chmod(0o644)
        target.chmod(0o644)
        gzip.chmod(0o644)
        return name, gzip_size, brotli_size

    with ThreadPoolExecutor(max_workers=2) as executor:
        sizes = list(executor.map(package, names))
    directories = [assets.parent, assets, hints] + [item for item in assets.rglob("*") if item.is_dir()]
    for directory in directories:
        directory.chmod(0o755)

    fallback = fonts.get("Droid Sans Fallback", [])
    if fallback:
        version_path = re.escape(args.version)
        (hints / "word-font.caddy").write_text(
            "@officeWordCJK {\n"
            f"\tpath_regexp ^/{version_path}/web-apps/apps/documenteditor/main/index\\.html$\n"
            "\tquery lang=zh lang=zh-CN\n"
            "}\n"
            f'header @officeWordCJK +Link "</{args.version}/fonts/{fallback[0]}>; rel=preload; as=fetch; crossorigin; fetchpriority=low"\n',
            encoding="utf-8",
        )
        (hints / "word-font.caddy").chmod(0o644)

    return sizes


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("container", help="running ONLYOFFICE document editor")
    parser.add_argument("version", help="version segment from the running editor's 302 redirect")
    parser.add_argument("output", type=Path, help="new directory for the packaged assets and Caddy hints")
    parser.add_argument("--brotli", default="brotli")
    args = parser.parse_args()
    if not re.fullmatch(BUILD_PATTERN, args.version):
        parser.error("invalid ONLYOFFICE asset version")
    if args.output.exists():
        parser.error("output already exists")
    with tempfile.TemporaryDirectory(dir=args.output.parent) as temp:
        staging = Path(temp)
        sizes = prepare(args, staging)
        args.output.mkdir(mode=0o755)
        for folder in ("office-assets", "office-asset-hints"):
            shutil.move(staging / folder, args.output)
        print(json.dumps({"build": args.version, "assets": sizes}))


if __name__ == "__main__":
    main()
