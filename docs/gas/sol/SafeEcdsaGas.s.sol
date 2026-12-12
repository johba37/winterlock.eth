// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {ISafe} from "safe-v1.5.0/interfaces/ISafe.sol";
import {SafeHarness, SafeTx, OwnerSignature} from "../../test/utils/SafeHarness.sol";
import {Calls} from "./Calls.sol";
import {Safe141} from "./WinterlockGas.s.sol";

/// The reference Safe: the same release and setup as Winterlock's (SafeL2 v1.4.1, 1-of-1, Safe's fallback handler),
/// with one ordinary owner, an EOA, whose 65-byte ECDSA signature (r, s, v) Safe checks with ecrecover. The owner
/// sends the transaction itself, with no refund fields.
contract SafeEcdsaGas is Script {
    using SafeHarness for ISafe;

    function setup() external {
        uint256 pk = vm.envUint("SAFE_OWNER_KEY");
        vm.broadcast(pk);
        address safe = Safe141.create(vm.addr(pk), uint256(keccak256("winterlock.solo-safe.v1")));
        console.log("SAFE_ECDSA=%s", safe);
    }

    function build(uint8 kind) external view {
        uint256 pk = vm.envUint("SAFE_OWNER_KEY");
        ISafe safe = ISafe(payable(vm.envAddress("SAFE_ECDSA")));
        (address to, uint256 value, bytes memory data) = Calls.get(kind);
        SafeTx memory st;
        st.to = to;
        st.value = value;
        st.data = data;
        st.nonce = safe.nonce();
        OwnerSignature[] memory sigs = new OwnerSignature[](1);
        sigs[0] = SafeHarness.ecdsa(pk, safe.hash(st));
        bytes memory cd = SafeHarness.execCalldata(st, SafeHarness.pack(sigs));
        console.log("SIG_BYTES=%s", sigs[0].data.length);
        console.log("TO=%s", address(safe));
        console.log("DATA=%s", vm.toString(cd));
    }
}
