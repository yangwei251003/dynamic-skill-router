import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { routeTaskV5, continueTaskV5 } from '../src/advisor-v5.mjs';
import { ROUTER_ROOT } from '../src/paths.mjs';

const index = {revision:'scope-fixture', skills:[]};
const request = {index, host:'codex', onDemandFile:path.join(tmpdir(),'router-nonexistent-targets-fixture')};
const gap = {blocked:true,confidence:'low',capabilityNeed:'document export'};
const runtimeTools = [{name:'web__run',description:'Search the web for documents',available:true}];

test('native route avoids inspecting catalogs, including broken ones', () => {
  const result = routeTaskV5('14+34', {get index(){throw Error('catalog touched')}});
  assert.equal(result.mode,'native');
  assert.deepEqual(result.skills,[]);
  assert.equal(result.catalogRevision,undefined);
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
    const args = {query:'检查',routeId:reply.structuredContent.routeId,contractVersion:5,host:'generic',recoveryContext:gap};
    assert.equal((await call('plan_recovery',args)).structuredContent.recovery.reason,'low-confidence');
  } finally {await client.close();}
});
