"""Compare Windows film controls against public spektrafilm on one real RAW.

Supply the upstream checkout's src on PYTHONPATH and a RAW as the positional
argument. Both engines receive the very same scene-linear float32 RGB array.
"""
import argparse
from contextlib import nullcontext
from dataclasses import replace
import hashlib
import os
from pathlib import Path

import numpy as np
from PIL import Image
import rawpy
from spektrafilm.runtime.params_builder import digest_params, init_params
from spektrafilm.runtime.pipeline import SimulationPipeline

from parity_render import to_counts
from spk_ctypes import Engine
from spk_test_paths import add_engine_arguments, engine_options


def linear_frame(path, size):
    with rawpy.imread(str(path)) as raw:
        pixels = raw.postprocess(gamma=(1, 1), no_auto_bright=True, use_camera_wb=True,
                                 demosaic_algorithm=rawpy.DemosaicAlgorithm.LINEAR,
                                 output_color=rawpy.ColorSpace.sRGB, output_bps=16)
    h, w = pixels.shape[:2]
    wh = (max(1, round(w*size/max(w,h))), max(1, round(h*size/max(w,h))))
    return np.stack([np.asarray(Image.fromarray(pixels[..., c].astype('float32') / 65535)
                                .resize(wh, Image.Resampling.BOX)) for c in range(3)],axis=-1)


def cases():
    yield 'negative', {}
    for key in ('gamma_factor','gamma_factor_fast','gamma_factor_slow','gamma_factor_red',
                'gamma_factor_green','gamma_factor_blue','developer_exhaustion'):
        yield key, {'print_morph_active':True, 'print_'+key:0.55 if key=='developer_exhaustion' else 1.25}
    for family in ('black_pro_mist','pro_mist','glimmerglass','cinebloom'):
        yield 'enlarger '+family, {'enlarger_diffusion_filter_active':True,
                                    'enlarger_diffusion_filter_family':family,
                                    'enlarger_diffusion_filter_strength':1.0}
    yield 'camera', {'diffusion_filter_active':True, 'diffusion_filter_strength':1.0}
    yield 'camera + enlarger', {'diffusion_filter_active':True,'enlarger_diffusion_filter_active':True,
                                'diffusion_filter_strength':1.0,'enlarger_diffusion_filter_strength':1.0}
    yield 'Mallett 2019', {'rgb_to_raw_method':'mallett2019'}
    yield 'input compression off', {'input_gamut_active':False}
    yield 'input OKLCh', {'input_gamut_algorithm':'oklch'}
    for algo in ('off','aces_rgc','oklch','oklrab','jzazbz'):
        yield 'output '+algo, {'output_gamut_algorithm':algo}
    yield 'combined optics and chemistry', {
        'rgb_to_raw_method':'mallett2019', 'output_gamut_algorithm':'jzazbz',
        'diffusion_filter_active':True, 'diffusion_filter_strength':0.7,
        'enlarger_diffusion_filter_active':True, 'enlarger_diffusion_filter_family':'glimmerglass',
        'enlarger_diffusion_filter_halo_warmth':0.5, 'print_morph_active':True,
        'print_gamma_factor_red':1.2, 'print_developer_exhaustion':0.25}
    for black,white in ((False,False),(True,False),(False,True),(True,True)):
        yield f'slide black={int(black)} white={int(white)}', {
            'scan_film':True, 'scanner_black_correction':black, 'scanner_white_correction':white}


def reference(frame, film, changes, space):
    p=init_params(film_profile=film,print_profile='kodak_portra_endura')
    p.io.input_color_space='sRGB'
    p.io.output_color_space=space
    p.io.input_cctf_decoding=False
    p.io.output_cctf_encoding=True
    p.camera.auto_exposure=False
    p.enlarger.print_exposure_compensation=False
    p.film_render.grain.active=p.print_render.glare.active=False
    # Isolate the tested optical/chemical stage from spatial effects elsewhere.
    p.film_render.halation.active=p.film_render.dir_couplers.active=False
    for key,value in changes.items():
        if key.startswith('print_'):
            field='active' if key=='print_morph_active' else key.removeprefix('print_')
            p.print_render.density_curves_morph=replace(p.print_render.density_curves_morph, **{field:value})
        elif 'diffusion_filter_' in key:
            dest=p.enlarger if key.startswith('enlarger_') else p.camera
            name=key.split('diffusion_filter_')[1]
            setattr(dest.diffusion_filter, 'filter_family' if name=='family' else name, value)
        elif key=='rgb_to_raw_method':
            p.settings.rgb_to_raw_method=value
        elif key=='input_gamut_active':
            p.io.input_gamut_compress=replace(p.io.input_gamut_compress,active=value)
        elif key.endswith('_gamut_algorithm'):
            name=key.split('_')[0]+'_gamut_compress'
            setattr(p.io,name,replace(getattr(p.io,name),algorithm=value))
        elif key=='scan_film':
            p.io.scan_film=value
        else:
            setattr(p.scanner,key.removeprefix('scanner_'),value)
    return SimulationPipeline(digest_params(p)).process(frame.copy())


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('raw',type=Path)
    parser.add_argument('--space',choices=('sRGB', 'ProPhoto RGB'),default='sRGB')
    parser.add_argument('--size',type=int,default=384)
    parser.add_argument('--dll-directory',type=Path)
    add_engine_arguments(parser)
    args=parser.parse_args()
    frame=linear_frame(args.raw,args.size)
    grey=frame.mean(axis=2)
    gy,gx=np.gradient(grey)
    gradient=np.hypot(gx,gy)
    edges=gradient>=np.percentile(gradient,90)
    common=dict(product_defaults=True,print_stock='kodak_portra_endura',input_color_space='sRGB',
                output_color_space=args.space,input_cctf_decoding=False,output_cctf_encoding=True,
                auto_exposure=False,grain_active=False,glare_active=False,halation_active=False,
                dir_couplers_active=False)
    print('RAW SHA256',hashlib.sha256(args.raw.read_bytes()).hexdigest())
    print('Linear float32',frame.shape,hashlib.sha256(frame.tobytes()).hexdigest())
    passed=True
    baselines={}
    slide_renders={}
    dlls=os.add_dll_directory(str(args.dll_directory.resolve())) if args.dll_directory else nullcontext()
    with dlls, Engine(**engine_options(args)) as engine:
        print('Output',args.space,'on',engine.capabilities()['backend']['gpu'])
        for label,changes in cases():
            slide=changes.get('scan_film',False)
            film='fujifilm_provia_100f' if slide else 'kodak_portra_400'
            with engine.open(frame,dict(common,film_stock=film,**changes)) as job:
                native=job.render('full')[0][...,:3].astype('int32')
            if slide:
                slide_renders[(changes['scanner_black_correction'],changes['scanner_white_correction'])]=native
            ref=reference(frame,film,changes,args.space)
            if ref.shape!=frame.shape or native.shape!=frame.shape or not np.isfinite(ref).all():
                raise ValueError(f'{label}: invalid render')
            expected=to_counts(ref).astype('int32')
            error=np.abs(native-expected)
            if slide not in baselines:
                baselines[slide]=native,expected
            control,ref_control=baselines[slide]
            effect=int(np.abs(native-control).max())
            ref_effect=int(np.abs(expected-ref_control).max())
            agrees=bool(error.max()<=2 and np.count_nonzero(error>1)<=error.size*1e-5)
            baseline_case = not changes or (slide and not changes['scanner_white_correction'] and not changes['scanner_black_correction'])
            responds = baseline_case or (effect>0 and ref_effect>0)
            passed &= agrees and responds
            print(f'{label:30s} max={error.max():5}  p99={np.percentile(error,99):.0f}  '
                  f'mean={error.mean():.3f}  edge-p99={np.percentile(error[edges],99):.0f}  '
                  f'effect={effect}/{ref_effect}  {"PASS" if agrees and responds else "FAIL"}',flush=True)
        # Exercise the editor's reprint path with a previously developed slide.
        with engine.open(frame,dict(common,film_stock='fujifilm_provia_100f',scan_film=True)) as job:
            job.render('full')
            for black,white in ((True,False),(True,True),(False,True),(False,False)):
                job.set_params(dict(scanner_black_correction=black,scanner_white_correction=white))
                printed=job.render('full',reprint=True)[0][...,:3]
                cold=slide_renders[(black,white)]
                same=np.array_equal(printed,cold)
                print(f'Cached slide black={int(black)} white={int(white)} vs fresh: {"PASS" if same else "FAIL"}')
                passed &= same
    return 0 if passed else 1


if __name__=='__main__':
    raise SystemExit(main())
