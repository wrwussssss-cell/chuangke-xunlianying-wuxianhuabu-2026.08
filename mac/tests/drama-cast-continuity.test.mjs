import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../static/js/drama-engine/engine-skills.js';
import '../static/js/drama-engine/engine-cast-continuity.js';
import '../static/js/drama-engine/engine-video-prompt.js';

const api=globalThis.DramaEngine.castContinuity;
function story(source='少女真名是林夏。'){
    const old={kind:'character',name:'少女',gender:'女性',id:'old',voice:'偏低而清晰',adopted:'v1',
        aliases:['走廊里的少女'],versions:[{id:'v1',url:'/assets/ref.png',generation:{provider:'mock'}}]};
    const next={kind:'character',name:'林夏',gender:'女性',id:'next',voice:'待定',versions:[],description:'在走廊相遇'};
    const first={id:'first',segments:[{assets:['old'],outputs:[{id:'a'}],adopted:'a'}]};
    const ep={id:'second',segments:[{assets:['next'],source,dialogue:[]}]};
    const project={assets:[old,next],episodes:[first,ep],bible:{characters:[{name:'少女',voice:old.voice},{name:'林夏',voice:next.voice}]}};
    const get=()=>api.proposals(project,ep);
    return {old,next,ep,project,get};
}
function decide(project, row, mode){
    return api.apply(project,'second',row,{mode,sourceId:'old'},()=>'v2');
}
test('明确揭名后复制选中版本的引用，不复制回执，持久化并保留旧集',()=>{
    const {project,get}=story();
    const copy=structuredClone(project);
    assert.equal(get()[0].automatic,true);
    const saved=JSON.parse(JSON.stringify(decide(project,get()[0],'same')));
    assert.deepEqual(copy,project);
    assert.deepEqual(saved.episodes[0],project.episodes[0]);
    assert.equal(saved.assets[1].versions[0].url,project.assets[0].versions[0].url);
    assert.equal(saved.assets[1].versions[0].generation,undefined);
    assert.equal(saved.assets[1].adopted,'v2');
    assert.equal(saved.bible.characters[1].voice,project.assets[0].voice);
    assert.equal(api.proposals(saved,saved.episodes[1]).length,0);
});
test('问名需要同段回答、连续出场与对应地点等佐证，不能串段或把问话者合并',()=>{
    const {get,ep,next}=story('少女回答了他的提问。');
    const question={speaker:'周老师',text:'你叫什么名字？'};
    const answer={speaker:'林夏',text:'林夏。'};
    ep.segments[0].dialogue=[question,answer];
    assert.equal(get()[0].automatic,true);
    next.description='';
    assert.equal(get()[0].automatic,false);
    next.description='走廊';
    question.speaker='少女';
    assert.equal(get()[0].automatic,false);
    question.speaker='周老师';
    ep.segments[0].dialogue=[question];
    ep.segments.push({assets:['next'],source:'少女答道。',dialogue:[answer]});
    assert.equal(get()[0].automatic,false);
});
test('非常用化名的明确揭名也能识别；不能只凭别名判断',()=>{
    const {get,old,ep,next}=story('阿笙原来名叫林夏。');
    old.name='阿笙';
    assert.equal(get()[0].automatic,true);
    ep.segments[0].source='林夏现身。';
    next.identityHints=['阿笙'];
    assert.equal(get()[0].automatic,false);
});
test('有另一位、同场、同名备选、性别矛盾、年龄造型变化时要求选择',()=>{
    for(const text of ['另一位少女叫林夏。','另一个少女真名是林夏。','两个少女出现了，少女真名是林夏。']){
        assert.equal(story(text).get()[0].automatic,false,text);
    }
    const {get,ep,project,old,next}=story();
    ep.segments[0].assets.push('old');
    assert.equal(get()[0].automatic,false);
    ep.segments[0].assets.pop();
    next.gender='男';
    assert.equal(get()[0].automatic,false);
    next.gender='女';next.lookReason='多年之后';
    assert.equal(get()[0].automatic,false);
    delete next.lookReason;
    project.assets.push({...old,id:'other'});
    project.episodes[0].segments[0].assets.push('other');
    assert.equal(get()[0].automatic,false);
    assert.equal(get()[0].candidates.length,2);
});
test('滞后一集揭名仍可核对，确认不同人后不再询问',()=>{
    const {get,project,ep}=story('少女转身离开。');
    project.episodes.splice(1,0,{id:'middle',segments:[]});
    assert.equal(get()[0].automatic,false);
    const distinct=decide(project,get()[0],'different');
    assert.deepEqual(api.proposals(distinct,ep),[]);
    assert.equal(distinct.assets[1].versions.length,0);
});
test('已有图保留，仅更新未成片段的固定声线及导演待核对数据',()=>{
    const {old,next,project,ep,get}=story();
    next.versions=[{id:'upload',url:'/assets/own.png'}];
    next.adopted='upload';
    const s=ep.segments[0];
    s.prompt='<Subject 1>，S1 永远是说话人。始终使用一种固定的声音：待定。\n[Shot 1] 待定。';
    s.cameraReviewPending={compiledRefs:[{id:'next',subject:1,voice:next.voice}]};
    ep.segments.push({...s,task:'submitted'},{...s,outputs:[{id:'movie'}]});
    assert.equal(get()[0].automatic,false);
    assert.throws(()=>decide(project,get()[0],'same'),/已有视频/u);
    const saved=decide(project,get()[0],'look');
    const shots=saved.episodes[1].segments;
    assert.equal(saved.assets[1].adopted,'upload');
    assert.equal(saved.assets[1].voice,old.voice);
    assert.equal(shots[0].cameraReviewPending.compiledRefs[0].voice,old.voice);
    assert.match(shots[0].prompt,/偏低而清晰。\n\[Shot 1\] 待定。/u);
    assert.deepEqual(shots.slice(1),ep.segments.slice(1));
});
test('并存的旧称及真名仅绑定一次，保护已提交片段',()=>{
    const {project,get}=story();
    const {assets}=decide(project,get()[0],'same');
    const s={assets:['old','next'],versions:{old:'v1'},chenyuRefs:['old','next'],dialogue:[{speaker:'少女',text:'好。'}]};
    const ep={segments:[s,{...s,requestKey:'receipt'}]};
    const clean=api.uniqueCast(ep,assets);
    assert.deepEqual(clean.segments[0].assets,['next']);
    assert.deepEqual(clean.segments[0].chenyuRefs,['next']);
    assert.deepEqual(clean.segments[0].dialogue,[{speaker:'林夏',characterId:'next',text:'好。'}]);
    assert.equal(clean.segments[1],ep.segments[1]);
    assert.equal(api.uniqueCast(clean,assets),clean);
});
test('原角色无有效选图或任一方有在途作业，不自动沿用或重新发图',()=>{
    const {old,next,get,project}=story();
    old.versions[0].identityIssue='图像审核未确认';
    assert.equal(get()[0].automatic,false);
    assert.throws(()=>decide(project,get()[0],'same'),/可用定妆图/u);
    delete old.versions[0].identityIssue;
    old.imageTask={id:'a'};
    const row=get()[0];
    assert.equal(row.automatic,false);
    next.imageRequest={id:'b'};
    assert.deepEqual(get(),[]);
    assert.throws(()=>decide(project,row,'look'),/任务已变化/u);
});

test('旧名出镜和发言都绑定已确认人物，台词及原始分镜不变',()=>{
    const {get,project}=story('少女说：“我叫林夏。”');
    assert.equal(get()[0].automatic,true);
    const {assets}=decide(project,get()[0],'same');
    for (const id of ['old',undefined]){
        const dialogue=[{speaker:'少女',characterId:id,text:'听见了。'}];
        const board={shots:[{visibleCharacterIds:['old'],dialogue,action:'少女转身。'}]};
        const saved=structuredClone(board);
        const result=globalThis.DramaEngine.videoPrompt.compileSegmentPrompt({
            segment:{assets:['next']},references:[{...assets[1],subject:1}],
            storyboard:board,mappedDialogue:dialogue,projectAssets:assets,
        });
        assert.deepEqual(result.compiledRefs.map(r=>r.id),['next']);
        assert.equal(result.syncedAssetIds,null);
        assert.match(result.header,/偏低而清晰/u);
        assert.match(result.body,/<Subject 1> \(S1\) says:\n<d>\[Chinese\]听见了。<\/d>/u);
        assert.deepEqual(board,saved);
    }
});
test('一个旧称已被别的实名使用时，新的同名线索须确认；同名主档不互相覆盖',()=>{
    const {get,project}=story();
    project.assets.push({id:'third',kind:'character',name:'林夏',castLink:{sourceId:'old',mode:'same'}});
    assert.equal(get()[0].automatic,false);
    project.bible.characters[1].assetId='next';
    project.bible.characters.push({name:'林夏',assetId:'third',voice:'原有'});
    const saved=decide(project,get()[0],'same');
    assert.equal(saved.bible.characters[1].voice,'偏低而清晰');
    assert.equal(saved.bible.characters[2].voice,'原有');
});
