import test from 'node:test';
import assert from 'node:assert/strict';
import {artifactPurposes} from '../src/artifact-purpose-v5.mjs';
import {routeTaskV5, formatModelAdviceV5} from '../src/advisor-v5.mjs';
import {spawnSync} from 'node:child_process';

const index={skills:[
  {id:'fps-shooter',name:'fps-shooter',description:'Build a first person shooter game using fps controls.'},
  {id:'video-editor',name:'video editor',description:'Create and edit videos, titles and effects.'},
  {id:'word',name:'docx',description:'Create editable Word documents.'},
]};
const imagegen={name:'image_gen__imagegen',available:true,description:'Generate an image from a prompt.'};

test('the requested output earns a producer and a delivery check',()=>{
  const video=routeTaskV5('制作一段鸟群动效短片，交付 birds.mp4，30 fps。',{index,runtimeTools:[]});
  assert.equal(video.skills[0].id,'video-editor');
  assert(!video.skills.some(s=>s.id==='fps-shooter'));
  assert.match(formatModelAdviceV5(video),/时间码/u);
  assert.deepEqual(artifactPurposes(['仅阅读已有的 docx 文件']).map(x=>x.key),[]);
  assert.deepEqual(artifactPurposes(['从已有 docx 创建网页']).map(x=>x.key),['web']);
});

test('image slides respect the requested direction and the live tool scope',()=>{
  const q='用 imagegen 逐页生图，制作图片格式的 PPT。';
  const opts={index,runtimeTools:[imagegen]};
  const generated=routeTaskV5(q,opts);
  assert(generated.tools.some(t=>t.name===imagegen.name));
  assert(!routeTaskV5(q,{...opts,invocationContext:{readOnly:true}}).tools.some(t=>t.name===imagegen.name));
  assert(!routeTaskV5(q,{index,runtimeTools:[]}).tools.length);
  assert(!artifactPurposes(['将图片格式的 PPT 还原成可编辑 PPT']).some(x=>x.key==='image-slides'));
  for (const q of [
    '制作可编辑的 PPT，每页不可做成一张图片。',
    '创建一套 PowerPoint，每页不能画成一幅完整图片。',
    '将已有 PPT 逐页导出一张 PNG。',
  ]) {
    const r=routeTaskV5(q,opts);
    assert(!r.tools.some(t=>t.name===imagegen.name),q);
    assert(!r.deliveryChecks?.some(check=>check.includes('生成图')),q);
  }
  for (const q of ['从提纲做一套 PPT，每页一张 PNG。','每一张投影片直接画成一张完整图片，交付四张 PNG。']) {
    assert(routeTaskV5(q,opts).tools.some(t=>t.name===imagegen.name),q);
  }
});

test('the opt-in CLI produces zero bytes only for a confirmed empty native handoff',()=>{
  const run=spawnSync(process.execPath,['src/cli.mjs','route','18+16','--host','codex','--contract-version','5','--host-context','--native-sufficient'],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
  assert.equal(run.stdout,'');
});
