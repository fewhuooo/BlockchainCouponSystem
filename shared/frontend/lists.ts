import { isAddress, type Log } from 'ethers';
import { CouponClient } from './client';
import type { CampaignRow, CouponRow } from './protocol';

export async function mapLimit<T, R>(
  items: T[],
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const result: R[] = new Array(items.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(5, items.length) }, async () => {
      while (cursor < items.length) {
        const index = cursor++;
        result[index] = await fn(items[index]);
      }
    }),
  );
  return result;
}
export class ReverseList<T extends CampaignRow | CouponRow> {
  block = 0;
  end = 0n;
  total = 0n;
  rows: T[] = [];
  initialized = false;
  private hash = '';
  constructor(
    private client: CouponClient,
    private kind: 'campaigns' | 'merchant' | 'coupons',
    private account: string,
    private guard: () => void,
  ) {}
  private async page(cursor: bigint, size: bigint) {
    const c = this.client.contract;
    const options = { blockTag: this.block };
    if (this.kind === 'coupons')
      return c.getUserCouponIds(this.account, cursor, size, options);
    if (this.kind === 'merchant')
      return c.getMerchantCampaignIds(this.account, cursor, size, options);
    return c.getCampaignIds(cursor, size, options);
  }
  async refresh() {
    const fresh = await mapLimit(
      [...this.rows],
      async (row) =>
        (this.kind === 'coupons'
          ? await this.client.coupon((row as CouponRow).coupon.id)
          : await this.client.campaign(
              row.campaign.id,
              undefined,
              this.account,
            )) as T,
    );
    this.guard();
    const key = (row: T) =>
      ('coupon' in row ? row.coupon.id : row.campaign.id).toString();
    const updates = new Map(fresh.map((row) => [key(row), row]));
    // Paging may finish during the refresh; preserve its appended rows.
    this.rows = this.rows.map((row) => updates.get(key(row)) ?? row);
  }
  async load(predicate: (row: T) => boolean) {
    await this.client.assertInstance();
    this.guard();
    if (
      this.initialized &&
      (await this.client.provider.getBlock(this.block))?.hash !== this.hash
    )
      throw new Error('列表快照已改变，请刷新列表。');
    if (!this.initialized) {
      this.block = await this.client.provider.getBlockNumber();
      const block = await this.client.provider.getBlock(this.block);
      if (!block?.hash) throw new Error('无法验证列表快照区块，请重试。');
      this.hash = block.hash;
      const first = await this.page(0n, 1n);
      this.guard();
      this.end = this.total = first.total;
      this.initialized = true;
    }
    let accepted = 0;
    for (
      let budget = 0;
      budget < 5 && this.end > 0n && accepted < 20;
      budget++
    ) {
      const start = this.end > 20n ? this.end - 20n : 0n;
      const page = await this.page(start, this.end - start);
      const rows = await mapLimit<bigint, T>(
        [...page.ids].reverse(),
        async (id) =>
          (this.kind === 'coupons'
            ? await this.client.coupon(id, this.block)
            : await this.client.campaign(id, this.block, this.account)) as T,
      );
      this.guard();
      this.rows.push(...rows);
      this.end = start;
      accepted += rows.filter(predicate).length;
    }
  }
}
export interface HistoryRow {
  key: string;
  kind: string;
  couponId: bigint;
  campaignId: bigint;
  owner: string;
  merchant: string;
  timestamp: bigint;
  hash: string;
  block: number;
  index: number;
  name: string;
  faceValue: bigint;
}
export function logRange(deployment: number, end: number, span: number) {
  if (end < deployment) return null;
  const start = Math.max(deployment, end - span + 1);
  return { start, end, next: start === deployment ? null : start - 1 };
}
export async function scanRange(
  client: CouponClient,
  end: number,
  floor: number,
  filters: Array<{ topics: (string | string[] | null)[] }>,
  guard: () => void,
) {
  let span = 2000;
  let last: unknown;
  for (let attempt = 0; attempt < 12; attempt++) {
    guard();
    const range = logRange(floor, end, span);
    if (!range) return { logs: [] as Log[], next: null, start: floor };
    try {
      const sets = await Promise.all(
        filters.map((filter) =>
          client.provider.getLogs({
            address: client.deployment.address,
            topics: filter.topics,
            fromBlock: range.start,
            toBlock: range.end,
          }),
        ),
      );
      guard();
      const unique = new Map<string, Log>();
      for (const log of sets.flat())
        unique.set(`${log.transactionHash}:${log.index}`, log);
      return {
        logs: [...unique.values()].sort(
          (a, b) => b.blockNumber - a.blockNumber || b.index - a.index,
        ),
        next: range.next,
        start: range.start,
      };
    } catch (e) {
      guard();
      last = e;
      if (span === 1 && attempt >= 2) break;
      span = Math.max(1, Math.floor(span / 2));
    }
  }
  throw last;
}
export class HistoryList {
  rows: HistoryRow[] = [];
  buffer: HistoryRow[] = [];
  end: number | null = null;
  upper = 0;
  initialized = false;
  scannedTo: number | null = null;
  private hash = '';
  constructor(
    private client: CouponClient,
    private mode: 'user' | 'merchant',
    private account: string,
    private campaign: bigint | null,
    private guard: () => void,
  ) {}
  get done() {
    return this.initialized && this.end === null && this.buffer.length === 0;
  }
  async load() {
    await this.client.assertInstance();
    this.guard();
    if (
      this.initialized &&
      (await this.client.provider.getBlock(this.upper))?.hash !== this.hash
    )
      throw new Error('历史快照已改变，请刷新记录。');
    if (!this.initialized) {
      this.upper = await this.client.provider.getBlockNumber();
      const block = await this.client.provider.getBlock(this.upper);
      if (!block?.hash) throw new Error('无法验证历史快照区块，请重试。');
      this.hash = block.hash;
      this.end =
        this.upper < this.client.deployment.deploymentBlock ? null : this.upper;
      this.initialized = true;
    }
    const c = this.client.contract;
    const filters =
      this.mode === 'user'
        ? [
            await c.filters
              .CouponClaimed(null, null, this.account)
              .getTopicFilter(),
            await c.filters
              .CouponRedeemed(null, this.account, null)
              .getTopicFilter(),
          ]
        : [
            await c.filters
              .CouponRedeemed(null, null, this.account)
              .getTopicFilter(),
          ];
    let added = 0;
    const consume = () => {
      const next = this.buffer.splice(0, 20 - added);
      this.rows.push(...next);
      added += next.length;
    };
    consume();
    for (
      let budget = 0;
      budget < 10 && this.end !== null && added < 20;
      budget++
    ) {
      const result = await scanRange(
        this.client,
        this.end,
        this.client.deployment.deploymentBlock,
        filters.map((topics) => ({ topics })),
        this.guard,
      );
      const parsed = result.logs
        .map((log) => ({ log, event: c.interface.parseLog(log)! }))
        .filter(
          ({ event }) =>
            this.campaign === null || event.args.campaignId === this.campaign,
        );
      const rows = await mapLimit(parsed, async ({ log, event }) => {
        const campaign = (
          await this.client.campaign(event.args.campaignId, this.upper, '')
        ).campaign;
        return {
          key: `${this.client.key}:${log.transactionHash}:${log.index}`,
          kind: event.name === 'CouponClaimed' ? '领取' : '核销',
          couponId: event.args.couponId as bigint,
          campaignId: event.args.campaignId as bigint,
          owner: event.args.owner as string,
          merchant: campaign.merchant,
          timestamp: (event.args.claimedAt ?? event.args.redeemedAt) as bigint,
          hash: log.transactionHash,
          block: log.blockNumber,
          index: log.index,
          name: campaign.name,
          faceValue: campaign.faceValue,
        };
      });
      this.guard();
      this.buffer.push(...rows);
      this.end = result.next;
      this.scannedTo = result.start;
      consume();
    }
  }
}

interface DirectoryCache {
  key: string;
  upper: number;
  hash: string;
  end: number | null;
  floor: number;
  addresses: string[];
  complete: boolean;
}
async function cacheStore(
  mode: 'read' | 'write',
  key: string,
  value?: DirectoryCache,
): Promise<DirectoryCache | undefined> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('coupon-directory', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('snapshots');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(
        'snapshots',
        mode === 'read' ? 'readonly' : 'readwrite',
      );
      const request =
        mode === 'read'
          ? tx.objectStore('snapshots').get(key)
          : tx.objectStore('snapshots').put(value, key);
      tx.oncomplete = () => {
        resolve(mode === 'read' ? request.result : undefined);
        db.close();
      };
      tx.onerror = () => {
        reject(tx.error);
        db.close();
      };
    };
  });
}
export class MerchantDirectory {
  rows: { address: string; active: boolean }[] = [];
  complete = false;
  scannedTo: number | null = null;
  upper = 0;
  cacheWarning = '';
  private snapshot?: DirectoryCache;
  constructor(
    private client: CouponClient,
    private guard: () => void,
  ) {}
  async load(progress: () => void) {
    await this.client.assertInstance();
    this.guard();
    this.complete = false;
    const latest = await this.client.provider.getBlockNumber();
    const key = this.client.key;
    let cache = this.snapshot;
    if (!cache)
      try {
        cache = await cacheStore('read', key);
      } catch {
        this.cacheWarning = '浏览器缓存不可用，本次将完整扫描。';
      }
    if (cache) {
      const block = await this.client.provider
        .getBlock(cache.upper)
        .catch(() => null);
      if (
        cache.key !== key ||
        !Number.isSafeInteger(cache.upper) ||
        cache.upper < 0 ||
        cache.upper > latest ||
        !block?.hash ||
        block.hash !== cache.hash ||
        !Array.isArray(cache.addresses) ||
        !cache.addresses.every(
          (account) => typeof account === 'string' && isAddress(account),
        ) ||
        typeof cache.complete !== 'boolean' ||
        (cache.complete && cache.end !== null) ||
        !Number.isSafeInteger(cache.floor) ||
        cache.floor > cache.upper + 1 ||
        cache.floor < this.client.deployment.deploymentBlock ||
        (cache.end !== null &&
          (!Number.isSafeInteger(cache.end) ||
            cache.end > cache.upper ||
            cache.end < cache.floor))
      )
        cache = undefined;
    }
    const block = await this.client.provider.getBlock(latest);
    if (!block?.hash) throw new Error('无法验证目录快照区块。');
    if (!cache)
      cache = {
        key,
        upper: latest,
        hash: block.hash,
        end: latest < this.client.deployment.deploymentBlock ? null : latest,
        floor: this.client.deployment.deploymentBlock,
        addresses: [],
        complete: false,
      };
    else if (cache.complete)
      cache = {
        ...cache,
        upper: latest,
        hash: block.hash,
        floor: cache.upper + 1,
        end: latest > cache.upper ? latest : null,
        complete: false,
      };
    this.snapshot = cache;
    this.upper = cache.upper;
    const addresses = new Set(cache.addresses);
    const topics = await this.client.contract.filters
      .MerchantStatusChanged()
      .getTopicFilter();
    const persist = async () => {
      try {
        await cacheStore('write', key, cache);
      } catch {
        this.cacheWarning = '目录已读取，但浏览器缓存保存失败。';
      }
    };
    while (cache.end !== null) {
      const result = await scanRange(
        this.client,
        cache.end,
        cache.floor,
        [{ topics }],
        this.guard,
      );
      for (const log of result.logs)
        addresses.add(
          this.client.contract.interface.parseLog(log)!.args.merchant,
        );
      this.guard();
      cache.addresses = [...addresses];
      cache.end = result.next;
      this.scannedTo = result.start;
      this.rows = await mapLimit(cache.addresses, async (account) => ({
        address: account,
        active: (await this.client.contract.isMerchant(account, {
          blockTag: cache!.upper,
        })) as boolean,
      }));
      this.guard();
      await persist();
      progress();
    }
    this.rows = await mapLimit([...addresses], async (account) => ({
      address: account,
      active: (await this.client.contract.isMerchant(account, {
        blockTag: cache!.upper,
      })) as boolean,
    }));
    this.guard();
    cache.complete = true;
    await persist();
    this.complete = true;
    progress();
    // A resumed incomplete snapshot finishes first; the next refresh adds newer blocks.
  }
}
