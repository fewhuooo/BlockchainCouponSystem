import assert from "node:assert/strict";
import { test } from "node:test";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/types";
import type {
  ContractTransactionResponse,
  TypedDataDomain,
  TypedDataField,
} from "ethers";
import {
  blockTimestamp,
  confirm,
  deploySystem,
  eventsByName,
  expectCustomError,
  latestBlockTimestamp,
  mineAtTimestamp,
  normalizeArg,
  setMerchant,
  setNextBlockTimestamp,
  withSystem,
  type SystemFixture,
} from "./helpers.js";

/** Order of secp256k1; valid signatures use s <= n / 2. */
const SECP256K1_N =
  0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

const REDEEM_TYPES: Record<string, TypedDataField[]> = {
  RedeemCoupon: [
    { name: "deploymentId", type: "bytes32" },
    { name: "couponId", type: "uint256" },
    { name: "merchant", type: "address" },
    { name: "issuedAt", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
};

interface RedeemMessage {
  deploymentId: string;
  couponId: bigint;
  merchant: string;
  issuedAt: bigint;
  deadline: bigint;
}

interface RedemptionSetup {
  fixture: SystemFixture;
  merchant: HardhatEthersSigner;
  otherMerchant: HardhatEthersSigner;
  owner: HardhatEthersSigner;
  outsider: HardhatEthersSigner;
  campaignId: bigint;
  couponId: bigint;
  expiresAt: bigint;
  contractAddress: string;
}

/** Authorizes a merchant, creates a campaign and has `owner` claim one coupon. */
async function setupRedemption(
  fixture: SystemFixture,
  options: { expiresInSeconds?: bigint } = {},
): Promise<RedemptionSetup> {
  const { couponSystem, signers, connection } = fixture;
  const [, merchant, owner, otherMerchant, outsider] = signers;

  await setMerchant(couponSystem, merchant.address, true);
  const expiresAt =
    (await latestBlockTimestamp(connection)) + (options.expiresInSeconds ?? 3600n);
  const campaignReceipt = await confirm(
    await couponSystem
      .connect(merchant)
      .getFunction("createCampaign")("Redemption campaign", 1234n, 10n, expiresAt),
  );
  const campaignEvents = await eventsByName(
    couponSystem,
    campaignReceipt,
    "CampaignCreated",
  );
  assert.equal(campaignEvents.length, 1, "CampaignCreated must be emitted once");
  const campaignId = campaignEvents[0].args[0] as bigint;

  const claimReceipt = await confirm(
    await couponSystem.connect(owner).getFunction("claimCoupon")(campaignId),
  );
  const claimEvents = await eventsByName(
    couponSystem,
    claimReceipt,
    "CouponClaimed",
  );
  assert.equal(claimEvents.length, 1, "CouponClaimed must be emitted once");
  const couponId = claimEvents[0].args[0] as bigint;

  const campaign = await couponSystem.getFunction("getCampaign")(campaignId);
  assert.equal(campaign.expiresAt, expiresAt);

  return {
    fixture,
    merchant,
    otherMerchant,
    owner,
    outsider,
    campaignId,
    couponId,
    expiresAt: campaign.expiresAt as bigint,
    contractAddress: await couponSystem.getAddress(),
  };
}

/**
 * Signs the EIP-712 redemption authorization and asserts the signature recovers
 * the expected wallet before the contract ever sees it.
 */
async function signAuthorization(
  fixture: SystemFixture,
  signer: HardhatEthersSigner,
  message: RedeemMessage,
  overrides: { chainId?: bigint; verifyingContract?: string } = {},
): Promise<string> {
  const { ethers, couponSystem } = fixture;
  const domain: TypedDataDomain = {
    name: "BlockchainCouponSystem",
    version: "1",
    chainId:
      overrides.chainId ?? (await ethers.provider.getNetwork()).chainId,
    verifyingContract:
      overrides.verifyingContract ?? (await couponSystem.getAddress()),
  };
  const signature = await signer.signTypedData(domain, REDEEM_TYPES, message);
  assert.equal(
    ethers.verifyTypedData(domain, REDEEM_TYPES, message, signature),
    signer.address,
    "test signature must recover the expected signer",
  );
  return signature;
}

function redeemMessage(
  setup: RedemptionSetup,
  issuedAt: bigint,
  deadline: bigint,
  overrides: Partial<RedeemMessage> = {},
): RedeemMessage {
  return {
    deploymentId: setup.fixture.deploymentId,
    couponId: setup.couponId,
    merchant: setup.merchant.address,
    issuedAt,
    deadline,
    ...overrides,
  };
}

async function redeemCoupon(
  setup: RedemptionSetup,
  caller: HardhatEthersSigner,
  couponId: bigint,
  issuedAt: bigint,
  deadline: bigint,
  signature: string,
  overrides: Record<string, unknown> = {},
): Promise<ContractTransactionResponse> {
  return setup.fixture.couponSystem
    .connect(caller)
    .getFunction("redeemCoupon")(couponId, issuedAt, deadline, signature, overrides);
}

/** Asserts the custom error while keeping the failing scenario in the message. */
async function expectContractError(
  fixture: SystemFixture,
  label: string,
  name: string,
  promise: Promise<unknown>,
  args: readonly unknown[] = [],
): Promise<void> {
  try {
    await expectCustomError(promise, fixture.couponSystem.interface, name, args);
  } catch (error) {
    assert.fail(`${label}: ${(error as Error).message}`);
  }
}

async function expectInvalidOwnerSignature(
  promise: Promise<unknown>,
  fixture: SystemFixture,
  label: string,
): Promise<void> {
  await expectContractError(fixture, label, "InvalidOwnerSignature", promise);
}

async function getCoupon(setup: RedemptionSetup, couponId = setup.couponId) {
  return setup.fixture.couponSystem.getFunction("getCoupon")(couponId);
}

async function getCampaign(setup: RedemptionSetup) {
  return setup.fixture.couponSystem
    .getFunction("getCampaign")(setup.campaignId);
}

async function verifyCoupon(
  setup: RedemptionSetup,
  couponId: bigint,
  merchant: string,
) {
  const result = await setup.fixture.couponSystem
    .getFunction("verifyCoupon")(couponId, merchant);
  return {
    status: Number(result.status),
    campaignId: result.campaignId as bigint,
    merchant: result.merchant as string,
    owner: result.owner as string,
    faceValue: result.faceValue as bigint,
    expiresAt: result.expiresAt as bigint,
  };
}

test("a valid authorization redeems the coupon exactly once", async () => {
  await withSystem(async (fixture) => {
    const { connection, couponSystem, ethers } = fixture;
    const setup = await setupRedemption(fixture);
    const claimed = await getCoupon(setup);

    const issuedAt = await latestBlockTimestamp(connection);
    const deadline = issuedAt + 300n;
    const signature = await signAuthorization(
      fixture,
      setup.owner,
      redeemMessage(setup, issuedAt, deadline),
    );

    await setNextBlockTimestamp(connection, issuedAt + 1n);
    const receipt = await confirm(
      await redeemCoupon(
        setup,
        setup.merchant,
        setup.couponId,
        issuedAt,
        deadline,
        signature,
      ),
    );
    const redeemedAt = await blockTimestamp(fixture, receipt);
    assert.equal(redeemedAt, issuedAt + 1n);

    const coupon = await getCoupon(setup);
    assert.equal(coupon.redeemed, true);
    assert.equal(coupon.redeemedAt, redeemedAt);
    assert.equal(coupon.redeemedBy, setup.merchant.address);
    assert.equal(coupon.owner, setup.owner.address);
    assert.equal(coupon.claimedAt, claimed.claimedAt);
    assert.equal(coupon.campaignId, setup.campaignId);

    const campaign = await getCampaign(setup);
    assert.equal(campaign.redeemedCount, 1n);
    assert.equal(campaign.claimedCount, 1n);
    assert.equal(campaign.totalSupply, 10n);
    assert.equal(campaign.totalSupply - campaign.claimedCount, 9n);

    const redemptionEvents = await eventsByName(
      couponSystem,
      receipt,
      "CouponRedeemed",
    );
    assert.equal(redemptionEvents.length, 1);
    assert.deepEqual(
      redemptionEvents[0].args.map(normalizeArg),
      [
        setup.couponId,
        setup.owner.address,
        setup.merchant.address,
        setup.campaignId,
        redeemedAt,
      ].map(normalizeArg),
    );

    const fragment = couponSystem.interface.getEvent("CouponRedeemed");
    assert.ok(fragment);
    const logs = receipt.logs.filter(
      (log) =>
        log.address.toLowerCase() === setup.contractAddress.toLowerCase() &&
        log.topics[0] === fragment.topicHash,
    );
    assert.equal(logs.length, 1);
    assert.deepEqual(logs[0].topics, [
      fragment.topicHash,
      ethers.zeroPadValue(ethers.toBeHex(setup.couponId), 32),
      ethers.zeroPadValue(setup.owner.address, 32),
      ethers.zeroPadValue(setup.merchant.address, 32),
    ]);

    const page = await couponSystem.getFunction("getUserCouponIds")(
      setup.owner.address,
      0n,
      10n,
    );
    assert.deepEqual(Array.from(page.ids as bigint[]), [setup.couponId]);
    assert.equal(
      await couponSystem.getFunction("hasClaimed")(
        setup.campaignId,
        setup.owner.address,
      ),
      true,
    );

    // History stays readable after expiry; redemption wins over Expired.
    await mineAtTimestamp(connection, setup.expiresAt + 10n);
    const historical = await getCoupon(setup);
    assert.equal(historical.redeemed, true);
    assert.equal(historical.redeemedAt, redeemedAt);
    const verification = await verifyCoupon(
      setup,
      setup.couponId,
      setup.merchant.address,
    );
    assert.equal(verification.status, 2);
    assert.equal(verification.campaignId, setup.campaignId);
    assert.equal(verification.faceValue, 1234n);
    assert.equal((await getCampaign(setup)).redeemedCount, 1n);
  });
});

test("a second redemption fails even when both signatures are valid", async () => {
  await withSystem(async (fixture) => {
    const { connection } = fixture;
    const setup = await setupRedemption(fixture);

    const issuedAt = await latestBlockTimestamp(connection);
    const firstDeadline = issuedAt + 300n;
    const secondDeadline = issuedAt + 299n;
    const firstSignature = await signAuthorization(
      fixture,
      setup.owner,
      redeemMessage(setup, issuedAt, firstDeadline),
    );
    const secondSignature = await signAuthorization(
      fixture,
      setup.owner,
      redeemMessage(setup, issuedAt + 1n, secondDeadline + 1n),
    );

    const receipt = await confirm(
      await redeemCoupon(
        setup,
        setup.merchant,
        setup.couponId,
        issuedAt,
        firstDeadline,
        firstSignature,
      ),
    );
    const redeemedAt = await blockTimestamp(fixture, receipt);

    await expectCustomError(
      redeemCoupon(
        setup,
        setup.merchant,
        setup.couponId,
        issuedAt + 1n,
        secondDeadline + 1n,
        secondSignature,
      ),
      fixture.couponSystem.interface,
      "CouponAlreadyRedeemed",
      [setup.couponId],
    );

    const coupon = await getCoupon(setup);
    assert.equal(coupon.redeemedAt, redeemedAt);
    assert.equal(coupon.redeemedBy, setup.merchant.address);
    assert.equal((await getCampaign(setup)).redeemedCount, 1n);
  });
});

test("another authorized merchant is rejected with WrongMerchant", async () => {
  await withSystem(async (fixture) => {
    const { couponSystem } = fixture;
    const setup = await setupRedemption(fixture);
    await setMerchant(couponSystem, setup.otherMerchant.address, true);

    await expectCustomError(
      redeemCoupon(
        setup,
        setup.otherMerchant,
        setup.couponId,
        0n,
        0n,
        "0x",
      ),
      couponSystem.interface,
      "WrongMerchant",
      [setup.couponId, setup.otherMerchant.address],
    );
    assert.equal((await getCoupon(setup)).redeemed, false);
  });
});

test("an unauthorized merchant is rejected with WrongMerchant first", async () => {
  await withSystem(async (fixture) => {
    const { couponSystem } = fixture;
    const setup = await setupRedemption(fixture);
    assert.equal(
      await couponSystem.getFunction("isMerchant")(setup.outsider.address),
      false,
    );

    await expectCustomError(
      redeemCoupon(setup, setup.outsider, setup.couponId, 0n, 0n, "0x"),
      couponSystem.interface,
      "WrongMerchant",
      [setup.couponId, setup.outsider.address],
    );
  });
});

test("a disabled merchant cannot redeem until it is restored", async () => {
  await withSystem(async (fixture) => {
    const { connection, couponSystem } = fixture;
    const setup = await setupRedemption(fixture);

    await setMerchant(couponSystem, setup.merchant.address, false);
    let issuedAt = await latestBlockTimestamp(connection);
    await expectCustomError(
      redeemCoupon(
        setup,
        setup.merchant,
        setup.couponId,
        issuedAt,
        issuedAt + 300n,
        await signAuthorization(
          fixture,
          setup.owner,
          redeemMessage(setup, issuedAt, issuedAt + 300n),
        ),
      ),
      couponSystem.interface,
      "MerchantNotAuthorized",
      [setup.merchant.address],
    );
    assert.equal((await getCoupon(setup)).redeemed, false);

    await setMerchant(couponSystem, setup.merchant.address, true);

    issuedAt = await latestBlockTimestamp(connection);
    await confirm(
      await redeemCoupon(
        setup,
        setup.merchant,
        setup.couponId,
        issuedAt,
        issuedAt + 300n,
        await signAuthorization(
          fixture,
          setup.owner,
          redeemMessage(setup, issuedAt, issuedAt + 300n),
        ),
      ),
    );
    const coupon = await getCoupon(setup);
    assert.equal(coupon.redeemed, true);
    assert.equal(coupon.redeemedBy, setup.merchant.address);
  });
});

test("an expired campaign rejects redemption with CampaignExpired", async () => {
  await withSystem(async (fixture) => {
    const { connection, couponSystem } = fixture;
    const setup = await setupRedemption(fixture, { expiresInSeconds: 120n });

    await mineAtTimestamp(connection, setup.expiresAt);
    await expectCustomError(
      redeemCoupon(
        setup,
        setup.merchant,
        setup.couponId,
        setup.expiresAt - 300n,
        setup.expiresAt,
        "0x",
      ),
      couponSystem.interface,
      "CampaignExpired",
      [setup.campaignId],
    );
    assert.equal((await getCoupon(setup)).redeemed, false);
  });
});

test("verifyCoupon returns a fully zeroed NotFound result", async () => {
  await withSystem(async (fixture) => {
    const { ethers } = fixture;
    const setup = await setupRedemption(fixture);

    const zeroed = {
      status: 0,
      campaignId: 0n,
      merchant: ethers.ZeroAddress,
      owner: ethers.ZeroAddress,
      faceValue: 0n,
      expiresAt: 0n,
    };
    for (const missingId of [0n, 42n]) {
      assert.deepEqual(
        await verifyCoupon(setup, missingId, setup.merchant.address),
        zeroed,
      );
    }
  });
});

test("verifyCoupon reports WrongMerchant with the real coupon data", async () => {
  await withSystem(async (fixture) => {
    const { ethers } = fixture;
    const setup = await setupRedemption(fixture);

    for (const stranger of [setup.otherMerchant.address, ethers.ZeroAddress]) {
      assert.deepEqual(await verifyCoupon(setup, setup.couponId, stranger), {
        status: 5,
        campaignId: setup.campaignId,
        merchant: setup.merchant.address,
        owner: setup.owner.address,
        faceValue: 1234n,
        expiresAt: setup.expiresAt,
      });
    }
  });
});

test("verifyCoupon reports Redeemable for a fresh coupon", async () => {
  await withSystem(async (fixture) => {
    const setup = await setupRedemption(fixture);
    assert.deepEqual(
      await verifyCoupon(setup, setup.couponId, setup.merchant.address),
      {
        status: 1,
        campaignId: setup.campaignId,
        merchant: setup.merchant.address,
        owner: setup.owner.address,
        faceValue: 1234n,
        expiresAt: setup.expiresAt,
      },
    );
  });
});

test("verifyCoupon keeps Redeemed ahead of disabled and expired states", async () => {
  await withSystem(async (fixture) => {
    const { connection, couponSystem } = fixture;
    const setup = await setupRedemption(fixture);

    const issuedAt = await latestBlockTimestamp(connection);
    await confirm(
      await redeemCoupon(
        setup,
        setup.merchant,
        setup.couponId,
        issuedAt,
        issuedAt + 300n,
        await signAuthorization(
          fixture,
          setup.owner,
          redeemMessage(setup, issuedAt, issuedAt + 300n),
        ),
      ),
    );

    assert.equal(
      (await verifyCoupon(setup, setup.couponId, setup.merchant.address))
        .status,
      2,
    );

    await setMerchant(couponSystem, setup.merchant.address, false);
    await mineAtTimestamp(connection, setup.expiresAt + 10n);
    assert.equal(
      (await verifyCoupon(setup, setup.couponId, setup.merchant.address))
        .status,
      2,
    );
    assert.equal(
      (await verifyCoupon(setup, setup.couponId, setup.otherMerchant.address))
        .status,
      5,
    );
  });
});

test("verifyCoupon reports MerchantDisabled ahead of Expired", async () => {
  await withSystem(async (fixture) => {
    const { connection, couponSystem } = fixture;
    const setup = await setupRedemption(fixture);

    await setMerchant(couponSystem, setup.merchant.address, false);
    assert.equal(
      (await verifyCoupon(setup, setup.couponId, setup.merchant.address))
        .status,
      4,
    );

    await mineAtTimestamp(connection, setup.expiresAt + 10n);
    assert.equal(
      (await verifyCoupon(setup, setup.couponId, setup.merchant.address))
        .status,
      4,
    );

    await setMerchant(couponSystem, setup.merchant.address, true);
    const expired = await verifyCoupon(
      setup,
      setup.couponId,
      setup.merchant.address,
    );
    assert.equal(expired.status, 3);
    assert.equal(expired.campaignId, setup.campaignId);
    assert.equal(expired.owner, setup.owner.address);
    assert.equal(expired.expiresAt, setup.expiresAt);
    assert.equal((await getCoupon(setup)).redeemed, false);
  });
});

test("tampering with any signed field invalidates the signature", async () => {
  const tampers: {
    label: string;
    mutate: (
      setup: RedemptionSetup,
      issuedAt: bigint,
      deadline: bigint,
    ) => { message: RedeemMessage; caller?: HardhatEthersSigner };
  }[] = [
    {
      label: "couponId",
      mutate: (setup, issuedAt, deadline) => ({
        message: redeemMessage(setup, issuedAt, deadline, {
          couponId: setup.couponId + 1n,
        }),
      }),
    },
    {
      label: "merchant",
      mutate: (setup, issuedAt, deadline) => ({
        message: redeemMessage(setup, issuedAt, deadline, {
          merchant: setup.otherMerchant.address,
        }),
      }),
    },
    {
      label: "issuedAt",
      mutate: (setup, issuedAt, deadline) => ({
        message: redeemMessage(setup, issuedAt + 1n, deadline),
      }),
    },
    {
      label: "deadline",
      mutate: (setup, issuedAt, deadline) => ({
        message: redeemMessage(setup, issuedAt, deadline - 1n),
      }),
    },
    {
      label: "deploymentId",
      mutate: (setup, issuedAt, deadline) => ({
        message: redeemMessage(setup, issuedAt, deadline, {
          deploymentId: setup.fixture.ethers.hexlify(
            setup.fixture.ethers.randomBytes(32),
          ),
        }),
      }),
    },
  ];

  for (const tamper of tampers) {
    await withSystem(async (fixture) => {
      const { connection } = fixture;
      const setup = await setupRedemption(fixture);
      const issuedAt = await latestBlockTimestamp(connection);
      const deadline = issuedAt + 300n;
      const { message, caller = setup.merchant } = tamper.mutate(
        setup,
        issuedAt,
        deadline,
      );

      const signature = await signAuthorization(
        fixture,
        setup.owner,
        message,
      );
      await expectInvalidOwnerSignature(
        redeemCoupon(
          setup,
          caller,
          setup.couponId,
          issuedAt,
          deadline,
          signature,
        ),
        fixture,
        `tampered ${tamper.label}`,
      );
      assert.equal(
        (await getCoupon(setup)).redeemed,
        false,
        `${tamper.label} tampering must not redeem`,
      );
    });
  }
});

test("a signature from a non-owner wallet is rejected", async () => {
  await withSystem(async (fixture) => {
    const { connection, couponSystem } = fixture;
    const setup = await setupRedemption(fixture);

    const issuedAt = await latestBlockTimestamp(connection);
    const deadline = issuedAt + 300n;
    const signature = await signAuthorization(
      fixture,
      setup.outsider,
      redeemMessage(setup, issuedAt, deadline),
    );

    await expectCustomError(
      redeemCoupon(
        setup,
        setup.merchant,
        setup.couponId,
        issuedAt,
        deadline,
        signature,
      ),
      couponSystem.interface,
      "InvalidOwnerSignature",
      [],
    );
    assert.equal((await getCoupon(setup)).redeemed, false);
  });
});

test("domain separation rejects other chains, contracts and instances", async () => {
  await withSystem(async (fixture) => {
    const { connection, ethers } = fixture;
    const setup = await setupRedemption(fixture);
    const { couponSystem: secondSystem, deploymentId: secondDeploymentId } =
      await deploySystem(ethers);
    const secondAddress = await secondSystem.getAddress();
    assert.notEqual(secondDeploymentId, fixture.deploymentId);

    const issuedAt = await latestBlockTimestamp(connection);
    const deadline = issuedAt + 300n;
    const message = redeemMessage(setup, issuedAt, deadline);

    const isolated = [
      {
        label: "chainId",
        signature: await signAuthorization(fixture, setup.owner, message, {
          chainId: 1n,
        }),
      },
      {
        label: "verifyingContract",
        signature: await signAuthorization(fixture, setup.owner, message, {
          verifyingContract: secondAddress,
        }),
      },
      {
        label: "deploymentId",
        signature: await signAuthorization(fixture, setup.owner, {
          ...message,
          deploymentId: secondDeploymentId,
        }),
      },
    ];

    for (const item of isolated) {
      await expectInvalidOwnerSignature(
        redeemCoupon(
          setup,
          setup.merchant,
          setup.couponId,
          issuedAt,
          deadline,
          item.signature,
        ),
        fixture,
        `isolated ${item.label}`,
      );
    }
    assert.equal((await getCoupon(setup)).redeemed, false);
  });
});

test("eip712Domain exposes exactly the documented signing domain", async () => {
  await withSystem(async (fixture) => {
    const { connection, couponSystem, ethers } = fixture;
    const contractAddress = await couponSystem.getAddress();
    const domain = await couponSystem.getFunction("eip712Domain")();

    // ethers 6.17 decodes the tuple into a named Result(7); bytes1 surfaces as
    // a hex string, chainId as bigint and extensions as an empty Result array.
    assert.equal(domain.length, 7);
    assert.equal(domain[0], "0x0f");
    assert.equal(domain[1], "BlockchainCouponSystem");
    assert.equal(domain[2], "1");
    assert.equal(domain[3], 31337n);
    assert.equal(
      ethers.getAddress(domain[4] as string),
      ethers.getAddress(contractAddress),
    );
    assert.equal(domain[5], ethers.ZeroHash);
    assert.equal(domain.extensions.length, 0);
    assert.deepEqual(Array.from(domain.extensions), []);

    // OpenZeppelin's field bitmap: 0x01 name, 0x02 version, 0x04 chainId,
    // 0x08 verifyingContract; 0x10 salt and 0x20 extensions are not used.
    assert.equal(domain.fields, "0x0f");
    assert.equal(Number.parseInt(domain.fields as string, 16), 0x0f);
    assert.equal(domain.name, "BlockchainCouponSystem");
    assert.equal(domain.version, "1");
    assert.equal(domain.chainId, 31337n);
    assert.equal(
      ethers.getAddress(domain.verifyingContract as string),
      ethers.getAddress(contractAddress),
    );
    assert.equal(domain.salt, ethers.ZeroHash);

    // The on-chain domain and the hand-written test domain hash identically.
    const canonicalDomain: TypedDataDomain = {
      name: "BlockchainCouponSystem",
      version: "1",
      chainId: 31337n,
      verifyingContract: contractAddress,
    };
    const onChainDomain: TypedDataDomain = {
      name: domain.name as string,
      version: domain.version as string,
      chainId: domain.chainId as bigint,
      verifyingContract: domain.verifyingContract as string,
    };
    assert.deepEqual(onChainDomain, canonicalDomain);
    assert.equal(
      ethers.TypedDataEncoder.hashDomain(onChainDomain),
      ethers.TypedDataEncoder.hashDomain(canonicalDomain),
    );

    // Empirical proof: a signature built from the on-chain domain is accepted.
    const setup = await setupRedemption(fixture);
    const issuedAt = await latestBlockTimestamp(connection);
    const deadline = issuedAt + 300n;
    const message = redeemMessage(setup, issuedAt, deadline);
    const signature = await setup.owner.signTypedData(
      onChainDomain,
      REDEEM_TYPES,
      message,
    );
    assert.equal(
      ethers.verifyTypedData(onChainDomain, REDEEM_TYPES, message, signature),
      setup.owner.address,
    );

    await setNextBlockTimestamp(connection, issuedAt + 1n);
    const receipt = await confirm(
      await redeemCoupon(
        setup,
        setup.merchant,
        setup.couponId,
        issuedAt,
        deadline,
        signature,
      ),
    );
    assert.equal(await blockTimestamp(fixture, receipt), issuedAt + 1n);
    const coupon = await getCoupon(setup);
    assert.equal(coupon.redeemed, true);
    assert.equal(coupon.redeemedAt, issuedAt + 1n);
    assert.equal(coupon.redeemedBy, setup.merchant.address);
    assert.equal((await getCampaign(setup)).redeemedCount, 1n);
  });
});

test("an invalid v byte alone is rejected as InvalidOwnerSignature", async () => {
  await withSystem(async (fixture) => {
    const { connection, couponSystem, ethers } = fixture;
    const setup = await setupRedemption(fixture);

    const issuedAt = await latestBlockTimestamp(connection);
    const deadline = issuedAt + 300n;
    const signature = await signAuthorization(
      fixture,
      setup.owner,
      redeemMessage(setup, issuedAt, deadline),
    );

    const parsed = ethers.Signature.from(signature);
    const invalidV = ethers.concat([
      parsed.r,
      parsed.s,
      ethers.toBeHex(29, 1),
    ]);
    assert.equal(ethers.dataLength(invalidV), 65);
    // r, s and the length are identical to the working signature: only v differs.
    assert.equal(
      ethers.concat([parsed.r, parsed.s, ethers.toBeHex(parsed.v, 1)]),
      signature,
    );
    // Ethers refuses to reinterpret these bytes, so v=29 is not another valid
    // signature but an invalid recovery byte.
    assert.throws(() => ethers.Signature.from(invalidV), /invalid v/i);

    await expectInvalidOwnerSignature(
      redeemCoupon(
        setup,
        setup.merchant,
        setup.couponId,
        issuedAt,
        deadline,
        invalidV,
      ),
      fixture,
      "invalid v signature",
    );
    assert.equal((await getCoupon(setup)).redeemed, false);
  });
});

test("a zero r or s value is rejected as InvalidOwnerSignature", async () => {
  await withSystem(async (fixture) => {
    const { connection, couponSystem, ethers } = fixture;
    const setup = await setupRedemption(fixture);

    const issuedAt = await latestBlockTimestamp(connection);
    const deadline = issuedAt + 300n;
    const signature = await signAuthorization(
      fixture,
      setup.owner,
      redeemMessage(setup, issuedAt, deadline),
    );
    const parsed = ethers.Signature.from(signature);
    const zeroR = ethers.concat([
      ethers.toBeHex(0, 32),
      parsed.s,
      ethers.toBeHex(parsed.v, 1),
    ]);
    const zeroS = ethers.concat([
      parsed.r,
      ethers.toBeHex(0, 32),
      ethers.toBeHex(parsed.v, 1),
    ]);

    // Both values fill the same 65-byte layout with a valid v; only one scalar
    // of the pair is zero, so nothing else about the signature changed.
    for (const item of [
      { label: "zero r", signature: zeroR, zeroField: "r" as const },
      { label: "zero s", signature: zeroS, zeroField: "s" as const },
    ]) {
      assert.equal(ethers.dataLength(item.signature), 65);
      const reparsed = ethers.Signature.from(item.signature);
      assert.equal(reparsed.v, parsed.v);
      if (item.zeroField === "r") {
        assert.equal(BigInt(reparsed.r), 0n);
        assert.equal(reparsed.s, parsed.s);
      } else {
        assert.equal(BigInt(reparsed.s), 0n);
        assert.equal(reparsed.r, parsed.r);
      }

      await expectInvalidOwnerSignature(
        redeemCoupon(
          setup,
          setup.merchant,
          setup.couponId,
          issuedAt,
          deadline,
          item.signature,
        ),
        fixture,
        `${item.label} signature`,
      );
    }
    assert.equal((await getCoupon(setup)).redeemed, false);
  });
});

test("signatures with a length other than 65 bytes are rejected", async () => {
  await withSystem(async (fixture) => {
    const { connection, couponSystem, ethers } = fixture;
    const setup = await setupRedemption(fixture);

    const issuedAt = await latestBlockTimestamp(connection);
    const deadline = issuedAt + 300n;
    const invalid = [
      { label: "empty", signature: "0x" },
      { label: "64 bytes", signature: ethers.hexlify(ethers.randomBytes(64)) },
      { label: "66 bytes", signature: ethers.hexlify(ethers.randomBytes(66)) },
    ];

    for (const item of invalid) {
      await expectInvalidOwnerSignature(
        redeemCoupon(
          setup,
          setup.merchant,
          setup.couponId,
          issuedAt,
          deadline,
          item.signature,
        ),
        fixture,
        `${item.label} signature`,
      );
    }
    assert.equal((await getCoupon(setup)).redeemed, false);
  });
});

test("a high-s malleated signature is rejected while the original works", async () => {
  await withSystem(async (fixture) => {
    const { connection, couponSystem, ethers } = fixture;
    const setup = await setupRedemption(fixture);

    const issuedAt = await latestBlockTimestamp(connection);
    const deadline = issuedAt + 300n;
    const message = redeemMessage(setup, issuedAt, deadline);
    const signature = await signAuthorization(fixture, setup.owner, message);

    const parsed = ethers.Signature.from(signature);
    const highS = ethers.toBeHex(SECP256K1_N - BigInt(parsed.s), 32);
    assert.ok(BigInt(highS) > SECP256K1_N / 2n, "high s must exceed half order");
    const v = parsed.v === 27 ? 28 : 27;
    // `Signature.serialized` refuses high-s, so assemble r || s || v directly.
    const malleated = ethers.concat([parsed.r, highS, ethers.toBeHex(v, 1)]);
    assert.equal(ethers.dataLength(malleated), 65);
    assert.equal(ethers.Signature.from(malleated).isValid(), false);

    const domain: TypedDataDomain = {
      name: "BlockchainCouponSystem",
      version: "1",
      chainId: (await ethers.provider.getNetwork()).chainId,
      verifyingContract: setup.contractAddress,
    };
    // Reducing the malleated signature reproduces the one the owner actually
    // produced, so these bytes are the same ECDSA point with a high s rather
    // than an unrelated malformed signature.
    const canonical = ethers.Signature.from(malleated).getCanonical().serialized;
    assert.equal(canonical, signature, "flipping s and v must restore the original");
    assert.equal(
      ethers.verifyTypedData(domain, REDEEM_TYPES, message, canonical),
      setup.owner.address,
    );

    await expectInvalidOwnerSignature(
      redeemCoupon(
        setup,
        setup.merchant,
        setup.couponId,
        issuedAt,
        deadline,
        malleated,
      ),
      fixture,
      "high-s signature",
    );
    assert.equal((await getCoupon(setup)).redeemed, false);

    await confirm(
      await redeemCoupon(
        setup,
        setup.merchant,
        setup.couponId,
        issuedAt,
        deadline,
        signature,
      ),
    );
    assert.equal((await getCoupon(setup)).redeemed, true);
  });
});

test("invalid authorization windows are rejected", async () => {
  await withSystem(async (fixture) => {
    const { connection, couponSystem } = fixture;
    const setup = await setupRedemption(fixture);
    const now = await latestBlockTimestamp(connection);

    const windows = [
      { label: "empty window", issuedAt: now, deadline: now },
      { label: "over 300 seconds", issuedAt: now, deadline: now + 301n },
      {
        label: "past campaign expiry",
        issuedAt: setup.expiresAt - 299n,
        deadline: setup.expiresAt + 1n,
      },
    ];

    for (const window of windows) {
      await expectContractError(
        fixture,
        `window ${window.label}`,
        "InvalidAuthorizationWindow",
        redeemCoupon(
          setup,
          setup.merchant,
          setup.couponId,
          window.issuedAt,
          window.deadline,
          "0x",
        ),
      );
    }
    assert.equal((await getCoupon(setup)).redeemed, false);
  });
});

test("an authorization that starts in the future is not yet valid", async () => {
  await withSystem(async (fixture) => {
    const { connection, couponSystem } = fixture;
    const setup = await setupRedemption(fixture);

    const executionTime = (await latestBlockTimestamp(connection)) + 100n;
    const issuedAt = executionTime + 1n;
    const deadline = issuedAt + 300n;
    assert.ok(deadline < setup.expiresAt);

    const signature = await signAuthorization(
      fixture,
      setup.owner,
      redeemMessage(setup, issuedAt, deadline),
    );

    await setNextBlockTimestamp(connection, executionTime);
    await expectCustomError(
      redeemCoupon(
        setup,
        setup.merchant,
        setup.couponId,
        issuedAt,
        deadline,
        signature,
      ),
      couponSystem.interface,
      "AuthorizationNotYetValid",
      [issuedAt],
    );
    assert.equal((await getCoupon(setup)).redeemed, false);
  });
});

test("an authorization is expired exactly at its deadline", async () => {
  await withSystem(async (fixture) => {
    const { connection, couponSystem } = fixture;
    const setup = await setupRedemption(fixture);

    const deadline = (await latestBlockTimestamp(connection)) + 100n;
    const issuedAt = deadline - 300n;
    assert.ok(deadline < setup.expiresAt);

    const signature = await signAuthorization(
      fixture,
      setup.owner,
      redeemMessage(setup, issuedAt, deadline),
    );

    await setNextBlockTimestamp(connection, deadline);
    await expectCustomError(
      redeemCoupon(
        setup,
        setup.merchant,
        setup.couponId,
        issuedAt,
        deadline,
        signature,
      ),
      couponSystem.interface,
      "AuthorizationExpired",
      [deadline],
    );
    assert.equal((await getCoupon(setup)).redeemed, false);
  });
});

test("a 300-second window ending at campaign expiry is accepted", async () => {
  await withSystem(async (fixture) => {
    const { connection } = fixture;
    const setup = await setupRedemption(fixture);

    const issuedAt = setup.expiresAt - 300n;
    const deadline = setup.expiresAt;
    const signature = await signAuthorization(
      fixture,
      setup.owner,
      redeemMessage(setup, issuedAt, deadline),
    );

    await setNextBlockTimestamp(connection, issuedAt + 1n);
    const receipt = await confirm(
      await redeemCoupon(
        setup,
        setup.merchant,
        setup.couponId,
        issuedAt,
        deadline,
        signature,
      ),
    );
    assert.equal(await blockTimestamp(fixture, receipt), issuedAt + 1n);
    const coupon = await getCoupon(setup);
    assert.equal(coupon.redeemed, true);
    assert.equal(coupon.redeemedAt, issuedAt + 1n);
  });
});

test("redeemCoupon is not payable", async () => {
  await withSystem(async (fixture) => {
    const { connection } = fixture;
    const setup = await setupRedemption(fixture);

    const issuedAt = await latestBlockTimestamp(connection);
    const deadline = issuedAt + 300n;
    const signature = await signAuthorization(
      fixture,
      setup.owner,
      redeemMessage(setup, issuedAt, deadline),
    );

    await assert.rejects(
      redeemCoupon(
        setup,
        setup.merchant,
        setup.couponId,
        issuedAt,
        deadline,
        signature,
        { value: 1n },
      ),
    );
    assert.equal((await getCoupon(setup)).redeemed, false);
  });
});

test("a contract account is rejected before any redemption check", async () => {
  await withSystem(async (fixture) => {
    const { ethers, couponSystem } = fixture;
    const setup = await setupRedemption(fixture);
    const probe = await ethers.deployContract("CouponSystemProbe");
    await probe.waitForDeployment();
    const probeAddress = await probe.getAddress();

    await expectCustomError(
      probe
        .getFunction("redeemCoupon")(
          setup.contractAddress,
          0n,
          0n,
          0n,
          "0x",
        ),
      couponSystem.interface,
      "UnsupportedAccount",
      [probeAddress],
    );

    await expectCustomError(
      probe
        .getFunction("redeemCoupon")(
          setup.contractAddress,
          setup.couponId,
          0n,
          0n,
          "0x",
        ),
      couponSystem.interface,
      "UnsupportedAccount",
      [probeAddress],
    );

    // A nonexistent coupon id must also be masked by the EOA guard.
    await expectCustomError(
      probe
        .getFunction("redeemCoupon")(
          setup.contractAddress,
          999n,
          0n,
          0n,
          "0x",
        ),
      couponSystem.interface,
      "UnsupportedAccount",
      [probeAddress],
    );
    assert.equal((await getCoupon(setup)).redeemed, false);
  });
});

test("missing coupons are reported before the merchant and signature checks", async () => {
  await withSystem(async (fixture) => {
    const { couponSystem } = fixture;
    const setup = await setupRedemption(fixture);

    for (const missingId of [0n, 999n]) {
      await expectCustomError(
        redeemCoupon(setup, setup.merchant, missingId, 0n, 0n, "0x"),
        couponSystem.interface,
        "CouponNotFound",
        [missingId],
      );
    }

    // The outsider also supplies an empty signature: the coupon existence
    // lookup must win over both WrongMerchant and InvalidOwnerSignature.
    await expectCustomError(
      redeemCoupon(setup, setup.outsider, 999n, 0n, 0n, "0x"),
      couponSystem.interface,
      "CouponNotFound",
      [999n],
    );

    // Non-vacuity: the same outsider on the real coupon gets WrongMerchant.
    await expectCustomError(
      redeemCoupon(setup, setup.outsider, setup.couponId, 0n, 0n, "0x"),
      couponSystem.interface,
      "WrongMerchant",
      [setup.couponId, setup.outsider.address],
    );
  });
});

test("a redeemed coupon still blocks another claim in the same campaign", async () => {
  await withSystem(async (fixture) => {
    const { connection, couponSystem } = fixture;
    const setup = await setupRedemption(fixture);

    const issuedAt = await latestBlockTimestamp(connection);
    const deadline = issuedAt + 300n;
    await confirm(
      await redeemCoupon(
        setup,
        setup.merchant,
        setup.couponId,
        issuedAt,
        deadline,
        await signAuthorization(
          fixture,
          setup.owner,
          redeemMessage(setup, issuedAt, deadline),
        ),
      ),
    );
    const before = await getCampaign(setup);
    assert.equal(before.claimedCount, 1n);
    assert.equal(before.redeemedCount, 1n);

    await expectCustomError(
      couponSystem.connect(setup.owner).getFunction("claimCoupon")(
        setup.campaignId,
      ),
      couponSystem.interface,
      "AlreadyClaimed",
      [setup.campaignId, setup.owner.address],
    );

    assert.equal(
      await couponSystem.getFunction("hasClaimed")(
        setup.campaignId,
        setup.owner.address,
      ),
      true,
    );
    const after = await getCampaign(setup);
    assert.equal(after.claimedCount, before.claimedCount);
    assert.equal(after.claimedCount, 1n);
    assert.equal(after.redeemedCount, 1n);
    assert.equal((await getCoupon(setup)).redeemed, true);
  });
});

test("verifyCoupon turns Expired exactly at expiresAt, not one second early", async () => {
  await withSystem(async (fixture) => {
    const { connection } = fixture;
    const setup = await setupRedemption(fixture);

    await mineAtTimestamp(connection, setup.expiresAt - 1n);
    const lastSecond = await verifyCoupon(
      setup,
      setup.couponId,
      setup.merchant.address,
    );
    assert.equal(lastSecond.status, 1);
    assert.equal(lastSecond.expiresAt, setup.expiresAt);
    assert.equal(lastSecond.owner, setup.owner.address);

    await mineAtTimestamp(connection, setup.expiresAt);
    assert.deepEqual(
      await verifyCoupon(setup, setup.couponId, setup.merchant.address),
      { ...lastSecond, status: 3 },
    );
    assert.equal((await getCoupon(setup)).redeemed, false);
  });
});

test("a redeemed coupon outranks a disabled merchant", async () => {
  await withSystem(async (fixture) => {
    const { connection, couponSystem } = fixture;
    const setup = await setupRedemption(fixture);

    const issuedAt = await latestBlockTimestamp(connection);
    const deadline = issuedAt + 300n;
    await confirm(
      await redeemCoupon(
        setup,
        setup.merchant,
        setup.couponId,
        issuedAt,
        deadline,
        await signAuthorization(
          fixture,
          setup.owner,
          redeemMessage(setup, issuedAt, deadline),
        ),
      ),
    );
    await setMerchant(couponSystem, setup.merchant.address, false);
    // The coupon is already redeemed; the disabled merchant is the second fault.
    await expectCustomError(
      redeemCoupon(setup, setup.merchant, setup.couponId, issuedAt, deadline, "0x"),
      couponSystem.interface,
      "CouponAlreadyRedeemed",
      [setup.couponId],
    );
    assert.equal((await getCoupon(setup)).redeemed, true);
  });
});

test("a redeemed coupon outranks an expired campaign", async () => {
  await withSystem(async (fixture) => {
    const { connection, couponSystem } = fixture;
    const setup = await setupRedemption(fixture);

    const issuedAt = await latestBlockTimestamp(connection);
    const deadline = issuedAt + 300n;
    await confirm(
      await redeemCoupon(
        setup,
        setup.merchant,
        setup.couponId,
        issuedAt,
        deadline,
        await signAuthorization(
          fixture,
          setup.owner,
          redeemMessage(setup, issuedAt, deadline),
        ),
      ),
    );
    await mineAtTimestamp(connection, setup.expiresAt + 10n);
    // Both the redemption and the expiry hold; redemption is checked first.
    await expectCustomError(
      redeemCoupon(
        setup,
        setup.merchant,
        setup.couponId,
        setup.expiresAt - 300n,
        setup.expiresAt,
        "0x",
      ),
      couponSystem.interface,
      "CouponAlreadyRedeemed",
      [setup.couponId],
    );
    assert.equal((await getCampaign(setup)).redeemedCount, 1n);
  });
});

test("a redeemed coupon reports WrongMerchant before CouponAlreadyRedeemed", async () => {
  await withSystem(async (fixture) => {
    const { connection, couponSystem } = fixture;
    const setup = await setupRedemption(fixture);

    const issuedAt = await latestBlockTimestamp(connection);
    const deadline = issuedAt + 300n;
    await confirm(
      await redeemCoupon(
        setup,
        setup.merchant,
        setup.couponId,
        issuedAt,
        deadline,
        await signAuthorization(
          fixture,
          setup.owner,
          redeemMessage(setup, issuedAt, deadline),
        ),
      ),
    );
    assert.equal((await getCoupon(setup)).redeemed, true);
    await setMerchant(couponSystem, setup.otherMerchant.address, true);

    // The coupon is redeemed, yet the wrong caller is reported first.
    await expectCustomError(
      redeemCoupon(
        setup,
        setup.otherMerchant,
        setup.couponId,
        issuedAt,
        deadline,
        "0x",
      ),
      couponSystem.interface,
      "WrongMerchant",
      [setup.couponId, setup.otherMerchant.address],
    );

    // Non-vacuity: the owning merchant hits the redemption check on the same input.
    await expectCustomError(
      redeemCoupon(
        setup,
        setup.merchant,
        setup.couponId,
        issuedAt,
        deadline,
        "0x",
      ),
      couponSystem.interface,
      "CouponAlreadyRedeemed",
      [setup.couponId],
    );
  });
});

test("a disabled merchant outranks an expired campaign for claim and redemption", async () => {
  await withSystem(async (fixture) => {
    const { connection, couponSystem } = fixture;
    const setup = await setupRedemption(fixture, { expiresInSeconds: 120n });

    await setMerchant(couponSystem, setup.merchant.address, false);
    await mineAtTimestamp(connection, setup.expiresAt);

    await expectCustomError(
      couponSystem
        .connect(setup.outsider)
        .getFunction("claimCoupon")(setup.campaignId),
      couponSystem.interface,
      "MerchantNotAuthorized",
      [setup.merchant.address],
    );
    await expectCustomError(
      redeemCoupon(
        setup,
        setup.merchant,
        setup.couponId,
        setup.expiresAt - 300n,
        setup.expiresAt,
        "0x",
      ),
      couponSystem.interface,
      "MerchantNotAuthorized",
      [setup.merchant.address],
    );
    assert.equal((await getCoupon(setup)).redeemed, false);
  });
});

test("claim and redeem events support the documented log filters", async () => {
  await withSystem(async (fixture) => {
    const { connection, couponSystem, ethers } = fixture;
    const setup = await setupRedemption(fixture);
    const address = await couponSystem.getAddress();

    const expiresAt = (await latestBlockTimestamp(connection)) + 3600n;
    const createReceipt = await confirm(
      await couponSystem
        .connect(setup.merchant)
        .getFunction("createCampaign")("Filter campaign", 500n, 2n, expiresAt),
    );
    const createEvents = await eventsByName(
      couponSystem,
      createReceipt,
      "CampaignCreated",
    );
    assert.equal(createEvents.length, 1);
    const secondCampaignId = createEvents[0].args[0] as bigint;
    const claimReceipt = await confirm(
      await couponSystem
        .connect(setup.owner)
        .getFunction("claimCoupon")(secondCampaignId),
    );
    const claimEvents = await eventsByName(
      couponSystem,
      claimReceipt,
      "CouponClaimed",
    );
    assert.equal(claimEvents.length, 1);
    const secondCouponId = claimEvents[0].args[0] as bigint;

    // CouponClaimed indexes campaignId in topic 2, so it filters directly.
    const byCampaign = await couponSystem.queryFilter(
      couponSystem.filters["CouponClaimed"](null, secondCampaignId),
      0,
      "latest",
    );
    assert.equal(byCampaign.length, 1);
    const [claimHit] = byCampaign;
    assert.ok(claimHit && "args" in claimHit, "expected a decoded event log");
    assert.equal(claimHit.args[0], secondCouponId);
    assert.equal(claimHit.args[1], secondCampaignId);
    assert.equal(claimHit.args[2], setup.owner.address);

    // The same filter with the setup campaign finds the setup coupon only.
    const bySetupCampaign = await couponSystem.queryFilter(
      couponSystem.filters["CouponClaimed"](null, setup.campaignId),
      0,
      "latest",
    );
    assert.equal(bySetupCampaign.length, 1);
    const [setupHit] = bySetupCampaign;
    assert.ok(setupHit && "args" in setupHit, "expected a decoded event log");
    assert.equal(setupHit.args[0], setup.couponId);

    // A campaign nobody claimed from yields no hits: the topic is really used.
    assert.equal(
      (
        await couponSystem.queryFilter(
          couponSystem.filters["CouponClaimed"](null, 999n),
          0,
          "latest",
        )
      ).length,
      0,
    );

    const issuedAt = await latestBlockTimestamp(connection);
    const deadline = issuedAt + 300n;
    const redeemReceipt = await confirm(
      await redeemCoupon(
        setup,
        setup.merchant,
        setup.couponId,
        issuedAt,
        deadline,
        await signAuthorization(
          fixture,
          setup.owner,
          redeemMessage(setup, issuedAt, deadline),
        ),
      ),
    );
    assert.equal(
      (await eventsByName(couponSystem, redeemReceipt, "CouponRedeemed")).length,
      1,
    );

    const redeemFragment = couponSystem.interface.getEvent("CouponRedeemed");
    assert.ok(redeemFragment, "CouponRedeemed event fragment is missing");
    const campaignIdInput = redeemFragment.inputs.find(
      (input) => input.name === "campaignId",
    );
    assert.ok(campaignIdInput, "CouponRedeemed.campaignId is missing");
    assert.equal(campaignIdInput.indexed, false);

    // Merchant is topic 3, so merchant filtering works at the RPC level.
    const byMerchant = await connection.ethers.provider.getLogs({
      address,
      fromBlock: 0,
      toBlock: "latest",
      topics: [
        redeemFragment.topicHash,
        null,
        null,
        ethers.zeroPadValue(setup.merchant.address, 32),
      ],
    });
    assert.equal(byMerchant.length, 1);
    const decoded = couponSystem.interface.parseLog(byMerchant[0]);
    assert.ok(decoded, "merchant log must decode with the CouponRedeemed ABI");
    assert.equal(decoded.name, "CouponRedeemed");
    assert.equal(decoded.args[0], setup.couponId);
    assert.equal(decoded.args[3], setup.campaignId);

    // campaignId is not indexed: using it as an extra topic matches nothing.
    const campaignAsTopic = await connection.ethers.provider.getLogs({
      address,
      fromBlock: 0,
      toBlock: "latest",
      topics: [
        redeemFragment.topicHash,
        null,
        null,
        null,
        ethers.zeroPadValue(ethers.toBeHex(setup.campaignId), 32),
      ],
    });
    assert.equal(campaignAsTopic.length, 0);
  });
});

test("an authorization issued in the execution block is already valid", async () => {
  await withSystem(async (fixture) => {
    const { connection } = fixture;
    const setup = await setupRedemption(fixture);

    const issuedAt = (await latestBlockTimestamp(connection)) + 5n;
    const deadline = issuedAt + 300n;
    assert.ok(deadline < setup.expiresAt);
    const signature = await signAuthorization(
      fixture,
      setup.owner,
      redeemMessage(setup, issuedAt, deadline),
    );

    await setNextBlockTimestamp(connection, issuedAt);
    const receipt = await confirm(
      await redeemCoupon(
        setup,
        setup.merchant,
        setup.couponId,
        issuedAt,
        deadline,
        signature,
      ),
    );
    assert.equal(await blockTimestamp(fixture, receipt), issuedAt);
    const coupon = await getCoupon(setup);
    assert.equal(coupon.redeemed, true);
    assert.equal(coupon.redeemedAt, issuedAt);
  });
});

test("a deadline equal to expiry redeems one second before expiry", async () => {
  await withSystem(async (fixture) => {
    const { connection } = fixture;
    const setup = await setupRedemption(fixture);

    const issuedAt = setup.expiresAt - 300n;
    const deadline = setup.expiresAt;
    const signature = await signAuthorization(
      fixture,
      setup.owner,
      redeemMessage(setup, issuedAt, deadline),
    );

    await setNextBlockTimestamp(connection, setup.expiresAt - 1n);
    const receipt = await confirm(
      await redeemCoupon(
        setup,
        setup.merchant,
        setup.couponId,
        issuedAt,
        deadline,
        signature,
      ),
    );
    assert.equal(await blockTimestamp(fixture, receipt), setup.expiresAt - 1n);
    assert.equal((await getCoupon(setup)).redeemed, true);

    await mineAtTimestamp(connection, setup.expiresAt);
    assert.equal(
      (
        await verifyCoupon(
          setup,
          setup.couponId,
          setup.merchant.address,
        )
      ).status,
      2,
    );
    assert.equal((await getCoupon(setup)).redeemed, true);
  });
});
