# 合约接入

`index.ts` 读取 `packages/contracts/deployments/localhost.json`，按 `VITE_CHAIN_ID` 选择部署，并导出 `chainId`、`rpcUrl`、`deployment` 与 `client`。资源缺失时页面可构建和启动，业务操作显示配置提示。

先在根目录启动 `npm run chain`，再执行 `npm run contracts:deploy:local`。部署完成后刷新前端；生产构建需重新打包。

三端共用 `shared/frontend/client.ts` 与 `protocol.ts`，包含八字段配置验证、钱包上下文、普通 EOA 检查、链上实例验证、EIP-712 签名与交易回执核对。ABI 只来自部署输出，不手写业务 ABI。

接口依据见根目录 `docs/contract-api.md`，测试步骤见 `docs/frontend-verification.md`。
