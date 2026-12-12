'use strict';

const byId = id => document.getElementById(id);
const MAX_SEGMENTS = 12;
const MAX_IMAGES = 8;
const DEEPSEEK_ID = 'deepseek';
const DEEPSEEK_DEFAULT_MODEL = 'deepseek-flash';
const blankSegment = (duration = 8) => ({duration, title:'', end_state:'', direction:'', prompt:'', warning:''});
const blankDraft = () => ({brief:'', instructions:'', purpose:'general', output_format:'official', style:'', target_duration:null, segment_count:null, vision_provider:'', vision_model:'', language:'zh', ratio:'9:16', provider:'', model:'', segments:[blankSegment()], references:[]});
const purposes = {general:'通用', ad:'商业广告', short:'剧情短片', commerce:'电商带货', talk:'真人口播', cinema:'电影感短片', animation:'3D 漫剧', effects:'创意特效', custom:'自定义'};
let selected = 0;
let planning = false;
const needsPlan = () => draft.target_duration != null;
const canWrite = () => !locked() && !pendingArchive && draft.brief.trim() && draft.model && draft.provider;
let draft = blankDraft();
let project = null;
let projectList = [];
let projectLoading = false;
let pendingArchive = null;
let viewedRun = null;
let runRequest = 0;
let providers = [];
let ready = false;
let busy = false;
let uploading = false;
let stopAfterCurrent = false;
let activeSegment = -1;
let reviseSegment = -1;
let saveTimer;
let saveChain = Promise.resolve();
let saveRevision = 0;

const locked = () => !ready || busy || uploading;
const changed = () => {
    if (!ready || !project) return;
    const revision = ++saveRevision;
    byId('save-status').textContent = '保存中…';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => queueSave(revision), 350);
};

function queueSave(revision = ++saveRevision) {
    if (!ready || !project) return Promise.resolve(true);
    clearTimeout(saveTimer);
    saveTimer = null;
    const projectId = project.id;
    const body = JSON.stringify({title:project.title, draft});
    saveChain = saveChain.catch(() => {}).then(async () => {
        try {
            await api(`/projects/${projectId}`, {method:'PUT', body});
            if (revision === saveRevision && projectId === project?.id) byId('save-status').textContent = '项目已保存';
            return true;
        } catch (error) {
            if (revision === saveRevision && projectId === project?.id) byId('save-status').textContent = '项目保存失败';
            if (!busy && projectId === project?.id) status(error.message, 'error');
            return false;
        }
    });
    return saveChain;
}

async function api(path, options = {}) {
    const url = path.startsWith('/api/') ? path : `/api/h3-writer${path}`;
    const headers = options.body && typeof options.body === 'string' ? {'Content-Type':'application/json'} : {};
    const response = await fetch(url, {...options, cache:'no-store', headers});
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        if (response.status === 401) throw new Error('登录已失效，请从画布主页重新登录。');
        const detail = Array.isArray(data.detail) ? data.detail.map(item => item.msg).join('、') : data.detail;
        if (response.status === 404 && detail === 'Not Found' && !path.startsWith('/api/')) throw new Error('H3 项目服务尚未加载，请重新启动当前画布服务。');
        throw new Error(detail || `请求失败（HTTP ${response.status}）`);
    }
    return data;
}

function status(message, kind = '') {
    const element = byId('status');
    element.textContent = message;
    element.dataset.kind = kind;
}

function rangeOf(index) {
    const start = draft.segments.slice(0, index).reduce((total, segment) => total + segment.duration, 0);
    return [start, start + draft.segments[index].duration];
}

function labelOf(index) { return `P${String(index + 1).padStart(2, '0')}`; }
function secondsRange(index) { const [start, end] = rangeOf(index); return `${start}–${end} 秒`; }

function totalDuration() { return rangeOf(draft.segments.length - 1)[1]; }

function renderTimeline() {
    const rail = byId('timeline');
    rail.replaceChildren();
    draft.segments.forEach((segment, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'time-mark';
        button.style.flexGrow = String(segment.duration);
        button.dataset.ready = String(Boolean(segment.prompt.trim() && !segment.warning));
        button.dataset.active = String(index === activeSegment);
        button.setAttribute('aria-pressed', String(index === selected));
        button.textContent = labelOf(index);
        const title = document.createElement('strong');
        title.textContent = segment.title || ('第 ' + (index + 1) + ' 段');
        button.append(title);
        const time = document.createElement('span');
        time.textContent = secondsRange(index);
        button.append(time);
        button.onclick = () => {
            selected = index;
            for (const [i, tab] of Array.from(rail.children).entries()) {
                tab.setAttribute('aria-pressed', String(i === index));
                byId('segment-' + i).hidden = i !== index;
            }
        };
        rail.append(button);
        const rangeLabel = byId(`segment-${index}`)?.querySelector('.segment-range');
        if (rangeLabel) rangeLabel.textContent = secondsRange(index);
    });
    const blankPlan = needsPlan() && !draft.segments.some(p => p.direction || p.prompt || p.end_state);
    byId('plan-empty').hidden = !blankPlan;
    rail.hidden = blankPlan;
    byId('segments').hidden = blankPlan;
    byId('clip-count').value = draft.segment_count || '';
    const end = totalDuration();
    byId('sequence-count').textContent = `${draft.segments.length} 段 · 共 ${end} 秒 · 每段时间码从 0 开始`;
    byId('total-duration').value = draft.target_duration || end;
    if (needsPlan()) byId('sequence-count').textContent = '目标 ' + draft.target_duration + ' 秒 · 待规划';
    const current = rail.children[selected];
    if (current) rail.scrollLeft = current.offsetLeft - rail.firstElementChild.offsetLeft - (rail.clientWidth - current.clientWidth) / 2;
}

function renderControls() {
    const hasPrompt = draft.segments.some(segment => segment.prompt.trim());
    const pending = draft.segments.filter(segment => !segment.prompt.trim() || segment.warning).length;
    const generate = byId('generate');
    generate.textContent = draft.segments.length === 1 ? (hasPrompt ? '重写提示词' : '生成提示词')
        : pending === draft.segments.length ? '生成全部段落' : pending ? `补写 ${pending} 段` : '重写全部段落';
    if (needsPlan()) generate.textContent = '一键生成提示词';
    generate.disabled = !canWrite();
    byId('plan').disabled = !canWrite();
    byId('expand').disabled = !canWrite();
    byId('style').disabled = locked();
    byId('clip-count').disabled = locked();
    byId('vision').disabled = locked();
    byId('describe').disabled = locked() || !draft.vision_model;
    byId('send-all').disabled = locked() || needsPlan() || pending > 0;
    byId('plan').textContent = planning ? '规划中…' : 'AI 规划分镜';
    byId('add').disabled = locked() || needsPlan() || draft.segments.length >= MAX_SEGMENTS;
    byId('upload').disabled = locked() || draft.references.length >= MAX_IMAGES;
    byId('stop').hidden = !busy || activeSegment < 0 || reviseSegment >= 0;
    byId('stop').disabled = stopAfterCurrent;
    byId('copy-all').disabled = !hasPrompt;
    byId('export').disabled = !hasPrompt;
    for (const id of ['brief', 'example', 'purpose', 'total-duration', 'ratio', 'instructions', 'project-title', 'manage-projects', 'project-runs']) byId(id).disabled = locked();
    byId('project-runs').textContent = project?.runs.length ? `生成记录（${project.runs.length}）` : '生成记录';
    byId('retry-archive').hidden = !pendingArchive;
    byId('retry-archive').disabled = locked();
    byId('provider').disabled = locked() || !providers.length;
    byId('model').disabled = locked() || !draft.provider;
    byId('brief-count').textContent = `${draft.brief.length} / 6000`;
    document.querySelectorAll('.segment').forEach((card, index) => {
        const segment = draft.segments[index];
        card.dataset.active = String(index === activeSegment);
        for (const input of card.querySelectorAll('input,textarea')) input.disabled = locked();
        card.querySelector('.remove').disabled = locked() || draft.segments.length === 1;
        const write = card.querySelector('.generate-one');
        write.disabled = generate.disabled || needsPlan();
        card.querySelector('.send').disabled = locked() || needsPlan() || !segment.prompt.trim() || Boolean(segment.warning);
        write.textContent = index === activeSegment ? '正在生成…' : segment.prompt.trim() ? '重写本段' : '生成本段';
        card.querySelector('.revise').disabled = write.disabled || !segment.prompt.trim();
        card.querySelector('.copy').disabled = !segment.prompt.trim();
        const warning = card.querySelector('.segment-warning');
        warning.hidden = !segment.warning;
        warning.textContent = segment.warning;
    });
    for (const input of byId('refs').querySelectorAll('select,button,textarea')) input.disabled = locked();
}

function renderSegments() {
    const target = byId('segments');
    target.replaceChildren();
    draft.segments.forEach((segment, index) => {
        const card = byId('segment-template').content.firstElementChild.cloneNode(true);
        card.id = `segment-${index}`;
        card.querySelector('.segment-id').textContent = labelOf(index);
        card.hidden = index !== selected;
        const title = card.querySelector('.shot-title');
        title.value = segment.title || '';
        title.placeholder = '第 ' + (index + 1) + ' 段';
        title.oninput = () => { segment.title = title.value; renderTimeline(); changed(); };
        const end = card.querySelector('.end-state');
        end.value = segment.end_state || '';
        end.oninput = () => { segment.end_state = end.value; markEdited(segment); };
        card.querySelector('.send').onclick = () => sendToCanvas(index + 1);
        card.querySelector('.shot-refs').textContent = effectiveRefs(index).map((ref, i) =>
            '图 ' + (i + 1) + ' · ' + ref.name).join('　');
        const duration = card.querySelector('.duration input');
        duration.value = segment.duration;
        duration.onchange = () => {
            const value = Math.max(1, Math.min(15, Math.round(Number(duration.value) || 1)));
            draft.target_duration = null;
            if (segment.duration !== value) flagTiming(index);
            segment.duration = value;
            duration.value = segment.duration;
            renderTimeline();
            renderControls();
            changed();
        };
        const direction = card.querySelector('.direction textarea');
        direction.value = segment.direction;
        direction.oninput = () => { segment.direction = direction.value; markEdited(segment); };
        const prompt = card.querySelector('.prompt-label textarea');
        prompt.value = segment.prompt;
        prompt.oninput = () => {
            segment.prompt = prompt.value;
            segment.warning = '';
            renderControls();
            renderTimeline();
            changed();
        };
        card.querySelector('.remove').onclick = () => {
            if (segment.prompt.trim() && !confirm(`移除第 ${index + 1} 段及其中的提示词？`)) return;
            const previousRefs = new Map(draft.segments.map((part, i) => [part, effectiveRefs(i)]));
            draft.segments.splice(index, 1);
            draft.target_duration = null;
            draft.segment_count = null;
            selected = Math.min(index, draft.segments.length - 1);
            flagTiming(index);
            for (const ref of draft.references) {
                if (ref.segment === index + 1) ref.segment = 0;
                else if (ref.segment > index + 1) ref.segment--;
            }
            draft.segments.forEach((part, i) => {
                if (part.prompt.trim() && previousRefs.get(part).length !== effectiveRefs(i).length)
                    part.warning = '段落变动影响了参考图，请检查图号或重写本段。';
            });
            render();
            changed();
        };
        card.querySelector('.generate-one').onclick = () => generate([index]);
        card.querySelector('.revise').onclick = () => {
            reviseSegment = index;
            byId('revise-title').textContent = `修改第 ${index + 1} 段`;
            byId('revise-text').value = '';
            byId('revise-dialog').showModal();
        };
        card.querySelector('.copy').onclick = () => copyText(segment.prompt, `已复制第 ${index + 1} 段。`);
        target.append(card);
    });
}

function renderReferences() {
    const box = byId('refs');
    byId('vision-panel').hidden = !draft.references.length;
    box.replaceChildren();
    draft.references.forEach((image, index) => {
        const row = document.createElement('div');
        row.className = 'reference';
        const thumb = document.createElement('img');
        thumb.src = image.url;
        thumb.alt = '';
        const description = document.createElement('label');
        const name = document.createElement('span');
        name.textContent = image.name;
        name.title = image.name;
        const options = document.createElement('select');
        options.setAttribute('aria-label', `${image.name} 的参考范围`);
        for (const [value, label] of [['reference:0','全段参考'], ['first:0','全片首帧'], ['last:0','全片尾帧'],
            ...draft.segments.map((_, i) => [`reference:${i + 1}`,`仅第 ${i + 1} 段参考`])]) {
            options.add(new Option(label, value));
        }
        options.value = `${image.role}:${image.segment}`;
        options.onchange = () => {
            const [role, scope] = options.value.split(':');
            if (role !== 'reference') {
                for (const other of draft.references) if (other !== image && other.role === role) other.role = 'reference';
            }
            image.role = role;
            image.segment = Number(scope);
            refsChanged();
        };
        const notes = document.createElement('textarea');
        notes.placeholder = '识别或填写画面特征';
        notes.rows = 2;
        notes.maxLength = 500;
        notes.value = image.description || '';
        notes.oninput = () => {
            image.description = notes.value;
            flagReferences([image]);
            renderTimeline(); renderControls(); changed();
        };
        description.append(name, options, notes);
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'remove';
        remove.textContent = '移除';
        remove.setAttribute('aria-label', `移除参考图 ${image.name}`);
        remove.onclick = () => { draft.references.splice(index, 1); refsChanged(); };
        row.append(thumb, description, remove);
        box.append(row);
    });
}

function renderModelOptions() {
    const select = byId('provider');
    const models = byId('model');
    const selected = providers.find(provider => provider.id === draft.provider);
    select.replaceChildren(new Option('选择文字 API', ''), ...providers.map(provider => new Option(provider.name, provider.id)));
    select.value = selected?.id || '';
    models.replaceChildren(new Option('选择文字模型', ''), ...(selected?.chat_models || []).map(model => new Option(selected.model_names?.[model] || model, model)));
    models.value = selected?.chat_models.includes(draft.model) ? draft.model : '';
    const modelNote = byId('model-note');
    const notes = [];
    if (!providers.length) notes.push('请通过「管理 API」配置支持文字生成的平台。');
    else if (selected?.id === DEEPSEEK_ID) {
        notes.push(selected.has_key ? '使用剧本工作台共用的 DeepSeek 配置。' : 'DeepSeek 尚未配置 Key，请通过「管理 API」填写。');
    }
    if (draft.references.length) notes.push('选择识图模型后，规划或生成时会自动识别缺少描述的图片。也可手填描述。');
    const vision = byId('vision');
    const candidates = providers.filter(p => p.id !== DEEPSEEK_ID).flatMap(p =>
        p.chat_models.map(model => ({provider:p.id, model, label:p.name + ' · ' + (p.model_names?.[model] || model)})));
    vision.replaceChildren(new Option('选择支持图片的模型', ''), ...candidates.map((item, i) => new Option(item.label, String(i))));
    const chosen = candidates.findIndex(c => c.provider === draft.vision_provider && c.model === draft.vision_model);
    vision.value = chosen >= 0 ? String(chosen) : '';
    if (chosen < 0) draft.vision_model = '';
    vision.onchange = () => {
        const choice = candidates[vision.value];
        draft.vision_provider = choice?.provider || '';
        draft.vision_model = choice?.model || '';
        changed(); renderControls();
    };
    modelNote.textContent = notes.join(' ');
    modelNote.hidden = !notes.length;
}

function render() { renderSegments(); renderReferences(); renderTimeline(); renderModelOptions(); renderControls(); }

async function loadModels() {
    const config = await api('/api/providers');
    providers = (config.providers || []).filter(provider => provider.enabled !== false && provider.chat_models?.length);
    const deepseek = providers.find(provider => provider.id === DEEPSEEK_ID);
    if (deepseek) providers = [deepseek, ...providers.filter(provider => provider !== deepseek)];
    if (!providers.some(provider => provider.id === draft.provider)) {
        draft.provider = ((deepseek?.has_key && deepseek) || providers.find(provider => provider.primary && provider.has_key)
            || providers.find(provider => provider.has_key) || providers[0])?.id || '';
    }
    const selected = providers.find(provider => provider.id === draft.provider);
    if (!selected?.chat_models.includes(draft.model)) draft.model = defaultModel(selected);
}

function defaultModel(provider) {
    if (provider?.id === DEEPSEEK_ID && provider.chat_models.includes(DEEPSEEK_DEFAULT_MODEL)) return DEEPSEEK_DEFAULT_MODEL;
    return provider?.chat_models[0] || '';
}

function flagTiming(index) {
    for (const part of draft.segments.slice(index)) {
        if (part.prompt.trim()) part.warning = '段落时间已变更，请检查或重写本段。';
    }
}

function applyTotalDuration(raw) {
    const previous = totalDuration();
    const total = Math.max(1, Math.min(MAX_SEGMENTS * 15, Math.round(Number(raw) || previous)));
    if (total === previous && (!draft.segment_count || draft.segment_count === draft.segments.length)) { draft.target_duration = null; renderTimeline(); renderControls(); changed(); return; }
    draft.target_duration = total;
    renderTimeline();
    renderControls();
    changed();
}

function effectiveRefs(index) {
    const refs = draft.references;
    return [
        ...refs.filter(ref => ref.role === 'first' && index === 0),
        ...refs.filter(ref => ref.role === 'last' && index === draft.segments.length - 1),
        ...refs.filter(ref => ref.role === 'reference' && (!ref.segment || ref.segment === index + 1))
    ];
}

function markEdited(segment) {
    if (segment.prompt.trim()) segment.warning = '分镜已修改，请重写本段或检查并编辑提示词。';
    renderControls(); renderTimeline(); changed();
}

function flagReferences(images) {
    draft.segments.forEach((part, index) => {
        if (part.prompt.trim() && effectiveRefs(index).some(ref => images.includes(ref))) {
            part.warning = '参考图描述已更新，请检查或重写本段。';
        }
    });
}

function refsChanged() {
    for (const part of draft.segments) {
        if (part.prompt.trim()) part.warning = '参考图已修改，请检查图号或重写本段。';
    }
    render(); changed();
}

async function describeImages(images) {
    status('正在识别 ' + images.length + ' 张参考图…');
    const result = await api('/describe', {method:'POST', body:JSON.stringify({...draft, references:images})});
    images.forEach((ref, i) => { ref.description = result.descriptions[i]; });
    flagReferences(images);
    renderReferences(); renderTimeline(); renderControls(); changed();
}

async function prepareImages(images) {
    const missing = images.filter(ref => !ref.description?.trim());
    if (!missing.length) return;
    if (draft.vision_model) await describeImages(missing);
    else if (draft.provider === DEEPSEEK_ID) {
        throw new Error('使用 DeepSeek 时，请选择识图模型或手填参考图描述。');
    }
}

async function makePlan() {
    await prepareImages(draft.references);
    planning = true;
    renderControls();
    status('正在按动作、对白和转场规划分镜…');
    try {
        const {plan} = await api('/plan', {method:'POST', body:JSON.stringify({draft})});
        draft.segments = plan.map(beat => ({...blankSegment(beat.duration), title:beat.title,
            direction:beat.development, end_state:beat.end_state}));
        draft.target_duration = null;
        selected = 0;
        render();
        if (!await queueSave()) throw new Error('保存分镜失败，请检查连接。');
        status('已完成分镜。点击时间线可调整每段内容。');
    } finally { planning = false; }
}

async function withBusy(operation) {
    if (locked()) return;
    busy = true;
    renderControls();
    try { await operation(); }
    catch (error) { status(error.message, 'error'); }
    finally { busy = false; renderControls(); }
}

function confirmPlan() {
    return !draft.segments.some(p => p.prompt.trim() || p.direction.trim() || p.end_state) ||
        confirm('重新规划将替换当前分镜与提示词。已存档的生成记录可以在「生成记录」里查看。继续？');
}

byId('plan').onclick = () => {
    if (confirmPlan()) withBusy(makePlan);
};
byId('expand').onclick = () => withBusy(async () => {
    status('正在扩写构想…');
    const result = await api('/expand', {method:'POST', body:JSON.stringify(draft)});
    byId('expanded-text').value = result.brief;
    byId('expanded-dialog').returnValue = '';
    byId('expanded-dialog').showModal();
    status('');
});
byId('expanded-dialog').onclose = event => {
    if (event.target.returnValue !== 'apply') return;
    draft.brief = byId('expanded-text').value.trim();
    byId('brief').value = draft.brief;
    renderControls(); changed();
};
byId('describe').onclick = () => withBusy(async () => {
    if (draft.references.some(ref => ref.description) && !confirm('用新的识图结果替换现有图片描述？')) return;
    await describeImages(draft.references);
    status('已识别参考图，可直接修改描述。');
});

async function sendToCanvas(segment) {
    await withBusy(async () => {
        status('正在创建晨羽视频节点…');
        if (!await queueSave()) throw new Error('请先保存项目。');
        const data = await api('/canvas?segment=' + segment, {
            method:'POST', body:JSON.stringify({title:project.title, draft})
        });
        const link = byId('open-canvas');
        link.href = '/static/canvas.html?' + new URLSearchParams({id:data.id, project:data.project});
        link.hidden = false;
        status('已在无限画布创建 ' + (segment ? 1 : draft.segments.length) + ' 组节点。打开画布后可生成视频。');
        link.click();
    });
}
byId('send-all').onclick = () => sendToCanvas(0);

function runId() {
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join('');
}

async function saveArchive() {
    if (!pendingArchive || !project) return true;
    try {
        const summary = await api(`/projects/${project.id}/runs`, {method:'POST', body:JSON.stringify(pendingArchive)});
        project.runs = [summary, ...project.runs.filter(run => run.id !== summary.id)];
        pendingArchive = null;
        byId('save-status').textContent = '本次生成已存档';
        return true;
    } catch (error) {
        byId('save-status').textContent = '生成记录待存档';
        status(`本次提示词已生成，存档暂未写入。${error.message} 可点击「重试存档」。`, 'error');
        return false;
    }
}

async function generate(indices, revision = '', autoPlan = false) {
    if (locked() || !project || pendingArchive || !indices.length || !draft.brief.trim() || !draft.model) return;
    busy = true;
    stopAfterCurrent = false;
    renderControls();
    const completed = [];
    let failure = '';
    try {
        if (autoPlan) {
            await makePlan();
            indices = draft.segments.map((_, i) => i);
        } else {
            await prepareImages([...new Set(indices.flatMap(effectiveRefs))]);
        }
        for (const index of indices) {
            if (stopAfterCurrent) break;
            activeSegment = index;
            selected = index;
            renderSegments();
            renderTimeline();
            renderControls();
            status(`正在${revision ? '改写' : '生成'}第 ${index + 1} 段（${completed.length + 1}/${indices.length}）…`);
            const answer = await api('/write', {method:'POST', body:JSON.stringify({draft, segment:index + 1, revision})});
            const segment = draft.segments[index];
            segment.prompt = answer.prompt;
            segment.warning = answer.warning || '';
            byId(`segment-${index}`).querySelector('.prompt-label textarea').value = segment.prompt;
            completed.push(index + 1);
            queueSave();
        }
    } catch (error) {
        failure = `${activeSegment >= 0 ? `第 ${activeSegment + 1} 段` : '分段规划'}失败。${error.message}`;
    } finally {
        let archiveSaved = true;
        if (completed.length) {
            pendingArchive = {run_id:runId(), draft:JSON.parse(JSON.stringify(draft)), segments:completed,
                kind:revision ? 'revise' : 'generate', complete:completed.length === indices.length};
            await saveChain;
            archiveSaved = await saveArchive();
        }
        if (archiveSaved) {
            const warnings = completed.filter(number => draft.segments[number - 1].warning).length;
            if (failure) status(failure + (completed.length ? ` 已存档完成的 ${completed.length} 段。` : ''), 'error');
            else status(`已${stopAfterCurrent ? '停止。' : '完成。'}${completed.length} 段已存档${warnings ? `，其中 ${warnings} 段需检查格式` : ''}。`);
        }
        busy = false;
        stopAfterCurrent = false;
        activeSegment = -1;
        reviseSegment = -1;
        renderTimeline();
        renderControls();
    }
}

function allPrompts(source = draft) {
    let start = 0;
    return source.segments.flatMap((segment, index) => {
        const range = `${start}–${start + segment.duration} 秒`;
        start += segment.duration;
        return segment.prompt.trim() ? [`${labelOf(index)} · ${range}\n${segment.prompt.trim()}`] : [];
    }).join('\n\n---\n\n');
}

async function copyText(text, message) {
    try {
        if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text);
        else {
            const focus = document.activeElement;
            const input = document.createElement('textarea');
            input.value = text;
            input.style.position = 'fixed';
            input.style.opacity = '0';
            document.body.append(input);
            input.select();
            const copied = document.execCommand('copy');
            input.remove();
            focus?.focus();
            if (!copied) throw new Error('clipboard rejected');
        }
        status(message);
    } catch (_) { status('无法访问剪贴板。可选中提示词手动复制，或导出 TXT。', 'error'); }
}

byId('files').onchange = async event => {
    const files = Array.from(event.target.files);
    event.target.value = '';
    if (locked() || !files.length) return;
    if (draft.references.length + files.length > MAX_IMAGES) { status(`最多使用 ${MAX_IMAGES} 张参考图。`, 'error'); return; }
    if (files.some(file => !/\.(?:png|jpe?g|webp|gif)$/i.test(file.name) || !file.size || file.size > 8 * 1024 * 1024)) {
        status('请选择 8 MB 以内的 PNG、JPEG、WebP 或 GIF 图片。', 'error'); return;
    }
    uploading = true;
    renderControls();
    status('正在上传参考图…');
    try {
        const form = new FormData();
        for (const file of files) form.append('files', file);
        const response = await api('/api/ai/upload', {method:'POST', body:form});
        if (response.files?.length !== files.length || response.files.some(file => file.kind !== 'image' || !file.url)) throw new Error('上传服务没有返回有效的参考图。');
        for (const ref of response.files) draft.references.push({url:ref.url, name:ref.name.slice(0, 240), role:'reference', segment:0});
        refsChanged();
        status(`已添加 ${files.length} 张参考图。可选择首帧、尾帧或参考段落。`);
    } catch (error) { status(error.message, 'error'); }
    finally { uploading = false; renderControls(); }
};

byId('upload').onclick = () => byId('files').click();
byId('add').onclick = () => {
    draft.target_duration = null;
    draft.segment_count = null;
    selected = draft.segments.length;
    const previous = draft.segments.at(-1);
    if (previous.prompt.trim() && draft.references.some(ref => ref.role === 'last')) {
        previous.warning = '全片尾帧已移到新增段落，请检查图号或重写本段。';
    }
    draft.segments.push(blankSegment(previous.duration));
    render(); changed();
    byId(`segment-${draft.segments.length - 1}`).querySelector('.direction textarea').focus();
};
byId('generate').onclick = () => {
    if (needsPlan()) {
        if (confirmPlan()) generate([0], '', true);
        return;
    }
    const empty = draft.segments.flatMap((segment, index) => !segment.prompt.trim() || segment.warning ? [index] : []);
    if (!empty.length && draft.segments.length > 1 && !confirm('重新生成所有段落并替换现有提示词？')) return;
    generate(empty.length ? empty : draft.segments.map((_, i) => i));
};
byId('stop').onclick = () => { stopAfterCurrent = true; renderControls(); status('将保留当前请求完成的结果，然后停止。'); };
byId('copy-all').onclick = () => copyText(allPrompts(), '已按段落顺序复制。');
byId('export').onclick = () => {
    const url = URL.createObjectURL(new Blob([allPrompts()], {type:'text/plain;charset=utf-8'}));
    const download = document.createElement('a');
    download.href = url;
    const title = (project?.title || 'H3-视频提示词').replace(/[\\/:*?"<>|]/g, '-');
    download.download = `${title}.txt`;
    download.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
};
byId('revise-cancel').onclick = () => { reviseSegment = -1; byId('revise-dialog').close(); };
byId('revise-dialog').addEventListener('cancel', () => { reviseSegment = -1; });
byId('revise-form').onsubmit = event => {
    event.preventDefault();
    const revision = byId('revise-text').value.trim();
    if (!revision || reviseSegment < 0) return;
    byId('revise-dialog').close();
    generate([reviseSegment], revision);
};
byId('example').onclick = () => {
    if (draft.brief.trim() && !confirm('用示例替换当前创作构想？')) return;
    draft.brief = '雨后的书店门口。女孩收伞，透过橱窗看见店员把一本旧书放在桌面上。她推门走进去，门铃轻响，说：“这本书还在啊。”店员抬头微笑。前后保持同一光线，固定机位，不加配乐。';
    byId('brief').value = draft.brief;
    renderControls(); changed();
};
const editorFields = [['brief','brief'], ['style','style'], ['instructions','instructions'], ['purpose','purpose'], ['ratio','ratio'], ['model','model']];
for (const [id, field] of editorFields) {
    byId(id).oninput = event => {
        const value = event.target.value;
        if (id === 'brief' && needsPlan() && byId('segments').hidden) {
            const seconds = requestedSeconds(value);
            if (seconds && seconds !== requestedSeconds(draft.brief)) {
                draft.target_duration = seconds;
                renderTimeline();
            }
        }
        draft[field] = value;
        renderControls(); changed();
    };
}
for (let count = 1; count <= MAX_SEGMENTS; count++) {
    byId('clip-count').add(new Option(count + ' 段', String(count)));
}
byId('clip-count').onchange = event => {
    draft.segment_count = Number(event.target.value) || null;
    draft.target_duration = draft.target_duration || totalDuration();
    renderTimeline(); renderControls(); changed();
};
byId('total-duration').onchange = event => applyTotalDuration(event.target.value);
byId('provider').onchange = event => {
    draft.provider = event.target.value;
    draft.model = defaultModel(providers.find(provider => provider.id === draft.provider));
    renderModelOptions(); renderControls(); changed();
};
window.addEventListener('pagehide', () => {
    if (!ready || !project || !saveTimer) return;
    const body = JSON.stringify({title:project.title, draft});
    if (new Blob([body]).size < 60 * 1024) fetch(`/api/h3-writer/projects/${project.id}`, {method:'PUT', headers:{'Content-Type':'application/json'}, body, keepalive:true}).catch(() => {});
});

function dateLabel(timestamp) {
    return new Date(timestamp).toLocaleString('zh-CN', {month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false});
}

function projectStatus(text, kind = '') {
    byId('project-status').textContent = text;
    byId('project-status').dataset.kind = kind;
}

function renderProjectList() {
    const query = byId('project-search').value.trim().toLowerCase();
    const results = projectList.filter(item => `${item.title} ${item.brief}`.toLowerCase().includes(query));
    byId('project-count').textContent = `${results.length} 个项目`;
    const list = byId('project-list');
    list.replaceChildren();
    projectStatus(results.length ? '' : query ? '没有匹配的项目。' : '还没有项目。新建后即可保存构想和生成记录。');
    for (const item of results) {
        const card = document.createElement('article');
        card.className = 'project-card';
        const strip = document.createElement('div');
        strip.className = 'project-strip';
        strip.textContent = `${purposes[item.purpose] || purposes.general} · ${item.duration} 秒 · ${item.segment_count ? item.segment_count + ' 段' : '待规划'}`;
        const body = document.createElement('div');
        body.className = 'project-card-body';
        const open = document.createElement('button');
        open.type = 'button';
        open.className = 'project-open';
        open.textContent = item.title;
        open.onclick = () => openProject(item.id);
        const summary = document.createElement('p');
        summary.className = 'project-brief';
        summary.textContent = item.brief || '尚未填写创作构想';
        const footer = document.createElement('div');
        footer.className = 'project-card-foot';
        const detail = document.createElement('span');
        detail.className = 'hint';
        detail.textContent = `${item.run_count} 次生成 · ${dateLabel(item.updated_at)}`;
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'remove';
        remove.textContent = '移除';
        remove.setAttribute('aria-label', `移除项目 ${item.title}`);
        remove.onclick = async () => {
            if (projectLoading || !confirm(`从项目列表移除「${item.title}」？`)) return;
            projectLoading = true;
            try { await api(`/projects/${item.id}`, {method:'DELETE'}); await loadProjects(); }
            catch (error) { projectStatus(error.message, 'error'); }
            finally { projectLoading = false; }
        };
        const duplicate = document.createElement('button');
        duplicate.type = 'button';
        duplicate.textContent = '复制';
        duplicate.onclick = async () => {
            if (projectLoading) return;
            projectLoading = true;
            try {
                const source = await api('/projects/' + item.id);
                const copy = await api('/projects', {method:'POST', body:JSON.stringify({
                    title:source.title.slice(0, 94) + ' · 副本', draft:source.draft
                })});
                await showProject(copy);
            } catch (error) { projectStatus(error.message, 'error'); }
            finally { projectLoading = false; }
        };
        footer.append(detail, duplicate, remove);
        body.append(open, summary, footer);
        card.append(strip, body);
        list.append(card);
    }
}

async function loadProjects() {
    const response = await api('/projects');
    projectList = response.projects || [];
    renderProjectList();
    byId('new-h3-project').disabled = false;
}

async function showProject(data) {
    ready = false;
    selected = 0;
    byId('open-canvas').hidden = true;
    project = data;
    draft = {...blankDraft(), ...data.draft};
    pendingArchive = null;
    status('');
    byId('save-status').textContent = '';
    byId('project-title').value = project.title;
    byId('project-home').hidden = true;
    byId('project-editor').hidden = false;
    byId('manage-projects').hidden = false;
    location.replace(`#project=${project.id}`);
    for (const [id, field] of editorFields) byId(id).value = draft[field];
    ready = true;
    render();
    try { await loadModels(); renderModelOptions(); renderControls(); }
    catch (error) { status(`无法读取 API 平台。${error.message}`, 'error'); }
}

async function openProject(id) {
    if (projectLoading) return;
    projectLoading = true;
    projectStatus('正在打开项目…');
    try { await showProject(await api(`/projects/${id}`)); }
    catch (error) { projectStatus(error.message, 'error'); }
    finally { projectLoading = false; }
}

byId('new-h3-project').onclick = () => {
    byId('new-project-title').value = '';
    byId('new-project-status').textContent = '';
    byId('new-project-dialog').showModal();
};
byId('new-project-cancel').onclick = () => byId('new-project-dialog').close();
byId('new-project-form').onsubmit = async event => {
    event.preventDefault();
    const title = byId('new-project-title').value.trim();
    if (!title || projectLoading) return;
    projectLoading = true;
    byId('new-project-submit').disabled = true;
    try {
        const data = await api('/projects', {method:'POST', body:JSON.stringify({title, draft:{...blankDraft(), target_duration:15}})});
        byId('new-project-dialog').close();
        await showProject(data);
        byId('brief').focus();
    } catch (error) { byId('new-project-status').textContent = error.message; }
    finally { projectLoading = false; byId('new-project-submit').disabled = false; }
};

byId('project-title').oninput = event => {
    if (event.target.value.trim()) { project.title = event.target.value.trim(); changed(); }
};
byId('project-title').onblur = event => { event.target.value = project?.title || ''; };
byId('project-search').oninput = renderProjectList;
byId('manage-projects').onclick = async () => {
    if (locked() || projectLoading) return;
    if (pendingArchive) { status('请先重试存档，保留本次生成结果。', 'error'); return; }
    projectLoading = true;
    try {
        if (!await queueSave()) return;
        await loadProjects();
        ready = false;
        project = null;
        history.replaceState(null, '', location.pathname + location.search);
        byId('project-home').hidden = false;
        byId('project-editor').hidden = true;
        byId('manage-projects').hidden = true;
    } catch (error) { status(error.message, 'error'); }
    finally { projectLoading = false; }
};
byId('retry-archive').onclick = async () => {
    if (locked() || !pendingArchive) return;
    busy = true;
    renderControls();
    if (await saveArchive()) status('本次生成已存档。');
    busy = false;
    renderControls();
};

function runLabel(run) {
    const verb = run.kind === 'revise' ? '改写' : '生成';
    return `${run.complete ? verb : `部分${verb}`} · ${run.segments.map(n => labelOf(n - 1)).join('、')}`;
}

async function viewRun(runId, button) {
    const request = ++runRequest;
    const projectId = project.id;
    for (const item of byId('run-list').querySelectorAll('button')) item.setAttribute('aria-pressed', String(item === button));
    byId('run-preview').hidden = true;
    byId('run-status').textContent = '正在打开生成记录…';
    try {
        const run = await api(`/projects/${projectId}/runs/${runId}`);
        if (request !== runRequest || project?.id !== projectId) return;
        viewedRun = run;
        byId('run-preview-title').textContent = `${runLabel(run)} · ${dateLabel(run.created_at)}`;
        byId('run-meta').textContent = `${purposes[run.draft.purpose] || '通用'} · ${run.draft.segments.length} 段 · ${run.draft.model || '文字模型'} · ${run.draft.references.length} 张参考图`;
        byId('run-text').value = allPrompts(run.draft);
        byId('run-preview').hidden = false;
        byId('run-status').textContent = '';
    } catch (error) {
        if (request === runRequest) byId('run-status').textContent = error.message;
    }
}

byId('project-runs').onclick = () => {
    if (!project) return;
    const list = byId('run-list');
    list.replaceChildren();
    ++runRequest;
    viewedRun = null;
    byId('run-preview').hidden = true;
    byId('run-status').textContent = project.runs.length ? '' : '这个项目还没有生成记录。';
    byId('runs-dialog').showModal();
    for (const run of project.runs) {
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('aria-pressed', 'false');
        button.textContent = runLabel(run);
        const date = document.createElement('span');
        date.className = 'hint';
        date.textContent = dateLabel(run.created_at);
        button.append(date);
        button.onclick = () => viewRun(run.id, button);
        list.append(button);
    }
    list.firstElementChild?.click();
};
byId('close-runs').onclick = () => byId('runs-dialog').close();
byId('copy-run').onclick = async () => {
    if (!viewedRun) return;
    await copyText(allPrompts(viewedRun.draft), '已复制存档提示词。');
    byId('run-status').textContent = byId('status').textContent;
};
byId('duplicate-run').onclick = async () => {
    if (!viewedRun || !project || projectLoading) return;
    projectLoading = true;
    const button = byId('duplicate-run');
    button.disabled = true;
    try {
        if (!await queueSave()) { byId('run-status').textContent = '当前项目保存失败，请重试。'; return; }
        const title = `${project.title.slice(0, 90)} · 存档副本`;
        const data = await api('/projects', {method:'POST', body:JSON.stringify({title, draft:viewedRun.draft})});
        byId('runs-dialog').close();
        await showProject(data);
    } catch (error) { byId('run-status').textContent = error.message; }
    finally { projectLoading = false; button.disabled = false; }
};

for (const [key, label] of Object.entries(purposes)) {
    byId('purpose').add(new Option(label, key));
    byId('quick-purpose').add(new Option(label, key));
}
byId('quick-ratio').replaceChildren(...Array.from(byId('ratio').options, option => option.cloneNode(true)));
function requestedSeconds(text) {
    const match = text.match(/(?:^|[^0-9.至到~～–—-])([0-9]{1,3})\s*秒/);
    return match && +match[1] > 0 && +match[1] <= 180 ? +match[1] : null;
}
byId('idea').oninput = event => {
    const seconds = requestedSeconds(event.target.value);
    if (seconds) byId('quick-time').value = seconds;
};
byId('quick-start').onsubmit = async event => {
    event.preventDefault();
    if (projectLoading) return;
    projectLoading = true;
    byId('start').disabled = true;
    try {
        const brief = byId('idea').value.trim();
        const title = brief.split(/[，。！？\n]/)[0].slice(0, 28) || '未命名创作';
        const initial = {...blankDraft(), brief, purpose:byId('quick-purpose').value,
            target_duration:Number(byId('quick-time').value), ratio:byId('quick-ratio').value};
        const data = await api('/projects', {method:'POST', body:JSON.stringify({title, draft:initial})});
        await showProject(data);
        byId('idea').value = '';
    } catch (error) { projectStatus(error.message, 'error'); }
    finally { projectLoading = false; byId('start').disabled = false; }
};

async function initialize() {
    try {
        await loadProjects();
        const match = /^#project=([a-f0-9]{32})$/.exec(location.hash);
        if (match && projectList.some(item => item.id === match[1])) await openProject(match[1]);
        try {
            const channel = new BroadcastChannel('studio-api');
            channel.onmessage = async event => {
                if (event.data?.type !== 'providers-changed' || !ready || busy) return;
                try { await loadModels(); renderModelOptions(); renderControls(); }
                catch (error) { status(error.message, 'error'); }
            };
        } catch (_) {}
    } catch (error) { projectStatus(error.message, 'error'); }
}

initialize();
