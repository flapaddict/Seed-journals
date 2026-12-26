import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../core.js';

const j = c.newJournal({ premise: 'A man quits.' });
const E = (id, f = {}) => c.newEntry(j.id, { id, title: id, synopsis: 'syn-' + id, text: 'text ' + id, ...f });

test('entries written out of order sort by their rules', () => {
  const death = E('death'), quit = E('quit', { before: ['death'] }), mid = E('mid', { after: ['quit'], before: ['death'] });
  assert.deepEqual(c.sortTimeline([death, quit, mid]).order.map(e => e.id), ['quit', 'mid', 'death']);
});
test('loops are refused and flagged', () => {
  const a = E('a'), b = E('b', { after: ['a'] });
  assert.equal(c.makesLoop([a, b], ['b'], ['a']), true);
  assert.equal(c.makesLoop([a, b], ['a'], ['b']), false);
  assert.equal(c.sortTimeline([{ ...a, after: ['b'] }, b]).looped.size, 2);
});
test('past, future and unknown are separated in the prompt', () => {
  const list = [E('a'), E('z', { after: ['a'] }), E('u')];
  const [sys, user] = c.writePrompt(j, list, { seed: 's', after: ['a'], before: ['z'] });
  assert.ok(sys.content.endsWith(c.AGE_LINE));
  const [past, future, unknown] = user.content.split(/## (?=Happens later|Timing unknown)/);
  assert.ok(past.includes('syn-a') && future.includes('syn-z') && unknown.includes('syn-u'));
  assert.ok(!user.content.includes('text a'), 'full text of old entries is not sent');
});
test('precede is told where to end; continue is not', () => {
  const src = E('a', { text: 'The ferry horn sounded. ' + 'x '.repeat(900) });
  const ask = direction => c.writePrompt(j, [src], { seed: '', after: [], before: ['a'], source: src, direction })[1].content;
  assert.ok(ask('precede').includes('## Where your entry must end\nThe next entry begins like this:\n"The ferry horn sounded.'));
  assert.ok(!ask('continue').includes('Where your entry must end'));
});
test('every request carries the age line', () => {
  for (const m of [c.placePrompt(j, [], 's'), c.summaryPrompt(E('a')), c.suggestPrompt(j, E('a'))]) assert.ok(m[0].content.includes(c.AGE_LINE));
});
test('continue and precede insert directly beside an entry', () => {
  const list = [E('a'), E('b', { after: ['a'] })];
  assert.deepEqual(c.neighborRules(list, 'a', 'continue'), { after: ['a'], before: ['b'] });
  assert.deepEqual(c.neighborRules(list, 'b', 'precede'), { after: ['a'], before: ['b'] });
});
test('deleting a middle entry keeps the order around it', () => {
  const s = { journals: [j], deleted: {}, entries: [E('a'), E('b', { after: ['a'] }), E('c', { after: ['b'] })] };
  c.removeEntry(s, 'b');
  assert.deepEqual(s.entries.find(e => e.id === 'c').after, ['a']);
});
test('export to zip and import is lossless', async () => {
  const jj = { ...j, themes: [{ name: 'bowties', status: 'yes', updated: c.now() }] };
  const s = { journals: [jj], entries: [E('a', { text: '---\nlooks like a header\n\ncafé ☕' })], deleted: { x: c.now() } };
  assert.deepEqual(c.fromFiles(await c.unzip(c.zip(c.toFiles(s)))), s);
});
test('import merges both devices and respects deletions', () => {
  const t = n => `2026-01-0${n}T00:00:00Z`;
  const base = { ...j, updated: t(1), themes: [] };
  const laptop = { journals: [{ ...base, themes: [{ name: 'A', status: 'yes', updated: t(2) }] }], entries: [E('a', { updated: t(1) }), E('b', { updated: t(1) })], deleted: {} };
  const phone = { journals: [{ ...base, themes: [{ name: 'B', status: 'exclude', updated: t(3) }] }], entries: [E('a', { updated: t(3), text: 'newer' }), E('p', { updated: t(2) })], deleted: { b: t(2) } };
  const { state, count } = c.merge(laptop, phone);
  assert.deepEqual(state.entries.map(e => e.id).sort(), ['a', 'p']);
  assert.equal(state.entries.find(e => e.id === 'a').text, 'newer');
  assert.equal(state.journals[0].themes.length, 2);
  assert.deepEqual(count, { added: 1, updated: 1, removed: 1 });
});
test('model replies are tolerated when messy', () => {
  assert.deepEqual(c.parseJson('Sure!\n```json\n["a"]\n```'), ['a']);
  assert.deepEqual(c.splitEntry('# Day One\n\nHello.'), { title: 'Day One', text: 'Hello.' });
});
test('titles are read from a label and weak ones are spotted', () => {
  assert.deepEqual(c.splitEntry('**TITLE: The Last Train**\n\nTodd snored.'), { title: 'The Last Train', text: 'Todd snored.' });
  assert.deepEqual(c.splitEntry('Sure.\nTitle: A Floor to Sleep On\n\nBody'), { title: 'A Floor to Sleep On', text: 'Body' });
  assert.equal(c.splitEntry('I woke early.\nThen left.').title, 'Untitled entry');
  for (const t of ['Todd', 'Untitled entry', 'Dear journal', '']) assert.ok(c.weakTitle(t), t);
  assert.ok(!c.weakTitle('Todd buys a boat'));
});
test('a rule is in force after the entry that sets it, not before', () => {
  const jr = c.newJournal({ premise: 'p' });
  c.setRule(jr, { rule: 'Never tuck in your shirt.', from: 'Mara', to: 'Tom', entry: 'b' });
  const list = [E('a'), E('b', { after: ['a'] }), E('c', { after: ['b'] })];
  const ask = (after, before) => c.writePrompt(jr, list, { seed: '', after, before })[1].content;
  assert.ok(ask(['c'], []).includes('## Character rules in force'));
  assert.ok(ask(['c'], []).includes('- "Never tuck in your shirt." Set by Mara for Tom.'));
  const earlier = ask([], ['a']);
  assert.ok(earlier.includes('## Rules that do not exist yet') && !earlier.includes('rules in force'));
  c.setRule(jr, { rule: 'Never tuck in your shirt.' }, 'exclude');
  assert.equal(jr.rules.length, 1);
  assert.ok(c.writePrompt(jr, list, { seed: '', after: [], before: [] })[0].content.includes('the rule "Never tuck in your shirt."'));
});
test('suggestions skip what is decided; rules merge between devices', () => {
  const a = c.newJournal({ premise: 'p' }), b = structuredClone(a);
  c.setTheme(a, 'bowties', 'yes'); c.setRule(a, { rule: 'One.' });
  const q = c.suggestions(a, '{"themes":["Bowties","tennis"],"rules":[{"rule":"one."},{"rule":"Two.","to":"Tom"}]}');
  assert.deepEqual(q.map(x => x.rule || x.name), ['Two.', 'tennis']);
  c.setRule(b, { rule: 'Two.' });
  const wrap = x => ({ journals: [x], entries: [], deleted: {} });
  assert.equal(c.merge(wrap(a), wrap(b)).state.journals[0].rules.length, 2);
});
test('picture requests always carry the rules and refuse unsafe descriptions', () => {
  const jr = c.newJournal({ premise: 'p' });
  const prompt = c.imageRequest(jr, 'Tom, 52, in a linen shirt at a cafe.', [{ who: 'Tom' }]);
  assert.ok(prompt.endsWith(c.PICTURE_RULES) && prompt.includes('Reference image 1 shows Tom'));
  for (const d of ['a nude man', 'a topless woman', 'two teenagers']) assert.throws(() => c.imageRequest(jr, d), /not requested/);
  assert.ok(c.picturePrompt(jr, E('a'))[0].content.includes(c.AGE_LINE));
});
test('pictures and references survive export, import and merge', async () => {
  const jr = c.newJournal({ premise: 'p' });
  c.setRef(jr, 'img2', 'Tom');
  const s = { journals: [jr], entries: [E('a', { journal: jr.id, image: 'img1', imageAt: '2026-01-02' })], deleted: {} };
  const pic = n => ({ bytes: new Uint8Array([137, 80, 0, 255, n]), type: 'image/png' });
  const files = await c.unzip(c.zip(c.toFiles(s, new Map([['img1', pic(1)], ['img2', pic(2)]]))));
  assert.deepEqual(c.imagesFrom(files).map(p => [p.id, [...p.bytes], p.type]).sort(), [['img1', [...pic(1).bytes], 'image/png'], ['img2', [...pic(2).bytes], 'image/png']]);
  assert.deepEqual(c.fromFiles(files), s);
  const laterText = structuredClone(s); Object.assign(laterText.entries[0], { image: '', imageAt: '', updated: '2999-01-01' });
  assert.equal(c.merge(s, laterText).state.entries[0].image, 'img1');
});
test('swimwear is allowed in pictures', () => {
  const jr = c.newJournal({ premise: 'p' });
  assert.ok(c.imageRequest(jr, 'A woman of 30 in a bikini and a man in swim trunks on a beach.').includes('bikini'));
});
test('date-night clothing and tension are not blocked', () => {
  const jr = c.newJournal({ premise: 'p' });
  c.imageRequest(jr, 'Two adults on a date, sexual tension, a sexy dress with stockings, a tank top showing a bra strap, lace lingerie trim, chicken breasts on the table.');
});
test('nude passes as a colour only', () => {
  const jr = c.newJournal({ premise: 'p' });
  for (const d of ['She wears nude stockings.', 'Nude-coloured heels and a red dress.', 'sheer nude silk stockings']) assert.ok(c.imageRequest(jr, d).includes(d));
  for (const d of ['a nude woman', 'He poses nude.', 'a nude figure in stockings']) assert.throws(() => c.imageRequest(jr, d), /not requested/);
});
test('costs are readable', () => {
  assert.equal(c.money(0.0042), '$0.0042'); assert.equal(c.money(0.035), '$0.04'); assert.equal(c.money(0), '$0.00'); assert.equal(c.money(undefined), '');
});
test('the character sheet reaches the image model and is only ever added to', () => {
  const jr = c.newJournal({ premise: 'A red-haired man quits.' });
  assert.ok(c.picturePrompt(jr, E('a'))[1].content.includes('A red-haired man quits.'));
  c.addLooks(jr, [{ name: 'Tom', look: 'red hair, tall' }]);
  c.addLooks(jr, [{ name: 'Tom', look: 'brown hair' }, { name: 'Mara Lind', look: 'short black hair' }]);
  assert.equal(jr.appearance, 'Tom: red hair, tall\nMara Lind: short black hair');
  c.addLooks(jr, [{ name: 'tom', look: 'a scar on his chin' }], true);
  const prompt = c.imageRequest(jr, 'Two adults at a cafe.', [], [{ name: 'Tom', look: 'brown hair' }, { name: 'Mara', look: '' }]);
  assert.ok(prompt.includes('Tom: red hair, tall; a scar on his chin\nMara: short black hair'));
  assert.throws(() => c.imageRequest(jr, 'A 15 year old at a cafe.'), /not requested/);
});
