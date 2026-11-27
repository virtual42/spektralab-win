#pragma once
#include "image_io.hpp"
#include <algorithm>
#include <array>
#include <cmath>

namespace spkhost {
// Input is orientation-correct scene-linear ProPhoto. Work before film grain,
// with the original pixels retained for all neighbours of a denoised sample.
inline void apply_capture_grade(FloatImage& image,const spk::Json& grade) {
    const auto& primaries=grade.at("primaries").items();
    const float noise=std::clamp(float(grade.at("noise").as_double()/100.),0.f,1.f);
    float matrix[3][3]{};bool calibrate=false;
    for(int c=0;c<3;++c){
        float turn=0,saturation=0;
        if(primaries.size()==6){turn=float(primaries[c*2].as_double()/100.);saturation=float(primaries[c*2+1].as_double()/100.);}
        calibrate|=turn!=0||saturation!=0;
        matrix[c][c]=1+saturation*.4f;
        matrix[(c+1)%3][c]=-.2f*saturation+.2f*turn;
        matrix[(c+2)%3][c]=-.2f*saturation-.2f*turn;
    }
    if(!noise&&!calibrate)return;
    const auto original=noise?image.rgb:std::vector<float>{};
    for(unsigned y=0;y<image.height;++y)for(unsigned x=0;x<image.width;++x){
        size_t at=3*(size_t(y)*image.width+x);float rgb[3];
        for(int c=0;c<3;++c)rgb[c]=image.rgb[at+c];
        if(noise){
            float sum[3]{},weight=0;
            const float sigma=.008f+noise*.075f+std::max(rgb[1],0.f)*.05f;
            for(int dy=-1;dy<=1;++dy)for(int dx=-1;dx<=1;++dx){
                int xx=std::clamp(int(x)+dx,0,int(image.width)-1),yy=std::clamp(int(y)+dy,0,int(image.height)-1);
                size_t i=3*(size_t(yy)*image.width+xx);float distance=0;
                for(int c=0;c<3;++c){float diff=original[i+c]-rgb[c];distance+=diff*diff;}
                float w=1.f/((1.f+float(dx*dx+dy*dy)*.45f)*(1.f+distance/(sigma*sigma)));
                for(int c=0;c<3;++c)sum[c]+=original[i+c]*w;weight+=w;
            }
            for(int c=0;c<3;++c)rgb[c]=std::lerp(rgb[c],sum[c]/weight,noise);
        }
        const float neutral=std::min({rgb[0],rgb[1],rgb[2]});
        for(int c=0;c<3;++c)image.rgb[at+c]=neutral+matrix[c][0]*(rgb[0]-neutral)+matrix[c][1]*(rgb[1]-neutral)+matrix[c][2]*(rgb[2]-neutral);
    }
}
}
