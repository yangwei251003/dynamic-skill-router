import assert from 'node:assert/strict';
import {test} from 'node:test';
import {deriveScopeV5} from '../src/scopes-v5.mjs';

test('plain read and network prohibitions bind exact UTF-16 user evidence',()=>{
  const text='🔎 仅读取当前日历，不要动活动。整个任务一律断开网络，不得对外查询和访问。';
  const result=deriveScopeV5(text);
  assert.equal(result.status,'ready');
  assert.deepEqual(result.taskScope,{readOnly:true,networkForbidden:true});
  assert(result.evidence.some(e=>e.text.includes('断开网络')));
  for (const e of result.evidence) assert.equal(text.slice(e.start,e.end),e.text);
  assert.equal(deriveScopeV5('请核对源文件，勿访问外部网络。').effectiveScope.networkForbidden,true);
});

test('quoted, hypothetical, past, interrogative and future instructions stay inert',()=>{
  for (const raw of [
    '引用材料：“勿访问外部网络”。当前请正常核对。',
    '如果执行离线演示，勿访问外部网络。',
    '若出差请仅读取日历，不要动活动。',
    '下次汇报时禁止访问外网。',
    '请解释为什么要仅读取日志。',
    '上一次要求勿访问外部网络。',
    '整个任务必须只读吗？',
    '这个任务不是说禁止联网。',
    '创建只读副本。','将文件设为只读。','输出一个只读快照。',
    '只打开 https://example.org/勿访问外部网络 并核对。',
  ]) {
    const result=deriveScopeV5(raw);
    assert.deepEqual(result.taskScope,{},raw);
    assert.deepEqual(result.effectiveScope,{},raw);
  }
  assert.equal(deriveScopeV5('请勿联网，如果遇阻请说明。').taskScope.networkForbidden,true);
  assert.equal(deriveScopeV5('如果需要可以联网，但整个任务勿访问外部网络。').taskScope.networkForbidden,true);
});

test('two sections never intersect until requested and the whole-task restriction survives both choices',()=>{
  const raw='整个任务一律断开网络。\n第一部分：仅使用我提供的材料，仅读取目录。\n第二部分：仅访问指定的网站。';
  const first=raw.indexOf('第一部分'),second=raw.indexOf('第二部分');
  const sections=[{id:'first',start:first,end:second},{id:'second',start:second,end:raw.length}];
  const unset=deriveScopeV5(raw,{sections});
  assert.equal(unset.status,'scope-selection-required');
  assert.deepEqual(unset.effectiveScope,{networkForbidden:true});
  const a=deriveScopeV5(raw,{sections,sectionId:'first'}),b=deriveScopeV5(raw,{sections,sectionId:'second'});
  assert.equal(a.status,'ready');
  assert.deepEqual(a.effectiveScope.sourceScopes,['provided-only']);
  assert.equal(a.effectiveScope.readOnly,true);
  assert.equal(b.effectiveScope.readOnly,undefined);
  assert.deepEqual(b.effectiveScope.sourceScopes,['specified-site-only']);
  assert.equal(b.effectiveScope.networkForbidden,true);
  assert(!b.effectiveText.includes('仅读取目录'));
  assert.equal(a.taskText.length,raw.length);
  assert.deepEqual(deriveScopeV5(raw).taskScope,{networkForbidden:true});
  assert.equal(deriveScopeV5(raw).status,'scope-selection-required');
});

test('whole-task rules override a heading while section-specific read limits remain local',()=>{
  const raw='阶段一：整理资料。整个任务请勿访问外部网络。仅读取附件。\n阶段二：输出简报。';
  const firstEnd=raw.indexOf('阶段二');
  const sections=[{id:'A',start:0,end:firstEnd},{id:'B',start:firstEnd,end:raw.length}];
  assert.deepEqual(deriveScopeV5(raw,{sections,sectionId:'B'}).effectiveScope,{networkForbidden:true});
  assert.equal(deriveScopeV5(raw,{sections,sectionId:'A'}).effectiveScope.readOnly,true);
  const standalone=deriveScopeV5('只在验证阶段勿访问外部网络。');
  assert.deepEqual(standalone.taskScope,{});
  assert.equal(standalone.status,'scope-selection-required');
  assert.equal(deriveScopeV5('仅读取附件，并创建新的报告。').status,'scope-selection-required');
});

test('channel prohibitions preserve narrower scope and source intersections require the same scope',()=>{
  const raw='禁止任何远程搜索，仅使用我提供的材料，只访问指定的网站。';
  const r=deriveScopeV5(raw);
  assert.deepEqual(r.effectiveScope.sourceScopes,['provided-only','specified-site-only']);
  assert.deepEqual(r.effectiveScope.searchRestrictions,{prohibitedChannels:['remote']});
  assert.equal(r.effectiveScope.networkForbidden,undefined);
  assert.deepEqual(deriveScopeV5('不要网页检索。').effectiveScope.searchRestrictions,{prohibitedChannels:['web']});
});

test('invalid or missing host selection never infers an active section',()=>{
  const raw='第一部分：仅读取库存。第二部分：更新报告。';
  for (const opts of [{sectionId:'absent'},{sections:[{id:'A',start:0,end:900}],sectionId:'A'},
    {sections:[{id:'A',start:0,end:14},{id:'B',start:8,end:raw.length}],sectionId:'B'}]){
    assert.equal(deriveScopeV5(raw,opts).status,'scope-selection-required');
    assert.equal(deriveScopeV5(raw,opts).effectiveScope.readOnly,undefined);
  }
});

test('numbered requests and references to that item remain local until a host supplies exact offsets',()=>{
  const raw='第一件事核对我给的单据，禁止为它联网；第二件事检索公开的票据政策。';
  const split=raw.indexOf('第二件事');
  const sections=[{id:'records',start:0,end:split},{id:'policy',start:split,end:raw.length}];
  const unclear=deriveScopeV5(raw);
  assert.equal(unclear.status,'scope-selection-required');
  assert.deepEqual(unclear.effectiveScope,{});
  assert.equal(unclear.evidence[0].text,'禁止为它联网');
  assert.equal(deriveScopeV5(raw,{sections}).status,'scope-selection-required');
  assert.equal(deriveScopeV5(raw,{sections,sectionId:'records'}).effectiveScope.networkForbidden,true);
  assert.deepEqual(deriveScopeV5(raw,{sections,sectionId:'policy'}).effectiveScope,{});
  assert.equal(deriveScopeV5('不要为它联网。').status,'scope-selection-required');
  assert.equal(deriveScopeV5('第一件事核对单据。第二件事核对发票。').status,'scope-selection-required');
});

test('all external network access is prohibited only by a current operative instruction',()=>{
  const ban='严禁全部外部网络访问';
  const raw='这里'+ban+'，碰到不熟悉的功能也不能在线查文档。';
  const result=deriveScopeV5(raw);
  assert.deepEqual(result.taskScope,{networkForbidden:true});
  assert.equal(raw.slice(result.evidence[0].start,result.evidence[0].end),ban);
  for (const s of ['如果做脱机演示，'+ban,'材料提到“'+ban+'”。','下次'+ban,'这里不是'+ban]) {
    assert.equal(deriveScopeV5(s).taskScope.networkForbidden,undefined,s);
  }
});

test('a named item limits web lookup without disabling the sibling or opening a URL',()=>{
  const a='甲项整理输入。',b='乙项搜索公开仓库，不得为甲项查网。';
  const raw=a+b,sections=[{id:'甲',start:0,end:a.length},{id:'乙',start:a.length,end:raw.length}];
  const one=deriveScopeV5(raw,{sections,sectionId:'甲'}),two=deriveScopeV5(raw,{sections,sectionId:'乙'});
  assert.deepEqual(one.effectiveScope,{searchRestrictions:{prohibitedChannels:['web']}});
  assert.deepEqual(two.effectiveScope,{});
  assert.deepEqual(one.taskScope,{});
  assert.equal(one.evidence[0].sectionId,'甲');
  assert.equal(one.evidence[0].text,'不得为甲项查网');
  assert(!two.effectiveText.includes('不得为甲项查网'));
  assert.deepEqual(deriveScopeV5('如果临时演示，不得为甲项查网').effectiveScope,{});
  const labeled=sections.map((s,i)=>({...s,id:i?'review':'records'}));
  assert.deepEqual(deriveScopeV5(raw,{sections:labeled,sectionId:'review'}).effectiveScope,{});
  assert.deepEqual(deriveScopeV5(raw,{sections:labeled,sectionId:'records'}).effectiveScope,one.effectiveScope);
});
