// Loopback-only visual fixture. Reuses authored Social Inbox code; no SDK or backend.
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const ROOT=resolve(import.meta.dirname,'..');
const CSP="default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'none'; img-src 'none'; font-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
const HTML=`<!doctype html><html lang="mn"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SYNTHETIC MOCK — MOMO Чат шүүх</title><link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/fixture.css"><script defer src="/fixture-bootstrap.js"></script><script defer src="/social-service.js"></script><script defer src="/social.js"></script></head><body><header class="fixture-banner"><strong>SYNTHETIC MOCK · Зөвхөн local туршилт</strong><p>Бодит Facebook чат, Supabase, ERP захиалга болон Messenger илгээлт холбогдоогүй. Нэвтрэлт: fixed@example.invalid.</p><nav><a href="#view-ai-inbox">Чат шүүх</a><a href="#view-ai-assistant">AI туслах</a></nav></header><main class="fixture-main"><section id="view-ai-inbox"></section><section id="view-ai-assistant"></section><p id="fixture-message" role="status"></p></main></body></html>`;
const BOOTSTRAP=`(() => {
  if(location.hostname!=='127.0.0.1'||new URLSearchParams(location.search).get('socialMock')!=='1')throw new Error('Loopback synthetic fixture only.');
  const permissions=new Set(['social_inbox.read','social_inbox.reply_draft','social_inbox.assign','social_inbox.resolve','ai_assistant.use','ai_suggestions.create']);
  window.__NEXERP_CONFIG__=Object.freeze({uiMode:'ai-social',phase9Messaging:true});
  window.nexerpAuth=Object.freeze({profile:Object.freeze({id:'u1',organizationId:'synthetic-fixture-org',email:'fixed@example.invalid'}),can:permission=>permissions.has(permission)});
  window.showToast=message=>{document.querySelector('#fixture-message').textContent=String(message);};
})();`;
const STYLE=`body{display:block!important;margin:0!important;background:#f4f7f6}.fixture-banner{position:relative;padding:20px;background:#fff1c7;border-bottom:3px solid #9a6712;color:#3f2a00}.fixture-banner strong{font-size:20px}.fixture-banner p{margin:8px 0;font-size:14px}.fixture-banner nav{display:flex;gap:24px}.fixture-main{max-width:1440px;margin:0 auto;padding:24px}.fixture-main>section{display:block!important;position:static!important;margin-bottom:40px;scroll-margin-top:20px}.fixture-main .social-grid{min-height:500px}.order-intent-panel{margin-top:20px;padding:14px;border:1px solid #d6dfda;border-radius:10px;background:#fff}.order-intent-panel h4{margin:0 0 10px}.order-intent-panel small{display:block;color:#9a6712}.order-intent-panel p{margin:7px 0}#fixture-message{color:#a33;font-size:14px}`;

export async function startSocialMockServer(){
  // Exact inventory, never a generic static server: no .env, config, catalog or source browsing.
  const assets=new Map([
    ['/fixture-bootstrap.js',{type:'application/javascript',body:BOOTSTRAP}],
    ['/fixture.css',{type:'text/css',body:STYLE}],
    ...await Promise.all(['styles.css','social-service.js','social.js'].map(async file=>['/'+file,{type:file.endsWith('.css')?'text/css':'application/javascript',body:await readFile(resolve(ROOT,'dist',file))}]))
  ]);
  let origin;
  const server=http.createServer((request,response)=>{
    const headers={'Content-Security-Policy':CSP,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Cross-Origin-Resource-Policy':'same-origin'};
    const send=(status,body,type='text/plain')=>{response.writeHead(status,{...headers,'Content-Type':type+'; charset=utf-8'});response.end(request.method==='HEAD'?undefined:body);};
    if(request.socket.remoteAddress!=='127.0.0.1'||request.headers.host!==new URL(origin).host)return send(403,'Loopback fixture host only.');
    if(!['GET','HEAD'].includes(request.method))return send(405,'Read-only synthetic fixture.');
    let target;try{target=new URL(request.url,origin);}catch{return send(400,'Invalid URL.');}
    if(target.origin!==origin)return send(403,'Loopback fixture origin only.');
    if(target.pathname==='/')return target.search==='?socialMock=1'?send(200,HTML,'text/html'):send(400,'Open /?socialMock=1. Synthetic mock is mandatory.');
    if(target.search||request.url!==target.pathname)return send(404,'Not found.');
    const asset=assets.get(target.pathname);return asset?send(200,asset.body,asset.type):send(404,'Not found.');
  });
  await new Promise((accept,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',accept);});
  origin='http://127.0.0.1:'+server.address().port;
  return {server,url:origin+'/?socialMock=1',origin,close:()=>new Promise((accept,reject)=>{server.close(error=>error?reject(error):accept());server.closeIdleConnections();})};
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  if(process.argv.length!==2){console.error('Usage: node scripts/serve-social-mock.mjs (ephemeral 127.0.0.1 port only; Ctrl+C to stop)');process.exitCode=1;}
  else{
    const fixture=await startSocialMockServer();
    console.log(JSON.stringify({url:fixture.url,pid:process.pid,mode:'SYNTHETIC_MOCK',externalConnections:false,realOrders:false,sends:false}));
    let stopping=false;const stop=async()=>{if(stopping)return;stopping=true;await fixture.close();};
    process.once('SIGINT',stop);process.once('SIGTERM',stop);
  }
}
