// One offline request, one fresh workbench. Never evaluate request text as source.
import {readFileSync, realpathSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {createHash, randomUUID} from 'node:crypto';
import {registrySource} from './drama_mcp_registry.mjs';
import {jobsSource} from './drama_mcp_jobs.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const staticRoot = path.join(root, 'static');
const source = name => readFileSync(path.join(staticRoot, 'js', name), 'utf8');
const skillRoot = realpathSync(path.join(staticRoot, 'drama-skills'));
const modules = ['aifisher-core','engine-skills','engine-script','engine-bible','engine-plan',
    'engine-cast-continuity','engine-asset-prompt','engine-video-prompt']
    .map(name=>'drama-engine/'+name+'.js').concat('drama-b/bridge.js')
    .map(filename=>new vm.Script(source(filename),{filename}));

// Runs inside the production studio closure. Replace only host interactions:
// render, storage, network and model I/O. Commit in memory until the Python
// transport successfully PUTs the complete handoff with the base revision.
async function mcpRequest(request){
    const {action,args={}} = request;
    const state=request.project?.studioState ?? request.project?.state ?? request.project;
    const engine=window.DramaEngine;
    const reading=action==='get_step_context';
    config=request.routes || {};
    const noop=()=>{};
    renderProjectContext=renderPlan=refreshActions=renderSegments=chooseEpisode=message=noop;
    syncProjectBibleWorkspace=async()=>null;
    draftChanged=()=>false;
    commit=(next=project)=>{ project=next; return project; };
    const existing=Boolean(state?.id);
    if(!existing && action!=='append_episodes' && !(reading && args.step==='plan_episodes'))
        throw new Error('请先读取有效的短剧项目。');
    if(existing){
        project=state;
        if(!Array.isArray(state.episodes) || !Array.isArray(state.assets) || (args.project_id && state.id!==args.project_id))
            throw new Error('项目与请求不一致或资料不完整，请重读项目。');
    }else{
        project=create();
        project.id=args.project_id || project.id;
        project.title=String(args.project_title || args.title || '未命名短剧').trim();
        for(const k of ['kind','style','ratio','genreMode']) if(typeof args[k]==='string') project[k]=args[k];
    }
    const rev=project.rev ?? 0;
    if(!Number.isSafeInteger(rev) || rev<0) throw new Error('项目版本无效，请重读。');
    const finish=(result,write=true)=>{
        if(!write) return {ok:true,result};
        project={...project,rev:rev+1,updated:Date.now()};
        const saved=window.DramaB.bridge.exportForC({project});
        return {ok:true,result,project:{...saved,studioState:project,expectedStudioRevision:rev},
            files:engine.bible.renderBibleWorkspaceFiles(project)};
    };
    if(action==='output_status') return finish({changed:project.episodes.flatMap(e=>e.segments.filter(
        s=>s.outputs?.length && (outputChanged(s)||promptChanged(s))).map(s=>s.id))},false);
    if(action==='project') return finish({});
    if(action==='build_asset_registry') return finish(buildRegistry(project,args),false);
    if(action==='reuse_asset_image') return finish(await reuseImage(project,args));
    const epId=args.episode_id || args.episodeId;
    const idx=epId ? project.episodes.findIndex(ep=>ep.id===epId) :
        args.episode ? Number(args.episode)-1 : project.episodes.length===1 ? 0 : -1;
    const ep=project.episodes[idx];
    const segId=args.segment_id || args.segmentId || args.repair_segment_id || args.repairSegmentId;
    const seg=ep?.segments?.find(s=>s.id===segId && !s.archived && !s.deletedAt);
    const asset=project.assets.find(a=>a.id===(args.asset_id || args.assetId) && !a.archived && !a.deletedAt);
    activeEpisode=ep?.id || ''; activeSegment=seg?.id || ''; activeAsset=asset?.id || '';
    if(action.startsWith('media_')){
        const out=await mcpMedia(action,args,request);
        return finish(out.result,out.write===true);
    }
    const keys={commit_episode_script:project.kind==='小说'?'adapt':'normalize',commit_assets:'assets',
        commit_segments:'segments',commit_asset_prompt:'asset_prompt',commit_storyboard:'reboard'};
    const step=args.step || keys[action];
    const allowed={commit_episode_script:['adapt','normalize','tighten'],commit_assets:['assets','rescan','repair_segment'],
        commit_segments:['segments','bind'],commit_asset_prompt:['asset_prompt'],commit_storyboard:['camera_plan','reboard','camera_review']};
    if(!reading && action!=='append_episodes' && !allowed[action]?.includes(step))
        throw new Error('操作与文字步骤不匹配。');
    if(action!=='append_episodes' && step!=='plan_episodes' && (!ep || ep.archived || ep.deletedAt) &&
        !(step==='asset_prompt' && !epId && !args.episode)) throw new Error('请指定有效 episode_id。');
    if(['camera_plan','camera_review','reboard','repair_segment'].includes(step) && !seg)
        throw new Error('请指定本集有效 segment_id。');
    const outline=buildEpisodeOutlineSnapshot(project);
    const entry=outline[idx];
    const source=ep?.adaptedScript || ep?.script || entry?.source || '';
    const context=[...new Set([outline[0]?.context,entry?.context].filter(Boolean))].join('\n\n');
    const result=args.result;
    const stop=Object.assign(new Error('已在发送前截获任务。'),{name:'AbortError',planStopped:true});
    let captured, responseUsed=false;
    const answer=(obj)=>{
        if(!obj || typeof obj!=='object' || Array.isArray(obj)) throw new Error('需要模型返回的完整 JSON 对象。');
        if(responseUsed) throw new Error('模型结果未通过冻结校验，请保持原 ID 和字段重新提交。');
        responseUsed=true;
        return obj;
    };
    const emit=(system,user,ctx='',extra={})=>{
        captured={step,system,user,...(ctx && {context:ctx}),...extra,registry:buildRegistry(project)};
        throw stop;
    };
    llm=async(system,user,ctx='')=>reading ? emit(system,user,ctx) : answer(result);
    // The same transport feeds either the frozen rule capture or the exact
    // response JSON. An intercepted request cannot fall through to fetch.
    const run=async()=>{
        if(action==='append_episodes'){
            const list=args.episodes ?? [{title:args.title,source:args.source}];
            if(!Array.isArray(list) || !list.length) throw new Error('请提供分集原稿。');
            const added=[];
            for(const item of list){
                const raw=typeof item==='string' ? item : item?.source;
                if(typeof raw!=='string' || !raw.trim()) throw new Error('分集必须包含非空原稿 source。');
                const episode=appendProjectEpisode({source:raw,title:item?.title});
                added.push({id:episode.id,title:episode.title});
            }
            return {project_id:project.id,episodes:added};
        }
        if(step==='plan_episodes'){
            const raw=args.source || project.source;
            if(!raw?.trim()) throw new Error('请提供待分集的原稿。');
            const completed=[...(args.previous_results || [])];
            llm=async(system,user,ctx)=>completed.length ? completed.shift() : emit(system,user,ctx);
            const cuts=await episodeCuts(raw,project.title,args.source ? outline : []);
            return {step,complete:true,episodes:cuts,registry:buildRegistry(project)};
        }
        const questions=items=>[...new Set([...(project.questions || []),...(items || [])])];
        const patch=fields=>project.episodes.map((item,i)=>i===idx ? {...item,...fields} : item);
        const ctx={episode:ep,project,scriptText:source,context,llm,message,newAsset,settings:studioSettings(project)};
        if(['adapt','normalize','tighten'].includes(step)){
            const original=entry?.originalSource || ep.originalSource || entry?.source;
            if(!original?.trim()) throw new Error('本集原稿为空。');
            if(!reading && ep.segments.length) throw new Error('剧本已拆段，请在工作台核对后重拆，以免覆盖已有段落和订单。');
            const number=engine.script.resolveEpisodeNumber(project,ep);
            let edited;
            if(!reading && !Object.hasOwn(result || {},'scenes') && typeof (args.script ?? result?.script)==='string'){
                const script=(args.script ?? result.script).trim();
                edited={script,summary:result?.summary,questions:result?.questions, paced:step==='tighten'};
            }else if(step==='tighten'){
                if(!ep.adaptedScript && !ep.script) throw new Error('请先提交改编或整理后的剧本。');
                const novel=engine.script.stripDramaStudioSourceNoise(original).text.trim() || original;
                edited=await engine.script.tightenEpisodeScript({...ctx,script:source,novelText:novel,
                    previousScript:engine.script.buildCrossBatchContext(project,ep).previousScriptTail || ''});
                if(!edited.paced) throw new Error(edited.paceIssue || '未通过精修校验。');
            }else{
                edited=await engine.script.adaptEpisodeScript({...ctx,episode:{...ep,adaptedSourceHash:undefined},
                    outlineEntry:entry,kind:step==='adapt'?'小说':'剧本'});
            }
            // The studio validator examines at most 50k characters. Never
            // commit an unchecked tail on a caller-supplied script.
            if(edited.script?.length>50000) throw new Error('单集标准剧本超过 5 万字，请先分集。');
            const check=engine.script.checkDramaStudioStandardScript(edited.script);
            if(!check.ok) throw new Error('标准剧本第 '+check.issues[0].line+' 行格式错误。'+check.issues[0].reason);
            outline[idx]={...entry,originalSource:original,source:edited.script};
            const episodes=patch({pendingPlan:false,originalSource:original,adaptedScript:edited.script,
                adaptedSourceHash:edited.hash || engine.script.scriptHash(original,project.kind,number),
                adaptationDraft:undefined,initialScript:step==='tighten'?source:edited.initialScript,
                adaptedVoiceovers:edited.adaptedVoiceovers || ep.adaptedVoiceovers || [],paced:Boolean(edited.paced),
                paceStatus:edited.paceStatus,paceIssue:edited.paceIssue,droppedText:edited.droppedText || ep.droppedText || [],
                synopsis:edited.summary || ep.synopsis || '',partsTotal:1,partsDone:0,confirmed:false,assetsConfirmed:false});
            project={...project,episodes,generatedOutline:outline,questions:questions(edited.questions),
                totalParts:episodes.reduce((n,e)=>n+(e.partsTotal || 1),0),
                nextPart:episodes.reduce((n,e)=>n+(e.partsDone || 0),0)};
            return {episode_id:ep.id,script:edited.script,questions:edited.questions || []};
        }
        if(['assets','rescan','repair_segment'].includes(step)){
            if(!ep.adaptedScript && !ep.script && !ep.segments?.length)
                throw new Error('请先提交本集标准剧本。');
            const raw=result || {assets:args.assets,drop:args.drop,existingSceneBindings:args.existingSceneBindings,
                existingAssetBindings:args.existingAssetBindings,questions:args.questions};
            if(!reading){
                if(!Array.isArray(raw.assets)) throw new Error('提资结果须包含 assets 数组。');
                checkDuplicates(project,{...args,result:raw});
                llm=async()=>answer(raw);
            }
            const opts={...ctx,...studioAssetRouteOptions(),llm};
            if(step==='repair_segment'){
                const gaps=segmentRepairGaps(seg,ep);
                opts.repairSegmentId=seg.id;
                if(gaps.length) Object.assign(opts,{repairGaps:gaps,kinds:[...new Set(gaps.map(g=>g.kind))]});
            }
            const updated=await (step==='rescan' ? engine.plan.reextractEpisodeAssets(opts)
                : engine.bible.buildOrMergeProjectBible(opts));
            const previous=new Set(project.assets.map(a=>a.id));
            const added=updated.assets.filter(a=>!previous.has(a.id));
            const warnings=updated.warnings || updated.questions || [];
            project={...project,assets:updated.assets,bible:updated.bible,questions:questions(warnings),
                episodes:patch({segments:updated.segments,...(updated.division && {division:updated.division})})};
            if(step==='rescan' && !ep.division) project=reconcileEpisodeAssets(project,ep.id);
            return {episode_id:ep.id,added:added.map(a=>({id:a.id,name:a.name,kind:a.kind})),
                dropped:updated.droppedAssetIds || [],warnings,registry:buildRegistry(project)};
        }
        if(step==='asset_prompt'){
            if(!asset) throw new Error('请指定有效 asset_id。');
            if(!reading && pendingImage(asset)) throw new Error('本卡有未完成的原单，请先查回。');
            if(!reading) llm=async()=>answer(result || {prompt:args.prompt});
            // Explicit rewrite, even if a prior prompt was cached. Use the
            // workbench setter for every route-specific field.
            const revised=await ensureAssetPrompt({...asset,prompt:''},ep);
            return {asset_id:revised.id,prompt:revised.prompt,promptRule:revised.promptRule,promptStyle:revised.promptStyle};
        }
        if(step==='segments' || step==='bind'){
            if(!source || ep.pendingPlan) throw new Error('请先提交标准剧本。');
            if(!reading && ep.segments.length) throw new Error('本集已有拆段，请重读项目。原有分镜和成片均已保留。');
            const proposal=args.segments || args.proposal || result;
            const division=Array.isArray(proposal) ? {segments:proposal} : proposal;
            const binding=args.bindings || result?.bindings;
            const binds=Array.isArray(binding) ? {bindings:binding} : binding;
            // VSe creates draft IDs before the binding request. Keep their
            // identity stable across the context/commit boundary at one rev.
            let serial=0;
            const key=JSON.stringify([project.id,ep.id,rev,source]);
            const options={...ctx,uid:()=>stableId(key+':'+serial++),referenceLimit:segmentImageLimit(),
                llm:async(system,user,ctx)=>{
                    if(system===engine.skills.RUNTIME_RULES.BIND_SEGMENT_ASSETS){
                        if(reading) return emit(system,user,ctx);
                        if(!binds) throw new Error('请先按 bind 步骤为每拍提交 bindings。');
                        return answer(binds);
                    }
                    if(reading && step==='segments') return emit(system,user,ctx);
                    if(!division?.segments?.length) throw new Error('请提供拆段步骤的原始 segments 回包。');
                    return division;
                }};
            const plan=await engine.plan.planEpisodeAndAssets(options);
            if(reading) return {step,required:false,registry:buildRegistry(project)};
            const episodes=patch({division:plan.division,synopsis:plan.synopsis || ep.synopsis,
                estimatedSeconds:plan.estimatedSeconds,segments:plan.segments,partsDone:1,partsTotal:1,
                confirmed:true,assetsConfirmed:false,planSceneCheckpoint:null,planFailure:null,pendingPlan:false});
            project={...project,episodes,assets:plan.assets,questions:questions(plan.questions),
                nextPart:episodes.reduce((n,e)=>n+(e.partsDone || 0),0),
                totalParts:episodes.reduce((n,e)=>n+(e.partsTotal || 1),0),
                confirmed:episodes.every(e=>e.confirmed),planStale:false};
            return {episode_id:ep.id,estimated_seconds:plan.estimatedSeconds,questions:plan.questions,
                segments:plan.segments.map(s=>({id:s.id,title:s.title,seconds:s.seconds,assets:s.assets,
                    missingAssets:s.missingAssets || [],repair:segmentRepairGaps(s,episodes[idx])}))};
        }
        if(['camera_plan','camera_review','reboard'].includes(step)){
            if(!reading && (seg.task || seg.requestKey)) throw new Error('分镜已有任务，请先查询原单。');
            const vp=engine.videoPrompt;
            const needsPlan=vp.needsCameraPlan(seg);
            if(step==='camera_plan' && !needsPlan && reading)
                return {step,required:false,next:'reboard',registry:buildRegistry(project)};
            const applied=new Set();
            for(const row of args.appearances || []){
                const card=project.assets.find(a=>a.id===row.asset_id);
                const version=card && refVersion(seg,card);
                const ref=videoReferences(seg,false).find(r=>r.asset===card?.id && r.version===row.version_id);
                if(!ref || !version || version.id!==row.version_id || version.url!==ref.url ||
                    !row.description?.trim() || !needsAutoReferenceAppearance(card,version) || applied.has(card.id))
                    throw new Error('外观必须属于本段当前使用的图片，AI 场景图与物品不接受自动识图。');
                if(storedAppearance(version,card) && !version.visualDescriptionFallback){
                    if(storedAppearance(version,card)!==row.description.trim()) throw new Error('已有图的已核对外观不能被自动覆盖。');
                }else{
                    const checked=checkedReferenceAppearance({description:row.description,edits:[]},[],card.kind,true);
                    storeReferenceAppearance(card.id,version,checked);
                }
                applied.add(card.id);
            }
            const episode=project.episodes[idx], segment=episode.segments.find(s=>s.id===seg.id);
            const missing=uncaptionedReferenceImages(segment).filter(ref=>{
                const a=project.assets.find(c=>c.id===ref.asset);
                return !generatedCharacter(a,refVersion(segment,a));
            }).map(ref=>({asset_id:ref.asset,version_id:ref.version,name:ref.name,imageUrl:ref.url}));
            if(missing.length){
                if(!reading) throw new Error('请先核对参考图外观，按本段引用提交 appearances。');
                return {step,required_appearances:missing,registry:buildRegistry(project)};
            }
            if(step==='camera_review' && !segment.cameraReviewPending) throw new Error('本段没有等待复核的首稿。');
            if(step==='reboard' && needsPlan && !args.camera_plan)
                throw new Error('本段须先读取 camera_plan，并将分镜规划回包作为 camera_plan 传入。');
            const asBatch=(raw)=>raw?.segments ? raw : {segments:[{id:segment.id,...raw}]};
            const board=result?.segments ? result : {segments:[{id:segment.id,storyboard:args.storyboard || result?.storyboard || result}],
                characters:args.characters || result?.characters || [],questions:result?.questions || []};
            let reviewUsed=false;
            const ask=async(system,user,ctx)=>{
                if(!reading && step==='reboard' && args.camera_review && system.startsWith(engine.skills.RUNTIME_RULES.CAMERA_REVIEW)){
                    if(reviewUsed) throw new Error('导演复核未通过，请按分镜 ID 核对修订。');
                    reviewUsed=true;
                    return asBatch(args.camera_review);
                }
                if(system.startsWith(engine.skills.RUNTIME_RULES.CAMERA_PLAN) && step==='reboard') return asBatch(args.camera_plan);
                if(reading) return emit(system,user,ctx);
                if(step==='camera_review') return answer(asBatch(args.camera_review || result));
                if(step==='reboard') return answer(board);
                throw new Error('camera_plan 回包需要与 reboard 同时提交。');
            };
            const allowWithoutImages=true;
            const opts={episode,segment,segments:[segment],project,llm:ask,studioFormat:true};
            const batch=vp.createCameraBatch(opts);
            if(step==='camera_review'){
                resumeCameraReview(batch,episode,segment,ask,{},allowWithoutImages);
                await batch.flush();
            }else{
                // The third-party agent is the only vision and text provider.
                // Imported appearances above use the same validation/storage
                // functions as the UI. No vision planner or API is started.
                visionPlannerCandidates=()=>[];
                const input=await preparePromptInputs(episode,segment,vp,'',allowWithoutImages);
                const composed=await vp.composeSegmentVideoPrompt({...opts,segment:input.segment,episode:input.episode,
                    references:input.references,enforceMinCuts:true,cameraDirection:true,cameraBatch:batch});
                saveComposedPrompt(input,composed);
                savePromptQuestions(composed);
                if(composed.cameraPending && args.camera_review){
                    batch.record(segment.id,composed,cameraReviewSaver(episode.id,segment.id,allowWithoutImages,input.requestAssets));
                    await batch.flush();
                }
            }
            const latest=project.episodes[idx], current=latest.segments.find(t=>t.id===segment.id);
            if((step==='camera_review' || args.camera_review) && current.cameraReviewPending)
                throw new Error('导演复核未合入，请重读首稿。');
            if(!latest.assetsConfirmed && latest.segments.every(s=>segmentAssetsReady(latest,s)))
                updateEpisode(latest,{assetsConfirmed:true});
            const out={segment_id:current.id,prompt:current.prompt,camera_pending:Boolean(current.cameraReviewPending),
                camera_status:current.cameraReviewStatus,needs_camera_plan:needsPlan};
            // Keep the editor body intact. Export the exact UI submission
            // separately, including actual image order and route byte limits.
            if(!out.camera_pending && effectiveConfig('video') && segmentAssetsReady(latest,current)){
                autoWorking=true;
                const submitted=prepareSegmentVideo(current,false,latest);
                out.submission_prompt=submitted.prompt;
                out.submission_bytes=new TextEncoder().encode(submitted.prompt).length;
                out.references=submitted.refs.map(({asset,version})=>({asset,version}));
            }
            return out;
        }
        throw new Error('未知的短剧步骤。');
    };
    try{
        const value=await run();
        if(captured) return finish(captured,false);
        if(reading) return finish(value,false);
        return finish(value);
    }catch(error){
        if(error===stop && captured) return finish(captured,false);
        throw error;
    }
}

const startup=/\binit\(\);\s*\}\)\(\);\s*$/u;
const studio=source('drama-studio.js');
if(!startup.test(studio)) throw new Error('工作台初始化入口已变化，请核对离线桥接。');
// Include the same metadata suffix as the UI for fight-mode segmentation.
const settingsLine=studio.match(/^\s*const settings = .*input\.kind.*input\.style.*input\.ratio;\s*$/mu)?.[0];
if(!settingsLine) throw new Error('工作台分集设置入口已变化，请核对离线桥接。');
const entry=new vm.Script(studio.replace(startup,()=>[
    'function studioSettings(input){'+settingsLine+' return settings;}',
    registrySource, jobsSource, mcpRequest.toString(), 'return mcpRequest;})();',
].join('\n')),{filename:'drama-studio.js'});

export async function runBridge(request){
    const loaded=new Set();
    const context=vm.createContext({
        window:{},location:{hash:''},crypto:{randomUUID},TextEncoder,structuredClone,
        stableId:key=>createHash('sha256').update(key).digest('hex').slice(0,32),
        document:{getElementById:()=>({value:''})},
        fetch:async()=>{throw new Error('无头桥接禁止联网。');},
    },{codeGeneration:{strings:false,wasm:false}});
    for(const module of modules) module.runInContext(context);
    context.window.DramaEngine.skillLoader=async name=>{
        const f=realpathSync(path.resolve(skillRoot,name));
        if(!f.startsWith(skillRoot+path.sep) || path.basename(f)==='README.md' || !/\.(?:md|json|txt)$/u.test(name))
            throw new Error('模板路径不合法。');
        loaded.add(name);
        return readFileSync(f,'utf8');
    };
    const main=entry.runInContext(context);
    context.serial=JSON.stringify(request);
    const response=await main(vm.runInContext('JSON.parse(serial)',context));
    if(request.action==='get_step_context') response.result.loaded=[...loaded];
    return JSON.parse(JSON.stringify(response));
}

if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
    try{
        const value=await runBridge(JSON.parse(readFileSync(0,'utf8')));
        process.stdout.write(JSON.stringify(value)+'\n');
    }catch(error){
        const reason=error instanceof SyntaxError ? '输入必须是 JSON 对象。' : String(error.message || '画布引擎处理失败。');
        process.stdout.write(JSON.stringify({ok:false,error:reason.slice(0,2000),code:error.code || 422})+'\n');
    }
}
