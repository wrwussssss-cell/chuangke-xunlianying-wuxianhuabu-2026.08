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

test('小说按先后核对移动者和停留者，误把进门改成门前只修一次',async()=>{
    const {script}=runtime().engine;
    const episode={id:'e',title:'最后一班车'};
    const good='1-1、候车室 夜 内\n\n人物：小安、小江\n\n△小安跑进候车室，隔着玻璃望见外面的小江。';
    const bad=good.replace('跑进候车室','站在候车室门前');
    const req=[];
    const ctx={kind:'小说',episode,project:{episodes:[episode]},
        outlineEntry:{source:'小安跑进候车室，在靠窗处停步。他看见了屋外的小江。'},
        llm:async(_,user)=>{req.push(user);return {script:req.length===1?bad:good};}};
    const out=await script.adaptEpisodeScript(ctx);
    assert.equal(req.length,2);
    assert.equal(out.script,good);
    assert.equal(payload(req[0]).episode.text,ctx.outlineEntry.source);
    assert.ok(!Object.hasOwn(payload(req[0]),'movementEvidence'));
    assert.match(req[1],/进出动作/);
    let calls=0;
    const unsure=await script.adaptEpisodeScript({...ctx,llm:async()=>{calls++;return {script:bad};}});
    assert.equal(calls,2);
    assert.match(unsure.questions.join(''),/移动者/);
    assert.equal(unsure.script,bad);
});
test('精修不覆盖正确的出场动作，口头计划与否定句不作已发生的移动',async()=>{
    const {script}=runtime().engine;
    const episode={id:'e',title:'暂别'};
    const good='1-1、仓库门口 日 外\n\n人物：小李\n\n△小李走出仓库，站在屋外。'+'\n△他在门外抬手擦汗，蹲下整理鞋带。'.repeat(6);
    const bad=good.replace('走出仓库，站在屋外','仍留在仓库里');
    const novelText='“我准备走进礼堂，等你。”小李没有跑进车间。他走出仓库，系好鞋带。';
    const req=[];
    const result=await script.tightenEpisodeScript({episode,project:{episodes:[episode]},script:good,novelText,
        llm:async(_,user)=>{req.push(user);return {script:bad};}});
    assert.equal(payload(req[0]).episode.novelText,novelText);
    assert.ok(!Object.hasOwn(payload(req[0]),'movementEvidence'));
    assert.equal(req.length,2);
    assert.match(req[1],/走出仓库/);
    assert.equal(result.paced,false);
    assert.equal(result.script,good);
});

test('地名在动作前可作起点，假设和否定不触发复核，后句实行动作仍保留',async()=>{
    const {script}=runtime().engine;
    const episode={id:'e',title:'归来'};
    for (const [source,action] of [
        ['小安走出仓库。','小安从仓库里走了出来。'],
        ['小安跑进候车室。','小安从候车室门口跑进去，坐在长椅上。'],
        ['如果小安走进仓库，就会触发警报。他没有擅自跑进车间。','小安站在仓库门前，望向车间门口。'],
        ['假如小安走进仓库，就会触发警报。他转身跑进候车室。','小安停在仓库门前，转身跑进候车室。'],
    ]) {
        const requests=[];
        const out=await script.adaptEpisodeScript({kind:'小说',episode,project:{episodes:[episode]},outlineEntry:{source},
            llm:async(_,user)=>{requests.push(user);return {script:'1-1、街道 夜 外\n\n人物：小安\n\n△'+action};}});
        assert.equal(requests.length,1,action);
        assert.equal(payload(requests[0]).episode.text,source);
        assert.ok(!Object.hasOwn(payload(requests[0]),'movementEvidence'));
        assert.equal(out.questions.length,0);
    }
});

test('有明确人名时，另一人的入场不能抵消原移动者站在门前的错误',async()=>{
    const {script}=runtime().engine;
    const episode={id:'e',title:'车站'};
    const scene='1-1、车站 夜 外\n\n人物：小安、小江\n\n△';
    const correct=scene+'小安跑进候车室，小江停在门前。';
    let count=0;
    const out=await script.adaptEpisodeScript({kind:'小说',episode,project:{episodes:[episode]},
        outlineEntry:{source:'小安跑进候车室，小江停在门前。'},
        llm:async()=>({script:++count===1?scene+'小安站在候车室门前，小江跑进候车室。':correct})});
    assert.equal(count,2);
    assert.equal(out.script,correct);
    assert.equal(out.questions.length,0);
});

test('动作复核格式或请求失败保留首稿和元数据，取消或首次请求失败照常退出',async()=>{
    const {script}=runtime().engine;
    const episode={id:'e',title:'车站'};
    const first={script:'1-1、车站 夜 外\n\n人物：小安\n\n△小安站在候车室门前。',summary:'初稿',questions:['初稿疑问']};
    const ctx={kind:'小说',episode,project:{episodes:[episode]},outlineEntry:{source:'小安跑进候车室。'}};
    for (const second of [()=>({}),()=>{throw new Error('网络中断');}]) {
        let calls=0;
        const out=await script.adaptEpisodeScript({...ctx,llm:async()=>++calls===1?first:second()});
        assert.equal(calls,2);
        assert.equal(out.script,first.script);
        assert.equal(out.summary,first.summary);
        assert.match(out.questions.join(''),/移动者.*首稿.*初稿疑问/);
    }
    let stopped=false, calls=0;
    await assert.rejects(script.adaptEpisodeScript({...ctx,isCancelled:()=>stopped,llm:async()=>{
        if (++calls===1) return first;
        stopped=true;
        return {};
    }}),/已停止拆解/);
    await assert.rejects(script.adaptEpisodeScript({...ctx,llm:async()=>{throw new Error('首次失败');}}),/首次失败/);
});

test('从某处走出、带副词和先后词的移动按本人核对，另一人随后移动不能替代',async()=>{
    const {script}=runtime().engine;
    const episode={id:'e',title:'演出'};
    const scene='1-1、剧场 日 内\n人物：林初、阿宁\n△';
    for(const [source,bad,good] of [
        ['林初从化妆间里走了出来。','林初留在化妆间里。','林初走出化妆间。'],
        ['林初快步走进排练厅后，阿宁向她挥手。','林初停在排练厅门口，阿宁抬头，走进排练厅。','林初走进排练厅，阿宁挥手。'],
    ]){
        let count=0;
        const result=await script.adaptEpisodeScript({kind:'小说',episode,project:{episodes:[episode]},outlineEntry:{source},
            llm:async()=>({script:scene+(++count===1 ? bad : good)})});
        assert.equal(count,2,source);
        assert.ok(result.script.endsWith(good));
        assert.equal(result.questions.length,0);
    }
    assert.deepEqual(Object.keys(script.movementBrief('林初走进排练厅。')),[]);
});

test('精修允许合并同一轮，保护单句动机、答复、场次空间和声音归属',async()=>{
    const {script}=runtime().engine;
    const source=[
        '1-1、修理铺 夜 内','人物：小冬、大林','△大林从抽屉里取出一封信，递给小冬。小冬望向窗外，警惕地压低声音。',
        '小冬（内心声）：如果还有人看守，我就不去了。','小冬：今晚有人吗？','大林：我去过了。','大林：他们都走了。',
        '1-2、码头 夜 外','人物：小冬','△小冬攥紧手里沾了机油的信封，小心地沿着石板路走到河边，俯身望向漆黑的水面。',
    ].join('\n\n');
    const compressed=source.replace('。\n\n大林：他们','，他们');
    const ctx={script:source,epNum:1,episode:{title:'过河'}};
    for(const bad of [compressed.replace(/小冬（内心声）：.*\n/u,''),compressed.replace(/大林：.*\n/u,''),
        compressed.replace('码头 夜 外','修理铺 夜 内'),compressed.replace('（内心声）','')]){
        const requests=[];
        const result=await script.tightenEpisodeScript({...ctx,llm:async(_,user)=>{requests.push(user);return {script:bad};}});
        assert.equal(requests.length,2);
        assert.match(requests[1],/问答次序|核对独立场次/);
        assert.equal(result.paced,false);
        assert.equal(result.script,source);
    }
    assert.equal((await script.tightenEpisodeScript({...ctx,llm:async()=>({script:compressed})})).paced,true);
    const long=source.repeat(400);
    assert.equal((await script.tightenEpisodeScript({...ctx,script:long})).script,long);
});

test('精修可把纯过渡并入下一场首拍、把独处对白转为心声，经过的空间不可抹掉',async()=>{
    const {script}=runtime().engine;
    const step='1-1、广场 夜 外\n人物：小冬\n△小冬穿过广场。\n小冬：原来是他。';
    const next='1-2、车行 夜 内\n人物：小冬、大林\n△小冬推门，大林把旧车靠在橱窗边，手里捏着一串刚刚找回的钥匙。小冬抬头看到墙上的时钟，秒针在走，分针却始终停在原处。\n小冬：还来得及吗？\n大林：跟我来。';
    const merged=next.replace('△小冬推门','△小冬穿过广场。\n小冬内心声：原来是他。\n△小冬推门');
    const ctx={script:step+'\n'+next,epNum:1,episode:{title:'重逢'}};
    for(const [candidate,accepted] of [[merged,true],[merged.replace('穿过广场','赶到'),false],[merged.replace('小冬内心声：原来是他。',''),false]]){
        const out=await script.tightenEpisodeScript({...ctx,llm:async()=>({script:candidate})});
        assert.equal(out.paced,accepted,candidate);
    }
});

test('同长度中段改稿不复用旧剧本，精修取消不会被吞掉',async()=>{
    const {script}=runtime().engine;
    const originalSource='春雨。'.repeat(40)+'开门。'+'秋风。'.repeat(40);
    const episode={id:'e',title:'归来',originalSource,adaptedScript:say,adaptedSourceHash:script.scriptHash(originalSource,'小说',1)};
    const ctx={episode,project:{episodes:[episode]},kind:'小说'};
    assert.equal((await script.adaptEpisodeScript(ctx)).reused,true);
    const next=originalSource.replace('开门','关门');
    const result=await script.adaptEpisodeScript({...ctx,outlineEntry:{originalSource:next},llm:async()=>({script:say})});
    assert.equal(result.reused,false);
    assert.equal(result.originalSource,next);
    await assert.rejects(script.tightenEpisodeScript({...ctx,script:say.repeat(4),llm:async()=>{
        throw Object.assign(new Error('用户中止'),{name:'AbortError'});
    }}),/用户中止/);
});

test('对话和内心声分别核对说话轮次，动作插入、分句、合句均可，不能丢回应或换人',async()=>{
    const {script}=runtime().engine;
    const start='1-1、仓库 夜 内\n人物：小安、小路\n△雨声敲打屋顶，地上的空纸盒被风吹得不停翻滚。小安按亮手电，看向紧闭的卷帘门。小路从身后递来一把生锈的小锁，把外套披在小安身上，两人慢慢靠近那道门。\n';
    const thoughts='小安内心声：钥匙还在桌上。\n小安内心声：他应该还没走。';
    const asks='小路：看到他了吗？\n小路：他是不是在里面？';
    const replies='小安：没有。\n小路：你再确认一遍。\n小安：好。';
    const scene=start+[thoughts,asks,replies].join('\n');
    const mixed=start+'小安内心声：钥匙还在桌上。\n小路：看到他了吗？\n△小安举高手电。\n小安内心声：他应该还没走。\n小路：他是不是在里面？\n'+replies;
    const merged=start+'小安内心声：钥匙在，他应该没走。\n小路：看到他在里面了吗？\n'+replies;
    for(const [source,candidate,accepted] of [
        [scene,scene,true],[scene,merged,true],[merged,mixed,true],[scene,mixed,true],
        [scene,mixed.replace('小安：没有。',''),false],
        [scene,mixed.replace('小安：没有。\n小路：你再确认一遍。','小路：你再确认一遍。\n小安：没有。'),false],
        [scene,mixed.replaceAll('小安内心声','小路内心声'),false],
        [scene,mixed.replace('小安：没有。','小安（电话中）：没有。'),false],
    ]) {
        let calls=0;
        const out=await script.tightenEpisodeScript({episode:{title:'重逢'},epNum:1,script:source,
            llm:async()=>{calls++;return {script:candidate};}});
        assert.equal(out.paced,accepted,candidate);
        assert.equal(calls,accepted ? 1 : 2);
        if(!accepted) assert.match(out.questions.join(''),/已保留初稿.*问答次序/);
    }
});

test('纯过渡动作可保留在带建筑前缀的下一场，地名别称仅提示，不为此重发',async()=>{
    const {script}=runtime().engine;
    const transit='1-1、市立剧院后台 夜 内\n人物：阿音\n△阿音跑进后台，推开第二道门。\n';
    const final='1-2、后台化妆室 夜 内\n人物：阿音、阿杰\n△阿杰弯着腰，在整排发光的镜前一张一张翻找演出单，脚下摊着一只没扣好的道具箱。阿音一把按住他的手，把演出单塞回抽屉。\n阿音：先别找了。\n阿杰：为什么？';
    const merged=final.replace('后台化妆室','市立剧院后台化妆室').replace('△阿杰','△阿音跑进后台，推开第二道门。\n△阿杰');
    let calls=0;
    const ctx={episode:{title:'遗失'},epNum:1,script:transit+final};
    const result=await script.tightenEpisodeScript({...ctx,llm:async()=>{calls++;return {script:merged};}});
    assert.equal(result.paced,true);
    assert.equal(result.questions.length,0);
    const renamed=await script.tightenEpisodeScript({...ctx,llm:async()=>{calls++;return {script:ctx.script.replace('后台化妆室','演员准备室'),questions:['核对别称']};}});
    assert.equal(renamed.paced,true);
    assert.match(renamed.questions.join(''),/核对别称.*独立场次/);
    assert.equal(calls,2);
});
