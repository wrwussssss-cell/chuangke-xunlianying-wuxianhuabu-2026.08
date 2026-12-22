/* global window */
(function () {
    'use strict';
    const root = typeof window !== 'undefined' ? window : globalThis;
    const engine = root.DramaEngine = root.DramaEngine || {};

    function cleanText(value, limit = 6000) {
        return String(value ?? '').replace(/\r\n?/gu, '\n').trim().slice(0, limit);
    }

    function stripMechanicalPrefix(prompt) {
        return String(prompt || '')
            .replace(/^\s*(?:制作画风|出图主体|定妆构图)[：:][^\r\n]*\r?\n?/gmu, '')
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

    function findBaseCharacterProfile(asset, assets) {
        if (asset.kind !== 'character') return null;
        const baseName = asset.characterName || asset.name.replace(/[（(][^）)]*造型[）)]$/u, '').trim();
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

    async function buildAssetImagePrompt(ctx) {
        const { asset, episode, project, llm, message } = ctx;
        const style = project?.style || '真人写实';
        const is3D = style === '3D 漫剧';
        const promptFile = is3D ? '03-图片提示词-3D.md' : '03-图片提示词-真人.md';
        const promptDoc = await engine.loadPrompt(promptFile);

        const kindMap = { character: '人物', scene: '场景', prop: '物品' };
        const nonHuman = isNonHumanIcon(asset);
        const source = gatherEpisodeSourceForAsset(asset, episode);
        const baseProfile = findBaseCharacterProfile(asset, project?.assets || []);

        const payload = {
            style,
            kind: kindMap[asset.kind] || asset.kind,
            visualType: asset.kind === 'character' ? (nonHuman ? 'non_human_icon' : 'human') : undefined,
            name: asset.name,
            characterName: asset.characterName || undefined,
            englishName: asset.englishName || undefined,
            gender: asset.gender || baseProfile?.gender || undefined,
            description: cleanText(asset.description, 2000),
            appearance: cleanText(asset.appearance, 600) || undefined,
            baseProfile: baseProfile || undefined,
            episodeTitle: episode?.title || '',
            episodeContext: source,
        };

        const taskGuide = asset.kind === 'character'
            ? (nonHuman
                ? '本次为【非人形系统角色】撰写图片提示词，严格按规则中的「非人形系统角色」标准执行，严禁出现人类肉身或人脸。'
                : '本次为【人物】撰写图片提示词，严格按规则中的「人物」标准执行；出图主体必须是 `' + asset.name + '` 本人，性别与基础外貌严格遵循设定。')
            : asset.kind === 'scene'
                ? '本次为【场景空镜】撰写图片提示词，汇总 `episodeContext` 中该场景全部关键陈设与精确数量，严禁出现人物、人影或手部。'
                : '本次为【关键剧情物品】撰写单品展示图提示词，原稿要求呈现的文字须逐字写清。';

        const system = promptDoc + '\n\n' + taskGuide + '\n只输出合法 JSON：`{"prompt":"完整可生图提示词"}`。';

        message?.('正在生成「' + asset.name + '」的' + style + '图片提示词…');
        let lastErr = '';
        for (let attempt = 0; attempt < 2; attempt++) {
            const reqPayload = attempt === 0 ? payload : { ...payload, retryReason: lastErr };
            const raw = await llm(system, JSON.stringify(reqPayload), '', true);
            const prompt = stripMechanicalPrefix(cleanText(raw?.prompt, 6000));
            if (prompt.length < 60) {
                lastErr = '提示词过短或为空，请按规则完整展开描写。';
                continue;
            }
            // 底线防串性检查（仅当资产明确标定了男/女且非多面体系统时）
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
            return prompt;
        }
        throw new Error(lastErr || '未能生成有效的图片提示词。');
    }

    engine.assetPrompt = {
        stripMechanicalPrefix,
        gatherEpisodeSourceForAsset,
        isNonHumanIcon,
        buildAssetImagePrompt,
    };
})();
