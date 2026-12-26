// Pure logic: data model, timeline, prompts, merge, markdown and zip. No DOM, so Node can test it.
export const AGE_LINE = 'All characters described are over 18 years old.';

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
export const now = () => new Date().toISOString();

export const emptyState = () => ({ journals: [], entries: [], deleted: {} });

export function newJournal(fields = {}) {
  return { id: uid(), title: 'Untitled journal', premise: '', characters: '', style: '', words: 600, appearance: '', appearanceAt: '', imageStyle: 'Painterly illustration, natural light.', refs: [],
    mode: 'story', themes: [], rules: [], order: [], orderUpdated: '', updated: now(), ...fields };
}
export function newEntry(journalId, fields = {}) {
  return { id: uid(), journal: journalId, title: '', text: '', seed: '', synopsis: '', changes: '', image: '', imageAt: '',
    after: [], before: [], created: now(), updated: now(), ...fields };
}

// ---------- timeline ----------
// An edge a -> b means "a happens before b". Rules are stored on either entry.
export function graph(entries) {
  const next = new Map(entries.map(e => [e.id, new Set()]));
  const prev = new Map(entries.map(e => [e.id, new Set()]));
  const add = (a, b) => { if (next.has(a) && next.has(b) && a !== b) { next.get(a).add(b); prev.get(b).add(a); } };
  for (const e of entries) {
    for (const a of e.after) add(a, e.id);
    for (const b of e.before) add(e.id, b);
  }
  return { next, prev };
}
function reach(map, start) {
  const seen = new Set(), stack = [...start];
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id) || !map.has(id)) continue;
    seen.add(id); stack.push(...map.get(id));
  }
  return seen;
}
// Would these rules create a loop? True if something in `before` already leads to something in `after`.
export function makesLoop(entries, after, before, selfId) {
  const others = entries.filter(e => e.id !== selfId)
    .map(e => ({ ...e, after: e.after.filter(i => i !== selfId), before: e.before.filter(i => i !== selfId) }));
  const down = reach(graph(others).next, before);
  return after.some(a => down.has(a));
}
// Ordering that obeys the rules; `preferred` breaks ties. Entries caught in a loop are reported.
export function sortTimeline(entries, preferred = []) {
  const { next, prev } = graph(entries);
  const pos = new Map(preferred.map((id, i) => [id, i]));
  const byId = new Map(entries.map(e => [e.id, e]));
  const rank = id => pos.has(id) ? pos.get(id) : preferred.length + 1;
  const cmp = (a, b) => rank(a) - rank(b) || byId.get(a).created.localeCompare(byId.get(b).created);
  const waiting = new Map(entries.map(e => [e.id, prev.get(e.id).size]));
  const ready = entries.filter(e => !waiting.get(e.id)).map(e => e.id);
  const out = [];
  while (ready.length) {
    ready.sort(cmp);
    const id = ready.shift();
    out.push(id);
    for (const n of next.get(id)) { waiting.set(n, waiting.get(n) - 1); if (!waiting.get(n)) ready.push(n); }
  }
  const looped = entries.map(e => e.id).filter(id => !out.includes(id)).sort(cmp);
  return { order: [...out, ...looped].map(id => byId.get(id)), looped: new Set(looped) };
}
// Split other entries into past / future / unordered, relative to a new entry's rules.
export function relate(entries, after, before, preferred = []) {
  const { next, prev } = graph(entries);
  const past = reach(prev, after), future = reach(next, before);
  const sorted = sortTimeline(entries, preferred).order;
  return {
    past: sorted.filter(e => past.has(e.id)),
    future: sorted.filter(e => future.has(e.id) && !past.has(e.id)),
    unordered: sorted.filter(e => !past.has(e.id) && !future.has(e.id)),
  };
}
// "Continue" and "precede" slot the new entry directly beside an existing one.
export function neighborRules(entries, id, direction) {
  const { next, prev } = graph(entries);
  return direction === 'continue'
    ? { after: [id], before: [...next.get(id)] }
    : { after: [...prev.get(id)], before: [id] };
}
// Delete an entry but keep the order that ran through it.
export function removeEntry(state, id) {
  const gone = state.entries.find(e => e.id === id);
  if (!gone) return state;
  const mine = state.entries.filter(e => e.journal === gone.journal);
  const { next, prev } = graph(mine);
  const stamp = now();
  state.entries = state.entries.filter(e => e.id !== id).map(e => {
    if (e.journal !== gone.journal) return e;
    const wasNext = next.get(id).has(e.id), wasPrev = prev.get(id).has(e.id);
    if (!wasNext && !wasPrev) return e;
    const after = new Set(e.after), before = new Set(e.before);
    after.delete(id); before.delete(id);
    if (wasNext) prev.get(id).forEach(p => after.add(p));
    return { ...e, after: [...after], before: [...before], updated: stamp };
  });
  state.deleted[id] = stamp;
  return state;
}

// ---------- prompts ----------
const ANGLES = [
  'Open on a small physical detail.', 'Let a conversation carry most of the entry.',
  'Set it at an unexpected time of day.', 'Start in the middle of something already going wrong.',
  'Let the narrator be writing about something they are avoiding.', 'Bring in a minor character who changes the mood.',
  'Make the humor a little sharper.', 'Slow down and stay with one moment.',
  'Include a small surprise the narrator did not see coming.', 'End on something unresolved.',
];
// When continuing or preceding, variety must not move the scene somewhere else.
const LINKED_ANGLES = [
  'Let a conversation carry most of the entry.', 'Notice a small physical detail of the setting.',
  'Make the humor a little sharper.', 'Spend more time on what the narrator is feeling.',
];
export const randomAngle = (linked = false) => {
  const list = linked ? LINKED_ANGLES : ANGLES;
  return list[Math.floor(Math.random() * list.length)];
};

const short = (s, n) => (s.length > n ? s.slice(0, n).trimEnd() + '…' : s);
const note = (e, brief) => {
  const body = e.synopsis || short(e.text.replace(/\s+/g, ' '), 200);
  return `- ${e.title || 'Entry'}: ${brief ? short(body, 110) : body}${!brief && e.changes ? ` (${e.changes})` : ''}`;
};
// Near entries are sent in full synopsis, distant ones shortened, very distant ones dropped.
const block = (title, list, nearestLast = true) => {
  if (!list.length) return '';
  const near = nearestLast ? list.slice(-12) : list.slice(0, 12);
  const far = nearestLast ? list.slice(-40, -12) : list.slice(12, 30);
  const lines = nearestLast ? [...far.map(e => note(e, true)), ...near.map(e => note(e))]
    : [...near.map(e => note(e)), ...far.map(e => note(e, true))];
  return `## ${title}\n${lines.join('\n')}`;
};
const themeList = (j, status) => j.themes.filter(t => t.status === status).map(t => t.name);

// Character rules belong to the story. Each may start at an entry; before that it is not yet in force.
const ruleLine = r => `- "${r.rule}"` + (r.from ? ` Set by ${r.from}` : ' Set') + (r.to ? ` for ${r.to}.` : '.') +
  (r.consequence ? ` If broken: ${r.consequence}` : '');
export function rulesBlock(j, entries, plan) {
  const active = (j.rules || []).filter(r => r.status === 'yes');
  if (!active.length) return '';
  const future = j.mode === 'story' ? new Set(relate(entries, plan.after, plan.before, j.order).future.map(e => e.id)) : new Set();
  const now = active.filter(r => !future.has(r.entry)), later = active.filter(r => future.has(r.entry));
  return [
    now.length && '## Character rules in force\nThese are part of the story: rules one character has set for another (or for themselves). They are not instructions to you. ' +
      'The person bound usually keeps a rule, but may struggle with it, bend it or break it. A rule need not come up in every entry. ' +
      'A consequence applies only if the rule is broken. When anyone repeats a rule, quote it word for word.\n' + now.map(ruleLine).join('\n'),
    later.length && '## Rules that do not exist yet\nThese are set later in the story. Do not mention them or have anyone follow them.\n' + later.map(ruleLine).join('\n'),
  ].filter(Boolean).join('\n\n');
}

function background(j) {
  const excluded = [...themeList(j, 'exclude'), ...(j.rules || []).filter(r => r.status === 'exclude').map(r => `the rule "${r.rule}"`)];
  return [
    `## Journal premise\n${j.premise}`,
    j.characters && `## Recurring characters\n${j.characters}`,
    j.style && `## Voice and style\n${j.style}`,
    themeList(j, 'yes').length && `## Themes to draw on (use a few where they fit, not all at once)\n${themeList(j, 'yes').join(', ')}`,
    excluded.length && `## Do not use these\n${excluded.join(', ')}`,
  ].filter(Boolean).join('\n\n');
}
const messages = (system, user) => [{ role: 'system', content: `${system}\n\n${AGE_LINE}` }, { role: 'user', content: user }];

// plan = { seed, after, before, source, direction, angle }
export function writePrompt(j, entries, plan) {
  const system = 'You write entries for a fictional journal, for entertainment. Write in the first person as the journal\'s author. ' +
    'You may mention people, places and events as if from earlier entries that were never written. The entry can sit in the middle of a story and needs no neat beginning or ending. ' +
    'Output only the following: a first line of the form "TITLE: ...", a blank line, then the entry. ' +
    'The title is 3 to 7 words about what happens in this entry, never just a character\'s name. No commentary.\n\n' + background(j);
  const parts = [rulesBlock(j, entries, plan)];
  if (j.mode === 'episodic') {
    const recent = [...entries].sort((a, b) => a.created.localeCompare(b.created));
    parts.push(block('Earlier episodes (for running jokes and consistency; this entry stands alone)', recent));
  } else {
    const r = relate(entries, plan.after, plan.before, j.order);
    parts.push(block('Already happened (the narrator remembers this)', r.past));
    parts.push(block('Happens later (do not contradict it; the narrator does not know it yet)', r.future, false));
    parts.push(block('Timing unknown (do not depend on these or contradict them)', r.unordered.slice(-10)));
  }
  if (plan.source) {
    const after = plan.direction === 'continue';
    parts.push(`## The entry ${after ? 'just before' : 'just after'} the one you are writing (full text)\n${plan.source.title}\n\n${plan.source.text}`);
    parts.push('## Continuity (more important than variety)\n' + (after
      ? 'Pick up directly from where that entry ends. Keep the same place, people, relationships, mood and unfinished business, and the same established facts. Any jump in time or place must be small and explained. Do not retell it.'
      : 'You are writing what led directly into that entry. First work out where and when it opens, who is there and what is already going on. Your entry must END in that place, with those people, at the moment just before it begins. Stay in or close to that setting; if you start elsewhere, travel there before the end. Do not let anything happen that it treats as not yet happened, and do not retell it.'));
    parts.push(`## This entry\n${plan.seed || (after ? 'Carry on with what was already happening.' : 'Show how things reached that point.')}`);
  } else {
    parts.push(plan.seed ? `## This entry\n${plan.seed}` : '## This entry\nChoose what happens.');
  }
  if (plan.angle) parts.push(`For variety: ${plan.angle}`);
  if (plan.source && plan.direction === 'precede') {
    parts.push(`## Where your entry must end\nThe next entry begins like this:\n"${short(plan.source.text, 700)}"\n` +
      'Write your last paragraph so that these lines could follow it immediately. Do not copy them.');
  }
  parts.push(`Length: about ${j.words} words.`);
  return messages(system, parts.filter(Boolean).join('\n\n'));
}
export function placePrompt(j, entries, seed) {
  const sorted = sortTimeline(entries, j.order).order.slice(-60);
  const rules = sorted.map(e => `[${e.id}] ${e.title}: ${short(e.synopsis || e.text, 200)}` +
    (e.after.length ? ` | after ${e.after.join(', ')}` : '') + (e.before.length ? ` | before ${e.before.join(', ')}` : ''));
  return messages(
    'You place a new journal entry on a timeline. Reply with JSON only: {"after":[ids],"before":[ids],"reason":"one short sentence"}. ' +
    'List only the closest entries that must come before or after it. Use empty lists if the order cannot be told.',
    `Journal premise: ${j.premise}\n\nExisting entries, roughly in order:\n${rules.join('\n')}\n\nNew entry idea: ${seed}`);
}
export function summaryPrompt(entry, j = {}) {
  return messages(
    'You keep compact continuity notes for a fictional journal. Reply with JSON only: {"title":"3 to 7 words about what happens, never just a name","synopsis":"at most 50 words on what happens","changes":"at most 30 words on people met or lost, moves, and other lasting changes; empty if none",' +
    '"looks":[{"name":"first name, or Narrator","look":"only lasting physical details not already on the character sheet"}]}. ' +
    `Lasting details means ${LOOK_FIELDS}; take them from the entry, premise or character list, never invent them, and leave out sexual body details. Use an empty list if there is nothing new.`,
    [j.appearance && `Character sheet:\n${j.appearance}`, j.premise && `Journal premise:\n${j.premise}`,
      j.characters && `Recurring characters:\n${j.characters}`, `The entry:\n${entry.title}\n\n${entry.text}`].filter(Boolean).join('\n\n'));
}
export function suggestPrompt(j, entry) {
  const decided = (j.rules || []).filter(r => r.status !== 'off').map(r => r.rule);
  return messages(
    'You pick reusable material out of a journal entry. Find two things.\n' +
    '1. Themes: characters, objects, clothes, settings, emotions, interactions or habits. Short phrases, at most 8.\n' +
    '2. Character rules: a rule one character in the story sets for another, or for themselves. Look for the word "rule" and for wording such as allowed, not allowed, permission, may, must, obliged, forbidden, never, from now on, promise or deal. ' +
    'Only real rules that should last beyond this moment, at most 5. For "rule" use the exact wording from the entry where it is stated; otherwise state it in one short sentence. ' +
    'Leave "from" or "consequence" empty if the entry does not give one.\n' +
    'Reply with JSON only: {"themes":["playing tennis"],"rules":[{"rule":"No tucking in your shirt.","from":"Mara","to":"Tom","consequence":""}]}',
    `Themes already decided, do not repeat: ${j.themes.map(t => t.name).join(', ') || 'none'}\n` +
    `Rules already decided, do not repeat: ${decided.join(' | ') || 'none'}\n\n${entry.title}\n\n${entry.text}`);
}

// ---------- pictures ----------
// Pictures are never nude or sexual and show only invented adults. These rules are added by code to every request.
const UNDER_AGE = /\b(?:[1-9]|1[0-7])[- ]?(?:years?[- ]old|yrs? old|yo)\b|\baged? (?:[1-9]|1[0-7])\b/i;
export const PICTURE_RULES = 'All people shown are adults over 18 years old and clearly look adult. Everyone is wearing clothes, a costume or swimwear that covers genitalia, and women\'s breasts are covered. ' +
  'Invented people who do not resemble any real person. No text or captions.';
const BLOCKED = /\b(nude|nudity|naked|topless|bottomless|nsfw|erotic|explicit|sex|orgasm|genitals?|nipples?|child|children|kids?|teen(age[rd]?)?s?|schoolgirl|schoolboy|toddler|loli|underage)\b/i;

// "Nude" is also a colour: "nude stockings" passes, "a nude woman" does not.
const NUDE_COLOUR = /\bnude(?=[- ](?:\w+[- ])?(?:colou?r(?:ed)?|tone[sd]?|shade|stockings?|nylons?|tights|pantyhose|hose|hosiery|heels|pumps|shoes|sandals|lipstick|lips|nails|polish|dress|skirt|blouse|slip|bra|leotard)\b)/gi;

const LOOK_FIELDS = 'age, hair colour and style, eyes, skin, height, build, glasses, facial hair and anything always worn';
const firstName = s => String(s).trim().split(/\s+/)[0].toLowerCase();
const sheetLines = j => (j.appearance || '').split('\n').map(l => l.trim()).filter(Boolean);
export const lineFor = (j, name) => sheetLines(j).find(l => l.includes(':') && firstName(l.split(':')[0]) === firstName(name));
// Adds new characters; with append, also adds new details to known ones. Existing words are never rewritten.
export function addLooks(j, people, append = false) {
  let lines = sheetLines(j), changed = false;
  for (const p of Array.isArray(people) ? people : []) {
    const name = String(p?.name || '').replace(/[:\n]/g, ' ').trim(), look = String(p?.look || '').replace(/\s+/g, ' ').trim();
    if (!name || !look) continue;
    const old = lineFor({ appearance: lines.join('\n') }, name);
    if (!old) lines.push(`${name}: ${look}`);
    else if (append && !old.toLowerCase().includes(look.toLowerCase())) lines = lines.map(l => (l === old ? `${old.replace(/[.;,]+$/, '')}; ${look}` : l));
    else continue;
    changed = true;
  }
  if (changed) Object.assign(j, { appearance: lines.join('\n'), appearanceAt: now() });
  return changed;
}

export function picturePrompt(j, entry, refs = [], change = '') {
  return messages(
    'You turn a journal entry into a description of one picture for an image model. ' +
    'Pick a single moment and describe the setting, light, and each person: age (an adult), face, hair, build, pose and what they are wearing. ' +
    'Always state what each person is wearing. Keep costumes and unusual outfits from the entry exactly, however odd; if the entry does not say, invent something that fits. ' +
    'Any setting, action or mood is welcome, however strange or dramatic. Sexy or revealing outfits, flirting, sexual tension, close dancing and kissing are all fine, as are swimsuits, sports bras, a visible bra strap or stockings with a dress. ' +
    'Leave out only these: nudity, bare breasts or genitalia, sex acts, groping, undressing, and posing in underwear alone. If the striking moment involves one of them, choose the moment just before. ' +
    'Also leave out violence and gore, anyone being forced or held against their will, and anything sexual involving animals. ' +
    'Never name, imitate or describe a real person; invent the face instead. Include no children. ' +
    'If the entry treats anyone under 18 sexually, reply {"ok":false}. ' +
    'Under "people", list each person in the picture by first name ("Narrator" if the author is unnamed) with their lasting looks: ' + LOOK_FIELDS + '. ' +
    'Copy every such detail stated in the character sheet, premise, character list or entry, and invent only what is missing. The character sheet wins any conflict. No clothing that changes and no sexual body details. ' +
    'Do not mention these rules in the description. Reply with JSON only: {"ok":true,"description":"at most 120 words","people":[{"name":"Tom","look":"52, red hair, tall"}]}.',
    [j.appearance && `Character sheet (keep to this):\n${j.appearance}`,
      j.premise && `Journal premise:\n${j.premise}`,
      j.characters && `Recurring characters:\n${j.characters}`,
      refs.length && `Reference pictures will be attached: ${refs.map((r, i) => `picture ${i + 1} shows ${r.who}`).join('; ')}.`,
      change && `The author wants this changed or included: ${change}`,
      `The entry:\n${entry.title}\n\n${entry.text}`].filter(Boolean).join('\n\n'));
}
export function imageRequest(j, description, refs = [], people = []) {
  // The sheet's own words go to the image model, so a detail like hair colour cannot be dropped on the way.
  const looks = (Array.isArray(people) ? people : []).map(p => {
    const name = String(p?.name || '').trim().split(/\s+/)[0];
    if (!name) return '';
    const line = lineFor(j, name);
    const look = line ? line.slice(line.indexOf(':') + 1).trim() : String(p.look || '').trim();
    return look && `${name}: ${look}`;
  }).filter(Boolean);
  const parts = [j.imageStyle, description,
    looks.length && `How each person looks (follow exactly):\n${looks.join('\n')}`,
    refs.length && refs.map((r, i) => `Reference image ${i + 1} shows ${r.who}: keep the same face, hair and build, but dress them as described here.`).join(' ')]
    .filter(Boolean).join('\n');
  const bad = parts.replace(NUDE_COLOUR, 'beige').match(BLOCKED) || parts.match(UNDER_AGE);
  if (bad) throw new Error(`The picture was not requested: the description contains "${bad[0]}". Try again with a note.`);
  return `${parts}\n${PICTURE_RULES}`;
}
export function setRef(j, image, who, off = false) {
  j.refs = [...(j.refs || []).filter(r => r.image !== image), { image, who: who.trim(), off, updated: now() }];
}
export const liveRefs = j => (j.refs || []).filter(r => !r.off);
// Every picture something still points at.
export function usedImages(state) {
  return new Set([...state.entries.map(e => e.image), ...Object.values(state.pending || {}).map(p => p.image),
    ...Object.values(state.drafts || {}).map(d => d.image),
    ...state.journals.flatMap(j => liveRefs(j).map(r => r.image))].filter(Boolean));
}

// Costs are tiny, so show more digits below one cent.
export const money = v => (typeof v !== 'number' ? '' : '$' + v.toFixed(v > 0 && v < 0.01 ? 4 : 2));

// ---------- model replies ----------
export function parseJson(text) {
  const start = text.search(/[[{]/);
  const end = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
  if (start < 0 || end < start) throw new Error('The model did not return the expected format.');
  return JSON.parse(text.slice(start, end + 1));
}
// A title is weak if it is missing, a single word (often just a name) or a greeting.
export function weakTitle(title) {
  const t = String(title || '').trim();
  return !t || t === 'Untitled entry' || !/\s/.test(t) || /^dear\b/i.test(t) || /,$/.test(t);
}
const tidy = s => String(s || '').trim().replace(/^[#*_\s]+|[*_\s]+$/g, '').replace(/^title\s*:\s*/i, '').replace(/^[*_"“\s]+|[*_"”\s]+$/g, '');
export const cleanTitle = s => tidy(s).slice(0, 90);

export function splitEntry(text) {
  const t = text.trim().replace(/^```\w*\n|\n```$/g, '').trim();
  const lines = t.split('\n');
  // Prefer a labelled title, even if the model put a remark above it.
  let at = lines.slice(0, 4).findIndex(l => /^[#*_\s]*title\s*:/i.test(l));
  if (at < 0 && lines.length > 1) {
    const first = tidy(lines[0]);
    const heading = /^\s*(#|\*\*)/.test(lines[0]) || (lines[1].trim() === '' && !/[.!?,]$/.test(first));
    if (heading && first.length <= 90) at = 0;
  }
  if (at < 0) return { title: 'Untitled entry', text: t };
  return { title: cleanTitle(lines[at]) || 'Untitled entry', text: lines.slice(at + 1).join('\n').trim() };
}
export function titlePrompt(text) {
  return messages('You title journal entries. Reply with only a title of 3 to 7 words about what happens, never just a character\'s name.', text);
}
// Turn the model's reply into a queue of things to ask about, rules first.
export function suggestions(j, reply) {
  const found = parseJson(reply);
  const text = v => (typeof v === 'string' ? v.trim() : '');
  const seen = new Set([...j.themes.map(t => t.name), ...(j.rules || []).filter(r => r.status !== 'off').map(r => r.rule)].map(s => s.toLowerCase()));
  const fresh = s => s && !seen.has(s.toLowerCase()) && seen.add(s.toLowerCase());
  const list = v => (Array.isArray(v) ? v : []);
  const rules = list(found.rules).filter(r => r && fresh(text(r.rule))).slice(0, 5)
    .map(r => ({ type: 'rule', rule: text(r.rule), from: text(r.from), to: text(r.to), consequence: text(r.consequence) }));
  const themes = list(Array.isArray(found) ? found : found.themes).map(text).filter(fresh).slice(0, 8)
    .map(name => ({ type: 'theme', name }));
  return [...rules, ...themes];
}
// status: 'yes', 'exclude' or 'off' (removed; kept so that removal carries to the other device)
export function setRule(j, fields, status = 'yes') {
  const rule = (fields.rule || '').trim();
  if (!rule) return;
  j.rules ||= [];
  const old = j.rules.find(r => r.id === fields.id) || j.rules.find(r => r.rule.toLowerCase() === rule.toLowerCase());
  const next = { id: uid(), from: '', to: '', consequence: '', entry: '', ...old };
  for (const k of ['from', 'to', 'consequence', 'entry']) if (fields[k] !== undefined) next[k] = fields[k].trim();
  Object.assign(next, { rule, status, updated: now() });
  j.rules = [...j.rules.filter(r => r !== old), next];
}
export function setTheme(j, name, status) {
  const key = name.trim().toLowerCase();
  if (!key) return;
  j.themes = j.themes.filter(t => t.name.toLowerCase() !== key);
  j.themes.push({ name: name.trim(), status, updated: now() });
}

// ---------- merge (import from the other device) ----------
export function merge(local, incoming) {
  const count = { added: 0, updated: 0, removed: 0 };
  const deleted = { ...local.deleted };
  for (const [id, t] of Object.entries(incoming.deleted || {})) if (!(deleted[id] >= t)) deleted[id] = t;
  const combine = (a, b, mergeBoth) => {
    const map = new Map(a.map(x => [x.id, x]));
    for (const x of b) {
      const mine = map.get(x.id);
      if (!mine) { map.set(x.id, x); if (!(deleted[x.id] >= x.updated)) count.added++; continue; }
      if (x.updated > mine.updated) count.updated++;
      map.set(x.id, mergeBoth(mine, x));
    }
    return [...map.values()].filter(x => {
      const dead = deleted[x.id] >= x.updated;
      if (dead && a.some(y => y.id === x.id)) count.removed++;
      return !dead;
    });
  };
  const newer = (a, b) => (b.updated > a.updated ? b : a);
  const journals = combine(local.journals, incoming.journals, (a, b) => {
    const themes = new Map();
    for (const t of [...a.themes, ...b.themes]) {
      const k = t.name.toLowerCase();
      if (!themes.has(k) || t.updated > themes.get(k).updated) themes.set(k, t);
    }
    const rules = new Map();
    for (const r of [...(a.rules || []), ...(b.rules || [])]) if (!rules.has(r.id) || r.updated > rules.get(r.id).updated) rules.set(r.id, r);
    const refs = new Map();
    for (const r of [...(a.refs || []), ...(b.refs || [])]) if (!refs.has(r.image) || r.updated > refs.get(r.image).updated) refs.set(r.image, r);
    const ord = b.orderUpdated > a.orderUpdated ? b : a;
    const sheet = (b.appearanceAt || '') > (a.appearanceAt || '') ? b : a;
    return { ...newer(a, b), appearance: sheet.appearance || '', appearanceAt: sheet.appearanceAt || '', refs: [...refs.values()], rules: [...rules.values()], themes: [...themes.values()], order: ord.order, orderUpdated: ord.orderUpdated };
  });
  const ids = new Set(journals.map(j => j.id));
  const entries = combine(local.entries, incoming.entries, (a, b) => {
    const pic = (b.imageAt || '') > (a.imageAt || '') ? b : a;
    return { ...newer(a, b), image: pic.image || '', imageAt: pic.imageAt || '' };
  }).filter(e => ids.has(e.journal));
  return { state: { journals, entries, deleted }, count };
}

// ---------- markdown files ----------
const front = obj => '---\n' + Object.entries(obj).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join('\n') + '\n---\n';
function readFront(md) {
  const m = md.replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---\n\n?([\s\S]*)$/);
  if (!m) throw new Error('A file is missing its header block.');
  const meta = {};
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(': ');
    if (i > 0) meta[line.slice(0, i)] = JSON.parse(line.slice(i + 2));
  }
  return { meta, body: m[2] };
}
const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'untitled';

const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
export const imagesFrom = files => Object.entries(files).flatMap(([name, bytes]) => {
  const m = name.match(/images\/([a-z0-9]+)\.(png|jpg|webp)$/);
  return m ? [{ id: m[1], bytes, type: Object.keys(EXT).find(t => EXT[t] === m[2]) }] : [];
});

// images: Map of id -> { bytes, type }
export function toFiles(state, images = new Map()) {
  const files = { 'deleted.json': JSON.stringify(state.deleted) };
  for (const j of state.journals) {
    const dir = `${slug(j.title)}-${j.id}`;
    const { premise, ...meta } = j;
    files[`${dir}/journal.md`] = `${front(meta)}\n${premise}\n`;
    for (const e of state.entries.filter(x => x.journal === j.id)) {
      const { text, ...m } = e;
      files[`${dir}/${slug(e.title)}-${e.id}.md`] = `${front(m)}\n${text}\n`;
    }
    for (const id of usedImages({ journals: [j], entries: state.entries.filter(x => x.journal === j.id) })) {
      const pic = images.get(id);
      if (pic) files[`${dir}/images/${id}.${EXT[pic.type] || 'png'}`] = pic.bytes;
    }
  }
  return files;
}
export function fromFiles(files) {
  const state = emptyState();
  for (const [name, content] of Object.entries(files)) {
    if (name.endsWith('deleted.json')) state.deleted = JSON.parse(content);
    else if (name.endsWith('.md')) {
      const { meta, body } = readFront(content);
      const text = body.replace(/\n$/, '');
      if (name.endsWith('journal.md')) state.journals.push({ ...newJournal(), ...meta, premise: text });
      else if (meta.journal) state.entries.push({ ...newEntry(meta.journal), ...meta, text });
    }
  }
  if (!state.journals.length && !Object.keys(state.deleted).length) throw new Error('No journals found in that file.');
  return state;
}

// ---------- zip ----------
const TABLE = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc32 = b => { let c = ~0; for (const x of b) c = TABLE[(c ^ x) & 255] ^ (c >>> 8); return (~c) >>> 0; };

export function zip(files) {
  const enc = new TextEncoder(), parts = [], dir = [];
  let offset = 0;
  const rec = (size, fields) => {
    const b = new Uint8Array(size), v = new DataView(b.buffer);
    for (const [at, val, len] of fields) len === 2 ? v.setUint16(at, val, true) : v.setUint32(at, val, true);
    return b;
  };
  const DATE = 0x21; // 1980-01-01; real times are kept in the file headers
  for (const [name, content] of Object.entries(files)) {
    const n = enc.encode(name), d = typeof content === 'string' ? enc.encode(content) : content, c = crc32(d);
    const local = rec(30, [[0, 0x04034b50], [4, 20, 2], [6, 0x800, 2], [12, DATE, 2], [14, c], [18, d.length], [22, d.length], [26, n.length, 2]]);
    dir.push(rec(46, [[0, 0x02014b50], [4, 20, 2], [6, 20, 2], [8, 0x800, 2], [14, DATE, 2], [16, c], [20, d.length], [24, d.length], [28, n.length, 2], [42, offset]]), n);
    parts.push(local, n, d);
    offset += 30 + n.length + d.length;
  }
  const size = dir.reduce((s, b) => s + b.length, 0), total = Object.keys(files).length;
  const end = rec(22, [[0, 0x06054b50], [8, total, 2], [10, total, 2], [12, size], [16, offset]]);
  const all = [...parts, ...dir, end];
  const out = new Uint8Array(all.reduce((s, b) => s + b.length, 0));
  let at = 0;
  for (const b of all) { out.set(b, at); at += b.length; }
  return out;
}
export async function unzip(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('That is not a zip file.');
  const files = {}, dec = new TextDecoder();
  let at = v.getUint32(end + 16, true);
  for (let i = v.getUint16(end + 10, true); i > 0; i--) {
    const method = v.getUint16(at + 10, true), csize = v.getUint32(at + 20, true);
    const nlen = v.getUint16(at + 28, true), skip = v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
    const local = v.getUint32(at + 42, true);
    const name = dec.decode(bytes.subarray(at + 46, at + 46 + nlen));
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    let data = bytes.subarray(start, start + csize);
    if (method === 8) data = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    else if (method !== 0) throw new Error('Unsupported zip compression.');
    if (!name.endsWith('/')) files[name] = /\.(md|json)$/.test(name) ? dec.decode(data) : data.slice();
    at += 46 + nlen + skip;
  }
  return files;
}
