#!/usr/bin/env python3
"""List or retrieve verified Bob Work brand assets from one GitHub commit."""

import argparse
import csv
import hashlib
import io
import json
import re
import sys
import tempfile
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import Request, urlopen


REPO = "d100000/BobWork"
ROOT = "design/brand-kit"
KITS = {"solid": "01-solid", "line": "02-line"}


def read_url(url, limit=None):
    request = Request(url, headers={"User-Agent": "Bob-Work-Brand-Skill/1.0"})
    with urlopen(request, timeout=30) as response:
        return response.read(limit)


def resolve_commit(ref):
    if re.fullmatch(r"[0-9a-fA-F]{40}", ref):
        return ref.lower()
    api = "https://api.github.com/repos/{}/commits/{}".format(REPO, quote(ref, safe=""))
    sha = json.loads(read_url(api))["sha"]
    if not re.fullmatch(r"[0-9a-f]{40}", sha):
        raise ValueError("GitHub did not return a full commit SHA")
    return sha


def safe_path(value):
    if not value or any(part in ("", ".", "..") for part in value.split("/")):
        raise ValueError("Expected a relative asset path: {!r}".format(value))
    if any(char in value for char in ("\\", ":", "\0")):
        raise ValueError("Invalid asset path: {!r}".format(value))
    return value


def load_catalog(base_url):
    data = read_url(base_url + "/assets.csv").decode("utf-8-sig")
    reader = csv.DictReader(io.StringIO(data))
    fields = {"相对路径", "画板或尺寸", "字节数", "SHA-256"}
    if not fields.issubset(reader.fieldnames or []):
        raise ValueError("Unrecognized asset inventory")
    catalog = {}
    for row in reader:
        name = safe_path(row["相对路径"])
        size, digest = int(row["字节数"]), row["SHA-256"]
        if name in catalog or size < 0 or not re.fullmatch(r"[0-9a-f]{64}", digest):
            raise ValueError("Invalid or duplicate catalog record: " + name)
        catalog[name] = (size, digest, row["画板或尺寸"])
    return catalog


def verified_download(base_url, name, metadata):
    size, expected, _ = metadata
    data = read_url(base_url + "/" + quote(name, safe="/"), size + 1)
    if len(data) != size or hashlib.sha256(data).hexdigest() != expected:
        raise ValueError("Size or SHA-256 mismatch: " + name)
    return data


def retrieve(base_url, catalog, selection, dest):
    selection = safe_path(selection.rstrip("/"))
    single = selection in catalog
    prefix = selection + "/"
    names = [selection] if single else sorted(n for n in catalog if n.startswith(prefix))
    if not names:
        raise ValueError("No catalog entry or directory matches " + selection)
    dest = dest.absolute()
    if dest.is_symlink():
        raise ValueError("Choose a regular output path: " + str(dest))
    if single and dest.is_dir():
        raise ValueError("Supply an output filename for a single asset")
    if not single and dest.exists():
        if dest.is_dir() and all(
            (dest / name[len(prefix):]).is_file()
            and hashlib.sha256((dest / name[len(prefix):]).read_bytes()).hexdigest() == catalog[name][1]
            for name in names
        ):
            print("Already verified: " + str(dest))
            return
        raise ValueError("Use a fresh output directory for this asset set: " + str(dest))
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".bob-work-", dir=dest.parent) as scratch:
        staged = Path(scratch) / "payload"
        for name in names:
            out = staged if single else staged / name[len(prefix):]
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_bytes(verified_download(base_url, name, catalog[name]))
        staged.replace(dest)
    print("Verified {} file(s): {}".format(len(names), dest))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--kit", choices=KITS, required=True)
    parser.add_argument("--ref", default="main", help="Git branch, tag or full commit SHA")
    parser.add_argument("--list", nargs="?", const="", dest="filter", metavar="TEXT",
                        help="list all paths, or paths containing TEXT")
    parser.add_argument("path", nargs="?", help="exact catalog path, or a directory prefix")
    parser.add_argument("--out", type=Path, help="output filename or directory")
    args = parser.parse_args(argv)
    if args.filter is None and (not args.path or args.out is None):
        parser.error("supply a path with --out, or use --list")
    if args.filter is not None and (args.path or args.out is not None):
        parser.error("--list takes an optional search text and no output destination")
    commit = resolve_commit(args.ref)
    base_url = "https://raw.githubusercontent.com/{}/{}/{}/{}".format(
        REPO, commit, ROOT, KITS[args.kit]
    )
    catalog = load_catalog(base_url)
    print("Source commit: " + commit, file=sys.stderr)
    if args.filter is not None:
        for name, (_, _, dimensions) in sorted(catalog.items()):
            if args.filter.casefold() in name.casefold():
                print("{}\t{}".format(name, dimensions))
        return
    retrieve(base_url, catalog, args.path, args.out)


if __name__ == "__main__":
    try:
        main()
    except HTTPError as err:
        sys.exit("GitHub HTTP {}: {}".format(err.code, err.url))
    except (OSError, URLError, ValueError, KeyError, csv.Error) as err:
        sys.exit(str(err))
