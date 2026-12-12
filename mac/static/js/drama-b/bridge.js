/* 一键下沉 · 智能体 2（B）· 真实项目数据桥接（B → C）
 * 把画布「真实剧本项目」的资产 / 段落 / 版本 / 生成快照，标准化为 C 可直接消费的数据集。
 *
 * 数据来源优先级：
 *   1) inject(project) —— 由 A 的 fetch 接口注入真实项目（推荐，联调时用）；
 *   2) 画布 drama-studio 的 localStorage（key: studio.drama.<user>.project:<id>）—— 真实项目落盘处；
 *   3) 当前 B 演示项目 store.get() —— 兜底，保证接口永远有数据。
 *
 * 对外接口（window.DramaB.bridge）：
 *   source()          返回当前数据来源说明
 *   listRealProjects()列出真实剧本项目（localStorage）摘要
 *   useRealProject(id)选用某个真实项目作为导出源
 *   inject(project)   A 接口注入真实项目对象
 *   exportForC(opts)  生成标准化数据集（C 消费契约，见下）
 *   exportSnapshotForC(epId, segId) 单段提交输入（与 J07 submit 输入同构）
 *   download()        下载 JSON 文件
 *   broadcast()       CustomEvent('dramab:handoff') 广播，C 可监听
 *   installCAdapter(fn) 注册 C 侧接收函数，exportForC 时直接喂给 C
 *
 * 【B → C 数据契约 exportForC()】
 *   schema:'dramab.handoff.v1', exportedAt, source,
 *   project:{id,title,kind,style,ratio,rev,updated}
 *   assets:[{id,kind,name,description,prompt,sources,variants,
 *            versions:[{id,url,sourceKind,variantId}], adopted:{id,url}}]
 *   episodes:[{id,title,source,confirmed,
 *            segments:[{id,title,seconds,span,source,prompt,promptSnapshot,
 *                       refs:[{order,assetId,assetName,kind,versionId,versionUrl,pinMode}],
 *                       outputs:[{id,url,mimeType,mediaId,versionId,prompt,refs,snapshot,adopted}]}]}]
 *   tasks:[...] 当前进行中的生成任务（如有）
 * 命名空间：window.DramaB.bridge
 */
(function (global) {
  'use strict';
  const DB = global.DramaB || (global.DramaB = {});
  const S = DB.store;
  const PREFIX = 'studio.drama.';
  let injected = null;      // A 注入的真实项目
  let realProjectId = '';   // 当前选用的真实项目 id
  let cAdapter = null;      // C 侧接收函数

  const kindNames = { character: '人物', scene: '场景', prop: '道具' };

  // ---------- 数据发现 ----------
  function lsProjects() {
    const out = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key || !key.startsWith(PREFIX) || !key.includes('.project:')) continue;
        let p = null; try { p = JSON.parse(localStorage.getItem(key)); } catch (_) { continue; }
        if (p && p.id) out.push(p);
      }
    } catch (_) {}
    return out.sort((a, b) => (b.updated || 0) - (a.updated || 0));
  }
  function listRealProjects() {
    return lsProjects().map(p => ({
      id: p.id, title: p.title || p.name || '', kind: p.kind || '',
      episodes: (p.episodes || []).length,
      assets: (p.assets || []).length,
      updated: p.updated || 0
    }));
  }
  function activeProject() {
    if (injected) return injected;
    const list = lsProjects();
    const found = list.find(p => p.id === realProjectId) || list[0];
    if (found) return found;
    return S.get(); // 兜底：B 演示项目
  }
  function source() {
    if (injected) return 'A 接口注入（inject）';
    const list = lsProjects();
    if (list.find(p => p.id === realProjectId) || list.length) return '画布真实剧本项目（localStorage）';
    return 'B 演示项目（store）';
  }
  function useRealProject(id) { realProjectId = id; injected = null; return activeProject(); }
  function inject(project) {
    if (!project || !project.id) throw new Error('inject 需要一个带 id 的项目对象。');
    injected = project; return project;
  }
  function installCAdapter(fn) {
    if (typeof fn !== 'function') throw new Error('C 适配器必须是函数。');
    cAdapter = fn;
  }

  // ---------- 标准化：真实字段 → C 契约 ----------
  function normAsset(a) {
    const versions = (a.versions || []).map(v => ({
      id: v.id || '', url: v.url || '', sourceKind: v.sourceKind || '',
      variantId: v.variantId || '', createdAt: v.createdAt || 0
    }));
    const adopted = versions.find(v => v.id === a.adopted) || null;
    return {
      id: a.id || '', kind: a.kind || 'character', kindName: kindNames[a.kind] || a.kind || '',
      name: a.name || '', description: a.description || '', prompt: a.prompt || '',
      englishName: a.englishName || '', voice: a.voice || '', voiceAudio: a.voiceAudio || null,
      definitionRevision: a.definitionRevision || 0, referenceMode: a.referenceMode === 'text' ? 'text' : 'image',
      sources: a.sources || [], variants: a.variants || [],
      versions: versions, adopted: adopted ? { id: adopted.id, url: adopted.url } : null
    };
  }
  function normRefs(seg, assetsById) {
    const refs = [];
    for(const assetId of seg.assets || seg.refs || []){
      const a = assetsById[assetId] || {};
      const pinned = seg.versions && seg.versions[assetId];
      if(!pinned && a.referenceMode === 'text') continue;
      const versionId = pinned || a.adopted || '';
      const v = (a.versions || []).find(x => x.id === versionId);
      refs.push({
        order: refs.length + 1, assetId: assetId, assetName: a.name || assetId,
        kind: a.kind || '', versionId: versionId, versionUrl: v?.url || '',
        pinMode: pinned ? 'pinned' : 'follow'
      });
    }
    return refs;
  }
  function normOutputs(seg) {
    return (seg.outputs || []).map(o => ({
      id: o.id || '', url: o.url || '', mimeType: o.mimeType || 'video/mp4',
      mediaId: o.mediaId || '', versionId: o.versionId || '',
      prompt: o.prompt || '', refs: o.refs || [], snapshot: o.snapshot || null,
      adopted: !!seg.adopted && o.id === seg.adopted
    }));
  }
  function normSegment(ep, seg, assetsById) {
    const refs = normRefs(seg, assetsById);
    const adoptedOut = (seg.outputs || []).find(o => o.id === seg.adopted) || seg.outputs?.at(-1);
    return {
      id: seg.id || '', title: seg.title || '', seconds: seg.seconds || 0,
      span: seg.span || null, source: seg.source || '',
      prompt: seg.prompt || '',
      // 提示词快照：最近一次生成实际使用的提示词（真实项目 outputs[].prompt）
      promptSnapshot: adoptedOut?.prompt ?? seg.promptSnapshot ?? '',
      refs: refs,
      textRefs: (seg.assets || seg.refs || []).filter(id => assetsById[id]?.referenceMode === 'text' && !seg.versions?.[id])
        .map(id => ({assetId:id, name:assetsById[id].name, description:assetsById[id].description || assetsById[id].prompt || ''})),
      ambient: seg.ambient || [],
      task: seg.task || null, lastError: seg.lastError || '',
      storyboard: seg.storyboard || null,
      outputs: normOutputs(seg)
    };
  }
  function exportForC(opts) {
    opts = opts || {};
    const p = opts.project || activeProject();
    const assets = (p.assets || []).map(normAsset);
    const assetsById = {};
    (p.assets || []).forEach(a => { if (a.id) assetsById[a.id] = a; });
    const episodes = (p.episodes || []).map(ep => ({
      id: ep.id || '', title: ep.title || '', source: ep.source || (ep.segments || []).map(s => s.source).filter(Boolean).join('\n\n') || ep.synopsis || '',
      confirmed: !p.planStale && Boolean(ep.confirmed ?? p.confirmed),
      assetsConfirmed: ep.assetsConfirmed ?? null,
      segments: (ep.segments || []).map(seg => normSegment(ep, seg, assetsById))
    }));
    const tasks = [];
    (p.episodes || []).forEach(ep => (ep.segments || []).forEach(seg => {
      if (seg.task) tasks.push({
        episodeId: ep.id, segmentId: seg.id, task: seg.task,
        prompt: seg.prompt, refs: normRefs(seg, assetsById)
      });
    }));
    const data = {
      schema: 'dramab.handoff.v1',
      exportedAt: new Date().toISOString(),
      source: opts.project ? '画布剧本工作台' : source(),
      sourceText: p.source || '',
      project: {
        id: p.id || '', title: p.title || p.name || '', kind: p.kind || '',
        style: p.style || '', ratio: p.ratio || '9:16',
        rev: p.rev || 0, updated: p.updated || 0,
        confirmed: !!p.confirmed
      },
      assets: assets,
      episodes: episodes,
      tasks: tasks,
      stats: {
        assetCount: assets.length,
        episodeCount: episodes.length,
        segmentCount: episodes.reduce((n, e) => n + e.segments.length, 0),
        videoVersionCount: episodes.reduce((n, e) => n + e.segments.reduce((m, s) => m + s.outputs.length, 0), 0),
        assetVersionCount: assets.reduce((n, a) => n + a.versions.length, 0)
      }
    };
    if (opts.toC && cAdapter) cAdapter(data);
    return data;
  }

  // 单段提交输入（与 J07 一致）——给 C 的单段生成入口用
  function exportSnapshotForC(epId, segId) {
    const p = activeProject();
    const ep = (p.episodes || []).find(e => e.id === epId);
    const seg = ep?.segments?.find(s => s.id === segId);
    if (!seg) throw new Error('段落不存在：' + epId + '/' + segId);
    const assetsById = {}; (p.assets || []).forEach(a => { if (a.id) assetsById[a.id] = a; });
    const refs = normRefs(seg, assetsById);
    const snap = seg.outputs?.at(-1)?.snapshot || null;
    return {
      jobId: seg.task?.jobId || seg.jobId || '',
      purpose: 'segment-video',
      projectId: p.id, episodeId: epId, segmentId: segId,
      providerKind: seg.task?.providerKind || 'local',
      payload: {
        prompt: snap?.prompt ?? seg.prompt, seconds: seg.seconds,
        ratio: p.ratio, refs: refs
      },
      inputSnapshot: snap || { prompt: seg.prompt, refs: refs, seconds: seg.seconds, ratio: p.ratio }
    };
  }

  function download(opts) {
    const data = exportForC(opts);
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'dramab-handoff-' + (data.project.id || 'project') + '.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return data;
  }
  function broadcast(opts) {
    const data = exportForC(opts);
    global.dispatchEvent(new CustomEvent('dramab:handoff', { detail: data }));
    if (cAdapter) cAdapter(data);
    return data;
  }

  DB.bridge = {
    source, listRealProjects, useRealProject, inject, installCAdapter,
    exportForC, exportSnapshotForC, download, broadcast
  };
})(window);
