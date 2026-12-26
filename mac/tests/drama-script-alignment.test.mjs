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
    const mixed=say.replace('3-1、','## 7-3. ')+'\n1-7、站台 夜 外\n人物：阿甲\n△阿甲举起伞。';
    const result=script.checkNormalizedEpisode({source:'剧名：归来\n'+mixed,script:mixed,episodeNumber:3,
        removed:[{text:'剧名：归来',reason:'标题'},'剧名：归来','明天就回。','虚构情节']});
    assert.match(result.script,/^3-1、车站 夜 外/);
    assert.match(result.script,/3-2、站台 夜 外/);
    assert.equal(result.droppedText.length,1);
    assert.equal(result.droppedText[0].text,'剧名：归来');
    assert.equal(result.coverage,1);
});
test('剧本清洗拦截改词、倒序、漏行动和凭空加戏，保留说话人提醒',()=>{
    const script=runtime().engine.script;
    const check=value=>script.checkNormalizedEpisode({source:say,script:value,episodeNumber:3});
    assert.throws(()=>check(say.replace('明天就回','过两天回来')),/台词/);
    assert.throws(()=>check(say.replace('小艾：你会回来吗？\n阿甲：明天就回。','阿甲：明天就回。\n小艾：你会回来吗？')),/顺序/);
    assert.throws(()=>check(say.replace('△小艾拿着伞。','')),/覆盖/);
    assert.throws(()=>check(say+'\n△她忽然变成飞龙，盘旋于水面，扬起阵阵海浪。'),/加戏/);
    assert.equal(check(say.replace('小艾：','阿甲：')).questions.length,1);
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
                {type:'dialogue',speaker:'小艾',text:'你会回来吗？'},
                {type:'dialogue',speaker:'阿甲',text:'明天就回。'},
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
        return {script:requests.length===1?say.replace('明天就回','无话可说'):say};
    }};
    const checked=await script.adaptEpisodeScript(ctx);
    assert.equal(checked.script,say);
    assert.equal(requests.length,2);
    assert.match(requests[0],/^请整理这一集/);
    const req=payload(requests[0]);
    assert.equal(req.episode.number,3);
    assert.equal(req.previousScript.length,2000);
    assert.ok(Array.isArray(req.places));
    assert.equal(req.source,undefined);
    assert.match(requests[1],/无话可说/);
    await assert.rejects(script.adaptEpisodeScript({...ctx,llm:async()=>({script:'△不合格。'})}),/剧本格式/);
    assert.equal(episode.adaptedScript,undefined);
});
test('小说改编与加快节奏使用不同输入合同，无剧本清洗阈值误判',async()=>{
    const {script}=runtime().engine;
    const episode={id:'e',title:'归来'};
    const messages=[];
    const result=await script.adaptEpisodeScript({kind:'小说',episode,project:{episodes:[episode]},enableTighten:true,
        outlineEntry:{source:'她在雨中等人。',hook:'他靠近。'},llm:async(system,user)=>{
            messages.push(user);return {script:say+'\n△她收起雨伞，看向窗外。'.repeat(8)};
        }});
    assert.equal(result.paced,true);
    assert.match(messages[0],/^请改编这一集/);
    assert.equal(payload(messages[0]).reference.outline.hook,'他靠近。');
    assert.equal(payload(messages[0]).episode.text,'她在雨中等人。');
    assert.match(messages[1],/^请给这一集加快节奏/);
    assert.equal(payload(messages[1]).episode.novelText,'她在雨中等人。');
    assert.equal(payload(messages[1]).episode.script,result.script);
});
