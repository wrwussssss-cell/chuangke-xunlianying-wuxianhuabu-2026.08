import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const context = vm.createContext({});
for (const file of ['engine-skills.js', 'engine-video-prompt.js']) {
    const source = readFileSync(new URL('../static/js/drama-engine/' + file, import.meta.url), 'utf8');
    // Exercise the normalizer in the same VM without exposing a new browser API.
    vm.runInContext(source.replace('engine.videoPrompt = {', 'engine.videoPrompt = { normalizeStructuredStoryboard,'), context);
}
const { normalizeStructuredStoryboard, compileSegmentPrompt } = context.DramaEngine.videoPrompt;
const projectAssets = [
    { id: 'lead', kind: 'character', name: '许宁' },
    { id: 'old', kind: 'character', name: '少女' },
    { id: 'doctor', kind: 'character', name: '医生' },
    { id: 'guest', kind: 'character', name: '林安' },
    { id: 'room', kind: 'scene', name: '展厅' },
    { id: 'key', kind: 'prop', name: '铜钥匙' },
];
const shot = { action: '少女抬头。', visibleCharacterIds: ['lead'] };
function compile({ shots = [shot], board = {}, selected = [], assets = selected, mappedDialogue } = {}) {
    const pool = projectAssets.map((asset, i) => ({ ...asset, subject: i + 1 }));
    const storyboard = normalizeStructuredStoryboard({ shots, ...board }, pool, mappedDialogue || []);
    const references = pool.filter(ref => selected.includes(ref.id));
    return compileSegmentPrompt({ segment: { assets }, references, storyboard, mappedDialogue, projectAssets });
}
const ids = options => Array.from(compile(options).compiledRefs, ref => ref.id);

test('a generic mention cannot add an unrelated cast member to a fully declared board', () => {
    const result = compile({ selected: ['lead'], shots: [shot, { action: '医生的名牌。', visibleCharacterIds: [] }] });
    assert.equal(result.syncedAssetIds, null);
    assert.equal(result.compiledRefs.length, 1);
    assert.doesNotMatch(result.header, /少女|医生/);
    assert.match(result.body, /少女抬头/);
    assert.deepEqual(ids({ shots: [{ ...shot, visibleCharacterIds: [] }] }), []);
});

test('per-shot cast and dialogue override stray generic names in segment metadata', () => {
    assert.deepEqual(ids({ shots: [shot, { action: '回身。', visibleCharacterIds: ['old'] }] }), ['lead', 'old']);
    assert.deepEqual(ids({ board: { characterIds: ['lead', 'old'] } }), ['lead']);
    assert.ok(ids({ shots: [{ ...shot, dialogue: [{ speaker: '少女', text: '好。' }] }] }).includes('old'));
    assert.ok(ids({ mappedDialogue: [{ characterId: 'old', text: '好。' }] }).includes('old'));
    assert.deepEqual(ids({ selected: ['old'] }),['lead']);
    assert.deepEqual(ids({ assets: ['old'] }),['lead']);
});

test('legacy, mixed and text-only boards retain their fallback', () => {
    const legacy = { action: shot.action };
    assert.deepEqual(ids({ shots: [legacy] }), ['old']);
    assert.deepEqual(ids({ shots: [shot.action] }), ['old']);
    assert.deepEqual(ids({ shots: [shot, { action: '转身。' }] }), ['lead']);
});

test('legacy boards backfill only selected props and keep contiguous subject numbers', () => {
    const shots = [{ sceneId: 'room', action: '许宁把铜钥匙交给林安。' }];
    assert.deepEqual(ids({shots:[{...shots[0],visibleCharacterIds:['lead']}],assets:['key']}),['lead','room','key']);
    assert.deepEqual(ids({shots}),['lead','guest','room']);
    assert.deepEqual(ids({shots,selected:['key']}),['lead','guest','room','key']);
    const result = compile({ shots,assets:['key'] });
    assert.deepEqual(Array.from(result.syncedAssetIds), ['lead', 'guest', 'room', 'key']);
    assert.deepEqual(Array.from(result.compiledRefs, ref => ref.subject), [1, 2, 3, 4]);
    assert.deepEqual(ids({ shots, selected:['key'],board: { propIds: [] } }), ['lead', 'guest', 'room']);
    assert.deepEqual(ids({ shots, board: { propIds: ['key'] } }), ['lead', 'guest', 'room','key']);
});
