// Session text is untrusted output, so it only ever reaches the page through textContent.
const $ = (id) => document.getElementById(id);
const TOOLS = { opencode: 'OpenCode', claude: 'Claude Code', codex: 'Codex' };
const STATUS = { running: 'Çalışıyor', waiting: 'Sizi bekliyor', failed: 'Hata verdi', idle: 'Boşta' };
const POLL = 2000;

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else if (name === 'class') node.className = value;
    else if (name in node && typeof value !== 'string') node[name] = value;
    else node.setAttribute(name, value);
  }
  node.append(...children.filter((c) => c != null && c !== false));
  return node;
}

if (location.hash.length > 20) {
  localStorage.setItem('panel-token', location.hash.slice(1));
  history.replaceState(null, '', '/');
}
const token = localStorage.getItem('panel-token') || '';

let state = { tools: [], sessions: [] };
let filter = null;
let selected = null;
let messages = [];
let listSignature = '';
let detailSignature = '';
const drafts = new Map();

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

let toastTimer;
function toast(text, bad = false) {
  $('toast').textContent = text;
  $('toast').classList.toggle('bad', bad);
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, bad ? 8000 : 4000);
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
    const result = await request(`/api/${name}`, body);
    toast(result.message || done);
    refresh();
    return result;
  } catch (error) {
    toast(error.message, true);
    return null;
  }
}

/* Zaman ve etiketler */

function span(ms) {
  const minutes = Math.max(0, Math.floor(ms / 60000));
  if (minutes < 1) return 'az önce';
  if (minutes < 60) return `${minutes} dk`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} sa ${minutes % 60} dk`;
  return `${Math.floor(minutes / 1440)} gün`;
}

const timeOf = (s) => (s.status === 'running' && s.busySince ? span(Date.now() - s.busySince) : span(Date.now() - s.updatedAt));
const folder = (cwd) => cwd.split(/[\\/]/).filter(Boolean).at(-1) || cwd;
const modelOf = (s) => (s.model ? (s.provider && !s.model.startsWith(s.provider) ? `${s.provider}/${s.model}` : s.model) : null);

/* Oturum listesi */

function visible() {
  const words = $('search').value.toLocaleLowerCase('tr').split(/\s+/).filter(Boolean);
  return state.sessions.filter((s) => {
    if (filter && s.tool !== filter) return false;
    if (s.internal && !$('internal').checked) return false;
    const text = [s.title, s.cwd, s.model, s.provider, s.agent, s.activity].join(' ').toLocaleLowerCase('tr');
    return words.every((w) => text.includes(w));
  });
}

/** Puts children under their parent; a tree is filed by its most urgent member. */
function groups(sessions) {
  const byKey = new Map(sessions.map((s) => [s.key, s]));
  const children = new Map();
  const roots = [];
  for (const s of sessions) {
    if (s.parentKey && byKey.has(s.parentKey)) children.set(s.parentKey, [...(children.get(s.parentKey) || []), s]);
    else roots.push(s);
  }
  const recent = (a, b) => b.updatedAt - a.updatedAt;
  const flat = (s, depth = 0) => [
    { session: s, depth },
    ...(children.get(s.key) || []).sort(recent).flatMap((c) => flat(c, depth + 1)),
  ];
  const out = { waiting: [], running: [], rest: [] };
  for (const root of roots.sort(recent)) {
    const tree = flat(root);
    const has = (status) => tree.some((t) => t.session.status === status);
    out[has('running') ? 'running' : has('waiting') ? 'waiting' : 'rest'].push(...tree);
  }
  return out;
}

function renderList() {
  const shown = visible();
  const signature = JSON.stringify([shown.map((s) => [s.key, s.title, s.status, s.activity, s.parentKey, timeOf(s), modelOf(s)]), selected]);
  if (signature === listSignature) return;
  listSignature = signature;

  const focused = document.activeElement?.dataset?.key;
  const { waiting, running, rest } = groups(shown);
  const section = (title, rows) => (rows.length ? [
    el('h2', {}, title),
    ...rows.map(({ session: s, depth }) => el('button', {
      type: 'button', class: `item${depth ? ' child' : ''}`, 'data-key': s.key,
      'aria-current': String(s.key === selected), onclick: () => select(s.key),
    },
    el('span', { class: `dot ${s.status}`, role: 'img', 'aria-label': STATUS[s.status] }),
    el('span', { class: 'title' }, s.title),
    el('span', { class: 'time' }, timeOf(s)),
    el('span', { class: 'meta' }, [TOOLS[s.tool], s.agent, folder(s.cwd), s.model].filter(Boolean).join(', ')),
    s.activity && s.status !== 'idle' && el('span', { class: 'doing' }, s.activity))),
  ] : []);
  const nodes = [
    ...section('Sizi bekliyor', waiting),
    ...section('Çalışıyor', running),
    ...section('Son oturumlar', rest),
  ];
  $('list').replaceChildren(...(nodes.length ? nodes : [el('p', { class: 'empty' }, state.at ? 'Bu süzgece uyan oturum yok.' : 'Oturumlar yükleniyor…')]));
  if (focused) $('list').querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus();
}

function renderTools() {
  const count = (tool) => state.sessions.filter((s) => (!tool || s.tool === tool) && s.status === 'running' && !s.internal).length;
  const button = (tool, label, info) => el('button', {
    type: 'button', class: info && !info.ok ? 'down' : null, title: info?.error, 'aria-pressed': String(filter === tool),
    onclick: () => { filter = tool; renderTools(); renderList(); },
  }, info && !info.ok ? `${label}: bağlantı yok` : `${label} ${count(tool)}`);
  $('tools').replaceChildren(button(null, 'Tümü'), ...state.tools.map((t) => button(t.tool, TOOLS[t.tool], t)));
  const waiting = state.sessions.filter((s) => s.status === 'waiting' && !s.internal).length;
  document.title = waiting ? `(${waiting}) Agent Panel` : 'Agent Panel';
}

/* Seçili oturum */

const current = () => state.sessions.find((s) => s.key === selected);

async function select(key) {
  selected = key;
  messages = [];
  detailSignature = '';
  $('main').classList.add('open');
  renderList();
  renderDetail();
  await loadMessages();
  const log = $('log');
  if (log) log.scrollTop = log.scrollHeight;
}

async function stop(s) {
  const live = s.tool === 'claude' && s.promptMode === 'fork';
  const ok = await ask('Oturum durdurulsun mu?', live
    ? `“${s.title}” başka bir terminalde açık. Süreç ve alt ajanları kapatılır, yarım kalan iş kesilir. Konuşma kaydı silinmez.`
    : `“${s.title}” şu anki işini yarıda keser. Konuşma kalır, sonra yeni komutla sürdürebilirsiniz.`, live ? 'Süreci kapat' : 'Durdur');
  if (ok) act('stop', { key: s.key }, 'Oturum durduruldu');
}

async function send(s, box) {
  const text = box.value.trim();
  if (!text || box.disabled) return;
  box.disabled = true;
  const result = await act('prompt', { key: s.key, text }, 'Komut gönderildi');
  box.disabled = false;
  if (result) {
    box.value = '';
    drafts.delete(s.key);
    setTimeout(loadMessages, 800);
  }
  box.focus();
}

function renderDetail() {
  const s = current();
  if (!s) {
    if (selected && state.at) $('detail').replaceChildren(el('p', { class: 'empty' }, 'Bu oturum artık listede yok. Soldan başka bir oturum seçin.'));
    detailSignature = '';
    return;
  }
  const signature = JSON.stringify([s.key, s.title, s.status, s.can, s.approvals, s.note, s.promptMode]);
  if (signature !== detailSignature) {
    const box = $('prompt');
    const typing = box && document.activeElement === box;
    detailSignature = signature;
    const keepLog = $('log')?.dataset.key === s.key ? $('log') : el('div', { id: 'log', class: 'log', 'data-key': s.key, tabindex: '0', 'aria-label': 'Konuşma' });
    const scroll = keepLog.scrollTop;
    const area = el('textarea', {
      id: 'prompt', rows: '2', 'aria-label': 'Komut', placeholder: 'Komut yazın. Göndermek için Ctrl+Enter',
      oninput: () => drafts.set(s.key, area.value),
      onkeydown: (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(current() || s, area); } },
    });
    area.value = drafts.get(s.key) || '';
    $('detail').replaceChildren(
      el('div', { class: 'head' },
        el('div', {},
          el('h2', {}, s.title),
          el('p', { class: 'meta' }, el('span', { class: `status ${s.status}` }, STATUS[s.status]), `, ${[TOOLS[s.tool], s.agent, modelOf(s)].filter(Boolean).join(', ')}`),
          el('p', { class: 'meta' }, s.cwd)),
        el('button', { type: 'button', class: 'back', onclick: () => $('main').classList.remove('open') }, 'Listeye dön'),
        s.can.terminal && el('button', { type: 'button', onclick: () => act('terminal', { key: s.key }, 'Terminal açıldı') }, 'Terminalde aç'),
        s.can.stop && el('button', { type: 'button', class: 'danger', onclick: () => stop(s) }, 'Durdur')),
      el('div', { class: 'notices' }, ...s.approvals.map((a) => el('div', { class: 'approval' },
        el('p', {}, a.text),
        el('button', { type: 'button', onclick: () => act('approve', { key: s.key, request: a.id, allow: false }, 'Reddedildi') }, 'Reddet'),
        el('button', { type: 'button', class: 'primary', onclick: () => act('approve', { key: s.key, request: a.id, allow: true }, 'Bir kez izin verildi') }, 'Bir kez izin ver')))),
      keepLog,
      el('div', { class: 'compose' },
        s.note && el('p', { class: 'hint' }, s.note),
        s.can.prompt && el('div', { class: 'row' }, area,
          el('button', { type: 'button', class: 'primary', onclick: () => send(current() || s, area) }, s.promptMode === 'fork' ? 'Kopyaya gönder' : 'Gönder'))));
    keepLog.scrollTop = scroll;
    if (typing) area.focus();
  }
  renderLog();
}

function messageNode(m) {
  if (m.role !== 'tool') return el('div', { class: `msg ${m.role}${m.text.length > 900 ? ' long' : ''}` }, m.text);
  return el('details', { class: `call ${m.status || ''}` },
    el('summary', {}, el('b', {}, m.name), ` ${m.summary || ''}`),
    m.input && m.input !== m.summary && el('pre', {}, m.input),
    m.text && el('pre', {}, m.text));
}

function renderLog() {
  const log = $('log');
  if (!log) return;
  if (!messages.length) return void log.replaceChildren(el('p', { class: 'empty' }, log.dataset.loaded ? 'Bu oturumda gösterilecek mesaj yok.' : 'Konuşma yükleniyor…'));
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
  if (nodes.length !== log.children.length || nodes.some((n, i) => n !== log.children[i])) {
    const top = log.scrollTop;
    log.replaceChildren(...nodes);
    log.scrollTop = atEnd ? log.scrollHeight : top;
  }
}

async function loadMessages() {
  const key = selected;
  if (!key) return;
  try {
    const next = await request(`/api/messages?key=${encodeURIComponent(key)}`);
    if (key !== selected) return;
    messages = next;
    if ($('log')) $('log').dataset.loaded = '1';
    renderLog();
  } catch (error) {
    if (key === selected && !messages.length) $('log')?.replaceChildren(el('p', { class: 'empty error' }, error.message));
  }
}

/* Yeni oturum */

let models = [];

function fillModels() {
  const tool = $('c-tool').value;
  $('c-provider-row').hidden = tool !== 'opencode';
  const list = tool === 'opencode' ? models.filter((m) => m.provider === $('c-provider').value) : [];
  $('models').replaceChildren(...list.map((m) => el('option', { value: m.id }, m.name)));
  $('c-model').value = '';
}

async function openCreate() {
  $('c-error').hidden = true;
  $('c-cwd').value ||= current()?.cwd || '';
  $('folders').replaceChildren(...[...new Set(state.sessions.filter((s) => !s.internal).map((s) => s.cwd))].map((value) => el('option', { value })));
  $('create').showModal();
  if (models.length) return;
  try { models = await request('/api/models'); } catch { models = []; }
  const providers = [...new Set(models.map((m) => m.provider))].sort((a, b) => (b === 'openrouter') - (a === 'openrouter') || a.localeCompare(b));
  $('c-provider').replaceChildren(...providers.map((p) => el('option', { value: p }, p)));
  fillModels();
}

$('create-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('c-submit').disabled = true;
  $('c-error').hidden = true;
  const tool = $('c-tool').value;
  try {
    const model = $('c-model').value.trim();
    await request('/api/create', {
      tool, cwd: $('c-cwd').value.trim(), text: $('c-text').value, model: model || undefined,
      provider: tool === 'opencode' && model ? $('c-provider').value : undefined,
    });
    $('create').close();
    $('c-text').value = '';
    toast(`${TOOLS[tool]} oturumu başladı`);
    refresh();
  } catch (error) {
    $('c-error').textContent = error.message;
    $('c-error').hidden = false;
  } finally {
    $('c-submit').disabled = false;
  }
});

$('new').addEventListener('click', openCreate);
$('c-cancel').addEventListener('click', () => $('create').close());
$('c-tool').addEventListener('change', fillModels);
$('c-provider').addEventListener('change', fillModels);
$('search').addEventListener('input', renderList);
$('internal').addEventListener('change', renderList);

/* Yenileme */

async function refresh() {
  try {
    state = await request('/api/state');
    renderTools();
    renderList();
    renderDetail();
  } catch (error) {
    if (error.status === 401) {
      $('list').replaceChildren(el('p', { class: 'empty' }, 'Panel anahtarı yok ya da eski. Paneli “npm start” ile açın.'));
      return false;
    }
    toast(error.message, true);
  }
  return true;
}

async function loop() {
  if (!document.hidden) {
    if (!(await refresh())) return;
    if (current()?.live || !messages.length) await loadMessages();
  }
  setTimeout(loop, POLL);
}
loop();
