# MuaCloud 桌面更新发布

发布前同步修改 `package.json`、`src-tauri/Cargo.toml`、`Cargo.lock` 和 `src-tauri/tauri.conf.json` 的版本号，并更新 `docs/desktop-release-notes.md`。推送对应的版本标签，或在桌面工作流中勾选签名并发布。未勾选时只生成测试构建。

工作流从 Actions 密钥读取 `TAURI_PRIVATE_KEY` 和可选的 `TAURI_KEY_PASSWORD`。Windows x64 和 macOS Apple 芯片构建均运行 Rust 工作区和独立服务的测试与 Clippy。服务预构建使用 `cargo build --locked`。三个平台都构建成功并通过更新包签名、架构和版本检查后，工作流才会公开 Release。私钥、密码和构建环境文件不得放入 Git 或分发目录。

## 部署主站和备用站

工作流生成两份清单和一套版本文件。两份清单共用版本号、发布时间、签名和文件名，各自从本站下载。GitHub Release 的资产名必须互不相同，备用清单在上传到备用站时才改名。

| 站点 | 版本目录上传位置 | Release 中的清单 | 客户端访问的清单 |
| --- | --- | --- | --- |
| 主站 | `https://dark-fo.rest/download/<版本号>/` | `update.json` | `https://dark-fo.rest/download/update.json` |
| 备用站 | `https://a.4iox.com/download/<版本号>/` | `update-backup.json` | `https://a.4iox.com/update.json` |

1. 下载并解压工作流产物 `MuaCloud-版本号-CDN`，在解压目录执行 `shasum -a 256 -c SHA256SUMS`。两个清单都应通过校验。沿用现有主站同步工具时，每个安装包须小于 350 MiB，每份清单和签名文件须小于 256 KiB。
2. 将同一个版本目录和其中的所有文件原样部署到两站，保留旧版本。现有主站拉取任务只处理主站，备用站需单独部署。确认备用站能独立提供文件，避免它依赖主站回源。
3. 核对清单中三个平台的每条地址。下载请求要能通过 HTTPS 443 直接返回文件，不能跳转到另一站、GitHub、登录页或人机验证页。先核对文件的 SHA-256，再按表中位置替换对应清单并刷新清单缓存。备用站根目录的 `update.json` 应来自 `update-backup.json`。
4. 将 `desktop-update.env` 中的桌面字段按键合并到现有各份 `client-config.env`。这些旧版手动下载地址仍指向主站。保留域名、Android 配置及其他字段，不要覆盖整个配置文件。Mac 的 Apple 芯片使用 aarch64，Intel 使用 x64。小范围验证完成前建议保持非强制更新。
5. 用上一版本分别验证 Windows、Mac Apple 芯片和 Mac Intel 的更新提示、下载及重启。在隔离测试环境中让主站不可达，重新检查并确认备用清单和安装包都来自备用站。升级后再检查一次，应提示已是最新版本。

客户端先请求主站清单，主站连接失败时可尝试备用清单。选定清单后只下载其中的地址。若主站清单可用而安装包单独故障，客户端不会在下载过程中自动换站。暂停推送时，分别恢复两站原清单及旧版桌面配置，已升级设备不会自动降级。

Windows 手动下载和应用内更新使用同一个 `.exe`。Mac 手动下载使用 `.dmg`，应用内更新使用两个按架构区分的 `.app.tar.gz`。清单签名取自对应 `.sig` 文件，客户端使用内置公钥验证通过后才安装。更换下载域名需要先发布支持新域名的客户端。

自动更新签名独立于系统代码签名。当前工作流未配置 Apple Developer ID 签名、公证或 Windows Authenticode 签名。发布时请说明用户可能看到的 Gatekeeper 或 SmartScreen 提示，以及 macOS 更新后可能需要重新授权钥匙串访问。

## 本地复核

将三个平台的原始打包产物分别放在 `artifacts` 下以 Rust 目标命名的子目录中，保留同名的 Mac 文件和配套签名。将输出写入新目录。以下命令使用 Node 24，预构建测试需要先安装项目依赖。

```sh
node --test tests/muacloud-update-manifest.test.mjs tests/prebuild.test.mjs
node scripts/muacloud-update-manifest.mjs \
  --input artifacts --output distribution \
  --base-url https://dark-fo.rest/download \
  --backup-base-url https://a.4iox.com/download \
  --notes-file docs/desktop-release-notes.md
```

省略 `--backup-base-url` 可沿用仅生成主站清单的命令。正式发布工作流同时生成两份清单，并将两份清单、版本目录中的文件和 `desktop-update.env` 一起计入 `SHA256SUMS`。
