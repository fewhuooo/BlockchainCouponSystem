import { randomBytes } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { artifacts, network } from "hardhat";
import {
  assertDeploymentNetwork,
  assertDeploymentReceipt,
  assertDeploymentRecord,
  buildDeploymentRecord,
  generateDeploymentId,
  verifyDeploymentInstance,
} from "./deployment-artifact.js";

const connection = await network.create();

try {
  // The chainId check below cannot tell `default`/`localNode` from `localhost`,
  // so the selected network name is the gate that keeps an accidental in-process
  // deployment out of the shared artifact.
  assertDeploymentNetwork(connection.networkName);

  const { ethers } = connection;
  const { chainId } = await ethers.provider.getNetwork();
  if (chainId !== 31337n) {
    throw new Error("This deployment script requires local chain 31337.");
  }

  const deploymentId = generateDeploymentId();
  const contract = await ethers.deployContract("CouponSystem", [deploymentId]);
  await contract.waitForDeployment();
  const address = await contract.getAddress();

  const transaction = contract.deploymentTransaction();
  if (!transaction) throw new Error("Deployment transaction is unavailable.");
  const receipt = await transaction.wait();
  assertDeploymentReceipt(receipt);
  if (
    receipt.contractAddress !== null &&
    receipt.contractAddress.toLowerCase() !== address.toLowerCase()
  ) {
    throw new Error(
      `Deployment receipt contract address ${receipt.contractAddress} does not match deployed contract ${address}.`,
    );
  }

  const { abi } = await artifacts.readArtifact("CouponSystem");
  const deployment = buildDeploymentRecord({
    chainId: Number(chainId),
    address,
    abi,
    transactionHash: receipt.hash,
    deploymentBlock: receipt.blockNumber,
    deploymentId,
    deploymentBlockHash: receipt.blockHash,
  });
  assertDeploymentRecord(deployment);
  await verifyDeploymentInstance(ethers.provider, deployment);

  const outputDirectory = new URL("../deployments/", import.meta.url);
  const outputPath = new URL("localhost.json", outputDirectory);
  const temporaryPath = new URL(
    `.localhost.json.${process.pid}.${randomBytes(8).toString("hex")}.tmp`,
    outputDirectory,
  );
  try {
    // Write the full document next to the target, then swap it in with a single
    // rename so a failure never leaves a truncated shared configuration behind.
    await mkdir(outputDirectory, { recursive: true });
    await writeFile(
      temporaryPath,
      `${JSON.stringify(deployment, null, 2)}\n`,
      "utf8",
    );
    await rename(temporaryPath, outputPath);
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Unable to write the deployment record to ${fileURLToPath(outputPath)}: ${message}`,
      { cause: error },
    );
  }

  console.log(`CouponSystem deployed to ${deployment.address}`);
  console.log(`Deployment ID: ${deployment.deploymentId}`);
  console.log(`Transaction: ${deployment.transactionHash}`);
  console.log("Shared frontend configuration: packages/contracts/deployments/localhost.json");
} finally {
  await connection.close();
}
