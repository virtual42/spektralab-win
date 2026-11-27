#include "bridge.h"
#include <ultrahdr_api.h>
#include <libheif/heif.h>
#include <cstdio>
#include <jpeglib.h>
#include <algorithm>
#include <cmath>
#include <bit>
#include <cstring>
#include <cstdlib>
#include <memory>
#include <setjmp.h>
#include <stdexcept>
#include <vector>
namespace {
void check(heif_error e){if(e.code!=heif_error_Ok)throw std::runtime_error(e.message);}
void check(uhdr_error_info_t e){if(e.error_code!=UHDR_CODEC_OK)throw std::runtime_error(e.has_detail?e.detail:"Ultra HDR codec error");}
struct JError{jpeg_error_mgr mgr;jmp_buf jump;char message[JMSG_LENGTH_MAX]{};};
void jpeg_error(j_common_ptr c){auto* e=reinterpret_cast<JError*>(c->err);(*c->err->format_message)(c,e->message);longjmp(e->jump,1);}
std::vector<uint8_t> jpeg(const uint8_t* rgb,uint32_t w,uint32_t h,int channels,int quality,const uint8_t* icc,size_t icc_size){
 jpeg_compress_struct c{};JError e{};unsigned char* data=nullptr;unsigned long size=0;
 c.err=jpeg_std_error(&e.mgr);e.mgr.error_exit=jpeg_error;
 if(setjmp(e.jump)){jpeg_destroy_compress(&c);std::free(data);throw std::runtime_error(e.message);}
 jpeg_create_compress(&c);jpeg_mem_dest(&c,&data,&size);c.image_width=w;c.image_height=h;c.input_components=channels;c.in_color_space=channels==1?JCS_GRAYSCALE:JCS_RGB;
 jpeg_set_defaults(&c);jpeg_set_quality(&c,quality,TRUE);if(channels==3)for(int i=0;i<3;++i)c.comp_info[i].h_samp_factor=c.comp_info[i].v_samp_factor=1;
 jpeg_start_compress(&c,TRUE);
 if(icc_size){constexpr size_t chunk=65519;size_t total=(icc_size+chunk-1)/chunk;if(total>255){jpeg_destroy_compress(&c);std::free(data);throw std::runtime_error("ICC profile too large");}
  // Profile sizes are bounded by our generated profiles. Avoid C++ objects
  // with destructors across libjpeg's longjmp boundary.
  uint8_t marker[65533];std::memcpy(marker,"ICC_PROFILE\0",12);
  for(size_t i=0;i<total;++i){size_t n=std::min(chunk,icc_size-i*chunk);marker[12]=uint8_t(i+1);marker[13]=uint8_t(total);std::memcpy(marker+14,icc+i*chunk,n);jpeg_write_marker(&c,JPEG_APP0+2,marker,unsigned(n+14));}
 }
 while(c.next_scanline<h){JSAMPROW row=const_cast<uint8_t*>(rgb+size_t(c.next_scanline)*w*channels);jpeg_write_scanlines(&c,&row,1);}
 jpeg_finish_compress(&c);std::vector<uint8_t> out(data,data+size);jpeg_destroy_compress(&c);std::free(data);return out;
}
heif_error sink(heif_context*,const void* p,size_t n,void* user){try{auto& out=*static_cast<std::vector<uint8_t>*>(user);auto b=static_cast<const uint8_t*>(p);out.insert(out.end(),b,b+n);return {heif_error_Ok,heif_suberror_Unspecified,"Success"};}catch(...){return {heif_error_Encoding_error,heif_suberror_Unspecified,"Allocation failed"};}}
std::vector<uint8_t> heif(const uint8_t* rgb,uint32_t w,uint32_t h,int quality,int p3,const uint8_t* icc,size_t ni,const uint8_t* exif,size_t ne){
 std::unique_ptr<heif_context,decltype(&heif_context_free)> ctx(heif_context_alloc(),heif_context_free);if(!ctx)throw std::bad_alloc();
 heif_encoder* raw_encoder=nullptr;check(heif_context_get_encoder_for_format(ctx.get(),heif_compression_HEVC,&raw_encoder));
 std::unique_ptr<heif_encoder,decltype(&heif_encoder_release)> encoder(raw_encoder,heif_encoder_release);check(heif_encoder_set_lossy_quality(encoder.get(),quality));
 heif_image* raw=nullptr;check(heif_image_create(w,h,heif_colorspace_RGB,heif_chroma_interleaved_RGB,&raw));std::unique_ptr<heif_image,decltype(&heif_image_release)> image(raw,heif_image_release);
 check(heif_image_add_plane(image.get(),heif_channel_interleaved,w,h,8));int stride=0;auto plane=heif_image_get_plane(image.get(),heif_channel_interleaved,&stride);if(!plane)throw std::runtime_error("HEIF plane allocation failed");
 for(uint32_t y=0;y<h;++y)std::memcpy(plane+size_t(y)*stride,rgb+size_t(y)*w*3,size_t(w)*3);
 if(ni)check(heif_image_set_raw_color_profile(image.get(),"prof",icc,ni));
 std::unique_ptr<heif_color_profile_nclx,decltype(&heif_nclx_color_profile_free)> nclx(heif_nclx_color_profile_alloc(),heif_nclx_color_profile_free);
 check(heif_nclx_color_profile_set_color_primaries(nclx.get(),p3?12:1));check(heif_nclx_color_profile_set_transfer_characteristics(nclx.get(),13));check(heif_nclx_color_profile_set_matrix_coefficients(nclx.get(),1));nclx->full_range_flag=1;
 check(heif_image_set_nclx_color_profile(image.get(),nclx.get()));
 std::unique_ptr<heif_encoding_options,decltype(&heif_encoding_options_free)> options(heif_encoding_options_alloc(),heif_encoding_options_free);options->save_two_colr_boxes_when_ICC_and_nclx_available=1;options->output_nclx_profile=nclx.get();
 heif_image_handle* raw_handle=nullptr;check(heif_context_encode_image(ctx.get(),image.get(),encoder.get(),options.get(),&raw_handle));std::unique_ptr<heif_image_handle,decltype(&heif_image_handle_release)> handle(raw_handle,heif_image_handle_release);
 if(ne)check(heif_context_add_exif_metadata(ctx.get(),handle.get(),exif,int(ne)));
 std::vector<uint8_t> out;heif_writer writer{1,sink};check(heif_context_write(ctx.get(),&writer,&out));return out;
}
void error_text(char* p,size_t n,const char* s){if(p&&n)std::snprintf(p,n,"%s",s);}
uint16_t to_half(float v){uint32_t b=std::bit_cast<uint32_t>(v),sign=(b>>16)&0x8000;int e=int((b>>23)&255)-127+15;uint32_t m=b&0x7fffff;if(e<=0)return uint16_t(sign|(e < -10?0:((m|0x800000)>>(14-e))));if(e>=31)return uint16_t(sign|0x7bff);return uint16_t(sign|std::min(0x7bffu,(uint32_t(e)<<10)+((m+0x1000)>>13)));}
float half(uint16_t h){const int sign=h>>15,exp=(h>>10)&31,m=h&1023;float x=exp==0?std::ldexp(float(m),-24):exp==31?65504.f:std::ldexp(float(m+1024),exp-25);return sign?-x:x;}
}
int spk_hdr_encode(int format,const uint8_t* rgb,const uint8_t* gain,uint32_t w,uint32_t h,int quality,int p3,float headroom,const uint8_t* icc,size_t ni,const uint8_t* exif,size_t ne,uint8_t** output,size_t* size,char* error,size_t en){
 if(output)*output=nullptr;if(size)*size=0;
 try{
  if(!output||!size||!rgb||!w||!h||w>65535||h>65535||uint64_t(w)*h>256000000||quality<1||quality>100||format<0||format>2||ni>16*1024*1024||ne>65500)throw std::runtime_error("Invalid HDR codec input");
  std::vector<uint8_t> out;
  if(format==0)out=heif(rgb,w,h,quality,p3,icc,ni,exif,ne);
  else{
   if(!gain||!std::isfinite(headroom)||headroom<=1||headroom>16)throw std::runtime_error("Invalid HDR gain map");
   auto base=jpeg(rgb,w,h,3,quality,icc,ni),map=jpeg(gain,w,h,1,100,nullptr,0);
   std::unique_ptr<uhdr_codec_private_t,decltype(&uhdr_release_encoder)> enc(uhdr_create_encoder(),uhdr_release_encoder);if(!enc)throw std::bad_alloc();
   uhdr_compressed_image_t bi{base.data(),base.size(),base.size(),p3?UHDR_CG_DISPLAY_P3:UHDR_CG_BT_709,UHDR_CT_SRGB,UHDR_CR_FULL_RANGE};
   uhdr_compressed_image_t gi{map.data(),map.size(),map.size(),UHDR_CG_UNSPECIFIED,UHDR_CT_UNSPECIFIED,UHDR_CR_UNSPECIFIED};
   uhdr_gainmap_metadata_t m{};for(int i=0;i<3;++i){m.max_content_boost[i]=headroom;m.min_content_boost[i]=1;m.gamma[i]=1;}m.hdr_capacity_min=1;m.hdr_capacity_max=headroom;m.use_base_cg=1;
   std::vector<uint8_t> rgba;std::vector<uint16_t> hdr;
   if(format==1){check(uhdr_enc_set_compressed_image(enc.get(),&bi,UHDR_BASE_IMG));check(uhdr_enc_set_gainmap_image(enc.get(),&gi,&m));}
   else {
    rgba.resize(size_t(w)*h*4);hdr.resize(rgba.size());
    for(size_t j=0;j<size_t(w)*h;++j){const float g=std::pow(headroom,gain[j]/255.f);for(int c=0;c<3;++c){rgba[j*4+c]=rgb[j*3+c];const float v=rgb[j*3+c]/255.f;hdr[j*4+c]=to_half((v<=.04045f?v/12.92f:std::pow((v+.055f)/1.055f,2.4f))*g);}rgba[j*4+3]=255;hdr[j*4+3]=to_half(1);}
    uhdr_raw_image_t sr{UHDR_IMG_FMT_32bppRGBA8888,bi.cg,UHDR_CT_SRGB,UHDR_CR_FULL_RANGE,w,h,{rgba.data(),nullptr,nullptr},{w,0,0}};
    uhdr_raw_image_t hr{UHDR_IMG_FMT_64bppRGBAHalfFloat,bi.cg,UHDR_CT_LINEAR,UHDR_CR_FULL_RANGE,w,h,{hdr.data(),nullptr,nullptr},{w,0,0}};
    check(uhdr_enc_set_raw_image(enc.get(),&sr,UHDR_SDR_IMG));check(uhdr_enc_set_raw_image(enc.get(),&hr,UHDR_HDR_IMG));
    check(uhdr_enc_set_preset(enc.get(),UHDR_USAGE_REALTIME));check(uhdr_enc_set_gainmap_scale_factor(enc.get(),1));check(uhdr_enc_set_using_multi_channel_gainmap(enc.get(),0));check(uhdr_enc_set_min_max_content_boost(enc.get(),1,headroom));check(uhdr_enc_set_target_display_peak_brightness(enc.get(),203*headroom));
   }
   check(uhdr_enc_set_output_format(enc.get(),format==1?UHDR_CODEC_JPG:UHDR_CODEC_HEIF));check(uhdr_enc_set_quality(enc.get(),quality,UHDR_BASE_IMG));check(uhdr_enc_set_quality(enc.get(),100,UHDR_GAIN_MAP_IMG));
   std::vector<uint8_t> exif_app1;if(ne){exif_app1={'E','x','i','f',0,0};exif_app1.insert(exif_app1.end(),exif,exif+ne);uhdr_mem_block_t block{exif_app1.data(),exif_app1.size(),exif_app1.size()};check(uhdr_enc_set_exif_data(enc.get(),&block));}
   check(uhdr_encode(enc.get()));auto* encoded=uhdr_get_encoded_stream(enc.get());if(!encoded||!encoded->data_sz)throw std::runtime_error("Empty HDR output");auto bytes=static_cast<uint8_t*>(encoded->data);out.assign(bytes,bytes+encoded->data_sz);
  }
  auto* allocated=static_cast<uint8_t*>(std::malloc(out.size()));if(!allocated)throw std::bad_alloc();std::memcpy(allocated,out.data(),out.size());*output=allocated;*size=out.size();return 1;
 }catch(const std::exception& e){error_text(error,en,e.what());return 0;}catch(...){error_text(error,en,"HDR codec failed");return 0;}
}
void spk_hdr_free(void* data){std::free(data);}
int spk_hdr_inspect(const uint8_t* bytes,size_t size,int* w,int* h,float* headroom,float* peak,char* error,size_t en){
 try{
  std::unique_ptr<uhdr_codec_private_t,decltype(&uhdr_release_decoder)> dec(uhdr_create_decoder(),uhdr_release_decoder);
  uhdr_compressed_image_t image{const_cast<uint8_t*>(bytes),size,size,UHDR_CG_UNSPECIFIED,UHDR_CT_UNSPECIFIED,UHDR_CR_UNSPECIFIED};
  check(uhdr_dec_set_image(dec.get(),&image));check(uhdr_dec_set_out_img_format(dec.get(),UHDR_IMG_FMT_64bppRGBAHalfFloat));check(uhdr_dec_set_out_color_transfer(dec.get(),UHDR_CT_LINEAR));check(uhdr_dec_set_out_max_display_boost(dec.get(),16));check(uhdr_dec_probe(dec.get()));*w=uhdr_dec_get_image_width(dec.get());*h=uhdr_dec_get_image_height(dec.get());auto* meta=uhdr_dec_get_gainmap_metadata(dec.get());if(!meta)throw std::runtime_error("Missing gain metadata");*headroom=meta->hdr_capacity_max;
  check(uhdr_decode(dec.get()));auto* decoded=uhdr_get_decoded_image(dec.get());if(!decoded)throw std::runtime_error("No HDR decode");
  *peak=0;for(unsigned y=0;y<decoded->h;++y){auto* row=static_cast<uint16_t*>(decoded->planes[0])+size_t(y)*decoded->stride[0]*4;for(unsigned x=0;x<decoded->w;++x)for(int c=0;c<3;++c)*peak=std::max(*peak,half(row[x*4+c]));}return 1;
 }catch(const std::exception& e){error_text(error,en,e.what());return 0;}catch(...){error_text(error,en,"HDR decode failed");return 0;}
}
