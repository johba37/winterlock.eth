package eth.winterlock.admin

import eth.winterlock.admin.core.Logged
import eth.winterlock.admin.core.RequestKind
import eth.winterlock.admin.core.logLine
import eth.winterlock.admin.core.logNeedsNewline
import eth.winterlock.admin.core.logNew
import eth.winterlock.admin.core.loggedRequest
import eth.winterlock.admin.core.readLog
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile

/**
 * What this phone signed, as the board keeps it: under each signing key, owner and number, one
 * operation (android/rust, `Logged`). One record a line, in a file of the app's own storage: the
 * request and the answer shown, public keys, owners, operations and signatures, nothing secret.
 * An answer is shown only once its record is in the file and the storage has it ([write]).
 *
 * Clearing the app's data, installing it again, or a second phone with the same words starts with
 * an empty log, as a second board does.
 */
internal class SignedLog(private val file: File, private val syncDir: (File) -> Unit = {}) {
    fun read(): List<Logged> = if (file.exists()) readLog(file.readText()) else emptyList()

    /** Appends the records the log doesn't hold yet, and returns once the storage has them: the
     * file's bytes, and the folder's entry for it when this write made the file. After a cut, the
     * file ends inside a line: the append starts a line of its own, so the cut line alone is left
     * out when the log is read. */
    fun write(records: List<Logged>) {
        val new = logNew(read(), records)
        if (new.isEmpty()) return
        val made = !file.exists()
        val last = if (made || file.length() == 0L) null else RandomAccessFile(file, "r").use { it.seek(it.length() - 1); it.read().toUByte() }
        FileOutputStream(file, true).use { out ->
            if (logNeedsNewline(last)) out.write('\n'.code)
            for (r in new) out.write(logLine(r).toByteArray())
            out.flush()
            out.fd.sync()
        }
        if (made) syncDir(file.absoluteFile.parentFile!!)
    }
}

/** What a logged request asked, in a few words. */
internal fun loggedWhat(rec: Logged): String {
    val v = loggedRequest(rec).use { it.view() }
    val reset = if (v.reset) ", and every slot emptied" else ""
    return when (v.kind) {
        RequestKind.SET_SLOT -> "slot ${v.slot} gets device key ${shortKey(v.key)}"
        RequestKind.EMPTY_SLOT -> "slot ${v.slot} emptied"
        RequestKind.UPDATE -> "the admin key becomes ${shortKey(v.key)}$reset"
        RequestKind.UPDATE_TO_NEW_WORDS -> "the admin key becomes new words' key$reset"
        RequestKind.AS_NEW_KEY -> "these words' key becomes the admin key$reset"
    }
}
