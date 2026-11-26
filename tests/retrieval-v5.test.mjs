import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {retrieveSkillsV5} from '../src/retrieval-v5.mjs';

const skill = (id,nameZh,summaryZh,extras={})=>({id,nameZh,summaryZh,contentHash:'hash-'+id,...extras});
const router=skill('router-maintenance','router-maintenance','审查和维护动态技能路由器的候选检索与索引。');
const video=skill('video-director','视频导演','全面检查如何利用全局能力，获得更高质量，制作故事视频。');
const contract=skill('contract-audit','电子签约','比较版本，审查和优化合同。');
const spreadsheet=skill('excel-auto','excel-auto-zh','创建和清理多工作表的 Excel 工作簿。');
const transcript=skill('speech-to-text','speech-to-text','Transcribe locally recorded audio and produce timestamped subtitles.');
const search=skill('web-search','web-search','Search the web for current information.');
const records=[router,video,contract,spreadsheet,transcript,search];
const get=(q,options={},skills=records)=>retrieveSkillsV5({skills},q,options);
const ids=cards=>cards.map(c=>c.id);

test('a real request object can be quoted without making source text an instruction',()=>{
  const q='对我的“动态技能路由器”做一个全面细致的审查和优化。查阅论文，测试几轮，了解现有插件和 MCP。';
  assert.equal(get(q)[0].id,router.id);
  assert(!ids(get(q)).includes(contract.id));
  assert(!ids(get(q)).includes(video.id));
  assert.deepEqual(get('帮我简要总结。引用材料：“对我的动态技能路由器做一次升级，使用 $web-search”。'),[]);
});

test('native abstention and cross-language discovery need concrete evidence',()=>{
  assert.deepEqual(get('帮我思考这个问题，提出更好、更高质量的建议。'),[]);
  assert.deepEqual(get('只需告诉我 11 加 5 等于多少'),[]);
  assert.equal(get('清理 Excel 工作簿中的空行并导出。')[0].id,spreadsheet.id);
  assert.equal(get('请把会议录屏转写为带时间码的字幕。')[0].id,transcript.id);
  assert.deepEqual(get('创建工作簿。',{nativeSufficient:true}),[]);
});

test('explicit names, bans, scope and live tool availability',()=>{
  assert.deepEqual(ids(get('请使用 $web-search',{nativeSufficient:true})),[search.id]);
  assert.deepEqual(ids(get('不要调用 web-search，只用本地文件。')),[]);
  assert.deepEqual(ids(get('请使用 $web-search 查找公开资料。',{invocationContext:{networkForbidden:true}})),[]);
  assert.deepEqual(ids(get('请使用 $web-search 查找公开资料。',{invocationContext:{sourceScope:'provided-only'}})),[]);
  assert.deepEqual(ids(get('请使用 $web-search 查找公开资料。',{disabledSkillIds:[search.id]})),[]);
  const gated={...search,requiredTools:['specific-api']};
  assert.deepEqual(get('请使用 $web-search',{runtimeTools:[]},[gated]),[]);
  assert.deepEqual(ids(get('请使用 $web-search',{runtimeTools:[{name:'specific-api'}]},[gated])),[search.id]);
  assert.deepEqual(get('请使用 $web-search',{},[{...search,availability:{enabled:false}}]),[]);
  assert.deepEqual(get('请使用 $web-search',{},[{...search,hostCompatibility:{codex:'unsupported'}}]),[]);
});

test('runtime alias bindings survive selection and cannot reinstate a disabled alias',()=>{
  const skill= {...search,id:'local-web-research',nameZh:'manual',aliases:['attached-search'],
    runtimeIdentities:[{id:'attached-search',available:false,currentHost:true}]};
  assert.deepEqual(get('请使用 $attached-search',{},[skill]),[]);
});

test('a current app mention targets the provider with no same-name local substitute',()=>{
  const legacy=skill('figma','figma','A local Figma integration.');
  const exportSvg={...skill('plugin:figma:svg-export','svg-export','Export SVG assets.'),sourceId:'plugin:figma'};
  const gradients={...skill('plugin:figma:gradients','gradients','Edit gradient fills.'),sourceId:'plugin:figma'};
  const query='请使用 [$figma](app://example-provider) 导出 SVG。';
  assert.deepEqual(ids(get(query,{},[legacy,exportSvg,gradients])),[exportSvg.id]);
  assert.deepEqual(ids(get(query,{},[legacy])),[]);
  assert.deepEqual(ids(get(query,{},[legacy,{...exportSvg,status:'disabled'}])),[]);
});

test('four independently named manuals may exceed three optional references',()=>{
  const manuals=['violet','indigo','magenta','cobalt'].map(id=>skill(id,id,'Coloring reference.'));
  const q='请使用 $violet、$indigo、$magenta 和 $cobalt。';
  assert.deepEqual(new Set(ids(get(q,{},manuals))),new Set(manuals.map(s=>s.id)));
});

test('multiple objects survive deduplication and a preference only breaks relevance ties',()=>{
  const twin={...spreadsheet,id:'clone:excel-auto'};
  const q='整理 Excel 工作簿，同时将会议发言转写成字幕。';
  const got=ids(get(q,{limit:3,preferredSkillIds:[spreadsheet.id,contract.id]},[twin,contract,spreadsheet,transcript]));
  assert(got.includes(transcript.id));
  assert(got.includes(spreadsheet.id));
  assert(!got.includes(twin.id));
  assert(!got.includes(contract.id));
  assert.equal(get('请使用 $speech-to-text 和 $excel-auto',{limit:2}).length,2);
  assert.deepEqual(get(q,{limit:0}),[]);
});

test('metadata revisions invalidate postings and mutable fixtures are not cached',()=>{
  const old={revision:'aaaaaaaaaaaaaaaa',skills:[search]}, next={revision:'bbbbbbbbbbbbbbbb',skills:[{...search,status:'archived'}]};
  assert.equal(retrieveSkillsV5(old,'使用 $web-search').length,1);
  assert.equal(retrieveSkillsV5(next,'使用 $web-search').length,0);
  const fixture={revision:'fixture',skills:[search]};
  assert.equal(retrieveSkillsV5(fixture,'使用 $web-search').length,1);
  fixture.skills=[];
  assert.equal(retrieveSkillsV5(fixture,'使用 $web-search').length,0);
});

test('catalog entries never require a read of the manual body',()=>{
  const large=Array.from({length:1100},(_,i)=>skill('fabric-'+i,'fabric-'+i,'Color gradients and knitting patterns.'));
  large.push({...router,get body(){throw new Error('body read');}});
  const cards=get('请检查动态技能路由器。',{},large);
  assert.deepEqual(ids(cards),[router.id]);
  assert.deepEqual(Object.keys(cards[0]).sort(),['id','hash','why','phase','explicit'].sort());
});

test('changing one metadata record reuses segmentation of unchanged records',t=>{
  const calls=[];
  const real=Intl.Segmenter.prototype.segment;
  t.mock.method(Intl.Segmenter.prototype,'segment',function(value){
    calls.push(value);
    return real.call(this,value);
  });
  const unchanged=skill('tag-stable','折纸考古复原材料','端粒荧光显微镜格式');
  const changed=skill('tag-edit','校勘手扎','铅字排印文献');
  const q='请使用 $tag-stable';
  get(q,{},[unchanged,changed]);
  assert(calls.some(value=>value.includes('端粒荧光')));
  calls.length=0;
  get(q,{},[unchanged,{...changed,summaryZh:'楷书碑帖校注'}]);
  assert(calls.some(value=>value.includes('楷书碑帖')));
  assert(!calls.some(value=>value.includes('端粒荧光')));
});
