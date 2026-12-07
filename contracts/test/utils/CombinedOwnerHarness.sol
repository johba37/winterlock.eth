// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ICombinedOwner} from "../../src/safe/ICombinedOwner.sol";
import {CombinedOwnerFactory} from "../../src/safe/CombinedOwnerFactory.sol";
import {StatelessVerifierAdapter} from "../../src/protocol/StatelessVerifierAdapter.sol";
import {IStatelessVerifier} from "../../src/interfaces/IStatelessVerifier.sol";
import {IWotsVerifier} from "../../src/interfaces/IWotsVerifier.sol";
import {ValidatorDeployment} from "../../script/DeployValidator.s.sol";
import {SafeOwnerDeployment} from "../../script/DeploySafeOwner.s.sol";
import {CombinedOwnerDeployment} from "../../script/DeployCombinedOwner.s.sol";
import {WotsParams, WotsKey, WotsTree, Ops} from "./WotsSigner.sol";
import {StatelessKey, StatelessSigner} from "./StatelessSigner.sol";
import {StatelessSignerF} from "./StatelessSignerF.sol";
import {ProtocolKeyFixture, MockClaimChecker} from "./ProtocolKeyFixture.sol";
import {SafeTx, OwnerSigner} from "./SafeHarness.sol";

/// The contracts a CombinedOwner needs, deployed in a fixed order, and its keys: a first main key of leanSphincs-f (the
/// phrase's key in the app), device keys of leanSphincs-f (a board's, a laptop's), both through
/// StatelessVerifierAdapter, and leanVM's leanSPHINCS as the protocol key type a main key moves to, whose signatures come
/// from the fixture (ProtocolKeyFixture). The owner's address follows from the order of the deployments, and every
/// digest the fixture signs from the owner's address. Test use only: keys and tree secrets come from public labels.
abstract contract CombinedOwnerBase is ProtocolKeyFixture {
    /// Operation trees of height 4 with all 16 keys real (WotsTree)
    uint256 internal constant H = 4;
    uint8 internal constant SIGNATURE = 0x01;
    uint8 internal constant CLAIM = 0x02;
    uint8 internal constant KIND_MESSAGE = 0x02;
    bytes4 internal constant MAGIC = 0x1626ba7e;
    bytes4 internal constant INVALID = 0xffffffff;
    uint8 internal constant BOARD = 1;
    uint8 internal constant LAPTOP = 2;
    /// The implementation's artifact: CombinedOwner is compiled with 200 optimizer runs (foundry.toml), and only from
    /// its artifact does a test get that build
    string internal constant OWNER_ARTIFACT = "CombinedOwner.sol:CombinedOwner";

    IWotsVerifier internal wots;
    /// The leanSphincs-f verifier (SPHINCs-' interface), and it called as EIP-8141 calls a verifier
    address internal verifierF;
    StatelessVerifierAdapter internal adapter;
    /// leanVM's leanSPHINCS, the protocol key type
    address internal protocolVerifier;
    ICombinedOwner internal impl;
    CombinedOwnerFactory internal factory;
    MockClaimChecker internal checker;
    ICombinedOwner internal owner;
    StatelessKey internal mainSk;
    StatelessKey internal boardSk;
    StatelessKey internal laptopSk;

    function _p() internal pure returns (WotsParams memory) {
        return WotsParams(24, 431, 4, 0);
    }

    /// The verifiers (the D6 WOTS verifier and the leanSphincs-f one through the deterministic deployment proxy), the adapter, the
    /// implementation, the factory, a mock checker, and the owner of the first main key
    function _deployOwner() internal {
        _loadFixture();
        if (ValidatorDeployment.DEPLOYER.code.length == 0) {
            vm.etch(ValidatorDeployment.DEPLOYER, ValidatorDeployment.DEPLOYER_CODE);
        }
        wots = IWotsVerifier(CombinedOwnerDeployment.deployWotsVerifierD6());
        verifierF = SafeOwnerDeployment.deployVerifierF();
        protocolVerifier = _deployVerifier();
        adapter = new StatelessVerifierAdapter(IStatelessVerifier(verifierF));
        // from its artifact, which has settings of its own (foundry.toml); at the address `new` would give
        impl = ICombinedOwner(vm.deployCode(OWNER_ARTIFACT, abi.encode(Ops.params(_p()), wots)));
        factory = new CombinedOwnerFactory(impl);
        checker = new MockClaimChecker();
        mainSk = StatelessSignerF.testKey("combined owner: main");
        boardSk = StatelessSignerF.testKey("combined owner: board");
        laptopSk = StatelessSignerF.testKey("combined owner: laptop");
        owner = ICombinedOwner(factory.deploy(address(adapter), _pub(mainSk)));
    }

    function _pub(StatelessKey memory sk) internal pure returns (bytes32) {
        return StatelessSigner.publicKey(sk);
    }

    /// A leanSphincs-f key's signature as the owner takes it: [0x01][signature]
    function _signF(StatelessKey memory sk, bytes32 digest) internal pure returns (bytes memory) {
        return abi.encodePacked(SIGNATURE, StatelessSigner.sign(sk, digest));
    }

    // --- the main key ---

    /// Calldata of an update to (verifier, key, checker), signed by `oldSig` and, when the key or verifier changes,
    /// `newSig`
    function _updateCall(
        address verifier,
        bytes32 key,
        address chk,
        bool reset,
        bytes memory oldSig,
        bytes memory newSig
    ) internal pure returns (bytes memory) {
        return abi.encodeCall(ICombinedOwner.update, (verifier, key, chk, reset, oldSig, newSig));
    }

    /// The update digest for the owner's next update
    function _updateDigest(address verifier, bytes32 key, address chk, bool reset) internal view returns (bytes32) {
        (,,, uint64 updates,) = owner.mainKey();
        return owner.updateDigest(updates, verifier, key, chk, reset);
    }

    /// The first main key (leanSphincs-f) moves to protocol key 0, keeping or resetting what it certified
    function _toProtocolKey(bool reset) internal returns (bool ok) {
        bytes32 digest = _updateDigest(protocolVerifier, _pk(0), address(0), reset);
        (ok,) = address(owner)
            .call(_updateCall(protocolVerifier, _pk(0), address(0), reset, _signF(mainSk, digest), _signed(0, digest)));
    }

    // --- devices ---

    /// Calldata of certifyDevice for a leanSphincs-f device key (through the adapter), with the main key's `sig`
    function _certifyCall(uint8 device, uint16 generation, StatelessKey memory sk, bytes memory sig)
        internal
        view
        returns (bytes memory)
    {
        return abi.encodeCall(ICombinedOwner.certifyDevice, (device, generation, address(adapter), _pub(sk), sig));
    }

    /// The main key's generation
    function _mainGeneration() internal view returns (uint16 generation) {
        (,,,, generation) = owner.mainKey();
    }

    /// What the main key, at its current generation, signs to certify a leanSphincs-f device key
    function _deviceDigest(uint8 device, uint16 generation, StatelessKey memory sk) internal view returns (bytes32) {
        return owner.deviceDigest(_mainGeneration(), device, generation, address(adapter), _pub(sk));
    }

    /// What the main key, at its current generation, signs to revoke `device` at `generation`
    function _revocationDigest(uint8 device, uint16 generation) internal view returns (bytes32) {
        return owner.revocationDigest(_mainGeneration(), device, generation);
    }

    /// The first main key certifies `sk` as `device` at `generation`
    function _certifyF(uint8 device, uint16 generation, StatelessKey memory sk) internal returns (bool ok) {
        (ok,) = address(owner)
            .call(_certifyCall(device, generation, sk, _signF(mainSk, _deviceDigest(device, generation, sk))));
    }

    // --- trees ---

    /// The operation tree of `label`'s device `device` at `generation` for `safe` from `start`: public seed from the
    /// owner, secret seed from the label, the chain, the Safe, the device, the generation and the start
    function _tree(string memory label, uint8 device, uint16 generation, address safe, uint64 start)
        internal
        view
        returns (WotsKey memory)
    {
        bytes32 skSeed = keccak256(abi.encode(label, "safe ops", block.chainid, safe, device, generation, start));
        return WotsTree.create(_p(), owner.treeSeed(safe, device, generation, start), skSeed, H, H);
    }

    function _certificateDigest(WotsKey memory t, address safe, uint8 device, uint16 generation, uint64 start)
        internal
        view
        returns (bytes32)
    {
        // forge-lint: disable-next-line(unsafe-typecast)
        return owner.certificateDigest(safe, device, generation, t.root, uint8(t.height), start);
    }

    function _enrollCall(address safe, uint8 device, WotsKey memory t, uint64 start, bytes memory sig)
        internal
        pure
        returns (bytes memory)
    {
        // forge-lint: disable-next-line(unsafe-typecast)
        return abi.encodeCall(ICombinedOwner.enroll, (safe, device, t.root, uint8(t.height), start, sig));
    }

    function _enroll(address safe, uint8 device, WotsKey memory t, uint64 start, bytes memory sig)
        internal
        returns (bool ok)
    {
        (ok,) = address(owner).call(_enrollCall(safe, device, t, start, sig));
    }

    /// `sk` (a leanSphincs-f key: the first main key for device 0, or a device key) enrols `t`
    function _enrollF(
        address safe,
        uint8 device,
        uint16 generation,
        WotsKey memory t,
        uint64 start,
        StatelessKey memory sk
    ) internal returns (bool) {
        return _enroll(safe, device, t, start, _signF(sk, _certificateDigest(t, safe, device, generation, start)));
    }

    /// The WOTS signature of the SafeTx `t` (hash `safeTxHash`) by `device`'s tree `t`, from slot 0
    function _txSig(WotsKey memory tree, uint8 device, uint64 start, address safe, SafeTx memory t, bytes32 safeTxHash)
        internal
        pure
        returns (bytes memory)
    {
        return OwnerSigner.txSignature(tree, device, start, 0, safe, t, safeTxHash);
    }

    /// [0x02][device][safe][keccak256(message)][the key's signature or claim]
    function _messageSig(uint8 device, address safe, bytes32 msgHash, bytes memory keySig)
        internal
        pure
        returns (bytes memory)
    {
        return abi.encodePacked(KIND_MESSAGE, device, safe, msgHash, keySig);
    }
}
