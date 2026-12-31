import {gzipSync} from 'node:zlib';
import {readFile, writeFile, mkdir, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {isIP} from 'node:net';
import {buildPublicReport} from './public-report.mjs';
import {prefetchResponseScope} from './replay.mjs';

const [id, label, runFile, discoveryFile, controlFile] = process.argv.slice(2);
if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id ?? '') || !label || !runFile) throw Error('Usage: node crawler/publish-run.mjs RUN_ID LABEL RUN_JSON [DISCOVERY_JSON|-] [CONTROL_JSON]');
const read=async path=>JSON.parse(await readFile(path,'utf8'));
const run=await read(runFile);
if(!['after-load-event','reuse-before-load'].includes(run.timing)) throw Error('Unknown navigation measurement policy');
if(!run.completedAt || !run.sites?.length || run.sites.length!==run.planned) throw Error('The paired run is incomplete');
const discovery=discoveryFile&&discoveryFile!=='-'?await read(discoveryFile):{rows:[]};
const control=controlFile?await read(controlFile):null;
if(control&&(control.chrome.product!==run.chrome.product||control.firefox.id!==run.firefox.id)) throw Error('Control and crawl browser builds differ');
const publicUrl=(value)=>{
  if(!value) return;
  try {
    const url=new URL(value);
    if(!['http:','https:'].includes(url.protocol)||url.username||url.password||isIP(url.hostname.replace(/^\[|\]$/g,''))||
      !url.hostname.includes('.')||/\.(?:localhost|local|internal|invalid|test)$/.test(url.hostname)) return;
    url.search='';
    url.hash='';
    return url.href;
  } catch {return undefined;}
};
const publicBrowserPage=(value={})=>({url:publicUrl(value.url),http:value.status,inline:value.inline,header:value.header,supports:value.supports});
const browserTarget=({outcome,detail,http,responseUrl,terminal,timeline,activation,redirect})=>({
  outcome,detail,http,responseUrl:publicUrl(responseUrl),terminal,timeline,
  activation:activation&&{...activation,url:publicUrl(activation.url)},
  redirect:redirect&&{...redirect,destination:publicUrl(redirect.destination)},
});
const pages=run.sites.filter(site=>publicUrl(site.url));
const targets=pages.flatMap(site=>site.targets.filter(t=>publicUrl(t.url)).map(t=>({
  network:t.network,site:publicUrl(site.url),url:publicUrl(t.url),chromePage:publicUrl(site.chrome?.url),firefoxPage:publicUrl(site.firefox?.url),
  scope:t.scope,sources:t.sources,actions:t.actions,matchingRule:t.matchingRule,verdict:t.verdict,
  activationVerdict:t.activationVerdict,
  navigationDestinationsDiffer:t.chrome.activation?.url && t.firefox.activation?.url
    ? t.chrome.activation.url !== t.firefox.activation.url || undefined : undefined,
  cause:t.activationVerdict==='Firefox navigation reuse gap'&&t.firefox.activation?.deliveryType==='cache'?'Firefox reported HTTP cache'
    :t.cause==='Firefox reuse unobserved'&&t.firefox.outcome==='sent'?'Firefox response completion unobserved at click':t.cause,geckoCause:t.geckoCause,geckoEvents:t.geckoEvents,
  clickWithoutCommit:t.clickWithoutCommit,
  chrome:browserTarget(t.chrome),firefox:{
    ...browserTarget(t.firefox),responseScope:prefetchResponseScope(site.chrome?.url ?? site.url,t.url,t.firefox),
  },
  run:label,chromeBuild:run.chrome.product.replace(/^Chrome\//,''),firefoxBuild:run.firefox.version+' · '+run.firefox.id,observations:[],
})));
const sitePages=pages.map(site=>({
  url:publicUrl(site.url),chrome:publicBrowserPage(site.chrome),firefox:publicBrowserPage(site.firefox),
  sources:[...new Set((site.prefetchRules??[]).map(r=>r.kind))],
  eagerness:[...new Set((site.prefetchRules??[]).map(r=>r.eagerness))],
  prerender:site.prerender && {
    declared:site.prerender.declared,sources:site.prerender.sources,started:site.prerender.started,
    otherStarted:site.prerender.otherStarted,activated:site.prerender.activated,target:publicUrl(site.prerender.target),
    activationStart:site.prerender.activationStart,status:site.prerender.status,
    reason:site.prerender.reason,issue:site.prerender.issue,
  },
  coverage:site.coverage,attempts:site.attemptCount,rank:site.rank,candidateCount:site.candidates,sameSiteCandidateCount:site.sameSiteCandidates,parseErrors:site.ruleErrors,
}));
const replayed=new Map(sitePages.map(row=>[row.url,row]));
const inventory=discovery.rows.filter(row=>publicUrl(row.url)).map(row=>{
  const url=publicUrl(row.url), replay=replayed.get(publicUrl(row.final)??url);
  return {url,rank:row.rank,source:row.source,http:row.status,chrome:replay?.chrome.http,firefox:replay?.firefox.http,
    detection:row.inline?'Inline prefetch':row.prerenderInline?'Inline prerender':row.header?'Rules header':row.archivePrerender?'Archive prerender':row.status===200?'Rule signal unobserved':'Screening incomplete',paired:Boolean(replay)};
});
const distinct=rows=>new Set(rows.map(r=>new URL(r.site??r.url).hostname.replace(/^www\./,''))).size;
const filter=(fn)=>distinct(targets.filter(fn));
const funnel={
  rules:distinct(sitePages.filter(site=>site.sources.length)),
  matched:distinct(sitePages.filter(site=>['Link matched','Triggered','Matched link moved before click'].includes(site.coverage))),
  triggered:distinct(sitePages.filter(site=>site.coverage==='Triggered')),
  chromeReady:filter(t=>t.chrome.outcome==='ready'),
  firefoxComplete:filter(t=>t.firefox.outcome==='response'),
  chromeUsed:filter(t=>t.chrome.activation?.state==='used'),
  firefoxUsed:filter(t=>t.firefox.activation?.state==='used'),
};
const report={
  meta:{id,label,prerenderTracking:run.prerenderTracking,prerenderAdditions:run.prerenderAdditions,startedAt:run.startedAt,completedAt:run.completedAt,source:run.source,
    chrome:run.chrome.product.replace(/^Chrome\//,''),firefox:run.firefox.version,firefoxId:run.firefox.id,
    chromeRevision:run.chrome.revision,preferences:run.firefox.preferences,screened:run.screened,screenedHttp200:run.screenedHttp200,
    detectionSignals:run.screenedWithRuleSignal,eligibleEntries:run.eligibleEntries,paired:run.sites.length,publicEntries:pages.length,dwellMs:run.dwellMs,timing:run.timing,funnel,
    methodology:'activation',control:control&&Object.fromEntries(['same','cross'].map(kind=>[kind,{
      chrome:control[kind].chrome.activation.state,firefox:control[kind].firefox.activation.state,
      firefoxError:control[kind].firefox.detail,geckoCause:control[kind].geckoCause,
    }]))},
  inventory,sitePages,targets,
};
await mkdir(join('runs',id),{recursive:true});
const published = await buildPublicReport(report);
const batchSize = 32;
for (let i=0; i<published.targets.length; i+=batchSize) {
  const batch = published.targets.slice(i,i+batchSize);
  if (!batch.some(t=>t.network)) continue;
  const file = 'network-'+i+'.bin';
  const traces = batch.map((target,index)=>{
    const trace = target.network;
    if (trace) target.network = {file,index};
    return trace;
  });
  await writeFile(join('runs',id,file),gzipSync(JSON.stringify(traces)));
}
await writeFile(join('runs',id,'report.json'),JSON.stringify(published)+'\n');
