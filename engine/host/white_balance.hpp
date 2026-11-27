// white_balance.hpp -- Temperature/Tint for RAW decode (PROTOCOL-REQUESTS R2).
//
// Kelvin and tint use the Adobe DNG SDK's definition (dng_temperature):
// Robertson's isotemperature lines in CIE 1960 uv, tint = -3000 x the signed
// distance from the Planckian locus along them (positive is magenta). That
// is the scale Lightroom, ACR and -- to the extent it is documented -- Core
// Image's CIRAWFilter use, so a value means roughly what it means on macOS.
//
// The picker, As Shot and custom gains use the same XYZ-to-camera transform
// as the RAW decode. Embedded DNG transforms include the calibration and
// analog balance that LibRaw selected. Other cameras use LibRaw's table.
// Temperature changes use this single transform across the slider range.
#pragma once

#include <array>
#include <string>

class LibRaw;
namespace spk::io { struct RawMetadata; }

namespace spkhost {

void temperature_tint_to_xy(double temperature_k, double tint, double& x, double& y);
void xy_to_temperature_tint(double x, double y, double& temperature_k, double& tint);

// From an opened LibRaw: the as-shot illuminant, and multipliers for another.
bool as_shot_temperature_tint(const LibRaw& raw, double& temperature_k, double& tint);
bool multipliers_for(const LibRaw& raw, double temperature_k, double tint, std::array<float, 4>& mul,
                     std::string& error);

// Undo only the source decoder's matrix and chosen WB on an unclipped neutral
// patch. No film/print/postprocess pixels are used. Same single-D65-camera-matrix
// approximation as multipliers_for(), without reopening or retaining LibRaw.
struct NeutralWhiteBalance {
    double temperature_k = 0, tint = 0;
    bool limited = false;
};
bool neutral_temperature_tint(const spk::io::RawMetadata& metadata,
                              const std::array<double, 3>& linear_prophoto,
                              NeutralWhiteBalance& pick, std::string& error);

}  // namespace spkhost
