package eth.winterlock.admin

import android.content.Context
import android.graphics.Typeface
import android.text.SpannableString
import android.text.Spanned
import android.text.style.ForegroundColorSpan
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
 * typed. The rules are [WordEntry]'s: a letter key is live only if it goes somewhere, and once the
 * letters typed fit only one word, it shows in full, its letters still to type dimmed, until it is
 * typed out, tapped, or followed by the next word's first letter. ⌫ on an empty word goes back to
 * the one before.
 */
internal class WordPad(
    private val ctx: Context,
    private val labels: List<String>,
    private val onDone: (List<String>) -> Unit,
) {
    private val e = WordEntry(labels.size, ::wordsStarting)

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

    private fun letter(c: Char) = then { e.letter(c) }

    private fun back() = then { e.back() }

    private fun take(word: String) = then { e.take(word) }

    private fun then(step: () -> Unit) {
        step()
        if (e.finished) onDone(e.words.toList()) else refresh()
    }

    private fun refresh() {
        prompt.text = "${labels[e.at]} (${e.at + 1} of ${labels.size})"
        val f = e.found
        entry.text = when {
            f != null -> SpannableString(f).apply {
                setSpan(ForegroundColorSpan(Ink.FAINT), e.typed.length, f.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            }
            e.typed.isEmpty() -> "·"
            else -> e.typed
        }
        suggestions.removeAllViews()
        if (e.typed.isNotEmpty()) {
            for (w in wordsStarting(e.typed, 4u)) {
                suggestions.addView(key(w) { take(w) }.apply { textSize = 15f }, LinearLayout.LayoutParams(0, MATCH_PARENT, 1f))
            }
        }
        for ((c, b) in letters) b.isEnabled = e.live(c)
        done.text = e.words.take(e.at).mapIndexed { i, w -> "${labels[i]}: $w" }.joinToString("\n")
    }
}
