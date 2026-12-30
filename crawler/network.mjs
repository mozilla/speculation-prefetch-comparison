const count = n => Number.isSafeInteger(n) && n >= 0 ? n : undefined;
const token = value => /^[a-z][a-z0-9_-]{0,25}$/i.test(value ?? '') ? value : undefined;

export function captureNetwork(events, engine, release, context, target) {
  const chrome = engine === 'chrome';
  const active = new Map(), rows = [];
  const speculative = new Set(events.filter(e => e.method === 'Preload.prefetchStatusUpdated')
    .map(e => e.params.requestId).filter(Boolean));
  for (const {method,params:p} of events) {
    if (!method.startsWith(chrome ? 'Network.' : 'network.')) continue;
    if (!chrome && p.context !== context) continue;
    const id = chrome ? p.requestId : p.request?.request;
    if (!id || !Number.isFinite(p.timestamp)) continue;
    const time = chrome ? p.timestamp * 1000 : p.timestamp;
    let row = active.get(id);
    function response(r) {
      row.status = count(r.status);
      row.cached ||= r.fromDiskCache || r.fromCache || undefined;
      if (r.fromPrefetchCache) row.prefetched = true;
      row.size = count(r.content?.size) ?? row.size;
      row.bytes = count(chrome ? r.encodedDataLength : r.bytesReceived) ?? row.bytes;
      row.type = token(r.mimeType?.split('/')[1]?.split(';')[0]) ?? row.type;
    }
    if (method === 'Network.requestWillBeSent' || method === 'network.beforeRequestSent') {
      if (row && p.redirectResponse) {
        response(p.redirectResponse);
        row.end = time;
      }
      const req = p.request;
      const purpose = chrome ? Object.entries(req.headers ?? {}).find(([k])=>k.toLowerCase()==='sec-purpose')?.[1]
        : req.headers?.find(h=>h.name.toLowerCase()==='sec-purpose')?.value?.value;
      const prefetch = speculative.has(id) || /^prefetch\b/i.test(purpose) || p.type === 'Prefetch' || row?.initiator === 'prefetch';
      row = {url:req.url, target:req.url?.split("#")[0] === target || row?.target || undefined, method:req.method, start:Math.round((chrome ? p.wallTime*1000 : time)-release), time,
        initiator:prefetch ? 'prefetch' : p.request.initiatorType || p.initiator?.type,
        document:(p.type === 'Document' || !!p.navigation || req.destination==='document') || undefined,
        type:p.type || req.destination || (p.navigation ? 'document' : undefined)};
      active.set(id,row);
      rows.push(row);
    } else if (row) {
      if (p.response) response(p.response);
      if (method === 'Network.requestServedFromCache') row.cached = true;
      if (method === 'Network.dataReceived' && count(p.dataLength) != null) row.size = (row.size ?? 0)+p.dataLength;
      if (method === 'Network.loadingFinished') row.bytes = count(p.encodedDataLength);
      if (method === 'Network.loadingFailed' || method === 'network.fetchError') row.failed = true;
      if (row.failed || method === 'Network.loadingFinished' || method === 'network.responseCompleted') row.end = time;
    }
  }
  const requests = rows.filter(r => Number.isFinite(r.start) && (r.start >= 0 || r.initiator === 'prefetch'))
    .sort((a,b)=>a.start-b.start);
  return {omitted:Math.max(0,requests.length-200), requests:requests.slice(0,200).map(({time,end,url,...r}) => {
    try {
      const u = new URL(url);
      if (!/^https?:$/.test(u.protocol) || u.username || u.password) return null;
      return {...r,url:u.origin+'/'+u.pathname.split('/').pop().slice(-128),duration:end == null ? undefined : Math.max(0,Math.round(end-time))};
    } catch { return null; }
  })};
}

export function publicNetwork(trace, policy) {
  const requests = [];
  for (const r of trace.requests) {
    const safe = r && policy.publicUrl(r.url);
    if (!safe) continue;
    const url = new URL(safe);
    const name = url.pathname.split('/').pop();
    const file = !name ? '/' : !policy.blockedHost(name) && /^[\w.-]{1,80}\.(?:js|mjs|css|html?|png|webp|jpe?g|gif|svg|ico|woff2?|ttf|avif)$/i.test(name)
      ? name : '…';
    requests.push({domain:url.hostname,file,target:r.target===true || undefined,document:r.document===true || undefined,method:token(r.method),initiator:token(r.initiator),type:token(r.type),
      status:count(r.status),start:Number.isSafeInteger(r.start) ? r.start : undefined,duration:count(r.duration),
      bytes:count(r.bytes),size:count(r.size),cached:r.cached===true || undefined,
      prefetched:r.prefetched===true || undefined,failed:r.failed===true || undefined});
  }
  return {requests,omitted:(count(trace.omitted) ?? 0)+trace.requests.length-requests.length};
}
