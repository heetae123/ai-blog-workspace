"""Create a local .env.test from .env.test.example with random secrets.

The file is git-ignored. It holds TEST-only values; it must never contain
production credentials. Refuses to overwrite an existing file.
"""

from __future__ import annotations

import base64
import secrets
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TEMPLATE = ROOT / ".env.test.example"
TARGET = ROOT / ".env.test"


def main() -> int:
    if TARGET.exists():
        print(f"{TARGET.name} already exists; not overwriting.")
        return 0
    lines = []
    for line in TEMPLATE.read_text(encoding="utf-8").splitlines():
        if line.startswith("DJANGO_SECRET_KEY="):
            line = "DJANGO_SECRET_KEY=" + secrets.token_urlsafe(50)
        elif line.startswith("POSTGRES_PASSWORD="):
            line = "POSTGRES_PASSWORD=" + secrets.token_urlsafe(24)
        elif line.startswith("AIBW_TOKEN_ENC_KEYS="):
            line = "AIBW_TOKEN_ENC_KEYS=" + base64.urlsafe_b64encode(secrets.token_bytes(32)).decode()
        lines.append(line)
    TARGET.write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
    print(f"created {TARGET.name} (TEST only, git-ignored)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
