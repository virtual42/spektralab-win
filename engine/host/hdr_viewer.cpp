#include "hdr_viewer.hpp"
#include "hdr_gain.hpp"
#include <algorithm>
#include <array>
#include <cmath>
#include <future>
#include <memory>
#include <mutex>
#include <thread>
#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <windowsx.h>
#include <d3d11.h>
#include <d3dcompiler.h>
#include <dxgi1_6.h>
#include <wrl/client.h>
namespace spkhost {
namespace {
using Microsoft::WRL::ComPtr;
using spk::Json;
void checked(HRESULT hr,const char* message){if(FAILED(hr))throw std::runtime_error(message);}
struct Monitor{bool hdr=false;float peak=80,white=80;};
Monitor monitor(HMONITOR target){
 Monitor result;ComPtr<IDXGIFactory1> factory;checked(CreateDXGIFactory1(IID_PPV_ARGS(&factory)),"DXGI unavailable");
 for(UINT a=0;;++a){ComPtr<IDXGIAdapter1> adapter;if(factory->EnumAdapters1(a,&adapter)==DXGI_ERROR_NOT_FOUND)break;
  for(UINT o=0;;++o){ComPtr<IDXGIOutput> output;if(adapter->EnumOutputs(o,&output)==DXGI_ERROR_NOT_FOUND)break;ComPtr<IDXGIOutput6> output6;if(FAILED(output.As(&output6)))continue;DXGI_OUTPUT_DESC1 d{};if(FAILED(output6->GetDesc1(&d))||d.Monitor!=target)continue;
   result.hdr=d.ColorSpace==DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020;result.peak=d.MaxLuminance>0?d.MaxLuminance:80;
  }
 }
 // Read the current per-monitor SDR white setting; never change HDR settings.
 MONITORINFOEXW mi{};mi.cbSize=sizeof mi;GetMonitorInfoW(target,&mi);UINT32 np=0,nm=0;
 if(GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS,&np,&nm)==ERROR_SUCCESS){std::vector<DISPLAYCONFIG_PATH_INFO> paths(np);std::vector<DISPLAYCONFIG_MODE_INFO> modes(nm);
  if(QueryDisplayConfig(QDC_ONLY_ACTIVE_PATHS,&np,paths.data(),&nm,modes.data(),nullptr)==ERROR_SUCCESS)for(UINT32 i=0;i<np;++i){auto& p=paths[i];DISPLAYCONFIG_SOURCE_DEVICE_NAME name{};name.header={DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME,sizeof name,p.sourceInfo.adapterId,p.sourceInfo.id};
   if(DisplayConfigGetDeviceInfo(&name.header)!=ERROR_SUCCESS||wcscmp(name.viewGdiDeviceName,mi.szDevice)!=0)continue;
   DISPLAYCONFIG_SDR_WHITE_LEVEL white{};white.header={DISPLAYCONFIG_DEVICE_INFO_GET_SDR_WHITE_LEVEL,sizeof white,p.targetInfo.adapterId,p.targetInfo.id};
   if(DisplayConfigGetDeviceInfo(&white.header)==ERROR_SUCCESS&&white.SDRWhiteLevel>0)result.white=80.f*white.SDRWhiteLevel/1000.f;
  }
 }
 return result;
}
Json monitor_json(Monitor m){Json j=Json::object();j.set("hdr_active",Json(m.hdr));j.set("peak_nits",Json(double(m.peak)));j.set("sdr_white_nits",Json(double(m.white)));j.set("headroom",Json(double(m.hdr?std::max(1.f,m.peak/m.white):1.f)));return j;}
struct Device{
 ComPtr<ID3D11Device> device;ComPtr<ID3D11DeviceContext> context;
 Device(){D3D_FEATURE_LEVEL level;checked(D3D11CreateDevice(nullptr,D3D_DRIVER_TYPE_HARDWARE,nullptr,D3D11_CREATE_DEVICE_BGRA_SUPPORT,nullptr,0,D3D11_SDK_VERSION,&device,&level,&context),"D3D11 device creation failed");}
};
constexpr char shader[]=R"(
Texture2D<float4> picture:register(t0);SamplerState linearClamp:register(s0);
cbuffer View:register(b0){float2 viewport;float2 image;float zoom;float2 pan;float white;float strength;float peak;float2 padding;};
float4 vertex(uint id:SV_VertexID):SV_Position{return float4(id==2?3:-1,id==1?3:-1,0,1);}
float4 pixel(float4 position:SV_Position):SV_Target{
 float2 uv=(position.xy-viewport*.5-pan)/(image*zoom)+.5;
 if(any(uv<0)||any(uv>1))return float4(.075*white,.075*white,.075*white,1);
 float4 p=picture.Sample(linearClamp,uv);return float4(p.rgb*exp2(p.a*strength)*white,1);
})";
struct Viewer:Device{
 HWND window=nullptr;uint32_t width,height;float headroom;bool follow,toggle,compare=false,fit=true,drag=false;float zoom=1,panx=0,pany=0;POINT last{};Monitor screen;std::string language="en";
 ComPtr<IDXGISwapChain3> chain;ComPtr<ID3D11RenderTargetView> target;ComPtr<ID3D11ShaderResourceView> texture;ComPtr<ID3D11VertexShader> vs;ComPtr<ID3D11PixelShader> ps;ComPtr<ID3D11Buffer> constants;ComPtr<ID3D11SamplerState> sampler;
 Viewer(uint32_t w,uint32_t h,float H,bool f,bool t):width(w),height(h),headroom(H),follow(f),toggle(t){}
 ~Viewer(){if(window)DestroyWindow(window);}
 static LRESULT CALLBACK proc(HWND window,UINT message,WPARAM wp,LPARAM lp){
  auto* self=reinterpret_cast<Viewer*>(GetWindowLongPtrW(window,GWLP_USERDATA));if(message==WM_NCCREATE){self=static_cast<Viewer*>(reinterpret_cast<CREATESTRUCTW*>(lp)->lpCreateParams);self->window=window;SetWindowLongPtrW(window,GWLP_USERDATA,reinterpret_cast<LONG_PTR>(self));}
  if(!self)return DefWindowProcW(window,message,wp,lp);
  try{switch(message){
   case WM_ERASEBKGND:return 1;
   case WM_PAINT:{PAINTSTRUCT p;BeginPaint(window,&p);self->draw();EndPaint(window,&p);return 0;}
   case WM_SIZE:self->resize();return 0;
   case WM_MOVE:case WM_DISPLAYCHANGE:case WM_TIMER:self->refresh();self->draw();return 0;
   case WM_KEYDOWN:if(wp==VK_ESCAPE){DestroyWindow(window);return 0;}if(wp==VK_SPACE&&!(lp&(1LL<<30)))self->compare=self->toggle?!self->compare:true;if(wp=='F'){self->fit=true;self->panx=self->pany=0;}if(wp=='1'){self->fit=false;self->zoom=1;self->panx=self->pany=0;}self->draw();return 0;
   case WM_KEYUP:if(wp==VK_SPACE&&!self->toggle){self->compare=false;self->draw();}return 0;
   case WM_KILLFOCUS:if(!self->toggle)self->compare=false;self->drag=false;ReleaseCapture();self->draw();return 0;
   case WM_MOUSEWHEEL:self->fit=false;self->zoom=std::clamp(self->zoom*std::pow(1.2f,GET_WHEEL_DELTA_WPARAM(wp)/120.f),.01f,16.f);self->draw();return 0;
   case WM_LBUTTONDOWN:self->last={GET_X_LPARAM(lp),GET_Y_LPARAM(lp)};self->drag=true;SetCapture(window);return 0;
   case WM_LBUTTONUP:self->drag=false;ReleaseCapture();return 0;
   case WM_MOUSEMOVE:if(self->drag){self->panx+=GET_X_LPARAM(lp)-self->last.x;self->pany+=GET_Y_LPARAM(lp)-self->last.y;self->last={GET_X_LPARAM(lp),GET_Y_LPARAM(lp)};self->draw();}return 0;
   case WM_DESTROY:self->window=nullptr;PostQuitMessage(0);return 0;
  }}catch(...){SetWindowTextW(window,L"SpektraLab HDR — 显示设备发生变化，请关闭并重新打开");}
  return DefWindowProcW(window,message,wp,lp);
 }
 void setup(const std::vector<float>& pixels,bool visible=true){
  WNDCLASSEXW wc{sizeof wc};wc.style=CS_HREDRAW|CS_VREDRAW;wc.lpfnWndProc=proc;wc.hInstance=GetModuleHandleW(nullptr);wc.hCursor=LoadCursorW(nullptr,MAKEINTRESOURCEW(32512));wc.lpszClassName=L"SpektraLabNativeHDR";RegisterClassExW(&wc);
  if(!CreateWindowExW(0,wc.lpszClassName,L"SpektraLab HDR",WS_OVERLAPPEDWINDOW,CW_USEDEFAULT,CW_USEDEFAULT,1200,800,nullptr,nullptr,wc.hInstance,this))throw std::runtime_error("Cannot create HDR view");
  ComPtr<IDXGIDevice> dxgi;checked(device.As(&dxgi),"DXGI device unavailable");ComPtr<IDXGIAdapter> adapter;checked(dxgi->GetAdapter(&adapter),"DXGI adapter unavailable");ComPtr<IDXGIFactory2> factory;checked(adapter->GetParent(IID_PPV_ARGS(&factory)),"DXGI factory unavailable");
  DXGI_SWAP_CHAIN_DESC1 desc{};desc.Format=DXGI_FORMAT_R16G16B16A16_FLOAT;desc.SampleDesc.Count=1;desc.BufferUsage=DXGI_USAGE_RENDER_TARGET_OUTPUT;desc.BufferCount=2;desc.SwapEffect=DXGI_SWAP_EFFECT_FLIP_DISCARD;
  ComPtr<IDXGISwapChain1> raw;checked(factory->CreateSwapChainForHwnd(device.Get(),window,&desc,nullptr,nullptr,&raw),"Cannot create float HDR swap chain");checked(raw.As(&chain),"HDR swap chain version unavailable");checked(chain->SetColorSpace1(DXGI_COLOR_SPACE_RGB_FULL_G10_NONE_P709),"Cannot select scRGB HDR color space");factory->MakeWindowAssociation(window,DXGI_MWA_NO_ALT_ENTER);
  D3D11_TEXTURE2D_DESC td{};td.Width=width;td.Height=height;td.MipLevels=td.ArraySize=1;td.Format=DXGI_FORMAT_R32G32B32A32_FLOAT;td.SampleDesc.Count=1;td.Usage=D3D11_USAGE_IMMUTABLE;td.BindFlags=D3D11_BIND_SHADER_RESOURCE;D3D11_SUBRESOURCE_DATA data{pixels.data(),width*16,0};ComPtr<ID3D11Texture2D> image;checked(device->CreateTexture2D(&td,&data,&image),"HDR image exceeds device texture capacity");checked(device->CreateShaderResourceView(image.Get(),nullptr,&texture),"HDR texture view failed");
  ComPtr<ID3DBlob> code,error;checked(D3DCompile(shader,sizeof(shader),nullptr,nullptr,nullptr,"vertex","vs_5_0",0,0,&code,&error),"HDR vertex shader failed");checked(device->CreateVertexShader(code->GetBufferPointer(),code->GetBufferSize(),nullptr,&vs),"HDR vertex program failed");code.Reset();error.Reset();checked(D3DCompile(shader,sizeof(shader),nullptr,nullptr,nullptr,"pixel","ps_5_0",0,0,&code,&error),"HDR pixel shader failed");checked(device->CreatePixelShader(code->GetBufferPointer(),code->GetBufferSize(),nullptr,&ps),"HDR pixel program failed");
  D3D11_BUFFER_DESC bd{};bd.ByteWidth=48;bd.Usage=D3D11_USAGE_DEFAULT;bd.BindFlags=D3D11_BIND_CONSTANT_BUFFER;checked(device->CreateBuffer(&bd,nullptr,&constants),"HDR constants failed");D3D11_SAMPLER_DESC sd{};sd.Filter=D3D11_FILTER_MIN_MAG_MIP_LINEAR;sd.AddressU=sd.AddressV=sd.AddressW=D3D11_TEXTURE_ADDRESS_CLAMP;sd.MaxLOD=D3D11_FLOAT32_MAX;checked(device->CreateSamplerState(&sd,&sampler),"HDR sampler failed");
  refresh();resize();if(visible){SetTimer(window,1,1000,nullptr);ShowWindow(window,SW_SHOW);UpdateWindow(window);}
 }
 void refresh(){
  if(!window)return;screen=monitor(MonitorFromWindow(window,MONITOR_DEFAULTTONEAREST));wchar_t title[320];
  const wchar_t* format=L"SpektraLab HDR · %ls · Peak %.0f nit / SDR white %.0f nit · F Fit · 1 Actual size · Space SDR";
  const wchar_t* state=screen.hdr?L"HDR enabled":L"SDR display";
  if(language=="ja"){format=L"SpektraLab HDR · %ls · ピーク %.0f nit / SDR 白 %.0f nit · F 全体 · 1 実寸 · Space SDR";state=screen.hdr?L"HDR 有効":L"SDR ディスプレイ";}
  else if(language=="zh-Hant"){format=L"SpektraLab HDR · %ls · 顯示峰值 %.0f nit / SDR 白 %.0f nit · F 適應 · 1 原尺寸 · 空格 SDR 對比";state=screen.hdr?L"HDR 已啟用":L"顯示器為 SDR";}
  else if(language.rfind("zh",0)==0){format=L"SpektraLab HDR · %ls · 显示峰值 %.0f nit / SDR 白 %.0f nit · F 适应 · 1 原尺寸 · 空格 SDR 对比";state=screen.hdr?L"HDR 已启用":L"显示器为 SDR";}
  std::swprintf(title,320,format,state,screen.peak,screen.white);SetWindowTextW(window,title);
 }
 void resize(){if(!chain||!window)return;RECT r;GetClientRect(window,&r);if(r.right<=0||r.bottom<=0)return;context->OMSetRenderTargets(0,nullptr,nullptr);target.Reset();checked(chain->ResizeBuffers(0,r.right,r.bottom,DXGI_FORMAT_UNKNOWN,0),"HDR resize failed");ComPtr<ID3D11Texture2D> back;checked(chain->GetBuffer(0,IID_PPV_ARGS(&back)),"HDR back buffer failed");checked(device->CreateRenderTargetView(back.Get(),nullptr,&target),"HDR render target failed");draw();}
 void draw(bool present=true){if(!chain||!target||!window)return;RECT r;GetClientRect(window,&r);const float w=float(r.right),h=float(r.bottom);if(w<=0||h<=0)return;if(fit)zoom=std::min(w/width,h/height);
  const float capacity=screen.hdr?(follow?std::min(headroom,std::max(1.f,screen.peak/screen.white)):headroom):1.f;
  const float factor=compare?0:std::clamp(std::log2(capacity)/std::log2(headroom),0.f,1.f);float data[12]={w,h,float(width),float(height),zoom,panx,pany,screen.white/80.f,factor,capacity,0,0};context->UpdateSubresource(constants.Get(),0,nullptr,data,0,0);
  D3D11_VIEWPORT vp{0,0,w,h,0,1};context->RSSetViewports(1,&vp);auto* rt=target.Get();context->OMSetRenderTargets(1,&rt,nullptr);context->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);context->VSSetShader(vs.Get(),nullptr,0);context->PSSetShader(ps.Get(),nullptr,0);auto* cb=constants.Get();context->PSSetConstantBuffers(0,1,&cb);auto* tx=texture.Get();context->PSSetShaderResources(0,1,&tx);auto* sp=sampler.Get();context->PSSetSamplers(0,1,&sp);context->Draw(3,0);if(present)checked(chain->Present(1,0),"HDR present failed");
 }
};
// The stop event belongs to this thread instance: a closed window's recycled
// HWND (or a recycled thread ID) must never receive a later close request.
struct RunningViewer{std::thread thread;HANDLE stop=nullptr;~RunningViewer(){close();}void close(){if(thread.joinable()){SetEvent(stop);thread.join();}if(stop)CloseHandle(stop);stop=nullptr;}};
RunningViewer running;
std::mutex viewer_mutex;
}
spk::Json hdr_display_info(){return monitor_json(monitor(MonitorFromPoint({0,0},MONITOR_DEFAULTTOPRIMARY)));}
void show_hdr_viewer(std::vector<uint8_t> pixels,std::vector<uint8_t> gain,uint32_t w,uint32_t h,float headroom,bool follow,bool toggle,const std::string& language){
 if(pixels.size()!=size_t(w)*h*8||gain.size()!=size_t(w)*h||!std::isfinite(headroom)||headroom<=1||headroom>16)throw std::runtime_error("Invalid HDR view frame");
 std::vector<float> image(size_t(w)*h*4);for(size_t i=0;i<size_t(w)*h;++i){float p[3];for(int c=0;c<3;++c)p[c]=hdr_decode((pixels[i*8+c*2]+256u*pixels[i*8+c*2+1])/65535.f);
  // Linear Display P3 D65 -> scRGB/sRGB D65, preserving negative primaries.
  image[i*4]=1.2249402f*p[0]-.2249402f*p[1];image[i*4+1]=-.04205695f*p[0]+1.04205695f*p[1];image[i*4+2]=-.01963755f*p[0]-.07863605f*p[1]+1.0982736f*p[2];image[i*4+3]=gain[i]/255.f*std::log2(headroom);
 }
 std::lock_guard<std::mutex> lock(viewer_mutex);running.close();
 running.stop=CreateEventW(nullptr,TRUE,FALSE,nullptr);if(!running.stop)throw std::runtime_error("HDR close event failed");
 std::promise<void> ready;auto result=ready.get_future();HANDLE stop=running.stop;
 running.thread=std::thread([w,h,headroom,follow,toggle,language,stop,image=std::move(image),ready=std::move(ready)]()mutable{
  try{Viewer view(w,h,headroom,follow,toggle);view.language=language;view.setup(image);image.clear();image.shrink_to_fit();ready.set_value();bool done=false;
   while(!done&&MsgWaitForMultipleObjects(1,&stop,FALSE,INFINITE,QS_ALLINPUT)!=WAIT_OBJECT_0){MSG msg;while(PeekMessageW(&msg,nullptr,0,0,PM_REMOVE)){if(msg.message==WM_QUIT){done=true;break;}TranslateMessage(&msg);DispatchMessageW(&msg);}}
  }catch(...){try{ready.set_exception(std::current_exception());}catch(...){}}
 });
 try{result.get();}catch(...){running.close();throw;}

}
spk::Json hdr_viewer_self_test(){
 // A float render target and GPU readback prove >1 is retained; this does not
 // assert that a user's display is currently in HDR mode.
 Device d;D3D11_TEXTURE2D_DESC td{};td.Width=td.Height=4;td.MipLevels=td.ArraySize=1;td.Format=DXGI_FORMAT_R16G16B16A16_FLOAT;td.SampleDesc.Count=1;td.Usage=D3D11_USAGE_DEFAULT;td.BindFlags=D3D11_BIND_RENDER_TARGET;ComPtr<ID3D11Texture2D> gpu;checked(d.device->CreateTexture2D(&td,nullptr,&gpu),"HDR test texture failed");ComPtr<ID3D11RenderTargetView> rt;checked(d.device->CreateRenderTargetView(gpu.Get(),nullptr,&rt),"HDR test target failed");float value[4]={4,2,1,1};d.context->ClearRenderTargetView(rt.Get(),value);td.Usage=D3D11_USAGE_STAGING;td.BindFlags=0;td.CPUAccessFlags=D3D11_CPU_ACCESS_READ;ComPtr<ID3D11Texture2D> cpu;checked(d.device->CreateTexture2D(&td,nullptr,&cpu),"HDR test readback failed");d.context->CopyResource(cpu.Get(),gpu.Get());D3D11_MAPPED_SUBRESOURCE m;checked(d.context->Map(cpu.Get(),0,D3D11_MAP_READ,0,&m),"HDR test map failed");auto* p=static_cast<uint16_t*>(m.pData);bool ok=p[0]==0x4400&&p[1]==0x4000&&p[2]==0x3c00;d.context->Unmap(cpu.Get(),0);if(!ok)throw std::runtime_error("HDR float output was clipped");
 // Exercise the actual shader and scRGB swap chain in a hidden window on its
 // own thread. Read back before Present; no display setting or visible UI changes.
 auto rendered=std::async(std::launch::async,[]{
  Viewer view(4,4,4,false,false);std::vector<float> image(4*4*4);
  for(size_t i=0;i<16;++i){image[i*4]=.8f;image[i*4+1]=.4f;image[i*4+2]=.2f;image[i*4+3]=2;}
  view.setup(image,false);view.screen={true,320,80};view.draw(false);
  ComPtr<ID3D11Texture2D> back;checked(view.chain->GetBuffer(0,IID_PPV_ARGS(&back)),"HDR shader readback buffer failed");D3D11_TEXTURE2D_DESC td;back->GetDesc(&td);td.Usage=D3D11_USAGE_STAGING;td.BindFlags=td.MiscFlags=0;td.CPUAccessFlags=D3D11_CPU_ACCESS_READ;
  ComPtr<ID3D11Texture2D> cpu;checked(view.device->CreateTexture2D(&td,nullptr,&cpu),"HDR shader staging failed");view.context->CopyResource(cpu.Get(),back.Get());D3D11_MAPPED_SUBRESOURCE map;checked(view.context->Map(cpu.Get(),0,D3D11_MAP_READ,0,&map),"HDR shader map failed");
  auto* sample=reinterpret_cast<uint16_t*>(static_cast<uint8_t*>(map.pData)+(td.Height/2)*map.RowPitch)+(td.Width/2)*4;
  bool ok=sample[0]>0x4200&&sample[0]<0x4300&&sample[1]>0x3c00&&sample[2]<0x3c00;view.context->Unmap(cpu.Get(),0);if(!ok)throw std::runtime_error("HDR shader output was clipped or incorrectly sampled");
 });rendered.get();
 Json result=hdr_display_info();result.set("float_target_verified",Json(true));result.set("swap_chain_verified",Json(true));result.set("shader_verified",Json(true));return result;
}
}
#else
namespace spkhost {
spk::Json hdr_display_info(){return spk::Json::object();}
void show_hdr_viewer(std::vector<uint8_t>,std::vector<uint8_t>,uint32_t,uint32_t,float,bool,bool,const std::string&){throw std::runtime_error("Native HDR viewer is Windows-only");}
spk::Json hdr_viewer_self_test(){throw std::runtime_error("D3D11 unavailable");}
}
#endif
