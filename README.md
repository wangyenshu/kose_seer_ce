# kose_seer_ce

早期赛尔号（2010 年前后版本）的怀旧服：KOSE 游戏服务端的编译产物、客户端覆盖文件，以及把两者部署到服务器所需的全部内容。游戏素材（地图、精灵、模块等）不在本仓库，运行时从 [Reseer](https://github.com/wangyenshu/Reseer) 获取。

本仓库源自 [GoodThinking/kose_seer](https://github.com/GoodThinking/kose_seer)，上游为 BaiSugar 的 KOSE。TypeScript 源码已于 2026-11-18 移除，服务端以 `deploy/baseline/app/dist` 中的 JavaScript 为准，直接修改，不经编译。

## 目录

| 路径 | 内容 |
| --- | --- |
| `deploy/baseline/app/` | 游戏服务端：`dist/`（运行代码）、`config/`（服务器设置与游戏数据：任务、首领、商店、遭遇等） |
| `deploy/baseline/client/` | 网页客户端：`server.cjs`（静态文件与 WebSocket 转发）、`overlay/`（覆盖在 Reseer 之上的客户端文件，含 `dll/NieoCore.swf` 和攻略站 `guide/`） |
| `deploy/baseline/MANIFEST.tsv` | 基线中每个文件的 SHA-256、权限与属主 |
| `deploy/verify-baseline.sh` | 按 MANIFEST 核对一个目录 |
| `scripts/` | 构建脚本（`build-*.cjs`）与回归测试（`test-*.cjs`） |
| `compat/` | 构建脚本使用的补丁数据和来源记录 |
| `docs/` | 文档，见下表 |

## 运行

需要 Node 22。

```sh
cd deploy/baseline/app
npm ci
node dist/index.js --game          # 游戏服务端，TCP 9999；默认 SQLite，存档在 data/seer.db
```

```sh
cd deploy/baseline/client
npm ci
node server.cjs                    # 网页客户端，http://127.0.0.1:18760
```

客户端服务器需要 Reseer 的文件清单 `client/resource-tree.json`（不在仓库中），按需从 Reseer 下载素材并校验。只想在浏览器里单机游玩，可以用 [seer-revival](https://github.com/wangyenshu/seer-revival)，它把本仓库的服务端打包进网页。

## 修改与发布

改动直接写在 `deploy/baseline/` 中，同一提交更新 `MANIFEST.tsv`，再用 `deploy/verify-baseline.sh` 核对。规则和发布步骤见 [deploy/README.md](deploy/README.md)。

`dist/` 被 `app/.gitignore` 忽略，新增的 dist 文件要用 `git add -f`；`docs/` 同理。

## 文档

| 文件 | 内容 |
| --- | --- |
| [docs/FILLED_CONTENT.md](docs/FILLED_CONTENT.md) | 根据客户端数据补全的任务奖励、遭遇、领取类型、地图家具与投掷道具；并入的"地图体验完整化"候选；好友、邮件与放弃任务；"错误码：N"的来源；仍未补全的内容及原因 |
| [docs/CHANGELOG.md](docs/CHANGELOG.md) | 2026-12 之前各次修改的说明、验证与发布记录，以及上游原始说明 |
| [docs/SPT_BOSS_DESIGN.md](docs/SPT_BOSS_DESIGN.md)、[docs/SPT_BOSS_EXEMPTIONS.md](docs/SPT_BOSS_EXEMPTIONS.md)、[docs/SPT_BOSS_CUTOVER.md](docs/SPT_BOSS_CUTOVER.md) | SPT 首领属性与专属机制的设计、例外和切换验收 |
| [docs/BOSS_SIGNATURES.md](docs/BOSS_SIGNATURES.md) | 首领招牌机制一览 |
| [PET_ACQUISITION_DESIGN.md](PET_ACQUISITION_DESIGN.md) | 精灵获取改版的设计与实现约定 |
| [游戏体验测试指南.md](游戏体验测试指南.md) | 手工测试的步骤 |
| `HANDOFF.md`、`HANDOFF_20261018.md`、`FOURTH_GALAXY_HANDOFF.md`、`PROJECT_MEMORY.md` | 以往会话的交接记录，内容可能已过时；`PROJECT_MEMORY.md` 含线上服务器地址 |

## 测试

测试在临时 SQLite 上调用真实的处理器和管理器，参数是一个带 `node_modules` 的服务端目录：

```sh
cp -r deploy/baseline/app /tmp/app && (cd /tmp/app && npm ci --omit=dev)
node scripts/test-fillable-content.cjs /tmp/app
```

已知在当前基线上失败的测试：`test-bright-altar`（期望旧的布莱克数值）、`test-beidou`（需要基线中没有的 `Game/Map/BeidouSeals.js`），以及部分需要额外参数的测试。

## 许可证

AGPL-3.0，见 [LICENSE](LICENSE)。游戏本身及其素材归淘米所有。
