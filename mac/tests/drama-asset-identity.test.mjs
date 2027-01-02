import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

function harness() {
    const env = vm.createContext({});
    for (const name of ['engine-skills','engine-script','engine-plan','engine-bible','engine-asset-prompt','engine-cast-continuity']) {
        const url = new URL('../static/js/drama-engine/'+name+'.js',import.meta.url);
        vm.runInContext(readFileSync(url,'utf8'),env,{filename:name});
    }
    const {bible,plan,castContinuity,skills} = env.DramaEngine;
    skills.getAssetPlanningInstructions = skills.getPlanInstructions = async ()=>'';
    let id=0;
    const newAsset = spec=>({...spec,id:'card-'+(++id),versions:[]});
    const extract = (project,episode,response)=>bible.buildOrMergeProjectBible({
        project,episode,newAsset,llm:async()=>response,
    });
    return {bible,plan,castContinuity,extract,newAsset};
}
const actor = (id,name,spec={})=>({id,name,kind:'character',gender:'女',...spec});
const scene = (id,name,spec={})=>({id,name,kind:'scene',...spec});
const plain = value=>JSON.parse(JSON.stringify(value));

test('本集自报姓名不改写回包身份，绑定逐拍核对，保留对白原字',async()=>{
    const {plan,extract,newAsset}=harness();
    for (const reverse of [false,true]) {
        const episode = {id:'one',title:'初见',adaptedScript:'少女：我叫孟秋。\n△孟秋站了起来。'};
        const project = {episodes:[episode],assets:[]};
        const rows = [actor('a','少女'),actor('b','孟秋')];
        const result = await extract(project,episode,{assets:reverse ? rows.reverse() : rows});
        assert.deepEqual(plain(result.bible.characters.map(c=>c.name)),rows.map(a=>a.name));
        assert.equal(result.assets.length,2);
        const card = plan.findAssetByName(result.assets,'character','少女');
        assert.notEqual(card.id,plan.findAssetByName(result.assets,'character','孟秋').id);
        const output = await plan.planEpisodeAndAssets({
            episode,project:{...project,...result},uid:()=> 's',newAsset,
            llm:async (sys,text)=>{
                const input=JSON.parse(text.slice(text.indexOf('{')));
                assert.deepEqual(Object.keys(input.assets[0]).sort(),['description','id','kind','name']);
                assert.equal(card.episodeNames,undefined);
                if (input.operation==='bind-segment-assets') return {bindings:[{segmentId:'s',
                    characterIds:[card.id],primarySceneId:null,sceneIds:[],propIds:[]}]};
                return {segments:[{startLine:1,endLine:2,assetIds:[card.id]}]};
            },
        });
        assert.deepEqual(plain(output.segments[0].assets),[card.id]);
        assert.equal(output.segments[0].dialogue[0].speaker,'少女');
        assert.equal(output.segments[0].dialogue[0].text,'我叫孟秋。');
    }
});

test('前集暂称与新实名独立，保留各自 ID、姓名、定妆和声线，重入不重复新增',async()=>{
    const {extract,plan}=harness();
    const old = actor('old','小女孩',{voice:'清晰',adopted:'v',versions:[{id:'v',url:'/assets/still.png'}]});
    const episode = {id:'two',title:'后集',adaptedScript:'小女孩真名是何苗。'};
    let project = {episodes:[{id:'one',segments:[{assets:['old']}]},episode],assets:[old]};
    const original=structuredClone(project);
    for (let i=0;i<2;i++) {
        const data=await extract(project,episode,{assets:[actor('n','何苗')]});
        assert.deepEqual(plain(data.assets.map(a=>a.id)),['old','card-1']);
        assert.equal(data.bible.characters.length,1);
        const [card]=data.assets;
        assert.equal(card.name,'小女孩');
        assert.equal(card.voice,'清晰');
        assert.equal(card.adopted,'v');
        assert.deepEqual(card.versions,old.versions);
        assert.equal(plan.findAssetByName(data.assets,'character','何苗')?.id,'card-1');
        if (!i) assert.deepEqual(project,original);
        project={...project,...plain(data)};
    }
});

test('同集临时称呼需要可靠证据，多候选、年龄变化、性别冲突、另一个人均不合并',async()=>{
    const {extract}=harness();
    for (const [source,role,person] of [
        ['少女与孟秋一同进门。',{},{}],
        ['另一位少女真名是孟秋。',{},{}],
        ['少女真名是孟秋。',{}, {gender:'男'}],
        ['少女真名是孟秋。',{}, {description:'十年后的孟秋'}],
        ['少女真名是孟秋。',{}, {description:'十年后'}],
        ['少女真名是孟秋。',{castDistinct:['b']},{}],
    ]) {
        const ep={id:'e',adaptedScript:source};
        const res=await extract({assets:[]},ep,{assets:[actor('a','少女',role),actor('b','孟秋',{aliases:['少女'],...person})]});
        assert.equal(res.assets.length,2,source);
    }
    const project={assets:[actor('a','少女'),actor('b','少女')]};
    const res=await extract(project,{id:'ep',adaptedScript:'少女真名是孟秋。'},{assets:[actor('new','孟秋')]});
    assert.equal(res.assets.length,3);
});

test('不同空间共用场头时原样保留回包中的局部、独立房间和昼夜',async()=>{
    const {extract,plan}=harness();
    const ep={id:'e',adaptedScript:'1-1、叶微家的画架 日 内\n△小时候的叶微家的画架上散落了纸片。\n1-2、叶微家的储藏间 日 内\n△她走进叶微家的储藏间。'};
    const raw={assets:[scene('s','小时候的叶微家（日）',{description:'叶微家的画架斜靠在墙边。'}),
        scene('d','叶微家的画架'),scene('b','叶微家的储藏间'),scene('sn','小时候的叶微家（夜）')]};
    const result=await extract({assets:[]},ep,raw);
    assert.deepEqual(plain(result.assets.map(a=>a.name)),raw.assets.map(a=>a.name));
    assert.equal(plan.findSceneForHeading(result.assets,{sceneName:'叶微家的画架',fullLabel:'叶微家的画架（日）',timeOfDay:'日',intExt:'内'})?.id,result.assets[1].id);
    const next=plan.mergeExtractedAssets([],{
        scenes:[scene('a','旧日北车库',{description:'中央是检修台。'}),scene('b','旧日北车库的检修台'),scene('c','旧日北车库的办公室')],
    },spec=>({...spec,id:spec.name}));
    assert.deepEqual(next.map(a=>a.name),['旧日北车库','旧日北车库的办公室']);
});

test('同名候选不按输入顺序决定或再造卡，显式 ID 和已绑定说话人优先',()=>{
    const {bible,plan,newAsset}=harness();
    const people=[actor('a','乔云'),actor('b','乔云')];
    for (const order of [people,people.slice().reverse()]) {
        assert.equal(plan.findAssetByName(order,'character','乔云'),null);
        assert.equal(plan.findAssetByName(order,'character','b').id,'b');
        assert.equal(plan.mergeExtractedAssets(order,{characters:[{name:'乔云'}]},newAsset).length,2);
        assert.equal(bible.mergeBibleIncremental({characters:order},{characters:[{name:'乔云'}]}).characters.length,2);
        assert.deepEqual(plain(plan.bindSegmentAssets({},[{speaker:'乔云',text:'好。'}],order).assets),[]);
        assert.deepEqual(plain(plan.bindSegmentAssets({},[{speaker:'乔云',characterId:'b',text:'好。'}],order).assets),['b']);
    }
});

test('重识别和首次提取用相同的相邻整集，保护历史媒体，疑问与本集实际引用回读',async()=>{
    const {bible,plan,newAsset}=harness();
    const source='△孟秋打开木箱。';
    const protectedShot={id:'done',source,assets:['prior'],versions:{prior:'v1'},outputs:[{id:'video'}]};
    const episode={id:'ep2',title:'本集',adaptedScript:source,segments:[
        protectedShot,{id:'new',source,assets:['actor']},
    ]};
    const project={episodes:[{id:'ep1',title:'之前',script:'字'.repeat(4000)},episode,{id:'ep3',title:'之后'}],
        generatedOutline:[{},{},{source:'△下集明确身份。'}],
        assets:[actor('prior','顾默',{adopted:'v1',versions:[{id:'v1'}]}),actor('actor','孟秋')]};
    const question='孟秋的发饰是否在下一场仍保留？';
    const res=await plan.reextractEpisodeAssets({
        project,episode,newAsset,llm:async(sys,user)=>{
            const request=JSON.parse(user.slice(user.indexOf('{')));
            assert.deepEqual(request.otherEpisodes,plain(bible.otherEpisodeScripts(project,episode)));
            assert.deepEqual(request.otherEpisodes.map(e=>e.script),['字'.repeat(4000)]);
            assert.equal(request.otherEpisodesComplete,true);
            assert.ok(!user.includes('下集明确身份'));
            return {assets:[],questions:[question],drop:['prior']};
        },
    });
    assert.deepEqual(res.segments[0],protectedShot);
    assert.equal(res.assets.length,2);
    const saved=plain({...project,...res});
    assert.deepEqual(plain(bible.segmentAssetQuestions(saved,episode,res.segments[1])),[question]);
    assert.deepEqual(plain(bible.segmentAssetQuestions(saved,episode,protectedShot)),[]);
    assert.deepEqual(plain(bible.segmentAssetQuestions(saved,project.episodes[0],res.segments[1])),[]);
    saved.questions=[];
    assert.deepEqual(plain(bible.segmentAssetQuestions(saved,episode,res.segments[1])),[]);
});

test('旧项目仅在可编辑段重绑，原图、已编排、固定版本和已完成段不变，重复核对幂等',()=>{
    const {castContinuity}=harness();
    const role=actor('role','少女'),named=actor('named','沈璐');
    const shot={id:'a',source:'少女真名是沈璐。',assets:['role'],versions:{},
        dialogue:[{speaker:'少女',text:'好。',characterId:'role'}],chenyuRefs:['role'],presence:{presentCharacterIds:['role']}};
    const ep={id:'e',assetsConfirmed:true,segments:[shot,{id:'b',assets:['named'],source:'沈璐向前走。'},
        {...shot,id:'c',task:'in-flight'},{...shot,id:'d',versions:{role:'v'}},{...shot,id:'p',prompt:'已编排'},
        {...shot,id:'f',outputs:[{id:'movie'}]}]};
    const project={assets:[role,named],episodes:[ep]}, original=structuredClone(project);
    const result=castContinuity.reconcileEpisode(project,'e');
    assert.equal(result.changed,true);
    assert.deepEqual(project,original);
    const updated=result.project.episodes[0];
    assert.equal(updated.assetsConfirmed,false);
    const first=plain(updated.segments[0]);
    assert.deepEqual(first.assets,['named']);
    assert.deepEqual(first.dialogue,[{speaker:'沈璐',text:'好。',characterId:'named'}]);
    assert.deepEqual(first.presence.presentCharacterIds,['named']);
    assert.deepEqual(first.chenyuRefs,['named']);
    for (let i=1;i<ep.segments.length;i++) assert.equal(updated.segments[i],ep.segments[i]);
    assert.equal(castContinuity.reconcileEpisode(result.project,'e').changed,false);
    role.castDistinct=['named'];
    assert.equal(castContinuity.reconcileEpisode(project,'e').changed,false);
});

test('场次和引文共同限定待核对问题，已出现同一人物的开场与同场前段均不泄露后续变化',async()=>{
    const {bible,extract}=harness();
    const segments=[
        {id:'s1',source:'3-1、旧宅 日 内\n△岳禾走进门厅。',assets:['a']},
        {id:'s2',source:'3-6、后院 夜 外\n△岳禾拿起手电。',assets:['a']},
        {id:'s3',source:'△岳禾脸上出现一道蓝光。',assets:['a']},
        {id:'s4',source:'△墙面也闪过一道蓝光。',assets:['b']},
    ];
    const episode={id:'third',segments,adaptedScript:segments.map(s=>s.source).join('\n')};
    const assets=[actor('a','岳禾'),actor('b','关雯'),scene('hall','旧宅（日）'),scene('yard','后院（夜）')];
    const question='岳禾在3-6结尾出现“一道蓝光”，是否需要补充独立造型？';
    const project={episodes:[episode],assets};
    const result=await extract(project,episode,{assets:[],questions:[question]});
    for (const saved of [{...project,bible:plain(result.bible),questions:result.warnings},{...project,questions:[question]}]) {
        assert.deepEqual(segments.map(s=>plain(bible.segmentAssetQuestions(saved,episode,s))),[[],[],[question],[]]);
    }
});

test('跨集开场延续后才问名，提取不擅自合并，保留前集卡片、定妆和声线',async()=>{
    const {extract,plan}=harness();
    const old=actor('prior','蒙面人',{voice:'低而缓',voiceAudio:{url:'/assets/test.wav'},
        aliases:['站台里的蒙面人'],versions:[{id:'chosen',url:'/assets/reference.png'}],adopted:'chosen'});
    const first={id:'one',title:'送别',segments:[{assets:['prior'],source:'△蒙面人站在站台边。',outputs:[{id:'done'}]}]};
    const source=['2-1、站台 日 外','人物：列车长、温岚','△蒙面人抬起手。','列车长：快上车。','温岚：我不能走。',
        '△列车长拦住蒙面人。','列车长：那……你叫什么？','温岚：温岚。','△列车驶离站台。'].join('\n');
    const episode={id:'two',title:'重逢',adaptedScript:source,segments:[]};
    const project={episodes:[first,episode],assets:[old,scene('platform','站台（日）')],bible:{characters:[{name:old.name}]}};
    const original=structuredClone(project);
    const output=await extract(project,episode,{assets:[actor('new','温岚',{description:'站台上的乘客'})]});
    const saved=plain(output);
    assert.deepEqual(saved.assets.map(a=>a.id),['prior','platform','card-1']);
    assert.equal(saved.bible.characters.length,2);
    assert.equal(plan.findAssetByName(saved.assets,'character','温岚')?.id,'card-1');
    for (const key of ['name','voice','voiceAudio','adopted','versions']) assert.deepEqual(saved.assets[0][key],old[key]);
    assert.deepEqual(project,original);
});

test('旁人插话、第三人在场、隔场作答、问话者本人、同声不同人和角色候选冲突均不提前继承',async()=>{
    const {extract}=harness();
    const voice='清晰明亮';
    const prompt='列车长：你叫什么？';
    const answer='温岚：温岚。';
    const base=actor('prior','蒙面人',{voice,adopted:'chosen',versions:[{id:'chosen',url:'/assets/reference.png'}]});
    for (const [name,cast,turns,extra,spec={}] of [
        ['他人抢答','列车长、温岚',[prompt,'乘客：温岚。',answer]],
        ['另一人在场','列车长、温岚、乘客',[prompt,answer]],
        ['异场','列车长、温岚',[prompt,'2-2、车厢 日 内',answer]],
        ['问话者本人','列车长、温岚',['温岚：你叫什么？',answer]],
        ['同声不同人','列车长、温岚',[prompt,answer],null,{castDistinct:['prior']}],
        ['多个候选','列车长、温岚',[prompt,answer],actor('other','蒙面人')],
        ['多次问名','列车长、温岚',[prompt,answer,prompt,answer]],
        ['变装','列车长、温岚',[prompt,answer],null,{description:'另一次化装'}],
        ['别人的回答','列车长、温岚',[prompt,'乘客：温岚。']],
        ['不在现场','列车长、温岚',[prompt,'温岚（电话）：温岚。']],
        ['抢答批注','列车长、温岚',[prompt,'温岚（抢答）：温岚。']],
        ['只有声线相同','列车长、温岚',['列车长：到站了。',answer]],
    ]) {
        const people=extra ? [base,extra] : [base];
        const first={id:'one',segments:[{assets:people.map(a=>a.id),source:'△蒙面人站在站台边。'}]};
        const adaptedScript=['2-1、站台 日 外','人物：'+cast,'△蒙面人抬起手。',...turns].join('\n');
        const episode={id:'two',adaptedScript,segments:[]};
        const project={episodes:[first,episode],assets:[...people,scene('platform','站台（日）')]};
        const output=await extract(project,episode,{assets:[actor('new','温岚',{voice,...spec})]});
        const named=output.assets.find(a=>a.name==='温岚');
        assert.ok(named,name);
        assert.equal(named.versions.length,0,name);
        assert.equal(output.assets[0].resolvedName,undefined,name);
    }
});
