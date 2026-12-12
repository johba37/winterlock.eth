#!/usr/bin/env python3
"""Run every search of the results table and write RESULTS.md (a summary, with each counterexample's steps) and
results.txt (the search's own output).

  ./results.py [-j N]       N searches at a time (default 2); about an hour with 3 on 12 cores, up to 6 GiB each
  ./results.py --check      only check that RESULTS.md is about the model as it is (the SHA-256 it records)
  ./results.py --reuse      keep the rows results.txt already holds when RESULTS.md is about the model as it is

Build first: `lake build search`. Python's standard library only.
"""

import concurrent.futures
import hashlib
import os
import re
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
SEARCH = os.path.join(HERE, ".lake", "build", "bin", "search")

# (what the row is about, the search's arguments). A safety row searches every run up to a depth; a `settle` row
# needs every reachable state and asks whether honest steps alone can always finish (P4/P6).
ROWS = [
    # the browser alone, and the move of the admin key to a phone or a board
    ("safety", "hothot 13 5000000"),
    ("safety", "rollback 13 5000000"),
    ("safety", "move-phone 13 5000000"),
    ("safety", "move-board 13 5000000"),
    ("safety", "empty-then-move 13 5000000"),
    ("safety", "two-hot-move 13 5000000"),
    ("safety", "two-hot-ahead 13 5000000"),
    ("safety", "compromised-companion 13 5000000"),
    # two browsers pair their keys through the phone or the board that holds the admin key
    ("safety", "after-move-phone 13 5000000"),
    ("safety", "after-move-board 13 5000000"),
    ("safety", "phone-two-browsers 13 5000000"),
    ("safety", "board-two-browsers 13 5000000"),
    ("safety", "after-move-phone-two-relayers 13 5000000"),
    ("safety", "after-move-board-two-relayers 13 5000000"),
    ("safety", "after-move-board-crash 13 5000000"),
    ("safety", "after-move-phone-empty 13 5000000"),
    ("safety", "after-move-board-restore 13 5000000"),
    # what an attacker or the network can do
    ("safety", "after-move-phone-compromised 13 5000000"),
    ("safety", "after-move-phone-eavesdrop 13 5000000"),
    ("safety", "after-move-phone-lag 13 5000000"),
    ("safety", "after-move-board-lag 13 5000000"),
    ("safety", "after-move-phone-lying 13 5000000"),
    ("safety", "after-move-board-lying 13 5000000"),
    ("safety", "after-move-phone-empty-lying 13 5000000"),
    ("safety", "--views=3 after-move-phone 13 5000000"),
    ("safety", "--views=3 after-move-board 13 5000000"),
    # a hand-in lost on its way after someone recorded it, with a second chain
    ("safety", "--wire --chains=2 after-move-phone 13 5000000"),
    ("safety", "--wire --chains=2 after-move-board 13 5000000"),
    ("safety", "--wire --chains=2 phone-two-browsers 13 5000000"),
    ("safety", "--wire --chains=2 board-two-browsers 13 5000000"),
    ("safety", "--wire --chains=2 after-move-phone-two-relayers 13 5000000"),
    ("safety", "--wire --chains=2 after-move-phone-eavesdrop 13 5000000"),
    ("safety", "--wire --chains=2 --setup-again after-move-phone 13 5000000"),
    ("safety", "--wire --chains=2 --setup-again after-move-board 13 5000000"),
    # a phone or a board set up again from the words the admin key moved to, without and with the relearn step
    ("safety", "reset-phone 13 5000000"),
    ("safety", "reset-board 13 5000000"),
    ("safety", "reset-phone-compromised 13 5000000"),
    ("safety", "reset-board-compromised 13 5000000"),
    ("safety", "--relearn reset-phone 13 5000000"),
    ("safety", "--relearn reset-board 13 5000000"),
    ("safety", "--relearn reset-phone-compromised 13 5000000"),
    ("safety", "--relearn reset-board-compromised 13 5000000"),
    ("safety", "--relearn --wire --chains=2 reset-board 13 5000000"),
    # liveness: can honest steps always finish?
    ("settle", "settle move-phone 5000000"),
    ("settle", "settle move-board 5000000"),
    ("settle", "settle --goal=paired after-move-phone 5000000"),
    ("settle", "settle --goal=paired after-move-board 5000000"),
    ("settle", "settle after-move-board-crash 5000000"),
    ("settle", "settle --no-erase --without=1 --goal=paired after-move-phone 5000000"),
    ("settle", "settle --no-erase --without=1 --goal=paired after-move-board 5000000"),
    ("settle", "settle --no-erase --goal=paired reset-phone 5000000"),
    ("settle", "settle --no-erase --goal=paired reset-board 5000000"),
    ("settle", "settle --relearn --no-erase --goal=paired reset-phone 5000000"),
    ("settle", "settle --relearn --no-erase --goal=paired reset-board 5000000"),
    ("settle", "settle --goal=paired --setup-again after-move-board 5000000"),
    ("settle", "settle --relearn --goal=paired --setup-again after-move-board 5000000"),
    ("settle", "settle --relearn --goal=paired --setup-again=2 after-move-phone 5000000"),
    ("settle", "settle --goal=admin-free new-words-phone-board 5000000"),
    ("settle", "settle --goal=admin-free new-words-board-phone 5000000"),
    ("settle", "settle --goal=admin-free --setup-again=3 new-words-phone-board-kept 5000000"),
    ("settle", "settle --goal=admin-free halfway-phone-board 5000000"),
    ("settle", "settle --goal=admin-free halfway-board-phone 5000000"),
    ("settle", "settle --goal=admin-free --setup-again=2 halfway-phone-board 5000000"),
    ("settle", "settle --goal=admin-free --setup-again=3 halfway-board-phone 5000000"),
    ("settle", "settle --goal=admin-free gave-up-phone-board 5000000"),
    ("settle", "settle --goal=admin-free gave-up-board-phone 5000000"),
    ("settle", "settle --goal=admin-free --setup-again=2 gave-up-phone-board 5000000"),
    ("settle", "settle --goal=admin-free --setup-again=3 gave-up-board-phone 5000000"),
    # one-time keys: the paired browser's key log and the stale-log check
    ("safety", "ot-plain 12 10000000"),
    ("safety", "ot-copy 12 10000000"),
    ("safety", "ot-rollback 12 10000000"),
    ("safety", "ot-rollback-lost 12 10000000"),
    ("safety", "ot-rollback-refused 12 10000000"),
    ("safety", "ot-rollback-refused-nowire 12 10000000"),
    ("safety", "ot-rollback-relayer-only 12 10000000"),
    ("safety", "ot-rollback-no-check 12 10000000"),
]

# The safety checks, as the search names them, and the column each goes in.
COLUMNS = [
    ("P2", "P2 no two chains apply different operations at one number"),
    ("P3a", "P3a no key the member didn't mean got in"),
    ("P3b", "P3b no member's device key taken out of a slot"),
    ("one slot", "no key in two slots"),
    ("one answer", "answered_one: no browser handed on two operations under one number"),
    ("relayer's", "(invariant) every operation applied is relayer 0's at its number"),
    ("P1", "P1 one hash per one-time key, over every signature that left"),
]


# Where an imported module's file is: the model's own folder, then the folders its lakefile takes code from.
ROOTS = [".", "../device", "../owner", "../keylog"]


def model_files():
    """The model's own Lean files and every Lean file they import, directly or not, from the folders in ROOTS."""
    own = ["lakefile.lean", "SysModel.lean"] + sorted(
        os.path.join("SysModel", f) for f in os.listdir(os.path.join(HERE, "SysModel")) if f.endswith(".lean"))
    seen, todo = set(own), list(own)
    while todo:
        with open(os.path.join(HERE, todo.pop())) as x:
            text = x.read()
        for line in re.findall(r"^(?:public )?import\s+(.*)$", text, re.M):
            for module in line.split():
                rel = module.replace(".", "/") + ".lean"
                for root in ROOTS:
                    path = os.path.normpath(os.path.join(root, rel))
                    if os.path.exists(os.path.join(HERE, path)):
                        if path not in seen:
                            seen.add(path)
                            todo.append(path)
                        break
    return sorted(seen)


def model_sha():
    """The SHA-256 of the model's Lean files and those they import, in path order, each with its path."""
    h = hashlib.sha256()
    for f in model_files():
        h.update(f.encode() + b"\0")
        with open(os.path.join(HERE, f), "rb") as x:
            h.update(x.read())
    return h.hexdigest()


def run(args):
    t = time.time()
    p = subprocess.run([SEARCH, *args.split()], cwd=HERE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    lines = [l for l in p.stdout.splitlines() if not l.startswith("  depth ")]
    return args, p.returncode, lines, time.time() - t


def parse(lines):
    """The row's title, its size line, and per check: (verdict, depth, steps)."""
    title = next((l[3:] for l in lines if l.startswith("== ")), "")
    size = next((l for l in lines if re.match(r"^\d+ (reachable )?states", l)), "")
    checks, cur = {}, None
    for l in lines:
        m = re.match(r"^(holds|COUNTEREXAMPLE|witness|NOT REACHED): (.*?)( up to the bound| \(depth (\d+)\))?$", l)
        if m:
            cur = [m.group(1), m.group(4), []]
            checks[m.group(2)] = cur
        elif cur is not None and l.startswith("  "):
            cur[2].append(l.strip())
        else:
            cur = None
    return title, size, checks


def settle_verdict(lines):
    for l in lines:
        if l.startswith("holds: P4/P6"):
            return "holds", []
        if l.startswith("COUNTEREXAMPLE: P4/P6"):
            i = lines.index(l)
            steps = [x.strip() for x in lines[i + 1:] if x.startswith("  ")]
            m = re.match(r"COUNTEREXAMPLE: P4/P6 (\d+) reachable states can't be settled by honest steps"
                         r"(?: \((\d+) not even by setting up again\))?", l)
            if m and m.group(2) == "0":
                return f"{int(m.group(1)):,} states need a device set up again; then every state settles", steps
            if m and m.group(2):
                return f"{int(m.group(1)):,} states stuck, {int(m.group(2)):,} even with setting up again", steps
            if m:
                return f"{int(m.group(1)):,} states stuck", steps
            return l[len("COUNTEREXAMPLE: "):], steps
        if l.startswith("P4/P6 not checked"):
            return "not checked: the space is larger than the bound", []
    return "no answer", []


def write(results, sha):
    out = []
    raw = []
    out.append("# The system model's results\n")
    out.append(f"Made by `results.py` from the model whose Lean files, with those they import from `../device` and "
               f"`../owner`, have the SHA-256 `{sha}` (`results.py --check` compares it with the files as they are; "
               "no row is run again). Each row is one search: its scenario (`SysModel/Main.lean`) "
               "and flags, the states it saw, and per property whether it holds in every run up to the depth "
               "searched, or the shortest run that breaks it. A result holds only up to that bound and only for "
               "the model; README.md says what the model leaves out.\n")
    out.append("## Safety: every run up to a depth\n")
    out.append("| Search | States | " + " | ".join(c for c, _ in COLUMNS) + " |")
    out.append("|---|---|" + "---|" * len(COLUMNS))
    fails, unreached = [], []
    for kind, (args, code, lines, secs) in results:
        raw.append(f"== {args}\n" + "\n".join(lines) + f"\n(exit {code}, {secs:.0f} s)\n")
        if kind != "safety":
            continue
        title, size, checks = parse(lines)
        m = re.match(r"^(\d+) states to depth (\d+)( \(every reachable state\))?", size)
        states = (f"{int(m.group(1)):,}, " + ("every reachable state" if m.group(3) else f"to depth {m.group(2)}")
                  if m else (size or f"exit {code}"))
        cells = []
        for col, name in COLUMNS:
            c = checks.get(name)
            if c is None:
                cells.append("")
            elif c[0] == "holds":
                cells.append("holds")
            else:
                cells.append(f"**fails** at {c[1]}")
                fails.append((args, title, name, c[1], c[2]))
        out.append(f"| `{args}` | {states} | " + " | ".join(cells) + " |")
        unreached += [(args, name) for name, c in checks.items() if c[0] == "NOT REACHED"]
    out.append("\nWhere P0 found no run that does what the scenario is about (README.md says why), \"holds\" says "
               "nothing about that part:\n")
    out += [f"- `{args}`: {name}" for args, name in unreached]
    out.append("\n## Liveness: can honest steps alone always finish? (P4/P6)\n")
    out.append("Over every reachable state (the search must see them all). Honest steps are the member's devices', the "
               "relayers' and the member's own. Setting a device up again from its words is not an honest step; "
               "where the flag allows it, the row says how many states need it.\n")
    out.append("| Search | States | Result |")
    out.append("|---|---|---|")
    for kind, (args, code, lines, secs) in results:
        if kind != "settle":
            continue
        size = next((l for l in lines if re.match(r"^\d+ states", l)), f"exit {code}")
        m = re.match(r"^(\d+) states", size)
        verdict, steps = settle_verdict(lines)
        out.append(f"| `{args}` | {int(m.group(1)):,} | {verdict if verdict == 'holds' else '**' + verdict + '**'} |"
                   if m else f"| `{args}` | {size} | {verdict} |")
        if steps:
            fails.append((args, "", "P4/P6: " + verdict, None, steps))
    out.append("\n## The runs that break a property\n")
    for args, title, name, depth, steps in fails:
        out.append(f"<details><summary><code>{args}</code>: {name}{f' (depth {depth})' if depth else ''}</summary>\n")
        if title:
            out.append(f"{title}\n")
        out.append("\n".join(f"{s}" if re.match(r"^\d+\.", s) else f"- {s}" for s in steps))
        out.append("\n</details>\n")
    with open(os.path.join(HERE, "RESULTS.md"), "w") as f:
        f.write("\n".join(out) + "\n")
    with open(os.path.join(HERE, "results.txt"), "w") as f:
        f.write("\n".join(raw))


def check():
    path = os.path.join(HERE, "RESULTS.md")
    m = None
    if os.path.exists(path):
        with open(path) as f:
            m = re.search(r"SHA-256 `([0-9a-f]{64})`", f.read())
    sha = model_sha()
    if m and m.group(1) == sha:
        print(f"PASS  RESULTS.md was made from the model's Lean files as they are ({sha[:12]})")
        return 0
    print(f"FAIL  RESULTS.md records {m.group(1)[:12] if m else 'no SHA-256'}, the model is {sha[:12]}: run results.py")
    return 1


def main():
    if "--check" in sys.argv:
        return check()
    jobs = int(sys.argv[sys.argv.index("-j") + 1]) if "-j" in sys.argv else 2
    if not os.path.exists(SEARCH):
        print("build first: lake build search")
        return 2
    sha = model_sha()
    kept = {}
    if "--reuse" in sys.argv and check() == 0:
        with open(os.path.join(HERE, "results.txt")) as f:
            args, lines = None, []
            for line in f.read().splitlines():
                m = re.match(r"^\(exit (\d+), (\d+) s\)$", line)
                if args is None and line.startswith("== "):
                    args, lines = line[3:], []
                elif args is not None and m:
                    kept[args] = (args, int(m.group(1)), lines, float(m.group(2)))
                    args = None
                elif args is not None:
                    lines.append(line)
    with concurrent.futures.ThreadPoolExecutor(jobs) as ex:
        futures = [ex.submit(lambda a: kept[a] if a in kept else run(a), args) for _, args in ROWS]
        results = []
        for (kind, args), fu in zip(ROWS, futures):
            r = fu.result()
            print(f"{r[3]:6.0f} s  {args}", flush=True)
            results.append((kind, r))
    write(results, sha)
    return 0


if __name__ == "__main__":
    sys.exit(main())
