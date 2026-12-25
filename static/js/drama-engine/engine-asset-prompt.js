/* global window */
(function () {
    'use strict';
    const root = typeof window !== 'undefined' ? window : globalThis;
    const engine = root.DramaEngine = root.DramaEngine || {};

    const CHAR_LORA_TAIL = '光影层次感，电影质感，艺术氛围，高级的氛围感，梦幻，';

    // Exact 3.0.9 gpt-3d-drama-assets topFace vocabulary (used when assembling English topFace prompts)
    const TOPFACE_GENDER = {
        MALE: 'Adult male romantic lead: exceptionally handsome, elegant masculine features, fine bone definition and magnetic eyes. Refined youthful vitality, not a rugged or stern mature casting default.',
        MALE_EA: 'Adult East Asian male romantic lead: top-tier idol beauty, exquisitely sculpted features, a fresh youthful adult face and magnetic brow-eye tension. Sharp attraction with elegant delicacy, not an ordinary actor headshot.',
        MALE_WESTERN: 'Adult male romantic lead: exceptionally handsome, delicately refined masculine features, fine precise bone definition and luminous magnetic eyes. Fresh youthful vitality — boyishly clean, no ruggedness, no stubble, no stern or weathered maturity, not a default office or mature casting.',
        FEMALE: 'Adult female romantic lead: exceptionally beautiful, delicately sculpted facial contours, captivating eyes, exquisite nose and lips. Luminous romantic presence, expressive and alive rather than doll-like.',
    };
    const TOPFACE_SHAPE = {
        EA_SHARP: 'Facial architecture: a refined angular oval, lifted fine cheekbones and a chiseled jaw with a softly squared chin. Fuller precisely groomed brows. Razor-sharp cat-eye eye shape; elongated, subtly lifted outer corners; deep naturally defined double eyelids. A prominent high nose bridge, straight narrow nasal profile with an elegantly tapered blade-like ridge, finely projected delicate tip and fine nasal wings — exquisitely sculpted yet youthful, never bulbous. Crisp M-shaped Cupid\'s bow, a fine upper lip and softly full lower lip.',
        HEART: 'Facial architecture: a delicate heart-shaped oval, softly lifted cheeks and a tapering jaw with a rounded chin. Fine curved brows frame luminous open almond eyes with level tapered corners; the upper lids gently cover the irises. A slim softly concave nose bridge and delicately lifted tip. A shallow rounded Cupid\'s bow, a defined central lip bead and softly full lower lip.',
        EA_CLEAR: 'Facial architecture: a graceful oval, smooth lifted cheeks and an elegant jaw ending in a rounded chin. Fine straight brows with airy brow-eye spacing. Long, lucid eyes with a gently curved upper lid, flatter lower lid and finely tapered level corners; clear natural eyelid folds. A slender high nose bridge, softly concave profile and fine lifted tip. A shallow rounded lip bow and delicately full lower-lip center.',
        LINEAR: 'Facial architecture: a slender oval, high fine cheek contours and a long clean jaw ending in an oval chin. Long straight brows sit close above narrow elongated eyes with shallow lid folds and subtly lifted corners. A slender straight nose bridge, compact squared tip and fine nasal wings. A horizontally elegant mouth, restrained angular upper-lip bow and softly fuller lower lip.',
        SCULPTED: 'Facial architecture: an elegantly sculpted oval, high cheekbone facets and a restrained jaw angle ending in a softly squared chin. Tapered angled brows closely frame long almond eyes with defined lid folds and elongated level corners. A high narrow, gently convex nose bridge and finely projected tip. A broad shallow Cupid\'s bow, clearly articulated upper-lip volume and a controlled full lower lip.',
        DIAMOND: 'Facial architecture: a fine diamond-shaped oval, delicate cheekbone peaks and softly supported cheeks flowing into a rounded chin. Gently rising brows frame long soft eyes with shallow lid folds and faintly lowered outer corners. A slender gently convex nose bridge and small rounded tip. A narrow peaked lip bow, distinct central upper-lip prominence and a rounded lower edge.',
    };
    const TOPFACE_CONTRAST = {
        RICH: 'Vivid, strong-featured beauty: fuller dark brows, more defined eye makeup with visible soft eyeliner tracing upper and subtle lower lash line, enhanced eye contour depth, more visible tinted lip color with clean finish. Concentrated brow-eye intensity, luminous cheeks, fine bone structure.',
        CLEAR: 'Translucent, light-featured beauty: softly graded brows, fine but clearly visible lash-line definition, luminous eyelids and a clear rosy lip tint. Delicate contrast, fully finished features; the eye corners, nose tip and lip contours stay precise.',
    };
    const TOPFACE_PROFILE = {
        COOL: 'A composed, magnetic gaze, quiet intent in the eyes and a relaxed mouth. Refined cool elegance, alluring rather than angry, tired or severe.',
        VIVID: 'Bright, responsive eyes and a slight knowing smile. Vivid, fashionable romantic presence, with living warmth and controlled playful confidence.',
        FRESH: 'An attentive, gently welcoming gaze; quiet warmth at the mouth corners, soft facial tension and an unhurried presence. Refined luminous freshness, without a vacant stare or forced smile.',
    };
    const TOPFACE_MAKEUP = {
        GENERAL: 'Makeup: polished, complete beauty grooming with precise brows, finely resolved lash roots, shape-preserving eye definition and a beautifully finished lip tint. Follow the selected facial contrast and shapes; makeup enhances the face without replacing its structure.',
        EA_MALE: 'Makeup: polished and complete K-idol grooming, noticeably more makeup presence than minimal grooming but NOT heavy influencer or theatrical makeup. Precisely groomed brows, visible soft lash-line definition and a clean tinted lip finish; intensity follows the selected facial contrast.',
    };

    const GPT3D_ZH_PREFIX = '16:9 横版高精度 3D CG 漫剧角色设定图，半写实动漫造型，纯白背景。';
    const GPT3D_ZH_SUFFIX = '画面左侧 2/3 水平并排正面全身、严格 90 度侧面全身与完整背面全身三个等高视图，右侧 1/3 为超大正面胸像近景，四处视图为同一角色且服装配饰完全一致，双手自然垂放空手无持物，柔和均匀棚拍布光，3D 次世代动漫渲染，细腻皮肤与布料物理材质，全局光照，画面纯净无标题、边框、水印或文字。';
    const GPT3D_NONHUMAN_PREFIX = '16:9 横版高精度 3D CG 漫剧非人角色设定图，纯白背景，无人类身体或人脸。';
    const GPT3D_NONHUMAN_SUFFIX = '呈现主体正面、侧面与关键细节多角度完整结构，柔和均匀棚拍布光，3D 次世代渲染，物理材质与清晰轮廓，画面纯净无标题、边框、水印或文字。';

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

    function assembleTopFaceEnglishPrompt(topFace) {
        if (!topFace || typeof topFace !== 'object') return '';
        const gender = TOPFACE_GENDER[topFace.gender];
        const shape = TOPFACE_SHAPE[topFace.faceShape];
        const contrast = TOPFACE_CONTRAST[topFace.contrast];
        const profile = TOPFACE_PROFILE[topFace.profile];
        const makeup = TOPFACE_MAKEUP[topFace.makeup];
        const casting = cleanText(topFace.casting, 400);
        const styling = cleanText(topFace.styling, 1000);
        if (!gender || !shape || !contrast || !profile || !makeup || !casting || !styling) return '';
        const irises = cleanText(topFace.irises, 80) || 'deep dark brown';
        const complexion = cleanText(topFace.complexion, 200) || 'Luminously cool white complexion.';
        return [
            'One landscape 16:9 character sheet, exactly four views, pure-white background and narrow white gutters. The left section occupies approximately 40 percent of the canvas and contains one large strictly front-facing close-up showing the entire hairstyle, head, neck and a little shoulder. The right section occupies approximately 60 percent and contains three equal-width full-height columns arranged horizontally: full-body front, full-body 90-degree side facing image-left, and full-body back. All three full-body figures have the same scale and aligned feet. Show the complete head, hair and footwear with clear margin.',
            casting,
            gender,
            shape,
            `The irises are ${irises}; they have sparkling star-point catchlights and an almost glass-like dreamy clarity.`,
            contrast,
            profile,
            `Skin: bright, radiant and even-toned. ${complexion}`,
            makeup,
            styling,
            'The complete selected outfit and its wearing state are identical in all four views. Pure-white background and panel gutters, soft diffused frontal key light, subtle floor-contact shadows, no scenery, no text, no watermark or UI.',
        ].join('\n\n');
    }

    function wrapGpt3dCharacterSheet(bodyText, nonHuman = false) {
        const clean = stripCharacterNegativeBlock(cleanText(bodyText, 5000));
        if (!clean) return '';
        const hasSheet = /16:9|四视图|三视图|三个全身视图|正面全身/u.test(clean);
        if (hasSheet) return clean;
        if (nonHuman) return GPT3D_NONHUMAN_PREFIX + '\n\n' + clean + '\n\n' + GPT3D_NONHUMAN_SUFFIX;
        return GPT3D_ZH_PREFIX + '\n\n' + clean + '\n\n' + GPT3D_ZH_SUFFIX;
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

    const MANJU_HEADER = '画面左侧是超大人物脸部胸像正面特写正视镜头，画面右侧水平并排3张全身立绘，依次为正面全身、45°侧面全身，背面全身。纯白色背景，3D次世代动漫渲染，漫剧厚涂质感，精细材质渲染，国漫电影级光影，精致细腻的动漫骨相，非对称剪影设计。';
    const MANJU_FOOTER = '16:9 横版，四视图同脸、同发型、同衣装鞋饰，左右均以人物自身为准。正面交代三个身份锚点，侧面突出非对称轮廓，背面交代服饰结构；三张全身等高，头顶鞋底完整、双手自然垂落。85mm 人像镜头感，柔和主光、侧逆轮廓光、发丝光；纯白底仅留极轻接触阴影。';
    const MANJU_DEFAULT_NEGATIVE = '负面提示词：写实照片、油光满面、塑料皮肤、蜡像脸、过度磨皮、浓妆艳抹、成块卡片发、四视图不一致、左右对称失去标志物、驼背弯腰、跪地、动态摆拍、手指错误、手持道具武器、新增伤痕血迹、渐变或场景背景、文字水印Logo、多余人物。';

    function formatManjuCharacterPrompt(rawPrompt) {
        let text = stripMechanicalPrefix(cleanText(rawPrompt, 6000));
        if (!text) return '';
        let negLine = '';
        const negMatch = text.match(/(?:\r?\n)+\s*(负面提示词[：:][\s\S]*)$/u);
        if (negMatch) {
            negLine = negMatch[1].trim().replace(/\s+/gu, ' ');
            text = text.slice(0, negMatch.index).trim();
        }
        text = stripCharacterLoraTail(text);
        // Ensure clean paragraph breaks between header, body, footer, and negative block
        text = text
            .replace(/(非对称剪影设计。)[ \t]*(?!\n)/u, '$1\n\n')
            .replace(/(?<!\n)[ \t]*(16:9\s*横版[，,]?\s*四视图同脸)/u, '\n\n$1');
        const hasHeader = /画面左侧是超大人物脸部胸像|3D次世代动漫渲染/u.test(text.slice(0, 140));
        const hasFooter = /16:9\s*横版.*四视图同脸|三张全身等高/u.test(text);
        const parts = [];
        if (!hasHeader) parts.push(MANJU_HEADER);
        parts.push(text);
        if (!hasFooter) parts.push(MANJU_FOOTER);
        parts.push(negLine || MANJU_DEFAULT_NEGATIVE);
        return parts.filter(Boolean).join('\n\n').replace(/\n{3,}/gu, '\n\n');
    }

    function promptFileForAssetKind(kind, style = '真人写实', options = {}) {
        const rule = engine.skills?.resolveAssetPromptRule
            ? engine.skills.resolveAssetPromptRule(kind, style, options)
            : (style === '3D 漫剧' ? (kind === 'character' ? 'manju-3d' : kind === 'scene' ? 'gpt-3d-scene' : 'shared-3d-prop') : (kind === 'character' ? 'gpt-realistic' : kind === 'scene' ? 'realistic-scene' : 'shared-prop'));
        const map = {
            'gpt-3d': 'gpt-3d-drama-assets/references/character.md',
            'manju-3d': 'manju-character-design/references/提示词模板.md',
            'studio-3d': 'studio-assets-3d/SKILL.md',
            'gpt-3d-scene': 'gpt-3d-drama-assets/references/scene.md',
            'realistic-single': 'studio-character-assets/SKILL.md',
            'gpt-realistic': 'gpt-live-action-character-sheet/SKILL.md',
            'realistic-scene': 'studio-scene-assets/SKILL.md',
        };
        return map[rule] || 'shared-assets/SKILL.md';
    }

    async function buildAssetImagePrompt(ctx) {
        const { asset, episode, project, llm, message, comfySingleStage = false, imageRoute = '', useXianGong3dScene = false } = ctx;
        const style = project?.style || '真人写实';
        const is3d = /3D\s*漫剧|漫剧\s*3D/iu.test(style);
        const nonHuman = isNonHumanIcon(asset);
        const routeOpts = { comfySingleStage, imageRoute, useXianGong3dScene };
        const promptRule = engine.skills?.resolveAssetPromptRule
            ? engine.skills.resolveAssetPromptRule(asset.kind, style, routeOpts)
            : (is3d ? (asset.kind === 'character' ? (imageRoute === 'gpt-image' ? 'gpt-3d' : 'manju-3d') : 'gpt-3d-scene') : 'gpt-realistic');

        const skillDoc = engine.skills?.getAssetPromptInstructions
            ? await engine.skills.getAssetPromptInstructions(asset.kind, style, routeOpts)
            : await engine.loadPrompt(asset.kind === 'character' ? '04A-人物资产图.md' : asset.kind === 'scene' ? '04B-场景资产图.md' : '04C-物品资产图.md');

        const kindMap = { character: '人物', scene: '场景', prop: '物品' };
        const source = gatherEpisodeSourceForAsset(asset, episode);
        const bibleEntry = engine.bible?.findBibleEntry ? engine.bible.findBibleEntry(project, asset) : null;
        const baseProfile = findBaseCharacterProfile(asset, project?.assets || [], bibleEntry);

        const payload = {
            style,
            promptRule,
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

        let taskGuide = '';
        if (asset.kind === 'character') {
            if (nonHuman) {
                taskGuide = '本次为【非人角色】撰写设定图提示词，严格呈现其非人形态与材质结构，严禁出现人类身体或人脸。只输出合法 JSON：`{"prompt":"完整中文提示词","named":false}`。';
            } else if (promptRule === 'gpt-3d') {
                taskGuide = '本次为【GPT 生图 · 3D 漫剧人物】按随附 `gpt-3d-drama-assets` 规则输出：仅在 `prompt` 中写 400–700 汉字的纯中文长相正文（不写画幅、四视图版式、布光与英文关键词，供下游视频提示词读外观）；有具体姓名的成年人物必须另附 `"named":true` 与完整 `topFace`（由程序拼装英文顶级建模脸四视图 `imagePrompt` 提交给 GPT 生图）。只输出合法 JSON：`{"prompt":"纯中文长相正文","named":false,"topFace":null}`。';
            } else if (promptRule === 'manju-3d') {
                taskGuide = '本次为【3D 漫剧人物四视图卡】严格按随附 `manju-character-design`（出稿规范 + 设计法则 + 提示词模板）撰写单人四视图人物卡（约 650–850 字，严格分 4 个自然段用 \\n\\n 分隔）：\n' +
                    '第1段固定版式头：`画面左侧是超大人物脸部胸像正面特写正视镜头，画面右侧水平并排3张全身立绘，依次为正面全身、45°侧面全身，背面全身。纯白色背景，3D次世代动漫渲染，漫剧厚涂质感，精细材质渲染，国漫电影级光影，精致细腻的动漫骨相，非对称剪影设计。`\n' +
                    '第2段核心人物描写：姓名、年龄区间、体型体态、脸型五官、发型发饰、上身服装（明确 3 个身份记忆锚点 + 左右非对称剪影设计）、下身鞋袜，最后写明唯一高饱和点缀色只出现于何处（严禁写“美丽/帅气”空词堆砌，忠实原稿胎记/伤疤/补丁/衣装与身份）。\n' +
                    '第3段固定构图收尾：`16:9 横版，四视图同脸、同发型、同衣装鞋饰，左右均以人物自身为准。正面交代三个身份锚点，侧面突出非对称轮廓，背面交代服饰结构；三张全身等高，头顶鞋底完整、双手自然垂落。85mm 人像镜头感，柔和主光、侧逆轮廓光、发丝光；纯白底仅留极轻接触阴影。`\n' +
                    '第4段独立负面词：`负面提示词：写实照片、油光满面、塑料皮肤、蜡像脸、过度磨皮、浓妆艳抹、成块卡片发、四视图不一致、左右对称失去标志物、驼背弯腰、跪地、动态摆拍、手指错误、手持道具武器、新增伤痕血迹、渐变或场景背景、文字水印Logo、多余人物。`\n' +
                    '不要在 `prompt` 里加 Markdown 标题、代号说明或代码块，只放这 4 段可直接生图的完整提示词。只输出合法 JSON：`{"prompt":"完整4段提示词"}`。';
            } else {
                taskGuide = '本次为【真人写实人物】按随附 `gpt-live-action-character-sheet` 规则输出 800–1100 字完整中文定妆图提示词（段落间用 \\n\\n 换行，严格忠实原稿性别、年龄、发型与穿搭，不另设负面提示词块）。只输出合法 JSON：`{"prompt":"完整可生图提示词"}`。';
            }
        } else if (asset.kind === 'scene') {
            taskGuide = is3d
                ? '本次为【3D 漫剧场景空镜】严格按随附 `gpt-3d-drama-assets` 场景规则撰写 800–1200 字完整单幅 16:9 3D CG 环境提示词：先写 5 段自然中文（开篇交代场景名+时点+单幅横版3D CG漫剧环境空镜+建立镜头；主体建筑结构与细节；前景/中景/远景空间与地面状态；光影天气与纵深；动漫风格3D CG材质渲染与画面纯净无人物文字），最后另起一段附加按场景定制的英文 3D CG 渲染关键词（以 `anime-style 3D CG environment, stylized semi-realistic environment, ...` 开头）。严禁出现任何人物、人影、动物或手持物。只输出合法 JSON：`{"prompt":"完整可生图提示词"}`。'
                : '本次为【真人写实场景空镜】按随附 `studio-scene-assets` 规则撰写 1200–2200 字完整长版中文摄影空镜提示词（自然段落用 \\n\\n 分隔，严禁出现人物、人影、独立负面词块或梦幻尾句）。只输出合法 JSON：`{"prompt":"完整可生图提示词"}`。';
        } else {
            taskGuide = is3d
                ? '本次为【3D 漫剧关键剧情物品】按随附物品展示图规则撰写 400–600 字单件物品静物图提示词：第1段用中文写清物品名、「单件物品静物图，高精度 3D CG 渲染，干净浅灰纯色背景，无人物、无场景陈设」、造型尺度、材质磨损、若含纸面/契约文字则用中文引号逐字写出、以及电影级棚拍光与接触阴影；第2段另起一段附加英文 3D CG 物品渲染关键词（以 `high-detail 3D CG prop render, ...` 开头，以 `clean plain background, no character, no text` 或有字时保留文字说明结尾）。只输出合法 JSON：`{"prompt":"完整可生图提示词"}`。'
                : '本次为【关键剧情物品】按随附物品产品展示图规则撰写清晰干净的单件物品提示词（浅灰底、含原稿逐字文字、无人物手部）。只输出合法 JSON：`{"prompt":"完整可生图提示词"}`。';
        }

        const system = skillDoc + '\n\n' + taskGuide;
        message?.('正在按 3.0.9 Skill（' + promptRule + '）生成「' + asset.name + '」的' + style + '图片提示词…');

        let lastErr = '';
        let bestPrompt = '';
        let bestTopFace = null;
        const minLen = asset.kind === 'scene'
            ? (is3d ? 650 : 1000)
            : (asset.kind === 'prop' ? (is3d ? 320 : 220) : (nonHuman ? 60 : (promptRule === 'gpt-3d' ? 360 : (promptRule === 'manju-3d' ? 520 : 650))));

        for (let attempt = 0; attempt < 3; attempt++) {
            const reqSystem = attempt === 0 ? system : (system + '\n\n【重试修正要求】' + lastErr);
            const reqPayload = attempt === 0 ? payload : { ...payload, retryReason: lastErr };
            const raw = await llm(reqSystem, JSON.stringify(reqPayload), '', true);
            let prompt = stripMechanicalPrefix(cleanText(raw?.prompt, 6000));
            if (asset.kind === 'character' && !nonHuman && payload.gender) {
                const head = prompt.slice(0, 180);
                if (payload.gender === '女' && /(?:中年男性|年轻男性|青年男性|成年男性|中国男性|男性角色|一位男性)/u.test(head) && !/女性|女孩|少女|女士|少妇|老妇|妇人/u.test(head)) {
                    lastErr = '主角性别设定为女性，首段写成了男性，请修正。';
                    continue;
                }
                if (payload.gender === '男' && /(?:中年女性|年轻女性|青年女性|成年女性|中国女性|女性角色|一位女性)/u.test(head) && !/男性|男孩|少年|男士|老汉/u.test(head)) {
                    lastErr = '主角性别设定为男性，首段写成了女性，请修正。';
                    continue;
                }
            }
            if (prompt.length > bestPrompt.length) {
                bestPrompt = prompt;
                bestTopFace = raw?.named && raw?.topFace ? raw.topFace : bestTopFace;
            }
            if (prompt.length < minLen) {
                if (attempt < 2) {
                    lastErr = `上一次仅输出 ${prompt.length} 字过于简略，请按 Skill 要求完整展开全部细节，确保正文不少于 ${minLen} 字。`;
                    continue;
                }
                if (bestPrompt.length < 60) {
                    lastErr = '提示词过短或为空，请按规则完整展开描写。';
                    continue;
                }
            }
            let finalPrompt = bestPrompt.length > prompt.length ? bestPrompt : prompt;
            if (asset.kind === 'character') {
                if (nonHuman) {
                    finalPrompt = is3d ? wrapGpt3dCharacterSheet(finalPrompt, true) : stripCharacterNegativeBlock(finalPrompt);
                } else if (promptRule === 'manju-3d') {
                    finalPrompt = formatManjuCharacterPrompt(finalPrompt);
                } else if (promptRule === 'gpt-3d') {
                    finalPrompt = wrapGpt3dCharacterSheet(finalPrompt, false);
                } else {
                    finalPrompt = ensureCharacterLoraTail(finalPrompt);
                }
            } else {
                finalPrompt = stripCharacterLoraTail(finalPrompt);
            }
            if (asset && typeof asset === 'object') {
                asset.promptRule = promptRule;
                if (promptRule === 'gpt-3d' && bestTopFace) {
                    asset.topFace = bestTopFace;
                    asset.imagePrompt = assembleTopFaceEnglishPrompt(bestTopFace) || '';
                } else {
                    asset.topFace = null;
                    asset.imagePrompt = '';
                }
            }
            return finalPrompt;
        }
        if (bestPrompt.length >= 60) {
            let finalPrompt = bestPrompt;
            if (asset.kind === 'character') {
                if (nonHuman) finalPrompt = is3d ? wrapGpt3dCharacterSheet(finalPrompt, true) : stripCharacterNegativeBlock(finalPrompt);
                else if (promptRule === 'manju-3d') finalPrompt = formatManjuCharacterPrompt(finalPrompt);
                else if (promptRule === 'gpt-3d') finalPrompt = wrapGpt3dCharacterSheet(finalPrompt, false);
                else finalPrompt = ensureCharacterLoraTail(finalPrompt);
            } else {
                finalPrompt = stripCharacterLoraTail(finalPrompt);
            }
            if (asset && typeof asset === 'object') {
                asset.promptRule = promptRule;
                asset.topFace = (promptRule === 'gpt-3d' && bestTopFace) ? bestTopFace : null;
                asset.imagePrompt = (promptRule === 'gpt-3d' && bestTopFace) ? (assembleTopFaceEnglishPrompt(bestTopFace) || '') : '';
            }
            return finalPrompt;
        }
        throw new Error(lastErr || '未能生成有效的图片提示词。');
    }

    engine.assetPrompt = {
        CHAR_LORA_TAIL,
        MANJU_HEADER,
        MANJU_FOOTER,
        MANJU_DEFAULT_NEGATIVE,
        promptFileForAssetKind,
        stripMechanicalPrefix,
        stripCharacterNegativeBlock,
        ensureCharacterLoraTail,
        stripCharacterLoraTail,
        formatManjuCharacterPrompt,
        assembleTopFaceEnglishPrompt,
        wrapGpt3dCharacterSheet,
        gatherEpisodeSourceForAsset,
        isNonHumanIcon,
        buildAssetImagePrompt,
    };
})();
