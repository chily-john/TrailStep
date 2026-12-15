---
"@trailstep/cli": patch
---

`trailstep open <provider>` now resolves providers registered under the unified `providers` config map (including legacy custom providers moved there by `trailstep providers migrate`) and opens them through the same interactive target model as `customProviders`. Manifest-provided interactive args and env are applied for registered providers, and providers that exist but do not declare interactive support now fail with a clear "not openable" error instead of claiming the name does not exist.

`trailstep update` now scopes recommended-config re-application to the requested update scope: a bare/global update no longer writes project or local workflow `recommendedConfig` additions into `.trailstep/config.json`, a `--project` update no longer writes global-scope recommendations into `~/.trailstep/config.json`, and `--workflow=<ref>` only applies recommendations for the requested workflow's package instead of every registered package.
