#pragma once
#include "image_io.hpp"
#include "core/json.hpp"
namespace spkhost {
spk::Json read_lcp_profiles(const std::filesystem::path& path);
spk::Json read_embedded_lens(const std::filesystem::path& path);
bool correct_lens_profile(FloatImage& image,Probe& probe,const spk::Json& profile,
    double strength,bool hide_edges,std::string& error);
}
