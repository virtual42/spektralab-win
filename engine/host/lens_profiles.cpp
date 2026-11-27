// Windows adapter for the public radial camera model used by LCPReader.swift
// and LensProfileReader.swift at upstream f61769b. Profiles remain user data;
// no proprietary Adobe XML or camera photograph is bundled.
#include "lens_profiles.hpp"
#include <glib.h>
#include <algorithm>
#include <cmath>
#include <cstring>
#include <cctype>
#include <fstream>
#include <map>
#include <memory>
#include <set>
#include <stdexcept>

namespace spkhost {
namespace {
using spk::Json;
struct Node{std::map<std::string,std::string> props;std::map<std::string,std::shared_ptr<Node>> kids;std::string text;};
struct Element{std::string name;std::shared_ptr<Node> node;bool transparent=false,profile=false;};
std::string local(const std::string& name){auto at=name.find(':');if(at==std::string::npos)return {};auto prefix=name.substr(0,at);return prefix=="stCamera"||prefix=="photoshop"?name.substr(at+1):std::string{};}
struct Reader{std::vector<Element> stack{{"",std::make_shared<Node>(),true,false}};std::vector<std::shared_ptr<Node>> profiles;size_t nodes=0;};
void fail(GError** error,const char* text){g_set_error_literal(error,G_MARKUP_ERROR,G_MARKUP_ERROR_INVALID_CONTENT,text);}
void start(GMarkupParseContext*,const gchar* name,const gchar** keys,const gchar** values,gpointer user,GError** error){
 auto& r=*static_cast<Reader*>(user);if(r.stack.size()>64||++r.nodes>200000){fail(error,"LCP structure exceeds limits");return;}
 static const std::set<std::string> transparent={"rdf:Description","rdf:Seq","rdf:Bag","rdf:Alt","rdf:RDF","x:xmpmeta","x:xapmeta"};
 Element next{name,std::make_shared<Node>(),transparent.contains(name),false};if(next.transparent)next.node=r.stack.back().node;
 if(next.name=="rdf:li")for(auto it=r.stack.rbegin();it!=r.stack.rend();++it)if(!it->transparent){next.profile=it->name=="photoshop:CameraProfiles";break;}
 for(size_t i=0;keys&&keys[i];++i){const auto k=local(keys[i]);if(!k.empty()){if(std::strlen(values[i])>8192){fail(error,"LCP property exceeds limits");return;}next.node->props[k]=values[i];}}
 r.stack.push_back(std::move(next));
}
void content(GMarkupParseContext*,const gchar* text,gsize size,gpointer user,GError** error){auto& r=*static_cast<Reader*>(user);auto& s=r.stack.back().node->text;if(s.size()+size>65536){fail(error,"LCP text exceeds limits");return;}s.append(text,size);}
void end(GMarkupParseContext*,const gchar*,gpointer user,GError** error){
 auto& r=*static_cast<Reader*>(user);if(r.stack.size()<2){fail(error,"Invalid LCP nesting");return;}auto done=r.stack.back();r.stack.pop_back();if(done.transparent)return;
 if(done.profile){if(r.profiles.size()>=50000){fail(error,"Too many LCP samples");return;}r.profiles.push_back(done.node);return;}
 const auto key=local(done.name);if(key.empty())return;auto& parent=*r.stack.back().node;
 if(done.node->props.empty()&&done.node->kids.empty())parent.props[key]=done.node->text;else parent.kids[key]=done.node;
}
double num(const Node& n,const char* key,double fallback){auto it=n.props.find(key);if(it==n.props.end())return fallback;try{size_t used=0;double v=std::stod(it->second,&used);if(!std::all_of(it->second.begin()+used,it->second.end(),[](unsigned char c){return std::isspace(c);}))return fallback;return std::isfinite(v)?v:v>0?10000:fallback;}catch(...){return fallback;}}
std::string text(const Node& n,const char* key){auto it=n.props.find(key);if(it==n.props.end())return {};const auto& v=it->second;auto a=v.find_first_not_of(" \r\n\t"),b=v.find_last_not_of(" \r\n\t");return a==std::string::npos?std::string{}:v.substr(a,b-a+1);}
double bounded(const Json& j,const char* key,double d,double lo,double hi){const auto& x=j.at(key);if(x.is_null())return d;if(!x.is_number()||!std::isfinite(x.as_double())||x.as_double()<lo||x.as_double()>hi)throw std::runtime_error(std::string("Invalid lens ")+key);return x.as_double();}
std::array<double,2> displayed(double x,double y,uint32_t w,uint32_t h,int o){switch(o){case 2:return {w-1-x,y};case 3:return {w-1-x,h-1-y};case 4:return {x,h-1-y};case 5:return {y,x};case 6:return {h-1-y,x};case 7:return {h-1-y,w-1-x};case 8:return {y,w-1-x};default:return {x,y};}}
float sample(const FloatImage& image,double x,double y,int c){if(x<0||y<0||x>image.width-1||y>image.height-1)return 0;const int x0=int(x),y0=int(y),x1=std::min(x0+1,int(image.width)-1),y1=std::min(y0+1,int(image.height)-1);auto p=[&](int xx,int yy){return image.rgb[(size_t(yy)*image.width+xx)*3+c];};return float(std::lerp(std::lerp(double(p(x0,y0)),double(p(x1,y0)),x-x0),std::lerp(double(p(x0,y1)),double(p(x1,y1)),x-x0),y-y0));}
Json radial(const std::vector<double>& values,const char* source){Json p=Json::object(),v=Json::array();p.set("version",Json(1.0));p.set("name",Json(source));p.set("cx",Json(.5));p.set("cy",Json(.5));for(auto x:values)v.push(Json(x));p.set("values",std::move(v));return p;}
}

spk::Json read_lcp_profiles(const std::filesystem::path& path){
 const auto size=std::filesystem::file_size(path);if(size>16*1024*1024)throw std::runtime_error("LCP file exceeds 16 MiB");std::ifstream file(path,std::ios::binary);std::string xml((std::istreambuf_iterator<char>(file)),{});if(xml.empty()||xml.size()!=size)throw std::runtime_error("Cannot read LCP file");
 if(xml.find("<!DOCTYPE")!=std::string::npos||xml.find("<!ENTITY")!=std::string::npos)throw std::runtime_error("LCP document type/entity declarations are not supported");
 Reader reader;GMarkupParser parser{start,end,content,nullptr,nullptr};auto* context=g_markup_parse_context_new(&parser,G_MARKUP_TREAT_CDATA_AS_TEXT,&reader,nullptr);GError* error=nullptr;const bool ok=g_markup_parse_context_parse(context,xml.data(),xml.size(),&error)&&g_markup_parse_context_end_parse(context,&error);g_markup_parse_context_free(context);
 if(!ok){std::string why=error?error->message:"Invalid LCP XML";if(error)g_error_free(error);throw std::runtime_error(why);}
 struct Group{Json camera;Json entries=Json::array();};
 Json result=Json::array();std::map<std::string,size_t> groups;std::vector<Group> collected;
 for(auto& n:reader.profiles){auto model=n->kids.find("PerspectiveModel");if(model==n->kids.end())continue;const auto& g=*model->second;
  // As in Mac's calibrated default, only rectilinear radial distortion is
  // offered. Fisheye/tangential/CA/vignetting models are not mislabelled.
  if(std::abs(num(g,"TangentialDistortParam1",0))+std::abs(num(g,"TangentialDistortParam2",0))>1e-12)continue;
  Json camera=Json::object();for(auto key:{"Make","Model","Lens","LensPrettyName","ProfileName"})camera.set(key,Json(text(*n,key)));
  camera.set("raw",Json(text(*n,"CameraRawProfile")!="false"));for(auto key:{"SensorFormatFactor","ImageWidth","ImageLength"})camera.set(key,Json(num(*n,key,0)));
  const auto key=camera.dump();size_t at;if(auto it=groups.find(key);it!=groups.end())at=it->second;else{at=collected.size();groups[key]=at;collected.push_back({camera,Json::array()});}
  Json entry=Json::object();for(auto [target,source]:{std::pair{"focal","FocalLength"},{"distance","FocusDistance"},{"aperture","ApertureValue"}})entry.set(target,Json(num(*n,source,0)));
  for(auto [target,source]:{std::pair{"fx","FocalLengthX"},{"fy","FocalLengthY"},{"cx","ImageXCenter"},{"cy","ImageYCenter"}})entry.set(target,Json(num(g,source,target[0]=='c'?.5:0)));
  Json k=Json::array();for(auto name:{"RadialDistortParam1","RadialDistortParam2","RadialDistortParam3"})k.push(Json(num(g,name,0)));entry.set("k",std::move(k));
  collected[at].entries.push(std::move(entry));
 }
 for(auto& group:collected){group.camera.set("entries",std::move(group.entries));result.push(std::move(group.camera));}
 if(result.items().empty())throw std::runtime_error("No supported rectilinear radial models in this LCP");return result;
}

spk::Json read_embedded_lens(const std::filesystem::path& path){
 // Read only bounded TIFF headers/knots, not an entire RAW into memory.
 std::ifstream f(path,std::ios::binary);if(!f)throw std::runtime_error("Cannot read RAW lens tags");f.seekg(0,std::ios::end);const uint64_t size=uint64_t(f.tellg());
 auto bytes=[&](uint64_t at,size_t n){if(at>size||n>size-at||n>65536)throw std::runtime_error("Invalid embedded lens tag bounds");std::vector<uint8_t> b(n);f.seekg(std::streamoff(at));f.read(reinterpret_cast<char*>(b.data()),n);if(!f)throw std::runtime_error("Truncated embedded lens tag");return b;};
 auto header=bytes(0,8);bool little=header[0]=='I'&&header[1]=='I';if(!little&&!(header[0]=='M'&&header[1]=='M'))throw std::runtime_error("Embedded lens reader supports TIFF-structured Sony ARW");
 auto u16=[&](const uint8_t* b){return little?uint16_t(b[0]|b[1]<<8):uint16_t(b[0]<<8|b[1]);};auto u32=[&](const uint8_t* b){return little?uint32_t(u16(b))|(uint32_t(u16(b+2))<<16):(uint32_t(u16(b))<<16)|u16(b+2);};
 if(u16(header.data()+2)!=42)throw std::runtime_error("Unsupported embedded lens TIFF header");
 std::vector<uint32_t> pending{u32(header.data()+4)};std::set<uint32_t> seen;
 while(!pending.empty()&&seen.size()<64){uint32_t at=pending.back();pending.pop_back();if(!at||!seen.insert(at).second)continue;auto count=bytes(at,2);uint16_t n=u16(count.data());if(n>4096)throw std::runtime_error("Too many TIFF entries");auto entries=bytes(uint64_t(at)+2,size_t(n)*12+4);
  for(size_t i=0;i<n;++i){auto* e=entries.data()+i*12;const auto tag=u16(e),type=u16(e+2);uint32_t count=u32(e+4),offset=u32(e+8);
   if(tag==0x7037&&(type==8||type==3)&&count>=3&&count<=258){auto values=bytes(offset,count*2);int knots=int16_t(u16(values.data()));if(knots<2||knots>256||uint32_t(knots+1)!=count)throw std::runtime_error("Invalid Sony distortion knot count");std::vector<double> v;for(int j=0;j<knots;++j)v.push_back(1+int16_t(u16(values.data()+2+j*2))/16384.);return radial(v,"Sony embedded radial distortion");}
   if((tag==330||tag==34665)&&(type==4||type==13)&&count>0&&count<=64){if(count==1)pending.push_back(offset);else{auto children=bytes(offset,count*4);for(size_t j=0;j<count;++j)pending.push_back(u32(children.data()+j*4));}}
  }
  pending.push_back(u32(entries.data()+size_t(n)*12));
 }
 throw std::runtime_error("This file has no supported Sony embedded distortion profile");
}

bool correct_lens_profile(FloatImage& image,Probe& probe,const Json& profile,double strength,bool hide,std::string& error){
 try{
  if(profile.at("version").as_int()!=1||!std::isfinite(strength)||strength<0||strength>2)throw std::runtime_error("Unsupported radial lens profile");
  const auto& values=profile.at("values").items();if(values.size()<2||values.size()>1024)throw std::runtime_error("Invalid radial lens table");std::vector<double> v;for(const auto& x:values){if(!x.is_number()||!std::isfinite(x.as_double())||x.as_double()<.1||x.as_double()>4)throw std::runtime_error("Invalid radial lens value");v.push_back(x.as_double());}
  const double cx=bounded(profile,"cx",.5,0,1),cy=bounded(profile,"cy",.5,0,1);if(strength==0)return true;
  if(image.width<2||image.height<2||image.rgb.size()!=size_t(image.width)*image.height*3)throw std::runtime_error("Invalid lens image");
  const int orientation=probe.metadata.orientation;const uint32_t w=orientation>=5?image.height:image.width,h=orientation>=5?image.width:image.height;
  const double mx=cx*(w-1),my=cy*(h-1),radius=std::hypot(std::max(mx,w-1-mx),std::max(my,h-1-my));
  std::vector<double> slopes(v.size()),delta(v.size()-1);for(size_t i=0;i<delta.size();++i)delta[i]=(v[i+1]-v[i])*(v.size()-1);slopes.front()=delta.front();slopes.back()=delta.back();for(size_t i=1;i+1<v.size();++i)slopes[i]=delta[i-1]*delta[i]<=0?0:2*delta[i-1]*delta[i]/(delta[i-1]+delta[i]);
  auto distortion=[&](double r){const double q=std::clamp(r,0.,1.)*(v.size()-1);size_t i=std::min(size_t(q),v.size()-2);double t=q-i,t2=t*t,t3=t2*t,step=1./(v.size()-1);double d=(2*t3-3*t2+1)*v[i]+(t3-2*t2+t)*step*slopes[i]+(-2*t3+3*t2)*v[i+1]+(t3-t2)*step*slopes[i+1];return 1+strength*(d-1);};
  double previous=0;for(int i=1;i<=1024;++i){double r=i/1024.,q=r*distortion(r);if(q<=previous||!std::isfinite(q))throw std::runtime_error("Lens strength folds the image; reduce it");previous=q;}
  auto mapped=[&](double x,double y,double scale){x=(x-mx)*scale;y=(y-my)*scale;const double d=distortion(std::hypot(x,y)/radius);return std::array<double,2>{mx+x*d,my+y*d};};
  auto fits=[&](double scale){for(int i=0;i<=128;++i){double t=i/128.;for(auto q:{mapped(t*(w-1),0,scale),mapped(t*(w-1),h-1,scale),mapped(0,t*(h-1),scale),mapped(w-1,t*(h-1),scale)})if(q[0]<0||q[1]<0||q[0]>w-1||q[1]>h-1)return false;}return true;};
  double scale=1;if(hide&&!fits(1)){double lo=0,hi=1;for(int i=0;i<32;++i){double mid=(lo+hi)/2;if(fits(mid))lo=mid;else hi=mid;}scale=lo;}
  if(!(scale>1e-6))throw std::runtime_error("Lens profile leaves no usable frame after hiding edges");
  std::vector<float> output(image.rgb.size());for(uint32_t y=0;y<h;++y)for(uint32_t x=0;x<w;++x){auto q=mapped(x,y,scale),source=displayed(q[0],q[1],w,h,orientation),dest=displayed(x,y,w,h,orientation);size_t pos=(size_t(dest[1])*image.width+size_t(dest[0]))*3;for(int c=0;c<3;++c)output[pos+c]=sample(image,source[0],source[1],c);}
  image.rgb=std::move(output);LensCorrectionInfo info;info.available=info.applied=info.distortion=true;info.profile=profile.at("name").as_string();info.scale=1/scale;probe.metadata.lens_correction=info;return true;
 }catch(const std::exception& e){error=std::string(kUnsupportedPrefix)+"lens profile: "+e.what();return false;}
}
}
