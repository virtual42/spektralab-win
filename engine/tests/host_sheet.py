#!/usr/bin/env python3
"""Synthetic original/variant protection, shared finished-print sheet export and density."""
import argparse
import hashlib
import json
from pathlib import Path
import struct
import tempfile
from host_smoke import Host, write_png
from host_proof import good, tiff_pixels

def exercise(host, root):
    source = root / 'synthetic.png'
    write_png(str(source), 129, 87)
    original = hashlib.sha256(source.read_bytes()).hexdigest()
    variant = root / 'independent.png.spkvariant'
    variant.write_text(json.dumps({'version': 1, 'kind': 'spektralab-variant', 'source': str(source)}), encoding='utf-8')
    quiet = {'grain_active': False, 'glare_active': False, 'halation_active': False, 'auto_exposure': False}
    render = {'source_path': str(variant), 'params': quiet, 'adjustments': {'exposure': .3, 'vibrance': 20}, 'no_film': True, 'long_edge': 0, 'color_space': 'srgb', 'format': 'tiff16'}
    direct = root / 'direct.tif'
    good(host, 'export_frame', dict(render, path=str(direct)))
    for protected in (source, variant):
        response, _ = host.call('export_frame', dict(render, path=str(protected), overwrite=True))
        assert not response['ok'], 'variant export allowed source overwrite'
    request = {'path': str(root / 'sheet.tif'), 'width_mm': 12.9, 'height_mm': 8.7, 'dpi': 254, 'format': 'tiff16', 'background': '#ffffff',
               'items': [{'placement': {'x': 6.45, 'y': 4.35, 'width': 12.9, 'height': 8.7, 'angle': 0}, 'render': render}]}
    reply, _ = good(host, 'compose_sheet', request)
    assert (reply['width'], reply['height']) == (129, 87)
    expected = list(v[0] for v in struct.iter_unpack('<H', tiff_pixels(direct)))
    actual = list(v[0] for v in struct.iter_unpack('<H', tiff_pixels(Path(request['path']))))
    assert max(abs(a-b) for a, b in zip(expected, actual)) <= 2, 'sheet used a different grade or decode'
    raw = Path(request['path']).read_bytes()
    offset = struct.unpack_from('<I', raw, 4)[0]
    for i in range(struct.unpack_from('<H', raw, offset)[0]):
        tag, kind, count, at = struct.unpack_from('<HHII', raw, offset + 2 + i * 12)
        if tag in (282, 283):
            numerator, denominator = struct.unpack_from('<II', raw, at)
            assert numerator / denominator == 254, 'TIFF lost physical density'
    good(host, 'compose_sheet', dict(request, path=str(root / 'sheet.png'), format='png'))
    raw = (root / 'sheet.png').read_bytes(); at = raw.index(b'pHYs') + 4
    assert struct.unpack_from('>IIB', raw, at) == (10000, 10000, 1)
    good(host, 'compose_sheet', dict(request, path=str(root / 'sheet.jpg'), format='jpeg'))
    raw = (root / 'sheet.jpg').read_bytes(); at = raw.index(b'JFIF\0') + 7
    assert struct.unpack_from('>BHH', raw, at) == (1, 254, 254)
    response, _ = host.call('compose_sheet', request)
    assert not response['ok'], 'sheet silently replaced an existing file'
    cancelled=dict(request,path=str(root/'cancelled.tif'),progress_id='cancelled-sheet')
    good(host,'cancel',{'session':'','progress_id':'cancelled-sheet'})
    response,_=host.call('compose_sheet',cancelled)
    assert not response['ok'] and not (root/'cancelled.tif').exists(), 'cancelled sheet wrote output'
    assert hashlib.sha256(source.read_bytes()).hexdigest() == original
    print('Variant protection and sheet TIFF16/PNG/JPEG: grade, physical size, density and no-overwrite passed')

def main():
    p = argparse.ArgumentParser(); p.add_argument('--host', required=True); p.add_argument('--resources', required=True); args = p.parse_args()
    host = Host([args.host, '--resources', args.resources])
    try:
        with tempfile.TemporaryDirectory(prefix='spektralab-sheet-') as folder: exercise(host, Path(folder))
    finally:
        if host.p.poll() is None: good(host, 'shutdown'); host.p.wait(timeout=20)
if __name__ == '__main__': main()
