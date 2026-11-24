import { CouponClient } from '../../../../shared/frontend/client';
import type { Deployment } from '../../../../shared/frontend/protocol';
export type ContractDeployment = Deployment;
export const chainId = Number(import.meta.env.VITE_CHAIN_ID ?? 31337);
export const rpcUrl = import.meta.env.VITE_RPC_URL ?? 'http://127.0.0.1:8545';
const deployments = import.meta.glob<Deployment>(
  '../../../../packages/contracts/deployments/localhost.json',
  { eager: true, import: 'default' },
);
export const deployment = Object.values(deployments).find(
  (item) => item.chainId === chainId,
);
export const client = new CouponClient(deployment, chainId, rpcUrl);
