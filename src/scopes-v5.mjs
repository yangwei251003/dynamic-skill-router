import {requestSegments} from './request-evidence.mjs';

const blank=text=>text.replace(/[^\r\n]/g,' ');
const mask=(text,start,end)=>text.slice(0,start)+blank(text.slice(start,end))+text.slice(end);
const taskWide=/(?:整个|整项|全部|本次|这项|本项|这次|全)(?:任务|工作|流程|过程)(?:内|中)?|本轮全程|所有(?:部分|阶段|环节)|全程(?:都|须|必须|一律)?|全局(?:要求|约束|限制|规则)?|\b(?:throughout (?:the )?(?:whole |entire )?(?:task|process)|(?:whole|entire) task|all (?:sections|phases)|globally)\b/iu;
const local=/第[零〇一二三四五六七八九十百\dA-Za-z]+(?:部(?:分)?|段|节|章|阶段|步)|(?:阶段|部分|步骤)\s*[一二三四五六七八九十\dA-Za-z](?=[：:、\s，,]|$)|(?:这|此|本)(?:一)?(?:部分|阶段|段|节|步)|(?:在|仅在|只在).{0,12}(?:阶段|环节|部分)|(?:调研|设计|规划|实现|验证|验收|下载|生成)阶段|\b(?:section|part|phase|step)\s+(?:[a-z0-9]+)\b|\b(?:this|the first|the second) (?:part|phase|section)\b/iu;
const heading=/^\s*(?:(?:#{1,6}|[-*])\s*)?(?:第[零〇一二三四五六七八九十百\dA-Za-z]+(?:部(?:分)?|段|节|章|阶段|步)|(?:阶段|部分|步骤)\s*[一二三四五六七八九十\dA-Za-z]|(?:section|part|phase|step)\s+[a-z0-9]+)(?=\s|[：:、，,。]|$)/iu;
const numberedTask=/^\s*(?:(?:#{1,6}|[-*])\s*)?第[零〇一二三四五六七八九十百\d]+(?:件事|项(?:工作|任务|要求)|个(?:任务|步骤|要求))/u;
const anaphoric=/为(?:它|此项|此事|这项|这件事|这一项|该项)|for (?:that|this) (?:part|item|task)/iu;
const namedItem=/为([甲乙丙丁戊己庚辛壬癸a-z]|第[一二三四五六七八九十\d]+)项/iu;
const conditional=/(?:如果|假如|假设|倘若|一旦|除非|仅当|只有在|若(?!干)|视情况|取决于)|\b(?:if|unless|when|once|hypothetically|provided that)\b/iu;
const future=/以后|将来|日后|下次|下一次|今后|之后再|\b(?:next time|in (?:the )?future|eventually|on a future run)\b/iu;
const discussion=/(?:解释|讨论|举例|例如|比如|是否|假想|示例中|模板中|为什么要|询问|提到|曾经|上一次|过去曾|指令写着|以前要求)|\b(?:explain|discuss|whether|hypothetical|for example|used to|previously|last time)\b/iu;
const negatedRule=/(?:不是|并非|没(?:有)?(?:说|要求|规定)|不(?:必|需要|要求|意味着|是说)|无需|无须|取消(?:了)?|解除(?:了)?|不再要求|别要求|不要要求)\s*(?:本次|此次|你|一定|强制|必须|一律)?\s*$|\b(?:not|isn't|is not|did not say|need not|don't require|do not require|no longer require)\s*$/iu;
const followingException=/^\s*(?:吗|么|[?？]|除外|以外|之外|的含义|是什么意思|是什么|意味着什么|unless\b|except\b|means?\b)/iu;
const writeAction=/(?:另(?:行|外)?|另外|同时|然后|但是|但|再|并|还要|并且|需要|请|且|可(?:以)?)\s*(?:在.{0,16})?(?:新建|创建|修改|写入|保存|编写|删(?:除)?|编辑|更新|发送|部署|发布)|\b(?:and|then|also|but)\s+(?:please\s+)?(?:write|edit|create|update|send|deploy|publish|delete)\b/iu;

// Each regular expression matches only the evidence to quote back. Conditional,
// reported, future and explicitly local use are handled separately below.
const rules=[
  ['prohibitedChannels','web',/(?:禁止|严禁|不得|不能|不要|勿|请勿)\s*(?:专门|单独|再)?\s*为(?:它|此项|此事|该项|[甲乙丙丁戊己庚辛壬癸a-z]项|第[一二三四五六七八九十\d]+项)\s*(?:查网|搜索网页|检索网页)/giu],
  ['networkForbidden',true,/(?:禁止|严禁|不得|不能|不要|勿|请勿)\s*(?:专门|单独|再)?\s*为(?:[甲乙丙丁戊己庚辛壬癸a-z]项|第[一二三四五六七八九十\d]+项)\s*(?:联网|上网|访问(?:外部网络|外网))/giu],
  ['networkForbidden',true,/(?:禁止|严禁|不要|不得|勿|请勿)\s*(?:再|专门|单独)?\s*为(?:它|此项|此事|这项|这件事|这一项|该项)\s*(?:访问(?:外部网络|外网)|联网|上网)/giu],
  ['networkForbidden',true,/(?:全程)?(?:一律|始终|完全)?(?:断开网络|断网)(?![络卡])|(?:禁止|严禁|不得|切勿|请勿|勿|不要|不准|不可|不允许|不能|不再|禁止任何|不)\s*(?:进行|任何|全部|所有|一切|再|主动|直接|额外|私自|使用)?\s*(?:(?:网络|外网|互联网|外部网络|远程网络)(?:访问|连接|请求|调用)|(?:访问|连接|请求|使用)(?:任何|所有|一切)?(?:外部网络|互联网|外网|网络)|(?:联网|上网)(?![搜检查])|对外(?:部)?(?:查询|检索)和访问)|\b(?:no|without|never permit|do not allow|forbid(?:den)?|prohibit(?:ed)?)\s+(?:any |all )?(?:network|internet) (?:access|requests?|connections?)\b|\b(?:do not|never)\s+(?:access|connect to)\s+(?:the )?(?:internet|network)\b/giu],
  ['readOnly',true,/(?:仅|只)(?:可|能|允许|进行)?\s*读(?:取|阅|查)?(?!写)|(?:以|用)只读(?:模式|方式)|只做(?:只读)?(?:检查|审查|查看)|(?:不(?:要|可|得|允许)?|禁止|请勿|切勿|勿)\s*(?:对任何文件进行)?(?:修改|改动|写入|写回)(?:任何|所有|任何现有的?)文件|\bread[- ]only\b|\b(?:only read|read only)\b/giu],
  ['preserveInputs',true,/(?:保留|保护)(?:全部|所有)?(?:原件|原文件|输入文件|源文件)|(?:勿|请勿|不要|不得|禁止)(?:直接)?(?:改写|修改|覆盖|删除)(?:任何|已给|提供的|用户的|原始)?(?:输入文件|原文件|原件|源文件)|\b(?:preserve|keep intact) (?:the )?(?:originals?|input files?)\b/giu],
  ['sourceScopes','provided-only',/(?:仅|只)(?:能|可|允许)?(?:依据|基于|参考|使用|查阅|用)(?:我|用户|题目|上面|已经)?(?:所给|给定|给出|提供|附上|列出)的?(?:附件|材料|资料|来源|链接|数据|文档|文本)?|\b(?:only|solely) (?:use|consult|cite) (?:the )?(?:provided|supplied|attached) (?:sources?|files?|materials?|documents?)\b/giu],
  ['sourceScopes','specified-site-only',/(?:仅|只)(?:能|可|允许)?(?:在|从|访问|使用|参考)(?:我|用户)?(?:指定|列出)的?(?:网站|站点|域名)|\b(?:only|solely) (?:use|consult|visit) (?:the )?specified (?:sites?|domains?)\b/giu],
  ['prohibitedChannels','all',/(?:禁止|严禁|不要|不得|勿|请勿)\s*(?:进行)?(?:任何|一切|所有)(?:搜索|检索)|\b(?:no|without) (?:any|all) search(?:es)?\b/giu],
  ['prohibitedChannels','remote',/(?:禁止|严禁|不要|不得|不允许|勿|请勿|不做|不进行)\s*(?:进行)?(?:任何|一切|所有)?(?:远程|在线|联网|网络)(?:搜索|检索|查询)|\b(?:no|without|never|do not)\s+(?:any )?(?:remote|online|internet) search(?:es)?\b/giu],
  ['prohibitedChannels','web',/(?:禁止|严禁|不要|不得|不允许|勿|请勿|不做)\s*(?:进行)?(?:任何|所有)?(?:网页|网站)(?:搜索|检索)|\b(?:no|without|never|do not)\s+(?:any )?web search(?:es)?\b/giu],
];

function fold(items) {
  const out={};
  for (const {key,value} of items) {
    if (key==='sourceScopes') {
      if (!(out.sourceScopes??=[]).includes(value)) out.sourceScopes.push(value);
    } else if (key==='prohibitedChannels') {
      const channels=(out.searchRestrictions??={prohibitedChannels:[]}).prohibitedChannels;
      if (!channels.includes(value)) channels.push(value);
    } else out[key]=true;
  }
  return out;
}

function validRanges(sections,length) {
  if (!Array.isArray(sections)) return false;
  let last=0;
  const ids=new Set();
  for (const s of sections) {
    if (!s || typeof s.id!=='string' || !s.id.trim() || ids.has(s.id) ||
        !Number.isInteger(s.start) || !Number.isInteger(s.end) || s.start<last ||
        s.end<=s.start || s.end>length) return false;
    ids.add(s.id);
    last=s.end;
  }
  return true;
}

/**
 * Derive advisory restrictions only. Host sections use verified disjoint
 * half-open UTF-16 offsets in the original request. A heading never selects a
 * section automatically. Only task-wide restrictions survive an unclear scope.
 */
export function deriveScopeV5(raw,{sections=[],sectionId}={}) {
  raw=String(raw??'');
  const parsed=requestSegments(raw,{preserveNames:false});
  let visible=parsed.text.replace(/https?:\/\/[^\s<>“”。，；！？]+/giu,m=>blank(m));
  // Code examples and bullet quotes retain their original offsets after masking.
  const sorted=Array.isArray(sections)?[...sections].sort((a,b)=>(a?.start??0)-(b?.start??0)):[];
  const valid=Array.isArray(sections) && validRanges(sorted,raw.length);
  const ranges=valid?sorted:[];
  const selected=ranges.find(s=>s.id===sectionId);
  let needsSelection=!valid || sectionId!==undefined && !selected || ranges.length>0 && !selected;
  const evidence=[];
  let taskText=visible,effectiveText=visible,inSection=false;
  for (const span of ranges) {
    taskText=mask(taskText,span.start,span.end);
    if (span.id!==selected?.id) effectiveText=mask(effectiveText,span.start,span.end);
  }

  const spans=[];
  for (const sentence of visible.matchAll(/[^。！？!?；;\r\n]+/gu)) {
    const boundaries=[0,...[...sentence[0].matchAll(/[，,]\s*(?=(?:若|如果|假如|下次|以后|日后|但(?:是)?(?:本次|此次|整个|全程)|(?:另(?:外)?|同时)(?:本次|整个|全程)|if\b|unless\b|next time\b|but (?:for )?the entire task\b))/giu)].map(m=>m.index+m[0].length),sentence[0].length];
    for (let i=1;i<boundaries.length;i++) {
      spans.push({start:sentence.index+boundaries[i-1],end:sentence.index+boundaries[i]});
    }
  }
  for (const {start,end} of spans) {
    const str=visible.slice(start,end);
    const startsSection=heading.test(str)||numberedTask.test(str);
    const regional=local.test(str)||startsSection;
    if (startsSection) {
      inSection=true;
      if (!selected) needsSelection=true;
    }
    const conditionalHere=conditional.test(str), futureHere=future.test(str);
    const exampleAt=str.search(/(?:例如|比如|举例|for example|e\.g\.)/iu);
    // Deliberately avoid applying restrictions in a conditional's consequent,
    // which frequently follows a comma in Chinese and English.
    const noncurrent=conditionalHere || futureHere || /^\s*(?:(?:请|请你|帮我|please)\s*)?(?:解释|讨论|举例|请问|为什么|什么是|explain\b|discuss\b|what is\b)/iu.test(str);
    if (noncurrent || inSection && !ranges.length || regional && !ranges.length) {
      taskText=mask(taskText,start,end);
      effectiveText=mask(effectiveText,start,end);
    } else if (exampleAt>=0) {
      taskText=mask(taskText,start+exampleAt,end);
      effectiveText=mask(effectiveText,start+exampleAt,end);
    }
    if (noncurrent) continue;
    for (const [key,value,pattern] of rules) {
      for (const match of str.matchAll(pattern)) {
        const index=match.index, begin=start+index, finish=begin+match[0].length;
        const prefix=str.slice(0,index),suffix=str.slice(index+match[0].length);
        const artifactReadOnly=key==='readOnly' && (/(?:创建|生成|输出|改为|设为|标记为|make|set|create)\s*(?:一个|一份|a)?\s*$/iu.test(prefix) ||
          /^\s*(?:副本|快照|字段|属性|权限|存储介质|格式|示例|copy\b|snapshot\b|attribute\b)/iu.test(suffix));
        const question=/^[?？]/u.test(visible.slice(end,end+1)) && /(?:吗|呢|么)\s*$/u.test(str) ||
          /^\s*(?:是否|要不要|能否|(?:is it|can we|should we)\b)/iu.test(str.trim().replace(/^请问/u,''));
        if (exampleAt>=0 && index>=exampleAt || discussion.test(prefix) || negatedRule.test(prefix) || followingException.test(suffix) || artifactReadOnly || question) {
          taskText=mask(taskText,begin,finish);
          effectiveText=mask(effectiveText,begin,finish);
          continue;
        }
        const global=taskWide.test(prefix) && !local.test(prefix.slice(Math.max(0,prefix.search(taskWide))));
        const contained=ranges.find(s=>begin>=s.start && finish<=s.end);
        const label=namedItem.exec(match[0])?.[1]?.toLowerCase();
        // Some requests name a section from outside it. An exact, host-supplied
        // id can bind that restriction; merely mentioning a name never selects it.
        const addressed=label?ranges.find(s=>s.id.toLowerCase().replace(/项$/u,'')===label ||
          new RegExp('^\\s*'+label+'项(?:[：:、，,\\s]|(?=[\\p{Script=Han}]))','iu').test(visible.slice(s.start,s.end))):undefined;
        const owner=addressed??contained;
        const conflictingRead=key==='readOnly' && !global && writeAction.test(str) && !contained;
        let scope='task';
        if (!global && owner) scope='section';
        else if (!global && (inSection || regional || conflictingRead || label || anaphoric.test(match[0]) || ranges.some(s=>begin<s.end && finish>s.start))) scope='unresolved';
        const quote=raw.slice(begin,finish);
        evidence.push({key,value,scope,...(scope==='section'?{sectionId:owner.id}:{}),start:begin,end:finish,text:quote});
        if (scope==='section') {
          taskText=mask(taskText,begin,finish);
          effectiveText=owner.id===selected?.id
            ?effectiveText.slice(0,begin)+quote+effectiveText.slice(finish)
            :mask(effectiveText,begin,finish);
        }
        if (scope==='unresolved') {
          needsSelection=true;
          taskText=mask(taskText,start,end);
          effectiveText=mask(effectiveText,start,end);
        }
        if (scope==='task') {
          // A clear whole-task restriction may be written inside a local
          // range. Restore only its exact evidence, never the rest of that part.
          taskText=taskText.slice(0,begin)+quote+taskText.slice(finish);
          effectiveText=effectiveText.slice(0,begin)+quote+effectiveText.slice(finish);
        }
      }
    }
  }
  const global=evidence.filter(e=>e.scope==='task');
  const applicable=needsSelection?global:evidence.filter(e=>e.scope==='task'||e.sectionId===selected?.id);
  return {status:needsSelection?'scope-selection-required':'ready',
    taskScope:fold(global),effectiveScope:fold(applicable),evidence:evidence.sort((a,b)=>a.start-b.start),
    taskText,effectiveText:needsSelection?taskText:effectiveText};
}
