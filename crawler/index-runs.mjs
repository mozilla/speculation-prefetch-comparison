import {readFile, writeFile, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {overviewFinding, reuseGap} from '../report-metrics.mjs';

const latest=process.argv[2];
const runs=[];
const reports=[];
for(const item of await readdir('runs',{withFileTypes:true})) {
  if(!item.isDirectory()) continue;
  const report=JSON.parse(await readFile(join('runs',item.name,'report.json'),'utf8'));
  const {label,startedAt,firefox,firefoxId,chrome,chromeRevision,methodology,source,preferences,dwellMs,timing,funnel,aggregate}=report.meta;
  const capable=report.targets.filter(row=>row.chrome.activation?.state==='used' && ['Both reused prefetch',reuseGap].includes(row.activationVerdict));
  const summary={
    id:item.name,label,startedAt,firefox,firefoxId,chrome,methodology,source,
    chromeUsedSites:funnel?.chromeUsed,
    firefoxUsedSites:funnel?.firefoxUsed,
    gapSites:aggregate?.gapSites,
    reuseGapSites:aggregate?.reuseGapSites,
    prefetchOnlyGapSites:aggregate?.prefetchOnlyGapSites,
  };
  runs.push(summary);
  if(methodology==='activation') reports.push({id:item.name,chromeRevision,firefoxId,dwellMs,timing,preferences,capable});
}
if(!runs.some(run=>run.id===latest)) throw Error('Missing default run '+latest);
const reference=reports.find(run=>run.id===latest);
const comparable=reference?reports.filter(run=>run.chromeRevision===reference.chromeRevision&&run.dwellMs===reference.dwellMs&&run.timing===reference.timing&&
  ['dom.speculation_rules.enabled','dom.speculation_rules.prefetch.dry_run','dom.speculation_rules.same_site_only','dom.performance.deliverytype.enabled']
    .every(pref=>run.preferences[pref]?.value===reference.preferences[pref]?.value)):[];

const key=row=>JSON.stringify([row.chromePage??row.site,row.url,row.chrome.activation.url,row.scope]);
const buildCount=new Set(comparable.map(run=>run.firefoxId)).size;
const common=buildCount>1?reference.capable.map(key).filter(id=>comparable.every(run=>run.capable.some(row=>key(row)===id))):[];
if(common.length) {
  for(const run of comparable) {
    const summary=runs.find(row=>row.id===run.id);
    summary.common=common.length;
    summary.commonGaps=run.capable.filter(row=>common.includes(key(row))&&row.activationVerdict===reuseGap).length;
  }
}
runs.sort((a,b)=>b.startedAt.localeCompare(a.startedAt));
await writeFile('runs/index.json',JSON.stringify({latest,runs},null,2)+'\n');
const indexPath = 'index.html';
const html = await readFile(indexPath, 'utf8');
const finding = overviewFinding(runs.find(run => run.id === latest));
await writeFile(indexPath, html.replace(/(<p class="finding-text">)[^<]*(<\/p>)/,
  (_, start, end) => start + finding + end));
