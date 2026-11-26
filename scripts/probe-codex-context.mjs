// Probe the documented Codex catalog budget with the same bundled CLI and the same prompt.
// Only aggregated readbacks are printed. No config, catalog, account or conversation file is copied.
import {spawnSync} from 'node:child_process';
import path from 'node:path';

const [binary, project] = process.argv.slice(2);
if (!binary || !path.isAbsolute(binary) || !project || !path.isAbsolute(project)) {
  throw new Error('Usage: node scripts/probe-codex-context.mjs <absolute-codex-executable> <absolute-project>');
}
function textBlocks(value) {
  if (!value || typeof value !== 'object') return [];
  if (typeof value.text === 'string') return [value.text];
  return Object.values(value).flatMap(textBlocks);
}
const results = [];
for (const budget of [null, 2048, 1024]) {
  const flags = ['-C',project,'-s','read-only','-a','never'];
  for (const override of ['mcp_servers={}','plugins={}','features.apps=false','features.hooks=false',
    'features.memories=false','web_search="disabled"']) flags.push('-c',override);
  if (budget) flags.push('-c','skills.max_context_tokens=' + budget);
  const probe = spawnSync(binary,[...flags,'debug','prompt-input','Router catalog size probe.'],{
    encoding:'utf8',windowsHide:true,maxBuffer:8*1024*1024,timeout:45000});
  if (probe.status !== 0) {results.push({budget,status:'unavailable',exit:probe.status});continue;}
  const blocks = textBlocks(JSON.parse(probe.stdout));
  const joined = blocks.join('\n');
  results.push({budget,status:'observed',messageTextBytes:blocks.reduce((n,b)=>n+Buffer.byteLength(b),0),
    availableSkillsHeader:joined.includes('Available skills'),
    globalRoutingInstructions:joined.includes('dynamic-skill-router-v4:begin'),
    listedSkillPaths:(joined.match(/\(file: [^\n)]+SKILL\.md\)/g) ?? []).length});
}
console.log(JSON.stringify(results,null,2));
