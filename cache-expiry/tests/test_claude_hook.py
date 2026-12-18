import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from unittest import TestCase, skipUnless


HOOK = Path(__file__).resolve().parents[1] / "mods/cache-expiry/claude-hook.sh"


@skipUnless(shutil.which("jq"), "Claude's Herdr hook requires jq")
class ClaudeHook(TestCase):
    def test_default_profile_clears_a_previous_profile(self):
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory)
            hc = home / ".local/bin/hc"
            hc.parent.mkdir(parents=True)
            hc.write_text('#!/bin/bash\nprintf "%s\\n" "$@" >> "$HOME/labels"\n')
            hc.chmod(0o700)
            session = "12345678-abcd-4567-8901-123456789abc"
            payload = json.dumps({"session_id": session})
            env = {**os.environ, "HOME": directory, "HC_TERMINAL_ID": "t16",
                   "CLAUDE_CODE_ENTRYPOINT": "cli", "CLAUDE_CONFIG_DIR": "/test/profile"}
            subprocess.run(["bash", HOOK], env=env, input=payload, text=True, check=True)
            # Old hooks could record the default profile without clearing its Herdr label.
            (home / ".local/state/herdr-idle/t16.label").write_text(f"{session}|\n")
            env["CLAUDE_CONFIG_DIR"] = ""
            for _ in range(2):
                subprocess.run(["bash", HOOK], env=env, input=payload, text=True, check=True)
            self.assertEqual((home / "labels").read_text().splitlines(), [
                "label", "t16", f"claude.session={session}", "claude.profile=/test/profile",
                "label", "t16", f"claude.session={session}", "claude.profile=",
            ])
