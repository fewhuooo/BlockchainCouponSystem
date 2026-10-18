import type { InterfaceAbi } from "ethers";

export interface ContractDeployment {
  contractName: string;
  chainId: number;
  address: string;
  abi: InterfaceAbi;
  transactionHash: string;
  deploymentBlock: number;
}

export const chainId = Number(import.meta.env.VITE_CHAIN_ID ?? 31337);
export const rpcUrl = import.meta.env.VITE_RPC_URL ?? "http://127.0.0.1:8545";

const deployments = import.meta.glob<ContractDeployment>(
  "../../../../packages/contracts/deployments/*.json",
  { eager: true, import: "default" },
);

export const deployment = Object.values(deployments).find(
  (item) => item.chainId === chainId,
);
