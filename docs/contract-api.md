# 智能合约接口文档

本文约定电子优惠券系统的合约接口、数据结构与前端接入方式，依据为 [BeforeCoding.md](../BeforeCoding.md) 和已确定的业务需求。

页面入口和操作需求见 [前端功能与交互需求](./frontend-requirements.md)，管理员使用独立管理员端（`apps/admin-web`，开发端口 5175）的商家管理界面。

**当前合约源码已实现本文约定的业务接口、数据结构、事件、自定义错误和 EIP-712 核销签名。2026-11-09 的本地检查中，合约编译、合约 TypeScript 类型检查通过，106 项合约自动化测试通过；这些检查不代表前端或完整业务流程已验收。**

快速定位：[接口总览](#4-接口总览) · [写接口](#5-写接口) · [查询与分页](#6-只读与分页接口) · [签名与二维码](#8-核销签名与二维码) · [完整定义](#12-完整-solidity-接口定义) · [验收清单](#13-业务验收清单)。

## 1. 通用约定

| 项目 | 约定 |
| --- | --- |
| 合约 | `CouponSystem`，源码为 `packages/contracts/contracts/CouponSystem.sol` |
| 编译器 | Solidity `0.8.28` |
| 构造函数 | `constructor(bytes32 deploymentId_)`，要求非零实例标识，部署交易发送者成为管理员；部署脚本每次生成新的随机标识 |
| 本地网络 | chainId `31337`，RPC `http://127.0.0.1:8545`；`npm run chain` 使用每 1000 毫秒出块的 `localNode` 配置 |
| 交互 | 两个前端通过 ethers.js 调用合约，钱包提供身份、消息签名和交易签名 |
| ID | 活动 ID、优惠券 ID 分别全局递增，从 1 开始，0 表示不存在 |
| 金额 | 人民币“分”，20 元传入 `2000`，面额不是随交易支付的 ETH |
| 时间 | Unix 秒级时间戳，以 `block.timestamp` 为业务判断依据 |
| 整数 | 链上 `uint256` 在 ethers.js 中按 `bigint` 处理；JSON 中使用十进制字符串，避免精度丢失 |
| 只读权限 | 所有人可查询，包括商家停用和活动到期后的历史查询 |
| 写入 | 均为 `nonpayable`，失败回滚全部状态且不产生成功业务事件 |

页面以元输入和展示面额，使用 `parseUnits(value, 2)`、`formatUnits(value, 2)` 转换，避免浮点数乘法。日期输入转换为秒级时间戳后提交。

所有写交易仍需支付本地测试 ETH 作为 Gas，nonpayable 只表示不随调用转入 ETH，不表示免费交易。管理员、商家、领取用户均须事先准备余额；核销交易由商家付 Gas，用户签署 EIP-712 消息不消耗 Gas。账户准备见 [README](../README.md#本地测试账户与-gas)。

### 1.1 本地出块与前端时间基准

本地演示节点配置为 `mining: { auto: false, interval: 1000 }`：按每秒固定周期打包交易，无交易时产生空区块。关闭逐交易立即挖矿，避免短时间连续交易把时间戳人为推进到未来。测试用的进程内 `default` 网络保持原自动挖矿行为；不要将只读查询或本地钱包签名当作触发出块的操作。启动与重启步骤见 README。

前端定义 `systemNow = Math.floor(Date.now() / 1000)`，保守预检时间 `effectiveNow = max(latestBlock.timestamp, systemNow)`。活动到期输入、授权剩余时间和签名后的超时检查均使用 effectiveNow，合约仍以交易执行区块的 block.timestamp 为准。

在本项目每秒出块的 31337 环境，生成授权前后若最新区块时间与浏览器时间相差超过 5 秒，停止生成并提示检查本地节点出块和系统时钟；该阈值是本地演示的健康检查，不适用于其他出块周期的网络。不要从浏览器时间直接填写一个领先链上时间的 issuedAt 来绕过检查，也不要削弱合约截止时间校验。时间敏感读取应获取新结果，避免复用缓存的旧区块；示例关闭 provider 请求缓存。

定时出块和时间预检不能保证排队中的交易一定成功。签名等待或打包期间跨过截止时间时，仍应给出到期提示并要求重新生成授权。

每秒出块会持续增加空区块。第 7 节的 2000 区块只限制单次 RPC 查询范围，不代表商家目录已经完整，也不等于历史记录的一页。管理员目录和记录页面分别按第 7.2 节自动扫描，不能把最新一个区间的结果当作全部历史。

### 1.2 钱包兼容性

课程项目仅支持未设置代码或委托的普通 EOA，由该账户直接部署、签名和发送写交易。不支持智能合约钱包、ERC-1271、账户抽象、转发交易或 EIP-7702 委托账户；钱包产品名称不能替代账户类型检查。公开只读查询不受此限制。

前端连接及每次写入、签名前查询账户代码，非 `0x` 时禁用业务操作并提示改用普通测试 EOA。代码为空只是预检，不能证明地址一定由私钥控制。目标合约在构造和各写入口检查 `msg.sender == tx.origin && msg.sender.code.length == 0`，不满足时抛出 `UnsupportedAccount(msg.sender)`，防止合约钱包（包括构造期间）领券后无法核销。此检查仅限定直接调用的账户兼容范围；管理员、商家权限仍按 msg.sender 校验，不能用 tx.origin 代替权限主体。

管理员授权时对目标商家做空代码预检，并由参与者确认使用普通 EOA；合约在 active 为 true 时拒绝已有代码的商家地址。地址是否具有私钥不能通过链上代码长度证明。账户后续设置委托后可能暂时无法操作，须恢复为受支持的普通 EOA；不提供跨账户迁券。二维码采用第 8 节的 65 字节 ECDSA 签名，不增加 ERC-1271 验签路径。

## 2. 业务规则

### 2.1 管理员与商家

- 部署者为管理员，只有管理员可授权、停用和恢复商家。
- 商家状态初始均为未授权；管理员如需发行优惠券，也先授权自己的钱包。
- 创建活动时检查调用者的当前商家授权状态，活动商家由 `msg.sender` 确定。
- 领取、核销时也检查活动所属商家的当前授权状态。
- 商家停用后，禁止创建新活动，其已有活动也禁止领取和核销。
- 恢复授权后，满足其他条件的活动和优惠券恢复使用；发行量、领取记录、归属和核销状态保持原样。
- 仅券所属活动的商家能核销该券，其他已授权商家也无权核销。

### 2.2 活动、领取与归属

- 活动创建入参为 `name`、`faceValue`、`totalSupply`、`expiresAt`，创建后固定，需要调整时创建新活动。
- 同一活动下所有券共用到期时间，领取和核销均要求 `block.timestamp < expiresAt`，达到截止时间即不可操作。
- 商家恢复授权不会延长到期时间。停用和到期后历史信息仍可查询。
- 每个钱包在同一活动最多领取一张，不同活动分别计算；核销后也不能在同一活动再次领取。
- “每人限领”在合约中按钱包地址实现，不代表现实身份去重。
- 领取数量不得超过发行总量。领完只影响继续领取，不影响已领取券在有效期内核销。
- 领取者取 `msg.sender`，领取后固定绑定该钱包，不提供转赠或转让操作。
- 管理员、商家和其他受支持 EOA 的领取资格均按相同的地址与活动规则判断，账户兼容条件见第 1.2 节。

### 2.3 核销与授权

用户通过持券钱包签署核销授权，用户端生成二维码，所属商家扫码后提交核销交易。

合约同时检查优惠券存在、未核销、调用者是所属商家、商家当前已授权、活动未到期、授权时间窗口有效、签名来自持券钱包。核销成功后更新状态与统计并记录事件。

二维码授权窗口不超过 5 分钟，且不晚于活动到期时间。过期后可重新签名生成二维码，优惠券归属和核销状态不因此改变。每张券只能成功核销一次。

## 3. 数据结构

字段名称和顺序均属于接口约定，完整 Solidity 定义见第 12 节。结构体在 ABI 中按 tuple 编码。

### 3.1 活动 `Campaign`

| 字段 | Solidity 类型 | 含义 |
| --- | --- | --- |
| `id` | `uint256` | 活动 ID |
| `merchant` | `address` | 创建活动的商家 |
| `name` | `string` | 活动名称，1～120 个 UTF-8 字节 |
| `faceValue` | `uint256` | 固定面额，单位为分，必须大于 0 |
| `totalSupply` | `uint256` | 固定发行总量，必须大于 0 |
| `claimedCount` | `uint256` | 累计领取数量，核销后不减少 |
| `redeemedCount` | `uint256` | 累计核销数量 |
| `expiresAt` | `uint256` | 统一到期时间，创建时必须晚于链上当前时间 |
| `createdAt` | `uint256` | 创建时间 |

始终满足 `redeemedCount <= claimedCount <= totalSupply`，剩余量为 `totalSupply - claimedCount`。前端去除名称首尾空白后再校验和提交，合约按字节长度校验，不把 UTF-8 字节数当作中文字数。

### 3.2 优惠券 `Coupon`

| 字段 | Solidity 类型 | 含义 |
| --- | --- | --- |
| `id` | `uint256` | 优惠券 ID |
| `campaignId` | `uint256` | 所属活动 ID |
| `owner` | `address` | 领取钱包，领取后固定 |
| `claimedAt` | `uint256` | 领取时间 |
| `redeemed` | `bool` | 是否已核销 |
| `redeemedAt` | `uint256` | 核销时间，未核销时为 0 |
| `redeemedBy` | `address` | 核销商家，未核销时为零地址 |

面额、商家、到期时间从所属活动查询。到期与停用状态根据当前链上时间和商家授权状态计算，`redeemed` 仅表示是否已经核销。

### 3.3 预检结果 `CouponVerification`

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `status` | `VerificationStatus` | 预检状态 |
| `campaignId` | `uint256` | 所属活动 |
| `merchant` | `address` | 实际所属商家 |
| `owner` | `address` | 实际持券人 |
| `faceValue` | `uint256` | 面额，单位为分 |
| `expiresAt` | `uint256` | 活动到期时间 |

| 值 | 枚举名称 | 含义 |
| --- | --- | --- |
| 0 | `NotFound` | 优惠券不存在 |
| 1 | `Redeemable` | 券状态与商家符合条件，仍须验证签名授权 |
| 2 | `Redeemed` | 已核销 |
| 3 | `Expired` | 活动已到期 |
| 4 | `MerchantDisabled` | 所属商家未授权或已停用 |
| 5 | `WrongMerchant` | 查询传入的商家不是所属商家 |

判断顺序：不存在 → 非所属商家 → 已核销 → 商家停用 → 活动到期 → 可进入授权校验。多个条件同时成立时返回最先匹配的状态。

status 是预检的首要结果，不是完整状态集合，也不是详情接口。商家识别到存在的券后，继续使用 campaignId 调用 getCampaign 获取活动名称等信息，并调用 getCoupon 获取核销时间、核销商家等信息。用户个人券的多个状态标签使用 getCoupon、getCampaign、isMerchant 的组合数据独立计算，不能只用这个单一枚举。

## 4. 接口总览

下表列出的接口均已在当前 `CouponSystem` 合约中实现；部署配置中的 ABI 从编译产物生成。

| 分组 | 接口 | 类型 | 权限 |
| --- | --- | --- | --- |
| 基础 | `VERSION()` | 只读 | 所有人 |
| 基础 | `deploymentId()` | 只读 | 所有人 |
| 管理 | `admin()` | 只读 | 所有人 |
| 管理 | `isMerchant(address)` | 只读 | 所有人 |
| 管理 | `setMerchantStatus(address,bool)` | 交易 | 管理员 |
| 活动 | `createCampaign(string,uint256,uint256,uint256)` | 交易 | 已授权商家 |
| 活动 | `getCampaign(uint256)` | 只读 | 所有人 |
| 活动 | `getCampaignCount()` | 只读 | 所有人 |
| 列表 | `getCampaignIds(uint256,uint256)` | 只读 | 所有人 |
| 列表 | `getMerchantCampaignIds(address,uint256,uint256)` | 只读 | 所有人 |
| 领取 | `claimCoupon(uint256)` | 交易 | 满足领取条件的普通 EOA |
| 领取 | `hasClaimed(uint256,address)` | 只读 | 所有人 |
| 优惠券 | `getCoupon(uint256)` | 只读 | 所有人 |
| 列表 | `getUserCouponIds(address,uint256,uint256)` | 只读 | 所有人 |
| 验证 | `verifyCoupon(uint256,address)` | 只读 | 所有人 |
| 核销 | `redeemCoupon(uint256,uint256,uint256,bytes)` | 交易 | 所属活动的已授权商家 |

## 5. 写接口

以下各写接口先执行第 1.2 节的直接 EOA 调用检查，再执行本节业务检查。

### 5.1 商家授权

`setMerchantStatus(address merchant, bool active)`

仅管理员可调用，merchant 不能为零地址。true 表示授权或恢复，false 表示停用。通过调用权限、地址和账户兼容检查后，相同状态重复设置成功但不改变状态、不重复产生事件。实际变化产生 `MerchantStatusChanged`，不修改已有业务记录。

active 为 true 时检查目标商家代码为空，否则抛出 UnsupportedAccount(merchant)。该接口允许无事件的成功回执：status 为 1 后重新读取 isMerchant，达到目标状态即确认成功；没有事件时提示“当前已是目标状态”。若有事件须核对地址和目标值。无事件不等于交易失败，也不能伪造历史状态变更事件。

管理员页面在输入地址或准备操作时查询 isMerchant，只有当前为 true 才允许停用，当前为 false 时只提供授权或恢复操作。界面不得把重复设置的成功回执描述为状态已发生变化；并发修改导致提交时已经是目标状态时，刷新后提示“当前已是目标状态”。从未产生状态变化事件的地址不会因此加入链上历史商家列表。

### 5.2 创建活动

`createCampaign(string name, uint256 faceValue, uint256 totalSupply, uint256 expiresAt) returns (uint256 campaignId)`

检查顺序：调用者已授权 → 名称为 1～120 个 UTF-8 字节 → 面额大于 0 → 发行量大于 0 → 到期时间晚于当前链上时间。

前端提交前必须要求 `expiresAt > max(latestBlock.timestamp, Math.floor(Date.now() / 1000))`，不能只与可能滞后的旧区块时间比较。钱包确认和交易打包会继续消耗时间，合约仍重新校验；届时已到期则回滚并提示重新选择截止时间。

成功生成活动 ID，保存入参、商家及创建时间，累计领取和核销数量初始为 0，产生 `CampaignCreated`。

### 5.3 领取优惠券

`claimCoupon(uint256 campaignId) returns (uint256 couponId)`

检查顺序：活动存在 → 所属商家已授权 → 活动未到期 → 当前钱包未领取 → 尚有发行余量。

成功生成券 ID，保存 owner 和领取时间，增加 `claimedCount`，标记该钱包的领取资格已使用，产生 `CouponClaimed`。

### 5.4 核销优惠券

`redeemCoupon(uint256 couponId, uint256 issuedAt, uint256 deadline, bytes ownerSignature)`

| 参数 | 含义 |
| --- | --- |
| `couponId` | 券 ID |
| `issuedAt` | 授权起始时间，取生成授权时最新区块时间 |
| `deadline` | 授权截止时间 |
| `ownerSignature` | 对第 8 节类型化数据签署的 65 字节签名 |

商家取 `msg.sender`，不能通过入参指定其他钱包冒充商家。

检查顺序：券存在 → 调用者为所属商家 → 尚未核销 → 商家仍获授权 → 活动未到期 → 授权窗口合法 → 授权已生效且未到期 → 持券人签名正确。

成功更新 `redeemed = true`、`redeemedAt = block.timestamp`、`redeemedBy = msg.sender`，活动 `redeemedCount` 加 1，产生 `CouponRedeemed`，保留归属与领取记录。

**创建与领取的 Solidity 返回值不是浏览器发送交易后直接得到的 ID。** 浏览器得到交易响应，必须等待成功回执，再从对应事件读取新 ID；不能依赖提交前模拟预测的 ID。

## 6. 只读与分页接口

| 方法 | 返回值 | 约定 |
| --- | --- | --- |
| `VERSION()` | `string` | 当前返回 `"0.1.0"` |
| `deploymentId()` | `bytes32` | 部署时固定的非零随机实例标识，不可修改，生成与校验见第 11 节 |
| `admin()` | `address` | 管理员钱包 |
| `isMerchant(account)` | `bool` | 当前授权状态，未授权地址和零地址返回 false |
| `getCampaign(campaignId)` | `Campaign` | 不存在时抛出 `CampaignNotFound` |
| `getCampaignCount()` | `uint256` | 所有活动数量，包含到期和商家停用的活动 |
| `getCoupon(couponId)` | `Coupon` | 不存在时抛出 `CouponNotFound` |
| `hasClaimed(campaignId,account)` | `bool` | 先检查活动存在，再检查 account 非零；核销后仍返回 true |
| `verifyCoupon(couponId,merchant)` | `CouponVerification` | 使用入参 merchant 做预检，不依赖只读调用发送者 |

`verifyCoupon` 对不存在、到期、已核销、停用和非所属商家等业务状态返回第 3.3 节结果，不因这些状态抛错。不存在时其余字段为零值；存在但不可核销时仍返回真实业务数据。merchant 为零地址时，已存在券返回 WrongMerchant。

预检不接收签名，也不证明授权有效。商家端还需携带授权参数模拟 `redeemCoupon`，最终以实际交易执行结果为准。

三种列表接口均返回 `(uint256[] ids, uint256 nextCursor, uint256 total)`：

| 方法 | 范围 |
| --- | --- |
| `getCampaignIds(cursor,size)` | 所有活动 |
| `getMerchantCampaignIds(merchant,cursor,size)` | 指定商家的全部活动 |
| `getUserCouponIds(owner,cursor,size)` | 指定钱包领取的全部券，包含到期和已核销券 |

分页规则：

- cursor 从 0 开始，为列表下标；size 为 1～100，否则抛出 `InvalidPageSize`。
- 按创建或领取先后顺序排列，新记录追加至末尾，列表不因到期或停用删除记录。
- total 为列表总长度，nextCursor 为本页之后的下标，即数学意义上的 `min(cursor + size, total)`。实现时先限制实际取数长度，避免加法溢出。
- cursor 等于 total 时返回空数组和 total；大于 total 时抛出 `InvalidCursor`。
- nextCursor 大于或等于 total 表示当前快照已读完。
- 按地址查询先检查非零地址，再检查 size 和 cursor；无记录的合法地址在 cursor 为 0 时返回空数组、0、0。
- 全局列表先检查 size，再检查 cursor。
- 页面读取详情后再判断可领取性、到期、停用和个人状态。
- 要求多页一致快照时，为各次查询指定相同 `blockTag`。

### 6.1 前端最新优先与状态筛选

合约的正序存储和游标语义保持上述约定，前端默认最新优先展示全部状态，并提供“仅看可领取”或“仅看可用”筛选。

反向读取步骤如下，三种列表使用同一算法：

1. 固定区块快照 B，先以 cursor = 0、size = 1 查询 total；total 为 0 时直接结束。
2. 设 end = total，页面批量大小 pageSize 默认为 20（不得超过 100）。
3. start = end > pageSize ? end - pageSize : 0，以 cursor = start、size = end - start、blockTag = B 查询正序切片，将返回 ids 反转后按顺序展示；先判断后相减，避免在边界处先产生负值。
4. 将 end 更新为 start，继续读更早记录；end = 0 时读完。这个反向读取流程使用自己的 end，不能把合约为正序读取返回的 nextCursor 当作反向游标。

只有反转每个从列表尾部取得的切片，才能保证跨页最新优先；只对从 0 开始的第一页排序不能达到相同效果。刷新列表时重新固定 B 和 total，新记录在刷新后进入列表，避免翻页过程中重复或漏项。

状态筛选在获取详情、商家状态和时间后进行，连接钱包后“可领取”还需排除已经领取的活动。为避免一次加载扫描全部历史，每次加载动作最多读取 5 个合约页，详情请求并发上限为 5；未找到匹配项但尚未扫描到开头时提示“当前已加载范围无匹配项，可继续加载”，不能显示全局无结果。当前可用性在操作前重新读取，不以固定历史快照授权交易。

## 7. 事件与历史记录

完整事件参数及顺序见第 12 节。

| 事件 | 时机 | indexed 字段 |
| --- | --- | --- |
| `MerchantStatusChanged` | 商家状态实际变化 | merchant |
| `CampaignCreated` | 创建活动成功 | campaignId、merchant |
| `CouponClaimed` | 领取成功 | couponId、campaignId、owner |
| `CouponRedeemed` | 核销成功 | couponId、owner、merchant |

创建事件包含名称、面额、发行量、到期及创建时间；领取事件包含领取时间；核销事件包含活动 ID 和核销时间。

从共用部署配置的 deploymentBlock 开始，限定当前合约地址，分段查询区块日志。用户按 owner 查询领取和核销事件，商家按 merchant 查询活动与核销事件。管理员可从商家状态事件收集地址，再查询当前授权状态。

记录唯一键为 `chainId + contractAddress + deploymentId + transactionHash + logIndex`，ethers.js 日志下标属性为 `index`。回执解析时先检查日志地址，避免混入其他合约事件；发生链重组时重新核对日志。历史以真实事件为依据，当前可用性重新读取合约状态。

### 7.1 日志分段、顺序和活动筛选

- 页面记录按 `(blockNumber, logIndex)` 倒序展示，即最新记录在上方。合并领取与核销等多种事件时，先统一合并和排序，不能按事件种类分组后直接拼接。
- 首次加载固定区块上界 B，从 B 向 deploymentBlock 反向扫描。每次 RPC 日志查询区间最多 2000 个区块（包含首尾）。先检查 B < deploymentBlock，此时直接完成；否则 end 初始为 B。设实际跨度为 span（1～2000），令 start = end - deploymentBlock >= span - 1 ? end - (span - 1) : deploymentBlock；仅在已确认 end >= deploymentBlock 后计算差值。查询 [start, end] 全部成功后，start === deploymentBlock 则完成；否则才令 end = start - 1。不得用负数作为下一次 RPC 的区块号。
- 2000 是客户端的初始上限，不表示所有 RPC 服务都支持该范围。遇到范围限制、结果过大或超时时将跨度减半后重试同一未完成区间；单区块仍失败时停止该范围并提示，不能跳过区块或伪装成空结果。其他网络错误使用有界重试并保留游标。
- 同一区间涉及多个事件过滤器时，全部查询成功后才推进游标；按唯一键去重，避免重试产生重复记录。扫描是否继续及结果是否完整，遵循第 7.2 节相应页面的规则。
- CouponRedeemed 的 indexed 参数为 couponId、owner、merchant。campaignId 是非 indexed 字段，按活动筛选核销记录时先按商家或用户查询，再对解码后的 campaignId 做前端二次过滤，不能把它传入 RPC topics 作为活动索引。
- CouponClaimed 的 campaignId 已 indexed，领取记录可按其事件 ABI 构造活动过滤条件；不同事件不能共用错误的参数位置。
- 活动过滤后当前已加载范围为空、但更早区块尚未扫描时，仍提示可继续加载。新事件出现后由刷新产生新的上界，缓存和游标按网络、合约、deploymentId、账户、事件及筛选条件隔离；链重组或本地链重置后重新核对并清理相应缓存。

边界计算可使用下列前端辅助函数。nextEnd 为 null 表示当前区间是最后一个；只有当前区间的所有查询成功后，才提交这个 nextEnd。前端 bigint 可以表示负数，但负区块号不是此扫描算法的合法 RPC 参数；向无符号实现移植时也必须先判断再做减法。

```typescript
function nextLogRange(
  deploymentBlock: bigint,
  end: bigint,
  span: bigint = 2000n,
): { fromBlock: bigint; toBlock: bigint; nextEnd: bigint | null } | null {
  if (deploymentBlock < 0n || end < 0n || span < 1n || span > 2000n) {
    throw new Error("非法日志扫描边界。");
  }
  if (end < deploymentBlock) return null;

  const fromBlock = end - deploymentBlock >= span - 1n
    ? end - (span - 1n)
    : deploymentBlock;
  return {
    fromBlock,
    toBlock: end,
    nextEnd: fromBlock === deploymentBlock ? null : fromBlock - 1n,
  };
}
```

### 7.2 不同页面的自动扫描策略

**管理员商家目录：** 首次加载固定 B，自动逐段扫描 MerchantStatusChanged 直到 deploymentBlock，跨过所有空区间，不设置手动“继续加载”的正常分页中断，也不受历史记录的 10 区间预算限制。收集全部曾发生状态变化的商家地址、去重后，用同一 B 的 isMerchant 查询构建完整快照；实际操作前另查当前状态。扫描过程中可以展示部分结果与进度，但必须标注“扫描中，列表尚不完整”，不能将尚未发现的地址判断为从未授权。到达部署区块后才标记“已完整扫描至 B”，全部为空也只有此时才能显示无商家。

目录某段查询失败时保留已确认的范围和地址，显示“扫描未完成”并允许恢复失败处；错误重试入口不等于正常分页的“继续加载”。切换网络、账户、合约或离开界面时可以取消任务，不能将取消后的部分目录缓存标记为完整。扫描固定到 B 后即可完成，不持续追逐增长的区块头；刷新时从新的区块范围增量补齐，并在重组或本地重置时重新核对缓存。

目录使用 IndexedDB 持久缓存，键包含 chainId、合约地址、deploymentId。保存已发现地址、完整性标记、已扫描范围、快照区块号及哈希；中断的扫描另存恢复游标，不能标记为完整。复用或恢复任何缓存前先验证第 11 节的部署实例和缓存快照块哈希；完整缓存再自动补扫 `(上次 B, 本次 B]`，最后按本次 B 重新查询全部已知地址的状态。快照哈希不匹配、无法验证或链高度回退时丢弃该缓存，从 deploymentBlock 重建。旧授权状态不能直接作为当前操作资格。

持久缓存减少重复打开的成本，但首次冷启动仍随链历史增长：跨度 2000 时，约一天 44 段、七天 303 段、三十天 1296 段，另有边界、重试和状态查询开销。本课程短期演示保留事件目录，不增加商家分页接口；不能宣称缓存消除了长期冷启动成本。迁移到长期运行环境时再评估合约商家目录或索引服务。

**用户领取/使用记录、商家核销记录：** 一页默认 20 条。初次加载和每次“继续加载”都先消费已缓存的匹配记录，再自动从当前 end 向更早区块扫描；直到得到一页记录、到达 deploymentBlock，或本次完成 10 个区间，任一条件成立时结束本次加载。空区间和活动筛选后无匹配的区间都自动跨过，不能让用户为每一个空区间点击一次。

同一区间的多个事件过滤器整体成功算一个完成区间；减小跨度后的成功区间也计入 10 个预算。失败重试不推进 end，每个失败位置最多执行 12 次查询尝试后显示错误并保留恢复位置，避免无界循环。2000 是跨度上限，较小跨度可能导致一次加载覆盖的历史时间范围变短，界面应显示已经扫描的范围。

单一区间返回超过一页的记录时，保留完整且已排序去重的区间结果，先展示 20 条，剩余记录留在缓存供下一页消费；不能只保留首屏记录后直接丢弃已经越过游标的剩余记录。到达 10 区间预算但尚未扫完时，展示已有匹配项、扫描进度和继续加载入口；当前范围没有匹配项时明确提示尚有更早历史。只有扫描到底且没有剩余缓存记录时，才能宣称没有更多匹配记录。

## 8. 核销签名与二维码

### 8.1 EIP-712 数据

签名域：

| 字段 | 值 |
| --- | --- |
| `name` | `BlockchainCouponSystem` |
| `version` | 字符串 `"1"`，表示签名域协议 |
| `chainId` | 当前部署网络 |
| `verifyingContract` | 当前 CouponSystem 部署地址 |

签名域协议值与 VERSION 的应用版本字符串分别管理。类型名称与字段顺序固定为：

`RedeemCoupon(bytes32 deploymentId,uint256 couponId,address merchant,uint256 issuedAt,uint256 deadline)`

deploymentId 为第 11 节已核验的当前实例标识，couponId 为当前券，merchant 从链上活动读取。先通过第 1.1 节的出块与时钟健康检查，再取最新区块时间作为 issuedAt，deadline 取 `min(issuedAt + 300, campaign.expiresAt)`。请求签名前与签名返回后都以 effectiveNow 检查 `effectiveNow < deadline`；等待期间已到期的授权不得展示为有效二维码，必须重新生成。

合约除检查商家、券状态及活动有效期外，还必须检查：

- `issuedAt < deadline`；
- `deadline - issuedAt <= 300`；
- `deadline <= campaign.expiresAt`；
- `issuedAt <= block.timestamp < deadline`；
- 按当前链、当前合约地址、合约自身不可变 deploymentId 及 msg.sender 重建签名数据，恢复的地址等于 coupon.owner。redeemCoupon 的四个入参不变，实例标识由合约自身填入，不能信任调用者提供的旧标识。

起始时间是持有人签名声明的时间，合约检查其窗口，不声称能证明钱包实际点击签名的时刻；未来窗口开始前不可使用。

采用普通外部账户的 ECDSA 签名，长度为 65 字节。实现使用成熟密码学库校验签名格式和低 s 值，格式错误和签名人不符统一映射为 `InvalidOwnerSignature`。域隔离与券的一次性核销状态共同限制跨域使用和重复核销；[EIP-712 标准](https://eips.ethereum.org/EIPS/eip-712)本身不提供业务重放保护。

### 8.2 二维码 JSON

二维码编码为 UTF-8 JSON：

| 字段 | JSON 类型 | 约定 |
| --- | --- | --- |
| `schema` | string | 固定为 `coupon-redemption` |
| `chainId` | string | 十进制整数，例如 `"31337"` |
| `contractAddress` | string | 当前部署地址 |
| `deploymentId` | string | 当前实例标识，0x 开头的 32 字节非零十六进制值 |
| `couponId` | string | 正整数的十进制字符串 |
| `merchant` | string | 所属活动商家 |
| `issuedAt` | string | 授权起始时间，秒 |
| `deadline` | string | 授权截止时间，秒 |
| `signature` | string | 0x 开头的 65 字节签名 |

商家端先校验 schema、地址格式、uint256 范围内的十进制整数字符串、deploymentId 格式和签名长度。链、合约及 deploymentId 必须匹配商家端信任的部署配置与链上 getter，不能直接调用二维码指定的任意合约。

从合约重新读取归属、面额、状态及所属商家，确认二维码 merchant 与链上商家及当前商家钱包一致；预检、模拟成功后再发送交易。

二维码在准备使用时生成。截图中的短期授权在有效窗口内仍可由所属商家使用，安全性不依赖图片无法复制。

### 8.3 用户端签名示例

以下示例要求业务接口已经实现并重新部署，返回可编码为二维码的 JSON 字符串。传入已发现的钱包 EIP-1193 provider。

```typescript
import {
  BrowserProvider,
  Contract,
  getAddress,
  verifyTypedData,
  type Eip1193Provider,
} from "ethers";
import { chainId, deployment } from "@/contracts";

const redeemTypes = {
  RedeemCoupon: [
    { name: "deploymentId", type: "bytes32" },
    { name: "couponId", type: "uint256" },
    { name: "merchant", type: "address" },
    { name: "issuedAt", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
};

function readBusinessDeployment() {
  if (!deployment) throw new Error("请先部署合约并刷新配置。");
  if (
    !("deploymentId" in deployment) ||
    typeof deployment.deploymentId !== "string" ||
    !/^0x[0-9a-fA-F]{64}$/.test(deployment.deploymentId) ||
    /^0x0{64}$/.test(deployment.deploymentId) ||
    !("deploymentBlockHash" in deployment) ||
    typeof deployment.deploymentBlockHash !== "string" ||
    !/^0x[0-9a-fA-F]{64}$/.test(deployment.deploymentBlockHash)
  ) {
    throw new Error("部署配置缺少有效实例标识，请完成业务部署并刷新配置。");
  }
  return {
    ...deployment,
    deploymentId: deployment.deploymentId,
    deploymentBlockHash: deployment.deploymentBlockHash,
  };
}

async function assertDeploymentInstance(
  provider: BrowserProvider,
  contract: Contract,
  config: ReturnType<typeof readBusinessDeployment>,
) {
  const network = await provider.getNetwork();
  if (network.chainId !== BigInt(config.chainId)) {
    throw new Error("请切换到部署合约的网络。");
  }
  if (await provider.getCode(config.address) === "0x") {
    throw new Error("部署地址没有合约代码，请重新部署并刷新配置。");
  }
  const id: string = await contract.getFunction("deploymentId")();
  const block = await provider.getBlock(config.deploymentBlock);
  if (
    id.toLowerCase() !== config.deploymentId.toLowerCase() ||
    block?.hash?.toLowerCase() !== config.deploymentBlockHash.toLowerCase()
  ) {
    throw new Error("部署实例已改变，请刷新部署配置并清理旧授权。");
  }
}

async function assertOrdinaryEoa(provider: BrowserProvider, account: string) {
  if (await provider.getCode(account) !== "0x") {
    throw new Error("仅支持未委托的普通 EOA，请切换本地测试账户。");
  }
}

function assertRedeemable(status: bigint): void {
  const reasons: Record<string, string> = {
    "0": "优惠券不存在。",
    "2": "优惠券已经核销。",
    "3": "优惠券所属活动已到期。",
    "4": "所属商家当前未获授权或已停用。",
    "5": "当前商家不是该券所属商家。",
  };
  if (status !== 1n) {
    throw new Error(reasons[status.toString()] ?? "无法识别的优惠券状态。");
  }
}

async function readSigningClock(provider: BrowserProvider) {
  const block = await provider.getBlock("latest");
  if (!block) throw new Error("无法获取链上时间。");
  const blockTime = BigInt(block.timestamp);
  const systemNow = BigInt(Math.floor(Date.now() / 1000));
  const skew = blockTime > systemNow ? blockTime - systemNow : systemNow - blockTime;
  if (chainId === 31337 && skew > 5n) {
    throw new Error("本地链时间与系统时钟偏差过大，请检查每秒出块配置及系统时钟。");
  }
  return {
    blockTime,
    effectiveNow: blockTime > systemNow ? blockTime : systemNow,
  };
}

async function createRedemptionQr(
  injected: Eip1193Provider,
  couponId: bigint,
): Promise<string> {
  const config = readBusinessDeployment();

  const provider = new BrowserProvider(injected, undefined, { cacheTimeout: -1 });
  const currentNetwork = await provider.getNetwork();
  if (currentNetwork.chainId !== BigInt(chainId)) {
    throw new Error("请切换到部署合约的网络。");
  }

  const signer = await provider.getSigner();
  const ownerAddress = getAddress(await signer.getAddress());
  await assertOrdinaryEoa(provider, ownerAddress);
  const contract = new Contract(config.address, config.abi, provider);
  await assertDeploymentInstance(provider, contract, config);
  const coupon = await contract.getFunction("getCoupon")(couponId);
  if (getAddress(coupon.owner) !== ownerAddress) {
    throw new Error("当前钱包不是优惠券持有人。");
  }

  const campaign = await contract.getFunction("getCampaign")(coupon.campaignId);
  const check = await contract.getFunction("verifyCoupon")(couponId, campaign.merchant);
  assertRedeemable(check.status);

  const clock = await readSigningClock(provider);
  const issuedAt = clock.blockTime;
  const expiresAt = BigInt(campaign.expiresAt);
  // 预检之后时间仍会推进，旧区块时间也可能落后于系统时间。
  if (clock.effectiveNow >= expiresAt) {
    throw new Error("优惠券所属活动已到期。");
  }
  const deadline = issuedAt + 300n < expiresAt ? issuedAt + 300n : expiresAt;

  const domain = {
    name: "BlockchainCouponSystem",
    version: "1",
    chainId: currentNetwork.chainId,
    verifyingContract: config.address,
  };
  const message = {
    deploymentId: config.deploymentId,
    couponId, merchant: campaign.merchant, issuedAt, deadline,
  };
  if (clock.effectiveNow >= deadline) {
    throw new Error("核销授权已到期，请重新生成二维码。");
  }
  const signature = await signer.signTypedData(domain, redeemTypes, message);

  const afterNetwork = await provider.getNetwork();
  const accounts: string[] = await provider.send("eth_accounts", []);
  if (
    afterNetwork.chainId !== currentNetwork.chainId ||
    !accounts[0] ||
    getAddress(accounts[0]) !== ownerAddress
  ) {
    throw new Error("钱包账户或网络已改变，请重新生成二维码。");
  }
  await assertOrdinaryEoa(provider, ownerAddress);
  await assertDeploymentInstance(provider, contract, config);
  if (getAddress(verifyTypedData(domain, redeemTypes, message, signature)) !== ownerAddress) {
    throw new Error("核销授权签名与持券钱包不符。");
  }
  const afterCheck = await contract.getFunction("verifyCoupon")(couponId, campaign.merchant);
  assertRedeemable(afterCheck.status);

  const afterSign = await readSigningClock(provider);
  if (afterSign.blockTime < issuedAt) {
    throw new Error("链状态已改变，请刷新后重新生成二维码。");
  }
  if (afterSign.effectiveNow >= deadline) {
    throw new Error("签名等待期间授权已到期，请重新生成二维码。");
  }

  return JSON.stringify({
    schema: "coupon-redemption",
    chainId: currentNetwork.chainId.toString(),
    contractAddress: config.address,
    deploymentId: config.deploymentId,
    couponId: couponId.toString(),
    merchant: campaign.merchant,
    issuedAt: issuedAt.toString(),
    deadline: deadline.toString(),
    signature,
  });
}
```

用户拒绝签名时不生成授权。签名等待过久、商家停用或其他交易先核销，均可能使后续交易失败；交易执行时重新校验全部条件。

示例展示二维码签名所需的部署实例校验和 EIP-712 签名生成。两端配置适配器及业务页面已接入实例字段；共用实现位于 `shared/frontend`，二维码生命周期位于用户端 `RedemptionQr.vue`。验证范围见 [前端验证记录](./frontend-verification.md)。

### 8.4 二维码展示期间的失效处理

展示时至少每秒按 effectiveNow 更新剩余时间；达到 deadline 或活动 expiresAt 时立即隐藏可扫描图像，显示已过期并提供主动重新生成入口。页面从后台恢复（visibilitychange、pageshow）时先隐藏旧码并重新核对时间、账户、网络、实例及券状态，不能等待后台被节流的旧定时器恢复才判定有效。

账户切换、断开连接、网络或部署实例变化立即清除旧二维码和未完成生成任务；用上下文版本号阻止旧异步结果再次显示。检测到券已核销、商家停用、活动到期或账户不再受支持时隐藏二维码。通过事件订阅并配合最多 5 秒间隔的状态复核更新；RPC 失败、时间健康检查失败或状态尚未核实时隐藏可扫描图像，标注“状态未确认”，恢复读取后重新验证。卸载组件时移除定时器和订阅。

不在后台自动请求新签名。隐藏、关闭或重新生成二维码只改变本地展示，不会撤销已经签署的授权；其截图仍可能在原窗口内由所属商家使用，合约始终执行完整校验。

## 9. 错误与交易处理

### 9.1 自定义错误

| 错误签名 | 触发条件 |
| --- | --- |
| `UnauthorizedAdmin(address caller)` | 非管理员修改商家状态 |
| `InvalidAddress()` | 要求有效地址的操作传入零地址 |
| `UnsupportedAccount(address account)` | 构造或写入不是受支持的直接 EOA 调用，或授权有代码的商家地址 |
| `InvalidDeploymentId()` | 构造函数的实例标识为零 |
| `MerchantNotAuthorized(address merchant)` | 创建、领取或核销涉及商家未授权 |
| `InvalidName()` | 名称长度不在 1～120 个 UTF-8 字节内 |
| `InvalidFaceValue()` | 面额为 0 |
| `InvalidTotalSupply()` | 发行量为 0 |
| `InvalidExpiry(uint256 expiresAt)` | 创建时到期时间不晚于当前链上时间 |
| `CampaignNotFound(uint256 campaignId)` | 活动不存在 |
| `CampaignExpired(uint256 campaignId)` | 活动已到期 |
| `AlreadyClaimed(uint256 campaignId,address account)` | 重复领取 |
| `SupplyExhausted(uint256 campaignId)` | 发行量已领完 |
| `CouponNotFound(uint256 couponId)` | 券不存在 |
| `WrongMerchant(uint256 couponId,address caller)` | 非所属商家尝试核销 |
| `CouponAlreadyRedeemed(uint256 couponId)` | 重复核销 |
| `InvalidAuthorizationWindow()` | 窗口为空、超过 300 秒或晚于活动到期时间 |
| `AuthorizationNotYetValid(uint256 issuedAt)` | 尚未到授权起始时间 |
| `AuthorizationExpired(uint256 deadline)` | 已达到授权截止时间 |
| `InvalidOwnerSignature()` | 签名格式错误或签名人不符 |
| `InvalidPageSize(uint256 size)` | size 不在 1～100 |
| `InvalidCursor(uint256 cursor,uint256 total)` | cursor 超出列表长度 |

负数或超出 uint256 范围的数值可能在 ABI 编码阶段被拒绝，不会形成合约自定义错误。构造先检查调用账户再检查非零实例标识。各写入口先检查账户兼容性，创建、领取、核销的后续顺序见第 5 节；授权商家时再依次检查管理员权限、非零地址、active 为 true 时的目标账户代码。

### 9.2 前端状态

按“等待钱包确认 → 已提交 → 链上成功或失败”展示，拿到交易哈希不代表业务成功。

- 使用 `await tx.wait()` 获取回执，确认存在且 status 为 1。创建、领取、核销必须解析当前合约对应事件后刷新状态；成功回执缺少预期事件时保留哈希并核查 ABI、地址和实际调用，不盲目重发。
- setMerchantStatus 是事件规则的例外：重复目标状态允许无事件成功，按第 5.1 节读取 isMerchant 确认，不能将未找到事件视为失败。
- 核销必须使用当前所属商家的 Signer 绑定合约做 `redeemCoupon.staticCall(...)`，然后用同一 Signer 发送交易，见第 10.1 节。Provider 默认身份的模拟不能作为该商家操作的验证结果。模拟通过仍可能因并发或时间变化在实际交易中失败。
- 用户拒绝连接、签名或交易时保持原业务状态，不自动重发交易。
- 使用当前 ABI 解码回滚；将网络不符、RPC 故障、余额不足与业务错误分别提示。
- 交易取消或替换时追踪替换后的回执和实际调用内容，不沿用旧哈希判断成功。
- 暂未取得回执时先查询原交易，避免把超时当失败后重复提交。

## 10. 前端调用顺序

| 场景 | 调用顺序 |
| --- | --- |
| 管理商家 | admin → 比较当前钱包 → 验证目录缓存后增量补扫，无有效缓存则固定 B 完整扫描到 deploymentBlock → 查询 isMerchant 构建目录；操作前重查当前状态，仅为 true 才开放停用 → setMerchantStatus → 回执及目标状态（允许无事件） |
| 创建活动 | 检查网络与 isMerchant → 校验四项入参及 expiresAt > effectiveNow → createCampaign → 回执 → 解析 CampaignCreated 的 ID |
| 浏览活动 | 通过配置 RPC 固定区块 B 和 total → 从尾部反向读取 getCampaignIds → 分批 getCampaign → 查询商家状态；连接后再查询 hasClaimed → 最新优先展示并按状态筛选 |
| 我的活动 | 连接商家钱包 → 固定 B 和 total → 从尾部反向读取 getMerchantCampaignIds → getCampaign + isMerchant → 最新优先展示并按状态筛选，操作前重查当前状态 |
| 领取 | claimCoupon → 回执 → 解析 CouponClaimed 的 ID → 刷新个人券与余量 |
| 个人券 | 从列表尾部读取 getUserCouponIds → getCoupon → getCampaign → isMerchant；独立计算已核销、商家停用和到期标签 |
| 展示二维码 | 检查普通 EOA、实例、owner、实时状态和时钟健康 → 读取一次 clock 并复用其 effectiveNow 做签名前检查 → 签名（包含 deploymentId）→ 重查账户、网络、实例、券状态及 afterSign 时间 → 有效才生成二维码并按第 8.4 节持续复核 |
| 验证核销 | 校验二维码及实例 → verifyCoupon；若存在，再 getCampaign + getCoupon + isMerchant 获取名称、核销详情及完整状态 → 用已确认的所属商家 Signer 模拟 → 同一 Signer 发送 redeemCoupon → 回执和事件 → 刷新状态 |
| 历史记录 | 固定 B，向 deploymentBlock 反向扫描 → 自动跨过空段，每次最多完成 10 个区间或填满 20 条 → 解码筛选活动、合并去重和倒序展示 → 保存剩余缓存与游标 |

公开活动浏览不要求连接钱包，使用项目配置的 RPC 读取。领取、个人优惠券、个人记录和生成二维码要求连接钱包。切换钱包账户或网络后，清理原账户领取资格、个人券及未使用二维码等页面状态并重新查询。页面展示时间不替代交易执行时的链上时间。

所有业务流程先按第 11 节验证当前部署实例；写入还需检查普通 EOA、当前身份和 Gas 余额。部署者是管理员；管理员授权、商家创建/核销、用户领取均使用各自有本地测试 ETH 的账户。面额不作为交易 value，所有业务调用保持 value 为 0。余额预检使用当前手续费估计与 gasLimit，不能以“余额大于零”保证足够；余额不足时按 README 补充本地测试 ETH。

### 10.1 商家模拟与发送身份

只读详情可使用普通 Provider。核销模拟必须绑定已核实的所属商家 Signer，实际发送也复用该 Signer；不要对 Provider 绑定的合约直接模拟后据此报 WrongMerchant。以下片段与第 8.3 节共用 imports、部署实例和 EOA 检查辅助函数，输入是已按第 8.2 节校验并转换类型的载荷。应在商家点击确认后调用。

```typescript
type RedemptionInput = {
  chainId: bigint;
  contractAddress: string;
  deploymentId: string;
  couponId: bigint;
  merchant: string;
  issuedAt: bigint;
  deadline: bigint;
  signature: string;
};

async function submitRedemption(
  injected: Eip1193Provider,
  qr: RedemptionInput,
) {
  const config = readBusinessDeployment();
  if (
    qr.chainId !== BigInt(config.chainId) ||
    getAddress(qr.contractAddress) !== getAddress(config.address) ||
    qr.deploymentId.toLowerCase() !== config.deploymentId.toLowerCase()
  ) throw new Error("二维码不属于当前部署实例。");

  const provider = new BrowserProvider(injected, undefined, { cacheTimeout: -1 });
  const signer = await provider.getSigner();
  const merchant = getAddress(await signer.getAddress());
  const contract = new Contract(config.address, config.abi, signer);
  const assertContext = async () => {
    await assertDeploymentInstance(provider, contract, config);
    const accounts: string[] = await provider.send("eth_accounts", []);
    if (!accounts[0] || getAddress(accounts[0]) !== merchant) {
      throw new Error("商家账户已改变，请重新验证二维码。");
    }
    await assertOrdinaryEoa(provider, merchant);
  };
  await assertContext();
  const check = await contract.getFunction("verifyCoupon")(qr.couponId, merchant);
  assertRedeemable(check.status);
  const campaign = await contract.getFunction("getCampaign")(check.campaignId);
  if (
    merchant !== getAddress(qr.merchant) ||
    merchant !== getAddress(campaign.merchant)
  ) throw new Error("当前钱包不是优惠券所属商家。");
  if (!await contract.getFunction("isMerchant")(merchant)) {
    throw new Error("商家当前未获授权或已停用。");
  }

  const args = [qr.couponId, qr.issuedAt, qr.deadline, qr.signature] as const;
  const redeem = contract.getFunction("redeemCoupon");
  await redeem.staticCall(...args); // msg.sender 为此 Signer 对应的商家。
  await assertContext();
  const tx = await redeem(...args); // 与模拟使用同一个已绑定的 Signer。
  const receipt = await tx.wait();
  if (!receipt || receipt.status !== 1) throw new Error("核销交易未成功。");
  // 调用方按第 9.2 节解析本合约 CouponRedeemed 并刷新状态。
  return receipt;
}
```

账户/网络事件发生时页面须取消当前操作上下文；钱包确认期间仍可能变化，交易执行由合约再次检查 msg.sender、签名与时间。模拟不是锁定状态或预留核销资格。领取、创建和管理交易也必须绑定各自已确认的 EOA Signer。

## 11. ABI 与部署配置

本地链运行期间执行：

```powershell
npm run contracts:deploy:local
```

当前部署脚本输出 `packages/contracts/deployments/localhost.json`，包含下表八个字段。合约和部署脚本已实现实例标识生成、回执校验与链上实例核对；两端前端配置类型已包含八字段，业务调用前验证当前链、地址代码、实例标识和部署块哈希。

| 字段 | JSON 类型 | 含义 |
| --- | --- | --- |
| contractName | string | CouponSystem |
| chainId | number | 当前本地网络为 31337 |
| address | string | 部署地址 |
| abi | array | 实际编译生成的 ABI |
| transactionHash | string | 部署交易哈希 |
| deploymentBlock | number | 部署区块号 |
| deploymentId | string | 部署脚本每次部署新生成的非零 bytes32，与链上 getter 一致 |
| deploymentBlockHash | string | 成功部署回执对应区块的哈希 |

部署配置中 chainId 使用 number，二维码中使用十进制字符串，比较时转换为相同整数类型。

两端 `src/contracts/index.ts` 已导出 chainId、rpcUrl、deployment。无匹配文件时 deployment 为 undefined，页面仍可构建和启动。加载 JSON 只表示拥有配置，调用前需核对实际网络与地址字节码。

合约接口变更后，重新编译、测试和部署；开发页面刷新配置，生产构建重新打包。实际调用 ABI 使用部署配置中由编译产物生成的 ABI。

当前部署脚本每次部署使用密码学安全随机源生成新的 32 字节非零 deploymentId（ethers 的 randomBytes(32)），作为构造入参，合约保存为 public immutable。禁止用时间戳、地址或固定常量代替随机标识，禁止重用上次的标识。构造函数校验非零；随机性与不重用由部署流程负责。部署成功后脚本核对 getter，并将该值及回执 blockHash 写入共用配置。

首次读取业务数据、连接钱包及每次签名/写入/模拟前，检查网络、地址字节码、deploymentId() 与可信配置一致，并核对 deploymentBlock 的块哈希。字段缺失、ABI 无该 getter、getter 或哈希不匹配时禁止业务操作，提示重新部署并刷新配置；配置本身不是由二维码提供。签名返回和页面恢复时再次核对。所有缓存包含实例标识，切换实例即取消旧请求、清理旧二维码及个人状态，不能把旧缓存迁移到新实例。

本地链重启后重新部署、生成新标识并刷新两端配置；旧签名即使链 ID、地址和券 ID 被复用，也因签名消息中的 deploymentId 不同而不能通过验签。仅清缓存不足以防止已截图的签名重放。手动复用标识或恢复同一部署快照不构成新实例，本机制不宣称撤销该实例原本仍有效的签名。

## 12. 完整 Solidity 接口定义

以下定义统一实现目标，保存在文档中供开发参考，不包含业务实现，也不会自动加入现有 ABI。

```solidity
// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

interface ICouponSystem {
    enum VerificationStatus {
        NotFound,
        Redeemable,
        Redeemed,
        Expired,
        MerchantDisabled,
        WrongMerchant
    }

    struct Campaign {
        uint256 id;
        address merchant;
        string name;
        uint256 faceValue;
        uint256 totalSupply;
        uint256 claimedCount;
        uint256 redeemedCount;
        uint256 expiresAt;
        uint256 createdAt;
    }

    struct Coupon {
        uint256 id;
        uint256 campaignId;
        address owner;
        uint256 claimedAt;
        bool redeemed;
        uint256 redeemedAt;
        address redeemedBy;
    }

    struct CouponVerification {
        VerificationStatus status;
        uint256 campaignId;
        address merchant;
        address owner;
        uint256 faceValue;
        uint256 expiresAt;
    }

    error UnauthorizedAdmin(address caller);
    error InvalidAddress();
    error UnsupportedAccount(address account);
    error InvalidDeploymentId();
    error MerchantNotAuthorized(address merchant);
    error InvalidName();
    error InvalidFaceValue();
    error InvalidTotalSupply();
    error InvalidExpiry(uint256 expiresAt);
    error CampaignNotFound(uint256 campaignId);
    error CampaignExpired(uint256 campaignId);
    error AlreadyClaimed(uint256 campaignId, address account);
    error SupplyExhausted(uint256 campaignId);
    error CouponNotFound(uint256 couponId);
    error WrongMerchant(uint256 couponId, address caller);
    error CouponAlreadyRedeemed(uint256 couponId);
    error InvalidAuthorizationWindow();
    error AuthorizationNotYetValid(uint256 issuedAt);
    error AuthorizationExpired(uint256 deadline);
    error InvalidOwnerSignature();
    error InvalidPageSize(uint256 size);
    error InvalidCursor(uint256 cursor, uint256 total);

    event MerchantStatusChanged(address indexed merchant, bool active);
    event CampaignCreated(
        uint256 indexed campaignId,
        address indexed merchant,
        string name,
        uint256 faceValue,
        uint256 totalSupply,
        uint256 expiresAt,
        uint256 createdAt
    );
    event CouponClaimed(
        uint256 indexed couponId,
        uint256 indexed campaignId,
        address indexed owner,
        uint256 claimedAt
    );
    event CouponRedeemed(
        uint256 indexed couponId,
        address indexed owner,
        address indexed merchant,
        uint256 campaignId,
        uint256 redeemedAt
    );

    function VERSION() external view returns (string memory);
    function deploymentId() external view returns (bytes32);
    function admin() external view returns (address);
    function isMerchant(address account) external view returns (bool);
    function setMerchantStatus(address merchant, bool active) external;

    function createCampaign(
        string calldata name,
        uint256 faceValue,
        uint256 totalSupply,
        uint256 expiresAt
    ) external returns (uint256 campaignId);

    function getCampaign(uint256 campaignId)
        external view returns (Campaign memory);
    function getCampaignCount() external view returns (uint256);

    function getCampaignIds(uint256 cursor, uint256 size)
        external view returns (
            uint256[] memory ids, uint256 nextCursor, uint256 total
        );

    function getMerchantCampaignIds(
        address merchant, uint256 cursor, uint256 size
    ) external view returns (
        uint256[] memory ids, uint256 nextCursor, uint256 total
    );

    function claimCoupon(uint256 campaignId)
        external returns (uint256 couponId);
    function hasClaimed(uint256 campaignId, address account)
        external view returns (bool);
    function getCoupon(uint256 couponId)
        external view returns (Coupon memory);

    function getUserCouponIds(
        address owner, uint256 cursor, uint256 size
    ) external view returns (
        uint256[] memory ids, uint256 nextCursor, uint256 total
    );

    function verifyCoupon(uint256 couponId, address merchant)
        external view returns (CouponVerification memory);

    function redeemCoupon(
        uint256 couponId,
        uint256 issuedAt,
        uint256 deadline,
        bytes calldata ownerSignature
    ) external;
}
```

## 13. 业务验收清单

下表包含合约、前端和联调验收要求。合约自动化、前端边界测试和测试钱包驱动的本地链浏览器闭环已验证；本表仍是完整验收要求，不代表每项都已人工验收。具体证据与限制见 [前端验证记录](./frontend-verification.md)。

| 场景 | 预期 |
| --- | --- |
| 初始身份 | admin 为部署者，商家状态初始为 false |
| 授权与越权 | 管理员可授权，非管理员被拒绝，零地址被拒绝 |
| 创建活动 | 已授权商家和合法参数成功，入参固定，产生事件 |
| 非法参数 | 空或超长名称、零金额、零发行量和已到期时间被拒绝 |
| 领取 | 归属正确、ID 唯一、累计领取加 1、产生事件 |
| 重复领取 | 同钱包同活动拒绝，核销后也不能再领 |
| 最后一张并发领取 | 仅一笔成功，累计领取不超过总量 |
| 停用与恢复 | 停用后创建、领取、核销受阻，恢复不重置数据 |
| 活动到期 | 到达 expiresAt 即拒绝领取和核销，历史仍可查 |
| 非所属商家 | 即使已授权也不能核销其他商家的券 |
| 正常核销 | 持券人签名有效，正确更新状态、统计并产生事件 |
| 签名篡改 | 修改券 ID、商家、issuedAt、deadline 任一字段均不能通过 |
| 签名身份与域 | 非持券人、跨链或跨合约签名不能通过 |
| 授权时间 | 未来窗口、到达 deadline、超过 300 秒或超出活动到期时间均被拒绝 |
| 重复与并发核销 | 每张券最多成功核销一次 |
| 分页 | 空列表、末页、结束游标、越界、非法 size 均符合第 6 节 |
| 历史 | 用户和商家可筛选真实事件、交易哈希，不因到期停用丢失 |
| 前端失败状态 | 拒签、回滚、网络故障及交易替换不误报成功 |
| 本地空闲时间 | 无交易时区块号和时间戳仍推进，空闲后不会使用已过期的旧签名窗口 |
| 本地连续交易 | 快速提交多笔交易后，定时打包仍保持链与系统时间接近，不因逐交易增加时间戳而误判时钟异常 |
| 前端到期预检 | 晚于旧区块时间但早于系统当前时间的活动截止时间不能通过表单校验 |
| 签名等待截止 | 签名返回时 effectiveNow 达到 deadline 则不输出可用二维码，具体券状态分别提示 |
| 详情与多维状态 | 商家能查询活动名称及核销详情，个人券按组合数据显示多个不可用原因 |
| 管理员无状态变更 | 当前未授权的地址不启用停用，重复目标状态不被描述为发生了新授权变化 |
| 最新优先 | 从尾部反向读取时跨页无重复、无遗漏；筛选未扫完时不显示全局无结果 |
| 日志加载 | 反向区间包含首尾且跨度不超过 2000，范围失败缩小重试，不漏区块；活动筛选遵守事件实际索引 |
| 商家目录完整性 | 自动扫描到部署区块，发现早于最新 2000 区块的商家；未扫完不得显示完整或将未发现地址视为未授权 |
| 稀疏历史首屏 | 自动跨过空段，最多 10 个成功区间内发现旧记录；区间返回超过 20 条时不丢弃后续缓存 |
| 日志零边界 | B < deploymentBlock 直接结束；B < 1999、deploymentBlock = 0、单区块区间均不生成负区块号 |
| 签名读取次数 | 无状态变化的成功路径在签名前复用 clock，签名后保留复核，共两次 readSigningClock 调用 |
| EOA 兼容性 | 普通 EOA 直接调用正常；合约钱包、构造期间的合约调用、转发和委托账户写入被拒绝，不能先领券再因不兼容而卡住 |
| 部署实例 | 零标识部署失败，每次实际部署生成新随机标识；同链同地址新实例不能接受旧实例签名，篡改二维码标识亦不通过 |
| 实例读取与缓存 | 旧配置缺字段、getter 不符或部署块哈希不符时阻止业务；缓存快照无法验证或链回退时重建 |
| 商家模拟身份 | 所属商家 Signer 模拟及发送均成功；错误商家模拟失败，不能依赖 Provider 默认 from 得出核销结论 |
| Gas | 三个角色预备本地余额；无余额时明确提示补充，面额不作 ETH 支付，授权消息签名不消耗 Gas |
| 重复设置商家 | status 为 1 且无事件仍按当前目标状态确认成功；有事件时核对参数，其他写操作仍要求预期业务事件 |
| 目录增量缓存 | 完整目录通过实例及快照哈希校验后只补扫新增区间，不完整缓存不能冒充完整；首次冷启动仍扫描所有范围 |
| 展示中二维码 | 到期、核销、停用或上下文变化隐藏；后台恢复先复核，RPC 失败标记未确认，隐藏不宣称撤销已签署授权 |

## 14. 技术参考

- [Solidity 0.8.28 ABI 规范](https://docs.soliditylang.org/en/v0.8.28/abi-spec.html)：结构体、事件及错误编码。
- [EIP-712](https://eips.ethereum.org/EIPS/eip-712)：类型化签名与签名域。
- [ethers.js Signer](https://docs.ethers.org/v6/api/providers/#Signer-signTypedData)：消息签名。
- [ethers.js Contract](https://docs.ethers.org/v6/api/contract/)：合约调用和日志。
- [ethers.js 单位转换](https://docs.ethers.org/v6/api/utils/#about-units)：金额转换。
- [OpenZeppelin ECDSA 与 EIP712](https://docs.openzeppelin.com/contracts/5.x/api/utils/cryptography)：合约验签实现参考。
- [Hardhat mining 配置](https://hardhat.org/docs/reference/configuration#simulated-network-options)：自动与定时出块。
