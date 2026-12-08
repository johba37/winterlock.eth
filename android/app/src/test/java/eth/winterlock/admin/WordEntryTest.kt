package eth.winterlock.admin

import eth.winterlock.admin.core.wordsStarting
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The word keys' rules, with the real word list through the bindings. */
class WordEntryTest {
    private fun entry(count: Int) = WordEntry(count, ::wordsStarting)

    private fun WordEntry.type(text: String) = text.forEach { letter(it) }

    @Test
    fun aWordTypedOutDoesNotSpillIntoTheNext() {
        val e = entry(3)
        e.type("aba")
        assertEquals("abandon", e.found)
        assertEquals(0, e.at)
        e.type("ndon")
        assertEquals(listOf("abandon", "", ""), e.words)
        assertEquals(1, e.at)
        assertEquals("", e.typed)
        e.type("ability")
        assertEquals(listOf("abandon", "ability", ""), e.words)
        assertEquals(2, e.at)
    }

    @Test
    fun firstLettersAreEnough() {
        val e = entry(3)
        e.type("abaabizo")
        assertEquals(listOf("abandon", "ability", ""), e.words)
        assertEquals("zo", e.typed)
        assertNull(e.found) // zone or zoo
        e.type("o")
        assertTrue(e.finished)
        assertEquals(listOf("abandon", "ability", "zoo"), e.words)
    }

    @Test
    fun theLastWordTakesOnlyItsOwnLetters() {
        val e = entry(1)
        e.type("aba")
        assertTrue(e.live('n'))
        assertFalse(e.live('z'))
        e.letter('z')
        assertEquals("aba", e.typed)
        assertFalse(e.finished)
        e.take(e.found!!)
        assertTrue(e.finished)
        assertEquals(listOf("abandon"), e.words)
        assertFalse(e.live('a'))
    }

    @Test
    fun backspaceUndoesAFind() {
        val e = entry(2)
        e.type("aba")
        e.back()
        assertEquals("ab", e.typed)
        assertNull(e.found)
        e.back()
        e.back()
        e.back() // on an empty first word: nothing before it
        assertEquals(0, e.at)
        e.type("zoo")
        assertEquals(1, e.at)
        e.back() // back to the first word, which is emptied
        assertEquals(0, e.at)
        assertEquals(listOf("", ""), e.words)
    }

    @Test
    fun letterKeysAreLiveOnlyWhereTheyLead() {
        val e = entry(2)
        assertFalse(e.live('x')) // no word starts with x
        e.type("zo")
        assertTrue(e.live('n'))
        assertFalse(e.live('a'))
        e.type("n")
        assertEquals("zone", e.found)
        assertTrue(e.live('e'))
        assertTrue(e.live('a')) // the next word's first letter
        assertFalse(e.live('x'))
    }
}
