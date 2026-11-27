import {formatModelAdviceV5} from './advisor-v5.mjs';

// An embedding host may keep the complete route, including its continuation
// ID, outside the prompt. Suppress only an otherwise empty native handoff.
export function formatHostAdviceV5(result, {nativeSufficient = false, includeRouteId = true} = {}) {
  const nativeOnly = result.contractVersion === 5 && result.mode === 'native'
    && result.skills.length === 0 && result.tools.length === 0
    && !result.onDemand?.length && !result.deliveryChecks?.length && !result.inventoryWarnings?.length
    && !result.recovery && !result.status && !result.reason
    && Object.keys(result.constraints ?? {}).length === 0;
  if (nativeSufficient === true && includeRouteId === false && nativeOnly) return '';
  return formatModelAdviceV5(result, {includeRouteId});
}
