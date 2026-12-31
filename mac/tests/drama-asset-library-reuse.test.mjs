import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { sandbox } from './drama-system-capture.mjs';

const studio = readFileSync(new URL('../static/js/drama-studio.js', import.meta.url), 'utf8');
const entry = /\binit\(\);\s*\}\)\(\);\s*$/u;
assert.match(studio, entry);

function makeNode(tag, text = '', cls = '') {
    return {
        tagName: String(tag || 'div').toUpperCase(),
        textContent: text ?? '',
        className: cls || '',
        value: '',
        hidden: false,
        disabled: false,
        checked: false,
        open: false,
        src: '',
        alt: '',
        dataset: {},
        children: [],
        listeners: {},
        append(...items) { this.children.push(...items); },
        replaceChildren(...items) { this.children = [...items]; },
        addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); },
        setAttribute(k, v) { this[k] = v; },
        showModal() { this.open = true; },
        close() { this.open = false; },
        querySelector(sel) {
            const all = this.querySelectorAll(sel);
            return all[0] || null;
        },
        querySelectorAll(sel) {
            const out = [];
            const walk = node => {
                if (!node || typeof node !== 'object') return;
                if (sel === 'input[type=checkbox]' && node.tagName === 'INPUT' && node.type === 'checkbox') out.push(node);
                if (sel === 'input[type=checkbox]:checked' && node.tagName === 'INPUT' && node.type === 'checkbox' && node.checked) out.push(node);
                if (sel === 'input:checked' && node.tagName === 'INPUT' && node.checked) out.push(node);
                for (const child of node.children || []) walk(child);
            };
            walk(this);
            return out;
        },
    };
}

function makeHarness(initial, apiHandler, storage = {}) {
    const dom = new Map();
    const getEl = id => {
        if (!dom.has(id)) dom.set(id, makeNode('div'));
        return dom.get(id);
    };
    const calls = [];
    const ctx = {
        initial: JSON.parse(JSON.stringify(initial)),
        calls,
        apiHandler,
        location: { href: 'http://127.0.0.1:3000/static/drama-studio.html', hash: '' },
        document: { getElementById: getEl, createElement: tag => makeNode(tag) },
        Option: function Option(text, value) { return { text, value }; },
        crypto: { randomUUID: () => 'v-' + Math.random().toString(16).slice(2, 10) },
        window: { DramaEngine: sandbox().engine, DramaB: { bridge: { exportForC: () => ({}) } } },
        AbortSignal,
        localStorage: Object.assign(Object.create({
            getItem(key){ return this[key] ?? null; },
            setItem(key, value){ this[key] = value; storage[key] = value; },
            removeItem(key){ delete this[key]; delete storage[key]; },
        }), storage),
    };
    const apiObj = runInNewContext(studio.replace(entry, `
        project = initial;
        activeEpisode = initial.episodes?.[0]?.id || '';
        activeAsset = initial.assets?.[0]?.id || '';
        stage = 'assets';
        commit = next => { project = next; };
        renderAssets = renderAssetImageStates = renderSegments = refreshActions = message = () => {};
        readSegmentDraft = seg => seg;
        uploadReference = async file => ({url:'/assets/uploads/'+file.name});
        // Library adoption now reads the image against the current project's shots.
        requestReferenceAppearance = async () => ({
            description:'二十八岁东亚女性，黑色低马尾，穿深灰西装外套内搭米白针织衫。',edits:[]
        });
        publishProduction = async () => ({ projectId: project.id, revision: 1 });
        effectiveConfig = () => ({providerKind:'api',providerId:'local',modelId:'test'});
        assetPromptNeedsRewrite = () => false;
        poll = async task => '/assets/output/'+task.id+'.png';
        assetDirty = () => {
            if(stage === 'segments') throw new Error('段落选图不能读取隐藏的资产表单');
            return false;
        };
        scriptApproved = () => true;
        api = async (path, opts) => {
            calls.push({ path, opts });
            return apiHandler(path, opts);
        };
        return {
            generateAssetReference, retryCharacterArchives, addVersion,
            interruptPoll: () => { poll = async()=>{ throw new Error('模拟轮询中断'); }; },
            buildLibraryPayloadForAsset, findBestLibraryFolder, libraryImageFolders,
            saveImageToLibrary, commitImageToLibrary,
            openBatchSaveToLibrary, commitBatchSaveToLibrary,
            allLibraryImages, pickImages, filteredLibraryPickerItems, adoptLibraryPickerItem,
            uploadSegmentReferenceImage, segmentReferenceTarget,
            showSegment: (episodeId,segmentId) => { stage='segments'; activeEpisode=episodeId; activeSegment=segmentId; },
            showAsset: id => { stage='assets'; activeAsset=id; },
            refs: segment => videoReferences(segment,false),
            getPickerState: () => libraryPickerState,
            getProject: () => project,
            setActiveAsset: id => { activeAsset = id; },
            el: id => $(id),
        };
    })();`), ctx);
    return { api: apiObj, calls };
}

const mockLibraryResponse = {
    library: {
        libraries: [{
            id: 'default',
            name: '默认资产库',
            categories: [
                {
                    id: 'characters', name: '角色', type: 'image',
                    items: [
                        {
                            id: 'lib_char_1', name: '林昭·28岁职场', url: '/assets/library/角色/linzhao.png',
                            kind: 'image', asset_role: 'character', favorite: true, use_count: 5, created_at: 2000,
                            tags: ['真人写实', '现代职场', '女主'],
                            drama_meta: {
                                gender: '女', age_group: '青年', style: '真人写实',
                                english_name: 'Lin Zhao', voice: '沉稳清冷年轻女声',
                                voice_audio: { url: '/assets/input/linzhao.wav', name: 'linzhao.wav' },
                                description: '28岁建筑设计师，黑长直低马尾，深色西装外套',
                                prompt: '林昭，28岁女性真人定妆图…',
                                visual_description: '二十八岁东亚女性，黑色低马尾，穿深灰西装外套内搭米白针织衫。',
                                source_project: '人生翻盘第一季',
                            },
                        },
                        {
                            id: 'lib_char_2', name: '陆沉·男主', url: '/assets/library/角色/luchen.png',
                            kind: 'image', asset_role: 'character', favorite: false, use_count: 1, created_at: 3000,
                            tags: ['3D 漫剧', '男主'],
                            drama_meta: { gender: '男', style: '3D 漫剧', description: '高大男主' },
                        },
                    ],
                },
                {
                    id: 'scenes', name: '场景', type: 'image',
                    items: [{ id: 'lib_scene_1', name: '深夜办公室', url: '/assets/library/场景/office.png', kind: 'image', asset_role: 'scene', favorite: false, tags: ['夜景'] }],
                },
                {
                    id: 'props', name: '道具', type: 'image',
                    items: [{ id: 'lib_prop_1', name: '匿名邮件', url: '/assets/library/道具/mail.png', kind: 'image', asset_role: 'prop', favorite: false, tags: ['证据道具'] }],
                },
            ],
        }],
    },
};

test('短剧工作台单张与批量存入素材库：自动路由到角色/场景/道具并完整保留复用资料', async () => {
    const initial = {
        id: 'p1', title: '人生翻盘第一季', style: '真人写实', source: '她看着屏幕上的图纸。',
        assets: [
            {
                id: 'a_char', kind: 'character', name: '林昭', characterName: '林昭', englishName: 'Lin Zhao',
                appearance: '28岁职场建筑师', description: '28岁女建筑师，冷静克制', voice: '清冷女声',
                voiceAudio: { url: '/assets/input/v.wav', name: 'v.wav' },
                prompt: '完整16:9真人定妆提示词', adopted: 'v1',
                versions: [{ id: 'v1', url: '/assets/output/linzhao.png', visualDescription: '黑发低马尾女建筑师，穿米白开衫。', visualDescriptionUrl: '/assets/output/linzhao.png' }],
            },
            {
                id: 'a_scene', kind: 'scene', name: '写字楼十七层', description: '深夜开放办公区',
                prompt: '长版电影空镜提示词', adopted: 'vs1',
                versions: [{ id: 'vs1', url: '/assets/output/office.png' }],
            },
            {
                id: 'a_prop', kind: 'prop', name: '匿名邮件界面', description: '深色邮件窗口',
                prompt: '产品展示图提示词', adopted: 'vp1',
                versions: [{ id: 'vp1', url: '/assets/output/mail.png' }],
            },
        ],
        episodes: [{ id: 'E1', title: '第1集', confirmed: true, segments: [{ id: 'S1', source: '林昭看着电脑，她叹了口气。', assets: ['a_char', 'a_scene', 'a_prop'] }] }],
    };

    const { api, calls } = makeHarness(initial, async (path, opts) => {
        if (path === '/api/asset-library') return mockLibraryResponse;
        if (path === '/api/asset-library/items' && opts?.method === 'POST') return { item: { id: 'saved_1' } };
        if (path === '/api/asset-library/items/batch' && opts?.method === 'POST') return { items: JSON.parse(opts.body).items };
        return {};
    });

    // 1. Single save pre-fills character category, gender, tags, favorite, and carries full drama_meta
    await api.saveImageToLibrary();
    assert.equal(api.el('libraryDestination').value, JSON.stringify(['default', 'characters']));
    assert.equal(api.el('saveLibraryGender').value, '女');
    assert.equal(api.el('saveLibraryFavorite').checked, true);

    await api.commitImageToLibrary();
    const saveCall = calls.find(c => c.path === '/api/asset-library/items');
    assert.ok(saveCall);
    const body = JSON.parse(saveCall.opts.body);
    assert.equal(body.asset_role, 'character');
    assert.equal(body.skip_classify, true);
    assert.equal(body.favorite, true);
    assert.equal(body.drama_meta.gender, '女');
    assert.equal(body.drama_meta.english_name, 'Lin Zhao');
    assert.equal(body.drama_meta.voice, '清冷女声');
    assert.equal(body.drama_meta.visual_description, '黑发低马尾女建筑师，穿米白开衫。');
    assert.equal(body.drama_meta.source_project, '人生翻盘第一季');

    // 2. Batch save routes character->characters, scene->scenes, prop->props
    api.el('assetScope').value = 'project';
    await api.openBatchSaveToLibrary();
    // Check all 3 items
    for (const box of api.el('batchLibList').querySelectorAll('input[type=checkbox]')) box.checked = true;
    api.el('batchLibTags').value = '重点复用';
    await api.commitBatchSaveToLibrary();
    const batchCall = calls.find(c => c.path === '/api/asset-library/items/batch');
    assert.ok(batchCall);
    const batchItems = JSON.parse(batchCall.opts.body).items;
    assert.equal(batchItems.length, 3);
    assert.deepEqual(batchItems.map(i => [i.asset_role, i.category_id]), [
        ['character', 'characters'],
        ['scene', 'scenes'],
        ['prop', 'props'],
    ]);
    assert.ok(batchItems.every(i => i.tags.includes('重点复用')));
});

test('可视化素材库挑图器：按类型/性别/收藏筛选，复用角色自动同步外观与空白资料并计数', async () => {
    const initial = {
        id: 'p2', title: '新短剧项目', style: '真人写实', source: '女主出场。',
        assets: [{
            id: 'new_char', kind: 'character', name: '新女主', description: '已有简短设定',
            englishName: '', voice: '', prompt: '', adopted: 'old_v',
            versions: [{ id: 'old_v', url: '/assets/output/old.png' }],
        }],
        episodes: [{ id: 'E1', title: '第1集', confirmed: true, segments: [{ id: 'S1', source: '新女主出场。', assets: ['new_char'] }] }],
    };

    const { api, calls } = makeHarness(initial, async (path) => {
        if (path === '/api/asset-library') return mockLibraryResponse;
        if (path === '/api/local-assets') return { items: [{ id: 'loc1', name: '本地参考', url: '/assets/uploads/loc1.png', kind: 'image' }] };
        if (path.endsWith('/use')) return { ok: true };
        return {};
    });

    await api.pickImages(true);
    // Auto-opens on 'character' tab when picking for a character!
    assert.equal(api.getPickerState().tab, 'character');
    assert.equal(api.filteredLibraryPickerItems().length, 2);
    // Favorite-first sorting puts 林昭 first
    assert.equal(api.filteredLibraryPickerItems()[0].id, 'lib_char_1');

    // Filter by gender = 女
    api.getPickerState().gender = '女';
    assert.deepEqual([...api.filteredLibraryPickerItems().map(i => i.id)], ['lib_char_1']);

    // Adopt in 'fill' mode: immediately adopts image, copies visualDescription, fills blank englishName/voice/prompt/voiceAudio, keeps existing description!
    const picked = api.filteredLibraryPickerItems()[0];
    await api.adoptLibraryPickerItem(picked, 'fill');

    const updatedAsset = api.getProject().assets[0];
    const adoptedVer = updatedAsset.versions.find(v => v.id === updatedAsset.adopted);
    assert.equal(adoptedVer.url, '/assets/library/角色/linzhao.png');
    assert.equal(adoptedVer.visualDescription, '二十八岁东亚女性，黑色低马尾，穿深灰西装外套内搭米白针织衫。');
    assert.equal(updatedAsset.englishName, 'Lin Zhao');
    assert.equal(updatedAsset.voice, '沉稳清冷年轻女声');
    assert.equal(updatedAsset.voiceAudio.url, '/assets/input/linzhao.wav');
    assert.equal(updatedAsset.prompt, '林昭，28岁女性真人定妆图…');
    assert.equal(updatedAsset.description, '已有简短设定', 'fill 模式不应覆盖用户已填的设定');
    assert.ok(calls.some(c => c.path === '/api/asset-library/items/lib_char_1/use'), '应上报复用次数');

    // Adopt in 'overwrite' mode: overwrites description too
    await api.adoptLibraryPickerItem(picked, 'overwrite');
    assert.equal(api.getProject().assets[0].description, '28岁建筑设计师，黑长直低马尾，深色西装外套');
});

test('段落上传和素材库换图只固定本段，跨集共用卡与全局采用各自独立', async () => {
    const segment = id=>({id,assets:['actor','room'],versions:{},outputs:[],source:'她走进屋。',seconds:7});
    const {api,calls} = makeHarness({
        id:'p_scope',style:'真人写实',
        assets:[
            {id:'room',kind:'scene',name:'客厅',adopted:'room1',versions:[{id:'room1',url:'/assets/room.png'}]},
            {id:'actor',kind:'character',name:'建筑师',description:'灰衣',voice:'原声',adopted:'v1',
                versions:[{id:'v1',url:'/assets/first.png'}]},
        ],
        episodes:[
            {id:'e1',segments:[segment('first')]},
            {id:'e2',segments:[{...segment('second'),prompt:'已有分镜',storyboardData:{shots:[{}]}},segment('another')]},
        ],
    },async path=>path==='/api/asset-library'?mockLibraryResponse:{});
    const actor = ()=>api.getProject().assets[1];
    const selected = ()=>api.getProject().episodes[1].segments[0];
    const others = ()=>[api.getProject().episodes[0].segments[0],api.getProject().episodes[1].segments[1]];
    const first = JSON.stringify(others());
    api.showSegment('e2','second');
    const target = api.segmentReferenceTarget('actor');
    await api.uploadSegmentReferenceImage({name:'dark.png',type:'image/png'},target);
    assert.equal(actor().adopted,'v1');
    assert.equal(selected().versions.actor,actor().versions[1].id);
    assert.equal(api.refs(selected())[0].url,'/assets/uploads/dark.png');
    assert.equal(selected().promptPictures[0].version,'v1');
    assert.equal(selected().storyboardData,null);
    assert.equal(JSON.stringify(others()),first);
    assert.ok(others().every(seg=>api.refs(seg)[0].version==='v1'));

    await api.pickImages(false,target);
    assert.equal(api.getPickerState().tab,'character');
    const detail = api.el('libraryPickerDetail');
    assert.equal(detail.children.at(-1).textContent,'仅本段使用这张图');
    await detail.children.at(-1).listeners.click[0]();
    const local = actor().versions[2];
    assert.equal(local.sourceKind,'library');
    assert.equal(selected().versions.actor,local.id);
    assert.equal(api.refs(selected())[0].visualDescription,local.visualDescription);
    assert.match(local.visualDescription,/低马尾/u);
    assert.equal(actor().description,'灰衣');
    assert.equal(actor().voice,'原声');
    assert.equal(actor().adopted,'v1');
    assert.equal(api.getProject().assets[0].adopted,'room1');
    assert.equal(JSON.stringify(others()),first);
    assert.ok(calls.some(c=>c.path.endsWith('/lib_char_1/use')));

    api.showAsset('actor');
    await api.pickImages();
    await api.adoptLibraryPickerItem(api.filteredLibraryPickerItems().find(i=>i.id==='lib_char_2'),'none');
    assert.equal(actor().adopted,actor().versions[3].id);
    assert.ok(others().every(seg=>api.refs(seg)[0].version===actor().adopted));
    assert.equal(api.refs(selected())[0].version,local.id);
});

test('异步换图后切集、切段、解除绑定或启动任务都不会写入错误版本', async () => {
    const segment = id=>({id,assets:['scene'],versions:{},outputs:[]});
    const {api} = makeHarness({
        id:'delayed',style:'真人写实',assets:[{id:'scene',kind:'scene',name:'会议室',referenceMode:'text',versions:[]}],
        episodes:[{id:'a',segments:[segment('one'),segment('two')]},{id:'b',segments:[segment('one')]}],
    },async()=>({}));
    const file = {name:'hall.png',type:'image/png'};
    const original = JSON.stringify(api.getProject());
    api.showSegment('a','one');
    const target = api.segmentReferenceTarget('scene');
    const upload = api.uploadSegmentReferenceImage(file,target);
    api.showSegment('b','one');
    await assert.rejects(upload,/段落已变更/u);
    api.showSegment('a','one');
    const opening = api.pickImages(false,target);
    api.showSegment('a','two');
    await assert.rejects(opening,/段落已变更/u);
    assert.equal(JSON.stringify(api.getProject()),original);

    api.showSegment('a','one');
    const current = api.getProject().episodes[0].segments[0];
    const detached = api.uploadSegmentReferenceImage(file,target);
    current.assets = [];
    await assert.rejects(detached,/不再引用/u);
    current.assets = ['scene'];
    const underway = api.uploadSegmentReferenceImage(file,target);
    current.requestKey = 'queued';
    await assert.rejects(underway,/任务结束/u);
    delete current.requestKey;
    assert.equal(JSON.stringify(api.getProject()),original);
    await api.uploadSegmentReferenceImage(file,target);
    const card = api.getProject().assets[0];
    assert.equal(card.referenceMode,'text');
    assert.ok(!card.adopted);
    assert.equal(api.refs(api.getProject().episodes[0].segments[0])[0].url,'/assets/uploads/hall.png');
    assert.equal(api.refs(api.getProject().episodes[1].segments[0]).length,0);
});

test('跨集生成的人物候选各存一次提交原词，断网重载只补存，场景、道具与导入图不自动入库', async () => {
    const initial = {
        id:'p1', title:'此誓为证', style:'真人写实', source:'林小满转过身。',
        episodes:[{id:'e1',title:'露台',segments:[]},{id:'e2',title:'城堡',segments:[]}],
        assets:[
            {id:'c',kind:'character',name:'林小满',description:'女职员',prompt:'浅色条纹衫',versions:[]},
            {id:'s',kind:'scene',name:'城堡',prompt:'夜景',versions:[]},
            {id:'p',kind:'prop',name:'信件',prompt:'信封',versions:[]},
        ],
    };
    const store = {};
    const archive = [], jobs = [];
    let offline = true;
    const handler = (path, opts) => {
        const payload = JSON.parse(opts.body);
        if(path === '/api/drama/generation-jobs'){
            jobs.push(payload);
            return {data:{jobId:'job'+jobs.length}};
        }
        assert.equal(path,'/api/asset-library/drama-characters');
        if(offline) throw new Error('断网');
        archive.push(payload);
        return {item_id:'item_'+archive.length,category:'短剧人物 · 此誓为证'};
    };
    const {api} = makeHarness(initial,handler,store);
    const generate = (index,episode) => api.generateAssetReference(api.getProject().assets[index],api.getProject().episodes[episode],true);
    await generate(0,0);
    await new Promise(setImmediate);
    assert.match(api.el('characterArchiveStatus').textContent,/1 张人物图待存入/);
    assert.equal(Object.keys(store).length,1);
    api.getProject().assets[0].prompt = '深蓝丝绒公主长裙';
    offline = false;
    const reload = makeHarness(api.getProject(),handler,store).api;
    await reload.retryCharacterArchives();
    await reload.retryCharacterArchives();
    assert.equal(jobs.length,1);
    assert.equal(archive.length,1);
    assert.equal(Object.keys(store).length,0);
    assert.equal(archive[0].drama_meta.prompt,jobs[0].prompt);
    assert.equal(archive[0].drama_meta.source_project,'此誓为证');
    assert.equal(archive[0].url,'/assets/output/job1.png');
    assert.equal(archive[0].episode,'第 1 集 · 露台');
    await generate(0,1);
    await generate(1,1);
    await generate(2,1);
    const current = api.getProject().assets[0];
    assert.equal(current.adopted,current.versions[0].id);
    api.addVersion('/assets/input/upload.png',current,'upload');
    api.addVersion('/assets/library/pick.png',api.getProject().assets[0],'library');
    assert.equal(archive.length,2);
    assert.equal(archive[1].version,2);
    assert.equal(archive[1].url,'/assets/output/job2.png');
    assert.equal(archive[1].episode,'第 2 集 · 城堡');
    assert.equal(archive[1].drama_meta.prompt,jobs[1].prompt);
    assert.match(archive[1].drama_meta.prompt,/深蓝丝绒公主长裙/);
    assert.equal(jobs[1].params.aspectRatio,'16:9');
    assert.notEqual(archive[0].generation_id,archive[1].generation_id);
});

test('《此誓为证》两集人物造型逐一归档，续查原单保留提交快照和剧本绑定', async () => {
    const parts = ['露台上，林小满穿条纹衫，陈屿穿黑色T恤。','城堡中，林小满穿公主长裙，陈屿穿骑士盔甲，递出信件。'];
    const initial = {
        id:'p2',title:'此誓为证',style:'真人写实',source:parts.join('\n'),
        assets:['林小满（现代）','陈屿（现代）','林小满（公主）','陈屿（骑士）','信件'].map((name,i)=>({
            name,id:'a'+i,kind:i===4?'prop':'character',versions:[],
            prompt:['条纹衫','黑色T恤','公主长裙','骑士盔甲','纸质信件'][i],
        })),
        episodes:parts.map((source,i)=>({id:'e'+i,title:'第'+(i+1)+'集',segments:[
            {id:'s'+i,source,assets:i?['a2','a3','a4']:['a0','a1'],outputs:[],versions:{},prompt:''},
        ]})),
    };
    const archive = [], jobs = [];
    const handler = (path,opts) => {
        const body = JSON.parse(opts.body);
        if(path==='/api/drama/generation-jobs'){
            jobs.push(body);
            return {data:{jobId:'job'+jobs.length}};
        }
        assert.equal(path,'/api/asset-library/drama-characters');
        archive.push(body);
        return {item_id:'saved',category:'短剧人物 · 此誓为证'};
    };
    let {api} = makeHarness(initial,handler);
    const generate = (i,ep) => api.generateAssetReference(api.getProject().assets[i],api.getProject().episodes[ep]);
    await Promise.all([generate(0,0),generate(1,0)]);
    api.interruptPoll();
    await assert.rejects(generate(2,1),/轮询中断/);
    assert.equal(archive.length,2);
    const resume = api.getProject();
    resume.assets[2].prompt='任务提交后改写的提示词';
    api = makeHarness(resume,handler).api;
    await generate(2,1);
    await Promise.all([generate(3,1),generate(4,1)]);
    assert.equal(jobs.length,5);
    assert.equal(archive.length,4);
    assert.equal(archive[2].drama_meta.prompt,jobs[2].prompt);
    assert.match(archive[2].drama_meta.prompt,/公主长裙/);
    assert.match(archive[3].drama_meta.prompt,/骑士盔甲/);
    for(const [i,ep] of api.getProject().episodes.entries()){
        assert.equal(ep.segments[0].source,parts[i]);
        assert.deepEqual([...ep.segments[0].assets],initial.episodes[i].segments[0].assets);
        assert.equal(archive.filter(row=>row.episode===ep.title).length,2);
    }
});
