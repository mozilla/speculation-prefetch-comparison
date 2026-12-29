import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {isGap,siteKey} from '../report-metrics.mjs';
import {launch} from './browsers.mjs';
import {replay} from './replay.mjs';

const shard = Number(process.env.SHARD);
assert.ok(Number.isInteger(shard) && shard>=0 && shard<10);
const read = async day=>JSON.parse(await readFile(`.work/${day}.json`,'utf8'));
const [prior,current] = await Promise.all([read('before'),read('after')]);
const previousGaps = new Set(prior.targets.filter(row=>isGap(row,true)).map(row=>siteKey(row.site)));
const fresh = current.targets.filter(row=>isGap(row,true) && !previousGaps.has(siteKey(row.site)));
assert.equal(new Set(fresh.map(row=>siteKey(row.site))).size,20);
assert.equal(fresh.length,20);
assert.equal(prior.meta.chrome,current.meta.chrome);
assert.equal(prior.meta.dwellMs,current.meta.dwellMs);
const rounds = Number(process.env.ROUNDS ?? 4);
assert.ok(Number.isInteger(rounds) && rounds>0 && rounds%2===0);
const targetSite = process.env.TARGET_SITE;
const cases = targetSite ? fresh.filter(row=>siteKey(row.site)===targetSite) : fresh.filter((_,index)=>index%10===shard);
assert.equal(cases.length,targetSite ? 1 : 2);

const summary = observation=>({outcome:observation.outcome,http:observation.http,
  error:/^NS_[A-Z_]+$/.test(observation.detail) ? observation.detail : undefined,
  state:observation.activation.state,delivery:observation.activation.deliveryType});
for (const row of cases) {
  const site = siteKey(row.site);
  const browsers = [];
  try {
    const chrome = await launch('chrome');
    browsers.push(chrome);
    assert.equal(chrome.version,`Chrome/${current.meta.chrome}`);
    const nightly = [];
    for (const [bin,report] of [[process.env.BEFORE_BIN,prior],[process.env.AFTER_BIN,current]]) {
      process.env.FIREFOX_BIN = bin;
      const browser = await launch('firefox');
      browsers.push(browser);
      assert.equal(browser.build.id,report.meta.firefoxId);
      nightly.push(browser);
    }
    for (let round=1;round<=rounds;round++) {
      for (const index of round%2 ? [0,1] : [1,0]) {
        const build = index===0 ? 'before' : 'after';
        try {
          const attempt = await replay({url:row.site},[chrome,nightly[index]],current.meta.dwellMs,null,row.url);
          const [target] = attempt.targets;
          console.log(JSON.stringify({site,round,build,coverage:attempt.coverage,...(target && {
            chrome:summary(target.chrome),firefox:summary(target.firefox),verdict:target.activationVerdict,
            sameEntry:attempt.chrome.url===row.chromePage && attempt.firefox.url===row.firefoxPage,
            observedExpectedDestination:target.chrome.activation.url===row.chrome.activation.url &&
              target.firefox.activation.url===row.chrome.activation.url,
          })}));
        } catch {
          console.log(JSON.stringify({site,round,build,coverage:'Replay error'}));
        }
      }
    }
  } finally {
    await Promise.allSettled(browsers.map(browser=>browser.stop()));
  }
}
await new Promise(resolve=>process.stdout.write('',resolve));
process.exit(0);
