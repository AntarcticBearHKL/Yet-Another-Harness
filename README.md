# YAH - Yet Another Harness

YAH 是 `D:\Dev\Harness\yah` 里的 Electron 聊天 harness，保留原来 miniharness 的核心体验。完整文件职责、运行结构和本轮重构记录见 [ARCHITECTURE.md](ARCHITECTURE.md)。

- 无边框、扁平暖色桌面窗口，单一浅色主题（奶油底 + 琥珀/陶土强调），没有深浅切换
- DeepSeek V4.1 Flash 流式对话（通过 OpenCode Go 的 OpenAI 兼容端点）
- tool calling loop（模型 → 工具 → 模型）
- 免费 `websearch`（DuckDuckGo HTML，不需要 API key）
- 所有对话条目同宽，占满窗口宽度，只留很窄的左右边距
- 顶部是 44px 标题栏：包含 YAH 菜单栏（侧栏 / Agent / 工具 / 技能 / MCP / 设置）和窗口按钮；只允许从标题栏拖动窗口，窗口边缘可缩放
- 禁用 Chromium 默认的中键拖拽/自动滚动，中键不会进入滚动模式
- 窗口最小化 / 最大化 / 关闭按钮位于标题栏右侧；面板和弹窗不单独提供窗口按钮
- 普通对话窗口没有聊天顶栏和底部输入框：会话内容占满整个窗口高度；按 Space 打开居中的输入框。项目工作台里，对话只在工单详情窗口中出现，首页不显示对话
- 主窗口是项目工作台：左侧是项目列表，主工作台顶部是 tab 栏「工单 / 任务 / Git / 后台任务 | 项目知识」，当前 tab 的内容占满主区域；工单 tab 是竖向工单列表加底部新需求输入框，已完成工单进入归档区并按发布时间分页加载；任务 tab 是只读任务浏览器。左侧栏可以收起，不再有右侧栏
- Space 输入框：透明毛玻璃高斯模糊遮罩；输入框为空时再按 Space 关闭；点击输入框外关闭，按住拖动则优先拖动窗口；Enter 发送，Shift+Enter 换行，Esc 关闭；关闭时保留草稿，新对话会清空
- 工作区左侧栏可收起；收起后主工作台占满宽度，通过标题栏「侧栏」恢复
- 工作台左侧栏和主工作区共用同一套暖色背景与细分隔线；项目列表是单行条目，选中项有淡强调色背景和左侧竖条
- 扁平化界面：主体用回合竖线、细竖线、文字层级和很淡的圆角暖色底区分；首页新需求输入框、Space 输入框遮罩和全文页使用磨砂玻璃效果
- 双击打开的全文页不再新建窗口，而是像 Space / Tab 一样盖在主界面上的应用内全屏磨砂页：半透明奶油底 + 18px 高斯模糊，直接显示原内容；可以拖拽选中文字，Esc 返回
- 全局使用阿里巴巴普惠体 3.0（Alibaba PuHuiTi 3.0）：界面、对话正文、工具/JSON 查看器统一无衬线；提供 Regular / Medium / SemiBold / Bold / ExtraBold 五个字重
- 对话正文重新排版：回复和提问 13.5px、过程 13px、1.7 行高、居中阅读列、统一段落间距；`一、二、三、` 这类章节标题自动加粗并着色
- 提问、过程、回复是同一缩进层级的三个顶层块；提问显示为带圆点和「提问」标题的可折叠卡片，折叠时一行显示输入预览，展开显示正文；过程里的步骤再深一层缩进
- 聊天内容接近窗口上下边缘时渐隐范围更宽、更明显，不会生硬地被边界切断
- 对话按回合分组：每个回合用左侧一条暖色竖线包住；用户 prompt 始终显示，回答是主内容，思考和工具作为次级过程
- 用户 prompt 直接作为回合开头，不再有左侧 `YOU` / `YAH` 角色列；回合之间 48px 间距
- 思考过程单独显示为 `思考` 条目，和最终 `回复` 分开；回传按 pi 风格处理：同一 provider/api/model 时作为 assistant 消息的 `reasoning_content` 回传，不拼进 `content`，换模型时丢弃
- 每个对话 block（思考 / 过程 / 工具调用 / 工具结果 / 回复）下方显示本次请求的使用时间、输入命中 / 未命中 / 输出 token、命中率和费用；工具 block 同时显示工具耗时与模型耗时。费用按 DeepSeek V4.1 Flash 官方 API 价格计算（USD / 百万 token），高峰时段自动使用高峰价（缓存命中 $0.006、未命中 $0.30、输出 $1.20），其余时段自动使用空闲价（$0.003 / $0.15 / $0.60）；历史轮次缺少请求时间戳时费用带 `≈` 估算标记；数据随消息持久化到 SQLite
- 回答和过程条目的标题行及折叠预览可点击展开/折叠；按住并拖动超过 4px 则改为拖动窗口，松开后不会误触展开/折叠
- 展开一条时其他条目自动折叠；「过程」分组可以单独折叠/展开，默认展开；生成中自动跟随最新条目，非生成时默认展开最后一条回答
- 折叠时在标题行下方保留一行内容预览（取正文首行，超出省略），不展开也能看出大概内容；展开后预览收起
- 折叠条目透明，hover 出现圆角暖色底；展开的条目用整卡圆角暖色底，背景随内容一起展开，约 180ms 背景过渡 + 200ms 高度过渡
- 每个回合的思考、工具调用和过程文字收在一个可折叠的「过程」标签下，默认展开；「过程」和「回复」使用相同的「圆点 + 标签」布局，点颜色不同，左边缘对齐；过程里的标题和正文再缩进 16px 体现层级；过程文字更小更淡，当前展开的过程卡片只用更浅的暖色底
- 展开条目时固定当前滚动位置，不会因为高度变化丢失阅读位置；如果上方有折叠/展开的条目导致高度变化，会实时校正滚动位置，保持被展开条目的标题位置不变
- 折叠状态把标题、工具名、预览、耗时/状态放在同一行，预览超出时省略；点击展开后预览隐藏，正文在标题下方展开
- 展开正文默认最多 10 行，超出部分底部渐隐；双击正文或折叠预览打开应用内磨砂全文页（不新建窗口），流式内容会实时同步；全文页会把 Markdown 渲染成标题、列表、粗体、引用、代码块和表格，代码块带复制按钮；Ctrl + 双击正文查看 raw request body
- 流式输出超过 10 行时，卡片自动跟随最后 10 行，顶部渐隐、最新一行保持清晰；输出结束后回到前 10 行
- 全文磨砂页是唯一可以拖拽选中文字的地方，按住左键拖动不会移动窗口；Esc 返回；主界面和其他面板不响应框选
- 每个 block 的标题行继续显示性能数据：LLM 的思考和回复显示首 token 延迟与生成速度（tok/s），本地工具显示实时运行时间，结束后显示总耗时；更完整的耗时、token 与价格统计显示在标题下方的统计行
- 每个回合左侧竖线末端（回合底部）显示该回合的上下文窗口占用百分比，按 1M 上下文和该回合发送过的最大 prompt + output 计算；左对齐挂在竖线末端
- 每次请求发出后、首个 token 到达前，过程组末尾会先出现一个空的「思考」block 并显示闪烁光标；工具调用结束后下一轮请求也会立即出现同样的等待 block，不会停在工具结果上；如果模型没有思考、直接回复，这个空等待 block 会在回复出现时消失
- Ctrl + 滚轮按对话回合导航：跳到上/下一个回合，空间足够时把目标回合顶到可视区顶部，并让该回合标题短暂高亮闪烁；普通滚轮仍是连续滚动
- Shift + 滚轮：上滚直接回到对话顶部并停止跟随，下滚直接回到最底部并重新锁定跟随；默认锁定在最底部，新生成会持续带动滚动，普通滚轮向上会解除锁定，滚回底部后恢复
- Ctrl + 1 / 2 / 3 是三档折叠预设：`1` 只显示问题（过程组和回复都折叠）；`2` 显示问题 + 完整回复（过程组折叠）；`3` 显示问题 + 完整回复 + 展开的过程组，但过程里的每个 block 仍保持折叠；正在生成的回复在三种模式下都会展开显示，`1`/`2` 生成过程中隐藏过程组，`3` 展开过程组，生成结束后回到该模式的历史显示；再按一次同一个快捷键回到普通模式
- 每个对话单独保存折叠状态（展开的条目、折叠的过程组、当前的 Ctrl+1/2/3 预设），切换对话、开始生成或重启后都按原样恢复；新对话第一次打开时自动记录
- 条目展开/折叠和 Tab 切换界面都有过渡动画；Tab 界面约 0.1s 淡入淡出
- 新对话还没有消息时，标题跟随输入框里的第一句；第一句发出后由 LLM 生成一个短标题
- 子代理对话作为独立对话出现在 Tab 列表里，带「子代理」徽章，只读；`/fork` 出来的对话没有徽章，可以继续编辑
- 项目、项目归属和对话一起持久化到 SQLite；工作区空白区域仍然可以按住左键拖动窗口
- 所有菜单、浮层、工作区和表单共用同一套暖色表面：面板 18px、菜单 14px、卡片 12px、控件 9px 圆角；按钮、输入框、空状态、侧栏宽度和顶部间距统一，列表选中状态统一为暖色底（对话列表用圆点），不再在名字前加竖杠
- 所有弹出框、菜单和工作区使用更透明的暖色磨砂背景，保留原有背景模糊效果；标题栏菜单、Agent 菜单、Skill 联想、设置 / 确认面板和工作区都使用同一套玻璃质感；文字和选中态保持清晰
- 所有弹窗、面板和菜单不再显示顶部标题，只保留内容与操作；MCP 工作区、MCP 配置、usage 面板、问题面板和全文页也都没有标题栏
- 每个对话顶部、第一条消息之前把 `MCP`、`SYSTEM PROMPT`、`SYSTEMINFO`、`SAFETY PROMPT`、`AGENTS.MD` 五个 block 按此顺序放在同一个上下文组里，组后与实际消息留出间隔；上下文组上方不再有单独的 `项目经理` / `WORK NODE` 角色 block，所有对话都只显示这一个可展开的 `CONTEXT 5` 组。`SYSTEM PROMPT`、`SAFETY PROMPT`、`AGENTS.MD` 默认折叠，`SYSTEMINFO` 默认展开；点击标题即可折叠 / 展开，使用和对话「过程」组一致的圆点、hover 暖色底和高度过渡；折叠时只保留标题行，不显示内容，也没有右侧箭头，折叠状态随会话保存。`SYSTEM PROMPT` 显示当前会话所选 Agent 的提示词，没有时回退到会话 system prompt。`SYSTEMINFO` 打开对话时自动调用 `systeminfo` 工具并把返回的纯文本注入 block，显示日期、时间、近似地理位置、操作系统、shell、项目工作目录（含只允许读写工作目录内文件、越界需要手动批准的警告）和系统语言，结果按会话和项目目录缓存。`SAFETY PROMPT` 读取会话的 `safetyPrompt`，目前为空。`AGENTS.md` / `agent.md` 在对话开始时从项目目录读取一次并随会话保存，之后文件变化不影响当前对话；内容会以 `# AGENTS.md` 注入 system prompt。任何内容块为空时只在标题行右侧显示 `EMPTY`，没有正文，也不能展开或折叠；AGENTS.md 为空时同样不会写进上下文
- 右键在任何窗口和弹窗里都不会关闭内容，也不会弹出系统菜单；关闭统一使用 Esc、对应的关闭按钮或窗口右上角按钮
- 改名弹窗的输入框和项目名称输入框使用同一套透明毛玻璃：半透明暖白底 + 10px backdrop blur，面板本身继续使用统一的 glass panel
- `question` 是系统工具：模型可以在执行中暂停并向你提问，一次最多 5 个问题，可分多轮；项目经理发起的提问直接显示在首页报告流上方，每个选项都能单选 / 多选，也可以自己输入答案，提交后继续同一轮工作。工单架构师和任务 Agent 用 `ticket_question`（首页同一张回答卡片，但问题和回答会写入工单 Markdown 报告）。问卷有两种模式，由模型在工具调用里选择：`blocking` 用于只有用户能回答、缺失会改变结果的重要问题，永久等待、不超时；`timed` 用于非关键偏好，按用户无操作时间计时，任何问卷交互都会重置计时，超过模型设置的 15-3600 秒后模型按最佳判断继续。提问在创建时记录所属工单：项目经理的提问绑定当前工单，架构师和任务 Agent 的提问绑定所在工单；已处理的问卷作为「问卷」类型进入对应工单的报告分组，和报告使用同样的标题 / 缩略内容 / 分类 / 阅读状态 / 时间排版，点开可以看到每道题和当时的回答
- 首页报告流上方还会显示待处理的文件访问审批；审批卡显示工具、路径和发起的任务，可以点「允许一次」或「拒绝」，处理后等待中的 Agent 继续运行
- 项目行右键提供「重命名 / 删除」；项目列表最后一行固定为 `+`，点击新建项目
- 顶部 tab 直接切换主工作台视图：「首页」以工单为单位整合报告：先显示占满宽度的竖向工单列表（每行是编号、状态、标题、当前进度、未读数和更新时间），点开工单后按进度 / 报告 / 问卷 / 流程分组显示该工单的全部报告，任务级报告折叠在底部「任务报告」，顶部的工单下拉框可以直接切换；底部是「发起新的需求」输入框；有待回答的 `question` 或文件访问审批时卡片显示在报告流上方，已处理的问卷作为「问卷」类型进入对应工单；发送后自动打开临时工单的「思考」，不显示其他标题、说明、统计或背景卡片；「工单」内嵌工单管理器，只有一个搜索框和工单列表，点击工单直接在页面里打开详情，tab 栏最左边有返回按钮；「任务」是搜索 + 任务列表，点击进入概览 / 全宽只读对话的二级详情；「Git」显示当前项目的 Git 路线图、本地分支、标签和提交记录；「后台任务」显示后台管理页；竖线右侧的「项目知识」显示知识条目列表与编辑页。当前 tab 用底部强调线标出，项目列表始终留在左侧；tab 切换只替换主区域，不重建项目栏。工单和任务页签按需渲染，隐藏页签暂停轮询，对话右侧显示同款山形消息跳转条；首页报告流刷新时保持滚动位置
- Git 路线图：服务端通过 `git log`、`git rev-list --first-parent` 和分支 / 标签列表读取当前项目仓库，返回提交、分支、标签和 Mermaid gitGraph 定义；路线图以当前分支主线为骨架，把合并进来的任务分支按时间展开，前端加载本地 `vendor/mermaid.min.js`（Mermaid 11，MIT）渲染，提交节点显示短哈希，合并节点显示为 Git merge，旁边列出全部本地分支、标签和可点击复制的提交表格。Git 页每 6 秒静默刷新；未合并的分支保留在侧栏，不会强行画进主线。静态资源由 `/vendor/` 提供，不依赖外网
- 工单详情底部固定「删除工单」按钮；删除前二次确认，并级联删除这张工单的架构师 / 任务会话、报告和相关 system node。工单列表不再支持右键删除
- 工单编号使用随机四位数字并补足前导零（例如 `T-0007`、`T-0421`），创建时避开当前已有编号，不会出现重复工单号；不按创建顺序递增，工单列表只按更新时间排序
- 每次提交工单后清空项目经理会话的历史消息；下一张工单的项目经理从干净上下文开始，旧工单内容不会通过项目经理记忆带进新工单
- 后台任务页按任务备注显示名称；备注为空时回退到创建者任务名、命令或任务 ID，不会出现空白任务名
- 工单「思考」和任务 tab 的聊天记录只读；系统提示词、用户输入、最终输出、思考、工具调用和工具结果都收成可折叠的块，默认折叠，点击标题展开
- 新建项目通过项目列表最后的 `+` 完成：填写项目名称并拖入一个或多个文件夹；创建后自动生成项目经理。架构师和任务 Agent 不预先创建，而是每张工单在项目经理提交需求时获得自己的专属架构师会话
- 项目目录保存在 SQLite 的 `projects.directories`；每个项目目录里都会自动创建 `.yah/`，用来放该项目专属的中间文件和缓存：Git worktree、截图、Chrome profile、HTML 预览、patch 临时文件等都在这里，`.yah/.gitignore` 会让它不进入 Git。`.yah/` 属于项目目录本身，Agent 读写它不需要用户批准；`read`、`write`、`edit`、`glob`、`grep`、`patch` 仍然只允许访问当前项目目录（含 `.yah/`）下的文件，越界时工具调用会暂停，从底部弹出和 question 同一套样式的 `FILE ACCESS` 毛玻璃抽屉：点「允许一次」继续，点「拒绝」会明确返回 `User denied access ...`，让模型选择其他做法或向你确认。审核没有超时，只要不回答 run 就一直停在这一步；连续出现的审核会排队，拒绝当前审核后下一个审核仍会显示
- 所有删除都是两步：松开「删除」按钮后先弹出确认框，确认后才真正删除；不会因为鼠标拖到删除项就删除
- 删除项目会一次性删除项目本身以及里面的所有对话记录；删除最后一个项目后保持无项目状态，不会自动创建默认项目，需要重新点 `+` 新建；删除对话、排队消息、MCP 服务器也都遵循同样的两步确认
- 对话面板里按 Space 总是打开输入框（焦点在按钮 / 消息块上时也一样，不会触发折叠或按钮点击）；输入框为空或只有空格、且没有挂 Skill 时，再按 Space 关闭输入框；有文字或已挂 Skill 时 Space 才作为空格
- 所有带确认按钮的弹窗按 Space 等于点击确认按钮：删除确认的 `Delete`、重命名的 `Save`、项目的 `Create / Save`、Goal 的 `Start Goal`、Skill 参数的 `Attach`、工具授权的 `允许一次`、设置的 `Done`、MCP 服务器表单的 `Save`；焦点在输入框 / 文本域 / 下拉框里时 Space 仍然是空格，项目目录拖放区这类自己处理 Space 的控件保持原行为
- 后台服务：LLM 用 `background_start` 在项目里启动持续运行的服务（dev server、watcher、`npm run dev` 等），每次必须附 `note` 简洁说明用途；命令必须保持在前台运行，已经存在的进程用 `background_adopt` 接管。服务注册表保存在 `%APPDATA%\yah\backgrounds.json`，YAH 重启后仍会恢复可见；顶部「后台任务」tab 显示统一的后台管理页，列出每个服务的备注、创建者、PID、端口、命令和运行状态，创建者或管理员（项目经理 / 人）可以停止对应服务；`background_list` / `background_stop` 用于列出和停止。`shell` 只能执行有限命令，命令结束后用 Windows Job Object / 进程组清理所有后代进程，不能用来偷偷启动长期服务；旧的 `background_output` / `background_cancel` / `monitor_*` / shell 的 background 参数已删除。工具面板里是「后台」分类
- 角色：Subagent 分组包含架构师、信息收集、程序员、测试员、文档写作、代码审查；没有调度器，也没有知识管理 Agent。项目经理负责前台对话和提交工单；每张工单有自己的架构师会话；架构师把工单拆成任务，每个任务是一个独立对话并可以选择不同 Agent；项目知识由架构师和相关任务 Agent 通过 knowledge 工具维护
- `/fork` 系统 Skill：在当前工作目录把当前对话分叉成新的可编辑对话，命名 `#n-对话名`，原对话保持不变；在输入框输入 `/fork [名字]` 或从斜杠列表选择
- 工单系统：项目经理的对话绑定一张临时工单（状态「未开始」）。临时工单标题先是灰色的「未命名」；用户发来第一条需求后，系统单独发起一次 LLM 调用生成正式标题，标题变成正常颜色。需求确定后，项目经理调用 `ticket_submit`；这一段对话被固定成正式工单，并生成只在上下文中的专属架构师会话。架构师可以直接创建一个任务完成全部工作，也可以拆成多个任务；每个任务有自己的对话、Agent、工具集、worktree 和分支。任务结束后架构师检查输出，可以修改下一次的 prompt / Agent 并继续同一个任务，验收后合并分支并 `ticket_complete`。工单数据存在 `%APPDATA%\yah\tickets.json`
- 工单管理器：顶部「工单」tab 内嵌工单管理器，只有一个搜索框和工单列表；搜索框在当前项目的所有工单里按编号、标题、描述、状态、优先级和架构师搜索，列表实时刷新。点击任意工单在页面内打开详情，顶部 tab 是概览 / 思考 / 任务 / 报告 / 流转，返回按钮在 tab 栏最左边。概览只显示工单标题、状态、进度、目标和验收标准、最终结果和架构师，目标和结果按单列上下排列，不再显示最近报告；任务 tab 只列出这张工单绑定的任务，点击任务打开「任务」tab 的对应只读对话。报告 tab 显示这张工单的全部报告，并显示报告总数；工单级报告（架构师阶段 / 总结和项目经理回复）在上，任务级报告折叠在下面的「任务报告」分组里。思考页把项目经理和架构师的系统提示词直接放在上下文里，按阶段显示每一轮用户输入、最终回复、思考、工具调用参数和工具结果；用户输入和最终回复也收成可折叠的块，不能手工输入。删除工单使用详情底部的「删除工单」按钮，删除会同时清理它的专属架构师、任务对话、system node 和报告；删除草稿后不会自动新建草稿，下一次在首页发起需求时才创建新的临时工单
- 工单工具：工具面板的「工单」分类包含 `ticket_submit`、`ticket_list`、`ticket_get`、`ticket_report`、`ticket_progress`、`ticket_question`、`ticket_comment`、`ticket_task_create`、`ticket_task_update`、`ticket_task_run`、`ticket_task_complete`、`ticket_complete`；`ticket_dispatch`、`ticket_split`、`ticket_assign_subtask`、`ticket_complete_subtask` 已删除，旧的 Agile、Backlog、mission、test_report、report_write 也不再存在
- 用户看不到架构师和任务 Agent 的对话，所以面向用户的沟通改成「当前进度 + 少量报告」：`ticket_progress` 维护工单的一条滚动状态（headline、2-4 句人话说明、下一步、需要你做什么），会直接显示在首页工单卡和工单详情顶部，不再生成新报告；`ticket_report` 只在真正需要留档时使用（决策、阻塞、验证结论、里程碑），并明确要求用非技术语言、禁止命令/路径/hash/分支/日志/测试输出/代码细节。任务 Agent 不再写用户报告，它的完整结果留在任务 tab，由架构师翻译成用户语言；系统也不再为创建任务、开始任务、任务验收、任务结束、重试、执行出错自动生成报告。`ticket_question` 的问卷作为工单记录保留；用户回答会合并进同一条问卷记录，不再额外生成「用户回答」报告。`ticket_complete` 仍生成唯一一份完成报告。报告阅读器、分类、阅读状态和工单报告页保持原样；旧的流程报告仍保留在历史里，新工单按新规则生成
- 项目知识：项目知识是项目的说明书 / TDD，保存在每个项目第一个目录的 `.yah/knowledge.json`。每条知识有稳定的 key、一句话简介 `summary`、完整内容 `content`、分类 `category`、标签 `tags` 和格式 `format`（Markdown / 纯文本 / JSON）。顶部「项目知识」tab 顶部只有一个大搜索栏，下面是一条一条的知识条目：列表显示一句话简介、分类、标签和更新时间，点击展开完整内容并渲染 Markdown，可直接编辑简介、正文、分类、标签和格式，或删除；搜索覆盖 key、简介、正文、分类和标签。没有手工新建知识的功能，也没有知识 Agent。知识条目由架构师和相关任务 Agent 通过 `knowledge_get` / `knowledge_update` / `knowledge_delete` 维护；旧版纯文本或 JSON 条目在读取 / 保存时自动转成这个结构；发现知识不正确或过时时，应通过工单提交修正，而不是让 Agent 猜测
- 系统 node：项目经理启动后自动创建后台管理 node；文件访问审批会生成审批 node，工单架构师 / 任务 Agent 的提问会生成询问 node。首页把待回答的问卷和待确认的审批放在报告流外面的「待处理」区，用户在这里填写 / 确认；提交或超时后立即消失，只把结果作为问卷记录留在对应工单历史里。新建待处理项或工单完成 / 阻塞 / 有重要新报告时，右下角会弹出通知卡，点击跳到问卷、审批、报告或对应工单；同类通知自动去重，最多显示 4 条。调度器已删除，工单流转由工单服务和工单架构师 / 任务 Agent 的工单工具驱动
- 「任务」tab 是和「工单」一致的二级结构：第一级只有搜索框和任务列表；点击任务进入独立详情页，顶部 tab 是概览 / 对话，返回按钮在 tab 栏最左边。概览显示任务标题、状态、Agent、轮次、分支、Prompt、验收标准、结果和折叠的任务报告；对话 tab 占满整个宽度，显示完整系统提示词、每一轮思考、工具调用参数和结果，没有输入框，不能手工对话。工单详情里的任务卡片点击也会直接打开「任务」tab 的对应详情
- 每个对话顶部只显示一个 MCP 摘要按钮（如 `MCP 5/12`）；点击打开居中的磨砂玻璃配置页，以 grid 按钮墙列出所有服务器，点击按钮切换该对话的开启 / 关闭；开关按会话持久化，关闭的服务器不会出现在该对话的工具列表里（会让 prompt cache 失效）
- 输入框（Space）里：新对话（还没有任何消息）上方只显示 MCP 摘要按钮；已有消息的对话上方只显示排队消息框。生成中仍可继续输入，消息按顺序排队、一行一条，左侧拖动排序，行尾是编辑 / 立即发送 / 删除三个纯图标按钮；当前生成结束后自动按顺序处理队列；这两块都是和输入框同宽的圆角矩形
- 新建对话默认关闭所有 MCP 服务器：MCP 摘要显示 `0/总数`，需要时在对话顶部的 MCP 配置页里手动打开；开关按会话持久化
- Skill 是带 frontmatter 的 Markdown 文件（`name` / `description` / `keywords` / `category`），放在项目 `skills/`（内置）或 `%APPDATA%\yah\skills`（用户）；内置测试 Skill 已删除
- Skill 页新增「系统」分组：`compact` / `goal` / `fork` / `clear` 是内置系统 Skill，不是可编辑的 Markdown，而是固定指令；只读，不能修改，输入 `/` 可以像其他 Skill 一样搜索和调用。`/clear` 会清空当前对话的全部消息和临时状态，回到新对话状态
- 上下文压缩按 OpenCode 的方式工作：每次请求前用「已测量的 prompt + 之后新增内容的估算」判断，达到模型窗口减去 10%（至少 16k）时自动压缩；保留最近约 15k tokens，旧历史写成结构化 checkpoint。手动 `/compact` 或在 Skill 里选 `compact` 不会立刻执行，而是先作为 `/ compact` 标记放进输入框，可以和其他消息一起排队；发送后压缩结果显示为一条 `CONTEXT COMPACTED` 消息（manual、压缩前后 token 数、可展开摘要），原来的全部消息被清空，这条压缩结果成为当前对话的第一条消息，对话本身、标题和工作区节点保持不变。自动压缩仍在过程组里显示 `CONTEXT COMPACTED` block，不打断当前这一轮
- Goal 模式按 OpenChamber 的方式实现：`/goal` 打开目标对话框，`/goal <目标>` 直接开始；目标保存在当前对话，输入框上方显示目标状态条（进度、token、暂停 / 继续 / 清除）。每轮结束后会运行一个独立的 `GOAL CHECK` block，用三个 yes/no 问题判断 `complete` / `continue` / `blocked`；未完成会自动继续，直到完成、被阻塞、token 预算用完或达到自动轮次上限
- 在输入框开头输入 `/` 会在光标位置弹出搜索式 Skill 联想：按名称、描述、关键词匹配当前对话可用的 Skill，上下键移动、回车或点击选择；输入完整的 Skill 名称或 id 后会自动识别并关闭联想，后面可以直接跟空格、参数或正文，不需要回车选择；只有部分匹配时才需要上下键 / 回车选择。选中后输入框本身不变色，只在输入框上方显示一个带颜色的 `/ Skill` 标记，按 Backspace 或点 × 整体删除；带参数的 MCP Skill 会先弹出参数表单
- 附加的 Skill 在发送时解析并注入该次请求的 system prompt（`# Active Skills`），不会写进用户输入；排队消息会一起保存自己的 Skill
- 已连接且当前对话启用的 MCP 服务器会把 prompts 暴露为临时 Skill；切换 MCP 开关后列表实时更新
- Agent 面板从标题栏的 Agent 入口打开，左右分栏：左侧按「管理 / Subagent」分组列出固定配置，右侧显示名称、提示词和工具权限；管理只有项目经理；具体工作角色全部在 Subagent：架构师、信息收集、程序员、测试员、文档写作、代码审查，没有调度器，也没有知识管理 Agent。配置完全只读，不能新增、删除或修改
- Agent 提示词会以 `# Agent Context · 名称` 的形式插入该次请求的 system prompt（在对话上下文之前）；每个角色的提示词第一句都是先阅读整个项目目录、README、AGENTS.md、依赖清单和关键源码，理解开发方式后再开始工作。每个 Subagent 的工具权限按角色区分：架构师有工单任务工具 `ticket_task_create` / `ticket_task_update` / `ticket_task_run` / `ticket_task_complete`、报告工具 `ticket_report` / `ticket_progress` / `ticket_question` / `ticket_complete`、只读代码工具、shell、Git 检查和 `git_merge` 合并工具，以及 `knowledge_get` / `knowledge_update` / `knowledge_delete`，但没有 `write` / `edit`；程序员 / 测试员 / 文档写作 / 代码审查 / 信息收集有代码或只读工具、自己的 worktree 分支、`ticket_get` / `ticket_report` / `ticket_question` 和 `knowledge_get`，没有合并 / 推送工具。工具权限和工具目录一样左右分栏：左列第一行是「允许所有工具」，下面是分类，右列第一行是搜索框，下面是当前分类的工具；可以浏览分类和搜索，但复选框只展示状态、不响应点击，显示保持原样不做灰色禁用；MCP 工具不进入 Agent 工具权限，也不受 Agent 工具勾选限制，仍由对话的 MCP 开关控制，并继续在 tool 面板里查看
- 项目经理的主流程是 `question` / `ticket_submit` / `ticket_list` / `ticket_get` / `ticket_report`：对话由首页底部的「发起新的需求」输入框发起，不显示聊天记录；需求不清楚时先用 `question` 提问，回答卡片显示在首页报告流上方；信息足够后，用 `ticket_submit` 把当前这段对话固定成工单（标题、目标、验收标准、优先级），系统为它创建专属架构师会话并开始工作，后续进展以报告形式出现在首页。项目经理的普通文本回复不会显示；如果这一轮没有调用 `ticket_report` 或 `ticket_submit`，系统会把最终文本自动写成「项目经理回复」报告。项目经理不亲自执行、不拆解实现任务；之后用 `ticket_list` / `ticket_get` 查看任务、报告和结果，把结论整理给用户；项目知识是项目说明书，回答项目问题时先查 `knowledge_get`
- 工单架构师是一个独立 Agent，每个工单只有一个架构师会话，只处理这一张工单。工单详情的「思考」保持一条连续记录：先完整保留项目经理这一轮的思考、工具调用和回复，项目经理本轮结束后再插入架构师提示词并切换为架构师 Agent 和架构师工具 / 知识权限，不新建另一条可见的思考列表，也不混入其他工单。它用 `ticket_task_create` 创建任务对话，给每个任务写清 prompt、验收标准、Agent 和原因；任务结束后检查结果，用 `ticket_task_update` 修改下一次的 prompt / Agent，用 `ticket_task_run` 继续同一个任务，用 `ticket_task_complete` 验收；所有任务验收后用 `git_merge` 合并分支，最后 `ticket_complete`。它不能直接编辑产品代码。用户看不到架构师对话，所以架构师必须用 `ticket_progress` 同步阶段性成果、用 `ticket_question` 提问、用 `ticket_complete` 生成完成报告；最终回复保持简短
- 每个任务是一个独立对话：拥有自己的 Agent、工具集、worktree、分支和历史。任务 Agent 只在自己的任务对话里工作，用 `ticket_get` 读取上下文，用 `ticket_report` 记录进展，用 `ticket_question` 提问；任务结束时的结果也会自动写入工单报告。架构师可以给下一次运行换一个 Agent（例如先用程序员实现，再用测试员测试），同一个任务的历史保留
- 每个管理 group 导入目录时自动检查 Git：目录已有 Git 就复用，没有就执行 `git init` 并建立初始提交；架构师在项目根目录检查和合并，每个任务都在项目目录 `.yah/worktrees/` 下的独立 worktree / branch（`yah/...`）上工作，完成时自动提交自己的变更
- 项目经理的工具权限是 `ticket_submit`、`ticket_list`、`ticket_get`、`ticket_report`、`ticket_comment`、`knowledge_get`、`question`、`systeminfo`；它不读文件、不搜索、不执行命令、不写代码，也不拆实现任务，所有执行和拆解都交给工单架构师和任务 Agent。项目经理对话绑定的临时工单在提交前显示为「未开始」，提交后转正；提交后不会自动新建临时工单，下一次在首页发起需求时才创建新的临时工单
- 项目经理不再配置工程师数量，也不再预先创建架构师 / 工程师团队；没有团队 tab。不同任务的对话始终彼此独立，不会共享上下文，任务内容统一在「任务」tab 查看
- 输入框底部从左到右是：当前 Agent 名字（如 `程序员`，琥珀色、左对齐，可点击展开暖色磨砂下拉菜单）、固定模型标签「DeepSeek V4.1 Flash」、思考强度滑条、极简回车图标发送按钮；输入框默认不显示 placeholder。每个对话必须有一个 Agent，新对话默认使用「程序员」；按对话保存选择，新对话继承同项目上一个对话的 Agent；Agent 可以随时切换，切换只更新当前会话的 Agent，下一轮使用新 Agent 的系统提示词和工具权限，完整历史上下文保留，不会新建对话；排队消息会保存自己的 Agent。模型不可选择，所有 Agent 和所有对话统一使用 DeepSeek V4.1 Flash
- 思考强度滑条是一条极简平面细线 + 小圆点，不显示「思考强度」文字和 low/high/max 挡位文字，鼠标指针保持默认；拖动时圆点自由跟随指针、没有吸附阈限，松开后自动吸附到最近的 `low` / `high` / `max` 挡位；也可以用方向键切换，选择保存在 `settings.json`，发送时作为 `reasoning_effort` 传给 DeepSeek
- 圆环外侧第一个位置是一个只读的 `usage` 圆角面板：显示 OpenCode Go 的 5 小时 / 本周 / 本月额度百分比和重置时间，不参与鼠标交互；数据由后端 `/api/usage` 获取并缓存 60 秒
- tool 和 Skill 面板是无标题的左右分栏：tool 页左侧按分类列出内置工具（搜索 / 文件 / 系统），代理类工具不在 tool 面板显示（仍可用于 Agent），右侧每个工具是一张独立卡片，默认折叠，只显示名称、参数数量和 chevron；点击展开说明和参数，一次最多只展开一个工具。Skill 页使用同样的分类侧栏和折叠卡片：左侧平铺系统、本地分类（内置 / 用户 / 绘画等，由 frontmatter `category` 决定）和 MCP 服务器（显示为 `MCP · 名称`），右侧每个 Skill 是一张和工具相同的卡片，默认折叠，展开后显示说明、固定指令和 MCP 参数；MCP 工具只出现在独立的 MCP 工作区，不混进 tool 面板；MCP 工作区左侧服务器、右侧概览 / 工具 / 资源 / 提示词 / 日志，概览是第一个 tab；没有内容时显示空状态
- Agent、tool、Skill、MCP 四个工作区共用一套字体层级：15px 标题、13.5px 条目名称、13px 正文、12px 紧凑说明、11px 次要信息和 10.5px 分组标签；侧栏、卡片圆角、悬停和选中态使用同一套样式
- 聊天里的 MCP 工具调用显示为「MCP 调用」，不会和内置工具的「工具调用」混在一起；调用参数和返回结果仍然合并在同一个卡片里；工具返回后右侧显示 `ok` / `error` 圆角标签，错误卡片带红色侧边和浅红背景，过程组标题会汇总错误数量
- 所有空状态（无对话、无消息、无工具/Skill/MCP、raw 为空、全文为空）统一在可用区域居中，颜色比正文淡一档
- 工具调用的 JSON 参数和 JSON 输出用带语法着色、可折叠节点的查看器展示
- Ctrl + 双击任意对话卡片可以查看该轮实际发给模型的原始请求 body，完整 JSON 树可逐层折叠
- 所有区域隐藏滚动条，滚轮/触控板仍然可以滚动
- 后端服务用 SQLite（`node:sqlite`，WAL）管理会话；设置和 API key 存 `settings.json`，窗口位置存 `window.json`
- MCP 服务器分两类：OpenCode 配置里的服务器自动继承（只读），以及 YAH 自己的 `%APPDATA%\yah\mcp.json` 自定义服务器；支持 STDIO、Streamable HTTP、legacy SSE。MCP 工作区可以查看、编辑、删除、重连已有服务器，新增服务器直接编辑 `mcp.json`
- OpenCode 中启用的 MCP 启动时自动连接，默认对所有对话开放；每个对话顶部的 MCP 摘要按钮可以单独开关服务器，关闭后请求里不再带该服务器的工具；OpenCode 中禁用的服务器会显示但不会连接；工具名统一为 `mcp__<server>__<tool>`
- MCP 工作区左侧是服务器列表（顶部没有标题和数字），右侧可以查看概览 / 工具 / 资源 / 提示词 / 日志，手动调用工具、读取资源、获取提示词；工具详情不再显示「插入到对话」和「复制调用名」，结果卡片仍可插入输入框；概览是默认打开的第一个 tab；没有服务器时空状态在整个内容区上下居中
- 全局禁用鼠标框选和原生右键菜单；只有输入框保留文本选择

- 性能：`/api/chats` 默认只返回会话摘要（约 11 KB），打开具体对话时才加载该会话消息；原始请求 body 和报告正文改为点击时按需读取。流式 token 在前端按 50 ms 合并渲染，服务端每 500 ms 只写入文本、轮次边界再写完整步骤；高频事件不再写入事件表。静态资源带 ETag / 304，Canvas、Prism 和 Mermaid 按需加载，隐藏的工单 / 任务页签暂停轮询

旧的 Rust/Slint 版已经删除；新开发都在 `D:\Dev\Harness\yah`。

## 运行

```bash
npm install
npm start
```

桌面上有 `YAH - Yet Another Harness.lnk`，直接双击启动（指向 `node_modules\electron\dist\electron.exe`，
工作目录是本项目，图标是 `assets\yah.ico`）。移动项目目录后需要重新创建快捷方式。

### 前后端分离 / 远程访问

桌面端会自动探测并连接本地后端；如果后端没运行，它会用 Electron 自带的 Node 拉起来。
需要内网穿透时，先手动启动后端，再开桌面端：

```bat
set YAH_REMOTE_PASSWORD=your-password
start-server.cmd
```

- `start-server.cmd` 启动本地后端：`127.0.0.1:3789` 给桌面端，`127.0.0.1:3790` 给远程入口。
- 远程入口使用 Basic Auth，用户名默认 `yah`，密码是 `YAH_REMOTE_PASSWORD`；没设置密码时远程入口不启动。
- 另开窗口运行 `start-tunnel.cmd`（需要把 `cloudflared.exe` 放在项目目录），把公网地址转发到 `127.0.0.1:3790`。
- 浏览器打开穿透地址即可使用同一个界面；桌面端的窗口按钮在网页里会隐藏。
- 停止后端：`stop-server.cmd`。
- 便携数据：在 `start-server.cmd` 里取消 `set YAH_DATA_DIR=%~dp0data` 的注释，数据会放在项目目录的 `data/`。

要求 Node.js 22+（Electron 45 自带 Chromium，不需要单独装浏览器）。`start-server.cmd` 使用 Electron 自带的 Node，不需要另外安装 Node。

## 架构

```
server/index.js    本地后端：HTTP API、SSE、静态页面、远程 Basic Auth
server/usage.js    OpenCode Go 额度查询（/api/usage，60 秒缓存）
server/runner.js   agent 主循环、工具执行、消息/事件持久化
server/system-nodes.js 系统 node 服务：后台 node、审批 node、后台状态刷新
server/knowledge.js 项目知识服务：按 key 维护一句话简介、完整内容、分类、标签和格式，兼容旧版纯文本 / JSON
server/git-worktrees.js Git 仓库初始化、任务 worktree 和分支、完成时提交
server/git-graph.js Git 路线图服务：读取主线和合并分支，生成 Mermaid gitGraph 定义
server/tickets.js 工单服务：临时工单、转正、专属架构师、任务对话、报告、自动检查和完成
src/tools/tickets.js 工单提交、任务创建 / 修改 / 继续 / 验收、报告、备注和完成工具
src/tools/knowledge.js 项目知识读取、更新和删除工具
server/skills.js   Skill 发现（skills/ + %APPDATA%\yah\skills）与 MCP prompts 转 Skill
server/agents.js   Agent 配置：固定内置角色列表，只读，不接受新增、删除或修改
src/agent-defaults.js 内置项目经理 / Agent / Subagent 角色的 id、名称、提示词和工具权限
server/context.js  项目 AGENTS.md / agent.md 读取与一次性快照
skills/            内置 Skill Markdown（当前为空，系统 Skill 由 server/skills.js 提供）
server/mcp/config.js   MCP 自定义配置存储（mcp.json）
server/mcp/opencode.js OpenCode 配置发现与 MCP 服务器继承
server/mcp/transport.js STDIO / Streamable HTTP / legacy SSE 传输
server/mcp/client.js   MCP JSON-RPC 客户端、握手、能力缓存
server/mcp/manager.js  MCP 连接生命周期、自动重连、工具/资源/提示词调用
server/mcp/format.js   MCP 结果转纯文本
src/main.js        Electron 壳：窗口、拖动/缩放、全文窗口、拉起/连接后端
src/preload.js     只暴露窗口拖动/缩放和全文窗口能力
src/deepseek.js    OpenCode Go SSE + tool_calls 累积 + agent loop（后端）
src/tools.js       工具注册表：OpenCode + OMO 合并、MCP 路由、渲染标签
src/tools/         hashline、文件/搜索、shell/后台、工单、子模型、web、git 工具模块
src/tools/git.js   结构化 Git 工具（execFile + argv，禁用 shell 拼接；危险操作需 confirm）
src/tool-groups.js 工具目录分组（工单、Git、搜索、文件、系统、知识等）
src/tools/guard.js 项目目录路径守卫：越界时暂停工具并等待人工审批
src/compaction.js  上下文压缩：OpenCode 阈值、checkpoint 模板、最近消息切分
src/goal.js        Goal 模式：目标归一化、审计问题、continue/complete/blocked 判定
src/reasoning.js   DeepSeek 思考强度：low / high / max 归一化
src/mcp-registry.js MCP 工具到 OpenAI function 的映射（后端）
src/store.js       chats.db（SQLite/WAL）+ settings.json 原子写 + 旧版迁移
src/renderer.js    网页客户端：聊天、项目工作区、设置、标题栏菜单、HTTP/SSE
src/markdown.js    报告 Markdown 渲染器：GFM + 表格 / 任务列表 / 脚注 / 定义列表 / Callout / details / 数学 / mermaid / 安全 HTML，含独立报告阅读器
src/mcp-ui.js      MCP 工作区：服务器、工具、资源、提示词、日志、概览
src/tickets.html   工单管理器页面：搜索框 + 工单列表
src/ticket.html    单张工单详情页面：概览、思考、任务、报告、流转
src/tasks.html     任务 tab：任务搜索 + 列表；任务详情概览 / 全宽只读对话
src/tickets.css    工单页面、思考、任务页和只读聊天样式
src/tickets-window.js 工单页面：内嵌详情、tab 栏返回、删除、思考 / 任务列表 / 系统提示词 / 工具调用和报告
src/tasks-window.js 任务页面：任务列表、只读任务对话、系统提示词和运行信息
src/index.html     页面骨架
src/styles.css     主题、布局、浮层、输入区
src/resize.js      无边框窗口的边缘缩放手柄（桌面端）
src/resize.css     缩放手柄布局和光标
src/content.html   旧的独立全文窗口页面（代码保留，双击已改为应用内磨砂页）
src/content.css    旧全文窗口排版和圆体（保留）
src/content.js     旧全文窗口渲染和流式更新（保留）
start-server.cmd   启动本地后端（可带远程入口）
stop-server.cmd    停止本地后端
start-tunnel.cmd   内网穿透示例（cloudflared）
```

桌面端和远程网页加载的是同一份 `src/index.html` + `renderer.js`；界面只负责显示和输入，
agent 循环、工具、SQLite、API key 都在本地后端。`contextIsolation: true`，
`nodeIntegration: false`，页面 CSP 只允许本地脚本/样式和同源 HTTP/SSE。

## 模型

- 默认直连端点：`https://opencode.ai/inference/go/openai/v1/chat/completions`
- 默认模型：`deepseek-v4.1-flash`
- 鉴权：OpenCode Go 的 API key（Bearer）
- 整个软件固定使用 DeepSeek V4.1 Flash（provider `opencode-go`，model `deepseek-v4.1-flash`）；`chat` / `manager` / `lead` / `research` / `programmer` / `tester` / `writer` / `reviewer` 全部路由到这一个模型。服务端会把模型配置强制重写为这一项，并忽略会话级模型覆盖；输入框只显示固定模型标签，设置页不再提供模型路由编辑
- 请求带 `User-Agent: yah/0.3.0`，并为每个会话带稳定的
  `x-opencode-session`，方便网关路由和 prompt cache

## 数据

- `%APPDATA%\yah\chats.db`：所有对话数据（SQLite，WAL）
  - `sessions`：会话 id、标题、system、排序、该会话禁用的 MCP 服务器、折叠状态（`fold_state` JSON）、排队消息（`pending_queue` JSON）、是否已冻结（`frozen`）
  - `messages`：每个会话的消息角色和文字；手动压缩会写入一条 `Compact` 消息，在聊天里显示为独立的 `CONTEXT COMPACTED` 卡片
  - `steps`：工具调用/返回、文本片段、轮次、工具耗时和 LLM 首 token/tok-s 指标
  - `requests`：每条助手消息每轮的原始请求 body（gzip 压缩的 JSON BLOB）
  - `runs`：一次 agent 执行的状态
  - `system_nodes`：后台、审批等非聊天 node
  - `events`：按会话递增的事件日志，用于 SSE 断线重连补发
  - `app_state`：当前会话 id 和标题序号
  - 运行时还会出现 `chats.db-wal` / `chats.db-shm`；备份时不要只复制 `chats.db`
- `%APPDATA%\yah\settings.json`：API key（后端读取，网页端拿不到）
- `%APPDATA%\yah\llm.json`：暴露的模型列表与任务路由（Settings 面板编辑，YAH 进程内直接读取）
- `%APPDATA%\yah\mcp.json`：YAH 自己添加的 MCP 服务器配置（STDIO 命令/参数/环境变量，或远程 URL/Headers）
- `%APPDATA%\yah\agents.json`：旧版 Agent 配置备份；当前 Agent 角色由代码固定，界面只读
- `%APPDATA%\yah\tickets.json`：工单数据（临时工单、正式工单、专属架构师、任务对话、报告、流程、进度和结果）
- `<项目目录>/.yah/knowledge.json`：项目知识（key → `{ summary, content, category, tags, format, updatedAt, updatedBy }`；没有可用项目目录时回退到 `%APPDATA%\yah\knowledge`）
- OpenCode 的 `opencode.json(c)`：MCP 服务器会自动继承，不在 YAH 的 `mcp.json` 里复制
- `%APPDATA%\yah\window.json`：桌面窗口位置和尺寸
- `%APPDATA%\yah\server.pid`：本地后端进程号，`stop-server.cmd` 用它停止服务

第一次启动时，如果新的 `yah` 数据目录不存在，会从旧的 Electron 目录
`%APPDATA%\miniharness-electron` 复制数据库和设置；如果数据库还没有会话，会尝试导入旧的 `chats.json`，成功后把原文件
重命名为 `chats.json.pre-sqlite` 作为备份；也会尝试从旧版 `%APPDATA%\miniharness`
迁移 `chats.json` 和 `settings.json`（`api_key` → `apiKey`，`window.w/h` → `width/height`）。

API key 和旧版一样是明文存在 `settings.json` 里；本地应用，没接 Windows Credential
Manager。这里存的是 OpenCode Go 的 key，不是 DeepSeek 官方 API key。只有本地后端读取它，
桌面端和远程网页都拿不到明文；远程入口只返回 `hasApiKey`。

## 外观

页面是扁平化暖色主题，使用 `assets\fonts` 里的阿里巴巴普惠体 3.0（Alibaba PuHuiTi 3.0，Regular / Medium / SemiBold / Bold / ExtraBold，免费商用）：

- 整个窗口使用纯色奶油底，没有阴影或 backdrop blur；当前展开的条目有一层很淡的圆角暖色底，Space 输入框的透明毛玻璃遮罩除外；
- 每个对话回合用左侧一条暖色竖线包住，回答与过程用字号和缩进分层；
- 输入框、设置、raw 查看器和切换界面都是纯色平面面板；所有全屏弹层和弹出面板统一 18px 圆角；
- 禁用所有原生 hover tooltip，按钮只保留 `aria-label` 供辅助技术使用；
- 可滚动内容和弹层上下边缘使用与主界面一致的渐隐/模糊；
- 窗口使用透明 Electron 窗口 + CSS 18px 圆角，比 Windows 11 DWM 原生圆角更大；最大化时自动改为直角；
- 透明无边框窗口没有系统缩放边框，边缘 5px 的手柄负责缩放，光标会在边缘变成对应方向的缩放箭头；
- 系统不支持透明窗口时只影响圆角，不影响布局和功能。

## 工具集（OpenCode + OMO）

YAH 的本地工具注册表合并了 OpenCode 内置工具和 oh-my-opencode（OMO）的工具；同名工具按 OMO 优先覆盖 OpenCode。

- OpenCode：`read`、`write`、`shell`、`webfetch`、`websearch`、`patch`、`question`、`systeminfo`
- Git（结构化、无 shell，统一放在工具的 Git 菜单）：`git_status`、`git_diff`、`git_log`、`git_show`、`git_blame`、`git_branch`、`git_checkout`、`git_add`、`git_commit`、`git_stash`、`git_fetch`、`git_pull`、`git_push`、`git_merge`、`git_remote`、`git_tag`、`git_restore`、`git_reset`、`git_revert`、`git_cherry_pick`、`worktree_*`
- OMO 优先：`glob`、`grep`、`edit`（LINE#ID hashline）
- OMO 常驻 / 条件工具：`background_start/list/stop/adopt`
- 工单闭环：`ticket_submit`（项目经理把当前对话的临时工单转正）、`ticket_task_create`（架构师创建任务对话）、`ticket_task_update`（修改任务下一次的 prompt / Agent / 验收标准）、`ticket_task_run`（继续同一个任务对话）、`ticket_task_complete`（架构师验收任务）、`ticket_progress`（阶段性成果写进展报告并更新状态）、`ticket_question`（提问并记录问题 / 回答报告；blocking 永久等待，timed 按无操作时间超时后继续）、`ticket_complete`（检查并完成工单，生成完成报告）、`ticket_report`（写入进展报告）、`ticket_comment`（记录阻塞、决策和说明）、`ticket_list` / `ticket_get`（读取工单）
- 项目知识：`knowledge_get`（读全部或单个 key）、`knowledge_update`（按 key 新建或修改一条知识，写一句话简介、完整内容、分类、标签和格式）、`knowledge_delete`（按 key 删除）；架构师和相关任务 Agent 可以读取、更新这些内容，项目知识页只用于搜索、查看、编辑和删除已有条目，不提供手工新建入口
- 兼容别名：`hashline_edit`；`read_file`、`web_search`、`interactive_bash`、`SystemInfo`、`system_info` 只保留为旧调用的隐藏执行别名，不再作为工具暴露
- `read` 输出 `LINE#ID|content`；`edit` 用 LINE#ID 锚点批量修改，也支持 `path` + `oldString` + `newString`
- `background_*` 是按项目绑定的常驻服务管理：必须填写备注，只暴露运行 / 停止状态；`background_adopt` 可接管已经在运行的进程。`shell` 只执行有限命令，命令结束会清理所有后代进程；长期服务必须走 `background_start`。创建者或项目经理可以停止。每张工单只有一个专属架构师，架构师负责任务拆分、prompt / Agent 选择、检查、重试、合并和收尾；每个任务是一个独立对话，`interactive_bash` 已合并为 `shell` 的隐藏别名
- 模型适配库与可选 HTTP 服务：`llm-gateway/` 导入 OpenChamber/OpenCode 使用的 models.dev 全量 provider 目录（326 个平台），用 OpenAI Chat、OpenAI Responses、Anthropic Messages、Gemini、Cohere、Azure OpenAI、Bedrock Converse 等适配器把各平台流式格式统一成 YAH canonical 事件（`start` / `text.delta` / `reasoning.delta` / `tool_call.*` / `usage` / `done`）。YAH 默认在进程内直接使用这个库读取模型配置并调用 provider，不需要单独启动服务；HTTP 服务仅用于外部客户端或手动调试，详见 `llm-gateway/README.md`

## Tool calling

- 每次请求带 `tools: [...OpenCode + OMO 合并工具, ...MCP tools]` 和 `tool_choice: 'auto'`。
- 流式响应里的 `delta.tool_calls` 按 `index` 把 `function.arguments` 拼起来。
- 模型要工具时：把 assistant 的 tool_calls 放回 messages，顺序执行工具，追加
  `role: 'tool'` 结果，再请求模型；最多 **6 轮**。第 6 轮工具执行完后不再报错，
  而是追加一条总结指令、不带工具再请求一次，让模型用当前已有信息直接给出最终回复。
- 工具执行期间，调用参数和返回结果合并到同一个「工具调用」卡片里：展开后先显示「调用参数」，再显示「返回结果」；返回前显示「等待工具返回…」，不会拆成两个气泡。正文继续流式输出。
- 工具调用和结果作为步骤持久化；每次模型请求的原始 body 也存 SQLite，可在卡片上双击查看。

`websearch` 抓 `https://html.duckduckgo.com/html/?q=...`，解析 `result__a` /
`result__snippet`，把 `uddg=` 重定向解成真实 URL，去标签、解 HTML 实体。免费、无 key，
但 DuckDuckGo 可能限流/弹 CAPTCHA；这时返回 `tool error`，模型可以换个说法再搜。

`read` / `read_file` 读取本地 UTF-8 文本文件，返回带 `LINE#ID` 的内容；支持 `offset` / `limit` 分页
（默认 2000 行），自动拒绝目录和二进制文件。相对路径按后端进程工作目录解析，跨项目读取建议用绝对路径。
`write` 写文件并自动创建父目录；`edit` 支持 LINE#ID 锚点和 `oldString`/`newString` 两种模式。

`question` 让模型在任务中途提问：一次调用最多 5 个问题，每个问题可带选项（`multiple: true` 支持多选），前端会自动追加「其他（自己输入）」。支持两种模式：`blocking`（默认）会一直暂停，直到用户回答或关闭；`timed` 需要同时提供 `timeout_seconds`（5-600，默认 60），问题面板右上角显示倒计时环和剩余秒数，用户操作面板内任何控件都会重置倒计时，倒计时结束会自动提交当前已选 / 已填的内容（可能为空），工具返回「计时结束 / 未回答」并让模型按自己的判断继续。答案通过 `POST /api/questions/:id` 回传，倒计时重置通过 `POST /api/questions/:id/heartbeat` 延长服务端兜底计时；关闭面板会返回 `tool error: The user dismissed this question`。

`systeminfo` 快速返回精简的本地系统快照（纯文本）：日期、时间（含 UTC 偏移）、近似地理位置（时区城市）、操作系统、shell、项目工作目录及其读写边界警告（只允许读写工作目录内的文件，越界需要用户手动批准）和系统语言。全部本地读取，不联网；对话顶部的 `SYSTEMINFO` block 会自动调用它并展示结果。

## MCP

MCP 工作区从标题栏的 `MCP` 入口打开。YAH 会自动继承 OpenCode 配置里的 MCP 服务器，
读取顺序是全局 `~/.config/opencode/opencode.json(c)`、`%APPDATA%` / `%LOCALAPPDATA%` 下的
OpenCode 配置、OpenChamber managed 配置，最后是当前 workspace 及各级父目录的
`opencode.json(c)` / `.opencode/opencode.json(c)`；后面的层覆盖前面的同名服务器。

OpenCode 里的服务器是只读继承：YAH 里会显示「OpenCode」来源，不能编辑或删除；改
OpenCode 配置后重新打开 MCP 页面（或调用 `/api/mcp/state`）就会同步。OpenCode 中
`enabled: false` / `disabled: true` 的服务器会显示为「已禁用」，但不会自动连接。

YAH 自己添加的服务器保存在 `%APPDATA%\yah\mcp.json`，可以直接编辑该文件并写入 OpenCode / Claude
风格的 JSON：

```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "D:\\Dev"]
    },
    "remote": {
      "type": "remote",
      "url": "https://example.com/mcp",
      "headers": { "Authorization": "Bearer ..." }
    }
  }
}
```

也支持 `mcp.servers`、`servers`、数组和单个服务器对象。表单和 JSON 两种添加方式可以混用；
编辑服务器时只能改表单（避免 JSON 里漏字段覆盖掉原有配置）。

- 传输：STDIO（`command` + `args` + `cwd` + `env`）、Streamable HTTP（`url` + `headers`）、
  legacy SSE（`type: "sse"` + `url`）。
- 启动时所有启用的服务器自动连接；失败后按 5s / 10s / 20s / 40s / 60s 退避重连。MCP 工作区里的
  「重连」和「刷新」只影响连接与能力缓存，没有关闭 MCP 的开关；OpenCode 禁用的服务器不会连接。
- 每个已连接服务器的 tools 会自动合并进 agent 工具列表，所有对话都能调用，不需要插入。
  工具名是 `mcp__<server>__<tool>`（服务器名和工具名里的非字母数字字符会换成 `_`）。
- 工具结果会转成纯文本回给模型；图片、二进制、resource_link 用占位文字表示。资源、提示词和
  工具结果都可以在 MCP 工作区里点「插入到对话」，插入到 Space 输入框，编辑后再发送。
- 工具、资源、提示词都支持表单/JSON 参数（工具）、手动调用、原始响应 JSON、日志
  （protocol / stderr / stdout / info）和概览（serverInfo、capabilities、instructions、配置）。
- MCP 日志和连接状态通过 `/api/mcp/events` SSE 实时推送；所有接口和聊天接口一样受远程
  Basic Auth 保护。

## 和 Rust 版的差异

- 用 Chromium 渲染，字体/布局与 Slint 版略有差异。
- 背景是纯色奶油底 + 透明窗口的 CSS 圆角，不再是桌面截图快照；没有“快照过期”的问题，
  也不依赖系统 acrylic。
- 没有 `jsonview` / 点气泡看 raw request：界面上只显示对话本身。
- 仍然没有取消在途请求的按钮；一次只允许一个请求。

## 已知限制

- 只在 Windows 上实际验证；Electron 其他平台能启动，但没有 acrylic。
- DuckDuckGo 是抓公开 HTML，没有官方 SLA。
- 工具串行执行，没有并行；MCP 工具调用同样走串行队列。
- 窗口位置/大小会保存；换了显示器后按工作区钳制。
