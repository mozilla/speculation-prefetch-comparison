import {reuseGroup} from './crawler/timing-report.mjs?v=prefetch-effects';
import {effectGap, enabledTimingGap, roundedTiming, timingOutcome, timingOutcomes} from './timing-comparison.mjs?v=faster-browser';

const runs = {
  'mac-retest': {download:'timings/mac-retest/report.json'},
  'linux-ci': {download:'timing-report.json'},
};
const browserNames = {chrome:'Chrome',firefox:'Firefox Nightly'};
const browserResult = gap => gap === null ? {label:'No comparable timing',tone:'neutral'}
  : gap === 0 ? {label:'Tie',tone:'neutral'}
  : gap > 0 ? {label:'Chrome faster',tone:'fail'} : {label:'Firefox Nightly is faster',tone:'both'};
const pageSize = 50;
const date = new Intl.DateTimeFormat('en',{dateStyle:'medium',timeZone:'America/Toronto'});
const percent = new Intl.NumberFormat('en',{style:'percent',maximumFractionDigits:1,signDisplay:'exceptZero'});
const proportion = new Intl.NumberFormat('en',{style:'percent',maximumFractionDigits:1});
const version = 'prefetch-effects';
const resultChoices = mode => {
  const keys = mode === 'screen' ? ['screening','inconclusive','unavailable'] :
    ['slower','faster','unclear','inconclusive','unavailable','interrupted'];
  const options = mode === 'screen' ? [] : [['change','Slower or faster']];
  return [['','All results'],...options,...keys.map(key=>[key,timingOutcomes[key].label])];
};
const selected = (value, options, fallback) => options.includes(value) ? value : fallback;

export function createTimingView({el, number, quantity, readJson, urlLink, downloadCsv}) {
  const byId = id => document.getElementById('timing-' + id);
  const runLinks = [...document.querySelectorAll('[data-timing-run]')];
  const status = byId('status');
  const results = byId('results');
  const table = byId('table');
  const cache = new Map();
  const expanded = new Set();
  let requestKey, generation = 0, activeRun, page = 1, exportData;

  function get(path) {
    if (!cache.has(path)) {
      cache.set(path,readJson(path + '?v=' + version).catch(error=>{
        cache.delete(path);
        throw error;
      }));
    }
    return cache.get(path);
  }

  function change(values, push = false) {
    const url = new URL(location.href);
    for (const [key,value] of Object.entries(values)) {
      if (value) url.searchParams.set('timing-' + key,value);
      else url.searchParams.delete('timing-' + key);
    }
    url.hash = 'timings';
    history[push ? 'pushState' : 'replaceState'](null,'',url);
    show();
  }
  for (const link of runLinks) link.addEventListener('click',event=>{
    if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    change({run:link.dataset.timingRun,browser:'',result:'',hover:'',page:''},true);
  });
  byId('query').addEventListener('input',event=>change({query:event.target.value,page:''}));
  for (const key of ['metric','browser','group','result','hover']) {
    byId(key).addEventListener('change',event=>change({[key]:event.target.value,page:''}));
  }
  byId('prev').addEventListener('click',()=>change({page:page-1 || ''}));
  byId('next').addEventListener('click',()=>change({page:page+1}));
  byId('csv').addEventListener('click',()=>{
    if (exportData) downloadCsv(...exportData);
  });

  async function show() {
    const params = new URL(location.href).searchParams;
    const key = [...params].filter(([name])=>name.startsWith('timing-')).map(entry=>entry.join('=')).join('\0');
    if (key === requestKey) return;
    requestKey = key;
    const request = ++generation;
    const value = name => params.get('timing-' + name) ?? '';
    const run = selected(value('run'),Object.keys(runs),'mac-retest');
    const root = 'timings/' + run;
    const switching = activeRun !== run;
    if (switching) expanded.clear();
    for (const link of runLinks) {
      if (link.dataset.timingRun === run) link.setAttribute('aria-current','page');
      else link.removeAttribute('aria-current');
    }
    if (switching) {
      results.hidden = true;
      byId('download').hidden = true;
      status.textContent = 'Loading timing results…';
    }
    try {
      const manifest = await get(root + '/manifest.json');
      if (request !== generation) return;
      const metric = selected(value('metric'),Object.keys(manifest.metrics),'clickToResponseStart');
      const metricPath = root + '/metrics/' + metric + '.json';
      if (!cache.has(metricPath)) status.textContent = 'Loading timing results…';
      const data = await get(metricPath);
      if (request !== generation) return;
      activeRun = run;
      const filters = {metric,query:value('query'),browser:selected(value('browser'),manifest.browsers,''),
        group:selected(value('group'),Object.keys(manifest.groups),'all'),
        result:selected(value('result'),resultChoices(manifest.mode).map(item=>item[0]),''),
        hover:selected(value('hover'),manifest.hoverMs.map(String),''),page:Number(value('page'))};
      render(manifest,data,filters,root);
      byId('download').href = runs[run].download;
      byId('download').hidden = false;
      results.hidden = false;
      status.textContent = '';
    } catch (error) {
      if (request !== generation) return;
      console.error(error);
      requestKey = undefined;
      results.hidden = true;
      byId('download').hidden = true;
      const retry = el('button','Retry');
      retry.type = 'button';
      retry.addEventListener('click',show,{once:true});
      status.replaceChildren('Timing results could not be loaded. ',retry);
    }
  }

  function select(id, choices, value) {
    const input = byId(id);
    const signature = JSON.stringify(choices);
    if (input.dataset.choices !== signature) {
      input.dataset.choices = signature;
      input.replaceChildren(...choices.map(([key,label])=>{
        const option = el('option',label);
        option.value = key;
        return option;
      }));
    }
    input.value = value;
  }

  function formatTiming(value, signed = false) {
    if (!Number.isFinite(value)) return '—';
    const rounded = roundedTiming(value);
    return (signed && rounded > 0 ? '+' : '') + number(rounded);
  }
  const interval = value => Number.isFinite(value?.low)
    ? formatTiming(value.low,true) + ' to ' + formatTiming(value.high,true) : '—';
  const lateCount = value => (value?.late.on ?? 0) + (value?.late.off ?? 0);
  const matches = (filter,outcome) => !filter || filter === outcome || filter === 'change' && ['slower','faster'].includes(outcome);

  function render(manifest,data,filters,root) {
    const {metric,group,browser,query,result,hover} = filters;
    const browserColumn = manifest.browsers.length > 1;
    const browsers = browser ? [browser] : manifest.browsers;
    const showBrowserResult = browsers.length > 1;
    select('metric',Object.entries(manifest.metrics),metric);
    select('group',Object.entries(manifest.groups),group);
    select('result',resultChoices(manifest.mode),result);
    select('browser',[['','Both browsers'],...manifest.browsers.map(name=>[name,browserNames[name]])],browser);
    select('hover',[['','All hover times'],...manifest.hoverMs.map(value=>[value,number(value)+' ms'])],hover);
    byId('browser-filter').hidden = !browserColumn;
    byId('hover-filter').hidden = manifest.hoverMs.length < 2;
    if (byId('query').value !== query) byId('query').value = query;

    const bySite = new Map();
    const overviewRows = [];
    const queryText = query.trim().toLowerCase();
    for (const [id,entry] of manifest.cases.entries()) {
      if (hover && String(entry.hoverMs) !== hover || queryText && !entry.site.toLowerCase().includes(queryText)) continue;
      const measurementsByBrowser = data.rows[id];
      const enabledGap = showBrowserResult
        ? enabledTimingGap(measurementsByBrowser.chrome?.groups[group],measurementsByBrowser.firefox?.groups[group]) : null;
      for (const engine of browsers) {
        const measurements = measurementsByBrowser[engine];
        if (!measurements) continue;
        const comparison = measurements.groups[group];
        const control = measurements.control;
        const outcome = timingOutcome(comparison,{mode:manifest.mode,threshold:manifest.threshold,interrupted:entry.interrupted});
        const row = {id,entry,engine,comparison,control,outcome,enabledGap};
        overviewRows.push(row);
        if (!matches(result,outcome)) continue;
        if (!bySite.has(entry.site)) bySite.set(entry.site,[]);
        bySite.get(entry.site).push(row);
      }
    }
    const sites = [...bySite.values()];
    const pages = Math.max(1,Math.ceil(sites.length / pageSize));
    page = Number.isSafeInteger(filters.page) ? Math.min(pages,Math.max(1,filters.page)) : 1;
    const first = pageSize * (page - 1);
    const visible = sites.slice(first,first+pageSize);
    const headings = ['Site / navigation',...(browserColumn ? ['Browser'] : []),'Prefetch off (ms)','Prefetch on (ms)',
      'Paired Δ (ms)','95% CI (ms)','Pairs','Result',...(showBrowserResult ? ['Faster browser'] : []),
      ...(manifest.control ? ['A/A Δ (ms)'] : [])];
    const head = el('tr');
    for (const label of headings) {
      const cell = el('th',label,label.endsWith('(ms)') || label === 'Pairs' ? 'timing-number-heading' : '');
      cell.scope = 'col';
      if (label === 'Faster browser') cell.append(el('small','Prefetch on · observed'));
      head.append(cell);
    }
    head.cells[0].setAttribute('aria-sort','ascending');
    head.cells[0].append(el('small',manifest.rankSource + ' rank'));
    table.tHead.replaceChildren(head);
    table.replaceChildren(table.tHead,...visible.flatMap(rows=>siteRows(rows,manifest,filters,root,{browserColumn,showBrowserResult,columns:headings.length})));
    table.parentElement.hidden = sites.length === 0;
    byId('empty').hidden = sites.length > 0;
    byId('pages').hidden = pages === 1;
    byId('prev').disabled = page === 1;
    byId('next').disabled = page === pages;
    byId('page-label').textContent = 'Page ' + number(page) + ' of ' + number(pages);
    byId('interpretation').textContent = sites.length
      ? 'Showing ' + number(first+1) + '–' + number(first+visible.length) + ' of ' + quantity(sites.length,'site')
      : '0 matching sites';
    byId('csv').disabled = !sites.length;
    exportData = exportRows(manifest,filters,sites.flat());
    renderSummary(manifest,data,filters,browsers,overviewRows);
  }

  function renderSummary(manifest,data,{group},browsers,rows) {
    byId('run-meta').textContent = [date.format(new Date(manifest.completedAt)),manifest.environment,
      quantity(manifest.rounds,'paired round'),...manifest.hoverMs.map(value=>number(value)+' ms hover')].join(' · ');
    const cards = browsers.map(browser=>{
      const entries = rows.filter(row=>row.engine === browser);
      const count = predicate=>new Set(entries.filter(predicate).map(row=>row.entry.site)).size;
      const usable = count(row=>!row.entry.interrupted && row.comparison?.count);
      const slower = count(row=>row.outcome === 'slower');
      const faster = count(row=>row.outcome === 'faster');
      const card = el('div',null,'timing-summary-item');
      card.append(el('strong',browserNames[browser],browser+'-metric'),
        el('span',number(usable) + ' of ' + quantity(count(()=>true),'site') + ' have usable pairs'));
      if (manifest.mode !== 'screen') card.append(el('span',quantity(slower,'site')+' slower','fail'),el('span',number(faster)+' faster','both'));
      return card;
    });
    if (manifest.control) {
      const controlRows = rows.filter(row=>!row.entry.interrupted);
      const flagged = new Set(controlRows.filter(row=>timingOutcome(row.control,manifest)==='slower').map(row=>row.entry.site)).size;
      const card = el('div',null,'timing-summary-item');
      card.append(el('strong','A/A control'),el('span',quantity(flagged,'site')+' met the slowdown rule'),
        el('span',group === 'all' ? 'Prefetch off in both arms' : 'Control uses all eligible pairs','muted'));
      cards.push(card);
    }
    byId('summary').replaceChildren(...cards);
    if (manifest.mode === 'screen') byId('run-meta').append(' · Intervals and A/A unavailable');
    const metadata = Object.entries(manifest.builds).map(([engine,build])=>[
      browserNames[engine],[build.version,build.id].filter(Boolean).join(' · '),
    ]);
    metadata.push(['Trials incomplete',number(manifest.incomplete) + ' of ' + number(manifest.trials) + ' · ' + proportion.format(manifest.incomplete/manifest.trials)],
      ['Per-navigation window',number(manifest.windowMs/1000)+' s']);
    if (manifest.replayRecovery) metadata.push(['CI recovery',quantity(manifest.replayRecovery.retried,'site')+' retried · '+number(manifest.replayRecovery.replaced)+' replaced']);
    if (manifest.control && data.noise) {
      metadata.push(['A/A variation across the retest',`${formatTiming(data.noise.p95)} ms at the 95th percentile of absolute paired deltas`],
        ['Two-round A/A screen',number(data.noise.flagged)+' of '+quantity(data.noise.blocks,'block')+' had both deltas above '+number(manifest.threshold)+' ms']);
    }
    const interrupted = [...new Set(manifest.cases.filter(entry=>entry.interrupted).map(entry=>entry.site))];
    if (interrupted.length) metadata.push(['Interrupted by macOS sleep',interrupted.join(', ') + ' · Samples retained for inspection']);
    const dl = byId('metadata');
    dl.replaceChildren(...metadata.map(([label,value])=>{
      const field = el('div');
      field.append(el('dt',label),el('dd',value));
      return field;
    }));
    byId('method').textContent = 'Each pair replays the same link in fresh browser contexts with the arm order alternating. One warm-up pair is discarded. '
      + 'Off and on are medians of the usable pairs. Paired Δ is the median of each on − off difference. The percentage uses the off median as its baseline. '
      + 'Slower and Faster require an effect larger than ' + number(manifest.threshold) + ' ms and a sign-test 95% interval entirely on the corresponding side of zero. '
      + 'Intervals require six pairs. Missed deadlines and mixed destinations are inconclusive. '
      + (manifest.control ? 'The A/A delta is off B − off A. The control keeps all eligible pairs across prefetch filters. Interrupted sites are excluded from summary counts and distributions.'
        : 'The Linux CI screen has two paired rounds per browser. The faster-browser label compares the displayed prefetch-on medians for a shared destination and is an observed screening result. A/A was not measured. Fresh CI runners retried driver failures and retained the replay with more comparable measurements.');
    renderDistribution(manifest,browsers,rows);
  }

  function renderDistribution(manifest,browsers,rows) {
    const {threshold} = manifest;
    const bins = [['Below −'+number(threshold),v=>v < -threshold],['−'+number(threshold)+' to <0',v=>v >= -threshold && v < 0],
      ['0 to +'+number(threshold),v=>v >= 0 && v <= threshold],['Above +'+number(threshold),v=>v > threshold]];
    const chart = el('div',null,'timing-distribution');
    const table = el('table');
    const head = el('tr');
    head.append(...['Median paired delta (ms)',...bins.map(([label])=>label)].map(label=>{
      const cell = el('th',label);
      cell.scope = 'col';
      return cell;
    }));
    const thead = el('thead');
    thead.append(head);
    const tbody = el('tbody');
    const series = browsers.map(engine=>[browserNames[engine],rows.filter(row=>row.engine===engine),row=>row.comparison,engine]);
    if (manifest.control) series.push(['A/A control',rows,row=>row.control,'control']);
    for (const [name,seriesRows,summary,engine] of series) {
      const values = seriesRows.filter(row=>!row.entry.interrupted).map(summary).filter(value=>value?.count).map(value=>value.delta);
      const tr = el('tr');
      const label = el('th',name,engine+'-metric');
      label.scope = 'row';
      label.append(el('small',quantity(values.length,'comparison')));
      tr.append(label);
      for (const [,includes] of bins) {
        const count = values.filter(includes).length;
        const cell = el('td');
        const meter = el('meter',null,engine+'-metric');
        meter.max = values.length || 1;
        meter.value = count;
        meter.setAttribute('aria-hidden','true');
        cell.append(el('span',number(count)),meter);
        tr.append(cell);
      }
      tbody.append(tr);
    }
    table.append(thead,tbody);
    chart.append(table);
    byId('distribution').replaceChildren(chart);
  }

  function siteRows(rows, manifest, filters, root, {browserColumn, showBrowserResult, columns}) {
    const body = el('tbody',null,'timing-site-group');
    const evidence = el('tbody',null,'timing-site-details');
    const evidenceRow = el('tr');
    const cell = el('td');
    const {site,rank} = rows[0].entry;
    evidence.id = 'timing-detail-' + rows[0].id;
    evidence.hidden = !expanded.has(site);
    cell.colSpan = columns;
    evidenceRow.append(cell);
    evidence.append(evidenceRow);
    const cases = Map.groupBy(rows,row=>row.id);
    const button = el('button',null,'timing-toggle');
    button.type = 'button';
    button.setAttribute('aria-controls',evidence.id);
    button.setAttribute('aria-expanded',String(!evidence.hidden));
    const arrow = el('span',null,'timing-chevron');
    arrow.setAttribute('aria-hidden','true');
    const name = el('span',site,'timing-name');
    if (rank) name.append(el('small','Top '+number(rank),'timing-site-rank'));
    if (cases.size > 1) name.append(el('small',quantity(cases.size,'navigation'),'timing-site-rank'));
    button.append(arrow,name);
    const siteCell = el('th');
    siteCell.scope = 'rowgroup';
    siteCell.rowSpan = rows.length;
    siteCell.append(button);
    const load = async () => {
      cell.textContent = 'Loading pair samples…';
      try {
        const slices = await Promise.all([...cases.keys()].map(id=>get(root+'/samples/'+Math.floor(id/manifest.samplesPerFile)+'.json')));
        if (!cell.isConnected) return;
        cell.replaceChildren(...[...cases].map(([id,comparisons],index)=>evidenceCard(comparisons,
          slices[index][id%manifest.samplesPerFile],manifest,filters)));
      } catch (error) {
        console.error(error);
        const retry = el('button','Retry');
        retry.type = 'button';
        retry.addEventListener('click',load,{once:true});
        cell.replaceChildren('Pair samples could not be loaded. ',retry);
      }
    };
    button.addEventListener('click',()=>{
      evidence.hidden = !evidence.hidden;
      button.setAttribute('aria-expanded',String(!evidence.hidden));
      if (evidence.hidden) expanded.delete(site);
      else {
        expanded.add(site);
        if (!cell.hasChildNodes()) load();
      }
    });
    for (const [index,row] of rows.entries()) {
      const {id,entry,comparison,control,outcome,engine,enabledGap} = row;
      const tr = el('tr',null,'timing-site-row');
      const verdict = timingOutcomes[outcome];
      if (!index) tr.append(siteCell);
      if (browserColumn) {
        const browser = el('td',browserNames[engine],engine+'-metric timing-browser');
        if (cases.size > 1) browser.append(el('small',new URL(entry.target).pathname));
        tr.append(browser);
      }
      const delta = el('td',formatTiming(comparison?.delta,true),'timing-number timing-delta '+verdict.tone);
      if (comparison?.off > 0) delta.append(el('small',percent.format(comparison.delta/comparison.off)));
      const samples = el('td',number(comparison?.count ?? 0)+' / '+number(manifest.rounds),'timing-number');
      if (lateCount(comparison)) samples.append(el('small',quantity(lateCount(comparison),'late reading')));
      tr.append(el('td',formatTiming(comparison?.off),'timing-number'),el('td',formatTiming(comparison?.on),'timing-number'),
        delta,el('td',interval(comparison),'timing-number'),samples,el('td',verdict.label,verdict.tone+' timing-verdict'));
      if (showBrowserResult && cases.get(id)[0] === row) {
        const faster = browserResult(enabledGap);
        const winner = el('td',faster.label,faster.tone+' timing-verdict');
        winner.rowSpan = cases.get(id).length;
        if (enabledGap) winner.append(el('small','by '+formatTiming(Math.abs(enabledGap))+' ms'));
        tr.append(winner);
      }
      if (manifest.control) {
        const aa = el('td',formatTiming(control?.delta,true),'timing-number timing-control');
        if (control?.count) aa.append(el('small',interval(control) === '—' ? '95% CI unavailable' : '95% CI '+interval(control)));
        tr.append(aa);
      }
      tr.addEventListener('click',event=>{ if (!button.contains(event.target)) button.click(); });
      body.append(tr);
    }
    if (!evidence.hidden) queueMicrotask(load);
    return [body,evidence];
  }

  function evidenceCard(rows, samples, manifest, {metric,group}) {
    const {entry} = rows[0];
    const card = el('section',null,'timing-case');
    const title = el('h3');
    title.append(urlLink(entry.target));
    const context = el('p',null,'muted timing-context');
    context.append('From ',urlLink(entry.url),' · '+number(entry.hoverMs)+' ms hover');
    if (entry.inspect) {
      const inspect = el('a','Open crawl Inspect');
      inspect.href = '?' + new URLSearchParams({run:manifest.sourceRun,site:entry.site}) + '#comparison';
      context.append(' · ',inspect);
    }
    card.append(title,context);
    if (entry.interrupted) card.append(el('p','macOS sleep interrupted this site. Samples are retained for inspection.','gap timing-verdict'));
    const gap = effectGap(rows.find(row=>row.engine==='chrome')?.comparison,rows.find(row=>row.engine==='firefox')?.comparison);
    if (Number.isFinite(gap)) card.append(el('p','Observed difference between prefetch effects · Nightly − Chrome '+formatTiming(gap,true)+' ms','muted timing-context'));
    const panels = el('div',null,'timing-evidence-panels');
    for (const row of rows) {
      const data = samples[row.engine];
      const pairs = group === 'all' ? data.pairs : data.pairs.filter(pair=>pair.status==='Comparable'&&reuseGroup(pair)===group);
      panels.append(samplePanel(manifest.control ? 'Prefetch on/off' : browserNames[row.engine],pairs,row.comparison,manifest,metric,false,row.engine));
      if (manifest.control) panels.append(samplePanel('A/A control · both off',data.controlPairs,row.control,manifest,metric,true,'control'));
    }
    card.append(panels);
    return card;
  }

  function samplePanel(title,pairs,summary,manifest,metric,aa,engine) {
    const section = el('section',null,'timing-sample-panel');
    section.append(el('h4',title,engine+'-metric'));
    const maximum = Math.max(1,...pairs.flatMap(({on,off})=>[on.metrics?.[metric],off.metrics?.[metric]]).filter(Number.isFinite));
    section.append(el('p',number(summary?.count ?? 0)+' / '+quantity(manifest.rounds,'scheduled pair')+
      ' · median paired Δ '+formatTiming(summary?.delta,true)+' ms · 95% CI '+interval(summary),'muted'));
    if (aa && summary?.count) section.append(el('p','Off A '+formatTiming(summary.off)+' ms · Off B '+formatTiming(summary.on)+' ms','muted'));
    const table = el('table',null,'timing-sample-table');
    table.setAttribute('aria-label',title+' pairs');
    const head = el('thead');
    const heading = el('tr');
    for (const label of ['Pair',aa ? 'Off A (ms)' : 'Off (ms)',aa ? 'Off B (ms)' : 'On (ms)','Δ (ms)','Observation']) {
      const th = el('th',label);
      th.scope = 'col';
      heading.append(th);
    }
    head.append(heading);
    const body = el('tbody');
    for (const [index,pair] of pairs.entries()) {
      const tr = el('tr');
      const first = el('th',number(pair.round ?? index+1));
      first.scope = 'row';
      tr.append(first);
      for (const sample of [pair.off,pair.on]) {
        const value = sample.metrics?.[metric];
        const compact = el('td',sample.late?.includes(metric) ? '>'+number(manifest.windowMs) : formatTiming(value),'timing-number');
        if (Number.isFinite(value)) {
          const meter = el('meter',null,engine+'-metric');
          meter.max = maximum;
          meter.value = value;
          meter.setAttribute('aria-hidden','true');
          compact.append(meter);
        }
        tr.append(compact);
      }
      const on = pair.on.metrics?.[metric], off = pair.off.metrics?.[metric];
      const usable = pair.status === 'Comparable' && Number.isFinite(on) && Number.isFinite(off);
      const states = [...new Set([pair.on,pair.off].filter(value=>value.status!=='measured').map(value=>value.status.replaceAll('-',' ')))];
      const observation = pair.status !== 'Comparable' ? [pair.status,...states].join(' · ')
        : aa ? 'Prefetch off in both arms' : manifest.groups[reuseGroup(pair)];
      tr.append(el('td',usable ? formatTiming(on-off,true) : '—','timing-number'),el('td',observation));
      body.append(tr);
    }
    table.append(head,body);
    section.append(table);
    return section;
  }

  function exportRows(manifest,{metric,group,browser},rows) {
    const header = ['Site','Target','Browser','Rank','Hover ms','Metric','Prefetch filter','Off median ms','On median ms',
      'Paired delta ms','95% CI lower ms','95% CI upper ms','Usable pairs','Scheduled pairs','Result'];
    const showBrowserResult = manifest.browsers.length > 1 && !browser;
    if (showBrowserResult) header.push('Observed faster browser with prefetch on','Enabled median gap ms (Nightly minus Chrome)');
    if (manifest.control) header.push('A/A off A median ms','A/A off B median ms','A/A delta ms','A/A lower 95% ms','A/A upper 95% ms','A/A pairs');
    const values = rows.map(({entry,engine,comparison,control,outcome,enabledGap})=>{
      const row = [entry.site,entry.target,browserNames[engine],entry.rank,entry.hoverMs,manifest.metrics[metric],manifest.groups[group],
        comparison?.off,comparison?.on,comparison?.delta,comparison?.low,comparison?.high,comparison?.count ?? 0,manifest.rounds,timingOutcomes[outcome].label];
      if (showBrowserResult) row.push(browserResult(enabledGap).label,enabledGap);
      if (manifest.control) row.push(control?.off,control?.on,control?.delta,control?.low,control?.high,control?.count ?? 0);
      return row;
    });
    return ['prefetch-'+manifest.id+'-'+metric+'.csv',header,values];
  }

  return show;
}
