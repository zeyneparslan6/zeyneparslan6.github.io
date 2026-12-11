/*
  AŞAMA 10 - Service worker (uygulamanın arka plan parçası)
  1) OneSignal push bildirimlerini alır (OneSignal bu dosya adını bekler).
  2) Uygulama dosyalarını önbelleğe alır; internet yokken de arayüz açılır
     (veriler ise internetsiz gelmez, uygulama "VERİ YOK" gösterir).
  ThingSpeak istekleri ASLA önbelleğe alınmaz (her zaman güncel veri).
*/
importScripts('https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.sw.js');

const ONBELLEK = 'gaz-uyari-v2';
const DOSYALAR = ['./', 'index.html', 'style.css', 'app.js', 'manifest.webmanifest', 'ikon-192.png', 'ikon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(ONBELLEK).then((c) => c.addAll(DOSYALAR)));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((adlar) => Promise.all(adlar.filter((a) => a !== ONBELLEK).map((a) => caches.delete(a))))
  );
  self.clients.claim();
});

// Önce ağ, olmazsa önbellek (yalnızca uygulamanın kendi dosyaları için)
// cache: 'no-cache' -> tarayıcının HTTP önbelleğindeki eski kopya yerine her
// seferinde sunucuya "değişti mi?" diye sorulur. (GitHub Pages dosyaları
// 10 dk önbellekte tutturuyordu; güncelleme telefona geç geliyordu.)
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith(
    fetch(e.request.url, { cache: 'no-cache' })
      .then((yanit) => {
        const kopya = yanit.clone();
        caches.open(ONBELLEK).then((c) => c.put(e.request, kopya));
        return yanit;
      })
      .catch(() => caches.match(e.request))
  );
});
