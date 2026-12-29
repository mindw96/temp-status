import sys
from pathlib import Path
from unittest.mock import patch
import subprocess
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "agents"))
import baro_agent as agent


class BaroReports(unittest.TestCase):
    def test_processes_follow_uuid_and_only_user_is_published(self):
        devices = "1, GPU-B, RTX PRO 6000, 53, 42000, 97887\n0, GPU-A, RTX PRO 6000, 0, 2, 97887"
        processes = "GPU-B, 123456\nGPU-B, 123456\nGPU-B, 456789\n"
        with patch.object(agent.subprocess, "run", side_effect=[
                subprocess.CompletedProcess([], 0, output) for output in (devices, processes)
        ]), patch.object(agent, "username", return_value="test-user"):
            a, b = agent.read_gpus()
        self.assertEqual(a["index"], 0)
        self.assertEqual(a["processes"], [])
        self.assertEqual(b, {"index": 1, "name": "RTX PRO 6000", "utilization_gpu": 53,
                             "memory_used": 42000, "memory_total": 97887,
                             "processes": [{"username": "test-user"}] * 2})

    def test_failed_query_is_not_a_report_of_idle_gpus(self):
        with patch.object(agent, "query", return_value=[]):
            with self.assertRaises(ValueError):
                agent.read_gpus()
        with patch.object(agent, "query", side_effect=[
            [["0", "GPU-A", "RTX", "25", "20", "100"]], subprocess.TimeoutExpired("nvidia-smi", 5)
        ]):
            with self.assertRaises(subprocess.TimeoutExpired):
                agent.read_gpus()


if __name__ == "__main__":
    unittest.main()
