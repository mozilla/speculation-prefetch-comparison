import assert from 'node:assert/strict';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {siteKey} from '../report-metrics.mjs';
import {loadPublicationPolicy} from './publication-policy.mjs';
import {reuseGroup, reuseGroups, summarizeGroups, summarizePairs, timingMetrics, timingPairStatus} from './timing-report.mjs';

const [modeOrPath,...paths] = process.argv.slice(2);
const rawScreen = modeOrPath === '--ci-screen';
const [screenPath,retestPath,studyPath] = rawScreen ? paths : [modeOrPath,...paths];
assert.ok(screenPath && Boolean(retestPath) === Boolean(studyPath),
  'Provide the archived screen and optional Mac retest and study, or --ci-screen RAW_TIMINGS');
assert.ok(!rawScreen || paths.length === 1);
const read = async path => JSON.parse(await readFile(path, 'utf8'));
const write = async (path, value) => {
  await mkdir(dirname(path), {recursive:true});
  await writeFile(path, JSON.stringify(value) + '\n');
};
const [screen,retest,study,policyConfig] = await Promise.all([
  read(screenPath), retestPath && read(retestPath), studyPath && read(studyPath),
  read(new URL('./public-evidence.json',import.meta.url)),
]);
assert.equal(screen.mode, 'screen');
if (retest) {
  assert.ok(retest.aaControl && retest.machine.platform === 'darwin' && retest.rounds >= 10);
  assert.equal(study.completedAt, retest.completedAt);
  assert.deepEqual(study.builds, retest.builds);
  assert.deepEqual(retest.engines, ['firefox']);
}
const {publicUrl,categories} = await loadPublicationPolicy(policyConfig.excludedHostFingerprints);
const sourceRun = screen.sourceRun;
assert.match(sourceRun, /^\d{4}-\d{2}-\d{2}-[\w-]+$/);
const crawl = await read(join('runs',sourceRun,'report.json'));
const ranks = new Map();
for (const {url,rank} of crawl.sitePages) {
  if (!Number.isSafeInteger(rank) || rank < 1) continue;
  const site = siteKey(url);
  ranks.set(site, Math.min(rank, ranks.get(site) ?? Infinity));
}
const sourceTargets = new Set(crawl.targets.map(row=>JSON.stringify([row.site,row.url])));
const metrics = Object.keys(timingMetrics);
const groups = Object.keys(reuseGroups);
const sampleStatuses = new Set(['measured','entry-unavailable','target-unavailable','link-unavailable','click-missed',
  'navigation-unobserved','navigation-committed','replay-error','withheld']);
const pairStatuses = new Set(['Comparable','Replay incomplete','Document response was not HTTP 200',
  'Different entry, link or destination','Prerendered navigation','Control had a speculative prefetch','Prefetch attempt unobserved']);
const deliveryTypes = new Set(['','cache','navigational-prefetch']);
const prefetchStates = new Set(['ready','response','failed','sent','none']);
const samplesPerFile = 48;
assert.ok(!study || Number.isFinite(study.threshold) && study.threshold > 0);

function publicPairs(pairs, destinationKeys, raw, aa = false) {
  const sample = value => {
    const destination = raw && value.url ? destinationKeys.get(value.url) : value.destinationKey;
    return {
      status: sampleStatuses.has(value.status) ? value.status : 'replay-error',
      destinationKey: Number.isSafeInteger(destination) && destination > 0 ? destination : undefined,
      deliveryType: deliveryTypes.has(value.deliveryType) ? value.deliveryType : null,
      prefetch: prefetchStates.has(value.prefetch) ? value.prefetch : undefined,
      late: metrics.filter(metric=>value.late?.includes(metric)),
      metrics: Object.fromEntries(metrics.map(metric=>[metric,Number.isFinite(value.metrics?.[metric]) ? value.metrics[metric] : null])),
    };
  };
  return pairs.map((pair,index)=>{
    const round = index + 1;
    const first = pair.first === 'on' ? 'on' : 'off';
    if ([pair.on.url,pair.off.url,pair.on.source,pair.off.source].some(url=>url && !publicUrl(url))) {
      return {first,round,status:'Response evidence withheld',on:{status:'withheld'},off:{status:'withheld'}};
    }
    const status = raw ? timingPairStatus(pair, {aa}) : pair.status;
    return {first,round,status:pairStatuses.has(status) ? status : 'Replay incomplete',on:sample(pair.on),off:sample(pair.off)};
  });
}

function metricSummary(summaries, pairs, metric) {
  const summary = summaries?.[metric];
  if (!summary || !(summary.count || summary.late.on || summary.late.off)) return;
  const destinations = new Set(pairs.filter(pair=>usable(pair,metric)).map(pair=>pair.on.destinationKey));
  return {...summary,
    ...(destinations.size === 1 && !destinations.has(undefined) && {destination:[...destinations][0]}),
    ...(destinations.size > 1 && {mixedDestinations:true}),
  };
}

function usable(pair, metric) {
  return pair.status === 'Comparable' && Number.isFinite(pair.on.metrics[metric]) && Number.isFinite(pair.off.metrics[metric]);
}

function controlNoise(cases, metric, threshold) {
  const absolute = [];
  let blocks = 0, flagged = 0;
  for (const entry of cases) {
    if (entry.interrupted) continue;
    const pairs = entry.rows.firefox.controlPairs;
    const delta = pair => pair.on.metrics[metric] - pair.off.metrics[metric];
    for (const pair of pairs) if (usable(pair,metric)) absolute.push(Math.abs(delta(pair)));
    for (let i=0; i+1<pairs.length; i+=2) {
      const [first, second] = pairs.slice(i,i+2);
      if (!usable(first,metric) || !usable(second,metric) || first.on.destinationKey !== second.on.destinationKey) continue;
      blocks++;
      if (delta(first) > threshold && delta(second) > threshold) flagged++;
    }
  }
  absolute.sort((a,b)=>a-b);
  return {p95:absolute[Math.ceil(.95*absolute.length)-1] ?? null,blocks,flagged};
}

async function build(id, run, {raw = false,control = false,replaceReport = false} = {}) {
  assert.ok(run.completedAt);
  const browsers = control ? ['firefox'] : ['chrome','firefox'];
  const threshold = control ? study.threshold : run.screenThresholdMs;
  let withheld = 0, trials = 0, incomplete = 0;
  const entries = new Map();
  for (const row of run.results) {
    assert.ok(browsers.includes(row.engine));
    assert.equal(row.pairs.length,run.rounds);
    if (control) assert.equal(row.controlPairs.length,run.rounds);
    const url = publicUrl(row.url), target = publicUrl(row.target);
    if (!url || !target) {
      withheld++;
      continue;
    }
    const key = JSON.stringify([url,target,row.hoverMs]);
    const site = siteKey(url);
    if (!entries.has(key)) entries.set(key, {site,url,target,hoverMs:row.hoverMs,rank:ranks.get(site),
      inspect:sourceTargets.has(JSON.stringify([url,target])), interrupted:control && site === study.interruptedSite,
      destinations:new Map(),rows:{}});
    const entry = entries.get(key);
    assert.ok(!entry.rows[row.engine], 'Duplicate timing case');
    const {destinations} = entry;
    const allPairs = [...row.pairs,...(row.controlPairs ?? [])];
    for (const pair of allPairs) for (const sample of [pair.on,pair.off]) {
      trials++;
      incomplete += Number(sample.status !== 'measured');
      if (raw && sample.url && !destinations.has(sample.url)) destinations.set(sample.url,destinations.size+1);
    }
    const pairs = publicPairs(row.pairs,destinations,raw);
    const controlPairs = control ? publicPairs(row.controlPairs,destinations,raw,true) : undefined;
    const byGroup = Object.fromEntries(groups.map(group=>[group,group === 'all' ? pairs : pairs.filter(pair=>reuseGroup(pair) === group)]));
    entry.rows[row.engine] = {pairs,controlPairs,byGroup,summaries:summarizeGroups(pairs),
      control:controlPairs && summarizePairs(controlPairs)};
  }
  const cases = [...entries.values()].sort((a,b)=>(a.rank ?? Infinity) - (b.rank ?? Infinity) ||
    a.site.localeCompare(b.site,'en') || a.target.localeCompare(b.target,'en') || a.hoverMs-b.hoverMs);
  const {builds, startedAt, completedAt, hoverMs, rounds, warmupRounds, windowMs, pressMs, replayRecovery,
    coverage, githubRunIds} = run;
  const meta = {id, mode:control ? 'retest' : 'screen', environment:control ? 'Local macOS · Apple silicon' : 'Linux · GitHub Actions',
    builds, startedAt, completedAt, hoverMs, rounds, warmupRounds, windowMs, pressMs, replayRecovery,
    sourceRun, rankSource:'HTTP Archive', threshold, browsers, metrics:timingMetrics, groups:reuseGroups,
    control, trials, incomplete, withheld, publicationCategories:categories, coverage, githubRunIds};
  const root = join('timings',id);
  const manifest = {...meta,samplesPerFile,cases:cases.map(({rows,destinations,...entry})=>({...entry,browsers:browsers.filter(browser=>rows[browser])}))};
  await write(join(root,'manifest.json'), manifest);
  for (const metric of metrics) {
    const indexed = cases.map(({rows})=>Object.fromEntries(Object.entries(rows).map(([browser,row])=>[browser,{
      groups:Object.fromEntries(groups.flatMap(group=>{
        const summary = metricSummary(row.summaries[group],row.byGroup[group],metric);
        return summary ? [[group,summary]] : [];
      })),
      control:control ? metricSummary(row.control,row.controlPairs,metric) : undefined,
    }])));
    await write(join(root,'metrics',metric+'.json'),{rows:indexed,noise:control ? controlNoise(cases,metric,threshold) : undefined});
  }
  const evidence = cases.map(({rows})=>Object.fromEntries(Object.entries(rows).map(([browser,{pairs,controlPairs}])=>[browser,{pairs,controlPairs}])));
  for (let i=0; i<evidence.length; i+=samplesPerFile) {
    await write(join(root,'samples',Math.floor(i/samplesPerFile)+'.json'),evidence.slice(i,i+samplesPerFile));
  }
  if (control || replaceReport) {
    const reportPath = control ? join(root,'report.json') : 'timing-report.json';
    await write(reportPath,{...meta,screenThresholdMs:run.screenThresholdMs,results:cases.flatMap(({rows,url,target,hoverMs,interrupted})=>
      Object.entries(rows).map(([engine,{pairs,controlPairs}])=>({url,target,hoverMs,interrupted,engine,pairs,controlPairs}))) });
  }
  console.log(JSON.stringify({id,sites:new Set(cases.map(entry=>entry.site)).size,cases:cases.length,withheld,trials,incomplete}));
}

await Promise.all([build('linux-ci',screen,{raw:rawScreen,replaceReport:rawScreen}),
  retest && build('mac-retest',retest,{raw:true,control:true})]);
