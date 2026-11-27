#pragma once
#include "image_io.hpp"
namespace spkhost {
// Additional flat formats return the same linear ProPhoto frame as RAW/TIFF.
bool probe_extra(const std::filesystem::path&, FileKind, Probe&, std::string&);
bool decode_extra(const std::filesystem::path&, FileKind, FloatImage&, Probe&, std::string&);
// PNG cHRM order is white, red, green, blue, each as CIE xy.
bool png_colour_matrix(const std::array<double, 8>& xy, std::array<double, 9>& matrix);
// ICC LUT profiles use Little CMS; existing matrix/TRC decoding remains exact.
bool icc_to_linear_prophoto(const std::vector<uint8_t>& profile, std::vector<float>& rgb,
                           uint32_t codes, std::string& error);
}
