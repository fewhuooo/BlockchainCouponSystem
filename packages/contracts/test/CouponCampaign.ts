import assert from "node:assert/strict";
import { test } from "node:test";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/types";
import type { Contract, ContractTransactionReceipt } from "ethers";
import {
  blockTimestamp,
  confirm,
  eventsByName,
  expectCustomError,
  latestBlockTimestamp,
  mineAtTimestamp,
  normalizeArg,
  setMerchant,
  setNextBlockTimestamp,
  withSystem,
  type TestConnection,
} from "./helpers.js";

const MAX_UINT256 = (1n << 256n) - 1n;

async function createCampaign(
  couponSystem: Contract,
  signer: HardhatEthersSigner,
  name: string,
  faceValue: bigint,
  totalSupply: bigint,
  expiresAt: bigint,
  overrides: Record<string, unknown> = {},
) {
  return couponSystem
    .connect(signer)
    .getFunction("createCampaign")(name, faceValue, totalSupply, expiresAt, overrides);
}

async function claimCoupon(
  couponSystem: Contract,
  signer: HardhatEthersSigner,
  campaignId: bigint,
  overrides: Record<string, unknown> = {},
) {
  return couponSystem
    .connect(signer)
    .getFunction("claimCoupon")(campaignId, overrides);
}

async function createdCampaignId(
  couponSystem: Contract,
  receipt: ContractTransactionReceipt,
): Promise<bigint> {
  const events = await eventsByName(couponSystem, receipt, "CampaignCreated");
  assert.equal(events.length, 1, "CampaignCreated must be emitted exactly once");
  return events[0].args[0] as bigint;
}

async function claimedCouponId(
  couponSystem: Contract,
  receipt: ContractTransactionReceipt,
): Promise<bigint> {
  const events = await eventsByName(couponSystem, receipt, "CouponClaimed");
  assert.equal(events.length, 1, "CouponClaimed must be emitted exactly once");
  return events[0].args[0] as bigint;
}

/** Creates a campaign and returns its ID as read from the event. */
async function newCampaign(
  couponSystem: Contract,
  signer: HardhatEthersSigner,
  connection: TestConnection,
  overrides: {
    name?: string;
    faceValue?: bigint;
    totalSupply?: bigint;
    expiresAt?: bigint;
  } = {},
): Promise<bigint> {
  const expiresAt =
    overrides.expiresAt ?? (await latestBlockTimestamp(connection)) + 3600n;
  const receipt = await confirm(
    await createCampaign(
      couponSystem,
      signer,
      overrides.name ?? "Campaign",
      overrides.faceValue ?? 1000n,
      overrides.totalSupply ?? 10n,
      expiresAt,
    ),
  );
  return createdCampaignId(couponSystem, receipt);
}

async function campaignIds(
  couponSystem: Contract,
  cursor: bigint,
  size: bigint,
  overrides: Record<string, unknown> = {},
): Promise<{ ids: bigint[]; nextCursor: bigint; total: bigint }> {
  const page = await couponSystem.getFunction("getCampaignIds")(
    cursor,
    size,
    overrides,
  );
  return {
    ids: Array.from(page.ids) as bigint[],
    nextCursor: page.nextCursor as bigint,
    total: page.total as bigint,
  };
}

async function merchantCampaignIds(
  couponSystem: Contract,
  merchant: string,
  cursor: bigint,
  size: bigint,
): Promise<{ ids: bigint[]; nextCursor: bigint; total: bigint }> {
  const page = await couponSystem.getFunction("getMerchantCampaignIds")(
    merchant,
    cursor,
    size,
  );
  return {
    ids: Array.from(page.ids) as bigint[],
    nextCursor: page.nextCursor as bigint,
    total: page.total as bigint,
  };
}

async function userCouponIds(
  couponSystem: Contract,
  owner: string,
  cursor: bigint,
  size: bigint,
): Promise<{ ids: bigint[]; nextCursor: bigint; total: bigint }> {
  const page = await couponSystem.getFunction("getUserCouponIds")(
    owner,
    cursor,
    size,
  );
  return {
    ids: Array.from(page.ids) as bigint[],
    nextCursor: page.nextCursor as bigint,
    total: page.total as bigint,
  };
}

test("createCampaign rejects an empty name", async () => {
  await withSystem(async ({ connection, couponSystem, signers }) => {
    const [, merchant] = signers;
    await setMerchant(couponSystem, merchant.address, true);

    await expectCustomError(
      createCampaign(
        couponSystem,
        merchant,
        "",
        1000n,
        10n,
        (await latestBlockTimestamp(connection)) + 3600n,
      ),
      couponSystem.interface,
      "InvalidName",
    );
    assert.equal(await couponSystem.getFunction("getCampaignCount")(), 0n);
  });
});

test("createCampaign accepts a one-byte name and stores every field", async () => {
  await withSystem(async (fixture) => {
    const { connection, couponSystem, signers } = fixture;
    const [, merchant] = signers;
    await setMerchant(couponSystem, merchant.address, true);
    const expiresAt = (await latestBlockTimestamp(connection)) + 3600n;

    const receipt = await confirm(
      await createCampaign(couponSystem, merchant, "A", 12345n, 10n, expiresAt),
    );
    const createdAt = await blockTimestamp(fixture, receipt);
    const campaign = await couponSystem.getFunction("getCampaign")(1n);

    assert.equal(campaign.id, 1n);
    assert.equal(campaign.merchant, merchant.address);
    assert.equal(campaign.name, "A");
    assert.equal(campaign.faceValue, 12345n);
    assert.equal(campaign.totalSupply, 10n);
    assert.equal(campaign.claimedCount, 0n);
    assert.equal(campaign.redeemedCount, 0n);
    assert.equal(campaign.expiresAt, expiresAt);
    assert.equal(campaign.createdAt, createdAt);
    assert.equal(await couponSystem.getFunction("getCampaignCount")(), 1n);
  });
});

test("createCampaign accepts a 120-byte name", async () => {
  await withSystem(async ({ connection, couponSystem, signers }) => {
    const [, merchant] = signers;
    await setMerchant(couponSystem, merchant.address, true);
    const name = "a".repeat(120);
    assert.equal(Buffer.byteLength(name, "utf8"), 120);

    const campaignId = await newCampaign(couponSystem, merchant, connection, {
      name,
    });
    const campaign = await couponSystem.getFunction("getCampaign")(campaignId);
    assert.equal(campaign.name, name);
  });
});

test("createCampaign rejects a 121-byte name", async () => {
  await withSystem(async ({ connection, couponSystem, signers }) => {
    const [, merchant] = signers;
    await setMerchant(couponSystem, merchant.address, true);
    const name = "a".repeat(121);
    assert.equal(Buffer.byteLength(name, "utf8"), 121);

    await expectCustomError(
      createCampaign(
        couponSystem,
        merchant,
        name,
        1000n,
        10n,
        (await latestBlockTimestamp(connection)) + 3600n,
      ),
      couponSystem.interface,
      "InvalidName",
    );
    assert.equal(await couponSystem.getFunction("getCampaignCount")(), 0n);
  });
});

test("createCampaign counts Chinese names by UTF-8 bytes", async () => {
  await withSystem(async ({ connection, couponSystem, signers }) => {
    const [, merchant] = signers;
    await setMerchant(couponSystem, merchant.address, true);
    const expiresAt = (await latestBlockTimestamp(connection)) + 3600n;

    const fortyChars = "中".repeat(40);
    assert.equal(Buffer.byteLength(fortyChars, "utf8"), 120);
    const campaignId = await newCampaign(couponSystem, merchant, connection, {
      name: fortyChars,
      expiresAt,
    });
    const campaign = await couponSystem.getFunction("getCampaign")(campaignId);
    assert.equal(campaign.name, fortyChars);

    const fortyOneChars = "中".repeat(41);
    assert.equal(Buffer.byteLength(fortyOneChars, "utf8"), 123);
    await expectCustomError(
      createCampaign(
        couponSystem,
        merchant,
        fortyOneChars,
        1000n,
        10n,
        expiresAt,
      ),
      couponSystem.interface,
      "InvalidName",
    );
    assert.equal(await couponSystem.getFunction("getCampaignCount")(), 1n);
  });
});

test("createCampaign does not trim surrounding spaces", async () => {
  await withSystem(async ({ connection, couponSystem, signers }) => {
    const [, merchant] = signers;
    await setMerchant(couponSystem, merchant.address, true);
    const expiresAt = (await latestBlockTimestamp(connection)) + 3600n;

    const paddedName = "  spaced name  ";
    const campaignId = await newCampaign(couponSystem, merchant, connection, {
      name: paddedName,
      expiresAt,
    });
    const campaign = await couponSystem.getFunction("getCampaign")(campaignId);
    assert.equal(campaign.name, paddedName);

    // 122 raw bytes although the trimmed value is only 118 bytes.
    const tooLong = `  ${"b".repeat(118)}  `;
    assert.equal(Buffer.byteLength(tooLong, "utf8"), 122);
    assert.equal(tooLong.trim().length, 118);
    await expectCustomError(
      createCampaign(couponSystem, merchant, tooLong, 1000n, 10n, expiresAt),
      couponSystem.interface,
      "InvalidName",
    );
    assert.equal(await couponSystem.getFunction("getCampaignCount")(), 1n);
  });
});

test("createCampaign rejects a zero face value before a zero supply", async () => {
  await withSystem(async ({ connection, couponSystem, signers }) => {
    const [, merchant] = signers;
    await setMerchant(couponSystem, merchant.address, true);
    const expiresAt = (await latestBlockTimestamp(connection)) + 3600n;

    await expectCustomError(
      createCampaign(couponSystem, merchant, "Zero", 0n, 0n, expiresAt),
      couponSystem.interface,
      "InvalidFaceValue",
    );
    await expectCustomError(
      createCampaign(couponSystem, merchant, "Zero", 0n, 10n, expiresAt),
      couponSystem.interface,
      "InvalidFaceValue",
    );
    await expectCustomError(
      createCampaign(couponSystem, merchant, "Zero", 1000n, 0n, expiresAt),
      couponSystem.interface,
      "InvalidTotalSupply",
    );
    assert.equal(await couponSystem.getFunction("getCampaignCount")(), 0n);
  });
});

test("createCampaign requires an expiry after the current block timestamp", async () => {
  await withSystem(async (fixture) => {
    const { connection, couponSystem, signers } = fixture;
    const [, merchant] = signers;
    await setMerchant(couponSystem, merchant.address, true);

    const latest = await latestBlockTimestamp(connection);
    const equalToNow = latest + 100n;
    await setNextBlockTimestamp(connection, equalToNow);
    await expectCustomError(
      createCampaign(couponSystem, merchant, "Equal", 1000n, 10n, equalToNow),
      couponSystem.interface,
      "InvalidExpiry",
      [equalToNow],
    );
    assert.equal(await couponSystem.getFunction("getCampaignCount")(), 0n);

    const earlier = latest + 200n;
    await setNextBlockTimestamp(connection, earlier);
    await expectCustomError(
      createCampaign(
        couponSystem,
        merchant,
        "Earlier",
        1000n,
        10n,
        earlier - 10n,
      ),
      couponSystem.interface,
      "InvalidExpiry",
      [earlier - 10n],
    );
    assert.equal(await couponSystem.getFunction("getCampaignCount")(), 0n);

    await setNextBlockTimestamp(connection, earlier);
    const receipt = await confirm(
      await createCampaign(
        couponSystem,
        merchant,
        "NextSecond",
        1000n,
        10n,
        earlier + 1n,
      ),
    );
    const createdAt = await blockTimestamp(fixture, receipt);
    assert.equal(createdAt, earlier);
    const campaign = await couponSystem.getFunction("getCampaign")(1n);
    assert.equal(campaign.createdAt, earlier);
    assert.equal(campaign.expiresAt, earlier + 1n);
  });
});

test("createCampaign requires a currently authorized merchant", async () => {
  await withSystem(async ({ connection, couponSystem, signers }) => {
    const [, , other] = signers;
    const expiresAt = (await latestBlockTimestamp(connection)) + 3600n;

    await expectCustomError(
      createCampaign(couponSystem, other, "First", 1000n, 10n, expiresAt),
      couponSystem.interface,
      "MerchantNotAuthorized",
      [other.address],
    );
    assert.equal(await couponSystem.getFunction("getCampaignCount")(), 0n);

    await setMerchant(couponSystem, other.address, true);
    const first = await newCampaign(couponSystem, other, connection, {
      expiresAt,
    });
    assert.equal(first, 1n);

    await setMerchant(couponSystem, other.address, false);
    await expectCustomError(
      createCampaign(couponSystem, other, "Disabled", 1000n, 10n, expiresAt),
      couponSystem.interface,
      "MerchantNotAuthorized",
      [other.address],
    );
    assert.equal(await couponSystem.getFunction("getCampaignCount")(), 1n);

    await setMerchant(couponSystem, other.address, true);
    const second = await newCampaign(couponSystem, other, connection, {
      expiresAt,
    });
    assert.equal(second, 2n);
    assert.equal(
      (await couponSystem.getFunction("getCampaign")(second)).merchant,
      other.address,
    );
  });
});

test("createCampaign stores maximum uint256 values verbatim", async () => {
  await withSystem(async ({ connection, couponSystem, signers }) => {
    const [, merchant, alice] = signers;
    await setMerchant(couponSystem, merchant.address, true);

    const campaignId = await newCampaign(couponSystem, merchant, connection, {
      faceValue: MAX_UINT256,
      totalSupply: MAX_UINT256,
    });
    const campaign = await couponSystem.getFunction("getCampaign")(campaignId);
    assert.equal(campaign.faceValue, MAX_UINT256);
    assert.equal(campaign.totalSupply, MAX_UINT256);
    assert.notEqual(campaign.expiresAt, undefined);

    await confirm(await claimCoupon(couponSystem, alice, campaignId));
    const claimed = await couponSystem.getFunction("getCampaign")(campaignId);
    assert.equal(claimed.claimedCount, 1n);
    assert.equal(claimed.totalSupply, MAX_UINT256);
  });
});

test("campaign identifiers increase globally and never restart per merchant", async () => {
  await withSystem(async ({ connection, couponSystem, signers }) => {
    const [, merchant, otherMerchant] = signers;
    await setMerchant(couponSystem, merchant.address, true);
    await setMerchant(couponSystem, otherMerchant.address, true);

    const first = await newCampaign(couponSystem, merchant, connection);
    const second = await newCampaign(couponSystem, otherMerchant, connection);
    const third = await newCampaign(couponSystem, merchant, connection);
    assert.deepEqual([first, second, third], [1n, 2n, 3n]);
    assert.equal(await couponSystem.getFunction("getCampaignCount")(), 3n);

    const all = await campaignIds(couponSystem, 0n, 10n);
    assert.deepEqual(all.ids, [1n, 2n, 3n]);
    assert.equal(all.total, 3n);

    const firstMerchant = await merchantCampaignIds(
      couponSystem,
      merchant.address,
      0n,
      10n,
    );
    const secondMerchant = await merchantCampaignIds(
      couponSystem,
      otherMerchant.address,
      0n,
      10n,
    );
    assert.deepEqual(firstMerchant.ids, [1n, 3n]);
    assert.deepEqual(secondMerchant.ids, [2n]);

    assert.equal(
      (await couponSystem.getFunction("getCampaign")(first)).merchant,
      merchant.address,
    );
    assert.equal(
      (await couponSystem.getFunction("getCampaign")(second)).merchant,
      otherMerchant.address,
    );
  });
});

test("getCampaign reverts for a missing or zero campaign", async () => {
  await withSystem(async ({ couponSystem, signers }) => {
    const [, merchant] = signers;
    await setMerchant(couponSystem, merchant.address, true);

    await expectCustomError(
      couponSystem.getFunction("getCampaign")(0n),
      couponSystem.interface,
      "CampaignNotFound",
      [0n],
    );
    await expectCustomError(
      couponSystem.getFunction("getCampaign")(999n),
      couponSystem.interface,
      "CampaignNotFound",
      [999n],
    );
  });
});

test("CampaignCreated exposes the documented indexed fields", async () => {
  await withSystem(async (fixture) => {
    const { ethers, connection, couponSystem, signers } = fixture;
    const [, merchant] = signers;
    await setMerchant(couponSystem, merchant.address, true);
    const expiresAt = (await latestBlockTimestamp(connection)) + 3600n;

    const receipt = await confirm(
      await createCampaign(
        couponSystem,
        merchant,
        "Spring Sale",
        2500n,
        25n,
        expiresAt,
      ),
    );
    const createdAt = await blockTimestamp(fixture, receipt);

    const fragment = couponSystem.interface.getEvent("CampaignCreated");
    assert.ok(fragment, "CampaignCreated event fragment is missing");
    assert.deepEqual(
      fragment.inputs.map((input) => [input.name, input.indexed]),
      [
        ["campaignId", true],
        ["merchant", true],
        ["name", false],
        ["faceValue", false],
        ["totalSupply", false],
        ["expiresAt", false],
        ["createdAt", false],
      ],
    );

    const events = await eventsByName(
      couponSystem,
      receipt,
      "CampaignCreated",
    );
    assert.equal(events.length, 1);
    assert.deepEqual(
      events[0].args.map(normalizeArg),
      [1n, merchant.address, "Spring Sale", 2500n, 25n, expiresAt, createdAt].map(
        normalizeArg,
      ),
    );

    const log = receipt.logs.find(
      (entry) => entry.topics[0] === fragment.topicHash,
    );
    assert.ok(log, "CampaignCreated log is missing");
    assert.equal(log.address, await couponSystem.getAddress());
    assert.equal(log.topics.length, 3);
    assert.equal(log.topics[1], ethers.zeroPadValue(ethers.toBeHex(1n), 32));
    assert.equal(
      log.topics[2],
      ethers.zeroPadValue(merchant.address, 32),
    );
  });
});

test("claimCoupon records ownership, claim time and counters", async () => {
  await withSystem(async (fixture) => {
    const { ethers, connection, couponSystem, signers } = fixture;
    const [, merchant, alice, bob] = signers;
    await setMerchant(couponSystem, merchant.address, true);
    const campaignId = await newCampaign(couponSystem, merchant, connection, {
      totalSupply: 5n,
    });

    const receipt = await confirm(
      await claimCoupon(couponSystem, alice, campaignId),
    );
    const claimedAt = await blockTimestamp(fixture, receipt);
    const couponId = await claimedCouponId(couponSystem, receipt);
    assert.equal(couponId, 1n);

    const coupon = await couponSystem.getFunction("getCoupon")(couponId);
    assert.equal(coupon.id, 1n);
    assert.equal(coupon.campaignId, campaignId);
    assert.equal(coupon.owner, alice.address);
    assert.equal(coupon.claimedAt, claimedAt);
    assert.equal(coupon.redeemed, false);
    assert.equal(coupon.redeemedAt, 0n);
    assert.equal(coupon.redeemedBy, ethers.ZeroAddress);

    const campaign = await couponSystem.getFunction("getCampaign")(campaignId);
    assert.equal(campaign.claimedCount, 1n);
    assert.equal(campaign.redeemedCount, 0n);
    assert.equal(campaign.totalSupply, 5n);

    assert.equal(
      await couponSystem.getFunction("hasClaimed")(campaignId, alice.address),
      true,
    );
    assert.equal(
      await couponSystem.getFunction("hasClaimed")(campaignId, bob.address),
      false,
    );

    const page = await userCouponIds(couponSystem, alice.address, 0n, 10n);
    assert.deepEqual(page.ids, [1n]);
    assert.equal(page.nextCursor, 1n);
    assert.equal(page.total, 1n);
  });
});

test("CouponClaimed exposes the documented indexed fields", async () => {
  await withSystem(async (fixture) => {
    const { ethers, connection, couponSystem, signers } = fixture;
    const [, merchant, alice] = signers;
    await setMerchant(couponSystem, merchant.address, true);
    const campaignId = await newCampaign(couponSystem, merchant, connection);

    const receipt = await confirm(
      await claimCoupon(couponSystem, alice, campaignId),
    );
    const claimedAt = await blockTimestamp(fixture, receipt);
    const couponId = await claimedCouponId(couponSystem, receipt);

    const fragment = couponSystem.interface.getEvent("CouponClaimed");
    assert.ok(fragment, "CouponClaimed event fragment is missing");
    assert.deepEqual(
      fragment.inputs.map((input) => [input.name, input.indexed]),
      [
        ["couponId", true],
        ["campaignId", true],
        ["owner", true],
        ["claimedAt", false],
      ],
    );

    const events = await eventsByName(couponSystem, receipt, "CouponClaimed");
    assert.equal(events.length, 1);
    assert.deepEqual(
      events[0].args.map(normalizeArg),
      [couponId, campaignId, alice.address, claimedAt].map(normalizeArg),
    );

    const log = receipt.logs.find(
      (entry) => entry.topics[0] === fragment.topicHash,
    );
    assert.ok(log, "CouponClaimed log is missing");
    assert.equal(log.topics.length, 4);
    assert.equal(log.topics[1], ethers.zeroPadValue(ethers.toBeHex(couponId), 32));
    assert.equal(
      log.topics[2],
      ethers.zeroPadValue(ethers.toBeHex(campaignId), 32),
    );
    assert.equal(log.topics[3], ethers.zeroPadValue(alice.address, 32));
  });
});

test("claimCoupon rejects a second claim from the same wallet", async () => {
  await withSystem(async ({ connection, couponSystem, signers }) => {
    const [, merchant, alice, bob] = signers;
    await setMerchant(couponSystem, merchant.address, true);
    const campaignId = await newCampaign(couponSystem, merchant, connection, {
      totalSupply: 5n,
    });

    await confirm(await claimCoupon(couponSystem, alice, campaignId));
    await expectCustomError(
      claimCoupon(couponSystem, alice, campaignId),
      couponSystem.interface,
      "AlreadyClaimed",
      [campaignId, alice.address],
    );
    const campaign = await couponSystem.getFunction("getCampaign")(campaignId);
    assert.equal(campaign.claimedCount, 1n);

    const bobReceipt = await confirm(
      await claimCoupon(couponSystem, bob, campaignId),
    );
    assert.equal(await claimedCouponId(couponSystem, bobReceipt), 2n);
  });
});

test("claimCoupon allows the same wallet to claim different campaigns", async () => {
  await withSystem(async ({ connection, couponSystem, signers }) => {
    const [, merchant, alice] = signers;
    await setMerchant(couponSystem, merchant.address, true);
    const first = await newCampaign(couponSystem, merchant, connection);
    const second = await newCampaign(couponSystem, merchant, connection);

    const firstReceipt = await confirm(
      await claimCoupon(couponSystem, alice, first),
    );
    const secondReceipt = await confirm(
      await claimCoupon(couponSystem, alice, second),
    );
    assert.equal(await claimedCouponId(couponSystem, firstReceipt), 1n);
    assert.equal(await claimedCouponId(couponSystem, secondReceipt), 2n);

    assert.equal(
      await couponSystem.getFunction("hasClaimed")(first, alice.address),
      true,
    );
    assert.equal(
      await couponSystem.getFunction("hasClaimed")(second, alice.address),
      true,
    );
    const page = await userCouponIds(couponSystem, alice.address, 0n, 10n);
    assert.deepEqual(page.ids, [1n, 2n]);
  });
});

test("claimCoupon follows the current merchant authorization state", async () => {
  await withSystem(async ({ connection, couponSystem, signers }) => {
    const [, merchant, alice, bob] = signers;
    await setMerchant(couponSystem, merchant.address, true);
    const campaignId = await newCampaign(couponSystem, merchant, connection, {
      totalSupply: 5n,
    });
    await confirm(await claimCoupon(couponSystem, alice, campaignId));

    await setMerchant(couponSystem, merchant.address, false);
    await expectCustomError(
      claimCoupon(couponSystem, bob, campaignId),
      couponSystem.interface,
      "MerchantNotAuthorized",
      [merchant.address],
    );

    await setMerchant(couponSystem, merchant.address, true);
    await confirm(await claimCoupon(couponSystem, bob, campaignId));

    const campaign = await couponSystem.getFunction("getCampaign")(campaignId);
    assert.equal(campaign.claimedCount, 2n);
    assert.equal(
      await couponSystem.getFunction("hasClaimed")(campaignId, alice.address),
      true,
    );
    const aliceCoupons = await userCouponIds(
      couponSystem,
      alice.address,
      0n,
      10n,
    );
    assert.deepEqual(aliceCoupons.ids, [1n]);
  });
});

test("claimCoupon stops exactly at the campaign expiry", async () => {
  await withSystem(async (fixture) => {
    const { connection, couponSystem, signers } = fixture;
    const [, merchant, alice, bob] = signers;
    await setMerchant(couponSystem, merchant.address, true);
    const expiresAt = (await latestBlockTimestamp(connection)) + 3600n;
    const campaignId = await newCampaign(couponSystem, merchant, connection, {
      expiresAt,
    });

    await setNextBlockTimestamp(connection, expiresAt - 1n);
    const receipt = await confirm(
      await claimCoupon(couponSystem, alice, campaignId),
    );
    const couponId = await claimedCouponId(couponSystem, receipt);
    const coupon = await couponSystem.getFunction("getCoupon")(couponId);
    assert.equal(coupon.claimedAt, expiresAt - 1n);

    await setNextBlockTimestamp(connection, expiresAt);
    await expectCustomError(
      claimCoupon(couponSystem, bob, campaignId),
      couponSystem.interface,
      "CampaignExpired",
      [campaignId],
    );

    await mineAtTimestamp(connection, expiresAt + 10n);

    const campaign = await couponSystem.getFunction("getCampaign")(campaignId);
    assert.equal(campaign.claimedCount, 1n);
    assert.equal(campaign.expiresAt, expiresAt);
    assert.equal(await couponSystem.getFunction("getCampaignCount")(), 1n);

    const stored = await couponSystem.getFunction("getCoupon")(couponId);
    assert.equal(stored.owner, alice.address);
    assert.equal(
      await couponSystem.getFunction("hasClaimed")(campaignId, alice.address),
      true,
    );
    assert.equal(
      await couponSystem.getFunction("hasClaimed")(campaignId, bob.address),
      false,
    );

    const all = await campaignIds(couponSystem, 0n, 10n);
    assert.deepEqual(all.ids, [campaignId]);
    const merchantList = await merchantCampaignIds(
      couponSystem,
      merchant.address,
      0n,
      10n,
    );
    assert.deepEqual(merchantList.ids, [campaignId]);
    const userList = await userCouponIds(couponSystem, alice.address, 0n, 10n);
    assert.deepEqual(userList.ids, [couponId]);
  });
});

test("claimCoupon enforces the campaign supply limit", async () => {
  await withSystem(async ({ connection, couponSystem, signers }) => {
    const [, merchant, alice, bob] = signers;
    await setMerchant(couponSystem, merchant.address, true);
    const campaignId = await newCampaign(couponSystem, merchant, connection, {
      totalSupply: 1n,
    });

    await confirm(await claimCoupon(couponSystem, alice, campaignId));
    await expectCustomError(
      claimCoupon(couponSystem, bob, campaignId),
      couponSystem.interface,
      "SupplyExhausted",
      [campaignId],
    );
    // The duplicate-claim check runs before the supply check.
    await expectCustomError(
      claimCoupon(couponSystem, alice, campaignId),
      couponSystem.interface,
      "AlreadyClaimed",
      [campaignId, alice.address],
    );

    const campaign = await couponSystem.getFunction("getCampaign")(campaignId);
    assert.equal(campaign.claimedCount, 1n);
    assert.ok(campaign.claimedCount <= campaign.totalSupply);
    const bobCoupons = await userCouponIds(couponSystem, bob.address, 0n, 10n);
    assert.equal(bobCoupons.total, 0n);
  });
});

test("merchant and admin claims follow the same address rules", async () => {
  await withSystem(async (fixture) => {
    const { connection, couponSystem, signers } = fixture;
    const [admin, merchant, alice] = signers;
    assert.equal(admin.address, await couponSystem.getFunction("admin")());
    assert.equal(
      await couponSystem.getFunction("isMerchant")(admin.address),
      false,
    );
    await setMerchant(couponSystem, merchant.address, true);
    const campaignId = await newCampaign(couponSystem, merchant, connection, {
      totalSupply: 3n,
    });

    // A merchant may claim its own campaign like any other wallet.
    const merchantReceipt = await confirm(
      await claimCoupon(couponSystem, merchant, campaignId),
    );
    assert.equal(
      await claimedCouponId(couponSystem, merchantReceipt),
      1n,
    );
    const merchantClaimedAt = await blockTimestamp(fixture, merchantReceipt);
    const merchantCoupon = await couponSystem.getFunction("getCoupon")(1n);
    assert.equal(merchantCoupon.campaignId, campaignId);
    assert.equal(merchantCoupon.owner, merchant.address);
    assert.equal(merchantCoupon.claimedAt, merchantClaimedAt);
    assert.equal(merchantCoupon.redeemed, false);
    assert.deepEqual(
      (
        await eventsByName(
          couponSystem,
          merchantReceipt,
          "CouponClaimed",
        )
      )[0].args.map(normalizeArg),
      [1n, campaignId, merchant.address, merchantClaimedAt].map(normalizeArg),
    );

    // The admin, not authorized as a merchant, claims under the same rules.
    const adminReceipt = await confirm(
      await claimCoupon(couponSystem, admin, campaignId),
    );
    assert.equal(await claimedCouponId(couponSystem, adminReceipt), 2n);
    const adminClaimedAt = await blockTimestamp(fixture, adminReceipt);
    const adminCoupon = await couponSystem.getFunction("getCoupon")(2n);
    assert.equal(adminCoupon.owner, admin.address);
    assert.equal(adminCoupon.claimedAt, adminClaimedAt);
    assert.deepEqual(
      (await eventsByName(couponSystem, adminReceipt, "CouponClaimed"))[0].args.map(
        normalizeArg,
      ),
      [2n, campaignId, admin.address, adminClaimedAt].map(normalizeArg),
    );

    let campaign = await couponSystem.getFunction("getCampaign")(campaignId);
    assert.equal(campaign.claimedCount, 2n);

    // Both are still limited to one coupon per address and campaign.
    await expectCustomError(
      claimCoupon(couponSystem, merchant, campaignId),
      couponSystem.interface,
      "AlreadyClaimed",
      [campaignId, merchant.address],
    );
    await expectCustomError(
      claimCoupon(couponSystem, admin, campaignId),
      couponSystem.interface,
      "AlreadyClaimed",
      [campaignId, admin.address],
    );
    campaign = await couponSystem.getFunction("getCampaign")(campaignId);
    assert.equal(campaign.claimedCount, 2n);
    assert.equal(
      (await merchantCampaignIds(couponSystem, merchant.address, 0n, 10n))
        .total,
      1n,
    );
    assert.deepEqual(
      (await userCouponIds(couponSystem, merchant.address, 0n, 10n)).ids,
      [1n],
    );
    assert.deepEqual(
      (await userCouponIds(couponSystem, admin.address, 0n, 10n)).ids,
      [2n],
    );
    assert.equal(
      await couponSystem.getFunction("hasClaimed")(campaignId, merchant.address),
      true,
    );
    assert.equal(
      await couponSystem.getFunction("hasClaimed")(campaignId, admin.address),
      true,
    );
    assert.equal(
      await couponSystem.getFunction("hasClaimed")(campaignId, alice.address),
      false,
    );
  });
});

test("merchant and admin claims cannot bypass supply, expiry or authorization", async () => {
  await withSystem(async (fixture) => {
    const { connection, couponSystem, signers } = fixture;
    const [admin, merchant, alice] = signers;
    await setMerchant(couponSystem, merchant.address, true);

    // Supply: one coupon taken by a regular wallet leaves nothing for either.
    const supplyCampaign = await newCampaign(
      couponSystem,
      merchant,
      connection,
      { totalSupply: 1n },
    );
    await confirm(await claimCoupon(couponSystem, alice, supplyCampaign));
    await expectCustomError(
      claimCoupon(couponSystem, merchant, supplyCampaign),
      couponSystem.interface,
      "SupplyExhausted",
      [supplyCampaign],
    );
    await expectCustomError(
      claimCoupon(couponSystem, admin, supplyCampaign),
      couponSystem.interface,
      "SupplyExhausted",
      [supplyCampaign],
    );
    let campaign = await couponSystem.getFunction("getCampaign")(supplyCampaign);
    assert.equal(campaign.claimedCount, 1n);
    assert.equal(
      await couponSystem.getFunction("hasClaimed")(
        supplyCampaign,
        merchant.address,
      ),
      false,
    );
    assert.equal(
      await couponSystem.getFunction("hasClaimed")(
        supplyCampaign,
        admin.address,
      ),
      false,
    );

    // A disabled merchant blocks its own campaign for itself and the admin.
    const disabledCampaign = await newCampaign(
      couponSystem,
      merchant,
      connection,
      { totalSupply: 2n },
    );
    await setMerchant(couponSystem, merchant.address, false);
    await expectCustomError(
      claimCoupon(couponSystem, merchant, disabledCampaign),
      couponSystem.interface,
      "MerchantNotAuthorized",
      [merchant.address],
    );
    await expectCustomError(
      claimCoupon(couponSystem, admin, disabledCampaign),
      couponSystem.interface,
      "MerchantNotAuthorized",
      [merchant.address],
    );
    campaign = await couponSystem.getFunction("getCampaign")(disabledCampaign);
    assert.equal(campaign.claimedCount, 0n);
    await setMerchant(couponSystem, merchant.address, true);

    // Expiry: exactly at expiresAt both merchants and admins are rejected.
    const expiresAt = (await latestBlockTimestamp(connection)) + 300n;
    const expiringCampaign = await newCampaign(
      couponSystem,
      merchant,
      connection,
      { expiresAt, totalSupply: 2n },
    );
    await mineAtTimestamp(connection, expiresAt);
    await expectCustomError(
      claimCoupon(couponSystem, merchant, expiringCampaign),
      couponSystem.interface,
      "CampaignExpired",
      [expiringCampaign],
    );
    await expectCustomError(
      claimCoupon(couponSystem, admin, expiringCampaign),
      couponSystem.interface,
      "CampaignExpired",
      [expiringCampaign],
    );
    campaign = await couponSystem.getFunction("getCampaign")(expiringCampaign);
    assert.equal(campaign.claimedCount, 0n);
    assert.equal(
      await couponSystem.getFunction("hasClaimed")(
        expiringCampaign,
        merchant.address,
      ),
      false,
    );
    assert.equal(
      await couponSystem.getFunction("hasClaimed")(
        expiringCampaign,
        admin.address,
      ),
      false,
    );
  });
});

test("getCoupon reverts for a missing or zero coupon", async () => {
  await withSystem(async ({ couponSystem }) => {
    await expectCustomError(
      couponSystem.getFunction("getCoupon")(0n),
      couponSystem.interface,
      "CouponNotFound",
      [0n],
    );
    await expectCustomError(
      couponSystem.getFunction("getCoupon")(999n),
      couponSystem.interface,
      "CouponNotFound",
      [999n],
    );
  });
});

test("claimCoupon reverts for a missing or zero campaign", async () => {
  await withSystem(async ({ couponSystem, signers }) => {
    const [, , alice] = signers;
    await expectCustomError(
      claimCoupon(couponSystem, alice, 0n),
      couponSystem.interface,
      "CampaignNotFound",
      [0n],
    );
    await expectCustomError(
      claimCoupon(couponSystem, alice, 999n),
      couponSystem.interface,
      "CampaignNotFound",
      [999n],
    );
  });
});

test("hasClaimed checks the campaign before the account address", async () => {
  await withSystem(async ({ ethers, connection, couponSystem, signers }) => {
    const [, merchant, alice, bob] = signers;

    // Missing campaign wins even though the account is also the zero address.
    await expectCustomError(
      couponSystem.getFunction("hasClaimed")(999n, ethers.ZeroAddress),
      couponSystem.interface,
      "CampaignNotFound",
      [999n],
    );

    await setMerchant(couponSystem, merchant.address, true);
    const campaignId = await newCampaign(couponSystem, merchant, connection);

    await expectCustomError(
      couponSystem.getFunction("hasClaimed")(campaignId, ethers.ZeroAddress),
      couponSystem.interface,
      "InvalidAddress",
    );
    await expectCustomError(
      couponSystem.getFunction("hasClaimed")(0n, alice.address),
      couponSystem.interface,
      "CampaignNotFound",
      [0n],
    );

    assert.equal(
      await couponSystem.getFunction("hasClaimed")(campaignId, alice.address),
      false,
    );
    await confirm(await claimCoupon(couponSystem, alice, campaignId));
    assert.equal(
      await couponSystem.getFunction("hasClaimed")(campaignId, alice.address),
      true,
    );
    assert.equal(
      await couponSystem.getFunction("hasClaimed")(campaignId, bob.address),
      false,
    );
  });
});

test("campaign paging handles empty lists", async () => {
  await withSystem(async ({ connection, couponSystem, signers }) => {
    const [, merchant, alice] = signers;
    await setMerchant(couponSystem, merchant.address, true);

    const all = await campaignIds(couponSystem, 0n, 1n);
    assert.deepEqual(all.ids, []);
    assert.equal(all.nextCursor, 0n);
    assert.equal(all.total, 0n);

    const byMerchant = await merchantCampaignIds(
      couponSystem,
      merchant.address,
      0n,
      1n,
    );
    assert.deepEqual(byMerchant.ids, []);
    assert.equal(byMerchant.nextCursor, 0n);
    assert.equal(byMerchant.total, 0n);

    const byUser = await userCouponIds(couponSystem, alice.address, 0n, 1n);
    assert.deepEqual(byUser.ids, []);
    assert.equal(byUser.nextCursor, 0n);
    assert.equal(byUser.total, 0n);

    const unknownMerchant = await merchantCampaignIds(
      couponSystem,
      signers[5].address,
      0n,
      100n,
    );
    assert.deepEqual(unknownMerchant.ids, []);
    assert.equal(unknownMerchant.total, 0n);
  });
});

test("paging rejects page sizes outside 1..100", async () => {
  await withSystem(async ({ connection, couponSystem, signers }) => {
    const [, merchant, alice] = signers;
    await setMerchant(couponSystem, merchant.address, true);
    await newCampaign(couponSystem, merchant, connection);

    await expectCustomError(
      couponSystem.getFunction("getCampaignIds")(0n, 0n),
      couponSystem.interface,
      "InvalidPageSize",
      [0n],
    );
    await expectCustomError(
      couponSystem.getFunction("getCampaignIds")(0n, 101n),
      couponSystem.interface,
      "InvalidPageSize",
      [101n],
    );
    await expectCustomError(
      couponSystem.getFunction("getMerchantCampaignIds")(
        merchant.address,
        0n,
        0n,
      ),
      couponSystem.interface,
      "InvalidPageSize",
      [0n],
    );
    await expectCustomError(
      couponSystem.getFunction("getUserCouponIds")(alice.address, 0n, 101n),
      couponSystem.interface,
      "InvalidPageSize",
      [101n],
    );

    // The size check runs before the cursor check.
    await expectCustomError(
      couponSystem.getFunction("getCampaignIds")(5n, 0n),
      couponSystem.interface,
      "InvalidPageSize",
      [0n],
    );
    await expectCustomError(
      couponSystem.getFunction("getMerchantCampaignIds")(
        merchant.address,
        5n,
        101n,
      ),
      couponSystem.interface,
      "InvalidPageSize",
      [101n],
    );

    const upper = await campaignIds(couponSystem, 0n, 100n);
    assert.deepEqual(upper.ids, [1n]);
  });
});

test("paging rejects a cursor beyond the list length", async () => {
  await withSystem(async ({ connection, couponSystem, signers }) => {
    const [, merchant, alice] = signers;
    await setMerchant(couponSystem, merchant.address, true);
    await newCampaign(couponSystem, merchant, connection);
    await newCampaign(couponSystem, merchant, connection);

    await expectCustomError(
      couponSystem.getFunction("getCampaignIds")(3n, 1n),
      couponSystem.interface,
      "InvalidCursor",
      [3n, 2n],
    );
    await expectCustomError(
      couponSystem.getFunction("getCampaignIds")(MAX_UINT256, 1n),
      couponSystem.interface,
      "InvalidCursor",
      [MAX_UINT256, 2n],
    );
    await expectCustomError(
      couponSystem.getFunction("getMerchantCampaignIds")(
        merchant.address,
        3n,
        1n,
      ),
      couponSystem.interface,
      "InvalidCursor",
      [3n, 2n],
    );
    await expectCustomError(
      couponSystem.getFunction("getUserCouponIds")(alice.address, 1n, 1n),
      couponSystem.interface,
      "InvalidCursor",
      [1n, 0n],
    );
  });
});

test("address list paging checks a zero address before the page size", async () => {
  await withSystem(async ({ ethers, couponSystem, signers }) => {
    const [, merchant] = signers;
    await setMerchant(couponSystem, merchant.address, true);

    await expectCustomError(
      couponSystem.getFunction("getMerchantCampaignIds")(
        ethers.ZeroAddress,
        0n,
        0n,
      ),
      couponSystem.interface,
      "InvalidAddress",
    );
    await expectCustomError(
      couponSystem.getFunction("getMerchantCampaignIds")(
        ethers.ZeroAddress,
        0n,
        101n,
      ),
      couponSystem.interface,
      "InvalidAddress",
    );
    await expectCustomError(
      couponSystem.getFunction("getUserCouponIds")(ethers.ZeroAddress, 5n, 0n),
      couponSystem.interface,
      "InvalidAddress",
    );
  });
});

test("paging walks partial, final and exhausted pages", async () => {
  await withSystem(async ({ connection, couponSystem, signers }) => {
    const [, merchant] = signers;
    await setMerchant(couponSystem, merchant.address, true);
    for (let index = 0; index < 5; index += 1) {
      await newCampaign(couponSystem, merchant, connection, {
        name: `Campaign ${index}`,
      });
    }

    const first = await campaignIds(couponSystem, 0n, 2n);
    assert.deepEqual(first.ids, [1n, 2n]);
    assert.equal(first.nextCursor, 2n);
    assert.equal(first.total, 5n);

    const second = await campaignIds(couponSystem, first.nextCursor, 2n);
    assert.deepEqual(second.ids, [3n, 4n]);
    assert.equal(second.nextCursor, 4n);
    assert.equal(second.total, 5n);

    const final = await campaignIds(couponSystem, second.nextCursor, 2n);
    assert.deepEqual(final.ids, [5n]);
    assert.equal(final.nextCursor, 5n);
    assert.equal(final.total, 5n);

    const exhausted = await campaignIds(couponSystem, final.nextCursor, 2n);
    assert.deepEqual(exhausted.ids, []);
    assert.equal(exhausted.nextCursor, 5n);
    assert.equal(exhausted.total, 5n);

    const oversized = await campaignIds(couponSystem, 4n, 100n);
    assert.deepEqual(oversized.ids, [5n]);
    assert.equal(oversized.nextCursor, 5n);
  });
});

test("campaign pages concatenate to the full list without gaps or repeats", async () => {
  await withSystem(async ({ connection, couponSystem, signers }) => {
    const [, merchant] = signers;
    await setMerchant(couponSystem, merchant.address, true);
    for (let index = 0; index < 12; index += 1) {
      await newCampaign(couponSystem, merchant, connection, {
        name: `Campaign ${index}`,
      });
    }

    const full = await campaignIds(couponSystem, 0n, 100n);
    assert.equal(full.total, 12n);
    assert.deepEqual(
      full.ids,
      Array.from({ length: 12 }, (_, index) => BigInt(index + 1)),
    );

    const collected: bigint[] = [];
    let cursor = 0n;
    while (cursor < full.total) {
      const page = await campaignIds(couponSystem, cursor, 5n);
      const expectedLength: bigint =
        full.total - cursor < 5n ? full.total - cursor : 5n;
      assert.equal(page.total, 12n);
      assert.equal(page.nextCursor, cursor + expectedLength);
      assert.deepEqual(
        page.ids,
        full.ids.slice(Number(cursor), Number(cursor + expectedLength)),
      );
      collected.push(...page.ids);
      cursor = page.nextCursor;
    }
    assert.deepEqual(collected, full.ids);
    assert.equal(new Set(collected.map(String)).size, collected.length);

    const merchantFull = await merchantCampaignIds(
      couponSystem,
      merchant.address,
      0n,
      100n,
    );
    assert.deepEqual(merchantFull.ids, full.ids);
  });
});

test("the 100-entry page limit paginates 105 campaigns without gaps", async () => {
  await withSystem(async (fixture) => {
    const { connection, couponSystem, signers } = fixture;
    const [, merchant] = signers;
    await setMerchant(couponSystem, merchant.address, true);
    const expiresAt = (await latestBlockTimestamp(connection)) + 3600n;
    const expected = Array.from({ length: 105 }, (_, index) => BigInt(index + 1));

    // 105 real records so the MAX_PAGE_SIZE=100 path is reached with data.
    for (let index = 0; index < expected.length; index += 1) {
      const receipt = await confirm(
        await createCampaign(
          couponSystem,
          merchant,
          `Campaign ${index}`,
          1000n,
          2n,
          expiresAt,
        ),
      );
      assert.equal(await createdCampaignId(couponSystem, receipt), expected[index]);
    }
    assert.equal(await couponSystem.getFunction("getCampaignCount")(), 105n);

    const first = await campaignIds(couponSystem, 0n, 100n);
    assert.deepEqual(first.ids, expected.slice(0, 100));
    assert.equal(first.nextCursor, 100n);
    assert.equal(first.total, 105n);

    const second = await campaignIds(couponSystem, first.nextCursor, 100n);
    assert.deepEqual(second.ids, expected.slice(100));
    assert.equal(second.nextCursor, 105n);
    assert.equal(second.total, 105n);

    const exhausted = await campaignIds(couponSystem, second.nextCursor, 100n);
    assert.deepEqual(exhausted.ids, []);
    assert.equal(exhausted.nextCursor, 105n);
    assert.equal(exhausted.total, 105n);

    const concatenated = [...first.ids, ...second.ids];
    assert.deepEqual(concatenated, expected);
    assert.equal(new Set(concatenated.map(String)).size, 105);
    assert.equal(concatenated.length, 105);

    // The per-merchant list shares _paginate and the same upper boundary.
    const merchantFirst = await merchantCampaignIds(
      couponSystem,
      merchant.address,
      0n,
      100n,
    );
    assert.deepEqual(merchantFirst.ids, expected.slice(0, 100));
    assert.equal(merchantFirst.nextCursor, 100n);
    assert.equal(merchantFirst.total, 105n);
    const merchantSecond = await merchantCampaignIds(
      couponSystem,
      merchant.address,
      merchantFirst.nextCursor,
      100n,
    );
    assert.deepEqual(merchantSecond.ids, expected.slice(100));
    assert.equal(merchantSecond.nextCursor, 105n);
    assert.equal(merchantSecond.total, 105n);

    // docs/contract-api.md 6.1: newest-first reading takes total from size 1,
    // then walks backwards in 20-entry slices and reverses each slice.
    const snapshot = await connection.ethers.provider.getBlockNumber();
    const totalPage = await campaignIds(couponSystem, 0n, 1n, {
      blockTag: snapshot,
    });
    assert.deepEqual(totalPage.ids, [1n]);
    assert.equal(totalPage.total, 105n);

    const pageSize = 20n;
    let end = totalPage.total;
    const latestFirst: bigint[] = [];
    let pages = 0;
    while (end > 0n) {
      const start = end > pageSize ? end - pageSize : 0n;
      const page = await campaignIds(couponSystem, start, end - start, {
        blockTag: snapshot,
      });
      assert.equal(page.total, 105n);
      assert.equal(page.nextCursor, end);
      assert.deepEqual(page.ids, expected.slice(Number(start), Number(end)));
      latestFirst.push(...[...page.ids].reverse());
      end = start;
      pages += 1;
    }
    assert.equal(pages, 6);
    assert.deepEqual(latestFirst, expected.slice().reverse());
    assert.equal(new Set(latestFirst.map(String)).size, 105);
  });
});

test("user coupon pages follow claim order and keep expired coupons", async () => {
  await withSystem(async ({ connection, couponSystem, signers }) => {
    const [, merchant, alice, bob] = signers;
    await setMerchant(couponSystem, merchant.address, true);
    const expiresAt = (await latestBlockTimestamp(connection)) + 3600n;
    const firstCampaign = await newCampaign(
      couponSystem,
      merchant,
      connection,
      { expiresAt },
    );
    const secondCampaign = await newCampaign(
      couponSystem,
      merchant,
      connection,
      { expiresAt },
    );

    await confirm(await claimCoupon(couponSystem, alice, firstCampaign));
    await confirm(await claimCoupon(couponSystem, bob, firstCampaign));
    await confirm(await claimCoupon(couponSystem, alice, secondCampaign));

    const aliceFull = await userCouponIds(couponSystem, alice.address, 0n, 10n);
    assert.deepEqual(aliceFull.ids, [1n, 3n]);
    assert.equal(aliceFull.total, 2n);
    const bobFull = await userCouponIds(couponSystem, bob.address, 0n, 10n);
    assert.deepEqual(bobFull.ids, [2n]);

    const firstPage = await userCouponIds(couponSystem, alice.address, 0n, 1n);
    assert.deepEqual(firstPage.ids, [1n]);
    assert.equal(firstPage.nextCursor, 1n);
    const secondPage = await userCouponIds(
      couponSystem,
      alice.address,
      firstPage.nextCursor,
      1n,
    );
    assert.deepEqual(secondPage.ids, [3n]);
    assert.equal(secondPage.nextCursor, 2n);
    const exhaustedPage = await userCouponIds(
      couponSystem,
      alice.address,
      secondPage.nextCursor,
      1n,
    );
    assert.deepEqual(exhaustedPage.ids, []);
    assert.equal(exhaustedPage.nextCursor, 2n);
    assert.equal(exhaustedPage.total, 2n);

    await mineAtTimestamp(connection, expiresAt + 30n);
    const afterExpiry = await userCouponIds(
      couponSystem,
      alice.address,
      0n,
      10n,
    );
    assert.deepEqual(afterExpiry.ids, [1n, 3n]);
    assert.equal(afterExpiry.total, 2n);
  });
});

test("paging keeps campaigns after the merchant is disabled", async () => {
  await withSystem(async ({ connection, couponSystem, signers }) => {
    const [, merchant] = signers;
    await setMerchant(couponSystem, merchant.address, true);
    const first = await newCampaign(couponSystem, merchant, connection);
    const second = await newCampaign(couponSystem, merchant, connection);

    await setMerchant(couponSystem, merchant.address, false);

    assert.equal(await couponSystem.getFunction("getCampaignCount")(), 2n);
    const all = await campaignIds(couponSystem, 0n, 10n);
    assert.deepEqual(all.ids, [first, second]);
    const byMerchant = await merchantCampaignIds(
      couponSystem,
      merchant.address,
      0n,
      10n,
    );
    assert.deepEqual(byMerchant.ids, [first, second]);
    const campaign = await couponSystem.getFunction("getCampaign")(first);
    assert.equal(campaign.merchant, merchant.address);
  });
});

test("contract accounts cannot create campaigns", async () => {
  await withSystem(async ({ ethers, connection, couponSystem, signers }) => {
    const [, merchant] = signers;
    await setMerchant(couponSystem, merchant.address, true);
    const probe = await ethers.deployContract("CouponSystemProbe");
    await probe.waitForDeployment();
    const probeAddress = await probe.getAddress();
    const systemAddress = await couponSystem.getAddress();
    const expiresAt = (await latestBlockTimestamp(connection)) + 3600n;

    // `probe` is not a merchant; the account guard still wins.
    await expectCustomError(
      probe.getFunction("createCampaign")(
        systemAddress,
        "Probe",
        1000n,
        10n,
        expiresAt,
      ),
      couponSystem.interface,
      "UnsupportedAccount",
      [probeAddress],
    );
    // An authorized origin still fails because msg.sender is a contract.
    await expectCustomError(
      probe
        .connect(merchant)
        .getFunction("createCampaign")(
          systemAddress,
          "Probe",
          1000n,
          10n,
          expiresAt,
        ),
      couponSystem.interface,
      "UnsupportedAccount",
      [probeAddress],
    );
    assert.equal(await couponSystem.getFunction("getCampaignCount")(), 0n);
  });
});

test("contract accounts cannot claim coupons", async () => {
  await withSystem(async ({ ethers, connection, couponSystem, signers }) => {
    const [, merchant, alice] = signers;
    await setMerchant(couponSystem, merchant.address, true);
    const campaignId = await newCampaign(couponSystem, merchant, connection);
    const probe = await ethers.deployContract("CouponSystemProbe");
    await probe.waitForDeployment();
    const probeAddress = await probe.getAddress();
    const systemAddress = await couponSystem.getAddress();

    await expectCustomError(
      probe.getFunction("claimCoupon")(systemAddress, campaignId),
      couponSystem.interface,
      "UnsupportedAccount",
      [probeAddress],
    );
    await expectCustomError(
      probe
        .connect(alice)
        .getFunction("claimCoupon")(systemAddress, campaignId),
      couponSystem.interface,
      "UnsupportedAccount",
      [probeAddress],
    );
    assert.equal(
      await couponSystem.getFunction("hasClaimed")(campaignId, alice.address),
      false,
    );
    const campaign = await couponSystem.getFunction("getCampaign")(campaignId);
    assert.equal(campaign.claimedCount, 0n);
  });
});

test("an expired campaign outranks a duplicate claim", async () => {
  await withSystem(async ({ connection, couponSystem, signers }) => {
    const [, merchant, alice, bob] = signers;
    await setMerchant(couponSystem, merchant.address, true);
    const expiresAt = (await latestBlockTimestamp(connection)) + 600n;
    const campaignId = await newCampaign(couponSystem, merchant, connection, {
      expiresAt,
      totalSupply: 5n,
    });
    await confirm(await claimCoupon(couponSystem, alice, campaignId));

    await mineAtTimestamp(connection, expiresAt);
    // Alice now fails both the expiry and the duplicate check; expiry is first.
    await expectCustomError(
      claimCoupon(couponSystem, alice, campaignId),
      couponSystem.interface,
      "CampaignExpired",
      [campaignId],
    );
    // Bob only fails expiry, proving the campaign really is expired.
    await expectCustomError(
      claimCoupon(couponSystem, bob, campaignId),
      couponSystem.interface,
      "CampaignExpired",
      [campaignId],
    );

    const campaign = await couponSystem.getFunction("getCampaign")(campaignId);
    assert.equal(campaign.claimedCount, 1n);
    assert.equal(
      await couponSystem.getFunction("hasClaimed")(campaignId, alice.address),
      true,
    );
  });
});

test("an unauthorized merchant is rejected before the empty name", async () => {
  await withSystem(async ({ connection, couponSystem, signers }) => {
    const [, , , outsider] = signers;
    const expiresAt = (await latestBlockTimestamp(connection)) + 3600n;
    assert.equal(
      await couponSystem.getFunction("isMerchant")(outsider.address),
      false,
    );

    // The name is also empty; merchant authorization is checked first.
    await expectCustomError(
      createCampaign(couponSystem, outsider, "", 1000n, 10n, expiresAt),
      couponSystem.interface,
      "MerchantNotAuthorized",
      [outsider.address],
    );
    assert.equal(await couponSystem.getFunction("getCampaignCount")(), 0n);
  });
});

test("the EOA guard in claimCoupon runs before the campaign lookup", async () => {
  await withSystem(async ({ ethers, couponSystem }) => {
    const probe = await ethers.deployContract("CouponSystemProbe");
    await probe.waitForDeployment();
    const probeAddress = await probe.getAddress();
    const systemAddress = await couponSystem.getAddress();

    for (const missingId of [0n, 999n]) {
      await expectCustomError(
        probe.getFunction("claimCoupon")(systemAddress, missingId),
        couponSystem.interface,
        "UnsupportedAccount",
        [probeAddress],
      );
    }
    assert.equal(await couponSystem.getFunction("getCampaignCount")(), 0n);
  });
});

test("two claims mined into one block cannot oversell the last coupon", async () => {
  await withSystem(async ({ connection, couponSystem, signers }) => {
    const provider = connection.ethers.provider;
    const [, merchant, alice, bob] = signers;
    await setMerchant(couponSystem, merchant.address, true);
    const campaignId = await newCampaign(couponSystem, merchant, connection, {
      totalSupply: 1n,
    });

    await provider.send("evm_setAutomine", [false]);
    try {
      // Explicit gas limits skip estimation, which would otherwise simulate the
      // first pending claim and reject the second before it reaches the pool.
      const first = await claimCoupon(couponSystem, alice, campaignId, {
        gasLimit: 500_000,
      });
      const second = await claimCoupon(couponSystem, bob, campaignId, {
        gasLimit: 500_000,
      });
      assert.notEqual(first.hash, second.hash);

      const blockBefore = await provider.getBlockNumber();
      await provider.send("evm_mine", []);
      assert.equal(await provider.getBlockNumber(), blockBefore + 1);

      const [firstReceipt, secondReceipt] = await Promise.all([
        provider.getTransactionReceipt(first.hash),
        provider.getTransactionReceipt(second.hash),
      ]);
      assert.ok(firstReceipt && secondReceipt, "both claims must be mined");
      assert.equal(firstReceipt.blockNumber, secondReceipt.blockNumber);
      assert.deepEqual(
        [firstReceipt.status, secondReceipt.status].sort(),
        [0, 1],
        "exactly one claim must succeed",
      );

      const winnerTx = firstReceipt.status === 1 ? first : second;
      const winner = firstReceipt.status === 1 ? alice : bob;
      const loser = firstReceipt.status === 1 ? bob : alice;
      const winnerReceipt = await confirm(winnerTx);
      assert.equal(
        (await eventsByName(couponSystem, winnerReceipt, "CouponClaimed"))
          .length,
        1,
      );

      const campaign = await couponSystem.getFunction("getCampaign")(campaignId);
      assert.equal(campaign.claimedCount, campaign.totalSupply);
      assert.equal(campaign.claimedCount, 1n);
      assert.equal(
        await couponSystem.getFunction("hasClaimed")(
          campaignId,
          winner.address,
        ),
        true,
      );
      assert.equal(
        await couponSystem.getFunction("hasClaimed")(campaignId, loser.address),
        false,
      );
      assert.equal(
        (await userCouponIds(couponSystem, loser.address, 0n, 10n)).total,
        0n,
      );

      // The loser's identical call now deterministically hits the supply check.
      await expectCustomError(
        claimCoupon(couponSystem, loser, campaignId),
        couponSystem.interface,
        "SupplyExhausted",
        [campaignId],
      );
    } finally {
      await provider.send("evm_setAutomine", [true]);
    }
  });
});

test("merchant campaign paging reports exact cursor boundaries", async () => {
  await withSystem(async ({ connection, couponSystem, signers }) => {
    const [, merchant] = signers;
    await setMerchant(couponSystem, merchant.address, true);
    for (let index = 0; index < 3; index += 1) {
      await newCampaign(couponSystem, merchant, connection, {
        name: `Merchant campaign ${index}`,
      });
    }

    const first = await merchantCampaignIds(
      couponSystem,
      merchant.address,
      0n,
      2n,
    );
    assert.deepEqual(first.ids, [1n, 2n]);
    assert.equal(first.nextCursor, 2n);
    assert.equal(first.total, 3n);

    const final = await merchantCampaignIds(
      couponSystem,
      merchant.address,
      first.nextCursor,
      2n,
    );
    assert.deepEqual(final.ids, [3n]);
    assert.equal(final.nextCursor, 3n);
    assert.equal(final.total, 3n);

    const exhausted = await merchantCampaignIds(
      couponSystem,
      merchant.address,
      final.nextCursor,
      2n,
    );
    assert.deepEqual(exhausted.ids, []);
    assert.equal(exhausted.nextCursor, 3n);
    assert.equal(exhausted.total, 3n);

    await expectCustomError(
      couponSystem.getFunction("getMerchantCampaignIds")(
        merchant.address,
        4n,
        2n,
      ),
      couponSystem.interface,
      "InvalidCursor",
      [4n, 3n],
    );
  });
});

test("merchant, campaign and claim writes reject an attached value", async () => {
  await withSystem(async ({ connection, couponSystem, signers }) => {
    const [, merchant, alice] = signers;
    const expiresAt = (await latestBlockTimestamp(connection)) + 3600n;
    await setMerchant(couponSystem, merchant.address, true);

    await assert.rejects(
      couponSystem.getFunction("setMerchantStatus")(merchant.address, false, {
        value: 1n,
      }),
    );
    assert.equal(
      await couponSystem.getFunction("isMerchant")(merchant.address),
      true,
    );

    await assert.rejects(
      createCampaign(couponSystem, merchant, "Paid", 1000n, 10n, expiresAt, {
        value: 1n,
      }),
    );
    assert.equal(await couponSystem.getFunction("getCampaignCount")(), 0n);

    const campaignId = await newCampaign(couponSystem, merchant, connection, {
      expiresAt,
    });
    await assert.rejects(
      claimCoupon(couponSystem, alice, campaignId, { value: 1n }),
    );
    const campaign = await couponSystem.getFunction("getCampaign")(campaignId);
    assert.equal(campaign.claimedCount, 0n);
    assert.equal(
      await couponSystem.getFunction("hasClaimed")(campaignId, alice.address),
      false,
    );
  });
});
