// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {ISafe} from "safe-v1.5.0/interfaces/ISafe.sol";
import {SafeHarness, SafeTx, OwnerSignature} from "../../test/utils/SafeHarness.sol";
import {Calls} from "./Calls.sol";

interface ISafeProxyFactory150 {
    function createProxyWithNonce(address singleton, bytes memory initializer, uint256 saltNonce)
        external
        returns (address proxy);
}

interface ISafuOwnerFactory {
    function ownerOf(bytes32 publicKey) external view returns (address);
}

interface ISafuMigration {
    function deployOwners(bytes32[] calldata publicKeys) external;
}

/// safu: Safu 2.0.5 as deployed on Ethereum mainnet (BermudaBay/safu contracts/deployments.json; the codehashes there
/// match the chain's), a 1-of-1 Safu made as safu's SDK makes one (sdk/src/create.ts): Safe v1.5.0's proxy factory,
/// setup with the owner the key's SafuOwner, and SafuMigration.deployOwners deploying it. The key signs
/// keccak256(abi.encode(owner, safeTxHash)) with safu's own signer (its SDK's wasm, through providers/safu-sign.mjs).
/// An EOA with no role in the Safe sends execTransaction with no refund fields, as safu's own gas tests do.
contract SafuGas is Script {
    using SafeHarness for ISafe;

    address internal constant PROXY_FACTORY = 0x14F2982D601c9458F93bd70B218933A6f8165e7b;
    address internal constant FALLBACK_HANDLER = 0x3EfCBb83A4A7AfcB4F68D501E2c2203a38be77f4;
    address internal constant SAFU = 0x55d142b5b04289EC9d70ffA91CA71A1ce9c96366;
    address internal constant MIGRATION = 0xdC1D82c91521aaC92ab3FB8E0bC4112D2C8C5D04;
    address internal constant OWNER_FACTORY = 0x3f4Aa8446D2BcA8B3A7D80fA7696e06AFafcd695;

    /// safu's signer: the public key of SAFU_SEED, or its signature of `digest`
    function _signer(bool sign, bytes32 digest) internal returns (bytes memory) {
        string[] memory c = new string[](sign ? 6 : 5);
        c[0] = "node";
        c[1] = vm.envString("SAFU_SIGNER");
        c[2] = vm.envString("SAFU_SDK");
        c[3] = sign ? "sign" : "pub";
        c[4] = vm.toString(vm.envBytes32("SAFU_SEED"));
        if (sign) c[5] = vm.toString(digest);
        return vm.ffi(c);
    }

    function setup() external {
        bytes32 pk = bytes32(_signer(false, 0));
        address owner = ISafuOwnerFactory(OWNER_FACTORY).ownerOf(pk);
        address[] memory owners = new address[](1);
        owners[0] = owner;
        bytes32[] memory keys = new bytes32[](1);
        keys[0] = pk;
        bytes memory init = abi.encodeCall(
            ISafe.setup,
            (
                owners,
                1,
                MIGRATION,
                abi.encodeCall(ISafuMigration.deployOwners, (keys)),
                FALLBACK_HANDLER,
                address(0),
                0,
                payable(address(0))
            )
        );
        vm.broadcast(vm.envUint("SETUP_KEY"));
        address safe = ISafeProxyFactory150(PROXY_FACTORY).createProxyWithNonce(SAFU, init, 0);
        require(owner.code.length != 0, "the SafuOwner was not deployed");
        console.log("SAFU_SAFE=%s", safe);
        console.log("SAFU_OWNER=%s", owner);
    }

    function build(uint8 kind) external {
        ISafe safe = ISafe(payable(vm.envAddress("SAFU_SAFE")));
        address owner = vm.envAddress("SAFU_OWNER");
        (address to, uint256 value, bytes memory data) = Calls.get(kind);
        SafeTx memory st;
        st.to = to;
        st.value = value;
        st.data = data;
        st.nonce = safe.nonce();
        bytes memory sig = _signer(true, keccak256(abi.encode(owner, safe.hash(st))));
        OwnerSignature[] memory sigs = new OwnerSignature[](1);
        sigs[0] = SafeHarness.contractSig(owner, sig);
        bytes memory cd = SafeHarness.execCalldata(st, SafeHarness.pack(sigs));
        console.log("SIG_BYTES=%s", sig.length);
        console.log("TO=%s", address(safe));
        console.log("DATA=%s", vm.toString(cd));
    }
}
