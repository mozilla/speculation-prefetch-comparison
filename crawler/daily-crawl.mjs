import {extendCohort} from './prerender-cohort.mjs';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createCipheriv, createDecipheriv, createHash, randomBytes} from 'node:crypto';
import {mkdir, open, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {gzipSync, gunzipSync} from 'node:zlib';

const work = '.work/daily-crawl';
const cohortPath = join(work,'discovery.json');
const cohortSize = 4033;
const cohortHash = 'bd07394b94c711bbc33cd286a382c01f5ac84cdf2c5c58e24bd337eae2ae9de9';
const shardCount = 16;
const workers = 3;
const entriesPerBrowserPair = 20;
const dwellMs = 1600;
const buildFields = ['chrome','firefox','timing','dwellMs','prerenderTracking'];
const readJson = async path => JSON.parse(await readFile(path,'utf8'));
const writeJson = (path,value) => writeFile(path,JSON.stringify(value)+'\n');
const [command, shardArgument] = process.argv.slice(2);

function archiveKey() {
  const key = process.env.DAILY_CRAWL_ARTIFACT_KEY ?? '';
  assert.ok(/^[a-f0-9]{64}$/.test(key),'Missing or invalid crawl artifact key');
  return Buffer.from(key,'hex');
}

async function restoreCohort() {
  const {DAILY_CRAWL_COHORT_1:first, DAILY_CRAWL_COHORT_2:second} = process.env;
  assert.ok(first && second,'Both cohort secrets are required');
  const data = gunzipSync(Buffer.from(first.trim()+second.trim(),'base64'));
  assert.ok(createHash('sha256').update(data).digest('hex') === cohortHash,'Archive cohort checksum mismatch');
  const {rows} = JSON.parse(data);
  assert.ok(rows.length === cohortSize && new Set(rows.map(row=>row.url)).size === cohortSize,
    'Archive cohort must include exactly 4,033 distinct entry URLs');
  await mkdir(work,{recursive:true});
  const discovery=extendCohort(JSON.parse(data),process.env.DAILY_PRERENDER_CANDIDATES);
  await writeFile(cohortPath,JSON.stringify(discovery),{mode:0o600});
  console.log(JSON.stringify({entries:discovery.rows.length,prerenderAdditions:discovery.prerenderAdditions ?? 0}));
}

function sameBuild(run,reference) {
  for (const field of buildFields) {
    assert.ok(JSON.stringify(run[field]) === JSON.stringify(reference[field]),'Crawl runs differ in '+field);
  }
}

async function crawl(rows,discovery,name) {
  const output = join(work,name);
  await mkdir(output,{recursive:true});
  const input = join(output,'discovery.json');
  await writeJson(input,{...discovery,rows});
  const args = ['crawler/crawl.mjs','--output',output,'--discovery',input,
    '--limit',String(rows.length),'--workers','1','--dwell',String(dwellMs),
    ...rows.flatMap(row=>['--url',row.url])];
  const log = await open(join(output,'crawl.log'),'w',0o600);
  try {
    await new Promise((resolve,reject)=>{
      const child = spawn(process.execPath,args,{stdio:['ignore',log.fd,log.fd]});
      child.once('error',()=>reject(Error('Could not start the replay process')));
      child.once('exit',(code,signal)=>code === 0 ? resolve() : reject(Error('Replay process failed: '+(signal ?? code))));
    });
  } finally {
    await log.close();
  }
  const run = await readJson(join(output,'run.json'));
  assert.ok(run.completedAt && run.sites?.length === rows.length &&
    run.sites.every((site,index)=>site.url === rows[index].url),'Replay results do not cover the assigned entries');
  return run;
}

async function crawlBatches(rows,discovery,phase) {
  const batches = Array.from({length:Math.ceil(rows.length/entriesPerBrowserPair)},(_,index)=>{
    const start = index*entriesPerBrowserPair;
    return rows.slice(start,start+entriesPerBrowserPair);
  });
  const runs = new Array(batches.length);
  await Promise.all(Array.from({length:Math.min(workers,batches.length)},async (_,worker)=>{
    for (let index=worker; index<batches.length; index+=workers) {
      const run = await crawl(batches[index],discovery,phase+'-'+index);
      runs[index] = run;
      console.log(JSON.stringify({phase,batch:index+1,batches:batches.length,entries:run.sites.length,
        replayErrors:run.sites.filter(site=>site.coverage === 'Replay error').length}));
    }
  }));
  const reference = runs[0];
  for (const run of runs) sameBuild(run,reference);
  return {
    ...reference,
    startedAt:runs.map(run=>run.startedAt).sort()[0],
    completedAt:runs.map(run=>run.completedAt).sort().at(-1),
    sites:runs.flatMap(run=>run.sites),
  };
}

async function crawlShard(shard) {
  const discovery = await readJson(cohortPath);
  const rows = discovery.rows.filter((_,index)=>index%shardCount === shard);
  const run = await crawlBatches(rows,discovery,'replay');
  const errors = new Set(run.sites.filter(site=>site.coverage === 'Replay error').map(site=>site.url));
  if (errors.size) {
    const retry = await crawlBatches(rows.filter(row=>errors.has(row.url)),discovery,'retry');
    sameBuild(retry,run);
    const retries = new Map(retry.sites.map(site=>[site.url,site]));
    run.sites = run.sites.map(site=>retries.has(site.url) ? {...retries.get(site.url),attemptCount:2} : site);
    run.completedAt = retry.completedAt;
  }
  await writeJson(join(work,'shard.json'),run);
  console.log(JSON.stringify({shard,entries:rows.length,retried:errors.size,
    replayErrors:run.sites.filter(site=>site.coverage === 'Replay error').length}));
}

async function sealShard(shard) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm',archiveKey(),nonce);
  const compressed = gzipSync(await readFile(join(work,'shard.json')));
  const body = Buffer.concat([cipher.update(compressed),cipher.final()]);
  await writeFile(join(work,'shard-'+shard+'.bin'),Buffer.concat([nonce,cipher.getAuthTag(),body]));
}

async function openShard(shard,key) {
  const data = await readFile(join(work,'shards','shard-'+shard+'.bin'));
  const decipher = createDecipheriv('aes-256-gcm',key,data.subarray(0,12));
  decipher.setAuthTag(data.subarray(12,28));
  return JSON.parse(gunzipSync(Buffer.concat([decipher.update(data.subarray(28)),decipher.final()])));
}

async function mergeShards() {
  const discovery = await readJson(cohortPath);
  const key = archiveKey();
  const runs = await Promise.all(Array.from({length:shardCount},(_,shard)=>openShard(shard,key)));
  const reference = runs[0];
  const entries = new Map();
  for (const [shard,run] of runs.entries()) {
    sameBuild(run,reference);
    const expected = discovery.rows.filter((_,index)=>index%shardCount === shard);
    assert.ok(run.completedAt && run.sites?.length === expected.length &&
      run.sites.every((site,index)=>site.url === expected[index].url),'Unexpected or incomplete crawl shard');
    for (const site of run.sites) entries.set(site.url,site);
  }
  assert.equal(entries.size,discovery.rows.length,'Crawl did not cover the full archive cohort');
  const sites = discovery.rows.map(row=>entries.get(row.url));
  await writeJson(join(work,'run.json'),{
    ...reference,
    startedAt:runs.map(run=>run.startedAt).sort()[0],
    completedAt:runs.map(run=>run.completedAt).sort().at(-1),
    screened:cohortSize,
    prerenderAdditions:discovery.prerenderAdditions ?? 0,
    screenedHttp200:discovery.rows.filter(row=>row.status === 200).length,
    screenedWithRuleSignal:discovery.rows.filter(row=>row.header || row.inline).length,
    eligibleEntries:discovery.rows.length,
    planned:discovery.rows.length,
    sites,
  });
  console.log(JSON.stringify({entries:sites.length,matched:sites.filter(site=>site.targets.length).length,
    replayErrors:sites.filter(site=>site.coverage === 'Replay error').length,
    chrome:reference.chrome.product,nightly:reference.firefox.id}));
}

if (command === 'cohort') await restoreCohort();
else if (command === 'merge') await mergeShards();
else if (command === 'crawl' || command === 'seal') {
  const shard = Number(shardArgument);
  assert.ok(shardArgument && Number.isInteger(shard) && shard >= 0 && shard < shardCount,'Invalid crawl shard');
  if (command === 'crawl') await crawlShard(shard);
  else await sealShard(shard);
} else {
  throw Error('Provide cohort, merge, crawl SHARD, or seal SHARD');
}
