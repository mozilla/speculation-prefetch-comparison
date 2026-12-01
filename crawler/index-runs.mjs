import {readFile, writeFile, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {overviewFinding} from '../report-metrics.mjs';
import {compareTargets} from './run-comparison.mjs';

const latest=process.argv[2];
const runs=[];
const reports=[];
for(const item of await readdir('runs',{withFileTypes:true})) {
  if(!item.isDirectory()) continue;
  const report=JSON.parse(await readFile(join('runs',item.name,'report.json'),'utf8'));
  const {label,startedAt,firefox,firefoxId,chrome,chromeRevision,methodology,source,preferences,dwellMs,timing,funnel,aggregate}=report.meta;
  const summary={
    id:item.name,label,startedAt,firefox,firefoxId,chrome,methodology,source,
    chromeUsedSites:funnel?.chromeUsed,
    firefoxUsedSites:funnel?.firefoxUsed,
    gapSites:aggregate?.gapSites,
    reuseGapSites:aggregate?.reuseGapSites,
    prefetchOnlyGapSites:aggregate?.prefetchOnlyGapSites,
  };
  runs.push(summary);
  if(methodology==='activation') reports.push({id:item.name,chromeRevision,firefoxId,dwellMs,timing,preferences,targets:report.targets});
}
if(!runs.some(run=>run.id===latest)) throw Error('Missing default run '+latest);
const reference=reports.find(run=>run.id===latest);
const compatibleTiming = new Set(['after-load-event', 'reuse-before-load']);
if (reference && compatibleTiming.has(reference.timing)) {
  const prefs = ['dom.speculation_rules.enabled', 'dom.speculation_rules.prefetch.dry_run',
    'dom.speculation_rules.same_site_only', 'dom.performance.deliverytype.enabled'];
  for (const other of reports) {
    if (!other.firefoxId || other.firefoxId === reference.firefoxId ||
        other.chromeRevision !== reference.chromeRevision || other.dwellMs !== reference.dwellMs ||
        !compatibleTiming.has(other.timing) ||
        !prefs.every(pref => other.preferences?.[pref]?.value === reference.preferences?.[pref]?.value)) continue;
    const comparison = compareTargets(other.targets, reference.targets);
    if (comparison.pairs) runs.find(run => run.id === other.id).comparison = comparison;
  }
}
runs.sort((a,b)=>b.startedAt.localeCompare(a.startedAt));
await writeFile('runs/index.json',JSON.stringify({latest,runs},null,2)+'\n');
const indexPath = 'index.html';
const html = await readFile(indexPath, 'utf8');
const finding = overviewFinding(runs.find(run => run.id === latest));
await writeFile(indexPath, html.replace(/(<p class="finding-text">)[^<]*(<\/p>)/,
  (_, start, end) => start + finding + end));
