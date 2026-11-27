# V5 使用说明

V5 将技能和工具建议交给正在处理任务的模型。它在本机读取目录元数据、查找当前任务用得上的能力，并允许模型直接回答。日常查询使用确定性检索。只有用户明确表达的偏好参与同等相关候选的排序。V5 查询不读取历史反馈来调整个人排序。

## 运行入口

RC11 的长连接 MCP 客户端可以用 `route_task.requestKey` 重试同一个请求。客户端仍持有一份完整手册时，`get_skill.ifNoneMatch` 可用上次返回的 `contentHash` 请求复用。客户端发生上下文压缩后应直接读取所需全文。两项功能均按调用选择。[参数语义和示例](../../../docs/routing-backend.md)

使用 Node.js 22 或更新版本。在本仓库执行以下命令，使用随附的公开示例目录。

```sh
npm ci
node scripts/isolated-node.mjs src/cli.mjs route "11+5" --host generic --contract-version 5 --context
node scripts/isolated-node.mjs src/cli.mjs route "请使用 example-code-review 审查本次代码变更" --host generic --contract-version 5 --context
npm run test:all
```

第一例应返回 `native` 且没有技能卡。第二例应返回 `consult`、`example-code-review` 和手册指纹。

Codex 的新安装按全局规则显式使用 V5。允许保留 V4 的显式客户端调用，省略版本的旧客户端仍按已有协议运行。可在隔离的 stdio MCP 进程中运行 `node src/mcp-server.mjs`，通过 `health_check` 核对实际服务版本。主机提供的专用目录可以通过下列**进程环境变量**接入。公开示例不包含个人库存。

| 变量 | 需要指定的内容 |
|---|---|
| `SKILL_ROUTER_DATA_ROOT` | 现有资料根目录，其中包含 `技能注册表/skills.json` |
| `SKILL_ROUTER_SKILLS_ROOT` | 上述注册表对应的实际技能库路径 |
| `SKILL_ROUTER_SOURCES` | 可信的来源目录配置文件，格式见仓库 `config/skill-sources.json` |
| `SKILL_ROUTER_ON_DEMAND_TARGETS` | 本机已配置的按需启用目标清单，含 `id`、`name` 和 `purpose` |

## 首次路由与阶段查询

`route_task` 接收 `contractVersion: 5`、用户原文、当前 `host` 和会话实际展示的 `runtimeSkills`、`runtimeTools`。结构结果的 `skills` 包含 ID、手册指纹、阶段和匹配依据。实际采用前，调用 `get_skill` 并传入 `expectedContentHash`；变化时重新判断。工具建议给出精确注册名和需要核实的输入或效果。只有目录记录的专用项在 `onDemand` 中单列。

普通请求最多展示三项，逐项点名的合格能力可超过三项。模型已经有可靠解法时可传 `nativeSufficient: true`。明确点名或已遇阻的任务仍评估其能力需求。模型能把用户的表述映射为专业术语时，可用 `taskContext.retrievalHints` 传入原文中的 `evidence` 与少量 `terms`。这些词只帮助查找。宿主提供的 `preferredSkillIds` 应来自用户已明确表达的偏好。

使用同一 stdio 进程、相同宿主和 `routeId` 调用 `search_skills`、`search_capabilities` 或 `plan_recovery` 时，每次均传 `contractVersion: 5`。宿主已经核实目录快照可复用时，可回传 `catalogRevision`；会话展示的插件发生变化时，应传更新后的实际清单。新进程、过期或不同宿主的 ID 返回 `context-required`，此时用完整的当前请求和仍适用的任务范围重新开始。进程内保存至多 64 条任务上下文，一小时未访问即失效。

`taskScope` 表示整项任务持续适用的限制，`invocationContext` 表示当前阶段。两者取交集。用户更改要求后，宿主可传 `revisedRequest`，内容应完整反映新的用户要求及仍适用的限制，并重传相应 `taskScope`。恢复建议中涉及远程查询时，宿主须已核实当前的联网范围。宿主仍需从原文判定分部和条件限制。

当同一请求各部分有不同的资料范围，宿主可用 `sections: [{id,start,end}]` 确认原文中的 UTF-16 半开区间，并为当前调用传入一个 `sectionId`。确认过的分段可在同一任务复用；每次由宿主选择当前部分。适用范围尚未确定时返回 `scope-selection-required`。明确的全任务限制继续约束每一部分。只读场景下若工具名与读取动作相符，而运行时尚未声明只读效果，`inspect-schema-only` 仅提示检查接口；核实效果后再决定是否调用。

一次性 CLI 适合单次查询。多阶段 CLI 调试使用 `node src/cli.mjs session-v5`，将包含 `{query,options}` 的 JSON 数组从标准输入传入。后续项可用 `command` 显式选择 `search`、`search-capabilities` 或 `recover`，对应 MCP 的三种续接方式。连续启动两个 CLI 进程会得到两个独立的内存状态。

支持直接读取 MCP 结构结果的宿主可以选择 `v5Output: "structured"`，文本客户端可选择 `"text"`，缺省返回简短文本和结构结果。三种方式都不包含完整手册。

从 RC7 起，让模型直接消费结果的 MCP 宿主可传 `v5Output: "model"`。结果只返回一份文字，保留能力名、适用阶段、理由、范围、工具检查和恢复建议。此模式下，用 `get_skill` 传 `contractVersion: 5`、同一 `host`、`projectRoot`、`routeId` 和卡片上的完整 `name`。服务器保存当前建议的手册指纹，并在实际读取时核对原始字节。范围或阶段改变后，请使用最新建议。既有进程结束或任务失效时，应重新取得当前建议。命令行可用 `--model-context` 查看相同的短文本。

自行编排会话的宿主可保留完整结构，仅把 `formatModelAdviceV5(result, {includeRouteId:false})` 放入模型提示中，并在统一信封中提供一次真实任务标识。手册读取由仍掌握原始指纹的宿主或原 MCP 进程校验。临时 CLI 进程退出后，持有任务标识本身无法恢复会话状态。对比模型用量时，应分别记录可见文本、完整请求的输入 token 和缓存命中。

## 宿主对简单任务的交接

从 RC8 起，编排模型请求的宿主可以调用 `formatHostAdviceV5(result, {nativeSufficient:true, includeRouteId:false})`。宿主先按实际能力判断，再取得真实路由结果。仅在结果为原生处理、没有选中能力、范围约束、恢复信息或交付检查时，这个函数返回空字符串。此时可以直接发送用户原文，宿主保留真实路由记录。如果操作要求模型接手建议，继续使用原有的 `v5Output: "model"` 入口。单次 CLI 可用 `route --contract-version 5 --host-context --native-sufficient` 经标准输出查看宿主投影；需要复用编号的宿主应持有原始结构和同一服务进程。

如果模型还会读取要求“新任务先路由”的全局指令，宿主需要让它知道当前任务已经处理过初始路由。宿主能按当前任务复用已有结果时，可在请求外完成去重。依赖提示交接的宿主可在共同的任务信封中只写一次 `[动态技能路由器]` 并说明初始路由已完成，需要继续检索时仍沿用原编号。控制组也要表明宿主已选定直接处理。检查调用日志时同时查看 MCP 和本地 CLI 的再次路由。短题直接传原文的零增量依赖宿主能可靠地传递这一状态。

在有明确创作交付物时，`deliveryChecks` 可提供至多两条与输出格式对应的复查方法。模型可以结合用户要求、实际输入和可用软件判断如何核验。涉及图片型演示文稿时，明确给出逐页生图还是还原已有图片为可编辑内容，有助于选到正确的制作方向。

## 按需启用与回滚

`src/host-lease-v5.mjs` 是供已有授权的宿主主动调用的可选适配器。创建适配器时提供本机可信开关脚本、配置、目标清单及租约状态文件的绝对路径。对选中的 `catalog-only` 卡，传入匹配的 owner、预期工具名，以及核对授权、刷新并验证工具、实际执行工作的三个回调。实际调用用 `withLease` 包裹。业务失败时仍释放自己的租约；释放失败时保留可核查的租约编号。进程异常退出后，先确认原任务已结束，再通过 `pending` 和 `recover` 核对与恢复。真实认证、断连及业务成功由对应应用读回。

升级时保留旧入口及全局规则的可恢复差异。修改后通过新 Codex 宿主复核实际握手版本、代表性任务、完整 MCP 接口和同任务阶段检索。需要恢复时仅恢复该次调整的服务启动参数及路由规则，然后启动新连接确认版本。

## 测量宿主上下文

`node scripts/probe-codex-context.mjs <Codex可执行文件绝对路径> <测试目录绝对路径>` 使用捆绑 CLI 的只读提示输入诊断，分别比较默认、2,048 和 1,024 的单次启动技能预算。它输出消息文本字节、可见技能路径数和全局路由说明是否存在。调整预算会减少首屏技能条目；检索能否找回未展示的专业项，还须用实际库存另测。桌面聊天、CLI 诊断、模型服务端 token 用量和操作系统内存应分别记录。[Codex 配置参考](https://learn.chatgpt.com/docs/config-file/config-reference)

查阅了工具检索与任务通过率、候选排序融合，以及 MCP 社区对客户端按需展示的讨论。最终采用哪些方法由本机留出测试和交付对照决定。[ToolRet](https://aclanthology.org/2025.findings-acl.1258/) · [排序融合研究](https://doi.org/10.1145/1571941.1572114) · [MCP 社区讨论](https://github.com/modelcontextprotocol/modelcontextprotocol/issues/1300)
