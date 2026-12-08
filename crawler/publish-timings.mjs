import {readFile, writeFile} from 'node:fs/promises';
import {loadPublicationPolicy} from './publication-policy.mjs';
import {reuseGroups, summarizeGroups, timingMetrics, timingPairStatus} from './timing-report.mjs';

const [source,destination] = process.argv.slice(2);
if (!source || !destination) throw Error('Provide the raw timing run and destination file');
const run = JSON.parse(await readFile(source, 'utf8'));
if (!run.completedAt || !run.results.length || run.results.some(result => result.pairs.length !== run.rounds)) {
  throw Error('Incomplete timing run');
}
const config = JSON.parse(await readFile(new URL('./public-evidence.json',import.meta.url), 'utf8'));
const {publicUrl,categories} = await loadPublicationPolicy(config.excludedHostFingerprints);

function sample(observation) {
  return {
    status:observation.status, url:publicUrl(observation.url), deliveryType:observation.deliveryType,
    lcpSupported:observation.lcpSupported, prefetch:observation.prefetch, http:observation.http,
    late:observation.late ?? [], navigation:observation.navigation,
    metrics:Object.fromEntries(Object.keys(timingMetrics).map(key => [key,
      Number.isFinite(observation.metrics?.[key]) ? observation.metrics[key] : null])),
  };
}

const results = run.results.flatMap(result => {
  const url = publicUrl(result.url);
  const target = publicUrl(result.target);
  if (!url || !target) return [];
  const pairs = result.pairs.filter(({on,off}) =>
    [on.source,off.source,on.url,off.url].every(value => !value || publicUrl(value)))
    .map(pair => ({first:pair.first, status:timingPairStatus(pair), on:sample(pair.on), off:sample(pair.off)}));
  return [{url,target, engine:result.engine, hoverMs:result.hoverMs, pairs, summary:summarizeGroups(pairs)}];
});
const {startedAt,completedAt,builds,windowMs,pressMs,hoverMs,rounds,warmupRounds} = run;
await writeFile(destination, JSON.stringify({startedAt,completedAt,builds,windowMs,pressMs,hoverMs,rounds,warmupRounds,
  metrics:timingMetrics, groups:reuseGroups, publicationCategories:categories, results}) + '\n');
