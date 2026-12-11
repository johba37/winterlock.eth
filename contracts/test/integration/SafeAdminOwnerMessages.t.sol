// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {ISafe} from "safe-v1.5.0/interfaces/ISafe.sol";
import {SignMessageLib as SignMessageLibV141} from "safe-v1.4.1/libraries/SignMessageLib.sol";
import {SignMessageLib as SignMessageLibV150} from "safe-v1.5.0/libraries/SignMessageLib.sol";

import {IAdminOwner} from "../../src/safe/IAdminOwner.sol";
import {AdminOwnerDeployment} from "../../script/DeployAdminOwner.s.sol";
import {WotsKey} from "../utils/WotsSigner.sol";
import {StatelessKey, StatelessSigner} from "../utils/StatelessSigner.sol";
import {StatelessSignerF} from "../utils/StatelessSignerF.sol";
import {SafeHarness, SafeRelease, SafeTx, OwnerSignature, IERC1271} from "../utils/SafeHarness.sol";
import {AdminOwnerBase} from "../utils/AdminOwnerHarness.sol";

/// Permit2's two ways to spend a permit, as deployed (test/fixtures/permit2.json)
interface IPermit2 {
    struct TokenPermissions {
        address token;
        uint256 amount;
    }

    struct PermitTransferFrom {
        TokenPermissions permitted;
        uint256 nonce;
        uint256 deadline;
    }

    struct SignatureTransferDetails {
        address to;
        uint256 requestedAmount;
    }

    struct PermitDetails {
        address token;
        uint160 amount;
        uint48 expiration;
        uint48 nonce;
    }

    struct PermitSingle {
        PermitDetails details;
        address spender;
        uint256 sigDeadline;
    }

    function DOMAIN_SEPARATOR() external view returns (bytes32);

    function permitTransferFrom(
        PermitTransferFrom calldata permit,
        SignatureTransferDetails calldata transferDetails,
        address owner,
        bytes calldata signature
    ) external;

    function permit(address owner, PermitSingle calldata permitSingle, bytes calldata signature) external;

    function transferFrom(address from, address to, uint160 amount, address token) external;

    function allowance(address user, address token, address spender)
        external
        view
        returns (uint160 amount, uint48 expiration, uint48 nonce);
}

/// EIP-1271 as Safe up to v1.4.1 asks an owner contract: the 66 bytes Safe hashes
interface ILegacyERC1271 {
    function isValidSignature(bytes calldata data, bytes calldata signature) external view returns (bytes4);
}

/// A dapp's on-chain check of a Safe message, Safe.isValidSignature(bytes32, bytes) (answered by the fallback
/// handler), and its gas. Not a view, so that Forge runs each call to it as a transaction of its own: everything it
/// touches is cold. A revert counts as invalid.
contract AppCheck {
    function check(address safe, bytes32 hash, bytes calldata sig) external returns (bool valid, uint256 used) {
        used = gasleft();
        (bool ok, bytes memory ret) = safe.staticcall(abi.encodeCall(IERC1271.isValidSignature, (hash, sig)));
        used -= gasleft();
        valid = ok && ret.length == 32 && bytes4(bytes32(ret)) == IERC1271.isValidSignature.selector;
    }
}

contract TestToken is ERC20 {
    constructor(address holder) ERC20("Test token", "TST") {
        _mint(holder, 1_000 ether);
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// An EIP-2612 token as OpenZeppelin builds it: permit checks the signature with ECDSA.recover only
contract PermitToken is ERC20Permit {
    constructor(address holder) ERC20("Permit token", "PRM") ERC20Permit("Permit token") {
        _mint(holder, 1_000 ether);
    }
}

/// Issue #37: what dapps do with a Safe message that a device's key signed under AdminOwner, on Safe v1.4.1 and
/// v1.5.0, with the real verifiers. The extension answers personal_sign and eth_signTypedData_v4 for a 1-of-1 Safe
/// with the message kind of signature, [2][slot][safe][keccak256(message)][the slot key's signature]
/// (app/src/lib/dapp-ext.ts). Covered:
/// - sign-in with Ethereum (EIP-4361): an eth_call to the Safe's isValidSignature with the EIP-191 hash;
/// - Permit2, the code deployed on mainnet (both its signature transfer and its allowance permit): it checks a
///   contract owner with EIP-1271, then moves tokens;
/// - EIP-2612 as OpenZeppelin's ERC20Permit builds it: ECDSA.recover only, so no Safe can permit there;
/// - the on-chain route: a Safe transaction delegatecalls SignMessageLib, then the empty signature, and AdminOwner's
///   approved kind (128 bytes, for dapps that refuse an empty one), count;
/// - the sizes against the Transaction Service's cap, and the gas of each check;
/// - after the freeze (EIP-8425: no ecRecover), the same answers.
/// A 1-of-1 Safe (member 0) and a 2-of-3 team Safe (members 0, 1, 2). Each member is an AdminOwner whose admin key set
/// slot 1 to its device's key (operation 1). SignMessageLib is compiled from each release's source by the project's
/// compiler (setup.sh builds no SignMessageLib artifact with the release settings), so its gas may differ slightly
/// from the release build's.
abstract contract SafeAdminOwnerMessagesTest is AdminOwnerBase {
    using SafeHarness for ISafe;

    address internal constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    bytes32 internal constant PERMIT2_CODEHASH = 0xc67d1657868aa5146eaf24fb879fb1fdec3d2d493b3683a61c9c2f4fb2851131;
    bytes32 internal constant TOKEN_PERMISSIONS_TYPEHASH = keccak256("TokenPermissions(address token,uint256 amount)");
    bytes32 internal constant PERMIT_TRANSFER_FROM_TYPEHASH = keccak256(
        "PermitTransferFrom(TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline)TokenPermissions(address token,uint256 amount)"
    );
    bytes32 internal constant PERMIT_DETAILS_TYPEHASH =
        keccak256("PermitDetails(address token,uint160 amount,uint48 expiration,uint48 nonce)");
    bytes32 internal constant PERMIT_SINGLE_TYPEHASH = keccak256(
        "PermitSingle(PermitDetails details,address spender,uint256 sigDeadline)PermitDetails(address token,uint160 amount,uint48 expiration,uint48 nonce)"
    );
    bytes4 internal constant INVALID_NONCE = bytes4(keccak256("InvalidNonce()"));
    bytes4 internal constant INVALID_AMOUNT = bytes4(keccak256("InvalidAmount(uint256)"));
    bytes4 internal constant INVALID_SIGNATURE = bytes4(keccak256("InvalidSignature()"));
    /// The Transaction Service's cap on one owner's message signature, the whole entry (SIGNATURE_LENGTH;
    /// docs/notes/safe-messages.md)
    uint256 internal constant SERVICE_CAP = 5000;
    /// The slot the device's key sits in, and the admin operation that set it
    uint256 internal constant SLOT = 1;
    uint256 internal constant SETTING = 1;

    SafeRelease internal rel;
    address internal signMessageLib;
    AppCheck internal app;
    IPermit2 internal permit2 = IPermit2(PERMIT2);
    /// LeanSphincsFVerifier, called raw: key | digest | signature
    address internal verifier;
    StatelessKey[3] internal adminSks;
    StatelessKey[3] internal deviceSks;
    IAdminOwner[3] internal owners;
    ISafe internal safe; // 1-of-1: member 0
    ISafe internal team; // 2-of-3: members 0, 1, 2 (set up by _setUpTeam)
    address internal spender = makeAddr("spender");
    address internal recipient = makeAddr("recipient");

    function _version() internal pure virtual returns (string memory);

    function _deploySignMessageLib() internal virtual returns (address);

    function setUp() public {
        rel = SafeHarness.deployRelease(_version());
        _deployShared();
        verifier = AdminOwnerDeployment.deployKeyVerifierF();
        signMessageLib = _deploySignMessageLib();
        app = new AppCheck();
        bytes memory code = vm.parseJsonBytes(vm.readFile("test/fixtures/permit2.json"), ".code");
        assertEq(keccak256(code), PERMIT2_CODEHASH, "Permit2's code");
        vm.etch(PERMIT2, code);
        _setUpMember(0);
        address[] memory list = new address[](1);
        list[0] = address(owners[0]);
        safe = SafeHarness.createSafe(rel, list, 1, 0);
        vm.deal(address(safe), 10 ether);
    }

    // --- members and Safes ---

    function _label(string memory what, uint256 i) internal pure returns (string memory) {
        return string.concat("messages: ", what, " ", vm.toString(i));
    }

    /// Member i: an AdminOwner whose admin key sets slot 1 to the device's key, as operation 1
    function _setUpMember(uint256 i) internal {
        adminSks[i] = StatelessSignerF.testKey(_label("admin", i));
        deviceSks[i] = StatelessSignerF.testKey(_label("device", i));
        owners[i] = _deployOwner(verifier, StatelessSigner.publicKey(adminSks[i]));
        bytes32 key = StatelessSigner.publicKey(deviceSks[i]);
        bytes memory sig =
            StatelessSigner.sign(adminSks[i], _slotDigest(owners[i], 1, SLOT, address(0), 0, verifier, key));
        owners[i].setSlot(SLOT, address(0), 0, verifier, key, sig);
    }

    function _setUpTeam() internal {
        _setUpMember(1);
        _setUpMember(2);
        address[] memory list = new address[](3);
        for (uint256 i; i < 3; ++i) {
            list[i] = address(owners[i]);
        }
        team = SafeHarness.createSafe(rel, list, 2, 1);
        vm.deal(address(team), 10 ether);
    }

    /// Member i's message signature of what the fallback handler checks when a dapp asks Safe `s` about `appHash`:
    /// what the extension gives a dapp, as one owner's part
    function _memberSig(uint256 i, ISafe s, bytes32 appHash) internal view returns (OwnerSignature memory) {
        bytes32 msgHash = SafeHarness.messageHash(appHash);
        bytes32 smh = _safeMessageHash(address(s), msgHash);
        bytes memory keySig =
            StatelessSigner.sign(deviceSks[i], _messageDigest(owners[i], address(s), SLOT, SETTING, smh));
        return SafeHarness.contractSig(address(owners[i]), _messageSig(SLOT, address(s), msgHash, keySig));
    }

    /// The 1-of-1 Safe's signature of `appHash`, as the extension returns it
    function _safeSig(bytes32 appHash) internal view returns (bytes memory) {
        OwnerSignature[] memory one = new OwnerSignature[](1);
        one[0] = _memberSig(0, safe, appHash);
        return SafeHarness.pack(one);
    }

    /// The team's signature of `appHash` by members a and b
    function _teamSig(bytes32 appHash, uint256 a, uint256 b) internal view returns (bytes memory) {
        return SafeHarness.pack(_memberSig(a, team, appHash), _memberSig(b, team, appHash));
    }

    function _check(ISafe s, bytes32 appHash, bytes memory sig) internal returns (bool valid) {
        (valid,) = app.check(address(s), appHash, sig);
    }

    /// A sign-in with Ethereum message (EIP-4361) for `who`, hashed as personal_sign hashes it (EIP-191)
    function _siweHash(address who, string memory nonce) internal view returns (bytes32) {
        string memory siwe = string.concat(
            "app.example wants you to sign in with your Ethereum account:\n",
            vm.toString(who),
            "\n\nSign in to the app.\n\nURI: https://app.example\nVersion: 1\nChain ID: ",
            vm.toString(block.chainid),
            "\nNonce: ",
            nonce,
            "\nIssued At: 2026-12-09T12:00:00Z"
        );
        return MessageHashUtils.toEthSignedMessageHash(bytes(siwe));
    }

    // --- Permit2's typed data ---

    function _transferPermit(address token, uint256 amount, uint256 nonce)
        internal
        view
        returns (IPermit2.PermitTransferFrom memory)
    {
        return IPermit2.PermitTransferFrom(IPermit2.TokenPermissions(token, amount), nonce, block.timestamp + 1 hours);
    }

    /// What a dapp asks the wallet to sign for a signature transfer to `who` (the spender is msg.sender)
    function _transferDigest(IPermit2.PermitTransferFrom memory p, address who) internal view returns (bytes32) {
        bytes32 tokenPermissions =
            keccak256(abi.encode(TOKEN_PERMISSIONS_TYPEHASH, p.permitted.token, p.permitted.amount));
        bytes32 structHash =
            keccak256(abi.encode(PERMIT_TRANSFER_FROM_TYPEHASH, tokenPermissions, who, p.nonce, p.deadline));
        return MessageHashUtils.toTypedDataHash(permit2.DOMAIN_SEPARATOR(), structHash);
    }

    function _singlePermit(address token, uint160 amount, uint48 nonce)
        internal
        view
        returns (IPermit2.PermitSingle memory)
    {
        // forge-lint: disable-next-line(unsafe-typecast)
        uint48 expiration = uint48(block.timestamp + 30 days);
        return IPermit2.PermitSingle(
            IPermit2.PermitDetails(token, amount, expiration, nonce), spender, block.timestamp + 1 hours
        );
    }

    function _singleDigest(IPermit2.PermitSingle memory p) internal view returns (bytes32) {
        bytes32 details = keccak256(abi.encode(PERMIT_DETAILS_TYPEHASH, p.details));
        bytes32 structHash = keccak256(abi.encode(PERMIT_SINGLE_TYPEHASH, details, p.spender, p.sigDeadline));
        return MessageHashUtils.toTypedDataHash(permit2.DOMAIN_SEPARATOR(), structHash);
    }

    /// A token the Safe holds, with Permit2 approved for all of it (an ordinary Safe transaction, which
    /// SafeAdminOwner.t.sol covers; here set directly)
    function _tokenOf(address holder) internal returns (TestToken token) {
        token = new TestToken(holder);
        vm.prank(holder);
        token.approve(PERMIT2, type(uint256).max);
        token.mint(recipient, 1); // steady state for the measurements: the recipient's balance is nonzero
    }

    /// permitTransferFrom calldata: `amount` of the permit to the recipient
    function _transferCall(IPermit2.PermitTransferFrom memory p, uint256 amount, address owner, bytes memory sig)
        internal
        view
        returns (bytes memory)
    {
        return abi.encodeCall(
            IPermit2.permitTransferFrom, (p, IPermit2.SignatureTransferDetails(recipient, amount), owner, sig)
        );
    }

    // --- the on-chain route ---

    /// Member i's tree for Safe `s` (one-time keys from nonce 0), enrolled by its device's key
    function _enrol(uint256 i, ISafe s) internal returns (WotsKey memory tree) {
        tree = _tree(owners[i], _label("device", i), address(s), SLOT, SETTING, 0, H);
        bytes32 digest = _treeDigest(owners[i], address(s), SLOT, SETTING, tree.root, H, 0);
        owners[i].enroll(address(s), SLOT, tree.root, H, 0, StatelessSigner.sign(deviceSks[i], digest));
    }

    /// The Safe transaction that approves `appHash` on-chain, as Safe's app and protocol-kit build it: a delegatecall
    /// to SignMessageLib.signMessage with the 32-byte app hash as the message. SignMessageLib then sets
    /// signedMessages[SafeMessage hash], the hash the fallback handler computes for isValidSignature(appHash, ...).
    function _approvalTx(bytes32 appHash, uint256 nonce) internal view returns (SafeTx memory t) {
        t = SafeHarness.call(signMessageLib, abi.encodeWithSignature("signMessage(bytes)", abi.encode(appHash)), nonce);
        t.operation = 1; // delegatecall
    }

    /// execTransaction calldata of the 1-of-1 Safe's approval of `appHash`, signed with member 0's one-time key
    function _approvalCall(WotsKey memory tree, bytes32 appHash) internal view returns (bytes memory) {
        SafeTx memory t = _approvalTx(appHash, safe.nonce());
        OwnerSignature[] memory one = new OwnerSignature[](1);
        one[0] = SafeHarness.contractSig(address(owners[0]), _txSig(tree, 0, 0, SLOT, address(safe), t, safe.hash(t)));
        return SafeHarness.execCalldata(t, SafeHarness.pack(one));
    }

    /// Member 0's approved kind for `appHash` on the 1-of-1 Safe: [3][0][safe][keccak256(message)]
    function _approvedSafeSig(bytes32 appHash) internal view returns (bytes memory) {
        OwnerSignature[] memory one = new OwnerSignature[](1);
        one[0] =
            SafeHarness.contractSig(address(owners[0]), _approvedSig(address(safe), SafeHarness.messageHash(appHash)));
        return SafeHarness.pack(one);
    }

    function _send(address to, bytes memory cd) internal returns (bool ok) {
        (ok,) = to.call(cd);
    }

    /// Sends `cd` to Permit2 from `from`; it must fail. Its revert data: Permit2's error, or none where the Safe
    /// refused the signature (the owner reverts without data, and Safe and Permit2 pass that on)
    function _refusal(address from, bytes memory cd) internal returns (bytes memory data) {
        bool ok;
        vm.prank(from);
        (ok, data) = PERMIT2.call(cd);
        assertFalse(ok, "Permit2 took it");
    }

    /// Sends `cd` to `to` as a transaction of its own (Forge's isolate mode) and returns its gas; it must succeed
    function _gas(address to, bytes memory cd) internal returns (uint256) {
        assertTrue(_send(to, cd), "measured transaction failed");
        return vm.lastCallGas().gasTotalUsed;
    }

    /// EIP-8425 (Draft): a call to the ecRecover precompile succeeds and returns nothing (as in SafeAdminOwner.t.sol)
    function _freeze() internal {
        vm.mockCall(address(1), bytes(""), bytes(""));
        bytes32 m = keccak256("m");
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(0xA11CE, m);
        assertEq(ecrecover(m, v, r, s), address(0), "ecRecover recovers nobody");
    }

    // --- sign-in with Ethereum ---

    /// The dapp's eth_call of isValidSignature with the EIP-191 hash accepts the 1-of-1 Safe's signature, and the
    /// team's with any two members; it refuses a changed message, one member of the team, and the 1-of-1 Safe's
    /// signature for the team.
    function test_signIn() public {
        bytes32 h = _siweHash(address(safe), "32891756");
        bytes memory sig = _safeSig(h);
        vm.prank(address(0)); // an eth_call without a sender
        assertEq(IERC1271(address(safe)).isValidSignature(h, sig), MAGIC);
        assertFalse(_check(safe, _siweHash(address(safe), "32891757"), sig), "another nonce");

        _setUpTeam();
        h = _siweHash(address(team), "32891756");
        vm.prank(address(0));
        assertEq(IERC1271(address(team)).isValidSignature(h, _teamSig(h, 0, 2)), MAGIC);
        assertTrue(_check(team, h, _teamSig(h, 1, 2)), "any two members");
        OwnerSignature[] memory one = new OwnerSignature[](1);
        one[0] = _memberSig(1, team, h);
        assertFalse(_check(team, h, SafeHarness.pack(one)), "one member");
        bytes memory mixed = SafeHarness.pack(_memberSig(0, safe, h), _memberSig(1, team, h));
        assertFalse(_check(team, h, mixed), "member 0's part made for the 1-of-1 Safe");
    }

    // --- Permit2 ---

    /// Signature transfer: a permit the device signed moves the tokens. The same permit again, a larger amount than
    /// signed, another spender, and a permit signed for another hash are refused.
    function test_permit2_signatureTransfer() public {
        TestToken token = _tokenOf(address(safe));
        IPermit2.PermitTransferFrom memory p = _transferPermit(address(token), 100 ether, 0);
        bytes memory sig = _safeSig(_transferDigest(p, spender));

        bytes memory cd = _transferCall(p, 100 ether, address(safe), sig);
        assertEq(_refusal(makeAddr("someone else"), cd), "", "another spender: the Safe refuses");
        assertEq(
            _refusal(spender, _transferCall(p, 101 ether, address(safe), sig)),
            abi.encodeWithSelector(INVALID_AMOUNT, 100 ether),
            "more than signed"
        );
        IPermit2.PermitTransferFrom memory more = _transferPermit(address(token), 200 ether, 0);
        assertEq(
            _refusal(spender, _transferCall(more, 200 ether, address(safe), sig)),
            "",
            "a changed permit: the Safe refuses"
        );

        vm.prank(spender);
        assertTrue(_send(PERMIT2, cd), "the permit");
        assertEq(token.balanceOf(recipient), 1 + 100 ether);
        assertEq(_refusal(spender, cd), abi.encodeWithSelector(INVALID_NONCE), "the same permit again");
        assertEq(token.balanceOf(address(safe)), 900 ether);

        // the team, two members
        _setUpTeam();
        token = _tokenOf(address(team));
        p = _transferPermit(address(token), 100 ether, 0);
        cd = _transferCall(p, 100 ether, address(team), _teamSig(_transferDigest(p, spender), 0, 1));
        vm.prank(spender);
        assertTrue(_send(PERMIT2, cd), "the team's permit");
        p.nonce = 1;
        OwnerSignature[] memory one = new OwnerSignature[](1);
        one[0] = _memberSig(0, team, _transferDigest(p, spender));
        cd = _transferCall(p, 100 ether, address(team), SafeHarness.pack(one));
        // the Safe reads past the one signature for a second one, and finds no valid pointer there
        assertEq(_refusal(spender, cd), abi.encodeWithSignature("Error(string)", "GS021"), "one member");
    }

    /// Allowance permit (what Uniswap's router uses): the signed permit sets the spender's allowance in Permit2, which
    /// then moves the tokens; the same permit again, or with another nonce, is refused.
    function test_permit2_allowance() public {
        TestToken token = _tokenOf(address(safe));
        IPermit2.PermitSingle memory p = _singlePermit(address(token), 100 ether, 0);
        bytes memory sig = _safeSig(_singleDigest(p));
        permit2.permit(address(safe), p, sig);
        (uint160 amount,, uint48 nonce) = permit2.allowance(address(safe), address(token), spender);
        assertEq(amount, 100 ether);
        assertEq(nonce, 1);
        vm.prank(spender);
        permit2.transferFrom(address(safe), recipient, 60 ether, address(token));
        assertEq(token.balanceOf(recipient), 1 + 60 ether);
        bytes memory cd = abi.encodeCall(IPermit2.permit, (address(safe), p, sig));
        assertEq(_refusal(address(this), cd), abi.encodeWithSelector(INVALID_NONCE), "the same permit again");
        p.details.nonce = 1;
        cd = abi.encodeCall(IPermit2.permit, (address(safe), p, sig));
        assertEq(_refusal(address(this), cd), "", "signed for nonce 0: the Safe refuses");
    }

    // --- EIP-2612 ---

    /// OpenZeppelin's ERC20Permit runs ECDSA.recover only: the Safe accepts the device's signature of the permit's
    /// digest, but permit takes (v, r, s), which no contract account can satisfy. A limitation dapps should know:
    /// with such a token a Safe approves in a transaction, or goes through Permit2.
    function test_erc20Permit_refused() public {
        PermitToken token = new PermitToken(address(safe));
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 structHash = keccak256(
            abi.encode(
                keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"),
                address(safe),
                spender,
                100 ether,
                token.nonces(address(safe)),
                deadline
            )
        );
        bytes32 digest = MessageHashUtils.toTypedDataHash(token.DOMAIN_SEPARATOR(), structHash);
        assertTrue(_check(safe, digest, _safeSig(digest)), "the Safe accepts the permit's digest");
        vm.expectRevert(); // ecrecover yields some other address (or none) for any (v, r, s)
        token.permit(address(safe), spender, 100 ether, deadline, 27, bytes32(uint256(1)), bytes32(uint256(2)));
        assertEq(token.allowance(address(safe), spender), 0);
    }

    // --- the on-chain route ---

    /// Before the approval the empty signature and the approved kind are refused. A Safe transaction, signed with the
    /// device's one-time key, delegatecalls SignMessageLib; then both count, through the fallback handler and in
    /// Permit2. The approved kind is 225 bytes in Safe's encoding, so a dapp that refuses signatures under 32 bytes
    /// (viem's ERC-6492 check, docs/notes/safe-messages.md) gets one it can pass on.
    function test_onChainApproval() public {
        WotsKey memory tree = _enrol(0, safe);
        TestToken token = _tokenOf(address(safe));
        IPermit2.PermitTransferFrom memory p = _transferPermit(address(token), 100 ether, 0);
        bytes32 d = _transferDigest(p, spender);
        bytes memory approved = _approvedSafeSig(d);
        assertEq(approved.length, 65 + 32 + 128);
        assertFalse(_check(safe, d, ""), "empty, before");
        assertFalse(_check(safe, d, approved), "approved kind, before");
        vm.prank(spender);
        assertFalse(_send(PERMIT2, _transferCall(p, 100 ether, address(safe), approved)), "Permit2, before");

        assertTrue(_send(address(safe), _approvalCall(tree, d)), "the approval");
        assertEq(safe.signedMessages(_safeMessageHash(address(safe), SafeHarness.messageHash(d))), 1);
        assertTrue(_check(safe, d, ""), "empty, after");
        assertTrue(_check(safe, d, approved), "approved kind, after");
        assertFalse(_check(safe, keccak256("another permit"), _approvedSafeSig(keccak256("another permit"))));
        vm.prank(spender);
        assertTrue(_send(PERMIT2, _transferCall(p, 100 ether, address(safe), approved)), "Permit2, approved kind");
        assertEq(token.balanceOf(recipient), 1 + 100 ether);

        // the empty signature in Permit2 (a contract owner's EIP-1271 answer is all it checks)
        p.nonce = 1;
        d = _transferDigest(p, spender);
        assertTrue(_send(address(safe), _approvalCall(tree, d)), "a second approval");
        vm.prank(spender);
        assertTrue(_send(PERMIT2, _transferCall(p, 100 ether, address(safe), "")), "Permit2, empty");
    }

    // --- sizes ---

    /// What a dapp receives, and one owner's entry as the Transaction Service stores it (65 + 32 + data): the
    /// message kind fits the service's 5,000-byte cap. The owner answers both checks the service makes of a
    /// contract owner's entry (an eth_call with the SafeMessage hash, then the legacy form with its preimage).
    function test_sizes() public {
        bytes32 h = _siweHash(address(safe), "32891756");
        OwnerSignature memory m = _memberSig(0, safe, h);
        uint256 entry = 65 + 32 + m.data.length;
        bytes memory sig = _safeSig(h);
        assertEq(sig.length, entry);
        assertLe(entry, SERVICE_CAP, "one owner's entry fits the service's cap");

        bytes32 msgHash = SafeHarness.messageHash(h);
        bytes32 smh = _safeMessageHash(address(safe), msgHash);
        assertEq(owners[0].isValidSignature(smh, m.data), MAGIC);
        bytes memory preimage = abi.encodePacked(
            bytes2(0x1901), _domainSeparator(address(safe)), keccak256(abi.encode(SAFE_MSG_TYPEHASH, msgHash))
        );
        assertEq(keccak256(preimage), smh);
        assertEq(ILegacyERC1271(address(owners[0])).isValidSignature(preimage, m.data), LEGACY_MAGIC);

        _setUpTeam();
        bytes memory teamSig = _teamSig(h, 0, 1);
        assertEq(teamSig.length, 2 * entry);
        console.log(string.concat("Safe ", rel.version, ", message signature sizes (bytes)"));
        console.log("the slot key's signature            ", m.data.length - 128);
        console.log("one owner's entry (the 1-of-1 Safe's)", entry, ", the service's cap", SERVICE_CAP);
        console.log("2-of-3, what the dapp receives      ", teamSig.length);
        console.log("approved kind, one owner            ", _approvedSafeSig(h).length);
    }

    // --- gas ---

    /// Each check in a transaction of its own, so everything is cold, without the dapp's calldata: the Safe's
    /// isValidSignature for the 1-of-1 and the 2-of-3 Safe; after an on-chain approval, for the empty signature and
    /// the approved kind. Then whole transactions: the approval itself, and Permit2's signature transfer with the
    /// Safe's signature next to the same transfer by an externally owned account.
    function test_gas() public {
        console.log(string.concat("Safe ", rel.version, ", gas of a dapp's checks"));
        _logChecks();
        _logPermits();
    }

    function _logChecks() internal {
        bytes32 h = keccak256("permit: 100 TST to app, nonce 7");
        (bool ok, uint256 gas) = app.check(address(safe), h, _safeSig(h));
        assertTrue(ok);
        console.log("isValidSignature, 1-of-1, the device's key (cold) ", gas);
        _setUpTeam();
        (ok, gas) = app.check(address(team), h, _teamSig(h, 0, 1));
        assertTrue(ok);
        console.log("isValidSignature, 2-of-3, two devices' keys (cold)", gas);

        bytes memory cd = _approvalCall(_enrol(0, safe), h);
        console.log(
            "approval tx through SignMessageLib, 1-of-1        ", _gas(address(safe), cd), ", calldata bytes", cd.length
        );
        (ok, gas) = app.check(address(safe), h, "");
        assertTrue(ok);
        console.log("isValidSignature after it, empty signature (cold) ", gas);
        (ok, gas) = app.check(address(safe), h, _approvedSafeSig(h));
        assertTrue(ok);
        console.log("isValidSignature after it, approved kind (cold)   ", gas);
    }

    function _logPermits() internal {
        TestToken token = _tokenOf(address(safe));
        IPermit2.PermitTransferFrom memory p = _transferPermit(address(token), 100 ether, 0);
        bytes memory cd = _transferCall(p, 100 ether, address(safe), _safeSig(_transferDigest(p, spender)));
        vm.prank(spender);
        uint256 gas = _gas(PERMIT2, cd);
        console.log("Permit2 signature transfer tx, the Safe's signature", gas, ", calldata bytes", cd.length);
        (address eoa, uint256 pk) = makeAddrAndKey("eoa");
        cd = _eoaTransfer(_tokenOf(eoa), eoa, pk, 0);
        vm.prank(spender);
        gas = _gas(PERMIT2, cd);
        console.log("Permit2 signature transfer tx, an EOA's signature  ", gas, ", calldata bytes", cd.length);
    }

    // --- the freeze ---

    /// After the freeze (EIP-8425: no ecRecover) sign-in and Permit2 accept the Safe's signature as before; an
    /// externally owned account's permit no longer passes Permit2.
    function test_afterTheFreeze() public {
        TestToken token = _tokenOf(address(safe));
        (address eoa, uint256 pk) = makeAddrAndKey("eoa");
        TestToken eoaToken = _tokenOf(eoa);
        assertTrue(_eoaPermit(eoaToken, eoa, pk, 0), "an EOA's permit before the freeze");

        _freeze();
        bytes32 h = _siweHash(address(safe), "32891756");
        assertTrue(_check(safe, h, _safeSig(h)), "sign-in");
        IPermit2.PermitTransferFrom memory p = _transferPermit(address(token), 100 ether, 0);
        bytes memory cd = _transferCall(p, 100 ether, address(safe), _safeSig(_transferDigest(p, spender)));
        vm.prank(spender);
        assertTrue(_send(PERMIT2, cd), "the Safe's permit");
        assertEq(token.balanceOf(recipient), 1 + 100 ether);
        assertEq(_eoaRefusal(eoaToken, eoa, pk, 1), abi.encodeWithSelector(INVALID_SIGNATURE), "an EOA's permit after");
    }

    /// An externally owned account's signature transfer of 100 tokens with `nonce`
    function _eoaTransfer(TestToken token, address eoa, uint256 pk, uint256 nonce)
        internal
        view
        returns (bytes memory)
    {
        IPermit2.PermitTransferFrom memory p = _transferPermit(address(token), 100 ether, nonce);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, _transferDigest(p, spender));
        return _transferCall(p, 100 ether, eoa, abi.encodePacked(r, s, v));
    }

    function _eoaPermit(TestToken token, address eoa, uint256 pk, uint256 nonce) internal returns (bool) {
        bytes memory cd = _eoaTransfer(token, eoa, pk, nonce);
        vm.prank(spender);
        return _send(PERMIT2, cd);
    }

    function _eoaRefusal(TestToken token, address eoa, uint256 pk, uint256 nonce) internal returns (bytes memory) {
        return _refusal(spender, _eoaTransfer(token, eoa, pk, nonce));
    }
}

contract SafeAdminOwnerMessagesV141Test is SafeAdminOwnerMessagesTest {
    function _version() internal pure override returns (string memory) {
        return "v1.4.1";
    }

    function _deploySignMessageLib() internal override returns (address) {
        return address(new SignMessageLibV141());
    }
}

contract SafeAdminOwnerMessagesV150Test is SafeAdminOwnerMessagesTest {
    function _version() internal pure override returns (string memory) {
        return "v1.5.0";
    }

    function _deploySignMessageLib() internal override returns (address) {
        return address(new SignMessageLibV150());
    }
}
