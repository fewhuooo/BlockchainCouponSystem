import assert from "node:assert/strict";
import { test } from "node:test";
import { network } from "hardhat";

test("CouponSystem can be deployed and queried on the local EVM", async () => {
  const connection = await network.create();
  try {
    const couponSystem = await connection.ethers.deployContract("CouponSystem");
    await couponSystem.waitForDeployment();

    const address = await couponSystem.getAddress();
    assert.notEqual(await connection.ethers.provider.getCode(address), "0x");
    assert.equal(await couponSystem.getFunction("VERSION")(), "0.1.0");
  } finally {
    await connection.close();
  }
});
