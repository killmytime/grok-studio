# 给开发者

用户怎么用，看 [用户手册](./user-guide.md)。这里是仓库、运行时和 CI。

## 技术栈

Next.js 16（App Router，standalone）、React 19、SQLite（`better-sqlite3`）、pnpm、Vitest。Node **22+**（`better-sqlite3@13` 在 20 上会直接崩）。

## 数据目录

运行时数据默认 `./data`，**不入库**。

截图和手册用的是 `docs/demo-data/`，和 `./data` 分开：

```bash
pnpm docs:demo    # 只写 docs/demo-data，再在 :3010 截图
```

`scripts/seed-demo.mjs` / `scripts/screenshot-docs.mjs` 会拒绝指向 `./data`。不要改这两个路径去打生产库。

## 本地

```bash
pnpm install
cp .env.example .env.local
pnpm dev          # next dev -H ::
pnpm test
pnpm build
```

国内可先 `pnpm config set registry https://registry.npmmirror.com`。

`pnpm.onlyBuiltDependencies` 已迁到 `pnpm-workspace.yaml` 的 `allowBuilds`（pnpm 10+ 拦 native 脚本）。Docker 构建必须拷这个文件。

## Docker

```bash
docker compose up -d --build
```

- 基础镜像 `node:22-slim`
- 挂载 `./data:/app/data`（继承本机会话和图片）
- 进程监听 `HOSTNAME=0.0.0.0`（OrbStack 才能转 localhost）
- compose 里 `user: "0:0"`，否则 Mac 上的 SQLite/WAL 可能写不进去
- 不要和 `pnpm dev` 同时开同一个 `data/`

`next.config.ts` 里 `serverExternalPackages: ['better-sqlite3']`，standalone 才能带上 native 模块。

## CI

`.github/workflows/ci.yml`：push / PR 到 `main` 会跑测试、`next build`，并推 `ghcr.io/killmytime/grok-studio`。

仓库 Settings → Actions → Workflow permissions 需要 **Read and write**，否则镜像推不上。

## 聊天里的生图

聊天供应商是 Grok 时，`POST /api/chat` 走 `/v1/responses`，带上 `image_generation` 工具，`store` 为 false。流里的图落到 `data/images/`，库里记模型写出的提示词和标量参数，不存 base64。接着聊时，最近几张会按文件再送回去，所以模型能改刚才的图。

中转返回 404、405 或 501 时，这一次退回 `/v1/chat/completions`。Ollama 不走 Responses。

`images.conversation_id` 可空，外键是 `ON DELETE SET NULL`。删会话后画廊把这些图放在「未归类」。旧库启动时会改这张表。`GET /api/images` 在每个进程里扫一次 `data/images/`，把没有记录的文件补登记进来。

## ComfyUI

工作流不写在代码里。`comfy_workflows` 按供应商存多套具名 API JSON，每套带 `image.generate` / `image.edit` 能力。设置里的「当前使用」用名字引用其中一套。保存时拒绝画布格式（顶层有 `nodes` / `links`），只收每个节点带 `class_type` 和 `inputs` 的 API 对象。旧表如果是 `generate` / `edit` 两个槽，启动时把非空内容迁成名为「生图」「改图」的两套。

「从 ComfyUI 导入」读 `/api/userdata?dir=workflows`。那些文件是画布存档，用 `/object_info/<节点>` 的控件顺序转成 API JSON：连线变成 `[节点, 槽]`，种子后面的 `fixed` / `randomize` 丢掉。有空 Latent 的算生图，有 `LoadImage` 或 `TextEncodeQwenImage21` 的算改图。同名的不再导入。

提交前只改提示词、空 Latent 的宽高和张数、种子。高级配置里的步数非空才盖过 JSON。改图还把上传文件名写进 `LoadImage`。图里有 `TextEncodeQwenImage21` 时保持 JSON 里的降噪，界面不放强度条。没有这个节点时按强度条或高级配置里的重绘去写 `KSampler.denoise`，空着是 0.85。改图 JSON 里没有 `LoadImage` 会直接报错。

模型列表仍可从 `/models/diffusion_models` 拉取（旧版回退 `/models/unet`），名字不再决定走哪张图。用户手册是 `docs/user-guide.md`，应用里的「手册」页直接渲染这份文件。测试夹具在 `tests/fixtures/comfy/`。

地址只来自供应商 URL。高级配置里的 Cookie 空着就不带；填了 `Name=value` 才会放进请求的 Cookie 头。提交 `/prompt` 后立刻返回 pending，后台轮询 `/history`，再从 `/view` 把图存进 `data/images/`。

## 可选模块和朗读供应商

有声书的代码在 `app/lib/books/`、`app/api/books/`、`app/audiobook/` 和 `AudiobookView.tsx`。开关是设置项 `audiobook_enabled`，默认开；关掉后页面和 `/api/books` 返回 404，后台任务停下，表和录音不动。只有 `instrumentation.ts` 可以从外面引用它。

朗读供应商能做什么写在 `catalog.ts` 的 `speechTraits`：`reference` 是能按参考录音读，`design` 是能用文字设计音色。功能判断看这个，不看供应商名字。请求格式的差别留在 `providers/tts.ts`。

## 目录

```
app/api/           路由
app/lib/           db、供应商、生图/改图/朗读
app/components/    界面（含 GalleryView）
app/gallery/       画廊页
gateway/           Imagen 占位服务（pnpm gateway）
scripts/           样例数据 & 手册截图
docs/screenshots/  手册用图（已入库）
docs/demo-data/    截图用库（不入库）
data/              你自己的运行时数据（不入库）
```

## 手册截图怎么重拍

需要本机有 Playwright Chromium（`pnpm exec playwright install chromium`）。样例图从 Lorem Picsum 拉到 `/tmp/grok-demo-imgs`（`scripts/seed-demo.mjs` 读这个目录）。然后：

```bash
pnpm docs:demo
```

只动 `docs/demo-data` 和 `docs/screenshots`，不动 `data/`。
