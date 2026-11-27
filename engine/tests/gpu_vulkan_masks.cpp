#include "pipeline/local_masks.hpp"
#include "pipeline/view_process.hpp"
#include "gpu_vulkan_read.hpp"
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <memory>
#include <stdexcept>
namespace {
void check(bool b,const std::string& s){if(!b)throw std::runtime_error(s);}
spk::Json parse(const std::string& s){spk::Json j;std::string e;check(spk::Json::parse(s,j,e),e);return j;}
}
int main(int argc,char**argv){try{
 check(argc==2,"usage: masks resources");std::string e;
 std::unique_ptr<spk::gpu::Gpu> gpu(spk::gpu::Gpu::create_vulkan(std::string(argv[1])+"/vulkan",e));check(bool(gpu),e);
 const uint32_t w=129,h=63;std::vector<float> pixels(size_t(w)*h*3,.2f);
 spk::Image input;input.w=w;input.h=h;input.c=3;input.buf=gpu->upload(pixels.data(),pixels.size()*4,e);check(bool(input.buf),e);
 const auto frame=spk::masks::frame_for({},w,h);
 auto run=[&](const spk::Json& j,spk::masks::Frame f){spk::Image out;check(spk::masks::apply_scene(gpu.get(),input,j,f,out,e),e);std::vector<float> p;check(read_test_buffer(gpu.get(),out.buf,p,e),e);p.resize(pixels.size());return p;};
 auto full=parse(R"([{"invert":true,"parts":[],"deltas":{"exposure":1}}])");
 auto raised=run(full,frame);for(float p:raised)check(std::abs(p-.4)<1e-6,"full scene mask is not +1 EV");
 auto zero=full;zero.items()[0].set("opacity",spk::Json(0.));check(run(zero,frame)==pixels,"zero opacity changed pixels");
 auto off=full;off.items()[0].set("on",spk::Json(false));check(run(off,frame)==pixels,"hidden mask changed pixels");
 auto gradient=parse(R"([{"parts":[{"kind":"linear","join":"add","points":[{"x":0.25,"y":0},{"x":0.75,"y":0}]}],"deltas":{"exposure":1}}])");
 auto grad=run(gradient,frame);for(uint32_t y=0;y<h;++y)for(uint32_t x=0;x<w;++x){double k=std::clamp(((x+.5)/w-.25)/.5,0.,1.);check(std::abs(grad[(size_t(y)*w+x)*3]-.2*std::exp2(k))<2e-5,"linear mask differs from EV oracle");if(x<20)check(grad[(size_t(y)*w+x)*3]==.2f,"outside mask changed");}
 auto raster=parse(R"([{"parts":[{"kind":"raster","join":"add","points":[{"x":0,"y":0},{"x":1,"y":1}],"raster":{"width":2,"height":2,"values":[0,255,0,255]}}],"deltas":{"exposure":1}}])");
 auto rp=run(raster,frame);check(std::abs(rp[0]-.2)<1e-6&&std::abs(rp[(w-1)*3]-.4)<1e-6,"saved automatic raster bounds changed");
 check(std::abs(rp[(w/2)*3]-.2*std::exp2(.5))<2e-5,"automatic raster bilinear interpolation changed");
 auto fold=gradient;auto subtract=gradient.items()[0].at("parts").items()[0];subtract.set("join",spk::Json(std::string("subtract")));
 auto parts=fold.items()[0].at("parts");parts.push(subtract);fold.items()[0].set("parts",parts);auto folded=run(fold,frame);
 check(std::abs(folded[(w/2)*3]-.2*std::exp2(.25))<2e-5,"subtract must be m*(1-c)");
 auto framed=frame;spk::masks::set_gate(framed,parse(R"({"valid":true,"gates":[[0.25,0.25,0.75,0.25,0.75,0.75,0.25,0.75]]})"));
 const auto gate=run(full,framed);check(gate[0]==.2f&&std::abs(gate[(size_t(h/2)*w+w/2)*3]-.4)<1e-6,"mask touched rebate or missed gate");
 const auto identity=parse(R"({"source_color_space":"ProPhoto RGB","target_color_space":"ProPhoto RGB"})");
 spk::masks::GeometryCache geometry_cache;
 auto soft=gradient;soft.items()[0].set("feather",spk::Json(.035));
 spk::masks::Baked before,after,changed;
 check(spk::masks::bake(gpu.get(),soft,frame,before,e,&geometry_cache),e);
 soft.items()[0].set("amount",spk::Json(65.));
 check(spk::masks::bake(gpu.get(),soft,frame,after,e,&geometry_cache),e);
 check(before.planes.get()==after.planes.get() && before.controls.get()!=after.controls.get(),"tone edit rebaked the feathered selection");
 spk::Image retained;check(spk::masks::apply_scene_baked(gpu.get(),input,after,retained,e),e);
 std::vector<float> retained_pixels;check(read_test_buffer(gpu.get(),retained.buf,retained_pixels,e),e);
 retained_pixels.resize(pixels.size());check(retained_pixels==run(soft,frame),"cached mask changed pixels");
 soft.items()[0].set("feather",spk::Json(.07));
 check(spk::masks::bake(gpu.get(),soft,frame,changed,e,&geometry_cache),e);
 check(before.planes.get()!=changed.planes.get(),"feather edit reused stale geometry");
 spk::view::Request req;req.mask_frame=frame;req.rgba16=true;
 auto post=[&](const spk::Json& a){req.adjustments=a;spk::view::Result r;check(spk::view::process(gpu.get(),input,req,identity,nullptr,0,r,e),e);return r.pixels;};
 auto global=post(parse(R"({"exposure":1,"temperature":15,"contrast":20,"vibrance":10})"));
 auto local=parse(R"({"masks":[{"invert":true,"parts":[],"deltas":{"exposure":1,"temperature":15,"contrast":20,"vibrance":10}}]})");
 check(post(local)==global,"full post mask differs from global control offsets");
 auto split=local;auto layers=split.at("masks");layers.items()[0].set("opacity",spk::Json(.5));layers.push(layers.items()[0]);split.set("masks",layers);
 check(post(split)==global,"two half-opacity layers do not sum to one full layer");
 const auto baseline=post(parse("{}"));local.set("enabled",spk::Json(false));check(post(local)==baseline,"global grade bypass ignored for masks");
 spk::masks::Baked bad;check(!spk::masks::bake(gpu.get(),parse(R"([{"parts":[{"kind":"unknown","join":"add","points":[]}],"deltas":{}}])"),frame,bad,e),"unknown primitive silently accepted");
 std::puts("Masks: EV, identity, products, source/gate mapping, summed post offsets and refusals passed.");return 0;
}catch(const std::exception& e){std::fprintf(stderr,"%s\n",e.what());return 1;}}
