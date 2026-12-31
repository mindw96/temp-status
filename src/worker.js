import {A100_KEY, A100_MAX_BODY, validateA100Report, a100Snapshot} from './a100.js';
import {normalizeFunJobs, funJobsSnapshot} from './fun-jobs.js';
import {normalizeSbatchRankings, sbatchRankingsSnapshot} from './sbatch-rankings.js';
import {ASSETS, assetPath, assetCacheControl} from './static-assets.mjs';
const MAX_BODY=8*1024*1024;
// Never revive the retired first rental with a new collector.
const RETIRED_NODE_IDS = new Set(['baro-1']);
const isRetiredNode = name => typeof name === 'string' && RETIRED_NODE_IDS.has(name.trim());
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const text=(v,max=250)=>typeof v==='string'?v.slice(0,max):typeof v==='number'?String(v):'';
const number=v=>typeof v==='number'&&Number.isFinite(v)?v:null;
const gresIndex = value => Number.isInteger(value) && value >= 0 && value <= 255 ? value : null;
function gpuAllocations(value, allocated) {
  if (!Array.isArray(value) || value.length > 256) return null;
  const nodes = new Set(), allocations = [];
  let total = 0;
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)
      || typeof entry.node !== 'string' || !Array.isArray(entry.gres_indices)
      || entry.gres_indices.length > 256) return null;
    const node = entry.node.trim();
    if (!node || node.length > 128 || nodes.has(node)) return null;
    const indices = new Set();
    for (const index of entry.gres_indices) {
      if (gresIndex(index) === null || indices.has(index)) return null;
      indices.add(index);
    }
    total += indices.size;
    nodes.add(node);
    allocations.push({node, gres_indices: [...indices]});
  }
  // Empty means a confirmed zero allocation. Any malformed entry makes the
  // entire mapping unknown so a partial map cannot falsely mark a GPU as free.
  return /^\d+$/.test(allocated) && total !== Number(allocated) ? null : allocations;
}
// sprio reports weighted points. The collector has already subtracted nice
// and combined the individual TRES. Only these numeric contributions are public.
const priorityKeys = ['age', 'association', 'fairshare', 'job_size', 'partition', 'qos', 'site', 'nice', 'tres'];
function priorityFactors(value, priority) {
  if (!priority || !value || typeof value !== 'object' || Array.isArray(value)) return;
  const points = {};
  for (const key of priorityKeys) {
    const n = value[key];
    if (!Number.isInteger(n) || Math.abs(n) >= 4294967294) return;
    if (key === 'site' || key === 'nice') {
      if (Math.abs(n) > 2147483645) return;
    } else if (key !== 'tres' && n < 0) return;
    points[key] = n;
  }
  const values = Object.values(points);
  if (!values.some(Boolean)) return;
  // sprio rounds six weighted factors and up to 64 individual TRES entries
  // before we combine them. Its total is truncated and has a minimum of 1.
  const total = values.reduce((sum, n) => sum + n, 0);
  const tolerance = points.tres === 0 ? 3 : 35;
  if (total > priority + tolerance || (priority > 1 && total < priority - tolerance)) return;
  return points;
}
function gpuRules(value) {
  const unavailable = {status: 'unavailable', collected_at: null, pools: []};
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || !['ok', 'unavailable'].includes(value.status)
    || !Array.isArray(value.pools) || value.pools.length > 64) return unavailable;
  let collected = null;
  if (value.collected_at !== null) {
    if (typeof value.collected_at !== 'string' || value.collected_at.trim() !== value.collected_at
      || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/.test(value.collected_at)) return unavailable;
    const time = Date.parse(value.collected_at);
    if (!Number.isFinite(time) || time < 0 || time > Date.now() + 60000) return unavailable;
    collected = new Date(time).toISOString();
    if (collected.slice(0, 19) !== value.collected_at.slice(0, 19)) return unavailable;
  }
  if (value.status === 'ok' && !collected) return unavailable;
  const names = new Set(), pools = [];
  for (const pool of value.pools) {
    if (!pool || typeof pool !== 'object' || Array.isArray(pool)
      || typeof pool.qos !== 'string' || pool.qos.length > 128 || !/^lg_s[1-4]_[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(pool.qos)
      || pool.qos.trim() !== pool.qos || names.has(pool.qos)
      || (pool.gpus !== null && (!Number.isSafeInteger(pool.gpus) || pool.gpus < 0 || pool.gpus > 10000))) return unavailable;
    names.add(pool.qos);
    pools.push({qos: pool.qos, gpus: pool.gpus});
  }
  return {status: value.status, collected_at: collected, pools};
}
const fields=(obj,keys)=>Object.fromEntries(keys.filter(k=>Object.hasOwn(obj,k)).map(k=>[k,obj[k]]));
function storageFailure(error) {
  const message = [error?.message, error?.cause?.message].filter(v => typeof v === 'string').join(' ');
  const dailyRows = /\bdaily\s+row\s+(?:reads?|writes?)\s+limit\b/i;
  const accountRows = /\bmaximum\s+account\s+(?:reads|writes)\s+limit\b/i;
  if (/\bD1(?:_ERROR)?\b/i.test(message) && /\bexceeded\b/i.test(message)
    && (dailyRows.test(message) || accountRows.test(message))) {
    const now = Date.now(), retryAt = (Math.floor(now / 86400000) + 1) * 86400000;
    const response = json({error: 'storage_quota_exceeded', retry_at: retryAt}, 503);
    response.headers.set('Retry-After', String(Math.ceil((retryAt - now) / 1000)));
    return response;
  }
  return json({error: 'storage_unavailable'}, 503);
}
async function authorized(request,expected){if(!expected)return false;const actual=request.headers.get('X-Status-Token')||'';if(!actual||actual.length>1024)return false;const a=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(actual))),b=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(expected)));let diff=0;for(let i=0;i<a.length;i++)diff|=a[i]^b[i];return diff===0;}
// Per-rental tokens authorize one cloud identity only. Change the lease ID on renewal.
const baroLeases = new Map([['BARO4', '20261229-r2'], ['BARO2', '20261229']]);
async function rentalToken(secret, name) {
  if (!secret || !baroLeases.has(name)) return null;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(`cloud-gpu:${name}:${baroLeases.get(name)}`));
  return Array.from(new Uint8Array(signature), b => b.toString(16).padStart(2,'0')).join('');
}
const a100ReportingEnabled=env=>typeof env.A100_REPORT_TOKEN==='string'&&Boolean(env.A100_REPORT_TOKEN.trim())&&env.A100_REPORT_TOKEN.length<=1024&&env.A100_REPORT_TOKEN!==env.STATUS_REPORT_TOKEN;
function diskRanking(disk) {
  const measured_at = disk?.measured_at;
  if (!Number.isSafeInteger(measured_at) || measured_at < 1e12 || measured_at > Date.now() + 60000
    || !Array.isArray(disk.rows) || disk.rows.length > 128) return;
  const seen = new Set(), rows = [];
  for (const row of disk.rows) {
    const user = row?.user, bytes = row?.bytes;
    if (typeof user !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(user) || seen.has(user)
      || !Number.isSafeInteger(bytes) || bytes < 0) return;
    seen.add(user);
    if (user !== 'mindw') rows.push({user, bytes});
  }
  rows.sort((a,b) => b.bytes - a.bytes || (a.user < b.user ? -1 : a.user > b.user ? 1 : 0));
  return {measured_at, rows: rows.slice(0, 3)};
}
function validateNode(payload) {
  if (typeof payload.server_name !== 'string' || !payload.server_name.trim() || payload.server_name.length > 128
    || !Array.isArray(payload.gpus) || payload.gpus.length > 256) throw new Error('server_name and gpus are required');
  const clean = {server_name: payload.server_name.trim()};
  if (payload.storage_rankings && ['devbox','server2','ubuntu','server4'].includes(clean.server_name)) {
    for (const key of ['main','data']) {
      const ranking = diskRanking(payload.storage_rankings[key]);
      if (ranking) (clean.storage_rankings ??= {})[key] = ranking;
    }
  }
  for (const key of ['cpu_percent','ram_percent','ram_total_gb','ram_used_gb',
    'total_disk_gb','used_disk_gb','free_disk_gb','disk_percent',
    'total_subdisk_gb','used_subdisk_gb','free_subdisk_gb','subdisk_percent']) clean[key] = number(payload[key]);
  for (const key of ['disk_path','subdisk_path']) {
    clean[key] = typeof payload[key] === 'string' ? payload[key].trim().slice(0,512) : '';
  }
  const ids = new Set(), byGres = new Map();
  clean.gpus = payload.gpus.map(g => {
    if (!g || (!Number.isInteger(g.id) && typeof g.id !== 'string')) throw new Error('Invalid GPU');
    const id = String(g.id).trim();
    if (!id || ids.has(id)) throw new Error('Missing or duplicate GPU id');
    ids.add(id);
    const out = {id:g.id, uuid:text(g.uuid), gpu_name:text(g.gpu_name), collection_error:text(g.collection_error),
      slurm_gres_index:gresIndex(g.slurm_gres_index)};
    // Ambiguous scheduler indices invalidate only the mapping, not physical telemetry.
    const index = out.slurm_gres_index;
    if (index !== null) {
      const previous = byGres.get(index);
      if (previous) previous.slurm_gres_index = out.slurm_gres_index = null;
      else byGres.set(index, out);
    }
    for (const key of ['minor_number','vram_total_used_mb','vram_total_mb','vram_process_used_mb',
      'gpu_utilization','vram_utilization']) out[key] = number(g[key]);
    out.processes = (Array.isArray(g.processes) ? g.processes : []).slice(0,2048)
      .filter(p => p && typeof p === 'object').map(p => ({
        username:text(p.username,80), pid:number(p.pid), used_mb:number(p.used_mb),
        slurm_job_id:text(p.slurm_job_id,128), slurm_job_name:text(p.slurm_job_name,500),
        slurm_job_ids:(Array.isArray(p.slurm_job_ids) ? p.slurm_job_ids : []).slice(0,50).map(v => text(v,128))
      }));
    return out;
  });
  return clean;
}
function validate(payload,type) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('JSON object required');
  if (type === 'node') return validateNode(payload);
if(!Array.isArray(payload.sinfo)||!Array.isArray(payload.squeue)||payload.sinfo.length>10000||payload.squeue.length>20000)throw new Error('sinfo and squeue arrays are required');const sinfo=payload.sinfo.map(n=>{if(!n||typeof n!=='object'||!text(n.name||n.hostname,128))throw new Error('Invalid Slurm node');return {name:text(n.name||n.hostname,128),hostname:text(n.hostname||n.name,128),state:text(n.state,100),cpus:number(n.cpus),alloc_cpus:number(n.alloc_cpus),idle_cpus:number(n.idle_cpus),cpus_other:number(n.cpus_other),cpus_state:text(n.cpus_state,100),cpus_total:number(n.cpus_total),cpus_allocated:number(n.cpus_allocated),real_memory:number(n.real_memory),alloc_memory:number(n.alloc_memory),mem_spec_limit:number(n.mem_spec_limit)};});const squeue=payload.squeue.map(j=>{if(!j||typeof j!=='object'||!text(j.job_id,128))throw new Error('Invalid Slurm job');const out={};for(const key of ['job_id','partition','user','name','job_state','time','time_limit','nodes','node_list_or_reason','gpu_index','batch_host','req_node_list','reason','req_cpus','req_mem','req_gpus','alloc_gpus'])out[key]=text(j[key],key==='node_list_or_reason'?4096:500);out.qos=typeof j.qos==='string'?j.qos.trim().slice(0,128):'';out.gpu_allocations=gpuAllocations(j.gpu_allocations, out.alloc_gpus);out.req_mem_scope=['total','node','cpu'].includes(j.req_mem_scope)?j.req_mem_scope:'';out.job_id_aliases=(Array.isArray(j.job_id_aliases)?j.job_id_aliases:[]).slice(0,64).map(v=>text(v,128));
  // The top two uint32 values are Slurm's NO_VAL and INFINITE sentinels.
  if ((out.job_state === 'PD' || out.job_state === 'PENDING')
    && Number.isInteger(j.priority) && j.priority >= 0 && j.priority < 4294967294) {
    out.priority = j.priority;
    const factors = priorityFactors(j.priority_factors, out.priority);
    if (factors) out.priority_factors = factors;
  }
  return out;
});
return {sinfo, squeue,
  ...(payload.priority_policy === 'labgpu24_v1' ? {priority_policy:'labgpu24_v1'} : {}),
  ...(payload.fun_jobs !== undefined ? {fun_jobs:normalizeFunJobs(payload.fun_jobs)} : {}),...(payload.sbatch_rankings !== undefined ? {sbatch_rankings:normalizeSbatchRankings(payload.sbatch_rankings)} : {}),...(payload.gpu_rules !== undefined ? {gpu_rules:gpuRules(payload.gpu_rules)} : {})};}
// Cloud collectors report a different envelope; normalize it into an isolated
// node record without importing commands or unrelated scheduler identities.
function validateCloudNode(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)
    || !payload.server || typeof payload.server !== 'object' || Array.isArray(payload.server)
    || !payload.system || typeof payload.system !== 'object' || Array.isArray(payload.system)
    || !Array.isArray(payload.gpus) || payload.gpus.length > 256) {
    throw new Error('server, system, and gpus are required');
  }
  const indices = new Set();
  const gpus = payload.gpus.map(g => {
    if (!g || typeof g !== 'object' || Array.isArray(g)
      || !Number.isInteger(g.index) || g.index < 0 || indices.has(g.index)) {
      throw new Error('Each cloud GPU must have a unique non-negative index');
    }
    indices.add(g.index);
    return {
      id: g.index, uuid: g.uuid, gpu_name: g.name,
      gpu_utilization: g.utilization_gpu,
      vram_total_used_mb: g.memory_used, vram_total_mb: g.memory_total,
      processes: (Array.isArray(g.processes) ? g.processes : []).slice(0, 2048)
        .filter(p => p && typeof p === 'object' && !Array.isArray(p))
        .map(p => ({pid: p.pid, username: p.username, used_mb: p.gpu_memory_usage}))
    };
  });
  const clean = validate({
    server_name: payload.server.name, gpus,
    ...fields(payload.system, ['cpu_percent', 'ram_percent', 'ram_total_gb',
      'ram_used_gb', 'total_disk_gb', 'used_disk_gb', 'free_disk_gb', 'disk_percent', 'disk_path'])
  }, 'node');
  clean.source_type = 'cloud';
  clean.cpu_count = Number.isInteger(payload.system.cpu_count)
    && payload.system.cpu_count >= 1 && payload.system.cpu_count <= 65536
    ? payload.system.cpu_count : null;
  // A standalone cloud report cannot claim an association with the lab queue.
  for (const gpu of clean.gpus) {
    gpu.processes = gpu.processes.map(p => ({pid: p.pid, username: p.username, used_mb: p.used_mb}));
  }
  return clean;
}
async function bodyJSON(request,maxBody=MAX_BODY){if(Number(request.headers.get('Content-Length')||0)>maxBody)throw new RangeError('Payload too large');const reader=request.body?.getReader();if(!reader)throw new Error('Missing body');const chunks=[];let size=0;while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>maxBody){await reader.cancel();throw new RangeError('Payload too large');}chunks.push(value);}const bytes=new Uint8Array(size);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.length;}return JSON.parse(new TextDecoder().decode(bytes));}

const readRoutes = new Set(['/api/snapshot', '/api/a100/snapshot', '/api/sbatch-rankings', '/api/fun-jobs']);

async function clusterSnapshot(db) {
  const {results} = await db.prepare(
    "SELECT key,payload,received_at FROM reports WHERE key='slurm' OR key GLOB 'node:*' ORDER BY key"
  ).all();
  const snapshot = {serverTime:Date.now(), slurm:null, nodes:[], history:[]};
  for (const row of results) {
    if (row.key.startsWith('node:') && isRetiredNode(row.key.slice(5))) continue;
    const item = {receivedAt:row.received_at, data:JSON.parse(row.payload)};
    if (row.key === 'slurm') {
      delete item.data.fun_jobs;
      delete item.data.sbatch_rankings;
      snapshot.slurm = item;
    } else if (row.key.startsWith('node:') && !isRetiredNode(item.data.server_name)) {
      snapshot.nodes.push(item);
    }
  }
  return snapshot;
}

export default {async fetch(request,env,ctx){const url=new URL(request.url);const route=url.pathname;
if(route==='/api/a100/report'){
if(request.method!=='POST')return json({error:'method_not_allowed'},405);
if(!a100ReportingEnabled(env))return json({error:'collection_not_configured'},503);
if(!await authorized(request,env.A100_REPORT_TOKEN))return json({error:'unauthorized'},401);
if(!env.DB)return json({error:'storage_unavailable'},503);
let payload;try{payload=validateA100Report(await bodyJSON(request,A100_MAX_BODY));}catch(error){return json({error:error instanceof RangeError?'payload_too_large':'invalid_payload'},error instanceof RangeError?413:400);}
const now=Date.now();
try{await env.DB.prepare('INSERT INTO reports (key,payload,received_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET payload=excluded.payload,received_at=excluded.received_at').bind(A100_KEY,JSON.stringify(payload),now).run();return json({ok:true,received_at:new Date(now).toISOString()});}catch(error){return storageFailure(error);}}
if(route==='/api/report/node'||route==='/api/report/slurm'||route==='/api/report/cloud-gpu'){
if(request.method!=='POST')return json({error:'method_not_allowed'},405);
const rental = request.headers.get('X-Status-Node');
const expected = rental === null ? env.STATUS_REPORT_TOKEN
  : route === '/api/report/cloud-gpu' ? await rentalToken(env.STATUS_REPORT_TOKEN, rental) : null;
if (!await authorized(request, expected)) return json({error:'unauthorized'},401);
if(!env.DB)return json({error:'storage_unavailable'},503);
let payload;const type=route.endsWith('/slurm')?'slurm':'node';try{const raw=await bodyJSON(request);payload=route.endsWith('/cloud-gpu')?validateCloudNode(raw):validate(raw,type);}catch(error){return json({error:error instanceof RangeError?'payload_too_large':'invalid_payload',message:error.message},error instanceof RangeError?413:400);}
if (rental !== null && payload.server_name !== rental) return json({error:'node_mismatch'},403);
if(type==='node'&&isRetiredNode(payload.server_name))return json({error:'node_retired'},410);
const serialized=JSON.stringify(payload);if(new TextEncoder().encode(serialized).length>1800000)return json({error:'normalized_payload_too_large'},413);
const now=Date.now(),key=type==='node'?`node:${payload.server_name}`:'slurm';
// Only latest reports are needed by the dashboard. Existing history is retained without querying it.
try{await env.DB.prepare('INSERT INTO reports (key,payload,received_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET payload=excluded.payload,received_at=excluded.received_at').bind(key,serialized,now).run();return json({ok:true,received_at:now,...(type==='slurm'?{accounting_status:'not_enabled'}:{})});}catch(error){console.error('report storage failed',error.message);return storageFailure(error);}}
if (readRoutes.has(route)) {
  if (request.method !== 'GET') return json({error:'method_not_allowed'}, 405);
  // Only Sites has a trusted gateway supplying this identity. Public reads are opt-in.
  const mode = env.SNAPSHOT_AUTH_MODE || 'sites';
  if (mode !== 'public' && mode !== 'sites') return json({error:'access_not_configured'}, 503);
  if (mode === 'sites' && !request.headers.get('oai-authenticated-user-id')) return json({error:'sign_in_required'}, 401);
  try {
    if (route === '/api/snapshot') return json(await clusterSnapshot(env.DB));
    const a100 = route === '/api/a100/snapshot';
    const {results} = await env.DB.prepare('SELECT payload,received_at FROM reports WHERE key=?')
      .bind(a100 ? A100_KEY : 'slurm').all();
    if (a100) return json({...a100Snapshot(results[0]), reporting_enabled:a100ReportingEnabled(env)});
    return json(route === '/api/sbatch-rankings' ? sbatchRankingsSnapshot(results[0]) : funJobsSnapshot(results[0]));
  } catch (error) {
    return storageFailure(error);
  }
}
if(route.startsWith('/api/'))return json({error:'not_found'},404);
if(request.method!=='GET'&&request.method!=='HEAD')return new Response('Method not allowed',{status:405});
const asset = ASSETS[assetPath(route)];
if(!asset)return new Response('Not found',{status:404});
const body = request.method === 'HEAD' ? null : asset.type === 'image/png'
  ? Uint8Array.from(atob(asset.body), c => c.charCodeAt(0))
  : asset.body;
return new Response(body,{headers:{'Content-Type':asset.type,'Cache-Control':assetCacheControl(asset, url.search),'X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css; font-src https://fonts.gstatic.com https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/packages/pretendard/dist/web/variable/woff2-dynamic-subset/; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'self' https://chatgpt.com https://*.chatgpt.com"}});
}};
