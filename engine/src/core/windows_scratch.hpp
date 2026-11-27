#pragma once
#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <atomic>
#include <string>
#include <vector>

namespace spk {
// The last handle (including a mapped view) deletes the file, even on exit.
inline HANDLE windows_scratch_file(const wchar_t* prefix, std::string& error) {
    std::vector<wchar_t> temp(32768);
    const DWORD n = GetTempPathW(DWORD(temp.size()), temp.data());
    if (!n || n >= temp.size()) { error = "cannot locate temporary directory"; return INVALID_HANDLE_VALUE; }
    static std::atomic<unsigned long long> serial{0};
    for (unsigned attempt = 0; attempt < 32; ++attempt) {
        const auto path = std::wstring(temp.data(), n) + prefix + std::to_wstring(GetCurrentProcessId()) +
            L"-" + std::to_wstring(GetTickCount64()) + L"-" + std::to_wstring(++serial) + L".tmp";
        HANDLE file = CreateFileW(path.c_str(), GENERIC_READ | GENERIC_WRITE | DELETE,
            FILE_SHARE_READ | FILE_SHARE_DELETE, nullptr, CREATE_NEW,
            FILE_ATTRIBUTE_TEMPORARY | FILE_FLAG_DELETE_ON_CLOSE, nullptr);
        if (file != INVALID_HANDLE_VALUE) return file;
        const DWORD why = GetLastError();
        if (why != ERROR_FILE_EXISTS && why != ERROR_ALREADY_EXISTS) {
            error = "cannot create temporary file (Windows " + std::to_string(why) + ")";
            return INVALID_HANDLE_VALUE;
        }
    }
    error = "cannot create a unique temporary file";
    return INVALID_HANDLE_VALUE;
}
}
#endif
