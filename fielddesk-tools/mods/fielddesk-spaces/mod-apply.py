"""Apply exactly the approved Fielddesk files on a single machine."""
from contextlib import contextmanager
import fcntl
import hashlib
from io import BytesIO
import json
import os
from pathlib import Path
import re
from secrets import token_hex
import stat
import sys
import tarfile
from urllib.request import urlopen

MAX_FILE = 2**20
MAX_ARCHIVE = 16 * MAX_FILE
OID = re.compile(r"[0-9a-f]{40}")
MOD_FILE = re.compile(r"mods/fielddesk-[a-z0-9-]+/(?:[\w-]+/)*[\w-]+(?:\.[\w-]+)+")
BACKUPS = ".portable-backups"
DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


def blob_id(data):
    return hashlib.sha1(f"blob {len(data)}\0".encode() + data).hexdigest()


def checked_archive(pin, expected):
    url = f"https://codeload.github.com/oleg-koval/herdr-mods/tar.gz/{pin}"
    with urlopen(url, timeout=12) as response:
        archive = response.read(MAX_ARCHIVE + 1)
    if len(archive) > MAX_ARCHIVE:
        raise ValueError("The release archive exceeds the size limit")
    with tarfile.open(fileobj=BytesIO(archive), mode="r:gz") as tar:
        return {name: checked_member(tar, pin, name, oid) for name, oid in expected.items()}


def checked_member(tar, pin, name, oid):
    member = tar.getmember(f"herdr-mods-{pin}/fielddesk-tools/{name}")
    if not member.isfile() or member.size > MAX_FILE:
        raise ValueError("The approved release contains an unsupported file")
    with tar.extractfile(member) as stream:
        data = stream.read()
    if blob_id(data) != oid:
        raise ValueError("The release archive differs from the approved file list")
    return data


@contextmanager
def directory(parent, parts, create=False):
    if not parts:
        yield parent
        return
    head, *tail = parts
    if create:
        try:
            os.mkdir(head, mode=0o700, dir_fd=parent)
        except FileExistsError:
            pass
    fd = os.open(head, DIRECTORY, dir_fd=parent)
    try:
        with directory(fd, tail, create) as child:
            yield child
    finally:
        os.close(fd)


def read_file(parent, name):
    try:
        with directory(parent, Path(name).parts[:-1]) as folder:
            fd = os.open(Path(name).name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder)
    except FileNotFoundError:
        return None, 0o644
    with os.fdopen(fd, "rb") as stream:
        metadata = os.fstat(stream.fileno())
        if not stat.S_ISREG(metadata.st_mode) or metadata.st_size > MAX_FILE:
            raise ValueError("An installed mod path is not a supported file")
        data = stream.read(MAX_FILE + 1)
        if len(data) > MAX_FILE:
            raise ValueError("An installed mod exceeds the size limit")
    return data, stat.S_IMODE(metadata.st_mode)


def replace(parent, name, data, mode):
    with directory(parent, Path(name).parts[:-1], create=True) as folder:
        target = Path(name).name
        if data is None:
            os.unlink(target, dir_fd=folder)
            return
        temporary = f".fielddesk-apply-{token_hex(12)}"
        fd = os.open(temporary, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600, dir_fd=folder)
        try:
            with os.fdopen(fd, "wb") as stream:
                stream.write(data)
                os.fchmod(stream.fileno(), mode)
            os.replace(temporary, target, src_dir_fd=folder, dst_dir_fd=folder)
        finally:
            try:
                os.unlink(temporary, dir_fd=folder)
            except FileNotFoundError:
                pass


def changes(root, approved):
    for name, desired in approved.items():
        before, mode = read_file(root, name)
        if before != desired:
            yield name, before, desired, mode


def apply_edits(root, approved, edits):
    applied = []
    try:
        for name, before, desired, mode in edits:
            if read_file(root, name) != (before, mode):
                raise ValueError("An installed mod changed during apply")
            replace(root, name, desired, mode)
            applied.append((name, before, desired, mode))
        if any(changes(root, approved)):
            raise ValueError("The installed files failed verification")
    except BaseException:
        for name, before, desired, mode in reversed(applied):
            try:
                if read_file(root, name) == (desired, mode):
                    replace(root, name, before, mode)
            except (OSError, ValueError) as error:
                print(f"Could not roll back {name}: {error}", file=sys.stderr)
        raise


def install(root, backups, approved):
    edits = tuple(changes(root, approved))
    if not edits:
        return None
    backup = f"fielddesk-apply-{token_hex(12)}"
    os.mkdir(backup, mode=0o700, dir_fd=backups)
    with directory(backups, (backup,)) as folder:
        for name, before, _, mode in edits:
            if before is not None:
                replace(folder, name, before, mode)
        apply_edits(root, approved, edits)
    return backup


def main(expected_json, local_home, pin, observed_home, operation):
    expected = json.loads(expected_json)
    if not OID.fullmatch(pin) or not expected or not all(
        MOD_FILE.fullmatch(name) and OID.fullmatch(oid) for name, oid in expected.items()
    ):
        raise ValueError("The approved file list is invalid")
    home = Path(local_home or os.environ.get("HERDR_APP_HOME") or "~/.config/herdr-app").expanduser().resolve(strict=True)
    if str(home) != observed_home:
        raise ValueError("The Herdr directory changed since the check")
    approved = checked_archive(pin, expected)
    with directory(None, home.parts) as root, directory(root, (BACKUPS,), create=True) as backups:
        lock = os.open(".fielddesk-apply.lock", os.O_CREAT | os.O_NOFOLLOW | os.O_RDWR, 0o600, dir_fd=backups)
        with os.fdopen(lock, "w") as stream:
            fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
            backup = install(root, backups, approved)
            result = {"operation": operation, "approved": pin, "present": len(approved),
                      "different": 0, "root": str(home), "backup": str(home / BACKUPS / backup) if backup else None}
            replace(backups, ".fielddesk-apply-receipt.json", json.dumps(result).encode(), 0o600)
    print(json.dumps(result))


if __name__ == "__main__":
    main(*sys.argv[1:])
