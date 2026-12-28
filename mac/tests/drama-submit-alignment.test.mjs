import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { randomUUID } from 'node:crypto';

const readScript = name => readFileSync(new URL('../static/js/' + name, import.meta.url), 'utf8');
const core = readScript('drama-engine/aifisher-core.js');
const studio = readScript('drama-studio.js');
const window = {};
runInNewContext(core, {window});
const {compileSubmissionPrompt: compile, soundSource} = window.DramaEngine.core;

const assets = [
    {id:'c', name:'小齐', englishName:'Xiao Qi', kind:'character', voiceAudio:{url:'/assets/sample.mp3'}},
    {id:'s', name:'河畔（夜）', kind:'scene', description:'芦苇丛。'},
    {id:'p', name:'钥匙', kind:'prop', description:'铜钥匙。'},
].map(asset=>({...asset, adopted:'v1', versions:['v1','v2'].map(id=>({id,url:'/assets/'+asset.id+id+'.png',visualDescription:'采用图外观'}))}));
const refs = [{asset:'p'},{asset:'s'},{asset:'c'}];
const editorPrompt = [
    '<Subject1>Xiao Qi是小齐，青年，绿衬衫。',
    '<Subject1>，S1 永远是说话人。S1始终使用一种固定的声音：青年男声。',
    '<Subject2>父亲是画外声音来源。本段仅闻其声，该人物始终不出镜。',
    '<Subject 3>是河畔（夜）场景。',
    '<Subject 4>是钥匙道具。',
    '人物站位：小齐左手扶船。',
    '[Shot 1]',
    '<Subject 1> (S1) says in an off-screen voiceover: <d>[Chinese]钥匙？</d>',
    '<Subject 2> (S2) says:\n<d>[Chinese]在家。</d>',
    '【禁止项】','文字/UI',
].join('\n\n');
const input = {assets,refs,editorPrompt,style:'3D 漫剧'};

function savedTextSession(textId){
    const catalog=assets.map(a=>({...a,description:a.description || '绿衬衫青年',
        ...(a.id===textId && {referenceMode:'text'})}));
    const seg={id:'s',assets:catalog.map(a=>a.id),source:'小齐扶船。',prompt:editorPrompt,
        seconds:11,outputs:[],promptBindingVersion:1,dialogue:[]};
    const initial={id:'demo',style:'真人写实',ratio:'9:16',assets:catalog,
        episodes:[{id:'ep',confirmed:true,assetsConfirmed:true,segments:[seg]}]};
    return runInNewContext(studio.replace(/\binit\(\);\s*\}\)\(\);\s*$/u,`
        project=initial;
        activeEpisode='ep';
        config={video:{providerKind:'api',providerId:'chenyu',modelId:'h3'}};
        const saved=project.episodes[0].segments[0];
        function snapshot(segment){
            const pictures=videoReferences(segment,false);
            return {...segment,promptPictures:pictures,promptReferenceReview:referenceReviewKey(pictures),
                promptBasis:segmentBasis(segment)};
        }
        return {saved:snapshot(saved),snapshot,pending:promptWorkPending,needsVideo:fullAutoNeedsVideo,
            prepare:(segment,direct=false)=>prepareSegmentVideo(segment,false,selectedEpisode(),{direct})};
    })();`),{initial,window,location:{hash:''},document:{getElementById:()=>({value:''})}});
}

test('已选文字但仍保留旧 Subject 的未出片稿待重编，直接提交和常规提交都要核对',()=>{
    for(const id of ['c','s','p']){
        const h=savedTextSession(id);
        assert.equal(h.pending(h.saved),true,id);
        for(const direct of [false,true]) assert.throws(()=>h.prepare(h.saved,direct),/不用图|重写|重编/u);
        const declarations={c:'Xiao Qi是小齐，青年，绿衬衫。',s:'是河畔（夜）场景。',p:'是钥匙道具。'};
        const headers=Object.keys(declarations).filter(key=>key!==id).map((key,i)=>'<Subject '+(i+1)+'>'+declarations[key]);
        const updated=[...headers,'人物站位：小齐左手扶船。','[Shot 1]','河畔（夜）芦苇丛里，穿绿衬衫的小齐拿起铜钥匙。'].join('\n');
        const rewritten=h.snapshot({...h.saved,prompt:updated});
        assert.equal(h.pending(rewritten),false);
        assert.equal(h.prepare(rewritten).refs.some(ref=>ref.asset===id),false);
    }
});

test('旧画外角色按本段保存的真实声源核对，别集同名人物和 Shot 里的原文不受影响',()=>{
    const h=savedTextSession('c');
    const voice='<Subject1>小齐是画外声音来源。本段仅闻其声，该人物始终不出镜。';
    const old={...h.saved,assets:['s','p'],prompt:editorPrompt.replace('<Subject1>Xiao Qi是小齐，青年，绿衬衫。',voice)};
    assert.equal(h.pending(h.snapshot(old)),false);
    const board={shots:[{dialogue:[{characterId:'c',text:'钥匙？',voiceover:true}]}]};
    const linked=h.snapshot({...old,storyboardData:board});
    assert.equal(h.pending(linked),true);
    assert.throws(()=>h.prepare(linked,true),/不用图/u);
    const quoted=h.snapshot({...linked,prompt:'[Shot 1]\n工作记录的原文如下。\n'+voice});
    assert.equal(h.pending(quoted),false);
});

test('旧成片和原任务快照可沿用，重新生成才核对文字声明，固定版本及主动少传图不误拦',()=>{
    const h=savedTextSession('p');
    const previous={editorPrompt,prompt:'原请求快照',basis:h.saved.promptBasis,references:h.saved.promptPictures,chenyu:true};
    const delivered={...h.saved,adopted:'movie',outputs:[{id:'movie',url:'/output/video.mp4',snapshot:previous}]};
    assert.equal(h.pending(delivered),false);
    assert.equal(Boolean(h.needsVideo(delivered)),false);
    assert.throws(()=>h.prepare(delivered,true),/不用图|重编/u);
    const pending={...h.saved,requestKey:'old',requestSnapshot:previous};
    assert.equal(h.pending(pending),false);
    assert.equal(h.prepare(pending,true).snapshot,previous);
    assert.equal(h.prepare(pending).prompt,previous.prompt);
    const pinned=h.snapshot({...h.saved,versions:{p:'v1'}});
    assert.equal(h.pending(pinned),false);
    assert.equal(h.prepare(pinned).refs.find(ref=>ref.asset==='p').version,'v1');
    const images=savedTextSession(null);
    const partial=images.snapshot({...images.saved,chenyuRefs:['s']});
    assert.equal(images.pending(partial),false);
    assert.deepEqual(Array.from(images.prepare(partial).refs,r=>r.asset),['s']);
});

test('仅对实际上传的声音样本绑定音色，保留画外音、声源编号及台词',()=>{
    const text = compile({...input,audioRefs:[{assetId:'c'}]});
    assert.match(text, /<Audio 1>是<Subject1>的声音音色参考/u);
    assert.match(text, /<Subject 1>这句话的声音音色参考<Audio 1>。\n<Subject 1> \(S1\) says in an off-screen voiceover: <d>\[Chinese\]钥匙？<\/d>/u);
    assert.match(text, /<Subject2>父亲是画外声音来源/u);
    assert.equal(text.match(/永远是说话人/gu).length,1);
    assert.doesNotMatch(text,/绿衬衫|青年男声/u);
    assert.doesNotMatch(compile(input),/<Audio/u);
    assert.throws(()=>compile({...input,audioRefs:[{asset:'p'}]}));
});

test('0 / 1 / 8 图，混合文字与图片、拒绝越界及重复绑定',()=>{
    const noImages = compile({...input,refs:[],style:'真人写实'});
    assert.match(noImages,/绿衬衫/u);
    assert.match(noImages,/钥匙道具，铜钥匙。/u);
    assert.doesNotMatch(noImages,/【画风】|<Audio|<Picture/u);
    assert.equal(compile({...input,refs:[{asset:'c'}]}).match(/<Picture/gu).length,1);
    assert.throws(()=>compile({...input,refs:[{asset:'c'},{asset:'c'}]}));
    assert.throws(()=>compile({...input,refs:[{asset:'missing'}]}));
    const eight = Array.from({length:8},(_,i)=>({id:'p'+i,kind:'prop',name:'道具'+i}));
    const many = compile({
        editorPrompt:eight.map((a,i)=>'<Subject '+(i+1)+'>是'+a.name+'道具。').join('\n')+'\n人物站位：静物。',
        assets:eight,refs:eight.map(a=>({asset:a.id})).reverse(),
    });
    assert.match(many,/<Subject 1>是<Picture 8>中的道具0道具/u);
    assert.equal(many.match(/<Picture/gu).length,8);
});

test('五类声源模板与未建卡台词',()=>{
    assert.equal(soundSource('AI').voice,'系统音（画外，冰冷平稳的电子合成女声）');
    assert.equal(soundSource('系统','',{settings:{systemVoice:'male'}}).voice,'系统音（画外，低沉平稳的电子合成男声）');
    for (const [name,text] of [['广告','激昂夸张的广告配音'],['喇叭','带回声的广播腔'],['新闻','从屏幕里传出的播音腔'],['听筒','略带电流失真']]){
        assert.ok(soundSource(name).voice.includes(text));
    }
    assert.equal(soundSource('村民','气喘').fixed,false);
    const system = '系统音（画外，冰冷平稳的电子合成女声）';
    const prompt = editorPrompt.replace('[Shot 1]', '[Shot 1]\n'+system+'：“计时开始。”').replace('钥匙？',system+'：这是录音。');
    const text = compile({...input,editorPrompt:prompt,project:{settings:{systemVoice:'male'}}});
    assert.match(text,/系统音（画外，低沉平稳的电子合成男声）：“计时开始。”/u);
    assert.ok(text.includes('<d>[Chinese]'+system+'：这是录音。</d>'));
});

test('音频顺序独立于图片顺序，未出镜角色只绑定声音',()=>{
    const father = {id:'vo',name:'父亲',kind:'character'};
    const cast = [...assets.map(asset=>({...asset,englishName:''})),father];
    const mixed = {...input,assets:cast,audioRefs:[{assetId:'vo'},{assetId:'c'}]};
    const prompt = compile(mixed);
    assert.match(prompt,/<Subject1>Xiao Qi是<Picture 3>/u);
    assert.match(prompt,/<Audio 2>是<Subject1>的声音音色参考/u);
    assert.match(prompt,/<Audio 1>是<Subject2>的声音音色参考/u);
    assert.match(prompt,/<Subject 2>这句话的声音音色参考<Audio 1>。\n<Subject 2> \(S2\) says:/u);
    assert.throws(()=>compile({...mixed,refs:[...refs,{asset:'vo'}]}),/仅为画外声音/u);
    assert.throws(()=>compile({...mixed,editorPrompt:editorPrompt.replace('小齐','他人')}),/未能匹配/u);
});

test('工作台提交的请求使用实际顺序和锁定版本，编辑态、重试快照和无图线路相互独立',async()=>{
    const segment = {id:'seg',assets:['c','s','p'],versions:{c:'v2'},chenyuRefs:['p','s','c'],prompt:editorPrompt,
        promptBindingVersion:1,seconds:11,outputs:[],source:'小齐扶船。'};
    const initial = {id:'proj',style:'3D 漫剧',ratio:'9:16',assets,episodes:[{id:'e',confirmed:true,segments:[segment]}]};
    const requests = [];
    const api = runInNewContext(studio.replace(/\binit\(\);\s*\}\)\(\);\s*$/u, `
        project=initial;
        activeEpisode='e';
        config={video:{providerKind:'api',providerId:'chenyu',modelId:'h3'}};
        publishProduction=async()=>({projectId:'server',revision:1});
        // No media, network or generation calls. Use real prepare, reference ordering and submit serialization.
        referenceImageReady=()=>true;
        const saved=project.episodes[0].segments[0];
        saved.promptPictures=videoReferences(saved);
        saved.promptReferenceReview=referenceReviewKey(saved.promptPictures);
        api=async(path,options)=>{
            requests.push({path,body:JSON.parse(options.body)});
            return {data:{jobId:'mock'}};
        };
        function prepare(segment){return prepareSegmentVideo(segment,false,project.episodes[0],{direct:isTelaFl2vaRoute()});}
        return {
            prepare,
            startEndFrames:()=>{config.video={providerKind:'api',providerId:'tela',modelId:'tela-fl2va-turbo8'};},
            send:async segment=>{
                const prepared=prepare(segment);
                await submit('video',prepared.prompt,{...prepared,seconds:segment.seconds,ratio:project.ratio,episodeId:'e',target:{targetId:segment.id}});
                return prepared;
            },
        };
    })();`),{
        window, initial, requests, crypto:{randomUUID}, location:{hash:''},document:{getElementById:()=>({value:''})},
    });
    const prepared = await api.send(segment);
    assert.equal(requests.length,1);
    const {path,body} = requests[0];
    assert.equal(path,'/api/drama/generation-jobs');
    assert.equal(body.prompt,prepared.snapshot.prompt);
    assert.equal(body.params.aspectRatio,'9:16');
    assert.equal(body.params.durationSec,11);
    assert.deepEqual(Array.from(body.referenceImages,i=>[i.mediaId,i.versionId,i.order]),[['p','v1',1],['s','v1',2],['c','v2',3]]);
    assert.match(body.prompt,/<Subject1>Xiao Qi是<Picture 3>中的人物，采用图外观。/u);
    assert.match(body.prompt,/<Subject 3>是<Picture 2>中的河畔（夜）场景。/u);
    assert.match(body.prompt,/<Subject 4>是<Picture 1>中的钥匙道具。/u);
    assert.match(body.prompt,/不要真人实拍质感。\n\n【禁止项】/u);
    assert.doesNotMatch(body.prompt,/<Audio|绿衬衫/u);
    assert.doesNotMatch(prepared.snapshot.editorPrompt,/【画风】|<Audio|<Picture/u);
    assert.equal(segment.prompt,editorPrompt);
    assert.throws(()=>api.prepare({...segment,chenyuRefs:['s','p','c']}),/核对|参考内容已改/u);
    const retried = api.prepare({...segment,requestKey:'saved',requestSnapshot:prepared.snapshot,chenyuRefs:[]});
    assert.equal(retried.prompt,body.prompt);
    api.startEndFrames();
    await api.send(segment);
    assert.equal(requests[1].body.referenceImages.length,0);
    assert.doesNotMatch(requests[1].body.prompt,/<Picture/u);
    assert.match(requests[1].body.prompt,/绿衬衫/u);
});
