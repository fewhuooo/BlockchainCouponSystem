import { getAddress, MaxUint256, ZeroAddress, type InterfaceAbi } from 'ethers';

export interface Deployment {
  contractName: string;
  chainId: number;
  address: string;
  abi: InterfaceAbi;
  transactionHash: string;
  deploymentBlock: number;
  deploymentId: string;
  deploymentBlockHash: string;
}
export interface Campaign {
  id: bigint;
  merchant: string;
  name: string;
  faceValue: bigint;
  totalSupply: bigint;
  claimedCount: bigint;
  redeemedCount: bigint;
  expiresAt: bigint;
  createdAt: bigint;
}
export interface Coupon {
  id: bigint;
  campaignId: bigint;
  owner: string;
  claimedAt: bigint;
  redeemed: boolean;
  redeemedAt: bigint;
  redeemedBy: string;
}
export interface CampaignRow {
  campaign: Campaign;
  active: boolean;
  claimed: boolean;
}
export interface CouponRow extends CampaignRow {
  coupon: Coupon;
}
export interface Redemption {
  schema: string;
  chainId: string;
  contractAddress: string;
  deploymentId: string;
  couponId: string;
  merchant: string;
  issuedAt: string;
  deadline: string;
  signature: string;
}
export const redeemTypes = {
  RedeemCoupon: [
    { name: 'deploymentId', type: 'bytes32' },
    { name: 'couponId', type: 'uint256' },
    { name: 'merchant', type: 'address' },
    { name: 'issuedAt', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
};
export function domain(d: Deployment) {
  return {
    name: 'BlockchainCouponSystem',
    version: '1',
    chainId: d.chainId,
    verifyingContract: d.address,
  };
}
export function address(value: unknown): string {
  if (typeof value !== 'string') throw new Error('钱包地址格式无效。');
  let result: string;
  try {
    result = getAddress(value.trim());
  } catch {
    throw new Error('钱包地址格式无效。');
  }
  if (result === ZeroAddress) throw new Error('请输入非零钱包地址。');
  return result;
}
export function uint(value: unknown, positive = false): bigint {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value))
    throw new Error('请输入十进制整数字符串。');
  const result = BigInt(value);
  if (result > MaxUint256 || (positive && result === 0n))
    throw new Error('整数超出允许范围。');
  return result;
}
export function moneyInput(value: string): bigint {
  if (!/^(0|[1-9][0-9]*)(\.[0-9]{1,2})?$/.test(value))
    throw new Error('面额须为正数，最多两位小数。');
  const [whole, decimal = ''] = value.split('.');
  return uint(
    (BigInt(whole) * 100n + BigInt(decimal.padEnd(2, '0'))).toString(),
    true,
  );
}
export function validateDeployment(
  value: Deployment | undefined,
  chainId: number,
): Deployment {
  if (!value) throw new Error('尚未配置链上服务。请先部署合约，再刷新页面。');
  if (
    value.contractName !== 'CouponSystem' ||
    value.chainId !== chainId ||
    chainId !== 31337 ||
    !Array.isArray(value.abi) ||
    !value.abi.length ||
    !Number.isSafeInteger(value.deploymentBlock) ||
    value.deploymentBlock < 0 ||
    !/^0x[0-9a-fA-F]{64}$/.test(value.deploymentId ?? '') ||
    /^0x0{64}$/.test(value.deploymentId) ||
    !/^0x[0-9a-fA-F]{64}$/.test(value.deploymentBlockHash ?? '') ||
    !/^0x[0-9a-fA-F]{64}$/.test(value.transactionHash ?? '')
  )
    throw new Error('部署配置无效或缺少实例字段，请重新部署并刷新。');
  address(value.address);
  return value;
}
export function parseQr(raw: string, d: Deployment): Redemption {
  if (raw.length > 8192) throw new Error('二维码内容过长。');
  let q: Redemption;
  try {
    q = JSON.parse(raw);
  } catch {
    throw new Error('二维码不是有效的 JSON。');
  }
  if (!q || q.schema !== 'coupon-redemption')
    throw new Error('不是本系统的核销二维码。');
  uint(q.chainId, true);
  uint(q.couponId, true);
  uint(q.issuedAt);
  uint(q.deadline);
  if (
    address(q.contractAddress) !== address(d.address) ||
    uint(q.chainId) !== BigInt(d.chainId) ||
    typeof q.deploymentId !== 'string' ||
    q.deploymentId.toLowerCase() !== d.deploymentId.toLowerCase()
  )
    throw new Error('二维码不属于当前网络或部署实例。');
  address(q.merchant);
  if (!/^0x[0-9a-fA-F]{130}$/.test(q.signature))
    throw new Error('签名须为 65 字节。');
  if (
    uint(q.issuedAt) >= uint(q.deadline) ||
    uint(q.deadline) - uint(q.issuedAt) > 300n
  )
    throw new Error('授权窗口无效。');
  return q;
}
export function statusReasons(
  row: CampaignRow,
  now: bigint,
  coupon?: Coupon,
): string[] {
  const reasons: string[] = [];
  if (coupon?.redeemed) reasons.push('已核销');
  if (!row.active) reasons.push('商家已停用');
  if (now >= row.campaign.expiresAt) reasons.push('已到期');
  if (!coupon) {
    if (row.claimed) reasons.push('已领取');
    if (row.campaign.claimedCount >= row.campaign.totalSupply)
      reasons.push('已领完');
  }
  return reasons;
}
export const money = (value: bigint) =>
  `${value / 100n}.${(value % 100n).toString().padStart(2, '0')}`;
export const short = (value: string) =>
  value ? `${value.slice(0, 6)}…${value.slice(-4)}` : '未连接';
export const date = (value: bigint) => {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n > 8640000000000)
    return `${value}（Unix 秒）`;
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Hong_Kong',
    dateStyle: 'short',
    timeStyle: 'medium',
    hour12: false,
  }).format(new Date(n * 1000));
};
