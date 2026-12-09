# Security Policy

## 安全设计原则

iChat 采用端到端加密（OpenPGP + AES-GCM-256）与本地优先存储架构：

- 私钥与聊天记录保存在用户本地浏览器的 IndexedDB 中（由非导出 AES-GCM 密钥封装）；
- 服务端仅转发密文消息包与临时加密文件块，不持有用户解密私钥；
- 所有敏感凭据（管理员哈希、短信密钥、VAPID 密钥）均与代码分离，通过只读环境变量或秘密文件注入。

## 报告安全漏洞

如果你发现了安全漏洞（如认证绕过、XSS、CSP 逃逸、加密实现缺陷、权限越权等），**请勿直接公开在普通 Issue 中披露利用细节**，请通过以下方式私下联系维护者：

- 在 GitHub 仓库的 **Security → Advisories → Report a vulnerability** 提交私密安全报告；
- 或通过 https://ichat.cool/ 联系项目维护者。

我们会在确认后尽快修复并发布安全更新。
