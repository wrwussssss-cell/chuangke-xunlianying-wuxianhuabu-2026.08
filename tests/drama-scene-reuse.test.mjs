import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

function harness(){
    const env=vm.createContext({});
    for(const name of ['aifisher-core','engine-skills','engine-script','engine-plan','engine-bible','engine-cast-continuity','engine-asset-prompt']){
        const url=new URL('../static/js/drama-engine/'+name+'.js',import.meta.url);
        vm.runInContext(readFileSync(url,'utf8'),env,{filename:name});
    }
    const {bible,plan,skills,script}=env.DramaEngine;
    skills.getAssetPlanningInstructions=skills.getAssetPromptInstructions=async()=>'';
    let seq=0;
    async function extract(episode,assets,assetLinks=[],prior={}){
        const project={assets:[],...prior,episodes:[...(prior.episodes || []),episode]};
        const result=await bible.buildOrMergeProjectBible({
            episode,project,newAsset:a=>({...a,id:'room-'+(++seq),versions:[]}),
            llm:async()=>structuredClone({assets,assetLinks}),
        });
        return structuredClone({...project,...result});
    }
    return {extract,plan,script,assetPrompt:env.DramaEngine.assetPrompt};
}

const room=(id,name,extra={})=>({id,kind:'scene',name,timeOfDay:'日',intExt:'内',...extra});
const hall=room('A1','明湖印坊',{
    description:'青砖铺地的印刷作坊。',inventory:['压印台'],spatialAnchors:'北墙开天窗',
});
const close=room('A2','明湖印坊的压印台',{
    description:'台面为整块硬木。',inventory:['铜定位尺'],spatialAnchors:'压印台紧靠东墙',
});
const first={id:'e1',title:'开工',adaptedScript:'1-1、明湖印坊 日 内\n△北墙开天窗，明湖印坊的压印台紧靠东墙，台沿固定着铜定位尺。'};
const link=(assetId,name,evidence)=>({kind:'scene',assetId,name,evidence});

for(const reverse of [false,true]){
    test('库存明确的局部与主景共用一张卡，'+(reverse?'局部先返回':'主景先返回'),async()=>{
        const {extract,plan}=harness();
        const result=await extract(first,reverse ? [close,hall] : [hall,close]);
        assert.deepEqual(result.assets.map(a=>a.name),[hall.name]);
        assert.deepEqual(result.bible.scenes.map(a=>a.name),[hall.name]);
        assert.equal(plan.findAssetByName(result.assets,'scene',close.name)?.id,result.assets[0].id);
        assert.ok(result.bible.scenes[0].inventory.includes('铜定位尺'));
    });
}

test('本集明确关联局部时，两个取景各自提供的陈设和方位都写入总表',async()=>{
    const {extract}=harness();
    const result=await extract(first,[hall,close],[link(hall.id,close.name,first.adaptedScript)]);
    assert.equal(result.assets.length,1);
    assert.equal(result.bible.scenes.length,1);
    const entry=result.bible.scenes[0];
    assert.deepEqual(new Set(entry.inventory),new Set(['压印台','铜定位尺']));
    assert.match(entry.spatialAnchors,/北墙开天窗/u);
    assert.match(entry.spatialAnchors,/压印台紧靠东墙/u);
});

test('同建筑中的独立房间和不同时段保留不同场景',async()=>{
    const {extract}=harness();
    const episode={...first,adaptedScript:first.adaptedScript+
        '\n1-2、明湖印坊的储墨间 日 内\n△她推开隔门走进储墨间。\n1-3、明湖印坊 夜 内\n△窗外天已黑。'};
    const store=room('A3','明湖印坊的储墨间');
    const night=room('A4','明湖印坊（夜）',{timeOfDay:'夜'});
    const result=await extract(episode,[hall,store,night]);
    assert.deepEqual(result.assets.map(a=>a.name).sort(),[hall.name,store.name,night.name].sort());
    assert.equal(new Set(result.assets.map(a=>a.id)).size,3);
});

test('两处主景都有相同陈设，无法唯一认领局部时不按先后选边',async()=>{
    const {extract}=harness();
    const east={...hall,id:'A3',name:'东区明湖印坊'},west={...hall,id:'A4',name:'西区明湖印坊'};
    for(const rows of [[east,west,close],[west,east,close]]){
        const result=await extract(first,rows);
        assert.deepEqual(result.assets.map(a=>a.name).sort(),[east.name,west.name,close.name].sort());
        assert.ok(result.assets.every(a=>!a.aliases?.includes(close.name)));
    }
});

async function priorWithPicture(extract){
    const prior=await extract(first,[hall]);
    const [card]=prior.assets;
    Object.assign(card,{prompt:'保留的手写画面',adopted:'v2',versions:[
        {id:'v1',url:'old.png'},{id:'v2',url:'current.png',photoLayout:'东墙下方为工作台',photoLayoutUrl:'current.png'},
    ]});
    prior.episodes[0].segments=[{id:'saved',assets:[card.id],sceneId:card.id,versions:{[card.id]:'v1'}}];
    return prior;
}

test('后集两处取景分别有独立场头和连续动作证据时，均可复用前集原图与场景',async()=>{
    const {extract,plan,script}=harness();
    const prior=await priorWithPicture(extract),saved=structuredClone(prior);
    const [old]=saved.assets;
    const views=[room('B1','台面近处'),room('B2','窗台下方')];
    const blocks=['2-1、台面近处 日 内\n△明湖印坊内，她俯身看向压印台的台面近处。',
        '2-2、窗台下方 日 内\n△她仍在明湖印坊内，转身走到北墙窗台下方。'];
    const episode={id:'e2',title:'试印',adaptedScript:blocks.join('\n')};
    const links=views.map((v,i)=>link(old.id,v.name,blocks[i]));
    const result=await extract(episode,views,links,prior);
    assert.deepEqual(result.assets.map(a=>a.id),[old.id]);
    const headings=script.extractScriptHeadings(episode.adaptedScript);
    assert.equal(headings.length,2);
    for(const h of headings) assert.equal(plan.findSceneForHeading(result.assets,h)?.id,old.id);
    for(const field of ['name','prompt','adopted','versions']) assert.deepEqual(result.assets[0][field],old[field]);
    assert.deepEqual(result.episodes[0],saved.episodes[0]);
    assert.deepEqual(prior,saved);
});

for(const adopted of [false,true]){
    test('正式绑定可读到空间锚点和固定陈设，'+(adopted?'保留跨集采用版本':'尚未出图'),async()=>{
        const {extract,plan}=harness();
        const prior=adopted ? await priorWithPicture(extract) : undefined;
        const episode=adopted ? {id:'e2',title:'复工',adaptedScript:'2-1、明湖印坊 日 内\n△工匠回到压印台前。'} : first;
        const project=await extract(episode,adopted ? [] : [hall],[],prior);
        const [card]=project.assets, saved=structuredClone(card);
        const segments=[{id:'s',source:episode.adaptedScript,assets:[],dialogue:[]}];
        let input;
        const bound=await plan.bindEpisodeSegmentsPass({episode,segments,assets:project.assets,project,
            llm:async(_,text)=>{
                input=JSON.parse(text);
                return {bindings:[{segmentId:'s',primarySceneId:card.id,sceneIds:[card.id]}]};
            }});
        assert.equal(input.operation,'bind-segment-assets');
        const {description}=input.assets.find(a=>a.id===card.id);
        assert.match(description,/北墙开天窗/u);
        assert.match(description,/压印台/u);
        assert.equal(bound[0].sceneId,card.id);
        assert.deepEqual([...bound[0].assets],[card.id]);
        assert.deepEqual(card,saved);
        if(adopted) assert.deepEqual(card.versions,prior.assets[0].versions);
    });
}

test('局部与全景同时到达，首次出图的单卡请求取得合并资料，不能只拿局部旧词',async()=>{
    const {extract,assetPrompt}=harness();
    const raw={...hall,prompt:'青砖印坊，北墙开天窗，压印台。'.repeat(6)};
    const project=await extract(first,[close,raw],[],{style:'3D 漫剧'});
    const [asset]=project.assets;
    assert.equal(project.assets.length,1);
    assert.ok(!asset.prompt);
    let calls=0;
    await assetPrompt.buildAssetImagePrompt({asset,project,episode:first,llm:async(_,text)=>{
        const {target}=JSON.parse(text.slice(text.indexOf('{')));
        for(const key of ['北墙开天窗','压印台紧靠东墙','铜定位尺','台面为整块硬木'])assert.ok(target.description.includes(key),key);
        calls++;
        return {prompt:target.description.repeat(3)};
    }});
    assert.equal(calls,1);
});

test('多集先后提取时补充布景只更新未出图的自动初稿。手写词和已受理订单原样保留',async()=>{
    const {extract}=harness();
    const auto=await extract(first,[{...hall,prompt:'青砖印坊，北墙开天窗，压印台。'.repeat(6)}],[],{style:'3D 漫剧'});
    const card=auto.assets[0];
    assert.ok(card.prompt);
    const ep={id:'e2',title:'试印',adaptedScript:'2-1、明湖印坊 日 内\n△明湖印坊的压印台旁固定着铜定位尺。'};
    for (const change of [{},{prompt:'人工定稿',promptSource:undefined},{imageTask:'order'},{imageRequest:{id:'order'}}]){
        const before={...card,...change};
        const result=await extract(ep,[close],[],{...auto,assets:[before]});
        assert.equal(result.assets.length,1);
        assert.equal(result.assets[0].id,card.id);
        assert.equal(result.assets[0].prompt,Object.keys(change).length ? before.prompt : '');
    }
});

test('只有名称与描述的回包也能经同批原文关联复用。无独立证据的相邻位置不并入',async()=>{
    const {extract}=harness();
    const base={kind:'scene',id:'S1',name:'港湾展厅（日）',description:'展厅临海，明亮宽阔。'};
    const view={kind:'scene',name:'玻璃顶下',description:'玻璃顶下固定着蓝色风向标。'};
    const other={kind:'scene',name:'港湾展厅东馆（日）',description:'另一座独立建筑。'};
    const evidence='1-2、玻璃顶下 日 内\n△他在港湾展厅的玻璃顶下，抬头看向固定的蓝色风向标。';
    const episode={...first,adaptedScript:evidence};
    const result=await extract(episode,[view,other,base],[link('S1',view.name,evidence)]);
    assert.equal(result.assets.length,2);
    const space=result.assets.find(a=>a.name===base.name);
    assert.ok(space.aliases.includes(view.name));
    assert.match(space.description,/蓝色风向标/u);
    assert.ok(result.assets.some(a=>a.name===other.name));
});
