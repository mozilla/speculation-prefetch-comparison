export const timingMetrics = {
  clickToResponseStart: 'Click to response start',
  clickToFcp: 'Click to FCP',
  clickToLcp: 'Click to LCP',
  clickToNavigationStart: 'Click to navigation start',
  responseStart: 'Response start',
  responseEnd: 'Response end',
  fcp: 'First contentful paint (FCP)',
  lcp: 'Largest contentful paint (LCP)',
  domContentLoaded: 'DOMContentLoaded end',
  load: 'Load event end',
};

export const reuseGroups = {
  all: 'All comparable attempts',
  reused: 'Reused prefetch',
  unused: 'Attempted, no reuse reported',
  unknown: 'Reuse unknown',
};

export function timingPairStatus({on,off}, {aa = false} = {}) {
  if (on.status !== 'measured' || off.status !== 'measured') return 'Replay incomplete';
  if (on.http !== 200 || off.http !== 200) return 'Document response was not HTTP 200';
  if (on.source !== off.source || on.label !== off.label || !on.url || on.url !== off.url) return 'Different entry, link or destination';
  if (on.prerendered || off.prerendered) return 'Prerendered navigation';
  const attempted = sample => sample.speculated || sample.deliveryType === 'navigational-prefetch';
  if (attempted(off) || (aa && attempted(on))) return 'Control had a speculative prefetch';
  if (!aa && !attempted(on)) return 'Prefetch attempt unobserved';
  return 'Comparable';
}

export function reuseGroup(pair) {
  const type = pair.on.deliveryType;
  return type === 'navigational-prefetch' ? 'reused' : type == null ? 'unknown' : 'unused';
}

export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

// Sign-test 95% confidence interval for the median, or null below six values.
export function medianInterval(values) {
  const n = values.length;
  let k = 0;
  let tail = 0;
  let term = 0.5 ** n;
  for (let i = 0; i < n; i++) {
    tail += term;
    if (2 * tail > 0.05) break;
    k = i + 1;
    term *= (n - i) / (i + 1);
  }
  if (!k) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return [sorted[k - 1], sorted[n - k]];
}

export function summarizePairs(pairs) {
  const comparable = pairs.filter(pair => pair.status === 'Comparable');
  return Object.fromEntries(Object.keys(timingMetrics).map(metric => {
    const late = arm => comparable.filter(pair => pair[arm].late?.includes(metric)).length;
    const values = comparable.map(pair => [pair.on.metrics[metric], pair.off.metrics[metric]])
      .filter(([on,off]) => Number.isFinite(on) && Number.isFinite(off));
    const deltas = values.map(([on,off]) => on-off);
    const [low,high] = medianInterval(deltas) ?? [null,null];
    return [metric,{count:values.length, on:median(values.map(([on]) => on)),
      off:median(values.map(([,off]) => off)), delta:median(deltas), low, high, late:{on:late('on'), off:late('off')}}];
  }));
}

export function summarizeGroups(pairs) {
  return Object.fromEntries(Object.keys(reuseGroups).map(group =>
    [group, summarizePairs(group === 'all' ? pairs : pairs.filter(pair => reuseGroup(pair) === group))]));
}
