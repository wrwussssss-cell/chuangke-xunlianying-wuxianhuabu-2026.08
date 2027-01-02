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
        AbortSignal,AbortController,setTimeout,clearTimeout,
        localStorage: Object.assign(Object.create({
            getItem(key){ return this[key] ?? null; },
            setItem(key, value){ this[key] = value; storage[key] = value; },
            removeItem(key){ delete this[key]; delete storage[key]; },
        }), storage),
    };
    const apiObj = runInNewContext(studio.replace(entry, `
        project = restoreSceneOrigins(initial);
        activeEpisode = initial.episodes?.[0]?.id || '';
        activeAsset = initial.assets?.[0]?.id || '';
        stage = 'assets';
        commit = next => { project = next; };
        renderAssets = renderAssetImageStates = renderSegments = refreshActions = message = () => {};
        readSegmentDraft = seg => seg;
        uploadReference = async file => ({url:'/assets/uploads/'+file.name});
        // Inspect the target before returning this project's own read.
        const verified=[];
        const realRequest=requestReferenceAppearance;
        requestReferenceAppearance = async (asset,version) => {
            verified.push([asset.id,version.id,version.visualDescription]);
            return {description:'人物留黑色低马尾，深灰西装。',edits:[]};
        };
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
            verified, changeLibraryScope,
            useVision(data,planner){
                useStudioProviders(data);
                agyTextReady=true;
                $('planner').value=planner;
                requestReferenceAppearance=realRequest;
            },
            verify:seg=>verifySegmentReferenceImages(seg,videoReferences(seg,false)),
            cache:seg=>cacheScenePhotoLayouts(videoReferences(seg,false),cleanEngine().videoPrompt,''),
            needs:needsAppearanceRead,layouts:refs=>cleanEngine().videoPrompt.collectScenePhotoLayouts(refs,project),
            readSelectedAppearance,saveReferenceAppearance,visionPlannerCandidates,assetsToGenerate,
            recordSegmentPick:()=>{
                const results=[];
                checkSegmentReferenceTarget = ()=>({asset:selectedAsset()});
                saveSegmentReferenceImage = (...args)=>{ results.push(args); };
                return results;
            },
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

test('可视化素材库挑图器：按类型/性别/收藏筛选，复用角色保留当前分镜外观核对、补空与计数', async () => {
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

    // Recheck the new character image against this project instead of trusting another project's shot metadata.
    const picked = api.filteredLibraryPickerItems()[0];
    await api.adoptLibraryPickerItem(picked, 'fill');

    const updatedAsset = api.getProject().assets[0];
    const adoptedVer = updatedAsset.versions.find(v => v.id === updatedAsset.adopted);
    assert.equal(adoptedVer.url, '/assets/library/角色/linzhao.png');
    assert.equal(api.verified[0][2],undefined,'跨项目图片不能直接当作已核对外观');
    assert.equal(adoptedVer.visualDescription,'人物留黑色低马尾，深灰西装。');
    assert.equal(api.verified[0][0],updatedAsset.id);
    assert.equal(api.verified[0][1],adoptedVer.id);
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
    await api.changeLibraryScope('library');
    const detail = api.el('libraryPickerDetail');
    const useImage=detail.children.at(-1).children.at(-1);
    assert.equal(useImage.textContent,'仅本段使用这张图');
    await useImage.listeners.click[0]();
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
    await api.changeLibraryScope('library');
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

test('项目内选图跨集列出人物、场景、物品，区分采用版本与固定版本，排除无效来源', async () => {
    const initial = pickerProject();
    const {api,calls} = makeHarness(initial,async()=>{throw new Error('不需要全库');});
    await api.pickImages();
    const st = api.getPickerState();
    assert.equal(st.scope, 'project');
    assert.equal(st.tab,'scene');
    const list = ()=>Array.from(api.filteredLibraryPickerItems());
    assert.deepEqual(list().map(i=>i.versionId),['latest','early','other']);
    assert.equal(list()[0].where,'第 2 集');
    assert.equal(list()[1].state,'候选');
    st.episode='1';
    assert.deepEqual(list().map(i=>i.versionId),['early']);
    st.episode='';
    st.query='第2集';
    assert.deepEqual(list().map(i=>i.versionId),['latest']);
    st.query='';
    st.tab='character';
    assert.deepEqual(list().map(i=>i.name),['小宁']);
    st.tab='prop';
    assert.deepEqual(list().map(i=>i.name),['杯子']);
    st.tab='all';
    assert.equal(list().length,5);
    assert.equal(calls.length,0);
    assert.equal(api.getProject().assets[0].versions.length,0);
});
function pickerProject(){
    const make=(id,kind,name,ver)=>({id,kind,name,adopted:ver,versions:ver?[{id:ver,url:'/assets/output/'+ver+'.png'}]:[]});
    const room=make('room','scene','旧家·卧室（白天）','latest');
    room.versions.unshift({id:'early',url:'/assets/output/early.png'});
    room.versions.push({id:'duplicate',url:'/assets/output/latest.png'});
    const target={...make('target','scene','新家·卧室（夜）',''),description:'新设定',voice:'新声线',prompt:'原提示词'};
    return {id:'current',title:'项目',style:'真人写实',assets:[
        target,room,make('hall','scene','门厅','other'),make('actor','character','小宁','person'),
        make('cup','prop','杯子','cupimage'),{...make('discarded','scene','不用','gone'),archived:true},
        {...make('deleted','prop','已删','old'),deletedAt:1},
        {...make('external','prop','不可用','x'),versions:[{id:'x',url:'https://example.invalid/image.png'}]},
        {...make('failed','character','待核对','bad'),versions:[{id:'bad',url:'/assets/bad.png',sourceKind:'generated',identityIssue:'身份不符'}]},
    ],episodes:[
        {id:'e1',title:'一',segments:[{id:'s1',assets:['room','cup'],versions:{room:'early'}}]},
        {id:'e2',title:'二',segments:[{id:'s2',assets:['room','actor']}]},
    ]};
}
test('本项目只换图，不覆盖文字或声线，不发布素材或重复创建版本，项目变更后拒绝旧图',async()=>{
    const initial=pickerProject();
    const {api,calls}=makeHarness(initial,async()=>({}));
    await api.pickImages();
    const item=api.filteredLibraryPickerItems()[0];
    await api.adoptLibraryPickerItem(item,'overwrite');
    const a=api.getProject().assets[0];
    assert.equal(a.versions.find(v=>v.id===a.adopted).url,'/assets/output/latest.png');
    assert.deepEqual([a.description,a.voice,a.prompt],['新设定','新声线','原提示词']);
    assert.deepEqual(JSON.parse(JSON.stringify(api.getProject().assets[1])),initial.assets[1]);
    await api.adoptLibraryPickerItem(item);
    assert.equal(api.getProject().assets[0].versions.length,1);
    assert.equal(calls.length,0);
    api.getProject().assets[1].archived=true;
    await assert.rejects(api.adoptLibraryPickerItem(item),/已变化/);
    api.getProject().id='next';
    await assert.rejects(api.adoptLibraryPickerItem(item),/已变更/);
});
test('项目切到全库后沿用原分类，切回时清除全库条件，段落选图沿用段落级入口',async()=>{
    const {api}=makeHarness(pickerProject(),async(path)=>path==='/api/asset-library'?mockLibraryResponse:{items:[]});
    await api.pickImages();
    await api.changeLibraryScope('library');
    assert.equal(api.getPickerState().scope,'library');
    assert.equal(api.getPickerState().tab,'scene');
    assert.ok(api.filteredLibraryPickerItems().every(i=>i.source==='library'));
    api.getPickerState().query='永远无结果';
    await api.changeLibraryScope('project');
    assert.equal(api.filteredLibraryPickerItems().length,3);
    const target={projectId:'current',assetId:'target',episodeId:'e1',segmentId:'s1'};
    const capture=api.recordSegmentPick();
    await api.pickImages(false,target);
    await api.adoptLibraryPickerItem(api.filteredLibraryPickerItems()[0]);
    assert.equal(capture[0][0],target);
    assert.equal(capture[0][1],'/assets/output/latest.png');
    assert.equal(api.getProject().assets[0].versions.length,0);
});

const agyPlanner=JSON.stringify(['gemini-cli','gemini-4-neon-high']);
const agyProvider={id:'gemini-cli',protocol:'gemini-cli',name:'Antigravity',chat_models:['gemini-4-neon-high','gemini-4-neon-low']};
const agyConfig={providers:[agyProvider],drama_codex_available:false};
const plain=x=>JSON.parse(JSON.stringify(x));
function reuseProject(kind='scene',source={},line=''){
    const target={id:'target',name:'夜间卧室',kind,versions:[],adopted:''};
    const origin={id:'origin',name:'原图',kind,adopted:'first',versions:[
        {id:'first',url:'/assets/output/reuse.png',...source}]};
    return {id:'project',style:'3D 漫剧',assets:[target,origin],episodes:[
        {id:'early',segments:[{id:'done',assets:['origin'],adopted:'prior',outputs:[{id:'prior'}]}]},
        {id:'later',segments:[{id:'s',assets:['target'],sceneId:'target',versions:{},source:'△走进屋里。',seconds:7,
            ...(line && {prompt:'人物站位：'+line,promptFormat:'high-drama-v1',storyboardData:{
                sceneId:'target',characterIds:kind==='character'?['target']:[],blocking:line,shots:[{action:line}]}})}]},
    ]};
}
async function useProjectImage(api,pin=false){
    if(pin) api.showSegment('later','s');
    await api.pickImages(false,pin ? api.segmentReferenceTarget('target') : null);
    const item=api.filteredLibraryPickerItems().find(i=>i.assetId==='origin');
    await api.adoptLibraryPickerItem(item);
    return item;
}
test('1847 项目生成场景的资产选择及单段固定保留来源，不读照片、不注入布局',async()=>{
    for(const pin of [false,true]) for(const origin of [{sourceKind:'generated'},{source:'generation'}]){
        const initial=reuseProject('scene',{...origin,photoLayout:'错误布局',visualDescription:'不应继承。'});
        const {api,calls}=makeHarness(initial,async()=>assert.fail('生成场景不能发请求'));
        api.useVision(agyConfig,agyPlanner);
        assert.equal((await useProjectImage(api,pin)).sourceKind,'generated');
        const project=api.getProject(),card=project.assets[0],version=card.versions[0],seg=project.episodes[1].segments[0];
        assert.equal(version.sourceKind,'generated');
        assert.equal(pin?seg.versions.target:card.adopted,version.id);
        if(pin) assert.equal(card.adopted,'');
        assert.equal(version.photoLayout,undefined);
        assert.equal(api.needs(card,version),false);
        await api.verify(seg);
        await api.cache(seg);
        assert.equal(api.layouts([{id:card.id,name:card.name,kind:'scene',role:'scene',version:version.id}]),undefined);
        assert.equal(calls.length,0);
        assert.deepEqual(plain(project.episodes[0]),initial.episodes[0]);
        assert.deepEqual(plain(project.assets[1]),initial.assets[1]);
    }
});

test('1847 旧存档第15集 P04 同项目同址三张复用图恢复，保持采用、固定和前集订单',async()=>{
    const initial=reuseProject(),seg=initial.episodes[1].segments[0];
    seg.id='P04';
    initial.episodes.splice(1,0,...Array.from({length:13},(_,i)=>({id:'ep'+(i+2),segments:[]})));
    initial.assets=[];
    seg.assets=[];
    for(let i=1;i<=3;i++){
        const url='/assets/output/room'+i+'.png', id='room'+i;
        initial.assets.push({id,kind:'scene',name:'房间'+i,adopted:id,versions:[{id,url,sourceKind:'library',photoLayout:'旧错误布局'}]},
            {id:'src'+i,kind:'scene',versions:[{id:'gen'+i,url,...(i===2?{source:'generation'}:{sourceKind:'generated'})}]});
        seg.assets.push(id);
        seg.versions[id]=id;
    }
    seg.sceneId='room1';
    initial.assets.push({id:'upload',kind:'scene',versions:[{id:'u',url:initial.assets[0].versions[0].url,sourceKind:'upload'}]},
        {id:'actor',kind:'character',versions:[{id:'a',url:initial.assets[0].versions[0].url,sourceKind:'library'}]},
        {id:'else',kind:'scene',versions:[{id:'b',url:'/assets/other.png',sourceKind:'library'}]});
    const {api,calls}=makeHarness(initial,async()=>assert.fail('旧存档恢复不可发请求'));
    api.useVision(agyConfig,agyPlanner);
    const saved=api.getProject(),p04=saved.episodes[14].segments[0];
    assert.deepEqual(plain(saved.episodes),initial.episodes);
    for(const id of p04.assets){
        const card=saved.assets.find(a=>a.id===id);
        assert.equal(card.adopted,id);
        assert.equal(card.versions[0].sourceKind,'generated');
        assert.equal(api.needs(card,card.versions[0]),false);
    }
    assert.equal(api.assetsToGenerate(saved.episodes[14]).length,0);
    assert.deepEqual(plain(saved.assets.slice(-3)),initial.assets.slice(-3));
    await api.verify(p04);
    await api.cache(p04);
    assert.equal(calls.length,0);
    assert.equal(api.layouts(p04.assets.map(id=>({id,role:'scene',kind:'scene',name:id,version:id}))),undefined);
});

test('1847 同 URL 的已核对外观只供未编排目标复用，已编排的人物和上传实景重走 Ib',async()=>{
    for(const kind of ['character','scene']) for(const staged of [true,false]){
        const line='她穿红衫站在窗前。',url='/assets/output/reuse.png';
        const initial=reuseProject(kind,{sourceKind:'upload',visualDescription:'蓝色衣衫，左侧有窗。',visualDescriptionUrl:url,
            appearanceEdits:[{segmentId:'other',line,from:'红衫',to:'黑衫'}]},staged?line:'');
        const {api,calls}=makeHarness(initial,async(path,opts)=>{
            assert.equal(path,'/api/canvas-llm');
            const body=JSON.parse(opts.body);
            assert.deepEqual(body.images,[url]);
            assert.equal(JSON.parse(body.message).lines[0].line,line);
            return {text:JSON.stringify({description:'新图核对完成。',edits:[{index:0,from:'红衫',to:'蓝衫'}]})};
        });
        api.useVision(agyConfig,agyPlanner);
        await useProjectImage(api);
        const v=api.getProject().assets[0].versions[0];
        assert.equal(calls.length,staged?1:0);
        assert.equal(v.sourceKind,'upload');
        assert.equal(v.visualDescription,staged?'新图核对完成。':'蓝色衣衫，左侧有窗。');
        assert.deepEqual(plain(v.appearanceEdits),staged?[{segmentId:'s',line,from:'红衫',to:'蓝衫'}]:[]);
        if(kind==='scene') assert.equal(v.photoLayoutUrl,url);
    }
});

test('1847 agy 拒读或不支持时自动转已配置 GPT CLI 或 API，不重复试同一 CLI 的其他档位',async()=>{
    for(const cli of [true,false]){
        const {api,calls}=makeHarness(reuseProject('scene',{sourceKind:'upload'}),async(path,opts)=>{
            const body=JSON.parse(opts.body);
            if(body.provider==='gemini-cli'){
                if(cli) throw Object.assign(new Error('Antigravity CLI 识图读取被拒（read_file 权限检查未通过）。'),{status:502});
                return {text:'{"error":"permission check failed for read_file"}'};
            }
            assert.equal(body.provider,cli?'codex':'enabled');
            if(cli) assert.equal(body.drama_codex,true);
            return {text:'{"description":"门在左侧。","edits":[]}'};
        });
        api.useVision({providers:[agyProvider,{id:'disabled',enabled:false,chat_models:['gpt-4o']},
            {id:'enabled',name:'可用',chat_models:['gemini-3']}],drama_codex_available:cli},agyPlanner);
        await useProjectImage(api);
        assert.equal(calls.length,2);
        assert.equal(api.getProject().assets[0].versions[0].photoLayout,'门在左侧。');
    }
});

test('1847 无后备、外观格式错误和 edits 越界分开报错，保留选图并可手填继续',async()=>{
    for(const [result,pattern] of [
        ['{"error":"user denied permission for read_file"}',/read_file/],
        ['{"description":"无法读取图片","edits":[]}',/不支持识图/],
        ['{"description":""}',/description/],
        ['{"description":"蓝衣","edits":[{"index":8,"from":"旧","to":"新"}]}',/edits/],
        ['{',/JSON/],
    ]){
        const initial=reuseProject('scene',{sourceKind:'upload'});
        const {api}=makeHarness(initial,async()=>({text:result}));
        api.useVision(agyConfig,agyPlanner);
        await assert.rejects(useProjectImage(api),e=>{
            assert.match(e.message,/夜间卧室/);
            assert.match(e.message,pattern);
            assert.match(e.message,/手动填写/);
            assert.doesNotMatch(e.message,/重新上传/);
            return true;
        });
        const saved=api.getProject(),card=saved.assets[0],v=card.versions[0];
        assert.equal(card.adopted,v.id);
        assert.deepEqual(plain(saved.episodes[0]),initial.episodes[0]);
        api.saveReferenceAppearance(card,v,'左侧是窗。');
        await api.verify(saved.episodes[1].segments[0]);
        assert.equal(api.getProject().assets[0].versions[0].visualDescriptionManual,true);
    }
});
