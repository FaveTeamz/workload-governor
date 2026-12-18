#!/usr/bin/env python3
"""Verify that built frontend entry assets exist locally and in S3."""

from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
from html.parser import HTMLParser
from pathlib import Path, PurePosixPath
from urllib.parse import unquote, urlsplit


class EntryAssets(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.urls: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        values = dict(attrs)
        if tag == "script" and values.get("src"):
            self.urls.append(values["src"] or "")
        if tag == "link" and "stylesheet" in (values.get("rel") or "").lower().split():
            if values.get("href"):
                self.urls.append(values["href"] or "")


CSS_URL = re.compile(r"url\(\s*(['\"]?)(.*?)\1\s*\)", re.IGNORECASE)
CSS_IMPORT = re.compile(r"@import\s+(?:url\()?\s*(['\"])(.*?)\1\s*\)?", re.IGNORECASE)


def local_key(raw: str, parent: PurePosixPath) -> PurePosixPath | None:
    raw = raw.strip()
    if not raw or raw.startswith(("#", "data:", "blob:", "//")):
        return None
    parsed = urlsplit(raw)
    if parsed.scheme or parsed.netloc:
        return None
    path = unquote(parsed.path)
    if not path:
        return None
    candidate = PurePosixPath(path.lstrip("/")) if path.startswith("/") else parent / path
    normalized = PurePosixPath()
    parts: list[str] = []
    for part in candidate.parts:
        if part in ("", "."):
            continue
        if part == "..":
            if not parts:
                raise ValueError(f"asset URL escapes build directory: {raw}")
            parts.pop()
        else:
            parts.append(part)
    return PurePosixPath(*parts)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dist", type=Path, default=Path("frontend/dist"))
    parser.add_argument("--bucket", required=True)
    args = parser.parse_args()
    entry = args.dist / "index.html"
    failures: set[str] = set()
    queue: list[PurePosixPath] = []
    if not entry.is_file():
        failures.add("index.html (missing from build output)")
    else:
        html = EntryAssets()
        html.feed(entry.read_text(encoding="utf-8"))
        for raw in html.urls:
            try:
                key = local_key(raw, PurePosixPath())
                if key:
                    queue.append(key)
            except ValueError as error:
                failures.add(str(error))

    seen: set[PurePosixPath] = set()
    while queue:
        key = queue.pop()
        if key in seen:
            continue
        seen.add(key)
        local_file = args.dist.joinpath(*key.parts)
        if not local_file.is_file():
            failures.add(f"{key} (missing from build output)")
            continue
        if local_file.suffix.lower() == ".css":
            css = local_file.read_text(encoding="utf-8", errors="replace")
            refs = [m.group(2) for m in CSS_URL.finditer(css)]
            refs.extend(m.group(2) for m in CSS_IMPORT.finditer(css))
            for raw in refs:
                try:
                    nested = local_key(raw, key.parent)
                    if nested:
                        queue.append(nested)
                except ValueError as error:
                    failures.add(str(error))

    for key in sorted(seen):
        result = subprocess.run(
            ["aws", "s3api", "head-object", "--bucket", args.bucket, "--key", key.as_posix()],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
        if result.returncode:
            failures.add(f"{key} (not found in s3://{args.bucket}/)")

    if failures:
        lines = ["## CDN asset verification failed", ""]
        lines.extend(f"- `{item}`" for item in sorted(failures))
        summary = Path(os.environ.get("GITHUB_STEP_SUMMARY", "/dev/null"))
        with summary.open("a", encoding="utf-8") as stream:
            stream.write("\n".join(lines) + "\n")
        print("CDN asset verification failed:", file=sys.stderr)
        for item in sorted(failures):
            print(f" - {item}", file=sys.stderr)
        return 1

    message = f"Verified {len(seen)} referenced assets locally and in s3://{args.bucket}/."
    print(message)
    summary_path = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary_path:
        with Path(summary_path).open("a", encoding="utf-8") as stream:
            stream.write(f"## CDN asset verification\n\n{message}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
