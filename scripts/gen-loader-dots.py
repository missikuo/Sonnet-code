import re, math, json, random
src=open(__import__('os').path.join(__import__('os').path.dirname(__file__),'..','src/components/visual/Loader.tsx')).read()
block=src[src.index('export const LOADER_STROKES'):src.index('} as const satisfies')]
kinds={}
cur=None
for line in block.splitlines():
    m=re.match(r"\s+(\w+): \[$",line)
    if m: cur=m.group(1); kinds[cur]=[]; continue
    m=re.match(r"\s+\['([^']+)'(, 1)?\],",line)
    if m and cur: kinds[cur].append((m.group(1), bool(m.group(2))))
def tok(d): return re.findall(r'[MLHVACQZmlhvacqz]|-?\d*\.?\d+',d)
def arc_pts(x1,y1,rx,ry,phi,fa,fs,x2,y2,n=48):
    phi=math.radians(phi); c,s=math.cos(phi),math.sin(phi)
    dx,dy=(x1-x2)/2,(y1-y2)/2; x1p=c*dx+s*dy; y1p=-s*dx+c*dy
    lam=(x1p**2)/(rx**2)+(y1p**2)/(ry**2)
    if lam>1: rx*=math.sqrt(lam); ry*=math.sqrt(lam)
    num=rx*rx*ry*ry-rx*rx*y1p*y1p-ry*ry*x1p*x1p; den=rx*rx*y1p*y1p+ry*ry*x1p*x1p
    co=math.sqrt(max(0,num/den)) if den else 0
    if fa==fs: co=-co
    cxp=co*rx*y1p/ry; cyp=-co*ry*x1p/rx
    cx=c*cxp-s*cyp+(x1+x2)/2; cy=s*cxp+c*cyp+(y1+y2)/2
    def ang(u,v):
        a=math.atan2(u[0]*v[1]-u[1]*v[0],u[0]*v[0]+u[1]*v[1]); return a
    t1=ang((1,0),((x1p-cxp)/rx,(y1p-cyp)/ry))
    dt=ang(((x1p-cxp)/rx,(y1p-cyp)/ry),((-x1p-cxp)/rx,(-y1p-cyp)/ry))
    if not fs and dt>0: dt-=2*math.pi
    if fs and dt<0: dt+=2*math.pi
    out=[]
    for i in range(1,n+1):
        t=t1+dt*i/n
        out.append((cx+rx*math.cos(t)*c-ry*math.sin(t)*s, cy+rx*math.cos(t)*s+ry*math.sin(t)*c))
    return out
def poly(d):
    t=tok(d); i=0; cmd=None; x=y=0; pts=[]
    def num():
        nonlocal i; v=float(t[i]); i+=1; return v
    while i<len(t):
        if re.match('[A-Za-z]',t[i]): cmd=t[i]; i+=1
        if cmd=='M': x,y=num(),num(); pts.append((x,y)); cmd='L'
        elif cmd=='L': x,y=num(),num(); pts.append((x,y))
        elif cmd=='H': x=num(); pts.append((x,y))
        elif cmd=='V': y=num(); pts.append((x,y))
        elif cmd=='Q':
            qx,qy,ex,ey=num(),num(),num(),num()
            for k in range(1,25):
                u=k/24; pts.append(((1-u)**2*x+2*(1-u)*u*qx+u*u*ex,(1-u)**2*y+2*(1-u)*u*qy+u*u*ey))
            x,y=ex,ey
        elif cmd=='C':
            ax,ay,bx,by,ex,ey=[num() for _ in range(6)]
            for k in range(1,33):
                u=k/32; m=1-u
                pts.append((m**3*x+3*m*m*u*ax+3*m*u*u*bx+u**3*ex, m**3*y+3*m*m*u*ay+3*m*u*u*by+u**3*ey))
            x,y=ex,ey
        elif cmd=='A':
            rx,ry,ph,fa,fs,ex,ey=[num() for _ in range(7)]
            pts+=arc_pts(x,y,rx,ry,ph,int(fa),int(fs),ex,ey); x,y=ex,ey
        else: raise Exception(cmd)
    return pts
def resample(pts,step):
    out=[]; acc=0; 
    segs=list(zip(pts,pts[1:]))
    total=sum(math.dist(a,b) for a,b in segs)
    n=max(1,round(total/step)); spacing=total/n
    target=0; walked=0
    for a,b in segs:
        L=math.dist(a,b)
        while L>0 and target<=walked+L+1e-9:
            u=(target-walked)/L; px=a[0]+(b[0]-a[0])*u; py=a[1]+(b[1]-a[1])*u
            out.append((px,py,math.degrees(math.atan2(b[1]-a[1],b[0]-a[0])))); target+=spacing
        walked+=L
    return out
res={}
for g in (2,3,4):
    res[g]={}
    for k,strokes in kinds.items():
        rnd=random.Random(hash((k,g))%9973)
        seen=set(); dots=[]; order=0
        for si,(d,acc) in enumerate(strokes):
            for (px,py,ang) in resample(poly(d), g*0.9):
                cx=round((px)/g)*g; cy=round((py)/g)*g
                cx=min(max(cx,0),24); cy=min(max(cy,0),24)
                key=(cx,cy)
                if key in seen: continue
                seen.add(key)
                dots.append([cx, cy, round(ang+rnd.uniform(-14,14)), round(rnd.uniform(.82,1.12),2), 1 if acc else 0, order, si]); order+=1
        res[g][k]=dots
ts="// 由 scripts/gen-loader-dots.py 生成：把 LOADER_STROKES 按落笔顺序栅格化成墨点。\n// [x, y, 角度°, 尺寸系数, 是否强调笔, 落笔序号, 所属笔画]\nexport type InkDot = readonly [number, number, number, number, 0 | 1, number, number]\n\nexport const INK_DOTS: Record<2 | 3 | 4, Record<string, readonly InkDot[]>> = "+json.dumps({g:res[g] for g in res}, separators=(',',':'))+" as never\n"
open(__import__('os').path.join(__import__('os').path.dirname(__file__),'..','src/components/visual/loaderDots.ts'),'w').write(ts)
print({g:{k:len(v) for k,v in res[g].items()} for g in res})
