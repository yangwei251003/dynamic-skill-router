import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {createHostLeaseAdapter} from '../src/host-lease-v5.mjs';
import {routeTaskV5} from '../src/advisor-v5.mjs';

const exec=promisify(execFile);
const installedSwitch=process.env.ROUTER_TEST_ON_DEMAND_SWITCH;
const real={skip:!(process.platform==='win32' && installedSwitch && path.isAbsolute(installedSwitch))};
const baseline='setting = "preserve"\n[plugins."design-kit"]\nenabled = false\n[apps."app-example"]\nenabled = true\n[mcp_servers.extra]\nenabled = false\n';
const target={id:'example',name:'Example',purpose:'design files',resources:[['plugins','design-kit'],['apps','app-example']]};
const defaultTool='mcp__example__draw';
const adapterUrl=new URL('../src/host-lease-v5.mjs',import.meta.url).href;

async function fixture(t) {
  const base=path.resolve(tmpdir());
  const root=await mkdtemp(path.join(base,'router-v5-lease-'));
  t.after(async()=>{
    if (path.dirname(root)!==base || !path.basename(root).startsWith('router-v5-lease-')) throw Error('Unexpected temporary directory');
    await rm(root,{recursive:true,force:true});
  });
  const options={configPath:path.join(root,'config.toml'),statePath:path.join(root,'leases.json'),
    targetsPath:path.join(root,'targets.json'),scriptPath:installedSwitch||path.join(root,'absent.py'),
    python:process.env.ROUTER_TEST_PYTHON||'python'};
  await writeFile(options.configPath,baseline);
  const overlap={...target,id:'shares-resource',resources:target.resources.slice(0,1)};
  const independent={...target,id:'independent',resources:[['mcp_servers','extra']]};
  await writeFile(options.targetsPath,JSON.stringify({targets:[target,overlap,independent]}));
  return {options,root,adapter:createHostLeaseAdapter(options),read:()=>readFile(options.configPath,'utf8')};
}

function request(owner='route-a',extras={}) {
  const target=extras.target||'example';
  return {owner,card:{id:target,owner,state:'catalog-only',action:'verify-need-and-availability-before-host-lease'},
    expectedTool:defaultTool,authorize:()=>true,verifyVisible:()=>({name:defaultTool,available:true}),
    run:()=>42,...extras};
}
const code=c=>error=>error?.code===c;

test('routing cards cannot grant activation and locations must be explicit',async t=>{
  assert.throws(()=>createHostLeaseAdapter({}),code('trusted-absolute-paths-required'));
  const {adapter,read}=await fixture(t);
  await assert.rejects(adapter.withLease(request('route-a',{authorize:()=>false})),code('host-scope-not-confirmed'));
  await assert.rejects(adapter.withLease({...request(),owner:'route-b'}),code('invalid-host-lease-card'));
  assert.deepEqual(await adapter.pending('route-a'),[]);
  assert.equal(await read(),baseline);
});

test('only an owned interrupted lease with a terminated operation is recoverable',async t=>{
  const {adapter,options,read}=await fixture(t);
  const leaseId='1'.repeat(32);
  const lease={target:'example',owner:'route-a',config:path.resolve(options.configPath),status:'prepared',resources:target.resources,changed:target.resources.slice(0,1)};
  await writeFile(options.statePath,JSON.stringify({version:1,leases:{[leaseId]:lease}}));
  assert.deepEqual(await adapter.pending('route-b'),[]);
  assert.deepEqual(await adapter.pending('route-a'),[{leaseId,target:'example',owner:'route-a',status:'prepared'}]);
  await assert.rejects(adapter.recover({owner:'route-b',leaseId,confirmOwnerEnded:()=>true}),code('lease-owner-or-config-mismatch'));
  await assert.rejects(adapter.recover({owner:'route-a',leaseId,confirmOwnerEnded:()=>false}),code('owner-still-active-or-unknown'));
  assert.equal(await read(),baseline);
});

test('real switch preserves original flags and checks exact visible handle before business work',real,async t=>{
  const {adapter,options,root,read}=await fixture(t);
  const output=path.join(root,'drawing.txt');
  const cfgSeen=[];
  const routed=routeTaskV5('请用 Example 生成版式文件。',{host:'codex',index:{skills:[]},runtimeTools:[],onDemandFile:options.targetsPath});
  const card=routed.onDemand.find(item=>item.id===target.id);
  assert.equal(await read(),baseline);
  const result=await adapter.withLease(request(routed.routeId,{
    card,
    verifyVisible:async()=>{cfgSeen.push(await read());return {name:defaultTool,available:true};},
    run:async({tool})=>{assert.equal(tool.name,defaultTool);await writeFile(output,'rendered fixture');return 'done';},
  }));
  assert.equal(result.value,'done');
  assert.equal(result.cleanup.restorationVerified,true);
  assert.match(cfgSeen[0],/\[plugins."design-kit"\]\nenabled = true/u);
  assert.equal(await readFile(output,'utf8'),'rendered fixture');
  assert.equal(await read(),baseline);
  assert.deepEqual(await adapter.pending(routed.routeId),[]);
  for (const handle of [null,{name:'wrong',available:true},{name:defaultTool,available:false}]) {
    await assert.rejects(adapter.withLease(request('route-b',{verifyVisible:()=>handle,run:()=>assert.fail()})),code('expected-tool-not-visible'));
    assert.equal(await read(),baseline);
  }
  await adapter.withLease(request('route-c',{run:async()=>writeFile(options.configPath,(await read()).replace('preserve','concurrent-edit'))}));
  assert.equal(await read(),baseline.replace('preserve','concurrent-edit'));
});

test('real switch rejects overlapping invocations and keeps independent work intact',real,async t=>{
  const {adapter,read}=await fixture(t);
  await adapter.withLease(request('route-a',{run:async()=>{
    await assert.rejects(adapter.withLease(request('route-a')),code('lease-already-held-by-owner'));
    await assert.rejects(adapter.withLease(request('route-b',{target:'shares-resource'})),code('switch-acquire-failed'));
    await adapter.withLease(request('route-c',{target:'independent',run:async()=>{
      assert.match(await read(),/\[mcp_servers.extra\]\nenabled = true/u);
      assert.equal((await adapter.pending('route-a')).length,1);
    }}));
    assert.match(await read(),/\[plugins."design-kit"\]\nenabled = true/u);
    assert.match(await read(),/\[mcp_servers.extra\]\nenabled = false/u);
  }}));
  assert.equal(await read(),baseline);
});

test('real switch cleans up after work failure or cooperative cancellation',real,async t=>{
  const {adapter,read}=await fixture(t);
  const err=new Error('fixture rejected its input');
  await assert.rejects(adapter.withLease(request('route-a',{run:()=>{throw err;}})),e=>e===err);
  assert.deepEqual(await adapter.pending('route-a'),[]);
  const controller=new AbortController();
  await assert.rejects(adapter.withLease(request('route-b',{signal:controller.signal,verifyVisible:()=>{
    controller.abort(err);return {name:defaultTool,available:true};
  },run:()=>assert.fail()})),e=>e===err);
  assert.equal(await read(),baseline);
});

test('real switch preserves both failures, keeps the durable token, and supports repair and recovery',real,async t=>{
  const {adapter,options,read}=await fixture(t);
  let active,original;
  await assert.rejects(adapter.withLease(request('route-a',{run:async()=>{
    active=await read();
    await writeFile(options.configPath,active.replace('enabled = true','renamed = true'));
    original=new Error('business-failed');
    throw original;
  }})),e=>e.code==='work-and-cleanup-failed' && e.errors[0]===original && e.errors[1].code==='release-pending');
  const [lease]=await adapter.pending('route-a');
  assert.equal(lease.status,'active');
  await writeFile(options.configPath,active);
  const recovered=await adapter.recover({...lease,confirmOwnerEnded:()=>true});
  assert.equal(recovered.restorationVerified,true);
  assert.deepEqual(await adapter.pending('route-a'),[]);
  assert.equal(await read(),baseline);
});

test('real switch allows only one of two simultaneous same-resource launches',real,async t=>{
  const {adapter,read}=await fixture(t);
  let unblock;
  const waiting=new Promise(resolve=>{unblock=resolve;});
  const deadline=setTimeout(unblock,5000);
  try {
    const jobs=['a','b'].map(owner=>adapter.withLease(request(owner,{run:()=>waiting}))
      .catch(error=>{unblock();throw error;}));
    const results=await Promise.allSettled(jobs);
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
    assert.equal(results.find(r=>r.status==='rejected').reason.code,'switch-acquire-failed');
    assert.equal(await read(),baseline);
  } finally {clearTimeout(deadline);}
});

test('real switch restores two disjoint leases released together',real,async t=>{
  const {adapter,read}=await fixture(t);
  let ready,proceed,other;
  const active=new Promise(r=>{ready=r;});
  const done=new Promise(r=>{proceed=r;});
  await adapter.withLease(request('route-a',{run:async()=>{
    other=adapter.withLease(request('route-b',{target:'independent',run:async()=>{ready();await done;}}));
    await Promise.race([active,other]);
    proceed();
  }}));
  await other;
  assert.equal(await read(),baseline);
  assert.deepEqual(await adapter.pending('route-a'),[]);
  assert.deepEqual(await adapter.pending('route-b'),[]);
});

test('real switch recovers both prepare-before-write and prepare-after-write states',real,async t=>{
  const {adapter,options,read}=await fixture(t);
  const leaseId='a'.repeat(32),owner='interrupted';
  const lease={target:'example',owner,config:path.resolve(options.configPath),status:'prepared',resources:target.resources,changed:target.resources.slice(0,1)};
  for (const enabled of [false,true]) {
    await writeFile(options.configPath,enabled?baseline.replace('enabled = false','enabled = true'):baseline);
    await writeFile(options.statePath,JSON.stringify({version:1,leases:{[leaseId]:lease}}));
    assert.equal((await adapter.recover({owner,leaseId,confirmOwnerEnded:()=>true})).restorationVerified,true);
    assert.equal(await read(),baseline);
    assert.deepEqual(await adapter.pending(owner),[]);
  }
});

test('real switch journal survives immediate child-process exit and permits verified cleanup',real,async t=>{
  const {options,adapter,read}=await fixture(t);
  const script='const {createHostLeaseAdapter}=await import(process.argv[1]);'+
    'const adapter=createHostLeaseAdapter(JSON.parse(process.argv[2]));'+
    'const card={id:"example",owner:"crashed",state:"catalog-only",action:"verify-need-and-availability-before-host-lease"};'+
    'await adapter.withLease({card,owner:"crashed",expectedTool:"fixture",authorize:()=>true,'+
    'verifyVisible:()=>({name:"fixture",available:true}),run:()=>process.exit(37)});';
  await assert.rejects(exec(process.execPath,['--input-type=module','-e',script,adapterUrl,JSON.stringify(options)],{windowsHide:true}),e=>e.code===37);
  const [lease]=await adapter.pending('crashed');
  assert.equal(lease.status,'active');
  assert.match(await read(),/\[plugins."design-kit"\]\nenabled = true/u);
  assert.equal((await adapter.recover({...lease,confirmOwnerEnded:()=>true})).restorationVerified,true);
  assert.equal(await read(),baseline);
  assert.deepEqual(await adapter.pending('crashed'),[]);
});
