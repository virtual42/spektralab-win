// Real Vulkan/session tests for the second Windows alignment batch. Synthetic
// scenes only; invariants cover bypasses, invalidation, seeds and output geometry.
#include "spektrafilm/spk_engine.h"
#include "diffusion_psf.hpp"
#include "json.hpp"
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <memory>
#include <stdexcept>
#include <vector>

namespace {
using spk::Json;
void check(bool ok, const std::string& reason) { if (!ok) throw std::runtime_error(reason); }
Json json(const std::string& text) { Json v; std::string e; check(Json::parse(text,v,e),e); return v; }
using Session = std::unique_ptr<spk_session, decltype(&spk_session_release)>;
struct Frame { uint32_t w,h; std::vector<uint16_t> pixels; bool cached; };
Frame render(spk_engine* engine, spk_session* s) {
    spk_result r{};
    const auto status=spk_reprint(s,"full",&r);
    check(status==SPK_OK,spk_last_error(engine));
    check(r.rgba16&&r.width&&r.height,"render returned no pixels");
    Frame out{r.width,r.height,{r.rgba16,r.rgba16+size_t(r.width)*r.height*4},r.negative_was_cached!=0};
    spk_result_free(&r); return out;
}
void set(spk_engine* engine,spk_session* s,const std::string& value) {
    const auto status=spk_set_params(s,value.c_str(),nullptr);
    check(status==SPK_OK,spk_last_error(engine));
}
void model() {
    for (const auto& family:spk::diffusion::families()) {
        double previous=0;
        for(double strength:{0.,.125,.25,.5,1.,2.}) {
            spk::DiffusionFilterParams p; p.active=true;p.filter_family=family;p.strength=strength;
            spk::diffusion::Psf psf; std::string error;
            check(spk::diffusion::build_psf(p,psf,error),error);
            check(psf.p_s>=previous&&psf.p_s<=1,"scatter strength is not monotonic/bounded");previous=psf.p_s;
            if(strength==0){check(psf.p_s==0,"zero strength scatters");continue;}
            double sum[3]{};for(const auto& e:psf.exps)for(int c=0;c<3;++c){check(e.weight[c]>=0&&e.lambda_um>0,"invalid PSF");sum[c]+=e.weight[c];}
            for(double x:sum)check(std::abs(x-1)<1e-12,"PSF does not conserve channel energy");
        }
    }
}
}
int main(int argc,char**argv) { try {
    check(argc==2,"usage: spk_vulkan_alignment resources_dir");model();
    std::unique_ptr<spk_engine,decltype(&spk_engine_destroy)> engine(spk_engine_create(argv[1],nullptr),spk_engine_destroy);
    check(bool(engine),spk_last_error(nullptr));
    constexpr uint32_t w=192,h=128;std::vector<float> pixels(w*h*3,.02f);
    for(uint32_t y=40;y<88;++y)for(uint32_t x=72;x<120;++x)for(int c=0;c<3;++c)pixels[(y*w+x)*3+c]=4.f;
    spk_image image{pixels.data(),w,h,3};
    const std::string base=R"({"film_stock":"kodak_portra_400","print_stock":"kodak_portra_endura","grain_active":false,"glare_active":false,"halation_active":false,"auto_exposure":false,"input_cctf_decoding":false,"input_color_space":"sRGB","output_color_space":"sRGB","output_cctf_encoding":true})";
    Session s(spk_open(engine.get(),&image,base.c_str(),nullptr),spk_session_release);check(bool(s),spk_last_error(engine.get()));
    const auto original=render(engine.get(),s.get());
    for(const auto& family:spk::diffusion::families()) {
        set(engine.get(),s.get(),"{\"diffusion_filter_active\":true,\"diffusion_filter_strength\":1,\"diffusion_filter_family\":\""+family+"\"}");
        const auto filtered=render(engine.get(),s.get());
        check(!filtered.cached&&filtered.pixels!=original.pixels,"diffusion did not invalidate and change the source");
        check(render(engine.get(),s.get()).pixels==filtered.pixels,"diffusion is not deterministic");
        set(engine.get(),s.get(),R"({"diffusion_filter_strength":0})");
        check(render(engine.get(),s.get()).pixels==original.pixels,"zero diffusion changed the old picture");
    }
    check(spk_set_params(s.get(),R"({"diffusion_filter_family":"missing"})",nullptr)!=SPK_OK,"unknown diffusion family accepted");
    set(engine.get(),s.get(),R"({"diffusion_filter_active":false,"diffusion_filter_strength":1})");
    for(const char* kind:{"auto","band","wash","spot"}) {
        set(engine.get(),s.get(),std::string("{\"leak_kind\":\"")+kind+"\",\"leak_seed\":19,\"leak_amount\":2,\"leak_rate\":1}");
        const auto leaked=render(engine.get(),s.get());
        check(leaked.pixels!=original.pixels,"leak has no effect without a film edge");
        check(leaked.pixels==render(engine.get(),s.get()).pixels,"leak seed is unstable");
    }
    set(engine.get(),s.get(),R"({"leak_kind":"off","leak_edge":2})");check(render(engine.get(),s.get()).pixels!=original.pixels,"independent edge burn did nothing");
    set(engine.get(),s.get(),R"({"leak_edge":0,"leak_seed":999})");check(render(engine.get(),s.get()).pixels==original.pixels,"disabled leak changed the old picture");
    const std::pair<const char*,double> formats[]={{"135_sprocket",2},{"8_super",5.79/4.01},{"16_super",12.35/7.5},{"35_4perf",24.89/18.67},{"65_5perf",52.63/23.01},{"65_15perf",70.41/52.63},{"120_6x7",69.5/56}};
    for(const auto& [format,aspect]:formats) {
        Json request=Json::object();request.set("overscan_active",Json(true));request.set("overscan_format",Json(std::string(format)));
        request.set("overscan_perforation",Json(std::string(std::string(format)=="120_6x7"?"ks65":"none")));
        request.set("geometry_crop_w",Json(std::min(1.,aspect/1.5)));request.set("geometry_crop_h",Json(std::min(1.,1.5/aspect)));
        set(engine.get(),s.get(),request.dump());
        const auto frame=render(engine.get(),s.get());check(frame.w!=w||frame.h!=h,"film format has no canvas");
        check(frame.pixels==render(engine.get(),s.get()).pixels,"seeded film format is unstable");
    }
    set(engine.get(),s.get(),R"({"overscan_active":false,"overscan_perforation":"none","overscan_format":"135","geometry_crop_w":1,"geometry_crop_h":1})");
    for(const char* film:{"kodak_portra_160nc","kodak_portra_160vc","kodak_portra_400nc","kodak_portra_400vc"}) {
        set(engine.get(),s.get(),std::string("{\"film_stock\":\"")+film+"\"}");
        const auto frame=render(engine.get(),s.get());check(frame.w==w&&frame.h==h,"new stock changed framing");
        const auto mm=std::minmax_element(frame.pixels.begin(),frame.pixels.end());check(*mm.first<*mm.second,"new film produced a flat frame");
    }
    std::puts("Alignment: PSF conservation, four diffusion families, neutral bypass, leak seeds, cine/slit formats and four Portra stocks passed.");
    return 0;
} catch(const std::exception& e){std::fprintf(stderr,"%s\n",e.what());return 1;} }
