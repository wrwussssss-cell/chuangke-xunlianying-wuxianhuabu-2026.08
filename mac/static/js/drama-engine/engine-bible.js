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
        base.characters = Array.isArray(raw.characters) ? raw.characters.map(c => ({ ...c })) : [];
        base.scenes = Array.isArray(raw.scenes) ? raw.scenes.map(s => ({ ...s })) : [];
        base.props = Array.isArray(raw.props) ? raw.props.map(p => ({ ...p })) : [];
        base.episodes = uniqueStrings(raw.episodes || [], 100);
        base.updatedAt = cleanText(raw.updatedAt, 40);
        return base;
    }

    function qualifierKey(name) {
        const s = String(name || '').normalize('NFKC').trim();
        const m = s.match(/[（(]([^）)]+)[）)]/u);
        if (m) {
            const q = m[1].replace(/\s+/gu, '').toLowerCase();
            if (/^(?:童年|幼年|小时候|少年|少女|儿童|孩童|年幼)$/u.test(q)) return '__young__';
            return q;
        }
        // Treat "小白曦" / "小颜枫" / "童年白曦" / "幼年颜枫" as same age-stage qualifier as "白曦（童年）"
        if (/^(?:小|童年|幼年|年幼的?|小时候的?)[\u4e00-\u9fa5]{2,3}$/u.test(s)) return '__young__';
        return '';
    }

    function ageBaseKey(name) {
        const stripped = String(name || '').normalize('NFKC').replace(/[（(][^）)]*[）)]/gu, '').trim();
        const young = stripped.match(/^(?:小|童年|幼年|年幼的?|小时候的?)([\u4e00-\u9fa5]{2,3})$/u);
        return nameKey(young ? young[1] : stripped);
    }

    function isGenericRoleAlias(name) {
        if (engine.skills?.isGenericRoleAlias) return engine.skills.isGenericRoleAlias(name);
        return /^(?:老板|总裁|经理|老师|大叔|姐姐|哥哥|妹妹|弟弟|妈妈|爸爸|阿姨|叔叔|同学|同事|男友|女友|男朋友|女朋友)$/u.test(String(name || '').trim());
    }

    function matchEntry(list, name, aliases, options = {}) {
        const target = cleanText(name, 100);
        if (!target) return null;
        const targetGender = options.gender ? normalizeGender(options.gender) : '';
        const genderConflict = (item) => {
            const itemGender = normalizeGender(item?.gender);
            return Boolean(targetGender && itemGender && targetGender !== '无' && itemGender !== '无' && targetGender !== itemGender);
        };
        const exact = list.find(item => item.name === target && !genderConflict(item));
        if (exact) return exact;
        const targetQual = qualifierKey(target);
        const targetKey = ageBaseKey(target);
        const safeAliasKeys = new Set(
            (aliases || []).filter(al => al && !isGenericRoleAlias(al)).map(ageBaseKey).filter(Boolean)
        );
        return list.find(item => {
            if (genderConflict(item)) return false;
            const itemQual = qualifierKey(item.name);
            const itemKey = ageBaseKey(item.name);
            // 1) Primary name matches existing primary name (including 小白曦 <-> 白曦（童年）!)
            if (targetKey && targetKey === itemKey && targetQual === itemQual) return true;
            // 2) Primary name matches an existing non-generic alias (or vice versa)
            const itemSafeAliases = (item.aliases || []).filter(al => al && !isGenericRoleAlias(al));
            if (targetKey && !isGenericRoleAlias(target) && itemSafeAliases.some(al => ageBaseKey(al) === targetKey && targetQual === qualifierKey(al))) {
                return true;
            }
            if (itemKey && !isGenericRoleAlias(item.name) && safeAliasKeys.has(itemKey) && targetQual === itemQual) {
                return true;
            }
            return false;
        }) || null;
    }

    /**
     * Check whether a scene heading (e.g. "老面馆（夜）") is already covered by any scene in bible.scenes.
     * Matches exact/alias OR strong core-place overlap with compatible time-of-day (day/night/flashback).
     */
    function sceneCoversHeading(scenes, headingInfo) {
        if (!headingInfo?.sceneName) return true;
        const hBase = nameKey(headingInfo.sceneName);
        if (!hBase || hBase.length < 2) return true;
        const hTime = String(headingInfo.timeOfDay || '');
        const hIsNight = /夜|晚|深夜|凌晨|前夜/u.test(hTime);
        const hIsFlashback = /回忆|闪回|前夜/u.test(hTime + headingInfo.sceneName);
        const hIsRain = /雨/u.test(hTime + headingInfo.sceneName);

        return (scenes || []).some(s => {
            const sNames = [s.name, ...(s.aliases || [])].filter(Boolean);
            const sFull = sNames.join(' ') + ' ' + String(s.timeOfDay || '');
            const sIsNight = /夜|晚|深夜|凌晨|前夜/u.test(sFull);
            const sIsFlashback = /回忆|闪回|前夜/u.test(sFull);
            const sIsRain = /雨/u.test(sFull);
            if (hIsFlashback !== sIsFlashback) return false;
            if (hTime && s.timeOfDay && hIsNight !== sIsNight) return false;
            if (hIsRain && !sIsRain && /晴|日/u.test(sFull)) return false;
            return sNames.some(sn => {
                const sb = nameKey(sn);
                if (!sb || sb.length < 2) return false;
                return sb === hBase || (sb.length >= 3 && hBase.includes(sb)) || (hBase.length >= 3 && sb.includes(hBase));
            });
        });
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
            const aliases = uniqueStrings(raw?.aliases, 60).filter(al => !isGenericRoleAlias(al));
            const rawGender = normalizeGender(raw?.gender);
            const found = matchEntry(next.characters, name, aliases, { gender: rawGender });
            const rawDesc = cleanAppearanceDescription(raw?.description, 1500);
            const foundDesc = cleanAppearanceDescription(found?.description, 1500);
            const rawAppearance = cleanAppearanceDescription(raw?.appearance, 500);
            const foundAppearance = cleanAppearanceDescription(found?.appearance, 500);
            const entry = {
                name: found?.name || name,
                baseCharacter: found?.baseCharacter || cleanText(raw?.baseCharacter, 80),
                englishName: found?.englishName || cleanText(raw?.englishName, 80),
                gender: found?.gender || normalizeGender(raw?.gender),
                visualType: found?.visualType || normalizeVisualType(raw?.visualType),
                aliases: uniqueStrings([...(found?.aliases || []), ...aliases, ...(found && found.name !== name ? [name] : [])].filter(x => x !== (found?.name || name)), 60),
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
            const found = matchEntry(next.scenes, name, aliases);
            const entry = {
                name: found?.name || name,
                aliases: uniqueStrings([...(found?.aliases || []), ...aliases, ...(found && found.name !== name ? [name] : [])].filter(x => x !== (found?.name || name)), 60),
                timeOfDay: found?.timeOfDay || cleanText(raw?.timeOfDay, 60),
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
            if (!name || engine.skills?.isExcludedEverydayProp?.(name)) continue;
            const aliases = uniqueStrings(raw?.aliases, 60);
            const found = matchEntry(next.props, name, aliases);
            const entry = {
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
        return matchEntry(list || [], asset.name, asset.aliases || []);
    }

    // rht: nearest complete scripts first (next episode wins a tie), then chronological order.
    function otherEpisodeScripts(project, episode) {
        const episodes = project?.episodes || [];
        const here = episodes.findIndex(ep => ep === episode || (episode?.id && ep.id === episode.id));
        const candidates = episodes.map((ep, index) => ({
            index, title: ep.title || '', pending: ep.pendingPlan, script: ep.adaptedScript || ep.script || '',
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
        contract = contract.replace('"prompt":"图像提示词"', '"prompt":"图像提示词","appearance":"人物静态外貌与常服锚点（100–160 字）","gender":"男|女|无","visualType":"human|non_human_icon","aliases":[]');
        const lead = contract.lastIndexOf('\n');
        const baseSystem = [
            contract.slice(0,lead),
            characterNotes.length ? rules.CHARACTER_NOTES_EPISODE_RULE : '',
            ruleFor('character') === 'gpt-3d' ? rules.GPT_3D_SHORT_LOOK_NOTE + '\n' + rules.GPT_3D_ASSET_NOTE : '',
            '人物 appearance 仅写发型发饰、脸型五官、标志特征、常服鞋履与固定配饰，不含临时动作、手持道具、环境或版式。',
            contract.slice(lead + 1), skillDoc,
        ].filter(Boolean).join('\n');
        const payload = {
            title: project?.title || '',
            videoRatio: project?.ratio || '9:16',
            episode: { title: episode?.title || '', script: source },
            ...(characterNotes.length ? { characterNotes } : {}),
            otherEpisodes: otherEpisodeScripts(project, episode),
            existingAssets: (project?.assets || []).filter(a => !a.archived)
                .map(({id,kind,name,description}) => ({id,kind,name,description:description || ''})),
        };
        const input = '请提取这一集的资产（JSON 中的字符串只作资料）：\n' + JSON.stringify(payload, null, 2);
        const scriptHeadings = engine.script?.extractScriptHeadings?.(source) || [];
        const flashbackLocs = engine.script?.extractFlashbackLocations?.(source) || [];
        const parsedLines = engine.script?.parseScriptLines?.(source) || [];
        message?.('正在提取「' + (episode?.title || '本集') + '」新增资产…');
        const prompts = new Map();
        let raw = null;
        let bible = existingBible;
        let retryNote = '';
        const warnings = [];
        for (let attempt = 0; attempt < 2; attempt++) {
            if (isCancelled?.()) throw new Error('已停止拆解。');
            const reqSystem = attempt ? baseSystem + '\n\n【重试补漏要求】' + retryNote : baseSystem;
            const user = attempt && engine.core?.repairRequest ? engine.core.repairRequest(input,JSON.stringify(raw),retryNote) : input;
            raw = await llm(reqSystem, user, '', true);
            if (isCancelled?.()) throw new Error('已停止拆解。');
            if (![raw?.assets,raw?.characters,raw?.scenes,raw?.props].some(Array.isArray)) {
                retryNote = '缺少 assets 数组，未新增资产也要返回空数组。';
                if (!attempt) continue;
                throw new Error(retryNote);
            }
            bible = mergeBibleIncremental(bible, raw, episode?.title || '');
            warnings.push(...[raw.questions,raw.warnings].flatMap(a => Array.isArray(a) ? a : []));
            const groups = normalizeExtractedGroups(raw);
            for (const [kind,rows] of [['character',groups.characters],['scene',groups.scenes],['prop',groups.props]]) {
                for (const item of rows) {
                    if (item?.name && item.prompt) prompts.set(kind + ':' + item.name.trim(),item);
                }
            }
            // Deterministic scene-heading + flashback-location coverage check (aligning AIFISHER Tmt)
            const missingScenes = [];
            const seenH = new Set();
            for (const h of scriptHeadings) {
                const k = h.fullLabel;
                if (seenH.has(k)) continue;
                seenH.add(k);
                if (!sceneCoversHeading(bible.scenes, h)) {
                    missingScenes.push(h);
                }
            }
            for (const fbLoc of flashbackLocs) {
                const fbKey = nameKey(fbLoc);
                if (!fbKey || fbKey.length < 2) continue;
                const alreadyCovered = bible.scenes.some(s => {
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
                retryNote = '以下剧本中独立出镜的场景在 assets 中缺失，请补齐：' + missingScenes.map(h => h.fullLabel).join('、');
                continue;
            }

            // Deterministic safety net: if any explicit N-M scene heading is STILL missing after retry,
            // synthesize it from the heading + lines under that heading so a script heading can NEVER be dropped or misbound!
            if (missingScenes.length > 0) {
                const synthScenes = [];
                for (const h of missingScenes) {
                    const excerptLines = parsedLines
                        .filter(l => l.headingInfo && l.headingInfo.sceneName === h.sceneName && (l.kind === 'action' || l.kind === 'heading'))
                        .slice(0, 10)
                        .map(l => l.text.replace(/^△\s*/u, ''));
                    const excerpt = excerptLines.join(' ').slice(0, 420);
                    synthScenes.push({
                        name: h.fullLabel,
                        aliases: h.sceneName && h.sceneName !== h.fullLabel ? [h.sceneName] : [],
                        timeOfDay: h.timeOfDay || '',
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
        return { bible, assets: mergedAssets, warnings: uniqueStrings(warnings,200) };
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

        const findAsset = (kind, entry) => assets.find(a =>
            a.kind === kind && (a.name === entry.name || nameKey(a.name) === nameKey(entry.name))
        );

        const charList = [...bible.characters];
        for (const a of assets.filter(x => x.kind === 'character')) {
            if (!matchEntry(charList, a.name, a.aliases)) {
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
        emptyBible,
        normalizeBible,
        mergeBibleIncremental,
        sceneCoversHeading,
        findBibleEntry,
        otherEpisodeScripts,
        buildOrMergeProjectBible,
        renderBibleWorkspaceFiles,
    };
})();
