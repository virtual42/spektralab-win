#!/usr/bin/env python3
"""Bundled DLL loading through normal and Tauri-style Windows resource paths.

Uses a generated picture, no camera files, downloads or Python ML packages.
The fixture has no expected object: success proves runtime/model loading.
"""
import argparse
import base64
import os
import shutil
from pathlib import Path
import tempfile
from host_smoke import Host, write_png
from host_proof import good


def check_model_cache(executable, resources, sources):
    """Count real ONNX calls, including a class absent from a synthetic scene."""
    os.environ['SPEKTRALAB_INFERENCE_TRACE'] = '1'
    host = Host([executable, '--resources', resources])
    try:
        for source in sources:
            opened, _ = good(host, 'open', {'path': str(Path(source).resolve())})
            sid = opened['session']
            results = {}
            for target, x in [('object', .16), ('object', .16), ('object', .36), ('object', .16),
                              ('sky', 0), ('water', 0), ('sky', 0), ('depth', 0), ('depth', 0)]:
                recipe = {'target': target, 'deviceDepth': False}
                if target == 'object':
                    recipe.update(prompt='box', points=[{'x': x, 'y': .28}, {'x': .68, 'y': .8}])
                reply, _ = host.call('segment_source', {'session': sid, 'recipe': recipe})
                if reply['ok']:
                    result = reply['result']
                    assert len(base64.b64decode(result['bytes'], validate=True)) == result['width'] * result['height'] > 0
                else:
                    result = reply['error']
                    assert target != 'depth' and result['message'] == 'No matching target in this photo', result
                key = (target, x)
                if key in results:
                    assert results[key] == result, 'Reusing a prediction changed the mask'
                results[key] = result
            good(host, 'close', {'session': sid})
    finally:
        host.p.stdin.close()
        host.p.wait(30)
    models = {'slimsam-encoder.onnx': 1, 'slimsam-decoder.onnx': 2, 'landscape.onnx': 1, 'depth-small.onnx': 1}
    for filename, per_source in models.items():
        count = sum(line.endswith('inference-run ' + filename) for line in host.stderr)
        assert count == per_source * len(sources), (filename, count)
    print('Verified mask pixels or the expected no-target result and inference counts for', len(sources), 'sources')


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--host', required=True)
    p.add_argument('--resources', required=True)
    p.add_argument('--expect-missing', action='store_true')
    p.add_argument('--cache-sources', metavar='IMAGE', nargs='+', help='Check prediction reuse with the complete offline models')
    a = p.parse_args()
    resources = str(Path(a.resources).resolve())
    if a.cache_sources:
        check_model_cache(a.host, resources, a.cache_sources)
        return

    def verbatim(path):
        if path.startswith('\\\\?\\'):
            return path
        return '\\\\?\\UNC\\' + path[2:] if path.startswith('\\\\') else '\\\\?\\' + path

    def link_or_copy(source, destination):
        try:
            os.link(source, destination)
        except OSError:
            shutil.copyfile(source, destination)

    with tempfile.TemporaryDirectory(prefix='spk-inference-') as tmp:
        root = Path(tmp)
        variants = [resources]
        if os.name == 'nt':
            # A short path with a verbatim prefix does not exercise MAX_PATH.
            # Keep the executable in place and test actual loader/model paths.
            variants.append(verbatim(resources))
            long_dir = root / '中文模型目录'
            while len(str(long_dir / 'inference' / 'onnxruntime.dll')) < 275:
                long_dir /= 'portable-resource-path'
            shutil.copytree(verbatim(resources), verbatim(str(long_dir)), copy_function=link_or_copy)
            variants.extend([str(long_dir), verbatim(str(long_dir))])
        source = root / 'synthetic.png'
        write_png(str(source), 96, 64)
        comparison = root / 'wide.png'
        write_png(str(comparison), 1200, 800)
        for index, path in enumerate(variants):
            host = Host([a.host, '--resources', path])
            try:
                hello, _ = good(host, 'hello', {})
                assert 'segment_source' in hello['methods'], 'Inference assets must be bundled for this test'
                quiet = {'grain_active': False, 'glare_active': False, 'auto_exposure': False}
                opened, _ = good(host, 'open', {'path': str(source), 'params': quiet})
                if index == 0:
                    parent, _ = good(host, 'open', {'path': str(comparison), 'params': quiet})
                    preview, _ = good(host, 'open', {'path': str(comparison), 'params': quiet, 'preview_of': parent['session']})
                    assert (parent['width'], parent['height']) == (1200, 800)
                    assert (preview['width'], preview['height']) == (800, 533)
                    # Cancel an actual foreground Vulkan view, then reuse the same
                    # session to ensure a partially rendered result never becomes a valid cache.
                    sid = parent['session']
                    view = {'session': sid, 'tier': 'full', 'long_edge': 256, 'generation': 1}
                    job = host.send('render_view', dict(view, progress_id='stop-view'))
                    while True:
                        ev, _ = host.read_frame()
                        assert ev.get('id') != job, 'Expected the native view progress event'
                        if ev.get('stage') == 'view' and ev.get('progress_id') == 'stop-view':
                            break
                    good(host, 'cancel', {'session': sid, 'progress_id': 'stop-view'})
                    assert host.wait(job)[0]['error']['code'] == 'cancelled'
                    image, pixels = good(host, 'render_view', view)
                    assert image['image']['width'] == 256 and pixels
                    good(host, 'close', {'session': preview['session']})
                    good(host, 'close', {'session': parent['session']})
                if a.expect_missing:
                    response, _ = host.call('segment_source', {'session': opened['session']})
                    assert not response['ok'] and 'model is missing' in response['error']['message']
                else:
                    sid = opened['session']
                    # Control requests must not wait behind an ONNX run. Wait for the
                    # actual inference phase so a cancel of a queued job cannot pass.
                    job = host.send('segment_source', {'session': sid, 'progress_id': 'cancel-test'})
                    while True:
                        event, _ = host.read_frame()
                        assert event.get('id') != job, 'recognition monopolized the engine worker'
                        if event.get('stage') == 'mask-detection':
                            assert (event['guide_width'], event['guide_height']) == (96, 64)
                            break
                    control = host.send('get_params', {'session': sid})
                    assert host.wait(control)[0]['ok'] and job not in host.early
                    good(host, 'cancel', {'session': sid, 'progress_id': 'cancel-test'})
                    assert host.wait(job)[0]['error']['code'] == 'cancelled'
                    result, _ = good(host, 'segment_source', {'session': sid})
                    assert result['model'] == 'MaskRCNN-12 / COCO 80'
                    assert isinstance(result['instances'], list)
                # The codec loader shared the exact path bug; test its actual
                # export boundary as well, not a separate ctypes DLL load.
                if 'heif' in hello.get('hdr_formats', []):
                    output = root / f'codec-{index}.heic'
                    good(host, 'export_frame', {'session': opened['session'], 'source_path': str(source),
                         'params': quiet, 'format': 'heif', 'path': str(output), 'no_film': True})
                    assert output.stat().st_size > 100
                print(f'Bundled inference/codec path variant {index + 1}: passed', flush=True)
            finally:
                if host.p.poll() is None:
                    good(host, 'shutdown')
                    host.p.wait(timeout=20)


if __name__ == '__main__':
    main()
