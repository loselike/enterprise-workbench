"""Write a SHA-256 manifest for all referenced Linux file objects and the mount marker."""
import argparse
from hashlib import sha256
from pathlib import Path
import stat
import sys
from uuid import UUID

MARKER = ".workbench-storage"
MARKER_BYTES = b"workbench-files-v1\n"


def digest_file(path, size):
    item = path.lstat()
    if not stat.S_ISREG(item.st_mode) or item.st_size != size:
        raise ValueError(f"invalid file type or byte count: {path.name}")
    digest = sha256()
    with path.open("rb") as file:
        for block in iter(lambda: file.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def build_manifest(mount, inventory):
    sizes = {}
    for line in inventory:
        key, raw_size = line.rstrip("\n").split("\t")
        if not key.startswith("linux/"):
            raise ValueError("external object storage detected; this manifest covers Linux mounts only")
        filename = key.removeprefix("linux/")
        if str(UUID(filename)) != filename:
            raise ValueError("database inventory contains an invalid Linux object key")
        size = int(raw_size)
        if size <= 0 or (filename in sizes and sizes[filename] != size):
            raise ValueError(f"invalid or inconsistent object byte count: {filename}")
        sizes[filename] = size
    marker_hash = digest_file(mount / MARKER, len(MARKER_BYTES))
    if marker_hash != sha256(MARKER_BYTES).hexdigest():
        raise ValueError("invalid Linux storage marker")
    result = [(marker_hash, MARKER)]
    result.extend((digest_file(mount / name, size), name) for name, size in sorted(sizes.items()))
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mount", type=Path)
    parser.add_argument("inventory", type=Path)
    args = parser.parse_args()
    try:
        with args.inventory.open(encoding="utf-8") as inventory:
            manifest = build_manifest(args.mount, inventory)
        for digest, name in manifest:
            print(f"{digest}  {name}")
    except (OSError, ValueError) as exc:
        print(f"Cannot verify backup inventory: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
