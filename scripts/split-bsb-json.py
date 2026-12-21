#!/usr/bin/env python3
"""Split the source BSB JSON into per-book files for on-demand loading."""

import json
import re
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parent.parent
SOURCE_PATH = PROJECT_ROOT / "data" / "bsb-strongs.json"
OUTPUT_DIR = PROJECT_ROOT / "data" / "books"


def book_slug(book_name):
    """Match the slug rule used by js/bible.js."""
    normalized = book_name.lower().replace("'", "").replace("’", "")
    return re.sub(r"\s+", "-", normalized)


def main():
    with SOURCE_PATH.open("r", encoding="utf-8") as source_file:
        bible = json.load(source_file)

    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    total_bytes = 0

    for book_name, chapters in bible.items():
        output_path = OUTPUT_DIR / f"{book_slug(book_name)}.json"
        payload = json.dumps(chapters, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if not output_path.exists() or output_path.read_bytes() != payload:
            output_path.write_bytes(payload)
        total_bytes += len(payload)
        print(f"{book_name}: {output_path.relative_to(PROJECT_ROOT)} ({len(payload)} bytes)")

    print(f"Total: {len(bible)} books, {total_bytes} bytes")


if __name__ == "__main__":
    main()
