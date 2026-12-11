// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {Aa, UserOperationV6, IEntryPointV6} from "./Aa.sol";
import {Calls} from "./Calls.sol";

interface IPQSmartWalletFactory {
    function createAccount(
        bytes32 masterPkSeed,
        bytes32 masterPkRoot,
        bytes32 slot0PkSeed,
        bytes32 slot0PkRoot,
        uint64 chainId,
        bytes calldata factorySig
    ) external payable returns (address);
    function getAddress(bytes32 masterPkSeed, bytes32 masterPkRoot) external view returns (address);
    function addSlot0Digest(uint64 chainId, bytes32 slot0PkSeed, bytes32 slot0PkRoot) external pure returns (bytes32);
}

interface IPQSmartWallet {
    function executeWithOffchainCount(
        uint256 ownerIndex,
        uint256 newOffchainCount,
        address target,
        uint256 value,
        bytes calldata data
    ) external returns (bytes memory);
    function sphincsDigest(UserOperationV6 calldata userOp) external view returns (bytes32);
}

/// PQ1's PQSmartWallet (EthereumPhone/PQ1, contracts/smart-wallet) as deployed on Ethereum mainnet on 2026-10-21 (its
/// README's audit-freeze set), on EntryPoint v0.6. A wallet has a bootstrap key (owner 0), which signs only owner
/// changes, and a slot key (owner 1), installed at creation with the bootstrap key's signature, which signs everything
/// else through executeWithOffchainCount. The slot key signs the wallet's own SHA-256 digest of the operation
/// (sphincsDigest); the signature is abi.encode(uint256 ownerIndex, bytes c10Sig), 4,128 bytes. Both keys sign with
/// the repository's own Python C10 signer (contracts/verification/scripts/independent_c10_signer.py).
contract Pq1Gas is Script {
    address internal constant FACTORY = 0xE3dbA404dCeC30093DE26764965a51689C1607BD;
    uint256 internal constant VERIFICATION_GAS = 600_000;
    uint256 internal constant SLOT = 1;

    /// A key's public seed or root in the N-mask layout the wallet stores: 16 bytes, then 16 zero bytes
    function _wide(bytes memory b16) internal pure returns (bytes32 w) {
        require(b16.length == 16, "16 bytes");
        assembly {
            w := mload(add(b16, 32))
        }
    }

    function _signer(string memory who, bool sign, bytes32 m) internal returns (bytes memory) {
        string[] memory c = new string[](sign ? 8 : 7);
        c[0] = vm.envString("PYTHON");
        c[1] = "-I";
        c[2] = vm.envString("PQ1_SIGN");
        c[3] = vm.envString("PQ1_SIGNER");
        c[4] = sign ? "sign" : "root";
        c[5] = vm.toString(vm.envBytes32(string.concat("PQ1_", who, "_SK")));
        c[6] = vm.envString(string.concat("PQ1_", who, "_PKSEED"));
        if (sign) c[7] = vm.toString(m);
        return vm.ffi(c);
    }

    function _key(string memory who) internal returns (bytes32 seed, bytes32 root) {
        seed = _wide(vm.parseBytes(vm.envString(string.concat("PQ1_", who, "_PKSEED"))));
        root = _wide(_signer(who, false, 0));
    }

    function setup() external {
        (bytes32 mSeed, bytes32 mRoot) = _key("MASTER");
        address account = IPQSmartWalletFactory(FACTORY).getAddress(mSeed, mRoot);
        console.log("PQ1_ACCOUNT=%s", account);
    }

    function build(uint8 kind) external {
        address account = vm.envAddress("PQ1_ACCOUNT");
        (address to, uint256 value, bytes memory data) = Calls.get(kind);
        bytes memory initCode;
        if (account.code.length == 0) {
            (bytes32 mSeed, bytes32 mRoot) = _key("MASTER");
            (bytes32 sSeed, bytes32 sRoot) = _key("SLOT");
            bytes32 d = IPQSmartWalletFactory(FACTORY).addSlot0Digest(uint64(block.chainid), sSeed, sRoot);
            bytes memory factorySig = _signer("MASTER", true, d);
            initCode = abi.encodePacked(
                FACTORY,
                abi.encodeCall(
                    IPQSmartWalletFactory.createAccount, (mSeed, mRoot, sSeed, sRoot, uint64(block.chainid), factorySig)
                )
            );
        }
        IEntryPointV6 ep = IEntryPointV6(Aa.ENTRY_POINT_V06);
        UserOperationV6 memory op = Aa.v6(
            account,
            ep.getNonce(account, 0),
            initCode,
            abi.encodeCall(IPQSmartWallet.executeWithOffchainCount, (SLOT, 0, to, value, data)),
            // on v0.6 the deploying operation's verification also pays for the deployment and the factory's check
            initCode.length == 0 ? VERIFICATION_GAS : 3 * VERIFICATION_GAS
        );
        bytes32 digest = _digest(op);
        if (account.code.length != 0) require(IPQSmartWallet(account).sphincsDigest(op) == digest, "digest");
        op.signature = abi.encode(SLOT, _signer("SLOT", true, digest));
        console.log("SIG_BYTES=%s", op.signature.length);
        console.log("TO=%s", address(ep));
        console.log("DATA=%s", vm.toString(Aa.handleOpsV6(op, vm.addr(vm.envUint("BUNDLER_KEY")))));
    }

    /// PQSmartWallet.sphincsDigest, for the operation that deploys the wallet (before it has code to ask)
    function _digest(UserOperationV6 memory op) internal view returns (bytes32) {
        return sha256(
            abi.encodePacked(
                op.sender,
                op.nonce,
                sha256(op.initCode),
                sha256(op.callData),
                op.callGasLimit,
                op.verificationGasLimit,
                op.preVerificationGas,
                op.maxFeePerGas,
                op.maxPriorityFeePerGas,
                sha256(op.paymasterAndData),
                Aa.ENTRY_POINT_V06,
                block.chainid
            )
        );
    }
}
