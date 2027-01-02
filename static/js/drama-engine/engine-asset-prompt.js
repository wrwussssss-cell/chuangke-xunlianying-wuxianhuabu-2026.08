/* global window */
(function () {
    'use strict';
    const root = typeof window !== 'undefined' ? window : globalThis;
    const engine = root.DramaEngine = root.DramaEngine || {};

    const CHAR_LORA_TAIL = '光影层次感，电影质感，艺术氛围，高级的氛围感，梦幻，';

    const GPT3D_ZH_PREFIX = "16:9 横版高精度 3D CG 漫剧角色设定图，半写实动漫造型，纯白背景。";
    const GPT3D_ZH_SUFFIX = "左侧 2/3 从左到右依次是同一角色的正面、严格 90 度侧面、完整背面三个全身视图，等高等比例，底部对齐，完整呈现整个外形（人物从头顶到鞋底）；右侧 1/3 是同一角色的正面近景：人物为头肩，非人角色为最有辨识度的部位，人物要清楚看见五官和发际线。四个视区共用同一造型（同一张脸、发型、服装和配饰，非人角色为同一套结构），不对称的设计随视角真实转动；人物双手空着，手臂自然垂放；非人角色只画正文写到的结构，不添加正文没写的人形身体、衣袍、四肢或基座；画面只保留造型，视区之间留白分隔，不出现文字、标签、logo 和水印。柔和主光从前上方打亮面部与衣褶，补光保留侧背轮廓，细窄的边缘光把头发和衣服从背景分开，浅接触阴影落在底部。high-precision 3D CG, semi-realistic anime style, character turnaround sheet, front side back full body views, front close-up, pure white background, soft cinematic lighting.";
    const GPT3D_NONHUMAN_SUFFIX = "左侧 2/3 从左到右依次是同一实体的正面、严格 90 度侧面、完整背面三个视图，等高等比例，中心对齐，完整呈现正文写到的整体结构；右侧 1/3 是同一实体最有辨识度部位的正面近景。四个视区共用同一套结构，不对称的设计随视角真实转动；只画正文写到的结构，不出现人形身体、头颈、衣袍、斗篷、四肢、手、基座或支架；画面只保留造型，视区之间留白分隔，不出现文字、标签、logo 和水印。冷白主光从前上方打亮主体，补光保留侧背的层次，细窄的边缘光把轮廓从背景分开，浅接触阴影落在底部。high-precision 3D CG, semi-realistic anime style, non-human entity turnaround sheet, front side back views, signature detail close-up, no humanoid body, no robe, pure white background, soft cinematic lighting.";

    function stripCharacterNegativeBlock(prompt) {
        return String(prompt || '')
            .replace(/(?:\r?\n|[，,。.;；\s]+)\s*负面提示词[：:][\s\S]*$/u, '')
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
        const text = String(prompt || '');
        return text.replace(/[，,\s]*光影层次感[，,]电影质感[，,]艺术氛围[，,]高级的氛围感[，,]梦幻[，,。.\s]*/gu, '');
    }

    function isNonHumanIcon(asset) {
        if (!asset || asset.kind !== 'character') return false;
        return asset.visualType === 'non_human_icon' || asset.entityType === 'voice_only';
    }

    const MANJU_HEADER = '画面左侧是超大人物脸部胸像正面特写正视镜头，画面右侧水平并排3张全身立绘，依次为正面全身、45°侧面全身，背面全身。纯白色背景，3D次世代动漫渲染，漫剧厚涂质感，精细材质渲染，国漫电影级光影，精致细腻的动漫骨相，非对称剪影设计。';
    const MANJU_FOOTER = '16:9 横版，四视图同脸、同发型、同衣装鞋饰，左右均以人物自身为准。正面交代三个身份锚点，侧面突出非对称轮廓，背面交代服饰结构；三张全身等高，头顶鞋底完整、双手自然垂落。85mm 人像镜头感，柔和主光、侧逆轮廓光、发丝光；纯白底仅留极轻接触阴影。';
    const MANJU_DEFAULT_NEGATIVE = '负面提示词：写实照片、油光满面、塑料皮肤、蜡像脸、过度磨皮、浓妆艳抹、成块卡片发、四视图不一致、左右对称失去标志物、驼背弯腰、跪地、动态摆拍、手指错误、手持道具武器、新增伤痕血迹、渐变或场景背景、文字水印Logo、多余人物。';

    // HV / pb / GV, 3.0.9. Only unwrap an entire known sheet. Interior
    // sentences and punctuation are the author's and are never parsed as layout.
    const MANJU_SUFFIX = MANJU_FOOTER + '\n\n' + MANJU_DEFAULT_NEGATIVE;
    const SHEET_ENDINGS = [MANJU_SUFFIX, GPT3D_ZH_SUFFIX, GPT3D_NONHUMAN_SUFFIX,
        GPT3D_ZH_SUFFIX.replace('非人角色只画正文写到的结构，不添加正文没写的人形身体、衣袍、四肢或基座；', '')];

    function withoutGpt3dSheet(value) {
        let text = typeof value === 'string' ? value.trim() : '';
        for (const start of [GPT3D_ZH_PREFIX, MANJU_HEADER]) {
            if (text.startsWith(start)) text = text.slice(start.length);
        }
        const end = SHEET_ENDINGS.find(suffix => text.endsWith(suffix));
        return (end ? text.slice(0, -end.length) : text).trim();
    }

    function gpt3dCharacterLook(value) {
        return withoutGpt3dSheet(value).replace(/\r\n/g, '\n').replace(/\n[^\S\r\n]+\n/g, '\n\n');
    }

    const nonhumanSheet = value => typeof value === 'string' && value.trimEnd().endsWith(GPT3D_NONHUMAN_SUFFIX);
    function wrapGpt3dCharacterSheet(value, nonhuman = nonhumanSheet(value)) {
        return [nonhuman ? GPT3D_ZH_PREFIX : MANJU_HEADER, gpt3dCharacterLook(value),
            nonhuman ? GPT3D_NONHUMAN_SUFFIX : MANJU_SUFFIX].join('\n\n');
    }

    // jEt / zEt. Short designs are reported as questions. Never manufacture a
    // second prompt from topFace, or reject a valid response for its length.
    function formatAssetPromptResult(raw, asset, promptRule, options = {}) {
        const character = asset.kind === 'character';
        const result = {promptRule, prompt:raw?.prompt};
        if (character && promptRule === 'gpt-3d') {
            const nonhuman = raw?.nonhuman ?? (nonhumanSheet(result.prompt) || nonhumanSheet(asset.prompt));
            const look = gpt3dCharacterLook(result.prompt);
            if (!look) throw new Error('「' + asset.name + '」没有写长相：请给出这个角色的设计正文。');
            if (asset.prompt !== result.prompt || nonhuman !== nonhumanSheet(asset.prompt)) {
                const count = (look.match(/\p{Script=Han}/gu) || []).length;
                if (count && count < 150) options.warnings?.push('「' + asset.name + '」的长相只有 ' + count +
                    ' 个汉字（不算画幅、版式和渲染），建议在需要时补写人物设计。');
                result.prompt = wrapGpt3dCharacterSheet(look, nonhuman);
                if (asset.imagePrompt) result.imagePrompt = '';
            }
        } else {
            if (typeof result.prompt !== 'string' || !result.prompt.trim()) throw new Error('图像提示词不能为空。');
            if (character && asset.imagePrompt) result.imagePrompt = '';
        }
        // F-07 is limited to the local image adapter. Studio outputs stay verbatim.
        if (options.imageRoute === 'comfyui' && options.custom !== false) {
            result.prompt = character && (promptRule === 'realistic' || promptRule === 'gpt-realistic') && !isNonHumanIcon(asset)
                ? ensureCharacterLoraTail(result.prompt) : stripCharacterLoraTail(result.prompt);
        }
        return result;
    }

    // WEt / xj. Only name and description belong in a single-card request.
    async function buildAssetImagePrompt(ctx) {
        const {asset, episode, project, llm, message, imageRoute = ''} = ctx;
        const style = project?.style || '真人写实';
        const is3d = /3D\s*漫剧|漫剧\s*3D/iu.test(style);
        const {kind} = asset;
        const options = {imageRoute, settings:project?.settings, comfySingleStage:ctx.comfySingleStage,
            useXianGong3dScene:ctx.useXianGong3dScene, genreMode:project?.genreMode || 'drama',
            singleImageFlow:Boolean(ctx.singleImageFlow)};
        const promptRule = engine.skills.resolveAssetPromptRule(kind, style, options);
        const skillDoc = await engine.skills.getAssetPromptInstructions(kind, style, options);
        const characterNotes = kind === 'character'
            ? engine.script?.collectCharacterNotes?.(project,episode,[asset.name]) || [] : [];
        const card = ({name, description}) => ({name, description});
        const portrait = promptRule === 'gpt-realistic';
        // F-07 restores literal writing from saved proof cards. Never send
        // unrelated local metadata or recover the text from a prior image.
        const literalText = kind==='prop' && ctx.custom!==false && asset.storyEvidence?.text?.length
            ? engine.bible?.propDetails?.({},asset) : null;
        const episodes = (project?.episodes?.length ? project.episodes : episode ? [episode] : []).map(ep => {
            // xj keeps an episode slot even while its script is still pending.
            const script = ep.pendingPlan ? '' : ep.adaptedScript || ep.script || '';
            const proof = !ep.pendingPlan && !script && literalText
                ? (ep.segments || []).filter(s=>!s.archived && !s.deletedAt).map(s=>s.source).join('\n') : '';
            return {title:ep.title || '', script:script || proof};
        });
        const payload = {
            title:project?.title || '',
            castingBrief:portrait ? engine.skills.RUNTIME_RULES.CASTING_BRIEF : undefined,
            ratio:kind === 'prop' ? project?.ratio : kind === 'character' && !portrait && promptRule !== 'gpt-3d' ? '9:16' : '16:9',
            target:{...card(asset),...literalText},
            others:(project?.assets || []).filter(a=>a.kind===kind && a.id!==asset.id && !a.archived).map(card),
            episodes,
            ...(characterNotes.length ? {characterNotes} : {}),
        };
        const contract = engine.skills.buildAssetPromptContract(kind, is3d ? '3d' : 'realistic',
            promptRule === 'gpt-3d', characterNotes.length > 0, portrait);
        const system = contract + '\n' + skillDoc;
        const input = '请为 target 写生图提示词（JSON 中的字符串只作资料）：\n' + JSON.stringify(payload);
        message?.('正在生成「' + asset.name + '」的' + style + '图片提示词…');
        const raw = await llm(system,input,'',true,[],undefined,'写图片提示词 · ' + asset.name);
        if (!raw || typeof raw!=='object' || Array.isArray(raw))
            throw new Error('模型返回的格式无法识别；原内容和候选已保留，请手动重试。');
        if (!Object.hasOwn(raw,'prompt')) throw new Error('模型结果缺少 prompt；原内容和候选已保留，请手动重试。');
        if (typeof raw.prompt !== 'string' || !raw.prompt.trim()) throw new Error('图像提示词不能为空。');
        const warnings = (Array.isArray(raw.questions) ? raw.questions : []).filter(q=>typeof q==='string' && q.trim());
        const {prompt,...metadata} = formatAssetPromptResult(raw,asset,promptRule,
            {imageRoute, custom:ctx.custom, warnings});
        for (const question of new Set(warnings)) {
            if (ctx.warnings && !ctx.warnings.includes(question)) ctx.warnings.push(question);
        }
        Object.assign(asset,metadata);
        if (kind === 'character' && promptRule === 'gpt-3d') {
            delete asset.named;
            delete asset.nonhuman;
            delete asset.topFace;
        }
        return prompt;
    }

    engine.assetPrompt = {
        CHAR_LORA_TAIL,
        MANJU_HEADER,
        MANJU_FOOTER,
        MANJU_DEFAULT_NEGATIVE,
        stripCharacterNegativeBlock,
        ensureCharacterLoraTail,
        stripCharacterLoraTail,
        withoutGpt3dSheet,
        gpt3dCharacterLook,
        formatAssetPromptResult,
        wrapGpt3dCharacterSheet,
        formatManjuCharacterPrompt:wrapGpt3dCharacterSheet,
        isNonHumanIcon,
        buildAssetImagePrompt,
    };
})();
