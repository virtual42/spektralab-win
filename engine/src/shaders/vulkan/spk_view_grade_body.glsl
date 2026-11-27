// Encoded ProPhoto Layer 2, ported from Canvas/Shaders.metal. Film input and
// common output use UNORM16 boundaries; decoded-source input preserves float
// headroom until grading reaches that output boundary.
#include "spk_grade_colour.glsl"
layout(local_size_x=256) in;
#ifdef SPK_FLOAT_SOURCE
layout(binding=0,std430) readonly buffer Input { float v[]; } src;
#else
layout(binding=0,std430) readonly buffer Input { uint v[]; } src;
#endif
layout(binding=1,std430) readonly buffer Uniforms { float v[]; } u;
layout(binding=2,std430) readonly buffer Curves { float v[]; } curves;
layout(binding=3,std430) readonly buffer Meta { uint v[]; } m;
layout(binding=4,std430) writeonly buffer Output { float v[]; } dst;
uint index1D() { return gl_GlobalInvocationID.y*(gl_NumWorkGroups.x*gl_WorkGroupSize.x)+gl_GlobalInvocationID.x; }
#ifdef SPK_DI_VIEW
layout(binding=5,std430) readonly buffer Table { float value[]; } lut;
float sample_table(uvec3 p,uint channel) { return lut.value[((p.z*m.v[3]+p.y)*m.v[3]+p.x)*3u+channel]; }
vec3 di_view(vec3 codes) {
    uint n=m.v[3];
    precise vec3 p=codes*float(n-1u);
    uvec3 lo=uvec3(floor(p)),hi=min(lo+uvec3(1),uvec3(n-1u));
    precise vec3 f=p-vec3(lo),v;
    for(uint c=0u;c<3u;++c) {
        precise float z00=sample_table(lo,c)*(1.0-f.x)+sample_table(uvec3(hi.x,lo.y,lo.z),c)*f.x;
        precise float z01=sample_table(uvec3(lo.x,hi.y,lo.z),c)*(1.0-f.x)+sample_table(uvec3(hi.x,hi.y,lo.z),c)*f.x;
        precise float z10=sample_table(uvec3(lo.x,lo.y,hi.z),c)*(1.0-f.x)+sample_table(uvec3(hi.x,lo.y,hi.z),c)*f.x;
        precise float z11=sample_table(uvec3(lo.x,hi.y,hi.z),c)*(1.0-f.x)+sample_table(hi,c)*f.x;
        v[c]=(z00*(1.0-f.y)+z01*f.y)*(1.0-f.z)+(z10*(1.0-f.y)+z11*f.y)*f.z;
    }
    return v;
}
#endif
#ifdef SPK_LOCAL
layout(binding=5,std430) readonly buffer Planes { float v[]; } maskPlanes;
layout(binding=6,std430) readonly buffer Controls { float v[]; } maskControls;
#include "spk_mask_sample.glsl"
float localUniforms[75];
#define U(i) localUniforms[i]
#else
#define U(i) u.v[i]
#endif
float luma(vec3 c) { return dot(c,vec3(0.2126,0.7152,0.0722)); }
float tone(float v) { return v<=U(12) ? 0.5*v/U(12) : 0.5+0.5*(v-U(12))/(1.0-U(12)); }
float curve(float v,uint row) {
    float x=clamp(v,0.0,1.0)*255.0; uint i=uint(floor(x));
    return mix(curves.v[row*256u+i],curves.v[row*256u+min(i+1u,255u)],fract(x));
}
vec3 triple(uint i) { return vec3(U(i),U(i+1u),U(i+2u)); }
void main() {
    uint i=index1D(); if(i>=m.v[0]) return;
    uvec2 xy=uvec2(i%m.v[6]+m.v[4],i/m.v[6]+m.v[5]);
    uint source=xy.y*m.v[1]+xy.x;
#ifdef SPK_FLOAT_SOURCE
    // Decode headroom must reach exposure/curves before the common UNORM16
    // output boundary. Packing this source first would destroy recoverable light.
    vec3 c=vec3(src.v[3u*source],src.v[3u*source+1u],src.v[3u*source+2u]);
#else
    uint rg=src.v[2u*source],ba=src.v[2u*source+1u];
    vec3 c=vec3(rg&65535u,rg>>16u,ba&65535u)/65535.0;
#endif
#ifdef SPK_DI_VIEW
    c=di_view(c);
#endif
#ifdef SPK_LOCAL
    for(uint k=0u;k<75u;++k)localUniforms[k]=u.v[k];
    if(U(0)!=0.) {
        float d[11];maskDeltas((vec2(xy)+.5)/vec2(m.v[1],m.v[2]),d);
        if(d[0]!=0.)U(4)*=exp2(d[0]);
        U(5)+=d[1]/100.;U(6)+=d[2]/100.;U(8)+=d[3]/100.;U(9)+=d[4]/100.;
        U(10)+=d[5]/100.;U(11)+=d[6]/100.;U(7)+=d[7]/100.;U(32)+=d[8]/100.;
        U(1)+=.18*d[9]/100.;U(3)-=.18*d[9]/100.;U(2)-=.12*d[10]/100.;
        if(d[2]!=0.)U(6)=clamp(U(6),-.99,2.);
        if(d[7]!=0.)U(7)=max(U(7),0.);

    }
#endif
    if(U(0)!=0.0) {
        c*=triple(1u);
        if(U(4)!=1.0) c=pow(pow(max(c,vec3(0)),vec3(2.2))*U(4),vec3(1.0/2.2));
        if(U(5)!=0.0) c=(c-U(12))*(1.0+U(5)*1.2)+U(12);
        if(U(6)!=0.0) c=pow(max(c,vec3(0)),vec3(1.0/(1.0+U(6)*0.8)));
        float l=tone(luma(c));
        if(U(9)!=0.0) c+=U(9)*0.25*(1.0-l)*(1.0-l)*(1.0-c);
        if(U(8)!=0.0) c+=U(8)*0.25*l*l*(U(8)>0.0?1.0-c:c);
        // Positive blacks open shadows. Positive whites raise highlights.
        float black=clamp(U(10),-1.,1.), white=clamp(U(11),-1.,1.);
        c+=black*.40*pow(1.-clamp(c,0.,1.),vec3(2.));
        c+=white*.40*pow(clamp(c,0.,1.),vec3(2.));
        l=luma(c); c=l+(c-l)*U(7);
        bool moved=false;
        if(U(32)!=0.0) { c=gradeVibrance(c,U(32)); moved=true; }
        if(U(33)!=0.0) {
            float hue[8],sat[8],lum[8];
            for(int k=0;k<8;k++){hue[k]=U(36+k);sat[k]=U(44+k);lum[k]=U(52+k);}
            c=gradeHsl(c,hue,sat,lum); moved=true;
        }
        if(U(34)!=0.0) { c=vec3(dot(triple(60u),c),dot(triple(63u),c),dot(triple(66u),c)); moved=true; }
        if(moved) l=luma(c);
        if(U(15)!=0.0) {
            vec3 beforeCurve=c;
            c=clamp(c,0.0,1.0); float ly=luma(c),ly2=curve(ly,1u);
            c*=ly>1e-4?ly2/ly:1.0; c=clamp(c,0.0,1.0);
            c=vec3(curve(c.r,0u),curve(c.g,0u),curve(c.b,0u));
            c=vec3(curve(c.r,2u),curve(c.g,3u),curve(c.b,4u));
            if(U(71)!=0.)c+=U(71)*(c-luma(c)-(beforeCurve-luma(beforeCurve)));
        }
        if(U(13)!=0.0) {
            vec2 uv=(vec2(xy)+0.5)/vec2(m.v[1],m.v[2]);
            float fall=smoothstep(U(14)*1.2,1.5,length((uv-0.5)*2.0));
            if(U(72)!=0.||U(73)!=0.){vec2 d=abs(uv-.5)*2.;float power=exp2(1.+U(72)*1.5);float r=pow(pow(d.x,power)+pow(d.y,power),1./power);fall=smoothstep(U(14)*1.2,min(2.4,max(U(14)*1.2+.02,1.5+U(73)*.8)),r);}
            fall*=1.-max(U(74),0.)*smoothstep(.55,1.,luma(c));c*=1.0+U(13)*fall*0.9;
        }
    }
    c=floor(clamp(c,0.0,1.0)*65535.0+0.5)/65535.0;
    dst.v[3u*i]=c.r; dst.v[3u*i+1u]=c.g; dst.v[3u*i+2u]=c.b;
}
