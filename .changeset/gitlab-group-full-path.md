---
"verdaccio-openid": minor
---

Match GitLab groups by their full path rather than by name. A group configured as `backend` that lives inside `team` has to become `team/backend` in `authorized-groups` and `group-users`, both in the `auth` and the `middlewares` sections.

<!-- zh-CN -->

GitLab 组按完整路径而非组名匹配。位于 `team` 下、配置为 `backend` 的组，需要在 `auth` 与 `middlewares` 两个 section 的 `authorized-groups` 和 `group-users` 里都改成 `team/backend`。
