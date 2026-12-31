"""Offline checks for the privileged, low-priority scanner."""
import json
import signal
import subprocess
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch, Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import storage_rankings as storage

assert "mindw" not in storage.USERS
raw = b"99\t./mindw\0" + b"40\t./zoe\0" + b"40\t./kim\0" + b"10\t./lee\0" + b"8\t./park\0" + b"197\t.\0"
users = "kim lee park zoe mindw".split()
rows = storage.top_three(raw, users)
assert [r["user"] for r in rows] == ["kim", "zoe", "lee"]
for bad in (raw.split(b"8\t./park")[0], raw + b"76\t./lee\0", raw + b"0\t../test\0"):
    try:
        storage.top_three(bad, users)
    except ValueError:
        pass
    else:
        raise AssertionError("Partial or unsafe ranking accepted")

with tempfile.TemporaryDirectory() as work:
    root = Path(work) / "main"
    root.mkdir()
    (root / "mindw").mkdir()
    (root / "zuchi").mkdir()
    (root / "leesh").symlink_to(root / "mindw")
    command = storage.disk_command(root, ["zuchi"])
    assert command[-2:] == ["--", "."]
    assert "--exclude=./mindw" in command and "--exclude=./leesh" in command
    if sys.platform == "linux":
        assert storage.top_three(subprocess.check_output(command, cwd=root), ["zuchi"])[0]["user"] == "zuchi"
    mount = f"40 32 8:2 /home {root} ro - ext4 /dev/sda1 rw"
    with patch.object(Path, "read_text", return_value=mount):
        stat = storage.os.stat
        with patch.object(storage.os, "stat", lambda p, **opts: stat(root if p == "/" else p, **opts)):
            assert storage.local_folders(root) == ["zuchi"]
    for bad in ("", mount.replace(" ro ", " rw "), mount.replace("ext4","nfs"),
                mount + "\n" + mount.replace(str(root), str(root / "nas"))):
        with patch.object(Path, "read_text", return_value=bad):
            try:
                storage.local_folders(root)
            except ValueError:
                pass
            else:
                raise AssertionError("Unsafe mount accepted")
    cache = Path(work) / "rankings.json"
    storage.publish(cache, "data", rows)
    data = json.loads(cache.read_bytes())["data"]
    storage.publish(cache, "main", rows[:2])
    assert json.loads(cache.read_bytes())["data"] == data
    assert cache.stat().st_mode & 0o777 == 0o640
    with patch.object(storage, "CACHE", cache), patch.object(storage, "local_folders") as enumerate_folders, \
            patch.object(storage.time, "time", return_value=data["measured_at"] / 1000):
        storage.main()
        enumerate_folders.assert_not_called()
    # Initial quiet period, pressure spike, quiet recovery. Only du may be signalled.
    proc = Mock(returncode=0)
    proc.wait.side_effect = [subprocess.TimeoutExpired("du",1), 0, 0]
    proc.poll.return_value = 0
    proc.stdout.read.return_value = raw
    samples = [(0,0,0),(2,0,0),(4,0,0),(5,90000,0),(7,91000,0),(9,91000,0)]
    with patch.object(storage, "io_sample", side_effect=samples), patch.object(storage.time, "sleep"), \
            patch.object(storage.time, "monotonic", return_value=1), patch.object(subprocess, "Popen", return_value=proc):
        assert storage.collect(root, users) == rows
        assert [args[0][0] for args in proc.send_signal.call_args_list] == [signal.SIGSTOP, signal.SIGCONT]
    assert storage.busy((1,0,0),(2,0,800),False)
    assert not storage.busy((1,0,0),(2,0,5),True)

print("Storage mount, pause, exclusion, sorting and atomic publication checks passed.")
