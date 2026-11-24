import {
  BrowserProvider,
  Contract,
  JsonRpcProvider,
  getAddress,
  verifyTypedData,
  type Eip1193Provider,
  type Provider,
  type ContractTransactionResponse,
  type TransactionReceipt,
} from 'ethers';
import { reactive } from 'vue';
import {
  address,
  domain,
  redeemTypes,
  validateDeployment,
  type Deployment,
  type Campaign,
  type Coupon,
  type CampaignRow,
  type CouponRow,
  type Redemption,
} from './protocol';

type Injected = Eip1193Provider & {
  on?: (event: string, listener: (...args: unknown[]) => void) => void;
  removeListener?: (
    event: string,
    listener: (...args: unknown[]) => void,
  ) => void;
};
declare global {
  interface Window {
    ethereum?: Injected;
  }
}
export class StaleContext extends Error {
  constructor() {
    super('账户、网络或页面已改变，请重试。');
  }
}
export const errorText = (error: unknown): string => {
  const e = (error ?? {}) as {
    code?: string | number;
    shortMessage?: string;
    message?: string;
    revert?: { name: string };
    data?: unknown;
  };
  if (e.code === 4001 || e.code === 'ACTION_REJECTED')
    return '已取消钱包操作，链上状态未因此改变。';
  if (e.code === 'INSUFFICIENT_FUNDS')
    return '本地测试 ETH 不足以支付 Gas，请补充余额后重试。';
  const messages: Record<string, string> = {
    UnauthorizedAdmin: '仅管理员可执行此操作。',
    InvalidAddress: '请输入有效的非零钱包地址。',
    UnsupportedAccount: '仅支持未委托的普通 EOA。',
    InvalidDeploymentId: '部署实例标识无效。',
    MerchantNotAuthorized: '商家未授权或已停用。',
    InvalidName: '活动名称须为 1～120 个 UTF-8 字节。',
    InvalidFaceValue: '活动面额须大于 0。',
    InvalidTotalSupply: '发行数量须大于 0。',
    InvalidExpiry: '到期时间已失效，请重新选择。',
    CampaignNotFound: '活动不存在。',
    CampaignExpired: '活动已到期。',
    AlreadyClaimed: '此钱包已领取过该活动。',
    SupplyExhausted: '优惠券已领完。',
    CouponNotFound: '优惠券不存在。',
    WrongMerchant: '当前钱包不是该券所属商家。',
    CouponAlreadyRedeemed: '优惠券已核销。',
    InvalidAuthorizationWindow: '授权时间窗口无效。',
    AuthorizationNotYetValid: '授权尚未生效。',
    AuthorizationExpired: '授权已到期，请用户重新签名。',
    InvalidOwnerSignature: '持券人签名无效。',
    InvalidPageSize: '分页大小无效。',
    InvalidCursor: '分页游标超出范围。',
  };
  return (
    messages[e.revert?.name ?? ''] ??
    e.shortMessage ??
    e.message ??
    '操作失败，请检查网络后重试。'
  );
};

export class CouponClient {
  readonly state = reactive({
    account: '',
    walletChain: 0n,
    supported: false,
    admin: false,
    merchant: false,
    walletError: '',
    revision: 0,
    busy: false,
    transaction: '',
    transactionText: '',
    uncertain: false,
  });
  readonly provider: JsonRpcProvider;
  private injected?: Injected;
  private connectionAttempt = 0;
  private pending?: {
    event: string;
    matches: (args: Record<string, unknown>) => boolean;
    method: string;
    args: unknown[];
    from: string;
    to: string;
    data: string;
  };
  private disconnectListener = () => {
    this.invalidate();
    this.state.walletError = '钱包已断开，请重新连接。';
  };
  private listeners: (() => void)[] = [];
  private walletListener = () => {
    this.invalidate();
    const revision = this.state.revision;
    void this.connect(false).catch((e) => {
      if (revision === this.state.revision && !(e instanceof StaleContext))
        this.state.walletError = errorText(e);
    });
  };
  constructor(
    readonly config: Deployment | undefined,
    readonly chainId: number,
    readonly rpcUrl: string,
  ) {
    this.provider = new JsonRpcProvider(rpcUrl, undefined, {
      cacheTimeout: -1,
    });
    this.provider.pollingInterval = 1000;
  }
  get deployment() {
    return validateDeployment(this.config, this.chainId);
  }
  get contract() {
    const d = this.deployment;
    return new Contract(d.address, d.abi, this.provider);
  }
  get key() {
    const d = this.deployment;
    return `${d.chainId}:${d.address.toLowerCase()}:${d.deploymentId.toLowerCase()}`;
  }
  guard(revision: number) {
    if (revision !== this.state.revision) throw new StaleContext();
  }
  invalidate() {
    this.state.revision++;
    this.state.admin = false;
    this.state.merchant = false;
    this.state.supported = false;
    this.state.account = '';
    if (!this.state.busy && !this.state.uncertain) {
      this.state.transaction = '';
      this.state.transactionText = '';
    }
    for (const listener of this.listeners) listener();
  }
  onInvalidate(listener: () => void) {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    };
  }
  async initialize() {
    this.bindWallet();
    await this.connect(false);
  }
  private bindWallet() {
    if (this.injected === window.ethereum) return;
    for (const event of ['accountsChanged', 'chainChanged'])
      this.injected?.removeListener?.(event, this.walletListener);
    this.injected?.removeListener?.('disconnect', this.disconnectListener);
    this.injected = window.ethereum;
    for (const event of ['accountsChanged', 'chainChanged'])
      this.injected?.on?.(event, this.walletListener);
    this.injected?.on?.('disconnect', this.disconnectListener);
  }
  destroy() {
    this.invalidate();
    this.connectionAttempt++;
    for (const event of ['accountsChanged', 'chainChanged'])
      this.injected?.removeListener?.(event, this.walletListener);
    this.injected?.removeListener?.('disconnect', this.disconnectListener);
    this.provider.destroy();
  }
  async connect(request = true) {
    this.bindWallet();
    if (!this.injected) {
      if (request) throw new Error('未检测到钱包，请安装或启用 MetaMask。');
      return;
    }
    let revision = this.state.revision;
    const attempt = ++this.connectionAttempt;
    const check = () => {
      this.guard(revision);
      if (attempt !== this.connectionAttempt) throw new StaleContext();
    };
    const accounts = (await this.injected.request({
      method: request ? 'eth_requestAccounts' : 'eth_accounts',
    })) as string[];
    const chain = BigInt(
      (await this.injected.request({ method: 'eth_chainId' })) as string,
    );
    check();
    const account = accounts[0] ? getAddress(accounts[0]) : '';
    if (account !== this.state.account || chain !== this.state.walletChain) {
      this.invalidate();
      revision = this.state.revision;
    }
    this.state.walletChain = chain;
    this.state.walletError = '';
    if (!accounts[0]) {
      this.state.account = '';
      return;
    }
    this.state.account = account;
    if (chain !== BigInt(this.chainId)) {
      this.state.walletError =
        '钱包网络不符，请切换到 Hardhat Local（31337）。';
      return;
    }
    const provider = new BrowserProvider(this.injected, undefined, {
      cacheTimeout: -1,
    });
    try {
      const code = await provider.getCode(this.state.account);
      check();
      this.state.supported = code === '0x';
      if (code !== '0x')
        this.state.walletError = '仅支持未委托的普通 EOA，请切换测试账户。';
      await this.refreshRoles(revision, check);
    } finally {
      provider.destroy();
    }
  }
  async switchNetwork() {
    if (!window.ethereum) throw new Error('未检测到钱包。');
    try {
      await window.ethereum.request({
        method: 'wallet_switchEthereumChain',
        params: [{ chainId: '0x7a69' }],
      });
    } catch (e) {
      if ((e as { code?: number }).code !== 4902) throw e;
      await window.ethereum.request({
        method: 'wallet_addEthereumChain',
        params: [
          {
            chainId: '0x7a69',
            chainName: 'Hardhat Local',
            nativeCurrency: { name: 'Test Ether', symbol: 'ETH', decimals: 18 },
            rpcUrls: [this.rpcUrl],
          },
        ],
      });
    }
    this.invalidate();
    await this.connect(false);
  }
  async assertInstance(provider: Provider = this.provider) {
    const d = this.deployment;
    const contract = new Contract(d.address, d.abi, provider);
    const [network, code, id, block] = await Promise.all([
      provider.getNetwork(),
      provider.getCode(d.address),
      contract.deploymentId(),
      provider.getBlock(d.deploymentBlock),
    ]);
    if (
      network.chainId !== BigInt(d.chainId) ||
      code === '0x' ||
      String(id).toLowerCase() !== d.deploymentId.toLowerCase() ||
      block?.hash?.toLowerCase() !== d.deploymentBlockHash.toLowerCase()
    ) {
      this.invalidate();
      throw new Error('部署实例已改变或不可用，请重新部署并刷新配置。');
    }
  }
  async refreshRoles(
    revision = this.state.revision,
    check: () => void = () => {},
  ) {
    await this.assertInstance();
    const account = this.state.account;
    if (!account) return;
    const [admin, merchant] = await Promise.all([
      this.contract.admin(),
      this.contract.isMerchant(account),
    ]);
    this.guard(revision);
    check();
    this.state.admin = getAddress(admin) === account;
    this.state.merchant = merchant;
  }
  async clock() {
    const block = await this.provider.getBlock('latest');
    if (!block) throw new Error('无法读取链上时间。');
    const system = BigInt(Math.floor(Date.now() / 1000));
    const blockTime = BigInt(block.timestamp);
    if (
      this.chainId === 31337 &&
      (system > blockTime ? system - blockTime : blockTime - system) > 5n
    )
      throw new Error(
        '链上时间与系统偏差超过 5 秒，请检查每秒出块和系统时钟。',
      );
    return { blockTime, effectiveNow: system > blockTime ? system : blockTime };
  }
  async campaign(
    id: bigint,
    blockTag?: number,
    account = this.state.account,
  ): Promise<CampaignRow> {
    const options = blockTag === undefined ? {} : { blockTag };
    const campaign = (await this.contract.getCampaign(id, options)) as Campaign;
    const active = await this.contract.isMerchant(campaign.merchant, options);
    const claimed = account
      ? await this.contract.hasClaimed(id, account, options)
      : false;
    return { campaign, active, claimed };
  }
  async coupon(id: bigint, blockTag?: number): Promise<CouponRow> {
    const coupon = (await this.contract.getCoupon(
      id,
      blockTag === undefined ? {} : { blockTag },
    )) as Coupon;
    return { ...(await this.campaign(coupon.campaignId, blockTag)), coupon };
  }
  private async wallet() {
    if (!this.state.account || !window.ethereum)
      throw new Error('请先连接钱包。');
    const revision = this.state.revision;
    const account = this.state.account;
    const provider = new BrowserProvider(window.ethereum, undefined, {
      cacheTimeout: -1,
    });
    const check = async () => {
      this.guard(revision);
      const accounts = (await provider.send('eth_accounts', [])) as string[];
      if (
        !accounts[0] ||
        getAddress(accounts[0]) !== account ||
        (await provider.getNetwork()).chainId !== BigInt(this.chainId)
      )
        throw new StaleContext();
      if ((await provider.getCode(account)) !== '0x')
        throw new Error('仅支持未委托的普通 EOA。');
      await this.assertInstance(provider);
      this.guard(revision);
    };
    try {
      await check();
      const signer = await provider.getSigner(account);
      return { provider, signer, check, account, revision };
    } catch (e) {
      provider.destroy();
      throw e;
    }
  }
  async transact(
    method: string,
    args: unknown[],
    expectedEvent: string,
    preflight: () => Promise<void>,
    eventMatch: (args: Record<string, unknown>) => boolean,
    ensureCurrent: () => void = () => {},
  ) {
    ensureCurrent();
    if (this.state.busy || this.state.uncertain)
      throw new Error('请先确认上一笔交易的结果。');
    this.state.busy = true;
    this.state.transaction = '';
    this.state.transactionText = '正在检查交易条件…';
    let wallet: Awaited<ReturnType<CouponClient['wallet']>> | undefined;
    try {
      wallet = await this.wallet();
      const contract = new Contract(
        this.deployment.address,
        this.deployment.abi,
        wallet.signer,
      );
      const fn = contract.getFunction(method);
      await preflight();
      ensureCurrent();
      await wallet.check();
      await fn.staticCall(...args);
      const gas = await fn.estimateGas(...args);
      const gasLimit = (gas * 12n) / 10n;
      const fee = await wallet.provider.getFeeData();
      const price = fee.maxFeePerGas ?? fee.gasPrice;
      if (price === null) throw new Error('无法估算 Gas 费用，请重试。');
      if ((await wallet.provider.getBalance(wallet.account)) < gasLimit * price)
        throw new Error('本地测试 ETH 不足以支付 Gas，请补充余额。');
      await preflight();
      await wallet.check();
      ensureCurrent();
      this.state.transactionText = '等待钱包确认…';
      const tx = (await fn(...args, {
        gasLimit,
      })) as ContractTransactionResponse;
      this.pending = {
        event: expectedEvent,
        matches: eventMatch,
        method,
        args,
        from: wallet.account,
        to: this.deployment.address,
        data: tx.data,
      };
      this.state.transaction = tx.hash;
      this.state.transactionText = '交易已提交，等待链上回执…';
      this.state.uncertain = true;
      let receipt: TransactionReceipt | null;
      try {
        receipt = await tx.wait(1, 120_000);
      } catch (error) {
        const e = error as {
          code?: string;
          cancelled?: boolean;
          receipt?: TransactionReceipt;
          replacement?: ContractTransactionResponse;
        };
        if (e.code !== 'TRANSACTION_REPLACED' || !e.receipt) {
          if (e.receipt?.status === 0) this.state.uncertain = false;
          throw error;
        }
        this.state.transaction = e.receipt.hash;
        if (
          e.cancelled ||
          e.replacement?.to?.toLowerCase() !== tx.to?.toLowerCase() ||
          e.replacement?.data !== tx.data ||
          e.replacement?.value !== tx.value
        ) {
          this.state.uncertain = false;
          throw new Error('交易被取消或替换为其他操作，未确认本次业务成功。');
        }
        receipt = e.receipt;
      }
      if (!receipt) throw new Error('暂未取得回执，请保留交易哈希并重新查询。');
      if (receipt.status === 0) this.state.uncertain = false;
      const changed = await this.confirmReceipt(
        receipt,
        expectedEvent,
        eventMatch,
        method,
        args,
      );
      const eventArgs = changed
        ? this.findEventArgs(receipt, expectedEvent, eventMatch)
        : undefined;
      this.state.uncertain = false;
      this.state.transactionText = changed
        ? '交易成功，已核对链上回执。'
        : '当前已是目标状态，已核对成功回执。';
      this.pending = undefined;
      return { receipt, changed, eventArgs };
    } catch (error) {
      this.state.transactionText = this.state.uncertain
        ? '交易结果暂未确认，请查询回执，勿重复提交。'
        : errorText(error);
      throw error;
    } finally {
      wallet?.provider.destroy();
      this.state.busy = false;
    }
  }
  private findEventArgs(
    receipt: TransactionReceipt,
    event: string,
    matches: (args: Record<string, unknown>) => boolean,
  ): Record<string, unknown> | undefined {
    const logs = receipt.logs.filter(
      (l) => l.address.toLowerCase() === this.deployment.address.toLowerCase(),
    );
    for (const l of logs) {
      const parsed = this.contract.interface.parseLog(l);
      if (
        parsed &&
        parsed.name === event &&
        matches(parsed.args as unknown as Record<string, unknown>)
      ) {
        return parsed.args as unknown as Record<string, unknown>;
      }
    }
    return undefined;
  }
  async confirmReceipt(
    receipt: TransactionReceipt,
    event: string,
    matches: (args: Record<string, unknown>) => boolean,
    method?: string,
    args: unknown[] = [],
  ) {
    if (receipt.status !== 1) throw new Error('交易执行失败，状态已回滚。');
    await this.assertInstance();
    const logs = receipt.logs.filter(
      (l) => l.address.toLowerCase() === this.deployment.address.toLowerCase(),
    );
    const events = logs
      .map((l) => this.contract.interface.parseLog(l))
      .filter(Boolean);
    if (
      events.some(
        (e) =>
          e!.name === event &&
          matches(e!.args as unknown as Record<string, unknown>),
      )
    )
      return true;
    if (
      method === 'setMerchantStatus' &&
      events.length === 0 &&
      (await this.contract.isMerchant(args[0])) === args[1]
    ) {
      return false;
    }
    throw new Error('回执未包含匹配的业务事件，请核查交易，勿直接重发。');
  }
  async checkPending() {
    if (!this.state.transaction) return;
    await this.assertInstance();
    const receipt = await this.provider.getTransactionReceipt(
      this.state.transaction,
    );
    if (!receipt) throw new Error('交易尚未取得回执，请稍后再查。');
    if (receipt.status !== 1) {
      this.state.uncertain = false;
      this.state.transactionText = '交易执行失败，状态已回滚。';
      this.pending = undefined;
      return;
    }
    const pending = this.pending;
    if (!pending)
      throw new Error('缺少原交易上下文，请按交易哈希核对链上记录。');
    const tx = await this.provider.getTransaction(receipt.hash);
    if (
      tx?.from.toLowerCase() !== pending.from.toLowerCase() ||
      tx.to?.toLowerCase() !== pending.to.toLowerCase() ||
      tx.data !== pending.data ||
      tx.value !== 0n
    )
      throw new Error('交易调用与原操作不符，请核查。');
    await this.confirmReceipt(
      receipt,
      pending.event,
      pending.matches,
      pending.method,
      pending.args,
    );
    this.state.uncertain = false;
    this.pending = undefined;
    this.state.transactionText =
      '交易成功，已核对回执与业务结果，请刷新页面数据。';
  }
  async signingRow(
    id: bigint,
    account: string,
  ): Promise<{
    row: CouponRow;
    clock: { blockTime: bigint; effectiveNow: bigint };
  }> {
    const row = await this.coupon(id);
    if (address(row.coupon.owner) !== account)
      throw new Error('当前钱包不是持券人。');
    if (row.coupon.redeemed) throw new Error('优惠券已核销。');
    if (!row.active) throw new Error('所属商家已停用。');
    const clock = await this.clock();
    if (clock.effectiveNow >= row.campaign.expiresAt)
      throw new Error('活动已到期。');
    return { row, clock };
  }
  async sign(id: bigint): Promise<Redemption> {
    const wallet = await this.wallet();
    try {
      const { row, clock } = await this.signingRow(id, wallet.account);
      await wallet.check();
      const deadline =
        clock.blockTime + 300n < row.campaign.expiresAt
          ? clock.blockTime + 300n
          : row.campaign.expiresAt;
      if (clock.effectiveNow >= deadline)
        throw new Error('授权窗口已到期，请重试。');
      const message = {
        deploymentId: this.deployment.deploymentId,
        couponId: id,
        merchant: row.campaign.merchant,
        issuedAt: clock.blockTime,
        deadline,
      };
      const signature = await wallet.signer.signTypedData(
        domain(this.deployment),
        redeemTypes,
        message,
      );
      await wallet.check();
      const { clock: after } = await this.signingRow(id, wallet.account);
      if (after.blockTime < clock.blockTime || after.effectiveNow >= deadline)
        throw new Error('签名等待期间授权已失效，请重新生成。');
      if (
        getAddress(
          verifyTypedData(
            domain(this.deployment),
            redeemTypes,
            message,
            signature,
          ),
        ) !== wallet.account
      )
        throw new Error('签名与持券人不符。');
      return {
        schema: 'coupon-redemption',
        chainId: String(this.chainId),
        contractAddress: this.deployment.address,
        ...message,
        couponId: id.toString(),
        issuedAt: clock.blockTime.toString(),
        deadline: deadline.toString(),
        signature,
      };
    } finally {
      wallet.provider.destroy();
    }
  }
  async validateOwnQr(q: Redemption) {
    const wallet = await this.wallet();
    try {
      const { clock } = await this.signingRow(
        BigInt(q.couponId),
        wallet.account,
      );
      if (
        clock.blockTime < BigInt(q.issuedAt) ||
        clock.effectiveNow >= BigInt(q.deadline)
      )
        throw new Error('授权已到期或链状态已改变，请重新生成。');
      await wallet.check();
    } finally {
      wallet.provider.destroy();
    }
  }
  async validateQr(q: Redemption) {
    const wallet = await this.wallet();
    try {
      const row = await this.coupon(BigInt(q.couponId));
      if (
        address(q.merchant) !== wallet.account ||
        address(row.campaign.merchant) !== wallet.account
      )
        throw new Error('当前钱包不是该券所属商家。');
      const status = await this.contract.verifyCoupon(
        BigInt(q.couponId),
        wallet.account,
      );
      const reasons: Record<string, string> = {
        '0': '优惠券不存在。',
        '2': '优惠券已核销。',
        '3': '活动已到期。',
        '4': '商家已停用。',
        '5': '不是所属商家。',
      };
      if (status.status !== 1n)
        throw new Error(reasons[String(status.status)] ?? '无法确认券状态。');
      const clock = await this.clock();
      if (
        BigInt(q.deadline) > row.campaign.expiresAt ||
        BigInt(q.issuedAt) > clock.blockTime ||
        clock.effectiveNow >= BigInt(q.deadline)
      )
        throw new Error('授权未生效或已到期，请用户重新生成。');
      if (
        getAddress(
          verifyTypedData(domain(this.deployment), redeemTypes, q, q.signature),
        ) !== getAddress(row.coupon.owner)
      )
        throw new Error('持券人签名无效。');
      await wallet.check();
      return row;
    } finally {
      wallet.provider.destroy();
    }
  }
}
