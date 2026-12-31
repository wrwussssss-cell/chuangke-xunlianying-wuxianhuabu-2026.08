// Offline Ib request contract. Never initialize the workbench or a provider.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,readFileSync} from 'node:fs';
import vm from 'node:vm';
import {sandbox} from '../drama-system-capture.mjs';

const studio=readFileSync(new URL('../../static/js/drama-studio.js',import.meta.url),'utf8');
const digest=text=>createHash('sha256').update(text).digest('base64');

// Both adjacent releases have the same two instructions. Only the scene
// length requirement is specific to F-10. No local installation is required.
function checkInstructions(character,scene){
    const limit='（80至160字）';
    assert.ok(scene.includes(limit));
    const original=scene.replace(limit,'');
    assert.equal(digest(character),'7qjgZLwYPD7lrsswx7Zm5MrQJ7PicAQC+/Qjc2OOwDM=');
    assert.equal(digest(original),'qvfxwmMb15/jRkLlccllIYBsi/JolSfrrLp4w3tUlmA=');
    const compared=[];
    for(const version of ['3.0.8','3.0.10']){
        const file='F:/AIFISHER最新安装包/AIFISHER/versions/'+version+'/app/server/index.js';
        if(!existsSync(file)) continue;
        const source=readFileSync(file,'utf8');
        assert.ok(source.includes(JSON.stringify(original)+':'+JSON.stringify(character)),version+' Ib 系统词');
        compared.push(version);
    }
    return compared;
}

export async function verifyF10Ib(){
    const original='小丹穿红袍站在门边。', blocking='小丹穿蓝衫站在门边。';
    const action='小丹扶正眼镜。', local='窗户在左侧。', remote='另外一间屋里，窗户在右侧。';
    const prior={segmentId:'s',line:original,from:'红袍',to:'蓝衫'};
    const actor={id:'c',kind:'character',name:'小丹',adopted:'v',versions:[
        {id:'v',url:'/assets/c.png',appearance:{description:'身穿蓝衫',edits:[prior]}}
    ]};
    const scene={id:'l',name:'门厅',kind:'scene',adopted:'w',versions:[{id:'w',url:'/assets/l.png',sourceKind:'upload'}]};
    const segment={id:'s',promptFormat:'high-drama-v1',assets:['c','l','m'],
        prompt:['<Subject2>小丹的外套','','人物站位：'+blocking,'[Shot 1]',action,action,local,
            '<d>衣服是我的。</d>','S2 says: 那顶帽子','[Shot 2] 戴帽','【镜头】白裙',remote,
            '画外音','【禁止项】','不可出现额外服饰。'].join('\r\n'),
        storyboardData:{sceneId:'l',blocking,characterIds:['other','c'],shots:[
            {action},{action:local,sceneId:'l'},{action:remote,sceneId:'m'}
        ]}};
    const elsewhere={id:'u',assets:['m'],prompt:'人物站位：他穿黑衣。'};
    const initial={assets:[actor,scene],episodes:[{segments:[segment,elsewhere]}]};
    const {context}=sandbox();
    let reply,call;
    Object.assign(context,{initial,location:{hash:''},document:{getElementById:()=>({value:''})},
        mock(system,input,background,structured,images){
            call={system,input:JSON.parse(input),background,structured,images:[...images]};
            return reply;
        }});
    const read=vm.runInContext(studio.replace(/\binit\(\);\s*\}\)\(\);\s*$/u,
        'project=initial;llm=mock;return requestReferenceAppearance;})();'),context);
    async function request(asset,result,options){
        reply=result;
        const value=await read(asset,asset.versions[0],'vision',options);
        return JSON.parse(JSON.stringify(value));
    }

    // dB maps the edited line back to the original. The provider only receives
    // an index, while the server-side line and segment ID remain authoritative.
    const edit={index:0,from:'红袍',to:'白衣',line:'错误的行',segmentId:'u'};
    const result=await request(actor,{description:' 头戴草帽 ',edits:[edit]});
    assert.deepEqual(call.input,{name:actor.name,lines:[
        {index:0,subject:2,line:original},{index:1,subject:2,line:action}
    ]});
    assert.deepEqual(call.images,[actor.versions[0].url]);
    assert.equal(call.structured,true);
    assert.equal(call.background,'');
    assert.deepEqual(result,{description:'头戴草帽',edits:[{...prior,to:'白衣'}]});
    const personInstruction=call.system;
    const layout=await request(scene,{description:'左门右窗'.repeat(100),edits:[{index:2,from:'左侧',to:'右侧'}]});
    assert.deepEqual(call.input,{name:scene.name,lines:[
        {index:0,line:original},{index:1,line:action},{index:2,line:local}
    ]});
    assert.equal(layout.description.length,240);
    assert.deepEqual(layout.edits,[{segmentId:'s',line:local,from:'左侧',to:'右侧'}]);
    const compared=checkInstructions(personInstruction,call.system);

    assert.deepEqual(await request(actor,{description:'白衣',edits:[edit]},{describeOnly:true}),
        {description:'白衣',edits:[]});
    assert.equal(call.system,personInstruction);
    assert.deepEqual(call.input,{name:actor.name,lines:[]});
    assert.deepEqual(await request(actor,{visible:' 眼镜 '},{segments:[elsewhere]}),{description:'眼镜',edits:[]});
    assert.deepEqual(call.input.lines,[]);

    const invalid=[{...edit,from:'蓝衫'},{...edit,index:3},{...edit,to:'<d>'},{...edit,to:'衣\n帽'},
        {...edit,to:'\u0001'},{...edit,to:'[Shot 1]'},{...edit,to:'【禁止项】'},{...edit,to:'says:'},
        {...edit,to:'白'.repeat(101)}];
    for(const bad of invalid){
        await assert.rejects(request(actor,{description:'黑发',edits:[bad]}),{code:'DRAMA_STUDIO_APPEARANCE_INVALID'});
    }
    const valid=context.window.DramaEngine.core.validStudioAppearance;
    const long={...prior,line:'衣'.repeat(101),from:'衣'.repeat(101)};
    assert.equal(valid({description:'黑发',edits:[long]}),false);
    assert.equal(valid({description:'黑发',edits:[{...long,from:long.from.slice(1)}]}),true);
    return {compared,invalidEdits:invalid.length};
}
