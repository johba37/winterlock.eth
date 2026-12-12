// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console} from "forge-std/console.sol";
import {ISafe} from "safe-v1.5.0/interfaces/ISafe.sol";
import {IAdminOwner} from "../../src/safe/IAdminOwner.sol";
import {AdminOwnerDeployment} from "../DeployAdminOwner.s.sol";
import {WotsKey} from "../../test/utils/WotsSigner.sol";
import {StatelessKey, StatelessSigner} from "../../test/utils/StatelessSigner.sol";
import {StatelessSignerF} from "../../test/utils/StatelessSignerF.sol";
import {SafeHarness, SafeTx, OwnerSignature} from "../../test/utils/SafeHarness.sol";
import {AdminOwnerBase} from "../../test/utils/AdminOwnerHarness.sol";
import {Calls} from "./Calls.sol";

interface ISafeProxyFactory141 {
    function createProxyWithNonce(address singleton, bytes memory initializer, uint256 saltNonce)
        external
        returns (address proxy);
}

/// Safe v1.4.1 on Ethereum mainnet: the release the extension's own Safe uses (app/src/lib/solo.ts)
library Safe141 {
    address internal constant SINGLETON_L2 = 0x29fcB43b46531BcA003ddC8FCB67FFE91900C762;
    address internal constant FACTORY = 0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67;
    address internal constant FALLBACK_HANDLER = 0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99;
    address internal constant SIMULATE_TX_ACCESSOR = 0x3d4BA2E0884aa488718476ca2FB8Efc291A46199;

    function setupData(address owner) internal pure returns (bytes memory) {
        address[] memory owners = new address[](1);
        owners[0] = owner;
        return abi.encodeCall(
            ISafe.setup, (owners, 1, address(0), "", FALLBACK_HANDLER, address(0), 0, payable(address(0)))
        );
    }

    function create(address owner, uint256 saltNonce) internal returns (address) {
        return ISafeProxyFactory141(FACTORY).createProxyWithNonce(SINGLETON_L2, setupData(owner), saltNonce);
    }
}

/// A Winterlock account as the extension makes it: a 1-of-1 SafeL2 v1.4.1 whose owner is AdminOwner (second
/// version), the device's key in slot 1, and a one-time key tree of height 10 enrolled for the Safe.
///   setup():                deploys and enrolls everything (broadcast)
///   build(kind, refund):    prints the execTransaction for the Safe's next nonce, signed with that nonce's one-time key
contract WinterlockGas is AdminOwnerBase {
    using SafeHarness for ISafe;

    /// AdminOwner's second version on Sepolia (deployed 11 Dec 2026): the same creation code lands at the same address
    address internal constant ADMIN_OWNER_V2 = 0xE84aFA7209adE375D34b3BC64c03158Cf3e71eA8;
    /// The extension's tree height (app/src/lib/flows.ts, TREE_HEIGHT)
    uint256 internal constant HEIGHT = 10;
    /// The salt nonce of a member's own Safe (app/src/lib/solo.ts, SOLO_SALT_NONCE)
    uint256 internal constant SOLO_SALT_NONCE = uint256(keccak256("winterlock.solo-safe.v1"));
    string internal constant TREE_LABEL = "gas comparison";

    function setup() external {
        uint256 pk = vm.envUint("SETUP_KEY");
        StatelessKey memory admin = StatelessSignerF.testKey("gas comparison: admin");
        StatelessKey memory device = StatelessSignerF.testKey("gas comparison: device");
        bytes32 devicePub = StatelessSigner.publicKey(device);
        require(AdminOwnerDeployment.predictCode() == ADMIN_OWNER_V2, "this source is not AdminOwner's second version");

        vm.startBroadcast(pk);
        require(AdminOwnerDeployment.deployWotsVerifierD6() == WOTS_D6, "WotsVerifierD6 is not where AdminOwner calls it");
        address verifier = AdminOwnerDeployment.deployKeyVerifierF();
        IAdminOwner o = IAdminOwner(AdminOwnerDeployment.deploy(verifier, StatelessSigner.publicKey(admin)));
        vm.stopBroadcast();

        // admin operation 1: the device's key in slot 1
        bytes memory slotSig = StatelessSigner.sign(admin, _slotDigest(o, 1, 1, address(0), 0, verifier, devicePub));
        vm.broadcast(pk);
        o.setSlot(1, address(0), 0, verifier, devicePub, slotSig);

        vm.broadcast(pk);
        address safe = Safe141.create(address(o), SOLO_SALT_NONCE);

        // the device enrolls its tree of height 10 for the Safe, from nonce 0
        WotsKey memory t = _tree(o, TREE_LABEL, safe, 1, 1, 0, HEIGHT);
        bytes memory treeSig = StatelessSigner.sign(device, _treeDigest(o, safe, 1, 1, t.root, HEIGHT, 0));
        vm.broadcast(pk);
        o.enroll(safe, 1, t.root, HEIGHT, 0, treeSig);

        console.log("WL_OWNER=%s", address(o));
        console.log("WL_SAFE=%s", safe);
        console.log("WL_OWNER_CODE=%s", AdminOwnerDeployment.predictCode());
    }

    /// The execTransaction calldata for the Safe's next nonce. Bare: no refund fields. With `refund`, the fields the
    /// relayer's quote sets for a refund in ETH (relayer/src/quote.ts and terms.ts, at the commit before it left the
    /// repository): safeTxGas from Safe's SimulateTxAccessor (inner + inner/2 + 10,000), gasPrice 1 (wei per unit),
    /// gasToken ETH, baseGas the rest of the quoted total in wei, refundReceiver the relayer's fee account.
    function build(uint8 kind, bool refund) external {
        IAdminOwner o = IAdminOwner(vm.envAddress("WL_OWNER"));
        ISafe safe = ISafe(payable(vm.envAddress("WL_SAFE")));
        (address to, uint256 value, bytes memory data) = Calls.get(kind);
        SafeTx memory st;
        st.to = to;
        st.value = value;
        st.data = data;
        st.nonce = safe.nonce();
        if (refund) {
            uint256 inner = _simulate(address(safe), to, value, data);
            st.safeTxGas = inner + inner / 2 + 10_000;
            st.baseGas = vm.envUint("WL_BASE_GAS_WEI");
            st.gasPrice = 1;
            st.refundReceiver = vm.envAddress("FEE_ACCOUNT");
            console.log("SIMULATED_INNER=%s", inner);
        }
        bytes32 hash = safe.hash(st);
        WotsKey memory t = _tree(o, TREE_LABEL, address(safe), 1, 1, 0, HEIGHT);
        // the key the nonce picks, (nonce - start) * 2 + which, with which = 0 (the transaction's own key)
        bytes memory ownerSig = _txSig(t, 0, 0, 1, address(safe), st, hash);
        OwnerSignature[] memory sigs = new OwnerSignature[](1);
        sigs[0] = SafeHarness.contractSig(address(o), ownerSig);
        bytes memory cd = SafeHarness.execCalldata(st, SafeHarness.pack(sigs));
        console.log("SIG_BYTES=%s", ownerSig.length);
        console.log("TO=%s", address(safe));
        console.log("DATA=%s", vm.toString(cd));
    }

    /// Safe's simulation of the inner call, as the relayer asks for it: simulateAndRevert with SimulateTxAccessor,
    /// whose revert carries [success][length][(estimate, success, returnData)]
    function _simulate(address safe, address to, uint256 value, bytes memory data) internal returns (uint256) {
        bytes memory payload =
            abi.encodeWithSignature("simulate(address,uint256,bytes,uint8)", to, value, data, uint8(0));
        // a call, not a staticcall: the simulated call moves value and writes storage before the revert undoes it
        (, bytes memory ret) = safe.call(
            abi.encodeWithSignature("simulateAndRevert(address,bytes)", Safe141.SIMULATE_TX_ACCESSOR, payload)
        );
        require(ret.length >= 64 + 96, "no simulation");
        uint256 ok;
        assembly {
            ok := mload(add(ret, 32))
        }
        require(ok == 1, "simulation's delegatecall failed");
        bytes memory inner = new bytes(ret.length - 64);
        for (uint256 i; i < inner.length; ++i) {
            inner[i] = ret[i + 64];
        }
        (uint256 estimate, bool success,) = abi.decode(inner, (uint256, bool, bytes));
        require(success, "the call fails in simulation");
        return estimate;
    }
}
