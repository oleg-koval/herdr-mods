"""Start the Codex TUI and deliver its starter after native Plan mode is active."""

import json
import os
import subprocess
import sys
import threading


def wait_for_codex(terminal):
    with subprocess.Popen(
        ["hc", "events", "--json", "--terminal", terminal],
        stdout=subprocess.PIPE,
        text=True,
    ) as events:
        timeout = threading.Timer(120, events.terminate)
        timeout.start()
        try:
            for line in events.stdout:
                event = json.loads(line)
                rows = event.get("terminals", [event.get("params", {}).get("data", {})])
                statuses = [row.get("status") or {} for row in rows]
                if any(status.get("app") == "codex" and status.get("state") == "idle" for status in statuses):
                    return
            raise RuntimeError("Codex did not become ready within two minutes.")
        finally:
            timeout.cancel()
            events.terminate()


def start_plan(terminal, task):
    try:
        wait_for_codex(terminal)
        subprocess.run(["hc", "send", "--if", "idle", terminal, "/plan"], check=True,
                       stdout=subprocess.DEVNULL, timeout=15)
        screen = subprocess.check_output(["hc", "read", terminal], text=True, timeout=5)
        if "Plan mode" not in screen:
            raise RuntimeError("Codex did not confirm Plan mode.")
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        print(f"\nCould not start Codex in Plan mode. {error}", file=sys.stderr)
        if task:
            print("Starter was held. Run /plan and paste the starter when ready.", file=sys.stderr)
        return
    if task:
        # The inline command keeps a starter beginning with a slash or bang as prompt text.
        try:
            subprocess.run(["hc", "send", "--if", "idle", terminal, f"/plan {task}"], check=True,
                           stdout=subprocess.DEVNULL, timeout=15)
        except (OSError, subprocess.SubprocessError) as error:
            print(f"\nCould not confirm delivery of the starter. Check the terminal. {error}", file=sys.stderr)


def main(task, argv):
    terminal = os.environ.get("HC_TERMINAL_ID")
    if not terminal:
        sys.exit("Starting Codex in Plan mode requires a Herdr terminal.")
    with subprocess.Popen(argv) as codex:
        threading.Thread(target=start_plan, args=(terminal, task), daemon=True).start()
        return codex.wait()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1], sys.argv[2:]))
