#pragma once
#include "json.hpp"
#include <cmath>
#include <string>
#include <vector>
#include <stdexcept>
namespace spk::masks {
inline double num(const Json& j,const char* key,double def,double lo,double hi) {
    const auto& v=j.at(key);if(v.is_null())return def;
    if(!v.is_number()||!std::isfinite(v.as_double())||v.as_double()<lo||v.as_double()>hi)
        throw std::runtime_error(std::string("local mask: invalid ")+key);
    return v.as_double();
}
inline constexpr const char* keys[]={"exposure","contrast","brightness","highlights","shadows","blackPoint","whitePoint","saturation","vibrance","temperature","tint"};
inline bool active(const Json& m) {
    if(!m.at("on").as_bool(true)||num(m,"opacity",1,0,1)==0||num(m,"amount",100,0,200)==0)return false;
    for(auto key:keys)if(m.at("deltas").at(key).as_double()!=0)return true;
    if(m.at("grade").is_object()&&!m.at("grade").fields().empty())return true;
    return false;
}
inline void append_raster(const Json& raster, size_t pixels, std::vector<float>& data) {
    const auto& packed=raster.at("bytes");
    if (packed.is_null()) {
        const auto& values=raster.at("values");
        if (!values.is_array() || values.items().size()!=pixels) throw std::runtime_error("local mask: invalid raster size");
        for (const auto& v:values.items()) {
            if (!v.is_number() || !(v.as_double()>=0 && v.as_double()<=255)) throw std::runtime_error("local mask: invalid raster sample");
            data.push_back(float(v.as_double()/255.));
        }
        return;
    }
    const auto& s=packed.as_string();
    if (s.size()!=4*((pixels+2)/3)) throw std::runtime_error("local mask: invalid packed raster size");
    uint32_t buffer=0; int bits=0; size_t count=0;
    for (unsigned char c:s) {
        if (c=='=') break;
        int d=c>='A'&&c<='Z'?c-'A':c>='a'&&c<='z'?c-'a'+26:c>='0'&&c<='9'?c-'0'+52:c=='+'?62:c=='/'?63:-1;
        if(d<0) throw std::runtime_error("local mask: invalid packed raster");
        buffer=(buffer<<6)|uint32_t(d); bits+=6;
        if(bits>=8){bits-=8; data.push_back(float((buffer>>bits)&255)/255.f); count++;}
    }
    if(count!=pixels)throw std::runtime_error("local mask: incomplete packed raster");
}
inline void append_primitive(const Json& p,const std::string& join,bool invert,std::vector<float>& data) {
    const auto kind=p.at("kind").as_string();
    if(kind!="linear"&&kind!="radial"&&kind!="brush"&&kind!="raster")throw std::runtime_error("local mask: unknown primitive");
    if(join!="add"&&join!="subtract"&&join!="intersect")throw std::runtime_error("local mask: unknown combine operation");
    const auto& points=p.at("points");
    if(!points.is_array()||points.items().size()>8192)throw std::runtime_error("local mask: invalid points");
    if(!p.at("on").as_bool(true)||points.items().empty())return;
    if(kind=="raster") {
        if(points.items().size()!=2)throw std::runtime_error("local mask: raster needs two bounds");
        const auto& raster=p.at("raster");const auto rw=num(raster,"width",0,1,768),rh=num(raster,"height",0,1,768);
        if(std::floor(rw)!=rw||std::floor(rh)!=rh)throw std::runtime_error("local mask: invalid raster");
        data.insert(data.end(),{3.f,float((join=="add"?0:join=="subtract"?1:2)+(invert?3:0)),2.f,float(rw),float(rh),float(num(p,"flow",1,0,1))});
        for(const auto& q:points.items()){data.push_back(float(num(q,"x",.5,-4,4)));data.push_back(float(num(q,"y",.5,-4,4)));}
        append_raster(raster,size_t(rw*rh),data);
        return;
    }
    data.insert(data.end(),{float(kind=="linear"?0:kind=="radial"?1:2),float((join=="add"?0:join=="subtract"?1:2)+(invert?3:0)),float(points.items().size()),
        float(kind=="radial"?num(p,"angle",0,-360,360)*.0174532925199433:num(p,"radius",.04,.001,.5)),float(num(p,"hardness",.5,0,1)),float(kind=="linear"?num(p,"transition",1,.01,2):num(p,"flow",1,0,1))});
    float left=1,top=1,right=0,bottom=0;
    for(const auto& q:points.items()){
        const float x=float(num(q,"x",.5,0,1)), y=float(num(q,"y",.5,0,1));
        data.push_back(x);data.push_back(y);
        if(kind=="brush"){left=std::min(left,x);right=std::max(right,x);top=std::min(top,y);bottom=std::max(bottom,y);}
    }
    if(kind=="brush")data.insert(data.end(),{left,top,right,bottom});
}
inline std::vector<float> primitives(const Json& m) {
    std::vector<float> data;const auto& parts=m.at("parts");
    if(!parts.is_array()||parts.items().size()>256)throw std::runtime_error("local mask: at most 256 parts");
    std::string group;
    for(const auto& p:parts.items()) {
        if(!p.is_object())throw std::runtime_error("local mask: expected a part");
        const auto next_group=p.at("groupId").as_string();
        if(group!=next_group){
            if(!group.empty())data.insert(data.end(),{5,0,0,0,0,0});
            group=next_group;
            if(!group.empty()){
                const auto op=p.at("groupJoin").as_string();
                data.insert(data.end(),{4,float(op=="subtract"?1:op=="intersect"?2:0),0,p.at("groupInvert").as_bool()?1.f:0.f,0,0});
            }
        }
        const auto op=p.at("join").as_string();
        const auto& strokes=p.at("additionalStrokes");
        const bool invert=p.at("invert").as_bool();
        if(strokes.is_null() || (strokes.is_array() && strokes.items().empty())){
            append_primitive(p,op,invert,data);
            continue;
        }
        if(!strokes.is_array() || (p.at("kind").as_string()!="brush" && p.at("recipe").at("type").as_string()!="brush"))
            throw std::runtime_error("local mask: expected brush strokes");
        if(op!="add"&&op!="subtract"&&op!="intersect")throw std::runtime_error("local mask: unknown brush operation");
        if(!p.at("on").as_bool(true))continue;
        data.insert(data.end(),{6,float(op=="subtract"?1:op=="intersect"?2:0),0,invert?1.f:0.f,0,0});
        append_primitive(p,"add",false,data);
        for(const auto& stroke:strokes.items()){
            const auto kind=stroke.at("kind").as_string();
            if(kind!="brush"&&kind!="raster")throw std::runtime_error("local mask: invalid stroke type");
            const float density=float(num(stroke.at("recipe"),"density",1,0,1));
            if(density<1)data.insert(data.end(),{8,0,0,density,0,0});
            append_primitive(stroke,stroke.at("erase").as_bool()?"subtract":"add",false,data);
        }
        data.insert(data.end(),{7,0,0,0,0,0});
    }
    if(!group.empty())data.insert(data.end(),{5,0,0,0,0,0});
    return data;
}
inline bool validate(const Json& layers,std::string& error) {
    try {
        if(!layers.is_array())throw std::runtime_error("local mask: expected a layer list");

        for(const auto& m:layers.items()) {
            if(!m.is_object()||!m.at("deltas").is_object())throw std::runtime_error("local mask: invalid layer");
            num(m,"opacity",1,0,1);num(m,"feather",0,0,.2);
            for(size_t i=0;i<11;++i)num(m.at("deltas"),keys[i],0,i==0?-8:-100,i==0?8:100);
            (void)primitives(m);
        }return true;
    }catch(const std::exception& e){error=e.what();return false;}
}
}
