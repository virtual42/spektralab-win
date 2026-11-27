#!/usr/bin/env python3
"""Owned LCP/XML/TIFF fixtures and actual source/proof/export lens correction."""
import argparse
from pathlib import Path
import struct
import tempfile
from host_smoke import Host, write_png
from host_proof import good, tiff_pixels

def exercise(host,root):
    lcp=root/'synthetic.lcp'
    lcp.write_text('''<?xml version="1.0"?><x:xmpmeta xmlns:x="adobe:ns:meta/" xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:photoshop="urn:photoshop" xmlns:stCamera="urn:camera"><rdf:RDF><rdf:Description><photoshop:CameraProfiles><rdf:Seq>
      <rdf:li stCamera:Make="Synthetic" stCamera:Model="Camera" stCamera:Lens="Test Lens" stCamera:FocalLength="50"><stCamera:PerspectiveModel stCamera:FocalLengthX="1.25" stCamera:RadialDistortParam1="0.2"/></rdf:li>
      <rdf:li><rdf:Description stCamera:Make="Synthetic" stCamera:Model="Camera" stCamera:Lens="Test Lens"><stCamera:FocalLength>100</stCamera:FocalLength><stCamera:PerspectiveModel rdf:parseType="Resource"><stCamera:FocalLengthX>2.5</stCamera:FocalLengthX><stCamera:RadialDistortParam1>0.1</stCamera:RadialDistortParam1></stCamera:PerspectiveModel></rdf:Description></rdf:li>
    </rdf:Seq></photoshop:CameraProfiles></rdf:Description></rdf:RDF></x:xmpmeta>''',encoding='utf-8')
    profiles,_=good(host,'read_lcp',{'path':str(lcp)})
    assert len(profiles)==1 and len(profiles[0]['entries'])==2
    assert profiles[0]['entries'][0]['k']==[.2,0,0] and profiles[0]['entries'][1]['fx']==2.5
    malicious=root/'entity.lcp';malicious.write_text('<!DOCTYPE x [<!ENTITY a SYSTEM "file:///private">]><x>&a;</x>')
    refused,_=host.call('read_lcp',{'path':str(malicious)});assert not refused['ok']
    folder,_=good(host,'read_lcp_directory',{'path':str(root)})
    assert len(folder['profiles'])==1 and folder['skipped']==1 and not folder['limited']
    # Minimal Sony-style TIFF knot table. No camera file or private metadata.
    sony=root/'embedded.arw';sony.write_bytes(b'II'+struct.pack('<HI',42,8)+struct.pack('<H',1)+struct.pack('<HHII',0x7037,8,4,26)+struct.pack('<I',0)+struct.pack('<hhhh',3,0,800,1600))
    embedded,_=good(host,'embedded_lens',{'path':str(sony)})
    assert embedded['values']==[1,1+800/16384,1+1600/16384]
    source=root/'synthetic.png';write_png(str(source),96,64)
    quiet={'grain_active':False,'glare_active':False,'halation_active':False,'auto_exposure':False}
    opened,_=good(host,'open',{'path':str(source),'params':quiet});sid=opened['session']
    view={'session':sid,'tier':'full','display':'srgb','generation':1,'no_film':True}
    _,original=good(host,'render_view',view)
    profile={'version':1,'name':'Synthetic radial','cx':.5,'cy':.5,'values':[1+.3*(i/128)**2 for i in range(129)]}
    decode={'lens_correction':True,'lens_profile':profile,'lens_strength':0,'lens_hide_edges':True}
    good(host,'redecode',{'session':sid,'decode':decode});_,zero=good(host,'render_view',view)
    assert zero==original,'zero lens strength changed pixels'
    decode['lens_strength']=1;good(host,'redecode',{'session':sid,'decode':decode});_,warped=good(host,'render_view',view)
    assert warped!=original,'radial correction ignored'
    path=root/'corrected.tif';request=dict(view,format='tiff16',path=str(path),source_path=str(source),decode=decode,color_space='sRGB')
    good(host,'export_frame',request);pixels=tiff_pixels(path)
    private=dict(request,path=str(root/'private.tif'));del private['session'];good(host,'export_frame',private)
    assert tiff_pixels(Path(private['path']))==pixels,'private export lost selected lens profile'
    good(host,'redecode',{'session':sid,'decode':{}});_,restored=good(host,'render_view',view);assert restored==original
    good(host,'close',{'session':sid})
    print('LCP variants, bounded XML, embedded knots, zero/reset and private source correction passed')

def main():
    p=argparse.ArgumentParser();p.add_argument('--host',required=True);p.add_argument('--resources',required=True);a=p.parse_args();host=Host([a.host,'--resources',a.resources])
    try:
        with tempfile.TemporaryDirectory(prefix='spk-lens-') as root:exercise(host,Path(root))
    finally:
        if host.p.poll() is None:good(host,'shutdown');host.p.wait(timeout=20)

if __name__=='__main__':main()
