package eth.winterlock.admin

import eth.winterlock.admin.core.AdminException
import eth.winterlock.admin.core.LogKind
import eth.winterlock.admin.core.Logged
import eth.winterlock.admin.core.RequestKind
import eth.winterlock.admin.core.logNew
import eth.winterlock.admin.core.logText
import eth.winterlock.admin.core.loggedRequest
import eth.winterlock.admin.core.readLogFile
import java.io.File
import java.io.FileOutputStream
import java.io.IOException

/**
 * What this phone signed, as the board keeps it: one run of the admin device's rules for one admin
 * key and the new words it moves to (android/rust, `Logged`; the rules are formal/device's). One
 * line a record, in a file of the app's own storage: the request and the answer shown, a move's
 * end, public keys, owners, operations and signatures, nothing secret. An answer is shown only once
 * its line is in the file, the storage has it ([write]), and the file read back holds it.
 *
 * A signature exists outside the app's memory only in the log: the new log's own file, which holds
 * it before it takes the log's place, is deleted when that fails, and a leftover one from a cut is
 * deleted at the start, never read.
 *
 * The file is never appended to: a write makes the whole new log in a file of its own, and puts it
 * in the log's place at once. A cut leaves only that other file, which is never read as the log.
 * So the log reads as written or not at all ([read]), and a log that doesn't read makes the phone
 * sign nothing, as the board does, until the app's data is cleared.
 *
 * Before the first signature ([prepare]) the phone writes the empty log, then a marker file, both
 * synced. The marker without the log can only be a fault that removed the log, and reads as
 * damaged, since an empty log is the one state in which the phone signs anything. A stop between
 * the two leaves the log without the marker, which reads as the log. Clearing the app's data
 * removes both.
 *
 * Clearing the app's data, installing it again, or a second phone with the same words starts with
 * an empty log, as a second board does.
 */
internal class SignedLog(private val file: File, private val syncDir: (File) -> Unit = {}) {
    private val next = File(file.path + ".new")
    private val started = File(file.path + ".started")

    init {
        // a write that didn't finish: its file goes, unread, before the log is first read
        next.delete()
    }

    /** The log. Throws [AdminException.Log] when it doesn't read as it was written, or its file
     * is missing once the marker is there. */
    fun read(): List<Logged> = readLogFile(if (file.exists()) file.readText() else null, started.exists())

    /** The empty log, then the marker, each synced: done once, before the first signature. */
    fun prepare() {
        if (started.exists()) return
        if (!file.exists()) replace(logText(emptyList()))
        FileOutputStream(started).use { it.fd.sync() }
        syncDir(file.absoluteFile.parentFile!!)
    }

    /** Puts the log with the records it doesn't hold yet in the log's place, and returns once the
     * storage has it. */
    fun write(records: List<Logged>) {
        prepare()
        val old = read()
        val new = logNew(old, records)
        if (new.isEmpty()) return
        replace(logText(old + new))
    }

    /** The whole `text` in the log's place: the new file synced, renamed over the log, the folder
     * synced. A cut one from before is written over; one that doesn't take the log's place is
     * deleted. */
    private fun replace(text: String) {
        try {
            FileOutputStream(next).use { out ->
                out.write(text.toByteArray())
                out.flush()
                out.fd.sync()
            }
            if (!next.renameTo(file)) throw IOException("the new list didn't take the old one's place")
        } finally {
            next.delete()
        }
        syncDir(file.absoluteFile.parentFile!!)
    }
}

/** What a logged request asked, in a few words. */
internal fun loggedWhat(rec: Logged): String {
    when (rec.kind) {
        LogKind.SWITCH -> return "the new words of the move opened: the admin key here from then on"
        LogKind.ABANDON -> return "the move to new words abandoned"
        LogKind.SIGNED -> {}
    }
    val v = loggedRequest(rec).use { it.view() }
    val reset = if (v.reset) ", and every slot emptied" else ""
    return when (v.kind) {
        RequestKind.SET_SLOT -> "slot ${v.slot} gets device key ${shortKey(v.key)} " + if (v.wasEmpty) "(was empty)" else "(replaces ${shortKey(v.wasKey)})"
        RequestKind.EMPTY_SLOT -> if (v.wasEmpty) "slot ${v.slot} emptied (was empty)" else "slot ${v.slot} emptied (held ${shortKey(v.wasKey)})"
        RequestKind.UPDATE -> "the admin key becomes ${shortKey(v.key)}$reset"
        RequestKind.UPDATE_TO_NEW_WORDS -> "the admin key becomes new words' key$reset"
        RequestKind.AS_NEW_KEY -> "these words' key becomes the admin key$reset"
    }
}
