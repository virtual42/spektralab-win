#include "local_masks.hpp"
#include "local_mask_data.hpp"
#include "projective.hpp"
#include "scene_white.hpp"
#include "blur.hpp"
#include <algorithm>
#include <map>
#include <cstring>
#include <limits>
#include <cmath>
#include <stdexcept>

namespace spk::masks {
Frame frame_for(const GeometryParams& g,uint32_t w,uint32_t h) {
    Frame frame;frame.width=std::max(w,1u);frame.height=std::max(h,1u);
    auto point=[&](double x,double y){
        if(g.flip_h)x=1-x;if(g.flip_v)y=1-y;
        const int t=((g.quarter_turns%4)+4)%4;const double a=x,b=y;
        if(t==1){x=b;y=1-a;}else if(t==2){x=1-a;y=1-b;}else if(t==3){x=1-b;y=a;}
        const double px=(x-.5)*g.crop_w,py=(y-.5)*g.crop_h*frame.height/frame.width,r=g.rotation_deg*3.14159265358979323846/180;
        return std::array<double,2>{g.crop_x+g.crop_w/2+px*std::cos(r)-py*std::sin(r),g.crop_y+g.crop_h/2+(px*std::sin(r)+py*std::cos(r))*frame.width/frame.height};
    };
    const auto o=point(0,0),x=point(1,0),y=point(0,1);
    frame.source={float(x[0]-o[0]),float(y[0]-o[0]),float(o[0]),float(x[1]-o[1]),float(y[1]-o[1]),float(o[1]),0,0,1};
    if(g.vertical||g.horizontal){projective::Matrix a;std::copy(frame.source.begin(),frame.source.end(),a.begin());auto m=projective::multiply(projective::keystone(g.vertical,g.horizontal,w,h),a);std::copy(m.begin(),m.end(),frame.source.begin());}
    return frame;
}
void set_gate(Frame& f,const Json& j) {
    if(j.at("valid").as_bool()&&j.at("gates").items().size()==2){
        double x0=1,y0=1,x1=0,y1=0;
        for(const auto& gate:j.at("gates").items())for(size_t i=0;i+1<gate.items().size();i+=2){x0=std::min(x0,gate.items()[i].as_double());x1=std::max(x1,gate.items()[i].as_double());y0=std::min(y0,gate.items()[i+1].as_double());y1=std::max(y1,gate.items()[i+1].as_double());}
        Json combined=j,rect=Json::array(),gates=Json::array();for(double v:{x0,y0,x1,y0,x1,y1,x0,y1})rect.push(Json(v));gates.push(rect);combined.set("gates",gates);set_gate(f,combined);return;
    }
    if(!j.at("valid").as_bool()||j.at("gates").items().size()!=1)return;
    const auto& a=j.at("gates").items()[0].items();if(a.size()!=8)return;
    double ox=a[0].as_double(),oy=a[1].as_double(),ax=a[2].as_double()-ox,ay=a[3].as_double()-oy,bx=a[6].as_double()-ox,by=a[7].as_double()-oy;
    // Upright negative: source x runs opposite the gate's across-axis.
    if(j.at("vertical").as_bool()){ox=a[6].as_double();oy=a[7].as_double();double x=ax,y=ay;ax=-bx;ay=-by;bx=x;by=y;}
    double det=ax*by-ay*bx;if(std::abs(det)<1e-10)return;
    f.gate={float(by/det),float(-bx/det),float((bx*oy-by*ox)/det),float(-ay/det),float(ax/det),float((ay*ox-ax*oy)/det),0,0,1};
}
bool bake(gpu::Gpu* gpu,const Json& layers,const Frame& frame,Baked& out,std::string& error,GeometryCache* cache) {
    if(layers.is_null())return true;if(!validate(layers,error))return false;
    try {
        std::vector<const Json*> live;
        for(const auto& mask:layers.items())if(active(mask))live.push_back(&mask);
        if(live.empty())return true;
        out.w=frame.width;out.h=frame.height;out.count=uint32_t(live.size());
        std::vector<float> controls={float(out.count),float(out.w),float(out.h)};
        controls.insert(controls.end(),frame.source.begin(),frame.source.end());
        controls.insert(controls.end(),frame.gate.begin(),frame.gate.end());
        // Each layer references an immutable primitive stream. Identical geometry is shared.
        // Unfeathered brushes and gradients are evaluated at the actual output sample.
        std::vector<GeometryCache::Shape> shapes;
        size_t key_bytes=0;
        for(const auto* layer:live){
            shapes.emplace_back(primitives(*layer),num(*layer,"feather",0,0,.2));
            key_bytes+=shapes.back().first.size()*sizeof(float);
        }
        const bool hit=cache && cache->planes && cache->width==out.w && cache->height==out.h && cache->shapes==shapes;
        if(cache && !hit)*cache={};
        std::vector<float> atlas(hit?0:2*live.size());
        std::map<GeometryCache::Shape,std::pair<uint32_t,uint32_t>> spans;
        for(size_t layer=0;layer<live.size();++layer){
            const auto& m=*live[layer];
            controls.push_back(float(num(m,"opacity",1,0,1)));controls.push_back(m.at("invert").as_bool()?1.f:0.f);
            const double strength = num(m,"amount",100,0,200) / 100.;
            for(size_t i=0;i<11;++i)controls.push_back(float(strength*num(m.at("deltas"),keys[i],0,i==0?-8:-100,i==0?8:100)));
            for(double gain:scene_white_gain(num(m.at("deltas"),"temperature",0,-100,100),num(m.at("deltas"),"tint",0,-100,100)))controls.push_back(float(strength*std::log(gain)));
            if(hit)continue;
            const auto& key=shapes[layer];
            auto saved=spans.find(key);
            if(saved==spans.end()){
                auto data=key.first;
                const double feather=key.second;
                if(feather>0&&!data.empty()){
                    // Sample the smooth field at four or more pixels per feather radius.
                    const double edge=std::min(double(std::max(out.w,out.h)),std::clamp(4./feather,512.,4096.));
                    const double scale=edge/std::max(out.w,out.h);
                    Image plane;plane.w=std::max(1u,uint32_t(std::lround(out.w*scale)));
                    plane.h=std::max(1u,uint32_t(std::lround(out.h*scale)));plane.c=3;
                    plane.buf=gpu->alloc(plane.bytes(),error);
                    auto input=gpu->upload(data.data(),data.size()*sizeof(float),error);
                    const float params[]={float(plane.w),float(plane.h),float(data.size())};
                    if(!input||!plane.buf||!gpu->dispatch("spk_mask_bake",{gpu::Arg::buf(input),gpu::Arg::inline_bytes(params,3),gpu::Arg::buf(plane.buf)},plane.pixels(),error)||!gpu->flush(error))return false;
                    const double sigma[]={edge*feather,edge*feather,edge*feather};
                    Image blurred;if(!Blur(gpu).gaussian(plane,sigma,blurred,error)||!gpu->flush(error))return false;
                    std::vector<float> rgb(blurred.elements());
                    if(!gpu->read(blurred.buf.get(),0,rgb.data(),blurred.bytes(),error))return false;
                    data={3,0,2,float(plane.w),float(plane.h),1,0,0,1,1};
                    for(size_t i=0;i<rgb.size();i+=3)data.push_back(rgb[i]);
                }
                if(data.size()>std::numeric_limits<uint32_t>::max()-atlas.size())throw std::runtime_error("local mask: insufficient addressable storage");
                const uint32_t first=uint32_t(atlas.size());atlas.insert(atlas.end(),data.begin(),data.end());
                saved=spans.emplace(key,std::make_pair(first,uint32_t(atlas.size()))).first;
            }
            std::memcpy(&atlas[2*layer],&saved->second.first,sizeof(uint32_t));
            std::memcpy(&atlas[2*layer+1],&saved->second.second,sizeof(uint32_t));
        }
        const size_t bytes=atlas.size()*sizeof(float);
        if(hit)out.planes=cache->planes;
        else if(cache && key_bytes+bytes <= (64u<<20)){
            out.planes=gpu->upload_persistent(atlas.data(),bytes,error);
            if(out.planes)*cache={std::move(shapes),out.w,out.h,out.planes};
        }else out.planes=gpu->upload(atlas.data(),bytes,error);
        if(!out.planes)return false;
        for(const auto* item:live){const auto& mask=*item;float amount=float(std::min(1.,num(mask.at("grade"),"inputNoise",0,0,100)*num(mask,"amount",100,0,200)/10000.));out.noise|=amount!=0;controls.push_back(amount);}
        out.controls=gpu->upload(controls.data(),controls.size()*4,error);return bool(out.controls);
    }catch(const std::exception& e){error=e.what();return false;}
}
bool apply_scene(gpu::Gpu* gpu,const Image& in,const Json& layers,const Frame& frame,Image& out,std::string& error,GeometryCache* cache) {
    Baked b;if(!bake(gpu,layers,frame,b,error,cache))return false;if(!b.count){out=in;return true;}
    Image source;if(!denoise(gpu,in,b,source,error))return false;return apply_scene_baked(gpu,source,b,out,error);
}
bool denoise(gpu::Gpu* gpu,const Image& in,const Baked& b,Image& out,std::string& error){
    if(!b.noise){out=in;return true;}out=in;out.buf=gpu->alloc(in.bytes(),error);if(!out.buf)return false;
    uint32_t size[]={in.w,in.h};
    return gpu->dispatch("spk_mask_noise",{gpu::Arg::buf(in.buf),gpu::Arg::buf(b.planes),gpu::Arg::buf(b.controls),gpu::Arg::inline_bytes(size,2),gpu::Arg::buf(out.buf)},in.pixels(),error)&&gpu->flush(error);
}
bool apply_scene_baked(gpu::Gpu* gpu,const Image& in,const Baked& b,Image& out,std::string& error,uint32_t frame_height,uint32_t row0) {
    if(!b.count){out=in;return true;}
    out.w=in.w;out.h=in.h;out.c=3;out.buf=gpu->alloc(in.bytes(),error);if(!out.buf)return false;
    const uint32_t m[]={in.w,in.h,frame_height?frame_height:in.h,row0};
    return gpu->dispatch("spk_scene_masks",{gpu::Arg::buf(in.buf),gpu::Arg::buf(b.planes),gpu::Arg::buf(b.controls),gpu::Arg::inline_bytes(m,4),gpu::Arg::buf(out.buf)},in.pixels(),error)&&gpu->flush(error);
}
}
