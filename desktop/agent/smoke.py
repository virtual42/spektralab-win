#!/usr/bin/env python3
"""Real bundled CLI + MCP + native host; all source/store/output files are owned fixtures."""
import argparse, base64, hashlib, json, os, queue, struct, subprocess, tempfile, threading, zlib
import shutil
from pathlib import Path
from contextlib import ExitStack

def png(path):
    def chunk(name,data): return struct.pack('>I',len(data))+name+data+struct.pack('>I',zlib.crc32(name+data)&0xffffffff)
    w,h=64,48
    raw=b''.join(b'\0'+bytes(v for x in range(w) for v in (20+x*3,20+y*4,20+(x+y)%60*3)) for y in range(h))
    path.write_bytes(b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',w,h,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(raw))+chunk(b'IEND',b''))

class Lines:
    def __init__(self,args,env,log,processes):
        self.p=subprocess.Popen(args,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=log,text=True,encoding='utf-8',env=env)
        processes.callback(self.cleanup)
        self.lines=queue.Queue(); self.serial=0
        def reader():
            for line in self.p.stdout: self.lines.put(line)
        threading.Thread(target=reader,daemon=True).start()
    def send(self,method,params=None,rpc=False):
        self.serial+=1; request={'id':self.serial,'method':method,'params':params or {}}
        if rpc: request['jsonrpc']='2.0'
        self.p.stdin.write(json.dumps(request)+'\n');self.p.stdin.flush()
        reply=json.loads(self.lines.get(timeout=120)); assert reply['id']==self.serial,reply;return reply
    def cleanup(self):
        if self.p.poll() is None:
            if self.p.stdin and not self.p.stdin.closed: self.p.stdin.close()
            try: self.p.wait(timeout=10)
            except subprocess.TimeoutExpired: self.p.kill();self.p.wait(timeout=10)
    def stop(self):
        self.p.stdin.close();self.p.wait(timeout=30);assert self.p.returncode==0

def link_or_copy(source, dest):
    try:
        os.link(source, dest)
    except OSError:
        shutil.copy2(source, dest)
    return dest


def run(app,host,resources,extra_inputs=(),storage_only=False):
    app,host,resources = (p.resolve() for p in (app,host,resources))
    extra_inputs = [p.resolve() for p in extra_inputs]
    with tempfile.TemporaryDirectory(prefix='spektralab-agent-smoke-') as temp, ExitStack() as processes:
        root=Path(temp);image=root/'源图.png';png(image);digest=hashlib.sha256(image.read_bytes()).hexdigest()
        profile=root/'profile'
        data=profile/'app.spektralab.desktop'
        if (app/'portable.json').is_file():
            # The executable resolves Data beside itself. Give it a fresh portable
            # directory, even when the input is somebody's already-used test build.
            isolated=root/'portable'
            isolated.mkdir()
            for name in ('spektralab.exe','portable.json','WebView2Loader.dll'):
                link_or_copy(app/name, isolated/name)
            shutil.copytree(app/'agents',isolated/'agents',copy_function=link_or_copy)
            app=isolated
            data=app/'Data'
        access=data/'Agents/access.json'
        env=dict(os.environ,APPDATA=str(profile),XDG_DATA_HOME=str(profile),SPEKTRALAB_AGENT_APP=str(app/'spektralab.exe'),SPEKTRALAB_AGENT_HOST=str(host),SPEKTRALAB_AGENT_RESOURCES=str(resources))
        cmd=[str(app/'agents/node.exe'),str(app/'agents/agent.mjs')]
        def cli(*args,code=0):
            p=subprocess.run(cmd+list(args),env=env,text=True,encoding='utf-8',capture_output=True,timeout=120)
            assert p.returncode==code,(args,p.returncode,p.stdout,p.stderr);return json.loads(p.stdout)
        assert cli('status')['enabled'] is False
        assert cli('schema',code=2)['refused']
        if storage_only:
            access.parent.mkdir(parents=True,exist_ok=True)
            access.write_text('{"enabled":true}')
            assert cli('status')['enabled'] is True
            access.write_text('{"enabled":false}')
            assert cli('status')['enabled'] is False
            print('Bundled CLI opt-in and revocation PASS')
            return
        with (root/'stderr.log').open('w',encoding='utf-8') as log:
            m=Lines(cmd+['mcp'],env,log,processes)
            assert m.send('initialize',{'protocolVersion':'2025-06-18'},True)['result']['capabilities']['tools']=={}
            names={t['name'] for t in m.send('tools/list',rpc=True)['result']['tools']}
            assert {'get_schema','get_edit','edit_image','export_image','library_operation'} <= names
            def tool(name,args=None):return m.send('tools/call',{'name':name,'arguments':args or {}},True)['result']
            def good(name,args=None):
                r=tool(name,args);assert not r['isError'],r;return json.loads(r['content'][0]['text'])
            assert tool('get_schema')['isError']
            access.parent.mkdir(parents=True,exist_ok=True);access.write_text('{"enabled":true}')
            schema=good('get_schema');assert len(schema['fields'])>100
            # Existing invalid preferences must not silently use different pixels.
            rendering=access.parent/'rendering.json';rendering.write_text('{bad')
            assert tool('get_schema')['isError']
            rendering.write_text('{"recalculateEffectsAfterCrop":true,"diBlueCompensation":true}')
            good('get_schema')
            info=good('describe_image',{'path':str(image)});assert(info['width'],info['height'])==(64,48)
            old=good('get_edit',{'path':str(image)})
            patch={'adjustments':{'exposure':.25,'vibrance':35,'hsl':{'blue':{'saturation':-20}},
                                 'channelMixer':{'red':{'blue':15}},'curves':{'parametric':{'rgb':{'shadows':30}}}},
                   'params':{'grainActive':False,'halationActive':False,'glareActive':False}}
            good('edit_image',{'path':str(image),'patch':patch,'preview':False})
            edited=good('get_edit',{'path':str(image)});assert edited['adjustments']['exposure']==.25
            assert edited['adjustments']['vibrance']==35
            assert edited['adjustments']['hsl']['blue']['saturation']==-20
            assert edited['adjustments']['channelMixer']['red']['blue']==15
            assert edited['adjustments']['curves']['parametric']['rgb']['shadows']==30
            sidecar=list((data/'Sidecars').glob('*.spektra.json'))[0];saved=sidecar.read_bytes()
            assert tool('edit_image',{'path':str(image),'patch':{'params':{'exposureCompensationEV':9}},'preview':False})['isError']
            assert sidecar.read_bytes()==saved
            assert tool('edit_image',{'path':str(image),'patch':{'adjustments':{'curves':{'parametric':{'rgb':{'shadowSplit':.6}}}}},'preview':False})['isError']
            assert sidecar.read_bytes()==saved, 'Invalid dependent curve split replaced the saved edit'
            good('process_image',{'path':str(image),'preview':False})
            measured=good('measure_latitude',{'path':str(image)});assert 'medium'in measured and 'fit'in measured
            good('place_scene',{'path':str(image),'highlight':0,'shadow':0,'preview':False})
            preview=root/'预览.jpg';good('preview_image',{'path':str(image),'output':str(preview),'long_edge':128});assert preview.read_bytes()[:2]==b'\xff\xd8'
            before=preview.read_bytes();assert tool('preview_image',{'path':str(image),'output':str(preview)})['isError'];assert preview.read_bytes()==before
            export=good('export_image',{'path':str(image),'folder':str(root/'导出')});assert len(export['files'])==1 and Path(export['files'][0]).is_file()
            pair=root/'半格.spektrapair'
            recipe={'schemaVersion':1,'folder':str(root),'left':{'path':str(image)},'right':None,'spacingMM':1,'onStrip':False,'turned':False}
            pair.write_text(json.dumps(recipe),encoding='utf-8')
            good('get_edit',{'path':str(pair)})
            partial=good('describe_image',{'path':str(pair)});assert partial['pair_info']['left']['available']
            assert tool('preview_image',{'path':str(pair),'output':str(root/'partial.jpg')})['isError']
            recipe['right']={'path':str(image)};pair.write_text(json.dumps(recipe),encoding='utf-8')
            good('preview_image',{'path':str(pair),'output':str(root/'pair.jpg'),'long_edge':128})
            for index,source in enumerate(extra_inputs):
                info=good('describe_image',{'path':str(source)});assert info['width']>0 and info['height']>0
                good('preview_image',{'path':str(source),'output':str(root/f'extra-{index}.jpg'),'long_edge':128})
            # The bundled CLI and GUI share the real catalogue/variant API.
            catalog=root/'fixture.spkcatalog'
            good('library_operation',{'request':{'op':'create','path':str(catalog)}})
            library=good('library_operation',{'request':{'op':'import','path':str(catalog),'files':[str(image)]}})
            asset=library['document']['assets'][0]
            good('library_operation',{'request':{'op':'asset_update','path':str(catalog),'id':asset['id'],'patch':{'rating':4}}})
            variant=good('library_operation',{'request':{'op':'variant','path':str(catalog),'id':asset['id'],'name':'CLI variant'}})['document']['assets'][1]
            assert good('get_edit',{'path':variant['path']})['adjustments']['exposure']==.25
            assert good('library_operation',{'request':{'op':'get','path':str(catalog)}})['document']['assets'][0]['rating']==4
            # Another process's lease is refused; killing that process releases it.
            f=Lines([str(app/'spektralab.exe'),'--agent-files'],env,log,processes);assert f.send('begin')['ok']
            # A small global edit must preserve a photo with several confirmed AI rasters.
            masked=root/'many-masks.png';png(masked)
            encoded=base64.b64encode(bytes([127])*(512*384)).decode('ascii')
            part={'id':'selection','on':True,'kind':'raster','join':'add','points':[{'x':0,'y':0},{'x':1,'y':1}],
                  'raster':{'width':512,'height':384,'values':[],'bytes':encoded}}
            masks=[{'id':str(i),'name':str(i),'on':False,'deltas':{'exposure':1},'parts':[part]} for i in range(9)]
            doc={'schemaVersion':3,'adjustments':{'masks':masks}}
            assert len(json.dumps(doc))>2*1024*1024
            assert f.send('sidecar_save',{'path':str(masked),'value':doc})['ok']
            assert tool('get_edit',{'path':str(image)})['isError'];f.p.kill();f.p.wait(timeout=10)
            good('edit_image',{'path':str(masked),'patch':{'adjustments':{'exposure':.25}},'preview':False})
            check=Lines([str(app/'spektralab.exe'),'--agent-files'],env,log,processes)
            assert check.send('begin')['ok']
            saved=check.send('sidecar_load',{'path':str(masked)})['result']['adjustments']
            assert saved['exposure']==.25 and len(saved['masks'])==len(masks)
            assert all(m['parts'][0]['raster']['bytes']==encoded for m in saved['masks'])
            check.stop()
            assert good('get_edit',{'path':str(image)})['adjustments']['exposure']==.25
            access.write_text('{"enabled":false}');assert tool('get_edit',{'path':str(image)})['isError']
            m.stop()
        assert hashlib.sha256(image.read_bytes()).hexdigest()==digest
        assert list(root.glob('*.spektra.json'))==[],'Agent wrote sidecar beside photograph'
        assert old['decode']==edited['decode']
    print(f'Agent actual CLI/MCP: opt-in/revocation, preferences, schemas, sidecars, Process/Fit, preview/export, complete/partial pairs, library/variants, {len(extra_inputs)} extra input formats, Unicode paths, source protection and killed-process lease recovery PASS')

if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--app',type=Path,required=True);p.add_argument('--host',type=Path,required=True);p.add_argument('--resources',type=Path,required=True);p.add_argument('--extra-input',type=Path,action='append',default=[]);p.add_argument('--storage-only',action='store_true');a=p.parse_args();run(a.app,a.host,a.resources,a.extra_input,a.storage_only)
