# Carpus 会话内搜索配对基准

基线：`598dcd3e8a6e7fad07585b032566415a9617701e`。在同一 Linux 主机用 Node/V8 测量实际 renderer 的 `searchLocalSessionMessages`，1,000 条中英混合合成消息、每项三次交替配对，取中位数。测量前逐项断言输出、排名、高亮范围完全相同。热缓存复用已规范化的消息记录；冷缓存包含该预处理，不含 Electron 绘制、JSONL 文件读取、IPC 往返或在线模型。

| 查询 | 热缓存：旧 → 新 | 冷缓存：旧 → 新 |
| --- | ---: | ---: |
| `transcript retention policy` | 1,312.50 ms → 6.55 ms（200.3×） | 1,865.00 ms → 23.60 ms（79.0×） |
| `cache` | 332.19 ms → 11.88 ms（28.0×） | 444.53 ms → 27.85 ms（16.0×） |
| `回到第二篇` | 318.44 ms → 5.82 ms（54.8×） | 340.77 ms → 14.97 ms（22.8×） |

绝对时间会随硬件和系统负载改变。这不是 Carpus 整机或真实用户工作负载的加速倍数。将原版与候选的 `session-message-search.ts` 分别用 `bun build --target=node` 生成 ESM 后，按 [`bench-session-search.ts`](../../apps/electron/scripts/bench-session-search.ts) 文首说明执行，设置 `CARPUS_BENCH_LONG_MESSAGES=1000 CARPUS_BENCH_SAMPLES=3`。

现有主进程 JSONL、renderer 排序测试及新增属性测试覆盖精确、最长片段、一次编辑、排名、归一化和 UTF-16 高亮位置。一次编辑把至少 `m−1` 个匹配字符分成至多两段，所以最长公共连续片段长度 `L` 满足 `2L < m−1` 时不可能命中一次编辑；此界仅用于跳过不可能命中的模糊扫描。
