import { createHash, randomUUID } from 'node:crypto';
import { taskAssessment } from './advisor-v4.mjs';
import { discoverSkills } from './discovery-v4.mjs';
import { adviseCapabilities, discoverCapabilities } from './capabilities-v4.mjs';
import { invocationConstraints } from './invocation-constraints.mjs';
import { exactToolProhibited, instructionText } from './request-evidence.mjs';
import { planRecovery, useFastPath } from './recovery-v4.mjs';
import { retrieveSkillsV5 } from './retrieval-v5.mjs';
import { findOnDemand } from './on-demand-v5.mjs';
import { matchRegisteredTools } from './tool-matching-v5.mjs';
import { deriveScopeV5 } from './scopes-v5.mjs';
import { artifactPurposes } from './artifact-purpose-v5.mjs';

// Process-local to one stdio host. No prompts, runtime inventories or preferences go to disk.
const sessions = new Map();
const catalogs = new Map();
const maximumSessions = 64;
const lifetimeMs = 60 * 60 * 1000;
const union = (a = [], b = []) => [...new Set([...a, ...b])];

function intersectScope(base = {}, current = {}) {
  const scope = {...base, ...current};
  for (const key of ['readOnly', 'networkForbidden', 'preserveInputs']) {
    if (base[key] || current[key]) scope[key] = true;
  }
  if (['read', 'plan'].includes(base.mode)) scope.readOnly = true;
  if (base.allowedActions && current.allowedActions) {
    scope.allowedActions = base.allowedActions.filter(action => current.allowedActions.includes(action));
  }
  const scopes = union(base.sourceScopes, current.sourceScopes);
  for (const value of [base.sourceScope, current.sourceScope]) if (value && !scopes.includes(value)) scopes.push(value);
  if (scopes.length) scope.sourceScopes = scopes;
  if (base.searchRestrictions || current.searchRestrictions) {
    scope.searchRestrictions = {};
    for (const key of ['prohibitedChannels', 'prohibitedToolSearch']) {
      scope.searchRestrictions[key] = union(base.searchRestrictions?.[key], current.searchRestrictions?.[key]);
    }
  }
  return scope;
}

function visibleScope(constraints) {
  const scope = {};
  for (const key of ['mode', 'readOnly', 'networkForbidden', 'preserveInputs', 'sourceScopes', 'allowedActions', 'searchRestrictions']) {
    if (constraints[key] != null && constraints[key] !== false) scope[key] = constraints[key];
  }
  return scope;
}

// Recover the scope of plain task-wide bans even when the host supplies no structured hints.
// Conditional or section-specific restrictions are passed by the host per invocation.
function globalSearchScope(text) {
  const clauses = instructionText(text).replace(/https?:\/\/[^\s。，；！？]+/giu, ' ')
    .split(/[。！？；;\n]+/u)
    .filter(clause=>!/(?:若|如果|除非|仅在|第[一二三]部|本段|本节|这部分|这一节|这一段|此阶段|unless|only if|section|part \d)/iu.test(clause))
    .map(clause=>clause.split(/例如|举例|比如|for example|e\.g\./iu)[0]);
  const networkBan = clauses.some(clause=>/(?:禁止|禁用|不得|不允许|不准|不可|不能|不要|不进行)\s*(?:任何|全部|所有|一切)?\s*(?:(?:网络|外网|互联网|外部网络|远程网络)(?:访问|连接|请求|调用)|(?:访问|连接)(?:外网|互联网|外部网络))|\b(?:no|without|prohibit(?:ed)?|forbid(?:den)?)\s+(?:any\s+|all\s+)?(?:network|internet)\s+(?:access|requests?|connections?)\b/iu.test(clause));
  const remoteBan = clauses.some(clause => /(?:禁止|不得|不要|不允许|不可|不能|不做)\s*(?:任何|所有|一切)?\s*(?:远程|在线|联网|网络)(?:检索|搜索)|(?:no|never|do not|don't|without)\s+(?:any\s+)?(?:remote|online|internet|web-based)\s+search/iu.test(clause));
  return {...(networkBan ? {networkForbidden:true} : {}), ...(remoteBan ? {searchRestrictions:{prohibitedChannels:['remote']}} : {})};
}

// Recovery queries have a channel and a search string, but no account,
// repository, calendar, URL or domain filter. A broad network permission
// alone cannot faithfully represent a source-specific read.
function recoverySources(text,raw=text) {
  const channels=new Set();
  const clauses=taskAssessment(text).activeClauses;
  const restrictedResource=clauses.some(clause=>/(?:我的|我提供的|给定的?|给出的?|指定的?|这[个份]|此|私有|公司内部|团队内部)\s*(?:[\w.-]+\s*){0,2}(?:仓库|项目|组织|日历|邮箱|文件|链接|网址|网站|域名|工单|账号)|\b(?:my|private|provided|given|specified|this|designated)\s+(?:(?:github|google|outlook)\s+)?(?:repository|repo|org|account|calendar|mailbox|file|url|domain|site)\b/iu.test(clause))
    || clauses.some(clause=>/(?:我给的|我提供的?|随附的?|指定的?|给定的?)\s*(?:这?[一二三四五两几\d]+[份篇项条个])?(?:公开)?(?:资料|附件|论文|文献|来源|数据|材料)/iu.test(clause))
    || /https?:\/\/[^\s<>]+/iu.test(instructionText(raw));
  if (restrictedResource) return {channels,bounded:true};
  let webPurpose;
  for (const clause of clauses) {
    const searches=/查阅|调研|查证|查找|查询|检索|搜索|搜集|搜寻|搜一下|寻找|(?:仓库|商店|市场|网上)找|\b(?:research|consult|search|look up|look for|find)\b/iu.test(clause);
    if (!searches) continue;
    if (/\bgithub\b/iu.test(clause) && /(?:公开|开源).{0,8}(?:仓库|项目)|\b(?:public|open.source)\s+(?:(?:github|git)\s+)?(?:repositories|repos|projects)\b/iu.test(clause)) channels.add('repositories');
    if (/插件(?:市场|商店)|\bplugin marketplace\b/iu.test(clause)) channels.add('marketplace');
    if (/公开(?:互联网|网络|网页)|(?:全网|网上|联网)(?:检索|搜索)|(?:检索|搜索)(?:整个)?互联网|\b(?:public web|open web|search the web|search the internet)\b/iu.test(clause)) channels.add('web');
    // "查阅最新公开资料" expressly calls for public research. A named host,
    // account, supplied paper or designated set cannot be mapped to open web.
    const openResearch=/公开(?:的)?(?:资料|数据|文献|报道|研究|来源|信息)|\bpublic(?:ly available)? (?:sources?|data|research|publications?|information)\b/iu.test(clause);
    const namedSource=/(?:仅|只)(?:限|在|从|访问)|(?:在|从)\s*(?:github|gitlab|google|outlook|[^\s，。]{1,12}(?:网站|官网|网站上|数据库|档案馆))|\bon (?:github|gitlab)\b/iu.test(clause);
    if (openResearch && !namedSource) {
      channels.add('web');
      webPurpose=clauses.some(c=>/一手(?:研究|论文|文献)|(?:原始|首发)(?:论文|研究)|\bprimary (?:research|papers?|studies)\b/iu.test(c))
        ? 'primary research papers and original sources' : 'public primary sources';
    }
  }
  const bounded=channels.size>0 || clauses.some(c=>/(?:在|从|查阅|查看|读取|核对)\s*(?:[\w.-]+\s*)?(?:github|gitlab|google|outlook|日历|邮箱|仓库|官网|文档)|\b(?:github|gitlab|calendar|mailbox)\b/iu.test(c));
  return {channels,bounded,webPurpose};
}

function recoveryAdvice(plan, constraints, networkConfirmed, originalSource, currentSource) {
  if (!plan.triggered) return undefined;
  // Use separately filtered concrete channels. Free-form V4 steps can mention
  // remote lookup even after a specific search channel has been ruled out.
  const restricted = constraints.networkForbidden || Boolean(constraints.sourceScopes?.length)
    || constraints.allowedActions && !constraints.allowedActions.some(action=>['read','search'].includes(action));
  const queries = restricted || !networkConfirmed ? [] : (plan.searchQueries ?? [])
    .filter(item => plan.searchTools?.[item.channel] && originalSource.channels.has(item.channel)
      && (!currentSource.bounded || currentSource.channels.has(item.channel))
      && (item.channel!=='repositories' || /(?:^|__)github(?:__|_)search_(?:repositories|repos)$/iu.test(plan.searchTools.repositories)))
    .map(item => {
      const purpose=item.channel==='web' && (currentSource.webPurpose || originalSource.webPurpose);
      const query=purpose && plan.capabilityNeed ? plan.capabilityNeed+' '+purpose : item.query;
      return {channel:item.channel,tool:plan.searchTools[item.channel],query};
    });
  return {reason:plan.reason, checks:['inspect-permitted-evidence', ...(!restricted && !queries.length ? ['host-check-current-source-scope'] : []), 'verify-original-acceptance'],
    ...(queries.length ? {queries} : {})};
}

function toolAdvice(task, options, constraints) {
  const inventory = options.capabilityIndex ?? discoverCapabilities(options);
  const result = adviseCapabilities(task, {...options, capabilityIndex:inventory, capabilityLimit:10});
  const visibleNames = new Set(inventory.capabilities.filter(entry => entry.kind==='tool' && entry.callable===true).map(entry => entry.name));
  const prior = new Map(result.candidates.map(card=>[card.name,card]));
  const directMatches = matchRegisteredTools(task, options, constraints)
    .filter(card=>{
      if (!visibleNames.has(card.name)) return false;
      const earlier = prior.get(card.name);
      if (!earlier || !['skip','defer'].includes(earlier.decision)) return true;
      return earlier.decision==='defer' && card.decision==='inspect-schema-only'
        && earlier.gates.includes('read-effects-unverified')
        && !earlier.gates.some(gate=>['different-specified-provider','action-not-allowed-by-host','different-task-phase'].includes(gate));
    });
  const consultations = (result.capabilityConsultations ?? []).filter(card =>
    ['consult','check-scope'].includes(card.decision) && card.availability?.callable === true)
    .map(card => ({...card, id:'tool:'+card.name, kind:'tool', explicit:true,
      intentMatches:['host-matched-evidence'], phase:options.phase || 'discovery'}));
  const relevant = [...consultations, ...directMatches, ...result.candidates].filter(card => visibleNames.has(card.name) && card.kind === 'tool'
    && !['defer','skip','discover-first'].includes(card.decision)
    && card.availability?.callable === true
    && (card.explicit || card.intentMatches?.length || task.activeText.includes(card.name)));
  const chosen = relevant.filter((card,i) => card.explicit && relevant.findIndex(other => other.name === card.name) === i);
  for (const card of relevant) {
    if (!chosen.some(chosenCard => chosenCard.name === card.name) && chosen.length < 3) chosen.push(card);
  }
  return chosen.map(card => ({
    id:card.id, name:card.name, state:'visible', decision:card.decision,
    why:card.intentMatches?.join(', ') || 'requested tool', phase:card.phase,
    explicit:card.explicit || undefined, checks:card.gates.filter(gate => !['confirm-task-benefit','inspect-exact-schema-and-inputs',
      'respect-current-user-authorization'].includes(gate)),
  }));
}

function assessRoute(query, original, options, routeId, kind) {
  if (typeof query !== 'string' || !query.trim() || query.length > 65536) {
    throw new TypeError('V5 requires a nonempty request of at most 65536 characters');
  }
  const segment = deriveScopeV5(original,{sections:options.sections,sectionId:options.sectionId});
  const stageScope = query === original ? segment : deriveScopeV5(query);
  if (segment.status !== 'ready' || stageScope.status !== 'ready') {
    return {contractVersion:5,routeId,status:'scope-selection-required',mode:'scope-check',skills:[],tools:[],
      constraints:visibleScope(invocationConstraints({}, {invocationContext:intersectScope(intersectScope(segment.taskScope,stageScope.taskScope),
        intersectScope(options.taskScope,options.invocationContext))})),
      reason:'Host must identify the applicable portion of the original request before suggesting a business action.'};
  }
  if (options.sectionId && query === original) query = segment.effectiveText;
  const originalEvidence = options.sectionId ? segment.effectiveText : original;
  const evidenceText = query === originalEvidence ? originalEvidence : originalEvidence + '\n' + query;
  const task = {...taskAssessment(query, options.taskContext), rawText:evidenceText};
  const applicableText = query === originalEvidence ? segment.effectiveText : stageScope.effectiveText;
  const liveAssessment = applicableText.trim() === query.trim() ? task : taskAssessment(applicableText);
  task.inferredConstraints = liveAssessment.inferredConstraints ?? {readOnly:liveAssessment.readOnly};
  task.readOnly = liveAssessment.readOnly;
  const phase = options.phase || options.invocationContext?.phase;
  const taskWideText = segment.taskText;
  const initialTask = taskWideText.trim() === query.trim() ? task : {...taskAssessment(taskWideText), rawText:taskWideText};
  const initialScope = visibleScope(invocationConstraints(initialTask));
  const rawScope = intersectScope(intersectScope(initialScope, globalSearchScope(taskWideText)),segment.effectiveScope);
  const currentScope = intersectScope(options.taskScope, options.invocationContext);
  const followup = stageScope.effectiveScope;
  const invocationContext = {...intersectScope(intersectScope(intersectScope(rawScope, globalSearchScope(query)),followup), currentScope),
    ...(phase ? {phase} : {})};
  const instructions = instructionText(evidenceText);
  const explanationRequested = /(?:只(?:需|要)?|仅(?:需|要)?)\s*(?:用文字|简要|口头|写一段)?\s*(?:写|说明|解释|评述|评价|评论|比较|讨论|讲解|分析)|\bonly (?:explain|assess|describe|compare|discuss)\b/iu.test(instructions);
  const productRequested = /(?:另存为|另行创建|另外生成|另外制作|另附|同时生成|同时制作|交付.{0,12}(?:文件|成品)|\bsave as\b)/iu.test(task.activeText);
  const manualRequested = /(?:查阅|阅读|参考|使用|consult)\s*.{0,18}(?:手册|技能|skill|manual)/iu.test(task.activeText);
  const excludesAction = /(?:不(?:要|得|准|许|需|用)?|禁止|请勿|无须|无需)\s*(?:实际)?(?:运行|调用|启动|使用|制作|渲染|导出|生成|发送|发信|执行|改动|更改|发布)|without (?:running|using|sending|rendering|creating|publishing)|\bdo not (?:send|execute|publish)\b/iu.test(instructions);
  const paperOnly = explanationRequested && excludesAction && !productRequested && !manualRequested;
  if (paperOnly) invocationContext.readOnly = true;
  const scopeOptions = {invocationContext, recoveryContext:options.recoveryContext, taskContext:options.taskContext,
    runtimeTools:options.runtimeTools, runtimeCapabilities:options.runtimeCapabilities};
  const constraints = invocationConstraints(task, scopeOptions);
  const recovery = planRecovery(task, scopeOptions);
  const fast = !task.explicitSkills.length && !options.taskContext?.explicitSkills?.length
    && !options.taskContext?.capabilityRequests?.length
    && (paperOnly || kind === 'route' && useFastPath(task, options, recovery));
  const result = {contractVersion:5, routeId, mode:fast ? 'native' : 'consult', skills:[], tools:[],
    constraints:visibleScope(constraints)};
  if (!fast) {
    if (!constraints.readOnly && !options.nativeSufficient && !['tools','recovery'].includes(kind) &&
        (!phase || ['auto','implementation','validation','delivery'].includes(phase))) {
      const fixedPages = /单页|一页|分页|页数|[一二三四五六七八九十\d]+\s*页|\b(?:single[- ]page|one[- ]page|page count|\d+ pages?)\b/iu.test(task.activeText);
      const checks=artifactPurposes(task.activeClauses).map(purpose=>
        purpose.key === 'word' && fixedPages && process.platform === 'win32'
          ? '用 Word 重开核对原件页数、末行和导出版。桌面宿主可运行路由器 scripts/check-word-layout.ps1。'
          : purpose.check).slice(0,2);
      if (checks.length) result.deliveryChecks=checks;
    }
    const scoped = {...options, invocationContext, routeId, useFeedback:false,
      nativeSufficient:recovery.triggered ? false : options.nativeSufficient};
    if (kind !== 'tools' && kind !== 'recovery') {
      const index = options.index ?? discoverSkills(scoped);
      result.catalogRevision = index.revision;
      if (index.revision && /^[a-f\d]{16,64}$/i.test(index.revision)) {
        catalogs.delete(index.revision);
        catalogs.set(index.revision, index);
        if (catalogs.size > 3) catalogs.delete(catalogs.keys().next().value);
      }
      result.skills = retrieveSkillsV5(index, query, {...scoped, phase, kind:recovery.triggered ? 'recovery' : kind, originalRequest:originalEvidence})
        .filter(card => !exactToolProhibited(evidenceText, card.id) && !exactToolProhibited(evidenceText, card.id.split(':').at(-1)));
    }
    if (kind !== 'skills' && kind !== 'recovery') {
      result.tools = toolAdvice(task, scoped, constraints);
      const candidates = findOnDemand(task, scoped, constraints);
      if (candidates === null) result.inventoryWarnings = ['on-demand-catalog-unavailable'];
      else if (candidates.length) result.onDemand = candidates;
    }
    // Prefer one representative of each useful kind before showing close alternatives.
    if (kind === 'route' || kind === 'all') {
      const groups = [result.skills, result.tools, result.onDemand ?? []];
      const chosen = new Set(groups.flat().filter(card => card.explicit));
      for (const group of groups) if (chosen.size < 3 && group.length) chosen.add(group[0]);
      for (const card of groups.flat()) if (chosen.size < 3) chosen.add(card);
      result.skills = result.skills.filter(card => chosen.has(card));
      result.tools = result.tools.filter(card => chosen.has(card));
      if (result.onDemand) {
        result.onDemand = result.onDemand.filter(card => chosen.has(card));
        if (!result.onDemand.length) delete result.onDemand;
      }
    }
    if (!result.skills.length && !result.tools.length && !result.onDemand?.length && !recovery.triggered) result.mode = 'native';
  }
  if (recovery.triggered) {
    const selected=options.sections?.find(s=>s.id===options.sectionId);
    const sourceRaw=selected?original.slice(selected.start,selected.end):original;
    const originalSource=recoverySources(segment.effectiveText,sourceRaw);
    const currentSource=query===originalEvidence?originalSource:recoverySources(stageScope.effectiveText,query);
    result.recovery=recoveryAdvice(recovery,constraints,
      options.recoveryContext?.networkAllowed===true || constraints.allowedActions?.includes('network')===true,originalSource,currentSource);
  }
  return result;
}

function remember(id, state) {
  const now = Date.now();
  for (const [key, item] of sessions) if (item.expires <= now) sessions.delete(key);
  sessions.delete(id);
  if (sessions.size >= maximumSessions) sessions.delete(sessions.keys().next().value);
  sessions.set(id, {...state, expires:now + lifetimeMs});
}

function manualPins(result) {
  return new Map(result.skills.filter(skill => skill.hash).map(skill => [skill.id, skill.hash]));
}

// A model can name the selected skill without retransmitting its SHA-256.
// Only the current advice in this process, host and project can supply a pin.
export function routeManualPin(routeId, name, options = {}) {
  const state = sessions.get(routeId);
  if (!state || state.expires <= Date.now() || (options.host ?? 'generic') !== state.host ||
      options.projectRoot !== state.projectRoot) return {found:false,reason:'context-required'};
  const hash = state.manualPins.get(name);
  return hash ? {found:true,hash} : {found:false,reason:'skill-not-in-current-advice'};
}

// Request keys are scoped to a single host process and project. Hash all
// caller-supplied selection inputs, including live availability, but allow
// a client to retry in another presentation format after a lost response.
function initialRequestDigest(query, options) {
  const {requestKey, v5Output, includeAgentContext, ...inputs} = options;
  inputs.host ??= 'generic';
  const encoded = JSON.stringify([query, inputs], (_, value) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      if (![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
        throw new TypeError('V5 requestKey requires JSON-compatible routing inputs.');
      }
      return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
    }
    if (typeof value === 'function' || typeof value === 'symbol' || (typeof value === 'number' && !Number.isFinite(value))) {
      throw new TypeError('V5 requestKey requires JSON-compatible routing inputs.');
    }
    return value;
  });
  return createHash('sha256').update(encoded).digest('hex');
}

export function routeTaskV5(query, options = {}) {
  let requestDigest;
  if (options.requestKey !== undefined) {
    if (typeof options.requestKey !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(options.requestKey)) {
      throw new TypeError('Invalid V5 requestKey; use a unique host turn identifier (1–128 ASCII letters, digits, dots, underscores, colons or hyphens).');
    }
    requestDigest = initialRequestDigest(query, options);
    for (const [routeId, state] of sessions) {
      if (state.expires <= Date.now() || state.host !== (options.host ?? 'generic') ||
          state.projectRoot !== options.projectRoot || state.requestKey !== options.requestKey) continue;
      if (state.requestDigest !== requestDigest) throw new Error('request-key-conflict: use a new key for a different request, scope or inventory.');
      // A late initial retry must never revive pins or advice from an earlier stage.
      if (!state.initialAdvice) return {contractVersion:5, routeId, status:'already-continued', skills:[], tools:[],
        reason:'Reuse the current stage of this route.'};
      return structuredClone(state.initialAdvice);
    }
  }
  const routeId = randomUUID();
  const result = assessRoute(query, query, options, routeId, 'route');
  const retryState = requestDigest ? {requestKey:options.requestKey, requestDigest, initialAdvice:structuredClone(result)} : {};
  remember(routeId, {...retryState, original:query, manualPins:manualPins(result), sections:structuredClone(options.sections), catalogRevision:result.catalogRevision, taskScope:structuredClone(options.taskScope ?? {}),
    host:options.host ?? 'generic', projectRoot:options.projectRoot, preferredSkillIds:[...(options.preferredSkillIds ?? [])],
    disabledSkillIds:[...(options.disabledSkillIds ?? [])]});
  return result;
}

export function continueTaskV5(query, options = {}, kind = 'all') {
  const state = sessions.get(options.routeId);
  if (!state || state.expires <= Date.now()
      || (options.host && options.host !== state.host)
      || (options.projectRoot && options.projectRoot !== state.projectRoot)) {
    return {contractVersion:5,routeId:options.routeId,status:'context-required',skills:[],tools:[],
      reason:'Start a new V5 route in the current host with the complete current user request and its task-level restrictions.'};
  }
  // Only a host-supplied complete replacement user request can reset task-wide
  // scope. Phase-local restrictions always expire after their call.
  const original = options.revisedRequest ?? state.original;
  const global = options.revisedRequest ? (options.taskScope ?? {}) : intersectScope(state.taskScope, options.taskScope);
  const preferredSkillIds = options.preferredSkillIds ?? state.preferredSkillIds;
  const disabledSkillIds = options.revisedRequest ? (options.disabledSkillIds ?? []) : union(state.disabledSkillIds,options.disabledSkillIds);
  const sections = options.sections ?? (options.revisedRequest ? undefined : state.sections);
  const scoped = {...options, sections, host:state.host, projectRoot:state.projectRoot, taskScope:global, preferredSkillIds,disabledSkillIds};
  // An explicit echo pins only this route's earlier snapshot. A newly supplied inventory wins.
  if (!options.index && options.catalogRevision && options.catalogRevision === state.catalogRevision
      && options.runtimeSkills === undefined && !options.force && !options.sources && !options.registry) {
    scoped.index = catalogs.get(state.catalogRevision);
  }
  const result = assessRoute(query, original, scoped, options.routeId, kind);
  remember(options.routeId, {...state, initialAdvice:undefined, original, manualPins:manualPins(result), sections:structuredClone(sections), catalogRevision:result.catalogRevision ?? state.catalogRevision,
    taskScope:structuredClone(global), preferredSkillIds:[...preferredSkillIds], disabledSkillIds:[...disabledSkillIds]});
  return result;
}

// A closed vocabulary only. Never log task text, paths or runtime identifiers.
export function explainEmptyV5(result) {
  if ([result.skills, result.tools, result.onDemand].some(rows => rows?.length)) return [];
  if (result.status === 'context-required') return ['缺少有效的路由上下文'];
  if (result.status === 'scope-selection-required') return ['尚未选择任务范围'];
  if (result.status) return ['本轮没有新的候选结果'];
  if (result.recovery) return ['恢复流程未提供可用候选'];
  const missing = [];
  if (result.inventoryWarnings?.includes('on-demand-catalog-unavailable')) missing.push('按需目录不可读');
  if (result.catalogRevision) missing.push('当前范围内未返回匹配的技能');
  else if (result.mode === 'native') missing.push('原生路径未返回外部能力，不代表本机未安装');
  if (result.constraints?.networkForbidden) missing.push('当前范围不允许联网');
  return missing.length ? missing : ['未返回可用候选，检查当前工具清单与范围'];
}

export function formatAgentContextV5(result) {
  const lines = [`[动态技能路由器] V5 ${result.routeId} ${result.status || result.mode}`];
  if (result.reason) lines.push(result.reason);
  for (const reason of explainEmptyV5(result)) lines.push('诊断 '+reason);
  for (const item of result.skills) lines.push(`skill ${item.id} · ${item.why} · ${item.hash ?? ''}`);
  for (const item of result.tools) lines.push(`tool ${item.name} · ${item.decision} · ${item.why} · ${item.checks.join(', ')}`);
  for (const item of result.onDemand ?? []) lines.push(`catalog-only ${item.id} · ${item.why} · verify before host lease`);
  if (result.inventoryWarnings?.length) lines.push(result.inventoryWarnings.join(', '));
  if (Object.keys(result.constraints ?? {}).length) lines.push(JSON.stringify(result.constraints));
  if (result.recovery) lines.push(JSON.stringify(result.recovery));
  return lines.join('\n');
}

/** Model-visible advice. The calling host retains full pins and inventory metadata. */
export function formatModelAdviceV5(result, {includeRouteId = true} = {}) {
  const lines = [];
  if (includeRouteId) lines.push(`[动态技能路由器] ${result.routeId}`);
  if (result.status || result.reason) lines.push([result.status, result.reason].filter(Boolean).join(' · '));
  for (const card of result.skills) lines.push(`Skill ${card.id} · ${card.phase} · ${card.why}`);
  for (const card of result.tools) {
    lines.push([card.name,card.phase,card.decision,card.why,...card.checks].filter(Boolean).join(' · '));
  }
  for (const card of result.onDemand ?? []) lines.push(`仅目录可见 ${card.id} · ${card.why} · 启用前核实`);
  if (result.inventoryWarnings?.includes('on-demand-catalog-unavailable')) lines.push('按需能力目录暂不可读，可继续使用当前可用能力');
  if (result.deliveryChecks?.length) lines.push('验收 '+result.deliveryChecks.join(' '));
  if (Object.keys(result.constraints ?? {}).length) lines.push('约束 '+JSON.stringify(result.constraints));
  if (result.recovery) lines.push('恢复 '+JSON.stringify(result.recovery));
  if (!result.status && result.mode === 'native') lines.push('原生处理');
  return lines.join('\n');
}
