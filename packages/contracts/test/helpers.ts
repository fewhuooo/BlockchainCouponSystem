import assert from "node:assert/strict";
import type {
  HardhatEthers,
  HardhatEthersSigner,
} from "@nomicfoundation/hardhat-ethers/types";
import type { Contract, ContractTransactionReceipt, Interface } from "ethers";
import { network } from "hardhat";

/** Connection created by `network.create()`; every test uses its own instance. */
export type TestConnection = Awaited<ReturnType<typeof network.create>>;

/** Lower-cases hex strings so decoded addresses compare equal to literals. */
export function normalizeArg(value: unknown): unknown {
  if (typeof value === "string" && /^0x[0-9a-fA-F]+$/.test(value)) {
    return value.toLowerCase();
  }
  return value;
}

/**
 * Asserts a reverted call or deployment with a custom error from `contractInterface`.
 * Hardhat 3's EDR error carries the raw revert `data`; the ABI interface decodes the
 * error name and arguments (there are no `errorName`/`revert` fields on the error).
 */
export async function expectCustomError(
  promise: Promise<unknown>,
  contractInterface: Interface,
  name: string,
  expectedArgs: readonly unknown[] = [],
): Promise<void> {
  try {
    await promise;
  } catch (caught) {
    const error = caught as { data?: unknown; message?: string };
    assert.equal(
      typeof error.data,
      "string",
      `expected ${name}, received: ${String(error.message)}`,
    );
    const parsed = contractInterface.parseError(error.data as string);
    assert.ok(
      parsed,
      `expected ${name}, received revert data ${String(error.data)}`,
    );
    assert.equal(parsed.name, name, `unexpected error ${parsed.name}`);
    assert.deepEqual(
      parsed.args.toArray().map(normalizeArg),
      expectedArgs.map(normalizeArg),
      `unexpected arguments for ${name}`,
    );
    return;
  }

  assert.fail(`expected a ${name} revert, but the call succeeded`);
}

/** Waits for a receipt and requires `status === 1`. */
export async function confirm(
  transaction: { wait: () => Promise<ContractTransactionReceipt | null> },
): Promise<ContractTransactionReceipt> {
  const receipt = await transaction.wait();
  assert.ok(receipt, "transaction receipt is missing");
  assert.equal(receipt.status, 1, "transaction did not succeed");
  return receipt;
}

/** Decoded events of `name` emitted by `contract` itself, in log order. */
export async function eventsByName(
  contract: Contract,
  receipt: ContractTransactionReceipt,
  name: string,
): Promise<{ args: readonly unknown[] }[]> {
  const address = (await contract.getAddress()).toLowerCase();
  const events: { args: readonly unknown[] }[] = [];
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== address) continue;
    const parsed = contract.interface.parseLog(log);
    if (parsed?.name === name) events.push(parsed);
  }
  return events;
}

/**
 * Deploys a fresh CouponSystem with a random, guaranteed non-zero deployment id.
 * Each call runs against the caller's isolated connection.
 */
export async function deploySystem(
  ethers: HardhatEthers,
): Promise<{ couponSystem: Contract; deploymentId: string }> {
  let deploymentId = ethers.ZeroHash;
  while (deploymentId === ethers.ZeroHash) {
    deploymentId = ethers.hexlify(ethers.randomBytes(32));
  }
  const couponSystem = await ethers.deployContract("CouponSystem", [
    deploymentId,
  ]);
  await couponSystem.waitForDeployment();
  return { couponSystem, deploymentId };
}

/** Timestamp of the latest mined block. */
export async function latestBlockTimestamp(
  connection: TestConnection,
): Promise<bigint> {
  const block = await connection.ethers.provider.getBlock("latest");
  assert.ok(block, "latest block is missing");
  return BigInt(block.timestamp);
}

/**
 * Pins the timestamp of the next mined block, which for a single pending
 * transaction is exactly that transaction's `block.timestamp`.
 */
export async function setNextBlockTimestamp(
  connection: TestConnection,
  timestamp: bigint,
): Promise<void> {
  const value = Number(timestamp);
  assert.ok(
    Number.isSafeInteger(value) && value >= 0,
    `timestamp ${timestamp.toString()} is not representable as a JS number`,
  );
  await connection.ethers.provider.send("evm_setNextBlockTimestamp", [value]);
}

/** Advances the simulated clock and mines one block. */
export async function increaseTime(
  connection: TestConnection,
  seconds: number,
): Promise<void> {
  await connection.ethers.provider.send("evm_increaseTime", [seconds]);
  await connection.ethers.provider.send("evm_mine", []);
}

/** Mines one block pinned to `timestamp`, e.g. to move past a campaign expiry. */
export async function mineAtTimestamp(
  connection: TestConnection,
  timestamp: bigint,
): Promise<void> {
  await setNextBlockTimestamp(connection, timestamp);
  await connection.ethers.provider.send("evm_mine", []);
}

export interface SystemFixture {
  connection: TestConnection;
  ethers: HardhatEthers;
  couponSystem: Contract;
  deploymentId: string;
  signers: HardhatEthersSigner[];
}

/** Timestamp of the block that mined `receipt`. */
export async function blockTimestamp(
  fixture: SystemFixture,
  receipt: ContractTransactionReceipt,
): Promise<bigint> {
  const block = await fixture.ethers.provider.getBlock(receipt.blockNumber);
  assert.ok(block, "mined block is missing");
  return BigInt(block.timestamp);
}

/**
 * Runs `run` against a freshly deployed contract on its own in-process network.
 * No test shares state with another test.
 */
export async function withSystem(
  run: (fixture: SystemFixture) => Promise<void>,
): Promise<void> {
  const connection = await network.create();
  try {
    const { ethers } = connection;
    const signers = await ethers.getSigners();
    const { couponSystem, deploymentId } = await deploySystem(ethers);
    await run({ connection, ethers, couponSystem, deploymentId, signers });
  } finally {
    await connection.close();
  }
}

/** Authorizes or disables `merchant` and requires a successful receipt. */
export async function setMerchant(
  couponSystem: Contract,
  merchant: string,
  active: boolean,
): Promise<ContractTransactionReceipt> {
  return confirm(
    await couponSystem.getFunction("setMerchantStatus")(merchant, active),
  );
}
