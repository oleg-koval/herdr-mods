"""Read the installed harness's model picker without submitting a prompt."""

import json
import os
import re
import subprocess
import sys
from threading import Timer


def model_row(model, label=None, provider=""):
    return {"id": model, "label": label or model, "provider": provider}


def rpc(process, message, reply_id=None):
    process.stdin.write(json.dumps(message) + "\n")
    process.stdin.flush()
    if reply_id is None:
        return None
    for line in process.stdout:
        reply = json.loads(line)
        if reply.get("id") == reply_id:
            return reply["result"]
    raise ValueError("Harness closed before replying")


def codex(process):
    rpc(process, {"id": 0, "method": "initialize", "params": {
        "clientInfo": {"name": "herdr_fielddesk", "version": "1.0"},
    }}, 0)
    rpc(process, {"method": "initialized"})
    cursor = None
    for page in range(50):
        result = rpc(process, {"id": page + 1, "method": "model/list", "params": {
            "cursor": cursor, "limit": 100, "includeHidden": False,
        }}, page + 1)
        yield from (model_row(row["model"], row.get("displayName")) for row in result["data"])
        cursor = result.get("nextCursor")
        if not cursor:
            return
    raise ValueError("Harness model catalog exceeded 50 pages")


def hermes(process):
    result = rpc(process, {"jsonrpc": "2.0", "id": 0, "method": "model.options",
                           "params": {"refresh": True}}, 0)
    return (model_row(model, f'{model} · {row["name"]}', row["slug"])
            for row in result["providers"] for model in row["models"])


def claude(output):
    for line in output.splitlines():
        message = json.loads(line)
        reply = message.get("response") or {}
        if reply.get("request_id") == "models" and reply.get("subtype") == "success":
            return [model_row(row["value"], row.get("displayName")) for row in
                    reply["response"]["models"] if row["value"] != "default"]
    raise ValueError("Claude did not return model choices")


def text_models(harness, output):
    lines = re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]", "", output).splitlines()
    if harness == "pi":
        return [model_row(f"{provider}/{model}") for provider, model in
                re.findall(r"^([\w.-]+) +([\w./:@+-]+) +\d.*$", "\n".join(lines), re.M)]
    if harness == "cursor":
        return [model_row(match[1], match[2]) for line in lines if
                (match := re.fullmatch(r"\s*(?:[•*]\s+)?([\w./:@+-]+)\s+[-–]\s+(\S.*)", line))]
    return [model_row(line) for line in lines if re.fullmatch(r"[\w.-]+/[\w./:@+-]+", line)]


def discover(harness, executable):
    protocols = {
        "codex": (["app-server", "--listen", "stdio://"], codex),
        "hermes": (["--run-module", "tui_gateway.entry"], hermes),
    }
    if harness in protocols:
        args, read = protocols[harness]
        with subprocess.Popen([executable, *args],
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL, text=True) as process:
            timer = Timer(10, process.kill)
            timer.start()
            try:
                return list(read(process))
            finally:
                timer.cancel()
                if process.poll() is None:
                    process.kill()
    commands = {
        "claude": ["-p", "--input-format", "stream-json", "--output-format", "stream-json",
                   "--verbose", "--no-session-persistence", "--settings", '{"disableAllHooks":true}'],
        "pi": ["--list-models"],
        "cursor": ["models"],
        "opencode": ["models", "--refresh"],
        "gemini": ["models", "list", "--output-format", "json"],
    }
    request = {"type": "control_request", "request_id": "models", "request": {"subtype": "initialize"}}
    output = subprocess.run([executable, *commands[harness]], text=True, capture_output=True,
                            input=json.dumps(request) + "\n" if harness == "claude" else "",
                            env={**os.environ, "NO_COLOR": "1"}, check=True, timeout=10).stdout
    if harness == "claude":
        return claude(output)
    if harness == "gemini":
        return [model_row(row["modelId"], row.get("name")) for row in json.loads(output)]
    return text_models(harness, output)


if __name__ == "__main__":
    try:
        models = {(row["provider"], row["id"]): row for row in discover(*sys.argv[1:])
                  if row["id"] and not row["id"].startswith("-") and not row["provider"].startswith("-")}
        print(json.dumps(list(models.values())))
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        sys.exit(f"Model discovery failed ({type(error).__name__})")
