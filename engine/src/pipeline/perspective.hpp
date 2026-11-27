#pragma once
#include "image.hpp"
#include "projective.hpp"
namespace spk {
inline bool perspective_resample(gpu::Gpu* gpu,const Image& in,double vertical,double horizontal,Image& out,std::string& error) {
    if(!vertical&&!horizontal){out=in;return true;}
    const auto matrix=projective::keystone(vertical,horizontal,in.w,in.h);
    float p[16]={.5f,.5f,1,1,1,0,float(in.h)/in.w};std::copy(matrix.begin(),matrix.end(),p+7);
    uint32_t meta[]={in.w,in.h,in.w,in.h,0,0};out.w=in.w;out.h=in.h;out.c=3;out.buf=gpu->alloc(in.bytes(),error);if(!out.buf)return false;
    return gpu->dispatch("spk_perspective",{gpu::Arg::buf(in.buf),gpu::Arg::inline_bytes(p,16),gpu::Arg::inline_bytes(meta,6),gpu::Arg::buf(out.buf)},in.pixels(),error)&&gpu->flush(error);
}
}
