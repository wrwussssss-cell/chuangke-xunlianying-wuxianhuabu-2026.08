// Offline F-12 projection. Load only the pinned server's pure functions,
// never initialize its application, file store, tools or network routes.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';
import {capture, sandbox} from '../drama-system-capture.mjs';

const json = value => JSON.parse(JSON.stringify(value));
const digest = text => createHash('sha256').update(text).digest('base64');
const brand = text => text.replaceAll('AIFISHER','训练营').replaceAll('一键下沉剧','一键短剧');

function reference310() {
    const override = process.env.AIFISHER_310_SERVER;
    const file = override || 'F:/AIFISHER最新安装包/AIFISHER/versions/3.0.10/app/server/index.js';
    if (!override && !fs.existsSync(file)) return null;
    const s = fs.readFileSync(file,'utf8');
    assert.equal(createHash('sha256').update(s).digest('hex'),
        'e6ec34c71b65182a3c419c40d005088ff98b0542047bab78576d4646bf126fe0','3.0.10 服务端基线发生变化');
    const ctx = vm.createContext({s:fn=>fn});
    const run = code => vm.runInContext(code,ctx,{timeout:3000});
    function part(begin,end) {
        const a=s.indexOf(begin), b=s.indexOf(end,a);
        assert.ok(a>=0 && b>a,begin+' → '+end);
        return s.slice(a,b);
    }
    const fn = key => part('function '+key+'(','}s('+key+',')+'}';
    const vars = (...pairs) => pairs.forEach(([a,b])=>run('var '+part(a,b)+';'));
    // 3.0.10 calls the operation dispatcher Gj and the asset contract kRe.
    run(fn('Fj')+fn('zl')+'var he=zl;');
    run(part('var qRe={character','var kRe='));
    vars(['MRe=he(', ',DRe=he'],['Jj=he(', ',bRe=he'],['Bwt=he(', ',Qwt='],
        ['Mwt=he(', ',Pwt='],['kRe=he(', ',ET=he'],['zwt=he(', ',YRe='],['Vwt=he(', ';function WRe(']);
    run(part('function wD(', 'function wk(')+part('function D7e(','function gd('));
    vars(['Nr="[ ',';s(wD,'],['SD="(?:',';s(wk,'],['fh=s(e=>e.replace(',';s(D7e,'],['G7e=/',';s(jte,'],
        ['m3=Object.freeze([/^(?:系统',';s(Hg,'],['ij=/(?:们',';s(tT,']);
    run(part('function Hg(','function pB(')+part('function tT(','function sj(')+part('function LC(','function SCe(')+fn('Gj'));
    // Resolve source routes, active statuses and optional cast notes using
    // the original predicates. Skill bytes are independently locked by #1–3.
    vars(['PD=Object.freeze(["relay"',',iLt='],['LD="legacy-chenyu"',',Xw='],
        ['gp=s((e,t)=>!!e?.settings',';s(xT,'],['BI=Object.freeze(["queued"',',EB='],
        ['Dwt=[he(', ';function zRe('], ['Kr=s(e=>!!e&&typeof e===he(', ';']);
    run(part('function Do(','function t8e(')+part('function une(','function _x(')+
        part('function Oa(','function fne(')+fn('zRe')+fn('KRe')+fn('Fwt'));
    return (project,episode,options,skillDoc) => {
        const doc = {
            title:project.title,settings:{ratio:project.ratio,artStyle:project.style==='3D 漫剧'?'3d':'realistic',
                imageRoutes:options.imageRoutes},assets:project.assets,
            episodes:project.episodes.map(ep=>({...ep,script:ep.adaptedScript || ep.script || ''})),
            segments:episode.segments.map(seg=>({...seg,episodeId:episode.id,sourceText:seg.source,assetIds:seg.assets})),
        };
        const [system,user] = ctx.Gj(doc,{operation:'assets',episodeId:episode.id,...options},skillDoc);
        return {system:brand(system.content),user:user.content};
    };
}

const script = [
    '1-1、客厅 日 内',
    '△业主群：“楼下有人。” “我看到灯光。”',
    '△林舟发过来一条消息：别出门。',
    '△苏珊发过来一条消息：晚上见。',
].join('\n');
const groupMessages = ['△群聊文字：“楼下有人。”','△群聊文字：“我看到灯光。”'];
const novel = '未改编原文不入包';
const card = (id,kind,name,extra={}) => ({id,kind,name,description:name+'的定义',versions:[],...extra});
function fixture() {
    const other = {id:'old',title:'第一集',adaptedScript:'1-1、客厅 日 内\n△林舟开门。',script:'应由改编稿覆盖',
        segments:[{id:'old1',source:'△林舟开门。',assets:['c','shared']}]};
    const episode = {id:'now',title:'第二集',adaptedScript:script,segments:[
        {id:'s',source:'△林舟查看业主群。',assets:['extra','c'],sceneId:'',missingAssets:[{kind:'scene',name:'客厅'}]},
        {id:'locked',source:'△桌上放着纸张。',assets:['room','lockedCard'],sceneId:'room',locked:true},
    ]};
    const assets = [
        card('c','character','林舟'),card('retired','character','苏珊',{archived:true}),
        card('room','scene','客厅'),card('shared','scene','旧宅'),card('lockedCard','prop','纸张'),
        card('picture','prop','相机',{versions:[{id:'v',url:'/assets/example.png'}]}),
        card('task','prop','灯泡',{imageTask:{id:'job'}}),
        card('audio','character','林海',{voiceAudio:{url:'/assets/example.wav'}}),
        card('text','prop','字条',{referenceMode:'text'}),card('extra','prop','误挂物品'),card('orphan','prop','误建物品'),
    ];
    const project = {title:'灯光',style:'真人写实',ratio:'9:16',assets,
        bible:{props:assets.filter(a=>a.kind==='prop').map(a=>({name:a.name,assetId:a.id}))},
        episodes:[other,episode,{id:'after',title:'第三集',script:'3-1、街头 夜 外\n△林舟走出。'},
            {id:'future',title:'第四集',pendingPlan:true,script:novel,originalSource:novel,segments:[{source:novel}]},
            {id:'outline',title:'第五集',originalSource:novel,segments:[]}],
        generatedOutline:Array.from({length:5},()=>({source:novel})),
    };
    return {project,episode};
}

// Capture through the real request transport. Separately apply the operation's
// native response schema to a duplicate fixture, leaving the original intact.
async function request({project,episode},options={},asset=null) {
    const call = await capture('F-12', (e,c)=>{
        const input = {project,episode,llm:c.llm,scriptText:episode.adaptedScript,
            segments:episode.segments,...options};
        if (asset) return e.assetPrompt.buildAssetImagePrompt({...input,asset});
        if (options.rescan) return e.plan.reextractEpisodeAssets(input);
        return e.bible.buildOrMergeProjectBible(input);
    });
    assert.ok(!call.user.includes(novel),'未改编小说泄漏');
    return {...call,data:JSON.parse(call.user.slice(call.user.indexOf('{')))};
}

async function compare(f,options,call,reference) {
    if (!reference) return;
    const skillDoc = await sandbox().engine.skills.getAssetPlanningInstructions(f.project.style,options);
    const original = reference(f.project,f.episode,options,skillDoc);
    assert.equal(call.system,original.system,'Gj + Ywt 完整 system 与 3.0.10 不同');
    assert.equal(call.user,original.user,'Gj 输入与 3.0.10 不同');
}

async function apply(f,options,reply,expected) {
    const {engine} = sandbox();
    const calls = [];
    const input = {...f,...options,scriptText:f.episode.adaptedScript,segments:f.episode.segments,
        newAsset:()=>assert.fail('应复用已有卡'), llm:async (system,user)=>{
            calls.push({system,user});
            return json(reply);
        }};
    const result = options.rescan ? await engine.plan.reextractEpisodeAssets(input)
        : await engine.bible.buildOrMergeProjectBible(input);
    assert.deepEqual(calls,[{system:expected.system,user:expected.user}]);
    return json(result);
}

export async function verifyF12Assets() {
    const reference = reference310();
    const f = fixture(), {project,episode} = f;
    const rescan = {rescan:true};
    const call = await request(f,rescan);
    const {data} = call;
    assert.equal(data.otherEpisodesComplete,true);
    assert.deepEqual(data.otherEpisodes,[
        {title:'第一集',script:project.episodes[0].adaptedScript},
        {title:'第三集',script:project.episodes[2].script},
    ]);
    assert.deepEqual(data.groupMessages,groupMessages);
    assert.deepEqual(data.requiredCast,['林舟']);
    assert.deepEqual(data.missingSceneSegments,['s']);
    assert.ok(!data.existingAssets.some(a=>a.id==='retired'));
    assert.deepEqual(data.existingAssets,project.assets.filter(a=>!a.archived)
        .map(({id,kind,name,description})=>({id,kind,name,description})));
    assert.equal(digest(call.system),'SklBr8GrdW05h+Z19JFcsDX/9E+z1mug6gRxZ6cKsmQ=');
    await compare(f,rescan,call,reference);

    const first = await request(f);
    assert.ok(!Object.hasOwn(first.data,'otherEpisodesComplete'));
    assert.deepEqual(first.data.groupMessages,groupMessages);
    assert.equal(digest(first.system),'wy4W36TAziWVfjMT6Y9OKp1Wp+KDZ9Cb/froU7kp3Tk=');
    await compare(f,{},first,reference);
    const castOnly = await request(f,{kinds:['character']});
    assert.deepEqual(castOnly.data.requiredCast,['林舟']);
    for (const key of ['groupMessages','missingSceneSegments','otherEpisodesComplete']) assert.ok(!Object.hasOwn(castOnly.data,key),key);
    const noSender = fixture();
    noSender.project.assets.find(a=>a.id==='c').archived=true;
    assert.deepEqual((await request(noSender)).data.requiredCast,[]);
    const portrait = fixture();
    const note = '林舟：二十七岁，短发。';
    portrait.episode.droppedText=[{reason:'人物小传',text:note}];
    const live={...rescan,imageRoutes:{character:'gpt-image-2.6',scene:'rh-cn'}};
    const portraitCall=await request(portrait,live);
    assert.deepEqual(portraitCall.data.characterNotes,[note]);
    assert.equal(portraitCall.data.castingBrief,sandbox().engine.skills.RUNTIME_RULES.CASTING_BRIEF);
    await compare(portrait,live,portraitCall,reference);
    const mixed = fixture();
    mixed.project.style='3D 漫剧';
    for (const characterGpt of [true,false]) {
        const imageRoutes=characterGpt ? {character:'gpt-image-2.6',scene:'rh-cn'}
            : {character:'rh-cn',scene:'gpt-image-2.6'};
        const options={...rescan,imageRoutes};
        const multi=await request(mixed,options);
        assert.ok(multi.loaded.includes('studio-assets-3d/SKILL.md'));
        assert.equal(multi.loaded.includes('manju-character-design/SKILL.md'),characterGpt);
        assert.equal(multi.loaded.includes('gpt-3d-drama-assets/SKILL.md'),!characterGpt);
        await compare(mixed,options,multi,reference);
    }

    const image = await request(f,{},project.assets[0]);
    assert.deepEqual(image.data.episodes,project.episodes.map(ep=>({title:ep.title,
        script:ep.pendingPlan?'':ep.adaptedScript || ep.script || ''})));
    const proof = fixture();
    proof.project.episodes[4].segments=[{source:'△封面写着交接表。'}];
    const prop = proof.project.assets.find(a=>a.kind==='prop');
    assert.equal((await request(proof,{},prop)).data.episodes[4].script,'');
    prop.storyEvidence={text:['交接表']};
    assert.equal((await request(proof,{},prop)).data.episodes[4].script,'△封面写着交接表。');

    // Nearest first, prefer the next episode at the same distance. Once a
    // whole episode no longer fits, do not use a smaller, more distant one.
    const long = fixture();
    const far={title:'远集',id:'far',script:'短'};
    const prev={title:'前集',id:'prev',script:'前'.repeat(15000)};
    const next={title:'后集',id:'next',script:'后'.repeat(15001)};
    long.project.episodes=[far,prev,long.episode,next];
    const limited=await request(long,rescan);
    assert.equal(limited.data.otherEpisodesComplete,false);
    assert.deepEqual(limited.data.otherEpisodes,[{title:next.title,script:next.script}]);
    assert.equal(digest(limited.system),'S9wbKMzBCeE820MCe4LS1WyiO/8pRXVXSfqY+S6P6Ik=');
    await compare(long,rescan,limited,reference);
    long.project.episodes.shift();
    next.script=next.script.slice(1);
    const exact = await request(long,rescan);
    assert.equal(exact.data.otherEpisodesComplete,true);
    assert.deepEqual(exact.data.otherEpisodes,[prev,next].map(({title,script})=>({title,script})));
    await compare(long,rescan,exact,reference);

    const protectedIds=['shared','lockedCard','picture','task','audio','text'];
    const dropped = await apply(f,rescan,{assets:[],drop:[...protectedIds,'extra','orphan'],questions:[]},call);
    for (const id of protectedIds) {
        const item=dropped.assets.find(a=>a.id===id);
        assert.ok(item && !item.archived,id+' 不得归档');
    }
    assert.deepEqual(dropped.segments[1],episode.segments[1]);
    for (const id of ['orphan','extra']) {
        assert.equal(dropped.assets.find(a=>a.id===id)?.archived,true,id);
        assert.ok(!dropped.bible.props.some(a=>a.assetId===id),id);
        assert.ok(!dropped.segments[0].assets.includes(id),id);
    }

    const opts={repairSegmentId:'s',kinds:['scene']};
    const repair=await request(f,opts);
    assert.deepEqual(repair.data.segments,[{id:'s',sourceText:episode.segments[0].source,
        assetIds:['extra','c'],missingAssets:[{kind:'scene',name:'客厅'}],generating:false}]);
    assert.deepEqual(repair.data.groupMessages,groupMessages);
    assert.equal(digest(repair.system),'jih40bKDr3ibJWwg50pqGeCZz8QXE/ChyA/PsG3qzO4=');
    await compare(f,opts,repair,reference);
    for (const binding of ['existingAssetBindings','existingSceneBindings']) {
        const link={segmentId:'s',assetId:'room',...(binding==='existingAssetBindings' && {name:'客厅'})};
        const result=await apply(f,opts,{assets:[],[binding]:[link],questions:[]},repair);
        assert.equal(result.assets.length,project.assets.length);
        const seg=result.segments[0];
        assert.deepEqual(seg.assets,['extra','c','room']);
        assert.equal(seg.sceneId,'room');
        assert.ok(!Object.hasOwn(seg,'missingAssets'));
        assert.deepEqual(result.segments[1],episode.segments[1]);
    }
    return {original:reference?'3.0.10 Gj 逐字比对 8 组':'原档缺失，仅校验固定摘要与输入断言',
        protected:protectedIds.length,archived:2,repair:2};
}
