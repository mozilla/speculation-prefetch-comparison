import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {timingMetrics,timingPairStatus} from './timing-report.mjs';
import {shardIndices,timingEngines} from './timing-run.mjs';

const [source,destination] = process.argv.slice(2);
if (!source || !destination) throw Error('Provide an input screen and an output artifact');
const run = JSON.parse(await readFile(source,'utf8'));
assert.equal(run.mode,'screen');
assert.ok(run.completedAt);
const {mode,startedAt,completedAt,builds,windowMs,pressMs,hoverMs,rounds,warmupRounds,
  screenThresholdMs,cohort,shard} = run;
const indices = shardIndices(cohort.count,shard);
const byCase = Map.groupBy(run.results,row=>row.caseIndex);
assert.deepEqual([...byCase.keys()].sort((a,b)=>a-b),indices);
const metricKeys = Object.keys(timingMetrics);
const statuses = new Set(['measured','entry-unavailable','target-unavailable','link-unavailable','click-missed',
  'navigation-unobserved','replay-error']);
const deliveryTypes = new Set(['','cache','navigational-prefetch']);
const prefetchStates = new Set(['ready','response','failed','sent','none']);
const followups = new Set(run.followups.map(({url,target})=>JSON.stringify([url,target])));
const output = [];
const flagged = [];
for (const caseIndex of indices) {
  const rows = byCase.get(caseIndex);
  assert.equal(rows.length, timingEngines.length * hoverMs.length);
  const [{url,target}] = rows;
  if (followups.has(JSON.stringify([url,target]))) flagged.push(caseIndex);
  const destinations = new Map();
  function sample(observation) {
    if (observation.url && !destinations.has(observation.url)) {
      destinations.set(observation.url, destinations.size + 1);
    }
    return {
      status:statuses.has(observation.status) ? observation.status : 'replay-error',
      destinationKey:destinations.get(observation.url),
      http:Number.isInteger(observation.http) && observation.http >= 0 && observation.http < 600 ? observation.http : undefined,
      lcpSupported:observation.lcpSupported === true,
      prefetch:prefetchStates.has(observation.prefetch) ? observation.prefetch : undefined,
      deliveryType:deliveryTypes.has(observation.deliveryType) ? observation.deliveryType : null,
      late:metricKeys.filter(key=>observation.late?.includes(key)),
      metrics:Object.fromEntries(metricKeys.map(key=>[key,
        Number.isFinite(observation.metrics?.[key]) ? observation.metrics[key] : null])),
    };
  }
  for (const row of rows) {
    assert.equal(row.pairs.length,rounds);
    output.push({
      caseIndex, engine:row.engine, hoverMs:row.hoverMs,
      pairs:row.pairs.map(pair=>({first:pair.first, status:timingPairStatus(pair), on:sample(pair.on), off:sample(pair.off)})),
    });
  }
}
await writeFile(destination,JSON.stringify({mode,startedAt,completedAt,builds,windowMs,pressMs,hoverMs,rounds,
  warmupRounds,screenThresholdMs,cohort,shard,flagged,results:output})+'\n');
