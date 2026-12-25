---
name: May Monochrome Workbench
colors:
  background: "#1b1b1e"
  on-background: "#eeeef0"
  surface: "#1b1b1e"
  surface-dim: "#161618"
  surface-bright: "#222226"
  surface-container-lowest: "#161618"
  surface-container-low: "#1b1b1e"
  surface-container: "#222226"
  surface-container-high: "#2a2a2f"
  surface-container-highest: "#323238"
  on-surface: "#eeeef0"
  on-surface-variant: "#a6a6af"
  outline: "#3e3e46"
  outline-variant: "#2d2d33"
  primary: "#f2f2f4"
  on-primary: "#141417"
  primary-container: "#2a2a2f"
  on-primary-container: "#eeeef0"
  secondary: "#a6a6af"
  on-secondary: "#141417"
  secondary-container: "#2a2a2f"
  on-secondary-container: "#eeeef0"
  error: "#f87171"
  on-error: "#141417"
  error-container: "#311b1e"
  on-error-container: "#fca5a5"
typography:
  heading:
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif'
    fontSize: 18px
    fontWeight: "600"
    lineHeight: 24px
    letterSpacing: -0.02em
  body:
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif'
    fontSize: 14px
    fontWeight: "400"
    lineHeight: 23px
    letterSpacing: "0"
  ui:
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif'
    fontSize: 13px
    fontWeight: "400"
    lineHeight: 20px
    letterSpacing: "0"
  meta:
    fontFamily: '"JetBrains Mono", "SF Mono", "Cascadia Code", ui-monospace, Consolas, monospace'
    fontSize: 12px
    fontWeight: "400"
    lineHeight: 18px
    letterSpacing: 0.01em
rounded:
  sm: 6px
  DEFAULT: 8px
  md: 8px
  lg: 12px
  full: 9999px
spacing:
  unit: 4px
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 24px
  gutter: 28px
---

# Design System: May Monochrome Workbench

> 本文件是 May 全部浏览器与桌面端 UI（`packages/ui/web/`、`apps/maybecode-desktop/`、`apps/maybeclaw/` 初始化页与管理界面）的唯一视觉与交互设计规范。
> 任何新增或修改前端样式、DOM 结构与组件时，**必须先遵循本文件**；与本文件冲突的现存代码视为待清理技术债，禁止当作范例复制。

---

## 1. Visual Theme & Atmosphere（视觉气质与设计哲学）

May 是一个面向开发者的本地优先、可控执行的 Agent 工作台。它的气质应当像一把精密的工程仪器（接近 Linear / Zed / 现代代码审阅工具的冷静克制），而不是聊天机器人套壳或营销落地页：

- **纯粹黑白灰底盘**：全界面 95% 以上面积由中性无彩度石墨灰（深色）或纯白纸面（浅色）构成，彻底剔除蓝灰冷偏色与靛紫主色。彩色只留给**真实工程语义**（Diff 增删、运行/通过、待审批警告、失败/危险）。
- **低对比度呼吸感**：层级优先通过**留白 → 明度微差 → 1px 极淡细线**依次表达，拒绝满屏高对比度实线画框与厚重阴影。
- **单轴阅读流与工具级克制**：所有界面元素都服务于代码、执行证据和审批决策；日常高频点击即时响应，动画只给轻量反馈，不表演、不堆装饰文案。
- **技术约束对齐**：所有样式均基于原生 CSS 变量与模块样式表实现（零外部 CDN、零内联脚本、兼容严格 CSP），不依赖第三方 CSS 框架运行时。

---

## 2. Color Palette & Roles（色板与语义角色）

所有组件**只能引用语义 CSS 变量**，严禁在业务组件 CSS 或行内样式里硬编码 hex / `rgb()` / 任意色值。

### 2.1 Dark Mode（默认工程暗色 · Elevated Graphite）

| 语义角色     | CSS Token         | 建议值                      | 用途说明                                                                       |
| ------------ | ----------------- | --------------------------- | ------------------------------------------------------------------------------ |
| 沉降侧栏底   | `--sidebar`       | `#161618`                   | 左侧单侧栏、右侧详情抽屉、代码/Diff 标题条（不低于 `#161618`，避免过黑压迫感） |
| 主画布底     | `--bg`            | `#1b1b1e`                   | 对话主区域与页面底色（中深中性石墨灰，禁用纯黑与 `#0x` 级黑洞底）              |
| 抬升表面     | `--card`          | `#222226`                   | 输入框容器、用户指令条、代码块、审批卡、弹窗底面                               |
| 交互表面     | `--surface`       | `#2a2a2f`                   | 侧栏选中项、弹层菜单底、内联代码背景、微胶囊                                   |
| 悬停态       | `--hover`         | `#323238`                   | 按钮/列表项 hover 填充                                                         |
| 极淡分割线   | `--line`          | `rgba(255, 255, 255, 0.08)` | 结构细线、卡片默认描边（视觉安静，不抢戏）                                     |
| 控件边框     | `--line-strong`   | `rgba(255, 255, 255, 0.16)` | 输入框默认/聚焦边、弹窗外框、主分隔线                                          |
| 主文字       | `--ink`           | `#eeeef0`                   | 正文、标题、当前选中项（不用刺眼纯白）                                         |
| 次文字       | `--ink-secondary` | `#a6a6af`                   | 侧栏默认条目、辅助操作文字、工具参数预览                                       |
| 弱化文字     | `--muted`         | `#7c7c86`                   | 分组标签、时间戳、占位符、快捷键提示                                           |
| 高对比主动作 | `--accent`        | `#f2f2f4`                   | 发送按钮、主确认 CTA（黑白反色，无彩色主色）                                   |
| 主动作悬停   | `--accent-hover`  | `#ffffff`                   | 主 CTA hover                                                                   |
| 主动作前景   | `--accent-fg`     | `#141417`                   | 主 CTA 内部文字与图标                                                          |
| 选中轻染     | `--accent-soft`   | `rgba(255, 255, 255, 0.07)` | 激活 Tab、选中态微底色                                                         |

### 2.2 Light Mode（清晰浅色 · Architectural Paper）

| 语义角色     | CSS Token         | 建议值                | 用途说明                   |
| ------------ | ----------------- | --------------------- | -------------------------- |
| 侧栏底       | `--sidebar`       | `#f6f6f7`             | 左侧单侧栏、右侧详情抽屉   |
| 主画布底     | `--bg`            | `#ffffff`             | 对话主画布                 |
| 抬升表面     | `--card`          | `#fafafb`             | 用户指令条、代码块、审批卡 |
| 交互表面     | `--surface`       | `#f1f1f3`             | 选中项、内联代码、微胶囊   |
| 悬停态       | `--hover`         | `#e8e8ec`             | hover 填充                 |
| 极淡分割线   | `--line`          | `rgba(0, 0, 0, 0.08)` | 1px 细线                   |
| 控件边框     | `--line-strong`   | `rgba(0, 0, 0, 0.16)` | 输入框/聚焦/弹窗外框       |
| 主文字       | `--ink`           | `#111113`             | 碳黑正文与标题             |
| 次文字       | `--ink-secondary` | `#52525b`             | 次要信息与默认列表         |
| 弱化文字     | `--muted`         | `#71717a`             | 辅助标签与占位符           |
| 高对比主动作 | `--accent`        | `#111113`             | 主 CTA 碳黑填充            |
| 主动作悬停   | `--accent-hover`  | `#27272a`             | 主 CTA hover               |
| 主动作前景   | `--accent-fg`     | `#ffffff`             | 主 CTA 文字与图标          |
| 选中轻染     | `--accent-soft`   | `rgba(0, 0, 0, 0.05)` | 激活 Tab 与轻高亮          |

### 2.3 工程语义色白名单（仅此三组，禁止扩展）

| 语义                     | Dark（前景 / 轻底 / 细边）                                      | Light（前景 / 轻底 / 细边）       | 唯一合法触发场景                                     |
| ------------------------ | --------------------------------------------------------------- | --------------------------------- | ---------------------------------------------------- |
| 成功 / 新增 (`--ok`)     | `#34d399` / `rgba(52,211,153,0.10)` / `rgba(52,211,153,0.24)`   | `#15803d` / `#ecfdf3` / `#bbf7d0` | 已连接、工具完成、Diff 新增行                        |
| 警告 / 审批 (`--warn`)   | `#f59e0b` / `rgba(245,158,11,0.10)` / `rgba(245,158,11,0.28)`   | `#b45309` / `#fffbeb` / `#fde68a` | 待审批确认、YOLO 警告徽标、重连中、结果未知          |
| 危险 / 删除 (`--danger`) | `#f87171` / `rgba(248,113,113,0.10)` / `rgba(248,113,113,0.26)` | `#dc2626` / `#fef2f2` / `#fecaca` | 执行失败、拒绝、错误诊断、Diff 删除行、删除/终止按钮 |

> **外观模式**：默认遵循系统 `prefers-color-scheme`，侧栏底栏仅保留简洁的「跟随系统 / 浅色 / 深色」切换，移除历史遗留的 Slate/Mono 双配色切换器（全站统一为本套黑白灰体系）。

---

## 3. Typography Rules（排版与字号纪律）

### 3.1 字体栈

- **UI & 正文无衬线（`--font-sans`）**：`"Inter", "Segoe UI Variable Text", -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif`
- **代码 & 元数据等宽（`--font-mono`）**：`"JetBrains Mono", "SF Mono", "Cascadia Code", ui-monospace, Consolas, monospace`
- **禁用规则**：UI 界面中**全面禁止衬线体**（移除现有侧栏 `Georgia, serif` 斜体 `m` 标志）；所有耗时、行号、Token 统计、Diff 计数必须启用 `font-variant-numeric: tabular-nums`。

### 3.2 四档字号红线（最小 12px）

全站只允许以下 **4 档字号**，禁止新增 `10px`、`11px`、`14.5px`、`16px`、`20px` 等零散字号；视觉层级靠 `font-weight`（`400 / 500 / 600`）、文字明度（`--ink` / `--ink-secondary` / `--muted`）和间距拉开：

| 档位      | 字号   | 字重          | 行高                | 适用场景                                                    |
| --------- | ------ | ------------- | ------------------- | ----------------------------------------------------------- |
| **Title** | `18px` | `600`         | `1.35`（`-0.02em`） | 空态主标题、弹窗标题、Markdown `h2`                         |
| **Body**  | `14px` | `400` / `600` | `1.65`              | 对话正文、用户指令、输入框输入文字、Markdown `h3`           |
| **UI**    | `13px` | `400` / `500` | `1.50`              | 侧栏条目、顶栏会话标题、按钮文字、工具折叠行、详情字段值    |
| **Meta**  | `12px` | `400` / `500` | `1.45`              | 分组标题、Git 分支、耗时/状态标签、代码与 Diff 正文（等宽） |

---

## 4. Lines, Surfaces & Shapes（线条、层次与圆角）

### 4.1 线条全局唯一 `1px`

- 所有边框、分割线、焦点环、左侧引导线**严格统一 `1px`**。
- **禁止** `border-left: 2px` / `3px`（取消审批卡 3px 黄条、通知/错误/记录的 2px 彩色竖条）、禁止 `outline: 2px` 或 `box-shadow: 0 0 0 2px` 发光环。
- 键盘 `focus-visible` 统一使用 `outline: 1px solid var(--line-strong); outline-offset: 1px;`（高对比可见但不刺眼）。

### 4.2 阴影纪律（默认 0 阴影）

- **0 阴影**：普通卡片、列表项、侧栏、按钮默认态与 hover 态**一律禁止阴影**；主输入区（`.composer`）允许使用极轻的单层微投影（`--composer-shadow`）与画布拉开触感层次。
- **仅真正浮层允许阴影**：自定义下拉菜单（Popover）、右键菜单、模态弹窗（`<dialog>`）允许使用中性暗影：
  - Dark：`--shadow-float: 0 12px 32px rgba(0, 0, 0, 0.48), 0 0 0 1px var(--line-strong)`
  - Light：`--shadow-float: 0 8px 24px rgba(0, 0, 0, 0.10), 0 0 0 1px var(--line-strong)`

### 4.3 圆角体系（遵循 `内圆角 = 外圆角 - 内边距`）

- `--radius-lg: 12px`：输入框外框、模态弹窗
- `--radius-md: 8px`：用户指令条、代码块、Diff 面板、审批卡、浮层菜单
- `--radius-sm: 6px`：按钮、侧栏列表项、工具折叠行、浮层内选项（在 `6px` 内边距容器中恰好满足 `12 - 6 = 6`）
- `--radius-full: 9999px`：状态圆点、发送/停止圆形按钮、文件附件胶囊

### 4.4 滚动条纪律

- 根节点与桌面壳按模式显式声明 `color-scheme: dark` / `light`，并统一全局细滚动条（`6px` 宽、透明轨道、`--line-strong` 滑块，无上下箭头），避免 Windows 暗色模式下出现刺眼的原生浅色粗滚动条。

---

## 5. Layout Architecture（布局骨架与桌面端一体化）

### 5.1 桌面端单侧栏架构（取消 56px Project Rail）

- **彻底移除** `apps/maybecode-desktop` 最左侧独立的 56px `Project Rail`，回归**统一单侧栏**（默认宽 `248px`，可拖拽范围 `200px–340px`），彻底消除双侧栏和左上角双 Logo 拼装感。
- **侧栏顶部：工作区切换器**
  - Desktop 模式下，侧栏首行是一个全宽、无外框、hover 显底色的紧凑工作区切换按钮：`[项目名] [状态小点]  [⌄]`，右侧紧贴一个安静的搜索图标按钮（点击展开/收起行内搜索，支持 `Ctrl/Cmd+K`）与新建会话图标/文字入口。
  - 点击工作区切换按钮弹出浮层菜单（Popover），集中承载：置顶与最近工作区列表（含运行中/待审批圆点与 `Ctrl/Cmd+1..9` 提示、右键/悬停菜单支持重启/停止/打开目录/置顶）、已附着 `/web` 宿主（含断开附着），以及底部的「打开项目文件夹」「附着 /web 会话」「设置与宿主日志」。
  - 独立 Web 模式下，侧栏顶部显示简洁的产品与工作区名称（无衬线粗体 `13px`，无大块装饰 Logo）。
- **侧栏中部**：
  - 无边框「新建会话」动作行（左侧 `+` 图标，右侧弱化快捷键提示 `Ctrl N`）；
  - 会话列表纯文字单行条目（无边框，hover 填充 `--hover`，选中填充 `--surface` + `--ink` 字重 `500`，删除按钮仅 hover 显隐）；
  - MaybeClaw 的管理分组保持同样的无边框文字行语言。
- **侧栏底部**：单行紧凑底栏（高 `36px`，上方 `1px --line`），左侧显示连接状态圆点与简短状态，右侧放外观模式图标切换（与 Desktop 设置入口图标）。

### 5.2 极简顶栏（`44px`）

- 高度由 `48px` 收敛为 `44px`，**无内容或空态时隐藏底部分割线**，对话态使用极淡 `1px --line`。
- 左侧仅保留：侧栏折叠图标（侧栏折叠时显示）、当前会话标题（`13px`，左对齐）、Git 分支微标签（等宽 `12px`，可点击打开 worktree 管理弹窗）及必要警告徽标（如 `YOLO`）。
- 右侧仅保留最多 2 个轻量 ghost 按钮：**变更（Diff）** 与 **详情抽屉开关**，去掉笨重的带边框文字按钮。

### 5.3 主阅读区：全宽左对齐工程流

- 内容最大宽度 `760px`，水平居中，左右内边距 `28px`（移动端 `16px`）。**所有元素共享同一条左对齐垂直轴线**，取消右对齐聊天泡泡。
- **空态（Empty State）**：
  - 删除点阵径向渐变底纹、营销副标题与浮夸卡片装饰；
  - 桌面端空态（未打开工作区）使用克制的单色品牌徽标 + 清晰排版 + 两条结构化动作行（「打开本地项目文件夹」与「附着终端 /web 会话」，带图标、单行说明与右箭头）；
  - 会话空态直接在居中偏上位置呈现当前工作区名/副标题 + 输入框，开屏即写。
- **用户指令块**：左对齐柔和面块（`--surface` 背景、无硬外框、`width: fit-content`、最大宽不超过内容轴、`10px` 圆角、`10px 15px` 内边距），悬停在右侧轻现复制图标，不把短指令拉成空洞全宽输入框。
- **助手回复与代码**：直接铺在 `--bg` 主画布上；代码块采用 `--card` 底 + `1px --line` + 极简顶条（语言名左对齐，复制按钮右对齐），代码块内部使用低饱和、高辨识度的工程语法高亮配色，外壳维持中性黑白灰。
- **按需阅读与搜索工具栏**：工具调用汇总、展开/收起全部、「只看异常」胶囊开关（禁用原生浏览器 checkbox）、会话内搜索及运行组折叠条默认隐藏，点击顶栏安静的搜索图标或按 `Ctrl/Cmd+F` 展开；待审批跳转、滚离底部后的「回到最新」与分页「加载更早记录」在需要时自动出现。
- **工具调用行**：
  - 折叠态为无框单行（`padding: 5px 8px`，hover 显 `--surface`）：`[14px 图标] [等宽工具名] [单行截断参数预览]  [耗时] [状态] [展开箭头]`；
  - 默认隐藏「查看详情」按钮，悬停该行时在右侧轻现小图标入口，点击打开右侧只读 Inspector；
  - 展开后使用 `1px --line-strong` 左侧引导线缩进，只展示核心内容（Diff 预览、命令输出、精简参数），内部 `runId / toolCallId` 仅放右侧 Inspector，不污染主对话流。
- **实时审批卡**：平铺 `--card` 容器 + `1px --warn-border` 细边（无 3px 左粗条）+ 简明标题 + 待执行命令/参数预览 + 清晰按钮层级（主按钮「允许本次」、描边/轻量「允许同类」、弱化危险按钮「拒绝」）。

### 5.4 输入区（Composer）

- 扁平一体容器（`--card`、`1px --line-strong`、`12px` 圆角、0 阴影）；聚焦时仅将边框微亮，**禁用发光外圈**。
- 删除输入框下方的 `.composer-hint` 提示行，将 `Enter 发送` 轻融在 placeholder 中。
- 底部工具栏：
  - 左侧全部使用**自定义无边框轻量弹出菜单触发器**（模型、Reasoning Effort、权限模式），彻底替换浏览器原生 `<select>`；默认纯文字 + 极小下箭头，仅 hover 显 `--hover` 底色；
  - 右侧放单色上下文用量环（等宽 `12px` 百分比）+ `28px` 高对比圆形发送按钮（运行中切换为停止按钮）。

### 5.5 右侧详情面板 & 弹窗统一

- 右侧详情面板（默认 `380px`，可拖拽 `300px–560px`）采用 `--sidebar` 底与 `1px --line` 左边，头部与顶栏等高（`44px`）并使用图标关闭按钮；属性列表采用紧凑双列 `<dl>` 键值网格，路径与会话 ID 等长字段使用 `12px` 等宽单行省略加 tooltip，底部操作收敛为紧凑行内按钮，且支持双击顶栏标题直接重命名会话。
- 桌面端设置弹窗采用左右分栏布局（左侧「常规 / 工作区与宿主」导航，右侧即时自动保存的步进器、单色 CSS Switch 开关、宿主状态胶囊与日志终端），附着弹窗采用等宽分段切换。
- Diff 审阅弹窗、Desktop 设置/附着弹窗、MaybeClaw 管理弹窗及首次初始化页（[gateway-setup.ts](file:///E:/code/May/apps/maybeclaw/src/gateway-setup.ts)）统一复用同一套黑白灰 token、1px 细线与按钮原语。

---

## 6. Motion & Interaction（克制动效）

- **高频交互无延迟**：侧栏切换、消息折叠、按钮点击不做弹性放大或位移表演；状态过渡仅限 `background-color`、`border-color`、`color`、`opacity`（`100ms–140ms ease`），禁止 `transition: all`。
- **运行中反馈**：采用极轻的单色文字扫光（shimmer）或柔和透明度呼吸，遵守 `prefers-reduced-motion: reduce`。

---

## 7. Anti-Patterns（严禁清单 · 去 AI 味红线）

以下模式在 May 的任何界面中均**明确禁止**：

1. **禁止 AI 靛紫/霓虹蓝主色**（`#4f46e5`、`#6366f1`、`violet-*`）及任何带主色的发光外阴影。
2. **禁止点阵底纹、径向光晕渐变、装饰性毛玻璃**（除真正浮层遮罩外的无意义 `backdrop-filter`）。
3. **禁止浏览器原生 `<select>`** 出现在工作台主界面工具栏。
4. **禁止 `> 1px` 的边框与彩色左竖条**（`border-left: 2px/3px`、`ring-2`、`outline: 2px`）。
5. **禁止卡片与按钮挂 drop-shadow 或 hover 缩放/弹跳动画**。
6. **禁止桌面端双侧栏拼接与重复品牌 Logo**。
7. **禁止在界面中出现营销式副标题、空态提示词胶囊墙、多余的快捷键说明脚标**。
8. **禁止在 UI 文本与按钮中混用 Emoji 或衬线字体**（图标统一使用 Lucide 线性图标，尺寸限定 `14px` / `16px`）。
9. **禁止把内部调试 ID（`runId`、`toolCallId`）直接堆在主对话流中**，调试证据统一收口到右侧 Inspector。

---

## 8. Implementation Checklist（落地与走查清单）

每次改动 UI 交付前，对照以下条目逐项自检（配合 `de-slop` 截图复查）：

- [ ] 桌面宽屏（`1280×800`）与窄屏（`390×844`）浅色/深色均截图核验，无横向溢出。
- [ ] 全页仅使用 `12px / 13px / 14px / 18px` 四档字号。
- [ ] 全页无任何超过 `1px` 的线条、无彩色左竖条、无卡片阴影、无输入框发光圈。
- [ ] 桌面端为单侧栏 + 顶部工作区切换器，无重复 Logo。
- [ ] 主对话流为全宽左对齐工程流，无右对齐气泡、无原生 `<select>`。
- [ ] 现有 Playwright 浏览器测试全部通过（`packages/ui/web` 与 `apps/maybecode-desktop`）。

---

## 9. User Aesthetic Corrections Log（用户审美纠偏记录）

> 用户在后续评审中提出的每一条视觉/交互修改意见，都会追加记录在此，避免重复踩坑。

- **2026-12-02**：确立「冷峻极简黑白灰」原创风格，彻底弃用历史沿用的 `#14161e` + `#6366f1` 冷靛紫配色；桌面端改用单侧栏合并工作区切换器；主对话流改用全宽左对齐工程流，去除右对齐聊天泡泡。
- **2026-12-02**：深色模式禁止使用过黑的近纯黑底色（原 `#0a0a0b` / `#0f0f11` 过暗压抑）；主画布底抬升至中性中深石墨灰 `#1b1b1e`、侧栏 `#161618`、卡片 `#222226`、交互面 `#2a2a2f`，兼顾柔和耐看与清晰分层。
- **2026-12-25**：去掉主画布顶部常驻的工具统计条、裸露搜索条与每轮重复的 `run-toggle` 灰字行（改由顶栏图标/`Ctrl+F` 按需展开，并用自定义胶囊开关替换原生 checkbox）；修复侧栏展开时汉堡按钮常驻灰框、项目名与下拉箭头间距过远、会话列表重复 `<>` 图标及桌面底栏常态「已连接本地服务」噪点；用户消息去硬边框改紧凑柔和面块，输入框增加克制微阴影与柔和对比，代码块启用低饱和高辨识度语法高亮。
- **2026-12-25（第二轮）**：桌面端设置弹窗升级为左右分栏 + 即时自动保存的步进器与单色 Switch（去掉原生 checkbox 与突兀白色保存按钮），附着弹窗改为等宽分段 Tab；桌面端空态升级为克制单色徽标 + 两条结构化动作入口卡；右侧详情栏改为紧凑双列键值表 + 单行省略等宽路径/ID + 行内紧凑动作按钮 + `×` 图标关闭，支持双击顶栏标题重命名会话。
