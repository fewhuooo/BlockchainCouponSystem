import assert from "node:assert/strict";
import { test } from "node:test";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/types";
import {
  FunctionFragment,
  Interface,
  type Contract,
  type TypedDataDomain,
  type TypedDataField,
} from "ethers";
import { artifacts, network } from "hardhat";
import {
  DEPLOYMENT_FIELD_NAMES,
  DEPLOYMENT_NETWORK_NAME,
  LOCAL_CHAIN_ID,
  MAX_DEPLOYMENT_ID_ATTEMPTS,
  assertDeploymentNetwork,
  assertDeploymentReceipt,
  assertDeploymentRecord,
  buildDeploymentRecord,
  generateDeploymentId,
  verifyDeploymentInstance,
  type DeploymentReceiptLike,
  type DeploymentRecord,
} from "../scripts/deployment-artifact.js";
import {
  confirm,
  eventsByName,
  expectCustomError,
  latestBlockTimestamp,
  setMerchant,
  setNextBlockTimestamp,
  type TestConnection,
} from "./helpers.js";

const ZERO_BYTES32 = `0x${"0".repeat(64)}`;

const EXPECTED_FUNCTIONS = [
  "VERSION()",
  "deploymentId()",
  "admin()",
  "isMerchant(address)",
  "setMerchantStatus(address,bool)",
  "createCampaign(string,uint256,uint256,uint256)",
  "getCampaign(uint256)",
  "getCampaignCount()",
  "getCampaignIds(uint256,uint256)",
  "getMerchantCampaignIds(address,uint256,uint256)",
  "claimCoupon(uint256)",
  "hasClaimed(uint256,address)",
  "getCoupon(uint256)",
  "getUserCouponIds(address,uint256,uint256)",
  "verifyCoupon(uint256,address)",
  "redeemCoupon(uint256,uint256,uint256,bytes)",
] as const;

const EXPECTED_EVENTS = [
  {
    signature: "MerchantStatusChanged(address,bool)",
    names: ["merchant", "active"],
    indexed: [true, false],
  },
  {
    signature: "CampaignCreated(uint256,address,string,uint256,uint256,uint256,uint256)",
    names: [
      "campaignId",
      "merchant",
      "name",
      "faceValue",
      "totalSupply",
      "expiresAt",
      "createdAt",
    ],
    indexed: [true, true, false, false, false, false, false],
  },
  {
    signature: "CouponClaimed(uint256,uint256,address,uint256)",
    names: ["couponId", "campaignId", "owner", "claimedAt"],
    indexed: [true, true, true, false],
  },
  {
    signature: "CouponRedeemed(uint256,address,address,uint256,uint256)",
    names: ["couponId", "owner", "merchant", "campaignId", "redeemedAt"],
    indexed: [true, true, true, false, false],
  },
] as const;

const EXPECTED_ERRORS = [
  "UnauthorizedAdmin(address)",
  "InvalidAddress()",
  "UnsupportedAccount(address)",
  "InvalidDeploymentId()",
  "MerchantNotAuthorized(address)",
  "InvalidName()",
  "InvalidFaceValue()",
  "InvalidTotalSupply()",
  "InvalidExpiry(uint256)",
  "CampaignNotFound(uint256)",
  "CampaignExpired(uint256)",
  "AlreadyClaimed(uint256,address)",
  "SupplyExhausted(uint256)",
  "CouponNotFound(uint256)",
  "WrongMerchant(uint256,address)",
  "CouponAlreadyRedeemed(uint256)",
  "InvalidAuthorizationWindow()",
  "AuthorizationNotYetValid(uint256)",
  "AuthorizationExpired(uint256)",
  "InvalidOwnerSignature()",
  "InvalidPageSize(uint256)",
  "InvalidCursor(uint256,uint256)",
] as const;

/**
 * Entries inherited from OpenZeppelin 5.6.1 `EIP712` / `ShortStrings`. They are
 * not part of the documented business interface but do appear in the real
 * compiled ABI, which section 11 of docs/contract-api.md treats as the source of
 * truth for the deployment artifact. The list is explicit so that any other
 * unexpected inherited entry still fails the exact-set assertion below.
 */
const OZ_INHERITED_FUNCTIONS = ["eip712Domain()"] as const;
const OZ_INHERITED_EVENTS = ["EIP712DomainChanged()"] as const;
const OZ_INHERITED_ERRORS = [
  "InvalidShortString()",
  "StringTooLong(string)",
] as const;

/** The four documented state-changing entry points; every other one is a view. */
const WRITE_FUNCTIONS = [
  "setMerchantStatus(address,bool)",
  "createCampaign(string,uint256,uint256,uint256)",
  "claimCoupon(uint256)",
  "redeemCoupon(uint256,uint256,uint256,bytes)",
] as const;

/** Sorted sighashes of every fragment of one kind in a compiled interface. */
function sighashes(
  contractInterface: Interface,
  type: "function" | "event" | "error",
): string[] {
  return contractInterface.fragments
    .filter((fragment) => fragment.type === type)
    .map((fragment) => fragment.format("sighash"))
    .sort();
}

const REDEEM_TYPES: Record<string, TypedDataField[]> = {
  RedeemCoupon: [
    { name: "deploymentId", type: "bytes32" },
    { name: "couponId", type: "uint256" },
    { name: "merchant", type: "address" },
    { name: "issuedAt", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
};

interface DeployedInstance {
  contract: Contract;
  record: DeploymentRecord;
}

interface InstanceSetup extends DeployedInstance {
  connection: TestConnection;
  merchant: HardhatEthersSigner;
  owner: HardhatEthersSigner;
  campaignId: bigint;
  couponId: bigint;
}

/** Deploys through the same steps as the script and verifies the live instance. */
async function deployWithRecord(
  connection: TestConnection,
): Promise<DeployedInstance> {
  const { ethers } = connection;
  const deploymentId = generateDeploymentId();
  const contract = await ethers.deployContract("CouponSystem", [deploymentId]);
  await contract.waitForDeployment();

  const transaction = contract.deploymentTransaction();
  assert.ok(transaction, "deployment transaction is missing");
  const receipt = await transaction.wait();
  assert.ok(receipt, "deployment receipt is missing");
  assert.equal(receipt.status, 1, "deployment transaction did not succeed");

  const { abi } = await artifacts.readArtifact("CouponSystem");
  const record = buildDeploymentRecord({
    chainId: Number((await ethers.provider.getNetwork()).chainId),
    address: await contract.getAddress(),
    abi,
    transactionHash: receipt.hash,
    deploymentBlock: receipt.blockNumber,
    deploymentId,
    deploymentBlockHash: receipt.blockHash,
  });
  assertDeploymentRecord(record);
  await verifyDeploymentInstance(ethers.provider, record);
  return { contract, record };
}

/** Authorizes a merchant, creates a campaign and claims one coupon. */
async function setupInstance(
  connection: TestConnection,
  expiresAt: bigint,
): Promise<InstanceSetup> {
  const { ethers } = connection;
  const signers = await ethers.getSigners();
  const merchant = signers[1];
  const owner = signers[2];
  const { contract, record } = await deployWithRecord(connection);

  await setMerchant(contract, merchant.address, true);
  const campaignReceipt = await confirm(
    await contract
      .connect(merchant)
      .getFunction("createCampaign")("Cross-instance campaign", 2599n, 10n, expiresAt),
  );
  const campaignEvents = await eventsByName(
    contract,
    campaignReceipt,
    "CampaignCreated",
  );
  assert.equal(campaignEvents.length, 1, "CampaignCreated must be emitted once");
  const campaignId = campaignEvents[0].args[0] as bigint;

  const claimReceipt = await confirm(
    await contract.connect(owner).getFunction("claimCoupon")(campaignId),
  );
  const claimEvents = await eventsByName(contract, claimReceipt, "CouponClaimed");
  assert.equal(claimEvents.length, 1, "CouponClaimed must be emitted once");
  const couponId = claimEvents[0].args[0] as bigint;

  return { connection, contract, record, merchant, owner, campaignId, couponId };
}

/** Signs the EIP-712 authorization and checks the recovered owner locally. */
async function signRedemption(
  setup: InstanceSetup,
  message: { deploymentId: string; issuedAt: bigint; deadline: bigint },
): Promise<string> {
  const { ethers } = setup.connection;
  const domain: TypedDataDomain = {
    name: "BlockchainCouponSystem",
    version: "1",
    chainId: BigInt(setup.record.chainId),
    verifyingContract: setup.record.address,
  };
  const payload = {
    deploymentId: message.deploymentId,
    couponId: setup.couponId,
    merchant: setup.merchant.address,
    issuedAt: message.issuedAt,
    deadline: message.deadline,
  };
  const signature = await setup.owner.signTypedData(domain, REDEEM_TYPES, payload);
  assert.equal(
    ethers.verifyTypedData(domain, REDEEM_TYPES, payload, signature),
    setup.owner.address,
    "test signature must recover the coupon owner",
  );
  return signature;
}

function assertTupleOutput(
  contractInterface: Interface,
  signature: string,
  expected: readonly { name: string; type: string }[],
): void {
  const fragment = contractInterface.getFunction(signature);
  assert.ok(fragment, `missing function ${signature}`);
  const output = fragment.outputs[0];
  assert.equal(output.baseType, "tuple", `${signature} must return a tuple`);
  assert.deepEqual(
    (output.components ?? []).map((component) => ({
      name: component.name,
      type: component.type,
    })),
    expected,
    `${signature} tuple members must match the documented struct`,
  );
}

test("the deployment network gate accepts only localhost", async () => {
  assert.equal(DEPLOYMENT_NETWORK_NAME, "localhost");
  assert.doesNotThrow(() => assertDeploymentNetwork(DEPLOYMENT_NETWORK_NAME));

  for (const name of ["default", "localNode", "hardhat", "mainnet", ""]) {
    assert.throws(
      () => assertDeploymentNetwork(name),
      /npm run contracts:deploy:local/,
      `network ${name} must be refused`,
    );
  }

  // Omitting `--network localhost` makes `network.create()` connect to the
  // in-process `default` network, which shares chainId 31337. Its name is what
  // the gate rejects, so a forgotten flag can no longer overwrite the artifact.
  const connection = await network.create();
  try {
    assert.equal(connection.networkName, "default");
    assert.throws(
      () => assertDeploymentNetwork(connection.networkName),
      /npm run contracts:deploy:local/,
    );
  } finally {
    await connection.close();
  }
});

test("generateDeploymentId returns distinct non-zero 32-byte identifiers", () => {
  const first = generateDeploymentId();
  const second = generateDeploymentId();

  assert.match(first, /^0x[0-9a-fA-F]{64}$/);
  assert.match(second, /^0x[0-9a-fA-F]{64}$/);
  assert.notEqual(first.toLowerCase(), ZERO_BYTES32);
  assert.notEqual(second.toLowerCase(), ZERO_BYTES32);
  assert.notEqual(first, second, "each deployment must receive a fresh id");
});

test("generateDeploymentId retries past zero bytes from the injected source", () => {
  const zero = new Uint8Array(32);
  const nonZero = new Uint8Array(32);
  nonZero[31] = 1;
  const outputs = [zero, zero, zero, nonZero];
  let calls = 0;

  const deploymentId = generateDeploymentId((length) => {
    assert.equal(length, 32, "the source is always asked for 32 bytes");
    return Uint8Array.from(outputs[calls++] ?? zero);
  });

  assert.equal(calls, 4, "three zero values must be retried");
  assert.match(deploymentId, /^0x[0-9a-fA-F]{64}$/);
  assert.notEqual(deploymentId.toLowerCase(), ZERO_BYTES32);
  assert.equal(deploymentId, `0x${"0".repeat(63)}1`);
});

test("generateDeploymentId stops after a bounded number of zero values", () => {
  let calls = 0;

  assert.throws(
    () =>
      generateDeploymentId(() => {
        calls += 1;
        return new Uint8Array(32);
      }),
    /non-zero deployment id/i,
  );
  assert.equal(calls, MAX_DEPLOYMENT_ID_ATTEMPTS);
});

test("buildDeploymentRecord emits exactly the documented eight fields", async () => {
  const { abi } = await artifacts.readArtifact("CouponSystem");
  const record = buildDeploymentRecord({
    chainId: LOCAL_CHAIN_ID,
    address: `0x${"11".repeat(20)}`,
    abi,
    transactionHash: `0x${"22".repeat(32)}`,
    deploymentBlock: 7,
    deploymentId: `0x${"33".repeat(32)}`,
    deploymentBlockHash: `0x${"44".repeat(32)}`,
  });

  assert.deepEqual(
    Object.keys(record).sort(),
    [...DEPLOYMENT_FIELD_NAMES].sort(),
    "the artifact must contain no extra or missing fields",
  );
  assert.equal(record.contractName, "CouponSystem");
  assert.equal(typeof record.chainId, "number");
  assert.equal(record.chainId, 31337);
  assert.equal(typeof record.deploymentBlock, "number");
  assert.equal(record.deploymentId, `0x${"33".repeat(32)}`);
  assert.match(record.deploymentId, /^0x[0-9a-fA-F]{64}$/);
  assert.match(record.deploymentBlockHash, /^0x[0-9a-fA-F]{64}$/);
  assert.deepEqual(record.abi, abi, "the ABI must be the compiled artifact ABI");
  assert.doesNotThrow(() => assertDeploymentRecord(record));
  assert.throws(
    () => assertDeploymentRecord({ ...record, extra: true }),
    /exactly/,
    "records with extra fields must be rejected",
  );
});

test("two deployments produce different identifiers that match the chain", async () => {
  const connection = await network.create();
  try {
    const first = await deployWithRecord(connection);
    const second = await deployWithRecord(connection);

    assert.notEqual(
      first.record.deploymentId,
      second.record.deploymentId,
      "a deployment must never reuse the previous identifier",
    );
    assert.notEqual(first.record.address, second.record.address);
    for (const { contract, record } of [first, second]) {
      assert.equal(record.chainId, LOCAL_CHAIN_ID);
      assert.ok(Number.isInteger(record.deploymentBlock));
      assert.equal(
        await contract.getFunction("deploymentId")(),
        record.deploymentId,
        "the artifact id must equal the on-chain getter",
      );
      await verifyDeploymentInstance(connection.ethers.provider, record);
    }
  } finally {
    await connection.close();
  }
});

test("instance verification rejects mismatched ids, hashes and chains", async () => {
  const connection = await network.create();
  try {
    const { record } = await deployWithRecord(connection);
    const provider = connection.ethers.provider;

    await assert.rejects(
      verifyDeploymentInstance(provider, {
        ...record,
        deploymentId: `0x${"11".repeat(32)}`,
      }),
      /deploymentId/,
    );
    await assert.rejects(
      verifyDeploymentInstance(provider, {
        ...record,
        deploymentBlockHash: `0x${"22".repeat(32)}`,
      }),
      /block hash/,
    );
    await assert.rejects(
      verifyDeploymentInstance(provider, { ...record, chainId: 1 }),
      /31337/,
    );
  } finally {
    await connection.close();
  }
});

test("the compiled ABI matches the documented public interface", async () => {
  const artifact = await artifacts.readArtifact("CouponSystem");
  assert.equal(artifact.contractName, "CouponSystem");
  const contractInterface = new Interface(artifact.abi);

  for (const signature of EXPECTED_FUNCTIONS) {
    const fragment = contractInterface.getFunction(signature);
    assert.ok(fragment, `missing function ${signature}`);
    assert.equal(
      fragment.format("sighash"),
      signature,
      `function ${signature} must exist with the documented signature`,
    );
  }

  for (const expected of EXPECTED_EVENTS) {
    const fragment = contractInterface.getEvent(expected.signature);
    assert.ok(fragment, `missing event ${expected.signature}`);
    assert.equal(fragment.format("sighash"), expected.signature);
    assert.deepEqual(
      fragment.inputs.map((input) => input.name),
      [...expected.names],
      `${expected.signature} parameter names and order must match`,
    );
    assert.deepEqual(
      fragment.inputs.map((input) => input.indexed),
      [...expected.indexed],
      `${expected.signature} indexed flags must match`,
    );
  }

  assert.equal(EXPECTED_ERRORS.length, 22);
  for (const signature of EXPECTED_ERRORS) {
    const fragment = contractInterface.getError(signature);
    assert.ok(fragment, `missing error ${signature}`);
    assert.equal(fragment.format("sighash"), signature);
  }

  // Exact set equality: undocumented entries may not slip into the compiled ABI
  // and the whitelist may not contain entries the compiler does not emit.
  const documentedFunctions = [
    ...EXPECTED_FUNCTIONS,
    ...OZ_INHERITED_FUNCTIONS,
  ];
  assert.equal(
    new Set(documentedFunctions).size,
    documentedFunctions.length,
    "the OZ whitelist must not repeat a documented function",
  );
  assert.deepEqual(
    sighashes(contractInterface, "function"),
    [...documentedFunctions].sort(),
    "compiled functions must equal the 16 documented ones plus the OZ whitelist",
  );

  const documentedEvents = [
    ...EXPECTED_EVENTS.map((event) => event.signature),
    ...OZ_INHERITED_EVENTS,
  ];
  assert.equal(new Set(documentedEvents).size, documentedEvents.length);
  assert.deepEqual(
    sighashes(contractInterface, "event"),
    [...documentedEvents].sort(),
    "compiled events must equal the four documented ones plus the OZ whitelist",
  );

  const documentedErrors = [...EXPECTED_ERRORS, ...OZ_INHERITED_ERRORS];
  assert.equal(new Set(documentedErrors).size, documentedErrors.length);
  assert.deepEqual(
    sighashes(contractInterface, "error"),
    [...documentedErrors].sort(),
    "compiled errors must equal the 22 documented ones plus the OZ whitelist",
  );

  // Only the four business writes may be nonpayable; all queries must be view.
  const writeFunctions = new Set<string>(WRITE_FUNCTIONS);
  assert.equal(writeFunctions.size, 4);
  for (const signature of EXPECTED_FUNCTIONS) {
    const fragment = contractInterface.getFunction(signature);
    assert.ok(fragment, `missing function ${signature}`);
    if (writeFunctions.has(signature)) {
      assert.equal(
        fragment.stateMutability,
        "nonpayable",
        `${signature} must be nonpayable`,
      );
    } else {
      assert.equal(
        fragment.stateMutability,
        "view",
        `${signature} must be view`,
      );
    }
  }
  assert.equal(
    contractInterface.fragments.filter(
      (fragment) =>
        fragment instanceof FunctionFragment &&
        fragment.stateMutability === "payable",
    ).length,
    0,
    "no function in the business interface may be payable",
  );

  assertTupleOutput(contractInterface, "getCampaign(uint256)", [
    { name: "id", type: "uint256" },
    { name: "merchant", type: "address" },
    { name: "name", type: "string" },
    { name: "faceValue", type: "uint256" },
    { name: "totalSupply", type: "uint256" },
    { name: "claimedCount", type: "uint256" },
    { name: "redeemedCount", type: "uint256" },
    { name: "expiresAt", type: "uint256" },
    { name: "createdAt", type: "uint256" },
  ]);
  assertTupleOutput(contractInterface, "getCoupon(uint256)", [
    { name: "id", type: "uint256" },
    { name: "campaignId", type: "uint256" },
    { name: "owner", type: "address" },
    { name: "claimedAt", type: "uint256" },
    { name: "redeemed", type: "bool" },
    { name: "redeemedAt", type: "uint256" },
    { name: "redeemedBy", type: "address" },
  ]);
  assertTupleOutput(contractInterface, "verifyCoupon(uint256,address)", [
    { name: "status", type: "uint8" },
    { name: "campaignId", type: "uint256" },
    { name: "merchant", type: "address" },
    { name: "owner", type: "address" },
    { name: "faceValue", type: "uint256" },
    { name: "expiresAt", type: "uint256" },
  ]);

  const scalarReturns: [string, string][] = [
    ["VERSION()", "string"],
    ["deploymentId()", "bytes32"],
    ["admin()", "address"],
    ["isMerchant(address)", "bool"],
    ["getCampaignCount()", "uint256"],
  ];
  for (const [signature, expectedType] of scalarReturns) {
    const fragment = contractInterface.getFunction(signature);
    assert.ok(fragment, `missing function ${signature}`);
    assert.equal(
      fragment.outputs.length,
      1,
      `${signature} must return exactly one value`,
    );
    assert.equal(
      fragment.outputs[0].type,
      expectedType,
      `${signature} return type must be ${expectedType}`,
    );
  }

  for (const signature of [
    "getCampaignIds(uint256,uint256)",
    "getMerchantCampaignIds(address,uint256,uint256)",
    "getUserCouponIds(address,uint256,uint256)",
  ]) {
    const fragment = contractInterface.getFunction(signature);
    assert.ok(fragment, `missing function ${signature}`);
    assert.deepEqual(
      fragment.outputs.map((output) => ({
        name: output.name,
        type: output.type,
      })),
      [
        { name: "ids", type: "uint256[]" },
        { name: "nextCursor", type: "uint256" },
        { name: "total", type: "uint256" },
      ],
      `${signature} must return (uint256[] ids, uint256 nextCursor, uint256 total)`,
    );
  }
});

test("an instance rejects a signature bound to another instance at the same address", async () => {
  // Two independent in-process networks share chain id, deterministic accounts
  // and nonces, so identical deploy sequences reuse the contract address.
  const connectionA = await network.create();
  const connectionB = await network.create();
  try {
    const [nowA, nowB] = await Promise.all([
      latestBlockTimestamp(connectionA),
      latestBlockTimestamp(connectionB),
    ]);
    const expiresAt = (nowA > nowB ? nowA : nowB) + 3600n;

    const setupA = await setupInstance(connectionA, expiresAt);
    const setupB = await setupInstance(connectionB, expiresAt);

    assert.equal(
      setupA.record.address.toLowerCase(),
      setupB.record.address.toLowerCase(),
      "fresh networks must reproduce the same deployment address",
    );
    assert.notEqual(setupA.record.deploymentId, setupB.record.deploymentId);
    assert.equal(setupA.campaignId, setupB.campaignId);
    assert.equal(setupA.couponId, setupB.couponId);
    assert.equal(
      await setupA.contract.getFunction("deploymentId")(),
      setupA.record.deploymentId,
    );
    assert.equal(
      await setupB.contract.getFunction("deploymentId")(),
      setupB.record.deploymentId,
    );

    const foreignIssuedAt = await latestBlockTimestamp(connectionB);
    const foreignDeadline = foreignIssuedAt + 300n;
    assert.ok(foreignDeadline < expiresAt);
    const signatureForA = await signRedemption(setupA, {
      deploymentId: setupA.record.deploymentId,
      issuedAt: foreignIssuedAt,
      deadline: foreignDeadline,
    });

    await setNextBlockTimestamp(connectionB, foreignIssuedAt + 1n);
    await expectCustomError(
      setupB.contract
        .connect(setupB.merchant)
        .getFunction("redeemCoupon")(
          setupB.couponId,
          foreignIssuedAt,
          foreignDeadline,
          signatureForA,
        ),
      setupB.contract.interface,
      "InvalidOwnerSignature",
    );
    assert.equal(
      (await setupB.contract.getFunction("getCoupon")(setupB.couponId)).redeemed,
      false,
      "a foreign instance signature must not redeem",
    );
    assert.equal(
      (await setupA.contract.getFunction("getCoupon")(setupA.couponId)).redeemed,
      false,
    );

    const issuedAt = await latestBlockTimestamp(connectionB);
    const deadline = issuedAt + 300n;
    const signatureForB = await signRedemption(setupB, {
      deploymentId: setupB.record.deploymentId,
      issuedAt,
      deadline,
    });
    await setNextBlockTimestamp(connectionB, issuedAt + 1n);
    await confirm(
      await setupB.contract
        .connect(setupB.merchant)
        .getFunction("redeemCoupon")(
          setupB.couponId,
          issuedAt,
          deadline,
          signatureForB,
        ),
    );

    const redeemed = await setupB.contract.getFunction("getCoupon")(
      setupB.couponId,
    );
    assert.equal(redeemed.redeemed, true);
    assert.equal(redeemed.redeemedBy, setupB.merchant.address);
  } finally {
    await connectionA.close();
    await connectionB.close();
  }
});

test("assertDeploymentReceipt rejects every incomplete or failed receipt", () => {
  const valid = {
    status: 1 as const,
    hash: `0x${"aa".repeat(32)}`,
    blockNumber: 5,
    blockHash: `0x${"bb".repeat(32)}`,
  };
  assert.doesNotThrow(() => assertDeploymentReceipt(valid));

  const invalid: {
    label: string;
    receipt: DeploymentReceiptLike | null;
    pattern: RegExp;
  }[] = [
    { label: "missing receipt", receipt: null, pattern: /receipt is missing/i },
    {
      label: "failed status",
      receipt: { ...valid, status: 0 },
      pattern: /did not succeed/i,
    },
    {
      label: "null status",
      receipt: { ...valid, status: null },
      pattern: /did not succeed/i,
    },
    {
      label: "null block hash",
      receipt: { ...valid, blockHash: null },
      pattern: /block hash/i,
    },
    {
      label: "malformed transaction hash",
      receipt: { ...valid, hash: "0x12" },
      pattern: /transaction hash/i,
    },
    {
      label: "fractional block number",
      receipt: { ...valid, blockNumber: 1.5 },
      pattern: /block number/i,
    },
    {
      label: "negative block number",
      receipt: { ...valid, blockNumber: -1 },
      pattern: /block number/i,
    },
    {
      label: "unsafe block number",
      receipt: { ...valid, blockNumber: Number.MAX_SAFE_INTEGER + 1 },
      pattern: /block number/i,
    },
  ];

  for (const item of invalid) {
    assert.throws(
      () => assertDeploymentReceipt(item.receipt),
      item.pattern,
      item.label,
    );
  }
});

test("verifyDeploymentInstance rejects an address without contract code", async () => {
  const { abi } = await artifacts.readArtifact("CouponSystem");
  const record = buildDeploymentRecord({
    chainId: LOCAL_CHAIN_ID,
    address: `0x${"11".repeat(20)}`,
    abi,
    transactionHash: `0x${"22".repeat(32)}`,
    deploymentBlock: 7,
    deploymentId: `0x${"33".repeat(32)}`,
    deploymentBlockHash: `0x${"44".repeat(32)}`,
  });

  for (const code of ["0x", "0x0"]) {
    const reads: string[] = [];
    const provider = {
      getNetwork: async () => {
        reads.push("getNetwork");
        return { chainId: BigInt(LOCAL_CHAIN_ID) };
      },
      getCode: async (address: string) => {
        reads.push("getCode");
        assert.equal(address, record.address);
        return code;
      },
      call: async () => {
        reads.push("call");
        throw new Error("provider.call must not run without contract code");
      },
      getBlock: async () => {
        reads.push("getBlock");
        throw new Error("provider.getBlock must not run without contract code");
      },
    };

    await assert.rejects(
      verifyDeploymentInstance(provider, record),
      /no contract code/,
      `code ${code} must be rejected`,
    );
    // Verification stops right after discovering the empty account.
    assert.deepEqual(reads, ["getNetwork", "getCode"]);
  }
});

test("assertDeploymentRecord rejects each malformed artifact field", async () => {
  const { abi } = await artifacts.readArtifact("CouponSystem");
  const record = buildDeploymentRecord({
    chainId: LOCAL_CHAIN_ID,
    address: `0x${"11".repeat(20)}`,
    abi,
    transactionHash: `0x${"22".repeat(32)}`,
    deploymentBlock: 7,
    deploymentId: `0x${"33".repeat(32)}`,
    deploymentBlockHash: `0x${"44".repeat(32)}`,
  });
  assert.doesNotThrow(() => assertDeploymentRecord(record));

  const abiWithoutDeploymentId = abi.filter((entry) => {
    const fragment = entry as { type?: string; name?: string };
    return !(fragment.type === "function" && fragment.name === "deploymentId");
  });
  const { address: _address, ...withoutAddress } = record;
  const cases: { label: string; record: unknown; pattern: RegExp }[] = [
    { label: "missing field", record: withoutAddress, pattern: /exactly/ },
    {
      label: "extra field",
      record: { ...record, extra: true },
      pattern: /exactly/,
    },
    {
      label: "wrong contract name",
      record: { ...record, contractName: "NotCouponSystem" },
      pattern: /contractName must be "CouponSystem"/,
    },
    { label: "empty ABI", record: { ...record, abi: [] }, pattern: /non-empty/ },
    {
      label: "ABI without deploymentId()",
      record: { ...record, abi: abiWithoutDeploymentId },
      pattern: /deploymentId\(\)/,
    },
    {
      label: "zero deploymentId",
      record: { ...record, deploymentId: ZERO_BYTES32 },
      pattern: /non-zero 32-byte/,
    },
    {
      label: "wrong chainId",
      record: { ...record, chainId: 1 },
      pattern: /chainId must be 31337/,
    },
    {
      label: "malformed address",
      record: { ...record, address: "0x1234" },
      pattern: /20-byte hex address/,
    },
    {
      label: "malformed transaction hash",
      record: { ...record, transactionHash: "0x12" },
      pattern: /transactionHash/,
    },
    {
      label: "malformed block hash",
      record: { ...record, deploymentBlockHash: `0x${"zz".repeat(32)}` },
      pattern: /deploymentBlockHash/,
    },
    {
      label: "negative block",
      record: { ...record, deploymentBlock: -1 },
      pattern: /deploymentBlock must be a non-negative integer/,
    },
    {
      label: "fractional block",
      record: { ...record, deploymentBlock: 1.5 },
      pattern: /deploymentBlock must be a non-negative integer/,
    },
  ];

  for (const item of cases) {
    assert.throws(
      () => assertDeploymentRecord(item.record),
      item.pattern,
      item.label,
    );
  }
});

test("generateDeploymentId rejects random sources with the wrong length", () => {
  for (const length of [0, 31, 33]) {
    let calls = 0;
    assert.throws(
      () =>
        generateDeploymentId((size) => {
          calls += 1;
          assert.equal(size, 32, "the source is always asked for 32 bytes");
          return new Uint8Array(length);
        }),
      /exactly 32 bytes/,
      `a ${length}-byte source must be rejected`,
    );
    assert.equal(calls, 1, "a bad source must not be retried");
  }

  assert.throws(
    () => generateDeploymentId(() => [0] as unknown as Uint8Array),
    /exactly 32 bytes/,
    "a non-Uint8Array source must be rejected",
  );
});
