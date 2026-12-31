export function prerenderPlan(events) {
  const rules = new Map();
  const frame = events.findLast(e=>e.method==='Page.frameNavigated' && !e.params.frame.parentId)?.params.frame;
  let attempts = [];
  for (const {method,params:p} of events) {
    if (method==='Preload.ruleSetUpdated' && p.ruleSet.loaderId===frame?.loaderId) rules.set(p.ruleSet.id,p.ruleSet);
    if (method==='Preload.ruleSetRemoved') rules.delete(p.id);
    if (method==='Preload.preloadingAttemptSourcesUpdated' && p.loaderId===frame?.loaderId) attempts=p.preloadingAttemptSources;
  }
  const sources = new Set(), ids = new Set();
  let declared = 0;
  for (const rule of rules.values()) {
    let data;
    try { data=JSON.parse(rule.sourceText); } catch { continue; }
    if (!Array.isArray(data?.prerender)) continue;
    for (const item of data.prerender) {
      if (!item || typeof item!=='object' || Array.isArray(item)) continue;
      declared++;
      sources.add(rule.url?'HTTP header':'Inline');
      ids.add(rule.id);
    }
  }
  const candidates = attempts.filter(a=>a.key.action==='Prerender' && a.ruleSetIds.some(id=>ids.has(id)));
  return {declared,sources:[...sources],loaderId:frame?.loaderId,candidates};
}

export function prerenderResult(plan, events, target, navigation) {
  const urls = new Set(plan.candidates.map(a=>a.key.url.split('#')[0]));
  const updates = events.filter(e=>e.method==='Preload.prerenderStatusUpdated').map(e=>e.params)
    .filter(p=>p.key.loaderId===plan.loaderId && p.key.action==='Prerender' && urls.has(p.key.url.split('#')[0]));
  const activated = Boolean(target && urls.has(target) && navigation?.url===target && navigation.activationStart>0);
  const running = updates.filter(p=>['Running','Ready','Success'].includes(p.status));
  const started = activated || running.length>0;
  const otherStarted = started && !activated && target && !running.some(p=>p.key.url.split('#')[0]===target);
  const last = updates.findLast(p=>!target || p.key.url.split('#')[0]===target);
  return {started,activated,target,otherStarted:otherStarted || undefined,activationStart:activated ? navigation.activationStart : undefined,
    status:last?.status,reason:last?.prerenderStatus};
}
