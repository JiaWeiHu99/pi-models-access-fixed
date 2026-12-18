#!/usr/bin/env node
/**
 * 补丁: pi-models-access 的 DeepSeek provider
 *
 * 1) 能力判定: deepseek-flash 被判成不支持图片(官网/API 实际支持)
 *    - KNOWN_MODELS 增加 deepseek-flash (vision: true)
 *    - fetchModelIds 读 /models 的 input_modalities, 按 id 记录是否支持 image
 *    - buildModels 用 isVisionModel(): /models > KNOWN_MODELS > id 含 "flash"
 * 2) 展示名对齐官网: DeepSeek-V4.1-Flash-1214 / DeepSeek-V4-Pro-0813
 *    - KNOWN_MODELS 里改名; 同时从 /models 抓 name + badge 给未知 id 用
 * 3) 能力/名字写入 models 缓存(deepseek-models.cache.json), 离线也保留
 * 4) 顺手修: headless 退出时 statusUI 已置空会抛 TypeError
 *
 * 用法: node patch-pi-models-access.mjs [目标文件]
 * 幂等: 每个步骤都有独立的 marker, 重复执行会全部跳过。
 */
import fs from "node:fs";

const FILE =
  process.argv[2] ??
  "C:/Users/Administrator/.pi/agent/npm/node_modules/pi-models-access/extensions/deepseek.ts";

if (!fs.existsSync(FILE)) {
  console.error("找不到文件: " + FILE);
  process.exit(1);
}

let src = fs.readFileSync(FILE, "utf8");
const applied = [];
const skipped = [];

/**
 * 单次替换。marker 是"该步骤已生效"的特征串(在后续步骤改动后仍存在),
 * 缺省用 to。
 */
function replaceOnce(name, from, to, marker) {
  const m = marker ?? to;
  if (src.includes(m)) {
    skipped.push(name + " (已打过)");
    return;
  }
  if (!src.includes(from)) {
    console.error("补丁失败: 找不到锚点 -> " + name);
    process.exit(1);
  }
  const parts = src.split(from);
  if (parts.length !== 2) {
    console.error("补丁失败: 锚点不唯一 -> " + name);
    process.exit(1);
  }
  src = parts.join(to);
  applied.push(name);
}

// ── 1. KNOWN_MODELS: 新增 deepseek-flash, 展示名对齐官网 ──────────────
replaceOnce(
  "KNOWN_MODELS += deepseek-flash (vision, 官方展示名)",
  `const KNOWN_MODELS: KnownModelDef[] = [
	{
		id: "deepseek-v4-flash",`,
  `const KNOWN_MODELS: KnownModelDef[] = [
	{
		id: "deepseek-flash",
		name: "DeepSeek-V4.1-Flash-1214",
		vision: true,
		cost: {
			offPeak: { input: 0.22, output: 0.66, cacheRead: 0.007, cacheWrite: 0 },
			peak: { input: 0.44, output: 1.32, cacheRead: 0.014, cacheWrite: 0 },
		},
	},
	{
		id: "deepseek-v4-flash",`,
  `		id: "deepseek-flash",\n`,
);

replaceOnce(
  "deepseek-v4-pro 展示名",
  `\t\tid: "deepseek-v4-pro",\n\t\tname: "DeepSeek V4 Pro",`,
  `\t\tid: "deepseek-v4-pro",\n\t\tname: "DeepSeek-V4-Pro-0813",`,
  `name: "DeepSeek-V4-Pro-0813"`,
);

// ── 2. 缓存结构 + 能力/名字映射声明 ──────────────────────────────────
replaceOnce(
  "ModelsCache += vision/names + 映射表声明",
  `interface ModelsCache {
	fetchedAt: number;
	ids: string[];
}`,
  `interface ModelsCache {
	fetchedAt: number;
	ids: string[];
	vision?: Record<string, boolean>;
	names?: Record<string, string>;
}

// /models 返回的 input_modalities 能力表 (id → 是否支持 image)。
// 缺失时回落到 KNOWN_MODELS / id 命名规则。
const apiVisionById = new Map<string, boolean>();
// /models 的展示名 (name + client_metadata.deepseek-harness.badge.text)。
// 仅用于 KNOWN_MODELS 里没有的新 id, 避免名字退化成 prettyName。
const apiNameById = new Map<string, string>();`,
  `const apiNameById = new Map<string, string>();`,
);

// ── 3. fetchModelIds: 解析 input_modalities / name / badge ───────────
replaceOnce(
  "/models 返回类型含 name/badge",
  `\t\tconst json = (await res.json()) as { data?: { id?: string }[] };`,
  `\t\tconst json = (await res.json()) as {
			data?: {
				id?: string;
				name?: string;
				input_modalities?: string[];
				client_metadata?: { "deepseek-harness"?: { badge?: { text?: string } } };
			}[];
		};`,
  `client_metadata?: { "deepseek-harness"?: { badge?: { text?: string } } };`,
);

replaceOnce(
  "fetchModelIds 记录 input_modalities / name / badge",
  `\t\tconst ids = (json.data ?? []).map((m) => m.id).filter((id): id is string => !!id);`,
  `\t\tconst rows = json.data ?? [];
		for (const m of rows) {
			if (!m.id) continue;
			if (Array.isArray(m.input_modalities)) {
				apiVisionById.set(m.id, m.input_modalities.includes("image"));
			}
			const badge = m.client_metadata?.["deepseek-harness"]?.badge?.text;
			if (m.name) apiNameById.set(m.id, badge ? m.name + "-" + badge : m.name);
		}
		const ids = rows.map((m) => m.id).filter((id): id is string => !!id);`,
  `apiNameById.set(m.id, badge ? m.name + "-" + badge : m.name);`,
);

// ── 4. 能力判定 helper ───────────────────────────────────────────────
replaceOnce(
  "isVisionModel helper",
  `// ── Model definition builder ──────────────────────────────────────────
function prettyName(id: string): string {`,
  `// ── Model definition builder ──────────────────────────────────────────
// 图片输入能力判定优先级:
//   1) /models 的 input_modalities (权威)
//   2) KNOWN_MODELS 里的 vision 标记
//   3) 兜底: id 里带 flash 的视为支持 (DeepSeek 官方 flash 线均支持图片,
//      例如别名 deepseek-v4-flash 实际落到 deepseek-flash)
function isVisionModel(id: string, known?: KnownModelDef): boolean {
	const api = apiVisionById.get(id);
	if (api !== undefined) return api;
	if (known?.vision === true) return true;
	return /flash/i.test(id);
}

function prettyName(id: string): string {`,
  `function isVisionModel(id: string, known?: KnownModelDef): boolean {`,
);

replaceOnce(
  "buildModels 使用 isVisionModel / apiNameById",
  `\t\t\tname: known?.name ?? prettyName(id),`,
  `\t\t\tname: known?.name ?? apiNameById.get(id) ?? prettyName(id),`,
  `apiNameById.get(id) ?? prettyName(id)`,
);

replaceOnce(
  "buildModels 使用 isVisionModel",
  `\t\t\tinput: known?.vision ? (["text", "image"] as ("text" | "image")[]) : (["text"] as ("text" | "image")[]),`,
  `\t\t\tinput: isVisionModel(id, known) ? (["text", "image"] as ("text" | "image")[]) : (["text"] as ("text" | "image")[]),`,
  `isVisionModel(id, known) ?`,
);

// ── 5. 缓存写入 / 读取 ───────────────────────────────────────────────
replaceOnce(
  "缓存写入 vision/names",
  `\t\twriteJSON(MODELS_CACHE_PATH, { fetchedAt: Date.now(), ids: live });`,
  `\t\twriteJSON(MODELS_CACHE_PATH, {
			fetchedAt: Date.now(),
			ids: live,
			vision: Object.fromEntries(apiVisionById),
			names: Object.fromEntries(apiNameById),
		});`,
  `names: Object.fromEntries(apiNameById)`,
);

replaceOnce(
  "缓存读取 vision/names (无 key 分支)",
  `\tif (!apiKey) {
		const cache = readJSON<ModelsCache | null>(MODELS_CACHE_PATH, null);
		const ids = new Set<string>(cache?.ids?.length ? cache.ids : []);`,
  `\tconst seedVisionFromCache = (c: ModelsCache | null) => {
		for (const [id, ok] of Object.entries(c?.vision ?? {})) {
			if (!apiVisionById.has(id)) apiVisionById.set(id, ok);
		}
		for (const [id, n] of Object.entries(c?.names ?? {})) {
			if (!apiNameById.has(id)) apiNameById.set(id, n);
		}
	};
	if (!apiKey) {
		const cache = readJSON<ModelsCache | null>(MODELS_CACHE_PATH, null);
		seedVisionFromCache(cache);
		const ids = new Set<string>(cache?.ids?.length ? cache.ids : []);`,
  `const seedVisionFromCache = (c: ModelsCache | null) => {`,
);

replaceOnce(
  "缓存读取 vision/names (回落分支)",
  `\tconst merged = live ?? cache?.ids ?? [];`,
  `\tseedVisionFromCache(cache);
	const merged = live ?? cache?.ids ?? [];`,
  `\tseedVisionFromCache(cache);\n\tconst merged = live ?? cache?.ids ?? [];`,
);

// ── 6. 顺手修: 退出时 statusUI 已置空, headless 会抛 TypeError ────────
if (!src.includes("statusUI?.setStatus(BALANCE_STATUS_KEY, formatBalanceStatus(balance));")) {
  replaceOnce(
    "statusUI 空值保护",
    "\tstatusUI.setStatus(BALANCE_STATUS_KEY, formatBalanceStatus(balance));",
    "\tstatusUI?.setStatus(BALANCE_STATUS_KEY, formatBalanceStatus(balance));",
  );
}

fs.writeFileSync(FILE, src, "utf8");
console.log("已打补丁: " + FILE);
for (const a of applied) console.log("  ✓ " + a);
for (const s of skipped) console.log("  - 跳过 " + s);
