#!/usr/bin/env python3
"""Synthetic HDR: live material curve, codecs, metadata and >SDR GPU readback."""
import argparse
import ctypes as c
import sys
from pathlib import Path
import tempfile
from host_smoke import Host, write_png
from host_proof import good


def exercise(host, root, resources, expect_no_codec):
    hello, _ = good(host, 'hello')
    assert set(hello['hdr_formats']) == (set() if expect_no_codec else {'jpeg', 'heif'})
    if sys.platform == 'win32':
        info, _ = good(host, 'hdr_display', {'self_test': True})
        assert info['float_target_verified'] and info['swap_chain_verified'] and info['shader_verified'], 'Native HDR drawing path failed'
    source = root / 'synthetic.png'
    write_png(str(source), 128, 96)
    quiet = {'grain_active': False, 'glare_active': False, 'halation_active': False,
             'auto_exposure': False, 'extended_dynamic_range': False}
    opened, _ = good(host, 'open', {'path': str(source), 'params': quiet})
    sid = opened['session']
    curve, _ = good(host, 'hdr_curve', {'session': sid, 'headroom': 4})
    assert len(curve['ks']) == len(curve['rho']) == 256
    assert abs(curve['top'] - 2) < 1e-6 and all(0 <= x <= 2 for x in curve['ks'])
    # Scene masks and curves do not alter the measured medium's response.
    good(host, 'set_params', {'session': sid, 'delta': {'scene_curve': ','.join(str(min(1, i/128+.03)) for _ in range(5) for i in range(129))}})
    invariant, _ = good(host, 'hdr_curve', {'session': sid, 'headroom': 4})
    assert invariant['ks'] == curve['ks'], 'photograph-local edit contaminated HDR material probe'
    good(host, 'set_params', {'session': sid, 'delta': {'scene_curve': ''}})
    codec = resources/'codecs'/'spk_hdr_codecs.dll'
    if expect_no_codec:
        assert not codec.exists()
        for fmt, hdr in [('jpeg', True), ('heif', False)]:
            path = root / ('unavailable.' + fmt)
            reply, _ = host.call('export_frame', dict(session=sid, source_path=str(source),
                params=quiet, color_space='display-p3', format=fmt, hdr=hdr, path=str(path)))
            assert not reply['ok'] and reply['error']['code'] == 'unsupported' and not path.exists(), reply
        good(host, 'close', {'session': sid})
        print('HDR capability, material curve and refusal without an installed codec passed')
        return
    dll = c.CDLL(str(codec.resolve()))
    u8 = c.POINTER(c.c_uint8)
    dll.spk_hdr_inspect.argtypes = [u8, c.c_size_t, c.POINTER(c.c_int), c.POINTER(c.c_int),
                                  c.POINTER(c.c_float), c.POINTER(c.c_float), c.c_char_p, c.c_size_t]
    base = {'session': sid, 'source_path': str(source), 'params': quiet, 'color_space': 'display-p3',
            'hdr_headroom': 4, 'quality': 95, 'long_edge': 0}
    for fmt, hdr in [('heif', False), ('jpeg', True), ('heif', True)]:
        path = root/f'{fmt}-{hdr}.{"heic" if fmt=="heif" else "jpg"}'
        response, _ = good(host, 'export_frame', dict(base, format=fmt, hdr=hdr, path=str(path)))
        assert response['hdr_gainmap'] == hdr
        if hdr:
            raw = path.read_bytes(); data = (c.c_uint8*len(raw)).from_buffer_copy(raw)
            w, h, H, peak, error = c.c_int(), c.c_int(), c.c_float(), c.c_float(), c.create_string_buffer(512)
            assert dll.spk_hdr_inspect(data, len(raw), c.byref(w), c.byref(h), c.byref(H), c.byref(peak), error, 512), error.value
            assert (w.value, h.value) == (128, 96) and abs(H.value-4) < .001
            assert peak.value > 1, 'HDR export contained only SDR pixels'
        # Verify the ordinary reader can still use the SDR base; original stays intact.
        probe, _ = good(host, 'probe', {'path': str(path)})
        assert probe['width'] == 128 and probe['height'] == 96
    # Output sizing shares the same geometry path as proof and file.
    for size, dims in [({'short_edge': 48}, (64,48)), ({'megapixels': .003072}, (64,48))]:
        path=root/f'size-{next(iter(size))}.tif'
        response,_=good(host,'export_frame',dict(base,format='tiff16',path=str(path),**size))
        assert (response['width'],response['height'])==dims
    refused,_=host.call('export_frame',dict(base,format='png',hdr=True,path=str(root/'bad.png')))
    assert not refused['ok'] and not (root/'bad.png').exists()
    good(host,'close',{'session':sid})
    print('HDR material invariance, JPEG/HEIF gain maps, SDR readback, float target and output sizes passed')


def main():
    p=argparse.ArgumentParser();p.add_argument('--host',required=True);p.add_argument('--resources',required=True)
    p.add_argument('--expect-no-codec',action='store_true');a=p.parse_args()
    host=Host([a.host,'--resources',a.resources])
    try:
        with tempfile.TemporaryDirectory(prefix='spk-hdr-') as root: exercise(host,Path(root),Path(a.resources),a.expect_no_codec)
    finally:
        if host.p.poll() is None: good(host,'shutdown');host.p.wait(timeout=20)


if __name__=='__main__':main()
