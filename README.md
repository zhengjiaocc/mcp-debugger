# MCP Debugger

轻量的 MCP 调试工作台，在浏览器中连接服务、调用工具并查看原始请求与响应。

- 支持 Streamable HTTP、stdio 和旧版 SSE，以及 Token / OAuth 2.1 认证。
- 提供参数表单、工具原始定义、资源与提示词调试、JSON / 树形响应和协议日志。
- 内置 Playground，支持多服务配置、调用历史及深浅主题。

## 界面预览

![服务连接界面](assets/connection.png)

![工具调试与请求预览](assets/workbench.png)

## 快速开始

需要 Node.js 22.12+ 或 24+。

```bash
git clone https://github.com/zhengjiaocc/mcp-debugger.git
cd mcp-debugger
npm ci
npm run dev
```

打开 <http://127.0.0.1:3100>，默认连接内置示例服务。

## 连接服务

- **HTTP**：添加服务并填写 MCP 地址，默认使用 Streamable HTTP；旧版 SSE 在高级配置中切换。
- **stdio**：选择「本机命令」，分别填写命令和 JSON 参数数组，进程在后端所在机器运行。
- **OAuth**：保存配置后，点击右上角「登录并连接」。回调地址为当前站点的 `/oauth/callback`，公网使用 HTTPS。

## Docker 部署

```bash
cp .env.example .env
# 将 PUBLIC_ORIGINS 改为自己的 HTTPS Origin，例如 https://mcp.example.com
docker compose up -d --build
```

将域名通过 HTTPS 反向代理到 `127.0.0.1:3100`，保留原始 Host、关闭响应缓冲，读写超时至少 120 秒。

Docker 默认只允许连接公网 MCP，禁用 stdio 和内网访问。调试本地服务请使用上面的本地启动方式。

## 开发

```bash
npm test
npm run build
npm start
```

服务配置（包括手填凭据）保存在浏览器；OAuth 令牌仅保存在后端内存，重启后需重新授权。日志可能包含业务数据，分享前请检查。本地模式可执行命令，请勿直接暴露到公网。

使用 MCP TypeScript SDK、React、Vite、Lucide 等开源组件。视觉及 M 图标参考 [json.site](https://json.site/)，本项目与其无隶属关系。Roboto Mono 字体的版权和 Apache-2.0 许可保留在 [public/fonts](public/fonts)。

采用 [MIT 许可证](LICENSE)。
