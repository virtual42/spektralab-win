#pragma once
#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include "../third_party/onnxruntime/onnxruntime_c_api.h"
#include "platform.hpp"
#include "segmentation.hpp"
#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <chrono>
#include <functional>
#include <memory>
#include <stdexcept>
#include <thread>
#include <vector>
namespace spkhost {
struct ModelVersion {
    std::filesystem::path path;
    std::filesystem::file_time_type modified;
    uintmax_t size;
    bool operator==(const ModelVersion&) const = default;
};
inline ModelVersion model_version(const char* file) {
    auto path=model_file(file,executable_dir(nullptr)/"Models"/file);
    if(!std::filesystem::is_regular_file(path))throw std::runtime_error(std::string("Missing Models/")+file+". Install the corresponding model in the mask panel.");
    return {path,std::filesystem::last_write_time(path),std::filesystem::file_size(path)};
}
class CpuModel {
    struct Dll {HMODULE h{};~Dll(){if(h)FreeLibrary(h);}} library;
    const OrtApi* api{};
    OrtEnv* env{};OrtMemoryInfo* memory{};OrtSessionOptions* options{};
    void check(OrtStatus* status)const{if(status){std::string error=api->GetErrorMessage(status);api->ReleaseStatus(status);throw std::runtime_error(error);}}
    OrtSession* session{};
    ModelVersion loaded{};
    void release(){if(session)api->ReleaseSession(session);if(memory)api->ReleaseMemoryInfo(memory);if(options)api->ReleaseSessionOptions(options);if(env)api->ReleaseEnv(env);}
public:
    using Value=std::unique_ptr<OrtValue,decltype(OrtApi::ReleaseValue)>;
    explicit CpuModel(const std::filesystem::path& resources){
        library.h=LoadLibraryExW(absolute_native_path(resources/"inference"/"onnxruntime.dll").c_str(),nullptr,LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR|LOAD_LIBRARY_SEARCH_SYSTEM32);
        auto entry=library.h?reinterpret_cast<decltype(&OrtGetApiBase)>(GetProcAddress(library.h,"OrtGetApiBase")):nullptr;
        if(!entry||!(api=entry()->GetApi(ORT_API_VERSION)))throw std::runtime_error("Bundled ONNX Runtime unavailable");
        try{
            check(api->CreateEnv(ORT_LOGGING_LEVEL_ERROR,"SpektraLab", &env));check(api->DisableTelemetryEvents(env));
            check(api->CreateSessionOptions(&options));check(api->SetIntraOpNumThreads(options,int(std::clamp(std::thread::hardware_concurrency(),1u,4u))));
            check(api->SetInterOpNumThreads(options,1));check(api->SetSessionGraphOptimizationLevel(options,ORT_ENABLE_EXTENDED));
            check(api->CreateCpuMemoryInfo(OrtArenaAllocator,OrtMemTypeDefault,&memory));
        }catch(...){release();throw;}
    }
    ~CpuModel(){release();}
    CpuModel(const CpuModel&)=delete;
    template<class T> Value tensor(std::vector<T>& v,const std::vector<int64_t>& dims){
        OrtValue* raw{};check(api->CreateTensorWithDataAsOrtValue(memory,v.data(),v.size()*sizeof(T),dims.data(),dims.size(),std::is_same_v<T,float>?ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT:ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64,&raw));return Value(raw,api->ReleaseValue);
    }
    std::vector<Value> run(const char* file,const std::vector<const char*>& inputs,const std::vector<const OrtValue*>& tensors,const std::vector<const char*>& outputs,const std::function<bool()>& cancel){
        const auto version=model_version(file);
        if(cancel())throw std::runtime_error("Cancelled");
        if(!session || !(version==loaded)) {
            if(session){api->ReleaseSession(session);session=nullptr;}
            check(api->CreateSession(env,version.path.c_str(),options,&session));loaded=version;
        }
        if(std::getenv("SPEKTRALAB_INFERENCE_TRACE"))std::fprintf(stderr,"inference-run %s\n",file);
        OrtRunOptions* ro{};check(api->CreateRunOptions(&ro));
        std::unique_ptr<OrtRunOptions,decltype(api->ReleaseRunOptions)> opt(ro,api->ReleaseRunOptions);
        std::vector<OrtValue*> result(outputs.size());
        std::jthread stop([&](std::stop_token token){while(!token.stop_requested()){if(cancel()){auto status=api->RunOptionsSetTerminate(ro);if(status)api->ReleaseStatus(status);return;}std::this_thread::sleep_for(std::chrono::milliseconds(50));}});
        auto status=api->Run(session,ro,inputs.data(),tensors.data(),tensors.size(),outputs.data(),outputs.size(),result.data());stop.request_stop();
        std::vector<Value> values;for(auto r:result)values.emplace_back(r,api->ReleaseValue);
        check(status);if(cancel())throw std::runtime_error("Cancelled");return values;
    }
    std::pair<float*,std::vector<int64_t>> floats(const Value& v){
        OrtTensorTypeAndShapeInfo* shape{};check(api->GetTensorTypeAndShape(v.get(),&shape));std::unique_ptr<OrtTensorTypeAndShapeInfo,decltype(api->ReleaseTensorTypeAndShapeInfo)> owned(shape,api->ReleaseTensorTypeAndShapeInfo);
        ONNXTensorElementDataType type;check(api->GetTensorElementType(shape,&type));if(type!=ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT)throw std::runtime_error("Unexpected tensor type");
        size_t rank=0;check(api->GetDimensionsCount(shape,&rank));std::vector<int64_t> dims(rank);check(api->GetDimensions(shape,dims.data(),rank));
        void* data=nullptr;check(api->GetTensorMutableData(v.get(),&data));return {static_cast<float*>(data),dims};
    }
};
}
#endif
