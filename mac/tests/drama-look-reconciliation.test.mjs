import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const studio = readFileSync(new URL('../static/js/drama-studio.js',import.meta.url),'utf8');
const entry = /\binit\(\);\s*\}\)\(\);\s*$/u;
assert.match(studio,entry);
const looks = ['adult','child'];
const refs = looks.map(asset=>({asset,version:'v1',url:'/assets/'+asset+'.png'}));
const output = {id:'v',url:'/assets/output/clip.mp4'};
const oldError = '本段同时引用了同一角色的多个造型，未能确认各自独立出镜。请核对对应造型或按剧情阶段拆段。';
const shots = looks.map(id=>({visibleCharacterIds:[id]}));
function fixture(){
    const images = refs.map(r=>[r.asset,r.version,r.url]).reverse();
    images.push(['unused','v1','/assets/other.png']);
    const key = JSON.stringify([['s',[...looks,'unused'],JSON.stringify(images)]]);
    const issue = {phase:'image',stage:'assets',currentEpisodeId:'E',currentSegmentId:'',
        detail:'1/1 集 · 回忆 · 确认本集参考',error:oldError,at:3};
    const seg = {id:'s',source:'旁白',assets:looks,prompt:'ready',outputs:[output],adopted:'v',
        storyboardData:{shots},refs,dialogue:[]};
    return structuredClone({id:'p',rev:3,title:'回忆',planner:'offline',generatedOutline:[{}],
        assets:looks.map(id=>({kind:'character',id,name:id,characterName:'同一人',versions:[]})),
        episodes:[{id:'E',title:'回忆',confirmed:true,assetsConfirmed:false,segments:[seg]}],
        autoProduction:{...issue,status:'failed',episodeIds:['E'],failures:[{...issue}],log:[{text:'history'}],
            promptsOnly:false,pauseBeforePrompts:true,approvedImageVersions:[['E',key]]}});
}
function load(initial,opts={}){
    const fields = new Map(), events = [];
    const document = {getElementById(id){
        if(!fields.has(id)) fields.set(id,{value:initial[id]||'',hidden:true});
        return fields.get(id);
    }};
    const hooks = runInNewContext(studio.replace(entry,`
        project=initial;
        readProject=()=>project;
        studioRevision=()=>opts.stale?2:3;
        commit=next=>{project={...next,rev:next.rev+1};events.push('save');};
        missingReferences=()=>opts.missing?['x']:[];
        confirmedImageQueue=()=>[];
        evidenceDiscoveryPending=()=>false;
        videoReferences=seg=>seg.refs;
        promptChanged=()=>false;
        videoNeedsWork=seg=>!seg.outputs.length || opts.changed;
        draftChanged=()=>false;
        message=show=renderFullAutoStatus=renderFullAutoDialog=()=>{};
        chooseEpisode=id=>{activeEpisode=id;};
        prepareEpisodeAssets=async()=>[];
        segmentAssetsReady=()=>true;
        runFullAutoImages=async()=>[];
        runFullAutoVideos=async()=>{
            events.push('video');
            const ep=project.episodes[0];
            updateEpisode(ep,{segments:[{...ep.segments[0],outputs:[output],adopted:'v',storyboardData:{shots:opts.shots}}]});
            return [];
        };
        async function reopenSlim(){
            project=slimProjectForLocalCache(initial);
            if(opts.diverged) project.title='edited';
            projectMemoryCache.set(project.id,project);
            api=async()=>({data:{projects:[{id:initial.id,rev:initial.rev,state:initial}]}});
            await loadStudioLibrary();
            project=cachedProject(initial.id);
            return studioLibraryError;
        }
        return {reopenSlim,repair:restoreCompletedLookReview, get:()=>project, run:()=>runFullAuto(['E'],1,
            {reviewSuspicious:false,pauseBeforePrompts:false})};
    })();`),{initial,opts,document,events,output,window:{},localStorage:{},AbortSignal,location:{hash:'',hostname:'localhost'},
        setTimeout(){},setInterval(){},clearInterval(){}});
    return {...hooks,events};
}
test('legacy whole-episode error clears once with final separate shots and same approved image versions',()=>{
    const initial=fixture(), h=load(initial);
    h.repair(); h.repair();
    const done=h.get();
    assert.equal(done.autoProduction.status,'done');
    assert.equal(done.autoProduction.error,'');
    assert.equal(done.autoProduction.failures.length,0);
    assert.equal(done.autoProduction.log[1].text,'history');
    assert.ok(done.episodes[0].assetsConfirmed);
    assert.equal(done.episodes[0].segments,initial.episodes[0].segments);
    assert.deepEqual(h.events,['save']);
});
test('no approval bypass for changed evidence, incomplete work, other scopes or paused runs',()=>{
    for(const edit of [
        (s,a)=>a.status='paused',(s,a)=>a.status='stopped',(s,a)=>a.status='running',
        (s,a)=>a.promptsOnly=true,(s,a)=>a.episodeIds.push('gone'),
        (s,a)=>a.approvedImageVersions=[], (s,a)=>a.approvedImageVersions[0][1]='broken',
        (s,a)=>a.failures[0].error='other failure',(s,a)=>a.failures[0].phase='video',
        s=>s.storyboardData=null,s=>s.storyboardData.shots=[{visibleCharacterIds:looks}],
        s=>s.storyboardData.shots=[shots[0]],s=>s.lastError='failed',s=>s.requestKey='job',
        s=>s.cameraReviewPending=true,s=>s.adopted='missing',s=>s.outputs=[],
        s=>s.refs[0].version='v2',s=>s.refs[0].url='/other.png',s=>s.id='changed',
        s=>s.assets.push('unknown'),
    ]){
        const init=fixture();edit(init.episodes[0].segments[0],init.autoProduction);
        const h=load(init); h.repair();
        assert.deepEqual(h.events,[],String(edit));
    }
    for(const opts of [{missing:true},{changed:true},{stale:true}]){
        const h=load(fixture(),opts);h.repair();assert.deepEqual(h.events,[]);
    }
});
test('a separate real failure survives and remains the focus',()=>{
    const init=fixture();
    init.autoProduction.failures.push({phase:'video',currentEpisodeId:'E',error:'keep',detail:'other'});
    const h=load(init);h.repair();
    assert.equal(h.get().autoProduction.status,'failed');
    assert.equal(h.get().autoProduction.failures.length,1);
    assert.equal(h.get().autoProduction.error,'keep');
});
test('a missing cast list is not an empty shot when reconciling a saved look failure',()=>{
    for(const frame of [{},{visibleCharacterIds:null},{visibleCharacterIds:[]}]){
        const init=fixture();
        init.episodes[0].segments[0].storyboardData.shots.push(frame);
        const h=load(init);h.repair();
        assert.equal(h.get().autoProduction.status,Array.isArray(frame.visibleCharacterIds)?'done':'failed');
    }
});
test('whole-run completion checks actual adopted outputs and look evidence in the other episodes',()=>{
    for(const edit of [null,s=>delete s.adopted,s=>s.adopted='gone',
        s=>s.storyboardData.shots=[{visibleCharacterIds:looks}],s=>s.storyboardData.shots.push({})]){
        const init=fixture();
        const other=structuredClone(init.episodes[0]);
        other.id='E2';
        other.assetsConfirmed=true;
        other.segments[0].id='s2';
        edit?.(other.segments[0]);
        init.episodes.push(other);
        init.autoProduction.episodeIds.push(other.id);
        const h=load(init);h.repair();
        assert.equal(h.get().autoProduction.status,edit?'failed':'done',String(edit));
        assert.deepEqual(h.events,edit?[]:['save']);
    }
});
test('only a matching slim copy rehydrates and malformed failures cannot block library loading',async()=>{
    for(const opts of [{},{diverged:true},{stale:true},{malformed:true}]){
        const init=fixture();
        if(opts.malformed) init.autoProduction.failures={};
        const h=load(init,opts);
        assert.equal(await h.reopenSlim(),'');
        h.repair();
        assert.deepEqual(h.events,Object.keys(opts).length?[]:['save']);
        if(opts.diverged) assert.equal(h.get().title,'edited');
        if(opts.malformed) assert.doesNotThrow(()=>load(init).repair());
    }
});
test('live non-staged run rechecks only after rendering and never resubmits a clip',async()=>{
    for(const conflict of [false,true]){
        const init=fixture(), s=init.episodes[0].segments[0];
        delete init.autoProduction; delete s.storyboardData; delete s.adopted; s.outputs=[];
        const h=load(init,{shots:conflict?[{visibleCharacterIds:looks}]:shots});
        await h.run();
        const a=h.get().autoProduction;
        assert.equal(a.status,conflict?'failed':'done',JSON.stringify(a.failures));
        assert.equal(h.events.filter(v=>v==='video').length,1);
        assert.equal(h.get().episodes[0].assetsConfirmed,!conflict);
        if(conflict){
            assert.equal(a.failures[0].issueCode,'look-separation');
            assert.equal(a.failures[0].lookSegmentId,'s');
            assert.match(a.detail,/第 1 段/);
        }
    }
});
