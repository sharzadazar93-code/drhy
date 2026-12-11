# Vercel exit (خروجی = لوکیشن ورسل)

مسیر: کلاینت ← VPS:پورت ⇐(فوروارد TCP خام)⇒ Vercel:443 ← اینترنت

## ۱) دیپلوی
ریپوی GitHub بسازید، این فایل‌ها را بگذارید، در Vercel ایمپورت کنید (Framework: Other).
Environment Variables:
- TUNNEL_PATH = مسیر مخفی دلخواه، مثلا /k9x2m4p7q1
- UUIDS = * (یا لیست UUID جدا شده با کاما)

## ۲) تست ضروری (قبل از هر کاری)
node test-duplex.mjs https://YOUR.vercel.app /k9x2m4p7q1
باید OK ببینید. اگر FAIL بود یعنی ورسل بادی درخواست را بافر می‌کند و خروجی ورسل ممکن نیست.

## ۳) VPS (فوروارد خام، بدون تغییر routing)
Core Config پاسارگاد (یا Xray روی VPS):
{"inbounds":[{"tag":"tunnel-in","listen":"0.0.0.0","port":10443,"protocol":"dokodemo-door",
 "settings":{"address":"YOUR.vercel.app","port":443,"network":"tcp"}}],
 "outbounds":[{"tag":"DIRECT","protocol":"freedom"}],
 "routing":{"rules":[{"type":"field","inboundTag":["tunnel-in"],"outboundTag":"DIRECT"}]}}

## ۴) لینک کلاینت
vless://UUID@IP_VPS:10443?encryption=none&type=xhttp&mode=stream-one&path=/k9x2m4p7q1&host=YOUR.vercel.app&security=tls&sni=YOUR.vercel.app&fp=chrome&alpn=h2#vercel
(در پاسارگاد: inbound با transport xhttp، mode stream-one، path بالا؛ Host: آدرس=IP VPS، پورت=10443، host و sni=دامنه ورسل، tls، alpn h2)
