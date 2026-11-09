import assert from "node:assert/strict";
import { test } from "node:test";
import type { Contract, ContractTransactionReceipt } from "ethers";
import {
  confirm,
  eventsByName,
  expectCustomError,
  latestBlockTimestamp,
  normalizeArg,
  setMerchant,
  withSystem,
} from "./helpers.js";

async function merchantStatusEvents(
  contract: Contract,
  receipt: ContractTransactionReceipt,
): Promise<{ args: readonly unknown[] }[]> {
  return eventsByName(contract, receipt, "MerchantStatusChanged");
}

test("CouponSystem can be deployed and queried on the local EVM", async () => {
  await withSystem(async ({ ethers, couponSystem, deploymentId, signers }) => {
    const [admin, merchant] = signers;

    const address = await couponSystem.getAddress();
    assert.notEqual(await ethers.provider.getCode(address), "0x");
    assert.equal(await couponSystem.getFunction("VERSION")(), "0.1.0");
    assert.equal(await couponSystem.getFunction("admin")(), admin.address);
    assert.equal(
      await couponSystem.getFunction("deploymentId")(),
      deploymentId,
    );
    assert.equal(
      await couponSystem.getFunction("isMerchant")(merchant.address),
      false,
    );
    assert.equal(
      await couponSystem.getFunction("isMerchant")(ethers.ZeroAddress),
      false,
    );
  });
});

test("deployment rejects a zero deployment identifier", async () => {
  await withSystem(async ({ ethers }) => {
    const factory = await ethers.getContractFactory("CouponSystem");
    await expectCustomError(
      ethers.deployContract("CouponSystem", [ethers.ZeroHash]),
      factory.interface,
      "InvalidDeploymentId",
    );
  });
});

test("a factory constructor is rejected as an unsupported account", async () => {
  await withSystem(async ({ ethers, couponSystem, deploymentId, signers }) => {
    const [admin] = signers;

    const expectedAddress = ethers.getCreateAddress({
      from: admin.address,
      nonce: await admin.getNonce(),
    });
    await expectCustomError(
      ethers.deployContract("CouponSystemFactory", [deploymentId]),
      couponSystem.interface,
      "UnsupportedAccount",
      [expectedAddress],
    );

    const nextExpectedAddress = ethers.getCreateAddress({
      from: admin.address,
      nonce: await admin.getNonce(),
    });
    await expectCustomError(
      ethers.deployContract("CouponSystemFactory", [ethers.ZeroHash]),
      couponSystem.interface,
      "UnsupportedAccount",
      [nextExpectedAddress],
    );
  });
});

test("a contract call is rejected before the admin check", async () => {
  await withSystem(async ({ ethers, couponSystem, signers }) => {
    const [admin, other] = signers;
    const probe = await ethers.deployContract("CouponSystemProbe");
    await probe.waitForDeployment();

    const probeAddress = await probe.getAddress();
    // `other` is not the admin; the EOA guard must still win over UnauthorizedAdmin.
    await expectCustomError(
      probe
        .connect(other)
        .getFunction("setMerchantStatus")(
          await couponSystem.getAddress(),
          admin.address,
          true,
        ),
      couponSystem.interface,
      "UnsupportedAccount",
      [probeAddress],
    );
  });
});

test("read-only calls succeed through a contract", async () => {
  await withSystem(async ({ ethers, couponSystem, deploymentId, signers }) => {
    const [admin, other] = signers;
    const probe = await ethers.deployContract("CouponSystemProbe");
    await probe.waitForDeployment();

    const systemAddress = await couponSystem.getAddress();
    assert.equal(
      await probe.getFunction("readVersion")(systemAddress),
      "0.1.0",
    );
    assert.equal(
      await probe.getFunction("readAdmin")(systemAddress),
      admin.address,
    );
    assert.equal(
      await probe.getFunction("readDeploymentId")(systemAddress),
      deploymentId,
    );
    assert.equal(
      await probe.getFunction("readIsMerchant")(systemAddress, other.address),
      false,
    );
  });
});

test("only the admin can change merchant status", async () => {
  await withSystem(async ({ couponSystem, signers }) => {
    const [admin, other] = signers;

    await expectCustomError(
      couponSystem
        .connect(other)
        .getFunction("setMerchantStatus")(admin.address, true),
      couponSystem.interface,
      "UnauthorizedAdmin",
      [other.address],
    );
  });
});

test("a zero merchant address is rejected", async () => {
  await withSystem(async ({ ethers, couponSystem }) => {
    await expectCustomError(
      couponSystem.getFunction("setMerchantStatus")(
        ethers.ZeroAddress,
        true,
      ),
      couponSystem.interface,
      "InvalidAddress",
    );
  });
});

test("authorizing a contract account is rejected", async () => {
  await withSystem(async ({ ethers, couponSystem }) => {
    const probe = await ethers.deployContract("CouponSystemProbe");
    await probe.waitForDeployment();

    const probeAddress = await probe.getAddress();
    await expectCustomError(
      couponSystem.getFunction("setMerchantStatus")(probeAddress, true),
      couponSystem.interface,
      "UnsupportedAccount",
      [probeAddress],
    );
    assert.equal(
      await couponSystem.getFunction("isMerchant")(probeAddress),
      false,
    );
  });
});

test("disabling a contract account does not check its code", async () => {
  await withSystem(async ({ ethers, couponSystem }) => {
    const probe = await ethers.deployContract("CouponSystemProbe");
    await probe.waitForDeployment();

    const probeAddress = await probe.getAddress();
    const receipt = await confirm(
      await couponSystem.getFunction("setMerchantStatus")(probeAddress, false),
    );
    assert.equal(
      await couponSystem.getFunction("isMerchant")(probeAddress),
      false,
    );
    assert.equal((await merchantStatusEvents(couponSystem, receipt)).length, 0);
  });
});

test("an ordinary EOA admin can authorize, disable and restore a merchant", async () => {
  await withSystem(async ({ couponSystem, signers }) => {
    const [, , merchant] = signers;

    const authorizeReceipt = await confirm(
      await couponSystem.getFunction("setMerchantStatus")(
        merchant.address,
        true,
      ),
    );
    const authorizeEvents = await merchantStatusEvents(
      couponSystem,
      authorizeReceipt,
    );
    assert.equal(authorizeEvents.length, 1);
    assert.deepEqual(
      authorizeEvents[0].args.map(normalizeArg),
      [merchant.address, true].map(normalizeArg),
    );
    assert.equal(
      await couponSystem.getFunction("isMerchant")(merchant.address),
      true,
    );

    const disableReceipt = await confirm(
      await couponSystem.getFunction("setMerchantStatus")(
        merchant.address,
        false,
      ),
    );
    const disableEvents = await merchantStatusEvents(
      couponSystem,
      disableReceipt,
    );
    assert.equal(disableEvents.length, 1);
    assert.deepEqual(
      disableEvents[0].args.map(normalizeArg),
      [merchant.address, false].map(normalizeArg),
    );
    assert.equal(
      await couponSystem.getFunction("isMerchant")(merchant.address),
      false,
    );

    const restoreReceipt = await confirm(
      await couponSystem.getFunction("setMerchantStatus")(
        merchant.address,
        true,
      ),
    );
    const restoreEvents = await merchantStatusEvents(
      couponSystem,
      restoreReceipt,
    );
    assert.equal(restoreEvents.length, 1);
    assert.deepEqual(
      restoreEvents[0].args.map(normalizeArg),
      [merchant.address, true].map(normalizeArg),
    );
    assert.equal(
      await couponSystem.getFunction("isMerchant")(merchant.address),
      true,
    );
  });
});

test("an ordinary EOA can call setMerchantStatus directly", async () => {
  await withSystem(async ({ couponSystem, signers }) => {
    const [admin] = signers;

    const receipt = await confirm(
      await couponSystem.getFunction("setMerchantStatus")(admin.address, true),
    );
    assert.equal((await merchantStatusEvents(couponSystem, receipt)).length, 1);
    assert.equal(
      await couponSystem.getFunction("isMerchant")(admin.address),
      true,
    );
  });
});

test("repeating the same merchant status succeeds without an event", async () => {
  await withSystem(async ({ couponSystem, signers }) => {
    const [, , merchant] = signers;

    await confirm(
      await couponSystem.getFunction("setMerchantStatus")(
        merchant.address,
        true,
      ),
    );
    const repeatedAuthorize = await confirm(
      await couponSystem.getFunction("setMerchantStatus")(
        merchant.address,
        true,
      ),
    );
    assert.equal(
      (await merchantStatusEvents(couponSystem, repeatedAuthorize)).length,
      0,
    );
    assert.equal(
      await couponSystem.getFunction("isMerchant")(merchant.address),
      true,
    );

    await confirm(
      await couponSystem.getFunction("setMerchantStatus")(
        merchant.address,
        false,
      ),
    );
    const repeatedDisable = await confirm(
      await couponSystem.getFunction("setMerchantStatus")(
        merchant.address,
        false,
      ),
    );
    assert.equal(
      (await merchantStatusEvents(couponSystem, repeatedDisable)).length,
      0,
    );
    assert.equal(
      await couponSystem.getFunction("isMerchant")(merchant.address),
      false,
    );
  });
});

test("a non-admin is rejected before the zero merchant address", async () => {
  await withSystem(async ({ ethers, couponSystem, signers }) => {
    const [, other] = signers;

    // Both faults hold: `other` is not the admin and the target is zero.
    await expectCustomError(
      couponSystem
        .connect(other)
        .getFunction("setMerchantStatus")(ethers.ZeroAddress, true),
      couponSystem.interface,
      "UnauthorizedAdmin",
      [other.address],
    );

    // The admin gets the zero-address error on the very same input, proving the
    // non-admin case really short-circuited on the permission check.
    await expectCustomError(
      couponSystem
        .getFunction("setMerchantStatus")(ethers.ZeroAddress, true),
      couponSystem.interface,
      "InvalidAddress",
    );
  });
});

test("disabling an authorized merchant succeeds after code is injected", async () => {
  await withSystem(async ({ connection, couponSystem, signers }) => {
    const [, merchant] = signers;
    await setMerchant(couponSystem, merchant.address, true);
    assert.equal(
      await connection.ethers.provider.getCode(merchant.address),
      "0x",
    );

    await connection.ethers.provider.send("hardhat_setCode", [
      merchant.address,
      "0x6001",
    ]);
    assert.equal(
      await connection.ethers.provider.getCode(merchant.address),
      "0x6001",
    );

    // Disabling is never blocked by the target's code, per the documented rule.
    const receipt = await confirm(
      await couponSystem.getFunction("setMerchantStatus")(
        merchant.address,
        false,
      ),
    );
    const events = await merchantStatusEvents(couponSystem, receipt);
    assert.equal(events.length, 1);
    assert.deepEqual(
      events[0].args.map(normalizeArg),
      [merchant.address, false].map(normalizeArg),
    );
    assert.equal(
      await couponSystem.getFunction("isMerchant")(merchant.address),
      false,
    );

    // Re-authorizing the same code-carrying account is still refused.
    await expectCustomError(
      couponSystem.getFunction("setMerchantStatus")(merchant.address, true),
      couponSystem.interface,
      "UnsupportedAccount",
      [merchant.address],
    );
    assert.equal(
      await couponSystem.getFunction("isMerchant")(merchant.address),
      false,
    );
  });
});

test("an EOA carrying delegated code is rejected on every write path", async () => {
  await withSystem(async (fixture) => {
    const { ethers, connection, couponSystem, signers } = fixture;
    const [, merchant, owner, delegated] = signers;
    await setMerchant(couponSystem, merchant.address, true);

    const expiresAt = (await latestBlockTimestamp(connection)) + 3600n;
    const createReceipt = await confirm(
      await couponSystem
        .connect(merchant)
        .getFunction("createCampaign")("Delegated guard", 1000n, 10n, expiresAt),
    );
    const createEvents = await eventsByName(
      couponSystem,
      createReceipt,
      "CampaignCreated",
    );
    assert.equal(createEvents.length, 1);
    const campaignId = createEvents[0].args[0] as bigint;

    const claimReceipt = await confirm(
      await couponSystem.connect(owner).getFunction("claimCoupon")(campaignId),
    );
    const claimEvents = await eventsByName(
      couponSystem,
      claimReceipt,
      "CouponClaimed",
    );
    assert.equal(claimEvents.length, 1);
    const couponId = claimEvents[0].args[0] as bigint;

    // EIP-7702-style: the account still signs its own transactions
    // (msg.sender == tx.origin) but now carries code.
    await connection.ethers.provider.send("hardhat_setCode", [
      delegated.address,
      "0x6001",
    ]);
    assert.equal(
      await connection.ethers.provider.getCode(delegated.address),
      "0x6001",
    );

    const delegatedContract = couponSystem.connect(delegated);
    await expectCustomError(
      delegatedContract
        .getFunction("setMerchantStatus")(merchant.address, true),
      couponSystem.interface,
      "UnsupportedAccount",
      [delegated.address],
    );
    await expectCustomError(
      delegatedContract
        .getFunction("createCampaign")("Delegated", 1000n, 10n, expiresAt),
      couponSystem.interface,
      "UnsupportedAccount",
      [delegated.address],
    );
    await expectCustomError(
      delegatedContract.getFunction("claimCoupon")(campaignId),
      couponSystem.interface,
      "UnsupportedAccount",
      [delegated.address],
    );
    await expectCustomError(
      delegatedContract.getFunction("redeemCoupon")(couponId, 0n, 0n, "0x"),
      couponSystem.interface,
      "UnsupportedAccount",
      [delegated.address],
    );
    await expectCustomError(
      ethers.deployContract("CouponSystem", [fixture.deploymentId], delegated),
      couponSystem.interface,
      "UnsupportedAccount",
      [delegated.address],
    );

    // The rejected writes left every business record untouched.
    assert.equal(await couponSystem.getFunction("getCampaignCount")(), 1n);
    assert.equal(
      (await couponSystem.getFunction("getCampaign")(campaignId)).claimedCount,
      1n,
    );
    assert.equal(
      (await couponSystem.getFunction("getCoupon")(couponId)).redeemed,
      false,
    );
    assert.equal(
      await couponSystem.getFunction("isMerchant")(delegated.address),
      false,
    );
  });
});
