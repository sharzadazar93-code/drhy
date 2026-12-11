// Run:  node test-duplex.mjs https://YOUR.vercel.app /secret-path
// Checks that Vercel streams the request body AND the response at the same time (required for the tunnel).
const [base, path] = process.argv.slice(2);
if (!base || !path) { console.log('usage: node test-duplex.mjs https://x.vercel.app /secret-path'); process.exit(1); }
const enc = new TextEncoder();
let push, end;
const body = new ReadableStream({ start(c) { push = s => c.enqueue(enc.encode(s)); end = () => c.close(); } });
const t0 = Date.now();
const r = await fetch(base.replace(/\/+$/, '') + path.replace(/\/+$/, '') + '/_echo', { method: 'POST', body, duplex: 'half' });
console.log('status', r.status);
const rd = r.body.getReader();
push('ping1');
const a = await Promise.race([rd.read(), new Promise(r => setTimeout(() => r('timeout'), 8000))]);
if (a === 'timeout') { console.log('FAIL: no echo while request is still open -> Vercel buffers the request body; it cannot be used as an exit'); process.exit(2); }
console.log('got echo after', Date.now() - t0, 'ms:', new TextDecoder().decode(a.value));
push('ping2');
const b = await rd.read();
console.log('OK: full-duplex works. second echo:', new TextDecoder().decode(b.value));
end(); process.exit(0);
