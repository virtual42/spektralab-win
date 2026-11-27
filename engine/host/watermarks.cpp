#include "watermarks.hpp"
#include "output.hpp"
#include "stb_image.h"
#include "core/file_path.hpp"
#include <algorithm>
#include <stdexcept>
#include <filesystem>
#include <fstream>
#include <map>
#include <memory>

namespace spkhost {
bool load_watermarks(spk_engine* engine, const spk::Json& doc,
                     spk::view::Request& request, std::string& error) {
    try {
        if (doc.is_array()) { for (const auto& item:doc.items()) if(!load_watermarks(engine,item,request,error))return false; return true; }
        if (!doc.is_object()) return true;
        for (const auto& [key,value]:doc.fields()) {
            if (key!="watermarks") { if(!load_watermarks(engine,value,request,error))return false; continue; }
            if (!value.is_array() || value.items().size()>16) throw std::runtime_error("watermarks must contain at most 16 layers");
            for (const auto& layer:value.items()) {
                if (!layer.at("enabled").as_bool(true)) continue;
                const auto path=layer.at("path").as_string();
                if (path.empty()) throw std::runtime_error("watermark image is missing");
                const auto file=spk::file_path(path);
                const auto size=std::filesystem::file_size(file);
                if(size<24||size>32*1024*1024)throw std::runtime_error("watermark PNG exceeds 32 MB or is invalid");
                const auto stamp=std::filesystem::last_write_time(file);
                struct Cached { uintmax_t size; std::filesystem::file_time_type stamp; std::shared_ptr<const spk::view::WatermarkImage> image; };
                static std::map<std::string,Cached> cache;
                const auto found=cache.find(path);
                if(found!=cache.end()&&found->second.size==size&&found->second.stamp==stamp){request.watermark_images[path]=found->second.image;continue;}
                std::ifstream in(file,std::ios::binary);std::vector<unsigned char> bytes(size);in.read(reinterpret_cast<char*>(bytes.data()),size);
                const unsigned char signature[]={137,80,78,71,13,10,26,10};
                if(!in||!std::equal(std::begin(signature),std::end(signature),bytes.begin()))throw std::runtime_error("watermark must be a readable PNG");
                int w=0,h=0,n=0;
                if(!stbi_info_from_memory(bytes.data(),int(bytes.size()),&w,&h,&n)||w<1||h<1||w>4096||h>4096||uint64_t(w)*h>4*1024*1024)throw std::runtime_error("watermark dimensions exceed 4096 or 4 megapixels");
                std::unique_ptr<unsigned char,void(*)(void*)> rgba(stbi_load_from_memory(bytes.data(),int(bytes.size()),&w,&h,&n,4),stbi_image_free);
                if(!rgba)throw std::runtime_error("watermark PNG could not be decoded");
                std::vector<uint16_t> rgba16(size_t(w)*h*4);for(size_t i=0;i<rgba16.size();++i)rgba16[i]=uint16_t(rgba.get()[i])*257;
                OutputTransform transform;std::string why;
                if(!transform.fetch(engine,"sRGB","ProPhoto RGB",why))throw std::runtime_error(why);
                std::vector<float> linear;transform.to_linear(rgba16.data(),w,h,w,linear);
                auto image=std::make_shared<spk::view::WatermarkImage>();image->width=w;image->height=h;image->rgba.resize(rgba16.size());
                for(size_t i=0;i<size_t(w)*h;++i){for(int c=0;c<3;++c)image->rgba[4*i+c]=cctf_encode_mode(linear[3*i+c],transform.target_mode());image->rgba[4*i+3]=rgba.get()[4*i+3]/255.f;}
                if(cache.size()>=8)cache.clear();cache[path]={size,stamp,image};request.watermark_images[path]=std::move(image);
            }
        }
        return true;
    }catch(const std::exception&){error="Watermark image is missing, invalid, or too large. Relink or remove that watermark layer.";return false;}
}
}
