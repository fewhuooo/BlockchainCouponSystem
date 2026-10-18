# 整体项目骨架方案

## 目标

以根目录 `BeforeCoding.md` 为依据，建立可以安装依赖、启动前端、编译合约、运行基础测试和部署到本地测试链的项目骨架。

## 组织方式

采用 npm workspaces，在一个仓库中管理三个工程：

- `apps/user-web`：Vue 3、Vite、TypeScript、ethers.js，用户端独立入口，开发端口 5173。
- `apps/merchant-web`：Vue 3、Vite、TypeScript、ethers.js，商家端独立入口，开发端口 5174。
- `packages/contracts`：Solidity、Hardhat、TypeScript，提供合约源码、基础测试和本地部署脚本。
- `packages/contracts/deployments`：两个前端共用的 ABI、地址及网络部署信息。
- `docs`：运行说明及合约接口文档入口。

根目录提供统一命令与依赖锁文件，确保团队安装相同版本的依赖。具体依赖版本在搭建时根据官方兼容要求选定并锁定。

## 预期目录

```text
BlockchainCouponSystem/
├── BeforeCoding.md
├── README.md
├── package.json
├── package-lock.json
├── .gitignore
├── .editorconfig
├── apps/
│   ├── user-web/
│   │   ├── src/
│   │   │   ├── views/
│   │   │   ├── components/
│   │   │   ├── contracts/
│   │   │   └── lib/
│   │   ├── .env.example
│   │   └── vite.config.ts
│   └── merchant-web/          # 与用户端采用相同的基础目录
├── packages/
│   └── contracts/
│       ├── contracts/
│       ├── scripts/
│       ├── test/
│       ├── deployments/
│       └── hardhat.config.ts
└── docs/
    ├── contract-api.md
    └── plan/2026-10-18-project-scaffold-design.md
```

## 初始内容

1. 两个前端各自提供首页和业务模块目录，并配置开发环境变量入口。
2. 合约工程提供可编译、可部署的最小 `CouponSystem` 合约，以及验证部署结果的基础测试。
3. 本地部署脚本导出 ABI、合约地址和网络信息到共用部署资源目录；生成文件加入忽略规则。两个前端均可在尚未部署合约时构建和启动。
4. 根目录封装前端开发、类型检查与构建、合约编译与测试、本地链启动、本地部署命令。
5. README 写明环境要求、安装步骤、本地运行顺序、MetaMask 配置及生成资源的使用方式。
6. 接口文档说明当前合约入口和资源生成方式，随业务合约开发补全创建、领取、查询和核销接口。

## 数据与配置

浏览器通过 ethers.js 访问本地以太坊网络。钱包身份与交易签名由 MetaMask 提供。前端环境变量仅保存公开网络配置；本地测试链生成的账户仅用于开发演示。

## 错误处理

基础页面明确显示工程初始化状态。部署脚本遇到网络连接或文件生成失败时终止并返回错误；前端没有部署资源时显示部署提示，避免把占位页面误认为已经接通合约业务。

## 验收

- 全新依赖安装完成。
- 前端类型检查和生产构建通过。
- 合约编译和基础部署测试通过。
- 本地链启动后可运行部署脚本，并生成可解析的前端 ABI 与部署信息。
- README 的命令与实际脚本保持一致。

优惠券完整业务流程的验收随后续功能开发进行。

## 当前状态

已完成双前端骨架、最小合约、部署脚本和运行说明。验证记录见同目录 `2026-10-18-project-scaffold.md`。目录当前尚未初始化 Git。
