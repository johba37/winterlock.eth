package eth.winterlock.admin

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Typeface
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.text.style.StyleSpan
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

internal object Ink {
    const val TEXT = 0xFF1B1F24.toInt()
    const val DIM = 0xFF5F6B7A.toInt()
    /** Letters still to type: a hint, lighter than [DIM] */
    const val FAINT = 0xFF9AA4AF.toInt()
    const val PAPER = 0xFFF7F6F2.toInt()
    const val ACCENT = 0xFF1D4E89.toInt()
    const val WARN = 0xFF8A4300.toInt()
    const val BAD = 0xFFB3261E.toInt()
    const val WHITE = 0xFFFFFFFF.toInt()
}

internal fun Context.dp(v: Int): Int = (v * resources.displayMetrics.density + 0.5f).toInt()

/** A screen: a scrolling column of text, codes and buttons. */
internal class Page(private val ctx: Context) {
    val column = LinearLayout(ctx).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(ctx.dp(20), ctx.dp(20), ctx.dp(20), ctx.dp(24))
    }
    val view: View = ScrollView(ctx).apply {
        setBackgroundColor(Ink.PAPER)
        isFillViewport = true
        addView(column)
    }

    fun title(text: CharSequence) = add(label(text, 22f, Ink.TEXT, bold = true), bottom = 12)
    fun heading(text: CharSequence) = add(label(text, 14f, Ink.DIM, bold = true), top = 6, bottom = 2)
    fun text(text: CharSequence, color: Int = Ink.TEXT, size: Float = 16f) = add(label(text, size, color), bottom = 10)
    fun note(text: CharSequence) = text(text, Ink.DIM, 14f)
    fun warn(text: CharSequence) = text(text, Ink.WARN, 15f)
    fun error(text: CharSequence) = text(text, Ink.BAD, 15f)
    fun mono(text: CharSequence, size: Float = 16f) =
        add(label(text, size, Ink.TEXT).apply { typeface = Typeface.MONOSPACE }, bottom = 10)

    fun button(text: String, primary: Boolean = true, onClick: () -> Unit): Button {
        val b = Button(ctx).apply {
            this.text = text
            isAllCaps = false
            textSize = 16f
            if (primary) {
                backgroundTintList = ColorStateList.valueOf(Ink.ACCENT)
                setTextColor(Ink.WHITE)
            }
            setOnClickListener { onClick() }
        }
        add(b, top = 4, bottom = 4)
        return b
    }

    fun <V : View> add(v: V, top: Int = 0, bottom: Int = 0, height: Int = WRAP_CONTENT): V {
        val lp = LinearLayout.LayoutParams(MATCH_PARENT, height)
        lp.topMargin = ctx.dp(top)
        lp.bottomMargin = ctx.dp(bottom)
        column.addView(v, lp)
        return v
    }

    fun label(text: CharSequence, size: Float, color: Int, bold: Boolean = false) = TextView(ctx).apply {
        this.text = text
        textSize = size
        setTextColor(color)
        if (bold) setTypeface(typeface, Typeface.BOLD)
        setLineSpacing(0f, 1.15f)
    }
}

private fun SpannableStringBuilder.span(text: String, vararg spans: Any) {
    val start = length
    append(text)
    for (s in spans) setSpan(s, start, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
}

/** An address with its first 8 and last 8 characters set apart in bold, the middle dimmed. */
internal fun addressText(address: String): CharSequence {
    val hex = address.removePrefix("0x")
    if (hex.length != 40) return address
    return SpannableStringBuilder().apply {
        span("0x", ForegroundColorSpan(Ink.DIM))
        span(hex.substring(0, 8), StyleSpan(Typeface.BOLD))
        append(" ")
        span(hex.substring(8, 32), ForegroundColorSpan(Ink.DIM))
        append(" ")
        span(hex.substring(32), StyleSpan(Typeface.BOLD))
    }
}

/** A key's first and last 8 hex characters. */
internal fun shortKey(key: String): String {
    val hex = key.removePrefix("0x")
    return if (hex.length <= 20) key else "0x${hex.take(8)}…${hex.takeLast(8)}"
}

internal fun seconds(ms: Long): String = String.format(java.util.Locale.ROOT, "%.1f s", ms / 1000.0)
