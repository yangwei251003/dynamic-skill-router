#!/usr/bin/env node
import fs from 'node:fs';
import { routeTask, formatAgentContext, getSkillByAlias } from './router.mjs';
import { routeTaskV4, formatAgentContextV4, searchSkills, taskAssessment } from './advisor-v4.mjs';
import {routeTaskV5, continueTaskV5, formatAgentContextV5, formatModelAdviceV5} from './advisor-v5.mjs';
import {formatHostAdviceV5} from './host-dispatch-v5.mjs';
import { discoverCapabilities, adviseCapabilities } from './capabilities-v4.mjs';
import {planRecovery} from './recovery-v4.mjs';
import { discoverSkills, resolveDiscoveredSkill, refreshIndex } from './discovery-v4.mjs';
import { loadRegistry, validateRegistry } from './registry.mjs';
import { ROUTER_VERSION } from './version.mjs';
import { planWorkItems } from './work-planner.mjs';
import { recordOutcomeV4 } from './feedback-v4.mjs';

const [command = 'help', ...args] = process.argv.slice(2);
const output = value => process.stdout.write(typeof value === 'string' ? value+'\n' : JSON.stringify(value,null,2)+'\n');
const continuationKinds = new Map([['search','skills'],['search-capabilities','tools'],['recover','recovery']]);
function parse(values) {
  const words=[],options={}; let contextMode=false,jsonInput=false;
  const strings={'--host':'host','--profile':'qualityProfile','--current-model':'currentModel','--project-root':'projectRoot','--route-id':'routeId','--source':'source','--domain':'domain','--phase':'phase','--output':'outputPath','--routing-mode':'routingMode'};
  const numbers={'--slots':'availableAgentSlots','--contract-version':'contractVersion','--limit':'limit'};
  for(let i=0;i<values.length;i++){
    const v=values[i];
    if(v==='--context') contextMode=true;
    else if(v==='--model-context') options.v5Output='model';
    else if(v==='--host-context') options.v5Output='host';
    else if(v==='--input-json') jsonInput=true;
    else if(v==='--native-sufficient') options.nativeSufficient=true;
    else if(v==='--dry-run') Object.assign(options,{dryRun:true,autoSync:false,writeLog:false});
    else if(v==='--no-feedback') options.useFeedback=false;
    else if(v==='--no-parallel') options.parallelAgents=false;
    else if(v==='--no-model-override') options.modelOverride=false;
    else if(v==='--models') options.availableModels=(values[++i]||'').split(',').filter(Boolean);
    else if(strings[v]||numbers[v]){
      const value=values[++i]; if(value===undefined) throw new Error('Missing value for '+v);
      options[strings[v]||numbers[v]]=numbers[v]?Number(value):value;
    } else if(v.startsWith('--')) throw new Error('Unknown option '+v);
    else words.push(v);
  }
  if(options.contractVersion!=null&&![3,4,5].includes(options.contractVersion)) throw new Error('contractVersion must be 3, 4 or 5');
  return {query:words.join(' ').trim(),options,contextMode,jsonInput};
}
try {
  if(command==='session-v5'){
    // The batch shares one in-memory route. Independent CLI processes cannot implicitly share task restrictions.
    const calls=JSON.parse(fs.readFileSync(0,'utf8'));
    if(!Array.isArray(calls)||!calls.length||calls.length>64)throw new Error('Expected 1 to 64 calls');
    const [initial,...stages]=calls;
    const result=routeTaskV5(initial.query,initial.options);
    output([result,...stages.map(call=>{
      const kind = call.command === undefined ? 'all' : continuationKinds.get(call.command);
      if (!kind) throw new Error('Unsupported V5 session command');
      return continueTaskV5(call.query,{...call.options,routeId:result.routeId},kind);
    })]);
  }else if(command==='report-outcome'){
    if(args.some(arg=>!['--input-json','--dry-run'].includes(arg)) || new Set(args).size!==args.length)
      throw new Error('report-outcome accepts only --input-json and --dry-run; provide a V4 JSON record on stdin');
    let value;
    try { value=JSON.parse(fs.readFileSync(0,'utf8')); }
    catch { throw new Error('report-outcome requires a valid JSON object on stdin'); }
    const result=recordOutcomeV4(value,{dryRun:args.includes('--dry-run')});
    output(result); if(!result.recorded&&!result.dryRun) process.exitCode=1;
  }else if(command==='plan-agents'){
    const input=JSON.parse(fs.readFileSync(args[0]||0,'utf8')); output(planWorkItems(input.workItems,input.options));
  }else if(['route','plan','search','resolve','list','health','coverage','refresh-index','capabilities','search-capabilities','recover'].includes(command)){
    const parsed=parse(args); let {query,options}=parsed;
    if(parsed.jsonInput){const envelope=JSON.parse(fs.readFileSync(0,'utf8'));query=envelope.query||query;options={...envelope.options,...options};}
    if (['host','model'].includes(options.v5Output) && (options.contractVersion !== 5 || !['route','plan'].includes(command))) {
      throw new Error(`--${options.v5Output}-context needs route or plan with --contract-version 5`);
    }
    // Match the MCP default when a real model ID makes V4 calibration possible.
    // Unknown models cannot match trusted observations, so avoid a needless
    // feedback-file read in that case; an explicit --no-feedback always wins.
    if (options.useFeedback === undefined && typeof options.currentModel === 'string' && options.currentModel.trim()
        && (command === 'search' || (['route','plan'].includes(command) && options.contractVersion === 4))) {
      options.useFeedback = true;
    }
    if(options.contractVersion===5 && continuationKinds.has(command)){
      query||=fs.readFileSync(0,'utf8').trim();
      if(!options.routeId)throw new Error('Continuation requires a V5 routeId');
      output(continueTaskV5(query,options,continuationKinds.get(command)));
    }else if(command==='recover'){
      query||=fs.readFileSync(0,'utf8').trim();if(!options.routeId)throw new Error('recover requires --route-id');
      output({routeId:options.routeId,...planRecovery({...taskAssessment(query,options.taskContext),rawText:query},options)});
    }else if(command==='capabilities'){
      output(discoverCapabilities(options));
    }else if(command==='search-capabilities'){
      query||=fs.readFileSync(0,'utf8').trim();if(!options.routeId)throw new Error('search-capabilities requires --route-id');
      output({routeId:options.routeId,...adviseCapabilities({...taskAssessment(query,options.taskContext),rawText:query},options),recoveryPlan:planRecovery({...taskAssessment(query,options.taskContext),rawText:query},options)});
    }else if(command==='route'||command==='plan'){
      query||=fs.readFileSync(0,'utf8').trim(); const v4=options.contractVersion===4;
      if(options.contractVersion===5){
        const result=routeTaskV5(query,options);
        if (options.v5Output === 'host') {
          const advice = formatHostAdviceV5(result,{includeRouteId:false,nativeSufficient:options.nativeSufficient});
          if (advice) output(advice);
        } else if (options.v5Output === 'model') output(formatModelAdviceV5(result));
        else output(parsed.contextMode?formatAgentContextV5(result):result);
      }else{
      const result=v4?routeTaskV4(query,options):routeTask(query,options);
      output(command==='plan'?result.coordination:parsed.contextMode?(v4?formatAgentContextV4(result):formatAgentContext(result)):result);
      }
    }else if(command==='search'){
      query||=fs.readFileSync(0,'utf8').trim(); if(!options.routeId) throw new Error('search requires --route-id from the initial route');
      output(searchSkills(query,options));
    }else if(command==='coverage'){
      const index=discoverSkills(options); output({routerVersion:ROUTER_VERSION,revision:index.revision,count:index.skills.length,coverage:index.coverage,errors:index.errors});
    }else if(command==='refresh-index'){
      output(options.dryRun?discoverSkills(options):refreshIndex(options));
    }else if(command==='resolve'){
      if(options.contractVersion>=4) output(resolveDiscoveredSkill(query,discoverSkills(options)));
      else {const skill=getSkillByAlias(query);output(skill?{id:skill.id,nameZh:skill.nameZh,path:skill.path,summaryZh:skill.summaryZh}:{found:false});}
    }else if(options.contractVersion>=4){
      const index=discoverSkills(options);output(command==='list'?index.skills:{routerVersion:ROUTER_VERSION,contractVersion:options.contractVersion,revision:index.revision,count:index.skills.length,coverage:index.coverage,errors:index.errors,ok:index.errors.length===0});
    }else{
      const registry=loadRegistry();output(command==='list'?registry.skills.map(({id,nameZh,category,status,summaryZh,path})=>({id,nameZh,category,status,summaryZh,path})):{routerVersion:ROUTER_VERSION,schemaVersion:registry.schemaVersion,...validateRegistry(registry),router:'ok'});
    }
  }else output('skill-router session-v5 (stdin: JSON array of {query,options}) | route <任务或stdin> --contract-version 5 --host codex --context | search <任务或stdin> --route-id ID | capabilities | search-capabilities <任务或stdin> --route-id ID | coverage | refresh-index [--output PATH] | resolve NAME --contract-version 4 | list | health | report-outcome [--dry-run] (stdin: V4 JSON，仅提供必要证据，不自动记录原始请求) | plan-agents JSON。--input-json 从 stdin 读取 {query,options}。省略 contract-version 保留 V3。');
}catch(error){process.stderr.write('[dynamic-skill-router] '+error.message+'\n');output({ok:false,error:error.message,fallback:'Continue with native capabilities; routing failure does not authorize execution.'});process.exitCode=1;}

