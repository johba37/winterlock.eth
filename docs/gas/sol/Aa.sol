// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// ERC-4337 as Ethereum mainnet runs it: the canonical EntryPoints, the user operation of each version, and the
/// handleOps call a bundler sends with one operation in it.

/// EntryPoint v0.7 and v0.8
struct PackedUserOperation {
    address sender;
    uint256 nonce;
    bytes initCode;
    bytes callData;
    bytes32 accountGasLimits;
    uint256 preVerificationGas;
    bytes32 gasFees;
    bytes paymasterAndData;
    bytes signature;
}

interface IEntryPointV8 {
    function handleOps(PackedUserOperation[] calldata ops, address payable beneficiary) external;
    function getUserOpHash(PackedUserOperation calldata userOp) external view returns (bytes32);
    function getNonce(address sender, uint192 key) external view returns (uint256);
}

/// EntryPoint v0.6
struct UserOperationV6 {
    address sender;
    uint256 nonce;
    bytes initCode;
    bytes callData;
    uint256 callGasLimit;
    uint256 verificationGasLimit;
    uint256 preVerificationGas;
    uint256 maxFeePerGas;
    uint256 maxPriorityFeePerGas;
    bytes paymasterAndData;
    bytes signature;
}

interface IEntryPointV6 {
    function handleOps(UserOperationV6[] calldata ops, address payable beneficiary) external;
    function getUserOpHash(UserOperationV6 calldata userOp) external view returns (bytes32);
    function getNonce(address sender, uint192 key) external view returns (uint256);
}

/// The same gas fields for every account's operations. They set the prefund and what the bundler is paid, not the gas
/// the transaction uses; each limit is well above what the operations need.
library Aa {
    address internal constant ENTRY_POINT_V06 = 0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789;
    address internal constant ENTRY_POINT_V08 = 0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108;

    uint256 internal constant CALL_GAS = 300_000;
    uint256 internal constant PRE_VERIFICATION_GAS = 400_000;
    uint256 internal constant MAX_PRIORITY_FEE = 0.1 gwei;
    uint256 internal constant MAX_FEE = 1 gwei;

    function v8(address sender, uint256 nonce, bytes memory initCode, bytes memory callData, uint256 verificationGas)
        internal
        pure
        returns (PackedUserOperation memory op)
    {
        op.sender = sender;
        op.nonce = nonce;
        op.initCode = initCode;
        op.callData = callData;
        op.accountGasLimits = bytes32((verificationGas << 128) | CALL_GAS);
        op.preVerificationGas = PRE_VERIFICATION_GAS;
        op.gasFees = bytes32((MAX_PRIORITY_FEE << 128) | MAX_FEE);
    }

    function handleOpsV8(PackedUserOperation memory op, address beneficiary) internal pure returns (bytes memory) {
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        return abi.encodeCall(IEntryPointV8.handleOps, (ops, payable(beneficiary)));
    }

    function v6(address sender, uint256 nonce, bytes memory initCode, bytes memory callData, uint256 verificationGas)
        internal
        pure
        returns (UserOperationV6 memory op)
    {
        op.sender = sender;
        op.nonce = nonce;
        op.initCode = initCode;
        op.callData = callData;
        op.callGasLimit = CALL_GAS;
        op.verificationGasLimit = verificationGas;
        op.preVerificationGas = PRE_VERIFICATION_GAS;
        op.maxFeePerGas = MAX_FEE;
        op.maxPriorityFeePerGas = MAX_PRIORITY_FEE;
    }

    function handleOpsV6(UserOperationV6 memory op, address beneficiary) internal pure returns (bytes memory) {
        UserOperationV6[] memory ops = new UserOperationV6[](1);
        ops[0] = op;
        return abi.encodeCall(IEntryPointV6.handleOps, (ops, payable(beneficiary)));
    }
}
