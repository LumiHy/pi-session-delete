# Delete session and clean its files · 删除会话并清理脚本

Plugin id: `io.github.lumihy.session-delete` · PI-Desktop plugin (`>= 0.2.0`) · MIT

Right-click a session in the sidebar to delete that conversation **and** the files that *this* conversation created in its workspace — while keeping everything it delivered.

在侧栏会话上点右键，就能删除这个会话，并顺手清掉**这次会话**在工作区里新建的脚本与临时文件，同时把它交付给你的成果保护好。

![Sidebar context menu / 侧栏右键菜单](docs/menu.png)

![Panel / 清理面板](docs/dialog.jpg)

## Features / 功能

- **Sidebar context menu / 侧栏右键菜单** — two extra items appear in PI's native session menu: *Delete session and clean its files…* and *Lock session (block deletion)* / *Unlock session (locked)*. Labels follow the app language; the *Unlock session (locked)* item is shown in blue.
- **Conversation-scoped plan / 只清这次会话的文件** — candidates come from this session's own tool records (`Write`, `apply_patch Add File`, and path-like tokens inside its tool arguments) that resolve to existing workspace files created at or after the session started. No workspace-wide scan.
- **Delivered files protected / 交付文件保护** — files the reply presented or embedded in a delivered office document, plus git-tracked files, are listed in a separate block at the top and are **unticked by default**. Ticking the header box selects (or clears) all of them in one click, so a ticked delivered file is deleted with the rest.
- **Everything else ticked by default / 其余候选默认勾选** — remaining candidates (scripts, temp files, images …) are grouped by extension with a per-group master checkbox, plus *Select all* / *Select none*.
- **Locate and preview / 定位与预览** — every row carries a **Locate** button (opens the file in the OS file manager) and an image **Preview** button (the host returns a data URL; plan candidates only, ≤ 8 MB).
- **Skip reasons counted / 跳过原因计数** — the footer lists what was left out and why: files kept as delivered, `outsideWorkspace`, `hidden`, `missing`, `notNew`, `duplicate`, `protectedName`, `gitTracked`, plus the 300-candidate cap.
- **Recycle Bin, not unlink / 回收站** — the selected files are moved to the Windows Recycle Bin, so they can be restored. The session itself is removed through PI's own `session.delete`.
- **Locks enforced by the host / 锁定由宿主强制执行** — a locked session is refused inside the plugin entry point, not merely greyed out in the UI: nothing is recycled and the session stays. Locked sessions carry a red padlock next to their name in the sidebar, and the menu's *Unlock session (locked)* item is blue. Locked sessions are also marked with a 🔒 prefix in the picker.

## Install / 安装

### 中文（三种方式，任选一种）

1. **插件市场（推荐）** — PI 客户端左侧导航点 **插件市场** → 搜索 `删除会话并清理脚本` → 点 **安装**。（侧栏没有「插件市场」时，到 *设置 → 外观 → 侧边栏模块* 里把它打开。）
2. **手动安装 `.piplug` 包** — 打开本仓库的 Releases 页面 <https://github.com/LumiHy/pi-session-delete/releases/latest>，在最新版本的 **Assets** 里下载 `io.github.lumihy.session-delete-1.0.4.piplug`（不要下 *Source code* 的 zip）；回到 PI 客户端，左侧导航点 **扩展** → **已安装** 标签 → 点 **安装插件包** → 选中这个 `.piplug` 文件 → 在弹出的权限窗口点 **同意并安装**。
3. **加载本地目录（开发/改代码时用）** — 克隆或解压本仓库后，左侧导航点 **扩展** → **已安装** 标签 → 点 **加载本地插件** → 选择包含 `manifest.json` 的那个目录。

### English

1. **Plugin marketplace (recommended)** — open **Plugin marketplace** from the PI client's left navigation, search for *Delete session and clean its files* (`删除会话并清理脚本`) and click **Install**. If the sidebar doesn't show it, turn it on under *Settings → Appearance → Sidebar modules*.
2. **Install the `.piplug` package manually** — open <https://github.com/LumiHy/pi-session-delete/releases/latest>, download `io.github.lumihy.session-delete-1.0.4.piplug` from the release's **Assets** (not the *Source code* zip), then in the PI client open **Extensions** → **Installed** → **Install package**, pick that file and click **Accept and install**.
3. **Load the folder (development)** — clone this repository, then open **Extensions** → **Installed** → **Load local plugin** and pick the folder that contains `manifest.json`.

The plugin needs no configuration. It declares only local permissions: `ui.panel`, `session.read.all`, `session.delete.all`, `fs.read`, `fs.delete`, `renderer.extension`. Nothing is sent over the network.

## Usage / 用法

1. Right-click a session in the sidebar → **删除会话并清理脚本…** (or run the command from the command palette).
2. Pick the session (the active one is preselected), review the plan, tick or untick files.
3. **仅删除会话** deletes the conversation only; **删除会话并清理选中文件（N）** deletes the conversation and recycles the ticked files.

## Hard protections / 硬性保护

Never offered as candidates, whatever the tick state:

- git-tracked files (when git cannot answer, nothing is listed)
- hidden dot paths, `protectNames` (`package.json`, lock files, `tsconfig.json`, `pyproject.toml`, `AGENTS.md`, `CLAUDE.md` …)
- symlinks, NTFS junctions — a candidate must resolve to a real file inside the workspace, its path may not contain any linked directory, and the verified real path is re-checked right before the file is recycled
- delivered files (unticked by default)

## Config / 配置

Optional `config.json` in the plugin directory:

| Key | Default | Meaning |
|---|---|---|
| `protectNames` | package/lock/tsconfig/AGENTS/CLAUDE … | File names never offered |
| `officeArchives` | `.pptx .docx .xlsx .epub .odt .ods .odp` | Office containers scanned for embedded delivered assets |
| `maxCandidates` | `300` | Upper bound on candidates collected per plan |

## Data & logs / 数据与日志

- Locks: `<PI data dir>/plugin-data/io.github.lumihy.session-delete/locks.json`
- Log: `<PI data dir>/logs/session-delete-clean.log`

## License

MIT © LumiHy
