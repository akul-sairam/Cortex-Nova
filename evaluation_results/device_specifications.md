# Device & Hardware Specifications

> **Collection Date:** `2026-12-23`  
> **Source:** Live `adb shell` inspection of the physical Android test device (`7c132b01`), cross-checked with `dumpsys meminfo`, `dumpsys display`, `dumpsys SurfaceFlinger`, `dumpsys battery`, and `dumpsys diskstats`.

---

## 1. Physical Android Test Device

| Property | Measured Value | Raw Source |
| :--- | :--- | :--- |
| **Manufacturer / Brand** | `OnePlus` | `ro.product.manufacturer`, `ro.product.brand` |
| **Model / Device Code** | `CPH2569` (`OP5953L1`) | `ro.product.model`, `ro.product.device` |
| **SoC / Chipset** | Qualcomm **`SM7325`** / **`SDM782G`** (`lahaina` platform, Snapdragon 782G) | `ro.soc.manufacturer`, `ro.soc.model`, `ro.board.platform`, `/proc/cpuinfo` |
| **CPU Architecture & ABI** | ARMv8-A, 64-bit (`arm64-v8a`; ABI list `arm64-v8a,armeabi-v7a,armeabi`) | `ro.product.cpu.abi`, `ro.product.cpu.abilist`, `/proc/cpuinfo` |
| **CPU Core Topology** | **8 cores** (`0–7`): 4× Cortex-A55 (`0xd05`) @ **1.80 GHz** (`1,804,800 kHz`), 3× Cortex-A78 (`0xd41`) @ **2.40 GHz** (`2,400,000 kHz`), 1× Cortex-A78 Prime (`0xd41`) @ **2.71 GHz** (`2,707,200 kHz`) | `/sys/devices/system/cpu/present`, `online`, `cpu{0,4,7}/cpufreq/cpuinfo_max_freq`, `/proc/cpuinfo` |
| **RAM Capacity** | **7.15 GiB usable** (`7,495,748 kB` ≈ **8 GB nominal**); ZRAM/swap `5,767,164 kB` (**5.50 GiB**) | `/proc/meminfo` |
| **Android OS Version** | **Android 15** (API **35**) | `ro.build.version.release`, `ro.build.version.sdk` |
| **Build ID** | `CPH2569_15.0.0.2001(EX01)` | `ro.build.display.id` |
| **Display** | `1080 × 2412` px, `480 dpi`, `120 Hz` (supports `60` / `90` / `120 Hz`) | `dumpsys display` |
| **Storage (Data Partition)** | `107,236,412 KB` (~102.3 GiB) total; `21,154,680 KB` (~20.2 GiB / `19%`) free at snapshot | `dumpsys diskstats` |
| **Battery / Thermal (at baseline)** | `60%` (USB charging, status `2`), **`37.7°C`** (`temperature: 377`) | `dumpsys battery` |

---

## 2. Hardware Acceleration & Runtime Execution

| Subsystem | Available Hardware | Actually Used by Cortex Nova? | Evidence |
| :--- | :--- | :--- | :--- |
| **GPU** | Qualcomm **Adreno (TM) 642L**, OpenGL ES 3.2 (`V@0530.57`), `/dev/kgsl-3d0`, Vulkan ref present | **UI rendering only** (Skia OpenGL pipeline, `max resource usage: 375.11 MB`) | `dumpsys SurfaceFlinger`, `dumpsys gfxinfo` |
| **DSP / NPU / NNAPI** | Vendor Hexagon/camera libs present (`/vendor/lib64/libcamera_nn_stub.so`, `libcapiv2svacnn.so`, `libcapiv2svarnn.so`); no public QNN/Hexagon delegate linked | **No** — not configured in app Gradle or Kotlin runtime | `android/app/build.gradle`, `PdfExportModule.kt`, `SileroVadSegmenter.kt` |
| **Whisper (`:whisperlib`)** | ARMv8 NEON CPU (`whisper.cpp` GGML `Q5_1`, `-O3`) | **Yes — CPU** (`numThreads = max(2, min(4, availableProcessors()))`; OpenMP/CUDA/Vulkan/BLAS disabled) | `android/whisperlib/src/main/cpp/CMakeLists.txt`, `WhisperEngine.kt` |
| **MedASR (`medasr_int8.onnx`)** | ONNX Runtime Android `1.32.0` (INT8, CPU) | **Yes — CPU** (`intraOpNumThreads = max(1, min(4, availableProcessors()))` in benchmark; no NNAPI/GPU EP) | `BenchmarkBroadcastReceiver.kt`, `PdfExportModule.kt` |
| **Silero VAD v5 (`silero_vad.onnx`)** | ONNX Runtime Android `1.32.0` (FP32, CPU) | **Yes — CPU** (`intraOpNumThreads = 1`, `interOpNumThreads = 1`, `OptLevel.ALL_OPT`) | `SileroVadSegmenter.kt` |
| **Hardware Security (Keystore)** | Android Keystore (`AES-256-GCM`, StrongBox preferred, TEE fallback) | **Yes** (alias `cortex_nova_pii_key_v1`) | `SecureKeystoreCrypto.kt` |

---

## 3. Application Build & Installed Model Environment

| Item | Value |
| :--- | :--- |
| **Application ID** | `com.fieldtorecord` (`versionName=1.0`, `versionCode=1`, `minSdk=24`, `targetSdk=36`, `compileSdk=37`/`35`) |
| **Installed Test Build** | **`DEBUGGABLE`** (`base.apk` **`375 MB`**, installed `2026-12-23 16:14:38`, Live Debug via Metro `8081`) |
| **Release Build Baseline (`docs/PROJECT_CONTEXT.md`)** | `app-arm64-v8a-release.apk` **`342.56 MB`** (`359,203,041 B`, SHA-256 `FE3E9FB79FA3D319A2D08710222BD4136696497A9087933B8A4D971159A14F29`, R8-minified, `-PallowDebugSign`) |
| **Bundled On-Device Models Verified on Phone** | `files/medasr/medasr_int8.onnx` (`102 MB`), `files/vad/silero_vad.onnx` (`2.1 MB`), `files/whisper/ggml-small.en-q5_1.bin` (`181 MB`) *(plus legacy cached `files/whisper/ggml-base-q5_1.bin`, `57 MB` — unused by current default)* |
| **Historical Build-Host Machine (`LIVE_DEBUG_GUIDE.md`)** | Windows, Node `v22.24.0`, OpenJDK `17.0.21.103`, Gradle `9.4.1`, NDK `27.1.12297006`, CMake `3.22.1`, ~6 GB host RAM |
