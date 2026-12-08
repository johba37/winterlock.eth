package eth.winterlock.admin

/**
 * What the word keys have typed, without the views: one word after another.
 *
 * When the letters typed fit only one word, that word is found and shown in full, and it stays the
 * word being typed: its next letters go on typing it, so a word typed out in full never spills into
 * the next one. Its last letter or a tap takes it; any other letter takes it and starts the next
 * word. On the last word, only the found word's own letters go on: nothing comes after it.
 */
internal class WordEntry(
    val count: Int,
    private val starting: (String, UInt) -> List<String>,
) {
    val words = MutableList(count) { "" }
    var at = 0
        private set
    var typed = ""
        private set

    /** The one word the letters typed fit, while it is not yet taken. */
    var found: String? = null
        private set

    val finished: Boolean get() = at == count

    fun letter(c: Char) {
        if (!live(c)) return
        found?.let { f ->
            if (continues(f, c)) {
                typed += c
                if (typed == f) take(f)
                return
            }
            take(f)
        }
        typed += c
        found = starting(typed, 2u).singleOrNull()
        if (found == typed) take(typed)
    }

    /** ⌫: the last letter typed, or on an empty word, back to the word before. */
    fun back() {
        if (typed.isNotEmpty()) {
            typed = typed.dropLast(1)
            found = if (typed.isEmpty()) null else starting(typed, 2u).singleOrNull()
        } else if (at > 0) {
            at -= 1
            words[at] = ""
        }
    }

    fun take(word: String) {
        if (finished) return
        words[at] = word
        typed = ""
        found = null
        at += 1
    }

    /** Whether letter [c] goes anywhere: on with the found word, or into some word. */
    fun live(c: Char): Boolean {
        if (finished) return false
        val f = found ?: return starting(typed + c, 1u).isNotEmpty()
        return continues(f, c) || (at < count - 1 && starting(c.toString(), 1u).isNotEmpty())
    }

    private fun continues(f: String, c: Char) = typed.length < f.length && f[typed.length] == c
}
