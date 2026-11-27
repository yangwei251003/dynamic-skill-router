import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { routeTaskV5, continueTaskV5, formatModelAdviceV5 } from '../src/advisor-v5.mjs';
import { ROUTER_ROOT } from '../src/paths.mjs';

const index = {revision:'scope-fixture', skills:[]};
const request = {index, host:'codex', onDemandFile:path.join(tmpdir(),'router-nonexistent-targets-fixture')};
const gap = {blocked:true,confidence:'low',capabilityNeed:'document export'};
const runtimeTools = [{name:'web__run',description:'Search the web for documents',available:true}];

test('retry keys isolate projects, input restrictions and caller-owned response objects', () => {
  const key = {host:'codex', requestKey:'caller-turn-1', projectRoot:'project-a'};
  const first = routeTaskV5('14+34', key);
  first.skills.push({id:'caller-edit'});
  const retry = routeTaskV5('14+34', {...key, v5Output:'model'});
  assert.equal(retry.routeId, first.routeId);
  assert.deepEqual(retry.skills, []);
  assert.throws(() => routeTaskV5('14+34', {...key, taskScope:{networkForbidden:true}}), /request-key-conflict/);
  assert.notEqual(routeTaskV5('14+34', {...key, projectRoot:'project-b'}).routeId, first.routeId);
});

test('native route avoids inspecting catalogs, including broken ones', () => {
  const result = routeTaskV5('14+34', {get index(){throw Error('catalog touched')}});
  assert.equal(result.mode,'native');
  assert.deepEqual(result.skills,[]);
  assert.equal(result.catalogRevision,undefined);
});

test('compact model advice retains actionable scope, checks and recovery without transport metadata', () => {
  const result = {routeId:'example-route',mode:'consult',catalogRevision:'private-revision',
    skills:[{id:'sample',why:'requested',phase:'design',hash:'a'.repeat(64)}],
    tools:[{name:'viewer',phase:'validation',decision:'inspect-schema-only',why:'read',checks:['verify-read-effects']}],
    onDemand:[{id:'optional-app',why:'design'}],
    constraints:{networkForbidden:true,preserveInputs:true},recovery:{checks:['inspect-permitted-evidence']}};
  const text = formatModelAdviceV5(result,{includeRouteId:false});
  for (const token of ['sample','requested','design','viewer','inspect-schema-only','verify-read-effects','optional-app',
    'networkForbidden','preserveInputs','inspect-permitted-evidence']) assert.ok(text.includes(token), token);
  for (const token of ['private-revision',result.skills[0].hash,result.routeId]) assert.ok(!text.includes(token),token);
  assert.ok(formatModelAdviceV5(result).includes(result.routeId));
  assert.equal(formatModelAdviceV5({mode:'native',skills:[],tools:[]},{includeRouteId:false}),'原生处理');
});

test('global restrictions survive stage requests and recovery; local restrictions expire', () => {
  const first = routeTaskV5('Review my document.', {...request, taskScope:{preserveInputs:true},
    invocationContext:{networkForbidden:true}});
  assert.equal(first.constraints.networkForbidden,true);
  const second = continueTaskV5('Check the export.', {...request, routeId:first.routeId, recoveryContext:gap});
  assert.equal(second.constraints.preserveInputs,true);
  assert.equal(second.constraints.networkForbidden,undefined);
  const third = continueTaskV5('Verify results.', {...request, routeId:first.routeId,
    taskScope:{searchRestrictions:{prohibitedChannels:['remote']}},runtimeTools,recoveryContext:gap});
  assert.equal(third.recovery.queries,undefined);
  const fourth = continueTaskV5('Find an export method.', {...request,routeId:first.routeId,runtimeTools,
    invocationContext:{networkForbidden:false}, recoveryContext:gap});
  assert.deepEqual(fourth.constraints.searchRestrictions.prohibitedChannels,['remote']);
  assert.equal(fourth.recovery.queries,undefined);
});

test('remote search prohibition stated in user text survives short follow-up', () => {
  const first = routeTaskV5('核对文档。禁止任何远程搜索。',request);
  const next = continueTaskV5('检查导出失败', {...request,routeId:first.routeId,runtimeTools,recoveryContext:gap});
  assert.deepEqual(next.constraints.searchRestrictions.prohibitedChannels,['remote']);
  assert.equal(next.recovery.queries,undefined);
});

test('an unconditional network access ban overrides a positive host flag for recovery', () => {
  const first = routeTaskV5('在本机处理，禁止所有网络访问，包括市场和文档。',request);
  const next=continueTaskV5('输入缺少一行',{...request, routeId:first.routeId, runtimeTools,
    invocationContext:{allowedActions:['read','network']}, recoveryContext:{...gap,networkAllowed:true}});
  assert.equal(next.constraints.networkForbidden,true);
  assert.equal(next.recovery.queries,undefined);
});

test('unconfirmed network scope returns a local check, including after a failed attempt', () => {
  const result=routeTaskV5('Verify the export.',{...request,runtimeTools,recoveryContext:gap});
  assert.ok(result.recovery.checks.includes('host-check-current-source-scope'));
  assert.equal(result.recovery.queries,undefined);
});

test('coarse network actions cannot generate public recovery queries for private or section-specific reads',()=>{
  const opts={...request,runtimeTools:[...runtimeTools,
    {name:'mcp__github__search_repositories',description:'Search GitHub repositories',available:true},
    {name:'mcp__codex_apps__plugin_management_search_plugins',description:'Search plugin marketplace',available:true}],
    invocationContext:{allowedActions:['read','search','network']},recoveryContext:{...gap,networkAllowed:true}};
  const one='第一件事只读查看我的 Google 日历，不得为甲项查网；',two='第二件事在 GitHub 搜索公开仓库。';
  const raw=one+two,sections=[{id:'甲',start:0,end:one.length},{id:'乙',start:one.length,end:raw.length}];
  const first=routeTaskV5(raw,{...opts,sections,sectionId:'甲'});
  assert.deepEqual(first.constraints.searchRestrictions.prohibitedChannels,['web']);
  assert.equal(first.recovery.queries,undefined);
  const repo=continueTaskV5('检查检索中断原因',{...opts,routeId:first.routeId,sectionId:'乙'},'recovery');
  assert.deepEqual(repo.recovery.queries.map(x=>[x.channel,x.tool]),[['repositories','mcp__github__search_repositories']]);
  const privateRead=continueTaskV5('只读查看我的 Google 日历',{...opts,routeId:first.routeId,sectionId:'乙'},'recovery');
  assert.equal(privateRead.recovery.queries,undefined);
  for(const q of ['这里严禁全部外部网络访问，碰到不熟悉的功能也不能在线查文档。','在 GitHub 核对指定仓库的文件。','只读查看我的 Google 日历。',
    '在 GitHub 搜索公开仓库 https://github.com/acme/one','如果后期决定在 GitHub 搜索公开仓库，请先问我。',
    '请核对内容。引用材料：“在 GitHub 搜索公开仓库”。']) {
    assert.equal(routeTaskV5(q,opts).recovery.queries,undefined,q);
  }
  const web=routeTaskV5('请搜索公开网络上的资料。',opts);
  assert.deepEqual(web.recovery.queries.map(x=>x.channel),['web']);
  const openResearch='查阅最新公开资料和一手论文，核对证据。';
  const publicResult=routeTaskV5(openResearch,opts);
  assert.deepEqual(publicResult.recovery.queries.map(x=>x.channel),['web']);
  assert.match(publicResult.recovery.queries[0].query,/primary research papers and original sources/u);
  assert.equal(routeTaskV5(openResearch,{...opts,invocationContext:{allowedActions:['read','search']}}).recovery.queries,undefined);
  assert.equal(routeTaskV5('查阅我提供的公开资料和一手论文。',opts).recovery.queries,undefined);
  assert.equal(routeTaskV5('仅在 GitHub 查阅公开资料。',opts).recovery.queries,undefined);
  const unknownProvider=routeTaskV5('在 GitHub 搜索公开仓库。',{...opts,runtimeTools:[{name:'mcp__other__search_repositories',available:true}]});
  assert.equal(unknownProvider.recovery.queries,undefined);
});

test('expired or foreign context cannot continue; a full revised request can update scope', () => {
  const first = routeTaskV5('Review the input file offline.', {...request,taskScope:{networkForbidden:true}});
  assert.equal(continueTaskV5('continue',{host:'claude',routeId:first.routeId}).status,'context-required');
  assert.equal(continueTaskV5('continue',{routeId:'not-a-live-route'}).status,'context-required');
  const next = continueTaskV5('核对官方说明',{...request,routeId:first.routeId,revisedRequest:'现在请上网查证官方说明。'});
  assert.equal(next.constraints.networkForbidden,undefined);
});

test('disabled service discovery is separate from execution and accounts for visible tools', () => {
  const scratch = mkdtempSync(path.join(tmpdir(),'v5-targets-'));
  const onDemandFile = path.join(scratch,'targets.json');
  writeFileSync(onDemandFile,JSON.stringify({targets:[{id:'layoutdesk',name:'LayoutDesk',purpose:'版式渲染'}]}));
  const task = '用 LayoutDesk 做版式渲染';
  const options = {...request,onDemandFile};
  const found = routeTaskV5(task,options);
  assert.equal(found.onDemand[0].state,'catalog-only');
  assert.equal(found.onDemand[0].owner,found.routeId);
  assert.equal(routeTaskV5(task,{...options,invocationContext:{readOnly:true}}).onDemand,undefined);
  assert.equal(routeTaskV5(task,{...options,runtimeTools:[{name:'mcp__layoutdesk__render',server:'layoutdesk'}]}).onDemand,undefined);
  writeFileSync(onDemandFile,'{');
  const degraded = routeTaskV5(task,options);
  assert.deepEqual(degraded.inventoryWarnings,['on-demand-catalog-unavailable']);
  assert.equal(degraded.onDemand,undefined);
  assert.match(formatModelAdviceV5(degraded),/按需能力目录暂不可读/u);
  writeFileSync(onDemandFile,JSON.stringify({targets:[null,{id:'layoutdesk',name:'LayoutDesk',purpose:'版式渲染'}]}));
  assert.equal(routeTaskV5(task,options).onDemand[0].id,'layoutdesk');
});

test('persistent CLI applies the same capability-specific continuation as MCP', () => {
  const first = {query:'10+7',options:{...request, capabilityIndex:{capabilities:[]}}};
  const query = '请使用 example-code-review 审查代码';
  const input = [first,{query,command:'search-capabilities',options:{capabilityIndex:{capabilities:[]}}},
    {query,command:'search',options:{index:{skills:[{id:'example-code-review',name:'example-code-review',description:'Review code'}]}}}];
  const child = spawnSync(process.execPath,[path.join(ROUTER_ROOT,'src/cli.mjs'),'session-v5'],{
    input:JSON.stringify(input),encoding:'utf8',timeout:10000,
  });
  assert.equal(child.status,0,child.stderr);
  const [start,tools,skills] = JSON.parse(child.stdout);
  assert.equal(tools.routeId,start.routeId);
  assert.equal(skills.routeId,start.routeId);
  assert.deepEqual(tools.skills,[]);
  assert.equal(skills.skills[0]?.id,'example-code-review');
});

test('stdio V3/V4/V5 coexist and V5 can continue across actual RPCs', async () => {
  const client = new Client({name:'v5-public-contract',version:'1'});
  try {
    await client.connect(new StdioClientTransport({command:process.execPath,args:[path.join(ROUTER_ROOT,'src/mcp-server.mjs')],stderr:'pipe'}));
    const call = async (name,args) => {
      const reply = await client.callTool({name,arguments:args});
      assert.ok(!reply.isError,reply.content[0]?.text);
      return reply;
    };
    const callRoute = (version) => call('route_task',{host:'generic',contractVersion:version,query:'4+4',dryRun:true});
    assert.ok((await callRoute(3)).structuredContent.decision);
    assert.equal((await callRoute(4)).structuredContent.contractVersion,4);
    const reply = await callRoute(5);
    assert.ok(reply.content[0].text.includes(reply.structuredContent.routeId));
    const lean = await call('route_task',{contractVersion:5,query:'3+1',v5Output:'structured'});
    assert.deepEqual(lean.content,[]);
    assert.equal(lean.structuredContent.mode,'native');
    assert.equal(reply.structuredContent.skills.length,0);
    const model = await call('route_task',{contractVersion:5,host:'generic',query:'使用 example-code-review 审查代码',v5Output:'model'});
    const hint = model.content[0].text;
    const id = hint.match(/\b[0-9a-f-]{36}\b/u)[0];
    assert.equal(model.structuredContent,undefined);
    assert.match(hint,/example-code-review/u);
    assert.doesNotMatch(hint,/[a-f0-9]{64}/u);
    const selected = {contractVersion:5,host:'generic',routeId:id,name:'example-code-review'};
    const manual = await call('get_skill',selected);
    assert.equal(manual.structuredContent.found,true);
    assert.match(manual.content[0].text,/# 代码审查示例/u);
    assert.equal(manual.structuredContent.content,undefined);
    const cached = await call('get_skill',{...selected,ifNoneMatch:manual.structuredContent.contentHash});
    assert.equal(cached.structuredContent.notModified,true);
    assert.doesNotMatch(cached.content[0].text,/# 代码审查示例/u);
    const stale = await call('get_skill',{...selected,ifNoneMatch:'f'.repeat(64)});
    assert.equal(stale.content[0].text,manual.content[0].text);
    assert.equal((await call('get_skill',{...selected,ifNoneMatch:manual.structuredContent.contentHash,
      expectedContentHash:'0'.repeat(64)})).structuredContent.reason,'content-hash-mismatch');
    assert.equal((await call('get_skill',{...selected,expectedContentHash:'0'.repeat(64)})).structuredContent.found,false);
    assert.equal((await call('get_skill',{...selected,host:'codex'})).structuredContent.reason,'context-required');
    assert.equal((await call('get_skill',{...selected,name:'example-static-site'})).structuredContent.reason,'skill-not-in-current-advice');
    await call('search_skills',{contractVersion:5,host:'generic',routeId:id,revisedRequest:'1+1',query:'1+1',v5Output:'model'});
    assert.equal((await call('get_skill',selected)).structuredContent.found,false);
    const once = {contractVersion:5, query:'8+3', requestKey:'turn-23',v5Output:'structured'};
    const initial = (await call('route_task',once)).structuredContent;
    assert.match((await call('route_task',{...once,v5Output:'model'})).content[0].text,new RegExp(initial.routeId));
    const conflict = await client.callTool({name:'route_task',arguments:{...once,query:'9+3'}});
    assert.equal(conflict.isError,true);
    assert.match(conflict.content[0].text,/request-key-conflict/u);
    await call('search_skills',{contractVersion:5,host:'generic',routeId:initial.routeId,query:'核对结果'});
    assert.equal((await call('route_task',once)).structuredContent.status,'already-continued');
    const args = {query:'检查',routeId:reply.structuredContent.routeId,contractVersion:5,host:'generic',recoveryContext:gap};
    assert.equal((await call('plan_recovery',args)).structuredContent.recovery.reason,'low-confidence');
  } finally {await client.close();}
});
