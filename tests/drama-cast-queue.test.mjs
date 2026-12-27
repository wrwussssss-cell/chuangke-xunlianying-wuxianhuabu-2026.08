import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../static/js/'+file,import.meta.url),'utf8');
const script = read('drama-studio.js');
const entry = /\binit\(\);\s*\}\)\(\);\s*$/u;
assert.match(script,entry);

// Execute the real cast review dialog, state transition and queue filter. No media provider is called.
function session({source='少女真名是林夏。',decision='pause'}={}){
    const initial = {id:'sample',title:'测试',planner:'offline',style:'真人写实',assets:[
        {id:'prior',kind:'character',name:'少女',gender:'女',voice:'柔和、语速偏慢',voiceAudio:{url:'/assets/input/a.wav'},
            versions:[{id:'adopted',url:'/assets/output/a.png',sourceKind:'generated',style:'真人写实'}],adopted:'adopted'},
        {id:'new',kind:'character',name:'林夏',gender:'女',voice:'待核对',versions:[]},
        {id:'scene',kind:'scene',name:'大厅',versions:[]},
    ],episodes:[
        {id:'first',title:'前集',confirmed:true,segments:[{id:'a',assets:['prior'],outputs:[{id:'saved'}]}]},
        {id:'next',title:'后集',confirmed:true,segments:[{id:'b',assets:['new','scene'],source,dialogue:[],outputs:[]}]},
    ]};
    const elements = new Map(), reviews = [], batches = [];
    const createElement = tag => ({tag,children:[],append(...items){this.children.push(...items);},
        replaceChildren(...items){this.children=items;}});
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
        const same=buttons.find(n=>n.textContent.includes('定妆图')&&!n.disabled);
        assert.ok(same,'同一人应可选择上集定妆图');
        same.onclick();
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
            review:()=>resolveEpisodeCast(selectedEpisode()),
            queue:()=>confirmedImageQueue(selectedEpisode()).map(a=>a.id),
            auto:()=>runFullAuto(['next'],1,{reviewSuspicious:false,pauseBeforePrompts:false}),
            state:()=>project
        };
    })();`),{initial,window:{},document:{getElementById,createElement},location:{hash:''},batches,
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

test('人工确认同一人或不同人后，下一次核对均沿用用户决定',async()=>{
    for(const decision of ['same','different']){
        const h=session({source:'林夏站在门口。',decision});
        await h.batch();
        assert.deepEqual(h.batches,[decision==='same'?'scene':'new,scene']);
        assert.equal(await h.review(),true);
        assert.equal(h.reviews.length,1);
    }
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
