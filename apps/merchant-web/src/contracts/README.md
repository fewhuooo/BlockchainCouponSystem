# 合约接入

`index.ts` 从 `packages/contracts/deployments/*.json` 读取共用部署资源，按 `VITE_CHAIN_ID` 选择部署信息，并导出 `chainId`、`rpcUrl`、`deployment`。

先在根目录启动 `npm run chain`，再执行 `npm run contracts:deploy:local`。部署完成后刷新前端；没有部署文件时仍可正常构建，`deployment` 为 `undefined`。

钱包与 ethers.js 交互工具放入 `src/lib`。接口与调用示例见根目录 `docs/contract-api.md`。
