# Parvaz (پرواز)

کلاینت ویندوزی چندپروتکلی با رابط فارسی/انگلیسی. هسته: **sing-box** (همان چیزی که nekoray استفاده می‌کند) + **OpenVPN**.

| پروتکل | هسته |
|---|---|
| VLESS (از جمله Reality)، VMess، Trojan، SSH، WireGuard | sing-box |
| Shadowsocks، SOCKS5، HTTP/HTTPS، Hysteria، Hysteria2، TUIC، AnyTLS، Relay (زنجیره سرورها) | sing-box |
| OpenVPN | `openvpn.exe` رسمی (باید نصب باشد) |
| IKEv2، L2TP/IPsec، SSTP، PPTP | کلاینت VPN داخلی ویندوز |

دو حالت: **پروکسی** (پروکسی سیستم روی `127.0.0.1:2080`) و **تونل کامل** (TUN؛ کل ترافیک سیستم).

## ساخت فایل exe

### راه ۱: GitHub Actions (بدون نصب چیزی روی سیستم)
۱. پوشه را در یک ریپو GitHub آپلود کنید.
۲. تب Actions ← `build-windows` ← Run workflow.
۳. بعد از چند دقیقه، از Artifacts فایل `ShieldVPN` (نصاب + نسخه Portable) را بگیرید.

### راه ۲: روی ویندوز
پیش‌نیاز: Node.js 20 و GitHub CLI (`gh auth login`).
```
npm install
npm run cores     # دانلود sing-box و wintun داخل ./cores
npm run dist      # خروجی در ./dist
```
برای اجرای تستی: `npm start` (ترمینال باید Run as administrator باشد).

## OpenVPN
نسخه رسمی OpenVPN را نصب کنید (درایورهای wintun/DCO همراهش نصب می‌شوند). برنامه خودش `openvpn.exe` را پیدا می‌کند.
فایل `.ovpn` باید خودکفا باشد (ca/cert/key به‌صورت inline). گزینه‌های `--block-outside-dns` و `redirect-gateway def1` خودکار اضافه می‌شوند.

## امنیت و ضدنشت
- `strict_route` + `hijack-dns`: همه DNSها به تونل هدایت می‌شوند.
- DNS از نوع DoH و از داخل تونل. فقط نام سرور VPN با DoH مستقیم resolve می‌شود (چون قبل از اتصال لازم است).
- IPv4 و IPv6 هر دو وارد تونل می‌شوند؛ اگر سرور IPv6 نداشته باشد، ترافیک v6 قطع می‌شود، نه نشت.
- کیل‌سوئیچ: فایروال ویندوز روی «مسدود کردن خروجی» می‌رود و فقط هسته و ترافیک تونل مجاز است. فقط برای تونل کامل با پروتکل‌های sing-box. برای OpenVPN از `--block-outside-dns` استفاده می‌شود.
- اگر برنامه کرش کرد و اینترنت قطع ماند: برنامه را دوباره باز کنید (خودکار بازگردانی می‌شود) یا در تنظیمات «بازگرداندن شبکه» را بزنید.
- اطلاعات سرورها با DPAPI ویندوز رمزنگاری و ذخیره می‌شوند.

حتماً بعد از اتصال روی ipleak.net، dnsleaktest.com و browserleaks.com/webrtc تست کنید.

## هشدار SmartScreen
فایل بدون امضا هشدار «Windows protected your PC» می‌دهد (More info ← Run anyway). حذف قانونی‌اش فقط با امضای دیجیتال است:
- گواهی Code Signing (OV/EV) یا Azure Trusted Signing
- در GitHub Actions دو secret به نام `CSC_LINK` (فایل pfx به‌صورت base64) و `CSC_KEY_PASSWORD` بگذارید؛ electron-builder خودکار امضا می‌کند.
- با امضای OV اعتبار SmartScreen بعد از مدتی ساخته می‌شود؛ EV فوری است.

## محدودیت‌ها
- این کد روی ویندوز اجرا و تست نشده است (محیط ساخت من ویندوز نداشت). ممکن است در اولین build نیاز به رفع اشکال کوچک باشد؛ لاگ داخل تنظیمات کمک می‌کند.
- sing-box روی نسخه 1.12.x قفل شده؛ فرمت کانفیگ در نسخه‌های بعدی تغییر می‌کند.
- SSH فقط با لینک `ssh://user:pass@host:port` (رمز عبور). کلید خصوصی هنوز پشتیبانی نمی‌شود.
- فونت وزیرمتن اختیاری است: فایل `Vazirmatn.woff2` را در `assets/` بگذارید.

## نسخه ۲
- داشبورد: سرعت لحظه‌ای، نمودار، مصرف این نشست، امروز و مجموع (فقط پروتکل‌های sing-box).
- اشتراک شبکه محلی: در تنظیمات روشن کنید؛ دستگاه‌های دیگر با `IP:2081` (HTTP/SOCKS5، با رمز اختیاری) وصل می‌شوند. قانون فایروال فقط برای شبکه‌های Private/Domain ساخته می‌شود.
- L2TP/IPsec پشت NAT ممکن است به یک تنظیم رجیستری ویندوز (`AssumeUDPEncapsulationContextOnSendRule=2`) و ری‌استارت نیاز داشته باشد.
- پروتکل‌های ویندوزی (IKEv2/L2TP/SSTP/PPTP) کیل‌سوئیچ و ضدنشت DNS قوی sing-box را ندارند.
- شامل نیست: ShadowsocksR، snell، mieru، brook، juicity، TrustTunnel، MASQUE، OpenConnect، L2TPv3، SOCKS5 over TLS.
