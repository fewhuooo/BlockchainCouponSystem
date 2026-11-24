import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Interface, MaxUint256, Wallet } from 'ethers';
import {
  moneyInput,
  uint,
  parseQr,
  validateDeployment,
  statusReasons,
  type Deployment,
  type CampaignRow,
} from '../../shared/frontend/protocol.ts';
import {
  logRange,
  scanRange,
  HistoryList,
  ReverseList,
  MerchantDirectory,
} from '../../shared/frontend/lists.ts';
import { indexedDB } from 'fake-indexeddb';
import { CouponClient, errorText } from '../../shared/frontend/client.ts';
const d: Deployment = {
  contractName: 'CouponSystem',
  chainId: 31337,
  address: '0x0000000000000000000000000000000000000001',
  abi: ['function deploymentId() view returns(bytes32)'],
  transactionHash: `0x${'1'.repeat(64)}`,
  deploymentBlock: 0,
  deploymentId: `0x${'2'.repeat(64)}`,
  deploymentBlockHash: `0x${'3'.repeat(64)}`,
};
test('金额使用整数分，拒绝浮点格式和 uint256 溢出', () => {
  assert.equal(moneyInput('12.34'), 1234n);
  assert.equal(moneyInput('0.01'), 1n);
  for (const value of ['0', '1.001', '1e3', '-1', 'NaN'])
    assert.throws(() => moneyInput(value));
  assert.equal(uint(MaxUint256.toString()), MaxUint256);
  assert.throws(() => uint((MaxUint256 + 1n).toString()));
});
test('拒绝旧配置、旧实例二维码和非法授权窗口', () => {
  assert.equal(validateDeployment(d, 31337), d);
  assert.throws(() =>
    validateDeployment({ ...d, deploymentId: undefined } as any, 31337),
  );
  const q = {
    schema: 'coupon-redemption',
    chainId: '31337',
    contractAddress: d.address,
    deploymentId: d.deploymentId,
    couponId: '1',
    merchant: d.address,
    issuedAt: '100',
    deadline: '400',
    signature: `0x${'1'.repeat(130)}`,
  };
  assert.equal(parseQr(JSON.stringify(q), d).deadline, '400');
  for (const invalid of [
    { deploymentId: `0x${'4'.repeat(64)}` },
    { deadline: '401' },
    { couponId: 1 },
    { couponId: '0' },
    { signature: '0x12' },
    { chainId: '1' },
  ])
    assert.throws(() => parseQr(JSON.stringify({ ...q, ...invalid }), d));
});
test('多个不可用原因独立展示，不被单一状态覆盖', () => {
  const row = {
    active: false,
    claimed: true,
    campaign: { expiresAt: 100n, claimedCount: 1n, totalSupply: 1n },
  } as CampaignRow;
  assert.deepEqual(statusReasons(row, 100n), [
    '商家已停用',
    '已到期',
    '已领取',
    '已领完',
  ]);
});
test('事件扫描首块和停止边界不会产生负区块', () => {
  assert.equal(logRange(10, 9, 2000), null);
  assert.deepEqual(logRange(0, 0, 2000), { start: 0, end: 0, next: null });
  assert.deepEqual(logRange(0, 2000, 2000), { start: 1, end: 2000, next: 0 });
});
test('日志查询失败缩小同一区间，所有过滤器成功后才推进', async () => {
  const calls: any[] = [];
  const client = {
    deployment: d,
    provider: {
      getLogs: async (filter: any) => {
        calls.push(filter);
        if (filter.toBlock - filter.fromBlock > 499) throw new Error('range');
        return [];
      },
    },
  } as unknown as CouponClient;
  const result = await scanRange(
    client,
    5000,
    0,
    [{ topics: ['a'] }, { topics: ['b'] }],
    () => {},
  );
  assert.equal(result.start, 4501);
  assert.equal(result.next, 4500);
  assert.ok(calls.every((c) => c.toBlock === 5000));
});
test('倒序分页跨页保持最新优先并限制每次扫描预算', async () => {
  const client = {
    assertInstance: async () => {},
    provider: {
      getBlockNumber: async () => 5,
      getBlock: async () => ({ hash: 'snapshot' }),
    },
    contract: {
      getCampaignIds: async (start: bigint, size: bigint) => ({
        ids: Array.from(
          { length: Number(size < 105n - start ? size : 105n - start) },
          (_, i) => start + BigInt(i) + 1n,
        ),
        total: 105n,
      }),
    },
    campaign: async (id: bigint) => ({ campaign: { id } }),
  } as unknown as CouponClient;
  const list = new ReverseList<CampaignRow>(client, 'campaigns', '', () => {});
  await list.load(() => false);
  assert.equal(list.rows.length, 100);
  assert.equal(list.end, 5n);
  await list.load(() => false);
  assert.deepEqual(
    list.rows.map((r) => r.campaign.id),
    Array.from({ length: 105 }, (_, i) => BigInt(105 - i)),
  );
});
test('历史分页保留单区间剩余记录，并跨过稀疏空块', async () => {
  const client = {
    key: 'test',
    deployment: d,
    assertInstance: async () => {},
    provider: {
      getBlockNumber: async () => 20000,
      getBlock: async () => ({ hash: 'snapshot' }),
      getLogs: async ({ fromBlock }: any) =>
        fromBlock === 0
          ? Array.from({ length: 25 }, (_, i) => ({
              transactionHash: `hash${i}`,
              index: i,
              blockNumber: 0,
            }))
          : [],
    },
    contract: {
      filters: { CouponRedeemed: () => ({ getTopicFilter: async () => [] }) },
      interface: {
        parseLog: (log: any) => ({
          name: 'CouponRedeemed',
          args: {
            campaignId: 1n,
            couponId: BigInt(log.index),
            owner: d.address,
            redeemedAt: 1n,
          },
        }),
      },
    },
    campaign: async () => ({
      campaign: { merchant: d.address, name: 'test', faceValue: 100n },
    }),
  } as unknown as CouponClient;
  const history = new HistoryList(
    client,
    'merchant',
    d.address,
    null,
    () => {},
  );
  await history.load();
  assert.equal(history.rows.length, 0);
  assert.equal(history.done, false);
  await history.load();
  assert.equal(history.rows.length, 20);
  assert.equal(history.buffer.length, 5);
  assert.equal(history.done, false);
  await history.load();
  assert.equal(history.rows.length, 25);
  assert.equal(history.done, true);
});
test('商家目录完整扫描、增量缓存与快照哈希失配重建', async () => {
  Object.assign(globalThis, { indexedDB });
  let latest = 5000;
  let changed = false;
  const calls: { fromBlock: number; toBlock: number }[] = [];
  const client = {
    key: 'directory-test',
    deployment: d,
    assertInstance: async () => {},
    provider: {
      getBlockNumber: async () => latest,
      getBlock: async (n: number) => ({
        hash: `${changed ? 'new' : 'old'}:${n}`,
      }),
      getLogs: async (range: any) => {
        calls.push(range);
        return range.fromBlock === 0
          ? [{ transactionHash: 'hash', index: 0, blockNumber: 0 }]
          : [];
      },
    },
    contract: {
      filters: {
        MerchantStatusChanged: () => ({ getTopicFilter: async () => [] }),
      },
      interface: { parseLog: () => ({ args: { merchant: d.address } }) },
      isMerchant: async () => true,
    },
  } as unknown as CouponClient;
  const first = new MerchantDirectory(client, () => {});
  await first.load(() => {});
  assert.equal(first.complete, true);
  assert.equal(first.rows.length, 1);
  assert.equal(calls.at(-1)?.fromBlock, 0);
  calls.length = 0;
  latest = 5100;
  const next = new MerchantDirectory(client, () => {});
  await next.load(() => {});
  assert.equal(calls.length, 1);
  assert.equal(calls[0].fromBlock, 5001);
  assert.equal(next.rows.length, 1);
  calls.length = 0;
  changed = true;
  await new MerchantDirectory(client, () => {}).load(() => {});
  assert.equal(calls.length, 3);
  assert.equal(calls.at(-1)?.fromBlock, 0);
});
test('商家目录取消后保留断点，不把部分扫描标记为完整', async () => {
  Object.assign(globalThis, { indexedDB });
  let cancel = false;
  const calls: any[] = [];
  const client = {
    key: 'directory-resume-test',
    deployment: d,
    assertInstance: async () => {},
    provider: {
      getBlockNumber: async () => 4000,
      getBlock: async (n: number) => ({ hash: `h${n}` }),
      getLogs: async (range: any) => {
        calls.push(range);
        return [];
      },
    },
    contract: {
      filters: {
        MerchantStatusChanged: () => ({ getTopicFilter: async () => [] }),
      },
      isMerchant: async () => false,
    },
  } as unknown as CouponClient;
  const first = new MerchantDirectory(client, () => {
    if (cancel) throw new Error('cancelled');
  });
  await assert.rejects(
    first.load(() => {
      cancel = true;
    }),
  );
  assert.equal(first.complete, false);
  calls.length = 0;
  cancel = false;
  const resumed = new MerchantDirectory(client, () => {});
  await resumed.load(() => {});
  assert.equal(calls[0].toBlock, 2000);
  assert.equal(resumed.complete, true);
});
test('实时刷新与下一页并发时保留追加记录', async () => {
  let finish!: (row: CampaignRow) => void;
  const client = {
    campaign: () =>
      new Promise<CampaignRow>((resolve) => {
        finish = resolve;
      }),
  } as unknown as CouponClient;
  const row = (id: bigint, active = false) =>
    ({ campaign: { id }, active, claimed: false }) as CampaignRow;
  const list = new ReverseList<CampaignRow>(client, 'campaigns', '', () => {});
  list.rows = [row(2n)];
  const pending = list.refresh();
  list.rows.push(row(1n));
  finish(row(2n, true));
  await pending;
  assert.deepEqual(
    list.rows.map((r) => r.campaign.id),
    [2n, 1n],
  );
  assert.equal(list.rows[0].active, true);
});
test('离开页面后取消仍在预检的写操作，不请求发送', async () => {
  const client = new CouponClient(
    { ...d, abi: ['function setMerchantStatus(address,bool)'] },
    31337,
    'http://127.0.0.1:1',
  );
  let current = true;
  let checks = 0;
  (client as any).wallet = async () => ({
    signer: {},
    provider: { destroy() {} },
    check: async () => {},
  });
  await assert.rejects(
    client.transact(
      'setMerchantStatus',
      [d.address, true],
      'MerchantStatusChanged',
      async () => {
        current = false;
      },
      () => true,
      () => {
        checks++;
        if (!current) throw new Error('page left');
      },
    ),
    /page left/,
  );
  assert.equal(checks, 2);
  assert.equal(client.state.busy, false);
  assert.equal(client.state.transaction, '');
  client.provider.destroy();
});
test('成功回执必须匹配本合约事件，重复商家状态例外仍核对实际状态', async () => {
  const iface = new Interface([
    'event CouponClaimed(uint256 indexed couponId,uint256 indexed campaignId,address indexed owner,uint256 claimedAt)',
  ]);
  const event = iface.encodeEventLog(iface.getEvent('CouponClaimed')!, [
    1n,
    2n,
    d.address,
    100n,
  ]);
  const context = {
    deployment: d,
    assertInstance: async () => {},
    contract: { interface: iface, isMerchant: async () => true },
  };
  const confirm = (receipt: any, method?: string, args?: unknown[]) =>
    CouponClient.prototype.confirmReceipt.call(
      context as any,
      receipt,
      'CouponClaimed',
      (a) => a.couponId === 1n && a.campaignId === 2n,
      method,
      args,
    );
  assert.equal(
    await confirm({ status: 1, logs: [{ address: d.address, ...event }] }),
    true,
  );
  await assert.rejects(
    confirm({
      status: 1,
      logs: [
        { address: '0x0000000000000000000000000000000000000002', ...event },
      ],
    }),
    /未包含匹配/,
  );
  await assert.rejects(confirm({ status: 0, logs: [] }), /回滚/);
  assert.equal(
    await confirm({ status: 1, logs: [] }, 'setMerchantStatus', [
      d.address,
      true,
    ]),
    false,
  );
  await assert.rejects(
    confirm({ status: 1, logs: [] }, 'setMerchantStatus', [d.address, false]),
    /未包含匹配/,
  );
});
test('未知错误及畸形二维码有可读提示', () => {
  assert.equal(errorText(null), '操作失败，请检查网络后重试。');
  const malformed = {
    schema: 'coupon-redemption',
    chainId: '31337',
    couponId: '1',
    issuedAt: '1',
    deadline: '2',
    contractAddress: 42,
  };
  assert.throws(
    () => parseQr(JSON.stringify(malformed), d),
    /钱包地址格式无效/,
  );
});
test('sign 成功路径仅在签名前后各调用一次 clock', async () => {
  const signer = Wallet.createRandom();
  const client = new CouponClient(d, 31337, 'http://127.0.0.1:1');
  let clockCalls = 0;
  (client as any).wallet = async () => ({
    account: signer.address,
    signer,
    provider: { destroy() {} },
    check: async () => {},
  });
  client.coupon = async (id: bigint) => ({
    campaign: {
      id: 1n,
      merchant: d.address,
      name: 'demo',
      faceValue: 100n,
      totalSupply: 10n,
      claimedCount: 1n,
      redeemedCount: 0n,
      expiresAt: 1000n,
      createdAt: 50n,
    },
    coupon: {
      id,
      campaignId: 1n,
      owner: signer.address,
      claimedAt: 60n,
      redeemed: false,
      redeemedAt: 0n,
      redeemedBy: '0x0000000000000000000000000000000000000000',
    },
    active: true,
    claimed: true,
  });
  client.clock = async () => {
    clockCalls++;
    return { blockTime: 100n, effectiveNow: 100n };
  };
  const qr = await client.sign(1n);
  assert.equal(clockCalls, 2);
  assert.equal(qr.couponId, '1');
  assert.equal(qr.issuedAt, '100');
  assert.equal(qr.deadline, '400');
  client.provider.destroy();
});
test('errorText 覆盖全部已约定的自定义错误名', () => {
  const cases: [string, RegExp][] = [
    ['CouponNotFound', /优惠券不存在/],
    ['CampaignNotFound', /活动不存在/],
    ['InvalidName', /120 个 UTF-8 字节/],
    ['InvalidFaceValue', /面额须大于 0/],
    ['InvalidTotalSupply', /发行数量须大于 0/],
  ];
  for (const [name, pattern] of cases) {
    assert.match(errorText({ revert: { name } }), pattern);
  }
});
test('扫描到区块 0 时 scannedTo 保持为 0 而非 null', async () => {
  Object.assign(globalThis, { indexedDB });
  const client = {
    key: 'block-zero-scan-test',
    deployment: d,
    assertInstance: async () => {},
    provider: {
      getBlockNumber: async () => 0,
      getBlock: async () => ({ hash: 'h0' }),
      getLogs: async () => [],
    },
    contract: {
      filters: {
        CouponRedeemed: () => ({ getTopicFilter: async () => [] }),
        MerchantStatusChanged: () => ({ getTopicFilter: async () => [] }),
      },
    },
  } as unknown as CouponClient;
  const history = new HistoryList(
    client,
    'merchant',
    d.address,
    null,
    () => {},
  );
  await history.load();
  assert.equal(history.scannedTo, 0);
  const directory = new MerchantDirectory(client, () => {});
  await directory.load(() => {});
  assert.equal(directory.scannedTo, 0);
});
