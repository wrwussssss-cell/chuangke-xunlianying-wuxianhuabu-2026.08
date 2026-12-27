import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const studio = readFileSync(new URL('../static/js/drama-studio.js', import.meta.url), 'utf8');
const entry = /\binit\(\);\s*\}\)\(\);\s*$/u;
assert.match(studio, entry);

// Exercise the dialog submission and checkpoint paths without a model or media service.
function session(hooks = {}) {
    const events = [], confirms = [], elements = new Map();
    const initial = {
        id:'project', title:'测试', planner:'offline', assets:[], generatedOutline:[{}],
        episodes:['E1','E2','E3','E4'].map(id=>({
            id, title:id, confirmed:true, assetsConfirmed:true,
            segments:[{id:'shot',source:id,prompt:'ready',assets:[],outputs:[]}],
        })),
    };
    const document = {getElementById(id){
        if(!elements.has(id)) elements.set(id,{value:initial[id] || '',showModal(){this.open=true;}});
        return elements.get(id);
    }};
    const api = runInNewContext(studio.replace(entry, `
        project = initial;
        activeEpisode = 'E2';
        draftChanged = () => false;
        commit = next => { project = next; };
        message = txt => { if(txt) events.push('notice '+txt); };
        refreshActions = show = renderFullAutoStatus = renderFullAutoDialog =
            syncVideoPromptPlannerUI = loadModels = () => {};
        chooseEpisode = id => { activeEpisode = id; };
        checkFullAutoSetup = ids => events.push('scope '+ids.join(','));
        imageConcurrency = videoConcurrency = () => 1;
        confirmedImageQueue = missingReferences = () => [];
        checkEpisodeAssetBindings = () => {};
        assetsApproved = segmentAssetsReady = () => true;
        segmentAssetRecognitionNeeded = videoNeedsWork = () => false;
        prepareEpisodeAssets = async ep => {
            events.push('verify '+ep.id);
            if(hooks.pauseAt === ep.id) pauseBatch = true;
            return [];
        };
        runFullAutoImages = async id => { events.push('images '+id); return []; };
        runFullAutoVideos = async id => {
            events.push('video '+id);
            const ep = project.episodes.find(e=>e.id===id);
            if(id!==hooks.noVideo) updateEpisode(ep,{segments:ep.segments.map(s=>({...s,
                adopted:id, outputs:[{id,url:'/output/'+id+'.mp4'}]}))});
            if(id===hooks.dropFirst) project.episodes=project.episodes.filter(e=>e.id!=='E2');
            return [];
        };
        return {
            select:ids=>{autoEpisodeSelection.clear(); for(const id of ids) autoEpisodeSelection.add(id);},
            start:startFullAutoFromDialog,
            resume:resumeFullAuto,
            only:confirmResumeOnlyEpisode,
            tryScope:ids=>runFullAuto(ids,1),
            state:()=>project,
            label:()=>autoResumeLabel(project.autoProduction),
            reopen:()=>{ openFullAuto(); return [...autoEpisodeSelection]; },
        };
    })();`), {
        initial,hooks,events,document,window:{},location:{hash:'',hostname:'localhost'},
        setTimeout(){},setInterval(){},clearInterval(){},
        confirm(text){ confirms.push(text); return hooks.confirm; },
    });
    api.select(['E2','E4']);
    return {...api, events, confirms};
}

test('普通恢复坚持原选两集，单击事件和当前浏览集均不能把它变为单集', async () => {
    const hooks={pauseAt:'E2'}, s=session(hooks);
    await s.start();
    assert.equal(s.state().autoProduction.status,'paused');
    assert.deepEqual([...s.state().autoProduction.episodeIds],['E2','E4']);
    assert.match(s.label(),/第 2、4 集/u);
    s.select(['E3']);
    hooks.pauseAt='';
    await s.resume({type:'click'});
    assert.equal(s.state().autoProduction.status,'done');
    assert.deepEqual([...s.state().autoProduction.episodeIds],['E2','E4']);
    assert.deepEqual(s.events.filter(x=>x.startsWith('video ')),['video E2','video E4']);
    assert.equal(s.confirms.length,0);
});

test('恢复到第二个所选集时不重复核查或提交已经完成的第一集', async () => {
    const hooks={pauseAt:'E4'}, s=session(hooks);
    await s.start();
    assert.equal(s.state().autoProduction.status,'paused');
    const before=s.events.length;
    hooks.pauseAt='';
    s.select(['E1']);
    await s.start();
    assert.equal(s.state().autoProduction.status,'done');
    assert.deepEqual(s.events.slice(before),['scope E2,E4','verify E4','images E4','video E4']);
});

test('只继续当前集需要明确确认；完成后预选原范围内仍未制作的集，不自动派单', async () => {
    const hooks={pauseAt:'E2',confirm:false}, s=session(hooks);
    await s.start();
    const saved=s.state().autoProduction;
    await s.only();
    assert.equal(s.state().autoProduction,saved);
    assert.match(s.confirms[0],/第 2、4 集/u);
    hooks.confirm=true;
    hooks.pauseAt='';
    await s.only();
    const one=s.state().autoProduction;
    assert.equal(one.status,'done');
    assert.deepEqual([...one.episodeIds],['E2']);
    assert.deepEqual([...one.originalEpisodeIds],['E2','E4']);
    assert.deepEqual([...one.deferredEpisodeIds],['E4']);
    assert.deepEqual([...s.reopen()],['E4']);
    assert.deepEqual(s.events.filter(x=>x.startsWith('video ')),['video E2']);
    await s.start();
    assert.deepEqual(s.events.filter(x=>x.startsWith('video ')),['video E2','video E4']);
});

test('普通恢复不能悄悄缩小或扩大范围，原单集任务仍只做一集',async()=>{
    const hooks={pauseAt:'E2'}, s=session(hooks);
    await s.start();
    for(const ids of [['E2'],[],['E2','E3','E4']]){
        await assert.rejects(s.tryScope(ids),/范围与保存点不一致/u);
        assert.deepEqual([...s.state().autoProduction.episodeIds],['E2','E4']);
    }
    const single=session();
    single.select(['E3']);
    await single.start();
    assert.equal(single.state().autoProduction.status,'done');
    assert.deepEqual(single.events.filter(x=>x.startsWith('video ')),['video E3']);
});

test('缺少回填或选中集丢失时不能报告整批完成',async()=>{
    for(const hooks of [{noVideo:'E4'},{dropFirst:'E4'}]){
        const s=session(hooks);
        await s.start();
        assert.equal(s.state().autoProduction.status,'failed');
        assert.deepEqual([...s.state().autoProduction.episodeIds],['E2','E4']);
    }
});
