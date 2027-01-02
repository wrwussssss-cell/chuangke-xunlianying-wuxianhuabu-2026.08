import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {sandbox} from '../drama-system-capture.mjs';

const studio=readFileSync(new URL('../../static/js/drama-studio.js',import.meta.url),'utf8');

function workbench(project,respond,restore=false){
    const {context,loaded}=sandbox();
    const controls=new Map(), storage=new Map();
    Object.assign(context,{initial:project,respond,loaded,crypto:{randomUUID},
        location:{hash:''},setTimeout:()=>{},localStorage:{getItem:key=>storage.get(key),setItem:(key,v)=>storage.set(key,v)},
        document:{getElementById:id=>{
            if(!controls.has(id)) controls.set(id,{value:'',append(){},options:[],querySelectorAll:()=>[]});
            return controls.get(id);
        }}});
    return vm.runInContext(studio.replace(/\binit\(\);\s*\}\)\(\);\s*$/u,[
        'project=initial;activeEpisode=initial.episodes.at(-1).id;',
        'commit=next=>{project=next;};message=renderPlan=refreshActions=()=>{};',
        'syncProjectBibleWorkspace=async()=>{};llm=respond;',
        'renderProjectContext=rememberEpisode=()=>{};',
        restore ? `
            // Use the real cache decoder, project opening, signature and automatic queue.
            showSavedTextChoices=syncVideoPromptPlannerUI=refreshEpisodeSettings=renderFullAutoStatus=()=>{};
            firstAvailablePlanner=()=>initial.planner;
            show=next=>{stage=next;};
            run=action=>action(); checkFullAutoSetup=()=>{};
            autoReviewHandler=async()=>({action:'pause'});
            localStorage.setItem(prefix+'project:'+initial.id,JSON.stringify(initial));
            open(readProject(initial.id));
        ` : `
            composer=()=>project;draftChanged=()=>false;
            refreshUnstartedScript=async outline=>({outline,changed:new Map()});
        `,
        'const prepareCalls=[],prepareOriginal=prepareEpisodeAssets;',
        'prepareEpisodeAssets=(ep,opts)=>{prepareCalls.push(ep.id);return prepareOriginal(ep,opts);};',
        'config={image:{providerKind:"comfyui",mode:"drama-auto-3way",routes:{',
        'character3d:{providerKind:"gpt-image"},characterLive:{providerKind:"comfyui"},sceneProp:{providerKind:"api"}}}};',
        'return {state:()=>project,labels:i=>assetReuseLabels(project.episodes[i]),routes:studioAssetRouteOptions,withAsset,',
        'matches:()=>matchesPlan(composer()),signature:()=>planSignature(composer()),resumeFullAuto,resumableEpisodeIndex,prepareCalls,',
        'adapt:fn=>{cleanEngine().script.adaptEpisodeScript=fn;},',
        'prepare:opts=>prepareEpisodeAssets(selectedEpisode(),opts),pending:segmentAssetRecognitionNeeded,loaded,appendProjectEpisode,',
        'missingSegmentSpeaker,checkBindings:()=>checkEpisodeAssetBindings(selectedEpisode()),',
        'confirm:()=>confirmEpisodeAssets(selectedEpisode()),',
        'appendBatch:source=>{episodeCuts=async()=>[0,1].map(i=>({title:"后续"+i,source:source.slice(i*800,i*800+800)}));',
        'return appendProjectEpisodesBatch({source,splitMode:"auto"});},',
        'plan:(id,phase,division)=>{if(division)cleanEngine().plan.planEpisodeAndAssets=async()=>division;',
        'return analyze(true,[id],null,false,null,phase);}};})();',
    ].join('\n')),context);
}

async function verifySpeakerBindings(){
    const hall={id:'hall',kind:'scene',name:'面馆',versions:[],referenceMode:'text',description:'临街小面馆，木桌长凳。'};
    const line={speaker:'服务员',text:'您的面好了。',mode:'spoken'};
    const extra={id:'s',source:'服务员：您的面好了。',assets:['hall'],sceneId:'hall',dialogue:[line],seconds:5};
    const book=(segment,assets=[hall])=>({id:'sound',title:'早餐',style:'3D 漫剧',assets,
        episodes:[{id:'ep',title:'第一集',division:{version:10},adaptedScript:segment.source,segments:[segment]}]});
    const {engine}=sandbox();
    const waiter={id:'w',kind:'character',name:line.speaker};
    const character={kind:'character',name:line.speaker};
    for(const [segment,assets] of [
        [extra,[hall]],
        [{...extra,missingAssets:[character]},[hall,{...waiter,archived:true}]],
        [extra,[hall,{...waiter,entityType:'voice_only'}]],
        [{...extra,presence:{voiceSources:[{cue:1,characterId:'w',speaker:line.speaker,text:line.text}]}},[hall,waiter]],
    ]){
        let calls=0;
        const api=workbench(book(segment,assets),async()=>{calls++;return {assets:[]};});
        assert.equal(engine.plan.missingStudioSpeaker(segment,assets),undefined);
        assert.equal(api.missingSegmentSpeaker(segment),undefined);
        assert.equal(api.pending(segment),false);
        assert.equal((await api.prepare()).length,0);
        assert.equal(calls,0,'无卡台词或独立声源不得发补资请求');
        assert.equal(api.checkBindings().length,0);
        api.confirm();
        assert.equal(api.state().episodes[0].assetsConfirmed,true);
    }
    // Capture only the local reboard document, before any model transport.
    const project=book(extra), stop=new Error('已截包');
    let body;
    await assert.rejects(engine.videoPrompt.composeSegmentVideoPrompt({project,episode:project.episodes[0],
        segment:extra,references:[hall],llm:async(system,user)=>{
            body=JSON.parse(user.slice(user.indexOf('{')));
            throw stop;
        }}),e=>e===stop);
    assert.equal(body.requiredSoundLines.s[0].text,line.text);
    assert.match(body.requiredSoundLines.s[0].voice,/服务员/u);

    const known={...waiter,name:'林清',versions:[]};
    const speaking={...extra,source:extra.source+'\n林清：谢谢。',dialogue:[line,{...line,speaker:'林清',text:'谢谢。'}]};
    const noScene={...extra,assets:[],sceneId:''};
    for(const [segment,card] of [[speaking,known],[noScene,hall]]){
        const calls=[];
        const api=workbench(book(segment,[hall,known]),async(system,user)=>{
            calls.push({system,payload:JSON.parse(user.slice(user.indexOf('{')))});
            return {assets:[],existingAssetBindings:[{segmentId:'s',assetId:card.id,name:card.name}]};
        });
        if(card===known){
            assert.equal(api.missingSegmentSpeaker(segment).speaker,known.name);
            assert.equal(engine.plan.missingStudioSpeaker(segment,[hall,known]).speaker,known.name);
            assert.throws(()=>api.checkBindings(),/林清/u);
        }
        const failures=await api.prepare();
        assert.equal(failures.length,0,failures[0]?.error?.message);
        assert.equal(calls.length,1);
        assert.ok(calls[0].system.includes('assets 只返回 kind 为 '+card.kind+' 的资产'));
        assert.deepEqual(calls[0].payload.segments[0].missingAssets,[{kind:card.kind,name:card===known?card.name:''}]);
        const saved=api.state().episodes[0].segments[0];
        assert.ok(saved.assets.includes(card.id));
        assert.equal(api.pending(saved),false);
        assert.equal(api.state().assets.length,2);
    }
}

export async function verifyF12Workbench(){
    await verifySpeakerBindings();
    await verify4080Resume();
    const episodes=Array.from({length:15},(_,index)=>({id:'e'+(index+1),segments:[]}));
    const existing={id:'hall',kind:'scene',name:'门厅',description:'入口',versions:[]};
    const project={id:'test',style:'3D 漫剧',assets:[existing],episodes};
    episodes[12].segments=[{id:'a',assets:['hall']}];
    episodes[13].segments=[{id:'b',assets:[]}];
    episodes[14].segments=[{id:'c',assets:['hall']}];
    const snapshot=JSON.stringify(project);
    const api=workbench(project,()=>assert.fail('读取沿用标签不应发请求'));
    assert.equal(api.labels(12).get('hall'),undefined);
    assert.equal(api.labels(13).get('hall'),undefined);
    assert.equal(api.labels(14).get('hall'),'沿用第 13 集');
    assert.equal(JSON.stringify(project),snapshot);
    assert.equal(api.routes().imageRoutes.character,'gpt-image');
    assert.equal(api.routes().imageRoutes.scene,'api');

    const division={beats:{open:[{sourceText:'△推门。',assetIds:['hall','wrong']}],
        pinned:[{sourceText:'△回头。',assetIds:['kept']}]}};
    const scan=workbench({...project,assets:[existing,{kind:'prop',id:'wrong',name:'误建'},
        {kind:'prop',id:'kept',name:'已锁引用'}],episodes:[{id:'rescan',title:'重识别',
        adaptedScript:'△推门。\n△回头。',division,segments:[
            {id:'open',source:'△推门。',assets:['hall','wrong'],sceneId:'hall'},
            {id:'pinned',source:'△回头。',assets:['hall'],sceneId:'hall',locked:true},
        ]}]},async()=>({assets:[],drop:['wrong','kept']}));
    await scan.prepare({force:true});
    const rescanned=scan.state().episodes[0];
    assert.deepEqual(Array.from(rescanned.segments[0].assets),['hall']);
    assert.deepEqual(Array.from(rescanned.division.beats.open[0].assetIds),['hall']);
    assert.equal(rescanned.division.beats.open[0].sourceText,'△推门。');
    assert.equal(rescanned.division.beats.pinned,division.beats.pinned);
    assert.deepEqual(division.beats.open[0].assetIds,['hall','wrong']);
    assert.deepEqual(Array.from(scan.state().assets.filter(a=>a.archived),a=>a.id),['wrong']);

    // Run the real append and analyze entry points. Only the novel splitter,
    // the precomputed division and the model transport are fixture boundaries.
    const book={id:'book',style:'3D 漫剧',kind:'小说',novelSplit:'single',ratio:'9:16',
        assets:[existing],title:'归家',source:'已完成的第一集',generatedOutline:[{title:'首集',source:'△推门。'}],
        episodes:[{id:'one',title:'首集',adaptedScript:'△推门。',segments:[]}]};
    const requests=[];
    const append=workbench(book,async(system,user)=>{
        const payload=JSON.parse(user.slice(user.indexOf('{')));
        requests.push(payload);
        if(payload.segments) return {assets:[],existingSceneBindings:[{segmentId:'open',assetId:'hall'}]};
        return {assets:[]};
    });
    append.appendProjectEpisode({title:'续集',source:'未改编原稿甲'});
    await append.appendBatch('未改编乙'.repeat(400));
    assert.equal(append.state().episodes.length,4);
    assert.ok(append.state().episodes.slice(1).every(e=>e.pendingPlan));
    await append.plan('one','assets');
    assert.deepEqual(requests[0].otherEpisodes,[]);
    assert.doesNotMatch(JSON.stringify(requests),/未改编/u);
    assert.ok(append.loaded.includes('manju-character-design/SKILL.md'));
    assert.ok(append.loaded.includes('studio-assets-3d/SKILL.md'));
    assert.ok(!append.loaded.includes('gpt-3d-drama-assets/references/scene.md'));
    await append.plan('one','segments',{division:{version:10},assets:book.assets,
        segments:[{id:'open',source:'△推门。',assets:[],sceneId:'',seconds:9}]});
    assert.equal(requests.length,2);
    assert.equal(requests[1].segments[0].id,'open');
    assert.equal(append.state().episodes[0].segments[0].sceneId,'hall');

    // A persisted repair mark must also survive a new workbench context.
    const script='1-1、门厅 日 内\n△林清推门。\n林清：还有谁？';
    const gap={kind:'scene',name:'门厅'};
    const segment={id:'c',source:script,sceneId:'',assets:[],missingAssets:[gap],
        dialogue:[{speaker:'林清',mode:'spoken',text:'还有谁？'}]};
    const locked={...segment,id:'locked',prompt:'已有镜头'};
    const voice={id:'lin',kind:'character',name:'林清',voice:'轻柔',versions:[{id:'v1',url:'/assets/lin.png'}],adopted:'v1'};
    const repair={...project,title:'归家',assets:[existing,voice],episodes:[...episodes.slice(0,-1),{
        id:'e15',title:'回家',division:{version:10},adaptedScript:script,segments:[segment,locked]}]};
    const calls=[];
    const flow=workbench(repair,async(system,user)=>{
        const input=JSON.parse(user.slice(user.indexOf('{')));
        calls.push(input);
        return {assets:[],existingSceneBindings:[{segmentId:'c',assetId:'hall'}],
            existingAssetBindings:[{segmentId:'c',assetId:'lin',name:'林清'}]};
    });
    const failures=await flow.prepare();
    assert.equal(failures.length,0,failures[0]?.error?.stack);
    assert.equal(calls.length,1);
    assert.deepEqual(calls[0].segments,[{id:'c',sourceText:script,assetIds:[],
        missingAssets:[gap,{kind:'character',name:'林清'}],generating:false}]);
    assert.ok(!Object.hasOwn(calls[0],'otherEpisodesComplete'));
    const saved=flow.state(),[bound,unchanged]=saved.episodes.at(-1).segments;
    assert.deepEqual([...bound.assets].sort(),['hall','lin']);
    assert.equal(bound.sceneId,'hall');
    assert.equal(bound.missingAssets,undefined);
    assert.equal(bound.assetRepairAttempted,true);
    assert.equal(saved.assets.length,2);
    assert.equal(saved.assets[1],voice);
    assert.equal(unchanged,locked);
    await flow.prepare();
    assert.equal(calls.length,1);
    const extra={id:'extra',kind:'prop',name:'伞',versions:[]};
    const concurrent=workbench({...repair,assets:[...repair.assets,extra]},async()=>{
        concurrent.withAsset({...extra,versions:[{id:'image',url:'/assets/umbrella.png'}]});
        return {assets:[],existingSceneBindings:[{segmentId:'c',assetId:'hall'}],
            existingAssetBindings:[{segmentId:'c',assetId:'lin',name:'林清'}]};
    });
    const receipt=await concurrent.prepare();
    assert.equal(receipt.length,0,receipt[0]?.error?.stack);
    assert.equal(concurrent.state().episodes.at(-1).segments[0].sceneId,'hall');
    assert.equal(concurrent.state().assets.at(-1).versions[0].id,'image');
    const removed=workbench(repair,async()=>{
        removed.withAsset({...existing,archived:true});
        return {assets:[],existingSceneBindings:[{segmentId:'c',assetId:'hall'}]};
    });
    assert.match((await removed.prepare())[0].error.message,/已变化/u);
    assert.equal(removed.state().episodes.at(-1).segments[0].sceneId,'');
    assert.equal(removed.state().assets[0].archived,true);
    const trial=workbench(repair,async()=>({assets:[]}));
    assert.equal((await trial.prepare()).length,1);
    const retry=workbench(JSON.parse(JSON.stringify(trial.state())),()=>assert.fail('重开项目不得重复补资'));
    assert.equal((await retry.prepare()).length,0);
    assert.ok(retry.state().episodes.at(-1).segments[0].missingAssets.length);
    assert.ok(retry.pending(retry.state().episodes.at(-1).segments[0]));
    const pending={...locked,assetPlanPending:true};
    const prior=workbench({...repair,episodes:[{id:'old',segments:[pending]}]},
        ()=>assert.fail('已锁段落旧识别标记不能触发自动重扫'));
    assert.ok(!prior.pending(pending));
    await prior.prepare();
    await prior.prepare();
    assert.equal(prior.state().episodes[0].segments[0],pending);
    assert.equal(JSON.stringify(project),snapshot);
}

async function verify4080Resume(){
    const image={id:'v1',sourceKind:'upload',url:'/assets/hall.png'};
    const hall={id:'hall',kind:'scene',name:'门厅',versions:[image],adopted:image.id};
    const episodes=Array.from({length:17},(_,i)=>{
        const n=i+1,id='e'+n,title='第'+n+'集';
        if(n>15) return {id,title,pendingPlan:true,originalSource:'未改编小说'+n,segments:[],partsDone:0,partsTotal:1};
        const source=n===15?'服务员：您的面好了。':'△第'+n+'天走进门厅。';
        const seg={id:'s'+n,source,assets:['hall'],sceneId:'hall',outputs:[],seconds:8};
        if(n===15) seg.dialogue=[{speaker:'服务员',mode:'spoken',text:'您的面好了。'}];
        else Object.assign(seg,{prompt:'门厅内。',promptFormat:'high-drama-v1',storyboardData:{shots:[],characterIds:[]},
            adopted:'video'+n,outputs:[{id:'video'+n,url:'/output/'+n+'.mp4'}]});
        const ep={id,title,confirmed:true,assetsConfirmed:n<15,partsDone:1,partsTotal:1,
            division:{version:10},segments:[seg],adaptedScript:source};
        if(n===13){
            delete ep.adaptedScript;
            ep.originalSource='旧集小说原稿';
            ep.segments.push({...seg,id:'archived',source:'已归档正文',archived:true},
                {...seg,id:'continued',source:'△推开窗。'});
        }
        return ep;
    });
    const generatedOutline=episodes.map(e=>({title:e.title,source:e.adaptedScript||e.originalSource,productionChecked:true}));
    const legacy=episodes[12],current=episodes[15];
    const context=sandbox().engine.bible.otherEpisodeContext({episodes:[
        {...legacy,id:'confirmed',title:'已确认',partsDone:0}, {...legacy,id:'started',title:'有进度',confirmed:false},
        {...legacy,id:'draft',title:'草稿',confirmed:false,partsDone:0},
        {...legacy,id:'pending',title:'未改编',pendingPlan:true}, current,
    ]},current);
    assert.deepEqual(Array.from(context.otherEpisodes,e=>e.title),['已确认','有进度']);
    assert.deepEqual(Array.from(context.otherEpisodes,e=>e.script),Array(2).fill('△第13天走进门厅。\n△推开窗。'));
    const source=generatedOutline.map(e=>e.source).join('\n');
    // The persisted v8 value must not be calculated by the function under test.
    const signature=JSON.stringify([8,source,'小说','3D 漫剧','9:16',0,'story']);
    const snapshot={id:'4080',rev:52,title:'继续原范围',kind:'小说',style:'3D 漫剧',ratio:'9:16',
        source,signature,novelSplit:'story',planner:'',assets:[hall],episodes,generatedOutline,nextPart:15,totalParts:17,
        autoProduction:{status:'paused',episodeIds:episodes.slice(0,15).map(e=>e.id),currentEpisodeId:'e15',
            phase:'assets',stage:'assets',pauseBeforePrompts:true,concurrency:3,failures:[]}};
    const requests=[];
    const capture=async(system,user)=>{
        requests.push(JSON.parse(user.slice(user.indexOf('{'))));
        return {assets:[]};
    };
    const loaded=workbench(snapshot,capture,true);
    assert.equal(loaded.matches(),true);
    assert.equal(loaded.signature(),signature);
    assert.equal(loaded.resumableEpisodeIndex(),14);
    await loaded.resumeFullAuto();
    const saved=loaded.state(),record=saved.autoProduction;
    assert.equal(record.status,'paused',record.error);
    assert.equal(record.currentEpisodeId,'e15');
    assert.equal(record.pausedAtGate,'before-prompts');
    assert.equal(record.failures.length,0);
    assert.deepEqual([...loaded.prepareCalls],['e15']);
    assert.equal(requests.length,0,'原范围续跑不得重拆、重提或补资');
    assert.equal(saved.episodes[14].assetsConfirmed,true);
    assert.equal(saved.signature,signature);
    assert.deepEqual(JSON.parse(JSON.stringify(saved.episodes.slice(0,14))),episodes.slice(0,14));
    assert.deepEqual(JSON.parse(JSON.stringify(saved.assets)),[hall]);

    // Reopen the paused result and simulate only the new episode's model reply.
    const next=workbench(saved,capture,true);
    next.adapt(async({episode})=>{
        assert.equal(episode.id,'e16');
        return {script:'△端起面碗。',originalSource:episode.originalSource};
    });
    await next.plan('e16','scripts');
    await next.plan('e16','assets');
    assert.equal(requests.length,1);
    assert.equal(requests[0].episode.script,'△端起面碗。');
    assert.equal(requests[0].otherEpisodes.length,15);
    assert.equal(requests[0].otherEpisodes[12].script,'△第13天走进门厅。\n△推开窗。');
    assert.doesNotMatch(JSON.stringify(requests),/未改编小说|旧集小说原稿|已归档正文/u);
    assert.equal(next.matches(),true);
    assert.equal(next.state().signature,signature);
    assert.deepEqual(JSON.parse(JSON.stringify(next.state().episodes.slice(0,14))),episodes.slice(0,14));
    assert.deepEqual(JSON.parse(JSON.stringify(next.state().assets)),[hall]);
}
