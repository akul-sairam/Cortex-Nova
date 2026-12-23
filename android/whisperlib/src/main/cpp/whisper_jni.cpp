#include <jni.h>
#include <android/log.h>
#include <string>
#include <vector>
#include <algorithm>
#include "whisper.h"

#define TAG "WhisperJNI"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, TAG, __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, TAG, __VA_ARGS__)

extern "C" JNIEXPORT jlong JNICALL
Java_com_fieldtorecord_whisper_WhisperEngine_nativeInitContext(
    JNIEnv *env,
    jobject /* thiz */,
    jstring modelPath
) {
    if (modelPath == nullptr) {
        return 0L;
    }
    const char *pathChars = env->GetStringUTFChars(modelPath, nullptr);
    if (pathChars == nullptr) {
        return 0L;
    }
    whisper_context_params cparams = whisper_context_default_params();
    cparams.use_gpu = false;
    cparams.flash_attn = false;
    struct whisper_context *ctx = whisper_init_from_file_with_params(pathChars, cparams);
    if (ctx == nullptr) {
        LOGE("Failed to load Whisper model from %s", pathChars);
    } else {
        LOGI("Loaded Whisper model from %s", pathChars);
    }
    env->ReleaseStringUTFChars(modelPath, pathChars);
    return reinterpret_cast<jlong>(ctx);
}

extern "C" JNIEXPORT void JNICALL
Java_com_fieldtorecord_whisper_WhisperEngine_nativeFreeContext(
    JNIEnv * /* env */,
    jobject /* thiz */,
    jlong ctxPtr
) {
    if (ctxPtr == 0L) {
        return;
    }
    auto *ctx = reinterpret_cast<struct whisper_context *>(ctxPtr);
    whisper_free(ctx);
}

extern "C" JNIEXPORT jstring JNICALL
Java_com_fieldtorecord_whisper_WhisperEngine_nativeTranscribe(
    JNIEnv *env,
    jobject /* thiz */,
    jlong ctxPtr,
    jfloatArray audioSamples,
    jstring initialPrompt,
    jint numThreads,
    jboolean useBeamSearch
) {
    if (ctxPtr == 0L || audioSamples == nullptr) {
        return env->NewStringUTF("");
    }
    auto *ctx = reinterpret_cast<struct whisper_context *>(ctxPtr);
    const jsize nSamples = env->GetArrayLength(audioSamples);
    if (nSamples <= 0) {
        return env->NewStringUTF("");
    }
    jfloat *samplesPtr = env->GetFloatArrayElements(audioSamples, nullptr);
    if (samplesPtr == nullptr) {
        return env->NewStringUTF("");
    }

    const char *promptChars = initialPrompt != nullptr
        ? env->GetStringUTFChars(initialPrompt, nullptr)
        : nullptr;

    whisper_full_params wparams = whisper_full_default_params(
        useBeamSearch ? WHISPER_SAMPLING_BEAM_SEARCH : WHISPER_SAMPLING_GREEDY
    );
    wparams.n_threads = std::max(1, std::min(6, static_cast<int>(numThreads)));
    wparams.language = "en";
    wparams.translate = false;
    wparams.print_progress = false;
    wparams.print_special = false;
    wparams.print_realtime = false;
    wparams.print_timestamps = false;
    wparams.no_context = true;
    wparams.single_segment = false;
    wparams.suppress_blank = true;
    wparams.suppress_nst = true;
    wparams.temperature = 0.0f;
    wparams.temperature_inc = 0.0f;
    wparams.no_speech_thold = 0.60f;
    wparams.entropy_thold = 2.40f;
    wparams.logprob_thold = -1.00f;
    if (useBeamSearch) {
        wparams.beam_search.beam_size = 3;
    }
    if (promptChars != nullptr && promptChars[0] != '\0') {
        wparams.initial_prompt = promptChars;
    }

    const int rc = whisper_full(ctx, wparams, samplesPtr, static_cast<int>(nSamples));

    env->ReleaseFloatArrayElements(audioSamples, samplesPtr, JNI_ABORT);
    if (promptChars != nullptr) {
        env->ReleaseStringUTFChars(initialPrompt, promptChars);
    }

    if (rc != 0) {
        LOGE("whisper_full failed with rc=%d", rc);
        return env->NewStringUTF("");
    }

    const int nSegments = whisper_full_n_segments(ctx);
    std::string combined;
    for (int i = 0; i < nSegments; ++i) {
        const char *segText = whisper_full_get_segment_text(ctx, i);
        if (segText != nullptr && segText[0] != '\0') {
            if (!combined.empty() && combined.back() != ' ' && segText[0] != ' ') {
                combined.push_back(' ');
            }
            combined.append(segText);
        }
    }
    return env->NewStringUTF(combined.c_str());
}
