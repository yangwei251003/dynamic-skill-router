import {execFile} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {parse} from 'smol-toml';

const exec=promisify(execFile);
const exactId=/^[a-z0-9][a-z0-9._-]{1,90}$/iu;
const ownerId=/^[\w.:-]{1,160}$/u;
const tokenId=/^[a-f0-9]{32}$/iu;

function failure(code,extra={}) {
  return Object.assign(new Error(code),{code,...extra});
}

function sameConfig(left,right) {
  const canonical=v=>process.platform==='win32'?path.resolve(v).toLowerCase():path.resolve(v);
  return typeof left==='string' && canonical(left)===canonical(right);
}

function validResources(lease) {
  const pair=r=>Array.isArray(r) && r.length===2 && r.every(s=>typeof s==='string' && s.length);
  if (!Array.isArray(lease.resources) || !lease.resources.length || !lease.resources.every(pair) || !Array.isArray(lease.changed)) return false;
  const owned=new Set(lease.resources.map(r=>JSON.stringify(r)));
  return lease.changed.every(r=>pair(r) && owned.has(JSON.stringify(r)));
}

/**
 * Optional host library. All file locations come from the trusted host.
 * Routing alone never imports or invokes this adapter. Use the same statePath
 * as every other caller of switch.py controlling the same configuration.
 */
export function createHostLeaseAdapter({scriptPath,configPath,statePath,targetsPath,python='python'}) {
  if (![scriptPath,configPath,statePath,targetsPath].every(p=>typeof p==='string' && path.isAbsolute(p))) {
    throw failure('trusted-absolute-paths-required');
  }
  const switchArgs=[scriptPath,'--config',configPath,'--state',statePath,'--targets',targetsPath];

  async function callSwitch(action,...args) {
    // No shell, refresh, login or background service start. Never propagate
    // config text, raw stderr or other owners' information to the caller.
    try {
      const {stdout}=await exec(python,[...switchArgs,action,...args],{windowsHide:true,timeout:30000,maxBuffer:256*1024});
      const reply=JSON.parse(stdout);
      if (reply.error) throw failure('switch-failed');
      return reply;
    } catch {throw failure('switch-'+action+'-failed');}
  }

  async function journal() {
    let raw;
    try {raw=await readFile(statePath,'utf8');}
    catch (error) {if (error.code==='ENOENT') return {}; throw failure('lease-journal-unreadable');}
    try {
      const data=JSON.parse(raw.replace(/^\uFEFF/u,''));
      if (data.version!==1 || !data.leases || Array.isArray(data.leases) || typeof data.leases!=='object') throw Error();
      return data.leases;
    } catch {throw failure('lease-journal-invalid');}
  }

  async function targetValues(resources) {
    try {
      const config=parse((await readFile(configPath,'utf8')).replace(/^\uFEFF/u,''));
      return resources.map(([group,id])=>{
        const v=config[group]?.[id]?.enabled;
        if (typeof v!=='boolean') throw Error();
        return v;
      });
    } catch {throw failure('enabled-fields-unverified');}
  }

  async function pending(owner) {
    if (!ownerId.test(owner||'')) throw failure('invalid-owner');
    return Object.entries(await journal())
      .filter(([,l])=>l.owner===owner && sameConfig(l.config,configPath))
      .map(([leaseId,l])=>({leaseId,target:l.target,owner,status:l.status}));
  }

  const resourceKey=pair=>JSON.stringify(pair);
  const shares=(resources,other)=>other.some(r=>resources.has(resourceKey(r)));

  async function release(token,lease) {
    if (!validResources(lease)) throw failure('lease-resources-invalid',{leaseId:token});
    const held=new Set(lease.resources.map(resourceKey));
    const changed=new Set(lease.changed.map(resourceKey));
    const hasNewOwner=state=>Object.entries(state).some(([id,l])=>id!==token && sameConfig(l.config,configPath) && shares(held,l.resources));
    // switch.py writes configurations and its lease journal separately. If
    // the reply is lost, inspect the original token and fields before deciding.
    let acknowledged=false,before;
    for (let attempt=0;attempt<3;attempt++) {
      try {
        const response=await callSwitch('release',token,'--owner',lease.owner);
        acknowledged=response.leaseId===token && response.released===true;
      } catch { /* Determine whether the release took effect below. */ }
      before=await journal();
      if (!before[token]) break;
      // switch.py uses a non-blocking config lock shared even by disjoint
      // targets. Retry *only* a verified still-owned release. Missing fields
      // or changed ownership require explicit recovery instead.
      const still=before[token];
      if (attempt===2 || still.owner!==lease.owner || !sameConfig(still.config,configPath) ||
          still.target!==lease.target || JSON.stringify(still.resources)!==JSON.stringify(lease.resources)) break;
      try {await targetValues(lease.resources);} catch {break;}
      await delay(30*(attempt+1));
    }
    if (before[token]) throw failure('release-pending',{leaseId:token,target:lease.target,owner:lease.owner});
    let values;
    try {values=await targetValues(lease.resources);}
    catch {throw failure('release-fields-unverified',{leaseId:token,released:true});}
    const after=await journal();
    if (hasNewOwner(before) || hasNewOwner(after)) {
      return {released:true,restorationVerified:false,reacquired:true,acknowledged};
    }
    const verified=values.every((v,i)=>v===!changed.has(resourceKey(lease.resources[i])));
    if (!verified) throw failure('release-fields-mismatch',{leaseId:token,released:true});
    return {released:true,restorationVerified:true,reacquired:false,acknowledged};
  }

  async function recover({owner,leaseId,confirmOwnerEnded}) {
    if (!ownerId.test(owner||'') || !tokenId.test(leaseId||'') || typeof confirmOwnerEnded!=='function') throw failure('invalid-recovery-request');
    const lease=(await journal())[leaseId];
    if (!lease) return {released:true,restorationVerified:false,recordAbsent:true};
    if (lease.owner!==owner || !sameConfig(lease.config,configPath)) throw failure('lease-owner-or-config-mismatch');
    if (await confirmOwnerEnded({owner,leaseId,target:lease.target})!==true) throw failure('owner-still-active-or-unknown');
    return release(leaseId,lease);
  }

  async function withLease({card,owner,expectedTool,authorize,verifyVisible,run,signal}) {
    if (!ownerId.test(owner||'') || owner!==card?.owner || card.state!=='catalog-only' ||
        card.action!=='verify-need-and-availability-before-host-lease' || !exactId.test(card.id||'')) throw failure('invalid-host-lease-card');
    if (typeof expectedTool!=='string' || !expectedTool.trim() ||
        [authorize,verifyVisible,run].some(fn=>typeof fn!=='function')) throw failure('incomplete-host-lifecycle');
    const target=card.id;
    signal?.throwIfAborted();
    if (await authorize({owner,target,expectedTool})!==true) throw failure('host-scope-not-confirmed');
    signal?.throwIfAborted();
    let acquired;
    try {acquired=await callSwitch('acquire',target,'--owner',owner);}
    catch (error) {
      // A crash between prepare, write and acknowledgement leaves this owner a
      // durable record. Do not release an ambiguous acquisition automatically.
      error.pending=(await pending(owner)).filter(item=>item.target===target);
      throw error;
    }
    const token=acquired.leaseId;
    if (!tokenId.test(token||'')) throw failure('acquisition-unverified');
    if (acquired.idempotent) throw failure('lease-already-held-by-owner',{leaseId:token,owner,target});
    let lease;
    try {lease=(await journal())[token];}
    catch {throw failure('acquisition-journal-unverified',{leaseId:token,owner,target});}
    if (!lease || lease.owner!==owner || lease.target!==target || !sameConfig(lease.config,configPath)) {
      throw failure('acquisition-journal-unverified',{leaseId:token,owner,target});
    }
    let value,workError;
    try {
      if (lease.status!=='active' || acquired.status!=='active' || !validResources(lease) || !(await targetValues(lease.resources)).every(v=>v)) {
        throw failure('acquisition-fields-unverified');
      }
      signal?.throwIfAborted();
      const tool=await verifyVisible({owner,target,expectedTool,signal});
      if (tool?.name!==expectedTool || tool.available!==true) throw failure('expected-tool-not-visible');
      signal?.throwIfAborted();
      value=await run({owner,target,tool,signal});
      signal?.throwIfAborted();
    } catch (error) {workError=error instanceof Error?error:failure('host-work-failed');}
    let cleanup;
    try {cleanup=await release(token,lease);}
    catch (error) {
      Object.assign(error,{leaseId:token,owner,target});
      if (workError) throw Object.assign(new AggregateError([workError,error],'work-and-cleanup-failed'),{code:'work-and-cleanup-failed',leaseId:token,owner,target});
      throw error;
    }
    if (workError) throw workError;
    return {value,leaseId:token,target,visibilityVerified:true,cleanup};
  }

  return Object.freeze({withLease,pending,recover});
}
