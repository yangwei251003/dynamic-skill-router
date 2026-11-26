import { exactToolProhibited, instructionClauses, instructionText } from './request-evidence.mjs';
import { prohibitedObjectOperation, constrainCapability } from './invocation-constraints.mjs';

const operations = [
  ['create', /创建|新建|新增|起草|拟写|写一封|添加|\b(?:create|draft|schedule|add)\b/iu],
  ['update', /修改|更新|改为|改成|移到|改到|更改|调整|\b(?:update|edit|reschedule|modify)\b/iu],
  ['archive', /归档|封存|\barchive\b/iu],
  ['delete', /删除|移除|移入回收站|\b(?:delete|trash|remove)\b/iu],
  ['search', /搜索|检索|查找|找出|\b(?:search|find)\b/iu],
  ['list', /列出|列举|展示全部|\blist\b/iu],
  ['get', /读取|查看|打开|读出|\b(?:get|read|open|inspect)\b/iu],
];
const resources = [
  ['draft', /草稿|\bdrafts?\b/iu],['event',/事件|日程|会议|\bevents?\b/iu],
  ['email', /邮件|\b(?:emails?|mail)\b/iu],['label',/标签|\blabels?\b/iu],
  ['spreadsheet', /工作簿|电子表格|\bspreadsheets?\b/iu],['document',/文档|\bdocuments?\b/iu],
  ['issue',/工单|议题|\bissues?\b/iu],['file',/文件|\bfiles?\b/iu],
  ['calendar',/日历|\bcalendars?\b/iu],['comment',/批注|评论|\bcomments?\b/iu],
];
const passive = /举例|解释|演示命令|假如|只说|仅讨论|不要执行|\b(?:explain|hypothetical|example)\b/iu;
const negative = /不要|不许|不准|禁止|不得|不能|别|莫|\b(?:never|without|do not|don't)\b/iu;
const serviceWords = new Set(['google','mcp','codex','apps','api','tool','tools','get','list','batch','update','search','create','archive','delete','file','email','event','comment']);

// Handle verbs and resource nouns in the same affirmative clause. Suggestions still pass the shared effect gates.
export function matchRegisteredTools(task, options, constraints) {
  const registered = options.runtimeTools ?? [];
  if (!registered.length) return [];
  const clauses = (task.activeClauses ?? []).filter(clause => !negative.test(clause) && !passive.test(clause));
  if (!clauses.length) return [];
  const originals = instructionClauses(instructionText(task.rawText));
  const candidates = [];
  for (const tool of registered) {
    if (tool.available === false || exactToolProhibited(task.rawText,tool.name) || prohibitedObjectOperation(task.rawText,tool)) continue;
    const words = tool.name.toLowerCase().split('__').at(-1).split(/[^a-z0-9]+/).map(word => word.replace(/s$/u,''));
    const firstVerb = words.findIndex(word => operations.some(([verb]) => word === verb));
    if (firstVerb < 0) continue;
    const verb = words[firstVerb], rest = words.slice(firstVerb+1);
    const verbPattern = operations.find(([name]) => name === verb)[1];
    const provider = words.slice(0,firstVerb).filter(w => w.length > 2 && !serviceWords.has(w));
    for (const clause of clauses) {
      if (!verbPattern.test(clause)) continue;
      const hits = resources.filter(([word,pattern]) => rest.includes(word) && pattern.test(clause));
      if (!hits.length) continue;
      const providerMatched = provider.some(word => clause.toLowerCase().includes(word));
      if (!providerMatched && !hits.some(([word])=>['draft','event','spreadsheet','issue'].includes(word))) continue;
      if (rest.some(word=>['attachment','comment','permission','label','draft','version','revision'].includes(word)
          && !hits.some(([noun])=>noun === word))) continue;
      if (originals.some(part=>negative.test(part) && verbPattern.test(part) && hits.some(([,pattern])=>pattern.test(part)))) continue;
      const read = ['get','list','search'].includes(verb);
      const effect = read ? (tool.annotations?.readOnlyHint===true && tool.annotations?.destructiveHint!==true ? 'read' : 'unknown')
        : verb==='delete' ? 'high-impact' : 'write-or-unknown';
      const phase = options.phase || options.invocationContext?.phase || (read ? 'discovery' : 'implementation');
      if (!read && ['planning','discovery','validation'].includes(phase)) continue;
      const projected = constrainCapability({id:'tool:'+tool.name,kind:'tool',name:tool.name,phase,effect,explicit:false,
        decision:'check-scope',availability:{callable:true},gates:['inspect-exact-schema-and-inputs','verify-effects-and-authorized-scope'],
        intentMatches:[verb+' '+hits.map(([word])=>word).join(' ')]},constraints,tool);
      if (!['skip','defer'].includes(projected.decision)) {
        candidates.push({card:projected,priority:hits.length*3+Number(providerMatched)*2-rest.length*0.1});
      }
      break;
    }
  }
  return candidates.sort((a,b)=>b.priority-a.priority).map(x=>x.card);
}
