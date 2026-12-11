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

module.exports = (req, res) => {
  const u = new URL(req.url, 'http://x'), orig = u.searchParams.get('__p');
  const p = orig ? '/' + orig.replace(/^\/+/, '') : u.pathname;
  if (!PATH || !(p === PATH || p.startsWith(PATH + '/'))) { res.statusCode = 404; return res.end('Not found'); }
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
