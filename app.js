/*
  =====================================================================
  AŞAMA 10 - MOBİL UYGULAMA (PWA) - Uygulama mantığı
  Proje : Bulut Tabanlı Akıllı Gaz Kaçağı Algılama ve Erken Uyarı Sistemi
  =====================================================================
  Ne yapar:
    - 15 sn'de bir ThingSpeak REST API'den okur:
        * Gaz Analiz (3614181): son karar (durum, ortalama, hız, tahmin, eğilim, referans)
        * Gaz Ham Veri (3614179): son 60 dk ham değer (grafik + bağlantı kontrolü)
    - Uygulama KARAR VERMEZ; buluttaki kararı gösterir.
      Tek istisna: son ham veri 90 sn'den eskiyse "BAĞLANTI YOK" gösterilir,
      çünkü o durumda buluttaki karar güncel değildir.
    - Okuma anahtarları yalnızca bu cihazın localStorage'ında saklanır.
    - Bildirimler OneSignal ile (Aşama 10c'de ONESIGNAL_APP_ID doldurulacak).
  =====================================================================
*/
'use strict';

// ---------------- Ayarlar ----------------
const HAM_KANAL      = 3614179;   // Gaz Ham Veri
const ANALIZ_KANAL   = 3614181;   // Gaz Analiz
const YENILEME_MS    = 15000;     // 15 sn'de bir yenile
const CEVRIMDISI_SN  = 90;        // Cihaz 20 sn'de bir gönderir; 90 sn veri yoksa bağlantı yok sayılır
const UYARI_FARK     = 300;       // Bulut eşikleri (yalnızca grafikte çizgi olarak gösterilir)
const TEHLIKE_FARK   = 1000;
const ONESIGNAL_APP_ID = '63ee4c32-bf9a-4d79-b97a-a2e73558af9c';  // OneSignal App ID (gizli değildir; REST API Key ASLA buraya yazılmaz)

const DURUMLAR = {
  0: { ad: 'ISINMA',  sinif: 'isinma',  aciklama: 'Cihaz yeni açıldı, sensör ısınıyor (ilk 3 dk karar verilmez).' },
  1: { ad: 'NORMAL',  sinif: 'normal',  aciklama: 'Gaz seviyesi temiz hava seviyesinde.' },
  2: { ad: 'UYARI',   sinif: 'uyari',   aciklama: 'Gaz seviyesi yükseliyor. Ortamı kontrol edin ve havalandırın.' },
  3: { ad: 'TEHLİKE', sinif: 'tehlike', aciklama: 'Yüksek gaz seviyesi! Ateş/elektrik düğmesi kullanmayın, havalandırın, ortamı terk edin.' },
};
const EGILIMLER = { '-1': '↓ Azalıyor', '0': '→ Sabit', '1': '↑ Artıyor' };

const $ = (id) => document.getElementById(id);

// ---------------- Anahtarlar (yalnızca bu cihazda) ----------------
function anahtarlar() {
  return { ham: localStorage.getItem('hamAnahtar') || '', analiz: localStorage.getItem('analizAnahtar') || '' };
}
function ayarlariGoster(goster) {
  // Ayarlar zaten açıksa kutulara dokunma: kullanıcı o sırada yazıyor olabilir
  // (15 sn'lik yenileme, yazılanı siliyordu - düzeltildi).
  const zatenAcik = !$('ayarlar').hidden;
  $('ayarlar').hidden = !goster;
  if (goster && !zatenAcik) {
    const a = anahtarlar();
    $('hamAnahtar').value = a.ham;
    $('analizAnahtar').value = a.analiz;
    $('ayarlar').scrollIntoView({ behavior: 'smooth' });
  }
}
$('ayarDugme').addEventListener('click', () => ayarlariGoster($('ayarlar').hidden));
$('kaydetDugme').addEventListener('click', () => {
  localStorage.setItem('hamAnahtar', $('hamAnahtar').value.trim());
  localStorage.setItem('analizAnahtar', $('analizAnahtar').value.trim());
  $('ayarMesaj').textContent = 'Kaydedildi.';
  // İki anahtar da girildiyse ayarları kapat (⚙ ile yeniden açılabilir)
  if (anahtarlar().ham && anahtarlar().analiz) {
    setTimeout(() => { ayarlariGoster(false); $('ayarMesaj').textContent = ''; window.scrollTo(0, 0); }, 800);
  }
  guncelle();
});
$('silDugme').addEventListener('click', () => {
  localStorage.removeItem('hamAnahtar');
  localStorage.removeItem('analizAnahtar');
  $('hamAnahtar').value = '';
  $('analizAnahtar').value = '';
  $('ayarMesaj').textContent = 'Anahtarlar bu cihazdan silindi.';
  guncelle();
});

// ---------------- ThingSpeak okuma ----------------
// Aşama 8'de ThingSpeak'in aynı isteğe ESKİ (önbellekteki) yanıtı
// döndürebildiğini gördük. Bu yüzden her isteğe değişen bir "t" parametresi
// eklenir ve tarayıcı önbelleği de kapatılır.
async function oku(kanal, anahtar, ek) {
  const url = `https://api.thingspeak.com/channels/${kanal}/feeds.json` +
              `?api_key=${encodeURIComponent(anahtar)}&${ek}&t=${Date.now()}`;
  const yanit = await fetch(url, { cache: 'no-store' });
  // Yanlış/eksik anahtarda ThingSpeak 400 ve gövde olarak "-1" döndürür
  if (yanit.status === 400) throw new Error(`Kanal ${kanal} okunamadı, Read API Key hatalı olabilir.`);
  if (!yanit.ok) throw new Error(`ThingSpeak yanıtı: ${yanit.status}`);
  const veri = await yanit.json();
  if (veri === -1 || !veri.feeds) throw new Error('Anahtar hatalı olabilir (kanal okunamadı).');
  return veri.feeds;
}

const sayi = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));
const saat = (d) => d.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
function yas(d) {
  const sn = Math.round((Date.now() - d.getTime()) / 1000);
  if (sn < 60) return `${sn} sn önce`;
  if (sn < 3600) return `${Math.floor(sn / 60)} dk önce`;
  return `${Math.floor(sn / 3600)} sa önce`;
}

// ---------------- Ana güncelleme ----------------
async function guncelle() {
  const a = anahtarlar();
  if (!a.ham || !a.analiz) {
    durumYaz('yok', 'ANAHTAR GEREKLİ', 'Sağ üstteki ⚙ ile okuma anahtarlarını girin.');
    ayarlariGoster(true);
    return;
  }
  try {
    const [analizler, hamlar] = await Promise.all([
      oku(ANALIZ_KANAL, a.analiz, 'results=1'),
      oku(HAM_KANAL, a.ham, 'minutes=60'),
    ]);
    $('hata').hidden = true;
    goster(analizler[analizler.length - 1], hamlar);
  } catch (e) {
    $('hata').textContent = `Veri okunamadı: ${e.message} (İnternet bağlantısını ve anahtarları kontrol edin.)`;
    $('hata').hidden = false;
    durumYaz('yok', 'VERİ YOK', 'Bulut verisi okunamadı.');
  }
}

function durumYaz(sinif, ad, aciklama) {
  $('durumKart').className = `kart durum ${sinif}`;
  $('durumAd').textContent = ad;
  $('durumAciklama').textContent = aciklama;
}

function goster(analiz, hamlar) {
  const sonHam = hamlar.length ? hamlar[hamlar.length - 1] : null;
  const hamZaman = sonHam ? new Date(sonHam.created_at) : null;
  const cevrimici = hamZaman && (Date.now() - hamZaman.getTime()) / 1000 <= CEVRIMDISI_SN;

  // Bağlantı kartı
  $('cihazDurum').textContent = cevrimici ? 'Bağlı ✓' : 'ÇEVRİMDIŞI ✗';
  $('cihazDurum').style.color = cevrimici ? 'var(--normal)' : 'var(--tehlike)';
  $('sonOlcum').textContent = hamZaman ? `${saat(hamZaman)} (${yas(hamZaman)})` : 'son 60 dk içinde yok';
  const analizZaman = analiz ? new Date(analiz.created_at) : null;
  $('sonAnaliz').textContent = analizZaman ? `${saat(analizZaman)} (${yas(analizZaman)})` : '-';

  // Değerler
  const ref = analiz ? sayi(analiz.field6) : NaN;
  const hamDeger = sonHam ? sayi(sonHam.field1) : NaN;
  const tahmin = analiz ? sayi(analiz.field4) : NaN;
  $('hamDeger').textContent = isNaN(hamDeger) ? '-' : hamDeger;
  $('referans').textContent = isNaN(ref) ? '-' : ref;
  $('fark').textContent = isNaN(hamDeger) || isNaN(ref) ? '-' : `${hamDeger - ref >= 0 ? '+' : ''}${hamDeger - ref}`;
  $('hiz').textContent = analiz && !isNaN(sayi(analiz.field3)) ? `${sayi(analiz.field3).toFixed(0)} /dk` : '-';
  $('tahmin').textContent = isNaN(tahmin) ? '-' : tahmin.toFixed(0);
  $('egilim').textContent = analiz && analiz.field5 !== null && analiz.field5 !== '' ? (EGILIMLER[String(sayi(analiz.field5))] || '-') : '-';

  // Durum kartı: cihaz çevrimdışıysa buluttaki karar eskidir
  if (!cevrimici) {
    durumYaz('yok', 'BAĞLANTI YOK', 'Cihazdan veri gelmiyor. Bu sürede bulut alarmı ÇALIŞMAZ. Cihazın gücünü ve Wi-Fi bağlantısını kontrol edin.');
  } else {
    const d = DURUMLAR[sayi(analiz && analiz.field1)];
    if (d) durumYaz(d.sinif, d.ad, d.aciklama);
    else durumYaz('yok', 'ANALİZ YOK', 'Bulut analizi henüz sonuç üretmedi.');
  }

  grafikCiz(hamlar, ref, tahmin);
}

// ---------------- Grafik (harici kütüphane kullanmadan canvas ile) ----------------
function grafikCiz(hamlar, ref, tahmin) {
  const c = $('grafik');
  const g = c.getContext('2d');
  const W = c.width, H = c.height, sol = 62, sag = 10, ust = 12, alt = 30;
  g.clearRect(0, 0, W, H);

  const simdi = Date.now();
  const bas = simdi - 60 * 60000, son = simdi + 5 * 60000;   // 60 dk geçmiş + 5 dk tahmin
  const noktalar = hamlar.map((f) => [new Date(f.created_at).getTime(), sayi(f.field1)]).filter((p) => !isNaN(p[1]));

  const degerler = noktalar.map((p) => p[1]);
  if (!isNaN(ref)) degerler.push(ref, ref + UYARI_FARK);
  if (!isNaN(tahmin)) degerler.push(tahmin);
  if (!degerler.length) return;
  let yMin = Math.min(...degerler) - 50, yMax = Math.max(...degerler) + 50;
  if (!isNaN(ref) && Math.max(...degerler) > ref + UYARI_FARK) yMax = Math.max(yMax, ref + TEHLIKE_FARK + 50);

  const x = (t) => sol + ((t - bas) / (son - bas)) * (W - sol - sag);
  const y = (v) => ust + (1 - (v - yMin) / (yMax - yMin)) * (H - ust - alt);

  // Eksen yazıları
  g.fillStyle = '#94a3b8'; g.font = '18px system-ui';
  for (let i = 0; i <= 4; i++) {
    const v = yMin + (i / 4) * (yMax - yMin);
    g.fillText(Math.round(v), 2, y(v) + 6);
    g.strokeStyle = '#1e293b'; g.beginPath(); g.moveTo(sol, y(v)); g.lineTo(W - sag, y(v)); g.stroke();
  }
  ['-60 dk', '-30 dk', 'şimdi'].forEach((yazi, i) => {
    const t = bas + i * 30 * 60000;
    g.fillText(yazi, Math.max(sol, Math.min(x(t) - 20, W - 60)), H - 6);
  });

  // Referans ve eşik çizgileri
  const yatay = (v, renk) => {
    if (isNaN(v) || v < yMin || v > yMax) return;
    g.strokeStyle = renk; g.setLineDash([5, 4]); g.beginPath();
    g.moveTo(sol, y(v)); g.lineTo(W - sag, y(v)); g.stroke(); g.setLineDash([]);
  };
  yatay(ref, '#94a3b8');
  yatay(ref + UYARI_FARK, '#f59e0b');
  yatay(ref + TEHLIKE_FARK, '#dc2626');

  // Ham değer çizgisi (90 sn'den uzun boşluklarda çizgi kesilir)
  g.strokeStyle = '#38bdf8'; g.lineWidth = 2; g.beginPath();
  noktalar.forEach(([t, v], i) => {
    const kopuk = i > 0 && t - noktalar[i - 1][0] > CEVRIMDISI_SN * 1000;
    if (i === 0 || kopuk) g.moveTo(x(t), y(v)); else g.lineTo(x(t), y(v));
  });
  g.stroke(); g.lineWidth = 1;

  // 5 dk tahmin noktası
  if (!isNaN(tahmin) && noktalar.length) {
    const [tSon, vSon] = noktalar[noktalar.length - 1];
    g.strokeStyle = '#e879f9'; g.setLineDash([3, 3]); g.beginPath();
    g.moveTo(x(tSon), y(vSon)); g.lineTo(x(tSon + 5 * 60000), y(tahmin)); g.stroke(); g.setLineDash([]);
    g.fillStyle = '#e879f9'; g.beginPath(); g.arc(x(tSon + 5 * 60000), y(tahmin), 4, 0, 2 * Math.PI); g.fill();
  }
}

// ---------------- Bildirimler (OneSignal) ----------------
function bildirimKur() {
  if (!ONESIGNAL_APP_ID) {
    $('bildirimDurum').textContent = 'Bildirimler henüz ayarlanmadı (Aşama 10c).';
    return;
  }
  window.OneSignalDeferred = window.OneSignalDeferred || [];
  const s = document.createElement('script');
  s.src = 'https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.page.js';
  s.defer = true;
  document.head.appendChild(s);
  window.OneSignalDeferred.push(async (OneSignal) => {
    await OneSignal.init({ appId: ONESIGNAL_APP_ID });
    const yaz = () => {
      const acik = OneSignal.Notifications.permission && OneSignal.User.PushSubscription.optedIn;
      $('bildirimDurum').textContent = acik
        ? 'Bildirimler açık ✓ UYARI/TEHLİKE durumunda telefona bildirim gelir.'
        : 'Bildirimler kapalı. Açmak için düğmeye basın.';
      $('bildirimDugme').hidden = !!acik;
    };
    $('bildirimDugme').addEventListener('click', async () => {
      await OneSignal.Notifications.requestPermission();
      await OneSignal.User.PushSubscription.optIn();
      yaz();
    });
    OneSignal.Notifications.addEventListener('permissionChange', yaz);
    yaz();
  });
}

// ---------------- Başlat ----------------
if ('serviceWorker' in navigator) {
  // Tek service worker: hem uygulama dosyalarını önbelleğe alır hem de
  // OneSignal bildirimlerini alır (OneSignalSDKWorker.js).
  navigator.serviceWorker.register('OneSignalSDKWorker.js').catch((e) => console.warn('SW kaydı başarısız:', e));
}
bildirimKur();
guncelle();
setInterval(guncelle, YENILEME_MS);
document.addEventListener('visibilitychange', () => { if (!document.hidden) guncelle(); });
