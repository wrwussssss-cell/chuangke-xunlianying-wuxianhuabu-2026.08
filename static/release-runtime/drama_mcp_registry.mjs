// Injected into the same scope as the studio. No side effects on the browser.
export const registrySource = String.raw`
const mcpLive = row => row && !row.archived && !row.deletedAt;
const mcpKind = k => ({人物:'character',角色:'character',场景:'scene',物品:'prop',道具:'prop'}[k] || k);
const mcpKey = name => String(name || '').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]+/gu,'');
function mcpCollision(a,b){
    if (a.kind!==b.kind) return '';
    const keys = x => [x.name,...(Array.isArray(x.aliases)?x.aliases:[])].map(mcpKey).filter(Boolean);
    const l=keys(a), r=keys(b);
    if (l.some(n=>r.includes(n))) return '同名或别名';
    // Near matches are candidates for review only. Never combine two identities by heuristic.
    if (a.kind!=='scene') return '';
    for (const left of l) for (const right of r) {
        const [s,t]=left.length<=right.length?[left,right]:[right,left];
        if(s.length<3 || t.length-s.length>2 || s[0]!==t[0] || !t.endsWith(s.slice(-2))) continue;
        let j=0;
        for(const c of t) if(s[j]===c) j++;
        if(j===s.length) return '疑似同一地点';
    }
    return '';
}
function checkDuplicates(p,args){
    const raw=args.result;
    if (!Array.isArray(raw?.assets)) return [];
    const cards=p.assets.filter(mcpLive);
    const conflicts=[];
    for (const row of raw.assets){
        if(!row || typeof row!=='object') continue;
        const kind=mcpKind(row.kind);
        if(row.existingAssetId){
            const card=cards.find(c=>c.id && c.id===row.existingAssetId);
            if(!card || (kind && card.kind!==kind) || raw.drop?.includes(card.id)) throw new Error('existingAssetId 无效、类型不一致或与 drop 冲突。');
            row.kind=card.kind;
            row.name=card.name;
            const repair=args.repair_segment_id || args.repairSegmentId || (args.step==='repair_segment' && args.segment_id);
            if(repair){
                row.segmentIds=[repair];
                (raw.existingAssetBindings ||= []).push({segmentId:repair,assetId:card.id});
            } else if(card.kind==='scene'){
                for(const segmentId of row.segmentIds || []) (raw.existingSceneBindings ||= []).push({segmentId,assetId:card.id});
            }
            continue;
        }
        const proposed={...row,kind};
        for (const old of cards){
            const reason=mcpCollision(proposed,old);
            if(reason && args.allow_variant!==true && row.allow_variant!==true){
                conflicts.push({name:row.name,kind,existingAssetId:old.id || null,existingName:old.name,reason});
            }
        }
        cards.push({name:row.name,kind,aliases:row.aliases});
    }
    if(conflicts.length) throw new Error('疑似重复建卡，请指定 existingAssetId，或核对独立造型后设置 allow_variant=true。同批重复请先合并。'+JSON.stringify(conflicts.slice(0,12)));
    return conflicts;
}
function buildRegistry(p,args={}){
    const result={characters:[],scenes:[],props:[],conflicts:[]};
    const groups={character:'characters',scene:'scenes',prop:'props'};
    const rows=[];
    const uses=new Map();
    const add=(id,n)=>{ if(!uses.has(id)) uses.set(id,new Set());uses.get(id).add(n); };
    const episodeNo=args.episode_id ? p.episodes.findIndex(e=>e.id===args.episode_id)+1 : args.episode;
    if(args.episode_id && !episodeNo) throw new Error('找不到指定集。');
    p.episodes.forEach((ep,i)=>{
        if(!mcpLive(ep)) return;
        for(const id of ep.assetIds || []) add(id,i+1);
        for(const seg of (ep.segments || []).filter(mcpLive)){
            for(const id of seg.assets || []) add(id,i+1);
        }
    });
    for(const a of p.assets.filter(mcpLive)){
        const group=groups[a.kind];
        if (!group || (args.kind && args.kind!==a.kind)) continue;
        const record=(p.bible?.[group] || []).find(c=>c.assetId===a.id);
        const numbers=new Set(uses.get(a.id) || []);
        for (const [idx,ep] of p.episodes.entries()){
            if(!mcpLive(ep)) continue;
            if(a.episodeId===ep.id || a.episodeIds?.includes(ep.id) || record?.episodes?.includes(ep.title)) numbers.add(idx+1);
        }
        const usedEpisodes=Array.from(numbers).sort((a,b)=>a-b);
        if(episodeNo && !numbers.has(Number(episodeNo))) continue;
        const v=activeVersion(a);
        const imageUrl=v && !v.deletedAt && !v.removed && localMedia(v.url) || '';
        const job=pendingImage(a);
        const row={id:a.id,kind:a.kind,name:a.name,aliases:[...new Set([...(a.aliases || []),...(record?.aliases || [])])],
            anchor:String(v?.appearance?.description || v?.visualDescription || a.description || record?.description || a.name || '').slice(0,220),
            firstEpisode:usedEpisodes[0] ?? null,usedEpisodes,hasAdoptedImage:!!imageUrl,
            adoptedVersionId:imageUrl?v.id:null,imageUrl,sourceKind:imageUrl?projectImageKind(v):'',
            referenceMode:a.referenceMode || 'image',pendingTask:job ? {id:job.id || null,status:job.status || 'pending'} : null};
        for(const old of rows){
            const reason=mcpCollision(row,old);
            if(reason) result.conflicts.push({ids:[old.id,a.id],reason});
        }
        result[group].push(row);
        rows.push(row);
    }
    return result;
}
function reuseImage(p,args){
    const target=p.assets.find(a=>mcpLive(a) && a.id===args.asset_id);
    if(!target || pendingImage(target)) throw new Error('目标资产不可用或正在生成图片。');
    let reuse, url;
    if(args.source_asset_id){
        const card=p.assets.find(a=>mcpLive(a) && a.id===args.source_asset_id && a.kind===target.kind);
        const image=card?.versions?.find(v=>v.id===(args.version_id || card.adopted));
        if(!image || !projectPickerImages(target).some(item=>item.assetId===card.id && item.versionId===image.id && item.url===image.url))
            throw new Error('源资产版本不可用或类型不匹配，请重新读取总表。');
        reuse={card,image};url=image.url;
    } else {
        // Only populated by the authenticated library lookup in the MCP server.
        url=args._library_url;
    }
    if(!localMedia(url)) throw new Error('只能复用画布中的有效本地图片。');
    const id=addVersion(url,target,'library',undefined,reuse);
    const revised=project.assets.find(a=>a.id===target.id);
    const version=revised.versions.find(v=>v.id===id);
    const issue=characterVersionIssue(revised,version);
    if(issue || (revised.storyEvidence && !imageMatchesStyle(version,revised))) throw new Error(issue || '不能采用该历史证据图。');
    if(revised.adopted!==id || revised.referenceMode==='text' || !imageMatchesStyle(version,revised))
        withAsset({...revised,adopted:id,referenceMode:'image',adoptedStyleOverride:project.style});
    return {asset_id:target.id,version_id:id,sourceKind:projectImageKind(version),imageUrl:url};
}
`;
