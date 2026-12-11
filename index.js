// Vercel exit node: VLESS over xhttp "stream-one" (one POST = one TCP/UDP stream, no shared state between invocations).
// Flow:  client --> VPS:port ==raw TCP (dokodemo)==> Vercel:443 (TLS+h2) --> this function --> internet
// ENV:  TUNNEL_PATH = /secret-path        (required; any other path returns 404)
//       UUIDS       = uuid1,uuid2 | *     (default *: any UUID is accepted, the secret path is the key)
const net = require('net'), dgram = require('dgram'), dns = require('dns');

const PATH = (process.env.TUNNEL_PATH || '').replace(/\/+$/, '');
const IDS = (process.env.UUIDS || '*').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
const okId = id => IDS.includes('*') || IDS.includes(id);
const priv = a => process.env.ALLOW_PRIVATE !== '1' && /^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|::ffff:(127|10|0|169\.254|192\.168)\.|fe[89ab]|f[cd])/i.test(a);
const lookup = (h, o, cb) => dns.lookup(h, o, (e, a, f) => {
  if (e) return cb(e, a, f);
  const l = Array.isArray(a) ? a : [{ address: a }];
  if (l.some(x => priv(x.address))) return cb(new Error('blocked'));
  cb(null, a, f);
});
const hex = b => { const h = b.toString('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`; };

function parse(buf) { // VLESS request header; null = need more bytes
  if (buf.length < 24) return null;
  if (buf[0] !== 0) throw new Error('version');
  const id = hex(buf.subarray(1, 17));
  let o = 18 + buf[17];
  if (buf.length < o + 4) return null;
  const cmd = buf[o++], port = buf.readUInt16BE(o); o += 2;
  const t = buf[o++]; let addr;
  if (t === 1) { if (buf.length < o + 4) return null; addr = [...buf.subarray(o, o + 4)].join('.'); o += 4; }
  else if (t === 2) { if (buf.length < o + 1) return null; const l = buf[o]; if (buf.length < o + 1 + l) return null; addr = buf.toString('utf8', o + 1, o + 1 + l); o += 1 + l; }
  else if (t === 3) { if (buf.length < o + 16) return null; const p = []; for (let i = 0; i < 8; i++) p.push(buf.readUInt16BE(o + i * 2).toString(16)); addr = p.join(':'); o += 16; }
  else throw new Error('atype');
  return { id, cmd, port, addr, rest: buf.subarray(o) };
}


const TEST = `<!doctype html><html dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>test</title>
<body style="font:16px system-ui;padding:14px;background:#111;color:#eee"><h3>تست تانل ورسل</h3><pre id="o" style="white-space:pre-wrap;direction:ltr;text-align:left"></pre>
<script>
const o=document.getElementById('o'),L=s=>{o.textContent+=s+'\\n'};
const base=location.pathname.replace(/\\/_test\\/?$/,''),uid=new URLSearchParams(location.search).get('u')||'00000000-0000-4000-8000-000000000000';
const enc=new TextEncoder(),sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function t1(){
 L('1) duplex test ...');
 let push,end;const body=new ReadableStream({start(c){push=s=>c.enqueue(enc.encode(s));end=()=>c.close()}});
 try{
  const r=await fetch(base+'/_echo',{method:'POST',body,duplex:'half'});
  const rd=r.body.getReader();push('a');
  const a=await Promise.race([rd.read(),sleep(8000).then(()=>'t')]);
  if(a==='t'){L('FAIL: no echo while request open (Vercel buffers the body, or browser lacks streaming upload)');return}
  push('b');await rd.read();end();L('OK: full duplex works')
 }catch(e){L('ERR '+e)}
}
function vless(host,port){
 const u=uid.replace(/-/g,'').match(/../g).map(x=>parseInt(x,16)),h=enc.encode(host);
 return new Uint8Array([0,...u,0,1,port>>8,port&255,2,h.length,...h])
}
async function t2(){
 L('2) exit test (real VLESS stream to ip-api.com) ...');
 const req=enc.encode('GET /json?fields=query,country,regionName,city,isp HTTP/1.1\\r\\nHost: ip-api.com\\r\\nConnection: close\\r\\n\\r\\n');
 const h=vless('ip-api.com',80),b=new Uint8Array(h.length+req.length);b.set(h);b.set(req,h.length);
 try{
  const r=await fetch(base,{method:'POST',body:b});
  const buf=new Uint8Array(await r.arrayBuffer());
  if(buf.length<3){L('FAIL: empty reply (wrong path/UUID or function error). HTTP '+r.status);return}
  const m=/\\{[\\s\\S]*\\}/.exec(new TextDecoder().decode(buf.slice(2)));
  L(m?'OK: exit works -> '+m[0]:'FAIL: unexpected reply')
 }catch(e){L('ERR '+e)}
}
(async()=>{await t1();await t2();L('done')})();
</script></html>`;

module.exports = (req, res) => {
  const u = new URL(req.url, 'http://x'), orig = u.searchParams.get('__p');
  const p = orig ? '/' + orig.replace(/^\/+/, '') : u.pathname;
  if (!PATH || !(p === PATH || p.startsWith(PATH + '/'))) { res.statusCode = 404; return res.end('Not found'); }
  if (req.method === 'GET' && p === PATH + '/_test') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(TEST); }
  res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
  res.flushHeaders();
  if (p === PATH + '/_echo') return req.pipe(res); // duplex self-test (see test-duplex.mjs)
  if (req.method !== 'POST') return res.end();

  let buf = Buffer.alloc(0), ready = false, sock = null, udp = null, acc = Buffer.alloc(0), closed = false;
  const close = () => {
    if (closed) return; closed = true;
    try { sock && sock.destroy(); } catch {}
    try { udp && udp.close(); } catch {}
    try { res.end(); } catch {}
  };
  const out = b => { if (!res.write(b) && sock) { sock.pause(); res.once('drain', () => sock && sock.resume()); } };
  const pump = () => {
    while (acc.length >= 2) {
      const l = acc.readUInt16BE(0); if (acc.length < 2 + l) break;
      udp.send(acc.subarray(2, 2 + l), udp.__port, udp.__addr); acc = acc.subarray(2 + l);
    }
  };
  res.on('close', close);

  req.on('data', d => {
    if (ready) {
      if (sock) { if (!sock.write(d)) { req.pause(); sock.once('drain', () => req.resume()); } }
      else if (udp) { acc = Buffer.concat([acc, d]); pump(); }
      return;
    }
    buf = Buffer.concat([buf, d]);
    let h; try { h = parse(buf); } catch { return close(); }
    if (!h) return;
    if (!okId(h.id) || (net.isIP(h.addr) && priv(h.addr))) return close();
    ready = true;
    if (h.cmd === 1) {
      sock = net.connect({ host: h.addr, port: h.port, lookup });
      sock.setNoDelay(true);
      sock.on('connect', () => res.write(Buffer.from([0, 0])));
      sock.on('data', out); sock.on('error', close); sock.on('close', close);
      if (h.rest.length) sock.write(h.rest);
    } else if (h.cmd === 2) {
      udp = dgram.createSocket({ type: net.isIPv6(h.addr) ? 'udp6' : 'udp4', lookup });
      udp.__addr = h.addr; udp.__port = h.port;
      udp.on('message', m => { const f = Buffer.alloc(2); f.writeUInt16BE(m.length); res.write(Buffer.concat([f, m])); });
      udp.on('error', close);
      res.write(Buffer.from([0, 0]));
      acc = h.rest; pump();
      setTimeout(close, 60000).unref();
    } else close();
  });
  req.on('end', () => { if (sock) sock.end(); });
  req.on('error', close);
};
