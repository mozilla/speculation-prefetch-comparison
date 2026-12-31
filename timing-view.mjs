import {reuseGroup} from './crawler/timing-report.mjs?v=prefetch-effects';
import {effectGap, enabledTimingGap, roundedTiming, timingOutcome, timingOutcomes} from './timing-comparison.mjs?v=faster-browser';

const runs = {
  'mac-retest': {label:'Mac retest',download:'timings/mac-retest/report.json'},
  'linux-ci': {label:'Linux CI screen',download:'timing-report.json'},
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
const resultChoices = [['','All results'],['change','Slower or faster'],
  ...Object.entries(timingOutcomes).map(([key,outcome])=>[key,outcome.label])];
const selected = (value, options, fallback) => options.includes(value) ? value : fallback;

export function createTimingView({el, explain, number, quantity, readJson, urlLink, downloadCsv}) {
  const byId = id => document.getElementById('timing-' + id);
  const status = byId('status');
  const results = byId('results');
  const table = byId('table');
  const cache = new Map();
  const expanded = new Set();
  let requestKey, generation = 0, page = 1, exportData;

  function get(path) {
    if (!cache.has(path)) {
      cache.set(path,readJson(path + '?v=' + version).catch(error=>{
        cache.delete(path);
        throw error;
      }));
    }
    return cache.get(path);
  }

  function change(values) {
    const url = new URL(location.href);
    url.searchParams.delete('timing-run');
    for (const [key,value] of Object.entries(values)) {
      if (value) url.searchParams.set('timing-' + key,value);
      else url.searchParams.delete('timing-' + key);
    }
    url.hash = 'timings';
    history.replaceState(null,'',url);
    show();
  }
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
    const key = [...params].filter(([name])=>name.startsWith('timing-') && name !== 'timing-run')
      .map(entry=>entry.join('=')).join('\0');
    if (key === requestKey) return;
    requestKey = key;
    const request = ++generation;
    const value = name => params.get('timing-' + name) ?? '';
    if (results.hidden) status.textContent = 'Loading timing results…';
    try {
      const studies = await Promise.all(Object.entries(runs).map(async ([id,run])=>{
        const root = 'timings/' + id;
        return {...run,root,manifest:await get(root + '/manifest.json')};
      }));
      if (request !== generation) return;
      const {metrics,groups} = studies[0].manifest;
      const browsers = [...new Set(studies.flatMap(study=>study.manifest.browsers))].sort();
      const hoverTimes = [...new Set(studies.flatMap(study=>study.manifest.hoverMs))].sort((a,b)=>a-b);
      const metric = selected(value('metric'),Object.keys(metrics),'clickToResponseStart');
      const paths = studies.map(study=>study.root + '/metrics/' + metric + '.json');
      if (paths.some(path=>!cache.has(path))) status.textContent = 'Loading timing results…';
      await Promise.all(studies.map(async (study,index)=>{ study.data = await get(paths[index]); }));
      if (request !== generation) return;
      const filters = {metric,query:value('query'),browser:selected(value('browser'),browsers,''),
        group:selected(value('group'),Object.keys(groups),'all'),
        result:selected(value('result'),resultChoices.map(item=>item[0]),''),
        hover:selected(value('hover'),hoverTimes.map(String),''),page:Number(value('page'))};
      render(studies,filters,{metrics,groups,browsers,hoverTimes});
      results.hidden = false;
      status.textContent = '';
    } catch (error) {
      if (request !== generation) return;
      console.error(error);
      requestKey = undefined;
      results.hidden = true;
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

  function render(studies,filters,{metrics,groups,browsers,hoverTimes}) {
    const {metric,group,browser,query,result,hover} = filters;
    const showBrowserResult = !browser && browsers.length > 1;
    select('metric',Object.entries(metrics),metric);
    select('group',Object.entries(groups),group);
    select('result',resultChoices,result);
    select('browser',[['','Both browsers'],...browsers.map(name=>[name,browserNames[name]])],browser);
    select('hover',[['','All hover times'],...hoverTimes.map(value=>[String(value),number(value)+' ms'])],hover);
    byId('browser-filter').hidden = browsers.length < 2;
    byId('hover-filter').hidden = hoverTimes.length < 2;
    if (byId('query').value !== query) byId('query').value = query;

    const bySite = new Map();
    const queryText = query.trim().toLowerCase();
    for (const study of studies) {
      const {manifest,data} = study;
      study.browsers = manifest.browsers.filter(engine=>!browser || engine === browser);
      study.rows = [];
      for (const [id,entry] of manifest.cases.entries()) {
        if (hover && String(entry.hoverMs) !== hover || !entry.site.toLowerCase().includes(queryText)) continue;
        const measurementsByBrowser = data.rows[id];
        const enabledGap = showBrowserResult && study.browsers.length > 1
          ? enabledTimingGap(measurementsByBrowser.chrome?.groups[group],measurementsByBrowser.firefox?.groups[group]) : null;
        for (const engine of study.browsers) {
          const measurements = measurementsByBrowser[engine];
          if (!measurements) continue;
          const comparison = measurements.groups[group];
          const outcome = timingOutcome(comparison,{mode:manifest.mode,threshold:manifest.threshold,interrupted:entry.interrupted});
          const row = {key:manifest.id+'-'+id,id,study,entry,engine,comparison,control:measurements.control,outcome,enabledGap};
          study.rows.push(row);
          if (!matches(result,outcome)) continue;
          if (!bySite.has(entry.site)) bySite.set(entry.site,{site:entry.site,rank:Infinity,rows:[]});
          const site = bySite.get(entry.site);
          site.rank = Math.min(site.rank,entry.rank ?? Infinity);
          site.rows.push(row);
        }
      }
    }
    const sites = [...bySite.values()].sort((a,b)=>a.rank-b.rank || a.site.localeCompare(b.site,'en'));
    const pages = Math.max(1,Math.ceil(sites.length / pageSize));
    page = Number.isSafeInteger(filters.page) ? Math.min(pages,Math.max(1,filters.page)) : 1;
    const first = pageSize * (page - 1);
    const visible = sites.slice(first,first+pageSize);
    const headings = ['Site / navigation','Browser / run','Prefetch off (ms)','Prefetch on (ms)',
      'Paired Δ (ms)','95% CI (ms)','Pairs','Result',...(showBrowserResult ? ['Faster browser'] : []),
      'A/A Δ (ms)'];
    const head = el('tr');
    for (const label of headings) {
      const cell = el('th',label,label.endsWith('(ms)') || label === 'Pairs' ? 'timing-number-heading' : '');
      cell.scope = 'col';
      if (label === 'Faster browser') cell.append(el('small','Linux CI · Prefetch on'));
      head.append(cell);
    }
    head.cells[0].setAttribute('aria-sort','ascending');
    head.cells[0].append(el('small',studies[0].manifest.rankSource + ' rank'));
    table.tHead.replaceChildren(head);
    table.replaceChildren(table.tHead,...visible.flatMap(site=>siteRows(site,filters,{showBrowserResult,columns:headings.length})));
    table.parentElement.hidden = sites.length === 0;
    byId('empty').hidden = sites.length > 0;
    byId('pages').hidden = pages === 1;
    byId('prev').disabled = page === 1;
    byId('next').disabled = page === pages;
    byId('page-label').textContent = 'Page ' + number(page) + ' of ' + number(pages);
    const range = number(first+1) + (visible.length > 1 ? '–' + number(first+visible.length) : '');
    byId('interpretation').textContent = sites.length
      ? 'Showing ' + range + ' of ' + quantity(sites.length,'site') : '0 matching sites';
    byId('csv').disabled = !sites.length;
    exportData = exportRows(filters,sites.flatMap(site=>site.rows),showBrowserResult);
    const visibleStudies = studies.filter(study=>study.browsers.length);
    byId('summary').replaceChildren(...visibleStudies.map(study=>runSummary(study,group)));
    byId('metadata').replaceChildren(...visibleStudies.map(runMetadata));
    byId('distribution').replaceChildren(...visibleStudies.map(runDistribution));
  }

  function runSummary({label,manifest,browsers,rows},group) {
    const section = el('section',null,'timing-summary-run');
    section.append(el('h2',label),el('p',[date.format(new Date(manifest.completedAt)),
      quantity(manifest.rounds,'paired round'),...manifest.hoverMs.map(value=>number(value)+' ms hover')].join(' · '),'muted'));
    const cards = browsers.map(browser=>{
      const entries = rows.filter(row=>row.engine === browser);
      const count = predicate=>new Set(entries.filter(predicate).map(row=>row.entry.site)).size;
      const usable = count(row=>!row.entry.interrupted && row.comparison?.count);
      const slower = count(row=>row.outcome === 'slower');
      const faster = count(row=>row.outcome === 'faster');
      const card = el('div',null,'timing-summary-item');
      card.append(el('strong',browserNames[browser],browser+'-metric'),
        el('span','Usable pairs on ' + number(usable) + ' of ' + quantity(count(()=>true),'site')));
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
    const items = el('div',null,'timing-summary-items');
    items.append(...cards);
    section.append(items);
    return section;
  }

  function runMetadata({label,manifest,data,download}) {
    const metadata = Object.entries(manifest.builds).map(([engine,build])=>[
      browserNames[engine],[build.version,build.id].filter(Boolean).join(' · '),
    ]);
    metadata.push(['Trials incomplete',number(manifest.incomplete) + ' of ' + number(manifest.trials) + ' · ' + proportion.format(manifest.incomplete/manifest.trials)],
      ['Per-navigation window',number(manifest.windowMs/1000)+' s']);
    if (manifest.coverage) {
      const {archiveEntries,screened,excluded,timingCases} = manifest.coverage;
      metadata.push(['Archive entries',number(archiveEntries)+' total · '+number(screened)+' screened · '+number(excluded)+' excluded'],
        ['Timing targets',number(timingCases)+' attempted · '+number(manifest.cases.length)+' public'],
        ['Profiles','Fresh profiles with extensions disabled']);
    }
    if (manifest.replayRecovery) metadata.push(['CI recovery',quantity(manifest.replayRecovery.retried,'site')+' retried · '+number(manifest.replayRecovery.replaced)+' replaced']);
    if (manifest.control && data.noise) {
      metadata.push(['A/A variation across the retest',`${formatTiming(data.noise.p95)} ms at the 95th percentile of absolute paired deltas`],
        ['Two-round A/A screen',number(data.noise.flagged)+' of '+quantity(data.noise.blocks,'block')+' had both deltas above '+number(manifest.threshold)+' ms']);
    }
    const interrupted = [...new Set(manifest.cases.filter(entry=>entry.interrupted).map(entry=>entry.site))];
    if (interrupted.length) metadata.push(['Interrupted by macOS sleep',interrupted.join(', ') + ' · Samples retained for inspection']);
    const dl = el('dl');
    dl.append(...metadata.map(([label,value])=>{
      const field = el('div');
      field.append(el('dt',label),el('dd',value));
      return field;
    }));
    const section = el('section',null,'timing-study-detail');
    const link = el('a',label+' JSON');
    link.href = download;
    const title = el('h3',label+' · '+manifest.environment);
    section.append(title,dl,link);
    if (manifest.control) explain(title,el('p','Slower and Faster require an effect larger than '+number(manifest.threshold)
      +' ms and a sign-test 95% interval entirely on the corresponding side of zero.'));
    return section;
  }

  function runDistribution({label:runLabel,manifest,browsers,rows}) {
    const {threshold} = manifest;
    const bins = [['Below −'+number(threshold),v=>v < -threshold],['−'+number(threshold)+' to <0',v=>v >= -threshold && v < 0],
      ['0 to +'+number(threshold),v=>v >= 0 && v <= threshold],['Above +'+number(threshold),v=>v > threshold]];
    const chart = el('div',null,'timing-distribution');
    const table = el('table');
    table.setAttribute('aria-label',runLabel+' paired delta distribution');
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
    chart.append(el('h3',runLabel),table);
    return chart;
  }

  function siteRows({site,rank,rows}, filters, {showBrowserResult, columns}) {
    const body = el('tbody',null,'timing-site-group');
    const evidence = el('tbody',null,'timing-site-details');
    const evidenceRow = el('tr');
    const cell = el('td');
    evidence.id = 'timing-detail-' + rows[0].key;
    evidence.hidden = !expanded.has(site);
    cell.colSpan = columns;
    evidenceRow.append(cell);
    evidence.append(evidenceRow);
    const cases = Map.groupBy(rows,row=>row.key);
    const navigations = new Set(rows.map(({entry})=>JSON.stringify([entry.url,entry.target,entry.hoverMs])));
    const button = el('button',null,'timing-toggle');
    button.type = 'button';
    button.setAttribute('aria-controls',evidence.id);
    button.setAttribute('aria-expanded',String(!evidence.hidden));
    const arrow = el('span',null,'timing-chevron');
    arrow.setAttribute('aria-hidden','true');
    const name = el('span',site,'timing-name');
    if (Number.isFinite(rank)) name.append(el('small','Top '+number(rank),'timing-site-rank'));
    if (navigations.size > 1) name.append(el('small',quantity(navigations.size,'navigation'),'timing-site-rank'));
    button.append(arrow,name);
    const siteCell = el('th');
    siteCell.scope = 'rowgroup';
    siteCell.rowSpan = rows.length;
    siteCell.append(button);
    const load = async () => {
      cell.textContent = 'Loading pair samples…';
      try {
        const cards = await Promise.all([...cases.values()].map(async comparisons=>{
          const {id,study:{root,manifest}} = comparisons[0];
          const {samplesPerFile} = manifest;
          const batch = await get(root+'/samples/'+Math.floor(id/samplesPerFile)+'.json');
          return evidenceCard(comparisons,batch[id%samplesPerFile],filters);
        }));
        if (!cell.isConnected) return;
        cell.replaceChildren(...cards);
      } catch (error) {
        if (!cell.isConnected) return;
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
      const {key,entry,comparison,control,outcome,engine,enabledGap,study:{label,manifest}} = row;
      const tr = el('tr',null,'timing-site-row');
      const verdict = timingOutcomes[outcome];
      if (!index) tr.append(siteCell);
      const browser = el('td',browserNames[engine],engine+'-metric timing-browser');
      browser.append(el('small',label));
      if (navigations.size > 1) browser.append(el('small',new URL(entry.target).pathname,'timing-target-path'));
      tr.append(browser);
      const delta = el('td',formatTiming(comparison?.delta,true),'timing-number timing-delta '+verdict.tone);
      if (comparison?.off > 0) delta.append(el('small',percent.format(comparison.delta/comparison.off)));
      const samples = el('td',number(comparison?.count ?? 0)+' / '+number(manifest.rounds),'timing-number');
      if (lateCount(comparison)) samples.append(el('small',quantity(lateCount(comparison),'late reading')));
      tr.append(el('td',formatTiming(comparison?.off),'timing-number'),el('td',formatTiming(comparison?.on),'timing-number'),
        delta,el('td',interval(comparison),'timing-number'),samples,el('td',verdict.label,verdict.tone+' timing-verdict'));
      if (showBrowserResult && cases.get(key)[0] === row) {
        const faster = manifest.browsers.length > 1 ? browserResult(enabledGap) : {label:'—',tone:'neutral'};
        const winner = el('td',faster.label,faster.tone+' timing-verdict');
        winner.rowSpan = cases.get(key).length;
        if (enabledGap) winner.append(el('small','by '+formatTiming(Math.abs(enabledGap))+' ms'));
        tr.append(winner);
      }
      const aa = el('td',formatTiming(control?.delta,true),'timing-number timing-control');
      if (control?.count) aa.append(el('small',interval(control) === '—' ? '95% CI unavailable' : '95% CI '+interval(control)));
      tr.append(aa);
      tr.addEventListener('click',event=>{ if (!button.contains(event.target)) button.click(); });
      body.append(tr);
    }
    if (!evidence.hidden) queueMicrotask(load);
    return [body,evidence];
  }

  function evidenceCard(rows, samples, {metric,group}) {
    const {entry,study:{label,manifest}} = rows[0];
    const card = el('section',null,'timing-case');
    const run = el('p',label,'timing-evidence-run muted');
    const title = el('h3');
    title.append(urlLink(entry.target));
    const context = el('p',null,'muted timing-context');
    context.append('From ',urlLink(entry.url),' · '+number(entry.hoverMs)+' ms hover');
    if (entry.inspect) {
      const inspect = el('a','Open crawl Inspect');
      inspect.href = '?' + new URLSearchParams({run:manifest.sourceRun,site:entry.site}) + '#comparison';
      context.append(' · ',inspect);
    }
    card.append(run,title,context);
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

  function exportRows({metric,group},rows,showBrowserResult) {
    const header = ['Site','Target','Browser','Run','Environment','Browser build','Rank','Hover ms','Metric','Prefetch filter','Off median ms','On median ms',
      'Paired delta ms','95% CI lower ms','95% CI upper ms','Usable pairs','Scheduled pairs','Result'];
    if (showBrowserResult) header.push('Observed faster browser with prefetch on','Enabled median gap ms (Nightly minus Chrome)');
    header.push('A/A off A median ms','A/A off B median ms','A/A delta ms','A/A lower 95% ms','A/A upper 95% ms','A/A pairs');
    const values = rows.map(({entry,engine,comparison,control,outcome,enabledGap,study:{label,manifest}})=>{
      const build = manifest.builds[engine];
      const row = [entry.site,entry.target,browserNames[engine],label,manifest.environment,[build.version,build.id].filter(Boolean).join(' '),
        entry.rank,entry.hoverMs,manifest.metrics[metric],manifest.groups[group],
        comparison?.off,comparison?.on,comparison?.delta,comparison?.low,comparison?.high,comparison?.count ?? 0,manifest.rounds,timingOutcomes[outcome].label];
      if (showBrowserResult) row.push(manifest.browsers.length > 1 ? browserResult(enabledGap).label : null,enabledGap);
      row.push(control?.off,control?.on,control?.delta,control?.low,control?.high,manifest.control ? control?.count ?? 0 : null);
      return row;
    });
    return ['prefetch-timings-'+metric+'.csv',header,values];
  }

  return show;
}
