#!/usr/bin/env python3
"""Double exposure is linear addition before film, never two finished prints."""
import argparse
from copy import deepcopy
import json
from pathlib import Path
import tempfile
from host_smoke import Host, write_png
from host_proof import good, tiff_pixels

def exercise(host,root):
    a,b=root/'a.png',root/'b.png';write_png(str(a),128,96);write_png(str(b),96,128)
    def hole(path):return {'path':str(path),'decode':{},'geometry':{},'placement':{},'autoExposure':False,'exposureEV':0}
    recipe={'schemaVersion':2,'kind':'doubleExposure','mix':.5,'aspect':4/3,'folder':str(root),'left':hole(a),'right':hole(b),'spacingMM':1,'turned':False,'onStrip':False}
    path=root/'double.spektradouble';path.write_text(json.dumps(recipe))
    quiet={'auto_exposure':False,'grain_active':False,'halation_active':False,'glare_active':False,'overscan_active':False,'overscan_pair':False}
    opened,_=good(host,'open_pair',{'path':str(path),'pair':recipe,'params':quiet});sid=opened['session']
    assert opened['width']/opened['height']==4/3
    base={'session':sid,'tier':'full','generation':1,'display':'srgb'}
    _,middle=good(host,'render_view',base)
    for method, extra in [('set_params', {'delta': {'overscan_pair': True}}),
                          ('render_view', dict(base, params={'overscan_pair': True}))]:
        refused, _ = host.call(method, dict(extra, session=sid))
        assert not refused['ok'], 'double exposure accepted half-frame edge parameters'
    pictures=[]
    for mix in (0,1):
        variant=dict(recipe,mix=mix);good(host,'update_pair',{'session':sid,'pair':variant,'params':quiet});_,pixels=good(host,'render_view',base);pictures.append(pixels)
    assert pictures[0]!=pictures[1] and all(middle!=p for p in pictures),'balance ignored'
    good(host,'update_pair',{'session':sid,'pair':recipe,'params':quiet});_,restored=good(host,'render_view',base);assert restored==middle
    # Shared film grade, scene masks/geometry, and private batch snapshot.
    recipe['left']['geometry']={'vertical':5,'horizontal':-3};good(host,'update_pair',{'session':sid,'pair':recipe,'params':quiet})
    args=dict(base,source_path=str(path),pair=recipe,params=quiet,format='tiff16',color_space='sRGB',adjustments={'exposure':.3,'vibrance':12},geometry={'printCrop':{'crop':{'x':.1,'y':.1,'width':.8,'height':.8}}})
    target=root/'double.tif';good(host,'export_frame',dict(args,path=str(target)));original=tiff_pixels(target)
    private=dict(args,path=str(root/'private.tif'));del private['session'];good(host,'export_frame',private);assert tiff_pixels(Path(private['path']))==original
    # Accidental old schema interpretation must fail rather than lay out half frames.
    bad=deepcopy(recipe);bad['schemaVersion']=1;refused,_=host.call('update_pair',{'session':sid,'pair':bad,'params':quiet});assert not refused['ok']
    good(host,'close',{'session':sid})
    print('Double source dimensions, balance/cache, source perspective, grade and private export passed')

def main():
    p=argparse.ArgumentParser();p.add_argument('--host',required=True);p.add_argument('--resources',required=True);a=p.parse_args();host=Host([a.host,'--resources',a.resources])
    try:
        with tempfile.TemporaryDirectory(prefix='spk-double-') as root:exercise(host,Path(root))
    finally:
        if host.p.poll() is None:good(host,'shutdown');host.p.wait(timeout=20)

if __name__=='__main__':main()
