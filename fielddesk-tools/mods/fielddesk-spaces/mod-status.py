"""Compare managed Fielddesk files without moving data off the machine."""
import hashlib
import json
import os
from pathlib import Path
import sys

expected = json.loads(sys.argv[1])
root = Path(sys.argv[2] or os.environ.get("HERDR_APP_HOME") or "~/.config/herdr-app").expanduser()
if not root.is_dir():
    sys.exit("Herdr app directory is unavailable")
root = root.resolve()


def matches(entry):
    relative, oid = entry
    path = root / relative
    try:
        with path.open("rb") as file:
            data = file.read(2**20 + 1)
    except (FileNotFoundError, IsADirectoryError, NotADirectoryError):
        return None
    return len(data) <= 2**20 and hashlib.sha1(
        f"blob {len(data)}\0".encode() + data,
    ).hexdigest() == oid


results = tuple(map(matches, expected.items()))
print(json.dumps({"present": sum(value is not None for value in results),
                  "different": sum(value is not True for value in results), "root": str(root)}))
