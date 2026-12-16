import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROUTER_ROOT } from '../src/paths.mjs';
import { discoverSkills } from '../src/discovery-v4.mjs';
import { routeTaskV4 } from '../src/advisor-v4.mjs';
import { routeTaskV5, continueTaskV5 } from '../src/advisor-v5.mjs';

const index = discoverSkills({ host: 'generic', runtimeSkills: [] });
assert.equal(index.errors.length, 0, JSON.stringify(index.errors));
const example = JSON.parse(fs.readFileSync(path.join(ROUTER_ROOT, 'examples/runtime-tools.json'), 'utf8'));
const query = '使用 example-code-review 只读审查代码，不修改任何文件';
const version = process.argv.includes('--v4') ? 4 : 5;
const options = {
  ...example, host: 'generic', contractVersion: version, dryRun: true,
  useFeedback: false, index, runtimeSkills: [], taskScope: { readOnly: true },
};
const route = version === 5 ? routeTaskV5(query, options) : routeTaskV4(query, options);
const candidates = (route.skills ?? route.consultCandidates).map(card => card.id);
const readOnly = version === 5 ? route.constraints.readOnly : route.task.readOnly;
assert.equal(route.contractVersion, version);
assert(route.routeId);
assert(candidates.some(id => id.includes('example-code-review')));
assert.equal(readOnly, true);

let continuation = null;
if (version === 5) {
  const next = continueTaskV5('再检查测试覆盖范围', {
    host: options.host, index, routeId: route.routeId, runtimeSkills: [], ...example,
  }, 'skills');
  assert.equal(next.routeId, route.routeId);
  assert.equal(next.constraints.readOnly, true);
  continuation = { readOnly: next.constraints.readOnly, routeId: next.routeId };
}
console.log(JSON.stringify({
  ok: true, contractVersion: route.contractVersion, exampleSkillCount: index.skills.length,
  routeId: route.routeId, candidates, readOnly, continuation,
  notice: 'Sample metadata only; no external tool was executed.',
}, null, 2));
