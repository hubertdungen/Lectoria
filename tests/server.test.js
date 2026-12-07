const {test,before,after}=require('node:test');const assert=require('node:assert/strict');const http=require('node:http');const fs=require('node:fs/promises');const os=require('node:os');const path=require('node:path');
let upstream,server,base,temp,served; // served: the module instance behind the HTTP server (a test reloads the module)
function wav(seconds,rate=22050){const data=Buffer.alloc(Math.round(seconds*rate)*2);const h=Buffer.alloc(44);h.write('RIFF',0);h.writeUInt32LE(36+data.length,4);h.write('WAVEfmt ',8);h.writeUInt32LE(16,16);h.writeUInt16LE(1,20);h.writeUInt16LE(1,22);h.writeUInt32LE(rate,24);h.writeUInt32LE(rate*2,28);h.writeUInt16LE(2,32);h.writeUInt16LE(16,34);h.write('data',36);h.writeUInt32LE(data.length,40);return Buffer.concat([h,data]);}
let voiceCalls=0;
// Kavita's reader endpoints for the shared reading position; `kv.book` is served as chapter 50 of series 7.
const kv={progress:null,book:null,anns:[],ptoc:[],aborted:0,slowStarted:0};
function fakeKavita(req,res,input){const u=new URL(req.url,'http://x');const out=x=>{res.end(JSON.stringify(x));return true;};
  if(u.pathname==='/api/Download/chapter'){res.setHeader('Content-Disposition','attachment; filename="b.epub"');res.setHeader('Content-Type','application/epub+zip');res.end(kv.book);return true;}
  if(u.pathname==='/api/Series/chapter')return out({id:50,volumeId:9,pages:3,lastModifiedUtc:'2000-01-01T00:00:00'});
  if(u.pathname==='/api/Series/volume')return out({id:9,seriesId:7});
  if(u.pathname==='/api/Series/7')return out({id:7,libraryId:3});
  if(u.pathname==='/api/Reader/get-progress')return out(kv.progress||{volumeId:0,chapterId:50,pageNum:0,seriesId:0,libraryId:0,bookScrollId:null,lastModifiedUtc:'0001-01-01T00:00:00'});
  if(u.pathname==='/api/Reader/progress'){kv.progress={...input,lastModifiedUtc:new Date().toISOString().replace('Z','')};return out({});}
  if(u.pathname==='/api/annotation/create'){const a={...input,id:kv.anns.length+10,ownerUserId:1,ownerUsername:'alice',commentPlainText:String(input.commentHtml||'').replace(/<[^>]+>/g,''),createdUtc:'2026-10-15T10:00:00'};kv.anns.push(a);return out(a);}
  if(u.pathname==='/api/annotation/all')return out(kv.anns);
  if(u.pathname==='/api/annotation/update'){const i=kv.anns.findIndex(a=>a.id===input.id);kv.anns[i]={...input,commentPlainText:String(input.commentHtml||'').replace(/<[^>]+>/g,'')};return out({});}
  if(/^\/api\/annotation\/\d+$/.test(u.pathname))return out(kv.anns.find(a=>a.id===Number(u.pathname.split('/').pop())));
  if(u.pathname==='/api/annotation'&&req.method==='DELETE'){kv.anns=kv.anns.filter(a=>a.id!==Number(u.searchParams.get('annotationId')));return out({});}
  if(u.pathname==='/api/reader/create-ptoc'){kv.ptoc.push({...input});return out({});}
  if(u.pathname==='/api/reader/ptoc'&&req.method==='DELETE'){kv.ptoc=kv.ptoc.filter(b=>!(b.pageNumber===Number(u.searchParams.get('pageNum'))&&b.title===u.searchParams.get('title')));return out({});}
  if(u.pathname==='/api/reader/ptoc')return out(kv.ptoc);
  if(u.pathname==='/api/users/get-preferences')return out({bookReaderHighlightSlots:[0,1,2,3,4].map(i=>({slotNumber:i,color:{r:i*50,g:200,b:10,a:.4}}))});
  if(u.pathname==='/api/series/on-deck')return out([{id:7,name:'Partilhado',pages:3,pagesRead:1},{id:8,name:'Outro livro',pages:10,pagesRead:4,latestReadDate:'2026-10-14T10:00:00'}]);
  if(u.pathname==='/api/reader/continue-point')return out({id:u.searchParams.get('seriesId')==='7'?50:60});
  return false;}
before(async()=>{temp=await fs.mkdtemp(path.join(os.tmpdir(),'lectoria-test-'));process.env.LECTORIA_DATA=temp;process.env.LECTORIA_LIVE_HOLD_MS='300';process.env.LECTORIA_GOVERNOR='0';process.env.LECTORIA_PYTHON='';process.env.LECTORIA_CLOUD_DIR=path.join(temp,'cloud');process.env.LECTORIA_VOICE_KEY_FILE=path.join(temp,'key');process.env.LECTORIA_CACHE_DIR=path.join(temp,'cache');await fs.writeFile(path.join(temp,'key'),'k'.repeat(40));upstream=http.createServer(async(req,res)=>{let text='';for await(const c of req)text+=c;const input=JSON.parse(text||'{}');if(fakeKavita(req,res,input))return;res.setHeader('Content-Type','application/json');if(req.url==='/api/voice/status')return res.end(JSON.stringify({available:true,voices:[{id:'pt_PT-tugao',name:'Tugão · Português de Portugal',lang:'pt-PT'}]}));if(req.url==='/api/voice'){voiceCalls++;if(req.headers['x-voice-bridge']!=='k'.repeat(40)){res.writeHead(401);return res.end('{}');}if(String(input.text).includes('LENTO')){kv.slowStarted++;const done=await new Promise(r=>{const timer=setTimeout(()=>r(true),1500);res.on('close',()=>{if(!res.writableEnded){clearTimeout(timer);kv.aborted++;r(false);}});});if(!done)return;}if(String(input.text).includes('FALLBACK'))res.setHeader('X-Voice-Fallback','pt_PT-tugao');res.setHeader('Content-Type','audio/wav');return res.end(wav(0.1));}if(req.url.startsWith('/feeds/posts/summary'))return res.end(JSON.stringify({feed:{title:{$t:'Blogue de teste'}}}));if(req.url.startsWith('/feeds/posts/default/25919755497274437'))return res.end(JSON.stringify({entry:{id:{$t:'tag:blogger.com,1999:blog-1.post-25919755497274437'},title:{$t:'Um artigo'},content:{$t:'<p>Primeiro <i>parágrafo</i>.<sup>12</sup></p><script>alert(1)</script><p>Segundo <strong>parágrafo</strong>.</p>'}}}));if(req.url.startsWith('/feeds/posts/default'))return res.end(JSON.stringify({feed:{title:{$t:'Blogue de teste'},'openSearch$totalResults':{$t:'1'},entry:[{id:{$t:'tag:blogger.com,1999:blog-1.post-25919755497274437'},title:{$t:'Um artigo'},published:{$t:'2026-10-08T01:00:00Z'},link:[{rel:'alternate',href:'http://blog/x'}],content:{$t:'<p>Olá</p><img src="https://blogartifex.example/media/a.jpg">'},'media$thumbnail':{url:'https://blogger.googleusercontent.com/img/s72-c/capa.jpg'}},{id:{$t:'tag:blogger.com,1999:blog-1.post-2'},title:{$t:'Sem imagem'},content:{$t:'<p>Só texto</p><img src="javascript:alert(1)">'}}]}}));if(req.url.startsWith('/api/image/series-cover')){res.setHeader('Content-Type','image/png');return res.end(new URL(req.url,'http://x').searchParams.get('apiKey')==='key-'+'alice'?Buffer.from('PNGDATA'):'');}if(req.url==='/api/Account/login'){if(input.password!=='correct'){res.writeHead(401);return res.end('{}');}res.end(JSON.stringify({apiKey:'key-'+input.username,id:input.username==='alice'?1:2,username:input.username,token:'test.'+Buffer.from(JSON.stringify({exp:Math.floor(Date.now()/1000)+14*86400})).toString('base64url')+'.signature'}));}else{res.end('[]');}});await new Promise(r=>upstream.listen(0,'127.0.0.1',r));process.env.LECTORIA_KAVITA_URL='http://127.0.0.1:'+upstream.address().port;process.env.LECTORIA_VOICE_URL=process.env.LECTORIA_KAVITA_URL;process.env.LECTORIA_BLOGS=process.env.LECTORIA_KAVITA_URL;served=require('../server');const{handle}=served;server=http.createServer(handle);await new Promise(r=>server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+server.address().port;});
after(async()=>{await new Promise(r=>server.close(r));await new Promise(r=>upstream.close(r));await fs.rm(temp,{recursive:true,force:true});});
async function login(username){const response=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username,password:'correct'})});assert.equal(response.status,200);assert.match(response.headers.get('set-cookie'),/HttpOnly; SameSite=Strict/);return response.headers.get('set-cookie').split(';')[0];}
test('requires authentication for documents and voice, and rejects cross-origin writes',async()=>{for(const route of ['documents','voices','voice','libraries'])assert.equal((await fetch(base+'/api/'+route)).status,401);const r=await fetch(base+'/api/login',{method:'POST',headers:{Origin:'https://elsewhere.example','Content-Type':'application/json'},body:'{}'});assert.equal(r.status,403);assert.equal((await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'alice',password:'wrong'})})).status,401);});
test('isolates saved documents and progress between Kavita accounts',async()=>{const alice=await login('alice'),bob=await login('bob');const headers={Cookie:alice,'Content-Type':'application/json'};let response=await fetch(base+'/api/documents',{method:'POST',headers,body:JSON.stringify({title:'My book',sections:[{title:'First',text:'This is a private reading.'}]})});assert.equal(response.status,201);const doc=await response.json();response=await fetch(base+'/api/documents/'+doc.id+'/progress',{method:'PUT',headers,body:JSON.stringify({section:0,position:9})});assert.equal(response.status,200);assert.deepEqual(await(await fetch(base+'/api/documents/'+doc.id+'/progress',{headers:{Cookie:alice}})).json(),{section:0,position:9});assert.equal((await fetch(base+'/api/documents/'+doc.id,{headers:{Cookie:bob}})).status,404);assert.deepEqual(await(await fetch(base+'/api/documents',{headers:{Cookie:bob}})).json(),[]);assert.equal((await fetch(base+'/api/documents/'+doc.id+'/progress',{method:'PUT',headers,body:JSON.stringify({section:-1,position:0})})).status,400);await fetch(base+'/api/documents/'+doc.id,{method:'DELETE',headers});assert.deepEqual(await(await fetch(base+'/api/documents',{headers:{Cookie:alice}})).json(),[]);});
test('rejects invalid document structures and unsupported uploads',async()=>{const Cookie=await login('alice');for(const body of [{}, {sections:[]},{sections:[{title:'x',text:123}]},{sections:[{title:'x',text:' '}]}])assert.equal((await fetch(base+'/api/documents',{method:'POST',headers:{Cookie,'Content-Type':'application/json'},body:JSON.stringify(body)})).status,400);assert.equal((await fetch(base+'/api/upload?name=secret.exe',{method:'POST',headers:{Cookie},body:'invalid'})).status,400);});
test('serves only public assets, with an explicit content security policy',async()=>{const r=await fetch(base+'/');assert.equal(r.status,200);assert.match(r.headers.get('content-security-policy'),/object-src 'none'/);assert.equal((await fetch(base+'/server.js')).status,404);assert.equal((await fetch(base+'/.env')).status,404);assert.equal((await fetch(base+'/api/documents/..%2f..%2fserver.js',{headers:{Cookie:await login('alice')}})).status,404);});

test('imports blog posts only from the configured blogs',async()=>{const Cookie=await login('alice');const headers={Cookie,'Content-Type':'application/json'};assert.deepEqual((await(await fetch(base+'/api/blogs',{headers})).json()).map(b=>b.title),['Blogue de teste']);const posts=await(await fetch(base+'/api/blog-posts?blog=0',{headers})).json();assert.equal(posts.posts[0].id,'25919755497274437');assert.equal(posts.posts[0].image,'https://blogger.googleusercontent.com/img/s400/capa.jpg');assert.equal(posts.posts[1].image,null);assert.equal((await fetch(base+'/api/blog-posts?blog=1',{headers})).status,400);const r=await fetch(base+'/api/import-post',{method:'POST',headers,body:JSON.stringify({blog:0,post:'25919755497274437'})});assert.equal(r.status,200);const doc=await r.json();assert.equal(doc.title,'Um artigo');assert.equal(doc.source,'Blogue de teste');assert.equal(doc.sections[0].text,'Primeiro parágrafo.12\n\nSegundo parágrafo.');assert.deepEqual(doc.sections[0].styles.map(([a,b,m])=>[doc.sections[0].text.slice(a,b),m]),[['parágrafo',2],['12',4],['parágrafo',1]]);assert.equal((await fetch(base+'/api/import-post',{method:'POST',headers,body:JSON.stringify({blog:0,post:'../x'})})).status,400);await fetch(base+'/api/documents/'+doc.id,{method:'DELETE',headers});});
test('generates a full audio file in the background and records the measured speed',async()=>{const {tick,pcm}=require('../server');const Cookie=await login('alice');const headers={Cookie,'Content-Type':'application/json'};const doc=await(await fetch(base+'/api/documents',{method:'POST',headers,body:JSON.stringify({title:'Livro: teste/áudio',sections:[{title:'Um',text:'Primeira frase. Segunda frase.'},{title:'Dois',text:'Terceira frase.'}]})})).json();for(const body of [{doc:doc.id,voice:'nope',rate:1,destination:'download'},{doc:doc.id,voice:'pt_PT-tugao',rate:3,destination:'download'},{doc:doc.id,voice:'pt_PT-tugao',rate:1,destination:'usb'},{doc:'0'.repeat(32),voice:'pt_PT-tugao',rate:1,destination:'download'}])assert.notEqual((await fetch(base+'/api/jobs',{method:'POST',headers,body:JSON.stringify(body)})).status,201,JSON.stringify(body));const later=await(await fetch(base+'/api/jobs',{method:'POST',headers,body:JSON.stringify({doc:doc.id,voice:'pt_PT-tugao',rate:1,destination:'download',startAt:new Date(Date.now()+3600000).toISOString()})})).json();assert.equal((await fetch(base+'/api/jobs',{method:'POST',headers,body:JSON.stringify({doc:doc.id,voice:'pt_PT-tugao',rate:1,destination:'cloud'})})).status,409,'same title, voice and speed is refused');const job=await(await fetch(base+'/api/jobs',{method:'POST',headers,body:JSON.stringify({doc:doc.id,voice:'pt_PT-tugao',rate:1,destination:'cloud',force:true})})).json();assert.equal(job.status,'queued');assert.equal(job.total.chunks,2);assert.ok(job.eta>=0);const before=voiceCalls;await tick();await tick();const list=(await(await fetch(base+'/api/jobs',{headers})).json());const done=list.jobs.find(j=>j.id===job.id),pending=list.jobs.find(j=>j.id===later.id);assert.equal(done.status,'done',done.error);assert.equal(pending.status,'queued');assert.equal(voiceCalls-before,2);assert.ok(done.file.endsWith('.wav'));assert.ok(list.speeds['pt_PT-tugao']>0);assert.match(done.cloudPath,/Livro teste áudio · Tugão\.wav$/);const audio=await fetch(base+'/api/jobs/'+job.id+'/audio',{headers:{Cookie}});assert.equal(audio.headers.get('content-type'),'audio/wav');const data=Buffer.from(await audio.arrayBuffer());const parsed=pcm(data);assert.equal(parsed.rate,22050);assert.equal(parsed.data.length,2*Math.round(0.1*22050)*2+2*Math.round(22050*0.4)*2+2*Math.round(22050*0.8)*2);assert.equal((await fetch(base+'/api/jobs/'+later.id+'/audio',{headers:{Cookie}})).status,409);assert.equal((await fetch(base+'/api/jobs/'+job.id+'/audio',{headers:{Cookie:await login('bob')}})).status,404);for(const id of [job.id,later.id])assert.equal((await fetch(base+'/api/jobs/'+id,{method:'DELETE',headers})).status,200);assert.deepEqual((await(await fetch(base+'/api/jobs',{headers})).json()).jobs,[]);});

test('sessions survive a restart and last beyond twelve hours',async()=>{const cookie=await login('alice');const r=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'alice',password:'correct'})});assert.ok(Number(r.headers.get('set-cookie').match(/Max-Age=(\d+)/)[1])>13*86400);await new Promise(r=>setTimeout(r,700));const saved=JSON.parse(await fs.readFile(path.join(temp,'sessions.json'),'utf8'));assert.ok(saved[cookie.split('=')[1]]);delete require.cache[require.resolve('../server')];const fresh=http.createServer(require('../server').handle);await new Promise(r=>fresh.listen(0,'127.0.0.1',r));assert.equal((await fetch('http://127.0.0.1:'+fresh.address().port+'/api/session',{headers:{Cookie:cookie}})).status,200);await new Promise(r=>fresh.close(r));});

test('proxies Kavita series covers with the account api key',async()=>{const Cookie=await login('alice');const r=await fetch(base+'/api/cover?series=5',{headers:{Cookie}});assert.equal(r.status,200);assert.equal(r.headers.get('content-type'),'image/png');assert.equal(await r.text(),'PNGDATA');assert.equal((await fetch(base+'/api/cover?series=x',{headers:{Cookie}})).status,400);});

test('keeps a queue and playlists per account',async()=>{const Cookie=await login('alice');const headers={Cookie,'Content-Type':'application/json'};const a='a'.repeat(32),b='b'.repeat(32);assert.deepEqual(await(await fetch(base+'/api/queue',{headers})).json(),{items:[]});assert.equal((await fetch(base+'/api/queue',{method:'PUT',headers,body:JSON.stringify({items:['../x']})})).status,400);await fetch(base+'/api/queue',{method:'PUT',headers,body:JSON.stringify({items:[a,b]})});assert.deepEqual((await(await fetch(base+'/api/queue',{headers})).json()).items,[a,b]);assert.deepEqual((await(await fetch(base+'/api/queue',{headers:{Cookie:await login('bob')}})).json()).items,[]);const created=await(await fetch(base+'/api/playlists',{method:'POST',headers,body:JSON.stringify({name:'  Noite  ',items:[a]})})).json();assert.equal(created.name,'Noite');const updated=await(await fetch(base+'/api/playlists/'+created.id,{method:'PUT',headers,body:JSON.stringify({items:[a,b],name:'Noite longa'})})).json();assert.deepEqual([updated.name,updated.items],['Noite longa',[a,b]]);assert.equal((await(await fetch(base+'/api/playlists',{headers})).json()).length,1);assert.equal((await fetch(base+'/api/playlists/'+created.id,{method:'DELETE',headers})).status,200);assert.deepEqual(await(await fetch(base+'/api/playlists',{headers})).json(),[]);assert.equal((await fetch(base+'/api/playlists',{method:'POST',headers,body:JSON.stringify({name:''})})).status,400);});

test('caches host-synthesised passages on disk and reports which texts are cached',async()=>{const Cookie=await login('alice');const headers={Cookie,'Content-Type':'application/json'};const body=JSON.stringify({text:'Uma frase para guardar.',voice:'pt_PT-tugao',rate:1});const before=voiceCalls;const first=await fetch(base+'/api/voice',{method:'POST',headers,body});assert.equal(first.status,200);assert.equal(first.headers.get('x-lectoria-cache'),null);await new Promise(r=>setTimeout(r,100));const second=await fetch(base+'/api/voice',{method:'POST',headers,body});assert.equal(second.headers.get('x-lectoria-cache'),'hit');assert.equal(voiceCalls-before,1);assert.equal(Buffer.from(await second.arrayBuffer()).toString('ascii',0,4),'RIFF');assert.deepEqual(await(await fetch(base+'/api/voice/cached',{method:'POST',headers,body:JSON.stringify({voice:'pt_PT-tugao',rate:1,texts:['Uma frase para guardar.','Outra.']})})).json(),{cached:[true,false]});const fb=await fetch(base+'/api/voice',{method:'POST',headers,body:JSON.stringify({text:'FALLBACK não guarda.',voice:'sopro_ref_odisseia',rate:1})});assert.equal(fb.status,200);await new Promise(r=>setTimeout(r,50));assert.deepEqual(await(await fetch(base+'/api/voice/cached',{method:'POST',headers,body:JSON.stringify({voice:'sopro_ref_odisseia',rate:1,texts:['FALLBACK não guarda.']})})).json(),{cached:[false]});});

test('stores compressed covers for documents and playlists and hands them to audio jobs',async()=>{const Cookie=await login('alice');const headers={Cookie,'Content-Type':'application/json'};const doc=await(await fetch(base+'/api/documents',{method:'POST',headers,body:JSON.stringify({title:'Com capa',sections:[{title:'Um',text:'Texto.'}]})})).json();const png=Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),Buffer.alloc(32)]);assert.equal((await fetch(base+'/api/documents/'+doc.id+'/cover',{method:'POST',headers:{Cookie},body:Buffer.from('not an image')})).status,400);assert.equal((await fetch(base+'/api/documents/'+doc.id+'/cover',{method:'POST',headers:{Cookie},body:png})).status,200);const got=await fetch(base+'/api/documents/'+doc.id+'/cover',{headers:{Cookie}});assert.equal(got.headers.get('content-type'),'image/png');assert.equal((await(await fetch(base+'/api/documents',{headers})).json()).find(d=>d.id===doc.id).cover,'own');const job=await(await fetch(base+'/api/jobs',{method:'POST',headers,body:JSON.stringify({doc:doc.id,voice:'pt_PT-tugao',rate:1,destination:'download'})})).json();assert.equal(job.cover,'./api/documents/'+doc.id+'/cover');await fetch(base+'/api/jobs/'+job.id,{method:'DELETE',headers});const playlist=await(await fetch(base+'/api/playlists',{method:'POST',headers,body:JSON.stringify({name:'Capas'})})).json();assert.equal((await fetch(base+'/api/playlists/'+playlist.id+'/cover',{method:'POST',headers:{Cookie},body:png})).status,200);assert.equal((await(await fetch(base+'/api/playlists',{headers})).json())[0].cover,'own');await fetch(base+'/api/documents/'+doc.id,{method:'DELETE',headers});assert.equal((await fetch(base+'/api/documents/'+doc.id+'/cover',{headers:{Cookie}})).status,404);await fetch(base+'/api/playlists/'+playlist.id,{method:'DELETE',headers});});

test('keeps user settings on the server',async()=>{const Cookie=await login('alice');const headers={Cookie,'Content-Type':'application/json'};assert.deepEqual(await(await fetch(base+'/api/settings',{headers})).json(),{});assert.equal((await fetch(base+'/api/settings',{method:'PUT',headers,body:JSON.stringify({voice:'pt_PT-tugao',cacheAhead:4})})).status,200);assert.equal((await fetch(base+'/api/settings',{method:'PUT',headers,body:JSON.stringify({'bad key':'x'})})).status,400);assert.deepEqual(await(await fetch(base+'/api/settings',{headers})).json(),{voice:'pt_PT-tugao',cacheAhead:'4'});assert.deepEqual(await(await fetch(base+'/api/settings',{headers:{Cookie:await login('bob')}})).json(),{});});

test('automatic audio starts at the next occurrence of the chosen hour, or now', () => {
  const { nextAt } = require('../server.js');
  const at = nextAt('3'), now = Date.now();
  assert.equal(at.getHours(), 3); assert.equal(at.getMinutes(), 0);
  assert.ok(at > now && at - now <= 86400000);
  assert.ok(Math.abs(nextAt('') - now) < 1000); assert.ok(Math.abs(nextAt('99') - now) < 1000);
});

test('keeps the EPUB edition and serves it without scripts or paths outside the book', async () => {
  const Cookie = await login('alice');
  const book = require('node:child_process').execFileSync('python3', ['-c', `
import io,zipfile,sys
b=io.BytesIO();z=zipfile.ZipFile(b,'w')
z.writestr('mimetype','application/epub+zip')
z.writestr('META-INF/container.xml','<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/c.opf"/></rootfiles></container>')
z.writestr('OEBPS/c.opf','<package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Ed</dc:title></metadata><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>')
z.writestr('OEBPS/a.xhtml','<html xmlns="http://www.w3.org/1999/xhtml"><body><h2>Um</h2><p>Texto <em>belo</em>.</p><script>alert(1)</script></body></html>')
z.close();sys.stdout.buffer.write(b.getvalue())`]);
  const doc = await (await fetch(base + '/api/upload?name=ed.epub', { method: 'POST', headers: { Cookie, 'Content-Type': 'application/octet-stream' }, body: book })).json();
  assert.equal(doc.book, true); assert.equal(doc.sections[0].href, 'OEBPS/a.xhtml');
  const page = await fetch(base + `/api/documents/${doc.id}/book/OEBPS/a.xhtml`, { headers: { Cookie } });
  assert.equal(page.status, 200); assert.match(page.headers.get('content-security-policy'), /script-src 'none'/); assert.match(await page.text(), /<em>belo<\/em>/);
  for (const bad of ['..%2F' + doc.id + '.json', '%2E%2E/%2E%2E/settings.json', '..%2F..%2Fsettings.json']) assert.ok([400, 404].includes((await fetch(base + `/api/documents/${doc.id}/book/${bad}`, { headers: { Cookie } })).status), bad);
  assert.equal((await fetch(base + `/api/documents/${doc.id}/book/OEBPS/a.xhtml`, { headers: { Cookie: await login('bob') } })).status, 404);
});

test('shares the reading position with Kavita: section = page, paragraph = bookScrollId, both ways', async () => {
  const Cookie = await login('alice'), headers = { Cookie, 'Content-Type': 'application/json' };
  kv.book = require('node:child_process').execFileSync('python3', ['-c', `
import io,zipfile,sys
b=io.BytesIO();z=zipfile.ZipFile(b,'w')
z.writestr('mimetype','application/epub+zip')
z.writestr('META-INF/container.xml','<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="c.opf"/></rootfiles></container>')
z.writestr('c.opf','<package xmlns="http://www.idpf.org/2007/opf"><metadata/><manifest><item id="c" href="cover.xhtml" media-type="application/xhtml+xml"/><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="b.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/><itemref idref="a"/><itemref idref="b"/></spine></package>')
z.writestr('cover.xhtml','<html xmlns="http://www.w3.org/1999/xhtml"><body><img src="c.jpg"/></body></html>')
z.writestr('a.xhtml','<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Um, primeiro.</p><div><p>Dois, <em>segundo</em>.</p><p>Três, terceiro.</p></div></body></html>')
z.writestr('b.xhtml','<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Quatro, quarto.</p><p>Fim.</p></body></html>')
z.close();sys.stdout.buffer.write(b.getvalue())`]);
  const doc = await (await fetch(base + '/api/import-book', { method: 'POST', headers, body: JSON.stringify({ chapter: 50, series: 7, title: 'Partilhado' }) })).json();
  assert.deepEqual(doc.sections.map(s => s.page), [1, 2]);
  const put = p => fetch(base + `/api/documents/${doc.id}/progress`, { method: 'PUT', headers, body: JSON.stringify(p) });
  const { chunks } = require('../public/chunks.js'); const at = (s, word) => chunks(doc.sections[s].text).join('').indexOf(word); const text = doc.sections[0].text;
  assert.equal((await put({ section: 0, position: at(0, 'segundo') })).status, 200);
  assert.deepEqual({ ...kv.progress, lastModifiedUtc: undefined }, { volumeId: 9, chapterId: 50, pageNum: 1, seriesId: 7, libraryId: 3, bookScrollId: '//body/div[1]/p[1]', lastModifiedUtc: undefined });
  await put({ section: 1, position: at(1, 'Fim') });
  assert.equal(kv.progress.pageNum, 3); // last paragraph of the book: read
  // Read further in Kavita's own reader: Lectoria opens there.
  kv.progress = { ...kv.progress, pageNum: 1, bookScrollId: '//body/div[1]/p[2]', lastModifiedUtc: new Date(Date.now() + 5000).toISOString().replace('Z', '') };
  assert.deepEqual(await (await fetch(base + `/api/documents/${doc.id}/progress`, { headers: { Cookie } })).json(), { section: 0, position: at(0, 'Três') });
  kv.progress = { ...kv.progress, pageNum: 3, bookScrollId: null, lastModifiedUtc: new Date(Date.now() + 10000).toISOString().replace('Z', '') };
  assert.deepEqual(await (await fetch(base + `/api/documents/${doc.id}/progress`, { headers: { Cookie } })).json(), { section: 1, position: at(1, 'Fim') });
  const listed = (await (await fetch(base + '/api/documents', { headers: { Cookie } })).json()).find(d => d.id === doc.id);
  assert.equal(listed.progress.section, 1); assert.equal(listed.progress.read, true);
  // Bookmarks and notes live in Kavita: personal table of contents + annotations, at the paragraph's xpath.
  const notes = p => fetch(base + `/api/documents/${doc.id}/notes` + (p || ''), { headers });
  const post = n => fetch(base + `/api/documents/${doc.id}/notes`, { method: 'POST', headers, body: JSON.stringify(n) }).then(r => r.json());
  const note = await post({ kind: 'note', section: 0, position: at(0, 'segundo'), text: 'segundo', comment: 'Linha 1\nLinha <2>', color: 3 });
  assert.match(note.id, /^a\d+$/);
  const ann = kv.anns[0];
  assert.equal(ann.xPath, '//body/div[1]/p[1]'); assert.equal(ann.pageNumber, 1); assert.equal(ann.selectedSlotIndex, 3); assert.equal(ann.chapterId, 50); assert.equal(ann.libraryId, 3);
  assert.deepEqual(JSON.parse(ann.comment), { ops: [{ insert: 'Linha 1\nLinha <2>\n' }] }); assert.equal(ann.commentHtml, '<p>Linha 1<br>Linha &lt;2&gt;</p>');
  const mark = await post({ kind: 'bookmark', section: 0, position: at(0, 'Três'), text: '' });
  assert.equal(kv.ptoc[0].bookScrollId, '//body/div[1]/p[2]'); assert.equal(kv.ptoc[0].title, 'Três, terceiro.');
  // Made in Kavita's own reader (a span inside the paragraph): placed on the quoted words.
  kv.anns.push({ id: 99, xPath: '//body/div[1]/p[2]/span[1]', selectedText: 'terceiro', pageNumber: 1, selectedSlotIndex: 1, commentPlainText: 'do Kavita', ownerUserId: 2, ownerUsername: 'bob' });
  let list = await (await notes()).json();
  assert.deepEqual(list.map(n => [n.kind, n.section, n.position, n.mine]), [['note', 0, at(0, 'segundo'), true], ['note', 0, at(0, 'terceiro'), false], ['bookmark', 0, at(0, 'Três'), true]]);
  assert.equal((await fetch(base + `/api/documents/${doc.id}/notes/a99`, { method: 'PUT', headers, body: JSON.stringify({ comment: 'x' }) })).status, 403);
  assert.equal((await fetch(base + `/api/documents/${doc.id}/notes/${note.id}`, { method: 'PUT', headers, body: JSON.stringify({ comment: 'Mudada', color: 0 }) })).status, 200);
  assert.equal(kv.anns[0].commentPlainText, 'Mudada'); assert.equal(kv.anns[0].selectedSlotIndex, 0);
  for (const id of [note.id, mark.id]) assert.equal((await fetch(base + `/api/documents/${doc.id}/notes/${id}`, { method: 'DELETE', headers })).status, 200);
  assert.deepEqual(kv.ptoc, []); assert.deepEqual(kv.anns.map(a => a.id), [99]);
  // Highlight colours come from the account's Kavita slots; "A ler no Kavita" leaves out books already on the shelf.
  assert.deepEqual((await (await fetch(base + '/api/highlight-colors', { headers })).json())[1], { r: 50, g: 200, b: 10, a: 0.4 });
  assert.deepEqual((await (await fetch(base + '/api/kavita/reading', { headers })).json()).map(b => [b.series, b.chapter, b.percent]), [[8, 60, 40]]);
});

test('keeps bookmarks and notes of local documents in the account', async () => {
  const Cookie = await login('alice'), headers = { Cookie, 'Content-Type': 'application/json' };
  const doc = await (await fetch(base + '/api/documents', { method: 'POST', headers, body: JSON.stringify({ title: 'Local', sections: [{ title: 'A', text: 'Um texto local.12', styles: [[0, 2, 1], [3, 8, 2], [15, 17, 4]] }] }) })).json();
  const n = await (await fetch(base + `/api/documents/${doc.id}/notes`, { method: 'POST', headers, body: JSON.stringify({ kind: 'note', section: 0, position: 3, text: 'texto', comment: 'c', color: 9 }) })).json();
  assert.equal(n.color, 0); assert.equal((await fetch(base + `/api/documents/${doc.id}/notes`, { method: 'POST', headers, body: JSON.stringify({ kind: 'note', section: 4, position: 0 }) })).status, 400);
  await fetch(base + `/api/documents/${doc.id}/notes/${n.id}`, { method: 'PUT', headers, body: JSON.stringify({ comment: 'nova', color: 2 }) });
  assert.deepEqual((await (await fetch(base + `/api/documents/${doc.id}/notes`, { headers })).json()).map(x => [x.comment, x.color]), [['nova', 2]]);
  assert.equal((await fetch(base + `/api/documents/${doc.id}/notes`, { headers: { Cookie: await login('bob') } })).status, 404);
  // Word export: bookmark as a Word bookmark, note as a Word comment over the quoted words, highlight shading.
  await fetch(base + `/api/documents/${doc.id}/notes`, { method: 'POST', headers, body: JSON.stringify({ kind: 'bookmark', section: 0, position: 0, text: '' }) });
  const docx = await fetch(base + `/api/documents/${doc.id}/export.docx`, { headers: { Cookie } });
  assert.equal(docx.status, 200); assert.match(docx.headers.get('content-disposition'), /Local%20\(Lectoria\)\.docx/);
  const parts = JSON.parse(require('node:child_process').execFileSync('python3', ['-c', 'import zipfile,io,sys,json;z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()));print(json.dumps({n:z.read(n).decode() for n in ["word/document.xml","word/comments.xml"]}))'], { input: Buffer.from(await docx.arrayBuffer()) }));
  assert.match(parts['word/document.xml'], /<w:bookmarkStart w:id="\d+" w:name="M\d\d_Um_texto_local_12"\/>/);
  assert.match(parts['word/document.xml'], /<w:r><w:rPr><w:b\/><\/w:rPr><w:t xml:space="preserve">Um<\/w:t><\/w:r>/);
  assert.match(parts['word/document.xml'], /<w:commentRangeStart w:id="(\d+)"\/><w:r><w:rPr><w:i\/><w:shd [^>]*w:fill="[0-9A-F]{6}"\/><\/w:rPr><w:t xml:space="preserve">texto<\/w:t><\/w:r><w:commentRangeEnd w:id="\1"\/>/);
  assert.match(parts['word/document.xml'], /<w:r><w:rPr><w:vertAlign w:val="superscript"\/><\/w:rPr><w:t xml:space="preserve">12<\/w:t><\/w:r>/);
  assert.match(parts['word/comments.xml'], /w:author="alice"[^>]*>.*nova/);
  assert.equal((await fetch(base + `/api/documents/${doc.id}/export`, { method: 'POST', headers, body: '{}' })).status, 400); // no export folder configured here
  await fetch(base + `/api/documents/${doc.id}`, { method: 'DELETE', headers });
});

test('live reading interrupts a full-audio passage, and a prioritised job takes over at the next passage', async () => {
  const { tick } = served; const Cookie = await login('alice'), headers = { Cookie, 'Content-Type': 'application/json' };
  const mk = async (title, text) => (await (await fetch(base + '/api/documents', { method: 'POST', headers, body: JSON.stringify({ title, sections: [{ title: 'Um', text }] }) })).json()).id;
  const job = async doc => (await (await fetch(base + '/api/jobs', { method: 'POST', headers, body: JSON.stringify({ doc, voice: 'pt_PT-tugao', rate: 1, destination: 'download', force: true }) })).json()).id;
  const status = async id => (await (await fetch(base + '/api/jobs', { headers: { Cookie } })).json()).jobs.find(j => j.id === id).status;
  const a = await job(await mk('Longo', 'LENTO um.\n\nLENTO dois.\n\nLENTO três.')), b = await job(await mk('Curto', 'Só isto.'));
  const first = tick(); while (!kv.slowStarted) await new Promise(r => setTimeout(r, 20));
  // The reader asks for a passage while the job's passage is being made: the job's request is dropped at once.
  const t0 = Date.now(); const live = await fetch(base + '/api/voice', { method: 'POST', headers, body: JSON.stringify({ text: 'Agora, ao vivo.', voice: 'pt_PT-tugao', rate: 1 }) });
  assert.equal(live.status, 200); assert.ok(Date.now() - t0 < 1000, 'live waited ' + (Date.now() - t0) + ' ms');
  for (let i = 0; i < 50 && !kv.aborted; i++) await new Promise(r => setTimeout(r, 10)); assert.equal(kv.aborted, 1);
  // Priority for the other book: the long one yields after its current passage and goes back to the queue.
  assert.equal((await fetch(base + `/api/jobs/${b}/priority`, { method: 'POST', headers, body: JSON.stringify({ now: true }) })).status, 200);
  await first; assert.equal(await status(a), 'queued');
  await tick(); assert.equal(await status(b), 'done'); assert.equal(await status(a), 'queued');
  await tick(); assert.equal(await status(a), 'done');
  assert.equal((await fetch(base + `/api/jobs/${b}/priority`, { method: 'POST', headers, body: '{}' })).status, 409);
});

test('estimates count only passages not yet in the cache, and cache hits do not touch the measured speed', async () => {
  const { tick } = served; const Cookie = await login('alice'), headers = { Cookie, 'Content-Type': 'application/json' };
  const doc = (await (await fetch(base + '/api/documents', { method: 'POST', headers, body: JSON.stringify({ title: 'Cache e previsão', sections: [{ title: 'Um', text: 'Uma frase nova para a cache.\n\nOutra frase nova.' }] }) })).json()).id;
  const left = async () => (await (await fetch(base + `/api/documents/${doc}/uncached?voice=pt_PT-tugao&rate=1`, { headers: { Cookie } })).json());
  assert.deepEqual(await left(), { chars: 45, total: 45 });
  const make = async () => (await (await fetch(base + '/api/jobs', { method: 'POST', headers, body: JSON.stringify({ doc, voice: 'pt_PT-tugao', rate: 1, destination: 'download', force: true }) })).json());
  const first = await make(); assert.equal(first.todo, 45); await tick();
  assert.equal((await left()).chars, 0);
  const stats = () => JSON.parse(require('node:fs').readFileSync(path.join(temp, 'stats.json'), 'utf8'))['pt_PT-tugao'];
  const before = stats(); const second = await make(); assert.equal(second.todo, 0); assert.equal(second.eta, 0);
  await tick(); assert.deepEqual(stats(), before);
});
