package com.satori.wallet.launch

import android.graphics.BlendMode
import android.graphics.BlendModeColorFilter
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.RenderEffect
import android.graphics.RenderNode
import android.graphics.Shader
import android.os.Build
import androidx.annotation.RequiresApi
import kotlin.math.ceil
import com.satori.wallet.launch.LaunchDrawing as D

/** One moment of the launch animation drawn into a window: LaunchView.swift's layers, bottom up. */
class LaunchScene(private val density: Float, private val canvasColour: Int) {
    private var width = 0
    private var height = 0

    // The mark's square, and a unit of the square its outline is traced in.
    private var m = 0f
    private var k = 0f
    private val square = RectF()
    private val outline = Path()
    private val outside = Path()
    private val inside = Path()
    private var glow: Glow? = null

    private fun paint() = Paint(Paint.ANTI_ALIAS_FLAG or Paint.DITHER_FLAG)
    private val flat = paint().apply { color = canvasColour }
    private val backdrop = paint()
    private val light = paint()
    private val ring = paint().apply { style = Paint.Style.STROKE }
    private val ink = paint()
    private val bristle = paint().apply { style = Paint.Style.STROKE }
    private val settle = paint()
    private val mask = paint().apply { xfermode = PorterDuffXfermode(PorterDuff.Mode.DST_IN) }

    /** [opacity] is the whole picture's, as it leaves. */
    fun draw(canvas: Canvas, width: Int, height: Int, frame: LaunchFrame, opacity: Double) {
        if (width != this.width || height != this.height) place(width, height)
        val w = width.toFloat()
        val h = height.toFloat()
        val whole = if (opacity < 1) canvas.saveLayerAlpha(0f, 0f, w, h, byte(opacity)) else canvas.save()
        canvas.drawRect(0f, 0f, w, h, flat)
        backdrop.alpha = byte(frame.backdrop)
        canvas.drawRect(0f, 0f, w, h, backdrop)
        canvas.translate(w / 2 - m / 2, (h * D.MARK_Y).toFloat() - m / 2)
        drawLight(canvas, frame)
        drawRings(canvas, frame)
        // The glow round the ink (Android 12 up: a blurred copy of the ink, tinted).
        val drawn = glow
        if (drawn != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && canvas.isHardwareAccelerated) {
            drawn.draw(canvas) { drawEnso(it, frame) }
        } else {
            drawEnso(canvas, frame)
        }
        canvas.restoreToCount(whole)
    }

    private fun byte(share: Double) = (share * 255).toInt().coerceIn(0, 255)

    private fun place(width: Int, height: Int) {
        this.width = width
        this.height = height
        m = LaunchTimeline.markSize(width, height, density)
        k = m / D.SQUARE.toFloat()
        square.set(0f, 0f, m, m)

        val x = (width * D.BACKDROP_X).toFloat()
        val y = (height * D.BACKDROP_Y).toFloat()
        val across = (width * D.BACKDROP_ACROSS).toFloat()
        val down = (height * D.BACKDROP_DOWN).toFloat()
        backdrop.shader = RadialGradient(x, y, across, D.BACKDROP, D.BACKDROP_AT, Shader.TileMode.CLAMP).apply {
            setLocalMatrix(Matrix().apply { setScale(1f, down / across, x, y) })
        }
        val reach = m * D.LIGHT_SIZE.toFloat() / 2
        light.shader = RadialGradient(0f, 0f, reach, D.LIGHT, D.LIGHT_AT, Shader.TileMode.CLAMP)
        ink.shader = LinearGradient(0f, 0f, 0f, m, D.INK, D.INK_AT, Shader.TileMode.CLAMP)
        ring.color = D.RING_COLOUR
        bristle.color = -1
        bristle.strokeWidth = D.BRISTLE_WIDTH.toFloat() * k
        settle.color = -1

        trace(outline)
        circle(outside, D.OUTSIDE)
        circle(inside, D.INSIDE)
        glow = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) Glow(m) else null
    }

    private fun trace(path: Path) {
        val points = LaunchTimeline.outline()
        path.reset()
        path.moveTo(points[0] * k, points[1] * k)
        for (i in 2 until points.size step 2) path.lineTo(points[i] * k, points[i + 1] * k)
        path.close()
    }

    private fun circle(path: Path, radius: Double) {
        path.reset()
        path.addCircle(D.MIDDLE.toFloat() * k, D.MIDDLE.toFloat() * k, radius.toFloat() * k, Path.Direction.CW)
    }

    private fun drawLight(canvas: Canvas, frame: LaunchFrame) {
        val saved = canvas.save()
        canvas.translate(m / 2, m * D.LIGHT_Y.toFloat())
        canvas.scale(frame.lightScale.toFloat(), frame.lightScale.toFloat())
        light.alpha = byte(frame.lightAlpha)
        canvas.drawCircle(0f, 0f, m * D.LIGHT_SIZE.toFloat() / 2, light)
        canvas.restoreToCount(saved)
    }

    // The ring's line grows with it, as a scaled layer's does.
    private fun drawRings(canvas: Canvas, frame: LaunchFrame) {
        for (each in frame.rings) {
            if (each.alpha <= 0) continue
            ring.alpha = byte(each.alpha)
            ring.strokeWidth = (D.RING_WIDTH * density * each.scale).toFloat()
            canvas.drawCircle(m / 2, m / 2, (m * D.RING_RADIUS * each.scale).toFloat(), ring)
        }
    }

    private fun drawEnso(canvas: Canvas, frame: LaunchFrame) {
        // The circle: the outline outside a radius, uncovered by the brush. From the lower right, clockwise.
        val whole = canvas.save()
        canvas.clipOutPath(outside)
        canvas.saveLayer(square, null)
        canvas.drawPath(outline, ink)
        canvas.saveLayer(square, mask)
        val middle = D.MIDDLE.toFloat() * k
        D.BRISTLES.forEachIndexed { i, (radius) ->
            val r = radius.toFloat() * k
            val sweep = (360 * frame.brush[i]).toFloat()
            if (sweep > 0) {
                canvas.drawArc(middle - r, middle - r, middle + r, middle + r, D.BRISTLE_FROM.toFloat(), sweep, false, bristle)
            }
        }
        if (frame.settle > 0) {
            settle.alpha = byte(frame.settle)
            canvas.drawRect(square, settle)
        }
        canvas.restoreToCount(whole)

        // The figure: the outline inside a radius, arriving.
        if (frame.figureAlpha <= 0) return
        val figure = canvas.saveLayerAlpha(square, byte(frame.figureAlpha))
        val scale = frame.figureScale.toFloat()
        canvas.scale(scale, scale, m * D.FIGURE_X.toFloat(), m * D.FIGURE_Y.toFloat())
        canvas.clipPath(inside)
        canvas.drawPath(outline, ink)
        canvas.restoreToCount(figure)
    }

    /** The iPhone's shadow round the ink: the ink drawn once more, blurred and in the light's colour. */
    @RequiresApi(Build.VERSION_CODES.S)
    private class Glow(m: Float) {
        // Core Animation's shadow radius is the blur's deviation; Android takes a radius.
        private val deviation = m * D.GLOW_RADIUS.toFloat()
        private val room = ceil(3 * deviation)
        private val side = ceil(m + 2 * room).toInt()
        private val ink = RenderNode("enso").apply { setPosition(0, 0, side, side) }
        private val blurred = RenderNode("glow").apply {
            setPosition(0, 0, side, side)
            val radius = maxOf(0.1f, (deviation - 0.5f) / 0.57735f)
            setRenderEffect(
                RenderEffect.createColorFilterEffect(
                    BlendModeColorFilter(D.GLOW, BlendMode.SRC_IN),
                    RenderEffect.createBlurEffect(radius, radius, Shader.TileMode.DECAL),
                ),
            )
            setAlpha(D.GLOW_ALPHA.toFloat())
        }

        fun draw(canvas: Canvas, enso: (Canvas) -> Unit) {
            val inking = ink.beginRecording()
            inking.translate(room, room)
            enso(inking)
            ink.endRecording()
            blurred.beginRecording().drawRenderNode(ink)
            blurred.endRecording()
            val saved = canvas.save()
            canvas.translate(-room, -room)
            canvas.drawRenderNode(blurred)
            canvas.drawRenderNode(ink)
            canvas.restoreToCount(saved)
        }
    }
}
