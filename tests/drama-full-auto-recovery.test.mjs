import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const studio = readFileSync(new URL('../static/js/drama-studio.js', import.meta.url), 'utf8');
const entry = /\binit\(\);\s*\}\)\(\);\s*$/u;
assert.match(studio, entry);

const segment = (id, extra = {}) => ({id,title:id,prompt:'',outputs:[],...extra});
const episode = (id, segments, extra = {}) => ({id,title:id,segments,confirmed:true,...extra});
const output = (id, stale = false) => ({id,url:'/output/'+id+'.mp4',stale});

function harness(initial, hooks = {}) {
    const events = [];
    const state = runInNewContext(studio.replace(entry, `
        project = initial;
        commit = next => {
            project = next;
        };
        composer = () => project;
        draftChanged = () => false;
        matchesPlan = () => true;
        chooseEpisode = id => { activeEpisode = id; activeSegment = ''; };
        show = next => { stage = next; };
        message = renderFullAutoStatus = renderAssets = renderAssetImageStates = renderSegments = () => {};
        assetsApproved = () => true;
        episodeWardrobe = checkEpisodeAssetBindings = () => {};
        effectiveConfig = () => ({providerKind:'api'});
        missingSegmentSpeaker = () => null;
        missingReferences = () => [];
        segmentAssetsReady = (_,item) => !hooks.waitingVideo?.includes(item.id);
        fitAutomaticTransition = item => item;
        setAssetImageState = () => {};
        promptChanged = item => Boolean(item.stalePrompt);
        videoNeedsWork = item => !item.outputs.length || adoptedOutput(item).stale || promptChanged(item);
        const editSegment = (episodeId,segmentId,changes) => {
            const current = project.episodes.find(item=>item.id === episodeId);
            updateEpisode(current,{segments:current.segments.map(item=>item.id === segmentId ? {...item,...changes} : item)});
        };
        if(hooks.engine){
            requireCleanEngine=()=>hooks.engine;
            syncProjectBibleWorkspace=renderPlan=refreshActions=()=>{};
            resolveImageMappingForAsset=()=>null;
            isTurnaroundSingleStageWorkflow=()=>false;
        } else runAnalysis = async (_,ids,onEpisode,outlineOnly,onReady,phase) => {
            if(phase==='scripts' || phase==='assets') return;
            if(outlineOnly){
                events.push('outline');
                commit({...project,generatedOutline:[{}],episodes:hooks.outline});
                return;
            }
            const current = project.episodes.find(item=>item.id === ids[0]);
            onEpisode(current,'拆段');
            events.push('plan '+current.id);
            if(hooks.badPlan === current.id) throw new Error('正文待复核');
            updateEpisode(current,{partsDone:1,partsTotal:1,segments:[{id:'P01',title:'P01',prompt:'',outputs:[]}]});
        };
        prepareEpisodeAssets = async item => {
            events.push('assets '+item.id);
            return hooks.badRecognition?.[item.id] || [];
        };
        assetsToGenerate = ep => hooks.assets?.[ep.id] || [];
        generateAssetReference = async item => {
            events.push('image '+item.id);
            if(hooks.badImage === item.id) throw new Error('上游生图失败');
        };
        writePrompt = async () => {
            events.push('prompt '+activeEpisode+'/'+activeSegment);
            if(hooks.badPrompt === activeSegment) throw new Error('画外音待校对');
            editSegment(activeEpisode,activeSegment,{prompt:'已校对',stalePrompt:false});
        };
        generateVideo = async () => {
            const episodeId = activeEpisode;
            const item = selectedSegment();
            events.push((item.task || item.requestKey ? 'recover ' : 'submit ')+episodeId+'/'+item.id);
            const result = await hooks.video?.(item);
            if(result === 'wait') return;
            editSegment(episodeId,item.id,{task:null,requestKey:null,outputs:[...item.outputs,makeOutput(item.id,result === 'old')]});
        };
        return {
            run:runFullAuto,state:()=>project,pause:()=>{pauseBatch=true;},
            delivery:ids=>deliverySegments(false,ids).map(item=>item.segment.id),
            submit, publishProduction,
            automatic:()=>{autoWorking=true;},
            stubSubmit(apiStub,save){
                api = apiStub;
                publishProduction = save;
            },
            stubSync(apiStub){api = apiStub; renderStudioSyncStatus = () => {};},
        };
    })();`), {
        initial,hooks,events,makeOutput:output,location:{hash:''},document:{getElementById:key=>({value:initial[key]})},
        crypto:{randomUUID:()=> 'new-key'},TypeError,AbortSignal,URLSearchParams,setTimeout:callback=>callback(),
        window:{DramaB:{bridge:{exportForC:()=>({})}}},
        localStorage:{getItem:()=>null,setItem:()=>{}},
    });
    return {...state,events};
}

function project(episodes,extra = {}) {
    return {id:'studio-id',title:'验收样稿',planner:'test',episodes,assets:[],generatedOutline:[{}],...extra};
}

test('首集拆段失败时，另一集仍可一路生成，续跑从首集继续', async () => {
    const hooks = {badPlan:'E1',outline:[episode('E1',[],{confirmed:false}),episode('E2',[],{confirmed:false})]};
    const first = harness(project([],{generatedOutline:[]}),hooks);
    await first.run([],2);
    assert.deepEqual(first.events,['outline','plan E1','plan E2','assets E2','prompt E2/P01','submit E2/P01']);
    const saved = JSON.parse(JSON.stringify(first.state()));
    assert.deepEqual(saved.autoProduction.episodeIds,['E1','E2']);
    assert.equal(saved.autoProduction.status,'failed');
    assert.equal(saved.autoProduction.failures[0].currentEpisodeId,'E1');
    assert.equal(saved.autoProduction.usage.video,1);
    assert.ok(saved.autoProduction.log.some(entry=>entry.text.includes('视频已回填')));
    const resumed = harness(saved);
    await resumed.run(saved.autoProduction.episodeIds,2);
    assert.deepEqual(resumed.events,['plan E1','assets E1','prompt E1/P01','submit E1/P01']);
    assert.ok(resumed.state().autoProduction.log.some(entry=>entry.text.includes('2/2 集') && entry.text.includes('已完成，跳过')));
    assert.deepEqual([...resumed.state().autoProduction.episodeIds],['E1','E2']);
    assert.equal(resumed.state().autoProduction.status,'done');
    assert.equal(resumed.state().autoProduction.usage.video,2);
});

test('全自动交付只取选集内当前可用的成片', () => {
    const initial = project([
        episode('E1',[segment('ready',{outputs:[output('ready')]}),
            segment('old',{outputs:[output('old',true)]}),
            segment('pending',{outputs:[output('pending')],requestKey:'receipt'})]),
        episode('E2',[segment('outside',{outputs:[output('outside')]})]),
    ]);
    assert.deepEqual(Array.from(harness(initial).delivery(['E1'])),['ready']);
});

test('晨羽按选定顺序使用八张图，清空后仅保留文字参考', () => {
    const check = runInNewContext(studio.replace(entry,`
        const assets = Array.from({length:9},(_,i)=>({
            id:'asset'+i,name:'物品'+i,kind:'prop',description:'资产设定'+i,adopted:'v'+i,
            versions:[{id:'v'+i,url:'/assets/img'+i+'.png',sourceKind:'upload'}]
        }));
        const item = {id:'P01',title:'测试段',source:'灯亮了。',assets:assets.map(asset=>asset.id),dialogue:[],dialogueVersion:1};
        project = {assets,style:'真人写实',episodes:[],planStale:false};
        let route = {providerId:'chenyu'};
        effectiveConfig = ()=>route;
        const chosen = {...item,chenyuRefs:item.assets.slice(0,8).reverse()};
        const pictures = videoReferences(chosen);
        checkVideoPictureCapacity(pictures,route);
        const blank = {...item,chenyuRefs:[]};
        const anotherEpisode = {confirmed:true,assetsConfirmed:false,segments:[blank,{...item,id:'P02',assets:['asset0']}]};
        assets[0].versions = [];
        const text = segmentReferenceBindings(blank);
        const ready = videoSegmentReady(anotherEpisode,blank,false);
        const defaultNeedsImage = missingReferences({...anotherEpisode,segments:[item]}).length;
        route = {providerId:'another'};
        const otherLimit = segmentImageLimit();
        return {pictures:pictures.map(ref=>ref.asset),text:text.map(ref=>ref.mode),ready,defaultNeedsImage,otherLimit,
            tooMany:()=>checkVideoPictureCapacity(assets,{providerId:'chenyu'})};
    })();`), {location:{hash:''}});
    assert.deepEqual(Array.from(check.pictures),['asset7','asset6','asset5','asset4','asset3','asset2','asset1','asset0']);
    assert.ok(check.text.every(mode=>mode === 'text'));
    assert.equal(check.ready,true);
    assert.equal(check.defaultNeedsImage,1);
    assert.equal(check.otherLimit,6);
    assert.throws(check.tooMany,/8 张/);
});

test('编排和生成失败分别定位，视频请求恢复后只重做过期结果', async () => {
    const initial = project([
        episode('E1',[segment('P01'),segment('P02',{prompt:'现有词',requestKey:'original'}),segment('P03',{prompt:'现有词'})]),
        episode('E2',[segment('P04',{prompt:'现有词'})]),
        episode('E3',[segment('P05')]),
    ]);
    const run = harness(initial,{badPrompt:'P01',video:item=>{
        if(item.requestKey) return 'old';
        if(item.id === 'P03') return 'wait';
    }});
    await run.run(['E1','E2'],2);
    assert.deepEqual(run.events,['assets E1','prompt E1/P01','recover E1/P02','submit E1/P03','submit E1/P02','assets E2','submit E2/P04']);
    const saved = JSON.parse(JSON.stringify(run.state()));
    assert.equal(saved.autoProduction.status,'failed');
    assert.deepEqual(saved.autoProduction.failures.map(item=>item.currentSegmentId),['P01','P03']);
    assert.match(saved.autoProduction.failures[0].detail,/编排提示词/u);
    assert.match(saved.autoProduction.failures[1].detail,/生成视频/u);
    assert.equal(saved.episodes[0].segments[1].outputs.length,2);
    assert.equal(saved.episodes[2].segments[0].outputs.length,0);
    const resumed = harness(saved);
    await resumed.run(saved.autoProduction.episodeIds,2);
    assert.deepEqual(resumed.events,['assets E1','prompt E1/P01','submit E1/P01','submit E1/P03']);
    assert.deepEqual([...resumed.state().autoProduction.episodeIds],['E1','E2']);
    assert.equal(resumed.state().episodes[1].segments[0].outputs.length,1);
    assert.equal(resumed.state().autoProduction.status,'done');
});

test('共享参考图失败只尝试一次，其余参考图和独立分集继续', async () => {
    const shared = {id:'shared',name:'共享图'};
    const independent = {id:'independent',name:'独立图'};
    const run = harness(project([
        episode('E1',[segment('P01')]),episode('E2',[segment('P02')]),episode('E3',[segment('P03')]),
    ],{assets:[shared,independent]}),{badImage:'shared',assets:{E1:[shared,independent],E2:[shared]},waitingVideo:['P01','P02']});
    await run.run(['E1','E2','E3'],2);
    assert.deepEqual(run.events,['assets E1','image shared','image independent','assets E2','assets E3','prompt E3/P03','submit E3/P03']);
    assert.deepEqual(Array.from(run.state().autoProduction.failures,item=>item.currentAssetId),['shared','shared']);
});

test('一个段落的资产识别失败时，同集可用参考图和视频继续派发', async () => {
    const issue = {item:{id:'P01'},step:'第 1 段 · 识别本段资产',error:new Error('上游回包有误')};
    const run = harness(project([episode('E1',[segment('P01'),segment('P02')])]),{
        badRecognition:{E1:[issue]},assets:{E1:[{id:'ready',name:'可用参考图'}]},waitingVideo:['P01'],
    });
    await run.run(['E1'],2);
    assert.deepEqual(run.events,['assets E1','image ready','prompt E1/P02','submit E1/P02']);
    assert.equal(run.state().autoProduction.status,'failed');
    assert.equal(run.state().autoProduction.failures[0].currentSegmentId,'P01');
});

test('提交响应中断时按原幂等键取回回执，保持送图顺序和时长', async () => {
    const run = harness(project([]));
    const input = [];
    const receipt = {jobId:'original-order',idempotencyKey:'same-key',externalJobId:'provider-order'};
    run.automatic();
    run.stubSubmit(async (path,options)=>{
        input.push({path,options});
        if(options.method === 'POST') throw new TypeError('Failed to fetch');
        return {data:{jobs:[{idempotencyKey:'different'},receipt]}};
    },async()=>({projectId:'prj_studioid',revision:1}));
    const task = await run.submit('video','本段提示词',{
        mapping:{providerKind:'api',providerId:'chenyu',modelId:'h3'},
        refs:[{asset:'scene',version:'v2',url:'/assets/2.png'},{asset:'char',version:'v3',url:'/assets/3.png'}],
        ratio:'16:9',seconds:13,episodeId:'E2',idempotencyKey:'same-key',target:{targetId:'P01'},
    });
    assert.equal(task.id,'original-order');
    assert.equal(input.length,2);
    assert.match(input[1].path,/targetId=P01&episodeId=E2/);
    const body = JSON.parse(input[0].options.body);
    assert.equal(body.idempotencyKey,'same-key');
    assert.equal(body.params.durationSec,13);
    assert.equal(body.params.aspectRatio,'16:9');
    assert.deepEqual(body.referenceImages.map(item=>[item.order,item.versionId]),[[1,'v2'],[2,'v3']]);
});

test('同一项目版本共用保存请求，丢失保存响应时安全重试', async () => {
    const initial = project([],{rev:3});
    const run = harness(initial);
    let count = 0;
    run.automatic();
    run.stubSync(async (_,options)=>{
        assert.equal(JSON.parse(options.body).studioState.rev,3);
        if(++count === 1) throw new TypeError('Failed to fetch');
        return {data:{stateStored:true,studioRevision:3,revision:3}};
    });
    const result = await Promise.all([run.publishProduction(initial),run.publishProduction(initial)]);
    assert.equal(result[0].revision,3);
    assert.equal(result[1].revision,3);
    assert.equal(count,2);
});

test('查不到上游回执时保留原错误，单次运行没有重复提交', async () => {
    const run = harness(project([]));
    const requests = [];
    run.automatic();
    run.stubSubmit(async (path,options)=>{
        requests.push(options.method || 'GET');
        if(options.method === 'POST') throw new TypeError('Failed to fetch');
        return {data:{jobs:[]}};
    },async()=>({projectId:'prj_studioid',revision:1}));
    await assert.rejects(run.submit('video','本段提示词',{
        mapping:{providerKind:'api',providerId:'chenyu',modelId:'h3'},
        refs:[],ratio:'16:9',seconds:13,episodeId:'E1',idempotencyKey:'same-key',target:{targetId:'P01'},
    }),/Failed to fetch/u);
    assert.deepEqual(requests,['POST','GET']);
});

// Workbench and real identity engine. Keep all input, persistence and provider calls in memory.
function castSession(initial){
    const events=[];
    const cast=readFileSync(new URL('../static/js/drama-engine/engine-cast-continuity.js',import.meta.url),'utf8');
    const state=runInNewContext(cast+'\n'+studio.replace(entry,`
        project=initial; activeEpisode='E1'; activeAsset='new';
        commit=next=>{project=next;};
        assetDirty=()=>false;
        syncProjectBibleWorkspace=async()=>{};
        message=renderAssets=()=>{};
        effectiveConfig=()=>({providerKind:'api',providerId:'images'});
        generateAssetReference=async a=>events.push(a.id);
        window.DramaEngine.script={parseScriptLines:text=>[{kind:'action',text}]};
        const second=()=>project.episodes[1];
        return {
            early:()=>earlyImageAssets(new Set(['prior']),second().segments[0].source,second()).map(a=>a.id),
            single:generateImage,
            identity:()=>characterIdentityReference(project.assets[1]),
            check:()=>checkCharacterLooks(['new','prior'],project.assets,second().segments[0]),
            queued:async()=>{
                setAssetImageState=renderAssetImageStates=()=>{};
                const original=second(), waiting={...original,segments:[]};
                project={...project,episodes:[project.episodes[0],waiting]};
                const candidates=project.assets.filter(a=>a.id==='other' || a.id==='prop');
                generateAssetReference=async a=>{
                    events.push(a.id);
                    updateEpisode(waiting,{segments:[{...original.segments[0],assets:['other']}]});
                };
                return dispatchAssetImages(waiting,candidates,1,()=>{});
            },
            resolve:()=>resolveEpisodeCast(second()),
            rescan:async()=>{
                window.DramaEngine.plan={reextractEpisodeAssets:async()=>({
                    bible:{characters:[{assetId:'prior'}]},assets:project.assets,segments:second().segments,questions:['已核对'],
                })};
                await extractEpisodeAssets(second(),'');
            },
            merge:()=>applyAssetReviewDecisions('E2',[{action:'merge',assetId:'new',targetId:'prior'}]),
            state:()=>project,
        };
    })();`),{window:{},initial,events,location:{hash:''},document:{getElementById:()=>null}});
    return {...state,events};
}
function castProject(){
    const actor=(id,name,gender)=>({id,name,gender,kind:'character',versions:[],prompt:'定妆照'});
    const assets=[actor('prior','少年','男'),actor('new','罗川','男'),actor('other','何宁','女'),
        {id:'prop',name:'雨伞',kind:'prop',versions:[],prompt:'物品照'}];
    return project([
        episode('E1',[segment('past',{assets:['prior'],outputs:[output('saved')]})]),
        episode('E2',[segment('edit',{source:'△少年真名是罗川。何宁拿起雨伞。',assets:['new','other','prop'],
            dialogue:[{speaker:'罗川',characterId:'new',text:'我在。'}],chenyuRefs:['prop','new','other']})],{assetsConfirmed:true}),
    ],{assets,questions:['保留']});
}

test('拆段期间延后待核对的跨集身份，独立人物和道具仍可并发。项目范围单张出图按实际归属集检查',async()=>{
    const initial=castProject(), h=castSession(initial);
    assert.deepEqual([...h.early()],['other','prop']);
    await h.single();
    assert.deepEqual(h.events,[]);
    const ep=h.state().episodes[1], updated=ep.segments[0];
    assert.deepEqual([...updated.assets],['prior','other','prop']);
    assert.deepEqual([...updated.chenyuRefs],['prop','prior','other']);
    assert.equal(updated.dialogue[0].characterId,'prior');
    assert.equal(updated.dialogue[0].text,'我在。');
    assert.equal(ep.assetsConfirmed,false);
    assert.equal(h.state().episodes[0],initial.episodes[0]);
    assert.equal(await h.resolve(),true);
    assert.equal(h.state().episodes[1],ep);
});

test('重新识别同时保存总表、待核对项和已确认的资产复用，保留原先项目疑问',async()=>{
    const h=castSession(castProject());
    await h.rescan();
    assert.equal(h.state().bible.characters[0].assetId,'prior');
    assert.deepEqual([...h.state().questions],['保留','已核对']);
    assert.equal(h.state().episodes[1].segments[0].assets[0],'prior');
    assert.deepEqual(h.events,[]);
});

test('体检手动合并仅改本集未锁段落，历史集、成片、待回执、首稿、锁定图片和原卡均保留',()=>{
    const initial=castProject(), next=initial.episodes[1];
    initial.episodes[0].segments.push(segment('old',{assets:['new']}));
    for(const [i,extra] of [{outputs:[output('clip')]},{task:{id:'paid'}},{requestKey:'key'},
        {prompt:'手写'},{versions:{new:'locked'}}].entries()) next.segments.push(segment('keep'+i,{assets:['new'],...extra}));
    const before=JSON.stringify(initial), h=castSession(initial);
    assert.equal(h.merge(),1);
    const after=h.state();
    assert.equal(after.episodes[0],initial.episodes[0]);
    assert.equal(after.assets,initial.assets);
    assert.equal(after.episodes[1].segments[0].assets[0],'prior');
    for(const [i,s] of next.segments.entries()) if(i) assert.equal(after.episodes[1].segments[i],s);
    assert.equal(JSON.stringify(initial),before);
    assert.equal(h.merge(),0);
    const separate=castProject();
    separate.assets[1].castDistinct=['prior'];
    assert.equal(castSession(separate).merge(),0);
});

test('拆段在预派单排队期间落盘，待出图候选改用最终绑定，被移除的物品不发单',async()=>{
    const h=castSession(castProject());
    const result=await h.queued();
    assert.deepEqual(h.events,['other']);
    assert.equal(result.completed,1);
    assert.equal(result.failures.length,0);
});

test('已手动区分的两人即使同名也不借用对方的定妆图，不按同一人双造型拦截',()=>{
    const initial=castProject();
    Object.assign(initial.assets[0],{name:'小林',adopted:'face',versions:[{id:'face',url:'/assets/face.png'}]});
    Object.assign(initial.assets[1],{name:'小林',castDistinct:['prior']});
    const h=castSession(initial);
    assert.equal(h.identity(),null);
    assert.doesNotThrow(h.check);
});

test('多集追加沿用旧集，先准备选中各集的剧本，再提取资产、拆段。故障按集隔离',async()=>{
    const create = ()=>project([
        episode('E1',[segment('old',{prompt:'保留',outputs:[output('v1')]})]),
        ...['E2','E3','E4'].map(id=>episode(id,[],{confirmed:false,partsDone:0,partsTotal:1})),
    ],{source:'多集原稿',kind:'小说',style:'真人写实',ratio:'9:16',
        generatedOutline:['E1','E2','E3','E4'].map(id=>({title:id,source:'原文'+id,productionChecked:true}))});
    for(const fail of [null,'E2']){
        const received=[];
        const h=harness(create(),{engine:{
            script:{adaptEpisodeScript:async({episode,outlineEntry})=>{
                h.events.push('script '+episode.id);
                if(episode.id===fail) throw new Error('剧本未就绪');
                return {script:'改编'+episode.id,originalSource:outlineEntry.source,hash:episode.id};
            }},
            bible:{buildOrMergeProjectBible:async({episode,project})=>{
                received.push(project.episodes.map(ep=>ep.adaptedScript));
                h.events.push('extract '+episode.id);
                return {assets:project.assets,bible:{}};
            }},
            plan:{planEpisodeAndAssets:async({episode,project,scriptText})=>{
                h.events.push('plan '+episode.id);
                assert.equal(scriptText,'改编'+episode.id);
                return {segments:[segment('P01',{assets:[]})],assets:project.assets};
            }},
        }});
        await h.run(['E2','E3'],3);
        const events=h.events.filter(x=>/^(script|extract|plan) /.test(x));
        assert.deepEqual(events,['script E2','script E3',...(fail?[]:['extract E2']),'extract E3',
            ...(fail?[]:['plan E2']),'plan E3']);
        assert.equal(received[0][2],'改编E3');
        assert.equal(h.state().episodes[0].segments[0].prompt,'保留');
        assert.equal(h.state().episodes[3].adaptedScript,undefined);
        assert.equal(h.state().autoProduction.status,fail?'failed':'done');
        if(fail) assert.deepEqual(Array.from(h.state().autoProduction.failures,f=>f.currentEpisodeId),['E2']);
    }
});
