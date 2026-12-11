package eth.winterlock.admin

import eth.winterlock.admin.core.AdminException
import eth.winterlock.admin.core.AdminKey
import eth.winterlock.admin.core.PlanKind
import eth.winterlock.admin.core.RequestKind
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
        assertNull(admin.logClash(log.read(), req))
        val signed = admin.sign(req, null)
        log.write(admin.logRecords(req, signed))
        // the folder synced after the empty log, the marker, and the log with the record
        assertEquals(3, synced)
        assertTrue(File(file.path + ".started").exists())
        val logged = log.read()
        assertEquals(1, logged.size)
        assertTrue(admin.signed(logged[0]))
        assertEquals(4uL, logged[0].number)
        assertEquals("slot 2 gets device key 0x42424242…42424242 (was empty)", loggedWhat(logged[0]))
        assertArrayEquals(signed.bytes(), loggedAnswer(logged[0]).bytes())
        // the same request again: no clash, nothing new written
        assertNull(admin.logClash(log.read(), req))
        log.write(admin.logRecords(req, admin.sign(req, null)))
        assertEquals(1, log.read().size)
        assertEquals(3, synced)
        // another operation under that number: refused, naming the logged one
        val other = logged[0].copy(digest = "0x" + "00".repeat(32))
        // (the generated record's byte arrays compare by reference: its fields, then)
        assertEquals(other.digest, admin.logClash(listOf(other), req)?.digest)
        // another key's log doesn't refuse it
        val k2 = AdminKey.fromSeed(ByteArray(16) { 2 })
        assertNull(k2.logClash(listOf(other), req))
        // a write cut short leaves only the new log's own file: the log reads as before, and the
        // next write keeps it
        val text = file.readText()
        File(file.path + ".new").writeText(text.take(90))
        assertEquals(1, log.read().size)
        log.write(k2.logRecords(req, k2.sign(req, null)))
        assertEquals(listOf(true, false), log.read().map { admin.signed(it) })
        assertEquals(4, synced)
        // one byte changed in the log: it doesn't read, and the phone signs nothing
        val b = file.readBytes()
        b[200] = (b[200].toInt() xor 2).toByte()
        file.writeBytes(b)
        val e = runCatching { log.read() }.exceptionOrNull()
        assertTrue(e is AdminException.Log && e.message!!.contains("line 1 doesn't read"))
        signed.close()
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
