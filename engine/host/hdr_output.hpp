#pragma once
#include "output.hpp"
#include "platform.hpp"
#include "../hdr-codecs/bridge.h"
#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#endif
namespace spkhost {
inline bool hdr_codecs_available(const std::filesystem::path& resources){
#ifdef _WIN32
 return std::filesystem::is_regular_file(resources/"codecs"/"spk_hdr_codecs.dll");
#else
 return false;
#endif
}
inline bool encode_hdr_file(std::FILE* file,const std::filesystem::path& resources,int format,
 const std::vector<uint8_t>& rgb,const std::vector<uint8_t>& gain,uint32_t w,uint32_t h,int quality,
 bool p3,float headroom,const std::vector<uint8_t>& icc,const Exif& exif,std::string& error){
#ifndef _WIN32
 error="HDR/HEIF codecs are unavailable in this build";return false;
#else
 struct Library{HMODULE handle;~Library(){if(handle)FreeLibrary(handle);}} lib{LoadLibraryExW(absolute_native_path(resources/"codecs"/"spk_hdr_codecs.dll").c_str(),nullptr,LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR|LOAD_LIBRARY_SEARCH_SYSTEM32)};
 if(!lib.handle){error="Cannot load the bundled HDR/HEIF codec (Windows error "+std::to_string(GetLastError())+")";return false;}
 auto encode=reinterpret_cast<decltype(&spk_hdr_encode)>(GetProcAddress(lib.handle,"spk_hdr_encode"));
 auto release=reinterpret_cast<decltype(&spk_hdr_free)>(GetProcAddress(lib.handle,"spk_hdr_free"));
 if(!encode||!release){error="Unsupported HDR codec ABI";return false;}
 const auto block=exif_block(exif,w,h);uint8_t* out=nullptr;size_t size=0;char why[512]{};
 const bool ok=encode(format,rgb.data(),gain.empty()?nullptr:gain.data(),w,h,quality,p3,headroom,icc.data(),icc.size(),block.data(),block.size(),&out,&size,why,sizeof why)!=0;
 if(!ok){error=why;return false;}const bool written=std::fwrite(out,1,size,file)==size;release(out);if(!written)error="HDR output write failed";return written;
#endif
}
}
