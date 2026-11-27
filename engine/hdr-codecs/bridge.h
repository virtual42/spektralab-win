#pragma once
#include <stddef.h>
#include <stdint.h>
#ifdef _WIN32
#define SPK_HDR_EXPORT extern "C" __declspec(dllexport)
#else
#define SPK_HDR_EXPORT extern "C"
#endif
// ABI 1: all memory stays in the DLL; free using spk_hdr_free. Format 0 HEIF,
// 1 JPEG+ISO gain map, 2 HEIF+ISO gain map. Input is encoded sRGB/P3 RGB8.
SPK_HDR_EXPORT int spk_hdr_encode(int format, const uint8_t* rgb, const uint8_t* gain,
    uint32_t width, uint32_t height, int quality, int p3, float headroom,
    const uint8_t* icc, size_t icc_size, const uint8_t* exif, size_t exif_size,
    uint8_t** output, size_t* size, char* error, size_t error_size);
SPK_HDR_EXPORT void spk_hdr_free(void* data);
// Independent codec parse/decode, used by the native test gate.
SPK_HDR_EXPORT int spk_hdr_inspect(const uint8_t* bytes, size_t size, int* width,
    int* height, float* headroom, float* peak, char* error, size_t error_size);
