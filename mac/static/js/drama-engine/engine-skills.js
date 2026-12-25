/* global window, fetch */
(function () {
    'use strict';
    const root = typeof window !== 'undefined' ? window : globalThis;
    const engine = root.DramaEngine = root.DramaEngine || {};

    const SKILL_DIR = '/static/drama-skills/';
    const PROMPT_DIR = '/static/drama-prompts/';
    const skillCache = new Map();

    function stripFrontmatter(text) {
        return String(text || '').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/u, '').trim();
    }

    async function loadSkillFile(relPath) {
        const cleanRel = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
        if (!cleanRel) throw new Error('Skill 文件路径不能为空。');
        if (typeof engine.skillLoader === 'function') {
            return stripFrontmatter(await engine.skillLoader(cleanRel));
        }
        if (skillCache.has(cleanRel)) return skillCache.get(cleanRel);
        const encoded = cleanRel.split('/').map(encodeURIComponent).join('/');
        const resp = await fetch(SKILL_DIR + encoded + '?t=' + Date.now(), { cache: 'no-store' });
        if (!resp.ok) throw new Error('无法读取 Skill 文件：' + cleanRel + '（HTTP ' + resp.status + '）');
        const text = stripFrontmatter(await resp.text());
        skillCache.set(cleanRel, text);
        return text;
    }

    async function loadSkillBundle(relPaths) {
        const list = Array.isArray(relPaths) ? relPaths : [relPaths];
        const parts = await Promise.all(list.map(p => loadSkillFile(p)));
        return parts.filter(Boolean).join('\n\n---\n\n');
    }

    // Legacy compatibility helper for tests or tools that still call DramaEngine.loadPrompt()
    async function loadPrompt(fileName) {
        if (typeof engine.promptLoader === 'function') {
            return String(await engine.promptLoader(fileName) || '').trim();
        }
        const url = PROMPT_DIR + encodeURIComponent(fileName) + '?t=' + Date.now();
        const resp = await fetch(url, { cache: 'no-store' });
        if (!resp.ok) throw new Error('无法读取外置提示词文件：' + fileName + '（HTTP ' + resp.status + '）');
        return String(await resp.text() || '').trim();
    }

    function normalizeGenreMode(mode) {
        const s = String(mode || '').trim().toLowerCase();
        if (s === 'fight-wild' || s === 'fight_wild' || s === '武戏-疯癫') return 'fight-wild';
        if (s === 'fight-stable' || s === 'fight_stable' || s === '武戏-稳定') return 'fight-stable';
        return 'drama';
    }

    const GENRE_MODE_LABELS = {
        drama: '文戏 · MiniMax H3（10–15秒）',
        'fight-wild': '武戏 · 仙侠疯癫多镜（动作导演）',
        'fight-stable': '武戏 · 30秒一镜到底（稳定版）',
    };

    async function getScriptInstructions(kind) {
        if (kind === '小说') {
            return loadSkillBundle([
                'novel-to-script/SKILL.md',
                'novel-to-script/references/hooks.md',
            ]);
        }
        return loadSkillFile('script-normalize/SKILL.md');
    }

    // Verbatim runtime override rules from AIFISHER server/index.js (Ibe / Ebe / wbe / Tmt / Omt / fwe)
    const RUNTIME_RULES = Object.freeze({
        CHARACTER_ADMISSION:
            '人物资产只建有名字的角色和贯穿剧情的重要配角。只有称呼没有名字、但在本集反复出场、有多句台词并直接推动主线冲突的（如和主角正面冲突的“男保安”），也算重要配角，要建。' +
            '群像和功能性小角色不建人物资产：路人、群众、围观者、邻居们、食客、服务员、保安、司机、店员、婆子这类只露一两面的职务角色，以及“甲乙丙”“某某A/B”这类没有名字的角色（如村民甲、村民乙、同学甲），哪怕有一两句台词、哪怕在本集动了手；这一条覆盖 Skill 中“新增说话人按新资产候选处理”的说明。他们的样子在视频镜头里按剧本写，台词由程序按现场人声处理。',
        PROP_ADMISSION:
            '物品资产只建三类：人物的专属道具或标志性物件（如主角随身的系统装置、祖传玉佩、某人的专用武器、折叠伞、小电动车）、在多集或多段里反复出现的物品、推动剧情的核心物件（剧情围绕它展开，如关键证据、休书、断肠草、成绩单、物理课本、自制牛肉酱、要争夺的宝物、改变局面的道具）。' +
            '每件核心物品独立建一张单品卡（如单独建「休书」，不要把关键证据和日常碎银合并写成「休书与碎银」）。日常普通物品不建：手机、钱包、碎银、湿布巾、手提包、酒瓶、杯子、菜品、钥匙、银行卡、普通家具家电等，哪怕被点名、被拿在手里或出现了一两次；它们的样子在视频镜头里按剧本写。',
        SINGLE_CHARACTER_LOCK:
            '同一人物默认只建一个人物资产：不因情绪表情、受伤或普通日常动作另建第二个人物资产（绝不建“惊讶的陈叔”这类条目）。只有原稿明确存在重大换装或跨年龄/体态阶段造型且需独立参考图时才另建阶段造型。场景和物品的不同状态/时段（如“学校教室（日）”和“学校教室·雨天（日）”）可各建一项。',
        FLASHBACK_AND_SCREEN_SCENES:
            '内心声、OS 讲到眼前没有、但要演出来的画面（回忆、前夜下毒、世界设定、未来、计划），也算场景，建成 kind 为 scene 的资产，用这个画面命名（如“鲁家牛棚（前夜·昏暗）”“白曦家小客厅（回忆·日）”），同一画面只建一次；一两句带过的不用建。手机、电视、电脑、监控等屏幕里播放的画面若剧本写了具体画面内容也建成 scene 资产；回忆或屏幕画面里有外貌描写、会被看见的人物（如回忆里的少女白曦），没有台词也建成 character 资产，voice 写一句符合其外貌身份的固定声线。',
        DIVISION_TIMING:
            '估时与装段覆盖规则（以成片实测为准）：画内台词按每秒 5 字计时，内心声按每秒 4 字计时，动作紧凑计算、段尾不空出冗余停顿。地点和时间都相同的相邻场次接着装段，各不到 8 秒、合计不超过 15 秒的两个短场可以合成一段；换时间、时间跳跃和闪回仍切开；不超过 15 秒的一场不再拆开，人物换班也不拆；更长的按 15 秒装满再切，最后一段不少于 5 秒，不再对半分。',
        VIDEO_STORYBOARD_RUNTIME:
            '【分镜运行时硬合同（如与后附 Skill 冲突，以本合同为准）】\n' +
            '1. 内心声、OS 是画面进行时的旁白，一律保持画外音（voiceover 为 true），叠在人物动作上，单人场景也不改成画内自语；这一条覆盖 Skill 中单人场景的默认处理。\n' +
            '2. 内心声讲的是眼前没有的事（回忆、前夜经过、世界设定、未来、计划）时，哪怕只有一句，直接切过去把所讲内容全屏演出来，旁白继续（voiceover 为 true），讲完再切回主场景；切过去的镜头填对应 `shot.sceneId`，回到主场景填主场景 `sceneId`。手机/电视/电脑屏幕内容同理全屏演出。\n' +
            '3. 多机位切镜频率：把一段戏想成多台机位同时拍同一条时间线，约 2–3 秒一切，每段镜头数不少于 `ceil(seconds / 3)`、不多于 `floor(seconds / 2)`；相邻镜头景别或角度不同，顺着视线、动作与台词切。\n' +
            '4. 台词跟着镜头走（覆盖 Skill“一句台词只写一次”）：一个镜头 2–3 秒只够说约 15 个字，长句必须在逗号等自然停顿处拆开，分别写进相邻镜头的 `dialogue`，文字与顺序不变、声音不断；镜头里看不到说话人时该截 `voiceover: true`，切到说话人时 `voiceover: false`；切到听者时听者闭口；`action` 里不用引号复述台词。\n' +
            '5. 未建人物资产的群演/功能人声（如村民甲、邻居、服务员、广播、电视）：不放进 `dialogue`，逐字写进对应镜头 `action` 末尾，格式为 `说话人（声源在画面中或画外，具体年龄性别与情绪嗓音）：“原文”`，同一个人本段前后嗓音写法一致。\n' +
            '6. 持续动作不断：上一段末帧或前文已在进行、原文没写停下的持续动作，回到主场景的每个镜头都要让它入画或拍出作用；每个镜头的 `action` 末尾都写一句具体 `音效：…`。\n' +
            '7. `endState` 仅写在 JSON 的 `endState` 字段中供下一段承接，绝不写进 `action` 文本，也不会被输出到发给视频模型的最终提示词正文里。',
    });

    function isExcludedGenericExtra(name) {
        const s = String(name || '').normalize('NFKC').trim();
        if (!s) return true;
        if (/^(?:我|你|他|她|它|咱们|我们|你们|他们|她们|本人|自己|对方|众人|大家|某人|旁白|画外音)$/u.test(s)) return true;
        if (/(?:[甲乙丙丁戊己庚辛]|[A-Za-z]|[0-9]+)$/u.test(s) && /(?:村民|路人|群众|围观|邻居|同学|同事|员工|食客|顾客|客人|学生|男生|女生|男人|女人|婆子|丫鬟|伙计|差役|侍卫|家丁|保镖|保安|服务员|店员|司机|记者|护士|医生|大妈|大爷|大叔|大婶|少年|少女|黑衣人|手下|打手|官差)/u.test(s)) {
            return true;
        }
        if (/^(?:围观)?(?:村民|路人|群众|围观者|邻居们|同学们|同事们|员工们|食客们|婆子们|众人|旁人|背景村民|围观群众)(?:若干|们)?$/u.test(s)) {
            return true;
        }
        return false;
    }

    async function getBibleInstructions() {
        const planReading = await loadSkillFile('minimax-drama-prompt/references/plan-reading.md');
        return [
            planReading,
            '## 运行时资产建档覆盖规则（优先于上方 Skill 默认说明）\n' +
            '- ' + RUNTIME_RULES.CHARACTER_ADMISSION + '\n' +
            '- ' + RUNTIME_RULES.PROP_ADMISSION + '\n' +
            '- ' + RUNTIME_RULES.SINGLE_CHARACTER_LOCK + '\n' +
            '- ' + RUNTIME_RULES.FLASHBACK_AND_SCREEN_SCENES + '\n' +
            '- 人物 `description` 只写 80–180 字干净中文自然语言外貌与穿戴锚点（年龄观感、身形、发型发饰、面容特征、上下身服装与鞋饰），严禁写入「最高画质、杰作、超精细、50mm标准镜头、四视图/三视图版式、负面提示词」或剧情简介。\n' +
            '- 人物 `voice` 写一段自然白话听感（性别年龄、音色质地、语速音量、情绪变化习惯），不带编号标签。',
        ].join('\n\n---\n\n');
    }

    async function getPlanInstructions(genreMode = 'drama') {
        const mode = normalizeGenreMode(genreMode);
        if (mode === 'fight-wild') {
            return loadSkillBundle([
                'closed-fight-wild/SKILL.md',
                'closed-fight-wild/references/action-patterns.md',
            ]);
        }
        if (mode === 'fight-stable') {
            return loadSkillFile('closed-fight-stable/SKILL.md');
        }
        return loadSkillFile('minimax-drama-prompt/references/plan-reading.md');
    }

    function resolveAssetPromptRule(kind, style = '真人写实', options = {}) {
        const is3d = /3D\s*漫剧|漫剧\s*3D/iu.test(String(style || ''));
        const isGptImage = String(options.imageRoute || '').toLowerCase() === 'gpt-image';
        if (is3d) {
            if (kind === 'character') return isGptImage ? 'gpt-3d' : 'manju-3d';
            if (kind === 'scene') return options.useXianGong3dScene ? 'studio-3d' : 'gpt-3d-scene';
            return 'shared-3d-prop';
        }
        if (kind === 'character') return options.comfySingleStage ? 'realistic-single' : 'gpt-realistic';
        if (kind === 'scene') return 'realistic-scene';
        return 'shared-prop';
    }

    async function getAssetPromptInstructions(kind, style = '真人写实', options = {}) {
        const rule = resolveAssetPromptRule(kind, style, options);
        if (rule === 'gpt-3d') {
            return loadSkillBundle([
                'gpt-3d-drama-assets/SKILL.md',
                'gpt-3d-drama-assets/references/character.md',
            ]);
        }
        if (rule === 'manju-3d') {
            return loadSkillBundle([
                'manju-character-design/SKILL.md',
                'manju-character-design/references/出稿规范.md',
                'manju-character-design/references/设计法则.md',
                'manju-character-design/references/提示词模板.md',
            ]);
        }
        if (rule === 'studio-3d') {
            return loadSkillFile('studio-assets-3d/SKILL.md');
        }
        if (rule === 'gpt-3d-scene') {
            return loadSkillBundle([
                'gpt-3d-drama-assets/SKILL.md',
                'gpt-3d-drama-assets/references/scene.md',
            ]);
        }
        if (rule === 'realistic-single') {
            return loadSkillFile('studio-character-assets/SKILL.md');
        }
        if (rule === 'gpt-realistic') {
            return loadSkillFile('gpt-live-action-character-sheet/SKILL.md');
        }
        if (rule === 'realistic-scene') {
            return loadSkillFile('studio-scene-assets/SKILL.md');
        }
        return loadSkillFile('shared-assets/SKILL.md');
    }

    async function getVideoPromptInstructions(genreMode = 'drama') {
        const mode = normalizeGenreMode(genreMode);
        if (mode === 'fight-wild') {
            return loadSkillBundle([
                'closed-fight-wild/SKILL.md',
                'closed-fight-wild/references/directing-manual.md',
                'closed-fight-wild/references/style-contract.md',
                'closed-fight-wild/references/prompt-template.md',
                'closed-fight-wild/references/revision-checklist.md',
            ]);
        }
        if (mode === 'fight-stable') {
            return loadSkillFile('closed-fight-stable/SKILL.md');
        }
        return loadSkillBundle([
            'minimax-drama-prompt/references/prompt-contract.md',
            'minimax-drama-prompt/references/approved-format-example.md',
        ]);
    }

    function clearCache() {
        skillCache.clear();
    }

    engine.loadPrompt = loadPrompt;
    engine.skills = {
        SKILL_DIR,
        GENRE_MODE_LABELS,
        RUNTIME_RULES,
        isExcludedGenericExtra,
        normalizeGenreMode,
        stripFrontmatter,
        loadSkillFile,
        loadSkillBundle,
        getScriptInstructions,
        getBibleInstructions,
        getPlanInstructions,
        resolveAssetPromptRule,
        getAssetPromptInstructions,
        getVideoPromptInstructions,
        clearCache,
    };
})();
