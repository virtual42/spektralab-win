#pragma once
#include <array>
#include <algorithm>
#include <cmath>

namespace spk::projective {
using Matrix=std::array<double,9>;
constexpr Matrix identity{1,0,0,0,1,0,0,0,1};
inline Matrix multiply(const Matrix& a,const Matrix& b){Matrix r{};for(int i=0;i<3;++i)for(int j=0;j<3;++j)for(int k=0;k<3;++k)r[3*i+j]+=a[3*i+k]*b[3*k+j];return r;}
inline Matrix inverse(const Matrix& a){Matrix b={a[4]*a[8]-a[5]*a[7],a[2]*a[7]-a[1]*a[8],a[1]*a[5]-a[2]*a[4],a[5]*a[6]-a[3]*a[8],a[0]*a[8]-a[2]*a[6],a[2]*a[3]-a[0]*a[5],a[3]*a[7]-a[4]*a[6],a[1]*a[6]-a[0]*a[7],a[0]*a[4]-a[1]*a[3]};double d=a[0]*b[0]+a[1]*b[3]+a[2]*b[6];for(auto& v:b)v/=d;return b;}
inline std::array<double,3> apply(const Matrix& m,double x,double y){return {m[0]*x+m[1]*y+m[2],m[3]*x+m[4]*y+m[5],m[6]*x+m[7]*y+m[8]};}
// Mac Geometry.swift Keystone.make: camera rotation, recenter, largest safe fill.
// Maps corrected UV to original UV. All dimensions use long-edge units.
inline Matrix keystone(double vertical,double horizontal,double width,double height){
 if(vertical==0&&horizontal==0)return identity;
 double edge=std::max(width,height),w=width/edge,h=height/edge,cx=w/2,cy=h/2;
 Matrix k{1,0,cx,0,1,cy,0,0,1};double a=std::clamp(vertical,-30.,30.)*3.14159265358979323846/180,b=std::clamp(horizontal,-30.,30.)*3.14159265358979323846/180;
 Matrix rx{1,0,0,0,std::cos(a),-std::sin(a),0,std::sin(a),std::cos(a)},ry{std::cos(b),0,std::sin(b),0,1,0,-std::sin(b),0,std::cos(b)};
 auto turned=multiply(multiply(multiply(k,rx),ry),inverse(k));auto center=apply(turned,cx,cy);
 Matrix back{1,0,cx-center[0]/center[2],0,1,cy-center[1]/center[2],0,0,1};auto projected=multiply(back,turned),undo=inverse(projected);
 auto inside=[&](double s){for(auto p:{std::array<double,2>{0,0},{w,0},{w,h},{0,h}}){auto q=apply(undo,cx+s*(p[0]-cx),cy+s*(p[1]-cy));if(q[2]<=1e-9||q[0]/q[2]<-1e-10||q[1]/q[2]<-1e-10||q[0]/q[2]>w+1e-10||q[1]/q[2]>h+1e-10)return false;}return true;};
 double fill=1;if(!inside(1)){double lo=0,hi=1;for(int i=0;i<48;++i){double mid=(lo+hi)/2;if(inside(mid))lo=mid;else hi=mid;}fill=std::max(lo,.001);}
 Matrix scale{fill,0,cx*(1-fill),0,fill,cy*(1-fill),0,0,1},toPixels{w,0,0,0,h,0,0,0,1},toUV{1/w,0,0,0,1/h,0,0,0,1};
 return multiply(multiply(multiply(toUV,undo),scale),toPixels);
}
// Crop coordinates describe the rectangle before straightening. A corner of
// that rectangle may be outside the image even though every sampled corner is inside.
inline bool fits_crop(double x, double y, double cw, double ch, double degrees,
                      double vertical, double horizontal, double width, double height) {
    constexpr double epsilon = 1.e-6;
    if (x >= -epsilon && y >= -epsilon && x+cw <= 1.+epsilon && y+ch <= 1.+epsilon) return true;
    if (degrees==0 && vertical==0 && horizontal==0) return false;
    const double angle=degrees*3.14159265358979323846/180., c=std::cos(angle), s=std::sin(angle);
    const auto matrix=keystone(vertical,horizontal,width,height);
    // A preview tier rounds each dimension independently to an integer pixel.
    const double tol_x=epsilon+.5/width, tol_y=epsilon+.5/height;
    for (double u : {-.5,.5}) for (double v : {-.5,.5}) {
        const auto corner=apply(matrix,x+cw/2+u*cw*c-v*ch*s*height/width,
                                       y+ch/2+u*cw*s*width/height+v*ch*c);
        if (corner[2]<=0) return false;
        const double px=corner[0]/corner[2], py=corner[1]/corner[2];
        if (px < -tol_x || py < -tol_y || px > 1.+tol_x || py > 1.+tol_y) return false;
    }
    return true;
}
}
