import SysModel.Chain
import Device.Spec

/-!
# The whole system: chains, devices, one pool of messages, an attacker

Pairing a key into a slot, emptying a slot, and moving the admin key from a browser to a phone or a board or on to
new words, as the main branch builds them: the extension (`app/src/lib/admin-chain.ts`, `admin-apply.ts`,
`screens/setup.tsx`, `screens/admin-move.tsx`), the phone app and the board, which sign by `device/src/admin.rs`.

Each abstraction gives the attacker at least the power it has in reality:
- **One pool of messages.** Every request, answer and public key any device sends goes into one growing set that the
  attacker reads. No message holds a secret, so this loses nothing. Anything in the pool can be delivered
  any number of times, in any order, or never.
- **Requests reach a phone or a board over a local path** (QR, USB): only from a browser, or from a compromised one,
  which can show any request.
- **Signatures are symbolic** (`Chain.lean`): `sig w n op` is the signature of words `w`'s admin key over (owner,
  number, operation). The attacker has it when it is in the pool or when it knows the words. Signatures are
  deterministic, so a copy and a fresh signature are the same message.
- **Anyone can call a chain or the relayer:** an admin call needs only its signatures, and the relayer keeps the
  first operation per number that would apply.
- **The member approves** on a phone's or board's screen an operation whose key they mean to put in (`intended`): the
  check code binds the owner, the slot and the key, never the number. The slot isn't checked either.

A phone and a board keep the admin device's state (`Device.St`, from `device/src/admin.rs` by `formal/device`) and
sign only when `Device.decide` says so, after writing the records it names (`machine`).

A step is atomic: it reads what the device keeps and writes it again. A crash between two steps loses only what
the device holds in memory (`pending`); a crash inside a step is `formal/keylog`'s, whose results the device kinds
here assume.
-/

namespace SysModel

open Owner

/-! ## Names -/

/-- The owner's address: one owner. -/
def OWNER : Nat := 0
/-- The attacker's own words and device key. -/
def EVIL : Nat := 9
/-- The admin key that words `w` give. -/
def adminKey (w : Nat) : Key := ⟨1, w⟩
/-- Device `d`'s transaction key (a browser's own, from a random seed). -/
def devKey (d : Nat) : Key := ⟨2, d⟩

/-! ## Devices -/

inductive Kind where
  | browser
  | phone
  | board
  deriving DecidableEq, Hashable, Repr

inductive Status where
  | honest
  /-- gone: it takes no more steps -/
  | lost
  /-- the attacker read its storage -/
  | stolen
  /-- the attacker runs it -/
  | compromised
  deriving DecidableEq, Hashable, Repr

/-- The owner as a browser planned an operation on it: the admin key, and per slot the key and the number that set it. -/
abbrev Snap := Key × List (Option (Key × Nat))

/-- An operation in a browser's list: its number, the words whose key signs it, whether it is answered, the owner
state it was planned on (`Basis`), and whether a hand-in has carried it. -/
structure OpRec where
  number : Nat
  op : Op
  signer : Nat
  answered : Bool
  base : Option Snap
  sent : Bool
  deriving DecidableEq, Hashable

instance : Hashable (Device.Move Owner.Op Nat) := ⟨fun m => mixHash (hash m.number) (mixHash (hash m.digest) (hash m.key))⟩
instance : Hashable (Device.St Nat Owner.Op Nat) := ⟨fun s =>
  mixHash (hash s.key) (mixHash (hash s.owner) (mixHash (hash s.adopted) (mixHash (hash s.ops)
    (mixHash (hash s.moving) (mixHash (hash s.moved) (hash s.fresh))))))⟩

/-- The owner a device's words would make, as its own owner (`Device.St.new`): the model's owner for its first words
(0), another owner for any other words. -/
def ownOwner (w : Nat) : Nat := if w = 0 then OWNER else 100 + w

/-- The admin device runs request `a`: while `Device.decide` names a record, the record is written and read in
(`Device.read`); the state it ends in, when `decide` then says sign. `none`: refused, nothing to do, or damage. -/
def machine : Nat → Device.St Nat Op Nat → Device.Ask Nat Op Nat → Option (Device.St Nat Op Nat)
  | 0, _, _ => none
  | f + 1, st, a => match Device.decide st a with
    | .sign => some st
    | .write r => match Device.read st r with
      | .ok st' => machine f st' a
      | .error _ => none
    | _ => none

/-- What a device keeps. A browser: its admin words (hot/hot), its list, and the number that put its key in a slot.
A phone or a board: its words, and the admin device's state (`Device.St`: its own owner,
the owner it adopted and at which number, the digest it signed under each number), `none` until its first record. -/
structure Store where
  words : Option Nat
  ops : List OpRec
  setting : Nat
  adm : Option (Device.St Nat Op Nat)
  /-- a browser's transaction key, from a random seed kept in its profile: a copied profile has the same key -/
  key : Nat
  /-- requests whose unanswered record another replaced, kept with their number until it is answered (a board
  refuses the replacement, and the app asks for the earlier request again) -/
  tried : List OpRec
  deriving DecidableEq, Hashable

def Store.empty : Store := ⟨none, [], 0, none, 0, []⟩

structure Dev where
  store : Store
  /-- an earlier copy of the store, which a rollback restores -/
  backup : Option Store
  status : Status
  /-- in memory only: the move's new-key request shown, waiting for the half (its number, the new words) -/
  pending : Option (Nat × Nat)
  /-- in memory only: a pairing under way, until its device record is kept -/
  pairing : Bool
  /-- in memory only: the slot screen open on its operation's number; it hands that operation in,
  and asks again, while it is open -/
  screen : Option Nat := none
  deriving DecidableEq, Hashable

/-! ## Messages -/

inductive Msg where
  /-- a request for words `w`'s key to sign `op` at number `n`; `fresh`: as the new key -/
  | ask (w n : Nat) (op : Op) (fresh : Bool)
  /-- words `w`'s key's signature of (owner, `n`, `op`) -/
  | sig (w n : Nat) (op : Op)
  /-- a device's admin public key, for words `w` -/
  | pub (w : Nat)
  deriving DecidableEq, Hashable

def encMsg : Msg → List Nat
  | .ask w n op f => [0, w, n, if f then 1 else 0] ++ encOp op
  | .sig w n op => [1, w, n] ++ encOp op
  | .pub w => [2, w]

def lexLt : List Nat → List Nat → Bool
  | [], [] => false
  | [], _ :: _ => true
  | _ :: _, [] => false
  | a :: as, b :: bs => a < b || (a == b && lexLt as bs)

/-- Insert into a sorted list without repeats. -/
def insertBy {α : Type} [DecidableEq α] (key : α → List Nat) (x : α) : List α → List α
  | [] => [x]
  | y :: ys =>
    if x = y then y :: ys
    else if lexLt (key x) (key y) then x :: y :: ys
    else y :: insertBy key x ys

def addMsg (m : Msg) (pool : List Msg) : List Msg := insertBy encMsg m pool
def addNat (n : Nat) (l : List Nat) : List Nat := insertBy (fun k => [k]) n l
def addKey (k : Key) (l : List Key) : List Key := insertBy (fun k => [k.verifier, k.key]) k l

/-! ## The state -/

structure S where
  chains : List Chain
  /-- per chain, the operations applied, in order: the `n`th is number `n + 1`'s -/
  applied : List (List Op)
  devs : List Dev
  pool : List Msg
  /-- words the attacker knows -/
  known : List Nat
  /-- keys the member means to put in (a slot's key, or the admin key) -/
  intended : List Key
  /-- slots the member means to empty -/
  intendedEmpty : List Nat
  /-- each relayer's list: the first operation kept per number. A browser uses one relayer (its settings). -/
  relayers : List (List (Nat × Op))
  /-- words made so far: `0` the first admin key's, then one per device set up with new words -/
  made : Nat
  /-- every (browser, number, operation) a hand-in carried: what left the browser -/
  handed : List (Nat × Nat × Op) := []
  /-- (number, operation) whose signatures someone read on their way to a relayer, in a hand-in that was lost or
  refused -/
  onWire : List (Nat × Op) := []
  deriving DecidableEq, Hashable

/-- Which events and devices a run may use. -/
structure Cfg where
  kinds : List Kind
  chains : Nat
  /-- numbers 1 .. maxN -/
  maxN : Nat
  /-- words 0 .. maxWords - 1 -/
  maxWords : Nat
  crash : Bool
  rollback : Bool
  copy : Bool
  /-- setting a device up again from the words -/
  restore : Bool
  /-- devices the attacker may steal or compromise -/
  attackable : List Nat
  /-- devices that may become the admin device by a move -/
  moveTo : List Nat
  /-- devices present at the start -/
  present : List Nat
  /-- how many relayers, and which one each device uses -/
  relayers : Nat
  relayerOf : List Nat
  /-- a pairing may plan without the relayer's list when it can't read it (`setup.tsx`, `unread`) -/
  unread : Bool
  /-- someone sees every local path too (films the phone's answer, reads the USB): the whole pool is public. Without
  it, a signature is public once a relayer keeps its operation or a chain applies it. -/
  eavesdrop : Bool
  /-- the member may erase the board (its menu), which then starts empty: no words, no log -/
  erase : Bool
  /-- the member may empty a slot (`/slot/N`, `planEmpty`) -/
  empty : Bool
  /-- the slots the member may empty (0-based), to keep a scenario small -/
  emptySlots : List Nat := [0, 1, 2]
  /-- browsers that don't pair their key, to keep a scenario small -/
  noPair : List Nat := []
  /-- a hand-in can leave and be lost (or meet a 409 after the list changed): someone recorded it -/
  wire : Bool := false
  /-- the relearn step (not on the main branch yet): the member asks a phone or a board whose kept
  state adopted no owner to sign again, as the new key, the update a chain applied that made its words admin -/
  relearn : Bool := false
  /-- with `restore`, the devices that may be set up again (all if empty) -/
  restoreDevs : List Nat := []
  /-- the move to new words from the phone or board that holds the admin key (new-words): the new key on another device
  signs first as the new key; the browser keeps the update unanswered with that half, then asks the device that holds
  the admin key for its half -/
  fromDevice : Bool := false
  /-- with `erase`, the devices the member may erase, a phone too (clearing the app's data); every board if empty -/
  eraseDevs : List Nat := []
  /-- words the member didn't keep: no device is set up again from them, and once the device that holds them is erased
  the member no longer approves making their key the admin key -/
  unkept : List Nat := []
  /-- the browser's view of the chains and of its relayer's list: 0 as they are; 1 any earlier state (a lagging RPC
  node or relayer); 2 also slots shown empty (an RPC node that lies; its answers are unsigned); 3 instead slots shown
  with their true setting and a false key, the attacker's -/
  views : Nat

def S.init (cfg : Cfg) : S where
  chains := (List.range cfg.chains).map fun c => if c = 0 then { Chain.fresh (adminKey 0) with live := true }
    else Chain.fresh (adminKey 0)
  applied := (List.range cfg.chains).map fun _ => []
  devs := (List.range cfg.kinds.length).map fun d =>
    ⟨if d = 0 then { Store.empty with words := some 0 } else { Store.empty with key := d }, none,
     if d ∈ cfg.present then .honest else .lost, none, false, none⟩
  pool := []
  known := [EVIL]
  intended := []
  intendedEmpty := []
  relayers := (List.range cfg.relayers).map fun _ => []
  made := 1

/-! ## Helpers -/

def S.dev (s : S) (d : Nat) : Dev := s.devs.getD d ⟨Store.empty, none, .lost, none, false, none⟩
def S.rel (s : S) (r : Nat) : List (Nat × Op) := s.relayers.getD r []
def S.setRel (s : S) (r : Nat) (l : List (Nat × Op)) : S := { s with relayers := s.relayers.set r l }
def Cfg.relayer (cfg : Cfg) (d : Nat) : Nat := cfg.relayerOf.getD d 0
def S.setDev (s : S) (d : Nat) (v : Dev) : S := { s with devs := s.devs.set d v }
def S.setStore (s : S) (d : Nat) (st : Store) : S := s.setDev d { s.dev d with store := st }
def Cfg.kind (cfg : Cfg) (d : Nat) : Kind := cfg.kinds.getD d .phone

def lookupN (l : List (Nat × Op)) (n : Nat) : Option Op := (l.find? (·.1 == n)).map (·.2)

/-- Whether the attacker, or anyone with the pool, has words `w`'s signature of (`n`, `op`). -/
def S.has (s : S) (w n : Nat) (op : Op) : Bool := s.known.contains w || s.pool.contains (.sig w n op)

/-- Whether some device is compromised: it sees what the phone or board answers on its local path, and a
compromised phone or board sees every request; so the attacker is taken to read the whole pool. -/
def S.anyCompromised (s : S) : Bool := s.devs.any (·.status == .compromised)

/-- Whether (`n`, `op`) is public: a relayer serves it, or a chain applied it. -/
def S.published (s : S) (n : Nat) (op : Op) : Bool :=
  s.relayers.any (fun l => lookupN l n == some op) || s.applied.any fun a => a[n - 1]? == some op

/-- Whether anyone at all has words `w`'s signature of (`n`, `op`). -/
def S.hasPublic (cfg : Cfg) (s : S) (w n : Nat) (op : Op) : Bool :=
  s.known.contains w || (s.pool.contains (.sig w n op) &&
    (cfg.eavesdrop || s.anyCompromised || s.published n op || s.onWire.contains (n, op)))

/-- The key an operation puts in, or `none` for emptying a slot. -/
def opKey : Op → Option Key
  | .set _ _ k => k
  | .update k _ => some k

/-- The member approves `op` on a screen they trust: its key is one they mean to put in, and it empties nothing. -/
def S.approves (s : S) : Op → Bool
  -- a set names the key it expects in the slot, and its screen says what it replaces: the member fills empty slots
  -- and replaces no key
  | .set _ was (some k) => was.isNone && s.intended.contains k
  | .set i _ none => s.intendedEmpty.contains i.val
  | .update k r => !r && s.intended.contains k

/-- Every operation the attacker could have signed, for the words and keys in play. -/
def opsInPlay (cfg : Cfg) : List Op :=
  let keys := [devKey 0, devKey 1, devKey EVIL]
  let sets := (List.finRange 3).flatMap fun i => (none :: keys.map some).flatMap fun was =>
    (none :: keys.map some).map fun k => Op.set i was k
  let words := (List.range cfg.maxWords) ++ [EVIL]
  let ups := words.flatMap fun w => [Op.update (adminKey w) false, Op.update (adminKey w) true]
  sets ++ ups


/-- An admin call with what the pool and the attacker hold: number `counter + 1` on chain `c`. -/
def callWith (has : Nat → Nat → Op → Bool) (c : Chain) (op : Op) : Option Chain :=
  let n := c.counter + 1
  let ok := has c.admin.key n op && (match op with
    | .update k _ => k == c.admin || has k.key n op
    | .set _ _ _ => true)
  if c.live && ok then some (c.apply op) else none

/-- An admin call by someone who holds every signature in the pool (the browser that asked for it). -/
def S.call? (s : S) (c : Chain) (op : Op) : Option Chain := callWith s.has c op

/-- The relayer keeps `op` at `n` if no operation holds `n` and it would apply on a chain: from that chain's state
(its creation if the owner isn't there yet), through the relayer's operations above the chain's counter, in order. -/
def S.relayerKeeps (s : S) (has : Nat → Nat → Op → Bool) (r n : Nat) (op : Op) : Bool :=
  (lookupN (s.rel r) n).isNone && s.chains.any fun c0 =>
    let c := if c0.live then c0 else { c0 with live := true }
    if n ≤ c.counter then false else
    let rec go (c : Chain) (k : Nat) : Nat → Option Chain
      | 0 => some c
      | fuel + 1 =>
        if k = n then some c else
        match lookupN (s.rel r) k with
        | none => none
        | some o => match s.call? c o with
          | none => none
          | some c' => go c' (k + 1) fuel
    match go c (c.counter + 1) n with
    | none => false
    | some c' => (callWith has c' op).isSome

/-! ## Planning, as `lib/admin-chain.ts` does it -/

/-- The browser's list with the relayer's: under a number both hold, the relayer's (`withRelayerOps`). -/
def withRelayer (ops : List OpRec) (rel : List (Nat × Op)) : List OpRec :=
  let mine := ops.filter fun o => (lookupN rel o.number).isNone
  mine ++ rel.map fun (n, op) => ⟨n, op, 0, true, none, true⟩

/-- The furthest live chain. -/
def topChain (views : List Chain) : Option Chain :=
  views.foldl (fun (acc : Option Chain) c =>
    if c.live && (acc.map (fun a => decide (a.counter < c.counter))).getD true then some c else acc) none

/-- The furthest live chain's counter and admin key. -/
def topOf (views : List Chain) : Nat × Key :=
  let top := topChain views
  ((top.map (·.counter)).getD 0, (top.map (·.admin)).getD (adminKey 0))

/-- From number `n` on, over the list's answered operations: the first number without one, and the admin key there. -/
def walkAnswered (list : List OpRec) : Nat → Key → Nat → Nat × Key
  | n, signer, 0 => (n, signer)
  | n, signer, fuel + 1 =>
    match list.find? fun o => o.number == n && o.answered with
    | none => (n, signer)
    | some o => walkAnswered list (n + 1) (match o.op with | .update k _ => k | _ => signer) fuel

/-- The furthest chain's counter, and the admin key that signs the list's next operation (`furthest`). -/
def furthest (views : List Chain) (list : List OpRec) : Nat × Key :=
  let (counter, signer) := topOf views
  (counter, (walkAnswered list (counter + 1) signer (list.length + 1)).2)

/-- The number and the signer from one walk: the first number past the counter without an answered operation,
and the admin key there. -/
def openNumber (views : List Chain) (list : List OpRec) : Nat × Key :=
  let (counter, signer) := topOf views
  walkAnswered list (counter + 1) signer (list.length + 1)

/-- `ownerSlots`: the furthest chain's slots, then the list's answered operations past its counter, in order and
without a gap; per slot, the key and the number that set it. -/
def ownerSlots (views : List Chain) (list : List OpRec) : List (Option (Key × Nat)) :=
  let start := match topChain views with
    | some c => (List.finRange 3).map fun i => (c.slot i).map fun h => (h.key, h.setting)
    | none => [none, none, none]
  let rec go (n : Nat) (sl : List (Option (Key × Nat))) : Nat → List (Option (Key × Nat))
    | 0 => sl
    | fuel + 1 =>
      match list.find? fun o => o.number == n && o.answered with
      | none => sl
      | some o =>
        let sl := match o.op with
          | .set i was k => if (sl[i.val]?.bind id).map (·.1) == was then sl.set i.val (k.map (·, n)) else sl
          | .update _ true => [none, none, none]
          | .update _ false => sl
        go (n + 1) sl fuel
  go ((topOf views).1 + 1) start (list.length + 1)

/-- Where `key` sits once the walk's operations apply: the number that put it there. -/
def heldAt (views : List Chain) (list : List OpRec) (key : Key) : Option Nat :=
  (ownerSlots views list).findSome? fun x => x.bind fun (k, n) => if k == key then some n else none

/-- `planPairing`: the number, the slot and the signing key for putting `key` into the owner: the open number
(`furthest`); the slot of an unanswered record there that puts the same key in (the same bytes again) while the walk
shows that slot free, else the first free slot. -/
def planPairing (list : List OpRec) (key : Key) (views : List Chain) : Option (Nat × Slot × Key) :=
  let (counter, _) := furthest views list
  let (n, signer) := openNumber views list
  let again := list.find? fun o => o.number == n && !o.answered &&
    (match o.op with | .set _ _ (some k) => k == key | _ => false)
  match (again.map (·.op) : Option Op) with
  | some (Op.set i _ _) =>
    if !(usedSlots counter).contains i then some (n, i, signer)
    else (freeSlot counter).map fun i => (n, i, signer)
  | _ => (freeSlot counter).map fun i => (n, i, signer)
where
  usedSlots (counter : Nat) : List Slot :=
    let used0 := (List.finRange 3).filter fun i => views.any fun c => c.live && (c.slot i).isSome
    list.foldl (fun (u : List Slot) o =>
      if !o.answered || o.number ≤ counter then u else
      match o.op with
      | .set i _ (some _) => if u.contains i then u else i :: u
      | .set i _ none => u.filter (· != i)
      | _ => u) used0
  freeSlot (counter : Nat) : Option Slot :=
    (List.finRange 3).find? fun i => !(usedSlots counter).contains i

/-- `planEmpty`: the open number and its signing key. -/
def planEmpty (list : List OpRec) (views : List Chain) : Nat × Key := openNumber views list

/-- `planUpdate`: an answered update to `key` past the counter is only sent (`none`); otherwise the open number and
its signing key. -/
def planUpdate (list : List OpRec) (key : Key) (views : List Chain) : Option (Nat × Key) :=
  let (counter, _) := furthest views list
  let mine := list.filter fun o => o.number > counter && (match o.op with | .update k _ => k == key | _ => false)
  let (n, signer) := openNumber views list
  if mine.any (·.answered) || signer == key then none else some (n, signer)

def encRec (o : OpRec) : List Nat := [o.number, o.signer, if o.answered then 1 else 0] ++ encOp o.op

/-- Drop the tried requests whose number is answered, or which are the record again. -/
def Store.tidy (st : Store) : Store :=
  { st with tried := st.tried.filter fun t => !(st.ops.any fun o => o.number == t.number && (o.answered || o.op == t.op)) }

/-- Keep `r` in the store (`putOp`): an unanswered record may be replaced, never an answered one; the replaced
request goes to `tried`. -/
def Store.put (st : Store) (r : OpRec) : Option Store :=
  match st.ops.find? (·.number == r.number) with
  | none => some (Store.tidy { st with ops := st.ops ++ [r] })
  | some o =>
    if o.op = r.op then
      -- a new plan of the same operation takes the new state; an answer keeps the record's
      some (Store.tidy { st with ops := st.ops.map fun x =>
        if x.number == r.number then
          { x with answered := x.answered || r.answered, sent := x.sent || r.sent,
                   base := if r.answered || x.answered then x.base else r.base }
        else x })
    else if o.answered then none
    else some (Store.tidy { st with
      ops := st.ops.map (fun x => if x.number == r.number then r else x)
      tried := insertBy encRec o st.tried })

/-! ## Steps -/

inductive Label where
  | pair (d n : Nat) (op : Op) (unread : Bool)
  | selfSign (d n : Nat)
  | sign (d w n : Nat) (op : Op) (fresh injected : Bool)
  | receive (d n : Nat)
  | record (d n : Nat)
  | attackerHandIn (r n : Nat) (op : Op)
  | apply (c n : Nat) (op : Op)
  | setup (d c k : Nat)
  | relaySend (r c n : Nat) (op : Op)
  | deploy (c : Nat)
  | newWords (d w : Nat)
  | moveAsk (d w n : Nat)
  | moveJoin (d n : Nat)
  | moveKeep (d n : Nat)
  | moveRefused (d n : Nat)
  | orphan (d n : Nat)
  | giveUp (d n : Nat)
  | relearn (d n : Nat)
  | wireLost (d ci : Nat)
  | join (d c k : Nat)
  | emptyPlan (d n i : Nat)
  | dropWords (d : Nat)
  | crash (d : Nat)
  | erase (d : Nat)
  | backup (d : Nat)
  | rollback (d : Nat)
  | copy (src dst : Nat)
  | restore (d w : Nat)
  | steal (d : Nat)
  | compromise (d : Nat)

def showWas : Option Key → String
  | none => ""
  | some k => s!" (expecting {if k.verifier = 2 then "device" else "key"} {k.key})"

def showOp : Op → String
  | .set i was (some k) => s!"set slot {i.val + 1} to {if k.verifier = 2 then "device" else "key"} {k.key}{showWas was}"
  | .set i was none => s!"empty slot {i.val + 1}{showWas was}"
  | .update k r => s!"update admin to words {k.key}{if r then " with reset" else ""}"

def Label.show : Label → String
  | .pair d n op u => s!"browser {d} plans and keeps #{n}: {showOp op}{if u then " [the relayer's list unread]" else ""}"
  | .selfSign d n => s!"browser {d}'s own admin key signs #{n}, and the browser keeps the answer"
  | .sign d w n op f i => s!"device {d} (words {w}) signs #{n}: {showOp op}{if f then " as the new key" else ""}{if i then " [request from a compromised browser]" else ""}"
  | .receive d n => s!"browser {d} receives the answer to #{n} and keeps it"
  | .record d n => s!"browser {d} keeps its device record: its key went in with #{n}"
  | .attackerHandIn r n op => s!"anyone hands #{n} to relayer {r}: {showOp op}"
  | .apply c n op => s!"chain {c} applies #{n}: {showOp op}"
  | .setup d c k => s!"browser {d} joins a Safe on chain {c}: the owner is created there with its {k} operations"
  | .relaySend r c n op => s!"relayer {r} sends #{n} on chain {c}: {showOp op}"
  | .deploy c => s!"the owner is created on chain {c}"
  | .newWords d w => s!"device {d} makes new words {w}"
  | .moveAsk d w n => s!"browser {d} asks words {w}'s device for the new key's half of #{n}"
  | .moveKeep d n => s!"browser {d} checks the half and keeps the update #{n}, unanswered"
  | .wireLost d ci => s!"browser {d}'s hand-in for chain {ci} is lost on its way (or refused after the list changed): someone recorded it"
  | .giveUp d n => s!"browser {d} gives the move #{n} up (the device with its new key is gone): it drops the new key's half"
  | .relearn d n => s!"the member asks device {d} to relearn its owner: sign #{n} again as the new key"
  | .orphan d n => s!"browser {d} finds #{n} planned on an owner state that is gone, never carried: it loses its answer"
  | .join d c k => s!"browser {d} hands the relayer its {k} unsent operations for chain {c} (a screen's hand-in, \"Send them now\", or a join)"
  | .moveRefused d n => s!"browser {d} can't keep the update #{n}: another operation is kept there; the move stops"
  | .moveJoin d n => s!"browser {d} signs #{n} with its admin key, joins the halves and keeps the move"
  | .emptyPlan d n i => s!"browser {d} plans and keeps #{n}: empty slot {i + 1}"
  | .dropWords d => s!"browser {d} deletes its admin words"
  | .crash d => s!"device {d} restarts (or the member reloads it)"
  | .erase d => s!"the member erases device {d}"
  | .backup d => s!"browser {d}'s profile is backed up"
  | .rollback d => s!"browser {d}'s profile is restored from the backup"
  | .copy a b => s!"browser {a}'s profile is copied to browser {b}"
  | .restore d w => s!"device {d} is set up again from words {w}"
  | .steal d => s!"device {d} is stolen"
  | .compromise d => s!"device {d} is compromised"

/-- What a browser may read of one chain: the state now; with `views ≥ 1` any earlier one (the owner not created
yet, or a prefix of what it applied); with `views = 2` also each of those with its slots shown empty. -/
def S.chainViews (cfg : Cfg) (s : S) (ci : Nat) : List Chain :=
  let c := s.chains.getD ci (Chain.fresh (adminKey 0))
  if cfg.views = 0 || !c.live then [c] else
  let a := s.applied.getD ci []
  let start := { Chain.fresh (adminKey 0) with live := true }
  let lag := Chain.fresh (adminKey 0) :: (List.range (a.length + 1)).map fun k => (a.take k).foldl Chain.apply start
  if cfg.views = 1 then lag else
  if cfg.views = 3 then
    -- the true setting with a false key: each slot that holds a key is shown holding the attacker's device key
    let fake := fun (h : Option Held) => h.map fun x => ({ x with key := devKey EVIL } : Held)
    lag ++ lag.map fun v => { v with s0 := fake v.s0, s1 := fake v.s1, s2 := fake v.s2 }
  else lag ++ lag.map fun v => { v with s0 := none, s1 := none, s2 := none }

/-- Every view a browser may have of all the chains at once. -/
def S.views (cfg : Cfg) (s : S) : List (List Chain) :=
  (List.range s.chains.length).foldr (fun ci acc => (s.chainViews cfg ci).flatMap fun v => acc.map (v :: ·)) [[]]

/-- What a browser may read of its relayer's list: the list now, or with `views ≥ 1` any earlier one. -/
def S.relViews (cfg : Cfg) (s : S) (r : Nat) : List (List (Nat × Op)) :=
  let l := s.rel r
  if cfg.views = 0 then [l] else (List.range (l.length + 1)).map l.take

/-- `moveUnderWay`: a move this browser signed and kept that hasn't ended: this browser still holds
its words, and after the walk the admin key is the move's key. -/
def S.moveOf (cfg : Cfg) (s : S) (d : Nat) : Option Nat :=
  let st := (s.dev d).store
  match st.words with
  | none => none
  | some mine =>
    let signer := (openNumber s.chains (withRelayer st.ops (s.rel (cfg.relayer d)))).2
    (st.ops.reverse.find? fun o => o.answered && o.signer == mine &&
      (match o.op with | .update k _ => k == signer && k != adminKey mine | _ => false)).map (·.number)

def Snap.apply (sn : Snap) (n : Nat) : Op → Snap
  | .set i was k => if (sn.2[i.val]?.bind id).map (·.1) == was then (sn.1, sn.2.set i.val (k.map (·, n))) else sn
  | .update k reset => (k, if reset then [none, none, none] else sn.2)

/-- The owner state below number `n`: the furthest chain's, then the list's answered operations up to `n - 1`, without a
gap; `none` if a chain is past `n - 1`, or the walk doesn't reach `n`. -/
def snapAt (views : List Chain) (list : List OpRec) (n : Nat) : Option Snap :=
  let (counter, start) : Nat × Snap := match topChain views with
    | some c => (c.counter, (c.admin, (List.finRange 3).map fun i => (c.slot i).map fun h => (h.key, h.setting)))
    | none => (0, (adminKey 0, [none, none, none]))
  if counter ≥ n then none else
  (List.range (n - 1 - counter)).foldl (fun (acc : Option Snap) k => acc.bind fun sn =>
    let m := counter + 1 + k
    (list.find? fun o => o.number == m && o.answered).map fun o => sn.apply m o.op) (some start)

/-- A browser's steps. -/
def browserSteps (cfg : Cfg) (s : S) (d : Nat) : List (Label × S) :=
  let dv := s.dev d
  let st := dv.store
  let r := cfg.relayer d
  let base := fun (n : Nat) (views : List Chain) (l : List OpRec) => snapAt views l n
  let list := withRelayer st.ops (s.rel r)
  -- pairing its own key: a pairing starts again after a reload, until the device record is kept
  let lists : List (Bool × List OpRec) := (s.relViews cfg r).map (fun l => (false, withRelayer st.ops l)) ++
    (if cfg.unread then [(true, st.ops)] else [])
  let plans : List (Bool × List OpRec × List Chain) := lists.flatMap fun (u, l) => (s.views cfg).map fun v => (u, l, v)
  let pair : List (Label × S) :=
    if st.setting ≠ 0 || cfg.noPair.contains d then [] else
    plans.filterMap fun (unread, l, views) =>
    -- if this key sits in a slot once the walk's operations apply (`ownerSlots`), the pairing is
    -- that operation: it goes on from the hand-in, and keeps the device record once the relayer holds the operation
    -- or a chain shows the key; nothing is signed again
    match heldAt views l (devKey st.key) with
    | some _ => none
    | none =>
    match planPairing l (devKey st.key) views with
    | none => none
    | some (n, i, signer) =>
      if n > cfg.maxN then none else
      -- the pairing fills a slot its plan shows free, and names it as empty
      let op := Op.set i none (some (devKey st.key))
      match st.put ⟨n, op, signer.key, false, base n views l, false⟩ with
      | none => none
      | some st' =>
        let s1 := { (s.setDev d { dv with store := st', pairing := true }) with
          intended := addKey (devKey st.key) s.intended }
        let s2 := if st.words = some signer.key then s1 else { s1 with pool := addMsg (.ask signer.key n op false) s1.pool }
        some (.pair d n op unread, s2)
  -- if this key sits in a slot once the walk's operations apply (`ownerSlots`), the pairing is that
  -- operation: one hand-in (setup.tsx handInThenRecord), then the device record; only a 409 (another operation under
  -- the number) stops it; a refusal of another kind, or the relayer away, and the record is written anyway
  -- `handInUnsent` (admin-apply.ts): every hand-in carries the walk's unsent answered operations: from
  -- the chain's counter, in order, without a gap; numbers the relayer holds are left out; the relayer keeps the batch
  -- if it applies on that chain and no number conflicts. It runs in a pairing, a slot screen, the move, keepEarlier,
  -- "Send them now" on the home screen, and a join's setup.
  let batches : List (Nat × Nat × S) :=
    (List.range s.chains.length).filterMap fun ci =>
    let c := s.chains.getD ci (Chain.fresh (adminKey 0))
    if !c.live then none else
    -- a record whose planned-on state the walk below it no longer gives is not sent: the batch stops there
    let stale := fun (o : OpRec) => match o.base with
      | some b => snapAt [c] list o.number != some b
      | none => false
    let seq := (List.range cfg.maxN).map (· + 1) |>.foldl (fun (acc : List (Nat × Op) × Bool) n =>
      if !acc.2 || n ≤ c.counter then acc else
      match list.find? fun o => o.number == n && o.answered with
      | none => (acc.1, false)
      | some o => if stale o then (acc.1, false) else (acc.1 ++ [(n, o.op)], true)) ([], true) |>.1
    if seq.all (fun (n, op) => lookupN (s.rel r) n == some op) then none else
    if seq.any (fun (n, op) => match lookupN (s.rel r) n with | some o => o != op | none => false) then none else
    let run := seq.foldl (fun (acc : Option Chain) (_, op) => acc.bind fun c => s.call? c op) (some c)
    if run.isNone then none else
    let rel := seq.foldl (fun l (n, op) => if (lookupN l n).isSome then l else l ++ [(n, op)]) (s.rel r)
    let fresh := seq.filter fun (n, _) => (lookupN (s.rel r) n).isNone
    let sentOps := st.ops.map fun o => if fresh.any (·.1 == o.number) then { o with sent := true } else o
    let handed := fresh.foldl (fun h (n, op) => insertBy (fun (x : Nat × Nat × Op) => [x.1, x.2.1] ++ encOp x.2.2) (d, n, op) h) s.handed
    let s' := { (s.setRel r rel) with handed := handed }
    some (ci, fresh.length, s'.setStore d { st with ops := sentOps })
  let pairA : List (Label × S) :=
    if st.setting ≠ 0 || cfg.noPair.contains d then [] else
    plans.flatMap fun (_, l, views) =>
    match heldAt views l (devKey st.key) with
    | none => []
    | some m =>
      let recorded := fun (s' : S) =>
        let v := s'.dev d
        let v' := { v with pairing := false }
        s'.setDev d { v' with store := { v.store with setting := m } }
      -- verdict (admin-apply.ts): the relayer's op under m decides; else a chain past m, by the effect; else open
      let onChain := s.chains.any fun c => c.live && c.counter ≥ m &&
        (List.finRange 3).any fun i => (c.slot i).map (fun h => (h.key, h.setting)) == some (devKey st.key, m)
      match lookupN (s.rel r) m with
      | some (.set _ _ (some k)) => if k == devKey st.key then [(.record d m, recorded s)] else []
      | some _ => []
      | none =>
        if onChain then [(.record d m, recorded s)] else
        batches.map fun (_, _, s') => (.record d m, recorded s')
  -- its own admin key signs what its list shows (hot/hot)
  let self : List (Label × S) := match st.words with
    | none => []
    | some w => (st.ops.filter fun o => !o.answered && o.signer == w &&
        (match o.op with | .set _ _ _ => true | _ => false)).filterMap
        fun o => (st.put { o with answered := true }).map fun st' =>
          (.selfSign d o.number, { (s.setStore d st') with pool := addMsg (.sig w o.number o.op) s.pool })
  -- an answer: kept in the list
  -- a replaced request is asked again only of a board that refused the new one (error 10)
  let boardWords := fun (w : Nat) => (List.range cfg.kinds.length).any fun e =>
    cfg.kind e != .browser && (s.dev e).status == .honest &&
      (s.dev e).store.words == some w
  -- the phone gives back what it signed under a number (the admin app's "What this phone signed", which the
  -- extension reads as a QR code, `admin-sign.tsx`); the board doesn't
  let givenBack : List OpRec :=
    (st.ops.filter fun o => !o.answered && boardWords o.signer).flatMap fun o =>
      (List.range cfg.kinds.length).flatMap fun e =>
        let b := (s.dev e).store
        if cfg.kind e == .phone && b.words == some o.signer then
          match b.adm.bind fun m => if m.owner == OWNER then Device.signed m.ops o.number else none with
          | some op =>
            -- this browser's own earlier request comes back by `tried`, with its first state
            if op == o.op || st.tried.any (fun t => t.number == o.number && t.op == op) then [] else
            -- the member confirms what it does to the owner as it is now (a `set` onto a slot
            -- holding another key shows as a replacement, which the member refuses), and the record takes the
            -- present walk's state
            (s.views cfg).filterMap fun v => match snapAt v list o.number with
              | none => none
              | some sn =>
                let replaces := match op with
                  | .set i was (some k) => was.isSome || match sn.2[i.val]? with
                    | some (some (k', _)) => k' != k
                    | _ => false
                  | _ => false
                if replaces then none else some { o with op := op, base := some sn }
          | none => []
        else []
  let recv : List (Label × S) := ((st.ops ++ st.tried.filter (boardWords ·.signer) ++ givenBack).filter fun o => !o.answered && s.pool.contains (.sig o.signer o.number o.op) &&
      (match o.op with | .update k _ => k == adminKey o.signer || s.pool.contains (.sig k.key o.number o.op) | _ => true)).filterMap
      fun o => (st.put { o with answered := true }).map fun st' => (.receive d o.number, s.setStore d st')
  -- the move: ask the new device for its half
  let ask : List (Label × S) :=
    if dv.pending.isSome || st.words.isNone || (s.moveOf cfg d).isSome then [] else
    (s.pool.filterMap fun m => match m with | .pub w => some w | _ => none).flatMap fun w =>
      (s.views cfg).filterMap fun views =>
      match planUpdate list (adminKey w) views with
      | none => none
      | some (n, signer) =>
        if n > cfg.maxN || st.words != some signer.key then none else
        let op := Op.update (adminKey w) false
        some (.moveAsk d w n, { (s.setDev d { dv with pending := some (n, w) }) with
          pool := addMsg (.ask w n op true) s.pool })
  -- the move: the half came back; the update is kept unanswered first, then this browser's admin key signs it and
  -- the update is kept answered; a reload may fall between the two
  let join : List (Label × S) := match dv.pending, st.words with
    | some (n, w), some mine =>
      let op := Op.update (adminKey w) false
      if !s.pool.contains (.sig w n op) then [] else
      match (st.ops.find? (·.number == n)).map (·.op == op), st.put ⟨n, op, mine, false, base n s.chains list, false⟩ with
      | some true, _ =>
        match st.put ⟨n, op, mine, true, base n s.chains list, false⟩ with
        | none => []
        | some st' =>
          let dv' := { dv with store := st', pending := none }
          [(.moveJoin d n, { (s.setDev d dv') with pool := addMsg (.sig mine n op) s.pool })]
      | _, some st' => [(.moveKeep d n, s.setStore d st')]
      | _, none => [(.moveRefused d n, s.setDev d { dv with pending := none })]
    | _, _ => []
  -- emptying a slot
  let emptyPlans : List (Label × S) :=
    if !cfg.empty || (st.setting == 0 && st.words.isNone) || dv.pairing then [] else
    ((List.finRange 3).filter (cfg.emptySlots.contains ·.val)).flatMap fun i => (s.views cfg).filterMap fun views =>
      let (n, signer) := planEmpty list views
      if n > cfg.maxN then none else
      -- it names the key the walk shows in the slot
      let op := Op.set i (((ownerSlots views list)[i.val]?.bind id).map (·.1)) none
      match st.put ⟨n, op, signer.key, false, base n views list, false⟩ with
      | none => none
      | some st' =>
        let s1 := { (s.setDev d { dv with store := st' }) with
          intendedEmpty := addNat i.val s.intendedEmpty }
        let s2 := if st.words = some signer.key then s1 else { s1 with pool := addMsg (.ask signer.key n op false) s1.pool }
        some (.emptyPlan d n i.val, s2)
  -- the move: its relayer kept it, so the words go
  let drop : List (Label × S) := match s.moveOf cfg d with
    | some n =>
      -- verdict "mine": the relayer's list holds it, or a chain past n shows its effect
      let kept := (st.ops.find? (·.number == n)).map (fun o => lookupN (s.rel r) n == some o.op) == some true
      let onChain := (st.ops.find? (·.number == n)).any fun o => match o.op with
        | .update k _ => s.chains.any fun c => c.live && c.counter ≥ n && c.admin == k
        | _ => false
      if kept || onChain then [(.dropWords d, s.setStore d { st with words := none })] else []
    | none => []
  -- joining a Safe on a chain where the owner doesn't exist yet: the setup, through its relayer, creates it and
  -- applies the list's answered operations (`catchUp`); the relayer refuses an operation another holds its number at,
  -- and keeps the setup's operations
  let setups : List (Label × S) := (List.range s.chains.length).filterMap fun ci =>
    let c0 := s.chains.getD ci (Chain.fresh (adminKey 0))
    if c0.live then none else
    let seq := (List.range cfg.maxN).map (· + 1) |>.foldl (fun (acc : List (Nat × Op) × Bool) n =>
      if !acc.2 then acc else
      match list.find? fun o => o.number == n && o.answered with
      | none => (acc.1, false)
      | some o => (acc.1 ++ [(n, o.op)], true)) ([], true) |>.1
    if seq.any (fun (n, op) => match lookupN (s.rel r) n with | some o => o != op | none => false) then none else
    let run := seq.foldl (fun (acc : Option Chain) (_, op) => acc.bind fun c => s.call? c op) (some { c0 with live := true })
    match run with
    | none => none
    | some c' =>
      let rel := seq.foldl (fun l (n, op) => if (lookupN l n).isSome then l else l ++ [(n, op)]) (s.rel r)
      let s' := s.setRel r rel
      let s' := { s' with chains := s.chains.set ci c' }
      some (.setup d ci seq.length, { s' with applied := s.applied.set ci (seq.map (·.2)) })
  let handAll := batches.map fun (ci, k, s') => (.join d ci k, s')
  -- the same hand-in, lost on its way (or refused after the list changed): it left, someone read it, the relayer
  -- holds nothing new and the browser doesn't know
  let wireLost : List (Label × S) := if !cfg.wire then [] else batches.filterMap fun (ci, _, s') =>
    let fresh := (s'.rel r).filter fun x => !(s.rel r).contains x
    if fresh.all (s.onWire.contains ·) then none else
    some (.wireLost d ci, { s' with relayers := s.relayers, onWire := fresh.foldl (fun l x => if l.contains x then l else l ++ [x]) s.onWire })
  -- `dropAnswer`: a record whose planned-on state is gone and that no hand-in carried loses its answer, so its number
  -- is open again; read through the browser's view
  let orphans : List (Label × S) :=
    (st.ops.filter fun o => o.answered && !o.sent).flatMap fun o => match o.base with
      | none => []
      | some b =>
        let seen := (s.relViews cfg r).any fun l => (lookupN l o.number).isNone &&
          (s.views cfg).any fun v => match snapAt v (withRelayer st.ops l) o.number with
            | some b' => b' != b
            | none => false
        if !seen then [] else
        [(.orphan d o.number, s.setStore d { st with ops := st.ops.map fun x =>
          if x.number == o.number then { x with answered := false } else x })]
  -- the move to another device's key from the phone or board that holds the admin key (`admin-move.tsx`, `update`):
  -- the new device signs as the new key first; the browser keeps the update unanswered with that half (`rec.half`), then asks
  -- the device that holds the admin key for its half; the answer is received as any other (both halves in)
  let askFrom : List (Label × S) :=
    if !cfg.fromDevice || dv.pending.isSome || st.words.isSome then [] else
    (s.pool.filterMap fun m => match m with | .pub w => some w | _ => none).flatMap fun w =>
      (s.views cfg).filterMap fun views =>
      match planUpdate list (adminKey w) views with
      | none => none
      | some (n, signer) =>
        if n > cfg.maxN || signer.key == w then none else
        let op := Op.update (adminKey w) false
        some (.moveAsk d w n, { (s.setDev d { dv with pending := some (n, w) }) with
          pool := addMsg (.ask w n op true) s.pool })
  let joinFrom : List (Label × S) :=
    if !cfg.fromDevice || st.words.isSome then [] else
    match dv.pending with
    | none => []
    | some (n, w) =>
      let op := Op.update (adminKey w) false
      if !s.pool.contains (.sig w n op) then [] else
      match planUpdate list (adminKey w) s.chains with
      | some (n', signer) =>
        if n' != n then [(.moveRefused d n, s.setDev d { dv with pending := none })] else
        match st.put ⟨n, op, signer.key, false, base n s.chains list, false⟩ with
        | some st' => [(.moveKeep d n, { (s.setDev d { dv with store := st', pending := none }) with
            pool := addMsg (.ask signer.key n op false) s.pool })]
        | none => [(.moveRefused d n, s.setDev d { dv with pending := none })]
      | none => [(.moveRefused d n, s.setDev d { dv with pending := none })]
  -- the `current` stage's way out: "the device with key K is gone: give this move up". The browser
  -- drops the new key's half it kept; the record stays an unanswered request, which may be replaced. With the new
  -- device erased, no honest party holds that half any more
  let giveUp : List (Label × S) := if !cfg.fromDevice || st.words.isSome then [] else
    (st.ops.filter fun o => !o.answered && match o.op with
      | .update k _ => !s.intended.contains k
      | _ => false).filterMap fun o => match o.op with
      | .update k _ =>
        if !s.pool.contains (.sig k.key o.number o.op) then none else
        some (.giveUp d o.number, { (s.setDev d { dv with pending := none }) with
          pool := s.pool.filter (· != .sig k.key o.number o.op) })
      | _ => none
  pair ++ pairA ++ self ++ recv ++ ask ++ join ++ drop ++ setups ++ emptyPlans ++ handAll ++ wireLost ++ orphans ++
    askFrom ++ joinFrom ++ giveUp

/-- Whether some browser is compromised: it can show a phone or board any request. -/
def S.injects (s : S) (cfg : Cfg) : Bool :=
  (List.range cfg.kinds.length).any fun d => cfg.kind d == .browser && (s.dev d).status == .compromised

/-- A phone's or board's steps: signing a request the member approves. -/
def signerSteps (cfg : Cfg) (s : S) (d : Nat) : List (Label × S) :=
  let dv := s.dev d
  let st := dv.store
  match st.words with
  | none => []
  | some w =>
    let asked := s.pool.filterMap fun m => match m with
      | .ask w' n op f => if w' == w then some (n, op, f, false) else none
      | _ => none
    let injected := if s.injects cfg then
        (List.range cfg.maxN).flatMap fun k => (opsInPlay cfg).flatMap fun op =>
          [(k + 1, op, false, true), (k + 1, op, true, true)]
      else []
    -- relearn: the update a live chain applied that made these words admin, asked again
    let relearn : List (Label × S) := if !cfg.relearn then [] else
      let m := st.adm.getD (Device.St.new w (ownOwner w))
      if m.adopted.isSome || m.owner == OWNER then [] else
      let up := Op.update (adminKey w) false
      let applied := (List.range s.chains.length).flatMap fun ci =>
        if !(s.chains.getD ci (Chain.fresh (adminKey 0))).live then [] else
        let a := s.applied.getD ci []
        (List.range a.length).filterMap fun i => if a[i]? == some up then some (i + 1) else none
      applied.eraseDups.filterMap fun n =>
        if s.pool.contains (.ask w n up true) then none else some (.relearn d n, { s with pool := addMsg (.ask w n up true) s.pool })
    relearn ++ (asked ++ injected).filterMap fun (n, op, fresh, inj) =>
      -- a device may sign again what is signed already (the same message: signatures are deterministic); that is a
      -- step only when it changes what the device keeps, an adoption say (`runs`)
      let dup := s.pool.contains (.sig w n op)
      if !s.approves op then none else
      if fresh && op != Op.update (adminKey w) false then none else
      if inj && asked.contains (n, op, fresh, false) then none else
      let s' := { s with pool := addMsg (.sig w n op) s.pool }
      -- the phone and the board run the admin device's rules: an operation of the owner, or as a new
      -- key the update to its own key, which adopts the owner
      let runs := fun (_ : Unit) =>
        let m := st.adm.getD (Device.St.new w (ownOwner w))
        let a : Device.Ask Nat Op Nat := if fresh then .asNewKey OWNER n op else .op OWNER n op
        (machine 3 m a).bind fun m' =>
          if dup && st.adm == some m' then none else some (.sign d w n op fresh inj, s'.setStore d { st with adm := some m' })
      if cfg.kind d == .browser then none else runs ()

/-- Steps anyone can take: calls on a chain, creating the owner, handing a signed operation to the relayer. -/
def anyoneSteps (cfg : Cfg) (s : S) : List (Label × S) :=
  let chainSteps := (List.range s.chains.length).flatMap fun ci =>
    let c := s.chains.getD ci (Chain.fresh (adminKey 0))
    if !c.live then [(.deploy ci, { s with chains := s.chains.set ci { c with live := true } })] else
    if c.counter ≥ cfg.maxN then [] else
    (opsInPlay cfg).filterMap fun op =>
      (callWith (s.hasPublic cfg) c op).map fun c' => (.apply ci (c.counter + 1) op,
        { s with chains := s.chains.set ci c', applied := s.applied.modify ci (· ++ [op]) })
  let hand := (List.range cfg.relayers).flatMap fun r => (List.range cfg.maxN).flatMap fun k =>
    (opsInPlay cfg).filterMap fun op =>
      let n := k + 1
      if s.relayerKeeps (s.hasPublic cfg) r n op then some (.attackerHandIn r n op, s.setRel r (s.rel r ++ [(n, op)]))
      else none
  let relay := (List.range cfg.relayers).flatMap fun r => (List.range s.chains.length).filterMap fun ci =>
    let c := s.chains.getD ci (Chain.fresh (adminKey 0))
    if !c.live then none else
    match lookupN (s.rel r) (c.counter + 1) with
    | none => none
    | some op => (s.call? c op).map fun c' => (.relaySend r ci (c.counter + 1) op,
        { s with chains := s.chains.set ci c', applied := s.applied.modify ci (· ++ [op]) })
  chainSteps ++ hand ++ relay

/-- Events: crashes, backups and rollbacks, copies, setting up again from the words, theft, compromise. -/
def eventSteps (cfg : Cfg) (s : S) (d : Nat) : List (Label × S) :=
  let dv := s.dev d
  let k := cfg.kind d
  -- a reload or a restart: always possible; it loses what the browser held in memory
  let crash := if dv.pending.isSome || dv.pairing || dv.screen.isSome then
      [(.crash d, s.setDev d { dv with pending := none, pairing := false, screen := none })] else []
  let backup := if cfg.rollback && k == .browser && dv.backup != some dv.store then
      [(.backup d, s.setDev d { dv with backup := some dv.store })] else []
  let rollback := match dv.backup with
    | some b => if cfg.rollback && b != dv.store then [(.rollback d, s.setDev d { dv with store := b, pending := none, pairing := false, screen := none })] else []
    | none => []
  let copy := if cfg.copy && k == .browser then (List.range cfg.kinds.length).filterMap fun t =>
      if t != d && cfg.kind t == .browser && (s.dev t).status == .honest && (s.dev t).store != dv.store
      then some (.copy d t, s.setDev t { s.dev t with store := dv.store, pending := none, pairing := false, screen := none }) else none
    else []
  let restore := if !cfg.restore || !(cfg.restoreDevs.isEmpty || cfg.restoreDevs.contains d) then [] else (List.range s.made).filterMap fun w =>
    if cfg.unkept.contains w then none else
    let st := match k with
      | .browser => { Store.empty with words := some w, key := d }
      | _ => { Store.empty with words := some w }
    if st == dv.store then none else some (.restore d w, s.setDev d { dv with store := st, pending := none, pairing := false, screen := none })
  -- the move: a phone or board makes new words, and shows its key; the member means to make it the admin key
  let words := if cfg.moveTo.contains d && s.made < cfg.maxWords && dv.store.words.isNone then
      let w := s.made
      [(.newWords d w, { (s.setStore d { Store.empty with words := some w }) with
        made := w + 1, pool := addMsg (.pub w) s.pool, intended := addKey (adminKey w) s.intended })]
    else []
  let learnt := (dv.store.words.toList ++ (dv.backup.bind (·.words)).toList).foldl (fun l w => addNat w l) s.known
  let attack := if cfg.attackable.contains d then
      [(.steal d, { (s.setDev d { dv with status := .stolen }) with known := learnt }),
       (.compromise d, { (s.setDev d { dv with status := .compromised }) with known := learnt })]
    else []
  let erase := if cfg.erase && (if cfg.eraseDevs.isEmpty then k == .board else cfg.eraseDevs.contains d) && dv.store != Store.empty then
      let s' := s.setDev d { dv with store := Store.empty, pending := none }
      -- words the member didn't keep: their key is gone with the device, and the member approves it no more
      let s' := match dv.store.words with
        | some w => if cfg.unkept.contains w then { s' with intended := s'.intended.filter (· != adminKey w) } else s'
        | none => s'
      [(.erase d, s')] else []
  crash ++ backup ++ rollback ++ copy ++ restore ++ words ++ attack ++ erase

/-- Every step from `s`. -/
def next (cfg : Cfg) (s : S) : List (Label × S) :=
  let devSteps := (List.range cfg.kinds.length).flatMap fun d =>
    let dv := s.dev d
    if dv.status != .honest then [] else
    (match cfg.kind d with
      | .browser => browserSteps cfg s d
      | _ => signerSteps cfg s d) ++ eventSteps cfg s d
  devSteps ++ anyoneSteps cfg s

/-! ## Properties -/

/-- P2: no two chains applied different operations at one number. -/
def p2 (s : S) : Bool :=
  s.applied.all fun a => s.applied.all fun b =>
    (List.range (min a.length b.length)).all fun i => a[i]? == b[i]?

/-- The invariant for P2's proof: every operation a chain applied is relayer 0's at its number. -/
def byRelayer (s : S) : Bool :=
  s.applied.all fun a => (List.range a.length).all fun i => lookupN (s.rel 0) (i + 1) == a[i]?

/-- `answered_one` in the system: no browser handed on two operations under one number. -/
def handedOne (s : S) : Bool :=
  s.handed.all fun (d, n, op) => s.handed.all fun (d', n', op') => d != d' || n != n' || op == op'

/-- P3a: every operation a chain applied puts in a key the member meant, and empties nothing. -/
def p3 (s : S) : Bool := s.applied.all fun ops => ops.all s.approves

/-- P3b: no operation a chain applied took a member's device key out of a slot by putting another key there. The
member never means to replace a key in this scope. -/
def p3b (s : S) : Bool :=
  s.applied.all fun ops => (ops.foldl (fun (acc : Option Chain) op => acc.bind fun c =>
    match op with
    | .set i was (some k) => match c.slot i with
      | some h => if (c.slot i).map Held.key == was && h.key != k && h.key.verifier == 2 && h.key.key != EVIL then none
        else some (c.apply op)
      | none => some (c.apply op)
    | _ => some (c.apply op)) (some { Chain.fresh (adminKey 0) with live := true })).isSome

/-- The same key in two slots on some chain. -/
def oneSlotPerKey (s : S) : Bool :=
  s.chains.all fun c => [devKey 0, devKey 1].all fun k =>
    ((List.finRange 3).filter fun i => (c.slot i).map (·.key) == some k).length ≤ 1

/-- P0, pairing: browser 0's key is in a slot on every chain where the owner exists. -/
def paired (s : S) : Bool :=
  s.chains.any (·.live) && s.chains.all fun c => !c.live || (List.finRange 3).any fun i => (c.slot i).map (·.key) == some (devKey 0)

/-- The member can go on: on every live chain the admin key is one an honest device holds the words of, and no honest
phone or board has signed under a number past a live chain's counter (it would refuse any other operation there). -/
def adminFree (s : S) : Bool :=
  let counters := (s.chains.filter (·.live)).map (·.counter)
  s.chains.any (·.live) &&
  s.chains.all (fun c => !c.live || s.devs.any fun v => v.status == .honest && v.store.words.map adminKey == some c.admin) &&
  s.devs.all fun v => v.status != .honest || ((v.store.adm.map (·.ops)).getD []).all fun (m, _) => counters.all (m ≤ ·)

/-- P0, the move: every chain where the owner exists takes another admin key, and browser 0 holds no words. -/
def moved (s : S) : Bool :=
  s.chains.any (·.live) && s.chains.all (fun c => !c.live || c.admin != adminKey 0) && (s.dev 0).store.words.isNone

end SysModel
