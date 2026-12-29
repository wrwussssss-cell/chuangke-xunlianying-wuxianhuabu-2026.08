import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {projection} from './helpers/exit-plan.mjs';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../static/'+file,import.meta.url),'utf8');
const window = {};
for (const file of ['aifisher-core','engine-skills','engine-script']) {
    runInNewContext(read('js/drama-engine/'+file+'.js'),{window});
}
const engine = window.DramaEngine;
engine.skillLoader = file => read('drama-skills/'+file);

// Parser simulations using the worked example in the 3.0.9 Skill, not live model replies.
const skill = read('drama-skills/script-normalize/SKILL.md').replaceAll('\r','');
const [original,expected] = Array.from(skill.matchAll(/^```\n([\s\S]*?)\n```$/gm),m=>m[1]);
const episode = {title:'第 3 集',originalSource:original.replaceAll('\n','\r\n\r\n')};
const normalize = llm => engine.script.adaptEpisodeScript({kind:'剧本',episode,llm});
function example() {
    const [,,first,cue,question,thought,flashback,action,answer] = expected.split(/\n+/);
    const scenes = [{place:'面包店',time:'夜',side:'内景',cast:['苏禾','陈屿'],lines:[
        {type:'action',text:first.slice(1)},
        {type:'action',text:cue.slice(1)},
        {type:'dialogue',speaker:'陈屿',text:question.split('：')[1],source:4},
        {type:'inner',speaker:'苏禾',text:thought.split('：')[1],source:{line:5}},
        {type:'action',text:flashback.slice(1)},
        {type:'action',text:action.slice(1)},
        {type:'dialogue',speaker:'苏禾',text:answer.split('：')[1],source:8},
    ]}];
    return {scenes,removed:[
        {text:original.split('\n')[0],reason:'标题'},
        {text:'00:00–00:25',reason:'时间码'},
        {text:'人物字幕——**陈屿，前男友**。',reason:'字幕'},
    ],questions:[]};
}

test('3.0.9 整理按非空行编号，结构化场次还原 Skill 第七节的内心声和闪切',async()=>{
    const result = await normalize(async (system,user)=>{
        const {episode} = JSON.parse(user.slice(user.indexOf('{')));
        assert.deepEqual(episode.lines,original.split('\n').map((text,i)=>(i+1)+'｜'+text));
        assert.equal(episode.text,undefined);
        return example();
    });
    assert.equal(result.script,expected);
    const ref=projection(readFileSync(process.env.AIFISHER_309_SERVER ||
        'F:/AIFISHER最新安装包/AIFISHER/versions/3.0.9/app/server/index.js','utf8'));
    const raw=example();
    const reference=ref.KU({source:episode.originalSource,scenes:ref.oj(raw.scenes),removed:raw.removed,
        episodeNumber:3,verbatim:true});
    const {script,droppedText,questions}=result;
    assert.deepEqual(structuredClone({script,droppedText,questions}),structuredClone(reference));
    assert.equal(result.droppedText.length,3);
    assert.equal(result.questions.length,0);
});

test('3.0.9 引用错行、漏标行号或更换明确说话人时不采纳，空 scenes 不回退到 script',async()=>{
    for (const [change,reason] of [[{source:5},/source/],[{source:undefined},/source/],[{speaker:'苏禾'},/原说话人/]]) {
        const raw = example();
        Object.assign(raw.scenes[0].lines[2],change);
        await assert.rejects(normalize(async()=>raw),reason);
    }
    const uncited = example();
    for (const line of uncited.scenes[0].lines) delete line.source;
    await assert.rejects(normalize(async()=>uncited), /source/);
    await assert.rejects(normalize(async()=>({scenes:[],script:expected})),/scenes 要是至少有一场/);
});

test('3.0.9 小说改编与精修均解析 scenes，精修接收本集初稿',async()=>{
    const {scenes} = example();
    for (const line of scenes[0].lines) delete line.source;
    const inputs = [];
    const result = await engine.script.adaptEpisodeScript({
        kind:'小说',episode:{title:'第 3 集',originalSource:original.split('\n').slice(2).join('\n')},enableTighten:true,
        llm:async (system,user)=>{
            inputs.push(JSON.parse(user.slice(user.indexOf('{'))).episode);
            return inputs.length === 1 ? {scenes,removed:[],questions:[]} : {scenes,questions:[]};
        },
    });
    assert.equal(inputs.length,2);
    assert.equal(inputs[1].script,expected);
    assert.equal(result.script,expected);
    assert.equal(result.paced,true);
});
