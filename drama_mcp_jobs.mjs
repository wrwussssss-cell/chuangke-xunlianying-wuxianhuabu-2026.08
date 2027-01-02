// The bridge executes this function in the studio scope. Only Python owns the
// session cookie and sends HTTP. No stubbed response can enter the saved state.
async function mcpMedia(action,args) {
    const image = args.kind === 'image';
    const episode = project.episodes.find(ep=>mcpLive(ep) && ep.id===args.episode_id);
    const target = (image ? project.assets : episode?.segments)?.find(t=>mcpLive(t) && t.id===args.target_id);
    if(!target) throw new Error('目标已移除，请重新读取项目。');
    const changed = result=>({write:true,result});
    const skip = reason=>({write:false,result:{skip:reason}});
    const block = reason=>({write:false,result:{blocked:reason}});
    const current = image ? target.imageTask : target.task;
    const pendingKey = image ? target.imageRequest?.key || current?.requestKey : target.requestKey;
    if(action==='media_prepare'){
        // Hold the same locks as the UI, even on a caller-requested regeneration.
        const force = args.force_regenerate===true;
        if(current || pendingKey || (image && pendingImage(target))) return skip('in_flight');
        if(image){
            if(target.referenceMode==='text' || isDisembodiedVoiceAsset(target) ||
                phoneOnlyInEpisode(target,episode)) return skip('text');
            if(!force && (target.adopted || target.versions?.some(v=>localMedia(v.url) && !v.deletedAt && !v.removed)))
                return skip('already_has_image');
            if(!force){
                const same = project.assets.find(a=>a.id!==target.id && mcpLive(a) &&
                    (activeVersion(a) || pendingImage(a)) && mcpCollision(target,a));
                if(same) return block('已有同名或相近资产 '+same.id+'，请先核对图片总表并复用已有图片，独立造型须显式确认。');
            }
            if(assetPromptNeedsRewrite(target)) return block('请按当前画风和线路提交资产生图提示词。');
        } else if(!force && (target.adopted || target.outputs?.some(o=>localMedia(o.url)))) {
            return skip('already_has_video');
        }
        if(!episode || !scriptApproved(episode)) return block('请先确认本集剧本。');
        activeEpisode = episode.id;
        const mapping = image ? resolveImageMappingForAsset(target) : effectiveConfig('video');
        if(!mapping) return block('请在画布中保存生成线路。');
        if(mapping.providerKind==='gpt-image'){
            if(!args.provider) return {write:false,result:{provider_id:mapping.providerId}};
            providerList = [args.provider];
        }
        if(mapping.providerKind==='comfyui' && mapping.bind?.fps && !args.fps)
            return {write:false,result:{workflow:mapping.name,fps_field:mapping.bind.fps}};
        // Run the *actual* studio preparation paths until the POST boundary.
        // No model calls, image prompts, job receipts or camera output are fabricated.
        const stop = new Error('MCP request prepared');
        let captured;
        api = async(path,options)=>{
            if(args.fps && path===workflowPath(mapping.name))
                return {config:{fields:[{id:mapping.bind.fps,default:args.fps}]}};
            if(!['/api/canvas-image-tasks','/api/drama/generation-jobs'].includes(path) || options?.method!=='POST')
                throw new Error('本步骤只允许画布派单。');
            captured={endpoint:path,body:JSON.parse(options.body)};
            throw stop;
        };
        // The real project ID & production revision are supplied only after
        // the guarded PUT. A reservation lacking its revision is never sent.
        publishProduction = async()=>({});
        setAssetImageState = message = ()=>{};
        comfyConnectionState = {connected:true};
        stage='script';
        autoWorking=false;
        try {
            if(image){
                await generateAssetReference(target,episode);
            } else {
                // Same per-segment readiness checks as the automatic queue.
                autoWorking=true;
                const {prompt,refs,snapshot}=prepareSegmentVideo(target,false,episode);
                autoWorking=false;
                const key=uid();
                const telaBatch=isTelaVideoRoute(mapping)
                    ? {id:args.batch_id,activity:autoActivity,projectId:project.id,episodeId:episode.id} : null;
                Object.assign(target,{requestKey:key,requestRefs:refs,requestSnapshot:snapshot,lastError:''});
                target.requestSnapshot.mcpPreviousAdopted=target.adopted || '';
                if(telaBatch) target.requestSnapshot.mcpTelaBatch=telaBatch.id;
                await submit('video',prompt,{seconds:snapshot.seconds,ratio:snapshot.ratio,refs,
                    episodeId:episode.id,idempotencyKey:key,snapshot,mapping,projectSnapshot:project,telaBatch,
                    target:{kind:'segment',targetId:target.id,label:target.title}});
            }
        } catch(err){
            if(err!==stop) return block(err.message || '画布未通过派单校验。');
        }
        if(!captured) return block('画布未生成可提交的媒体请求。');
        if(image){
            const asset=project.assets.find(a=>a.id===target.id);
            const request=asset.imageRequest;
            if(!request?.key) throw new Error('未能预存生图请求。');
            asset.imageError='';
            if(captured.endpoint==='/api/canvas-image-tasks'){
                const b=captured.body;
                b.idempotency_key=request.key;
                request.gptRoute={providerId:b.provider_id,modelId:b.model,size:b.size,quality:b.quality,
                    ...(b.codex_only?{codexOnly:true}:{})};
            }
        }
        return changed(captured);
    }
    if((pendingKey || '')!==(args.key || '')) throw new Error('请求已变化，请重读项目再按原单查询。');
    const job=args.job;
    if(action==='media_accept'){
        if(!pendingKey || current || !job.jobId) throw new Error('请先核对原任务号。');
        if(image){
            const req=target.imageRequest;
            const task=req.mapping.providerKind==='gpt-image'
                ? {id:job.jobId,node:'gpt-image',route:req.gptRoute || req.mapping}
                : {id:job.jobId,unified:true,seed:job.params?.seed ?? req.seed};
            target.imageTask={...task,requestKey:req.key,style:req.style,
                ...(req.archive ? {archive:req.archive} : {}),
                ...(target.storyEvidence ? {evidenceKey:evidenceKey(target)} : {}),
                identityChecked:target.kind==='character',identityIssue:''};
            target.imageRequest=null;
        } else {
            target.task=videoTaskFromJob(job,target.requestSnapshot);
        }
        return changed({job_id:job.jobId});
    }
    if(action!=='media_finish') throw new Error('未知的媒体动作。');
    if(!current || !current.id || current.id!==job.jobId || !localMedia(args.url))
        throw new Error('未找到对应原任务或有效本地结果。');
    if(image){
        stage='script';
        const id=addVersion(args.url,target,'generated',args.cli_record);
        const a=project.assets.find(item=>item.id===target.id);
        a.imageTask=null;
        a.imageRequest=null;
        a.imageError='';
        a.lastImageJob={id:job.jobId,key:args.key,versionId:id,status:'succeeded'};
        return changed({version_id:id,adopted:a.adopted===id});
    }
    const snapshot=current.snapshot || target.requestSnapshot;
    const outputs=target.outputs || [];
    let item=outputs.find(o=>o.jobId===job.jobId || o.url===args.url);
    if(!item){
        item={id:uid(),url:args.url,jobId:current.id,externalJobId:job.externalJobId || current.externalJobId,
            prompt:current.prompt,refs:current.refs,seed:current.seed,elapsedMs:args.elapsed_ms,
            finishedAt:Date.now(),routeLabel:videoRouteTag(snapshot),snapshot};
        target.outputs=[...outputs,item];
    }
    // A later browser choice wins. Keep the returned video as a candidate.
    const changedChoice = snapshot && 'mcpPreviousAdopted' in snapshot &&
        snapshot.mcpPreviousAdopted!==(target.adopted || '');
    Object.assign(target,clearedVideoRequest,{lastError:'',adopted:changedChoice ? target.adopted : item.id});
    return changed({version_id:item.id,adopted:target.adopted===item.id});
}

export const jobsSource = mcpMedia.toString();
