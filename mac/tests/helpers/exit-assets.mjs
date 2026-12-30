// Offline projections for real 3.0.9 asset exits. Request bodies, replies and
// project media remain outside Git. No model, file-backed service or API runs.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {sandbox} from '../drama-system-capture.mjs';
import {loadServer} from './exit-server.mjs';

const read = f=>fs.readFileSync(f,'utf8');
const json = f=>JSON.parse(read(f));
const digest = s=>createHash('sha256').update(s).digest('hex');
const plain = x=>JSON.parse(JSON.stringify(x));

function assetServer(source) {
    const {ctx,run,range,fns,add}=loadServer(source);
    fns('FIt','up','zCe','bEt','jEt','zEt');
    add('GV','wC','U0','MH','MU');
    run('var '+range('LIt={人物:',';function _It(')+';var '+range('UH=/(?:们',';s(MU,')+
        ';var '+range('wEt=5,SEt=',';function bEt(')+';var '+range('wI=Object.freeze([',',iB=',1800000)+';');
    return ctx;
}

// The host allocates storage identifiers, the studio service owns model fields.
const card = ({id,kind,name,description,prompt,englishName,voice,promptRule,imagePrompt})=>
    plain({id,kind,name,description,prompt,englishName,voice,promptRule,imagePrompt});
const horizontal = /16:9 横版，四视图同脸/u;
function assertSingleLayout(prompt,label) {
    assert.ok(!(horizontal.test(prompt) && /竖幅|9[:：]16\s*竖/u.test(prompt)),label+' 混用单人竖幅和横版四视图');
}

export async function verifyAssets({base,source}) {
    const ref=assetServer(source), {engine}=sandbox(), {assetPrompt,bible,skills}=engine;
    const evidence=createHash('sha256');
    let batch=0, count=0, scenes=0, live=0, sheets=0, legacy=0, rebind=0;
    for (const topic of ['A','B']) {
        const dir=path.join(base,topic);
        const cartoon=topic==='A';
        const saved=json(path.join(dir,'项目.json'));
        const style=cartoon?'3D 漫剧':'真人写实';
        for (const file of fs.readdirSync(dir).filter(f=>f.endsWith('.meta.json')).sort()) {
            const meta=json(path.join(dir,file));
            if (meta.ep>(cartoon?2:9) || !['assets','资产提示词'].includes(meta.step)) continue;
            const stamp=topic+'/'+meta.n;
            const request=read(path.join(dir,meta.n+'.request.json'));
            assert.equal(digest(request),meta.hash,stamp);
            const [system,user]=JSON.parse(request).message.split('\n\n【任务输入】\n\n');
            const reply=json(path.join(dir,meta.n+'.response.json'));
            assert.ok(reply.prompt.includes(system),stamp);
            evidence.update(meta.n).update(meta.hash).update(reply.reply.text);
            const payload=JSON.parse(user.slice(user.indexOf('{')));
            const raw=JSON.parse(reply.reply.text);
            // Replay the actual route. The A capture is the old studio-assets-3d
            // contract and must not be repackaged as a GPT-3D character response.
            const settings={artStyle:cartoon?'3d':'realistic',ratio:payload.videoRatio || '9:16'};
            if (meta.step==='assets') {
                const episode={id:'e',...payload.episode},project={title:payload.title,settings,
                    episodes:[episode],segments:[],assets:payload.existingAssets};
                const imageRoute='rh-cn';
                if (cartoon && meta.ep===1) assert.ok(meta.loaded.includes('studio-assets-3d/SKILL.md'));
                let serial=0;
                ref.UC=()=>String(++serial);
                const target=ref.pj(project,{operation:'assets',episodeId:episode.id},reply.reply.text);
                serial=0;
                const actual=await bible.buildOrMergeProjectBible({project:{...project,style},episode,
                    imageRoute,custom:false,newAsset:item=>({...item,id:'asset-'+(++serial)}),
                    llm:async(sys,input)=>{
                        assert.equal(digest(sys),meta.systemHash,stamp+' 原请求入口');
                        assert.equal(JSON.parse(input.slice(input.indexOf('{'))).episode.script,episode.script);
                        return JSON.parse(reply.reply.text);
                    }});
                assert.deepEqual(plain(actual.assets.map(card)),plain(target.assets.map(card)),stamp+' pj(assets)');
                assert.deepEqual(plain(actual.warnings),plain(target.questions),stamp+' questions');
                // Counterfactual bEt rescan. Restrict the saved segments to the
                // pre-extraction catalogue, then feed both engines the same
                // verbatim response. The original live extraction had no segments.
                const known=new Set(payload.existingAssets.map(a=>a.id));
                const segments=saved.episodes[meta.ep-1].segments.map(s=>({...s,assets:s.assets.filter(id=>known.has(id))}));
                const flat=segments.map(s=>({id:s.id,title:s.title,sourceText:s.source,assetIds:s.assets,
                    versions:s.outputs,episodeId:episode.id}));
                serial=0;
                const rebound=ref.pj({...project,segments:flat},{operation:'assets',episodeId:episode.id},reply.reply.text);
                serial=0;
                const rescanned=bible.applyStudioAssets({project:{...project,style},episode:{...episode,segments},
                    raw,newAsset:item=>({...item,id:'asset-'+(++serial)}),options:{imageRoute,custom:false}});
                assert.deepEqual(plain(rescanned.warnings),plain(rebound.questions),stamp+' bEt(questions)');
                assert.deepEqual(plain(rescanned.segments.map(s=>s.assets)),plain(rebound.segments.map(s=>s.assetIds)),stamp+' bEt(ids)');
                rebind+=segments.length;
                const fresh=actual.assets.slice(project.assets.length);
                for (const a of fresh) {
                    if (cartoon && a.kind==='character') {
                        assertSingleLayout(a.prompt,stamp);
                        assert.equal(a.promptRule,'3d');
                        assert.ok(!a.prompt.includes(assetPrompt.CHAR_LORA_TAIL));
                        legacy++;
                    }
                    if (!cartoon && a.kind==='character') {
                        const adapted=assetPrompt.formatAssetPromptResult(a,a,a.promptRule,{imageRoute:'comfyui'});
                        assert.equal(adapted.prompt.split(assetPrompt.CHAR_LORA_TAIL).length,2,stamp+' F-07');
                        live++;
                    }
                }
                count+=fresh.length;
                batch++;
            } else {
                const asset={id:meta.seg,kind:'scene',...payload.target,prompt:''};
                const project={settings,title:payload.title,assets:[asset],episodes:payload.episodes,segments:[]};
                const expected=ref.pj(project,{operation:'asset-prompt',assetId:asset.id},reply.reply.text);
                const subject={...asset}, warnings=[];
                const prompt=await assetPrompt.buildAssetImagePrompt({asset:subject,warnings,
                    project:{...project,style,assets:[subject,...payload.others.map(r=>({...r,kind:'scene'}))]},
                    custom:false,llm:async(sys,input)=>{
                        assert.equal(sys.length,5482);
                        assert.equal(digest(sys),'c210dfb10d20ef0cf6bdcf2cdbb521cec2489f86a1a4a01ea7b48668bfab478a');
                        assert.deepEqual(JSON.parse(input.slice(input.indexOf('{'))),payload,stamp+' 旧场景输入');
                        return raw;
                    }});
                assert.deepEqual(card({...subject,prompt}),card(expected.assets[0]),stamp+' pj(asset-prompt)');
                assert.deepEqual(warnings,plain(expected.questions),stamp+' pj(asset-prompt questions)');
                scenes++;
            }
        }
    }
    assert.equal(evidence.digest('hex'),'4936139c02cb39e06a2ff2a246a9dabb9a7efdc553af4db131d1794488cbad84');
    assert.deepEqual([batch,count,legacy,live,scenes,rebind],[11,80,5,10,30,89]);

    // The project may have additional episodes since step 4. Pin the four
    // original card IDs and exported bytes rather than the live project revision.
    const index=read(path.join(base,'基准','基准A.json'));
    assert.equal(digest(index),'45b6690feb59e0f720fefa7462a04d890f0884a543dcdd181f7fd52850c9d755');
    const anchor=JSON.parse(index);
    const archive=json(anchor.archive.path);
    assert.equal(archive.projectId,anchor.projectId);
    for (const kind of ['character','scene','prop']) {
        assert.equal(skills.resolveAssetPromptRule(kind,'3D 漫剧',{}),ref.Wa(archive,kind));
        assert.equal(skills.resolveAssetPromptRule(kind,'3D 漫剧',{imageRoute:'comfyui'}),ref.Wa(archive,kind));
    }
    for (const imageRoutes of [{character:'chenyu',scene:'gpt-image-2.6'}, {character:'gpt-image-2.6',scene:'rh-cn'}]) {
        const settings={...archive.settings,imageRoutes};
        for (const kind of Object.keys(imageRoutes)) {
            assert.equal(skills.resolveAssetPromptRule(kind,'3D 漫剧',{settings}),ref.Wa({settings},kind));
        }
    }
    for (const [id,entry] of Object.entries(anchor.assets).filter(([,a])=>a.kind==='character')) {
        const a=archive.assets.find(a=>a.id===id);
        const exported=read(entry.file.path);
        assert.equal(digest(exported),entry.file.sha256);
        assert.equal(a.prompt+'\n',exported);
        assert.equal(a.promptRule,'gpt-3d');
        assert.equal(assetPrompt.withoutGpt3dSheet(a.prompt),ref.HV(a.prompt));
        const body=ref.pb(a.prompt);
        const wrapped=assetPrompt.wrapGpt3dCharacterSheet(body);
        assert.equal(wrapped,ref.GV(body));
        assert.equal(wrapped,a.prompt);
        assert.ok(horizontal.test(wrapped) && wrapped.includes('负面提示词：'));
        assertSingleLayout(wrapped,a.name);
        assert.equal(assetPrompt.wrapGpt3dCharacterSheet(wrapped),wrapped);
        assert.equal(assetPrompt.formatAssetPromptResult({prompt:body},{kind:'character',name:a.name},
            'gpt-3d',{imageRoute:'comfyui'}).prompt,wrapped);
        sheets++;
    }
    assert.equal(sheets,4);
    return {batch,count,legacy,live,scenes,sheets,rebind};
}
