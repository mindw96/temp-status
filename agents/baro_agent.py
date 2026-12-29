"""Read-only GPU and host telemetry for standalone BARO rentals."""
import argparse
import csv
import os
from pathlib import Path
import pwd
import shutil
import subprocess
import time


def query(fields):
    result = subprocess.run(
        ["/usr/bin/nvidia-smi", "--query-" + fields, "--format=csv,noheader,nounits"],
        check=True, capture_output=True, text=True, timeout=5,
    )
    return csv.reader(result.stdout.splitlines(), skipinitialspace=True)


def username(pid):
    try:
        return pwd.getpwuid(os.stat(f"/proc/{int(pid)}").st_uid).pw_name
    except (OSError, KeyError):
        return ""  # Process exited or its UID has no local mapping.


def read_gpus():
    devices = {}
    for index, uuid, name, util, used, total in query("gpu=index,uuid,name,utilization.gpu,memory.used,memory.total"):
        devices[uuid] = dict(index=int(index), name=name, utilization_gpu=int(util),
                             memory_used=int(used), memory_total=int(total), processes=[])
    if not devices:
        raise ValueError("Missing GPU report")
    # Match locally. Do not publish device UUIDs, process IDs or command lines.
    processes = {(uuid, pid) for uuid, pid in query("compute-apps=gpu_uuid,pid")}
    for uuid, pid in sorted(processes):
        devices[uuid]["processes"].append({"username": username(pid)})
    return sorted(devices.values(), key=lambda gpu: gpu["index"])


def cpu_counters():
    ticks = list(map(int, Path("/proc/stat").read_text().splitlines()[0].split()[1:9]))
    return sum(ticks), ticks[3] + ticks[4]


def collect(name):
    total, idle = cpu_counters()
    gpus = read_gpus()
    end, idle_end = cpu_counters()
    cpu = 100 * (1 - (idle_end - idle) / (end - total)) if end > total else None
    mem = dict(line.split()[:2] for line in Path("/proc/meminfo").read_text().splitlines())
    ram = int(mem["MemTotal:"])
    used = ram - int(mem["MemAvailable:"])
    disk = shutil.disk_usage("/")
    system = dict(cpu_count=os.cpu_count(), cpu_percent=round(cpu, 1) if cpu is not None else None,
                  ram_total_gb=round(ram / 2**20, 1), ram_used_gb=round(used / 2**20, 1),
                  ram_percent=round(100 * used / ram, 1), disk_path="/",
                  total_disk_gb=round(disk.total / 2**30, 1), used_disk_gb=round(disk.used / 2**30, 1),
                  free_disk_gb=round(disk.free / 2**30, 1))
    return {"server": {"name": name}, "system": system, "gpus": gpus}


def main():
    import requests
    parser = argparse.ArgumentParser()
    parser.add_argument("name", choices=("BARO4", "BARO2"))
    parser.add_argument("--once", action="store_true")
    args = parser.parse_args()
    token = Path(__file__).with_name("report.token")
    if token.stat().st_mode & 0o077:
        parser.error("report.token must be private")
    headers = {"X-Status-Node": args.name, "X-Status-Token": token.read_text().strip()}
    delay = 15
    with requests.Session() as session:
        while True:
            start = time.monotonic()
            try:
                payload = collect(args.name)
                response = session.post("https://status.nlp.io.kr/api/report/cloud-gpu",
                                        json=payload, headers=headers, timeout=10, allow_redirects=False)
                if response.status_code != 200 or response.json().get("ok") is not True:
                    raise ValueError(f"Report not accepted (HTTP {response.status_code})")
                delay = 15
                if args.once:
                    print(args.name, len(payload["gpus"]), "GPUs, report accepted")
                    return
            except (OSError, ValueError, KeyError, subprocess.SubprocessError, requests.RequestException):
                if args.once:
                    raise
                delay = min(300, delay * 2)
            time.sleep(max(1, delay - (time.monotonic() - start)))


if __name__ == "__main__":
    main()
