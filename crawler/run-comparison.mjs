import {diagnosedPrefetchCause, isGap, reuseGap} from '../report-metrics.mjs';

const destination = row => row.chrome.responseUrl ?? row.chrome.activation?.url ?? row.url;
const pairKey = row => JSON.stringify([row.chromePage ?? row.site, row.url, destination(row)]);

function measurablePrefetch(row) {
  if (row.chrome.outcome !== 'ready' || row.chromePage !== row.firefoxPage ||
      row.activationVerdict === 'Expected cross-site restriction') return false;
  const cause = diagnosedPrefetchCause(row);
  const firefoxDestination = row.firefox.redirect?.destination ?? row.firefox.responseUrl;
  return firefoxDestination === destination(row) &&
    (Boolean(cause) || (row.firefox.outcome === 'response' && !isGap(row, true)));
}

function comparablePair(before, after) {
  const reuse = [before, after].every(row => row.chrome.activation?.state === 'used' &&
    [reuseGap, 'Both reused prefetch'].includes(row.activationVerdict));
  if (reuse && before.chrome.activation.url === after.chrome.activation.url) return true;
  return measurablePrefetch(before) && measurablePrefetch(after);
}

export function compareTargets(earlier, latest) {
  const byPair = new Map(earlier.map(row => [pairKey(row), row]));
  const comparison = {pairs: 0, earlierGaps: 0, latestGaps: 0};
  for (const row of latest) {
    const prior = byPair.get(pairKey(row));
    if (!prior || !comparablePair(prior, row)) continue;
    comparison.pairs++;
    comparison.earlierGaps += Number(isGap(prior, true));
    comparison.latestGaps += Number(isGap(row, true));
  }
  return comparison;
}
