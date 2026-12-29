import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';

function setup(){
    const env=vm.createContext({});
    for (const name of ['aifisher-core','engine-skills','engine-script','engine-plan','engine-bible','engine-cast-continuity','engine-video-prompt']) {
        vm.runInContext(readFileSync(new URL('../static/js/drama-engine/'+name+'.js',import.meta.url),'utf8'),env);
    }
    env.DramaEngine.skills.getPlanInstructions=async()=>'';
    return env.DramaEngine;
}
const actor={id:'worker',kind:'character',name:'周良',gender:'男',appearance:'灰衣'};
const scene={id:'plant',kind:'scene',name:'操作间'};
const block='2-3、海堤平台 清晨 外\n\n人物：周良\n\n△周良踏上海堤观测平台。';
const alias='海堤平台（清晨）';
const platform={kind:'scene',name:'海堤观测平台（次日清晨）'};
const mapping={kind:'scene',name:alias,evidence:block,assetId:'platform'};
async function scenes(existing,links,source=block,assets=[]) {
    const {bible,skills,plan,script}=setup();
    skills.getAssetPlanningInstructions=async()=>'';
    const episode={id:'e',adaptedScript:source};
    let n=0,calls=0;
    const result=await bible.buildOrMergeProjectBible({project:{episodes:[episode],assets:existing},episode,
        newAsset:a=>({...a,id:'new'+(++n)}),llm:async()=>{calls++;return {assets,assetLinks:links};}});
    assert.equal(calls,1);
    const matched=script.extractScriptHeadings(source).map(h=>plan.findSceneForHeading(result.assets,h));
    return {cards:result.assets.filter(a=>a.kind==='scene'),matched};
}

test('首轮按已有场景目录和真实动作认领场头，重发目录不多建卡',async()=>{
    const first=[actor,scene,{...platform,id:'platform'}];
    const {cards,matched}=await scenes(first,[mapping],block,[...first,{kind:'scene',name:''},{kind:'scene',name:alias}]);
    assert.equal(cards.length,2);
    assert.equal(matched[0].name,platform.name);
    assert.deepEqual([...matched[0].aliases],[alias]);
    assert.equal(matched[0].intExt,'外');
    assert.equal(matched[0].assetId,undefined);
    const old={...platform,id:'existing',prompt:'旧提示词',adopted:'v1',versions:[{id:'v1',url:'old'}]};
    const saved=await scenes([old],[{...mapping,assetId:'existing'}]);
    assert.equal(saved.cards.length,1);
    assert.equal(saved.matched[0].id,'existing');
    assert.equal(saved.matched[0].prompt,old.prompt);
    assert.equal(saved.matched[0].adopted,'v1');
    assert.equal(old.aliases,undefined);
});

test('不接受跨时段、内外景、回忆、错号、冲突或伪造场头的复用关系',async()=>{
    for(const [target,links] of [
        [{...platform,name:'海堤观测平台（午后）'},[mapping]],
        [{...platform,intExt:'内'},[mapping]],
        [{...platform,name:'海堤观测平台（闪回）'},[mapping]],
        [platform,[{...mapping,assetId:'plant'}]],
        [platform,[{...mapping,assetId:'worker'}]],
        [platform,[{...mapping,assetId:'draft-scene-12'}]],
        [platform,[mapping,{...mapping,assetId:'east'}]],
        [platform,[{...mapping,evidence:block.replace('踏上','离开')}]],
        [platform,[{...mapping,evidence:block.split('\n')[0]}]],
        [platform,[{...mapping,name:'海堤平台（夜）'}]],
    ]) {
        const {matched,cards}=await scenes([actor,scene,{...target,id:'platform'},{id:'east',kind:'scene',name:'海堤观测平台东端（清晨）'}],links);
        assert.equal(cards.length,3);
        assert.equal(matched[0]?.name,undefined,JSON.stringify({target,links}));
    }
});

test('同名同光照的内外景分别保留，不能靠先出现的同名场头遮住另一侧',async()=>{
    const source=block+'\n2-4、海堤平台 清晨 内\n△工作人员向他致意。';
    const {matched}=await scenes([scene,{...platform,id:'platform',intExt:'外',aliases:[alias]}],[],source,[{name:alias,intExt:'内',kind:'scene'}]);
    assert.equal(matched[0]?.name,platform.name);
    assert.equal(matched[0]?.intExt,'外');
    assert.equal(matched[1]?.name,alias);
    assert.equal(matched[1]?.intExt,'内');
});

const note='周良的「橘色防护服」没有专用造型，是否需要新建？';
const action='周良穿橘色防护服进入操作间';
const row={baseId:'worker',name:'周良（防护服）',description:'橘色防护服',appearance:'橘色防护服',
    evidence:action,anchor:'橘色防护服',continues:true};
async function review(look,person=actor) {
    const engine=setup();
    const episode={id:'one',adaptedScript:'△'+action+'。\n周良：开始。'};
    const project={assets:[person,scene],episodes:[episode],questions:[note],
        bible:{assetQuestions:[{episodeId:'one',question:note,assetIds:['worker']}]}};
    let calls=0;
    const result=await engine.plan.planEpisodeAndAssets({project,episode,uid:()=> 'seg',
        newAsset:a=>({...a,id:'new'}),llm:async(_,input)=>{
            const payload=JSON.parse(input.slice(input.indexOf('{')));
            if (++calls===1) return {segments:[{startLine:1,endLine:payload.lines.length,assetIds:['worker','plant']}]};
            if (calls===2) return {bindings:[{segmentId:'seg',characterIds:['worker'],primarySceneId:'plant'}]};
            assert.deepEqual(payload.segments[0].questions,[note]);
            assert.equal(payload.assets.find(a=>a.id==='worker').selected,person.versions?.[0].visualDescription);
            return {segments:[{segmentId:'seg',looks:[look]}]};
        }});
    assert.equal(calls,3);
    return {...result,...engine,seg:result.segments[0]};
}

test('单个场景也复核上一阶段疑问，无图时可另建有依据的造型',async()=>{
    const {seg,bible,assets}=await review(row);
    assert.ok(seg.assets.includes('new') && !seg.assets.includes('worker'));
    assert.equal(assets.find(a=>a.id==='new').appearanceEvidence,action);
    assert.equal(assets.find(a=>a.id==='new').firstAppearance,action);
    assert.equal(assets.find(a=>a.id==='new').stageLook,'橘色防护服');
    assert.deepEqual([...bible.segmentLookAnchors(seg,'new')],['橘色防护服']);
    assert.equal(seg.visualPlan.missingLook,undefined);
});

test('采用图保留，台词、伪造锚点和无关角色不能通过补正',async()=>{
    const selected={...actor,adopted:'img',versions:[{id:'img',url:'pic',visualDescription:'蓝色工服'}]};
    for(const bad of [{evidence:'开始。'},{anchor:'透明面罩'},{name:'别名（新）'}]) {
        const {seg,assets}=await review({...row,...bad},selected);
        assert.deepEqual([...seg.visualPlan.reviewLookIds],['worker']);
        assert.equal(seg.visualPlan.missingLook,true);
        assert.equal(assets.length,2);
        assert.deepEqual(JSON.parse(JSON.stringify(assets[0])),selected);
    }
});

test('外观只沿同场连续同卡向后生效，撤下原卡、原句已改和转场即失效',async()=>{
    const {seg,bible}=await review(row);
    const other={...seg,id:'next',source:'△他拉下开关。',visualPlan:{}};
    const from=(a,b)=>[...bible.segmentLookAnchors(b,'new',{segments:[a,b]})];
    assert.deepEqual(from(seg,other),['橘色防护服']);
    assert.deepEqual(from({...seg,assets:['worker']},other),[]);
    assert.deepEqual(from({...seg,source:'△他推门。'},other),[]);
    assert.deepEqual(from(seg,{...other,sceneId:'outside'}),[]);
    assert.deepEqual(from({...seg,visualPlan:{looks:seg.visualPlan.looks.map(b=>({...b,continues:false}))}},other),[]);
});

test('场景卡复用时区分真实场次、在场状态及已采用版本，保留连续动作',()=>{
    const {videoPrompt}=setup();
    const heading='2-3、操作间 日 内\n';
    const nextHeading='2-4、操作间 夜 内\n';
    const previous={id:'a',assets:['worker'],sceneId:'plant',source:heading+'△'+action+'。',
        visualPlan:{looks:[{...row,assetId:'worker'}]},promptPictures:[{asset:'worker',version:'v1'}]};
    const next={id:'b',assets:['worker'],sceneId:'plant',source:'△他拉下开关。'};
    const header=(a={},b={},v='v1')=>{
        const current={...next,...b};
        return videoPrompt.buildReferenceHeader(current,[{...actor,subject:1,version:v,definition:'灰衣'}],null,
            {segments:[{...previous,...a},current]});
    };
    assert.match(header(),/橘色防护服/u);
    assert.match(header({},{source:heading+next.source}),/橘色防护服/u);
    assert.doesNotMatch(header({},{source:nextHeading+next.source}),/橘色防护服/u);
    assert.doesNotMatch(header({source:previous.source+'\n'+nextHeading+'△门开了。'}),/橘色防护服/u);
    assert.doesNotMatch(header({}, {},'v2'),/橘色防护服/u);
    for(const change of [{archived:true},{deletedAt:1},{presence:{departedCharacterIds:['worker']}},{versions:{worker:'v2'}}])
        assert.doesNotMatch(header(change),/橘色防护服/u);
});

test('错绑其他角色的动作或截短后的特征不能进入当前人物段头',()=>{
    const {videoPrompt}=setup();
    const refs=[{...actor,subject:1},{id:'guest',kind:'人物',name:'周良安',subject:2}];
    const otherAction='周良安穿橘色防护服进入操作间';
    for(const evidence of [otherAction,'橘色防护服']) {
        const current={id:'a',assets:['worker','guest'],source:'△周良拉下开关。\n△'+otherAction+'。',
            visualPlan:{looks:[{...row,assetId:'worker',evidence}]}};
        const header=()=>videoPrompt.buildReferenceHeader(current,refs,null,{segments:[current]});
        assert.doesNotMatch(header(),/橘色防护服/u);
        current.visualPlan.looks[0].assetId='guest';
        assert.match(header(),/周良安，橘色防护服/u);
    }
});

test('分镜提出的演员问题仅回到原段，明确消除后不再回填',()=>{
    const {bible}=setup();
    const a={id:'a',assets:['worker'],source:'△'+action,storyboardData:{checks:[note,'杨芸的服装？']}};
    const b={id:'b',assets:['worker'],source:'△'+action};
    const episode={id:'ep',segments:[a,b]};
    const project={assets:[actor],questions:[note]};
    const notes=seg=>[...bible.segmentAssetQuestions(project,episode,seg)];
    assert.deepEqual(notes(a),[note]);
    assert.deepEqual(notes(b),[]);
    project.questions=[];
    assert.deepEqual(notes(a),[]);
});

test('段落和素材 UUID 中的数字不能误认成场号，显式场次和原文仍需匹配',()=>{
    const {bible}=setup();
    const a={id:'123456ac-ff20-471c-a634-deadcafefeed',assets:['worker'],source:'2-3、操作间 日 内\n△周良脱下防护服。'};
    const b={id:'10bc3d67-1234-4873-aff1-d2d22fc7ecd9',assets:['worker'],source:'△周良手背露出银色铭牌。'};
    const episode={id:'e',segments:[a,b]};
    const right=b.id+' 周良在2-3露出「银色铭牌」，需要补图吗？';
    const conflict=right.replace('2-3','2-8');
    const wrongBeat=right.replace(b.id,a.id);
    const asset='2-3 周良「银色铭牌」与参考 87dea037-2194-4802-b34b-57ef0537a954 不同。';
    const questions=[right,conflict,wrongBeat,asset];
    for(const saved of [undefined,bible.recordAssetQuestions({},episode,[actor],questions)]){
        const p={assets:[actor],questions,bible:saved};
        assert.deepEqual([...bible.segmentAssetQuestions(p,episode,a)],[]);
        assert.deepEqual([...bible.segmentAssetQuestions(p,episode,b)],[right,asset]);
    }
});

test('同场跨段时，不把局部造型问题传给每个出镜段，也不把校对场头当外观',()=>{
    const {bible}=setup();
    const a={id:'x',assets:['worker'],source:'2-3、操作间 日 内\n△周良戴上防毒面罩。'};
    const b={id:'y',assets:['worker'],source:'△周良开灯。\n周良仰起头：来。'};
    const episode={id:'e',segments:[a,b]};
    const q='周良在2-3的防毒面罩造型是否要补图？';
    const proof='核对「2-3、操作间 日 内」和「周良仰起头」的对白。';
    const project={assets:[actor],questions:[q,proof],bible:bible.recordAssetQuestions({},episode,[actor],[q])};
    assert.deepEqual([...bible.segmentAssetQuestions(project,episode,a)],[q]);
    assert.deepEqual([...bible.segmentAssetQuestions(project,episode,b)],[]);
});

test('仅引用原文而漏掉已指出的外观时保留疑问，已有可靠外观时复用',async()=>{
    const same={baseId:'worker',assetId:'worker',evidence:action};
    const pending=await review(same);
    assert.deepEqual([...pending.seg.visualPlan.reviewLookIds],['worker']);
    const resolved=await review(same,{...actor,appearance:'灰衣外套着橘色防护服。'});
    assert.equal(resolved.seg.visualPlan.missingLook,undefined);
    const conflict=await review(same,{...actor,appearance:'橘色防护服',adopted:'pic',
        versions:[{id:'pic',url:'blue.png',visualDescription:'蓝色工服'}]});
    assert.equal(conflict.seg.visualPlan.missingLook,true);
});

test('带段号和片名的实际问题只补正正文中被点名的人物，最终段头保留核对后的特征',async()=>{
    const {plan,videoPrompt}=setup();
    const title='顾启进门',id='ae671269-c621-46a4-acc3-ab30dcef3333';
    const guest={id:'guest',name:'顾启',kind:'character'};
    const episode={id:'e',adaptedScript:'△顾启推开门。\n△'+action+'。'};
    const project={assets:[actor,guest,scene],episodes:[episode]};
    let calls=0;
    const out=await plan.planEpisodeAndAssets({project,episode,uid:()=>id,newAsset:a=>({...a,id:'added'}),
        llm:async(_,input)=>{
            const msg=JSON.parse(input.slice(input.indexOf('{')));
            if (++calls===1) return {segments:[{title,startLine:1,endLine:msg.lines.length,assetIds:['worker','guest','plant']}]};
            if (calls===2) return {bindings:[{segmentId:id,characterIds:['worker','guest'],primarySceneId:'plant'}],
                questions:[id+'（'+title+'）'+note,'第1段「'+title+'」'+note]};
            assert.deepEqual(msg.segments[0].reviewIds,['worker']);
            return {segments:[{segmentId:id,looks:[{baseId:'worker',assetId:'worker',evidence:action,anchor:'橘色防护服'}]}]};
        }});
    const s=out.segments[0];
    assert.equal(calls,3);
    assert.equal(s.visualPlan.missingLook,undefined);
    const header=videoPrompt.buildReferenceHeader(s,[actor,guest].map((a,i)=>({...a,subject:i+1})),null,{segments:[s]});
    assert.match(header,/周良，橘色防护服/u);
    assert.doesNotMatch(header,/顾启，橘色防护服/u);
});

test('拆段保存前排除另一角色的造型引文，不让错误绑定成为重读依据',async()=>{
    const engine=setup();
    const other={id:'guard',kind:'character',name:'周良平'};
    const source='1-1、车间 夜 内\n人物：周良、周良平\n△周良开门。\n△周良平穿橘色防护服。';
    const project={assets:[actor,scene,other],bible:{}};
    const episode={id:'episode',segments:[],adaptedScript:source,source};
    const looks=['worker','guard'].map(assetId=>({assetId,evidence:'橘色防护服',anchor:'橘色防护服'}));
    const result=await engine.plan.planEpisodeAndAssets({project,episode,uid:()=> 'seg',
        newAsset:a=>({...a,id:'new'}),llm:async(_,input)=>{
            const payload=JSON.parse(input.slice(input.indexOf('{')));
            if(payload.lines) return {segments:[{startLine:1,endLine:payload.lines.length,assetIds:['worker','guard','plant']}]};
            return {bindings:[{segmentId:'seg',characterIds:['worker','guard'],primarySceneId:'plant',looks}]};
        }});
    assert.deepEqual(Array.from(result.segments[0].visualPlan.looks,b=>b.assetId),['guard']);
});

async function planLooks(rows,answer=[]) {
    const {plan,skills}=setup();
    const changed={...actor,id:'newSuit',characterName:'周良',name:'周良（工作服）'};
    const episode={id:'episode',adaptedScript:rows.map(r=>r.source).join('\n')};
    const project={assets:[actor,changed,scene],episodes:[episode],genreMode:'drama-30s'};
    let counter=0,policy='';
    const calls=[];
    const out=await plan.planEpisodeAndAssets({project,episode,uid:()=>String(++counter),newAsset:a=>({...a,id:'made'}),
        llm:async(system,input)=>{
            const msg=JSON.parse(input.slice(input.indexOf('{')));
            if (msg.lines) {
                let line=0;
                return {segments:rows.map(r=>({startLine:line+1,endLine:line+=r.source.split('\n').length,
                    assetIds:[...r.ids,'plant']}))};
            }
            if (msg.operation==='bind-segment-assets') {
                policy=system;
                return {bindings:rows.map((r,i)=>({segmentId:msg.segments[i].id,primarySceneId:'plant',
                    characterIds:r.ids,...r.binding}))};
            }
            calls.push(msg);
            return {segments:msg.segments.map(s=>({segmentId:s.segmentId,looks:answer}))};
        }});
    assert.equal(policy, skills.RUNTIME_RULES.BIND_SEGMENT_ASSETS);
    assert.match(policy, /逐拍核实/);
    assert.ok(!policy.includes(skills.RUNTIME_RULES.CHARACTER_ADMISSION));
    assert.ok(!policy.includes(skills.RUNTIME_RULES.PROP_ADMISSION));
    return {...out,calls};
}

test('同场衔接末次造型，物品疑问和未建卡的群像都不转给同段演员',async()=>{
    const q='周良收起的茶杯缺少道具资产。', extras='围观群众入镜，缺少角色造型资产。';
    const r=await planLooks([
        {source:'△周良脱下灰衣。\n△周良穿上工作服。',ids:['worker','newSuit'],binding:{looks:[
            {assetId:'newSuit',evidence:'周良穿上工作服'},{assetId:'worker',evidence:'周良脱下灰衣'}]}},
        {source:'△周良收起茶杯。',ids:['newSuit'],binding:{questions:[q]}},
        {source:'人物：周良、围观群众\n△周良打开窗户，围观群众散开。',ids:['newSuit'],
            binding:{missingLook:true,questions:[extras]}},
    ]);
    assert.equal(r.calls.length,0);
    assert.equal(r.assets.length,3);
    assert.equal(r.segments[0].visualPlan.looks.length,2);
    assert.equal(r.segments[1].visualPlan.missingLook,undefined);
    assert.equal(r.segments[2].visualPlan.missingLook,true);
    assert.equal(r.segments[2].visualPlan.reviewLookIds,undefined);
    assert.ok(r.questions.includes(q) && r.questions.includes(extras));
});

test('演员补正成功不能消除另一实际出镜者的缺卡，保留物品问题且防短名误认',async()=>{
    const gap='周良平出镜，缺少独立造型。', item='周良手里的「扳手」缺物品图。';
    const r=await planLooks([{source:'人物：周良、周良平\n△'+action+'。\n△周良拿起扳手，周良平在门口等候。',
        ids:['worker'],binding:{missingLook:true,questions:[gap,item,note]}}],[row]);
    assert.equal(r.calls.length,1);
    assert.deepEqual(r.calls[0].segments[0].reviewIds,['worker']);
    assert.deepEqual(r.calls[0].segments[0].questions,[note]);
    assert.ok(r.segments[0].assets.includes('made'));
    assert.equal(r.segments[0].visualPlan.missingLook,true);
    assert.equal(r.segments[0].visualPlan.reviewLookIds,undefined);
    assert.ok(r.questions.includes(gap) && r.questions.includes(item));
});

test('仅标记缺造型的旧回包需要换装证据，普通动作不能触发补正',async()=>{
    const basic={ids:['worker'],binding:{missingLook:true}};
    const still=await planLooks([{...basic,source:'△他坐下。'}]);
    assert.equal(still.calls.length,0);
    assert.equal(still.segments[0].visualPlan.missingLook,true);
    for (const questions of [[],['换装后缺少第二套造型。']]) {
        const changed=await planLooks([{...basic,source:'△他换上工作服。',binding:{missingLook:true,questions}}],
            [{baseId:'worker',assetId:'newSuit',evidence:'换上工作服'}]);
        assert.deepEqual(changed.calls[0].segments[0].reviewIds,['worker']);
        assert.ok(changed.segments[0].assets.includes('newSuit'));
        assert.equal(changed.segments[0].visualPlan.missingLook,undefined);
    }
});
