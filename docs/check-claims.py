#!/usr/bin/env python3
"""Checks that what docs/claims.md cites exists: every path, and every theorem, test or function it names.

The page names things in backticks. A name with a slash or a file extension is a path: it must exist from the
repository's root, or end a tracked path (the page often names a file once with its folder, then alone). Any other
name must be defined somewhere in the code: a Lean theorem or definition, a Rust or Python function, a Solidity
function or contract, a TypeScript function or test, a Kotlin class. Lean names may carry their
namespace (`Flash.restart_finds`).
What is neither a path nor a name (commands, numbers, words in code type) is skipped; NOT_DEFINED lists the names the
page uses that are not definitions in this repository, with the reason.

usage: python3 docs/check-claims.py      exit status 1 if anything cited is missing
"""
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PAGE = os.path.join(ROOT, "docs", "claims.md")

# names the page uses that nothing here defines, and why
NOT_DEFINED = {
    "Sound": "a hypothesis of OwnerEvm.refines, defined as a structure field set",
    "ecRecover": "Ethereum's precompile at address 1",
    "eth_getCode": "a JSON-RPC method",
    "sorry": "Lean's placeholder for a missing proof",
    "connect": "the earlier Python signer's command, at the tag pre-cleanup-2026-12",
    "execTransaction": "Safe's function",
    "signedMessages": "Safe's mapping of the messages it approved on-chain",
    "isValidSignature": "ERC-1271's function, which AdminOwner implements in assembly",
    "setSlot": "AdminOwner's function, implemented in assembly",
    "update": "AdminOwner's function, implemented in assembly",
    "enroll": "AdminOwner's function, implemented in assembly",
    "WinterlockOwner": "the earlier owner, at the tag pre-cleanup-2026-12",
    "CombinedOwner": "the earlier owner, at the tag pre-cleanup-2026-12",
}

DEFINES = r"(?:theorem|lemma|def|abbrev|structure|inductive|instance|fn|function|contract|interface|library|struct|enum|class|const|type|it|test)"


def git(*args):
    return subprocess.run(["git", "-C", ROOT, *args], capture_output=True, text=True).stdout


def is_path(token):
    return "/" in token or re.search(r"\.(sol|rs|ts|tsx|py|lean|md|json|hex|kt|sh|yml|toml)$", token) is not None


def path_exists(token, tracked):
    path = token.rstrip("/")
    if os.path.exists(os.path.join(ROOT, path)):
        return True
    return any(t == path or t.endswith("/" + path) or ("/" + path + "/") in ("/" + t) for t in tracked)


def defined(name):
    last = name.split(".")[-1]
    # the definition keyword, then optionally a namespace and quotes (tests named by a string), then the name
    pattern = DEFINES + r"""\s*[('"`]?\s*(?:[A-Za-z_][\w]*\.)*""" + re.escape(last) + r"\b"
    out = git("grep", "-l", "-P", pattern, "--", "*.lean", "*.rs", "*.sol", "*.ts", "*.py", "*.kt", ":!*/.lake/*")
    return bool(out.strip())


def main():
    page = open(PAGE).read()
    tokens = sorted(set(re.findall(r"`([^`\n]+)`", page)))
    tracked = git("ls-files").splitlines()
    missing = []
    checked = 0
    for t in tokens:
        if is_path(t):
            checked += 1
            if not path_exists(t, tracked):
                missing.append(("path", t))
        elif re.fullmatch(r"[A-Za-z_][\w.]*", t) and not re.fullmatch(r"0x[0-9a-fA-F]+", t):
            if t in NOT_DEFINED:
                continue
            checked += 1
            if not defined(t):
                missing.append(("name", t))
    for name in sorted(set(NOT_DEFINED) - set(tokens)):
        print(f"note: NOT_DEFINED lists {name}, which the page no longer uses")
    for kind, t in missing:
        print(f"MISSING {kind}: {t}")
    print(f"docs/claims.md: {checked} paths and names checked, {len(missing)} missing")
    return 1 if missing else 0


if __name__ == "__main__":
    sys.exit(main())
