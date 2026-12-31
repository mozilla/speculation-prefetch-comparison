import assert from 'node:assert/strict';
import {gzipSync,gunzipSync} from 'node:zlib';
import {isIP} from 'node:net';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

function valid(url) {
  const u = new URL(url);
  return u.protocol==='https:' && !u.username && !u.password && u.hostname.includes('.') &&
    !isIP(u.hostname) && !/\.(localhost|local|internal|invalid|test)$/.test(u.hostname);
}

export function encodePrerenderCandidates(rows) {
  const candidates=new Map();
  for (const row of rows) {
    if (String(row.has_prerender)!=='true' || !valid(row.url)) continue;
    candidates.set(new URL(row.url).href,Number(row.rank));
  }
  assert(candidates.size,'No HTTPS prerender candidates');
  const payload=gzipSync(JSON.stringify([...candidates])).toString('base64');
  assert(payload.length<=48000,'Candidate supplement exceeds the single secret size');
  return payload;
}

export function extendCohort(discovery,payload) {
  if (!payload) return discovery;
  const entries=new Set(discovery.rows.map(row=>row.url));
  const rows=[...discovery.rows];
  const candidates=JSON.parse(gunzipSync(Buffer.from(payload,'base64')));
  for (const [url,rank] of candidates) {
    assert(valid(url) && Number.isSafeInteger(rank) && rank>0,'Invalid archive candidate');
    if (entries.has(url)) continue;
    entries.add(url);
    rows.push({url,rank,archivePrerender:true,source:'HTTP Archive'});
  }
  const prerenderAdditions=rows.length-discovery.rows.length;
  return {...discovery,rows,prerenderAdditions,source:discovery.source+' + '+prerenderAdditions+' archive prerender entries'};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  process.stdout.write(encodePrerenderCandidates(JSON.parse(await readFile(process.argv[2],'utf8'))));
}
