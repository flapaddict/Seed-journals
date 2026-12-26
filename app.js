import * as c from './core.js';

const API = 'https://openrouter.ai/api/v1';
const $ = id => document.getElementById(id);

// ---------- storage ----------
const db = await new Promise((res, rej) => {
  const r = indexedDB.open('seed-journals', 2);
  r.onupgradeneeded = () => {
    for (const name of ['kv', 'images']) if (!r.result.objectStoreNames.contains(name)) r.result.createObjectStore(name);
  };
  r.onblocked = () => { document.getElementById('view').textContent = 'Close other Journals tabs or windows, then reload.'; };
  r.onsuccess = () => { r.result.onversionchange = () => r.result.close(); res(r.result); };
  r.onerror = () => rej(r.error);
});
const stored = await new Promise((res, rej) => {
  const r = db.transaction('kv').objectStore('kv').get('state');
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
let state = stored || c.emptyState();
state.drafts ||= {};
state.pending ||= {};
state.journals.forEach(j => { j.rules ||= []; j.refs ||= []; j.appearance ||= ''; j.imageStyle ??= c.newJournal().imageStyle; });

// Pictures are kept apart from the text, which is rewritten on every keystroke.
const request = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const imageStore = (mode = 'readonly') => db.transaction('images', mode).objectStore('images');
const getImage = id => request(imageStore().get(id));
const putImage = (id, pic) => request(imageStore('readwrite').put(pic, id));
async function cleanImages() {
  const used = c.usedImages(state);
  for (const id of await request(imageStore().getAllKeys())) if (!used.has(id)) await request(imageStore('readwrite').delete(id));
}
function save() {
  const tx = db.transaction('kv', 'readwrite');
  tx.objectStore('kv').put(state, 'state');
  tx.onerror = tx.onabort = () => toast('Could not save. Is the phone out of storage?');
}
let settings = {};
try { settings = JSON.parse(localStorage.getItem('seed-journals') || '{}'); } catch {}
settings.image ??= 'qwen/qwen-image-3';
navigator.storage?.persist?.().catch(() => {});

const journal = id => state.journals.find(j => j.id === id);
const entriesOf = id => state.entries.filter(e => e.journal === id);
const entry = id => state.entries.find(e => e.id === id);

// ---------- DOM ----------
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el[k] = v;
    else if (k in el) el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat(Infinity).filter(x => x || x === 0));
  return el;
}
const button = (label, onclick, cls = '') => h('button', { type: 'button', className: cls, onclick }, label);
const row = (...b) => h('div', { className: 'row' }, ...b);
function field(label, el) { el.id ||= 'f' + c.uid(); return [h('label', { htmlFor: el.id }, label), el]; }
function picture(id) {
  const img = h('img', { className: 'picture', alt: 'Picture for this entry' });
  getImage(id).then(p => {
    if (!p) return img.replaceWith(h('p', { className: 'mut' }, 'This picture is not on this device.'));
    img.src = URL.createObjectURL(new Blob([p.bytes], { type: p.type }));
    img.onload = () => URL.revokeObjectURL(img.src);
  });
  return img;
}
const input = (value, props = {}) => h('input', { value, ...props });
const area = (value, props = {}) => h('textarea', { value, ...props });

let toastTimer;
function toast(message) {
  $('toast').textContent = message; $('toast').classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('on'), 4000);
}

let stack = [['home']];
const screens = {};
function render() {
  const [name, ...args] = stack.at(-1);
  $('view').replaceChildren();
  $('back').hidden = stack.length === 1;
  screens[name](...args);
}
function go(...screen) { stack.push(screen); history.pushState(null, ''); render(); scrollTo(0, 0); }
// Android's back button walks back through the screens.
addEventListener('popstate', () => { if (stack.length > 1) stack.pop(); render(); });
$('back').onclick = () => history.back();
const show = (title, ...kids) => { $('heading').textContent = title; $('view').append(...kids.flat(Infinity).filter(Boolean)); };

// ---------- spending ----------
// Each response says what it cost; the key reports what was spent today (UTC).
let keyInfo = null, actionCost = null;
function spent(what, model, cost) {
  if (typeof cost !== 'number') return;
  state.spend = [{ at: c.now(), what, model, cost }, ...(state.spend || [])].slice(0, 30);
  if (actionCost !== null && what !== 'notes') actionCost += cost;
  save(); showMeter();
}
function showMeter() {
  const lines = [state.last && `${state.last.what} ${c.money(state.last.cost)}`,
    typeof keyInfo?.usage_daily === 'number' && `today ${c.money(keyInfo.usage_daily)}`].filter(Boolean);
  $('meter').textContent = lines.join('\n'); $('meter').hidden = !lines.length;
}
async function refreshKey() {
  if (!settings.key) return;
  try {
    const r = await fetch(`${API}/key`, { headers: { Authorization: `Bearer ${settings.key}` } });
    if (r.ok) keyInfo = (await r.json()).data;
  } catch {} // the meter is only a convenience
  showMeter();
}
$('meter').onclick = () => { if (stack.at(-1)[0] !== 'spending') go('spending'); };

// ---------- model calls ----------
let abort = null;
async function busy(label, work, what) {
  if (abort) return toast('Still working on the last request.');
  abort = new AbortController();
  actionCost = 0;
  $('busytext').textContent = label; $('busy').hidden = false;
  try { return await work(abort.signal); }
  catch (e) { if (e.name !== 'AbortError') toast(e.message); }
  finally {
    abort = null; $('busy').hidden = true;
    if (what && actionCost) { state.last = { what, cost: actionCost }; save(); }
    actionCost = null; showMeter(); refreshKey();
  }
}
$('cancel').onclick = () => abort?.abort();

async function chat(messages, { what = 'helper', helper = false, signal, temperature } = {}) {
  const model = (helper && settings.helper) || settings.model;
  if (!settings.key || !model) throw new Error('Add your OpenRouter key and model in Settings first.');
  let convo = messages, out = '';
  for (let i = 0; i < 3; i++) {
    const r = await fetch(`${API}/chat/completions`, {
      method: 'POST', signal,
      headers: { Authorization: `Bearer ${settings.key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages: convo, max_tokens: 4000,
        temperature: helper ? 0.3 : (temperature ?? 0.9), seed: Math.floor(Math.random() * 1e9) }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || data.error) {
      const hint = { 401: 'Check your key.', 402: 'Out of credits.', 429: 'Rate limited, try again shortly.' }[r.status];
      throw new Error(hint || data.error?.message || `Request failed (${r.status}).`);
    }
    spent(what, model, data.usage?.cost);
    const choice = data.choices?.[0], piece = choice?.message?.content || '';
    out += piece;
    if (choice?.finish_reason !== 'length' || !piece) break;
    convo = [...convo, { role: 'assistant', content: piece },
      { role: 'user', content: 'Continue exactly where you stopped, without repeating anything.' }];
  }
  if (!out.trim()) throw new Error('The model returned nothing. It may have declined; try another seed or model.');
  return out;
}

// ---------- writing ----------
const draftOf = jid => (state.drafts[jid] ||= { seed: '' });

async function write(j, plan) {
  await busy('Writing…', async signal => {
    const source = plan.sourceId && entry(plan.sourceId);
    const full = { ...plan, source };
    const sent = c.writePrompt(j, entriesOf(j.id), full);
    const text = await chat(sent, { what: 'entry', signal });
    const result = c.splitEntry(text);
    if (c.weakTitle(result.title)) {
      try {
        const better = c.cleanTitle((await chat(c.titlePrompt(result.text), { what: 'title', helper: true, signal })).split('\n')[0]);
        if (!c.weakTitle(better)) result.title = better;
      } catch (e) { if (e.name === 'AbortError') throw e; } // the entry matters more than its title
    }
    dropDraftPicture(draftOf(j.id));
    Object.assign(draftOf(j.id), { plan: { ...plan, angle: undefined }, result, sent, placing: null });
    delete draftOf(j.id).redo;
    cleanImages();
    draftOf(j.id).draftId ||= c.uid(); // lets rules saved from a draft point at the entry it becomes
    save(); render(); scrollTo(0, 0);
  }, 'entry');
}

async function start(j) {
  const d = draftOf(j.id), seed = d.seed.trim(), list = entriesOf(j.id);
  if (d.source) {
    const rules = c.neighborRules(list, d.source.id, d.source.direction);
    return write(j, { seed, ...rules, sourceId: d.source.id, direction: d.source.direction });
  }
  if (!seed) return toast('Write a seed for this entry first.');
  if (j.mode === 'episodic' || !list.length) return write(j, { seed, after: [], before: [] });
  let proposal = { after: [], before: [], reason: '' };
  const ok = await busy('Finding its place in the timeline…', async signal => {
    try {
      const p = c.parseJson(await chat(c.placePrompt(j, list, seed), { what: 'timeline', helper: true, signal }));
      const known = ids => (Array.isArray(ids) ? ids.filter(id => list.some(e => e.id === id)) : []);
      proposal = { after: known(p.after), before: known(p.before), reason: String(p.reason || '') };
      if (c.makesLoop(list, proposal.after, proposal.before)) proposal = { after: [], before: [], reason: 'The suggestion contradicted itself. Please choose.' };
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      proposal.reason = `Could not suggest a place (${e.message}). Please choose, or leave it unplaced.`;
    }
    return true;
  });
  if (ok) { d.placing = proposal; save(); render(); }
}

// Two checklists for "after" and "before". `value` is edited in place.
function rulePicker(j, value, skipId) {
  const list = c.sortTimeline(entriesOf(j.id), j.order).order.filter(e => e.id !== skipId);
  return ['after', 'before'].map(key => {
    const summary = h('summary');
    const label = () => { summary.textContent = `Comes ${key}: ` + (list.filter(e => value[key].includes(e.id)).map(e => e.title).join(', ') || 'nothing set'); };
    label();
    return h('details', {}, summary, list.map(e => h('label', { className: 'check' },
      h('input', { type: 'checkbox', checked: value[key].includes(e.id), onchange: ev => {
        value[key] = ev.target.checked ? [...value[key], e.id] : value[key].filter(i => i !== e.id); label();
      } }), e.title)));
  });
}

function keep(j, then) {
  const d = draftOf(j.id);
  if (!d.result) return;
  const { plan, result } = d;
  const unconfirmed = state.pending[d.draftId]?.image;
  const image = unconfirmed || d.image;
  const e = c.newEntry(j.id, { ...(d.draftId && { id: d.draftId }), ...result, seed: plan.seed, after: plan.after, before: plan.before,
    ...(image && { image, imageAt: c.now() }) });
  delete state.pending[e.id];
  state.entries.push(e);
  state.drafts[j.id] = { seed: '' };
  if (then) state.drafts[j.id].source = { id: e.id, direction: then };
  save(); render(); scrollTo(0, 0);
  toast('Kept.');
  makeNotes(e.id);
}
// Continuity notes are made in the background; the entry is safe even if this fails.
async function makeNotes(id) {
  const e = entry(id);
  try {
    const n = c.parseJson(await chat(c.summaryPrompt(e, journal(e.journal)), { what: 'notes', helper: true }));
    const current = entry(id);
    if (!current) return;
    if (c.weakTitle(current.title) && !c.weakTitle(c.cleanTitle(n.title))) current.title = c.cleanTitle(n.title);
    c.addLooks(journal(current.journal), n.looks, true);
    Object.assign(current, { synopsis: String(n.synopsis || ''), changes: String(n.changes || ''), updated: c.now() });
    save();
  } catch { toast('Kept, but its notes failed. Open the entry to retry.'); }
}

// ---------- pictures ----------
// A picture belongs to a kept entry, or to the draft that will become one. Both share the same id.
function target(id) {
  const kept = entry(id);
  if (kept) return { e: kept, j: journal(kept.journal), holder: kept };
  for (const j of state.journals) {
    const d = state.drafts[j.id];
    if (d?.draftId === id && d.result) return { e: { ...d.result, id }, j, holder: d };
  }
  return null;
}
// The draft's picture goes when its text does.
function dropDraftPicture(d) {
  if (!d?.draftId) return;
  delete state.pending[d.draftId]; delete d.image; delete d.imageAt;
}
async function makePicture(id, change = '') {
  const found = target(id);
  if (!found) return;
  const { e, j } = found;
  await busy('Describing the scene…', async signal => {
    if (!settings.image) throw new Error('Add an image model in Settings first.');
    const refs = [];
    for (const r of c.liveRefs(j).slice(0, 3)) {
      const p = await getImage(r.image);
      if (p) refs.push({ ...r, pic: p });
    }
    const reply = c.parseJson(await chat(c.picturePrompt(j, e, refs, change), { what: 'scene', helper: true, signal }));
    if (reply.ok === false || !reply.description) throw new Error('No picture can be made for this entry.');
    c.addLooks(j, reply.people); save(); // remember anyone new, so later pictures match
    const prompt = c.imageRequest(j, String(reply.description), refs, reply.people);
    $('busytext').textContent = 'Painting… this can take a minute';
    const dataUrl = p => new Promise(res => { const f = new FileReader(); f.onload = () => res(f.result); f.readAsDataURL(new Blob([p.bytes], { type: p.type })); });
    const input_references = await Promise.all(refs.map(async r => ({ type: 'image_url', image_url: { url: await dataUrl(r.pic) } })));
    const response = await fetch(`${API}/images`, {
      method: 'POST', signal,
      headers: { Authorization: `Bearer ${settings.key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: settings.image, prompt, aspect_ratio: '4:3', response_format: 'b64_json',
        seed: Math.floor(Math.random() * 1e9), ...(refs.length && { input_references }) }),
    });
    const data = await response.json().catch(() => ({}));
    const result = data.data?.[0];
    spent('image', settings.image, data.usage?.cost);
    if (!response.ok || !result?.b64_json) throw new Error(data.error?.message || `The image model returned no picture (${response.status}).`);
    const image = c.uid();
    if (target(id)?.e.text !== e.text) return; // the entry was discarded or replaced while painting
    await putImage(image, { bytes: Uint8Array.from(atob(result.b64_json), ch => ch.charCodeAt(0)), type: result.media_type || 'image/png' });
    state.pending[id] = { image, prompt, change };
    save(); render(); cleanImages();
  }, 'picture');
}

function pictureSection(id) {
  const { e, j, holder } = target(id);
  const p = state.pending[id];
  if (p) {
    const change = input(p.change, { placeholder: 'Optional: what to change', oninput: ev => { p.change = ev.target.value; save(); } });
    return [picture(p.image),
      row(button('Keep picture', () => {
        Object.assign(holder, { image: p.image, imageAt: c.now() });
        delete state.pending[id]; save(); render(); cleanImages();
      }, 'pri'), button('Regenerate picture', () => makePicture(id, p.change.trim())),
      button('Discard picture', () => { delete state.pending[id]; save(); render(); cleanImages(); })),
      field('Note for the next try', change),
      h('details', {}, h('summary', {}, 'See what was sent to the image model'), h('div', { className: 'card prose' }, p.prompt))];
  }
  if (!holder.image) return row(button('Make a picture', () => makePicture(id)));
  const remove = () => { if (!confirm('Remove this picture?')) return; Object.assign(holder, { image: '', imageAt: c.now() }); save(); render(); cleanImages(); };
  const redo = row(button('New picture', () => makePicture(id)), button('Remove picture', remove));
  if (!entry(id)) return [picture(holder.image), redo]; // references are chosen once the entry is kept
  const ref = c.liveRefs(j).find(r => r.image === e.image);
  const who = input(ref?.who || '', { placeholder: 'Tom, the man on the left' });
  return [picture(e.image), redo,
    h('details', {}, h('summary', {}, ref ? 'Used as a reference picture' : 'Use as a reference for later pictures'),
      field('Who is shown', who),
      row(button('Save reference', () => {
        if (!who.value.trim()) return toast('Say who is shown.');
        if (!ref && c.liveRefs(j).length >= 3) return toast('Three references is the limit. Remove one under Edit journal.');
        c.setRef(j, e.image, who.value); j.updated = c.now(); save(); render(); toast('Saved as a reference.');
      })))];
}

// ---------- screens ----------
screens.home = () => {
  const file = h('input', { type: 'file', accept: '.zip', hidden: true, onchange: ev => importFile(ev.target.files[0]) });
  show('Journals',
    !settings.key && h('div', { className: 'card' }, 'To begin, add your OpenRouter key and a model.', row(button('Open settings', () => go('settings'), 'pri'))),
    state.journals.map(j => h('button', { className: 'card', onclick: () => go('journal', j.id) },
      h('strong', {}, j.title), h('small', {}, `${entriesOf(j.id).length} entries · ${j.mode === 'story' ? 'story' : 'episodic'}`))),
    row(button('New journal', () => go('edit'), 'pri')),
    row(button('Export', exportAll), button('Import', () => file.click()), button('Settings', () => go('settings'))),
    file);
};

screens.settings = () => {
  const key = input(settings.key || '', { type: 'password', autocomplete: 'off' });
  const list = h('datalist', { id: 'models' });
  const model = input(settings.model || '', { autocomplete: 'off' }); model.setAttribute('list', 'models');
  const helper = input(settings.helper || '', { autocomplete: 'off' }); helper.setAttribute('list', 'models');
  fetch(`${API}/models`).then(r => r.json()).then(j => list.append(...j.data.map(m => h('option', { value: m.id })))).catch(() => {});
  const imageList = h('datalist', { id: 'imagemodels' });
  const image = input(settings.image ?? 'qwen/qwen-image-3', { autocomplete: 'off' }); image.setAttribute('list', 'imagemodels');
  fetch(`${API}/images/models`).then(r => r.json()).then(j => imageList.append(...j.data.map(m => h('option', { value: m.id })))).catch(() => {});
  show('Settings',
    field('OpenRouter API key (stored only in this browser)', key),
    field('Writing model', model),
    field('Helper model for timing, notes and themes (optional)', helper),
    h('small', { className: 'mut' }, 'A mainstream model is often better at the helper jobs. Blank means use the writing model.'),
    field('Image model (optional)', image), imageList,
    list,
    row(button('Save', () => {
      settings = { key: key.value.trim(), model: model.value.trim(), helper: helper.value.trim(), image: image.value.trim() };
      try { localStorage.setItem('seed-journals', JSON.stringify(settings)); toast('Saved.'); history.back(); refreshKey(); }
      catch { toast('Could not save settings.'); }
    }, 'pri')));
};

screens.spending = () => {
  const left = keyInfo?.limit_remaining;
  show('Spending',
    h('p', {}, typeof keyInfo?.usage_daily === 'number' ? `Today: ${c.money(keyInfo.usage_daily)} on this key. The day resets at midnight UTC.` : 'Today\'s total is not available.'),
    typeof left === 'number' && h('p', {}, `Left under this key's limit: ${c.money(left)}`),
    h('p', { className: 'mut' }, 'Your account balance is shown on openrouter.ai, not here.'),
    h('h2', {}, 'Recent requests'),
    (state.spend || []).map(x => h('div', { className: 'card' }, h('strong', {}, `${x.what} · ${c.money(x.cost)}`),
      h('small', {}, `${new Date(x.at).toLocaleString()} · ${x.model}`))),
    !state.spend?.length && h('p', { className: 'mut' }, 'Nothing recorded yet.'));
};

screens.edit = id => {
  const j = id ? journal(id) : c.newJournal({ title: '' });
  const title = input(j.title);
  const premise = area(j.premise, { placeholder: 'A middle-aged man leaves his job, goes to Europe and meets a group of adventurous artists.' });
  const characters = area(j.characters), style = area(j.style);
  const appearance = area(j.appearance, { rows: 6, placeholder: 'Tom: 52, tall, grey beard, round glasses.' });
  const imageStyle = input(j.imageStyle);
  const themes = input('', { placeholder: 'carpe diem, mountain climbing, bowties' });
  const words = input(j.words, { type: 'number', min: 300, max: 1000, step: 50 });
  const mode = h('select', {}, h('option', { value: 'story' }, 'Story: entries have a place in time'), h('option', { value: 'episodic' }, 'Episodic: like a sitcom'));
  mode.value = j.mode;
  show(id ? 'Edit journal' : 'New journal',
    field('Title', title), field('Premise', premise), field('Recurring characters', characters),
    field('Voice and style', style),
    field('Character sheet for pictures: one "Name: looks" per line. It also fills in as you go.', appearance), field('For pictures: art style', imageStyle),
    c.liveRefs(j).map(r => h('div', { className: 'card' }, picture(r.image), h('small', {}, `Reference: ${r.who}`),
      row(button('Remove reference', () => { c.setRef(j, r.image, r.who, true); j.updated = c.now(); save(); render(); cleanImages(); })))), field('Add themes (comma separated)', themes),
    field('Words per entry', words), field('Type', mode),
    row(button('Save journal', () => {
      if (!title.value.trim() || !premise.value.trim()) return toast('A title and a premise are needed.');
      if (appearance.value.trim() !== j.appearance) j.appearanceAt = c.now();
      Object.assign(j, { title: title.value.trim(), premise: premise.value.trim(), characters: characters.value.trim(),
        style: style.value.trim(), appearance: appearance.value.trim(), imageStyle: imageStyle.value.trim(), words: Math.min(1000, Math.max(300, +words.value || 600)), mode: mode.value, updated: c.now() });
      themes.value.split(',').forEach(t => c.setTheme(j, t, 'yes'));
      if (!id) state.journals.push(j);
      save();
      if (id) return history.back();
      stack[stack.length - 1] = ['journal', j.id]; render();
    }, 'pri')),
    id && row(button('Delete journal', () => {
      if (!confirm(`Delete "${j.title}" and all its entries?`)) return;
      const stamp = c.now();
      entriesOf(id).forEach(e => { state.deleted[e.id] = stamp; });
      state.deleted[id] = stamp;
      state.entries = state.entries.filter(e => e.journal !== id);
      state.journals = state.journals.filter(x => x.id !== id);
      dropDraftPicture(state.drafts[id]); delete state.drafts[id];
      save(); cleanImages(); stack = [['home']]; render();
    })));
};

screens.journal = jid => {
  const j = journal(jid);
  if (!j) { stack = [['home']]; return render(); }
  const d = draftOf(jid);
  const { order, looped } = c.sortTimeline(entriesOf(jid), j.order);
  let top;
  if (d.result) {
    top = [h('div', { className: 'card' }, h('h2', {}, d.result.title), h('div', { className: 'prose' }, d.result.text)),
      pictureSection(d.draftId ||= c.uid()),
      row(button('Save rules and themes', () => suggest(j, { ...d.result, id: d.draftId }))),
      row(button('Keep', () => keep(j), 'pri'),
        button('Regenerate', () => { d.redo = d.redo === undefined ? d.plan.seed || '' : undefined; save(); render(); })),
      d.redo !== undefined && h('div', { className: 'card' },
        field('Prompt for the new version (change it, keep it, or leave it blank)',
          area(d.redo, { oninput: ev => { d.redo = ev.target.value; save(); } })),
        row(button('Write again', () => write(j, { ...d.plan, seed: d.redo.trim(), angle: c.randomAngle(!!d.plan.sourceId) }), 'pri'),
          button('Cancel', () => { delete d.redo; save(); render(); }))),
      row(button('Keep, then precede', () => keep(j, 'precede')), button('Keep, then continue', () => keep(j, 'continue')),
        button('Discard', () => { if (confirm('Discard this draft?')) { dropDraftPicture(d); delete d.result; delete d.draftId; save(); render(); cleanImages(); } })),
      d.sent && h('details', {}, h('summary', {}, 'See what was sent to the model'),
        d.sent.map(m => h('div', { className: 'card prose' }, m.content)))];
  } else if (d.placing) {
    top = [h('div', { className: 'card' }, h('strong', {}, 'Where does this entry go?'), h('small', {}, d.placing.reason), rulePicker(j, d.placing)),
      row(button('Write it', () => {
        const { after, before } = d.placing;
        if (c.makesLoop(entriesOf(jid), after, before)) return toast('Those rules make a loop. Change one.');
        write(j, { seed: d.seed.trim(), after, before });
      }, 'pri'),
      button('Leave unplaced', () => write(j, { seed: d.seed.trim(), after: [], before: [] })),
      button('Cancel', () => { d.placing = null; render(); }))];
  } else {
    const src = d.source && entry(d.source.id);
    if (!src) delete d.source;
    const seed = area(d.seed, { placeholder: src ? 'Optional: what happens?' : 'What happens in this entry?', oninput: ev => { d.seed = ev.target.value; save(); } });
    top = [src && h('div', { className: 'card' }, `${d.source.direction === 'continue' ? 'Continuing' : 'Preceding'}: ${src.title}`,
        row(button('Cancel', () => { delete d.source; save(); render(); }))),
      field('Seed for a new entry', seed),
      row(button('Write entry', () => start(j), 'pri'))];
  }
  const move = (i, step) => {
    const ids = order.map(e => e.id), a = Math.min(i, i + step), b = a + 1;
    if (a < 0 || b >= ids.length) return;
    if (c.graph(entriesOf(jid)).next.get(ids[a]).has(ids[b])) return toast('A timing rule keeps those two in this order.');
    [ids[a], ids[b]] = [ids[b], ids[a]];
    j.order = ids; j.orderUpdated = c.now(); save(); render();
  };
  show(j.title, top,
    h('h2', {}, j.mode === 'story' ? 'Timeline' : 'Episodes'),
    looped.size > 0 && h('p', { className: 'warn' }, 'Some timing rules contradict each other. Open a marked entry and change one.'),
    !order.length && h('p', { className: 'mut' }, 'No entries yet.'),
    order.map((e, i) => h('div', { className: 'entry' },
      h('button', { className: 'card', onclick: () => go('entry', e.id) },
        h('strong', {}, (looped.has(e.id) ? '⚠ ' : '') + e.title),
        h('small', {}, (e.image ? '🖼 ' : '') + (e.synopsis || e.text.slice(0, 110) + '…'))),
      j.mode === 'story' && h('div', { className: 'moves' },
        h('button', { onclick: () => move(i, -1), disabled: i === 0, ariaLabel: 'Move earlier' }, '↑'),
        h('button', { onclick: () => move(i, 1), disabled: i === order.length - 1, ariaLabel: 'Move later' }, '↓')))),
    row(button('Rules and themes', () => go('themes', jid)), button('Edit journal', () => go('edit', jid))));
};

screens.entry = id => {
  const e = entry(id);
  if (!e) { show('Entry', h('p', {}, 'This entry is gone.')); return; }
  const j = journal(e.journal);
  const g = c.graph(entriesOf(j.id));
  const rules = { after: [...g.prev.get(id)], before: [...g.next.get(id)] };
  const link = direction => () => { dropDraftPicture(draftOf(j.id)); draftOf(j.id).source = { id, direction }; delete draftOf(j.id).result; delete draftOf(j.id).draftId; draftOf(j.id).placing = null; save(); history.back(); };
  const guard = direction => () => { if (!draftOf(j.id).result || confirm('This replaces the draft you have not kept. Go on?')) link(direction)(); };
  const title = input(e.title), text = area(e.text, { rows: 12 }), synopsis = area(e.synopsis), changes = area(e.changes);
  show(e.title,
    h('div', { className: 'prose' }, e.text),
    pictureSection(id),
    row(button('Precede', guard('precede')), button('Continue', guard('continue'), 'pri'), button('Save rules and themes', () => suggest(j, e))),
    j.mode === 'story' && h('details', {}, h('summary', {}, 'Timing'), rulePicker(j, rules, id),
      row(button('Save timing', () => {
        // Rules may be stored on the other entry, so replace those too.
        if (c.makesLoop(entriesOf(j.id), rules.after, rules.before, id)) return toast('Those rules make a loop. Change one.');
        const stamp = c.now();
        for (const o of entriesOf(j.id)) if (o.id !== id && (o.after.includes(id) || o.before.includes(id))) {
          o.after = o.after.filter(x => x !== id); o.before = o.before.filter(x => x !== id); o.updated = stamp;
        }
        Object.assign(e, rules, { updated: stamp }); save(); toast('Timing saved.'); render();
      }))),
    h('details', {}, h('summary', {}, 'Edit entry and notes'),
      field('Title', title), field('Text', text), field('Synopsis sent to the writer', synopsis), field('Lasting changes', changes),
      row(button('Save changes', () => {
        Object.assign(e, { title: title.value.trim() || 'Untitled entry', text: text.value, synopsis: synopsis.value.trim(), changes: changes.value.trim(), updated: c.now() });
        save(); render(); toast('Saved.');
      }), button('Remake notes', async () => { await busy('Making notes…', () => makeNotes(id)); render(); }))),
    row(button('Delete entry', () => { if (confirm('Delete this entry?')) { c.removeEntry(state, id); delete state.pending[id]; save(); cleanImages(); history.back(); } })));
};

function ruleFields(value) {
  const bind = (key, make = input) => make(value[key] || '', { oninput: ev => { value[key] = ev.target.value; } });
  return [field('Rule (exact wording)', bind('rule', area)), field('From (optional)', bind('from')),
    field('To (who must obey)', bind('to')), field('Consequence if broken (optional)', bind('consequence'))];
}

screens.themes = jid => {
  const j = journal(jid);
  const add = input('', { placeholder: 'Add a theme' });
  const group = (label, status) => {
    const list = j.themes.filter(t => t.status === status);
    return [h('h2', {}, label), list.length ? h('div', {}, list.map(t => button(`${t.name} ✕`, () => {
      c.setTheme(j, t.name, 'off'); save(); render();
    }, 'chip' + (status === 'exclude' ? ' no' : '')))) : h('p', { className: 'mut' }, 'None.')];
  };
  const ruleGroup = (label, status) => {
    const list = j.rules.filter(r => r.status === status);
    return [h('h2', {}, label), list.length ? list.map(r => h('button', { className: 'card', onclick: () => go('rule', jid, r.id) },
      h('strong', {}, `“${r.rule}”`),
      h('small', {}, [r.from && `From ${r.from}`, r.to && `To ${r.to}`, r.consequence && `If broken: ${r.consequence}`].filter(Boolean).join(' · '))))
      : h('p', { className: 'mut' }, 'None.')];
  };
  const put = status => () => { c.setTheme(j, add.value, status); save(); render(); };
  show('Rules and themes',
    ruleGroup('Character rules', 'yes'), j.rules.some(r => r.status === 'exclude') && ruleGroup('Excluded rules', 'exclude'),
    row(button('Add a rule', () => go('rule', jid))),
    h('h2', {}, 'Add a theme'), add, row(button('Use it', put('yes'), 'pri'), button('Exclude it', put('exclude'))),
    group('Themes in use', 'yes'), group('Excluded themes', 'exclude'));
};

screens.rule = (jid, ruleId) => {
  const j = journal(jid);
  const old = j.rules.find(r => r.id === ruleId);
  const value = { rule: '', from: '', to: '', consequence: '', entry: '', ...old };
  const list = c.sortTimeline(entriesOf(jid), j.order).order;
  const starts = h('select', {}, h('option', { value: '' }, 'Always in force'), list.map(e => h('option', { value: e.id }, e.title)));
  starts.value = list.some(e => e.id === value.entry) ? value.entry : '';
  const put = status => () => {
    if (status !== 'off' && !value.rule.trim()) return toast('Write the rule first.');
    // Leave a not-yet-kept starting entry alone unless another one was picked.
    const unkept = value.entry && !list.some(e => e.id === value.entry) && !starts.value;
    c.setRule(j, { ...value, entry: unkept ? value.entry : starts.value }, status); save(); history.back();
  };
  show(old ? 'Edit rule' : 'New rule', ruleFields(value),
    j.mode === 'story' && field('Starts with this entry', starts),
    row(button('Save rule', put('yes'), 'pri'), button('Exclude', put('exclude'))),
    old && row(button('Remove rule', () => { if (confirm('Remove this rule?')) put('off')(); })));
};

async function suggest(j, source) {
  await busy('Looking for rules and themes…', async signal => {
    const queue = c.suggestions(j, await chat(c.suggestPrompt(j, source), { what: 'themes', helper: true, signal }));
    if (!queue.length) return toast('Nothing new found.');
    go('review', j.id, queue, source.id || '');
  });
}
screens.review = (jid, queue, sourceId) => {
  const item = queue[0];
  if (!item) return show('Save rules and themes', h('p', { className: 'big' }, 'Done.'), row(button('Done', () => history.back(), 'pri')));
  const isRule = item.type === 'rule';
  const name = isRule ? null : input(item.name, { oninput: ev => { item.name = ev.target.value; } });
  const answer = status => () => {
    if (status) {
      if (!(isRule ? item.rule : item.name).trim()) return toast('It is empty. Type something or tap No.');
      const j = journal(jid);
      if (isRule) c.setRule(j, { ...item, entry: sourceId }, status); else c.setTheme(j, item.name, status);
      save();
    }
    queue.shift(); render(); scrollTo(0, 0);
  };
  show('Save rules and themes',
    h('p', { className: 'big' }, isRule ? 'Save this character rule?' : 'Save this theme?'),
    isRule ? ruleFields(item) : field('Theme (edit if you like)', name),
    row(button('Yes', answer('yes'), 'pri'), button('No', answer()), button('Exclude', answer('exclude'))),
    h('small', { className: 'mut' }, `${queue.length} left`));
};

// ---------- export / import ----------
async function exportAll() {
  if (!state.journals.length) return toast('Nothing to export yet.');
  const images = new Map();
  for (const id of c.usedImages(state)) { const p = await getImage(id); if (p) images.set(id, p); }
  const url = URL.createObjectURL(new Blob([c.zip(c.toFiles(state, images))], { type: 'application/zip' }));
  h('a', { href: url, download: `journals-${new Date().toLocaleDateString('en-CA')}.zip` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
async function importFile(file) {
  if (!file) return;
  try {
    const files = await c.unzip(new Uint8Array(await file.arrayBuffer()));
    const { state: merged, count } = c.merge(state, c.fromFiles(files));
    for (const { id, bytes, type } of c.imagesFrom(files)) await putImage(id, { bytes, type });
    state = { ...merged, drafts: state.drafts, pending: state.pending, spend: state.spend, last: state.last };
    save(); render(); cleanImages();
    toast(`Imported: ${count.added} new, ${count.updated} updated, ${count.removed} removed.`);
  } catch (e) { toast(`Import failed: ${e.message}`); }
}

cleanImages();
refreshKey();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
render();
