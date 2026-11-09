import { Interface, hexlify, randomBytes } from "ethers";
import type { InterfaceAbi } from "ethers";

/** The only chain this deployment artifact format currently targets. */
export const LOCAL_CHAIN_ID = 31337;
/** The only Hardhat network that may write `deployments/localhost.json`. */
export const DEPLOYMENT_NETWORK_NAME = "localhost";
/**
 * View functions the shared deployment ABI must expose. This is a light sanity
 * check that the artifact is not another contract's ABI; Deployment.ts owns the
 * exhaustive ABI comparison.
 */
export const REQUIRED_DEPLOYMENT_FUNCTIONS = [
  "deploymentId()",
  "VERSION()",
] as const;
/** Size of the random instance identifier, in bytes. */
export const DEPLOYMENT_ID_BYTES = 32;
/**
 * Upper bound for zero-value retries. A secure 32-byte source returns zero with
 * probability 2^-256, so this only guards against a broken injected source.
 */
export const MAX_DEPLOYMENT_ID_ATTEMPTS = 1024;

/** Injectable cryptographic random source, e.g. `ethers.randomBytes`. */
export type RandomBytesSource = (length: number) => Uint8Array;

/** Exact fields shared with both frontends; order is the JSON output order. */
export const DEPLOYMENT_FIELD_NAMES = [
  "contractName",
  "chainId",
  "address",
  "abi",
  "transactionHash",
  "deploymentBlock",
  "deploymentId",
  "deploymentBlockHash",
] as const;

export type DeploymentFieldName = (typeof DEPLOYMENT_FIELD_NAMES)[number];

/** Deployment configuration consumed by both frontends. */
export interface DeploymentRecord {
  contractName: "CouponSystem";
  chainId: number;
  address: string;
  abi: readonly unknown[];
  transactionHash: string;
  deploymentBlock: number;
  deploymentId: string;
  deploymentBlockHash: string;
}

export interface DeploymentRecordInput {
  chainId: number;
  address: string;
  abi: readonly unknown[];
  transactionHash: string;
  deploymentBlock: number;
  deploymentId: string;
  deploymentBlockHash: string;
}

/** The receipt fields needed to build and verify a deployment record. */
export interface DeploymentReceiptLike {
  readonly status: number | null;
  readonly hash: string;
  readonly blockNumber: number;
  readonly blockHash: string | null;
}

export type SuccessfulDeploymentReceipt = DeploymentReceiptLike & {
  readonly status: 1;
  readonly blockHash: string;
};

/** Provider surface used by {@link verifyDeploymentInstance}. */
export interface DeploymentVerificationProvider {
  getNetwork(): Promise<{ chainId: bigint }>;
  getCode(address: string): Promise<string>;
  call(transaction: { to: string; data: string }): Promise<string>;
  getBlock(blockNumber: number): Promise<{ hash: string | null } | null>;
}

const BYTES32_PATTERN = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;
const ZERO_BYTES32 = `0x${"0".repeat(64)}`;

/**
 * Generates a fresh, non-zero 32-byte deployment identifier. The source is
 * injected so tests can force zero values; it must never be a timestamp,
 * address, constant or a reused previous value.
 */
export function generateDeploymentId(
  randomBytesSource: RandomBytesSource = randomBytes,
): string {
  for (let attempt = 0; attempt < MAX_DEPLOYMENT_ID_ATTEMPTS; attempt += 1) {
    const bytes = randomBytesSource(DEPLOYMENT_ID_BYTES);
    if (!(bytes instanceof Uint8Array) || bytes.length !== DEPLOYMENT_ID_BYTES) {
      throw new Error(
        `Deployment id random source must return exactly ${DEPLOYMENT_ID_BYTES} bytes.`,
      );
    }
    if (bytes.some((byte) => byte !== 0)) {
      return hexlify(bytes);
    }
  }

  throw new Error(
    `Unable to generate a non-zero deployment id after ${MAX_DEPLOYMENT_ID_ATTEMPTS} attempts.`,
  );
}

/** Assembles the strict eight-field record written to `deployments/localhost.json`. */
export function buildDeploymentRecord(
  input: DeploymentRecordInput,
): DeploymentRecord {
  return {
    contractName: "CouponSystem",
    chainId: input.chainId,
    address: input.address,
    abi: input.abi,
    transactionHash: input.transactionHash,
    deploymentBlock: input.deploymentBlock,
    deploymentId: input.deploymentId,
    deploymentBlockHash: input.deploymentBlockHash,
  };
}

/**
 * Refuses to deploy anywhere but the `localhost` network. `chainId` alone cannot
 * tell the networks apart because `default` and `localNode` also use 31337, so a
 * run that forgets `--network localhost` would otherwise overwrite the shared
 * artifact with an ephemeral in-process deployment.
 */
export function assertDeploymentNetwork(networkName: string): void {
  if (networkName !== DEPLOYMENT_NETWORK_NAME) {
    throw new Error(
      `Refusing to deploy on network "${networkName}": only the "${DEPLOYMENT_NETWORK_NAME}" network shares deployments/localhost.json. ` +
        'Run "npm run contracts:deploy:local" from the repository root instead.',
    );
  }
}

/**
 * Requires a mined, successful deployment receipt with a block hash before the
 * record is built; a transaction hash alone is not proof of deployment.
 */
export function assertDeploymentReceipt(
  receipt: DeploymentReceiptLike | null,
): asserts receipt is SuccessfulDeploymentReceipt {
  if (receipt === null) {
    throw new Error("Deployment receipt is missing.");
  }
  if (receipt.status !== 1) {
    throw new Error(
      `Deployment transaction did not succeed (receipt status ${String(receipt.status)}).`,
    );
  }
  if (typeof receipt.hash !== "string" || !BYTES32_PATTERN.test(receipt.hash)) {
    throw new Error("Deployment receipt is missing a valid transaction hash.");
  }
  if (
    typeof receipt.blockNumber !== "number" ||
    !Number.isSafeInteger(receipt.blockNumber) ||
    receipt.blockNumber < 0
  ) {
    throw new Error("Deployment receipt is missing a valid block number.");
  }
  if (
    typeof receipt.blockHash !== "string" ||
    !BYTES32_PATTERN.test(receipt.blockHash)
  ) {
    throw new Error("Deployment receipt is missing a valid block hash.");
  }
}

/**
 * Validates the record shape before it is written or trusted: exactly the eight
 * documented fields, local chain 31337, non-zero bytes32 instance id and hashes,
 * and an ABI that exposes the `deploymentId()` / `VERSION()` view functions.
 */
export function assertDeploymentRecord(
  record: unknown,
): asserts record is DeploymentRecord {
  if (typeof record !== "object" || record === null || Array.isArray(record)) {
    throw invalidRecord("expected a JSON object");
  }

  const fields = record as Record<string, unknown>;
  const actual = Object.keys(fields).sort();
  const expected = [...DEPLOYMENT_FIELD_NAMES].sort();
  if (
    actual.length !== expected.length ||
    actual.some((key, index) => key !== expected[index])
  ) {
    throw invalidRecord(
      `expected exactly [${expected.join(", ")}], received [${actual.join(", ")}]`,
    );
  }

  if (fields.contractName !== "CouponSystem") {
    throw invalidRecord('contractName must be "CouponSystem"');
  }
  if (fields.chainId !== LOCAL_CHAIN_ID) {
    throw invalidRecord(`chainId must be ${LOCAL_CHAIN_ID}`);
  }
  if (typeof fields.address !== "string" || !ADDRESS_PATTERN.test(fields.address)) {
    throw invalidRecord("address must be a 20-byte hex address");
  }
  if (!Array.isArray(fields.abi) || fields.abi.length === 0) {
    throw invalidRecord("abi must be the non-empty compiled artifact ABI");
  }
  let contractInterface: Interface;
  try {
    contractInterface = new Interface(fields.abi as InterfaceAbi);
  } catch (error) {
    throw invalidRecord(`abi must be a valid contract ABI (${errorMessage(error)})`);
  }
  for (const signature of REQUIRED_DEPLOYMENT_FUNCTIONS) {
    const fragment = contractInterface.getFunction(signature);
    if (!fragment || fragment.stateMutability !== "view") {
      throw invalidRecord(`abi must expose ${signature} as a view function`);
    }
  }
  if (
    typeof fields.transactionHash !== "string" ||
    !BYTES32_PATTERN.test(fields.transactionHash)
  ) {
    throw invalidRecord("transactionHash must be a 32-byte hex hash");
  }
  if (
    typeof fields.deploymentBlock !== "number" ||
    !Number.isSafeInteger(fields.deploymentBlock) ||
    fields.deploymentBlock < 0
  ) {
    throw invalidRecord("deploymentBlock must be a non-negative integer");
  }
  if (
    !isBytes32(fields.deploymentId) ||
    fields.deploymentId.toLowerCase() === ZERO_BYTES32
  ) {
    throw invalidRecord("deploymentId must be a non-zero 32-byte hex value");
  }
  if (!isBytes32(fields.deploymentBlockHash)) {
    throw invalidRecord("deploymentBlockHash must be a 32-byte hex hash");
  }
}

/**
 * Binds the record to the live chain: network, deployed code, `deploymentId()`
 * read through the recorded ABI and the deployment block hash must all match.
 */
export async function verifyDeploymentInstance(
  provider: DeploymentVerificationProvider,
  record: DeploymentRecord,
): Promise<void> {
  assertDeploymentRecord(record);

  const { chainId } = await provider.getNetwork();
  if (Number(chainId) !== record.chainId) {
    throw new Error(
      `Provider chainId ${chainId.toString()} does not match deployment chainId ${record.chainId}.`,
    );
  }

  const code = await provider.getCode(record.address);
  if (code === "0x" || code === "0x0") {
    throw new Error(`Deployment address ${record.address} has no contract code.`);
  }

  const contractInterface = new Interface(record.abi as InterfaceAbi);
  let onChainDeploymentId: unknown;
  try {
    const data = contractInterface.encodeFunctionData("deploymentId", []);
    const result = await provider.call({ to: record.address, data });
    [onChainDeploymentId] = contractInterface.decodeFunctionResult(
      "deploymentId",
      result,
    );
  } catch (error) {
    throw new Error(
      `Unable to read deploymentId() from ${record.address}: ${errorMessage(error)}`,
    );
  }
  if (
    typeof onChainDeploymentId !== "string" ||
    onChainDeploymentId.toLowerCase() !== record.deploymentId.toLowerCase()
  ) {
    throw new Error(
      `On-chain deploymentId ${String(onChainDeploymentId)} does not match record ${record.deploymentId}.`,
    );
  }

  const block = await provider.getBlock(record.deploymentBlock);
  if (block === null) {
    throw new Error(`Deployment block ${record.deploymentBlock} is unavailable.`);
  }
  if (
    typeof block.hash !== "string" ||
    block.hash.toLowerCase() !== record.deploymentBlockHash.toLowerCase()
  ) {
    throw new Error(
      `Deployment block hash ${String(block.hash)} does not match record ${record.deploymentBlockHash}.`,
    );
  }
}

function invalidRecord(message: string): Error {
  return new Error(`Invalid deployment artifact: ${message}.`);
}

function isBytes32(value: unknown): value is string {
  return typeof value === "string" && BYTES32_PATTERN.test(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
