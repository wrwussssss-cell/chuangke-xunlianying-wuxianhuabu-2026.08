import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {sandbox} from '../drama-system-capture.mjs';

const studio=readFileSync(new URL('../../static/js/drama-studio.js',import.meta.url),'utf8');

function workbench(project,respond){
    const {context,loaded}=sandbox();
    Object.assign(context,{initial:project,respond,loaded,crypto:{randomUUID},
        location:{hash:''},document:{getElementById:()=>({value:''})}});
    return vm.runInContext(studio.replace(/\binit\(\);\s*\}\)\(\);\s*$/u,[
        'project=initial;activeEpisode=initial.episodes.at(-1).id;',
        'commit=next=>{project=next;};message=renderPlan=refreshActions=()=>{};',
        'syncProjectBibleWorkspace=async()=>{};llm=respond;',
        'composer=()=>project;matchesPlan=()=>true;draftChanged=()=>false;renderProjectContext=rememberEpisode=()=>{};',
        'refreshUnstartedScript=async outline=>({outline,changed:new Map()});',
        'config={image:{providerKind:"comfyui",mode:"drama-auto-3way",routes:{',
        'character3d:{providerKind:"gpt-image"},characterLive:{providerKind:"comfyui"},sceneProp:{providerKind:"api"}}}};',
        'return {state:()=>project,labels:i=>assetReuseLabels(project.episodes[i]),routes:studioAssetRouteOptions,withAsset,',
        'prepare:opts=>prepareEpisodeAssets(selectedEpisode(),opts),pending:segmentAssetRecognitionNeeded,loaded,appendProjectEpisode,',
        'appendBatch:source=>{episodeCuts=async()=>[0,1].map(i=>({title:"后续"+i,source:source.slice(i*800,i*800+800)}));',
        'return appendProjectEpisodesBatch({source,splitMode:"auto"});},',
        'plan:(id,phase,division)=>{if(division)cleanEngine().plan.planEpisodeAndAssets=async()=>division;',
        'return analyze(true,[id],null,false,null,phase);}};})();',
    ].join('\n')),context);
}

export async function verifyF12Workbench(){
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
    assert.deepEqual(calls[0].segments,[{id:'c',sourceText:script,assetIds:[],missingAssets:[gap],generating:false}]);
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
