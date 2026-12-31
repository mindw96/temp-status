"""From the Mac, validate or install only the hourly lab storage timer via SSH."""
import argparse
from pathlib import Path
import shlex
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
HOSTS = {"Server1": "devbox", "Server2": "server2", "Server3": "ubuntu", "Server4": "server4"}


def command(host, check):
    mount = "/mnt/raid5" if host in ("Server1", "Server2") else "/data"
    # Only the local checkout supplies privileged code. No sudo of files in a shared home.
    script = f"""set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
umask 077
test "$(hostname -s)" = {HOSTS[host]}
mountpoint -q {mount}
test "$(findmnt -n -o FSTYPE --target {mount})" = ext4
test "$(findmnt -n -o FSTYPE --target /home)" = ext4
test -x /usr/bin/du
getent group mindw >/dev/null
stage=$(mktemp -d)
cd "$stage"
trap 'rm -f -- storage_rankings.py nlp-status-storage.service nlp-status-storage.timer; rmdir -- "$stage"' EXIT
"""
    for relative in ("storage_rankings.py", "ops/nlp-status-storage.service", "ops/nlp-status-storage.timer"):
        file = ROOT / relative
        body = file.read_text().replace("@DATA@", mount).rstrip()
        script += f"cat > {file.name} <<'STORAGE_EOF'\n{body}\nSTORAGE_EOF\n"
    script += """
/usr/bin/python3 -IB -c 'compile(open("storage_rankings.py").read(),"storage_rankings.py","exec")'
systemd-analyze verify ./nlp-status-storage.service ./nlp-status-storage.timer
"""
    if check:
        script += 'echo "Preflight OK"\n'
    else:
        script += """
lib=/usr/local/lib/nlp-status-storage
unit=/etc/systemd/system/nlp-status-storage
for path in "$lib" "$lib/storage_rankings.py" "$unit.service" "$unit.timer" /var/lib/nlp-status-storage /run/nlp-status-storage; do
  test ! -L "$path"
done
install -d -o root -g root -m 0755 "$lib"
if test -f "$lib/storage_rankings.py" || test -f "$unit.service" || test -f "$unit.timer"; then
  backup=$(mktemp -d /var/backups/nlp-status-storage.XXXXXXXX)
  for file in "$lib/storage_rankings.py" "$unit.service" "$unit.timer"; do
    if test -f "$file"; then cp -p "$file" "$backup/"; fi
  done
  echo "Backup saved in $backup"
fi
unchanged=false
if cmp -s storage_rankings.py "$lib/storage_rankings.py"; then unchanged=true; fi
install -o root -g root -m 0644 storage_rankings.py "$lib/"
install -o root -g root -m 0644 nlp-status-storage.service nlp-status-storage.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now nlp-status-storage.timer
state=$(systemctl show nlp-status-storage.service -p ActiveState --value)
if "$unchanged" && [[ "$state" == activating || "$state" == active ]]; then
  # Change cgroup limits in place. Never discard a scan for a limit-only update.
  group=$(systemctl show nlp-status-storage.service -p ControlGroup --value)
  if [[ -n "$group" && -r "/sys/fs/cgroup$group/memory.max" ]] && [[ "$(cat "/sys/fs/cgroup$group/memory.max")" != 8589934592 ]]; then
    mapfile -t limits < <(grep -E '^(MemoryMax|MemoryHigh|CPUQuota)=' nlp-status-storage.service)
    systemctl set-property --runtime nlp-status-storage.service "${limits[@]}"
  fi
  echo "Continuing the current scan."
else
  systemctl restart --no-block nlp-status-storage.service
fi
systemctl is-active --quiet nlp-status-storage.timer
echo "Installed. Low-priority scan scheduled."
"""
    return ("bash -c " if check else "sudo /bin/bash -c ") + shlex.quote(script)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Check units without sudo or installation")
    parser.add_argument("servers", nargs="*", help="Server1 to Server4, default all")
    args = parser.parse_args()
    hosts = args.servers or HOSTS
    if not set(hosts) <= HOSTS.keys():
        parser.error("Use Server1, Server2, Server3 or Server4.")
    failed = []
    for host in dict.fromkeys(hosts):
        print(f"\n{host}", flush=True)
        result = subprocess.run(["ssh", "-T" if args.check else "-t", "-o", "StrictHostKeyChecking=yes",
                                 "-o", "ConnectTimeout=10", host, command(host, args.check)])
        if result.returncode:
            failed.append(host)
    if failed:
        sys.exit("Failed: " + " ".join(failed))


if __name__ == "__main__":
    main()
