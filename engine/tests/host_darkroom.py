"""Exercise the Windows grading path with generated RAW and encoded inputs."""
import argparse
import base64
import json
import struct
import tempfile
import time
from pathlib import Path
from host_proof import good, tiff_pixels
from host_smoke import Host, write_png, write_dng_without_preview

def classic_controls(host, view, base, width, height, layer, quiet):
    metadata, _ = good(host, 'render_view', view)
    frame = metadata.get('mask_frame', {})
    assert (frame.get('width'), frame.get('height')) == (width, height), 'missing source coordinates for drawing on the print'
    assert len(frame['source']) == len(frame['gate']) == 9

    def render(mask):
        return good(host, 'render_view', dict(view, adjustments={'masks':[mask]}))[1]

    def codes(data):
        return memoryview(data).cast('H')

    def difference(left, right):
        return sum(abs(a-b) for a,b in zip(codes(left), codes(right)))

    # A pen lift starts a separate path. Erasing this brush leaves earlier components intact.
    left = {'kind':'brush','join':'add','points':[{'x':.22,'y':.52}],'radius':.08,'hardness':.9,'flow':1}
    right = dict(left, points=[{'x':.78,'y':.52}])
    erase = dict(right, erase=True)
    def brush_pixels(parts):
        return render(dict(layer, grade={}, deltas={'exposure':1.0}, parts=parts))
    separate = brush_pixels([left,right])
    joined = brush_pixels([dict(left, additionalStrokes=[right])])
    assert joined == separate and joined != brush_pixels([left]), 'split paths changed or lost the second stroke'
    assert joined != brush_pixels([dict(left,points=left['points']+right['points'])]), 'pen lift connected the strokes'
    # Fractional brush borders are partially erased. Compare the same brush with its erased
    # centre against a fully painted sibling to verify that the sibling stays intact.
    previous = brush_pixels([right])
    restored = brush_pixels([right,dict(left, additionalStrokes=[right,erase])])
    x,y=int(.78*width),int(.52*height)
    offset=(width*y+x)*8
    assert restored[offset:offset+8] == previous[offset:offset+8] != base[offset:offset+8]
    assert brush_pixels([dict(left,additionalStrokes=[right,erase])])[offset:offset+8] == base[offset:offset+8]
    for grade in ({'localHue':35}, {'shadowLum':-50}, {'middleLum':35}, {'lightLum':-60}, {'sharpen':-85}):
        assert render(dict(layer, grade=grade)) != base, ('inactive local control', grade)
    hue = dict(layer, grade={'localHue':40})
    assert render(dict(hue, amount=0)) == base
    levels = [difference(base, render(dict(hue, amount=a))) for a in (50,100,150)]
    assert 0 < levels[0] < levels[1] < levels[2], ('layer amount', levels)
    assert render(dict(hue, opacity=0, amount=200)) == base

    _, guide = good(host, 'render_view', dict(view, working_sample=True, long_edge=min(256,width), format='rgba8'))
    def swatch(x, y, light):
        index = 4*(y*width+x)
        return {'rgb':[v/255 for v in guide[index:index+3]], 'range':.12, 'widths':[1,1,1],
                'hue':0, 'saturation':0, 'luminance':light}

    first, second = swatch(width*3//4, height//4, 35), swatch(width*3//4, height*3//4, -50)
    one = render(dict(layer, grade={'swatches':[first]}))
    two = render(dict(layer, grade={'swatches':[second]}))
    both = render(dict(layer, grade={'swatches':[first, second]}))
    assert len({base,one,two,both}) == 4, 'independent point colors did not both change the output'
    for axis in range(3):
        widths = [1,1,1]
        widths[axis] = .1
        assert render(dict(layer, grade={'swatches':[dict(first, widths=widths)]})) != one, ('inactive swatch width',axis)
    legacy = render(dict(layer, grade={'sample':first['rgb'],'tolerance':.12,'pointLight':35}))
    migrated = render(dict(layer, grade={'swatches':[dict(first, legacy=True)]}))
    assert max(abs(a-b) for a,b in zip(codes(legacy),codes(migrated))) <= 3, 'legacy point color changed'
    # PNG includes bright and dark patches. A broad mask isolates the input-tone decision.
    full = dict(layer, grade={}, parts=[], invert=True)
    # Both directions must affect the finished image. The same operation at
    # full coverage is the same correction as the global tool.
    for key in ('blackPoint', 'whitePoint'):
        for amount in (-25,25):
            isolated=render(dict(full,deltas={key:amount}))
            whole=good(host,'render_view',dict(view,adjustments={key:amount}))[1]
            assert isolated != base, (key,amount,'neutral output')
            assert isolated == whole, (key,amount,'mask/global mismatch')
    for blending in (0,50,100):
        wheel={'midtones':{'hue':210,'saturation':.4,'luminance':.2}}
        whole=good(host,'render_view',dict(view,adjustments={'colorBalance':wheel,'grade':{'blend':blending}}))[1]
        isolated=render(dict(full,grade={'middleHue':210,'middleSat':40,'middleLum':20,'blend':blending}))
        assert isolated==whole and isolated!=base, ('midtone wheel',blending)
    for count in (8,9,32,100):
        stack=[dict(full,id=str(i),deltas={'exposure':.001}) for i in range(count)]
        for scene_stage in (False,True):
            def stack_pixels(layers):
                req=dict(view,params=dict(quiet,local_scene_masks=json.dumps(layers))) if scene_stage else dict(view,adjustments={'masks':layers})
                return good(host,'render_view',req)[1]
            with_all=stack_pixels(stack)
            removed=[dict(m,on=False) if i==count-1 else m for i,m in enumerate(stack)]
            assert with_all!=stack_pixels(removed), ('lost last mask',scene_stage,count)
    rgb_curve={'red':{'points':[[0,0],[.5,.7],[1,1]]}}
    assert render(dict(full,grade={'channelCurves':rgb_curve}))!=base,'local channel curve did not render'
    def scene(deltas,amount=100):
        params = dict(quiet, local_scene_masks=json.dumps([dict(full,deltas=deltas,amount=amount)]))
        return good(host,'render_view',dict(view,params=params))[1]
    shadows, lights = scene({'shadows':65}), scene({'highlights':65})
    assert len({shadows,lights,base}) == 3, 'scene highlights and shadows are not independent'
    assert scene({'shadows':65},0) == base
    film_view = dict(view, no_film=False)
    def film(deltas):
        params = dict(quiet, local_scene_masks=json.dumps([dict(full, deltas=deltas)]))
        return good(host,'render_view',dict(film_view,params=params))[1]
    neutral_film = film({})
    film_shadows, film_lights = film({'shadows':65}), film({'highlights':65})
    def patch_change(changed, position):
        x, y = int(width*position), int(height*position)
        begin = 8*(y*width+x)
        return difference(changed[begin:begin+32],neutral_film[begin:begin+32])
    assert patch_change(film_shadows,.15) > patch_change(film_lights,.15), 'shadow placement did not favor dark input to film'
    assert patch_change(film_lights,.85) > patch_change(film_shadows,.85), 'highlight placement did not favor bright input to film'
    good(host,'render_view',dict(view,params=dict(quiet,local_scene_masks='[]')))
    return dict(hue, grade={'localHue':18,'swatches':[first,second],'middleLum':25,'sharpen':-40},amount=120)


def exercise(host,root):
    quiet={'grain_active':False,'glare_active':False,'halation_active':False,'auto_exposure':False}
    shape={'kind':'raster','on':True,'join':'add','points':[{'x':0,'y':0},{'x':1,'y':1}],
           'raster':{'width':4,'height':2,'values':[],'bytes':base64.b64encode(bytes([0,0,255,255]*2)).decode()}}
    local={'id':'layer','on':True,'opacity':1,'parts':[shape],'deltas':{},'grade':{'glow':70,'pointLight':20,'sample':[.4,.3,.25]}}
    for name,writer in [('encoded.png',write_png),('raw.dng',write_dng_without_preview)]:
        image=root/name;writer(str(image),256,160)
        opened,_=good(host,'open',{'path':str(image),'params':quiet})
        sid=opened['session'];view={'session':sid,'tier':'full','display':'srgb','format':'rgba16','no_film':True}
        _,base=good(host,'render_view',view)
        _,neutral=good(host,'render_view',{**view,'adjustments':{'grade':{}}});assert base==neutral
        _,masked=good(host,'render_view',{**view,'adjustments':{'masks':[local]}})
        w=opened['width'];assert base!=masked,'grade-only selection had no effect'
        for y in range(opened['height']):
            start=y*w*8
            assert base[start:start+w//5*8]==masked[start:start+w//5*8],'local grade leaked outside mask'
        grade={'texture':35,'clarity':24,'sharpen':40,'dehaze':12,'glow':20,'pointSat':15,'sample':[.4,.3,.25],'monochrome':True,'mix':[25,0,-15,0,0,0,0,0]}
        output_layer = classic_controls(host,view,base,w,opened['height'],local,quiet) if name=='encoded.png' else local
        adjustments={'grade':grade,'masks':[output_layer]}
        geometry={'quarterTurns':1,'printCrop':{'crop':{'x':0,'y':.1,'width':1,'height':.62}}}
        export={'source_path':str(image),'params':quiet,'no_film':True,'session':sid,'adjustments':adjustments,'geometry':geometry,'format':'tiff8','color_space':'sRGB','display':'srgb','long_edge':110,'proof_long_edge':200,'generation':4}
        proof,pix=good(host,'render_proof',export)
        p=root/(name+'-single.tif');good(host,'export_frame',{**export,'path':str(p)})
        single=tiff_pixels(p);rgb=bytes(v for i,v in enumerate(pix) if i%4!=3);assert len(rgb)==len(single) and max(abs(a-b) for a,b in zip(single,rgb))<=1,'proof/file mismatch'
        del export['session'];p=root/(name+'-batch.tif');good(host,'export_frame',{**export,'path':str(p)})
        assert tiff_pixels(p)==single,'batch/private export mismatch'
        req={**view,'working_sample':True,'long_edge':96,'format':'rgba8'};meta,guide=good(host,'render_view',req);assert meta['image']['color_space']=='ProPhoto RGB'
        capture={'noise':45,'primaries':[20,-14,0,0,0,0]}
        good(host,'redecode',{'session':sid,'decode':{'capture':capture}});_,changed=good(host,'render_view',view);assert changed!=base
        good(host,'redecode',{'session':sid,'decode':{}});_,restored=good(host,'render_view',view);assert restored==base
        scene=dict(local,grade={'inputNoise':100});_,cleaned=good(host,'render_view',{**view,'params':dict(quiet,local_scene_masks=json.dumps([scene]))});assert cleaned!=base
        good(host,'close',{'session':sid})
    print('RAW and PNG: neutral repeatability, masked finishing, proof/single/private TIFF, input calibration and noise passed')
if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--host',required=True);parser.add_argument('--resources',required=True);args=parser.parse_args()
    h=Host([args.host,'--resources',args.resources])
    try:
        with tempfile.TemporaryDirectory() as d:exercise(h,Path(d))
    finally:
        if h.p.poll() is None:good(h,'shutdown');h.p.wait(timeout=20)
