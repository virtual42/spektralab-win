#pragma once
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <stdexcept>
#include <vector>

namespace spkhost {
/** A physical sheet, RGB16 encoded sRGB. Each source is already the finished
 * print from the shared export pipeline; layout never develops a thumbnail. */
struct Sheet {
    uint32_t width, height;
    double scale; // millimetres to pixels
    std::vector<uint16_t> rgb;
    Sheet(double wmm, double hmm, double dpi, std::array<uint16_t,3> background)
        : width(0), height(0), scale(dpi / 25.4) {
        if (!std::isfinite(wmm) || !std::isfinite(hmm) || !std::isfinite(dpi) || dpi < 36 || dpi > 1200 || wmm <= 0 || hmm <= 0
            || wmm*scale > 16384 || hmm*scale > 16384 || wmm*scale*hmm*scale > 64*1024*1024)
            throw std::runtime_error("Sheet must be within 16384 pixels per side and 64 megapixels");
        width=std::max(1u,uint32_t(std::round(wmm*scale)));height=std::max(1u,uint32_t(std::round(hmm*scale)));
        rgb.resize(size_t(width)*height*3);
        for(size_t i=0;i<rgb.size();i+=3)for(int c=0;c<3;++c)rgb[i+c]=background[c];
    }
    void place(const uint16_t* rgba,uint32_t iw,uint32_t ih,double cx,double cy,double wmm,double hmm,double angle) {
        if (!rgba || !iw || !ih || !std::isfinite(cx) || !std::isfinite(cy) || !std::isfinite(wmm) || !std::isfinite(hmm) || !std::isfinite(angle)
            || wmm <= 0 || hmm <= 0 || wmm>100000 || hmm>100000 || std::abs(cx)>100000 || std::abs(cy)>100000 || std::abs(angle)>3600)
            throw std::runtime_error("Invalid sheet placement");
        const double fit=std::min(wmm*scale/iw,hmm*scale/ih),w=iw*fit,h=ih*fit;
        cx*=scale;cy*=scale;
        const double radians=angle*3.14159265358979323846/180,c=std::cos(radians),s=std::sin(radians);
        const double bx=(std::abs(c)*w+std::abs(s)*h)/2,by=(std::abs(s)*w+std::abs(c)*h)/2;
        const int x0=int(std::clamp(std::floor(cx-bx),0.0,double(width))),x1=int(std::clamp(std::ceil(cx+bx),0.0,double(width)));
        const int y0=int(std::clamp(std::floor(cy-by),0.0,double(height))),y1=int(std::clamp(std::ceil(cy+by),0.0,double(height)));
        static const auto linear=[] { std::array<float,65536> table{};for(int i=0;i<65536;++i){float v=float(i)/65535;table[i]=v<=.04045f?v/12.92f:std::pow((v+.055f)/1.055f,2.4f);}return table; }();
        for(int y=y0;y<y1;++y)for(int x=x0;x<x1;++x){
            const double dx=x+.5-cx,dy=y+.5-cy,u=(c*dx+s*dy)/w+.5,v=(-s*dx+c*dy)/h+.5;
            if(u<0||u>=1||v<0||v>=1)continue;
            const double sx=std::clamp(u*iw-.5,0.0,double(iw-1)),sy=std::clamp(v*ih-.5,0.0,double(ih-1));
            const uint32_t ax=uint32_t(sx),ay=uint32_t(sy),ex=std::min(ax+1,iw-1),ey=std::min(ay+1,ih-1);
            const float fx=float(sx-ax),fy=float(sy-ay);
            for(int channel=0;channel<3;++channel){
                auto sample=[&](uint32_t xx,uint32_t yy){return linear[rgba[(size_t(yy)*iw+xx)*4+channel]];};
                const float a=sample(ax,ay)*(1-fx)+sample(ex,ay)*fx,b=sample(ax,ey)*(1-fx)+sample(ex,ey)*fx;
                const float l=a*(1-fy)+b*fy,encoded=l<=.0031308f?12.92f*l:1.055f*std::pow(l,1.f/2.4f)-.055f;
                rgb[(size_t(y)*width+x)*3+channel]=uint16_t(std::clamp(std::round(encoded*65535),0.f,65535.f));
            }
        }
    }
};
}
