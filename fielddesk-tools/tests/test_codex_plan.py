import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch


path = Path(__file__).resolve().parents[1] / "mods" / "fielddesk-spaces" / "codex-plan.py"
spec = importlib.util.spec_from_file_location("codex_plan", path)
codex_plan = importlib.util.module_from_spec(spec)
spec.loader.exec_module(codex_plan)


class CodexPlanTest(unittest.TestCase):
    @patch.object(codex_plan, "wait_for_codex")
    @patch.object(codex_plan.subprocess, "check_output", return_value="  Plan mode (⇧tab to cycle)")
    @patch.object(codex_plan.subprocess, "run")
    def test_sends_starter_after_plan_mode_is_confirmed(self, send, screen, ready):
        codex_plan.start_plan("t8", "/check\nLook at /path/to/attachment.png")

        ready.assert_called_once_with("t8")
        screen.assert_called_once()
        self.assertEqual(
            [call.args[0] for call in send.call_args_list],
            [
                ["hc", "send", "--if", "idle", "t8", "/plan"],
                ["hc", "send", "--if", "idle", "t8", "/plan /check\nLook at /path/to/attachment.png"],
            ],
        )

    @patch.object(codex_plan, "wait_for_codex")
    @patch.object(codex_plan.subprocess, "check_output", return_value="  Ask Codex to do anything")
    @patch.object(codex_plan.subprocess, "run")
    @patch("sys.stderr")
    def test_holds_starter_if_plan_mode_is_unconfirmed(self, stderr, send, _screen, _ready):
        codex_plan.start_plan("t8", "Do the task")

        send.assert_called_once()
        self.assertEqual(send.call_args.args[0][-1], "/plan")
        self.assertIn("Starter was held.", "".join(call.args[0] for call in stderr.write.call_args_list))
