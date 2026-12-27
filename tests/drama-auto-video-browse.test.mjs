import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const studio = readFileSync(new URL('../static/js/drama-studio.js', import.meta.url),'utf8');

function harness(){
    const fields = new Map();
    function node(){
        const listeners = {};
        return {
            value:'', textContent:'', options:[], children:[], dataset:{}, disabled:false, hidden:false,
            style:{setProperty(){}},classList:{toggle(){},add(){},remove(){}},
            setAttribute(key,value){this[key]=value;},getAttribute(key){return this[key];},
            hasAttribute(key){return key in this;},removeAttribute(key){delete this[key];},
            querySelectorAll(){return [];},querySelector(){return null;},
            addEventListener(type,fn){(listeners[type]??=[]).push(fn);},
            send(type){assert.ok(listeners[type],type);for(const fn of listeners[type]) fn({target:this});},
            append(...items){this.children.push(...items);},replaceChildren(...items){this.children=items;},
            pause(){this.paused=true;},load(){},focus(){},close(){this.open=false;},
        };
    }
    function field(id){ if(!fields.has(id)) fields.set(id,node()); return fields.get(id); }
    const episodes = ['A','B'].map(id=>({id,title:id,confirmed:true,assetsConfirmed:true,
        segments:['1','2'].map(n=>({id:id+n,title:id+n,source:'正文',seconds:8,assets:[],versions:{},
            prompt:'已保存',adopted:id+n,outputs:[{id:id+n,url:'/output/'+id+n+'.mp4',refs:[]}]}))}));
    const initial={id:'proj',rev:1,episodes,assets:[],source:'正文',kind:'剧本',ratio:'9:16',style:'真人写实',
        autoProduction:{episodeIds:['B'],status:'running',phase:'video',currentEpisodeId:'B',currentSegmentId:'B2'}};
    const api = runInNewContext(studio.replace(/\binit\(\);\s*\}\)\(\);\s*$/u,`
        project=initial; stage='segments'; activeEpisode='B'; activeSegment='B2';
        busy=autoWorking=true;
        wire();
        publishProduction=async()=>{};
        readProject=()=>project;
        renderProjectContext=renderProjects=()=>{};
        return {
          state:()=>({project,activeEpisode,activeSegment,autoUserBrowsing,segmentView}),
          resolvedPromptFailure,
          refresh:(working,lock=true)=>{autoWorking=working;busy=lock;refreshActions();},
          fill:()=>updateVideoSegment({projectId:'proj',episodeId:'B',segmentId:'B2',taskId:'',requestKey:''},
              {outputs:[{id:'new',url:'/output/new.mp4',refs:[]}],adopted:'new'}),
          rerender:renderSegments
        };
    })();`),{
        document:{getElementById:field,querySelectorAll:()=>[],createElement:node,body:node(),addEventListener(){}},
        location:{hash:'',hostname:'localhost'},window:{addEventListener(){}},
        localStorage:{getItem:()=>null,setItem(){}},initial,Option:function(text,value){return {text,value};},
        URL,URLSearchParams,AbortController,setTimeout:()=>0,clearTimeout(){},
    });
    return {api,field};
}

test('全自动允许分集与视图浏览，保留编辑、采用和提交锁，其他忙碌操作仍锁定选集',()=>{
    const {api,field}=harness();
    for(const working of [false,true]){
        api.refresh(working);
        for(const key of ['episode','stripView','wallView','assetScope']) assert.equal(field(key).disabled,!working,key);
        for(const key of ['movieVersions','generateVideo','batchVideo','editPrompt','deleteSegment','generateImage','planner']) assert.equal(field(key).disabled,true,key);
    }
    api.refresh(false,false);
    assert.equal(field('movieVersions').disabled,false);
    assert.equal(field('episode').disabled,false);
});

test('用真实 change、下一段和播放器事件回看 A 集，B 集回填不换播放器、不改范围',()=>{
    const {api,field}=harness();
    api.refresh(true);
    field('episode').value='A';
    field('episode').send('change');
    assert.equal(api.state().autoUserBrowsing,true);
    assert.equal(field('movie').src,'/output/A1.mp4');
    field('nextSegment').send('click');
    assert.equal(field('movie').src,'/output/A2.mp4');
    field('movie').send('play');
    field('movie').currentTime=4;
    api.fill();
    api.rerender();
    const {project,activeEpisode,activeSegment}=api.state();
    assert.equal(activeEpisode,'A');
    assert.equal(activeSegment,'A2');
    assert.equal(field('movie').currentTime,4);
    assert.equal(field('movie').src,'/output/A2.mp4');
    assert.equal(project.episodes[0].segments[1].adopted,'A2');
    assert.equal(project.episodes[1].segments[1].adopted,'new');
    assert.deepEqual(project.autoProduction.episodeIds,['B']);
    assert.equal(project.autoProduction.currentSegmentId,'B2');
    field('wallView').send('click');
    assert.equal(api.state().segmentView,'wall');
    field('stripView').send('click');
    assert.equal(api.state().segmentView,'strip');
});

test('直接播放当前段即进入自主浏览，未切集也不应抢走焦点',()=>{
    const {api,field}=harness();
    assert.equal(api.state().autoUserBrowsing,false);
    field('movie').send('play');
    assert.equal(api.state().autoUserBrowsing,true);
});

test('仅移除已核对段的旧提示词错误，不合并其他集、未审首稿和视频错误',()=>{
    const {api}=harness();
    const item={phase:'prompt',currentEpisodeId:'B',currentSegmentId:'B2'};
    const seg=api.state().project.episodes[1].segments[1];
    seg.outputs=[];
    assert.equal(api.resolvedPromptFailure(item),true);
    assert.equal(api.resolvedPromptFailure({...item,phase:'video'}),false);
    assert.equal(api.resolvedPromptFailure({...item,currentEpisodeId:'A'}),false);
    seg.cameraReviewPending={};
    assert.equal(api.resolvedPromptFailure(item),false);
    seg.cameraReviewPending=undefined;
    seg.prompt='';
    assert.equal(api.resolvedPromptFailure(item),false);
});
