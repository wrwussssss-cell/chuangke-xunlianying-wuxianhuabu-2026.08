import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../static/js/'+file,import.meta.url),'utf8');
const script = read('drama-studio.js');
const entry = /\binit\(\);\s*\}\)\(\);\s*$/u;
assert.match(script,entry);

// Execute the real cast review dialog, state transition and queue filter. No media provider is called.
function session({source='少女真名是林夏。',decision='pause',saved}={}){
    const initial = saved || {id:'sample',title:'测试',planner:'offline',style:'真人写实',assets:[
        {id:'prior',kind:'character',name:'少女',description:'身份未明，站在大厅入口。',gender:'女',voice:'柔和、语速偏慢',voiceAudio:{url:'/assets/input/a.wav'},
            versions:[{id:'adopted',url:'/assets/output/a.png',sourceKind:'generated',style:'真人写实'}],adopted:'adopted'},
        {id:'new',kind:'character',name:'林夏',gender:'女',description:'穿深色短外套的年轻女子',voice:'待核对',versions:[]},
        {id:'scene',kind:'scene',name:'大厅',versions:[]},
    ],episodes:[
        {id:'first',title:'前集',confirmed:true,segments:[{id:'a',assets:['prior'],outputs:[{id:'saved'}]}]},
        {id:'next',title:'后集',confirmed:true,segments:[{id:'b',assets:['new','scene'],source,dialogue:[],outputs:[]}]},
    ]};
    const elements = new Map(), reviews = [], batches = [];
    const createElement = tag => ({tag,style:{},children:[],append(...items){this.children.push(...items);},
        replaceChildren(...items){this.children=items;}});
    class Option {
        constructor(text,value){this.textContent=text;this.value=value;}
    }
    const getElementById = id => {
        if(!elements.has(id)) elements.set(id,{...createElement('div'),value:initial[id] || ''});
        return elements.get(id);
    };
    const dialog=getElementById('castReviewDialog');
    dialog.close=()=>{dialog.open=false;};
    dialog.showModal=()=>{
        dialog.open=true;
        reviews.push(getElementById('castHeading').textContent);
        if(decision==='pause') return getElementById('castPause').onclick();
        if(decision==='different') return getElementById('castDifferent').onclick();
        const buttons=getElementById('castCards').children.flatMap(c=>c.children).filter(n=>n.tag==='button');
        if(decision==='text'){
            const useText=buttons.find(n=>n.textContent.includes('不用图')&&!n.disabled);
            assert.ok(useText,'人物关系待核对时可直接选择文字描述');
            return useText.onclick();
        }
        const same=buttons.find(n=>n.textContent.includes('定妆图')&&!n.disabled);
        assert.ok(same,'同一人应可选择上集定妆图');
        same.onclick();
    };
    const auditDialog=getElementById('assetReviewDialog');
    auditDialog.close=()=>{auditDialog.open=false;};
    auditDialog.showModal=()=>{
        auditDialog.open=true;
        const controls=[];
        function collect(node){
            if(node.tag==='select') controls.push(node);
            for(const child of node.children || []) collect(child);
        }
        collect(getElementById('assetReviewBody'));
        assert.ok(controls.length);
        for(const select of controls){
            const item=select.children.find(o=>o.value==='text-only');
            assert.match(item.textContent,/Shot/u);
            select.value=item.value;
        }
        getElementById('assetReviewConfirm').onclick();
    };
    const api=runInNewContext(read('drama-engine/engine-skills.js')+'\n'+read('drama-engine/engine-cast-continuity.js')+'\n'+script.replace(entry,`
        project=initial; activeEpisode='next'; activeAsset='new';
        commit=next=>{ project=next; };
        renderFullAutoStatus=renderAssets=message=show=()=>{};
        chooseEpisode=id=>{ activeEpisode=id; };
        syncProjectBibleWorkspace=async()=>{};
        prepareEpisodeAssets=async()=>[];
        draftChanged=assetDirty=()=>false;
        effectiveConfig=()=>({providerKind:'api'});
        dispatchAssetImages=async(ep,queue)=>{
            batches.push(queue.map(a=>a.id).join(','));
            return {completed:queue.length,failures:[]};
        };
        return {
            batch:batchAssetImages,
            single:generateImage,
            toggle:toggleTextReference,
            needsPrompt:()=>needsAutoAssetPrompt(selectedAsset()),
            missing:()=>missingReferences().map(a=>a.id),
            references:seg=>referencesFor(seg,false),
            audit:()=>auditEpisodeAssetsForReview().warnings,
            inspect:manualAuditEpisodeAssets,
            runImage:id=>generateAssetReference(project.assets.find(a=>a.id===id),selectedEpisode()),
            picture:a=>window.DramaEngine.castContinuity.picture(a),
            review:()=>resolveEpisodeCast(selectedEpisode()),
            queue:()=>confirmedImageQueue(selectedEpisode()).map(a=>a.id),
            auto:()=>runFullAuto(['next'],1,{reviewSuspicious:false,pauseBeforePrompts:false}),
            state:()=>project
        };
    })();`),{initial,Option,window:{},document:{getElementById,createElement},location:{hash:''},batches,
        crypto:{randomUUID:()=>'inherited-id'},setTimeout(){}});
    return {...api,reviews,batches};
}

test('明确揭名自动沿用上集图片和声线，批量生图仅派发缺图场景，再次核对不新增人物版本',async()=>{
    const h=session();
    const first=JSON.stringify(h.state().episodes[0]);
    assert.deepEqual([...h.queue()],['new','scene']);
    await h.batch();
    assert.deepEqual(h.batches,['scene']);
    assert.deepEqual(h.reviews,[]);
    assert.equal(await h.review(),true);
    const [prior,next]=h.state().assets;
    assert.equal(next.castLink.sourceId,prior.id);
    assert.equal(next.versions.length,1);
    assert.equal(next.versions[0].url,prior.versions[0].url);
    assert.equal(next.adopted,next.versions[0].id);
    assert.equal(next.voice,prior.voice);
    assert.equal(next.voiceAudio.url,prior.voiceAudio.url);
    assert.equal(JSON.stringify(h.state().episodes[0]),first);
    assert.deepEqual([...h.queue()],['scene']);
});

test('身份不明时中止批量派发，保留未采用的人物资产并允许再次核对',async()=>{
    const h=session({source:'林夏站在门口。'});
    await h.batch();
    assert.equal(h.reviews.length,1);
    assert.deepEqual(h.batches,[]);
    assert.equal(h.state().assets[1].castLink,undefined);
    assert.equal(await h.review(),false);
    assert.equal(h.reviews.length,2);
});

test('没有待核身份线索时，仅凭旧称呼和相邻集出场不能强行认人',async()=>{
    const saved=JSON.parse(JSON.stringify(session({source:'林夏站在门口。'}).state()));
    delete saved.assets[0].description;
    const h=session({saved});
    await h.batch();
    assert.deepEqual(h.reviews,[]);
    assert.deepEqual(h.batches,['new,scene']);
    assert.equal(h.state().assets[1].castLink,undefined);
});

test('人工确认同一人或不同人后，下一次核对均沿用用户决定',async()=>{
    for(const decision of ['same','different']){
        const h=session({source:'林夏站在门口。',decision});
        await h.batch();
        assert.deepEqual(h.batches,[decision==='same'?'scene':'new,scene']);
        assert.equal(await h.review(),true);
        assert.equal(h.reviews.length,1);
    }
});

test('跨集确认可直接选文字，保存回读后不再派图、追问或要求图片提示词',async()=>{
    const h=session({source:'林夏站在门口。',decision:'text'});
    const past=JSON.stringify(h.state().episodes[0]);
    await h.batch();
    assert.equal(h.reviews.length,1);
    assert.deepEqual(h.batches,['scene']);
    const role=h.state().assets[1];
    assert.equal(role.referenceMode,'text');
    assert.equal(role.castLink,undefined);
    assert.equal(role.castDistinct,undefined);
    assert.equal(role.voice,'待核对');
    const resumed=session({saved:JSON.parse(JSON.stringify(h.state()))});
    assert.equal(await resumed.review(),true);
    assert.equal(resumed.needsPrompt(),false);
    assert.deepEqual([...resumed.missing()],['scene']);
    await resumed.batch();
    assert.deepEqual(resumed.batches,['scene']);
    assert.deepEqual(resumed.reviews,[]);
    assert.equal(JSON.stringify(resumed.state().episodes[0]),past);
    resumed.toggle();
    assert.deepEqual([...resumed.queue()],['new','scene']);
    assert.equal(await resumed.review(),false,'恢复图片后允许重新确认身份');
});

test('单张生图中选择文字立即停止，保留原图与段落已有的固定版本',async()=>{
    const h=session({source:'林夏站在门口。',decision:'text'});
    await h.single();
    const role=h.state().assets[1];
    assert.equal(role.referenceMode,'text');
    assert.equal(role.imageRequest,undefined);
    const saved=JSON.parse(JSON.stringify(h.state()));
    const photo={id:'fixed',url:'/assets/input/current.png',sourceKind:'upload'};
    Object.assign(saved.assets[1],{versions:[photo],adopted:'fixed'});
    const next=session({saved});
    const seg={assets:['new']};
    assert.deepEqual([...next.references(seg)],[]);
    assert.equal(next.references({...seg,versions:{new:'fixed'}})[0].version,'fixed');
    assert.equal(next.picture(next.state().assets[1]),null);
    next.toggle();
    assert.equal(next.picture(next.state().assets[1]).id,'fixed');
    assert.equal(next.references(seg)[0].version,'fixed');
});

test('已改用文字的前集人物不向下一集自动传递旧图',async()=>{
    const saved=JSON.parse(JSON.stringify(session().state()));
    saved.assets[0].referenceMode='text';
    const next=session({saved});
    await next.batch();
    assert.equal(next.reviews.length,1);
    assert.deepEqual(next.batches,[]);
    assert.equal(next.state().assets[1].adopted,undefined);
    assert.equal(next.state().assets[0].versions.length,1);
});

test('体检改用文字后不再提示重复项，旧生图请求留待核对且不重发',async()=>{
    const saved=JSON.parse(JSON.stringify(session().state()));
    saved.assets.push(...['cup','other'].map(id=>({id,name:'纸杯',kind:'prop',description:'白色纸杯',versions:[]})));
    const seg=saved.episodes[1].segments[0];
    seg.assets=['cup','other'];
    seg.source='△两个纸杯并排放着。';
    const h=session({saved});
    assert.equal(h.audit().length,1);
    await h.inspect();
    assert.equal(h.audit().length,0);
    assert.deepEqual([...h.queue()],['cup']);
    const restored=JSON.parse(JSON.stringify(h.state()));
    const role=restored.assets.find(a=>a.id==='other');
    assert.equal(role.referenceMode,'text');
    role.imageRequest={key:'old',mapping:{providerKind:'api'}};
    const resumed=session({saved:restored});
    assert.equal(await resumed.runImage('other'),false);
    assert.equal(resumed.state().assets.find(a=>a.id==='other').imageRequest.key,'old');
    assert.deepEqual([...resumed.queue()],['cup']);
    assert.deepEqual(seg.assets,['cup','other']);
});

function loadPlan(){
    const engine=runInNewContext(['engine-skills','engine-script','engine-plan','engine-bible']
        .map(name=>read('drama-engine/'+name+'.js')).join('\n')+'\nwindow.DramaEngine',{window:{}});
    engine.skills.getPlanInstructions=async()=>'';
    return engine;
}

test('本集重新识别保留明确选文字的角色，仅清掉未使用的误建卡片',async()=>{
    const {plan}=loadPlan();
    const episode={id:'now',title:'值班室',segments:[{id:'s1',source:'△门卫看向车窗。',assets:['guard','old']}]};
    const project={episodes:[episode],assets:[
        {id:'guard',name:'门卫',kind:'character',referenceMode:'text',description:'穿雨衣的值班人员',versions:[]},
        {id:'old',name:'误拆物件',kind:'prop',versions:[]},
    ]};
    const result=await plan.reextractEpisodeAssets({project,episode,llm:async()=>({
        assets:{characters:[],scenes:[],props:[]},drop:['guard','old'],questions:[],
        bindings:[{segmentId:'s1',scene:null,scenes:[],characters:['门卫'],props:[]}],
    })});
    assert.deepEqual([...result.droppedAssetIds],['old']);
    assert.equal(result.assets.find(a=>a.id==='guard').referenceMode,'text');
    assert.deepEqual([...result.segments[0].assets],['guard']);
});

test('文字人物及道具不挤占 6/8 张图位，缺图和固定版本仍计数，保留同镜人数核对',async()=>{
    const {plan}=loadPlan();
    for(const limit of [6,8]){
        const guard={id:'g',name:'警卫',kind:'character',referenceMode:'text'};
        const hall={id:'h',name:'大厅',kind:'scene'};
        const props=Array.from({length:limit},(_,i)=>({id:'p'+i,name:'证物'+i,kind:'prop'}));
        const cup={id:'cup',name:'水杯',kind:'prop',referenceMode:'text'};
        const assets=[guard,hall,...props,cup];
        const bind=async versions=>{
            const warnings=[];
            const [bound]=await plan.bindEpisodeSegmentsPass({assets,referenceLimit:limit,
                segments:[{id:'s',assets:[],versions,source:'△警卫看向大厅的证物。'}],
                onQuestions:rows=>warnings.push(...rows),llm:async()=>({bindings:[{
                    segmentId:'s',primarySceneId:'h',sceneIds:[],characterIds:['g'],propIds:[...props.map(a=>a.id),'cup'],
                }]})});
            return {warnings,ids:[...bound.assets]};
        };
        const plain=await bind();
        assert.deepEqual(plain.ids,['g','h',...props.slice(0,-1).map(a=>a.id),'cup']);
        assert.ok(plain.warnings.some(w=>w.includes(props.at(-1).name)&&!w.includes('水杯')));
        const pinned=await bind({g:'v1'});
        assert.deepEqual(pinned.ids,['g','h',...props.slice(0,-2).map(a=>a.id),'cup']);
    }
    const actors=Array.from('甲乙丙丁戊己',id=>({id,name:'队员'+id,kind:'character',referenceMode:'text'}));
    const warnings=[];
    await plan.bindEpisodeSegmentsPass({assets:actors,segments:[{id:'s',assets:[],source:'△全员进场。'}],
        onQuestions:rows=>warnings.push(...rows),llm:async()=>({bindings:[{
            segmentId:'s',primarySceneId:null,sceneIds:[],characterIds:actors.map(a=>a.id),propIds:[],
        }]})});
    assert.ok(warnings.some(text=>text.includes('人物超过 5 个')));
});

test('同场合段按 6 项实际引用判断，旧稿动作补查仍允许额外文字道具',()=>{
    const {plan,script}=loadPlan();
    const assets=[{id:'h',name:'展厅',kind:'scene'},...Array.from({length:5},(_,i)=>({id:'p'+i,name:'画作'+i,kind:'prop'}))];
    const ids=assets.map(a=>a.id);
    assets.push({id:'c',name:'门票',kind:'prop',referenceMode:'text'});
    const segments=[{lines:script.parseScriptLines('△灯亮。'),assetIds:ids},{lines:script.parseScriptLines('△门票落地。'),assetIds:['h','c']}];
    const groups=plan.planStudioBeatGroups(segments,assets);
    assert.equal(groups.length,2);
    assert.match(groups[1].reason,/6 项参考资产/u);
    assert.equal(plan.planStudioBeatGroups([{...segments[0],assetIds:ids.slice(0,-1)},segments[1]],assets).length,1);
    // 旧稿没有提供绑定清单，动作行补查六张图后仍可登记文字描述。
    const action='△画作0、画作1、画作2、画作3、画作4旁，门票落地。';
    const bind=()=>[...plan.bindSegmentAssets({scene:'展厅'},[],assets,action).assets];
    assert.deepEqual(bind(),[...ids,'c']);
    assets.at(-1).referenceMode='image';
    assert.equal(plan.planStudioBeatGroups(segments,assets).length,2);
    assert.deepEqual(bind(),ids);
});

test('关闭普通可疑资产复核时，跨集身份未确认仍暂停全自动且不派单',async()=>{
    const h=session({source:'林夏站在门口。'});
    await h.auto();
    const record=h.state().autoProduction;
    assert.equal(record.reviewSuspicious,false);
    assert.equal(record.status,'paused',JSON.stringify(record.failures));
    assert.equal(record.failures.length,0);
    assert.equal(h.reviews.length,1);
    assert.deepEqual(h.batches,[]);
    assert.deepEqual([...record.episodeIds],['next']);
});
