package eth.winterlock.admin

import eth.winterlock.admin.core.AdminException
import eth.winterlock.admin.core.AdminKey
import eth.winterlock.admin.core.LogKind
import eth.winterlock.admin.core.PlanKind
import eth.winterlock.admin.core.RequestKind
import eth.winterlock.admin.core.Standing
import eth.winterlock.admin.core.Verdict
import eth.winterlock.admin.core.listView
import eth.winterlock.admin.core.readRequest
import eth.winterlock.admin.core.seedOfSeedQr
import eth.winterlock.admin.core.seedOfWords
import eth.winterlock.admin.core.wordMatches
import eth.winterlock.admin.core.wordsOfSeed
import eth.winterlock.admin.core.wordsStarting
import eth.winterlock.admin.core.loggedAnswer
import java.io.File
import java.nio.file.Files
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The generated bindings, through JNA, against this computer's build of android/rust. */
class BindingsTest {
    private fun fixture(name: String) = File(System.getProperty("fixtures"), name).readText().trim()

    @Test
    fun words() {
        val seed = ByteArray(16) { 0x9e.toByte() }
        val words = wordsOfSeed(seed)
        assertEquals(12, words.size)
        assertArrayEquals(seed, seedOfWords(words.joinToString(" ")))
        assertTrue(wordMatches(words, 5u, words[4].take(4).uppercase()))
        assertEquals(listOf("zone", "zoo"), wordsStarting("zo", 5u))
        assertArrayEquals(ByteArray(16), seedOfSeedQr("0000".repeat(11) + "0003"))
        val e = runCatching { seedOfWords("abandon abandon") }.exceptionOrNull()
        assertTrue(e is AdminException.Words && e.message!!.contains("12 words"))
    }

    @Test
    fun theLogKeepsOneOperationPerNumberInItsFile() {
        val admin = AdminKey.fromSeed(ByteArray(16) { 1 })
        val file = File(Files.createTempDirectory("signed-log").toFile(), "signed.log")
        var synced = 0
        val log = SignedLog(file) { synced++ }
        val req = readRequest(fixture("request-set-slot.txt"))
        assertEquals(Standing.New, admin.standing(log.read()))
        assertEquals(Verdict.Sign, admin.verdict(log.read(), req))
        val signed = admin.sign(req, null)
        log.write(admin.logRecords(log.read(), req, signed))
        assertTrue(admin.recorded(log.read(), req, signed))
        // the folder synced after the empty log, the marker, and the log with the record
        assertEquals(3, synced)
        assertTrue(File(file.path + ".started").exists())
        val logged = log.read()
        assertEquals(1, logged.size)
        assertEquals(LogKind.SIGNED, logged[0].kind)
        assertEquals(Standing.Current(null), admin.standing(logged))
        assertEquals(admin.view().owner, listView(logged)?.owner)
        assertEquals(4uL, logged[0].number)
        assertEquals("slot 2 gets device key 0x42424242…42424242 (was empty)", loggedWhat(logged[0]))
        assertArrayEquals(signed.bytes(), loggedAnswer(logged[0]).bytes())
        assertEquals(listOf(4uL), admin.signedList(logged).map { it.number })
        // the same request again: signed again, nothing new written
        assertEquals(Verdict.Sign, admin.verdict(log.read(), req))
        log.write(admin.logRecords(log.read(), req, admin.sign(req, null)))
        assertEquals(1, log.read().size)
        assertEquals(3, synced)
        // another operation under that number: refused, naming the logged one
        val other = logged[0].copy(digest = "0x" + "00".repeat(32))
        // (the generated record's byte arrays compare by reference: its fields, then)
        assertEquals(other.digest, (admin.verdict(listOf(other), req) as Verdict.Refused).rec?.digest)
        // as the new key for the owner these words make: nothing to hand over
        val asNew = readRequest(fixture("request-as-new-key.txt"))
        assertTrue((admin.verdict(log.read(), asNew) as Verdict.Refused).why.contains("already are this owner's admin key"))
        // other words: the list is another admin key's, and they sign nothing here
        val k2 = AdminKey.fromSeed(ByteArray(16) { 2 })
        assertTrue(k2.standing(log.read()) is Standing.Other)
        val no = k2.verdict(log.read(), req) as Verdict.Refused
        assertTrue(no.why.contains("aren't this phone's admin key") && no.rec == null)
        // a write cut short leaves only the new log's own file: it holds an answer, so the next
        // start deletes it unread, and the log reads as before
        File(file.path + ".new").writeText(file.readText().take(90))
        assertEquals(1, log.read().size)
        SignedLog(file)
        assertFalse(File(file.path + ".new").exists())
        assertEquals(1, log.read().size)
        // one byte changed in the log: it doesn't read, and the phone signs nothing
        val b = file.readBytes()
        b[200] = (b[200].toInt() xor 2).toByte()
        file.writeBytes(b)
        val e = runCatching { log.read() }.exceptionOrNull()
        assertTrue(e is AdminException.Log && e.message!!.contains("line 1 doesn't read"))
        signed.close()
    }

    @Test
    fun aMoveToNewWordsFinishedOrAbandoned() {
        val old = AdminKey.fromSeed(ByteArray(16) { 1 })
        val new = AdminKey.fromSeed(ByteArray(16) { 3 })
        val file = File(Files.createTempDirectory("signed-log").toFile(), "signed.log")
        val log = SignedLog(file)
        val move = readRequest(fixture("request-new-words.txt"))
        assertEquals(RequestKind.UPDATE_TO_NEW_WORDS, move.view().kind)
        assertEquals(Verdict.Sign, old.verdict(log.read(), move))
        val signed = old.sign(move, new)
        log.write(old.logRecords(log.read(), move, signed))
        assertTrue(old.recorded(log.read(), move, signed))
        // one line, under the old key; both keys see it as theirs
        val logged = log.read()
        assertEquals(1, logged.size)
        assertEquals(Standing.Current(5uL), old.standing(logged))
        assertEquals(Standing.MoveKey(5uL), new.standing(logged))
        assertEquals(listOf(5uL), new.signedList(logged).map { it.number })
        // the same request: shown again, never new words again
        val again = old.verdict(logged, move) as Verdict.ShowAgain
        assertArrayEquals(signed.bytes(), loggedAnswer(again.rec).bytes())
        // anything else: refused while the move is pending
        val other = old.verdict(logged, readRequest(fixture("request-set-slot.txt"))) as Verdict.Refused
        assertTrue(other.why.contains("Until that move is finished"))

        // abandoned: the old words sign on, the new ones sign nothing here
        val off = SignedLog(File(Files.createTempDirectory("signed-log").toFile(), "signed.log"))
        off.write(logged)
        off.write(old.abandonRecords(off.read()))
        assertEquals(LogKind.ABANDON, off.read()[1].kind)
        assertEquals("the move to new words abandoned", loggedWhat(off.read()[1]))
        assertEquals(Standing.Current(null), old.standing(off.read()))
        assertEquals(Standing.MovedAway, new.standing(off.read()))

        // finished: the new words are the list's admin key, the old ones sign nothing here
        log.write(new.finishRecords(log.read()))
        assertEquals(LogKind.SWITCH, log.read()[1].kind)
        assertEquals(Standing.Current(null), new.standing(log.read()))
        assertEquals(Standing.MovedAway, old.standing(log.read()))
        assertTrue(runCatching { new.finishRecords(log.read()) }.exceptionOrNull() is AdminException.Payload)
        signed.close()
        move.close()
    }

    @Test
    fun aMissingLogIsDamagedOnceTheMarkerIsThere() {
        val dir = Files.createTempDirectory("signed-log").toFile()
        val file = File(dir, "signed.log")
        val marker = File(dir, "signed.log.started")
        val log = SignedLog(file)
        // neither: a fresh app, an empty log; prepared: the empty log, then the marker
        assertEquals(0, log.read().size)
        log.prepare()
        assertTrue(file.exists() && marker.exists())
        assertEquals(0, log.read().size)
        // the log only (a stop between the two steps): it reads, and the marker follows
        marker.delete()
        assertEquals(0, log.read().size)
        log.prepare()
        assertTrue(marker.exists())
        // the marker only: the log went missing, damaged
        file.delete()
        val gone = runCatching { log.read() }.exceptionOrNull()
        assertTrue(gone is AdminException.Log && gone.message!!.contains("its file is missing"))
        // and neither the start nor a write puts an empty log in its place
        log.prepare()
        assertTrue(runCatching { log.write(emptyList()) }.exceptionOrNull() is AdminException.Log && !file.exists())
        // both gone (cleared data): a fresh log
        marker.delete()
        assertEquals(0, log.read().size)
    }

    @Test
    fun aRequestIsReviewedAndSigned() {
        val admin = AdminKey.fromSeed(ByteArray(16) { 1 })
        val me = admin.view()
        assertTrue(admin.keyUr().startsWith("UR:WINTERLOCK-ADMIN-KEY/"))

        val req = readRequest(fixture("request-set-slot.txt"))
        val v = req.view()
        assertEquals(RequestKind.SET_SLOT, v.kind)
        assertEquals(2.toUByte(), v.slot)
        assertEquals(4uL, v.number)
        assertEquals(me.owner, v.owner)
        assertEquals("0x" + "42".repeat(32), v.key)
        assertEquals(5, v.checkCode.split(" ").size)
        // into an empty slot: the request names no key there
        assertTrue(v.wasEmpty)
        assertEquals("0x" + "00".repeat(32), v.wasKey)
        val plan = admin.plan(req)
        assertEquals(PlanKind.ONE_SIGNATURE, plan.kind)
        assertTrue(plan.ownerIsTheseWords)

        val signed = admin.sign(req, null)
        // the leanSphincs-f signature and the rest of the answer, in parts of 200 bytes
        assertTrue(signed.bytes().size > 4660)
        assertEquals((signed.bytes().size + 199) / 200, signed.fragments().toInt())
        val part = signed.nextPart()
        assertTrue(part, part.startsWith("UR:WINTERLOCK-ADMIN-SIGNATURE/1-${signed.fragments()}/"))
        signed.close()
        req.close()
        admin.close()
    }

    @Test
    fun anUpdateAsTheNewKey() {
        // the owner of 16 bytes of 1s asks for its admin key to become this phone's (2s)
        val phone = AdminKey.fromSeed(ByteArray(16) { 2 })
        val req = readRequest(fixture("request-as-new-key.txt"))
        val v = req.view()
        assertEquals(RequestKind.AS_NEW_KEY, v.kind)
        assertEquals(2uL, v.number)
        assertTrue(v.reset)
        val plan = phone.plan(req)
        assertEquals(PlanKind.AS_NEW_KEY, plan.kind)
        assertTrue(!plan.ownerIsTheseWords)
        val signed = phone.sign(req, null)
        assertTrue(signed.bytes().size > 4660)
        signed.close()
        // the owner's own words: they already are its admin key
        val own = AdminKey.fromSeed(ByteArray(16) { 1 })
        assertTrue(own.plan(req).ownerIsTheseWords)
        val e = runCatching { own.sign(req, null) }.exceptionOrNull()
        assertTrue(e is AdminException.Key && e.message!!.contains("already is this owner's admin key"))
        own.close()
        req.close()
        phone.close()
    }

    @Test
    fun otherCodesAreRefused() {
        val e = runCatching { readRequest("UR:WINTERLOCK-ADMIN-KEY/AEAEAE") }.exceptionOrNull()
        assertTrue(e is AdminException.Payload)
    }
}
