import assert from 'node:assert/strict';
import test from 'node:test';
import {matchRegisteredTools} from '../src/tool-matching-v5.mjs';
import {routeTaskV5} from '../src/advisor-v5.mjs';
import {retrieveSkillsV5} from '../src/retrieval-v5.mjs';

const registry = [
  {name:'mcp__fixture__atlas_list_comments',description:'Read a comment list',available:true,annotations:{readOnlyHint:true}},
  {name:'mcp__fixture__atlas_create_comment',description:'Create a comment',available:true},
  {name:'mcp__fixture__atlas_delete_comment',description:'Delete a comment',available:true},
];
const testOptions = {host:'generic',runtimeTools:registry,index:{skills:[],revision:'test'}};
test('registered actions require positive object evidence and retain the effect checks', () => {
  const q = '在 Atlas 中创建评论';
  const advice = routeTaskV5(q,testOptions);
  assert.equal(advice.tools[0].name,registry[1].name);
  assert.equal(advice.tools[0].decision,'check-scope');
  assert.ok(advice.tools[0].checks.length);
  assert.equal(routeTaskV5('只读，查看 Atlas 文件。禁止创建评论。',testOptions).tools.some(x=>x.name===registry[1].name),false);
  const task = {rawText:q,activeText:q,activeClauses:[q]};
  assert.deepEqual(matchRegisteredTools(task,testOptions,{readOnly:true}),[]);
});

test('a desired behavior with pluralized technology names matches without an imperative verb', () => {
  const index = {skills:[{id:'river-libraries',nameZh:'River Libraries',summaryZh:'River libraries and shelf templates.'},
    {id:'other',nameZh:'generic documentation',summaryZh:'Other reference text.'}]};
  assert.equal(retrieveSkillsV5(index,'River library shelf templates should share their content.')[0]?.id,'river-libraries');
});

test('a requested critique can exclude generators across a later short follow-up', () => {
  const index = {skills:[{id:'imagegen',nameZh:'imagegen',summaryZh:'Generate images and compare visual layouts.'}]};
  const options = {originalRequest:'只分析这张图片，不要生成新的图片。'};
  assert.deepEqual(retrieveSkillsV5(index,'用 imagegen 检查图像',{...options}),[]);
});

test('an explanation with an excluded production action stays read-only', () => {
  const answer = routeTaskV5('只解释镜头衔接，不制作视频。反例是“请生成画面”。',testOptions);
  assert.equal(answer.mode,'native');
  assert.equal(answer.constraints.readOnly,true);
  assert.deepEqual(answer.skills,[]);
  assert.deepEqual(answer.tools,[]);
});

test('specialist capability stated in the description is discoverable across languages', () => {
  const index={skills:[{id:'river',nameZh:'River',summaryZh:'Python library for lazy query execution and streaming data.'}]};
  const candidates=retrieveSkillsV5(index,'使用 Python 做惰性扫描和流式处理');
  assert.equal(candidates[0].id,'river');
});
