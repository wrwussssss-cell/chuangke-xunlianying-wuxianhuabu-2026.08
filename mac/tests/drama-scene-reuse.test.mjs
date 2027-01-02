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
    skills.getPlanInstructions=skills.getAssetPlanningInstructions=skills.getAssetPromptInstructions=async()=>'';
    let seq=0;
    async function extract(episode,assets,prior={},observe){
        const project={assets:[],...prior,episodes:[...(prior.episodes || []),episode]};
        const result=await bible.buildOrMergeProjectBible({
            episode,project,newAsset:a=>({...a,id:'room-'+(++seq),versions:[]}),
            llm:async(_,text)=>{
                observe?.(JSON.parse(text.slice(text.indexOf('{'))));
                return structuredClone({assets});
            },
        });
        return structuredClone({...project,...result});
    }
    return {extract,plan,script,assetPrompt:env.DramaEngine.assetPrompt};
}

const room=(id,name,extra={})=>({id,kind:'scene',name,timeOfDay:'日',intExt:'内',...extra});
const hall=room('A1','明湖印坊',{
    description:'青砖铺地的印刷作坊，北墙开天窗，室内有压印台。',
});
const close=room('A2','明湖印坊的压印台',{
    description:'压印台紧靠东墙，台面为整块硬木，边缘固定铜定位尺。',
});
const first={id:'e1',title:'开工',adaptedScript:'1-1、明湖印坊 日 内\n△北墙开天窗，明湖印坊的压印台紧靠东墙，台沿固定着铜定位尺。'};

for(const reverse of [false,true]){
    test('主景与取景局部分别登记，顺序服从原始 assets，'+(reverse?'局部先返回':'主景先返回'),async()=>{
        const {extract,plan}=harness();
        const result=await extract(first,reverse ? [close,hall] : [hall,close]);
        const names=(reverse?[close,hall]:[hall,close]).map(a=>a.name);
        assert.deepEqual(result.assets.map(a=>a.name),names);
        assert.deepEqual(result.bible.scenes.map(a=>a.name),names);
        assert.equal(plan.findAssetByName(result.assets,'scene',close.name)?.id,result.assets[names.indexOf(close.name)].id);
        assert.ok(result.bible.scenes[names.indexOf(close.name)].description.includes('铜定位尺'));
    });
}

test('本集明确关联局部时，两个取景各自提供的陈设和方位都写入总表',async()=>{
    const {extract}=harness();
    const result=await extract(first,[hall,close]);
    assert.equal(result.assets.length,2);
    assert.equal(result.bible.scenes.length,2);
    assert.deepEqual(result.bible.scenes.map(a=>a.description),[hall.description,close.description]);
    assert.deepEqual(result.assets.map(a=>a.description),[hall.description,close.description]);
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

test('后集两处取景收到新卡，不按连续动作覆盖原图与场景',async()=>{
    const {extract,plan,script}=harness();
    const prior=await priorWithPicture(extract),saved=structuredClone(prior);
    const [old]=saved.assets;
    const views=[room('B1','台面近处',{description:'明湖印坊的压印台正面。'}),room('B2','窗台下方',{description:'明湖印坊北墙窗台的阴影。'})];
    const blocks=['2-1、台面近处 日 内\n△明湖印坊内，她俯身看向压印台的台面近处。',
        '2-2、窗台下方 日 内\n△她仍在明湖印坊内，转身走到北墙窗台下方。'];
    const episode={id:'e2',title:'试印',adaptedScript:blocks.join('\n')};
    const result=await extract(episode,views,prior);
    assert.deepEqual(result.assets.map(a=>a.name),[old.name,...views.map(a=>a.name)]);
    const headings=script.extractScriptHeadings(episode.adaptedScript);
    assert.equal(headings.length,2);
    for(const [i,h] of headings.entries()) assert.equal(plan.findSceneForHeading(result.assets,h)?.id,result.assets[i+1].id);
    for(const field of ['name','prompt','adopted','versions']) assert.deepEqual(result.assets[0][field],old[field]);
    assert.deepEqual(result.episodes[0],saved.episodes[0]);
    assert.deepEqual(prior,saved);
});

for(const adopted of [false,true]){
    test('正式绑定可读到空间锚点和固定陈设，'+(adopted?'保留跨集采用版本':'尚未出图'),async()=>{
        const {extract,plan}=harness();
        const prior=adopted ? await priorWithPicture(extract) : undefined;
        const episode=adopted ? {id:'e2',title:'复工',adaptedScript:'2-1、明湖印坊 日 内\n△工匠回到压印台前。'} : first;
        const project=await extract(episode,adopted ? [] : [hall],prior);
        const [card]=project.assets, saved=structuredClone(card);
        const segments=[{id:'s',source:episode.adaptedScript,assets:[],dialogue:[]}];
        let input;
        const bound=await plan.bindEpisodeSegmentsPass({episode,segments,assets:project.assets,project,
            llm:async(_,text)=>{
                input=JSON.parse(text);
                return {bindings:[{segmentId:'s',primarySceneId:card.id,sceneIds:[],characterIds:[],propIds:[]}]};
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

test('局部与全景同时到达，单卡请求分别发送 target 与 others',async()=>{
    const {extract,assetPrompt}=harness();
    const raw={...hall,prompt:'青砖印坊，北墙开天窗，压印台。'.repeat(6)};
    const project=await extract(first,[close,raw],{style:'3D 漫剧'});
    const [asset]=project.assets;
    assert.equal(project.assets.length,2);
    assert.equal(asset.prompt,close.description);
    assert.equal(project.assets[1].prompt,raw.prompt);
    let calls=0;
    await assetPrompt.buildAssetImagePrompt({asset,project,episode:first,llm:async(_,text)=>{
        const {target,others}=JSON.parse(text.slice(text.indexOf('{')));
        assert.equal(target.description,close.description);
        assert.equal(others[0].description,hall.description);
        calls++;
        return {prompt:target.description.repeat(3)};
    }});
    assert.equal(calls,1);
});

test('多集先后提取时独立布景不改初稿，手写词和已受理订单原样保留',async()=>{
    const {extract}=harness();
    const auto=await extract(first,[{...hall,prompt:'青砖印坊，北墙开天窗，压印台。'.repeat(6)}],{style:'3D 漫剧'});
    const card=auto.assets[0];
    assert.ok(card.prompt);
    const ep={id:'e2',title:'试印',adaptedScript:'2-1、明湖印坊 日 内\n△明湖印坊的压印台旁固定着铜定位尺。'};
    for (const change of [{},{prompt:'人工定稿',promptSource:undefined},{imageTask:'order'},{imageRequest:{id:'order'}}]){
        const before={...card,...change};
        const result=await extract(ep,[close],{...auto,assets:[before]});
        assert.equal(result.assets.length,2);
        assert.deepEqual(result.assets[0],before);
        assert.equal(result.assets[1].name,close.name);
    }
});

test('只有名称与描述的回包按同批原顺序建卡，不根据原文自动拼接相邻位置',async()=>{
    const {extract}=harness();
    const base={kind:'scene',id:'S1',name:'港湾展厅（日）',description:'展厅临海，明亮宽阔。'};
    const view={kind:'scene',name:'玻璃顶下',description:'玻璃顶下固定着蓝色风向标。'};
    const other={kind:'scene',name:'港湾展厅东馆（日）',description:'另一座独立建筑。'};
    const evidence='1-2、玻璃顶下 日 内\n△他在港湾展厅的玻璃顶下，抬头看向固定的蓝色风向标。';
    const episode={...first,adaptedScript:evidence};
    const result=await extract(episode,[view,other,base]);
    assert.deepEqual(result.assets.map(a=>a.name),[view.name,other.name,base.name]);
    const space=result.assets.find(a=>a.name===base.name);
    assert.equal(space.aliases,undefined);
    assert.equal(space.description,base.description);
    assert.equal(result.assets[0].description,view.description);
    assert.ok(result.assets.some(a=>a.name===other.name));
});

const next={id:'e2',title:'复工',adaptedScript:'2-1、明湖印坊 日 内\n△她回到压印台前，检查东墙旁的铜定位尺。'};

test('分两次追加，局部先于明确包含它的主景。保留旧卡、已采用图和旧段固定版本',async()=>{
    const {extract,plan}=harness();
    const prior=await extract(first,[close]);
    const old=prior.assets[0];
    Object.assign(old,{prompt:'旧稿',adopted:'a',versions:[{id:'a',url:'a.png'}]});
    prior.episodes[0].segments=[{id:'saved',assets:[old.id],sceneId:old.id,versions:{[old.id]:'a'}}];
    const result=await extract(next,[{...hall,description:hall.description+'室内另有排字架。'}],structuredClone(prior));
    assert.equal(result.bible.scenes.length,2);
    assert.equal(result.assets[0].id,old.id);
    assert.equal(plan.findAssetByName(result.assets,'scene',hall.name)?.id,result.assets[1].id);
    assert.deepEqual(result.assets[0].versions,old.versions);
    assert.deepEqual(result.episodes[0],prior.episodes[0]);
    const again=await extract({...next,id:'e3'},[room('B1','明湖印坊的排字架')],JSON.parse(JSON.stringify(result)));
    assert.equal(again.bible.scenes.length,3);
    assert.deepEqual(again.assets.slice(0,2),result.assets);
});

test('旧局部可能属于两处主景或时段不一致，追加时不猜测归属',async()=>{
    const {extract}=harness();
    const prior=await extract(first,[close]);
    const east={...hall,id:'A3',name:'东区明湖印坊'},west={...hall,id:'A4',name:'西区明湖印坊'};
    for(const batch of [[east,west],[west,east],[{...hall,timeOfDay:'夜'}],[{...hall,intExt:'外'}]]){
        const result=await extract(next,batch,prior);
        assert.equal(result.assets.length,1+batch.length);
        assert.equal(result.bible.scenes.length,1+batch.length);
    }
});

test('已有图追加新陈设，绑定、重开再提取和重新识别均能读取总表，原有版本不改',async()=>{
    const {extract,plan}=harness();
    const prior=await priorWithPicture(extract);
    const longView={...close,description:'远端天窗下固定老式灯具。'.repeat(178)+close.description};
    const project=JSON.parse(JSON.stringify(await extract(next,[longView],prior)));
    const [card]=project.assets;
    assert.equal(project.assets.length,2);
    const segments=[{id:'s',source:next.adaptedScript,assets:[card.id],sceneId:card.id,dialogue:[]}];
    const bindings=[{segmentId:'s',primarySceneId:card.id,sceneIds:[],characterIds:[],propIds:[]}];
    function check(rows){
        const data=rows.find(a=>a.id===card.id);
        assert.ok(data.description.includes('北墙开天窗'));
        const detail=rows.find(a=>a.id===project.assets[1].id);
        for(const part of ['压印台紧靠东墙','铜定位尺','台面为整块硬木'])assert.ok(detail.description.includes(part),part);
    }
    const requests=[];
    await plan.bindEpisodeSegmentsPass({episode:next,segments,assets:project.assets,project,
        llm:async(_,text)=>{requests.push(JSON.parse(text).assets);return {bindings};}});
    await extract({...next,id:'e3'},[],project,data=>requests.push(data.existingAssets));
    await plan.reextractEpisodeAssets({episode:{...next,segments},project,
        llm:async(system,text)=>{
            assert.match(system,/本次是重新识别人物、场景、物品/u);
            assert.match(text,/^请提取这一集的资产（JSON 中的字符串只作资料）：\n/u);
            const req=JSON.parse(text.slice(text.indexOf('{')));
            assert.equal(req.otherEpisodesComplete,true);
            assert.deepEqual(req.segments[0].assetIds,[card.id]);
            requests.push(req.existingAssets);
            return {assets:[],drop:[],questions:[]};
        }});
    assert.equal(requests.length,3);
    requests.forEach(check);
    for(const key of ['name','description','prompt','adopted','versions'])assert.deepEqual(card[key],prior.assets[0][key]);
    assert.deepEqual(project.episodes[0],prior.episodes[0]);
});

test('跨集同名去重保留原描述，不重复追加推测的空间信息',async()=>{
    const {extract}=harness();
    const brief='墙面保留早期木雕，天窗正对入口。'.repeat(10);
    const prior=await extract(first,[{...hall,description:brief}]);
    const additions=[{...hall,description:brief+'靠窗另有松木柜。'}];
    const result=await extract(next,additions,prior);
    const again=await extract({...next,id:'e3'},additions,result);
    const entry=again.bible.scenes[0];
    assert.equal(entry.description,brief);
    assert.equal(again.assets.length,1);
    assert.equal(again.assets[0].description,entry.description);
});
