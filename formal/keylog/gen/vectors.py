#!/usr/bin/env python3
"""Writes Keylog/Vectors.lean from core/tests/vectors/keylog.json, the key-log scenarios the Python signer's key log
wrote (signer/tools/core_vectors.py) and the Rust core runs (core/tests/python_vectors.rs, keylog_scenarios).
Run from formal/keylog: python3 gen/vectors.py"""
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "..", "..", "..", "core", "tests", "vectors", "keylog.json")
OUT = os.path.join(HERE, "..", "Keylog", "Vectors.lean")

REFUSED = {"third-version": ".thirdVersion", "key-reused": ".keyReused", "not-in-tree": ".notInTree"}


def num(x):
    return str(int(x, 16)) if isinstance(x, str) else str(x)


def main():
    v = json.load(open(SRC))
    out = []
    w = out.append
    w("import Keylog.Rules")
    w("")
    w("/-!")
    w("# The shared key-log vectors")
    w("")
    w("Written by `gen/vectors.py` from `core/tests/vectors/keylog.json`, the scenarios the Python signer's key log")
    w("wrote and the Rust core runs (`keylog_scenarios`); do not edit. The model's `record` and `recordSign` give every")
    w("step's outcome and every scenario's final log (`vectors_pass`).")
    w("-/")
    w("")
    w("namespace Keylog.Vectors")
    w("")
    w("inductive Outcome where")
    w("  | refused (e : Refused)")
    w("  /-- The slot, whether the key had signed this hash, and whether the log grew by a record. -/")
    w("  | signed (slot : Nat) (already appended : Bool)")
    w("  deriving DecidableEq")
    w("")
    w("structure Step where")
    w("  /-- `record` (the slot picked) when true, `recordSign` with `slot` when false. -/")
    w("  pick : Bool")
    w("  tree : Nat")
    w("  nonce : Nat")
    w("  slot : Nat")
    w("  hash : Nat")
    w("  expect : Outcome")
    w("")
    w("def trees : List Tree := [")
    w(",\n".join(f"  ⟨{t['chain']}, {num(t['safe'])}, {num(t['root'])}, {t['start']}, {t['height']}⟩" for t in v["trees"]))
    w("]")
    w("")
    w("def run (log : Log) (s : Step) : Outcome × Log :=")
    w("  let t := trees.getD s.tree ⟨0, 0, 0, 0, 0⟩")
    w("  match (if s.pick then record log t s.nonce s.hash else recordSign log t s.nonce s.slot s.hash) with")
    w("  | .error e => (.refused e, log)")
    w("  | .ok (r, log') => (.signed r.use.slot r.already (decide (log'.length = log.length + 1)), log')")
    w("")
    w("/-- Every step's outcome as expected, and the final log as listed. -/")
    w("def passes (steps : List Step) (uses : Log) : Bool :=")
    w("  let r := steps.foldl (fun (acc : Bool × Log) s => let (o, l) := run acc.2 s; (acc.1 && decide (o = s.expect), l))")
    w("    (true, [])")
    w("  r.1 && decide (r.2 = uses)")
    w("")
    names = []
    for i, sc in enumerate(v["scenarios"]):
        name = f"scenario{i}"
        names.append(name)
        w(f"/-- {sc['name']} -/")
        w(f"def {name} : Bool := passes [")
        steps = []
        for st in sc["steps"]:
            e = st["expect"]
            if "refused" in e:
                exp = f".refused {REFUSED[e['refused']]}"
            else:
                exp = f".signed {e['slot']} {str(e['already']).lower()} {str(e['appended']).lower()}"
            pick = "true" if st["op"] == "sign" else "false"
            assert st["op"] in ("sign", "record")
            steps.append(f"  ⟨{pick}, {st['tree']}, {st['nonce']}, {st.get('slot', 0)}, {num(st['hash'])}, {exp}⟩")
        w(",\n".join(steps))
        w("] [")
        uses = []
        for u in sc["uses"]:
            uses.append(f"  ⟨{u['chain']}, {num(u['safe'])}, {num(u['root'])}, {u['start']}, {u['nonce']}, {u['slot']}, "
                        f"{u['key_index']}, {num(u['hash'])}⟩")
        w(",\n".join(uses))
        w("]")
        w("")
    w("theorem vectors_pass : (" + " && ".join(names) + ") = true := by decide")
    w("")
    w("end Keylog.Vectors")
    w("")
    open(OUT, "w").write("\n".join(out))
    print(f"{OUT}: {len(v['scenarios'])} scenarios, {sum(len(s['steps']) for s in v['scenarios'])} steps")


if __name__ == "__main__":
    main()
