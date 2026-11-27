#pragma once
#include "core/json.hpp"
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <stdexcept>
#include <vector>
namespace spkhost {
// Windows port of HDRGrainGain/HDRRendition at upstream f61769b. The curve
// belongs to the live session; no measured material file or SDR pixel changes.
inline float hdr_decode(float x){return x<=.04045f?x/12.92f:std::pow((x+.055f)/1.055f,2.4f);}
inline std::vector<float> hdr_kernel(double sigma){int radius=std::max(1,int(std::ceil(3*sigma)));std::vector<float> k(size_t(radius)*2+1);double sum=0;for(int i=-radius;i<=radius;++i){k[i+radius]=float(std::exp(-i*i/(2*sigma*sigma)));sum+=k[i+radius];}for(auto& x:k)x=float(x/sum);return k;}
inline std::vector<float> hdr_blur(const std::vector<float>& p,uint32_t w,uint32_t h,double sigma){
 const auto k=hdr_kernel(sigma);const int r=int(k.size()/2);std::vector<float> tmp(p.size()),out(p.size());
 for(uint32_t y=0;y<h;++y)for(uint32_t x=0;x<w;++x){float sum=0;for(int j=-r;j<=r;++j)sum+=k[j+r]*p[size_t(y)*w+std::clamp(int(x)+j,0,int(w)-1)];tmp[size_t(y)*w+x]=sum;}
 for(uint32_t y=0;y<h;++y)for(uint32_t x=0;x<w;++x){float sum=0;for(int j=-r;j<=r;++j)sum+=k[j+r]*tmp[size_t(std::clamp(int(y)+j,0,int(h)-1))*w+x];out[size_t(y)*w+x]=sum;}
 return out;
}
inline double hdr_sigma(const std::vector<float>& plane,uint32_t width,uint32_t height){
 const uint32_t w=std::min(256u,width),h=std::min(256u,height);if(w<32||h<32)return 2;
 std::vector<float> p(size_t(w)*h);for(uint32_t y=0;y<h;++y)for(uint32_t x=0;x<w;++x)p[size_t(y)*w+x]=plane[size_t(y+(height-h)/2)*width+x+(width-w)/2];
 auto base=hdr_blur(p,w,h,2);std::vector<float> residual(p.size());for(size_t i=0;i<p.size();++i)residual[i]=p[i]-base[i];std::array<std::vector<float>,5> lags;
 for(uint32_t by=0;by+16<=h;by+=16)for(uint32_t bx=0;bx+16<=w;bx+=16){float mean=0,bmean=0,v=0,bv=0;for(uint32_t y=by;y<by+16;++y)for(uint32_t x=bx;x<bx+16;++x){mean+=residual[size_t(y)*w+x];bmean+=base[size_t(y)*w+x];}mean/=256;bmean/=256;
  for(uint32_t y=by;y<by+16;++y)for(uint32_t x=bx;x<bx+16;++x){float r=residual[size_t(y)*w+x]-mean,b=base[size_t(y)*w+x]-bmean;v+=r*r;bv+=b*b;}
  if(v<=1e-9||bv>=v)continue;
  for(uint32_t lag=1;lag<=4;++lag){float c=0;uint32_t count=0;
   for(uint32_t y=by;y<by+16;++y)for(uint32_t x=bx;x<bx+16-lag;++x){c+=(residual[size_t(y)*w+x]-mean)*(residual[size_t(y)*w+x+lag]-mean);++count;}
   for(uint32_t y=by;y<by+16-lag;++y)for(uint32_t x=bx;x<bx+16;++x){c+=(residual[size_t(y)*w+x]-mean)*(residual[size_t(y+lag)*w+x]-mean);++count;}
   lags[lag].push_back(c/count/(v/256));
  }
 }
 if(lags[1].size()<8)return 2;int grain=0;for(int lag=1;lag<=4;++lag){auto& v=lags[lag];std::sort(v.begin(),v.end());if(v[v.size()/2]<.2)break;grain=lag;}return std::clamp(2.*std::max(grain,1),2.,8.);
}
inline std::vector<uint8_t> hdr_codes(const std::vector<uint8_t>& rgb,uint32_t w,uint32_t h,uint32_t channels,const spk::Json& curve,bool p3){
 if(channels<3||channels>4||!w||!h||rgb.size()!=size_t(w)*h*channels*2)throw std::runtime_error("HDR needs encoded RGB16 pixels");
 const auto& ks=curve.at("ks").items();const auto& rho=curve.at("rho").items();
 const double lo=curve.at("lo").as_double(),hi=curve.at("hi").as_double(),top=curve.at("top").as_double();
 if(ks.size()!=256||rho.size()!=256||hi<=lo||!std::isfinite(top)||top<=0||top>4)throw std::runtime_error("Invalid session HDR tables");
 const double tau=curve.at("detail_clamp").as_double(.1),kappa=curve.at("kappa").as_double(1),rho_max=curve.at("rho_max").as_double(2);
 std::array<float,65536> linear{};for(size_t i=0;i<linear.size();++i)linear[i]=hdr_decode(float(i)/65535);
 const float yr=p3?.2289746f:.2126729f,yg=p3?.6917385f:.7151522f,yb=p3?.0792869f:.072175f;
 std::vector<float> own(size_t(w)*h);for(size_t i=0;i<own.size();++i){const size_t p=i*channels*2;own[i]=std::log2(std::max(1e-8f,yr*linear[rgb[p]+256u*rgb[p+1]]+yg*linear[rgb[p+2]+256u*rgb[p+3]]+yb*linear[rgb[p+4]+256u*rgb[p+5]]));}
 const auto kernel=hdr_kernel(hdr_sigma(own,w,h));const int radius=int(kernel.size()/2);std::vector<float> horizontal(own.size());
 for(uint32_t y=0;y<h;++y)for(uint32_t x=0;x<w;++x){float sum=0;for(int j=-radius;j<=radius;++j)sum+=kernel[j+radius]*own[size_t(y)*w+std::clamp(int(x)+j,0,int(w)-1)];horizontal[size_t(y)*w+x]=sum;}
 std::vector<uint8_t> codes(own.size());
 for(uint32_t y=0;y<h;++y)for(uint32_t x=0;x<w;++x){float blur=0;for(int j=-radius;j<=radius;++j)blur+=kernel[j+radius]*horizontal[size_t(std::clamp(int(y)+j,0,int(h)-1))*w+x];const double pixel=own[size_t(y)*w+x],local=pixel-std::clamp(pixel-blur,-tau,tau);
  const double u=std::clamp((local-lo)/(hi-lo),0.,1.)*255;const int at=std::min(int(u),254);const double f=u-at;
  const double gain=std::lerp(ks[at].as_double(),ks[at+1].as_double(),f),slope=std::clamp(std::lerp(rho[at].as_double(),rho[at+1].as_double(),f),0.,rho_max);
  codes[size_t(y)*w+x]=uint8_t(std::lround(std::clamp(gain+kappa*slope*(pixel-local),0.,top)/top*255));
 }
 return codes;
}
}
