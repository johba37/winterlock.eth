#!/usr/bin/env python3
"""Check what the proofs rest on, and print PASS or FAIL for each check.

  proofs    Each Lean project under formal/ builds, and each main theorem in its test/axioms.lean depends on Lean's
            standard axioms only (propext, Classical.choice, Quot.sound): no sorryAx, nothing else. The owner's
            shared vectors are evaluated against the proof's definitions (formal/owner-evm/test/vectors.lean). A
            translation of Rust code (formal/device) was made from the sources as they are: their SHA-256 is the one
            its extract.sh recorded. The system model (formal/system) is a search, not a proof: its theorems are
            checked as the others', one small search is run, and its RESULTS.md must have been made from the model's
            Lean files and those they import, as they are (results.py --check: one SHA-256); the whole table takes
            about an hour and is not rerun here.
  bytes     For each bytecode proof: its hex file has the SHA-256 that its scripts/lift.sh pins, its certificate
            (the bytes Lean checks) holds exactly those bytes, and the contract's source compiles to them with the
            repository's settings (contracts/foundry.toml).
  deployed  The code at each contract's address is those bytes (eth_getCode), on Sepolia, Arbitrum Sepolia and OP
            Sepolia: the same address on each, through CREATE2 and the deterministic deployment proxy.
  spec      Each specification against code written apart from it, on generated cases: leanSphincs-f's against the
            Rust core's verdicts (formal/lsf/gen, 2,304 cases), WOTS's against the earlier deployed verifier run on
            anvil and the Python signer (formal/wots/test/gen_cases.py). What ties a specification to the scheme
            meant is these tests and reading; the proofs take the specifications as given.

Usage:  ./check-proofs.py [proofs] [bytes] [deployed] [spec]       all four when none is named

Needs elan (Lean), forge, and network access for `deployed`; for `spec` also cargo, anvil and the Python signer's
keccak256 (signer/requirements.txt; signer/.venv is used when it exists). Python's standard library only otherwise.
SEPOLIA_RPC, ARBITRUM_SEPOLIA_RPC and OP_SEPOLIA_RPC override the public RPCs. Lean builds one file at a time (LEAN_NUM_THREADS=1 unless set): the bytecode proofs need up to about
7 GiB of memory that way. With SHARE_LAKE_PACKAGES=1 the three bytecode proofs and their join, which pin the same
Blanc, Jaune and mathlib, share formal/wots-evm's packages folder, so Blanc and Jaune build once, and the device's
rules (formal/device, the same mathlib and Aeneas's library besides) share it too (CI does this; it adds symlinks
under formal/*/.lake): from scratch the checks then take about 20 minutes (17 on GitHub's runner on 9
December 2026, 10 of them for the first bytecode proof with Blanc and Jaune).

Exit status: 0 when every check passes, 1 otherwise. Logs of failed steps are printed in part and kept in full in
the folder the summary names.
"""

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request

ROOT = os.path.dirname(os.path.abspath(__file__))
FORMAL = os.path.join(ROOT, "formal")
STANDARD = {"propext", "Classical.choice", "Quot.sound"}
# The chains the contracts are deployed on, each at the same address, and an RPC for each.
CHAINS = [
    ("Sepolia", os.environ.get("SEPOLIA_RPC", "https://ethereum-sepolia-rpc.publicnode.com")),
    ("Arbitrum Sepolia", os.environ.get("ARBITRUM_SEPOLIA_RPC", "https://sepolia-rollup.arbitrum.io/rpc")),
    ("OP Sepolia", os.environ.get("OP_SEPOLIA_RPC", "https://sepolia.optimism.io")),
]

# The Lean projects, in build order, and the checks each runs with `lake env lean` besides its axioms.
PROJECTS = [
    ("owner", []),
    ("keylog", []),
    ("lsf", []),
    ("wots", []),
    ("wots-evm", []),
    ("lsf-evm", []),
    ("owner-evm", ["test/vectors.lean"]),
    ("joint", []),
    ("device", []),
    ("system", []),
]
# Projects with a search: the executable, one small search whose every check must hold, and a check of the results.
SEARCHES = {"system": ("search", ["move-board", "10"], ["python3", "results.py", "--check"])}
# Projects whose Lean code is translated from Rust: the file where their extract.sh records the sources' SHA-256.
TRANSLATED = {"device": "Device/SOURCES.sha256"}
# Projects that share the first one's packages folder: each pins the same revisions of the first one's packages, and
# may pin more (formal/device: Aeneas's library), which then go in the same folder.
SHARED = ["wots-evm", "lsf-evm", "owner-evm", "joint", "device"]

# What each bytecode proof is about.
CONTRACTS = [
    {
        "name": "WotsVerifierD6",
        "source": "src/WotsVerifierD6.sol",
        "hex": "formal/wots/test/WotsVerifierD6.runtime.hex",
        "proof": "formal/wots-evm",
        "cert": "WotsD6/Cert.lean",
        "address": "0xE26788f72565bFf28a5Cc7a34a82585203E8e6d2",
    },
    {
        "name": "LeanSphincsFVerifier",
        "source": "src/LeanSphincsFVerifier.sol",
        "hex": "formal/lsf/LeanSphincsFVerifier.runtime.hex",
        "proof": "formal/lsf-evm",
        "cert": "LsfV/Cert.lean",
        "address": "0x065259C4799A415065184B1e4d622517859A2adf",
    },
    {
        "name": "AdminOwner",
        "source": "src/safe/AdminOwner.sol",
        "hex": "formal/owner-evm/AdminOwner.runtime.hex",
        "proof": "formal/owner-evm",
        "cert": "OwnerV/Cert.lean",
        "address": "0xE84aFA7209adE375D34b3BC64c03158Cf3e71eA8",
    },
]

results = []
LOGS = tempfile.mkdtemp(prefix="check-proofs-")


def report(ok, name, detail=""):
    results.append((ok, name))
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + (f": {detail}" if detail else ""), flush=True)
    return ok


def run(cmd, cwd, log, env=None):
    """Run a command, keep its output in a log file; return (exit code, output)."""
    start = time.time()
    p = subprocess.run(cmd, cwd=cwd, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    path = os.path.join(LOGS, log)
    with open(path, "w") as f:
        f.write(p.stdout)
    if p.returncode != 0:
        tail = "\n".join(p.stdout.splitlines()[-40:])
        print(f"      {' '.join(cmd)} in {os.path.relpath(cwd, ROOT)} exited {p.returncode} after "
              f"{time.time() - start:.0f} s; last lines (all in {path}):\n{tail}", flush=True)
    return p.returncode, p.stdout


def hexbytes(path):
    with open(os.path.join(ROOT, path)) as f:
        return bytes.fromhex(f.read().strip().removeprefix("0x"))


# --- proofs ---

def axioms(project, out, file):
    """Every `#print axioms` of the file answered, with standard axioms only."""
    with open(os.path.join(FORMAL, project, file)) as f:
        asked = re.findall(r"^#print axioms (\S+)", f.read(), re.M)
    got = {}
    for name, axs in re.findall(r"'([^']+)' depends on axioms: \[([^\]]*)\]", out, re.S):
        got[name] = {a.strip() for a in axs.split(",") if a.strip()}
    for name in re.findall(r"'([^']+)' does not depend on any axioms", out):
        got[name] = set()
    # a file that opens a namespace asks for `B.x` and Lean answers with the full name `A.B.x`
    missing = [a for a in asked if not any(n == a or n.endswith("." + a) for n in got)]
    other = {n: sorted(a - STANDARD) for n, a in got.items() if a - STANDARD}
    if not asked:
        return report(False, f"proof {project}: axioms", f"{file} asks for none")
    if missing or other:
        return report(False, f"proof {project}: axioms",
                      f"not answered: {missing}" if missing else f"beyond the standard three: {other}")
    return report(True, f"proof {project}: axioms", f"{len(asked)} theorems, standard axioms only")


def git_pins(manifest):
    """The git packages a manifest pins (`joint` also lists the three proofs it requires by path)."""
    return sorted((p["name"], p["rev"]) for p in manifest["packages"] if p["type"] == "git")


def share_packages():
    """One packages folder serves every project in SHARED when each package two of them pin is pinned at the same
    revision by both: a project may pin fewer (formal/device needs no Blanc or Jaune) or more (Aeneas's library),
    and Lake adds what is missing to the folder."""
    first = os.path.join(FORMAL, SHARED[0], ".lake", "packages")
    os.makedirs(first, exist_ok=True)
    seen = {}
    for p in SHARED:
        with open(os.path.join(FORMAL, p, "lake-manifest.json")) as f:
            pins = dict(git_pins(json.load(f)))
        clash = sorted(n for n in pins.keys() & seen.keys() if pins[n] != seen[n][0])
        if clash:
            report(False, f"proof {p}: shared packages",
                   "; ".join(f"{n} at {pins[n][:7]}, {seen[n][1]} at {seen[n][0][:7]}" for n in clash))
            continue
        for n, rev in pins.items():
            seen.setdefault(n, (rev, p))
        if p == SHARED[0]:
            continue
        here = os.path.join(FORMAL, p, ".lake", "packages")
        os.makedirs(os.path.dirname(here), exist_ok=True)
        if not os.path.lexists(here):
            os.symlink(os.path.join("..", "..", SHARED[0], ".lake", "packages"), here)


def translated(project, recorded):
    """The sources a translation was made from are the sources as they are."""
    changed = []
    with open(recorded) as f:
        for line in f:
            want, path = line.split()
            with open(os.path.join(ROOT, path), "rb") as src:
                if hashlib.sha256(src.read()).hexdigest() != want:
                    changed.append(path)
    report(not changed, f"proof {project}: translated sources",
           f"changed since the translation: {', '.join(changed)} (run its extract.sh)" if changed else "unchanged")


def check_proofs():
    env = dict(os.environ)
    env.setdefault("LEAN_NUM_THREADS", "1")
    if os.environ.get("SHARE_LAKE_PACKAGES") == "1":
        share_packages()
    for project, extra in PROJECTS:
        cwd = os.path.join(FORMAL, project)
        with open(os.path.join(cwd, "lake-manifest.json")) as f:
            mathlib = any(p["name"] == "mathlib" for p in json.load(f)["packages"])
        if mathlib:
            code, _ = run(["lake", "exe", "cache", "get"], cwd, f"{project}-cache.log", env)
            if code != 0:
                report(False, f"proof {project}: prebuilt mathlib")
                continue
        start = time.time()
        code, out = run(["lake", "build"], cwd, f"{project}-build.log", env)
        sorry = re.search(r"declaration uses [`']sorry[`']", out) is not None  # Lean 4.35 quotes with `, 4.22 with '
        if not report(code == 0 and not sorry, f"proof {project}: lake build",
                      "a declaration uses sorry" if sorry else f"{time.time() - start:.0f} s"):
            continue
        if os.path.exists(os.path.join(cwd, "test", "axioms.lean")):
            code, out = run(["lake", "env", "lean", "test/axioms.lean"], cwd, f"{project}-axioms.log", env)
            if code != 0:
                report(False, f"proof {project}: axioms", "test/axioms.lean failed")
            else:
                axioms(project, out, "test/axioms.lean")
        if project in TRANSLATED:
            translated(project, os.path.join(cwd, TRANSLATED[project]))
        if project in SEARCHES:
            exe, args, results = SEARCHES[project]
            code, _ = run(["lake", "build", exe], cwd, f"{project}-{exe}-build.log", env)
            if report(code == 0, f"proof {project}: lake build {exe}"):
                code, out = run([os.path.join(".lake", "build", "bin", exe), *args], cwd, f"{project}-{exe}.log", env)
                holds = re.findall(r"^holds: ", out, re.M)
                broken = re.findall(r"^COUNTEREXAMPLE: (.*)$", out, re.M)
                report(code == 0 and holds and not broken, f"proof {project}: {exe} {' '.join(args)}",
                       f"breaks {broken}" if broken else f"{len(holds)} checks hold up to the bound")
            code, out = run(results, cwd, f"{project}-results.log", env)
            report(code == 0, f"proof {project}: RESULTS.md", out.strip().splitlines()[-1] if out.strip() else "")
        for file in extra:
            code, out = run(["lake", "env", "lean", file], cwd, f"{project}-{os.path.basename(file)}.log", env)
            report(code == 0, f"proof {project}: {file}", out.strip().splitlines()[-1] if code == 0 and out.strip() else "")


# --- bytes ---

def check_bytes():
    out = os.path.join(LOGS, "forge-out")
    sources = [c["source"] for c in CONTRACTS]
    code, _ = run(["forge", "build", *sources, "--out", out, "--cache-path", os.path.join(LOGS, "forge-cache")],
                  os.path.join(ROOT, "contracts"), "forge-build.log")
    for c in CONTRACTS:
        name = c["name"]
        want = hexbytes(c["hex"])
        with open(os.path.join(ROOT, c["proof"], "scripts", "lift.sh")) as f:
            pinned = re.search(r"^SHA=([0-9a-f]{64})$", f.read(), re.M)
        sha = hashlib.sha256(want).hexdigest()
        report(pinned is not None and pinned.group(1) == sha, f"bytes {name}: SHA-256 of {c['hex']}",
               f"{len(want):,} bytes, {sha}" if pinned and pinned.group(1) == sha else "not the SHA-256 lift.sh pins")
        with open(os.path.join(ROOT, c["proof"], c["cert"])) as f:
            s = f.read()
        m = re.search(r"def code : ByteArray := ⟨#\[(.*?)\]⟩", s, re.S)
        cert = bytes(int(x, 16) for x in re.findall(r"0x([0-9a-fA-F]{2})\b", m.group(1))) if m else b""
        report(cert == want, f"bytes {name}: the certificate's code is the hex file",
               "" if cert == want else f"{c['proof']}/{c['cert']} holds {len(cert)} bytes")
        built = b""
        if code == 0:
            path = os.path.join(out, os.path.basename(c["source"]), f"{name}.json")
            with open(path) as f:
                built = bytes.fromhex(json.load(f)["deployedBytecode"]["object"].removeprefix("0x"))
        report(built == want, f"bytes {name}: {c['source']} compiles to it",
               "" if built == want else ("forge build failed" if code else f"compiled to {len(built)} other bytes"))


# --- spec ---

def check_spec():
    env = dict(os.environ)
    env.setdefault("LEAN_NUM_THREADS", "1")

    # leanSphincs-f: calls with the Rust core's verdicts, written where the contracts' test reads them too
    gen = os.path.join(FORMAL, "lsf", "gen")
    cases = os.path.join(ROOT, "contracts", "test", "fixtures", "lsf-cases.txt")
    code, _ = run(["cargo", "build", "--release"], gen, "lsf-gen-build.log")
    if code == 0:
        with open(cases, "w") as f:
            code = subprocess.run([os.path.join(gen, "target", "release", "lsf-gen"), "8", "32"], cwd=gen,
                                  stdout=f).returncode
    n = 0
    if code == 0:
        with open(cases) as f:
            n = sum(1 for line in f if line.strip())
    if report(code == 0 and n == 2304, "spec leanSphincs-f: cases from the Rust core", f"{n:,} cases"):
        lsf = os.path.join(FORMAL, "lsf")
        code, out = run(["lake", "build", "lsf-test"], lsf, "lsf-test-build.log", env)
        if code == 0:
            code, out = run([os.path.join(lsf, ".lake", "build", "bin", "lsf-test"), cases], lsf, "lsf-test.log", env)
        report(code == 0, "spec leanSphincs-f: the specification gives the core's verdict on every case",
               out.strip().splitlines()[0] if code == 0 and out.strip() else "")

    # WOTS: cases from the earlier deployed verifier, run on anvil, and from the Python signer
    wots = os.path.join(FORMAL, "wots")
    py = os.path.join(ROOT, "signer", ".venv", "bin", "python")
    if not os.path.exists(py):
        py = sys.executable
    wenv = dict(env)
    anvil = shutil.which("anvil")
    if anvil and "ANVIL" not in wenv:
        wenv["ANVIL"] = anvil
    wcases = os.path.join(LOGS, "wots-cases.json")
    with open(wcases, "w") as f, open(os.path.join(LOGS, "wots-gen.log"), "w") as log:
        code = subprocess.run([py, "test/gen_cases.py", "6", "1"], cwd=wots, env=wenv, stdout=f,
                              stderr=log).returncode
    if report(code == 0, "spec WOTS: cases from the deployed verifier and the Python signer",
              "" if code == 0 else f"gen_cases.py exited {code}; its log is wots-gen.log"):
        # the test and the specification import nothing of mathlib, so no mathlib module is built here
        code, out = run(["lake", "build", "wots-test"], wots, "wots-test-build.log", env)
        if code == 0:
            code, out = run([os.path.join(wots, ".lake", "build", "bin", "wots-test"), wcases], wots, "wots-test.log",
                            env)
        report(code == 0, "spec WOTS: the specification gives the expected answer on every case",
               out.strip().splitlines()[-1] if code == 0 and out.strip() else "")


# --- deployed ---

def get_code(rpc, address):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "eth_getCode", "params": [address, "latest"]}).encode()
    req = urllib.request.Request(rpc, data=body, headers={"content-type": "application/json",
                                                          "user-agent": "check-proofs"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return bytes.fromhex(json.load(r)["result"].removeprefix("0x"))


def check_deployed():
    for c in CONTRACTS:
        want = hexbytes(c["hex"])
        for chain, rpc in CHAINS:
            name = f"deployed {c['name']}: {chain} {c['address']}"
            try:
                got = get_code(rpc, c["address"])
            except Exception as e:  # network, RPC error: the check did not happen
                report(False, name, f"could not read the code ({e})")
                continue
            report(got == want, name,
                   f"SHA-256 {hashlib.sha256(got).hexdigest()}" if got == want else f"{len(got)} other bytes")


def main():
    parts = sys.argv[1:] or ["proofs", "bytes", "deployed", "spec"]
    unknown = [p for p in parts if p not in ("proofs", "bytes", "deployed", "spec")]
    if unknown:
        sys.exit(__doc__ + f"\nunknown: {' '.join(unknown)}")
    start = time.time()
    for p in ("bytes", "deployed", "proofs", "spec"):  # the quick checks first; spec after proofs, which build wots
        if p in parts:
            {"proofs": check_proofs, "bytes": check_bytes, "deployed": check_deployed, "spec": check_spec}[p]()
    failed = [n for ok, n in results if not ok]
    print(f"\n{len(results) - len(failed)} passed, {len(failed)} failed, in {time.time() - start:.0f} s; logs in {LOGS}")
    for n in failed:
        print(f"FAIL  {n}")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
