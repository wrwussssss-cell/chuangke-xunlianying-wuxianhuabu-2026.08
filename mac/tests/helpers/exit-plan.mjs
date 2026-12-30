import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import path from 'node:path';
import {sandbox} from '../drama-system-capture.mjs';
import {loadServer} from './exit-server.mjs';

// Load the conversion, performance-line, timing and binding functions from the
// pinned reference in the same isolated context as the prompt projections.
export function projection(source) {
    const {ctx,run,range,add,fns}=loadServer(source);
    run('var '+range('Cpt="[ ', ';s($Q',1696000)+';var '+range('Lye=Object.freeze([', ';s(Mpt',1696000));
    add('U0','$Q','Mpt','_ye','Wbe','aL','Uw','ms','lL');
    run(range('var JU=Object.freeze','ba();var wIt=60'));
    run(range('var wIt=60','TH();wx()'));
    run('var '+range('Dr=15,Qw=5.5',';s(bte,')+';var '+range('gCe=s(e=>["heading","cast"]',';function ICe('));
    run('var '+range('cp=s(', ';function ECe',2873900)+';var '+range('aj=s(', ';function Ed',2875000));
    fns('ECe','wCe','UIt','bCe','qEt','UEt','hWe','MEt','Sj');
    run('var '+range('$It=300',';function rM')+';var '+range('bx=15,',',E7e')+';var '+range('kyt=Object.freeze(', ',')+'})');
    return ctx;
}

const get=file=>JSON.parse(readFileSync(file,'utf8'));
const plain=x=>JSON.parse(JSON.stringify(x));
const eq=(actual,expected,label)=>assert.deepEqual(plain(actual),plain(expected),label);
const root='【任务输入】';
function packets(base,t) {
    const dir=path.join(base,t);
    const names=readdirSync(dir).filter(f=>/^\d{4}-.*\.response\.json$/u.test(f));
    return names.sort().flatMap(f=>{
        const id=f.split('-')[0];
        if (t==='B' && Number(id)>251) return [];
        const {message}=get(path.join(dir,f.replace('.response.','.request.')));
        const [system,input]=message.split('\n\n'+root+'\n\n');
        if (![14239,10028,11494,1725].includes(system.length)) return [];
        const payload=JSON.parse(input.slice(input.indexOf('{')).split('\n')[0]);
        const reply=get(path.join(dir,f)).reply.text;
        assert.equal(typeof reply,'string');
        return [{id:t+id,system,payload,reply}];
    });
}
const views=segments=>segments.map(s=>({
    id:s.id,title:s.title,sourceText:s.source??s.sourceText,duration:s.seconds??s.duration,
    assetIds:s.assets??s.assetIds,missingAssets:s.missingAssets,presence:s.presence,
    prompt:s.prompt,needsReview:s.needsReview,status:s.status,
}));
const bindingRequest=payload=>payload.segments.map(({id,title,sourceText,requiredCharacterIds,candidateAssetIds})=>
    ({id,title,sourceText,requiredCharacterIds,candidateAssetIds}));

export async function verifyPlan({base,source}) {
    const ref=projection(source), {engine}=sandbox();
    const stats={novel:0,tighten:0,episodes:0,proposals:0,beats:0,bindings:0,rejected:0,segments:0};
    // No separate script-normalization call was recorded. Replay untouched
    // novel/tightening scenes in verbatim mode, including source rejections.
    const verbatim={accepted:0,rejected:0};
    for (const t of ['A','B']) {
        const p=get(path.join(base,t,'项目.json'));
        const calls=packets(base,t);
        for (const {system,payload,reply,id} of calls.filter(c=>c.payload.episode)) {
            const target=payload.episode, i=p.episodes.findIndex(e=>e.title===target.title);
            assert.ok(i>=0,id+' 未找到分集');
            if (t==='B' && i>=9) continue;
            const operation=target.script?'tighten':'novel', script=target.script||target.text;
            const episode={id:p.episodes[i].id,title:target.title,script,sourceKind:'novel'};
            const project={episodes:p.episodes.map((e,n)=>n===i?episode:{id:e.id,title:e.title}),assets:[],segments:[]};
            const expected=ref.pj(project,{operation:operation==='novel'?'episode':'tighten',episodeId:episode.id},reply);
            const raw=JSON.parse(reply);
            eq(engine.script.readConvertedScenes(raw.scenes),ref.oj(raw.scenes),id+' 场次解析');
            const args={source:script,removed:raw.removed,episodeNumber:i+1,verbatim:true};
            const converted=()=>engine.script.checkConvertedEpisode({...args,scenes:engine.script.readConvertedScenes(raw.scenes)});
            let normalized;
            try { normalized=ref.KU({...args,scenes:ref.oj(raw.scenes)}); }
            catch(error) {
                assert.equal(error.code,'DRAMA_STUDIO_PLAN_INVALID');
                assert.throws(converted,{message:error.message},id+' 整理反向复用拒绝');
                verbatim.rejected++;
            }
            if (normalized) {
                eq(converted(),normalized,id+' 整理反向复用');
                verbatim.accepted++;
            }
            const actual=engine.script.convertEpisodeReply(raw,script,i+1,operation);
            assert.equal(actual.script,expected.episodes[i].script,id+' 成稿');
            eq(actual.questions,expected.questions,id+' 待核');
            if (operation==='novel') eq(actual.droppedText,expected.episodes[i].droppedText,id+' 原文剔除');
            let count=0;
            const ctx={episode:{...episode,originalSource:script},project,kind:'小说',script,novelText:target.novelText,
                llm:async()=>{count++;return raw;}};
            const saved=operation==='novel'?await engine.script.adaptEpisodeScript(ctx):await engine.script.tightenEpisodeScript(ctx);
            assert.equal(count,1,id+' 额外追问');
            assert.equal(saved.script,actual.script,id+' 保存阶段改写');
            eq(saved.questions,actual.questions,id+' 保存阶段待核');
            stats[operation]++;
        }
        for (const [idx,call] of calls.entries()) {
            if (call.system.length!==11494) continue;
            const {id,reply,payload}=call;
            const subsequent=[];
            for (let j=idx+1;calls[j]?.system.length===1725;j++) subsequent.push(calls[j]);
            const b=subsequent[0]?.payload;
            assert.equal(b?.operation,'bind-segment-assets',id+' 缺真实绑定');
            assert.equal(b.assets.length,payload.assets.length);
            const byCode=new Map(payload.assets.map((a,i)=>{
                assert.deepEqual({...a,id:b.assets[i].id},b.assets[i],id+' 资产短码发生漂移');
                return [a.id,b.assets[i].id];
            }));
            const ep={id:b.episodeId,title:payload.title,script:b.episodeScript};
            const project={episodes:[ep],assets:payload.assets,segments:[]};
            const metadata=new Map();
            let generated=0;
            ref.UC=()=>String(++generated);
            const draft=ref.pj(project,{operation:'segments',episodeId:ep.id},reply,{divisionBeats:metadata});
            assert.equal(draft.segments.length,b.segments.length,id+' 拟拍数');
            // pj allocated fresh IDs. Map those and only those identifiers to
            // the UUIDs recorded by the next real request before running bCe.
            const beats=new Map();
            draft.assets=b.assets;
            draft.segments.forEach((s,n)=>{
                beats.set(b.segments[n].id,metadata.get(s.id));
                s.id=b.segments[n].id;
                s.assetIds=s.assetIds.map(key=>byCode.get(key));
            });
            const sc=JSON.parse(ref.SCe(draft,ep.id)[1].content);
            const rows=ref.Sj(ep.script,b.assets.filter(a=>a.kind==='character').map(a=>a.name));
            const actual=engine.plan.studioScriptLines(ep.script,b.assets);
            const lineView=lines=>lines.map(({text,kind,spoken,part})=>({text,kind,spoken,part}));
            eq(lineView(actual),lineView(rows),id+' 逐行原文和时长');
            const want=rows.map(row=>ref.lL(row));
            const segs=JSON.parse(reply).segments;
            let bound, used=0;
            const options={
                episode:{...ep,adaptedScript:ep.script},scriptText:ep.script,project:{...project,assets:b.assets},
                uid:()=>b.segments[used++].id,
            };
            const isolated=await engine.plan.planEpisodeAndAssets({...options,enableTwoStepBinding:false,llm:async()=>JSON.parse(reply)});
            eq(views(isolated.segments),views(draft.segments),id+' 逐拍候选');
            eq(isolated.questions,draft.questions,id+' 逐拍问题');
            for (const binding of subsequent) {
                const raw=JSON.parse(binding.reply);
                let projected;
                try { projected=ref.bCe(draft,ep.id,ref.BC(binding.reply)); }
                catch (error) {
                    assert.equal(error.code,'DRAMA_STUDIO_PLAN_INVALID');
                    assert.throws(()=>engine.plan.applyStudioSegmentBindings(raw,isolated.segments,b.assets),{message:error.message});
                    stats.rejected++;
                    continue;
                }
                const notes=[];
                const got=engine.plan.applyStudioSegmentBindings(raw,isolated.segments,b.assets,x=>notes.push(...x));
                eq(views(got),views(projected.segments),binding.id+' 逐拍绑定');
                eq([...new Set([...isolated.questions,...notes])],projected.questions,binding.id+' 连续性提醒');
                bound=ref.qEt(projected,ep.id,beats);
            }
            assert.ok(bound,id+' 未找到原版可接受的回包');
            let sent=0;
            used=0;
            const out=await engine.plan.planEpisodeAndAssets({...options,llm:async(system,user)=>{
                if (!sent++) {
                    const request=JSON.parse(user.slice(user.indexOf('{')));
                    eq(request.lines.map(row=>row.seconds),want,id+' 行时长');
                    return JSON.parse(reply);
                }
                if (sent===2) eq(bindingRequest(JSON.parse(user)),bindingRequest(sc),id+' 绑定输入');
                return JSON.parse(subsequent[sent-2].reply);
            }});
            assert.equal(sent,subsequent.length+1,id+' 绑定请求次数');
            eq(views(out.segments),views(bound.segments),id+' 合段');
            const archive=({version,segmentIds,cuts,beats})=>({version,segmentIds,cuts,beats});
            eq(archive(out.division),archive(bound.episodes[0].division),id+' 切点及拍档案');
            eq(out.questions,bound.questions,id+' 合段问题');
            for (const seg of out.segments) eq({beats:seg.plannedBeats},{beats:out.division.beats?.[seg.id]},id+' 已存逐拍信息');
            stats.episodes++;
            stats.proposals+=segs.length;
            stats.beats+=beats.size;
            stats.bindings+=subsequent.length;
            stats.segments+=out.segments.length;
        }
    }
    assert.deepEqual(stats,{novel:16,tighten:17,episodes:11,proposals:122,beats:149,bindings:13,rejected:2,segments:89});
    assert.equal(verbatim.accepted+verbatim.rejected,33);
    return {...stats,verbatim};
}
