export const hostKey = host => host.trim().toLowerCase().replace(/^www\./, '');
export const siteKey = url => hostKey(new URL(url).hostname);

export function unmatchedReason(pages) {
  if (!pages.length) return 'This site has no public entry in this crawl.';
  const reasons = pages.map(page => {
    if (page.coverage === 'Triggered') return 'No public target available after activation';
    if (page.coverage === 'Rules found') return 'Rules found, but no matching link was selected';
    return page.coverage;
  });
  return [...new Set(reasons.filter(Boolean))].join(' · ') || 'No reason recorded';
}

export const scopeNames = ['Same origin', 'Same-site cross-origin', 'Cross-site'];

export function reportScope(row) {
  return row.activationVerdict === 'Expected cross-site restriction' && row.firefox.redirect?.scope === 'Cross-site'
    ? 'Cross-site' : row.firefox.responseScope ?? row.scope;
}

export const reuseGap = 'Firefox navigation reuse gap';
export const diagnosedFailure = 'Firefox prefetch failed (known cause)';

export const rejectedRedirect = row => row.geckoEvents?.some(event => event.event === 'Speculative redirect rejected');

export function diagnosedPrefetchCause(row) {
  if (row.firefox.outcome === 'failed' && row.geckoCause?.includes('Opaque Response Blocking')) {
    return 'Opaque Response Blocking';
  }
  const redirect = row.firefox.redirect;
  if (redirect?.reason && redirect.scope && redirect.scope !== 'Cross-site' && rejectedRedirect(row)) {
    return 'Firefox redirect rejected by ' + redirect.reason.toLowerCase();
  }
}

export function targetVerdict(row, activation) {
  if (!activation) return row.verdict;
  if ([reuseGap, 'Expected cross-site restriction', 'Both reused prefetch'].includes(row.activationVerdict)) {
    return row.activationVerdict;
  }
  return row.chrome.outcome === 'ready' && diagnosedPrefetchCause(row) ? diagnosedFailure : row.activationVerdict;
}

export function isGap(row, activation) {
  const verdict = targetVerdict(row, activation);
  return activation ? verdict === reuseGap || verdict === diagnosedFailure : verdict === 'Firefox response failed';
}

export function reuseDifference(row) {
  const chrome = row.chrome.activation;
  const firefox = row.firefox.activation;
  if (!chrome?.url || chrome.url !== firefox?.url) return;
  if (row.activationVerdict === reuseGap && chrome.state === 'used' && firefox.state === 'ordinary') {
    return 'chrome';
  }
  if (row.activationVerdict === 'Chrome did not use prefetch' && firefox.state === 'used' && chrome.state === 'ordinary') {
    return 'firefox';
  }
}

export function singleBrowserReuseBySite(targets) {
  const outcomes = new Map();
  for (const row of targets) {
    const site = siteKey(row.site);
    const seen = outcomes.get(site) ?? new Set();
    if (row.chrome.activation?.state === 'used') seen.add('chrome');
    if (row.firefox.activation?.state === 'used') seen.add('firefox');
    outcomes.set(site, seen);
  }
  return new Map([...outcomes].filter(([, seen]) => seen.size === 1)
    .map(([site, seen]) => [site, [...seen][0]]));
}

export function otherNavigationOutcome(row, browser) {
  const other = browser === 'chrome' ? 'firefox' : 'chrome';
  const observed = row[other].activation;
  if (!observed || observed.state === 'unobserved') return 'unobserved';
  if (row.navigationDestinationsDiffer ||
      (observed.url && row[browser].activation?.url && observed.url !== row[browser].activation.url)) return 'different-url';
  return reuseDifference(row) === browser ? 'confirmed-no-reuse' : 'inconclusive';
}

export function isInconclusiveWithChromeReuse(row) {
  return targetVerdict(row, true) === 'Inconclusive' &&
    row.chrome.activation?.state === 'used' && row.firefox.activation?.state !== 'used';
}

export function overviewFinding({methodology, chromeUsedSites, firefoxUsedSites, gapSites}) {
  const siteCount = count => new Intl.NumberFormat('en').format(count) + (count === 1 ? ' site' : ' sites');
  return methodology === 'activation'
    ? 'Chrome reused a prefetch on ' + siteCount(chromeUsedSites) + ' and Firefox on ' + siteCount(firefoxUsedSites)
      + '. The crawl found Firefox gaps at ' + siteCount(gapSites) + '.'
    : 'This pre-click baseline recorded Firefox response failures at ' + siteCount(gapSites) + ' with a Chrome-ready target.';
}

export function prerenderGroup(pages) {
  if (!pages.some(page => page.prerender?.declared)) return '';
  return pages.some(page => page.sources?.length) ? 'both' : 'only';
}
