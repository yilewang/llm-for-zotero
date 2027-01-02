/**
 * Centralized i18n module for LLM-for-Zotero.
 *
 * Design: English is the source of truth. All UI strings stay hardcoded in
 * English throughout the codebase. The `t()` function wraps them — when the
 * user picks Chinese, it looks up a translation map; otherwise it returns the
 * original English string unchanged.
 *
 * Adding a new English string requires NO changes here — it will just show
 * in English until a Chinese translation is added to the map.
 */

// ── Chinese (Simplified) translation map ────────────────────────────────────

const zhCN: Record<string, string> = {
  // Models tab: providers and their models
  "%n models in the picker": "选择器中有 %n 个模型",
  "%n of %m": "%n / %m",
  "%n of %m models in the picker": "选择器中显示 %n / %m 个模型",
  "1 model in the picker": "选择器中有 1 个模型",
  "API key (optional)": "API 密钥（可选）",
  "Add a model ID by hand": "手动添加模型 ID",
  "Advanced options for %s": "%s 的高级选项",
  "Advanced: temperature, output limit, input cap, protocol":
    "高级：温度、输出上限、输入上限、协议",
  Automatic: "自动",
  "Browser extension": "浏览器扩展",
  "Checking the key…": "正在检查密钥…",
  "Codex Direct": "Codex Direct",
  "Connection details": "连接详情",
  Custom: "自定义",
  "Key works.": "密钥有效。",
  "Managed by runtime": "由运行时管理",
  "Model ID": "模型 ID",
  "Model ID, then Enter": "输入模型 ID，然后按回车",
  "Model list loaded.": "模型列表已加载。",
  "No API URL yet": "尚未填写 API 地址",
  "No key yet": "尚未填写密钥",
  "No model list": "没有模型列表",
  "No models yet": "还没有模型",
  "Not signed in": "未登录",
  "Other (API URL)": "其他（API 地址）",
  "Other provider": "其他服务商",
  "Paste an API key": "粘贴 API 密钥",
  "Per-response output limit": "单次回答输出上限",
  "Per-response output limit: Managed by runtime":
    "单次回答输出上限：由运行时管理",
  "Search %n models": "搜索 %n 个模型",
  "Show %s": "显示 %s",
  "Show %s models": "显示 %s 的模型",
  "Sign-in": "登录",
  "The base URL or full endpoint your provider documents.":
    "服务商文档中给出的基础地址或完整端点。",
  "The provider refused this key. Check it and paste it again.":
    "服务商拒绝了此密钥。请检查后重新粘贴。",
  "The provider refused this sign-in. Sign in again.":
    "服务商拒绝了此登录。请重新登录。",
  "This provider did not return a model list. Add a model ID by hand below.":
    "此服务商未返回模型列表。请在下方手动添加模型 ID。",
  "Open Settings": "打开设置",
  Providers: "服务商",
  // Note editor inline writing popup
  // Composer model menu
  "The model decides how hard to think": "由模型决定思考强度",
  Effort: "强度",
  "Uses the model's own default": "使用模型自身的默认值",
  // Codex effort menu
  "Last round:": "上一轮：",
  Speed: "速度",
  Fast: "快速",
  "Faster output, billed as extra usage": "输出更快，按额外用量计费",
  "Not used": "未使用",
  Rewrite: "改写",
  Expand: "扩写",
  Proofread: "校对",
  "Ask in sidebar": "在侧边栏提问",
  "Tell AI what to do with this text…": "告诉 AI 如何处理这段文字…",
  "Writing…": "正在撰写…",
  Replace: "替换",
  "Insert below": "插入到下方",
  "Inline writing needs an API model.": "行内写作需要一个 API 模型。",
  "Open the chat in the side pane first.": "请先在侧边栏打开对话。",
  "The note editor is not open.": "笔记编辑器未打开。",
  "Not in library": "不在文献库中",
  Web: "网页",
  "Web search provider": "网页搜索服务",
  "AnySearch API key (optional)": "AnySearch API 密钥（可选）",
  "Test search (sends a public query)": "测试搜索（发送公开查询）",
  "Select AnySearch before testing.": "请先选择 AnySearch 再测试。",
  "AnySearch results": "AnySearch 结果",
  "AnySearch test search failed.": "AnySearch 测试搜索失败。",
  "AnySearch quota exhausted. No credentials were adopted and no retry was made.":
    "AnySearch 额度已耗尽。未采用任何返回的凭据，也未重试。",
  "AnySearch rate limit reached. Try again later.":
    "AnySearch 请求已被限流，请稍后重试。",
  "AnySearch rejected authentication or access. Check the configured key and permissions.":
    "AnySearch 拒绝了身份验证或访问。请检查配置的密钥和权限。",
  "AnySearch request failed.": "AnySearch 请求失败。",
  "AnySearch request failed or returned an invalid response.":
    "AnySearch 请求失败或返回了无效响应。",
  "AnySearch request timed out.": "AnySearch 请求超时。",
  "AnySearch request was cancelled.": "AnySearch 请求已取消。",
  "AnySearch returned an invalid response.": "AnySearch 返回了无效响应。",
  "AnySearch rejected the request parameters.": "AnySearch 拒绝了请求参数。",
  "AnySearch returned incomplete result fields.":
    "AnySearch 返回的结果字段不完整。",
  "AnySearch returned an invalid business status.":
    "AnySearch 返回了无效业务状态。",
  "AnySearch returned an invalid results list.":
    "AnySearch 返回了无效结果列表。",
  "Leave the key blank for anonymous AnySearch access. Saving these settings does not make a request. Quotas and access are controlled by the service.":
    "密钥留空即可匿名访问 AnySearch。保存设置不会发起请求。额度和访问权限由服务端控制。",
  "AnySearch receives search queries and requested public URLs. Keys stay in local Zotero preferences. Do not send credentials or private library text. No automatic retry or provider fallback is performed.":
    "AnySearch 会接收搜索词和请求的公开网址。密钥保存在本地 Zotero 偏好设置中。请勿发送凭据或私密文献库文本。不会自动重试或回退到其他服务。",
  "General search and bounded page extraction only. No depth, topic, date/domain filters, query-focused extraction, or PDF/Office/media extraction. Usage credits are not reported.":
    "仅支持通用搜索和有数量限制的网页正文提取。不支持深度、主题、日期或域名过滤、按问题聚焦提取以及 PDF、Office 或媒体提取。不报告积分用量。",
  "DeepSeek key": "DeepSeek 密钥",
  "Key from your DeepSeek model profile": "密钥来自你的 DeepSeek 模型配置",
  "Add a DeepSeek model profile with the official API address (api.deepseek.com) to use DeepSeek search. Keys from other hosts do not work.":
    "请添加使用官方 API 地址（api.deepseek.com）的 DeepSeek 模型配置以使用 DeepSeek 搜索。其他地址的密钥无法使用。",
  "$0.75 per 1,000 successful searches or page fetches; failed or empty calls are not billed. Search queries and requested URLs are sent to DeepSeek.":
    "每 1,000 次成功的搜索或网页读取收费 0.75 美元；失败或无结果的调用不收费。搜索词和请求的网址会发送给 DeepSeek。",
  "Uses the key of your first DeepSeek model profile with the official API address; calls are billed to that DeepSeek account. Queries are limited to 128 characters, including site and date filters. No depth, topic, or query-focused page reading.":
    "使用第一个采用官方 API 地址的 DeepSeek 模型配置中的密钥；费用从该 DeepSeek 账户扣除。搜索词最多 128 个字符，包括网站和日期过滤条件。不支持深度、主题或按问题聚焦的网页读取。",
  "Select DeepSeek before testing.": "请先选择 DeepSeek 再测试。",
  "DeepSeek results": "DeepSeek 结果",
  "DeepSeek test search failed.": "DeepSeek 测试搜索失败。",
  "DeepSeek returned an invalid response.": "DeepSeek 返回了无效响应。",
  "DeepSeek returned an invalid results list.": "DeepSeek 返回了无效结果列表。",
  "DeepSeek returned no page content.": "DeepSeek 未返回网页内容。",
  "DeepSeek rejected this page URL.": "DeepSeek 拒绝了该网页地址。",
  "DeepSeek rejected the search request parameters.":
    "DeepSeek 拒绝了搜索请求参数。",
  "DeepSeek rejected the API key. Check the key in your DeepSeek model profile.":
    "DeepSeek 拒绝了该 API 密钥。请检查 DeepSeek 模型配置中的密钥。",
  "DeepSeek balance is insufficient. Top up at platform.deepseek.com.":
    "DeepSeek 余额不足。请在 platform.deepseek.com 充值。",
  "DeepSeek refused the search request.": "DeepSeek 拒绝了搜索请求。",
  "DeepSeek refused to fetch this page under its security policy.":
    "DeepSeek 依据其安全策略拒绝读取该网页。",
  "DeepSeek could not get usable content from this page.":
    "DeepSeek 无法从该网页获取可用内容。",
  "DeepSeek request failed.": "DeepSeek 请求失败。",
  "DeepSeek request failed or returned an invalid response.":
    "DeepSeek 请求失败或返回了无效响应。",
  "DeepSeek request timed out.": "DeepSeek 请求超时。",
  "DeepSeek request was cancelled.": "DeepSeek 请求已取消。",
  "DeepSeek search rate limit reached. Try again later.":
    "DeepSeek 搜索请求已被限流，请稍后重试。",
  "DeepSeek fetch rate limit reached for this site. Try again later.":
    "DeepSeek 对该网站的读取请求已被限流，请稍后重试。",
  "DeepSeek search is temporarily unavailable. Try again later.":
    "DeepSeek 搜索暂时不可用，请稍后重试。",
  "DeepSeek search needs the API key of an official DeepSeek model profile.":
    "DeepSeek 搜索需要官方 DeepSeek 模型配置中的 API 密钥。",
  "Keenable API key (optional)": "Keenable API 密钥（可选）",
  "Select Keenable before testing.": "请先选择 Keenable 再测试。",
  "Keenable results": "Keenable 结果",
  "Keenable test search failed.": "Keenable 测试搜索失败。",
  "Works without a key; a key from keenable.ai only raises the rate limits. Saving these settings does not make a request.":
    "无需密钥即可使用；keenable.ai 的密钥仅用于提高速率限制。保存设置不会发起请求。",
  "Keenable receives search queries and requested public URLs. Keys stay in local Zotero preferences. Do not send credentials or private library text. No automatic retry or provider fallback is performed.":
    "Keenable 会接收搜索词和请求的公开网址。密钥保存在本地 Zotero 偏好设置中。请勿发送凭据或私密文献库文本。不会自动重试或回退到其他服务。",
  "General search and whole-page reading, PDFs included. No depth, topic, date/domain filters, or query-focused page reading. Usage credits are not reported.":
    "支持通用搜索和整页读取（包括 PDF）。不支持深度、主题、日期或域名过滤以及按问题聚焦的网页读取。不报告积分用量。",
  "Keenable returned an invalid response.": "Keenable 返回了无效响应。",
  "Keenable returned an invalid results list.": "Keenable 返回了无效结果列表。",
  "Keenable returned no page content.": "Keenable 未返回网页内容。",
  "Keenable rejected the request parameters.": "Keenable 拒绝了请求参数。",
  "Keenable rejected the API key. Check the key, or leave it blank for keyless access.":
    "Keenable 拒绝了该 API 密钥。请检查密钥，或留空以无密钥访问。",
  "Keenable quota exhausted. No retry was made.":
    "Keenable 额度已耗尽，未重试。",
  "Keenable rate limit reached. Try again later, or add an API key for higher limits.":
    "Keenable 请求已被限流。请稍后重试，或添加 API 密钥以提高限额。",
  "Keenable request failed.": "Keenable 请求失败。",
  "Keenable request failed or returned an invalid response.":
    "Keenable 请求失败或返回了无效响应。",
  "Keenable request timed out.": "Keenable 请求超时。",
  "Keenable request was cancelled.": "Keenable 请求已取消。",
  // ── Built-in action and skill descriptions (display only) ───────────────
  "Scan the active library for bibliographic metadata issues, then fetch canonical metadata and page through review cards for supported fixes.":
    "扫描当前文库中的书目元数据问题，获取权威元数据，并逐页展示可支持的修复供你审核。",
  "Find unfiled Zotero items and page through batch-assignment dialogs to move them into collections. The agent proposes destinations from fresh collection data; the user reviews each page before edits are applied.":
    "查找未分类的 Zotero 条目，分批审核并移入分类。助手根据最新分类信息推荐目标位置，每页修改均由你审核后应用。",
  "Suggest tags for Zotero bibliographic items and page through editable batch tag-review dialogs. A click with no explicit scope starts on the active library with native review.":
    "为 Zotero 文献条目建议标签，并分批展示可编辑的标签供你审核。未指定范围时，点击后从当前文库开始，在 Zotero 内审核。",
  "Find papers related to a specific Zotero item using OpenAlex recommendations, references, or citations. Presents results for review and imports the selected papers.":
    "通过 OpenAlex 推荐、参考文献或引用查找与指定 Zotero 条目相关的论文。展示结果供你审核，并导入选中的论文。",
  "Audit targeted papers for missing bibliographic metadata, fetch canonical metadata from external sources, and open one review card with the proposed field updates.":
    "检查目标论文缺失的书目元数据，从外部来源获取权威元数据，并在审核卡片中展示建议的字段更新。",
  "Analyze your whole library or collection with statistics":
    "对整个文库或指定分类进行统计分析",
  "Compare selected papers or collection papers by theme, methodology, or findings":
    "按主题、研究方法或研究发现比较选中论文或分类中的论文",
  "Extract, crop, or analyze figures, tables, and diagrams from papers":
    "提取、裁剪或分析论文中的图片、表格和示意图",
  "Retrieve missing evidence for specific methods, results, or verification questions in selected papers or collections. Clarification or translation of sufficient supplied text needs no retrieval workflow.":
    "为选中论文或分类中的具体方法、结果或核实问题检索缺失证据。若已提供足够文本，仅作解释或翻译时无需检索。",
  "Create, save, or edit a Zotero note or Markdown note, including requested figures or an existing answer. Use only when the user explicitly requests a note.":
    "创建、保存或编辑 Zotero 笔记或 Markdown 笔记，可包含所需图片或已有回答。仅在你明确要求生成笔记时使用。",
  "Structured scientific review with thematic synthesis and citations":
    "撰写结构化学术综述，综合主题并标注文献引用",
  "Import cited papers into your Zotero library by DOI":
    "通过 DOI 将引用的论文导入 Zotero 文库",
  "Sort papers into folders or tags": "按分类或标签整理论文",
  "Write a zotero_script that changes the library, including copying or moving items to another library":
    "编写修改文库的 zotero_script，包括在文库之间复制或移动条目",
  "Compact the current Codex context.": "压缩当前 Codex 上下文。",
  "Compact the current agent context.": "压缩当前助手上下文。",
  "Set when the context compacts on its own: 120k, 70% or off":
    "设置上下文何时自动压缩：120k、70% 或 off",

  // ── Shortcut actions ────────────────────────────────────────────────────
  Summarize: "摘要",
  "Key Points": "要点",
  Methodology: "方法论",
  Limitations: "局限性",

  // ── Chat panel UI ───────────────────────────────────────────────────────
  "LLM-for-Zotero": "LLM-for-Zotero",
  "Sidebar layout": "侧栏布局",
  Independent: "独立",
  "Stacked (default)": "堆叠（默认）",
  "Show chat in its own sidebar or alongside Zotero’s other item sections. Changes apply immediately.":
    "将对话显示在独立侧栏中，或与 Zotero 的其他条目面板堆叠显示。更改立即生效。",

  "Start a new chat": "开始新对话",
  "Conversation history": "对话历史",
  "Conversation query navigator": "对话问题导航",
  "Query {current} of {total}": "第 {current} 个问题，共 {total} 个",
  "Jump to query {number}: {query}": "跳转到第 {number} 个问题：{query}",
  "Query with attached content": "包含附件内容的问题",
  "Empty query": "空问题",
  "Answer in progress": "回答生成中",
  "Jump to latest message": "回到最新消息",
  "Response in progress. Jump to latest message": "正在输出，点击回到最新消息",
  "Generated image response": "生成的图片回答",
  "Interrupted response": "回答已中断",
  "No answer yet": "尚无回答",
  "Response contains no text": "回答不包含文字",
  "Item note": "条目笔记",
  "Standalone note": "独立笔记",
  "Library chat": "文献库对话",
  "Paper chat": "论文对话",
  "Paper context removed": "已移除论文上下文",
  "Chat mode": "对话模式",
  "New chat": "新对话",
  "Search history": "搜索历史记录",
  Skills: "技能",
  Preferences: "偏好设置",
  "Standalone navigation": "独立窗口导航",
  "Chat actions": "对话操作",
  "Expand sidebar": "展开侧边栏",
  "Collapse sidebar": "折叠侧边栏",
  "Refresh web history": "刷新网页对话历史",
  "Drag to resize. Drag farther left to hide chat history.":
    "拖动以调整宽度。继续向左拖动可隐藏对话历史。",
  "Resize chat sidebar": "调整对话侧边栏大小",
  Orphan: "孤立对话",
  "Switch to paper chat": "切换到论文对话",
  "Switch to library chat": "切换到文献库对话",
  Settings: "设置",
  "Open plugin settings": "打开插件设置",
  Export: "导出",
  "Open in Window": "在窗口中打开",
  Clear: "清除",
  Retry: "重试",
  "Clear all": "全部清除",
  "Context cleared": "上下文已清除",
  "Account balance": "账户余额",
  "API key allowance remaining": "API 密钥剩余额度",
  "Codex account quota": "Codex 账户额度",
  "Claude Code account quota": "Claude Code 账户额度",
  "GLM Coding Plan quota": "GLM 编程套餐额度",
  "Kimi Code quota": "Kimi Code 额度",
  "MiniMax Token Plan quota": "MiniMax Token Plan 额度",
  "OpenCode Go quota": "OpenCode Go 额度",
  "Rolling window": "滚动周期",
  Weekly: "每周",
  Monthly: "每月",
  "Shows the most-used quota window": "显示使用比例最高的额度周期",
  "Quota window": "额度周期",
  Resets: "重置时间",
  "Last checked": "上次查询",
  "Click to refresh": "点击刷新",
  "No context to clear": "没有可清除的上下文",
  "Add Items as Context to LLM-for-Zotero":
    "将条目作为上下文添加到 LLM-for-Zotero",
  "No supported default attachment found": "未找到支持的默认附件",
  Rename: "重命名",
  "Rename chat": "重命名对话",
  Undo: "撤销",
  "Restore deleted conversation": "恢复已删除的对话",
  Copy: "复制",
  "Save as note": "保存为笔记",
  "Delete conversation": "删除对话",
  "Delete this turn": "删除此轮对话",
  "Delete this prompt and response": "删除此提问和回答",
  "Fork this turn": "从此轮分叉",
  "Start a new chat from this turn": "从此轮开始新的对话",
  "Copy chat as md": "复制对话为 Markdown",
  "Save chat as note": "保存对话为笔记",
  "Upload files": "上传文件",
  "Add documents or images": "添加文档或图片",
  "Select references": "选择参考文献",
  "Add past conversation": "添加过往对话",
  "Use an earlier chat as context": "将之前的对话用作上下文",
  "Search past chats": "搜索过往对话",
  "Deleted chat": "已删除的对话",
  "Up to 3 past chats per message": "每条消息最多添加 3 个过往对话",
  Chat: "对话",
  "Add papers from your library": "从你的文献库添加论文",
  "Send current PDF page": "发送当前 PDF 页面",
  "Capture the visible page as an image": "将可见页面截图发送",
  "Send multiple PDF pages": "发送多个 PDF 页面",
  "Select pages from the open PDF": "选择打开 PDF 中的页面",
  "Add side chat": "添加侧边对话",
  "Start a side chat first": "请先开始侧边对话",
  "Attach \u201c{title}\u201d as context": "将\u201c{title}\u201d附加为上下文",
  "Open side panel": "打开侧边面板",
  "Close side panel": "关闭侧边面板",
  "Resize side panel": "调整侧边面板宽度",
  "Side panel": "侧边面板",
  "Side panel tabs": "侧边面板标签页",
  "New tab": "新标签页",
  "Close tab": "关闭标签页",
  "Close the side panel? 1 side chat is not saved, so its messages will be gone.":
    "关闭侧边面板？有 1 个侧边对话未保存，其消息将会消失。",
  "Close the side panel? {count} side chats are not saved, so their messages will be gone.":
    "关闭侧边面板？有 {count} 个侧边对话未保存，其消息将会消失。",
  "Side chat": "侧边对话",
  "Ask a quick side question. Not saved.": "快速提一个旁支问题，不会保存。",
  "Read another past chat, read-only": "以只读方式查看另一个过往对话",
  "Ask on the side, or read a past chat": "在侧边提问，或查看过往对话",
  "Read a past chat": "查看过往对话",
  History: "历史记录",
  "Read-only": "只读",
  "Quote in main chat": "在主对话中引用",
  "Add this paper to main chat": "将此文献添加到主对话",
  "Open as main chat": "作为主对话打开",
  "This chat is read-only. Open it as your main chat to keep going.":
    "此对话为只读。将其作为主对话打开即可继续。",
  Temporary: "临时",
  "Clear side chat": "清空侧边对话",
  "Continue as main chat": "作为主对话继续",
  "The main chat is answering. Try again when it finishes.":
    "主对话正在回答，请在完成后重试。",
  "A WebChat main chat cannot take a side chat.":
    "WebChat 主对话无法接收侧边对话。",
  "The main chat cannot take this side chat now.":
    "主对话目前无法接收此侧边对话。",
  "Could not save the side chat as a main chat.":
    "无法将侧边对话保存为主对话。",
  "Ask a side question in a new side chat": "在新的侧边对话中提问",
  "Side chats are not available here": "此处无法使用侧边对话",
  "Send to main chat": "发送到主对话",
  "Ask in side chat": "在侧边对话中提问",
  "Ask a side question about this paper...": "就这篇文献提一个旁支问题…",
  "Ask a side question about your library...": "就你的文库提一个旁支问题…",
  "this paper": "这篇文献",
  "Context switched to {paper}. New questions use this paper.":
    "上下文已切换到 {paper}。新问题将使用这篇文献。",
  "Context switched to My Library. New questions use your whole library.":
    "上下文已切换到我的文库。新问题将使用整个文库。",
  "Close this side chat? It is not saved, so these messages will be gone.":
    "关闭此侧边对话？它不会被保存，这些消息将会消失。",
  "Keep it open": "保持打开",
  "Send last answer to main chat": "将最后一条回答发送到主对话",
  "Close and discard": "关闭并丢弃",
  "Select collection": "选择文献集",
  "Add a Zotero collection as context": "将 Zotero 文献集添加为上下文",
  "Literature review": "文献综述",
  "Launch a literature review workflow": "启动文献综述工作流",
  "Browse and select a collection to add its papers as context.":
    "浏览并选择一个文献集，将其中的论文添加为上下文。",
  "Edit the prompt and press Send to start your literature review.":
    "编辑提示词并按发送开始你的文献综述。",
  "Please conduct a literature review on the following topic:\n\n[Enter your research topic here]\n\nPlease search my library, identify relevant papers, summarize key findings, and highlight research gaps.":
    "请对以下主题进行文献综述：\n\n[在此输入你的研究主题]\n\n请搜索我的文献库，找出相关论文，总结主要发现，并指出研究空白。",
  "Capturing PDF pages...": "正在捕获 PDF 页面...",
  "Enter page numbers or ranges (e.g. 1-5, 8, 12):":
    "输入页码或范围（例如 1-5, 8, 12）：",
  "Select PDF pages": "选择 PDF 页面",
  "Send current entire PDF": "发送当前整个 PDF",
  "Add the open PDF file to context": "将打开的 PDF 文件添加到上下文",
  "Switch runtime": "切换运行时",
  "Agent actions": "Agent 操作",
  "Base actions": "基础操作",
  "Selected screenshot preview": "已选截图预览",
  "Expand figures": "展开图片",
  "Clear selected screenshots": "清除已选截图",
  "Expand files": "展开文件",
  "Clear uploaded files": "清除已上传文件",
  "Ask about this paper... Type / for actions, @ to add papers":
    "询问关于这篇论文的问题... 输入 / 查看操作，@ 添加论文",
  "Ask anything... Type / for actions, @ to add papers":
    "随便问... 输入 / 查看操作，@ 添加论文",
  "Open a PDF first": "请先打开一个 PDF",
  "Include selected reader text": "包含选中的阅读器文本",
  "Select text in the reader first": "请先在阅读器中选择文本",
  "Select figure screenshot": "选择图片截图",
  "Context actions": "上下文操作",
  Reasoning: "推理",
  "Coming later": "即将推出",
  "Context window:": "上下文窗口：",
  "Cache hit": "缓存命中",
  "Context window usage unavailable": "上下文窗口使用量不可用",
  "Estimated active context window usage": "预计活动上下文窗口使用量",
  "Active context window usage": "活动上下文窗口使用量",
  "Usage unavailable": "使用量不可用",
  "Send a message to measure usage": "发送消息后显示使用量",
  used: "已使用",
  left: "剩余",
  "tokens used": "个 token 已使用",
  Send: "发送",
  Cancel: "取消",
  "Could not resume the Codex thread. The original thread was kept. Send again to retry. If this keeps happening, start a new chat.":
    "Codex 暂时无法恢复会话，原线程已保留。再次发送即可重试。若仍无法恢复，请新建对话。",
  Save: "保存",
  "Add Shortcut": "添加快捷操作",
  "Edit Shortcut": "编辑快捷操作",
  "Reset Shortcuts": "重置快捷操作",
  "Show shortcuts": "显示快捷操作",
  "Hide shortcuts": "隐藏快捷操作",
  "Compare papers": "比较论文",
  "Add shortcut": "添加快捷操作",
  "Remove {label}": "移除{label}",
  "Removed “{label}”": "已移除“{label}”",
  "Drag to move, click to edit": "拖动可移动，点击可编辑",
  Label: "标签",
  Prompt: "提示词",
  "Reset all shortcuts to their default labels, prompts, order, and visibility?":
    "将所有快捷操作的标签、提示词、顺序和可见性恢复为默认设置？",
  "No active paper context. Type / to add papers.":
    "没有活跃的论文上下文。输入 / 添加论文。",
  Ready: "就绪",
  "Select an item or open a PDF": "选择一个条目或打开 PDF",

  // ── Status messages ─────────────────────────────────────────────────────
  "No assistant text selected": "没有选中助手文本",
  "Copied response": "已复制回复",
  Highlight: "标记重点",
  "Remove highlight": "取消标记",
  "Highlight removed": "已取消标记",
  "Highlight saved": "已标记重点",
  "Unable to save highlight": "未能保存标记",
  "Created a new note": "已创建新笔记",
  "Created a new note with warnings": "已创建新笔记，但有警告",
  "Failed to create note": "创建笔记失败",
  "No deletable turn found": "没有可删除的对话轮次",
  "No forkable turn found": "没有可分叉的对话轮次",
  "Fork is not supported for this conversation type yet":
    "此对话类型暂不支持分叉",
  "Fork is not supported for Claude Code conversations":
    "Claude Code 对话不支持分叉",
  "Codex fork is only supported for the latest response":
    "Codex 仅支持从最新回复分叉",
  "Cannot fork this Codex conversation because it has no native thread":
    "无法分叉此 Codex 对话，因为它没有原生线程",
  "Wait for the current response to finish before forking":
    "请等待当前回复完成后再分叉",
  "No active library for conversation fork": "没有可用于分叉的活跃文献库",
  "Failed to fork conversation": "分叉对话失败",
  "Conversation forked": "对话已 fork",
  "Forked from conversation": "从对话分叉",
  "Open original conversation": "打开原始对话",
  "No chat history detected.": "未检测到对话历史。",
  "Copied chat as md": "已复制对话为 Markdown",
  "Already saved as a note": "已保存为笔记",
  "Saved chat history to new note": "已将对话历史保存为新笔记",
  "Saved chat history to new note with warnings":
    "已将对话历史保存为新笔记，但有警告",
  "Failed to save chat history": "保存对话历史失败",
  "Could not open plugin settings": "无法打开插件设置",
  "Could not find this paper": "无法找到此论文",
  "Could not focus this paper": "无法聚焦到此论文",
  "Could not load this conversation": "无法加载此对话",
  "Original conversation not found": "未找到原始对话",
  "This chat's source item was deleted": "此对话的来源条目已被删除",
  "Failed to fully delete turn. Check logs.":
    "未能完全删除对话轮次，请查看日志。",
  "Failed to queue deletion. Check logs.": "无法排入删除队列，请查看日志。",
  "Chat storage is unavailable; check the log": "聊天存储不可用，请查看日志。",
  "Failed to restore. Check logs.": "恢复失败，请查看日志。",
  "Turn deleted": "已删除对话轮次",
  "Turn restored": "已恢复对话轮次",
  "Cannot delete while generating": "生成中无法删除",
  "Delete target changed": "删除目标已更改",
  "Turn deleted. Undo available.": "已删除对话轮次。可撤销。",
  "Conversation restored": "对话已恢复",
  "Chat title cannot be empty": "对话标题不能为空",
  "History is unavailable while generating": "生成中无法查看历史",
  "Conversation renamed": "对话已重命名",
  "Failed to rename conversation": "重命名对话失败",
  "No active library for deletion": "没有可用的文献库用于删除",
  "Cannot resolve active paper session": "无法解析当前论文会话",
  "Cannot delete active conversation right now": "当前无法删除活跃的对话",
  "Conversation deleted. Undo available.": "对话已删除。可撤销。",
  "Wait for the current response to finish before starting a new chat":
    "请等待当前回复完成后再开始新对话",
  "No active library for global conversation": "没有可用的文献库用于全局对话",
  "Failed to create conversation": "创建对话失败",
  "Reused existing new conversation": "已复用现有新对话",
  "Started new conversation": "已开始新对话",
  "Open a paper to start a paper chat": "打开一篇论文以开始论文对话",
  "No active paper for paper chat": "没有活跃的论文用于论文对话",
  "Open a supported Zotero document to start a paper chat":
    "打开一个受支持的 Zotero 文档以开始论文对话",
  "Failed to create paper chat": "创建论文对话失败",
  "Reused existing new chat": "已复用现有新对话",
  "Started new paper chat": "已开始新的论文对话",
  "Wait for the current response to finish before switching modes":
    "请等待当前回复完成后再切换模式",
  "Conversation loaded": "对话已加载",
  "Paper already selected": "论文已选中",
  "Selected note is empty": "所选笔记为空",
  "Note already selected": "笔记已选中",
  "Note context added as text.": "笔记内容已作为文本添加。",
  "File already selected": "文件已选中",
  "Figures cleared": "图片已清除",
  "Files cleared": "文件已清除",
  "File pinned for next sends": "文件已固定于后续发送",
  "File unpinned": "文件已取消固定",
  "Selected text removed": "已移除选中文本",
  Cancelled: "已取消",
  "Select a region...": "选择一个区域...",
  "Selection cancelled": "选择已取消",
  "Screenshot failed": "截图失败",
  "Capturing PDF page...": "正在截取 PDF 页面...",
  "Loading PDF...": "正在加载 PDF...",
  "No PDF page found — open a PDF in the reader first":
    "未找到 PDF 页面 — 请先在阅读器中打开 PDF",
  "PDF page capture failed": "PDF 页面截取失败",
  "Could not locate the PDF file": "无法找到 PDF 文件",
  "Multiple PDFs found — select a specific PDF attachment":
    "找到多个 PDF — 请选择特定的 PDF 附件",
  "No PDF found — open a PDF or select an item with a PDF attachment":
    "未找到 PDF — 请打开 PDF 或选择带有 PDF 附件的条目",
  "PDF added to context": "PDF 已添加到上下文",
  "Failed to load PDF": "加载 PDF 失败",
  "Appended to existing note": "已追加到现有笔记",
  "Reference picker ready. Browse collections or type to search papers.":
    "参考文献选择器已就绪。浏览分类或输入搜索论文。",
  "Tip: Enable Agent mode in Preferences for a better library chat experience.":
    "提示：在偏好设置中启用 Agent 模式以获得更好的文献库对话体验。",
  "Paper mode only accepts text from this paper":
    "论文模式仅接受来自此论文的文本",
  "Edit target changed. Please edit latest prompt again.":
    "编辑目标已更改。请重新编辑最新的提示。",
  "Deleted one turn": "已删除一轮对话",
  "Select model": "选择模型",
  "Reasoning level": "推理级别",
  "Expand files panel": "展开文件面板",
  "Collapse files panel": "收起文件面板",
  "Expand figures panel": "展开图片面板",
  "Collapse figures panel": "收起图片面板",
  "Editing focus syncs to the live note selection":
    "编辑焦点同步至实时笔记选择",
  "Text context pinned for next sends": "文本上下文已固定于后续发送",
  "Text context unpinned": "文本上下文已取消固定",
  "Screenshot pinned for next sends": "截图已固定于后续发送",
  "Screenshot unpinned": "截图已取消固定",
  "Paper set to always send full text.": "论文已设为始终发送全文。",
  "Paper set to retrieval mode.": "论文已设为检索模式。",
  "Paper context added. Full text will be sent on the next turn.":
    "论文上下文已添加。全文将在下一轮发送。",
  "Source: MinerU (enhanced markdown)": "来源: MinerU（增强 Markdown）",
  "(MinerU)": "（MinerU）",
  "Failed to fully delete conversation. Check logs.":
    "未能完全删除对话，请查看日志。",
  "Failed to delete conversation. Codex thread was not archived.":
    "未能删除对话。Codex 线程尚未归档。",
  "Failed to delete conversation because its saved identity is inconsistent. Check logs.":
    "由于保存的对话身份不一致，未能删除对话。请查看日志。",

  // ── Constants / count labels ────────────────────────────────────────────
  "Add Text": "添加文本",
  Screenshots: "截图",
  Figure: "图片",
  Figures: "图片",
  Files: "文件",
  Papers: "论文",
  Primary: "主要",
  Secondary: "次要",
  Tertiary: "第三",
  Quaternary: "第四",

  // ── MinerU manager ──────────────────────────────────────────────────────
  "My Library": "我的文献库",
  "Unfiled Items": "未分类条目",
  "Group Libraries": "群组文献库",
  Title: "标题",
  Author: "作者",
  Year: "年份",
  Added: "添加日期",
  Pause: "暂停",
  "Start All": "全部开始",
  "Start Filtered": "开始筛选项",
  "Repair Cache": "修复缓存",
  "Repairing...": "正在修复...",
  "Repairing MinerU cache...": "正在修复 MinerU 缓存...",
  "Delete All Cache": "删除所有缓存",
  "Delete Filtered Cache": "删除筛选缓存",
  "Process This Item": "处理此条目",
  "Show in File Manager": "在文件管理器中显示",
  "Delete confirmation": "删除确认",
  "Delete MinerU Cache": "删除 MinerU 缓存",
  "Start Selected": "开始所选",
  "Delete Cache": "删除缓存",
  "Delete MinerU cache for": "删除 MinerU 缓存，共",
  "selected item(s)?": "个所选条目？",
  "selected item(s) are skipped by MinerU parsing filters. Parse anyway?":
    "个所选条目被 MinerU 解析过滤器跳过。仍要解析吗？",
  "item(s) in this filter?": "个筛选出的条目？",
  "Delete all MinerU cached files in “%s”? This cannot be undone.":
    "删除“%s”中的所有 MinerU 缓存文件？此操作无法撤销。",
  "Other members will lose the shared results too.":
    "其他成员也将失去共享的解析结果。",
  Skipped: "已跳过",
  "Manage Files": "管理文件",
  "Folder View": "文件夹视图",
  Folder: "文件夹",
  Folders: "文件夹",
  "Tag View": "标签视图",
  "Item View": "条目视图",
  Items: "条目",
  Status: "状态",
  Tags: "标签",
  "All Tagged": "有标签",
  Untagged: "无标签",
  "Filter Folders": "筛选文件夹",
  "Open tabs": "已打开的标签页",
  "Add all": "全部添加",
  "All added": "已全部添加",
  "Add every open paper as context": "将所有已打开的文献添加为上下文",
  "Filter Tags": "筛选标签",
  "Search Items": "搜索条目",
  "Clear item search": "清除条目搜索",
  "Item search": "条目搜索",
  "Expand panel": "展开面板",
  "Collapse panel": "收起面板",
  "Resize panel": "调整面板大小",
  "Remove reference context": "移除引用上下文",
  "Reference context removed.": "已移除引用上下文。",
  "Add tag as context": "将标签作为上下文添加",
  "Remove tag context": "移除标签上下文",
  "Tag context added.": "已添加标签上下文。",
  "Tag context removed.": "已移除标签上下文。",
  "Tag filter options": "标签筛选选项",
  "Use OR rule": "使用 OR 规则",
  OR: "或",
  "Show automatic tags": "显示自动标签",
  selected: "已选择",
  clear: "清除",
  "papers match": "篇论文匹配",
  "No matching tags.": "没有匹配的标签。",
  "No tags found. Add tags to your items in Zotero.":
    "未找到标签。请在 Zotero 中为条目添加标签。",
  "items failed": "个条目失败",
  Failed: "失败",
  "Auto-parse newly added items": "自动解析新加入文献",
  Processing: "解析中",

  // ── Preferences page ───────────────────────────────────────────────────
  General: "通用",
  Agent: "Agent",
  "PDF Parsing": "PDF 解析",
  // Memory card (memoryPanel.ts) and the chat note (memoryChangeNote.ts)
  Memory: "记忆",
  "Read by the agent at the start of every chat": "每次对话开始时由 Agent 读取",
  "When off, the agent no longer reads or updates User and Library wiki. AGENTS.md is always followed.":
    "关闭后，Agent 不再读取或更新“用户”和“文献库 Wiki”。AGENTS.md 始终生效。",
  Library: "文献库",
  "Library wiki": "文献库 Wiki",
  "Nothing here yet. Click Edit to describe yourself, or tell the agent about you in a chat.":
    "这里还没有内容。点击“编辑”介绍你自己，或在对话中告诉 Agent。",
  "Nothing here yet. Click Edit to say how you want the agent to work: language, citation style, length.":
    "这里还没有内容。点击“编辑”说明你希望 Agent 如何工作：语言、引用格式、篇幅。",
  "Last edited by the agent": "最近由 Agent 编辑",
  "Last edited by you": "最近由你编辑",
  Restored: "已恢复",
  Map: "关系图",
  "No changes yet.": "还没有更改。",
  "View changes": "查看更改",
  "Hide changes": "隐藏更改",
  "Restore the text before this": "恢复到此更改之前",
  items: "条目",
  collections: "分类",
  "research areas": "研究方向",
  "not in a collection": "未归入分类",
  "Research areas": "研究方向",
  "How it's organised": "组织方式",
  rules: "条规则",
  "RESEARCH AREAS": "研究方向",
  COLLECTIONS: "分类",
  "Research areas linked to the collections they live in":
    "研究方向与其所在分类的对应关系",
  "Updated by the agent": "由 Agent 更新",
  today: "今天",
  yesterday: "昨天",
  "days ago": "天前",
  "1 week ago": "1 周前",
  "weeks ago": "周前",
  "Refreshing…": "正在刷新…",
  "Rebuild the briefing from your library, using the model loaded in the chat panel":
    "使用聊天面板中加载的模型，根据文献库重新生成简介",
  "No briefing yet. Click Refresh to have the agent draft one from your collections, tags and titles.":
    "还没有简介。点击“刷新”，让 Agent 根据你的分类、标签和标题起草一份。",
  "of the library": "占文献库",
  "added this month": "本月新增",
  last: "最近",
  "Nothing new since": "此后无新增：",
  "No items yet": "尚无条目",
  Cards: "卡片",
  Holds: "包含",
  "in no area": "未归入研究方向",
  "Memory updated": "记忆已更新",
  Undone: "已撤销",
  "Changed again since; restore it from Settings › General › Memory › History.":
    "此后又有更改；请在 设置 › 通用 › 记忆 › 历史记录 中恢复。",
  // General tab cards
  Display: "显示",
  "Language, where the chat sits, and how text looks":
    "语言、聊天所在位置以及文字外观",
  "Selection popup and notes": "选区弹出菜单与笔记",
  "What you see when you select text in a PDF, and what a saved note keeps":
    "在 PDF 中选中文本时显示的内容，以及保存的笔记包含哪些内容",
  "When you select text in a PDF": "在 PDF 中选中文本时",
  "Show “Add Text”": "显示“添加文本”",
  "Adds the Add Text option to Zotero’s selection popup.":
    "在 Zotero 的选区弹出菜单中加入“添加文本”选项。",
  "Show “Inline Ask”": "显示“划词提问”",
  "Adds Ask and the screenshot button to the same popup.":
    "在同一弹出菜单中加入“提问”和截图按钮。",
  "When you save a response as a note": "将回复保存为笔记时",
  "Include your prompt": "包含你的提问",
  "Message typography": "消息排版",
  "Between normal message paragraphs. Tables and code blocks keep their spacing.":
    "普通消息段落之间的间距。表格和代码块保持原有间距。",
  "Line height inside normal message paragraphs.": "普通消息段落内的行高。",
  "Between words in normal message text.": "普通消息文本中的词间距。",
  "Font family": "字体",
  "Comma-separated fallback stack. Leave empty for the plugin default.":
    "以逗号分隔的备用字体列表。留空则使用插件默认字体。",
  "A local full-text index, so library-wide questions skip re-reading PDFs":
    "本地全文索引，让针对整个文献库的问题无需重新读取 PDF",
  "{count} shortcuts · all at their defaults": "{count} 个快捷键 · 均为默认",
  "{count} shortcuts · {changed} changed":
    "{count} 个快捷键 · {changed} 个已更改",
  "Turn this off to save only the AI response, without the question you asked.":
    "关闭此项后，只保存 AI 回复，不包含你提出的问题。",
  "Enable Agent Mode (Beta)": "启用 Agent 模式（测试版）",
  'Shows the "Agent" runtime in the context bar, enabling the agentic multi-step assistant. Off by default — enable only if you want to experiment with the beta feature.':
    '在上下文栏显示"Agent"运行时，启用多步骤 Agent 助手。默认关闭 — 仅在你想体验测试版功能时启用。',
  "Original Agent Mode": "原生 Agent 模式",
  "This panel configures the in-plugin Original Agent. Its permissions are independent from the native permission controls for Claude Code and Codex.":
    "此面板用于配置插件内的原生 Agent。其权限与 Claude Code 和 Codex 的原生权限控制彼此独立。",
  "Permission mode": "权限模式",
  safe: "安全",
  yolo: "全自动",
  "Every external write, including new-note creation, is shown for review before it runs. Reads do not require review.":
    "所有外部写入（包括创建新笔记）在执行前都会显示以供审核。读取操作无需审核。",
  "Reads, ordinary writes and recoverable changes run automatically. Other actions receive model review; confirmation is requested only for unclear intent, excessive risk, or unavailable review.":
    "读取、常规写入和可恢复更改会自动执行。其他操作由模型审核；仅在意图不明确、风险过高或审核不可用时请求确认。",
  "The Original Agent acts without permission prompts or approval-model calls, including ambiguous or dangerous actions. Requested review workflows, execution integrity and the paper selection card for discovered papers remain enforced. Claude Code, Codex, and external MCP callers keep their own permission controls.":
    "原生 Agent 执行操作时不会请求权限确认或调用审批模型，包括有歧义或危险的操作。用户要求的审核流程、执行完整性及所发现论文的选择卡片仍然有效。Claude Code、Codex 和外部 MCP 调用方保留各自的权限控制。",
  "This setting controls every Original Agent action, including Zotero changes, local files, commands, scripts, and network tools. Claude Code and Codex keep their own independent native permission profiles. Reversible Original Agent changes are recorded and can be reverted from Agent history.":
    "此设置控制原生 Agent 的所有操作，包括 Zotero 更改、本地文件、命令、脚本和网络工具。Claude Code 和 Codex 保留各自独立的原生权限配置。原生 Agent 的可撤销更改会被记录，并可从 Agent 历史记录中撤销。",
  "Tavily Web Search": "Tavily 网页搜索",
  "Adds current, general web search and focused page reading to the in-plugin Agent. The key stays in your local Zotero preferences.":
    "为插件内的 Agent 提供最新的通用网页搜索和针对性网页读取功能。API 密钥仅保存在本机的 Zotero 偏好设置中。",
  "API key": "API 密钥",
  "Get a free API key": "获取免费 API 密钥",
  "Basic search costs 1 Tavily credit; Advanced costs 2. Basic extraction costs 1 credit per 5 successful pages; Advanced costs 2 per 5. Tavily currently offers a free monthly credit allowance.":
    "基础搜索消耗 1 个 Tavily 积分；高级搜索消耗 2 个。每成功提取 5 个网页，基础提取消耗 1 个积分；高级提取消耗 2 个。Tavily 目前每月提供免费积分额度。",
  "Search queries and requested URLs are sent to Tavily and are handled under Tavily's privacy, retention, and search-index policies. When displayed, favicons are loaded from public URLs supplied by Tavily. Do not include credentials or sensitive private text in web queries.":
    "搜索查询和所请求的 URL 会发送至 Tavily，并按照 Tavily 的隐私、数据保留和搜索索引政策进行处理。显示网站图标时，图标会从 Tavily 提供的公开 URL 加载。请勿在网页查询中包含登录凭据或敏感的私密文本。",
  "Enter a Tavily API key first.": "请先输入 Tavily API 密钥。",
  "Enter an OpenAlex API key first.": "请先输入 OpenAlex API 密钥。",
  "OpenAlex rejected this API key.": "OpenAlex 拒绝了该 API 密钥。",
  "OpenAlex rate limit reached. Try again later.":
    "已达到 OpenAlex 速率限制。请稍后重试。",
  "Could not reach OpenAlex. Check the network connection.":
    "无法连接 OpenAlex。请检查网络连接。",
  "Optional. A free key raises OpenAlex rate limits for literature search and reading. The key stays in your local Zotero preferences.":
    "可选。免费密钥可提高 OpenAlex 在文献搜索和阅读中的速率限制。API 密钥仅保存在本机的 Zotero 偏好设置中。",
  Connected: "已连接",
  "Could not reach Tavily. Check the network connection.":
    "无法连接 Tavily。请检查网络连接。",
  "Tavily rejected the API key. Check it in Preferences → Agent.":
    "Tavily 拒绝了该 API 密钥。请在偏好设置 → Agent 中检查。",
  "Tavily rate-limited the request. Try again later.":
    "Tavily 已对该请求限流。请稍后重试。",
  "The Tavily plan credit limit has been reached.":
    "已达到 Tavily 套餐的积分上限。",
  "The Tavily pay-as-you-go limit has been reached.":
    "已达到 Tavily 按量付费上限。",
  "Tavily is temporarily unavailable. Try again later.":
    "Tavily 暂时不可用。请稍后重试。",
  "View web sources": "查看网页来源",
  "View sources": "查看来源",
  "Web sources": "网页来源",
  "Supporting passages": "支持段落",
  "Supporting passages {numbers}": "支持段落 {numbers}",
  "Quote {number}": "引文 {number}",
  "Open web source": "打开网页来源",
  "MinerU PDF Parsing": "MinerU PDF 解析",
  "Extract high-quality structured text from PDFs with preserved math formulas, tables, and figures. MinerU dramatically improves how the AI understands your papers.":
    "从 PDF 中提取高质量结构化文本，保留数学公式、表格和图片。MinerU 显著提升 AI 对论文的理解能力。",
  "Enable MinerU PDF Parsing": "启用 MinerU PDF 解析",
  "Sync MinerU cache with Zotero file sync": "使用 Zotero 文件同步 MinerU 缓存",
  "Creates companion ZIP attachments for MinerU full.md, manifest.json, content_list.json, and PDF figure crops. Requires Zotero file sync or WebDAV.":
    "为 MinerU full.md、manifest.json、content_list.json 和 PDF 图像裁剪创建配套 ZIP 附件。需要启用 Zotero 文件同步或 WebDAV。",
  "Delete synced MinerU packages": "删除已同步的 MinerU 包",
  "Disable MinerU sync and delete packages": "禁用 MinerU 同步并删除同步包",
  "Delete MinerU sync packages?": "删除 MinerU 同步包？",
  "Disable sync and delete": "禁用同步并删除",
  "Delete packages": "删除包",
  "Synced MinerU ZIP packages are Zotero attachment items. MinerU sync will be disabled, then those package attachments will be deleted. Zotero may show sync conflicts while it syncs these deletions. If that happens, choose the local/deleted version to remove already-uploaded packages from Zotero sync.":
    "已同步的 MinerU ZIP 包是 Zotero 附件条目。将先禁用 MinerU 同步，然后删除这些包附件。Zotero 同步这些删除操作时可能会显示同步冲突。如果出现冲突，请选择本地/已删除版本，以便从 Zotero 同步中移除已上传的包。",
  "Synced MinerU ZIP packages are Zotero attachment items. Those package attachments will be deleted. Zotero may show sync conflicts while it syncs these deletions. If that happens, choose the local/deleted version to remove already-uploaded packages from Zotero sync.":
    "已同步的 MinerU ZIP 包是 Zotero 附件条目。将删除这些包附件。Zotero 同步这些删除操作时可能会显示同步冲突。如果出现冲突，请选择本地/已删除版本，以便从 Zotero 同步中移除已上传的包。",
  "MinerU sync disabled. Existing synced packages are kept until deleted.":
    "MinerU 同步已禁用。已有同步包会保留，直到手动删除。",
  "MinerU sync enabled. Existing local caches sync only when requested.":
    "MinerU 同步已启用。已有本地缓存只会在你手动请求时同步。",
  "Syncing existing MinerU caches…": "正在同步已有 MinerU 缓存…",
  "Syncing existing MinerU caches": "正在同步已有 MinerU 缓存",
  "Existing MinerU caches synced": "已有 MinerU 缓存已同步",
  "Deleting synced MinerU packages…": "正在删除已同步的 MinerU 包…",
  "MinerU sync disabled. Deleting synced MinerU packages…":
    "MinerU 同步已禁用。正在删除已同步的 MinerU 包…",
  "Deleted synced MinerU packages": "已删除同步的 MinerU 包",
  "MinerU sync disabled. Deleted synced MinerU packages":
    "MinerU 同步已禁用。已删除同步的 MinerU 包",
  "Synced MinerU package available; local cache will restore when needed.":
    "已同步的 MinerU 包可用；需要时会恢复本地缓存。",
  "Local MinerU cache and synced package available.":
    "本地 MinerU 缓存和同步包均可用。",
  "Local MinerU cache available.": "本地 MinerU 缓存可用。",
  "No MinerU cache available.": "没有可用的 MinerU 缓存。",
  "Click to do MinerU parsing": "点击进行 MinerU 解析",
  "MinerU parsing…": "MinerU 解析中…",
  "Click to stop MinerU parsing": "点击停止 MinerU 解析",
  "MinerU parsing failed. Click to retry": "MinerU 解析失败。点击重试",
  "⚠️ enable MinerU to start PDF parsing": "⚠️ 请启用 MinerU 以开始 PDF 解析",
  "Enable MinerU sync before preparing packages.":
    "请先启用 MinerU 同步，再准备同步包。",
  "An API key is required.": "需要 API 密钥。",
  "Paste it below to connect directly to MinerU cloud parsing.":
    "请粘贴到下方，以直连 MinerU 云端解析。",
  "Get your own free API key from": "请从以下网站获取你自己的免费 API 密钥：",
  "Get a free key from": "请从以下网站获取免费 API 密钥：",
  "and paste it below.": "并粘贴到下方。",
  "MinerU parsing mode": "MinerU 解析模式",
  Cloud: "云端",
  "API Key (Required)": "API 密钥（必填）",
  "Paste your free MinerU API key": "粘贴你的免费 MinerU API 密钥",
  "Connects directly to mineru.net.": "直连 mineru.net。",
  "Parsing model": "解析模型",
  "vlm uses a vision-language model — generally better at chapter structure, figures, and formulas; may be slower than pipeline.":
    "vlm 使用视觉语言模型，通常更擅长章节结构、图片和公式；可能比 pipeline 更慢。",
  "MinerU API key required. Add it in Settings.":
    "需要 MinerU API 密钥。请在设置中添加。",
  "Enter your MinerU API key first": "请先输入 MinerU API 密钥",
  "Use local MinerU server": "使用本地 MinerU 服务",
  "Local API Base URL": "本地 API URL",
  "Server start command (optional)": "服务器启动命令（可选）",
  "Idle shutdown timeout": "空闲关闭时间",
  min: "分钟",
  "Automatically stops the MinerU server after this many minutes of inactivity to release memory and GPU VRAM.":
    "无解析任务达到此分钟数后，自动停止本地 MinerU 服务以释放内存和显存。",
  "Server:": "服务状态：",
  "Start Server": "启动服务",
  "Stop Server": "停止服务",
  Running: "运行中",
  Stopped: "已停止",
  "Starting…": "启动中…",
  "Stopping…": "停止中…",
  "Local MinerU server is ready.": "本地 MinerU 服务已就绪。",
  "Starting local MinerU server…": "正在启动本地 MinerU 服务…",
  "Checking local MinerU server…": "正在检查本地 MinerU 服务…",
  "No MinerU server start command configured.":
    "未配置 MinerU 服务器启动命令。",
  "Port %s is already in use by another process. Stop the existing process first.":
    "端口 %s 已被其他进程占用。请先停止现有进程。",
  "Optional command to launch the MinerU server. When set, the plugin can automatically start and stop the local server.":
    "启动 MinerU 服务器的可选命令（例如 mineru-api）。设置后插件可自动拉起与关闭本地服务。",
  "Uses a self-hosted mineru-api server. Test Connection only checks that the server process is reachable.":
    "使用本地 mineru-api 服务。测试连接仅检查服务进程是否可访问。",
  Backend: "后端模型",
  "Switching backend triggers a cold start: the first parse afterwards may take noticeably longer while the model loads.":
    "切换后端模型会触发冷启动：模型加载后，首次解析可能会明显更慢。",
  "Note: Pause stops the queue, but an already-running local parse keeps executing on the mineru-api server — it has no cancel endpoint. To abort immediately (e.g. to switch backend right away), restart your mineru-api process manually.":
    "注意：暂停只会停止队列，但已经在 mineru-api 服务端运行的本地解析仍会继续执行，因为它没有取消接口。若要立刻中止（例如马上切换后端模型），请手动重启 mineru-api 进程。",
  "Downloading results…": "正在下载结果…",
  "Extracting files…": "正在提取文件…",
  "Reading PDF file…": "正在读取 PDF 文件…",
  "PDF file is empty or unreadable": "PDF 文件为空或无法读取",
  "Requesting upload URL… (%s MB)": "正在请求上传 URL…（%s MB）",
  "Batch request failed: HTTP %s": "批处理请求失败：HTTP %s",
  "Missing batch_id or file_urls in response":
    "响应中缺少 batch_id 或 file_urls",
  "Uploading PDF…": "正在上传 PDF…",
  "Uploading to local server… (%s MB)": "正在上传到本地服务…（%s MB）",
  "Upload failed: HTTP %s to %s": "上传失败：HTTP %s 到 %s",
  "✓ Service reachable; PDF parsing has not been tested":
    "✓ 服务可访问；尚未测试 PDF 解析",
  "Legacy API": "旧版 API",
  "Test Connection detects the local API and available options.":
    "测试连接会识别本地 API 和可用选项。",
  "Backend (MinerU 2/3)": "后端模型（MinerU 2/3）",
  "Quality tier (MinerU 4)": "解析档位（MinerU 4）",
  "Hybrid effort (MinerU 3.3+)": "混合模型精度（MinerU 3.3+）",
  "Auto (best available)": "自动（最佳可用）",
  "tiers: %s": "档位：%s",
  "Auto will use %s": "自动将使用 %s",
  "%s will be used": "将使用 %s",
  "%s isn't offered; %s will be used": "服务器未提供 %s；将使用 %s",
  fastest: "最快",
  "lightweight models": "轻量模型",
  "full models": "完整模型",
  "highest quality": "最高质量",
  "VLM server URL (HTTP-client backends)": "VLM 服务器地址（HTTP-client 后端）",
  "Local service API key (optional)": "本地服务 API 密钥（可选）",
  "Analyze images and charts (VLM or hybrid high effort)":
    "分析图片和图表（VLM 或高精度混合模型）",
  "Start a local MinerU API server separately. Test Connection detects its API; it does not parse a PDF.":
    "请先单独启动本地 MinerU API 服务。测试连接会识别 API，但不会解析 PDF。",
  "Legacy servers can keep parsing after Pause. Restart the server to stop that work.":
    "旧版服务可能在暂停后继续解析。如需停止，请重启服务。",
  "For MinerU 4, configure the VLM server on the MinerU service. Pause requests job cancellation.":
    "MinerU 4 的 VLM 服务器需在服务端配置。暂停会请求取消任务。",
  "Waiting for MinerU to start…": "正在等待 MinerU 开始处理…",
  "Waiting for MinerU to start… (%ss)": "正在等待 MinerU 开始处理…（%s 秒）",
  "Waiting for MinerU upload to be accepted… (%ss)":
    "正在等待 MinerU 接收上传文件…（%s 秒）",
  "Waiting for MinerU status… (%ss)": "正在等待 MinerU 状态…（%s 秒）",
  "Processing on server…": "服务器正在处理…",
  "Processing on server… (%ss)": "服务器正在处理…（%s 秒）",
  "Processing on server… %s/%s pages (%ss)":
    "服务器正在处理… %s/%s 页（%s 秒）",
  "Converting on server… (%ss)": "服务器正在转换…（%s 秒）",
  "Waiting for parser… (%ss)": "等待解析器处理…（%s 秒）",
  "Waiting for another local MinerU parse to finish…":
    "正在等待另一个本地 MinerU 解析任务完成…",
  "Local MinerU server is busy; retrying in %ss":
    "本地 MinerU 服务正忙，将在 %s 秒后重试",
  "Local MinerU server is still busy after %s retries":
    "本地 MinerU 服务在 %s 次重试后仍然繁忙",
  "Local MinerU parsing timed out": "本地 MinerU 解析超时",
  "Local parse failed: HTTP %s": "本地解析失败：HTTP %s",
  "Done (%s files extracted)": "完成（已提取 %s 个文件）",
  "Extraction failed on server": "服务器解析失败",
  "Missing ZIP result from server": "服务器未返回 ZIP 结果",
  "Timed out waiting for MinerU status": "等待 MinerU 状态超时",
  "Timed out before MinerU started processing": "MinerU 开始处理前等待超时",
  "Local MinerU health check timed out": "本地 MinerU 健康检查超时",
  "Local MinerU health check failed: HTTP %s":
    "本地 MinerU 健康检查失败：HTTP %s",
  "Test Connection": "测试连接",
  "Enter an API key first": "请先输入 API 密钥",
  "Testing…": "测试中…",
  "✓ Connection successful": "✓ 连接成功",
  // Obsidian integration
  "Obsidian Integration": "Obsidian 集成",
  "Write notes from your Zotero papers directly to your Obsidian vault. Configure the vault path and default folder below.":
    "将 Zotero 论文笔记直接写入 Obsidian 知识库。在下方配置知识库路径和默认文件夹。",
  "Vault Path": "知识库路径",
  "Absolute path to your Obsidian vault folder":
    "Obsidian 知识库文件夹的绝对路径",
  "Default Folder": "默认文件夹",
  "Default subfolder for notes (the agent can write to any folder if you specify)":
    "笔记的默认子文件夹（你可以指定其他文件夹，Agent 会写入你指定的位置）",
  "Note Template": "笔记模板",
  "Customize the template used when writing notes to Obsidian. Use {{title}}, {{date}}, {{content}} as placeholders.":
    "自定义写入 Obsidian 时使用的笔记模板。使用 {{title}}、{{date}}、{{content}} 作为占位符。",
  "Reset to Default": "恢复默认",
  "Attachments Folder": "附件文件夹",
  "Subfolder for copied figures and images (e.g., assets, attachments)":
    "用于存放复制的图片和附件的子文件夹（如 assets、attachments）",
  "Test Write Access": "测试写入权限",
  "Write access verified": "✓ 写入权限已验证",
  "Enter a vault path first": "请先输入知识库路径",
  "Each provider has an auth mode, API URL, and one or more model variants.":
    "每个服务商有一个认证模式、API URL 和一个或多个模型变体。",
  "Choose a preset above, or switch to Customized to enter a full base URL or endpoint manually.":
    '选择上方的预设，或切换到"自定义"以手动输入完整的基础 URL 或端点。',
  "codex auth usually uses https://chatgpt.com/backend-api/codex/responses":
    "codex 认证通常使用 https://chatgpt.com/backend-api/codex/responses",
  "Legacy direct ChatGPT/Codex backend mode. Existing users can keep using it in this release. New users should use Codex App Server. Planned for deprecation in a future release after app-server validation.":
    "旧版的 ChatGPT/Codex 直连后端模式。当前用户在此版本中可以继续使用，但新用户应改用 Codex App Server。待 app-server 验证稳定后，会在未来版本中计划弃用。",
  "Recommended official Codex integration. Runs the local `codex app-server` CLI as the native Codex runtime. Run `codex login` first.":
    "推荐的官方 Codex 集成方式。它会将本地 `codex app-server` CLI 作为原生 Codex 运行时。请先运行 `codex login`。",
  "Codex App Server (native runtime settings)":
    "Codex App Server（原生运行时设置）",
  "Legacy direct backend URL. Usually uses https://chatgpt.com/backend-api/codex/responses. Existing users can keep it in this release, but new users should use Codex App Server. Planned for deprecation in a future release after app-server validation.":
    "旧版直连后端 URL，通常使用 https://chatgpt.com/backend-api/codex/responses。当前用户在此版本中可以继续使用，但新用户应改用 Codex App Server。待 app-server 验证稳定后，会在未来版本中计划弃用。",
  "Uses Codex responses with the local codex app-server transport.":
    "通过本地 codex app-server 传输使用 Codex responses。",
  "Uses Codex responses with the legacy direct backend transport.":
    "通过旧版直连后端传输使用 Codex responses。",
  "Switch Provider to Customized to edit this URL manually.":
    '将服务商切换到"自定义"以手动编辑此 URL。',
  "Switch to Customized to edit the URL manually.":
    '切换到"自定义"以手动编辑 URL。',
  Provider: "服务商",
  Customized: "自定义",
  Protocol: "协议",
  "API protocol override": "API 协议覆盖",
  "API URL": "API URL",
  "API Key": "API 密钥",
  "codex auth": "codex 认证",
  "Codex Auth": "Codex 认证",
  "Codex Direct (Legacy)": "Codex 直连（旧版）",
  "Uses credentials from `codex login` to call the Codex backend directly through the llm-for-zotero harness. This convenient legacy mode does not provide App Server sessions, MCP or runtime management, sandbox controls, approvals, or permission settings. Use Codex App Server for the full Codex runtime experience.":
    "使用 `codex login` 的凭据，通过 llm-for-zotero 直接调用 Codex 后端。此便捷的旧版模式不提供 App Server 会话、MCP、运行时管理、沙箱控制、审批或权限设置。若需完整的 Codex 运行时体验，请使用 Codex App Server。",
  "Select a Codex Direct model…": "选择一个 Codex 直连模型…",
  Unavailable: "不可用",
  "Fetching Codex Direct models…": "正在获取 Codex 直连模型…",
  "Fetching Codex model catalog…": "正在获取 Codex 模型目录…",
  "Catalog:": "模型目录：",
  "models; test model:": "个模型；测试模型：",
  "Inference:": "推理：",
  "Inference was not run.": "未运行推理测试。",
  "The server returned no model output.": "服务器未返回任何模型输出。",
  "The selected Codex Direct model is not available in the current catalog.":
    "所选的 Codex 直连模型不在当前模型目录中。",
  "Loading Codex Direct models. Current model is unverified.":
    "正在加载 Codex 直连模型。当前模型尚未验证。",
  "Loading Codex Direct models…": "正在加载 Codex 直连模型…",
  "Could not load Codex Direct models. Current model is unverified.":
    "无法加载 Codex 直连模型。当前模型尚未验证。",
  "Could not load Codex Direct models.": "无法加载 Codex 直连模型。",
  "Codex Direct did not return any available models.":
    "Codex 直连未返回任何可用模型。",
  "Retry loading Codex Direct models": "重新加载 Codex 直连模型",
  "The saved Codex Direct model is no longer available. Select another model before sending.":
    "已保存的 Codex 直连模型已不可用。请在发送前选择其他模型。",
  "This saved model is not present in the current Codex Direct catalog.":
    "当前 Codex 直连模型目录中不存在此已保存模型。",
  "The saved Codex Direct model is unavailable. Select a model from the current catalog before sending.":
    "已保存的 Codex 直连模型不可用。请在发送前从当前模型目录中选择一个模型。",
  "Codex App Server": "Codex App Server",
  "Transport is handled by the codex subprocess; no API URL is needed.":
    "传输由 codex 子进程处理，不需要 API URL。",
  "Auth Mode": "认证模式",
  "Model names": "模型名称",
  "Add model": "添加模型",
  "Fill in the current model name first": "请先填写当前模型名称",
  Test: "测试",
  "Advanced options": "高级选项",
  "Remove model": "移除模型",
  "Remove provider": "移除服务商",
  Temperature: "温度",
  "Max tokens": "最大 Token 数",
  "Input cap": "输入上限",
  "Input mode": "输入模式",
  "Text only": "仅文本",
  "Vision allowed": "允许视觉",
  "Temperature: randomness (0–2)  ·  Edited Max tokens and set Input cap override detected/default limits":
    "温度：随机性 (0–2)  ·  编辑后的最大 Token 数和已设置的输入上限会覆盖检测值/默认值",
  "Temperature: randomness (0–2)  ·  Edited Max tokens and set Input cap override detected/default limits  ·  Input mode: auto/text-only/vision":
    "温度：随机性 (0–2)  ·  编辑后的最大 Token 数和已设置的输入上限会覆盖检测值/默认值  ·  输入模式：自动/仅文本/视觉",
  "Complete the empty provider first": "请先完善空白的服务商",
  "Add provider": "添加服务商",
  "+ Add Provider": "+ 添加服务商",
  "API URL is required": "API URL 为必填项",
  "API Key is required": "API 密钥为必填项",
  "codex token missing. Run `codex login` first.":
    "codex 令牌缺失。请先运行 `codex login`。",
  "Agent capability: ": "Agent 能力: ",
  "✓ Success — model says: ": "✓ 成功 — 模型回复: ",
  "⚠ Connected, but no answer — ": "⚠ 已连接，但没有回答 — ",
  "The model returned reasoning but no answer. Turn thinking off for this model, or pick a different one — some models only produce an answer with thinking disabled.":
    "模型只返回了思考内容，没有回答。请关闭该模型的思考功能，或换一个模型——部分模型只有在关闭思考时才会给出回答。",
  // ── Local providers ────────────────────────────────────────────────
  "Ollama (local)": "Ollama（本地）",
  "Local (OpenAI-compatible)": "本地（OpenAI 兼容）",
  "API Key (optional)": "API 密钥（可选）",
  "Leave blank unless your server requires auth":
    "除非服务器需要认证，否则留空",
  "Preset uses Ollama's native /api/chat endpoint, which separates thinking from the answer and honours the think parameter. No API key required.":
    "预设使用 Ollama 原生 /api/chat 接口，可将思考与回答分开，并支持 think 参数。无需 API 密钥。",
  "For LM Studio, llama.cpp, vLLM, Jan and other local OpenAI-compatible servers. No API key required.":
    "适用于 LM Studio、llama.cpp、vLLM、Jan 等本地 OpenAI 兼容服务。无需 API 密钥。",
  // ── Model parameter editor ─────────────────────────────────────────
  "Reasoning levels": "思考级别",
  "Future-proofing: when a provider ships a new reasoning level, add it here yourself — no plugin update needed. Type only the level name — ultra, off, anything — and the plugin sends it in the provider's own parameter, shown next to the level. The model decides what is valid: use Test to try every custom level. Deleting every level hides the reasoning menu.":
    "面向未来的设计：当服务商推出新的思考级别时，你可以自行在此添加，无需等待插件更新。只需输入级别名称——ultra、off 或任何名称——插件会以该服务商自己的参数发送（显示在级别旁边）。级别是否有效由模型决定：点击 Test 可逐一验证自定义级别。删除所有级别会完全隐藏思考菜单。",
  "Discard changes and return to the detected profile":
    "放弃更改并恢复为检测到的配置",
  "+ Add level": "+ 添加级别",
  "Delete level": "删除级别",
  level: "级别",
  "Duplicate level — ignored": "级别重复 — 已忽略",
  "Use letters, digits, - or _ so the level is remembered":
    "请使用字母、数字、- 或 _，否则该级别不会被记住",
  "Testing custom settings…": "正在测试自定义设置…",
  "extra parameters": "额外参数",
  rejected: "被拒绝",
  "Extra request parameters": "额外请求参数",
  'A JSON object merged into every request to this model, for example {"top_k": 40, "options": {"repeat_penalty": 1.1}}.':
    '一个 JSON 对象，会合并进发往该模型的每次请求，例如 {"top_k": 40, "options": {"repeat_penalty": 1.1}}。',
  "Invalid JSON: ": "JSON 无效：",
  "Reset to detected": "恢复为检测值",
  "Text size": "文字大小",
  "Chat width": "对话宽度",
  Narrower: "更窄",
  Wider: "更宽",
  "Full width": "全宽",
  "Drag to change the chat width. Double-click to reset.":
    "拖动以调整对话宽度。双击恢复默认。",
  "Reset to 100%": "恢复为 100%",
  "Reset to 130%": "恢复为 130%",
  // Composer More menu: message typography
  "Some settings differ from their defaults": "部分设置与默认值不同",
  Compact: "紧凑",
  Airy: "宽松",
  "Line spacing": "行距",
  "Paragraph spacing": "段落间距",
  "Word spacing": "词间距",
  Increase: "增加",
  Decrease: "减少",
  Font: "字体",
  Serif: "衬线",
  "Sans-serif": "无衬线",
  Monospace: "等宽",
  "Reset all": "全部重置",
  "All settings…": "所有设置…",
  Default: "默认",
  "System default": "系统默认",
  "customized for this model": "已为该模型自定义",
  // Label / Auto / Yes / No are already defined above.
  "codex auth reuses local `codex login` credentials from ~/.codex/auth.json":
    "codex 认证复用本地 `codex login` 凭据（~/.codex/auth.json）",
  "GitHub Copilot": "GitHub Copilot",
  "Login with GitHub Copilot": "使用 GitHub Copilot 登录",
  "Re-login": "重新登录",
  "Logged in to GitHub Copilot": "已登录 GitHub Copilot",
  "Log out": "登出",
  "Requesting device code…": "正在请求设备码…",
  "Enter this code on GitHub:": "在 GitHub 上输入此代码：",
  "Login successful!": "登录成功！",
  "Copilot token missing. Click Login first.":
    "Copilot 令牌缺失。请先点击登录。",
  "Fetch available models": "获取可用模型",
  "Fetching models…": "正在获取模型…",
  "No models found": "未找到模型",
  "Synced %n models": "已同步 %n 个模型",
  "Enter the API key above to fetch this provider's models.":
    "请先在上方填写 API Key，以获取该服务商的模型列表。",
  "Couldn't fetch models:": "无法获取模型列表：",
  "Couldn't fetch the model list.": "无法获取模型列表。",
  "The provider returned no models.": "该服务商未返回任何模型。",
  "Refresh models": "刷新模型列表",
  "This provider did not return a model list; enter the model name manually.":
    "该服务商未返回模型列表；请手动输入模型名称。",
  "API key is invalid or unauthorized (HTTP 401).":
    "API 密钥无效或未授权 (HTTP 401)。",
  "Access forbidden for this API key (HTTP 403).":
    "当前 API 密钥无访问权限 (HTTP 403)。",
  "Rate limit exceeded when fetching models (HTTP 429).":
    "获取模型列表请求过于频繁 (HTTP 429)。",
  "Request timed out while fetching models.": "获取模型列表请求超时。",
  "Invalid JSON response from models endpoint.":
    "模型列表接口返回了无效的 JSON 响应。",
  "No available chat models returned by provider.":
    "服务商未返回可用的对话模型。",
  "Invalid API URL for models endpoint.": "模型列表接口的 API URL 无效。",
  "Failed to fetch models. You can still enter a model ID manually.":
    "获取模型列表失败，你仍可手动输入模型 ID。",
  "Show models": "显示模型",
  'Use "{text}"': "使用“{text}”",
  "not in list": "不在列表中",
  "{matched} of {total} models match": "{total} 个模型中有 {matched} 个匹配",
  "{total} models": "{total} 个模型",
  "Loading Codex models…": "正在加载 Codex 模型…",
  "Refreshing Codex models…": "正在刷新 Codex 模型…",
  "Could not refresh Codex models. Showing the last known list.":
    "无法刷新 Codex 模型。显示上次获取的列表。",
  "Could not load Codex models. Showing current model only.":
    "无法加载 Codex 模型。仅显示当前模型。",
  "Retry loading Codex models": "重试加载 Codex 模型",
  Subagent: "子代理",
  "Same as main agent": "与主代理相同",
  "Same as main": "同主代理",
  "Back to main agent": "返回主代理",
  Thinking: "思考",
  "Thinking effort": "思考强度",
  "Find a model or provider": "搜索模型或服务商",
  "Search models": "搜索模型",
  "All providers": "所有服务商",
  "Add a provider": "添加服务商",
  "%s models": "%s 模型",
  Results: "结果",
  Recent: "最近使用",
  "More models": "更多模型",
  "All models": "所有模型",
  "Your providers": "你的服务商",
  "Other makers": "其他厂商",
  "Add an API key to see its models here.":
    "添加 API 密钥后，这里会显示它的模型。",
  "No models loaded. Check your providers in Settings.":
    "未能加载模型。请在设置中检查服务商。",
  "Model picker height": "模型选择器高度",
  "Drag to resize · Double-click to reset": "拖动调整高度 · 双击重置",
  "Double-click to close": "双击关闭",
  "No matching models": "没有匹配的模型",
  "Unavailable for this model": "此模型不支持此功能",
  "Codex did not return any available models.": "Codex 未返回任何可用模型。",
  "Fetch Models": "获取模型",
  WebChat: "WebChat",
  "Preset uses OpenAI's official Responses endpoint.":
    "预设使用 OpenAI 官方 Responses 端点。",
  "Preset uses Gemini's native generateContent endpoint.":
    "预设使用 Gemini 原生 generateContent 端点。",
  "Preset uses Anthropic's native Messages API.":
    "预设使用 Anthropic 原生 Messages API。",
  "Preset uses MiniMax's recommended Anthropic-compatible endpoint.":
    "预设使用 MiniMax 推荐的 Anthropic 兼容端点。",
  "Preset uses GLM's Claude-compatible endpoint for agent tool use.":
    "预设使用 GLM 面向 Agent 工具调用的 Claude 兼容端点。",
  "Gateway for a curated set of models from several vendors, billed on one key.":
    "多家服务商精选模型的聚合网关，统一使用一个密钥计费。",
  "Subscription plan for a curated set of open coding models, billed on one key.":
    "精选开源编程模型的订阅套餐，统一使用一个密钥计费。",
  "Preset uses DeepSeek's Anthropic-compatible endpoint for reliable agent tool use.":
    "预设使用 DeepSeek 面向稳定 Agent 工具调用的 Anthropic 兼容端点。",
  "Preset uses xAI's official Responses endpoint.":
    "预设使用 xAI 官方 Responses 端点。",
  "Preset uses DashScope's compatible-mode API base (v1).":
    "预设使用 DashScope 兼容模式 API 地址 (v1)。",
  "Preset uses Moonshot's international API. Use api.moonshot.cn for China.":
    "预设使用 Moonshot 国际版 API。中国大陆可使用 api.moonshot.cn。",
  SiliconFlow: "SiliconFlow（硅基流动）",
  "Preset uses SiliconFlow's OpenAI-compatible API base (v1).":
    "预设使用硅基流动（SiliconFlow）的 OpenAI 兼容 API 地址 (v1)。",
  "Uses GitHub Copilot via device login. Requires an active Copilot subscription.":
    "通过设备登录使用 GitHub Copilot。需要有效的 Copilot 订阅。",
  'Relay questions to %targets% via the Sync for Zotero browser extension. Download extension: github.com/yilewang/sync-for-zotero → Releases. Unzip, open chrome://extensions, enable Developer Mode, click "Load unpacked", select the extension folder. Keep the corresponding chat tab open while using WebChat mode.':
    "通过 Sync for Zotero 浏览器扩展将问题转发到 %targets%。下载扩展：github.com/yilewang/sync-for-zotero → Releases。解压后打开 chrome://extensions，启用开发者模式，点击“加载已解压的扩展程序”，选择扩展文件夹。使用 WebChat 模式时保持对应聊天标签页打开。",

  // Static preference controls
  "Plugin font size": "插件字体大小",
  Reset: "重置",
  "Text size in the chat panel and standalone window. The zoom shortcuts change it too.":
    "聊天面板和独立窗口中的文字大小。缩放快捷键也可以调整它。",
  // Screenshot questions and keyboard shortcuts.
  "Ask about a screenshot": "截图提问",
  Ask: "提问",
  "Ask about the screenshot": "询问这张截图",
  "Reading the screenshot…": "正在读取截图…",
  Screenshot: "截图",
  "Keyboard shortcuts": "键盘快捷键",
  "This model cannot read pictures. Pick a model that can from the model menu.":
    "此模型无法读取图片。请从模型菜单中选择支持图片的模型。",
  "This screenshot is not on a single page, so it cannot be saved as an annotation.":
    "这张截图不在同一页内，无法保存为注释。",
  "Click a shortcut and press the new keys. Esc cancels, Delete turns it off.":
    "点击快捷键后按下新的按键。Esc 取消，Delete 关闭该快捷键。",
  "A shortcut needs ⌘, ⌃ or ⌥.": "快捷键需要包含 ⌘、⌃ 或 ⌥。",
  "A shortcut needs Ctrl or Alt.": "快捷键需要包含 Ctrl 或 Alt。",
  "Press keys · Esc cancels · Delete turns off":
    "请按键 · Esc 取消 · Delete 关闭",
  "Press keys…": "请按键…",
  "{keys} is Zotero's “{name}”. Pick another.":
    "{keys} 是 Zotero 的“{name}”。请换一个。",
  "{keys} is already “{name}”. Pick another.":
    "{keys} 已用于“{name}”。请换一个。",
  "Open standalone window": "打开独立窗口",
  "Anywhere in Zotero": "在 Zotero 中任意位置",
  "In a PDF tab; opens the capture screen, then Inline Ask":
    "在 PDF 标签页中；先截图，再打开划词提问",
  "Zoom in": "放大",
  "Zoom out": "缩小",
  "Reset zoom": "重置缩放",
  "While the chat panel or standalone window is focused":
    "聊天面板或独立窗口聚焦时",
  "Send a message": "发送消息",
  "{send} sends · {newline} adds a new line": "{send} 发送 · {newline} 换行",
  "{send} sends · Enter and Shift+Enter add a new line":
    "{send} 发送 · Enter 和 Shift+Enter 换行",
  "Steer a running answer": "引导正在生成的回答",
  "While an answer is running in the chat box": "聊天框中回答正在生成时",
  "The steer key is Enter with ⌘, ⌃ or ⌥.": "引导键需要 Enter 加 ⌘、⌃ 或 ⌥。",
  "The steer key is Enter with Ctrl or Alt.":
    "引导键需要 Enter 加 Ctrl 或 Alt。",
  "Enter works only for sending and steering. Pick another.":
    "Enter 只能用于发送和引导。请换一个。",
  "{keys} sends a message. Pick another.": "{keys} 用于发送消息。请换一个。",
  "{send} queues · {steer} steers now": "{send} 排队 · {steer} 立即引导",
  "{send} queues": "{send} 排队",
  "Send into the running turn now ({keys})":
    "立即发送到正在生成的回答（{keys}）",
  "Send into the running turn now": "立即发送到正在生成的回答",
  "Save to Zotero": "保存到 Zotero",
  "New Item": "新建条目",
  "New Note": "新建笔记",
  "Focus Library": "聚焦文献库",
  "Quick Search": "快速搜索",
  "Copy Citation": "复制引文",
  "Copy Bibliography": "复制参考文献",
  Sync: "同步",
  "Mark All as Read": "全部标为已读",
  "Toggle Read": "切换已读",
  "Show Tabs Menu": "显示标签页菜单",
  "Library index": "文献库索引",
  "Fills from the questions you ask and, while Zotero is idle, in the background.":
    "索引会随你的提问逐步填充，并在 Zotero 空闲时于后台补全。",
  "Size limit": "大小上限",
  "Least-recently-searched papers are dropped above this size.":
    "超过此大小时，最久未被检索的论文会被移除。",
  "Rebuild index": "重建索引",
  "Clear index": "清除索引",
  "Clear library index": "清除文献库索引",
  "This deletes the local index database. Your library and PDFs are not touched. Library questions will be slower until the index refills.":
    "这将删除本地索引数据库。你的文献库和 PDF 不受影响。在索引重新填充之前，文献库问答会变慢。",
  "Index is off": "索引已关闭",
  "Indexed {indexed} of {eligible} papers":
    "已索引 {indexed}/{eligible} 篇论文",
  "Show {count} older chats": "显示更早的 {count} 个对话",
  "Show 1 older chat": "显示更早的 1 个对话",
  "{count} more": "还有 {count} 个",
  "Loading older chats…": "正在加载更早的对话…",
  "{count} queued": "{count} 篇待处理",
  "{count} could not be indexed": "{count} 篇无法索引",
  "{used} of {budget}": "{used} / {budget}",
  "Building…": "正在构建…",
  "Working…": "处理中…",
  "Could not clear the index. Close other programs that may be using it and try again.":
    "无法清除索引。请关闭可能正在使用它的其他程序后重试。",
  English: "英语",
  "中文 (简体)": "中文（简体）",
  Off: "关",
  On: "开",
  "Runtime defaults": "运行时默认值",
  Model: "模型",
  Auto: "自动",
  Low: "低",
  Medium: "中",
  High: "高",
  XHigh: "超高",
  auto: "自动",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "超高",
  max: "最大",
  optional: "可选",
  Close: "关闭",
  "Copy code & open GitHub": "复制代码并打开 GitHub",
  "Waiting for authorization…": "正在等待授权…",
  "Test failed: ": "测试失败：",

  // Codex App Server preferences
  "First-class Codex runtime integration. Run":
    "原生 Codex 运行时集成。启用前请先运行",
  "before enabling it; Zotero keeps local tool approvals in its own confirmation cards.":
    "；Zotero 会在自己的确认卡片中管理本地工具授权。",
  "Enable Codex App Server integration": "启用 Codex App Server 集成",
  "When enabled, Zotero adds a Codex button to the chat header. Codex and Claude Code can both be enabled; only the selected runtime is active.":
    "启用后，Zotero 会在聊天标题栏添加 Codex 按钮。Codex 和 Claude Code 可以同时启用；只有所选运行时处于活动状态。",
  "These values control how Codex runs inside Zotero by default.":
    "这些值控制 Codex 在 Zotero 中运行时的默认行为。",
  "Enter a Codex app-server model ID, for example":
    "输入 Codex app-server 模型 ID，例如",
  ". Use the model name accepted by your installed Codex CLI.":
    "。请使用已安装的 Codex CLI 接受的模型名称。",
  "Codex CLI Path": "Codex CLI 路径",
  "Codex CLI Path (optional)": "Codex CLI 路径（可选）",
  "Optional absolute path to codex executable":
    "Codex 可执行文件的可选绝对路径",
  "Optional. Leave blank to auto-detect native Windows Codex. WSL Codex is not supported because Zotero MCP uses Windows-local loopback. Or enter a native path such as C:\\nvm4w\\nodejs\\codex.cmd or C:\\Users\\<user>\\AppData\\Roaming\\npm\\codex.cmd.":
    "可选。留空会自动检测原生 Windows Codex。由于 Zotero MCP 使用 Windows 本地回环地址，不支持 WSL Codex。也可以输入原生路径，例如 C:\\nvm4w\\nodejs\\codex.cmd 或 C:\\Users\\<user>\\AppData\\Roaming\\npm\\codex.cmd。",
  "Optional. Leave blank to auto-detect. Or enter an absolute path such as /opt/homebrew/bin/codex or /usr/local/bin/codex.":
    "可选。留空会自动检测。也可以输入绝对路径，例如 /opt/homebrew/bin/codex 或 /usr/local/bin/codex。",
  "Optional. Leave blank to auto-detect. Or enter an absolute path such as /usr/local/bin/codex or ~/.local/bin/codex.":
    "可选。留空会自动检测。也可以输入绝对路径，例如 /usr/local/bin/codex 或 ~/.local/bin/codex。",
  "Test connection": "测试连接",
  "Zotero MCP tools": "Zotero MCP 工具",
  "Lets native Codex, Claude Code, and Antigravity use a curated local MCP server for Zotero library/PDF reading and guarded Zotero operations. Write and destructive tools still use Zotero confirmation or tool-specific safety checks.":
    "允许原生 Codex、Claude Code 和 Antigravity 使用精选的本地 MCP 服务读取 Zotero 文献库/PDF，并执行受保护的 Zotero 操作。写入和破坏性工具仍会使用 Zotero 确认或工具专属安全检查。",
  "Enable Zotero MCP tools for native Codex, Claude Code, and Antigravity turns":
    "为原生 Codex、Claude Code 和 Antigravity 回合启用 Zotero MCP 工具",
  "Install/update Zotero MCP config": "安装/更新 Zotero MCP 配置",
  "For Codex, Zotero writes a local bearer-token protected MCP entry into Codex config and asks app-server to reload MCP servers. Claude Code and Antigravity receive a scoped MCP server directly for each turn. User-level Codex skills, plugins, and other MCP setup remain owned by Codex.":
    "对于 Codex，Zotero 会把受本地 bearer token 保护的 MCP 条目写入 Codex 配置，并请求 app-server 重新加载 MCP 服务。Claude Code 和 Antigravity 会在每个回合直接收到带作用域的 MCP 服务。用户级 Codex skills、插件和其他 MCP 设置仍由 Codex 管理。",
  "Zotero MCP tools enabled for native Codex, Claude Code, and Antigravity turns.":
    "已为原生 Codex、Claude Code 和 Antigravity 回合启用 Zotero MCP 工具。",
  "Zotero MCP tools disabled for native Codex, Claude Code, and Antigravity turns.":
    "已禁用原生 Codex、Claude Code 和 Antigravity 回合中的 Zotero MCP 工具。",
  "Configuring Zotero MCP tools…": "正在配置 Zotero MCP 工具…",
  "Zotero MCP connected with %n tools.": "Zotero MCP 已连接 %n 个工具。",
  "Zotero MCP connection verified through Codex.":
    "已通过 Codex 验证 Zotero MCP 连接。",
  "Zotero MCP connection: ": "Zotero MCP 连接：",
  "Model connection: ": "模型连接：",
  "Model connection was not tested.": "未测试模型连接。",
  "Zotero MCP config written. Codex is reloading tools.":
    "Zotero MCP 配置已写入。Codex 正在重新加载工具。",
  "Zotero MCP setup failed: ": "Zotero MCP 设置失败：",
  "Checking Zotero MCP setup…": "正在检查 Zotero MCP 设置…",
  "Zotero MCP configured. Use setup if tools do not appear.":
    "Zotero MCP 已配置。如果工具未出现，请使用设置按钮。",
  "Zotero MCP tools enabled but not configured yet.":
    "Zotero MCP 工具已启用，但尚未配置。",
  "Could not read Codex MCP status: ": "无法读取 Codex MCP 状态：",
  "Codex could not reach Zotero's local MCP server because a proxy or VPN likely intercepted the loopback request (HTTP 502). LLM for Zotero already requested a direct localhost connection. In your proxy app, route localhost, 127.0.0.1, and ::1 directly, fully restart Zotero, and retry. External OpenAI traffic can remain proxied.":
    "Codex 无法连接 Zotero 的本地 MCP 服务器，因为代理或 VPN 可能拦截了回环请求（HTTP 502）。LLM for Zotero 已要求 localhost 直连。如果问题仍然存在，请在代理应用中将 localhost、127.0.0.1 和 ::1 设为直连，完全重启 Zotero 后重试。外部 OpenAI 流量仍可继续使用代理。",
  "Codex could not reach Zotero's local MCP server. Keep Zotero open, make sure its local HTTP server is available, and retry.":
    "Codex 无法连接 Zotero 的本地 MCP 服务器。请保持 Zotero 运行，确认其本地 HTTP 服务器可用，然后重试。",
  "Codex reached Zotero's local MCP server, but authorization failed. Click Install/update Zotero MCP config, then retry.":
    "Codex 已连接 Zotero 的本地 MCP 服务器，但授权失败。请点击“安装/更新 Zotero MCP 配置”，然后重试。",
  "Zotero MCP connection failed: ": "Zotero MCP 连接失败：",
  "Native Codex approvals": "原生 Codex 授权",
  "Lets Zotero surface native Codex command, file-change, and permission approval requests as per-request review cards. This does not grant shell or filesystem access by default.":
    "允许 Zotero 将原生 Codex 的命令、文件变更和权限请求显示为逐次审核卡片。默认不会授予 shell 或文件系统访问权限。",
  "Enable native Codex approval review cards": "启用原生 Codex 授权审核卡片",
  Reviewer: "审核者",
  "Auto review": "自动审核",
  "User review shows every native request that reaches Zotero. Auto review only changes Codex app-server's reviewer parameter; Zotero MCP trust rules and confirmation behavior stay unchanged.":
    "用户审核会显示所有到达 Zotero 的原生请求。自动审核只会更改 Codex app-server 的审核者参数；Zotero MCP 信任规则和确认行为保持不变。",
  "Native Codex approval bridge enabled.": "原生 Codex 授权桥接已启用。",
  "Native Codex approval bridge disabled.": "原生 Codex 授权桥接已禁用。",
  "Codex may auto-review eligible native requests; Zotero still shows requests that reach the plugin.":
    "Codex 可以自动审核符合条件的原生请求；到达插件的请求仍会由 Zotero 显示。",
  "Zotero will show native Codex approval requests.":
    "Zotero 将显示原生 Codex 授权请求。",

  // Claude Code preferences
  "Claude Code Integration": "Claude Code 集成",
  "This panel configures the embedded Claude runtime. You enter Claude Code mode from the chat header, not from settings.":
    "此面板用于配置嵌入式 Claude 运行时。请从聊天标题栏进入 Claude Code 模式，而不是从设置页进入。",
  "Enable Claude Code integration": "启用 Claude Code 集成",
  "When enabled, Zotero adds a Claude Code button to the chat header. Codex and Claude Code can both be enabled; only the selected runtime is active.":
    "启用后，Zotero 会在聊天标题栏添加 Claude Code 按钮。Codex 和 Claude Code 可以同时启用；只有所选运行时处于活动状态。",
  Connection: "连接",
  "Zotero sends Claude requests to this local bridge service.":
    "Zotero 会将 Claude 请求发送到这个本地桥接服务。",
  "Bridge URL": "桥接 URL",
  "Config source": "配置来源",
  "Choose where Claude should load its settings from. Most users should keep":
    "选择 Claude 从哪里加载设置。大多数用户应保留",
  "Claude Config Source": "Claude 配置来源",
  "default — user + project + local": "default — 用户 + 项目 + 本地",
  "user-only — only your global Claude config":
    "user-only — 仅全局 Claude 配置",
  "zotero-only — only Zotero-managed configs":
    "zotero-only — 仅 Zotero 管理的配置",
  "Show config locations and advanced details": "显示配置位置和高级详情",
  "loads user + project + local. Priority: local > project > user.":
    "加载用户 + 项目 + 本地配置。优先级：本地 > 项目 > 用户。",
  "loads only your machine-wide Claude settings.":
    "仅加载此电脑上的全局 Claude 设置。",
  "loads only Zotero-managed shared and per-conversation settings.":
    "仅加载 Zotero 管理的共享设置和单个对话设置。",
  User: "用户",
  Project: "项目",
  Local: "本地",
  "Global defaults shared across Claude Code on this machine.":
    "此电脑上 Claude Code 共享的全局默认设置。",
  "Shared settings for all Claude runtimes launched by Zotero.":
    "Zotero 启动的所有 Claude 运行时共享的设置。",
  "Each conversation stores its own override folder under the scopes tree.":
    "每个对话都会在 scopes 树下保存自己的覆盖设置文件夹。",
  "Open folder": "打开文件夹",
  "Trace logs": "跟踪日志",
  "Save Claude runtime traces for debugging and copy the log directory path.":
    "保存 Claude 运行时跟踪日志用于调试，并复制日志目录路径。",
  Enabled: "启用",
  "Copy path": "复制路径",
  "Claude Code settings guide": "Claude Code 设置指南",
  "These values control how Claude runs inside Zotero by default.":
    "这些值控制 Claude 在 Zotero 中运行时的默认行为。",
  "Permission Mode": "权限模式",
  "is recommended.": "为推荐设置。",
  "removes confirmation prompts.": "会移除确认提示。",
  "Default Model": "默认模型",
  "This sets the default capability tier for new Claude conversations.":
    "此项设置新 Claude 对话默认使用的能力档位。",
  ", and": "和",
  ", or": "或",
  "are strength tiers, so the runtime may map them to different underlying models.":
    "是能力档位，因此运行时可能会将它们映射到不同的底层模型。",
  "Default Reasoning": "默认推理",
  "The reasoning effort Claude uses by default for new runs.":
    "Claude 新运行默认使用的推理强度。",
  "Enable block streaming": "启用分块流式输出",
  "Show Claude answers chunk by chunk while they stream, instead of waiting until the final answer is assembled.":
    "流式输出时逐块显示 Claude 回答，而不是等最终回答组装完成后再显示。",
  "Enable auto-compact": "启用自动压缩",
  "Automatically send": "自动发送",
  "before a new Claude turn when context usage crosses the threshold below.":
    "当上下文用量超过下方阈值时，再开始新的 Claude 回合。",
  "Advanced: Runtime CLAUDE.md instructions": "高级：运行时 CLAUDE.md 指令",
  "This controls the text injected between":
    "此处控制注入到以下两段标记之间的文本：",
  and: "和",
  "inside the runtime": "它位于运行时",
  ". Existing files are preserved. Clicking Update only refreshes that managed block.":
    "中。已有文件会保留。点击更新只会刷新该托管块。",
  "If you are not already comfortable editing Claude Code project instructions, leave this unchanged.":
    "如果你还不熟悉编辑 Claude Code 项目指令，请保持此项不变。",
  "Update runtime CLAUDE.md": "更新运行时 CLAUDE.md",
  "Reset to default": "恢复默认",
  "Template updated locally": "模板已在本地更新",
  "Reset to default template": "已重置为默认模板",
  "Updating CLAUDE.md…": "正在更新 CLAUDE.md…",
  "Managed block updated": "托管块已更新",
  "Failed to update CLAUDE.md": "更新 CLAUDE.md 失败",

  // ── Agent tab: collapsible runtime rows ────────────────────────────
  "The built-in Agent is always here. Add other runtimes with + Add runtime; the runtime you pick in the chat's runtime menu answers a given turn.":
    "内置 Agent 始终可用。可通过“+ 添加运行时”加入其他运行时；实际回答的是你在聊天的运行时菜单中选择的那一个。",
  "+ Add runtime": "+ 添加运行时",
  Remove: "移除",
  "+ Add runtime…": "+ 添加运行时…",
  "Configure runtimes…": "配置运行时…",
  "Runs the Codex CLI. Needs codex installed and signed in.":
    "运行 Codex CLI。需要已安装并登录 codex。",
  "Runs Claude Code through its bridge. Needs claude installed and signed in.":
    "通过桥接运行 Claude Code。需要已安装并登录 claude。",
  "Runs the Antigravity CLI. Needs agy installed and signed in.":
    "运行 Antigravity CLI。需要已安装并登录 agy。",
  Runtimes: "运行时",
  "Original Agent": "原生 Agent",
  "Built in · Beta": "内置 · 测试版",
  'The agent that ships with the plugin. Turning it on makes "Agent" the built-in runtime in the chat context bar, which runs the multi-step assistant inside Zotero. Its library permissions are independent from the permission controls for Claude Code and Codex.':
    "插件自带的 Agent。开启后聊天上下文栏中的内置运行时为“Agent”，多步骤助手将完全在 Zotero 内运行。它的文献库权限与 Claude Code 和 Codex 的权限控制彼此独立。",
  Permissions: "权限",
  "Web search": "网页搜索",
  "Runs the Codex CLI as a local app server. Run":
    "以本地 app server 方式运行 Codex CLI。启用前请先运行",
  "before turning it on. Codex controls tool approval through its own permission profile. When enabled, Zotero adds a Codex button to the chat header. Codex and Claude Code can both be enabled; only the selected runtime is active.":
    "。Codex 通过自己的权限配置控制工具审批。启用后，Zotero 会在聊天标题栏添加 Codex 按钮。Codex 和 Claude Code 可以同时启用；只有所选的运行时会生效。",
  "Permission profile": "权限配置",
  "The profile comes from Codex's own configuration. Change it in Codex; Zotero reads it so you can see what the runtime is allowed to do.":
    "该配置来自 Codex 自身的配置文件。请在 Codex 中修改；Zotero 只是读取它，让你看到该运行时被允许做什么。",
  Advanced: "高级",
  "Codex CLI path": "Codex CLI 路径",
  "Leave blank to search your PATH.": "留空则从 PATH 中查找。",
  "Codex home folder": "Codex 主目录",
  "Optional absolute path to a Codex home folder":
    "可选，Codex 主目录的绝对路径",
  "Leave blank to use the default (~/.codex). A separate folder needs its own codex login and its own MCP setup.":
    "留空则使用默认目录（~/.codex）。单独的目录需要单独执行 codex login，并单独配置 MCP。",
  "Runs the embedded Claude runtime against your library. When enabled, Zotero adds a Claude Code button to the chat header; you enter Claude Code mode from there, not from settings. Codex and Claude Code can both be enabled; only the selected runtime is active.":
    "在你的文献库上运行内嵌的 Claude 运行时。启用后，Zotero 会在聊天标题栏添加 Claude Code 按钮；你从那里进入 Claude Code 模式，而不是在设置中切换。Codex 和 Claude Code 可以同时启用；只有所选的运行时会生效。",
  "Default model": "默认模型",
  "Default reasoning": "默认推理",
  "The mode comes from your Claude Code settings. Change it in Claude Code; Zotero reads it so you can see what the runtime is allowed to do.":
    "该模式来自你的 Claude Code 设置。请在 Claude Code 中修改；Zotero 只是读取它，让你看到该运行时被允许做什么。",
  Conversation: "对话",
  Streaming: "流式输出",
  "Show answers as they stream": "边生成边显示回答",
  "Shows Claude answers chunk by chunk while they stream, instead of waiting until the final answer is assembled.":
    "流式输出时逐块显示 Claude 回答，而不是等最终回答组装完成后再显示。",
  "Auto-compact": "自动压缩",
  "Compact long conversations automatically": "自动压缩较长的对话",
  Sends: "会发送",
  "before a new Claude turn once context usage crosses this threshold.":
    "，时机是上下文用量超过此阈值后、新的 Claude 回合开始之前。",
  "Zotero sends Claude requests to this local bridge service. Only change it if you run the bridge yourself.":
    "Zotero 会把 Claude 请求发送到这个本地 bridge 服务。只有你自己运行 bridge 时才需要修改。",
  "Where Claude loads its settings from. Most users should keep":
    "Claude 从哪里加载设置。大多数用户应保持",
  ", which loads user + project + local with priority local > project > user.":
    "，即加载用户 + 项目 + 本地配置，优先级为本地 > 项目 > 用户。",
  "loads just your machine-wide Claude settings;":
    "只加载你机器全局的 Claude 设置；",
  "loads just the Zotero-managed shared and per-conversation settings.":
    "只加载 Zotero 托管的共享设置和单次对话设置。",
  "Trace log": "跟踪日志",
  "Save runtime traces": "保存运行时跟踪",
  "Records Claude runtime traces to a local file for debugging.":
    "将 Claude 运行时跟踪记录到本地文件，便于调试。",
  "Runtime CLAUDE.md": "运行时 CLAUDE.md",
  "This is the text injected between": "此处是注入到以下两段标记之间的文本：",
  ". Existing files are preserved and Update only refreshes that managed block. If you are not already comfortable editing Claude Code project instructions, leave this unchanged.":
    "中。已有文件会保留，点击更新只会刷新该托管块。如果你还不熟悉编辑 Claude Code 项目指令，请保持此项不变。",
  "Shared by every runtime": "所有运行时共用",
  "Notes directory": "笔记目录",
  "A local directory for saving notes as files. Note format and templates are managed through skills — type":
    "用于把笔记保存为文件的本地目录。笔记格式和模板由 skills 管理 — 在聊天中输入",
  Directory: "目录",
  "Default folder": "默认文件夹",
  "Attachments folder": "附件文件夹",
  "Test write access": "测试写入权限",
  "Enable Original Agent": "启用原生 Agent",
  "Enable Codex": "启用 Codex",
  "Enable Claude Code": "启用 Claude Code",

  // ── Agent tab: runtime rows, Codex model catalog, merged MCP panel ──
  "Web search on": "网页搜索已开启",
  "Web search off": "网页搜索未开启",
  Notes: "笔记",
  "Not set": "未设置",
  "%n models available.": "有 %n 个可用模型。",
  "Built in": "内置",
  "Codex CLI": "Codex CLI",
  "Claude Code CLI": "Claude Code CLI",
  Safe: "安全",
  Yolo: "全自动",
  Refresh: "刷新",
  "Loading models…": "正在加载模型…",
  "Customized model": "自定义模型",
  "Models are read from your installed Codex CLI. Choose Customized to enter a model ID by hand.":
    "模型列表读取自你已安装的 Codex CLI。选择“自定义”可手动输入模型 ID。",
  "Reading models…": "正在读取模型…",
  "Could not read models from the Codex CLI. Use Customized to enter one manually.":
    "无法从 Codex CLI 读取模型列表。请选择“自定义”手动输入。",
  "Loading available models…": "正在加载可用模型…",
  "Could not load models. Use Customized to enter one manually.":
    "无法加载模型列表。请选择“自定义”手动输入。",
  "Choose a model reported by Claude Code. Select Customized to enter an alias, exact model ID, or provider-specific value. Per-response output limit: Managed by runtime.":
    "从 Claude Code 报告的模型中选择。选择“自定义”可输入别名、精确的模型 ID 或服务商特定值。单次回复输出上限：由运行时管理。",
  "Zotero MCP": "Zotero MCP",
  "Built-in runtimes": "内置运行时",

  // Notes preferences
  "Notes Directory": "笔记目录",
  "Configure a local directory for saving notes as files. Note format and templates are managed through skills — type":
    "配置用于将笔记保存为文件的本地目录。笔记格式和模板由 skills 管理 — 在聊天中输入",
  "in chat to see available skills, or edit skill files directly.":
    "查看可用 skills，或直接编辑 skill 文件。",
  Nickname: "昵称",
  "e.g., Obsidian, Logseq, My Notes": "例如 Obsidian、Logseq、我的笔记",
  "How you refer to this directory — the agent will recognize it when you mention it":
    "你如何称呼这个目录 — 当你提到它时，Agent 会识别。",
  "Notes Directory Path": "笔记目录路径",
  "Absolute path to the directory where notes are saved as files":
    "用于将笔记保存为文件的目录绝对路径",
  "Folder for images, relative to vault root (e.g., assets, Notes/imgs)":
    "图片文件夹，相对于知识库根目录（例如 assets、Notes/imgs）",
  "Enter a directory path first": "请先输入目录路径",

  // MinerU preference filters
  "Sync existing MinerU caches now": "立即同步已有 MinerU 缓存",
  "Advanced parsing filters": "高级解析过滤器",
  Unlimited: "不限",
  Partial: "部分完成",
  "Partial parsing. Click to resume": "部分解析完成。点击继续",
  "Resume to continue from saved progress.": "恢复以继续已保存的进度。",
  "Custom page limit": "自定义页数上限",
  "Skip files over": "跳过超过",
  pages: "页",
  "Start All, Start Filtered, Start Selected, and auto-parse skip PDFs above this page count.":
    "全部开始、开始筛选项、开始所选和自动解析都会跳过超过该页数的 PDF。",
  "Exclude PDFs by Filename": "按文件名排除 PDF",
  "Comma-separated patterns. Matching filenames are skipped by your rule. Wrap in /slashes/ for regex.":
    "使用逗号分隔多个模式。匹配文件名会按规则跳过。用 /斜杠/ 包裹可表示正则表达式。",

  // ── Usage statistics tab ────────────────────────────────────────────────
  // English pluralises and Chinese does not, so every English arity is its own
  // key and the singular and the plural map to the one Chinese sentence.
  Usage: "用量",
  Overview: "概览",
  "7d": "7 天",
  "30d": "30 天",
  All: "全部",
  Questions: "问题",
  Tokens: "Token",
  Conversations: "对话",
  Activity: "活跃度",
  "Tokens per day": "每日 Token",
  Models: "模型",
  "Papers you asked about most": "提问最多的论文",
  "Heaviest conversations": "Token 消耗最多的对话",
  Less: "少",
  More: "多",
  "Loading usage…": "正在加载用量…",
  "No usage recorded yet": "尚未记录任何用量",
  "Ask a question in paper chat or library chat and this tab will start counting your questions and tokens. Everything stays in your own Zotero database — nothing is sent anywhere.":
    "在论文对话或文献库对话中提问，本标签页就会开始统计你的提问次数和 Token 用量。所有数据都保存在你自己的 Zotero 数据库中 — 不会发送到任何地方。",
  "No questions in the last 7 days. Pick a wider range to see your history.":
    "最近 7 天没有提问。请选择更大的时间范围查看历史。",
  "No questions in the last 30 days. Pick a wider range to see your history.":
    "最近 30 天没有提问。请选择更大的时间范围查看历史。",
  "No questions yet. Pick a wider range to see your history.":
    "尚无提问。请选择更大的时间范围查看历史。",
  "questions · {count} paper": "问题 · {count} 篇论文",
  "questions · {count} papers": "问题 · {count} 篇论文",
  "questions · {count} conversation": "问题 · {count} 个对话",
  "questions · {count} conversations": "问题 · {count} 个对话",
  "in {count} conversation": "分布在 {count} 个对话中",
  "in {count} conversations": "分布在 {count} 个对话中",
  "asked about in this range": "此时间范围内提问过",
  "asked in library chat": "在文献库对话中提出",
  "with a question in this range": "此时间范围内有提问",
  "No model recorded a turn in this range.":
    "此时间范围内没有模型记录任何对话。",
  "No paper chat questions in this range.": "此时间范围内没有论文对话提问。",
  "No library chat questions in this range.":
    "此时间范围内没有文献库对话提问。",
  "Unnamed model": "未命名模型",
  "tokens not reported": "未报告 Token",
  "unknown source": "来源未知",
  "Untitled conversation": "未命名对话",
  "Paper no longer in your library": "论文已不在文献库中",
  "{count} question": "{count} 个问题",
  "{count} questions": "{count} 个问题",
  "{count} paper": "{count} 篇论文",
  "{count} papers": "{count} 篇论文",
  "{tokens} tokens": "{tokens} Token",
  "{tokens} tokens · removed from your library":
    "{tokens} Token · 已从文献库中移除",
  "{tokens} tokens · estimate": "{tokens} Token · 估算值",
  "Tokens not reported": "Token 未报告",
  "No activity": "没有活动",
  "{count} question across {days} active day":
    "{count} 个问题，跨 {days} 个活跃日",
  "{count} question across {days} active days":
    "{count} 个问题，跨 {days} 个活跃日",
  "{count} questions across {days} active day":
    "{count} 个问题，跨 {days} 个活跃日",
  "{count} questions across {days} active days":
    "{count} 个问题，跨 {days} 个活跃日",
  "{count} distinct paper across {days} active day":
    "{count} 篇不同论文，跨 {days} 个活跃日",
  "{count} distinct paper across {days} active days":
    "{count} 篇不同论文，跨 {days} 个活跃日",
  "{count} distinct papers across {days} active day":
    "{count} 篇不同论文，跨 {days} 个活跃日",
  "{count} distinct papers across {days} active days":
    "{count} 篇不同论文，跨 {days} 个活跃日",
  "{prompt} in · {completion} out": "输入 {prompt} · 输出 {completion}",
  "{split} · {count} unreported": "{split} · {count} 条未报告",
  "not reported by the provider": "服务商未报告",
  "no tokens recorded in this range": "此时间范围内没有 Token 记录",
  "no usage in this range": "此时间范围内没有用量",
  "Includes {count} turn from before this tab existed: its tokens are estimated from the stored text.":
    "包含 {count} 轮本标签页出现之前的对话：其 Token 数由已存储的文本估算得出。",
  "Includes {count} turns from before this tab existed: their tokens are estimated from the stored text.":
    "包含 {count} 轮本标签页出现之前的对话：其 Token 数由已存储的文本估算得出。",
  "Export CSV": "导出 CSV",
  "Reset statistics": "重置统计",
  "Export usage statistics": "导出用量统计",
  "Preparing export…": "正在准备导出…",
  "What's new in v{version}": "v{version} 的更新内容",
  "See what's new in v{version}": "查看 v{version} 的更新内容",
  "Update to v{version}": "更新到 v{version}",
  "Updating to v{version}…": "正在更新到 v{version}…",
  "Update failed. Try again.": "更新失败，请重试。",
  "Updated to v{version}": "已更新到 v{version}",
  "From GitHub releases": "来自 GitHub 发布页",
  "Open on GitHub": "在 GitHub 上打开",
  "Close (Esc)": "关闭 (Esc)",
  "What's new": "更新内容",
  Installed: "已安装",
  "Show earlier releases": "显示更早的版本",
  "No release notes yet.": "暂无更新说明。",
  "Loading…": "加载中…",
  "Could not load the release notes. Check your connection, or open them on GitHub.":
    "无法加载更新说明。请检查网络连接，或在 GitHub 上打开。",
  "Update to v{version}?": "更新到 v{version}？",
  Beta: "测试版",
  "Try beta v{version}": "试用测试版 v{version}",
  "Try beta v{version}?": "试用测试版 v{version}？",
  "Betas get new features first and may have bugs. The plugin reloads and this window opens again on the same chat.":
    "测试版会先获得新功能，但可能有问题。插件会重新加载，此窗口将在同一对话上重新打开。",
  "You stay on betas until you turn them off. Then you go back to stable when the next stable version comes out.":
    "在关闭测试版之前，你会一直收到测试版。关闭后，下一个正式版发布时会回到正式版。",
  "What's in this beta": "此测试版的内容",
  "Install beta": "安装测试版",
  "Turn off betas": "关闭测试版",
  "Get beta versions": "获取测试版",
  "Try new features early. Betas may have bugs.":
    "抢先试用新功能。测试版可能有问题。",
  "The plugin reloads. This window closes and opens again on the same chat.":
    "插件会重新加载。此窗口将关闭，并在同一对话上重新打开。",
  "The reply being written now will stop.": "正在生成的回复将会中止。",
  "Not now": "暂不更新",
  Update: "更新",
  "Could not open a save dialog.": "无法打开保存对话框。",
  "Exported {count} row.": "已导出 {count} 行。",
  "Exported {count} rows.": "已导出 {count} 行。",
  "Export failed.": "导出失败。",
  "Could not clear the usage statistics.": "无法清除用量统计。",
  "Reset usage statistics?": "重置用量统计？",
  "Delete usage statistics": "删除用量统计",
  "This deletes the {count} recorded usage row from your local database: every question count and token total in this tab goes back to zero.":
    "这将删除本地数据库中的 {count} 条用量记录：本标签页中的所有提问次数和 Token 总数都将归零。",
  "This deletes all {count} recorded usage rows from your local database: every question count and token total in this tab goes back to zero.":
    "这将删除本地数据库中全部 {count} 条用量记录：本标签页中的所有提问次数和 Token 总数都将归零。",
  "This includes the {count} turn reconstructed from your earlier conversations; it will not be rebuilt.":
    "其中包含根据你以往对话重建的 {count} 轮记录；重置后不会再次重建。",
  "This includes the {count} turns reconstructed from your earlier conversations; they will not be rebuilt.":
    "其中包含根据你以往对话重建的 {count} 轮记录；重置后不会再次重建。",
  "Your conversations, notes and papers are not touched, and this cannot be undone.":
    "你的对话、笔记和论文不会受到影响，此操作无法撤销。",

  // ── Task progress ───────────────────────────────────────────────────────
  "Task progress": "任务进度",
  "Task progress details": "任务进度详情",
  "Show task progress": "显示任务进度",
  "Hide task progress": "隐藏任务进度",
  "Move task progress back to chat": "将任务进度移回对话",
  "Move back to chat": "移回对话",
  "No new reads": "没有新的阅读",
  found: "已找到",
  Cited: "已引用",
  "Answered from earlier reading. No papers were opened again.":
    "根据之前的阅读作答，没有再次打开论文。",
  "Steps and papers the agent works through": "智能体正在进行的步骤和论文",
  "Web pages the agent found in this chat": "智能体在此对话中找到的网页",
  "Opens in the side panel · {key}-click opens your browser":
    "在侧边面板中打开 · {key}-点击在浏览器中打开",
  Back: "返回",
  "Copy link": "复制链接",
  "Open in default browser": "在默认浏览器中打开",
  "What the agent read": "智能体读到的内容",
  "No web pages in this chat yet": "此对话中还没有网页",
  "Question {n}": "问题 {n}",
  "1 page": "1 个网页",
  "{count} pages": "{count} 个网页",
  "{count} opened": "已打开 {count} 个",
  "The agent opened this page": "智能体打开过此网页",
  "The agent only saw this page in search results":
    "智能体只在搜索结果中看到过此网页",
  "This page cannot be shown here.": "此网页无法在这里显示。",
  "The agent did not read this page. It only appears as a link in the answer.":
    "智能体没有读过此网页，它只是回答中的一个链接。",
  "The agent read this whole page.": "智能体读完了整个页面。",
  "The parts of this page the agent read. It did not read the whole page.":
    "智能体读过的本页部分。它没有读完整个页面。",
  "The agent only looked at this page's outline (its headings).":
    "智能体只看了本页的大纲（各级标题）。",
  "The parts of this page the agent got: the passages that matched its question, not the whole page.":
    "智能体从此网页获得的部分：与它的问题相关的段落，而不是整个网页。",
  "The agent only saw this short search result. It did not open the page.":
    "智能体只看到了这段简短的搜索结果，没有打开此网页。",
  "Back to the previous page": "返回上一个网页",
  "Back to Web sources": "返回网页来源",
  "Link copied": "链接已复制",
  "Reads are recorded in Agent mode. This list shows the papers in scope.":
    "阅读记录仅在 Agent 模式下生成。此列表显示范围内的论文。",
  "Reads are recorded in Agent mode.": "阅读记录仅在 Agent 模式下生成。",
  Steps: "步骤",
  "Papers in scope": "范围内的论文",
  "{done}/{total} steps": "{done}/{total} 步",
  "{count} papers in scope": "范围内 {count} 篇论文",
  "{read} of {total} read": "已读 {read}/{total}",
  "Answering…": "正在回答…",
  "{count} cited": "引用 {count}",
  "{count} read in depth": "精读 {count}",
  "{count} found": "检索到 {count}",
  Decision: "决定",
  Excluded: "已排除",
  Deferred: "已搁置",
  "{count} matched": "匹配 {count}",
  "{count} read": "已读 {count}",
  "Preparing the scope…": "正在准备范围…",
  "Whole library": "整个文献库",
  "and {count} more": "以及另外 {count} 篇",
  "and {count} more reads": "以及另外 {count} 次阅读",
  "Question {number}": "第 {number} 个问题",
  "Papers ({count})": "论文（{count}）",
  "Cited in answer": "回答中的引用",
  "In the answer": "回答中",
  "Read, not cited ({count})": "已读但未引用（{count}）",
  "Named in the answer, no passage": "回答中提到，未引用段落",
  "p. {page}": "第 {page} 页",
  "Cited in document": "文档中的引用",
  "Listed in scope; not read for this question.": "在范围内；本问题未阅读。",
  "Matched by title or abstract; text not opened.":
    "按标题或摘要匹配；未打开正文。",
  "Retrieve Library": "检索文献库",
  "Search Library": "搜索文献库",
  "Search Paper": "搜索论文",
  "Query Library": "查询文献库",
  "Read Library": "读取文献库",
  "Read Paper": "阅读论文",
  "Read Attachment": "读取附件",
  "View PDF Pages": "查看 PDF 页面",
  "Title/abstract match": "标题/摘要匹配",
  Abstract: "摘要",
  Outline: "大纲",
  Section: "章节",
  Passage: "段落",
  "Full text": "全文",
  Page: "页面",
  "PDF text": "PDF 文本",
  "No text": "无文本",
  "1 passage": "1 段",
  Summary: "总结",
  "Summary failed": "总结失败",
  // A digest part's block on a paper row: its failure, relevance and stance.
  "{label} failed": "{label}：失败",
  "Directly relevant": "直接相关",
  "Partly relevant": "部分相关",
  "Not relevant": "不相关",
  "Relevance unclear": "相关性不明",
  Supports: "支持",
  Challenges: "质疑",
  Mixed: "立场不一",
  "Stance unclear": "立场不明",
  "{count} passages": "{count} 段",
  outline: "大纲",
  abstract: "摘要",
  listed: "已列出",
  matched: "已匹配",
  skimmed: "已略读",
  read: "已阅读",
  cited: "已引用",
  Starting: "正在开始",
  "In progress": "进行中",
  "Needs input": "需要输入",
  Interrupted: "已中断",
  Completed: "已完成",
  "Completed with exceptions": "已完成（有例外）",
  Blocked: "已阻塞",
  Superseded: "已被取代",
  "Supporting step": "辅助步骤",
  "Needs your decision": "需要你的决定",
  "Partly done": "部分完成",
  "To-do": "待办",
  "To-do list": "待办列表",
  Working: "进行中",
  "{count} step": "{count} 个步骤",
  "{count} steps": "{count} 个步骤",
  "{count} paper read": "已读 {count} 篇论文",
  "{count} papers read": "已读 {count} 篇论文",
  "{count} in scope": "范围内 {count} 篇",
  "{read} of {total} papers read": "已读 {read}/{total} 篇论文",
  "Remove task progress": "移除任务进度",
  "Remove. The Task progress button at the top brings it back.":
    "移除。可通过顶部的任务进度按钮恢复。",
  "Show the to-do list and the paper map": "显示待办列表和论文地图",
  "Show the paper map": "显示论文地图",
  "Task progress in the side panel": "在侧边面板中查看任务进度",
  "No papers are directly in what you added. Papers in subfolders are not included.":
    "你添加的内容中没有直接包含论文。子文件夹中的论文不计入。",
  "Paper map": "论文地图",
  "Find a paper": "查找论文",
  "Close the search": "关闭搜索",
  "None found": "未找到",
  Waiting: "等待中",
  "Not read": "未读",
  "Reading now": "正在阅读",
  Read: "已读",
  "Checked in detail": "已详细查看",
  "Left out": "已排除",
  "Not readable": "无法读取",
  "Being read now.": "正在阅读。",
  "Not read yet.": "尚未阅读。",
  "Not read yet. Its details appear once the paper is read.":
    "尚未阅读。读完这篇论文后会显示详情。",
  "Drag to resize": "拖动以调整大小",
  "Resize the paper card": "调整论文卡片大小",
  "Show in answer": "在回答中显示",
  "{done} of {total} done": "已完成 {done}/{total}",
  "{count} not done": "{count} 项未完成",
  "{done} of {total}": "{done}/{total}",
  // A part's reason line: papers it left out, or the part that replaced it.
  "Excluded: {reason}": "已排除：{reason}",
  "Replaced: {reason}": "已替换：{reason}",
  Replaced: "已替换",
  "Say “continue” to resume.": "回复“继续”即可恢复。",
  // The reasons the host writes into a run's outcome ledger (OUTCOME_REASONS).
  "A skipped, blocked, or cancelled task needs the reason.":
    "跳过、阻塞或取消的任务需要说明原因。",
  "The change could not be verified; check the current state before retrying.":
    "无法验证此更改；请先检查当前状态再重试。",
  "You declined this change.": "你拒绝了此更改。",
  "Not applied": "未应用",
  "Not done before the answer.": "回答前未完成。",
  "The change was not applied.": "此更改未应用。",
  "No readable text": "无可读文本",
  // Why a host paper digest failed (DIGEST_FAILURE_REASONS).
  "The model did not return a usable result": "模型未返回可用的结果",
  "The model returned an empty answer": "模型返回的回答为空",
  "The model call timed out": "模型调用超时",
  "The model call failed": "模型调用失败",
  "No model is configured for paper analysis": "未配置用于分析论文的模型",
  "The model has no safe reasoning setting for paper analysis":
    "分析论文的模型没有可安全使用的推理设置",
  "Too little text to analyze": "文本太少，无法分析",
  "The analysis could not be prepared": "无法准备分析",
  "The reader could not choose the named sections":
    "阅读模型未能选出指定的章节",
  "No notes": "没有笔记",
  // A scoped read that found nothing the scope names (readScope.ts).
  "No abstract in the Zotero record or the PDF":
    "Zotero 条目和 PDF 中都没有摘要",
  "None of the named sections were found": "未找到指定的章节",
  "None of the named pages have text": "指定的页面没有文本",
  // How much of a paper a digest read (Task progress, beside its heading).
  Full: "全文",
  Part: "部分",
  Sections: "章节",
  Pages: "页面",
  "pages {range}": "第 {range} 页",
  "page {range}": "第 {range} 页",
  Record: "条目",
  // The same reasons as rows saved before schema 2 name them.
  "The model did not return a usable summary": "模型未返回可用的总结",
  "The model returned an empty summary": "模型返回的总结为空",
  "The summary call timed out": "生成总结超时",
  "The summary call failed": "生成总结失败",
  "No model is configured for summaries": "未配置用于生成总结的模型",
  "The summary model has no safe reasoning setting":
    "生成总结的模型没有可安全使用的推理设置",
  "Too little text to summarize": "文本太少，无法生成总结",
  "Not a paper": "不是论文",
  "The paper text could not be read": "无法读取论文正文",
  "The summary could not be prepared": "无法准备总结",
  "Not covered by the delivered content": "交付的内容未涵盖",
  Done: "完成",
  "Done when:": "完成条件：",
  Revision: "修订",
  "Required task completion": "必需任务完成度",
  "1 paper in scope": "范围内 1 篇论文",
  "1 excluded": "已排除 1 篇",
  "{count} excluded": "已排除 {count} 篇",
  "Remove from this task": "从本任务中移除",
  "Remove from scope": "移出范围",
  "Removed from scope": "已移出范围",
  Source: "原文",
  "Open this passage in the paper": "在论文中打开这段内容",
  "Locating this passage…": "正在定位这段内容…",
  "Jumped to the passage (page {page})": "已跳转到这段内容（第 {page} 页）",
  "Opened page {page}; couldn't highlight this passage":
    "已打开第 {page} 页；无法高亮这段内容",
  "Couldn't find this passage in the PDF; opened page {page}":
    "在 PDF 中找不到这段内容；已打开第 {page} 页",
  "Couldn't find this passage in the PDF; opened the paper":
    "在 PDF 中找不到这段内容；已打开论文",
  "Opened page {page}": "已打开第 {page} 页",
  "No PDF for this paper": "这篇论文没有 PDF",
  "This paper has no file to read": "这篇论文没有可读取的文件",
  "Could not open the paper.": "无法打开论文。",
  "Opened the paper": "已打开论文",
  "Couldn't find that sentence in the answer; showing the answer":
    "在回答中找不到这句话，已显示该回答",
  "Couldn't find that sentence in the chat": "在对话中找不到这句话",
  "Showing the quoted text in the answer": "已在回答中显示引用的文字",
  "Couldn't find the quoted text in the chat": "在对话中找不到引用的文字",

  // ── Language setting ────────────────────────────────────────────────────
  Language: "语言",
  "Auto (follow Zotero)": "自动（跟随 Zotero）",
  "Restart Zotero to apply language change.": "重启 Zotero 以应用语言更改。",
  // ── Selection prompt ────────────────────────────────────────────────────
  Quote: "引用",
  "Ask about this selection…": "就这段选中文字提问…",
  "Selected text is no longer in the context": "选中文字已不在上下文中",
  "Selected text already included": "选中文字已包含",
  "Selected text": "选中文字",
  "Your question": "你的问题",
  "Enter to add · ⌘Enter to send · Shift+Enter for a new line · Esc to close":
    "Enter 添加 · ⌘Enter 发送 · Shift+Enter 换行 · Esc 关闭",
  "Enter to add · Ctrl+Enter to send · Shift+Enter for a new line · Esc to close":
    "Enter 添加 · Ctrl+Enter 发送 · Shift+Enter 换行 · Esc 关闭",
  Add: "添加",
  "Question attached to the selected text": "问题已附加到选中文字",
  // Inline Ask card in the reader.
  "Inline Ask": "划词提问",
  "Ask about the selected text here": "在这里就选中文字提问",
  "Ask about the selection": "就选中文字提问",
  "Ask a follow-up": "继续追问",
  "{send} to send · {newline} for a new line · Esc to close":
    "{send} 发送 · {newline} 换行 · Esc 关闭",
  "Reading the selection…": "正在阅读选中文字…",
  // The line under the composer while an answer runs.
  "Preparing…": "正在准备…",
  "Reading {title}": "正在阅读 {title}",
  "Reading 1 paper": "正在阅读 1 篇论文",
  "Reading {count} papers": "正在阅读 {count} 篇论文",
  "Read the full text": "已读取全文",
  "Read only part of the text": "仅读取了部分文本",
  "No paper open. Type / to add papers.": "未打开论文。输入 / 添加论文。",
  "Using skill: {skill}": "正在使用技能：{skill}",
  "Approval needed": "需要你的批准",
  "Retrying {attempt} of {limit}": "正在重试（{attempt}/{limit}）",
  "Failed. See the chat.": "失败，详情见对话。",
  Discard: "丢弃",
  "Continue in sidebar": "在侧边栏中继续",
  "Save as annotation": "保存为注释",
  "Reasoning effort": "推理强度",
  "Inline Ask needs an API model.": "划词提问需要一个 API 模型。",
  Explain: "解释",
  "Define terms": "术语释义",
  Translate: "翻译",
  "Explain this passage in plain language, using the context of the paper.":
    "结合论文的上下文，用通俗的语言解释这段文字。",
  "Define the technical terms in this passage.": "解释这段文字中的专业术语。",
  "Translate this passage into English.": "把这段文字翻译成中文。",
  // Inline Ask: Save as annotation.
  Yellow: "黄色",
  Red: "红色",
  Green: "绿色",
  Blue: "蓝色",
  Purple: "紫色",
  Magenta: "洋红色",
  Orange: "橙色",
  Gray: "灰色",
  Color: "颜色",
  "Page {label}": "第 {label} 页",
  "Add comment": "添加评论",
  "Save as annotation works in PDF readers only.":
    "只有在 PDF 阅读器中才能保存为注释。",
  "This PDF is in the trash.": "此 PDF 在回收站中。",
  "This library is read-only.": "此文库为只读。",
  "This selection continues on the next page. Highlight it from Zotero's popup instead.":
    "此选区延续到下一页。请改用 Zotero 的弹出菜单添加高亮。",
  "Zotero gave no position for this selection. Select it again.":
    "Zotero 没有提供此选区的位置。请重新选择。",
  "Zotero could not find the paper for this PDF.":
    "Zotero 找不到此 PDF 对应的文献。",
  "The annotation could not be saved.": "无法保存注释。",
  "Zotero did not confirm the saved annotation.": "Zotero 未确认已保存的注释。",
  // Inline Ask: Continue in sidebar.
  "The sidebar is answering. Try again when it finishes.":
    "侧边栏正在回答。请在回答结束后重试。",
  "Continue in sidebar does not work in WebChat mode.":
    "WebChat 模式下无法在侧边栏中继续。",
  "The conversation could not be saved to the sidebar.":
    "无法将对话保存到侧边栏。",
  "The sidebar chat for this PDF is not available. Open it and try again.":
    "此 PDF 的侧边栏对话不可用。请打开它后重试。",
  // Inline Ask: editable prompts, model and effort menus, sidebar handover.
  Edit: "编辑",
  Delete: "删除",
  "Prompt, sent with the selected text": "提示词，与选中文字一起发送",
  "Claude Code runs only in the sidebar. Inline Ask uses an API model from this list.":
    "Claude Code 只在侧边栏中运行。划词提问使用此列表中的 API 模型。",
  "WebChat runs only in the sidebar. Inline Ask uses an API model from this list.":
    "WebChat 只在侧边栏中运行。划词提问使用此列表中的 API 模型。",
  "Antigravity runs only in the sidebar. Inline Ask uses an API model from this list.":
    "Antigravity 只在侧边栏中运行。划词提问使用此列表中的 API 模型。",
  "Quote selected text": "引用选中文字",
  "Quote in side chat": "在侧边对话中引用",
  "Quote selected text in a side chat": "在侧边对话中引用选中文字",
  "Show all of the selected text": "显示全部选中文字",
  "Show less of the selected text": "收起选中文字",
  // Inline Ask: quote part of an answer into the follow-up.
  "About this part of your answer:": "关于你回答中的这一部分：",
  "Explain this part of your answer.": "解释你回答中的这一部分。",
  "Remove quote": "移除引用",
  // Side panel items, Miscellaneous tab, HTML preview.
  "Move to side panel": "移到侧边面板",
  "Wrap long lines": "长行自动换行",
  "Copy code": "复制代码",
  "Show all {count} lines": "显示全部 {count} 行",
  "Show fewer lines": "收起",
  "Show code": "显示代码",
  "Hide code": "隐藏代码",
  "Copy SVG": "复制 SVG",
  "Copy HTML": "复制 HTML",
  "Save as image": "另存为图片",
  "Copy image": "复制图片",
  "This figure's image is no longer available.": "此图的图像已不可用。",
  "Finding this figure in the paper…": "正在论文中查找此图…",
  "This figure appears once the paper's PDF is on this computer.":
    "论文的 PDF 下载到这台电脑后即会显示此图。",
  "This figure could not be found in the paper on this computer.":
    "在这台电脑上的论文中找不到此图。",
  "Save image": "保存图片",
  "Go to page": "转到页面",
  "Copy table": "复制表格",
  "Full table": "完整表格",
  "Save as CSV": "另存为 CSV",
  "Save as HTML": "另存为 HTML",
  "Saved to {folder}": "已保存到 {folder}",
  "Copy LaTeX": "复制 LaTeX",
  "Show the whole page": "显示整个页面",
  "in progress…": "正在绘制…",
  "stopped before it finished": "未完成即停止",
  "Show less": "收起",
  Drawing: "绘图",
  "Mermaid diagram": "Mermaid 图表",
  "Back to Miscellaneous": "返回杂项",
  "Back to History": "返回历史记录",
  "HTML page": "HTML 页面",
  Code: "代码",
  Table: "表格",
  Equation: "公式",
  "Open in larger view": "在大窗口中打开",
  "Compare passages": "对比原文",
  "Figure panels": "分图",
  "Whole figure": "完整图",
  "Add {tags}": "添加 {tags}",
  "Already tagged": "已有标签",
  "No change": "无更改",
  "Source passage": "原文段落",
  Plan: "计划",
  Document: "文档",
  "Paper figure": "论文图片",
  Diagram: "图表",
  HTML: "HTML",
  "Runs in a safe box: no internet, no access to Zotero":
    "在安全沙箱中运行：无法联网，也无法访问 Zotero",
  Copied: "已复制",
  "Could not save the note": "无法保存笔记",
  "Run again": "重新运行",
  "Ran again": "已重新运行",
  // Files the agent saved to disk.
  File: "文件",
  "Supported files": "支持的文件",
  "Could not open the selected files.": "无法打开所选文件。",
  "Open file…": "打开文件…",
  "Cannot preview {files}": "无法预览 {files}",
  "Show in folder": "在文件夹中显示",
  "More actions": "更多操作",
  "Chat options": "对话选项",
  "Web page": "网页",
  "Markdown note": "Markdown 笔记",
  Picture: "图片",
  PDF: "PDF",
  "Word document": "Word 文档",
  "{type} file": "{type} 文件",
  "opens in default app": "用默认应用打开",
  "Moved or deleted": "已移动或删除",
  "Open in side panel": "在侧边栏中打开",
  "Open full view": "打开完整视图",
  "Open in default app": "用默认应用打开",
  "Show in Finder": "在访达中显示",
  "Copy file path": "复制文件路径",
  "Copy where it was": "复制原位置",
  "This file is no longer there. It may have been moved, renamed, or deleted.":
    "此文件已不在原处，可能已被移动、重命名或删除。",
  "This kind of file can't be shown here. Use Show in folder.":
    "此类文件无法在这里显示，请使用“在文件夹中显示”。",
  "This file is too big to show here. Use Show in folder.":
    "此文件太大，无法在这里显示，请使用“在文件夹中显示”。",
  "This file could not be read.": "无法读取此文件。",
  "Load again from disk": "从磁盘重新载入",
  "Loaded again": "已重新载入",
  // Settings > Saved files.
  "Left over: its paper was deleted": "残留：对应文献已删除",
  "Its paper is in the trash": "对应文献在回收站中",
  Paper: "文献",
  "Not made by the plugin": "并非插件创建",
  "Files already saved stay where they are; new files go here.":
    "已保存的文件保留在原处；新文件保存到这里。",
  "Default:": "默认：",
  "Enter a full folder path, such as /Users/me/Documents/LLM files.":
    "请输入完整的文件夹路径，例如 /Users/me/Documents/LLM files。",
  "No saved files yet.": "还没有保存的文件。",
  folders: "个文件夹",
  file: "个文件",
  files: "个文件",
  "Checking…": "正在检查…",
  "Delete the selected folders and every file in them? This cannot be undone.":
    "删除所选文件夹及其中的所有文件？此操作无法撤销。",
  "Could not delete:": "无法删除：",
  "Show in chat": "在对话中显示",
  "Smaller text": "缩小文字",
  "Larger text": "放大文字",
  "Open in its own window": "在单独窗口中打开",
  "The document window could not be opened": "无法打开文档窗口",
  "The source message is not in the main chat now.":
    "来源消息当前不在主对话中。",
  "Saved as note": "已保存为笔记",
  "Note already saved": "笔记已保存过",
  Miscellaneous: "杂项",
  "View what the model made in these chats": "查看模型在这些对话中生成的内容",
  "Made for this paper": "为这篇论文生成的内容",
  "Made in library chats": "文库对话中生成的内容",
  "Nothing made for this paper yet": "还没有为这篇论文生成内容",
  "Nothing made in library chats yet": "文库对话中还没有生成内容",
  "This chat": "此对话",
  "Go to chat": "前往对话",
  "Go to the chat it came from": "前往它所在的对话",
  "open now": "当前打开",
  "Looking through the other chats...": "正在查看其他对话…",
  "Open HTML preview viewer": "打开 HTML 预览查看器",
  "HTML preview": "HTML 预览",
  "HTML preview viewer controls": "HTML 预览查看器控件",
  "Close HTML preview viewer": "关闭 HTML 预览查看器",
  "Preview stopped: the page tried to leave.":
    "预览已停止：该页面试图跳转离开。",
  "Not linked to the PDF reader": "未与 PDF 阅读器关联",
  "This chat keeps its own context. Switching PDF tabs in Zotero does not change it.":
    "此对话保留自己的上下文。在 Zotero 中切换 PDF 标签页不会改变它。",
  "Show in library": "在文献库中显示",
  "Open in New Window": "在新窗口中打开",
  "Open in main window": "在主窗口中打开",
  "A local MCP server that lets AI agents read your library and, where you allow it, change it. Zotero checks every change, keeps recovery data, and verifies the result.":
    "一个本地 MCP 服务器，让 AI agent 读取你的文献库，并在你允许时修改它。Zotero 会检查每一处修改、保留恢复数据并验证结果。",
  "Other AI apps": "其他 AI 应用",
  "Saved.": "已保存。",
  "Connect an app such as Cursor, Claude Code in a terminal, or AnythingLLM. Paste the copied settings into the app's MCP configuration. Anyone with this token can use the tools allowed below.":
    "连接 Cursor、终端中的 Claude Code 或 AnythingLLM 等应用。把复制的设置粘贴到该应用的 MCP 配置中。任何持有此 Token 的人都能使用下面允许的工具。",
  "Settings format": "设置格式",
  "Copy settings": "复制设置",
  "Access token": "访问 Token",
  "Regenerate token…": "重新生成 Token…",
  "Disconnect every app using the current token?":
    "断开所有使用当前 Token 的应用？",
  Regenerate: "重新生成",
  "A new token disconnects every outside app that uses the old one. Built-in runtimes pick up the new token on their next turn.":
    "新 Token 会断开所有仍在使用旧 Token 的外部应用。内置运行时会在下一轮自动使用新 Token。",
  "What other apps can do": "其他应用可以做什么",
  "Search and read your library": "搜索和阅读你的文献库",
  "Search items, read PDFs and attachments, format citations.":
    "搜索条目、阅读 PDF 和附件、格式化引用。",
  "Search outside literature": "检索库外文献",
  "Look up papers that are not in your library.": "查找不在你文献库中的论文。",
  "Change your library and files": "修改你的文献库和文件",
  "Edit items, write notes, import, tag, move, delete, run commands and scripts. The app's own approval prompts are the only check before a change.":
    "编辑条目、写笔记、导入、加标签、移动、删除、运行命令和脚本。修改前唯一的确认来自该应用自己的审批提示。",
  "Agent extras": "Agent 附加工具",
  "Planning, skills, paper digests and opening reader tabs. Most apps don't need these.":
    "规划、技能、论文摘要和打开阅读器标签页。大多数应用不需要这些。",
  "Other apps can now change your library. Zotero keeps undo data for each change.":
    "其他应用现在可以修改你的文献库。Zotero 会为每次修改保留撤销数据。",
  "Other apps can no longer change your library.":
    "其他应用已不能修改你的文献库。",
  "Settings copied. Paste them into your app's MCP configuration.":
    "设置已复制。请粘贴到应用的 MCP 配置中。",
  "New token made. Copy the settings again for each app.":
    "已生成新 Token。请为每个应用重新复制设置。",
  // Multi-device sync
  "{title} (branch)": "{title}（分支）",
  "just now": "刚刚",
  "1 minute ago": "1 分钟前",
  "minutes ago": "分钟前",
  "1 hour ago": "1 小时前",
  "hours ago": "小时前",
  "Zotero sync is not set up": "Zotero 同步尚未设置",
  Paused: "已暂停",
  Problem: "问题",
  "sync did not finish": "同步未完成",
  "Waiting for Zotero to sync (automatic sync is off)":
    "等待 Zotero 同步（自动同步已关闭）",
  "Waiting for Zotero to upload": "等待 Zotero 上传",
  "On: MinerU results only": "已开启：仅 MinerU 结果",
  "On: nothing chosen to sync": "已开启：未选择同步内容",
  Synced: "已同步",
  synced: "已同步",
  "Preparing MinerU results for sync": "正在准备同步 MinerU 结果",
  checked: "已检查",
  prepared: "已准备",
  "MinerU results ready to sync": "MinerU 结果已可同步",
  "already up to date": "已是最新",
  failed: "失败",
  "Could not prepare MinerU results": "无法准备 MinerU 结果",
  "Synced MinerU files are Zotero attachment items next to each PDF. Syncing MinerU results will be turned off, then those files will be deleted. Zotero may show sync conflicts while it syncs these deletions. If that happens, choose the local/deleted version to remove already-uploaded files from Zotero sync. The MinerU results on this computer are kept.":
    "已同步的 MinerU 文件是每个 PDF 旁的 Zotero 附件条目。将先关闭 MinerU 结果同步，再删除这些文件。Zotero 同步这些删除时可能出现同步冲突；如果出现，请选择本地/已删除的版本，以便从 Zotero 同步中移除已上传的文件。本机上的 MinerU 结果会保留。",
  "Turn off and delete": "关闭并删除",
  "Delete synced MinerU files?": "删除已同步的 MinerU 文件？",
  "Keep your chats, skills, memory and settings the same on all your computers, using Zotero's own sync.":
    "借助 Zotero 自带的同步，让你所有电脑上的对话、技能、记忆和设置保持一致。",
  "Sync across computers": "跨电脑同步",
  "Sync uses Zotero's own sync. Sign in to Zotero sync and tick":
    "同步使用 Zotero 自带的同步。请登录 Zotero 同步并勾选",
  "Sync attachment files in My Library": "同步“我的文库”中的附件文件",
  ", then come back.": "，然后回到这里。",
  "Open Zotero sync settings": "打开 Zotero 同步设置",
  "Your chats, skills, memory and settings will then follow you to every computer where you use Zotero. Nothing is sent anywhere else.":
    "之后，你的对话、技能、记忆和设置会出现在你使用 Zotero 的每台电脑上。不会发送到其他任何地方。",
  "What to sync": "同步内容",
  "Chats, skills, memory and settings": "对话、技能、记忆和设置",
  "Includes chats about group-library papers. Only you can see them.":
    "包括关于群组文库论文的对话。只有你能看到。",
  "MinerU parsed papers": "MinerU 解析的论文",
  "MinerU parsed papers (full text and figures)":
    "MinerU 解析的论文（全文和图片）",
  "Saved next to each PDF, so a paper parsed on one computer is ready on the others.":
    "保存在每个 PDF 旁，一台电脑上解析的论文在其他电脑上也能直接使用。",
  "API keys": "API 密钥",
  "Keys are stored in your Zotero storage or WebDAV, next to your PDFs. Anyone who can open those files can read them. Turning this off stops future copies; keys already copied stay until you change them at the provider.":
    "密钥保存在你的 Zotero 存储或 WebDAV 中，与 PDF 放在一起。能打开这些文件的人都能读取它们。关闭此项会停止之后的复制；已复制的密钥会保留，直到你在服务商处更换。",
  "Always stays on this computer: program paths and local servers, permission modes, sign-ins (Codex, Claude Code, Copilot, web chat), caches and the search index.":
    "始终只留在本机：程序路径和本地服务、权限模式、登录信息（Codex、Claude Code、Copilot、网页聊天）、缓存和搜索索引。",
  'Turn on to keep chats, skills, memory and settings the same on every computer where you use Zotero. It adds one "LLM for Zotero sync" collection to My Library and changes nothing else.':
    "开启后，你使用 Zotero 的每台电脑上的对话、技能、记忆和设置都会保持一致。它会在“我的文库”中添加一个“LLM for Zotero sync”分类，不改动其他任何内容。",
  "This Zotero profile was copied from another computer, so it now syncs as a computer of its own":
    "此 Zotero 配置是从另一台电脑复制来的，因此现在作为一台独立的电脑同步",
  "This computer's sync data was moved to the Zotero trash, so sync is paused. Nothing has been deleted from your chats.":
    "本机的同步数据被移到了 Zotero 回收站，因此同步已暂停。你的对话没有被删除任何内容。",
  "Restore it": "恢复",
  "Turn off sync": "关闭同步",
  "Zotero is now signed in to a different Zotero account than when sync last ran, so sync is paused. Nothing has been changed.":
    "Zotero 现在登录的账户与上次同步时不同，因此同步已暂停。没有改动任何内容。",
  "Sync with this account": "使用此账户同步",
  "This computer used a newer version of LLM for Zotero, so sync is paused. Update the plugin to keep syncing. Nothing has been changed.":
    "这台电脑曾使用更新版本的 LLM for Zotero，因此同步已暂停。请更新插件以继续同步。没有改动任何内容。",
  "Sync did not finish.": "同步未完成。",
  "Nothing on this computer was lost. Press Sync now to try again.":
    "本机没有丢失任何内容。请点击“立即同步”重试。",
  "Sync now": "立即同步",
  "On, last sync failed": "已开启，上次同步失败",
  "Last sync failed": "上次同步失败",
  "Try again": "重试",
  "{count} computers · this one is": "{count} 台电脑 · 本机为",
  "Nothing on this computer was lost.": "本机没有丢失任何内容。",
  "Full text and figures, saved next to each PDF.":
    "全文和图片，保存在每个 PDF 旁。",
  "Off: keys stay on this computer.": "关闭：密钥只保留在本机。",
  "More: what stays on this computer, backups, MinerU files":
    "更多：只留在本机的内容、备份、MinerU 文件",
  "More: what stays on this computer": "更多：只留在本机的内容",
  "not synced for {days} days": "已有 {days} 天未同步",
  "Restore a backup…": "恢复备份…",
  "Delete synced MinerU files…": "删除已同步的 MinerU 文件…",
  Computers: "电脑",
  "This computer": "本机",
  "can't be read": "无法读取",
  "last synced": "上次同步于",
  "Move the sync files of": "将",
  "to the Zotero trash? If that computer is still in use, it will pause and offer to put them back.":
    "的同步文件移到 Zotero 回收站？如果那台电脑仍在使用，它会暂停同步并提供恢复选项。",
  "Move to trash": "移到回收站",
  "was moved to the Zotero trash.": "已移到 Zotero 回收站。",
  "Waiting for Zotero's first sync…": "正在等待 Zotero 首次同步…",
  "Your library is still downloading. Sync starts by itself when Zotero finishes.":
    "你的文库仍在下载。Zotero 完成后，同步会自动开始。",
  "No other computer yet. Turn on sync in LLM for Zotero on your other computers, signed in to the same Zotero account.":
    "还没有其他电脑。请在其他电脑的 LLM for Zotero 中开启同步，并登录同一个 Zotero 账户。",
  "Before sync replaces anything on this computer, it keeps a copy here. Restoring one puts that content back, and keeps a copy of what it replaces.":
    "同步替换本机任何内容之前，都会在这里保留一份副本。恢复副本会放回当时的内容，并保留被替换内容的副本。",
  "No backups yet.": "还没有备份。",
  Restore: "恢复",
  "Restore this backup?": "恢复此备份？",
  "The content saved in this backup replaces the current content on this computer, and the next sync sends it to your other computers. A copy of the current content is kept first.":
    "此备份中保存的内容将替换本机当前的内容，下次同步时会发送到你的其他电脑。替换前会先保留当前内容的副本。",
  "Backup restored.": "备份已恢复。",
  "Deleting synced MinerU files…": "正在删除已同步的 MinerU 文件…",
  "Deleted synced MinerU files": "已删除已同步的 MinerU 文件",
  "Could not delete synced MinerU files": "无法删除已同步的 MinerU 文件",
  "MinerU results sync with your other plugin data":
    "MinerU 结果与插件的其他数据一起同步",
  "MinerU results stay on this computer": "MinerU 结果只保存在本机",
  'Data from "{name}" found': "发现来自“{name}”的数据",
  "Chats, skills, memory and settings from your other computer are in your Zotero library. Sync this computer too?":
    "你另一台电脑上的对话、技能、记忆和设置已在你的 Zotero 文库中。本机也要同步吗？",
  "Sync this computer": "同步本机",
  "Don't sync": "不同步",
  "Also sync API keys": "同时同步 API 密钥",
  "Stored in your Zotero storage or WebDAV, next to your PDFs.":
    "保存在你的 Zotero 存储或 WebDAV 中，与 PDF 放在一起。",
  "Sync is on.": "同步已开启。",
  "API keys sync too.": "API 密钥也会同步。",
  "API keys stay on this computer.": "API 密钥只保留在本机。",
  "You can change what syncs in the Sync settings.":
    "你可以在同步设置中更改同步的内容。",
  "Sync is on. You can change what syncs in the Sync settings.":
    "同步已开启。你可以在同步设置中更改同步内容。",
  "Open sync settings": "打开同步设置",
  From: "来自",
  "another computer": "另一台电脑",
  "Deleted on {computer}, but it was continued afterwards.":
    "已在{computer}上删除，但之后又继续了这个对话。",
  "this computer": "本机",
  Keep: "保留",
};

// ── Runtime state ────────────────────────────────────────────────────────────

let currentLocale: string = "auto";

/**
 * Initialize i18n — call once at plugin startup.
 */
export function initI18n(): void {
  try {
    const pref = Zotero.Prefs.get(
      "extensions.zotero.llmforzotero.locale",
      true,
    );
    currentLocale = typeof pref === "string" ? pref : "auto";
  } catch {
    currentLocale = "auto";
  }
}

function getEffectiveLocale(): string {
  if (currentLocale !== "auto") return currentLocale;
  try {
    return (Zotero as unknown as { locale?: string }).locale || "en-US";
  } catch {
    return "en-US";
  }
}

/** True when the plugin's effective UI locale is Chinese. */
export function isChineseLocale(): boolean {
  return getEffectiveLocale().startsWith("zh");
}

/**
 * Translate an English UI string.
 *
 * - When locale is Chinese: look up the zhCN map; fall back to the English
 *   string if no translation exists.
 * - When locale is English (or anything else): return the English string as-is.
 *
 * Usage:  `button.textContent = t("Start All");`
 */
export function t(en: string): string {
  if (isChineseLocale()) {
    return zhCN[en] ?? en;
  }
  return en;
}

type StartPageIcon =
  | "cursor"
  | "frame"
  | "mention"
  | "note"
  | "chip"
  | "search"
  | "markdown"
  | "folder"
  | "pen"
  | "diff"
  | "papers"
  | "plug"
  | "globe"
  | "eye"
  | "dot";

const START_PAGE_ICON_PATHS: Record<StartPageIcon, string> = {
  cursor: '<path d="M9 4h6M9 20h6M12 4v16"/>',
  frame:
    '<rect x="3.5" y="5" width="17" height="14" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="M4 17l5-4.5 4 3.5 3-2.5 4 3.5"/>',
  mention:
    '<circle cx="12" cy="12" r="3.5"/><path d="M15.5 12v1.5a2.5 2.5 0 0 0 5 0V12a8.5 8.5 0 1 0-3.4 6.8"/>',
  note: '<path d="M6 3.5h8l4 4v13H6z"/><path d="M14 3.5v4h4M9 12h6M9 16h6"/>',
  chip: '<rect x="3" y="7.5" width="18" height="9" rx="4.5"/><path d="M8 12h8"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
  markdown:
    '<path d="M12 6.5c-2-1.5-4.5-2-8-2v13c3.5 0 6 .5 8 2 2-1.5 4.5-2 8-2v-13c-3.5 0-6 .5-8 2zM12 6.5v13"/>',
  folder:
    '<path d="M3.5 7A1.5 1.5 0 0 1 5 5.5h4l2 2.5h8a1.5 1.5 0 0 1 1.5 1.5V17a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 17z"/>',
  pen: '<path d="M4 20l1-4L16.5 4.5a2 2 0 0 1 3 3L8 19z"/>',
  diff: '<path d="M6 8h12M12 4v8M6 18h12"/>',
  papers:
    '<rect x="5" y="3.5" width="10" height="13" rx="1.5"/><path d="M9 20.5h8a2 2 0 0 0 2-2V8"/>',
  plug: '<path d="M9 3.5v5M15 3.5v5M6.5 8.5h11v3a5.5 5.5 0 0 1-11 0zM12 17v3.5"/>',
  globe:
    '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.5 3.5 5.5 3.5 8.5s-1 6-3.5 8.5c-2.5-2.5-3.5-5.5-3.5-8.5s1-6 3.5-8.5z"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  dot: '<circle cx="12" cy="12" r="4"/>',
};

interface StartPageTip {
  icon: StartPageIcon;
  text: string;
  /** Click action, run by chat.ts; a tip without one is a plain row. */
  action?: string;
  /** Domain for "open-site"; read by the handler as data, never as script. */
  domain?: string;
}

function escapeStartPageHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Title markup for the start pages: one span per letter, so the title can
 * play a hover wave. Spaces stay plain text so the title can still wrap.
 */
export function getStartPageTitleHtml(title: string): string {
  return Array.from(title)
    .map((char, index) =>
      char === " "
        ? " "
        : `<span class="llm-start-page-letter" style="--i:${index}" aria-hidden="true">${escapeStartPageHtml(char)}</span>`,
    )
    .join("");
}

/**
 * Builds one start page: the title, a subtitle, and the tips list. Tip text
 * stays here so it is translated; chat.ts wires the tip actions.
 */
function buildStartPageHtml(
  rootClass: string,
  title: string,
  subtitle: string,
  tips: StartPageTip[],
): string {
  const arrow =
    '<svg class="llm-start-page-tip-arrow" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
  const tipItems = tips
    .map((tip) => {
      const icon = `<svg class="llm-start-page-tip-icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${START_PAGE_ICON_PATHS[tip.icon]}</svg>`;
      const text = `<span class="llm-start-page-tip-text">${escapeStartPageHtml(tip.text)}</span>`;
      if (!tip.action) {
        return `<li class="llm-start-page-tip">${icon}${text}</li>`;
      }
      const domain = tip.domain
        ? ` data-start-tip-domain="${escapeStartPageHtml(tip.domain)}"`
        : "";
      // Not <button>: chrome innerHTML sanitizing strips form controls.
      return `<li class="llm-start-page-tip" role="button" tabindex="0" data-start-tip-action="${escapeStartPageHtml(tip.action)}"${domain}>${icon}${text}${arrow}</li>`;
    })
    .join("");
  return `<div class="${rootClass}"><div class="llm-start-page-title" aria-label="${escapeStartPageHtml(title)}">${getStartPageTitleHtml(title)}</div><div class="llm-start-page-subtitle">${escapeStartPageHtml(subtitle)}</div><ul class="llm-start-page-tips">${tipItems}</ul></div>`;
}

/** Returns the WebChat start page HTML. */
export function getWebChatWelcomeHtml(
  targetLabel?: string,
  targetDomain?: string,
): string {
  const label = targetLabel || "WebChat";
  const domain = targetDomain || "the chat site";
  const siteAction = targetDomain
    ? { action: "open-site", domain: targetDomain }
    : {};
  if (getEffectiveLocale().startsWith("zh")) {
    return buildStartPageHtml(
      "llm-start-page llm-webchat-start-page",
      "LLM-for-Zotero WebChat",
      `通过已打开的 ${label} 浏览器标签页工作`,
      [
        {
          icon: "plug",
          text: "安装并启用 Sync for Zotero 浏览器扩展。",
          action: "open-extension",
        },
        {
          icon: "globe",
          text: `在 Chrome 或 Edge 中打开 ${domain} 并登录。`,
          ...siteAction,
        },
        {
          icon: "eye",
          text: `保持 ${domain} 标签页可见，并与 Zotero 在同一个显示器上。`,
        },
        { icon: "dot", text: `顶部 ${label} 前的圆点变绿，表示已连接。` },
      ],
    );
  }
  return buildStartPageHtml(
    "llm-start-page llm-webchat-start-page",
    "LLM-for-Zotero WebChat",
    `Use your open ${label} browser tab`,
    [
      {
        icon: "plug",
        text: "Install and turn on the Sync for Zotero browser extension.",
        action: "open-extension",
      },
      {
        icon: "globe",
        text: `Open ${domain} in Chrome or Edge, signed in.`,
        ...siteAction,
      },
      {
        icon: "eye",
        text: `Keep the ${domain} tab visible, on the same monitor as Zotero.`,
      },
      {
        icon: "dot",
        text: `The dot before ${label} at the top turns green when connected.`,
      },
    ],
  );
}

export function getPaperChatStartPageHtml(): string {
  if (getEffectiveLocale().startsWith("zh")) {
    return buildStartPageHtml(
      "llm-start-page",
      "LLM-for-Zotero",
      "从这里开始，读懂这篇论文的一切",
      [
        { icon: "cursor", text: "在 PDF 中选中文字，然后点击“添加文本”。" },
        {
          icon: "frame",
          text: "点击截图按钮，在图中拖动框选。",
          action: "screenshot",
        },
        {
          icon: "mention",
          text: "输入 @ 引入另一篇论文。",
          action: "insert-at",
        },
        { icon: "note", text: "把任意回答保存为这篇文献的笔记。" },
      ],
    );
  }
  return buildStartPageHtml(
    "llm-start-page",
    "LLM-for-Zotero",
    "Understand everything of this paper, from here",
    [
      { icon: "cursor", text: "Select text in the PDF, then choose Add Text." },
      {
        icon: "frame",
        text: "Click the screenshot button and drag over a figure.",
        action: "screenshot",
      },
      {
        icon: "mention",
        text: "Type @ to bring in another paper.",
        action: "insert-at",
      },
      { icon: "note", text: "Save any answer as a note on this item." },
    ],
  );
}

export function getStandaloneLibraryChatStartPageHtml(): string {
  if (getEffectiveLocale().startsWith("zh")) {
    return buildStartPageHtml(
      "llm-standalone-start-page",
      "LLM-for-Zotero Agent",
      "为你和你的文献库服务",
      [
        {
          icon: "search",
          text: "用自然语言在文献库中查找论文。",
          action: "focus-input",
        },
        {
          icon: "mention",
          text: "输入 @ 添加要比较的论文。",
          action: "insert-at",
        },
        {
          icon: "markdown",
          text: "在偏好设置中配置 MinerU，把 PDF 读成 Markdown。",
          action: "prefs:mineru",
        },
        {
          icon: "folder",
          text: "在偏好设置的 Agent 标签页中设置笔记目录。",
          action: "prefs:agent",
        },
      ],
    );
  }
  return buildStartPageHtml(
    "llm-standalone-start-page",
    "LLM-for-Zotero Agent",
    "serve you and your library",
    [
      {
        icon: "search",
        text: "Ask in plain words to find papers in your library.",
        action: "focus-input",
      },
      {
        icon: "mention",
        text: "Type @ to add papers you want to compare.",
        action: "insert-at",
      },
      {
        icon: "markdown",
        text: "Set up MinerU in Preferences to read PDFs as Markdown.",
        action: "prefs:mineru",
      },
      {
        icon: "folder",
        text: "Set a notes directory in Preferences, Agent tab.",
        action: "prefs:agent",
      },
    ],
  );
}
