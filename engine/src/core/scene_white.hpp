#pragma once
#include "projective.hpp"
namespace spk::masks {
// Port of pinned SceneLayerWire.swift: a filter on CAT16 cone responses.
// The constants are UI calibration, not edits to a measured film profile.
inline std::array<double,3> scene_white_gain(double temperature,double tint){
 using V=std::array<double,3>;using M=projective::Matrix;
 if(temperature==0&&tint==0)return {1,1,1};
 auto mul=[](const M& m,const V& v){V r{};for(int i=0;i<3;++i)for(int k=0;k<3;++k)r[i]+=m[3*i+k]*v[k];return r;};
 const M cat{.401288,.650173,-.051461,-.250268,1.204414,.045854,-.002079,.048952,.953127};
 const M cone{.5073572616,.5171122963,-.0298248472,.1472324484,.823586093,.0301120176,.0124397577,.034567848,.7861742848};
 const auto inverse=projective::inverse(cat);const auto white=mul(projective::multiply(inverse,cone),V{1,1,1});
 auto planck=[](double t){return std::array<double,2>{(.860117757+1.54118254e-4*t+1.28641212e-7*t*t)/(1+8.42420235e-4*t+7.08145163e-7*t*t),(.317398726+4.22806245e-5*t+4.20481691e-8*t*t)/(1-2.89741816e-5*t+1.61456053e-7*t*t)};};
 auto normal=[&](double t){auto a=planck(t*1.0001),b=planck(t*.9999);double x=-(a[1]-b[1]),y=a[0]-b[0],d=std::hypot(x,y);if(y<0)d=-d;return std::array<double,2>{x/d,y/d};};
 const double den=white[0]+15*white[1]+3*white[2];const std::array<double,2> uv{4*white[0]/den,6*white[1]/den};
 auto distance=[&](double m){auto p=planck(1e6/m);return std::pow(p[0]-uv[0],2)+std::pow(p[1]-uv[1],2);};
 double lo=1e6/25000,hi=1000,ratio=(std::sqrt(5.)-1)/2;
 for(int i=0;i<100;++i){double a=hi-ratio*(hi-lo),b=lo+ratio*(hi-lo);if(distance(a)<distance(b))hi=b;else lo=a;}
 const double t=1e6/((lo+hi)/2);auto p=planck(t),n=normal(t);double duv=(uv[0]-p[0])*n[0]+(uv[1]-p[1])*n[1];
 const double t1=1e6/std::clamp(1e6/t-1.06*temperature,1e6/25000,1000.);auto p1=planck(t1),n1=normal(t1);
 double u=p1[0]+(duv+.00034*tint)*n1[0],v=p1[1]+(duv+.00034*tint)*n1[1],d=2*u-8*v+4,x=3*u/d,y=2*v/d;
 V target{x/y*white[1],white[1],(1-x-y)/y*white[1]},cone0=mul(cat,white),cone1=mul(cat,target),gain{},moved{};
 for(int i=0;i<3;++i){gain[i]=cone0[i]/cone1[i];moved[i]=gain[i]*cone0[i];}
 const double scale=white[1]/mul(inverse,moved)[1];for(auto& c:gain)c*=scale;return gain;
}
}
