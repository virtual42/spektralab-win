#include "pipeline/view_process.hpp"
#include "gpu/gpu.hpp"
#include <cmath>
#include <cstdio>
#include <memory>
#include <stdexcept>
namespace {
void check(bool b,const std::string& s){if(!b)throw std::runtime_error(s);}
spk::Json parse(const char* s){spk::Json j;std::string e;check(spk::Json::parse(s,j,e),e);return j;}
uint16_t at(const spk::view::Result& r,size_t i){return uint16_t(r.pixels[2*i])|(uint16_t(r.pixels[2*i+1])<<8);}
}
int main(int argc,char**argv){try{
    check(argc==2,"usage: spk_vulkan_watermark resources");std::string error;
    std::unique_ptr<spk::gpu::Gpu> gpu(spk::gpu::Gpu::create_vulkan(std::string(argv[1])+"/vulkan",error));check(bool(gpu),error);
    const uint16_t source[]={0,0,0,65535,0,0,0,65535,0,0,0,65535,0,0,0,65535};
    spk::Image input;input.w=input.h=2;input.c=2;input.buf=gpu->upload(source,sizeof source,error);check(bool(input.buf),error);
    auto asset=std::make_shared<spk::view::WatermarkImage>();asset->width=asset->height=2;
    asset->rgba={1,0,0,.5,1,0,0,.5,1,0,0,.5,1,0,0,.5};
    spk::view::Request req;req.rgba16=true;req.target_space="ProPhoto RGB";req.watermark_images["synthetic"]=asset;
    const auto identity=parse(R"({"source_color_space":"ProPhoto RGB","target_color_space":"ProPhoto RGB"})");
    auto run=[&](const char* json){req.adjustments=parse(json);spk::view::Result out;check(spk::view::process(gpu.get(),input,req,identity,nullptr,0,out,error),error);return out;};
    const auto baseline=run("{}");
    auto post=run(R"({"watermarks":[{"path":"synthetic","stage":"post","scale":1}]})");
    for(size_t i=0;i<4;++i){check(std::abs(int(at(post,4*i))-32768)<=1,"alpha blend is not half red");check(at(post,4*i+1)==0&&at(post,4*i+2)==0,"watermark channels moved");}
    const auto zero=run(R"({"watermarks":[{"path":"synthetic","stage":"post","scale":1,"opacity":0}]})");check(zero.pixels==baseline.pixels,"zero watermark opacity changes output");
    const auto off=run(R"({"watermarks":[{"path":"missing","enabled":false}]})");check(off.pixels==baseline.pixels,"disabled layer still requires an asset");
    const auto base=run(R"({"exposure":1,"watermarks":[{"path":"synthetic","stage":"base","scale":1}]})");
    const auto after=run(R"({"exposure":1,"watermarks":[{"path":"synthetic","stage":"post","scale":1}]})");check(at(base,0)>at(after,0)+1000,"base watermark did not receive the grade");
    auto blue=std::make_shared<spk::view::WatermarkImage>(*asset);for(size_t i=0;i<4;++i){blue->rgba[4*i]=0;blue->rgba[4*i+2]=1;}req.watermark_images["blue"]=blue;
    const auto layered=run(R"({"watermarks":[{"path":"synthetic","stage":"post","scale":1},{"path":"blue","stage":"post","scale":1}]})");
    check(std::abs(int(at(layered,0))-16384)<=1&&std::abs(int(at(layered,2))-32768)<=1,"watermark stacking order is wrong");
    req.adjustments=parse(R"({"watermarks":[{"path":"missing"}]})");spk::view::Result missing;
    check(!spk::view::process(gpu.get(),input,req,identity,nullptr,0,missing,error),"missing active watermark silently omitted");
    std::puts("Watermarks: alpha, zero/disabled bypass, before/after grade, stacking and missing-asset refusal passed.");return 0;
}catch(const std::exception&e){std::fprintf(stderr,"%s\n",e.what());return 1;}}
