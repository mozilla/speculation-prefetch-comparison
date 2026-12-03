export const timingMetrics = {
  clickToResponseStart: 'Click to document response',
  responseStart: 'Response start',
  responseEnd: 'Response end',
  fcp: 'First contentful paint (FCP)',
  lcp: 'Largest contentful paint (LCP)',
  domContentLoaded: 'DOMContentLoaded end',
  load: 'Load event end',
  clickToFcp: 'Click to FCP',
};

export function timingPairStatus({on,off}) {
  if (on.status !== 'measured' || off.status !== 'measured') return 'Replay incomplete';
  if (on.http !== 200 || off.http !== 200) return 'Document response was not HTTP 200';
  if (on.source !== off.source || on.label !== off.label || !on.url || on.url !== off.url) return 'Different entry, link or destination';
  if (on.prerendered || off.prerendered) return 'Prerendered navigation';
  if (off.speculated || off.deliveryType === 'navigational-prefetch') return 'Control had a speculative prefetch';
  if (!on.speculated && on.deliveryType !== 'navigational-prefetch') return 'Prefetch attempt unobserved';
  return 'Comparable';
}

export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function summarizePairs(pairs) {
  return Object.fromEntries(Object.keys(timingMetrics).map(metric => {
    const values = pairs.filter(pair => pair.status === 'Comparable')
      .map(pair => [pair.on.metrics[metric], pair.off.metrics[metric]])
      .filter(([on,off]) => Number.isFinite(on) && Number.isFinite(off));
    return [metric,{count:values.length, on:median(values.map(([on]) => on)),
      off:median(values.map(([,off]) => off)), delta:median(values.map(([on,off]) => on-off))}];
  }));
}
