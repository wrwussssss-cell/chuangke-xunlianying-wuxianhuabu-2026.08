import {sceneReply,printed} from './helpers/scene-reply.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname,'..','static');
const read = file=>fs.readFileSync(path.join(root,file),'utf8');
function runtime(llm){
    const sandbox = {window:{},llm,planning:null,message(){},clean:s=>String(s || '').trim()};
    for(const file of ['aifisher-core','engine-skills','engine-script']){
        vm.runInNewContext(read('js/drama-engine/'+file+'.js'),sandbox,{filename:file+'.js'});
    }
    const engine = sandbox.window.DramaEngine;
    engine.skillLoader = async file=>read('drama-skills/'+file);
    sandbox.requireCleanEngine = ()=>engine;
    const source = read('js/drama-studio.js');
    vm.runInNewContext(source.slice(source.indexOf('function novelOutlineVolumes('),source.indexOf('function makeJobs(')),sandbox);
    return {engine,index:sandbox.novelOutlineVolumes,plan:sandbox.episodeCuts};
}
const say = '3-1、车站 夜 外\n人物：小艾、阿甲\n△小艾拿着伞。\n小艾：你会回来吗？\n阿甲：明天就回。';
const cut = (startLine,endLine,extra={})=>({
    title:'车站',startLine,endLine,hook:'他转身',payoff:'回家',summary:'回来。',hookType:'悬念',...extra,
});
const payload = user=>JSON.parse(user.slice(user.indexOf('\n')+1));

test('分集索引排除重复目录，保留卷头、原文偏移及超长行',()=>{
    const {index} = runtime();
    const toc = '第一章 雨\n第二章 风\n第三章 雪\n';
    const source = toc+'第１卷 上\r\n第一章 雨\r\n'+('雨'.repeat(1499)+'😀。').repeat(3)+'\n第二章 风\n风越来越大。\n第三章 雪\n她笑了。';
    const {lines,volumes,chaptersAreBlocks} = index(source);
    assert.equal(volumes[0].startLine,4);
    assert.equal(volumes[0].chapters[0].part,'第１卷 上');
    assert.equal(volumes[0].chapters.length,3);
    assert.equal(chaptersAreBlocks,false);
    assert.ok(lines.every(line=>source.slice(line.start,line.end)===line.text && !/[\uD800-\uDBFF]$/u.test(line.text)));
    assert.equal(index('雨'.repeat(26000)).volumes.length,2);
});
test('分集遵循逐行合同，钩子后超过两行归下一集，无 2150 字强拆',async()=>{
    const source = ['雨'.repeat(1250),'车站'.repeat(625),'他转身','窗外','雨停','人走了','雪'.repeat(1500)].join('\n');
    let calls=0;
    const {plan}=runtime(async(system,user)=>{
        calls++;
        assert.doesNotMatch(system,/endUnit|2,150/);
        assert.match(user,/^请给这一卷分集/);
        const req=payload(user);
        assert.equal(req.chaptersAreBlocks,true);
        assert.equal(req.lines[2],'3｜他转身');
        assert.deepEqual(req.target.charactersPerEpisode,[1050,2100]);
        return {episodes:[cut(1,6,{hookLine:3}),cut(7,7)],questions:[]};
    });
    const items = await plan(source,'归来');
    assert.equal(calls,1);
    assert.equal(items.length,2);
    assert.equal(items[0].endLine,3);
    assert.equal(items[1].startLine,4);
    assert.equal(items.map(c=>c.source).join('\n'),source);
});
test('跨卷带入钩子，越界时只修复当前卷',async()=>{
    const source = Array.from({length:16},(_,i)=>'第'+(i+1)+'章\n归程').join('\n');
    const requests=[];
    const {plan}=runtime(async(system,user)=>{
        requests.push(user);
        if(requests.length===1) return {episodes:[cut(1,30)],questions:[]};
        if(requests.length===2) return {episodes:[cut(32,32)],questions:[]};
        return {episodes:[cut(31,32)],questions:[]};
    });
    const items=await plan(source,'归来');
    assert.equal(items.length,2);
    assert.equal(requests.length,3);
    assert.equal(payload(requests[1]).previous.hook,'他转身');
    assert.equal(payload(requests[1]).target.firstEpisodeMayRunLonger,false);
    assert.match(requests[2],/第 31 行/);
    assert.match(requests[2],/"startLine":32/);
    assert.equal(items.map(c=>c.source).join('\n'),source);
});
test('不足 1600 字也可合并短集，独立 skippable 不吞并，首集可略长',()=>{
    const {engine}=runtime();
    const merge=engine.core.mergeShortEpisodesDP;
    const a={source:'甲'.repeat(600)}, b={source:'乙'.repeat(800)};
    assert.equal(merge([a,b]).length,1);
    assert.equal(merge([a,{...b,skippable:true}]).length,2);
    assert.equal(merge([{source:'甲'.repeat(2200)},b],true).length,1);
    assert.equal(merge([{source:'甲'.repeat(2200)},b],false).length,2);
});
test('剧本清洗修正集号与场序，剥离清单必须来自原文非对白',()=>{
    const {script}=runtime().engine;
    const mixed=say+'\n1-7、站台 夜 外\n人物：阿甲\n△阿甲举起伞。';
    const result=script.convertEpisodeReply({...sceneReply(mixed,1),
        removed:[{text:'剧名：归来',reason:'标题'},'剧名：归来','明天就回。','虚构情节']},'剧名：归来\n'+mixed,3,'script');
    assert.equal(result.script,printed(mixed,3));
    assert.equal(result.droppedText.length,1);
    assert.equal(result.droppedText[0].text,'剧名：归来');
});
test('剧本清洗逐句核对引用与署名，漏行动和补写动作按原版列为问题',()=>{
    const script=runtime().engine.script;
    const check=value=>script.convertEpisodeReply(sceneReply(value),say,3,'script');
    assert.throws(()=>check(say.replace('明天就回','过两天回来')),/source/);
    assert.throws(()=>check(say.replace('小艾：你会回来吗？\n阿甲：明天就回。','阿甲：明天就回。\n小艾：你会回来吗？')),/source/);
    assert.throws(()=>check(say.replace('小艾：','阿甲：')),/原说话人/);
    assert.match(check(say.replace('△小艾拿着伞。','△。')).questions.join(),/第 3 行/);
    assert.match(check(say+'\n△她忽然变成飞龙，盘旋于水面，扬起阵阵海浪。').questions.join(),/动作描写/);
});
test('新版整理返回 scenes 也做同一校验，空镜可省略空人物行',async()=>{
    const {script} = runtime().engine;
    const episode={id:'e3',title:'归来'};
    const result=await script.adaptEpisodeScript({
        episode,kind:'剧本',project:{episodes:[{}, {}, episode]},
        outlineEntry:{source:say+'\n3-2、河畔 夜 外\n△雨落河中。\n“哗啦！”'},
        llm:async()=>({scenes:[
            {place:'车站',time:'夜',side:'外',cast:['小艾','阿甲'],lines:[
                {type:'action',text:'小艾拿着伞。'},
                {type:'dialogue',speaker:'小艾',text:'你会回来吗？',source:4},
                {type:'dialogue',speaker:'阿甲',text:'明天就回。',source:5},
            ]},
            {place:'河畔',time:'夜',side:'外',cast:[],lines:[
                {type:'action',text:'雨落河中。'},{type:'sound',text:'哗啦！'},
            ]},
        ]}),
    });
    assert.equal(result.script.replace(/\n+/gu,'\n'),say+'\n3-2、河畔 夜 外\n△雨落河中。\n“哗啦！”');
    assert.equal(script.checkDramaStudioStandardScript(say.replace('人物：小艾、阿甲\n','')).ok,false);
});
test('清洗消息符合剧本输入结构，携原始输出返修，二次失败不提交',async()=>{
    const {script}=runtime().engine;
    const episode={id:'ep3',title:'归来'};
    const project={title:'归来',episodes:[{}, {adaptedScript:'甲'.repeat(2300)},episode]};
    const requests=[];
    const ctx={episode,kind:'剧本',project,outlineEntry:{source:say},llm:async(system,user)=>{
        requests.push(user);
        return sceneReply(requests.length===1?say.replace('明天就回','无话可说'):say);
    }};
    const checked=await script.adaptEpisodeScript(ctx);
    assert.equal(checked.script,printed(say,3));
    assert.equal(requests.length,2);
    assert.match(requests[0],/^请整理这一集/);
    const req=payload(requests[0]);
    assert.equal(req.episode.number,3);
    assert.equal(req.previousScript.length,2000);
    assert.ok(Array.isArray(req.places));
    assert.equal(req.source,undefined);
    assert.match(requests[1],/无话可说/);
    await assert.rejects(script.adaptEpisodeScript({...ctx,llm:async()=>({script:'△不合格。'})}),/缺少 scenes/);
    assert.equal(episode.adaptedScript,undefined);
});
test('小说改编与加快节奏使用不同输入合同，无剧本清洗阈值误判',async()=>{
    const {script}=runtime().engine;
    const episode={id:'e',title:'归来'};
    const messages=[];
    const result=await script.adaptEpisodeScript({kind:'小说',episode,project:{episodes:[episode]},enableTighten:true,
        outlineEntry:{source:'她在雨中等人。',hook:'他靠近。'},llm:async(system,user)=>{
            messages.push(user);return sceneReply(say+'\n△她收起雨伞，看向窗外。'.repeat(8));
        }});
    assert.equal(result.paced,true);
    assert.match(messages[0],/^请改编这一集/);
    assert.equal(payload(messages[0]).reference.outline.hook,'他靠近。');
    assert.equal(payload(messages[0]).episode.text,'她在雨中等人。');
    assert.match(messages[1],/^请给这一集加快节奏/);
    assert.equal(payload(messages[1]).episode.novelText,'她在雨中等人。');
    assert.equal(payload(messages[1]).episode.script,result.script);
});

test('小说只采纳 scenes，移动者、动作先后及条件句不再触发自行追问',async()=>{
    const {script}=runtime().engine;
    for(const source of ['小艾走进站台，阿甲留在门前。','小艾从车站出来，阿甲随后走进去。','小艾站到站台上，阿甲从车站离开。','如果走进去就看不见他了。她没有进站。']){
        let calls=0;
        const result=await script.adaptEpisodeScript({episode:{},project:{},kind:'小说',outlineEntry:{source},
            llm:async()=>{calls++;return sceneReply(say);}});
        assert.equal(result.script,printed(say));
        assert.equal(calls,1);
        assert.equal(result.questions.length,0);
    }
});
test('整理接受 source.line 引用，动作行不要求绑定 source',()=>{
    const {script}=runtime().engine;
    const raw=sceneReply(say);
    for (const line of raw.scenes[0].lines) if (line.source) line.source={line:line.source};
    assert.equal(script.convertEpisodeReply(raw,say,3,'script').script,printed(say,3));
});
test('整理把漏引对白与漏场列为问题，不自动塞回正文',()=>{
    const {script}=runtime().engine;
    const raw=sceneReply(say);
    raw.scenes[0].lines.pop();
    const out=script.convertEpisodeReply(raw,say+'\n3-2、站台 夜 外\n△阿甲举起伞。',3,'script');
    assert.doesNotMatch(out.script,/明天就回|站台/);
    assert.match(out.questions.join(),/第 5 行像是台词/);
    assert.match(out.questions.join(),/原剧本有 2 场/);
});
test('初稿请求异常或取消均中止，不另发动作校订',async()=>{
    const {script}=runtime().engine;
    const ctx={episode:{},project:{},kind:'小说',outlineEntry:{source:'他进了车站。'}};
    let calls=0;
    await assert.rejects(script.adaptEpisodeScript({...ctx,llm:async()=>{calls++;throw new Error('请求断开');}}),/请求断开/);
    await assert.rejects(script.adaptEpisodeScript({...ctx,isCancelled:()=>true,llm:async()=>{calls++;}}),/已停止/);
    assert.equal(calls,1);
});
test('消息要求署名，允许多句连续还原，同样适用精修和改编',()=>{
    const {script}=runtime().engine;
    const source='小艾（消息画外音）：明天就回。';
    for (const op of ['tighten','novel']) {
        const raw=sceneReply('1-1、车站 夜 外\n小艾（消息画外音）：明天\n小艾（消息画外音）：就回。');
        assert.match(script.convertEpisodeReply(raw,source,1,op).script,/消息画外音/);
        raw.scenes[0].lines[1].speaker='小林';
        assert.throws(()=>script.convertEpisodeReply(raw,source,1,op),/消息核对/);
        raw.scenes[0].lines[1].speaker='';
        assert.throws(()=>script.convertEpisodeReply(raw,source,1,op),/缺少发送者/);
    }
});
test('精修和小说缩短阈值仅生成一次核对问题，正常返回场次',()=>{
    const {script}=runtime().engine;
    for (const [op,issue] of [['tighten',/一半以上/],['novel',/改编较短/]]) {
        const result=script.convertEpisodeReply({...sceneReply(say),questions:['检查','检查','']},'长'.repeat(4000),2,op);
        assert.equal(result.script,printed(say,2));
        assert.equal(result.questions.length,2);
        assert.match(result.questions[1],issue);
    }
});
test('声音行、无署名对白和旁白按类型渲染，角色表去重',()=>{
    const {script}=runtime().engine;
    const raw={scenes:[{place:'车站',time:'清 晨',side:'外景',cast:['阿甲','阿甲'],lines:[
        {type:'sound',text:'「哗啦」'},{type:'dialogue',text:'到了。'},
        {type:'narration',speaker:'阿甲',text:'今天。'},{type:'inner',speaker:'阿甲（轻声）',text:'这下糟了。'},
    ]}]};
    assert.equal(script.convertEpisodeReply(raw,'',7,'novel').script,
        '7-1、车站 清晨 外\n\n人物：阿甲\n\n“哗啦”\n\n旁白：到了。\n\n阿甲（旁白）：今天。\n\n阿甲内心声：这下糟了。');
});
test('同长度中段改稿不复用旧剧本，精修取消不会被吞掉',async()=>{
    const {script}=runtime().engine;
    const originalSource='春雨。'.repeat(40)+'开门。'+'秋风。'.repeat(40);
    const episode={id:'e',title:'归来',originalSource,adaptedScript:say,adaptedSourceHash:script.scriptHash(originalSource,'小说',1)};
    const ctx={episode,project:{episodes:[episode]},kind:'小说'};
    assert.equal((await script.adaptEpisodeScript(ctx)).reused,true);
    const next=originalSource.replace('开门','关门');
    const result=await script.adaptEpisodeScript({...ctx,outlineEntry:{originalSource:next},llm:async()=>sceneReply(say)});
    assert.equal(result.reused,false);
    assert.equal(result.originalSource,next);
    await assert.rejects(script.tightenEpisodeScript({...ctx,script:say.repeat(4),llm:async()=>{
        throw Object.assign(new Error('用户中止'),{name:'AbortError'});
    }}),/用户中止/);
});

test('清洗时采用场内 source 原行号，允许同一署名原句拆分',()=>{
    const {script}=runtime().engine;
    const raw=sceneReply(say);
    const lines=raw.scenes[0].lines;
    const last=lines.pop();
    lines.push({...last,text:'明天'},{...last,text:'就回。'});
    assert.match(script.convertEpisodeReply(raw,say,3,'script').script,/阿甲：明天\n\n阿甲：就回。/);
    lines.at(-1).source=4;
    assert.throws(()=>script.convertEpisodeReply(raw,say,3,'script'),/source/);
});
test('原版 scenes 结构校验拒绝空地点、空场、历史 script 字符串',()=>{
    const {script}=runtime().engine;
    const convert=raw=>script.convertEpisodeReply(raw,say,3,'novel');
    assert.throws(()=>convert({script:say}),/缺少 scenes/);
    assert.throws(()=>convert({scenes:[{place:'',lines:[{text:'走。'}]}]}),/地点/);
    assert.throws(()=>convert({scenes:[{place:'车站',lines:[{text:' '}]}]}),/没有一行内容/);
});
