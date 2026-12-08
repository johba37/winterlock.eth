import OwnerEvm.Mem
import Blanc.Lift.WalkSteps

/-!
# Reading memory through the writes before it

The code writes words and calldata at fixed addresses and then hashes or passes on a range. These rules evaluate
a read on the memory term itself: a read splits into pieces, and each piece passes the writes that miss it until
it meets the write that laid it down. `mem_simp` collects them.
-/

namespace OwnerEvm

open Jaune Blanc

variable {M : Mem}

theorem read_fst (M : Mem) (i n : Nat) : (M.read i n).1 = M.data.toList.sliceD i n 0 :=
  (Blanc.Lift.Mem.reads_data M).read i n

theorem read_write (hwf : Mem.Wf M) (k : Nat) (ys : Bytes) (i n : Nat) :
    ((M.write k ys).read i n).1 = (Bytes.writeAt M.data.toList k ys).sliceD i n 0 :=
  ((Blanc.Lift.Mem.reads_data M).write hwf k ys).read i n

/-- A write that misses the range read. -/
theorem read_write_disj (hwf : Mem.Wf M) {k : Nat} {ys : Bytes} {i n : Nat}
    (h : i + n ≤ k ∨ k + ys.length ≤ i) : ((M.write k ys).read i n).1 = (M.read i n).1 := by
  rw [read_write hwf, read_fst]
  rcases h with h | h
  · exact Bytes.sliceD_writeAt_before _ _ _ _ _ h
  · exact Bytes.sliceD_writeAt_after _ _ _ _ _ h

/-- The write itself, read back whole. -/
theorem read_write_self (hwf : Mem.Wf M) {k : Nat} {ys : Bytes} {n : Nat} (h : n = ys.length) :
    ((M.write k ys).read k n).1 = ys := by
  subst h
  rw [read_write hwf]
  exact slice_write_self _ _ _

/-- A word, read back. -/
theorem read_write_word (hwf : Mem.Wf M) (k e : Nat) :
    ((M.write k (Nat.toB256 e).toBytes).read k 32).1 = toU8 (be 32 e) := by
  rw [read_write hwf]
  exact slice_write_word _ _ _

/-- A range inside a write. -/
theorem read_write_in (hwf : Mem.Wf M) {k : Nat} {ys : Bytes} {i n : Nat} (h1 : k ≤ i)
    (h2 : i + n ≤ k + ys.length) : ((M.write k ys).read i n).1 = ys.sliceD (i - k) n 0 := by
  rw [read_write hwf]
  exact Bytes.sliceD_writeAt_inside _ _ _ _ _ h1 h2

theorem read_extend (M : Mem) (j m i n : Nat) : ((M.extend j m).read i n).1 = (M.read i n).1 := rfl

theorem read_extends (M : Mem) (ps : List (Nat × Nat)) (i n : Nat) : ((M.extends ps).read i n).1 = (M.read i n).1 := rfl

theorem read_snd (M : Mem) (i n : Nat) : (M.read i n).2 = M.extend i n := rfl

theorem read_split (M : Mem) (i a b : Nat) : (M.read i (a + b)).1 = (M.read i a).1 ++ (M.read (i + a) b).1 := by
  rw [read_fst, read_fst, read_fst]
  exact List.sliceD_split _ 0 a i b

theorem sliceD_length {α : Type} (xs : List α) (m n : Nat) (x : α) : (xs.sliceD m n x).length = n := by
  rw [List.sliceD, List.takeD_length]

/-! ## The ranges the code reads, in pieces -/

theorem read_64 (M : Mem) (i : Nat) : (M.read i 64).1 = (M.read i 32).1 ++ (M.read (i + 32) 32).1 :=
  read_split M i 32 32

theorem read_96 (M : Mem) (i : Nat) :
    (M.read i 96).1 = (M.read i 32).1 ++ ((M.read (i + 32) 32).1 ++ (M.read (i + 64) 32).1) := by
  rw [show (96 : Nat) = 32 + 64 from rfl, read_split, read_64]

theorem read_192 (M : Mem) (i : Nat) :
    (M.read i 192).1 = (M.read i 32).1 ++ ((M.read (i + 32) 32).1 ++ ((M.read (i + 64) 32).1 ++
      ((M.read (i + 96) 32).1 ++ ((M.read (i + 128) 32).1 ++ (M.read (i + 160) 32).1)))) := by
  rw [show (192 : Nat) = 32 + (32 + (32 + (32 + 64))) from rfl, read_split, read_split, read_split, read_split,
    read_64]

theorem read_224 (M : Mem) (i : Nat) :
    (M.read i 224).1 = (M.read i 32).1 ++ ((M.read (i + 32) 32).1 ++ ((M.read (i + 64) 32).1 ++
      ((M.read (i + 96) 32).1 ++ ((M.read (i + 128) 32).1 ++ ((M.read (i + 160) 32).1 ++
        (M.read (i + 192) 32).1))))) := by
  rw [show (224 : Nat) = 32 + 192 from rfl, read_split, read_192]

theorem read_288 (M : Mem) (i : Nat) :
    (M.read i 288).1 = (M.read i 32).1 ++ ((M.read (i + 32) 32).1 ++ ((M.read (i + 64) 32).1 ++
      ((M.read (i + 96) 32).1 ++ ((M.read (i + 128) 32).1 ++ ((M.read (i + 160) 32).1 ++
        ((M.read (i + 192) 32).1 ++ ((M.read (i + 224) 32).1 ++ (M.read (i + 256) 32).1))))))) := by
  rw [show (288 : Nat) = 32 + (32 + 224) from rfl, read_split, read_split, read_224]

/-- A word and ten words of calldata after it (the SafeTx struct). -/
theorem read_352 (M : Mem) (i : Nat) : (M.read i 352).1 = (M.read i 32).1 ++ (M.read (i + 32) 320).1 :=
  read_split M i 32 320

/-- The 66 bytes Safe hashes: `0x1901`, the domain separator, the struct hash. -/
theorem read_66 (M : Mem) (i : Nat) :
    (M.read i 66).1 = (M.read i 2).1 ++ ((M.read (i + 2) 32).1 ++ (M.read (i + 34) 32).1) := by
  rw [show (66 : Nat) = 2 + 64 from rfl, read_split, read_64]

/-- A selector and one word. -/
theorem read_36 (M : Mem) (i : Nat) : (M.read i 36).1 = (M.read i 4).1 ++ (M.read (i + 4) 32).1 :=
  read_split M i 4 32

/-- key | digest | signature. -/
theorem read_kds (M : Mem) (i n : Nat) :
    (M.read i (n + 64)).1 = (M.read i 32).1 ++ ((M.read (i + 32) 32).1 ++ (M.read (i + 64) n).1) := by
  rw [show n + 64 = 32 + (32 + n) by omega, read_split, read_split]

/-- The input of `computeRoot`, from 0x1c: selector | params | seed | index | hash | offset | length | signature. -/
theorem read_wots_in (M : Mem) (n : Nat) :
    (M.read 28 (n + 196)).1 = (M.read 28 4).1 ++ ((M.read 32 32).1 ++ ((M.read 64 32).1 ++ ((M.read 96 32).1 ++
      ((M.read 128 32).1 ++ ((M.read 160 32).1 ++ ((M.read 192 32).1 ++ (M.read 224 n).1)))))) := by
  rw [show n + 196 = 4 + (32 + (32 + (32 + (32 + (32 + (32 + n)))))) by omega, read_split, read_split, read_split,
    read_split, read_split, read_split, read_split]

theorem be_drop (j m x : Nat) : (be (j + m) x).drop j = be m x := by
  have hx : x % 256 ^ (j + m) = x / 256 ^ m % 256 ^ j * 256 ^ m + x % 256 ^ m := by
    rw [Nat.add_comm j m, Nat.pow_add, Nat.mod_mul, Nat.add_comm, Nat.mul_comm]
  rw [← be_mod (j + m) x, hx, be_add _ _ _ _ (Nat.mod_lt _ (by positivity)), List.drop_left' (be_length _ _), be_mod]

/-- The last `m` bytes of a word, for a selector or `0x1901` kept at the low end. -/
theorem word_tail (e : Nat) {j m : Nat} (h : j + m = 32) :
    (Nat.toB256 e).toBytes.sliceD j m 0 = toU8 (be m e) := by
  have hl : (List.drop j (toU8 (be 32 e))).length = m := by
    rw [List.length_drop, toU8_length, be_length]; omega
  rw [toBytes_toB256, List.sliceD, List.takeD_eq_take _ (by omega), List.take_of_length_le (by omega)]
  rw [← h]
  show List.drop j (List.map _ _) = _
  rw [← List.map_drop, be_drop]

/-- A word read back from its bytes. -/
theorem toB256_toU8_be (e : Nat) : Bytes.toB256 (toU8 (be 32 e)) = Nat.toB256 e := by
  rw [← toBytes_toB256]
  exact B256.toB256_toBytes _

/-- The memory a load leaves is well formed. -/
theorem wf_read {M : Mem} (h : Mem.Wf M) (i n : Nat) : Mem.Wf (M.read i n).2 := h.extend i n

/-- Side goals of the rules: the memory under a write is well formed; ranges miss or meet. -/
syntax "mem_disch" : tactic

macro_rules
  | `(tactic| mem_disch) =>
    `(tactic| first
      | (repeat' first
          | with_reducible exact Mem.wf_empty
          | with_reducible assumption
          | with_reducible apply Mem.Wf.write
          | with_reducible apply Mem.Wf.extend
          | with_reducible apply Mem.Wf.extends
          | with_reducible apply wf_read) <;> done
      | (simp only [toBytes_length, sliceD_length, List.length_take, toU8_length, be_length]; done)
      | (simp only [toBytes_length, sliceD_length, List.length_take, toU8_length, be_length]; omega)
      | omega)

/-- Evaluates reads of memory through the writes before them. -/
syntax "mem_simp" (Lean.Parser.Tactic.location)? : tactic

macro_rules
  | `(tactic| mem_simp $[$loc]?) =>
    `(tactic| simp (disch := mem_disch) only [read_snd, read_extend, read_extends, read_64, read_96, read_192,
      read_224, read_288, read_352, read_66, read_36, read_write_word, read_write_self, read_write_disj,
      read_write_in, word_tail, Nat.reduceAdd, Nat.reduceSub, toB256_toU8_be] $[$loc]?)

/-- `mem_simp` for the input of a verifier call: key | digest | signature. -/
syntax "mem_simp_kds" (Lean.Parser.Tactic.location)? : tactic

macro_rules
  | `(tactic| mem_simp_kds $[$loc]?) =>
    `(tactic| simp (disch := mem_disch) only [read_snd, read_extend, read_extends, read_kds, read_write_word,
      read_write_self, read_write_disj, read_write_in, word_tail, Nat.reduceAdd, Nat.reduceSub,
      toB256_toU8_be] $[$loc]?)

end OwnerEvm
