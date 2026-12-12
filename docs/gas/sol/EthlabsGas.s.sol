// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {Aa, PackedUserOperation, IEntryPointV8} from "./Aa.sol";
import {Calls} from "./Calls.sol";

interface ISimpleSphincsAccountFactory {
    function createAccount(bytes32 publicKey, address recoveryKey, uint256 salt) external returns (address);
    function getAddress(bytes32 publicKey, address recoveryKey, uint256 salt) external view returns (address);
}

interface IBaseAccount {
    function execute(address target, uint256 value, bytes calldata data) external;
}

/// Ethlabs' SimpleSphincsAccount (ethlabs-org/PQAI-Accounts), the account its README recommends for one user: a
/// leanSPHINCS key for everything and an ECDSA recovery key kept for one emergency exit. Its contracts are built in
/// its own repository and deployed by run.sh (FrameOps helper, LeanSphincsProofVerifier, EcdsaProofVerifier,
/// SimpleSphincsAccountFactory) against mainnet's EntryPoint v0.8. Signatures are 0x00 ‖ the leanSPHINCS signature
/// of the userOpHash, made by the repository's reference signer (signers/leansphincs-ethlib/leansphincs.py), as its
/// own gas report makes them.
contract EthlabsGas is Script {
    uint256 internal constant VERIFICATION_GAS = 500_000;

    /// The reference signer: the public key of ETHLABS_SEED, or (key, signature) of `m`
    function _signer(bool sign, bytes32 m) internal returns (bytes32 pk, bytes memory sig) {
        string[] memory c = new string[](sign ? 8 : 7);
        c[0] = "env";
        c[1] = string.concat("LEANSPHINCS_CACHE=", vm.envString("ETHLABS_CACHE"));
        c[2] = vm.envString("PYTHON");
        c[3] = "-I";
        c[4] = vm.envString("ETHLABS_SIGNER");
        c[5] = sign ? "sign" : "keygen";
        c[6] = vm.toString(vm.envBytes32("ETHLABS_SEED"));
        if (sign) c[7] = vm.toString(m);
        bytes memory out = vm.ffi(c);
        if (!sign) return (bytes32(out), "");
        (pk, sig) = abi.decode(out, (bytes32, bytes));
    }

    function _factory() internal view returns (ISimpleSphincsAccountFactory) {
        return ISimpleSphincsAccountFactory(vm.envAddress("ETHLABS_FACTORY"));
    }

    function setup() external {
        (bytes32 pk,) = _signer(false, 0);
        address account = _factory().getAddress(pk, vm.envAddress("ETHLABS_RECOVERY"), 0);
        console.log("ETHLABS_ACCOUNT=%s", account);
        console.log("ETHLABS_PK=%s", vm.toString(pk));
    }

    /// handleOps with one operation for the account's next nonce; the first one (the setup's approval) deploys it
    function build(uint8 kind) external {
        address account = vm.envAddress("ETHLABS_ACCOUNT");
        (address to, uint256 value, bytes memory data) = Calls.get(kind);
        bytes memory initCode;
        if (account.code.length == 0) {
            initCode = abi.encodePacked(
                address(_factory()),
                abi.encodeCall(
                    ISimpleSphincsAccountFactory.createAccount,
                    (vm.envBytes32("ETHLABS_PK"), vm.envAddress("ETHLABS_RECOVERY"), 0)
                )
            );
        }
        IEntryPointV8 ep = IEntryPointV8(Aa.ENTRY_POINT_V08);
        PackedUserOperation memory op = Aa.v8(
            account,
            ep.getNonce(account, 0),
            initCode,
            abi.encodeCall(IBaseAccount.execute, (to, value, data)),
            VERIFICATION_GAS
        );
        (, bytes memory sig) = _signer(true, ep.getUserOpHash(op));
        op.signature = bytes.concat(hex"00", sig);
        console.log("SIG_BYTES=%s", op.signature.length);
        console.log("TO=%s", address(ep));
        console.log("DATA=%s", vm.toString(Aa.handleOpsV8(op, vm.addr(vm.envUint("BUNDLER_KEY")))));
    }
}
