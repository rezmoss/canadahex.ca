import re,sys,math
sys.path.insert(0, sys.argv[1])
from pipeline.core.geo import MapProjection
proj=MapProjection(min_x=-2308.76,max_y=4802.23,margin=200)
S=sys.argv[2]
pat=re.compile(rb'<name>([A-Z]{2}\d{8})</name>.*?<coordinates>(.*?)</coordinates>',re.S)
def grab(f,box):
    la0,la1,lo0,lo1=box; out=[]
    for m in pat.finditer(open(f,'rb').read()):
        pts=[tuple(map(float,p.split(b',')[:2])) for p in m.group(2).split()]
        lo=sum(p[0] for p in pts)/len(pts); la=sum(p[1] for p in pts)/len(pts)
        if la0<la<la1 and lo0<lo<lo1: out.append(pts)
    return out
panels=[("Southern Ontario (Toronto, ~43.7°N)",f"{S}/chx/kml/CHX_EXO_ON.kml",(43.55,43.85,-79.7,-79.2)),
        ("Prairies (Saskatoon, ~52°N)",f"{S}/chx/kml/CHX_EXO_SK.kml",(51.95,52.25,-106.9,-106.4)),
        ("Baffin Island (~70°N)",f"{S}/chx/kml/CHX_EXO_NU.kml",(69.8,70.4,-72.6,-71.8)),
        ("Ellesmere Island (~80°N)",f"{S}/chx/kml/CHX_EXO_NU.kml",(79.6,80.6,-86,-84.6))]
svg=['<svg xmlns="http://www.w3.org/2000/svg" width="820" height="900" font-family="sans-serif">','<rect width="100%" height="100%" fill="#f6f3ea"/>']
for k,(title,f,box) in enumerate(panels):
    polys=[[proj(lo,la) for lo,la in p] for p in grab(f,box)]
    xs=[x for p in polys for x,_ in p]; ys=[y for p in polys for _,y in p]
    cx,cy=(min(xs)+max(xs))/2,(min(ys)+max(ys))/2
    sc=380/40  # same scale every panel: 40 km across 380 px
    ox=20+(k%2)*405; oy=(k//2)*450
    svg.append(f'<g><text x="{ox}" y="{28+oy}" font-size="15" font-weight="bold">{title}</text>')
    svg.append(f'<svg x="{ox}" y="{40+oy}" width="380" height="380"><rect width="380" height="380" fill="#fff" stroke="#999"/>')
    for p in polys:
        d=" ".join(f"{190+(x-cx)*sc:.1f},{190+(y-cy)*sc:.1f}" for x,y in p)
        svg.append(f'<polygon points="{d}" fill="#cfe3c0" stroke="#3b5" stroke-width="1"/>')
    svg.append('</svg>')
    svg.append(f'<text x="{ox}" y="{437+oy}" font-size="12">40 km across, CHX polygons in Canada Albers</text></g>')
svg.append('</svg>')
open(f"{S}/chx_in_albers.svg","w").write("\n".join(svg))
print("ok")
