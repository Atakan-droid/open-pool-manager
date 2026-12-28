// Session text is untrusted output, so it only ever reaches the page through text nodes.
import { folderName, groupProjects, inboxPriority, matchesSession, projectId, recentSessions, sessionNeedsAlert } from '/projects.js';
import { buildAnswer, visibleFields } from '/forms.js';
import { news } from '/notices.js';
import { DAYS, buildTrigger, describeTrigger, projectOfSchedule } from '/schedules.js';
import { Universe } from '/universe.js';
import { recipesPage } from '/recipes.js';

const $ = (id) => document.getElementById(id);
const STATUS = { running: 'Çalışıyor', waiting: 'Sizi bekliyor', failed: 'Hata verdi', done: 'Yeni bitti', idle: 'Boşta' };
const POLL = 1500; // without live updates
const POLL_LIVE = 10000; // a safety net while live updates arrive

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else if (name === 'class') node.className = value;
    else node.setAttribute(name, value === true ? '' : value);
  }
  node.append(...children.flat().filter((c) => c != null && c !== false));
  return node;
}

const SVG = 'http://www.w3.org/2000/svg';
function icon(name, className = 'icon') {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG, 'use');
  use.setAttribute('href', `/icons.svg#${name}`);
  svg.append(use);
  return svg;
}

function actionIcon(name = '') {
  const n = name.toLowerCase();
  if (/shell|bash|exec|command|terminal/.test(n)) return 'terminal';
  if (/edit|write|patch/.test(n)) return 'file-pen';
  if (/web|fetch|http|browser/.test(n)) return 'globe';
  if (/search|grep|glob|find/.test(n)) return 'search';
  if (/read|list|file/.test(n)) return 'file-text';
  if (/agent|task/.test(n)) return 'bot';
  if (/image|video|skill/.test(n)) return 'sparkles';
  return 'wrench';
}

const statusIcon = (s) => (s.status === 'waiting' ? 'hourglass' : s.status === 'failed' ? 'circle-alert' : s.status === 'done' ? 'circle-check'
  : s.status === 'running' ? (s.action ? actionIcon(s.action) : 'sparkles') : s.parentID ? 'bot' : 'moon');

/* Kayıtlı tercihler */

const store = {
  read(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } },
  write(key, value) { localStorage.setItem(key, JSON.stringify(value)); },
};
if (location.hash.length > 20) {
  localStorage.setItem('panel-token', location.hash.slice(1));
  history.replaceState(null, '', '/');
}
const token = localStorage.getItem('panel-token') || '';
const filter = new Set(store.read('panel-filter', []));
let added = [];
let hidden = [];
let projectEdits = 0;

let allSessions = [];
let sessions = [];
let schedules = []; // null when OpenCode could not list them
let previous = null;

let writing = null; // the text the selected session is writing right now
let projects = [];
let removed = [];
let loaded = false;
let selected = null;
let messages = [];
let messagesLoaded = false;
let messagesAt = 0;
let listSignature = '';
let projectSignature = '';
let detailSignature = '';
let scheduleSignature = '';
const drafts = new Map();
const pinned = new Set(store.read('panel-pinned-sessions', []));
const readAlerts = new Set(store.read('panel-read-alerts', []));
const notificationSettings = store.read('panel-notification-settings', { errors: true, waiting: true, done: true, quietStart: '22:00', quietEnd: '08:00' });
const snapshots = store.read('panel-project-snapshots', []);
const sessionMeta = store.read('panel-session-meta', {});
const limitHealth = store.read('panel-limit-health', {});
const fallbackModels = store.read('panel-fallback-models', {});
const templates = store.read('panel-session-templates', []);
const historyDays = $('history-days');
historyDays.value = String(store.read('panel-history-days', 30));
if (!historyDays.value) historyDays.value = '30';
const sessionFilters = document.querySelectorAll('#session-filters > select');
const questions = new Map(); // form id -> its node, so polling never clears a half-written answer

let universe = null;
const panelSizes = {
  nav: Number(store.read('panel-nav-width', 344)),
  detail: Number(store.read('panel-detail-width', 540)),
};

function applyPanelSizes() {
  panelSizes.nav = Math.max(280, Math.min(520, panelSizes.nav));
  panelSizes.detail = Math.max(420, Math.min(760, panelSizes.detail));
  document.documentElement.style.setProperty('--nav-width', `${panelSizes.nav}px`);
  document.documentElement.style.setProperty('--detail-width', `${panelSizes.detail}px`);
  $('nav-width-value').textContent = `${panelSizes.nav} px`;
  $('detail-width-value').textContent = `${panelSizes.detail} px`;
  $('nav-width').value = panelSizes.nav;
  $('detail-width').value = panelSizes.detail;
  requestAnimationFrame(insets);
}

$('panel-size-open').addEventListener('click', () => {
  applyPanelSizes();
  $('panel-size-dialog').showModal();
});
$('nav-width').addEventListener('input', () => {
  panelSizes.nav = Number($('nav-width').value);
  store.write('panel-nav-width', panelSizes.nav);
  applyPanelSizes();
});
$('detail-width').addEventListener('input', () => {
  panelSizes.detail = Number($('detail-width').value);
  store.write('panel-detail-width', panelSizes.detail);
  applyPanelSizes();
});
applyPanelSizes();

function bindPanelResizer(id, which) {
  const handle = $(id);
  const move = (event) => {
    if (which === 'nav') panelSizes.nav = Math.max(280, Math.min(520, event.clientX - 12));
    else panelSizes.detail = Math.max(420, Math.min(760, innerWidth - event.clientX - 12));
    store.write(which === 'nav' ? 'panel-nav-width' : 'panel-detail-width', which === 'nav' ? panelSizes.nav : panelSizes.detail);
    applyPanelSizes();
  };
  handle.addEventListener('pointerdown', (event) => {
    if (innerWidth <= 760) return;
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    document.body.classList.add('resizing');
    handle.addEventListener('pointermove', move);
  });
  handle.addEventListener('pointerup', () => {
    handle.removeEventListener('pointermove', move);
    document.body.classList.remove('resizing');
  });
  handle.addEventListener('pointercancel', () => document.body.classList.remove('resizing'));
}
bindPanelResizer('nav-resizer', 'nav');
bindPanelResizer('detail-resizer', 'detail');

$('panel-size-reset').addEventListener('click', () => {
  panelSizes.nav = 344;
  panelSizes.detail = 540;
  store.write('panel-nav-width', panelSizes.nav);
  store.write('panel-detail-width', panelSizes.detail);
  applyPanelSizes();
});
try {
  universe = new Universe($('space'), $('labels'), { onSession: select, onProject: toggleProject, onHover });
} catch (error) {
  console.error(error);
  document.querySelector('.hud').hidden = true;
  toast('Tarayıcı üç boyutlu çizimi açamadı. Panel listeyle çalışmaya devam ediyor.', true);
}

/* Sunucu */

async function request(path, body) {
  let response;
  try {
    response = await fetch(path, {
      method: body ? 'POST' : 'GET',
      headers: { 'x-panel-token': token, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('Panel sunucusuna ulaşılamıyor');
  }
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status });
  return data;
}

function toast(text, bad = false) {
  $('toast').textContent = text;
  $('toast').classList.toggle('bad', bad);
  $('toast').hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { $('toast').hidden = true; }, bad ? 7000 : 3500);
}

function ask(title, text, yes) {
  $('confirm-title').textContent = title;
  $('confirm-text').textContent = text;
  $('confirm-yes').textContent = yes;
  $('confirm').returnValue = '';
  $('confirm').showModal();
  return new Promise((resolve) => {
    $('confirm').addEventListener('close', () => resolve($('confirm').returnValue === 'yes'), { once: true });
  });
}

async function act(name, body, done) {
  try {
    await request(`/api/${name}`, body);
    toast(done);
    refresh();
    return true;
  } catch (error) {
    toast(error.message, true);
    return false;
  }
}

/* Biçimler */

function span(ms) {
  const minutes = Math.max(0, Math.floor(ms / 60000));
  if (minutes < 1) return 'şimdi';
  if (minutes < 60) return `${minutes} dk`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} sa`;
  return `${Math.floor(minutes / 1440)} gün`;
}
const timeOf = (s) => span(Date.now() - (s.status === 'running' && s.busySince ? s.busySince : s.updatedAt));
const compact = new Intl.NumberFormat('tr', { notation: 'compact', maximumFractionDigits: 1 });

/** A small, safe subset of Markdown: fences, headings, lists, bold and inline code. */
function markdown(text) {
  const inline = (line) => line.split(/(`[^`]+`|\*\*[^*]+\*\*)/).filter(Boolean).map((part) => {
    if (part.length > 2 && part.startsWith('`') && part.endsWith('`')) return el('code', {}, part.slice(1, -1));
    if (part.length > 4 && part.startsWith('**') && part.endsWith('**')) return el('b', {}, part.slice(2, -2));
    return part;
  });
  const out = [];
  text.split(/^```.*$/m).forEach((chunk, i) => {
    if (i % 2) return void out.push(el('pre', {}, chunk.replace(/^\n|\n$/g, '')));
    for (const part of chunk.split(/\n{2,}/)) {
      let rows = [];
      let list = null;
      const flush = () => { if (rows.length) out.push(el('p', {}, inline(rows.join('\n')))); rows = []; };
      if (/^\s*\|.*\|\s*$/m.test(part)) { out.push(el('pre', {}, part.trim())); continue; }
      for (const line of part.split('\n')) {
        const heading = line.match(/^#{1,6}\s+(.*)/);
        const item = line.match(/^\s*(?:([-*])|\d+\.)\s+(.*)/);
        if (item) {
          flush();
          const tag = item[1] ? 'ul' : 'ol';
          if (list?.localName !== tag) out.push(list = el(tag));
          list.append(el('li', {}, inline(item[2])));
          continue;
        }
        list = null;
        if (heading) { flush(); out.push(el('h3', {}, inline(heading[1]))); } else if (line.trim()) rows.push(line);
      }
      flush();
    }
  });
  return out;
}

/* Projeler */

const workspaceTabs = [...document.querySelectorAll('.workspace-tabs [role="tab"]')];
const workflows = recipesPage({ request, token, toast });
function switchTab(tab, focus = true) {
  if (tab.getAttribute('aria-selected') !== 'true') $('nav').scrollTop = 0;
  for (const button of workspaceTabs) {
    const active = button === tab;
    button.tabIndex = active ? 0 : -1;
    button.setAttribute('aria-selected', String(active));
    $(button.getAttribute('aria-controls')).hidden = !active;
  }
  document.querySelector('.project-scope').hidden = tab === $('projects-tab') || tab === $('recipes-tab');
  workflows.visible(tab === $('recipes-tab'));
  store.write('panel-workspace-tab', tab.id);
  if (focus) tab.focus();
}

for (const [index, tab] of workspaceTabs.entries()) {
  tab.addEventListener('click', () => switchTab(tab));
  tab.addEventListener('keydown', (event) => {
    const count = workspaceTabs.length;
    const target = {
      ArrowLeft: (index + count - 1) % count, ArrowRight: (index + 1) % count,
      Home: 0, End: count - 1,
    }[event.key];
    if (!Number.isInteger(target)) return;
    event.preventDefault();
    switchTab(workspaceTabs[target]);
  });
}
const savedTab = store.read('panel-workspace-tab', '');
switchTab(workspaceTabs.find((tab) => tab.id === savedTab) || workspaceTabs[0], false);

function toggleProject(id) {
  if (filter.has(id)) filter.delete(id);
  else filter.add(id);
  store.write('panel-filter', [...filter]);
  if (selected && filter.size && !filter.has(projectOf(selected)?.id)) close();
  render();
}

const projectOf = (id) => projects.find((p) => p.sessions.some((s) => s.id === id));

function sun(color) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'sun');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('aria-hidden', 'true');
  for (const [r, opacity] of [[9.5, 0.16], [6.8, 0.3], [4.2, 1]]) {
    const c = document.createElementNS(SVG, 'circle');
    for (const [k, v] of Object.entries({ cx: 10, cy: 10, r, fill: color, 'fill-opacity': opacity })) c.setAttribute(k, v);
    svg.append(c);
  }
  return svg;
}

function renderProjects() {
  const count = (p, status) => p.sessions.filter((s) => s.status === status).length;
  const signature = JSON.stringify([projects.map((p) => [p.id, p.label, p.color, p.added, p.sessions.length, count(p, 'running'), count(p, 'waiting'), count(p, 'done'), nextCounts[p.cwd] ?? null]), [...filter], removed.map((p) => [p.id, p.label, p.sessions.length, count(p, 'waiting')])]);
  if (signature === projectSignature) return;
  projectSignature = signature;
  $('all').hidden = !filter.size;
  const scope = $('scope');
  scope.replaceChildren(new Option('Tüm projeler', ''), ...projects.map((p) => new Option(p.label, p.id)));
  if (filter.size > 1) {
    const many = new Option(`${filter.size} proje seçili`, '', false, true);
    many.disabled = true;
    scope.add(many);
    many.selected = true;
  } else {
    scope.value = chosenProject()?.id || '';
  }
  $('projects-title').textContent = `Projeler (${projects.length})`;
  const focused = document.activeElement?.dataset?.project;
  $('projects').replaceChildren(...projects.map((p) => {
    const running = count(p, 'running');
    const done = count(p, 'done');
    const waiting = count(p, 'waiting');
    const todo = nextCounts[p.cwd];
    const on = filter.has(p.id);
    return el('div', { class: `project${on ? ' on' : filter.size ? ' off' : ''}`, title: p.cwd },
      el('button', { type: 'button', class: 'pick', 'aria-pressed': String(on), 'data-project': p.id, onclick: () => openProject(p) },
        sun(p.color),
        el('span', { class: 'name' }, p.label),
        waiting > 0 && el('span', { class: 'badge waiting', title: `${waiting} oturum sizi bekliyor` }, icon('hourglass'), String(waiting)),
        done > 0 && el('span', { class: 'badge done', title: `${done} yeni biten iş` }, icon('circle-check'), String(done)),
        running > 0 && el('span', { class: 'badge running', title: `${running} oturum çalışıyor` }, icon('sparkles'), String(running)),
        todo > 0 && el('span', { class: 'badge todo', title: `${todo} iş sırada` }, icon('list-checks'), String(todo)),
        el('span', { class: 'count', title: `${p.sessions.length} oturum` }, String(p.sessions.length))),
      el('button', { type: 'button', class: 'drop', title: 'Panelden kaldır (oturumlar silinmez)', 'aria-label': `${p.label} projesini kaldır`, onclick: () => removeProject(p) }, icon('x')));
  }));
  $('removed').hidden = !removed.length;
  const asking = removed.reduce((n, p) => n + count(p, 'waiting'), 0);
  $('removed').querySelector('summary').textContent = `Kaldırılan projeler (${removed.length})${asking ? `, ${asking} oturum sizi bekliyor` : ''}`;
  $('removed').classList.toggle('asking', asking > 0);
  $('removed').querySelector('div').replaceChildren(...removed.map((p) => el('div', { class: 'project', title: p.cwd },
    el('span', { class: 'name' }, `${p.label}, ${p.sessions.length} oturum`),
    el('button', { type: 'button', class: 'link', 'aria-label': `${p.label} projesini geri getir`, onclick: () => restoreProject(p) }, 'Geri getir'))));
  if (focused) $('projects').querySelector(`[data-project="${CSS.escape(focused)}"]`)?.focus();
}

async function saveProjects(next) {
  projectEdits++; // a poll that started earlier must not bring the old list back
  await request('/api/projects', next);
  ({ added, hidden } = next);
  projectEdits++;
}

async function restoreProject(project) {
  try {
    await saveProjects({ added, hidden: hidden.filter((id) => id !== project.id) });
  } catch (error) { return toast(error.message, true); }
  render();
  toast(`${project.label} geri geldi`);
}

/* Sıradaki işler: the queue the agents keep in Obsidian, shown for the one chosen project */

let selectedProjectId = null;
let nextWork = { id: null, tasks: [] };
let nextSignature = '';
let nextCounts = {}; // project cwd -> open task count, the badge on each project row
let nextCountsAt = 0;
let nextCountsKey = '';
const chosenProject = () => (filter.size === 1 ? projects.find((p) => filter.has(p.id)) : null);

/** The badge counts arrive as one batched read, refreshed when the project set changes or every 30s. */
async function loadNextCounts() {
  const cwds = [...new Set(projects.map((p) => p.cwd))];
  if (!cwds.length) return;
  const key = cwds.join('|');
  if (key === nextCountsKey && Date.now() - nextCountsAt < 30000) return;
  nextCountsKey = key;
  nextCountsAt = Date.now();
  try {
    nextCounts = await request('/api/next/counts', { cwds });
    renderProjects();
  } catch { /* the badge is optional; the next refresh tries again */ }
}

async function loadNext() {
  const project = chosenProject();
  if (!project) return;
  let found;
  try { found = await request(`/api/next?cwd=${encodeURIComponent(project.cwd)}`); } catch (error) { found = { error: error.message, tasks: [] }; }
  if (chosenProject()?.id !== project.id) return;
  nextWork = { id: project.id, ...found };
  renderNext();
}

function renderNext() {
  const project = chosenProject();
  selectedProjectId = project?.id || null;
  $('project-plan').hidden = !project;
  $('plan-hint').hidden = Boolean(project);
  if (!project) return;
  if (nextWork.id !== project.id) {
    nextWork = { id: project.id, loading: true, tasks: [] };
    loadNext();
  }
  const { tasks, loading, error, linked, project: queue } = nextWork;
  const holder = (t) => t.claim && sessions.find((s) => s.id === t.claim.by);
  const signature = JSON.stringify([nextWork, tasks.map((t) => holder(t)?.title)]);
  if (signature === nextSignature) return;
  nextSignature = signature;
  const button = (t, label, name, onclick) => el('button', { type: 'button', class: 'icon-only', title: label, 'aria-label': `${label}: ${t.title}`, onclick }, icon(name));
  const change = (t, how, done) => act('next-change', { cwd: project.cwd, id: t.id, change: how }, done);
  $('project-plan-list').replaceChildren(...tasks.map((t) => {
    const session = holder(t);
    return el('div', { class: `schedule next${t.claim ? ' taken' : ''}` },
      el('div', { class: 'next-text', title: t.detail || null },
        el('b', {}, t.title),
        t.detail && el('small', { class: 'clamp' }, t.detail),
        t.claim && (session
          ? el('button', { type: 'button', class: 'link', onclick: () => select(session.id) }, `Üstlenen: ${session.title}`)
          : el('small', {}, `Başka oturumda, ${when(t.claim.at)}`))),
      el('div', { class: 'schedule-actions' },
        !t.claim && button(t, 'Bu işle oturum başlat', 'rocket', () => openCreate(project.cwd, t)),
        t.claim && button(t, 'Oturumdan geri al', 'x', async () => {
          if (await ask('İş geri alınsın mı?', `“${t.title}” yeniden sıraya girer. Onu üstlenen oturum durmaz.`, 'Geri al')) change(t, 'release', 'İş yeniden sırada');
        }),
        button(t, 'Bitti olarak işaretle', 'circle-check', () => change(t, 'finish', 'İş bitti olarak işaretlendi'))));
  }), ...(tasks.length ? [] : [el('p', { class: 'hint' }, loading ? 'Okunuyor…' : error || (!linked ? 'Obsidian bağlantısı ayarlanmamış.' : queue ? 'Sırada iş yok.' : 'Obsidian’da bu klasöre bağlı proje yok.'))]));
}

async function openProject(project) {
  selected = null;
  $('detail').hidden = true;
  $('detail').replaceChildren();
  universe?.select(null);
  filter.clear();
  filter.add(project.id);
  store.write('panel-filter', [...filter]);
  render();
  switchTab($('sessions-tab'));
  $('list').scrollTop = 0;
  universe?.focusProject(project.id);
}

async function removeProject(project) {
  if (!await ask('Proje kaldırılsın mı?', `“${project.label}” panelden gizlenecek. OpenCode oturumları silinmez.`, 'Projeyi kaldır')) return;
  try {
    await saveProjects(project.sessions.length
      ? { added, hidden: [...hidden, project.id] }
      : { added: added.filter((cwd) => projectId(cwd) !== project.id), hidden });
  } catch (error) { return toast(error.message, true); }
  if (project.sessions.some((s) => s.id === selected)) close();
  filter.delete(project.id);
  store.write('panel-filter', [...filter]);
  render();
  toast(`${project.label} panelden kaldırıldı. Oturumları silinmedi.`);
}

/* Gezegen özeti */

const card = { id: null, point: null, timer: 0 };
const lastPrompts = new Map(); // session id -> its last prompt and the session's age when it was read

function onHover(id, point) {
  clearTimeout(card.timer);
  if (id && id === card.id) return;
  // The delays let the mouse cross planets without flicker, and travel from a planet to its card.
  card.timer = id ? setTimeout(() => showCard(id, point), 140) : setTimeout(hideCard, 300);
}

function hideCard() {
  clearTimeout(card.timer);
  card.id = null;
  $('planet-card').hidden = true;
}
$('planet-card').addEventListener('pointerenter', () => clearTimeout(card.timer));
$('planet-card').addEventListener('pointerleave', () => onHover(null));

function showCard(id, point) {
  Object.assign(card, { id, point });
  renderCard();
}

async function readPrompt(s) {
  if (lastPrompts.get(s.id)?.at === s.updatedAt) return;
  lastPrompts.set(s.id, { ...lastPrompts.get(s.id), at: s.updatedAt });
  try {
    const { prompt } = await request(`/api/last-prompt?id=${encodeURIComponent(s.id)}`);
    lastPrompts.set(s.id, { at: s.updatedAt, prompt });
  } catch (error) {
    lastPrompts.set(s.id, { error: error.message }); // no age, so the next look tries again
  }
  if (card.id === s.id) renderCard(false);
}

const ago = (ms) => span(Date.now() - ms).replace(/^(?!şimdi)(.*)$/, '$1 önce');

function renderCard(read = true) {
  const s = sessions.find((x) => x.id === card.id);
  const project = s && projectOf(s.id);
  if (!project) return hideCard();
  if (read) readPrompt(s);
  const { prompt, error } = lastPrompts.get(s.id) || {};
  const doing = s.approvals[0] ? `İzin istiyor: ${s.approvals[0].text}` : s.activity;
  const next = (schedules || []).filter((x) => x.status === 'active' && x.nextAt && projectOfSchedule(projects, x) === project).sort((a, b) => a.nextAt - b.nextAt)[0];
  const node = $('planet-card');
  node.replaceChildren(
    el('div', {},
      el('b', { class: 'card-title' }, sessionMeta[s.id]?.title || s.title),
      el('span', { class: `status ${s.status}` }, icon(statusIcon(s)), `${STATUS[s.status]}, ${s.status === 'running' ? timeOf(s).replace('şimdi', 'yeni başladı') : ago(s.updatedAt)}`)),
    el('dl', {},
      el('dt', {}, s.parentID ? 'Verilen görev' : 'Son komutunuz', prompt && el('span', {}, ago(prompt.at))),
      el('dd', { class: 'clamp' }, prompt ? prompt.text : error || (prompt === null ? 'Henüz komut yok' : 'Okunuyor…')),
      doing && [el('dt', {}, s.live ? 'Şu an' : 'Son yanıt'), el('dd', { class: 'clamp' }, doing)],
      next && [el('dt', {}, 'Projede sıradaki iş'), el('dd', {}, `${next.name}, ${when(next.nextAt)}`)]),
    el('p', { class: 'hint' }, [project.label, s.model, s.tokens && `${compact.format(s.tokens)} token`].filter(Boolean).join(', ')),
    el('div', { class: 'row' },
      el('button', { type: 'button', class: 'primary', onclick: () => select(s.id) }, 'Oturumu aç'),
      el('button', { type: 'button', onclick: () => openSchedule(project, s) }, icon('calendar-clock'), 'İş zamanla')));
  node.hidden = false;
  const edge = $('detail').hidden ? innerWidth : $('detail').getBoundingClientRect().left;
  const { offsetWidth: w, offsetHeight: h } = node;
  const right = card.point.x + 22;
  node.style.left = `${Math.max(8, right + w < edge - 8 ? right : card.point.x - w - 22)}px`;
  node.style.top = `${Math.max(8, Math.min(card.point.y - 30, innerHeight - h - 12))}px`;
}

/* Zamanlanmış işler */

function scheduleState(s) {
  if (s.running) return 'Şimdi çalışıyor';
  if (s.status === 'paused') return 'Duraklatıldı';
  const last = s.lastAt ? `${s.outcome === 'failed' ? 'başarısız oldu' : 'çalıştı'}: ${when(s.lastAt)}` : '';
  if (s.status === 'done') return last ? `Tamamlandı, ${last}` : 'Tamamlandı';
  return [s.nextAt && `Sonraki: ${when(s.nextAt)}`, s.outcome === 'failed' && 'son çalışma başarısız'].filter(Boolean).join(', ');
}

function renderSchedules() {
  const rows = (schedules || []).map((s) => ({ ...s, project: projectOfSchedule(projects, s) }))
    .filter((s) => !filter.size || filter.has(s.project?.id))
    .sort((a, b) => (a.status !== 'active') - (b.status !== 'active') || (a.nextAt || 0) - (b.nextAt || 0));
  const signature = JSON.stringify([schedules === null, rows.map((s) => [s.id, s.name, s.status, s.running, s.nextAt, s.lastAt, s.outcome, s.project?.label]), [...filter], new Date().toDateString()]);
  if (signature === scheduleSignature) return;
  scheduleSignature = signature;
  const button = (s, change, label, name) => el('button', { type: 'button', class: 'icon-only', title: label, 'aria-label': `${label}: ${s.name}`, onclick: () => changeSchedule(s, change) }, icon(name));
  $('schedule-list').replaceChildren(...rows.map((s) => el('div', { class: `schedule${s.status === 'active' ? '' : ' off'}` },
    el('button', { type: 'button', class: 'project-task', title: s.text, disabled: !sessions.some((x) => x.id === s.sessionID), onclick: () => select(s.sessionID) },
      el('span', { class: 'task-status' }, icon('calendar-clock')),
      el('span', {}, el('b', {}, s.name),
        el('small', {}, [!filter.size && (s.project?.label || folderName(s.cwd)), describeTrigger(s.trigger)].filter(Boolean).join(', ')),
        el('small', {}, scheduleState(s)))),
    el('div', { class: 'schedule-actions' },
      s.status !== 'done' && button(s, 'run', 'Şimdi çalıştır', 'rocket'),
      s.status === 'active' && button(s, 'pause', 'Duraklat', 'pause'),
      s.status === 'paused' && button(s, 'resume', 'Sürdür', 'play'),
      button(s, 'delete', 'Sil', 'trash-2')))),
  ...(rows.length ? [] : [el('p', { class: 'hint' }, schedules === null ? 'Zamanlanmış işler okunamadı.' : filter.size ? 'Bu projede zamanlanmış iş yok.' : 'Zamanlanmış iş yok.')]));
}

async function changeSchedule(s, change) {
  if (change === 'delete' && !await ask('Zamanlanmış iş silinsin mi?', `“${s.name}” bir daha çalışmaz. Oturumu ve konuşması kalır.`, 'İşi sil')) return;
  act('schedule-change', { id: s.id, change }, { run: 'İş başlatıldı', pause: 'İş duraklatıldı', resume: 'İş sürdürülüyor', delete: 'Zamanlanmış iş silindi' }[change]);
}

const NEW_SESSION = '';
function fillTargets(session = null) {
  const project = projects.find((p) => p.id === $('s-project').value);
  const roots = (project?.sessions || []).filter((s) => !s.parentID && s !== session).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 30);
  $('s-target').replaceChildren(el('option', { value: NEW_SESSION }, 'Bu iş için yeni oturum'),
    ...[session, ...roots].filter(Boolean).map((s) => el('option', { value: s.id }, s === session ? `Seçtiğiniz oturum: ${s.title}` : s.title)));
  $('s-model-row').hidden = false;
  // Without a model OpenCode picks one by itself, which may be one the account cannot use.
  const known = [session, ...roots].find((s) => s?.provider && s.model);
  $('s-model').value = known ? `${known.provider}/${known.model}` : '';
}
function showWhen() {
  for (const node of document.querySelectorAll('[data-when]')) node.hidden = !node.dataset.when.split(' ').includes($('s-kind').value);
}
const localTime = (date) => new Date(date - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

/** `session` is offered as a target; a new session in the project stays the first choice. */
async function openSchedule(project = null, session = null) {
  if (!projects.length) return toast('Önce bir proje ekleyin', true);
  hideCard();
  const chosen = project || (filter.size === 1 ? projects.find((p) => filter.has(p.id)) : null) || projectOf(selected) || projects[0];
  $('s-project').replaceChildren(...projects.map((p) => el('option', { value: p.id, selected: p === chosen }, p.label)));
  fillTargets(session);
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);
  $('s-at').value = localTime(tomorrow);
  $('s-error').hidden = true;
  showWhen();
  $('schedule-dialog').showModal();
  $('s-name').focus();
  if (!models.length) {
    try { models = await request('/api/models'); } catch (error) { return toast(error.message, true); }
  }
  $('s-models').replaceChildren(...models.map((m) => el('option', { value: `${m.provider}/${m.id}` }, m.name)));
}
$('s-day').append(...[1, 2, 3, 4, 5, 6, 0].map((d) => el('option', { value: d }, DAYS[d])));
$('s-kind').addEventListener('change', showWhen);
$('s-project').addEventListener('change', () => fillTargets());
$('s-target').addEventListener('change', () => { $('s-model-row').hidden = $('s-target').value !== NEW_SESSION; });
$('schedule-new').addEventListener('click', () => openSchedule());
$('schedule-form').addEventListener('submit', (event) => {
  event.preventDefault();
  submitting(event.target, $('s-error'), async () => {
    const { trigger, error } = buildTrigger({
      kind: $('s-kind').value, at: $('s-at').value, time: $('s-time').value, day: $('s-day').value,
      every: $('s-every').value, unit: $('s-unit').value, cron: $('s-cron').value,
    }, Intl.DateTimeFormat().resolvedOptions().timeZone);
    if (error) throw new Error(error);
    const id = $('s-target').value;
    const [, provider, model] = (!id && $('s-model').value.trim().match(/^([^/]+)\/(.+)$/)) || [];
    if (!id && $('s-model').value.trim() && !model) throw new Error('Modeli “sağlayıcı/model” biçiminde yazın');
    const cwd = projects.find((p) => p.id === $('s-project').value)?.cwd;
    const { schedule } = await request('/api/schedule', { id: id || undefined, cwd, name: $('s-name').value, trigger, text: $('s-text').value, provider, model });
    $('s-name').value = '';
    $('s-text').value = '';
    toast(schedule.nextAt ? `Zamanlandı. İlk çalışma: ${when(schedule.nextAt)}` : 'İş zamanlandı');
    refresh();
  });
});

/* Oturum listesi */

function visible() {
  const query = $('search').value;
  const status = $('filter-status').value;
  const provider = $('filter-provider').value;
  const kind = $('filter-kind').value;
  return projects.filter((p) => !filter.size || filter.has(p.id)).flatMap((p) => p.sessions.map((s) => ({ ...s, project: p.label })))
    .filter((s) => {
      return matchesSession(s, s.project, sessionMeta[s.id], query)
        && (!status || s.status === status)
        && (!provider || s.provider === provider)
        && (!kind || (kind === 'pinned' ? pinned.has(s.id) : Boolean(s.parentID)));
    });
}

/** Puts subagents under their parent; a tree is filed by its most urgent member. */
function groups(rows) {
  const ids = new Set(rows.map((s) => s.id));
  const recent = (a, b) => b.updatedAt - a.updatedAt;
  const flat = (s, depth) => [{ s, depth }, ...rows.filter((c) => c.parentID === s.id).sort(recent).flatMap((c) => flat(c, depth + 1))];
  const out = { waiting: [], running: [], failed: [], fresh: [], rest: [] };
  for (const root of rows.filter((s) => !ids.has(s.parentID)).sort(recent)) {
    const tree = flat(root, 0);
    const has = (status) => tree.some((t) => t.s.status === status);
    const failed = tree.some(({ s }) => s.status === 'failed' && (s.unseen || $('filter-status').value === 'failed'));
    out[has('waiting') ? 'waiting' : has('running') ? 'running' : failed ? 'failed' : root.unseen ? 'fresh' : 'rest'].push(...tree);
  }
  return out;
}

function renderList() {
  const providers = [...new Set(sessions.map((session) => session.provider).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const providerSelect = $('filter-provider');
  if (providers.join('|') !== providerSelect.dataset.providers) {
    providerSelect.dataset.providers = providers.join('|');
    const previous = providerSelect.value;
    providerSelect.replaceChildren(el('option', { value: '' }, 'Sağlayıcı'), ...providers.map((name) => el('option', { value: name }, name)));
    if (providers.includes(previous)) providerSelect.value = previous;
  }
  const rows = visible().sort((a, b) => Number(pinned.has(b.id)) - Number(pinned.has(a.id)) || b.updatedAt - a.updatedAt);
  const criteria = [...sessionFilters].map((select) => select.value);
  const filterCount = criteria.filter(Boolean).length;
  const searching = filterCount > 0 || Boolean($('search').value);
  const signature = JSON.stringify([rows.map((s) => [s.id, s.title, s.status, s.unseen, s.activity, s.action, s.project, s.model, timeOf(s), sessionMeta[s.id], pinned.has(s.id)]), selected, loaded, projects.length, $('search').value, criteria]);
  if (signature === listSignature) return;
  listSignature = signature;
  $('result-count').textContent = `${rows.length} oturum`;
  $('toggle-filters').querySelector('span').textContent = filterCount ? `Filtreler (${filterCount})` : 'Filtreler';
  $('reset-search').hidden = !searching;
  const focused = document.activeElement?.dataset?.id;
  const { waiting, running, failed, fresh, rest } = groups(rows);
  const roots = (list) => list.filter((t) => !t.depth).length;
  const seeAll = el('button', { type: 'button', class: 'link', onclick: () => markViewed(fresh.map((t) => t.s)) }, 'Tümünü gördüm');
  const section = (title, list, extra) => (list.length ? [title ? el('h3', {}, `${title} (${roots(list)})`, extra) : null, ...list.map(({ s, depth }) => el('button', {
    type: 'button', class: `item ${s.status}${depth ? ' child' : ''}`, 'data-id': s.id, 'aria-current': String(s.id === selected), onclick: () => select(s.id),
  },
  el('span', { class: 'orb', title: STATUS[s.status] }, icon(statusIcon(s))),
  el('span', {},
    el('span', { class: 'title' }, pinned.has(s.id) && el('span', { class: 'pinned-tag' }, 'Sabit'), s.parentID && el('span', { class: 'satellite-tag' }, s.status === 'running' ? (/shell|bash|exec|terminal|process/i.test(s.action || s.activity) ? 'Arka plan · shell' : 'Arka plan · çalışan uydu') : 'Uydu'), ' ', sessionMeta[s.id]?.title || s.title, (sessionMeta[s.id]?.tags || []).length > 0 && el('span', { class: 'pinned-tag' }, sessionMeta[s.id].tags.join(' · '))),
    el('span', { class: 'meta' }, [s.project, s.agent, s.model].filter(Boolean).join(', ')),
    s.live && s.activity && el('span', { class: 'doing' }, s.activity)),
  el('span', { class: 'time' }, timeOf(s))))] : []);
  const previousRows = searching ? section('Önceki oturumlar', rest) : rest.length ? [el('details', { class: 'previous-sessions', open: store.read('panel-previous-open', false), ontoggle: (event) => store.write('panel-previous-open', event.currentTarget.open) },
    el('summary', {}, el('span', {}, 'Önceki oturumlar'), el('b', {}, String(roots(rest)))),
    el('div', { class: 'previous-sessions-list' }, ...section('', rest)))] : [];
  const nodes = [...section('Sizi bekliyor', waiting), ...section('Çalışıyor', running), ...section('Hata verdi', failed), ...section('Yeni bitti', fresh, seeAll), ...previousRows];
  $('list').replaceChildren(...(nodes.length ? nodes : [el('p', { class: 'empty' },
    !loaded ? 'Oturumlar yükleniyor…' : !projects.length ? 'İzlemek istediğiniz projenin klasörünü ekleyin.' : searching ? 'Bu filtrelere uyan oturum yok.' : 'Henüz oturum yok. “Yeni oturum” ile başlatabilirsiniz.',
    loaded && !projects.length && el('div', {}, el('button', { type: 'button', onclick: () => $('add').click() }, icon('folder-plus'), 'Proje ekle')))]));
  if (focused) $('list').querySelector(`[data-id="${CSS.escape(focused)}"]`)?.focus();
}

/* Seçili oturum */

const current = () => sessions.find((s) => s.id === selected);

async function select(id) {
  hideCard();
  if (selected === id) return;
  selected = id;
  readAlerts.add(id);
  store.write('panel-read-alerts', [...readAlerts]);
  const selectedSession = sessions.find((session) => session.id === id);
  if (selectedSession) selectedSession.alert = false;
  writing = null;
  markViewed(sessions.filter((s) => s.id === id));
  messages = [];
  messagesLoaded = false;
  detailSignature = '';
  renderDetail();
  insets();
  universe?.select(id);
  renderList();
  await loadMessages();
  const log = $('log');
  if (log) log.scrollTop = log.scrollHeight;
}

function close() {
  const id = selected;
  selected = null;
  $('detail').hidden = true;
  $('detail-resizer').hidden = true;
  $('detail').replaceChildren();
  insets();
  universe?.select(null);
  renderList();
  $('list').querySelector(`[data-id="${CSS.escape(id || '')}"]`)?.focus();
}

async function stop(s) {
  if (await ask('Oturum durdurulsun mu?', `“${s.title}” şu anki işini yarıda keser. Konuşma kalır, sonra yeni komutla sürdürebilirsiniz.`, 'Durdur')) {
    act('stop', { id: s.id }, 'Oturum durduruldu');
  }
}

async function retrySession(session) {
  const lastUser = [...messages].reverse().find((message) => message.role === 'user');
  if (!lastUser?.text?.trim()) return toast('Yeniden gönderilecek kullanıcı komutu bulunamadı', true);
  const fallback = fallbackModels[session.id];
  const choice = fallback || (session.provider && session.model ? { provider: session.provider, model: session.model } : null);
  const sent = await act('prompt', { id: session.id, text: lastUser.text, ...(choice ? choice : {}) }, 'Oturum aynı komutla yeniden başlatıldı');
  if (sent) setTimeout(loadMessages, 500);
}

async function send(id, box) {
  const text = box.value.trim();
  if (!text || box.disabled) return;
  box.disabled = true;
  const sent = await act('prompt', { id, text }, 'Komut gönderildi');
  box.disabled = false;
  if (sent) {
    playEffect('send');
    box.value = '';
    drafts.delete(id);
    setTimeout(loadMessages, 500);
  }
  box.focus();
}

function openWorkspace(session) {
  $('workspace-dialog').dataset.sessionId = session.id;
  const meta = sessionMeta[session.id] || {};
  $('workspace-title').value = meta.title || session.title;
  $('workspace-tags').value = (meta.tags || []).join(', ');
  $('workspace-note').value = meta.note || '';
  $('workspace-dialog').showModal();
}

async function openSessionModel(session, fallback = false) {
  $('model-session-name').textContent = session.title;
  if (!models.length) {
    try { models = await request('/api/models'); } catch (error) { return toast(error.message, true); }
  }
  if (!models.length) return toast('Kullanılabilir model bulunamadı', true);
  const choice = (fallback && fallbackModels[session.id]) || session;
  $('model-info').textContent = fallback ? 'Bu model yalnızca “Tekrar dene” ile kullanılır.' : 'Değişiklik OpenCode’a kaydedilir ve sonraki model çağrısında uygulanır.';
  $('model-save').textContent = fallback ? 'Yedek modeli kaydet' : 'Modeli değiştir';
  $('model-error').textContent = '';
  const providers = [...new Set(models.map((m) => m.provider))].sort((a, b) => a.localeCompare(b));
  $('model-provider').replaceChildren(...providers.map((provider) => el('option', { value: provider, selected: provider === choice.provider }, provider)));
  const fill = () => {
    const provider = $('model-provider').value;
    const options = models.filter((m) => m.provider === provider);
    $('model-model').replaceChildren(...options.map((model) => el('option', { value: model.id, selected: model.id === choice.model }, model.name || model.id)));
  };
  fill();
  $('model-provider').onchange = fill;
  $('model-dialog').showModal();
  $('model-dialog').dataset.sessionId = session.id;
  $('model-dialog').dataset.fallback = String(fallback);
}

/* Ajanın soruları */

function fieldNode(field, formId, values, changed) {
  const { key, type } = field;
  const name = `${formId}-${key}`;
  const heading = [field.title && el('b', {}, field.title), field.description && field.description !== field.title && el('span', {}, field.description)];
  if (type === 'external') {
    const safe = /^https?:\/\//i.test(field.url);
    return el('div', { class: 'field' }, heading, safe
      ? el('a', { href: field.url, target: '_blank', rel: 'noopener noreferrer' }, field.url) : el('code', {}, field.url));
  }
  if (field.default !== undefined) values[key] = field.default;
  const options = type === 'boolean' ? [{ value: true, label: 'Evet' }, { value: false, label: 'Hayır' }] : field.options;
  if (!options?.length) {
    const input = el('input', {
      type: type === 'string' ? 'text' : 'number', step: type === 'number' ? 'any' : null,
      placeholder: field.placeholder, maxlength: field.maxLength, value: field.default,
      oninput: () => { values[key] = input.value; changed(); },
    });
    return el('label', { class: 'field' }, heading, input);
  }
  const many = type === 'multiselect';
  const boxes = [];
  const read = () => {
    const picked = boxes.filter(({ box }) => box.checked).map(({ value }) => (typeof value === 'function' ? value() : value)).filter((v) => v !== '');
    values[key] = many ? picked : picked[0];
    changed();
  };
  const choice = (value, checked, ...content) => {
    const box = el('input', { type: many ? 'checkbox' : 'radio', name, checked, onchange: read });
    boxes.push({ box, value });
    return el('label', { class: 'choice' }, box, el('span', {}, ...content));
  };
  const chosen = (value) => (many ? field.default?.includes(value) : field.default === value);
  const rows = options.map((o) => choice(o.value, chosen(o.value), el('b', {}, o.label), o.description && el('small', {}, o.description)));
  if (field.custom) {
    const text = el('input', {
      type: 'text', placeholder: 'Kendi yanıtınızı yazın', 'aria-label': 'Kendi yanıtınız',
      oninput: () => { boxes.at(-1).box.checked = Boolean(text.value.trim()); read(); },
    });
    rows.push(choice(() => text.value.trim(), false, text));
    text.addEventListener('focus', () => { if (!many) { boxes.at(-1).box.checked = true; read(); } });
  }
  return el('fieldset', { class: 'field' }, el('legend', {}, heading, many && el('small', {}, 'Birden fazla seçebilirsiniz')), rows);
}

function questionNode(id, form) {
  if (questions.has(form.id)) return questions.get(form.id);
  const values = {};
  const error = el('p', { class: 'error', role: 'alert', hidden: true });
  const nodes = new Map();
  const changed = () => {
    const shown = visibleFields(form.fields, values);
    for (const [field, node] of nodes) node.hidden = field.hidden || !shown.includes(field);
    error.hidden = true;
  };
  for (const field of form.fields) nodes.set(field, fieldNode(field, form.id, values, changed));
  const reply = async (name, body, done) => {
    const buttons = node.querySelectorAll('button');
    for (const b of buttons) b.disabled = true;
    await act(name, { id, form: form.id, ...body }, done);
    for (const b of buttons) b.disabled = false;
  };
  const node = el('form', {
    class: 'approval question',
    onsubmit: (e) => {
      e.preventDefault();
      const result = buildAnswer(form.fields, values);
      error.textContent = result.error || '';
      error.hidden = !result.error;
      if (!result.error) reply('answer', { answer: result.answer }, 'Yanıtınız gönderildi');
    },
  },
  form.title && el('h3', {}, form.title), ...nodes.values(), error,
  el('div', { class: 'row end' },
    el('button', { type: 'button', onclick: () => reply('dismiss', {}, 'Soru yanıtsız kapatıldı') }, 'Yanıtlamadan geç'),
    el('button', { class: 'primary' }, icon('send'), 'Yanıtla')));
  changed();
  questions.set(form.id, node);
  return node;
}

function renderDetail() {
  const s = current();
  if (!s) {
    if (selected && loaded) { close(); toast('Seçili oturum artık yok'); }
    return;
  }
  const signature = JSON.stringify([s.id, s.title, s.status, s.live, s.approvals, s.forms.map((f) => f.id), s.provider, s.model, compact.format(s.tokens)]);
  if (signature === detailSignature) return renderLog();
  detailSignature = signature;
  const focused = document.activeElement?.closest('.question') ? document.activeElement : null;
  const typing = document.activeElement?.id === 'prompt';
  const log = $('log')?.dataset.session === s.id ? $('log') : el('div', { id: 'log', class: 'log', 'data-session': s.id, tabindex: '0', 'aria-label': 'Konuşma' });
  const scroll = log.scrollTop;
  const area = el('textarea', {
    id: 'prompt', rows: '1', 'aria-label': 'Komut', placeholder: s.live ? 'Çalışırken yönlendirin (Ctrl+Enter)' : 'Komut yazın (Ctrl+Enter)',
    oninput: () => drafts.set(s.id, area.value),
    onkeydown: (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(s.id, area); } },
  });
  area.value = drafts.get(s.id) || '';
  const fact = (name, text, title) => text && el('span', { title }, icon(name), text);
  $('detail').replaceChildren(
    el('div', { class: 'head' },
      el('div', { class: 'top' },
        el('div', {}, el('h2', {}, sessionMeta[s.id]?.title || s.title), el('span', { class: `status ${s.status}` }, icon(statusIcon(s)), STATUS[s.status])),
        el('div', { class: 'row' },
          el('button', { type: 'button', class: 'icon-only', title: pinned.has(s.id) ? 'Sabit oturumu kaldır' : 'Oturumu sabitle', 'aria-pressed': String(pinned.has(s.id)), onclick: () => togglePin(s.id) }, icon('sparkles')),
          el('button', { type: 'button', class: 'icon-only', title: 'Oturumu dışa aktar', onclick: () => openExport(s) }, icon('file-text')),
          el('button', { type: 'button', class: 'icon-only', title: 'Oturum workspace', onclick: () => openWorkspace(s) }, icon('bot')),
          el('button', { type: 'button', class: 'icon-only', title: 'Kapat', 'aria-label': 'Oturum panelini kapat', onclick: close }, icon('x')))),
      el('div', { class: 'model-switcher', 'aria-label': 'Oturum modeli' },
        el('button', { type: 'button', class: 'model-select-button', title: 'Modeli değiştir', onclick: () => openSessionModel(s) }, icon('sparkles'), el('span', {}, [s.provider, s.model].filter(Boolean).join(' / ') || 'Model seç'))),
      el('div', { class: 'facts' },
        fact('folder', s.cwd, 'Klasör'),
        fact('bot', s.agent, 'Ajan'),
        fact('orbit', s.tokens ? `${compact.format(s.tokens)} token` : null, 'Önbellek dahil toplam'),
        fact('coins', s.cost ? `$${s.cost.toFixed(s.cost < 1 ? 3 : 2)}` : null, 'Maliyet')),
      el('div', { class: 'row' },
        el('button', { type: 'button', onclick: () => act('terminal', { id: s.id }, 'Terminal açıldı') }, icon('terminal'), 'Terminalde aç'),
        el('button', { type: 'button', onclick: () => openSchedule(projectOf(s.id), s) }, icon('calendar-clock'), 'İş zamanla'),
        s.status === 'failed' && el('button', { type: 'button', class: 'danger', onclick: () => retrySession(s) }, icon('refresh-cw'), 'Tekrar dene'),
        s.status === 'failed' && el('button', { type: 'button', onclick: () => openSessionModel(s, true) }, icon('sparkles'), 'Fallback model'),
        s.live && el('button', { type: 'button', class: 'danger', onclick: () => stop(s) }, icon('square'), 'Durdur'))),
    el('div', {},
      s.approvals.map((a) => el('div', { class: 'approval' },
        el('p', {}, icon('shield-check'), el('span', {}, a.text)),
        el('div', { class: 'row end' },
          el('button', { type: 'button', onclick: () => act('approve', { id: s.id, request: a.id, allow: false }, 'Reddedildi') }, 'Reddet'),
          el('button', { type: 'button', class: 'primary', onclick: () => act('approve', { id: s.id, request: a.id, allow: true }, 'Bir kez izin verildi') }, 'Bir kez izin ver')))),
      s.forms.map((f) => questionNode(s.id, f))),
    log,
    el('div', { class: 'compose' }, area, el('button', { type: 'button', class: 'primary', onclick: () => send(s.id, area) }, icon('send'), 'Gönder')));
  $('detail').hidden = false;
  $('detail-resizer').hidden = false;
  log.scrollTop = scroll;
  if (typing) area.focus();
  else if (focused?.isConnected) focused.focus();
  renderLog();
}

function messageNode(m) {
  if (m.role === 'user') return el('div', { class: 'msg user' }, icon('user'), el('p', {}, m.text));
  if (m.role === 'assistant') return el('div', { class: 'msg' }, markdown(m.text));
  return el('details', { class: `call ${m.status || ''}` },
    el('summary', {}, icon(actionIcon(m.name)), el('span', {}, el('b', {}, m.name), ` ${m.summary || ''}`)),
    m.input && m.input !== m.summary && el('pre', {}, m.input),
    m.text && el('pre', {}, m.text));
}

function renderLog() {
  const log = $('log');
  if (!log) return;
  if (!messages.length && !writing) return void log.replaceChildren(el('p', { class: 'empty' }, messagesLoaded ? 'Bu oturumda gösterilecek mesaj yok.' : 'Konuşma yükleniyor…'));
  const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  const old = new Map([...log.children].map((n) => [n.dataset.id, n]));
  const nodes = messages.map((m) => {
    const version = `${m.status}|${m.text.length}|${m.summary || ''}`;
    const known = old.get(m.id);
    if (known?.dataset.version === version) return known;
    const node = messageNode(m);
    node.dataset.id = m.id;
    node.dataset.version = version;
    if (known?.open) node.open = true;
    return node;
  });
  // Unchanged nodes stay in place, so text selection and open calls survive polling.
  if (writing) {
    const live = el('div', { class: 'msg writing' }, markdown(writing.text));
    live.dataset.id = 'writing';
    nodes.push(live);
  }
  if (nodes.length !== log.children.length || nodes.some((n, i) => n !== log.children[i])) {
    const top = log.scrollTop;
    log.replaceChildren(...nodes);
    log.scrollTop = atEnd ? log.scrollHeight : top;
  }
}

/** One read at a time; changes that arrive meanwhile lead to one more. */
async function loadMessages() {
  if (loadMessages.busy === selected) { loadMessages.again = true; return; }
  const id = selected;
  if (!id) return;
  loadMessages.busy = id;
  loadMessages.again = false;
  const at = current()?.updatedAt;
  try {
    const next = await request(`/api/messages?id=${encodeURIComponent(id)}`);
    if (id !== selected) return;
    messages = next.messages;
    writing = next.writing;
    messagesLoaded = true;
    messagesAt = at;
    renderLog();
  } catch (error) {
    if (id === selected && !messages.length) $('log')?.replaceChildren(el('p', { class: 'empty error' }, error.message));
  } finally {
    if (loadMessages.busy === id) {
      loadMessages.busy = null;
      if (loadMessages.again && id === selected) loadMessages();
    }
  }
}

let paletteView = 'all';
let paletteSignature = '';

function highlightOption(option) {
  const list = $('palette-results');
  list.querySelector('[aria-selected=true]')?.setAttribute('aria-selected', 'false');
  option?.setAttribute('aria-selected', 'true');
  if (option) {
    $('palette-search').setAttribute('aria-activedescendant', option.id);
    option.scrollIntoView({ block: 'nearest' });
  } else $('palette-search').removeAttribute('aria-activedescendant');
}

function renderPalette(reset = false) {
  const query = $('palette-search').value.toLocaleLowerCase('tr').trim();
  const items = [];
  for (const project of projects) {
    if (paletteView === 'all' && `${project.label} proje`.toLocaleLowerCase('tr').includes(query)) {
      items.push({ key: `p:${project.id}`, title: project.label, detail: 'Proje', glyph: 'folder', status: 'project', project });
    }
    for (const s of project.sessions) {
      if (paletteView === 'inbox' && !inboxPriority(s)) continue;
      if (paletteView === 'satellite' && !s.parentID) continue;
      if (['waiting', 'running'].includes(paletteView) && s.status !== paletteView) continue;
      const meta = sessionMeta[s.id];
      if (!matchesSession(s, project.label, meta, query)) continue;
      const state = s.approvals.length ? 'İzin bekliyor' : s.forms.length ? 'Soru var' : STATUS[s.status];
      items.push({ key: `s:${s.id}`, title: meta?.title || s.title, status: s.status, glyph: statusIcon(s), session: s,
        detail: [state, project.label, timeOf(s), s.model].filter(Boolean).join(' · ') });
    }
  }
  if (paletteView !== 'all') items.sort(({ session: a }, { session: b }) =>
    (paletteView === 'inbox' && inboxPriority(a) - inboxPriority(b)) || b.updatedAt - a.updatedAt);
  const signature = JSON.stringify(items.map(({ key, title, detail, glyph, status }) => [key, title, detail, glyph, status]));
  if (!reset && signature === paletteSignature) return;
  paletteSignature = signature;
  const list = $('palette-results');
  const active = !reset && list.querySelector('[aria-selected=true]')?.dataset.key;
  const options = items.map((item, index) => el('button', {
    type: 'button', id: `option-${index}`, class: 'palette-item', role: 'option', tabindex: '-1', 'data-key': item.key,
    onclick: () => {
      $('palette').close();
      if (item.project) openProject(projects.find((p) => p.id === item.project.id));
      else select(item.session.id);
    },
  }, el('span', { class: `palette-icon ${item.status}` }, icon(item.glyph)),
  el('span', {}, el('b', {}, item.title), el('small', {}, item.detail))));
  list.replaceChildren(...(options.length ? options : [el('p', { class: 'empty' },
    query ? 'Eşleşme bulunamadı.' : paletteView === 'inbox' ? 'Bekleyen istek veya okunmamış sonuç yok.' : 'Bu görünümde oturum yok.')]));
  highlightOption(options.find((node) => node.dataset.key === active) || options[0]);
}

function openPalette(view) {
  paletteView = view;
  if (!$('palette').open) {
    $('palette-search').value = '';
    $('palette').showModal();
  }
  for (const button of $('palette-views').children) button.setAttribute('aria-pressed', String(button.dataset.view === view));
  renderPalette(true);
  $('palette-search').focus();
}

$('inbox').onclick = () => openPalette('inbox');
$('quick-open').onclick = () => openPalette('all');
$('palette-close').onclick = () => $('palette').close();
for (const button of document.querySelectorAll('button[data-view]')) button.onclick = () => openPalette(button.dataset.view);
$('palette-search').addEventListener('input', () => renderPalette(true));
$('palette-search').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.isComposing) {
    event.preventDefault();
    $('palette-form').requestSubmit();
    return;
  }
  if (!['ArrowUp', 'ArrowDown'].includes(event.key) || event.isComposing) return;
  event.preventDefault();
  const list = $('palette-results');
  const active = list.querySelector('[aria-selected=true]');
  if (!active) return;
  highlightOption(event.key === 'ArrowDown' ? active.nextElementSibling || list.firstElementChild
    : active.previousElementSibling || list.lastElementChild);
});
$('palette-form').addEventListener('submit', (event) => {
  event.preventDefault();
  $('palette-results').querySelector('[aria-selected=true]')?.click();
});
document.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && !document.querySelector('dialog[open]')) {
    event.preventDefault();
    openPalette('all');
  }
});

/* Pencereler */

async function submitting(form, errorNode, work) {
  const button = form.querySelector('button.primary');
  button.disabled = true;
  errorNode.hidden = true;
  try {
    await work();
    form.closest('dialog').close();
  } catch (error) {
    errorNode.textContent = error.message;
    errorNode.hidden = false;
  } finally {
    button.disabled = false;
  }
}

$('add').addEventListener('click', () => { $('add-error').hidden = true; $('add-cwd').value = ''; $('add-dialog').showModal(); });
$('add-form').addEventListener('submit', (event) => {
  event.preventDefault();
  submitting(event.target, $('add-error'), async () => {
    const { cwd } = await request('/api/folder', { cwd: $('add-cwd').value.trim().replace(/^"|"$/g, '') });
    const id = projectId(cwd);
    const known = added.some((x) => projectId(x) === id);
    if (known && !hidden.includes(id)) throw new Error('Bu proje zaten ekli');
    await saveProjects({ added: known ? added : [...added, cwd], hidden: hidden.filter((x) => x !== id) });
    render();
    toast('Proje evrene eklendi');
  });
});

let models = [];
function fillModels() {
  const list = models.filter((m) => m.provider === $('c-provider').value);
  $('models').replaceChildren(...list.map((m) => el('option', { value: m.id }, m.name)));
  $('c-model').value = '';
  $('c-model').required = Boolean($('c-provider').value);
  $('c-model').disabled = !$('c-provider').value;
}

function togglePin(id) {
  if (pinned.has(id)) pinned.delete(id); else pinned.add(id);
  store.write('panel-pinned-sessions', [...pinned]);
  listSignature = '';
  detailSignature = '';
  renderList();
  renderDetail();
}

function openExport(session) {
  $('export-dialog').dataset.sessionId = session.id;
  $('export-dialog').dataset.sessionTitle = session.title;
  $('export-dialog').showModal();
}

$('export-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const dialog = $('export-dialog');
  const id = dialog.dataset.sessionId;
  const title = dialog.dataset.sessionTitle || 'oturum';
  const format = $('export-format').value;
  let data;
  try { data = await request(`/api/messages?id=${encodeURIComponent(id)}`); }
  catch (error) { toast(error.message, true); return; }
  const safeTitle = title.replace(/[\\/:*?"<>|]/g, '-').slice(0, 80);
  let content;
  let mime;
  if (format === 'json') {
    content = JSON.stringify({ session: id, title, messages: data.messages }, null, 2);
    mime = 'application/json';
  } else {
    content = `# ${title}\n\n` + data.messages.map((m) => m.role === 'tool' ? `## ${m.name || 'Araç'}\n\n${m.text || m.summary || ''}` : `## ${m.role === 'user' ? 'Kullanıcı' : 'Ajan'}\n\n${m.text || ''}`).join('\n\n');
    mime = 'text/markdown';
  }
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const link = el('a', { href: url, download: `${safeTitle}.${format === 'json' ? 'json' : 'md'}` });
  link.click();
  URL.revokeObjectURL(url);
  dialog.close();
});

let createTask = null; // the queue item the open dialog starts

/** A model the project has used; without one OpenCode may pick a model the account cannot use. */
function useProjectModel(cwd) {
  const known = projects.find((p) => p.cwd === cwd)?.sessions.filter((s) => !s.parentID && s.provider && s.model).sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (!known || ![...$('c-provider').options].some((o) => o.value === known.provider)) return;
  $('c-provider').value = known.provider;
  fillModels();
  $('c-model').value = known.model;
}

async function openCreate(cwd, task = null) {
  if (createTask && !task) $('c-text').value = '';
  createTask = task;
  $('create-title').textContent = task ? 'Sıradaki işi başlat' : 'Yeni oturum';
  $('c-cwd').readOnly = Boolean(task);
  if (task) $('c-text').value = [task.title, task.detail].filter(Boolean).join('\n\n');
  $('c-error').hidden = true;
  $('c-template').replaceChildren(el('option', { value: '' }, 'Şablon seçilmedi'), ...templates.map((template, i) => el('option', { value: String(i) }, template.name)));
  const only = filter.size === 1 ? projects.find((p) => filter.has(p.id)) : null;
  $('c-cwd').value = cwd || current()?.cwd || only?.cwd || $('c-cwd').value;
  $('folders').replaceChildren(...projects.map((p) => el('option', { value: p.cwd })));
  $('create').showModal();
  if ($('c-provider').options.length) return void (task && useProjectModel(cwd));
  $('c-provider').replaceChildren(el('option', { value: '' }, 'OpenCode varsayılanı'));
  fillModels();
  try { models = await request('/api/models'); } catch (error) { toast(error.message, true); }
  const providers = [...new Set(models.map((m) => m.provider))].sort((a, b) => (b === 'openrouter') - (a === 'openrouter') || a.localeCompare(b));
  $('c-provider').append(...providers.map((p) => el('option', { value: p }, p)));
  if (task && createTask === task) useProjectModel(cwd);
}

$('c-template').addEventListener('change', () => {
  const template = templates[Number($('c-template').value)];
  if (!template) return;
  $('c-cwd').value = template.cwd || $('c-cwd').value;
  $('c-provider').value = template.provider || '';
  fillModels();
  $('c-model').value = template.model || '';
  $('c-text').value = template.text || '';
});

$('new').addEventListener('click', () => openCreate());
$('workspace-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const id = $('workspace-dialog').dataset.sessionId;
  if (!id) return;
  sessionMeta[id] = {
    title: $('workspace-title').value.trim() || sessions.find((s) => s.id === id)?.title || 'Adsız oturum',
    tags: $('workspace-tags').value.split(',').map((tag) => tag.trim()).filter(Boolean),
    note: $('workspace-note').value,
  };
  store.write('panel-session-meta', sessionMeta);
  $('workspace-dialog').close();
  detailSignature = '';
  renderDetail();
  renderList();
  toast('Oturum workspace bilgisi kaydedildi');
});

$('model-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const id = $('model-dialog').dataset.sessionId;
  const provider = $('model-provider').value;
  const model = $('model-model').value;
  if (!id || !provider || !model || $('model-save').disabled) return;
  const fallback = $('model-dialog').dataset.fallback === 'true';
  $('model-save').disabled = true;
  $('model-error').textContent = '';
  try {
    const choice = { provider, model };
    if (fallback) {
      fallbackModels[id] = choice;
      store.write('panel-fallback-models', fallbackModels);
    } else {
      await request('/api/model', { id, provider, model });
      const session = sessions.find((s) => s.id === id);
      if (session) Object.assign(session, choice);
      render();
    }
    if ($('model-dialog').dataset.sessionId === id) $('model-dialog').close();
    playEffect('done');
    toast(fallback ? `Yedek model kaydedildi: ${provider}/${model}` : `OpenCode modeli değişti: ${provider}/${model}`);
  } catch (error) {
    if ($('model-dialog').open && $('model-dialog').dataset.sessionId === id) $('model-error').textContent = error.message;
    else toast(error.message, true);
  } finally { $('model-save').disabled = false; }
});

$('c-template-save').addEventListener('click', () => {
  const name = $('c-template-name').value;
  if (!name?.trim()) {
    $('c-template-name').focus();
    toast('Şablon adı yazın', true);
    return;
  }
  templates.push({ name: name.trim(), cwd: $('c-cwd').value.trim(), provider: $('c-provider').value, model: $('c-model').value.trim(), text: $('c-text').value });
  store.write('panel-session-templates', templates);
  $('c-template').replaceChildren(el('option', { value: '' }, 'Şablon seçilmedi'), ...templates.map((template, i) => el('option', { value: String(i) }, template.name)));
  $('c-template').value = String(templates.length - 1);
  $('c-template-name').value = '';
  toast('Oturum şablonu kaydedildi');
});

$('c-provider').addEventListener('change', fillModels);
$('create-form').addEventListener('submit', (event) => {
  event.preventDefault();
  submitting(event.target, $('c-error'), async () => {
    const provider = $('c-provider').value || undefined;
    const { id } = await request('/api/create', { cwd: $('c-cwd').value.trim(), text: $('c-text').value, provider, model: provider && $('c-model').value.trim(), task: createTask?.id });
    $('c-text').value = '';
    await refresh();
    const home = removed.find((p) => p.sessions.some((s) => s.id === id));
    if (home) await restoreProject(home); // a session started here must be visible
    toast('Oturum başladı');
    if (sessions.some((s) => s.id === id)) select(id);
  });
});
for (const button of document.querySelectorAll('[data-close]')) button.addEventListener('click', () => button.closest('dialog').close());

function setScope(id) {
  filter.clear();
  if (id) filter.add(id);
  store.write('panel-filter', [...filter]);
  if (selected && id && projectOf(selected)?.id !== id) close();
  render();
  $('list').scrollTop = $('plan-pane').scrollTop = 0;
  if (id) universe?.focusProject(id);
}
$('scope').addEventListener('change', () => setScope($('scope').value));
$('all').addEventListener('click', () => { setScope(''); $('scope').focus(); });
function updateSearch() {
  renderList();
  $('list').scrollTop = 0;
}
$('search').addEventListener('input', updateSearch);
$('toggle-filters').addEventListener('click', () => {
  const filters = $('session-filters');
  filters.hidden = !filters.hidden;
  $('toggle-filters').setAttribute('aria-expanded', String(!filters.hidden));
});
$('expand-nav').addEventListener('click', () => {
  const expanded = $('nav').classList.toggle('expanded');
  $('expand-nav').setAttribute('aria-expanded', String(expanded));
  $('expand-nav').setAttribute('aria-label', expanded ? 'Paneli daralt' : 'Paneli genişlet');
});
historyDays.addEventListener('change', () => {
  store.write('panel-history-days', Number(historyDays.value));
  sessions = recentSessions(allSessions, Number(historyDays.value), pinned);
  if (selected && !current()) close();
  render();
  $('list').scrollTop = 0;
});
for (const select of sessionFilters) select.addEventListener('change', updateSearch);
$('reset-search').addEventListener('click', () => {
  $('search').value = '';
  for (const select of sessionFilters) select.value = '';
  updateSearch();
  $('search').focus();
});
$('fit').addEventListener('click', () => { if (selected) close(); else universe?.fit(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && card.id) return hideCard();
  if (e.key === 'Escape' && selected && !document.querySelector('dialog[open]')) close();
});

/* MCP bağlantıları */

let mcpRows = [];
const mcpHealth = store.read('panel-mcp-health', {});
function renderMcp() {
  for (const mcp of mcpRows) {
    const health = mcpHealth[mcp.name] || { failures: 0 };
    if (mcp.status === 'connected') {
      health.lastSuccess = Date.now();
      health.failures = 0;
    } else if (mcp.status === 'failed') {
      health.failures = (health.failures || 0) + 1;
      health.lastFailure = Date.now();
    }
    mcpHealth[mcp.name] = health;
  }
  store.write('panel-mcp-health', mcpHealth);
  const connected = mcpRows.filter((m) => m.status === 'connected').length;
  const failed = mcpRows.filter((m) => m.status === 'failed').length;
  $('connections-count').textContent = `${connected}/${mcpRows.length} bağlı`;
  $('connections').dataset.state = failed ? 'failed' : connected ? 'connected' : 'idle';
  $('connections-popover').replaceChildren(...mcpRows.map((m) => el('div', { class: `mcp-row ${m.status}` },
    el('span', { class: 'mcp-dot' }),
    el('div', {}, el('b', {}, m.name), el('small', { title: m.error || '' }, [m.error, mcpHealth[m.name]?.failures ? `${mcpHealth[m.name].failures} ardışık hata` : null, mcpHealth[m.name]?.lastSuccess ? `Son başarılı: ${span(Date.now() - mcpHealth[m.name].lastSuccess)} önce` : null].filter(Boolean).join(' · '))),
    el('div', { class: 'mcp-actions' },
      el('span', { class: 'mcp-state' }, m.status === 'connected' ? 'Bağlı' : m.status === 'failed' ? 'Hatalı' : m.status === 'disabled' ? 'Kapalı' : m.status),
      m.status === 'failed' && el('button', { type: 'button', class: 'link', onclick: () => openMcpConfig() }, 'Config’i aç')))),
    el('button', { type: 'button', class: 'link mcp-refresh', onclick: () => loadMcp() }, icon('refresh-cw'), 'Durumları yenile'));
}
async function loadMcp() {
  $('connections').disabled = true;
  try { mcpRows = await request('/api/mcp'); renderMcp(); }
  catch (error) { $('connections-count').textContent = 'MCP okunamadı'; $('connections').dataset.state = 'failed'; }
  finally { $('connections').disabled = false; }
}
async function openMcpConfig() {
  try {
    const result = await request('/api/open-config', { scope: 'opencode' });
    toast(`Config açıldı: ${result.path}`);
  } catch (error) { toast(error.message, true); }
}
$('connections').addEventListener('click', (event) => {
  event.stopPropagation();
  const popover = $('connections-popover');
  popover.hidden = !popover.hidden;
  if (!popover.hidden) loadMcp();
});
for (const element of [document, ...document.querySelectorAll('.nav')]) {
  element.addEventListener('click', () => { $('connections-popover').hidden = true; });
}

/* Bildirimler */

async function markViewed(list) {
  const ids = list.filter((s) => s.unseen).map((s) => s.id);
  if (!ids.length) return;
  try { await request('/api/viewed', { ids }); refresh(); } catch (error) { toast(error.message, true); }
}

const notifying = () => 'Notification' in window && Notification.permission === 'granted' && store.read('panel-notify', false);

function renderNotify() {
  const on = notifying();
  const label = on ? 'Bildirimler açık' : 'Bildirimleri aç';
  $('notify').replaceChildren(icon(on ? 'bell-ring' : 'bell-off'));
  $('notify').title = label;
  $('notify').setAttribute('aria-label', 'İş bitince bildirim');
  $('notify').setAttribute('aria-pressed', String(on));
}
$('notify').addEventListener('click', async () => {
  if (notifying()) {
    store.write('panel-notify', false);
    toast('Bildirimler kapatıldı');
  } else if (!('Notification' in window) || (await Notification.requestPermission()) !== 'granted') {
    toast('Tarayıcı bildirime izin vermiyor. Adres çubuğundaki site ayarlarından bildirimlere izin verin.', true);
  } else {
    store.write('panel-notify', true);
    toast('Bildirimler açıldı. İş bitince, hata verince ya da soru sorunca haber verilecek.');
  }
  renderNotify();
});
renderNotify();

// Short UI sounds, generated locally after a user gesture unlocks Web Audio.
let audio;
function unlockAudio() {
  if (!window.AudioContext || notificationSettings.sound === false) return;
  try {
    audio ??= new AudioContext();
    if (audio.state === 'suspended') audio.resume().catch(() => {});
  } catch { /* Sound is optional. */ }
}
document.addEventListener('pointerdown', unlockAudio, { passive: true });
document.addEventListener('keydown', unlockAudio);
const effects = {
  send: [320, 680, .09],
  done: [660, 990, .2],
  waiting: [980, 580, .25],
  failed: [230, 95, .28],
};
function playEffect(kind, previewVolume) {
  const preview = previewVolume !== undefined;
  if (!preview && (notificationSettings.sound === false || inQuietHours())) return;
  const volume = previewVolume ?? notificationSettings.volume ?? 35;
  if (!volume) return;
  try {
    if (preview && !audio) audio = new AudioContext();
    if (!audio) return;
    if (preview && audio.state === 'suspended') audio.resume().catch(() => { $('sound-error').textContent = 'Tarayıcı sesi engelledi.'; });
    const [start, end, duration] = effects[kind];
    const now = audio.currentTime;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = kind === 'failed' ? 'triangle' : 'sine';
    osc.frequency.setValueAtTime(start, now);
    osc.frequency.exponentialRampToValueAtTime(end, now + duration);
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(.0016 * volume, now + .009);
    gain.gain.exponentialRampToValueAtTime(.0001, now + duration);
    osc.connect(gain).connect(audio.destination);
    osc.start(now);
    osc.stop(now + duration);
  } catch {
    if (preview) $('sound-error').textContent = 'Bu tarayıcıda ses çalınamadı.';
  }
}

function inQuietHours() {
  const now = new Date();
  const value = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const start = notificationSettings.quietStart;
  const end = notificationSettings.quietEnd;
  if (!start || !end) return false;
  return start <= end ? value >= start && value < end : value >= start || value < end;
}
$('sound-volume').oninput = () => { $('sound-level').value = `%${$('sound-volume').value}`; };
$('sound-preview').onclick = () => {
  $('sound-error').textContent = '';
  playEffect('done', Number($('sound-volume').value));
};
$('notify-settings-open').addEventListener('click', () => {
  $('sound-error').textContent = '';
  $('sound-enabled').checked = notificationSettings.sound !== false;
  $('sound-volume').value = notificationSettings.volume ?? 35;
  $('sound-volume').oninput();
  $('notify-errors').checked = notificationSettings.errors !== false;
  $('notify-waiting').checked = notificationSettings.waiting !== false;
  $('notify-done').checked = notificationSettings.done !== false;
  $('notify-quiet-start').value = notificationSettings.quietStart || '22:00';
  $('notify-quiet-end').value = notificationSettings.quietEnd || '08:00';
  $('notify-settings').showModal();
});
$('notify-settings-form').addEventListener('submit', (event) => {
  event.preventDefault();
  notificationSettings.errors = $('notify-errors').checked;
  notificationSettings.waiting = $('notify-waiting').checked;
  notificationSettings.done = $('notify-done').checked;
  notificationSettings.sound = $('sound-enabled').checked;
  notificationSettings.volume = Number($('sound-volume').value);
  unlockAudio();
  notificationSettings.quietStart = $('notify-quiet-start').value;
  notificationSettings.quietEnd = $('notify-quiet-end').value;
  store.write('panel-notification-settings', notificationSettings);
  $('notify-settings').close();
  toast('Bildirim ayarları kaydedildi');
});

$('snapshot-export').addEventListener('click', () => {
  const project = projects.find((p) => p.id === selectedProjectId);
  if (!project) return toast('Önce bir proje seçin', true);
  const rows = snapshots.filter((snapshot) => snapshot.projectId === project.id);
  const content = `# ${project.label} Snapshot\n\n` + (rows.length ? rows.map((snapshot) => `## ${snapshot.title}\n\n- Durum: ${snapshot.status}\n- Model: ${snapshot.provider ? `${snapshot.provider}/${snapshot.model}` : 'Bilinmiyor'}\n- Token: ${snapshot.tokens}\n- Maliyet: $${snapshot.cost.toFixed(snapshot.cost < 1 ? 3 : 2)}\n- Son activity: ${snapshot.activity || '-'}\n- Tarih: ${new Date(snapshot.at).toLocaleString('tr')}`).join('\n\n') : '_Henüz snapshot yok._');
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = el('a', { href: url, download: `${project.label.replace(/[^\w.-]+/g, '-')}-snapshot.md` });
  link.click();
  URL.revokeObjectURL(url);
});

function captureSnapshot(session) {
  const project = projectOf(session.id);
  if (!project || (session.status !== 'done' && session.status !== 'failed')) return;
  const snapshot = {
    at: Date.now(), projectId: project.id, project: project.label, sessionId: session.id,
    title: session.title, status: session.status, outcome: session.outcome || null,
    provider: session.provider || null, model: session.model || null, tokens: session.tokens || 0,
    cost: session.cost || 0, activity: session.activity || '',
  };
  snapshots.unshift(snapshot);
  if (snapshots.length > 200) snapshots.length = 200;
  store.write('panel-project-snapshots', snapshots);
}

const HEADLINE = { done: 'Bitti', failed: 'Hata verdi', waiting: 'Sizi bekliyor' };
function announce(items) {
  let alertSound;
  for (const { kind, session: s } of items) {
    const project = projectOf(s.id);
    if (!project) continue; // removed from the panel
    if (kind === 'done' || kind === 'failed') captureSnapshot(s);
    const enabled = notificationSettings[kind === 'failed' ? 'errors' : kind] !== false;
    if (enabled && (!alertSound || kind === 'failed' || alertSound === 'done')) alertSound = kind;
    const watching = !document.hidden && document.hasFocus() && selected === s.id;
    if (watching) { markViewed([s]); continue; }
    const headline = `${HEADLINE[kind]}: ${s.title}`;
    toast(headline, kind === 'failed');
    if (!enabled || !notifying() || inQuietHours()) continue;
    const took = kind === 'waiting' || !s.busySince ? '' : `, ${span(s.finishedAt - s.busySince).replace('şimdi', '1 dakikadan kısa')} sürdü`;
    const note = new Notification(headline, { body: kind === 'waiting' ? s.activity : `${project.label}${took}`, tag: s.id, renotify: true, silent: true });
    note.onclick = () => { window.focus(); note.close(); select(s.id); };
  }
  if (alertSound) playEffect(alertSound);
}

/* Kalan hak */

const clock = new Intl.DateTimeFormat('tr', { hour: '2-digit', minute: '2-digit' });
const day = new Intl.DateTimeFormat('tr', { day: 'numeric', month: 'long' });
const when = (ms) => (new Date(ms).toDateString() === new Date().toDateString() ? `bugün ${clock.format(ms)}` : `${day.format(ms)} ${clock.format(ms)}`);
const amount = (m) => `%${Math.round(m.left)}`;

function renderLimits(list) {
  $('limits').hidden = !list.length;
  for (const provider of list) {
    const left = provider.meters.length ? Math.min(...provider.meters.map((m) => m.left)) : null;
    if (left == null) continue;
    const previous = limitHealth[provider.id];
    if (previous != null && previous > 10 && left <= 10) {
      toast(`${provider.name} limitine yaklaşılıyor: %${Math.round(left)} kaldı`, true);
      if (notifying()) new Notification(`Limit uyarısı: ${provider.name}`, { body: `%${Math.round(left)} kaldı. Alternatif model seçilebilir.` });
    }
    if (previous != null && previous <= 10 && left > 10) {
      toast(`${provider.name} limiti yenilendi: %${Math.round(left)}`);
      if (notifying()) new Notification(`Limit yenilendi: ${provider.name}`, { body: `%${Math.round(left)} kullanım hakkı tekrar erişilebilir.` });
    }
    limitHealth[provider.id] = left;
  }
  store.write('panel-limit-health', limitHealth);
  const tightest = list.flatMap((p) => p.meters.map((m) => ({ ...m, name: p.name }))).sort((a, b) => a.left - b.left)[0];
  $('limits-short').textContent = tightest ? `En az: ${tightest.name} ${amount(tightest)}` : '';
  $('limits-header').textContent = tightest ? `${tightest.name} ${amount(tightest)}` : 'Haklar';
  const silent = list.filter((p) => p.unsupported).map((p) => p.name);
  $('limits-list').replaceChildren(...list.filter((p) => !p.unsupported).map((p) => el('div', { class: 'provider' },
    el('b', {}, p.name),
    ...p.meters.map((m) => el('div', { class: `meter${m.left < 5 ? ' out' : m.left < 25 ? ' low' : ''}` },
      el('span', {}, m.label),
      el('progress', { max: 100, value: m.left, 'aria-label': `${p.name}, ${m.label}, kalan` }),
      el('span', { class: 'amount', title: 'Kalan' }, m.text || amount(m)),
      m.resetsAt && el('small', {}, `${when(m.resetsAt)} yenilenir`))),
    p.error ? el('p', { class: 'error' }, p.error)
      : p.loading && !p.meters.length ? el('p', {}, 'Soruluyor, bir dakika sürebilir…')
        : !p.meters.length && el('p', {}, 'Sınır bilgisi yok'),
    p.at && Date.now() - p.at > 15 * 60000 && el('p', {}, `${span(Date.now() - p.at)} önceki değer`))),
  tightest && tightest.left <= 10 && (() => {
    const target = current() || sessions.find((s) => s.status === 'running' || s.status === 'waiting');
    return target ? el('button', { type: 'button', class: 'primary limit-fallback', onclick: () => openSessionModel(target) }, icon('sparkles'), 'Alternatif model seç') : el('p', { class: 'hint' }, 'Alternatif model için önce bir oturum seçin');
  })(),
  silent.length > 0 && el('p', { class: 'hint' }, `${silent.join(' ve ')} kalan hak bilgisi vermiyor.`),
  el('button', { type: 'button', class: 'link', onclick: () => loadLimits(true) }, 'Yenile'));
}

async function loadLimits(force = false) {
  clearTimeout(loadLimits.timer);
  let pending = false;
  if (!document.hidden) {
    try {
      const list = await request(`/api/limits${force ? '?force' : ''}`);
      pending = list.some((p) => p.loading);
      renderLimits(list);
    } catch { /* the main refresh reports a lost server */ }
  }
  clearTimeout(loadLimits.timer);
  loadLimits.timer = setTimeout(loadLimits, pending ? 3000 : 60000);
}
$('limits').open = store.read('panel-limits', innerWidth > 760);
$('limits').addEventListener('toggle', () => store.write('panel-limits', $('limits').open));
$('limits-shortcut').addEventListener('click', (event) => {
  event.stopPropagation();
  $('connections-popover').hidden = true;
  $('limits').open = !$('limits').open;
  $('limits').scrollIntoView({ block: 'nearest' });
});

/* Yenileme */

function insets() {
  if (!universe) return;
  if (innerWidth <= 760) return universe.setInsets({ left: 0, right: 0, top: 0, bottom: innerHeight * 0.58 });
  const detail = $('detail').hidden ? 0 : $('detail').offsetWidth + 12;
  universe.setInsets({ left: $('nav').offsetWidth + 12, right: detail, top: 0, bottom: 44 });
}
addEventListener('resize', insets);
insets();

function renderSummary() {
  const rows = projects.flatMap((project) => project.sessions);
  const count = rows.filter(inboxPriority).length;
  $('inbox-count').textContent = String(count);
  $('inbox').classList.toggle('pending', count > 0);
  document.title = count ? `(${count}) Agent Panel` : 'Agent Panel';
  if ($('palette').open) renderPalette();
  const running = rows.filter((session) => session.status === 'running').length;
  const waiting = rows.filter((session) => session.status === 'waiting').length;
  const satellites = rows.filter((session) => session.parentID).length;
  const cost = rows.reduce((total, session) => total + (session.cost || 0), 0);
  $('working-summary').hidden = !rows.length;
  $('summary-running').textContent = String(running);
  $('summary-waiting').textContent = String(waiting);
  $('summary-satellites').textContent = String(satellites);
  $('summary-cost').textContent = cost ? `$${cost.toFixed(cost < 1 ? 3 : 2)}` : '$0';
}

function render() {
  const all = groupProjects(sessions, added);
  const open = new Set(sessions.flatMap((s) => s.forms.map((f) => f.id)));
  for (const id of questions.keys()) if (!open.has(id)) questions.delete(id);
  projects = all.filter((p) => !hidden.includes(p.id));
  for (const project of projects) for (const session of project.sessions) {
    session.alert = sessionNeedsAlert(session, readAlerts);
  }
  removed = all.filter((p) => hidden.includes(p.id));
  if (loaded) {
    // A project whose last session was deleted must not keep hiding everything else.
    for (const id of [...filter]) if (!projects.some((p) => p.id === id)) filter.delete(id);
  }
  renderProjects();
  renderList();
  renderDetail();
  renderSummary();
  renderNext();
  renderSchedules();
  if (card.id) renderCard();
  universe?.update(projects, filter);
}

/** Shows the new list and tells the user what is worth telling. */
function changed() {
  const items = news(previous, allSessions);
  previous = allSessions;
  sessions = recentSessions(allSessions, Number(historyDays.value), pinned);
  render();
  announce(items);
}

async function refresh() {
  try {
    const edits = projectEdits;
    const state = await request('/api/state');
    allSessions = state.sessions;
    schedules = state.schedules;
    if (edits === projectEdits) ({ added, hidden } = state.projects);
    loaded = true;
    refresh.failed = false;
    changed();
    loadNext();
    loadNextCounts();
  } catch (error) {
    if (error.status === 401) {
      $('list').replaceChildren(el('p', { class: 'empty' }, 'Panel anahtarı yok ya da eski. Paneli “npm start” ile açın.'));
      return false;
    }
    if (!refresh.failed) toast(error.message, true);
    refresh.failed = true;
  }
  return true;
}

/** Runs one update at a time; a change that arrives meanwhile starts exactly one more. */
async function update() {
  if (update.busy) { update.again = true; return true; }
  update.busy = true;
  let ok = true;
  do {
    update.again = false;
    ok = await refresh();
    // The last message often lands just as the session goes idle, so compare times too.
    if (ok && selected && (current()?.live || !messagesLoaded || current()?.updatedAt !== messagesAt)) await loadMessages();
  } while (ok && update.again);
  update.busy = false;
  return ok;
}

let live = false;
function onChange({ id, key, at, delta, session }) {
  if (!id || !loaded) return;
  if (delta !== undefined) {
    if (id !== selected) return;
    if (at === 0) writing = { key, text: '' };
    if (writing?.key !== key || writing.text.length !== at) return void loadMessages(); // joined in the middle
    writing.text += delta;
    if (!onChange.frame) onChange.frame = setTimeout(() => { onChange.frame = 0; renderLog(); }, 60);
    return;
  }
  // No timers here: a hidden page has slow ones, and its notifications must not wait.
  const rest = allSessions.filter((s) => s.id !== id);
  allSessions = session ? [...rest, session] : rest;
  changed();
  if (id === selected) loadMessages();
}

async function listen() {
  try {
    const response = await fetch('/api/events', { headers: { 'x-panel-token': token } });
    if (response.status === 401) return;
    if (!response.ok) throw new Error();
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    live = true;
    update(); // catch up on what happened while disconnected
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const lines = (buffer + value).split('\n');
      buffer = lines.pop();
      for (const line of lines) onChange(JSON.parse(line));
    }
  } catch { /* server stopped; polling reports it */ }
  live = false;
  setTimeout(listen, 1500);
}

async function loop() {
  if (await update()) setTimeout(loop, live ? POLL_LIVE : POLL);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) { update(); loadLimits(); } });
loop();
listen();
if (token) { loadLimits(); loadMcp(); }
