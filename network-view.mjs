function node(tag, text, cls) {
  const item = document.createElement(tag);
  if (text != null) item.textContent = text;
  if (cls) item.className = cls;
  return item;
}

function bytes(n) {
  if (n == null) return '—';
  return n < 1024 ? n+' B' : (n/1024).toFixed(1)+' KiB';
}

function requestPanel(name, data, range) {
  const panel = node('section',null,'net-panel');
  const title = node('h4',name+' ');
  const count = node('span',null,'muted');
  title.append(count);
  const scroll = node('div',null,'net-scroll');
  scroll.tabIndex = 0;
  const table = node('table');
  table.setAttribute('aria-label',name+' network requests');
  const head = table.createTHead().insertRow();
  for (const label of ['Status','Method','Domain','File','Initiator','Type','Transferred','Size','Start (ms)','Waterfall (ms)']) {
    head.append(node('th',label));
  }
  const body = table.createTBody();
  scroll.append(table);
  panel.append(title,scroll);
  const [min,max] = range;
  const scale = n => 100*n/(max-min)+'%';
  return {panel,render(query,mode) {
    const rows = data.requests.filter(r=>{
      if (mode==='focus' && !(r.target || r.document || r.initiator==='prefetch')) return false;
      if (mode==='failed' && !(r.failed || r.status>=400)) return false;
      return [r.domain,r.file,r.method,r.initiator,r.type,r.status,r.cached && 'cached',r.target && 'target',r.failed && 'failed']
        .filter(Boolean).join(' ').toLowerCase().includes(query);
    });
    count.textContent = rows.length+' of '+data.requests.length+' requests'+(data.omitted ? ' · '+data.omitted+' omitted' : '');
    body.replaceChildren();
    scroll.scrollTop = 0;
    if (!rows.length) {
      const cell = body.insertRow().insertCell();
      cell.colSpan = 10;
      cell.textContent = data.requests.length ? 'No matching requests' : 'No requests recorded';
    }
    for (const r of rows) {
      const tr = body.insertRow();
      if (r.target) tr.className='net-target';
      const state = r.failed || r.status>=400 ? 'error' : r.status>=300 ? 'redirect' : r.status>=200 ? 'ok' : '';
      const status = r.status || (r.duration == null && !r.failed ? 'Open' : '—');
      tr.append(node('td',r.failed ? (r.status ? r.status+' failed' : 'Failed') : status,state));
      const file = r.target ? 'Target' : r.document ? 'Document' : r.file;
      const transfer = r.prefetched && r.initiator!=='prefetch' ? 'Prefetch cache' : r.cached ? 'Cached' : bytes(r.bytes);
      for (const value of [r.method,r.domain,file,r.initiator,r.type,transfer,bytes(r.size),r.start]) {
        const td = node('td',value ?? '—');
        td.title = td.textContent;
        tr.append(td);
      }
      const chart = tr.insertCell();
      const track = node('span',null,'net-track');
      track.style.setProperty('--zero',scale(-min));
      const bar = node('span');
      bar.style.left = scale(r.start-min);
      bar.style.width = scale(r.duration ?? 0);
      track.append(bar);
      chart.append(track,r.duration == null ? '—' : String(r.duration));
    }
  }};
}

export function networkView(id, ref, infoBubble) {
  if (!ref) return node('p','Network requests were not recorded for this navigation.','muted net-note');
  const box = node('details',null,'net');
  const summary = node('summary','Network requests');
  const content = node('div');
  box.append(summary,content);
  let loaded = false;
  box.addEventListener('toggle',async()=>{
    if (!box.open || loaded) return;
    loaded = true;
    content.textContent = 'Loading requests…';
    try {
      const response = await fetch('runs/'+encodeURIComponent(id)+'/'+encodeURIComponent(ref.file));
      if (!response.ok) throw Error();
      const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
      const data = (await new Response(stream).json())[ref.index];
      const requests = [...data.chrome.requests,...data.firefox.requests];
      const range = [Math.min(0,...requests.map(r=>r.start)),Math.max(1,...requests.map(r=>r.start+(r.duration ?? 0)))];
      const controls = node('div',null,'net-controls');
      const search = node('input');
      search.type = 'search';
      search.placeholder = 'Filter requests';
      search.setAttribute('aria-label','Filter both request tables');
      const mode = node('select');
      mode.setAttribute('aria-label','Request scope');
      mode.add(new Option('All requests','all'));
      mode.add(new Option('Documents and prefetches','focus'));
      mode.add(new Option('Failures and HTTP errors','failed'));
      controls.append(search,mode);
      const panels = [requestPanel('Chrome · CDP',data.chrome,range),requestPanel('Firefox Nightly · BiDi',data.firefox,range)];
      const grid = node('div',null,'net-grid');
      grid.append(...panels.map(p=>p.panel));
      const render = ()=>panels.forEach(p=>p.render(search.value.trim().toLowerCase(),mode.value));
      search.oninput = mode.onchange = render;
      render();
      controls.append(infoBubble('network requests',node('p','The line marks pointer release (0 ms). Earlier prefetches start below zero. Tab traffic may include background requests. Open means no end was observed. Each browser keeps up to 200 requests, with sensitive details and excluded hosts omitted.')));
      content.replaceChildren(controls,grid);
    } catch {
      loaded = false;
      content.textContent = 'Could not load requests. Close and reopen to retry.';
    }
  });
  return box;
}
