# SillyTavern Tool Use Fix

SillyTavern 的工具调用体验修复扩展。解决原版 Tool Calling 的消息碎片化问题，将一轮 AI 回复中的工具调用片段合并为一条视觉消息。

> 相关 SillyTavern Issues: [#3855](https://github.com/SillyTavern/SillyTavern/issues/3855), [#4250](https://github.com/SillyTavern/SillyTavern/issues/4250)

---

## 解决的问题

SillyTavern 原版 Tool Calling 会将一次 AI 回复拆成多条消息：

```
用户消息
  ↓
助手消息（文字部分）
  ↓
系统消息（Tool Calls: generate_image...）    ← 碎片
  ↓
助手消息（工具调用后的续写）                  ← 碎片
```

本扩展通过 **Basket 模型** 将这些碎片合并为一条消息：

```
用户消息
  ↓
助手消息（合并视图：文字 + ▶ Tool 折叠块 + 图片 + 续写文字）
```

### 功能特性

- **消息合并显示**：工具调用详情折叠在 `<details>` 块中，图片直接显示
- **编辑器可用**：合并后的纯文字写入 `basket.mes`，编辑器不再为空
- **角色名修正**：自动修正 basket 消息显示角色卡名字（而非 "SillyTavern System"）
- **Swipe 代理**：basket 消息上的 swipe 操作转发到实际的最后一条消息
- **Suffix Prompt 清理**：移除工具调用续写中多余的后缀提示（Jailbreak、思考指令等），节省 token
- **幂等安全**：重复 rebuild 不会丢失任何文本

---

## 安装

将本仓库内容放置到 SillyTavern 的第三方扩展目录：

```
SillyTavern/public/scripts/extensions/third-party/sillytavern-tooluse-fix/
```

需要的文件：
- `manifest.json`
- `index.js`
- `style.css`

重启 SillyTavern 即可生效。

---

## 兼容性

- 需要较新版本的 SillyTavern（支持 Tool Calling + Third-party Extensions）
- 兼容任何 Tool Calling 扩展（包括 [SillyTavern MCP Client](https://github.com/Moeblack/sillytavern-mcp-client)）
- 自动读取 `extra.mcp_images`（由 MCP Client 写入）渲染图片

---

## 相关项目

| 项目 | 说明 |
|------|------|
| [SillyTavern MCP Client](https://github.com/Moeblack/sillytavern-mcp-client) | 酒馆 MCP 客户端插件，连接外部 MCP Server 提供 Tools/Resources/Prompts |
| [ComfyUI-AnimaTool](https://github.com/Moeblack/ComfyUI-AnimaTool) | Anima 二次元图片生成 MCP Server + HTTP API，搭配 MCP Client 使用 |

### 推荐搭配

```
ComfyUI-AnimaTool (MCP Server)
        ↕ MCP 协议
SillyTavern MCP Client (连接 + 工具注册)
        ↕ SillyTavern Tool Calling
Tool Use Fix (合并显示 + 体验优化)
```

---

## License

MIT
