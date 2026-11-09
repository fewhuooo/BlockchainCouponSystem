// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {CouponSystem} from "../CouponSystem.sol";

/// @title CouponSystem factory probe
/// @notice Test-only factory that deploys CouponSystem from contract code. The
/// CouponSystem constructor must reject this call with UnsupportedAccount.
contract CouponSystemFactory {
    constructor(bytes32 deploymentId_) {
        new CouponSystem(deploymentId_);
    }
}

/// @title CouponSystem call probe
/// @notice Test-only helper compiled alongside the production contract; the deploy
/// script never deploys it. Every forward here proves the direct EOA guard runs
/// before the business checks of the forwarded entry point.
contract CouponSystemProbe {
    /// @notice Forwards a write through a contract account to prove the EOA guard.
    function setMerchantStatus(
        address system,
        address merchant,
        bool active
    ) external {
        CouponSystem(system).setMerchantStatus(merchant, active);
    }

    /// @notice Forwards a campaign creation through a contract account.
    function createCampaign(
        address system,
        string calldata name,
        uint256 faceValue,
        uint256 totalSupply,
        uint256 expiresAt
    ) external returns (uint256) {
        return
            CouponSystem(system).createCampaign(
                name,
                faceValue,
                totalSupply,
                expiresAt
            );
    }

    /// @notice Forwards a claim through a contract account.
    function claimCoupon(
        address system,
        uint256 campaignId
    ) external returns (uint256) {
        return CouponSystem(system).claimCoupon(campaignId);
    }

    /// @notice Forwards a redemption through a contract account.
    function redeemCoupon(
        address system,
        uint256 couponId,
        uint256 issuedAt,
        uint256 deadline,
        bytes calldata ownerSignature
    ) external {
        CouponSystem(system).redeemCoupon(
            couponId,
            issuedAt,
            deadline,
            ownerSignature
        );
    }

    function readIsMerchant(
        address system,
        address account
    ) external view returns (bool) {
        return CouponSystem(system).isMerchant(account);
    }

    function readAdmin(address system) external view returns (address) {
        return CouponSystem(system).admin();
    }

    function readDeploymentId(address system) external view returns (bytes32) {
        return CouponSystem(system).deploymentId();
    }

    function readVersion(address system) external view returns (string memory) {
        return CouponSystem(system).VERSION();
    }
}
