(() => {
    const i18n = window.StudioI18n;
    const phrases = {
        projects: ['项目', 'Projects'],
        newProject: ['新建项目', 'New project'],
        rename: ['重命名', 'Rename'],
        deleteProject: ['删除项目', 'Delete project'],
        upload: ['导入视频', 'Import videos'],
        search: ['搜索视频名称或提示词', 'Search video names or prompts'],
        download: ['下载原视频', 'Download original'],
        playbackNote: ['浏览器无法预览这个视频，可以下载原文件播放。', 'Download the original if your browser cannot play this format.'],
        videoName: ['视频名称', 'Video title'],
        project: ['所属项目', 'Project'],
        prompt: ['提示词', 'Prompt'],
        promptHint: ['粘贴生成这个视频时用的提示词', 'Paste the prompt used for this video'],
        save: ['保存', 'Save'],
        copy: ['复制提示词', 'Copy prompt'],
        useDraft: ['带入旧草稿', 'Use previous draft'],
        deleteVideo: ['删除视频', 'Delete video'],
        projectName: ['项目名称', 'Project name'],
        all: ['全部视频', 'All videos'],
        uncategorized: ['未归档', 'Unfiled'],
        count: ['{n} 个视频', '{n} videos'],
        loading: ['正在读取视频库…', 'Loading the video library…'],
        activate: ['请重启本地服务，再刷新此页面以加载视频归档。', 'Restart the local service, then refresh this page to load the video library.'],
        empty: ['这里还没有视频，点击「导入视频」开始归档。', 'Import videos to start this collection.'],
        noResults: ['没有找到匹配的视频。', 'No matching videos.'],
        requestFailed: ['操作失败，请重试。', 'The request failed. Try again.'],
        importProgress: ['正在导入 {index}/{total} · {name}', 'Importing {index}/{total} · {name}'],
        importDone: ['已导入 {n} 个视频', '{n} videos imported'],
        importFailed: ['{name} 导入失败', 'Could not import {name}'],
        invalidFile: ['请选择不超过 2 GB 的非空视频。', 'Choose a nonempty video of up to 2 GB.'],
        saved: ['视频信息已保存', 'Video details saved'],
        projectSaved: ['项目已保存', 'Project saved'],
        videoDeleted: ['视频已删除', 'Video deleted'],
        projectDeleted: ['项目已删除', 'Project deleted'],
        discard: ['放弃尚未保存的修改？', 'Discard unsaved changes?'],
        confirmDelete: ['删除「{name}」及其视频文件？', 'Delete “{name}” and its original video?'],
        confirmDeleteProject: ['删除项目「{name}」？', 'Delete the project “{name}”?'],
        copied: ['已复制提示词', 'Prompt copied'],
        manualCopy: ['已选中提示词，可以按 Ctrl+C 或 ⌘C 复制。', 'The prompt is selected. Press Ctrl+C or ⌘C to copy.'],
    };
    i18n.register(Object.fromEntries(Object.entries(phrases).map(([key, [zh, en]]) => ['videoLib.' + key, {zh, en}])));
    const t = (key, values = {}) => i18n.t('videoLib.' + key).replace(/\{(\w+)\}/g, (_, name) => values[name] ?? '');
    const get = id => document.getElementById(id);
    const api = '/api/video-library';
    const draftKey = 'studio_video_prompt_draft';
    const search = get('searchVideos');
    const grid = get('videoGrid');
    const upload = get('uploadVideos');
    const filePicker = get('videoFiles');
    const progress = get('uploadProgress');
    const status = get('operationStatus');
    const detail = get('videoDetail');
    const player = get('player');
    const title = get('videoName');
    const prompt = get('promptText');
    const destination = get('videoProject');
    const dialog = get('projectDialog');
    const projectName = get('projectName');
    let library = {projects:[], videos:[]};
    let projectFilter = null;
    let selectedVideo = null;
    let projectBeingEdited = null;
    let ready = false;
    let busy = false;
    let carriedDraft = '';

    const entryUrl = id => api + '/videos/' + encodeURIComponent(id);
    const projectUrl = id => api + '/projects' + (id ? '/' + encodeURIComponent(id) : '');
    const projectLabel = id => id ? library.projects.find(project => project.id === id)?.name : t('uncategorized');

    function setStatus(message = ''){
        status.textContent = message;
        status.hidden = !message;
    }

    async function json(url, method = 'GET', body){
        const options = {method};
        if(body){
            options.headers = {'Content-Type':'application/json'};
            options.body = JSON.stringify(body);
        }
        const response = await fetch(url, options);
        const data = await response.json().catch(() => ({}));
        if(!response.ok){
            const message = typeof data.detail === 'string' ? data.detail : t('requestFailed');
            const error = new Error(message);
            error.status = response.status;
            throw error;
        }
        return data;
    }

    function hasChanges(){
        return selectedVideo && (title.value !== selectedVideo.title ||
            prompt.value !== selectedVideo.prompt || destination.value !== selectedVideo.project_id);
    }

    function canNavigate(){
        return !busy && (!hasChanges() || window.confirm(t('discard')));
    }

    function readPreviousDraft(){
        try { return localStorage.getItem(draftKey) || ''; } catch { return ''; }
    }

    function refreshCopy(){
        get('copyPrompt').disabled = !prompt.value.trim();
    }

    function renderProjectOptions(selected){
        const options = [['', t('uncategorized')], ...library.projects.map(project => [project.id, project.name])];
        destination.replaceChildren(...options.map(([value, label]) => new Option(label, value)));
        destination.value = selected;
    }

    function projectButton(id, name, count){
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'project';
        button.setAttribute('aria-pressed', String(projectFilter === id));
        const label = document.createElement('span');
        label.className = 'project-name';
        label.textContent = name;
        const number = document.createElement('span');
        number.className = 'count';
        number.textContent = count;
        button.append(label, number);
        button.addEventListener('click', () => {
            if(projectFilter === id || !canNavigate()) return;
            projectFilter = id;
            search.value = '';
            showEntry(null);
            renderProjects();
            renderVideos();
        });
        return button;
    }

    function renderProjects(){
        const counts = new Map();
        for(const video of library.videos){
            counts.set(video.project_id, (counts.get(video.project_id) || 0) + 1);
        }
        const buttons = [
            projectButton(null, t('all'), library.videos.length),
            projectButton('', t('uncategorized'), counts.get('') || 0),
            ...library.projects.map(project => projectButton(project.id, project.name, counts.get(project.id) || 0)),
        ];
        get('projectList').replaceChildren(...buttons);
        get('projectActions').hidden = !projectFilter;
        if(selectedVideo) renderProjectOptions(destination.value);
    }

    function videoCard(video){
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'video-card';
        card.setAttribute('aria-pressed', String(selectedVideo?.id === video.id));
        card.addEventListener('click', () => {
            if(selectedVideo?.id !== video.id && canNavigate()) showEntry(video);
        });
        const cover = document.createElement('span');
        cover.className = 'preview';
        cover.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m10 9 5 3-5 3z"/></svg>';
        const image = document.createElement('img');
        image.alt = '';
        image.loading = 'lazy';
        image.decoding = 'async';
        image.addEventListener('load', () => image.classList.add('ready'));
        image.addEventListener('error', () => image.remove());
        image.src = entryUrl(video.id) + '/thumbnail';
        cover.append(image);
        const info = document.createElement('span');
        info.className = 'video-info';
        const name = document.createElement('strong');
        name.className = 'video-title';
        name.textContent = video.title;
        name.title = video.title;
        const meta = document.createElement('span');
        meta.className = 'muted';
        const date = new Intl.DateTimeFormat(i18n.lang() === 'en' ? 'en' : 'zh-CN').format(video.created_at);
        meta.textContent = [projectLabel(video.project_id), date].filter(Boolean).join(' · ');
        info.append(name, meta);
        card.append(cover, info);
        return card;
    }

    function renderVideos(){
        const term = search.value.trim().toLowerCase();
        const videos = library.videos.filter(video => (projectFilter === null || video.project_id === projectFilter) &&
            (!term || [video.title, video.filename, video.prompt].some(value => value.toLowerCase().includes(term))));
        get('filterTitle').textContent = projectFilter === null ? t('all') : projectLabel(projectFilter);
        get('filteredCount').textContent = t('count', {n:videos.length});
        const empty = get('emptyVideos');
        empty.hidden = Boolean(videos.length);
        empty.textContent = t(term ? 'noResults' : 'empty');
        grid.replaceChildren(...videos.map(videoCard));
    }

    function showEntry(video){
        const sameVideo = selectedVideo?.id === video?.id;
        selectedVideo = video;
        carriedDraft = '';
        detail.hidden = !video;
        if(video){
            get('detailTitle').textContent = video.title;
            get('originalFilename').textContent = video.filename;
            get('downloadVideo').href = entryUrl(video.id) + '/file?download=true';
            title.value = video.title;
            prompt.value = video.prompt;
            renderProjectOptions(video.project_id);
            get('useDraft').hidden = !readPreviousDraft();
            if(!sameVideo){
                get('playbackNote').hidden = true;
                player.src = entryUrl(video.id) + '/file';
            }
            refreshCopy();
        } else if(player.hasAttribute('src')){
            player.removeAttribute('src');
            player.load();
        }
        renderVideos();
    }

    function setBusy(value){
        busy = value;
        upload.disabled = value || !ready;
        get('newProject').disabled = value || !ready;
        get('saveVideo').disabled = value;
        get('saveProject').disabled = value;
        title.readOnly = value;
        prompt.readOnly = value;
        destination.disabled = value;
    }

    async function run(action, showError = message => setStatus(message)){
        if(busy) return;
        setBusy(true);
        try { await action(); }
        catch(error){ showError(error.message || t('requestFailed')); }
        finally { setBusy(false); }
    }

    function sendVideo(file, projectId){
        if(!file.size || file.size > 2 * 1024 * 1024 * 1024) return Promise.reject(new Error(t('invalidFile')));
        return new Promise((resolve, reject) => {
            const query = new URLSearchParams({filename:file.name, project_id:projectId});
            const request = new XMLHttpRequest();
            request.open('POST', api + '/videos?' + query);
            request.responseType = 'json';
            request.upload.addEventListener('progress', event => {
                if(event.lengthComputable) progress.value = event.loaded / event.total;
            });
            request.addEventListener('load', () => {
                if(request.status === 201) resolve(request.response);
                else reject(new Error(typeof request.response?.detail === 'string' ? request.response.detail : t('requestFailed')));
            });
            request.addEventListener('error', () => reject(new Error(t('requestFailed'))));
            request.send(file);
        });
    }

    upload.addEventListener('click', () => {
        if(canNavigate()) filePicker.click();
    });
    filePicker.addEventListener('change', () => {
        const files = Array.from(filePicker.files);
        filePicker.value = '';
        if(!files.length) return;
        run(async () => {
            const projectId = projectFilter || '';
            const saved = [];
            const failures = [];
            progress.hidden = false;
            try {
                for(const [index, file] of files.entries()){
                    progress.value = 0;
                    setStatus(t('importProgress', {index:index + 1,total:files.length,name:file.name}));
                    try { saved.push(await sendVideo(file, projectId)); }
                    catch(error){ failures.push(t('importFailed', {name:file.name}) + ' · ' + error.message); }
                }
                if(saved.length){
                    library.videos.unshift(...saved.reverse());
                    search.value = '';
                    renderProjects();
                    showEntry(saved[0]);
                }
                setStatus([t('importDone', {n:saved.length}), ...failures].join(' · '));
            } finally { progress.hidden = true; }
        });
    });

    function openProjectDialog(project = null){
        if(busy) return;
        projectBeingEdited = project;
        get('projectDialogTitle').textContent = t(project ? 'rename' : 'newProject');
        projectName.value = project?.name || '';
        get('projectError').hidden = true;
        dialog.showModal();
        projectName.focus();
    }

    get('newProject').addEventListener('click', () => {
        if(canNavigate()) openProjectDialog();
    });
    get('renameProject').addEventListener('click', () => openProjectDialog(library.projects.find(project => project.id === projectFilter)));
    get('closeProjectDialog').addEventListener('click', () => dialog.close());
    get('projectForm').addEventListener('submit', event => {
        event.preventDefault();
        run(async () => {
            const id = projectBeingEdited?.id;
            const project = await json(projectUrl(id), id ? 'PATCH' : 'POST', {name:projectName.value.trim()});
            if(id) library.projects = library.projects.map(item => item.id === id ? project : item);
            else {
                library.projects.push(project);
                projectFilter = project.id;
                search.value = '';
                showEntry(null);
            }
            dialog.close();
            renderProjects();
            renderVideos();
            setStatus(t('projectSaved'));
        }, message => {
            const error = get('projectError');
            error.textContent = message;
            error.hidden = false;
        });
    });
    get('deleteProject').addEventListener('click', () => {
        if(!projectFilter || !canNavigate() || !window.confirm(t('confirmDeleteProject', {name:projectLabel(projectFilter)}))) return;
        run(async () => {
            await json(projectUrl(projectFilter), 'DELETE');
            library.projects = library.projects.filter(project => project.id !== projectFilter);
            projectFilter = null;
            showEntry(null);
            renderProjects();
            renderVideos();
            setStatus(t('projectDeleted'));
        });
    });

    get('videoForm').addEventListener('submit', event => {
        event.preventDefault();
        if(!selectedVideo) return;
        run(async () => {
            const saved = await json(entryUrl(selectedVideo.id), 'PATCH', {
                title:title.value.trim(), project_id:destination.value, prompt:prompt.value,
            });
            library.videos = library.videos.map(video => video.id === saved.id ? saved : video);
            if(projectFilter !== null && projectFilter !== saved.project_id){
                projectFilter = saved.project_id;
                search.value = '';
            }
            if(carriedDraft && saved.prompt.includes(carriedDraft)){
                try { if(readPreviousDraft() === carriedDraft) localStorage.removeItem(draftKey); } catch {}
            }
            renderProjects();
            showEntry(saved);
            setStatus(t('saved'));
        });
    });
    get('deleteVideo').addEventListener('click', () => {
        if(!selectedVideo || busy || !window.confirm(t('confirmDelete', {name:selectedVideo.title}))) return;
        run(async () => {
            player.removeAttribute('src');
            player.load();
            try { await json(entryUrl(selectedVideo.id), 'DELETE'); }
            catch(error){
                player.src = entryUrl(selectedVideo.id) + '/file';
                throw error;
            }
            library.videos = library.videos.filter(video => video.id !== selectedVideo.id);
            renderProjects();
            showEntry(null);
            setStatus(t('videoDeleted'));
        });
    });
    get('useDraft').addEventListener('click', () => {
        carriedDraft = readPreviousDraft();
        if(carriedDraft && !prompt.value.includes(carriedDraft)){
            prompt.value = (prompt.value ? prompt.value + '\n\n' : '') + carriedDraft;
            refreshCopy();
            prompt.focus();
        }
    });
    get('copyPrompt').addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText(prompt.value);
            setStatus(t('copied'));
        } catch {
            prompt.focus();
            prompt.select();
            setStatus(t('manualCopy'));
        }
    });
    search.addEventListener('input', renderVideos);
    prompt.addEventListener('input', refreshCopy);
    player.addEventListener('error', () => { get('playbackNote').hidden = false; });
    window.addEventListener('message', event => {
        if(event.origin === location.origin && event.source === window.parent && event.data?.type === 'studio-lang') i18n.apply();
    });
    window.addEventListener('studio-lang-change', () => {
        document.title = i18n.t('nav.videoPrompts');
        if(ready){ renderProjects(); renderVideos(); }
    });

    setStatus(t('loading'));
    run(async () => {
        library = await json(api);
        ready = true;
        renderProjects();
        renderVideos();
        setStatus();
    }, message => {
        setStatus(message === 'Not Found' ? t('activate') : message);
    });
})();
