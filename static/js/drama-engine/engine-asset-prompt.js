/* global window */
(function () {
    'use strict';
    const root = typeof window !== 'undefined' ? window : globalThis;
    const engine = root.DramaEngine = root.DramaEngine || {};

    const CHAR_LORA_TAIL = '光影层次感，电影质感，艺术氛围，高级的氛围感，梦幻，';

    function cleanText(value, limit = 6000) {
        return String(value ?? '').replace(/\r\n?/gu, '\n').trim().slice(0, limit);
    }

    function stripMechanicalPrefix(prompt) {
        return String(prompt || '')
            .replace(/^\s*(?:制作画风|出图主体|定妆构图)[：:][^\r\n]*\r?\n?/gmu, '')
            .trim();
    }

    function stripCharacterNegativeBlock(prompt) {
        return String(prompt || '')
            .replace(/\r?\n\s*负面提示词[：:][\s\S]*$/u, '')
            .trim();
    }

    function ensureCharacterLoraTail(prompt) {
        const text = stripCharacterNegativeBlock(prompt);
        if (!text) return '';
        if (/光影层次感[，,]电影质感[，,]艺术氛围[，,]高级的氛围感[，,]梦幻/u.test(text)) return text;
        const body = text.replace(/[，,。.\s]+$/u, '');
        return body + '，' + CHAR_LORA_TAIL;
    }

    function stripCharacterLoraTail(prompt) {
        return String(prompt || '')
            .replace(/[，,\s]*光影层次感[，,]电影质感[，,]艺术氛围[，,]高级的氛围感[，,]梦幻[，,。.\s]*/gu, '')
            .replace(/[，,、；;\s]*(?:无|不含|不带|没有|不出现)梦幻(?:风格)?(?:效果|修饰|尾句|质感)?/gu, '')
            .replace(/[，,]{2,}/gu, '，')
            .trim();
    }

    function gatherEpisodeSourceForAsset(asset, episode) {
        const segments = episode?.segments || [];
        const maxLen = asset.kind === 'scene' ? 5000 : 3500;
        const matched = segments.filter(seg =>
            (seg.assets || []).includes(asset.id) ||
            (asset.kind === 'scene' && seg.sceneId === asset.id)
        );
        const list = matched.length ? matched : segments.filter(seg => String(seg.source || '').includes(asset.name));
        let out = '';
        for (const seg of list) {
            const chunk = '【' + (seg.title || '段落') + '】\n' + String(seg.source || '').trim();
            if (out.length + chunk.length + 2 > maxLen) break;
            out += (out ? '\n\n' : '') + chunk;
        }
        return out || String(episode?.adaptedScript || episode?.originalSource || '').slice(0, maxLen);
    }

    function findBaseCharacterProfile(asset, assets, bibleEntry = null) {
        if (asset.kind !== 'character') return null;
        const baseName = cleanText(bibleEntry?.baseCharacter || asset.characterName || '', 80)
            || asset.name.replace(/[（(][^）)]*[）)]$/u, '').trim();
        if (!baseName) return null;
        const peer = (assets || []).find(a =>
            a.kind === 'character' && a.id !== asset.id &&
            (a.name === baseName || a.characterName === baseName) &&
            (a.description || a.prompt)
        );
        if (!peer) return null;
        return {
            baseName: peer.name,
            gender: peer.gender || '',
            description: cleanText(peer.description, 400),
            promptAnchor: cleanText(peer.prompt, 400),
        };
    }

    function isNonHumanIcon(asset) {
        if (!asset || asset.kind !== 'character') return false;
        return asset.visualType === 'non_human_icon' || asset.entityType === 'voice_only';
    }

    function promptFileForAssetKind(kind) {
        if (kind === 'character') return '04A-人物资产图.md';
        if (kind === 'scene') return '04B-场景资产图.md';
        return '04C-物品资产图.md';
    }

    async function buildAssetImagePrompt(ctx) {
        const { asset, episode, project, llm, message } = ctx;
        const style = project?.style || '真人写实';
        const promptFile = promptFileForAssetKind(asset.kind);
        const promptDoc = await engine.loadPrompt(promptFile);

        const kindMap = { character: '人物', scene: '场景', prop: '物品' };
        const nonHuman = isNonHumanIcon(asset);
        const source = gatherEpisodeSourceForAsset(asset, episode);
        const bibleEntry = engine.bible?.findBibleEntry ? engine.bible.findBibleEntry(project, asset) : null;
        const baseProfile = findBaseCharacterProfile(asset, project?.assets || [], bibleEntry);

        const payload = {
            style,
            visualTone: project?.visualTone || '通透明亮',
            kind: kindMap[asset.kind] || asset.kind,
            visualType: asset.kind === 'character' ? (nonHuman ? 'non_human_icon' : 'human') : undefined,
            name: asset.name,
            characterName: asset.characterName || undefined,
            englishName: asset.englishName || undefined,
            gender: asset.gender || bibleEntry?.gender || baseProfile?.gender || undefined,
            description: cleanText(asset.description || bibleEntry?.description, 2000),
            appearance: cleanText(asset.appearance, 600) || undefined,
            bibleEntry: bibleEntry || undefined,
            baseProfile: baseProfile || undefined,
            episodeTitle: episode?.title || '',
            episodeContext: source,
        };

        const taskGuide = asset.kind === 'character'
            ? (nonHuman
                ? '本次为【非人形系统角色】撰写图片提示词，按规则中的「分支 C · 非人形系统角色」与当前 `style` 执行，严禁出现人类肉身或人脸。'
                : '本次为【' + style + '人物】撰写定妆图提示词，出图主体必须是 `' + asset.name + '` 本人，严格遵循性别与干净常态，不另设负面提示词块，末尾附 ComfyUI LoRA 固定尾句。')
            : asset.kind === 'scene'
                ? '本次为【' + style + '场景空镜】撰写图片提示词，完整吸收 `bibleEntry`（场景总表）与 `episodeContext` 中的全部陈设、精确数量与逐字文字，严禁出现人物、人影或手部。'
                : '本次为【' + style + '关键剧情物品】撰写单品展示图提示词，完整吸收 `bibleEntry`（关键物品表）中的逐字文字。';

        const system = promptDoc + '\n\n' + taskGuide + '\n只输出合法 JSON：`{"prompt":"完整可生图提示词"}`。';

        message?.('正在依据项目总表生成「' + asset.name + '」的' + style + '图片提示词…');
        let lastErr = '';
        let bestPrompt = '';
        const is3d = style === '3D 漫剧';
        const minLen = asset.kind === 'scene'
            ? (is3d ? 550 : 950)
            : (asset.kind === 'prop' ? (is3d ? 320 : 230) : (nonHuman ? 60 : (is3d ? 420 : 600)));

        for (let attempt = 0; attempt < 3; attempt++) {
            const reqSystem = attempt === 0 ? system : (system + '\n\n【重试修正要求】' + lastErr);
            const reqPayload = attempt === 0 ? payload : { ...payload, retryReason: lastErr };
            const raw = await llm(reqSystem, JSON.stringify(reqPayload), '', true);
            let prompt = stripMechanicalPrefix(cleanText(raw?.prompt, 6000));
            if (asset.kind === 'character' && !nonHuman && payload.gender) {
                const head = prompt.slice(0, 120);
                if (payload.gender === '女' && /(?:中年男性|年轻男性|青年男性|成年男性|中国男性|男性角色|一位男性)/u.test(head) && !/女性|女孩|少女|女士/u.test(head)) {
                    lastErr = '主角性别设定为女性，首段写成了男性，请修正。';
                    continue;
                }
                if (payload.gender === '男' && /(?:中年女性|年轻女性|青年女性|成年女性|中国女性|女性角色|一位女性)/u.test(head) && !/男性|男孩|少年|男士/u.test(head)) {
                    lastErr = '主角性别设定为男性，首段写成了女性，请修正。';
                    continue;
                }
            }
            if (prompt.length > bestPrompt.length) bestPrompt = prompt;
            if (prompt.length < minLen) {
                if (attempt < 2) {
                    lastErr = `上一次仅输出 ${prompt.length} 字过于简略，请完整展开全部空间/外貌/光影与材质细节，确保正文不少于 ${minLen} 字（不要缩短总结）。`;
                    continue;
                }
                if (bestPrompt.length < 60) {
                    lastErr = '提示词过短或为空，请按规则完整展开描写。';
                    continue;
                }
            }
            let finalPrompt = bestPrompt.length > prompt.length ? bestPrompt : prompt;
            if (asset.kind === 'character' && !nonHuman) {
                finalPrompt = ensureCharacterLoraTail(finalPrompt);
            } else {
                finalPrompt = stripCharacterLoraTail(finalPrompt);
            }
            return finalPrompt;
        }
        if (bestPrompt.length >= 60) {
            return (asset.kind === 'character' && !nonHuman)
                ? ensureCharacterLoraTail(bestPrompt)
                : stripCharacterLoraTail(bestPrompt);
        }
        throw new Error(lastErr || '未能生成有效的图片提示词。');
    }

    engine.assetPrompt = {
        CHAR_LORA_TAIL,
        promptFileForAssetKind,
        stripMechanicalPrefix,
        stripCharacterNegativeBlock,
        ensureCharacterLoraTail,
        gatherEpisodeSourceForAsset,
        isNonHumanIcon,
        buildAssetImagePrompt,
    };
})();
