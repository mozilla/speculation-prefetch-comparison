import {readFile, writeFile} from 'node:fs/promises';
import {getDomain} from 'tldts';

const [output, rankedFile, listId] = process.argv.slice(2);
if (!output) throw new Error('Usage: node crawler/discover.mjs OUTPUT [TRANCO_CSV LIST_ID]');
const seeds = (await readFile(new URL('./seeds.txt', import.meta.url), 'utf8')).trim().split(/\s+/);
const archive = rankedFile?.endsWith('.json');
const input = rankedFile ? await readFile(rankedFile,'utf8') : '';
const ranked = archive ? JSON.parse(input).flatMap(row=>{
  try {
    const url=new URL(row.url);
    if (url.protocol!=='https:' || url.username || url.password) return [];
    return [{url:url.href,rank:Number(row.rank),source:'HTTP Archive',archivePrerender:String(row.has_prerender)==='true'}];
  } catch {return [];}
}) : input.trim().split(/\r?\n/).flatMap(line => {
  const [rank, domain] = line.split(',');
  if (!/^\d+$/.test(rank) || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(domain ?? '')) return [];
  return [{url:'https://' + domain.toLowerCase() + '/', rank:Number(rank), source:'Tranco'}];
});
const entries = new Map(ranked.map(row=>[row.url,row]));
for (const url of seeds) {
  entries.set(url, {...entries.get(url), url, source: 'Known seed'});
}
const rows = [...entries.values()];
const results = new Array(rows.length);
const anchor = /<script\b[^>]*\btype\s*=\s*(?:"speculationrules"|'speculationrules'|speculationrules(?=[\s>]))[^>]*>([\s\S]*?)<\/script\s*>/gi;
const site = url => getDomain(new URL(url).hostname, {allowPrivateDomains:true});
const timeout = 6800;
const workers = 18;
let cursor = 0;
let screened = 0;

async function page(initial) {
  let url = initial;
  const signal = AbortSignal.timeout(timeout);
  for (let hop=0;hop<5;hop++) {
    const response = await fetch(url, {redirect:'manual', signal, headers:{
      'user-agent':'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
      accept:'text/html,application/xhtml+xml',
    }});
    if (![301,302,303,307,308].includes(response.status)) return response;
    await response.body?.cancel();
    const location = response.headers.get('location');
    if (!location) return response;
    const next = new URL(location, url);
    if (next.protocol !== 'https:' || next.username || next.password || !site(initial) || site(next) !== site(initial)) return response;
    url = next.href;
  }
  throw new Error('Redirect limit');
}

async function html(response) {
  if (!response.body || !/html/i.test(response.headers.get('content-type') ?? '')) {
    await response.body?.cancel();
    return '';
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    while (bytes < 2_000_000) {
      const {done,value} = await reader.read();
      if (done) break;
      bytes += value.length;
      text += decoder.decode(value,{stream:true});
    }
    return text + decoder.decode();
  } finally {
    await reader.cancel().catch(()=>{});
  }
}

const startedAt = new Date().toISOString();
await Promise.all(Array.from({length:workers}, async () => {
  while (cursor < rows.length) {
    const index = cursor++;
    const row = rows[index];
    try {
      const response = await page(row.url);
      const body = await html(response);
      const matches = [...body.matchAll(anchor)].map(rule=>rule[1]);
      const prefetch = matches.filter(rule=>/"prefetch"\s*:/.test(rule));
      const containsSameSiteCrossOrigin = prefetch.some(rule=>[...rule.matchAll(/https?:\/\/[A-Za-z0-9.-]+(?::\d+)?/g)].some(match=>{
        const source = new URL(response.url);
        const target = new URL(match[0]);
        return source.origin !== target.origin && source.protocol === target.protocol && site(source) === site(target);
      }));
      results[index] = {...row,status:response.status,final:response.url,header:!!response.headers.get('speculation-rules'),inline:prefetch.length,prerenderInline:matches.filter(rule=>/"prerender"\s*:/.test(rule)).length,sameSiteHint:containsSameSiteCrossOrigin};
    } catch (error) {
      results[index] = {...row,error:error.cause?.code ?? error.name};
    }
    if (++screened % 250 === 0) console.log(screened + '/' + rows.length + ' screened');
  }
}));
await writeFile(output,JSON.stringify({startedAt,completedAt:new Date().toISOString(),source:listId ? (archive?'HTTP Archive ':'Tranco ') + listId + ' and known seeds' : 'Known seeds',rows:results},null,2));
console.log(JSON.stringify({screened:results.length,http200:results.filter(r=>r.status===200).length,detected:results.filter(r=>r.inline||r.header||r.prerenderInline).length,sameSiteHints:results.filter(r=>r.sameSiteHint).length}));
