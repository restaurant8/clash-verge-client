# MuaCloud 桌面更新发布

发布前同步修改 `package.json`、`src-tauri/Cargo.toml`、`Cargo.lock` 和 `src-tauri/tauri.conf.json` 的版本号，并更新 `docs/desktop-release-notes.md`。推送对应的版本标签，或在桌面工作流中勾选签名并发布。未勾选时只生成测试构建。

工作流从仓库的 Actions 密钥读取 `TAURI_PRIVATE_KEY` 和可选的 `TAURI_KEY_PASSWORD`。发布时验证三个更新包的签名、架构和版本。私钥、密码和构建环境文件不得放入 Git 或分发目录。

## 手动上传

1. 在工作流页面下载名为 `MuaCloud-版本号-CDN` 的产物并解压，在解压目录执行 `shasum -a 256 -c SHA256SUMS`。
2. 将版本号目录连同所有文件原样上传至 `https://dark-fo.rest/download/` 下。保留旧版本，避免影响仍在下载的用户。检查每条下载地址可以直接返回文件，不能跳到 GitHub、登录页或人机验证页。
3. 确认所有文件可下载后再上传 `update.json` 到 `https://dark-fo.rest/download/update.json`，并将同一份文件同步到旧端点 `https://a.4iox.com/update.json`。两个端点都应返回 JSON。刷新清单缓存，避免长期缓存更新清单。
4. 将 `desktop-update.env` 的桌面字段按键合并到现有各份 `client-config.env`，保留域名、Android 配置及其他字段。不要直接覆盖整个配置文件。Mac 的 Apple 芯片使用 aarch64，Intel 使用 x64。小范围验证完成前建议保持非强制更新。
5. 用上一版本分别核对 Windows、Mac Apple 芯片和 Mac Intel 的更新提示、下载及重启。升级后再检查一次，应提示已是最新版本。旧版本关闭了自动检查时，可从设置里手动检查或使用原有的下载入口。

手动下载使用 Windows 的 .exe 或 Mac 的 .dmg。应用内更新使用同一 Windows 安装包和两个独立的 Mac .app.tar.gz，清单里的签名必须是对应 .sig 文件内容。不要用 DMG 代替自动更新包。更新签名与 Apple 公证或 Windows 代码签名相互独立。

## 本地复核

将三个平台的原始打包产物分别放在 artifacts 下以 Rust 目标命名的子目录中，保留同名的 Mac 文件和配套签名。将输出写入新目录。

```sh
node --test tests/muacloud-update-manifest.test.mjs
node scripts/muacloud-update-manifest.mjs --input artifacts --output distribution --base-url https://dark-fo.rest/download --notes-file docs/desktop-release-notes.md
```

新版本通过 HTTPS 直连检查，先访问下载站，再使用旧端点作为备用。客户端只允许这两个主机直接提供自动更新包，使用内置公钥验签后才安装。更换下载域名需要先发布支持新域名的客户端。需要暂停推送时，先恢复两份旧清单及相应旧版桌面配置，已升级设备不会自动降级。
