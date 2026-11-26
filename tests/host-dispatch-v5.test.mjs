import assert from 'node:assert/strict';
import test from 'node:test';
import {continueTaskV5, formatModelAdviceV5, routeTaskV5} from '../src/advisor-v5.mjs';
import {formatHostAdviceV5} from '../src/host-dispatch-v5.mjs';

test('an embedding host can omit the empty advice and retain the real continuation ID', () => {
  const route = routeTaskV5('8 + 7', {host:'generic', nativeSufficient:true});
  assert.equal(route.mode, 'native');
  assert.equal(formatHostAdviceV5(route, {nativeSufficient:true, includeRouteId:false}), '');
  assert.equal(formatHostAdviceV5(route, {includeRouteId:false}), formatModelAdviceV5(route, {includeRouteId:false}));
  assert.equal(formatHostAdviceV5(route, {nativeSufficient:true}), formatModelAdviceV5(route));
  const next = continueTaskV5('8 + 7', {routeId:route.routeId, host:'generic', nativeSufficient:true}, 'recovery');
  assert.equal(next.routeId, route.routeId);
  assert.notEqual(next.status, 'context-required');
});

test('host projection preserves every actionable handoff, even with a native hint', () => {
  const route = routeTaskV5('6 + 5', {nativeSufficient:true});
  const options = {nativeSufficient:true, includeRouteId:false};
  for (const extra of [
    {skills:[{id:'example',phase:'validation',why:'review'}]},
    {tools:[{name:'list_items',phase:'discovery',decision:'consult',why:'read',checks:['scope']}]},
    {onDemand:[{id:'catalog-item',why:'asset lookup'}]},
    {deliveryChecks:['reopen the delivered file']},
    {constraints:{preserveInputs:true}},
    {constraints:{allowedActions:[]}},
    {constraints:{searchRestrictions:{prohibitedChannels:['web']}}},
    {recovery:{reason:'blocked'}},
    {status:'context-required',reason:'new request required'},
    {reason:'missing host context'},
  ]) {
    const result = {...route,...extra};
    assert.notEqual(formatHostAdviceV5(result, options), '');
    assert.equal(formatHostAdviceV5(result, options), formatModelAdviceV5(result, options));
  }
});
