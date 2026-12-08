// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console} from "forge-std/Test.sol";
import {ISafe} from "safe-v1.5.0/interfaces/ISafe.sol";

import {WotsKey} from "../utils/WotsSigner.sol";
import {SafeHarness, SafeRelease, SafeTx, OwnerSignature} from "../utils/SafeHarness.sol";
import {CombinedOwnerBase} from "../utils/CombinedOwnerHarness.sol";

/// A token to pay refunds in: balances and transfer, nothing else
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

/// A contract that refuses every call
contract Refuser {
    fallback() external payable {
        revert("refused");
    }
}

/// Safe's refund with a CombinedOwner as the only owner of a Safe, on Safe v1.4.1 and v1.5.0. A SafeTx carries
/// safeTxGas, baseGas, gasPrice, gasToken and refundReceiver; with a gas price the Safe pays
/// (gas of the inner call + baseGas) x price to the receiver, or to whoever sent the transaction if none is named. The
/// owner's one-time signature covers those fields, so a relayer without any key of the Safe can send its transactions
/// and be paid by it.
///
/// What the tests fix:
/// - the Safe measures only the inner call. The signature check, which is most of the cost with a hash-based owner,
///   is paid for through baseGas, which the signer sets;
/// - in ETH the price is the lower of the signed price and the transaction's own, in a token the signed price;
/// - a relayer that changes a refund field gets nothing: the signature is for the fields as signed;
/// - a Safe that can't pay makes the whole transaction fail, and the signature stays good for a later try;
/// - an inner call that fails doesn't fail it: the Safe pays the refund and the nonce moves;
/// - a fixed amount can be quoted in a token of 6 decimals, through baseGas at 1 unit per gas, and in ETH at 1 wei
///   per gas;
/// - a refund in ETH can't go to a Safe from Safe v1.4.1 (it pays with `send`); from v1.5.0 it can.
///
/// Forge runs each top-level call as a transaction of its own (isolate, the default), so the gas figures include
/// intrinsic gas and the calldata floor.
abstract contract SafeCombinedOwnerRefundTest is CombinedOwnerBase {
    using SafeHarness for ISafe;

    SafeRelease internal rel;
    ISafe internal safe; // 1-of-1, the owner
    address internal recipient = makeAddr("recipient");
    address internal relayer = makeAddr("relayer");
    address internal feeAccount = makeAddr("fee account");
    uint64 internal constant START = 0;
    /// The gas price of the relayer's transactions
    uint256 internal constant TX_PRICE = 20 gwei;
    /// A signed price above it: the Safe pays at the transaction's price
    uint256 internal constant CAP = 30 gwei;
    /// Gas for the inner call, a transfer to an account that exists
    uint256 internal constant SAFE_TX_GAS = 30_000;
    /// What a relayer adds to its estimate of baseGas
    uint256 internal constant MARGIN = 1_000;

    function _version() internal pure virtual returns (string memory);

    /// Whether this release pays a refund in ETH with `send` (2,300 gas) or with a call
    function _paysWithSend() internal pure virtual returns (bool);

    function setUp() public {
        rel = SafeHarness.deployRelease(_version());
        _deployOwner();
        address[] memory list = new address[](1);
        list[0] = address(owner);
        safe = SafeHarness.createSafe(rel, list, 1, 0);
        vm.deal(address(safe), 10 ether);
        vm.deal(relayer, 10 ether);
        // steady state for the measurements: the accounts that receive exist already
        vm.deal(recipient, 1 wei);
        vm.deal(feeAccount, 1 wei);
    }

    // --- helpers ---

    function _one(address o, bytes memory data) internal pure returns (bytes memory) {
        OwnerSignature[] memory sigs = new OwnerSignature[](1);
        sigs[0] = SafeHarness.contractSig(o, data);
        return SafeHarness.pack(sigs);
    }

    /// A transfer of 1 gwei at the Safe's nonce with the given refund fields
    function _refundTx(uint256 baseGas, uint256 gasPrice, address gasToken, address receiver)
        internal
        view
        returns (SafeTx memory st)
    {
        st = SafeHarness.transfer(recipient, 1 gwei, safe.nonce());
        st.safeTxGas = SAFE_TX_GAS;
        st.baseGas = baseGas;
        st.gasPrice = gasPrice;
        st.gasToken = gasToken;
        st.refundReceiver = receiver;
    }

    /// The owner's signatures blob for `st`: a one-time key of the main key's tree `t`
    function _sign(WotsKey memory t, SafeTx memory st) internal view returns (bytes memory) {
        return _one(address(owner), _txSig(t, 0, START, address(safe), st, safe.hash(st)));
    }

    /// The relayer sends `cd` to the Safe at TX_PRICE, as a transaction of its own
    function _relay(bytes memory cd) internal returns (bool ok, bytes memory ret, uint256 gasUsed) {
        return _relayAt(cd, TX_PRICE);
    }

    function _relayAt(bytes memory cd, uint256 price) internal returns (bool ok, bytes memory ret, uint256 gasUsed) {
        vm.txGasPrice(price);
        vm.prank(relayer, relayer);
        (ok, ret) = address(safe).call(cd);
        gasUsed = vm.lastCallGas().gasTotalUsed;
    }

    /// The main key's tree, enrolled, and the Safe's first transaction done: it writes the nonce for the first time,
    /// which later ones don't
    function _ready() internal returns (WotsKey memory t) {
        t = _tree("main", 0, 0, address(safe), START);
        assertTrue(_enrollF(address(safe), 0, 0, t, START, mainSk), "enrolment failed");
        SafeTx memory st = SafeHarness.transfer(recipient, 1 gwei, safe.nonce());
        (bool ok,,) = _relay(SafeHarness.execCalldata(st, _sign(t, st)));
        assertTrue(ok, "first transfer failed");
    }

    // --- refunds in ETH ---

    /// Without baseGas the Safe pays for the inner call only, far less than the transaction costs. With baseGas set
    /// to the rest, from the first measurement, the refund covers the transaction.
    function test_baseGasCoversTheSignatureCheck() public {
        WotsKey memory t = _ready();

        // baseGas 0: the Safe pays for the inner call alone
        SafeTx memory st = _refundTx(0, CAP, address(0), feeAccount);
        uint256 safeBefore = address(safe).balance;
        uint256 feeBefore = feeAccount.balance;
        (bool ok,, uint256 gas0) = _relay(SafeHarness.execCalldata(st, _sign(t, st)));
        assertTrue(ok, "transfer with a refund failed");
        uint256 paid0 = feeAccount.balance - feeBefore;
        assertEq(safeBefore - address(safe).balance, 1 gwei + paid0, "the Safe pays the transfer and the refund");
        assertGt(paid0, 0, "no refund");
        assertEq(paid0 % TX_PRICE, 0, "paid at the transaction's price, which is below the signed one");
        uint256 inner = paid0 / TX_PRICE;
        assertLe(inner, SAFE_TX_GAS, "the inner call is within safeTxGas");
        assertLt(paid0, gas0 * TX_PRICE, "the inner call alone is less than the transaction costs");

        // baseGas = the transaction without the inner call, plus a margin
        uint256 baseGas = gas0 - inner + MARGIN;
        st = _refundTx(baseGas, CAP, address(0), feeAccount);
        feeBefore = feeAccount.balance;
        (bool ok1,, uint256 gas1) = _relay(SafeHarness.execCalldata(st, _sign(t, st)));
        assertTrue(ok1, "transfer with baseGas failed");
        uint256 paid1 = feeAccount.balance - feeBefore;
        assertGe(paid1, gas1 * TX_PRICE, "the refund covers the transaction");
        assertLe(paid1, (gas1 + 2 * MARGIN) * TX_PRICE, "and stays within the margin");

        console.log(string.concat("Safe ", _version(), ", a transfer with a refund, at 20 gwei"));
        console.log(
            string.concat("  transaction gas ", vm.toString(gas1), ", of which the inner call ", vm.toString(inner))
        );
        console.log(
            string.concat("  baseGas signed ", vm.toString(baseGas), " (measured rest + ", vm.toString(MARGIN), ")")
        );
        console.log(
            string.concat("  refund ", vm.toString(paid1), " wei for a cost of ", vm.toString(gas1 * TX_PRICE), " wei")
        );
        console.log(
            string.concat(
                "  with baseGas 0 the refund was ", vm.toString(paid0), " wei for ", vm.toString(gas0 * TX_PRICE)
            )
        );
    }

    /// No receiver named: the Safe pays whoever sent the transaction.
    function test_refundGoesToTheSender() public {
        WotsKey memory t = _ready();
        SafeTx memory st = _refundTx(150_000, CAP, address(0), address(0));
        uint256 safeBefore = address(safe).balance;
        uint256 relayerBefore = relayer.balance;
        uint256 feeBefore = feeAccount.balance;
        (bool ok,, uint256 gasUsed) = _relay(SafeHarness.execCalldata(st, _sign(t, st)));
        assertTrue(ok, "transfer failed");
        uint256 paid = safeBefore - address(safe).balance - 1 gwei;
        assertGt(paid, 150_000 * TX_PRICE, "the refund includes baseGas");
        assertEq(feeAccount.balance, feeBefore, "nobody else is paid");
        // the relayer has the refund, less its own gas if the test chain charges it
        assertLe(relayer.balance, relayerBefore + paid, "more than the refund");
        assertGe(relayer.balance + gasUsed * TX_PRICE, relayerBefore + paid, "less than the refund");
    }

    /// A signed price below the transaction's: the Safe pays at the signed price, and the sender bears the rest.
    function test_signedPriceIsACap() public {
        WotsKey memory t = _ready();
        uint256 low = 5 gwei;
        SafeTx memory st = _refundTx(100_000, low, address(0), feeAccount);
        uint256 feeBefore = feeAccount.balance;
        (bool ok,,) = _relay(SafeHarness.execCalldata(st, _sign(t, st)));
        assertTrue(ok, "transfer failed");
        uint256 paid = feeAccount.balance - feeBefore;
        assertEq(paid % low, 0, "paid at the signed price");
        assertGt(paid / low, 100_000, "baseGas and the inner call");
        assertLe(paid / low, 100_000 + SAFE_TX_GAS, "and no more");
    }

    /// A fixed amount in ETH. At a signed price of 1 wei per gas, below any transaction's own, the Safe pays
    /// (inner call + baseGas) wei whatever the gas price of the day: baseGas is the amount in wei. The inner call
    /// adds its gas in wei, which is nothing.
    function test_fixedAmountInEth() public {
        WotsKey memory t = _ready();
        uint256 quote = 0.0004 ether;
        SafeTx memory st = _refundTx(quote, 1, address(0), feeAccount);
        uint256 feeBefore = feeAccount.balance;
        (bool ok,,) = _relayAt(SafeHarness.execCalldata(st, _sign(t, st)), TX_PRICE);
        assertTrue(ok, "transfer failed");
        uint256 paid = feeAccount.balance - feeBefore;
        assertGe(paid, quote, "less than the amount quoted");
        assertLe(paid, quote + SAFE_TX_GAS, "more than the amount and the inner call's gas in wei");

        // the same amount at fifty times the gas price
        st = _refundTx(quote, 1, address(0), feeAccount);
        feeBefore = feeAccount.balance;
        (ok,,) = _relayAt(SafeHarness.execCalldata(st, _sign(t, st)), 50 * TX_PRICE);
        assertTrue(ok, "transfer at the higher gas price failed");
        assertEq(feeAccount.balance - feeBefore, paid, "the amount moved with the gas price");
    }

    /// A Safe as the receiver of a refund in ETH. Safe v1.4.1 pays with `send`, which passes 2,300 gas, and a Safe's
    /// proxy needs more than that to take ETH: the transaction fails (GS011). Safe v1.5.0 pays with a call, and the
    /// receiving Safe takes it. A refund in a token has no such limit on either.
    function test_ethRefundToASafe() public {
        WotsKey memory t = _ready();
        address[] memory list = new address[](1);
        list[0] = makeAddr("owner of the fee Safe");
        address feeSafe = address(SafeHarness.createSafe(rel, list, 1, 7));
        uint256 nonce = safe.nonce();

        SafeTx memory st = _refundTx(150_000, CAP, address(0), feeSafe);
        (bool ok, bytes memory ret,) = _relay(SafeHarness.execCalldata(st, _sign(t, st)));
        if (_paysWithSend()) {
            assertFalse(ok, "a Safe took a refund sent with 2,300 gas");
            assertEq(ret, abi.encodeWithSignature("Error(string)", "GS011"));
            assertEq(safe.nonce(), nonce, "the failed transaction moved the nonce");
            assertEq(feeSafe.balance, 0);
        } else {
            assertTrue(ok, "a refund in ETH to a Safe failed");
            assertGt(feeSafe.balance, 150_000 * TX_PRICE, "no refund");
        }

        RefundToken token = new RefundToken(address(safe), 1e12);
        st = _refundTx(150_000, 1, address(token), feeSafe);
        (ok,,) = _relay(SafeHarness.execCalldata(st, _sign(t, st)));
        assertTrue(ok, "a refund in a token to a Safe failed");
        assertGt(token.balanceOf(feeSafe), 150_000, "no refund");
    }

    // --- a refund in a token ---

    /// With a gasToken the Safe pays (inner call + baseGas) x the signed price in that token, whatever the
    /// transaction's own gas price, and no ETH beyond the transfer.
    function test_refundInAToken() public {
        WotsKey memory t = _ready();
        RefundToken token = new RefundToken(address(safe), 1e24);
        uint256 perGas = 7;
        SafeTx memory st = _refundTx(100_000, perGas, address(token), feeAccount);
        uint256 safeBefore = address(safe).balance;
        uint256 feeBefore = feeAccount.balance;
        (bool ok,,) = _relay(SafeHarness.execCalldata(st, _sign(t, st)));
        assertTrue(ok, "transfer failed");
        uint256 paid = token.balanceOf(feeAccount);
        assertEq(paid, 1e24 - token.balanceOf(address(safe)), "the Safe's tokens went to the receiver");
        assertEq(paid % perGas, 0, "paid at the signed price");
        assertGt(paid / perGas, 100_000, "baseGas and the inner call");
        assertLe(paid / perGas, 100_000 + SAFE_TX_GAS, "and no more");
        assertEq(safeBefore - address(safe).balance, 1 gwei, "no ETH beyond the transfer");
        assertEq(feeAccount.balance, feeBefore, "no ETH to the receiver");
    }

    /// A fixed amount in a token of 6 decimals, as a relayer would quote it. At 1 unit per gas the Safe pays
    /// (inner call + baseGas) units, so baseGas = the amount - the inner call's gas, and the Safe pays the amount
    /// quoted. An error in the estimate of the inner call moves it by one unit (a millionth of a coin) per gas, and
    /// no amount below the inner call's gas in units can be quoted.
    function test_fixedAmountInAToken() public {
        WotsKey memory t = _ready();
        RefundToken token = new RefundToken(address(safe), 1e12);
        // the inner call's gas, from a first transaction at baseGas 0: the Safe pays just that many units
        SafeTx memory st = _refundTx(0, 1, address(token), feeAccount);
        (bool ok,,) = _relay(SafeHarness.execCalldata(st, _sign(t, st)));
        assertTrue(ok, "transfer failed");
        uint256 inner = token.balanceOf(feeAccount);
        assertGt(inner, 0, "no refund");
        assertLe(inner, SAFE_TX_GAS, "the inner call is within safeTxGas");

        uint256 quote = 600_000; // 0.60 of a coin with 6 decimals
        st = _refundTx(quote - inner, 1, address(token), feeAccount);
        (bool ok1,, uint256 gasUsed) = _relay(SafeHarness.execCalldata(st, _sign(t, st)));
        assertTrue(ok1, "transfer at the quote failed");
        assertEq(token.balanceOf(feeAccount) - inner, quote, "the Safe paid the amount quoted");
        console.log(string.concat("Safe ", _version(), ", a transfer with a refund in a token (a minimal one)"));
        console.log(string.concat("  transaction gas ", vm.toString(gasUsed), ", paid ", vm.toString(quote), " units"));
    }

    // --- what a relayer can't do ---

    /// The signature is for the refund fields as signed: with another receiver, baseGas, price or token the Safe
    /// refuses it (GS024, the owner's signature doesn't count). As signed, it goes through.
    function test_changedRefundIsRefused() public {
        WotsKey memory t = _ready();
        SafeTx memory st = _refundTx(150_000, CAP, address(0), feeAccount);
        bytes memory sigs = _sign(t, st);
        uint256 nonce = safe.nonce();

        SafeTx memory changed = _refundTx(150_000, CAP, address(0), relayer);
        _refused(SafeHarness.execCalldata(changed, sigs));
        changed = _refundTx(1_500_000, CAP, address(0), feeAccount);
        _refused(SafeHarness.execCalldata(changed, sigs));
        changed = _refundTx(150_000, 10 * CAP, address(0), feeAccount);
        _refused(SafeHarness.execCalldata(changed, sigs));
        changed = _refundTx(150_000, CAP, address(new RefundToken(address(safe), 1e24)), feeAccount);
        _refused(SafeHarness.execCalldata(changed, sigs));
        assertEq(safe.nonce(), nonce, "a refused transaction moved the nonce");

        (bool ok,,) = _relay(SafeHarness.execCalldata(st, sigs));
        assertTrue(ok, "the transaction as signed failed");
        assertEq(safe.nonce(), nonce + 1);
    }

    function _refused(bytes memory cd) internal {
        (bool ok, bytes memory ret,) = _relay(cd);
        assertFalse(ok, "transaction taken");
        assertEq(ret, abi.encodeWithSignature("Error(string)", "GS024"));
    }

    /// A Safe that can't pay the refund: the whole transaction fails (GS011), nothing moves, and the same signature
    /// works once the Safe has the funds. The relayer has lost the gas of the failed try, so it simulates first.
    function test_safeThatCannotPay() public {
        WotsKey memory t = _ready();
        SafeTx memory st = _refundTx(150_000, CAP, address(0), feeAccount);
        bytes memory cd = SafeHarness.execCalldata(st, _sign(t, st));
        uint256 nonce = safe.nonce();
        uint256 recipientBefore = recipient.balance;
        uint256 feeBefore = feeAccount.balance;

        vm.deal(address(safe), 1 gwei); // the transfer, and nothing for the refund
        (bool ok, bytes memory ret,) = _relay(cd);
        assertFalse(ok, "a Safe without funds paid a refund");
        assertEq(ret, abi.encodeWithSignature("Error(string)", "GS011"));
        assertEq(safe.nonce(), nonce, "the failed transaction moved the nonce");
        assertEq(recipient.balance, recipientBefore, "the transfer happened");
        assertEq(feeAccount.balance, feeBefore, "a refund was paid");

        vm.deal(address(safe), 1 ether);
        (ok,,) = _relay(cd);
        assertTrue(ok, "the same signature failed with funds");
        assertEq(recipient.balance, recipientBefore + 1 gwei);
        assertGt(feeAccount.balance, feeBefore, "no refund");
    }

    /// With a refund set, an inner call that fails doesn't fail the transaction: the Safe reports false, moves its
    /// nonce and pays the refund. The one-time key is used up, so whoever signs simulates the inner call first.
    function test_failingInnerCallStillPays() public {
        WotsKey memory t = _ready();
        Refuser refuser = new Refuser();
        SafeTx memory st = SafeHarness.call(address(refuser), hex"01", safe.nonce());
        st.safeTxGas = SAFE_TX_GAS;
        st.baseGas = 150_000;
        st.gasPrice = CAP;
        st.refundReceiver = feeAccount;
        bytes memory cd = SafeHarness.execCalldata(st, _sign(t, st));
        uint256 nonce = safe.nonce();
        uint256 feeBefore = feeAccount.balance;

        (bool ok, bytes memory ret,) = _relay(cd);
        assertTrue(ok, "the transaction failed");
        assertFalse(abi.decode(ret, (bool)), "the Safe reported success");
        assertEq(safe.nonce(), nonce + 1, "the nonce didn't move");
        assertGt(feeAccount.balance - feeBefore, 150_000 * TX_PRICE, "no refund for the failed call");
        _refused(cd); // the signature went with the nonce
    }
}

contract SafeCombinedOwnerRefundV141Test is SafeCombinedOwnerRefundTest {
    function _version() internal pure override returns (string memory) {
        return "v1.4.1";
    }

    function _paysWithSend() internal pure override returns (bool) {
        return true;
    }
}

contract SafeCombinedOwnerRefundV150Test is SafeCombinedOwnerRefundTest {
    function _version() internal pure override returns (string memory) {
        return "v1.5.0";
    }

    function _paysWithSend() internal pure override returns (bool) {
        return false;
    }
}
