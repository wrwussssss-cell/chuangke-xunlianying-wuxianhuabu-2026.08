import test from 'node:test';
import assert from 'node:assert/strict';
import {runBridge} from '../drama_mcp_bridge.mjs';

import {readFileSync} from 'node:fs';
import {Script} from 'node:vm';
import {sandbox} from './drama-system-capture.mjs';

function livePreview(state,routes,answers){
    const {context}=sandbox();
    Object.assign(context,{location:{hash:''},document:{getElementById:()=>({value:''})}});
    const src=readFileSync(new URL('../static/js/drama-studio.js',import.meta.url),'utf8');
    const ui=new Script(src.replace(/\binit\(\);\s*\}\)\(\);\s*$/u,()=>[
        'return async (state,routes,answers)=>{',
        'project=state; config=routes; activeEpisode=state.episodes[0].id;',
        'commit=next=>{project=next}; message=()=>{}; syncProjectBibleWorkspace=async()=>null;',
        'const requests=[]; llm=async(system,user)=>{requests.push({system,user});return answers.shift();};',
        'const ep=project.episodes[0]; await writeBatchPrompt(ep.segments[0],ep,{allowWithoutImages:true});',
        'const latest=project.episodes[0],segment=latest.segments[0]; autoWorking=true;',
        'return {requests,editor:segment.prompt,upload:prepareSegmentVideo(segment,false,latest).prompt};',
        '};})();'
    ].join('\n'))).runInContext(context);
    return ui(state,routes,answers);
}

const routes={video:{providerKind:'api',providerId:'chenyu'}};
const script='1-1、客厅 日 内\n人物：林青\n△林青走进客厅，关上窗户。';
const caption='1-1、客厅 日 内\n人物：林青\n△林青走进客厅，关上窗户。\n林青内心声：到了。\n林青：到了。';
const cardSet=[{kind:'scene',name:'客厅',description:'浅灰沙发位于左侧'},
    {kind:'character',name:'林青',voice:'平静女声',englishName:'Lin Qing',description:'黑发'}];
const payload=reply=>JSON.parse(reply.user.slice(reply.user.indexOf('{')));
const asInput=({system,user})=>({system,user});

async function createSession(source=script) {
    const session={
        async call(action,args={}){
            const {ep,seg,project}=session;
            const response=await runBridge({action,args:{episode_id:ep,segment_id:seg,...args},project,routes});
            assert.equal(response.ok,true);
            if(response.project){
                const body=response.project;
                assert.equal(body.schema,'dramab.handoff.v1');
                assert.equal(body.expectedStudioRevision,project?.rev || 0);
                session.project=body.studioState;
                assert.equal(body.studioState.rev,body.expectedStudioRevision+1);
                assert.equal(body.project.rev,body.studioState.rev);
                assert.ok(response.files.length);
            }
            return response.result;
        },
        async context(step,args){
            const context=await session.call('get_step_context',{step,...args});
            assert.equal(context.step,step);
            assert.ok(context.system?.trim() && context.user?.trim(),step);
            assert.ok(context.registry.scenes);
            return context;
        },
    };
    const appended=await session.call('append_episodes',{title:'第一集',source});
    session.ep=appended.episodes[0].id;
    return session;
}
async function divided(source=script,missing=false){
    const state=await createSession(source);
    const {call,context}=state;
    await call('commit_episode_script',{script:source});
    const assets=await call('commit_assets',{result:{assets:cardSet}});
    [state.scene,state.actor]=assets.added.map(a=>a.id);
    const input=payload(await context('segments'));
    const segments={segments:[{title:'关窗',startLine:1,endLine:input.lines.length,assetIds:['A01','A02']}]};
    const ctx=await context('bind',{segments});
    const {id:segmentId}=payload(ctx).segments[0];
    assert.equal(payload(await context('bind',{segments})).segments[0].id,segmentId);
    const bindings={bindings:[{segmentId,primarySceneId:missing?null:state.scene,
        characterIds:[state.actor],missingAssets:missing?[{kind:'scene',name:'客厅'}]:[]}]};
    const plan=await call('commit_segments',{segments,bindings});
    assert.equal(plan.segments.length,1);
    assert.ok(plan.estimated_seconds>=5 && plan.estimated_seconds<=15);
    state.seg=plan.segments[0].id;
    return state;
}

test('原稿、分集、整理、改编和精修使用结构化回包，纯文本也必须通过标准剧本校验',async()=>{
    const state=await createSession();
    const {call,context}=state;
    const {range}=payload(await context('plan_episodes'));
    assert.equal(range.startLine,1);
    const cuts=await call('get_step_context',{step:'plan_episodes',previous_results:[{episodes:[{
        ...range,title:'关窗',summary:'林青回家',payoff:'关窗',hook:'谁敲门',hookType:'悬念'}]}]});
    assert.equal(cuts.complete,true);
    assert.equal(cuts.episodes[0].source,script);
    assert.equal(state.project.rev,1);
    await assert.rejects(call('commit_episode_script',{script:script+'关'.repeat(50001)}),/5 万/);
    await assert.rejects(call('commit_episode_script',{script:'这不是分场剧本'}),/格式错误/);
    const result={scenes:[{place:'客厅',time:'日',side:'内景',cast:['林青'],
        lines:[{type:'action',text:'林青走进客厅，关上窗户。'}]}],removed:[],questions:[]};
    for(const step of ['normalize','adapt','tighten']){
        const request=await context(step);
        assert.ok(request.loaded.length);
        await call('commit_episode_script',{step,result});
        const episode=state.project.episodes[0];
        assert.equal(episode.pendingPlan,false);
        assert.equal(episode.originalSource,script);
        assert.equal(episode.adaptedScript.replace(/\n+/g,'\n'),script);
        assert.equal(state.project.generatedOutline[0].source,episode.adaptedScript);
    }
    assert.equal(state.project.episodes[0].paced,true);
});

test('跨集提资只带已改编邻集，拒绝疑似同地点建卡，复用已有图保留 generated 来源',async()=>{
    const state=await createSession();
    const {call,context}=state;
    await call('commit_episode_script',{script});
    const [second]= (await call('append_episodes',{episodes:[
        {source:'续章',title:'第二集'},{source:'不得带入的未改编原稿',title:'第三集'}]})).episodes;
    state.ep=second.id;
    await call('commit_episode_script',{script:script.replace('1-1','2-1')+'\n△群聊文字：到了。'});
    const input=payload(await context('assets'));
    assert.match(JSON.stringify(input.otherEpisodes),/关上窗户/);
    assert.doesNotMatch(JSON.stringify(input),/不得带入/);
    assert.ok(input.groupMessages.length && Array.isArray(input.requiredCast));
    const cards=[{kind:'scene',name:'颜家·客厅'},{kind:'scene',name:'颜枫家·客厅'}];
    await assert.rejects(call('commit_assets',{result:{assets:cards}}),/疑似重复建卡/);
    const first=(await call('commit_assets',{result:{assets:[cards[0]]}})).added[0].id;
    await assert.rejects(call('commit_assets',{result:{assets:[cards[1]]}}),/existingAssetId/);
    const target=(await call('commit_assets',{allow_variant:true,result:{assets:[cards[1]]}})).added[0].id;
    const room=state.project.assets[0];
    room.adopted='photo-1';
    room.versions=[{id:'photo-1',sourceKind:'generated',url:'/assets/output/mock.png'}];
    const reuse=await call('reuse_asset_image',{asset_id:target,source_asset_id:first});
    assert.equal(reuse.sourceKind,'generated');
    const registry=await call('build_asset_registry',{episode:2,kind:'scene'});
    assert.equal(registry.scenes.length,2);
    assert.equal(registry.conflicts.length,1);
    assert.ok(registry.scenes.every(r=>r.firstEpisode===2 && r.hasAdoptedImage && r.imageUrl==='/assets/output/mock.png'));
});

test('拆段、绑定、单段修复与重扫均按真实资产 ID，已复用的卡不再新增',async()=>{
    const state=await divided(script,true);
    const {call,context,project,scene}=state;
    assert.equal(project.episodes[0].segments[0].missingAssets[0].name,'客厅');
    const repair=payload(await context('repair_segment'));
    assert.deepEqual(repair.missingSceneSegments,[state.seg]);
    const added=await call('commit_assets',{step:'repair_segment',result:{assets:[{existingAssetId:scene,kind:'scene'}]}});
    assert.equal(added.added.length,0);
    assert.equal(state.project.episodes[0].segments[0].sceneId,scene);
    const info=payload(await context('rescan'));
    assert.equal(info.otherEpisodesComplete,true);
    const {added:[spare]}=await call('commit_assets',{result:{assets:[{kind:'prop',name:'雨伞'}]}});
    const current=state.project.assets.find(card=>card.id===scene);
    current.adopted='v1';
    current.versions=[{id:'v1',sourceKind:'generated',url:'/assets/output/room.png'}];
    const rescan=await call('commit_assets',{step:'rescan',result:{assets:[],drop:[spare.id,scene]}});
    assert.deepEqual(rescan.dropped,[spare.id]);
    assert.equal(state.project.assets.filter(card=>!card.archived).length,2);
    assert.equal(state.project.assets.find(card=>card.id===spare.id).archived,true);
    await assert.rejects(call('commit_segments',{segments:{segments:[]}}),/已有拆段/);
    assert.equal(payload(await context('asset_prompt',{asset_id:scene})).target.name,'客厅');
    const image=await call('commit_asset_prompt',{asset_id:scene,result:{prompt:'沙发在窗左侧。'}});
    assert.ok(image.promptRule && image.promptStyle===state.project.style);
});

test('镜头规划、编排、导演复核与独立 UI 发包逐字对照，回读后编辑正文和云端出口一致',async()=>{
    const state=await divided(caption);
    const {call,context,seg,actor,scene}=state;
    for(const a of state.project.assets) {
        a.adopted='v-'+a.id;
        a.versions=[{id:a.adopted,url:'/assets/output/'+a.id+'.png',sourceKind:'generated',style:state.project.style}];
    }
    const original=structuredClone(state.project);
    const camera_plan={segments:[{id:seg,shots:[{visible:['林青'],event:'站在窗前',sound:'心声'},
        {visible:['林青'],event:'转身',sound:'现场对白'}]}]};
    const storyboard={characterIds:[actor],voiceOnlyCharacterIds:[],propIds:[],sceneId:scene,blocking:'林青站在客厅窗边。',shots:[
        {action:'林青走进客厅。',dialogueRefs:['1'],dialogue:[],visibleCharacterIds:[actor]},
        {action:'林青关上窗户。',dialogueRefs:[{line:2}],dialogue:[],visibleCharacterIds:[actor]}]};
    const board={segments:[{id:seg,storyboard}],characters:[],questions:[]};
    const review={segments:[{id:seg,edits:[{shot:2,action:'林青望向门口，开口回答。'}]}]};
    const live=await livePreview(structuredClone(original),routes,[camera_plan,board,review]);
    const plan=await context('camera_plan');
    const reboard=await context('reboard',{camera_plan});
    const draft=await call('commit_storyboard',{camera_plan,storyboard});
    assert.ok(draft.camera_pending);
    const before=await context('camera_review');
    await assert.rejects(call('commit_storyboard',{step:'camera_review',result:{...review.segments[0],id:'old-segment'}}));
    const final=await call('commit_storyboard',{step:'camera_review',result:review});
    assert.deepEqual([plan,reboard,before].map(asInput),structuredClone(live.requests));
    assert.equal(final.camera_status,'reviewed');
    assert.equal(final.prompt,live.editor);
    assert.equal(final.submission_prompt,live.upload);
    assert.equal(final.submission_bytes,Buffer.byteLength(live.upload));
    assert.ok(final.submission_bytes<=10000);
    assert.match(live.upload,/<Subject1>.*<Picture 2>/);
    assert.equal(live.upload.match(/到了。/g).length,2);
    state.project=original;
    const direct=await call('commit_storyboard',{camera_plan,storyboard,camera_review:review});
    assert.equal(direct.prompt,live.editor);
});

test('手传场景核对当前图版本，禁止把旧图外观写给新图',async()=>{
    const state=await divided();
    const card=state.project.assets[0];
    card.adopted='v';
    card.versions=[{id:'v',url:'/assets/output/scene.png',sourceKind:'upload'}];
    const read=await state.call('get_step_context',{step:'reboard'});
    assert.equal(read.required_appearances[0].version_id,'v');
    const entry={asset_id:card.id,version_id:'wrong',description:'画面左侧是木桌，右侧是窗户。'};
    await assert.rejects(state.context('reboard',{appearances:[entry]}),/当前使用/);
    const ctx=await state.context('reboard',{appearances:[{...entry,version_id:'v'}]});
    assert.match(ctx.user,/左侧是木桌/);
    assert.equal(card.versions[0].visualDescription,undefined);
});
