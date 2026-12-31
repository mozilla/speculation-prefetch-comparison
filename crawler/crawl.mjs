import {readFile, writeFile, mkdir, appendFile} from 'node:fs/promises';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {launch} from './browsers.mjs';
import {clean, replay, probePrerender} from './replay.mjs';

const {values} = parseArgs({options:{
  output:{type:'string'}, discovery:{type:'string'}, url:{type:'string',multiple:true,default:[]},
  limit:{type:'string',default:'160'}, workers:{type:'string',default:'3'}, dwell:{type:'string',default:'1600'},
  'capture-raw':{type:'boolean',default:false},
}});
if(!values.output || (!values.discovery&&!values.url.length)) throw Error('Provide --output and --discovery or --url');
const limit=Number(values.limit), concurrency=Number(values.workers), dwell=Number(values.dwell);
if(!Number.isInteger(limit)||limit<1||!Number.isInteger(concurrency)||concurrency<1||concurrency>8||!Number.isFinite(dwell)||dwell<0) throw Error('Invalid replay limits');
const discovery=values.discovery?JSON.parse(await readFile(values.discovery,'utf8')):{source:'Explicit pages',rows:[]};
const leads=(await readFile(new URL('./seeds.txt',import.meta.url),'utf8')).trim().split(/\s+/).slice(0,5);
leads.push('https://cloud.ionos.de/');
const screening=new Map(discovery.rows.map(row=>[row.url,row]));
const selected=new Map();
for(const url of [...values.url,...(values.discovery?leads:[])]) {
  if(!clean(url)) throw Error('Invalid entry URL: '+url);
  selected.set(url,{...screening.get(url),url,source:screening.get(url)?.source ?? 'Explicit page'});
}
for(const row of discovery.rows.filter(r=>r.archivePrerender || (r.status===200&&(r.header||r.inline||r.prerenderInline))).sort((a,b)=>Number(b.sameSiteHint)-Number(a.sameSiteHint)||(a.rank??Infinity)-(b.rank??Infinity))) {
  const key=clean(row.final) ?? row.url;
  if(!selected.has(key)) selected.set(key,{...row,url:key});
}
const entries=[...selected.values()].slice(0,limit);
if(!entries.length) throw Error('No entries selected');
const output=values.output;
await mkdir(output,{recursive:true});
if(values['capture-raw']) await mkdir(join(output,'raw'),{recursive:true});
const startedAt=new Date().toISOString();
const all=[];
const pools=[];
const results=new Array(entries.length);
await writeFile(join(output,'progress.jsonl'),'');
try {
  for(let i=0;i<Math.min(concurrency,entries.length);i++) pools.push(
    Promise.allSettled(['chrome','firefox'].map(launch)).then(outcomes=>{
      for(const result of outcomes) if(result.status==='fulfilled') all.push(result.value);
      if(outcomes.some(result=>result.status==='rejected')) throw outcomes.find(r=>r.status==='rejected').reason;
      return outcomes.map(r=>r.value);
    }));
  const ready=await Promise.allSettled(pools);
  if(ready.some(r=>r.status==='rejected')) throw ready.find(r=>r.status==='rejected').reason;
  const workers=ready.map(r=>r.value);
  const buildKey=([chrome,firefox])=>JSON.stringify([chrome.build,firefox.build]);
  if(workers.some(pair=>buildKey(pair)!==buildKey(workers[0]))) throw Error('Workers disagree on browser build or effective preferences');
  const [chrome,firefox]=workers[0];
  const metadata={startedAt,prerenderTracking:true,chrome:chrome.build,firefox:firefox.build,dwellMs:dwell,workers:workers.length,
    timing:'reuse-before-load',source:discovery.source,screened:discovery.rows.length,screenedHttp200:discovery.rows.filter(r=>r.status===200).length,
    screenedWithRuleSignal:discovery.rows.filter(r=>r.header||r.inline||r.prerenderInline).length,eligibleEntries:selected.size,planned:entries.length};
  await writeFile(join(output,'run.json'),JSON.stringify(metadata,null,2));
  let cursor=0;
  await Promise.all(workers.map(async pair=>{
    while(cursor<entries.length) {
      const index=cursor++;
      let row;
      try {
        const save=values['capture-raw']?data=>writeFile(join(output,'raw',String(index+1)+'.json'),JSON.stringify(data)):null;
        row=await replay(entries[index],pair,dwell,save);
      } catch(error) {
        row={url:entries[index].url,source:entries[index].source,rank:entries[index].rank,coverage:'Replay error',error:error.message,targets:[]};
      }
      if (row.prerender?.declared) {
        try {
          Object.assign(row.prerender,await probePrerender(row.url,pair[0],dwell));
        } catch {
          row.prerender.issue='Prerender replay error';
        }
      }
      results[index]=row;
      await appendFile(join(output,'progress.jsonl'),JSON.stringify({index,row})+'\n');
      console.log(index+1, row.url, row.coverage, row.targets.map(t=>t.activationVerdict+(t.cause?' · '+t.cause:'')));
    }
  }));
  await writeFile(join(output,'run.json'),JSON.stringify({...metadata,completedAt:new Date().toISOString(),sites:results},null,2));
} finally {
  await Promise.allSettled(all.map(browser=>browser.stop()));
}
await new Promise(resolve=>process.stdout.write('',resolve));
process.exit(0);
