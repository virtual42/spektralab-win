// Exact, reflect-padded convolution with spektrafilm's sampled optical PSF.
// Overlap-save tiles and partitioned kernels bound Vulkan storage on large RAWs.
#include "pipeline.hpp"
#include "diffusion_psf.hpp"
#include "timer.hpp"
#include <algorithm>
#include <bit>
#include <cmath>
#include <cstdint>

namespace spk {

bool Pipeline::node_diffusion(const Image& in, Image& out, bool printing, std::string& error) {
    const auto& filter = printing ? params_.enlarger.diffusion_filter : params_.camera.diffusion_filter;
    if (!filter.active || filter.strength <= 0 || params_.debug.deactivate_spatial_effects) {
        out = in;
        return true;
    }
    Timer timer(this, printing ? "printing.expose.diffusion_filter" : "filming.expose.diffusion_filter");
    diffusion::Psf psf;
    if (!diffusion::build_psf(filter, psf, error)) return false;
    const double pitch = pixel_size_um_;
    double bloom_max = 0;
    std::vector<float> components;
    for (const auto& exp : psf.exps) {
        const double lambda = std::max(1e-6, exp.lambda_um / pitch);
        if (exp.group == 2) bloom_max = std::max(bloom_max, lambda);
        components.push_back(float(1/lambda));
        for (double weight : exp.weight) components.push_back(float(weight/(lambda*lambda)));
    }
    const int radius = std::min(int(std::ceil(std::max(5.0,8*bloom_max))),
                                std::max(1,int(std::min(in.w,in.h))/2-1));
    const int diameter = 2*radius+1;
    const uint32_t chunk = std::min(2048, diameter);
    auto fft_size = [chunk](uint32_t n) {
        return std::bit_ceil(std::min(n+chunk-1, std::max(256u, 2*chunk)));
    };
    struct Job {
        uint32_t op, fw, fh, w, h, channel, span, vertical, inverse, components;
        int32_t kx, ky;
        uint32_t kw, kh, ox, oy, tw, th, first, printing;
        float gain[3], scatter, inv_mass[3];
    } job{};
    job.fw=fft_size(in.w); job.fh=fft_size(in.h); job.w=in.w; job.h=in.h;
    job.printing=printing; job.scatter=float(psf.p_s); job.components=uint32_t(psf.exps.size());
    for (int c=0;c<3;++c) job.gain[c]=printing ? float(print_exposure_gain_[c]) : 1.0f;
    const size_t cells=size_t(job.fw)*job.fh;
    const auto weights=gpu_->upload(components.data(), components.size()*sizeof(float), error);
    auto a=gpu_->alloc(2*cells*sizeof(float),error), b=gpu_->alloc(2*cells*sizeof(float),error);
    auto kernel=gpu_->alloc(2*cells*sizeof(float),error);
    Image accumulated;
    if (!weights || !a || !b || !kernel || !alloc_like(in,accumulated,error)) return false;
    auto dispatch = [&](uint32_t op, const gpu::BufferRef& from, const gpu::BufferRef& aux,
                        const gpu::BufferRef& to, size_t n) {
        job.op=op;
        return gpu_->dispatch("spk_diffusion_fft", {gpu::Arg::buf(from),gpu::Arg::buf(aux),
            gpu::Arg::inline_bytes(&job,1),gpu::Arg::buf(in.buf),gpu::Arg::buf(to)}, n, error);
    };
    auto fft = [&](bool inverse) {
        job.inverse=inverse;
        for (job.vertical=0; job.vertical<2; ++job.vertical) {
            const uint32_t size=job.vertical ? job.fh : job.fw;
            for (job.span=2; job.span<=size; job.span*=2) {
                if (!dispatch(4,a,weights,b,cells)) return false;
                std::swap(a,b);
            }
        }
        return true;
    };
    for (job.channel=0; job.channel<3; ++job.channel) {
        double mass=0;
        for (job.ky=-radius; job.ky<=radius; job.ky+=int(chunk)) {
            job.kh=std::min(chunk,uint32_t(radius-job.ky+1));
            for (job.kx=-radius; job.kx<=radius; job.kx+=int(chunk)) {
                job.kw=std::min(chunk,uint32_t(radius-job.kx+1));
                job.first=(job.kx==-radius && job.ky==-radius);
                if (!dispatch(1,in.buf,weights,a,cells) || !fft(false)) return false;
                std::swap(kernel,a);
                float dc;
                if (!gpu_->read(kernel.get(),0,&dc,sizeof(dc),error)) return false;
                mass+=dc;
                const uint32_t tile_w=job.fw-job.kw+1, tile_h=job.fh-job.kh+1;
                for (job.oy=0; job.oy<in.h; job.oy+=tile_h) {
                    job.th=std::min(tile_h,in.h-job.oy);
                    for (job.ox=0; job.ox<in.w; job.ox+=tile_w) {
                        job.tw=std::min(tile_w,in.w-job.ox);
                        if (!dispatch(2,in.buf,weights,a,cells) || !fft(false) ||
                            !dispatch(3,a,kernel,b,cells)) return false;
                        std::swap(a,b);
                        if (!fft(true) || !dispatch(5,a,weights,accumulated.buf,size_t(job.tw)*job.th)) return false;
                    }
                }
            }
        }
        if (!(mass>0)) { error="diffusion PSF has zero sampled energy"; return false; }
        job.inv_mass[job.channel]=float(1/mass);
    }
    return alloc_like(in,out,error) && dispatch(6,accumulated.buf,weights,out.buf,in.elements());
}
} // namespace spk
