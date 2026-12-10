import OwnerEvm.FwdCall
import OwnerEvm.Call
import Blanc.ExecDeterminism

/-!
# What the liveness theorems assume of the calls

Names for the arguments as the code reads them (`argLen`, `argBytes`), for what copying a signature into memory costs
(`copyCost`), and for what the theorems need of a key's verifier (`VerifierRuns`, and for admin operations `KeyRuns`
and `AdminRuns`): called with the key, the digest and the signature, it answers the word 1 and uses exactly `V` gas,
on every message with no value that the owner's call can build (`Runs`). Deriving that from a verifier's own liveness
theorem (`WotsEvm.succeeds`, `LsfEvm.succeeds`) is not done (issue #48).
-/

namespace OwnerEvm

open Jaune Blanc Blanc.Lift

/-- The length of the `bytes` argument whose offset is calldata word `w`, as the code reads it: the low four bytes
of the word at that offset. -/
def argLen (sevm : Sevm) (w : Nat) : Nat := cdw sevm ((cdw sevm w + 4) % 2 ^ 256) % 2 ^ 32

/-- The bytes of the `bytes` argument whose offset is calldata word `w`: `argLen` bytes after its length word. -/
def argBytes (sevm : Sevm) (w : Nat) : Bytes :=
  List.sliceD sevm.data ((cdw sevm w + 36) % 2 ^ 256) (argLen sevm w) 0

/-- What `CALLDATACOPY` of `L` bytes to offset `i` costs, over `n` bytes of memory. -/
def copyCost (n i L : Nat) : Nat :=
  3 + 3 * ceilDiv L 32 + (calculateMemoryGasCost (memExtSize n i L) - calculateMemoryGasCost n)

/-- The verifier at `ver`, called with `key`, the digest `dig` and `sig`, answers the word 1 and uses exactly `V` gas,
on every message the owner's call can build. -/
def VerifierRuns (sevm : Sevm) (pre : Devm) (ver key dig : Nat) (sig : Bytes) (V : Nat) : Prop :=
  Runs sevm (pre.state.getCode (Nat.toB256 ver).toAdr) (toU8 (be 32 key) ++ (toU8 (be 32 dig) ++ sig)) (toU8 (be 32 1)) V

/-- `VerifierRuns` for an admin operation `op`: the digest of `op` under the next number. -/
def KeyRuns (sevm : Sevm) (pre : Devm) (ver key : Nat) (op : Owner.Op) (sig : Bytes) (V : Nat) : Prop :=
  VerifierRuns sevm pre ver key (digest (.admin (ownerOf sevm) (sto pre sevm.currentTarget 0 % 2 ^ 24 + 1) op)) sig V

/-- `KeyRuns` for the admin key. -/
def AdminRuns (sevm : Sevm) (pre : Devm) (op : Owner.Op) (sig : Bytes) (V : Nat) : Prop :=
  KeyRuns sevm pre (sto pre sevm.currentTarget 0 / 2 ^ 96) (sto pre sevm.currentTarget 1) op sig V

/-- The size of memory built by word writes from empty, by evaluation. -/
macro "msz" : tactic => `(tactic| (simp only [Mem.size_write_word_at]; decide))

/-- `MSTORE` of a word at a literal offset into memory of a known size, in a `Halts` walk: its side goals (the size,
by `msz`, and the charge) are solved once the step has met the goal. -/
macro "hmst " n:term:max c:term:max : tactic =>
  `(tactic| (hby rx_mstoreN (n := $n) (c := $c) rfl ?_ ?_ rfl
             all_goals first | (msz; done) | (decide; done) | skip))

/-- `msz` over memory `M` whose size `h : M.size = n` gives. -/
macro "mszAt " h:ident : tactic => `(tactic| (simp only [Mem.size_write_word_at, $h:ident]; try decide))

/-- `hmst` over memory whose size `h` gives. -/
macro "hmstAt " n:term:max c:term:max h:ident : tactic =>
  `(tactic| (hby rx_mstoreN (n := $n) (c := $c) rfl ?_ ?_ rfl
             all_goals first | (mszAt $h; done) | (decide; done) | skip))

/-- `KECCAK256` of a window inside memory of a known size, its side goals solved once it has met the goal. -/
macro "hkec " n:term:max c:term:max : tactic =>
  `(tactic| (hby rx_keccakN (n := $n) (c := $c) rfl rfl ?_ ?_ ?_ ?_ rfl ?_
             all_goals first | (msz; done) | (decide; done) | (wroom; done) | skip))

/-- `hkec` over memory whose size `h` gives. -/
macro "hkecAt " n:term:max c:term:max h:ident : tactic =>
  `(tactic| (hby rx_keccakN (n := $n) (c := $c) rfl rfl ?_ ?_ ?_ ?_ rfl ?_
             all_goals first | (mszAt $h; done) | (decide; done) | (wroom; done) | skip))

/-- A storage read leaves every account's code as it was. -/
theorem afterSload_code (sevm : Sevm) (x : Devm) (k : B256) (a : Adr) :
    (afterSload sevm x k).state.getCode a = x.state.getCode a :=
  afterSload_getCode sevm x k a

end OwnerEvm
