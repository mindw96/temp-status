import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import worker from '../dist/server/index.js';
import {localDB} from './local-db.mjs';
const storage=localDB(),queries=[];
// Any accidental history read or write fails the otherwise working report DB.
const DB={...storage,prepare(sql){
  if (/gpu_history/i.test(sql)) throw new Error('History storage is unavailable');
  queries.push(sql);
  return storage.prepare(sql);
}},env={DB,STATUS_REPORT_TOKEN:'local-test-only'};
// Preserve old data, including rows which the previous cleanup would delete.
DB.raw.prepare('INSERT INTO gpu_history (key,node,minute,utilization,gpu_count) VALUES (?,?,?,?,?)').run('retained','old-node',0,42,1);
const oldHistory=DB.raw.prepare('SELECT * FROM gpu_history').all();
const call=(path,method='GET',body,headers={})=>worker.fetch(new Request('https://local.test'+path,{method,headers:{...(body?{'Content-Type':'application/json'}:{}),...headers},body:body?JSON.stringify(body):undefined}),env,{});
const reportHeaders={'X-Status-Token':env.STATUS_REPORT_TOKEN};
const directCloudflare=await worker.fetch(new Request('https://local.test/api/snapshot',{headers:{'oai-authenticated-user-id':'forged-client-header'}}),{...env,SNAPSHOT_AUTH_MODE:'unconfigured'},{});
assert.equal(directCloudflare.status,503);assert.equal((await directCloudflare.json()).error,'access_not_configured');
for (const route of ['/api/snapshot','/api/a100/snapshot','/api/sbatch-rankings','/api/fun-jobs']) {
  assert.equal((await call(route)).status,401);
  assert.equal((await call(route,'POST')).status,405);
  const request = new Request('https://local.test' + route);
  assert.equal((await worker.fetch(request,{...env,SNAPSHOT_AUTH_MODE:'public'},{})).status,200);
}
assert.equal((await call('/api/report/node','POST',{server_name:'test',gpus:[]})).status,401);
assert.equal((await call('/api/report/node','POST',{},reportHeaders)).status,400);
assert.equal((await call('/api/report/slurm','POST',{squeue:[]},reportHeaders)).status,400);
assert.equal((await call('/api/report/slurm')).status,405);
const node={server_name:'unit-node',cpu_percent:12,
  disk_path:'/',total_disk_gb:100,used_disk_gb:80,free_disk_gb:15,disk_percent:84.2,
  subdisk_path:'/data',total_subdisk_gb:1000,used_subdisk_gb:950,free_subdisk_gb:0,subdisk_percent:100,
  gpus:[{id:0,slurm_gres_index:2,gpu_name:'A6000',gpu_utilization:0,vram_total_mb:49152,vram_total_used_mb:0,processes:[]},{id:1,slurm_gres_index:0,collection_error:'NVML read failed',processes:[]}]};
// Names must survive ingestion and storage even when no matching queue job exists.
node.gpus[0].processes=[
  {pid:101,slurm_job_id:'123_4',slurm_job_ids:['123_4','127'],slurm_job_name:'train <alpha> & evaluation'},
  {pid:102,slurm_job_id:'128',slurm_job_name:'x'.repeat(600)},
  {pid:103,slurm_job_id:'129',slurm_job_name:{unexpected:'object'}},
  {pid:104,slurm_job_id:'130'},
];
assert.equal((await call('/api/report/node','POST',node,reportHeaders)).status,200);
const slurmAllocationFields=['real_memory','alloc_memory','cpus_other','mem_spec_limit'];
const slurmReport={sinfo:[
  {name:'unit-node',state:'MIXED',cpus:64,alloc_cpus:60,idle_cpus:4,cpus_other:0,
    real_memory:1536000,alloc_memory:327680,mem_spec_limit:1024,ignored:'must not be stored'},
  {name:'zero-node',...Object.fromEntries(slurmAllocationFields.map(key=>[key,0]))},
  {name:'missing-node'},
  ...[null,'0',true,{},[],NaN,Infinity].map((value,index)=>({name:`invalid-${index}`,
    ...Object.fromEntries(slurmAllocationFields.map(key=>[key,value]))})),
],squeue:['total','node','cpu',undefined,'unknown',{}].map((scope,index)=>({
  job_id:String(index+1),qos:['lg_s4_rag','lg_s4_shared',undefined,null,{},'lg_s4_open'][index],time_limit:['2-00:00:00','UNLIMITED',undefined,null,{},'01:30:00'][index],req_cpus:'2',req_mem:'4G',req_mem_scope:scope,req_gpus:'2',alloc_gpus:'2',
  gpu_allocations:index===0?[{node:'unit-node',gres_indices:[2,0]}]:undefined,
})),accounting:{jobs:[]}};
assert.equal((await call('/api/report/slurm','POST',slurmReport,reportHeaders)).status,200);
let snapshot=await (await call('/api/snapshot','GET',null,{'oai-authenticated-user-id':'test'})).json();
assert.equal(snapshot.nodes.length,1);assert.equal(snapshot.nodes[0].data.gpus[0].gpu_utilization,0);assert.equal(snapshot.nodes[0].data.gpus[1].gpu_utilization,null);assert.deepEqual(snapshot.history,[]);
// Preserve scheduler allocation data through authenticated ingestion and storage,
// including real zero values; missing or invalid readings must stay unknown.
const slurmNode=snapshot.slurm.data.sinfo[0];
assert.equal(slurmNode.cpus,64);assert.equal(slurmNode.alloc_cpus,60);assert.equal(slurmNode.idle_cpus,4);
assert.deepEqual(slurmAllocationFields.map(key=>slurmNode[key]),[1536000,327680,0,1024]);
assert.equal(Object.hasOwn(slurmNode,'ignored'),false);
assert.equal(Object.hasOwn(snapshot.slurm.data,'accounting'),false);
assert.equal(Object.hasOwn(snapshot.slurm.data,'gpu_rules'),false);
assert.ok(snapshot.slurm.data.squeue.every(j=>j.req_gpus==='2'&&j.alloc_gpus==='2'));
assert.deepEqual(snapshot.slurm.data.squeue.map(j=>j.qos),['lg_s4_rag','lg_s4_shared','','','','lg_s4_open']);
assert.deepEqual(snapshot.slurm.data.squeue.map(j=>j.time_limit), ['2-00:00:00','UNLIMITED','','','','01:30:00']);
assert.deepEqual(snapshot.slurm.data.squeue.map(j=>[j.req_cpus,j.req_mem,j.req_mem_scope]),
  ['total','node','cpu','','',''].map(scope=>['2','4G',scope]));
assert.ok(slurmAllocationFields.every(key=>snapshot.slurm.data.sinfo[1][key]===0));
for(const entry of snapshot.slurm.data.sinfo.slice(2)){
  assert.ok(slurmAllocationFields.every(key=>entry[key]===null),entry.name);
}
// Available space excludes reserved blocks; a full disk remains zero, not missing.
assert.equal(snapshot.nodes[0].data.free_disk_gb,15);
assert.equal(snapshot.nodes[0].data.free_subdisk_gb,0);
assert.equal(snapshot.nodes[0].data.disk_path,'/');
assert.equal(snapshot.nodes[0].data.subdisk_path,'/data');
const storedProcesses=snapshot.nodes[0].data.gpus[0].processes;
assert.equal(storedProcesses[0].slurm_job_name,'train <alpha> & evaluation');
assert.deepEqual(storedProcesses[0].slurm_job_ids,['123_4','127']);
assert.equal(storedProcesses[1].slurm_job_name,'x'.repeat(500));
assert.equal(storedProcesses[2].slurm_job_name,'');
assert.equal(storedProcesses[3].slurm_job_name,'');
// The scheduler GRES index need not equal the physical GPU ordinal. Preserve
// the verified map exactly, including index zero and GPUs without processes.
assert.deepEqual(snapshot.nodes[0].data.gpus.map(g=>[g.id,g.slurm_gres_index]),[[0,2],[1,0]]);
assert.deepEqual(snapshot.slurm.data.squeue[0].gpu_allocations,[{node:'unit-node',gres_indices:[2,0]}]);
assert.ok(snapshot.slurm.data.squeue.slice(1).every(job=>job.gpu_allocations===null));
// Never replace the last good node with duplicate physical IDs or map two
// cards to the same allocation. Unmapped devices (including NDMI) may coexist.
for (const duplicate of [0, '0']) {
  assert.equal((await call('/api/report/node', 'POST',
    {...node, gpus: [{id:0}, {id:duplicate}]}, reportHeaders)).status, 400);
}
const readHeaders = {'oai-authenticated-user-id':'test'};
const readMain = async () => (await call('/api/snapshot','GET',null,readHeaders)).json();
// Unrelated reports must stay in SQLite, not cross into JS on each main poll.
DB.raw.prepare('INSERT INTO reports (key,payload,received_at) VALUES (?,?,?)')
  .run('a100:cluster', JSON.stringify({jobs:[]}), Date.now());
assert.deepEqual((await readMain()).nodes, snapshot.nodes);
assert.deepEqual(DB.raw.prepare(queries.at(-1)).all().map(row=>row.key), ['node:unit-node','slurm']);
const repeated = [null, null, 0, 1, 0, 0, 2];
assert.equal((await call('/api/report/node','POST',
  {...node, gpus: repeated.map((slurm_gres_index,id)=>({id, slurm_gres_index, gpu_utilization: 17}))},reportHeaders)).status,200);
const observed = (await readMain()).nodes[0].data.gpus;
assert.deepEqual(observed.map(g=>g.slurm_gres_index), [null,null,null,1,null,null,2]);
assert.ok(observed.every(g=>g.gpu_utilization===17));
const indexValues=[0,255,undefined,null,'0',true,{},[],NaN,Infinity,-1,256,1.5];
assert.equal((await call('/api/report/node','POST',{...node,gpus:indexValues.map((value,id)=>({id,slurm_gres_index:value,processes:[]}))},reportHeaders)).status,200);
snapshot=await(await call('/api/snapshot','GET',null,{'oai-authenticated-user-id':'test'})).json();
assert.deepEqual(snapshot.nodes[0].data.gpus.map(g=>g.slurm_gres_index),indexValues.map(value=>Number.isInteger(value)&&value>=0&&value<=255?value:null));
const validAllocation={node:'unit-node',gres_indices:[2,0]};
const allIndices=Array.from({length:256},(_,index)=>index);
const allNodes=Array.from({length:256},(_,index)=>({node:`node-${index}`,gres_indices:[0]}));
const allocationCases=[
  ['zero',[],[]],
  ['trimmed',[{node:' unit-node ',gres_indices:[2,0],ignored:'drop'}],[validAllocation]],
  ['empty-indices',[{node:'unit-node',gres_indices:[]}],[{node:'unit-node',gres_indices:[]}]],
  ['max-indices',[{node:'unit-node',gres_indices:allIndices}],[{node:'unit-node',gres_indices:allIndices}]],
  ['max-nodes',allNodes,allNodes],
  ['max-name',[{node:'n'.repeat(128),gres_indices:[255]}],[{node:'n'.repeat(128),gres_indices:[255]}]],
  ...[undefined,null,{},true,'[]'].map((value,index)=>[`invalid-list-${index}`,value,null]),
  ['too-many-nodes',[...allNodes,{node:'node-256',gres_indices:[0]}],null],
  ...[null,[],{},'node',true].map((value,index)=>[`invalid-entry-${index}`,[validAllocation,value],null]),
  ...[undefined,null,0,'','  ','n'.repeat(129)].map((value,index)=>[`invalid-node-${index}`,[{node:value,gres_indices:[0]}],null]),
  ['duplicate-node',[validAllocation,{node:' unit-node ',gres_indices:[1]}],null],
  ...[undefined,null,{},'0',true].map((value,index)=>[`invalid-indices-${index}`,[{node:'unit-node',gres_indices:value}],null]),
  ...[null,'0',true,{},[],NaN,Infinity,-1,256,1.5].map((value,index)=>[`invalid-index-${index}`,[validAllocation,{node:'other',gres_indices:[0,value]}],null]),
  ['duplicate-index',[{node:'unit-node',gres_indices:[0,0]}],null],
  ['too-many-indices',[{node:'unit-node',gres_indices:[...allIndices,0]}],null],
];
assert.equal((await call('/api/report/slurm','POST',{sinfo:[],squeue:allocationCases.map(([job_id,gpu_allocations])=>({job_id,gpu_allocations}))},reportHeaders)).status,200);
snapshot=await(await call('/api/snapshot','GET',null,{'oai-authenticated-user-id':'test'})).json();
for(const [index,[name,,expected]] of allocationCases.entries())assert.deepEqual(snapshot.slurm.data.squeue[index].gpu_allocations,expected,name);
const split = [{node:'a',gres_indices:[0]}, {node:'b',gres_indices:[0]}];
const counts = [[2, split, split], ['2', [split[0]], null], ['1', split, null], ['1', [], null], ['0', [], []]];
const squeue = counts.map(([alloc_gpus, gpu_allocations],i)=>({job_id:String(i+1),alloc_gpus,gpu_allocations}));
assert.equal((await call('/api/report/slurm','POST',{sinfo:[],squeue},reportHeaders)).status,200);
assert.deepEqual((await readMain()).slurm.data.squeue.map(j=>j.gpu_allocations), counts.map(c=>c[2]));
const priorityCases=[
  ['PD',1549,1549],['PENDING',0,0],['PENDING',4294967293,4294967293],['RUNNING',1549,undefined],
  ...[undefined,null,'1549',true,{},-1,1.5,4294967294,4294967295,4294967296].map(value=>['PENDING',value,undefined]),
];
assert.equal((await call('/api/report/slurm','POST',{sinfo:[],squeue:priorityCases.map(([job_state,priority],index)=>({job_id:String(index+1),job_state,priority}))},reportHeaders)).status,200);
snapshot=await(await call('/api/snapshot','GET',null,{'oai-authenticated-user-id':'test'})).json();
assert.deepEqual(snapshot.slurm.data.squeue.map(job=>job.priority),priorityCases.map(([, ,expected])=>expected));
const points = {age: 45, association: 0, fairshare: 0, job_size: 0, partition: 0, qos: 0, site: 2746, nice: 0, tres: 0};
const signed = {...points, site: -2, nice: -3, tres: -10};
const noPoints = {...points, site: 0, age: 0};
const factorCases = [
  ['PD', 2791, {...points, username: 'hidden', command: 'private'}, points],
  ['PENDING', 2790, points, points], // sprio rounds factors independently
  ['PENDING', 30, signed, signed],
  ['PENDING', 1, noPoints], ['R', 2791, points], ['PENDING', 0, points], ['PD', '2791', points],
  ...[undefined, null, [], {}, 'private', {age: 45}, {...points, site: 20}, {...points, nice: 2147483646},
    {...points, site: -2147483646}, {...points, tres: 4294967294},
    ...[undefined, null, true, '45', 45.5, -1, 4294967294, {}, []].map(age => ({...points, age}))
  ].map(value => ['PENDING', 2791, value]),
];
const factorJobs = factorCases.map(([job_state, priority, priority_factors], index) =>
  ({job_id: String(index + 1), job_state, priority, priority_factors}));
assert.equal((await call('/api/report/slurm', 'POST', {sinfo: [], squeue: factorJobs, priority_policy: 'labgpu24_v1'}, reportHeaders)).status, 200);
const factorReport = (await readMain()).slurm.data;
assert.equal(factorReport.priority_policy, 'labgpu24_v1');
const storedFactors = factorReport.squeue;
assert.equal((await call('/api/report/slurm', 'POST', {sinfo: [], squeue: [], priority_policy:'unknown'}, reportHeaders)).status, 200);
assert.equal((await readMain()).slurm.data.priority_policy, undefined);
assert.deepEqual(storedFactors.map(job => job.priority_factors), factorCases.map(row => row[3]));
assert.ok(storedFactors.slice(7).every(job => job.priority === 2791));
// Optional policy errors must not interrupt ordinary scheduler reporting.
const rulesTime=new Date().toISOString();
const rules={status:'ok',collected_at:rulesTime,pools:[
  {qos:'lg_s1_private-0',gpus:0,ignored:'drop'},
  {qos:'lg_s2_Open.v2',gpus:null},{qos:'lg_s3_rag',gpus:4},{qos:'lg_s4_shared',gpus:10000},
  {qos:'lg_s4_'+'a'.repeat(122),gpus:1},
],ignored:'drop'};
assert.equal((await call('/api/report/slurm','POST',{sinfo:[],squeue:[],gpu_rules:rules},reportHeaders)).status,200);
snapshot=await(await call('/api/snapshot','GET',null,{'oai-authenticated-user-id':'test'})).json();
assert.deepEqual(snapshot.slurm.data.gpu_rules,{status:'ok',collected_at:rulesTime,
  pools:rules.pools.map(({qos,gpus})=>({qos,gpus}))});
const unavailableRules={status:'unavailable',collected_at:null,pools:[]};
const ruleCases=[
  ['unavailable',unavailableRules,unavailableRules],
  ['empty',{status:'ok',collected_at:rulesTime,pools:[]},{status:'ok',collected_at:rulesTime,pools:[]}],
  ['canonical-time',{...rules,collected_at:rulesTime.slice(0,19)+'Z',pools:[]},
    {status:'ok',collected_at:rulesTime.slice(0,19)+'.000Z',pools:[]}],
  ['max-pools',{...rules,pools:Array.from({length:64},(_,index)=>({qos:`lg_s4_p${index}`,gpus:1}))},
    {status:'ok',collected_at:rulesTime,pools:Array.from({length:64},(_,index)=>({qos:`lg_s4_p${index}`,gpus:1}))}],
  ...[null,[],true,'rules',{}].map(value=>['invalid-object',value,unavailableRules]),
  ...[-1,1.5,10001,Number.MAX_SAFE_INTEGER,'4',true,{}].map(gpus=>['invalid-cap',{...rules,pools:[{qos:'lg_s4_shared',gpus}]},unavailableRules]),
  ...[undefined,null,0,'2026-02-30T00:00:00Z','2026-11-15T09:00:00+09:00','2026-11-15T00:00:00Z\n','2026-11-15T00:00:00.'+'0'.repeat(100)+'Z',new Date(Date.now()+600000).toISOString()].map(collected_at=>['invalid-time',{...rules,collected_at},unavailableRules]),
  ['invalid-status',{...rules,status:'pending'},unavailableRules],
  ['too-many-pools',{...rules,pools:Array.from({length:65},(_,index)=>({qos:`lg_s4_p${index}`,gpus:1}))},unavailableRules],
  ['duplicate-pool',{...rules,pools:[{qos:'lg_s4_shared',gpus:1},{qos:'lg_s4_shared',gpus:2}]},unavailableRules],
  ...['lg_s5_shared',' lg_s4_shared','lg_s4_shared\n','lg_s4_','lg_s4_'+ 'a'.repeat(123),'arbitrary'].map(qos=>['invalid-name',{...rules,pools:[{qos,gpus:1}]},unavailableRules]),
  ['invalid-pools',{...rules,pools:{}},unavailableRules],
  ['invalid-pool',{...rules,pools:[null]},unavailableRules],
];
for (const [name,gpu_rules,expected] of ruleCases) {
  assert.equal((await call('/api/report/slurm','POST',{sinfo:[],squeue:[{job_id:'still-reported'}],gpu_rules},reportHeaders)).status,200,name);
  snapshot=await(await call('/api/snapshot','GET',null,{'oai-authenticated-user-id':'test'})).json();
  assert.deepEqual(snapshot.slurm.data.gpu_rules,expected,name);
  assert.equal(snapshot.slurm.data.squeue[0].job_id,'still-reported',name);
}
assert.equal((await call('/api/report/slurm','POST',slurmReport,reportHeaders)).status,200);
node.gpus[0].gpu_utilization=50;await call('/api/report/node','POST',node,reportHeaders);snapshot=await(await call('/api/snapshot','GET',null,{'oai-authenticated-user-id':'test'})).json();assert.equal(snapshot.nodes.length,1);assert.deepEqual(snapshot.history,[]);assert.equal(snapshot.nodes[0].data.gpus[0].gpu_utilization,50);
const publicEnv={...env,SNAPSHOT_AUTH_MODE:'public'};
const publicSnapshot=await worker.fetch(new Request('https://local.test/api/snapshot'),publicEnv,{});
assert.equal(publicSnapshot.status,200);assert.equal((await publicSnapshot.json()).nodes[0].data.server_name,'unit-node');
for(const kind of ['node','slurm','cloud-gpu']){
  const denied=await worker.fetch(new Request('https://local.test/api/report/'+kind,{method:'POST',body:'{}'}),publicEnv,{});
  assert.equal(denied.status,401);
}
// Cloud reports share the authenticated node storage path, not the Slurm key.
assert.equal((await call('/api/report/cloud-gpu')).status,405);
assert.equal((await call('/api/report/cloud-gpu','POST',{},reportHeaders)).status,400);
const cloud={
  server:{name:' baro ',hostname:'ubuntu',type:'cloud',reported_at:'1970-01-01T00:00:00Z'},
  system:{cpu_percent:0,cpu_count:64,ram_used_gb:16,ram_total_gb:128,ram_percent:12.5,used_disk_gb:100,total_disk_gb:1000,free_disk_gb:850,disk_percent:10.5,disk_path:'/home'},
  summary:{ignored:'must not be stored'},server_name:'unit-node',
  gpus:[
    {index:0,uuid:'GPU-cloud-0',name:'Cloud GPU',utilization_gpu:67.5,memory_used:12288,memory_total:81920,memory_usage_percent:15,temperature_gpu:55,power_draw:230,power_limit:400,
      processes:[{pid:501,username:'cloud-user',gpu_memory_usage:12288,command:'private-command --private-argument',slurm_job_id:'123_4',slurm_job_name:'unrelated queue name',slurm_job_ids:['127']}]},
    {index:1,uuid:'GPU-cloud-1',name:'Cloud GPU',utilization_gpu:0,memory_used:0,memory_total:81920,processes:[]}
  ]
};
for (const invalid of [
  {...cloud,server:{name:'   '}},
  {...cloud,server:{name:'x'.repeat(129)}},
  {...cloud,server:{hostname:'baro'}},
  {...cloud,system:[]},
  {...cloud,gpus:{}},
  {...cloud,gpus:[{index:-1}]},
  {...cloud,gpus:[{index:0},{index:0}]},
]) assert.equal((await call('/api/report/cloud-gpu','POST',invalid,reportHeaders)).status,400);
const previousSlurm=structuredClone(snapshot.slurm);
const firstCloudReport=await call('/api/report/cloud-gpu','POST',cloud,reportHeaders);
assert.equal(firstCloudReport.status,200);
const cloudAccepted=await firstCloudReport.json();
assert.equal(cloudAccepted.ok,true);
assert.equal(Object.hasOwn(cloudAccepted,'accounting_status'),false);
snapshot=await(await call('/api/snapshot','GET',null,{'oai-authenticated-user-id':'test'})).json();
assert.equal(snapshot.nodes.length,2);
assert.deepEqual(snapshot.slurm,previousSlurm);
const cloudRecord=snapshot.nodes.find(n=>n.data.server_name==='baro');
assert.equal(cloudRecord.receivedAt,cloudAccepted.received_at);
const cloudNode=cloudRecord.data;
assert.equal(cloudNode.source_type,'cloud');
assert.equal(cloudNode.cpu_count,64);
assert.equal(cloudNode.cpu_percent,0);
assert.equal(cloudNode.ram_used_gb,16);
assert.equal(cloudNode.total_disk_gb,1000);
assert.equal(cloudNode.free_disk_gb,850);
assert.equal(cloudNode.disk_path,'/home');
assert.equal(cloudNode.free_subdisk_gb,null);
assert.equal(cloudNode.subdisk_path,'');
assert.equal(cloudNode.gpus[0].id,0);
assert.equal(cloudNode.gpus[0].gpu_name,'Cloud GPU');
assert.equal(cloudNode.gpus[0].gpu_utilization,67.5);
assert.equal(cloudNode.gpus[0].vram_total_used_mb,12288);
assert.equal(cloudNode.gpus[0].vram_total_mb,81920);
assert.equal(cloudNode.gpus[1].gpu_utilization,0);
assert.equal(cloudNode.gpus[1].vram_total_used_mb,0);
assert.deepEqual(cloudNode.gpus[0].processes,[{pid:501,username:'cloud-user',used_mb:12288}]);
assert.equal(Object.hasOwn(cloudNode,'server'),false);
assert.equal(Object.hasOwn(cloudNode,'summary'),false);
assert.equal(Object.hasOwn(cloudNode.gpus[0],'temperature_gpu'),false);
assert.equal(JSON.stringify(cloudNode).includes('private-command'),false);
const labNode=snapshot.nodes.find(n=>n.data.server_name==='unit-node');
assert.equal(labNode.data.gpus[0].processes[0].slurm_job_id,'123_4');
assert.equal(Object.hasOwn(labNode.data,'source_type'),false);
cloud.system.cpu_count=1000000000;
delete cloud.system.free_disk_gb;
cloud.system.disk_path={invalid:'path'};
cloud.gpus[0].utilization_gpu=null;
cloud.gpus[0].memory_used=null;
assert.equal((await call('/api/report/cloud-gpu','POST',cloud,reportHeaders)).status,200);
snapshot=await(await call('/api/snapshot','GET',null,{'oai-authenticated-user-id':'test'})).json();
assert.equal(snapshot.nodes.length,2);
assert.deepEqual(snapshot.slurm,previousSlurm);
const updatedCloud=snapshot.nodes.find(n=>n.data.server_name==='baro').data;
assert.equal(updatedCloud.cpu_count,null);
assert.equal(updatedCloud.free_disk_gb,null);
assert.equal(updatedCloud.disk_path,'');
assert.equal(updatedCloud.gpus[0].gpu_utilization,null);
assert.equal(updatedCloud.gpus[0].vram_total_used_mb,null);
// A retired rental must disappear even when its old report remains in storage.
const retiredNode={server_name:'baro-1',source_type:'cloud',gpus:[]};
DB.raw.prepare('INSERT INTO reports (key,payload,received_at) VALUES (?,?,?)')
  .run('node:baro-1',JSON.stringify(retiredNode),123);
const retainedRental=DB.raw.prepare('SELECT * FROM reports WHERE key=?').get('node:baro-1');
for(const headers of [{'oai-authenticated-user-id':'test'},{}]){
  const response=await worker.fetch(new Request('https://local.test/api/snapshot',{headers}),
    {...env,SNAPSHOT_AUTH_MODE:Object.keys(headers).length?'sites':'public'},{});
  assert.equal(response.status,200);
  const active=await response.json();
  assert.deepEqual(active.nodes.map(n=>n.data.server_name).sort(),['baro','unit-node']);
  assert.deepEqual(active.slurm,previousSlurm);
}
// Both collector envelopes reject the same trimmed identity, after authentication,
// without running a write or allowing an old collector to revive the rental.
for(const [route,body] of [
  ['/api/report/node',{server_name:' baro-1 ',gpus:[]}],
  ['/api/report/cloud-gpu',{...cloud,server:{name:' baro-1 '}}],
]){
  const beforeQueries=queries.length;
  assert.equal((await call(route,'POST',body)).status,401);
  const rejected=await call(route,'POST',body,reportHeaders);
  assert.equal(rejected.status,410);
  assert.deepEqual(await rejected.json(),{error:'node_retired'});
  assert.equal(queries.length,beforeQueries);
  assert.deepEqual(DB.raw.prepare('SELECT * FROM reports WHERE key=?').get('node:baro-1'),retainedRental);
}
assert.equal((await call('/api/report/node','POST',node,reportHeaders)).status,200);
assert.equal((await call('/api/report/cloud-gpu','POST',cloud,reportHeaders)).status,200);
assert.equal((await call('/api/report/slurm','POST',previousSlurm.data,reportHeaders)).status,200);
snapshot=await(await call('/api/snapshot','GET',null,{'oai-authenticated-user-id':'test'})).json();
assert.deepEqual(snapshot.nodes.map(n=>n.data.server_name).sort(),['baro','unit-node']);
assert.deepEqual(snapshot.slurm.data,previousSlurm.data);
assert.equal((await worker.fetch(new Request('https://local.test/api/snapshot',{headers:{'oai-authenticated-user-id':'forged'}}),{...env,SNAPSHOT_AUTH_MODE:'unknown'},{})).status,503);
const readRequest=()=>new Request('https://local.test/api/snapshot',{headers:{'oai-authenticated-user-id':'test'}});
const writeRequest=()=>new Request('https://local.test/api/report/node',{method:'POST',headers:reportHeaders,body:JSON.stringify(node)});
const failingDB=error=>({prepare(){return{bind(){return this;},async all(){throw error;},async run(){throw error;}};}});
for (const request of [readRequest,writeRequest]) {
  const failure=await worker.fetch(request(),{...env,DB:failingDB(new Error('simulated unavailable: private detail'))},{});
  assert.equal(failure.status,503);
  assert.deepEqual(await failure.json(),{error:'storage_unavailable'});
  assert.equal(failure.headers.get('Retry-After'),null);
}
const realReadError="D1_ERROR: Your account has exceeded D1's free tier daily row read limit. Upgrade to a paid plan or wait until tomorrow (midnight UTC) to continue. See https://developers.cloudflare.com/d1/platform/limits/ for more details.";
const quotaMessages=[realReadError,realReadError.replace('row read limit','row write limit'),"D1_ERROR: Your account has exceeded D1's maximum account reads limit."];
const originalNow=Date.now;
try {
  for (const instant of ['2026-09-22T23:59:59.500Z','2026-09-23T00:00:00.000Z']) {
    const now=Date.parse(instant),nextReset=(Math.floor(now/86400000)+1)*86400000;
    Date.now=()=>now;
    for (const message of quotaMessages) for (const request of [readRequest,writeRequest]) {
      const response=await worker.fetch(request(),{...env,DB:failingDB(new Error(message))},{});
      assert.equal(response.status,503);
      assert.deepEqual(await response.json(),{error:'storage_quota_exceeded',retry_at:nextReset});
      assert.equal(Number(response.headers.get('Retry-After')),Math.ceil((nextReset-now)/1000));
      assert.equal(response.headers.get('Cache-Control'),'no-store');
    }
  }
} finally {Date.now=originalNow;}
// A rate, size, or syntax error has no known daily reset and stays generic.
for (const message of ['D1_ERROR: query exceeded execution time limit','D1_ERROR: no such table: reports','Daily row read limit reached in unrelated application']) {
  const response=await worker.fetch(readRequest(),{...env,DB:failingDB(new Error(message))},{});
  assert.deepEqual(await response.json(),{error:'storage_unavailable'});
  assert.equal(response.headers.get('Retry-After'),null);
}
// An older cached ranking keeps its own timestamp. Drop private fields and
// optional malformed disks without affecting the node or the other disk.
{
  const measured_at = 1700000000000;
  const rows = [['mindw',50],['zuchi',30],['kimjh',30],['leesh',10],['anu',20]]
    .map(([user,bytes])=>({user,bytes,path:'private'}));
  const empty = {measured_at,rows:[]};
  const raw = {main:empty,data:{measured_at,rows,hidden:'private'},private:'secret'};
  const expected = {main:empty,data:{measured_at,rows:[
    {user:'kimjh',bytes:30},{user:'zuchi',bytes:30},{user:'anu',bytes:20}]}};
  async function report(server_name, storage_rankings) {
    assert.equal((await call('/api/report/node','POST',{...node,server_name,storage_rankings},reportHeaders)).status,200);
    const stored = (await readMain()).nodes.find(n=>n.data.server_name===server_name).data;
    assert.equal(stored.gpus.length,node.gpus.length);
    return stored.storage_rankings;
  }
  for (const name of ['devbox','server2','ubuntu','server4']) assert.deepEqual(await report(name,raw),expected);
  assert.equal(await report('unit-node',raw),undefined);
  for (const data of [null,{measured_at,rows:[...rows,rows[2]]},{measured_at:Date.now()+120000,rows},
    {measured_at:1700000000,rows},{measured_at,rows:[{user:'../private',bytes:2}]},
    ...[-1,1.5,true,Number.MAX_SAFE_INTEGER+1].map(bytes=>({measured_at,rows:[{user:'anu',bytes}]}))]) {
    assert.deepEqual(await report('devbox',{main:empty,data}),{main:empty});
  }
  assert.equal(await report('devbox',undefined),undefined);
}
assert.deepEqual(DB.raw.prepare('SELECT * FROM gpu_history').all(),oldHistory);
assert.ok(queries.every(sql=>/\breports\b/.test(sql)));

if(process.argv[2]){const real=JSON.parse(readFileSync(process.argv[2],'utf8'));assert.equal((await call('/api/report/node','POST',real.node,reportHeaders)).status,200);assert.equal((await call('/api/report/slurm','POST',real.slurm,reportHeaders)).status,200);snapshot=await(await call('/api/snapshot','GET',null,{'oai-authenticated-user-id':'test'})).json();assert.equal(snapshot.slurm.data.squeue.length,real.slurm.squeue.length);assert.equal(snapshot.nodes.find(n=>n.data.server_name===real.node.server_name).data.gpus.length,real.node.gpus.length);console.log('Real agent fixture: both reports accepted and retrieved.');}
assert.equal((await call('/api/unknown')).status,404);
// Verify both emitted pages against the bytes each asset URL actually serves.
for (const [page, file] of [['/', '/index.html'], ['/aigs/', '/a100.html'], ['/a100/', '/a100.html']]) {
  const response = await call(page);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-cache');
  const markup = await response.text();
  assert.equal(markup, readFileSync('dist' + file, 'utf8'));
  assert.equal(markup.replace(/\?v=[a-f0-9]{32}/g, ''), readFileSync('public' + file, 'utf8'));
  const links = [...markup.matchAll(/(?:src|href)="([^"]+\.(?:css|js)(?:\?[^"]*)?)"/g)];
  assert.ok(links.length > 0);
  for (const [, link] of links) {
    const {pathname, search} = new URL(link, 'https://local.test' + page);
    const current = await call(pathname + search);
    assert.equal(current.status, 200, link);
    assert.equal(current.headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
    const bytes = Buffer.from(await current.arrayBuffer());
    assert.deepEqual(bytes, readFileSync('public' + pathname));
    assert.equal(search, '?v=' + createHash('sha256').update(bytes).digest('hex').slice(0, 32));
    const head = await call(pathname + search, 'HEAD');
    assert.equal(head.headers.get('Cache-Control'), current.headers.get('Cache-Control'));
    assert.equal(await head.text(), '');
    for (const suffix of ['', '?v=stale', search + '&v=stale']) {
      const fallback = await call(pathname + suffix);
      assert.equal(fallback.status, 200);
      assert.equal(fallback.headers.get('Cache-Control'), 'no-cache');
      assert.deepEqual(Buffer.from(await fallback.arrayBuffer()), bytes);
    }
  }
}
for (const path of ['/design-vapple.css', '/design-vapple-a100.css', '/design-vtoss.css',
  '/design-vtoss-a100.css', '/fun-jobs.css', '/fun-jobs.js']) {
  assert.equal((await call(path)).status, 404);
  assert.equal(existsSync('dist' + path), false);
}
console.log('PASS: authentication, input validation, Slurm CPU/RAM allocation ingestion and zero/missing/invalid values, bounded GPU job names, empty jobs, zero vs missing metrics, storage update, cloud GPU normalization and coexistence, retired rental exclusion and ingestion rejection, no history I/O, UTC quota recovery, failure handling, assets.');
