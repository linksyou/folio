# Folio 验收

## 1. 项目
Manifest V3 扩展在 src/extension，本地程序在 src/host，协议在 src/shared。测试入口见 package.json。

## 2. 环境
Node.js 22.12 以上，npm ci 后用 npm run check 构建。无需常驻开发服务。测试脚本运行在独立无头浏览器，自己创建并关闭临时目录和本地响应服务。不得触碰日常浏览器和系统注册。

## 3. 账号
测试通过 tests/browser/native-fixture.ts 模拟本地端口，由后台读取测试配置。核对设置中的连接状态。测试使用合成输入，不使用私人凭证或计费服务。

## 4. 界面
npm run test:recovery 用 Playwright 加载 dist/extension 的隔离副本。可用 FOLIO_BROWSER_EXECUTABLE 指向 Chrome for Testing。npm run test:browser 用 Chromium 验证正文显示，允许 FOLIO_BROWSER_CHANNEL=chrome。

## 5. 检查路径
在隔离页面打开 popup.html、options.html，在授权的测试文章上点翻译、停止、继续和恢复。用 page.action 的 status 及页面实际文字核对结果。时间数据见 docs/PERFORMANCE.md。

## 6. 边界
仅测试副本授予测试站点权限。模拟提供方用于观察客户端行为，不能作为付费模型、真实账号或实际网站的结果。npm run test:installed 使用临时用户目录注册随机名称的本地程序，核对真实弹窗大小和原生消息。npm run test:local-model 只接受回环地址的自备模型。复测见 docs/SPEED.md。
