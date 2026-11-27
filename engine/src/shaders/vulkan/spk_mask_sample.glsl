// Included after buffers maskPlanes and maskControls. Rows are source UV maps.
#define MASK_DATA maskPlanes.v
#include "spk_mask_eval.glsl"
vec2 maskMap(vec2 uv,uint row){vec3 p=vec3(uv,1);return vec2(dot(vec3(maskControls.v[row],maskControls.v[row+1u],maskControls.v[row+2u]),p),dot(vec3(maskControls.v[row+3u],maskControls.v[row+4u],maskControls.v[row+5u]),p))/dot(vec3(maskControls.v[row+6u],maskControls.v[row+7u],maskControls.v[row+8u]),p);}
float maskAt(uint layer,vec2 uv){
 vec2 gate=maskMap(uv,12u);if(any(lessThan(gate,vec2(0)))||any(greaterThan(gate,vec2(1))))return 0.;
 vec2 source=maskMap(gate,3u);if(any(lessThan(source,vec2(0)))||any(greaterThan(source,vec2(1))))return 0.;
 uint start=floatBitsToUint(maskPlanes.v[layer*2u]),end=floatBitsToUint(maskPlanes.v[layer*2u+1u]);
 float value=primitiveCoverage(source,vec2(maskControls.v[1],maskControls.v[2]),start,end);
 uint base=21u+16u*layer;return maskControls.v[base]*clamp(maskControls.v[base+1u]>0.?1.-value:value,0.,1.);
}
void maskDeltas(vec2 uv,out float deltas[11]){
 for(uint k=0u;k<11u;++k)deltas[k]=0.;
 for(uint j=0u;j<uint(maskControls.v[0]);++j){float weight=maskAt(j,uv);if(weight==0.)continue;for(uint k=0u;k<11u;++k)deltas[k]+=weight*maskControls.v[23u+16u*j+k];}
}
