"""Read the main Codex weekly quota through the signed-in local App Server."""

import hashlib
import json
import os
from pathlib import Path
import selectors
import shutil
import subprocess
import time
from datetime import datetime, timezone


def weekly(result, now):
    limits = result.get("rateLimitsByLimitId") or {}
    snapshot = limits.get("codex") or result.get("rateLimits") or {}
    if snapshot.get("limitId") not in (None, "codex"):
        return None
    windows = [snapshot.get(key) for key in ("primary", "secondary")]
    for window in windows:
        if not isinstance(window, dict) or window.get("windowDurationMins") != 10_080:
            continue
        used, reset = window.get("usedPercent"), window.get("resetsAt")
        if type(used) in (int, float) and 0 <= used <= 100 and type(reset) is int:
            try:
                reset_at = datetime.fromtimestamp(reset, timezone.utc)
            except (OverflowError, OSError, ValueError):
                continue
            if reset_at > now:
                return {"provider": "codex", "weeklyUsedPercent": used,
                        "observedAt": now.isoformat(), "resetsAt": reset_at.isoformat()}
    return None


def query(executable):
    def send(method, request_id=None, params=None):
        message = {"method": method}
        if request_id is not None:
            message["id"] = request_id
        if params is not None:
            message["params"] = params
        process.stdin.write((json.dumps(message) + "\n").encode())
        process.stdin.flush()

    process = subprocess.Popen(
        [executable, "app-server", "--listen", "stdio://"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
    )
    try:
        send("initialize", 0, {"clientInfo": {"name": "herdr_fielddesk_quota", "version": "1.0"}})
        deadline = time.monotonic() + 8
        pending = b""
        sample = None
        account_received = False
        identity = None
        with selectors.DefaultSelector() as selector:
            selector.register(process.stdout, selectors.EVENT_READ)
            while time.monotonic() < deadline and selector.select(max(0, deadline - time.monotonic())):
                chunk = os.read(process.stdout.fileno(), 8192)
                if not chunk:
                    break
                *lines, pending = (pending + chunk).split(b"\n")
                if len(pending) > 1_048_576:
                    break
                for line in lines:
                    message = json.loads(line)
                    if message.get("id") == 0 and "result" in message:
                        send("initialized")
                        send("account/read", 2, {"refreshToken": False})
                        send("account/rateLimits/read", 1, {"excludeResetCreditDetails": True})
                    elif message.get("id") == 1:
                        sample = weekly(message.get("result") or {}, datetime.now(timezone.utc))
                        if not sample:
                            return None
                    elif message.get("id") == 2:
                        account_received = True
                        account = (message.get("result") or {}).get("account")
                        email = account.get("email") if isinstance(account, dict) else None
                        if isinstance(email, str) and email.strip():
                            identity = hashlib.sha256(email.strip().lower().encode()).hexdigest()[:8]
                    if sample and account_received:
                        if identity:
                            sample["identityHash"] = identity
                        return sample
        return sample
    finally:
        if process.poll() is None:
            process.kill()
        process.communicate()


if __name__ == "__main__":
    try:
        binary = shutil.which("codex") or str(Path.home() / ".local/bin/codex")
        print(json.dumps(query(binary)))
    except (OSError, ValueError, TypeError, AttributeError):
        print("null")
