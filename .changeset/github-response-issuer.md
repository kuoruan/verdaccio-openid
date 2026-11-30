---
"verdaccio-openid": patch
---

Check that a github.com login response carries the expected issuer (`provider-type: github`). A callback with a missing or unexpected `iss` is now rejected instead of exchanging its code. Enterprise Server responses skip this check.

<!-- zh-CN -->

校验 github.com 登录响应的签发方（`provider-type: github`）：缺少 `iss` 或签发方不符的回调现在会被拒绝，不再拿它的授权码去换 token。企业版实例的响应跳过此检查。
