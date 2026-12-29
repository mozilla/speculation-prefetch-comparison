import assert from 'node:assert/strict';
import {createCipheriv,createDecipheriv,createHash,randomBytes} from 'node:crypto';
import {mkdir,readFile,readdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {gzipSync,gunzipSync} from 'node:zlib';
import {clean} from './replay.mjs';
import {mergeTimingRuns,timingCohort} from './timing-run.mjs';

const root = '.work/archive-timing';
const shardCount = 48;
const expectedCases = 2471;
const digest = '5246f5b5e35bbea9a6b7bcede3b5cc57ad36930531bce19e12e6c16639d7cf67';
const [operation,input,output] = process.argv.slice(2);

function artifactKey() {
  const value = process.env.DAILY_CRAWL_ARTIFACT_KEY ?? '';
  assert.match(value,/^[a-f0-9]{64}$/,'Missing or invalid artifact encryption key');
  return Buffer.from(value,'hex');
}

async function cases() {
  const parts = [1,2,3].map(index=>process.env['ARCHIVE_TIMING_CASES_'+index]?.trim());
  assert.ok(parts.every(Boolean),'Missing one or more timing cohort parts');
  const data = gunzipSync(Buffer.from(parts.join(''),'base64'));
  assert.equal(createHash('sha256').update(data).digest('hex'),digest,'Unexpected timing cohort');
  const rows = JSON.parse(data).map(row=>({url:clean(row.url),target:clean(row.target)}));
  assert.equal(rows.length,expectedCases);
  assert.equal(new Set(rows.map(row=>row.url)).size,expectedCases);
  assert.ok(rows.every(row=>row.url && row.target && row.url!==row.target));
  return rows;
}

async function seal() {
  assert.ok(input && output,'Provide the timing report and artifact path');
  const data = await readFile(input);
  const run = JSON.parse(data);
  assert.equal(run.shard.total,shardCount);
  assert.equal(run.cohort.count,expectedCases);
  assert.ok(run.completedAt,'Timing shard did not finish');
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm',artifactKey(),nonce);
  const body = Buffer.concat([cipher.update(gzipSync(data)),cipher.final()]);
  await writeFile(output,Buffer.concat([nonce,cipher.getAuthTag(),body]));
}

async function merge() {
  const key = artifactKey();
  const path = join(root,'shards');
  assert.equal((await readdir(path)).length,shardCount,'Missing timing artifacts');
  const runs = await Promise.all(Array.from({length:shardCount},async (_,index)=>{
    const data = await readFile(join(path,`${index+1}.bin`));
    const cipher = createDecipheriv('aes-256-gcm',key,data.subarray(0,12));
    cipher.setAuthTag(data.subarray(12,28));
    const run = JSON.parse(gunzipSync(Buffer.concat([cipher.update(data.subarray(28)),cipher.final()])));
    assert.equal(run.shard.index,index+1,'Unexpected timing shard');
    return run;
  }));
  const run = mergeTimingRuns(runs);
  assert.deepEqual(run.cohort,timingCohort(await cases()));
  assert.equal(run.mode,'screen');
  assert.equal(run.rounds,2);
  assert.deepEqual(run.hoverMs,[100]);
  assert.equal(run.builds.chrome.version,'Chrome/158.0.8127.108');
  assert.equal(run.builds.firefox.id,process.env.NIGHTLY_BUILD);
  console.log(JSON.stringify({cases:run.cohort.count,shards:shardCount,builds:run.builds}));
  await writeFile(join(root,'run.json'),JSON.stringify({...run,sourceRun:'2026-12-09-http-archive',
    githubRunIds:[Number(process.env.GITHUB_RUN_ID)],
    coverage:{archiveEntries:4033,screened:3939,excluded:94,timingCases:expectedCases}})+'\n');
}

if (operation==='cohort') {
  await mkdir(root,{recursive:true});
  await writeFile(join(root,'cases.json'),JSON.stringify(await cases())+'\n',{mode:0o600});
} else if (operation==='seal') await seal();
else if (operation==='merge') await merge();
else throw Error('Provide cohort, seal INPUT OUTPUT, or merge');
