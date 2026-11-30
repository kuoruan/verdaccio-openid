---
"verdaccio-openid": minor
---

Add `--no-proxy` to connect without environment proxies and `--unsafe-urls` to skip the URL checks on the returned login and token URLs. Use `--unsafe-urls` only with a trusted registry. TLS certificate verification stays enabled.

<!-- zh-CN -->

新增 `--no-proxy`（忽略代理环境变量直接连接）与 `--unsafe-urls`（跳过对返回的登录与 token URL 的检查）。`--unsafe-urls` 仅用于信任的 registry。TLS 证书验证仍然启用。
