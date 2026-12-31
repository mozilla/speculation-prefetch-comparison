import {publicNetwork} from './network.mjs';
import {readFile} from 'node:fs/promises';
import {diagnosedFailure, diagnosedPrefetchCause, isGap, isInconclusiveWithChromeReuse, otherNavigationOutcome, reuseGap, reportScope, reuseDifference, scopeNames, singleBrowserReuseBySite, siteKey, targetVerdict} from '../report-metrics.mjs';

import {loadPublicationPolicy} from './publication-policy.mjs';

const config = JSON.parse(await readFile(new URL('./public-evidence.json', import.meta.url), 'utf8'));
function aggregate({meta, sitePages, targets}) {
  const activation = meta.methodology === 'activation';
  const countSites = rows => new Set(rows.map(row => siteKey(row.site ?? row.url))).size;
  const counts = predicate => countSites(targets.filter(predicate));
  const gap = row => isGap(row, activation);
  const confirmed = row => activation && row.activationVerdict === reuseGap;
  const confirmedSites = new Set(targets.filter(confirmed).map(row => siteKey(row.site)));
  const causes = new Map();
  const reuseDifferences = {chrome:0, firefox:0};
  for (const row of targets) {
    const direction = activation && reuseDifference(row);
    if (direction) reuseDifferences[direction]++;
    const orb = row.geckoCause?.includes('Opaque Response Blocking');
    if (!orb && !gap(row)) continue;
    const cause = orb ? 'Opaque Response Blocking' : diagnosedPrefetchCause(row) ?? row.cause ?? 'Cause unverified';
    if (!causes.has(cause)) causes.set(cause, []);
    causes.get(cause).push(row);
  }
  return {
    sites: countSites(sitePages),
    prerender: meta.prerenderTracking ? {
      checked:countSites(sitePages.filter(page=>page.prerender)),
      ...Object.fromEntries(['declared','started','activated'].map(stage=>
        [stage,countSites(sitePages.filter(page=>page.prerender?.[stage]))])),
    } : undefined,
    chromeReadySites: counts(row => row.chrome.outcome === 'ready'),
    firefoxCompletedSites: counts(row => row.firefox.outcome === 'response'),
    matchedPairs: targets.length,
    gapSites: counts(gap),
    gapPairs: targets.filter(gap).length,
    reuseDifferences,
    singleBrowserReuseSites: {
      chrome: counts(row => row.siteReuseObservation?.browser === 'chrome'),
      firefox: counts(row => row.siteReuseObservation?.browser === 'firefox'),
    },
    reuseGapSites: confirmedSites.size,
    prefetchOnlyGapSites: counts(row => targetVerdict(row, activation) === diagnosedFailure && !confirmedSites.has(siteKey(row.site))),
    orbResponses: targets.filter(row => row.geckoCause?.includes('Opaque Response Blocking')).length,
    inconclusivePairs: targets.filter(row => targetVerdict(row, activation) === 'Inconclusive').length,
    inconclusiveWithChromeReusePairs: targets.filter(isInconclusiveWithChromeReuse).length,
    expectedPairs: targets.filter(row => row.activationVerdict === 'Expected cross-site restriction').length,
    causes: [...causes].map(([name, rows]) => ({
      name, sites: countSites(rows), pairs: rows.length,
      gapSites: countSites(rows.filter(gap)),
      confirmedPairs: rows.filter(confirmed).length,
    })),
    scope: scopeNames.map(name => {
      const rows = targets.filter(row => reportScope(row) === name);
      const verdicts = {};
      for (const row of rows) {
        const verdict = targetVerdict(row, activation);
        verdicts[verdict] = (verdicts[verdict] ?? 0) + 1;
      }
      return {
        name, pairs: rows.length, redirects: rows.filter(row => row.scope !== name).length, verdicts,
        gapPairs: rows.filter(gap).length,
        inconclusiveWithChromeReusePairs: rows.filter(isInconclusiveWithChromeReuse).length,
      };
    }),
  };
}

function redact(value, policy) {
  if (Array.isArray(value)) return value.map(child => redact(child, policy));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [redact(key, policy) ?? '[key withheld]', redact(child, policy)]));
  }
  if (typeof value === 'string') {
    if (/^https?:\/\/[^\s]+$/i.test(value)) return policy.publicUrl(value);
    return value.replace(/https?:\/\/[^\s"<>]+|(?:[\p{L}\d-]+\.)+[\p{L}\d-]+/giu, token =>
      /^https?:/i.test(token) ? policy.publicUrl(token) ?? '[URL withheld]'
        : policy.blockedHost(token) ? '[host withheld]' : token);
  }
  return value;
}

export async function buildPublicReport(report) {
  const policy = await loadPublicationPolicy(config.excludedHostFingerprints);
  const {publicUrl} = policy;
  const {meta, sitePages, inventory} = report;
  const siteReuse = meta.methodology === 'activation' ? singleBrowserReuseBySite(report.targets) : new Map();
  const targets = report.targets.map(row => {
    const browser = siteReuse.get(siteKey(row.site));
    if (!browser || row[browser].activation?.state !== 'used') return row;
    return {...row, siteReuseObservation:{browser, otherNavigation:otherNavigationOutcome(row, browser)}};
  });
  const publicPages = sitePages.filter(row => publicUrl(row.url) &&
    [row.chrome?.url, row.firefox?.url].every(url => !url || publicUrl(url)));
  const entryUrls = new Set(publicPages.map(row => publicUrl(row.url)));
  const publicTargets = targets.filter(row => entryUrls.has(publicUrl(row.site)) && publicUrl(row.url));
  const traces = publicTargets.map(({network})=>network && ({
    chrome:publicNetwork(network.chrome,policy),
    firefox:publicNetwork(network.firefox,policy),
  }));
  const published = redact({
    meta: {
      ...meta,
      aggregate: aggregate({meta, sitePages, targets}),
      publicAggregate: aggregate({meta, sitePages:publicPages, targets:publicTargets}),
      publicationCategories: policy.categories,
      publicEntries: publicPages.length,
      publicSites: new Set(publicPages.map(row => siteKey(row.url))).size,
    },
    trackedSites: config.trackedSites,
    sitePages: publicPages,
    targets: publicTargets.map(({network,...rest})=>rest),
    inventory: inventory.filter(row => entryUrls.has(publicUrl(row.url))),
  }, policy);
  published.targets.forEach((row,i)=>{ if (traces[i]) row.network=traces[i]; });
  return published;
}
