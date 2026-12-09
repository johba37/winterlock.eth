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
import java.io.File
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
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
