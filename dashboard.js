(() => {
  const report = globalThis.prefetchReport;
  const byId = id => document.getElementById(id);
  const el = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const {meta, leads, inventory, sitePages, targets} = report;
  const verdicts = {
    'Firefox response failed': {tone: 'fail', order: 0},
    'Firefox request unobserved': {tone: 'gap', order: 1},
    'Firefox sent, completion unobserved': {tone: 'gap', order: 2},
    'Both observed': {tone: 'both', order: 3},
    'Inconclusive': {tone: 'other', order: 4},
    'Chrome not ready': {tone: '', order: 5},
  };
  const format = new Intl.NumberFormat('en');
  const number = count => format.format(count);
  const counts = targets.reduce((map, row) => map.set(row.verdict, (map.get(row.verdict) ?? 0) + 1), new Map());
  const failed = counts.get('Firefox response failed') ?? 0;
  const ready = targets.filter(row => row.chrome.outcome === 'ready').length;
  const runDate = new Intl.DateTimeFormat('en-CA', {dateStyle: 'long', timeZone: 'America/Toronto'}).format(new Date(meta.startedAt));
  byId('run-date').textContent = 'Live-site crawl · ' + runDate;
  for (const [name, ver] of [['Chrome', meta.chrome], ['Firefox Nightly', meta.firefox]]) {
    const badge = el('span', null, 'build');
    badge.append(el('strong', name), document.createTextNode(' ' + ver));
    byId('browser-builds').append(badge);
  }
  byId('finding').textContent = meta.finding;
  byId('finding-detail').textContent = meta.findingDetail;
  byId('control').textContent = meta.control;
  byId('jump-gap').hidden = !failed;
  const both = counts.get('Both observed') ?? 0;
  for (const [label, value, tone] of [
    ['Pages screened', meta.screened],
    ['Entry URLs replayed', meta.paired],
    ['Target pairs reviewed', targets.length],
    ['Chrome ready', ready, 'chrome-metric'],
    ['Ready in Chrome, completed in Firefox', both, 'firefox-metric'],
    ['Confirmed Firefox gaps', failed, 'fail'],
  ]) {
    const metric = el('div', null, tone);
    metric.append(el('dt', label), el('dd', number(value)));
    byId('metrics').append(metric);
  }

  const svg = (tag, attributes) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    return node;
  };

  for (const scope of ['Same-site cross-origin', 'Same origin', 'Cross-site']) {
    const items = targets.filter(row => row.scope === scope && row.chrome.outcome === 'ready');
    const stats = [
      ['both', 'Firefox response completed', row => row.verdict === 'Both observed'],
      ['fail', 'Firefox response failed', row => row.verdict === 'Firefox response failed'],
      ['gap', 'Request or completion unobserved', row => row.verdict.includes('unobserved')],
      ['other', 'Inconclusive', row => row.verdict === 'Inconclusive'],
    ];
    const card = el('article', null, 'scope-card');
    const count = el('p', number(items.length) + ' ', 'scope-count');
    count.append(el('span', 'Chrome-ready'));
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

  for (const lead of leads) {
    const card = el('article', null, 'seed');
    card.append(el('h3', lead.name), el('strong', lead.status, lead.tone), el('p', lead.detail));
    if (lead.query) {
      const link = el('a', 'View targets', 'subtle-link');
      link.href = '#evidence';
      link.addEventListener('click', () => {
        byId('evidence-site').value = '';
        byId('query').value = lead.query;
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
  function evidenceRow(row) {
    const source = new URL(row.site);
    const target = new URL(row.url);
    const item = el('details', null, 'evidence-row');
    const summary = el('summary');
    const site = el('strong', source.hostname + (source.pathname !== '/' ? source.pathname : ''), 'row-site');
    const destination = el('span', target.hostname + target.pathname + target.search, 'row-target');
    summary.append(site, destination, el('span', row.scope, 'row-scope'), el('span', row.verdict, 'verdict ' + verdicts[row.verdict].tone));
    const detail = el('div', null, 'evidence-body');
    const fields = el('dl');
    field(fields, 'Entry page', urlLink(row.site));
    if (row.chromePage && row.chromePage !== row.site) field(fields, 'Chrome loaded', urlLink(row.chromePage));
    field(fields, 'Target URL', urlLink(row.url));
    field(fields, 'Chrome', evidenceText(row.chrome, row));
    field(fields, 'Firefox Nightly', evidenceText(row.firefox, row));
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
    item.append(summary, detail);
    return item;
  }
  byId('inventory-label').textContent = 'Show ' + number(inventory.length) + ' screened entry pages';
  for (const page of inventory) {
    const row = el('tr');
    const site = el('th');
    site.scope = 'row';
    site.append(urlLink(page.url));
    row.append(site, ...[page.detection, page.http ?? '—', page.chrome ?? '—', page.firefox ?? '—'].map(value => el('td', value)));
    byId('inventory').append(row);
  }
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
    byId('pair-site').append(option.cloneNode(true));
  }

  const metricKeys = ['reviewed', 'ready', 'requests', 'complete', 'failed', 'gap', 'unresolved'];
  function countTargets(rows) {
    return rows.reduce((values, target) => {
      values.reviewed++;
      const chromeReady = target.chrome.outcome === 'ready';
      const firefoxComplete = target.firefox.outcome === 'response';
      const firefoxFailed = target.firefox.outcome === 'failed';
      const confirmedGap = target.verdict === 'Firefox response failed';
      values.ready += Number(chromeReady);
      values.requests += Number(firefoxComplete || firefoxFailed || target.firefox.outcome === 'sent');
      values.complete += Number(firefoxComplete);
      values.failed += Number(firefoxFailed);
      values.gap += Number(confirmedGap);
      values.unresolved += Number(chromeReady && !firefoxComplete && !confirmedGap);
      return values;
    }, Object.fromEntries(metricKeys.map(key => [key, 0])));
  }

  function browserPanel(browser, name, build, pages, values) {
    const panel = el('section', null, 'pair-browser ' + browser + '-metric');
    panel.append(el('h3', name), el('p', build, 'pair-build muted'));
    const metrics = el('dl', null, 'pair-metrics');
    for (const [label, value] of values) {
      const item = el('div');
      item.append(el('dt', label), el('dd', number(value)));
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
    if (target.verdict === 'Firefox response failed') {
      heading.append(el('strong', 'Confirmed Firefox gap', 'verdict fail'));
    } else if (target.verdict === 'Inconclusive') {
      heading.append(el('strong', 'Inconclusive replay', 'verdict other'));
    }
    const columns = el('div', null, 'pair-columns');
    for (const [index, browser, name] of [[0, 'chrome', 'Chrome'], [1, 'firefox', 'Firefox Nightly']]) {
      const measurement = target[browser];
      const tone = ['ready', 'response'].includes(measurement.outcome) ? 'both'
        : ['failure', 'failed'].includes(measurement.outcome) ? 'fail' : '';
      const cell = el('div', null, 'pair-target-result');
      const state = el('p', null, 'pair-outcome ' + tone);
      state.append(el('span', name + ' ', 'sr-only'), outcomeName(measurement));
      const metadata = [measurement.http ? 'HTTP ' + measurement.http : '', target.actions[index]].filter(Boolean);
      cell.append(state, el('p', metadata.join(' · '), 'muted'));
      if (measurement.detail && tone === 'fail') cell.append(el('code', measurement.detail));
      if (browser === 'firefox' && target.geckoCause) cell.append(el('p', target.geckoCause, 'muted'));
      columns.append(cell);
    }
    item.append(heading, columns);
    return item;
  }

  function renderPairs() {
    const site = sites.get(byId('pair-site').value);
    const scope = byId('pair-scope').value;
    const rows = site.targets.filter(target => !scope || target.scope === scope)
      .sort((a, b) => verdicts[a.verdict].order - verdicts[b.verdict].order);
    const values = countTargets(rows);
    const chromeFailed = rows.filter(target => target.chrome.outcome === 'failure').length;
    byId('pair-browsers').replaceChildren(
      browserPanel('chrome', 'Chrome', meta.chrome, site.pages, [
        ['Ready', values.ready], ['Failed', chromeFailed], ['No terminal result', rows.length - values.ready - chromeFailed],
      ]),
      browserPanel('firefox', 'Firefox Nightly', meta.firefox, site.pages, [
        ['Requested', values.requests], ['Completed', values.complete], ['Failed', values.failed],
      ]),
    );
    const count = number(rows.length) + (rows.length === 1 ? ' target pair' : ' target pairs');
    const gap = values.gap ? ' · ' + number(values.gap) + (values.gap === 1 ? ' confirmed Firefox gap' : ' confirmed Firefox gaps') : '';
    byId('pair-count').textContent = count + gap;
    byId('pair-targets').replaceChildren(...rows.map(target => targetComparison(target, site.pages.length > 1)));
    const empty = byId('pair-empty');
    empty.hidden = rows.length > 0;
    empty.textContent = scope ? 'No reviewed targets in this origin scope.' : 'No matched target pairs for this site.';
  }

  const firstGap = targets.find(target => target.verdict === 'Firefox response failed');
  if (firstGap) byId('pair-site').value = siteKey(firstGap.site);
  for (const id of ['pair-site', 'pair-scope']) byId(id).addEventListener('change', renderPairs);

  function metricCells(values) {
    return metricKeys.map(key => {
      const tone = values[key] ? {ready:'chrome-metric', complete:'firefox-metric', gap:'fail', unresolved:'gap'}[key] : 'zero';
      return el('td', number(values[key]), tone);
    });
  }

  function siteDetails(site, scope, total) {
    const detail = el('tr', null, 'site-detail');
    detail.id = 'site-' + site.key;
    detail.hidden = true;
    const cell = el('td');
    cell.colSpan = 8;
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
      if (page.sources.length) field(fields, 'Prefetch rules seen in Chrome', page.sources.join(' + '));
      if (page.eagerness.length) field(fields, 'Eagerness', page.eagerness.join(', '));
      entry.append(heading, fields);
      grid.append(entry);
    }
    const compareLink = el('a', 'Compare side by side', 'subtle-link');
    compareLink.href = '#comparison';
    compareLink.addEventListener('click', () => {
      byId('pair-site').value = site.key;
      byId('pair-scope').value = scope;
      renderPairs();
    });
    cell.append(grid, compareLink);
    if (total) {
      const link = el('a', 'View ' + number(total) + ' target ' + (total === 1 ? 'pair' : 'pairs'), 'subtle-link');
      link.href = '#evidence';
      link.addEventListener('click', () => {
        byId('evidence-site').value = site.key;
        byId('query').value = '';
        byId('scope').value = scope;
        byId('outcome').value = '';
        render();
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
    const header = ['Site', 'Origin scope', 'Targets reviewed', 'Chrome ready', 'Firefox requests', 'Firefox completed', 'Firefox failed', 'Confirmed gaps', 'Unresolved'];
    const scope = byId('site-scope').value || 'All scopes';
    const data = visibleSites.map(site => [site.label, scope, ...metricKeys.map(key => site.values[key])]);
    downloadCsv('speculation-prefetch-sites.csv', header, data);
  });

  const sorted = [...targets].sort((a, b) => verdicts[a.verdict].order - verdicts[b.verdict].order || a.site.localeCompare(b.site));
  let displayed = [];
  function render() {
    const query = byId('query').value.trim().toLowerCase();
    const entrySite = byId('evidence-site').value;
    const scope = byId('scope').value;
    const outcome = byId('outcome').value;
    displayed = sorted.filter(row => (!entrySite || siteKey(row.site) === entrySite) && (!scope || row.scope === scope) && (!outcome || row.verdict === outcome) &&
      (!query || [row.site, row.url].some(value => value.toLowerCase().includes(query))));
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
    byId('outcome').value = 'Firefox response failed';
    render();
  });
  byId('export').addEventListener('click', () => {
    const header = ['Entry page', 'Target URL', 'Scope', 'Outcome', 'Chrome state', 'Chrome HTTP', 'Chrome trigger', 'Firefox state', 'Firefox HTTP', 'Firefox trigger', 'Firefox error', 'Rule delivery', 'Matching rule', 'Gecko log', 'Chrome build', 'Firefox build', 'Run'];
    const data = displayed.map(row => [row.site,row.url,row.scope,row.verdict,row.chrome.outcome,row.chrome.http,row.actions[0],row.firefox.outcome,row.firefox.http,row.actions[1],row.firefox.detail,row.sources.join(' + '),row.matchingRule,row.geckoCause,row.chromeBuild,row.firefoxBuild,row.run]);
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
  renderPairs();
  renderSites();
  render();
})();
