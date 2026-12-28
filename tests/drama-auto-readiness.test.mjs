import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import assert from 'node:assert/strict';
const read = name=>readFileSync(new URL('../static/js/'+name,import.meta.url),'utf8');
const studio = read('drama-studio.js');
const asset = (id,patch={})=>({id,name:id,kind:'scene',prompt:'有效提示词',versions:[],...patch});
const part = (id,sceneId,patch={})=>({id,title:id,source:id,seconds:10,assets:[sceneId],sceneId,versions:{},outputs:[],...patch});
function fixture(segments,assets,opts={}){
    const events=[];
    const data={id:'p',title:'新项目',planner:'m',style:'3D 漫剧',ratio:'9:16',assets,
        episodes:[{id:'episode',title:'自然分段',confirmed:true,partsDone:1,partsTotal:1,segments}]};
    if(opts.prior) data.autoProduction=opts.prior;
    const fields = {};
    const context={window:{},location:{hash:''},events,opts,data,setTimeout:()=>{},
        document:{getElementById:id=>fields[id]??={value:data[id] || ''}}};
    fields.autoReviewSuspicious={checked:Boolean(opts.review)};
    for(const mod of ['aifisher-core','engine-script'])runInNewContext(read('drama-engine/'+mod+'.js'),context);
    const use = studio.replace(/\binit\(\);\s*\}\)\(\);\s*$/u,`
        project=data;activeEpisode='episode';stage='script';autoUserBrowsing=true;
        commit=next=>{project=next;};
        const ep=()=>project.episodes[0];
        message=renderAutoNow=renderAutoRun=renderFullAutoStatus=renderAssetImageStates=renderAssets=
            renderSegments=show=chooseEpisode=()=>{};
        draftChanged=promptChanged=videoWorkFor=()=>false;
        fullAutoNeedsVideo=s=>!s.outputs.length;
        segmentAssetsReady=(ep,s)=>s.assets.every(id=>activeVersion(project.assets.find(a=>a.id===id)));
        effectiveConfig=kind=>({providerKind:opts.comfy && kind==='image'?'comfyui':'api',providerId:kind});
        freeComfyuiMemory=async()=>{events.push('release');return {ok:true};};
        fitAutomaticTransition=s=>s;
        autoReviewHandler=async()=>{events.push('gate');return {action:opts.pause?'pause':'continue'};};
        setAssetImageState=()=>{};
        generateAssetReference=async a=>{
            events.push('start:'+a.id);
            await opts.image?.(a.id);
            const version={id:'v',url:'/assets/'+a.id+'.png',style:project.style};
            project={...project,assets:project.assets.map(x=>x.id!==a.id?x:{...x,versions:[version],adopted:version.id})};
            events.push('ready:'+a.id);
        };
        writePrompt=async s=>{
            events.push('write:'+s.id);
            const index=ep().segments.findIndex(x=>x.id===s.id);
            if(index && s.sceneId===ep().segments[index-1].sceneId && !ep().segments[index-1].prompt) throw Error('上段未落稿');
            ep().segments[index]={...s,prompt:'已保存'};
        };
        generateVideo=async s=>{
            events.push((s.requestKey||s.task?'recover:':'video:')+s.id);
            if(!(opts.stale && (s.requestKey || s.task))) s.outputs.push({id:'ok',url:'/output/result.mp4'});s.requestKey=null;s.task=null;
        };
        return {productionReviewSummary,mergePlanningAssets,early:(script,known=[])=>earlyImageAssets(new Set(known),script).map(a=>a.id),
            state:()=>project,run:(options={})=>runFullAuto(['episode'],3,{pauseBeforePrompts:false,...options})};
    })();`);
    return {...runInNewContext(use,context),events};
}
const turn=()=>new Promise(r=>setImmediate(r));
test('拆段快照不会覆盖采用图、任务号、补充字段或任务清除',()=>{
    const h=fixture([],[]);
    const a=asset('a',{imageRequest:{key:'k'}}), b=asset('b'), c=asset('c');
    const live=[{...a,imageRequest:null,imageTask:{id:'job'}},{...b,adopted:'v',versions:[{id:'v'}]},asset('x')];
    const updated=h.mergePlanningAssets([a,b],[{...a,description:'新描述'},b,c],live);
    assert.equal(updated[0].imageTask.id,'job');assert.equal(updated[0].imageRequest,null);
    assert.equal(updated[0].description,'新描述');assert.equal(updated[1].adopted,'v');
    assert.equal(updated[1].versions.length,1);assert.equal(updated.length,4);
});
test('提前出图排除台词提及、仅声源、待核对回执、衍生造型、缺词、纯文字和已采用图',()=>{
    const hero=asset('小秋',{kind:'character',characterName:'小秋',appearance:'长发，工装'});
    const h=fixture([], [hero,asset('车票',{kind:'prop'}),asset('站长',{kind:'character'}),
        asset('广播',{kind:'character',entityType:'voice_only'}),asset('背包',{referenceMode:'text'}),
        asset('小郑（夜班）',{kind:'character',appearance:'夜班',characterName:'小郑'}),
        asset('手表',{imageRequest:{key:'k'}}),asset('钟楼',{versions:[{id:'v'}]}),asset('石桥',{prompt:''})]);
    const script='1-1、钟楼 夜 外\n△小秋背着背包过石桥，小郑（夜班）站在远处，广播响起，她看手表和车票。\n小秋：站长呢？';
    assert.deepEqual([...h.early(script)],['小秋']);
    const segment=part('s','钟楼',{assets:['小秋','车票'],assetPlanPending:true});
    h.state().episodes[0].segments.push(segment);
    assert.deepEqual([...h.early(script)],['小秋']);
    segment.assetPlanPending=false;
    assert.deepEqual([...h.early(script)],['小秋','车票']);
});
test('跨场先做就绪段，同场必须等上段落稿，任务不重复提交',async()=>{
    let release;
    const slow = new Promise(r=>{release=r;});
    const h=fixture([part('1','a',{assets:['a','x']}),part('2','a'),part('3','b')],
        [asset('a'),asset('x'),asset('b')],{image:id=>id==='x'?slow:null});
    const running=h.run();
    await turn();
    assert.ok(h.events.includes('video:3'),h.events.join(','));
    assert.ok(!h.events.includes('write:2'));
    release();await running;
    assert.deepEqual(h.events.filter(x=>x.startsWith('write:')),['write:3','write:1','write:2']);
    assert.equal(h.state().autoProduction.status,'done',JSON.stringify(h.state().autoProduction.failures));
    assert.equal(h.events.filter(e=>e.startsWith('start:')).length,3);
    assert.equal(h.events.filter(e=>e.startsWith('video:')).length,3);
});
test('图片失败不阻断独立场次，待核对回执优先恢复且不重复编排',async()=>{
    const h=fixture([part('a','1'),part('b','2'),part('c','1',{requestKey:'paid'})],
        [asset('1'),asset('2')],{image:async id=>{if(id==='1')throw Error('图片未完成');}});
    await h.run();
    assert.equal(h.state().autoProduction.status,'failed');
    assert.ok(h.events.includes('recover:c'),h.events.join(','));
    assert.ok(h.events.includes('video:b'));
    assert.ok(!h.events.includes('write:a') && !h.events.includes('write:c'));
    assert.equal(h.events.filter(e=>e==='start:1').length,1);
});
test('保留人工确认关卡，暂停时不提交生成',async()=>{
    const h=fixture([part('a','1')],[asset('1')],{pause:true});
    await h.run({pauseBeforePrompts:true});
    assert.deepEqual(h.events,['start:1','ready:1','gate']);
    assert.equal(h.state().autoProduction.status,'paused');
});
test('ComfyUI 先完成图片并释放显存，再进入视频流水线',async()=>{
    const h=fixture([part('1','a'),part('2','b')],[asset('a'),asset('b')],{comfy:true});
    await h.run();
    assert.ok(h.events.indexOf('release')>h.events.indexOf('ready:b'),h.events.join(','));
    assert.ok(h.events.indexOf('write:1')>h.events.indexOf('release'));
});

test('早出图排除历史项目仅提及的实体和包含在另一人全名内的短名字',()=>{
    const h=fixture([], [asset('友人',{kind:'character'}),asset('夏安',{kind:'character'}),asset('夏安宁',{kind:'character'})]);
    assert.deepEqual([...h.early('△夏安宁拿到友人的信。',['友人'])],['夏安宁']);
});
test('已付费的视频先回执且不匹配新版引用，等图片成功后再按新版本补做一次',async()=>{
    let release;
    const image = new Promise(r=>{release=r;});
    const h=fixture([part('a','1',{task:{id:'paid'}})],[asset('1')],{stale:true,image:()=>image});
    const running=h.run();await turn();
    assert.ok(h.events.includes('recover:a'));
    assert.ok(!h.events.includes('video:a'));
    release();await running;
    assert.deepEqual(h.events.filter(e=>e.endsWith(':a')),['recover:a','write:a','video:a']);
    assert.equal(h.state().autoProduction.status,'done');
});

test('旧集确认不放行补图，新版本恢复时需要重新确认',async()=>{
    const parts = [part('a','s')];
    const original=fixture(parts,[asset('s')],{pause:true});
    await original.run({pauseBeforePrompts:true});
    const prior=original.state().autoProduction;
    assert.equal(prior.pausedAtGate,'before-prompts');
    const retry=fixture(parts,[asset('s')],{pause:true,prior});
    await retry.run({pauseBeforePrompts:true});
    assert.equal(retry.state().autoProduction.status,'paused');
    assert.deepEqual(retry.events,['start:s','ready:s','gate']);
    const changed=fixture(parts,[asset('s',{adopted:'b',versions:[{id:'b',url:'/assets/b.png',style:'3D 漫剧'}]})],{pause:true,prior});
    await changed.run({pauseBeforePrompts:true});
    assert.deepEqual(changed.events,['gate']);
    const same=fixture(parts,original.state().assets,{prior});
    await same.run({pauseBeforePrompts:true});
    assert.deepEqual(same.events,['write:a','video:a']);
});

test('基础角色自带外观文字时阶段造型仍等待同一身份的基础参考',async()=>{
    const lead=asset('书生',{kind:'character',characterName:'书生',appearance:'书生外貌'});
    const look=asset('书生（归乡）',{kind:'character',characterName:'书生',appearance:'归乡外貌'});
    let release;
    const wait=new Promise(r=>{release=r;});
    const h=fixture([part('1',lead.id),part('2',look.id)],[lead,look],{image:id=>id===lead.id?wait:null});
    assert.deepEqual([...h.early('△书生步入厅堂。')],[]);
    const running=h.run();await turn();
    assert.ok(h.events.includes('start:书生')&&!h.events.includes('start:书生（归乡）'),h.events.join(','));
    release();await running;
    assert.ok(h.events.indexOf('ready:书生')<h.events.indexOf('start:书生（归乡）'),h.events.join(','));
});

test('技术说明、引文与场头中的人名不触发图片预付费',()=>{
    const h=fixture([], [asset('小田',{kind:'character'}),asset('木章',{kind:'prop'}),asset('清河'),asset('展厅'),asset('印章',{kind:'prop'})]);
    const script='1-1、清河 日 外\n音效：小田在另一处喊叫\n△字幕：木章\n△墙面写着“展厅”。\n△她从口袋取出印章。';
    assert.deepEqual([...h.early(script)],['清河']);
    h.state().episodes[0].segments.push(part('s','清河',{assets:['清河','木章','印章']}));
    assert.deepEqual([...h.early(script)],['清河','印章']);
});
test('剧情物品按实际绑定出图，名称不在原文也不漏，路过未选用的物件不预付和补做',async()=>{
    const script='△她经过挂着成绩单的墙，取出那张写着“陈夕”的纸交给老师。';
    const h=fixture([part('s','教室',{source:script,assets:['教室','交接凭证']})],
        [asset('教室'),asset('交接凭证',{kind:'prop'}),asset('成绩单',{kind:'prop'})]);
    assert.deepEqual([...h.early(script)],[]);
    await h.run();
    assert.deepEqual(h.events.filter(e=>e.startsWith('start:')),['start:教室','start:交接凭证']);
    assert.ok(h.events.includes('video:s'));
});
test('过期任务补做后，前段阻塞的同场段自动继续，已完成的异场只提交一次',async()=>{
    let release;
    const wait=new Promise(r=>{release=r;});
    const h=fixture([part('1','a',{task:{id:'paid'}}),part('2','a'),part('3','b')],[asset('a'),asset('b')],
        {stale:true,image:id=>id==='a'?wait:null});
    const running=h.run();await turn();release();await running;
    assert.equal(h.state().autoProduction.status,'done',h.events.join(','));
    assert.deepEqual(h.events.filter(e=>e.startsWith('video:')).sort(),['video:1','video:2','video:3']);
    assert.ok(h.events.indexOf('write:2')>h.events.indexOf('write:1'));
});
test('基础图失败，换装不得脱离身份先下单，其他人物正常推进',async()=>{
    const lead=asset('阿南',{kind:'character',characterName:'阿南'});
    const look=asset('阿南（礼服）',{kind:'character',characterName:'阿南'});
    const h=fixture([part('1',lead.id),part('2',look.id),part('3','c')],[lead,look,asset('c')],
        {image:async id=>{if(id===lead.id)throw Error('图像任务未完成');}});
    await h.run();
    assert.equal(h.state().autoProduction.status,'failed');
    assert.ok(h.events.includes('video:3'));
    assert.ok(!h.events.includes('start:'+look.id) && !h.events.includes('video:2'),h.events.join(','));
});

test('暂停再进入仍沿用本轮可疑资产审核，不能借用另一个项目的勾选状态',async()=>{
    const setup=opts=>fixture([part('1','你')],[asset('你',{kind:'character'})],{pause:true,...opts});
    const first=setup({review:true});
    await first.run();
    const prior=first.state().autoProduction;
    assert.equal(prior.status,'paused');
    assert.equal(prior.reviewSuspicious,true);
    for(const saved of [true,undefined]){
        const next=setup({prior:{...prior,reviewSuspicious:saved},review:false});
        await next.run();
        assert.ok(next.events.includes('gate')&&!next.events.includes('start:你'),next.events.join(','));
    }
    const waived=setup({prior:{...prior,reviewSuspicious:false},review:true});
    await waived.run();
    assert.ok(waived.events.includes('start:你')&&!waived.events.includes('gate'));
});

test('只有幂等号的订单等图片准备完成再核对，慢图不消耗原请求号',async()=>{
    let release;
    const wait=new Promise(r=>{release=r;});
    const h=fixture([part('1','a',{requestKey:'prior-key'})],[asset('a')],{image:()=>wait});
    const running=h.run();await turn();
    assert.equal(h.state().episodes[0].segments[0].requestKey,'prior-key');
    assert.ok(!h.events.includes('recover:1'));
    release();await running;
    assert.deepEqual(h.events.filter(x=>x.endsWith(':1')),['recover:1']);
    assert.equal(h.state().autoProduction.status,'done');
});
test('全部图已就绪时仍按同场先后完成过期回执补做',async()=>{
    const h=fixture([part('1','a',{task:{id:'paid'}}),part('2','a')],
        [asset('a',{adopted:'a1',versions:[{id:'a1',url:'/assets/a.png',style:'3D 漫剧'}]})],{stale:true});
    await h.run();
    assert.equal(h.state().autoProduction.status,'done',h.events.join(','));
    assert.deepEqual(h.events.filter(e=>e.startsWith('write:')),['write:1','write:2']);
});

test('仅提示词明确区分生成数、待复核段、精修结果与跨集备注，项目问题不算本次失败',async()=>{
    const segments=[part('1','a',{prompt:'首稿',cameraReviewStatus:'retained'}),
        part('2','a',{prompt:'通过',cameraReviewStatus:'reviewed'}),
        part('3','a',{prompt:'补充',visualPlan:{missingLook:true},needsReview:true})];
    const h=fixture(segments,[asset('a')]);
    const {episodes}=h.state();
    episodes[0].paceStatus='interrupted';
    h.state().questions=['另一集的疑问','另一集的疑问'];
    const result=h.productionReviewSummary(episodes,h.state().questions);
    assert.deepEqual([result.reviewCount,result.paceCount,result.questionCount],[2,1,1]);
    await h.run({promptsOnly:true});
    const record=h.state().autoProduction;
    assert.equal(record.status,'done',record.error);
    assert.equal(record.reviewCount,2);
    assert.match(record.detail,/2 段有待核对事项/);
    assert.doesNotMatch(record.detail,/已就绪/);
    assert.equal(h.events.some(e=>/^(start|video):/.test(e)),false);
    assert.equal(Boolean(h.state().episodes[0].assetsConfirmed),false);
    const clear=h.productionReviewSummary([{segments:[segments[1]],paceStatus:'accepted'}]);
    assert.equal(clear.reviewNote,'');
});
