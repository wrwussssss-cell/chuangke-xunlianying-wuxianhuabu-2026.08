// F-10 workbench regression. Exercise production selection, scanning, change
// detection and submission preparation. No boot, network, storage or orders.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {sandbox} from '../drama-system-capture.mjs';

const script=readFileSync(new URL('../../static/js/drama-studio.js',import.meta.url),'utf8');
const blocking='林舟穿红袍站在左窗旁。', action='中景，林舟拉紧红袍。音效：风声。';
const other='近景，林舟垂眸。音效：脚步声。', speech='<d>[Chinese]那件红袍呢？</d>';
const edits=[blocking,action].map(line=>({segmentId:'s',line,from:'红袍',to:'蓝衫'}));
const body=['','', '人物站位：'+blocking,'','[Shot 1]',action,'<Subject 1> (S1) says:',speech,'','[Shot 2]',other].join('\n');
const version=(id,extra={})=>({id,url:'/assets/'+id+'.png',sourceKind:'generated',...extra});
const json=value=>JSON.parse(JSON.stringify(value));

function fixture(firstDraft=false){
    const {context,engine:{core}}=sandbox();
    const actor={id:'c',kind:'character',name:'林舟',englishName:'Lin Zhou',voice:'低沉平稳',description:'旅行者',
        adopted:'v1',versions:[version('v1',firstDraft?{}:{visualDescription:'黑发红袍'}),
            version('v2',{sourceKind:'upload',appearance:{description:'短发蓝衫',edits}})]};
    const assets=[actor,...['scene','prop'].map((kind,i)=>({id:kind,name:['屋内','木盒'][i],kind,adopted:kind,
        versions:[version(kind),version(kind+'2')]}))];
    const board={characterIds:['c'],voiceOnlyCharacterIds:[],sceneId:'scene',propIds:['prop'],blocking,
        shots:[action,other].map(action=>({action,visibleCharacterIds:['c'],dialogue:[]}))};
    const s={id:'s',assets:['c','scene','prop'],versions:{},outputs:[],seconds:9,sceneId:'scene',source:'林舟站在窗前。',
        dialogue:[],endState:'仍在窗边',cameraHandoff:{direction:'向左'}};
    const initial={id:'test',style:'真人写实',ratio:'9:16',assets,episodes:[
        {id:'e',confirmed:true,segments:[s]},{id:'next',confirmed:true,segments:[{...s,id:'t',versions:{c:'v1'}}]}]};
    const calls=[],fields={};
    Object.assign(context,{initial,location:{hash:''},crypto:{randomUUID},
        document:{getElementById:id=>fields[id]??={value:'',checked:false}},
        scan:async(asset,ver,planner,{describeOnly})=>{
            calls.push([ver.id,describeOnly]);
            if(describeOnly) return {description:'黑发红袍',edits:[]};
            if(asset.kind==='scene') return {description:'右窗左门。'.repeat(70),edits:[
                {segmentId:'s',line:blocking,from:'左窗',to:'右窗'}]};
            return {description:'短发蓝衫',edits};
        }});
    const api=vm.runInContext(script.replace(/\binit\(\);\s*\}\)\(\);\s*$/u,[
        'project=initial; stage="segments";activeEpisode="e";activeSegment="s";activeAsset="c";',
        'config={video:{providerKind:"api",providerId:"chenyu",modelId:"h3"}};',
        'commit=next=>{project=next;}; scriptApproved=()=>true;assetDirty=()=>false;',
        'renderSegments=()=>{const s=selectedSegment();$("videoPrompt").value=formatVideoPrompt(s.prompt,s);$("segmentSeconds").value=s.seconds;};',
        'renderAssets=refreshActions=requireAssets=()=>{}; updateVideoSegment=()=>{throw new Error("OFFLINE_STOP");};',
        'message=(text,error)=>{if(error)throw new Error(text);};requestReferenceAppearance=scan;',
        'return {p:()=>project,s:selectedSegment,updateReference,changeAssetVersion,storeReferenceAppearance,withSegment,withAsset,',
        'upload:(id,kind)=>saveSegmentReferenceImage(segmentReferenceTarget(id),"/assets/new-"+id+".png",kind,"过时资料"),',
        'initialize(seg){seg.promptBindingVersion=1;seg.promptPictures=videoReferences(seg);seg.promptReferenceReview=referenceReviewKey(seg.promptPictures);seg.promptBasis=segmentBasis(seg);renderSegments();},',
        'library:async meta=>{stage="assets";await adoptLibraryPickerItem({url:"/assets/library.png",drama_meta:meta},"overwrite");stage="segments";},',
        'inputs:()=>preparePromptInputs(selectedEpisode(),selectedSegment(),cleanEngine().videoPrompt,"",false),',
        'readOther:()=>verifySegmentReferenceImages(project.episodes[1].segments[0]),',
        'saveComposedPrompt,review:input=>cameraReviewSaver("e","s",false,input.requestAssets),',
        'ready(seg){return [referenceRewriteNeeded(seg),promptChanged(seg),seg.promptReferenceReview===referenceReviewKey(videoReferences(seg))];},',
        'compile:()=>prepareSegmentVideo(selectedSegment(),false,selectedEpisode()),',
        'async preflight(edit=false){if(edit)promptEditing="s";',
        'await startSegmentVideo({projectId:"test",episodeId:"e",segmentId:"s",allowDraftSave:edit,direct:edit},selectedSegment());}',
        '};})();'
    ].join('\n')),context);
    function initialize(seg){
        seg.promptFormat='high-drama-v1';
        seg.storyboardData=structuredClone(board);
        const entries=core.studioReferences(seg,seg.storyboardData,assets);
        seg.prompt=core.studioHeader(entries,{segment:seg,project:initial})+body+'\n\n'+core.studioTail(seg,entries);
        api.initialize(seg);
    }
    if(!firstDraft) initialize(s);
    initialize(initial.episodes[1].segments[0]);
    return {api,core,calls,initialize,fields};
}

function ready(api){
    assert.deepEqual(json(api.ready(api.s())),[false,false,true]);
    assert.ok(api.compile().prompt.includes(speech));
}

export async function verifyF10Appearance(){
    const {api,core,calls}=fixture();
    const original=json(api.s()),next=json(api.p().episodes[1]);
    await api.updateReference('c','v2');
    const changed=api.s();
    assert.equal(changed.prompt,original.prompt.replace('黑发红袍','短发蓝衫').replace(blocking,blocking.replace('红袍','蓝衫')).replace(action,action.replace('红袍','蓝衫')));
    assert.equal(changed.storyboardData.blocking,blocking.replace('红袍','蓝衫'));
    assert.equal(changed.storyboardData.shots[0].action,action.replace('红袍','蓝衫'));
    assert.deepEqual(json(changed.storyboardData.shots[1]),original.storyboardData.shots[1]);
    assert.equal(changed.promptPictures[0].version,'v2');
    assert.deepEqual(json(changed.cameraHandoff),original.cameraHandoff);
    assert.equal(changed.endState,original.endState);
    assert.equal(core.studioAppearanceLines(api.p(),changed).get(action),changed.storyboardData.shots[0].action);
    ready(api);
    await api.updateReference('c','');
    assert.equal(api.s().prompt,original.prompt);
    assert.deepEqual(json(api.s().storyboardData),original.storyboardData);
    ready(api);
    await api.changeAssetVersion('v2');
    assert.equal(api.s().prompt,changed.prompt);
    await api.changeAssetVersion('v1');
    assert.equal(api.s().prompt,original.prompt);
    for(const id of ['scene','prop']) await api.updateReference(id,id+'2');
    assert.deepEqual(calls,[]);
    ready(api);
    await api.upload('c','library');
    assert.equal(api.s().prompt,changed.prompt);
    const image=api.p().assets[0].versions.at(-1);
    assert.deepEqual(json(image.appearanceEdits),edits);
    assert.equal(image.visualDescriptionUrl,image.url);
    api.storeReferenceAppearance('c',image,'蓝衫束发',{manual:true});
    assert.equal(api.s().prompt,changed.prompt.replace('短发蓝衫','蓝衫束发'));
    await api.upload('scene','upload');
    assert.equal(api.s().storyboardData.blocking,'林舟穿蓝衫站在右窗旁。');
    assert.equal(api.p().assets[1].versions.at(-1).visualDescription.length,240);
    assert.deepEqual(calls.map(call=>call[1]),[false,false]);
    ready(api);
    await api.updateReference('c','v1');
    assert.equal(api.s().storyboardData.blocking,'林舟穿红袍站在右窗旁。');
    await api.updateReference('scene','scene');
    assert.equal(api.s().prompt,original.prompt);
    assert.deepEqual(json(api.p().episodes[1]),next);
    ready(api);
    const library=fixture().api;
    await library.library({description:'旅行者',english_name:'Lin Zhou',voice:'低沉平稳'});
    assert.equal(library.s().prompt,changed.prompt);
    ready(library);
    library.withAsset({...library.p().assets[0],voice:'轻柔'});
    assert.equal(library.ready(library.s())[1],true);
    api.withSegment({...api.s(),source:'剧本改写'});
    assert.equal(api.ready(api.s())[1],true);
    const pending=fixture().api;
    pending.s().cameraReviewPending=true;
    assert.throws(()=>pending.compile(),/导演/u);
    const fresh=fixture(true);
    await fresh.api.inputs();
    assert.deepEqual(fresh.calls,[]);
    fresh.initialize(fresh.api.s());
    const before=json(fresh.api.s());
    await assert.rejects(fresh.api.preflight(true),/OFFLINE_STOP/);
    assert.deepEqual(fresh.calls,[['v1',true]]);
    assert.equal(fresh.api.s().prompt,before.prompt.replace('旅行者','黑发红袍'));
    assert.equal(fresh.fields.videoPrompt.value,fresh.api.s().prompt);
    assert.deepEqual(json(fresh.api.s().storyboardData),before.storyboardData);
    ready(fresh.api);
    await assert.rejects(fresh.api.preflight(),/OFFLINE_STOP/);
    assert.equal(fresh.calls.length,1);
    // A shared image can finish its first scan while another episode waits
    // for a board or a director reply. Neither draft nor review may be lost.
    for(const timing of ['draft','review']){
        const parallel=fixture(true).api;
        const input=await parallel.inputs();
        const old=parallel.p().episodes[1].segments[0];
        const result={prompt:old.prompt,storyboard:old.storyboardData,studioFormat:true,cameraPending:true};
        if(timing==='draft') await parallel.readOther();
        parallel.saveComposedPrompt(input,result);
        const review=parallel.review(input);
        if(timing==='review') await parallel.readOther();
        assert.ok(parallel.s().cameraReviewPending);
        assert.match(parallel.s().prompt,/黑发红袍/u);
        assert.throws(()=>parallel.compile(),/导演/u);
        review({...result,cameraPending:false,cameraReviewStatus:'accepted'});
        assert.equal(parallel.s().cameraReviewStatus,'accepted');
        assert.equal(parallel.s().prompt,old.prompt.replace('旅行者','黑发红袍'));
        ready(parallel);
    }
    const stale=fixture(true).api;
    const request=await stale.inputs();
    stale.storeReferenceAppearance('c',stale.p().assets[0].versions[0],'用户手改',{manual:true});
    assert.throws(()=>request.latest(),/已变化/u);
    const legacy=fixture();
    const candidate=legacy.api.p().assets[0].versions[1];
    delete candidate.appearance;
    Object.assign(candidate,{visualDescriptionFallback:true,visualDescription:'占位外观'});
    await legacy.api.updateReference('c','v2');
    assert.deepEqual(legacy.calls,[['v2',false]]);
    assert.equal(legacy.api.s().prompt,changed.prompt);
    ready(legacy.api);
    return {switchBack:true,externalReads:calls.length,firstDraftReads:0,preflightReads:fresh.calls.length};
}
