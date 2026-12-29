import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

function load(files = ['engine-skills', 'engine-script', 'engine-bible','engine-asset-prompt', 'engine-plan']) {
    const context = vm.createContext({});
    for (const name of files) {
        vm.runInContext(readFileSync(new URL('../static/js/drama-engine/' + name + '.js', import.meta.url), 'utf8'), context);
    }
    return context.DramaEngine;
}

const plain = obj => JSON.parse(JSON.stringify(obj));
const card = (id, name, fields = {}) => ({
    id, kind:'character', name, characterName:name, gender:'女', versions:[], adopted:'', ...fields,
});
const create = ({name, characterName, gender, voice, aliases, kind}) =>
    ({...card('new-' + name, name), kind, characterName, gender, voice, aliases});
const first = card('prior', '少女', {
    aliases:['走廊里的少女'], voice:'原有声线', voiceAudio:{url:'/assets/input/voice.wav'},
    versions:[{id:'chosen', url:'/assets/input/actor.png'}], adopted:'chosen',
});
const revealed = {kind:'character', name:'林雪', gender:'女', aliases:['少女', '走廊里的少女'], baseCharacter:'少女'};

test('flat assets do not merge a new character with a prior role without a reveal in the script', async () => {
    const engine = load(['engine-skills','engine-script','engine-bible','engine-asset-prompt','engine-plan','engine-cast-continuity']);
    engine.skills.getAssetPlanningInstructions = async () => '';
    const episode = {id:'e2', title:'第二集', adaptedScript:'△走廊里的少女看向林雪。'};
    const project = {episodes:[episode], assets:[first], bible:{characters:[first]}};
    const prior = plain(project);
    let calls = 0;
    const result = await engine.bible.buildOrMergeProjectBible({
        episode, project, newAsset:create,
        llm:async system => {
            calls++;
            assert.equal(system, engine.skills.RUNTIME_RULES.ASSETS_EXTRACT_CONTRACT + '\n');
            assert.match(system, /先对照 otherEpisodes 和 existingAssets 认出是谁/);
            assert.doesNotMatch(system, /首次揭示人物真名|assetLinks/);
            return {assets:[{kind:'character',id:'A01',name:'林雪',description:'黑发及肩，穿白色衬衣。'}]};
        },
    });
    assert.equal(calls, 1);
    assert.deepEqual(project, prior);
    for (const list of [result.bible.characters, result.assets]) {
        assert.equal(list.length, 2);
        assert.equal(list[0].name, '少女');
        assert.equal(list[0].adopted, 'chosen');
        assert.equal(list[0].voice, first.voice);
        assert.ok(list[0].aliases.includes('走廊里的少女'));
        assert.equal(list[1].name, '林雪');
        assert.ok(!list[1].identityHints?.length);
        assert.deepEqual(plain(list[1].aliases || []), []);
    }
    assert.equal(result.bible.characters[1].baseCharacter, undefined);
    assert.equal(result.assets[1].description, '黑发及肩，穿白色衬衣。');
    assert.equal(engine.plan.findAssetByName(result.assets,'character','林雪').id, 'new-林雪');
    assert.equal(engine.plan.findAssetByName(result.assets,'character','少女').id, 'prior');
});

test('existing name cards keep selected images, voice, decisions and earlier hints on repeated scans', () => {
    const {plan, bible} = load();
    const prior = card('named', '林雪', {
        voice:'固定声线', voiceAudio:{url:'/assets/input/voice.wav'}, identityHints:['原称'],
        versions:first.versions, adopted:'chosen', castLink:{sourceId:'prior',mode:'same'},
    });
    const data = {characters:[{...revealed, voice:'新声线', aliases:['少女','少女',null,42,{}]}]};
    let assets = [prior];
    let book = {characters:[prior]};
    for (let i=0;i<2;i++) {
        assets = plan.mergeExtractedAssets(assets, data, create);
        book = bible.mergeBibleIncremental(book, data);
    }
    for (const list of [assets,book.characters]) {
        assert.equal(list.length, 1);
        const entry = list[0];
        for (const key of ['voice','voiceAudio','versions','adopted','castLink']) assert.deepEqual(plain(entry[key]),prior[key]);
        assert.deepEqual(plain(entry.identityHints),['原称','少女']);
    }
});

test('人物称呼不按职业或年龄名单屏蔽，明确别名按同一规则匹配', () => {
    for (const files of [['engine-skills','engine-bible','engine-asset-prompt','engine-plan','engine-cast-continuity'], ['engine-plan']]) {
        const {plan} = load(files);
        for (const name of ['少年','女孩','走廊里的少女','护士','服务员','保安','调度员']) {
            const source = card('prior',name);
            const named = card('named','林雪');
            for (const [a,b] of [[source,named],[named,source]]) {
                const result=plan.mergeExtractedAssets([a],{characters:[b]},create);
                assert.equal(result.length,2);
                assert.equal(result[1].characterName,b.name);
                const linked={...a,aliases:[b.name]};
                assert.equal(plan.findAssetByName([linked],'character',b.name)?.id,linked.id);
            }
        }
    }
});

test('multiple possible aliases never pick a card by iteration order', () => {
    const {plan,bible} = load();
    const people = [card('a','张宁',{aliases:['红叶']}),card('b','许颖',{aliases:['红叶']})];
    assert.equal(plan.findAssetByName(people, 'character','红叶'), null);
    for (const aliases of [['红叶'],['张宁','许颖'],['许颖','张宁']]) {
        const row = {name:'林雪',aliases};
        const book = bible.mergeBibleIncremental({characters:people},{characters:[row]});
        for (const list of [book.characters,plan.mergeExtractedAssets(people,{characters:[row]},create),
            plan.mergeExtractedAssets(people,book,create)]) {
            assert.equal(list.length,3);
            assert.deepEqual(plain(list[2].identityHints),aliases);
            assert.deepEqual(plain(list[2].aliases || []),[]);
        }
    }
});

test('unique non-generic aliases still match while conflicting gender and separate looks remain separate', () => {
    const {plan,bible} = load();
    const people = [card('a','许颖',{aliases:['红叶']})];
    for (const row of [{name:'红叶'},{name:'许颖',aliases:['红叶']}]) {
        const book = bible.mergeBibleIncremental({characters:people},{characters:[row]});
        assert.equal(book.characters.length,1);
        const cards = plan.mergeExtractedAssets(people, {characters:[row]}, create);
        assert.equal(cards.length,1);
        assert.equal(cards[0].id,'a');
    }
    for (const row of [{name:'新名字',aliases:['红叶']}, {name:'红叶',gender:'男'}, {name:'许颖（童年）',aliases:['红叶'],baseCharacter:'许颖'}]) {
        assert.equal(bible.mergeBibleIncremental({characters:people},{characters:[row]}).characters.length,2);
        assert.equal(plan.mergeExtractedAssets(people,{characters:[row]},create).length,2);
    }
});

test('a project-specific temporary label is not promoted to a permanent alias or applied to scenes', () => {
    const engine = load();
    engine.castContinuity = {temporary:name => name==='神秘来客'};
    const prior = card('prior','神秘来客');
    const data = {characters:[{name:'林雪',aliases:['神秘来客']}], scenes:[{name:'剧场',aliases:['神秘来客']}]};
    const book = engine.bible.mergeBibleIncremental({characters:[prior]},data);
    const cards = engine.plan.mergeExtractedAssets([prior],book,create);
    assert.equal(cards.length,3);
    assert.deepEqual(plain(cards[1].identityHints),['神秘来客']);
    assert.deepEqual(plain(cards[2].aliases),['神秘来客']);
});
