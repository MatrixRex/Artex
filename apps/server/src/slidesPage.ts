/** The page a slide card holds (docs/review-pages.md §2): one self-contained HTML file (pictures embedded, inline CSS
 *  and JS, no network) that shows a deck of 16:9 slides, and its poster (slide 1) drawn by sharp. Both place things with
 *  layOut, so the board picture matches the page. The slide is laid out at 1600 × 900 and scaled to the window. */
import sharp from 'sharp'
import { SLIDE_H, SLIDE_W, type SlideLayout } from '@studio/core'

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

/** A picture the page embeds. n: its version number on its card. */
export interface PicView {
  src: string
  w: number
  h: number
  label: string
  prompt: string
  n: number
  op: string
}

/** A slide as it is drawn: every box in slide units. */
export interface SlideView {
  id: string
  layout: SlideLayout
  title?: string
  text?: string
  titleBox?: Box
  textBox?: Box
  items: { pic: string; box: Box; caption: string; capBox?: Box; role?: 'big' | 'row' | 'bg' }[]
  /** A versions slide: the card's versions (oldest first) and the one shown first (its current). */
  versions?: { pics: string[]; current: string; strip: Box }
}

export interface DeckView {
  title: string
  theme: 'dark' | 'light'
  showPrompts: boolean
  project: string
  made: string
  slides: SlideView[]
  pics: Record<string, PicView>
}

const M = 72
const BOTTOM = SLIDE_H - 72
const GAP = 24
const CAP = 40

/** What layOut needs of a slide: its items resolved to pictures. */
export interface SlideInput {
  id: string
  layout: SlideLayout
  title?: string
  text?: string
  items: { pic: string; caption: string }[]
  versions?: { pics: string[]; current: string }
}

/** Where everything of a slide goes. */
export function layOut(s: SlideInput): SlideView {
  const v: SlideView = { id: s.id, layout: s.layout, title: s.title, text: s.text, items: [] }
  const head = () => {
    let top = M
    if (s.title) {
      v.titleBox = { x: M, y: 56, w: SLIDE_W - 2 * M, h: 64 }
      top = 140
    }
    if (s.text) {
      v.textBox = { x: M, y: top - 8, w: SLIDE_W - 2 * M, h: 60 }
      top += 64
    }
    return top
  }
  if (s.layout === 'cover') {
    const it = s.items[0]
    if (it) v.items.push({ pic: it.pic, box: { x: 0, y: 0, w: SLIDE_W, h: SLIDE_H }, caption: '', role: 'bg' })
    v.titleBox = { x: M + 24, y: 470, w: 1200, h: 200 }
    if (s.text) v.textBox = { x: M + 24, y: 680, w: 1100, h: 130 }
    if (!s.title) v.title = 'Slides'
    return v
  }
  if (s.layout === 'hero') {
    const it = s.items[0]
    v.items.push({ pic: it.pic, box: { x: M, y: M, w: 920, h: BOTTOM - M }, caption: it.caption, capBox: { x: 1040, y: BOTTOM - 48, w: SLIDE_W - 1040 - M, h: CAP }, role: 'big' })
    if (s.title) v.titleBox = { x: 1040, y: 112, w: SLIDE_W - 1040 - M, h: 150 }
    if (s.text) v.textBox = { x: 1040, y: s.title ? 290 : 112, w: SLIDE_W - 1040 - M, h: 400 }
    return v
  }
  const top = head()
  if (s.layout === 'grid') {
    const n = s.items.length
    const cols = n <= 3 ? n : n === 4 ? 2 : n <= 6 ? 3 : 4
    const rows = Math.ceil(n / cols)
    const cw = (SLIDE_W - 2 * M - GAP * (cols - 1)) / cols
    const ch = (BOTTOM - top - GAP * (rows - 1)) / rows
    s.items.forEach((it, i) => {
      const x = M + (i % cols) * (cw + GAP)
      const y = top + Math.floor(i / cols) * (ch + GAP)
      v.items.push({ pic: it.pic, box: { x, y, w: cw, h: ch - CAP }, caption: it.caption, capBox: { x, y: y + ch - CAP + 8, w: cw, h: CAP - 8 } })
    })
    return v
  }
  if (s.layout === 'variations') {
    const rowH = 176
    const bigH = BOTTOM - top - rowH - CAP - GAP
    const [base, ...rest] = s.items
    v.items.push({ pic: base.pic, box: { x: M, y: top, w: SLIDE_W - 2 * M, h: bigH }, caption: base.caption, capBox: { x: M, y: top + bigH + 8, w: SLIDE_W - 2 * M, h: CAP - 8 }, role: 'big' })
    const y = top + bigH + CAP + GAP
    const w = Math.min(320, (SLIDE_W - 2 * M - GAP * (rest.length - 1)) / rest.length)
    const x0 = (SLIDE_W - (w * rest.length + GAP * (rest.length - 1))) / 2
    rest.forEach((it, i) => v.items.push({ pic: it.pic, box: { x: x0 + i * (w + GAP), y, w, h: rowH - 28 }, caption: it.caption, capBox: { x: x0 + i * (w + GAP), y: y + rowH - 24, w, h: 24 }, role: 'row' }))
    return v
  }
  // versions
  const stripH = 132
  const bigH = BOTTOM - top - stripH - CAP - GAP
  const it = s.items[0]
  v.items.push({ pic: s.versions?.current ?? it.pic, box: { x: M, y: top, w: SLIDE_W - 2 * M, h: bigH }, caption: it.caption, capBox: { x: M, y: top + bigH + 8, w: SLIDE_W - 2 * M, h: CAP - 8 }, role: 'big' })
  v.versions = { pics: s.versions?.pics ?? [it.pic], current: s.versions?.current ?? it.pic, strip: { x: M, y: top + bigH + CAP + GAP, w: SLIDE_W - 2 * M, h: stripH } }
  return v
}

// -- colours (the design-system tokens, by value: the page carries no Artex CSS) -----------------------------------------

export const THEMES = {
  dark: { bg: '#161618', panel: '#1e1e20', raised: '#262628', line: 'rgba(255,255,255,0.09)', fg: '#f5f5f7', fg2: 'rgba(255,255,255,0.85)', muted: 'rgba(255,255,255,0.55)', faint: 'rgba(255,255,255,0.4)', sel: '#0a84ff', ai: '#ff9f0a' },
  light: { bg: '#f5f5f7', panel: '#ffffff', raised: '#ebebed', line: 'rgba(0,0,0,0.1)', fg: '#1d1d1f', fg2: 'rgba(0,0,0,0.8)', muted: 'rgba(0,0,0,0.55)', faint: 'rgba(0,0,0,0.4)', sel: '#0a84ff', ai: '#c76a00' },
} as const

// -- the page ---------------------------------------------------------------------------------------------------------

const CSS = String.raw`
*{box-sizing:border-box;margin:0;padding:0}
html,body{height:100%;overflow:hidden}
body{background:var(--bg);color:var(--fg);font-family:Inter,"Segoe UI",system-ui,-apple-system,sans-serif;-webkit-font-smoothing:antialiased;user-select:none}
#stage{position:absolute;inset:0;display:flex;align-items:center;justify-content:center}
.slide{position:absolute;left:0;top:0;width:1600px;height:900px;transform-origin:0 0;background:var(--bg);overflow:hidden;display:none}
.slide.on{display:block}
.box{position:absolute}
.pic{position:absolute;background:var(--panel);border-radius:10px;overflow:hidden;cursor:zoom-in}
.pic img{width:100%;height:100%;object-fit:contain;display:block}
.pic.bg{border-radius:0;cursor:default}
.pic.bg img{object-fit:cover}
.pic.bg::after{content:"";position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,0.05) 30%,rgba(0,0,0,0.78))}
.pic.row{cursor:pointer;outline:2px solid transparent;outline-offset:2px;transition:outline-color .15s}
.pic.row:hover{outline-color:var(--line)}
.pic.row.on{outline-color:var(--sel)}
.prompt{position:absolute;left:0;right:0;bottom:0;padding:12px 16px;background:rgba(0,0,0,0.72);color:#f5f5f7;font-size:15px;line-height:21px;display:none;max-height:45%;overflow:auto;cursor:text;user-select:text}
.row .prompt{font-size:12px;line-height:16px;padding:6px 8px}
body.prompts .prompt{display:block}
.title{font-size:44px;line-height:56px;font-weight:650;letter-spacing:-0.02em;color:var(--fg);overflow:hidden}
.cover .title{font-size:76px;line-height:88px;font-weight:700;color:#f5f5f7;display:flex;align-items:flex-end}
.cover.plain .title{color:var(--fg)}
.hero .title{font-size:48px;line-height:58px}
.text{font-size:22px;line-height:30px;color:var(--fg2);overflow:hidden;white-space:pre-line}
.cover .text{font-size:26px;line-height:36px;color:rgba(255,255,255,0.85)}
.cover.plain .text{color:var(--fg2)}
.text ul{list-style:none}
.text li{padding-left:20px;position:relative}
.text li::before{content:"";position:absolute;left:2px;top:13px;width:6px;height:6px;border-radius:3px;background:var(--muted)}
.cap{position:absolute;font-size:17px;line-height:24px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cap b{color:var(--fg);font-weight:600}
.row+.cap,.cap.small{font-size:13px;line-height:18px;text-align:center}
.cover.plain{background:radial-gradient(ellipse at 20% 0%,var(--raised),var(--bg) 70%)}
.strip{position:absolute;display:flex;gap:12px;overflow-x:auto;overflow-y:hidden;padding:4px}
.ver{flex:0 0 auto;height:100%;display:flex;flex-direction:column;gap:6px;cursor:pointer}
.ver .t{flex:1;aspect-ratio:1;background:var(--panel);border-radius:6px;overflow:hidden;outline:2px solid transparent;outline-offset:1px}
.ver .t img{width:100%;height:100%;object-fit:contain}
.ver.on .t{outline-color:var(--sel)}
.ver span{font-size:12px;line-height:16px;color:var(--muted);text-align:center}
.ver.cur span::after{content:" · current";color:var(--fg)}
#chrome{position:fixed;left:0;right:0;top:0;display:flex;align-items:center;gap:8px;padding:10px 14px;opacity:0;transition:opacity .2s;pointer-events:none}
body:hover #chrome,body.keys #chrome{opacity:1;pointer-events:auto}
#chrome .name{flex:1;font-size:12px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.btn{font:inherit;font-size:12px;line-height:16px;height:26px;padding:0 10px;border-radius:6px;border:1px solid var(--line);background:var(--panel);color:var(--fg2);cursor:pointer}
.btn:hover{color:var(--fg);background:var(--raised)}
.btn.on{background:var(--raised);color:var(--fg);border-color:var(--muted)}
.nav{position:fixed;top:50%;width:44px;height:64px;margin-top:-32px;border:0;border-radius:10px;background:rgba(0,0,0,0.35);color:#f5f5f7;font-size:28px;cursor:pointer;opacity:0;transition:opacity .2s}
body:hover .nav{opacity:.8}
.nav:hover{opacity:1!important;background:rgba(0,0,0,0.55)}
.nav[disabled]{display:none}
#prev{left:12px}#next{right:12px}
#dots{position:fixed;left:0;right:0;bottom:10px;display:flex;justify-content:center;gap:8px}
#dots button{width:8px;height:8px;border-radius:4px;border:0;background:var(--faint);cursor:pointer;padding:0}
#dots button.on{background:var(--fg);width:22px}
#lb{position:fixed;inset:0;background:rgba(0,0,0,0.9);display:none;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:32px;z-index:5;cursor:zoom-out}
#lb.on{display:flex}
#lb img{max-width:100%;min-height:0;flex:1;object-fit:contain}
#lb .cap{position:static;color:#f5f5f7;font-size:15px;white-space:normal;text-align:center;max-width:960px}
#lb .p{color:rgba(255,255,255,0.7);font-size:13px;line-height:19px;max-width:960px;text-align:center;user-select:text;cursor:text;display:none}
body.prompts #lb .p{display:block}
#help{position:fixed;right:14px;bottom:30px;font-size:11px;color:var(--faint)}
`

/** Builds the DOM from the deck data (it never uses innerHTML for text), then handles keys, clicks, the hash and the
 *  messages to and from Artex (the card that shows it: which slide is on show, go to a slide). */
const JS = String.raw`
(function(){
var D=JSON.parse(document.getElementById('deck').textContent);
var P=D.pics, cur=0, slides=[], dots=[];
var stage=document.getElementById('stage'), dotsEl=document.getElementById('dots');
function el(tag,cls,parent){var e=document.createElement(tag);if(cls)e.className=cls;if(parent)parent.appendChild(e);return e}
function place(e,b){e.style.left=b.x+'px';e.style.top=b.y+'px';e.style.width=b.w+'px';e.style.height=b.h+'px'}
function text(e,s){
  var lines=String(s).split('\n'),ul=null;
  lines.forEach(function(l){
    var m=/^\s*[-*•]\s+(.*)$/.exec(l);
    if(m){if(!ul)ul=el('ul','',e);el('li','',ul).textContent=m[1]}
    else{ul=null;if(l.trim()){var d=el('div','',e);d.textContent=l}}
  });
}
function picEl(id,cls,parent,box){
  var p=P[id],d=el('div','pic'+(cls?' '+cls:''),parent);place(d,box);
  if(!p)return d;
  var img=el('img','',d);img.src=p.src;img.alt=p.label;img.draggable=false;
  if(p.prompt&&cls!=='bg'){var pr=el('div','prompt',d);pr.textContent=p.prompt;pr.addEventListener('click',function(e){e.stopPropagation()})}
  d.dataset.pic=id;return d;
}
function capEl(item,parent,small){
  if(!item.capBox)return null;
  var c=el('div','cap'+(small?' small':''),parent);place(c,item.capBox);
  var p=P[item.pic];
  c.textContent=item.caption||(p?p.label:'');
  return c;
}
function setPic(d,id){
  var p=P[id];if(!p)return;
  d.dataset.pic=id;d.querySelector('img').src=p.src;
  var pr=d.querySelector('.prompt');if(pr)pr.textContent=p.prompt;
}
D.slides.forEach(function(s,i){
  var e=el('section','slide '+s.layout,stage);e.dataset.id=s.id;slides.push(e);
  var bg=s.items.filter(function(it){return it.role==='bg'})[0];
  if(s.layout==='cover'&&!bg)e.classList.add('plain');
  var big=null,bigCap=null;
  s.items.forEach(function(it){
    var d=picEl(it.pic,it.role||'',e,it.box);
    if(it.role==='big'){big=d;bigCap=capEl(it,e)}
    else if(it.role==='row'){
      capEl(it,e,true);
      d.addEventListener('click',function(ev){
        ev.stopPropagation();
        var was=big.dataset.pic;setPic(big,d.dataset.pic);setPic(d,was);
        var a=d.nextSibling;if(a&&a.classList.contains('cap')){var t=a.textContent;a.textContent=bigCap.textContent;bigCap.textContent=t}
      });
    } else if(it.role!=='bg') capEl(it,e);
  });
  if(s.titleBox&&s.title){var t=el('div','box title',e);place(t,s.titleBox);t.textContent=s.title}
  if(s.textBox&&s.text){var x=el('div','box text',e);place(x,s.textBox);text(x,s.text)}
  if(s.versions){
    var st=el('div','strip',e);place(st,s.versions.strip);
    var vs=[];
    s.versions.pics.forEach(function(id){
      var p=P[id];if(!p)return;
      var v=el('div','ver'+(id===s.versions.current?' cur on':''),st);v.dataset.pic=id;
      var t=el('div','t',v);var im=el('img','',t);im.src=p.src;im.draggable=false;
      el('span','',v).textContent='v'+p.n+(p.op?' · '+p.op:'');
      v.addEventListener('click',function(ev){ev.stopPropagation();showVer(e,id)});
      vs.push(v);
    });
    e._vers=vs;e._big=big;
  }
  var dot=el('button','',dotsEl);dot.title='Slide '+(i+1)+(s.title?': '+s.title:'');
  dot.addEventListener('click',function(){go(i)});dots.push(dot);
});
function showVer(e,id){
  if(!e._vers)return;
  e._vers.forEach(function(v){v.classList.toggle('on',v.dataset.pic===id)});
  setPic(e._big,id);
  var on=e._vers.filter(function(v){return v.dataset.pic===id})[0];
  if(on&&on.scrollIntoView)on.scrollIntoView({block:'nearest',inline:'nearest'});
}
function stepVer(k){
  var e=slides[cur];if(!e._vers||!e._vers.length)return false;
  var i=e._vers.findIndex(function(v){return v.classList.contains('on')});
  var n=Math.max(0,Math.min(e._vers.length-1,i+k));
  showVer(e,e._vers[n].dataset.pic);return true;
}
function fit(){
  var k=Math.min(innerWidth/1600,innerHeight/900);
  var x=(innerWidth-1600*k)/2,y=(innerHeight-900*k)/2;
  slides.forEach(function(e){e.style.transform='translate('+x+'px,'+y+'px) scale('+k+')'});
}
function tell(){try{parent.postMessage({artexSlides:{slide:D.slides[cur].id,index:cur}},'*')}catch(e){}}
function go(i,quiet){
  cur=Math.max(0,Math.min(slides.length-1,i));
  slides.forEach(function(e,j){e.classList.toggle('on',j===cur)});
  dots.forEach(function(d,j){d.classList.toggle('on',j===cur)});
  document.getElementById('prev').disabled=cur===0;
  document.getElementById('next').disabled=cur===slides.length-1;
  document.getElementById('count').textContent=(cur+1)+' / '+slides.length;
  try{history.replaceState(null,'','#slide='+D.slides[cur].id)}catch(e){}
  if(!quiet)tell();
}
var lb=document.getElementById('lb');
function openLb(id){
  var p=P[id];if(!p)return;
  lb.querySelector('img').src=p.src;
  lb.querySelector('.cap').textContent=p.label+' · v'+p.n;
  lb.querySelector('.p').textContent=p.prompt||'';
  lb.classList.add('on');
}
stage.addEventListener('click',function(ev){
  var d=ev.target.closest&&ev.target.closest('.pic');
  if(d&&!d.classList.contains('bg')&&!d.classList.contains('row'))openLb(d.dataset.pic);
});
lb.addEventListener('click',function(ev){if(!ev.target.closest('.p'))lb.classList.remove('on')});
var pb=document.getElementById('prompts');
function prompts(on){document.body.classList.toggle('prompts',on);pb.classList.toggle('on',on)}
pb.addEventListener('click',function(){prompts(!document.body.classList.contains('prompts'))});
document.getElementById('prev').addEventListener('click',function(){go(cur-1)});
document.getElementById('next').addEventListener('click',function(){go(cur+1)});
addEventListener('keydown',function(e){
  document.body.classList.add('keys');
  if(lb.classList.contains('on')){if(e.key==='Escape'||e.key===' ')lb.classList.remove('on');return}
  if(e.key==='ArrowRight'||e.key==='PageDown'||e.key===' ')go(cur+1);
  else if(e.key==='ArrowLeft'||e.key==='PageUp')go(cur-1);
  else if(e.key==='Home')go(0);
  else if(e.key==='End')go(slides.length-1);
  else if(e.key==='ArrowDown'){if(!stepVer(1))return}
  else if(e.key==='ArrowUp'){if(!stepVer(-1))return}
  else if(e.key==='p'||e.key==='P')prompts(!document.body.classList.contains('prompts'));
  else if(e.key==='f'||e.key==='F'){try{document.fullscreenElement?document.exitFullscreen():document.documentElement.requestFullscreen()}catch(x){}}
  else return;
  e.preventDefault();
});
addEventListener('mousemove',function(){document.body.classList.remove('keys')});
addEventListener('message',function(ev){
  var m=ev.data&&ev.data.artexSlides;if(!m)return;
  if(typeof m.go==='string'){var i=D.slides.findIndex(function(s){return s.id===m.go});if(i>=0&&i!==cur)go(i,true)}
  if(m.ask)tell();
});
addEventListener('resize',fit);
prompts(!!D.showPrompts);
fit();
var h=/slide=([\w-]+)/.exec(location.hash),start=0;
if(h){var k=D.slides.findIndex(function(s){return s.id===h[1]});if(k>=0)start=k}
go(start);
})();
`

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** The deck as one HTML file. */
export function pageHtml(d: DeckView): string {
  const t = THEMES[d.theme]
  const vars = `--bg:${t.bg};--panel:${t.panel};--raised:${t.raised};--line:${t.line};--fg:${t.fg};--fg2:${t.fg2};--muted:${t.muted};--faint:${t.faint};--sel:${t.sel};--ai:${t.ai}`
  const data = JSON.stringify(d).replace(/</g, '\\u003c')
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="Artex slides">
<title>${esc(d.title)}</title>
<style>:root{${vars}}${CSS}</style>
</head>
<body>
<div id="stage"></div>
<div id="chrome"><span class="name">${esc(d.title)} · ${esc(d.project)} · ${esc(d.made)}</span><span class="btn" id="count" style="cursor:default"></span><button class="btn" id="prompts" title="Show the prompts (P)">Prompts</button></div>
<button class="nav" id="prev" title="Previous (←)">‹</button><button class="nav" id="next" title="Next (→)">›</button>
<div id="dots"></div>
<div id="lb"><img alt=""><div class="cap"></div><div class="p"></div></div>
<script type="application/json" id="deck">${data}</script>
<script>${JS}</script>
</body>
</html>
`
}

// -- the poster (slide 1, drawn by sharp) --------------------------------------------------------------------------------

const xml = (s: string) => esc(s).replace(/'/g, '&apos;')

/** Lines of `s` that fit `w` at `size` (an estimate: average glyph width), at most `max` lines, the last ellipsed. */
function wrap(s: string, w: number, size: number, max: number) {
  const per = Math.max(4, Math.floor(w / (size * 0.53)))
  const out: string[] = []
  for (const para of s.split('\n')) {
    let line = ''
    for (const word of para.replace(/^\s*[-*•]\s+/, '• ').split(/\s+/)) {
      if (!word) continue
      if ((line ? line.length + 1 : 0) + word.length > per && line) {
        out.push(line)
        line = word
      } else line = line ? `${line} ${word}` : word
    }
    if (line) out.push(line)
  }
  if (out.length > max) {
    out.length = max
    out[max - 1] = out[max - 1].replace(/.{0,2}$/, '…')
  }
  return out
}

function textSvg(lines: string[], b: Box, size: number, lh: number, fill: string, weight = 400, bottom = false) {
  const y0 = bottom ? b.y + b.h - lines.length * lh + size : b.y + size
  return lines.map((l, i) => `<text x="${b.x}" y="${y0 + i * lh}" font-size="${size}" font-weight="${weight}" fill="${fill}">${xml(l)}</text>`).join('')
}

/** Slide `v` as a PNG (SLIDE_W × SLIDE_H). pics: each picture's file. */
export async function posterPng(d: DeckView, v: SlideView, files: Record<string, string>): Promise<Buffer> {
  const t = THEMES[d.theme]
  const under: string[] = []
  const over: string[] = []
  const layers: sharp.OverlayOptions[] = []
  for (const it of v.items) {
    const b = { x: Math.round(it.box.x), y: Math.round(it.box.y), w: Math.round(it.box.w), h: Math.round(it.box.h) }
    const file = files[it.pic]
    if (it.role !== 'bg') under.push(`<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="10" fill="${t.panel}"/>`)
    if (file) {
      const img = await sharp(file).resize(b.w, b.h, { fit: it.role === 'bg' ? 'cover' : 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer()
      layers.push({ input: img, left: b.x, top: b.y })
    }
    if (it.capBox) {
      const cap = it.caption || d.pics[it.pic]?.label || ''
      const size = it.role === 'row' ? 13 : 17
      over.push(textSvg(wrap(cap, it.capBox.w, size, 1), it.capBox, size, size + 6, t.muted))
    }
  }
  const cover = v.layout === 'cover'
  const bgImage = cover && v.items.some((i) => i.role === 'bg')
  if (bgImage) over.unshift(`<rect width="${SLIDE_W}" height="${SLIDE_H}" fill="url(#shade)"/>`)
  if (v.versions) {
    const s = v.versions.strip
    const n = Math.min(v.versions.pics.length, Math.floor((s.w + 12) / (s.h - 22 + 12)))
    const size = s.h - 22
    for (const [i, id] of v.versions.pics.slice(0, n).entries()) {
      const x = s.x + 4 + i * (size + 12)
      under.push(`<rect x="${x}" y="${s.y + 4}" width="${size}" height="${size}" rx="6" fill="${t.panel}"${id === v.versions.current ? ` stroke="${t.sel}" stroke-width="2"` : ''}/>`)
      if (files[id]) layers.push({ input: await sharp(files[id]).resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer(), left: x, top: s.y + 4 })
      over.push(`<text x="${x + size / 2}" y="${s.y + size + 20}" font-size="12" fill="${t.muted}" text-anchor="middle">v${d.pics[id]?.n ?? i + 1}</text>`)
    }
  }
  const light = cover && bgImage ? '#f5f5f7' : t.fg
  if (v.titleBox && v.title) {
    const size = cover ? 76 : v.layout === 'hero' ? 48 : 44
    const lh = cover ? 88 : v.layout === 'hero' ? 58 : 56
    over.push(textSvg(wrap(v.title, v.titleBox.w, size, Math.max(1, Math.floor(v.titleBox.h / lh))), v.titleBox, size, lh, light, cover ? 700 : 650, cover))
  }
  if (v.textBox && v.text) {
    const size = cover ? 26 : 22
    const lh = cover ? 36 : 30
    over.push(textSvg(wrap(v.text, v.textBox.w, size, Math.max(1, Math.floor(v.textBox.h / lh))), v.textBox, size, lh, cover && bgImage ? 'rgba(255,255,255,0.85)' : t.fg2))
  }
  const svg = (body: string) =>
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${SLIDE_W}" height="${SLIDE_H}" font-family="Inter, Segoe UI, Arial, sans-serif">` +
        `<defs><linearGradient id="shade" x1="0" y1="0" x2="0" y2="1"><stop offset="0.3" stop-color="#000" stop-opacity="0.05"/><stop offset="1" stop-color="#000" stop-opacity="0.78"/></linearGradient></defs>${body}</svg>`,
    )
  const base = cover && !bgImage
    ? `<defs><radialGradient id="g" cx="0.2" cy="0" r="0.9"><stop offset="0" stop-color="${t.raised}"/><stop offset="0.7" stop-color="${t.bg}"/></radialGradient></defs><rect width="${SLIDE_W}" height="${SLIDE_H}" fill="url(#g)"/>`
    : `<rect width="${SLIDE_W}" height="${SLIDE_H}" fill="${t.bg}"/>`
  return sharp(svg(base + under.join('')))
    .composite([...layers, { input: svg(over.join('')), left: 0, top: 0 }])
    .png()
    .toBuffer()
}
