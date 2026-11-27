#include "segmentation.hpp"
#include "onnx_cpu.hpp"
#include "embedded_depth.hpp"
#include <algorithm>
#include <array>
#include <cmath>
#include <list>
#include <map>
#include <set>
namespace spkhost {
using spk::Json;
using namespace std::string_literals;
#ifdef _WIN32
// All tensors belong to this decoded guide and are used on the serial recognition worker.
struct SmartModelCache {
    explicit SmartModelCache(const std::filesystem::path& resources):cpu(resources){}
    CpuModel cpu; // outlives the ORT values
    ModelVersion encoder{}, decoder{}, landscape{}, depth{};
    std::vector<CpuModel::Value> embedding, logits;
    struct PromptResult {
        std::vector<float> xy;
        std::vector<int64_t> labels;
        Json mask; // null records a completed prediction with no selected object
    };
    std::list<PromptResult> prompts;
    Json depth_result;
};
namespace {
using Cancel=std::function<bool()>;
struct Box{float x=0,y=0,w=1,h=1;};
struct Plane{int w,h;std::vector<float> values;Plane(int width,int height):w(width),h(height),values(size_t(w)*h){}};
float sample(const float* v,int w,int h,float x,float y){
    x=std::clamp(x*w-.5f,0.f,float(w-1));y=std::clamp(y*h-.5f,0.f,float(h-1));int a=int(x),b=int(y),c=std::min(w-1,a+1),d=std::min(h-1,b+1);
    return std::lerp(std::lerp(v[b*w+a],v[b*w+c],x-a),std::lerp(v[d*w+a],v[d*w+c],x-a),y-b);
}
std::array<float,3> colour(const Rgba8& image,float x,float y){
    float u=std::clamp(x*image.width-.5f,0.f,float(image.width-1)),v=std::clamp(y*image.height-.5f,0.f,float(image.height-1));
    int a=int(u),b=int(v),c=std::min(a+1,int(image.width)-1),d=std::min(b+1,int(image.height)-1);std::array<float,3> rgb{};
    for(int k=0;k<3;++k){auto at=[&](int xx,int yy){return image.rgba[(size_t(yy)*image.width+xx)*4+k]/255.f;};rgb[k]=std::lerp(std::lerp(at(a,b),at(c,b),u-a),std::lerp(at(a,d),at(c,d),u-a),v-b);}
    return rgb;
}
std::vector<float> input(const Rgba8& image,int w,int h,Box box={},int padW=0,int padH=0){
    if(!padW)padW=w;if(!padH)padH=h;
    std::vector<float> data(size_t(padW)*padH*3);
    const float mean[]={.485f,.456f,.406f},sd[]={.229f,.224f,.225f};
    for(int y=0;y<h;++y)for(int x=0;x<w;++x){auto rgb=colour(image,box.x+box.w*(x+.5f)/w,box.y+box.h*(y+.5f)/h);
        for(int k=0;k<3;++k)data[(size_t(k)*padH+y)*padW+x]=(rgb[k]-mean[k])/sd[k];}
    return data;
}
Plane output_plane(const Rgba8& image){float scale=512.f/std::max(image.width,image.height);return {std::max(1,int(std::round(image.width*scale))),std::max(1,int(std::round(image.height*scale)))};}
Json answer(const Plane& plane,const std::string& origin,bool depth=false,bool allow_empty=false){
    std::vector<uint8_t> bytes(plane.values.size());size_t selected=0;
    for(size_t i=0;i<bytes.size();++i){float v=plane.values[i];bytes[i]=std::isfinite(v)?uint8_t(std::lround(255*std::clamp(v,0.f,1.f))):0;selected+=bytes[i]>=128;}
    if(!depth&&selected<3){
        if(allow_empty)return Json();
        throw std::runtime_error("No matching target in this photo");
    }
    static constexpr char alphabet[]="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string encoded;encoded.reserve(4*((bytes.size()+2)/3));
    for(size_t i=0;i<bytes.size();i+=3){unsigned v=unsigned(bytes[i])<<16;if(i+1<bytes.size())v|=unsigned(bytes[i+1])<<8;if(i+2<bytes.size())v|=bytes[i+2];
        encoded+=alphabet[v>>18];encoded+=alphabet[(v>>12)&63];encoded+=i+1<bytes.size()?alphabet[(v>>6)&63]:'=';encoded+=i+2<bytes.size()?alphabet[v&63]:'=';}
    Json r=Json::object();r.set("width",Json(double(plane.w)));r.set("height",Json(double(plane.h)));r.set("bytes",Json(encoded));r.set("origin",Json(origin));return r;
}
Json sam(const Rgba8& src,SmartModelCache& models,const Json& recipe,const Cancel& cancel){
    const auto& points=recipe.at("points").items();if(points.empty()||points.size()>256)throw std::runtime_error("Draw a point, a box or a short stroke");
    float scale=1024.f/std::max(src.width,src.height);int w=std::max(1,int(std::round(src.width*scale))),h=std::max(1,int(std::round(src.height*scale)));
    std::vector<float> xy;std::vector<int64_t> labels;bool box=recipe.at("prompt").as_string()=="box";
    if(box&&points.size()!=2)throw std::runtime_error("Draw a box around one object");
    for(const auto& pt:points){xy.push_back(float(std::clamp(pt.at("x").as_double(),0.,1.)*w));xy.push_back(float(std::clamp(pt.at("y").as_double(),0.,1.)*h));labels.push_back(box?2+labels.size():1);}
    if(!box){xy.insert(xy.end(),{0,0});labels.push_back(-1);}
    if(cancel())throw std::runtime_error("Cancelled");
    auto& cpu=models.cpu;
    const auto encoder=model_version("slimsam-encoder.onnx"), decoder=model_version("slimsam-decoder.onnx");
    if(!(models.encoder==encoder) || !(models.decoder==decoder))models.prompts.clear();
    auto hit=std::find_if(models.prompts.begin(),models.prompts.end(),[&](const auto& saved){
        return saved.xy==xy && saved.labels==labels;
    });
    if(hit!=models.prompts.end()){
        models.prompts.splice(models.prompts.begin(),models.prompts,hit);
        if(hit->mask.is_null())throw std::runtime_error("No matching target in this photo");
        return hit->mask;
    }
    if(models.embedding.empty() || !(models.encoder==encoder)){
        auto pixels=input(src,w,h,{},1024,1024);auto values=cpu.tensor(pixels,{1,3,1024,1024});
        models.embedding=cpu.run("slimsam-encoder.onnx",{"pixel_values"},{values.get()},{"image_embeddings","image_positional_embeddings"},cancel);
        models.encoder=encoder;
    }
    const auto& embedding=models.embedding;
    int64_t n=int64_t(labels.size());auto coords=cpu.tensor(xy,{1,1,n,2}),tags=cpu.tensor(labels,{1,1,n});
    auto predictions=cpu.run("slimsam-decoder.onnx",{"input_points","input_labels","image_embeddings","image_positional_embeddings"},{coords.get(),tags.get(),embedding[0].get(),embedding[1].get()},{"iou_scores","pred_masks"},cancel);
    auto [scores,sd]=cpu.floats(predictions[0]);auto [masks,md]=cpu.floats(predictions[1]);
    if(sd!=std::vector<int64_t>{1,1,3}||md!=std::vector<int64_t>{1,1,3,256,256})throw std::runtime_error("Unexpected SlimSAM output");
    int best=int(std::max_element(scores,scores+3)-scores);auto out=output_plane(src);
    for(int y=0;y<out.h;++y)for(int x=0;x<out.w;++x){float z=sample(masks+best*65536,256,256,(x+.5f)*w/out.w/1024,(y+.5f)*h/out.h/1024);out.values[y*out.w+x]=1.f/(1.f+std::exp(-std::clamp(z,-30.f,30.f)));}
    Json result=answer(out,"SlimSAM",false,true);
    if(cancel())throw std::runtime_error("Cancelled");
    models.decoder=decoder;
    models.prompts.push_front({std::move(xy),std::move(labels),std::move(result)});
    if(models.prompts.size()>4)models.prompts.pop_back();
    const auto& mask=models.prompts.front().mask;
    if(mask.is_null())throw std::runtime_error("No matching target in this photo");
    return mask;
}
Plane depth_model(const Rgba8& src,CpuModel& cpu,const Cancel& cancel){
    float scale=518.f/std::max(src.width,src.height);int w=std::max(28,int(std::round(src.width*scale/14))*14),h=std::max(28,int(std::round(src.height*scale/14))*14);
    auto pixels=input(src,w,h);auto t=cpu.tensor(pixels,{1,3,h,w});
    auto result=cpu.run("depth-small.onnx",{"pixel_values"},{t.get()},{"predicted_depth"},cancel);
    auto [d,shape]=cpu.floats(result[0]);if(shape!=std::vector<int64_t>{1,h,w})throw std::runtime_error("Unexpected depth dimensions");
    auto [lo,hi]=std::minmax_element(d,d+w*h);float extent=std::max(1e-6f,*hi-*lo);auto out=output_plane(src);
    for(int y=0;y<out.h;++y)for(int x=0;x<out.w;++x)out.values[y*out.w+x]=(sample(d,w,h,(x+.5f)/out.w,(y+.5f)/out.h)-*lo)/extent;
    return out;
}
const std::map<std::string,std::set<int>> landscapes={
    {"sky",{2}},{"water",{21,26,60,113,128}},{"plants",{4,9,17,29,66,72}},{"mountains",{16,68}},
    {"buildings",{0,1,25,48,84}},{"snow",{13,16,34,46,68,94}},{"ground",{13,29,34,46,52,94}},{"pavement",{3,6,11,53,54,61}}};
Plane landscape(const Rgba8& src,SmartModelCache& models,const std::string& target,const Cancel& cancel){
    auto& cpu=models.cpu;
    const auto version=model_version("landscape.onnx");
    if(models.logits.empty() || !(models.landscape==version)){
        auto pixels=input(src,512,512);auto tensor=cpu.tensor(pixels,{1,3,512,512});
        models.logits=cpu.run("landscape.onnx",{"pixel_values"},{tensor.get()},{"logits"},cancel);
        models.landscape=version;
    }
    auto [values,shape]=cpu.floats(models.logits[0]);if(shape!=std::vector<int64_t>{1,150,128,128})throw std::runtime_error("Unexpected landscape output");
    const auto& ids=landscapes.at(target);Plane margin(128,128);
    for(int i=0;i<128*128;++i){float chosen=-1e9f,rest=-1e9f;for(int c=0;c<150;++c){float& best=ids.count(c)?chosen:rest;best=std::max(best,values[c*128*128+i]);}margin.values[i]=chosen-rest;}
    auto out=output_plane(src);for(int y=0;y<out.h;++y)for(int x=0;x<out.w;++x){float u=(x+.5f)/out.w,v=(y+.5f)/out.h;
        float z=sample(margin.values.data(),128,128,u,v);float weight=std::clamp(.5f+z*.65f,0.f,1.f);
        if(target=="snow"){auto c=colour(src,u,v);auto [lo,hi]=std::minmax_element(c.begin(),c.end());weight*=std::clamp((*lo-.56f)*5,0.f,1.f)*std::clamp(1.4f-(*hi-*lo)*4,0.f,1.f);}
        out.values[y*out.w+x]=weight;}
    return out;
}
struct Instance{Box b;int label;std::vector<float> mask;float coverage(float x,float y)const{float u=(x-b.x)/b.w,v=(y-b.y)/b.h;return u<0||v<0||u>1||v>1?0:sample(mask.data(),28,28,u,v);}};
std::vector<Instance> objects(RecognitionCache& cache,const Rgba8& src,const std::filesystem::path& resources,const Cancel& cancel){
    const auto detected=segment_instances(cache,src,resources,cancel);std::vector<Instance> all;
    for(const auto& hit:detected.at("instances").items()){
        const auto& b=hit.at("bounds").items();Instance i{{float(b[0].as_double()),float(b[1].as_double()),float(b[2].as_double()-b[0].as_double()),float(b[3].as_double()-b[1].as_double())},int(hit.at("classId").as_double()),{}};
        for(const auto& a:hit.at("raster").at("values").items())i.mask.push_back(float(a.as_double()/255.));all.push_back(std::move(i));
    }
    std::stable_sort(all.begin(),all.end(),[](const auto& a,const auto& b){return a.b.x+a.b.w*.5<b.b.x+b.b.w*.5;});return all;
}
const std::set<std::string> face_targets={"face","hair","eyes","brows","lips","teeth","beard","clothes","skin"};
Plane face_part(RecognitionCache& cache,int index,const Rgba8& src,CpuModel& cpu,const Instance& person,const std::string& target,const Cancel& cancel){
    const auto& b=person.b;float aspect=float(src.width)/src.height;
    float h=std::min(b.h,std::max(b.h*.32f,b.w*aspect*.88f)),w=h/aspect;
    // Centre the head crop on the actual upper-person silhouette.
    float centroid=0,weight=0;for(int k=0;k<28;k++){float x=b.x+b.w*(k+.5f)/28;float a=person.coverage(x,b.y+.13f*h);centroid+=x*a;weight+=a;}
    float center=weight>1?centroid/weight:b.x+b.w*.5f;Box head{center-w*.5f,b.y-.035f*h,w,h};
    if(!std::filesystem::is_regular_file(model_file("face-parser.onnx",executable_dir(nullptr)/"Models"/"face-parser.onnx")))
        throw std::runtime_error("Missing Models/face-parser.onnx. Install the People parts model.");
    if(cache.face_index!=index||cache.face_labels.empty()){
        auto pixels=input(src,512,512,head);auto tensor=cpu.tensor(pixels,{1,3,512,512});
        auto result=cpu.run("face-parser.onnx",{"input"},{tensor.get()},{"output"},cancel);
        auto [logits,shape]=cpu.floats(result[0]);
        if(shape!=std::vector<int64_t>{1,19,512,512})throw std::runtime_error("Unexpected facial parsing output");
        std::vector<uint8_t> labels(512*512);
        for(size_t i=0;i<labels.size();++i){
            if(i%4096==0&&cancel())throw std::runtime_error("Cancelled");
            int best=0;for(int k=1;k<19;++k)if(logits[k*labels.size()+i]>logits[best*labels.size()+i])best=k;
            labels[i]=uint8_t(best);
        }
        cache.face_labels=std::move(labels);cache.face_index=index;
    }
    const auto& labels=cache.face_labels;
    float mouthY=0,mouthN=0;std::array<double,3> skin{};int skinN=0;
    for(int i=0;i<512*512;++i){const int best=labels[i];
        float v=(i/512+.5f)/512,u=(i%512+.5f)/512;
        if(best==11||best==12||best==13){mouthY+=v;++mouthN;}
        if(best==1&&i%17==0){auto c=colour(src,head.x+u*head.w,head.y+v*head.h);for(int k=0;k<3;++k)skin[k]+=c[k];++skinN;}
    }
    if(skinN<8)throw std::runtime_error("No face found on the selected person");
    for(auto& v:skin)v/=skinN;mouthY=mouthN?mouthY/mouthN:.64f;
    auto out=output_plane(src);for(int y=0;y<out.h;++y)for(int x=0;x<out.w;++x){
        float u=(x+.5f)/out.w,v=(y+.5f)/out.h,alpha=person.coverage(u,v);if(alpha<.02f)continue;
        float hx=(u-head.x)/head.w,hy=(v-head.y)/head.h;int k=hx>=0&&hx<1&&hy>=0&&hy<1?labels[int(hy*512)*512+int(hx*512)]:0;
        const bool face=k==1||k==7||k==8||k==10;float a=0;auto c=colour(src,u,v);float l=(c[0]+c[1]+c[2])/3.f,ls=float((skin[0]+skin[1]+skin[2])/3.);
        if(target=="face")a=face;else if(target=="hair")a=k==17;else if(target=="eyes")a=k==4||k==5;else if(target=="brows")a=k==2||k==3;
        else if(target=="lips")a=k==12||k==13;
        else if(target=="teeth")a=k==11?std::clamp((l-.44f)*5,0.f,1.f)*std::clamp(1.4f-(std::max({c[0],c[1],c[2]})-std::min({c[0],c[1],c[2]}))*5,0.f,1.f):0;
        else if(target=="beard")a=(face||k==17)&&hy>mouthY-.09f?std::clamp((ls-l-.075f)*6,0.f,1.f):0;
        else{float diff=0;for(int channel=0;channel<3;++channel){float d=c[channel]/(.07f+l)-float(skin[channel])/(.07f+ls);diff+=d*d;}
            float body=k==14?1.f:(k==0&&v>head.y+head.h*.6f?std::clamp(1.15f-10.f*std::sqrt(diff),0.f,1.f):0.f);
            a=target=="skin"?body:(k==16?1.f:(k==0&&v>head.y+head.h*.72f?1.f-body:0.f));}
        out.values[y*out.w+x]=a*alpha;
    }return out;
}
}
#endif
Json smart_mask(RecognitionCache& cache,const Rgba8& src,const std::filesystem::path& resources,const std::filesystem::path& photo,const Json& recipe,const std::function<bool()>& cancel){
#ifdef _WIN32
    auto target=recipe.at("target").as_string();if(target=="depth"&&recipe.at("deviceDepth").as_bool(true)){
        EmbeddedDepth embedded;if(read_embedded_depth(photo,embedded)){auto out=output_plane(src);
            for(int y=0;y<out.h;++y)for(int x=0;x<out.w;++x)out.values[y*out.w+x]=sample(embedded.near_values.data(),embedded.w,embedded.h,(x+.5f)/out.w,(y+.5f)/out.h);
            return answer(out,"Embedded JPEG GDepth",true);}
    }
    if(cancel())throw std::runtime_error("Cancelled");
    const auto models=[&]() -> SmartModelCache& {
        if(!cache.smart)cache.smart=std::make_shared<SmartModelCache>(resources);
        return *cache.smart;
    };
    if(target=="object")return sam(src,models(),recipe,cancel);
    if(target=="depth"){
        auto& cached=models();const auto version=model_version("depth-small.onnx");
        if(!cached.depth_result.is_object() || !(cached.depth==version)){
            cached.depth_result=answer(depth_model(src,cached.cpu,cancel),"Depth Anything V2 Small",true);
            cached.depth=version;
        }
        return cached.depth_result;
    }
    if(landscapes.count(target))return answer(landscape(src,models(),target,cancel),"UperNet ADE20K");
    auto detected=objects(cache,src,resources,cancel);bool part=face_targets.count(target)!=0;
    if(part||target=="person"||target=="people")std::erase_if(detected,[](auto& hit){return hit.label!=1;});
    if(target=="instance"&&recipe.at("classId").is_number())std::erase_if(detected,[&](auto& hit){return hit.label!=int(recipe.at("classId").as_double());});
    int index=int(recipe.at("person").as_double());if(part||target=="person"||target=="instance"){
        if(index<0||index>=int(detected.size()))throw std::runtime_error("Selected person or object not found");
        if(part)return answer(face_part(cache,index,src,models().cpu,detected[index],target,cancel),"BiSeNet / Mask R-CNN");
        auto one=detected[index];detected={std::move(one)};
    }else if(target!="foreground"&&target!="background"&&target!="people")throw std::runtime_error("Unknown selection target");
    if(detected.empty())throw std::runtime_error("No matching target in this photo");
    auto out=output_plane(src);for(int y=0;y<out.h;++y)for(int x=0;x<out.w;++x){float a=0;for(auto& hit:detected)a=std::max(a,hit.coverage((x+.5f)/out.w,(y+.5f)/out.h));out.values[y*out.w+x]=target=="background"?1-a:a;}
    return answer(out,"Mask R-CNN");
#else
    throw std::runtime_error("Local inference is unavailable on this platform");
#endif
}
}
