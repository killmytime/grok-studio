# Grok Studio

本地 AI 工作室：聊天、文生图、改图、朗读、画廊。数据只存在你磁盘上的 `data/`，没有账号、没有云同步。

Grok 是基本盘。Ollama、Imagen（Z-Image-Turbo）、ComfyUI、Qwen3TTS、Breeze TTS 在设置里按需添加。前两家和朗读走 OpenAI 兼容接口；ComfyUI 走它自己的 `/prompt`，工作流 JSON 由你贴进设置。

**想先看怎么用：** [用户手册](docs/user-guide.md)  
**改代码 / Docker / CI：** [开发者说明](docs/develop.md)

截图是独立样例数据（风景和静物），不是真实聊天记录。

![工作室](docs/screenshots/studio-chat.png)

![画廊](docs/screenshots/gallery.png)

## 定位与边界

自用优先的本地 AI 工作室。模型和供应商自带：填自己的 Key，或接自己部署的服务。

- **核心**：聊天、生图、改图、画廊
- **可选**：朗读（不绑供应商就不启用）、角色声音（要供应商支持）、有声书（设置里可以关掉）

可选模块可以用核心的代码，核心不引用有声书的代码，`tests/modules.test.ts` 会检查。角色卡目前同时管人设和声音，还没有拆开。

目前没有插件接口，也不打算拆成多个应用。加新功能前先问一句：关掉它，聊天和画廊还能照常用吗？不能的话，先别直接加进来。

## 用户

### 能做什么

- **聊天**：多会话；长对话会压摘要；编辑用户消息会截断后面再生成。绑 Grok 时可以边聊边画，图进当前会话和画廊
- **生图 / 改图**：输入框上的按钮走单独绑的生图 / 改图后端。Grok 和贴了工作流的 ComfyUI 能生也能改；Imagen 只能生图。成品立刻存本地
- **画廊**：`/gallery` 看全部作品，能跳回原来的会话，也能当场生图、改图、删除。删了会话，图还在，归到「未归类」
- **朗读**：Qwen3TTS 或 Breeze TTS，边收边播，缓存到 `data/audio/`
- **角色声音和有声书**：绑 Breeze TTS 时，每个角色用自己的声音，语气由本地模型逐句判断；`/audiobook` 把贴进来的文字、TXT、EPUB 做成多角色有声书；其他应用可以用密钥调用，兼容 OpenAI 朗读接口
- **可选整站密码**：IPv4 / IPv6 / 局域网同一道门

备份：拷整个 `data/`。

### 跑起来

Node 22+。

```bash
pnpm install
cp .env.example .env.local   # 填 Grok 地址和 Key
pnpm dev
```

打开 http://localhost:3000 。画廊：http://localhost:3000/gallery 。

```
GROK_BASE_URL=http://127.0.0.1:3000/v1
GROK_API_KEY=sk-xxx
STUDIO_PASSWORD=          # 可选。设了先登录
DATA_DIR=./data
```

供应商、模型和能力去设置页绑定，不必堆环境变量。

Docker：

```bash
docker compose up -d --build
```

会把本机 `./data` 挂进容器。不要和 `pnpm dev` 同时开同一个库。

更细的操作逐步看 [用户手册](docs/user-guide.md)。

---

## 开发者

栈：Next.js 16 + React 19 + SQLite。Node 22+（`better-sqlite3@13` 不支持 20）。

```bash
pnpm test
pnpm build
```

push 到 `main` 会跑 CI，并把镜像推到 `ghcr.io/killmytime/grok-studio`。仓库 Actions 权限需 **Read and write**。

手册截图用独立目录 `docs/demo-data`（不入库）。重拍：`pnpm docs:demo`。脚本会拒绝写 `./data`。

细节、目录和踩过的坑：[开发者说明](docs/develop.md)。

## 模型许可

本仓库的代码是 Apache-2.0，只负责对接，不附带任何模型权重、模型代码或生成的音频。模型由你自己部署，各自的许可由使用者遵守：

- **Qwen3-TTS**：[Apache-2.0](https://github.com/QwenLM/Qwen3-TTS/blob/main/LICENSE)，许可本身不限制商用
- **Breeze TTS 2**：[BreezeBlue 研究与非商业许可](https://huggingface.co/BreezeBlue/Breeze-TTS-2/blob/main/LICENSE)，只许研究和非商业用途，生成的音频同样受限；商用，或通过 API 对外提供，要先向 BreezeBlue 取得书面授权

朗读可以任选一家。角色声音和有声书的多角色配音目前只有 Breeze TTS 支持。用录音做声音前，请先取得本人同意。

本项目与 BreezeBlue、Qwen 团队没有隶属或背书关系。
