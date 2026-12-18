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
