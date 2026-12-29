import assert from 'node:assert/strict';
import {request as httpRequest} from 'node:http';
import {spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {gunzipSync, brotliDecompressSync} from 'node:zlib';
import {createHash, createHmac} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {STATIC_ASSETS} from './static-assets.mjs';
import {createRenderServer} from './render-server.mjs';

const token = 'render-http-test-only';
const cleanEnv = {...process.env};
delete cleanEnv.STATUS_REPORT_TOKEN;
const missing = spawnSync(process.execPath, ['scripts/render-server.mjs'], {env: cleanEnv, encoding: 'utf8', timeout: 5000});
assert.equal(missing.status, 1);
assert.match(missing.stderr, /STATUS_REPORT_TOKEN is required/);
assert.throws(() => createRenderServer({reportToken: '   '}), /STATUS_REPORT_TOKEN/);

async function listen() {
  // Pasting a secret copied from a file can include a trailing newline.
  const server = createRenderServer({reportToken: token + '\n'});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}
async function close(server) {
  const closed = once(server, 'close');
  server.close(); server.closeAllConnections();
  await closed;
}
function raw(base, path, {method = 'GET', headers = {}, body} = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(base + path, {method, headers}, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks)}));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}
let server = await listen();
try {
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (kind, body, auth = token) => raw(base, '/api/report/' + kind, {
    method: 'POST', headers: {'Content-Type': 'application/json', ...(auth ? {'X-Status-Token': auth} : {})}, body: JSON.stringify(body)
  });
  const getSnapshot = async () => JSON.parse((await raw(base, '/api/snapshot')).body);
  assert.equal((await raw(base, '/healthz')).status, 200);
  let snapshot = await getSnapshot();
  assert.deepEqual(snapshot.nodes, []); assert.equal(snapshot.slurm, null); assert.deepEqual(snapshot.history, []);
  for (const kind of ['node', 'slurm', 'cloud-gpu']) {
    assert.equal((await post(kind, {}, null)).status, 401);
    assert.equal((await post(kind, {}, 'wrong-token')).status, 401);
  }
  const node = {server_name: 'test-node', cpu_percent: 20, gpus: [{id: 0, slurm_gres_index: 2, gpu_name: 'Test GPU', gpu_utilization: 40, vram_total_mb: 81920, vram_total_used_mb: 12288, processes: [{pid: 42, username: 'test-user', slurm_job_id: '123', slurm_job_name: 'test-job'}]}, {id: 2, slurm_gres_index: 0, gpu_utilization: 0, vram_total_used_mb: 4, processes: []}]};
  const slurm = {sinfo: [{name: 'test-node', state: 'mixed', cpus: 64, alloc_cpus: 60, idle_cpus: 4,
    cpus_other: 0, real_memory: 512000, alloc_memory: 432128, mem_spec_limit: 0,
    ignored: 'must not be stored'}], squeue: [{job_id: '123', name: 'test-job', user: 'test-user', job_state: 'R', time_limit: '2-00:00:00', req_cpus: '2', req_mem: '4G', req_mem_scope: 'total', req_gpus: '2', alloc_gpus: '2', gpu_allocations: [{node: ' test-node ', gres_indices: [2, 0]}]}]};
  const cloud = {server: {name: 'test-cloud', type: 'cloud'}, system: {cpu_count: 8}, gpus: [{index: 0, name: 'Cloud GPU', utilization_gpu: 80, memory_used: 100, memory_total: 81920, processes: []}]};
  assert.equal((await post('node', node)).status, 200);
  assert.equal((await post('slurm', slurm)).status, 200);
  assert.equal((await post('cloud-gpu', cloud)).status, 200);
  node.gpus[0].gpu_utilization = 77;
  assert.equal((await post('node', node)).status, 200);
  snapshot = await getSnapshot();
  assert.equal(snapshot.nodes.length, 2);
  assert.equal(snapshot.nodes.find(n => n.data.server_name === 'test-node').data.gpus[0].gpu_utilization, 77);
  assert.equal(snapshot.nodes.find(n => n.data.server_name === 'test-cloud').data.source_type, 'cloud');
  assert.equal(snapshot.slurm.data.squeue[0].job_id, '123');
  assert.equal(snapshot.slurm.data.squeue[0].time_limit, '2-00:00:00');
  assert.deepEqual(['req_cpus', 'req_mem', 'req_mem_scope', 'req_gpus', 'alloc_gpus'].map(key => snapshot.slurm.data.squeue[0][key]), ['2', '4G', 'total', '2', '2']);
  assert.deepEqual(snapshot.nodes.find(n => n.data.server_name === 'test-node').data.gpus.map(g => [g.id, g.slurm_gres_index]), [[0, 2], [2, 0]]);
  assert.deepEqual(snapshot.slurm.data.squeue[0].gpu_allocations, [{node: 'test-node', gres_indices: [2, 0]}]);
  assert.deepEqual(snapshot.history, []);
  const allocationFields = ['real_memory', 'alloc_memory', 'cpus_other', 'mem_spec_limit'];
  const allocation = snapshot.slurm.data.sinfo[0];
  assert.deepEqual([allocation.cpus, allocation.alloc_cpus, allocation.idle_cpus], [64, 60, 4]);
  assert.deepEqual(allocationFields.map(key => allocation[key]), [512000, 432128, 0, 0]);
  assert.equal(Object.hasOwn(allocation, 'ignored'), false);
  // A later report replaces old allocation numbers, even when the new values are
  // zero, missing or invalid. Never retain stale capacity or coerce it to zero.
  for (const value of [0, undefined, null, '0', true, {}, [], NaN, Infinity]) {
    const report = {...slurm, sinfo: [{name: 'test-node',
      ...Object.fromEntries(allocationFields.map(key => [key, value])),
      ignored: 'must not be stored'}]};
    assert.equal((await post('slurm', report)).status, 200);
    const normalized = (await getSnapshot()).slurm.data.sinfo[0];
    assert.deepEqual(allocationFields.map(key => normalized[key]), allocationFields.map(() => value === 0 ? 0 : null));
    assert.equal(Object.hasOwn(normalized, 'ignored'), false);
  }
  // Round-trip a reserved GPU with no processes, then unknown/invalid mappings.
  // The HTTP adapter must use the same all-or-unknown sanitation as the Worker.
  const indexValues = [0, 255, undefined, null, '0', true, {}, [], NaN, Infinity, -1, 256, 1.5];
  assert.equal((await post('node', {...node, gpus: indexValues.map((value, id) => ({id, slurm_gres_index: value, processes: []}))})).status, 200);
  const sanitizedGPUs = (await getSnapshot()).nodes.find(n => n.data.server_name === 'test-node').data.gpus;
  assert.deepEqual(sanitizedGPUs.map(g => g.slurm_gres_index), indexValues.map(value => Number.isInteger(value) && value >= 0 && value <= 255 ? value : null));
  const validMap = [{node: 'test-node', gres_indices: [2, 0]}];
  const fullIndices = [{node: 'test-node', gres_indices: Array.from({length: 256}, (_, index) => index)}];
  const fullNodes = Array.from({length: 256}, (_, index) => ({node: `node-${index}`, gres_indices: [0]}));
  const mappingCases = [
    [undefined, null], [null, null], [[], []], [validMap, validMap],
    [fullIndices, fullIndices], [fullNodes, fullNodes],
    [[...fullNodes, {node: 'extra', gres_indices: [0]}], null],
    [[{node: 'test-node', gres_indices: [...fullIndices[0].gres_indices, 0]}], null],
    [[...validMap, null], null], [[...validMap, {node: ' test-node ', gres_indices: [1]}], null],
    ...[null, '0', true, -1, 256, 1.5].map(value => [[...validMap, {node: 'other', gres_indices: [value]}], null]),
    [[{node: 'test-node', gres_indices: [0, 0]}], null],
    [[{node: 'n'.repeat(129), gres_indices: [0]}], null],
    [[{node: ' ', gres_indices: [0]}], null],
  ];
  assert.equal((await post('slurm', {sinfo: [], squeue: mappingCases.map(([gpu_allocations], index) => ({job_id: String(index), gpu_allocations}))})).status, 200);
  assert.deepEqual((await getSnapshot()).slurm.data.squeue.map(job => job.gpu_allocations), mappingCases.map(([, expected]) => expected));
  const points = {age: 4, association: 0, fairshare: 0, job_size: 0, partition: 0, qos: 0, site: 5484, nice: 0, tres: 0};
  const pending = {job_id: '123_1', job_state: 'PD', priority: 5488};
  for (const [priority_factors, expected] of [
    [{...points, account: 'private'}, points], [undefined, undefined],
    [points, points], [{...points, age: '4'}, undefined],
  ]) {
    assert.equal((await post('slurm', {sinfo: [], squeue: [{...pending, priority_factors}]})).status, 200);
    const [latest] = (await getSnapshot()).slurm.data.squeue;
    assert.equal(latest.priority, pending.priority);
    assert.deepEqual(latest.priority_factors, expected);
  }
  assert.equal((await post('node', node)).status, 200);
  assert.equal((await post('slurm', slurm)).status, 200);
  const compressed = await raw(base, '/api/snapshot', {headers: {'Accept-Encoding': 'gzip'}});
  assert.equal(compressed.headers['content-encoding'], 'gzip');
  assert.match(compressed.headers.vary, /Accept-Encoding/);
  assert.equal(JSON.parse(gunzipSync(compressed.body)).nodes.length, 2);
  const plain = await raw(base, '/api/snapshot', {headers: {'Accept-Encoding': 'gzip;q=0'}});
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal(JSON.parse(plain.body).nodes.length, 2);
  const br = await raw(base, '/api/snapshot', {headers: {'Accept-Encoding': 'gzip, br'}});
  assert.equal(br.headers['content-encoding'], 'br');
  assert.equal(JSON.parse(brotliDecompressSync(br.body)).nodes.length, 2);
  assert.equal(br.headers.etag, undefined);
  assert.equal(br.headers['cache-control'], 'no-store');
  for (const [accept, expected] of [
    ['br;q=0, gzip;q=1', 'gzip'],
    ['br;q=0.2, gzip;q=0.8', 'gzip'],
    ['br;q=1, gzip;q=0.5', 'br'],
    ['br;q=0, gzip;q=0', undefined],
    ['br;q=0.5, identity;q=1', undefined],
    ['identity;q=0, br;q=1', 'br'],
    ['*;q=1, br;q=0', 'gzip'],
    ['br;q=bad, gzip;q=0', undefined],
    ['', undefined]
  ]) {
    const response = await raw(base, '/api/snapshot', {headers: {'Accept-Encoding': accept}});
    assert.equal(response.status, 200, accept);
    assert.equal(response.headers['content-encoding'], expected, accept);
    const decoded = expected === 'br' ? brotliDecompressSync(response.body) : expected === 'gzip' ? gunzipSync(response.body) : response.body;
    assert.equal(JSON.parse(decoded).nodes.length, 2);
  }
  const unacceptable = await raw(base, '/api/snapshot', {headers: {'Accept-Encoding': 'br;q=0, gzip;q=0, identity;q=0'}});
  assert.equal(unacceptable.status, 406);
  const html = await raw(base, '/', {headers: {'Accept-Encoding': 'gzip'}});
  assert.equal(html.status, 200); assert.equal(html.headers['content-encoding'], 'gzip');
  assert.match(gunzipSync(html.body).toString(), /NLP Lab\. Server Status/);
  const head = await raw(base, '/', {method: 'HEAD', headers: {'Accept-Encoding': 'gzip'}});
  assert.equal(head.status, 200); assert.equal(head.body.length, 0);
  assert.equal(head.headers['content-encoding'], 'gzip');
  assert.equal(head.headers['content-length'], undefined);
  const htmlBytes = gunzipSync(html.body);
  assert.equal(html.headers.etag, `"${createHash('sha256').update(html.body).digest('hex')}"`);
  assert.equal(head.headers.etag, html.headers.etag);
  assert.equal(html.headers['cache-control'], 'public, max-age=0, must-revalidate');
  const unchanged = await raw(base, '/', {headers: {'Accept-Encoding': 'gzip', 'If-None-Match': html.headers.etag}});
  assert.equal(unchanged.status, 304); assert.equal(unchanged.body.length, 0);
  assert.equal(unchanged.headers.etag, html.headers.etag);
  assert.match(unchanged.headers.vary, /Accept-Encoding/);
  const weak = await raw(base, '/index.html', {headers: {'Accept-Encoding': 'gzip', 'If-None-Match': `"old-build", W/${html.headers.etag}`}});
  assert.equal(weak.status, 304); assert.equal(weak.body.length, 0);
  const old = await raw(base, '/', {headers: {'Accept-Encoding': 'gzip', 'If-None-Match': '"old-build"'}});
  assert.equal(old.status, 200); assert.deepEqual(old.body, html.body);
  const differentEncoding = await raw(base, '/', {headers: {'Accept-Encoding': 'br', 'If-None-Match': html.headers.etag}});
  assert.equal(differentEncoding.status, 200);
  assert.notEqual(differentEncoding.headers.etag, html.headers.etag);
  assert.deepEqual(brotliDecompressSync(differentEncoding.body), htmlBytes);
  const headNotModified = await raw(base, '/', {method: 'HEAD', headers: {'Accept-Encoding': 'br', 'If-None-Match': differentEncoding.headers.etag}});
  assert.equal(headNotModified.status, 304); assert.equal(headNotModified.body.length, 0);
  // Both pages install the same app. Verify the actual HTTP bytes after Worker bundling.
  for (const page of ['/', '/a100']) {
    const markup = (await raw(base, page)).body.toString();
    assert.match(markup, /rel="manifest" href="\/manifest\.webmanifest"/);
    assert.match(markup, /rel="apple-touch-icon" sizes="180x180" href="\/apple-touch-icon\.png"/);
  }
  const manifestResponse = await raw(base, '/manifest.webmanifest');
  assert.match(manifestResponse.headers['content-type'], /^application\/manifest\+json/);
  const manifest = JSON.parse(manifestResponse.body);
  assert.equal(manifest.display, 'standalone');
  assert.deepEqual([manifest.id, manifest.start_url, manifest.scope], ['/', '/', '/']);
  for (const size of ['192x192', '512x512']) {
    assert.ok(manifest.icons.some(i => i.sizes === size && (i.purpose ?? 'any') === 'any'));
  }
  assert.ok(manifest.icons.some(i => i.purpose === 'maskable'));
  for (const {src, sizes} of [...manifest.icons, {src:'/apple-touch-icon.png', sizes:'180x180'}]) {
    const icon = await raw(base, src);
    assert.equal(icon.headers['content-type'], 'image/png');
    assert.deepEqual(icon.body, await readFile('public' + src));
    assert.equal(icon.body.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(`${icon.body.readUInt32BE(16)}x${icon.body.readUInt32BE(20)}`, sizes);
  }
  for (const path of STATIC_ASSETS) {
    if (path === '/index.html') continue; // Already verified through '/' above.
    const asset = await raw(base, path, {headers: {'Accept-Encoding': 'br'}});
    assert.equal(asset.status, 200);
    assert.notEqual(asset.headers.etag, differentEncoding.headers.etag);
    assert.equal(asset.headers['cache-control'], 'public, max-age=0, must-revalidate');
    const cached = await raw(base, path + '?unchanged', {headers: {'Accept-Encoding': 'br', 'If-None-Match': asset.headers.etag}});
    assert.equal(cached.status, 304); assert.equal(cached.body.length, 0);
  }
  // Even on the same warm Brotli entry, choose the cache policy for this URL.
  const digest = createHash('sha256').update(await readFile('public/app.js')).digest('hex').slice(0, 32);
  const version = '?v=' + digest;
  assert.ok(htmlBytes.toString().includes('app.js' + version));
  const headers = {'Accept-Encoding': 'br'};
  const script = await raw(base, '/app.js' + version, {headers});
  assert.equal(script.status, 200);
  assert.equal(script.headers['cache-control'], 'public, max-age=31536000, immutable');
  assert.deepEqual(brotliDecompressSync(script.body), await readFile('public/app.js'));
  for (const method of ['GET', 'HEAD']) {
    const hit = await raw(base, '/app.js' + version, {method, headers: {...headers, 'If-None-Match': script.headers.etag}});
    assert.equal(hit.status, 304);
    assert.equal(hit.headers['cache-control'], script.headers['cache-control']);
    assert.equal(hit.body.length, 0);
  }
  for (const url of ['/app.js', '/app.js?v=' + '0'.repeat(32), '/app.js' + version + '&x=1',
    '/a100/' + version, '/' + version, '/manifest.webmanifest' + version, '/icon-192.png' + version]) {
    const fallback = await raw(base, url, {headers});
    assert.equal(fallback.status, 200);
    assert.equal(fallback.headers['cache-control'], 'public, max-age=0, must-revalidate', url);
    if (url.startsWith('/app.js')) assert.deepEqual(fallback.body, script.body);
  }
  assert.equal((await raw(base, '/api/snapshot' + version)).headers['cache-control'], 'no-store');
  // A static validator must never suppress a report, API response, or error.
  node.gpus[0].gpu_utilization = 91;
  const previousReceivedAt = snapshot.nodes.find(n => n.data.server_name === 'test-node').receivedAt;
  const updated = await raw(base, '/api/report/node', {method: 'POST', headers: {'X-Status-Token': token, 'Content-Type': 'application/json', 'If-None-Match': '*'}, body: JSON.stringify(node)});
  assert.equal(updated.status, 200); assert.equal(updated.headers.etag, undefined);
  const fresh = await raw(base, '/api/snapshot', {headers: {'Accept-Encoding': 'br', 'If-None-Match': '*'}});
  assert.equal(fresh.status, 200); assert.equal(fresh.headers.etag, undefined);
  const freshSnapshot = JSON.parse(brotliDecompressSync(fresh.body));
  const freshNode = freshSnapshot.nodes.find(n => n.data.server_name === 'test-node');
  assert.equal(freshNode.data.gpus[0].gpu_utilization, 91);
  assert.ok(freshNode.receivedAt >= previousReceivedAt);
  assert.ok(freshSnapshot.serverTime >= freshNode.receivedAt);
  // A rental can only publish its own cloud report, never a lab node or Slurm.
  for (const [name, lease] of [['BARO4', '20261229-r2'], ['BARO2', '20261229']]) {
    const tokenFor = id => createHmac('sha256', token).update(`cloud-gpu:${name}:${id}`).digest('hex');
    const auth = tokenFor(lease);
    const scoped = (kind, body, claim = name, key = auth) => raw(base, '/api/report/' + kind, {
      method: 'POST', headers: {'X-Status-Token': key, 'X-Status-Node': claim}, body: JSON.stringify(body)
    });
    const report = {...cloud, server: {name}};
    assert.equal((await scoped('cloud-gpu', report)).status, 200);
    if (name === 'BARO4') {
      assert.equal((await scoped('cloud-gpu', report, name, tokenFor('20261229'))).status, 401);
    }
    assert.equal((await scoped('cloud-gpu', cloud)).status, 403);
    assert.equal((await scoped('cloud-gpu', report, name === 'BARO4' ? 'BARO2' : 'BARO4')).status, 401);
    assert.equal((await scoped('node', node)).status, 401);
    assert.equal((await scoped('slurm', slurm)).status, 401);
    assert.equal((await post('cloud-gpu', report, auth)).status, 401);
  }
  const rentals = (await getSnapshot()).nodes.filter(n => n.data.server_name.startsWith('BARO'));
  assert.deepEqual(rentals.map(n => n.data.server_name).sort(), ['BARO2', 'BARO4']);
  assert.ok(rentals.every(n => n.data.source_type === 'cloud'));
  const health = await raw(base, '/healthz', {headers: {'If-None-Match': '*'}});
  assert.equal(health.status, 200); assert.equal(health.headers.etag, undefined);
  const missingAsset = await raw(base, '/missing.js', {headers: {'If-None-Match': '*'}});
  assert.equal(missingAsset.status, 404); assert.equal(missingAsset.headers.etag, undefined);

  assert.equal((await raw(base, '/api/missing')).status, 404);
  const oversized = await raw(base, '/api/report/node', {method: 'POST', headers: {'X-Status-Token': token, 'Content-Length': String(8 * 1024 * 1024 + 1)}, body: '{}'});
  assert.equal(oversized.status, 413);
  assert.equal(JSON.parse(oversized.body).error, 'payload_too_large');
  const streamedOversize = await raw(base, '/api/report/node', {method: 'POST', headers: {'X-Status-Token': token, 'Transfer-Encoding': 'chunked'}, body: Buffer.alloc(8 * 1024 * 1024 + 1, 32)});
  assert.equal(streamedOversize.status, 413);
  assert.equal(JSON.parse(streamedOversize.body).error, 'payload_too_large');
  assert.equal((await getSnapshot()).nodes.length, 4);
  await close(server);
  server = await listen();
  const restarted = JSON.parse((await raw(`http://127.0.0.1:${server.address().port}`, '/api/snapshot')).body);
  assert.deepEqual(restarted.nodes, []); assert.equal(restarted.slurm, null); assert.deepEqual(restarted.history, []);
} finally {await close(server);}
console.log('PASS: required startup secret, HTTP authentication, node/Slurm/cloud reports, Slurm allocation values and zero/missing/invalid replacement, latest-only memory storage, Brotli/gzip negotiation, immutable asset ETags/304, live API freshness, HEAD/static assets, bounded uploads, and empty restart.');
