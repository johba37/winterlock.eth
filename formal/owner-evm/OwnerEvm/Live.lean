import OwnerEvm.FwdCall
import OwnerEvm.Call
import Blanc.ExecDeterminism

/-!
# What the liveness theorems assume of the calls

Names for the arguments as the code reads them (`argLen`, `argBytes`), for what copying a signature into memory costs
(`copyCost`), and for what the theorems need of a key's verifier (`KeyRuns`, `AdminRuns`): called with the key, the
digest of the operation under the next number and the signature, it answers the word 1 and uses exactly `V` gas, on
every message the owner's call can build (`Runs`). A verifier's own liveness theorem discharges that.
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

/-- The verifier at `ver`, called with `key`, the digest of `op` under the next number, and `sig`, answers the word 1
and uses exactly `V` gas. -/
def KeyRuns (sevm : Sevm) (pre : Devm) (ver key : Nat) (op : Owner.Op) (sig : Bytes) (V : Nat) : Prop :=
  Runs sevm (pre.state.getCode (Nat.toB256 ver).toAdr)
    (toU8 (be 32 key) ++
      (toU8 (be 32 (digest (.admin (ownerOf sevm) (sto pre sevm.currentTarget 0 % 2 ^ 24 + 1) op))) ++ sig))
    (toU8 (be 32 1)) V

/-- `KeyRuns` for the admin key. -/
def AdminRuns (sevm : Sevm) (pre : Devm) (op : Owner.Op) (sig : Bytes) (V : Nat) : Prop :=
  KeyRuns sevm pre (sto pre sevm.currentTarget 0 / 2 ^ 96) (sto pre sevm.currentTarget 1) op sig V

/-- The size of memory built by word writes from empty, by evaluation. -/
macro "msz" : tactic => `(tactic| (simp only [Mem.size_write_word_at]; decide))

/-- A storage read leaves every account's code as it was. -/
theorem afterSload_code (sevm : Sevm) (x : Devm) (k : B256) (a : Adr) :
    (afterSload sevm x k).state.getCode a = x.state.getCode a :=
  afterSload_getCode sevm x k a

end OwnerEvm
