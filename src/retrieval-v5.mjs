import {taskAssessment, rankSkillShortlistV4} from './advisor-v4.mjs';
import {invocationConstraints} from './invocation-constraints.mjs';
import {instructionClauses, instructionText, requestSegments, webSearchToolProhibited, imageToolPurposes} from './request-evidence.mjs';
import {inferSkillStage} from './skill-staging.mjs';
import {prohibitedDeclaredProduct, taskPurposeMatches} from './task-purpose-v4.mjs';
import {artifactPurposes, artifactRole, unrequestedSpecialization, primaryProducer} from './artifact-purpose-v5.mjs';

const asList = value => Array.isArray(value) ? value : [];
const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase().trim();
const segmenter = new Intl.Segmenter('zh', {granularity: 'word'});
const revisions = new Map();
const documentTerms = new Map();
const stop = new Set((
  'a an the and of for to by or me my from using user get how what this that with any your into all are have ' +
  'skill skills plugin plugins mcp tool tools codex agent agents api ai app system test tests task work file files ' +
  'local project software manager service design create use check improve quality support quick review update change solution ' +
  '这 那 一个 一份 可以 需要 使用 用于 工具 插件 技能 项目 任务 优化 测试 质量 案例 要求 实现 全局 解决 问题 系统 功能 ' +
  '达到 更好 东西 真的 本身 或者 最后 这些 了解 现有 过程 导致 快速 占用 状态 出现 模型 方法 分析 结果 资料 信息 ' +
  '数据 文件 内容 研究 设计 方案 修改 检查 审查 提供 版本 对比 工作 执行 创建 生成 使用 通过 希望 实际 主要 可以 ' +
  '操作 读取 输出 输入 支持 全面 完成 当前 目的 进行 思考 选择 帮助 如何 测试 视角 确定 效果 全部 自己 行业 ' +
  '时间 能力 评估 推荐 审核 导出 处理 核验 配置 深度 自动 专业 发展 学习 经验 标准 快速 工程 通用 建议 模式 核心 需求 成本 工作室'
).split(/\s+/));

// These aliases describe task objects across languages. Keep narrow concepts
// separate (e.g. a slide deck vs. a PDF). An alias matches only catalog fields.
const concepts = new Map(Object.entries({
  router: ['技能路由器', '动态路由器', 'skill router', 'skill routing', 'router-maintenance', 'router-workflow', 'dynamic-skill-router'],
  inventory: ['技能盘点', '技能库审计', '技能清单', '技能目录', 'skill inventory', 'skill stocktake', 'skill-stocktake'],
  spreadsheet: ['电子表格', '工作簿', 'xlsx', 'excel', 'spreadsheet', 'spreadsheets', 'workbook'],
  document: ['word 文档', 'word文档', 'docx', 'word document'],
  slides: ['幻灯片', '演示文稿', '课件', 'ppt', 'pptx', 'slides', 'slide', 'powerpoint', 'slide deck', 'presentation', 'presentations'],
  web: ['网站', '网页', '前端', 'frontend', 'website', 'webpage', 'landing page'],
  video: ['视频', '影片', '录屏', '录像', 'video', 'videos'],
  transcript: ['转写', '转录', '转文字', '听写', 'transcribe', 'transcription', 'transcript', 'transcripts', 'speech-to-text', 'asr'],
  captions: ['字幕', '字幕条', 'captions', 'subtitles', 'srt'],
  audio: ['音频', 'audio'], photo: ['照片', '图片', '图像', 'photo', 'image'],
  drawing: ['原理图', '电路图', 'schematic'], circuit: ['电路板', '印制板', 'pcb'],
  diagram: ['流程图', 'flowchart'], research: ['文献检索', '论文检索', '学术检索', 'academic search', 'literature search'],
  database: ['数据库', 'database'], accessibility: ['无障碍', 'accessibility'],
  movement: ['起跳', '跳跃', '跳台', '角色移动', 'platformer', 'platforming', 'jumping', 'jump', 'character movement'],
  keyboard: ['键盘', '按键', 'keyboard', 'keystroke'],
  focus: ['焦点', '读屏', '屏幕阅读器', 'screen reader', 'keyboard focus'],
  symbolmath: ['符号运算', '符号化简', '符号计算', 'symbolic mathematics', 'symbolic computation', 'computer algebra'],
  simulation: ['离散事件', '仿真队列', 'discrete event', 'discrete-event', 'queueing simulation'],
  lazy: ['惰性扫描', '惰性求值', '延迟计算', 'lazy query', 'lazy evaluation', 'lazy scanning', 'lazyframe'],
  streaming: ['流式处理', '分块读取', '超出内存', 'streaming', 'out-of-core', 'chunked reading'],
  aggregation: ['分组聚合', '分组汇总', 'groupby', 'group by', 'aggregation'],
}));
// Preserve ordinary precision for English identifiers, including names such as
// canvas vs. Canva. Latin terms match whole words, Chinese phrases match spans.
function literal(text, phrase) {
  if (!phrase || !text.includes(phrase)) return false;
  if (!/[a-z0-9]/u.test(phrase)) return true;
  let start = -1;
  while ((start = text.indexOf(phrase, start + 1)) !== -1) {
    const left = /^[a-z0-9]/u.test(phrase) && /[a-z0-9]/u.test(text[start - 1] || '');
    const right = /[a-z0-9]$/u.test(phrase) && /[a-z0-9]/u.test(text[start + phrase.length] || '');
    if (!left && !right) return true;
  }
  return false;
}

function tokens(text) {
  const found = new Set();
  const runs = text.match(/[a-z][a-z0-9]*|\p{Script=Han}{2,}/gu) || [];
  for (const run of runs) {
    const parts = /^[a-z]/u.test(run) ? [run] : Array.from(segmenter.segment(run), word => word.segment);
    for (const part of parts) {
      if (part.length < 2 || stop.has(part)) continue;
      found.add(part);
      // Common inflection differences between a class name, a family of types and a catalog title.
      if (/^[a-z]{4,}s$/u.test(part) && !/(ss|us|is)$/u.test(part)) {
        const singular = part.endsWith('ies') ? part.slice(0,-3)+'y' : part.slice(0,-1);
        if (!stop.has(singular)) found.add(singular);
      }
    }
  }
  for (const [concept, aliases] of concepts) {
    if (aliases.some(alias => literal(text, alias))) found.add('@' + concept);
  }
  return found;
}

// A declared column is data. Retain the same word wherever it is used as an
// independent task object, and leave the original request intact for scope and
// explicitly named skills.
function lexicalEvidence(active, clauses) {
  if (!/\b(?:csv|sql|sqlite)\b/u.test(active)) return active;
  const fields = new Set();
  let text = clauses.join(',');
  if (/\bcsv\b/u.test(active)) {
    text = text.replace(/(?:列名|字段名|表头|\bcolumns?\b|\bheaders?\b)\s*(?:依次|分别)?\s*(?:为|是|are|named)?\s*[:：]?\s*([a-z_]\w*(?:\s*[,、]\s*[a-z_]\w*)+)(?=\s*[,、]|$)/gu, (_, list) => {
      for (const field of list.split(/\s*[,、]\s*/u)) fields.add(field);
      return ' ';
    });
  }
  if (/\b(?:sql|sqlite)\b/u.test(active)) {
    text = text.replace(/(?:表\s*|\btable\s+)[a-z_]\w*\s*\(([^()]{1,600})\)/gu, (declaration, body) => {
      const columns = body.split(',').map(column => /^\s*([a-z_]\w*)\s+(?:text|int(?:eger)?|real|numeric|blob|boolean|date|timestamp)\b/u.exec(column));
      if (columns.some(column => !column)) return declaration;
      for (const column of columns) fields.add(column[1]);
      return ' ';
    });
  }
  if (!fields.size) return active;
  // Only erase later references with explicit column/value/grouping syntax.
  const reference = /\b([a-z_]\w*)\b(?=\s*(?:字段|列|(?:是|为)\s*(?:空|字符串)|\b(?:column|field|is (?:null|empty))\b))|(?:不同|按)\s*\b([a-z_]\w*)\b(?=\s*(?:分开|分组|汇总|排序|升序|降序))/gu;
  text = text.replace(reference, (match, value, group) => fields.has(value ?? group) ? ' ' : match);
  return text.replaceAll(',', ' ').replace(/https?:\/\/[^\s<>。，！？；]+/giu,' ');
}

// Bridge an operative Chinese instruction to English browser manuals even
// when the request contains no English identifier for that object.
const browserAction = /^(?:(?:请你?|帮我|然后|并且?|同时|接着|还要|再|实际|直接)\s*)*(?:(?:打开|启动|操作|操控|使用|切换到)\s*(?:本地|现有|当前|系统)?浏览器|在浏览器(?:中|里)\s*(?:打开|截图|展示|操作))/u;

// A changed revision can reorder or suppress records and must rebuild its
// postings. Reuse tokenization of unchanged *routing metadata*. Atomic keys
// encode the three weighted fields, never paths or a whole manual body.
function indexedFields(lead, triggers, identity) {
  const key=JSON.stringify([lead,triggers,identity]);
  if (documentTerms.has(key)) return documentTerms.get(key);
  const fields=new Map();
  for (const [value,weight] of [[lead,1],[triggers.join(' '),2],[identity,3]]) {
    for (const term of tokens(value)) fields.set(term,Math.max(fields.get(term)||0,weight));
  }
  documentTerms.set(key,fields);
  if (documentTerms.size>3200) documentTerms.delete(documentTerms.keys().next().value);
  return fields;
}

function buildIndex(index) {
  // discoverSkills computes this revision over *all* normalized metadata,
  // including availability. Fixtures without a content-addressed revision
  // must not collide across callers, host changes or in-place fixture edits.
  const revision = index?.revision;
  const cacheable = /^[a-f0-9]{16,64}$/u.test(revision || '');
  if (cacheable && revisions.has(revision)) return revisions.get(revision);
  const postings = new Map();
  const byName = new Map();
  const byProvider = new Map();
  const docs = [];
  for (const skill of asList(index?.skills ?? index)) {
    if (!skill?.id) continue;
    const names = [...new Set([skill.id, skill.nameZh, skill.name, ...asList(skill.aliases)]
      .filter(Boolean).map(normalize))];
    const bindings = asList(skill.runtimeIdentities);
    const validNames = names.filter(name => {
      const bound = bindings.filter(item => normalize(item.id) === name);
      return !bound.length || bound.some(item => item.currentHost) &&
        bound.filter(item => item.currentHost).every(item => item.available);
    });
    if (!validNames.length) continue;
    const identity = validNames.map(name => name.split(':').at(-1)).join(' ');
    const triggers = asList(skill.triggers).map(normalize).filter(Boolean);
    const lead = normalize(skill.summaryZh || skill.description).slice(0,1000);
    const fields=indexedFields(lead,triggers,identity);
    const doc = {skill, names:validNames, triggers, identity, lead, fields, phase:inferSkillStage(skill)};
    const n = docs.push(doc) - 1;
    const sources = new Set([skill.sourceId,...asList(skill.origins).filter(o=>o.enabled!==false).map(o=>o.sourceId)]);
    for (const source of sources) {
      if (!source?.startsWith('plugin:') || source==='plugin:unknown') continue;
      const provider=normalize(source.slice(7));
      if (!byProvider.has(provider)) byProvider.set(provider,[]);
      byProvider.get(provider).push(n);
    }
    for (const term of fields.keys()) {
      if (!postings.has(term)) postings.set(term, []);
      postings.get(term).push(n);
    }
    for (const name of validNames) {
      if (!byName.has(name)) byName.set(name, []);
      byName.get(name).push(n);
    }
  }
  const result = {postings, byName, byProvider, docs};
  if (cacheable) {
    revisions.set(revision, result);
    if (revisions.size > 4) revisions.delete(revisions.keys().next().value);
  }
  return result;
}

function unavailable(doc, options, disabled, visibleTools) {
  const s = doc.skill, a = s.availability || {}, host = options.host || 'codex';
  if ([a.discovered,a.readable,a.enabled,a.compatible,a.toolsAvailable].includes(false)) return true;
  if (['disabled','degraded','archived','unsupported','unverified'].includes(s.status)) return true;
  if (['unsupported','degraded'].includes(s.hostCompatibility?.[host])) return true;
  if (Array.isArray(s.compatibleHosts) && !s.compatibleHosts.includes(host)) return true;
  if (doc.names.some(name => disabled.has(name))) return true;
  if (visibleTools) {
    const needs = [...asList(s.requiredTools),...asList(s.requiresTools),...asList(s.requirements?.tools)];
    if (needs.some(name => !visibleTools.has(name))) return true;
  }
  return false;
}

function blockedByScope(doc, constraints, negative, webSearchBanned) {
  if (negative.some(clause => doc.names.some(name => literal(clause,name))) || prohibitedDeclaredProduct(doc.skill,negative)) return true;
  const primary = doc.identity + ' ' + doc.lead.slice(0,170);
  const onlineSearch = /(?:web[- ]?search|online search|search the web|search engine|联网搜|网上搜|网页搜索|互联网检索|网络检索|在线搜索)/iu.test(primary);
  const blockedChannels = asList(constraints.searchRestrictions?.prohibitedChannels);
  if (onlineSearch && (webSearchBanned || constraints.networkForbidden || constraints.sourceScopes?.includes('provided-only') ||
      blockedChannels.some(channel => ['all','remote','web'].includes(channel)))) return true;
  const toolBans = asList(constraints.searchRestrictions?.prohibitedToolSearch);
  const required = [...asList(doc.skill.requiredTools),...asList(doc.skill.requiresTools),...asList(doc.skill.requirements?.tools)];
  if (onlineSearch && required.some(tool => toolBans.includes(tool))) return true;
  if (doc.skill.requiresNetwork === true && constraints.networkForbidden) return true;
  return false;
}

const actionWords = /生成|制作|绘制|画|创建|修复|排查|开发|设计|编写|编辑|分析|查找|检索|搜索|转换|翻译|调试|检查|优化|导出|转写|拆分|合并|处理|对比|升级|审查|核实|搭建|查阅|提取|核对|计算|\b(?:build|create|make|write|edit|fix|debug|audit|check|export|convert|review|compare|transcribe|search|analy[sz]e|generate|translate|assemble|merge|split|extract|design|optimi[sz]e|calculate|upgrade)\b/iu;
const genericTopics = new Set(['@photo','@video','@web','@audio','@database','@slides','@document','@spreadsheet']);
const metaTopics = new Set(['router','@router','inventory','@inventory']);
const negation = /不要|禁止|请勿|严禁|禁用|不使用|不调用|不用|不采用|不得(?=\s*(?:使用|调用|采用|启用|加载))|\b(?:do not|never|without|avoid)\b/iu;
const future = /以后|将来|下次|届时|\b(?:later|eventually|in future)\b/iu;
const negativeTool = /(?:不要|不得|禁止|请勿|严禁|不(?:再)?|别)\s*(?:使用|调用|采用|启用|加载)|(?:禁用|不用)|\b(?:do not use|never use|without|avoid)\b/iu;

// Named objects can be quoted in ordinary prose, while source quotations and
// quoted instructions must stay inert. Accept only short noun-like titles in
// a direct object slot followed by a live instruction ("对我的“X”做审查").
function queryWithObjectNames(query) {
  let restored = String(query);
  for (const span of requestSegments(query).spans) {
    if (span.role!=='quoted-material' || span.boundary) continue;
    const inner=restored.slice(span.start+1,span.end-1);
    if (!/^[\p{L}\p{N}._:/-]{2,38}$/u.test(inner) || negation.test(inner) || actionWords.test(inner)) continue;
    const before=restored.slice(Math.max(0,span.start-35),span.start);
    const after=restored.slice(span.end,span.end+35);
    if (!/(?:对|把|将)(?:我(?:们)?的|当前的?|这个|此|本)?\s*$/u.test(before) || !actionWords.test(after)) continue;
    restored=restored.slice(0,span.start)+' '+inner+' '+restored.slice(span.end);
  }
  return restored;
}

function activeNameRequests(text, options) {
  const requests = new Set(asList(options.taskContext?.explicitSkills)
    .map(normalize).filter(name => literal(text,name)));
  for (const match of text.matchAll(/(?:\$|(?:使用|调用|启用|采用|加载)\s*|\b(?:use|invoke|apply)\s+)([a-z][a-z0-9_.:-]*|[\p{Script=Han}]{2,30}(?=\s|$))/giu)) requests.add(match[1]);
  return requests;
}

function choose(cards, limit) {
  const selected = [], hashes = new Set(), names = new Set(), covered = new Set(), explicitGroups = new Set();
  const suppliedPurposes = new Set();
  const operationBySubject = new Map();
  for (const card of cards) {
    for (const {group, phrase} of card.operations ?? []) {
      const subject = normalize(phrase).replace(/^\./u,'');
      if (!operationBySubject.has(subject)) operationBySubject.set(subject,new Set());
      operationBySubject.get(subject).add(group);
    }
  }
  for (const card of cards) {
    if (!card.namedSubject) continue;
    const operations = operationBySubject.get(card.namedSubject);
    card.purposes = operations?.size === 1 ? [...operations] : ['target:' + card.namedSubject];
  }
  const remaining = cards.sort((a,b) => b.score-a.score || Number(b.preferred)-Number(a.preferred) || a.id.localeCompare(b.id,'en'));
  const record = card => {
    hashes.add(card.hash);
    names.add(card.canonical);
    card.evidence.forEach(term => covered.add(term));
    card.purposes?.forEach(purpose => suppliedPurposes.add(purpose));
    const {id,hash,why,phase,explicit} = card;
    selected.push({id,hash,why,phase,explicit});
  };
  // Each separately named and eligible target gets its own reference. Alias
  // collisions or a plugin exposing many manuals remain a single request.
  for (const card of remaining) {
    if (!card.group || explicitGroups.has(card.group)) continue;
    explicitGroups.add(card.group);
    record(card);
  }
  while (remaining.length && selected.length < limit) {
    const marginal = card => card.score + (card.evidence.some(term => !covered.has(term)) ? 8 : 0);
    let best = 0;
    for (let i=1; i<remaining.length; i++) if (marginal(remaining[i]) > marginal(remaining[best])) best=i;
    const [card] = remaining.splice(best,1);
    if (card.group || card.hash && hashes.has(card.hash) || names.has(card.canonical)) continue;
    if (card.purposes && !card.purposes.some(purpose => !suppliedPurposes.has(purpose))) continue;
    record(card);
  }
  return selected;
}

/** Rank compact, optional manual references. No filesystem, network or model calls. */
export function retrieveSkillsV5(index, query, options={}) {
  const limit = Number.isInteger(options.limit) ? Math.max(0, Math.min(3,options.limit)) : 3;
  if (!limit || !query || !asList(index?.skills ?? index).length) return [];
  const assessment = taskAssessment(queryWithObjectNames(query),options.taskContext);
  const active = normalize(assessment.activeText).replace(/https?:\/\/[^\s<>。，！？；]+/giu,' ');
  if (!active) return [];
  const requests = activeNameRequests(active, options);
  if (options.nativeSufficient && !requests.size) return [];
  const constraints = invocationConstraints({...assessment,rawText:query}, options);
  const clauses = instructionClauses(instructionText(query)).map(normalize);
  const negative = clauses.filter(clause => negation.test(clause) && !future.test(clause))
    .map(clause => clause.slice(clause.search(negation))).filter(clause => negativeTool.test(clause));
  if (negative.some(clause=>/(?:任何|所有|一切|全部|外部)?(?:插件(?:和|及|或))?技能(?:[。！？\s]|$)|\b(?:any|all) skills?\b/iu.test(clause))) return [];
  const {docs,postings,byName,byProvider}=buildIndex(index);
  const visibleTools=Array.isArray(options.runtimeTools) ? new Set(options.runtimeTools.filter(t=>t?.available!==false).map(t=>t.name)) :
    Array.isArray(options.runtimeCapabilities?.tools) ? new Set(options.runtimeCapabilities.tools) : null;
  const disabled = new Set(asList(options.disabledSkillIds).map(normalize));
  const preferred = new Set(asList(options.preferredSkillIds).map(normalize));
  const matches = new Map();
  const add = n => {if (!matches.has(n)) matches.set(n, []); return matches.get(n);};
  const evidenceClauses = assessment.activeClauses.map(normalize);
  const operativeBrowser = evidenceClauses.some(clause => browserAction.test(clause));
  const lexical = lexicalEvidence(active,evidenceClauses) + (operativeBrowser ? ' browser' : '');
  const queryTerms = tokens(lexical);
  const purposes = artifactPurposes(evidenceClauses);
  // An initial authoring handoff has a concrete deliverable. Broader topic
  // matches remain searchable when the host asks about a later stage or gap.
  const initialAuthoring = options.kind === 'route' && purposes.length > 0;
  for (const purpose of purposes) for (const term of purpose.terms) queryTerms.add(term);
  for (const hint of asList(options.taskContext?.retrievalHints).slice(0,6)) {
    const evidence = normalize(hint.evidence);
    if (evidence.length < 2 || !evidenceClauses.some(clause => clause.includes(evidence))) continue;
    for (const alias of asList(hint.terms).slice(0,4)) {
      for (const term of tokens(normalize(alias).slice(0,80))) queryTerms.add(term);
    }
  }
  const bansCreation = instructionClauses(instructionText([options.originalRequest,query].filter(Boolean).join('\n')))
    .some(clause => !future.test(clause) && /(?:不(?:要|得|用|再)?|禁止|请勿|无需)\s*(?:实际)?(?:生图|生成|绘制|创建)(?:任何|新的?|一张)?(?:图片|图像|插画|照片)|\b(?:do not|don't|never|without)\s+(?:generat\w*|creat\w*|draw\w*)\s+(?:(?:a|an|new|any)\s+)*(?:images?|illustrations?|pictures?)\b/iu.test(clause));
  const webSearchBanned = webSearchToolProhibited(query);
  const transcriptOnly = queryTerms.has('@transcript') && !/(?:并|然后|还要|and then|also).{0,16}(?:制作|生成|剪辑|拍摄|make|produce|edit).{0,8}(?:视频|短片|video)/iu.test(active);
  if (assessment.activeClauses.some(c => /(?:文献|论文|academic papers?)/iu.test(c) && /查阅|检索|查找|搜索|调研|查证|look up|find|search/iu.test(c))) queryTerms.add('@research');
  for (const term of queryTerms) {
    const found = postings.get(term);
    if (!found) continue;
    const idf = Math.log1p((docs.length+1)/(found.length+1));
    for (const n of found) add(n).push({term,idf,weight:docs[n].fields.get(term)});
  }
  const namedDocs = new Map();
  const appNames = new Set(), providerDocs = new Map();
  for (const match of requestSegments(query).text.matchAll(/\[\$([\w.:-]+)\]\(app:\/\/([^\s)]+)\)/giu)) {
    const name=normalize(match[1]);
    if (!requests.has(name)) continue;
    appNames.add(name);
    const belonging=[...new Set([...(byProvider.get(name)||[]),...(byProvider.get(normalize(match[2]))||[])])]
      .filter(n=>!unavailable(docs[n],options,disabled,visibleTools));
    for (const n of belonging) { add(n); providerDocs.set(n,{name,unique:belonging.length===1}); }
  }
  for (const name of requests) {
    if (appNames.has(name)) continue;
    for (const n of byName.get(name)||[]) { add(n); namedDocs.set(n,name); }
  }
  const assessAction = actionWords.test(active);
  const phase = options.phase ?? options.invocationContext?.phase;
  const rareThreshold = Math.min(2.8, Math.log1p((docs.length+1)/2));
  const supportingThreshold = Math.min(1.6, rareThreshold);
  const result = [];
  const shortlist = [];
  for (const [n,hits] of matches) {
    const doc=docs[n];
    if (bansCreation && (/imagegen|text[- ]to[- ]image|generat(?:e|or|ion)[-_ ](?:image|photo)|(?:image|photo)[-_ ]generat|文生图|生图|图像生成|图片生成/u.test(doc.identity+' '+doc.lead)
        || imageToolPurposes(doc.lead).create)) continue;
    if (unavailable(doc,options,disabled,visibleTools) || blockedByScope(doc,constraints,negative,webSearchBanned)) continue;
    if (options.source && doc.skill.sourceId!==options.source && !asList(doc.skill.origins).some(o=>o.sourceId===options.source)) continue;
    const provider=providerDocs.get(n);
    if (!provider && [...appNames].some(name=>doc.names.includes(name) || literal(doc.identity,name))) continue;
    if (provider && !provider.unique && !hits.some(hit => !tokens(provider.name).has(hit.term))) continue;
    const group = namedDocs.get(n) ?? provider?.name;
    const explicit = Boolean(group);
    const role = artifactRole(doc,purposes);
    if (!explicit && unrequestedSpecialization(doc,purposes,active,role)) continue;
    if (requests.size && !explicit && doc.skill.runtimeIdentities?.some(binding => requests.has(normalize(binding.id)) && !binding.available)) continue;
    // Same meaning in both languages contributes one independent object.
    const matchedConcepts = hits.filter(h => h.term.startsWith('@'));
    const filtered = hits.filter(h => h.term.startsWith('@') || !matchedConcepts.some(c => concepts.get(c.term.slice(1)).includes(h.term)));
    const identity = filtered.filter(h => h.weight===3);
    const literalTrigger = doc.triggers.find(t => t.length >= 3 && literal(lexical,t) && tokens(t).size &&
      (/[a-z0-9]/u.test(t) || t.length >= 4));
    const exactIdentity = doc.names.find(name => name.length>=3 && !stop.has(name) && literal(lexical,name));
    const paired = taskPurposeMatches(doc.skill,{...assessment,activeText:active}).filter(p =>
      (p.group!=='paper-analysis' || !queryTerms.has('@router')) &&
      (p.group!=='presentation-work' || doc.fields.get('@slides')>=2));
    let coveredPurposes, namedSubject;
    if (initialAuthoring) {
      coveredPurposes = paired.map(match => match.group);
      if (role) coveredPurposes.push('artifact:' + role);
      // A second requested format or a catalog-declared trigger can identify
      // an independent capability outside the known authoring profiles.
      if (!coveredPurposes.length) namedSubject = exactIdentity || literalTrigger;
      if (!explicit && !coveredPurposes.length && !namedSubject) continue;
    }
    const anchored = filtered.filter(h => h.weight >= 2);
    const specific = identity.some(h => !genericTopics.has(h.term) && (h.term.startsWith('@') ||
      h.idf>1.25 && (!/\p{Script=Han}/u.test(h.term) || h.term.length>=3)));
    const primaryArtifact = identity.some(h => genericTopics.has(h.term)) && (
      /^(?:xlsx|pptx|docx|pdf|excel-auto-zh|spreadsheets?|slides|documents|frontend-design)$/u.test(normalize(doc.skill.nameZh)) ||
      [...queryTerms].filter(t=>t.startsWith('@')).length === 1 &&
        [...doc.fields].filter(([term,w])=>term.startsWith('@') && w===3).length===1);
    const multipleObjects = matchedConcepts.length>=2 && (matchedConcepts.some(h=>h.weight>=2 ||
      /\b(?:pcb|eda|schematic)\b/iu.test(doc.identity) && ['@circuit','@drawing'].includes(h.term)) ||
      queryTerms.has('@transcript') && /transcri(?:ption|be)|语音识别|语音转写/iu.test(doc.lead));
    const governanceContext=queryTerms.has('@router') && filtered.some(h=>metaTopics.has(h.term));
    const searchPurpose = queryTerms.has('@research') && doc.fields.has('@research');
    if (!explicit && transcriptOnly && matchedConcepts.some(h=>['@video','@captions','@audio'].includes(h.term)) &&
        !doc.fields.has('@transcript')) continue;
    // Format converters and source-specific slide generators require their
    // stated source. A generic request for slides alone cannot establish it.
    if (!explicit && !literalTrigger && queryTerms.has('@slides') &&
        (/(?:image2ppt|图片转|图像转|扫描件转)/u.test(doc.identity) && !queryTerms.has('@photo') && !/截图|扫描|screenshot|scan/iu.test(active) ||
         /(?:paper2ppt|论文汇报)/u.test(doc.identity) && !/论文|期刊|文献|\b(?:paper|journal|thesis)\b/iu.test(active))) continue;
    // A named library/type plus another independent object can be a concrete
    // request even when expressed entirely as symptoms or desired behavior.
    const strongObject = identity.some(anchor => !genericTopics.has(anchor.term) && anchor.idf >= rareThreshold &&
      filtered.some(h => h.term !== anchor.term && h.idf >= supportingThreshold));
    const describedOperation = filtered.some(anchor => anchor.term.startsWith('@') &&
      !genericTopics.has(anchor.term) && anchor.idf >= rareThreshold &&
      filtered.some(h => h.term !== anchor.term && !genericTopics.has(h.term) && h.idf >= supportingThreshold));
    const eligible = explicit || role || exactIdentity || literalTrigger || paired.length || strongObject || describedOperation ||
      assessAction && (specific || primaryArtifact || multipleObjects || anchored.length>=2 || governanceContext || searchPurpose);
    const evidence = filtered.sort((a,b)=>b.weight*b.idf-a.weight*a.idf).slice(0,4);
    const score = (explicit?1000:0)+(exactIdentity?36:0)+(literalTrigger?20:0)+(paired.length?24:0)+
      (governanceContext?35:0)+(searchPurpose?22:0)+(primaryArtifact?14:0)+
      (phase && (phase===doc.phase || phase==='validation' && doc.phase==='verification')?4:0)+
      evidence.reduce((sum,h)=>sum+h.weight*Math.min(h.idf,4),0);
    const why = explicit?'明确点名':role?'交付物 '+role:literalTrigger?'任务触发词 '+literalTrigger:paired.length?'动作和对象 '+paired[0].phrase:
      '任务对象 '+evidence.slice(0,2).map(h=>h.term.replace(/^@/u,'')).join('、');
    const card = {id:doc.skill.id,hash:doc.skill.contentHash??null,phase:doc.phase,explicit,group,why:why.slice(0,110),score,preferred:preferred.has(normalize(doc.skill.id)),
      role,purposes:coveredPurposes,namedSubject,operations:initialAuthoring ? paired : undefined,
      primaryProducer:role && primaryProducer(doc,role),canonical:normalize(doc.skill.nameZh||doc.skill.id)+'\n'+doc.lead, evidence:evidence.map(h=>h.term)};
    if (eligible) result.push(card);
    if (!requests.size && !appNames.size && filtered.length >= 2 &&
        filtered.some(h=>h.idf >= rareThreshold && (/^[a-z][a-z0-9]{2,}$/u.test(h.term) || h.term.startsWith('@')))) {
      shortlist.push({card, skill:doc.skill});
    }
  }
  if (shortlist.length) {
    const pool = shortlist.sort((a,b)=>b.card.score-a.card.score).slice(0,24);
    const compatibility = rankSkillShortlistV4(query,pool.map(item=>item.skill),assessment,options);
    const identityOf = card => card.hash || card.canonical;
    const oldRank = new Map(), newRank = new Map();
    for (const item of compatibility) {
      const key = identityOf(pool.find(entry=>entry.skill.id===item.skill.id).card);
      if (!oldRank.has(key)) oldRank.set(key,oldRank.size+1);
      if (oldRank.size===6) break;
    }
    for (const card of [...result].sort((a,b)=>b.score-a.score)) {
      const key = identityOf(card);
      if (!newRank.has(key)) newRank.set(key,newRank.size+1);
    }
    // If only weak, uncorroborated overlap exists, both channels abstain.
    for (const {card} of pool) {
      const key = identityOf(card);
      if (!newRank.has(key) && oldRank.get(key) === 1) result.push(card);
    }
    for (const card of result) {
      const key = identityOf(card), a=newRank.get(key), b=oldRank.get(key);
      if (!card.explicit) card.score = 1000*((a ? 1/(8+a) : 0)+(b ? 0.9/(8+b) : 0));
    }
  }
  // Prefer one capable producer for each requested output. A matched role is
  // applied after rank fusion so a coincidental term cannot outrank it again.
  const represented = new Set(), distinct = [];
  for (const card of result.sort((a,b)=>Number(Boolean(b.primaryProducer))-Number(Boolean(a.primaryProducer)) ||
    b.score-a.score || a.id.localeCompare(b.id,'en'))) {
    if (card.role && !card.explicit) {
      if (represented.has(card.role)) continue;
      represented.add(card.role);
      card.score += 300;
    }
    distinct.push(card);
  }
  return choose(distinct,limit);
}
