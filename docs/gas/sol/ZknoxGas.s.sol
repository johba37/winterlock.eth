// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {Aa, PackedUserOperation, IEntryPointV8} from "./Aa.sol";
import {Calls} from "./Calls.sol";

interface IZknoxFactory {
    function createAccount(bytes calldata preQuantumPubKey, bytes calldata postQuantumPubKey, uint256 salt)
        external
        returns (address);
}

interface IBaseAccountV8 {
    function execute(address target, uint256 value, bytes calldata data) external;
}

/// ZKNox's hybrid account (ZKNoxHQ/pq-wallet, contracts/): the ERC-4337 clone of ZKNOX_PQAccount7702 that its README
/// calls the vault, made by ZKNOX_PQFactory7702 with one ECDSA key and one ML-DSA-44 key, on mainnet's EntryPoint
/// v0.8. Both keys sign the userOpHash; the signature is abi.encode(preQKey, preQSig, postQKey, postQSig), with the
/// 21,216-byte expanded ML-DSA key in it (ZKNOX_dilithium keeps no key: every verification carries it). Contracts are
/// built in the repository and deployed by run.sh; the ML-DSA signatures come from the repository's Python signer
/// (providers/zknox-sign.py), the ECDSA ones from forge, as its tests make them.
contract ZknoxGas is Script {
    uint256 internal constant VERIFICATION_GAS = 3_000_000;

    function _signer(bool sign, bytes32 m) internal returns (bytes memory) {
        string[] memory c = new string[](sign ? 8 : 7);
        c[0] = vm.envString("PYTHON");
        c[1] = "-I";
        c[2] = vm.envString("ZKNOX_SIGN");
        c[3] = vm.envString("ZKNOX_PYTHONREF");
        c[4] = vm.envString("ZKNOX_NTT");
        c[5] = sign ? "sign" : "pk";
        c[6] = vm.toString(vm.envBytes32("ZKNOX_PQ_SEED"));
        if (sign) c[7] = vm.toString(m);
        return vm.ffi(c);
    }

    function _preQKey() internal view returns (bytes memory) {
        return abi.encodePacked(vm.addr(vm.envUint("ZKNOX_ECDSA_KEY")));
    }

    function setup() external {
        bytes memory postQ = _signer(false, 0);
        vm.broadcast(vm.envUint("SETUP_KEY"));
        address account = IZknoxFactory(vm.envAddress("ZKNOX_FACTORY")).createAccount(_preQKey(), postQ, 0);
        console.log("ZKNOX_ACCOUNT=%s", account);
    }

    function build(uint8 kind) external {
        address account = vm.envAddress("ZKNOX_ACCOUNT");
        (address to, uint256 value, bytes memory data) = Calls.get(kind);
        IEntryPointV8 ep = IEntryPointV8(Aa.ENTRY_POINT_V08);
        PackedUserOperation memory op = Aa.v8(
            account, ep.getNonce(account, 0), "", abi.encodeCall(IBaseAccountV8.execute, (to, value, data)), VERIFICATION_GAS
        );
        bytes32 digest = ep.getUserOpHash(op);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(vm.envUint("ZKNOX_ECDSA_KEY"), digest);
        bytes memory postQSig = _signer(true, digest);
        op.signature = abi.encode(_preQKey(), abi.encodePacked(r, s, v), _signer(false, 0), postQSig);
        console.log("SIG_BYTES=%s", op.signature.length);
        console.log("PQ_SIG_BYTES=%s", postQSig.length);
        console.log("TO=%s", address(ep));
        console.log("DATA=%s", vm.toString(Aa.handleOpsV8(op, vm.addr(vm.envUint("BUNDLER_KEY")))));
    }
}
