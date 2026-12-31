import {prerenderPlan,prerenderResult} from './prerender.mjs';
import {captureNetwork} from './network.mjs';
import {getDomain} from 'tldts';
import {tab, wait} from './browsers.mjs';

export function clean(input) {
  try {
    const url = new URL(input);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
    url.hash = '';
    return url.href;
  } catch {
    return;
  }
}

export function scope(source, destination) {
  const a = new URL(source);
  const b = new URL(destination);
  const site = url => getDomain(url.hostname, {allowPrivateDomains: true}) ?? url.hostname;
  if (a.origin === b.origin) return 'Same origin';
  return a.protocol === b.protocol && site(a) === site(b) ? 'Same-site cross-origin' : 'Cross-site';
}

export function prefetchResponseScope(source, target, firefox) {
  const response = firefox.timeline?.findLast(event => event.event === 'network.responseStarted');
  const destination = clean(firefox.responseUrl);
  if (response?.redirect > 0 && destination && destination !== target) {
    return scope(source, destination);
  }
}

const documentSnapshot = `JSON.stringify({
  url: location.href,
  ready: document.readyState,
  timeOrigin: performance.timeOrigin,
  title: document.title,
  supports: HTMLScriptElement.supports('speculationrules'),
  inline: [...document.querySelectorAll('script[type="speculationrules"]')].map(el => el.textContent),
  links: [...document.querySelectorAll('a[href], area[href]')]
    .filter(el => !el.hasAttribute('download') && (!el.target || el.target === '_self'))
    .map(el => [el.href, (el.getAttribute('aria-label') || el.textContent.trim() || el.querySelector('img')?.alt || '').replace(/\\s+/g,' ').trim()])
})`;

function headerValue(headers, name) {
  if (Array.isArray(headers)) return headers.find(h => h.name.toLowerCase() === name)?.value?.value;
  return Object.entries(headers ?? {}).find(([key]) => key.toLowerCase() === name)?.[1];
}

async function load(page, url, engine) {
  let issue;
  try {
    await page.navigate(url);
  } catch (error) {
    issue = error.message;
  }
  const end = Date.now() + 7600;
  let doc;
  while (Date.now() < end) {
    await wait(300);
    try {
      doc = JSON.parse(await page.evaluate(documentSnapshot));
      if (clean(doc.url) && doc.ready !== 'loading') break;
    } catch {}
  }
  if (!clean(doc?.url)) return {url: doc?.url, issue: issue ?? 'No document reached'};
  await wait(800);
  try {
    doc = JSON.parse(await page.evaluate(documentSnapshot));
  } catch {}
  const final = clean(doc.url);
  const responses = engine === 'chrome'
    ? page.events.filter(({method, params}) => method === 'Network.responseReceived' && params.type === 'Document').map(e => e.params.response)
    : page.events.filter(({method, params}) => method === 'network.responseStarted' && (params.request.destination === 'document' || params.navigation)).map(e => e.params.response);
  const response = responses.findLast(r => clean(r.url) === final);
  return {...doc, url: final, status: response?.status, header: headerValue(response?.headers, 'speculation-rules'), issue};
}

function candidateDetails(page, doc) {
  const events = page.events;
  const rules = new Map();
  for (const {method, params} of events) {
    if (method === 'Preload.ruleSetUpdated') rules.set(params.ruleSet.id, params.ruleSet);
    if (method === 'Preload.ruleSetRemoved') rules.delete(params.id);
  }
  const latest = new Map();
  for (const {method, params} of events) {
    if (method === 'Preload.preloadingAttemptSourcesUpdated') latest.set(params.loaderId, params.preloadingAttemptSources);
  }
  const attempts = [...latest.values()].flat();
  const candidates = new Map();
  const links = new Set(doc.links.map(([href])=>clean(href)).filter(Boolean));
  for (const {key, ruleSetIds, nodeIds} of attempts) {
    const url = clean(key.url);
    if (key.action !== 'Prefetch' || !url || candidates.has(url)) continue;
    const source = ruleSetIds.map(id => rules.get(id)).filter(Boolean);
    const types = source.map(rule => rule.url ? 'HTTP header' : 'Inline');
    candidates.set(url, {url, scope: scope(doc.url, url), anchor: links.has(url), nodeIds: nodeIds ?? [], list: !nodeIds?.length, sources: [...new Set(types)], rules: source.flatMap(rule => rule.sourceText ? [{text: rule.sourceText, url: rule.url}] : [])});
  }

  const prefetchRules = [];
  for (const rule of rules.values()) {
    try {
      const data = JSON.parse(rule.sourceText);
      for (const item of data.prefetch ?? []) {
        if (!item || typeof item !== 'object') continue;
        prefetchRules.push({kind: rule.url ? 'HTTP header' : 'Inline', eagerness: item.eagerness ?? (item.urls ? 'immediate' : 'conservative'), rule: item, ruleUrl: rule.url});
        for (const raw of item.urls ?? []) {
          const url = clean(new URL(raw, item.relative_to === 'ruleset' ? rule.url ?? doc.url : doc.url).href);
          if (url && url !== doc.url && !candidates.has(url)) {
            candidates.set(url, {url, scope: scope(doc.url, url), anchor: links.has(url), list: true, listEagerness: item.eagerness ?? 'immediate', sources: [rule.url ? 'HTTP header' : 'Inline'], rules: [{text: rule.sourceText, url: rule.url}]});
          } else if (candidates.get(url)?.list) {
            candidates.get(url).listEagerness = item.eagerness ?? 'immediate';
          }
        }
      }
    } catch {}
  }
  return {candidates: [...candidates.values()], prefetchRules, ruleErrors: [...rules.values()].flatMap(r => r.errorMessage ? [r.errorMessage] : [])};
}

function chromeEvidence(events, url) {
  const candidates = events.filter(({method, params:p}) => method === 'Preload.prefetchStatusUpdated' && clean(p.key.url) === url).map(e => e.params);
  const last = candidates.at(-1);
  const ids = new Set(candidates.map(p => p.requestId).filter(Boolean));
  const response = events.findLast(({method,params:p}) => method === 'Network.responseReceived' && ids.has(p.requestId))?.params.response;
  const good = candidates.some(e => e.status === 'Ready' || e.status === 'Success');
  return {outcome: good ? 'ready' : last?.status?.toLowerCase() ?? 'none', detail: last?.prefetchStatus, timeline: candidates.map(event=>({status:event.status,reason:event.prefetchStatus})), http: response?.status, responseUrl: clean(response?.url)};
}

function firefoxEvidence(events, url) {
  const starts = events.filter(({method, params:p}) => method === 'network.beforeRequestSent' && clean(p.request.url) === url && /^prefetch(?:\s*;|$)/i.test(headerValue(p.request.headers, 'sec-purpose') ?? '') && !/prerender/i.test(headerValue(p.request.headers, 'sec-purpose')));
  const ids = new Set(starts.map(e => e.params.request.request));
  const responses = events.filter(({method, params:p}) => method === 'network.responseStarted' && ids.has(p.request.request)).map(e => e.params.response);
  const last = responses.at(-1);
  const terminal = events.findLast(({method,params:p}) => ['network.responseCompleted','network.fetchError'].includes(method) && ids.has(p.request.request));
  const error = terminal?.method === 'network.fetchError' ? terminal.params.errorText : undefined;
  const responseComplete = terminal?.method === 'network.responseCompleted';
  const reusableStatus = (last?.status >= 200 && last.status < 300) || last?.status === 304;
  const outcome = error ? 'failed' : responseComplete && reusableStatus ? 'response' : last?.status >= 400 ? 'failed' : starts.length ? 'sent' : 'none';
  const timeline = events.filter(({method,params:p})=>method.startsWith('network.') && ids.has(p.request?.request)).map(({method,params:p})=>({
    event: method, status: p.response?.status, redirect: p.redirectCount,
    purpose: headerValue(p.request.headers,'sec-purpose'), error: p.errorText,
  }));
  return {outcome, http: last?.status, responseUrl: clean(last?.url), detail: error, terminal: terminal?.method, timeline};
}

function ownsRule(candidate, doc, events) {
  const normalize = text => {
    try { return JSON.stringify(JSON.parse(text)); } catch { return text?.trim(); }
  };
  const inline = new Set(doc.inline.map(normalize));
  return candidate.rules.some(rule => {
    if (!rule.url) return inline.has(normalize(rule.text));
    return doc.header && events.some(({method, params:p}) =>
      method === 'network.responseCompleted' && clean(p.response?.url) === clean(rule.url) && p.response?.status === 200);
  });
}

function summarizeDocument({url, status, supports, header, inline = [], issue}) {
  return {url, status, supports, header: Boolean(header), inline: inline.length, issue: Boolean(issue)};
}

const navigationTiming = `JSON.stringify((() => {
  const entry=performance.getEntriesByType('navigation')[0];
  return {url:location.href,timeOrigin:performance.timeOrigin,loadEventEnd:entry?.loadEventEnd ?? 0,
    deliveryType:entry?.deliveryType ?? null};
})())`;

export function observedNavigation(timing, previous, destinations) {
  const url = clean(timing.url);
  if (!url || timing.timeOrigin === previous) return;
  const type = timing.deliveryType;
  const used = type === 'navigational-prefetch';
  if (!(timing.loadEventEnd > 0) && !(used && destinations.has(url))) return;
  return {
    state: used ? 'used' : type == null ? 'unobserved' : 'ordinary',
    url, deliveryType: type, loadEventEnd: timing.loadEventEnd,
  };
}

async function arrival(page, previous, destinations) {
  const deadline=Date.now()+16000;
  while (Date.now()<deadline) {
    await wait(220);
    try {
      const timing=JSON.parse(await page.evaluate(navigationTiming));
      const observation = observedNavigation(timing, previous, destinations);
      if (observation) return observation;
    } catch {}
  }
  return {state:'unobserved'};
}

function isSafeTarget(url) {
  const {protocol,pathname,search} = new URL(url);
  return (protocol==='https:' || /^http:\/\/127\.0\.0\.1:\d+\//.test(url)) &&
    !/(?:^|[\/?&=._-])(?:logout|log-out|signout|sign-out|unsubscribe|checkout|cart|delete|download|login|sign-in)(?:\b|_)/i.test(pathname+search)
    && !/\.(?:zip|exe|dmg|pdf|msi|apk)(?:$|\/)/i.test(pathname)
    && ![...new URL(url).searchParams.keys()].some(key=>/token|secret|session|password|auth/i.test(key));
}

function hitTest(url,label) {
  return `JSON.stringify((() => {
    const target=${JSON.stringify(url)};
    const label=${JSON.stringify(label)};
    const normalized=el=>(el.getAttribute('aria-label') || el.textContent.trim() || el.querySelector('img')?.alt || '').replace(/\\s+/g,' ').trim();
    for(const anchor of document.querySelectorAll('a[href],area[href]')) {
      let href;
      try {href = new URL(anchor.getAttribute('href'),document.baseURI);} catch {continue;}
      href.hash='';
      if(href.href!==target || normalized(anchor)!==label || anchor.hasAttribute('download') || (anchor.target && anchor.target!=='_self') || !anchor.getClientRects().length) continue;
      anchor.scrollIntoView({block:'center',inline:'center',behavior:'instant'});
      for(const rect of anchor.getClientRects()) {
        const left=Math.max(rect.left,0), right=Math.min(rect.right,innerWidth);
        const top=Math.max(rect.top,0), bottom=Math.min(rect.bottom,innerHeight);
        if(right-left<4||bottom-top<4) continue;
        const x=Math.floor((left+right)/2), y=Math.floor((top+bottom)/2);
        if(anchor.contains(document.elementFromPoint(x,y))) return {x,y};
      }
    }
    return null;
  })())`;
}

export function selectCandidates(candidates, cdoc, fdoc) {
  const links = doc => {
    const result=new Map();
    for (const [href,label] of doc.links) {
      const key=clean(href);
      if (!key) continue;
      if (!result.has(key)) result.set(key,new Set());
      result.get(key).add(label);
    }
    return result;
  };
  const chrome=links(cdoc), firefox=links(fdoc);
  const priority=['Same-site cross-origin','Same origin','Cross-site'];
  return candidates.filter(c=>c.url!==cdoc.url && isSafeTarget(c.url)).map(c=>({
    ...c,
    labels:[...(chrome.get(c.url) ?? [])].filter(label=>firefox.get(c.url)?.has(label)),
  })).sort((a,b)=>priority.indexOf(a.scope)-priority.indexOf(b.scope) || Number(Boolean(b.labels.length))-Number(Boolean(a.labels.length)));
}

async function matchCandidate(candidates, pages) {
  const limits = new Map();
  for (const candidate of candidates) {
    if (!candidate.labels.length) continue;
    const previous=limits.get(candidate.scope)??0;
    if(previous>=6) continue;
    limits.set(candidate.scope,previous+1);
    const ruleLabels = await Promise.all((candidate.nodeIds ?? []).slice(0,6).map(id=>pages[0].candidateAnchor(id)));
    const known = ruleLabels.filter(label=>typeof label==='string');
    const labels = candidate.labels.filter(label=>!known.length||known.includes(label)).slice(0,2);
    for (const label of labels) {
      const points=await Promise.all(pages.map(async page=>JSON.parse(await page.evaluate(hitTest(candidate.url,label)))));
      if(points.every(Boolean)) return {candidate,points,label};
    }
  }
}

function diagnostics(log, target) {
  const lines=log.split('\n');
  const selected=[];
  let orb=false;
  let matched=false;
  for(let i=0;i<lines.length;i++) {
    const line=lines[i];
    const validator=line.match(/JSValidator resolved for (\S+) with false$/);
    if(validator?.[1]===target && /Blocked: Javascript validation failed/.test(lines[i+1]??'')) {
      orb=true;
      selected.push({event:'ORB blocked response',detail:'JavaScript validation failed'});
    }
    const enact=line.match(/EnactCandidates: (\d+) group\(s\), eagerness>=\d+, url=(\S+)/);
    if(enact?.[2]===target) {
      matched=true;
      selected.push({event:'EnactCandidates',candidateGroups:Number(enact[1])});
    }
    if(line.includes(target) && /cap|too many|limit|already prefetching/i.test(line) && /SpeculationRules/.test(line)) {
      selected.push({event:/already prefetching/.test(line)?'Already prefetching':'Record or request limit'});
    }
  }
  return {orb,matched,events:[...new Map(selected.map(e=>[JSON.stringify(e),e])).values()]};
}

export function firefoxRedirectDiagnostic(source, target, events, gecko) {
  const prefetched = event => {
    const value=headerValue(event.params.request?.headers,'sec-purpose') ?? '';
    return /^prefetch(?:\s*;|$)/i.test(value) && !/prerender/i.test(value);
  };
  const started = new Set(events.filter(event=>event.method==='network.beforeRequestSent'&&prefetched(event)&&!event.params.redirectCount)
    .map(event=>clean(event.params.request.url)));
  if(started.size!==1 || !started.has(target)) return;
  const rejected=gecko.split('\n').filter(line=>line.includes('PrefetchRecordParent::AsyncOnChannelRedirect')&&
    line.includes('cross-site redirect rejected'));
  if(rejected.length!==1) return;
  const response=events.find(({method,params})=>method==='network.responseStarted'&&
    clean(params.request.url)===target&&prefetched({params})&&[301,302,303,307,308].includes(params.response.status));
  const location=headerValue(response?.params.response.headers,'location');
  if(!location) return;
  let destination;
  try {destination=clean(new URL(location,target).href);} catch {return;}
  if(!destination) return;
  return {
    status:response.params.response.status,
    destination,scope:scope(source,destination),
    referrerPolicy: headerValue(response.params.response.headers,'referrer-policy'),
    reason:rejected[0].includes('referrer policy not strict enough')?'Referrer policy check':'Same-site eligibility check',
  };
}

export function classifyActivation(target, equivalent, sameSiteOnly) {
  if(target.scope==='Cross-site' && sameSiteOnly && target.firefox.activation.state!=='used' && target.firefox.outcome==='none') return 'Expected cross-site restriction';
  if(!equivalent || target.chrome.activation.state==='unobserved' || target.firefox.activation.state==='unobserved' ||
    !target.chrome.activation.url || target.chrome.activation.url!==target.firefox.activation.url ||
    ![target.url,target.chrome.responseUrl].includes(target.chrome.activation.url)) return 'Inconclusive';
  if(target.chrome.activation.state!=='used') return 'Chrome did not use prefetch';
  if(target.firefox.activation.state==='used') return 'Both reused prefetch';
  return 'Firefox navigation reuse gap';
}

async function prepareClick(pages, url, label, points) {
  await Promise.all(pages.map((page,i)=>page.input('move',points[i].x,points[i].y)));
  await wait(600);
  const confirmed=await Promise.all(pages.map(async (page,i)=>{
    const point=JSON.parse(await page.evaluate(hitTest(url,label)));
    if(!point) return false;
    points[i]=point;
    await page.input('move',point.x,point.y);
    return true;
  }));
  return confirmed.every(Boolean);
}

export async function probePrerender(entry, browser, dwellMs) {
  const page=await tab(browser,{prerender:true});
  try {
    const doc=await load(page,entry,'chrome');
    if (doc.status!==200) return {issue:'Entry unavailable on replay'};
    const plan=prerenderPlan(page.events);
    if (!plan.declared) return {issue:'Rules absent on replay'};
    const candidates=plan.candidates.flatMap(({key,nodeIds})=>{
      const url=clean(key.url);
      if (!url || key.targetHint==='Blank') return [];
      return [{url,nodeIds,scope:scope(doc.url,url)}];
    });
    const selection=await matchCandidate(selectCandidates(candidates,doc,doc),[page]);
    const result=(target,navigation)=>prerenderResult(plan,page.events,target,navigation);
    if (!selection) return {...result(),issue:'No eligible visible link'};
    const {candidate:{url},points,label}=selection;
    if (!await prepareClick([page],url,label,points)) return {...result(),issue:'Link moved before click'};
    const [{x,y}]=points;
    await page.input('down',x,y);
    await wait(dwellMs);
    await page.input('up',x,y);
    for (let i=0;i<24;i++) {
      await wait(200);
      try {
        const nav=JSON.parse(await page.evaluate('JSON.stringify({url:location.href,timeOrigin:performance.timeOrigin,activationStart:performance.getEntriesByType("navigation")[0]?.activationStart})'));
        if (nav.timeOrigin===doc.timeOrigin || !clean(nav.url)) continue;
        nav.url=clean(nav.url);
        return {...result(url,nav),issue:nav.url!==url?'Different destination':undefined};
      } catch {}
    }
    return {...result(url),issue:'Navigation unobserved'};
  } finally {
    await page.close();
  }
}

export async function replay(entry, browsers, dwellMs, raw) {
  const offsets=await browsers[1].logOffsets();
  const pages=[];
  try {
    const opened=await Promise.allSettled(browsers.map(tab));
    for(const result of opened) if(result.status==='fulfilled') pages.push(result.value);
    if(pages.length!==2) throw opened.find(result=>result.status==='rejected').reason;
    const [chrome,firefox]=pages;
    const [cdoc,fdoc]=await Promise.all([load(chrome,entry.url,'chrome'),load(firefox,entry.url,'firefox')]);
    const record={url:entry.url, chrome:summarizeDocument(cdoc), firefox:summarizeDocument(fdoc), targets:[], source:entry.source,rank:entry.rank};
    if (cdoc.status===200) {
      const {declared,sources}=prerenderPlan(chrome.events);
      record.prerender={declared,sources};
    }
    if(!cdoc.url||!fdoc.url) return {...record,coverage:'Entry page unavailable'};
    const {candidates,prefetchRules,ruleErrors}=candidateDetails(chrome,cdoc);
    record.prefetchRules=prefetchRules.map(r=>({kind:r.kind,eagerness:r.eagerness}));
    record.ruleErrors=ruleErrors.length;
    record.candidates=candidates.length;
    record.sameSiteCandidates=candidates.filter(c=>c.scope==='Same-site cross-origin').length;
    record.coverage=prefetchRules.length?'Rules found':'Prefetch rule unobserved';
    const candidatesToTry=selectCandidates(candidates,cdoc,fdoc);
    const selection=await matchCandidate(candidatesToTry,pages);
    if(!selection) {
      if(candidates.length) record.coverage='No equivalent visible link';
      return record;
    }
    const {candidate,points}=selection;
    record.coverage='Link matched';
    const target={url:candidate.url,scope:candidate.scope,sources:candidate.sources,
      matchingRule:ownsRule(candidate,fdoc,firefox.events),actions:['hover and click','hover and click']};
    if (!await prepareClick(pages, candidate.url, selection.label, points)) {
      return {...record, coverage:'Matched link moved before click'};
    }
    await Promise.all(pages.map(page=>page.evaluate(`(() => {
      window.__prefetchReplayClick = null;
      document.addEventListener('click', event => {
        const anchor = event.composedPath().find(node => node?.matches?.('a[href],area[href]'));
        window.__prefetchReplayClick = {href:anchor?.href ?? null,trusted:event.isTrusted};
      },{once:true,capture:true});
    })()`)));
    await Promise.all(pages.map((page,i)=>page.input('down',points[i].x,points[i].y)));
    record.coverage='Triggered';
    await wait(dwellMs);
    target.chrome=chromeEvidence(chrome.events,candidate.url);
    target.firefox=firefoxEvidence(firefox.events,candidate.url);
    const beforeRelease=await Promise.all(pages.map(async page=>{
      try {return JSON.parse(await page.evaluate(navigationTiming));} catch {return null;}
    }));
    const release = Date.now();
    await Promise.all(pages.map((page,i)=>page.input('up',points[i].x,points[i].y)));
    const destinations = new Set([target.url, target.chrome.responseUrl, target.firefox.responseUrl]);
    [target.chrome.activation,target.firefox.activation]=await Promise.all(
      pages.map((page,i)=>arrival(page,[cdoc,fdoc][i].timeOrigin,destinations)));
    const clicks=await Promise.all(pages.map(async page=>{
      try {return JSON.parse(await page.evaluate('JSON.stringify(window.__prefetchReplayClick ?? null)'));} catch {return null;}
    }));
    target.clickWithoutCommit=clicks.map(click=>click?.trusted && clean(click.href)===target.url);
    const log=await browsers[1].readLogs(offsets);
    const reasons=diagnostics(log,target.firefox.responseUrl??target.url);
    target.geckoEvents=reasons.events;
    const redirect=firefoxRedirectDiagnostic(cdoc.url,target.url,firefox.events,log);
    if(redirect) {
      target.firefox.redirect=redirect;
      target.geckoEvents.push({event:'Speculative redirect rejected',detail:redirect.reason});
    }
    if(reasons.orb) target.geckoCause='Opaque Response Blocking · JavaScript validation failed';
    const equivalent=beforeRelease.every((state,i)=>state?.timeOrigin===[cdoc,fdoc][i].timeOrigin) &&
      cdoc.url===fdoc.url && cdoc.status===200 && fdoc.status===200;
    const sameSiteOnly=browsers[1].build.preferences['dom.speculation_rules.same_site_only']?.value;
    target.activationVerdict=classifyActivation(target,equivalent,sameSiteOnly);
    target.verdict=target.chrome.outcome!=='ready'?'Chrome not ready'
      :target.firefox.outcome==='response'?'Both observed'
      :!equivalent?'Inconclusive'
      :target.firefox.outcome==='failed'?'Firefox response failed'
      :target.firefox.outcome==='sent'?'Firefox sent, completion unobserved'
      :'Firefox request unobserved';
    if(redirect?.scope==='Cross-site' && sameSiteOnly) target.activationVerdict='Expected cross-site restriction';
    target.cause=target.geckoCause?'Opaque Response Blocking'
      :target.activationVerdict==='Expected cross-site restriction'?'Expected cross-site restriction'
      :target.activationVerdict==='Firefox navigation reuse gap' && redirect?'Firefox redirect rejected by '+redirect.reason.toLowerCase()
      :target.activationVerdict==='Inconclusive'?'Navigation or entry page mismatch'
      :target.activationVerdict==='Firefox navigation reuse gap' && target.firefox.activation.deliveryType==='cache'?'Firefox reported HTTP cache'
      :target.activationVerdict==='Firefox navigation reuse gap' && target.firefox.outcome==='failed'?'Firefox response failure'
      :target.activationVerdict==='Firefox navigation reuse gap' && !target.matchingRule?'Firefox rule delivery differed or unverified'
      :target.activationVerdict==='Firefox navigation reuse gap' && reasons.events.some(e=>e.event==='Record or request limit')?'Gecko prefetch limit'
      :target.activationVerdict==='Firefox navigation reuse gap' && target.firefox.outcome==='none'?'Firefox request unobserved'
      :target.activationVerdict==='Firefox navigation reuse gap'?'Firefox reuse unobserved':undefined;
    if (pages.some((_,i)=>[target.chrome,target.firefox][i].activation.state==='used')) {
      await wait(Math.max(0,release+1500-Date.now()));
    }
    target.network = {
      chrome:captureNetwork(chrome.events,'chrome',release,undefined,target.url),
      firefox:captureNetwork(firefox.events,'firefox',release,firefox.context,target.url),
    };
    record.targets.push(target);
    return record;
  } finally {
    try {
      if (raw && pages.length===2) {
        await raw({cdp:pages[0].events,bidi:pages[1].events,gecko:await browsers[1].readLogs(offsets)});
      }
    } finally {
      await Promise.allSettled(pages.map(page=>page.close()));
    }
  }
}

export function performanceSnapshot(windowMs, previous) {
  if (performance.timeOrigin === previous) return null;
  const navigation = performance.getEntriesByType('navigation')[0];
  if (!navigation) return null;
  const observers = globalThis.__prefetchTimingObservers ??= {};
  const supported = globalThis.PerformanceObserver?.supportedEntryTypes ?? [];
  if (!observers.lcp && supported.includes('largest-contentful-paint')) {
    const record = entries => {
      for (const entry of entries) {
        if (entry.startTime <= windowMs) observers.lcpTime = entry.startTime;
      }
    };
    observers.lcp = new PerformanceObserver(list => record(list.getEntries()));
    observers.lcp.observe({type:'largest-contentful-paint', buffered:true});
    observers.readLcp = () => record(observers.lcp.takeRecords());
  }
  observers.readLcp?.();
  const late = [];
  const reached = (key, value) => {
    if (value > 0 && value <= windowMs) return value;
    late.push(key);
    return null;
  };
  const responseTime = (key, value) => {
    if (value > 0) return reached(key, value);
    return value === 0 && navigation.deliveryType === 'navigational-prefetch' &&
      document.readyState !== 'loading' ? 0 : null;
  };
  const fcpSupported = supported.includes('paint');
  const fcp = fcpSupported ? performance.getEntriesByName('first-contentful-paint','paint')[0] : null;
  const lcpSupported = supported.includes('largest-contentful-paint');
  const {responseStart, responseEnd} = navigation;
  const bodyPending = responseStart > 0 && responseEnd === 0 &&
    navigation.deliveryType !== 'navigational-prefetch' && document.readyState === 'loading';
  if (bodyPending) late.push('responseEnd');
  return {
    url:location.href, timeOrigin:performance.timeOrigin, elapsed:performance.now(),
    deliveryType:navigation.deliveryType ?? null, status:navigation.responseStatus,
    prerendered:navigation.activationStart > 0,
    metrics:{
      responseStart:responseTime('responseStart', responseStart),
      responseEnd:responseEnd >= responseStart ? responseTime('responseEnd', responseEnd) : null,
      fcp:fcpSupported ? reached('fcp', fcp?.startTime) : null,
      lcp:lcpSupported ? reached('lcp', observers.lcpTime) : null,
      domContentLoaded:reached('domContentLoaded', navigation.domContentLoadedEventEnd), load:reached('load', navigation.loadEventEnd),
    },
    late, navigation:{responseStart, responseEnd},
    lcpSupported,
  };
}

export async function measureNavigation(entry, browser, hoverMs, pressMs, windowMs) {
  const page = await tab(browser);
  try {
    const source = await load(page, entry.url, browser.engine);
    if (source.status !== 200) return {status:'entry-unavailable'};
    if (!isSafeTarget(entry.target)) return {status:'target-unavailable'};
    const labels = new Set(source.links.filter(([url]) => clean(url) === entry.target).map(([,label]) => label));
    let label;
    for (const candidate of labels) {
      if (JSON.parse(await page.evaluate(hitTest(entry.target, candidate)))) {
        label = candidate;
        break;
      }
    }
    if (label == null) return {status:'link-unavailable'};
    await wait(400);
    const point = JSON.parse(await page.evaluate(hitTest(entry.target, label)));
    if (!point) return {status:'link-unavailable'};
    await page.watchClick();
    await page.input('move', point.x, point.y);
    await wait(hoverMs);
    await page.input('down', point.x, point.y);
    await wait(pressMs);
    await page.input('up', point.x, point.y);
    const deadline = Date.now() + 16000 + windowMs;
    while (Date.now() < deadline) {
      try {
        const result = JSON.parse(await page.evaluate(
          'JSON.stringify((' + performanceSnapshot + ')(' + windowMs + ',' + source.timeOrigin + '))'));
        const url = clean(result?.url);
        if (url && result.elapsed >= windowMs) {
          const click = page.clicks()[0];
          if (!click?.trusted || clean(click.href) !== entry.target) return {status:'click-missed'};
          const toNavigation = result.timeOrigin - click.at;
          const fromClick = value => toNavigation >= 0 && Number.isFinite(value) ? toNavigation + value : null;
          const chrome = browser.engine === 'chrome';
          const prefetch = chrome ? chromeEvidence(page.events, entry.target) : firefoxEvidence(page.events, entry.target);
          const speculated = chrome ? prefetch.timeline.some(event => ['Running','Ready','Success'].includes(event.status))
            : prefetch.outcome !== 'none';
          return {
            status:'measured', source:source.url, label, url, deliveryType:result.deliveryType,
            http:result.status, prerendered:result.prerendered, lcpSupported:result.lcpSupported,
            prefetch:prefetch.outcome, speculated, navigation:result.navigation,
            late:[...result.late, ...Object.entries({responseStart:'clickToResponseStart', fcp:'clickToFcp', lcp:'clickToLcp'})
              .flatMap(([page, click]) => result.late.includes(page) ? [click] : [])],
            metrics:{...result.metrics, clickToNavigationStart:toNavigation >= 0 ? toNavigation : null,
              clickToResponseStart:fromClick(result.metrics.responseStart),
              clickToFcp:fromClick(result.metrics.fcp), clickToLcp:fromClick(result.metrics.lcp)},
          };
        }
      } catch {}
      await wait(200);
    }
    return {status:'navigation-unobserved'};
  } finally {
    await page.close();
  }
}
