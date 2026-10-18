# 以太坊电子优惠券系统

基于 Solidity、Hardhat、Vue 3、Vite、TypeScript 和 ethers.js 的课程设计项目。需求依据见 [BeforeCoding.md](./BeforeCoding.md)。

当前版本完成基础工程搭建：用户端、商家端可以分别启动和构建，最小合约可以编译、测试并部署到本地测试链。优惠券创建、领取、二维码验证、核销及交易历史属于接下来的功能开发。

## 目录

```text
apps/
  user-web/                  用户端，开发端口 5173
  merchant-web/              商家端，开发端口 5174
packages/
  contracts/
    contracts/               Solidity 合约
    test/                    合约测试
    scripts/                 部署脚本
    deployments/             两个前端共用的部署结果与 ABI
docs/
  contract-api.md            业务接口约定、数据结构与前端接入说明
  frontend-requirements.md   页面清单、操作流程、异常处理与联调验收要求
  plan/                      骨架方案和实施记录
```

两端各自的 `src/views` 放页面，`src/components` 放组件，`src/lib` 放钱包及链上交互工具，`src/contracts` 负责读取合约部署配置。

## 环境与安装

- Node.js 24 LTS，最低版本 24.14.0（见 `.nvmrc`）。
- npm 11 或更新版本。
- MetaMask 浏览器扩展，用于后续的钱包连接与交易签名。

在项目根目录执行：

```powershell
npm ci
```

全部工程共用根目录 `package-lock.json`，从根目录安装依赖。需要新增依赖时指定 workspace，例如：

```powershell
npm install <包名> --workspace=@coupon/user-web
```

## 本地运行

以下命令均在项目根目录执行。

终端一：启动本地链，保持运行。

```powershell
npm run chain
```

该命令使用 `localNode` 配置 `mining: { auto: false, interval: 1000 }`：交易按每 1000 毫秒的固定周期打包，无交易时也产生空区块、推进链上时间。关闭逐交易立即挖矿，避免短时间连续交易把时间戳人为推进到未来。二维码授权与活动有效期的本地联调依赖此配置。确认节点正常后，相隔数秒查询最新区块，区块号和时间戳都应增加。配置变更后需重启节点并重新部署。配置说明见 [Hardhat mining 配置](https://hardhat.org/docs/reference/configuration#simulated-network-options)。

终端二：部署合约。

```powershell
npm run contracts:deploy:local
```

该命令会编译并部署 `CouponSystem`，然后生成 `packages/contracts/deployments/localhost.json`，内含 ABI、合约地址、chainId 和部署交易信息。两个前端从这一份文件加载配置。

终端二继续启动用户端：

```powershell
npm run dev:user
```

访问 [用户端](http://127.0.0.1:5173)。

终端三：启动商家端。

```powershell
npm run dev:merchant
```

访问 [商家端](http://127.0.0.1:5174)。两个前端也可以在尚未启动本地链、尚未部署时运行，页面会显示缺少部署配置的状态。

端口被占用时 Vite 会明确报错。请释放相应端口后重试。

## MetaMask 本地网络

| 配置项 | 值 |
| --- | --- |
| 网络名称 | Hardhat Local |
| RPC URL | `http://127.0.0.1:8545` |
| Chain ID | `31337` |
| 货币符号 | `ETH` |

可导入 `npm run chain` 输出的测试账户用于本地演示。这些测试账户的私钥是公开的，只能用于本地测试，不能存入真实资金。

初始首页提供功能说明和部署配置状态；MetaMask 连接、领取及核销按钮随业务开发添加。

## 本地测试账户与 Gas

业务联调使用三个独立的普通 EOA：部署者兼管理员、商家、领取用户。仅使用未设置代码或委托的账户；智能合约钱包、账户抽象账户与 EIP-7702 委托账户不在课程支持范围，不能用于领取演示。钱包兼容规则见 [接口文档第 1.2 节](./docs/contract-api.md#12-钱包兼容性)。

1. 启动本地链，从终端输出的预充值测试账户中分别选择管理员、商家和用户。默认部署脚本使用本地节点默认部署账户，核对部署输出对应的管理员身份后，将各角色测试私钥导入 MetaMask 并标记角色。
2. 三个账户均切换到上表的 Hardhat Local 网络，确认各自有本地测试 ETH。不要将其他网络上的余额当作本地余额，也不要使用真实资产或真实钱包私钥。
3. 如需演示自己的普通测试 EOA，先从预充值账户向该地址转入例如 1 个本地测试 ETH；等待转账成功回执，并在同一 RPC/31337 网络核对接收方余额。金额仅为演示示例，实际够不够以当前交易 Gas 估计为准。此步骤可用 MetaMask 本地转账完成，无需购买 ETH。
4. 授权由管理员付 Gas，创建和核销由商家付 Gas，领取由用户付 Gas。优惠券面额是人民币分的业务数据，所有业务调用的 value 为 0；生成二维码的 EIP-712 消息签名不产生链上交易，不消耗 Gas。
5. 余额不足时先补充本地测试 ETH，再按原操作重试。本地链重置会清空自定义转账及业务状态，需重新部署、准备余额和商家授权。

以上是业务实现后的联调准备流程；当前骨架仅可验证部署及 VERSION 查询。

## 检查与构建

```powershell
npm run typecheck
npm run build
npm run contracts:compile
npm run contracts:test
```

| 命令 | 用途 |
| --- | --- |
| `npm run dev:user` | 启动用户端 |
| `npm run dev:merchant` | 启动商家端 |
| `npm run build` | 构建两端到各自的 `dist` 目录 |
| `npm run typecheck` | 检查两个前端、Vite 配置及合约 TypeScript 文件 |
| `npm test` | 运行合约测试 |
| `npm run contracts:compile` | 编译 Solidity 合约 |
| `npm run chain` | 启动仅监听本机的 Hardhat 本地测试链 |
| `npm run contracts:deploy:local` | 部署到本地链并生成共用配置 |

## 配置与生成文件

两个前端均提供 `.env.example`，默认使用本地 RPC 和 chainId，可复制为各自的 `.env.local`。前端环境变量是公开内容，只放网络配置。

本地链的状态随进程重启清空。重启链后，需要重新执行部署命令；浏览器钱包如有旧交易 nonce，需要清除该测试账户在该网络上的活动记录。合约重新部署后，刷新开发页面；若正在运行的 Vite 未发现新文件，则重启前端。生产构建在打包时读取部署文件，因此部署变更后需重新构建。

`node_modules`、构建产物、Hardhat 编译缓存和本地部署 JSON 已加入 `.gitignore`。新环境需要自行启动本地链和部署，生成配置后再进行链上联调。

业务接口、权限、事件、错误、核销签名、二维码格式和生成文件字段见 [接口文档](./docs/contract-api.md)。其中业务接口为开发约定，当前合约仅实现 `VERSION()`。

接口文档约定业务部署时，每次用密码学安全随机源生成新的非零 bytes32 `deploymentId`，传入目标构造函数、由链上 getter 返回，并将它和 `deploymentBlockHash` 写入共享配置。两端在读取业务数据、签名、模拟与交易前核验实例，核销签名和二维码均绑定该标识；本地重置后即使复用地址，也必须生成新标识。缓存按实例隔离，目录缓存校验块哈希后增量扫描。**这些仍是待实现约定：当前无参数构造、部署脚本及前端配置类型尚未包含实例字段，当前生成的六字段 JSON 不能直接用于业务签名。**

用户端、商家端和管理员界面的页面清单、操作流程、异常处理及联调验收要求见 [前端需求](./docs/frontend-requirements.md)。业务规则与页面需求已整理，功能实现及真实业务验收仍待完成。

## 工具参考

- [Hardhat 3 入门](https://hardhat.org/docs/getting-started)
- [Hardhat ethers 插件](https://hardhat.org/docs/plugins/hardhat-ethers)
- [Vite 入门](https://vite.dev/guide/)
