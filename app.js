'use strict';
{
/* ---------- Hilfsfunktionen ---------- */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const store = {
  get(k, d) { try { const v = localStorage.getItem('pc.' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('pc.' + k, JSON.stringify(v)); } catch {} }
};
const fmt = s => {
  s = Math.max(0, Math.floor(s || 0));
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`;
};
const durText = s => {
  if (!s) return '';
  const m = Math.round(s / 60);
  return m >= 60 ? `${Math.floor(m / 60)} Std. ${m % 60} Min.` : `${m} Min.`;
};
const dateText = d => {
  if (!d) return '';
  const t = new Date(d), now = new Date();
  const opts = t.getFullYear() === now.getFullYear() ? {day:'numeric', month:'short'} : {day:'numeric', month:'short', year:'numeric'};
  return t.toLocaleDateString('de-DE', opts);
};
const secs = str => str.split(':').reduce((a, b) => a * 60 + +b, 0);
const ICON = {
  play: '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l11-6.5z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>',
  heart: '<svg viewBox="0 0 24 24"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>',
  search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>'
};

/* ---------- Gespeicherte Daten (nur auf diesem Gerät) ---------- */
let favs = store.get('favs', []);          // [{id,name,artist,art}]
let recent = store.get('recent', []);      // [episode]
let pos = store.get('pos', {});            // {epId:{t,d,done}}
let marks = store.get('marks', {});        // {epId:{ep, list:[{t,note,at}]}}
let settings = store.get('settings', {speed: 1});
let cur = store.get('cur', null);          // aktuelle Episode
const saveFavs = () => store.set('favs', favs);
const saveMarks = () => store.set('marks', marks);
const lite = e => ({id: e.id, guid: e.guid, pid: e.pid, pname: e.pname, title: e.title, art: e.art, url: e.url, dur: e.dur, date: e.date});

/* ---------- Apple-Podcast-Verzeichnis ---------- */
const API = 'https://itunes.apple.com/';
let jp = 0;
function jsonp(url) {
  return new Promise((res, rej) => {
    const cb = '__jp' + (++jp);
    const s = document.createElement('script');
    const done = () => { clearTimeout(timer); delete window[cb]; s.remove(); };
    const timer = setTimeout(() => { done(); rej(new Error('Zeitüberschreitung')); }, 15000);
    window[cb] = d => { done(); res(d); };
    s.onerror = () => { done(); rej(new Error('Netzwerkfehler')); };
    s.src = url + '&callback=' + cb;
    document.head.appendChild(s);
  });
}
async function itunes(path, params) {
  const url = API + path + '?' + new URLSearchParams(params);
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error(r.status);
    return await r.json();
  } catch {
    return jsonp(url);
  }
}
const mapPod = r => ({
  id: r.collectionId, name: r.collectionName, artist: r.artistName,
  art: r.artworkUrl600 || r.artworkUrl100, genre: r.primaryGenreName, count: r.trackCount, feed: r.feedUrl
});
const mapEp = (r, pod) => ({
  id: r.trackId, guid: r.episodeGuid, pid: r.collectionId, pname: r.collectionName || pod?.name, title: r.trackName,
  date: r.releaseDate, dur: (r.trackTimeMillis || 0) / 1000, url: r.episodeUrl,
  notes: r.description || r.shortDescription || '', art: r.artworkUrl600 || r.artworkUrl160 || pod?.art
});
async function searchPodcasts(term) {
  const d = await itunes('search', {media: 'podcast', entity: 'podcast', term, limit: 40, country: 'DE'});
  return (d.results || []).filter(r => r.collectionId).map(mapPod);
}
const podCache = new Map();
async function loadPodcast(id) {
  if (podCache.has(id)) return podCache.get(id);
  let d = await itunes('lookup', {id, entity: 'podcastEpisode', limit: 200, country: 'DE'});
  if (!(d.results || []).length) d = await itunes('lookup', {id, entity: 'podcastEpisode', limit: 200});
  const res = d.results || [];
  const p = res.find(r => r.kind === 'podcast' || r.wrapperType === 'track');
  if (!p) throw new Error('Podcast nicht gefunden');
  const pod = mapPod(p);
  pod.eps = res.filter(r => r.wrapperType === 'podcastEpisode' || r.kind === 'podcast-episode')
    .map(r => mapEp(r, pod)).filter(e => e.url)
    .sort((a, b) => new Date(b.date) - new Date(a.date));
  podCache.set(id, pod);
  return pod;
}

/* ---------- Show Notes lesbar machen ---------- */
function toText(t) {
  if (!/<[a-z][\s\S]*>/i.test(t)) return t;
  const h = t.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d)>/gi, '\n').replace(/<li[^>]*>/gi, '• ');
  const doc = new DOMParser().parseFromString(h, 'text/html');
  return doc.body.textContent || '';
}
function linkify(t) {
  const re = /(https?:\/\/[^\s<>"]+)|(\b(?:\d{1,2}:)?\d{1,2}:\d{2}\b)/g;
  let out = '', i = 0, m;
  while ((m = re.exec(t))) {
    out += esc(t.slice(i, m.index));
    if (m[1]) {
      const u = m[1].replace(/[.,;:!?)\]]+$/, '');
      out += `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(u)}</a>`;
      i = m.index + u.length;
      re.lastIndex = i;
    } else {
      out += `<button class="ts" data-ts="${secs(m[2])}">${m[2]}</button>`;
      i = m.index + m[0].length;
    }
  }
  return out + esc(t.slice(i));
}
function richText(raw) {
  return linkify(toText(raw || '').replace(/\n{3,}/g, '\n\n').trim()).replace(/\n/g, '<br>');
}
/* HTML-Show-Notes aus dem Feed: nur harmlose Tags übernehmen */
const KEEP = /^(P|BR|UL|OL|LI|B|STRONG|I|EM|BLOCKQUOTE)$/;
const DROP = /^(SCRIPT|STYLE|IFRAME|OBJECT|EMBED|IMG|PICTURE|SVG|VIDEO|AUDIO|FORM|INPUT|BUTTON|NOSCRIPT|TEMPLATE|HEAD|TITLE|META|LINK)$/;
function safeHtml(raw) {
  const walk = (node, inA) => {
    let out = '';
    for (const n of node.childNodes) {
      if (n.nodeType === 3) { out += inA ? esc(n.data) : linkify(n.data); continue; }
      if (n.nodeType !== 1 || DROP.test(n.tagName)) continue;
      const tag = n.tagName;
      if (tag === 'A') {
        const h = (n.getAttribute('href') || '').trim(), inner = walk(n, true);
        out += /^(https?:|mailto:)/i.test(h) ? `<a href="${esc(h)}" target="_blank" rel="noopener">${inner}</a>` : inner;
      } else if (tag === 'BR') out += '<br>';
      else if (KEEP.test(tag)) { const t = tag.toLowerCase(); out += `<${t}>${walk(n, inA)}</${t}>`; }
      else if (/^H[1-6]$/.test(tag)) out += `<p><strong>${walk(n, inA)}</strong></p>`;
      else if (/^(DIV|SECTION|ARTICLE|TABLE|TR|PRE|FIGURE)$/.test(tag)) out += `<p>${walk(n, inA)}</p>`;
      else out += walk(n, inA);
    }
    return out;
  };
  const doc = new DOMParser().parseFromString(raw, 'text/html');
  return walk(doc.body, false).replace(/<p>(\s|<br>|&nbsp;)*<\/p>/g, '').replace(/(<br>\s*){3,}/g, '<br><br>').trim();
}

/* ---------- Vollständige Show Notes aus dem RSS-Feed ----------
   Klappt nur, wenn der Server des Podcasts den Abruf aus dem Browser erlaubt (CORS).
   Sonst bleibt es still bei der Kurzbeschreibung aus dem Apple-Verzeichnis. */
const feedCache = new Map();
function loadFeed(url) {
  if (!url) return Promise.resolve(null);
  if (!feedCache.has(url)) feedCache.set(url, (async () => {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 12000);
    try {
      // Auf der https-Seite blockiert der Browser http-Adressen, daher auf https umstellen
      const r = await fetch(url.replace(/^http:\/\//i, 'https://'), {signal: ctl.signal});
      if (!r.ok) throw new Error(r.status);
      const xml = new DOMParser().parseFromString(await r.text(), 'text/xml');
      if (xml.getElementsByTagName('parsererror').length) throw new Error('XML');
      return [...xml.getElementsByTagName('item')].map(it => {
        const get = name => it.getElementsByTagName(name)[0]?.textContent?.trim() || '';
        return {guid: get('guid'), title: get('title'), url: it.getElementsByTagName('enclosure')[0]?.getAttribute('url') || '',
          notes: get('content:encoded') || get('description') || get('itunes:summary')};
      });
    } catch { feedCache.delete(url); return null; }
    finally { clearTimeout(timer); }
  })());
  return feedCache.get(url);
}
const norm = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
const bareUrl = u => String(u || '').split('?')[0].replace(/^https?:\/\//, '');
const matchItem = (items, ep) =>
  items.find(i => ep.guid && i.guid === ep.guid) ||
  items.find(i => ep.url && i.url && bareUrl(i.url) === bareUrl(ep.url)) ||
  items.find(i => norm(i.title) === norm(ep.title));
async function fullNotes(ep) {
  let pod;
  try { pod = await loadPodcast(ep.pid); } catch { return; }
  const items = await loadFeed(pod.feed);
  const it = items && matchItem(items, ep);
  if (!it?.notes) return;
  const box = view.querySelector('.notes');
  if (!box || route() !== `ep/${ep.pid}/${ep.id}`) return;
  const isHtml = /<[a-z][\s\S]*>/i.test(it.notes);
  if (toText(it.notes).trim().length <= toText(ep.notes || '').trim().length) return;
  box.innerHTML = isHtml ? safeHtml(it.notes) : richText(it.notes);
}
const shortText = raw => toText(raw || '').replace(/\s+/g, ' ').trim().slice(0, 220);

/* ---------- Ansichten ---------- */
const view = $('#view');
const setHead = (title, sub) => {
  $('#title').textContent = title;
  $('#top').classList.toggle('sub', !!sub);
  $('#back').hidden = !sub;
  document.title = sub ? title + ' – Podcasts' : 'Podcasts';
};
const setTab = t => document.querySelectorAll('#tabs a').forEach(a => a.classList.toggle('on', a.dataset.tab === t));
const spinner = () => { view.innerHTML = '<div class="spinner" role="status" aria-label="Lädt"></div>'; };
const errBox = e => `<p class="err">Das hat nicht geklappt: ${esc(e.message || e)}. Prüfe die Internetverbindung und versuche es erneut.</p>`;
const progOf = e => { const p = pos[e.id]; const d = p?.d || e.dur; return p && d ? Math.min(100, p.t / d * 100) : 0; };

function home() {
  setHead('Podcasts'); setTab('home');
  const cont = recent.filter(e => !pos[e.id]?.done).slice(0, 10);
  let h = '';
  if (cont.length) {
    h += '<h2 class="sec">Weiterhören</h2><div class="cards">' + cont.map(e => `
      <button class="card" data-play="${e.id}">
        <img src="${esc(e.art)}" alt="" loading="lazy">
        <span class="t"><span class="n">${esc(e.title)}</span><span class="a">${esc(e.pname)} · noch ${esc(durText((pos[e.id]?.d || e.dur) - (pos[e.id]?.t || 0)) || '–')}</span>
        <span class="prog"><i style="width:${progOf(e)}%"></i></span></span>
      </button>`).join('') + '</div>';
  }
  h += '<h2 class="sec">Favoriten</h2>';
  h += favs.length ? '<div class="grid">' + favs.map(p => `
      <a class="tile" href="#pod/${p.id}"><img src="${esc(p.art)}" alt="" loading="lazy"><span>${esc(p.name)}</span></a>`).join('') + '</div>'
    : '<div class="empty"><b>Noch keine Favoriten.</b><br>Such unter „Suche“ einen Podcast und tippe auf „Favorit“, dann erscheint er hier.</div>';
  const old = recent.filter(e => pos[e.id]?.done).slice(0, 10);
  if (old.length) {
    h += '<h2 class="sec">Zuletzt gehört</h2><ul class="list">' + old.map(e => `
      <li><a class="row" href="#ep/${e.pid}/${e.id}"><img src="${esc(e.art)}" alt="" loading="lazy">
      <span class="t"><span class="n">${esc(e.title)}</span><span class="a">${esc(e.pname)} · gehört</span></span></a></li>`).join('') + '</ul>';
  }
  view.innerHTML = h;
}

let lastSearch = store.get('lastSearch', '');
let lastResults = null;
const GENRES = ['Nachrichten', 'Wissen', 'Geschichte', 'Comedy', 'True Crime', 'Politik', 'Musik', 'Wirtschaft'];
function search() {
  setHead('Suche'); setTab('search');
  view.innerHTML = `
    <form class="searchbox" id="sForm" role="search">${ICON.search}
      <input id="sIn" type="search" enterkeyhint="search" placeholder="Podcast, Thema oder Person" value="${esc(lastSearch)}" autocomplete="off">
    </form>
    <div class="chips">${GENRES.map(g => `<button class="chip" data-q="${esc(g)}">${esc(g)}</button>`).join('')}</div>
    <div id="sRes"></div>`;
  $('#sForm').addEventListener('submit', e => { e.preventDefault(); $('#sIn').blur(); runSearch($('#sIn').value); });
  if (lastResults) showResults(lastResults);
  else if (!lastSearch) $('#sIn').focus();
}
async function runSearch(q) {
  q = q.trim(); if (!q) return;
  lastSearch = q; store.set('lastSearch', q);
  const box = $('#sRes'); if (!box) return;
  box.innerHTML = '<div class="spinner"></div>';
  try { lastResults = await searchPodcasts(q); showResults(lastResults); }
  catch (e) { box.innerHTML = errBox(e); }
}
function showResults(list) {
  const box = $('#sRes'); if (!box) return;
  box.innerHTML = list.length ? '<ul class="list">' + list.map(p => `
    <li><a class="row" href="#pod/${p.id}"><img src="${esc(p.art)}" alt="" loading="lazy">
    <span class="t"><span class="n">${esc(p.name)}</span><span class="a">${esc(p.artist)}</span>
    <span class="a">${esc(p.genre || '')}${p.count ? ' · ' + p.count + ' Episoden' : ''}</span></span></a></li>`).join('') + '</ul>'
    : '<p class="empty">Nichts gefunden. Versuch es mit einem anderen Suchbegriff.</p>';
}

let filterText = '';
async function podcast(id) {
  setHead('', true); setTab(''); spinner();
  let pod;
  try { pod = await loadPodcast(id); } catch (e) { view.innerHTML = errBox(e); return; }
  if (route() !== 'pod/' + id) return;
  setHead(pod.name, true);
  const isFav = favs.some(f => f.id === pod.id);
  view.innerHTML = `
    <div class="phead"><img src="${esc(pod.art)}" alt="">
      <div><h2>${esc(pod.name)}</h2><div class="muted small">${esc(pod.artist)}</div>
      <div class="muted small">${esc(pod.genre || '')}${pod.eps.length ? ' · ' + pod.eps.length + ' Episoden' : ''}</div>
      <div class="actions"><button id="favBtn" class="pill ${isFav ? 'on' : 'accent'}">${isFav ? '♥ Favorit' : '+ Favorit'}</button></div></div>
    </div>
    <div class="filterwrap">${ICON.search}<input class="filter" id="fIn" type="search" placeholder="Episoden durchsuchen" value="${esc(filterText)}"></div>
    <ul class="list" id="epList"></ul>
    ${pod.eps.length >= 200 ? '<p class="muted small">Angezeigt werden die neuesten 200 Episoden.</p>' : ''}`;
  $('#favBtn').addEventListener('click', () => {
    if (favs.some(f => f.id === pod.id)) favs = favs.filter(f => f.id !== pod.id);
    else favs.unshift({id: pod.id, name: pod.name, artist: pod.artist, art: pod.art});
    saveFavs();
    const on = favs.some(f => f.id === pod.id);
    $('#favBtn').className = 'pill ' + (on ? 'on' : 'accent');
    $('#favBtn').textContent = on ? '♥ Favorit' : '+ Favorit';
  });
  $('#fIn').addEventListener('input', e => { filterText = e.target.value; drawEps(pod); });
  drawEps(pod);
}
function drawEps(pod) {
  const q = filterText.trim().toLowerCase();
  const list = q ? pod.eps.filter(e => (e.title + ' ' + e.notes).toLowerCase().includes(q)) : pod.eps;
  const ul = $('#epList'); if (!ul) return;
  ul.innerHTML = list.length ? list.map(e => {
    const p = pos[e.id], pr = progOf(e);
    const nm = marks[e.id]?.list.length;
    const meta = p?.done ? '<span class="done-badge">✓ Gehört</span>'
      : pr > 0 ? `<span class="prog"><i style="width:${pr}%"></i></span> noch ${esc(durText((p.d || e.dur) - p.t))}`
      : esc(durText(e.dur));
    return `<li class="ep${cur?.id === e.id ? ' now' : ''}">
      <a href="#ep/${e.pid}/${e.id}"><div class="d">${esc(dateText(e.date))}</div><div class="n">${esc(e.title)}</div>
      <div class="s">${esc(shortText(e.notes))}</div>
      <div class="meta">${meta}${nm ? ` · ${nm} Marker` : ''}</div></a>
      <button class="playbtn" data-play="${e.id}" aria-label="Abspielen">${cur?.id === e.id && !au.paused ? ICON.pause : ICON.play}</button></li>`;
  }).join('') : '<li class="empty">Keine passende Episode.</li>';
}

async function episode(pid, id) {
  setHead('', true); setTab('');
  let ep = findEp(id);
  if (!ep || !ep.notes) {
    spinner();
    try { const pod = await loadPodcast(pid); ep = pod.eps.find(e => e.id === id) || ep; }
    catch (e) { if (!ep) { view.innerHTML = errBox(e); return; } }
    if (route() !== `ep/${pid}/${id}`) return;
  }
  if (!ep) { view.innerHTML = '<p class="empty">Diese Episode ist nicht mehr verfügbar.</p>'; return; }
  setHead(ep.pname || 'Episode', true);
  const p = pos[ep.id];
  const label = cur?.id === ep.id && !au.paused ? 'Pause' : p?.t > 5 && !p.done ? `Weiter ab ${fmt(p.t)}` : 'Abspielen';
  view.innerHTML = `
    <div class="ehead"><img src="${esc(ep.art)}" alt="">
      <div><a class="podlink" href="#pod/${ep.pid}">${esc(ep.pname)}</a>
      <div class="muted small">${esc(dateText(ep.date))}${ep.dur ? ' · ' + esc(durText(ep.dur)) : ''}${p?.done ? ' · ✓ Gehört' : ''}</div></div></div>
    <h2 class="etitle">${esc(ep.title)}</h2>
    <button class="bigplay" id="epPlay">${cur?.id === ep.id && !au.paused ? ICON.pause : ICON.play}<span>${esc(label)}</span></button>
    <div id="epMarks"></div>
    <h2 class="sec">Show Notes</h2>
    <div class="notes">${ep.notes ? richText(ep.notes) : '<span class="muted">Keine Show Notes vorhanden.</span>'}</div>`;
  $('#epPlay').addEventListener('click', () => {
    if (cur?.id === ep.id) togglePlay(); else playEp(ep);
  });
  view.querySelector('.notes').addEventListener('click', e => {
    const b = e.target.closest('.ts'); if (!b) return;
    const t = +b.dataset.ts;
    if (cur?.id === ep.id) { au.currentTime = t; if (au.paused) au.play().catch(() => {}); }
    else playEp(ep, t);
  });
  drawEpMarks(ep);
  fullNotes(ep);
}
function drawEpMarks(ep) {
  const box = $('#epMarks'); if (!box) return;
  const list = marks[ep.id]?.list || [];
  box.innerHTML = list.length ? '<h2 class="sec">Deine Marker</h2>' + markItems(ep.id, list) : '';
}
function markItems(epId, list) {
  return '<ul class="marklist">' + list.map((m, i) => `
    <li><button class="tm" data-jump="${epId}" data-t="${m.t}">${fmt(m.t)}</button>
    <span class="note${m.note ? '' : ' empty-note'}">${esc(m.note || 'ohne Notiz')}</span>
    <button class="edit" data-edit="${epId}" data-i="${i}" aria-label="Notiz bearbeiten">${ICON.edit}</button>
    <button class="del" data-del="${epId}" data-i="${i}" aria-label="Marker löschen">${ICON.trash}</button></li>`).join('') + '</ul>';
}

function marksView() {
  setHead('Marker'); setTab('marks');
  const groups = Object.entries(marks).filter(([, g]) => g.list.length)
    .sort((a, b) => Math.max(...b[1].list.map(m => m.at)) - Math.max(...a[1].list.map(m => m.at)));
  view.innerHTML = groups.length ? groups.map(([id, g]) => `
    <div class="mgroup"><a class="row" href="#ep/${g.ep.pid}/${id}"><img src="${esc(g.ep.art)}" alt="" loading="lazy">
      <span class="t"><span class="n">${esc(g.ep.title)}</span><span class="a">${esc(g.ep.pname)}</span></span></a>
      ${markItems(id, g.list)}</div>`).join('')
    : '<div class="empty" style="margin-top:12px"><b>Noch keine Marker.</b><br>Tippe beim Hören im großen Player auf „+ Marker“, um eine wichtige Stelle zu merken. Eine Notiz dazu ist möglich, aber nicht nötig.</div>';
}

/* ---------- Router ---------- */
const route = () => decodeURIComponent(location.hash.slice(1));
function render() {
  const r = route(), parts = r.split('/');
  if (parts[0] !== 'pod') filterText = '';
  if (parts[0] === 'search') search();
  else if (parts[0] === 'marks') marksView();
  else if (parts[0] === 'pod' && parts[1]) podcast(+parts[1]);
  else if (parts[0] === 'ep' && parts[2]) episode(+parts[1], +parts[2]);
  else home();
  window.scrollTo(0, 0);
}
let prevPod = null;
window.addEventListener('hashchange', () => {
  const r = route();
  if (r.startsWith('pod/') && prevPod !== r) filterText = '';
  prevPod = r.startsWith('pod/') ? r : prevPod;
  render();
});
let navs = 0, goingBack = false;
window.addEventListener('hashchange', () => { if (goingBack) { navs = Math.max(0, navs - 1); goingBack = false; } else navs++; });
$('#back').addEventListener('click', () => {
  if (navs > 0) { goingBack = true; history.back(); }
  else { const r = route(); location.hash = r.startsWith('ep/') ? 'pod/' + r.split('/')[1] : ''; }
});

/* ---------- Episode finden ---------- */
function findEp(id) {
  if (cur?.id === id) return cur;
  for (const p of podCache.values()) { const e = p.eps.find(x => x.id === id); if (e) return e; }
  return recent.find(e => e.id === id) || (marks[id] && marks[id].ep) || null;
}

/* ---------- Player ---------- */
const au = $('#au');
const SPEEDS = [0.8, 1, 1.2, 1.5, 1.75, 2];
let pendingSeek = null, lastSave = 0, sleepAt = 0, sleepEnd = false, sleepTimer = null;

function setSrc(ep, t) {
  pendingSeek = t > 0 ? t : null;
  au.src = ep.url + (t > 0 ? '#t=' + Math.floor(t) : '');
  au.playbackRate = settings.speed;
  au.defaultPlaybackRate = settings.speed;
}
function playEp(ep, at) {
  const p = pos[ep.id];
  const t = at ?? (p && !p.done ? p.t : 0);
  if (cur?.id !== ep.id || !au.src) {
    savePos(true);
    cur = ep; store.set('cur', ep);
    setSrc(ep, t);
  } else if (at != null) au.currentTime = at;
  if (p?.done && at == null) { p.done = false; }
  recent = [ep, ...recent.filter(e => e.id !== ep.id)].slice(0, 40);
  store.set('recent', recent);
  au.play().catch(err => console.warn(err));
  updateMedia(); drawMini(); refreshViews();
}
function togglePlay() {
  if (!cur) return;
  if (!au.src) { playEp(cur); return; }
  if (au.paused) au.play().catch(err => console.warn(err)); else au.pause();
}
function savePos(force) {
  if (!cur || !au.src) return;
  const now = Date.now();
  if (!force && now - lastSave < 5000) return;
  lastSave = now;
  const d = au.duration && isFinite(au.duration) ? au.duration : cur.dur;
  const t = au.currentTime;
  if (!t && pendingSeek) return;
  pos[cur.id] = {t, d, done: d ? t > d - 30 || t / d > 0.97 : false};
  store.set('pos', pos);
}
au.addEventListener('loadedmetadata', () => {
  if (pendingSeek && Math.abs(au.currentTime - pendingSeek) > 2) au.currentTime = pendingSeek;
  pendingSeek = null;
  au.playbackRate = settings.speed;
  drawPlayer();
});
au.addEventListener('timeupdate', () => { savePos(false); drawProgress(); });
au.addEventListener('play', () => { drawMini(); drawPlayer(); refreshViews(); setState(); });
au.addEventListener('pause', () => { savePos(true); drawMini(); drawPlayer(); refreshViews(); setState(); });
au.addEventListener('ended', () => {
  savePos(true);
  if (sleepEnd) clearSleep();
  drawMini(); drawPlayer(); refreshViews();
});
au.addEventListener('ratechange', () => { if (Math.abs(au.playbackRate - settings.speed) > 0.01 && !au.paused) au.playbackRate = settings.speed; });
window.addEventListener('pagehide', () => savePos(true));
document.addEventListener('visibilitychange', () => { if (document.hidden) savePos(true); });

function refreshViews() {
  const r = route();
  if (r.startsWith('pod/')) { const pod = podCache.get(+r.split('/')[1]); if (pod) drawEps(pod); }
  if (r.startsWith('ep/')) {
    const b = $('#epPlay'), id = +r.split('/')[2];
    if (b) {
      const p = pos[id], playing = cur?.id === id && !au.paused;
      b.innerHTML = (playing ? ICON.pause : ICON.play) + '<span>' + esc(playing ? 'Pause' : p?.t > 5 && !p.done ? 'Weiter ab ' + fmt(p.t) : 'Abspielen') + '</span>';
    }
  }
}

/* Mini-Player */
function drawMini() {
  const m = $('#mini');
  if (!cur) { m.hidden = true; return; }
  m.hidden = false;
  $('#miniArt').src = cur.art || '';
  $('#miniTitle').textContent = cur.title;
  $('#miniSub').textContent = cur.pname;
  const playing = !au.paused;
  $('#miniPlay').innerHTML = playing ? ICON.pause : ICON.play;
  $('#miniPlay').setAttribute('aria-label', playing ? 'Pause' : 'Abspielen');
  drawProgress();
}
function curTime() { return au.src ? au.currentTime || pendingSeek || 0 : pos[cur?.id]?.t || 0; }
function curDur() { return au.duration && isFinite(au.duration) ? au.duration : cur?.dur || pos[cur?.id]?.d || 0; }
let dragging = false;
function drawProgress() {
  if (!cur) return;
  const t = curTime(), d = curDur(), pc = d ? t / d * 100 : 0;
  $('#miniBar i').style.width = pc + '%';
  if ($('#player').hidden) return;
  if (!dragging) { $('#pSeek').value = d ? Math.round(t / d * 1000) : 0; $('#pSeek').style.setProperty('--p', pc + '%'); }
  $('#pCur').textContent = fmt(dragging ? $('#pSeek').value / 1000 * d : t);
  $('#pRem').textContent = '-' + fmt(d - (dragging ? $('#pSeek').value / 1000 * d : t));
  if (sleepAt) $('#pSleep').textContent = 'Sleep ' + fmt((sleepAt - Date.now()) / 1000);
  if ('mediaSession' in navigator && navigator.mediaSession.setPositionState && d && isFinite(d)) {
    try { navigator.mediaSession.setPositionState({duration: d, position: Math.min(t, d), playbackRate: au.playbackRate || 1}); } catch {}
  }
}

/* Großer Player */
function openPlayer() {
  if (!cur) return;
  $('#player').hidden = false;
  document.body.style.overflow = 'hidden';
  drawPlayer();
}
function closePlayer() { $('#player').hidden = true; document.body.style.overflow = ''; }
function drawPlayer() {
  if ($('#player').hidden || !cur) return;
  $('#pArt').src = cur.art || '';
  $('#pTitle').textContent = cur.title;
  $('#pPod').textContent = cur.pname;
  $('#pPlay').innerHTML = au.paused ? ICON.play : ICON.pause;
  $('#pPlay').setAttribute('aria-label', au.paused ? 'Abspielen' : 'Pause');
  $('#pSpeed').textContent = String(settings.speed).replace('.', ',') + '×';
  $('#pSleep').textContent = sleepEnd ? 'Sleep: Episodenende' : sleepAt ? 'Sleep ' + fmt((sleepAt - Date.now()) / 1000) : 'Sleep-Timer';
  $('#pSleep').classList.toggle('on', !!(sleepAt || sleepEnd));
  const list = marks[cur.id]?.list || [], d = curDur();
  $('#pMarks').innerHTML = d ? list.map(m => `<i style="left:${m.t / d * 100}%"></i>`).join('') : '';
  $('#pMarkList').innerHTML = list.length ? markItems(cur.id, list).replace(/^<ul class="marklist">|<\/ul>$/g, '')
    : '<li class="muted small">Noch keine. Mit „+ Marker“ merkst du dir die aktuelle Stelle.</li>';
  drawProgress();
}
$('#miniOpen').addEventListener('click', openPlayer);
$('#miniArt').addEventListener('click', openPlayer);
$('#miniPlay').addEventListener('click', togglePlay);
$('#pClose').addEventListener('click', closePlayer);
$('#pPlay').addEventListener('click', togglePlay);
$('#pBack').addEventListener('click', () => seekBy(-15));
$('#pFwd').addEventListener('click', () => seekBy(30));
$('#pPod').addEventListener('click', () => { closePlayer(); location.hash = 'pod/' + cur.pid; });
function seekBy(s) {
  if (!cur) return;
  if (!au.src) { playEp(cur, Math.max(0, curTime() + s)); return; }
  au.currentTime = Math.max(0, Math.min(curDur() || 1e9, au.currentTime + s));
  savePos(true); drawProgress();
}
const seek = $('#pSeek');
seek.addEventListener('input', () => { dragging = true; seek.style.setProperty('--p', seek.value / 10 + '%'); drawProgress(); });
seek.addEventListener('change', () => {
  dragging = false;
  const t = seek.value / 1000 * curDur();
  if (!au.src) playEp(cur, t); else { au.currentTime = t; savePos(true); }
  drawProgress();
});
$('#pSpeed').addEventListener('click', () => {
  const i = SPEEDS.indexOf(settings.speed);
  settings.speed = SPEEDS[(i + 1) % SPEEDS.length];
  store.set('settings', settings);
  au.playbackRate = au.defaultPlaybackRate = settings.speed;
  drawPlayer();
});

/* Sleep-Timer */
function clearSleep() { sleepAt = 0; sleepEnd = false; clearInterval(sleepTimer); sleepTimer = null; drawPlayer(); }
function setSleep(min) {
  clearSleep();
  if (min === 'end') sleepEnd = true;
  else if (min) {
    sleepAt = Date.now() + min * 60000;
    sleepTimer = setInterval(() => {
      if (Date.now() >= sleepAt) { au.pause(); clearSleep(); }
      else if (!$('#player').hidden) $('#pSleep').textContent = 'Sleep ' + fmt((sleepAt - Date.now()) / 1000);
    }, 1000);
  }
  drawPlayer();
}
au.addEventListener('timeupdate', () => { if (sleepEnd && curDur() && au.currentTime >= curDur() - 0.5) { au.pause(); clearSleep(); } });
$('#pSleep').addEventListener('click', () => {
  const opts = [[15, '15 Min.'], [30, '30 Min.'], [45, '45 Min.'], [60, '60 Min.'], ['end', 'Episodenende'], [0, 'Aus']];
  dialog(`<h3>Sleep-Timer</h3><div class="opts">${opts.map(([v, l]) =>
    `<button value="${v}" class="${(v === 'end' && sleepEnd) || (v === 0 && !sleepAt && !sleepEnd) ? 'on' : ''}">${l}</button>`).join('')}</div>`,
    v => { if (v !== '' && v != null) setSleep(v === 'end' ? 'end' : +v); });
});

/* Marker */
function addMark() {
  if (!cur) return;
  const t = Math.floor(curTime());
  dialog(`<h3>Marker bei ${fmt(t)}</h3>
    <input type="text" id="mNote" placeholder="Notiz (optional)" maxlength="300" enterkeyhint="done">
    <div class="btns"><button type="button" data-cancel>Abbrechen</button><button value="ok" class="primary">Speichern</button></div>`,
    v => {
      if (v !== 'ok') return;
      const g = marks[cur.id] || (marks[cur.id] = {ep: lite(cur), list: []});
      g.list.push({t, note: $('#mNote').value.trim(), at: Date.now()});
      g.list.sort((a, b) => a.t - b.t);
      saveMarks(); afterMarks();
    }, '#mNote');
}
$('#pMark').addEventListener('click', addMark);
function afterMarks() {
  drawPlayer();
  const r = route();
  if (r === 'marks') marksView();
  else if (r.startsWith('ep/')) { const ep = findEp(+r.split('/')[2]); if (ep) drawEpMarks(ep); }
  else if (r.startsWith('pod/')) refreshViews();
}
document.addEventListener('click', e => {
  const j = e.target.closest('[data-jump]');
  if (j) {
    const id = +j.dataset.jump, t = +j.dataset.t;
    if (cur?.id === id) { if (!au.src) playEp(cur, t); else { au.currentTime = t; au.play().catch(() => {}); } }
    else { const ep = findEp(id); if (ep) playEp(ep, t); }
    return;
  }
  const d = e.target.closest('[data-del]');
  if (d) {
    const id = d.dataset.del, i = +d.dataset.i, m = marks[id]?.list[i]; if (!m) return;
    dialog(`<h3>Marker bei ${fmt(m.t)} löschen?</h3>${m.note ? `<p class="muted">${esc(m.note)}</p>` : ''}
      <div class="btns"><button type="button" data-cancel>Abbrechen</button><button value="ok" class="primary">Löschen</button></div>`,
      v => {
        if (v !== 'ok') return;
        marks[id].list.splice(i, 1);
        if (!marks[id].list.length) delete marks[id];
        saveMarks(); afterMarks();
      });
    return;
  }
  const ed = e.target.closest('[data-edit]');
  if (ed) {
    const id = ed.dataset.edit, i = +ed.dataset.i, m = marks[id]?.list[i]; if (!m) return;
    dialog(`<h3>Notiz zu ${fmt(m.t)}</h3>
      <input type="text" id="mNote" value="${esc(m.note)}" placeholder="Notiz" maxlength="300" enterkeyhint="done">
      <div class="btns"><button type="button" data-cancel>Abbrechen</button><button value="ok" class="primary">Speichern</button></div>`,
      v => { if (v === 'ok') { m.note = $('#mNote').value.trim(); saveMarks(); afterMarks(); } }, '#mNote');
    return;
  }
  const p = e.target.closest('[data-play]');
  if (p) {
    e.preventDefault();
    const id = +p.dataset.play;
    if (cur?.id === id) togglePlay(); else { const ep = findEp(id); if (ep) playEp(ep); }
    return;
  }
  const q = e.target.closest('[data-q]');
  if (q) { $('#sIn').value = q.dataset.q; runSearch(q.dataset.q); }
});

/* Dialog */
const dlg = $('#dlg'), dlgForm = $('#dlgForm');
let dlgCb = null;
function dialog(html, cb, focus) {
  dlgForm.innerHTML = html;
  dlgCb = cb;
  if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
  if (focus) setTimeout(() => $(focus)?.focus(), 50);
}
dlgForm.addEventListener('submit', e => {
  e.preventDefault();
  const v = e.submitter ? e.submitter.value : 'ok';
  const cb = dlgCb; dlgCb = null;
  if (cb) cb(v);
  dlg.close ? dlg.close() : dlg.removeAttribute('open');
});
dlg.addEventListener('click', e => { if (e.target === dlg || e.target.closest('[data-cancel]')) { dlgCb = null; dlg.close(); } });

/* Sperrbildschirm & Kopfhörer-Tasten */
function updateMedia() {
  if (!('mediaSession' in navigator) || !cur) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: cur.title, artist: cur.pname, album: cur.pname,
    artwork: cur.art ? [{src: cur.art, sizes: '600x600', type: 'image/jpeg'}] : []
  });
}
function setState() { if ('mediaSession' in navigator) navigator.mediaSession.playbackState = au.paused ? 'paused' : 'playing'; }
if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession, h = (a, f) => { try { ms.setActionHandler(a, f); } catch {} };
  h('play', () => togglePlay());
  h('pause', () => au.pause());
  h('seekbackward', () => seekBy(-15));
  h('seekforward', () => seekBy(30));
  h('seekto', d => { au.currentTime = d.seekTime; savePos(true); });
  h('previoustrack', null); h('nexttrack', null);
}

/* Start */
if (cur) { drawMini(); updateMedia(); }
render();
}
