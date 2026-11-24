# سیمرغ (Simorgh)

کلاینت ویندوزی چندپروتکلی با رابط فارسی/انگلیسی. هسته: **sing-box** + **OpenVPN** + کلاینت VPN داخلی ویندوز.

| پروتکل | موتور |
|---|---|
| VLESS (Reality هم)، VMess، Trojan، Shadowsocks، SOCKS5، HTTP/HTTPS، Hysteria، Hysteria2، TUIC، AnyTLS، SSH، WireGuard، Relay (زنجیره) | sing-box |
| OpenVPN | OpenVPN (نصب‌کننده داخل برنامه، بی‌صدا نصب می‌شود) |
| IKEv2، L2TP/IPsec، SSTP، PPTP | کلاینت VPN ویندوز |

## دو حالت
- **پروکسی:** بدون دکمه اتصال. برنامه همیشه روی `127.0.0.1:2080` (HTTP و SOCKS5) گوش می‌دهد. وقتی مرورگر یا برنامه‌ای از آن استفاده کند، هسته خودکار روشن می‌شود و بعد از چند دقیقه بی‌استفاده بودن دوباره خاموش می‌شود. اگر کسی صدایش نکند هیچ کاری نمی‌کند. کلیدها: «پروکسی فعال» و «پروکسی سیستم ویندوز».
- **تونل کامل:** کل ترافیک سیستم با دکمه اتصال، ضدنشت DNS/IPv6 و کیل‌سوئیچ.
- پروتکل‌هایی که پروکسی ندارند (OpenVPN، IKEv2، L2TP، SSTP، PPTP) خودکار فقط تونل کامل می‌شوند.

## ساخت exe (GitHub Actions)
۱) پوشه را در یک ریپو بگذارید. ۲) Actions ← `build-windows` ← Run workflow. ۳) فایل نصب را از **Releases** بگیرید.
در لاگ مرحله Fetch cores باید خط `Bundled OpenVPN installer: ...` دیده شود.

## تست‌ها
- `npm test` یا `node tests/sim.js`: شبیه‌سازی کامل منطق اتصال روی لینوکس با هسته و OpenVPN جعلی (پروکسی همیشه‌آماده، توقف بی‌استفاده، کیل‌سوئیچ، سناریوهای OpenVPN، خطاها).
- `python3 tests/ui_test.py`: رندر رابط در Chromium بدون سر، با اسکرین‌شات در اندازه‌های مختلف.
این تست‌ها **باینری‌های واقعی** sing-box/OpenVPN و ویندوز را نمی‌آزمایند.

## تغییر نام
`node scripts/rename.js "NewName" "نام فارسی"` سپس Commit و build دوباره.

## SmartScreen
فایل بدون امضا هشدار «Windows protected your PC» می‌دهد (More info ← Run anyway). راه قانونی حذفش گواهی Code Signing است: دو secret به نام `CSC_LINK` و `CSC_KEY_PASSWORD` در GitHub بگذارید و این دو خط را به مرحله Build در workflow اضافه کنید: `env: { CSC_LINK: ${{ secrets.CSC_LINK }}, CSC_KEY_PASSWORD: ${{ secrets.CSC_KEY_PASSWORD }} }`.

## محدودیت‌ها
- شامل نیست: ShadowsocksR، snell، mieru، brook، juicity، TrustTunnel، MASQUE، OpenConnect، L2TPv3.
- Shadowsocks با پلاگین obfs-local نیاز به فایل آن کنار sing-box دارد (v2ray-plugin همراه است).
- اگر OpenVPN توسط ISP مسدود باشد (connection-reset)، برنامه علت را نشان می‌دهد ولی نمی‌تواند آن را دور بزند.
