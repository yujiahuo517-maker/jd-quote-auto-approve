import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const globalNodeModules = execFileSync(npmCommand, ['root', '-g'], {encoding:'utf8', windowsHide:true, shell:process.platform === 'win32'}).trim();
const { Page } = await import(pathToFileURL(path.join(globalNodeModules, '@jd', 'webcli', 'dist', 'src', 'browser', 'page.js')).href);
const PAGE_URL = 'https://jx-zy-selectioncms-pro.local-pf.jd.com/approval/v2';
const OWNER = String(process.env.QUOTE_OWNER_ERP || '').trim().toLowerCase();
if(!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(OWNER))throw new Error('请通过 QUOTE_OWNER_ERP 或 run.ps1 -OwnerErp 指定本人 ERP');
const DRY_RUN = process.env.QUOTE_DRY_RUN === '1';
const POLL_SECONDS = 10;
const REJECT_REASON = '当前竞价价格过高，大于当前供货价';
const port = Number(process.env.QUOTE_DASHBOARD_PORT || 17841);
const page = new Page('quote-adopt-engine');
const iso = () => new Date().toISOString();
const safeError = e => String(e?.message || e).replace(/(?:cookie|token|thor|pin)=\S+/gi, '$1=[redacted]').slice(0, 500);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function readJson(file, fallback) {try{return JSON.parse(fs.readFileSync(path.join(ROOT,file),'utf8'))}catch{return fallback}}
const outcomes = new Map(Object.entries(readJson('outcomes.json', {})));
const state = {
  running:true, owner:OWNER, dryRun:DRY_RUN, phase:'starting', connected:false, canaryVerified:!![...outcomes.values()].find(x=>x.status==='approved'),
  totalPending:null, ownedPending:0, eligible:0, approvable:0, rejectable:0, otherApprover:0, otherPrey:0, notLower:0, invalid:0,
  approved:0, rejected:0, failed:0, savedYuanMicros:'0', lastPollAt:null, nextPollAt:null, lastEvent:'正在连接独立审批会话…', lastError:null,
  startedAt:iso(), records:[], events:[], processingNodeId:null,
};
function recount() {
  const values = [...outcomes.values()];
  state.approved = values.filter(x=>x.status==='approved').length;
  state.rejected = values.filter(x=>x.status==='rejected').length;
  state.failed = values.filter(x=>x.status==='review').length;
  state.savedYuanMicros = values.filter(x=>x.status==='approved').reduce((sum,x)=>sum+BigInt(x.savedYuanMicros||'0'),0n).toString();
  state.canaryVerified ||= state.approved>0;
}
recount();
function save() {
  try {fs.writeFileSync(path.join(ROOT,'state.json'),JSON.stringify(state,null,2));}
  catch(e) {console.error('State write warning: '+safeError(e));}
}
function persistOutcome(nodeId, value) {
  outcomes.set(nodeId,{...value, updatedAt:iso()});
  try {fs.writeFileSync(path.join(ROOT,'outcomes.json'),JSON.stringify(Object.fromEntries(outcomes),null,2));}
  catch(e) {console.error('Outcome write warning: '+safeError(e));}
  recount();save();
}
function event(type,text,record=null,extra={}) {
  const entry={time:iso(),type,text,record,...extra};
  state.events.unshift(entry);state.events=state.events.slice(0,300);state.lastEvent=text;
  try {fs.appendFileSync(path.join(ROOT,'events.ndjson'),JSON.stringify(entry)+'\n');}catch{}
  console.log(JSON.stringify({time:entry.time,type,text,nodeId:record?.nodeId}));save();
}
function price(v) {
  const s=String(v??'').trim();
  if(!/^\d+(?:\.\d{1,6})?$/.test(s))return null;
  const [i,f='']=s.split('.');
  return {raw:s,micros:BigInt(i)*1000000n+BigInt((f+'000000').slice(0,6))};
}
function divPrice(v) {
  const sign=v<0n?'-':'';if(v<0n)v=-v;
  return sign+(Number(v)/1000000).toFixed(6).replace(/0+$/,'').replace(/\.$/,'');
}
function prepare(raw) {
  if(!raw||raw.approvalType!==10||String(raw.nodeStatus)!=='1')throw new Error('不是有效的报价待审批');
  const ext=JSON.parse(raw.extInfoJson);
  const current=price(ext.supplyPrice),min=price(ext.minAdoptPrice),max=price(ext.maxAdoptPrice);
  if(!current||!min||!max||min.micros>max.micros||max.micros<=0n)throw new Error('价格字段缺失或格式异常');
  const lower=current.micros<min.micros;
  const higher=current.micros>min.micros;
  const otherPrey=String(raw.preyId||'').toLowerCase()!==OWNER;
  return {nodeId:raw.nodeId,lineId:raw.lineId,spuId:String(raw.spuId||''),sellerSkuId:String(raw.sellerSkuId||''),
    spuName:raw.spuName||raw.sellerSkuName||'',sellerSkuName:raw.sellerSkuName||'',venderId:String(raw.venderId||''),venderName:raw.venderName||'',
    preyId:raw.preyId||'',nodeUser:raw.nodeUser||'',nodeStatus:raw.nodeStatus,approvalType:raw.approvalType,version:raw.version??raw.taskVersion??null,lineBeginTime:raw.lineBeginTime||'',
    supplyPrice:current.raw,minAdoptPrice:min.raw,maxAdoptPrice:max.raw,
    eligible:false,action:otherPrey?null:lower?'approve':higher?'reject':null,
    skipReason:otherPrey?'其他猎物 ERP':current.micros===min.micros?'价格相同':null,status:'待处理',
    saving:lower?divPrice(min.micros-current.micros):'0',
  };
}
const authPage = new Page('quote-adopt');
const HTTP_BASE = 'https://sff.jd.com/api?v=1.0&appId=EBR9B69SVC6DDR2KI2OV&g_ty=h5&g_tk=&appCode=msc588d6d5&api=';
async function httpApi(operation, params) {
  // Credentials stay in memory only; they are never written to state, logs or the dashboard.
  const cookies = await authPage.getCookies({url:'https://sff.jd.com/api'});
  if (!cookies.length) throw new Error('浏览器登录态不可用，请在审批中心重新登录');
  const response = await fetch(HTTP_BASE + 'dsm.jx.zy.selectioncms.api.' + operation, {
    method:'POST',
    headers:{'content-type':'application/json','dsm-platform':'erp','referer':PAGE_URL,'cookie':cookies.map(c=>c.name+'='+c.value).join('; ')},
    body:JSON.stringify({param:params}), signal:AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error('审批服务 HTTP '+response.status);
  const result = await response.json();
  if (result.code !== 200) throw new Error(result.msg || result.message || '审批服务返回异常代码 '+result.code);
  state.connected=true; state.lastError=null;
  return {data:result.data, message:result.msg};
}
async function readApi(method,...args) {
  const operations={dJ:'getSpuApprovalList',dK:'getSpuApprovalDetail'};
  if(!operations[method])throw new Error('不支持的只读请求 '+method);
  return (await httpApi(operations[method],args[0])).data;
}
async function listPending() {
  const first=await readApi('dJ',{approvalEnum:'0',pageIndex:1,pageSize:500,approvalType:10,client:0});
  if(!Array.isArray(first?.approvalList))throw new Error('报价待办列表响应异常');
  const raw=[...first.approvalList],total=Number(first.total||raw.length);
  for(let p=2;raw.length<total&&p<=Math.ceil(total/500)+1;p++){
    const next=await readApi('dJ',{approvalEnum:'0',pageIndex:p,pageSize:500,approvalType:10,client:0});
    if(!Array.isArray(next?.approvalList))throw new Error('第 '+p+' 页列表异常');
    raw.push(...next.approvalList);if(!next.approvalList.length)break;
  }
  return {raw,total};
}
const seen=new Map();
function snapshot(data) {
  if(!data)return;
  const records=[];let otherApprover=0,otherPrey=0,notLower=0,invalid=0,eligible=0,approvable=0,rejectable=0,ownedPending=0;
  for(const raw of data.raw){
    if(String(raw.preyId).toLowerCase()===OWNER)ownedPending++;
    if(String(raw.nodeUser).toLowerCase()!==OWNER)otherApprover++;
    let r;
    try {r=prepare(raw);if(!r.nodeId||!r.lineId||!r.spuId)throw new Error('审批标识不完整');}
    catch(e){invalid++;continue;}
    if(r.skipReason==='其他猎物 ERP')otherPrey++;
    else if(r.skipReason)notLower++;
    else if(!outcomes.has(r.nodeId)&&r.action){r.eligible=true;eligible++;if(r.action==='reject')rejectable++;else approvable++;}
    const outcome=outcomes.get(r.nodeId);
    if(outcome){r.status=outcome.status==='approved'?'已确认通过':outcome.status==='rejected'?'已确认驳回':'需人工核查';r.skipReason=r.status;}
    const signature=[r.supplyPrice,r.minAdoptPrice,r.maxAdoptPrice,r.preyId,r.nodeUser,outcome?.status].join('|');
    if(seen.get(r.nodeId)!==signature){
      if(seen.has(r.nodeId))event('changed','审批信息变化，已重新校验',r,{reason:r.skipReason});
      else if(r.skipReason==='其他猎物 ERP'||r.skipReason==='价格相同')event('skipped',r.skipReason+'，不自动处理',r);
      seen.set(r.nodeId,signature);
    }
    if(r.nodeId===state.processingNodeId)r.status='提交并复检中';
    records.push(r);
  }
  Object.assign(state,{totalPending:data.total,ownedPending,otherApprover,otherPrey,notLower,invalid,eligible,approvable,rejectable,records,lastPollAt:iso(),lastError:null});save();
}
async function getApprovalDetail(record) {
  const d=await readApi('dK',{nodeId:record.nodeId,lineId:record.lineId,spuId:record.spuId,client:0});
  const node=d?.approvalNode;
  if(!node||node.nodeId!==record.nodeId||node.lineId!==record.lineId||String(node.spuId)!==String(record.spuId)||node.approvalType!==10)throw new Error('审批详情与待办标识不一致');
  return node;
}
async function getApprovedDetail(record) {
  const node=await getApprovalDetail(record);
  if(String(node.nodeStatus)==='2'&&String(node.confirmUser).toLowerCase()===OWNER)return node;
  return null;
}
async function verifyApproved(record) {
  for(let attempt=0;attempt<4;attempt++){
    if(attempt)await sleep(700);
    try {
      const d=await readApi('dJ',{approvalEnum:'1',pageIndex:1,pageSize:500,approvalType:10,client:0});
      const completed=d.approvalList?.find(x=>x.nodeId===record.nodeId&&String(x.nodeStatus)==='2'&&String(x.confirmUser).toLowerCase()===OWNER);
      if(completed)return completed;
      const detail=await getApprovedDetail(record);
      if(detail)return detail;
    }catch(e){state.lastError=safeError(e);}
  }
  return null;
}
async function getRejectedDetail(record) {
  const node=await getApprovalDetail(record);
  if(String(node.nodeStatus)==='3'&&String(node.confirmUser).toLowerCase()===OWNER&&String(node.reason||'')===REJECT_REASON)return node;
  return null;
}
async function verifyRejected(record) {
  for(let attempt=0;attempt<4;attempt++){
    if(attempt)await sleep(700);
    try {
      const d=await readApi('dJ',{approvalEnum:'1',pageIndex:1,pageSize:500,approvalType:10,client:0});
      const completed=d.approvalList?.find(x=>x.nodeId===record.nodeId&&String(x.nodeStatus)==='3'&&String(x.confirmUser).toLowerCase()===OWNER&&String(x.reason||'')===REJECT_REASON);
      if(completed)return completed;
      const detail=await getRejectedDetail(record);
      if(detail)return detail;
    }catch(e){state.lastError=safeError(e);}
  }
  return null;
}
async function reconcileOutcomes() {
  for(const [nodeId,outcome] of outcomes){
    if(outcome.status!=='review')continue;
    try {
      const node=await getApprovalDetail(outcome.record);
      const completed=await getApprovedDetail(outcome.record);
      if(completed){
        persistOutcome(nodeId,{status:'approved',savedYuanMicros:price(outcome.record.saving).micros.toString(),record:outcome.record,confirmedAt:completed.confirmEndTime,confirmUser:completed.confirmUser});
        event('recovered','平台详情确认本级已通过，修正看板记录（未重复提交）',outcome.record);
      } else if(String(node.nodeStatus)==='3'&&String(node.confirmUser).toLowerCase()===OWNER&&String(node.reason||'')===REJECT_REASON){
        persistOutcome(nodeId,{status:'rejected',record:outcome.record,reason:REJECT_REASON,confirmedAt:node.confirmEndTime,confirmUser:node.confirmUser});
        event('recovered','平台详情确认本级已驳回，修正看板记录（未重复提交）',outcome.record);
      }
    }catch(e){state.lastError=safeError(e);}
    await sleep(80);
  }
}
async function reject(record) {
  const latest=await listPending();
  let fresh;
  try{fresh=prepare(latest.raw.find(x=>x.nodeId===record.nodeId));}catch{return;}
  if(fresh.nodeId!==record.nodeId||fresh.lineId!==record.lineId||fresh.spuId!==record.spuId||fresh.supplyPrice!==record.supplyPrice||fresh.minAdoptPrice!==record.minAdoptPrice||fresh.maxAdoptPrice!==record.maxAdoptPrice||fresh.preyId.toLowerCase()!==OWNER||fresh.action!=='reject'||fresh.skipReason||fresh.version!==record.version)return;
  const payload={nodeId:record.nodeId,lineId:record.lineId,spuId:record.spuId,reason:REJECT_REASON,client:0};
  if(record.version!==null)payload.taskVersion=record.version;
  state.phase='rejecting';state.processingNodeId=record.nodeId;event('rejecting','提交审批驳回：'+REJECT_REASON,record,payload);
  let error=null;
  try {await httpApi('rejectApproval',payload);}catch(e){error=safeError(e);}
  await sleep(700);
  state.phase='scanning';
  const completed=await verifyRejected(record);
  if(completed){
    persistOutcome(record.nodeId,{status:'rejected',record,reason:REJECT_REASON,confirmedAt:completed.confirmEndTime,confirmUser:completed.confirmUser});
    event('rejected','审批驳回并核验成功',record);return;
  }
  persistOutcome(record.nodeId,{status:'review',action:'reject',reason:REJECT_REASON,record,error:error||'未核验到驳回记录'});
  event('failed','未核验到驳回记录，待人工核查，不再自动重提',record,error?{error}:{});
}
async function approve(record) {
  const latest=await listPending();
  let fresh;
  try{fresh=prepare(latest.raw.find(x=>x.nodeId===record.nodeId));}catch{return;}
  if(fresh.nodeId!==record.nodeId||fresh.supplyPrice!==record.supplyPrice||fresh.minAdoptPrice!==record.minAdoptPrice||fresh.maxAdoptPrice!==record.maxAdoptPrice||fresh.preyId.toLowerCase()!==OWNER||fresh.action!=='approve'||fresh.skipReason)return;
  const payload={nodeId:record.nodeId,lineId:record.lineId,spuId:record.spuId,client:0};
  if(record.version!==null)payload.taskVersion=record.version;
  state.phase='approving';state.processingNodeId=record.nodeId;event('submitting','提交审批通过',record,payload);
  let error=null;
  try {await httpApi('confirmApproval',payload);}catch(e){error=safeError(e);}
  await sleep(700);
  state.phase='scanning';
  const completed=await verifyApproved(record);
  if(completed){
    persistOutcome(record.nodeId,{status:'approved',savedYuanMicros:price(record.saving).micros.toString(),record,confirmedAt:completed.confirmEndTime,confirmUser:completed.confirmUser});
    event('approved','审批通过并核验成功',record);return;
  }
  persistOutcome(record.nodeId,{status:'review',record,error:error||'未核验到通过记录'});
  event('failed','未核验到通过记录，待人工核查，不再自动重提',record,error?{error}:{});
}
let active=false,timer;
async function tick() {
  if(active||!state.running)return;
  active=true;
  try {
    let count=0;
    while(state.running&&count<40){
      snapshot(await listPending());count++;
      const target=state.records.find(x=>x.eligible);
      if(!target||DRY_RUN)break;
      state.phase='starting';await (target.action==='reject'?reject(target):approve(target));state.processingNodeId=null;
      if(count===1||count%10===0)event('scan','已连续核验 '+count+' 条，累计通过 '+state.approved+' 条，累计驳回 '+state.rejected+' 条');
    }
    state.phase=state.running?'monitoring':'paused';state.lastError=null;
    event('scan','待办已刷新：'+state.totalPending+' 条，当前待自动采纳 '+state.approvable+' 条，待自动驳回 '+state.rejectable+' 条，累计通过 '+state.approved+' 条，累计驳回 '+state.rejected+' 条');
  }catch(e){state.phase='error';state.lastError=safeError(e);event('error','本轮暂停，下一轮自动重试读取：'+state.lastError);}
  finally{state.processingNodeId=null;state.nextPollAt=state.running?new Date(Date.now()+POLL_SECONDS*1000).toISOString():null;save();active=false;}
}
function schedule(){clearTimeout(timer);timer=setTimeout(async()=>{await tick();schedule();},POLL_SECONDS*1000);}
const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://127.0.0.1');
  res.setHeader('Content-Type',url.pathname==='/'?'text/html; charset=utf-8':'application/json; charset=utf-8');res.setHeader('Cache-Control','no-store');
  try {
    if(req.method==='GET'&&url.pathname==='/'){res.end(fs.readFileSync(path.join(ROOT,'dashboard.html')));return;}
    if(req.method==='GET'&&url.pathname==='/api/state'){res.end(JSON.stringify({...state,savedYuan:divPrice(BigInt(state.savedYuanMicros)),pollSeconds:POLL_SECONDS}));return;}
    if(req.method==='POST'&&url.pathname==='/api/control'){
      let body='';for await(const chunk of req)body+=chunk;
      const command=JSON.parse(body||'{}').command;
      if(command==='pause'){state.running=false;state.phase='paused';clearTimeout(timer);event('control','已暂停自动审批，保留当前快照');}
      else if(command==='resume'&&!state.running){state.running=true;state.phase='monitoring';event('control','已恢复自动审批');tick();schedule();}
      else if(command==='refresh'&&state.running)tick();
      save();res.end(JSON.stringify({ok:true,running:state.running}));return;
    }
    res.statusCode=404;res.end('{"error":"not found"}');
  }catch(e){res.statusCode=500;res.end(JSON.stringify({error:safeError(e)}));}
});
server.on('error',e=>{console.error(safeError(e));process.exit(1);});
server.listen(port,'127.0.0.1',async()=>{
  const url='http://127.0.0.1:'+server.address().port;
  fs.writeFileSync(path.join(ROOT,'connection.json'),JSON.stringify({url,pid:process.pid,startedAt:iso()},null,2));
  event('started','实时看板已启动：'+url+(DRY_RUN?'（观察模式，不提交审批）':''));state.phase='reconciling';save();await reconcileOutcomes();state.lastError=null;schedule();await tick();
});

