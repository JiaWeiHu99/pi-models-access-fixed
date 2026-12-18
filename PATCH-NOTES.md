# pi-models-access-fixed (fork of pi-models-access@1.2.1)

上游: https://github.com/blueye-y/pi-models-access (npm: `pi-models-access`)

只改了一个文件: `extensions/deepseek.ts`。完整 diff 见 `deepseek-flash-fix.diff`，
可重放补丁脚本见 `patch-deepseek-fix.mjs`（幂等，可直接对上游 1.2.1 的文件执行）。

## 改了什么

### 1. deepseek-flash 支持图片输入（问题修复）

上游把模型能力写死在 `KNOWN_MODELS`（只有 `deepseek-v4-flash` / `deepseek-v4-pro` /
`deepseek-v4-flash-vision-exp`），`buildModels()` 里用

```ts
input: known?.vision ? ["text", "image"] : ["text"]
```

决定能力。但 DeepSeek 的 `GET /models` 现在返回的是新 id `deepseek-flash`，
它在硬编码表里查不到 → 被判成 text-only，图片根本发不出去。

而官方 API 实际支持：

```json
{"id":"deepseek-flash","name":"DeepSeek-V4.1-Flash",
 "input_modalities":["text","image"],
 "client_metadata":{"deepseek-harness":{"badge":{"text":"1214"}}}}
```

修复:

- `KNOWN_MODELS` 增加 `deepseek-flash`（`vision: true`，价格同 v4-flash）
- `fetchModelIds()` 解析 `/models` 的 `input_modalities`，按 id 记入 `apiVisionById`
- 新增 `isVisionModel(id, known)`，优先级:
  `/models` 的 input_modalities → `KNOWN_MODELS.vision` → id 含 `flash`
- 能力表写入 `~/.pi/agent/deepseek-models.cache.json` 的 `vision` 字段，离线/无 key 也保留

### 2. 展示名对齐官网

官方文档表格里的模型版本:

| id | 展示名 |
|---|---|
| `deepseek-flash` | `DeepSeek-V4.1-Flash-1214` |
| `deepseek-v4-pro` | `DeepSeek-V4-Pro-0813` |

- 两个名字写进 `KNOWN_MODELS`
- 同时 `fetchModelIds()` 抓 `/models` 的 `name` + `client_metadata.deepseek-harness.badge.text`
  拼成 `apiNameById`，`buildModels()` 取 `known?.name ?? apiNameById.get(id) ?? prettyName(id)`，
  以后上游新增 id 也会带上官方名字
- 名字同样写入 `deepseek-models.cache.json` 的 `names` 字段

### 3. headless 下 statusUI 空值保护

退出时 `statusUI` 已被置空，`updateBalanceStatus()` 里 `statusUI.setStatus(...)` 会抛
`TypeError: Cannot read properties of null`（`pi -p` 打印模式结束时报错）。
改为 `statusUI?.setStatus(...)`。

## 验证

```
$ pi --list-models deepseek
provider  model                         context  max-out  thinking  images
deepseek  deepseek-flash                1M       384K     yes       yes
deepseek  deepseek-v4-flash             1M       384K     yes       yes
deepseek  deepseek-v4-flash-vision-exp  1M       384K     yes       yes
deepseek  deepseek-v4-pro               1M       384K     yes       no
```

端到端（真实发图）: `pi -p --model deepseek/deepseek-flash @test.png` → 正确答出图片内容。

## 安装方式（三选一）

```bash
# 1) 本地目录
pi remove npm:pi-models-access
pi install C:/Users/Administrator/.pi/packages/pi-models-access-fixed

# 2) 自己 fork 到 GitHub 后
pi remove npm:pi-models-access
pi install git:github.com/<你>/pi-models-access-fixed

# 3) 发布到 npm（需要 npm login，包名唯一）
npm publish
pi remove npm:pi-models-access
pi install npm:pi-models-access-fixed
```

> 注意: 不要同时装 `npm:pi-models-access` 和本包 —— 两者都会
> `pi.registerProvider("deepseek", ...)`，同时存在会互相覆盖。
