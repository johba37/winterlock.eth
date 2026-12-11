// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Vm} from "forge-std/Vm.sol";

/// The calls every account makes, byte for byte the same: run.sh computes them once and hands them over in the
/// environment (CALL_* variables), so no script can encode them differently.
///   kind 0: USDC.approve(SwapRouter02, max), the setup's approval (not measured)
///   kind 1: 0.01 ETH to the recipient, an EOA that already holds ETH
///   kind 2: SwapRouter02.exactInputSingle, 100 USDC for WETH in the 0.05% pool, recipient MSG_SENDER (address 1)
library Calls {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function get(uint8 kind) internal view returns (address to, uint256 value, bytes memory data) {
        if (kind == 0) return (VM.envAddress("USDC"), 0, VM.envBytes("CALL_APPROVE"));
        if (kind == 1) return (VM.envAddress("RECIPIENT"), VM.envUint("SEND_WEI"), "");
        if (kind == 2) return (VM.envAddress("ROUTER"), 0, VM.envBytes("CALL_SWAP"));
        revert("unknown kind");
    }
}
