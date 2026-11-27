#!/usr/bin/env python3
"""Real host: local edits, both crop stages, proof/file/private export equality."""
import argparse
import json
from pathlib import Path
import struct
import tempfile
import zlib
from host_smoke import Host, write_png
from host_proof import good, tiff_pixels


def exercise(host, root):
    source = root / 'synthetic.png'
    write_png(str(source), 129, 87)
    layer = {'id': 'm', 'name': 'test', 'on': True, 'opacity': .8, 'invert': False, 'feather': .01,
             'parts': [{'kind': 'linear', 'join': 'add', 'points': [{'x': .2, 'y': 0}, {'x': .8, 'y': 0}]}],
             'deltas': {'exposure': .7, 'temperature': 8, 'tint': -5}}
    quiet = {'grain_active': False, 'glare_active': False, 'halation_active': False, 'auto_exposure': False}
    opened, _ = good(host, 'open', {'path': str(source), 'params': quiet})
    sid = opened['session']
    base = {'session': sid, 'tier': 'full', 'display': 'srgb', 'generation': 1, 'format': 'rgba16'}
    _, original = good(host, 'render_view', base)
    _, scenes = good(host, 'render_view', dict(base, params=dict(quiet, local_scene_masks=json.dumps([layer]))))
    assert original != scenes, 'scene masks were ignored'
    _, restored = good(host, 'render_view', dict(base, params=dict(quiet, local_scene_masks='')))
    assert original == restored, 'scene masks did not reset exactly'
    # The graph samples the real RGB scene stage; a red-only curve changes red
    # and luminance, not green/blue. A measurement never changes render pixels.
    identity = ','.join(str(i/128) for _ in range(5) for i in range(129))
    red_curve = ','.join(str(min(1, i/128 + (1/16 if c == 2 else 0))) for c in range(5) for i in range(129))
    def histogram(table):
        reply, _ = good(host, 'scene_latitude', {'session': sid, 'request': {'include_curve_histogram': True},
                                                'params': dict(quiet, scene_curve=table)})
        return reply['scene']['curve_histogram']
    before = histogram(identity)
    after = histogram(red_curve)
    assert before['red'] != after['red'] and before['luma'] != after['luma']
    assert before['green'] == after['green'] and before['blue'] == after['blue']
    assert histogram(identity) == before, 'curve histogram cache did not restore'
    assert all(abs(sum(before[k])-1) < 1e-8 for k in ('luma', 'red', 'green', 'blue'))
    _, after_probe = good(host, 'render_view', dict(base, params=dict(quiet, scene_curve='')))
    assert after_probe == original, 'curve measurement changed render state'
    # A saved model probability grid takes the same scene/post/export path.
    layer['parts'].append({'kind':'raster','join':'add','points':[{'x':.15,'y':.25},{'x':.8,'y':.9}],
                           'raster':{'width':2,'height':2,'values':[255,100,20,255]}})
    # Decode/scene curves remain active with film bypassed.
    curve=','.join(str(min(1,i/128+.5/16)) for _ in range(5) for i in range(129))
    _, plain=good(host,'render_view',dict(base,no_film=True,params=dict(quiet,scene_curve='')))
    _, curved=good(host,'render_view',dict(base,no_film=True,params=dict(quiet,scene_curve=curve)))
    assert curved!=plain,'bypassed film ignored the scene curve'
    good(host,'set_params',{'session':sid,'delta':{'scene_curve':''}})
    for edge in (False, True):
        params = dict(quiet, local_scene_masks=json.dumps([layer]), overscan_active=edge)
        framing = {'crop': {'x': .1, 'y': .1, 'width': .8, 'height': .8}, 'vertical': 9, 'horizontal': -5}
        geometry = {'vertical': -4, 'crop': {'x': .05, 'y': .1, 'width': .85, 'height': .8},
                    'printCrop': {'quarterTurns': 1, 'crop': {'x': .1, 'y': 0, 'width': .8, 'height': 1}}}
        request = dict(base, params=params, source_geometry=framing, geometry=geometry,
                       adjustments={'masks': [layer], 'vibrance': 15}, source_path=str(source),
                       proof_long_edge=2048, long_edge=0, tiff_compression='none', exif=False)
        for fmt in ('tiff8', 'tiff16'):
            file = root / f'local-{edge}-{fmt}.tif'
            export = dict(request, path=str(file), format=fmt, color_space='sRGB')
            proof, pixels = good(host, 'render_proof', export)
            good(host, 'export_frame', export)
            raw = tiff_pixels(file)
            codes = raw if fmt == 'tiff8' else bytes((v * 255 + 32767) // 65535 for (v,) in struct.iter_unpack('<H', raw))
            assert codes == bytes(v for i, v in enumerate(pixels) if i % 4 != 3), 'local proof differs from file'
            private = dict(export, path=str(root / f'private-{edge}-{fmt}.tif'))
            del private['session']
            good(host, 'export_frame', private)
            assert raw == tiff_pixels(Path(private['path'])), 'private export lost the local edit or crop'
        # The final crop is print-only. Changing it must reuse the negative/print.
        r, _ = good(host, 'render_view', dict(request, geometry={'printCrop': {'crop': {'x': 0, 'y': 0, 'width': .5, 'height': 1}}}))
        assert r['print_cached'], 'final crop invalidated the film'
    good(host, 'close', {'session': sid})

    # A neutral input fixture; never read the screen or a private photograph.
    gray = root / 'gray.png'
    def chunk(kind, body):
        return struct.pack('>I', len(body)) + kind + body + struct.pack('>I', zlib.crc32(kind + body) & 0xffffffff)
    gray.write_bytes(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 32, 32, 8, 2, 0, 0, 0))
                     + chunk(b'IDAT', zlib.compress((b'\0' + bytes([128, 129, 127]) * 32) * 32)) + chunk(b'IEND', b''))
    opened, _ = good(host, 'open', {'path': str(gray), 'params': quiet})
    sid = opened['session']
    wb, _ = good(host, 'pick_print_neutral', {'session': sid, 'x': .5, 'y': .5, 'no_film': True})
    r, pixels = good(host, 'render_view', dict(base, session=sid, no_film=True, display='srgb', adjustments=wb))
    sample=struct.unpack_from('<HHH',pixels)
    # Display CAT02 and two UNORM16 boundaries can differ by several codes.
    # Pin the actual neutral equation separately in its encoded working space.
    assert max(sample)-min(sample)<=16, f'print picker left a visible display cast: {sample}, {wb}'
    working = root / 'neutral-prophoto.tif'
    good(host, 'export_frame', dict(base, session=sid, no_film=True, adjustments=wb, source_path=str(gray),
                                   path=str(working), format='tiff16', color_space='prophoto', tiff_compression='none', exif=False))
    sample = struct.unpack_from('<HHH', tiff_pixels(working))
    assert max(sample)-min(sample)<=2, f'working neutral equation failed: {sample}'
    assert abs(wb['temperature']) < 100 and abs(wb['tint']) < 100
    refused, _ = host.call('pick_print_neutral', {'session': sid, 'x': 2, 'y': .5})
    assert not refused['ok'], 'picker accepted out-of-bounds coordinates'
    good(host, 'close', {'session': sid})
    print('Local edits: scene reset, masks/perspective/final crop, proof/file/private parity, print cache and neutral pick passed')


def main():
    p = argparse.ArgumentParser();p.add_argument('--host', required=True);p.add_argument('--resources', required=True);args = p.parse_args()
    host = Host([args.host, '--resources', args.resources])
    try:
        with tempfile.TemporaryDirectory(prefix='spektralab-local-edit-') as root: exercise(host, Path(root))
    finally:
        if host.p.poll() is None: good(host, 'shutdown');host.p.wait(timeout=20)


if __name__ == '__main__': main()
