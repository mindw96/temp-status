"""Run an existing status agent against Lattice without editing its source.

Keep the JSON credential file readable only by its owner (chmod 600).
This wrapper is opt-in; it does not install services or edit existing agents.
"""
import argparse
from datetime import datetime, timezone
from decimal import Decimal
import fcntl
import importlib.util
import json
import math
import os
from pathlib import Path
import re
import shlex
import shutil
import stat
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlparse


MAX_FUN_JOBS = 1000
MAX_FUN_JOBS_BYTES = 2 * 1024 * 1024
STORAGE_RANKINGS = "/var/lib/nlp-status-storage/rankings.json"


def fun_job_pattern(job_id):
    """Match the displayed scalar ID, never array parents, aliases or substrings."""
    if not isinstance(job_id, str) or not re.fullmatch(r"[1-9][0-9]{3,9}", job_id):
        return None
    if len(set(job_id)) == 1:
        return "repeat"
    steps = [int(right) - int(left) for left, right in zip(job_id, job_id[1:])]
    if all(step == 1 for step in steps):
        return "ascending"
    if all(step == -1 for step in steps):
        return "descending"
    if re.fullmatch(r"[1-9]0{3,9}", job_id):
        return "round"
    return None


def _fun_jobs_timestamp(value):
    if not isinstance(value, str) or not re.fullmatch(
            r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z", value):
        raise ValueError("Invalid archive timestamp")
    return datetime.fromisoformat(value[:-1] + "+00:00")


def _read_fun_jobs(path):
    """Reject damaged or unsafe archives without ever replacing their contents."""
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        return None
    with os.fdopen(fd, "r", encoding="utf-8") as stream:
        info = os.fstat(stream.fileno())
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid()
                or stat.S_IMODE(info.st_mode) != 0o600
                or info.st_size > MAX_FUN_JOBS_BYTES):
            raise ValueError("Invalid archive file")
        archive = json.load(stream)
    if (not isinstance(archive, dict)
            or set(archive) != {"version", "started_at", "records"}
            or type(archive["version"]) is not int or archive["version"] != 1
            or not isinstance(archive["records"], list)
            or len(archive["records"]) > MAX_FUN_JOBS):
        raise ValueError("Invalid archive format")
    started_at = _fun_jobs_timestamp(archive["started_at"])
    seen = set()
    record_fields = {"job_id", "name", "user", "pattern", "first_seen_at"}
    for record in archive["records"]:
        if (not isinstance(record, dict)
                or set(record) not in (record_fields, record_fields | {"source", "submitted_at"})
                or fun_job_pattern(record["job_id"]) is None
                or record["pattern"] != fun_job_pattern(record["job_id"])
                or record["job_id"] in seen
                or not isinstance(record["name"], str) or len(record["name"]) > 500
                or not isinstance(record["user"], str) or len(record["user"]) > 80
                or _fun_jobs_timestamp(record["first_seen_at"]) < started_at):
            raise ValueError("Invalid archive record")
        if "source" in record:
            submitted_at = _fun_jobs_timestamp(record["submitted_at"])
            if (record["source"] != "sacct"
                    or submitted_at < datetime(1970, 1, 1, tzinfo=timezone.utc)
                    or submitted_at > _fun_jobs_timestamp(record["first_seen_at"])):
                raise ValueError("Invalid archive history")
        seen.add(record["job_id"])
    return archive


def _write_fun_jobs(path, archive):
    """Replace only after a complete, private file has reached the filesystem."""
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8",
                                         prefix="." + path.name + ".",
                                         dir=path.parent, delete=False) as stream:
            temporary = Path(stream.name)
            os.fchmod(stream.fileno(), 0o600)
            json.dump(archive, stream, ensure_ascii=False, separators=(",", ":"))
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
        temporary = None
        directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def collect_fun_jobs(path_value, jobs):
    """Keep the shared archive at the collector, outside ephemeral web storage."""
    previous = {"version": 1, "status": "unavailable", "started_at": None, "records": []}
    try:
        if not isinstance(path_value, str) or not path_value or not isinstance(jobs, list):
            return previous
        path = Path(path_value)
        if not path.is_absolute():
            return previous
        lock_fd = os.open(str(path) + ".lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        with os.fdopen(lock_fd, "a") as lock:
            info = os.fstat(lock.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid():
                return previous
            os.fchmod(lock.fileno(), 0o600)
            # A separate inode stays locked across the archive's atomic rename.
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
            archive = _read_fun_jobs(path)
            now = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
            changed = archive is None
            if archive is None:
                archive = {"version": 1, "started_at": now, "records": []}
            else:
                previous = {**archive, "status": "unavailable", "records": list(archive["records"])}
                # A corrected system clock must not create an internally invalid archive.
                if _fun_jobs_timestamp(now) < _fun_jobs_timestamp(archive["started_at"]):
                    return previous
            seen = {record["job_id"] for record in archive["records"]}
            for job in jobs:
                if not isinstance(job, dict):
                    continue
                value = job.get("job_id")
                job_id = str(value) if type(value) is int else value
                pattern = fun_job_pattern(job_id)
                if not pattern or job_id in seen:
                    continue
                if len(archive["records"]) >= MAX_FUN_JOBS:
                    break
                archive["records"].append({
                    "job_id": job_id,
                    "name": job["name"][:500] if isinstance(job.get("name"), str) else "",
                    "user": job["user"][:80] if isinstance(job.get("user"), str) else "",
                    "pattern": pattern,
                    "first_seen_at": now,
                })
                seen.add(job_id)
                changed = True
            if changed:
                _write_fun_jobs(path, archive)
            return {**archive, "status": "full" if len(archive["records"]) >= MAX_FUN_JOBS else "ok"}
    except (OSError, ValueError, TypeError, OverflowError, RecursionError):
        # Keep normal reporting alive; never log job metadata, paths or secrets.
        return previous


def install_fun_jobs(module, kind, path_value=None):
    """Opt in only the configured Slurm collector; no additional scheduler query."""
    if kind != "slurm" or path_value is None:
        return
    original_build_payload = module.build_payload

    def build_payload():
        payload = original_build_payload()
        if isinstance(payload, dict):
            payload["fun_jobs"] = collect_fun_jobs(path_value, payload.get("squeue"))
        return payload

    module.build_payload = build_payload


def install_sbatch_rankings(module, kind, path_value=None):
    """Read only the administrator's small aggregate, never privileged history."""
    if kind != "slurm" or path_value is None:
        return
    original_build_payload = module.build_payload

    def build_payload():
        payload = original_build_payload()
        if not isinstance(payload, dict):
            return payload
        rankings = {"version": 1, "status": "unavailable"}
        try:
            if not isinstance(path_value, str) or not Path(path_value).is_absolute():
                raise ValueError("Invalid aggregate path")
            fd = os.open(path_value, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            with os.fdopen(fd, "rb") as stream:
                info = os.fstat(stream.fileno())
                if (not stat.S_ISREG(info.st_mode)
                        or info.st_uid not in (0, os.getuid())
                        or stat.S_IMODE(info.st_mode) & 0o022
                        or info.st_size > 65536):
                    raise ValueError("Unsafe aggregate file")
                value = json.loads(stream.read(65537))
                if not isinstance(value, dict) or value.get("version") != 1:
                    raise ValueError("Invalid aggregate")
                # Only aggregate fields leave Server1; detailed records stay local.
                rankings = {key: value.get(key) for key in (
                    "version", "status", "collected_at", "timezone", "history_start", "periods")}
        except (OSError, ValueError, TypeError, RecursionError):
            pass
        payload["sbatch_rankings"] = rankings
        return payload

    module.build_payload = build_payload


def slurm_number(value):
    """Read Slurm's optional numeric value without treating its set flag as data."""
    if isinstance(value, dict):
        if value.get("set") is not True or value.get("infinite") is not False:
            return None
        value = value.get("number")
    if isinstance(value, bool) or value is None:
        return None
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return number if math.isfinite(number) and number >= 0 else None


def slurm_identity(value):
    if isinstance(value, dict):
        value = slurm_number(value)
    if value is None or isinstance(value, bool):
        return ""
    if isinstance(value, (int, float)):
        if not math.isfinite(value) or value < 0 or int(value) != value:
            return ""
        return str(int(value))
    return str(value).strip()


def slurm_job_identities(job):
    """Only exact job IDs, SLUIDs and individual array task IDs are aliases."""
    step = job.get("step_id")
    step = step if isinstance(step, dict) else {}
    identities = {slurm_identity(value) for value in (
        job.get("job_id"), job.get("sluid"), step.get("sluid"), step.get("job_id"))}
    array_id, task_id = slurm_number(job.get("array_job_id")), slurm_number(job.get("array_task_id"))
    if (array_id is not None and array_id > 0 and array_id.is_integer()
            and task_id is not None and task_id.is_integer() and task_id < 4294967294):
        identities.add(f"{int(array_id)}_{int(task_id)}")
    elif array_id is not None and array_id > 0 and array_id.is_integer():
        task_range = job.get("array_task_string")
        if isinstance(task_range, str) and re.fullmatch(r"\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*(?:%\d+)?", task_range):
            identities.add(f"{int(array_id)}_[{task_range}]")
    return identities - {""}


def slurm_gpu_count(tres):
    """Read total GPU TRES without counting generic and typed totals twice."""
    if not isinstance(tres, str):
        return None
    counts = {}
    for entry in tres.split(","):
        key, separator, value = entry.strip().partition("=")
        key, value = key.strip(), value.strip()
        if key != "gres/gpu" and not key.startswith("gres/gpu:"):
            continue
        # A duplicate or malformed GPU entry makes this total ambiguous. Do not
        # substitute a partial sum or turn unavailable data into zero GPUs.
        if (not re.fullmatch(r"gres/gpu(?::[^\s,=]+)?", key)
                or separator != "=" or not re.fullmatch(r"[0-9]+", value)
                or key in counts):
            return None
        try:
            counts[key] = int(value)
        except ValueError:
            return None
    if "gres/gpu" in counts:
        return counts["gres/gpu"]
    return sum(counts.values()) if counts else None




MAX_GPU_INDICES = 256
_NODE_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}\Z")
_ACTIVE_STATES = {"RUNNING", "R", "SUSPENDED", "S", "COMPLETING", "CG",
                  "CONFIGURING", "CF", "STAGE_OUT", "SO"}


def _allocation_integer(value):
    if isinstance(value, dict):
        if value.get("set") is not True or value.get("infinite") is not False:
            return None
        value = value.get("number")
    return value if type(value) is int and value >= 0 else None


def _allocation_active(job):
    state = job.get("job_state")
    states = state if isinstance(state, list) else re.split(r"[+,\s]+", state or "") if isinstance(state, str) else []
    states = {value.upper() for value in states if isinstance(value, str)}
    return bool(states & _ACTIVE_STATES) and not bool(states & {"PENDING", "PD"})


def _allocation_single_allocated_node(job):
    """A single allocated node has no ambiguous GRES-detail-to-node ordering."""
    resources = job.get("job_resources")
    resources = resources if isinstance(resources, dict) else {}
    nodes = resources.get("nodes")
    nodes = nodes if isinstance(nodes, dict) else {}
    allocation = nodes.get("allocation")
    if not isinstance(allocation, list) or len(allocation) != 1:
        return None
    entry = allocation[0]
    name = entry.get("name") if isinstance(entry, dict) else None
    if not isinstance(name, str) or not _NODE_NAME.fullmatch(name):
        return None
    # These fields all describe the allocation, never required_nodes/batch_host.
    for count in (nodes.get("count"), job.get("node_count")):
        if count is not None and _allocation_integer(count) != 1:
            return None
    for listed in (nodes.get("list"), job.get("nodes")):
        if listed is not None and listed != name:
            return None
    if entry.get("index") is not None and _allocation_integer(entry["index"]) != 0:
        return None
    return name


def _allocation_split_gres(text):
    """Split GRES entries without splitting commas inside an IDX bitmap."""
    if not isinstance(text, str) or len(text) > 16384:
        return None
    depth, start, entries = 0, 0, []
    for index, char in enumerate(text):
        if char == "(":
            depth += 1
            if depth > 1:
                return None
        elif char == ")":
            depth -= 1
            if depth < 0:
                return None
        elif char == "," and depth == 0:
            entries.append(text[start:index].strip())
            start = index + 1
    if depth:
        return None
    entries.append(text[start:].strip())
    return entries


def _allocation_gpu_indices(text):
    entries = _allocation_split_gres(text)
    if not entries:
        return None
    selected = set()
    for entry in entries:
        match = re.fullmatch(r"([A-Za-z_][A-Za-z0-9_/-]*)(?::([^:(),\s]+))?:(\d+)(?:\(([^()]*)\))?", entry)
        if match is None:
            return None
        if match[1] != "gpu":
            continue
        if len(match[3]) > 4:
            return None
        count = int(match[3])
        if count > MAX_GPU_INDICES or match[4] is None or not match[4].startswith("IDX:"):
            return None
        bitmap = match[4][4:]
        group = set()
        if not bitmap and count == 0:
            continue
        for item in bitmap.split(","):
            part = re.fullmatch(r"(\d{1,4})(?:-(\d{1,4}))?", item)
            if part is None:
                return None
            first, last = int(part[1]), int(part[2] or part[1])
            if first > last or last >= MAX_GPU_INDICES:
                return None
            for index in range(first, last + 1):
                if index in group or index in selected:
                    return None
                group.add(index)
        if len(group) != count:
            return None
        selected.update(group)
    return sorted(selected)


def slurm_gpu_allocations(job, allocated_gpus):
    """Return [{node, gres_indices}], [] for explicit zero, or None if unknown.

    allocated_gpus is the validated AllocTRES GPU total from the caller. A
    request count, process count or bare node name cannot identify allocated
    devices. Multi-node details are intentionally not zipped to node names:
    older/newer Slurm schemas can omit node slots without naming their owner.
    """
    if (not isinstance(job, dict) or not _allocation_active(job)
            or type(allocated_gpus) is not int or not 0 <= allocated_gpus <= MAX_GPU_INDICES):
        return None
    details = job.get("gres_detail")
    if allocated_gpus == 0 and details in (None, []):
        return []
    node = _allocation_single_allocated_node(job)
    if node is None or not isinstance(details, list) or len(details) != 1:
        return None
    indices = _allocation_gpu_indices(details[0])
    if indices is None or len(indices) != allocated_gpus:
        return None
    return [{"node": node, "gres_indices": indices}] if indices else []


def slurm_time_limit(value):
    """Format squeue's minute-based time_limit, never elapsed/start/end times.

    Slurm's optional-number JSON uses infinite=true independently of set. Its
    complex form uses integer minutes, null, or the string "Infinity" instead.
    Keep an unset/invalid limit unavailable rather than inventing a duration.
    """
    if isinstance(value, dict):
        if type(value.get("set")) is not bool or type(value.get("infinite")) is not bool:
            return None
        if value["infinite"]:
            return "UNLIMITED"
        if not value["set"]:
            return None
        value = value.get("number")
        # Wrapped finite values cannot legitimately contain sentinel numbers.
        if type(value) is not int or not 0 <= value < 4294967294:
            return None
    elif value == "Infinity" or type(value) is int and value == 4294967295:
        return "UNLIMITED"
    elif type(value) is not int or not 0 <= value < 4294967294:
        return None
    days, minutes = divmod(value, 24 * 60)
    hours, minutes = divmod(minutes, 60)
    clock = f"{hours:02d}:{minutes:02d}:00"
    return f"{days}-{clock}" if days else clock


def slurm_job_request(job):
    """Keep requested and allocated TRES separate and retain minimum RAM scope."""
    tres = job.get("tres_req_str")
    fields = dict(re.findall(r"(?:^|,)\s*(cpu|mem)=([^,\s]+)", tres)) if isinstance(tres, str) else {}
    result = {}
    qos = job.get("qos")
    if (isinstance(qos, str) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}", qos)
            and qos.lower() not in {"unknown", "none", "null"}):
        result["qos"] = qos
    state = job.get("job_state")
    states = state if isinstance(state, list) else [state]
    if "PENDING" in states or "PD" in states:
        priority = _allocation_integer(job.get("priority"))
        if priority is not None and priority < 4294967294:
            result["priority"] = priority
    time_limit = slurm_time_limit(job.get("time_limit"))
    if time_limit is not None:
        result["time_limit"] = time_limit
    cpus = slurm_number(fields.get("cpu"))
    if cpus is None or not cpus.is_integer():
        cpus = slurm_number(job.get("cpus"))
    if cpus is not None and cpus.is_integer():
        result["req_cpus"] = str(int(cpus))
    for field, source in (("req_gpus", "tres_req_str"), ("alloc_gpus", "tres_alloc_str")):
        gpus = slurm_gpu_count(job.get(source))
        if gpus is not None:
            result[field] = str(gpus)

    node_memory = slurm_number(job.get("memory_per_node"))
    cpu_memory = slurm_number(job.get("memory_per_cpu"))
    # --mem=0 requests all memory on each node, rather than zero job memory.
    if node_memory == 0:
        result.update(req_mem="0M", req_mem_scope="node")
    else:
        memory = fields.get("mem", "")
        if re.fullmatch(r"\d+(?:\.\d+)?[KMGTPE]?", memory, re.IGNORECASE):
            result.update(req_mem=memory.upper() if re.search(r"[A-Za-z]", memory) else memory + "M",
                          req_mem_scope="total")
        elif node_memory is not None or cpu_memory is not None:
            mib, scope = (node_memory, "node") if node_memory is not None else (cpu_memory, "cpu")
            # Keep large MiB requests exact and in the dashboard's decimal syntax.
            result.update(req_mem=f"{Decimal(str(mib)).normalize():f}M", req_mem_scope=scope)
    allocations = slurm_gpu_allocations(job, slurm_gpu_count(job.get("tres_alloc_str")))
    if allocations is not None:
        result["gpu_allocations"] = allocations
    return result


_WEIGHTED_FACTORS = ("age", "association", "fairshare", "job_size", "partition", "qos")
_SPRIO_FORMAT = "%i|%r|%Y|%A|%B|%F|%J|%P|%Q|%S|%N|%T"


def _sprio_points(columns):
    """Use weighted points from sprio, not normalized factors or guessed weights."""
    if (len(columns) != 12
            or not all(re.fullmatch(r"[0-9]{1,10}", value) for value in columns[2:9])
            or not all(re.fullmatch(r"-?[0-9]{1,10}", value) for value in columns[9:11])):
        return None
    priority, *weighted, site, nice = map(int, columns[2:11])
    if (not 0 < priority < 4294967294 or max(weighted) >= 4294967294
            or max(abs(site), abs(nice)) > 2147483645):
        return None
    # %T is empty when no TRES contributes. Keep only the sum, never names.
    tres = {}
    for entry in columns[11].split(",") if columns[11] else []:
        key, _, value = entry.partition("=")
        if (len(tres) >= 64 or key in tres or not re.fullmatch(r"[A-Za-z0-9_./:-]+", key)
                or not re.fullmatch(r"-?[0-9]{1,10}", value) or abs(int(value)) >= 4294967294):
            return None
        tres[key] = int(value)
    points = dict(zip(_WEIGHTED_FACTORS, weighted))
    # Slurm subtracts %N. All values sent to the dashboard are additive.
    points.update(site=site, nice=-nice, tres=sum(tres.values()))
    # Individual factors are rounded, %Y truncates the sum (minimum 1).
    # Direct priority overrides can have no reported contributions at all.
    tolerance = (len(weighted) + len(tres) + 1) // 2
    if (not any(points.values()) or abs(points["tres"]) >= 4294967294
            or abs(max(1, sum(points.values())) - priority) > tolerance):
        return None
    return priority, points


def _pending_priorities():
    """One local, read-only multifactor query. Fail closed without losing squeue."""
    try:
        result = subprocess.run(
            ["sprio", "--local", "--noheader", "--format=" + _SPRIO_FORMAT],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=3, check=True)
    except (OSError, subprocess.SubprocessError, ValueError):
        return {}
    output = result.stdout
    if not isinstance(output, str) or len(output) > 2 * 1024 * 1024 or output.count("\n") > 20000:
        return {}
    rows = {}
    for line in output.splitlines():
        if len(line) > 4096:
            continue
        columns = [field.strip() for field in line.split("|")]
        if (len(columns) < 2 or not re.fullmatch(r"[1-9][0-9]{0,9}", columns[0])
                or not _NODE_NAME.fullmatch(columns[1])):
            continue
        key = (columns[0], columns[1])
        rows[key] = None if key in rows else _sprio_points(columns)
    return rows


def _has_labgpu24_policy(config):
    """Recognize the reviewed policy only. Never publish Slurm config data."""
    expected = {
        "prioritytype": "priority/multifactor", "prioritysitefactorplugin": "site_factor/labgpu24",
        "priorityweightage": "1000", "prioritymaxage": "7-00:00:00", "priorityweightfairshare": "0",
    }
    found = {}
    try:
        with config.open(encoding="utf-8") as stream:
            for line in stream:
                setting = line.partition("#")[0].strip()
                if re.match(r"(?i)^include\s", setting):
                    return False
                key, _, value = setting.partition("=")
                key = key.strip().lower()
                if key in expected:
                    if key in found:
                        return False
                    found[key] = value.strip()
    except (OSError, UnicodeError):
        return False
    return found == expected


def install_slurm_job_requests(module, kind):
    """Fill requests in one bulk query, including jobs beyond the source's cap."""
    if kind != "slurm" or not callable(getattr(module, "run_slurm_json", None)):
        return
    original_build_payload = module.build_payload
    priorities, next_query = {}, 0

    def build_payload():
        nonlocal priorities, next_query
        payload = original_build_payload()
        if isinstance(payload, dict):
            payload.pop("priority_policy", None)
        jobs = payload.get("squeue") if isinstance(payload, dict) else None
        if not isinstance(jobs, list) or not jobs:
            return payload
        # QoS and priority require an exact match in this fresh bulk query.
        for job in jobs:
            if isinstance(job, dict):
                job.pop("qos", None)
                job.pop("priority", None)
                job.pop("priority_factors", None)
        try:
            report = module.run_slurm_json(["squeue", "--json"], quiet=True)
        except Exception:
            return payload
        if not isinstance(report, dict) or report.get("errors") or not isinstance(report.get("jobs"), list):
            return payload
        by_id = {}
        for raw_job in report["jobs"]:
            if not isinstance(raw_job, dict):
                continue
            for identity in slurm_job_identities(raw_job):
                # Do not choose one job when the producer gives ambiguous IDs.
                by_id[identity] = None if identity in by_id else raw_job
        pending = []
        for job in jobs:
            if not isinstance(job, dict):
                continue
            # Source aliases can contain an array parent for an aggregate/sibling.
            # Match the displayed ID itself, never those inferred parent aliases.
            raw_job = by_id.get(slurm_identity(job.get("job_id")))
            if raw_job is not None:
                job.update(slurm_job_request(raw_job))
                if job.get("job_state") not in ("PENDING", "PD") or not job.get("priority"):
                    continue
                # sprio %i is the scalar ID, including for individual array
                # tasks. Resolve it through the exact squeue row, never a parent.
                step = raw_job.get("step_id")
                job_id = slurm_identity(raw_job.get("job_id"))
                if not job_id and isinstance(step, dict):
                    job_id = slurm_identity(step.get("job_id"))
                partition = job.get("partition")
                if (by_id.get(job_id) is raw_job and re.fullmatch(r"[1-9][0-9]{0,9}", job_id)
                        and isinstance(partition, str) and _NODE_NAME.fullmatch(partition)
                        and raw_job.get("partition", partition) == partition):
                    pending.append((job, (job_id, partition)))
        now = time.monotonic()
        if pending and now >= next_query:
            next_query = now + 15
            priorities = _pending_priorities()
        if pending and _has_labgpu24_policy(Path(os.environ.get("SLURM_CONF") or "/etc/slurm/slurm.conf")):
            payload["priority_policy"] = "labgpu24_v1"
        for job, key in pending:
            match = priorities.get(key)
            if match and match[0] == job["priority"]:
                job["priority_factors"] = match[1]
        return payload

    module.build_payload = build_payload


def slurm_gpu_rule_pools(output):
    """Publish only explicit generic GPU caps, never sums of model limits."""
    if not isinstance(output, str) or len(output.encode("utf-8")) > 65536:
        raise ValueError("Invalid QoS output")
    pools, seen = [], set()
    for line in output.splitlines():
        if not line:
            continue
        columns = line.split("|")
        if len(columns) != 2:
            raise ValueError("Invalid QoS columns")
        qos, tres = columns
        if not re.match(r"lg_s[1-4]_", qos):
            continue
        if (len(qos) > 128
                or not re.fullmatch(r"lg_s[1-4]_[A-Za-z0-9][A-Za-z0-9_.-]*", qos)
                or qos in seen):
            raise ValueError("Invalid pool QoS")
        seen.add(qos)
        gpus, keys = None, set()
        for entry in tres.split(",") if tres else []:
            key, separator, value = entry.partition("=")
            if (separator != "=" or not re.fullmatch(r"[A-Za-z0-9_./:-]+", key)
                    or not value or re.search(r"[\s|\x00-\x1f\x7f]", value)
                    or key in keys):
                raise ValueError("Invalid pool TRES")
            keys.add(key)
            if key == "gres/gpu" or key.startswith("gres/gpu:"):
                if (not re.fullmatch(r"gres/gpu(?::[A-Za-z0-9_.-]+)?", key)
                        or not re.fullmatch(r"[0-9]{1,5}", value) or int(value) > 10000):
                    raise ValueError("Invalid pool GPU cap")
                if key == "gres/gpu":
                    gpus = int(value)
        pools.append({"qos": qos, "gpus": gpus})
    return pools


def install_gpu_rules(module, kind):
    """Refresh small read-only pool limits independently of active queue jobs."""
    if kind != "slurm":
        return
    original_build_payload = module.build_payload
    cached = {"status": "unavailable", "collected_at": None, "pools": []}
    next_query = 0

    def build_payload():
        nonlocal cached, next_query
        payload = original_build_payload()
        if (not isinstance(payload, dict) or not isinstance(payload.get("sinfo"), list)
                or not isinstance(payload.get("squeue"), list)):
            return payload
        now = time.monotonic()
        if now >= next_query:
            next_query = now + 60
            cached = {"status": "unavailable", "collected_at": None, "pools": []}
            try:
                result = subprocess.run(
                    ["sacctmgr", "-n", "-P", "show", "qos", "format=Name,GrpTRES"],
                    capture_output=True, text=True, timeout=5, check=True)
                pools = slurm_gpu_rule_pools(result.stdout)
                cached = {"status": "ok", "collected_at": datetime.now(timezone.utc)
                          .isoformat(timespec="milliseconds").replace("+00:00", "Z"),
                          "pools": pools}
            except (OSError, subprocess.SubprocessError, ValueError, TypeError, OverflowError):
                # Optional policy collection must not stop normal GPU/queue reports.
                pass
        payload["gpu_rules"] = cached
        return payload

    module.build_payload = build_payload


def _disk_ranking(disk):
    if not isinstance(disk, dict):
        return None
    at, rows = disk.get("measured_at"), disk.get("rows")
    if (type(at) is not int or not 10**12 <= at <= time.time() * 1000 + 60000
            or not isinstance(rows, list) or len(rows) > 128):
        return None
    users = {}
    for row in rows:
        if not isinstance(row, dict):
            return None
        user, size = row.get("user"), row.get("bytes")
        if (not isinstance(user, str) or not re.fullmatch(r"[a-z][a-z0-9_-]{0,31}", user)
                or user in users or type(size) is not int or not 0 <= size < 2**53):
            return None
        users[user] = size
    users.pop("mindw", None)
    top = sorted(users, key=lambda user: (-users[user], user))[:3]
    return {"measured_at": at, "rows": [{"user": user, "bytes": users[user]} for user in top]}


def _storage_rankings():
    # The node reporter only reads a small local cache, never the user directories.
    try:
        fd = os.open(STORAGE_RANKINGS, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(fd)
            if (not stat.S_ISREG(info.st_mode) or info.st_uid != 0
                    or info.st_mode & 0o022 or info.st_size > 16384):
                return {}
            raw = stream.read(16385)
        data = json.loads(raw) if len(raw) <= 16384 else None
        if isinstance(data, dict):
            return {disk: value for disk in ("main", "data")
                    if (value := _disk_ranking(data.get(disk))) is not None}
    except (OSError, ValueError, RecursionError):
        pass
    return {}


def install_storage_reporting(module, kind):
    """Attach monitored paths and cloud free space without editing source agents."""
    if kind not in ("node", "cloud-gpu"):
        return
    original_build_payload = module.build_payload

    def build_payload():
        payload = original_build_payload()
        if not isinstance(payload, dict):
            return payload
        payload.pop("storage_rankings", None)
        if kind == "node":
            # Preserve the original psutil readings, including available space.
            for field, attribute in (("disk_path", "DISK_PATH"),
                                     ("subdisk_path", "SUBDISK_PATH")):
                path = getattr(module, attribute, None)
                if isinstance(path, str) and path:
                    payload[field] = path
            if payload.get("server_name") in ("devbox", "server2", "ubuntu", "server4"):
                rankings = _storage_rankings()
                if rankings:
                    payload["storage_rankings"] = rankings
            return payload

        system = payload.get("system")
        if not isinstance(system, dict):
            return payload
        path = getattr(module, "DISK_PATH", system.get("disk_path"))
        if not isinstance(path, str) or not path:
            return payload
        system["disk_path"] = path
        try:
            usage = shutil.disk_usage(path)
        except OSError:
            # A failed new reading must not masquerade as available capacity.
            for field in ("total_disk_gb", "used_disk_gb", "free_disk_gb", "disk_percent"):
                system[field] = None
        else:
            # Linux shutil.free uses f_bavail: total - used would include blocks
            # reserved for the administrator and overstate usable capacity.
            system.update({
                "total_disk_gb": round(usage.total / 1024 ** 3, 1),
                "used_disk_gb": round(usage.used / 1024 ** 3, 1),
                "free_disk_gb": round(usage.free / 1024 ** 3, 1),
                "disk_percent": round(100 * usage.used / (usage.used + usage.free), 1)
                if usage.used + usage.free else 0,
            })
        return payload

    module.build_payload = build_payload


def slurm_gpu_minor_order(config, *, physical_count=None):
    """Read an unambiguous explicit NVIDIA File order from the local GRES file.

    GRES indices enumerate configured devices; they are not NVML GPU indices.
    Unsupported conditional, included, MIG or count-only configurations are left
    unavailable rather than assigning ownership to a guessed physical device.
    """
    if not isinstance(config, str):
        return None
    minors = []
    autodetect = False
    for line in config.splitlines():
        try:
            tokens = shlex.split(line, comments=True)
        except ValueError:
            return None
        if not tokens:
            continue
        fields = {}
        for token in tokens:
            key, separator, value = token.partition("=")
            key = key.lower()
            if separator != "=" or not key or not value or key in fields:
                return None
            fields[key] = value
        if "include" in fields or "nodename" in fields:
            return None
        mode = fields.get("autodetect", "off").lower()
        if mode not in ("off", "nvml", "nvidia"):
            return None
        autodetect |= mode != "off"
        if fields.get("name", "").lower() != "gpu":
            continue
        if ("multiplefiles" in fields or "file" not in fields
                or "countonly" in fields.get("flags", "").lower().split(",")):
            return None
        devices = fields["file"]
        files = list(re.finditer(r"/dev/nvidia(\d+|\[[0-9,-]+\])", devices))
        if not files or ",".join(match.group() for match in files) != devices:
            return None
        line_minors = []
        for match in files:
            expression = match.group(1).strip("[]")
            for item in expression.split(","):
                values = item.split("-")
                if (len(values) not in (1, 2) or any(not re.fullmatch(r"[0-9]+", value) for value in values)
                        or any(len(value) > 5 for value in values)):
                    return None
                start, end = int(values[0]), int(values[-1])
                if not 0 <= start <= end <= 65535 or end - start >= 256:
                    return None
                line_minors.extend(range(start, end + 1))
                if len(line_minors) > 256:
                    return None
        count = fields.get("count")
        if count is not None and (not re.fullmatch(r"[0-9]{1,3}", count) or int(count) != len(line_minors)):
            return None
        minors.extend(line_minors)
        if len(minors) > 256:
            return None
    # Slurm requires device File entries in increasing numeric order. A changed
    # or unsupported configuration must not silently reshuffle existing jobs.
    if not minors or any(previous >= current for previous, current in zip(minors, minors[1:])):
        return None
    # AutoDetect can add devices beyond the explicit File records.
    if autodetect and physical_count is not None and len(minors) != physical_count:
        return None
    return minors


def install_slurm_gpu_mapping(module, kind):
    """Attach the verified GRES index while retaining the agent's NVML identity."""
    if kind != "node":
        return
    original_build_payload = module.build_payload

    def build_payload():
        payload = original_build_payload()
        gpus = payload.get("gpus") if isinstance(payload, dict) else None
        if not isinstance(gpus, list):
            return payload
        for gpu in gpus:
            if isinstance(gpu, dict):
                gpu.pop("slurm_gres_index", None)
        try:
            minors = slurm_gpu_minor_order(Path("/etc/slurm/gres.conf").read_text(), physical_count=len(gpus))
        except (OSError, UnicodeError):
            return payload
        if minors is None:
            return payload
        by_minor = {}
        for gpu in gpus:
            if not isinstance(gpu, dict):
                return payload
            minor = slurm_number(gpu.get("minor_number"))
            if minor is None or not minor.is_integer() or minor in by_minor:
                return payload
            by_minor[int(minor)] = gpu
        # GPUs reserved outside Slurm are still reported, without a GRES index.
        if not set(minors).issubset(by_minor):
            return payload
        for index, minor in enumerate(minors):
            by_minor[minor]["slurm_gres_index"] = index
        return payload

    module.build_payload = build_payload


def install_report_backoff(module, interval):
    """Let the original agent loop slow down on failed or quota-limited posts."""
    original_post = module.SESSION.post
    failures = 0

    def post(*args, **kwargs):
        nonlocal failures
        try:
            response = original_post(*args, **kwargs)
        except Exception:
            failures += 1
            module.REPORT_INTERVAL_SEC = min(300, interval * 2 ** min(failures, 8))
            raise
        if 200 <= response.status_code < 300:
            failures = 0
            module.REPORT_INTERVAL_SEC = interval
        else:
            failures += 1
            try:
                retry_after = float(getattr(response, 'headers', {}).get('Retry-After', 0))
            except (TypeError, ValueError):
                retry_after = 0
            if not math.isfinite(retry_after):
                retry_after = 0
            module.REPORT_INTERVAL_SEC = max(interval, min(300, max(
                retry_after, interval * 2 ** min(failures, 8))))
        return response

    module.SESSION.post = post


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("kind", choices=("node", "slurm", "cloud-gpu"))
    parser.add_argument("--config", required=True)
    parser.add_argument("--agent-dir", default="/home/mindw/status_agent")
    parser.add_argument("--once", action="store_true")
    args = parser.parse_args()
    config_path = Path(args.config)
    if stat.S_IMODE(config_path.stat().st_mode) & 0o077:
        parser.error("Credential file must have mode 600")
    config = json.loads(config_path.read_text())
    base_url = config["site_url"].rstrip("/")
    url = urlparse(base_url)
    if url.scheme != "https" or not url.hostname or url.username or url.password or url.query or url.fragment or url.path:
        parser.error("site_url must be an HTTPS origin")
    auth_mode = config.get("auth_mode", "sites")
    if auth_mode not in ("sites", "cloudflare"):
        parser.error("auth_mode must be sites or cloudflare")
    required_keys = ("report_token", "sites_bypass_token") if auth_mode == "sites" else ("report_token",)
    for key in required_keys:
        if not isinstance(config.get(key), str) or not config[key]:
            parser.error(f"Missing {key}")
    interval = config.get('report_interval_sec', 15 if auth_mode == 'cloudflare' else 5)
    if (isinstance(interval, bool) or not isinstance(interval, (int, float))
            or not math.isfinite(interval) or not 1 <= interval <= 300):
        parser.error('report_interval_sec must be a number from 1 to 300')
    os.environ['REPORT_INTERVAL_SEC'] = str(interval)
    os.environ["DASHBOARD_URL"] = base_url + "/api/report/" + args.kind
    for key in ("NODE_REPORT_TOKEN", "SLURM_REPORT_TOKEN", "STATUS_REPORT_TOKEN"):
        os.environ[key] = config["report_token"]
    if args.kind == "cloud-gpu":
        os.environ["CLOUD_GPU_REPORT_TOKEN"] = config["report_token"]
        if config.get("disk_path"):
            os.environ["DISK_PATH"] = config["disk_path"]
    os.environ["REQUIRE_REPORT_TOKEN"] = "1"
    # This dashboard displays active jobs. Do not run redundant seven-day accounting queries.
    os.environ["ENABLE_SACCT"] = "0"
    if config.get("server_name"):
        os.environ["SERVER_NAME"] = config["server_name"]
    agent_files = {"node": "agent.py", "slurm": "slurm_agent.py", "cloud-gpu": "cloud_gpu_agent.py"}
    agent_path = Path(args.agent_dir) / agent_files[args.kind]
    spec = importlib.util.spec_from_file_location("lattice_source_agent", agent_path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    install_storage_reporting(module, args.kind)
    install_slurm_gpu_mapping(module, args.kind)
    install_slurm_job_requests(module, args.kind)
    install_gpu_rules(module, args.kind)
    install_fun_jobs(module, args.kind, config.get("fun_jobs_path"))
    install_sbatch_rankings(module, args.kind, config.get("sbatch_rankings_path"))
    if auth_mode == "sites":
        module.SESSION.headers.update({"OAI-Sites-Authorization": "Bearer " + config["sites_bypass_token"]})
    if args.once:
        payload = module.build_payload()
        if payload is None:
            print("Collection failed", file=sys.stderr)
            return 1
        result = module.SESSION.post(module.DASHBOARD_URL, json=payload, headers=module.request_headers(), timeout=20)
        try:
            accepted = result.status_code == 200 and result.json().get("ok") is True
        except ValueError:
            accepted = False
        print(json.dumps({"kind": args.kind, "http_status": result.status_code, "accepted": accepted}))
        return 0 if accepted else 1
    install_report_backoff(module, interval)
    module.main()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
