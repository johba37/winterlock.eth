package eth.winterlock.admin

import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.common.BitMatrix
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import eth.winterlock.admin.core.AdminKey
import eth.winterlock.admin.core.readRequest
import eth.winterlock.admin.core.seedOfCompactSeedQr
import java.io.File
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The QR codes the phone draws and the frames it reads, with ZXing on this computer's JVM. */
class QrTest {
    /** A frame as a camera gives it: grey around the code, `scale` pixels a module, rows padded. */
    private fun frame(m: BitMatrix, scale: Int, width: Int, height: Int, rowStride: Int): ByteArray {
        val luma = ByteArray(rowStride * height) { 200.toByte() }
        val x0 = (width - m.width * scale) / 2
        val y0 = (height - m.height * scale) / 2
        for (y in 0 until m.height * scale) for (x in 0 until m.width * scale) {
            luma[(y0 + y) * rowStride + x0 + x] = if (m.get(x / scale, y / scale)) 20 else 235.toByte()
        }
        return luma
    }

    @Test
    fun theAnswersPartsAreDrawnAndRead() {
        val admin = AdminKey.fromSeed(ByteArray(16) { 1 })
        val req = readRequest(File(System.getProperty("fixtures"), "request-set-slot.txt").readText().trim())
        val signed = admin.sign(req, null)
        val reader = LumaReader()
        var biggest = 0
        repeat(signed.fragments().toInt() + 2) {
            val part = signed.nextPart()
            val m = qrMatrix(part)
            biggest = maxOf(biggest, m.width - 4)
            // 640 by 480 in rows of 704 bytes, as some cameras pad them
            assertEquals(part, reader.read(frame(m, 5, 640, 480, 704), 704, 640, 480)?.text)
        }
        // version 12 or less at level L: 65 modules a side
        assertTrue("$biggest modules", biggest <= 65)
        signed.close()
        req.close()
        admin.close()
    }

    /** The request as the test tool draws it (Rust's qrcode crate, level M), read by the phone. */
    @Test
    fun theTestToolsRequestIsRead() {
        val dir = System.getProperty("fixtures")
        val text = File(dir, "request-set-slot.txt").readText().trim()
        val rows = File(dir, "request-set-slot.modules.txt").readLines().filter { it.isNotEmpty() }
        val m = BitMatrix(rows.size + 8)
        for ((y, row) in rows.withIndex()) for ((x, c) in row.withIndex()) if (c == '1') m.set(x + 4, y + 4)
        // small, middling, and as large as a 480-row frame holds (61 modules since a slot's operation
        // names the key it expects: 7 pixels a module no longer fit)
        for (scale in listOf(3, 5, 480 / m.height)) {
            assertEquals(text, LumaReader().read(frame(m, scale, 640, 480, 640), 640, 640, 480)?.text)
        }
    }

    @Test
    fun aCompactSeedQrGivesItsBytes() {
        val seed = ByteArray(16) { (it * 17 + 3).toByte() }
        val hints = mapOf(
            EncodeHintType.CHARACTER_SET to "ISO-8859-1",
            EncodeHintType.ERROR_CORRECTION to ErrorCorrectionLevel.L,
            EncodeHintType.MARGIN to 2,
        )
        val m = QRCodeWriter().encode(String(seed, Charsets.ISO_8859_1), BarcodeFormat.QR_CODE, 0, 0, hints)
        assertEquals(21 + 4, m.width)
        val code = LumaReader().read(frame(m, 8, 320, 240, 320), 320, 320, 240)
        assertArrayEquals(seed, seedOfCompactSeedQr(code!!.bytes!!))
    }

    @Test
    fun aShortFrameIsNoCode() {
        assertNull(LumaReader().read(ByteArray(100), 640, 640, 480))
    }
}
