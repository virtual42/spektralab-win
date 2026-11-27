#pragma once
#include "core/json.hpp"
#include <cstdint>
#include <vector>
namespace spkhost {
spk::Json hdr_display_info();
// A native scRGB view, independent of the SDR WebView canvas. Pixels are
// encoded Display P3 RGBA16; gain codes are log2 gains, not replacement RGB.
void show_hdr_viewer(std::vector<uint8_t> pixels,std::vector<uint8_t> gain,
    uint32_t width,uint32_t height,float headroom,bool follow_display,bool toggle_space,const std::string& language="en");
spk::Json hdr_viewer_self_test();
}
