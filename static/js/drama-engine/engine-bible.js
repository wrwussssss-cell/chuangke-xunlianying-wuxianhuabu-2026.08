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
            .replace(/画面左侧是超大人物脸部胸像[^。]*。?/gu, '')
            .replace(/纯白色背景[，,]?\s*3D次世代动漫渲染[^。]*非对称剪影设计。?/gu, '')
            .replace(/16:9\s*横版[^。]*(?:四视图|三视图|三张全身|同脸)[^。]*。?/gu, '')
            .replace(/85mm\s*人像镜头感[^。]*。?/gu, '')
            .replace(/最高画质[，,]\s*杰作[，,]\s*超精细[，,]?\s*/gu, '')
            .replace(/[，,]?\s*全身可见[，,]\s*从头到脚都在画面内[，,]\s*正常透视[，,]\s*50mm标准镜头[，,]?/gu, '')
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
        const m = String(name || '').normalize('NFKC').match(/[（(]([^）)]+)[）)]/u);
        return m ? m[1].replace(/\s+/gu, '').toLowerCase() : '';
    }

    function matchEntry(list, name, aliases) {
        const target = cleanText(name, 100);
        if (!target) return null;
        const exact = list.find(item => item.name === target);
        if (exact) return exact;
        const targetQual = qualifierKey(target);
        const keys = new Set([nameKey(target), ...(aliases || []).map(nameKey)].filter(Boolean));
        if (!keys.size) return null;
        return list.find(item => {
            const itemQual = qualifierKey(item.name);
            if (keys.has(nameKey(item.name))) {
                if (targetQual !== itemQual) return false;
                return true;
            }
            return (item.aliases || []).some(al => keys.has(nameKey(al)) && targetQual === qualifierKey(al));
        }) || null;
    }

    function mergeBibleIncremental(existingBible, extracted, episodeTitle = '') {
        const next = normalizeBible(existingBible);
        const epTag = cleanText(episodeTitle, 80);

        for (const raw of (extracted?.characters || [])) {
            const name = cleanText(raw?.name, 80);
            if (!name || isPronounName(name)) continue;
            const aliases = uniqueStrings(raw?.aliases, 60);
            const found = matchEntry(next.characters, name, aliases);
            const rawDesc = cleanAppearanceDescription(raw?.description, 1500);
            const foundDesc = cleanAppearanceDescription(found?.description, 1500);
            const entry = {
                name: found?.name || name,
                baseCharacter: found?.baseCharacter || cleanText(raw?.baseCharacter, 80),
                englishName: found?.englishName || cleanText(raw?.englishName, 80),
                gender: found?.gender || normalizeGender(raw?.gender),
                visualType: found?.visualType || normalizeVisualType(raw?.visualType),
                aliases: uniqueStrings([...(found?.aliases || []), ...aliases, ...(found && found.name !== name ? [name] : [])].filter(x => x !== (found?.name || name)), 60),
                // 已有完整外貌锚点（>=40字）时锁定沿用，严禁跨集叠加第二段冲突描写（如左右脸胎记互换）
                description: foundDesc.length >= 40 ? foundDesc : (rawDesc || foundDesc),
                voice: found?.voice || cleanVoice(raw?.voice),
                firstAppearance: found?.firstAppearance || cleanText(raw?.firstAppearance, 80),
                stageLook: found?.stageLook || cleanText(raw?.stageLook, 200),
                episodes: uniqueStrings([...(found?.episodes || []), epTag], 80),
            };
            if (found) next.characters[next.characters.indexOf(found)] = entry;
            else next.characters.push(entry);
        }

        for (const raw of (extracted?.scenes || [])) {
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

        for (const raw of (extracted?.props || [])) {
            const name = cleanText(raw?.name, 80);
            if (!name) continue;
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

    async function buildOrMergeProjectBible(ctx) {
        const { episode, scriptText, settings = '', context = '', project, llm, message, newAsset, isCancelled } = ctx;
        const source = cleanText(scriptText || episode?.adaptedScript || '', 50000);
        if (!source) return { bible: normalizeBible(project?.bible), assets: project?.assets || [], warnings: [] };

        const skillDoc = engine.skills?.getBibleInstructions
            ? await engine.skills.getBibleInstructions()
            : await engine.loadPrompt('02-项目资产总表.md');
        const existingBible = normalizeBible(project?.bible);

        if (isCancelled?.()) throw new Error('已停止拆解。');
        message?.('正在按 3.0.9 Skill 通读「' + (episode?.title || '本集') + '」并增量更新项目资产总表…');

        const jsonContract =
            '\n\n## 工作台资产建档输出合同（严格遵守）\n' +
            '- 遵循上方 3.0.9 资产规则：只为实际在画面中出镜（含闪切回忆）或推动剧情发声的核心人物、独立物理场景与关键特写道具建档；路人群演（含「村民甲/村民乙/婆子甲/路人乙」等带甲乙丙丁编号的围观龙套）与仅口头提及未出镜的物件一律不建人物/物品卡，其简短对白在视频分镜中行内发声即可。\n' +
            '- 人物 `description` 只写纯可视外貌与身上穿戴（严禁写剧情简介或内心活动），`gender` 必填 `男`/`女`/`无`，`englishName` 用 `Xiao Chen` 格式，`voice` 写一段自然白话听感（不含编号标签）；换装或年龄体态巨变另建造型条目并填写 `baseCharacter` 与 `stageLook`。\n' +
            '- 场景按独立物理空间、时段与天气/布置状态分别建档，保留原稿时段，`inventory` 与 `spatialAnchors` 只写固定结构与陈设，不写人物手持物。\n' +
            '- 若 `existingBible` 已存在相同定义，严格沿用既有 `name`/`englishName`/`gender`/`voice` 并增量合并。\n' +
            '- 仅输出合法 JSON：\n' +
            '`{"characters":[{"name":"","baseCharacter":"","englishName":"","gender":"男|女|无","visualType":"human|non_human_icon","firstAppearance":"","stageLook":"","aliases":[],"description":"","voice":""}],"scenes":[{"name":"","aliases":[],"timeOfDay":"","lighting":"","spatialAnchors":"","inventory":[],"visibleText":[],"description":""}],"props":[{"name":"","aliases":[],"role":"","visibleText":[],"description":""}],"warnings":[]}`';

        const baseSystem = skillDoc + jsonContract + (settings ? '\n\n' + settings : '');
        const payload = {
            episodeTitle: episode?.title || '',
            style: project?.style || '真人写实',
            existingBible: {
                characters: existingBible.characters.map(c => ({
                    name: c.name, baseCharacter: c.baseCharacter, englishName: c.englishName,
                    gender: c.gender, visualType: c.visualType, firstAppearance: c.firstAppearance,
                    aliases: c.aliases, stageLook: c.stageLook,
                })),
                scenes: existingBible.scenes.map(s => ({
                    name: s.name, aliases: s.aliases, timeOfDay: s.timeOfDay,
                    spatialAnchors: s.spatialAnchors, inventory: s.inventory, visibleText: s.visibleText,
                })),
                props: existingBible.props.map(p => ({
                    name: p.name, aliases: p.aliases, role: p.role, visibleText: p.visibleText,
                })),
            },
            context: context || undefined,
            script: source,
        };

        // 通用完整性检查：识别剧本中有 ≥2 句对白/电话发声的命名角色，防止 02 漏建电话角色（如亲属/关键配角）
        const isGenericExtra = (n) => /(?:甲|乙|丙|丁|同事|员工|邻居|村民|路人|群众|同学|学生|男生|女生|男人|女人|众人|大家|某人|服务员|保安|司机|婆子|丫鬟)$/u.test(n);
        const speakerCounts = new Map();
        for (const line of source.split(/\r?\n/u)) {
            const m = line.trim().match(/^([^\s：:（(△\d]{2,6})(?:[（(](?:电话|消息)画外音[）)])?[：:]/u);
            if (!m) continue;
            const sp = m[1].replace(/内心声$/u, '').trim();
            if (!sp || isPronounName(sp) || isGenericExtra(sp)) continue;
            speakerCounts.set(sp, (speakerCounts.get(sp) || 0) + 1);
        }
        const importantSpeakers = [...speakerCounts.entries()].filter(([, cnt]) => cnt >= 2).map(([sp]) => sp);
        // 同时收集 △（闪切）行里紧跟在「少女/年轻/少年」后的 2–3 字人名或明确出场人物线索
        const flashbackText = source.split(/\r?\n/u).filter(l => /闪切|闪回/u.test(l)).join('\n');
        const flashbackNames = new Set();
        for (const m of flashbackText.matchAll(/(?:少女|少年|年轻的|年幼的|小时候的)?([\u4e00-\u9fa5]{2,3})(?:背对|微笑|笑着|站|端|递|摸|把|将|拦|推|喊|叫|说)/gu)) {
            const cand = m[1];
            if (!cand || isPronounName(cand) || isGenericExtra(cand) || /(?:大家|自己|别人|孩子|家长|老师|妈妈|爸爸|姐姐|哥哥|叔叔|阿姨|房间|客厅|门口|楼道|桌子|米饭|零钱|画面|镜头|身影|时间)/u.test(cand)) continue;
            if ((source.match(new RegExp(cand, 'gu')) || []).length >= 2) flashbackNames.add(cand);
        }

        let raw = null;
        let bible = null;
        for (let attempt = 0; attempt < 2; attempt++) {
            const reqSystem = attempt === 0
                ? baseSystem
                : (baseSystem + '\n\n【重试补漏要求】以下角色在本集剧本中明确有多次对白/电话发声或在 `△（闪切）` 回忆画面中出镜，但上一次输出漏建了人物卡，必须补充进 `characters`（完整填写 gender、纯可视外貌 description 与自然白话 voice）：' + raw.__missingChars.join('、'));
            raw = await llm(reqSystem, JSON.stringify(payload), context || '', true);
            bible = mergeBibleIncremental(existingBible, raw || {}, episode?.title || '');
            const missing = [...new Set([...importantSpeakers, ...flashbackNames])].filter(
                sp => !matchEntry(bible.characters, sp, [])
            );
            if (attempt === 0 && missing.length > 0) {
                raw = { __missingChars: missing };
                continue;
            }
            break;
        }
        const mergedAssets = engine.plan?.mergeExtractedAssets
            ? engine.plan.mergeExtractedAssets(project?.assets || [], {
                characters: bible.characters,
                scenes: bible.scenes,
                props: bible.props,
            }, newAsset)
            : (project?.assets || []);

        return {
            bible,
            assets: mergedAssets,
            warnings: uniqueStrings(raw?.warnings || [], 200),
        };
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

        // 合并总表与画布资产，避免手动新增资产遗漏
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
                    (c.description || asset?.description) ? `- 外貌与穿搭设定：${c.description || asset?.description}` : '',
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
                    p.visibleText?.length ? `- 逐字文字内容：\n${p.visibleText.map(item => '  - ' + item).join('\n')}` : '',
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
                    const paceLabel = seg.paceMode === 'performance' ? '情绪特写表演档' : '常规对话推进档';
                    return [
                        `## P${String(sIdx + 1).padStart(2, '0')}｜${seg.title || ('第 ' + (sIdx + 1) + ' 段')}｜${seg.seconds || 12} 秒｜${paceLabel}`,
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
        findBibleEntry,
        buildOrMergeProjectBible,
        renderBibleWorkspaceFiles,
    };
})();
