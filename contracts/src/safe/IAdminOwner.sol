// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice The calls AdminOwner takes (its code is one fallback, so this interface is its ABI) and its events.
///         What each call does and what the keys sign: AdminOwner.sol.
interface IAdminOwner {
    /// Admin operation `number` set `slot`: to (verifier, key), or with both zero to empty
    event SlotSet(uint256 indexed number, uint256 indexed slot, address verifier, bytes32 key);
    /// Admin operation `number` expected `slot` to hold (wasVerifier, wasKey), or with both zero to be empty, found
    /// something else there, and changed nothing
    event SlotUnchanged(uint256 indexed number, uint256 indexed slot, address wasVerifier, bytes32 wasKey);
    /// Admin operation `number` made (verifier, key) the admin key, and with `reset` emptied every slot
    event Updated(uint256 indexed number, address verifier, bytes32 key, bool reset);
    /// The key in `slot`, at the slot's `setting`, enrolled a tree for `safe`
    event Enrolled(
        address indexed safe, uint256 indexed slot, uint256 setting, bytes32 root, uint256 height, uint256 start
    );

    function setSlot(
        uint256 slot,
        address wasVerifier,
        bytes32 wasKey,
        address verifier,
        bytes32 key,
        bytes calldata signature
    ) external;

    function update(address verifier, bytes32 key, bool reset, bytes calldata signature, bytes calldata newSignature)
        external;

    function enroll(address safe, uint256 slot, bytes32 root, uint256 height, uint256 start, bytes calldata signature)
        external;

    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4);

    function isValidSignature(bytes calldata data, bytes calldata signature) external view returns (bytes4);
}
