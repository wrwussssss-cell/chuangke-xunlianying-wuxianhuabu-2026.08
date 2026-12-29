import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root=path.resolve(import.meta.dirname,'..','static');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
const env={window:{}};
for (const module of ['aifisher-core','engine-skills','engine-script','engine-plan','engine-bible'])
    vm.runInNewContext(read('js/drama-engine/'+module+'.js'),env);
const engine=env.window.DramaEngine;
engine.skillLoader=async file=>read('drama-skills/'+file);

const room=(id,name,timeOfDay='')=>({id,name,kind:'scene',timeOfDay});
const spans=segments=>Array.from(segments,s=>[s.startLine,s.endLine]);

// 旧项目未提供 boundaryBefore 时，场头先还原小段，逐拍绑定后再检查最终段界。
function groupedSceneSpans(lines,proposal,assets) {
    const {plan}=engine;
    const proposals=plan.fitStudioProposals(lines,[proposal],15,assets);
    const beats=proposals.map(p=>{
        const slice=lines.slice(p.startLine-1,p.endLine);
        const source=slice.map(l=>l.text).join('\n');
        const bound=plan.bindSegmentAssets(p,[],assets,source,slice[0].headingInfo);
        return {lines:slice,boundary:p.boundary,ritual:p.ritual,duration:p.duration,assetIds:bound.assets};
    });
    return Array.from(plan.planStudioBeatGroups(beats,assets),({start,end})=>
        [proposals[start].startLine,proposals[end-1].endLine]);
}

test('同一场景编号不掩盖相对时间跳跃，省略时段、同义时段和开场日期仍可连续',()=>{
    const {script,plan}=engine;
    const cut=(a,b)=>{
        const lines=script.parseScriptLines('1-1、走廊 '+a+' 内\n△脚步声靠近。\n1-2、走廊 '+b+' 内\n△灯亮了。');
        return groupedSceneSpans(lines,{startLine:1,endLine:4,assetIds:['A01']},[room('r','走廊')]);
    };
    for (const [a,b] of [['清晨','两年后清晨'],['日','当夜'],['清晨','三个月后清晨'],['日','三年后夜'],
        ['清晨','两年后 清晨'],['日','当晚'],['午后','10分钟后'],['日','雨天'],['清晨','翌日早晨']])
        assert.deepEqual(cut(a,b),[[1,2],[3,4]],a+' → '+b);
    for (const [a,b] of [['三日后','日'],['雨天','雨天'],['清晨','早晨'],['下午','午后'],['日',''],['','清晨']])
        assert.deepEqual(cut(a,b),[[1,4]],a+' → '+b);
    const [night]=script.extractScriptHeadings('1-2、走廊 当夜 内');
    assert.equal(plan.findSceneForHeading([room('d','走廊（日）')],night),null);
});

test('同地错误时段和内外景编号不能绕过场头复核，首绑和复绑都保留真实插叙与异地',async()=>{
    const {plan,script}=engine;
    const source='1-1、游泳馆 下午 内\n△她打开游泳馆的玻璃门。';
    const pm=room('pm','游泳馆（下午·内）'),other=room('other','邮局（清晨·外）');
    for (const wrong of [room('bad','游泳馆（清晨）'),room('bad','游泳馆（下午·外）'),
        {...room('bad','旧泳池','清晨'),aliases:['游泳馆']}]) {
        const first=(source,assets)=>{
            const [heading]=script.extractScriptHeadings(source);
            return plan.bindSegmentAssets({assetIds:['A01']},[],assets,source,heading,new Map([['A01',wrong]]));
        };
        const second=async(source,assets,primary='bad',extra=['bad'])=>{
            const [seg]=await plan.bindEpisodeSegmentsPass({episode:{id:'e'},assets,
                segments:[{id:'seg',source,assets:['bad'],sceneId:'bad'}],
                llm:async()=>({bindings:[{segmentId:'seg',primarySceneId:primary,sceneIds:extra}]})});
            return seg;
        };
        for (const bind of [first,second]) {
            const fixed=await bind(source,[wrong,pm]);
            assert.equal(fixed.sceneId,'pm');
            assert.deepEqual(Array.from(fixed.assets),['pm']);
            const missing=await bind(source,[wrong]);
            assert.equal(missing.sceneId,'');
            assert.equal(missing.assets.length,0);
            for(const multi of [source+'\n△（闪回）她又站在泳池边。',source+'\n1-2、游泳馆 清晨 外\n△大门合上。'])
                assert.ok((await bind(multi,[wrong])).assets.includes('bad'));
        }
        const mixed=await second(source,[wrong,pm,other],'pm',['bad','other']);
        assert.deepEqual(Array.from(mixed.assets),['pm','other']);
        assert.equal((await second(source,[wrong,pm,other],'other')).sceneId,'other');
        assert.equal((await second(source,[wrong,pm],null)).sceneId,'');
        assert.equal((await second('△她打开门。',[wrong,pm])).sceneId,'bad');
        let sent;
        const [fallback]=await plan.bindEpisodeSegmentsPass({episode:{id:'e'},assets:[wrong,pm],
            segments:[{id:'seg',source,assets:['bad'],sceneId:'bad'}],
            llm:async(_,user)=>{sent=JSON.parse(user);return {bindings:[]};}});
        assert.deepEqual(sent.segments[0].candidateAssetIds,['pm']);
        assert.deepEqual(Array.from(fallback.assets),['pm']);
        assert.equal(fallback.sceneId,'pm');
    }
});

test('场头覆盖和落段匹配同查时段、内外与别名，避免清晨图遮住下午的补图',()=>{
    const {script,plan,bible}=engine;
    const [h]=script.extractScriptHeadings('1-1、训练馆 下午 内');
    const target=room('pm','训练馆（下午·斜阳·内）');
    for(const alt of [room('am','训练馆·清晨'),room('am','训练馆','清晨'),
        room('am','训练馆（清晨·晨雾·内）'),room('out','训练馆（下午·外）'),
        {...room('am','旧馆·清晨'),aliases:['训练馆']}]) {
        assert.equal(bible.sceneCoversHeading([alt],h),false,alt.name);
        assert.equal(plan.findSceneForHeading([alt,target],h)?.id,'pm');
        assert.equal(plan.findSceneForHeading([target,alt],h)?.id,'pm');
    }
    assert.equal(plan.findSceneForHeading([room('plain','训练馆')],h)?.id,'plain');
});

test('越过硬场界的单次提案在计时前纠正，保留正文、场别、台词归属和首末状态',async()=>{
    const {plan}=engine;
    const scriptText='1-1、站台 清晨 外\n人物：小方\n小方：火车快到了。\n1-2、修理所 夜 内\n人物：老蒋\n老蒋：我刚换完灯泡。';
    const assets=[room('train','站台（清晨）'),room('shop','修理所（夜）'),
        {id:'fang',kind:'character',name:'小方'},{id:'jiang',kind:'character',name:'老蒋'}];
    const model={startLine:1,endLine:6,assetIds:['A01','A02','A03','A04'],start:'等车',end:'关门',boundaryAfter:'time'};
    let i=0;
    const {segments}=await plan.planEpisodeAndAssets({project:{assets},episode:{id:'test'},uid:()=>String(++i),
        scriptText,enableTwoStepBinding:false,llm:async()=>({segments:[model]})});
    assert.deepEqual(spans(segments),[[1,3],[4,6]]);
    assert.deepEqual(Array.from(segments,s=>s.sceneId),['train','shop']);
    assert.deepEqual(Array.from(segments,s=>Array.from(s.assets).sort()),[['fang','train'],['jiang','shop']]);
    assert.equal(segments.map(s=>s.source).join('\n').replace(/\n+/gu,'\n'),scriptText);
    assert.deepEqual(Array.from(segments,s=>s.dialogue[0].speaker),['小方','老蒋']);
    assert.deepEqual(Array.from(segments,s=>[s.start,s.end,s.boundaryAfter]),[['等车','','scene'],['','关门','time']]);
});

test('已绑定的连续场可跨地点合至 15 秒，超时与跳时断开，仪式保留独立节奏',()=>{
    const {script}=engine;
    const assets=[room('a','办公室（日）'),room('b','食堂（日）'),room('c','球场（日）')];
    const cut=(body,ids=['A01','A02'],extra={})=>{
        const lines=script.parseScriptLines(body);
        return groupedSceneSpans(lines,{startLine:1,endLine:lines.length,assetIds:ids,...extra},assets);
    };
    const short='1-1、办公室 日 内\n△停顿7秒。\n1-2、食堂 日 内\n△定格7秒。';
    assert.deepEqual(cut(short),[[1,4]]);
    assert.deepEqual(cut(short.replace('停顿7','停顿8')),[[1,4]]);
    assert.deepEqual(cut(short.replace('停顿7','停顿9')),[[1,2],[3,4]]);
    assert.deepEqual(cut(short.replace('停顿7','停顿8').replace('食堂','办公室'),['A01']),[[1,4]]);
    assert.deepEqual(cut(short.replace('食堂 日','食堂 次日')),[[1,2],[3,4]]);
    assert.deepEqual(cut(short.replaceAll('7秒','2秒')+'\n1-3、球场 日 外\n△拉起球网，定格5秒。',['A01','A02','A03']),[[1,6]]);
    const ceremony=short.replaceAll('7秒','3秒').replace('食堂 日','食堂 夜');
    assert.deepEqual(cut(ceremony,undefined,{ritual:true,duration:8}),[[1,4]]);
    const inline='1-1、办公室 日 内\n△她抬头。\n△（闪切）食堂里两人举杯。\n△镜头切回她手中的照片。';
    assert.deepEqual(cut(inline),[[1,4]]);
});

async function run(outputs,source,draft) {
    const calls=[];
    const ctx={episode:{title:'整集'},project:{},epNum:1,kind:'小说',
        outlineEntry:{source},novelText:source,script:draft,
        llm:async(_,request)=>{calls.push(request);return {script:outputs[calls.length-1]};}};
    const result=await (draft ? engine.script.tightenEpisodeScript(ctx) : engine.script.adaptEpisodeScript(ctx));
    return {...result,calls};
}

test('同一人物的动机与发现仅在原文能分辨先后时纠正，明确回溯、不同视角不强排',async()=>{
    const hope='赶在最后一班列车前把票送给奶奶。';
    const discovery='站台上的红色信号灯已经熄灭了。';
    const novel='“'+hope+'”他默默盘算着。\n\n'+discovery;
    const base='1-1、车站 夜 外\n人物：小秋、老金\n△两人走上站台。\n';
    const first='小秋内心声：'+hope, last='小秋内心声：'+discovery;
    const wrong=base+last+'\n△小秋望向黑暗的铁轨。\n'+first;
    const right=base+first+'\n△小秋望向黑暗的铁轨。\n'+last;
    const fixed=await run([wrong,right],novel);
    assert.equal(fixed.script,right);
    assert.match(fixed.calls[1],/发声次序/);
    assert.equal(fixed.questions.length,0);
    for (const [input,candidate] of [
        [novel,right],[novel,wrong.replace('△小秋','△（闪回）小秋')],
        [novel,wrong.replace(first,'老金内心声：'+hope)],
        [novel+'\n\n'+hope,wrong],
    ]) assert.equal((await run([candidate],input)).calls.length,1);
});

test('小说首稿中确实跨掉一句回应可修复，合句、改述及原文引用的名词不当成漏答',async()=>{
    const base='1-1、修理厂 日 内\n人物：师傅、小路\n△车轮转动起来。\n';
    const q='师傅：今天要换轮胎吗？', a='小路：换刹车片就行。', cue='小路：请让一让。';
    const source='“今天要换轮胎吗？”\n“换刹车片就行。”\n小路提起扳手。“请让一让。”';
    const omitted=base+q+'\n'+cue;
    const complete=base+[q,a,cue].join('\n');
    const fixed=await run([omitted,complete],source);
    assert.match(fixed.calls[1],/换刹车片就行/);
    assert.equal(fixed.script,complete);
    assert.equal((await run([complete.replace(a,'小路：只换刹车片。')],source)).calls.length,1);
    assert.equal((await run([complete.replace(a+'\n'+cue,'小路：换刹车片就行，请让一让。')],source)).calls.length,1);
    assert.equal((await run([omitted],source.replace('换刹车片就行。','轮胎'))).calls.length,1);
});

test('同一轮独立回答和后续指令不可互相顶替，允许短句并行、去重和视觉交代',async()=>{
    const base='1-1、候场区 夜 内\n人物：主持人、老潘\n△场馆上方的灯亮起，几名工作人员举着时间牌站在门外。主持人回头看向老潘，示意他尽快作出决定。\n';
    const q='主持人：要把颁奖环节提前吗？', a='老潘：还是按原来的顺序。', b='老潘：准备开播。';
    const action='△老潘抬手示意楼上的摄像师切换信号。';
    const final='△台上的光由暗转亮，观众慢慢安静下来。';
    const draft=base+[q,a,action,b,final].join('\n');
    for (const lost of [draft.replace(a+'\n',''),draft.replace(action+'\n',''),base+[q,b,action,a,final].join('\n')]) {
        const result=await run([lost,lost],'',draft);
        assert.equal(result.paced,false);
        assert.equal(result.script,draft);
        assert.equal(result.calls.length,2);
    }
    const corrected=await run([draft.replace(a+'\n',''),draft.replace(a,'老潘：按原顺序。')],'',draft);
    assert.equal(corrected.paced,true);
    assert.match(corrected.calls[1],/还是按原来的顺序/);
    const merged=base+[q,'老潘：顺序照旧，准备开播。',action,final].join('\n');
    assert.equal((await run([merged],'',draft)).paced,true);
    assert.equal((await run([draft],'',draft.replace(b,b+'\n'+b))).paced,true);
    const solo=base.replace('主持人、','')+['老潘：信号已经接通。',action,b,final].join('\n');
    const visual=base.replace('主持人、','')+['△信号已经接通。',action,'老潘内心声：准备开播。',final].join('\n');
    assert.equal((await run([visual],'',solo)).paced,true);
});

test('无声过渡压短后可按独有动作证据并场，缺少独立动作或仅保留演员和场名则退回',async()=>{
    const start='1-1、放映厅 夜 内\n人物：阿田、乐乐\n△银幕上方忽然亮起了雪白的光点，座椅间所有的指示灯依次熄灭。\n△阿田转动了镜头上松脱的调焦环。\n';
    const end='1-2、放映厅 清晨 内\n人物：阿田、乐乐\n△乐乐把天窗轻轻地推开，看见墙角堆着十几个黑色空胶片盒。\n乐乐：看清楚了？\n阿田：看清楚了。';
    const cut='（跳切）银幕亮起雪白光点，指示灯熄灭。阿田转动松脱的调焦环。';
    const result=end.replace('△','△'+cut);
    assert.equal((await run([result],'',start+end)).paced,true);
    for(const bad of [result.replace('阿田转动松脱的调焦环。',''),result.replace(cut,'阿田和乐乐在放映厅。')])
        assert.equal((await run([bad,bad],'',start+end)).paced,false);
});

test('删掉冷开场只在后文同场、同动作、同对白仍然演出时允许',async()=>{
    const open='1-1、冰场 夜 内\n人物：小梁\n△小梁高举奖杯，观众席上闪光灯亮成一片。\n小梁：终于成功了！\n';
    const rewind='1-2、后院 清晨 外\n人物：小梁\n△小梁对着空地练习，一次又一次跌倒。他扶住旁边的栏杆，吸了口气，重新站了起来。\n';
    const later=open.replace('1-1','1-3')+'△他朝观众席上的母亲挥了挥手，满眼泪花。\n';
    const draft=open+rewind+later;
    assert.equal((await run([rewind+later],'',draft)).paced,true);
    for(const missing of [later.replace('终于成功了','谢谢你们'),later.replace('小梁高举奖杯，观众席上闪光灯亮成一片','他拧开水杯')]){
        const cut=rewind+missing;
        assert.equal((await run([cut,cut],'',draft)).paced,false);
    }
});
