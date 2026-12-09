# Contributing to iChat

感谢你对 iChat 的关注与支持！欢迎任何形式的贡献（Bug 反馈、文档完善、UI/UX 改进、新功能开发与安全审计）。

## 提交 Issue

- 提交 Bug 前请先搜索已有 Issue，避免重复。
- 请附上复现步骤、浏览器/操作系统版本（如 iOS Safari PWA、Windows Chrome 等）及截图或报错日志。

## 提交 Pull Request

1. Fork 本仓库并基于 `main` 创建功能分支（如 `feat/relay-node` 或 `fix/ios-scroll`）。
2. 在本地运行构建与单元测试，确保全部通过：
   ```bash
   npm install
   npm run build
   npm test
   ```
3. **安全与合规检查**：
   - 严禁提交任何密钥、证书（`.pem` / `.key`）、生产 IP、真实用户数据或 `.env` 文件；
   - 前端代码必须兼容严格 CSP（禁止内联 `<script>`、内联 `style="..."` 或将 `data:` URL 直接用于受限元素）；
   - 服务端不得记录、存储或解密任何用户聊天明文或文件明文。
4. 清晰描述改动目的与验证方式后提交 PR。

## 许可说明

向本仓库提交的代码贡献将默认遵循本项目的 [LICENSE](./LICENSE)（PolyForm Noncommercial License 1.0.0），同时授权项目维护者在商业授权版本中一并使用。
