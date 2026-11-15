#!/usr/bin/env python3
"""Pool rules stay bounded, read-only and independent of normal queue reports."""
import importlib.util
from pathlib import Path
import subprocess
from types import SimpleNamespace
from unittest.mock import patch


spec = importlib.util.spec_from_file_location(
    "bridge", Path(__file__).resolve().parents[1] / "collector_bridge.py")
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)
read = bridge.slurm_gpu_rule_pools
unavailable = {"status": "unavailable", "collected_at": None, "pools": []}
command = ["sacctmgr", "-n", "-P", "show", "qos", "format=Name,GrpTRES"]

assert read("normal|gres/gpu=8\nlg_s1_rag|cpu=32,mem=100G,gres/gpu=0\n"
            "lg_s2_editing|gres/gpu=4,gres/gpu:a6000=4\nlg_s4_shared|\n"
            "lg_s3_open|gres/gpu:h100=2,gres/gpu:a100=3\n") == [
    {"qos": "lg_s1_rag", "gpus": 0},
    {"qos": "lg_s2_editing", "gpus": 4},
    {"qos": "lg_s4_shared", "gpus": None},
    {"qos": "lg_s3_open", "gpus": None},
]
assert read("lg_s4_open|cpu=16,mem=20G\n") == [{"qos": "lg_s4_open", "gpus": None}]
assert read("lg_s1_rag|gres/gpu=10000\n") == [{"qos": "lg_s1_rag", "gpus": 10000}]
assert read("normal|\nlg_s9_other|gres/gpu=99\n") == []
assert read("") == []

bad_outputs = [
    None, True, b"lg_s4_rag|gres/gpu=2", "x" * 65537,
    "Slurm database unavailable", "lg_s4_rag|gres/gpu=2|extra",
    "lg_s4_rag|gres/gpu=2\nlg_s4_rag|gres/gpu=2",
    "lg_s4_|gres/gpu=2", "lg_s4_bad name|gres/gpu=2",
    "lg_s4_" + "x" * 123 + "|gres/gpu=2",
    "lg_s4_rag|gres/gpu=", "lg_s4_rag|gres/gpu=-1",
    "lg_s4_rag|gres/gpu=1.5", "lg_s4_rag|gres/gpu=10001",
    "lg_s4_rag|gres/gpu=99999999999999999999999",
    "lg_s4_rag|gres/gpu=2,gres/gpu=3",
    "lg_s4_rag|gres/gpu:a100=2,gres/gpu:a100=2",
    "lg_s4_rag|gres/gpu:=2", "lg_s4_rag|gres/gpu:a100=bad",
    "lg_s4_rag|gres/gpu=2,", "lg_s4_rag|broken",
    "lg_s4_rag|gres/gpu=2,cpu=", "lg_s4_rag|gres/gpu=2,cpu=3,cpu=4",
    "lg_s4_rag|gres/gpu=2,mem=2 G", "lg_s4_rag|gres/gpu=2\x00",
    "lg_s4_rag|gres/gpu=2," + "mem=" + "가" * 22000,
]
for output in bad_outputs:
    try:
        read(output)
    except ValueError:
        pass
    else:
        raise AssertionError("Malformed pool output was accepted: " + repr(output)[:100])


def collector(payload=None, kind="slurm"):
    if payload is None:
        payload = {"sinfo": [{"name": "devbox"}], "squeue": []}
    module = SimpleNamespace(build_payload=lambda: payload)
    original = module.build_payload
    bridge.install_gpu_rules(module, kind)
    return module, payload, original


# Empty queues still collect rules. Fresh reports within the cache keep the
# source timestamp; the exact 60-second boundary makes a new fixed bulk query.
module, payload, _ = collector()
with patch.object(bridge.subprocess, "run", return_value=SimpleNamespace(
        stdout="normal|\nlg_s4_rag|gres/gpu=2\n")) as run, \
        patch.object(bridge.time, "monotonic", return_value=100) as monotonic:
    first = module.build_payload()
    assert first is payload and first["squeue"] == []
    rules = first["gpu_rules"]
    assert rules["status"] == "ok" and rules["pools"] == [{"qos": "lg_s4_rag", "gpus": 2}]
    assert rules["collected_at"].endswith("Z")
    run.assert_called_once_with(command, capture_output=True, text=True, timeout=5, check=True)
    monotonic.return_value = 159.999
    assert module.build_payload()["gpu_rules"] is rules
    assert run.call_count == 1
    monotonic.return_value = 160
    run.return_value.stdout = "lg_s4_rag|gres/gpu=0\n"
    assert module.build_payload()["gpu_rules"]["pools"] == [{"qos": "lg_s4_rag", "gpus": 0}]
    assert run.call_count == 2
    monotonic.return_value = 220
    run.side_effect = subprocess.CalledProcessError(1, command)
    assert module.build_payload()["gpu_rules"] == unavailable
    monotonic.return_value = 279.999
    assert module.build_payload()["gpu_rules"] == unavailable
    assert run.call_count == 3
    monotonic.return_value = 280
    run.side_effect = None
    run.return_value.stdout = "lg_s4_shared|\n"
    assert module.build_payload()["gpu_rules"]["pools"] == [{"qos": "lg_s4_shared", "gpus": None}]
    assert run.call_count == 4

# Every failure is contained and cached without retaining a false-success time.
failures = [FileNotFoundError(), PermissionError(), subprocess.TimeoutExpired(command, 5),
            subprocess.CalledProcessError(1, command), UnicodeDecodeError("utf8", b"\xff", 0, 1, "bad")]
for failure in failures:
    module, payload, _ = collector({"sinfo": [], "squeue": [{"job_id": "12"}]})
    with patch.object(bridge.subprocess, "run", side_effect=failure) as run, \
            patch.object(bridge.time, "monotonic", return_value=100):
        assert module.build_payload() is payload
        assert payload["squeue"] == [{"job_id": "12"}] and payload["sinfo"] == []
        assert payload["gpu_rules"] == unavailable
        assert module.build_payload()["gpu_rules"] == unavailable
        assert run.call_count == 1
for output in bad_outputs:
    module, payload, _ = collector()
    with patch.object(bridge.subprocess, "run", return_value=SimpleNamespace(stdout=output)), \
            patch.object(bridge.time, "monotonic", return_value=100):
        assert module.build_payload() is payload
        assert payload["gpu_rules"] == unavailable

# The wrapper neither changes other collectors nor invokes Slurm for failed or
# non-Slurm builders, including the existing bridge configuration-test fixture.
for kind in ("node", "cloud-gpu"):
    module, _, original = collector(kind=kind)
    assert module.build_payload is original
for payload in (None, [], {}, {"test_payload": True}, {"sinfo": [], "squeue": None}):
    module = SimpleNamespace(build_payload=lambda: payload)
    bridge.install_gpu_rules(module, "slurm")
    with patch.object(bridge.subprocess, "run") as run:
        assert module.build_payload() is payload
        run.assert_not_called()

print("PASS: bounded pool GPU caps, zero versus uncapped and typed limits; fixed read-only query, 60-second success/failure cache, empty queues, and report failure isolation")
