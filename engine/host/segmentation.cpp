#include "segmentation.hpp"
#include "platform.hpp"
#include <algorithm>
#include <cmath>
#include <memory>
#include <stdexcept>
#include <thread>
#ifdef _WIN32
#define NOMINMAX
#include <windows.h>
#include "../third_party/onnxruntime/onnxruntime_c_api.h"
#endif
namespace spkhost {
namespace fs=std::filesystem;
using spk::Json;
fs::path model_file(const char* name,const fs::path& bundled){
#ifdef _WIN32
 const auto app=executable_dir(nullptr);
 fs::path store;
 if(fs::is_regular_file(absolute_native_path(app/"portable.json"))) store=app/"Models";
 else if(const auto* local=_wgetenv(L"LOCALAPPDATA")) store=fs::path(local)/"SpektraLab"/"Models";
 if(!store.empty()){
  const auto installed=absolute_native_path(store/name);
  if(fs::is_regular_file(installed))return installed;
 }
#endif
 return absolute_native_path(bundled);
}
bool segmentation_runtime_available(const fs::path& resources){
#ifdef _WIN32
 return fs::is_regular_file(absolute_native_path(resources/"inference"/"onnxruntime.dll"));
#else
 return false;
#endif
}
bool segmentation_available(const fs::path& resources){
 return segmentation_runtime_available(resources) && fs::is_regular_file(model_file("MaskRCNN-12.onnx",resources/"inference"/"MaskRCNN-12.onnx"));
}
Json segment_instances(RecognitionCache& cache,const Rgba8& src,const fs::path& resources,const std::function<bool()>& cancelled){
#ifndef _WIN32
 throw std::runtime_error("This build has no local segmentation runtime");
#else
 if(!segmentation_available(resources))throw std::runtime_error("Local segmentation model is missing. Install the Subject / People model in the mask panel.");
 if(cancelled())throw std::runtime_error("Segmentation cancelled");
 if(cache.detections.is_object())return cache.detections;
 if(!src.width||!src.height||src.rgba.size()!=size_t(src.width)*src.height*4)throw std::runtime_error("Invalid segmentation source");
 struct Library{HMODULE handle;~Library(){if(handle)FreeLibrary(handle);}} lib{LoadLibraryExW(absolute_native_path(resources/"inference"/"onnxruntime.dll").c_str(),nullptr,LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR|LOAD_LIBRARY_SEARCH_SYSTEM32)};
 if(!lib.handle)throw std::runtime_error("Cannot load the bundled ONNX Runtime (Windows error "+std::to_string(GetLastError())+")");
 auto base=reinterpret_cast<decltype(&OrtGetApiBase)>(GetProcAddress(lib.handle,"OrtGetApiBase"));
 const OrtApi* a=base?base()->GetApi(ORT_API_VERSION):nullptr;if(!a)throw std::runtime_error("Unsupported ONNX Runtime API");
 auto check=[&](OrtStatus* status){if(!status)return;std::string e=a->GetErrorMessage(status);a->ReleaseStatus(status);throw std::runtime_error("Local segmentation: "+e);};
#define OWN(Type,Name) std::unique_ptr<Ort##Type,decltype(a->Release##Type)> Name(nullptr,a->Release##Type);Ort##Type* Name##_raw=nullptr
 OWN(Env,env);check(a->CreateEnv(ORT_LOGGING_LEVEL_ERROR,"SpektraLab-local",&env_raw));env.reset(env_raw);check(a->DisableTelemetryEvents(env.get()));
 OWN(SessionOptions,options);check(a->CreateSessionOptions(&options_raw));options.reset(options_raw);
 check(a->SetIntraOpNumThreads(options.get(),int(std::min(4u,std::max(1u,std::thread::hardware_concurrency())))));
 check(a->SetInterOpNumThreads(options.get(),1));check(a->SetSessionGraphOptimizationLevel(options.get(),ORT_ENABLE_EXTENDED));
 // Only CPU is registered. No Azure/network execution provider is used.
 OWN(Session,session);check(a->CreateSession(env.get(),model_file("MaskRCNN-12.onnx",resources/"inference"/"MaskRCNN-12.onnx").c_str(),options.get(),&session_raw));session.reset(session_raw);
 if(cancelled())throw std::runtime_error("Segmentation cancelled");
 const double ratio=std::min(800./std::min(src.width,src.height),1333./std::max(src.width,src.height));
 const int w=std::max(1,int(src.width*ratio)),h=std::max(1,int(src.height*ratio)),pw=(w+31)/32*32,ph=(h+31)/32*32;
 std::vector<float> input(size_t(pw)*ph*3,0);const float mean[]={102.9801f,115.9465f,122.7717f};
 for(int y=0;y<h;++y)for(int x=0;x<w;++x){
  const double sx=std::clamp((x+.5)*src.width/w-.5,0.,double(src.width-1)),sy=std::clamp((y+.5)*src.height/h-.5,0.,double(src.height-1));
  const int x0=int(sx),y0=int(sy),x1=std::min(x0+1,int(src.width)-1),y1=std::min(y0+1,int(src.height)-1);const float fx=float(sx-x0),fy=float(sy-y0);
  for(int c=0;c<3;++c){auto p=[&](int xx,int yy){return float(src.rgba[(size_t(yy)*src.width+xx)*4+2-c]);};
   input[size_t(c)*pw*ph+size_t(y)*pw+x]=std::lerp(std::lerp(p(x0,y0),p(x1,y0),fx),std::lerp(p(x0,y1),p(x1,y1),fx),fy)-mean[c];}
 }
 OWN(MemoryInfo,memory);check(a->CreateCpuMemoryInfo(OrtArenaAllocator,OrtMemTypeDefault,&memory_raw));memory.reset(memory_raw);
 OWN(Value,tensor);const int64_t dims[]={3,ph,pw};check(a->CreateTensorWithDataAsOrtValue(memory.get(),input.data(),input.size()*sizeof(float),dims,3,ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT,&tensor_raw));tensor.reset(tensor_raw);
 OrtAllocator* allocator=nullptr;check(a->GetAllocatorWithDefaultOptions(&allocator));
 size_t input_count=0,output_count=0;check(a->SessionGetInputCount(session.get(),&input_count));check(a->SessionGetOutputCount(session.get(),&output_count));
 if(input_count!=1||output_count!=4)throw std::runtime_error("Segmentation model contract mismatch");
 char* name=nullptr;check(a->SessionGetInputName(session.get(),0,allocator,&name));std::string input_name(name);allocator->Free(allocator,name);
 std::vector<std::string> names;for(size_t i=0;i<4;++i){check(a->SessionGetOutputName(session.get(),i,allocator,&name));names.emplace_back(name);allocator->Free(allocator,name);}
 const char* inputs[]={input_name.c_str()};const char* outputs[]={names[0].c_str(),names[1].c_str(),names[2].c_str(),names[3].c_str()};const OrtValue* tensors[]={tensor.get()};
 OWN(RunOptions,run);check(a->CreateRunOptions(&run_raw));run.reset(run_raw);
 struct Values{const OrtApi* api;OrtValue* p[4]{};~Values(){for(auto v:p)if(v)api->ReleaseValue(v);}} values{a};
 {std::jthread stop([&](std::stop_token token){while(!token.stop_requested()){if(cancelled()){auto status=a->RunOptionsSetTerminate(run.get());if(status)a->ReleaseStatus(status);return;}std::this_thread::sleep_for(std::chrono::milliseconds(40));}});
  auto status=a->Run(session.get(),run.get(),inputs,tensors,1,outputs,4,values.p);stop.request_stop();check(status);}
 if(cancelled())throw std::runtime_error("Segmentation cancelled");
 std::array<std::vector<int64_t>,4> shapes;std::array<void*,4> data{};
 for(size_t i=0;i<4;++i){OWN(TensorTypeAndShapeInfo,info);check(a->GetTensorTypeAndShape(values.p[i],&info_raw));info.reset(info_raw);size_t n=0;check(a->GetDimensionsCount(info.get(),&n));shapes[i].resize(n);check(a->GetDimensions(info.get(),shapes[i].data(),n));check(a->GetTensorMutableData(values.p[i],&data[i]));
 ONNXTensorElementDataType type;check(a->GetTensorElementType(info.get(),&type));if(type!=(i==1?ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64:ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT))throw std::runtime_error("Segmentation output type mismatch");}
 if(shapes[0].size()!=2||shapes[0][1]!=4||shapes[1].size()!=1||shapes[2].size()!=1||shapes[3].size()!=4||shapes[3][1]!=1||shapes[3][2]!=28||shapes[3][3]!=28)throw std::runtime_error("Segmentation output shape mismatch");
 const auto n=shapes[0][0];if(n<0||n>10000||shapes[1][0]!=n||shapes[2][0]!=n||shapes[3][0]!=n)throw std::runtime_error("Segmentation output count mismatch");
 const auto* boxes=static_cast<float*>(data[0]);const auto* labels=static_cast<int64_t*>(data[1]);const auto* scores=static_cast<float*>(data[2]);const auto* masks=static_cast<float*>(data[3]);
 Json instances=Json::array();size_t accepted=0;
 for(int64_t i=0;i<n&&accepted<64;++i){if(!std::isfinite(scores[i])||scores[i]<.7)continue;
  double x0=boxes[i*4]/w,y0=boxes[i*4+1]/h,x1=boxes[i*4+2]/w,y1=boxes[i*4+3]/h;
  if(!std::isfinite(x0+y0+x1+y1)||x1<=x0||y1<=y0)continue;
  // Keep the model's box extent. Pixels outside the source are clipped by the
  // mask sampler; clipping the box itself would stretch its probability grid.
  Json bounds=Json::array();for(double v:{x0,y0,x1,y1})bounds.push(Json(v));
  Json raster=Json::object(),pixels=Json::array();for(size_t k=0;k<784;++k){const float v=masks[i*784+k];pixels.push(Json(double(std::lround(std::isfinite(v)?std::clamp(v,0.f,1.f)*255:0))));}
  raster.set("width",Json(28.));raster.set("height",Json(28.));raster.set("values",std::move(pixels));
  Json part=Json::object();part.set("classId",Json(double(labels[i])));part.set("score",Json(double(scores[i])));part.set("bounds",std::move(bounds));part.set("raster",std::move(raster));instances.push(std::move(part));++accepted;
 }
 Json result=Json::object();result.set("model",Json(std::string("MaskRCNN-12 / COCO 80")));result.set("instances",std::move(instances));if(!cancelled())cache.detections=result;return result;
#undef OWN
#endif
}
}
