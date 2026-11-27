# 路由后端的请求处理

路由器处理三类不同寿命的数据。技能目录的词项和词频可以跨任务复用。一次任务的限制、已选手册与阶段属于这次请求。当前工具能否调用、用户本轮提供的授权及文件实际内容，在使用时重新核对。

| 层次 | 正常入口 | 何时复用，何时失效 |
|---|---|---|
| V4 目录检索 | `route_task`、`search_skills` | 比较有序的技能身份、描述、触发词。内容或顺序变化就重编静态词项。进程只保留最近一份合格的完整词库，最多 4,096 条、200 万文本码元。每次调用仍用当前权限、禁用项、可见库存和任务条件评分。 |
| V5 初始调度 | `route_task({contractVersion:5, requestKey, …})` | 宿主提供这一次业务请求的唯一键。相同进程、宿主、项目、键及路由输入重放原结果。变更原文、限制或传入的库存会返回 `request-key-conflict`。进入新阶段后的迟到重试只返回编号和 `already-continued`。进程重启、容量淘汰或到期后重新计算。 |
| V5 能力选择 | 初次 `route_task`，阶段 `search_skills` | 对识别出的创作交付物，首轮按实际用途选择制作能力，同一职责优先保留一个代表。明确点名、多种交付物及限制继续参与判断。后续出现新的输出、阶段或真实阻塞，再用原 routeId 获取相应能力。 |
| 手册交付 | `get_skill({contractVersion:5, routeId, name, ifNoneMatch})` | 只有宿主确认同一完整手册仍在模型当前上下文中时才传 `ifNoneMatch`。服务端先检查所选条目和实际文件字节，再决定返回正文还是复用回执。上下文压缩、新会话或只有摘要时，省略此字段取得全文。 |
| 文件布局检查 | 用户桌面显式调用 `scripts/check-word-layout.ps1` | 对本地可信的 DOCX 使用独立 Word 进程重新分页。输出实际页数、指定正文所在页及 `pass / fail / unknown`。路由服务不启动 Office。 |

### 宿主如何交接

常规模型交接使用 `v5Output:"model"` 保留一次任务标记。由应用管理请求的客户端可选 `v5Output:"structured"`，自行保存路由编号、当前阶段和已读摘要指纹。请求键可使用宿主为当次提交分配的随机标识。业务文字相同的两个独立任务各自分配一个键。相同键不会让两个独立 CLI 进程共享状态。服务端进程最近可保留 64 条路由，闲置一小时过期。

对一页打印稿，可在登录的 Windows 桌面显式运行下例。需要安装 Microsoft Word、Python 3 和 pywin32。检查器只读原件，在私有副本上重排。文档类型、平台或数据不满足支持条件时会给出 `unknown`；服务端部署可继续交由桌面宿主验证。导出的 PDF 另行检查。工具的退出码为 0（达标）、1（读回并发现偏差）、2（无法判定）。

```powershell
./scripts/check-word-layout.ps1 -Path ./guide.docx -ExpectedPages 1 -FindText '服务台电话' -ExpectedTextPage 1
```

### 设计依据

- AWS 的请求幂等设计用客户端请求标识区分重试与新的业务意图，还要求识别同键参数变化。这里把同一方法用于有限生命周期的进程内只读建议。[AWS Builders’ Library](https://aws.amazon.com/builders-library/making-retries-safe-with-idempotent-APIs/)
- ToolRet 研究单独测量检索表现及检索结果对最终任务的影响。Anthropic 的工具发现实现展示了按需展开定义的做法，以及额外往返的成本。本实现用现有本地索引决定初次呈现的能力，保留阶段检索。其他模型和基准的收益未当成本项目的成绩。[ToolRet 原论文](https://aclanthology.org/2025.findings-acl.1258/) · [Anthropic 工具使用设计](https://www.anthropic.com/research/advanced-tool-use)
- 条件读取借用 HTTP 内容验证器的思路。这里的 MCP 字段由本服务实现，验证器是实际手册字节的 SHA-256。[RFC 9110 §13.1.2](https://www.rfc-editor.org/rfc/rfc9110.html#section-13.1.2)
- Word 的分页使用实际应用的排版引擎。微软对无人值守 Office 自动化有专门的限制说明，因此检查器由已登录桌面用户的宿主运行。[Word Repaginate](https://learn.microsoft.com/en-us/office/vba/api/word.document.repaginate) · [Microsoft Office 自动化的适用条件](https://learn.microsoft.com/en-us/office/client-developer/integration/considerations-unattended-automation-office-microsoft-365-for-unattended-rpa)
