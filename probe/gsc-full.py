# Read-only GET of Search Console URLs and every sitemap page. No writes, no secrets.
import re, urllib.request, urllib.parse, urllib.error, time, collections, html
UA='OutreachNest-IndexAudit/1.0 (getoutreachnest.com)'
class NR(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*a): return None
op=urllib.request.build_opener(NR)
def once(u):
    try:
        r=op.open(urllib.request.Request(u,headers={'User-Agent':UA}),timeout=25); return r.status,r.headers,r.read().decode('utf-8','replace')
    except urllib.error.HTTPError as e: return e.code,e.headers,e.read().decode('utf-8','replace')
    except Exception as e: return 0,{},type(e).__name__
def fetch(u):
    chain=[]; cur=u
    for _ in range(10):
        s,h,b=once(cur); chain.append(s)
        if 300<=s<400 and h.get('Location'): cur=urllib.parse.urljoin(cur,h['Location']); continue
        break
    m=re.search(r'<link[^>]*rel=["\']canonical["\'][^>]*>',b,re.I); can=re.search(r'href=["\']([^"\']*)',m.group(0)).group(1) if m else ''
    mr=re.search(r'<meta[^>]*name=["\']robots["\'][^>]*>',b,re.I); rob=re.search(r'content=["\']([^"\']*)',mr.group(0)).group(1) if mr else ''
    text=re.sub(r'(?is)<(script|style|nav|footer|header)[^>]*>.*?</\1>',' ',b); words=len(html.unescape(re.sub(r'<[^>]+>',' ',text)).split())
    return dict(chain='>'.join(map(str,chain)),final=cur,can=can,rob=rob,x=(h.get('X-Robots-Tag') or ''),words=words,body=b,status=chain[-1])
# robots.txt: Googlebot group if present, else *; longest match wins, allow wins ties
rb={}
def rules(origin):
    if origin not in rb:
        s,_,b=once(origin+'/robots.txt')
        if 300<=s<400: s,_,b=once('https://getoutreachnest.com/robots.txt')
        groups=collections.defaultdict(list); agents=[]; started=False
        for line in b.splitlines():
            line=line.split('#')[0].strip()
            if ':' not in line: continue
            k,v=[x.strip() for x in line.split(':',1)]; k=k.lower()
            if k=='user-agent':
                if started: agents=[]; started=False
                agents.append(v.lower())
            elif k in('allow','disallow'):
                started=True
                if v:
                    for a in agents: groups[a].append((k,v))
        rb[origin]=(s,groups.get('googlebot',groups.get('*',[])))
    return rb[origin]
def allowed(u):
    p=urllib.parse.urlsplit(u); path=(p.path or '/')+('?'+p.query if p.query else '')
    best=(0,True)
    for k,v in rules(p.scheme+'://'+p.netloc)[1]:
        rx='^'+re.escape(v).replace(r'\*','.*').replace(r'\$','$')
        if re.match(rx,path):
            c=(len(v),k=='allow')
            if c>best: best=c
    return best[1]
A='https://getoutreachnest.com'
sm=fetch(A+'/sitemap.xml'); locs=[html.unescape(x.strip()) for x in re.findall(r'<loc>(.*?)</loc>',sm['body'],re.S)]
pages={u:fetch(u) for u in locs}
inbound=collections.defaultdict(set)
for u,r in pages.items():
    for h in re.findall(r'<a\b[^>]*?href=["\']([^"\'#]+)',r['body'],re.I):
        t=urllib.parse.urljoin(r['final'],html.unescape(h))
        if t!=u: inbound[t].add(u)
badlinks=sorted(t for t in inbound if t.startswith(('https://getoutreachnest.com','http://getoutreachnest.com','https://www.getoutreachnest.com')) and t not in pages)
def short(u): return u.replace(A+':8443','{8443}').replace(A,'~')
out={}
S=[]
S.append(f"sitemap_status={sm['chain']} urls={len(locs)} unique={len(set(locs))} robots_status={rules(A)[0]} rules={rules(A)[1]}")
ok=[u for u,r in pages.items() if r['chain']=='200' and r['can']==u and 'noindex' not in (r['rob']+r['x']).lower() and allowed(u)]
S.append(f"sitemap_ok(200,self-canonical,indexable,allowed)={len(ok)}/{len(pages)}")
for u,r in pages.items():
    if u not in ok: S.append(f"sitemap_problem {short(u)} {r['chain']} can={short(r['can'])} rob={r['rob']} x={r['x']}")
S.append('min_static_inlinks: '+'; '.join(f"{short(u)}={len(inbound[u])}" for u in sorted(pages,key=lambda u:len(inbound[u]))[:15]))
S.append('lowest_words: '+'; '.join(f"{short(u)}={pages[u]['words']}" for u in sorted(pages,key=lambda u:pages[u]['words'])[:8]))
S.append('pages_linked_but_not_in_sitemap: '+'; '.join(f"{short(t)}(from {len(inbound[t])})" for t in badlinks[:40]))
rows=[]
for line in open('probe/gsc-urls.txt'):
    g,u=line.split()
    r=fetch(u); f=r['final']
    rows.append(f"{g}|{short(u)}|{r['chain']}|{short(f) if f!=u else '='}|can={'self' if r['can']==u else ('=final' if r['can']==f else short(r['can']) or '-')}|rob={r['rob'] or '-'}|x={r['x'] or '-'}|allow={'y' if allowed(u) else 'N'}/{'y' if allowed(f) else 'N'}|sm={'y' if u in pages else 'n'}/{'y' if f in pages else 'n'}|w={r['words']}")
    time.sleep(0.3)
def emit(title,lines):
    chunk=[]; n=0; i=1
    for l in lines:
        if n+len(l)>3500 and chunk:
            print(f"::notice title={title}{i}::"+'%0A'.join(chunk)); chunk=[]; n=0; i+=1
        chunk.append(l.replace('%','%25')); n+=len(l)
    print(f"::notice title={title}{i}::"+'%0A'.join(chunk))
import sys
emit(sys.argv[1], S if sys.argv[1]=='S' else (rows[:70] if sys.argv[1]=='A' else rows[70:]))
for l in (S+rows): print(l)
