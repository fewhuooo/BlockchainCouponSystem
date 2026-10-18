import { mkdir, writeFile } from "node:fs/promises";
import { artifacts, network } from "hardhat";

const connection = await network.create();

try {
  const { ethers } = connection;
  const { chainId } = await ethers.provider.getNetwork();
  if (chainId !== 31337n) {
    throw new Error("This deployment script requires local chain 31337.");
  }

  const contract = await ethers.deployContract("CouponSystem");
  await contract.waitForDeployment();
  const transaction = contract.deploymentTransaction();
  if (!transaction) throw new Error("Deployment transaction is unavailable.");
  const receipt = await transaction.wait();
  if (!receipt || receipt.status !== 1) {
    throw new Error("Contract deployment was not confirmed successfully.");
  }

  const { abi } = await artifacts.readArtifact("CouponSystem");
  const deployment = {
    contractName: "CouponSystem",
    chainId: Number(chainId),
    address: await contract.getAddress(),
    abi,
    transactionHash: receipt.hash,
    deploymentBlock: receipt.blockNumber,
  };

  const outputDirectory = new URL("../deployments/", import.meta.url);
  await mkdir(outputDirectory, { recursive: true });
  await writeFile(
    new URL("localhost.json", outputDirectory),
    `${JSON.stringify(deployment, null, 2)}\n`,
    "utf8",
  );

  console.log(`CouponSystem deployed to ${deployment.address}`);
  console.log(`Transaction: ${deployment.transactionHash}`);
  console.log("Shared frontend configuration: packages/contracts/deployments/localhost.json");
} finally {
  await connection.close();
}
