// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console} from "forge-std/Test.sol";
import {ISafe} from "safe-v1.5.0/interfaces/ISafe.sol";

import {IAdminOwner} from "../../src/safe/IAdminOwner.sol";
import {AdminOwnerDeployment} from "../../script/DeployAdminOwner.s.sol";
import {WotsKey} from "../utils/WotsSigner.sol";
import {StatelessKey, StatelessSigner} from "../utils/StatelessSigner.sol";
import {StatelessSignerF} from "../utils/StatelessSignerF.sol";
import {SafeHarness, SafeRelease, SafeTx, OwnerSignature} from "../utils/SafeHarness.sol";
import {AdminOwnerBase} from "../utils/AdminOwnerHarness.sol";

/// A token with balances and transfer only, for refunds in a token
contract RefundToken {
    mapping(address account => uint256) public balanceOf;

    constructor(address to, uint256 amount) {
        balanceOf[to] = amount;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

/// What a Safe transaction costs besides its inner call, with AdminOwner and ECDSA signers: what a SafeTx's baseGas
/// pays for when the Safe refunds the account that sends it, in ETH. The app sets baseGas before anyone signs, from a gas
/// table (app/src/lib/refund-gas.ts, GAS and baseGasFor); these tests measure the transaction and check that the table's
/// estimate covers it, and by at most 15% more. Safe v1.4.1 and v1.5.0, each as Safe and as SafeL2 (whose
/// execTransaction logs the whole transaction; Safe's app deploys it on Sepolia). Gas on forge's own schedule (Prague):
/// a chain that prices gas otherwise needs the table's margin, or a table of its own.
/// The table was measured with the earlier CombinedOwner signers (until December 2026, tag pre-cleanup-2026-12); an
/// AdminOwner signer, a device's one-time key checked by the same WotsVerifierD6, is checked against the same terms
/// (`combined` in the table: one hash-based owner's signature).
abstract contract SafeRefundGasTest is AdminOwnerBase {
    using SafeHarness for ISafe;

    SafeRelease internal rel;
    address internal recipient = makeAddr("recipient");
    address internal relayer = makeAddr("relayer");
    uint256 internal constant TX_PRICE = 20 gwei;
    uint256 internal constant CAP = 30 gwei;
    uint256 internal constant SAFE_TX_GAS = 30_000;
    uint256 internal constant EOA_PK = 0xA11CE;
    uint256 internal salt;

    // app/src/lib/refund-gas.ts, GAS and MARGIN_PERCENT
    uint256 internal constant GAS_SAFE = 31_500;
    uint256 internal constant GAS_COMBINED = 72_750; // at height 4
    uint256 internal constant GAS_PER_LEVEL = 330;
    uint256 internal constant GAS_EOA = 6_100;
    uint256 internal constant GAS_FIRST_NONCE = 17_100;
    uint256 internal constant GAS_L2 = 2_400;
    uint256 internal constant GAS_L2_PER_TWO_BYTES = 21;
    uint256 internal constant MARGIN_PERCENT = 10;
    uint256 internal constant GAS_COLD_RECEIVER = 2_600;
    uint256 internal constant GAS_TOKEN_REFUND = 17_400; // USDC's FiatToken, cold: more than RefundToken
    uint256 internal constant GAS_NEW_RECEIVER_TOKEN = 17_100;
    uint256 internal constant GAS_NEW_RECEIVER_ETH = 25_000;

    function _version() internal pure virtual returns (string memory);

    function _l2() internal pure virtual returns (bool) {
        return false;
    }

    /// LeanSphincsFVerifier, for the admin keys and the device's key
    address internal verifier;
    /// Two owners' admin keys, and the device key both pair in slot 1 (leanSphincs-f keys, kept: their keygen is costly)
    StatelessKey[2] internal adminSks;
    StatelessKey internal deviceSk;
    IAdminOwner[2] internal owners;

    function setUp() public {
        rel = SafeHarness.deployRelease(_version());
        if (_l2()) rel.singleton = vm.deployCode(SafeHarness.artifact(_version(), "SafeL2"));
        _deployShared();
        verifier = AdminOwnerDeployment.deployKeyVerifierF();
        deviceSk = StatelessSignerF.testKey("refund gas: device");
        bytes32 device = StatelessSigner.publicKey(deviceSk);
        for (uint256 i; i < 2; ++i) {
            adminSks[i] = StatelessSignerF.testKey(string(abi.encode("refund gas: admin", i)));
            owners[i] = _deployOwner(verifier, StatelessSigner.publicKey(adminSks[i]));
            // operation 1: the device's key in slot 1
            bytes memory sig = StatelessSigner.sign(adminSks[i], _slotDigest(owners[i], 1, 1, verifier, device));
            owners[i].setSlot(1, verifier, device, sig);
        }
        vm.deal(relayer, 100 ether);
        vm.deal(recipient, 1 wei);
    }

    /// The device's tree of height h for `safe` under owner o's slot 1 (setting 1), from nonce 0, enrolled
    function _enrol(IAdminOwner o, string memory label, address safe, uint256 h) internal returns (WotsKey memory t) {
        t = _tree(o, label, safe, 1, 1, 0, h);
        bytes32 digest = _treeDigest(o, safe, 1, 1, t.root, h, 0);
        o.enroll(safe, 1, t.root, h, 0, StatelessSigner.sign(deviceSk, digest));
    }

    function _relay(ISafe to, bytes memory cd) internal returns (bool ok, uint256 gasUsed) {
        vm.txGasPrice(TX_PRICE);
        vm.prank(relayer, relayer);
        (ok,) = address(to).call(cd);
        gasUsed = vm.lastCallGas().gasTotalUsed;
    }

    struct Run {
        uint256 total;
        uint256 inner;
        uint256 cdLen;
        uint256 cdStd;
        uint256 cdFloor;
    }

    IAdminOwner[] internal os;
    WotsKey[] internal ts;
    ISafe internal safe;
    uint256 internal eoaCount;

    /// A Safe of `combined` AdminOwners (the device's trees of height h) and `eoas` EOAs (0 or 1), all signing
    function _setup(uint256 combined, uint256 eoas, uint256 h) internal {
        delete os;
        delete ts;
        eoaCount = eoas;
        for (uint256 i; i < combined; ++i) {
            os.push(owners[i]);
        }
        address[] memory list = new address[](combined + eoas);
        for (uint256 i; i < combined; ++i) {
            list[i] = address(os[i]);
        }
        if (eoas == 1) list[combined] = vm.addr(EOA_PK);
        safe = SafeHarness.createSafe(rel, list, list.length, ++salt);
        vm.deal(address(safe), 10 ether);
        for (uint256 i; i < combined; ++i) {
            ts.push(_enrol(os[i], vm.toString(i), address(safe), h));
        }
    }

    /// A transfer with a refund to the sender, at the Safe's nonce after one plain transfer if `warm`
    function _measure(uint256 combined, uint256 eoas, uint256 h, bool warm) internal returns (Run memory r) {
        _setup(combined, eoas, h);
        if (warm) {
            SafeTx memory first = SafeHarness.transfer(recipient, 1 gwei, 0);
            (bool ok0,) = _relay(safe, SafeHarness.execCalldata(first, _sigs(first)));
            assertTrue(ok0, "first transfer failed");
        }
        SafeTx memory st = SafeHarness.transfer(recipient, 1 gwei, safe.nonce());
        st.safeTxGas = SAFE_TX_GAS;
        st.gasPrice = CAP;
        st.refundReceiver = relayer;
        bytes memory cd = SafeHarness.execCalldata(st, _sigs(st));
        uint256 before = address(safe).balance;
        (bool ok, uint256 gasUsed) = _relay(safe, cd);
        assertTrue(ok, "transfer with a refund failed");
        r.total = gasUsed;
        r.inner = (before - address(safe).balance - 1 gwei) / TX_PRICE;
        _calldata(r, cd);
        _log(r, combined, eoas, h, warm);
        _check(r, _tableExec(r, combined, eoas, h, warm), 15);
    }

    /// A transfer at the Safe's second nonce whose refund goes to an account that isn't the sender, as a relayer's
    /// does: in ETH or in RefundToken (balances and transfer only), to a receiver that holds some already or none.
    /// The table's token term is USDC's (FiatToken behind its proxy, measured on a fork of Sepolia:
    /// relayer/test/fork.test.ts), which costs more than RefundToken: for a token the check allows 25% over.
    function _measureReceiver(bool token, bool empty) internal returns (Run memory r) {
        (SafeTx memory st, RefundToken t) = _receiverTx(token, empty);
        r = _runRefund(st, t);
        console.log(
            string.concat(
                "refund ", token ? "in a token" : "in ETH", empty ? " to an empty receiver" : " to a receiver"
            )
        );
        _log(r, 1, 0, 4, true);
        uint256 extra = GAS_COLD_RECEIVER + (token ? GAS_TOKEN_REFUND : 0);
        if (empty) extra += token ? GAS_NEW_RECEIVER_TOKEN : GAS_NEW_RECEIVER_ETH;
        _check(r, _tableExec(r, 1, 0, 4, true) + extra, token ? 25 : 15);
    }

    /// A 1-of-1 Safe after its first transfer, and its next transfer with a refund to the receiver
    function _receiverTx(bool token, bool empty) internal returns (SafeTx memory st, RefundToken t) {
        _setup(1, 0, 4);
        SafeTx memory first = SafeHarness.transfer(recipient, 1 gwei, 0);
        (bool ok0,) = _relay(safe, SafeHarness.execCalldata(first, _sigs(first)));
        assertTrue(ok0, "first transfer failed");
        address receiver = makeAddr(empty ? "empty receiver" : "fee account");
        if (token) {
            t = new RefundToken(address(safe), 1e12);
            if (!empty) {
                vm.prank(address(safe));
                // forge-lint: disable-next-line(erc20-unchecked-transfer)
                t.transfer(receiver, 1);
            }
        } else if (!empty) {
            vm.deal(receiver, 1 wei);
        }
        st = SafeHarness.transfer(recipient, 1 gwei, safe.nonce());
        st.safeTxGas = SAFE_TX_GAS;
        // a token at 1 unit per gas, as the relayer quotes: the Safe pays the inner call's gas in units
        st.gasPrice = token ? 1 : CAP;
        st.gasToken = address(t);
        st.refundReceiver = receiver;
    }

    /// Sends `st` with a refund in `t` (none: ETH) and measures it
    function _runRefund(SafeTx memory st, RefundToken t) internal returns (Run memory r) {
        bool token = address(t) != address(0);
        bytes memory cd = SafeHarness.execCalldata(st, _sigs(st));
        uint256 before = token ? t.balanceOf(address(safe)) : address(safe).balance;
        (bool ok, uint256 gasUsed) = _relay(safe, cd);
        assertTrue(ok, "transfer with a refund failed");
        r.total = gasUsed;
        r.inner = token ? before - t.balanceOf(address(safe)) : (before - address(safe).balance - 1 gwei) / TX_PRICE;
        _calldata(r, cd);
    }

    function _calldata(Run memory r, bytes memory cd) internal pure {
        r.cdLen = cd.length;
        uint256 zeros;
        for (uint256 i; i < cd.length; ++i) {
            if (cd[i] == 0) ++zeros;
        }
        r.cdStd = 4 * zeros + 16 * (cd.length - zeros);
        r.cdFloor = 10 * (zeros + 4 * (cd.length - zeros));
    }

    /// The table's execution gas for this transaction, before the margin
    function _tableExec(Run memory r, uint256 combined, uint256 eoas, uint256 h, bool warm)
        internal
        pure
        returns (uint256 exec)
    {
        exec = GAS_SAFE + combined * (GAS_COMBINED + GAS_PER_LEVEL * h - GAS_PER_LEVEL * 4) + eoas * GAS_EOA;
        if (!warm) exec += GAS_FIRST_NONCE;
        if (_l2()) exec += GAS_L2 + GAS_L2_PER_TWO_BYTES * r.cdLen / 2;
    }

    /// The app's baseGas for this transaction, from its real calldata and the table's execution gas `exec` (with any
    /// terms for the refund's receiver), covers what isn't the inner call, by at most `maxOver` percent
    function _check(Run memory r, uint256 exec, uint256 maxOver) internal pure {
        exec += exec * MARGIN_PERCENT / 100;
        uint256 baseGas = 21_000 + r.cdStd + exec;
        uint256 rest = r.total - r.inner;
        console.log(string.concat("  the app's baseGas ", vm.toString(baseGas), " for ", vm.toString(rest)));
        assertGe(baseGas, rest, "the app's baseGas doesn't cover the transaction");
        assertLe(baseGas * 100, rest * (100 + maxOver), "the app's baseGas is too far over");
    }

    function _log(Run memory r, uint256 combined, uint256 eoas, uint256 h, bool warm) internal pure {
        console.log(
            string.concat(
                _version(),
                _l2() ? " L2" : "",
                " combined ",
                vm.toString(combined),
                " eoa ",
                vm.toString(eoas),
                " h ",
                vm.toString(h),
                warm ? " warm" : " first"
            )
        );
        console.log(
            string.concat(
                "  total ",
                vm.toString(r.total),
                " inner ",
                vm.toString(r.inner),
                " rest ",
                vm.toString(r.total - r.inner),
                " cd ",
                vm.toString(r.cdLen),
                " std ",
                vm.toString(r.cdStd),
                " exec-rest ",
                vm.toString(r.total - r.inner - 21_000 - r.cdStd),
                " floor ",
                vm.toString(21_000 + r.cdFloor)
            )
        );
    }

    function _sigs(SafeTx memory st) internal view returns (bytes memory) {
        bytes32 hash = safe.hash(st);
        OwnerSignature[] memory sigs = new OwnerSignature[](os.length + eoaCount);
        for (uint256 i; i < os.length; ++i) {
            sigs[i] = SafeHarness.contractSig(address(os[i]), _txSig(ts[i], 0, 0, 1, address(safe), st, hash));
        }
        if (eoaCount == 1) sigs[os.length] = SafeHarness.ecdsa(EOA_PK, hash);
        return SafeHarness.pack(sigs);
    }

    function test_measure_1_h2() public {
        _measure(1, 0, 2, true);
    }

    function test_measure_1_h4() public {
        _measure(1, 0, 4, true);
    }

    function test_measure_1_h6() public {
        _measure(1, 0, 6, true);
    }

    function test_measure_1_h4_first() public {
        _measure(1, 0, 4, false);
    }

    function test_measure_2_h4() public {
        _measure(2, 0, 4, true);
    }

    function test_measure_2_h6() public {
        _measure(2, 0, 6, true);
    }

    function test_measure_1_eoa_h4() public {
        _measure(1, 1, 4, true);
    }

    function test_measure_receiver_eth() public {
        _measureReceiver(false, false);
    }

    function test_measure_receiver_eth_empty() public {
        _measureReceiver(false, true);
    }

    function test_measure_receiver_token() public {
        _measureReceiver(true, false);
    }

    function test_measure_receiver_token_empty() public {
        _measureReceiver(true, true);
    }
}

contract SafeRefundGasV141Test is SafeRefundGasTest {
    function _version() internal pure override returns (string memory) {
        return "v1.4.1";
    }
}

contract SafeRefundGasV150Test is SafeRefundGasTest {
    function _version() internal pure override returns (string memory) {
        return "v1.5.0";
    }
}

contract SafeRefundGasV141L2Test is SafeRefundGasTest {
    function _version() internal pure override returns (string memory) {
        return "v1.4.1";
    }

    function _l2() internal pure override returns (bool) {
        return true;
    }
}

contract SafeRefundGasV150L2Test is SafeRefundGasTest {
    function _version() internal pure override returns (string memory) {
        return "v1.5.0";
    }

    function _l2() internal pure override returns (bool) {
        return true;
    }
}
