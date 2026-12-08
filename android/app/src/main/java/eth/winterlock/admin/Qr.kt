package eth.winterlock.admin

import android.content.Context
import android.graphics.Bitmap
import android.graphics.drawable.BitmapDrawable
import android.os.Handler
import android.os.Looper
import android.widget.ImageView
import androidx.activity.ComponentActivity
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.EncodeHintType
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.ResultMetadataType
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import java.util.concurrent.Executors

/** A QR code read: its text, and the raw bytes of its byte-mode parts (a CompactSeedQR's). */
internal class QrCode(val text: String, val bytes: ByteArray?)

/** One module a pixel; the view scales it up without smoothing. */
internal fun qrBitmap(text: String, level: ErrorCorrectionLevel = ErrorCorrectionLevel.L): Bitmap {
    val hints = mapOf(EncodeHintType.ERROR_CORRECTION to level, EncodeHintType.MARGIN to 2)
    val m = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 0, 0, hints)
    val px = IntArray(m.width * m.height) { i -> if (m.get(i % m.width, i / m.width)) 0xFF000000.toInt() else -1 }
    return Bitmap.createBitmap(px, m.width, m.height, Bitmap.Config.ARGB_8888)
}

/** A square QR code, as wide as its column. */
internal class QrView(ctx: Context) : ImageView(ctx) {
    init {
        scaleType = ScaleType.FIT_CENTER
        setBackgroundColor(-1)
    }

    fun show(bitmap: Bitmap) {
        setImageDrawable(BitmapDrawable(resources, bitmap).apply { isFilterBitmap = false })
    }

    override fun onMeasure(widthSpec: Int, heightSpec: Int) = super.onMeasure(widthSpec, widthSpec)
}

/** Shows `next()`'s codes one after another, every `periodMs`: an animated QR code. */
internal class Animation(
    private val view: QrView,
    private val periodMs: Long,
    private val next: () -> String,
    private val onShown: (Int) -> Unit,
) {
    private val handler = Handler(Looper.getMainLooper())
    private var shown = 0
    private val tick = object : Runnable {
        override fun run() {
            view.show(qrBitmap(next()))
            shown += 1
            onShown(shown)
            handler.postDelayed(this, periodMs)
        }
    }

    fun start() {
        handler.post(tick)
    }

    fun stop() {
        handler.removeCallbacks(tick)
    }
}

/**
 * The camera's picture with QR codes read from it: CameraX for the frames, ZXing for the codes, on
 * a thread of its own. `onCode` runs on the main thread, for each code read, until [stop].
 */
internal class Scanner(private val activity: ComponentActivity, private val onCode: (QrCode) -> Unit) {
    val view = PreviewView(activity)
    private val thread = Executors.newSingleThreadExecutor()
    private val reader = QRCodeReader()
    private val hints = mapOf(DecodeHintType.TRY_HARDER to true)
    private var provider: ProcessCameraProvider? = null
    @Volatile private var stopped = false

    fun start() {
        val future = ProcessCameraProvider.getInstance(activity)
        future.addListener({
            if (stopped) return@addListener
            val p = future.get()
            provider = p
            val preview = Preview.Builder().build().also { it.setSurfaceProvider(view.surfaceProvider) }
            val analysis = ImageAnalysis.Builder()
                .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                .build()
            analysis.setAnalyzer(thread) { image -> image.use { read(it) } }
            val camera = if (p.hasCamera(CameraSelector.DEFAULT_BACK_CAMERA)) CameraSelector.DEFAULT_BACK_CAMERA else CameraSelector.DEFAULT_FRONT_CAMERA
            p.unbindAll()
            p.bindToLifecycle(activity, camera, preview, analysis)
        }, ContextCompat.getMainExecutor(activity))
    }

    fun stop() {
        stopped = true
        provider?.unbindAll()
        thread.shutdown()
    }

    private fun read(image: ImageProxy) {
        if (stopped) return
        val plane = image.planes[0]
        val buffer = plane.buffer
        val luma = ByteArray(buffer.remaining()).also { buffer.get(it) }
        val source = PlanarYUVLuminanceSource(luma, plane.rowStride, image.height, 0, 0, image.width, image.height, false)
        val result = try {
            reader.decode(BinaryBitmap(HybridBinarizer(source)), hints)
        } catch (e: ReaderException) {
            null
        } finally {
            reader.reset()
        } ?: return
        val segments = result.resultMetadata?.get(ResultMetadataType.BYTE_SEGMENTS) as? List<*>
        val bytes = segments?.filterIsInstance<ByteArray>()?.fold(ByteArray(0)) { a, b -> a + b }
        val code = QrCode(result.text ?: "", bytes)
        ContextCompat.getMainExecutor(activity).execute { if (!stopped) onCode(code) }
    }
}
