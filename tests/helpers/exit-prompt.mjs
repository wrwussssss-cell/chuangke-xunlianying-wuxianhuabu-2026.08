// Differential checks use the actual board, final prompt, version map and messages.
// No private fixtures, archive paths or generated prompts are staged with the program.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import {sandbox} from '../drama-system-capture.mjs';
import {loadServer} from './exit-server.mjs';

const read=file=>JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/u,''));
const hash=text=>createHash('sha256').update(text).digest('hex');
const studio=readFileSync(new URL('../../static/js/drama-studio.js',import.meta.url),'utf8');
const standard=({storyEvidence,referenceMode,visibleText,...card})=>card;
function compare(actual,expected,tag) {
    if (expected===actual) return;
    let i=0;
    while (i<Math.min(actual.length,expected.length) && actual[i]===expected[i]) i++;
    assert.fail(tag+' 第 '+(i+1)+' 字不同，实际 '+actual.length+' 字，原版 '+expected.length+' 字');
}

function workbench(context) {
    Object.assign(context,{location:{hash:''},document:{getElementById:()=>({})}});
    return vm.runInContext(studio.replace(/\binit\(\);\s*\}\)\(\);\s*$/u,[
        'commit=next=>{project=next};',
        'config={video:{providerKind:"api",providerId:"chenyu",modelId:"h3"}};',
        'return {put(p,ep,s,composed){project=p;activeEpisode=ep.id;',
        'saveComposedPrompt({latest:()=>s,episode:ep,segment:s,allowWithoutImages:true},composed);',
        'const saved=project.episodes.find(e=>e.id===ep.id).segments.find(x=>x.id===s.id);',
        'return JSON.parse(JSON.stringify(saved));},',
        'bind(p,s){project=p;return segmentReferenceBindings(s)},',
        'imageText(a){project={style:"3D 漫剧"};const route={providerKind:"comfyui"};',
        'const prompt=adaptCharacterPromptForComfyTurnaround(effectiveAssetImagePrompt(a,route),a);',
        'return splitPropNegativePrompt(prompt,a,route).prompt},',
        'format:formatVideoPrompt,prepare:(p,s)=>{project=p;return prepareSegmentVideo(s,false,{...selectedEpisode(),confirmed:true},{direct:true})}};})();'
    ].join('\n')),context);
}

function verifySnapshots({base,api,engine,app}) {
    const records=[];
    for (const [title,ep,part,size] of [['B',9,1,2287],['B',1,6,3053],['A',2,3,2970]]) {
        const index=read(join(base,'基准','基准'+title+'.json'));
        const project=read(index.archive.path);
        if (title==='A') {
            const sheets=project.assets.filter(a=>a.kind==='character' && a.promptRule==='gpt-3d' && a.prompt);
            assert.ok(sheets.length>=4);
            for (const card of sheets) compare(app.imageText(card),card.prompt,'ComfyUI 图词二次包装');
        }
        const segment=project.segments.filter(s=>s.episodeId===project.episodes[ep-1].id)[part-1];
        const tag=title+' E'+ep+'S'+part;
        const input={...segment,assets:segment.assetIds,source:segment.sourceText,storyboardData:segment.storyboard};
        const result=engine.videoPrompt.compileSegmentPrompt({segment:input,storyboard:segment.storyboard,project});
        assert.equal(segment.prompt.length,size,tag);
        compare(result.prompt,segment.prompt,tag+' 原档');
        compare(result.prompt,api.ZV(project,segment),tag+' ZV');
        const assets=project.assets.filter(a=>segment.assetIds.includes(a.id));
        const refs=assets.filter(a=>api.Qi(a,segment)).map(a=>({assetId:a.id,versionId:api.Qi(a,segment).id})).reverse();
        const voiced=segment.storyboard.characterIds.filter(id=>segment.storyboard.shots.some(s=>s.dialogue.some(d=>d.characterId===id)));
        const audioRefs=voiced.map(assetId=>({assetId}));
        const submitted=engine.core.compileSubmissionPrompt({editorPrompt:result.prompt,project,assets,segment:input,refs,audioRefs});
        compare(submitted,api.xb(project,segment,refs,audioRefs),tag+' xb 图片/音色');
        assert.equal(submitted.includes('【画风】'),title==='A');
        // Same mappings and the same refusal on a lost upload or an altered speech cue.
        const reject=(editorPrompt,uploads)=>{
            let reason;
            assert.throws(()=>api.xb(project,{...segment,prompt:editorPrompt},uploads,audioRefs,{submission:true}),
                err=>{reason=err.message;return Boolean(reason)});
            assert.throws(()=>engine.core.compileSubmissionPrompt({editorPrompt,project,assets,segment:input,
                refs:uploads,audioRefs,submission:true}),{message:reason});
        };
        reject(result.prompt,[]);
        reject(result.prompt.replace(/\(S\d+\) says/u,'(S99) says'),refs);
        reject(result.prompt.replace('[Shot 1]','[Shot 1] 3s'),refs);
        const legacy=result.prompt.replace(/^(<Subject \d+> \(S\d+\)) says in an off-screen voiceover: (.+)$/gmu,
            '画外音\n$1 says:\n$2');
        compare(engine.core.compileSubmissionPrompt({editorPrompt:legacy,project,assets,segment:input,refs,audioRefs}),
            api.xb(project,{...segment,prompt:legacy},refs,audioRefs),tag+' 旧画外音格式');
        if (ep===9) {
            assert.match(result.prompt,/<Subject2>.*\n<Subject2>，S2 .*固定的声音/u);
            assert.match(submitted,/<Subject2>.*<Picture \d+>/u);
        }
        records.push({tag,size,images:refs.length,voices:audioRefs.length});
    }
    return records;
}

function checkInline({base,app,engine}) {
    const project=read(join(base,'B验收','项目.json'));
    let items=0,props=0;
    for (const episode of project.episodes) for (const original of episode.segments) {
        const storyboard=original.storyboardData;
        const segment={...original,promptFormat:'high-drama-v1'};
        // The saved segments predate the removal of the voice-only pruning pass.
        segment.assets=Array.from(new Set([...segment.assets,...storyboard.characterIds]));
        for (const id of original.assets) {
            const card=project.assets.find(a=>a.id===id);
            if (card.storyEvidence || card.referenceMode==='text' || !engine.core.findInlineSubject(
                original.prompt,project.assets,a=>a.id===id)) continue;
            const altered={...project,assets:project.assets.map(a=>a.id===id?{...a,referenceMode:'text'}:a)};
            const references=app.bind(altered,segment);
            const binding=references.find(a=>a.id===id);
            assert.ok(binding.inlineText && binding.subject===null && !binding.picture,card.kind);
            const input={segment,references,storyboard,project:altered,episode};
            const result=engine.videoPrompt.compileSegmentPrompt(input);
            const ref=result.compiledRefs.find(r=>r.id===id);
            assert.ok(ref?.inlineText && ref.subject===null,card.kind);
            compare(result.prompt,engine.videoPrompt.compileSegmentPrompt(input).prompt,'重复编译');
            const description=engine.videoPrompt.inlineDescription(ref,segment,episode,result.compiledRefs);
            const body=result.prompt.split('[Shot 1]')[1].split('【禁止项】')[0];
            assert.ok(description && body.includes(description),'不用图未进入 Shot '+card.name);
            if (card.kind==='prop') {
                assert.ok(body.includes(card.description.trim().replace(/[；;，,。.\s]+$/u,'')),card.name+' 描述被截断');
                props++;
            }
            const compiled=engine.core.compileSubmissionPrompt({editorPrompt:result.prompt,segment,project:altered,
                assets:altered.assets.filter(a=>segment.assets.includes(a.id))});
            for (const text of [result.prompt,compiled]) {
                assert.ok(!engine.core.findInlineSubject(text,altered.assets,a=>a.id===id),'文字卡出现在 Subject');
                assert.ok(!text.includes('<Picture ') && text.split('[Shot 1]')[1].includes(description));
            }
            items++;
        }
    }
    assert.deepEqual({items,props},{items:264,props:19});
    return {items,props};
}

export function verifyPrompt({base,source,rows}) {
    const {ctx:api}=loadServer(source);
    const {engine,context}=sandbox(), app=workbench(context);
    const details=[];
    let restricted=0,evidence=0,voices=0,shots=0;
    for (const row of rows) {
        const {tag,segment,nativeProject:doc,nativeSegment:native,result}=row;
        const project={...row.project,assets:row.projectAssets.map(standard)};
        const edit=engine.videoPrompt.compileSegmentPrompt({...row,project,projectAssets:project.assets});
        compare(edit.prompt,native.prompt,tag+' 同回包编辑态');
        compare(edit.prompt,api.ZV(doc,native),tag+' ZV');
        compare(edit.header,api.ZQ(doc,native,new Map()),tag+' ZQ');
        assert.doesNotMatch(edit.prompt,/【画风】|<Picture |<Audio /u);
        const lines=edit.prompt.split('\n').filter(line=>line.startsWith('[Shot'));
        assert.deepEqual(lines,Array.from(row.storyboard.shots,(_,i)=>'[Shot '+(i+1)+']'),tag+' 分镜编号或秒数');
        shots+=lines.length;
        const saved=app.put(row.project,row.episode,segment,result);
        assert.equal(saved.needsReview,false,tag+' 待复核');
        assert.equal(saved.cameraReviewPending,undefined);
        assert.equal(saved.promptFormat,'high-drama-v1');
        assert.equal(JSON.stringify(saved.storyboardData),JSON.stringify(native.storyboard),tag+' 工作台回读');
        compare(app.format(saved.prompt,saved),result.prompt,tag+' 编辑框');
        const assets=project.assets.filter(a=>segment.assets.includes(a.id));
        const input={segment:saved,project,assets,editorPrompt:edit.prompt};
        const submitted=engine.core.compileSubmissionPrompt(input);
        compare(submitted,api.xb(doc,native,[]),tag+' xb');
        const bytes=Buffer.byteLength(submitted);
        if (bytes>10000) {
            let reason;
            assert.throws(()=>api.xb(doc,native,[],[],{submission:true}),err=>{reason=err.message;return /10,000/u.test(reason)});
            // F-10 adds byte accounting only. The unpictured rejection and its
            // original message must still match xb exactly.
            const overLimit = error=>{
                assert.equal(error.message.slice(0,reason.length),reason);
                const parts=/^。资产头 (\d+) B \/ 人物站位 (\d+) B \/ 分镜正文 (\d+) B \/ 尾与画风 (\d+) B$/u.exec(error.message.slice(reason.length));
                assert.ok(parts,tag+' 分块字节明细');
                assert.equal(parts.slice(1).reduce((n,s)=>n+Number(s),0),bytes);
                return true;
            };
            assert.throws(()=>engine.core.compileSubmissionPrompt({...input,submission:true}),overLimit);
            assert.throws(()=>app.prepare(project,{...saved,prompt:edit.prompt}),overLimit);
            restricted++;
        } else {
            compare(app.prepare(project,{...saved,prompt:edit.prompt}).prompt,submitted,tag+' 工作台提交检查');
            compare(engine.core.compileSubmissionPrompt({...input,submission:true}),
                api.xb(doc,native,[],[],{submission:true}),tag+' 提交检查');
        }
        if (result.prompt!==edit.prompt) {
            const parts=result.prompt.split('【禁止项】');
            assert.equal(parts[0],edit.prompt.split('【禁止项】')[0],tag);
            const actual=engine.core.compileSubmissionPrompt({...input,editorPrompt:result.prompt,
                project:row.project,assets:row.projectAssets.filter(a=>segment.assets.includes(a.id))});
            assert.match(actual,/按原文清晰显示「/u,tag);
            assert.ok(actual.includes(engine.core.videoPromptTail),tag);
            evidence++;
        }
        for (const ref of edit.compiledRefs.filter(r=>r.voiceOnlyInSegment)) {
            const k=ref.subject;
            assert.ok(saved.assets.includes(ref.id));
            assert.ok(edit.header.includes('<Subject'+k+'>'+ref.name+'是画外声音来源。本段仅闻其声，该人物始终不出镜。'));
            assert.ok(edit.header.includes('S'+k+' 为画外声。S'+k+'始终使用一种固定的声音：'));
            voices++;
        }
        details.push({tag,shots:lines.length,bytes,edit:hash(edit.prompt),submit:hash(submitted),questions:result.checks.length});
    }
    assert.equal(details.length,89);
    assert.equal(shots,607);
    assert.equal(evidence,6);
    assert.equal(restricted,44);
    assert.ok(voices>=3);
    const samples=verifySnapshots({base,api,engine,app});
    const inline=checkInline({base,app,engine});
    return {stats:{segments:details.length,shots,evidence,voices,restricted,inline,samples},details};
}
