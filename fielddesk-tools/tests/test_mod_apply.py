import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "mod_apply", Path(__file__).resolve().parents[1] / "mods/fielddesk-spaces/mod-apply.py",
)
apply = importlib.util.module_from_spec(spec)
spec.loader.exec_module(apply)
FIRST = "mods/fielddesk-spaces/main.js"
SECOND = "mods/fielddesk-queue/main.js"


class ModApplyTests(unittest.TestCase):
    def setUp(self):
        home = tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        self.root = Path(home.name).resolve()
        self.backups = self.root / apply.BACKUPS
        self.backups.mkdir()
        self.old = self.root / FIRST
        self.old.parent.mkdir(parents=True)
        self.old.write_bytes(b"old")
        self.old.chmod(0o640)

    def install(self):
        with apply.directory(None, self.root.parts) as root, apply.directory(root, (apply.BACKUPS,)) as backups:
            return apply.install(root, backups, {FIRST: b"new", SECOND: b"added"})

    def test_keeps_original_and_leaves_unmanaged_files_alone(self):
        extra = self.old.parent / "user.json"
        extra.write_bytes(b"keep")
        backup = self.install()
        self.assertEqual((self.backups / backup / FIRST).read_bytes(), b"old")
        self.assertEqual(self.old.read_bytes(), b"new")
        self.assertEqual(self.old.stat().st_mode & 0o777, 0o640)
        self.assertEqual((self.root / SECOND).read_bytes(), b"added")
        self.assertEqual(extra.read_bytes(), b"keep")
        self.assertIsNone(self.install())

    def test_rollback_after_second_write_fails(self):
        replace = apply.replace

        def fail(parent, name, data, mode):
            if name == SECOND:
                raise OSError("simulated write failure")
            replace(parent, name, data, mode)

        with patch.object(apply, "replace", side_effect=fail), self.assertRaisesRegex(OSError, "simulated"):
            self.install()
        self.assertEqual(self.old.read_bytes(), b"old")
        self.assertFalse((self.root / SECOND).exists())

    def test_rejects_symlink_before_writing(self):
        (self.root / SECOND).parent.symlink_to(self.old.parent, target_is_directory=True)
        with self.assertRaises(OSError):
            self.install()
        self.assertEqual(self.old.read_bytes(), b"old")
