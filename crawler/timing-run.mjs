import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {median, reuseGroup, timingPairStatus} from './timing-report.mjs';

export const timingEngines = ['chrome','firefox'];

export function timingInputCases(input, screen) {
  if (Array.isArray(input)) return input;
  if (input?.mode === 'screen') {
    if (!input.completedAt || input.shard?.total !== 1) {
      throw Error('Merge all completed screening shards before selecting follow-ups');
    }
    return input.followups;
  }
  const targets = input?.sites?.flatMap(site => site.targets.map(target => ({...target, site:site.url}))) ?? input?.targets;
  return targets?.filter(row => screen || (row.chrome?.outcome === 'ready' && ['response','failed','sent'].includes(row.firefox?.outcome)))
    .map(row => ({url:row.site, target:row.url}));
}

export function timingCohort(cases) {
  return {
    id:createHash('sha256').update(JSON.stringify(cases)).digest('hex'),
    count:cases.length,
  };
}

export function shardIndices(count, {index,total}) {
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(total) || index < 1 || index > total || total > count) {
    throw Error('Use --shard k/n with 1 <= k <= n <= the number of selected cases');
  }
  return Array.from({length:Math.ceil((count - index + 1) / total)}, (_, position) => index - 1 + position * total);
}

export function validateTimingCase(rows, plan, engine, entry, caseIndex) {
  assert.deepEqual(rows.map(row => row.hoverMs), plan.hoverMs, 'Checkpoint has different hover times');
  for (const row of rows) {
    assert.equal(row.engine, engine, 'Checkpoint has a different browser');
    assert.equal(row.caseIndex, caseIndex, 'Checkpoint has a different case index');
    assert.equal(row.url, entry.url, 'Checkpoint has a different entry URL');
    assert.equal(row.target, entry.target, 'Checkpoint has a different target');
    assert.equal(row.pairs.length, plan.rounds, 'Checkpoint has a different round count');
    assert.ok(row.pairs.every(pair => pair.on?.status && pair.off?.status), 'Checkpoint has an incomplete pair');
  }
}

function timingFollowups(results, threshold) {
  const followups = [];
  for (const rows of Map.groupBy(results, row => row.caseIndex).values()) {
    const reasons = new Set();
    const observedAttempt = rows.some(row => row.pairs.some(pair => pair.on.speculated || pair.on.deliveryType === 'navigational-prefetch'));
    for (const {engine,pairs} of rows) {
      const comparable = pairs.filter(pair => timingPairStatus(pair) === 'Comparable');
      const deltas = comparable.flatMap(({on,off}) => {
        const enabled = on.metrics.clickToResponseStart;
        const disabled = off.metrics.clickToResponseStart;
        return Number.isFinite(enabled) && Number.isFinite(disabled) ? [enabled - disabled] : [];
      });
      const delta = median(deltas);
      if (delta !== null && Math.abs(delta) >= threshold) reasons.add(engine + ' timing delta');
      if (pairs.some(pair => pair.on.prefetch === 'failed')) reasons.add(engine + ' prefetch failed');
      if (comparable.some(pair => reuseGroup(pair) === 'unused')) reasons.add(engine + ' prefetch reuse not reported');
      if (observedAttempt && pairs.some(pair => timingPairStatus(pair) === 'Prefetch attempt unobserved')) {
        reasons.add(engine + ' prefetch attempt unobserved');
      }
    }
    if (reasons.size) {
      const [{url,target}] = rows;
      followups.push({url,target,reasons:[...reasons]});
    }
  }
  return followups;
}

export function timingRun(plan, startedAt, completedAt, builds, results) {
  return {
    ...plan, startedAt, completedAt, builds, results,
    ...(plan.mode === 'screen' && {followups:timingFollowups(results, plan.screenThresholdMs)}),
  };
}

export function mergeTimingRuns(runs) {
  if (!runs.length) throw Error('Provide all completed timing shards');
  const planOf = ({mode,rounds,windowMs,pressMs,hoverMs,warmupRounds,screenThresholdMs,cohort}) =>
    ({mode,rounds,windowMs,pressMs,hoverMs,warmupRounds,screenThresholdMs,cohort});
  const [first] = runs;
  const plan = planOf(first);
  assert.ok(timingEngines.every(engine => first.builds?.[engine]?.version), 'Missing browser builds');
  const {total} = first.shard;
  assert.equal(runs.length, total, 'Provide every shard from the same cohort');
  const seen = new Set();
  const cases = new Map();
  for (const run of runs) {
    assert.ok(run.startedAt && run.completedAt, 'Timing shard is incomplete');
    assert.deepEqual(planOf(run), plan, 'Shards have different cohorts or timing settings');
    assert.deepEqual(run.builds, first.builds, 'Shards used different browser builds');
    assert.equal(run.shard.total, total, 'Shard counts differ');
    assert.ok(!seen.has(run.shard.index), 'Duplicate timing shard');
    seen.add(run.shard.index);
    const indices = shardIndices(plan.cohort.count, run.shard);
    const rowsByCase = Map.groupBy(run.results, row => row.caseIndex);
    assert.deepEqual([...rowsByCase.keys()].sort((a,b) => a - b), indices, 'Unexpected or missing cases in shard');
    for (const [caseIndex, rows] of rowsByCase) {
      const [{url,target}] = rows;
      const results = timingEngines.map(engine => {
        const selected = rows.filter(row => row.engine === engine);
        validateTimingCase(selected, plan, engine, {url,target}, caseIndex);
        return selected;
      });
      assert.equal(rows.length, timingEngines.length * plan.hoverMs.length, 'Unexpected rows in shard');
      cases.set(caseIndex, {url,target,results});
    }
  }
  const ordered = [...cases].sort(([a], [b]) => a - b).map(([,record]) => record);
  assert.deepEqual(timingCohort(ordered.map(({url,target}) => ({url,target}))), plan.cohort, 'Merged cases differ from the original cohort');
  const results = timingEngines.flatMap((_, i) => ordered.flatMap(record => record.results[i]));
  return timingRun({...plan, shard:{index:1,total:1}},
    runs.map(run => run.startedAt).sort()[0], runs.map(run => run.completedAt).sort().at(-1), first.builds, results);
}
