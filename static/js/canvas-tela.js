// Shared local video provider for both canvas editors. Keep cloud settings separate.
window.CanvasTela = (() => {
    const text = 'tela-fl2va-turbo8', reference = 'tela-ref2va-int8';
    const provider = {id:'tela', name:'本机 Tela', enabled:true, video_models:[text, reference]};
    const labels = {[text]:'FL2VA · 文生视频', [reference]:'Ref2VA · 参考图生视频'};
    const hints = {
        [text]:'只需提示词。需要参考图时请选择 Ref2VA。',
        [reference]:'连接 1–8 张本地图片，按输入顺序对应 Picture 1、Picture 2…'
    };
    const dimensions = {
        '16:9':['832x480','1216x672','1344x768'],
        '9:16':['480x832','672x1216','768x1344'],
        '1:1':['640x640','896x896'],
        '4:3':['768x576','1024x768'],
        '3:4':['576x768','768x1024']
    };
    const ratios = Object.keys(dimensions);
    const duration = value => Math.min(15, Math.max(1, Math.round(Number(value) || 5)));
    function sizes(ratio){
        return (dimensions[ratio] || dimensions['16:9']).map((size,i) =>
            [['standard','hd','custom'][i], size.replace('x','×')]);
    }
    function normalize(target, aspectKey, durationKey){
        if(!ratios.includes(target[aspectKey])) target[aspectKey] = '16:9';
        target[durationKey] = duration(target[durationKey]);
        if(!sizes(target[aspectKey]).some(([tier]) => tier === target.telaTier)) target.telaTier = 'standard';
        if(target.telaAudio == null) target.telaAudio = true;
    }
    function request({prompt, model, seconds, ratio, tier, audio, images=[], hasOtherMedia=false}){
        if(!prompt?.trim()) throw new Error('请输入 Tela 视频提示词。');
        if(!provider.video_models.includes(model)) throw new Error('请选择 Tela 视频模式。');
        if(hasOtherMedia) throw new Error('Tela 只接受提示词和本地参考图片，请移除视频或音频输入。');
        if(model === text && images.length) throw new Error('FL2VA 是文生视频，请移除图片或选择 Ref2VA。');
        if(model === reference && (!images.length || images.length > 8)) throw new Error(hints[reference]);
        const refs = images.map((item,i) => {
            const url = item.url || '';
            if(!/^\/(?:assets|output|api\/storage-files)\//.test(url))
                throw new Error('请先把第 ' + (i+1) + ' 张参考图导入画布，Tela 需要本地图片。');
            return {url, name:item.name || 'Picture ' + (i+1)};
        });
        const options = {ratio, seconds, telaTier:tier, telaAudio:audio};
        normalize(options,'ratio','seconds');
        const size = {size_tier:options.telaTier, audio:options.telaAudio ? 'generate' : 'none'};
        if(size.size_tier === 'custom') size.custom_size = dimensions[options.ratio][2];
        return {provider_id:'tela', async_task:true, model, prompt, images:refs,
            duration:options.seconds, aspect_ratio:options.ratio, generate_audio:options.telaAudio,
            tela_options:size};
    }
    async function json(response){
        const data = await response.json().catch(() => null);
        if(!response.ok || !data) throw new Error(data?.detail || data?.error || ('Tela 请求失败 HTTP ' + response.status));
        return data;
    }
    function showProgress(job, url){
        let group = document.getElementById('canvasTelaJobs');
        if(!group){
            group = document.createElement('div');
            group.id = 'canvasTelaJobs';
            group.style.cssText = 'position:fixed;right:16px;top:72px;z-index:9999;display:grid;gap:6px;max-height:45vh;overflow:auto;max-width:calc(100vw - 32px)';
            document.body.append(group);
        }
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;gap:12px;align-items:center;padding:10px 14px;background:#172033;color:white;border-radius:12px;font:13px/1.5 system-ui;box-shadow:0 4px 18px #0002';
        const label = document.createElement('span'), cancel = document.createElement('button');
        label.setAttribute('role','status');
        cancel.type = 'button';
        cancel.textContent = '取消';
        cancel.style.cssText = 'border:0;background:transparent;color:#ffb5a6;cursor:pointer;white-space:nowrap';
        cancel.onclick = async () => {
            cancel.disabled = true;
            cancel.textContent = '取消中…';
            try { await json(await fetch(url + '/cancel', {method:'POST'})); }
            catch(err){ cancel.disabled = false; cancel.textContent = '重试取消'; cancel.title = err.message; }
        };
        const preview = document.createElement('video');
        preview.muted = preview.autoplay = preview.loop = preview.playsInline = true;
        preview.hidden = true;
        preview.style.cssText = 'max-width:160px;max-height:180px;border-radius:7px;background:#090e15';
        preview.title = 'Tela 采样预览 · 非成片';
        preview.onloadeddata = ()=>{ preview.hidden = false; };
        preview.onerror = ()=>{ preview.hidden = true; };
        let revision = '';
        row.append(preview,label,cancel);
        group.append(row);
        return {
            update(data){
                const next = data.progress?.telaPreview;
                if(next && /^\d{1,24}$/.test(next) && revision !== next){
                    revision = next;
                    preview.src = url + '/preview?v=' + next;
                }
                label.textContent = 'Tela · ' + job.width + '×' + job.height + ' · ' + (data.progress?.label || data.status) + ' · ' + Math.floor(data.elapsed_sec || 0) + 's';
            },
            remove(){ row.remove(); if(!group.children.length) group.remove(); }
        };
    }
    async function run(payload, poll=fetch){
        // Submit once. A broken status request must never enqueue another render.
        let job = await json(await fetch('/api/canvas-video', {
            method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload)
        }));
        if(!job.task_id) throw new Error('Tela 未返回任务编号。');
        const url = '/api/canvas-video/tela/' + encodeURIComponent(job.task_id);
        const progress = showProgress(job, url);
        let retries = 0;
        try {
            while(job.status === 'queued' || job.status === 'running'){
                progress.update(job);
                await new Promise(resolve => setTimeout(resolve, 2000));
                try {
                    job = await json(await poll(url, {cache:'no-store'}));
                    retries = 0;
                } catch(err){
                    if(err.isCascadeAbort || err.name === 'AbortError'){
                        await fetch(url + '/cancel', {method:'POST'}).catch(() => {});
                        throw err;
                    }
                    if(++retries > 3) throw new Error(err.message + '，请检查任务 ' + job.task_id + '，避免重复提交。');
                }
            }
            if(job.status !== 'succeeded' || !job.result?.videos?.length)
                throw new Error(job.error || (job.status === 'cancelled' ? 'Tela 任务已取消。' : 'Tela 没有返回视频。'));
            return {...job.result, provider_id:'tela', task_id:job.task_id};
        } finally { progress.remove(); }
    }
    return {provider, labels, hints, ratios, sizes, duration, normalize, request, run};
})();
