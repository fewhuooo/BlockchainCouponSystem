import assert from "node:assert/strict";
import { test } from "node:test";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/types";
import type {
  Contract,
  ContractTransactionReceipt,
  TypedDataDomain,
  TypedDataField,
} from "ethers";
import {
  blockTimestamp,
  confirm,
  eventsByName,
  expectCustomError,
  increaseTime,
  latestBlockTimestamp,
  normalizeArg,
  setMerchant,
  setNextBlockTimestamp,
  withSystem,
  type SystemFixture,
} from "./helpers.js";

/**
 * Seeded mulberry32. The sequence is fully deterministic so a failing
 * operation can be reproduced by rerunning the test.
 */
const SEED = 0x5eed2026;
const STEPS = 84;
const INVARIANT_INTERVAL = 6;

const REDEEM_TYPES: Record<string, TypedDataField[]> = {
  RedeemCoupon: [
    { name: "deploymentId", type: "bytes32" },
    { name: "couponId", type: "uint256" },
    { name: "merchant", type: "address" },
    { name: "issuedAt", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
};

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function randomInt(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

function pick<T>(rng: () => number, values: readonly T[]): T {
  assert.ok(values.length > 0, "cannot pick from an empty list");
  return values[Math.floor(rng() * values.length)];
}

interface CampaignModel {
  id: bigint;
  merchant: string;
  totalSupply: bigint;
  expiresAt: bigint;
  claimedCount: bigint;
  redeemedCount: bigint;
}

interface CouponModel {
  id: bigint;
  campaignId: bigint;
  owner: string;
  redeemed: boolean;
  redeemedAt: bigint;
  redeemedBy: string;
}

interface ExpectedError {
  name: string;
  args: readonly unknown[];
}

interface Page {
  ids: bigint[];
  nextCursor: bigint;
  total: bigint;
}

interface SequenceStats {
  created: number;
  createFailures: number;
  claims: number;
  claimFailures: number;
  redemptions: number;
  redemptionFailures: number;
  timeAdvances: number;
  statusChanges: number;
  statusRepeats: number;
  errors: Map<string, number>;
}

const pairKey = (campaignId: bigint, account: string): string =>
  `${campaignId}:${account.toLowerCase()}`;

async function readPage(
  fetchPage: (cursor: bigint, size: bigint) => Promise<Page>,
  size = 7n,
): Promise<Page> {
  const first = await fetchPage(0n, 1n);
  const total = first.total;
  const ids: bigint[] = [];
  let cursor = 0n;
  while (cursor < total) {
    const page = await fetchPage(cursor, size);
    assert.equal(page.total, total, "total must stay stable while paging");
    assert.equal(page.nextCursor, cursor + BigInt(page.ids.length));
    ids.push(...page.ids);
    cursor = page.nextCursor;
  }
  return { ids, nextCursor: cursor, total };
}

function campaignPage(
  couponSystem: Contract,
  cursor: bigint,
  size: bigint,
): Promise<Page> {
  return couponSystem
    .getFunction("getCampaignIds")(cursor, size)
    .then((page) => ({
      ids: Array.from(page.ids) as bigint[],
      nextCursor: page.nextCursor as bigint,
      total: page.total as bigint,
    }));
}

function merchantPage(
  couponSystem: Contract,
  merchant: string,
  cursor: bigint,
  size: bigint,
): Promise<Page> {
  return couponSystem
    .getFunction("getMerchantCampaignIds")(merchant, cursor, size)
    .then((page) => ({
      ids: Array.from(page.ids) as bigint[],
      nextCursor: page.nextCursor as bigint,
      total: page.total as bigint,
    }));
}

function userPage(
  couponSystem: Contract,
  owner: string,
  cursor: bigint,
  size: bigint,
): Promise<Page> {
  return couponSystem
    .getFunction("getUserCouponIds")(owner, cursor, size)
    .then((page) => ({
      ids: Array.from(page.ids) as bigint[],
      nextCursor: page.nextCursor as bigint,
      total: page.total as bigint,
    }));
}

async function expectSequenceError(
  fixture: SystemFixture,
  label: string,
  pending: Promise<unknown>,
  expected: ExpectedError,
): Promise<void> {
  try {
    await expectCustomError(
      pending,
      fixture.couponSystem.interface,
      expected.name,
      expected.args,
    );
  } catch (error) {
    assert.fail(`${label}: ${(error as Error).message}`);
  }
}

/**
 * Checks chain state against the modelled state. Campaign and coupon counters,
 * global ID continuity and all three list totals are re-read from the contract.
 */
async function assertInvariants(
  fixture: SystemFixture,
  models: {
    campaigns: Map<string, CampaignModel>;
    coupons: Map<string, CouponModel>;
    merchantCampaigns: Map<string, bigint[]>;
    userCoupons: Map<string, bigint[]>;
    claimants: string[];
    merchants: string[];
  },
  rotatingCampaignIndex = 0,
): Promise<void> {
  const { couponSystem, ethers } = fixture;
  const campaignCount = BigInt(models.campaigns.size);
  assert.equal(
    await couponSystem.getFunction("getCampaignCount")(),
    campaignCount,
  );

  for (let index = 1n; index <= campaignCount; index += 1n) {
    const model = models.campaigns.get(index.toString());
    assert.ok(model, `campaign ${index} is missing from the model`);
    const campaign = await couponSystem.getFunction("getCampaign")(index);
    assert.equal(campaign.id, index);
    assert.equal(campaign.merchant, model.merchant);
    assert.equal(campaign.totalSupply, model.totalSupply);
    assert.equal(campaign.expiresAt, model.expiresAt);
    assert.equal(campaign.claimedCount, model.claimedCount);
    assert.equal(campaign.redeemedCount, model.redeemedCount);
    assert.ok(
      campaign.redeemedCount <= campaign.claimedCount,
      `campaign ${index}: redeemedCount ${campaign.redeemedCount} > claimedCount ${campaign.claimedCount}`,
    );
    assert.ok(
      campaign.claimedCount <= campaign.totalSupply,
      `campaign ${index}: claimedCount ${campaign.claimedCount} > totalSupply ${campaign.totalSupply}`,
    );
  }

  const expectedCampaignIds = Array.from(
    { length: models.campaigns.size },
    (_, index) => BigInt(index + 1),
  );
  const allCampaigns = await readPage((cursor, size) =>
    campaignPage(couponSystem, cursor, size),
  );
  assert.equal(allCampaigns.total, campaignCount);
  assert.deepEqual(allCampaigns.ids, expectedCampaignIds);
  assert.equal(new Set(allCampaigns.ids.map(String)).size, expectedCampaignIds.length);

  for (let index = 1n; index <= BigInt(models.coupons.size); index += 1n) {
    const model = models.coupons.get(index.toString());
    assert.ok(model, `coupon ${index} is missing from the model`);
    const coupon = await couponSystem.getFunction("getCoupon")(index);
    assert.equal(coupon.id, index);
    assert.equal(coupon.campaignId, model.campaignId);
    assert.equal(coupon.owner, model.owner);
    assert.equal(coupon.redeemed, model.redeemed);
    if (model.redeemed) {
      assert.equal(coupon.redeemedAt, model.redeemedAt);
      assert.equal(coupon.redeemedBy, model.redeemedBy);
    } else {
      assert.equal(coupon.redeemedAt, 0n);
      assert.equal(coupon.redeemedBy, ethers.ZeroAddress);
    }
  }

  for (const merchant of models.merchants) {
    const expected = models.merchantCampaigns.get(merchant) ?? [];
    const page = await readPage((cursor, size) =>
      merchantPage(couponSystem, merchant, cursor, size),
    );
    assert.equal(page.total, BigInt(expected.length));
    assert.deepEqual(page.ids, expected);
  }

  for (const owner of models.claimants) {
    const expected = models.userCoupons.get(owner) ?? [];
    const page = await readPage((cursor, size) =>
      userPage(couponSystem, owner, cursor, size),
    );
    assert.equal(page.total, BigInt(expected.length));
    assert.deepEqual(page.ids, expected);
  }

  // Rotate one account per campaign to keep the sweep cheap; the final check
  // covers every (campaign, account) pair.
  if (models.campaigns.size > 0 && models.claimants.length > 0) {
    for (const [key, model] of models.campaigns) {
      const account =
        models.claimants[
          (rotatingCampaignIndex + Number(key)) % models.claimants.length
        ];
      const claimedIds = models.userCoupons.get(account) ?? [];
      const expected = claimedIds.some(
        (id) => models.coupons.get(id.toString())?.campaignId === model.id,
      );
      assert.equal(
        await couponSystem.getFunction("hasClaimed")(model.id, account),
        expected,
        `hasClaimed(${model.id}, ${account}) must match getUserCouponIds`,
      );
    }
  }
}

test("randomized operation sequences preserve the documented invariants", async () => {
  await withSystem(async (fixture) => {
    const { connection, couponSystem, ethers, signers } = fixture;
    const [admin, ...rest] = signers;
    const merchants = rest.slice(0, 3);
    const users = rest.slice(3, 8);
    const claimants = [admin, ...merchants, ...users];
    const signerByAddress = new Map<string, HardhatEthersSigner>(
      claimants.map((signer) => [signer.address.toLowerCase(), signer]),
    );

    assert.equal(admin.address, await couponSystem.getFunction("admin")());
    const domain: TypedDataDomain = {
      name: "BlockchainCouponSystem",
      version: "1",
      chainId: (await ethers.provider.getNetwork()).chainId,
      verifyingContract: await couponSystem.getAddress(),
    };

    const merchantStatus = new Map<string, boolean>(
      merchants.map((merchant) => [merchant.address, false]),
    );
    const campaigns = new Map<string, CampaignModel>();
    const coupons = new Map<string, CouponModel>();
    const merchantCampaigns = new Map<string, bigint[]>(
      merchants.map((merchant) => [merchant.address, []]),
    );
    const userCoupons = new Map<string, bigint[]>(
      claimants.map((account) => [account.address, []]),
    );
    const claimedPairs = new Set<string>();
    const stats: SequenceStats = {
      created: 0,
      createFailures: 0,
      claims: 0,
      claimFailures: 0,
      redemptions: 0,
      redemptionFailures: 0,
      timeAdvances: 0,
      statusChanges: 0,
      statusRepeats: 0,
      errors: new Map<string, number>(),
    };

    const countError = (name: string): void => {
      stats.errors.set(name, (stats.errors.get(name) ?? 0) + 1);
    };
    const models = {
      campaigns,
      coupons,
      merchantCampaigns,
      userCoupons,
      claimants: claimants.map((account) => account.address),
      merchants: merchants.map((merchant) => merchant.address),
    };
    const rng = mulberry32(SEED);
    let activeWindowAttempts = 0;

    const pickCampaign = (): CampaignModel | undefined =>
      campaigns.size === 0
        ? undefined
        : campaigns.get(
            String(randomInt(rng, 1, campaigns.size)),
          ) as CampaignModel;

    const expectedClaimError = (
      campaign: CampaignModel,
      account: string,
      now: bigint,
    ): ExpectedError | null => {
      if (!merchantStatus.get(campaign.merchant)) {
        return {
          name: "MerchantNotAuthorized",
          args: [campaign.merchant],
        };
      }
      if (now >= campaign.expiresAt) {
        return { name: "CampaignExpired", args: [campaign.id] };
      }
      if (claimedPairs.has(pairKey(campaign.id, account))) {
        return { name: "AlreadyClaimed", args: [campaign.id, account] };
      }
      if (campaign.claimedCount >= campaign.totalSupply) {
        return { name: "SupplyExhausted", args: [campaign.id] };
      }
      return null;
    };

    const createCampaignOperation = async (): Promise<void> => {
      const now = await latestBlockTimestamp(connection);
      const merchant = pick(rng, merchants);
      const nameRoll = rng();
      const name =
        nameRoll < 0.08
          ? ""
          : nameRoll < 0.13
            ? "n".repeat(121)
            : "c".repeat(randomInt(rng, 1, 120));
      const faceValue = rng() < 0.08 ? 0n : BigInt(randomInt(rng, 1, 5000));
      const totalSupply =
        rng() < 0.1 ? 0n : BigInt(randomInt(rng, 1, 4));
      const expiresAt =
        rng() < 0.08
          ? now - 1n
          : now + BigInt(randomInt(rng, 120, 2400));

      let expected: ExpectedError | null = null;
      if (!merchantStatus.get(merchant.address)) {
        expected = {
          name: "MerchantNotAuthorized",
          args: [merchant.address],
        };
      } else if (
        Buffer.byteLength(name, "utf8") < 1 ||
        Buffer.byteLength(name, "utf8") > 120
      ) {
        expected = { name: "InvalidName", args: [] };
      } else if (faceValue === 0n) {
        expected = { name: "InvalidFaceValue", args: [] };
      } else if (totalSupply === 0n) {
        expected = { name: "InvalidTotalSupply", args: [] };
      } else if (expiresAt <= now) {
        expected = { name: "InvalidExpiry", args: [expiresAt] };
      }

      const pending = couponSystem
        .connect(merchant)
        .getFunction("createCampaign")(
          name,
          faceValue,
          totalSupply,
          expiresAt,
        );
      if (expected) {
        stats.createFailures += 1;
        countError(expected.name);
        await expectSequenceError(
          fixture,
          `create (${expected.name})`,
          pending,
          expected,
        );
        assert.equal(
          await couponSystem.getFunction("getCampaignCount")(),
          BigInt(campaigns.size),
        );
        return;
      }

      const receipt = await confirm(await pending);
      const events = await eventsByName(
        couponSystem,
        receipt,
        "CampaignCreated",
      );
      assert.equal(events.length, 1);
      const id = events[0].args[0] as bigint;
      assert.equal(id, BigInt(campaigns.size + 1));
      const createdAt = await blockTimestamp(fixture, receipt);
      assert.deepEqual(
        events[0].args.map(normalizeArg),
        [
          id,
          merchant.address,
          name,
          faceValue,
          totalSupply,
          expiresAt,
          createdAt,
        ].map(normalizeArg),
      );
      campaigns.set(id.toString(), {
        id,
        merchant: merchant.address,
        totalSupply,
        expiresAt,
        claimedCount: 0n,
        redeemedCount: 0n,
      });
      const own = merchantCampaigns.get(merchant.address);
      assert.ok(own, "merchant campaign list must exist");
      own.push(id);
      stats.created += 1;
    };

    const claimOperation = async (): Promise<void> => {
      if (campaigns.size === 0) {
        await createCampaignOperation();
        return;
      }
      const now = await latestBlockTimestamp(connection);
      const all = [...campaigns.values()];
      const roll = rng();
      let campaign: CampaignModel;
      let account: string;
      if (roll < 0.25) {
        const exhausted = all.filter(
          (item) => item.claimedCount >= item.totalSupply,
        );
        campaign = exhausted.length > 0 ? pick(rng, exhausted) : pick(rng, all);
        account = pick(rng, claimants).address;
      } else if (roll < 0.5 && claimedPairs.size > 0) {
        const pair = pick(rng, [...claimedPairs]);
        const [campaignId, address] = pair.split(":");
        campaign = campaigns.get(campaignId) as CampaignModel;
        account = address;
      } else {
        campaign = pick(rng, all);
        account = pick(rng, claimants).address;
      }

      const expected = expectedClaimError(campaign, account, now);
      const hadClaimed = claimedPairs.has(pairKey(campaign.id, account));
      const pending = couponSystem
        .connect(signerByAddress.get(account.toLowerCase()) as HardhatEthersSigner)
        .getFunction("claimCoupon")(campaign.id);
      const claimedBefore = campaign.claimedCount;
      const userBefore = userCoupons.get(account)?.length ?? 0;

      if (expected) {
        stats.claimFailures += 1;
        countError(expected.name);
        await expectSequenceError(
          fixture,
          `claim (${expected.name})`,
          pending,
          expected,
        );
        const stored = await couponSystem
          .getFunction("getCampaign")(campaign.id);
        assert.equal(stored.claimedCount, claimedBefore);
        assert.equal(stored.redeemedCount, campaign.redeemedCount);
        assert.equal(userCoupons.get(account)?.length ?? 0, userBefore);
        assert.equal(
          await couponSystem
            .getFunction("hasClaimed")(campaign.id, account),
          hadClaimed,
        );
        return;
      }

      const receipt = await confirm(await pending);
      const couponId = BigInt(coupons.size + 1);
      const events = await eventsByName(couponSystem, receipt, "CouponClaimed");
      assert.equal(events.length, 1);
      const claimedAt = await blockTimestamp(fixture, receipt);
      assert.deepEqual(
        events[0].args.map(normalizeArg),
        [couponId, campaign.id, account, claimedAt].map(normalizeArg),
      );
      const coupon = await couponSystem.getFunction("getCoupon")(couponId);
      assert.equal(coupon.campaignId, campaign.id);
      assert.equal(coupon.owner, account);
      assert.equal(coupon.claimedAt, claimedAt);
      assert.equal(coupon.redeemed, false);

      campaign.claimedCount += 1n;
      coupons.set(couponId.toString(), {
        id: couponId,
        campaignId: campaign.id,
        owner: account,
        redeemed: false,
        redeemedAt: 0n,
        redeemedBy: ethers.ZeroAddress,
      });
      claimedPairs.add(pairKey(campaign.id, account));
      const owned = userCoupons.get(account);
      assert.ok(owned, "user coupon list must exist");
      owned.push(couponId);
      stats.claims += 1;

      const stored = await couponSystem.getFunction("getCampaign")(campaign.id);
      assert.equal(stored.claimedCount, campaign.claimedCount);
      assert.equal(stored.redeemedCount, campaign.redeemedCount);
      assert.ok(
        stored.redeemedCount <= stored.claimedCount &&
          stored.claimedCount <= stored.totalSupply,
      );

      // A claim that fills the campaign immediately proves the supply bound
      // from the next wallet while the campaign is still active.
      if (campaign.claimedCount === campaign.totalSupply) {
        const other = claimants.find(
          (candidate) =>
            !claimedPairs.has(pairKey(campaign.id, candidate.address)),
        );
        if (
          other &&
          merchantStatus.get(campaign.merchant) &&
          (await latestBlockTimestamp(connection)) < campaign.expiresAt
        ) {
          const exhausted: ExpectedError = {
            name: "SupplyExhausted",
            args: [campaign.id],
          };
          stats.claimFailures += 1;
          countError(exhausted.name);
          await expectSequenceError(
            fixture,
            "claim (SupplyExhausted)",
            couponSystem
              .connect(other)
              .getFunction("claimCoupon")(campaign.id),
            exhausted,
          );
          assert.equal(
            (
              await couponSystem.getFunction("getCampaign")(campaign.id)
            ).claimedCount,
            campaign.claimedCount,
          );
        }
      }
    };

    const redeemOperation = async (): Promise<void> => {
      if (coupons.size === 0) {
        await claimOperation();
        return;
      }
      const coupon = pick(rng, [...coupons.values()]);
      const campaign = campaigns.get(
        coupon.campaignId.toString(),
      ) as CampaignModel;
      const ownerSigner = signerByAddress.get(coupon.owner.toLowerCase());
      assert.ok(ownerSigner, "coupon owner signer must exist");
      const merchantSigner = signerByAddress.get(
        campaign.merchant.toLowerCase(),
      );
      assert.ok(merchantSigner, "campaign merchant signer must exist");

      // Occasionally submit as an unrelated wallet: WrongMerchant wins first.
      if (rng() < 0.15) {
        const outsider = pick(
          rng,
          claimants.filter(
            (account) => account.address !== campaign.merchant,
          ),
        );
        const expected: ExpectedError = {
          name: "WrongMerchant",
          args: [coupon.id, outsider.address],
        };
        stats.redemptionFailures += 1;
        countError(expected.name);
        await expectSequenceError(
          fixture,
          "redeem (WrongMerchant)",
          couponSystem
            .connect(outsider)
            .getFunction("redeemCoupon")(coupon.id, 0n, 0n, "0x"),
          expected,
        );
        assert.equal(
          (await couponSystem.getFunction("getCoupon")(coupon.id)).redeemed,
          coupon.redeemed,
        );
        return;
      }

      let expected: ExpectedError | null = null;
      let issuedAt = 0n;
      let deadline = 0n;
      let signature = "0x";
      let executionTimestamp: bigint | null = null;

      if (coupon.redeemed) {
        expected = {
          name: "CouponAlreadyRedeemed",
          args: [coupon.id],
        };
      } else if (!merchantStatus.get(campaign.merchant)) {
        expected = {
          name: "MerchantNotAuthorized",
          args: [campaign.merchant],
        };
      } else {
        const now = await latestBlockTimestamp(connection);
        executionTimestamp = now + 1n;
        await setNextBlockTimestamp(connection, executionTimestamp);
        if (executionTimestamp >= campaign.expiresAt) {
          expected = {
            name: "CampaignExpired",
            args: [campaign.id],
          };
        } else {
          issuedAt = executionTimestamp;
          deadline =
            issuedAt + 300n > campaign.expiresAt
              ? campaign.expiresAt
              : issuedAt + 300n;
          const signer =
            (activeWindowAttempts += 1) % 3 === 0
              ? pick(
                  rng,
                  claimants.filter(
                    (account) => account.address !== coupon.owner,
                  ),
                )
              : ownerSigner;
          const message = {
            deploymentId: fixture.deploymentId,
            couponId: coupon.id,
            merchant: campaign.merchant,
            issuedAt,
            deadline,
          };
          signature = await signer.signTypedData(
            domain,
            REDEEM_TYPES,
            message,
          );
          assert.equal(
            ethers.verifyTypedData(domain, REDEEM_TYPES, message, signature),
            signer.address,
          );
          if (signer.address !== coupon.owner) {
            expected = { name: "InvalidOwnerSignature", args: [] };
          }
        }
      }

      const pending = couponSystem
        .connect(merchantSigner)
        .getFunction("redeemCoupon")(
          coupon.id,
          issuedAt,
          deadline,
          signature,
        );
      const redeemedBefore = campaign.redeemedCount;
      const claimedBefore = campaign.claimedCount;

      if (expected) {
        stats.redemptionFailures += 1;
        countError(expected.name);
        await expectSequenceError(
          fixture,
          `redeem (${expected.name})`,
          pending,
          expected,
        );
        const storedCoupon = await couponSystem.getFunction("getCoupon")(
          coupon.id,
        );
        assert.equal(storedCoupon.redeemed, coupon.redeemed);
        const storedCampaign = await couponSystem.getFunction("getCampaign")(
          campaign.id,
        );
        assert.equal(storedCampaign.redeemedCount, redeemedBefore);
        assert.equal(storedCampaign.claimedCount, claimedBefore);
        return;
      }

      const receipt: ContractTransactionReceipt = await confirm(await pending);
      assert.ok(executionTimestamp !== null);
      const redeemedAt = await blockTimestamp(fixture, receipt);
      assert.equal(redeemedAt, executionTimestamp);
      const events = await eventsByName(
        couponSystem,
        receipt,
        "CouponRedeemed",
      );
      assert.equal(events.length, 1);
      assert.deepEqual(
        events[0].args.map(normalizeArg),
        [
          coupon.id,
          coupon.owner,
          campaign.merchant,
          campaign.id,
          redeemedAt,
        ].map(normalizeArg),
      );

      coupon.redeemed = true;
      coupon.redeemedAt = redeemedAt;
      coupon.redeemedBy = campaign.merchant;
      campaign.redeemedCount += 1n;
      stats.redemptions += 1;

      const storedCoupon = await couponSystem.getFunction("getCoupon")(coupon.id);
      assert.equal(storedCoupon.redeemed, true);
      assert.equal(storedCoupon.redeemedAt, redeemedAt);
      assert.equal(storedCoupon.redeemedBy, campaign.merchant);
      assert.equal(storedCoupon.owner, coupon.owner);
      const storedCampaign = await couponSystem.getFunction("getCampaign")(
        campaign.id,
      );
      assert.equal(storedCampaign.redeemedCount, redeemedBefore + 1n);
      assert.equal(storedCampaign.claimedCount, claimedBefore);
      assert.ok(
        storedCampaign.redeemedCount <= storedCampaign.claimedCount &&
          storedCampaign.claimedCount <= storedCampaign.totalSupply,
      );

      // A second submission of the same coupon is rejected deterministically.
      const replay: ExpectedError = {
        name: "CouponAlreadyRedeemed",
        args: [coupon.id],
      };
      stats.redemptionFailures += 1;
      countError(replay.name);
      await expectSequenceError(
        fixture,
        "redeem replay (CouponAlreadyRedeemed)",
        couponSystem
          .connect(merchantSigner)
          .getFunction("redeemCoupon")(
            coupon.id,
            issuedAt,
            deadline,
            signature,
          ),
        replay,
      );
      assert.equal(
        (
          await couponSystem.getFunction("getCampaign")(campaign.id)
        ).redeemedCount,
        campaign.redeemedCount,
      );
    };

    const statusOperation = async (): Promise<void> => {
      const merchant = pick(rng, merchants);
      const active = rng() < 0.5;
      const previous = merchantStatus.get(merchant.address) ?? false;
      const receipt = await setMerchant(couponSystem, merchant.address, active);
      const events = await eventsByName(
        couponSystem,
        receipt,
        "MerchantStatusChanged",
      );
      assert.equal(
        await couponSystem.getFunction("isMerchant")(merchant.address),
        active,
      );
      if (active === previous) {
        assert.equal(events.length, 0);
        stats.statusRepeats += 1;
      } else {
        assert.equal(events.length, 1);
        assert.deepEqual(
          events[0].args.map(normalizeArg),
          [merchant.address, active].map(normalizeArg),
        );
        merchantStatus.set(merchant.address, active);
        stats.statusChanges += 1;
      }
    };

    const timeOperation = async (): Promise<void> => {
      const seconds = randomInt(rng, 30, 240);
      await increaseTime(connection, seconds);
      stats.timeAdvances += 1;
    };

    for (let step = 0; step < STEPS; step += 1) {
      const roll = rng();
      if (roll < 0.22) {
        await createCampaignOperation();
      } else if (roll < 0.5) {
        await claimOperation();
      } else if (roll < 0.7) {
        await redeemOperation();
      } else if (roll < 0.78) {
        await statusOperation();
      } else if (roll < 0.88) {
        await timeOperation();
      } else {
        await claimOperation();
      }

      if ((step + 1) % INVARIANT_INTERVAL === 0) {
        await assertInvariants(fixture, models, step);
      }
    }
    await assertInvariants(fixture, models, STEPS);

    // Every (campaign, account) pair, not just the rotating sample.
    for (const campaign of campaigns.values()) {
      for (const account of claimants) {
        const claimedIds = userCoupons.get(account.address) ?? [];
        const expected = claimedIds.some(
          (id) => coupons.get(id.toString())?.campaignId === campaign.id,
        );
        assert.equal(
          await couponSystem.getFunction("hasClaimed")(
            campaign.id,
            account.address,
          ),
          expected,
          `hasClaimed(${campaign.id}, ${account.address}) must match getUserCouponIds`,
        );
      }
    }

    // Non-vacuity: the deterministic sequence really exercised each branch.
    assert.ok(stats.created >= 8, `only ${stats.created} campaigns created`);
    assert.ok(stats.createFailures >= 1, "no failed campaign creation");
    assert.ok(stats.claims >= 4, `only ${stats.claims} successful claims`);
    assert.ok(stats.redemptions >= 2, `only ${stats.redemptions} redemptions`);
    assert.ok(stats.timeAdvances >= 2, "no time advances");
    assert.ok(stats.statusChanges >= 1, "no merchant status change");
    for (const name of [
      "AlreadyClaimed",
      "SupplyExhausted",
      "CampaignExpired",
      "MerchantNotAuthorized",
      "CouponAlreadyRedeemed",
      "WrongMerchant",
      "InvalidOwnerSignature",
    ]) {
      assert.ok(
        (stats.errors.get(name) ?? 0) > 0,
        `the sequence never produced ${name}; counts: ${JSON.stringify(
          Object.fromEntries(stats.errors),
        )}`,
      );
    }
  });
});
