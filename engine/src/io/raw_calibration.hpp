#pragma once

#include <libraw/libraw.h>
#include <libraw/libraw_internal.h>
#include <cmath>

namespace spk::io {
inline bool invert3(const double m[9], double out[9]) {
    const double a = m[0], b = m[1], c = m[2], d = m[3], e = m[4], f = m[5], g = m[6], h = m[7], i = m[8];
    const double det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
    if (!std::isfinite(det) || std::fabs(det) < 1e-12) return false;
    const double r[9] = {(e * i - f * h), (c * h - b * i), (b * f - c * e),
                         (f * g - d * i), (a * i - c * g), (c * d - a * f),
                         (d * h - e * g), (b * g - a * h), (a * e - b * d)};
    for (int k = 0; k < 9; ++k) out[k] = r[k] / det;
    return true;
}

// Use the source colour state before scale_colors replaces its daylight gains.
// For DNG, LibRaw has already selected the illuminant, ColorMatrix,
// CameraCalibration and AnalogBalance. cam_xyz can still be the camera-table
// entry (or zero). Invert LibRaw::cam_xyz_coeff using the matrix it actually
// chose and the three daylight row normalizers it stored in pre_mul.
inline bool camera_matrix(const libraw_iparams_t& id, const libraw_colordata_t& color, double out[9]) {
    if (id.colors != 3) return false;
    bool embedded = id.dng_version && color.cmatrix[0][0] > 0.125f;
    for (int r = 0; r < 3 && embedded; ++r)
        for (int c = 0; c < 3; ++c)
            if (color.cmatrix[r][c] != color.rgb_cam[r][c]) embedded = false;

    if (embedded) {
        double xyz_from_camera[9]{};
        for (int c = 0; c < 3; ++c) {
            if (!(color.pre_mul[c] > 0) || !std::isfinite(color.pre_mul[c])) return false;
            for (int r = 0; r < 3; ++r)
                for (int k = 0; k < 3; ++k)
                    xyz_from_camera[r * 3 + c] += LibRaw_constants::xyz_rgb[r][k] *
                        color.rgb_cam[k][c] * color.pre_mul[c];
        }
        return invert3(xyz_from_camera, out);
    }

    for (int r = 0; r < 3; ++r)
        for (int c = 0; c < 3; ++c)
            out[r * 3 + c] = color.cam_xyz[r][c];
    double inverse[9];
    return invert3(out, inverse);
}

}  // namespace spk::io
