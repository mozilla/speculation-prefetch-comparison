export const timingOutcomes = {
  slower:{label:'Slower',tone:'fail'},
  faster:{label:'Faster',tone:'both'},
  unclear:{label:'No clear difference',tone:'neutral'},
  screening:{label:'Screening only',tone:'neutral'},
  inconclusive:{label:'Inconclusive',tone:'gap'},
  unavailable:{label:'No comparable pairs',tone:'neutral'},
  interrupted:{label:'Interrupted by macOS sleep',tone:'gap'},
};

export function timingOutcome(summary, {threshold, mode, interrupted}) {
  if (interrupted) return 'interrupted';
  if (summary?.mixedDestinations || summary?.late.on || summary?.late.off) return 'inconclusive';
  if (!summary?.count) return 'unavailable';
  if (mode === 'screen') return 'screening';
  if (!Number.isFinite(summary.low) || !Number.isFinite(summary.high)) return 'inconclusive';
  if (summary.delta > threshold && summary.low > 0) return 'slower';
  if (summary.delta < -threshold && summary.high < 0) return 'faster';
  return 'unclear';
}

function comparableBrowserSummaries(chrome, firefox) {
  return chrome?.count && firefox?.count && chrome.destination && chrome.destination === firefox.destination &&
    [chrome,firefox].every(value=>!value.mixedDestinations && !value.late.on && !value.late.off);
}

export const roundedTiming = value => Math.round(value * 10) / 10 || 0;

export function enabledTimingGap(chrome, firefox) {
  if (!comparableBrowserSummaries(chrome,firefox) || ![chrome.on,firefox.on].every(Number.isFinite)) return null;
  return roundedTiming(roundedTiming(firefox.on) - roundedTiming(chrome.on));
}

export function effectGap(chrome, firefox) {
  return comparableBrowserSummaries(chrome,firefox) ? firefox.delta - chrome.delta : null;
}
