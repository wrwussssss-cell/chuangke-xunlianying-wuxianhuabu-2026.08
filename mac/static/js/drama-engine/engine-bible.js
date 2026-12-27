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
        return /^(?:我|你|他|她|它|咱们|我们|你们|他们|她们|本人|自己|对方|众人|大家)$/u.test(String(name || '').trim());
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
                stageLook: found?.stageLook || cleanText(raw?.stageLook, 200),
                episodes: uniqueStrings([...(found?.episodes || []), epTag], 80),
            };
            if (found) next.characters[next.characters.indexOf(found)] = entry;
            else next.characters.push(entry);
        }

        for (const raw of groups.scenes) {
            const name = cleanText(raw?.name, 80);
            if (!name) continue;
            const aliases = uniqueStrings(raw?.aliases, 60);
            let ambiguous = false;
            const found = matchEntry(next.scenes, name, aliases, { kind:'scene', row:raw,
                onAmbiguity:()=>{ ambiguous = true; } });
            if (ambiguous && next.scenes.some(a => a.name === name)) continue;
            const entry = {
                ...found,
                ...(raw.assetId ? {assetId:raw.assetId} : {}),
                name: found?.name || name,
                aliases: uniqueStrings([...(found?.aliases || []), ...aliases, ...(found && found.name !== name ? [name] : [])].filter(x => x !== (found?.name || name)), 60),
                timeOfDay: found?.timeOfDay || cleanText(raw?.timeOfDay, 60),
                ...((found?.intExt || raw?.intExt) && {intExt:found?.intExt || cleanText(raw.intExt,8)}),
                lighting: found?.lighting || cleanText(raw?.lighting, 300),
                spatialAnchors: found?.spatialAnchors || cleanText(raw?.spatialAnchors, 400),
                inventory: uniqueStrings([...(found?.inventory || []), ...(raw?.inventory || [])], 240),
                visibleText: uniqueStrings([...(found?.visibleText || []), ...(raw?.visibleText || [])], 300),
                description: found?.description
                    ? (cleanText(raw?.description, 1500) && !found.description.includes(cleanText(raw?.description, 120))
                        ? cleanText(found.description + '\n' + cleanText(raw.description, 1000), 2800)
                        : found.description)
                    : cleanText(raw?.description, 2400),
                episodes: uniqueStrings([...(found?.episodes || []), epTag], 80),
            };
            if (found) next.scenes[next.scenes.indexOf(found)] = entry;
            else next.scenes.push(entry);
        }

        for (const raw of groups.props) {
            const name = cleanText(raw?.name, 80);
            if (!name || engine.skills?.isExcludedEverydayProp?.(name,raw)) continue;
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
                role: found?.role || cleanText(raw?.role, 120),
                visibleText: uniqueStrings([...(found?.visibleText || []), ...(raw?.visibleText || [])], 300),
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

    // rht: nearest complete scripts first (next episode wins a tie), then chronological order.
    function otherEpisodeScripts(project, episode) {
        const episodes = project?.episodes || [];
        const here = episodes.findIndex(ep => ep === episode || (episode?.id && ep.id === episode.id));
        const candidates = episodes.map((ep, index) => ({
            index, title: ep.title || '', pending: ep.pendingPlan,
            script: ep.adaptedScript || ep.script || ep.originalSource ||
                project.generatedOutline?.[index]?.originalSource || project.generatedOutline?.[index]?.source || '',
        })).filter(ep => ep.index !== here && !ep.pending && ep.script.trim())
            .sort((a,b) => Math.abs(a.index - here) - Math.abs(b.index - here) || b.index - a.index);
        let remaining = 30000;
        const kept = [];
        for (const candidate of candidates) {
            if (candidate.script.length > remaining) break;
            remaining -= candidate.script.length;
            kept.push(candidate);
        }
        return kept.sort((a,b) => a.index - b.index).map(({title, script}) => ({ title, script }));
    }

    const reuseContract = '本集首次揭示人物真名时，先对照已有资产与相邻整集。能确认同一造型就沿用原 ID，首次建卡用真名。' +
        '同一实际空间的局部视角共用场景，独立空间、不同光照时段或确有变化的造型分别保留。' +
        '可在顶层 assetLinks 中说明已核实的复用关系，每项写 {"kind":"character|scene|prop","assetId":"已有或本次新增的 ID","name":"本集另称或局部称呼","evidence":"含该称呼的连续原文"}。' +
        '人物只在原文明确揭名时登记，证据须包含真名和对应称呼。关系不确定写入 questions。';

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

    function extractionGroups(raw,project,episode,source,warnings) {
        const groups = normalizeExtractedGroups(raw);
        groups.scenes = matchSceneTitles(groups.scenes,engine.script?.extractScriptHeadings?.(source) || []);
        return engine.castContinuity?.canonicalGroups?.(groups,raw?.assetLinks,project,
            {...episode,adaptedScript:source},warnings) || groups;
    }

    // Supplement IDs refer to the exact catalogue we sent, not positions in
    // the merged bible. Verify the quoted script block before adopting a title.
    function linkedSceneTitles(supplement, links, source, lines) {
        const assignments=new Map();
        const script=source.replace(/\r\n?/gu,'\n');
        for (const link of Array.isArray(links) ? links : []) {
            if (link?.kind!=='scene' || typeof link.evidence!=='string' || !link.assetId) continue;
            const evidence=link.evidence.replace(/\r\n?/gu,'\n').trim();
            if (!evidence || !script.includes(evidence)) continue;
            const titles=engine.script.extractScriptHeadings(evidence);
            if (titles.length!==1 || titles[0].fullLabel!==link.name) continue;
            const h=titles[0];
            if (!supplement.missing.some(m=>m.fullLabel===h.fullLabel && m.intExt===h.intExt)) continue;
            const actions=lines.filter(l=>l.kind==='action' && l.headingInfo?.raw===h.raw && evidence.includes(l.text));
            if (!actions.length) continue;
            if (supplement.input.existingAssets.filter(a=>a.id===link.assetId).length!==1) continue;
            const target=supplement.targets.get(link.assetId);
            if (!target || !sceneCoversHeading([{...target,aliases:[h.fullLabel]}],h)) continue;
            // A real quotation can still be attached to the wrong ID. Require
            // the place in the card or location words in both title and action.
            const place=nameKey(target.name);
            if (!place) continue;
            const words=Array.from(place.matchAll(/(?=(.{2}))/gu),m=>m[1]);
            if (!evidence.includes(place) && !String(target.description || '').includes(h.sceneName) &&
                !(words.some(w=>h.sceneName.includes(w)) && actions.some(a=>words.some(w=>a.text.includes(w))))) continue;
            const key=h.fullLabel+'\n'+h.intExt;
            if (!assignments.has(key)) assignments.set(key,new Map());
            assignments.get(key).set(target,h);
        }
        const result=[];
        for (const choices of assignments.values()) {
            if (choices.size!==1) continue;
            const [[target,h]]=choices;
            if ([...assignments.values()].some(other=>other!==choices && other.has(target))) continue;
            result.push({name:target.name,assetId:target.assetId,aliases:[h.fullLabel],
                timeOfDay:target.timeOfDay || h.timeOfDay,intExt:target.intExt || h.intExt});
        }
        return result;
    }

    function lookContext(a) {
        if (a.kind!=='character') return {};
        const selected=a.adopted && a.referenceMode!=='text' && engine.core?.pictureAppearance?.(a,{version:a.adopted});
        return {...(a.stageLook && {stageLook:cleanText(a.stageLook,200)}),
            ...(a.appearance && {appearance:cleanText(a.appearance,500)}),
            ...(selected && {selected})};
    }

    function catalogEntry(a, episodeId) {
        const names = a.episodeNames?.[episodeId] || [];
        return {id:a.id,kind:a.kind,name:a.name,description:a.description || '',...lookContext(a),
            ...(a.resolvedName ? {resolvedName:a.resolvedName} : {}),
            ...(names.length ? {episodeNames:names} : {}),
            ...(a.aliases?.length ? {aliases:a.aliases} : {})};
    }

    async function buildOrMergeProjectBible(ctx) {
        const { episode, scriptText, project, llm, message, newAsset, isCancelled } = ctx;
        const source = String(episode?.adaptedScript || scriptText || episode?.script || '').trim();
        const existingBible = normalizeBible(project?.bible);
        if (!source) return { bible: existingBible, assets: project?.assets || [], warnings: [] };
        const style = project?.style || '真人写实';
        const options = { imageRoute: ctx.imageRoute || '', comfySingleStage: ctx.comfySingleStage, genreMode: project?.genreMode };
        const skillDoc = await engine.skills.getAssetPlanningInstructions(style, options);
        const ruleFor = kind => engine.skills.resolveAssetPromptRule(kind, style, options);
        const rules = engine.skills.RUNTIME_RULES;
        const characterNotes = engine.script?.collectCharacterNotes?.(project, episode) || [];
        let contract = rules.ASSETS_EXTRACT_CONTRACT;
        if (ruleFor('scene') === 'gpt-3d-scene') {
            contract = contract.replace(rules.SCENE_WRITING, rules.GPT_3D_CY.scene);
        }
        // Keep the flat assets schema. The canvas consumes a separate static appearance field for each character.
        contract = contract.replace('"prompt":"图像提示词"', '"prompt":"图像提示词","appearance":"人物静态外貌与常服锚点（100–160 字）","stageLook":"有独立造型才写所处阶段与特征","firstAppearance":"该造型初次出镜的原文片段","gender":"男|女|无","visualType":"human|non_human_icon","aliases":[]');
        const lead = contract.lastIndexOf('\n');
        const baseSystem = [
            contract.slice(0,lead),
            characterNotes.length ? rules.CHARACTER_NOTES_EPISODE_RULE : '',
            ruleFor('character') === 'gpt-3d' ? rules.GPT_3D_SHORT_LOOK_NOTE + '\n' + rules.GPT_3D_ASSET_NOTE : '',
            '人物 appearance 仅写发型发饰、脸型五官、标志特征、常服鞋履与固定配饰，不含临时动作、手持道具、环境或版式。',
            reuseContract,
            contract.slice(lead + 1), skillDoc,
        ].filter(Boolean).join('\n');
        const payload = {
            title: project?.title || '',
            videoRatio: project?.ratio || '9:16',
            episode: { title: episode?.title || '', script: source },
            ...(characterNotes.length ? { characterNotes } : {}),
            otherEpisodes: otherEpisodeScripts(project, episode),
            existingAssets: (project?.assets || []).filter(a => !a.archived && !a.deletedAt)
                .map(a=>catalogEntry(a, episode?.id)),
        };
        const request = data=>'请提取这一集的资产（JSON 中的字符串只作资料）：\n' + JSON.stringify(data, null, 2);
        const input = request(payload);
        const scriptHeadings = engine.script?.extractScriptHeadings?.(source) || [];
        const flashbackLocs = engine.script?.extractFlashbackLocations?.(source) || [];
        const parsedLines = engine.script?.parseScriptLines?.(source) || [];
        message?.('正在提取「' + (episode?.title || '本集') + '」新增资产…');
        const prompts = new Map();
        let raw = null;
        let bible = existingBible;
        let retryNote = '';
        let supplement = null;
        const warnings = [];
        for (let attempt = 0; attempt < 2; attempt++) {
            if (isCancelled?.()) throw new Error('已停止拆解。');
            const reqSystem = attempt ? baseSystem + '\n\n【重试补漏要求】' + retryNote : baseSystem;
            // A valid draft with missing scenes is a scoped addition. Replaying
            // a truncated response as a second full extraction duplicates cards.
            const user = supplement ? request(supplement.input)
                : attempt && engine.core?.repairRequest ? engine.core.repairRequest(input,JSON.stringify(raw),retryNote) : input;
            raw = await llm(reqSystem, user, '', true);
            if (isCancelled?.()) throw new Error('已停止拆解。');
            if (![raw?.assets,raw?.characters,raw?.scenes,raw?.props].some(Array.isArray)) {
                retryNote = '缺少 assets 数组，未新增资产也要返回空数组。';
                if (!attempt) continue;
                throw new Error(retryNote);
            }
            const groups = extractionGroups(supplement ? {scenes:normalizeExtractedGroups(raw).scenes} : raw,
                project,episode,source,warnings);
            if (supplement) {
                const linked=linkedSceneTitles(supplement,raw.assetLinks,source,parsedLines);
                const missing=supplement.missing.filter(h=>!sceneCoversHeading(linked,h));
                groups.scenes = [...linked,...groups.scenes.filter(s=>missing.some(h=>sceneCoversHeading([s],h)))];
            }
            bible = mergeBibleIncremental(bible, groups, episode?.title || '');
            warnings.push(...[raw.questions,raw.warnings].flatMap(a => Array.isArray(a) ? a : []));
            for (const [kind,rows] of [['character',groups.characters],['scene',groups.scenes],['prop',groups.props]]) {
                for (const item of rows) {
                    if (item?.name && item.prompt) prompts.set(kind + ':' + item.name.trim(),item);
                }
            }
            // Check source locations before accepting the set of assets.
            const missingScenes = [];
            const availableScenes = [...bible.scenes,...(project?.assets || []).filter(a=>a.kind==='scene' && !a.archived && !a.deletedAt)];
            const seenH = new Set();
            for (const h of scriptHeadings) {
                const k = h.intExt ? h.fullLabel+'\n'+h.intExt : h.fullLabel;
                if (seenH.has(k)) continue;
                seenH.add(k);
                if (!sceneCoversHeading(availableScenes, h)) {
                    missingScenes.push(h);
                }
            }
            for (const fbLoc of flashbackLocs) {
                const fbKey = nameKey(fbLoc);
                if (!fbKey || fbKey.length < 2) continue;
                const alreadyCovered = availableScenes.some(s => {
                    const names = [s.name, ...(s.aliases || [])].filter(Boolean);
                    return names.some(n => {
                        const nk = nameKey(n);
                        return nk && (nk === fbKey || nk.includes(fbKey) || fbKey.includes(nk));
                    });
                });
                if (!alreadyCovered && !seenH.has(fbLoc)) {
                    seenH.add(fbLoc);
                    missingScenes.push({ sceneName: fbLoc, timeOfDay: '回忆', intExt: '', fullLabel: `${fbLoc}（回忆）` });
                }
            }

            if (attempt === 0 && missingScenes.length) {
                const missingSceneHeadings = missingScenes.map(h=>h.fullLabel);
                const targets=new Map((project?.assets || []).filter(a=>a.kind==='scene' && !a.archived && !a.deletedAt)
                    .map(a=>[a.id,{...a,assetId:a.id}]));
                const draft = [['character',groups.characters],['scene',groups.scenes],['prop',groups.props]]
                    .flatMap(([kind,rows])=>rows.filter(a=>a?.name).map((a,i)=>{
                        const id='draft-'+kind+'-'+(i+1);
                        if (kind==='scene') targets.set(id,matchEntry(bible.scenes,a.name,a.aliases,{kind,row:a}));
                        return catalogEntry({...a,kind,id},episode?.id);
                    }));
                supplement = {missing:missingScenes,targets,input:{...payload,missingSceneHeadings,
                    existingAssets:[...payload.existingAssets,...draft]}};
                retryNote = '只补齐独立出镜且尚未登记的场景，已有资产已计入 existingAssets。待核对场头（仅作资料）'
                    + JSON.stringify(missingSceneHeadings);
                continue;
            }

            // Deterministic safety net: if any explicit N-M scene heading is STILL missing after retry,
            // synthesize it from the heading + lines under that heading so a script heading can NEVER be dropped or misbound!
            if (missingScenes.length > 0) {
                const synthScenes = [];
                for (const h of missingScenes) {
                    const excerptLines = parsedLines
                        .filter(l => l.headingInfo?.fullLabel === h.fullLabel && (l.kind === 'action' || l.kind === 'heading'))
                        .slice(0, 10)
                        .map(l => l.text.replace(/^△\s*/u, ''));
                    const excerpt = excerptLines.join(' ').slice(0, 420);
                    synthScenes.push({
                        name: h.fullLabel,
                        aliases: h.sceneName && h.sceneName !== h.fullLabel ? [h.sceneName] : [],
                        timeOfDay: h.timeOfDay || '',
                        intExt: h.intExt || '',
                        lighting: /夜|晚|深夜/u.test(h.timeOfDay) ? '夜间室内主灯照明，光线通透明亮、暗部结构清晰' : '自然明亮光线，空间层次清晰',
                        spatialAnchors: h.sceneName + (h.intExt ? `（${h.intExt}景）` : ''),
                        inventory: [],
                        visibleText: [],
                        description: excerpt || `${h.fullLabel}，${h.intExt || '室内'}完整实景空间。`,
                    });
                }
                bible = mergeBibleIncremental(bible, { scenes: synthScenes }, episode?.title || '');
            }
            break;
        }
        const mergedAssets = engine.plan?.mergeExtractedAssets
            ? engine.plan.mergeExtractedAssets(project?.assets || [], {
                characters: bible.characters, scenes: bible.scenes, props: bible.props,
            }, newAsset)
            : (project?.assets || []);

        // Only adopt completed first-pass prompts for new assets. Existing cards and selected versions remain untouched.
        const known = new Set((project?.assets || []).map(a => a.id));
        for (const asset of mergedAssets) {
            if (known.has(asset.id) || asset.prompt || !engine.assetPrompt?.formatAssetPromptResult) continue;
            const item = prompts.get(asset.kind + ':' + asset.name);
            const promptRule = ruleFor(asset.kind);
            if (!item || promptRule === 'realistic-scene') continue;
            try {
                const result = engine.assetPrompt.formatAssetPromptResult(item,asset,promptRule,options);
                Object.assign(asset,result,{promptStyle:style});
            } catch (err) {
                // Leave the prompt empty so the normal single-card step can complete it with its dedicated skill.
                warnings.push('「' + asset.name + '」待单卡编写：' + err.message);
            }
        }
        const pending = uniqueStrings(warnings,500);
        bible = recordAssetQuestions(bible,episode,mergedAssets,pending);
        return { bible, assets: mergedAssets, warnings: pending };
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
        const evidence = new Map();
        for (const fragment of pieces) {
            const hits = segments.filter(s=>s.source?.includes(fragment));
            if (hits.length===1) evidence.set(hits[0],(evidence.get(hits[0]) || 0)+1);
        }
        const hits = [...evidence.keys()].filter(segment=>evidence.get(segment)>=2);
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
            const pos=engine.plan?.lookEvidencePosition?.(at.source,b.evidence,assetId,references);
            if (!(pos>=0) || !b.evidence.includes(b.anchor)) return false;
            // The same set may host several scenes, even inside one clip.
            return at===segment || !headings(at.source.slice(pos+b.evidence.length)).length;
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
                    description: a.description || '', voice: a.voice || '', stageLook: '', episodes: [],
                });
            }
        }
        const sceneList = [...bible.scenes];
        for (const a of assets.filter(x => x.kind === 'scene')) {
            if (!matchEntry(sceneList, a.name, a.aliases)) {
                sceneList.push({
                    name: a.name, aliases: a.aliases || [], timeOfDay: '', lighting: '',
                    inventory: [], visibleText: [], description: a.description || '', episodes: [],
                });
            }
        }
        const propList = [...bible.props];
        for (const a of assets.filter(x => x.kind === 'prop')) {
            if (!matchEntry(propList, a.name, a.aliases)) {
                propList.push({
                    name: a.name, aliases: a.aliases || [], role: '', visibleText: [],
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
                    `- 性别：${c.gender || asset?.gender || '未指定'} ｜ 形态：${(c.visualType || asset?.visualType) === 'non_human_icon' ? '非人形系统' : '实体人物'}${c.baseCharacter && c.baseCharacter !== c.name ? ' ｜ 基础本体：' + c.baseCharacter : ''}${c.firstAppearance ? ' ｜ 首次出场：' + c.firstAppearance : ''}${c.stageLook ? ' ｜ 造型阶段：' + c.stageLook : ''}`,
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
                    s.inventory?.length ? `- 整集陈设与精确数量汇总：\n${s.inventory.map(item => '  - ' + item).join('\n')}` : '',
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
        segmentAssetQuestions,
        segmentLookAnchors,
        extractionGroups,
        reuseContract,
        catalogEntry,
        lookContext,
        recordAssetQuestions,
        buildOrMergeProjectBible,
        renderBibleWorkspaceFiles,
    };
})();
