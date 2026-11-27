#pragma once
#include "image_io.hpp"
#include "stb_image.h"
#include <algorithm>
#include <array>
#include <fstream>
#include <memory>
#include <string_view>
namespace spkhost {
struct EmbeddedDepth{int w=0,h=0;std::vector<float> near_values;};
// Standard and Extended XMP JPEG APP1 segments. Only inspect metadata before SOS.
inline bool read_embedded_depth(const std::filesystem::path& path,EmbeddedDepth& result){
    std::ifstream file(path,std::ios::binary);if(file.get()!=255||file.get()!=216)return false;
    std::string standard,extension,guid;std::vector<std::pair<size_t,size_t>> spans;size_t total=0;
    for(;;){
        if(file.get()!=255)break;int marker=file.get();while(marker==255)marker=file.get();
        if(marker<0||marker==217||marker==218)break;int a=file.get(),b=file.get();if(a<0||b<0||256*a+b<2)break;
        size_t len=size_t(256*a+b-2);if(marker!=225){file.seekg(std::streamoff(len),std::ios::cur);continue;}
        std::string block(len,'\0');if(!file.read(block.data(),std::streamsize(len)))return false;
        constexpr std::string_view main="http://ns.adobe.com/xap/1.0/",ext="http://ns.adobe.com/xmp/extension/";
        if(block.starts_with(main)&&block.size()>main.size()&&standard.empty())standard=block.substr(main.size()+1);
        if(!block.starts_with(ext)||len<ext.size()+41)continue;
        size_t pos=ext.size()+1;auto id=block.substr(pos,32);pos+=32;
        auto u32=[&](){uint32_t v=0;for(int i=0;i<4;i++)v=v*256+uint8_t(block[pos++]);return v;};
        size_t size=u32(),offset=u32(),count=len-pos;if(!size||size>24*1024*1024||offset>size||count>size-offset)return false;
        if(extension.empty()){extension.resize(size);guid=id;}if(id!=guid||size!=extension.size()||total+count>size)return false;
        extension.replace(offset,count,block,pos,count);spans.emplace_back(offset,count);total+=count;
    }
    if(total==extension.size()&&standard.find(guid)!=std::string::npos){std::sort(spans.begin(),spans.end());size_t off=0;for(auto [start,count]:spans){if(start!=off)return false;off+=count;}standard+=extension;}
    auto extract=[&](std::string key){auto pos=standard.find(key+"=");if(pos!=std::string::npos){pos+=key.size()+1;if(pos>=standard.size()||(standard[pos]!='"'&&standard[pos]!='\''))return std::string{};char end=standard[pos++];auto stop=standard.find(end,pos);if(stop!=std::string::npos)return standard.substr(pos,stop-pos);}
        pos=standard.find("<"+key+">");if(pos==std::string::npos)return std::string{};pos+=key.size()+2;auto stop=standard.find("</"+key+">",pos);return stop==std::string::npos?std::string{}:standard.substr(pos,stop-pos);};
    auto encoded=extract("GDepth:Data");if(encoded.empty())return false;
    auto format=extract("GDepth:Format");if(format!="RangeLinear"&&format!="RangeInverse")return false;
    std::vector<uint8_t> packed;uint32_t accum=0;int bits=0;
    for(unsigned char c:encoded){if(c=='=')break;if(c<=32)continue;int n=c>='A'&&c<='Z'?c-'A':c>='a'&&c<='z'?c-'a'+26:c>='0'&&c<='9'?c-'0'+52:c=='+'?62:c=='/'?63:-1;if(n<0)return false;
        accum=(accum<<6)|uint32_t(n);bits+=6;if(bits>=8){bits-=8;packed.push_back(uint8_t(accum>>bits));}}
    int w,h,channels;if(packed.empty()||!stbi_info_from_memory(packed.data(),int(packed.size()),&w,&h,&channels)||w<1||h<1||uint64_t(w)*h>32000000)return false;
    std::unique_ptr<uint8_t,decltype(&stbi_image_free)> px(stbi_load_from_memory(packed.data(),int(packed.size()),&w,&h,&channels,1),stbi_image_free);if(!px)return false;
    result.near_values.resize(size_t(w)*h);for(size_t i=0;i<result.near_values.size();++i)result.near_values[i]=1.f-px.get()[i]/255.f;
    Probe probe;std::string error;uint32_t width=w,height=h;if(probe_file(path,probe,error))apply_orientation(result.near_values,width,height,1,probe.metadata.orientation);
    result.w=int(width);result.h=int(height);return true;
}
}
