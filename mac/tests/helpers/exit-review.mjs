// Offline differential replay of raw studio replies. Private fixtures stay outside the repository.
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {sandbox} from '../drama-system-capture.mjs';
import {loadServer} from './exit-server.mjs';

const read=(...parts)=>JSON.parse(readFileSync(join(...parts),'utf8').replace(/^\uFEFF/u,''));
function equalJSON(actual,expected,tag) {
    // Compare the full JSON string, including omitted fields and key order.
    assert.equal(JSON.stringify(actual),JSON.stringify(expected),tag);
}

function collect(root) {
    const byId=new Map();
    for (const file of readdirSync(root).filter(name=>/^\d+-.*\.response\.json$/u.test(name)).sort()) {
        const reply=read(root,file).reply.text;
        const payload=JSON.parse(reply);
        const rows=payload?.segments;
        if (!Array.isArray(rows) || rows.length!==1) continue;
        const item=rows[0];
        if (!item?.id || !(item.storyboard || item.shots || item.edits)) continue;
        const entry=byId.get(item.id) || {reviews:[]};
        byId.set(item.id,entry);
        const request=read(root,file.replace('.response.','.request.'));
        const input=request.message.split('【任务输入】').at(-1).split('\n你上一版')[0];
        const user=JSON.parse(input.slice(input.indexOf('{')));
        const packet={key:file.split('-')[0],reply,user};
        if (item.storyboard) {
            assert.ok(!entry.board && user.requestedSegmentIds.includes(item.id),file);
            entry.board=packet;
        } else if (item.edits) {
            assert.equal(user.segments[0].id,item.id,file);
            entry.reviews.push(packet);
        } else {
            assert.ok(!entry.plan && user.segments[0].id===item.id,file);
            entry.plan=packet;
        }
    }
    return byId;
}

function nativeInput(project,episode) {
    const {title,ratio,source,style}=project;
    return {title,revision:0,settings:{ratio,artStyle:style==='3D 漫剧'?'3d':'realistic',
        imageRoutes:{character:'rh-cn',scene:'rh-cn',prop:'rh-cn'}},
        sourceScript:{name:title,text:source},episodes:[{id:episode.id,title:episode.title,script:episode.adaptedScript,sourceKind:'novel'}],
        segments:episode.segments.map(({id,title,assets,source,seconds,presence})=>
            ({id,title,assetIds:assets,sourceText:source,duration:seconds,episodeId:episode.id,presence})),
        assets:structuredClone(project.assets)};
}

function projectReview(api,prior,command,packets) {
    const {board,reviews}=packets;
    const draft=api.pj(prior,command,board.reply);
    let project=draft,changed=false;
    const rejected=[];
    for (const [index,r] of reviews.entries()) {
        try {
            const edit=api.tCe(api.BC(r.reply),r.user.segments,api.BC(board.reply),draft);
            if (edit) project=api.pj(prior,command,JSON.stringify(edit),{repairing:true});
            changed=Boolean(edit);
            assert.equal(index,reviews.length-1,'3.0.9 接纳复核后不应再有修订包');
            break;
        } catch (err) {
            if (err.code!=='DRAMA_STUDIO_PLAN_INVALID' || index===reviews.length-1) throw err;
            rejected.push({key:r.key,reason:err.message});
        }
    }
    return {draft,project,changed,rejected};
}

// Import the stored studio segments through the documented revise schema as a replay.
// These are snapshots, not additional model replies and not part of the 89 segment count.
async function verifyRevisions(base,engine,api,fns) {
    fns('oM','KIt','JIt','zIt','VIt','up','FIt','NCe','zEt','jEt');
    api.bx=15;
    for (const [group,i,j] of [['B',1,6],['B',9,1],['A',2,3]]) {
        const index=read(base,'基准','基准'+group+'.json'),doc=read(index.archive.path);
        const sourceEpisode=doc.episodes[i-1];
        const saved=doc.segments.filter(s=>s.episodeId===sourceEpisode.id)[j-1];
        const {id,title,sourceText,duration,assetIds,storyboard}=saved;
        const candidate={assets:[],episodes:[],characters:[],questions:[],
            segments:[{id,title,sourceText,duration,assetIds,storyboard}]};
        const instruction='核对';
        const command={operation:'revise',instruction,targets:[{id,kind:'segment'}]};
        const expected=api.pj(doc,command,JSON.stringify(candidate)).segments.find(s=>s.id===id);
        const dialogue=engine.plan.dialogueFromScriptLines(engine.plan.studioScriptLines(sourceText,doc.assets));
        const target={...saved,seconds:duration,source:sourceText,assets:assetIds,sceneId:storyboard.sceneId,dialogue};
        const episode={...sourceEpisode,segments:[target]};
        const project={...doc,style:group==='A'?'3D 漫剧':'真人写实',episodes:[episode]};
        const references=assetIds.map((id,i)=>({...doc.assets.find(a=>a.id===id),subject:i+1}));
        let count=0;
        const result=await engine.videoPrompt.reviseDramaTarget({project,episode,target,targetKind:'segment',
            instruction,references,studioFormat:true,llm:async()=>{count++;return structuredClone(candidate);}});
        const tag=group+'E'+i+'S'+j+' 定向修改';
        assert.equal(count,1,tag);
        equalJSON(result.storyboard,expected.storyboard,tag+' 分镜');
        equalJSON(result.syncedAssetIds,expected.assetIds,tag+' 引用');
        assert.equal(result.prompt,expected.prompt,tag+' 终稿');
        assert.equal(result.needsReview,expected.needsReview,tag+' 单独标记');
    }
}

export async function verifyReview({base,source}) {
    const {ctx:api,fns}=loadServer(source);
    const {engine}=sandbox(),vp=engine.videoPrompt;
    const rows=[],stats={segments:0,shots:0,plans:0,reviews:0,edits:0,changed:0,retries:0,advisories:0};
    for (const [group,episodes,expected] of [['A',2,23],['B',9,66]]) {
        const root=join(base,group),ledger=collect(root);
        const start=rows.length;
        for (let i=0;i<episodes;i++) {
            const project=read(root,'E'+(i+1)+'-拆段.json');
            const episode=project.episodes[i];
            let prior=nativeInput(project,episode);
            for (const [j,segment] of episode.segments.entries()) {
                const tag=group+'E'+(i+1)+'S'+(j+1),packets=ledger.get(segment.id);
                assert.ok(packets?.board,tag+' 缺少编排原包');
                const {plan,board,reviews}=packets;
                assert.equal(api.vw(prior.segments[j]),!!plan,tag+' 规划分支');
                assert.equal(!!plan,reviews.length>0,tag+' 复核分支');
                equalJSON(board.user.segments.at(-1).assetIds,segment.assets,tag+' 首稿绑定顺序');
                const cmd={operation:'reboard',episodeId:episode.id,segmentIds:[segment.id]};
                const projected=projectReview(api,prior,cmd,packets);
                const nativeProject=projected.project,nativeSegment=nativeProject.segments[j];
                const references=segment.assets.map((id,k)=>({...project.assets.find(a=>a.id===id),subject:k+1}));
                const queue=[plan,board,...reviews].filter(Boolean);
                const llm=async(system,user)=>{
                    const item=queue.shift();
                    assert.ok(item,tag+' 未预期的额外调用');
                    const stage=system.startsWith(engine.skills.RUNTIME_RULES.CAMERA_REVIEW) ? 'review' :
                        system.startsWith(engine.skills.RUNTIME_RULES.CAMERA_PLAN) ? 'plan' : 'board';
                    assert.equal(stage,item===plan?'plan':item===board?'board':'review',tag+' '+item.key);
                    if (stage==='review' && item===reviews[0]) {
                        equalJSON(JSON.parse(user).segments[0].storyboard,projected.draft.segments[j].storyboard,tag+' 复核前分镜');
                    }
                    return JSON.parse(item.reply);
                };
                const result=await vp.composeSegmentVideoPrompt({project,episode,segment,references,studioFormat:true,cameraDirection:true,llm});
                assert.equal(queue.length,0,tag+' 有未核对的修订包');
                assert.equal(result.studioFormat,true,tag+' 未走结构化分镜出口');
                equalJSON(result.storyboard,nativeSegment.storyboard,tag+' 终稿分镜');
                equalJSON(result.syncedAssetIds,nativeSegment.assetIds,tag+' 回写绑定');
                equalJSON(result.checks,api.vCe(nativeProject,nativeSegment),tag+' 复核提示');
                assert.equal(result.needsReview,nativeSegment.needsReview,tag+' 复核标记');
                if (plan) {
                    assert.equal(result.cameraReviewStatus,'reviewed',tag);
                    stats.plans++;
                    stats.reviews++;
                    stats.edits+=JSON.parse(reviews.at(-1).reply).segments[0].edits.length;
                }
                stats.changed+=Number(projected.changed);
                stats.retries+=projected.rejected.length;
                stats.shots+=result.storyboard.shots.length;
                stats.advisories+=Number(result.checks.length>0);
                stats.segments++;
                rows.push({tag,studioFormat:true,project,episode,segment:{...segment,assets:result.syncedAssetIds},
                    references,storyboard:result.storyboard,mappedDialogue:result.dialogue.filter(d=>!d.inlineExtra),
                    projectAssets:project.assets,nativeProject,nativeSegment,result,rejected:projected.rejected});
                prior=nativeProject;
            }
        }
        assert.equal(rows.length-start,expected,group+' 已完成样本范围');
    }
    assert.deepEqual(stats,{segments:89,shots:607,plans:55,reviews:55,edits:46,changed:20,retries:1,advisories:5});
    const phone=rows.find(r=>r.tag==='BE9S6');
    assert.equal(phone.rejected[0].key,'0247');
    for (const i of [3,5]) assert.ok(!Object.hasOwn(phone.storyboard.shots[i],'sceneId'),'不可把主场景补到未指定地点的反打镜头');
    const dinner=rows.find(r=>r.tag==='BE8S2');
    // Native vCe flags quoted acting cues without changing the words in the reviewed action.
    assert.ok(dinner.result.checks.some(q=>q.includes('第 7 个镜头')));
    assert.equal(dinner.storyboard.shots[6].dialogue.length,1);
    assert.equal(dinner.result.prompt.split('[Shot 7]')[1].match(/<d>/gu)?.length,1);
    await verifyRevisions(base,engine,api,fns);
    return {rows,stats};
}
