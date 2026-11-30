import {readFile, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {firefoxRedirectDiagnostic} from './replay.mjs';

const [output, ...inputs]=process.argv.slice(2);
if(!output||!inputs.length) throw Error('Usage: node crawler/merge-retries.mjs OUTPUT BASE_RUN_JSON [RETRY_RUN_JSON ...]');
const read=async path=>JSON.parse(await readFile(path,'utf8'));
const [primary,...retries]=await Promise.all(inputs.map(async path=>({path,run:await read(path)})));
for(const {run} of retries) {
  for(const field of ['chrome','firefox','timing','dwellMs']) {
    if(JSON.stringify(run[field])!==JSON.stringify(primary.run[field])) throw Error('Retry differs in '+field);
  }
}
const entries=new Map(primary.run.sites.map((row,index)=>[row.url,{row,path:primary.path,index,attempts:1}]));
for(const {run,path} of retries) {
  for(const [index,row] of run.sites.entries()) {
    const existing=entries.get(row.url);
    if(existing?.row.coverage!=='Replay error') continue;
    entries.set(row.url,{row:{...row,source:existing.row.source,rank:existing.row.rank},path,index,attempts:existing.attempts+1});
  }
}
const sites=[];
for(const {row,path,index,attempts} of entries.values()) {
  for(const target of row.targets.filter(t=>!t.firefox.redirect&&[301,302,303,307,308].includes(t.firefox.http))) {
    const capture=await read(join(dirname(path),'raw',index+1+'.json')).catch(error=>{
      if(error.code!=='ENOENT') throw error;
    });
    if(!capture) continue;
    const redirect=firefoxRedirectDiagnostic(row.chrome.url,target.url,capture.bidi,capture.gecko);
    if(!redirect) continue;
    target.firefox.redirect=redirect;
    target.geckoEvents.push({event:'Speculative redirect rejected',detail:redirect.reason});
    if(redirect.scope==='Cross-site'&&primary.run.firefox.preferences['dom.speculation_rules.same_site_only']?.value) {
      target.activationVerdict='Expected cross-site restriction';
      target.cause='Expected cross-site restriction';
    } else if(target.activationVerdict==='Firefox navigation reuse gap') {
      target.cause='Firefox redirect rejected by '+redirect.reason.toLowerCase();
    }
  }
  sites.push({...row,attemptCount:attempts});
}
const completedAt=[primary.run,...retries.map(item=>item.run)].map(run=>run.completedAt).sort().at(-1);
await writeFile(output,JSON.stringify({...primary.run,completedAt,sites},null,2)+'\n');
