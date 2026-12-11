package eth.winterlock.admin

import android.Manifest
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.Process
import android.os.SystemClock
import android.system.Os
import android.system.OsConstants
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import eth.winterlock.admin.core.AdminException
import eth.winterlock.admin.core.AdminKey
import eth.winterlock.admin.core.LogKind
import eth.winterlock.admin.core.Logged
import eth.winterlock.admin.core.Plan
import eth.winterlock.admin.core.PlanKind
import eth.winterlock.admin.core.Request
import eth.winterlock.admin.core.RequestKind
import eth.winterlock.admin.core.RequestView
import eth.winterlock.admin.core.Signed
import eth.winterlock.admin.core.Standing
import eth.winterlock.admin.core.Verdict
import eth.winterlock.admin.core.listView
import eth.winterlock.admin.core.loggedAnswer
import eth.winterlock.admin.core.loggedRequest
import eth.winterlock.admin.core.readRequest
import eth.winterlock.admin.core.seedOfCompactSeedQr
import eth.winterlock.admin.core.seedOfSeedQr
import eth.winterlock.admin.core.seedOfWords
import eth.winterlock.admin.core.wordMatches
import eth.winterlock.admin.core.wordsOfSeed
import java.io.File
import java.security.SecureRandom
import java.util.concurrent.Executors

/**
 * The offline admin device. It never keeps the words: a session starts with 12 words (new, typed or
 * scanned from a SeedQR), makes the admin key, signs requests scanned from the computer, and ends
 * when the member is done or leaves the app. Ending it ends the process, and with it everything
 * it held. What it keeps is the log of what it signed ([SignedLog]): one run of the admin device's
 * rules, as the board keeps it, for one admin key (the first words that sign here) and the new words
 * it moves to. Other words sign nothing here until the app's data is cleared. The messages and the
 * rules are the core's (core/src/admin.rs, device/src/admin.rs), reached through android/rust.
 */
/** Shown with a move to new words' answer shown again. */
private const val NEW_WORDS_AGAIN =
    "The 12 words this phone showed when it signed that move are your admin key's words once the answer is handed in. Show it only if you have them written down."

class MainActivity : ComponentActivity() {
    private val work = Executors.newSingleThreadExecutor()
    private val random = SecureRandom()
    private val log by lazy { SignedLog(File(filesDir, "signed.log")) { dir -> syncDir(dir) } }

    /** The session's admin key, made from the words typed, scanned or made. */
    private var admin: AdminKey? = null
    private var adminMs = 0L
    /** Words were shown, typed or scanned in this run: leaving the app ends it. */
    private var secret = false

    private var scanner: Scanner? = null
    private var animation: Animation? = null
    private var onBack: () -> Unit = { finish() }
    private var afterCamera: ((Boolean) -> Unit)? = null
    private var cameraAsked = false

    private val askCamera = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        afterCamera?.invoke(granted)
        afterCamera = null
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        // No screenshots and no picture in the recent apps; the screen stays on while it is open
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE or WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = onBack()
        })
        // the empty list and its marker, before any signature (each write does it too, if this fails)
        work.execute { runCatching { log.prepare() } }
        home()
    }

    override fun onStop() {
        super.onStop()
        // Leaving the app forgets the words
        if (secret || admin != null) forget()
    }

    /** Ends the session: the process ends, and the memory it held goes with it. */
    private fun forget() {
        stopMedia()
        admin?.close()
        admin = null
        finishAndRemoveTask()
        Process.killProcess(Process.myPid())
    }

    // --- screens -------------------------------------------------------------------------------

    private fun show(page: Page, back: () -> Unit) {
        stopMedia()
        onBack = back
        setContentView(page.view)
    }

    private fun stopMedia() {
        scanner?.stop()
        scanner = null
        animation?.stop()
        animation = null
        brightness(false)
    }

    private fun brightness(full: Boolean) {
        window.attributes = window.attributes.apply {
            screenBrightness = if (full) 1f else WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
        }
    }

    private fun home() {
        val p = Page(this)
        p.title("Winterlock admin")
        p.text("This phone signs a Winterlock owner's admin operations: which device keys may sign for it, and which key is its admin key.")
        p.text("It never keeps your 12 words: you type or scan them each time, and it forgets them when you are done or leave the app. It keeps a list of what it signed, for one admin key and the new words it moves to, so that it signs one operation per number: requests and answers, nothing secret.")
        p.button("Make new words") {
            val served = runCatching { listView(log.read()) }.getOrElse { return@button trouble(it) }
            if (served != null) return@button servesAnother(served.key, served.owner, words = false)
            newWords("Your new words", back = { home() }) { seed ->
                makeKey(seed) { key, ms -> start(key, ms); keyCode(setup = true) }
            }
        }
        p.button("Type my words") { typeWords() }
        p.button("Scan my SeedQR", primary = false) { withCamera { scanSeed() } }
        p.note("No network: this app has no permission to use one. The one file it writes is that list, in its own storage.")
        p.warn("Provisional: the owner contract isn't deployed or final, and its address can still change. Use these signatures on test networks only.")
        p.note("Version ${packageManager.getPackageInfo(packageName, 0).versionName}, admin messages v1.")
        show(p) { finish() }
        // Asked here, before any words: the question can take the app to the background
        if (!hasCamera() && !cameraAsked) withCamera {}
    }

    private fun start(key: AdminKey, ms: Long) {
        admin = key
        adminMs = ms
    }

    /** The session's main screen, as the phone's list makes the session's words: its admin key (a
     * move to new words pending or not), the new words of a pending move, or words that sign
     * nothing here. */
    private fun session() {
        val k = admin ?: return home()
        val logged = runCatching { log.read() }.getOrElse { return trouble(it) }
        val standing = runCatching { k.standing(logged) }.getOrElse { return trouble(it) }
        when (standing) {
            is Standing.MoveKey -> return finishMove(standing.number)
            is Standing.MovedAway -> return signsNothing(
                "These words sign nothing here",
                "These words moved to new words on this phone, or were new words it made and didn't move to. Only this phone's admin key signs here.",
            )
            is Standing.Other -> return servesAnother(standing.key, standing.owner, words = true)
            is Standing.New, is Standing.Current -> {}
        }
        val v = k.view()
        val served = runCatching { listView(logged) }.getOrNull()?.owner ?: v.owner
        val p = Page(this)
        p.title("Ready to sign")
        if (served.equals(v.owner, ignoreCase = true)) {
            p.heading("OWNER OF THESE WORDS")
            p.mono(addressText(v.owner), 17f)
        } else {
            p.heading("OWNER THESE WORDS SIGN FOR")
            p.mono(addressText(served), 17f)
            p.note("These words don't make this owner: they became its admin key by an update they signed as the new key, or by a move to them on this phone.")
        }
        val moving = (standing as? Standing.Current)?.moving
        if (moving != null) {
            p.warn("These words signed the move of the admin key to new words under number $moving. Until that move is finished (type the new words on this phone) or abandoned, they sign nothing else.")
            p.button("Show the move's answer again") {
                runCatching { k.signedList(log.read()).first { it.number == moving } }.fold({ again(it) }, { trouble(it) })
            }
            p.button("Abandon the move", primary = false) { abandonMove(moving) }
        }
        p.button("Scan a request", primary = moving == null) { withCamera { scanRequest() } }
        p.button("Show the admin key's QR code", primary = false) { keyCode(setup = false) }
        p.button("What this phone signed", primary = false) { signedList() }
        p.button("Forget the words and close", primary = false) { forget() }
        p.note("You can sign several requests. Leaving the app forgets the words too.")
        p.note("The admin key took ${seconds(adminMs)} to make.")
        show(p) { forget() }
    }

    /** The setup output: ur:winterlock-admin-key, for the computer that sets the owner up. */
    private fun keyCode(setup: Boolean) {
        val k = admin ?: return home()
        val v = k.view()
        val p = Page(this)
        p.title("The admin key")
        p.text("For the computer that sets the owner up: the admin key's public half and the owner's address. Nothing secret.")
        p.add(QrView(this), bottom = 12).show(qrBitmap(k.keyUr(), ErrorCorrectionLevel.M))
        p.heading("OWNER")
        p.mono(addressText(v.owner), 17f)
        if (setup) p.warn("Write the owner's first and last 8 characters next to your words: every request shows them.")
        p.button(if (setup) "Continue" else "Back") { session() }
        show(p) { session() }
        brightness(true)
    }

    // --- words ---------------------------------------------------------------------------------

    private fun newWords(title: String, back: () -> Unit, then: (ByteArray) -> Unit) {
        secret = true
        val seed = ByteArray(16).also { random.nextBytes(it) }
        val words = wordsOfSeed(seed)
        seed.fill(0)
        showWords(title, words, back, then)
    }

    private fun showWords(title: String, words: List<String>, back: () -> Unit, then: (ByteArray) -> Unit) {
        val p = Page(this)
        p.title(title)
        p.text("Write these 12 words on paper, in this order. Whoever has them controls which devices sign for the owner. This phone won't keep them.")
        p.mono((0 until 6).joinToString("\n") { i -> "%2d %-9s %2d %s".format(i + 1, words[i], i + 7, words[i + 6]) }, 18f)
        p.button("I wrote them down") { checkWords(title, words, back, then) }
        show(p, back)
    }

    /** The backup check: three words, at random, from the paper. */
    private fun checkWords(title: String, words: List<String>, back: () -> Unit, then: (ByteArray) -> Unit) {
        val positions = (1..12).shuffled(random).take(3).sorted()
        val p = Page(this)
        p.title("Check your paper")
        p.text("Type these three words from what you wrote down.")
        val pad = WordPad(this, positions.map { "Word $it" }) { answers ->
            val wrong = positions.zip(answers).filter { (at, a) -> !wordMatches(words, at.toUInt(), a) }.map { it.first }
            if (wrong.isEmpty()) {
                then(seedOfWords(words.joinToString(" ")))
            } else {
                val q = Page(this)
                q.title("That isn't what the words say")
                q.error("Word ${wrong.joinToString(" and ")} doesn't match. Compare your paper with the words, and correct it.")
                q.button("Show the words again") { showWords(title, words, back, then) }
                q.button("Check again", primary = false) { checkWords(title, words, back, then) }
                show(q) { showWords(title, words, back, then) }
            }
        }
        p.add(pad.view)
        show(p) { showWords(title, words, back, then) }
    }

    private fun typeWords() {
        secret = true
        val p = Page(this)
        p.title("Your 12 words")
        p.text("Type each word's first letters on these keys; four letters are always enough.")
        val pad = WordPad(this, (1..12).map { "Word $it" }) { words ->
            try {
                val seed = seedOfWords(words.joinToString(" "))
                makeKey(seed) { key, ms -> start(key, ms); session() }
            } catch (e: AdminException) {
                val q = Page(this)
                q.title("These words don't make a phrase")
                q.error(e.message ?: "")
                q.note("A word may be wrong, or two may have changed places: the last word carries a check of the others.")
                q.button("Type them again") { typeWords() }
                show(q) { home() }
            }
        }
        p.add(pad.view)
        show(p) { home() }
    }

    private fun scanSeed() {
        secret = true
        val p = Page(this)
        p.title("Scan your SeedQR")
        p.text("A SeedQR of 12 words: the standard kind (digits) or the compact one (21 by 21 squares).")
        val status = p.label("", 15f, Ink.BAD)
        val s = Scanner(this) { code ->
            val seed = try {
                val bytes = code.bytes
                when {
                    bytes != null -> seedOfCompactSeedQr(bytes)
                    code.text.isNotBlank() && code.text.trim().all { it.isDigit() } -> seedOfSeedQr(code.text)
                    else -> null
                }
            } catch (e: AdminException) {
                status.text = e.message
                return@Scanner
            }
            if (seed == null) {
                status.text = "That QR code isn't a SeedQR."
                return@Scanner
            }
            makeKey(seed) { key, ms -> start(key, ms); session() }
        }
        p.add(s.view, height = dp(300), bottom = 8)
        p.add(status, bottom = 8)
        p.button("Cancel", primary = false) { home() }
        show(p) { home() }
        scanner = s
        s.start()
    }

    /** Makes the admin key of `seed` off the main thread, and clears `seed`. */
    private fun makeKey(seed: ByteArray, then: (AdminKey, Long) -> Unit) {
        val p = Page(this)
        p.title("Making the key")
        p.text("A few seconds; longer on an older phone.")
        show(p) {}
        work.execute {
            val t0 = SystemClock.elapsedRealtime()
            val made = runCatching { AdminKey.fromSeed(seed) }
            seed.fill(0)
            val ms = SystemClock.elapsedRealtime() - t0
            runOnUiThread { made.fold({ then(it, ms) }, { failed(it) }) }
        }
    }

    // --- requests ------------------------------------------------------------------------------

    private fun scanRequest() {
        val p = Page(this)
        p.title("Scan the request")
        p.text("Point the camera at the request the computer shows.")
        val status = p.label("", 15f, Ink.BAD)
        val s = Scanner(this) { code ->
            val text = code.text.trim()
            if (!text.uppercase().startsWith("UR:WINTERLOCK-ADMIN-REQUEST/")) {
                status.text = "That QR code isn't a request from the computer."
                return@Scanner
            }
            try {
                review(readRequest(text))
            } catch (e: AdminException) {
                status.text = e.message
            }
        }
        p.add(s.view, height = dp(300), bottom = 8)
        p.add(status, bottom = 8)
        p.button("Cancel", primary = false) { session() }
        show(p) { session() }
        scanner = s
        s.start()
    }

    /** The request in plain words, then Sign or Cancel; what the rules refuse is refused, under a
     * number signed for another operation with that answer to show again, and a move to new words
     * this phone signed is shown again. */
    private fun review(req: Request) {
        val k = admin ?: return home()
        val verdict = runCatching { k.verdict(log.read(), req) }.getOrElse { return trouble(it) }
        when (verdict) {
            is Verdict.ShowAgain -> return signedBefore(verdict.rec)
            is Verdict.Refused -> return verdict.rec?.let { refused(it) } ?: notSigned(verdict.why)
            is Verdict.Sign -> {}
        }
        val v = req.view()
        val plan = k.plan(req)
        val fVerifier = k.view().verifier
        val p = Page(this)
        val stays = if (v.reset) "All three slots become empty too: no device can sign until you add one again." else "The devices stay."
        when (v.kind) {
            RequestKind.SET_SLOT -> {
                if (v.wasEmpty) {
                    p.title("Add a device: slot ${v.slot}")
                    p.text("Slot ${v.slot} is empty and gets this device key, so that the device can sign for the owner.")
                } else {
                    p.title("Replace a device: slot ${v.slot}")
                    p.text("Slot ${v.slot} holds key ${shortKey(v.wasKey)}. This device key REPLACES it: the device with key ${shortKey(v.wasKey)} can no longer sign for the owner.")
                }
                p.text(otherwise(v))
                keyLines(p, "DEVICE KEY", v.verifier, v.key, fVerifier)
                p.heading("CHECK CODE")
                p.mono(v.checkCode, 20f)
                p.warn("The device you are adding shows five words too. Sign only if they are these.")
            }
            RequestKind.EMPTY_SLOT -> {
                p.title("Remove a device: slot ${v.slot}")
                if (v.wasEmpty) {
                    // nothing changes either way: the browser that asks wants the number used up
                    p.text("This operation changes nothing: it expects slot ${v.slot} empty and leaves it empty. It only uses up number ${v.number}.")
                } else {
                    p.text("Slot ${v.slot} holds key ${shortKey(v.wasKey)} and becomes empty: the device with key ${shortKey(v.wasKey)} can no longer sign for the owner.")
                    p.text(otherwise(v))
                }
            }
            RequestKind.UPDATE -> if (plan.kind == PlanKind.ONE_SIGNATURE) {
                if (v.reset) {
                    p.title("Remove every device")
                    p.text("The admin key stays these words' key. All three slots become empty: no device can sign until you add one again.")
                } else {
                    p.title("Change nothing")
                    p.text("The admin key stays these words' key and the devices stay. Signing only uses up number ${v.number}.")
                }
            } else {
                p.title("Hand the admin key over")
                p.text("The admin key becomes another key, which this phone doesn't hold.")
                keyLines(p, "NEW ADMIN KEY", v.verifier, v.key, fVerifier)
                p.text(stays)
                p.warn("This phone gives only its half. The new key signs the same move where it lives, and the extension brings both signatures together.")
                p.warn("Sign only if the device with key ${shortKey(v.key)} still holds it, or its 12 words are written down: after the move only they sign for the admin key.")
            }
            RequestKind.UPDATE_TO_NEW_WORDS -> {
                p.title("New words for the admin key")
                p.text("This phone makes new 12 words. Their key becomes the admin key, and the words you gave stop counting.")
                p.text(stays)
                p.note("You write the new words down and check them before anything is signed.")
            }
            RequestKind.AS_NEW_KEY -> {
                p.title("Become the admin key")
                p.text("This phone's words become this owner's admin key. The key that holds it now, in a browser or on another device, signs the same request, and the computer brings both signatures together.")
                keyLines(p, "NEW ADMIN KEY", fVerifier, k.view().key, fVerifier)
                p.text(
                    if (v.reset) "Every slot is emptied: every device key, the browser's too, stops signing, on every chain."
                    else "The slots stay as they are: their device keys still sign."
                )
            }
        }
        p.heading("OWNER")
        // (as the new key for the owner these words make: the rules refused it above)
        if (v.kind == RequestKind.AS_NEW_KEY) {
            p.mono(addressText(v.owner), 17f)
            p.warn("The owner whose admin key these words become. Compare its first and last 8 characters with the computer, and write them next to these words: later requests name this owner, not the one these words made at first.")
        } else if (plan.ownerIsTheseWords) {
            p.text("The owner of these words")
            p.mono(addressText(v.owner), 15f)
        } else {
            p.mono(addressText(v.owner), 17f)
            p.warn("Not the owner these words made at first. It is still yours if you changed its admin key to these words: compare the first and last 8 characters with your note.")
        }
        p.heading("NUMBER")
        p.text("${v.number}. The owner takes each number once, in order, from 1.")
        p.button(if (plan.kind == PlanKind.NEW_WORDS) "Make the new words" else "Sign") { sign(req, plan) }
        p.button("Cancel", primary = false) { session() }
        show(p) { session() }
    }

    private fun keyLines(p: Page, heading: String, verifier: String, key: String, fVerifier: String) {
        p.heading(heading)
        p.mono(shortKey(key))
        if (verifier.equals(fVerifier, ignoreCase = true)) {
            p.note("A leanSphincs-f key.")
        } else {
            p.warn("Checked by $verifier, a contract this app doesn't know.")
        }
    }

    private fun sign(req: Request, plan: Plan) {
        if (plan.kind == PlanKind.NEW_WORDS) {
            newWords("The new admin words", back = { review(req) }) { seed ->
                makeKey(seed) { newKey, _ -> signNow(req, newKey, plan) }
            }
        } else {
            signNow(req, null, plan)
        }
    }

    private fun signNow(req: Request, newKey: AdminKey?, plan: Plan) {
        val k = admin ?: return home()
        val p = Page(this)
        p.title("Signing")
        p.text("A few seconds; longer on an older phone.")
        show(p) {}
        work.execute {
            val t0 = SystemClock.elapsedRealtime()
            val signed = runCatching {
                val logged = log.read()
                when (val v = k.verdict(logged, req)) {
                    is Verdict.Sign -> {}
                    is Verdict.ShowAgain -> throw IllegalStateException("This phone signed this request before: show that answer again from its list.")
                    is Verdict.Refused -> throw IllegalStateException(v.why)
                }
                val s = k.sign(req, newKey)
                // in the log, on the storage, and read back as the rules sign it, before it is shown
                runCatching {
                    log.write(k.logRecords(logged, req, s))
                    check(k.recorded(log.read(), req, s)) { "the list read back doesn't hold it" }
                }.getOrElse {
                    s.close()
                    if (it is AdminException.Log) throw it
                    throw IllegalStateException("This phone couldn't write the answer to its list of what it signed, so it doesn't show it: ${it.message}")
                }
                s
            }
            val ms = SystemClock.elapsedRealtime() - t0
            newKey?.close()
            val asNewKey = plan.kind == PlanKind.AS_NEW_KEY
            runOnUiThread { signed.fold({ answer(it, ms, newWords = newKey != null, asNewKey = asNewKey) }, { trouble(it) }) }
        }
    }

    // --- the move to new words -----------------------------------------------------------------

    /** The session's words are the new words of the move under `number`: opening them here
     * finishes it once the member says so, and they are this phone's admin key from then on. */
    private fun finishMove(number: ULong) {
        val p = Page(this)
        p.title("Finish the move")
        p.text("These are the new words this phone made for the move of the admin key under number $number.")
        p.text("Finish the move once the computer says the move was handed in and the owner's admin key is now these words' key. From then on this phone signs with these words, and the old words sign nothing here.")
        p.warn("If the computer says number $number went to another operation, don't finish the move. Type the old words instead, and abandon it.")
        p.button("Finish the move") { endMove(finish = true) }
        p.button("Not now: forget the words and close", primary = false) { forget() }
        show(p) { forget() }
    }

    /** The member gives up the move under `number`, its number gone to another operation. */
    private fun abandonMove(number: ULong) {
        val p = Page(this)
        p.title("Abandon the move")
        p.text("Abandon the move under number $number only if the computer says that number went to another operation, so that the move can't be handed in.")
        p.text("These words go on signing here. The new words this phone made for the move sign nothing on this phone.")
        p.warn("Keep the paper with the new words. The signed move still exists: on a chain where it is handed in under number $number, the new words' key becomes the admin key.")
        p.button("Abandon the move") { endMove(finish = false) }
        p.button("Back", primary = false) { session() }
        show(p) { session() }
    }

    /** The move's end in the list, on the storage and read back: its new words typed, or the move
     * abandoned. */
    private fun endMove(finish: Boolean) {
        val k = admin ?: return home()
        val p = Page(this)
        p.title(if (finish) "Finishing the move" else "Abandoning the move")
        show(p) {}
        work.execute {
            val done = runCatching {
                val logged = log.read()
                log.write(if (finish) k.finishRecords(logged) else k.abandonRecords(logged))
                check(k.standing(log.read()) == Standing.Current(null)) { "the list read back doesn't show the move's end" }
            }
            runOnUiThread { done.fold({ session() }, { trouble(it) }) }
        }
    }

    /** A slot's operation names what it expects in the slot when it applies. */
    private fun otherwise(v: RequestView): String =
        "If slot ${v.slot} holds anything else when this applies, nothing changes, and operation ${v.number} is used up."

    /** Under its number this key signed another operation for that owner: it signs no other there,
     * and shows that answer again. */
    private fun refused(rec: Logged) {
        val p = Page(this)
        p.title("Number ${rec.number} is signed already")
        p.text("For this owner, this phone signed another operation under number ${rec.number}:")
        p.mono(loggedWhat(rec), 15f)
        p.text("It signs no other under that number. Show that answer to the computer: it hands it in, and what you asked for now gets the next number.")
        if (rec.kind == LogKind.SIGNED && loggedRequest(rec).use { it.view() }.kind == RequestKind.UPDATE_TO_NEW_WORDS) {
            p.warn(NEW_WORDS_AGAIN)
        }
        handOver(rec)?.let { p.warn(it) }
        p.heading("OWNER")
        p.mono(addressText(rec.owner), 15f)
        p.button("Show that answer") { again(rec) }
        p.button("Cancel", primary = false) { session() }
        show(p) { session() }
    }

    /** What this phone signed with the session's words, newest first; each answer can be shown again. */
    private fun signedList() {
        val k = admin ?: return home()
        val mine = runCatching { k.signedList(log.read()) }.getOrElse { return trouble(it) }
        val p = Page(this)
        p.title("What this phone signed")
        p.text(if (mine.isEmpty()) "Nothing yet, with these words." else "With these words, newest first. Pick one to show its answer to the computer again.")
        for (r in mine) {
            p.button("${r.owner.take(10)}…${r.owner.takeLast(8)}, number ${r.number}: ${loggedWhat(r)}", primary = false) { again(r) }
        }
        p.note("The list stays on this phone: requests and answers, nothing secret. Clearing the app's data or installing it again empties it, and then this phone signs as a new one would.")
        p.button("Back") { session() }
        show(p) { session() }
    }

    /** The list of what this phone signed doesn't read as it was written: the phone can't know
     * which numbers it signed for, for any key, so it signs nothing until the list is emptied. */
    private fun damaged(e: Throwable) {
        val p = Page(this)
        p.title("This phone's list is damaged")
        p.error(e.message ?: e.toString())
        p.text("The list of what this phone signed doesn't read as it was written, so the phone can't tell which numbers it signed for. It signs nothing, for any words, until the list is emptied.")
        p.text("To empty it, clear this app's data in the phone's settings (Apps, Winterlock admin, Storage). That sets this phone up again: like a new phone, it no longer knows what it signed, so under a number it signed for before it could sign another operation. Do it only once the computer has handed in every answer this phone gave.")
        p.button("Back") { session() }
        show(p) { session() }
    }

    /** A move to new words this phone signed and forgot the words of: the same request again
     * shows that answer again. */
    private fun signedBefore(rec: Logged) {
        val p = Page(this)
        p.title("Number ${rec.number} is signed already")
        p.text("This phone signed this move to new words under number ${rec.number}, and forgot the new words once they were written down. It shows that answer again; it makes no other new words while the move is pending.")
        p.warn(NEW_WORDS_AGAIN)
        p.heading("OWNER")
        p.mono(addressText(rec.owner), 15f)
        p.button("Show that answer") { again(rec) }
        p.button("Cancel", primary = false) { session() }
        show(p) { session() }
    }

    /** What the rules refuse, and why. */
    private fun notSigned(why: String) {
        val p = Page(this)
        p.title("Not signed")
        p.text(why)
        p.button("Back") { session() }
        show(p) { session() }
    }

    /** Words that sign nothing on this phone. */
    private fun signsNothing(title: String, why: String) {
        val p = Page(this)
        p.title(title)
        p.text(why)
        p.button("Forget the words and close") { forget() }
        show(p) { forget() }
    }

    /** This phone's list is another admin key's: other words, new ones too, sign here only once it
     * is emptied. */
    private fun servesAnother(key: String, owner: String, words: Boolean) {
        val p = Page(this)
        p.title("This phone holds another admin key's list")
        p.text("This phone keeps what admin key ${shortKey(key)} signed, for the owner below. It serves that one admin key, and the new words it moves to.")
        p.heading("OWNER")
        p.mono(addressText(owner), 15f)
        p.text("To move that admin key to new words, type its words here and scan the computer's request: this phone makes the new words.")
        p.text("Other words sign here only once the list is emptied: clear this app's data in the phone's settings (Apps, Winterlock admin, Storage). An emptied phone no longer knows what it signed, so under a number it signed for before it could sign another operation. Do it only once the computer has handed in every answer this phone gave.")
        if (words) {
            p.button("Forget the words and close") { forget() }
            show(p) { forget() }
        } else {
            p.button("Back") { home() }
            show(p) { home() }
        }
    }

    /** The list doesn't read, or the rules don't take it: damaged; anything else failed. */
    private fun trouble(e: Throwable) = if (e is AdminException.Log) damaged(e) else failed(e)

    /** A logged answer, shown again as it was shown. */
    private fun again(rec: Logged) {
        val s = runCatching { loggedAnswer(rec) }.getOrElse { return failed(it) }
        val newWords = runCatching { loggedRequest(rec).use { it.view().kind } }.getOrNull() == RequestKind.UPDATE_TO_NEW_WORDS
        answer(s, 0, newWords = false, asNewKey = false, again = true, warning = if (newWords) NEW_WORDS_AGAIN else handOver(rec))
    }

    /** This phone's half of a move of the admin key to a key another device holds: shown again, it can
     * finish that move, so only while that device or its words are there. Null for anything else. */
    private fun handOver(rec: Logged): String? {
        val k = admin ?: return null
        return runCatching {
            loggedRequest(rec).use { req ->
                val v = req.view()
                if (v.kind == RequestKind.UPDATE && k.plan(req).kind == PlanKind.NEW_KEY_ELSEWHERE)
                    "This is this phone's half of a move of the admin key to key ${shortKey(v.key)}, which another device holds. Show it only if that device still holds key ${shortKey(v.key)}, or you have its 12 words written down: once the move is handed in, only they sign for the admin key."
                else null
            }
        }.getOrNull()
    }

    /** The answer as an animated QR code: ur:winterlock-admin-signature, fountain-coded. */
    private fun answer(signed: Signed, ms: Long, newWords: Boolean, asNewKey: Boolean, again: Boolean = false, warning: String? = null) {
        val p = Page(this)
        p.title("Show this to the computer")
        p.text("Hold the phone in front of the computer's camera until the computer says it has everything. The code changes several times a second.")
        val qr = p.add(QrView(this), bottom = 8)
        val shown = p.label("", 14f, Ink.DIM)
        p.add(shown, bottom = 8)
        p.note("The answer is ${signed.fragments()} parts; the computer needs about that many codes, more if it misses some. " + if (again) "Shown again from this phone's list of what it signed." else "Signed in ${seconds(ms)}.")
        if (newWords) {
            p.warn("The new words become the owner's admin key on each chain where the computer hands this update in. On a chain that hasn't applied it, the old words still count. Keep the paper with the old words as safe as the new one.")
            p.note("Then type the new words here to finish the move. Until it is finished or abandoned, the old words sign nothing else on this phone.")
        }
        if (asNewKey) {
            p.warn("These words become the owner's admin key once the computer has sent this update with the current key's signature. Until then the current key stays the admin key.")
        }
        warning?.let { p.warn(it) }
        val done = { if (newWords) forget() else session() }
        p.button(if (newWords) "Done: forget the words and close" else "Done") { done() }
        show(p) { done() }
        brightness(true)
        animation = Animation(qr, 250, { signed.nextPart() }) { n -> shown.text = "Code $n" }.also { it.start() }
    }

    /** Waits until the storage has `dir`'s entries: a file made in it is found after a power cut. */
    private fun syncDir(dir: File) {
        val fd = Os.open(dir.path, OsConstants.O_RDONLY, 0)
        try {
            Os.fsync(fd)
        } finally {
            Os.close(fd)
        }
    }

    private fun failed(e: Throwable) {
        val p = Page(this)
        p.title("That didn't work")
        p.error(e.message ?: e.toString())
        val back = { if (admin != null) session() else home() }
        p.button("Back") { back() }
        show(p) { back() }
    }

    // --- camera --------------------------------------------------------------------------------

    private fun hasCamera() =
        ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED

    private fun withCamera(then: () -> Unit) {
        if (hasCamera()) return then()
        cameraAsked = true
        afterCamera = { granted ->
            if (granted) {
                then()
            } else {
                val p = Page(this)
                p.title("No camera")
                p.text("Requests come to this phone as QR codes, so it needs the camera. Allow it in the phone's settings, under apps.")
                val back = { if (admin != null) session() else home() }
                p.button("Back") { back() }
                show(p) { back() }
            }
        }
        askCamera.launch(Manifest.permission.CAMERA)
    }
}
