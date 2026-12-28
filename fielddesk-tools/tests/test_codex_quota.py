from datetime import datetime, timedelta, timezone
import importlib.util
from pathlib import Path
from unittest import TestCase


source = Path(__file__).resolve().parents[1] / "mods/fielddesk-quota/codex_quota.py"
spec = importlib.util.spec_from_file_location("codex_quota", source)
quota = importlib.util.module_from_spec(spec)
spec.loader.exec_module(quota)


class WeeklyQuotaTest(TestCase):
    now = datetime(2026, 11, 29, tzinfo=timezone.utc)
    reset = int((now + timedelta(days=2)).timestamp())

    def test_main_weekly_window_is_selected_without_using_model_specific_limits(self):
        week = {"windowDurationMins": 10_080, "usedPercent": 0, "resetsAt": self.reset}
        limits = {"limitId": "codex", "primary": {"windowDurationMins": 300}, "secondary": week}
        other = {"limitId": "other", "primary": {**week, "usedPercent": 90}}
        result = {"rateLimits": other, "rateLimitsByLimitId": {"codex": limits, "other": other}}
        self.assertEqual(quota.weekly(result, self.now)["weeklyUsedPercent"], 0)
        self.assertIsNone(quota.weekly({"rateLimits": other}, self.now))
        self.assertIsNone(quota.weekly(result, self.now + timedelta(days=2)))

    def test_account_is_optional_and_only_a_short_fingerprint_leaves_the_reader(self):
        import tempfile

        with tempfile.TemporaryDirectory() as directory:
            app = Path(directory) / "fake-codex"
            for account in ({"email": "demo@example.test"}, None):
                app.write_text(f"""#!/usr/bin/env python3
import json, sys, time
def reply(i, result):
    print(json.dumps({{"id": i, "result": result}}), flush=True)
for line in sys.stdin:
    request = json.loads(line)
    if request["method"] == "initialize":
        reply(0, {{}})
    if request["method"] == "account/rateLimits/read":
        week = dict(windowDurationMins=10080, usedPercent=12, resetsAt=int(time.time())+600)
        reply(1, dict(rateLimits=dict(primary=week)))
        reply(2, dict(account={account!r}))
        break
""")
                app.chmod(0o700)
                sample = quota.query(str(app))
                self.assertEqual(sample["weeklyUsedPercent"], 12)
                self.assertNotIn("demo", str(sample))
                if account:
                    self.assertRegex(sample["identityHash"], r"^[0-9a-f]{8}$")
                else:
                    self.assertNotIn("identityHash", sample)
