"""Exercise bridge configuration with fake agents; no network or GPU required."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import importlib.util
from types import SimpleNamespace
from unittest.mock import patch

BRIDGE = Path(__file__).resolve().parents[1] / 'collector_bridge.py'
FAKE_AGENT = '''
import os
DASHBOARD_URL = os.environ['DASHBOARD_URL']
class Response:
    status_code = 200
    def json(self): return {'ok': True}
class Session:
    headers = {}
    def post(self, url, json, headers, timeout):
        assert url == 'https://dashboard.example/api/report/' + os.environ['EXPECTED_KIND']
        assert headers == {'X-Status-Token': 'fake-test-credential'}
        assert json == {'test_payload': True}
        assert os.environ['REQUIRE_REPORT_TOKEN'] == '1'
        assert float(os.environ['REPORT_INTERVAL_SEC']) == 15
        assert os.environ['ENABLE_SACCT'] == '0'
        assert os.environ['SERVER_NAME'] == 'baro-1'
        if os.environ['EXPECTED_KIND'] == 'cloud-gpu':
            assert os.environ['DISK_PATH'] == '/home'
        return Response()
SESSION = Session()
def request_headers():
    key = 'CLOUD_GPU_REPORT_TOKEN' if os.environ['EXPECTED_KIND'] == 'cloud-gpu' else 'STATUS_REPORT_TOKEN'
    return {'X-Status-Token': os.environ[key]}
def build_payload(): return {'test_payload': True}
'''

with tempfile.TemporaryDirectory() as directory:
    root = Path(directory)
    config = root / 'config.json'
    config.write_text(json.dumps({'site_url': 'https://dashboard.example', 'auth_mode': 'cloudflare',
                                 'report_token': 'fake-test-credential', 'server_name': 'baro-1',
                                 'disk_path': '/home'}))
    config.chmod(0o600)
    for kind, filename in [('node', 'agent.py'), ('slurm', 'slurm_agent.py'), ('cloud-gpu', 'cloud_gpu_agent.py')]:
        (root / filename).write_text(FAKE_AGENT)
        result = subprocess.run([sys.executable, str(BRIDGE), kind, '--config', str(config),
                                 '--agent-dir', str(root), '--once'], capture_output=True, text=True,
                                env={**os.environ, 'EXPECTED_KIND': kind}, check=True)
        assert json.loads(result.stdout) == {'kind': kind, 'http_status': 200, 'accepted': True}
    config.chmod(0o644)
    result = subprocess.run([sys.executable, str(BRIDGE), 'cloud-gpu', '--config', str(config),
                             '--agent-dir', str(root), '--once'], capture_output=True, text=True)
    assert result.returncode != 0 and 'mode 600' in result.stderr
spec = importlib.util.spec_from_file_location('bridge', BRIDGE)
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)

# The source stops collecting per-job details at 200 jobs. One bulk request
# snapshot supplies all active jobs without adding one subprocess per job.
def optional(number, *, present=True, infinite=False):
    return {'set': present, 'infinite': infinite, 'number': number}


def enrich_requests(payload, report=None, error=None):
    calls = []

    def build_payload():
        calls.append('build')
        return payload

    def run_slurm_json(command, **kwargs):
        assert calls == ['build']
        assert command == ['squeue', '--json'] and kwargs == {'quiet': True}
        calls.append('query')
        if error:
            raise error
        return report

    agent = SimpleNamespace(build_payload=build_payload, run_slurm_json=run_slurm_json)
    bridge.install_slurm_job_requests(agent, 'slurm')
    result = agent.build_payload()
    assert result is payload
    return result, calls


many_jobs = {'squeue': [{'job_id': str(i), 'req_cpus': '', 'req_mem': '', 'req_gpus': ''}
                       for i in range(1, 210)],
             'sinfo': [{'hostname': 'server1', 'alloc_memory': 123}]}
many_report = {'jobs': [{'job_id': i, 'tres_req_str': 'cpu=4,mem=8G,node=1,gres/gpu=2',
                        'tres_alloc_str': 'cpu=64,mem=128G,gres/gpu=4', 'cpus': optional(64),
                        'time_limit': optional(1440), 'qos': 'lg_s4_shared'}
                       for i in range(1, 210)]}
enriched, calls = enrich_requests(many_jobs, many_report)
assert calls == ['build', 'query']
assert len(enriched['squeue']) == 209
assert all(job['req_cpus'] == '4' and job['req_mem'] == '8G'
           and job['req_mem_scope'] == 'total' and job['req_gpus'] == '2'
           and job['alloc_gpus'] == '4' and job['time_limit'] == '1-00:00:00'
           and job['qos'] == 'lg_s4_shared'
           for job in enriched['squeue'])
# The original builder's node allocation calculation is not rerun or modified.
assert enriched['sinfo'] == [{'hostname': 'server1', 'alloc_memory': 123}]

# QoS is a reported scheduler identifier, never a guess from group/user/GPU.
for qos in ('lg_s4_rag', 'lg_s4_shared', 'lg_s4_open', 'normal'):
    assert bridge.slurm_job_request({'qos': qos, 'user_name': 'kimhy'}) == {'qos': qos}
for invalid in (None, True, 1, [], {}, {'name': 'lg_s4_rag'}, '', 'Unknown',
                'None', 'null', '(null)', 'N/A', 'lg_s4_rag ', 'lg_s4_rag\n',
                'lg_s4_rag,lg_s4_shared', 'x' * 129):
    assert bridge.slurm_job_request({'qos': invalid}) == {}

assert bridge.slurm_job_request({'cpus': optional(12), 'memory_per_node': optional(4096)}) == {
    'req_cpus': '12', 'req_mem': '4096M', 'req_mem_scope': 'node'}
assert bridge.slurm_job_request({'memory_per_node': optional(0, present=False),
                                'memory_per_cpu': optional(2048)}) == {
    'req_mem': '2048M', 'req_mem_scope': 'cpu'}
# The dashboard accepts decimal MiB, not rounded scientific notation.
for scope in ('node', 'cpu'):
    for mib in (1048576, 1048576.5):
        assert bridge.slurm_job_request({'memory_per_' + scope: optional(mib)}) == {
            'req_mem': f'{mib}M', 'req_mem_scope': scope}
assert bridge.slurm_job_request({'tres_req_str': 'cpu=2,mem=512000',
                                'memory_per_node': optional(0)}) == {
    'req_cpus': '2', 'req_mem': '0M', 'req_mem_scope': 'node'}
assert bridge.slurm_job_request({'tres_req_str': 'mem=512000',
                                'memory_per_node': optional(0, present=False)}) == {
    'req_mem': '512000M', 'req_mem_scope': 'total'}
assert bridge.slurm_job_request({'tres_req_str': 'mem=1.5G'}) == {
    'req_mem': '1.5G', 'req_mem_scope': 'total'}
# Allocated resources and unset/infinite optional wrappers cannot be used as
# requested resources; booleans, non-finite values and negative values are invalid.
for invalid in (optional(16, present=False), optional(16, infinite=True),
                {'set': True, 'number': 16}, {'set': False, 'number': 0},
                True, None, -1, float('inf'), float('nan'), 'NaN'):
    assert bridge.slurm_job_request({'cpus': invalid, 'memory_per_node': invalid,
                                    'memory_per_cpu': invalid, 'tres_alloc_str': 'cpu=64,mem=128G'}) == {}
assert bridge.slurm_job_request({'tres_req_str': 'cpu=invalid,mem=invalid',
                                'cpus': optional(6), 'memory_per_cpu': optional(1024)}) == {
    'req_cpus': '6', 'req_mem': '1024M', 'req_mem_scope': 'cpu'}

# Slurm reports the maximum run time in integer minutes. Infinite is a separate
# flag, including set=false, rather than an unset value or an enormous duration.
for minutes, expected in ((0, '00:00:00'), (1, '00:01:00'), (30, '00:30:00'),
                          (90, '01:30:00'), (1440, '1-00:00:00'),
                          (2160, '1-12:00:00'), (43200, '30-00:00:00')):
    for raw in (minutes, optional(minutes)):
        assert bridge.slurm_time_limit(raw) == expected
        assert bridge.slurm_job_request({'time_limit': raw, 'time_minimum': optional(1),
                                        'elapsed': 12, 'start_time': 100, 'end_time': 112}) == {
            'time_limit': expected}
for raw in (optional(0, present=False, infinite=True), optional(0, infinite=True),
            'Infinity', 4294967295):
    assert bridge.slurm_time_limit(raw) == 'UNLIMITED'
for invalid in (None, True, False, '', '90', '01:30:00', 'NOT_SET', 'NaN',
                -1, 1.5, float('inf'), float('nan'), 4294967294, 4294967296,
                optional(90, present=False), optional(4294967294), optional(4294967295),
                optional(True), optional(1.5), {'set': True, 'number': 90},
                {'set': 'false', 'infinite': True, 'number': 0}):
    assert bridge.slurm_time_limit(invalid) is None, invalid
    assert bridge.slurm_job_request({'time_limit': invalid}) == {}
assert bridge.slurm_job_request({'time_minimum': optional(90), 'elapsed': 30,
                                'start_time': 100, 'end_time': 5500}) == {}
# Pending and running jobs both carry the reported limit; do not derive it from
# elapsed time or predicted scheduling dates. Unavailable queries retain source.
timed_payload = {'squeue': [{'job_id': '21', 'state': 'PENDING'},
                           {'job_id': '22', 'state': 'RUNNING'},
                           {'job_id': '23', 'time_limit': '02:00:00'}]}
timed_report = {'jobs': [{'job_id': 21, 'time_limit': optional(1440)},
                         {'job_id': 22, 'time_limit': optional(90)},
                         {'job_id': 23, 'time_limit': optional(0, present=False)}]}
timed_result, timed_calls = enrich_requests(timed_payload, timed_report)
assert timed_calls == ['build', 'query']
assert [job['time_limit'] for job in timed_result['squeue']] == ['1-00:00:00', '01:30:00', '02:00:00']

# Job 54901 reserves two GPUs even when only one GPU has an observed process.
# Per-node GRES and its IDX values must not become NVIDIA device identities.
job_54901 = {'job_id': 54901, 'cpus': optional(16), 'memory_per_node': optional(122880),
             'tres_req_str': 'cpu=16,mem=120G,node=1,billing=16,gres/gpu=2',
             'tres_alloc_str': 'cpu=16,mem=120G,node=1,billing=16,gres/gpu=2',
             'tres_per_node': 'gres/gpu:a6000:2', 'gres_detail': ['gpu:a6000:2(IDX:0,2)']}
gpu_result, gpu_calls = enrich_requests({'squeue': [{'job_id': '54901', 'req_gpus': ''}]},
                                       {'jobs': [job_54901]})
assert gpu_calls == ['build', 'query']
assert gpu_result['squeue'] == [{'job_id': '54901', 'req_cpus': '16', 'req_mem': '120G',
                               'req_mem_scope': 'total', 'req_gpus': '2', 'alloc_gpus': '2'}]
for tres, expected in (
        ('cpu=16,gres/gpu=2', 2),
        ('gres/gpu=2,gres/gpu:a6000=2', 2),
        ('gres/gpu:a100=2,gres/gpu:v100=1', 3),
        ('gres/gpu:a100=2,gres/gpu:v100=1,gres/gpu=3', 3),
        ('gres/gpu=0', 0),
        ('gres/gpu:a100=0', 0),
        ('gres/gpuutil=100,gres/gpumem=4096,gres/mps=20,gres/gpu=2', 2),
        ('cpu=4,gres/gpuutil=100,gres/mps=20', None),
        ('', None), (None, None), (True, None),
        ('gres/gpu=2,gres/gpu=2', None),
        ('gres/gpu=1,gres/gpu=2', None),
        ('gres/gpu:a100=2,gres/gpu:a100=2', None),
        ('gres/gpu:a100=2,gres/gpu:v100=invalid', None),
        ('gres/gpu=invalid,gres/gpu:a100=2', None),
        ('gres/gpu=2,gres/gpu:v100=invalid', None),
        ('gres/gpu:=2', None),
        ('gres/gpu', None),
        ('gres/gpu:a100', None)):
    assert bridge.slurm_gpu_count(tres) == expected, tres
for invalid in ('-1', '1.5', '1e3', 'NaN', 'inf', 'true', '', '2=3'):
    assert bridge.slurm_gpu_count('gres/gpu=' + invalid) is None
assert bridge.slurm_job_request({'tres_req_str': 'gres/gpu=2', 'tres_alloc_str': ''}) == {'req_gpus': '2'}
assert bridge.slurm_job_request({'tres_req_str': '', 'tres_alloc_str': 'gres/gpu=2'}) == {'alloc_gpus': '2'}
assert bridge.slurm_job_request({'tres_req_str': 'gres/gpu=0', 'tres_alloc_str': 'gres/gpu=0'}) == {
    'req_gpus': '0', 'alloc_gpus': '0'}
assert bridge.slurm_job_request({'tres_per_node': 'gres/gpu:a6000:2',
                                'gres_detail': ['gpu:a6000:2(IDX:0,2)']}) == {}
# A failed or unavailable bulk GPU field preserves what the source did report.
gpu_original = {'squeue': [{'job_id': '54901', 'req_gpus': '2', 'alloc_gpus': '2'}]}
for raw_job in ({'job_id': 54901}, {'job_id': 54901, 'tres_req_str': 'gres/gpu=invalid',
                                 'tres_alloc_str': 'gres/gpu=1,gres/gpu=2'}):
    assert enrich_requests(json.loads(json.dumps(gpu_original)), {'jobs': [raw_job]})[0] == gpu_original

# Match numeric jobs, opaque SLUIDs, exact individual array tasks and exact
# aggregate expressions. Never let a source-provided parent alias match siblings.
identities_payload = {'squeue': [
    {'job_id': '500_0'}, {'job_id': '500_1'}, {'job_id': '500_[2-8%3]'},
    {'job_id': 'sD8DM3P9RE0E00'}, {'job_id': '602'},
    {'job_id': '500_9', 'job_id_aliases': ['500', 'sParent']},
    {'job_id': '500_[2-5]', 'job_id_aliases': ['500', 'sParent']},
    {'job_id': '700', 'req_cpus': 'original', 'qos': 'lg_s4_shared'},
]}
identity_report = {'jobs': [
    {'job_id': 601, 'array_job_id': optional(500), 'array_task_id': optional(0),
     'tres_req_str': 'cpu=1,mem=1G', 'qos': 'lg_s4_shared'},
    {'job_id': 602, 'array_job_id': optional(500), 'array_task_id': optional(1),
     'step_id': {'sluid': 'sD8DM3P9RE0E00'}, 'tres_req_str': 'cpu=2,mem=2G', 'qos': 'lg_s4_rag'},
    {'job_id': 500, 'array_job_id': optional(500), 'array_task_id': optional(0, present=False),
     'array_task_string': '2-8%3', 'step_id': {'sluid': 'sParent'}, 'tres_req_str': 'cpu=8,mem=8G', 'qos': 'lg_s4_shared'},
    {'job_id': 700, 'tres_req_str': 'cpu=3,mem=3G', 'qos': 'lg_s4_rag'},
    {'job_id': 700, 'tres_req_str': 'cpu=4,mem=4G', 'qos': 'lg_s4_shared'},
]}
identity_result, _ = enrich_requests(identities_payload, identity_report)
assert [job.get('req_cpus') for job in identity_result['squeue']] == ['1', '2', '8', '2', '2', None, None, 'original']
assert not any('req_mem' in job for job in identity_result['squeue'][5:])
assert [job.get('qos') for job in identity_result['squeue']] == [
    'lg_s4_shared', 'lg_s4_rag', 'lg_s4_shared', 'lg_s4_rag', 'lg_s4_rag', None, None, None]

# Use exact displayed task and range IDs, including a valid held score of zero.
identity_report['jobs'][0].update(job_state=['PENDING'], priority=optional(0))
identity_report['jobs'][1].update(job_state=['RUNNING'], priority=optional(900))
identity_report['jobs'][2].update(job_state=['PENDING'], priority=optional(1730))
identity_report['jobs'][3].update(job_state=['PENDING'], priority=optional(1500))
identity_result, calls = enrich_requests(identities_payload, identity_report)
assert calls == ['build', 'query']
assert [job.get('priority') for job in identity_result['squeue']] == [0, None, 1730, None, None, None, None, None]
for invalid in (None, True, -1, 1.5, '123', 4294967294, optional(7, present=False), optional(7, infinite=True)):
    assert 'priority' not in bridge.slurm_job_request({'job_state': ['PENDING'], 'priority': invalid})

# Display only the known formula and fall back safely on different controllers.
with tempfile.TemporaryDirectory() as tmp:
    config = Path(tmp) / "slurm.conf"
    assert not bridge._has_labgpu24_policy(config)
    text = """PriorityType=priority/multifactor
PriorityWeightFairShare=0
PrioritySiteFactorPlugin=site_factor/labgpu24
PriorityWeightAge=1000
PriorityMaxAge=7-00:00:00 # eligible queue time
"""
    config.write_text(text)
    assert bridge._has_labgpu24_policy(config)
    for modified in (text.replace("labgpu24", "other"), text.replace("1000", "500"),
                     text + "Include /etc/other.conf", text + "PriorityWeightAge=999"):
        config.write_text(modified)
        assert not bridge._has_labgpu24_policy(config)

# sprio returns scalar IDs for array tasks. Use only the raw record selected
# by the displayed ID, even when an array parent has exactly the same score.
points = dict(age=4, association=0, fairshare=0, job_size=0, partition=0,
              qos=0, site=5484, nice=0, tres=0)
sprio_row = '97216|gpu_s1|5488|4|0|0|0|0|0|5484|0|'
pending_job = dict(job_id='97216', partition='gpu_s1', job_state='PD')
pending_raw = dict(job_id=97216, partition='gpu_s1', job_state=['PENDING'], priority=optional(5488))
pending_rows = [dict(pending_job), dict(pending_job, job_id='500_1', job_id_aliases=['500']),
                dict(pending_job, job_id='500_2', job_id_aliases=['500']),
                dict(pending_job, job_id='500_[3-8]'), dict(pending_job, job_id='500_9'),
                dict(pending_job, job_id='97300', partition='gpu_s2'),
                dict(pending_job, job_id='97301', job_state='R')]
raw_rows = [pending_raw, dict(pending_raw, job_id=601, array_job_id=500, array_task_id=1),
            dict(pending_raw, job_id=602, array_job_id=500, array_task_id=2),
            dict(pending_raw, job_id=500, array_job_id=500, array_task_string='3-8'),
            dict(pending_raw, job_id=97300), dict(pending_raw, job_id=97301)]
output = '\n'.join([sprio_row,
                    '601|gpu_s1|5488|0005|0|0|0|0|0|5484|0|',  # rounded display vs truncated total
                    '500|gpu_s1|5488|1|2|3|4|5|6|5461|2|cpu=-4,gres/gpu=12',
                    '97300|gpu_s2|5488|4|0|0|0|0|0|5484|0|',
                    '97301|gpu_s1|5488|4|0|0|0|0|0|5484|0|'])
with patch.object(bridge.subprocess, 'run', return_value=SimpleNamespace(stdout=output)) as run:
    result, calls = enrich_requests({'squeue': pending_rows}, {'jobs': raw_rows})
    run.assert_called_once_with(
        ['sprio', '--local', '--noheader', '--format=%i|%r|%Y|%A|%B|%F|%J|%P|%Q|%S|%N|%T'],
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, check=True, timeout=3)
    assert calls == ['build', 'query']
    assert [row.get('priority_factors') for row in result['squeue']] == [
        points, dict(points, age=5), None,
        dict(age=1, association=2, fairshare=3, job_size=4, partition=5, qos=6,
             site=5461, nice=-2, tres=8), None, None, None]
    assert 'gres/gpu' not in json.dumps(result)
assert bridge._sprio_points('1|gpu|5|7|0|0|0|0|0|-2|-3|cpu=-3'.split('|')) == (
    5, dict(points, age=7, site=-2, nice=3, tres=-3))

# Never let a stale, ambiguous, malformed or incomplete breakdown silently
# turn into zeroes or replace the authoritative score from squeue.
for invalid in ('', 'unsupported', sprio_row + '\n' + sprio_row, sprio_row + '\n97216|gpu_s1|bad',
                sprio_row.replace('97216', '097216'), sprio_row.replace('gpu_s1', 'gpu_s2'),
                sprio_row.replace('5488', '5489'), sprio_row.replace('5484', '0'),
                sprio_row.replace('|4|', '||'), sprio_row.replace('|4|', '|4.0|'),
                sprio_row.replace('|4|', '|-1|'), sprio_row.replace('|4|', '|4294967294|'),
                sprio_row + 'cpu=1,cpu=2', sprio_row + 'cpu=NaN', sprio_row + 'cpu=0|private',
                sprio_row + '\n' + 'x' * (2 * 1024 * 1024)):
    with patch.object(bridge.subprocess, 'run', return_value=SimpleNamespace(stdout=invalid)):
        result, _ = enrich_requests({'squeue': [dict(pending_job, priority_factors=points)]},
                                    {'jobs': [pending_raw]})
        assert result['squeue'][0] == dict(pending_job, priority=5488)
assert bridge._sprio_points('1|gpu|1|0|0|0|0|0|0|0|0|'.split('|')) is None
with patch.object(bridge.subprocess, 'run', side_effect=AssertionError('No eligible jobs')):
    for raw in ([], [pending_raw, pending_raw], [dict(pending_raw, priority=0)],
                [dict(pending_raw, job_state=['RUNNING'])]):
        result, _ = enrich_requests({'squeue': [dict(pending_job, priority_factors=points)]},
                                    {'jobs': raw})
        assert 'priority_factors' not in result['squeue'][0]

# Short polling reuses only matching scores. An error clears the old breakdown.
cached_raw = dict(pending_raw)
agent = SimpleNamespace(build_payload=lambda: {'squeue': [dict(pending_job)]},
                        run_slurm_json=lambda *args, **kwargs: {'jobs': [cached_raw]})
bridge.install_slurm_job_requests(agent, 'slurm')
with patch.object(bridge.time, 'monotonic', side_effect=[0, 5, 10, 15, 20, 30, 45, 60]), \
        patch.object(bridge.subprocess, 'run', side_effect=[
            SimpleNamespace(stdout=sprio_row), subprocess.TimeoutExpired('sprio', 3),
            FileNotFoundError(), subprocess.CalledProcessError(1, 'sprio'),
            SimpleNamespace(stdout=sprio_row)]) as run:
    for score, expected in [(5488, points), (5488, points), (5489, None),
                            (5488, None), (5488, None), (5488, None), (5488, None), (5488, points)]:
        cached_raw['priority'] = optional(score)
        row = agent.build_payload()['squeue'][0]
        assert row['priority'] == score and row.get('priority_factors') == expected
    assert run.call_count == 5

for report in (None, {'errors': ['query failed'], 'jobs': []}, {'jobs': []},
               {'jobs': [{'job_id': 123, 'qos': {'name': 'lg_s4_rag'}}]}):
    payload = {'squeue': [{'job_id': '123', 'qos': 'lg_s4_shared', 'priority': 10, 'priority_factors': points}]}
    assert enrich_requests(payload, report)[0] == {'squeue': [{'job_id': '123'}]}
assert enrich_requests({'squeue': [{'job_id': '123', 'qos': 'lg_s4_rag'}]},
                       error=RuntimeError('Slurm unavailable'))[0] == {'squeue': [{'job_id': '123'}]}

original = {'squeue': [{'job_id': '123', 'req_cpus': '4', 'req_mem': '6G', 'req_mem_scope': 'total',
                        'time_limit': '01:00:00'}]}
for report in (None, {}, {'jobs': None}, {'jobs': []}, {'errors': ['query failed'], 'jobs': [{'job_id': 123}]},
               {'jobs': [{'job_id': 999, 'tres_req_str': 'cpu=8,mem=8G'}]},
               {'jobs': [{'job_id': 123, 'cpus': optional(4, present=False)}]}):
    payload = json.loads(json.dumps(original))
    assert enrich_requests(payload, report)[0] == original
assert enrich_requests(json.loads(json.dumps(original)), error=RuntimeError('Slurm unavailable'))[0] == original
for payload in (None, {}, {'squeue': []}):
    assert enrich_requests(payload, {'jobs': []})[1] == ['build']
non_slurm = SimpleNamespace(build_payload=lambda: original, run_slurm_json=lambda *_: None)
non_slurm_build = non_slurm.build_payload
bridge.install_slurm_job_requests(non_slurm, 'node')
assert non_slurm.build_payload is non_slurm_build

# A lab report already measures true available space. Keep its values and only
# attach the actual paths selected by the source module.
lab = SimpleNamespace(DISK_PATH='/', SUBDISK_PATH='/mnt/raid5', build_payload=lambda: {
    'total_disk_gb': 100, 'used_disk_gb': 80, 'free_disk_gb': 15,
    'total_subdisk_gb': 1000, 'used_subdisk_gb': 950, 'free_subdisk_gb': 0,
})
bridge.install_storage_reporting(lab, 'node')
with patch.object(bridge.shutil, 'disk_usage', side_effect=AssertionError('No second lab disk query')):
    lab_payload = lab.build_payload()
assert lab_payload['disk_path'] == '/'
assert lab_payload['subdisk_path'] == '/mnt/raid5'
assert lab_payload['free_disk_gb'] == 15
assert lab_payload['free_subdisk_gb'] == 0

# A bad optional cache must not stop normal node reporting or leak raw records.
with tempfile.TemporaryDirectory() as directory:
    path = Path(directory) / 'rankings.json'
    measured = 1700000000000
    rows = [{'user': u, 'bytes': n, 'path': 'private'} for u,n in
            [('mindw', 50), ('zuchi', 30), ('kimjh', 30), ('leesh', 10), ('anu', 20)]]
    empty = {'measured_at': measured, 'rows': []}
    raw = {'main': empty, 'data': dict(empty, rows=rows), 'hidden': 'private'}
    expected = {'main': empty, 'data': dict(empty, rows=[
        {'user': 'kimjh', 'bytes': 30}, {'user': 'zuchi', 'bytes': 30}, {'user': 'anu', 'bytes': 20}])}
    module = SimpleNamespace(build_payload=lambda: {'server_name': 'ubuntu', 'gpus': [1]})
    bridge.install_storage_reporting(module, 'node')
    unranked = {'server_name': 'ubuntu', 'gpus': [1]}
    fstat = os.fstat
    def as_root(fd):
        st = fstat(fd)
        return SimpleNamespace(st_uid=0, st_mode=st.st_mode, st_size=st.st_size)
    with patch.object(bridge, 'STORAGE_RANKINGS', path), patch.object(os, 'fstat', as_root):
        assert module.build_payload() == unranked
        path.write_text(json.dumps(raw))
        path.chmod(0o640)
        assert module.build_payload() == dict(unranked, storage_rankings=expected)
        with patch.object(os, 'fstat', return_value=SimpleNamespace(st_mode=0o100644, st_uid=1000)):
            assert module.build_payload() == unranked
        path.chmod(0o660)
        assert module.build_payload() == unranked
        path.chmod(0o644)
        for invalid in [rows + [rows[2]], [{'user': 'a', 'bytes': True}], [{'user': '../private', 'bytes': 2}]]:
            path.write_text(json.dumps(dict(raw, data=dict(empty, rows=invalid))))
            assert module.build_payload()['storage_rankings'] == {'main': empty}
        for body in ['{broken', json.dumps(raw) + ' ' * 16384]:
            path.write_text(body)
            assert module.build_payload() == unranked
        path.unlink()
        link = Path(directory) / 'source'
        link.write_text(json.dumps(raw))
        path.symlink_to(link)
        assert module.build_payload() == unranked
        path.unlink()
        os.mkfifo(path)
        assert module.build_payload() == unranked

# The cloud source omits free space. Sample all disk fields together so the free
# capacity does not accidentally include reserved blocks (100 - 80 != 15).
cloud = SimpleNamespace(DISK_PATH='/home', build_payload=lambda: {
    'system': {'total_disk_gb': 123, 'used_disk_gb': 99, 'disk_percent': 99, 'cpu_percent': 30},
    'gpus': [{'index': 0}],
})
bridge.install_storage_reporting(cloud, 'cloud-gpu')
gib = 1024 ** 3
with patch.object(bridge.shutil, 'disk_usage', return_value=SimpleNamespace(
        total=100 * gib, used=80 * gib, free=15 * gib)) as disk_usage:
    cloud_payload = cloud.build_payload()
disk_usage.assert_called_once_with('/home')
assert cloud_payload['system'] == {'total_disk_gb': 100, 'used_disk_gb': 80,
    'free_disk_gb': 15, 'disk_percent': 84.2, 'cpu_percent': 30, 'disk_path': '/home'}
assert cloud_payload['gpus'] == [{'index': 0}]
with patch.object(bridge.shutil, 'disk_usage', return_value=SimpleNamespace(
        total=100 * gib, used=95 * gib, free=0)):
    full_disk = cloud.build_payload()['system']
assert full_disk['free_disk_gb'] == 0 and full_disk['disk_percent'] == 100
with patch.object(bridge.shutil, 'disk_usage', side_effect=OSError('Mount unavailable')):
    failed_disk = cloud.build_payload()['system']
assert all(failed_disk[key] is None for key in (
    'total_disk_gb', 'used_disk_gb', 'free_disk_gb', 'disk_percent'))
assert failed_disk['cpu_percent'] == 30 and failed_disk['disk_path'] == '/home'
failed_agent = SimpleNamespace(build_payload=lambda: None)
bridge.install_storage_reporting(failed_agent, 'node')
assert failed_agent.build_payload() is None
slurm = SimpleNamespace(build_payload=lambda: {'squeue': []})
original_slurm = slurm.build_payload
bridge.install_storage_reporting(slurm, 'slurm')
assert slurm.build_payload is original_slurm
responses = iter([
    SimpleNamespace(status_code=503, headers={}),
    SimpleNamespace(status_code=503, headers={'Retry-After': '50000'}),
    SimpleNamespace(status_code=200, headers={}),
    RuntimeError('network unavailable'),
    SimpleNamespace(status_code=503, headers={'Retry-After': 'NaN'}),
    SimpleNamespace(status_code=200, headers={}),
])
def fake_post(*args, **kwargs):
    value = next(responses)
    if isinstance(value, Exception): raise value
    return value
module = SimpleNamespace(SESSION=SimpleNamespace(post=fake_post), REPORT_INTERVAL_SEC=15)
bridge.install_report_backoff(module, 15)
module.SESSION.post(); assert module.REPORT_INTERVAL_SEC == 30
module.SESSION.post(); assert module.REPORT_INTERVAL_SEC == 300
module.SESSION.post(); assert module.REPORT_INTERVAL_SEC == 15
try: module.SESSION.post()
except RuntimeError: pass
else: raise AssertionError('Network error must propagate')
assert module.REPORT_INTERVAL_SEC == 30
module.SESSION.post(); assert module.REPORT_INTERVAL_SEC == 60
module.SESSION.post(); assert module.REPORT_INTERVAL_SEC == 15
print('PASS: exact-match QoS reporting with malformed/ambiguous/failure clearing; bulk Slurm requests beyond 200 jobs, minute-based finite/unlimited/unset time limits, separate requested/allocated GPU totals without typed duplication, total/scoped/all-node RAM, optional numeric flags, exact array identity and graceful failure; true available disk capacity, full/missing disks and monitored paths; 15-second reports, bounded failure backoff and recovery; credentials stay private.')
