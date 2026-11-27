#!/usr/bin/env python3
"""PNG alpha, cached views, actual TIFF/proof and private/batch snapshots."""
import argparse
from pathlib import Path
import struct
import tempfile
import zlib
from host_smoke import Host, write_png
from host_proof import good, tiff_pixels


def watermark(path):
    def chunk(kind, body):
        return struct.pack('>I', len(body)) + kind + body + struct.pack('>I', zlib.crc32(kind + body) & 0xffffffff)
    row = bytes([255, 80, 20, 128]) * 8
    data = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 8, 8, 8, 6, 0, 0, 0))
    path.write_bytes(data + chunk(b'IDAT', zlib.compress((b'\0' + row) * 8)) + chunk(b'IEND', b''))


def exercise(host, root):
    source = root / 'source.png'; write_png(str(source), 96, 64)
    logo = root / 'synthetic-logo.png'; watermark(logo)
    params = {'grain_active': False, 'glare_active': False, 'halation_active': False, 'auto_exposure': False,
              'diffusion_filter_active': True, 'diffusion_filter_family': 'black_pro_mist', 'diffusion_filter_strength': .25,
              'leak_kind': 'band', 'leak_seed': 123, 'leak_amount': .5}
    opened, _ = good(host, 'open', {'path': str(source), 'params': params})
    sid = opened['session']
    base = {'session': sid, 'tier': 'full', 'display': 'srgb', 'generation': 1}
    _, baseline = good(host, 'render_view', base)
    layer = {'id': 'test', 'name': 'Synthetic', 'path': str(logo), 'enabled': True, 'stage': 'post',
             'x': .5, 'y': .6, 'scale': .4, 'opacity': .8, 'rotation': 27}
    for stage in ('base', 'post'):
        adjustments = {'exposure': .7, 'watermarks': [dict(layer, stage=stage)]}
        request = dict(base, adjustments=adjustments, source_path=str(source), params=params,
                       proof_long_edge=192, long_edge=0, tiff_compression='none', exif=False)
        shown, pixels = good(host, 'render_view', request)
        assert pixels != baseline and shown['print_cached'], 'watermark invalidated film or had no effect'
        for fmt in ('tiff8', 'tiff16'):
            file = root / f'{stage}-{fmt}.tif'
            export = dict(request, format=fmt, color_space='sRGB', path=str(file))
            proof, rgba = good(host, 'render_proof', export)
            good(host, 'export_frame', export)
            raw = tiff_pixels(file)
            codes = raw if fmt == 'tiff8' else bytes((v * 255 + 32767) // 65535 for (v,) in struct.iter_unpack('<H', raw))
            assert codes == bytes(v for i, v in enumerate(rgba) if i % 4 != 3), 'proof/file watermark pixels differ'
            private = dict(export, path=str(root / f'private-{stage}-{fmt}.tif')); del private['session']
            good(host, 'export_frame', private)
            assert tiff_pixels(file) == tiff_pixels(Path(private['path'])), 'private batch watermark differs'
    invalid = dict(base, adjustments={'watermarks': [dict(layer, path=str(root / 'missing.png'))]})
    header, payload = host.call('render_view', invalid)
    assert not header['ok'] and not payload, 'missing watermark was silently omitted'
    invalid['adjustments']['watermarks'][0]['enabled'] = False
    _, disabled = good(host, 'render_view', invalid)
    assert disabled == baseline, 'disabled watermark changed output'
    good(host, 'close', {'session': sid})
    print('Watermarks: PNG alpha + rotation, both stages, exact proof/export/private parity, cache and missing-file checks passed')


def main():
    p = argparse.ArgumentParser(); p.add_argument('--host', required=True); p.add_argument('--resources', required=True); args = p.parse_args()
    host = Host([args.host, '--resources', args.resources])
    try:
        with tempfile.TemporaryDirectory(prefix='spektralab-watermark-') as root: exercise(host, Path(root))
    finally:
        if host.p.poll() is None: good(host, 'shutdown'); host.p.wait(timeout=20)


if __name__ == '__main__': main()
