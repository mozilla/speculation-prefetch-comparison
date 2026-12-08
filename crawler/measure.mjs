import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {dirname} from 'node:path';
import {parseArgs} from 'node:util';
import {launch} from './browsers.mjs';
import {clean, measureNavigation} from './replay.mjs';

const {values} = parseArgs({options:{
  cases:{type:'string'}, output:{type:'string'}, rounds:{type:'string',default:'10'},
  window:{type:'string',default:'5000'}, hover:{type:'string',default:'100,2000'}, press:{type:'string',default:'100'},
  limit:{type:'string'},
}});
if (!values.cases || !values.output) throw Error('Provide --cases and --output');
const rounds = Number(values.rounds);
const windowMs = Number(values.window);
const pressMs = Number(values.press);
const hovers = values.hover.split(',').map(Number);
const limit = values.limit ? Number(values.limit) : Infinity;
if (![rounds,windowMs,pressMs,...hovers].every(Number.isInteger) || rounds < 2 || rounds % 2 || windowMs < 1000 ||
    pressMs < 0 || hovers.some(hover => hover < 0) || new Set(hovers).size !== hovers.length || !(limit >= 1)) {
  throw Error('Invalid timing settings: rounds must be even and hover values distinct');
}
const input = JSON.parse(await readFile(values.cases, 'utf8'));
const crawlTargets = input.sites?.flatMap(site => site.targets.map(target => ({...target, site:site.url}))) ?? input.targets;
const rows = Array.isArray(input) ? input : crawlTargets
  .filter(row => row.chrome?.outcome === 'ready' && ['response','failed','sent'].includes(row.firefox?.outcome))
  .map(row => ({url:row.site, target:row.url}));
const cases = [...new Map(rows.map(({url,target}) => {
  const entry = {url:clean(url),target:clean(target)};
  if (!entry.url || !entry.target || entry.url === entry.target) throw Error('Provide a valid entry URL and a distinct target URL');
  return [JSON.stringify(entry), entry];
})).values()].slice(0, limit);
if (!cases.length) throw Error('No timing cases provided');

const startedAt = new Date().toISOString();
const builds = {};
const results = [];
for (const engine of ['chrome','firefox']) {
  const enabled = await launch(engine, {geckoLog:false});
  let disabled;
  try {
    disabled = await launch(engine, {disableSpeculation:true, geckoLog:false});
    if (enabled.version !== disabled.version || enabled.build.id !== disabled.build.id ||
        enabled.build.revision !== disabled.build.revision) throw Error('Browser builds differ between arms');
    if (engine === 'firefox') {
      if (enabled.build.preferences['dom.speculation_rules.enabled']?.value !== true ||
          enabled.build.preferences['dom.speculation_rules.prefetch.dry_run']?.value !== false ||
          disabled.build.preferences['dom.speculation_rules.enabled']?.value !== false) {
        throw Error('Firefox speculation preferences do not match the timing arms');
      }
    }
    builds[engine] = {version:enabled.version, id:enabled.build.id, revision:enabled.build.revision};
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
    for (const entry of cases) {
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
      for (const [hoverMs, pairs] of series) results.push({...entry, engine, hoverMs, pairs});
    }
  } finally {
    await Promise.allSettled([enabled.stop(), disabled?.stop()]);
  }
}
await mkdir(dirname(values.output), {recursive:true});
await writeFile(values.output, JSON.stringify({startedAt, completedAt:new Date().toISOString(), builds,
  windowMs, pressMs, hoverMs:hovers, rounds, warmupRounds:1, results}, null, 2) + '\n');
