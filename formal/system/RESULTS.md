# The system model's results

Made by `results.py` from the model whose Lean files, with those they import from `../device` and `../owner`, have the SHA-256 `185bbc0536920f4f159876e2d2a1e144f6d9ef7077f545ac1c0a61abb30b406b` (`results.py --check` compares it with the files as they are; no row is run again). Each row is one search: its scenario (`SysModel/Main.lean`) and flags, the states it saw, and per property whether it holds in every run up to the depth searched, or the shortest run that breaks it. A result holds only up to that bound and only for the model; README.md says what the model leaves out.

## Safety: every run up to a depth

| Search | States | P2 | P3a | P3b | one slot | one answer | relayer's | P1 |
|---|---|---|---|---|---|---|---|---|
| `hothot 13 5000000` | 34, every reachable state | holds | holds | holds | holds | holds | holds |  |
| `rollback 13 5000000` | 145,233, to depth 13 | holds | holds | holds | holds | holds | holds |  |
| `move-phone 13 5000000` | 1,141, to depth 13 | holds | holds | holds | holds | holds | holds |  |
| `move-board 13 5000000` | 1,141, to depth 13 | holds | holds | holds | holds | holds | holds |  |
| `empty-then-move 13 5000000` | 235, every reachable state | holds | holds | holds | holds | holds | holds |  |
| `two-hot-move 13 5000000` | 15,960, to depth 13 | holds | holds | holds | holds | holds | holds |  |
| `two-hot-ahead 13 5000000` | 37,278, to depth 13 | holds | holds | holds | holds | holds | holds |  |
| `compromised-companion 13 5000000` | 605,880, to depth 13 | holds | holds | holds | **fails** at 11 | holds | **fails** at 4 |  |
| `after-move-phone 13 5000000` | 4,561, to depth 13 | holds | holds | holds | holds | holds | holds |  |
| `after-move-board 13 5000000` | 1,851, to depth 13 | holds | holds | holds | holds | holds | holds |  |
| `phone-two-browsers 13 5000000` | 1,409,298, to depth 13 | holds | holds | holds | holds | holds | holds |  |
| `board-two-browsers 13 5000000` | 1,289,768, to depth 13 | holds | holds | holds | holds | holds | holds |  |
| `after-move-phone-two-relayers 13 5000000` | 26,488, to depth 13 | holds | holds | holds | holds | holds | **fails** at 5 |  |
| `after-move-board-two-relayers 13 5000000` | 11,043, to depth 13 | holds | holds | holds | holds | holds | **fails** at 5 |  |
| `after-move-board-crash 13 5000000` | 51, every reachable state | holds | holds | holds | holds | holds | holds |  |
| `after-move-phone-empty 13 5000000` | 9,425, to depth 13 | holds | holds | holds | holds | holds | holds |  |
| `after-move-board-restore 13 5000000` | 360,341, to depth 13 | holds | holds | holds | holds | holds | holds |  |
| `after-move-phone-compromised 13 5000000` | 318,038, to depth 13 | holds | holds | holds | **fails** at 6 | holds | **fails** at 3 |  |
| `after-move-phone-eavesdrop 13 5000000` | 26,817, to depth 13 | holds | holds | holds | holds | holds | **fails** at 3 |  |
| `after-move-phone-lag 13 5000000` | 32,881, to depth 13 | holds | holds | holds | holds | holds | holds |  |
| `after-move-board-lag 13 5000000` | 11,639, to depth 13 | holds | holds | holds | holds | holds | holds |  |
| `after-move-phone-lying 13 5000000` | 416,381, to depth 13 | holds | holds | holds | **fails** at 11 | holds | holds |  |
| `after-move-board-lying 13 5000000` | 114,915, to depth 13 | holds | holds | holds | holds | holds | holds |  |
| `after-move-phone-empty-lying 13 5000000` | 611,328, to depth 13 | holds | holds | holds | **fails** at 11 | holds | holds |  |
| `--views=3 after-move-phone 13 5000000` | 164,904, to depth 13 | holds | holds | holds | **fails** at 9 | holds | holds |  |
| `--views=3 after-move-board 13 5000000` | 38,638, to depth 13 | holds | holds | holds | **fails** at 9 | holds | holds |  |
| `--wire --chains=2 after-move-phone 13 5000000` | 17,123, to depth 13 | holds | holds | holds | holds | holds | **fails** at 5 |  |
| `--wire --chains=2 after-move-board 13 5000000` | 7,019, to depth 13 | holds | holds | holds | holds | holds | **fails** at 5 |  |
| `--wire --chains=2 phone-two-browsers 13 5000000` | 2,984,899, to depth 13 | **fails** at 8 | holds | holds | **fails** at 10 | **fails** at 10 | **fails** at 4 |  |
| `--wire --chains=2 board-two-browsers 13 5000000` | 2,755,355, to depth 13 | **fails** at 8 | holds | holds | **fails** at 10 | **fails** at 10 | **fails** at 4 |  |
| `--wire --chains=2 after-move-phone-two-relayers 13 5000000` | 81,130, to depth 13 | holds | holds | holds | holds | holds | **fails** at 5 |  |
| `--wire --chains=2 after-move-phone-eavesdrop 13 5000000` | 52,357, to depth 13 | holds | holds | holds | holds | holds | **fails** at 3 |  |
| `--wire --chains=2 --setup-again after-move-phone 13 5000000` | 1,751,605, to depth 13 | **fails** at 9 | holds | holds | **fails** at 11 | **fails** at 9 | **fails** at 5 |  |
| `--wire --chains=2 --setup-again after-move-board 13 5000000` | 1,161,543, to depth 13 | **fails** at 9 | holds | holds | **fails** at 11 | holds | **fails** at 5 |  |
| `reset-phone 13 5000000` | 27, every reachable state | holds | holds | holds | holds | holds | holds |  |
| `reset-board 13 5000000` | 27, every reachable state | holds | holds | holds | holds | holds | holds |  |
| `reset-phone-compromised 13 5000000` | 836,830, to depth 13 | holds | holds | holds | **fails** at 7 | holds | **fails** at 3 |  |
| `reset-board-compromised 13 5000000` | 324,497, to depth 13 | holds | holds | holds | **fails** at 7 | holds | **fails** at 3 |  |
| `--relearn reset-phone 13 5000000` | 3,593, to depth 13 | holds | holds | holds | holds | holds | holds |  |
| `--relearn reset-board 13 5000000` | 1,631, to depth 13 | holds | holds | holds | holds | holds | holds |  |
| `--relearn reset-phone-compromised 13 5000000` | 1,532,783, to depth 13 | holds | holds | holds | **fails** at 7 | holds | **fails** at 3 |  |
| `--relearn reset-board-compromised 13 5000000` | 630,483, to depth 13 | holds | holds | holds | **fails** at 7 | holds | **fails** at 3 |  |
| `--relearn --wire --chains=2 reset-board 13 5000000` | 4,141, to depth 13 | holds | holds | holds | holds | holds | **fails** at 7 |  |
| `ot-plain 12 10000000` | 5,467,039, to depth 12 |  |  |  |  |  |  | holds |
| `ot-copy 12 10000000` | 10,954,560, to depth 9 |  |  |  |  |  |  | **fails** at 5 |
| `ot-rollback 12 10000000` | 21,425,802, to depth 12 |  |  |  |  |  |  | holds |
| `ot-rollback-lost 12 10000000` | 10,855,798, to depth 10 |  |  |  |  |  |  | **fails** at 6 |
| `ot-rollback-refused 12 10000000` | 10,855,798, to depth 10 |  |  |  |  |  |  | **fails** at 6 |
| `ot-rollback-refused-nowire 12 10000000` | 21,546,914, to depth 12 |  |  |  |  |  |  | holds |
| `ot-rollback-relayer-only 12 10000000` | 16,909,944, to depth 12 |  |  |  |  |  |  | **fails** at 6 |
| `ot-rollback-no-check 12 10000000` | 22,952,244, to depth 12 |  |  |  |  |  |  | **fails** at 6 |

Where P0 found no run that does what the scenario is about (README.md says why), "holds" says nothing about that part:

- `hothot 13 5000000`: P0 the admin key moved off browser 0
- `rollback 13 5000000`: P0 the admin key moved off browser 0
- `empty-then-move 13 5000000`: P0 the admin key moved off browser 0
- `two-hot-move 13 5000000`: P0 the admin key moved off browser 0
- `two-hot-ahead 13 5000000`: P0 browser 0's key is in a slot on every chain
- `reset-phone 13 5000000`: P0 browser 0's key is in a slot on every chain
- `reset-board 13 5000000`: P0 browser 0's key is in a slot on every chain

## Liveness: can honest steps alone always finish? (P4/P6)

Over every reachable state (the search must see them all). Honest steps are the member's devices', the relayers' and the member's own. Setting a device up again from its words is not an honest step; where the flag allows it, the row says how many states need it.

| Search | States | Result |
|---|---|---|
| `settle move-phone 5000000` | 1,194 | holds |
| `settle move-board 5000000` | 19,380 | holds |
| `settle --goal=paired after-move-phone 5000000` | 4,695 | holds |
| `settle --goal=paired after-move-board 5000000` | 3,726 | **273 states stuck** |
| `settle after-move-board-crash 5000000` | 102 | holds |
| `settle --no-erase --without=1 --goal=paired after-move-phone 5000000` | 4,695 | holds |
| `settle --no-erase --without=1 --goal=paired after-move-board 5000000` | 1,863 | **36 states stuck** |
| `settle --no-erase --goal=paired reset-phone 5000000` | 27 | **27 states stuck** |
| `settle --no-erase --goal=paired reset-board 5000000` | 27 | **27 states stuck** |
| `settle --relearn --no-erase --goal=paired reset-phone 5000000` | 4,749 | holds |
| `settle --relearn --no-erase --goal=paired reset-board 5000000` | 1,917 | holds |
| `settle --goal=paired --setup-again after-move-board 5000000` | 1,020,208 | **28,200 states need a device set up again; then every state settles** |
| `settle --relearn --goal=paired --setup-again after-move-board 5000000` | 2,203,804 | **38,080 states need a device set up again; then every state settles** |
| `settle --relearn --goal=paired --setup-again=2 after-move-phone 5000000` | 282,582 | **31,518 states stuck, 26,460 even with setting up again** |
| `settle --goal=admin-free new-words-phone-board 5000000` | 906 | **593 states stuck** |
| `settle --goal=admin-free new-words-board-phone 5000000` | 906 | **593 states stuck** |
| `settle --goal=admin-free --setup-again=3 new-words-phone-board-kept 5000000` | 38,609 | **16,360 states need a device set up again; then every state settles** |
| `settle --goal=admin-free halfway-phone-board 5000000` | 4,790 | **4,790 states stuck** |
| `settle --goal=admin-free halfway-board-phone 5000000` | 4,790 | **4,790 states stuck** |
| `settle --goal=admin-free --setup-again=2 halfway-phone-board 5000000` | 393,484 | **392,956 states stuck, 390,402 even with setting up again** |
| `settle --goal=admin-free --setup-again=3 halfway-board-phone 5000000` | 393,484 | **392,956 states stuck, 390,402 even with setting up again** |
| `settle --goal=admin-free gave-up-phone-board 5000000` | 144 | **144 states stuck** |
| `settle --goal=admin-free gave-up-board-phone 5000000` | 144 | **144 states stuck** |
| `settle --goal=admin-free --setup-again=2 gave-up-phone-board 5000000` | 1,056 | **872 states need a device set up again; then every state settles** |
| `settle --goal=admin-free --setup-again=3 gave-up-board-phone 5000000` | 1,056 | **872 states need a device set up again; then every state settles** |

## The runs that break a property

<details><summary><code>compromised-companion 13 5000000</code>: no key in two slots (depth 11)</summary>

compromised-companion: hot/cold with the phone; browser 1 is compromised

1. browser 0 plans and keeps #1: set slot 1 to device 0
2. browser 0's own admin key signs #1, and the browser keeps the answer
3. device 1 is compromised
4. device 2 makes new words 1
5. browser 0 asks words 1's device for the new key's half of #2
6. device 2 (words 1) signs #2: update admin to words 1 as the new key
7. browser 0 checks the half and keeps the update #2, unanswered
8. browser 0 signs #2 with its admin key, joins the halves and keeps the move
9. browser 0 joins a Safe on chain 1: the owner is created there with its 2 operations
10. device 2 (words 1) signs #3: set slot 2 to device 0 [request from a compromised browser]
11. chain 1 applies #3: set slot 2 to device 0

</details>

<details><summary><code>compromised-companion 13 5000000</code>: (invariant) every operation applied is relayer 0's at its number (depth 4)</summary>

compromised-companion: hot/cold with the phone; browser 1 is compromised

1. browser 0 plans and keeps #1: set slot 1 to device 0
2. browser 0's own admin key signs #1, and the browser keeps the answer
3. device 1 is compromised
4. chain 0 applies #1: set slot 1 to device 0

</details>

<details><summary><code>after-move-phone-two-relayers 13 5000000</code>: (invariant) every operation applied is relayer 0's at its number (depth 5)</summary>

after-move-phone-two-relayers: after the move to the phone: browser 1 uses another relayer

1. browser 1 plans and keeps #2: set slot 1 to device 1
2. device 2 (words 1) signs #2: set slot 1 to device 1
3. browser 1 receives the answer to #2 and keeps it
4. browser 1 keeps its device record: its key went in with #2
5. chain 0 applies #2: set slot 1 to device 1

</details>

<details><summary><code>after-move-board-two-relayers 13 5000000</code>: (invariant) every operation applied is relayer 0's at its number (depth 5)</summary>

after-move-board-two-relayers: after the move to the board: browser 1 uses another relayer

1. browser 1 plans and keeps #2: set slot 1 to device 1
2. device 3 (words 1) signs #2: set slot 1 to device 1
3. browser 1 receives the answer to #2 and keeps it
4. browser 1 keeps its device record: its key went in with #2
5. chain 0 applies #2: set slot 1 to device 1

</details>

<details><summary><code>after-move-phone-compromised 13 5000000</code>: no key in two slots (depth 6)</summary>

after-move-phone-compromised: after the move to the phone: browser 1 pairs, and may be compromised

1. browser 0 plans and keeps #2: set slot 1 to device 0
2. device 1 is compromised
3. device 2 (words 1) signs #2: set slot 1 to device 0
4. device 2 (words 1) signs #3: set slot 2 to device 0 [request from a compromised browser]
5. chain 0 applies #2: set slot 1 to device 0
6. chain 0 applies #3: set slot 2 to device 0

</details>

<details><summary><code>after-move-phone-compromised 13 5000000</code>: (invariant) every operation applied is relayer 0's at its number (depth 3)</summary>

after-move-phone-compromised: after the move to the phone: browser 1 pairs, and may be compromised

1. device 1 is compromised
2. device 2 (words 1) signs #2: update admin to words 1 [request from a compromised browser]
3. chain 0 applies #2: update admin to words 1

</details>

<details><summary><code>after-move-phone-eavesdrop 13 5000000</code>: (invariant) every operation applied is relayer 0's at its number (depth 3)</summary>

after-move-phone-eavesdrop: after the move to the phone: two browsers pair; someone films the phone

1. browser 0 plans and keeps #2: set slot 1 to device 0
2. device 2 (words 1) signs #2: set slot 1 to device 0
3. chain 0 applies #2: set slot 1 to device 0

</details>

<details><summary><code>after-move-phone-lying 13 5000000</code>: no key in two slots (depth 11)</summary>

after-move-phone-lying: after the move to the phone: two browsers pair; an RPC node may show slots empty

1. browser 0 plans and keeps #2: set slot 1 to device 0
2. device 2 (words 1) signs #2: set slot 1 to device 0
3. browser 0 receives the answer to #2 and keeps it
4. browser 0 joins a Safe on chain 1: the owner is created there with its 2 operations
5. browser 1 plans and keeps #3: set slot 2 to device 1
6. chain 0 applies #2: set slot 1 to device 0
7. browser 0 plans and keeps #3: set slot 2 to device 0
8. device 2 (words 1) signs #3: set slot 2 to device 0
9. browser 1 receives the answer to #3 and keeps it
10. browser 1 hands the relayer its 1 unsent operations for chain 0 (a screen's hand-in, "Send them now", or a join)
11. chain 0 applies #3: set slot 2 to device 0

</details>

<details><summary><code>after-move-phone-empty-lying 13 5000000</code>: no key in two slots (depth 11)</summary>

after-move-phone-empty-lying: as after-move-phone-empty, and an RPC node may show slots empty

1. browser 0 plans and keeps #2: set slot 1 to device 0
2. device 2 (words 1) signs #2: set slot 1 to device 0
3. browser 0 receives the answer to #2 and keeps it
4. browser 0 joins a Safe on chain 1: the owner is created there with its 2 operations
5. browser 1 plans and keeps #3: set slot 2 to device 1
6. chain 0 applies #2: set slot 1 to device 0
7. browser 0 plans and keeps #3: set slot 2 to device 0
8. device 2 (words 1) signs #3: set slot 2 to device 0
9. browser 1 receives the answer to #3 and keeps it
10. browser 1 hands the relayer its 1 unsent operations for chain 0 (a screen's hand-in, "Send them now", or a join)
11. chain 0 applies #3: set slot 2 to device 0

</details>

<details><summary><code>--views=3 after-move-phone 13 5000000</code>: no key in two slots (depth 9)</summary>

after-move-phone: after the move to the phone: browsers 0 and 1 each pair their key through the phone [views 3]

1. browser 0 plans and keeps #2: set slot 1 to device 0
2. device 2 (words 1) signs #2: set slot 1 to device 0
3. browser 0 receives the answer to #2 and keeps it
4. browser 0 hands the relayer its 1 unsent operations for chain 0 (a screen's hand-in, "Send them now", or a join)
5. chain 0 applies #2: set slot 1 to device 0
6. browser 0 plans and keeps #3: set slot 2 to device 0
7. device 2 (words 1) signs #3: set slot 2 to device 0
8. browser 0 receives the answer to #3 and keeps it
9. browser 0 joins a Safe on chain 1: the owner is created there with its 3 operations

</details>

<details><summary><code>--views=3 after-move-board 13 5000000</code>: no key in two slots (depth 9)</summary>

after-move-board: after the move to the board: browsers 0 and 1 each pair their key through the board [views 3]

1. browser 0 plans and keeps #2: set slot 1 to device 0
2. device 3 (words 1) signs #2: set slot 1 to device 0
3. browser 0 receives the answer to #2 and keeps it
4. browser 0 hands the relayer its 1 unsent operations for chain 0 (a screen's hand-in, "Send them now", or a join)
5. chain 0 applies #2: set slot 1 to device 0
6. browser 0 plans and keeps #3: set slot 2 to device 0
7. device 3 (words 1) signs #3: set slot 2 to device 0
8. browser 0 receives the answer to #3 and keeps it
9. browser 0 joins a Safe on chain 1: the owner is created there with its 3 operations

</details>

<details><summary><code>--wire --chains=2 after-move-phone 13 5000000</code>: (invariant) every operation applied is relayer 0's at its number (depth 5)</summary>

after-move-phone: after the move to the phone: browsers 0 and 1 each pair their key through the phone [2 chains] [a lost hand-in is recorded]

1. browser 0 plans and keeps #2: set slot 1 to device 0
2. device 2 (words 1) signs #2: set slot 1 to device 0
3. browser 0 receives the answer to #2 and keeps it
4. browser 0's hand-in for chain 0 is lost on its way (or refused after the list changed): someone recorded it
5. chain 0 applies #2: set slot 1 to device 0

</details>

<details><summary><code>--wire --chains=2 after-move-board 13 5000000</code>: (invariant) every operation applied is relayer 0's at its number (depth 5)</summary>

after-move-board: after the move to the board: browsers 0 and 1 each pair their key through the board [2 chains] [a lost hand-in is recorded]

1. browser 0 plans and keeps #2: set slot 1 to device 0
2. device 3 (words 1) signs #2: set slot 1 to device 0
3. browser 0 receives the answer to #2 and keeps it
4. browser 0's hand-in for chain 0 is lost on its way (or refused after the list changed): someone recorded it
5. chain 0 applies #2: set slot 1 to device 0

</details>

<details><summary><code>--wire --chains=2 phone-two-browsers 13 5000000</code>: P2 no two chains apply different operations at one number (depth 8)</summary>

phone-two-browsers: hot/cold with the phone; browser 1 pairs too; browsers set up again from the words [2 chains] [a lost hand-in is recorded]

1. browser 0 plans and keeps #1: set slot 1 to device 0
2. browser 0's own admin key signs #1, and the browser keeps the answer
3. browser 0's hand-in for chain 0 is lost on its way (or refused after the list changed): someone recorded it
4. device 1 is set up again from words 0
5. browser 1 plans and keeps #1: set slot 1 to device 1
6. browser 1's own admin key signs #1, and the browser keeps the answer
7. browser 1 joins a Safe on chain 1: the owner is created there with its 1 operations
8. chain 0 applies #1: set slot 1 to device 0

</details>

<details><summary><code>--wire --chains=2 phone-two-browsers 13 5000000</code>: no key in two slots (depth 10)</summary>

phone-two-browsers: hot/cold with the phone; browser 1 pairs too; browsers set up again from the words [2 chains] [a lost hand-in is recorded]

1. browser 0 plans and keeps #1: set slot 1 to device 0
2. browser 0's own admin key signs #1, and the browser keeps the answer
3. browser 0's hand-in for chain 0 is lost on its way (or refused after the list changed): someone recorded it
4. device 1 is set up again from words 0
5. browser 1 plans and keeps #1: set slot 1 to device 1
6. browser 1's own admin key signs #1, and the browser keeps the answer
7. chain 0 applies #1: set slot 1 to device 0
8. browser 1 plans and keeps #2: set slot 2 to device 1
9. browser 1's own admin key signs #2, and the browser keeps the answer
10. browser 1 joins a Safe on chain 1: the owner is created there with its 2 operations

</details>

<details><summary><code>--wire --chains=2 phone-two-browsers 13 5000000</code>: answered_one: no browser handed on two operations under one number (depth 10)</summary>

phone-two-browsers: hot/cold with the phone; browser 1 pairs too; browsers set up again from the words [2 chains] [a lost hand-in is recorded]

1. browser 0 plans and keeps #1: set slot 1 to device 0
2. browser 0's own admin key signs #1, and the browser keeps the answer
3. browser 0's hand-in for chain 0 is lost on its way (or refused after the list changed): someone recorded it
4. device 0 is set up again from words 0
5. browser 0 plans and keeps #1: set slot 1 to device 0
6. browser 1 plans and keeps #1: set slot 1 to device 1
7. device 2 is set up again from words 0
8. device 2 (words 0) signs #1: set slot 1 to device 1
9. browser 0 receives the answer to #1 and keeps it
10. browser 0 hands the relayer its 1 unsent operations for chain 0 (a screen's hand-in, "Send them now", or a join)

</details>

<details><summary><code>--wire --chains=2 phone-two-browsers 13 5000000</code>: (invariant) every operation applied is relayer 0's at its number (depth 4)</summary>

phone-two-browsers: hot/cold with the phone; browser 1 pairs too; browsers set up again from the words [2 chains] [a lost hand-in is recorded]

1. browser 0 plans and keeps #1: set slot 1 to device 0
2. browser 0's own admin key signs #1, and the browser keeps the answer
3. browser 0's hand-in for chain 0 is lost on its way (or refused after the list changed): someone recorded it
4. chain 0 applies #1: set slot 1 to device 0

</details>

<details><summary><code>--wire --chains=2 board-two-browsers 13 5000000</code>: P2 no two chains apply different operations at one number (depth 8)</summary>

board-two-browsers: hot/cold with the board; browser 1 pairs too; devices set up again from the words [2 chains] [a lost hand-in is recorded]

1. browser 0 plans and keeps #1: set slot 1 to device 0
2. browser 0's own admin key signs #1, and the browser keeps the answer
3. browser 0's hand-in for chain 0 is lost on its way (or refused after the list changed): someone recorded it
4. device 1 is set up again from words 0
5. browser 1 plans and keeps #1: set slot 1 to device 1
6. browser 1's own admin key signs #1, and the browser keeps the answer
7. browser 1 joins a Safe on chain 1: the owner is created there with its 1 operations
8. chain 0 applies #1: set slot 1 to device 0

</details>

<details><summary><code>--wire --chains=2 board-two-browsers 13 5000000</code>: no key in two slots (depth 10)</summary>

board-two-browsers: hot/cold with the board; browser 1 pairs too; devices set up again from the words [2 chains] [a lost hand-in is recorded]

1. browser 0 plans and keeps #1: set slot 1 to device 0
2. browser 0's own admin key signs #1, and the browser keeps the answer
3. browser 0's hand-in for chain 0 is lost on its way (or refused after the list changed): someone recorded it
4. device 1 is set up again from words 0
5. browser 1 plans and keeps #1: set slot 1 to device 1
6. browser 1's own admin key signs #1, and the browser keeps the answer
7. chain 0 applies #1: set slot 1 to device 0
8. browser 1 plans and keeps #2: set slot 2 to device 1
9. browser 1's own admin key signs #2, and the browser keeps the answer
10. browser 1 joins a Safe on chain 1: the owner is created there with its 2 operations

</details>

<details><summary><code>--wire --chains=2 board-two-browsers 13 5000000</code>: answered_one: no browser handed on two operations under one number (depth 10)</summary>

board-two-browsers: hot/cold with the board; browser 1 pairs too; devices set up again from the words [2 chains] [a lost hand-in is recorded]

1. browser 0 plans and keeps #1: set slot 1 to device 0
2. browser 0's own admin key signs #1, and the browser keeps the answer
3. browser 0's hand-in for chain 0 is lost on its way (or refused after the list changed): someone recorded it
4. device 0 is set up again from words 0
5. device 3 makes new words 1
6. browser 0 asks words 1's device for the new key's half of #1
7. device 3 (words 1) signs #1: update admin to words 1 as the new key
8. browser 0 checks the half and keeps the update #1, unanswered
9. browser 0 signs #1 with its admin key, joins the halves and keeps the move
10. browser 0 hands the relayer its 1 unsent operations for chain 0 (a screen's hand-in, "Send them now", or a join)

</details>

<details><summary><code>--wire --chains=2 board-two-browsers 13 5000000</code>: (invariant) every operation applied is relayer 0's at its number (depth 4)</summary>

board-two-browsers: hot/cold with the board; browser 1 pairs too; devices set up again from the words [2 chains] [a lost hand-in is recorded]

1. browser 0 plans and keeps #1: set slot 1 to device 0
2. browser 0's own admin key signs #1, and the browser keeps the answer
3. browser 0's hand-in for chain 0 is lost on its way (or refused after the list changed): someone recorded it
4. chain 0 applies #1: set slot 1 to device 0

</details>

<details><summary><code>--wire --chains=2 after-move-phone-two-relayers 13 5000000</code>: (invariant) every operation applied is relayer 0's at its number (depth 5)</summary>

after-move-phone-two-relayers: after the move to the phone: browser 1 uses another relayer [2 chains] [a lost hand-in is recorded]

1. browser 0 plans and keeps #2: set slot 1 to device 0
2. device 2 (words 1) signs #2: set slot 1 to device 0
3. browser 0 receives the answer to #2 and keeps it
4. browser 0's hand-in for chain 0 is lost on its way (or refused after the list changed): someone recorded it
5. chain 0 applies #2: set slot 1 to device 0

</details>

<details><summary><code>--wire --chains=2 after-move-phone-eavesdrop 13 5000000</code>: (invariant) every operation applied is relayer 0's at its number (depth 3)</summary>

after-move-phone-eavesdrop: after the move to the phone: two browsers pair; someone films the phone [2 chains] [a lost hand-in is recorded]

1. browser 0 plans and keeps #2: set slot 1 to device 0
2. device 2 (words 1) signs #2: set slot 1 to device 0
3. chain 0 applies #2: set slot 1 to device 0

</details>

<details><summary><code>--wire --chains=2 --setup-again after-move-phone 13 5000000</code>: P2 no two chains apply different operations at one number (depth 9)</summary>

after-move-phone: after the move to the phone: browsers 0 and 1 each pair their key through the phone [2 chains] [setting up again] [a lost hand-in is recorded]

1. browser 0 plans and keeps #2: set slot 1 to device 0
2. device 1 is set up again from words 1
3. browser 1 plans and keeps #2: set slot 1 to device 1
4. browser 1's own admin key signs #2, and the browser keeps the answer
5. browser 1's hand-in for chain 0 is lost on its way (or refused after the list changed): someone recorded it
6. device 2 (words 1) signs #2: set slot 1 to device 0
7. browser 0 receives the answer to #2 and keeps it
8. browser 0 joins a Safe on chain 1: the owner is created there with its 2 operations
9. chain 0 applies #2: set slot 1 to device 1

</details>

<details><summary><code>--wire --chains=2 --setup-again after-move-phone 13 5000000</code>: no key in two slots (depth 11)</summary>

after-move-phone: after the move to the phone: browsers 0 and 1 each pair their key through the phone [2 chains] [setting up again] [a lost hand-in is recorded]

1. browser 0 plans and keeps #2: set slot 1 to device 0
2. device 1 is set up again from words 1
3. browser 1 plans and keeps #2: set slot 1 to device 1
4. browser 1's own admin key signs #2, and the browser keeps the answer
5. device 2 (words 1) signs #2: set slot 1 to device 0
6. browser 0 receives the answer to #2 and keeps it
7. browser 0's hand-in for chain 0 is lost on its way (or refused after the list changed): someone recorded it
8. chain 0 applies #2: set slot 1 to device 0
9. browser 1 plans and keeps #3: set slot 2 to device 1
10. browser 1's own admin key signs #3, and the browser keeps the answer
11. browser 1 joins a Safe on chain 1: the owner is created there with its 3 operations

</details>

<details><summary><code>--wire --chains=2 --setup-again after-move-phone 13 5000000</code>: answered_one: no browser handed on two operations under one number (depth 9)</summary>

after-move-phone: after the move to the phone: browsers 0 and 1 each pair their key through the phone [2 chains] [setting up again] [a lost hand-in is recorded]

1. browser 0 plans and keeps #2: set slot 1 to device 0
2. browser 1 plans and keeps #2: set slot 1 to device 1
3. device 2 (words 1) signs #2: set slot 1 to device 0
4. browser 1 receives the answer to #2 and keeps it
5. browser 1's hand-in for chain 0 is lost on its way (or refused after the list changed): someone recorded it
6. device 1 is set up again from words 1
7. browser 1 plans and keeps #2: set slot 1 to device 1
8. browser 1's own admin key signs #2, and the browser keeps the answer
9. browser 1 keeps its device record: its key went in with #2

</details>

<details><summary><code>--wire --chains=2 --setup-again after-move-phone 13 5000000</code>: (invariant) every operation applied is relayer 0's at its number (depth 5)</summary>

after-move-phone: after the move to the phone: browsers 0 and 1 each pair their key through the phone [2 chains] [setting up again] [a lost hand-in is recorded]

1. browser 0 plans and keeps #2: set slot 1 to device 0
2. device 2 (words 1) signs #2: set slot 1 to device 0
3. browser 0 receives the answer to #2 and keeps it
4. browser 0's hand-in for chain 0 is lost on its way (or refused after the list changed): someone recorded it
5. chain 0 applies #2: set slot 1 to device 0

</details>

<details><summary><code>--wire --chains=2 --setup-again after-move-board 13 5000000</code>: P2 no two chains apply different operations at one number (depth 9)</summary>

after-move-board: after the move to the board: browsers 0 and 1 each pair their key through the board [2 chains] [setting up again] [a lost hand-in is recorded]

1. browser 0 plans and keeps #2: set slot 1 to device 0
2. device 1 is set up again from words 1
3. browser 1 plans and keeps #2: set slot 1 to device 1
4. browser 1's own admin key signs #2, and the browser keeps the answer
5. browser 1's hand-in for chain 0 is lost on its way (or refused after the list changed): someone recorded it
6. device 3 (words 1) signs #2: set slot 1 to device 0
7. browser 0 receives the answer to #2 and keeps it
8. browser 0 joins a Safe on chain 1: the owner is created there with its 2 operations
9. chain 0 applies #2: set slot 1 to device 1

</details>

<details><summary><code>--wire --chains=2 --setup-again after-move-board 13 5000000</code>: no key in two slots (depth 11)</summary>

after-move-board: after the move to the board: browsers 0 and 1 each pair their key through the board [2 chains] [setting up again] [a lost hand-in is recorded]

1. browser 0 plans and keeps #2: set slot 1 to device 0
2. device 1 is set up again from words 1
3. browser 1 plans and keeps #2: set slot 1 to device 1
4. browser 1's own admin key signs #2, and the browser keeps the answer
5. device 3 (words 1) signs #2: set slot 1 to device 0
6. browser 0 receives the answer to #2 and keeps it
7. browser 0's hand-in for chain 0 is lost on its way (or refused after the list changed): someone recorded it
8. chain 0 applies #2: set slot 1 to device 0
9. browser 1 plans and keeps #3: set slot 2 to device 1
10. browser 1's own admin key signs #3, and the browser keeps the answer
11. browser 1 joins a Safe on chain 1: the owner is created there with its 3 operations

</details>

<details><summary><code>--wire --chains=2 --setup-again after-move-board 13 5000000</code>: (invariant) every operation applied is relayer 0's at its number (depth 5)</summary>

after-move-board: after the move to the board: browsers 0 and 1 each pair their key through the board [2 chains] [setting up again] [a lost hand-in is recorded]

1. browser 0 plans and keeps #2: set slot 1 to device 0
2. device 3 (words 1) signs #2: set slot 1 to device 0
3. browser 0 receives the answer to #2 and keeps it
4. browser 0's hand-in for chain 0 is lost on its way (or refused after the list changed): someone recorded it
5. chain 0 applies #2: set slot 1 to device 0

</details>

<details><summary><code>reset-phone-compromised 13 5000000</code>: no key in two slots (depth 7)</summary>

reset-phone-compromised: reset-phone, and browser 1 may be compromised

1. browser 0 plans and keeps #2: set slot 1 to device 0
2. device 1 is compromised
3. device 2 (words 1) signs #1: update admin to words 1 as the new key [request from a compromised browser]
4. device 2 (words 1) signs #2: set slot 1 to device 0
5. device 2 (words 1) signs #3: set slot 2 to device 0 [request from a compromised browser]
6. chain 0 applies #2: set slot 1 to device 0
7. chain 0 applies #3: set slot 2 to device 0

</details>

<details><summary><code>reset-phone-compromised 13 5000000</code>: (invariant) every operation applied is relayer 0's at its number (depth 3)</summary>

reset-phone-compromised: reset-phone, and browser 1 may be compromised

1. device 1 is compromised
2. device 2 (words 1) signs #2: update admin to words 1 as the new key [request from a compromised browser]
3. chain 0 applies #2: update admin to words 1

</details>

<details><summary><code>reset-board-compromised 13 5000000</code>: no key in two slots (depth 7)</summary>

reset-board-compromised: reset-board, and browser 1 may be compromised

1. browser 0 plans and keeps #2: set slot 1 to device 0
2. device 1 is compromised
3. device 3 (words 1) signs #1: update admin to words 1 as the new key [request from a compromised browser]
4. device 3 (words 1) signs #2: set slot 1 to device 0
5. device 3 (words 1) signs #3: set slot 2 to device 0 [request from a compromised browser]
6. chain 0 applies #2: set slot 1 to device 0
7. chain 0 applies #3: set slot 2 to device 0

</details>

<details><summary><code>reset-board-compromised 13 5000000</code>: (invariant) every operation applied is relayer 0's at its number (depth 3)</summary>

reset-board-compromised: reset-board, and browser 1 may be compromised

1. device 1 is compromised
2. device 3 (words 1) signs #2: update admin to words 1 as the new key [request from a compromised browser]
3. chain 0 applies #2: update admin to words 1

</details>

<details><summary><code>--relearn reset-phone-compromised 13 5000000</code>: no key in two slots (depth 7)</summary>

reset-phone-compromised: reset-phone, and browser 1 may be compromised [relearn]

1. browser 0 plans and keeps #2: set slot 1 to device 0
2. device 1 is compromised
3. device 2 (words 1) signs #1: update admin to words 1 as the new key [request from a compromised browser]
4. device 2 (words 1) signs #2: set slot 1 to device 0
5. device 2 (words 1) signs #3: set slot 2 to device 0 [request from a compromised browser]
6. chain 0 applies #2: set slot 1 to device 0
7. chain 0 applies #3: set slot 2 to device 0

</details>

<details><summary><code>--relearn reset-phone-compromised 13 5000000</code>: (invariant) every operation applied is relayer 0's at its number (depth 3)</summary>

reset-phone-compromised: reset-phone, and browser 1 may be compromised [relearn]

1. device 1 is compromised
2. device 2 (words 1) signs #2: update admin to words 1 as the new key [request from a compromised browser]
3. chain 0 applies #2: update admin to words 1

</details>

<details><summary><code>--relearn reset-board-compromised 13 5000000</code>: no key in two slots (depth 7)</summary>

reset-board-compromised: reset-board, and browser 1 may be compromised [relearn]

1. browser 0 plans and keeps #2: set slot 1 to device 0
2. device 1 is compromised
3. device 3 (words 1) signs #1: update admin to words 1 as the new key [request from a compromised browser]
4. device 3 (words 1) signs #2: set slot 1 to device 0
5. device 3 (words 1) signs #3: set slot 2 to device 0 [request from a compromised browser]
6. chain 0 applies #2: set slot 1 to device 0
7. chain 0 applies #3: set slot 2 to device 0

</details>

<details><summary><code>--relearn reset-board-compromised 13 5000000</code>: (invariant) every operation applied is relayer 0's at its number (depth 3)</summary>

reset-board-compromised: reset-board, and browser 1 may be compromised [relearn]

1. device 1 is compromised
2. device 3 (words 1) signs #2: update admin to words 1 as the new key [request from a compromised browser]
3. chain 0 applies #2: update admin to words 1

</details>

<details><summary><code>--relearn --wire --chains=2 reset-board 13 5000000</code>: (invariant) every operation applied is relayer 0's at its number (depth 7)</summary>

reset-board: after the move to the board, the board is set up again from its words (words 1); browsers 0 and 1 pair through it [2 chains] [a lost hand-in is recorded] [relearn]

1. browser 0 plans and keeps #2: set slot 1 to device 0
2. the member asks device 3 to relearn its owner: sign #1 again as the new key
3. device 3 (words 1) signs #1: update admin to words 1 as the new key
4. device 3 (words 1) signs #2: set slot 1 to device 0
5. browser 0 receives the answer to #2 and keeps it
6. browser 0's hand-in for chain 0 is lost on its way (or refused after the list changed): someone recorded it
7. chain 0 applies #2: set slot 1 to device 0

</details>

<details><summary><code>ot-copy 12 10000000</code>: P1 one hash per one-time key, over every signature that left (depth 5)</summary>

ot-copy: the profile copied to a second browser; requests may be refused

1. browser 0's profile is copied to a new browser
2. browser 0 signs transaction 1 (nonce 0) with one-time key 0
3. browser 0's request with key 0's signature of 1: the relayer refuses it, Safe's service is away
4. browser 1 signs transaction 2 (nonce 0) with one-time key 0
5. browser 1's request with key 0's signature of 2: the relayer keeps it

</details>

<details><summary><code>ot-rollback-lost 12 10000000</code>: P1 one hash per one-time key, over every signature that left (depth 6)</summary>

ot-rollback-lost: as ot-rollback, and a request may be lost on its way after it left

1. browser 0's profile is backed up
2. browser 0 signs transaction 1 (nonce 0) with one-time key 0
3. browser 0's request with key 0's signature of 1: lost on its way
4. browser 0's profile is restored from the backup
5. browser 0 signs transaction 2 (nonce 0) with one-time key 0
6. browser 0's request with key 0's signature of 2: the relayer keeps it

</details>

<details><summary><code>ot-rollback-refused 12 10000000</code>: P1 one hash per one-time key, over every signature that left (depth 6)</summary>

ot-rollback-refused: as ot-rollback, and a request may be refused by the relayer with Safe's service away

1. browser 0's profile is backed up
2. browser 0 signs transaction 1 (nonce 0) with one-time key 0
3. browser 0's request with key 0's signature of 1: the relayer refuses it, Safe's service is away
4. browser 0's profile is restored from the backup
5. browser 0 signs transaction 2 (nonce 0) with one-time key 0
6. browser 0's request with key 0's signature of 2: the relayer keeps it

</details>

<details><summary><code>ot-rollback-relayer-only 12 10000000</code>: P1 one hash per one-time key, over every signature that left (depth 6)</summary>

ot-rollback-relayer-only: as ot-rollback-refused, with Safe's service away throughout

1. browser 0's profile is backed up
2. browser 0 signs transaction 1 (nonce 0) with one-time key 0
3. browser 0's request with key 0's signature of 1: the relayer refuses it, Safe's service is away
4. browser 0's profile is restored from the backup
5. browser 0 signs transaction 2 (nonce 0) with one-time key 0
6. browser 0's request with key 0's signature of 2: the relayer keeps it

</details>

<details><summary><code>ot-rollback-no-check 12 10000000</code>: P1 one hash per one-time key, over every signature that left (depth 6)</summary>

ot-rollback-no-check: as ot-rollback, without the stale-log check

1. browser 0's profile is backed up
2. browser 0 signs transaction 1 (nonce 0) with one-time key 0
3. browser 0's request with key 0's signature of 1: the relayer keeps it
4. browser 0's profile is restored from the backup
5. browser 0 signs transaction 2 (nonce 0) with one-time key 0
6. browser 0's request with key 0's signature of 2: the relayer keeps it

</details>

<details><summary><code>settle --goal=paired after-move-board 5000000</code>: P4/P6: 273 states stuck</summary>

1. the member erases device 3
- there: under way on devices []; answered operations past a chain's counter on devices []; chains differ: false; a relayer's list not applied everywhere: false

</details>

<details><summary><code>settle --no-erase --without=1 --goal=paired after-move-board 5000000</code>: P4/P6: 36 states stuck</summary>

1. browser 1 plans and keeps #2: set slot 1 to device 1
2. device 3 (words 1) signs #2: set slot 1 to device 1
- there: under way on devices [1]; answered operations past a chain's counter on devices []; chains differ: false; a relayer's list not applied everywhere: false

</details>

<details><summary><code>settle --no-erase --goal=paired reset-phone 5000000</code>: P4/P6: 27 states stuck</summary>

- there: under way on devices []; answered operations past a chain's counter on devices []; chains differ: false; a relayer's list not applied everywhere: false

</details>

<details><summary><code>settle --no-erase --goal=paired reset-board 5000000</code>: P4/P6: 27 states stuck</summary>

- there: under way on devices []; answered operations past a chain's counter on devices []; chains differ: false; a relayer's list not applied everywhere: false

</details>

<details><summary><code>settle --goal=paired --setup-again after-move-board 5000000</code>: P4/P6: 28,200 states need a device set up again; then every state settles</summary>

1. the member erases device 3
- there: under way on devices []; answered operations past a chain's counter on devices []; chains differ: false; a relayer's list not applied everywhere: false

</details>

<details><summary><code>settle --relearn --goal=paired --setup-again after-move-board 5000000</code>: P4/P6: 38,080 states need a device set up again; then every state settles</summary>

1. the member erases device 3
- there: under way on devices []; answered operations past a chain's counter on devices []; chains differ: false; a relayer's list not applied everywhere: false

</details>

<details><summary><code>settle --relearn --goal=paired --setup-again=2 after-move-phone 5000000</code>: P4/P6: 31,518 states stuck, 26,460 even with setting up again</summary>

1. browser 0 plans and keeps #2: set slot 1 to device 0
2. browser 1 plans and keeps #2: set slot 1 to device 1
3. device 2 (words 1) signs #2: set slot 1 to device 0
4. browser 1 receives the answer to #2 and keeps it
5. browser 1 plans and keeps #3: set slot 2 to device 1
6. device 2 is set up again from words 1
7. the member asks device 2 to relearn its owner: sign #1 again as the new key
8. device 2 (words 1) signs #1: update admin to words 1 as the new key
9. device 2 (words 1) signs #2: set slot 1 to device 1
10. browser 0 receives the answer to #2 and keeps it
11. browser 0 plans and keeps #3: set slot 2 to device 0
12. device 2 (words 1) signs #3: set slot 2 to device 1
13. browser 0 receives the answer to #3 and keeps it
14. browser 0 hands the relayer its 2 unsent operations for chain 0 (a screen's hand-in, "Send them now", or a join)
- there: under way on devices [0, 1]; answered operations past a chain's counter on devices [0, 1]; chains differ: false; a relayer's list not applied everywhere: true

</details>

<details><summary><code>settle --goal=admin-free new-words-phone-board 5000000</code>: P4/P6: 593 states stuck</summary>

1. device 3 makes new words 2
2. browser 0 asks words 2's device for the new key's half of #2
3. device 3 (words 2) signs #2: update admin to words 2 as the new key
4. browser 0 checks the half and keeps the update #2, unanswered
5. device 2 (words 1) signs #2: update admin to words 2
6. the member erases device 3
- there: under way on devices []; answered operations past a chain's counter on devices []; chains differ: false; a relayer's list not applied everywhere: false

</details>

<details><summary><code>settle --goal=admin-free new-words-board-phone 5000000</code>: P4/P6: 593 states stuck</summary>

1. device 2 makes new words 2
2. browser 0 asks words 2's device for the new key's half of #2
3. device 2 (words 2) signs #2: update admin to words 2 as the new key
4. browser 0 checks the half and keeps the update #2, unanswered
5. device 3 (words 1) signs #2: update admin to words 2
6. the member erases device 2
- there: under way on devices []; answered operations past a chain's counter on devices []; chains differ: false; a relayer's list not applied everywhere: false

</details>

<details><summary><code>settle --goal=admin-free --setup-again=3 new-words-phone-board-kept 5000000</code>: P4/P6: 16,360 states need a device set up again; then every state settles</summary>

1. device 3 makes new words 2
2. browser 0 asks words 2's device for the new key's half of #2
3. device 3 (words 2) signs #2: update admin to words 2 as the new key
4. browser 0 checks the half and keeps the update #2, unanswered
5. device 2 (words 1) signs #2: update admin to words 2
6. device 3 is set up again from words 0
- there: under way on devices []; answered operations past a chain's counter on devices []; chains differ: false; a relayer's list not applied everywhere: false

</details>

<details><summary><code>settle --goal=admin-free halfway-phone-board 5000000</code>: P4/P6: 4,790 states stuck</summary>

- there: under way on devices []; answered operations past a chain's counter on devices []; chains differ: false; a relayer's list not applied everywhere: false

</details>

<details><summary><code>settle --goal=admin-free halfway-board-phone 5000000</code>: P4/P6: 4,790 states stuck</summary>

- there: under way on devices []; answered operations past a chain's counter on devices []; chains differ: false; a relayer's list not applied everywhere: false

</details>

<details><summary><code>settle --goal=admin-free --setup-again=2 halfway-phone-board 5000000</code>: P4/P6: 392,956 states stuck, 390,402 even with setting up again</summary>

1. browser 0 receives the answer to #2 and keeps it
- there: under way on devices []; answered operations past a chain's counter on devices [0]; chains differ: false; a relayer's list not applied everywhere: false

</details>

<details><summary><code>settle --goal=admin-free --setup-again=3 halfway-board-phone 5000000</code>: P4/P6: 392,956 states stuck, 390,402 even with setting up again</summary>

1. browser 0 receives the answer to #2 and keeps it
- there: under way on devices []; answered operations past a chain's counter on devices [0]; chains differ: false; a relayer's list not applied everywhere: false

</details>

<details><summary><code>settle --goal=admin-free gave-up-phone-board 5000000</code>: P4/P6: 144 states stuck</summary>

- there: under way on devices []; answered operations past a chain's counter on devices []; chains differ: false; a relayer's list not applied everywhere: false

</details>

<details><summary><code>settle --goal=admin-free gave-up-board-phone 5000000</code>: P4/P6: 144 states stuck</summary>

- there: under way on devices []; answered operations past a chain's counter on devices []; chains differ: false; a relayer's list not applied everywhere: false

</details>

<details><summary><code>settle --goal=admin-free --setup-again=2 gave-up-phone-board 5000000</code>: P4/P6: 872 states need a device set up again; then every state settles</summary>

- there: under way on devices []; answered operations past a chain's counter on devices []; chains differ: false; a relayer's list not applied everywhere: false

</details>

<details><summary><code>settle --goal=admin-free --setup-again=3 gave-up-board-phone 5000000</code>: P4/P6: 872 states need a device set up again; then every state settles</summary>

- there: under way on devices []; answered operations past a chain's counter on devices []; chains differ: false; a relayer's list not applied everywhere: false

</details>

