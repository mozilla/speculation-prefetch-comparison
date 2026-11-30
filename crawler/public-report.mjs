import {readFile} from 'node:fs/promises';
import {isInconclusiveWithChromeReuse, reportScope, scopeNames, siteKey, targetVerdict} from '../report-metrics.mjs';

const config = JSON.parse(await readFile(new URL('./public-evidence.json', import.meta.url), 'utf8'));
const allowed = new Set(config.hosts);

export function allowPublicUrl(value) {
  if (!value) return;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !allowed.has(url.hostname)) return;
    url.search = '';
    url.hash = '';
    return url.href;
  } catch {
    return;
  }
}

function aggregate({meta, sitePages, targets}) {
  const activation = meta.methodology === 'activation';
  const countSites = rows => new Set(rows.map(row => siteKey(row.site ?? row.url))).size;
  const counts = predicate => countSites(targets.filter(predicate));
  const confirmed = row => targetVerdict(row, activation) === (activation ? 'Firefox navigation reuse gap' : 'Firefox response failed');
  const causes = new Map();
  for (const row of targets) {
    const orb = row.geckoCause?.includes('Opaque Response Blocking');
    if (!orb && !confirmed(row)) continue;
    const cause = orb ? 'Opaque Response Blocking' : row.cause ?? 'Cause unverified';
    if (!causes.has(cause)) causes.set(cause, []);
    causes.get(cause).push(row);
  }
  return {
    sites: countSites(sitePages),
    chromeReadySites: counts(row => row.chrome.outcome === 'ready'),
    firefoxCompletedSites: counts(row => row.firefox.outcome === 'response'),
    matchedPairs: targets.length,
    gapSites: counts(confirmed),
    orbResponses: targets.filter(row => row.geckoCause?.includes('Opaque Response Blocking')).length,
    inconclusivePairs: targets.filter(row => targetVerdict(row, activation) === 'Inconclusive').length,
    inconclusiveWithChromeReusePairs: targets.filter(isInconclusiveWithChromeReuse).length,
    expectedPairs: targets.filter(row => row.activationVerdict === 'Expected cross-site restriction').length,
    causes: [...causes].map(([name, rows]) => ({
      name, sites: countSites(rows), pairs: rows.length,
      confirmedSites: countSites(rows.filter(confirmed)), confirmedPairs: rows.filter(confirmed).length,
    })),
    scope: scopeNames.map(name => {
      const rows = targets.filter(row => reportScope(row) === name);
      const verdicts = {};
      for (const row of rows) {
        const verdict = targetVerdict(row, activation);
        verdicts[verdict] = (verdicts[verdict] ?? 0) + 1;
      }
      return {name, pairs: rows.length, redirects: rows.filter(row => row.scope !== name).length, verdicts};
    }),
  };
}

function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, redact(child)]));
  }
  if (typeof value === 'string') {
    if (/^https?:\/\/[^\s]+$/i.test(value)) return allowPublicUrl(value);
    return value.replace(/https?:\/\/[^\s"<>]+/gi, url => allowPublicUrl(url) ?? '[URL withheld]');
  }
  return value;
}

export function buildPublicReport(report) {
  const {meta, sitePages, targets, inventory} = report;
  const publicPages = sitePages.filter(row => allowPublicUrl(row.url));
  const publicTargets = targets.filter(row => allowPublicUrl(row.site) && allowPublicUrl(row.url));
  return redact({
    meta: {
      ...meta,
      aggregate: aggregate(report),
      publicEntries: publicPages.length,
      publicSites: new Set(publicPages.map(row => siteKey(row.url))).size,
    },
    trackedSites: config.trackedSites,
    sitePages: publicPages,
    targets: publicTargets,
    inventory: inventory.filter(row => allowPublicUrl(row.url)),
  });
}
