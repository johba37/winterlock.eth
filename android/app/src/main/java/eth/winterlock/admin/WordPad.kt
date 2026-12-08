package eth.winterlock.admin

import android.content.Context
import android.graphics.Typeface
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import eth.winterlock.admin.core.wordsStarting

/**
 * Words typed on the app's own keys, never the system keyboard, which may learn and keep what is
 * typed. One word after another: a letter key is live only if some word of the list goes on with
 * it, and a word is taken when it is picked from the suggestions or when the letters typed fit
 * only one word. ⌫ on an empty word goes back to the one before.
 */
internal class WordPad(
    private val ctx: Context,
    private val labels: List<String>,
    private val onDone: (List<String>) -> Unit,
) {
    private val words = MutableList(labels.size) { "" }
    private var at = 0
    private val typed = StringBuilder()

    private val prompt = TextView(ctx).apply { textSize = 15f; setTextColor(Ink.DIM) }
    private val entry = TextView(ctx).apply {
        textSize = 26f
        typeface = Typeface.MONOSPACE
        setTextColor(Ink.TEXT)
        gravity = Gravity.CENTER
    }
    private val suggestions = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL }
    private val letters = mutableMapOf<Char, Button>()
    private val done = TextView(ctx).apply {
        textSize = 14f
        typeface = Typeface.MONOSPACE
        setTextColor(Ink.DIM)
    }

    val view: View = LinearLayout(ctx).apply {
        orientation = LinearLayout.VERTICAL
        addView(prompt)
        addView(entry, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = ctx.dp(4) })
        addView(suggestions, LinearLayout.LayoutParams(MATCH_PARENT, ctx.dp(48)).apply { topMargin = ctx.dp(6) })
        for (row in listOf("qwertyuiop", "asdfghjkl", "zxcvbnm⌫")) addView(keyRow(row))
        addView(done, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = ctx.dp(10) })
    }

    init {
        refresh()
    }

    private fun keyRow(keys: String) = LinearLayout(ctx).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_HORIZONTAL
        for (c in keys) {
            val b = key(c.toString()) { if (c == '⌫') back() else letter(c) }
            if (c != '⌫') letters[c] = b
            addView(b, LinearLayout.LayoutParams(0, ctx.dp(48), if (c == '⌫') 1.5f else 1f))
        }
    }

    private fun key(text: String, onClick: () -> Unit) = Button(ctx).apply {
        this.text = text
        isAllCaps = false
        textSize = 17f
        minWidth = 0
        minimumWidth = 0
        minHeight = 0
        minimumHeight = 0
        setPadding(0, 0, 0, 0)
        setOnClickListener { onClick() }
    }

    private fun letter(c: Char) {
        typed.append(c)
        val fits = wordsStarting(typed.toString(), 2u)
        if (fits.size == 1) take(fits[0]) else refresh()
    }

    private fun back() {
        if (typed.isNotEmpty()) {
            typed.setLength(typed.length - 1)
        } else if (at > 0) {
            at -= 1
            words[at] = ""
        }
        refresh()
    }

    private fun take(word: String) {
        words[at] = word
        typed.setLength(0)
        at += 1
        if (at == labels.size) {
            onDone(words.toList())
            return
        }
        refresh()
    }

    private fun refresh() {
        prompt.text = "${labels[at]} (${at + 1} of ${labels.size})"
        entry.text = if (typed.isEmpty()) "·" else typed.toString()
        suggestions.removeAllViews()
        if (typed.isNotEmpty()) {
            for (w in wordsStarting(typed.toString(), 4u)) {
                suggestions.addView(key(w) { take(w) }.apply { textSize = 15f }, LinearLayout.LayoutParams(0, MATCH_PARENT, 1f))
            }
        }
        for ((c, b) in letters) b.isEnabled = wordsStarting(typed.toString() + c, 1u).isNotEmpty()
        done.text = words.take(at).mapIndexed { i, w -> "${labels[i]}: $w" }.joinToString("\n")
    }
}
