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

    const TOPFACE_TEXT = {
        header: "Character design sheet, premium 3D animated feature film character render, stylized semi-realistic 3D CG, NOT live-action photography, NOT 2D illustration.",
        lead: "An original fictional romantic lead with breathtaking, almost unreal facial beauty: the exquisitely designed appearance of a manga or manhwa protagonist brought to life as a premium 3D animated film character with finely rendered skin, eyes and hair. High-end cinematic glamour, not everyday casting or a catalogue photograph.",
        sculpt: "Highly sculpted three-dimensional bone structure, exquisitely balanced facial proportions, refined elegant facial contours — idol-grade visual impact. Mesmerizing, precisely defined eyes; an exquisitely finished nose and mouth; a striking, harmonious nose-lip-chin profile. Youthful idol energy, fresh-faced yet distinctly adult. The chosen facial shapes remain beautifully resolved in front, three-quarter and profile views.",
        eyeStart: "The irises are ",
        eyeEnd: "; they have sparkling star-point catchlights and an almost glass-like dreamy clarity.",
        outfit: "The complete selected outfit and its wearing state are identical in all four views. Keep every selected garment layer, fastening, accessory and footwear consistent. Only the viewing angle changes. Naturally occluded parts remain worn; no layer is removed, added or restyled for a side or back view.",
        material: "Costume materials retain their chosen function, silhouette and weight. Structured surfaces contrast with soft drape; fabric texture and restrained metal luster stay secondary to the face. Ornament remains at the selected focal area.",
        skin: "Skin: bright, radiant and even-toned. Heavy beauty retouching pushed toward idol-grade CG polish: deep skin smoothing with a glamour airbrushed finish — skin surface elevated well beyond photographic realism toward a luminous, flawless beauty-render quality, yet retaining a whisper of fine skin texture so the face reads as alive rather than plastic. Soft glowing facial planes, pearlescent luminosity, delicate lip texture; no waxy smoothing or oily highlight pooling.",
        defaultSkin: "Luminously cool white complexion.",
        optics: "Dreamy glamour optics pushed significantly further than photorealistic rendering: pronounced cinematic soft focus across all portrait panels — strong lens diffusion and generous soft halation creating an unmistakable dreamy glow, optical glamour softness that preserves sharp eye and facial detail at the core while wrapping the entire image in a luminous, pearlescent bloom. Broad, soft luminous roll-off across cheekbones and forehead. Eyes, nose and lips remain crystalline and precise inside the enveloping softness. An ethereal, idol-fantasy soft-light atmosphere throughout — clearly elevated above photography into a beautiful dream-image register.",
        lighting: "Pure-white background and panel gutters, lit separately from the person. Soft diffused frontal key light with sculpted gentle side shadow; restrained fill preserves the brow-eye depth, nose contour and jaw line. Ethereal cool-neutral palette, low saturation, low-to-mid overall contrast with clear local facial contrast; the overall mood feels luminous and dream-like rather than sharp and documentary. Subtle floor-contact shadows; no scenery.",
        layout: "One landscape 16:9 character sheet, exactly four views, pure-white background and narrow white gutters. The left section occupies approximately 40 percent of the canvas and contains one large strictly front-facing close-up showing the entire hairstyle, head, neck and a little shoulder. The right section occupies approximately 60 percent and contains three equal-width full-height columns arranged horizontally: full-body front, full-body 90-degree side facing image-left, and full-body back. All three full-body figures have the same scale and aligned feet. Show the complete head, hair and footwear with clear margin. Preserve visible white space above the highest hair strand, including the close-up. The same adult identity, face, hair, physique, complete outfit and baseline expression in all four views. No stacked rows, extra close-ups, three-quarter portraits, additional views, labels or text.",
        exclude: "No 2D illustration, no plastic toy-like render, doll eyes, enlarged irises, filler-like lips, needle chin, coarse facial mass, raw pore emphasis or blur-erased features. No generic passerby features, identity drift, malformed anatomy, cropped hair or feet, extra panels, text, watermark or UI. No default office-catalogue presentation. No live-action photograph, no ordinary headshot quality. No harsh studio strobe, no documentary sharpness, no flat even lighting that kills the dreamy atmosphere. No opaque haze or clipped white skin.",
        noBacklight: "No strong backlight, no glowing white backdrop, no bright rim halo around hair or shoulders, and no backlight spill. The retained pearlescent softness comes from lens rendering and polished skin, not from a luminous silhouette or background glow.",
    };
    const GPT3D_ZH_PREFIX = "16:9 横版高精度 3D CG 漫剧角色设定图，半写实动漫造型，纯白背景。";
    const GPT3D_ZH_SUFFIX = "左侧 2/3 从左到右依次是同一角色的正面、严格 90 度侧面、完整背面三个全身视图，等高等比例，底部对齐，完整呈现整个外形（人物从头顶到鞋底）；右侧 1/3 是同一角色的正面近景：人物为头肩，非人角色为最有辨识度的部位，人物要清楚看见五官和发际线。四个视区共用同一造型（同一张脸、发型、服装和配饰，非人角色为同一套结构），不对称的设计随视角真实转动；人物双手空着，手臂自然垂放；非人角色只画正文写到的结构，不添加正文没写的人形身体、衣袍、四肢或基座；画面只保留造型，视区之间留白分隔，不出现文字、标签、logo 和水印。柔和主光从前上方打亮面部与衣褶，补光保留侧背轮廓，细窄的边缘光把头发和衣服从背景分开，浅接触阴影落在底部。high-precision 3D CG, semi-realistic anime style, character turnaround sheet, front side back full body views, front close-up, pure white background, soft cinematic lighting.";
    const GPT3D_NONHUMAN_SUFFIX = "左侧 2/3 从左到右依次是同一实体的正面、严格 90 度侧面、完整背面三个视图，等高等比例，中心对齐，完整呈现正文写到的整体结构；右侧 1/3 是同一实体最有辨识度部位的正面近景。四个视区共用同一套结构，不对称的设计随视角真实转动；只画正文写到的结构，不出现人形身体、头颈、衣袍、斗篷、四肢、手、基座或支架；画面只保留造型，视区之间留白分隔，不出现文字、标签、logo 和水印。冷白主光从前上方打亮主体，补光保留侧背的层次，细窄的边缘光把轮廓从背景分开，浅接触阴影落在底部。high-precision 3D CG, semi-realistic anime style, non-human entity turnaround sheet, front side back views, signature detail close-up, no humanoid body, no robe, pure white background, soft cinematic lighting.";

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
        return String(prompt || '')
            .replace(/[，,\s]*光影层次感[，,]电影质感[，,]艺术氛围[，,]高级的氛围感[，,]梦幻[，,。.\s]*/gu, '')
            .replace(/[，,、；;\s]*(?:无|不含|不带|没有|不出现)梦幻(?:风格)?(?:效果|修饰|尾句|质感)?/gu, '')
            .replace(/[，,]{2,}/gu, '，')
            .trim();
    }

    function checkTopModelFace(raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { problems: ['没有写 topFace 对象'] };
        const problems = [];
        const count = s => (s.match(/\S+/gu) || []).length;
        const sentence = s => !s || /[.!?]$/u.test(s) ? s : s + '.';
        const pick = (key, choices) => {
            const value = typeof raw[key] === 'string' ? raw[key].trim().toUpperCase() : '';
            if (!Object.hasOwn(choices, value)) problems.push(key + ' 只能是 ' + Object.keys(choices).join('、') + ' 之一');
            return value;
        };
        const english = (key, optional = false) => {
            const text = typeof raw[key] === 'string' ? raw[key].replace(/\s+/gu,' ').trim() : '';
            if (!text && !optional) problems.push('没有写 ' + key);
            if (/\p{Script=Han}/u.test(text)) problems.push(key + ' 要用英文写，不能有汉字');
            if (/\b(?:or|either)\b|[/／]/iu.test(text)) problems.push(key + ' 里有 or、either 或斜杠这类没定下来的写法，要写成确定的一种');
            return text;
        };
        const gender = pick('gender', TOPFACE_GENDER);
        const faceShape = pick('faceShape', TOPFACE_SHAPE);
        const contrast = pick('contrast', TOPFACE_CONTRAST);
        const profile = pick('profile', TOPFACE_PROFILE);
        const makeup = pick('makeup', TOPFACE_MAKEUP);
        if (makeup === 'EA_MALE' && gender === 'FEMALE') problems.push('makeup 的 EA_MALE 只给男性，女性用 GENERAL');
        const irises = english('irises').replace(/[\s.;,，。；]+$/u,'');
        if (count(irises) > 8) problems.push('irises 只写瞳色，最多 8 个词');
        const casting = sentence(english('casting'));
        if (casting) {
            const age = /\b(\d{1,3})(?:-year-old|\s+years?\s+old)\b|\baged\s+(\d{1,3})\b/iu.exec(casting);
            if (!age) problems.push('casting 要写数字年龄');
            else if (Number(age[1] ?? age[2]) < 18) problems.push('未成年人物不用顶级建模脸，named 写 false');
            if (Object.hasOwn(TOPFACE_GENDER,gender) && !(gender.startsWith('MALE') ? /\b(?:man|male)\b/iu : /\b(?:woman|female)\b/iu).test(casting)) {
                problems.push('casting 要写明性别，与 gender 一致');
            }
            if (!/\bdrama\b/iu.test(casting)) problems.push('casting 要写这部剧的题材（drama）');
            if (count(casting) > 50) problems.push('casting 只写一句，最多 50 个词');
        }
        let styling = english('styling');
        if (styling) {
            styling = 'Styling: ' + styling.replace(/^styling\s*:\s*/iu,'');
            if (count(styling) < 60 || count(styling) > 120) problems.push('styling 要 60–90 个英文词，最多 120 个');
            if (!/\b(?:hair|bald|shaved)\b/iu.test(styling)) problems.push('styling 要写发型');
            if (!/\b(?:shoes?|sneakers?|trainers?|boots?|heels?|sandals?|loafers?|slippers?|flats|pumps?|mules?|clogs?|oxfords?|brogues?|derbies|slip-ons?|footwear|barefoot)\b/iu.test(styling)) problems.push('styling 要写鞋');
            if ((styling.match(/accessory focus/giu) || []).length > 1) problems.push('styling 至多一处饰品焦点');
        }
        const complexion = sentence(english('complexion', true));
        if (count(complexion) > 20) problems.push('complexion 只写一句肤色，最多 20 个词');
        return { fields: { gender, faceShape, irises, contrast, profile, makeup, casting, styling, complexion }, problems };
    }

    function assembleTopFaceEnglishPrompt(topFace) {
        const { fields, problems } = checkTopModelFace(topFace);
        if (problems.length) return '';
        const text = TOPFACE_TEXT;
        return [
            text.header, text.lead + ' ' + fields.casting, text.sculpt,
            TOPFACE_GENDER[fields.gender], TOPFACE_SHAPE[fields.faceShape],
            text.eyeStart + fields.irises + text.eyeEnd,
            TOPFACE_CONTRAST[fields.contrast], TOPFACE_PROFILE[fields.profile],
            fields.styling, text.outfit, text.material,
            text.skin + ' ' + (fields.complexion || text.defaultSkin),
            TOPFACE_MAKEUP[fields.makeup], text.optics, text.lighting, text.layout, text.exclude, text.noBacklight,
        ].join('\n\n');
    }

    function gpt3dCharacterLook(bodyText) {
        let text = String(bodyText || '').trim();
        if (text.startsWith(GPT3D_ZH_PREFIX)) text = text.slice(GPT3D_ZH_PREFIX.length);
        for (const suffix of [GPT3D_ZH_SUFFIX, GPT3D_NONHUMAN_SUFFIX,
            GPT3D_ZH_SUFFIX.replace('非人角色只画正文写到的结构，不添加正文没写的人形身体、衣袍、四肢或基座；','')]) {
            if (text.endsWith(suffix)) text = text.slice(0,-suffix.length);
        }
        const layout = /设定图|纯白背景|左侧\s*2\s*\/\s*3|右侧\s*1\s*\/\s*3|三视图|全身视图|视区|turnaround|主光|补光|边缘光|布光/iu;
        return text.split(/\r?\n[^\S\r\n]*\r?\n/u).map(para => (para.match(/[^。！？!?]+[。！？!?]*/gu) || [])
            .filter(line => /\p{Script=Han}/u.test(line) && !layout.test(line)).join('').trim()).filter(Boolean).join('\n\n');
    }

    function isNonHumanLook(body) {
        return /非人角色|非人存在|没有人类(?:形态|躯体|身体)|没有人形|无人形|不是人类/u.test(body.split(/[。！？!?\n]/u)[0]);
    }

    function wrapGpt3dCharacterSheet(bodyText, nonHuman = false) {
        const look = gpt3dCharacterLook(bodyText);
        if (!look) return '';
        return [GPT3D_ZH_PREFIX, look, nonHuman || isNonHumanLook(look) ? GPT3D_NONHUMAN_SUFFIX : GPT3D_ZH_SUFFIX].join('\n\n');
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

    function formatAssetPromptResult(raw, asset, promptRule, options = {}) {
        let prompt = stripMechanicalPrefix(typeof raw?.prompt === 'string' ? raw.prompt : '');
        if (!prompt) throw new Error('没有写 prompt 正文。');
        const result = { promptRule, topFace: null, imagePrompt: '' };
        if (asset.kind === 'character') {
            const nonHuman = isNonHumanIcon(asset);
            const appearance = cleanText(raw.appearance, 420);
            if (appearance) result.appearance = appearance;
            const gender = asset.gender || options.gender;
            const head = prompt.slice(0, 180);
            if (!nonHuman && gender === '女' && /(?:中年男性|年轻男性|青年男性|成年男性|中国男性|男性角色|一位男性)/u.test(head) && !/女性|女孩|少女|女士|少妇|老妇|妇人/u.test(head)) {
                throw new Error('主角性别设定为女性，首段写成了男性，请修正。');
            }
            if (!nonHuman && gender === '男' && /(?:中年女性|年轻女性|青年女性|成年女性|中国女性|女性角色|一位女性)/u.test(head) && !/男性|男孩|少年|男士|老汉/u.test(head)) {
                throw new Error('主角性别设定为男性，首段写成了女性，请修正。');
            }
            if (promptRule === 'gpt-3d') {
                const look = gpt3dCharacterLook(stripCharacterLoraTail(prompt));
                if (!look) throw new Error('没有中文人物长相正文。');
                if (!nonHuman && !isNonHumanLook(look)) {
                    if ((look.match(/\p{Script=Han}/gu) || []).length < 150) throw new Error('人物长相至少需要 150 个汉字，约 400–700 字为宜，不算版式、画幅和渲染。');
                    if (typeof raw.named !== 'boolean') throw new Error('named 只能写 true 或 false。未成年、没有姓名或非人角色写 false。');
                    if (raw.named) {
                        const { fields, problems } = checkTopModelFace(raw.topFace);
                        if (problems.length) throw new Error('topFace：' + problems.join('；'));
                        if ((gender === '女' && fields.gender !== 'FEMALE') || (gender === '男' && fields.gender === 'FEMALE')) {
                            throw new Error('topFace.gender 和 casting 必须与人物设定的性别一致。');
                        }
                        result.topFace = fields;
                        result.imagePrompt = assembleTopFaceEnglishPrompt(fields);
                    }
                }
                prompt = wrapGpt3dCharacterSheet(look, nonHuman);
            } else if (promptRule === 'manju-3d') {
                prompt = nonHuman ? wrapGpt3dCharacterSheet(prompt, true) : formatManjuCharacterPrompt(prompt);
            } else if (!nonHuman && ['realistic-single','gpt-realistic'].includes(promptRule) && options.imageRoute === 'comfyui') {
                prompt = ensureCharacterLoraTail(prompt);
            } else {
                prompt = stripCharacterLoraTail(prompt);
            }
        } else {
            prompt = stripCharacterLoraTail(prompt);
            // Preserve authored English quality terms and the complete negative block.
            const negativeAt = prompt.search(/(?:^|\n)\s*(?:负面提示词|negative prompt)[：:]/iu);
            const body = negativeAt < 0 ? prompt : prompt.slice(0, negativeAt).trimEnd();
            const negative = negativeAt < 0 ? '' : prompt.slice(negativeAt).trim();
            const suffix = promptRule === 'gpt-3d-scene'
                ? 'anime-style 3D CG environment, stylized semi-realistic environment, cinematic establishing shot, coherent spatial layout, readable foreground midground background, physically based materials, global illumination, ambient occlusion, cinematic lighting, subtle volumetric atmosphere, detailed environmental storytelling, polished 3D animated series background'
                : promptRule === 'shared-3d-prop'
                    ? 'high-precision 3D CG, physically based materials, cinematic studio lighting, clean plain background, no character'
                    : '';
            if (suffix && !/(?:[a-z-]+\s+){3}[a-z-]+/iu.test(body)) {
                prompt = [body, suffix, negative].filter(Boolean).join('\n\n');
            }
        }
        if (!prompt) throw new Error('没有可用的提示词正文。');
        return { ...result, prompt };
    }

    async function buildAssetImagePrompt(ctx) {
        const { asset, episode, project, llm, message, comfySingleStage = false, imageRoute = '', useXianGong3dScene = false } = ctx;
        const style = project?.style || '真人写实';
        const is3d = /3D\s*漫剧|漫剧\s*3D/iu.test(style);
        const routeOpts = { comfySingleStage, imageRoute, useXianGong3dScene, genreMode: project?.genreMode || 'drama', singleImageFlow: Boolean(ctx.singleImageFlow) };
        const promptRule = engine.skills.resolveAssetPromptRule(asset.kind, style, routeOpts);
        const skillDoc = await engine.skills.getAssetPromptInstructions(asset.kind, style, routeOpts);
        const entry = engine.bible?.findBibleEntry(project, asset);
        const base = findBaseCharacterProfile(asset, project?.assets || [], entry);
        const gender = asset.gender || entry?.gender || base?.gender;
        const characterNotes = asset.kind === 'character'
            ? engine.script?.collectCharacterNotes?.(project, episode, [asset.name, ...(asset.aliases || [])]) || []
            : [];
        const prop = asset.kind==='prop' ? engine.bible?.propDetails?.(entry || {},asset) : null;
        const scene = asset.kind==='scene' && engine.plan?.sceneFacts?.(asset,entry);
        const description = scene ? engine.plan.sceneDescription({...scene,kind:'scene'}) : [...new Set([asset.description || entry?.description,
            entry?.spatialAnchors, entry?.lighting, ...(entry?.inventory || []), ...((prop || entry)?.visibleText || []),
            asset.kind === 'character' && gender ? '性别：' + gender : '',
            asset.kind === 'character' && (asset.appearance || entry?.appearance),
            base?.description && '同一人物 ' + base.baseName + '：' + base.description].filter(Boolean))].join('\n');
        const episodes = (project?.episodes || []).map(ep => ({ title: ep.title || '',
            script: ep.adaptedScript || ep.script || ep.originalSource || (asset.kind==='prop'
                ? (ep.segments || []).filter(seg=>!seg.archived && !seg.deletedAt).map(seg=>seg.source).join('\n') : '') }));
        if (!episodes.length && episode) episodes.push({ title: episode.title || '', script: episode.adaptedScript ||
            (asset.kind==='prop' && episode.script) || episode.originalSource || gatherEpisodeSourceForAsset(asset,episode) });
        // Stage-independent scenery and temporary action props use different evidence.
        const uses=(episode?.segments || []).filter(seg=>!seg.archived && !seg.deletedAt &&
            (seg.sceneId===asset.id || seg.assets?.includes(asset.id)));
        const linkedProps=(project?.assets || []).filter(a=>a.kind==='prop' && !a.archived &&
            uses.some(seg=>seg.assets?.includes(a.id)));
        const assetQuestions=[...new Set(uses.flatMap(seg=>
            engine.bible?.segmentAssetQuestions?.(project,episode,seg) || []))];
        const payload = {
            ...(assetQuestions.length && {assetQuestions}),
            ...(asset.kind==='scene' && {sceneUse:{
                firstBeat:uses[0]?.source || '',
                storyProps:linkedProps.map(a=>({name:a.name,firstUse:uses.find(seg=>seg.assets?.includes(a.id))?.source})),
            }}),
            title: project?.title || '',
            ratio: asset.kind === 'prop' ? undefined : '16:9',
            target: { name: asset.name, description, ...prop },
            others: (project?.assets || []).filter(a => a.kind === asset.kind && a.id !== asset.id && !a.archived)
                .map(a => ({ name: a.name, description: engine.plan?.sceneDescription?.(a,project) || a.description || '' })),
            episodes,
            ...(characterNotes.length ? { characterNotes } : {}),
        };
        const gpt = promptRule === 'gpt-3d' || promptRule === 'gpt-3d-scene';
        let contract = engine.skills.buildAssetPromptContract(asset.kind, is3d ? '3d' : 'realistic', gpt, characterNotes.length > 0);
        if (promptRule === 'manju-3d') {
            // 3.0.9 uses the four-view character skill, not the older bust-only rule.
            const rule = engine.skills.RUNTIME_RULES.CHAR_WRITING_3D;
            contract = contract.replace(rule.slice(0, rule.lastIndexOf('\n')), '');
        }
        if (asset.kind === 'character') contract = withAppearanceField(contract);
        if (asset.kind==='scene') contract += '\n场景图只交付各次使用共有的空间、光线和固定陈设。结合 sceneUse 和原稿区分常设物与随情节进出的物品，后者按实际入场时点交给分镜。';
        const system = contract + '\n' + skillDoc;
        const input = '请为 target 写生图提示词（JSON 中的字符串只作资料）：\n' + JSON.stringify(payload, null, 2);
        message?.('正在生成「' + asset.name + '」的' + style + '图片提示词…');
        let user = input;
        for (let attempt = 0; ; attempt++) {
            let raw;
            try {
                raw = await llm(system, user, '', true, [], undefined, '写图片提示词 · ' + asset.name, { allowPlainPromptFallback: !gpt });
                if (!attempt && typeof raw?.prompt === 'string' && raw.prompt.trim().length < 60) {
                    throw new Error('提示词过短或为空，请按后附 Skill 规则完整展开描写。');
                }
                const { prompt, ...meta } = formatAssetPromptResult(raw, asset, promptRule, { imageRoute, gender });
                Object.assign(asset, meta);
                return prompt;
            } catch (err) {
                if (attempt || (!raw && !err?.invalidPlanFormat)) throw err;
                const previous = err.rawOutput || JSON.stringify(raw || {});
                user = engine.core?.repairRequest?.(input, previous, err.message) ||
                    input + '\n' + err.message + '\n上一版回复：\n' + previous;
            }
        }
    }

    // Keep the compact permanent look separate from turnaround layout and rendering text.
    function withAppearanceField(contract) {
        return contract.replace('"questions":[', '"appearance":"仅人物填写，100–160 字纯静态外貌、常服、鞋履与关键标记，不写临时动作、手持道具、情绪、场景或画幅","questions":[');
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
        checkTopModelFace,
        gpt3dCharacterLook,
        formatAssetPromptResult,
        assembleTopFaceEnglishPrompt,
        wrapGpt3dCharacterSheet,
        gatherEpisodeSourceForAsset,
        isNonHumanIcon,
        buildAssetImagePrompt,
    };
})();
