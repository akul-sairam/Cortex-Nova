# Standalone JSON-to-PDF Android library

This module contains an isolated JSON-to-PDF feature package under `pdfexport/`.
It uses only `android.graphics.pdf.PdfDocument`, `StaticLayout`, Android storage APIs,
`org.json`, and Kotlin coroutines. It is not wired into application screens.

## Package layout

- `com.fieldtorecord.pdfexport.model` - typed document and layout block models
- `com.fieldtorecord.pdfexport.mapper` - defensive JSON parsing and normalization
- `com.fieldtorecord.pdfexport.engine` - PDF configuration, measurement, and native rendering
- `com.fieldtorecord.pdfexport.io` - cache, MediaStore, stream, and public export APIs

## Build

From this directory:

```bash
./gradlew testDebugUnitTest
./gradlew assembleDebug assembleDebugAndroidTest
```

If no Android emulator or device is connected:

```bash
adb devices
./gradlew connectedDebugAndroidTest
```

The build requires a valid Android SDK in `ANDROID_HOME` or `json_to_pdf/local.properties`.
The default namespace is `com.fieldtorecord.pdfexport`; change `namespace` and the Kotlin
package names together if a later Android project uses a different root package.

## Integration

```kotlin
import com.fieldtorecord.pdfexport.io.PdfExportManager
import com.fieldtorecord.pdfexport.io.PdfExportResult

scope.launch {
    when (val result = PdfExportManager.exportJsonToDownloads(
        context = requireContext(),
        jsonString = jsonString,
        fileNamePrefix = "clinical-handover",
    )) {
        is PdfExportResult.Success -> {
            // result.uri for MediaStore; result.pageCount and result.sizeBytes
        }
        is PdfExportResult.Failure -> {
            // Report result.message / result.cause
        }
    }
}
```

For a preview or Share Sheet, use `exportJsonToCache(...)`. The returned `filePath`
can be shared through a `FileProvider`.
