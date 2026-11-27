#pragma once
#include "image.hpp"
#include "json.hpp"
#include "params.hpp"
#include <array>
#include <utility>
#include <vector>

namespace spk::masks {
using Matrix = std::array<float,9>;
constexpr Matrix identity{1,0,0,0,1,0,0,0,1};
struct Frame { Matrix source=identity, gate=identity; uint32_t width=1,height=1; };
struct Baked { gpu::BufferRef planes,controls; uint32_t count=0,w=0,h=0;bool noise=false; };
struct GeometryCache {
    using Shape = std::pair<std::vector<float>, double>;
    std::vector<Shape> shapes;
    uint32_t width=0,height=0;
    gpu::BufferRef planes;
};
bool validate(const Json& layers,std::string& error);
bool bake(gpu::Gpu* gpu,const Json& layers,const Frame& frame,Baked& out,std::string& error,GeometryCache* cache=nullptr);
Frame frame_for(const GeometryParams& g,uint32_t source_w,uint32_t source_h);
// Print UV to the oriented negative gate; the source map follows afterwards.
void set_gate(Frame& frame,const Json& overscan);
bool denoise(gpu::Gpu* gpu,const Image& input,const Baked& baked,Image& output,std::string& error);
bool apply_scene_baked(gpu::Gpu* gpu,const Image& input,const Baked& baked,Image& output,std::string& error,uint32_t frame_height=0,uint32_t row0=0);
bool apply_scene(gpu::Gpu* gpu,const Image& input,const Json& layers,const Frame& frame,
                 Image& output,std::string& error,GeometryCache* cache=nullptr);
}
