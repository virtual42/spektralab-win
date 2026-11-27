#include "view_process.hpp"
#include "projective.hpp"
#include "local_mask_data.hpp"
#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <stdexcept>

namespace spk::view {
namespace {
using Clock = std::chrono::steady_clock;
using gpu::Arg;
double ms(Clock::time_point t) { return std::chrono::duration<double,std::milli>(Clock::now()-t).count(); }
double number(const Json& o, const char* key, double fallback, double lo, double hi) {
    const auto& v=o.at(key);
    if(v.is_null()) return fallback;
    if(!v.is_number() || !std::isfinite(v.as_double()) || v.as_double()<lo || v.as_double()>hi)
        throw std::runtime_error(std::string("view: invalid ")+key);
    return v.as_double();
}
struct CropRect { double x,y,w,h; };
CropRect read_crop(const Json& geometry, double width, double height) {
    const auto& c=geometry.at("crop");
    CropRect r{number(c,"x",0,-.5,1),number(c,"y",0,-.5,1),
               number(c,"width",1,1e-9,1.415),number(c,"height",1,1e-9,1.415)};
    if (!projective::fits_crop(r.x,r.y,r.w,r.h,number(geometry,"angle",0,-45,45),
            number(geometry,"vertical",0,-30,30),number(geometry,"horizontal",0,-30,30),width,height))
        throw std::runtime_error("view: crop extends outside source");
    return r;
}
// A print with film borders can have different native dimensions on the next
// photograph. Re-resolve the two named Windows crop locks in that actual frame.
void resolve_crop_ratio(const Json& g,double w,double h,double& x,double& y,double& cw,double& ch){
    const auto aspect=g.at("aspect").as_string();double ratio=0;
    if(aspect=="cinema"||aspect=="cinemaPortrait")ratio=2.39;
    if(aspect=="custom"||aspect=="customPortrait"){
        const auto& pair=g.at("customAspect").items();if(pair.size()==2&&pair[1].as_double()>0)ratio=pair[0].as_double()/pair[1].as_double();
    }
    if(g.at("lockedRatio").as_double()>0||!std::isfinite(ratio)||ratio<=0)return;
    if(aspect=="cinemaPortrait"||aspect=="customPortrait")ratio=1/ratio;
    if(std::abs(w*cw-ratio*h*ch)<=std::max(1.,ratio)*.51)return;
    const double cx=x+cw/2,cy=y+ch/2,normalized=ratio*h/w;
    const double width=std::min(std::sqrt(cw*ch*normalized),std::min(1.,normalized));
    cw=width;ch=width/normalized;x=std::clamp(cx-cw/2,0.,std::max(0.,1.-cw));y=std::clamp(cy-ch/2,0.,std::max(0.,1.-ch));
}
bool composite_watermarks(gpu::Gpu* gpu, const Request& req, const char* stage, Image& image, std::string& error) {
    const auto& marks=req.adjustments.at("watermarks");
    if(marks.is_null())return true;
    if(!marks.is_array()||marks.items().size()>16)throw std::runtime_error("view: invalid watermark layers");
    for(const auto& mark:marks.items()) {
        if(!mark.is_object())throw std::runtime_error("view: invalid watermark layer");
        const auto place=mark.at("stage").is_null()?std::string("post"):mark.at("stage").as_string();
        if(place!="base"&&place!="post")throw std::runtime_error("view: invalid watermark stage");
        if(place!=stage||!mark.at("enabled").as_bool(true))continue;
        const auto found=req.watermark_images.find(mark.at("path").as_string());
        if(found==req.watermark_images.end())throw std::runtime_error("view: watermark image is unavailable");
        const auto& asset=*found->second;
        if(!asset.width||!asset.height||asset.rgba.size()!=size_t(asset.width)*asset.height*4)throw std::runtime_error("view: invalid watermark pixels");
        const double angle=number(mark,"rotation",0,-360,360)*3.14159265358979323846/180;
        const float p[]={float(image.w),float(image.h),float(asset.width),float(asset.height),
            float(number(mark,"x",.5,-1,2)),float(number(mark,"y",.5,-1,2)),float(number(mark,"scale",.25,.001,4)),
            float(number(mark,"opacity",1,0,1)),float(std::cos(angle)),float(std::sin(angle))};
        auto pixels=gpu->upload(asset.rgba.data(),asset.rgba.size()*sizeof(float),error);if(!pixels)return false;
        Image out;out.w=image.w;out.h=image.h;out.c=3;out.buf=gpu->alloc(image.bytes(),error);if(!out.buf)return false;
        if(!gpu->dispatch("spk_view_watermark",{Arg::buf(image.buf),Arg::buf(pixels),Arg::inline_bytes(p,10),Arg::buf(out.buf)},image.pixels(),error)||!gpu->flush(error))return false;
        image=std::move(out);
    }
    return true;
}
std::vector<std::array<double,2>> points(const Json& j) {
    if(j.is_null()) return {{0,0},{1,1}};
    const auto& a=j.at("points");
    if(!a.is_array() || a.items().size()<2 || a.items().size()>256) throw std::runtime_error("view: invalid curve points");
    std::vector<std::array<double,2>> p;
    for(const auto& q:a.items()) {
        if(!q.is_array()||q.items().size()!=2)throw std::runtime_error("view: invalid curve point");
        double x=q.items()[0].as_double(-1),y=q.items()[1].as_double(-1);
        if(!std::isfinite(x)||!std::isfinite(y)||x<0||x>1||y<0||y>1||(!p.empty()&&x<=p.back()[0]))
            throw std::runtime_error("view: curve points must increase within 0..1");
        p.push_back({x,y});
    }
    return p;
}
// Fritsch-Carlson, shared behaviour with CurveMath.swift/adjustments.ts.
double curve(const std::vector<std::array<double,2>>& p,double x) {
    size_t n=p.size(); if(x<=p.front()[0])return p.front()[1]; if(x>=p.back()[0])return p.back()[1];
    std::vector<double> d(n-1),m(n);
    for(size_t i=0;i+1<n;++i)d[i]=(p[i+1][1]-p[i][1])/std::max(p[i+1][0]-p[i][0],1e-6);
    m[0]=d[0];m[n-1]=d[n-2];
    for(size_t i=1;i+1<n;++i)m[i]=d[i-1]*d[i]<=0?0:(d[i-1]+d[i])/2;
    for(size_t i=0;i+1<n;++i)if(d[i]!=0){double a=m[i]/d[i],b=m[i+1]/d[i],s=a*a+b*b;if(s>9){double t=3/std::sqrt(s);m[i]=t*a*d[i];m[i+1]=t*b*d[i];}}
    size_t i=0;while(i<n-2&&x>p[i+1][0])++i;
    double h=std::max(p[i+1][0]-p[i][0],1e-6),t=(x-p[i][0])/h,t2=t*t,t3=t2*t;
    return std::clamp((2*t3-3*t2+1)*p[i][1]+(t3-2*t2+t)*h*m[i]+(-2*t3+3*t2)*p[i+1][1]+(t3-t2)*h*m[i+1],0.0,1.0);
}
Image allocate(gpu::Gpu* gpu,uint32_t w,uint32_t h,std::string& error) {
    Image out;out.w=w;out.h=h;out.c=3;out.buf=gpu->alloc(out.bytes(),error);return out;
}
bool resample(gpu::Gpu* gpu,Image& current,uint32_t w,uint32_t h,const float* geo,uint32_t turns,uint32_t flips,std::string& error,const projective::Matrix* perspective=nullptr) {
    Image next=allocate(gpu,w,h,error);if(!next.valid())return false;
    uint32_t meta[]={current.w,current.h,w,h,turns,flips};
    std::array<float,16> uniform{};std::copy_n(geo,7,uniform.begin());if(perspective)std::copy(perspective->begin(),perspective->end(),uniform.begin()+7);
    if(!gpu->dispatch(perspective?"spk_view_projective":"spk_view_geometry",{Arg::buf(current.buf),Arg::inline_bytes(uniform.data(),perspective?16:7),Arg::inline_bytes(meta,6),Arg::buf(next.buf)},next.pixels(),error)||!gpu->flush(error))return false;
    current=std::move(next);return true;
}
std::vector<float> floats(const Json& j,size_t n) {
    if(!j.is_array()||j.items().size()!=n)throw std::runtime_error("view: invalid output transform table");
    std::vector<float> v;v.reserve(n);for(const auto& x:j.items())v.push_back(float(x.as_double()));return v;
}
const Json& optional_object(const Json& parent,const char* key) {
    const Json& value=parent.at(key);
    if(parent.has(key)&&!value.is_object())throw std::runtime_error(std::string("view: invalid ")+key+" object");
    return value;
}
struct PixelWindow { uint32_t x,y,w,h; };
PixelWindow detail_window(const Request& req,uint32_t w,uint32_t h) {
    const auto& g=req.detail_grid;
    if(req.export_intent || req.proof_long_edge || req.long_edge || !g[0] || !g[1] ||
       g[2]>=g[4] || g[3]>=g[5] || g[4]>g[0] || g[5]>g[1])
        throw std::runtime_error("view: invalid native detail request");
    const auto column=[&](uint32_t index){return uint32_t(uint64_t(index)*w/g[0]);};
    const auto row=[&](uint32_t index){return uint32_t(uint64_t(index)*h/g[1]);};
    PixelWindow region{column(g[2]),row(g[3]),column(g[4])-column(g[2]),row(g[5])-row(g[3])};
    if(!region.w||!region.h)throw std::runtime_error("view: empty detail region");
    return region;
}
// Each finishing pass samples either the immediate detail kernel or the wider
// clarity/glow kernel. Successive masks operate on the preceding pass.
uint32_t finishing_halo(const Json& grade,double scale) {
    for(const char* key:{"clarity","dehaze","glow"})
        if(grade.at(key).as_double()!=0)return std::max(2u,uint32_t(std::ceil(10*scale)));
    for(const char* key:{"texture","sharpen","denoise","defringe","moire"})
        if(grade.at(key).as_double()!=0)return std::max(1u,uint32_t(std::ceil(scale)));
    return 0;
}
// Mac 2.4.1 CurveMath.swift: parameter curve precedes the point curve.
// An empty result is neutral, so old point tables keep their exact arithmetic.
std::vector<std::array<double,2>> parametric(const Json& p) {
    const double s[]={0,number(p,"shadowSplit",.25,.05,.85),number(p,"midtoneSplit",.5,.1,.9),number(p,"highlightSplit",.75,.15,.95),1};
    for(size_t i=1;i<5;++i)if(s[i]-s[i-1]<.05-1e-9)throw std::runtime_error("view: parametric splits need a 0.05 gap");
    const char* regions[]={"shadows","darks","lights","highlights"};
    double offsets[4]{}; bool active=false;
    for(size_t i=0;i<4;++i){double a=number(p,regions[i],0,-100,100);active|=a!=0;offsets[i]=a/100*(s[i+1]-s[i])/2;}
    if(!active)return {};
    std::vector<std::array<double,2>> out={{0,0}};
    for(size_t i=0;i<4;++i){double mid=(s[i]+s[i+1])/2;out.push_back({mid,mid+offsets[i]});if(i<3)out.push_back({s[i+1],s[i+1]+(offsets[i]+offsets[i+1])/2});}
    out.push_back({1,1});double floor=0;
    for(auto& q:out){q[1]=std::max(floor,std::clamp(q[1],0.,1.));floor=q[1];}
    return out;
}
}

bool process(gpu::Gpu* gpu,const Image& print,const Request& req,const Json& transform,
             const float* cmax,uint32_t cmax_count,Result& result,std::string& error,
             const gpu::BufferRef& di_lut,uint32_t di_lut_size,Image* device_output) {
    const auto started=Clock::now();
    try {
        if(!print.valid()||(print.c!=2&&print.c!=3)){error="view: expected device RGBA16 or encoded RGB float input";return false;}
        if(print.c==3&&di_lut){error="view: DI lookup requires packed negative codes";return false;}
        if(req.output_channels!=3&&req.output_channels!=4){error="view: output_channels must be 3 or 4";return false;}
        if(device_output&&(!req.rgba16||req.output_channels!=4||req.proof_long_edge)){error="view: device output requires RGBA16";return false;}
        if(!req.adjustments.is_object()||!req.geometry.is_object()){error="view: adjustments and geometry must be objects";return false;}
        const Json& a=req.adjustments;std::array<float,75> u{};
        u[0]=a.at("enabled").as_bool(true)?1.f:0.f;
        double t=number(a,"temperature",0,-100,100)/100,g=number(a,"tint",0,-100,100)/100;
        u[1]=float(1+.18*t);u[2]=float(1-.12*g);u[3]=float(1-.18*t);
        u[4]=float(std::pow(2.,number(a,"exposure",0,-20,20)));
        const char* scalars[]={"contrast","brightness","saturation","highlights","shadows","blackPoint","whitePoint"};
        for(size_t i=0;i<7;++i)u[5+i]=float(number(a,scalars[i],0,-100,100)/100);
        u[7]+=1;u[12]=.3857f;
        u[13]=float(number(a.at("vignette"),"amount",0,-100,100)/100);
        u[14]=float(number(a.at("vignette"),"midpoint",50,0,100)/100);
        const Json& advanced=a.at("grade");
        const char* extra[]={"blend","balance","curveSat","roundness","feather","protect"};
        for(size_t i=0;i<6;++i)u[69+i]=float(number(advanced,extra[i],0,-100,100)/100);
        constexpr double pi=3.14159265358979323846;
        u[32]=float(number(a,"vibrance",0,-100,100)/100);
        const Json& hsl=optional_object(a,"hsl");
        const char* bands[]={"red","orange","yellow","green","aqua","blue","purple","magenta"};
        for(size_t i=0;i<8;++i){const Json& band=optional_object(hsl,bands[i]);
            u[36+i]=float(number(band,"hue",0,-100,100)*pi/600);
            u[44+i]=float(number(band,"saturation",0,-100,100)/100);
            u[52+i]=float(number(band,"luminance",0,-100,100)/100);
            if(u[36+i]!=0||u[44+i]!=0||u[52+i]!=0)u[33]=1;
        }
        const Json& mixer=optional_object(a,"channelMixer");const char* rgb[]={"red","green","blue"};
        for(size_t i=0;i<3;++i){const Json& row=optional_object(mixer,rgb[i]);for(size_t j=0;j<3;++j){
            double offset=number(row,rgb[j],0,-100,100)/100;u[60+i*3+j]=float(offset+(i==j?1:0));if(offset!=0)u[34]=1;
        }}
        const Json& curve_set=optional_object(a,"curves"),pc=optional_object(curve_set,"parametric");
        std::array<float,1280> table{};const char* channels[]={"rgb","luma","red","green","blue"};
        for(size_t row=0;row<5;++row){auto p=points(curve_set.at(channels[row]));auto param=parametric(optional_object(pc,channels[row]));
            if(!param.empty()||p.size()!=2||p[0]!=std::array<double,2>{0,0}||p[1]!=std::array<double,2>{1,1})u[15]=1;
            for(size_t x=0;x<256;++x){double v=double(x)/255;table[row*256+x]=float(curve(p,param.empty()?v:curve(param,v)));}
        }
        const Json& geom=req.geometry;
        auto [x,y,cw,ch]=read_crop(geom,print.w,print.h);
        resolve_crop_ratio(geom,print.w,print.h,x,y,cw,ch);
        double angle=number(geom,"angle",0,-45,45)*pi/180;
        const double vertical=number(geom,"vertical",0,-30,30),horizontal=number(geom,"horizontal",0,-30,30);
        const auto perspective=projective::keystone(vertical,horizontal,print.w,print.h);
        int tr=int(number(geom,"quarterTurns",0,-1000,1000));uint32_t turns=uint32_t((tr%4+4)%4),flips=(geom.at("flipH").as_bool()?1u:0u)|(geom.at("flipV").as_bool()?2u:0u);
        uint32_t w=std::max(1u,uint32_t(std::lround(cw*print.w))),h=std::max(1u,uint32_t(std::lround(ch*print.h)));
        if(turns%2)std::swap(w,h);
        masks::Baked local;
        if(u[0]!=0&&!masks::bake(gpu,a.at("masks"),req.mask_frame,local,error,req.mask_cache))return false;
        const bool geometry=vertical!=0||horizontal!=0||x!=0||y!=0||cw!=1||ch!=1||angle!=0||turns!=0||flips!=0;
        const bool marks=std::any_of(a.at("watermarks").items().begin(),a.at("watermarks").items().end(),
            [](const Json& mark){return mark.at("enabled").as_bool(true);});
        PixelWindow window{0,0,print.w,print.h};
        if(req.detail_grid[0] && !geometry && !geom.has("printCrop") && !marks && !(di_lut&&local.count)){
            const auto region=detail_window(req,w,h);
            uint64_t halo=0;
            if(u[0]){
                const double scale=double(std::max(w,h))/1500.;
                halo=finishing_halo(advanced,scale);
                for(const auto& mask:a.at("masks").items())
                    if(masks::active(mask))halo+=finishing_halo(mask.at("grade"),scale);
            }
            window.x=region.x-uint32_t(std::min<uint64_t>(region.x,halo));
            window.y=region.y-uint32_t(std::min<uint64_t>(region.y,halo));
            window.w=uint32_t(std::min<uint64_t>(w,region.x+region.w+halo))-window.x;
            window.h=uint32_t(std::min<uint64_t>(h,region.y+region.h+halo))-window.y;
        }
        // All request validation precedes any GPU operation.
        auto grade=[&](const Image& input, bool neutral, bool use_di, Image& out)->bool {
            out=allocate(gpu,window.w,window.h,error);if(!out.valid())return false;
            auto uniforms=u;if(neutral)uniforms[0]=0;
            auto curves=gpu->upload(table.data(),sizeof(table),error);if(!curves)return false;
            uint32_t gm[]={uint32_t(out.pixels()),input.w,input.h,use_di?di_lut_size:0,window.x,window.y,window.w};
            std::vector<Arg> args={Arg::buf(input.buf),Arg::inline_bytes(uniforms.data(),uniforms.size()),Arg::buf(curves),Arg::inline_bytes(gm,7),Arg::buf(out.buf)};
            if(use_di)args.push_back(Arg::buf(di_lut));
            if(!neutral&&local.count&&!use_di){args.push_back(Arg::buf(local.planes));args.push_back(Arg::buf(local.controls));}
            const char* kernel=use_di?"spk_view_grade_di":input.c==3?"spk_view_grade_float":"spk_view_grade";
            if(!neutral&&local.count&&!use_di)kernel=input.c==3?"spk_view_grade_local_float":"spk_view_grade_local";
            return gpu->dispatch(kernel,args,out.pixels(),error)&&gpu->flush(error);
        };
        bool base_marks=false;
        for(const auto& mark:a.at("watermarks").items())if(mark.at("enabled").as_bool(true)&&mark.at("stage").as_string()=="base")base_marks=true;
        Image input=print,current;
        const bool unpack=base_marks||(di_lut&&local.count);
        if(unpack) {
            if(!grade(print,true,bool(di_lut),input)||!composite_watermarks(gpu,req,"base",input,error))return false;
        }
        if(!grade(input,false,bool(di_lut)&&!unpack,current))return false;
        // Global and per-selection finishing passes consume the same source-space
        // planes as the main grade, before crop, proof conversion and export.
        auto finish=[&](const Json& grade,uint32_t layer,double strength)->bool {
            const auto& balance=a.at("colorBalance");
            if(!grade.is_object() && (layer || !balance.is_object()))return true;
            // The first 296 floats are the original finishing controls and point curve.
            constexpr size_t swatch_offset=302, swatch_stride=11, max_swatches=8;
            constexpr size_t master=swatch_offset+swatch_stride*max_swatches;
            constexpr size_t channel_curves=master+4;
            std::array<float,channel_curves+3*256> p{};
            p[296]=float(strength);
            p[297]=float(number(grade,"localHue",0,-180,180)/360.);
            const char* luminance_keys[]={"shadowLum","middleLum","lightLum"};
            for(size_t i=0;i<3;++i)p[298+i]=float(number(grade,luminance_keys[i],0,-100,100)/100.);
            const auto& samples=grade.at("swatches");
            if(!samples.is_null()&&(!samples.is_array()||samples.items().size()>max_swatches))throw std::runtime_error("view: invalid point colors");
            bool point_active=false;
            for(const auto& sample:samples.items()){
                const auto& rgb=sample.at("rgb").items();const auto& widths=sample.at("widths").items();
                if(rgb.size()!=3||widths.size()!=3)throw std::runtime_error("view: invalid point color channels");
                size_t start=swatch_offset+size_t(p[301]++)*swatch_stride;
                for(size_t c=0;c<3;++c){
                    if(!rgb[c].is_number()||!widths[c].is_number())throw std::runtime_error("view: invalid point color range");
                    p[start+c]=float(std::clamp(rgb[c].as_double(),0.,1.));
                    p[start+4+c]=float(std::clamp(widths[c].as_double(),.02,2.));
                }
                p[start+3]=float(number(sample,"range",.18,.01,1));
                const char* shifts[]={"hue","saturation","luminance"};
                for(size_t c=0;c<3;++c){p[start+7+c]=float(number(sample,shifts[c],0,-100,100)/100.);point_active|=p[start+7+c]!=0;}

            }
            const char* detail[]={"texture","clarity","dehaze","sharpen","denoise","defringe","moire","glow","grain","colorize"};
            for(size_t k=0;k<10;++k)p[k]=float(number(grade,detail[k],0,-100,100)/100.);
            const auto& swatch=grade.at("sample").items();
            if(samples.is_null()&&swatch.size()==3){
                for(size_t k=0;k<3;++k)p[10+k]=float(std::clamp(swatch[k].as_double(),0.,1.));
                if(p[301]==0.f){
                    p[301]=1.f;
                    for(size_t k=0;k<3;++k){p[302+k]=p[10+k];p[306+k]=1.f;}
                    p[305]=float(number(grade,"tolerance",.18,.01,1));
                    const char* shifts[]={"pointHue","pointSat","pointLight"};
                    for(size_t k=0;k<3;++k){p[309+k]=float(number(grade,shifts[k],0,-100,100)/100.);point_active|=p[309+k]!=0;}
                }
            }
            p[17]=grade.at("monochrome").as_bool()?1.f:0.f;
            if(p[17]&&grade.at("mix").items().size()==8)for(size_t k=0;k<8;++k)p[18+k]=float(std::clamp(grade.at("mix").items()[k].as_double()/100.,-1.,1.));
            const char* local_curve[]={"curveShadows","curveMiddle","curveLights","shadowHue","shadowSat","middleHue","middleSat","lightHue","lightSat"};
            for(size_t k=0;k<9;++k)p[26+k]=float(number(grade,local_curve[k],0,-100,360)/(k==3||k==5||k==7?360.:100.));
            if(!layer && balance.is_object()){
                const char* names[]={"shadows","midtones","highlights","master"};
                for(size_t i=0;i<4;++i){
                    const Json& zone=balance.at(names[i]);
                    size_t start=i==3?master:29+2*i;
                    p[start]=float(number(zone,"hue",0,-360,360)/360);
                    p[start+1]=float(number(zone,"saturation",0,-1,1));
                    p[i==3?master+2:298+i]=float(number(zone,"luminance",0,-1,1));
                }
            }
            bool active=p[master+1]!=0 || p[master+2]!=0 || point_active||p[297]!=0||p[298]!=0||p[299]!=0||p[300]!=0||p[17]!=0||p[13]!=0||p[14]!=0||p[15]!=0;
            for(size_t k=0;k<10;++k)active|=p[k]!=0;
            for(size_t k:{26u,27u,28u,30u,32u,34u})active|=p[k]!=0;
            p[39]=float(number(grade,"curveSat",0,-100,100)/100.);
            if(grade.at("curve").is_object()){auto pts=points(grade.at("curve"));if(std::any_of(pts.begin(),pts.end(),[](auto q){return q[0]!=q[1];})){active=true;p[38]=1;p[39]=float(number(grade,"curveSat",0,-100,100)/100.);for(int j=0;j<256;++j)p[40+j]=float(curve(pts,j/255.));}}
            const char* channel_names[]={"red","green","blue"};
            for(size_t c=0;c<3;++c){
                auto knots=points(grade.at("channelCurves").at(channel_names[c]));
                if(std::any_of(knots.begin(),knots.end(),[](auto q){return q[0]!=q[1];})){
                    p[master+3]=1;active=true;
                }
                for(size_t j=0;j<256;++j)p[channel_curves+c*256+j]=float(curve(knots,j/255.));
            }
            if(!active)return true;
            p[16]=float(number(grade,"tolerance",.18,.01,1));
            p[35]=float(number(grade,"blend",50,-100,100)/100.);p[36]=float(number(grade,"balance",0,-100,100)/100.);p[37]=float(number(grade,"colorizeHue",0,0,360)/360.);
            Image out=allocate(gpu,current.w,current.h,error);if(!out.valid())return false;
            const uint32_t meta[]={current.w,current.h,layer,req.mask_frame.width,req.mask_frame.height,window.x,window.y,print.w,print.h};
            auto params=gpu->upload(p.data(),sizeof(p),error);if(!params)return false;
            if(!gpu->dispatch("spk_photo_grade",{Arg::buf(current.buf),Arg::buf(params),Arg::inline_bytes(meta,9),Arg::buf(layer?local.planes:params),Arg::buf(layer?local.controls:params),Arg::buf(out.buf)},current.pixels(),error)||!gpu->flush(error))return false;
            current=std::move(out);return true;
        };
        if(u[0]){
            if(!finish(advanced,0,1))return false;uint32_t layer=0;
            for(const auto& mask:a.at("masks").items())if(masks::active(mask)&&!finish(mask.at("grade"),++layer,number(mask,"amount",100,0,200)/100.))return false;
        }
        if(geometry){float p[]={float(x+cw/2),float(y+ch/2),float(cw),float(ch),float(std::cos(angle)),float(std::sin(angle)),float(print.h)/print.w};
            if(!resample(gpu,current,w,h,p,turns,flips,error,(vertical||horizontal)?&perspective:nullptr))return false;}
        if(geom.has("printCrop")) {
            const auto& post=geom.at("printCrop");if(!post.is_object()||post.has("printCrop"))throw std::runtime_error("view: invalid final crop");
            auto [x2,y2,w2,h2]=read_crop(post,w,h);
            resolve_crop_ratio(post,w,h,x2,y2,w2,h2);
            const double a2=number(post,"angle",0,-45,45)*pi/180,v2=number(post,"vertical",0,-30,30),horiz2=number(post,"horizontal",0,-30,30);
            const int tr2=int(number(post,"quarterTurns",0,-1000,1000));const uint32_t t2=(tr2%4+4)%4,f2=(post.at("flipH").as_bool()?1u:0u)|(post.at("flipV").as_bool()?2u:0u);
            uint32_t ow=std::max(1u,uint32_t(std::lround(w*w2))),oh=std::max(1u,uint32_t(std::lround(h*h2)));if(t2%2)std::swap(ow,oh);
            if(x2||y2||w2!=1||h2!=1||a2||t2||f2||v2||horiz2){
                const float p2[]={float(x2+w2/2),float(y2+h2/2),float(w2),float(h2),float(std::cos(a2)),float(std::sin(a2)),float(h)/w};
                const auto k2=projective::keystone(v2,horiz2,w,h);
                if(!resample(gpu,current,ow,oh,p2,t2,f2,error,(v2||horiz2)?&k2:nullptr))return false;w=ow;h=oh;
            }
        }
        if(!composite_watermarks(gpu,req,"post",current,error))return false;
        if (req.detail_grid[0]) {
            const auto region=detail_window(req,w,h);
            result.detail_width=w;result.detail_height=h;
            w=region.w;h=region.h;
            if(current.w!=w || current.h!=h){
                Image cut=allocate(gpu,w,h,error);if(!cut.valid())return false;
                const uint32_t meta[]={current.w,current.h,w,h,0,4,region.x-window.x,region.y-window.y,3};const float unused=0;
                if(!gpu->dispatch("spk_view_geometry",{Arg::buf(current.buf),Arg::inline_bytes(&unused,1),Arg::inline_bytes(meta,9),Arg::buf(cut.buf)},cut.pixels(),error)||!gpu->flush(error))return false;
                current=std::move(cut);
            }
        }
        uint32_t edge=std::max(w,h);
        double resize_scale=req.megapixels>0?std::sqrt(req.megapixels*1e6/(double(w)*h)):req.short_edge?double(req.short_edge)/std::min(w,h):req.long_edge?double(req.long_edge)/edge:1.;
        if(resize_scale<1){double s=resize_scale;w=std::max(1u,uint32_t(std::lround(w*s)));h=std::max(1u,uint32_t(std::lround(h*s)));
            const float p[]={.5f,.5f,1,1,1,0,float(current.h)/current.w};
            if(!resample(gpu,current,w,h,p,0,0,error))return false;}
        auto stats=gpu->alloc_zeroed(12,error);if(!stats)return false;
        uint32_t encode_mode=4;
        auto convert=[&](const Json& transform,bool compress)->bool {
        const bool identity=transform.at("source_color_space").as_string()==transform.at("target_color_space").as_string();
        encode_mode=4;
        if(!identity||(compress&&transform.at("gamut_compress").at("algorithm").as_string()=="cam16ucs")){
            Image next=allocate(gpu,w,h,error);if(!next.valid())return false;
            uint32_t dm[]={uint32_t(current.elements()),uint32_t(transform.at("source_cctf_mode").as_int())};
            if(!gpu->dispatch("spk_cctf_decode",{Arg::buf(current.buf),Arg::inline_bytes(dm,2),Arg::buf(next.buf)},current.elements(),error)||!gpu->flush(error))return false;
            current=std::move(next);next=allocate(gpu,w,h,error);if(!next.valid())return false;
            auto row=floats(transform.at("matrix"),9);std::array<float,9> transpose{};
            for(size_t r=0;r<3;++r)for(size_t c=0;c<3;++c)transpose[r*3+c]=row[c*3+r];
            uint32_t count=uint32_t(current.pixels());
            if(!gpu->dispatch("spk_matmul3",{Arg::buf(current.buf),Arg::inline_bytes(transpose.data(),9),Arg::inline_bytes(&count,1),Arg::buf(next.buf)},count,error)||!gpu->flush(error))return false;
            current=std::move(next);
            const Json& gc=transform.at("gamut_compress");
            if(compress&&gc.at("algorithm").as_string()=="cam16ucs"){
                uint32_t rows=uint32_t(gc.at("cmax_rows").as_int()),cols=uint32_t(gc.at("cmax_cols").as_int());
                if(!cmax||uint64_t(rows)*cols!=cmax_count||rows<2||cols<2){error="view: invalid C_max table";return false;}
                auto mx=floats(gc.at("m_to_xyz"),9),mr=floats(gc.at("m_to_rgb"),9),k=floats(gc.at("k"),22);
                auto cb=gpu->upload(cmax,size_t(cmax_count)*4,error);if(!cb)return false;
                uint32_t meta[]={count,rows,cols,gc.at("lightness_compression_active").as_bool()?1u:0u};
                next=allocate(gpu,w,h,error);if(!next.valid())return false;
                std::vector<Arg> args={Arg::buf(current.buf),Arg::inline_bytes(mx.data(),9),Arg::inline_bytes(mr.data(),9),Arg::buf(cb),Arg::inline_bytes(k.data(),22),Arg::inline_bytes(meta,4),Arg::buf(next.buf)};
                if(req.proof_long_edge)args.push_back(Arg::buf(stats));
                if(!gpu->dispatch(req.proof_long_edge?"spk_view_cam16":"spk_cam16ucs_compress",args,count,error)||!gpu->flush(error))return false;
                current=std::move(next);
            }
            encode_mode=uint32_t(transform.at("target_cctf_mode").as_int());
            if(encode_mode>3){error="view: unsupported target transfer function";return false;}
        }
        return true;
        };
        auto warning=gpu->alloc_zeroed(!req.gamut_check.empty()?size_t(w)*h*4:4,error);if(!warning)return false;
        if(!req.gamut_check.empty()){
            auto matrix=floats(transform.at("gamut_check").at("matrix"),9);uint32_t count=w*h;
            if(!gpu->dispatch("spk_view_gamut",{Arg::buf(current.buf),Arg::inline_bytes(matrix.data(),9),Arg::inline_bytes(&count,1),Arg::buf(warning)},count,error)||!gpu->flush(error))return false;
        }
        if(!convert(transform,req.export_intent))return false;
        if(!req.gamut_check.empty()){
            uint32_t meta[]={w*h,w};
            if(!gpu->dispatch("spk_view_gamut_overlay",{Arg::buf(current.buf),Arg::buf(warning),Arg::inline_bytes(meta,2)},size_t(w)*h,error)||!gpu->flush(error))return false;
        }
        warning.reset();
        result.file_width=w;result.file_height=h;
        uint32_t output_channels=req.output_channels,bits=req.rgba16?16u:8u;
        if(req.proof_long_edge){
            if(!req.export_intent||!transform.at("proof").is_object()){error="view: missing proof display transform";return false;}
            uint32_t qm[]={w*h,encode_mode,bits,0,1};
            if(!gpu->dispatch("spk_view_pack",{Arg::buf(current.buf),Arg::inline_bytes(qm,5),Arg::buf(current.buf),Arg::buf(stats)},current.pixels(),error)||!gpu->flush(error))return false;
            if(req.proof_long_edge<std::max(w,h)){
                double scale=double(req.proof_long_edge)/std::max(w,h);
                w=std::max(1u,uint32_t(std::lround(w*scale)));h=std::max(1u,uint32_t(std::lround(h*scale)));
                const float p[]={.5f,.5f,1,1,1,0,float(current.h)/current.w};
                if(!resample(gpu,current,w,h,p,0,0,error))return false;
            }
            if(!convert(transform.at("proof"),false))return false;
            uint32_t counts[3]{};
            if(!gpu->read(stats.get(),0,counts,sizeof(counts),error))return false;
            result.moved_pixels=counts[0];result.clipped_pixels=counts[1];result.outside_pixels=counts[2];
            output_channels=4;bits=8;
        }
        const size_t bytes=size_t(w)*h*output_channels*(bits/8);
        // Vulkan storage writes and buffer copies operate on complete words.
        // RGB8/RGB16 can have a partial final word; only its live bytes escape.
        const size_t padded_bytes=(bytes+3)&~size_t(3);
        auto packed=gpu->alloc(padded_bytes,error);if(!packed)return false;
        uint32_t pm[]={w*h,encode_mode,bits,output_channels,0};
        const size_t jobs=output_channels==3?padded_bytes/4:size_t(w)*h;
        if(!gpu->dispatch("spk_view_pack",{Arg::buf(current.buf),Arg::inline_bytes(pm,5),Arg::buf(packed),Arg::buf(stats)},jobs,error)||!gpu->flush(error))return false;
        // Only the packed result is needed from here. Drop the final float
        // plane before allocating its CPU output; the pool may reuse it, while
        // device_output keeps ownership of packed without a readback.
        const size_t finished_float_bytes=current.bytes();
        current={};stats.reset();
        result.post_ms=ms(started);
        result.width=w;result.height=h;result.source_width=print.w;result.source_height=print.h;
        if(device_output){device_output->w=w;device_output->h=h;device_output->c=2;device_output->buf=std::move(packed);return true;}
        // A large CPU readback should not overlap the now-idle float planes.
        // Keep packed (and every other live/cache handle) while returning the
        // unused scratch. Small previews retain their normal warm pool.
        if(!gpu->trim_idle_for_phase(finished_float_bytes,0,error))return false;
        result.post_ms=ms(started);
        auto read=Clock::now();result.pixels.resize(padded_bytes);
        if(!gpu->read(packed.get(),0,result.pixels.data(),padded_bytes,error))return false;
        result.pixels.resize(bytes);
        result.readback_ms=ms(read);result.width=w;result.height=h;result.source_width=print.w;result.source_height=print.h;
        return true;
    }catch(const std::exception& e){error=e.what();return false;}
}
}
