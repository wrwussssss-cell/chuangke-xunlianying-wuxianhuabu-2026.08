// 提交前先跑 node --test tests/drama-template-freeze.test.mjs
// AIFISHER_309_DIR 可指向明文目录做额外的逐字节复核。没有原档的机器使用同一组冻结摘要。
// 第 4 项覆盖全部入口，包括规划、编排和恢复复核。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sandbox, assetRoutes, stages, capture } from './drama-system-capture.mjs';
import { createHash } from 'node:crypto';
import { verifyF10Appearance } from './helpers/f10-appearance.mjs';
import { verifyF10Ib } from './helpers/f10-ib.mjs';
import { verifyF10Bytes } from './helpers/f10-bytes.mjs';
import { verifyF12Assets } from './helpers/f12-assets.mjs';
import { verifyF12Workbench } from './helpers/f12-workbench.mjs';

import { verifyAssets } from './helpers/exit-assets.mjs';
import { verifyPlan } from './helpers/exit-plan.mjs';
import { verifyReview } from './helpers/exit-review.mjs';
import { verifyPrompt } from './helpers/exit-prompt.mjs';

const root = path.resolve(import.meta.dirname, '../static');
const pack = path.join(root, 'drama-skills');
const js = path.join(root, 'js');
const engines = path.join(js, 'drama-engine');
const reference = process.env.AIFISHER_309_DIR;
const read = file => fs.readFileSync(file, 'utf8');
const lf = text => text.replaceAll('\r\n', '\n');
const brand = text => text.replaceAll('AIFISHER', '训练营').replaceAll('一键下沉剧', '一键短剧');
const digest = bytes => createHash('sha256').update(bytes).digest('base64');

// 仅从 3.0.9 明文生成，SHA-256(UTF-8(brand(原文)))。保留 BOM、空格、换行和末尾字节。
const manifest = {
    "closed-drama/SKILL.md": "RDTDjIPprPLUH9AVT+i9i9r8/AH69qFokZeyrU7wZ9Q=",
    "closed-drama/agent-skill.json": "fg+BhTdFnenEBtWsapWtqwGsfJrCHPKNAEqa3nAhi2k=",
    "closed-drama/agents/openai.yaml": "0H/UBBhVhYnfbFKt6K0BjuaAD/uPqtwVO0xHM69lXDY=",
    "closed-drama/references/approved-format-example.md": "OOG9I+SocygYm/a9k9r37Ue1fa9nKxQBvl309aySQ/A=",
    "closed-drama/references/emotion-performance-library.md": "yJQbd3vcG9prKhrv+V3p4Dpze5slmDr04f55zTmlMoE=",
    "closed-fight-stable/SKILL.md": "09mvekEdJh8pAVCaVD8qFxFG/SEEjYmd3ESYv5mLZU4=",
    "closed-fight-wild/SKILL.md": "tw/8dNnvP3PrI9CXVd5ppLC6jNYwIRlTtHYmfq74xJo=",
    "closed-fight-wild/agent-skill.json": "3YaXnnb+SOJq25RMCxHpEZIe6cg9GW4LcTlYnW0kFFE=",
    "closed-fight-wild/agents/openai.yaml": "EankbgFqRymhoPLTOk7bB0DKDoO3aC0nJ0JLKJ4IAsI=",
    "closed-fight-wild/references/action-patterns.md": "th7+VTfFyR4qI2cVdghMeWhJs17PO9IvTLv8U+seTZY=",
    "closed-fight-wild/references/cases/00-original-style-excerpts.md": "+iGY+iia+KdxxGWD/RkTohfwcwoc7Yz2RQiYEnr4efw=",
    "closed-fight-wild/references/cases/01-coin-swordsman.md": "W1n8ZoqnJP7Z7zM66PdmPc7b/X5eqDiyqRuEeCRLNrc=",
    "closed-fight-wild/references/cases/02-blood-umbrella.md": "yKXfuuMzEUdKXKvP1q202KVG0QyO4vugUNMTrvLQPJ8=",
    "closed-fight-wild/references/cases/03-phoenix-buddha.md": "77mNqc/gTYtDKBH0sAodp2JyGvvRBqGXVlb228cmXnc=",
    "closed-fight-wild/references/cases/04-taoist-dragon.md": "8Pu9utuuy1zE6cGfxKDvqrc6v+skC3I9//jH7DelDNM=",
    "closed-fight-wild/references/cases/index.md": "FI3dKVCX/+fRlbKLoETYZbewyCkY0EBAElD/1QN9rAE=",
    "closed-fight-wild/references/directing-manual.md": "oJHqwgzsY3SEZd6h9+jSNfEU/lr7Y3AeA2Qcn8EZTP4=",
    "closed-fight-wild/references/prompt-template.md": "uiOWLH/0LNXdkuNi4q10SyNodvNxZ9NGpORJVS8nXcU=",
    "closed-fight-wild/references/revision-checklist.md": "XAOYh1NWI0X87QKCgm8mw3KZu0WDDi9XH40aIzbrJjw=",
    "closed-fight-wild/references/style-contract.md": "GNoN6+PCuWYCQwDq2xRa4RzR0z0msqlwz+7C0TwBK9E=",
    "closed-mj-assets/SKILL.md": "8ZEBjsn2hMVroz29fAgCZQ3JHFJgX6JXsN4hN5tFnvk=",
    "closed-mj-assets/agent-skill.json": "xo7RPWJAxJ+PNsVFJkKXoyjbm2OoUliU9cRGXn9pqdM=",
    "closed-mj-assets/references/approach-matrix.md": "JlEgMX/ZMb8uSWfBtkQuo+ueRcftAwefLEZvH6M3C9g=",
    "closed-mj-assets/references/construction-method.md": "y34hp4SBdM/nPA5wE6qsAcMA8/pmiTzfVokuTveHswI=",
    "closed-mj-assets/references/failure-modes.md": "sJcRZO3haMYT6nCbXaoOIh7eyK4oUc5gIVNsR7JVGks=",
    "closed-mj-assets/references/grading-rubric.md": "344xzzN/xgIJlkQwdThavbcBKIyYDopdFwG3j016ycU=",
    "closed-mj-assets/references/model-parameters.md": "EeUzoUNTQkI99MBWoJYtVlC3LXVwCoujVIgUKDhGYJA=",
    "closed-mj-assets/references/params-shared.md": "+kNSthDKC7MMsyyCRKNUwxg2Hp8ZawXZwpTNRTPQFnY=",
    "closed-mj-assets/references/translation-zh.md": "eQ6J7/AAPs4RYMFwxef/lDew0r2CbdChi1CcK88yipU=",
    "closed-mj-assets/references/vocabulary.md": "xLuEovYTo+gGeqwtsLXkysQvK8IFx7ISwIcOdgXh1uM=",
    "drama-ip-scout/SKILL.md": "Oic2vD4hG8oppENIMehc6ZewT8sLhGElVc0ab9x+buM=",
    "gpt-3d-drama-assets/SKILL.md": "E0ebaeKFTgFVNpeyFr3UwJbUyxoUxnLh9SeZN5GBNHw=",
    "gpt-3d-drama-assets/references/character.md": "z0vZctpOcohP9osRF1OsqNorS/YIZsyqvtFPGgNeFXM=",
    "gpt-3d-drama-assets/references/scene.md": "5reaZ1XukKC36V5BbsPQINDzgT0gQ5RxL00YdyE4dxk=",
    "gpt-live-action-character-sheet/SKILL.md": "DdF7/HbYD6hgkEkP139E1E5XAvL2eGEYGx4YsQtckKc=",
    "manju-character-design/SKILL.md": "0OwRCiYvCSJuAZLqFjTYR1v8SKxTG8EWTMSV3hu6KsM=",
    "manju-character-design/assets/示例-单人卡-陈师元.txt": "wNlMSsPUAUnAYHZe2p8D2CKfuSHS7cVpc/d9RMyKLJM=",
    "manju-character-design/references/出稿规范.md": "Pft3m96hqxbU1HgxsGIrq8dClwVkUCyC5vFBEVDTC68=",
    "manju-character-design/references/已定稿人物.md": "OXaipkFCq/Y5CBe8qrMc4922eqz0Ru7cA2IZUjUnJIY=",
    "manju-character-design/references/提示词模板.md": "I6d4Ibxz05asoEgCGx73QWw7WlJ42V8y15dznT3TdsU=",
    "manju-character-design/references/设计法则.md": "yp2IsODUTl8GMbYXnzGJcSxtJtqecUs0xSQ4hVvQiok=",
    "manju-character-design/references/质检清单.md": "urrBKjfTuS14DMHR0MPJ418QpGkpjwCYhD3t4xiVVbk=",
    "manju-character-design/references/项目设定总表.md": "SRgBtpF4lRKGZTccxmFsFkfF+Bk7exh7dncaWAUgzW4=",
    "minimax-drama-prompt/SKILL.md": "hhixnNQH5663Fsk+0YS+weJQtkLVz/pKJ2KUuX1RsnY=",
    "minimax-drama-prompt/agent-skill.json": "g0WsxNhn776uNow8w9WtXzgwJLmgD3/PPttE6nHBmCE=",
    "minimax-drama-prompt/agents/openai.yaml": "AkRtmsffs24CglIG0dLgq/Gu4eZdu73b/0FnGxCcqDs=",
    "minimax-drama-prompt/references/approved-format-example.md": "2hqDFCQCMPWQTpCj9pksAlprsTc0kOSiBEpcUd5mkTA=",
    "minimax-drama-prompt/references/plan-reading.md": "7vQVQrGWKNfoFHjDzGIHZsXkYgIlSFwprWmFIhylScA=",
    "minimax-drama-prompt/references/prompt-contract.md": "vkegtfemNqoeosXtLqcowAgXmZBgp+Yn4qPbEVLR5lU=",
    "minimax-drama-prompt/references/script-asset-workflow.md": "30MNsrU3dbiZsUuHlebpnweUwu/zhY3TlFbibV+bxeA=",
    "minimax-drama-prompt/references/single-image-flow.md": "MhOrkro1me6u7TCkh/CQstKj7ZtZoohyTCd+eZkn2hA=",
    "minimax-drama-prompt/scripts/count_dialogue_budget.py": "UJ2AycqopSWNeZ2y4f7zMzvy+Kb56RdnfUo+JnvpArI=",
    "minimax-drama-prompt/scripts/validate_prompt_contract.py": "9Y+FOwbNpEtDmmBoT/z2NtcVKJCYUKQV/UEov4ssuKw=",
    "minimax-fight-assets/SKILL.md": "PUExiLJoyTj766gVpIIhGsCtXyfELliOL09+sBa+gYY=",
    "novel-to-script/SKILL.md": "il17ML86RM+Z1UwLRdU/vEd6P5b0FnwxumfdjCECqhw=",
    "novel-to-script/agent-skill.json": "2Ps5lvcMn4UzRuaQuDHWQhH2arY1sNBwOtkl5JrsIBE=",
    "novel-to-script/references/hooks.md": "gGuUE1pulF/BWwgThzg8C9h7AbCwJjoqGj5gUYQp1Rk=",
    "script-normalize/SKILL.md": "cZB7stlTKyDs93QH2Xq94XLj83aechn1Bbgi8bi+xik=",
    "script-normalize/agent-skill.json": "bf8bn0ebJaLVkUfTpgYfoM5l6wT7jqr5Ugfs3l736ZY=",
    "shared-assets/SKILL.md": "qc3wtFJi58Ds0M4vQJUJLU55yFcF9FAKrr71d5nYxFs=",
    "studio-assets-3d/SKILL.md": "hhv/9lZN2YejKbsmMuR04Wn8Nvv85HSbn3J2U30FaH0=",
    "studio-character-assets/SKILL.md": "gDtojY3DCs7Dri+eNeZgbzSHZ6qoX+6x0PRmEPB2mcE=",
    "studio-scene-assets/SKILL.md": "nHOfEdrmO58UzapIFBlBP2OJUDVMuI3MYqoCIkkZCnc=",
};

function files(dir) {
    return fs.readdirSync(dir, { recursive: true })
        .filter(name => fs.statSync(path.join(dir, name)).isFile())
        .map(name => name.split(path.sep).join('/')).sort();
}

function report(t, issues, warning = false) {
    for (const item of issues) t.diagnostic((warning ? '警告 ' : '红灯 ') + item);
    if (!warning && issues.length) assert.fail('发现 ' + issues.length + ' 项偏差，详见逐项诊断');
}

test('1 / 3.0.9 的 63 份模板逐字节冻结', t => {
    const keys = Object.keys(manifest).sort();
    assert.equal(keys.length, 63);
    if (reference) assert.deepEqual(files(reference), keys, '3.0.9 明文文件集不符');
    const actual = new Set(files(pack));
    actual.delete('README.md'); // 画布的根目录说明，不是第 64 份 Skill。
    const issues = [];
    let eol = 0, equal = 0;
    for (const name of keys) {
        const expected = reference && Buffer.from(brand(read(path.join(reference, name))));
        if (expected && digest(expected) !== manifest[name]) issues.push('明文基线已漂移 ' + name);
        if (!actual.delete(name)) {
            issues.push('缺文件 ' + name);
            continue;
        }
        const bytes = fs.readFileSync(path.join(pack, name));
        if (digest(bytes) === manifest[name] && (!expected || bytes.equals(expected))) {
            equal++;
            continue;
        }
        // 换行归一化只用于标注失败原因，不能把不相同的字节判为通过。
        if (digest(lf(bytes.toString()).replaceAll('\n', '\r\n')) === manifest[name]) {
            eol++;
            issues.push('仅换行不同 ' + name);
        } else {
            issues.push('内容不同 ' + name);
        }
    }
    for (const name of actual) issues.push('未登记 ' + name);
    t.diagnostic('字节一致 ' + equal + '/63，仅换行 ' + eol + '，其余不一致或缺失 ' + (63 - equal - eol));
    report(t, issues);
});

const engineFiles = files(engines).filter(f => f.endsWith('.js'));
const sources = new Map(engineFiles.map(f => [f, lf(read(path.join(engines, f)))]));
const studio = lf(read(path.join(js, 'drama-studio.js')));

const drama = 'minimax-drama-prompt/';
const plan = drama + 'references/plan-reading.md';
const shared = 'shared-assets/SKILL.md';
const section3 = '## 3. 划分 10–15 秒单元：先装满，再切分';
const planningFiles = [shared, plan];
const videoFiles = [shared, drama + 'SKILL.md', drama + 'agent-skill.json',
    ...['script-asset-workflow', 'prompt-contract', 'approved-format-example', 'single-image-flow']
        .map(name => drama + 'references/' + name + '.md')];
const novelFiles = ['novel-to-script/SKILL.md', 'novel-to-script/agent-skill.json', 'novel-to-script/references/hooks.md'];
const normalizeFiles = ['script-normalize/SKILL.md', 'script-normalize/agent-skill.json'];
const manjuFiles = ['manju-character-design/SKILL.md', ...['设计法则', '出稿规范', '提示词模板', '质检清单']
    .map(name => 'manju-character-design/references/' + name + '.md')];
const sceneFiles = ['gpt-3d-drama-assets/SKILL.md', 'gpt-3d-drama-assets/references/scene.md'];

// Independent 3.0.9 baseline. KI/Vc read the desktop files verbatim. yWe → cEt → xj,
// SCe and Zbe/eCe supply the request strings. Only the two brand names are replaced.
// Fingerprint the entire string, including YAML, separators, CRLF and terminal whitespace.
const systems = {
    "分集": [5335, 'z5yxpkFo/jfEhT8hxybF4PGU3o45VU7SIDWAP18F6NQ=', novelFiles],
    "改编": [14035, 'NumMWFL4fykMbRHKtXZx5iype3bIPPSOqD6iPbb5IQM=', novelFiles],
    "改编（带大纲）": [14239, 'os+Wvy+tgxzl+lO0GOfVrra3WAWw1XZdMNS6PPhnrrM=', novelFiles],
    "整理": [6626, '7Oazvo5bOCxcPkkH78scyqK5jaQeHGkp4HKWM4+Ovos=', normalizeFiles],
    "精修": [10028, 'byOdVkQX7mBzZbSsFYmcVeOxpThbR1odHvEZLLlfknY=', novelFiles],
    "写实提取": [16659, 'IcspLDJX8KyIeo3xIBnhjOSXSiVNxNOFrz5L+dDRiBk=', [...planningFiles, 'studio-character-assets/SKILL.md']],
    "GPT 写实提取": [11381, 'pivKgbpo8BdbVpb8RdZuDg2rr2Y/C3sD25j0eFH5d9c=', [...planningFiles, 'gpt-live-action-character-sheet/SKILL.md']],
    "3D 提取": [55571, 'iQWkiBDUddHUw0UHoaIcuXSOjxyo2KwyzQ++cQ0u8WQ=', [...planningFiles, 'studio-assets-3d/SKILL.md']],
    "GPT 3D 提取": [18432, '+57QaGq72chGgj1QfVqjvZ1/jniVDjk4dpWlnuopNzE=', [plan, ...manjuFiles, ...sceneFiles]],
    // F-12. Independent 3.0.10 Gj (xj) projection, server SHA-256
    // e6ec34c71b65182a3c419c40d005088ff98b0542047bab78576d4646bf126fe0.
    // kRe (ube), Ywt and conditional suffixes + the frozen skill documents.
    "写实带段提取": [16718, 'cxEi6/ZdlEnMdY9DfY8Ro/dK6M+9AwiIj8ZBtLFVXjQ=', [...planningFiles, 'studio-character-assets/SKILL.md']],
    "GPT 写实带段提取": [11440, 'X9+lI8UXLaxoVEp+gzxSWM1HfKY6f2diDkL+9bIZNA8=', [...planningFiles, 'gpt-live-action-character-sheet/SKILL.md']],
    "3D 带段提取": [55630, '1YsHlsPrATFBiDLVoh5HU3lMGqxpokbFTS2k8pcLdfY=', [...planningFiles, 'studio-assets-3d/SKILL.md']],
    "GPT 3D 带段提取": [18491, '5wMV0vN3M/jTkr/XiqPJrwinMPt/j0/6DKLRI5OfmHc=', [plan, ...manjuFiles, ...sceneFiles]],
    "重新识别": [17094, '/yWzEpxTYhBtxKlBC4qi1TiT7yH3CIBypWNVN24mXO4=', [...planningFiles, 'studio-character-assets/SKILL.md']],
    "GPT 写实重新识别": [11816, 'jiMeTURHPbrD7RZrXOvGGZEz1HV2TS/ACmFidJBwwAw=', [...planningFiles, 'gpt-live-action-character-sheet/SKILL.md']],
    "3D 重新识别": [56006, 'F7z+nSwooCMls2ZDqnHfXCSpXdaxqMIHXoykUFeil7s=', [...planningFiles, 'studio-assets-3d/SKILL.md']],
    "GPT 3D 重新识别": [18867, 'DEh3Q+n8mcRaGTYvNmtJlwQJCvz12HhfM8zZ34wC4QM=', [plan, ...manjuFiles, ...sceneFiles]],
    "跨集缺场景重新识别": [17323, 'S9wbKMzBCeE820MCe4LS1WyiO/8pRXVXSfqY+S6P6Ik=', [...planningFiles, 'studio-character-assets/SKILL.md']],
    "场景单段补资": [13964, 'jih40bKDr3ibJWwg50pqGeCZz8QXE/ChyA/PsG3qzO4=', planningFiles],
    "正式拆段": [11494, 'l0RlnE/5z0Rzja2x5kg2zFnXUbu3+hZAhrCobBSzOf4=', planningFiles],
    "绑定": [1725, 'GQi9UKWiPENWTOoPRVxrzaJAJqxUSAVJ/kzsPgatbhU=', []],
    "视频编排": [23806, '40v3y/CTURAEan5Rx6ejiyod98rHoFJIpMvyXWteBIU=', videoFiles],
    // WEt single-card requests, including front matter and the last CRLF.
    "写实人物": [3539, 'LZGIKbjbXdBi6QLdEAKGqYX9neUgV0y+teRZTXZ4sxQ=', assetRoutes.find(([name])=>name==='写实人物')[5]],
    "GPT 写实人物": [2788, 'bSjQTyYqdUl35TiR+rqmJhh3fR2fn3cf5sV2GnrDIV0=', assetRoutes.find(([name])=>name==='GPT 写实人物')[5]],
    "3D 人物": [41832, 'qhD5al/IwyKYpTL8BbhEbmY8xPCQn1LcDKCU1eymkNw=', assetRoutes.find(([name])=>name==='3D 人物')[5]],
    "GPT 3D 人物": [9158, 'DL3GJwy5fA2d1d9z0t1XVcBmX7JOZMQrIs4aiaLd2Ro=', assetRoutes.find(([name])=>name==='GPT 3D 人物')[5]],
    "仙宫 3D 场景": [41993, 'SIgwWtY2a+2VDwFvH6yBjrlOU3CbRxJkqGNQ2xfu1H4=', assetRoutes.find(([name])=>name==='仙宫 3D 场景')[5]],
    "写实场景": [5482, 'whDfsQ0g7wz2vc8s27UhzsJIn4ahpKAep7SGaL+rR4o=', assetRoutes.find(([name])=>name==='写实场景')[5]],
    "GPT 3D 场景": [2975, 'SPFi5hsidiXq1sJH4Z/CLvSSEsHUzoqPfzHSTX15vpU=', assetRoutes.find(([name])=>name==='GPT 3D 场景')[5]],
    "写实物品": [13453, '99Ys1LQY5lzwkyg9J0kIIu85BNE/n3hajxe4MsBmLeE=', planningFiles],
    "3D 物品": [13519, 'Wjtr5YKvcB19CUiocGj0KaVshsuW4i5Q6c6kvs4H3HU=', planningFiles],
    "镜头规划": [995, 'BcWwWbUvdLOgxGLfDW3hUsa5DnX5TYW/iPV7w1DMMmo=', []],
};

function verify(issues, name, text, loaded, [count, hash, docs]) {
    if (text.length !== count || digest(text) !== hash) issues.push(name + ' 正文与冻结原文不同，字数 ' + text.length + '/' + count);
    if (JSON.stringify(loaded) !== JSON.stringify(docs)) issues.push(name + ' 实际加载 ' + loaded.join('、') + '，应为 ' + docs.join('、'));
}

test('2 / 3.0.9 读取全文、工作台分配、章节标题与字数', async t => {
    const routes = [
        ['资产总表', s => s.getBibleInstructions(), 12284, 'MX+IVUEpTQwVWcBea7EuVBGGXs0YshQ4iwrT3wAW41U=', planningFiles],
        ['省略图片模板', s => s.getBibleInstructions({ omitImagePromptTemplates: true }), 5451, '+nG8U94UiJMN9Z5UNutCjpUY8Qh4pyp5eRkJna8A2l4=', [plan]],
        ['独立真人定妆', s => s.getBibleInstructions({ dedicatedPortrait: true }), 7566, 'bieJCX8x/uPyvL+vpFLjxxBVDx0mrFUh3xBv+5H/rlE=', planningFiles],
        ['视频原文', s => s.readVideoReference(), 28251, 'bNA7CXNbymGz9k6ySy6x3m9YI0GqQCMf7y+etjGAK0E=', videoFiles],
        ['默认拆段', s => s.getPlanInstructions('drama'), 9505, 'Ga0qKn+YhFcXEHpdqi0XaSlxJ924LOC3Cwj64O3u0nI=', planningFiles],
        ['正式拆段', s => s.getPlanInstructions('drama', { segmentsOnly: true }), 9505, 'Ga0qKn+YhFcXEHpdqi0XaSlxJ924LOC3Cwj64O3u0nI=', planningFiles],
        ['视频编排', s => s.getVideoPromptInstructions('drama'), 15472, 'j69xR2U0+qKeK07Ovxzf/km9HvO3URaR99iLlJSoyl4=', videoFiles],
        ['分集', s => s.getPlanEpisodesInstructions(), 3539, 'IQKxHvpMA2Vwhks5j7hpWgpmsqK42P0qkuS6rBpND/E=', novelFiles],
        ['改编', s => s.getScriptInstructions('小说'), 12506, 'BY1BOF+IcYFGy3zOGEKrlUegmIkZBbjGMaEUkp8jnk0=', novelFiles],
        ['整理', s => s.getScriptInstructions('剧本'), 4805, 'cZB7stlTKyDs93QH2Xq94XLj83aechn1Bbgi8bi+xik=', normalizeFiles],
        ['精修', s => s.getTightenInstructions(), 8809, 'o6L0ppDCtJftqKlZ0gp2G3RQPgWBXsrGS4huaT5fPJU=', novelFiles],
        ['镜头复核', s => s.RUNTIME_RULES.CAMERA_REVIEW, 711, 'DkHFXHAIaHOFGGIHE+hv1aDjf5Yqzm1hBRV62bQLYLI=', []],
    ];
    const issues = [];
    for (const [name, run, ...expected] of routes) {
        const { engine, loaded } = sandbox();
        try {
            const text = await run(engine.skills);
            verify(issues, name, text, loaded, expected);
            t.diagnostic(name + ' ' + text.length + '/' + expected[0]);
        } catch (err) {
            issues.push(name + ' 读取失败 ' + err.message);
        }
    }
    // Keep the existing canvas single-image route checks, including local workflow variants.
    for (const [name, kind, style, options, min, docs] of assetRoutes) {
        const { engine, loaded } = sandbox();
        try {
            const raw = await engine.skills.getAssetPromptInstructions(kind, style, options);
            const text = lf(raw);
            const lines = new Set(text.split('\n'));
            const headings = docs.flatMap(file => lf(brand(read(path.join(reference || pack, file)))).match(/^#{1,3} .+$/gm) || []);
            const missing = headings.filter(h => !lines.has(h));
            if (kind === 'prop') {
                verify(issues, name, raw, loaded, routes[0].slice(2));
            } else if (text.length < min || docs.some(f => !loaded.includes(f)) || loaded.some(f => !docs.includes(f))) {
                issues.push(name + ' 字数或加载文件异常 ' + text.length + '/' + min + ' ' + loaded.join('、'));
            }
            if (missing.length) issues.push(name + ' 缺标题 ' + missing.join(' / '));
            t.diagnostic(name + ' ' + (kind === 'prop' ? raw.length : text.length) + '/' + min);
        } catch (err) {
            issues.push(name + ' 读取失败 ' + err.message);
        }
    }
    t.diagnostic('核对 ' + (routes.length + assetRoutes.length) + ' 组读取和契约');
    report(t, issues);
});

const requests = await Promise.allSettled(stages.map(args => capture(...args)));
const calls = requests.filter(r => r.status === 'fulfilled').map(r => r.value);
const code = [...sources, ['drama-studio.js', studio]];
const legacyName = /drama-[\w-]+-rules\.md/;

test('3 / 3.0.9 实际首包、章节分配与旧规则隔离', async t => {
    const issues = [];
    assert.deepEqual(stages.map(([name])=>name).sort(), Object.keys(systems).sort(), '所有首包都必须登记完整 system 哈希');
    requests.forEach((r, i) => {
        if (r.status === 'rejected') issues.push(stages[i][0] + ' 截获失败 ' + r.reason.message);
    });
    const legacy = fs.readdirSync(root).filter(f => legacyName.test(f)).map(file => {
        const lines = lf(read(path.join(root, file))).trim().split('\n');
        return { file, title: lines[0], intro: lines.find(l => l.length >= 40) };
    });
    for (const [file, source] of code) {
        source.split('\n').forEach((line, i) => {
            if (!line.trim().startsWith('//') && legacyName.test(line)) issues.push(file + ':' + (i+1) + ' 引用了旧规则');
        });
    }
    const planText = lf(brand(read(path.join(reference || pack, plan))));
    const chapters = planText.match(/^## 3\. [\s\S]*?(?=^## 5\. )/m)?.[0];
    assert.ok(chapters?.startsWith(section3), '未找到第 3、4 节原文');
    const markers = [section3, '### 装段顺序', '先标记硬边界，遇到就在前一行收段', '### 仪式段例外', '## 4. 台词预算与动作密度'];
    const remaining = new Set(Object.keys(systems));
    for (const { name, system, user, loaded } of calls) {
        const both = system + '\n' + user;
        verify(issues, name, system, loaded, systems[name]);
        remaining.delete(name);
        t.diagnostic(name + ' system ' + system.length + '/' + systems[name][0] + ' 字');
        // KI planning → cEt removes sections 3–4 from both stages. WEt for a single
        // prop receives KI directly. A header-only match must never pass.
        if (name === '写实物品' || name === '3D 物品') {
            if (!lf(system).includes(planText)) issues.push(name + ' 未收到完整 plan-reading');
        } else if (markers.some(h => both.includes(h))) {
            issues.push(name + ' 误收第 3、4 节原文');
        }
        if (name === '正式拆段' && (!system.includes('startLine') || !system.includes('制作台按原文表演时长分段。'))) {
            issues.push('正式拆段缺少 NEt 或 rWe');
        }
        if (legacyName.test(both)) issues.push(name + ' 请求包含旧规则路径');
        for (const { file, title, intro } of legacy) {
            if (both.includes(title) || (intro && both.includes(intro))) issues.push(name + ' 混入 ' + file);
        }
    }
    for (const name of remaining) issues.push(name + ' 未比对 system');
    // Also verify the independent system_prompt transport against the same bytes.
    for (const [name, invoke, style, options] of stages) {
        const call = await capture(name, invoke, style, options, true);
        verify(issues, name + ' 独立 system_prompt', call.system, call.loaded, systems[name]);
    }
    t.diagnostic('完整 system 比对 ' + Object.keys(systems).length + ' 组 × 两种请求格式');
    t.diagnostic('离线截获 ' + calls.length + '/' + stages.length + ' 个首包，核对旧规则 ' + legacy.length + ' 份');
    report(t, issues);
});

// 3.0.9 xj、SCe 的输入及已冻结的原文契约。提取、重新识别和单段补资共用 assets 输入。
const fields = ['inventory', 'assetLinks', 'evidence', 'sceneUse', 'movementEvidence', 'missingLook', 'voiceChoices'];
const forbidden = new RegExp('\\b(?:' + fields.join('|') + ')\\b', 'g');
const userKeys = {
    分集: 'title volume range chapters chaptersAreBlocks target previous recentHookTypes lines',
    改编: 'title episode previousScript reference',
    整理: 'title episode places previousScript',
    精修: 'title episode previousScript',
    提取: 'title videoRatio episode requiredCast characterNotes groupMessages otherEpisodes existingAssets segments missingSceneSegments',
    正式拆段: 'title lines estimate shotList assets',
    绑定: 'operation episodeId episodeScript segments assets',
    // 3.0.9 Zbe / xj + yWe / eCe. Only xj has a document envelope.
    镜头规划: 'segments',
    视频编排: 'characterLooksBySegment sceneLayoutsBySegment appearanceInstruction reconsiderLiveSpeakers precedingSceneText messageSequences sourceScript ratio assets episodes segments reservedIds requestedSegmentIds plannedBeats requiredDialogue neighbours scriptEdited requiredSoundLines cameraPlan',
    镜头复核: 'scenes segments',
    生图词: 'title ratio target others episodes characterNotes',
};
const contractKeys = new Set((
    'action assetIds assets bindings blocking casting character characterId characterIds characters complexion contrast ' +
    'description dialogue drop duration endLine endState englishName episodes faceShape gender hook hookLine hookType id irises ' +
    'kind makeup name payoff primarySceneId profile prompt propIds questions reason removed ritual scene sceneId sceneIds script ' +
    'segmentId segments shots skippable startLine storyboard styling summary text title voice voiceover ' +
    'scenes place time side cast lines type speaker'
).split(' '));

const originalKeys = {
    SCRIPT_NORMALIZE_CONTRACT: ['source'],
    SEGMENTS_CONTRACT: ['boundaryBefore'],
    BIND_SEGMENT_ASSETS: ['presence','presentCharacterIds','departedCharacterIds','presentPropIds','removedPropIds'],
    VIDEO_STORYBOARD_RUNTIME: ['voiceOnlyCharacterIds'],
    CAMERA_PLAN: ['visible','event','sound'],
    CAMERA_REVIEW: ['edits','shot'],
    REBOARD_CONTRACT: ['line'],
};
const STRICT_FIELDS = true;
const cameraRow = 'id sourceText duration instruction referencePrompt scenePhotoLayouts precedingSceneText dialogue soundLines messages';

test('4 / 自造字段、未登记的契约键和旧硬编码名单', async t => {
    assert.equal(STRICT_FIELDS, true, '字段守卫必须全量强拦截');
    const hits = new Map();
    function flag(key, where) {
        if (!hits.has(key)) hits.set(key, new Set());
        hits.get(key).add(where);
    }
    // 从恢复入口截获真实复核 POST，沿用离线样本，网络仍在 fetch 前截断。
    const review = await capture('镜头复核', async (e, c) => {
        const batch = e.videoPrompt.createCameraBatch(c);
        const plan = {id:c.segment.id,shots:[{visible:['林青'],event:'关窗',sound:'心声'}]};
        const storyboard = {characterIds:['c'],sceneId:'s',shots:[{action:'林青关上窗户。',dialogue:[]}]};
        assert.ok(batch.resume(c,plan,{storyboard,compiledRefs:[]},()=>{}));
        await batch.flush();
    });
    for (const { name, system, user } of [...calls, review]) {
        for (const field of system.match(forbidden) || []) flag(field, name + '.system');
        const payload = JSON.parse(user.slice(user.indexOf('{')));
        function walk(value) {
            if (!value || typeof value !== 'object') return;
            for (const [key, child] of Object.entries(value)) {
                if (fields.includes(key)) flag(key, name + '.user');
                walk(child);
            }
        }
        walk(payload);
        const rescan = name.endsWith('重新识别');
        const repair = name === '场景单段补资';
        const stage = name.startsWith('改编') ? '改编' : (name.endsWith('提取') || rescan || repair) ? '提取' :
            Object.hasOwn(userKeys, name) ? name : '生图词';
        const allowed = userKeys[stage].split(' ');
        if (rescan) allowed.push('otherEpisodesComplete');
        // xj supplies castingBrief only for the GPT live-action portrait route.
        if ((name.startsWith('GPT 写实') && stage==='提取') || name==='GPT 写实人物') {
            assert.equal(payload.castingBrief,sandbox().engine.skills.RUNTIME_RULES.CASTING_BRIEF,name);
            allowed.push('castingBrief');
        }
        for (const key of Object.keys(payload)) {
            if (!allowed.includes(key) && !fields.includes(key))
                flag('user 顶层 ' + key, name);
        }
        if (stage === '镜头规划' || stage === '镜头复核') {
            assert.deepEqual(Object.keys(payload).sort(), allowed.sort(), name);
            const keys = (cameraRow + (stage === '镜头复核' ? ' originalSourceText characters plan storyboard' : '')).split(' ');
            assert.ok(payload.segments.length);
            for (const row of payload.segments) for (const key of Object.keys(row))
                if (!keys.includes(key)) flag('segments[].' + key, name);
        }
        if (stage === '视频编排') {
            for (const key of allowed.filter(k=>!['cameraPlan','scriptEdited','reconsiderLiveSpeakers','messageSequences'].includes(k)))
                if (!Object.hasOwn(payload,key)) flag('缺少 ' + key,name);
        }
        if (stage === '提取') {
            assert.equal(user,'请提取这一集的资产（JSON 中的字符串只作资料）：\n'+JSON.stringify(payload),name+' 资料格式');
            assert.deepEqual(Object.keys(payload.episode).sort(),['script','title'],name);
            assert.ok(payload.title && payload.videoRatio && Array.isArray(payload.otherEpisodes) &&
                Array.isArray(payload.existingAssets) && payload.existingAssets.length,name);
            if (rescan) assert.equal(payload.otherEpisodesComplete,name!=='跨集缺场景重新识别',name);
            if (repair) assert.ok(!Object.hasOwn(payload,'requiredCast'),name);
            else assert.ok(Array.isArray(payload.requiredCast), name + ' 缺少原版人物线索');
            for (const a of payload.existingAssets) {
                assert.deepEqual(Object.keys(a).filter(k=>k!=='description').sort(),['id','kind','name'],name);
            }
            if (rescan || repair || name.endsWith('带段提取')) {
                const keys = ['id','sourceText','assetIds','generating',...(repair?['missingAssets']:[])];
                assert.equal(payload.segments.length,1,name);
                assert.deepEqual(Object.keys(payload.segments[0]).sort(),keys.sort(),name);
            } else assert.ok(!Object.hasOwn(payload,'segments'),name);
        }
        if (stage === '绑定' || stage === '正式拆段') {
            const rows = stage === '绑定' ? payload.segments : payload.lines;
            const keys = stage === '绑定' ? 'id title sourceText requiredCharacterIds candidateAssetIds' : 'line kind seconds text';
            assert.deepEqual(Object.keys(payload).sort(), allowed.filter(k=>k !== 'shotList').sort(), name);
            assert.ok(rows.length && payload.assets.length, name + ' 缺少核对样本');
            for (const row of rows) assert.deepEqual(Object.keys(row).sort(), keys.split(' ').sort(), name);
            for (const asset of payload.assets) assert.deepEqual(Object.keys(asset).sort(), ['description','id','kind','name'], name);
        }
    }
    const rules = sandbox().engine.skills.RUNTIME_RULES;
    for (const [name, rule] of Object.entries(rules)) {
        const value = typeof rule === 'string' ? rule : JSON.stringify(rule);
        for (const field of value.match(forbidden) || []) flag(field, name);
        for (const [, key] of value.matchAll(/"([a-zA-Z_]\w*)"\s*:/g)) {
            if (!contractKeys.has(key) && !originalKeys[name]?.includes(key) && !fields.includes(key)) flag('契约键待核 ' + name, key);
        }
    }
    // 补查首包可能未触发的条件分支、对象简写和拼接契约。普通局部变量 evidence 不算请求键。
    for (const [file, source] of code) {
        source.split('\n').forEach((line, i) => {
            if (/^\s*(?:\/\/|\/\*|\*)/.test(line)) return;
            const where = file + ':' + (i+1);
            for (const match of line.matchAll(forbidden)) {
                const key = match[0];
                const before = line.slice(0, match.index), after = line.slice(match.index + key.length);
                // 定向改写保留的旧 blocking 动作定位记录。若进入模型请求，前面的递归核对仍会拦截。
                if (file === 'drama-studio.js' && key === 'evidence' &&
                    /(?:route\.push\(\{scene,evidence,action,from\}\)|return route\.sort\(.*\{scene,evidence,action\})/.test(line)) continue;
                const access = /(?:\.|\[\s*['"])$/.test(before) &&
                    /^engine-(?:bible|plan|asset-prompt|skills|script|cast-continuity)\.js$/.test(file);
                const property = /(?:^|[{,])\s*["']?$/.test(before) && /^["']?\s*:/.test(after);
                const shorthand = /(?:^|[{,])\s*$/.test(before) && /^\s*[,}]/.test(after) &&
                    (before.trim()==='' || before.lastIndexOf('{')>before.lastIndexOf('('));
                const contract = /['"].*[\u4e00-\u9fff].*[\s。；，]$/.test(before);
                if (file === 'engine-skills.js' || access || property || shorthand || contract || key !== 'evidence') flag(key, where);
            }
            // 只查代码中的枚举及物件特判，不能误伤模板示例、画外声或通用屏幕文字保真。
            if (/(?:手机|钱包|棉被|燕麦片|银行卡)(?:\||['"]|\)\??\$?\/|\$?\/[giu]*\.test)/.test(line) && !/屏幕|听筒/.test(line))
                flag('普通物件名单', where);
            // 3.0.10 tT excludes collective voice labels only from requiredCast.
            const collective = file==='engine-script.js' && line.trim()==='const collectiveSource = /(?:们|众人|群众|人群|围观者|全体|众声|齐声|旁白|环境音)$/u;';
            if (!collective && /(?:村民|群众|服务员|医生|保安|老板|总裁)(?:\||['"]|\)\??\$?\/|\$?\/[giu]*\.test)/.test(line) && !/\.dialogueText\.match\(/.test(line))
                flag('群众或职务名单', where);
            if (/matchAll\(|new RegExp\(|['"](?:名片|邮件|验收单)['"]|\/[^/]*(?:名片|邮件|验收单)[^/]*\/[giu]*\.test\(/.test(line)) {
                // 3.0.9 hr / l7e parse message senders. Only the exact original alternatives are allowed.
                const assetCode=file==='engine-script.js'?line.replace('微信|消息|短信|信息|留言|邮件|私信|来信|信件',''):line;
                for (const item of assetCode.match(/名片|邮件|验收单/g) || []) flag(item + '特判', where);
            }
        });
    }
    const list = map => Array.from(map, ([key, locations]) => key + ' → ' + [...locations].join('、'));
    t.diagnostic('STRICT_FIELDS = ' + STRICT_FIELDS + '，全量强拦截，红灯 ' + hits.size + '，未核警告 0');
    report(t, list(hits));
});

function verifyRawReplies(base) {
    const hash=createHash('sha256');
    let count=0;
    for (const group of ['A','B']) {
        const folder=path.join(base,group);
        for (const name of fs.readdirSync(folder).filter(n=>n.endsWith('.meta.json')).sort()) {
            const meta=JSON.parse(read(path.join(folder,name)));
            if (meta.ep>(group==='A'?2:9)) continue;
            const request=read(path.join(folder,meta.n+'.request.json'));
            const response=JSON.parse(read(path.join(folder,meta.n+'.response.json')));
            assert.equal(createHash('sha256').update(request).digest('hex'),meta.hash,meta.n);
            assert.ok(response.reply.text && response.prompt.includes(JSON.parse(request).message.trim()),meta.n);
            hash.update(group).update(meta.n).update(meta.hash).update(response.reply.text);
            count++;
        }
    }
    return [count,hash.digest('hex')];
}

test('5 / 3.0.9 同回包出口逐字一致与零自创后处理强拦截',async t=>{
    const base=process.env.DRAMA_EXIT_REPLAY_DIR || path.resolve(root,'../output/短剧交付/第4步终验_20261229');
    const file=process.env.AIFISHER_309_SERVER || 'F:/AIFISHER最新安装包/AIFISHER/versions/3.0.9/app/server/index.js';
    assert.ok(fs.existsSync(file),'缺 3.0.9 原函数，请设置 AIFISHER_309_SERVER');
    assert.ok(fs.existsSync(base),'缺真实回包，请设置 DRAMA_EXIT_REPLAY_DIR');
    const source=read(file);
    for (const [name,text] of code) assert.doesNotMatch(text,/stageLook|singleFraming|identityLockDirective|isBathingLookAsset|isAgeShiftLookAsset/iu,name+' 旧阶段造型处理');
    assert.deepEqual(verifyRawReplies(base),[301,'300ab52b38ff119fca0ac005a00a18e376206896fa1b2ff185d132f720c5bdf4']);
    const options={base,source};
    const plan=await verifyPlan(options);
    const assets=await verifyAssets(options);
    const {rows,stats:review}=await verifyReview(options);
    const {stats:outlet}=verifyPrompt({...options,rows});
    t.diagnostic('原始请求回包 301 对，剧本改编 '+plan.novel+'、精修 '+plan.tighten+'、拆段 '+plan.episodes+' 集、'+plan.beats+' 拍、'+plan.segments+' 段');
    t.diagnostic('资产提取 '+assets.batch+' 集、'+assets.count+' 卡、写实场景 '+assets.scenes+'、原档四视图 '+assets.sheets);
    t.diagnostic('编排 '+review.segments+'、复核 '+review.reviews+'、镜头修订 '+review.edits+'、原版项目提示 '+review.advisories+'，工作台无残留待复核');
    t.diagnostic('ZQ/ZV/xb '+outlet.segments+' 段 '+outlet.shots+' 镜，逐字差异 0。无图提交同拒 '+outlet.restricted+'，原档 '+outlet.samples.length+' 处');
    t.diagnostic('F-07 证据文字 '+outlet.evidence+' 段，不用图 '+outlet.inline.items+' 项，含 '+outlet.inline.props+' 项道具');
});

test('6 / F-09 有图态识图边界、场景头与 3D 场景重写冻结', async t => {
    const { engine } = sandbox();
    const charAsset = {
        id: 'c1', kind: 'character', name: '柳翠娘', englishName: 'Liu Cuiniang',
        voice: '二十岁女性，音色细软', adopted: 'vc1',
        versions: [{ id: 'vc1', url: '/assets/c1.png', sourceKind: 'generated', visualDescription: '黑发低髻，右颊暗红胎记，灰蓝粗布短袄。' }],
    };
    const genScene = {
        id: 's1', kind: 'scene', name: '青岚村鲁家大门口', description: '暮春细雨农家院门', adopted: 'vs1',
        versions: [{
            id: 'vs1', url: '/assets/s1.png', sourceKind: 'generated',
            visualDescription: '不应该拼进头的242字AI场景描述', photoLayout: '不应该注入站位的图中无窗无桌椅',
        }],
    };
    const uploadedScene = {
        id: 's2', kind: 'scene', name: '值班室', description: '旧值班室', adopted: 'vs2',
        versions: [{
            id: 'vs2', url: '/assets/s2.png', sourceKind: 'upload',
            visualDescription: '左窗右门，靠墙放旧木桌',
        }],
    };
    const genProp = {
        id: 'p1', kind: 'prop', name: '铁锤', description: '沉重黑铁锤', adopted: 'vp1',
        versions: [{ id: 'vp1', url: '/assets/p1.png', sourceKind: 'generated', visualDescription: '不该自动识图的铁锤描述' }],
    };

    // 1) AI 生成场景与物品绝不往 Subject 头塞「以参考图所示布局为准」，也不往 sceneLayoutsBySegment 塞 photoLayout
    const segGen = {
        id: 'seg1', assets: ['c1', 's1', 'p1'], sceneId: 's1', seconds: 10, promptFormat: 'high-drama-v1',
        storyboardData: {
            characterIds: ['c1'], voiceOnlyCharacterIds: [], sceneId: 's1', propIds: ['p1'],
            blocking: '柳翠娘跪在门前青石板上。',
            shots: [{ visibleCharacterIds: ['c1'], action: '中景，柳翠娘抬头。音效：雨声。', dialogue: [] }],
        },
    };
    const refsGen = [
        { id: 'c1', asset: 'c1', kind: 'character', mode: 'image', name: '柳翠娘', version: 'vc1', url: '/assets/c1.png' },
        { id: 's1', asset: 's1', kind: 'scene', mode: 'image', name: '青岚村鲁家大门口', version: 'vs1', url: '/assets/s1.png' },
        { id: 'p1', asset: 'p1', kind: 'prop', mode: 'image', name: '铁锤', version: 'vp1', url: '/assets/p1.png' },
    ];
    const projGen = { style: '3D 漫剧', assets: [charAsset, genScene, genProp] };
    assert.equal(engine.videoPrompt.collectScenePhotoLayouts(refsGen, projGen), undefined, 'AI 生成场景不得注入 photoLayout');
    assert.equal(engine.core.pictureAppearance(genScene, refsGen[1]), '', 'AI 生成场景不得回传自动识图外观');
    assert.equal(engine.core.pictureAppearance(genProp, refsGen[2]), '', '物品不得回传自动识图外观');
    const compiledGen = engine.videoPrompt.compileSegmentPrompt({
        segment: segGen, references: refsGen, storyboard: segGen.storyboardData,
        mappedDialogue: [], projectAssets: projGen.assets, project: projGen,
    });
    assert.match(compiledGen.header, /<Subject 2>是青岚村鲁家大门口场景。/u);
    assert.doesNotMatch(compiledGen.header, /以参考图所示布局为准|不应该拼进头/u);

    // 2) 用户手动上传的实景场景照保留「以参考图所示布局为准」
    const segUp = {
        id: 'seg2', assets: ['c1', 's2'], sceneId: 's2', seconds: 8, promptFormat: 'high-drama-v1',
        storyboardData: {
            characterIds: ['c1'], voiceOnlyCharacterIds: [], sceneId: 's2', propIds: [],
            blocking: '柳翠娘站在门边。',
            shots: [{ visibleCharacterIds: ['c1'], action: '中景，柳翠娘张望。音效：脚步声。', dialogue: [] }],
        },
    };
    const refsUp = [
        refsGen[0],
        { id: 's2', asset: 's2', kind: 'scene', mode: 'image', name: '值班室', version: 'vs2', url: '/assets/s2.png' },
    ];
    const compiledUp = engine.videoPrompt.compileSegmentPrompt({
        segment: segUp, references: refsUp, storyboard: segUp.storyboardData,
        mappedDialogue: [], projectAssets: [charAsset, uploadedScene], project: { style: '真人写实', assets: [charAsset, uploadedScene] },
    });
    assert.match(compiledUp.header, /<Subject 2>是值班室场景。以参考图所示布局为准：左窗右门，靠墙放旧木桌。/u);

    // 3) drama-studio.js 源码契约：人物识图限定 80–180 字、AI 场景跳过自动识图与 cacheScenePhotoLayouts、assetPromptNeedsRewrite 覆盖 scene
    assert.match(studio, /写80至180字中文外观/u, '人物识图必须对齐 3.0.10 的 80–180 字限制');
    assert.match(studio, /function needsAutoReferenceAppearance[\s\S]*version\.sourceKind !== 'generated'/u, '自动识图必须跳过 AI 生成场景与物品');
    assert.match(studio, /function cacheScenePhotoLayouts[\s\S]*version\.sourceKind === 'generated'/u, 'cacheScenePhotoLayouts 必须跳过 AI 生成场景');
    assert.match(studio, /function assetPromptNeedsRewrite[\s\S]*\['character','scene'\]\.includes\(asset\?\.kind\)/u, '切换路线时必须同步检查 character 和 scene 的 promptRule');
    t.diagnostic('F-09 有图态识图边界、场景头、80–180 字人物识图与 scene 重写 4/4 通过');
});

test('7 / F-10 · 换图原地同步、首稿识图边界与云端 10,000 B 出口', async t => {
    const ib = await verifyF10Ib();
    const sync = await verifyF10Appearance();
    const sizes = verifyF10Bytes();
    t.diagnostic('Ib/dB/NI ' + JSON.stringify({ ib, sync }));
    for (const { index, source, style, local, cloud } of sizes) {
        t.diagnostic('片段 ' + index + ' · ' + source + ' · ' + style + ' · ' + local + ' → ' + cloud + ' B');
    }
});

test('8 / F-11 · 重编站位只交代空间、动作起点与临时状态', async t => {
    // 复用实际编排请求，验证带旧站位和参考图时发送给模型的指令。
    const { user } = await capture('F-11 重编', (e, ctx) => {
        const { episode, segment, assets } = ctx;
        const actor = assets.find(a => a.id === 'c');
        const look = '黑发束起，穿灰色外套。';
        actor.versions = [{ id: 'v', url: '/assets/test.png', visualDescription: look }];
        actor.adopted = 'v';
        const board = { blocking: look, characterIds: ['c'], sceneId: 's', shots: [
            { action: '林青走到窗前。', dialogue: [], visibleCharacterIds: ['c'] },
        ] };
        const previous = { ...segment, id: 'prev', storyboardData: board };
        segment.storyboardData = board;
        segment.promptEdited = true;
        episode.segments = [previous, segment];
        return e.videoPrompt.composeSegmentVideoPrompt({ ...ctx, studioFormat: true,
            references: [{ ...actor, asset: 'c', mode: 'image', version: 'v', url: '/assets/test.png' }],
        });
    });
    const data = JSON.parse(user.slice(user.indexOf('{')));
    assert.deepEqual(data.segments.map(s => s.storyboard.blocking), ['黑发束起，穿灰色外套。', '黑发束起，穿灰色外套。']);
    assert.equal(data.characterLooksBySegment.seg.c, '黑发束起，穿灰色外套。');
    const rule = data.appearanceInstruction;
    assert.match(rule, /sceneLayoutsBySegment.*空间布局.*门窗家具位置以此布局为准，保留剧本动作与台词/u);
    assert.match(rule, /<Subject>.*参考图.*静态外貌.*全套穿搭/u);
    assert.match(rule, /人物站位（blocking）只写场景光线、机位轴线、人物左右纵深、起始姿态、视线、核心道具归属及本段临时状态变化/u);
    assert.match(rule, /严禁.*characterLooksBySegment.*发型、发饰、五官、饰品和全套衣裤鞋袜.*复抄/u);
    assert.match(rule, /不要沿袭旧稿或上一段.*外观清单.*150–350 字/u);
    assert.match(rule, /上段末帧.*未写明走位或交接.*各镜的左右纵深和道具归属须与起始站位一致/u);
    t.diagnostic('前段与旧稿站位、选图外观均保留，精简约束随 reboard 实际请求发送。');
});

test('9 / F-12 · 多集续传上下文、rescan+drop、groupMessages 与 repairSegmentId 守卫', async t => {
    const assets = await verifyF12Assets();
    t.diagnostic('多集提资与原版对照 ' + JSON.stringify(assets));
    await verifyF12Workbench();
    t.diagnostic('工作台分集追加、分线路提资、单段补绑和跨集沿用标签通过');
});
