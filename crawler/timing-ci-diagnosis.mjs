import {spawn} from 'node:child_process';
import {open,readFile,readdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

const root = '.work/archive-timing';
const input = join(root,'cases.json');
const output = join(root,'run.json');
const log = join(root,'run.log');
const args = ['crawler/measure.mjs','--screen','--output',output,'--browser-batch','7'];
const isolated = process.env.MODE==='isolated';
if (process.env.MODE==='sample' || isolated) {
  const cases = JSON.parse(await readFile(input,'utf8')).filter((_,index)=>index%48===5).slice(0,isolated ? 8 : 16);
  const sample = join(root,'sample.json');
  await writeFile(sample,JSON.stringify(cases),{mode:0o600});
  args.push('--cases',sample);
} else {
  args.push('--cases',input,'--shard','6/48');
}

async function progress() {
  const files = await readdir(output+'.progress').catch(()=>[]);
  console.log(JSON.stringify({chrome:files.filter(file=>/^chrome-\d+\.json$/.test(file)).length,
    firefox:files.filter(file=>/^firefox-\d+\.json$/.test(file)).length}));
}

async function measure(extra = []) {
  const handle = await open(log,'a',0o600);
  const timer = setInterval(()=>void progress(),90_000);
  try {
    const child = spawn(process.execPath,[...args,...extra],{stdio:['ignore',handle.fd,handle.fd]});
    return await new Promise((resolve,reject)=>{
      child.once('error',reject);
      child.once('exit',(code,signal)=>resolve(code ?? signal));
    });
  } finally {
    clearInterval(timer);
    await handle.close();
  }
}
let code;
if (isolated) {
  code = await measure(['--engine','firefox']);
  await progress();
  if (code===0) code = await measure(['--engine','chrome','--resume']);
} else code = await measure();
await progress();
if (code!==0) {
  const contents = await readFile(log,'utf8');
  for (const line of contents.split('\n').filter(line=>/^(?:\w*Error|DOMException):|^\s+at |^\{"verification"|^\{"addons"/.test(line)).slice(-18)) {
    console.log(line.replace(/https?:\/\/[^\s'"<>]+/g,'[URL]'));
  }
  throw Error(`Timing process exited with ${code}`);
}
