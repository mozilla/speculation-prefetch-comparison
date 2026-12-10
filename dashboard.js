import {reuseGroup, reuseGroups} from './crawler/timing-report.mjs?v=timing-intervals';
import {diagnosedFailure, diagnosedPrefetchCause, isGap, isInconclusiveWithChromeReuse, otherNavigationOutcome, overviewFinding, rejectedRedirect, reportScope, reuseDifference, reuseGap, siteKey, targetVerdict} from './report-metrics.mjs?v=timing-intervals';

(async () => {
  const byId = id => document.getElementById(id);
  const themeToggle = byId('theme-toggle');
  const systemTheme = matchMedia('(prefers-color-scheme: dark)');
  const root = document.documentElement;
  const isDarkTheme = () => root.dataset.theme ? root.dataset.theme === 'dark' : systemTheme.matches;
  function updateThemeToggle() {
    const dark = isDarkTheme();
    themeToggle.setAttribute('aria-pressed', String(dark));
    themeToggle.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
  }
  let storedTheme;
  try { storedTheme = localStorage.getItem('prefetch-theme'); } catch {}
  if (['light', 'dark'].includes(storedTheme)) root.dataset.theme = storedTheme;
  updateThemeToggle();
  systemTheme.addEventListener('change', updateThemeToggle);
  themeToggle.addEventListener('click', () => {
    const theme = isDarkTheme() ? 'light' : 'dark';
    root.dataset.theme = theme;
    try { localStorage.setItem('prefetch-theme', theme); } catch {}
    updateThemeToggle();
  });
  async function readJson(url) {
    const refreshed = url.startsWith('runs/index.json') || url.startsWith('timing-report.json');
    const response = await fetch(url, {cache: refreshed ? 'no-cache' : 'default'});
    if (!response.ok) throw Error('Could not load ' + url);
    return response.json();
  }
  const params = new URL(location.href).searchParams;
  const requested = params.get('run');
  if (requested || params.has('site') || !['', '#coverage'].includes(location.hash)) byId('startup-overview').hidden = true;
  const index = await readJson('runs/index.json?view=navigation-timings');
  const selected = index.runs.find(run => run.id === requested) ?? index.runs.find(run => run.id === index.latest);
  const crawlReportPath = id => 'runs/' + id + '/report.json?view=navigation-timings';
  const runPath = crawlReportPath(selected.id);
  const report = await readJson(runPath);
  const el = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const {meta, inventory, sitePages, targets} = report;
  const activation = meta.methodology === 'activation';
  const gapLabel = activation ? reuseGap : 'Firefox response failed';
  const {aggregate, publicAggregate, funnel} = meta;
  byId('navigation-method').textContent = meta.timing === 'reuse-before-load'
    ? 'The crawler confirms reuse as soon as deliveryType reports navigational-prefetch on the expected new document. Other navigation results require the load event to finish.'
    : activation ? 'This run measured deliveryType after the load event finished.'
      : 'This run measured prefetch responses before navigation.';
  const verdictOf = row => targetVerdict(row, activation);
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
    [reuseGap]: {label:'Gap: not reused', tone:'fail', order:0, detail:'Chrome reused a prefetch. Firefox committed to the same destination without the prefetch delivery marker.'},
    [diagnosedFailure]: {label:'Gap: prefetch failed', tone:'fail', order:1, detail:'Chrome reported ready and Gecko recorded a prefetch failure on the matched target.'},
    'Firefox response failed': {label:'Firefox response failed', tone:'fail', order:0, detail:'Firefox recorded a failed prefetch response while Chrome reported ready in the pre-click baseline.'},
    'Inconclusive': {label:'Inconclusive', tone:'gap', order:2, detail:'The evidence cannot establish a comparable result. This includes missing or different navigation destinations.'},
    'Firefox request unobserved': {label:'Firefox request unobserved', tone:'gap', order:1, detail:'Chrome was ready and the Firefox request was unobserved.'},
    'Firefox sent, completion unobserved': {label:'Firefox completion unobserved', tone:'gap', order:2, detail:'Firefox sent a request and its completion was unobserved.'},
    'Both reused prefetch': {label:'Both reused', tone:'both', order:3, detail:'Both browsers reported prefetch reuse for the matched navigation.'},
    'Both observed': {label:'Both responses observed', tone:'both', order:3, detail:'Chrome reported ready and Firefox completed its prefetch response.'},
    'Expected cross-site restriction': {label:'Expected restriction', tone:'other', order:4, detail:'The cross-site target or redirect falls outside Firefox’s prefetch eligibility.'},
    'Chrome did not use prefetch': {label:'Chrome did not reuse', tone:'neutral', order:5, detail:'Chrome did not report prefetch reuse, so there is no Firefox reuse comparison.'},
    'Chrome not ready': {label:'Chrome not ready', tone:'neutral', order:5, detail:'Chrome did not report a ready prefetch for the pre-click comparison.'},
  };
  const noTarget = 'No matched target';
  const noTargetDetail = 'The crawl did not match a target pair at the site in the selected scope.';
  const inconclusiveReuse = 'inconclusive-reuse';
  const inconclusiveReuseLabel = 'Inconclusive · Chrome reused';
  const displayVerdict = row => verdicts[verdictOf(row)].label;
  const format = new Intl.NumberFormat('en');
  const number = count => format.format(count);
  const quantity = (count, singular, plural = singular + 's') => number(count) + ' ' + (count === 1 ? singular : plural);
  const gapFilter = 'gap';
  const gapRow = row => isGap(row, activation);
  const gaps = targets.filter(gapRow).sort((a, b) => verdicts[verdictOf(a)].order - verdicts[verdictOf(b)].order);
  const orb = targets.filter(row => row.geckoCause?.includes('Opaque Response Blocking'));
  const outcomeOption = (value, label) => {
    const option = el('option', label);
    option.value = value;
    return option;
  };
  if (activation) byId('outcome').append(outcomeOption(gapFilter, 'Firefox gaps'), outcomeOption(inconclusiveReuse, inconclusiveReuseLabel));
  for (const [key, {label, detail, tone}] of Object.entries(verdicts)) {
    if ((activation ? key === 'Firefox response failed' : [reuseGap, diagnosedFailure, 'Both reused prefetch',
      'Expected cross-site restriction','Chrome did not use prefetch'].includes(key))) continue;
    byId('outcome').append(outcomeOption(key, label));
    const item = el('div');
    item.append(el('dt', label, tone), el('dd', detail));
    byId('verdict-legend').append(item);
  }
  if (activation) {
    const item = el('div');
    item.append(el('dt', inconclusiveReuseLabel, 'gap'),
      el('dd', 'Subset of Inconclusive where Chrome reused and Firefox reuse was unconfirmed.'));
    byId('verdict-legend').append(item);
  } else {
    for (const id of ['site-result','browse-result']) byId(id).querySelector('[value="gap"]').textContent = verdicts[gapLabel].label;
    for (const id of ['site-result','browse-result']) byId(id).querySelector('[value="inconclusive-reuse"]').remove();
  }
  const unavailable = el('div');
  unavailable.append(el('dt', noTarget), el('dd', noTargetDetail));
  byId('verdict-legend').append(unavailable);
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
  const crossOrigin = aggregate.scope.find(s => s.name === 'Same-site cross-origin');
  byId('finding').textContent = overviewFinding(selected);
  const withheld = (count, publicCount) => count > publicCount ? ' · ' + number(count - publicCount) + ' more not public' : '';
  const publicBreakdown = (count, publicCount) => count > publicCount
    ? ' (' + number(publicCount) + ' public' + withheld(count, publicCount) + ')' : '';
  byId('gap-breakdown').hidden = !activation;
  byId('gap-breakdown').textContent = quantity(aggregate.reuseGapSites, 'site') + ' where Firefox did not reuse the prefetch · '
    + quantity(aggregate.prefetchOnlyGapSites, 'additional site') + ' where Firefox prefetch failed'
    + publicBreakdown(aggregate.gapSites, publicAggregate.gapSites);
  const withheldSites = withheld(aggregate.sites, publicAggregate.sites);
  const focusedPairs = aggregate.inconclusiveWithChromeReusePairs;
  const thinCrossOrigin = crossOrigin.pairs <= 3 || crossOrigin.pairs < aggregate.matchedPairs * .05;
  byId('finding-detail').textContent = activation
    ? quantity(focusedPairs, 'pair') + ' with Chrome reuse and inconclusive Firefox reuse'
      + publicBreakdown(focusedPairs, publicAggregate.inconclusiveWithChromeReusePairs) + '.'
      + (thinCrossOrigin ? ' Same-site cross-origin coverage is thin (' + quantity(crossOrigin.pairs, 'matched pair')
        + (crossOrigin.redirects ? ', ' + number(crossOrigin.redirects) + ' via redirect' : '') + ').' : '')
    : 'Navigation reuse was unmeasured in this crawl.';
  byId('control').textContent = typeof meta.control === 'string' ? meta.control : meta.control
    ? 'Localhost control · same origin: Chrome ' + meta.control.same.chrome + ', Firefox ' + meta.control.same.firefox
      + '. Same-site cross-origin: Chrome ' + meta.control.cross.chrome + ', Firefox ' + meta.control.cross.firefox
      + (meta.control.cross.geckoCause ? ' · ' + meta.control.cross.geckoCause : '') + '.'
    : 'No localhost control is recorded for this run.';
  byId('jump-gap').hidden = !gaps.length;
  byId('jump-gap').textContent = (activation ? 'Inspect Firefox gaps' : 'Inspect Firefox response failures') +
    withheld(aggregate.gapPairs, publicAggregate.gapPairs);
  byId('jump-inconclusive').hidden = !targets.some(isInconclusiveWithChromeReuse);
  byId('comparison-note').textContent = 'A dash means no matched target in this view. The full crawl covered '
    + quantity(aggregate.sites, 'site') + withheldSites + '.';
  byId('scope-note').textContent = activation
    ? 'Counts are matched target pairs from the full crawl. A redirect that changes scope is grouped under its Firefox prefetch destination.'
    : 'Counts are all matched target pairs from the pre-click baseline.';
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
  addMetrics('metrics', [
    ['Sites replayed', aggregate.sites],
    [activation ? 'Chrome reuse · sites' : 'Chrome ready · sites',
      activation ? funnel.chromeUsed : aggregate.chromeReadySites, 'chrome-metric'],
    ['Firefox reuse · sites', funnel?.firefoxUsed, 'firefox-metric'],
    [activation ? 'Firefox gaps · sites' : 'Firefox response failed · sites', aggregate.gapSites, 'fail'],
  ]);
  byId('crawl-units').textContent = [
    meta.screened ? quantity(meta.screened, 'entry URL') + ' screened' : '',
    quantity(meta.paired, 'entry URL') + ' replayed',
    quantity(aggregate.matchedPairs, 'matched target pair') + publicBreakdown(aggregate.matchedPairs, publicAggregate.matchedPairs),
    quantity(meta.publicSites, 'site') + ' with public evidence' + withheldSites,
  ].filter(Boolean).join(' · ');
  byId('coverage-note').textContent = 'Each stage counts distinct entry-site hosts with www and bare hostnames combined. A site may have several entry URLs or matched target pairs.';
  addMetrics('coverage-stages', [
    ['Rules found', funnel?.rules], ['Link matched', funnel?.matched], ['Triggered', funnel?.triggered],
    ['Chrome ready', aggregate.chromeReadySites, 'chrome-metric'],
    ['Firefox completed', aggregate.firefoxCompletedSites, 'firefox-metric'],
    ['Chrome reuse', funnel?.chromeUsed, 'chrome-metric'], ['Firefox reuse', funnel?.firefoxUsed, 'firefox-metric'],
  ]);
  const rowCause = row => diagnosedPrefetchCause(row) ?? row.cause;
  const causeBugs = {
    'Opaque Response Blocking': 2099401,
    'Firefox redirect rejected by referrer policy check': 2099400,
    'Gecko prefetch limit': 2093286,
  };
  function bugLink(cause) {
    const id = causeBugs[cause];
    if (!id) return;
    const link = el('a', 'Bug ' + id);
    link.href = 'https://bugzilla.mozilla.org/show_bug.cgi?id=' + id;
    return link;
  }
  const causeLinks = {
    'Opaque Response Blocking':['Local control reproducible from the crawler','https://github.com/mozilla/speculation-prefetch-comparison#controls'],
    'Firefox redirect rejected by referrer policy check':['Gecko redirect check','https://searchfox.org/firefox-main/rev/9524b5d509db43918c44aec3edaf5b9e09fc6a04/dom/ipc/PrefetchRecordParent.cpp#575'],
  };
  for (const cause of aggregate.causes) {
    const count = cause.name === 'Opaque Response Blocking' ? quantity(cause.pairs, 'response failure')
      : quantity(cause.pairs, 'affected pair');
    const item = el('li', cause.name + ' · ' + count + ' across ' + quantity(cause.sites, 'site')
      + (activation ? ' · ' + quantity(cause.gapSites, 'gap site') + ' · ' + quantity(cause.confirmedPairs, 'reuse gap') : ''));
    const bug = bugLink(cause.name);
    if (bug) item.append(document.createElement('br'), bug);
    if (causeLinks[cause.name]) {
      const [label,url] = causeLinks[cause.name];
      const link = el('a', label);
      link.href = url;
      item.append(bug ? ' · ' : document.createElement('br'), link);
    }
    byId('cause-list').append(item);
  }
  if (!aggregate.causes.length) byId('cause-list').append(el('li', 'No diagnosed failures in this run.'));
  byId('cause-note').textContent = activation
    ? 'Firefox gaps count reuse gaps and diagnosed prefetch failures on Chrome-ready targets.'
    : 'The baseline records response failures on Chrome-ready targets.';
  byId('history-note').textContent = index.runs.some(run => run.comparison)
    ? 'Each older build is compared with the latest on repeated pairs with comparable reuse or prefetch evidence.'
    : 'A like-for-like trend needs the same measured targets on two Nightly builds.';
  for (const run of [...index.runs].sort((a,b)=>(b.firefoxId??'').localeCompare(a.firefoxId??''))) {
    const item = el('li');
    const link = el('a', run.label);
    link.href = '?run=' + encodeURIComponent(run.id) + '#coverage';
    item.append(link, el('p', 'Nightly ' + (run.firefoxId ?? run.firefox) + (run.methodology === 'activation'
      ? ' · Chrome reuse ' + quantity(run.chromeUsedSites, 'site') + ' · Firefox reuse ' + quantity(run.firefoxUsedSites, 'site')
        + ' · ' + quantity(run.gapSites, 'gap site') + ' (' + number(run.reuseGapSites) + ' not reused · '
        + number(run.prefetchOnlyGapSites) + ' prefetch failed)'
      : ' · reuse unmeasured'), 'muted'));
    if (run.comparison) {
      const {earlierGaps, latestGaps, pairs} = run.comparison;
      item.append(el('p', number(earlierGaps) + ' → ' + quantity(latestGaps, 'Firefox gap') + ' on '
        + quantity(pairs, 'repeated target pair') + ' · older → latest build'));
    }
    byId('history-list').append(item);
  }

  const svg = (tag, attributes) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    return node;
  };

  const scopeVerdicts = activation ? ['Both reused prefetch', gapLabel, diagnosedFailure, 'Expected cross-site restriction',
    'Inconclusive', 'Chrome did not use prefetch'] : ['Both observed', gapLabel, 'Firefox request unobserved',
    'Firefox sent, completion unobserved', 'Inconclusive', 'Chrome not ready'];
  for (const scope of aggregate.scope) {
    const card = el('article', null, 'scope-card');
    const count = el('p', number(scope.pairs) + ' ', 'scope-count');
    count.append(el('span', scope.pairs === 1 ? 'matched target pair' : 'matched target pairs'));
    const publicPairs = publicAggregate.scope.find(group => group.name === scope.name).pairs;
    if (publicPairs < scope.pairs) {
      count.append(el('small', number(publicPairs) + ' public' + withheld(scope.pairs, publicPairs), 'scope-public muted'));
    }
    const bar = svg('svg', {class:'bar', viewBox:'0 0 100 10', preserveAspectRatio:'none', 'aria-hidden':'true'});
    const statsList = el('ul', null, 'scope-stats');
    let left = 0;
    for (const key of scopeVerdicts) {
      if (key === diagnosedFailure && !(scope.verdicts[key] ?? 0)) continue;
      const {label, tone} = verdicts[key];
      const n = scope.verdicts[key] ?? 0;
      const size = scope.pairs ? n / scope.pairs * 100 : 0;
      bar.append(svg('rect', {class:'bar-part ' + tone, x:left, y:0, width:size, height:10}));
      left += size;
      const item = el('li', null, tone);
      item.append(el('span', label), el('strong', number(n)));
      statsList.append(item);
    }
    card.append(el('h3', scope.name), count);
    if (scope.redirects) {
      card.append(el('p', quantity(scope.pairs - scope.redirects, 'direct pair') + ' · '
        + quantity(scope.redirects, 'pair') + ' via redirect', 'muted scope-caption'));
    }
    card.append(bar, statsList);
    byId('scopes').append(card);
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
    summary.append(site, destination, el('span', scopeText(row), 'row-scope'), el('span', displayVerdict(row), 'verdict ' + verdicts[verdictOf(row)].tone));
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
        const beforeLoad = navigation?.state === 'used' && navigation.loadEventEnd === 0 ? 'Confirmed before load' : '';
        field(fields, label + ' navigation', [navigationText(browser), navigation?.deliveryType, beforeLoad, navigation?.url].filter(Boolean).join(' · '));
      }
      if (rowCause(row)) field(fields, 'Cause', rowCause(row));
      const bug = bugLink(rowCause(row));
      if (bug) field(fields, 'Bugzilla', bug);
      if (verdictOf(row) === diagnosedFailure) field(fields, 'Navigation verdict', verdicts[row.activationVerdict].label);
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
  const sites = new Map();
  for (const page of sitePages) {
    const key = siteKey(page.url);
    if (!sites.has(key)) sites.set(key, {key, label: new URL(page.url).hostname, pages: [], targets: []});
    sites.get(key).pages.push(page);
  }
  for (const target of targets) {
    sites.get(siteKey(target.site))?.targets.push(target);
  }
  for (const site of [...sites.values()].sort((a, b) => a.key.localeCompare(b.key))) {
    const option = el('option', site.label);
    option.value = site.key;
    byId('evidence-site').append(option);
  }

  function pairMetrics(rows, browser) {
    const measurements = rows.map(row => row[browser]);
    const completed = measurements.filter(result => ['ready','response'].includes(result.outcome)).length;
    const failed = rows.filter(row => ['failure','failed'].includes(row[browser].outcome) ||
      (browser === 'firefox' && rejectedRedirect(row))).length;
    const reused = activation ? measurements.filter(result => result.activation?.state === 'used').length : null;
    return [['Completed', completed], ['Failed', failed], ['Reused', reused]].map(([label, count]) =>
      [label, rows.length ? count : null]);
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

  const scopeText = row => reportScope(row) === row.scope ? row.scope : row.scope + ' → ' + reportScope(row) + ' via redirect';

  function targetComparison(target, showEntry) {
    const item = el('li', null, 'pair-target');
    const heading = el('div', null, 'pair-target-heading');
    const title = el('h4');
    title.append(urlLink(target.url));
    const scope = el('span', scopeText(target), 'muted');
    heading.append(title, scope);
    if (showEntry) heading.append(el('span', 'From ' + trim(target.site), 'muted'));
    heading.append(el('strong', displayVerdict(target), 'verdict ' + verdicts[verdictOf(target)].tone));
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
      if (browser === 'firefox') {
        if (target.geckoCause) cell.append(el('p', target.geckoCause, 'muted pair-diagnostic'));
        const redirect = measurement.redirect;
        if (redirect) {
          cell.append(el('p', (rejectedRedirect(target) ? 'Redirect rejected · ' : 'Redirect · ') +
            [redirect.reason, redirect.scope].filter(Boolean).join(' · '), 'muted pair-diagnostic'));
          if (redirect.destination) {
            const destination = el('p', null, 'pair-redirect');
            destination.append('To ', urlLink(redirect.destination));
            cell.append(destination);
          }
        } else if (reportScope(target) !== target.scope && measurement.responseUrl) {
          const destination = el('p', null, 'pair-redirect');
          destination.append('Prefetch response after redirect at ', urlLink(measurement.responseUrl));
          cell.append(destination);
        }
        const bug = bugLink(rowCause(target));
        if (bug) cell.append(bug);
      }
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
    if (!site) return;
    const scope = byId('pair-scope').value;
    const rows = site.targets.filter(target => !scope || reportScope(target) === scope)
      .sort((a, b) => verdicts[verdictOf(a)].order - verdicts[verdictOf(b)].order);
    const leading = rows.find(gapRow);
    const cause = leading && rowCause(leading);
    const source = geckoSources[cause];
    const rank = site.pages.find(page => page.rank)?.rank;
    byId('inspected-title').textContent = cause ?? site.label;
    byId('inspected-title').classList.toggle('symbol', !cause);
    byId('inspected-site').hidden = !cause;
    byId('inspected-site').textContent = site.label;
    byId('inspected-context').textContent = [
      leading && scopeText(leading),
      rank ? 'Tranco ' + number(rank) : '',
      !activation ? 'Navigation reuse unavailable in this crawl' : '',
      !rows.length ? 'No matched observations in this scope' : '',
    ].filter(Boolean).join(' · ');
    byId('inspected-source').hidden = !source;
    if (source) byId('inspected-source').href = source;
    byId('pair-browsers').replaceChildren(
      browserPanel('chrome', 'Chrome', meta.chrome, site.pages, pairMetrics(rows, 'chrome')),
      browserPanel('firefox', 'Firefox Nightly', [meta.firefox, meta.firefoxId].filter(Boolean).join(' · '),
        site.pages, pairMetrics(rows, 'firefox')),
    );
    const count = quantity(rows.length, 'target pair');
    const gapCount = rows.filter(gapRow).length;
    const gap = gapCount ? ' · ' + quantity(gapCount, activation ? 'Firefox gap' : 'Firefox response failure') : '';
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
    url.searchParams.delete('outcome');
    url.hash = hash;
    return url;
  }

  function renderBrowse() {
    const query = byId('browse-query').value.toLowerCase().trim();
    const scope = byId('browse-scope').value;
    const result = byId('browse-result').value;
    const entries = [];
    for (const site of rankedSites) {
      const rows = site.targets.filter(row => !scope || reportScope(row) === scope);
      if (scope && !rows.length) continue;
      if (query && !site.pages.some(page => page.url.toLowerCase().includes(query)) &&
          !rows.some(row => evidenceSearch.get(row).includes(query))) continue;
      if (!matchesSiteResult(rows, result)) continue;
      const row = el('li');
      const link = el('a', null, 'site-entry');
      link.href = reportUrl(site.key, 'comparison');
      link.dataset.site = site.key;
      const verdict = leadingVerdict(rows, result);
      const name = el('strong', site.label, 'site-name');
      const context = el('span', verdict?.label ?? noTarget, 'site-status ' + (verdict?.tone ?? ''));
      const count = el('span', quantity(rows.length, 'pair'), 'site-count');
      link.append(name, context, count);
      row.append(link);
      entries.push(row);
    }
    byId('browse-sites').replaceChildren(...(entries.length ? entries : [el('li', 'No matching sites.', 'empty')]));
    byId('browse-count').textContent = number(entries.length) + ' / ' + number(sites.size);
    updateBrowseSelection();
  }

  function updateBrowseSelection() {
    const globalEvidence = location.hash === '#evidence' && !new URL(location.href).searchParams.has('site');
    for (const link of byId('browse-sites').querySelectorAll('a')) {
      if (!globalEvidence && link.dataset.site === inspectedSite) link.setAttribute('aria-current', 'true');
      else link.removeAttribute('aria-current');
    }
  }

  const mobile = matchMedia('(max-width: 760px)');
  function showView() {
    const hash = location.hash.slice(1);
    const siteRequested = new URL(location.href).searchParams.has('site');
    const view = {coverage:'coverage', differences:'differences', timings:'timings', 'site-overview':'sites', method:'method'}[hash] ??
      (['comparison', 'evidence', 'sites'].includes(hash) || siteRequested ? 'inspect' : 'coverage');
    const browse = hash === 'sites';
    byId('report-content').classList.toggle('report-only', view !== 'inspect');
    document.querySelector('.run-header').hidden = view === 'timings';
    byId('run-picker').closest('label').hidden = view === 'timings';
    if (view === 'timings') showTimingReport();
    byId('report-content').classList.toggle('browse-on-mobile', browse);
    for (const section of document.querySelectorAll('[data-view]')) section.hidden = section.dataset.view !== view;
    if (hash === 'evidence' && !siteRequested) byId('comparison').hidden = true;
    updateBrowseSelection();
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
    if (hash === 'comparison') byId('inspected-title').focus({preventScroll:true});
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
    showEvidenceFromUrl();
    showView();
  });

  function matchesSiteResult(rows, result) {
    if (result === 'unavailable') return !rows.length;
    if (!result) return true;
    if (result === gapFilter) return rows.some(gapRow);
    return rows.some(result === inconclusiveReuse ? isInconclusiveWithChromeReuse : row => verdictOf(row) === 'Inconclusive');
  }

  function leadingVerdict(rows, result) {
    if (['inconclusive', inconclusiveReuse].includes(result)) return verdicts.Inconclusive;
    return rows.reduce((leading, row) => {
      const verdict = verdicts[verdictOf(row)];
      return !leading || verdict.order < leading.order ? verdict : leading;
    }, null);
  }

  function inspectLink(site, label = site.label, scope = '') {
    const link = el('a', label);
    link.href = reportUrl(site.key, 'comparison');
    link.addEventListener('click', event => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      openSite(site.key, scope, 'comparison');
    });
    return link;
  }

  const otherNavigationLabels = {
    'unobserved': 'Navigation unobserved',
    'different-url': 'Reached a different URL',
    'confirmed-no-reuse': 'Confirmed no prefetch reuse',
    'inconclusive': 'Navigation observed · comparison inconclusive',
  };

  function differenceEvidence(row, browser, other, otherLabel, reason) {
    const item = el('div', null, 'difference-evidence');
    item.append(el('p', trim(row[browser].activation.url ?? row.url) + ' · ' + scopeText(row), 'row-target'));
    const status = otherLabel + ' · ' + otherNavigationLabels[reason];
    item.append(el('p', status, 'difference-status'));
    if (reason === 'different-url') {
      const destination = row[other].activation?.url;
      item.append(el('p', destination ? trim(destination) : 'Destination withheld', 'row-target'));
    }
    if (reason === 'confirmed-no-reuse' && row[other].activation?.deliveryType === 'cache') {
      item.append(el('p', 'HTTP cache reported', 'muted'));
    }
    const cause = rowCause(row);
    if (cause && cause !== 'Navigation or entry page mismatch') {
      const detail = el('p', cause, 'muted');
      const bug = bugLink(cause);
      if (bug) detail.append(' · ', bug);
      item.append(detail);
    }
    return item;
  }

  function addDifferenceGroup(parent, title, count, total, unit, rows, emptyText) {
    const group = el('section', null, 'difference-group');
    const countText = quantity(total, unit) + (total > count
      ? ' (' + number(count) + ' public' + withheld(total, count) + ')' : '');
    group.append(el('h3', title), el('p', countText, 'muted'));
    if (count) {
      const list = el('ul', null, 'diagnostics-list');
      list.append(...rows);
      group.append(list);
    } else {
      group.append(el('p', total ? 'Site-level evidence is withheld.' : emptyText, 'muted difference-empty'));
    }
    parent.append(group);
  }

  function renderDifferences() {
    if (!activation) {
      byId('differences-method').textContent = 'This run measured prefetch responses before navigation.';
      return;
    }
    byId('differences-results').hidden = false;
    for (const [browser, name, other, otherName] of [
      ['chrome', 'Chrome', 'firefox', 'Firefox'], ['firefox', 'Firefox', 'chrome', 'Chrome'],
    ]) {
      const parent = byId(browser + '-differences');
      const matches = targets.filter(row => reuseDifference(row) === browser);
      const confirmedItems = matches.map(row => {
        const site = sites.get(siteKey(row.site));
        const item = el('li');
        item.append(inspectLink(site, trim(row.site), reportScope(row)),
          differenceEvidence(row, browser, other, otherName, otherNavigationOutcome(row, browser)));
        return item;
      });
      addDifferenceGroup(parent, 'Confirmed ' + name + '-only reuse', matches.length,
        aggregate.reuseDifferences?.[browser] ?? matches.length, 'target pair', confirmedItems, 'No confirmed pairs in this run.');

      const observed = new Map();
      for (const row of targets) {
        if (row.siteReuseObservation?.browser !== browser) continue;
        const key = siteKey(row.site);
        if (!observed.has(key)) observed.set(key, []);
        observed.get(key).push(row);
      }
      const observedItems = [...observed].map(([key, rows]) => {
        const site = sites.get(key);
        const item = el('li');
        item.append(inspectLink(site));
        for (const row of rows) {
          item.append(differenceEvidence(row, browser, other, otherName, row.siteReuseObservation.otherNavigation));
        }
        return item;
      });
      addDifferenceGroup(parent, 'Reuse observed only on ' + name, observed.size,
        aggregate.singleBrowserReuseSites?.[browser] ?? observed.size, 'site', observedItems, 'No one-sided site observations.');
    }
  }

  const timingBrowsers = {chrome:'Chrome', firefox:'Firefox Nightly'};
  const timingOutcomes = {
    chrome:{label:'Chrome faster', tone:'fail'},
    firefox:{label:'Firefox Nightly is faster', tone:'both'},
    tie:{label:'Tie', tone:'neutral'},
    unavailable:{label:'No comparable timing', tone:'neutral'},
  };
  let timingReportRequest;
  function showTimingReport() {
    if (timingReportRequest) return;
    byId('timing-status').textContent = 'Loading timing results…';
    timingReportRequest = readJson('timing-report.json?v=archive-screen-replays').then(async report => {
      const date = new Intl.DateTimeFormat('en', {dateStyle:'medium', timeZone:'America/Toronto'}).format(new Date(report.completedAt));
      const screening = report.mode === 'screen';
      byId('timing-run-meta').textContent = date + ' · ' + report.builds.chrome.version
        + ' · Firefox Nightly ' + report.builds.firefox.version + ' (' + report.builds.firefox.id + ')'
        + (screening ? ' · Linux CI screening · ' + quantity(report.rounds, 'round') : '');
      const legacy = !report.groups;
      if (legacy) {
        report.groups = {all: reuseGroups.all};
        report.hoverMs = [];
        for (const row of report.results) row.summary = {all: row.summary};
      }
      byId('timing-method').textContent = legacy ? 'Each browser ran the same link with speculation enabled and disabled in alternating order, using fresh browser contexts. '
        + 'The Chrome control disables page preloading. The Nightly control disables speculation rules. '
        + 'Page timings start at navigation start. Click metrics start when the crawler dispatches mouse release, and click to document response uses browser network events. '
        + 'LCP is the last recorded candidate within ' + report.windowMs / 1000 + ' seconds of navigation. '
        + 'Pairs require the same entry, link and final URL, HTTP 200, an observed enabled-arm prefetch, and no control-arm prefetch or prerender. '
        + 'Summary values are medians of eligible samples. Deltas are the median of individual pair differences. Gaps indicate unavailable measurements. '
        + 'These headless live-site measurements can vary between replays.'
        : 'Each browser ran the same link with speculation enabled and disabled in fresh browser contexts. '
        + 'A discarded warm-up pair precedes ' + report.rounds + ' rounds per link, which alternate the arm that runs first. '
        + 'The pointer rests on the link for the listed hover time, then presses for ' + report.pressMs + ' ms before release. '
        + 'The Chrome control disables page preloading. The Nightly control disables speculation rules. Nightly runs without Gecko logging. '
        + 'Page timings start at navigation start. Click metrics start at the trusted click event on the entry page and use the browser clock. '
        + 'LCP is the last recorded candidate within ' + report.windowMs / 1000 + ' seconds of navigation. '
        + 'Pairs require the same entry, link and final URL, HTTP 200, an observed enabled-arm prefetch, and no control-arm prefetch or prerender. '
        + 'The default view includes every comparable attempt. The reuse breakdown follows the delivery type reported by the enabled navigation. '
        + 'Summary values are medians of pairs with both milestones inside the window. Deltas are the median of individual pair differences, with a sign-test 95% interval from six pairs. '
        + 'Milestones that had not occurred by the end of the window are counted per arm beside the pair count. '
        + 'Response end values earlier than response start are excluded and kept in the raw navigation reading. '
        + 'Other gaps indicate unavailable measurements. These headless live-site measurements can vary between replays.'
        + (report.replayRecovery ? ' Fresh CI runners replayed sites with driver errors. The report keeps the replay with more comparable timing data.' : '');
      const metric = byId('timing-metric');
      const group = byId('timing-group');
      const hover = byId('timing-hover');
      const result = byId('timing-result');
      const table = byId('timing-table');
      const options = (select, entries) => select.append(...entries.map(([value, label]) => {
        const option = el('option', label);
        option.value = value;
        return option;
      }));
      options(metric, Object.entries(report.metrics));
      options(group, Object.entries(report.groups));
      options(hover, report.hoverMs.map(value => [value, number(value) + ' ms']));
      options(result, Object.entries(timingOutcomes).map(([value, {label}]) => [value, label]));
      hover.closest('label').hidden = legacy;
      if (legacy && report.metrics.responseStart) metric.value = 'responseStart';
      const casesBySite = new Map();
      for (const row of report.results) {
        const site = siteKey(row.url);
        if (!casesBySite.has(site)) casesBySite.set(site, new Map());
        const cases = casesBySite.get(site);
        const key = JSON.stringify([row.url, row.target, row.hoverMs]);
        if (!cases.has(key)) cases.set(key, {url:row.url, target:row.target, hoverMs:row.hoverMs, chrome:[], firefox:[]});
        cases.get(key)[row.engine].push(row);
      }
      const sourceRun = index.runs.find(run => run.id === (report.sourceRun ?? index.latest));
      const sourcePages = sourceRun?.id === selected.id ? sitePages : sourceRun
        ? await readJson(crawlReportPath(sourceRun.id)).then(crawl => crawl.sitePages).catch(() => [])
        : [];
      const ranks = new Map();
      for (const {url, rank} of sourcePages ?? []) {
        if (!Number.isSafeInteger(rank) || rank < 1) continue;
        const site = siteKey(url);
        if (casesBySite.has(site)) ranks.set(site, Math.min(rank, ranks.get(site) ?? Infinity));
      }
      const archiveRanks = sourceRun?.source?.startsWith('HTTP Archive');
      if (ranks.size) {
        const sortLabel = byId('timing-rank-order');
        sortLabel.textContent = archiveRanks ? 'HTTP Archive rank' : 'Popularity rank';
        sortLabel.hidden = false;
        sortLabel.parentElement.setAttribute('aria-sort', 'ascending');
      }
      const rankOf = site => ranks.get(site) ?? Infinity;
      const sortedSites = [...casesBySite].sort(([a], [b]) => rankOf(a) - rankOf(b) || a.localeCompare(b));
      const expanded = new Set();
      const renderTimings = () => {
        const key = metric.value;
        const comparisonsAvailable = !legacy || !key.startsWith('click');
        const selection = {metric:key, group:group.value, comparisonsAvailable};
        let compared = 0;
        const sections = sortedSites.flatMap(([site, entries], index) => {
          const comparisons = [...entries.values()]
            .filter(entry => !hover.value || entry.hoverMs === Number(hover.value))
            .map(entry => timingCaseSummary(entry, selection));
          if (comparisons.some(comparison => comparison.outcome !== 'unavailable')) compared++;
          const cases = comparisons.filter(comparison => !result.value || comparison.outcome === result.value);
          const rank = ranks.get(site);
          const rankLabel = rank ? (archiveRanks ? 'Top ' : 'Rank ') + number(rank) : '';
          return cases.length ? timingSiteSections(site, rankLabel, cases, index, report, selection, expanded) : [];
        });
        const explanation = comparisonsAvailable
          ? 'Prefetch-enabled medians. Expand a site for its navigation comparisons and samples.'
          : 'The original click metrics include automation input latency. Select a navigation-start metric to compare browsers.';
        byId('timing-interpretation').textContent = screening
          ? number(compared) + ' of ' + quantity(sortedSites.length, 'site') + ' have comparable timings for the selected metric and prefetch group. '
            + 'Faster labels describe the observed screening samples. ' + explanation
          : explanation;
        table.replaceChildren(table.tHead, ...sections);
        table.hidden = sections.length === 0;
        byId('timing-empty').hidden = sections.length > 0;
      };
      for (const select of [metric, group, hover, result]) select.addEventListener('change', renderTimings);
      renderTimings();
      byId('timing-status').textContent = '';
      byId('timing-download').hidden = false;
      byId('timing-results').hidden = false;
    }).catch(error => {
      console.error(error);
      byId('timing-status').textContent = 'Timing results could not be loaded.';
      timingReportRequest = null;
    });
  }

  const roundTiming = value => Math.round(value * 10) / 10;
  function timingValue(value, delta = false) {
    if (!Number.isFinite(value)) return '—';
    const rounded = roundTiming(value) || 0;
    return (delta && rounded > 0 ? '+' : '') + number(rounded);
  }

  function comparableTimingPairs(result, group) {
    return result.pairs.filter(pair => pair.status === 'Comparable' && (group === 'all' || reuseGroup(pair) === group));
  }

  function timingCaseSummary(entry, {metric, group, comparisonsAvailable}) {
    const results = Object.keys(timingBrowsers).map(engine => entry[engine].length === 1 ? entry[engine][0] : null);
    const summaries = results.map(result => result?.summary[group][metric]);
    const medians = summaries.map(summary => Number.isFinite(summary?.on) ? roundTiming(summary.on) : null);
    const comparison = {entry, medians, outcome:'unavailable'};
    if (!comparisonsAvailable || medians.includes(null) ||
        summaries.some(summary => summary.late?.on || summary.late?.off)) return comparison;
    const destinations = new Set(results.flatMap(result => comparableTimingPairs(result, group)
      .filter(pair => Number.isFinite(pair.on.metrics[metric]) && Number.isFinite(pair.off.metrics[metric]))
      .map(pair => pair.on.destinationKey ?? pair.on.url)));
    const [destination] = destinations;
    if (destinations.size !== 1 || !destination) return comparison;
    const [chrome, firefox] = medians;
    return {...comparison, outcome:chrome === firefox ? 'tie' : chrome < firefox ? 'chrome' : 'firefox'};
  }

  const timingPercent = new Intl.NumberFormat('en', {style:'percent', maximumFractionDigits:1, signDisplay:'exceptZero'});
  function timingColumns(cases) {
    const single = cases.length === 1 ? cases[0] : null;
    const [chrome, firefox] = single?.medians ?? [];
    const gap = el('td', null, 'timing-gap');
    const comparable = single && single.outcome !== 'unavailable';
    const delta = comparable ? firefox - chrome : null;
    gap.textContent = timingValue(delta, true);
    if (comparable) {
      gap.classList.add(timingOutcomes[single.outcome].tone);
      if (chrome > 0) gap.append(el('small', timingPercent.format(delta / chrome)));
    }
    const browser = el('td', null, 'timing-verdict');
    for (const [key, {label, tone}] of Object.entries(timingOutcomes)) {
      const count = cases.filter(comparison => comparison.outcome === key).length;
      if (count) browser.append(el('span', label + (single ? '' : ' · ' + quantity(count, 'case')), 'timing-outcome ' + tone));
    }
    return [el('td', timingValue(chrome), 'timing-median'), el('td', timingValue(firefox), 'timing-median'), gap, browser];
  }

  function timingDisclosure(row, label, content, initialOpen, onToggle) {
    const heading = el('th');
    heading.scope = 'row';
    const toggle = el('button', null, 'timing-toggle');
    toggle.type = 'button';
    toggle.setAttribute('aria-controls', content.id);
    const arrow = el('span', null, 'timing-chevron');
    arrow.setAttribute('aria-hidden', 'true');
    toggle.append(arrow, label);
    heading.append(toggle);
    const setOpen = open => {
      content.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      onToggle(open);
    };
    setOpen(initialOpen);
    toggle.addEventListener('click', () => setOpen(content.hidden));
    row.addEventListener('click', event => {
      if (!toggle.contains(event.target)) toggle.click();
    });
    return heading;
  }

  function timingSiteSections(site, rankLabel, cases, index, report, selection, expanded) {
    const overview = el('tbody');
    const row = el('tr', null, 'timing-site-row');
    const label = el('span', null, 'timing-label');
    label.append(el('span', site, 'timing-name'));
    if (rankLabel) label.append(' ', el('small', rankLabel, 'timing-site-rank'));
    if (cases.length > 1) label.append(' ', el('small', quantity(cases.length, 'case'), 'timing-case-count'));
    const details = el('tbody', null, 'timing-site-details');
    details.id = 'timing-site-details-' + index;
    const heading = timingDisclosure(row, label, details, expanded.has(site), open => {
      if (!open) {
        expanded.delete(site);
        return;
      }
      expanded.add(site);
      if (details.hasChildNodes()) return;
      if (cases.length === 1) {
        const evidence = timingEvidenceRow(details.id + '-evidence');
        evidence.cells[0].append(timingComparison(cases[0].entry, report, selection));
        details.append(evidence);
        return;
      }
      details.append(...cases.flatMap((comparison, position) =>
        timingCaseRows(comparison, details.id + '-' + position, report, selection)));
    });
    row.append(heading, ...timingColumns(cases));
    overview.append(row);
    return [overview, details];
  }

  function timingCaseRows(comparison, id, report, selection) {
    const {entry} = comparison;
    const row = el('tr', null, 'timing-case-row');
    const target = siteKey(entry.url) === siteKey(entry.target) ? new URL(entry.target).pathname : trim(entry.target);
    const label = el('span', null, 'timing-label');
    label.append(el('span', target, 'timing-name'));
    if (entry.hoverMs != null) label.append(' ', el('small', number(entry.hoverMs) + ' ms hover', 'muted timing-hover-label'));
    const evidence = timingEvidenceRow(id + '-evidence');
    const heading = timingDisclosure(row, label, evidence, false, open => {
      const cell = evidence.cells[0];
      if (open && !cell.hasChildNodes()) cell.append(timingComparison(entry, report, selection));
    });
    row.append(heading, ...timingColumns([comparison]));
    return [row, evidence];
  }

  function timingEvidenceRow(id) {
    const row = el('tr', null, 'timing-details');
    row.id = id;
    const cell = el('td');
    cell.colSpan = 5;
    row.append(cell);
    return row;
  }

  function timingComparison(entry, report, selection) {
    const card = el('section', null, 'timing-case');
    const title = el('h3');
    title.append(urlLink(entry.target));
    const context = el('p', null, 'muted timing-context');
    context.append('From ', urlLink(entry.url));
    if (entry.hoverMs != null) context.append(' · ' + number(entry.hoverMs) + ' ms hover');
    card.append(title, context);

    const table = el('table', null, 'timing-pair-table');
    const header = el('tr');
    const columns = [['', report.metrics[selection.metric]], ...Object.entries(timingBrowsers)];
    for (const [key, name] of columns) {
      const heading = el('th', name, key ? key + '-metric' : '');
      heading.scope = 'col';
      header.append(heading);
    }
    const head = el('thead');
    head.append(header);
    const body = el('tbody');
    for (const [field, label] of [['on', 'Enabled median (ms)'], ['off', 'Disabled median (ms)'],
      ['delta', 'Median paired delta (ms)'], ['interval', '95% interval (ms)'], ['samples', 'Samples']]) {
      const row = el('tr');
      const heading = el('th', label);
      heading.scope = 'row';
      row.append(heading);
      for (const engine of Object.keys(timingBrowsers)) {
        const cell = el('td');
        const results = entry[engine];
        if (!results.length) cell.textContent = field === 'samples' ? 'No run available' : '—';
        for (const result of results) cell.append(timingMeasurement(result, field, report, selection));
        row.append(cell);
      }
      body.append(row);
    }
    table.append(head, body);
    card.append(table);
    return card;
  }

  function timingMeasurement(result, field, report, {metric, group}) {
    const summary = result.summary[group][metric];
    const missedWindow = summary.late?.on || summary.late?.off;
    if (field !== 'samples') {
      const interval = Number.isFinite(summary.low) ? timingValue(summary.low, true) + ' to ' + timingValue(summary.high, true) : '—';
      const tone = missedWindow ? '' : summary.low > 0 ? 'fail' : summary.high < 0 ? 'both' : '';
      return el('div', field === 'interval' ? interval : timingValue(summary[field], field === 'delta'),
        field === 'delta' || field === 'interval' ? tone : '');
    }
    const samples = el('details');
    const list = el('ol', null, 'timing-samples');
    for (const pair of group === 'all' ? result.pairs : comparableTimingPairs(result, group)) {
      if (pair.status !== 'Comparable') {
        const state = [pair.on, pair.off].filter(sample => sample.status !== 'measured')
          .map(sample => sample.status.replaceAll('-', ' '));
        list.append(el('li', [pair.status, ...new Set(state)].join(' · ')));
        continue;
      }
      const on = pair.on.metrics[metric];
      const off = pair.off.metrics[metric];
      const delta = Number.isFinite(on) && Number.isFinite(off) ? on - off : null;
      const value = sample => sample.late?.includes(metric) ? '>' + number(report.windowMs) : timingValue(sample.metrics[metric]);
      list.append(el('li', 'On ' + value(pair.on) + ' ms · off ' + value(pair.off) + ' ms · Δ '
        + timingValue(delta, true) + ' ms · ' + reuseGroups[reuseGroup(pair)]));
    }
    const late = missedWindow
      ? ' · past ' + number(report.windowMs / 1000) + ' s: ' + summary.late.on + ' enabled, ' + summary.late.off + ' disabled' : '';
    samples.append(el('summary', summary.count + ' / ' + report.rounds + ' pairs' + late), list);
    return samples;
  }

  function uniqueText(values) {
    return [...new Set(values.filter(Boolean))].join(' · ') || '—';
  }

  function siteResult(row, browser) {
    const measurement = row[browser];
    const result = outcomeName(measurement);
    if (!activation || ['failure','failed'].includes(measurement.outcome)) return result;
    return measurement.activation?.state === 'used' ? 'Prefetch reused' : result + ', ' + navigationText(measurement).toLowerCase();
  }

  function siteCells(rows) {
    return [
      uniqueText(rows.map(row => siteResult(row, 'chrome'))),
      uniqueText(rows.map(row => siteResult(row, 'firefox'))),
      rows.length ? uniqueText(rows.map(displayVerdict)) : noTarget,
      uniqueText(rows.map(rowCause)),
    ];
  }

  function renderSiteRow(site, scope) {
    const row = el('tr', null, 'site-row');
    const name = el('th');
    name.scope = 'row';
    name.append(inspectLink(site, site.label, scope));
    if (site.rows.length > 1) name.append(el('small', quantity(site.rows.length, 'pair'), 'muted'));
    const cells = site.cells.map((value, index) => el('td', value, ['chrome-metric','firefox-metric',site.verdict?.tone][index]));
    row.append(name, ...cells);
    return row;
  }

  let visibleSites = [];
  function renderSites() {
    const query = byId('site-query').value.toLowerCase().trim();
    const scope = byId('site-scope').value;
    const result = byId('site-result').value;
    const sort = byId('site-sort').value;
    visibleSites = [...sites.values()]
      .filter(site => !query || site.pages.some(page => page.url.toLowerCase().includes(query)))
      .map(site => ({...site, rows: site.targets.filter(row => !scope || reportScope(row) === scope)}))
      .filter(site => (!scope || site.rows.length) && matchesSiteResult(site.rows, result))
      .map(site => ({...site, cells: siteCells(site.rows), verdict: leadingVerdict(site.rows, result)}))
      .sort((a, b) => (sort === 'verdict' ? (a.verdict?.order ?? 6) - (b.verdict?.order ?? 6) : 0) || a.key.localeCompare(b.key));
    const pairCount = visibleSites.reduce((count, site) => count + site.rows.length, 0);
    byId('site-rows').replaceChildren(...visibleSites.map(site => renderSiteRow(site, scope)));
    byId('site-count').textContent = visibleSites.length
      ? number(visibleSites.length) + ' of ' + quantity(sites.size, 'public site') + ' · ' + quantity(pairCount, 'target pair')
      : 'No sites match the selected filters.';
    byId('export-sites').disabled = !visibleSites.length;
  }
  byId('comparison-filters').addEventListener('input', renderSites);
  byId('comparison-filters').addEventListener('submit', event => event.preventDefault());
  byId('export-sites').addEventListener('click', () => {
    const header = ['Site', 'Scope filter', 'Chrome result', 'Firefox result', 'Verdict', 'Cause'];
    const scope = byId('site-scope').value || 'All scopes';
    const data = visibleSites.map(site => [site.label, scope, ...site.cells]);
    downloadCsv('speculation-prefetch-sites.csv', header, data);
  });

  for (const target of gaps.filter((row, i, all) => all.findIndex(other => siteKey(other.site) === siteKey(row.site)) === i)) {
    const site = sites.get(siteKey(target.site));
    const item = el('li');
    if (!site) continue;
    const cause = rowCause(target);
    item.append(inspectLink(site), ' · ', el('span', displayVerdict(target), 'verdict fail'), cause ? ' · ' + cause : '');
    const bug = bugLink(cause);
    if (bug) item.append(' · ', bug);
    byId('finding-sites').append(item);
  }
  byId('finding-sites').hidden = !byId('finding-sites').children.length;
  for (const tracked of report.trackedSites) {
    const matches = [...sites.values()].filter(site =>
      site.pages.some(page => tracked.hosts.includes(new URL(page.url).hostname)));
    const rows = matches.flatMap(site => site.targets);
    const card = el('article', null, 'seed');
    card.append(el('h3', tracked.name));
    for (const site of matches) {
      const verdict = leadingVerdict(site.targets);
      const line = el('p');
      line.append(inspectLink(site), ' · ', el('strong', verdict?.label ?? noTarget, verdict?.tone));
      if (!site.targets.length) {
        const stages = uniqueText(site.pages.map(page => page.coverage));
        if (stages !== '—') line.append(' · ' + stages);
      }
      card.append(line);
    }
    if (!matches.length) card.append(el('p', 'No site replay in this run', 'muted'));
    if (matches.length) {
      const crossOriginPairs = rows.filter(row => reportScope(row) === 'Same-site cross-origin').length;
      card.append(el('p', quantity(crossOriginPairs, 'same-site cross-origin pair'), 'muted'));
    }
    byId('seeds').append(card);
  }

  const sorted = [...targets].sort((a, b) => verdicts[verdictOf(a)].order - verdicts[verdictOf(b)].order || a.site.localeCompare(b.site));
  let displayed = [];
  function render() {
    const query = byId('query').value.trim().toLowerCase();
    const entrySite = byId('evidence-site').value;
    const scope = byId('scope').value;
    const outcome = byId('outcome').value;
    const matchOutcome = outcome === gapFilter ? gapRow : outcome === inconclusiveReuse ? isInconclusiveWithChromeReuse
      : row => !outcome || verdictOf(row) === outcome;
    displayed = sorted.filter(row => (!entrySite || siteKey(row.site) === entrySite) &&
      (!scope || reportScope(row) === scope) && matchOutcome(row) && (!query || evidenceSearch.get(row).includes(query)));
    byId('rows').replaceChildren(...(displayed.length ? displayed.map(evidenceRow) : [el('p', 'No matching targets.', 'empty')]));
    const count = totals => totals.scope.filter(group => !scope || group.name === scope).reduce((sum, group) =>
      sum + (outcome === gapFilter ? group.gapPairs : outcome === inconclusiveReuse ? group.inconclusiveWithChromeReusePairs
        : outcome ? group.verdicts[outcome] ?? 0 : group.pairs), 0);
    const unpublished = !entrySite && !query ? withheld(count(aggregate), count(publicAggregate)) : '';
    byId('result-count').textContent = quantity(displayed.length, 'public target pair') + unpublished;
    byId('export').disabled = displayed.length === 0;
  }
  byId('filters').addEventListener('input', render);
  byId('filters').addEventListener('submit', event => event.preventDefault());
  for (const [id, outcome] of [['jump-gap', activation ? gapFilter : gapLabel], ['jump-inconclusive', inconclusiveReuse]]) {
    const url = new URL(location.href);
    url.searchParams.delete('site');
    url.searchParams.set('outcome', outcome);
    url.hash = 'evidence';
    byId(id).href = url;
    byId(id).addEventListener('click', event => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      history.pushState(null, '', url);
      showEvidenceFromUrl();
      showView();
    });
  }

  function showEvidenceFromUrl() {
    const query = new URL(location.href).searchParams;
    if (location.hash !== '#evidence' || query.has('site')) return;
    byId('evidence-site').value = '';
    byId('query').value = '';
    byId('scope').value = '';
    const outcome = query.get('outcome');
    byId('outcome').value = [...byId('outcome').options].some(option => option.value === outcome) ? outcome : '';
    byId('filters').querySelector('details').open = Boolean(byId('outcome').value);
    render();
  }
  byId('export').addEventListener('click', () => {
    const header = ['Entry page', 'Target URL', 'Initial scope', 'Reported scope', 'Response verdict', 'Chrome state', 'Chrome HTTP', 'Chrome trigger', 'Firefox state', 'Firefox HTTP', 'Firefox trigger', 'Firefox error', 'Rule delivery', 'Matching rule', 'Gecko log', 'Chrome build', 'Firefox build', 'Run', 'Verdict', 'Chrome deliveryType', 'Firefox deliveryType', 'Cause'];
    const data = displayed.map(row => [row.site,row.url,row.scope,reportScope(row),row.verdict,row.chrome.outcome,row.chrome.http,row.actions[0],row.firefox.outcome,row.firefox.http,row.actions[1],row.firefox.detail,row.sources.join(' + '),row.matchingRule,row.geckoCause,row.chromeBuild,row.firefoxBuild,row.run,displayVerdict(row),row.chrome.activation?.deliveryType,row.firefox.activation?.deliveryType,row.cause]);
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
  showEvidenceFromUrl();
  renderSites();
  renderDifferences();
  byId('startup-overview').hidden = true;
  byId('report-content').hidden = false;
  showView();
})().catch(error => {
  console.error(error);
  const status = document.getElementById('load-status');
  status.textContent = 'The interactive crawl report could not be loaded.';
  status.hidden = false;
});
