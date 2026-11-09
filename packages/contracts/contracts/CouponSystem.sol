// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";

/// @title Ethereum coupon system
/// @notice Coupon issuance and redemption. Only ordinary EOAs may deploy or write
/// directly; all read-only queries are unrestricted.
/// @dev Implements merchant management, fixed-term campaigns, non-transferable
/// coupons, owner-authorized redemption and cursor-paginated history queries.
contract CouponSystem is EIP712 {
    /// @dev Campaign names are limited to 1..120 UTF-8 bytes.
    uint256 private constant MIN_NAME_LENGTH = 1;
    uint256 private constant MAX_NAME_LENGTH = 120;
    /// @dev Inclusive lower and upper page size bounds for every list query.
    uint256 private constant MIN_PAGE_SIZE = 1;
    uint256 private constant MAX_PAGE_SIZE = 100;
    /// @dev A redemption authorization may span at most five minutes.
    uint256 private constant MAX_AUTHORIZATION_WINDOW = 300;
    /// @dev EIP-712 type of the coupon owner's redemption authorization.
    bytes32 private constant REDEEM_COUPON_TYPEHASH =
        keccak256(
            "RedeemCoupon(bytes32 deploymentId,uint256 couponId,address merchant,uint256 issuedAt,uint256 deadline)"
        );
    string public constant VERSION = "0.1.0";

    enum VerificationStatus {
        NotFound,
        Redeemable,
        Redeemed,
        Expired,
        MerchantDisabled,
        WrongMerchant
    }

    struct Campaign {
        uint256 id;
        address merchant;
        string name;
        uint256 faceValue;
        uint256 totalSupply;
        uint256 claimedCount;
        uint256 redeemedCount;
        uint256 expiresAt;
        uint256 createdAt;
    }

    struct Coupon {
        uint256 id;
        uint256 campaignId;
        address owner;
        uint256 claimedAt;
        bool redeemed;
        uint256 redeemedAt;
        address redeemedBy;
    }

    struct CouponVerification {
        VerificationStatus status;
        uint256 campaignId;
        address merchant;
        address owner;
        uint256 faceValue;
        uint256 expiresAt;
    }

    error UnauthorizedAdmin(address caller);
    error InvalidAddress();
    error UnsupportedAccount(address account);
    error InvalidDeploymentId();
    error MerchantNotAuthorized(address merchant);
    error InvalidName();
    error InvalidFaceValue();
    error InvalidTotalSupply();
    error InvalidExpiry(uint256 expiresAt);
    error CampaignNotFound(uint256 campaignId);
    error CampaignExpired(uint256 campaignId);
    error AlreadyClaimed(uint256 campaignId, address account);
    error SupplyExhausted(uint256 campaignId);
    error CouponNotFound(uint256 couponId);
    error WrongMerchant(uint256 couponId, address caller);
    error CouponAlreadyRedeemed(uint256 couponId);
    error InvalidAuthorizationWindow();
    error AuthorizationNotYetValid(uint256 issuedAt);
    error AuthorizationExpired(uint256 deadline);
    error InvalidOwnerSignature();
    error InvalidPageSize(uint256 size);
    error InvalidCursor(uint256 cursor, uint256 total);

    event MerchantStatusChanged(address indexed merchant, bool active);
    event CampaignCreated(
        uint256 indexed campaignId,
        address indexed merchant,
        string name,
        uint256 faceValue,
        uint256 totalSupply,
        uint256 expiresAt,
        uint256 createdAt
    );
    event CouponClaimed(
        uint256 indexed couponId,
        uint256 indexed campaignId,
        address indexed owner,
        uint256 claimedAt
    );
    event CouponRedeemed(
        uint256 indexed couponId,
        address indexed owner,
        address indexed merchant,
        uint256 campaignId,
        uint256 redeemedAt
    );

    /// @notice Account that deployed the contract; the only merchant administrator.
    address public immutable admin;
    /// @notice Non-zero instance identifier for the current deployment.
    bytes32 public immutable deploymentId;

    mapping(address => bool) private merchantStatus;

    // Campaign storage; records are append-only.
    mapping(uint256 => Campaign) private campaigns;
    uint256[] private allCampaignIds;
    mapping(address => uint256[]) private merchantCampaignIds;

    // Coupon storage; records are append-only and ownership never changes.
    mapping(uint256 => Coupon) private coupons;
    mapping(address => uint256[]) private userCouponIds;
    mapping(uint256 => mapping(address => bool)) private claimed;

    // IDs start at 1; zero always denotes a missing record.
    uint256 private nextCampaignId = 1;
    uint256 private nextCouponId = 1;

    constructor(
        bytes32 deploymentId_
    ) EIP712("BlockchainCouponSystem", "1") onlyDirectEoa {
        if (deploymentId_ == bytes32(0)) {
            revert InvalidDeploymentId();
        }

        admin = msg.sender;
        deploymentId = deploymentId_;
    }

    modifier onlyDirectEoa() {
        if (msg.sender != tx.origin || msg.sender.code.length > 0) {
            revert UnsupportedAccount(msg.sender);
        }
        _;
    }

    function isMerchant(address account) external view returns (bool) {
        return account != address(0) && merchantStatus[account];
    }

    function setMerchantStatus(
        address merchant,
        bool active
    ) external onlyDirectEoa {
        if (msg.sender != admin) {
            revert UnauthorizedAdmin(msg.sender);
        }
        if (merchant == address(0)) {
            revert InvalidAddress();
        }
        if (active && merchant.code.length > 0) {
            revert UnsupportedAccount(merchant);
        }

        if (merchantStatus[merchant] == active) {
            return;
        }

        merchantStatus[merchant] = active;
        emit MerchantStatusChanged(merchant, active);
    }

    /// @notice Creates a campaign owned by the calling merchant. Campaign terms are
    /// immutable once created; adjustments require a new campaign.
    /// @dev Checks run in the documented order: authorization, name, face value,
    /// supply, expiry. The new ID is observable from the CampaignCreated event.
    function createCampaign(
        string calldata name,
        uint256 faceValue,
        uint256 totalSupply,
        uint256 expiresAt
    ) external onlyDirectEoa returns (uint256 campaignId) {
        if (!merchantStatus[msg.sender]) {
            revert MerchantNotAuthorized(msg.sender);
        }

        uint256 nameLength = bytes(name).length;
        if (nameLength < MIN_NAME_LENGTH || nameLength > MAX_NAME_LENGTH) {
            revert InvalidName();
        }
        if (faceValue == 0) {
            revert InvalidFaceValue();
        }
        if (totalSupply == 0) {
            revert InvalidTotalSupply();
        }
        if (expiresAt <= block.timestamp) {
            revert InvalidExpiry(expiresAt);
        }

        campaignId = nextCampaignId;
        nextCampaignId = campaignId + 1;

        Campaign storage campaign = campaigns[campaignId];
        campaign.id = campaignId;
        campaign.merchant = msg.sender;
        campaign.name = name;
        campaign.faceValue = faceValue;
        campaign.totalSupply = totalSupply;
        campaign.expiresAt = expiresAt;
        campaign.createdAt = block.timestamp;

        allCampaignIds.push(campaignId);
        merchantCampaignIds[msg.sender].push(campaignId);

        emit CampaignCreated(
            campaignId,
            msg.sender,
            name,
            faceValue,
            totalSupply,
            expiresAt,
            block.timestamp
        );
    }

    /// @notice Claims one coupon from a campaign for the calling wallet.
    /// @dev Checks run in the documented order: campaign existence, merchant
    /// authorization, expiry, duplicate claim, remaining supply. Coupons are not
    /// transferable; the owner is fixed at claim time.
    function claimCoupon(
        uint256 campaignId
    ) external onlyDirectEoa returns (uint256 couponId) {
        Campaign storage campaign = campaigns[campaignId];
        if (campaign.id == 0) {
            revert CampaignNotFound(campaignId);
        }
        if (!merchantStatus[campaign.merchant]) {
            revert MerchantNotAuthorized(campaign.merchant);
        }
        if (block.timestamp >= campaign.expiresAt) {
            revert CampaignExpired(campaignId);
        }
        if (claimed[campaignId][msg.sender]) {
            revert AlreadyClaimed(campaignId, msg.sender);
        }
        if (campaign.claimedCount >= campaign.totalSupply) {
            revert SupplyExhausted(campaignId);
        }

        couponId = nextCouponId;
        nextCouponId = couponId + 1;

        Coupon storage coupon = coupons[couponId];
        coupon.id = couponId;
        coupon.campaignId = campaignId;
        coupon.owner = msg.sender;
        coupon.claimedAt = block.timestamp;

        campaign.claimedCount = campaign.claimedCount + 1;
        claimed[campaignId][msg.sender] = true;
        userCouponIds[msg.sender].push(couponId);

        emit CouponClaimed(couponId, campaignId, msg.sender, block.timestamp);
    }

    /// @notice Returns the full campaign record; reverts when it does not exist.
    function getCampaign(
        uint256 campaignId
    ) external view returns (Campaign memory) {
        Campaign memory campaign = campaigns[campaignId];
        if (campaign.id == 0) {
            revert CampaignNotFound(campaignId);
        }
        return campaign;
    }

    /// @notice Number of campaigns ever created, including expired and disabled ones.
    function getCampaignCount() external view returns (uint256) {
        return allCampaignIds.length;
    }

    /// @notice Returns the full coupon record; reverts when it does not exist.
    function getCoupon(uint256 couponId) external view returns (Coupon memory) {
        Coupon memory coupon = coupons[couponId];
        if (coupon.id == 0) {
            revert CouponNotFound(couponId);
        }
        return coupon;
    }

    /// @notice Tells whether `account` already claimed from `campaignId`. The claim
    /// record survives redemption. Existence is checked before the account itself.
    function hasClaimed(
        uint256 campaignId,
        address account
    ) external view returns (bool) {
        if (campaigns[campaignId].id == 0) {
            revert CampaignNotFound(campaignId);
        }
        if (account == address(0)) {
            revert InvalidAddress();
        }
        return claimed[campaignId][account];
    }

    /// @notice Ascending page over every campaign ID.
    function getCampaignIds(
        uint256 cursor,
        uint256 size
    )
        external
        view
        returns (uint256[] memory ids, uint256 nextCursor, uint256 total)
    {
        return _paginate(allCampaignIds, cursor, size);
    }

    /// @notice Ascending page over the campaign IDs created by one merchant.
    function getMerchantCampaignIds(
        address merchant,
        uint256 cursor,
        uint256 size
    )
        external
        view
        returns (uint256[] memory ids, uint256 nextCursor, uint256 total)
    {
        if (merchant == address(0)) {
            revert InvalidAddress();
        }
        return _paginate(merchantCampaignIds[merchant], cursor, size);
    }

    /// @notice Ascending page over the coupon IDs claimed by one wallet, including
    /// expired and already redeemed coupons.
    function getUserCouponIds(
        address owner,
        uint256 cursor,
        uint256 size
    )
        external
        view
        returns (uint256[] memory ids, uint256 nextCursor, uint256 total)
    {
        if (owner == address(0)) {
            revert InvalidAddress();
        }
        return _paginate(userCouponIds[owner], cursor, size);
    }

    /// @notice Pre-flight check for a merchant scanning a coupon. Never reverts on
    /// business state, including missing coupons; the signature is not inspected
    /// here, so Redeemable only means the coupon may proceed to authorization.
    /// @dev Statuses are resolved in the documented order: not found, wrong
    /// merchant, redeemed, merchant disabled, expired, redeemable. When the coupon
    /// exists its real campaign, merchant, owner, face value and expiry are
    /// returned even for a status other than Redeemable.
    function verifyCoupon(
        uint256 couponId,
        address merchant
    ) external view returns (CouponVerification memory verification) {
        Coupon storage coupon = coupons[couponId];
        if (coupon.id == 0) {
            return verification;
        }

        Campaign storage campaign = campaigns[coupon.campaignId];
        verification.campaignId = coupon.campaignId;
        verification.merchant = campaign.merchant;
        verification.owner = coupon.owner;
        verification.faceValue = campaign.faceValue;
        verification.expiresAt = campaign.expiresAt;

        if (merchant != campaign.merchant) {
            verification.status = VerificationStatus.WrongMerchant;
        } else if (coupon.redeemed) {
            verification.status = VerificationStatus.Redeemed;
        } else if (!merchantStatus[campaign.merchant]) {
            verification.status = VerificationStatus.MerchantDisabled;
        } else if (block.timestamp >= campaign.expiresAt) {
            verification.status = VerificationStatus.Expired;
        } else {
            verification.status = VerificationStatus.Redeemable;
        }
    }

    /// @notice Redeems a coupon with the owner's EIP-712 authorization. Only the
    /// campaign merchant may submit it; the merchant is always `msg.sender`.
    /// @dev Checks run in the documented order: coupon existence, merchant,
    /// redemption state, merchant authorization, campaign expiry, authorization
    /// window, window bounds, owner signature. The digest is rebuilt from this
    /// contract's chain, address, immutable deployment id and `msg.sender`, so
    /// caller-supplied identifiers cannot redirect it.
    function redeemCoupon(
        uint256 couponId,
        uint256 issuedAt,
        uint256 deadline,
        bytes calldata ownerSignature
    ) external onlyDirectEoa {
        Coupon storage coupon = coupons[couponId];
        if (coupon.id == 0) {
            revert CouponNotFound(couponId);
        }

        uint256 campaignId = coupon.campaignId;
        Campaign storage campaign = campaigns[campaignId];
        if (msg.sender != campaign.merchant) {
            revert WrongMerchant(couponId, msg.sender);
        }
        if (coupon.redeemed) {
            revert CouponAlreadyRedeemed(couponId);
        }
        if (!merchantStatus[campaign.merchant]) {
            revert MerchantNotAuthorized(campaign.merchant);
        }
        if (block.timestamp >= campaign.expiresAt) {
            revert CampaignExpired(campaignId);
        }
        if (
            issuedAt >= deadline ||
            deadline - issuedAt > MAX_AUTHORIZATION_WINDOW ||
            deadline > campaign.expiresAt
        ) {
            revert InvalidAuthorizationWindow();
        }
        if (issuedAt > block.timestamp) {
            revert AuthorizationNotYetValid(issuedAt);
        }
        if (block.timestamp >= deadline) {
            revert AuthorizationExpired(deadline);
        }

        bytes32 structHash = keccak256(
            abi.encode(
                REDEEM_COUPON_TYPEHASH,
                deploymentId,
                couponId,
                msg.sender,
                issuedAt,
                deadline
            )
        );
        (address recovered, ECDSA.RecoverError error, ) = ECDSA.tryRecover(
            _hashTypedDataV4(structHash),
            ownerSignature
        );
        if (error != ECDSA.RecoverError.NoError || recovered != coupon.owner) {
            revert InvalidOwnerSignature();
        }

        coupon.redeemed = true;
        coupon.redeemedAt = block.timestamp;
        coupon.redeemedBy = msg.sender;
        campaign.redeemedCount = campaign.redeemedCount + 1;

        emit CouponRedeemed(
            couponId,
            coupon.owner,
            msg.sender,
            campaignId,
            block.timestamp
        );
    }

    /// @dev Shared cursor pagination. Validates size before cursor and clamps the
    /// slice length first so `cursor + length` can never overflow.
    function _paginate(
        uint256[] storage list,
        uint256 cursor,
        uint256 size
    )
        private
        view
        returns (uint256[] memory ids, uint256 nextCursor, uint256 total)
    {
        if (size < MIN_PAGE_SIZE || size > MAX_PAGE_SIZE) {
            revert InvalidPageSize(size);
        }

        total = list.length;
        if (cursor > total) {
            revert InvalidCursor(cursor, total);
        }

        uint256 remaining = total - cursor;
        uint256 length = remaining < size ? remaining : size;
        ids = new uint256[](length);
        for (uint256 i = 0; i < length; i++) {
            ids[i] = list[cursor + i];
        }
        nextCursor = cursor + length;
    }
}
