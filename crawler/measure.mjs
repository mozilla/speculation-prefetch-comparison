import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {dirname} from 'node:path';
import {parseArgs} from 'node:util';
import {launch} from './browsers.mjs';
import {clean, measureNavigation} from './replay.mjs';

const {values} = parseArgs({options:{
  cases:{type:'string'}, output:{type:'string'}, rounds:{type:'string',default:'3'},
  window:{type:'string',default:'5000'}, dwell:{type:'string',default:'1600'},
}});
if (!values.cases || !values.output) throw Error('Provide --cases and --output');
const rounds = Number(values.rounds);
const windowMs = Number(values.window);
const dwellMs = Number(values.dwell);
if (![rounds,windowMs,dwellMs].every(Number.isInteger) || rounds < 1 || windowMs < 1000 || dwellMs < 0) {
  throw Error('Invalid timing settings');
}
const input = JSON.parse(await readFile(values.cases, 'utf8'));
const cases = (Array.isArray(input) ? input : input.targets.map(row => ({url:row.site,target:row.url}))).map(({url,target}) => {
  const entry = {url:clean(url),target:clean(target)};
  if (!entry.url || !entry.target || entry.url === entry.target) throw Error('Provide a valid entry URL and a distinct target URL');
  return entry;
});
if (!cases.length) throw Error('No timing cases provided');

const startedAt = new Date().toISOString();
const builds = {};
const results = [];
for (const engine of ['chrome','firefox']) {
  const enabled = await launch(engine);
  let disabled;
  try {
    disabled = await launch(engine, {disableSpeculation:true});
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
    for (const entry of cases) {
      const pairs = [];
      for (let round = 0; round < rounds; round++) {
        const order = round % 2 ? ['on','off'] : ['off','on'];
        const pair = {first:order[0]};
        for (const arm of order) {
          try {
            pair[arm] = await measureNavigation(entry, arm === 'on' ? enabled : disabled, dwellMs, windowMs);
          } catch (error) {
            pair[arm] = {status:'replay-error', error:error.message};
          }
        }
        pairs.push(pair);
        console.log(JSON.stringify({engine, entry:entry.url, round:round+1,
          on:pair.on.status, off:pair.off.status, reused:pair.on.deliveryType === 'navigational-prefetch',
          onPrefetch:pair.on.speculated, offPrefetch:pair.off.speculated, response:[pair.on.http,pair.off.http]}));
      }
      results.push({...entry, engine, pairs});
    }
  } finally {
    await Promise.allSettled([enabled.stop(), disabled?.stop()]);
  }
}
await mkdir(dirname(values.output), {recursive:true});
await writeFile(values.output, JSON.stringify({startedAt, completedAt:new Date().toISOString(), builds,
  windowMs, dwellMs, rounds, results}, null, 2) + '\n');
