// Shared by the Vulkan grade and the legacy WebGL canvas. Port of Mac 2.4.1
// Layer2Kernel.swift (f61769b); GPL-3.0-or-later, SpektraLab contributors.
float gradeLuma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 gradeVibrance(vec3 c, float value) {
    float mx=max(max(c.r,c.g),c.b), mn=min(min(c.r,c.g),c.b);
    float saturation=mx>1e-4 ? clamp((mx-mn)/mx,0.0,1.0) : 0.0;
    float l=gradeLuma(c);
    return l+(c-l)*max(1.0+value*(1.0-saturation),0.0);
}
vec3 gradeHsl(vec3 c, float hue[8], float saturation[8], float luminance[8]) {
    float l=gradeLuma(c);
    vec2 p=vec2(c.r-0.5*(c.g+c.b),0.8660254*(c.g-c.b));
    float chroma=length(p);
    if(chroma<1e-6) return c;
    float h=degrees(atan(p.y,p.x)); if(h<0.0) h+=360.0;
    const float centres[9]=float[9](0.0,30.0,60.0,120.0,180.0,240.0,270.0,300.0,360.0);
    int i=0; while(i<7 && h>=centres[i+1]) i++;
    int j=(i+1)%8;
    float t=smoothstep(centres[i],centres[i+1],h);
    float turn=mix(hue[i],hue[j],t), scale=max(1.0+mix(saturation[i],saturation[j],t),0.0);
    vec2 q=vec2(p.x*cos(turn)-p.y*sin(turn),p.x*sin(turn)+p.y*cos(turn))*scale;
    float diff=q.y/0.8660254, sum=-2.0*0.2126*q.x-(0.7152-0.0722)*diff;
    c=l+vec3(q.x+0.5*sum,0.5*(sum+diff),0.5*(sum-diff));
    return c*(1.0+0.5*mix(luminance[i],luminance[j],t)*smoothstep(0.0,0.2,chroma));
}
