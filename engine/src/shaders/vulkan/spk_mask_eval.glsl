// The same primitives drive the full-resolution path and the feather convolution.
vec2 point(uint i,vec2 metric){return vec2(MASK_DATA[i],MASK_DATA[i+1u])*metric;}
float segment(vec2 p,vec2 a,vec2 b){vec2 d=b-a;float t=clamp(dot(p-a,d)/max(dot(d,d),1e-12),0.,1.);return length(p-a-t*d);}
float maskCombine(float a,float b,uint op){return op==0u?a+b-a*b:op==1u?a*(1.-b):a*b;}
float primitiveCoverage(vec2 source,vec2 size,uint start,uint end){
 vec2 metric=size/max(size.x,size.y),uv=source*metric;
 float mask=0.,outer=0.;uint at=start,operation=0u;bool inverse=false;
 float brushOuter=0.,strokeDensity=1.;uint brushOp=0u;bool brushInverse=false;
 while(at<end){
  uint kind=uint(MASK_DATA[at]),join=uint(MASK_DATA[at+1u]),n=uint(MASK_DATA[at+2u]);float radius=MASK_DATA[at+3u],hard=MASK_DATA[at+4u],flow=MASK_DATA[at+5u];at+=6u;
  if(kind==4u){outer=mask;mask=0.;operation=join;inverse=radius!=0.;continue;}
  if(kind==5u){mask=maskCombine(outer,inverse?1.-mask:mask,operation);continue;}
  if(kind==6u){brushOuter=mask;mask=0.;brushOp=join;brushInverse=radius!=0.;continue;}
  if(kind==7u){mask=maskCombine(brushOuter,brushInverse?1.-mask:mask,brushOp);strokeDensity=1.;continue;}
  if(kind==8u){strokeDensity=radius;continue;}
  vec2 a=point(at,metric),b=point(at+2u*(n-1u),metric);float coverage=0.;
  if(kind==3u){
    vec2 uvR=(uv-a)/max(b-a,vec2(1e-10));uint rw=uint(radius),rh=uint(hard),base=at+4u;
    if(all(greaterThanEqual(uvR,vec2(0.)))&&all(lessThanEqual(uvR,vec2(1.)))){
      vec2 pixel=clamp(uvR*vec2(rw,rh)-.5,vec2(0.),vec2(rw-1u,rh-1u));uvec2 lo=uvec2(pixel),hi=min(lo+1u,uvec2(rw-1u,rh-1u));vec2 f=fract(pixel);
      coverage=mix(mix(MASK_DATA[base+lo.y*rw+lo.x],MASK_DATA[base+lo.y*rw+hi.x],f.x),mix(MASK_DATA[base+hi.y*rw+lo.x],MASK_DATA[base+hi.y*rw+hi.x],f.x),f.y)*flow;
    }
    at+=rw*rh;
  }
  else if(kind==0u){vec2 d=b-a;coverage=clamp(.5+(dot(uv-a,d)/max(dot(d,d),1e-12)-.5)/flow,0.,1.);}
  else if(kind==1u){vec2 axes=max(abs(b-a),vec2(.001));vec2 d=uv-a; float c=cos(radius),s=sin(radius);float r=length(vec2(c*d.x+s*d.y,c*d.y-s*d.x)/axes);coverage=1.-smoothstep(min(hard,.9999),1.,r);}
  else {
    uint bounds=at+2u*n;
    vec2 lo=point(bounds,metric)-radius,hi=point(bounds+2u,metric)+radius;
    if(all(greaterThanEqual(uv,lo))&&all(lessThanEqual(uv,hi))){
      float d=length(uv-a);
      for(uint j=1u;j<n;++j)d=min(d,segment(uv,point(at+(j-1u)*2u,metric),point(at+j*2u,metric)));
      coverage=(1.-smoothstep(radius*min(hard,.9999),radius,d))*flow;
    }
    at+=4u;
  }
  if(join>=3u){coverage=1.-coverage;join-=3u;}
  mask=join==0u?max(mask,min(strokeDensity,maskCombine(mask,coverage,0u))):maskCombine(mask,coverage,join);
  strokeDensity=1.;at+=2u*n;
 }
 return clamp(mask,0.,1.);
}
