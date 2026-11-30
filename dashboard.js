(async () => {
  const byId = id => document.getElementById(id);
  const themePicker = byId('theme-picker');
  let storedTheme;
  try { storedTheme = localStorage.getItem('prefetch-theme'); } catch {}
  if (['light', 'dark'].includes(storedTheme)) {
    themePicker.value = storedTheme;
    document.documentElement.dataset.theme = storedTheme;
  }
  themePicker.addEventListener('change', () => {
    const theme = themePicker.value;
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('prefetch-theme', theme); } catch {}
  });
  async function readJson(url) {
    const response = await fetch(url, {cache: url.endsWith('/index.json') ? 'no-cache' : 'default'});
    if (!response.ok) throw Error('Could not load ' + url);
    return response.json();
  }
  const index = await readJson('runs/index.json');
  const requested = new URL(location.href).searchParams.get('run');
  const selected = index.runs.find(run => run.id === requested) ?? index.runs.find(run => run.id === index.latest);
  const runPath = 'runs/' + selected.id + '/report.json?view=curated';
  const report = await readJson(runPath);
  const el = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const {meta, inventory, sitePages, targets} = report;
  const activation = meta.methodology === 'activation';
  const gapLabel = activation ? 'Firefox navigation reuse gap' : 'Firefox response failed';
  const verdictOf = row => activation ? row.activationVerdict : row.verdict;
  for (const run of index.runs) {
    const option = el('option', run.label);
    option.value = run.id;
    byId('run-picker').append(option);
  }
  byId('run-picker').value = selected.id;
  byId('run-picker').disabled = false;
  byId('run-picker').addEventListener('change', () => {
    const url = new URL(location.href);
    url.searchParams.set('run', byId('run-picker').value);
    location.assign(url);
  });
  byId('run-download').href = runPath;
  byId('run-download').hidden = false;
  const verdicts = {
    'Firefox navigation reuse gap': {tone: 'fail', order: 0},
    'Firefox response failed': {tone: 'fail', order: 0},
    'Both reused prefetch': {tone: 'both', order: 3},
    'Expected cross-site restriction': {tone: 'other', order: 4},
    'Chrome did not use prefetch': {tone: '', order: 5},
    'Firefox request unobserved': {tone: 'gap', order: 1},
    'Firefox sent, completion unobserved': {tone: 'gap', order: 2},
    'Both observed': {tone: 'both', order: 3},
    'Inconclusive': {tone: 'other', order: 4},
    'Chrome not ready': {tone: '', order: 5},
  };
  const format = new Intl.NumberFormat('en');
  const number = count => format.format(count);
  for (const verdict of Object.keys(verdicts)) {
    if (!targets.some(row => verdictOf(row) === verdict)) continue;
    byId('outcome').append(el('option', verdict));
  }
  const ready = targets.filter(row => row.chrome.outcome === 'ready').length;
  const chromeUsed = targets.filter(row => row.chrome.activation?.state === 'used').length;
  const firefoxUsed = targets.filter(row => row.firefox.activation?.state === 'used').length;
  const responseFailures = targets.filter(row => row.verdict === 'Firefox response failed');
  const gaps = targets.filter(row => verdictOf(row) === gapLabel);
  const expected = targets.filter(row => verdictOf(row) === 'Expected cross-site restriction').length;
  const unresolved = targets.filter(row => verdictOf(row) === 'Inconclusive').length;
  const orb = targets.filter(row => row.geckoCause?.includes('Opaque Response Blocking'));
  const distinctSites = rows => new Set(rows.map(row => new URL(row.site ?? row.url).hostname.replace(/^www\./, ''))).size;
  if (meta.preferences) {
    byId('pref-detail').hidden = false;
    for (const [pref,values] of Object.entries(meta.preferences)) {
      const row=el('tr');
      const name=el('th',pref);
      name.scope='row';
      row.append(name,...[values.value,values.default,values.user?'Yes':'No'].map(value=>el('td',value??'—')));
      byId('pref-rows').append(row);
    }
  }
  const runDate = new Intl.DateTimeFormat('en-CA', {dateStyle: 'long', timeZone: 'America/Toronto'}).format(new Date(meta.startedAt));
  byId('run-reliability').textContent = selected.id === index.latest ? 'Latest crawl' : 'Historical crawl';
  byId('run-reliability').classList.toggle('historical', selected.id !== index.latest);
  byId('run-date').textContent = runDate;
  byId('run-date').dateTime = meta.startedAt;
  byId('run-source').textContent = ' · ' + meta.source;
  for (const [name, ver] of [['Chrome', meta.chrome], ['Firefox Nightly', [meta.firefox,meta.firefoxId].filter(Boolean).join(' · ')]]) {
    const badge = el('span', null, 'build');
    badge.append(el('strong', name), document.createTextNode(' ' + ver));
    byId('browser-builds').append(badge);
  }
  byId('finding').textContent = activation
    ? number(gaps.length) + ' confirmed Firefox reuse gaps across ' + number(distinctSites(gaps)) + ' sites.'
    : number(responseFailures.length) + ' Firefox response failures on Chrome-ready targets.';
  byId('finding-detail').textContent = activation
    ? number(unresolved) + ' inconclusive replays · ' + number(expected) + ' expected cross-site restrictions · ' + number(orb.length) + ' ORB response failures.'
    : 'This baseline records prefetch responses before click. Navigation reuse was unmeasured.';
  byId('control').textContent = typeof meta.control === 'string' ? meta.control : meta.control
    ? 'Localhost control · same origin: Chrome ' + meta.control.same.chrome + ', Firefox ' + meta.control.same.firefox
      + '. Same-site cross-origin: Chrome ' + meta.control.cross.chrome + ', Firefox ' + meta.control.cross.firefox
      + (meta.control.cross.geckoCause ? ' · ' + meta.control.cross.geckoCause : '') + '.'
    : 'The ranked run includes a localhost control.';
  byId('jump-gap').hidden = !gaps.length;
  byId('site-gap-group').textContent = activation ? 'Chrome-used subset' : 'Chrome-ready subset';
  byId('comparison-note').textContent = activation
    ? 'Used counts navigations that reused a prefetch. Confirmed gaps require Chrome reuse and a comparable navigation without the prefetch delivery marker in Firefox. Unresolved counts Chrome reuse with an inconclusive Firefox comparison.'
    : 'Confirmed gaps are Firefox response failures on Chrome-ready targets in this pre-click baseline. Used is unmeasured.';
  byId('scope-note').textContent = activation ? 'Reuse verdicts for the matched target pairs.' : 'Response outcomes on Chrome-ready targets from the pre-click baseline.';
  byId('discovery-method').textContent = activation
    ? meta.source + ' · ' + number(meta.detectionSignals) + ' inline prefetch or rules-header signals from ' + number(meta.screened) + ' HTTP screens. ' + number(meta.screenedHttp200) + ' returned HTTP 200. This pass can miss rules inserted after page load.'
    : 'The baseline screened a hand-picked list using HTTP and a short rendered Chrome pass.';
  function addMetrics(container, rows) {
    for (const [label,value,tone] of rows) {
      const metric = el('div', null, tone);
      metric.append(el('dt', label), el('dd', value == null ? '—' : number(value)));
      byId(container).append(metric);
    }
  }
  addMetrics('metrics',[
    ['Pages screened', meta.screened || null], ['Entry URLs replayed', meta.paired], ['Target pairs reviewed', targets.length],
    [activation?'Chrome used prefetch':'Chrome ready', activation?chromeUsed:ready, 'chrome-metric'],
    ['Firefox used prefetch', activation?firefoxUsed:null, 'firefox-metric'],
    [activation?'Confirmed reuse gaps':'Firefox response failures', gaps.length, 'fail'],
  ]);
  byId('coverage-note').textContent = activation
    ? 'Counts are distinct entry-site hosts at each stage. A host may reach different stages in the two browsers.'
    : 'Navigation stages were unmeasured in this response-only baseline.';
  addMetrics('coverage-stages',[
    ['Rules found',meta.funnel?.rules], ['Link matched',meta.funnel?.matched], ['Triggered',meta.funnel?.triggered],
    ['Chrome ready',meta.funnel?.chromeReady ?? distinctSites(targets.filter(row=>row.chrome.outcome==='ready')),'chrome-metric'],
    ['Firefox completed',meta.funnel?.firefoxComplete ?? distinctSites(targets.filter(row=>row.firefox.outcome==='response')),'firefox-metric'],
    ['Chrome used',meta.funnel?.chromeUsed,'chrome-metric'], ['Firefox used',meta.funnel?.firefoxUsed,'firefox-metric'],
  ]);
  if (activation) {
    const blockers = new Map();
    for (const page of sitePages) {
      if (page.coverage === 'Triggered' || !page.coverage) continue;
      const label = page.coverage === 'Rules found' ? 'Rules found, no matched target' : page.coverage;
      if (!blockers.has(label)) blockers.set(label, []);
      blockers.get(label).push(page);
    }
    for (const [label,pages] of [...blockers].sort((a,b)=>distinctSites(b[1])-distinctSites(a[1]))) {
      byId('coverage-blocker-list').append(el('li', label + ' · ' + number(distinctSites(pages)) + ' sites'));
    }
    byId('coverage-blockers').hidden = !blockers.size;
  }
  const causes = new Map();
  for (const row of gaps) {
    const cause = row.cause ?? (row.geckoCause ? 'Opaque Response Blocking' : 'Cause unverified');
    if (!causes.has(cause)) causes.set(cause, []);
    causes.get(cause).push(row);
  }
  const causeLinks = {
    'Opaque Response Blocking':['Local control reproducible from the crawler','https://github.com/mozilla/speculation-prefetch-comparison#controls'],
    'Firefox redirect rejected by referrer policy check':['Gecko redirect check','https://searchfox.org/firefox-main/rev/9524b5d509db43918c44aec3edaf5b9e09fc6a04/dom/ipc/PrefetchRecordParent.cpp#575'],
    'Gecko prefetch limit':['Bug 2093286','https://bugzilla.mozilla.org/show_bug.cgi?id=2093286'],
  };
  for (const [cause,rows] of [...causes].sort((a,b)=>distinctSites(b[1])-distinctSites(a[1]) || b[1].length-a[1].length)) {
    const item = el('li', cause + ' · ' + number(distinctSites(rows)) + ' sites · ' + number(rows.length) + ' targets');
    if (causeLinks[cause]) {
      const [label,url] = causeLinks[cause];
      const link = el('a', label);
      link.href = url;
      item.append(document.createElement('br'), link);
    }
    byId('cause-list').append(item);
  }
  if (!causes.size) byId('cause-list').append(el('li', 'No confirmed gaps in this run.'));
  const orbOutside = orb.filter(row=>!gaps.includes(row)).length;
  byId('cause-note').textContent = activation ? number(expected) + ' expected cross-site restrictions and ' + number(orbOutside) + ' ORB response failures outside the confirmed reuse gaps. A Firefox cache result leaves the actual source of the cached response unverified.' : 'Causes apply to response failures in this baseline.';
  byId('history-note').textContent = index.runs.some(r=>r.common)
    ? 'Repeated targets share the same Chrome revision, measurement settings and committed destination.'
    : 'A like-for-like trend needs the same measured targets on two Nightly builds.';
  for (const run of [...index.runs].sort((a,b)=>(b.firefoxId??'').localeCompare(a.firefoxId??''))) {
    const item = el('li');
    const link = el('a', run.label);
    link.href = '?run=' + encodeURIComponent(run.id) + '#coverage';
    item.append(link, el('p', 'Nightly ' + (run.firefoxId ?? run.firefox) + (run.methodology==='activation'
      ? ' · ' + number(run.gapSites ?? 0) + ' gaps · ' + number(run.chromeUsedSites ?? 0) + ' Chrome-reuse sites' : ' · reuse unmeasured'), 'muted'));
    if (run.common) item.append(el('p', number(run.commonGaps) + ' gaps on ' + number(run.common) + ' repeated targets'));
    byId('history-list').append(item);
  }

  const svg = (tag, attributes) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    return node;
  };

  for (const scope of ['Same-site cross-origin', 'Same origin', 'Cross-site']) {
    const items = targets.filter(row => row.scope === scope && (activation || row.chrome.outcome === 'ready'));
    const stats = activation ? [
      ['both', 'Both reused prefetch', row => verdictOf(row) === 'Both reused prefetch'],
      ['fail', 'Firefox reuse gap', row => verdictOf(row) === gapLabel],
      ['other', 'Expected restriction', row => verdictOf(row) === 'Expected cross-site restriction'],
      ['gap', 'Inconclusive or Chrome did not reuse', row => ['Inconclusive','Chrome did not use prefetch'].includes(verdictOf(row))],
    ] : [
      ['both', 'Firefox response completed', row => row.verdict === 'Both observed'],
      ['fail', 'Firefox response failed', row => row.verdict === 'Firefox response failed'],
      ['gap', 'Request or completion unobserved', row => row.verdict.includes('unobserved')],
      ['other', 'Inconclusive', row => row.verdict === 'Inconclusive'],
    ];
    const card = el('article', null, 'scope-card');
    const count = el('p', number(items.length) + ' ', 'scope-count');
    count.append(el('span', activation ? 'matched target pairs' : 'Chrome-ready'));
    const bar = svg('svg', {class:'bar', viewBox:'0 0 100 10', preserveAspectRatio:'none', 'aria-hidden':'true'});
    const statsList = el('ul', null, 'scope-stats');
    let left = 0;
    for (const [tone, label, predicate] of stats) {
      const n = items.filter(predicate).length;
      const size = items.length ? n / items.length * 100 : 0;
      bar.append(svg('rect', {class:'bar-part ' + tone, x:left, y:0, width:size, height:10}));
      left += size;
      const item = el('li', null, tone);
      item.append(el('span', label), el('strong', number(n)));
      statsList.append(item);
    }
    card.append(el('h3', scope), count, bar, statsList);
    byId('scopes').append(card);
  }

  for (const [name,query] of [['Repubblica','www.repubblica.it'],['Gazzetta','www.gazzetta.it'],['IONOS','ionos.de'],['Interia','www.interia.pl'],['Buffer','buffer.com']]) {
    const matches = url => new URL(url).hostname.endsWith(query);
    const rows = targets.filter(row => matches(row.site) && row.scope === 'Same-site cross-origin');
    const sites = sitePages.filter(row => matches(row.url));
    const failures = rows.filter(row => row.verdict === 'Firefox response failed').length;
    const confirmed = rows.filter(row => verdictOf(row) === gapLabel).length;
    const card = el('article', null, 'seed');
    const coverage = [...new Set(sites.map(row=>row.coverage).filter(Boolean))].join(' · ');
    card.append(el('h3', name), el('strong', coverage || (sites.length ? 'Replayed' : 'Outside this run'), confirmed ? 'fail' : ''));
    card.append(el('p', number(rows.length) + ' same-site cross-origin pairs · ' + number(failures) + ' response failures' +
      (activation ? ' · ' + number(confirmed) + ' reuse gaps' : '')));
    if (rows.length) {
      const link = el('a', 'View targets', 'subtle-link');
      link.href = '#evidence';
      link.addEventListener('click', () => {
        byId('evidence-site').value = '';
        byId('query').value = query;
        byId('scope').value = 'Same-site cross-origin';
        byId('outcome').value = '';
        render();
      });
      card.append(link);
    }
    byId('seeds').append(card);
  }

  const trim = value => value.replace(/^https?:\/\//, '');
  const outcomeNames = {
    ready: 'Ready',
    response: 'Response completed',
    failure: 'Prefetch failed',
    failed: 'Response failed',
    sent: 'Request sent',
    none: 'Unobserved',
  };
  const outcomeName = measurement => outcomeNames[measurement.outcome] ?? measurement.outcome;
  const evidenceText = (measurement, browser) => {
    const phrase = outcomeName(measurement);
    const qualifiers = [measurement.http ? 'HTTP ' + measurement.http : '', measurement.detail].filter(Boolean);
    const final = measurement.responseUrl && measurement.responseUrl !== browser.url ? ' · response at ' + trim(measurement.responseUrl) : '';
    return [phrase, ...qualifiers].join(' · ') + final;
  };
  function urlLink(url) {
    const link = el('a', trim(url));
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  }
  function field(list, name, value) {
    const item = el('div');
    const description = el('dd');
    description.append(value);
    item.append(el('dt', name), description);
    list.append(item);
  }
  function navigationText(browser) {
    const state = browser.activation?.state;
    return state === 'used' ? 'Prefetch reused' : browser.activation?.deliveryType === 'cache' ? 'HTTP cache reported' : state === 'ordinary' ? 'Ordinary navigation' : 'Navigation unobserved';
  }
  function evidenceRow(row) {
    const source = new URL(row.site);
    const target = new URL(row.url);
    const item = el('details', null, 'evidence-row');
    const summary = el('summary');
    const site = el('strong', source.hostname + (source.pathname !== '/' ? source.pathname : ''), 'row-site');
    const destination = el('span', target.hostname + target.pathname + target.search, 'row-target');
    summary.append(site, destination, el('span', row.scope, 'row-scope'), el('span', verdictOf(row), 'verdict ' + verdicts[verdictOf(row)].tone));
    const detail = el('div', null, 'evidence-body');
    const fields = el('dl');
    field(fields, 'Entry page', urlLink(row.site));
    if (row.chromePage && row.chromePage !== row.site) field(fields, 'Chrome loaded', urlLink(row.chromePage));
    field(fields, 'Target URL', urlLink(row.url));
    field(fields, activation ? 'Chrome prefetch before click' : 'Chrome', evidenceText(row.chrome, row));
    field(fields, activation ? 'Firefox prefetch before click' : 'Firefox Nightly', evidenceText(row.firefox, row));
    if (activation) {
      for (const [label,browser] of [['Chrome',row.chrome],['Firefox',row.firefox]]) {
        const navigation = browser.activation;
        field(fields, label + ' navigation', [navigationText(browser), navigation?.deliveryType ?? '', navigation?.url ?? ''].filter(Boolean).join(' · '));
      }
      if (row.cause) field(fields, 'Cause', row.cause);
      const redirect = row.firefox.redirect;
      if (redirect) {
        field(fields, 'Firefox prefetch redirect', ['HTTP ' + redirect.status,redirect.destination,redirect.scope,redirect.referrerPolicy].filter(Boolean).join(' · '));
      }
    }
    field(fields, 'Rule delivery', row.sources.join(' + ') || 'Unknown');
    field(fields, 'Firefox rule check', row.matchingRule ? 'Matching inline rule or rule resource observed' : 'Matching rule unverified');
    field(fields, 'Trigger', 'Chrome ' + row.actions[0] + ' · Firefox ' + row.actions[1]);
    if (row.chromePage !== row.firefoxPage && row.firefoxPage) field(fields, 'Firefox loaded', urlLink(row.firefoxPage));
    if (row.geckoCause) field(fields, 'Gecko log', row.geckoCause);
    field(fields, 'Run', row.run + ' · Chrome ' + row.chromeBuild + ' · Firefox ' + row.firefoxBuild);
    if (row.observations.length > 1) {
      field(fields, 'All observations', row.observations.map(o => 'Chrome ' + o.chrome + ' · ' + o.verdict).join(' / '));
    }
    detail.append(fields);
    const protocol = {'Chrome CDP':row.chrome.timeline,'Firefox BiDi':row.firefox.timeline,'Gecko logs':row.geckoEvents};
    for (const [name,events] of Object.entries(protocol)) {
      if (!events?.length) continue;
      const capture = el('details', null, 'capture');
      const trace = JSON.stringify(events, null, 2);
      const toolbar = el('div', null, 'capture-toolbar');
      const copy = el('button', 'Copy ' + name, 'glass');
      const feedback = el('span', '', 'muted');
      feedback.setAttribute('role', 'status');
      copy.type = 'button';
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(trace);
          feedback.textContent = 'Copied';
        } catch {
          feedback.textContent = 'Select the trace to copy it';
        }
      });
      toolbar.append(copy, feedback);
      capture.append(el('summary', name), toolbar, el('pre', trace));
      detail.append(capture);
    }
    item.append(summary, detail);
    return item;
  }
  byId('inventory-label').textContent = 'Show ' + number(inventory.length) + ' screened entry pages';
  let inventoryLimit=100;
  function renderInventory() {
    const query=byId('inventory-query').value.toLowerCase().trim();
    const rows=inventory.filter(page=>page.url.toLowerCase().includes(query));
    const rendered=rows.slice(0,inventoryLimit).map(page=>{
      const row=el('tr');
      const site=el('th');
      site.scope='row';
      site.append(urlLink(page.url));
      row.append(el('td',page.rank??'—'),site,...[page.detection,page.http??'—',page.chrome??'—',page.firefox??'—'].map(value=>el('td',value)));
      return row;
    });
    byId('inventory').replaceChildren(...rendered);
    byId('inventory-count').textContent = number(rendered.length) + ' of ' + number(rows.length) + ' pages';
    byId('inventory-more').hidden = rows.length<=inventoryLimit;
  }
  byId('inventory-query').addEventListener('input',()=>{inventoryLimit=100;renderInventory();});
  byId('inventory-more').addEventListener('click',()=>{inventoryLimit+=100;renderInventory();});
  renderInventory();
  const siteKey = url => new URL(url).hostname.replace(/^www\./, '');
  const sites = new Map();
  for (const page of sitePages) {
    const key = siteKey(page.url);
    if (!sites.has(key)) sites.set(key, {key, label: new URL(page.url).hostname, pages: [], targets: []});
    sites.get(key).pages.push(page);
  }
  for (const target of targets) sites.get(siteKey(target.site)).targets.push(target);
  for (const site of [...sites.values()].sort((a, b) => a.key.localeCompare(b.key))) {
    const option = el('option', site.label);
    option.value = site.key;
    byId('evidence-site').append(option);
  }

  const metricKeys = ['reviewed', 'ready', 'chromeUsed', 'requests', 'complete', 'failed', 'firefoxUsed', 'gap', 'unresolved'];
  function countTargets(rows) {
    return rows.reduce((values, target) => {
      values.reviewed++;
      const chromeReady = target.chrome.outcome === 'ready';
      const firefoxComplete = target.firefox.outcome === 'response';
      const firefoxFailed = target.firefox.outcome === 'failed';
      const confirmedGap = verdictOf(target) === gapLabel;
      const chromeUsed = target.chrome.activation?.state === 'used';
      values.ready += Number(chromeReady);
      values.chromeUsed += Number(chromeUsed);
      values.firefoxUsed += Number(target.firefox.activation?.state === 'used');
      values.requests += Number(firefoxComplete || firefoxFailed || target.firefox.outcome === 'sent');
      values.complete += Number(firefoxComplete);
      values.failed += Number(firefoxFailed);
      values.gap += Number(confirmedGap);
      values.unresolved += Number(activation ? chromeUsed && verdictOf(target) === 'Inconclusive' : chromeReady && !firefoxComplete && !confirmedGap);
      return values;
    }, Object.fromEntries(metricKeys.map(key => [key, 0])));
  }

  function browserPanel(browser, name, build, pages, values) {
    const panel = el('section', null, 'pair-browser ' + browser + '-metric');
    panel.append(el('h3', name), el('p', build, 'pair-build muted'));
    const metrics = el('dl', null, 'pair-metrics');
    for (const [label, value] of values) {
      const item = el('div');
      item.append(el('dt', label), el('dd', value == null ? '—' : number(value)));
      metrics.append(item);
    }
    const entries = el('ul', null, 'pair-entries');
    for (const page of pages) {
      const loaded = page[browser];
      const item = el('li');
      item.append(urlLink(loaded.url ?? page.url), el('span', loaded.http ? 'HTTP ' + loaded.http : 'Load status unobserved'));
      entries.append(item);
    }
    panel.append(metrics, entries);
    return panel;
  }

  function targetComparison(target, showEntry) {
    const item = el('li', null, 'pair-target');
    const heading = el('div', null, 'pair-target-heading');
    const title = el('h4');
    title.append(urlLink(target.url));
    const scope = el('span', target.scope, 'muted');
    heading.append(title, scope);
    if (showEntry) heading.append(el('span', 'From ' + trim(target.site), 'muted'));
    if (verdictOf(target) === gapLabel) {
      heading.append(el('strong', 'Confirmed Firefox gap', 'verdict fail'));
    } else if (verdictOf(target) === 'Inconclusive') {
      heading.append(el('strong', 'Inconclusive replay', 'verdict other'));
    }
    const columns = el('div', null, 'pair-columns');
    for (const [index, browser, name] of [[0, 'chrome', 'Chrome'], [1, 'firefox', 'Firefox Nightly']]) {
      const measurement = target[browser];
      const tone = ['ready', 'response'].includes(measurement.outcome) ? 'both'
        : ['failure', 'failed'].includes(measurement.outcome) ? 'fail' : '';
      const cell = el('div', null, 'pair-target-result ' + browser + '-metric');
      const state = el('p', null, 'pair-outcome ' + tone);
      state.append(el('span', name + ' ', 'sr-only'), outcomeName(measurement));
      const metadata = [measurement.http ? 'HTTP ' + measurement.http : '', target.actions[index]].filter(Boolean);
      cell.append(state, el('p', metadata.join(' · '), 'muted'));
      if (activation) cell.append(el('p', navigationText(measurement),'pair-activation'));
      if (measurement.detail && tone === 'fail') cell.append(el('code', measurement.detail));
      if (browser === 'firefox' && target.geckoCause) cell.append(el('p', target.geckoCause, 'muted'));
      columns.append(cell);
    }
    item.append(heading, columns);
    return item;
  }

  const geckoSources = {
    'Opaque Response Blocking': 'https://searchfox.org/firefox-main/rev/d1313403a14814ffd4a0b1625b65ab6abd27d558/dom/ipc/PrefetchRecordParent.cpp#134',
    'Firefox redirect rejected by referrer policy check': causeLinks['Firefox redirect rejected by referrer policy check'][1],
  };
  const firstGap = gaps.find(target => target.geckoCause) ?? gaps[0] ?? orb[0] ?? targets[0];
  const defaultSite = firstGap ? siteKey(firstGap.site) : sites.keys().next().value;
  function siteFromUrl() {
    const key = new URL(location.href).searchParams.get('site');
    return sites.has(key) ? key : defaultSite;
  }
  let inspectedSite = siteFromUrl();

  function renderPairs() {
    const site = sites.get(inspectedSite);
    const scope = byId('pair-scope').value;
    const rows = site.targets.filter(target => !scope || target.scope === scope)
      .sort((a, b) => verdicts[verdictOf(a)].order - verdicts[verdictOf(b)].order);
    const values = countTargets(rows);
    const leading = rows.find(row => verdictOf(row) === gapLabel);
    const cause = leading?.cause ?? (leading?.geckoCause ? 'Opaque Response Blocking' : undefined);
    const source = geckoSources[cause];
    const rank = site.pages.find(page => page.rank)?.rank;
    byId('inspected-title').textContent = cause ?? site.label;
    byId('inspected-title').classList.toggle('symbol', !cause);
    byId('inspected-site').hidden = !cause;
    byId('inspected-site').textContent = site.label;
    byId('inspected-context').textContent = [
      leading?.scope,
      rank ? 'Tranco ' + number(rank) : '',
      !activation ? 'Navigation reuse unavailable in this crawl' : '',
      !rows.length ? 'No matched observations in this scope' : '',
    ].filter(Boolean).join(' · ');
    byId('inspected-source').hidden = !source;
    if (source) byId('inspected-source').href = source;
    const chromeFailed = rows.filter(target => target.chrome.outcome === 'failure').length;
    const measured = metrics => rows.length ? metrics : metrics.map(([label]) => [label, null]);
    byId('pair-browsers').replaceChildren(
      browserPanel('chrome', 'Chrome', meta.chrome, site.pages, measured([
        ['Ready', values.ready], ['Failed', chromeFailed], activation ? ['Used', values.chromeUsed] : ['No terminal result', rows.length - values.ready - chromeFailed],
      ])),
      browserPanel('firefox', 'Firefox Nightly', [meta.firefox, meta.firefoxId].filter(Boolean).join(' · '), site.pages, measured([
        ['Requested', values.requests], ['Completed', values.complete], activation ? ['Used',values.firefoxUsed] : ['Failed', values.failed],
      ])),
    );
    const count = number(rows.length) + (rows.length === 1 ? ' target pair' : ' target pairs');
    const gap = values.gap ? ' · ' + number(values.gap) + (values.gap === 1 ? ' confirmed Firefox gap' : ' confirmed Firefox gaps') : '';
    byId('pair-count').textContent = count + gap;
    byId('pair-targets').replaceChildren(...rows.map(target => targetComparison(target, site.pages.length > 1)));
    const empty = byId('pair-empty');
    empty.hidden = rows.length > 0;
    empty.textContent = scope ? 'No reviewed targets in this origin scope.' : 'No matched target pairs for this site.';
  }

  const evidenceSearch = new Map(targets.map(row => [row, JSON.stringify(row).toLowerCase()]));
  const rankedSites = [...sites.values()].map(site => ({
    ...site,
    priority: Math.min(6, ...site.targets.map(row => verdicts[verdictOf(row)].order)),
  })).sort((a, b) => a.priority - b.priority || a.label.localeCompare(b.label));

  function reportUrl(key, hash) {
    const url = new URL(location.href);
    url.searchParams.set('site', key);
    url.hash = hash;
    return url;
  }

  function renderBrowse() {
    const query = byId('browse-query').value.toLowerCase().trim();
    const scope = byId('browse-scope').value;
    const result = byId('browse-result').value;
    const entries = [];
    for (const site of rankedSites) {
      const rows = site.targets.filter(row => !scope || row.scope === scope);
      if (scope && !rows.length) continue;
      if (query && !site.pages.some(page => page.url.toLowerCase().includes(query)) &&
          !rows.some(row => evidenceSearch.get(row).includes(query))) continue;
      const gapCount = rows.filter(row => verdictOf(row) === gapLabel).length;
      const inconclusive = rows.some(row => verdictOf(row) === 'Inconclusive');
      if ((result === 'gap' && !gapCount) || (result === 'inconclusive' && !inconclusive) ||
          (result === 'unavailable' && rows.length)) continue;
      const row = el('li');
      const link = el('a', null, 'site-entry');
      link.href = reportUrl(site.key, 'comparison');
      link.dataset.site = site.key;
      if (site.key === inspectedSite) link.setAttribute('aria-current', 'true');
      const status = gapCount ? number(gapCount) + (gapCount === 1 ? ' confirmed gap' : ' confirmed gaps')
        : inconclusive ? 'Inconclusive'
        : rows.some(row => verdictOf(row) === 'Both reused prefetch') ? 'Both reused prefetch'
        : rows.some(row => verdictOf(row) === 'Both observed') ? 'Both responses observed'
        : rows.some(row => verdictOf(row) === 'Expected cross-site restriction') ? 'Expected cross-site restriction'
        : rows.length ? 'Reviewed' : 'No matched target';
      const name = el('strong', site.label, 'site-name');
      const context = el('span', status, 'site-status ' + (gapCount ? 'fail' : inconclusive ? 'gap' : ''));
      const count = el('span', number(rows.length), 'site-count');
      count.setAttribute('aria-label', number(rows.length) + ' matched targets');
      link.append(name, context, count);
      row.append(link);
      entries.push(row);
    }
    byId('browse-sites').replaceChildren(...(entries.length ? entries : [el('li', 'No matching sites.', 'empty')]));
    byId('browse-count').textContent = number(entries.length) + ' / ' + number(sites.size);
  }

  function updateBrowseSelection() {
    for (const link of byId('browse-sites').querySelectorAll('a')) {
      if (link.dataset.site === inspectedSite) link.setAttribute('aria-current', 'true');
      else link.removeAttribute('aria-current');
    }
  }

  const mobile = matchMedia('(max-width: 760px)');
  function showView() {
    const hash = location.hash.slice(1);
    const view = {coverage:'coverage', 'site-overview':'sites', method:'method'}[hash] ?? 'inspect';
    const browse = hash === 'sites' || (!hash && !new URL(location.href).searchParams.has('site'));
    byId('report-content').classList.toggle('browse-on-mobile', browse);
    for (const section of document.querySelectorAll('[data-view]')) section.hidden = section.dataset.view !== view;
    for (const link of document.querySelectorAll('[data-view-link]')) {
      if (link.dataset.viewLink === view && (!browse || !mobile.matches)) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    if (hash === 'evidence') byId('evidence').scrollIntoView({block:'start'});
    else if (hash === 'sites' || hash === 'comparison' || view !== 'inspect') window.scrollTo(0, 0);
  }

  function setInspection(key, scope = '') {
    inspectedSite = key;
    byId('pair-scope').value = scope;
    byId('evidence-site').value = key;
    byId('scope').value = scope;
    byId('query').value = '';
    byId('outcome').value = '';
    renderPairs();
    render();
    updateBrowseSelection();
  }

  function openSite(key, scope, hash) {
    const url = reportUrl(key, hash);
    if (url.href !== location.href) history.pushState(null, '', url);
    setInspection(key, scope);
    showView();
    if (mobile.matches && hash === 'comparison') byId('inspected-title').focus({preventScroll:true});
  }

  byId('browse-sites').addEventListener('click', event => {
    const link = event.target.closest('a[data-site]');
    if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openSite(link.dataset.site, byId('browse-scope').value, 'comparison');
  });
  byId('back-to-sites').addEventListener('click', event => {
    event.preventDefault();
    history.pushState(null, '', '#sites');
    showView();
    byId('sites-title').focus({preventScroll:true});
  });
  for (const id of ['browse-query', 'browse-scope', 'browse-result']) byId(id).addEventListener('input', renderBrowse);
  byId('pair-scope').addEventListener('change', () => {
    byId('scope').value = byId('pair-scope').value;
    renderPairs();
    render();
  });
  addEventListener('hashchange', showView);
  mobile.addEventListener('change', showView);
  addEventListener('popstate', () => {
    const key = siteFromUrl();
    if (key !== inspectedSite) setInspection(key);
    showView();
  });

  function metricCells(values) {
    return metricKeys.map(key => {
      const tone = values[key] ? {ready:'chrome-metric', complete:'firefox-metric', gap:'fail', unresolved:'gap'}[key] : 'zero';
      return el('td', !activation && ['chromeUsed','firefoxUsed'].includes(key) ? '—' : number(values[key]), tone);
    });
  }

  function siteDetails(site, scope, total) {
    const detail = el('tr', null, 'site-detail');
    detail.id = 'site-' + site.key;
    detail.hidden = true;
    const cell = el('td');
    cell.colSpan = 10;
    const grid = el('div', null, 'site-detail-grid');
    for (const page of site.pages) {
      const entry = el('article');
      const heading = el('h3');
      heading.append(urlLink(page.url));
      const fields = el('dl');
      for (const [label, browser] of [['Chrome', page.chrome], ['Firefox Nightly', page.firefox]]) {
        const outcome = el('span', browser.http ? 'HTTP ' + browser.http : 'HTTP status unobserved');
        if (browser.url && browser.url !== page.url) outcome.append(' at ', urlLink(browser.url));
        field(fields, label, outcome);
      }
      if (page.coverage) field(fields, 'Replay stage', page.coverage);
      if (page.attempts>1) field(fields, 'Replay attempts', number(page.attempts));
      if (page.rank) field(fields, 'Tranco rank', number(page.rank));
      if (page.sources.length) field(fields, 'Prefetch rules seen in Chrome', page.sources.join(' + '));
      if (page.eagerness.length) field(fields, 'Eagerness', page.eagerness.join(', '));
      entry.append(heading, fields);
      grid.append(entry);
    }
    const compareLink = el('a', 'Compare side by side', 'subtle-link');
    compareLink.href = '#comparison';
    compareLink.addEventListener('click', event => {
      event.preventDefault();
      openSite(site.key, scope, 'comparison');
    });
    cell.append(grid, compareLink);
    if (total) {
      const link = el('a', 'View ' + number(total) + ' target ' + (total === 1 ? 'pair' : 'pairs'), 'subtle-link');
      link.href = '#evidence';
      link.addEventListener('click', event => {
        event.preventDefault();
        openSite(site.key, scope, 'evidence');
      });
      cell.append(link);
    } else {
      cell.append(el('p', 'No target pairs in this view.', 'muted'));
    }
    detail.append(cell);
    return detail;
  }

  function renderSiteRow(site, scope) {
    const row = el('tr', null, 'site-row');
    const name = el('th');
    name.scope = 'row';
    const button = el('button', site.label, 'site-toggle');
    button.type = 'button';
    button.setAttribute('aria-expanded', 'false');
    const detail = siteDetails(site, scope, site.values.reviewed);
    button.setAttribute('aria-controls', detail.id);
    button.addEventListener('click', () => {
      detail.hidden = !detail.hidden;
      button.setAttribute('aria-expanded', String(!detail.hidden));
    });
    name.append(button);
    row.append(name, ...metricCells(site.values));
    return [row, detail];
  }

  let visibleSites = [];
  function renderSites() {
    const query = byId('site-query').value.toLowerCase().trim();
    const scope = byId('site-scope').value;
    const result = byId('site-result').value;
    const sort = byId('site-sort').value;
    visibleSites = [...sites.values()]
      .filter(site => !query || site.pages.some(page => page.url.toLowerCase().includes(query)))
      .map(site => {
        const rows = scope ? site.targets.filter(target => target.scope === scope) : site.targets;
        return {...site, rows, values: countTargets(rows)};
      })
      .filter(site => {
        if (scope && !site.values.reviewed) return false;
        if (result === 'none') return !site.values.ready;
        return !result || site.values[result] > 0;
      })
      .sort((a, b) => {
        const order = sort === 'site' ? 0 : b.values[sort] - a.values[sort];
        return order || (sort === 'gap' ? b.values.unresolved - a.values.unresolved || b.values.ready - a.values.ready : 0) || a.key.localeCompare(b.key);
      });
    const totals = countTargets(visibleSites.flatMap(site => site.rows));
    const results = visibleSites.flatMap(site => renderSiteRow(site, scope));
    const totalRow = el('tr');
    const heading = el('th', 'Shown total');
    heading.scope = 'row';
    totalRow.append(heading, ...metricCells(totals));
    byId('site-rows').replaceChildren(...results);
    byId('site-totals').replaceChildren(...(visibleSites.length ? [totalRow] : []));
    byId('site-count').textContent = visibleSites.length
      ? number(visibleSites.length) + ' of ' + number(sites.size) + ' sites · ' + number(totals.reviewed) + ' target pairs'
      : 'No sites match the selected filters.';
    byId('export-sites').disabled = !visibleSites.length;
  }
  byId('comparison-filters').addEventListener('input', renderSites);
  byId('comparison-filters').addEventListener('submit', event => event.preventDefault());
  byId('export-sites').addEventListener('click', () => {
    const header = ['Site', 'Origin scope', 'Targets reviewed', 'Chrome ready', 'Chrome used', 'Firefox requests', 'Firefox completed', 'Firefox failed', 'Firefox used', 'Confirmed gaps', 'Unresolved'];
    const scope = byId('site-scope').value || 'All scopes';
    const data = visibleSites.map(site => [site.label, scope, ...metricKeys.map(key => !activation && ['chromeUsed','firefoxUsed'].includes(key) ? '' : site.values[key])]);
    downloadCsv('speculation-prefetch-sites.csv', header, data);
  });

  const sorted = [...targets].sort((a, b) => verdicts[verdictOf(a)].order - verdicts[verdictOf(b)].order || a.site.localeCompare(b.site));
  let displayed = [];
  function render() {
    const query = byId('query').value.trim().toLowerCase();
    const entrySite = byId('evidence-site').value;
    const scope = byId('scope').value;
    const outcome = byId('outcome').value;
    displayed = sorted.filter(row => (!entrySite || siteKey(row.site) === entrySite) && (!scope || row.scope === scope) && (!outcome || verdictOf(row) === outcome) &&
      (!query || evidenceSearch.get(row).includes(query)));
    byId('rows').replaceChildren(...(displayed.length ? displayed.map(evidenceRow) : [el('p', 'No matching targets.', 'empty')]));
    byId('result-count').textContent = number(displayed.length) + ' of ' + number(targets.length) + ' target pairs · ' + number(ready) + ' Chrome-ready overall';
    byId('export').disabled = displayed.length === 0;
  }
  byId('filters').addEventListener('input', render);
  byId('filters').addEventListener('submit', event => event.preventDefault());
  byId('jump-gap').addEventListener('click', () => {
    byId('evidence-site').value = '';
    byId('query').value = '';
    byId('scope').value = '';
    byId('outcome').value = gapLabel;
    render();
  });
  byId('export').addEventListener('click', () => {
    const header = ['Entry page', 'Target URL', 'Scope', 'Outcome', 'Chrome state', 'Chrome HTTP', 'Chrome trigger', 'Firefox state', 'Firefox HTTP', 'Firefox trigger', 'Firefox error', 'Rule delivery', 'Matching rule', 'Gecko log', 'Chrome build', 'Firefox build', 'Run', 'Reuse verdict', 'Chrome deliveryType', 'Firefox deliveryType', 'Cause'];
    const data = displayed.map(row => [row.site,row.url,row.scope,row.verdict,row.chrome.outcome,row.chrome.http,row.actions[0],row.firefox.outcome,row.firefox.http,row.actions[1],row.firefox.detail,row.sources.join(' + '),row.matchingRule,row.geckoCause,row.chromeBuild,row.firefoxBuild,row.run,row.activationVerdict,row.chrome.activation?.deliveryType,row.firefox.activation?.deliveryType,row.cause]);
    downloadCsv('speculation-prefetch.csv', header, data);
  });
  function downloadCsv(filename, header, data) {
    const csv = [header, ...data].map(line => line.map(value => {
      let cell = String(value ?? '');
      if (/^[=+@\-\t\r]/.test(cell)) cell = "'" + cell;
      return '"' + cell.replaceAll('"','""') + '"';
    }).join(',')).join('\r\n');
    const href = URL.createObjectURL(new Blob([csv], {type:'text/csv;charset=utf-8'}));
    const link = el('a');
    link.href = href;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(href), 10000);
  }
  renderBrowse();
  setInspection(inspectedSite);
  if (location.hash === '#evidence' && !new URL(location.href).searchParams.has('site')) {
    byId('evidence-site').value = '';
    render();
  }
  renderSites();
  byId('load-status').hidden = true;
  byId('report-content').hidden = false;
  showView();
})().catch(error => {
  console.error(error);
  document.getElementById('load-status').textContent = 'The crawl report could not be loaded.';
});
