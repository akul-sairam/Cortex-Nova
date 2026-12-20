package com.fieldtorecord.pdfexport.engine

import kotlin.math.abs

/**
 * Pure-Kotlin ISO/IEC 18004 QR Code encoder (Versions 1–10, Byte mode, EC Level L).
 * Zero external dependencies so :pdfexport stays lightweight and fully offline.
 */
object QrCodeEncoder {
    private data class VersionSpec(
        val version: Int,
        val size: Int,
        val ecPerBlock: Int,
        val blocks: IntArray,
        val alignment: IntArray,
    )

    private val VERSION_SPECS = listOf(
        VersionSpec(1, 21, 7, intArrayOf(19), intArrayOf()),
        VersionSpec(2, 25, 10, intArrayOf(34), intArrayOf(6, 18)),
        VersionSpec(3, 29, 15, intArrayOf(55), intArrayOf(6, 22)),
        VersionSpec(4, 33, 20, intArrayOf(80), intArrayOf(6, 26)),
        VersionSpec(5, 37, 26, intArrayOf(108), intArrayOf(6, 30)),
        VersionSpec(6, 41, 18, intArrayOf(68, 68), intArrayOf(6, 34)),
        VersionSpec(7, 45, 20, intArrayOf(78, 78), intArrayOf(6, 22, 38)),
        VersionSpec(8, 49, 24, intArrayOf(97, 97), intArrayOf(6, 24, 42)),
        VersionSpec(9, 53, 30, intArrayOf(116, 116), intArrayOf(6, 26, 46)),
        VersionSpec(10, 57, 18, intArrayOf(68, 68, 69, 69), intArrayOf(6, 28, 50)),
    )

    private val gfExp = IntArray(512)
    private val gfLog = IntArray(256)

    init {
        var x = 1
        for (i in 0 until 255) {
            gfExp[i] = x
            gfLog[x] = i
            x = x shl 1
            if ((x and 0x100) != 0) x = x xor 0x11D
        }
        for (i in 255 until 512) gfExp[i] = gfExp[i - 255]
    }

    private fun gfMul(a: Int, b: Int): Int =
        if (a == 0 || b == 0) 0 else gfExp[gfLog[a] + gfLog[b]]

    private fun rsGeneratorPoly(ecLen: Int): IntArray {
        var poly = intArrayOf(1)
        for (i in 0 until ecLen) {
            val next = IntArray(poly.size + 1)
            val factor = gfExp[i]
            for (j in poly.indices) {
                next[j] = next[j] xor poly[j]
                next[j + 1] = next[j + 1] xor gfMul(poly[j], factor)
            }
            poly = next
        }
        return poly
    }

    private fun rsComputeEc(data: IntArray, ecLen: Int): IntArray {
        val gen = rsGeneratorPoly(ecLen)
        val msg = IntArray(data.size + ecLen)
        System.arraycopy(data, 0, msg, 0, data.size)
        for (i in data.indices) {
            val coef = msg[i]
            if (coef != 0) {
                for (j in 1 until gen.size) {
                    msg[i + j] = msg[i + j] xor gfMul(gen[j], coef)
                }
            }
        }
        return msg.copyOfRange(data.size, msg.size)
    }

    internal fun computeFormatBitsEcL(mask: Int): Int {
        val data = (1 shl 3) or (mask and 7)
        var d = data shl 10
        val poly = 0x537
        for (i in 14 downTo 10) {
            if (((d shr i) and 1) != 0) d = d xor (poly shl (i - 10))
        }
        return ((data shl 10) or d) xor 0x5412
    }

    internal fun computeVersionBits(version: Int): Int {
        var d = version shl 12
        val poly = 0x1F25
        for (i in 17 downTo 12) {
            if (((d shr i) and 1) != 0) d = d xor (poly shl (i - 12))
        }
        return (version shl 12) or d
    }

    private fun maskBit(mask: Int, r: Int, c: Int): Boolean = when (mask) {
        0 -> (r + c) % 2 == 0
        1 -> r % 2 == 0
        2 -> c % 3 == 0
        3 -> (r + c) % 3 == 0
        4 -> ((r / 2) + (c / 3)) % 2 == 0
        5 -> ((r * c) % 2) + ((r * c) % 3) == 0
        6 -> (((r * c) % 2) + ((r * c) % 3)) % 2 == 0
        else -> (((r + c) % 2) + ((r * c) % 3)) % 2 == 0
    }

    private fun penaltyScore(grid: Array<BooleanArray>): Int {
        val n = grid.size
        var score = 0
        for (r in 0 until n) {
            var run = 1
            for (c in 1 until n) {
                if (grid[r][c] == grid[r][c - 1]) run++ else {
                    if (run >= 5) score += 3 + (run - 5)
                    run = 1
                }
            }
            if (run >= 5) score += 3 + (run - 5)
        }
        for (c in 0 until n) {
            var run = 1
            for (r in 1 until n) {
                if (grid[r][c] == grid[r - 1][c]) run++ else {
                    if (run >= 5) score += 3 + (run - 5)
                    run = 1
                }
            }
            if (run >= 5) score += 3 + (run - 5)
        }
        for (r in 0 until n - 1) {
            for (c in 0 until n - 1) {
                val v = grid[r][c]
                if (grid[r][c + 1] == v && grid[r + 1][c] == v && grid[r + 1][c + 1] == v) score += 3
            }
        }
        var dark = 0
        for (r in 0 until n) for (c in 0 until n) if (grid[r][c]) dark++
        val pct = (dark * 100) / (n * n)
        score += (abs(pct - 50) / 5) * 10
        return score
    }

    private fun applyFormatBits(modules: Array<BooleanArray>, mask: Int) {
        val n = modules.size
        val bits = computeFormatBitsEcL(mask)
        fun bitAt(i: Int) = ((bits shr i) and 1) == 1
        for (i in 0..5) modules[8][i] = bitAt(14 - i)
        modules[8][7] = bitAt(8)
        modules[8][8] = bitAt(7)
        modules[7][8] = bitAt(6)
        for (i in 0..5) modules[5 - i][8] = bitAt(5 - i)
        for (i in 0 until 8) modules[8][n - 1 - i] = bitAt(i)
        for (i in 0 until 7) modules[n - 7 + i][8] = bitAt(14 - i)
    }

    fun encode(text: String): Array<BooleanArray> {
        val rawBytes = text.toByteArray(Charsets.UTF_8)
        val bytes = if (rawBytes.size > 271) rawBytes.copyOf(271) else rawBytes
        val spec = VERSION_SPECS.firstOrNull { s ->
            val cap = s.blocks.sum() - if (s.version <= 9) 2 else 3
            bytes.size <= cap
        } ?: VERSION_SPECS.last()

        val countBits = if (spec.version <= 9) 8 else 16
        val totalData = spec.blocks.sum()
        val bits = ArrayList<Int>(totalData * 8)
        fun pushBits(value: Int, len: Int) {
            for (i in len - 1 downTo 0) bits.add((value shr i) and 1)
        }
        pushBits(0b0100, 4)
        pushBits(bytes.size, countBits)
        for (b in bytes) pushBits(b.toInt() and 0xFF, 8)
        val maxBits = totalData * 8
        pushBits(0, minOf(4, maxBits - bits.size))
        while (bits.size % 8 != 0) bits.add(0)
        val data = IntArray(totalData)
        var di = 0
        var bi = 0
        while (bi < bits.size) {
            var v = 0
            for (j in 0 until 8) v = (v shl 1) or bits[bi + j]
            data[di++] = v
            bi += 8
        }
        var padToggle = 0
        while (di < totalData) {
            data[di++] = if (padToggle == 0) 0xEC else 0x11
            padToggle = padToggle xor 1
        }

        val dataBlocks = ArrayList<IntArray>(spec.blocks.size)
        val ecBlocks = ArrayList<IntArray>(spec.blocks.size)
        var offset = 0
        for (bLen in spec.blocks) {
            val slice = data.copyOfRange(offset, offset + bLen)
            offset += bLen
            dataBlocks.add(slice)
            ecBlocks.add(rsComputeEc(slice, spec.ecPerBlock))
        }
        val maxLen = spec.blocks.maxOrNull() ?: 0
        val codewords = ArrayList<Int>(totalData + spec.ecPerBlock * spec.blocks.size)
        for (i in 0 until maxLen) for (blk in dataBlocks) if (i < blk.size) codewords.add(blk[i])
        for (i in 0 until spec.ecPerBlock) for (ec in ecBlocks) codewords.add(ec[i])

        val n = spec.size
        val base = Array(n) { BooleanArray(n) }
        val isFunc = Array(n) { BooleanArray(n) }
        fun setFunc(r: Int, c: Int, v: Boolean) {
            if (r in 0 until n && c in 0 until n) {
                base[r][c] = v
                isFunc[r][c] = true
            }
        }
        fun drawFinder(top: Int, left: Int) {
            for (dy in -1..7) for (dx in -1..7) {
                val border = dy == -1 || dy == 7 || dx == -1 || dx == 7
                val outer = dy == 0 || dy == 6 || dx == 0 || dx == 6
                val center = dy in 2..4 && dx in 2..4
                setFunc(top + dy, left + dx, !border && (outer || center))
            }
        }
        drawFinder(0, 0)
        drawFinder(0, n - 7)
        drawFinder(n - 7, 0)
        for (i in 8 until n - 8) {
            setFunc(6, i, i % 2 == 0)
            setFunc(i, 6, i % 2 == 0)
        }
        for (ar in spec.alignment) for (ac in spec.alignment) {
            if ((ar == 6 && ac == 6) || (ar == 6 && ac == n - 7) || (ar == n - 7 && ac == 6)) continue
            for (dy in -2..2) for (dx in -2..2) {
                setFunc(ar + dy, ac + dx, maxOf(abs(dy), abs(dx)) != 1)
            }
        }
        setFunc(n - 8, 8, true)
        for (i in 0..8) {
            if (!isFunc[8][i]) setFunc(8, i, false)
            if (!isFunc[i][8]) setFunc(i, 8, false)
        }
        for (i in 0 until 8) setFunc(8, n - 1 - i, false)
        for (i in 0 until 7) setFunc(n - 1 - i, 8, false)
        if (spec.version >= 7) {
            val vBits = computeVersionBits(spec.version)
            for (i in 0 until 18) {
                val v = ((vBits shr i) and 1) == 1
                val a = n - 11 + (i % 3)
                val b = i / 3
                setFunc(b, a, v)
                setFunc(a, b, v)
            }
        }

        var bitIdx = 0
        val totalBits = codewords.size * 8
        var upward = true
        var col = n - 1
        while (col >= 1) {
            if (col == 6) col--
            for (step in 0 until n) {
                val r = if (upward) n - 1 - step else step
                for (dx in 0 until 2) {
                    val c = col - dx
                    if (!isFunc[r][c]) {
                        val dark = if (bitIdx < totalBits) {
                            ((codewords[bitIdx ushr 3] shr (7 - (bitIdx and 7))) and 1) == 1
                        } else false
                        if (bitIdx < totalBits) bitIdx++
                        base[r][c] = dark
                    }
                }
            }
            upward = !upward
            col -= 2
        }

        var bestScore = Int.MAX_VALUE
        var bestGrid = base
        for (mask in 0 until 8) {
            val cand = Array(n) { r ->
                BooleanArray(n) { c ->
                    if (!isFunc[r][c] && maskBit(mask, r, c)) !base[r][c] else base[r][c]
                }
            }
            applyFormatBits(cand, mask)
            val s = penaltyScore(cand)
            if (s < bestScore) {
                bestScore = s
                bestGrid = cand
            }
        }
        return bestGrid
    }
}
