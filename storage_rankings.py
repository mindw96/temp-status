"""Scan isolated local lab folders at midnight and noon KST. No network or Slurm access."""
import json
import os
from pathlib import Path
import re
import signal
import stat
import subprocess
import tempfile
import time

RUNTIME = Path("/run/nlp-status-storage")
CACHE = Path("/var/lib/nlp-status-storage/rankings.json")
# Only public lab accounts. Administrative, system and temporary accounts stay in Other used.
USERS = frozenset("""
kangjh kimjh parkyr parksh kimmj leekh leesh choihj chunmei zuchi leejg ahnjm seois
kimgy kimhj kimyh leejy yangdj janghj chasj choihb kangmk ryujh phdkimjh leeki anu kimhy nash
""".split())


def local_folders(root):
    """Require the service's read-only, non-recursive bind, never a live NAS tree."""
    mounts = [line.split() for line in Path("/proc/self/mountinfo").read_text().splitlines()]
    local = [m for m in mounts if m[4] == str(root)]
    if (len(local) != 1 or "ro" not in local[0][5].split(",")
            or local[0][local[0].index("-") + 1] != "ext4"
            or any(m[4].startswith(str(root) + "/") for m in mounts)):
        raise ValueError("unsafe_mount")
    device = root.stat().st_dev
    if (root.name == "main") != (device == os.stat("/").st_dev):
        raise ValueError("wrong_device")
    folders = []
    for user in sorted(USERS - {"mindw"}):
        try:
            info = (root / user).lstat()
        except FileNotFoundError:
            continue
        if stat.S_ISDIR(info.st_mode) and info.st_dev == device:
            folders.append(user)
    if not folders:
        raise ValueError("no_local_folders")
    return folders


def disk_command(root, folders):
    # A single du root avoids retaining every inode from millions of ordinary files.
    excluded = (set(os.listdir(root)) - set(folders)) | {"mindw"}
    if any(not re.fullmatch(r"[a-zA-Z0-9_.+-]+", name) for name in excluded):
        raise ValueError("unsafe_exclusion")
    return ["/usr/bin/du", "-x", "-B1", "--null", "--max-depth=1",
            *("--exclude=./" + name for name in sorted(excluded)), "--", "."]


def top_three(output, folders):
    sizes = {}
    for line in output.split(b"\0"):
        if not line:
            continue
        size, name = line.decode("ascii").split("\t")
        if name == ".":
            continue
        user = name.removeprefix("./")
        if name != "./" + user or user not in folders or user in sizes or not size.isdecimal():
            raise ValueError("invalid_total")
        sizes[user] = int(size)
    if set(sizes) != set(folders):
        raise ValueError("incomplete_totals")
    sizes.pop("mindw", None)
    return [{"user": u, "bytes": sizes[u]} for u in sorted(sizes, key=lambda u: (-sizes[u], u))[:3]]


def io_sample(disk_stat):
    # PSI reports microseconds of I/O stalls, device busy time is in milliseconds.
    pressure = Path("/proc/pressure/io").read_text().splitlines()[0].split("total=")[1]
    return time.monotonic(), int(pressure), int(disk_stat.read_text().split()[9])


def busy(before, after, paused):
    seconds, stalls, active = (a - b for a, b in zip(after, before))
    if min(seconds, stalls, active) < 0 or seconds == 0:
        return True
    return (stalls > seconds * (15_000 if paused else 40_000)
            or active > seconds * (350 if paused else 700))


def collect(root, folders):
    device = root.stat().st_dev
    disk_stat = Path(f"/sys/dev/block/{os.major(device)}:{os.minor(device)}/stat")
    previous = io_sample(disk_stat)
    process = None
    paused = True
    quiet = 0
    try:
        while True:
            if paused:
                time.sleep(2)
            else:
                try:
                    # Poll for I/O pressure without imposing a scan deadline.
                    process.wait(timeout=1)
                except subprocess.TimeoutExpired:
                    pass
                else:
                    if process.returncode:
                        raise ValueError("scan_failed")
                    return top_three(process.stdout.read(), folders)
            now = io_sample(disk_stat)
            hold = busy(previous, now, paused)
            previous = now
            quiet = 0 if hold else quiet + 1
            if not paused and hold:
                process.send_signal(signal.SIGSTOP)
                paused = True
            elif paused and quiet >= 2:
                if process is None:
                    # One process per disk counts hard links once. No symlink traversal.
                    process = subprocess.Popen(
                        disk_command(root, folders), cwd=root,
                        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env={"LC_ALL": "C"})
                else:
                    process.send_signal(signal.SIGCONT)
                paused = False
    finally:
        if process is not None:
            if process.poll() is None:
                process.kill()
            process.wait()
            process.stdout.close()


def previous_results(path):
    try:
        cache = json.loads(path.read_bytes())
    except (FileNotFoundError, ValueError):
        cache = {}
    return cache if isinstance(cache, dict) else {}


def publish(path, key, rows):
    cache = previous_results(path)
    cache[key] = {"measured_at": time.time_ns() // 1_000_000, "rows": rows}
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False, mode="w") as stream:
        json.dump(cache, stream, separators=(",", ":"))
        os.fchmod(stream.fileno(), 0o640)
    os.replace(stream.name, path)


def scan_window(timestamp_ms):
    # Unix time is UTC. The timer's half-day boundaries are in Korea (UTC+9).
    return (timestamp_ms + 9 * 3_600_000) // (12 * 3_600_000)


def main():
    # Consume an explicit refresh once. Keep the published cache intact during the scan.
    try:
        CACHE.with_name("scan-now").unlink()
    except FileNotFoundError:
        previous = previous_results(CACHE)
    else:
        previous = {}
    window = scan_window(time.time_ns() // 1_000_000)
    for key in ("main", "data"):
        # A restart within the same KST window only retries incomplete disks.
        saved = previous.get(key)
        if (isinstance(saved, dict) and type(saved.get("measured_at")) is int
                and scan_window(saved["measured_at"]) == window):
            continue
        start = time.monotonic()
        try:
            root = RUNTIME / key
            folders = local_folders(root)
            rows = collect(root, folders)
            publish(CACHE, key, rows)
            print(f"{key} published, {len(folders)} folders, {time.monotonic()-start:.1f}s")
        except (OSError, ValueError) as error:
            # Never log paths, raw user lists or partial totals.
            reason = str(error) if type(error) is ValueError else type(error).__name__
            print(f"{key} unchanged, {reason}, {time.monotonic()-start:.1f}s")


if __name__ == "__main__":
    main()
