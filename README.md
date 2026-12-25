# dsh-perf-guard

Lightweight performance & token guard plugin for **DeepSeek Harness (`dsh` 0.3.0-rc.5+)**.

## Why

Long coding sessions often slow down and burn millions of tokens due to three patterns:

1. **Oversized pasted logs** (e.g. a 1 MB Maven build error permanently inflating every subsequent turn's context).
2. **Oversized tool outputs** (e.g. 50–170 KB `grep` / `read` results staying in history).
3. **Runaway serial tool loops** (e.g. 40+ steps repeatedly probing the same files in a single turn).

## What It Does

- **Oversized input & tool-result offloading (`user/message`, `tool/result`)**:  
  Text larger than `maxTextBytes` (default `16 KB`) is saved verbatim to `~/.dsh/cache/dsh-perf-guard/`. Only the head (20 lines), tail (30 lines), deduplicated error/highlight lines (up to 40 lines), and the saved file path are kept in context. The agent can `read` or `grep` specific line ranges when more detail is needed.
- **Step & repeat-call loop guard (`turn/start`, `step/start`, `tool/call`)**:  
  Emits a concise convergence reminder when a single turn reaches `stepWarnThreshold` (default `12` steps) or repeats the same `tool + target` signature `repeatWarnThreshold` times (default `3`).
- **Zero dependencies, pure ESM**:  
  Works directly on `dsh 0.3.0-rc.5` without a build step.

## Install

From GitHub:

```bash
dsh plugin --profile desktop add github:Wu-Xuanting/dsh-perf-guard#v0.1.0
```

From a local directory:

```bash
dsh plugin --profile desktop add file:D:/Workspace/work/dsh-perf-guard
```

Restart DSH after installation.

## Default Configuration

| Option | Default | Description |
|---|---|---|
| `maxTextBytes` | `16384` (16 KB) | Threshold to offload user paste or tool output to disk |
| `headLines` | `20` | Leading lines kept in preview |
| `tailLines` | `30` | Trailing lines kept in preview |
| `maxErrorLines` | `40` | Max deduplicated error/highlight lines kept |
| `stepWarnThreshold` | `12` | Steps per turn before convergence warning |
| `repeatWarnThreshold` | `3` | Repeated `tool+target` calls before warning |
| `cacheDir` | `~/.dsh/cache/dsh-perf-guard` | Directory for offloaded raw logs |

## Test

```bash
bun run test.mjs
```

Sample output:

```text
OK: offloaded 111.5 KB -> 5.1 KB (95.4% saved), extracted 2 error lines, tool/result hook verified.
```

## License

MIT
