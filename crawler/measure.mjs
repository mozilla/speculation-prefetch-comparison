import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {launch, wait} from './browsers.mjs';
import {clean, measureNavigation} from './replay.mjs';
import {openTimingProgress, readTimingJSON, writeTimingJSON} from './timing-progress.mjs';
import {shardIndices, timingCohort, timingEngines, timingInputCases, timingRun, validateTimingCase} from './timing-run.mjs';

const {values} = parseArgs({options:{
  cases:{type:'string'}, output:{type:'string'}, rounds:{type:'string'},
  window:{type:'string',default:'5000'}, hover:{type:'string'}, press:{type:'string',default:'100'},
  limit:{type:'string'}, screen:{type:'boolean'}, 'screen-threshold':{type:'string'},
  resume:{type:'boolean'}, shard:{type:'string',default:'1/1'}, engine:{type:'string'},
}});
if (!values.cases || !values.output) throw Error('Provide --cases and --output');
if (values.engine && !timingEngines.includes(values.engine)) throw Error('Use --engine chrome or --engine firefox');
const rounds = Number(values.rounds ?? (values.screen ? 2 : 10));
const windowMs = Number(values.window);
const pressMs = Number(values.press);
const hovers = (values.hover ?? (values.screen ? '100' : '100,2000')).split(',')
  .map(hover => hover.trim() ? Number(hover) : NaN);
const limit = values.limit === undefined ? Infinity : Number(values.limit);
const screenThresholdMs = Number(values['screen-threshold'] ?? 100);
if (![rounds,windowMs,pressMs,...hovers].every(Number.isSafeInteger) || rounds < 2 || rounds % 2 || windowMs < 1000 ||
    pressMs < 0 || hovers.some(hover => hover < 0) || new Set(hovers).size !== hovers.length ||
    (values.limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1))) {
  throw Error('Invalid timing settings. Use an even round count, distinct non-negative hover times, a window of at least 1000 ms, and a positive case limit.');
}
if (values['screen-threshold'] !== undefined && (!values.screen || !Number.isFinite(screenThresholdMs) || screenThresholdMs <= 0)) {
  throw Error('Use a positive --screen-threshold in milliseconds with --screen');
}
const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(values.shard);
if (!match) throw Error('Use --shard k/n with one-based shard numbers');
const shard = {index:Number(match[1]),total:Number(match[2])};
const input = JSON.parse(await readFile(values.cases, 'utf8'));
const rows = timingInputCases(input, values.screen);
if (!Array.isArray(rows)) throw Error('Provide a case list, crawl report, or completed screening run');
const cases = [...new Map(rows.map(({url,target}) => {
  const entry = {url:clean(url),target:clean(target)};
  if (!entry.url || !entry.target || entry.url === entry.target) throw Error('Provide a valid entry URL and a distinct target URL');
  return [JSON.stringify(entry), entry];
})).values()].slice(0, limit);
if (!cases.length) throw Error('No timing cases provided');
const indices = shardIndices(cases.length, shard);
const plan = {mode:values.screen ? 'screen' : 'measurement', windowMs, pressMs, hoverMs:hovers,
  rounds, warmupRounds:1, ...(values.screen && {screenThresholdMs}), cohort:timingCohort(cases), shard};
const progress = await openTimingProgress(values.output, plan, values.resume);

async function startBrowser(engine, options) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await launch(engine, options);
    } catch (error) {
      if (attempt === 3) throw error;
      console.log('Retrying ' + engine + ' startup after attempt ' + attempt);
      await wait(attempt * 1000);
    }
  }
}

const builds = {};
const results = [];
let completedAt = progress.startedAt;
for (const engine of timingEngines) {
  const buildPath = progress.path(engine + '-build');
  const priorBuild = await readTimingJSON(buildPath);
  const saved = new Map();
  const pending = [];
  for (const index of indices) {
    const record = await readTimingJSON(progress.path(engine + '-' + index));
    if (record) {
      assert.ok(priorBuild && record.completedAt, 'Checkpoint is missing its build or completion time');
      validateTimingCase(record.rows, plan, engine, cases[index], index);
      saved.set(index, record.rows);
      if (record.completedAt > completedAt) completedAt = record.completedAt;
    } else {
      pending.push(index);
    }
  }
  if (!pending.length) {
    builds[engine] = priorBuild;
    results.push(...indices.flatMap(index => saved.get(index)));
    continue;
  }
  if (values.engine && values.engine !== engine) continue;
  const enabled = await startBrowser(engine, {geckoLog:false});
  let disabled;
  try {
    disabled = await startBrowser(engine, {disableSpeculation:true, geckoLog:false});
    if (enabled.version !== disabled.version || enabled.build.id !== disabled.build.id ||
        enabled.build.revision !== disabled.build.revision) throw Error('Browser builds differ between arms');
    if (engine === 'firefox') {
      if (enabled.build.preferences['dom.speculation_rules.enabled']?.value !== true ||
          enabled.build.preferences['dom.speculation_rules.prefetch.dry_run']?.value !== false ||
          disabled.build.preferences['dom.speculation_rules.enabled']?.value !== false) {
        throw Error('Firefox speculation preferences do not match the timing arms');
      }
    }
    const {id,revision} = enabled.build;
    const build = {version:enabled.version, ...(id && {id}), ...(revision && {revision})};
    if (priorBuild) assert.deepEqual(build, priorBuild, 'Resume requires the same ' + engine + ' build');
    else await writeTimingJSON(buildPath,build);
    builds[engine] = build;
    const trial = async (entry, order, hoverMs) => {
      const pair = {first:order[0]};
      for (const arm of order) {
        try {
          pair[arm] = await measureNavigation(entry, arm === 'on' ? enabled : disabled, hoverMs, pressMs, windowMs);
        } catch (error) {
          pair[arm] = {status:'replay-error', error:error.message};
        }
      }
      return pair;
    };
    for (const index of pending) {
      const entry = cases[index];
      const warmup = await trial(entry, ['off','on'], hovers.at(-1));
      console.log(JSON.stringify({engine, entry:entry.url, warmup:true, on:warmup.on.status, off:warmup.off.status}));
      const series = new Map(hovers.map(hoverMs => [hoverMs, []]));
      for (let round = 0; round < rounds; round++) {
        const order = round % 2 ? ['on','off'] : ['off','on'];
        for (const hoverMs of round % 2 ? [...hovers].reverse() : hovers) {
          const pair = await trial(entry, order, hoverMs);
          series.get(hoverMs).push(pair);
          console.log(JSON.stringify({engine, entry:entry.url, round:round+1, hoverMs,
            on:pair.on.status, off:pair.off.status, reused:pair.on.deliveryType === 'navigational-prefetch',
            onPrefetch:pair.on.speculated, offPrefetch:pair.off.speculated, response:[pair.on.http,pair.off.http]}));
        }
      }
      const rows = [...series].map(([hoverMs,pairs]) => ({...entry, caseIndex:index, engine, hoverMs, pairs}));
      const timestamp = new Date().toISOString();
      await writeTimingJSON(progress.path(engine + '-' + index),{completedAt:timestamp,rows});
      if (timestamp > completedAt) completedAt = timestamp;
      saved.set(index, rows);
      console.log(JSON.stringify({engine, entry:entry.url, completedCases:saved.size, plannedCases:indices.length}));
    }
  } finally {
    await Promise.allSettled([enabled.stop(), disabled?.stop()]);
  }
  results.push(...indices.flatMap(index => saved.get(index)));
}
if (results.length === timingEngines.length * indices.length * hovers.length) {
  const report = timingRun(plan, progress.startedAt, completedAt, builds, results);
  await writeTimingJSON(values.output,report,{replace:true});
}
await new Promise(resolve => process.stdout.write('',resolve));
process.exit(0);
