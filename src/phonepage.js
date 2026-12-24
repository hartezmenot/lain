'use strict';

/** THE PHONE PAGE (phone.js serves it): one file, no outside request. Everything shown is set as text, never as HTML. */

const CSS = String.raw`
:root{color-scheme:dark;--bg:#262624;--card:#30302e;--line:#3e3e3a;--text:#f0eee6;--dim:#a3a097;--accent:#e08865;--ok:#7fb069;--bad:#e5786d;--user:#3a3936;--code:#1f1e1d}
@media(prefers-color-scheme:light){:root{color-scheme:light;--bg:#faf9f5;--card:#fff;--line:#e3e0d5;--text:#29261b;--dim:#73706a;--accent:#c15f3c;--ok:#4d7c3a;--bad:#b3403a;--user:#efece2;--code:#f3f1e9}}
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-text-size-adjust:100%;overflow-wrap:anywhere}
button{font:inherit;color:inherit;background:none;border:0;padding:0;text-align:left;cursor:pointer}
button:focus-visible,summary:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:6px}
header{position:sticky;top:0;z-index:2;background:var(--bg);border-bottom:1px solid var(--line);padding:calc(env(safe-area-inset-top) + 8px) 16px 0}
.bar{display:flex;align-items:center;gap:8px;min-height:44px}
.bar h1{font-size:17px;font-weight:600;margin:0;flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#back{width:44px;height:44px;margin-left:-14px;text-align:center;font-size:24px;flex:none}
.dim{color:var(--dim);font-size:13px}
main{max-width:760px;margin:0 auto;padding:12px 16px calc(env(safe-area-inset-bottom) + var(--foot,110px) + 40px)}
.tabs{display:flex;gap:22px}
.tabs button{min-height:40px;color:var(--dim);font-size:14px;border-bottom:2px solid transparent}
.tabs button[aria-selected=true]{color:var(--text);border-color:var(--accent)}
.group{color:var(--dim);font-size:13px;margin:18px 0 6px}
.session{display:block;width:100%;padding:13px 14px;margin:0 0 8px;background:var(--card);border:1px solid var(--line);border-radius:12px}
.session b{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;font-weight:500;line-height:1.4}
.session .now{display:block;font-size:13px;color:var(--accent);margin-top:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--dim);margin-right:7px;flex:none}
.dot.running{background:var(--accent);animation:pulse 1.6s ease-in-out infinite}.dot.open{background:var(--ok)}.dot.lost{background:var(--bad)}
@keyframes pulse{50%{opacity:.35}}
@media(prefers-reduced-motion:reduce){.dot.running{animation:none}}
.user{background:var(--user);border-radius:16px;padding:10px 14px;margin:22px 0 14px auto;max-width:88%;width:fit-content;white-space:pre-wrap}
.pics{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;margin:-6px 0 14px}.pics.made{justify-content:flex-start;margin:0 0 14px}
.pic{width:112px;height:112px;border:1px solid var(--line);border-radius:12px;overflow:hidden;background:var(--card);color:var(--dim);font-size:13px;text-align:center}
.pic img{display:block;width:100%;height:100%;object-fit:cover}
.pics.made .pic:only-child{width:auto;max-width:100%;height:auto;min-width:112px;min-height:112px}.pics.made .pic:only-child img{width:auto;max-width:100%;height:auto;max-height:65vh;margin:0 auto}
#view{position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;margin:0;padding:0;border:0;background:#000;color:#fff;overflow:hidden;touch-action:none;user-select:none;-webkit-user-select:none}
#view[open]{display:grid;place-items:center}
#view img{grid-area:1/1;max-width:100vw;max-height:100vh;max-height:100dvh;min-width:0;min-height:0;will-change:transform}
#close{position:absolute;z-index:1;top:calc(env(safe-area-inset-top) + 10px);right:calc(env(safe-area-inset-right) + 10px);width:44px;height:44px;border-radius:50%;background:#000a;border:1px solid #fff5;text-align:center;font-size:18px}
.md{margin:12px 0}.md>:first-child{margin-top:0}.md>:last-child{margin-bottom:0}
.md p,.md ul,.md ol{margin:0 0 12px}.md ul,.md ol{padding-left:22px}.md li{margin:3px 0}
.md h3{font-size:17px;margin:18px 0 8px}
code,pre{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:13px}
code{background:var(--code);border-radius:5px;padding:1px 5px}
pre{background:var(--code);border:1px solid var(--line);border-radius:10px;padding:10px 12px;margin:0 0 12px;overflow-x:auto;line-height:1.45}
pre code{background:none;padding:0}
.scroll{overflow-x:auto;margin:0 0 12px}
table{border-collapse:collapse;font-size:14px}th,td{border-bottom:1px solid var(--line);padding:6px 14px 6px 0;text-align:left;vertical-align:top;overflow-wrap:normal}th{color:var(--dim);font-weight:500}
.tools{border:1px solid var(--line);border-radius:12px;margin:10px 0;padding:4px 12px;font-size:14px}
.more{display:block;width:100%;min-height:40px;color:var(--dim);font-size:13px}
.tool{display:flex;align-items:baseline;gap:8px;padding:5px 0}
.tool .mark{width:14px;flex:none;color:var(--dim);text-align:center}.tool .mark.bad{color:var(--bad)}.tool .mark.live{color:var(--accent)}
.tool .what{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tool.full .what{white-space:pre-wrap;overflow:visible}
.note{color:var(--dim);font-size:13px;margin:10px 0}.note.bad{color:var(--bad)}.note.ok{color:var(--ok)}
.ask{border:1px solid var(--accent);border-radius:12px;padding:12px 14px;margin:0 0 12px}.ask ul{margin:6px 0;padding-left:20px}
.step{display:flex;gap:10px;padding:9px 0;border-bottom:1px solid var(--line)}.step .mark{width:18px;flex:none;text-align:center;color:var(--dim)}
.step.done .words{color:var(--dim)}.step.done .mark{color:var(--ok)}.step.active .mark{color:var(--accent)}.step.failed .mark{color:var(--bad)}
details.job{border:1px solid var(--line);border-radius:12px;padding:0 14px;margin:0 0 10px}
details.job summary{padding:12px 0;cursor:pointer;list-style:none}details.job summary::-webkit-details-marker{display:none}
details.job summary code{display:block;background:none;padding:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
details.job[open] summary code{white-space:pre-wrap}
details.job pre{max-height:55vh;overflow:auto;white-space:pre-wrap}
#status{position:fixed;left:0;right:0;bottom:0;background:var(--bg);border-top:1px solid var(--line);padding:10px 16px calc(env(safe-area-inset-bottom) + 10px)}
#status>div{max-width:728px;margin:0 auto;display:flex;align-items:center;min-height:28px;font-size:14px}
#status .what{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#stop{min-width:64px;height:44px;margin-left:12px;padding:0 14px;border:1px solid var(--bad);border-radius:14px;color:var(--bad);font-weight:600;text-align:center;flex:none}#stop:disabled{opacity:.45}
#clock{margin-left:10px;color:var(--dim);font-variant-numeric:tabular-nums}
#gate p{margin:4px 0 0;font-size:14px}#gate>div{display:flex;gap:8px;margin-top:8px}
#pass{flex:1;min-width:0;font:inherit;font-size:16px;color:inherit;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:0 14px;height:44px}
#pass:focus{outline:2px solid var(--accent);outline-offset:-1px}
#unlock{height:44px;padding:0 16px;border-radius:14px;background:var(--accent);color:#1f1e1d;font-weight:600}#unlock:disabled{opacity:.45}
#skip{height:44px;padding:0 8px;color:var(--dim)}
#status>#gate{display:block}
#status>form{max-width:728px;margin:6px auto 0;display:flex;align-items:flex-end;gap:8px}
#text{flex:1;min-width:0;resize:none;font:inherit;font-size:16px;line-height:1.4;color:inherit;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:10px 14px;min-height:44px;max-height:35vh}
#text:focus{outline:2px solid var(--accent);outline-offset:-1px}
#send{min-width:64px;height:44px;padding:0 14px;border-radius:14px;background:var(--accent);color:#1f1e1d;font-weight:600;text-align:center}
#send:disabled{opacity:.45}
#attach{width:44px;height:44px;flex:none;display:grid;place-items:center;border:1px solid var(--line);border-radius:14px;background:var(--card);color:var(--dim)}
#files{max-width:728px;margin:6px auto 0;display:flex;gap:8px;overflow-x:auto}
.file{display:flex;align-items:center;gap:8px;flex:none;max-width:220px;height:44px;padding:0 0 0 10px;border:1px solid var(--line);border-radius:12px;background:var(--card);font-size:13px}
.file canvas{width:32px;height:32px;border-radius:6px;margin-left:-4px;flex:none}
.file .what{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.file.busy .what{color:var(--dim)}
.file .peek{margin:0 -4px 0 -8px;display:grid;place-items:center}.file .peek canvas{margin:0}
.file button{width:40px;height:44px;flex:none;text-align:center;color:var(--dim)}
#why{max-width:728px;margin:4px auto 0}
.queued{opacity:.7;margin-bottom:2px}.later{text-align:right;margin:0 0 14px}
.choice{display:block;width:100%;min-height:44px;padding:9px 14px;margin:8px 0 0;border:1px solid var(--line);border-radius:10px;background:var(--card)}
#jump{position:fixed;right:16px;bottom:calc(env(safe-area-inset-bottom) + var(--foot,110px) + 14px);width:44px;height:44px;border-radius:50%;background:var(--card);border:1px solid var(--line);text-align:center;font-size:18px}
.empty{color:var(--dim);padding:28px 0}
`;

const JS = String.raw`
'use strict';
var $=function(id){return document.getElementById(id)};
var current=null,tab='chat',data=null,etag='',open={},timer=null,gen=0,drafts={},picked={},busy=false,stopping=0,attempt=null,setting=false,KEY='lain.phone.key';
function key(){try{return localStorage.getItem(KEY)||''}catch(e){return drafts[KEY]||''}}
function keep(k){drafts[KEY]=k;try{localStorage.setItem(KEY,k)}catch(e){}}
function el(tag,cls,text){var n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n}
function btn(cls,text,fn){var b=el('button',cls,text);b.type='button';b.onclick=fn;return b}
function span(ms){
  var s=Math.max(0,Math.round(ms/1000));
  if(s<60)return s+'s';
  var m=Math.floor(s/60);
  return m<60?m+'m '+(s%60)+'s':Math.floor(m/60)+'h '+(m%60)+'m';
}
function ago(t){var m=Math.floor((Date.now()-t)/60000);if(m<1)return 'just now';if(m<60)return m+' min ago';if(m<1440)return Math.floor(m/60)+' h ago';return new Date(t).toLocaleDateString(undefined,{day:'numeric',month:'short'})}
var STATE={running:'Working',open:'Open, waiting for you',lost:'Stopped unexpectedly',idle:'Closed'};

/* ---- the Markdown LAIN writes, as elements ---- */
var TICK=String.fromCharCode(96);
function inline(box,s){
  var re=new RegExp(TICK+'([^'+TICK+']+)'+TICK+'|\\*\\*(.+?)\\*\\*|\\[([^\\]]+)\\]\\((https?://[^)\\s]+)\\)','g'),at=0,m;
  while((m=re.exec(s))){
    if(m.index>at)box.appendChild(document.createTextNode(s.slice(at,m.index)));
    if(m[1]!=null)box.appendChild(el('code','',m[1]));
    else if(m[2]!=null){var b=el('strong');inline(b,m[2]);box.appendChild(b)}
    else{var a=el('a','',m[3]);a.href=m[4];a.target='_blank';a.rel='noopener noreferrer';a.style.color='inherit';box.appendChild(a)}
    at=re.lastIndex;
  }
  if(at<s.length)box.appendChild(document.createTextNode(s.slice(at)));
  return box;
}
function cells(l){return l.trim().replace(/^\||\|$/g,'').split('|').map(function(c){return c.trim()})}
function markdown(text){
  var out=el('div','md'),L=text.split('\n'),i=0,fence=TICK+TICK+TICK,para=[];
  function flush(){if(para.length){inline(out.appendChild(el('p')),para.join('\n'));para=[]}}
  while(i<L.length){
    var l=L[i],m;
    if(l.trim().indexOf(fence)===0){flush();var code=[];i++;while(i<L.length&&L[i].trim().indexOf(fence)!==0)code.push(L[i++]);i++;out.appendChild(el('pre')).appendChild(el('code','',code.join('\n')));continue}
    if(/^\s*\|/.test(l)&&/^\s*\|[\s:|-]+\|?\s*$/.test(L[i+1]||'')){
      flush();var table=el('table'),head=table.appendChild(el('tr'));
      cells(l).forEach(function(c){inline(head.appendChild(el('th')),c)});i+=2;
      while(i<L.length&&/^\s*\|/.test(L[i])){var tr=table.appendChild(el('tr'));cells(L[i]).forEach(function(c){inline(tr.appendChild(el('td')),c)});i++}
      out.appendChild(el('div','scroll')).appendChild(table);continue}
    if((m=/^#{1,6}\s+(.*)/.exec(l))){flush();inline(out.appendChild(el('h3')),m[1]);i++;continue}
    if((m=/^\s*([-*]|\d+[.)])\s+/.exec(l))){
      flush();var ordered=/\d/.test(m[1]),list=out.appendChild(el(ordered?'ol':'ul')),item=/^\s*(?:[-*]|\d+[.)])\s+(.*)/,k;
      if(ordered)list.start=parseInt(m[1],10);
      while(i<L.length&&(k=item.exec(L[i]))){inline(list.appendChild(el('li')),k[1]);i++}
      continue}
    if(!l.trim())flush();else para.push(l);
    i++;
  }
  flush();return out;
}

/* ---- pieces ---- */
function ask(d,here){var can=here&&key();var a=el('div','ask');a.appendChild(el('b','',d.title||'LAIN needs an answer'));if(d.question)a.appendChild(markdown(d.question));if(can&&d.options&&d.options.length){d.options.forEach(function(o){a.appendChild(btn('choice',o,function(){post('/api/answer',{id:d.id,session:current,text:o})}))});return a}if(d.options&&d.options.length){var u=a.appendChild(el('ul'));d.options.forEach(function(o){u.appendChild(el('li','',o))})}a.appendChild(el('div','dim',can?'Type your answer below.':here?'Unlock below to answer from this device.':'Open the session to answer.'));return a}
function toolRow(t){
  var live=t.ok===null,r=btn('tool','',function(){r.classList.toggle('full')});r.style.width='100%';
  r.appendChild(el('span','mark'+(live?' live':t.ok?'':' bad'),live?'●':t.ok?'✓':'✕'));
  var label=(t.word||t.name).replace(/^Running /,live?'Running ':'');
  r.appendChild(el('span','what',label+(t.target&&label.indexOf(t.target)<0?'  '+t.target:'')));
  if(t.ms!=null&&t.ms>=1000)r.appendChild(el('span','dim',span(t.ms)));
  return r;
}
function toolGroup(list){
  var box=el('div','tools'),key=String(list[0].at),hidden=list.length>4&&!open[key]?list.length-3:0;
  if(list.length>4)box.appendChild(btn('more',hidden?'Show '+hidden+' earlier steps':'Show fewer',function(){open[key]=!open[key];draw(true)}));
  list.slice(hidden).forEach(function(t){box.appendChild(toolRow(t))});
  return box;
}
/* an attachment is named by its path on the computer: here, its name is enough */
function shown(t){return t.replace(/\[(Image(?: #\d+)?|File): ([^\]\n]+)\]/g,function(all,kind,file){return kind==='File'?'['+file.split(/[\\/]/).pop()+']':'['+kind+']'})}
function where(id,name){return '/api/picture?session='+encodeURIComponent(id)+'&name='+encodeURIComponent(name)}
/* the pictures a message names, kept between redraws so they do not load again each time */
var pics={};
function pictures(text,at){
  var out=[],re=/\[(Image(?: #\d+)?|File): ([^\]\n]+\.(?:png|jpe?g|gif|webp))\]/gi,m;
  while((m=re.exec(text))){
    var p=m[2].split(/[\\/]/),name=p.pop(),id=p.pop();if(!id||p[p.length-1]!=='attachments')continue;
    var k=at+':'+out.length+':'+id+'/'+name;out.push(pics[k]||(pics[k]=thumbnail(k,where(id,name),m[1]==='File'?name:m[1])));
  }
  return out;
}
/* the pictures LAIN made, opened or named, each once per place */
function made(box,list,at){
  var seen={},g=el('div','pics made');
  list.forEach(function(x){(x.pics||[]).forEach(function(p){if(seen[p.key])return;seen[p.key]=1;var k=at+':'+p.key;g.appendChild(pics[k]||(pics[k]=thumbnail(k,'/api/picture?session='+encodeURIComponent(current)+'&key='+p.key,p.name)))})});
  if(g.firstChild)box.appendChild(g);
}
function thumbnail(k,src,label){
  var i=el('img'),b=btn('pic','',function(){if(i.parentNode)view(src,label);else{tries=0;load()}}),tries=0;i.alt='';i.decoding='async';i.draggable=false;
  b.setAttribute('aria-label','Open '+label);
  /* a phone drops its connection often: tried again by itself, then on a tap */
  function load(){i.removeAttribute('src');i.src=src;b.replaceChildren(i)}
  i.onerror=function(){if(tries<4){setTimeout(load,1000*Math.pow(2,tries++));return}b.replaceChildren(document.createTextNode(label+' could not be loaded. Tap to try again'))};
  i.onload=function(){if(current&&tab==='chat'&&$('jump').hidden)scrollTo(0,document.documentElement.scrollHeight)};   /* it was at the end before the picture took its height */
  load();return b;
}
function said(box,text,later,at){
  var p=pictures(text,at),words=p.length&&!text.replace(/\[(Image(?: #\d+)?|File): [^\]\n]+\]/g,'').trim()?'':shown(text);
  if(words)box.appendChild(el('div','user'+(later?' queued':''),words));
  if(p.length){var g=box.appendChild(el('div','pics'));if(!words)g.style.marginTop='22px';p.forEach(function(b){g.appendChild(b)})}
  if(later)box.appendChild(el('div','dim later',later))}
function chat(box){
  if(data.earlier)box.appendChild(el('div','note','Older messages are on your computer.'));
  var I=data.items;
  for(var i=0;i<I.length;i++){
    var x=I[i];
    if(x.kind==='user')said(box,x.text,x.queued?'Sent. LAIN reads it when it finishes this.':'',x.at);
    else if(x.kind==='text'){box.appendChild(markdown(x.text));made(box,[x],'t'+x.at)}
    else if(x.kind==='tool'){var g=[x];while(I[i+1]&&I[i+1].kind==='tool')g.push(I[++i]);box.appendChild(toolGroup(g));made(box,g,g[0].at)}
    else if(x.kind==='check')box.appendChild(el('div','note '+(x.failed?'bad':'ok'),(x.failed?'✕ ':'✓ ')+x.passed+' tests passed'+(x.failed?', '+x.failed+' failed':'')));
    else if(x.kind==='end')box.appendChild(el('div','note'+(x.ok?'':' bad'),(x.ok?'Finished':'Stopped'+(x.text?': '+x.text:''))+(x.ms?' · '+span(x.ms):'')));
    else box.appendChild(el('div','note'+(x.level==='error'?' bad':''),x.text));
  }
  data.waiting.forEach(function(m){said(box,m.text,'Waiting for the computer to pick it up.',m.at)});
  data.needs.forEach(function(d){box.appendChild(ask(d,true))});
  if(!I.length&&!data.waiting.length)box.appendChild(el('div','empty','Nothing has happened in this session yet.'));
}
function plan(box){
  var mark={done:'✓',active:'●',failed:'✕',dropped:'–'};
  data.plan.forEach(function(p){var s=el('div','step '+p.status);s.appendChild(el('span','mark',mark[p.status]||'○'));s.appendChild(el('span','words',p.text));box.appendChild(s)});
  if(!data.plan.length)box.appendChild(el('div','empty','This session has no plan.'));
}
function jobs(box){
  var word={RUNNING:'Running',SUCCEEDED:'Finished',FAILED:'Failed',CANCELLED:'Stopped',TIMED_OUT:'Ran out of time',ENDED:'Ended'};
  data.jobs.forEach(function(j){
    var d=el('details','job'),s=d.appendChild(el('summary')),key='job:'+j.id+j.startedAt;
    d.open=!!open[key];d.ontoggle=function(){open[key]=d.open};
    s.appendChild(el('code','',j.command));
    var run=j.state==='RUNNING',line=s.appendChild(el('span','dim'));
    line.appendChild(el('span','dot'+(run?' running':/FAILED|TIMED_OUT/.test(j.state)?' lost':j.state==='SUCCEEDED'?' open':'')));
    line.appendChild(document.createTextNode((word[j.state]||j.state)+(run&&j.startedAt?' for '+span(Date.now()-j.startedAt):j.ms!=null?' in '+span(j.ms):'')));
    d.appendChild(el('pre','',j.log||'No output yet.'));box.appendChild(d);
  });
  if(!data.jobs.length)box.appendChild(el('div','empty','No background jobs in this session.'));
}
function home(box){
  data.needs.forEach(function(d){var a=ask(d);if(d.session){a.style.cursor='pointer';a.onclick=function(){location.hash=d.session}}box.appendChild(a)});
  var last='';
  data.sessions.forEach(function(s){
    var day=s.state==='running'?'Working now':new Date(s.at).toDateString()===new Date().toDateString()?'Today':'Earlier';
    if(day!==last){box.appendChild(el('div','group',day));last=day}
    var b=btn('session','',function(){location.hash=s.id});
    b.appendChild(el('b','',shown(s.title)));
    if(s.state==='running')b.appendChild(el('span','now',s.tool?s.tool.name+'  '+(s.tool.target||''):'Thinking'));
    var m=b.appendChild(el('span','dim'));m.appendChild(el('span','dot '+s.state));
    m.appendChild(document.createTextNode([s.project,s.state==='running'&&s.since?span(Date.now()-s.since):ago(s.at),s.plan?s.plan.done+' of '+s.plan.total+' steps':''].filter(Boolean).join(' · ')));
    box.appendChild(b);
  });
  if(!data.sessions.length)box.appendChild(el('div','empty','No sessions yet. Start LAIN on your computer and it will show up here.'));
  if(key()&&!setting)box.appendChild(btn('more','Set a phone password',function(){setting=true;draw(true);$('pass').focus()}));
}

/* ---- one picture, full screen: pinch, double tap or wheel to zoom, drag to move ---- */
var zoom=1,px=0,py=0,fingers=new Map(),moved=false,tapped=0;
function place(){
  var i=$('big'),mx=Math.max(0,(i.offsetWidth*zoom-innerWidth)/2),my=Math.max(0,(i.offsetHeight*zoom-innerHeight)/2);
  px=Math.max(-mx,Math.min(mx,px));py=Math.max(-my,Math.min(my,py));
  i.style.transform='translate('+px+'px,'+py+'px) scale('+zoom+')';
}
function closest(){var i=$('big');return Math.max(4,i.offsetWidth?i.naturalWidth/i.offsetWidth*2:4)}
/* the point under the finger stays under it */
function zoomAt(z,x,y){z=Math.max(1,Math.min(closest(),z));x-=innerWidth/2;y-=innerHeight/2;px=x-(x-px)*z/zoom;py=y-(y-py)*z/zoom;zoom=z;place()}
function view(src,label){
  zoom=1;px=py=0;tapped=0;fingers.clear();
  var i=$('big');i.alt=label;i.style.transform='';i.src=src;
  $('view').showModal();history.pushState({view:1},'');   /* the phone's Back button closes it */
}
function spread(){var p=Array.from(fingers.values());return {x:(p[0].x+p[1].x)/2,y:(p[0].y+p[1].y)/2,d:Math.hypot(p[0].x-p[1].x,p[0].y-p[1].y)||1}}
function down(e){if(e.target===$('close')||e.button>0)return;$('view').setPointerCapture(e.pointerId);if(!fingers.size)moved=false;fingers.set(e.pointerId,{x:e.clientX,y:e.clientY,x0:e.clientX,y0:e.clientY});if(fingers.size>1)moved=true}
function move(e){
  var f=fingers.get(e.pointerId);if(!f)return;
  var was=fingers.size===2&&spread(),dx=e.clientX-f.x,dy=e.clientY-f.y;
  f.x=e.clientX;f.y=e.clientY;if(Math.hypot(f.x-f.x0,f.y-f.y0)>8)moved=true;
  if(was){var now=spread();px+=now.x-was.x;py+=now.y-was.y;zoomAt(zoom*now.d/was.d,now.x,now.y)}
  else if(fingers.size===1&&moved){px+=dx;py+=dy;place()}
}
function up(e){
  if(!fingers.delete(e.pointerId)||fingers.size||moved||e.type!=='pointerup')return;
  if(e.timeStamp-tapped<350){tapped=0;zoomAt(zoom>1?1:Math.min(3,closest()),e.clientX,e.clientY)}else tapped=e.timeStamp;
}

/* ---- the page ---- */
function atEnd(){return innerHeight+scrollY>=document.documentElement.scrollHeight-120}
function draw(keep){
  if(!data)return;
  var stick=!keep&&current&&tab==='chat'&&atEnd(),y=scrollY,box=document.createDocumentFragment();
  $('back').hidden=$('tabs').hidden=!current;
  $('title').textContent=document.title=current?shown(data.title):'LAIN';
  $('sub').textContent=current?[data.project,data.model].filter(Boolean).join(' · '):data.host;
  if(current){
    var left=data.plan.filter(function(p){return p.status==='done'}).length,live=data.jobs.filter(function(j){return j.state==='RUNNING'}).length;
    [['chat','Chat'],['plan','Plan'+(data.plan.length?' '+left+'/'+data.plan.length:'')],['jobs','Jobs'+(live?' '+live:'')]].forEach(function(t){var b=$('tab-'+t[0]);b.textContent=t[1];b.setAttribute('aria-selected',String(tab===t[0]))});
    ({chat:chat,plan:plan,jobs:jobs})[tab](box);
  }else home(box);
  $('main').replaceChildren(box);
  scrollTo(0,stick?document.documentElement.scrollHeight:y);
  status();jump();
}
function status(){
  var shut=!key()||setting;
  $('status').hidden=!data||!(current||shut);if($('status').hidden)return;
  gate(shut);composer();$('line').hidden=!current;if(!current)return;
  var halt=stopping>Date.now();$('stop').hidden=shut||!data.canStop;$('stop').disabled=busy||halt;$('stop').textContent=halt?'Stopping…':'Stop';
  $('dot').className='dot '+data.state;
  $('doing').textContent=data.state==='running'?(data.tool?data.tool.name+'  '+(data.tool.target||''):'Thinking'):data.limitUntil?'Limit reached, waiting until '+new Date(data.limitUntil).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}):STATE[data.state];
  $('clock').textContent=data.state==='running'&&data.since?span(Date.now()-data.since):'';
}
/* ---- unlocking: the 8-digit code or the password once, then this browser keeps the key ---- */
function gate(shut){
  $('gate').hidden=!shut;if(!shut)return;
  $('lead').textContent=setting?'Choose a password for your other devices, at least 8 characters. The 8-digit code keeps working.':'To send messages from this device, enter the 8-digit code that /phone shows in LAIN, or your password.';
  $('pass').placeholder=setting?'New password':'Code or password';$('pass').autocomplete=setting?'new-password':'current-password';
  $('unlock').textContent=setting?'Save':'Unlock';$('skip').hidden=!setting;
  $('unlock').disabled=busy||$('pass').value.length<8;
}
function gatewhy(t){$('gatewhy').textContent=t;$('gatewhy').hidden=!t}
function shutgate(){setting=false;$('pass').value='';gatewhy('');draw(true)}
function forget(){keep('');setting=false;draw(true)}
async function unlock(){
  if(busy||$('pass').value.length<8)return;
  var set=setting,h={'content-type':'application/json'};if(set)h['x-lain-key']=key();
  busy=true;gatewhy('');status();
  try{
    var r=await fetch(set?'/api/password':'/api/unlock',{method:'POST',headers:h,body:JSON.stringify({password:$('pass').value}),signal:AbortSignal.timeout(10000)});
    var a=await r.json().catch(function(){return {}});busy=false;
    if(r.ok){if(!set)keep(a.key);shutgate();if(!set&&!a.password){setting=true;draw(true)}}
    else{if(set&&r.status===403)forget();gatewhy((set?'Not saved: ':'Not unlocked: ')+(a.error||'HTTP '+r.status)+'.')}
  }catch(e){busy=false;gatewhy("Can't reach your computer. Try again.")}
  status();
}
/* ---- sending ---- */
function question(){return data&&data.needs.filter(function(d){return !d.options||!d.options.length})[0]}
function composer(){
  var shut=!key()||setting,can=!!(data&&current&&!shut&&(data.canSend||question()));
  $('form').hidden=!can;var q=question(),mine=picked[current]||[],up=mine.some(function(f){return !f.stored});
  $('attach').hidden=!!q;$('files').hidden=!can||!!q||!mine.length;
  $('send').disabled=busy||(q?!$('text').value.trim():up||!($('text').value.trim()||mine.length));
  $('text').placeholder=question()?'Your answer':data&&(data.state==='running'||data.canStop)?'Message for when it finishes':'Message LAIN';
  if(can){if($('why').dataset.at!==current)why('');return}
  why(!data||!current||shut?'':data.state==='idle'||data.state==='lost'?'To send messages here, open this session on your computer: '+data.resume:data.surface==='harness'?'This session is open in the LAIN IDE. To send messages here, close it there, then run in a terminal: '+data.resume:'This session was started before phone messages existed. Close it on your computer, then run: '+data.resume);
}
function why(t,bad){$('why').textContent=t;$('why').className=bad?'note bad':'dim';$('why').hidden=!t;$('why').dataset.at=bad?current:''}
function grow(){var t=$('text');t.style.height='auto';t.style.height=(t.scrollHeight+2)+'px'}
async function post(path,body,failed){
  if(busy)return false;
  busy=true;why('');composer();var ok=false,at=current;
  try{
    var r=await fetch(path,{method:'POST',headers:{'content-type':'application/json','x-lain-key':key()},body:JSON.stringify(body),signal:AbortSignal.timeout(10000)});
    ok=r.ok;if(r.status===403)forget();
    if(!ok&&at===current)why((failed||'Not sent')+': '+((await r.json().catch(function(){return {}})).error||'HTTP '+r.status),true);
  }catch(e){if(at===current)why(failed?failed+": can't reach your computer. Try again.":"Not sent: can't reach your computer. Your message is still here; try again.",true)}
  busy=false;composer();if(ok){etag='';poll()}
  return ok;
}
/* ---- pictures and files: uploaded when picked, named in the message when it is sent ---- */
var MAX=25*1024*1024,MOST=8;
function size(c,w,h){c.width=w;c.height=h;return c.getContext('2d')}
async function prepare(f){
  var pic;
  if(!/^image\//.test(f.type)&&!/\.hei[cf]$/i.test(f.name))return {blob:f};
  try{pic=await createImageBitmap(f)}catch(e){return {blob:f}}
  var w=pic.width,h=pic.height,s=Math.min(w,h),thumb=el('canvas'),blob=f;
  size(thumb,64,64).drawImage(pic,(w-s)/2,(h-s)/2,s,s,0,0,64,64);
  /* a phone photo is larger than a model takes, or of a type it cannot read */
  if(f.size>3.5e6||Math.max(w,h)>7000||!/^image\/(png|jpeg|webp|gif)$/.test(f.type)){
    var k=Math.min(1,2576/Math.max(w,h)),c=el('canvas'),g=size(c,Math.max(1,Math.round(w*k)),Math.max(1,Math.round(h*k)));
    g.fillStyle='#fff';g.fillRect(0,0,c.width,c.height);g.drawImage(pic,0,0,c.width,c.height);
    blob=await new Promise(function(r){c.toBlob(r,'image/jpeg',.88)})||f;
  }
  pic.close();return {blob:blob,thumb:thumb};
}
function chips(){
  $('files').replaceChildren.apply($('files'),(picked[current]||[]).map(function(f){
    var c=el('div','file'+(f.stored?'':' busy'));if(f.thumb){if(f.stored){var o=btn('peek','',function(){view(where(f.at,f.stored),f.name)});o.setAttribute('aria-label','Open '+f.name);o.appendChild(f.thumb);c.appendChild(o)}else c.appendChild(f.thumb)}
    c.appendChild(el('span','what',f.stored?f.name:'Uploading '+f.name));
    var x=btn('','✕',function(){drop(f);chips()});x.setAttribute('aria-label','Remove '+f.name);c.appendChild(x);return c}));
  composer();
}
function drop(f){f.gone=true;picked[f.at]=(picked[f.at]||[]).filter(function(x){return x!==f})}
async function add(list){
  var at=current;if(!at)return;why('');
  var all=Array.prototype.map.call(list,function(f){return {file:f,name:f.name||'file',at:at}});
  var room=MOST-(picked[at]||[]).length,extra=all.length>room;all=all.slice(0,Math.max(0,room));
  picked[at]=(picked[at]||[]).concat(all);chips();
  if(extra)why('At most '+MOST+' files in one message.',true);
  for(var i=0;i<all.length;i++){
    var f=all[i],bad='';if(f.gone)continue;
    try{
      var p=await prepare(f.file);f.thumb=p.thumb;if(at===current)chips();if(f.gone)continue;
      if(p.blob.size>MAX)bad='it is larger than 25 MB';
      else{
        var r=await fetch('/api/attach?session='+encodeURIComponent(at)+'&name='+encodeURIComponent(f.name),{method:'POST',headers:{'content-type':'application/octet-stream','x-lain-key':key()},body:p.blob,signal:AbortSignal.timeout(180000)});
        var a=await r.json().catch(function(){return {}});if(r.status===403)forget();
        if(r.ok&&a.name)f.stored=a.name;else bad=a.error||'HTTP '+r.status;
      }
    }catch(e){bad="can't reach your computer"}
    f.file=null;if(bad){var gone=f.gone;drop(f);if(!gone&&at===current)why(f.name+' was not attached: '+bad+'.',true)}
    if(at===current)chips();
  }
}
async function submit(){
  var text=$('text').value.trim(),at=current,q=question(),mine=q?[]:picked[at]||[],files=mine.map(function(f){return f.stored}),same=JSON.stringify([text,files]);
  if(!(text||files.length)||busy||!at||files.some(function(f){return !f}))return;
  if(!attempt||attempt.same!==same||attempt.at!==at)attempt={same:same,at:at,once:String(Date.now())+Math.random()};
  var ok=await post(q?'/api/answer':'/api/send',q?{id:q.id,session:at,text:text}:{session:at,text:text,files:files,once:attempt.once});
  if(!ok)return;
  attempt=null;delete drafts[at];
  mine.forEach(drop);if(at===current)chips();
  if(at===current&&$('text').value.trim()===text){$('text').value='';grow();composer();tab='chat';draw(true);scrollTo(0,document.documentElement.scrollHeight)}
}
/* the keyboard covers a bar fixed to the bottom on iPhones: lift it by what is covered */
function lift(){var v=visualViewport;$('status').style.transform=v?'translateY('+Math.min(0,Math.round(v.height+v.offsetTop-innerHeight))+'px)':''}
function jump(){$('jump').hidden=!current||tab!=='chat'||atEnd()}
async function poll(){
  clearTimeout(timer);var mine=gen,first=!data;
  try{
    var r=await fetch(current?'/api/session?id='+encodeURIComponent(current):'/api/state',{headers:etag?{'if-none-match':etag}:{},signal:AbortSignal.timeout(10000)});
    if(mine!==gen)return;
    if(r.status===404){location.hash='';return}
    if(r.status===200){var next=await r.json();if(mine!==gen)return;etag=r.headers.get('etag')||'';data=next;if(!data.canStop)stopping=0;
      if(!String(getSelection()))draw();else etag='';
      if(first&&current)scrollTo(0,document.documentElement.scrollHeight)}
    else if(r.status!==304)throw new Error('HTTP '+r.status);
    $('offline').hidden=true;
  }catch(e){if(mine!==gen)return;$('offline').hidden=false}
  if(!document.hidden)timer=setTimeout(poll,current?1500:3000);
}
/* what the terminal does on Ctrl+C: the button rests until it has let go, or a few seconds passed */
async function halt(){if(!current||busy)return;var at=current;stopping=Date.now()+8000;status();if(!await post('/api/interrupt',{session:at},'Not stopped')&&at===current){stopping=0;status()}}
function route(){
  stopping=0;pics={};if($('view').open)$('view').close();
  var k=/^#k=([A-Za-z0-9_-]+)$/.exec(location.hash);
  if(k){keep(k[1]);history.replaceState(null,'',location.pathname)}   /* kept on this phone, out of the address bar */
  gen++;current=decodeURIComponent(location.hash.slice(1))||null;$('text').value=drafts[current]||'';chips();tab='chat';data=null;etag='';$('main').replaceChildren(el('div','empty','Loading…'));$('status').hidden=$('jump').hidden=true;poll()}
['chat','plan','jobs'].forEach(function(t){$('tab-'+t).onclick=function(){tab=t;draw(true);scrollTo(0,t==='chat'?document.documentElement.scrollHeight:0)}});
$('back').onclick=function(){location.hash=''};
$('stop').onclick=halt;
$('close').onclick=function(){$('view').close()};
$('view').onclose=function(){$('big').removeAttribute('src');if(history.state&&history.state.view)history.back()};
addEventListener('popstate',function(){if($('view').open)$('view').close()});
$('view').onpointerdown=down;$('view').onpointermove=move;$('view').onpointerup=$('view').onpointercancel=up;
$('view').addEventListener('wheel',function(e){e.preventDefault();zoomAt(zoom*Math.exp(-e.deltaY/400),e.clientX,e.clientY)},{passive:false});
$('big').onload=place;addEventListener('resize',function(){if($('view').open)place()});
$('jump').onclick=function(){scrollTo(0,document.documentElement.scrollHeight)};
addEventListener('hashchange',route);addEventListener('scroll',jump,{passive:true});
document.addEventListener('visibilitychange',function(){if(!document.hidden)poll()});
$('gate').onsubmit=function(e){e.preventDefault();unlock()};$('pass').oninput=status;$('skip').onclick=shutgate;
$('form').onsubmit=function(e){e.preventDefault();submit()};
$('text').oninput=function(){if(current)drafts[current]=$('text').value;grow();composer()};
$('attach').onclick=function(){$('pick').click()};
$('pick').onchange=function(){var l=Array.prototype.slice.call($('pick').files);$('pick').value='';add(l)};
$('text').addEventListener('paste',function(e){var l=e.clipboardData&&e.clipboardData.files;if(l&&l.length&&!question()){e.preventDefault();add(l)}});
if(window.ResizeObserver)new ResizeObserver(function(){document.documentElement.style.setProperty('--foot',$('status').offsetHeight+'px')}).observe($('status'));
if(window.visualViewport){visualViewport.addEventListener('resize',lift);visualViewport.addEventListener('scroll',lift)}
setInterval(status,1000);route();
`;

const ICON = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#d97757"/><path d="M22 16v32h22" fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/></svg>')}`;

function html(nonce) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="theme-color" media="(prefers-color-scheme:dark)" content="#262624"><meta name="theme-color" media="(prefers-color-scheme:light)" content="#faf9f5"><title>LAIN</title><link rel="icon" href="${ICON}"><style nonce="${nonce}">${CSS}</style></head><body>
<header><div class="bar"><button id="back" type="button" aria-label="All sessions" hidden>‹</button><h1 id="title">LAIN</h1><span id="sub" class="dim"></span></div>
<div id="offline" class="note bad" role="status" hidden>Can't reach your computer. Check that ZeroTier is on; trying again.</div>
<div id="tabs" class="tabs" role="tablist" hidden><button id="tab-chat" type="button" role="tab">Chat</button><button id="tab-plan" type="button" role="tab">Plan</button><button id="tab-jobs" type="button" role="tab">Jobs</button></div></header>
<main id="main"></main>
<button id="jump" type="button" aria-label="Go to the latest message" hidden>↓</button>
<dialog id="view" aria-label="Picture"><button id="close" type="button" aria-label="Close">✕</button><img id="big" alt="" draggable="false"></dialog>
<div id="status" hidden><div id="line"><span id="dot" class="dot"></span><span id="doing" class="what"></span><span id="clock"></span><button id="stop" type="button" hidden>Stop</button></div><form id="gate" hidden><p id="lead"></p><div><input id="pass" type="password" maxlength="128" aria-labelledby="lead"><button id="unlock" type="submit">Unlock</button><button id="skip" type="button">Not now</button></div><p id="gatewhy" class="note bad" role="status" hidden></p></form><div id="files" hidden></div><form id="form" hidden><input id="pick" type="file" multiple hidden><button id="attach" type="button" aria-label="Attach images or files"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.4 11.1l-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5"/></svg></button><textarea id="text" rows="1" maxlength="8000" aria-label="Message"></textarea><button id="send" type="submit">Send</button></form><div id="why" class="dim" role="status" hidden></div></div>
<script nonce="${nonce}">${JS}</script></body></html>`;
}

module.exports = { html, JS };
