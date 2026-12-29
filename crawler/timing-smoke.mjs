import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {timingPairStatus} from './timing-report.mjs';

const server = createServer((request,response)=>{
  response.setHeader('Content-Type','text/html');
  if (request.url==='/article') {
    response.setHeader('Cache-Control','max-age=600');
    setTimeout(()=>response.end('<!doctype html><h1>Destination</h1>'),110);
    return;
  }
  response.end('<!doctype html><a style="display:block;margin:300px 0" href="/article">Read article</a><script type="speculationrules">{"prefetch":[{"where":{"href_matches":"/article"},"eagerness":"moderate"}]}</script>');
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const directory = await mkdtemp(join(tmpdir(),'prefetch-timing-smoke-'));
const cases = join(directory,'cases.json');
const output = join(directory,'run.json');
const driver = fileURLToPath(new URL('./measure.mjs',import.meta.url));
function run(engine,resume) {
  const args = [driver,'--screen','--engine',engine,'--cases',cases,'--output',output,'--window','1000'];
  if (resume) args.push('--resume');
  return new Promise((resolve,reject)=>{
    const child = spawn(process.execPath,args,{stdio:'inherit'});
    child.once('error',reject);
    child.once('exit',(code,signal)=>code===0 ? resolve() : reject(Error(`${engine} smoke test exited with ${signal ?? code}`)));
  });
}
try {
  const url = `http://127.0.0.1:${server.address().port}/`;
  await writeFile(cases,JSON.stringify([{url,target:url+'article'}]));
  await run('firefox',false);
  await run('chrome',true);
  const report = JSON.parse(await readFile(output,'utf8'));
  assert.equal(report.results.length,2);
  for (const row of report.results) {
    assert.equal(row.pairs.length,2);
    assert.ok(row.pairs.every(pair=>timingPairStatus(pair)==='Comparable' && pair.on.deliveryType==='navigational-prefetch'),
      `${row.engine} did not reuse prefetch in both smoke test rounds`);
  }
  console.log(JSON.stringify({smoke:'passed',builds:report.builds}));
} finally {
  server.close();
  await rm(directory,{recursive:true,force:true});
}
