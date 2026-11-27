#include "white_balance.hpp"
#include "io/raw_calibration.hpp"
#include "io/raw_decoder.hpp"
#include <cmath>
#include <iostream>
#include <stdexcept>

void require(bool ok, const char* message) { if (!ok) throw std::runtime_error(message); }
int main() {
    try {
        libraw_iparams_t id{};
        libraw_colordata_t calibration{};
        id.colors = 3;
        id.dng_version = 1;
        for (int k = 0; k < 3; ++k) {
            calibration.cam_xyz[k][k] = 1;
            calibration.pre_mul[k] = 1;
            calibration.rgb_cam[k][k] = calibration.cmatrix[k][k] = k < 2 ? 1.0f : 0.0f;
        }
        double matrix[9];
        require(!spk::io::camera_matrix(id, calibration, matrix), "singular embedded calibration rejected");
        id.dng_version = 0;
        require(spk::io::camera_matrix(id, calibration, matrix), "invertible camera table accepted");
        id.colors = 4;
        require(!spk::io::camera_matrix(id, calibration, matrix), "four-channel matrix rejected");
        spk::io::RawMetadata m;
        m.colour_channels = 3;
        // Non-identity calibration, non-neutral chosen WB. Independently build
        // source codes from a known illuminant; picking must recover that light.
        m.camera_from_xyz = {.72f,.18f,.10f, .15f,.80f,.05f, .05f,.15f,.80f};
        m.camera_to_output = {1.2f,-.1f,-.1f,0, -.08f,1.13f,-.05f,0, -.02f,-.12f,1.14f,0};
        for (bool headroom : {false,true}) for (double temperature : {2500.,4000.,6500.,10000.})
            for (double tint : {-35.,0.,40.}) {
                m.headroom_enabled = headroom;
                m.white_balance_exposure_restore = headroom ? 2.5 : 1.;
                m.post_scale_pre_mul = headroom ? std::array<float,4>{1.f,.4f,.6f,.4f} : std::array<float,4>{2.5f,1.f,1.5f,1.f};
                double x,y; spkhost::temperature_tint_to_xy(temperature,tint,x,y);
                const double xyz[3] = {x/y,1.,(1-x-y)/y};
                double camera[3]{};
                for(int r=0;r<3;++r)for(int c=0;c<3;++c)camera[r]+=.12*m.camera_from_xyz[r*3+c]*xyz[c]*m.post_scale_pre_mul[r];
                std::array<double,3> rgb{};
                for(int r=0;r<3;++r)for(int c=0;c<3;++c)rgb[r]+=m.camera_to_output[r*4+c]*camera[c]*m.white_balance_exposure_restore;
                spkhost::NeutralWhiteBalance pick; std::string error;
                if (!spkhost::neutral_temperature_tint(m,rgb,pick,error)) throw std::runtime_error(error);
                require(!pick.limited && std::abs(pick.temperature_k-temperature)/temperature<.002 && std::abs(pick.tint-tint)<.15,"neutral illuminant recovery");
            }
        spkhost::NeutralWhiteBalance pick{123,456,false};std::string error;
        require(!spkhost::neutral_temperature_tint(m,{0,0,0},pick,error)&&pick.temperature_k==123&&pick.tint==456,"black rejected without output mutation");
        require(!spkhost::neutral_temperature_tint(m,{100,100,100},pick,error),"clipping rejected");
        // A neutral patch lit by a warm source beyond the control's lower limit.
        // The requested correction must remain usable by a subsequent re-decode.
        m.camera_from_xyz = {1,0,0, 0,1,0, 0,0,1};
        m.camera_to_output = {1,0,0,0, 0,1,0,0, 0,0,1,0};
        m.post_scale_pre_mul = {1,1,1,1};
        m.white_balance_exposure_restore = 1;
        double x,y;
        spkhost::temperature_tint_to_xy(1900,0,x,y);
        require(spkhost::neutral_temperature_tint(m,{.15*x/y,.15,.15*(1-x-y)/y},pick,error),
                "valid warm patch should return a bounded correction");
        require(pick.limited && pick.temperature_k==2000 && std::abs(pick.tint)<1, "correction respects the warm Kelvin limit without changing the tint");
        // A slightly out-of-range green/magenta cast uses the calibrated tint limit.
        for (double tint : {-160.,160.}) {
            spkhost::temperature_tint_to_xy(6500,tint,x,y);
            require(spkhost::neutral_temperature_tint(m,{.15*x/y,.15,.15*(1-x-y)/y},pick,error),
                    "bounded tint unrepresentable");
            require(pick.limited && std::abs(pick.tint)==150 && std::abs(pick.temperature_k-6500)<20,
                    "bounding the tint changed the illuminant");
        }
        const double u=0.18066, v=0.26589; // tabulated 100,000 K illuminant
        x=1.5*u/(u-4*v+2); y=v/(u-4*v+2);
        require(spkhost::neutral_temperature_tint(m,{.15*x/y,.15,.15*(1-x-y)/y},pick,error)
                && pick.limited && pick.temperature_k==50000, "cold Kelvin limit");
        m.camera_to_output.fill(0);
        require(!spkhost::neutral_temperature_tint(m,{.2,.2,.2},pick,error),"singular matrix rejected");
        std::cout<<"neutral picker: both RAW scales, calibrated illuminants, Kelvin and tint limits and invalid inputs passed\n";
        return 0;
    } catch(const std::exception& e) { std::cerr<<e.what()<<'\n';return 1; }
}
