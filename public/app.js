'use strict';
const icons={
  offline:'<circle cx="12" cy="12" r="8.5"/><path d="M6 6l12 12"/>',
  warning:'<path d="M10.4 4.2a1.85 1.85 0 0 1 3.2 0L22 18.5A1.7 1.7 0 0 1 20.5 21h-17A1.7 1.7 0 0 1 2 18.5Z"/><path d="M12 9v5m0 3h.01"/>',
  grid:'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',server:'<rect x="3" y="3" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="7" rx="2"/><path d="M7 6.5h.01M7 17.5h.01M11 6.5h7M11 17.5h7"/>',queue:'<path d="M9 5h12M9 12h12M9 19h12M3 5h1M3 12h1M3 19h1"/>',layers:'<path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5"/>',info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>',arrow:'<path d="M5 12h14m-5-5 5 5-5 5"/>',eye:'<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',flask:'<path d="M9 3h6m-5 0v6l-5 9a2 2 0 0 0 2 3h10a2 2 0 0 0 2-3l-5-9V3M8 14h8"/>',chip:'<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/><rect x="9" y="9" width="6" height="6" rx="1"/>',activity:'<path d="M2 12h4l3-8 5 16 3-8h5"/>',play:'<path d="m9 5 11 7-11 7V5Z"/>',thermometer:'<path d="M10 14.5V5a2 2 0 0 1 4 0v9.5a4 4 0 1 1-4 0Z"/><path d="M12 10v8"/>',search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',close:'<path d="m6 6 12 12M6 18 18 6"/>'};
const icon=name=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]||icons.grid}</svg>`;
function mountIcons(root=document){root.querySelectorAll('[data-icon]:not(.t-icon)').forEach(el=>el.innerHTML=icon(el.dataset.icon));}
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
// Display aliases only: collection identifiers and Slurm node keys stay unchanged.
const localNodeNames={devbox:'Server 1',server2:'Server 2',ubuntu:'Server 3',server4:'Server 4'};
const nodeDisplayNames=Object.freeze({...localNodeNames,BARO4:'BARO 4',BARO2:'BARO 2'});
const nodeAddresses=Object.freeze({devbox:'10.0.12.120',server2:'10.0.12.121',ubuntu:'10.0.12.123',server4:'10.0.12.163'});
const nodeAddressMarkup=id=>Object.hasOwn(nodeAddresses,id)?`<div class="node-address">${esc(nodeAddresses[id])}</div>`:'';
const nodeDisplayOrder=Object.keys(localNodeNames);
const nodeOrder=id=>{const index=nodeDisplayOrder.indexOf(id);return index<0?nodeDisplayOrder.length:index;};
const displayNodeName=name=>Object.hasOwn(nodeDisplayNames,name)?nodeDisplayNames[name]:name;
const displayNodeList=value=>String(value).replace(/(^|[,\s])([A-Za-z0-9_.-]+)(?=$|[,\s])/g,(_,separator,name)=>separator+displayNodeName(name));
// Display-only membership supplied by the lab; no system UIDs are needed here.
const researchGroups=[
  {name:'RAG&Reasoning',members:['mindw','kangjh','choihj','leejg','kimgy','leejy','chasj','choihb','ryujh','phdkimjh','anu','kimhy']},
  {name:'Merging',members:['leesh','zuchi','ahnjm','seois','kimyh']},
  {name:'Knowledge Editing',members:['kimmj','leekh','chunmei','yangdj','janghj','leeki']},
  {name:'Agent&Diffusion',members:['kimjh','parkyr','parksh','kimhj']},
  {name:'Unassigned',members:['nash','kangmk']}
];
// Compact display names only; preserve collected models and scheduler metadata.
function compactGpuModel(value) {
  return String(value ?? '').replace(/\b(?:NVIDIA|NVL|Blackwell)\b/gi, '')
    .replace(/\b(?:Server|Workstation)\s+Edition\b/gi, '')
    .replace(/\bRTX\s+(A\d+)\b/gi, '$1').replace(/\s+/g, ' ').trim() || 'Unknown model';
}
function nodeGpuModelLabel(n) {
  const counts = new Map();
  for (const gpu of n.gpus) {
    const model = compactGpuModel(gpu.model || partitionMeta[n.partition]?.model);
    counts.set(model, (counts.get(model) || 0) + 1);
  }
  return [...counts].map(([model, count]) => `${model} × ${count}`).join(' / ') || 'No GPU report';
}
let partitionMeta={accelerated:{model:'NVIDIA H100',label:'H100 · 80 GB'},compute:{model:'NVIDIA A100',label:'A100 · 80 GB'},interactive:{model:'NVIDIA RTX 4090',label:'RTX 4090 · 24 GB'}};
const nodeSpecs=[['gpu-01','accelerated',8,8,'ALLOCATED',[96,94,93,92,91,93,89,88],68,128,128],['gpu-02','accelerated',8,6,'MIXED',[93,91,89,91,90,90,0,0],65,128,96],['gpu-03','compute',4,4,'ALLOCATED',[83,82,81,78],62,64,64],['gpu-04','compute',4,2,'MIXED',[76,60,0,0],57,64,32],['gpu-05','interactive',4,2,'MIXED',[10,14,0,0],43,32,16],['gpu-06','interactive',4,0,'DRAINED',[null,null,null,null],null,32,0]];
let nodes=nodeSpecs.map(([id,partition,total,allocated,state,utils,temp,cpu,cpuAllocated])=>({id,partition,total,allocated,state,cpu,cpuAllocated,reason:state==='DRAINED'?'GPU driver maintenance':null,gpus:utils.map((util,index)=>({index,util,allocated:index<allocated,memory:partition==='interactive'?24:80,memoryUsed:util===null?null:index<allocated?Math.round((partition==='interactive'?24:80)*(.65+(index%3)*.08)):0,temp:temp===null?null:temp-index%3}))}));
const jobSpecs=[['48217','llama3-70b-sft','minji','RUNNING','accelerated',8,'03:42:18','gpu-01',[0,1,2,3,4,5,6,7]],['48231','multimodal-pretrain','jiwon','RUNNING','accelerated',4,'01:28:05','gpu-02',[0,1,2,3]],['48236','retrieval-ablation','hyunwoo','RUNNING','accelerated',2,'00:46:12','gpu-02',[4,5]],['48222','diffusion-train','seoyeon','RUNNING','compute',4,'02:53:40','gpu-03',[0,1,2,3]],['48240','embedding-train','yujin','RUNNING','compute',1,'00:31:09','gpu-04',[0]],['48241','reranker-eval','junho','RUNNING','compute',1,'00:24:16','gpu-04',[1]],['48245','data-validation','doyun','RUNNING','interactive',1,'00:12:24','gpu-05',[0]],['48246','tokenizer-benchmark','harin','RUNNING','interactive',1,'00:10:03','gpu-05',[1]],['48248','llama-full-ft','doyun','PENDING','accelerated',8,'00:38:12','Resources',[]],['48250','reward-model','harin','PENDING','accelerated',2,'00:22:45','Priority',[]],['48253','eval-after-sft','minji','PENDING','interactive',1,'00:14:06','Dependency',[]],['48254','diffusion-sweep','seoyeon','PENDING','compute',4,'00:08:32','QOSMaxGRESPerUser',[]]];
let jobs=jobSpecs.map(([id,name,user,state,partition,gpus,elapsed,target,indices])=>({id,name,user,state,partition,gpus,elapsed,target,indices}));
// Slurm reports one scheduling reason, not a start estimate.
// https://slurm.schedmd.com/job_reason_codes.html
const reasons = {
  Resources: ['Insufficient resources', 'Slurm could not allocate all requested resources at the same time. Check the CPU, RAM and GPU requests together.'],
  Priority: ['Waiting for priority', 'Other jobs have higher priority in this partition or reservation.'],
  Dependency: ['Waiting for dependency', 'A condition on another job has not been met. Check the prerequisite job and its required outcome.'],
  DependencyNeverSatisfied: ['Dependency cannot be satisfied', 'A prerequisite job cannot meet the dependency condition. Check its exit status and the dependency you requested.'],
  JobArrayTaskLimit: ['Array task limit', 'This array is already running as many tasks simultaneously as its limit allows.'],
  JobHeldUser: ['Held by user', 'The job is on hold. The owner or account coordinator can check why it was held before releasing it.'],
  JobHeldAdmin: ['Held by administrator', 'An administrator has placed this job on hold. Ask the cluster administrator about the hold.'],
  'job requeued in held state': ['Held after requeue', 'Slurm returned the job to the queue on hold. It must be released before it can run again.'],
  BeginTime: ['Waiting for scheduled start', 'The earliest start time specified for this job has not arrived.'],
  ReqNodeNotAvail: ['Requested node unavailable', 'A required node is busy, reserved or out of service. Check its Slurm state and the requested node list.'],
  Reservation: ['Waiting for reservation', 'The reservation requested by this job is not yet available.'],
  BadConstraints: ['Unmet constraints', 'The requested node features or resource combination cannot be satisfied. Review the job constraints.'],
  PartitionDown: ['Partition down', 'The partition is down and cannot start jobs.'],
  PartitionInactive: ['Partition inactive', 'The selected partition is inactive and cannot start jobs.'],
  PartitionTimeLimit: ['Partition time limit', 'The requested runtime exceeds the time limit for this partition.'],
  PartitionNodeLimit: ['Partition node limit', 'The partition cannot supply the requested node count. Check its limits and node states.'],
  QOSGrpGRES: ['Pool resource limit', 'The request would exceed the shared resource limit for all jobs using this QoS. Check the GPU pool in Rule.'],
  QOSMaxGRESPerUser: ['User GPU limit', 'The request would put this user over the per-user resource limit for this QoS. Check other allocations under the same QoS.'],
  QOSMaxGRESPerJob: ['Job resource limit', 'This request exceeds the resource limit for one job under this QoS.'],
  QOSGrpCpuLimit: ['Pool CPU limit', 'The request would exceed the CPU limit shared by jobs using this QoS.'],
  QOSGrpMemLimit: ['Pool RAM limit', 'The request would exceed the memory limit shared by jobs using this QoS.'],
  QOSMaxJobsPerUserLimit: ['User job limit', 'This user is already running the maximum number of jobs allowed by this QoS.'],
  QOSNotAllowed: ['QoS not allowed', 'The requested QoS is not permitted for this account or partition.'],
  InvalidQOS: ['Invalid QoS', 'Slurm does not recognize the requested QoS. Check the submission settings.'],
  None: ['Awaiting evaluation', 'Slurm has not yet evaluated this job in the current scheduling cycle.']
};
const state={jobState:'all',search:'',user:'',server:'',group:''};
const jobSort = {key: null, direction: 'desc'};
const jobSortLabels = Object.freeze({id: 'Job ID', name: 'Job Name', user: 'User', priority: 'Priority'});
const jobIdOrder = new Intl.Collator('en', {numeric: true, sensitivity: 'base'});
const jobTextOrder = new Intl.Collator('ko', {numeric: true, sensitivity: 'base'});
const $=selector=>document.querySelector(selector);
const currentNodes=()=>nodes;
const currentJobs=()=>jobs;
// Personal preferences stay on this device. Slurm usernames are display filters,
// never an authenticated identity or a request parameter.
const jobPrefsKey = 'gpu-dashboard-my-jobs';
const jobKey = job => JSON.stringify([job.id, job.user]);
const pinnedJobs = new Set();
let myUser = '';
try {
  const saved = JSON.parse(window.localStorage.getItem(jobPrefsKey));
  if (Array.isArray(saved?.pins)) {
    for (const key of saved.pins) if (typeof key === 'string') pinnedJobs.add(key);
  }
  if (typeof saved?.owner === 'string' && saved.owner && saved.owner.length <= 500) {
    myUser = saved.owner;
    if (saved.mine === true) state.user = myUser;
    if (['all','PENDING','RUNNING'].includes(saved.tab)) state.jobState = saved.tab;
    if ([...nodeDisplayOrder,'@unassigned'].includes(saved.server)) state.server = saved.server;
    if (researchGroups.some(group => group.name === saved.group)) state.group = saved.group;
  }
} catch { /* Storage can be disabled or contain a partial preference. */ }
function saveJobPrefs() {
  try {
    if (!myUser && !pinnedJobs.size) window.localStorage.removeItem(jobPrefsKey);
    else window.localStorage.setItem(jobPrefsKey, JSON.stringify({
      owner:myUser, mine:state.user === myUser, server:state.server, group:state.group,
      tab:state.jobState, pins:[...pinnedJobs]
    }));
  } catch { /* Keep the current session usable without persistent storage. */ }
}
function updateJobView() {
  resetJobPage();
  saveJobPrefs();
  renderJobs();
}
function chooseMyUser() {
  const people = new Set([...researchGroups.flatMap(group => group.members), ...jobFilterUsers()]);
  if (myUser) people.add(myUser);
  people.delete('Unknown');
  const options = [...people].sort(jobTextOrder.compare).map(user =>
    `<option translate="no" value="${esc(user)}">${esc(displayUserName(user))}</option>`).join('');
  openDialog(`<h2 id="dialog-title">My Jobs</h2>
    <p class="dialog-subtitle">Save your Slurm username on this device to filter jobs and highlight your allocated GPUs.</p>
    <form id="my-jobs-form">
      <label for="my-account">Slurm account</label>
      <select id="my-account" required><option value="">Choose an account</option>${options}</select>
      <div class="my-actions">
        ${myUser ? '<button type="button" id="forget-account">Forget account</button>' : ''}
        <button type="submit" id="save-account">Show my jobs</button>
      </div>
    </form>`, 'PERSONAL SETTINGS', 'my-jobs');
  const select = $('#my-account');
  select.value = myUser || state.user;
  $('#my-jobs-form').onsubmit = event => {
    event.preventDefault();
    if (select.value && people.has(select.value)) setMyUser(select.value);
  };
  if (myUser) $('#forget-account').onclick = () => setMyUser('');
  select.focus();
}
function setMyUser(user) {
  myUser = user;
  window.dashboardMotion.closeDialog($('#detail-dialog'));
  Object.assign(state, {user, jobState:'all', search:'', server:'', group:''});
  $('#job-search').value = '';
  if (!user) pinnedJobs.clear();
  updateJobView();
  renderNodes();
}
function renderPinControl(job) {
  const button = $('#pin-job');
  button.hidden = !job;
  if (!job) return;
  const pinned = pinnedJobs.has(jobKey(job));
  button.setAttribute('aria-pressed', String(pinned));
  button.textContent = pinned ? 'Unpin job' : 'Pin job';
  button.title = 'Keep this job first in matching results on this device';
}
const average=values=>values.length?values.reduce((a,b)=>a+b,0)/values.length:null;
const percent=v=>v===null?'—':`${Math.round(v)}%`;
function getMetrics(){const ns=currentNodes(),js=currentJobs(),gpu=ns.flatMap(n=>n.gpus),known=gpu.filter(g=>g.util!==null);return{total:gpu.length,allocated:gpu.filter(g=>g.allocated).length,idle:ns.filter(n=>!n.state.includes('DRAIN')).reduce((sum,n)=>sum+n.total-n.allocated,0),unavailable:gpu.length-known.length,util:average(known.map(g=>g.util)),running:js.filter(j=>j.state==='RUNNING').length,pending:js.filter(j=>j.state==='PENDING').length,normal:ns.filter(n=>!n.state.includes('DRAIN')).length,nodes:ns.length};}
function renderNodes(){const ns=currentNodes();$('#node-grid').innerHTML=ns.map(n=>{const util=average(n.gpus.map(g=>g.util).filter(v=>v!==null)),mem=n.gpus.some(g=>g.memoryUsed===null)?null:n.gpus.reduce((s,g)=>s+g.memoryUsed,0),memTotal=n.gpus.reduce((s,g)=>s+g.memory,0),temp=n.gpus[0].temp;return`<button class="node ${n.state==='DRAINED'?'drain-node':''}" data-node="${n.id}" aria-label="${esc(displayNodeName(n.id))} details, ${n.state}, ${n.allocated} of ${n.total} GPUs allocated">${nodeAddressMarkup(n.id)}<div class="node-header"><div class="node-title"><span class="node-name">${esc(displayNodeName(n.id))}</span></div><span class="node-model-badge" title="${esc(nodeGpuModelLabel(n))}">${esc(nodeGpuModelLabel(n))}</span></div><div class="gpu-blocks" aria-hidden="true">${n.gpus.map(g=>`<span class="gpu-slot ${g.allocated?'occupied':g.util===null?'unavailable':''}">${g.index}</span>`).join('')}</div><div class="node-stats"><span>Compute <strong>${percent(util)}</strong></span><span>VRAM <strong>${mem===null?'—':Math.round(mem/memTotal*100)+'%'}</strong></span><span class="temperature">${icon('thermometer')}<strong>${temp===null?'—':temp+'°C'}</strong></span></div><div class="node-detail-line"><span>${n.reason||`${n.allocated} / ${n.total} GPUs allocated`}</span><span>${n.partition}</span></div></button>`;}).join('');}
// Match a collected Slurm hostlist against one known node. Numeric ranges are
// tested in place, so even a very large range never expands into an array.
function hostlistContains(hostlist, hostname) {
  const tokens = [];
  let token = '', depth = 0;
  for (const char of String(hostlist || '')) {
    if (char === '[') depth++;
    if (char === ']') depth--;
    if (depth < 0 || depth > 1) return false;
    if (!depth && /[,\s]/.test(char)) {if (token) tokens.push(token); token = '';}
    else token += char;
  }
  if (depth) return false;
  if (token) tokens.push(token);
  return tokens.some(pattern => {
    if (!pattern.includes('[')) return pattern === hostname;
    const parts = pattern.split(/(\[[^\[\]]+\])/).filter(Boolean);
    if (parts.some(part => !/^\[[^\[\]]+\]$/.test(part) && /[\[\]]/.test(part))) return false;
    const seen = new Set();
    function matches(index, offset) {
      const key = `${index}:${offset}`;
      if (seen.has(key)) return false;
      seen.add(key);
      if (index === parts.length) return offset === hostname.length;
      const part = parts[index];
      if (!part.startsWith('[')) return hostname.startsWith(part, offset) && matches(index + 1, offset + part.length);
      const choices = part.slice(1, -1).split(',');
      for (let end = offset + 1; end <= hostname.length && /^\d+$/.test(hostname.slice(offset, end)); end++) {
        const candidate = hostname.slice(offset, end);
        const included = choices.some(choice => {
          if (/^\d+$/.test(choice)) return candidate === choice;
          const range = /^(\d+)-(\d+)$/.exec(choice);
          if (!range) return false;
          const [, first, last] = range, padded = /^0\d/.test(first) || /^0\d/.test(last);
          if (padded ? candidate.length !== Math.max(first.length, last.length) : /^0\d/.test(candidate)) return false;
          return BigInt(candidate) >= BigInt(first) && BigInt(candidate) <= BigInt(last);
        });
        if (included && matches(index + 1, end)) return true;
      }
      return false;
    }
    return matches(0, 0);
  });
}
const stateLabels = {RUNNING: 'Running', PENDING: 'Pending', COMPLETING: 'Completing', SUSPENDED: 'Suspended', CONFIGURING: 'Configuring', COMPLETED: 'Completed', FAILED: 'Failed', CANCELLED: 'Cancelled', TIMEOUT: 'Timed out'};
function jobIsPending(job) {
  return ['PD', 'PENDING'].includes(job.state) || ['PD', 'PENDING'].includes(job.raw?.job_state);
}
function pendingPriorityScore(job) {
  const score = job.raw?.priority;
  return Number.isInteger(score) && score >= 0 && score < 4294967294 && jobIsPending(job)
    && typeof liveState !== 'undefined' && liveState.mode === 'live' && fresh(liveState.snapshot?.slurm?.receivedAt)
    ? score : null;
}
function requestedNodeList(job) {
  const value = job.raw?.req_node_list;
  if (typeof value !== 'string') return '';
  const list = value.trim();
  return /^(?:|—|n\/a|none|null|\(none\)|\(null\))$/i.test(list) ? '' : list;
}
function jobIsUnassigned(job) {
  return jobIsPending(job)
    || ['', '—', '(null)', 'null', 'None', 'N/A'].includes(String(job.target || '').trim());
}
function jobMatchesServer(job, server) {
  if (!server) return true;
  if (server === '@unassigned') return jobIsUnassigned(job);
  // Pending reasons and batch hosts are not allocations. Match only the
  // explicit requested-node list already reported by the Slurm collector.
  if (jobIsPending(job)) return hostlistContains(requestedNodeList(job), server);
  return !jobIsUnassigned(job) && hostlistContains(job.target, server);
}
function pendingReason(job) {
  const raw = job.target.trim();
  // Preserve details such as "(ReqNodeNotAvail, UnavailableNodes:server2)".
  const detail = raw.replace(/^\(|\)$/g, '').trim().replaceAll('_', ' ');
  let code = detail.split(',', 1)[0].trim();
  if (detail.startsWith('Nodes required for job are DOWN, DRAINED or reserved')) code = 'ReqNodeNotAvail';
  const reported = job.raw?.reason;
  if (reported && reported !== 'None' && Object.hasOwn(reasons, reported)) code = reported;
  const [label, explanation] = Object.hasOwn(reasons, code) ? reasons[code]
    : [raw, 'Slurm did not provide a recognized scheduling reason for this job.'];
  const detailSource = code === reported && !raw.includes(code) ? `${code} · ${raw}` : raw;
  const source = code.startsWith('QOS') && job.raw?.qos ? `${detailSource} · QoS ${job.raw.qos}` : detailSource;
  return {label, explanation, source, code};
}
function pendingReasonDetail(job) {
  if (!jobIsPending(job)) return '';
  const {source, explanation, code} = pendingReason(job);
  const pool = code === 'QOSGrpGRES' ? pendingPool(job.raw?.qos) : null;
  const quota = pool ? `<strong class="pending-pool-usage">${esc(pendingPoolUsage(job.raw.qos, pool))}</strong>
    <button type="button" class="go-to-rules" data-pool-node="${esc(pool.node)}">View GPU rules · ${esc(displayNodeName(pool.node))}</button>` : '';
  return `<div class="pending-reason-detail"><dt>Pending reason · <span translate="no">${esc(source)}</span></dt><dd>${esc(explanation)}${quota}</dd></div>`;
}
function jobTargetMarkup(job, limitHint = '') {
  const all = state.jobState === 'all';
  const status = all ? `<span class="job-state">${esc(stateLabels[job.state] || job.state)} ·</span>` : '';
  if (!jobIsPending(job)) {
    const nodes = esc(displayNodeList(job.target));
    return `<span class="job-destination">${status}<span class="job-nodes" translate="no" title="${nodes}">${nodes}</span>${limitHint}</span>`;
  }
  const requested = displayNodeList(requestedNodeList(job));
  const label = requested ? (all ? `${requested} requested` : `Requested: ${requested}`) : 'Server not specified';
  const reason = pendingReason(job);
  const pool = reason.code === 'QOSGrpGRES' ? pendingPool(job.raw?.qos) : null;
  const text = pool ? `${reason.label} · ${pool.label} ${pool.used}/${pool.limit}` : reason.label;
  return `<span class="job-destination">${status}<span class="job-nodes"${requested ? ' translate="no"' : ''} title="${esc(label)}">${esc(label)}</span></span><button type="button" class="job-reason" data-job="${esc(job.id)}" aria-haspopup="dialog"${pool || reason.label === job.target ? ' translate="no"' : ''} title="${esc(reason.explanation)} · ${esc(reason.source)}">${esc(text)}</button>`;
}
function jobFilterUsers() {return [...new Set(jobs.map(job => job.user))].sort((a, b) => a.localeCompare(b));}
function jobFilterServers() {
  const known = nodes.filter(node => !node.isCloud).map(node => node.id);
  const ids = typeof liveState !== 'undefined' && liveState.mode === 'demo' ? known : [...nodeDisplayOrder, ...known];
  return [...new Set(ids)].sort((a, b) => nodeOrder(a) - nodeOrder(b) || displayNodeName(a).localeCompare(displayNodeName(b)));
}
const jobFilterMarkup = new WeakMap();
function renderFilterSelect(selector, value, entries) {
  if (!entries.some(([id]) => id === value)) entries.push([value, `${selector === '#job-server-filter' ? displayNodeName(value) : displayUserName(value)} · No current jobs`]);
  const select = $(selector), html = entries.map(([id, label]) => `<option${id && !id.startsWith('@') ? ' translate="no"' : ''} value="${esc(id)}">${esc(label)}</option>`).join('');
  if (jobFilterMarkup.get(select) !== html) {select.innerHTML = html; jobFilterMarkup.set(select, html);}
  select.value = value;
}
function renderJobFilters() {
  const mine = $('#my-jobs'), settings = $('#my-jobs-settings');
  const active = !!myUser && state.user === myUser;
  mine.setAttribute('aria-pressed', String(active));
  mine.title = myUser ? `${active ? 'Clear filter for' : 'Show jobs for'} ${displayUserName(myUser)}` : 'Choose your Slurm account';
  settings.hidden = !myUser;
  settings.title = `Change account · ${displayUserName(myUser)}`;
  const users = jobFilterUsers(), servers = jobFilterServers();
  const options = [
    ['#job-user-filter', state.user, [['', 'All users'], ...users.map(user => [user, displayUserName(user)])]],
    ['#job-server-filter', state.server, [['', 'All servers'], ...servers.map(id => [id, displayNodeName(id)]), ['@unassigned', 'Unassigned / pending']]],
    ['#job-group-filter', state.group, [['', 'All groups'], ...researchGroups.map(({name}) => [name, name])]]
  ];
  for (const [selector, value, entries] of options) renderFilterSelect(selector, value, entries);
  $('#reset-job-filters').disabled = !state.user && !state.server && !state.group && !state.search && state.jobState === 'all';
}
function jobsForFilterCounts() {
  const q = state.search.trim().toLowerCase();
  const nodeQuery = q.replace(/^server([1-4])$/, 'server $1');
  const group = researchGroups.find(({name}) => name === state.group);
  return currentJobs().filter(job => (!state.user || job.user === state.user) && jobMatchesServer(job, state.server)
    && (!state.group || group?.members.includes(job.user))
    && (!q || displayNodeList(jobIsPending(job) ? requestedNodeList(job) : job.target).toLowerCase().includes(nodeQuery)
      || [job.name, job.user, displayUserName(job.user), job.id, job.target,
        jobIsPending(job) ? requestedNodeList(job) : '', jobIsPending(job) ? pendingReason(job).label : '']
      .some(value => String(value ?? '').toLowerCase().includes(q))));
}
function filteredJobs(all = jobsForFilterCounts()) {
  const rows = all.filter(job => state.jobState === 'all' || job.state === state.jobState);
  const direction = jobSort.direction === 'asc' ? 1 : -1;
  // Sort the filtered copy before pagination; never reorder collector data.
  // Numeric collation also preserves array IDs and avoids Number precision loss.
  if (jobSort.key) rows.sort((a, b) => {
    const byId = jobIdOrder.compare(a.id, b.id);
    if (jobSort.key === 'priority') {
      const left = pendingPriorityScore(a), right = pendingPriorityScore(b);
      if ((left === null) !== (right === null)) return left === null ? 1 : -1;
      return direction * ((left ?? 0) - (right ?? 0) || byId);
    }
    const primary = jobSort.key === 'id' ? byId : jobSort.key === 'user'
      ? jobTextOrder.compare(displayUserName(a.user), displayUserName(b.user))
      : jobTextOrder.compare(a.name, b.name);
    return direction * (primary || byId);
  });
  if (!pinnedJobs.size) return rows;
  const pinned = [], other = [];
  for (const job of rows) (pinnedJobs.has(jobKey(job)) ? pinned : other).push(job);
  return pinned.concat(other);
}
function setJobSort(key) {
  if (!Object.hasOwn(jobSortLabels, key)) return;
  jobSort.direction = jobSort.key === key && jobSort.direction === 'desc' ? 'asc' : 'desc';
  jobSort.key = key;
  resetJobPage();
  renderJobs();
}
function renderJobSort() {
  document.querySelectorAll('[data-job-sort]').forEach(button => {
    const key = button.dataset.jobSort, active = jobSort.key === key;
    const ascending = active && jobSort.direction === 'asc';
    const action = `${jobSortLabels[key]}, sort ${active && !ascending ? 'ascending' : 'descending'}`;
    button.closest('th').setAttribute('aria-sort', active ? ascending ? 'ascending' : 'descending' : 'none');
    button.classList.toggle('is-active', active);
    button.querySelector('.job-sort-indicator').textContent = active ? ascending ? '↑' : '↓' : '↕';
    button.setAttribute('aria-label', action);
    button.title = action;
  });
}
function resetJobPage() {if (typeof liveState !== 'undefined') liveState.page = 1;}
function resetJobFilters() {
  Object.assign(state, {jobState: 'all', search: '', user: '', server: '', group: ''});
  $('#job-search').value = '';
  updateJobView();
}
function renderJobs(){renderJobFilters();renderJobSort();const all=jobsForFilterCounts(),rows=filteredJobs(all);$('#job-count').textContent=all.length;$('#total-jobs').textContent=all.length;$('#running-jobs').textContent=all.filter(j=>j.state==='RUNNING').length;$('#pending-jobs').textContent=all.filter(j=>j.state==='PENDING').length;$('#job-rows').innerHTML=rows.length?rows.map(j=>`<tr><td class="mono" translate="no">${j.id}</td><td class="job-name-cell" translate="no"><button class="job-name" data-job="${j.id}" title="${esc(j.name)}">${esc(j.name)}</button></td><td><span class="job-user" translate="no">${esc(displayUserName(j.user))}</span></td><td class="mono job-priority">—</td><td class="mono">${j.gpus}</td><td class="job-target-cell ${j.state==='PENDING'?'pending-reason':'mono'}">${jobTargetMarkup(j)}</td><td><button class="table-arrow" data-job="${j.id}" aria-label="Job ${j.id} details">${icon('arrow')}</button></td></tr>`).join(''):'<tr><td colspan="7" class="empty-state">No matching jobs. Try another search or filter.</td></tr>';$('#result-count').textContent=`Showing ${rows.length} of ${all.length} jobs`;document.querySelectorAll('.jobs-tabs [data-state]').forEach(b=>{b.classList.toggle('active',b.dataset.state===state.jobState);b.setAttribute('aria-pressed',String(b.dataset.state===state.jobState));});return rows;}
function render(){renderNodes();renderJobs();}
function openDialog(html, eyebrow, view = '', detailId = '') {
  $('#dialog-content').innerHTML = html;
  $('#dialog-eyebrow').textContent = eyebrow;
  const dialog = $('#detail-dialog');
  dialog.dataset.view = view;
  dialog.dataset.detailId = detailId;
  renderPinControl(view === 'job' && jobs.find(job => job.id === detailId));
  window.dashboardMotion.openDialog(dialog);
  dialog.scrollTop = 0;
}
function showGroups(){
  const memberCount=researchGroups.reduce((total,group)=>total+group.members.length,0);
  openDialog(`<h2 id="dialog-title">Research groups</h2><p class="dialog-subtitle">${memberCount} members</p><div class="research-groups" translate="no">${researchGroups.map((group,index)=>`<section class="research-group" aria-labelledby="research-group-${index}"><div class="research-group-heading"><h3 id="research-group-${index}">${esc(group.name)}</h3><span class="count-chip" aria-label="${group.members.length} members">${group.members.length}</span></div><ul class="research-group-members">${group.members.map(username=>`<li>${esc(displayUserName(username))}</li>`).join('')}</ul></section>`).join('')}</div>`,'LAB DIRECTORY');
}
const detailItem=(label,value)=>`<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`;
function showNode(id){const n=nodes.find(n=>n.id===id);if(!n)return;const assigned=jobs.filter(j=>j.target===id);openDialog(`<h2 id="dialog-title" translate="no">${esc(displayNodeName(n.id))}</h2><p class="dialog-subtitle">${partitionMeta[n.partition].model} × ${n.total} · ${n.partition}</p><dl class="detail-grid">${detailItem('Slurm state',n.state)}${detailItem('Allocated GPUs',`${n.allocated} / ${n.total}`)}${detailItem('Allocated CPUs',`${n.cpuAllocated} / ${n.cpu}`)}${n.reason?detailItem('Reason',n.reason):''}${detailItem('Collected at','Sep 22, 2026, 10:40 KST · Sample')}</dl><div class="dialog-gpus">${n.gpus.map(g=>`<div class="dialog-gpu ${g.util===null?'gpu-offline':''}"><strong>GPU ${g.index}</strong>${g.util===null?'No metrics':g.allocated?'Allocated':'Idle'}<span>Compute ${percent(g.util)}</span><span>${g.memoryUsed===null?'—':g.memoryUsed+' / '+g.memory+' GB'}</span><span>${g.temp===null?'—':g.temp+' °C'}</span></div>`).join('')}</div>${assigned.length?`<p class="dialog-jobs" style="margin-top:16px">Running jobs: ${assigned.map(j=>`${j.id} · ${j.name}`).join('<br>')}</p>`:''}`,'GPU NODE · SAMPLE DATA');}
function showJob(id){const j=jobs.find(j=>j.id===id);if(!j)return;openDialog(`<h2 id="dialog-title" translate="no">${esc(j.name)}</h2><p class="dialog-subtitle" translate="no">Job ${j.id} · ${esc(displayUserName(j.user))}</p><dl class="detail-grid">${pendingReasonDetail(j)}${detailItem('State',j.state)}${detailItem('Partition',j.partition)}${detailItem(j.state==='RUNNING'?'Allocated GPUs':'Requested GPUs',`${j.gpus}`)}${detailItem(j.state==='RUNNING'?'Elapsed':'Time pending',j.elapsed)}${j.state==='RUNNING'?detailItem('Assigned node',displayNodeList(j.target)):''}${detailItem(j.state==='RUNNING'?'GPU indices':'Assigned node',j.state==='RUNNING'?j.indices.join(', '):'Not yet allocated')}</dl>`,'SLURM JOB · SAMPLE DATA');}
function showDataInfo(){openDialog('<h2 id="dialog-title">Sample data</h2><p class="dialog-subtitle">This view uses a sample cluster snapshot.</p><div class="dialog-copy"><p>Node reports use <code>POST /api/report/node</code> and Slurm reports use <code>POST /api/report/slurm</code>.</p><p>The live dashboard displays reports received from the configured collectors. Sample data is provided separately for previewing the interface.</p><p>All nodes, job names, users, and metrics in this sample are fictional.</p></div>','DATA SOURCE');}
document.querySelectorAll('[data-job-sort]').forEach(button => button.addEventListener('click', () => setJobSort(button.dataset.jobSort)));
$('#show-groups')?.addEventListener('click',showGroups);
function updateJobSearch(event) {
  // Composition may finish before or after the browser's final input event.
  if (event.isComposing || state.search === event.target.value) return;
  state.search = event.target.value;
  resetJobPage();
  renderJobs();
}
$('#job-search').addEventListener('input', updateJobSearch);
$('#job-search').addEventListener('compositionend', updateJobSearch);
$('#my-jobs').addEventListener('click', () => {
  if (!myUser) return chooseMyUser();
  state.user = state.user === myUser ? '' : myUser;
  updateJobView();
});
$('#my-jobs-settings').addEventListener('click', chooseMyUser);
$('#pin-job').addEventListener('click', () => {
  const job = jobs.find(item => item.id === $('#detail-dialog').dataset.detailId);
  if (!job) return;
  const key = jobKey(job);
  if (!pinnedJobs.delete(key)) pinnedJobs.add(key);
  renderPinControl(job);
  updateJobView();
});
$('#job-user-filter').addEventListener('change',e=>{state.user=e.target.value;updateJobView();});
$('#job-server-filter').addEventListener('change',e=>{state.server=e.target.value;updateJobView();});
$('#job-group-filter').addEventListener('change',e=>{state.group=e.target.value;updateJobView();});
$('#reset-job-filters').addEventListener('click',resetJobFilters);
document.querySelectorAll('.jobs-tabs [data-state]').forEach(b=>b.addEventListener('click',()=>{state.jobState=b.dataset.state;updateJobView();}));
document.addEventListener('click', e => {
  const pool = e.target.closest('[data-pool-node]');
  if (pool) return showRules(pool.dataset.poolNode);
  const node = e.target.closest('[data-node]');
  if (node) return showNode(node.dataset.node, node.dataset.detailGpu);
  const job = e.target.closest('[data-job]');
  if (job?.classList.contains('job-priority-button')) return showPriority(job.dataset.job);
  if (job) showJob(job.dataset.job);
});
document.addEventListener('keydown', event => {
  if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey || event.isComposing
    || document.activeElement.matches('input, textarea, select, [contenteditable]')
    || document.querySelector('dialog[open]')) return;
  event.preventDefault();
  $('#job-search').focus({preventScroll: true});
  $('#jobs').scrollIntoView({block: 'start'});
});
mountIcons();
if (document.modelContext?.registerTool) {
  const lifecycle = new AbortController();
  window.addEventListener('pagehide', () => lifecycle.abort(), {once: true});
  try {
    Promise.resolve(document.modelContext.registerTool({
      name: 'filter_cluster_dashboard', title: 'Filter cluster dashboard',
      description: 'Filter Slurm jobs by exact user, assigned server (or explicitly requested server for pending jobs), status, or search term. Filters combine; empty user/server clears that filter.',
      inputSchema: {type: 'object', properties: {
        jobState: {type: 'string', enum: ['all', 'RUNNING', 'PENDING']},
        search: {type: 'string', maxLength: 100},
        user: {type: 'string', maxLength: 128, description: 'Exact username, or an empty string for all users.'},
        server: {type: 'string', maxLength: 128, description: 'Node ID (devbox, server2, ubuntu, server4) matches assigned nodes or explicitly requested nodes for pending jobs. @unassigned includes all pending/unassigned jobs; an empty string includes all servers.'}
      }, additionalProperties: false},
      annotations: {readOnlyHint: false, untrustedContentHint: false},
      execute(input) {
        if (!input || typeof input !== 'object' || Array.isArray(input)
          || Object.keys(input).some(key => !['jobState', 'search', 'user', 'server'].includes(key))
          || (input.jobState !== undefined && !['all', 'RUNNING', 'PENDING'].includes(input.jobState))
          || (input.search !== undefined && (typeof input.search !== 'string' || input.search.length > 100))
          || (input.user !== undefined && (typeof input.user !== 'string' || input.user.length > 128))
          || (input.server !== undefined && (typeof input.server !== 'string' || input.server.length > 128
            || !['', '@unassigned', state.server, ...jobFilterServers()].includes(input.server)))) throw new Error('Unsupported filter.');
        Object.assign(state, input); resetJobPage();
        $('#job-search').value = state.search;
        const rows = renderJobs();
        return {isSample: typeof liveState === 'undefined' || liveState.mode === 'demo', filters: {...state}, metrics: getMetrics(), visibleJobIds: rows.map(job => job.id)};
      }
    }, {signal: lifecycle.signal})).catch(() => {});
  } catch {}
}
