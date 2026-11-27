import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { exactToolProhibited } from './request-evidence.mjs';

const defaultRoot = () => path.join(os.homedir(), '.codex', 'tools', 'on-demand');
let cached;

function readTargets(file) {
  try {
    const stat = fs.statSync(file, {bigint:true});
    if (cached?.file === file && cached.time === stat.mtimeNs && cached.size === stat.size) return cached.targets;
    const data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (!Array.isArray(data?.targets)) return null;
    const targets = data.targets.filter(item => item && typeof item.id === 'string' &&
      /^[a-z0-9][a-z0-9._-]{1,90}$/i.test(item.id) && typeof item.name === 'string' && typeof item.purpose === 'string');
    cached = {file, time:stat.mtimeNs, size:stat.size, targets};
    return targets;
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    if (error instanceof SyntaxError || typeof error.code === 'string') return null;
    throw error;
  }
}

// Only trusted local target metadata is read. Acquiring a lease remains an explicit host operation.
export function findOnDemand(task, options, constraints) {
  if (options.host !== 'codex' || constraints.networkForbidden || constraints.readOnly
      || constraints.allowedActions && !constraints.allowedActions.includes('change')) return [];
  const file = options.onDemandFile ?? process.env.SKILL_ROUTER_ON_DEMAND_TARGETS ?? path.join(defaultRoot(), 'targets.json');
  const active = task.activeText.toLowerCase();
  const visible = (options.runtimeTools ?? []).filter(tool => tool.available !== false);
  const targets = readTargets(file);
  if (targets === null) return null;
  return targets.filter(target => {
    const names = [target.id, target.name].map(s => s.toLowerCase());
    if (names.some(name => exactToolProhibited(task.rawText, name))) return false;
    const present = names.some(name => {
      if (name.length < 2) return false;
      const parts = active.match(/[a-z0-9_.-]+/g) ?? [];
      return parts.includes(name) || /[\u3400-\u9fff]/u.test(name) && active.includes(name);
    });
    const purpose = target.purpose.trim();
    if (!present && !(purpose.length >= 4 && active.includes(purpose.toLowerCase()))) return false;
    return !visible.some(tool => names.includes(tool.server?.toLowerCase()) ||
      names.includes(tool.plugin?.toLowerCase().split('@')[0]) ||
      names.includes(tool.name.split('__')[1]?.toLowerCase()));
  }).slice(0, 3).map(target => ({
    id:target.id, why:target.purpose, state:'catalog-only',
    action:'verify-need-and-availability-before-host-lease', owner:options.routeId,
  }));
}
