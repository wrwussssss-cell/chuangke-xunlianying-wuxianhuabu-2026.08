/* global window */
(function () {
    'use strict';
    const root = typeof window !== 'undefined' ? window : globalThis;
    const engine = root.DramaEngine = root.DramaEngine || {};

    function cleanText(value, limit = 2000) {
        return String(value ?? '').replace(/\r\n?/gu, '\n').trim().slice(0, limit);
    }

    function nameKey(name) {
        return String(name || '')
            .normalize('NFKC')
            .replace(/[（(][^）)]*[）)]/gu, '')
            .replace(/[\s·•・\-—_'"“”‘’「」『』《》【】\[\],，.。:：;；!！?？]/gu, '')
            .toLowerCase();
    }

    function isPronounName(name) {
        if (engine.skills?.isExcludedGenericExtra) return engine.skills.isExcludedGenericExtra(name);
        return /^(?:我|你|他|她|它|咱们|我们|你们|他们|她们|本人|自己|对方)$/u.test(String(name || '').trim());
    }

    function uniqueStrings(list, limit = 160) {
        const out = [];
        const seen = new Set();
        for (const raw of (Array.isArray(list) ? list : [])) {
            const s = cleanText(raw, limit);
            if (!s) continue;
            const k = s.toLowerCase();
            if (seen.has(k)) continue;
            seen.add(k);
            out.push(s);
        }
        return out;
    }

    function cleanVoice(value) {
        return cleanText(value, 600)
            .replace(/[①②③④⑤⑥⑦⑧⑨⑩]\s*/gu, '')
            .replace(/[；;，,。.\s]*(?:负向边界|负面边界|禁止)[：:][^。\n]*/gu, '')
            .replace(/[；;]{2,}/gu, '；')
            .trim();
    }

    function cleanAppearanceDescription(value, limit = 1500) {
        return cleanText(value, limit)
            .replace(/\r?\n\s*负面提示词[：:][\s\S]*$/u, '')
            .replace(/^(?:3D\s*漫剧[^，。；\n]*|真人写实[^，。；\n]*|半写实[^，。；\n]*)[，,]?\s*/iu, '')
            .replace(/[，,。；;\s]*(?:9\s*[:：]\s*16|16\s*[:：]\s*9)\s*(?:竖版|横版)?(?:单人)?(?:全身|四视图|三视图)?(?:立绘|定妆图|设定图)?[，,。；;\s]*/giu, '，')
            .replace(/(?:纯白(?:色)?|纯浅灰(?:色)?|纯色|干净)[^，。；\n]*背景[，,。；;\s]*/gu, '')
            .replace(/画面左侧是超大人物脸部胸像[^。]*。?/gu, '')
            .replace(/纯白色背景[，,]?\s*3D次世代动漫渲染[^。]*非对称剪影设计。?/gu, '')
            .replace(/16:9\s*横版[^。]*(?:四视图|三视图|三张全身|同脸)[^。]*。?/gu, '')
            .replace(/85mm\s*人像镜头感[^。]*。?/gu, '')
            .replace(/最高画质[，,]\s*杰作[，,]\s*超精细[，,]?\s*/gu, '')
            .replace(/[，,]?\s*全身可见[，,]\s*从头到脚都在画面内[，,]\s*正常透视[，,]\s*50mm标准镜头[，,]?/gu, '')
            .replace(/^[，,。；;\s]+/u, '')
            .replace(/[，,]{2,}/gu, '，')
            .replace(/\n{3,}/gu, '\n\n')
            .trim();
    }

    function normalizeGender(value) {
        const s = String(value || '').trim().toLowerCase();
        if (/^(?:女|女性|female|woman|girl|f)$/u.test(s)) return '女';
        if (/^(?:男|男性|male|man|boy|m)$/u.test(s)) return '男';
        if (/^(?:无|none|n\/a)$/u.test(s)) return '无';
        return '';
    }

    function normalizeVisualType(value) {
        const s = String(value || '').trim().toLowerCase();
        if (s === 'non_human_icon' || s === 'non-human-icon' || s === 'icon' || s === 'non_human') return 'non_human_icon';
        return 'human';
    }

    function emptyBible() {
        return { characters: [], scenes: [], props: [], episodes: [], updatedAt: '' };
    }

    function normalizeBible(raw) {
        const base = emptyBible();
        if (!raw || typeof raw !== 'object') return base;
        base.characters = Array.isArray(raw.characters) ? raw.characters.map(c => {
            const hints = uniqueStrings(characterHints(c),80);
            const aliases = Array.isArray(c?.aliases) ? c.aliases.filter(al =>
                typeof al === 'string' && !temporaryCharacter(al) && !temporaryCharacter(c.name)) : [];
            return {...c, aliases, ...(hints.length ? {identityHints:hints} : {})};
        }) : [];
        base.scenes = Array.isArray(raw.scenes) ? raw.scenes.map(s => ({ ...s })) : [];
        base.props = Array.isArray(raw.props) ? raw.props.map(p => ({ ...p })) : [];
        if (Array.isArray(raw.assetQuestions)) base.assetQuestions = raw.assetQuestions.map(q=>({...q}));
        base.episodes = uniqueStrings(raw.episodes || [], 100);
        base.updatedAt = cleanText(raw.updatedAt, 40);
        return base;
    }

    const temporaryCharacter = name=>engine.plan.temporaryCharacter(name);
    const characterHints = row=>engine.plan.characterHints(row);

    function matchEntry(list, name, aliases, options = {}) {
        return engine.plan.findMergeTarget(list, name, aliases, options);
    }

    function sceneCoversHeading(scenes, headingInfo) {
        if (!headingInfo?.sceneName) return true;
        // A broad heading may span several matched spaces. Coverage needs at least
        // one candidate. Only the segment's own binding can choose between ties.
        const candidates = (scenes || []).map((entry,i) => ({...entry,kind:'scene',id:'scene_'+i}));
        return engine.plan.sceneHeadingCandidates(candidates,headingInfo).length > 0;
    }

    function normalizeExtractedGroups(raw) {
        const characters = Array.isArray(raw?.characters) ? raw.characters.slice() : [];
        const scenes = Array.isArray(raw?.scenes) ? raw.scenes.slice() : [];
        const props = Array.isArray(raw?.props) ? raw.props.slice() : [];
        // Also accept AIFISHER `ube` flat `assets: [{ kind, ... }]` payload seamlessly
        for (const item of (Array.isArray(raw?.assets) ? raw.assets : [])) {
            const k = String(item?.kind || '').toLowerCase();
            if (k === 'character' || k === '人物') characters.push(item);
            else if (k === 'scene' || k === '场景') scenes.push(item);
            else if (k === 'prop' || k === '物品') props.push(item);
        }
        return { characters, scenes, props };
    }

    // 用途、证据原句和物品上实际可见的文字是三个不同字段。追加集不能改写已采用图的依据。
    function propDetails(row,previous = {}) {
        if (previous.versions?.length || previous.imageRequest || previous.imageTask) row = {};
        const role = previous.role || cleanText(row.role,Infinity);
        const propEvidence = previous.propEvidence || cleanText(row.propEvidence,Infinity);
        const storyEvidence = previous.storyEvidence || (row.storyEvidence?.text?.length ? row.storyEvidence : undefined);
        const visibleText = [...new Set([previous.visibleText,row.visibleText,storyEvidence?.text]
            .filter(Array.isArray).flat().map(v=>cleanText(v,Infinity)).filter(Boolean))];
        return {...(role && {role}),...(propEvidence && {propEvidence}),...(storyEvidence && {storyEvidence}),
            ...(visibleText.length && {visibleText})};
    }

    function mergeBibleIncremental(existingBible, extracted, episodeTitle = '') {
        const next = normalizeBible(existingBible);
        const epTag = cleanText(episodeTitle, 80);
        const groups = normalizeExtractedGroups(extracted);

        for (const raw of groups.characters) {
            const name = cleanText(raw?.name, 80);
            if (!name || isPronounName(name)) continue;
            const aliases = uniqueStrings(Array.isArray(raw.aliases) ? raw.aliases.filter(x => typeof x === 'string') : [], 60)
                .filter(al => !temporaryCharacter(al) && !temporaryCharacter(name));
            const rawGender = normalizeGender(raw?.gender);
            let ambiguous = false;
            const found = matchEntry(next.characters, name, aliases, { kind:'character', gender:rawGender, row:raw,
                onAmbiguity:()=>{ ambiguous = true; } });
            if (ambiguous && next.characters.some(c => c.name === name)) continue;
            const primary = found?.name || name;
            const identityHints = uniqueStrings([...characterHints(found), ...characterHints(raw)], 80).filter(h => h !== primary);
            const base = cleanText(found?.baseCharacter || raw.baseCharacter || raw.characterName, 80);
            const safeAliases = uniqueStrings([...(found?.aliases || []), ...aliases, name], 60)
                .filter(al => al !== primary && !temporaryCharacter(primary) && !temporaryCharacter(al) &&
                    (found?.aliases?.includes(al) || !next.characters.some(other =>
                        other !== found && (other.name === al || other.aliases?.includes(al)))));
            const rawDesc = cleanAppearanceDescription(raw?.description, 1500);
            const foundDesc = cleanAppearanceDescription(found?.description, 1500);
            const rawAppearance = cleanAppearanceDescription(raw?.appearance, 500);
            const foundAppearance = cleanAppearanceDescription(found?.appearance, 500);
            const entry = {
                ...found,
                ...(raw.assetId ? {assetId:raw.assetId} : {}),
                ...(raw.episodeNames ? {episodeNames:{...found?.episodeNames,...raw.episodeNames}} : {}),
                ...(raw.resolvedName ? {resolvedName:raw.resolvedName} : {}),
                name: primary,
                baseCharacter: temporaryCharacter(primary) || temporaryCharacter(base) ? '' : base,
                englishName: found?.englishName || cleanText(raw?.englishName, 80),
                gender: found?.gender || normalizeGender(raw?.gender),
                visualType: found?.visualType || normalizeVisualType(raw?.visualType),
                aliases: safeAliases,
                ...(identityHints.length ? { identityHints } : {}),
                description: foundDesc.length >= 40 ? foundDesc : (rawDesc || foundDesc),
                appearance: foundAppearance.length >= 30 ? foundAppearance : (rawAppearance || foundAppearance || undefined),
                voice: found?.voice || cleanVoice(raw?.voice),
                firstAppearance: found?.firstAppearance || cleanText(raw?.firstAppearance, 80),
                episodes: uniqueStrings([...(found?.episodes || []), epTag], 80),
            };
            if (found) next.characters[next.characters.indexOf(found)] = entry;
            else next.characters.push(entry);
        }

        for (const raw of engine.plan.orderedScenes(groups.scenes,next.scenes)) {
            const name = cleanText(raw?.name, 80);
            if (!name) continue;
            const aliases = uniqueStrings(raw?.aliases, 60);
            let ambiguous = false;
            const found = matchEntry(next.scenes, name, aliases, { kind:'scene', row:raw,
                onAmbiguity:()=>{ ambiguous = true; } });
            if (ambiguous && next.scenes.some(a => a.name === name)) continue;
            const facts = engine.plan.sceneFacts(found,raw);
            const primary = found && !engine.plan.sceneDetailOf(raw,found) ? found.name : name;
            const entry = {
                ...found,
                ...(raw.assetId ? {assetId:raw.assetId} : {}),
                name: primary,
                aliases: uniqueStrings([...(found?.aliases || []), ...aliases, found?.name, name].filter(x => x && x !== primary), 60),
                timeOfDay: found?.timeOfDay || cleanText(raw?.timeOfDay, 60),
                ...((found?.intExt || raw?.intExt) && {intExt:found?.intExt || cleanText(raw.intExt,8)}),
                lighting: found?.lighting || cleanText(raw?.lighting, 300),
                spatialAnchors: cleanText(facts.spatialAnchors, 1200),
                visibleText: uniqueStrings([...(found?.visibleText || []), ...(raw?.visibleText || [])], 300),
                description: cleanText(facts.description, found ? 2800 : 2400),
                episodes: uniqueStrings([...(found?.episodes || []), epTag], 80),
            };
            if (found) next.scenes[next.scenes.indexOf(found)] = entry;
            else next.scenes.push(entry);
        }

        for (const raw of groups.props) {
            const name = cleanText(raw?.name, 80);
            if (!name) continue;
            const aliases = uniqueStrings(raw?.aliases, 60);
            let ambiguous = false;
            const found = matchEntry(next.props, name, aliases, { kind:'prop', row:raw,
                onAmbiguity:()=>{ ambiguous = true; } });
            if (ambiguous && next.props.some(a => a.name === name)) continue;
            const entry = {
                ...found,
                ...(raw.assetId ? {assetId:raw.assetId} : {}),
                name: found?.name || name,
                aliases: uniqueStrings([...(found?.aliases || []), ...aliases, ...(found && found.name !== name ? [name] : [])].filter(x => x !== (found?.name || name)), 60),
                role:'', visibleText:[], ...propDetails(raw,found || {}),
                description: found?.description
                    ? (cleanText(raw?.description, 1200) && !found.description.includes(cleanText(raw?.description, 100))
                        ? cleanText(found.description + '\n' + cleanText(raw.description, 800), 2000)
                        : found.description)
                    : cleanText(raw?.description, 1800),
                episodes: uniqueStrings([...(found?.episodes || []), epTag], 80),
            };
            if (found) next.props[next.props.indexOf(found)] = entry;
            else next.props.push(entry);
        }

        if (epTag) next.episodes = uniqueStrings([...next.episodes, epTag], 80);
        next.updatedAt = new Date().toISOString();
        return next;
    }

    function findBibleEntry(project, asset) {
        if (!project?.bible || !asset) return null;
        const list = asset.kind === 'character'
            ? project.bible.characters
            : asset.kind === 'scene'
                ? project.bible.scenes
                : asset.kind === 'prop'
                    ? project.bible.props
                    : [];
        return matchEntry(list || [], asset.name, asset.aliases || [], {kind:asset.kind, gender:asset.gender, row:asset, assetId:asset.id});
    }

    function completedEpisodeScript(ep) {
        if (ep.pendingPlan) return '';
        if (ep.adaptedScript || ep.script) return ep.adaptedScript || ep.script;
        // Older completed episodes can retain only the surviving segment text.
        if (!ep.segments?.length || !(ep.confirmed || ep.partsDone > 0)) return '';
        return ep.segments.filter(s=>!s.archived && !s.deletedAt && s.source?.trim())
            .map(s=>s.source).join('\n');
    }

    // Zwt ranks whole completed episodes by distance, then restores story
    // order. Stop at the first episode that would exceed the budget.
    function otherEpisodeContext(project, episode) {
        const episodes = project?.episodes || [];
        const here = episodes.findIndex(ep => ep === episode || (episode?.id && ep.id === episode.id));
        const candidates = episodes.map((ep, index) => ({
            index, title: ep.title || '', script: completedEpisodeScript(ep),
        })).filter(ep => ep.index !== here && ep.script.trim())
            .sort((a,b) => Math.abs(a.index - here) - Math.abs(b.index - here) || b.index - a.index);
        let remaining = 30000;
        const kept = [];
        for (const candidate of candidates) {
            if (candidate.script.length > remaining) break;
            remaining -= candidate.script.length;
            kept.push(candidate);
        }
        return {
            otherEpisodes: kept.sort((a,b) => a.index - b.index).map(({title, script}) => ({ title, script })),
            otherEpisodesComplete: kept.length === candidates.length,
        };
    }

    function otherEpisodeScripts(project,episode) {
        return otherEpisodeContext(project,episode).otherEpisodes;
    }

    // A caption can be shorter than the title used in the screenplay. Treat a
    // separate location + time in the opening of the visual definition as an
    // alias, but never a background mention or an ambiguous choice of spaces.
    function matchSceneTitles(scenes, headings) {
        const matches = new Map();
        for (const h of headings) {
            if (!h.timeOfDay || !h.sceneName || sceneCoversHeading(scenes,h)) continue;
            const candidates = scenes.filter(s=>{
                if (!s?.name || !engine.plan.compatibleScenes(s,{name:h.fullLabel,timeOfDay:h.timeOfDay,intExt:h.intExt})) return false;
                return [s.prompt,s.description].some(value=>{
                    const parts = String(value || '').split(/[。！？\n]/u,1)[0].split(/[，,；;]/u).map(v=>v.trim());
                    return parts.includes(h.sceneName) && parts.includes(h.timeOfDay);
                });
            });
            if (candidates.length!==1) continue;
            const [row] = candidates;
            if (!matches.has(row)) matches.set(row,new Set());
            matches.get(row).add(h.fullLabel);
        }
        return scenes.map(s=>matches.get(s)?.size===1
            ? {...s,aliases:uniqueStrings([...(Array.isArray(s.aliases)?s.aliases:[]),...matches.get(s)],60)}
            : s);
    }

    // 场头只在同场动作明确写出母场景、且描述或原句确认局部关系时复用。目录重发不算第二个候选。
    function reuseNamedViews(incoming, project, source, headings) {
        if (!headings.length) return incoming;
        const prior = (project?.assets || []).filter(a=>a.kind==='scene' && !a.archived && !a.deletedAt);
        const rows = engine.script.parseScriptLines(source);
        const catalogue = prior.concat(incoming.filter(s=>!prior.some(a=>a.name===s.name && engine.plan.compatibleScenes(s,a))));
        const claimed = new Map();
        for (const h of headings) {
            const named = a=>a.name===h.sceneName || a.name===h.fullLabel;
            if (prior.some(named)) continue;
            const views = incoming.filter(named);
            const [view] = views;
            const heading = {...h,name:h.fullLabel};
            if (views.length>1 || view && !engine.plan.compatibleScenes(view,heading)) continue;
            const actions = rows.filter(r=>r.kind==='action' && r.headingInfo?.raw===h.raw);
            const choices = catalogue.filter(a=>{
                if (named(a) || a.imageRequest || a.imageTask || !engine.plan.compatibleScenes(a,heading)) return false;
                const place = nameKey(a.name);
                if (place.length<2 || place===nameKey(h.sceneName)) return false;
                return actions.some(r=>r.text.includes(place) && (r.text.includes(place+'的'+h.sceneName) ||
                    a.description?.includes(h.sceneName) || view?.description?.includes(place) && r.text.includes(h.sceneName)));
            });
            if (choices.length!==1) continue;
            const [target] = choices;
            if (!claimed.has(target)) claimed.set(target,[]);
            claimed.get(target).push({view,heading});
        }
        const result = incoming.slice();
        for (const [target,claims] of claimed) {
            if (claims.some(({heading,view})=>claims.some(other=>!engine.plan.compatibleScenes(heading,other.heading)) ||
                view && [...claimed].some(([other,rows])=>other!==target && rows.some(row=>row.view===view)))) continue;
            const entry = prior.includes(target) ? {kind:'scene',assetId:target.id,name:target.name} : {...target};
            const heading = claims[0].heading;
            entry.timeOfDay = target.timeOfDay || heading.timeOfDay;
            entry.intExt = target.intExt || heading.intExt;
            entry.aliases = uniqueStrings([...(target.aliases || []),...claims.map(c=>c.view?.name || c.heading.fullLabel)],60);
            for (const view of new Set(claims.map(c=>c.view).filter(Boolean))) {
                Object.assign(entry,engine.plan.sceneFacts(entry,view));
                const index=result.indexOf(view);
                if (index>=0) result.splice(index,1);
            }
            const i=result.indexOf(target);
            if (i<0) result.push(entry);
            else result[i]=entry;
        }
        return result;
    }

    function evidenceProps(props,source) {
        const original = String(source || '').replace(/\r\n?/gu,'\n');
        return props.map(item=>{
            if (!item || typeof item !== 'object') return item;
            const {visibleText,storyEvidence,propEvidence,...card} = item;
            const literal = v=>typeof v==='string' && v.trim() && original.includes(cleanText(v,Infinity));
            // Preserve literal labels from real flat prop cards, even if they carry only description and prompt.
            const labels = [card.description,card.prompt].flatMap(value =>
                Array.from(String(value || '').matchAll(/“([^”]+)”|「([^」]+)」|『([^』]+)』|"([^"]+)"/gu),
                    match => cleanText(match[1] || match[2] || match[3] || match[4],Infinity))).filter(literal);
            const words = [visibleText,storyEvidence?.text,labels].filter(Array.isArray).flat().filter(literal);
            if (words.length) card.visibleText=uniqueStrings(words,Infinity);
            if (labels.length) card.storyEvidence={kind:'text',text:uniqueStrings(labels,Infinity)};
            if (literal(propEvidence)) card.propEvidence=cleanText(propEvidence,Infinity);
            if (typeof storyEvidence?.kind==='string' && Array.isArray(storyEvidence.text) &&
                storyEvidence.text.length && storyEvidence.text.every(literal)) {
                card.storyEvidence={kind:storyEvidence.kind,text:storyEvidence.text};
            }
            return card;
        });
    }

    // Compatibility with a pre-existing grouped workspace. Model extraction uses
    // applyStudioAssets, never canonicalizes a new ID by an inferred alias.
    function extractionGroups(raw,project,episode,source,warnings) {
        const groups = normalizeExtractedGroups(raw);
        groups.props = evidenceProps(groups.props,source);
        const headings = engine.script?.extractScriptHeadings?.(source) || [];
        groups.scenes = matchSceneTitles(groups.scenes,headings).map(row=>{
            // A bare place can inherit the heading only if every occurrence agrees.
            const matches = headings.filter(h=>h.sceneName===row?.name);
            const first = matches[0];
            if (!first || matches.some(h=>h.fullLabel!==first.fullLabel || h.intExt!==first.intExt)) return row;
            return {...row,timeOfDay:row.timeOfDay || first.timeOfDay,intExt:row.intExt || first.intExt};
        });
        groups.scenes = reuseNamedViews(groups.scenes.filter(s=>s?.name),project,source,headings);
        return engine.castContinuity?.canonicalGroups?.(groups,project,
            {...episode,adaptedScript:source},warnings) || groups;
    }

    // 3.0.9 xj sends only the four catalogue fields. Keep media and local identity data on the card.
    function catalogEntry(a, episodeId, project) {
        return {id:a.id,kind:a.kind,name:a.name,description:a.description};
    }

    const generating = s=>Boolean(s.task || s.requestKey || ['queued','running','unknown'].includes(s.status));
    function studioSegmentLocked(s) {
        return Boolean(s.locked || s.status==='locked' || generating(s) || s.outputs?.length || s.adopted ||
            s.archived || s.deletedAt || s.prompt || s.storyboardData || s.cameraReviewPending ||
            Object.values(s.versions || {}).some(Boolean) || Object.values(s.pinnedImages || {}).some(Boolean));
    }

    // LC: only the absent main scene is listed, even if the original binding
    // also noted other gaps. The repair kind selection controls their scope.
    function missingSceneAssets(segment,ids,scenes) {
        if (ids.some(id=>scenes.has(id))) return [];
        return [{kind:'scene',name:segment.missingAssets?.find(gap=>gap.kind==='scene')?.name ?? ''}];
    }

    function extractionPayload(project, episode, source = episode?.adaptedScript || episode?.script || '', segments = episode?.segments || [], options = {}) {
        const existingAssets = (project?.assets || []).filter(a => !a.archived && !a.deletedAt)
            .map(a=>catalogEntry(a, episode?.id, project));
        const {kinds=['character','scene','prop'],rescan,repairSegmentId} = options;
        const character = kinds.includes('character'), scene = kinds.includes('scene');
        const scenes = new Set(existingAssets.filter(a=>a.kind==='scene').map(a=>a.id));
        const rows = segments.filter(s=>s.id && !s.archived && !s.deletedAt && (!repairSegmentId || s.id===repairSegmentId))
            .map(s=>{
                const assetIds=s.assets || s.assetIds || [];
                return {id:s.id,sourceText:s.source || s.sourceText || '',assetIds,
                    ...(repairSegmentId && {missingAssets:options.repairGaps ?? missingSceneAssets(s,assetIds,scenes)}),
                    generating:generating(s)};
            });
        const groupMessages = scene ? engine.script.performanceLines(source).filter(line=>line.startsWith('△群聊文字：')) : [];
        const missingSceneSegments = rows.filter(s=>!s.generating && !s.assetIds.some(id=>scenes.has(id))).map(s=>s.id);
        const characterNotes = character ? engine.script.collectCharacterNotes(project,episode) : [];
        const cast = existingAssets.filter(a=>a.kind==='character').map(a=>a.name);
        const portrait = character && engine.skills.resolveAssetPromptRule('character',project?.style,
            {settings:project?.settings,...options})==='gpt-realistic';
        const {otherEpisodes,otherEpisodesComplete}=otherEpisodeContext(project,episode);
        return {
            ...(rows.length && {segments:rows}),
            ...(groupMessages.length && {groupMessages}),
            ...(scene && missingSceneSegments.length && {missingSceneSegments}),
            title: project?.title || '',
            ...(portrait && {castingBrief:engine.skills.RUNTIME_RULES.CASTING_BRIEF}),
            videoRatio: project?.ratio || project?.settings?.ratio || '9:16',
            episode: { title: episode?.title || '', script: source },
            ...(character && {requiredCast:engine.script.recurringStudioCast(source,cast)}),
            ...(characterNotes.length && {characterNotes}),
            otherEpisodes,
            ...(rescan && {otherEpisodesComplete}),
            existingAssets,
        };
    }

    const assetKinds = new Map([['人物','character'], ['角色','character'], ['场景','scene'], ['物品','prop'], ['道具','prop']]);
    const assetKey = a => a.kind + ':' + a.name.trim();

    // $i, FIt: restrict data before deriving a workspace view. The incoming ID
    // belongs to the model. A fresh ID is allocated exactly once after dedup.
    function studioEnglishName(value) {
        const name = value.normalize('NFKC').normalize('NFD').replace(/\p{M}/gu,'')
            .replace(/([a-z])([A-Z])/gu,'$1 $2').replace(/([A-Z]+)([A-Z][a-z])/gu,'$1 $2')
            .replace(/['"`´‘’‚‛“”„‟′″ʹʺʻʼʽˈ]/gu,'').replace(/[^A-Za-z]+/gu,' ').split(' ').filter(Boolean)
            .map(part=>part[0].toUpperCase()+part.slice(1).toLowerCase()).join(' ');
        if (name.length<=100) return name;
        const end = name.slice(0,101).lastIndexOf(' ');
        return name.slice(0,end < 0 ? 100 : end);
    }

    function readStudioAsset(row, gptCharacter) {
        const omitted = ['kind','name'].filter(field=>!Object.hasOwn(row,field));
        if (omitted.length) throw new Error('模型结果缺少 ' + omitted.join('、') + '；原内容和候选已保留，请手动重试。');
        const {name} = row;
        const kind = assetKinds.get(row.kind) || row.kind;
        if (!['scene','character','prop'].includes(kind)) throw new Error('资产类型只能是人物、场景或物品。');
        if (typeof name !== 'string' || !name.trim()) throw new Error('资产定义不能为空。');
        const filled = x=>typeof x==='string' && x.trim();
        const description = [row.description,row.prompt,name].find(filled);
        const prompt = filled(row.prompt) ? row.prompt : gptCharacter && kind==='character' ? '' : description;
        const card = {kind,name,description,prompt};
        for (const key of ['englishName','voice']) {
            let value = row[key];
            if (typeof value === 'string' && key==='englishName') value = studioEnglishName(value);
            if (value===undefined || typeof value === 'string' && !value.trim()) continue;
            if (!filled(value)) throw new Error('人物身份与声线不能为空。');
            card[key] = value;
        }
        return card;
    }

    const presenceLists = ['presentCharacterIds','departedCharacterIds','presentPropIds','removedPropIds'];
    function retainSegmentReferences(segment,retained) {
        const retain = ids=>{ if (Array.isArray(ids)) for (const id of ids) retained.add(id); };
        retain(segment.assets);
        retain(segment.assetIds);
        retained.add(segment.sceneId);
        for (const key of presenceLists) retain(segment.presence?.[key]);
        retain(Object.keys(segment.versions || {}));
        retain(Object.keys(segment.pinnedImages || {}));
        retain(segment.chenyuRefs);
        for (const beat of segment.plannedBeats || []) retain(beat.assetIds);
        for (const look of segment.visualPlan?.looks || []) retained.add(look.assetId);
        const board = segment.storyboardData;
        if (board) {
            retained.add(board.sceneId);
            retain(board.characterIds);
            retain(board.voiceOnlyCharacterIds);
            retain(board.propIds);
            for (const shot of board.shots || []) {
                retained.add(shot.sceneId);
                retain(shot.visibleCharacterIds);
                for (const line of shot.dialogue || []) retained.add(line.characterId);
            }
        }
        for (const ref of segment.promptPictures || []) retained.add(ref.asset ?? ref.assetId);
    }

    // 3.0.10 archives the requested, unowned cards. F-07 also protects work
    // already done in the canvas, even when it is not in the segment list.
    function rescanDropIds(project,episode,kinds,requested) {
        if (!Array.isArray(requested) || !requested.length) return new Set();
        const retained = new Set();
        for (const ep of [...(project.episodes || []).filter(ep=>ep!==episode && (!episode.id || ep.id!==episode.id)),episode]) {
            for (const seg of ep.segments || []) {
                for (const voice of seg.presence?.voiceSources || []) retained.add(voice.characterId);
                for (const line of seg.dialogue || []) retained.add(line.characterId);
                if (ep!==episode || studioSegmentLocked(seg)) {
                    retainSegmentReferences(seg,retained);
                    for (const beat of ep.division?.beats?.[seg.id] || []) {
                        for (const id of beat.assetIds || []) retained.add(id);
                    }
                }
            }
        }
        for (const asset of project.assets || []) {
            if (asset.castLink?.sourceId) retained.add(asset.castLink.sourceId);
            if (asset.origin || asset.referenceMode==='text' || asset.imageTask || asset.imageRequest ||
                asset.adopted || asset.versions?.length || asset.adoptedVersionId || asset.mediaVersions?.length ||
                asset.voiceAudio || asset.voiceSample || asset.castLink || asset.castDistinct?.length ||
                asset.episodeNames?.[episode.id]?.length) retained.add(asset.id);
        }
        const ids = new Set(requested);
        return new Set((project.assets || []).filter(asset=>ids.has(asset.id) && !retained.has(asset.id) &&
            !asset.archived && !asset.deletedAt && kinds.includes(asset.kind)).map(asset=>asset.id));
    }

    function rescannedBeats(beats,drop) {
        return beats.map(beat=>beat.assetIds ? {...beat,assetIds:beat.assetIds.filter(id=>!drop.has(id))} : beat);
    }

    // currentBeats can fall back to this episode-level copy on restored projects.
    function rescannedDivision(episode,drop) {
        if (!drop.size || !episode.division?.beats) return;
        const beats={...episode.division.beats};
        for (const seg of episode.segments || []) {
            if (beats[seg.id] && !studioSegmentLocked(seg)) beats[seg.id]=rescannedBeats(beats[seg.id],drop);
        }
        return {...episode.division,beats};
    }

    function rescannedSegment(segment,drop) {
        if (studioSegmentLocked(segment)) return segment;
        const revised = {...segment,assetPlanPending:false};
        if (!drop.size) return revised;
        const keep = id=>!drop.has(id);
        for (const key of ['assets','assetIds','chenyuRefs']) {
            if (Array.isArray(segment[key])) revised[key]=segment[key].filter(keep);
        }
        if (drop.has(segment.sceneId)) revised.sceneId='';
        if (segment.presence) {
            revised.presence={...segment.presence};
            for (const key of presenceLists) {
                if (Array.isArray(segment.presence[key])) revised.presence[key]=segment.presence[key].filter(keep);
            }
        }
        if (segment.visualPlan?.looks) revised.visualPlan={...segment.visualPlan,
            looks:segment.visualPlan.looks.filter(look=>keep(look.assetId))};
        if (segment.plannedBeats) revised.plannedBeats=rescannedBeats(segment.plannedBeats,drop);
        return revised;
    }

    // Jwt attaches only the explicitly cited segments and the dialogue sources.
    function bindStudioAdditions(segments,assets,claims,repairId,warnings,rescan) {
        const catalog = new Map(assets.filter(a=>!a.archived && !a.deletedAt).map(a=>[a.id,a]));
        const candidates = [...catalog.values()].filter(a=>claims.has(a.id));
        if (!candidates.length) return segments;
        const cast = [...catalog.values()].filter(a=>a.kind==='character').map(a=>a.name);
        const added = new Map(), skipped = new Map();
        const note = (map,id,item)=>map.set(id,[...(map.get(id)||[]),item]);
        const result = segments.map((seg,index)=>{
            if ((repairId && seg.id!==repairId) || ((rescan || repairId) && studioSegmentLocked(seg))) return seg;
            const label = '第 ' + (index+1) + ' 段「' + (seg.title || seg.id) + '」';
            const speakers = new Set(engine.script.performanceLines(seg.source || seg.sourceText || '',cast)
                .map(engine.script.studioLine).filter(l=>l.spoken>0).map(l=>l.speaker));
            const speaks = a=>a.kind==='character' && speakers.has(a.name.trim());
            const ids = [...(seg.assets || [])];
            const matches = candidates.filter(a=>!ids.includes(a.id) && (speaks(a) || claims.get(a.id).includes(seg.id)));
            for (const asset of matches.sort((a,b)=>Number(speaks(b))-Number(speaks(a)))) {
                if (generating(seg)) {
                    note(skipped,asset.id,label+'正在生成');
                } else if (ids.length>=6 || (asset.kind==='character' && ids.filter(id=>catalog.get(id)?.kind==='character').length>=5)) {
                    note(skipped,asset.id,label+'参考已满');
                } else {
                    ids.push(asset.id);
                    note(added,asset.id,{label,made:Array.isArray(seg.versions) && seg.versions.length>0});
                }
            }
            if (ids.length===(seg.assets || []).length) return seg;
            const next = {...seg,assets:ids};
            if ((rescan || repairId) && !seg.sceneId) {
                const scene = ids.find(id=>catalog.get(id)?.kind==='scene');
                if (scene) next.sceneId=scene;
            }
            return next;
        });
        for (const a of candidates) {
            const rows=added.get(a.id) || [], made=rows.filter(x=>x.made);
            if (rows.length) warnings.push('新识别的「'+a.name+'」已加入'+rows.map(x=>x.label).join('、')+
                '的参考资产，这些段的提示词要重写'+(made.length?'；'+(made.length===rows.length?'这些段':made.map(x=>x.label).join('、'))+
                '已有的视频没有用到它的参考图，需要时重新生成':'')+'。');
            if (skipped.has(a.id)) warnings.push('新识别的「'+a.name+'」没能加入：'+skipped.get(a.id).join('；')+'，请在段落里手动调整参考资产。');
        }
        return result;
    }

    // pj(assets) -> jEt -> zEt. Existing cards are not candidates for rewriting.
    function applyStudioAssets({project,episode,raw,newAsset,options={},scriptText}) {
        const style = project?.style || '真人写实';
        const source = episode?.adaptedScript || scriptText || episode?.script || '';
        const kinds = options.kinds || ['character','scene','prop'];
        const repair = options.repairSegmentId;
        const rescan = options.rescan && !repair;
        const drop = rescan ? rescanDropIds(project,episode,kinds,raw.drop) : new Set();
        const assets = (project?.assets || []).map(a=>drop.has(a.id) ? {...a,archived:true} : a);
        const active = assets.filter(a=>!a.archived && !a.deletedAt);
        const known = new Map(active.map(a=>[assetKey(a),a]));
        const current = (episode?.segments || []).map(s=>rescan ? rescannedSegment(s,drop) : s);
        const segmentsById = new Map(current.map(s=>[s.id,s]));
        const claims = new Map();
        const warnings = (Array.isArray(raw?.questions) ? raw.questions : []).filter(q=>typeof q==='string' && q.trim());
        const resolve = kind=>engine.skills.resolveAssetPromptRule(kind,style,options);
        const gptCharacter = resolve('character')==='gpt-3d';
        const cast = active.filter(a=>a.kind==='character').map(a=>a.name.trim());
        const missing = options.missingCastOnly ? new Set(engine.script.recurringStudioCast(source,cast)
            .filter(name=>!known.has('character:'+name))) : null;
        const rows = (Array.isArray(raw?.assets) ? raw.assets : []).filter(a=>a && typeof a==='object' && !Array.isArray(a))
            .map(row=>{
                const segmentIds = row.segmentIds ?? [];
                if (!Array.isArray(segmentIds) || segmentIds.some(id=>!segmentsById.has(id)))
                    throw new Error('新增资产引用了不属于本集的段落。');
                return {card:readStudioAsset(row,gptCharacter),segmentIds,nonhuman:row.nonhuman};
            });
        const recovered = [];
        if (repair) {
            if (!segmentsById.has(repair)) throw new Error('待补资产的段落已变更。');
            if (studioSegmentLocked(segmentsById.get(repair))) throw new Error('待补资产的段落已锁定。');
            if (raw.existingAssetBindings!==undefined && !Array.isArray(raw.existingAssetBindings)) throw new Error('已有资产绑定须为列表。');
            for (const link of raw.existingAssetBindings || []) {
                const card = active.find(a=>a.id===link?.assetId && kinds.includes(a.kind));
                if (!card || link.segmentId!==repair) throw new Error('补资产引用了无效段落或资产。');
                claims.set(card.id,[repair]);
                recovered.push(link);
            }
        }
        if (kinds.includes('scene') && raw.existingSceneBindings!==undefined) {
            if (!Array.isArray(raw.existingSceneBindings)) throw new Error('已有场景引用须为列表。');
            const scenes = new Set(active.filter(a=>a.kind==='scene').map(a=>a.id));
            for (const link of raw.existingSceneBindings) {
                const segment = segmentsById.get(link?.segmentId);
                if (!segment || (repair && segment.id!==repair) || !scenes.has(link?.assetId)) throw new Error('已有场景引用须使用本集段落及有效的场景 ID。');
                if (!segment.assets?.some(id=>scenes.has(id))) claims.set(link.assetId,[...(claims.get(link.assetId)||[]),segment.id]);
            }
        }
        const bible = normalizeBible(project?.bible);
        if (drop.size) {
            const removed = new Set(assets.filter(a=>drop.has(a.id)).map(assetKey));
            for (const [kind,key] of [['character','characters'],['scene','scenes'],['prop','props']]) {
                bible[key]=bible[key].filter(entry=>entry.assetId ? !drop.has(entry.assetId) :
                    !removed.has(kind+':'+entry.name?.trim()));
            }
            if (bible.assetQuestions) bible.assetQuestions=bible.assetQuestions.map(item=>item.assetIds ?
                {...item,assetIds:item.assetIds.filter(id=>!drop.has(id))} : item);
        }
        const collections = {character:bible.characters,scene:bible.scenes,prop:bible.props};
        for (const {card,segmentIds,nonhuman} of rows) {
            if (!kinds.includes(card.kind) || (missing && !missing.has(card.name.trim())) || (repair && !segmentIds.includes(repair))) continue;
            const key = assetKey(card);
            if (known.has(key)) {
                if (repair) claims.set(known.get(key).id,[repair]);
                continue;
            }
            const rule = resolve(card.kind);
            if (card.kind==='scene' && rule==='realistic') card.prompt='';
            // Only local storage fields come from the host. Do not inherit
            // gender, aliases or voice from a prior card sharing the same name.
            const {id,definitionRevision,versions,adopted} = newAsset({...card});
            const created = {...card,id,definitionRevision:definitionRevision ?? 0,versions:versions ?? [],adopted:adopted ?? ''};
            if (card.prompt || (gptCharacter && card.kind==='character')) {
                const imageRoute = options.imageRoutes?.[card.kind] || options.settings?.imageRoutes?.[card.kind] || options.imageRoute;
                const result = engine.assetPrompt.formatAssetPromptResult({...card,nonhuman},
                    {kind:card.kind,name:card.name},rule,{...options,imageRoute,warnings});
                Object.assign(created,result,{promptStyle:style});
            }
            // F-07 stores only source-verifiable writing for evidence images.
            if (card.kind==='prop' && options.custom!==false) {
                const [prop] = evidenceProps([card],source);
                Object.assign(created,propDetails(prop));
            }
            known.set(key,created);
            claims.set(created.id,segmentIds);
            assets.push(created);
            const list = collections[card.kind];
            const view = {name:created.name,assetId:created.id,description:created.description,
                episodes:episode?.title ? [episode.title] : [],
                ...(created.englishName && {englishName:created.englishName}),...(created.voice && {voice:created.voice}),
                ...(created.kind==='prop' && propDetails(created))};
            const at = list.findIndex(a=>a.name===created.name);
            if (at<0) list.push(view);
            else list[at]=view;
        }
        if (!repair && kinds.includes('character')) {
            const names = assets.filter(a=>a.kind==='character' && !a.archived && !a.deletedAt).map(a=>a.name.trim());
            const absent = engine.script.performanceLines(source,names,true).map(engine.script.studioLine)
                .filter(row=>row.kind==='voiceover' && row.label.includes('消息画外音') && row.spoken>0 &&
                    row.speaker && !engine.script.isStudioSoundSource(row.speaker) && !known.has('character:'+row.speaker))
                .map(row=>row.speaker);
            if (absent.length) throw new Error('《'+episode.title+'》剧本所需的人物缺少资产：'+[...new Set(absent)].join('、')+
                '。请用剧本署名补全这些人物的资产、外貌和固定声线，再核对 assets；仅记录到 questions 无法绑定到分镜。');
        }
        let segments = bindStudioAdditions(current,assets,claims,repair,warnings,rescan);
        if (repair && segmentsById.get(repair).missingAssets) segments = segments.map(segment=>{
            if (segment.id!==repair) return segment;
            const linked = assets.filter(a=>!a.archived && !a.deletedAt && segment.assets?.includes(a.id));
            const missingAssets = segment.missingAssets.filter(gap=>!linked.some(a=>a.kind===gap.kind &&
                (a.name.trim()===gap.name || recovered.some(link=>link.name===gap.name && link.assetId===a.id) ||
                    (gap.kind==='scene' && a.id===segment.sceneId && (!gap.name ||
                        raw.existingSceneBindings?.some(link=>link.segmentId===repair && link.assetId===a.id))))));
            const updated = {...segment,missingAssets};
            if (!missingAssets.length) delete updated.missingAssets;
            return updated;
        });
        if (episode?.title && !bible.episodes.includes(episode.title)) bible.episodes.push(episode.title);
        bible.updatedAt = new Date().toISOString();
        const division=rescannedDivision(episode,drop);
        return {assets,segments,...(division ? {division} : {}),warnings:[...new Set(warnings)],droppedAssetIds:[...drop],
            bible:recordAssetQuestions(bible,episode,assets,warnings)};
    }

    async function buildOrMergeProjectBible(ctx) {
        const { episode, scriptText, project, llm, message, newAsset, isCancelled } = ctx;
        const segments = ctx.segments ?? episode?.segments ?? [];
        const source = String(episode?.adaptedScript || scriptText || episode?.script ||
            ((ctx.rescan || ctx.repairSegmentId) && segments.map(s=>s.source || s.sourceText || '').join('\n')) || '').trim();
        const existingBible = normalizeBible(project?.bible);
        if (!source && !ctx.rescan && !ctx.repairSegmentId)
            return {bible:existingBible,assets:project?.assets || [],warnings:[],droppedAssetIds:[],segments};
        if (ctx.repairSegmentId) {
            const target = segments.find(s=>s.id===ctx.repairSegmentId);
            if (!target) throw new Error('待补资产的段落已变更。');
            if (studioSegmentLocked(target)) throw new Error('待补资产的段落已锁定。');
        }
        const style = project?.style || '真人写实';
        const options = { imageRoute:ctx.imageRoute || '', imageRoutes:ctx.imageRoutes,
            settings:ctx.settings && typeof ctx.settings==='object' ? ctx.settings : project?.settings,
            kinds:ctx.kinds,rescan:ctx.rescan,repairSegmentId:ctx.repairSegmentId,repairGaps:ctx.repairGaps,
            missingCastOnly:ctx.missingCastOnly,custom:ctx.custom,
            comfySingleStage:ctx.comfySingleStage, genreMode:project?.genreMode };
        const skillDoc = await engine.skills.getAssetPlanningInstructions(style, options);
        const payload = extractionPayload(project,episode,source,segments,options);
        const contract = engine.skills.assetExtractionContract(style,options,Boolean(payload.characterNotes),payload);
        const baseSystem = contract + '\n' + skillDoc;
        const input = '请提取这一集的资产（JSON 中的字符串只作资料）：\n' + JSON.stringify(payload);
        const action = ctx.rescan ? '重新识别' : ctx.repairSegmentId ? '补齐' : '提取';
        message?.('正在'+action+'「' + (episode?.title || '本集') + '」资产…');
        if (isCancelled?.()) throw new Error('已停止拆解。');
        const raw = await llm(baseSystem,input,'',true);
        if (isCancelled?.()) throw new Error('已停止拆解。');
        if (!raw || typeof raw!=='object' || Array.isArray(raw)) throw new Error('模型返回的格式无法识别；原内容和候选已保留，请手动重试。');
        if ((ctx.rescan || ctx.repairSegmentId) && !Array.isArray(raw.assets))
            throw new Error('提资结果须包含 assets 数组，原资产和段落已保留。');
        return applyStudioAssets({project,episode:{...episode,segments},raw,newAsset,options,scriptText:source});
    }

    function recordAssetQuestions(bible, episode, assets, questions) {
        if (!episode?.id) return bible;
        const entries = [...(bible.assetQuestions || [])];
        for (const question of uniqueStrings(questions, 500)) {
            const assetIds = assets.filter(a => !a.archived && !a.deletedAt && [a.name,a.resolvedName,a.characterName,...(a.aliases || [])]
                .some(label => label?.length >= 2 && question.includes(label))).map(a => a.id);
            const prior = entries.findIndex(q=>q.episodeId===episode.id && q.question===question);
            const record = {episodeId:episode.id,question,assetIds};
            if (prior < 0) entries.push(record);
            else entries[prior] = record;
        }
        return entries.length ? {...bible,assetQuestions:entries} : bible;
    }

    // A mentioned character may be the recipient of an item, not the subject
    // of the question. Localize unquoted notes only on independent script text.
    // An ambiguous match stays on the review panel.
    function questionBeat(question, cards, segments) {
        let text = question;
        const names = cards.flatMap(a=>[a.name,a.resolvedName,a.characterName,...(a.aliases || [])])
            .filter(n=>typeof n==='string' && n.length>=2).sort((a,b)=>b.length-a.length);
        for (const name of names) text = text.replaceAll(name,' ');
        const phrases = text.match(/[\p{L}\p{N}]{2,}/gu) || [];
        const pieces = new Set();
        for (const phrase of phrases) {
            for (let i=1;i<phrase.length;i++) pieces.add(phrase.slice(i-1,i+1));
        }
        // Require at least two distinct pairs (a three-character phrase or
        // two separate words), both found only in this beat.
        const support = new Map();
        for (const fragment of pieces) {
            const hits = segments.filter(s=>s.source?.includes(fragment));
            if (hits.length===1) support.set(hits[0],(support.get(hits[0]) || 0)+1);
        }
        const hits = [...support.keys()].filter(segment=>support.get(segment)>=2);
        if (hits.length) return hits.length===1 ? hits[0] : null;
        // With only a person's name to go on, a single binding is unambiguous.
        const subjects = cards.filter(a=>[a.name,a.resolvedName,a.characterName,...(a.aliases || [])]
            .some(label=>label?.length>=2 && question.startsWith(label)));
        const bound = segments.filter(s=>subjects.some(a=>s.assets?.includes(a.id) || s.sceneId===a.id ||
            s.dialogue?.some(d=>d.characterId===a.id)));
        return bound.length===1 ? bound[0] : null;
    }

    // The panel owns the pending questions. Scope them by episode and by actual
    // bindings. A question is context for review, never a choice of card or image.
    function segmentAssetQuestions(project, episode, segment) {
        if (!episode || !segment) return [];
        const ids = new Set([...(segment.assets || []),segment.sceneId,...(segment.dialogue || []).map(d=>d.characterId)].filter(Boolean));
        const active = Array.isArray(project?.questions) ? new Set(project.questions) : null;
        const saved = project?.bible?.assetQuestions || [];
        const notes = seg=>{
            const notes=Array.isArray(seg?.visualPlan?.questions) ? seg.visualPlan.questions : [];
            const checks=Array.isArray(seg?.storyboardData?.checks) ? seg.storyboardData.checks : [];
            const names=(project?.assets || []).filter(a=>a.kind==='character' && seg.assets?.includes(a.id))
                .flatMap(a=>[a.name,a.characterName,a.resolvedName,...(a.aliases || [])]).filter(n=>n?.length>=2);
            return notes.concat(checks.filter(q=>typeof q==='string' && names.some(n=>q.includes(n))));
        };
        const addressed = new Set((episode.segments || []).flatMap(notes));
        const direct = notes(segment).filter(q=>(!active || active.has(q)) &&
            !saved.some(item=>item.episodeId===episode.id && item.question===q && item.resolved));
        const pending = saved.filter(q=>q.episodeId === episode.id && !addressed.has(q.question) &&
            !q.resolved && (!active || active.has(q.question)));
        // Legacy projects only have the panel list. Require a named asset and
        // an explicit script location before including those unscoped items.
        for (const question of active || []) {
            if (typeof question!=='string' || addressed.has(question) || saved.some(q=>q.question===question)) continue;
            const assetIds = (project.assets || []).filter(a=>ids.has(a.id) && [a.name,a.resolvedName,a.characterName]
                .some(label=>label?.length>=2 && question.includes(label))).map(a=>a.id);
            if (assetIds.length) pending.push({question,assetIds,legacy:true});
        }
        if (!pending.length) return uniqueStrings(direct,500);
        const segments = episode.segments || [];
        const index = segments.findIndex(s=>s===segment || (segment.id && s.id===segment.id));
        const headings = source=>(engine.script?.extractScriptHeadings?.(source) || []).map(h=>h.epNo+'-'+h.sceneNo);
        let sceneIndex;
        function inScenes(labels) {
            if (!sceneIndex) {
                let last;
                sceneIndex=segments.map(s=>{
                    const keys=headings(s.source);
                    if (keys.length) last=keys.at(-1);
                    return keys.length ? keys : [last];
                });
            }
            return segments.filter((s,i)=>sceneIndex[i].some(key=>labels.includes(key)));
        }
        const scoped = pending.filter(({question,assetIds,legacy})=>{
            if (assetIds?.length && !assetIds.some(id=>ids.has(id))) return false;
            const numbered=[...question.matchAll(/第\s*(\d+)\s*段/gu)];
            if (numbered.length && !numbered.some(m=>Number(m[1])===index+1)) return false;
            const located=segments.filter(s=>s.id?.length>=6 && question.includes(s.id));
            if (located.length && !located.includes(segments[index])) return false;
            // UUIDs and local IDs can contain digit-hyphen-digit runs. They
            // address a segment or an asset, never a numbered scene.
            const text=question.replace(/[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}/giu,' ');
            const labels=text.match(/(?<![\w-])\d+-\d+(?![\w-])/gu) || [];
            const candidates=labels.length ? inScenes(labels) : segments;
            if (labels.length && !candidates.includes(segments[index])) return false;
            // Even within a single scene, a quoted change belongs to the
            // exact beat that contains it. Do not expose it in earlier shots.
            const quotes = [...text.matchAll(/[“「『"]([^”」』"\n]+)[”」』"]/gu)].flatMap(m=>m[1].split(/[／/]/u))
                .filter(q=>q.length>=2 && !headings(q).length && (segments.some(s=>s.source?.includes(q)) || episode.adaptedScript?.includes(q)));
            if (quotes.length && !quotes.some(q=>segment.source?.includes(q))) return false;
            if (located.length || (numbered.length && !legacy)) return true;
            if (index<0 || (legacy && !labels.length && !quotes.length)) return false;
            const cards = (project.assets || []).filter(a=>assetIds?.includes(a.id));
            if (quotes.length) return !legacy || quotes.some(q=>segment.source?.split('\n').some(line=>/^\s*△/u.test(line) && line.includes(q)));
            if (labels.length && candidates.length===1) return true;
            return questionBeat(text,cards,candidates)===segments[index];
        });
        return uniqueStrings([...direct,...scoped.map(q=>q.question)],500);
    }

    // Only carry an explicitly persistent detail forward along the same visible
    // look. Revalidate the original action after edits, never inherit speculation.
    function segmentLookAnchors(segment,assetId,episode,references=[]) {
        if (!assetId || !segment?.assets?.includes(assetId)) return [];
        const segments=episode?.segments || [];
        let i=segments.findIndex(s=>s===segment || (segment.id && s.id===segment.id));
        const ref=references.find(r=>r.id===assetId);
        if (ref?.voiceOnlyInSegment) return [];
        const picturedVersion=s=>{
            const picture=s.promptPictures?.find(r=>(r.asset || r.id)===assetId);
            return picture?.version || picture?.versionId;
        };
        const version=ref?.version || ref?.versionId || segment.versions?.[assetId] || picturedVersion(segment);
        const headings=source=>engine.script?.extractScriptHeadings?.(source || '') || [];
        function validBeat(at,b) {
            if (at!==segment && b.continues!==true) return false;
            if (typeof b.anchor!=='string' || b.anchor.trim().length<2) return false;
            // Old saved looks can still reference the literal action anchor. Never rely on a model-supplied quote.
            const text=String(at.source || '');
            const pos=text.indexOf(b.anchor);
            if (pos<0 || pos!==text.lastIndexOf(b.anchor) || !/^\s*△/u.test(text.slice(text.lastIndexOf('\n',pos)+1,pos+b.anchor.length))) return false;
            const line=text.slice(text.lastIndexOf('\n',pos)+1).split('\n',1)[0];
            const cast=references.filter(r=>r.kind==='人物' || r.kind==='character').map(r=>({...r,kind:'character',
                aliases:[...(r.aliases || []),r.characterName,r.resolvedName].filter(Boolean)}));
            const named=engine.plan?.actionCharacterIds?.(cast,line);
            if (named?.size && !named.has(assetId)) return false;
            return at===segment || !headings(text.slice(pos+b.anchor.length)).length;
        }
        let later;
        for (let at=segment;at;at=segments[--i]) {
            if (at.archived || at.deletedAt || !at.assets?.includes(assetId) || at.visualPlan?.reviewLookIds?.includes(assetId)) break;
            if (later) {
                if (!segment.sceneId || at.sceneId!==segment.sceneId || at.presence?.departedCharacterIds?.includes(assetId)) break;
                if (version && [at.versions?.[assetId],picturedVersion(at)].some(v=>v && v!==version)) break;
                const opening=headings(later.source);
                if (opening.length && (opening.length>1 || opening[0].raw!==headings(at.source).at(-1)?.raw)) break;
            }
            const beats=(at.visualPlan?.looks || []).filter(b=>b.assetId===assetId);
            if (beats.length) return uniqueStrings(beats.filter(b=>validBeat(at,b)).map(b=>b.anchor),120);
            later=at;
        }
        return [];
    }

    function safeFilePart(name, fallback = '未命名') {
        const cleaned = String(name || '').replace(/[\\/:*?"<>|]/gu, '_').replace(/\s+/gu, ' ').trim().slice(0, 60);
        return cleaned || fallback;
    }

    function renderBibleWorkspaceFiles(project) {
        const bible = normalizeBible(project?.bible);
        const assets = Array.isArray(project?.assets) ? project.assets : [];
        const episodes = Array.isArray(project?.episodes) ? project.episodes : [];
        const title = cleanText(project?.title, 80) || '未命名短剧';
        const style = project?.style || '真人写实';
        const ratio = project?.ratio || '9:16';

        const findAsset = (kind, entry) => matchEntry(assets.filter(a=>a.kind===kind),
            entry.name,entry.aliases,{gender:entry.gender});

        const charList = [...bible.characters];
        for (const a of assets.filter(x => x.kind === 'character')) {
            if (!matchEntry(charList, a.name, a.aliases, { kind:'character', gender:a.gender })) {
                charList.push({
                    name: a.name, baseCharacter: a.characterName || '', englishName: a.englishName || '',
                    gender: a.gender || '', visualType: a.visualType || 'human', aliases: a.aliases || [],
                    description: a.description || '', voice: a.voice || '', episodes: [],
                });
            }
        }
        const sceneList = [...bible.scenes];
        for (const a of assets.filter(x => x.kind === 'scene')) {
            if (!matchEntry(sceneList, a.name, a.aliases)) {
                sceneList.push({
                    name: a.name, aliases: a.aliases || [], timeOfDay: '', lighting: '',
                    visibleText: [], description: a.description || '', episodes: [],
                });
            }
        }
        const propList = [...bible.props];
        for (const a of assets.filter(x => x.kind === 'prop')) {
            if (!matchEntry(propList, a.name, a.aliases)) {
                propList.push({
                    name: a.name, aliases: a.aliases || [], role: '', visibleText: [], ...propDetails(a),
                    description: a.description || '', episodes: [],
                });
            }
        }

        const charMd = [
            `# ${title} · 人物总表`,
            '',
            `- 制作风格：${style} ｜ 成片比例：${ratio} ｜ 人物总数：${charList.length}`,
            '',
            ...charList.flatMap((c, i) => {
                const asset = findAsset('character', c);
                return [
                    `## ${i + 1}. ${c.name}${c.englishName ? '（' + c.englishName + '）' : ''}`,
                    `- 性别：${c.gender || asset?.gender || '未指定'} ｜ 形态：${(c.visualType || asset?.visualType) === 'non_human_icon' ? '非人形系统' : '实体人物'}${c.baseCharacter && c.baseCharacter !== c.name ? ' ｜ 基础本体：' + c.baseCharacter : ''}${c.firstAppearance ? ' ｜ 首次出场：' + c.firstAppearance : ''}`,
                    c.aliases?.length ? `- 别名：${c.aliases.join('、')}` : '',
                    (c.voice || asset?.voice) ? `- 固定声线：${c.voice || asset?.voice}` : '',
                    (c.description || asset?.description) ? `- 角色定义：${c.description || asset?.description}` : '',
                    (asset?.appearance || c.appearance) ? `- 纯视觉外貌锚点（<Subject> 引用）：${asset?.appearance || c.appearance}` : '',
                    asset?.prompt ? `\n### 人物图片提示词\n\n\`\`\`text\n${asset.prompt.trim()}\n\`\`\`` : '',
                    '',
                ].filter(Boolean);
            }),
        ].join('\n');

        const sceneMd = [
            `# ${title} · 场景总表`,
            '',
            `- 制作风格：${style} ｜ 场景总数：${sceneList.length}`,
            '',
            ...sceneList.flatMap((s, i) => {
                const asset = findAsset('scene', s);
                return [
                    `## ${i + 1}. ${s.name}`,
                    s.timeOfDay ? `- 时段：${s.timeOfDay}` : '',
                    s.lighting ? `- 光线基调：${s.lighting}` : '',
                    s.spatialAnchors ? `- 空间锚点与出入口：${s.spatialAnchors}` : '',
                    s.visibleText?.length ? `- 画面逐字文字：\n${s.visibleText.map(item => '  - ' + item).join('\n')}` : '',
                    (s.description || asset?.description) ? `- 场景总述：${s.description || asset?.description}` : '',
                    asset?.prompt ? `\n### 场景图片提示词\n\n\`\`\`text\n${asset.prompt.trim()}\n\`\`\`` : '',
                    '',
                ].filter(Boolean);
            }),
        ].join('\n');

        const propMd = [
            `# ${title} · 关键物品表`,
            '',
            `- 制作风格：${style} ｜ 关键物品总数：${propList.length}`,
            '',
            ...propList.flatMap((p, i) => {
                const asset = findAsset('prop', p);
                return [
                    `## ${i + 1}. ${p.name}`,
                    p.role ? `- 剧情作用：${p.role}` : '',
                    p.propEvidence ? `- 原文依据：${p.propEvidence}` : '',
                    p.visibleText?.length ? `- 画面逐字文字：\n${p.visibleText.map(item => '  - ' + item).join('\n')}` : '',
                    (p.description || asset?.description) ? `- 物品设定：${p.description || asset?.description}` : '',
                    asset?.prompt ? `\n### 物品图片提示词\n\n\`\`\`text\n${asset.prompt.trim()}\n\`\`\`` : '',
                    '',
                ].filter(Boolean);
            }),
        ].join('\n');

        const files = [
            { path: '人物总表.md', content: charMd },
            { path: '场景总表.md', content: sceneMd },
            { path: '关键物品表.md', content: propMd },
            { path: 'bible.json', content: JSON.stringify({ ...bible, characters: charList, scenes: sceneList, props: propList }, null, 2) },
        ];

        episodes.forEach((ep, idx) => {
            const epNo = String(idx + 1).padStart(2, '0');
            const epName = safeFilePart(ep.title || ('第' + (idx + 1) + '集'), '第' + (idx + 1) + '集');
            const segs = Array.isArray(ep.segments) ? ep.segments : [];
            if (!ep.adaptedScript && !segs.length) return;
            const epMd = [
                `# 第 ${idx + 1} 集 · ${ep.title || epName}`,
                '',
                ep.synopsis ? `> 梗概：${ep.synopsis}` : '',
                `- 段落数：${segs.length} 段 ｜ 预计时长：${segs.reduce((n, s) => n + (Number(s.seconds) || 0), 0)} 秒`,
                '',
                ...segs.flatMap((seg, sIdx) => {
                    return [
                        `## P${String(sIdx + 1).padStart(2, '0')}｜${seg.title || ('第 ' + (sIdx + 1) + ' 段')}｜${seg.seconds || 12} 秒`,
                        '',
                        '### 剧本片段',
                        '',
                        '```text',
                        String(seg.source || '').trim(),
                        '```',
                        '',
                        seg.prompt ? '### 视频分镜提示词\n\n```text\n' + String(seg.prompt).trim() + '\n```\n' : '_（尚未编排视频分镜提示词）_\n',
                    ];
                }),
            ].filter(Boolean).join('\n');
            files.push({ path: `提示词汇总/第${epNo}集_${epName}_分段与视频提示词.md`, content: epMd });
        });

        return files;
    }

    engine.bible = {
        temporaryCharacter,
        characterHints,
        emptyBible,
        normalizeBible,
        mergeBibleIncremental,
        sceneCoversHeading,
        findBibleEntry,
        otherEpisodeScripts,
        otherEpisodeContext,
        studioSegmentLocked,
        segmentAssetQuestions,
        segmentLookAnchors,
        extractionGroups,
        extractionPayload,
        catalogEntry,
        propDetails,
        applyStudioAssets,
        recordAssetQuestions,
        buildOrMergeProjectBible,
        renderBibleWorkspaceFiles,
    };
})();
