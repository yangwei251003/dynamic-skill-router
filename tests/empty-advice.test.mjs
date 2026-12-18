import test from 'node:test';
import assert from 'node:assert/strict';
import {explainEmptyV5,formatAgentContextV5} from '../src/advisor-v5.mjs';
test('diagnostic uses no query or arbitrary status',()=>{
  const r={query:'private phrase',skills:[],tools:[],mode:'native',catalogRevision:'v',constraints:{networkForbidden:true}};
  assert.equal(explainEmptyV5(r).length,2);
  assert.match(formatAgentContextV5(r), /诊断/);
  assert.doesNotMatch(explainEmptyV5({...r,status:r.query}).join(), /private/);
  assert.deepEqual(explainEmptyV5({...r,onDemand:[{}]}),[]);
  assert.match(explainEmptyV5({status:'context-required'})[0], /上下文/);
});
