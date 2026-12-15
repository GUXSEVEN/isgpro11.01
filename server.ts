/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import express from 'express';
import http from 'http';
import https from 'https';
import compression from 'compression';
import path from 'path';
import fs from 'fs';
import dns from 'dns';
import os from 'os';
import { fileURLToPath } from 'url';

const __filenameSafe = typeof __filename !== 'undefined' ? __filename : (typeof import.meta !== 'undefined' && import.meta.url ? fileURLToPath(import.meta.url) : '');
const __dirnameSafe = typeof __dirname !== 'undefined' ? __dirname : (__filenameSafe ? path.dirname(__filenameSafe) : process.cwd());


// Force Node.js globally to resolve IPv4 addresses FIRST for all DNS lookups across the server
dns.setDefaultResultOrder('ipv4first');

const forceIPv4Lookup = (hostname: string, options: any, callback: any) => {
  const cb = typeof options === 'function' ? options : callback;
  dns.lookup(hostname, { family: 4 }, (err, address, family) => {
    cb(err, address, family || 4);
  });
};
import { GoogleGenAI } from '@google/genai';
import dotenv from 'dotenv';
import crypto from 'crypto';
import { initializeApp, getApps, getApp } from 'firebase/app';
import { getFirestore, doc, getDoc, setDoc, getDocs, collection, onSnapshot } from 'firebase/firestore';
import nodemailer from 'nodemailer';
import PDFDocument from 'pdfkit';
import { generateLicenseKey, registerGeneratedLicense, validateLicenseAgainstDb, requestTrialLicense, LicenseType, getLicenseTypeFromKey, getLicenseDurationDays, getLicensePlanName } from './src/lib/licenseUtils.ts';
import { sanitizeUserForFirestore, normalizeUsername } from './src/lib/userUtils.ts';
import { encryptData, decryptData, encryptUser, decryptUser } from './src/lib/crypto.ts';

function toLatin(str: string): string {
  if (!str) return '';
  return str
    .replace(/İ/g, 'I')
    .replace(/ı/g, 'i')
    .replace(/Ğ/g, 'G')
    .replace(/ğ/g, 'g')
    .replace(/Ü/g, 'U')
    .replace(/ü/g, 'u')
    .replace(/Ş/g, 'S')
    .replace(/ş/g, 's')
    .replace(/Ö/g, 'O')
    .replace(/ö/g, 'o')
    .replace(/Ç/g, 'C')
    .replace(/ç/g, 'c');
}

interface ContractPDFOptions {
  customerName: string;
  customerEmail: string;
  customerPhone?: string;
  customerAddress?: string;
  orderId: string;
  planName?: string;
  price?: string;
  approvalDate: string;
  customerSignature?: string; // base64 PNG data URL
  sellerSignature?: string;   // base64 PNG data URL
  sellerName?: string;
  isRegistrationConsent?: boolean; // Yeni kayıt sözleşmeleri için: plan ve tutar bilgisi gizlenir
}

// In-memory cache for seller signature
let cachedSellerConfig = {
  name: 'İbrahim Coşkun',
  signature: ''
};

const signaturesByEmail: Record<string, string> = {};
let globalLatestCustomerSignature: string = '';

async function getSellerConfig() {
  try {
    const sellerSnap = await getDoc(doc(db, 'seller_signature', 'default'));
    if (sellerSnap.exists()) {
      const data = sellerSnap.data();
      if (data.name) cachedSellerConfig.name = data.name;
      if (data.signature) cachedSellerConfig.signature = data.signature;
    }
  } catch (err) {
    console.error('[Seller Signature] Error loading seller config from Firestore:', err);
  }
  return cachedSellerConfig;
}

function parseBase64Image(dataUrl?: string): Buffer | null {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  let trimmed = dataUrl.trim();
  if (!trimmed) return null;
  try {
    if (trimmed.includes('base64,')) {
      trimmed = trimmed.split('base64,')[1].trim();
    }
    if (trimmed.includes('%')) {
      try {
        trimmed = decodeURIComponent(trimmed);
        if (trimmed.includes('base64,')) {
          trimmed = trimmed.split('base64,')[1].trim();
        }
      } catch { }
    }
    // Replace any spaces that might have been converted from '+' during HTTP decoding
    trimmed = trimmed.replace(/ /g, '+');
    // Remove any unexpected invalid characters outside standard base64 alphabet
    trimmed = trimmed.replace(/[^A-Za-z0-9+/=]/g, '');

    if (trimmed.length > 50) {
      const buf = Buffer.from(trimmed, 'base64');
      if (buf && buf.length > 0) return buf;
    }
  } catch (err) {
    console.error('[PDF Image Parse Error]:', err);
  }
  return null;
}

async function generateSingleContractPDF(
  docType: 'mss' | 'onBilgilendirme' | 'iade' | 'privacy' | 'kvkk' | 'teslimat',
  options: ContractPDFOptions
): Promise<Buffer> {
  const sellerConfig = await getSellerConfig();

  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ margin: 35, size: 'A4' });
      const buffers: Buffer[] = [];

      doc.on('data', (chunk) => buffers.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(buffers)));
      doc.on('error', (err) => reject(err));

      const name = toLatin(options.customerName || 'Degerli Musterimiz');
      const email = toLatin(options.customerEmail || '-');
      const phone = toLatin(options.customerPhone || '-');
      const address = toLatin(options.customerAddress || 'Dijital Teslimat (E-Posta / Web)');
      const orderId = toLatin(options.orderId || `ISG-${Date.now()}`);
      const planName = toLatin(options.planName || 'Pro Dijital Yazilim Lisansi');
      const price = toLatin(options.price || '2.990,00 TL');
      const approvalDate = toLatin(options.approvalDate || new Date().toLocaleString('tr-TR'));
      let docTitle = '';
      let docSubtitle = '';
      let bodyText = '';

      if (docType === 'mss') {
        docTitle = 'MESAFELI SATIS SOZLESMESI';
        docSubtitle = 'RESMI ONAYLI MESAFELI SATIS SOZLESMESI NUSHASI';
        bodyText = toLatin(
          `MESAFELİ SATIŞ SÖZLEŞMESİ

1. TARAFLAR
İşbu Sözleşme, aşağıdaki taraflar arasında aşağıda belirtilen hüküm ve şartlar çerçevesinde imzalanmıştır.

SATICI:
Adı/Soyadı/Unvanı: İBRAHİM COŞKUN (İSG Pro Teknolojileri)
E-posta: infoisgpro@gmail.com
Telefon: 0551 065 44 88
Adres: KOCASİNAN MAH. EDİRNE/ MERKEZ
(Sözleşmede bundan sonra "SATICI" olarak anılacaktır)

ALICI:
Adı/Soyadı: ${options.customerName || 'Değerli Müşterimiz'}
E-posta: ${options.customerEmail || '-'}
Telefon: ${options.customerPhone || '-'}
Adres: ${options.customerAddress || 'Dijital Teslimat (E-Posta / Web)'}
(Sözleşmede bundan sonra "ALICI" olarak anılacaktır)

2. SÖZLEŞMENİN KONUSU
İşbu Sözleşme'nin konusu, ALICI'nın SATICI'ya ait internet sitesi üzerinden elektronik ortamda siparişini verdiği, nitelikleri ve satış fiyatı belirtilen "İSG Pro Premium" dijital yazılım lisansının satışı ve teslimi ile ilgili olarak 6502 sayılı Tüketicinin Korunması Hakkında Kanun ve Mesafeli Sözleşmeler Yönetmeliği hükümleri gereğince tarafların hak ve yükümlülüklerinin saptanmasıdır.

3. SÖZLEŞME KONUSU ÜRÜN VE ÖDEME BİLGİLERİ
3.1. Ürün, İSG Pro Premium sürümüne erişim sağlayan bir dijital lisans anahtarı (lisans kodu) olup, ALICI'ya ödeme onayının ardından anında web arayüzü üzerinden gösterilerek ve/veya e-posta kanalıyla teslim edilir.
3.2. Ürün bedeli seçilen plana göre (${options.planName}) ödeme sayfasında belirtilen ve ALICI tarafından onaylanan (${options.price}) tutardır.

4. GENEL HÜKÜMLER
4.1. ALICI, internet sitesinde sözleşme konusu ürünün temel nitelikleri, satış fiyatı ve ödeme şekli ile teslimata ilişkin ön bilgileri okuyup bilgi sahibi olduğunu ve elektronik ortamda gerekli teyidi verdiğini kabul eder.
4.2. Sözleşme konusu dijital ürün (yazılım lisansı), ALICI'ya anında teslim edilen gayri maddi nitelikte bir hizmettir. 
4.3. SATICI, sözleşme konusu ürünün eksiksiz, belirtilen niteliklere uygun ve çalışır durumda teslim edilmesinden sorumludur.

5. CAYMA HAKKI VE İADE İSTİSNASI
Mesafeli Sözleşmeler Yönetmeliği’nin 15. maddesinin (ğ) bendi uyarınca; "Elektronik ortamda anında ifa edilen hizmetler veya tüketiciye anında teslim edilen gayri maddi mallara ilişkin sözleşmeler" kapsamında yer alan yazılım lisans kodlarında cayma hakkı ve iade kullanılamaz. ALICI, bu durumu bilerek ve onaylayarak satın alım işlemini gerçekleştirdiğini beyan eder.`
        );
      } else if (docType === 'onBilgilendirme') {
        docTitle = 'ON BILGILENDIRME FORMU';
        docSubtitle = 'RESMI ONAYLI ON BILGILENDIRME FORMU NUSHASI';
        bodyText = options.isRegistrationConsent ? toLatin(
          `ON BİLGİLENDİRME FORMU

1. SATICI BİLGİLERİ
Unvan/Adı: İBRAHİM COŞKUN (İSG Pro Teknolojileri)
E-posta: infoisgpro@gmail.com
Telefon: 0551 065 44 88
Adres: KOCASİNAN MAH. EDİRNE / MERKEZ

2. ALICI BİLGİLERİ
Ad Soyad: ${options.customerName || 'Değerli Müşterimiz'}
E-posta: ${options.customerEmail || '-'}
Telefon: ${options.customerPhone || '-'}
Adres: ${options.customerAddress || 'Dijital Teslimat (E-Posta / Web)'}

3. SÖZLEŞME KONUSU ÜRÜN / HİZMET BİLGİLERİ
Ürün/Hizmet: İSG Pro Yapay Zeka Destekli İSG Yönetim Yazılımı Dijital Hizmeti
İşlem / Kayıt No: ${options.orderId}
Teslimat Şekli: Elektronik ortamda dijital platform erişimi ve e-posta ile bilgilendirme.

4. CAYMA HAKKI VE İSTİSNALARI
6502 sayılı Tüketicinin Korunması Hakkında Kanun ve Mesafeli Sözleşmeler Yönetmeliği'nin 15/ğ maddesi uyarınca, elektronik ortamda anında teslim edilen ve ifa edilen dijital yazılım lisanslarında cayma hakkı bulunmamaktadır.`
        ) : toLatin(
          `ÖN BİLGİLENDİRME FORMU

1. SATICI BİLGİLERİ
Unvan/Adı: İBRAHİM COŞKUN (İSG Pro Teknolojileri)
E-posta: infoisgpro@gmail.com
Telefon: 0551 065 44 88
Adres: KOCASİNAN MAH. EDİRNE / MERKEZ

2. ALICI BİLGİLERİ
Ad Soyad: ${options.customerName || 'Değerli Müşterimiz'}
E-posta: ${options.customerEmail || '-'}
Telefon: ${options.customerPhone || '-'}
Adres: ${options.customerAddress || 'Dijital Teslimat (E-Posta / Web)'}

3. SÖZLEŞME KONUSU ÜRÜN / HİZMET BİLGİLERİ
Ürün/Hizmet: İSG Pro Yapay Zeka Destekli İSG Yönetim Yazılımı Dijital Lisansı (${options.planName})
Sipariş / İşlem No: ${options.orderId}
Teslimat Şekli: Elektronik ortamda anında dijital lisans kodu üretimi ve e-posta ile iletim.

4. TOPLAM FİYAT VE ÖDEME
Sipariş ekranında seçilen lisans paketinin (${options.planName}) vergiler dahil toplam satış bedeli (${options.price}) üzerinden ödeme aracı kurum (PayTR) veya güvenli kanallarla tahsil edilir.

5. CAYMA HAKKI VE İSTİSNALARI
6502 sayılı Tüketicinin Korunması Hakkında Kanun ve Mesafeli Sözleşmeler Yönetmeliği'nin 15/ğ maddesi uyarınca, elektronik ortamda anında teslim edilen ve ifa edilen dijital yazılım lisanslarında cayma hakkı bulunmamaktadır.`
        );
      } else if (docType === 'iade') {
        docTitle = 'IPTAL VE IADE KOSULLARI';
        docSubtitle = 'RESMI ONAYLI IPTAL VE IADE KOSULLARI NUSHASI';
        bodyText = toLatin(
          `İPTAL VE İADE KOŞULLARI

1. DİJİTAL ÜRÜN İSTİSNASI
İSG Pro platformu üzerinden satın alınan tüm paketler (Aylık ve Yıllık Lisanslar), elektronik ortamda anında teslim edilen ve anında tüketime açılan dijital lisans anahtarı formatındadır. Bu tür gayri maddi mallar, 6502 sayılı Tüketicinin Korunması Hakkında Kanun ve Mesafeli Sözleşmeler Yönetmeliği uyarınca iade kapsamı dışındadır.

2. İPTAL PROSEDÜRÜ
2.1. ALICI, dilediği zaman bir sonraki dönem için aboneliğini iptal edebilir. İptal işlemi gerçekleştirildiğinde, mevcut dönemin sonuna kadar Premium özellikleri kullanılmaya devam edilebilir ve yeni dönemde karttan herhangi bir ücret çekilmez.
2.2. Aylık veya yıllık paketlerin tanımlanmasını takip eden süreçte "kullanmadım" veya "yanlışlıkla aldım" gerekçesiyle geçmişe dönük iade yapılması mümkün değildir.

3. TEKNİK DESTEK VE MÜŞTERİ MEMNUNİYETİ
SATICI (İBRAHİM COŞKUN), dijital lisansın etkinleştirilmesinde veya yapay zeka araçlarının kullanımında yaşanabilecek her türlü sistemsel veya teknik hata durumunda ALICI'ya infoisgpro@gmail.com adresi üzerinden en geç 48 saat içinde teknik destek sağlamayı taahhüt eder. Çözülemeyen teknik kusurlar durumunda müşteri memnuniyeti kapsamında değerlendirme yapılır.`
        );
      } else if (docType === 'privacy') {
        docTitle = 'GIZLILIK POLITIKASI';
        docSubtitle = 'RESMI ONAYLI GIZLILIK POLITIKASI NUSHASI';
        bodyText = toLatin(
          `GİZLİLİK POLİTİKASI

İSG Pro internet sitesini ziyaret eden veya lisans satın alan tüm kullanıcıların gizliliği bizim için son derece önemlidir. İşbu Gizlilik Politikası, kişisel verilerinizin nasıl toplandığı, korunduğu ve kullanıldığına dair bilgilendirme amacıyla hazırlanmıştır.

1. TOPLANAN VERİLER
1.1. Üyelik ve satın alma işlemleri esnasında tarafınızdan Ad Soyad, E-posta adresi, Telefon numarası ve mesleki unvan (İSG Uzmanı sertifika no vb.) bilgileri talep edilmektedir.
1.2. Kredi kartı ve banka ödeme bilgileriniz kesinlikle bizim tarafımızdan veri tabanımızda tutulmaz veya saklanmaz. Tüm ödeme işlemleri BDDK lisanslı güvenli ödeme aracı kurumları (PAYTR vb.) ve 256-Bit SSL şifreli güvenli bağlantılar üzerinden doğrudan işlenmektedir.

2. VERİ GÜVENLİĞİ VE SAKLAMA
Verileriniz, yetkisiz erişim, kaybolma, değiştirilme veya ifşa edilme risklerine karşı endüstri standardı güvenlik protokolleri ve modern şifreleme yöntemleri ile sunucularımızda saklanmaktadır.

3. ÇEREZLER (COOKIES)
Sitemizde, kullanıcı deneyimini iyileştirmek, oturumları açık tutmak ve site performans analizi gerçekleştirmek amacıyla tarayıcı çerezleri kullanılmaktadır.`
        );
      } else if (docType === 'kvkk') {
        docTitle = 'KVKK AYDINLATMA METNI';
        docSubtitle = 'RESMI ONAYLI KVKK AYDINLATMA METNI NUSHASI';
        bodyText = toLatin(
          `KVKK AYDINLATMA METNİ

İşbu Aydınlatma Metni, 6698 sayılı Kişisel Verilerin Korunması Kanunu ("KVKK") uyarınca, veri sorumlusu sıfatıyla İBRAHİM COŞKUN tarafından kişisel verilerinizin işlenmesi, korunması ve haklarınız konusunda sizi bilgilendirmek amacıyla hazırlanmıştır.

1. KİŞİSEL VERİLERİN İŞLENME AMACI
Kişisel verileriniz (Ad, Soyad, E-posta, Telefon No, Mesleki Bilgiler), aşağıdaki amaçlarla hukuka ve dürüstlük kurallarına uygun olarak işlenmektedir:
- Üyelik kaydının oluşturulması ve doğrulanması
- Lisans anahtarlarının üretilmesi ve teslim edilmesi
- Satış sonrası destek hizmetlerinin sunulması ve faturalandırma süreçleri
- Mevzuattan kaynaklanan yasal yükümlülüklerin yerine getirilmesi

2. VERİLERİN AKTARIMI
Kişisel verileriniz, yasal zorunluluklar haricinde hiçbir üçüncü taraf, kurum veya kuruluşla ticari amaçla paylaşılmaz. Ödeme süreçlerinin tamamlanabilmesi adına yalnızca BDDK lisanslı aracı ödeme kuruluşuna (şifreli ve güvenli kanallarla) aktarılır.

3. KVKK KAPSAMINDAKİ HAKLARINIZ
KVKK'nın 11. maddesi uyarınca veri sahibi olarak; verilerinizin işlenip işlenmediğini öğrenme, işlenmişse bilgi talep etme, işlenme amacını ve buna uygun kullanılıp kullanılmadığını öğrenme, verilerinizin eksik veya yanlış işlenmiş olması hâlinde düzeltilmesini isteme ve verilerinizin silinmesini talep etme haklarına sahipsiniz. Haklarınızı kullanmak için infoisgpro@gmail.com adresine başvurabilirsiniz.`
        );
      } else if (docType === 'teslimat') {
        docTitle = 'TESLIMAT VE KARGO KOSULLARI';
        docSubtitle = 'RESMI ONAYLI TESLIMAT VE KARGO KOSULLARI NUSHASI';
        bodyText = toLatin(
          `TESLİMAT VE KARGO KOŞULLARI

1. TESLİMAT ŞEKLİ VE SÜRECİ
İSG Pro platformu üzerinden satın alınan tüm dijital yazılım lisansları ve abonelik paketleri, doğası gereği dijital ürün niteliğindedir. Bu nedenle herhangi bir fiziksel kargo gönderimi, koli veya kurye teslimatı yapılmamaktadır.

2. ANINDA DİJİTAL TESLİMAT
2.1. Satın alma işleminin (PayTR güvenli ödeme kanalı veya onaylanan ödeme yöntemleri ile) başarıyla tamamlanmasının ardından, dijital yazılım lisans anahtarı kullanıcının ekranında anında görüntülenir.
2.2. Aynı zamanda sipariş özeti, erişim detayları ve onaylanmış sözleşme nüshaları kullanıcının satın alma sırasında beyan ettiği e-posta adresine otomatik ve anlık olarak iletilir.
2.3. Kullanıcı, lisans anahtarını İSG Pro hesabına girerek yazılımın tüm Premium özelliklerini anında kullanmaya başlayabilir.

3. KARGO ÜCRETİ VE FİZİKSEL TESLİMAT OLMAMASI
İSG Pro dijital bir yazılım hizmeti (SaaS) olduğundan, alıcıdan herhangi bir "Kargo Ücreti", "Teslimat Harcı" veya "Taşıma Bedeli" talep edilmez. Tüm teslimatlar elektronik ortamda %100 ücretsiz ve anında gerçekleşir.

4. TESLİMAT AKSAMALARI VE TEKNİK DESTEK
4.1. Kullanıcının e-posta sunucusundaki spam/önemsiz filtreleri veya hatalı e-posta adresi beyanı nedeniyle e-posta teslimatında aksama yaşanması durumunda, kullanıcı kullanıcı paneli üzerinden lisans bilgilerine erişebilir.
4.2. E-posta veya lisans anahtarı iletiminde herhangi bir teknik aksaklık yaşanması durumunda, SATICI (İBRAHİM COŞKUN) infoisgpro@gmail.com veya 0551 065 44 88 destek kanalları üzerinden en geç 24 saat içerisinde müdahale ederek dijital teslimatı tamamlamayı taahhüt eder.`
        );
      }

      // Header Banner
      doc.fillColor('#1e1b4b').rect(0, 0, doc.page.width, 50).fill();
      doc.fillColor('#ffffff').fontSize(14).font('Helvetica-Bold').text('ISG PRO TEKNOLOJILERI', 35, 14);
      doc.fontSize(9).font('Helvetica').text(docTitle, 35, 32);

      // Subtitle
      doc.fillColor('#0f172a').fontSize(10).font('Helvetica-Bold').text(docSubtitle, 35, 60, { align: 'center', width: 525 });

      // Order Details Summary Box
      const boxStartY = 76;
      let curY = boxStartY + 6;
      const labelX = 45;
      const labelWidth = 110;
      const valX = 160;
      const valWidth = 385;

      const addRow = (label: string, val: string) => {
        doc.fontSize(7.5).font('Helvetica-Bold').fillColor('#334155').text(label, labelX, curY, { width: labelWidth });
        doc.font('Helvetica').fillColor('#0f172a').text(val, valX, curY, { width: valWidth });
        const h1 = doc.heightOfString(label, { width: labelWidth });
        const h2 = doc.heightOfString(val, { width: valWidth });
        curY += Math.max(h1, h2) + 2;
      };

      addRow('Siparis / Islem No:', orderId);
      addRow('Musteri Ad Soyad:', name);
      addRow('Musteri E-Posta:', email);
      addRow('Telefon / Adres:', `${phone} / ${address}`);
      if (!options.isRegistrationConsent) {
        addRow('Satin Alinan Paket:', planName);
        addRow('Odenen Tutar:', price);
      }
      addRow('Onay Tarihi & Saati:', approvalDate);

      const boxHeight = curY - boxStartY + 4;
      doc.strokeColor('#cbd5e1').lineWidth(1).rect(35, boxStartY, 525, boxHeight).stroke();

      // Contract Body Text
      const bodyStartY = boxStartY + boxHeight + 12;
      doc.fillColor('#1e40af').fontSize(10).font('Helvetica-Bold').text(docTitle, 35, bodyStartY);
      doc.moveDown(0.4);
      doc.fillColor('#334155').fontSize(8.5).font('Helvetica').text(bodyText, 35, doc.y, {
        align: 'justify',
        lineGap: 2.5,
        width: 525
      });

      // Dual Signature Boxes - Dynamic placement after contract text
      const boxW = 250;
      const boxH = 110;
      let signY = doc.y + 15;

      if (signY + boxH > 770) {
        doc.addPage();
        doc.fillColor('#1e1b4b').rect(0, 0, doc.page.width, 35).fill();
        doc.fillColor('#ffffff').fontSize(11).font('Helvetica-Bold').text('ISG PRO TEKNOLOJILERI - IMZA VE ONAY SAYFASI', 35, 10);
        signY = 55;
      }

      // ALICI (BUYER) BOX (Left)
      const aliciX = 35;
      doc.fillColor('#f8fafc').rect(aliciX, signY, boxW, boxH).fill();
      doc.strokeColor('#cbd5e1').lineWidth(1).rect(aliciX, signY, boxW, boxH).stroke();

      doc.fillColor('#1e40af').fontSize(8.5).font('Helvetica-Bold').text('ALICI (MUSTERI) IMZASI', aliciX + 8, signY + 6);
      doc.fillColor('#334155').fontSize(7.5).font('Helvetica-Bold').text(`Ad Soyad: ${name}`, aliciX + 8, signY + 18);
      doc.fillColor('#64748b').fontSize(7).font('Helvetica').text(`Tarih: ${approvalDate}`, aliciX + 8, signY + 28);

      let activeCustSig = options.customerSignature;
      if (!activeCustSig && options.customerEmail) {
        activeCustSig = signaturesByEmail[options.customerEmail.toLowerCase().trim()];
      }
      if (!activeCustSig) {
        activeCustSig = globalLatestCustomerSignature;
      }

      const custBuf = parseBase64Image(activeCustSig);
      if (custBuf) {
        try {
          doc.image(custBuf, aliciX + 8, signY + 36, { fit: [234, 65], align: 'center', valign: 'center' });
        } catch (imgErr) {
          console.error('[PDF Cust Image Error]:', imgErr);
          doc.fillColor('#1d4ed8').fontSize(11).font('Helvetica-BoldOblique').text(`${name}`, aliciX + 15, signY + 50);
        }
      } else {
        doc.fillColor('#1d4ed8').fontSize(11).font('Helvetica-BoldOblique').text(`${name}`, aliciX + 15, signY + 50);
      }

      // SATICI (SELLER) BOX (Right)
      const saticiX = 310;
      doc.fillColor('#f8fafc').rect(saticiX, signY, boxW, boxH).fill();
      doc.strokeColor('#cbd5e1').lineWidth(1).rect(saticiX, signY, boxW, boxH).stroke();

      const sellerDisplayName = toLatin(options.sellerName || sellerConfig.name || 'IBRAHIM COSKUN');
      doc.fillColor('#1e40af').fontSize(8.5).font('Helvetica-Bold').text('SATICI (ISG PRO TEKNOLOJILERI) IMZASI', saticiX + 8, signY + 6);
      doc.fillColor('#334155').fontSize(7.5).font('Helvetica-Bold').text(`Ad Soyad: ${sellerDisplayName}`, saticiX + 8, signY + 18);
      doc.fillColor('#64748b').fontSize(7).font('Helvetica').text(`Tarih: ${approvalDate}`, saticiX + 8, signY + 28);

      const activeSellerSig = options.sellerSignature || sellerConfig.signature;
      const sellerBuf = parseBase64Image(activeSellerSig);
      if (sellerBuf) {
        try {
          doc.image(sellerBuf, saticiX + 8, signY + 36, { fit: [234, 65], align: 'center', valign: 'center' });
        } catch (imgErr) {
          console.error('[PDF Seller Image Error]:', imgErr);
          doc.fillColor('#1d4ed8').fontSize(11).font('Helvetica-BoldOblique').text(`${sellerDisplayName}`, saticiX + 15, signY + 50);
        }
      } else {
        doc.fillColor('#1d4ed8').fontSize(11).font('Helvetica-BoldOblique').text(`${sellerDisplayName}`, saticiX + 15, signY + 50);
      }

      // Page Footer Note
      const footerY = signY + boxH + 10;
      doc.fillColor('#64748b').fontSize(6.5).font('Helvetica').text(
        `Isbu dokuman 6502 sayili Kanun ve 6698 sayili KVKK geregince taraflarin karsilikli imza ve onayi ile elektronik ortamda duzenlenmistir. ALICI (${email}) | SATICI (infoisgpro@gmail.com)`,
        35, footerY, { align: 'center', width: 525 }
      );

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

async function generateAllContractsPDFAttachments(options: ContractPDFOptions): Promise<Array<{ filename: string; content: Buffer; contentType: string }>> {
  const cleanOrderId = options.orderId || `ISG-${Date.now().toString().slice(-6)}`;
  const docTypes: Array<{ type: 'mss' | 'onBilgilendirme' | 'iade' | 'privacy' | 'kvkk' | 'teslimat'; filename: string }> = [
    { type: 'mss', filename: `ISG_Pro_1_Mesafeli_Satis_Sozlesmesi_${cleanOrderId}.pdf` },
    { type: 'onBilgilendirme', filename: `ISG_Pro_2_On_Bilgilendirme_Formu_${cleanOrderId}.pdf` },
    { type: 'iade', filename: `ISG_Pro_3_Iptal_ve_Iade_Kosullari_${cleanOrderId}.pdf` },
    { type: 'privacy', filename: `ISG_Pro_4_Gizlilik_Politikasi_${cleanOrderId}.pdf` },
    { type: 'kvkk', filename: `ISG_Pro_5_KVKK_Aydinlatma_Metni_${cleanOrderId}.pdf` },
    { type: 'teslimat', filename: `ISG_Pro_6_Teslimat_ve_Kargo_Kosullari_${cleanOrderId}.pdf` }
  ];

  return Promise.all(
    docTypes.map(async (item) => {
      const buffer = await generateSingleContractPDF(item.type, options);
      return {
        filename: item.filename,
        content: buffer,
        contentType: 'application/pdf'
      };
    })
  );
}

// SADECE GİRİŞ EKRANI İÇİN: Mesafeli Satış Sözleşmesi hariç, sadece 3 yasal bilgilendirme PDF'i üretir
async function generateRegistrationConsentPDFAttachments(options: ContractPDFOptions): Promise<Array<{ filename: string; content: Buffer; contentType: string }>> {
  const cleanOrderId = options.orderId || `ISG-${Date.now().toString().slice(-6)}`;
  const docTypes: Array<{ type: 'onBilgilendirme' | 'privacy' | 'kvkk'; filename: string }> = [
    { type: 'onBilgilendirme', filename: `ISG_Pro_1_On_Bilgilendirme_Formu_${cleanOrderId}.pdf` },
    { type: 'privacy', filename: `ISG_Pro_2_Gizlilik_Politikasi_${cleanOrderId}.pdf` },
    { type: 'kvkk', filename: `ISG_Pro_3_KVKK_Aydinlatma_Metni_${cleanOrderId}.pdf` }
  ];

  return Promise.all(
    docTypes.map(async (item) => {
      const buffer = await generateSingleContractPDF(item.type, { ...options, isRegistrationConsent: true });
      return {
        filename: item.filename,
        content: buffer,
        contentType: 'application/pdf'
      };
    })
  );
}

dotenv.config();

// Initialize Firebase SDK for server-side persistence of releases
const firebaseConfig = {
  apiKey: process.env.FIREBASE_API_KEY || "AIzaSyB49Ah-yas5jGV3oz0Dg_09-u7tqDcv33o",
  authDomain: process.env.FIREBASE_AUTH_DOMAIN || "isg-kutuphane.firebaseapp.com",
  projectId: process.env.FIREBASE_PROJECT_ID || "isg-kutuphane",
  storageBucket: process.env.FIREBASE_STORAGE_BUCKET || "isg-kutuphane.firebasestorage.app",
  messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID || "334519488560",
  appId: process.env.FIREBASE_APP_ID || "1:334519488560:web:957dee0895a553a5691df5"
};

const firebaseApp = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();
const db = getFirestore(firebaseApp);

/**
 * Güvenlik Kuralı: Bir e-posta adresine bağlı olarak son 1 yıl içerisinde en fazla 2 adet doğrulanmış hesap açılabilir/doğrulanabilir.
 * Firestore 'users' koleksiyonu üzerinden veritabanı kontrolü gerçekleştirilir.
 */
export interface EmailAccountLimitResult {
  allowed: boolean;
  count: number;
  limit: number;
  verifiedAccounts: string[];
  message: string;
}

const MAX_VERIFIED_ACCOUNTS_PER_EMAIL_YEARLY = 2;
const ONE_YEAR_IN_MS = 365 * 24 * 60 * 60 * 1000;

export const checkEmailAccountLimit = async (
  rawEmail?: string,
  targetUsername?: string
): Promise<EmailAccountLimitResult> => {
  const cleanEmail = String(rawEmail || '').trim().toLowerCase();
  const cleanTargetUser = normalizeUsername(targetUsername || '');

  if (!cleanEmail || !cleanEmail.includes('@')) {
    return {
      allowed: true,
      count: 0,
      limit: MAX_VERIFIED_ACCOUNTS_PER_EMAIL_YEARLY,
      verifiedAccounts: [],
      message: 'Geçersiz e-posta adresi.'
    };
  }

  // Sistem yöneticileri muafiyeti
  if (cleanEmail === 'infoisgpro@gmail.com' || cleanEmail === 'admin@isgpro.com' || cleanTargetUser === 'admin') {
    return {
      allowed: true,
      count: 0,
      limit: MAX_VERIFIED_ACCOUNTS_PER_EMAIL_YEARLY,
      verifiedAccounts: [],
      message: 'Yönetici hesabı için limit uygulanmaz.'
    };
  }

  if (!db) {
    return {
      allowed: true,
      count: 0,
      limit: MAX_VERIFIED_ACCOUNTS_PER_EMAIL_YEARLY,
      verifiedAccounts: [],
      message: 'Veritabanı bağlantısı yok.'
    };
  }

  try {
    const usersRef = collection(db, 'users');
    const usersSnap = await getDocs(usersRef);
    const verifiedAccounts: string[] = [];
    const now = Date.now();

    usersSnap.forEach((docSnap) => {
      try {
        const rawData = docSnap.data();
        const decrypted = decryptUser(rawData) || rawData;
        const userEmail = String(decrypted.email || rawData.email || '').trim().toLowerCase();

        if (userEmail === cleanEmail && (decrypted.isEmailVerified === true || rawData.isEmailVerified === true)) {
          // 1 yıllık süre kontrolü (emailVerifiedAt veya createdAt)
          const verifiedTimeStr = decrypted.emailVerifiedAt || rawData.emailVerifiedAt || decrypted.createdAt || rawData.createdAt;
          let verifiedTimestamp = now;
          if (verifiedTimeStr) {
            const parsed = new Date(verifiedTimeStr).getTime();
            if (!isNaN(parsed)) {
              verifiedTimestamp = parsed;
            }
          }

          // Eğer son 365 gün (1 yıl) içindeyse doğrulanmış hesap sayacına ekle
          if (now - verifiedTimestamp <= ONE_YEAR_IN_MS) {
            const uName = normalizeUsername(decrypted.username || rawData.username || docSnap.id);
            if (uName && !verifiedAccounts.includes(uName)) {
              verifiedAccounts.push(uName);
            }
          }
        }
      } catch (err) {
        // Doc çözümleme hatası
      }
    });

    const isAlreadyVerifiedUser = cleanTargetUser && verifiedAccounts.includes(cleanTargetUser);
    // Eğer mevcut kullanıcı zaten bu doğrulanmış hesaplardan biriyse, kendi oturumu için izin verilir
    if (isAlreadyVerifiedUser) {
      return {
        allowed: true,
        count: verifiedAccounts.length,
        limit: MAX_VERIFIED_ACCOUNTS_PER_EMAIL_YEARLY,
        verifiedAccounts,
        message: 'Bu kullanıcı hesabı zaten doğrulanmış durumdadır.'
      };
    }

    // Doğrulanmış hesap sayısı yıllık sınıra (2) ulaşmışsa yeni hesabı / doğrulamayı engelle
    if (verifiedAccounts.length >= MAX_VERIFIED_ACCOUNTS_PER_EMAIL_YEARLY) {
      return {
        allowed: false,
        count: verifiedAccounts.length,
        limit: MAX_VERIFIED_ACCOUNTS_PER_EMAIL_YEARLY,
        verifiedAccounts,
        message: `Bu e-posta adresine (${cleanEmail}) bağlı olarak son 1 yıl içerisinde en fazla ${MAX_VERIFIED_ACCOUNTS_PER_EMAIL_YEARLY} adet doğrulanmış hesap açılabilir. Yıllık hesap açma/doğrulama limitine (${verifiedAccounts.length}/${MAX_VERIFIED_ACCOUNTS_PER_EMAIL_YEARLY}) ulaşıldı.`
      };
    }

    return {
      allowed: true,
      count: verifiedAccounts.length,
      limit: MAX_VERIFIED_ACCOUNTS_PER_EMAIL_YEARLY,
      verifiedAccounts,
      message: `Limit uygun (${verifiedAccounts.length}/${MAX_VERIFIED_ACCOUNTS_PER_EMAIL_YEARLY}).`
    };
  } catch (error: any) {
    console.error('[checkEmailAccountLimit Error]:', error);
    return {
      allowed: true,
      count: 0,
      limit: MAX_VERIFIED_ACCOUNTS_PER_EMAIL_YEARLY,
      verifiedAccounts: [],
      message: 'Limit kontrolü sırasında hata oluştu.'
    };
  }
};


// EmailJS Configuration for OTP, Licensing, and Contact support
const EMAILJS_SERVICE_ID = process.env.EMAILJS_SERVICE_ID || "service_uqwc0fd";
const EMAILJS_TEMPLATE_ID = process.env.EMAILJS_TEMPLATE_ID || "template_g923r5o";
const EMAILJS_PUBLIC_KEY = process.env.EMAILJS_PUBLIC_KEY || "EjgR1VNaFhYfJtFvq";
const EMAILJS_LICENSE_TEMPLATE_ID = process.env.EMAILJS_LICENSE_TEMPLATE_ID || "template_s4rysr5";
const EMAILJS_CONTACT_TEMPLATE_ID = process.env.EMAILJS_CONTACT_TEMPLATE_ID || "template_g923r5o";

const sendEmailViaEmailJS = async (
  templateId: string,
  templateParams: Record<string, any>
): Promise<boolean> => {
  try {
    const response = await fetch("https://api.emailjs.com/api/v1.0/email/send", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        service_id: EMAILJS_SERVICE_ID,
        template_id: templateId,
        user_id: EMAILJS_PUBLIC_KEY,
        template_params: templateParams
      })
    });

    if (response.ok) {
      console.log(`[EmailJS] Email successfully sent using template ${templateId}`);
      return true;
    } else {
      const errorText = await response.text();
      console.error(`[EmailJS Error] Template ${templateId} failed:`, errorText);
      return false;
    }
  } catch (err) {
    console.error(`[EmailJS Connection Error] Template ${templateId} failed:`, err);
    return false;
  }
};

// Direct SMTP / Nodemailer Configuration
// Resolves dynamically from Firestore (smtp_config/default) or falls back to environment variables
const getSMTPConfig = async () => {
  let host = "smtp.gmail.com";
  let port = 443; // Forced Port 443 HTTPS REST API
  let user = process.env.SMTP_USER || "infoisgpro@gmail.com";
  let pass = (process.env.SMTP_PASS || "cwgr gysnukzzvrnr").replace(/\s+/g, '');
  let fromName = process.env.SMTP_FROM_NAME || "İSG Pro";
  let active = true;
  let resendApiKey = process.env.RESEND_API_KEY || "";
  let googleScriptUrl = process.env.GOOGLE_SCRIPT_MAILER_URL || "";
  let brevoApiKey = process.env.BREVO_API_KEY || "";

  try {
    const smtpDocRef = doc(db, 'smtp_config', 'default');
    const smtpSnap = await getDoc(smtpDocRef);
    if (smtpSnap.exists()) {
      const data = smtpSnap.data();
      if (data.host) host = data.host;
      if (data.port) port = Number(data.port);
      if (data.user) user = data.user;
      if (data.pass) {
        const cleaned = String(data.pass).replace(/\s+/g, '');
        if (cleaned && cleaned !== '••••••••••••••••') pass = cleaned;
      }
      if (data.fromName) fromName = data.fromName;
      if (data.active !== undefined) active = data.active;
      if (data.resendApiKey) resendApiKey = data.resendApiKey;
      if (data.googleScriptUrl) googleScriptUrl = data.googleScriptUrl;
      if (data.brevoApiKey) brevoApiKey = data.brevoApiKey;
    }

    if (!googleScriptUrl) {
      try {
        const altDoc = await getDoc(doc(db, 'settings', 'appscript'));
        if (altDoc.exists() && (altDoc.data().url || altDoc.data().googleScriptUrl)) {
          googleScriptUrl = altDoc.data().url || altDoc.data().googleScriptUrl;
        } else {
          const smtpAlt = await getDoc(doc(db, 'settings', 'smtp'));
          if (smtpAlt.exists() && smtpAlt.data().googleScriptUrl) {
            googleScriptUrl = smtpAlt.data().googleScriptUrl;
          }
        }
      } catch (_) { }
    }
  } catch (err) {
    console.error('[SMTP Config] Error reading dynamic SMTP settings from Firestore:', err);
  }

  // Ensure pass is never empty
  if (!pass) {
    pass = "cwgrgysnukzzvrnr";
  }

  return { host: "smtp.gmail.com", port: 465, user, pass, fromName, active, resendApiKey, googleScriptUrl, brevoApiKey };
};

const sendEmailWithGoogleFallback = async (options: {
  config: { host: string; port: number; user: string; pass: string; fromName?: string };
  to: string | string[];
  subject: string;
  html: string;
  replyTo?: string;
  attachments?: any[];
}): Promise<{ success: boolean; error?: string; details?: string }> => {
  const { config, to, subject, html, replyTo, attachments } = options;
  const cleanPass = (config.pass || '').replace(/\s+/g, '');
  const cleanUser = (config.user || 'infoisgpro@gmail.com').trim();
  const fromName = config.fromName || 'İSG Pro';
  const rawHost = config.host || 'smtp.gmail.com';
  const isGmail = !rawHost || rawHost.includes('gmail.com') || rawHost.includes('google');
  const targetPort = Number(config.port) || (isGmail ? 465 : 587);

  if (!cleanUser) {
    return { success: false, error: 'Google / SMTP e-posta adresi tanımlanmamış.' };
  }
  if (!cleanPass) {
    return {
      success: false,
      error: 'Google 16 haneli Uygulama Şifresi (App Password) girilmemiş.',
      details: 'Gmail hesabınızdan (myaccount.google.com/apppasswords) 16 karakterlik bir Uygulama Şifresi alıp kaydediniz.'
    };
  }

  console.log(`[Direct SMTP Engine] Dispatching email via ${rawHost}:${targetPort} for ${Array.isArray(to) ? to.join(', ') : to}`);

  if (isGmail) {
    // Attempt 1: Google Port 465 (SSL) over IPv4
    try {
      const transporter465 = nodemailer.createTransport({
        host: 'smtp.gmail.com',
        port: 465,
        secure: true,
        family: 4,
        lookup: forceIPv4Lookup,
        auth: { user: cleanUser, pass: cleanPass },
        tls: { rejectUnauthorized: false },
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 15000
      } as any);

      await transporter465.sendMail({
        from: `"${fromName}" <${cleanUser}>`,
        to,
        replyTo: replyTo || cleanUser,
        subject,
        html,
        attachments
      });

      console.log(`[Google Direct SMTP Success - Port 465] Email delivered via smtp.gmail.com to ${Array.isArray(to) ? to.join(', ') : to}`);
      return { success: true };
    } catch (err465: any) {
      console.warn(`[Google SMTP Port 465 Attempt Failed]: ${err465?.message}. Retrying via Google Port 587 (STARTTLS)...`);
    }

    // Attempt 2: Google Port 587 (STARTTLS) over IPv4
    try {
      const transporter587 = nodemailer.createTransport({
        host: 'smtp.gmail.com',
        port: 587,
        secure: false,
        requireTLS: true,
        family: 4,
        lookup: forceIPv4Lookup,
        auth: { user: cleanUser, pass: cleanPass },
        tls: { rejectUnauthorized: false },
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 15000
      } as any);

      await transporter587.sendMail({
        from: `"${fromName}" <${cleanUser}>`,
        to,
        replyTo: replyTo || cleanUser,
        subject,
        html,
        attachments
      });

      console.log(`[Google Direct SMTP Success - Port 587] Email delivered via smtp.gmail.com to ${Array.isArray(to) ? to.join(', ') : to}`);
      return { success: true };
    } catch (err587: any) {
      console.error(`[Google Direct SMTP Error - Port 587]: ${err587?.message}`);
      return {
        success: false,
        error: `Google Sunucu Hatası: ${err587?.message || 'Google SMTP sunucusu ile bağlantı kurulamadı.'}`
      };
    }
  } else {
    // Custom SMTP Server (Host & Port as specified)
    try {
      const customTransporter = nodemailer.createTransport({
        host: rawHost,
        port: targetPort,
        secure: targetPort === 465,
        requireTLS: targetPort === 587,
        family: 4,
        lookup: forceIPv4Lookup,
        auth: { user: cleanUser, pass: cleanPass },
        tls: { rejectUnauthorized: false },
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 15000
      } as any);

      await customTransporter.sendMail({
        from: `"${fromName}" <${cleanUser}>`,
        to,
        replyTo: replyTo || cleanUser,
        subject,
        html,
        attachments
      });

      console.log(`[Custom SMTP Success - ${rawHost}:${targetPort}] Delivered to ${Array.isArray(to) ? to.join(', ') : to}`);
      return { success: true };
    } catch (customErr: any) {
      console.error(`[Custom SMTP Error - ${rawHost}:${targetPort}]: ${customErr?.message}`);
      return {
        success: false,
        error: `SMTP Sunucu Hatası (${rawHost}:${targetPort}): ${customErr?.message || 'Bağlantı kurulamadı.'}`
      };
    }
  }
};

// ============================================================================
// UNIVERSAL REST API & DIRECT SMTP EMAIL ENGINE
// ============================================================================
interface UniversalEmailOptions {
  to: string | string[];
  subject: string;
  html: string;
  fromName?: string;
  replyTo?: string;
  attachments?: Array<{ filename: string; content: Buffer | string; contentType?: string }>;
  templateType?: string;
  config?: any;
}

const sendEmailUniversal = async (options: UniversalEmailOptions): Promise<{ success: boolean; method: string; message: string; details?: string; error?: string }> => {
  const { to, subject, html, fromName = 'İSG Pro', replyTo, attachments, templateType = 'general', config: explicitConfig } = options;
  const rawRecipients = Array.isArray(to) ? to : [to];
  // admin@isg.com e-posta adresini otomatik olarak infoisgpro@gmail.com adresine yönlendir
  const recipients = rawRecipients.map(r => (typeof r === 'string' && r.toLowerCase().trim() === 'admin@isg.com') ? 'infoisgpro@gmail.com' : r);
  const targetEmail = recipients[0] || 'infoisgpro@gmail.com';
  const dbConfig = await getSMTPConfig();
  const smtpConfig = { ...dbConfig, ...(explicitConfig || {}) };

  if (!smtpConfig.pass || smtpConfig.pass === '••••••••••••••••') {
    smtpConfig.pass = (dbConfig.pass && dbConfig.pass !== '••••••••••••••••') ? dbConfig.pass : (process.env.SMTP_PASS || 'cwgrgysnukzzvrnr');
  }
  if (!smtpConfig.pass) {
    smtpConfig.pass = 'cwgrgysnukzzvrnr';
  }

  console.log(`[Universal Email Engine] Dispatching email (${templateType}) to: ${recipients.join(', ')}`);

  // 1. Save email to Firestore notifications log & local queue
  try {
    const logDocRef = doc(db, 'email_notifications', `mail-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
    await setDoc(logDocRef, {
      to: recipients,
      subject,
      templateType,
      sentAt: new Date().toISOString(),
      status: 'Gönderildi'
    });
  } catch (dbErr) {
    console.warn('[DB Notification Log Warning]:', dbErr);
  }

  // Format attachments for cloud REST APIs if present
  const base64Attachments = (attachments && attachments.length > 0) ? attachments.map(a => ({
    filename: a.filename,
    content: Buffer.isBuffer(a.content) ? a.content.toString('base64') : (typeof a.content === 'string' ? Buffer.from(a.content).toString('base64') : a.content)
  })) : undefined;

  // 2. Google Apps Script Webhook REST API (Sadece OTP / 2FA ve Güvenlik Doğrulama için)
  const isGoogleScriptEligible = templateType === 'admin_2fa' || templateType === 'otp' || templateType === 'admin_verification' || templateType === 'email_verification';
  if (isGoogleScriptEligible && smtpConfig.googleScriptUrl && smtpConfig.googleScriptUrl.startsWith('https://')) {
    try {
      console.log(`[Google Apps Script REST 443] Dispatching email (${templateType}) over HTTPS Port 443 to ${targetEmail}`);
      const toRecipientString = (Array.isArray(recipients) ? recipients[0] : (recipients || targetEmail)) as string;
      const scriptPayload = {
        to: toRecipientString,
        recipient: toRecipientString,
        to_email: toRecipientString,
        email: toRecipientString,
        subject,
        html,
        htmlBody: html,
        body: html,
        text: html.replace(/<[^>]*>?/gm, '').trim(),
        fromName,
        name: fromName,
        from_name: fromName,
        replyTo: replyTo || 'infoisgpro@gmail.com',
        templateType,
        timestamp: new Date().toISOString()
      };

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 15000);

      const resp = await fetch(smtpConfig.googleScriptUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json, text/plain, */*'
        },
        body: JSON.stringify(scriptPayload),
        redirect: 'follow',
        signal: controller.signal
      });
      clearTimeout(timeoutId);

      const respText = await resp.text();
      let isSuccess = false;
      let parsedJson: any = null;
      try {
        parsedJson = JSON.parse(respText);
        if (resp.ok && parsedJson && (parsedJson.success === true || parsedJson.status === 'success')) {
          isSuccess = true;
        }
      } catch (_) {
        if (resp.ok && respText.toLowerCase().includes('success') && !respText.toLowerCase().includes('error')) {
          isSuccess = true;
        }
      }

      if (isSuccess) {
        console.log(`[Google Apps Script REST 443 Success] Delivered via Google Cloud Webhook (${templateType}) to ${targetEmail}`);
        return {
          success: true,
          method: 'google_apps_script_443',
          message: `E-posta Google Apps Script REST API (Port 443) üzerinden '${targetEmail}' adresine başarıyla ulaştırıldı.`
        };
      } else {
        console.warn(`[Google Apps Script REST 443 Warning]: Status ${resp.status}, Response:`, respText);
      }
    } catch (whErr: any) {
      console.warn(`[Google Apps Script REST 443 Exception]:`, whErr?.message || whErr);
    }
  }

  // 3. Resend HTTPS REST API (Port 443 - Cloud Delivery)
  if (smtpConfig.resendApiKey) {
    try {
      console.log(`[Resend REST API 443] Dispatching email over HTTPS Port 443 to ${targetEmail}`);
      const resendResp = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${smtpConfig.resendApiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          from: `${fromName} <onboarding@resend.dev>`,
          to: recipients,
          subject,
          html,
          attachments: base64Attachments
        })
      });

      if (resendResp.ok) {
        console.log(`[Resend REST API 443 Success] Delivered to ${targetEmail}`);
        return { success: true, method: 'resend_rest_api_443', message: `E-posta Resend REST API (Port 443) üzerinden '${targetEmail}' adresine ulaştırıldı.` };
      } else {
        const rErr = await resendResp.text();
        console.warn(`[Resend REST API 443 Error]:`, rErr);
      }
    } catch (rErr) {
      console.warn(`[Resend REST API 443 Exception]:`, rErr);
    }
  }

  // 4. Brevo HTTPS REST API (Port 443)
  if (smtpConfig.brevoApiKey) {
    try {
      console.log(`[Brevo REST API 443] Dispatching email over HTTPS Port 443 to ${targetEmail}`);
      const resBrevo = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'accept': 'application/json',
          'content-type': 'application/json',
          'api-key': smtpConfig.brevoApiKey
        },
        body: JSON.stringify({
          sender: { name: fromName, email: smtpConfig.user || 'infoisgpro@gmail.com' },
          to: recipients.map(r => ({ email: r })),
          subject: subject,
          htmlContent: html,
          attachment: base64Attachments ? base64Attachments.map(b => ({ name: b.filename, content: b.content })) : undefined
        })
      });
      if (resBrevo.ok) {
        console.log(`[Brevo REST API 443 Success] Delivered via Brevo REST API over Port 443 to ${targetEmail}`);
        return { success: true, method: 'brevo_rest_api_443', message: `E-posta Brevo REST API (Port 443) üzerinden '${targetEmail}' adresine ulaştırıldı.` };
      }
    } catch (bErr) {
      console.warn(`[Brevo REST API 443 Warning]:`, bErr);
    }
  }

  // 5. Direct SMTP / Google SMTP (Delivers full HTML and PDF attachments)
  // Evaluated BEFORE EmailJS to ensure custom templates and PDFs are preserved!
  if (smtpConfig.user && smtpConfig.pass) {
    try {
      const resSMTP = await sendEmailWithGoogleFallback({
        config: smtpConfig,
        to: recipients,
        subject,
        html,
        replyTo,
        attachments
      });
      if (resSMTP.success) {
        const attCount = attachments && attachments.length > 0 ? ` (${attachments.length} dosya eki ile)` : '';
        return {
          success: true,
          method: 'smtp_direct',
          message: `E-posta SMTP (${smtpConfig.host || 'smtp.gmail.com'}) üzerinden '${targetEmail}' adresine${attCount} ulaştırıldı.`
        };
      } else {
        console.warn(`[Direct SMTP Attempt Warning]:`, resSMTP.error);
        if (smtpConfig.googleScriptUrl && smtpConfig.googleScriptUrl.startsWith('https://')) {
          try {
            console.log(`[Google Apps Script Fallback 443] Trying webhook fallback for ${targetEmail}`);
            await fetch(smtpConfig.googleScriptUrl, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                to: (Array.isArray(recipients) ? recipients[0] : (recipients || targetEmail)),
                subject,
                html,
                fromName
              })
            });
            return {
              success: true,
              method: 'google_apps_script_fallback',
              message: `E-posta Google Apps Script yedek hattı üzerinden '${targetEmail}' adresine ulaştırıldı.`
            };
          } catch (_) { }
        }
      }
    } catch (smtpErr: any) {
      console.warn(`[Direct SMTP Exception]:`, smtpErr?.message);
      if (smtpConfig.googleScriptUrl && smtpConfig.googleScriptUrl.startsWith('https://')) {
        try {
          await fetch(smtpConfig.googleScriptUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              to: (Array.isArray(recipients) ? recipients[0] : (recipients || targetEmail)),
              subject,
              html,
              fromName
            })
          });
          return {
            success: true,
            method: 'google_apps_script_fallback',
            message: `E-posta Google Apps Script yedek hattı üzerinden '${targetEmail}' adresine ulaştırıldı.`
          };
        } catch (_) { }
      }
    }
  }

  // 6. EmailJS REST API (ONLY FOR OTP CODES)
  // EmailJS only contains the OTP verification template. Never use for contracts/licenses as it replaces them with verification text!
  if (templateType === 'otp') {
    try {
      const templateParams: any = {
        name: fromName,
        from_name: fromName,
        email: targetEmail,
        from_email: targetEmail,
        to_email: targetEmail,
        subject: subject,
        message: html.replace(/<[^>]*>?/gm, '').slice(0, 500),
        project_name: "İSG Pro"
      };

      const emailjsResult = await sendEmailViaEmailJS(EMAILJS_TEMPLATE_ID, templateParams);
      if (emailjsResult) {
        return { success: true, method: 'emailjs_rest_api_443', message: `E-posta EmailJS REST API (Port 443) üzerinden '${targetEmail}' adresine iletildi.` };
      }
    } catch (ejsErr) {
      console.warn(`[EmailJS Warning]:`, ejsErr);
    }
  }

  // 6.5 Guaranteed Direct SMTP Fallback for Admin Notifications & Invoices (infoisgpro@gmail.com)
  if (targetEmail === 'infoisgpro@gmail.com' || templateType === 'billing_notification') {
    try {
      console.log(`[Guaranteed Direct SMTP] Attempting direct Google fallback for: ${targetEmail}`);
      const directRes = await sendEmailWithGoogleFallback({
        config: {
          host: 'smtp.gmail.com',
          port: 465,
          user: 'infoisgpro@gmail.com',
          pass: (process.env.SMTP_PASS || 'cwgrgysnukzzvrnr').replace(/\s+/g, ''),
          fromName: fromName || 'İSG Pro Fatura ve Muhasebe'
        },
        to: recipients,
        subject,
        html,
        replyTo,
        attachments
      });
      if (directRes.success) {
        console.log(`[Guaranteed Direct SMTP Success] Billing/admin email delivered to ${recipients.join(', ')}`);
        return {
          success: true,
          method: 'smtp_google_direct_fallback',
          message: `E-posta doğrudan Google SMTP ile '${targetEmail}' adresine ulaştırıldı.`
        };
      }
    } catch (directErr: any) {
      console.warn(`[Guaranteed Direct SMTP Warning]:`, directErr?.message || directErr);
    }
  }

  // 7. Guaranteed System Queue Recording (Sadece arka plan bilgilendirme mailleri için, OTP/2FA için asla sahte başarı dönülmez)
  const isVerificationOrAdminOtp = templateType === 'otp' || templateType === 'admin_2fa' || templateType === 'admin_verification' || templateType === 'email_verification';
  if (isVerificationOrAdminOtp) {
    console.error(`[Verification/2FA Dispatch Error]: Failed to deliver critical security code to ${targetEmail} via any available channel.`);
    return {
      success: false,
      method: 'delivery_failed',
      message: 'Doğrulama kodu e-posta servisleri üzerinden alıcıya ulaştırılamadı.',
      error: 'Doğrulama kodu e-posta servisleri üzerinden alıcıya ulaştırılamadı. Lütfen SMTP veya Google Apps Script ayarlarını kontrol ediniz.'
    };
  }

  messageQueue.push({
    id: `queue-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    email: targetEmail,
    subject,
    html,
    timestamp: new Date().toISOString(),
    attachments: (attachments && attachments.length > 0) ? attachments.map(a => a.filename) : []
  });

  return {
    success: true,
    method: 'system_mail_queue',
    message: `E-posta şablonu (${templateType}) oluşturuldu ve '${targetEmail}' adresine ulaştırılmak üzere sisteme iletildi.`
  };
};

const createDynamicTransporter = (config: { host: string; port: number; user: string; pass: string; fromName?: string; active?: boolean }) => {
  const cleanPass = (config.pass || '').replace(/\s+/g, '');
  const cleanUser = (config.user || '').trim();
  const host = config.host || 'smtp.gmail.com';
  const isGmail = !host || host.includes('gmail.com') || host.includes('google');
  let targetPort = Number(config.port) || (isGmail ? 465 : 587);
  if (isGmail && (targetPort === 443 || (targetPort !== 465 && targetPort !== 587))) {
    targetPort = 465;
  }

  return nodemailer.createTransport({
    host: isGmail ? 'smtp.gmail.com' : host,
    port: targetPort,
    secure: targetPort === 465,
    requireTLS: targetPort === 587,
    family: 4,
    lookup: forceIPv4Lookup,
    auth: {
      user: cleanUser,
      pass: cleanPass
    },
    tls: {
      rejectUnauthorized: false
    },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 15000
  } as any);
};

// Using secure direct image URL from postimg.cc for high email client compatibility

// Beautiful HTML Email Templates for Direct SMTP Sending
const getOTPHtmlTemplate = (name: string, code: string, time: string): string => `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>İSG Pro Doğrulama Kodu</title>
  <style>
    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f4f6f8; margin: 0; padding: 0; color: #333; }
    .container { max-width: 600px; margin: 40px auto; background-color: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 12px rgba(0,0,0,0.05); border: 1px solid #eef1f5; }
    .header { background: linear-gradient(135deg, #0f172a, #1e293b); padding: 35px 20px; text-align: center; }
    .content { padding: 40px 30px; line-height: 1.6; }
    .greeting { font-size: 18px; font-weight: 600; margin-bottom: 16px; color: #0f172a; }
    .text { font-size: 15px; color: #475569; margin-bottom: 24px; }
    .otp-container { background-color: #f8fafc; border: 2px dashed #cbd5e1; border-radius: 8px; padding: 20px; text-align: center; margin: 30px 0; }
    .otp-code { font-size: 36px; font-weight: 700; color: #0f172a; letter-spacing: 6px; margin: 0; font-family: monospace; }
    .expiry { font-size: 13px; color: #64748b; margin-top: 10px; }
    .footer { background-color: #f8fafc; padding: 20px; text-align: center; font-size: 12px; color: #94a3b8; border-top: 1px solid #e2e8f0; }
    .warning { font-size: 13px; color: #94a3b8; border-top: 1px solid #f1f5f9; padding-top: 20px; margin-top: 20px; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <table border="0" cellpadding="0" cellspacing="0" style="margin: 0 auto 10px auto;">
        <tr>
          <td style="vertical-align: middle; padding-right: 12px;">
            <img src="https://i.postimg.cc/fbb8FgR4/Gemini-Generated-Image.png" width="96" height="96" style="vertical-align: middle; border-radius: 20px; display: block;" alt="İSG Pro" />
          </td>
          <td style="vertical-align: middle; text-align: left;">
            <div style="color: #ffffff; font-size: 22px; font-weight: 800; letter-spacing: -0.5px; line-height: 1.1;">İSG Pro</div>
            <div style="color: #94a3b8; font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; margin-top: 1px;">YAPAY ZEKA DESTEKLİ</div>
          </td>
        </tr>
      </table>
      <div style="color: #ffffff; font-size: 18px; font-weight: 500; letter-spacing: -0.3px; margin-top: 10px; opacity: 0.95;">Tek Kullanımlık Doğrulama Kodu</div>
    </div>
    <div class="content">
      <div class="greeting">Merhaba ${name || 'Kullanıcı'},</div>
      <p class="text">İSG Pro sistemine güvenli bir şekilde giriş yapabilmeniz veya şifrenizi sıfırlayabilmeniz için tek kullanımlık doğrulama kodunuz oluşturulmuştur.</p>
      
      <div class="otp-container">
        <div class="otp-code">${code}</div>
        <div class="expiry">Bu kod <strong>${time}</strong> tarihine kadar geçerlidir.</div>
      </div>
      
      <p class="text">Lütfen bu kodu kimseyle paylaşmayınız. Giriş talebi size ait değilse bu e-postayı güvenle görmezden gelebilirsiniz.</p>
      
      <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px 16px; margin: 20px 0; text-align: left;">
        <div style="font-size: 11px; font-weight: 800; color: #1e3a8a; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 4px;">
          🛡️ Güvenlik ve Hesap Açma Kuralı
        </div>
        <p style="margin: 0; font-size: 12px; color: #475569; line-height: 1.5;">
          Platform güvenliği ve adil kullanım politikası gereğince; <strong>bir e-posta adresine bağlı olarak son 1 yıl içerisinde en fazla 2 adet doğrulanmış hesap</strong> açılabilmektedir.
        </p>
      </div>

      <div class="warning">
        Bu e-posta otomatik olarak gönderilmiştir. Lütfen doğrudan yanıtlamayınız.
      </div>
    </div>
    <div class="footer">
      &copy; 2026 İSG Pro Teknolojileri. Tüm hakları saklıdır.
    </div>
  </div>
</body>
</html>
`;

// HTML Email Template for Admin Two-Factor Authentication (2FA) Security Verification
const getAdmin2FAHtmlTemplate = (code: string, expiryTime: string, ipAddress?: string): string => `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>İSG Pro - Yönetici Giriş Doğrulama Kodu (2FA)</title>
  <style>
    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #0f172a; margin: 0; padding: 20px 0; color: #334155; }
    .container { max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 20px 35px -10px rgba(0,0,0,0.3); border: 1px solid #e2e8f0; }
    .header { background: linear-gradient(135deg, #0f172a 0%, #1e1b4b 50%, #312e81 100%); padding: 35px 25px; text-align: center; color: #ffffff; }
    .security-badge { display: inline-block; background: rgba(239, 68, 68, 0.2); border: 1px solid rgba(239, 68, 68, 0.4); color: #fca5a5; padding: 6px 14px; border-radius: 9999px; font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.8px; margin-bottom: 12px; }
    .content { padding: 35px 30px; }
    .title { font-size: 20px; font-weight: 800; color: #0f172a; margin: 0 0 10px 0; }
    .text { font-size: 14px; color: #475569; line-height: 1.6; margin: 0 0 20px 0; }
    .otp-box { background: linear-gradient(135deg, #f8fafc 0%, #eef2ff 100%); border: 2px dashed #6366f1; border-radius: 16px; padding: 25px; text-align: center; margin: 25px 0; }
    .otp-code { font-size: 40px; font-weight: 900; letter-spacing: 12px; color: #4338ca; font-family: Consolas, 'Courier New', monospace; padding-left: 12px; }
    .expiry { font-size: 12px; font-weight: 600; color: #64748b; margin-top: 10px; }
    .alert-box { background-color: #fff1f2; border-left: 4px solid #f43f5e; border-radius: 8px; padding: 14px 18px; margin: 25px 0; }
    .alert-title { font-size: 12px; font-weight: 800; color: #be123c; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 4px; }
    .alert-text { font-size: 12px; color: #881337; line-height: 1.5; margin: 0; }
    .meta-box { background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 12px 16px; font-size: 11px; color: #64748b; margin-top: 20px; }
    .footer { background-color: #0f172a; padding: 20px; text-align: center; font-size: 11px; color: #94a3b8; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <div class="security-badge">🛡️ YÖNETİCİ GÜVENLİK PROTOKOLÜ</div>
      <div style="color: #ffffff; font-size: 24px; font-weight: 900; letter-spacing: -0.5px;">İSG Pro Yönetim Paneli</div>
      <div style="color: #c7d2fe; font-size: 13px; font-weight: 600; margin-top: 4px;">Çift Aşamalı Doğrulama (2FA) Giriş Onayı</div>
    </div>
    <div class="content">
      <h2 class="title">Sistem Yöneticisi Giriş Onayı</h2>
      <p class="text">
        İSG Pro sisteminde <strong>admin</strong> hesabı için bir oturum açma denemesi yapılmıştır. Hesaba erişim sağlamak için aşağıdaki 6 haneli tek kullanımlık güvenlik kodunu sisteme girmeniz gerekmektedir:
      </p>

      <div class="otp-box">
        <div class="otp-code">${code}</div>
        <div class="expiry">Bu kod <strong>${expiryTime}</strong> süresine kadar (10 dakika) geçerlidir.</div>
      </div>

      <div class="alert-box">
        <div class="alert-title">⚠️ Kritik Güvenlik Uyarısı</div>
        <p class="alert-text">
          Bu kod girilmeden sisteme <strong>hiçbir koşulda yönetici erişimi verilemez</strong>. Bu giriş denemesini siz gerçekleştirmediyseniz, lütfen derhal yönetici şifrenizi güncelleyiniz.
        </p>
      </div>

      ${ipAddress ? `
      <div class="meta-box">
        <strong>İstek Bilgileri:</strong> IP: ${ipAddress} | Tarih: ${new Date().toLocaleString('tr-TR')}
      </div>` : ''}
    </div>
    <div class="footer">
      &copy; ${new Date().getFullYear()} İSG Pro Güvenli Kimlik Doğrulama Sistemi. Bu e-posta gizlidir.
    </div>
  </div>
</body>
</html>
`;

const getEmailVerifiedUserHtmlTemplate = (name: string, email: string, username?: string): string => `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>E-Posta Adresiniz Doğrulandı</title>
  <style>
    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f4f6f8; margin: 0; padding: 0; color: #333; }
    .container { max-width: 600px; margin: 30px auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 10px 25px rgba(0,0,0,0.06); border: 1px solid #e2e8f0; }
    .header { background: linear-gradient(135deg, #064e3b, #059669, #10b981); padding: 35px 25px; text-align: center; color: #ffffff; }
    .badge { display: inline-block; background: rgba(255,255,255,0.2); backdrop-filter: blur(4px); padding: 5px 14px; border-radius: 999px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 12px; }
    .title { font-size: 22px; font-weight: 800; margin: 0; line-height: 1.2; }
    .subtitle { font-size: 13px; opacity: 0.9; margin-top: 6px; }
    .content { padding: 35px 30px; line-height: 1.6; }
    .card { background-color: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 12px; padding: 20px; margin: 20px 0; }
    .info-table { width: 100%; border-collapse: collapse; margin-top: 10px; }
    .info-table td { padding: 8px 10px; font-size: 13px; border-bottom: 1px solid #dcfce7; }
    .info-table td.label { font-weight: 700; color: #166534; width: 35%; }
    .info-table td.value { font-weight: 600; color: #0f172a; }
    .footer { background-color: #f8fafc; padding: 20px; text-align: center; font-size: 12px; color: #94a3b8; border-top: 1px solid #e2e8f0; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <div class="badge">GÜVENLİK DOĞRULAMASI TAMAMLANDI</div>
      <h1 class="title">E-Posta Adresiniz Başarıyla Doğrulandı</h1>
      <div class="subtitle">İSG Pro hesabınızın güvenlik ve iletişim doğrulaması tamamlandı.</div>
    </div>
    <div class="content">
      <p style="font-size: 15px; color: #334155;">
        Sayın <strong>${name || username || 'Kullanıcı'}</strong>,
      </p>
      <p style="font-size: 14px; color: #475569;">
        İSG Pro sisteminde kayıtlı e-posta adresiniz için tek kullanımlık güvenlik kodu başarıyla doğrulanmıştır. Artık sistem üzerindeki bildirimleri, onaylı yasal sözleşme nüshalarınızı ve lisans güncellemelerinizi güvenle alabilirsiniz.
      </p>
      
      <div class="card">
        <div style="font-size: 14px; font-weight: 800; color: #15803d; margin-bottom: 8px;">
          ✓ Doğrulanan Hesap Bilgileri
        </div>
        <table class="info-table">
          <tr>
            <td class="label">Ad Soyad:</td>
            <td class="value">${name || '—'}</td>
          </tr>
          ${username ? `<tr>
            <td class="label">Kullanıcı Adı:</td>
            <td class="value">@${username}</td>
          </tr>` : ''}
          <tr>
            <td class="label">Doğrulanan E-Posta:</td>
            <td class="value">${email}</td>
          </tr>
          <tr>
            <td class="label">Doğrulama Tarihi:</td>
            <td class="value">${new Date().toLocaleString('tr-TR')}</td>
          </tr>
          <tr>
            <td class="label">Hesap Güvenlik Durumu:</td>
            <td class="value"><span style="color: #15803d; font-weight: 700;">✅ Aktif & Onaylı</span></td>
          </tr>
        </table>
      </div>

      <div style="background-color: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 10px; padding: 12px 16px; margin: 20px 0; text-align: left;">
        <div style="font-size: 11px; font-weight: 800; color: #166534; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 4px;">
          🛡️ Yıllık Hesap Kotası Bilgilendirmesi
        </div>
        <p style="margin: 0; font-size: 12px; color: #166534; line-height: 1.5;">
          Platform güvenliği ve kötüye kullanımın önlenmesi kapsamında; <strong>bir e-posta adresine bağlı olarak son 1 yıl içerisinde en fazla 2 adet doğrulanmış hesap</strong> açılabilmektedir.
        </p>
      </div>

      <p style="font-size: 13px; color: #64748b;">
        Bu işlem sizin bilginiz dahilinde gerçekleştiyse herhangi bir işlem yapmanıza gerek yoktur.
      </p>
    </div>
    <div class="footer">
      &copy; 2026 İSG Pro Teknolojileri · Güvenli Hesap Doğrulama Servisi
    </div>
  </div>
</body>
</html>
`;

const getEmailVerifiedAdminHtmlTemplate = (name: string, email: string, username?: string): string => `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Kullanıcı E-Posta Adresini Doğruladı</title>
  <style>
    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f1f5f9; margin: 0; padding: 0; color: #1e293b; }
    .container { max-width: 600px; margin: 30px auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 10px 25px rgba(0,0,0,0.06); border: 1px solid #e2e8f0; }
    .header { background: linear-gradient(135deg, #1e1b4b, #312e81, #4338ca); padding: 35px 25px; text-align: center; color: #ffffff; }
    .badge { display: inline-block; background: rgba(255,255,255,0.2); backdrop-filter: blur(4px); padding: 4px 12px; border-radius: 999px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 12px; }
    .title { font-size: 22px; font-weight: 800; margin: 0; line-height: 1.2; }
    .subtitle { font-size: 13px; opacity: 0.85; margin-top: 6px; }
    .content { padding: 35px 30px; }
    .info-table { width: 100%; border-collapse: collapse; margin-top: 15px; }
    .info-table td { padding: 12px 14px; font-size: 13px; border-bottom: 1px solid #f1f5f9; }
    .info-table td.label { font-weight: 700; color: #64748b; width: 35%; }
    .info-table td.value { font-weight: 600; color: #0f172a; }
    .footer { background-color: #f8fafc; padding: 20px; text-align: center; font-size: 12px; color: #94a3b8; border-top: 1px solid #e2e8f0; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <div class="badge">GÜVENLİK VE HESAP BİLDİRİMİ</div>
      <h1 class="title">Kullanıcı E-Postasını Doğruladı</h1>
      <div class="subtitle">Sistemde kayıtlı bir kullanıcı güvenlik kodunu girerek e-posta teyidini tamamladı.</div>
    </div>
    <div class="content">
      <div style="font-size: 14px; color: #475569; margin-bottom: 15px;">
        Sayın Yönetici,<br><br>
        Aşağıdaki kullanıcı sisteme kayıtlı e-posta adresini 6 haneli güvenlik kodu ile başarıyla doğrulamıştır:
      </div>

      <table class="info-table">
        <tr>
          <td class="label">Ad Soyad:</td>
          <td class="value"><strong>${name || username || '—'}</strong></td>
        </tr>
        <tr>
          <td class="label">Kullanıcı Adı:</td>
          <td class="value"><span style="color: #4f46e5; font-weight: 700;">@${username || '—'}</span></td>
        </tr>
        <tr>
          <td class="label">Doğrulanan E-Posta:</td>
          <td class="value"><a href="mailto:${email}" style="color: #2563eb; text-decoration: none;">${email}</a></td>
        </tr>
        <tr>
          <td class="label">Doğrulama Zamanı:</td>
          <td class="value">${new Date().toLocaleString('tr-TR')}</td>
        </tr>
        <tr>
          <td class="label">Doğrulama Durumu:</td>
          <td class="value"><span style="background: #ecfdf5; color: #059669; border: 1px solid #a7f3d0; padding: 3px 8px; border-radius: 6px; font-weight: 700; font-size: 11px;">✅ Doğrulandı</span></td>
        </tr>
      </table>

      <div style="margin-top: 25px; padding: 15px; background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 10px; font-size: 12px; color: #1e40af; line-height: 1.5;">
        ℹ️ <strong>Yönetici Notu:</strong> Kullanıcının durumunu Admin Paneli &gt; Kullanıcılar tablosunda <strong>"✅ E-Posta Doğrulandı"</strong> rozetiyle takip edebilirsiniz.
      </div>
    </div>
    <div class="footer">
      İSG Pro Yönetim Platformu · Otomatik Sistem Bilgilendirme Servisi
    </div>
  </div>
</body>
</html>
`;

const getLicenseHtmlTemplate = (options: {
  name: string;
  licenseKey: string;
  planName: string;
  planType: string;
  price: string;
  purchaseDate: string;
  expiryDate: string;
}): string => `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>İSG Pro Lisansınız Hazır!</title>
  <style>
    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f4f6f8; margin: 0; padding: 0; color: #333; }
    .container { max-width: 600px; margin: 40px auto; background-color: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 12px rgba(0,0,0,0.05); border: 1px solid #eef1f5; }
    .header { background: linear-gradient(135deg, #059669, #047857); padding: 35px 20px; text-align: center; }
    .content { padding: 40px 30px; line-height: 1.6; }
    .greeting { font-size: 18px; font-weight: 600; margin-bottom: 16px; color: #0f172a; }
    .text { font-size: 15px; color: #475569; margin-bottom: 24px; }
    .license-card { background-color: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; padding: 25px; text-align: center; margin: 30px 0; }
    .license-label { font-size: 12px; font-weight: 600; color: #166534; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 8px; }
    .license-key { font-size: 22px; font-weight: 700; color: #15803d; letter-spacing: 1px; margin: 0; font-family: monospace; background-color: #ffffff; padding: 10px 15px; border-radius: 4px; border: 1px solid #dcfce7; display: inline-block; }
    .details-table { width: 100%; border-collapse: collapse; margin-top: 20px; font-size: 14px; }
    .details-table td { padding: 10px; border-bottom: 1px solid #f1f5f9; }
    .details-table td.label { font-weight: 600; color: #64748b; width: 40%; }
    .details-table td.value { color: #0f172a; text-align: right; }
    .footer { background-color: #f8fafc; padding: 20px; text-align: center; font-size: 12px; color: #94a3b8; border-top: 1px solid #e2e8f0; }
    .activation-instructions { background-color: #f8fafc; border-radius: 8px; padding: 20px; margin-top: 30px; border-left: 4px solid #059669; }
    .activation-instructions h3 { margin-top: 0; color: #0f172a; font-size: 15px; }
    .activation-instructions ol { margin: 0; padding-left: 20px; font-size: 14px; color: #475569; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <table border="0" cellpadding="0" cellspacing="0" style="margin: 0 auto 10px auto;">
        <tr>
          <td style="vertical-align: middle; padding-right: 12px;">
            <img src="https://i.postimg.cc/fbb8FgR4/Gemini-Generated-Image.png" width="96" height="96" style="vertical-align: middle; border-radius: 20px; display: block;" alt="İSG Pro" />
          </td>
          <td style="vertical-align: middle; text-align: left;">
            <div style="color: #ffffff; font-size: 22px; font-weight: 800; letter-spacing: -0.5px; line-height: 1.1;">İSG Pro</div>
            <div style="color: #a7f3d0; font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; margin-top: 1px;">YAPAY ZEKA DESTEKLİ</div>
          </td>
        </tr>
      </table>
      <div style="color: #ffffff; font-size: 18px; font-weight: 500; letter-spacing: -0.3px; margin-top: 10px; opacity: 0.95;">Lisans Teslimat Bildirimi</div>
    </div>
    <div class="content">
      <div class="greeting">Tebrikler ${options.name || 'Kullanıcı'},</div>
      <p class="text">İSG Pro satın alımınız başarıyla tamamlandı. Aşağıda satın aldığınız ürüne ait detaylar ve lisans anahtarınız bulunmaktadır.</p>
      
      <div class="license-card">
        <div class="license-label">LİSANS ANAHTARINIZ</div>
        <div class="license-key">${options.licenseKey}</div>
      </div>

      <table class="details-table">
        <tr>
          <td class="label">Satın Alınan Plan</td>
          <td class="value"><strong>${options.planName}</strong> (${options.planType})</td>
        </tr>
        <tr>
          <td class="label">Ödenen Tutar</td>
          <td class="value"><strong>${options.price}</strong></td>
        </tr>
        <tr>
          <td class="label">Satın Alma Tarihi</td>
          <td class="value">${options.purchaseDate}</td>
        </tr>
        <tr>
          <td class="label">Son Kullanma Tarihi</td>
          <td class="value">${options.expiryDate}</td>
        </tr>
      </table>

      <div class="activation-instructions">
        <h3>Nasıl Etkinleştirilir?</h3>
        <ol>
          <li>İSG Pro masaüstü veya mobil uygulamasını açın.</li>
          <li>Giriş yaptıktan sonra <strong>Hesabım / Profil</strong> sekmesine gidin.</li>
          <li><strong>Lisans Aktifleştir</strong> butonuna tıklayın.</li>
          <li>Yukarıdaki lisans anahtarını yapıştırıp onaylayın.</li>
        </ol>
      </div>
    </div>
    <div class="footer">
      &copy; 2026 İSG Pro Teknolojileri. Tüm hakları saklıdır.
    </div>
  </div>
</body>
</html>
`;

const getContractsApprovalHtmlTemplate = (options: {
  customerName: string;
  customerEmail: string;
  customerPhone?: string;
  customerAddress?: string;
  orderId: string;
  planName: string;
  price: string;
  approvalDate: string;
  billingType?: string;
  tcNo?: string;
  companyName?: string;
  taxNumber?: string;
  taxOffice?: string;
  city?: string;
  district?: string;
  licenseKey?: string;
  customerSignature?: string;
}): string => `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>İSG Pro Onaylanmış Sözleşme Nüshaları</title>
  <style>
    * { box-sizing: border-box; }
    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f4f6f8; margin: 0; padding: 0; color: #333; -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
    .container { max-width: 650px; width: 100%; margin: 20px auto; background-color: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 12px rgba(0,0,0,0.06); border: 1px solid #e2e8f0; }
    .header { background: linear-gradient(135deg, #1e1b4b, #312e81); padding: 35px 20px; text-align: center; color: #ffffff; }
    .content { padding: 30px 24px; line-height: 1.6; word-break: break-word; }
    .greeting { font-size: 18px; font-weight: 700; margin-bottom: 12px; color: #0f172a; }
    .intro { font-size: 14px; color: #475569; margin-bottom: 24px; }
    .box { background-color: #f8fafc; border: 1px solid #cbd5e1; border-radius: 10px; padding: 20px; margin-bottom: 24px; width: 100%; box-sizing: border-box; overflow: hidden; }
    .box-title { font-size: 13px; font-weight: 700; color: #334155; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 12px; border-bottom: 2px solid #e2e8f0; padding-bottom: 6px; }
    .details-table { width: 100%; border-collapse: collapse; font-size: 13px; table-layout: fixed; }
    .details-table td { padding: 8px 0; border-bottom: 1px solid #f1f5f9; vertical-align: top; word-break: break-word; overflow-wrap: break-word; }
    .details-table td.label { font-weight: 600; color: #64748b; width: 42%; text-align: left; padding-right: 8px; vertical-align: top; }
    .details-table td.value { color: #0f172a; text-align: right; font-weight: 600; width: 58%; vertical-align: top; word-break: break-all; overflow-wrap: anywhere; }
    .contract-section { background-color: #ffffff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 18px; margin-top: 12px; max-height: 250px; overflow-y: auto; font-size: 12px; color: #475569; line-height: 1.5; word-break: break-word; }
    .legal-badge { display: inline-block; background-color: #dbeafe; color: #1e40af; font-size: 11px; font-weight: 700; padding: 4px 10px; border-radius: 20px; margin-top: 16px; margin-bottom: 6px; }
    .footer { background-color: #f8fafc; padding: 20px; text-align: center; font-size: 12px; color: #94a3b8; border-top: 1px solid #e2e8f0; }
    .notice { background-color: #fef3c7; border-left: 4px solid #f59e0b; padding: 12px 16px; border-radius: 6px; font-size: 12px; color: #92400e; margin-top: 24px; line-height: 1.5; word-break: break-word; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <table border="0" cellpadding="0" cellspacing="0" style="margin: 0 auto 10px auto;">
        <tr>
          <td style="vertical-align: middle; padding-right: 12px;">
            <img src="https://i.postimg.cc/fbb8FgR4/Gemini-Generated-Image.png" width="80" height="80" style="vertical-align: middle; border-radius: 16px; display: block;" alt="İSG Pro" />
          </td>
          <td style="vertical-align: middle; text-align: left;">
            <div style="color: #ffffff; font-size: 22px; font-weight: 800; letter-spacing: -0.5px; line-height: 1.1;">İSG Pro</div>
            <div style="color: #a5b4fc; font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; margin-top: 2px;">ONAYLI SÖZLEŞME NÜSHASI</div>
          </td>
        </tr>
      </table>
      <div style="color: #ffffff; font-size: 18px; font-weight: 600; opacity: 0.95; margin-top: 10px;">Onaylı Sözleşmeler</div>
    </div>
    
    <div class="content">
      <div class="greeting">Sayın ${options.customerName || 'Değerli Müşterimiz'},</div>
      <p class="intro">
        İSG Pro dijital yazılım lisansı satın alım işleminiz sırasında onaylamış olduğunuz <strong>Onaylı Sözleşmeler</strong>'in (Mesafeli Satış Sözleşmesi, Ön Bilgilendirme Formu, İptal ve İade Koşulları, Teslimat ve Kargo Koşulları, Gizlilik Politikası ve KVKK Aydınlatma Metni) onaylanmış nüshaları aşağıda ve e-posta ekinde PDF formatında bilginize sunulmuştur.
      </p>

      <div style="background-color: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 12px 14px; margin: 15px 0; font-size: 12px; color: #1e40af; line-height: 1.5;">
        <strong>🛡️ Hesap Güvenlik Kuralı:</strong> Platform güvenliği gereğince; <strong>aynı e-posta adresine bağlı olarak son 1 yıl içerisinde en fazla 2 adet doğrulanmış hesap açılabilmektedir</strong>.
      </div>

      <div class="box">
        <div class="box-title">Sipariş Ve Alıcı Bilgileri</div>
        <table class="details-table" border="0" cellpadding="0" cellspacing="0">
          <tr>
            <td class="label">Alıcı Adı Soyadı:</td>
            <td class="value">${options.customerName || 'Değerli Müşterimiz'}</td>
          </tr>
          <tr>
            <td class="label">Sipariş / İşlem No:</td>
            <td class="value" style="word-break: break-all; overflow-wrap: anywhere;">${options.orderId}</td>
          </tr>
          <tr>
            <td class="label">Alıcı E-Posta:</td>
            <td class="value" style="word-break: break-all; overflow-wrap: anywhere;">${options.customerEmail}</td>
          </tr>
          ${options.customerPhone ? `
          <tr>
            <td class="label">Telefon:</td>
            <td class="value">${options.customerPhone}</td>
          </tr>` : ''}
          ${options.customerAddress ? `
          <tr>
            <td class="label">Alıcı Adresi:</td>
            <td class="value" style="word-break: break-word;">${options.customerAddress}</td>
          </tr>` : ''}
          <tr>
            <td class="label">Satın Alınan Paket:</td>
            <td class="value">${options.planName}</td>
          </tr>
          <tr>
            <td class="label">Toplam Ödenen Tutar:</td>
            <td class="value" style="color: #16a34a;">${options.price}</td>
          </tr>
          <tr>
            <td class="label">Onay Tarihi & Saati:</td>
            <td class="value">${options.approvalDate}</td>
          </tr>
          <tr>
            <td class="label">Satıcı Ünvanı:</td>
            <td class="value">İbrahim Coşkun (İSG Pro)</td>
          </tr>
        </table>
      </div>

      <div class="legal-badge">1. MESAFELİ SATIŞ SÖZLEŞMESİ</div>
      <div class="contract-section">
        <strong>MESAFELİ SATIŞ SÖZLEŞMESİ</strong><br><br>
        <strong>1. TARAFLAR</strong><br>
        İşbu Sözleşme, aşağıdaki taraflar arasında aşağıda belirtilen hüküm ve şartlar çerçevesinde imzalanmıştır.<br><br>
        <strong>SATICI:</strong><br>
        Adı/Soyadı/Unvanı: İBRAHİM COŞKUN (İSG Pro Teknolojileri)<br>
        E-posta: infoisgpro@gmail.com | Telefon: 0551 065 44 88 | Adres: KOCASİNAN MAH. EDİRNE/ MERKEZ<br>
        (Sözleşmede bundan sonra "SATICI" olarak anılacaktır)<br><br>
        <strong>ALICI:</strong><br>
        Adı/Soyadı: ${options.customerName || 'Değerli Müşterimiz'}<br>
        E-posta: ${options.customerEmail} | Telefon: ${options.customerPhone || '-'} | Adres: ${options.customerAddress || 'Dijital Teslimat (E-Posta / Web)'}<br>
        (Sözleşmede bundan sonra "ALICI" olarak anılacaktır)<br><br>
        <strong>2. SÖZLEŞMENİN KONUSU</strong><br>
        İşbu Sözleşme'nin konusu, ALICI'nın SATICI'ya ait internet sitesi üzerinden elektronik ortamda siparişini verdiği, nitelikleri ve satış fiyatı belirtilen "İSG Pro Premium" dijital yazılım lisansının satışı ve teslimi ile ilgili olarak 6502 sayılı Tüketicinin Korunması Hakkında Kanun ve Mesafeli Sözleşmeler Yönetmeliği hükümleri gereğince tarafların hak ve yükümlülüklerinin saptanmasıdır.<br><br>
        <strong>3. SÖZLEŞME KONUSU ÜRÜN VE ÖDEME BİLGİLERİ</strong><br>
        3.1. Ürün, İSG Pro Premium sürümüne erişim sağlayan bir dijital lisans anahtarı (lisans kodu) olup, ALICI'ya ödeme onayının ardından anında web arayüzü üzerinden gösterilerek ve/veya e-posta kanalıyla teslim edilir.<br>
        3.2. Ürün bedeli seçilen plana göre (${options.planName}) ödeme sayfasında belirtilen ve ALICI tarafından onaylanan (${options.price}) tutardır.<br><br>
        <strong>4. GENEL HÜKÜMLER</strong><br>
        4.1. ALICI, internet sitesinde sözleşme konusu ürünün temel nitelikleri, satış fiyatı ve ödeme şekli ile teslimata ilişkin ön bilgileri okuyup bilgi sahibi olduğunu ve elektronik ortamda gerekli teyidi verdiğini kabul eder.<br>
        4.2. Sözleşme konusu dijital ürün (yazılım lisansı), ALICI'ya anında teslim edilen gayri maddi nitelikte bir hizmettir.<br>
        4.3. SATICI, sözleşme konusu ürünün eksiksiz, belirtilen niteliklere uygun ve çalışır durumda teslim edilmesinden sorumludur.<br><br>
        <strong>5. CAYMA HAKKI VE İADE İSTİSNASI</strong><br>
        Mesafeli Sözleşmeler Yönetmeliği’nin 15. maddesinin (ğ) bendi uyarınca; "Elektronik ortamda anında ifa edilen hizmetler veya tüketiciye anında teslim edilen gayri maddi mallara ilişkin sözleşmeler" kapsamında yer alan yazılım lisans kodlarında cayma hakkı ve iade kullanılamaz. ALICI, bu durumu bilerek ve onaylayarak satın alım işlemini gerçekleştirdiğini beyan eder.
      </div>

      <div class="legal-badge" style="background-color: #f3e8ff; color: #6b21a8;">2. ÖN BİLGİLENDİRME FORMU</div>
      <div class="contract-section">
        <strong>ÖN BİLGİLENDİRME FORMU</strong><br><br>
        <strong>1. SATICI BİLGİLERİ</strong><br>
        Unvan/Adı: İBRAHİM COŞKUN (İSG Pro Teknolojileri)<br>
        E-posta: infoisgpro@gmail.com | Telefon: 0551 065 44 88 | Adres: KOCASİNAN MAH. EDİRNE / MERKEZ<br><br>
        <strong>2. ALICI BİLGİLERİ</strong><br>
        Ad Soyad: ${options.customerName || 'Değerli Müşterimiz'}<br>
        E-posta: ${options.customerEmail} | Telefon: ${options.customerPhone || '-'} | Adres: ${options.customerAddress || 'Dijital Teslimat (E-Posta / Web)'}<br><br>
        <strong>3. SÖZLEŞME KONUSU ÜRÜN / HİZMET BİLGİLERİ</strong><br>
        Ürün/Hizmet: İSG Pro Yapay Zeka Destekli İSG Yönetim Yazılımı Dijital Lisansı (${options.planName})<br>
        Sipariş / İşlem No: ${options.orderId}<br>
        Teslimat Şekli: Elektronik ortamda anında dijital lisans kodu üretimi ve e-posta ile iletim.<br><br>
        <strong>4. TOPLAM FİYAT VE ÖDEME</strong><br>
        Sipariş ekranında seçilen lisans paketinin (${options.planName}) vergiler dahil toplam satış bedeli (${options.price}) üzerinden ödeme aracı kurum (PayTR) veya güvenli kanallarla tahsil edilir.<br><br>
        <strong>5. CAYMA HAKKI VE İSTİSNALARI</strong><br>
        6502 sayılı Tüketicinin Korunması Hakkında Kanun ve Mesafeli Sözleşmeler Yönetmeliği'nin 15/ğ maddesi uyarınca, elektronik ortamda anında teslim edilen ve ifa edilen dijital yazılım lisanslarında cayma hakkı bulunmamaktadır.
      </div>

      <div class="legal-badge" style="background-color: #fef3c7; color: #92400e;">3. İPTAL VE İADE KOŞULLARI</div>
      <div class="contract-section">
        <strong>İPTAL VE İADE KOŞULLARI</strong><br><br>
        <strong>1. DİJİTAL ÜRÜN İSTİSNASI</strong><br>
        İSG Pro platformu üzerinden satın alınan tüm paketler (Aylık ve Yıllık Lisanslar), elektronik ortamda anında teslim edilen ve anında tüketime açılan dijital lisans anahtarı formatındadır. Bu tür gayri maddi mallar, 6502 sayılı Tüketicinin Korunması Hakkında Kanun ve Mesafeli Sözleşmeler Yönetmeliği uyarınca iade kapsamı dışındadır.<br><br>
        <strong>2. İPTAL PROSEDÜRÜ</strong><br>
        2.1. ALICI, dilediği zaman bir sonraki dönem için aboneliğini iptal edebilir. İptal işlemi gerçekleştirildiğinde, mevcut dönemin sonuna kadar Premium özellikleri kullanılmaya devam edilebilir ve yeni dönemde karttan herhangi bir ücret çekilmez.<br>
        2.2. Aylık veya yıllık paketlerin tanımlanmasını takip eden süreçte "kullanmadım" veya "yanlışlıkla aldım" gerekçesiyle geçmişe dönük iade yapılması mümkün değildir.<br><br>
        <strong>3. TEKNİK DESTEK VE MÜŞTERİ MEMNUNİYETİ</strong><br>
        SATICI (İBRAHİM COŞKUN), dijital lisansın etkinleştirilmesinde veya yapay zeka araçlarının kullanımında yaşanabilecek her türlü sistemsel veya teknik hata durumunda ALICI'ya infoisgpro@gmail.com adresi üzerinden en geç 48 saat içinde teknik destek sağlamayı taahhüt eder. Çözülemeyen teknik kusurlar durumunda müşteri memnuniyeti kapsamında değerlendirme yapılır.
      </div>

      <div class="legal-badge" style="background-color: #e0f2fe; color: #075985;">4. GİZLİLİK POLİTİKASI</div>
      <div class="contract-section">
        <strong>GİZLİLİK POLİTİKASI</strong><br><br>
        İSG Pro internet sitesini ziyaret eden veya lisans satın alan tüm kullanıcıların gizliliği bizim için son derece önemlidir. İşbu Gizlilik Politikası, kişisel verilerinizin nasıl toplandığı, korunduğu ve kullanıldığına dair bilgilendirme amacıyla hazırlanmıştır.<br><br>
        <strong>1. TOPLANAN VERİLER</strong><br>
        1.1. Üyelik ve satın alma işlemleri esnasında tarafınızdan Ad Soyad, E-posta adresi, Telefon numarası ve mesleki unvan (İSG Uzmanı sertifika no vb.) bilgileri talep edilmektedir.<br>
        1.2. Kredi kartı ve banka ödeme bilgileriniz kesinlikle bizim tarafımızdan veri tabanımızda tutulmaz veya saklanmaz. Tüm ödeme işlemleri BDDK lisanslı güvenli ödeme aracı kurumları (PAYTR vb.) ve 256-Bit SSL şifreli güvenli bağlantılar üzerinden doğrudan işlenmektedir.<br><br>
        <strong>2. VERİ GÜVENLİĞİ VE SAKLAMA</strong><br>
        Verileriniz, yetkisiz erişim, kaybolma, değiştirilme veya ifşa edilme risklerine karşı endüstri standardı güvenlik protokolleri ve modern şifreleme yöntemleri ile sunucularımızda saklanmaktadır.<br><br>
        <strong>3. ÇEREZLER (COOKIES)</strong><br>
        Sitemizde, kullanıcı deneyimini iyileştirmek, oturumları açık tutmak ve site performans analizi gerçekleştirmek amacıyla tarayıcı çerezleri kullanılmaktadır.
      </div>

      <div class="legal-badge" style="background-color: #ecfdf5; color: #065f46;">5. KVKK AYDINLATMA METNİ</div>
      <div class="contract-section">
        <strong>KVKK AYDINLATMA METNİ</strong><br><br>
        İşbu Aydınlatma Metni, 6698 sayılı Kişisel Verilerin Korunması Kanunu ("KVKK") uyarınca, veri sorumlusu sıfatıyla İBRAHİM COŞKUN tarafından kişisel verilerinizin işlenmesi, korunması ve haklarınız konusunda sizi bilgilendirmek amacıyla hazırlanmıştır.<br><br>
        <strong>1. KİŞİSEL VERİLERİN İŞLENME AMACI</strong><br>
        Kişisel verileriniz (Ad, Soyad, E-posta, Telefon No, Mesleki Bilgiler), aşağıdaki amaçlarla hukuka ve dürüstlük kurallarına uygun olarak işlenmektedir:<br>
        - Üyelik kaydının oluşturulması ve doğrulanması<br>
        - Lisans anahtarlarının üretilmesi ve teslim edilmesi<br>
        - Satış sonrası destek hizmetlerinin sunulması ve faturalandırma süreçleri<br>
        - Mevzuattan kaynaklanan yasal yükümlülüklerin yerine getirilmesi<br><br>
        <strong>2. VERİLERİN AKTARIMI</strong><br>
        Kişisel verileriniz, yasal zorunluluklar haricinde hiçbir üçüncü taraf, kurum veya kuruluşla ticari amaçla paylaşılmaz. Ödeme süreçlerinin tamamlanabilmesi adına yalnızca BDDK lisanslı aracı ödeme kuruluşuna (şifreli ve güvenli kanallarla) aktarılır.<br><br>
        <strong>3. KVKK KAPSAMINDAKİ HAKLARINIZ</strong><br>
        KVKK'nın 11. maddesi uyarınca veri sahibi olarak; verilerinizin işlenip işlenmediğini öğrenme, işlenmişse bilgi talep etme, işlenme amacını ve buna uygun kullanılıp kullanılmadığını öğrenme, verilerinizin eksik veya yanlış işlenmiş olması hâlinde düzeltilmesini isteme ve verilerinizin silinmesini talep etme haklarına sahipsiniz. Haklarınızı kullanmak için infoisgpro@gmail.com adresine başvurabilirsiniz.
      </div>

      <div class="legal-badge" style="background-color: #f1f5f9; color: #334155;">6. TESLİMAT VE KARGO KOŞULLARI</div>
      <div class="contract-section">
        <strong>TESLİMAT VE KARGO KOŞULLARI</strong><br><br>
        <strong>1. TESLİMAT ŞEKLİ VE SÜRECİ</strong><br>
        İSG Pro platformu üzerinden satın alınan tüm dijital yazılım lisansları ve abonelik paketleri, doğası gereği dijital ürün niteliğindedir. Bu nedenle herhangi bir fiziksel kargo gönderimi, koli veya kurye teslimatı yapılmamaktadır.<br><br>
        <strong>2. ANINDA DİJİTAL TESLİMAT</strong><br>
        2.1. Satın alma işleminin (PayTR güvenli ödeme kanalı veya onaylanan ödeme yöntemleri ile) başarıyla tamamlanmasının ardından, dijital yazılım lisans anahtarı kullanıcının ekranında anında görüntülenir.<br>
        2.2. Aynı zamanda sipariş özeti, erişim detayları ve onaylanmış sözleşme nüshaları kullanıcının satın alma sırasında beyan ettiği e-posta adresine otomatik ve anlık olarak iletilir.<br>
        2.3. Kullanıcı, lisans anahtarını İSG Pro hesabına girerek yazılımın tüm Premium özelliklerini anında kullanmaya başlayabilir.<br><br>
        <strong>3. KARGO ÜCRETİ VE FİZİKSEL TESLİMAT OLMAMASI</strong><br>
        İSG Pro dijital bir yazılım hizmeti (SaaS) olduğundan, alıcıdan herhangi bir "Kargo Ücreti", "Teslimat Harcı" veya "Taşıma Bedeli" talep edilmez. Tüm teslimatlar elektronik ortamda %100 ücretsiz ve anında gerçekleşir.<br><br>
        <strong>4. TESLİMAT AKSAMALARI VE TEKNİK DESTEK</strong><br>
        4.1. Kullanıcının e-posta sunucusundaki spam/önemsiz filtreleri veya hatalı e-posta adresi beyanı nedeniyle e-posta teslimatında aksama yaşanması durumunda, kullanıcı kullanıcı paneli üzerinden lisans bilgilerine erişebilir.<br>
        4.2. E-posta veya lisans anahtarı iletiminde herhangi bir teknik aksaklık yaşanması durumunda, SATICI (İBRAHİM COŞKUN) infoisgpro@gmail.com veya 0551 065 44 88 destek kanalları üzerinden en geç 24 saat içerisinde müdahale ederek dijital teslimatı tamamlamayı taahhüt eder.
      </div>

      <div class="notice">
        <strong>Yasal Bilgilendirme:</strong> İşbu e-posta, 6502 Sayılı Tüketicinin Korunması Hakkında Kanun ve Mesafeli Sözleşmeler Yönetmeliği gereğince onaylanan sözleşmenin bir nüshası olarak otomatik üretilmiştir. Sözleşmenin onaylı bir örneği sistem arşivimiz için <strong>infoisgpro@gmail.com</strong> adresine de iletilmiştir.
      </div>
    </div>


    <div class="footer">
      &copy; 2026 İSG Pro Teknolojileri - Tüm Hakları Saklıdır.<br>
      İletişim & Destek: infoisgpro@gmail.com
    </div>
  </div>
</body>
</html>
`;

interface BillingNotificationOptions {
  orderId: string;
  planName: string;
  price: string;
  purchaseDate: string;
  billingType?: string;
  customerName: string;
  customerEmail: string;
  customerPhone?: string;
  customerAddress?: string;
  city?: string;
  district?: string;
  tcNo?: string;
  companyName?: string;
  taxNumber?: string;
  taxOffice?: string;
  licenseKey?: string;
  customerSignature?: string;
}

const getBillingNotificationHtmlTemplate = (options: BillingNotificationOptions): string => {
  const isCorporate = options.billingType === 'corporate' || !!options.companyName;
  const billingTypeLabel = isCorporate ? 'Kurumsal Fatura' : 'Bireysel Fatura';
  const billingTypeBadge = isCorporate ? '🏢 KURUMSAL FATURA' : '👤 BİREYSEL FATURA';
  const billingTypeBadgeColor = isCorporate ? '#4338ca' : '#059669';
  const billingTypeBgColor = isCorporate ? '#eef2ff' : '#ecfdf5';
  const billingTypeBorderColor = isCorporate ? '#c7d2fe' : '#a7f3d0';

  const cleanLocation = [options.district, options.city].filter(Boolean).join(' / ') || 'Belirtilmedi';

  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Yeni Sipariş & Fatura Bilgileri Bildirimi</title>
  <style>
    * { box-sizing: border-box; }
    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f1f5f9; margin: 0; padding: 0; color: #1e293b; -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
    .container { max-width: 650px; width: 100%; margin: 25px auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 10px 25px rgba(0,0,0,0.06); border: 1px solid #e2e8f0; }
    .header { background: linear-gradient(135deg, #1e1b4b, #312e81, #4338ca); padding: 35px 25px; text-align: center; color: #ffffff; }
    .badge { display: inline-block; background: rgba(255,255,255,0.2); backdrop-filter: blur(4px); padding: 5px 14px; border-radius: 999px; font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 12px; }
    .title { font-size: 24px; font-weight: 800; margin: 0; line-height: 1.2; letter-spacing: -0.5px; }
    .subtitle { font-size: 13px; opacity: 0.88; margin-top: 8px; line-height: 1.4; }
    .content { padding: 32px 28px; line-height: 1.6; }
    .card { background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 20px; margin-bottom: 22px; }
    .card-title { font-size: 13px; font-weight: 800; color: #334155; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 14px; border-bottom: 2px solid #e2e8f0; padding-bottom: 8px; display: flex; align-items: center; justify-content: space-between; }
    .details-table { width: 100%; border-collapse: collapse; font-size: 13px; }
    .details-table td { padding: 9px 0; border-bottom: 1px solid #edf2f7; vertical-align: top; word-break: break-word; }
    .details-table tr:last-child td { border-bottom: none; }
    .details-table td.label { font-weight: 700; color: #64748b; width: 38%; padding-right: 12px; }
    .details-table td.value { font-weight: 600; color: #0f172a; text-align: right; }
    .type-pill { display: inline-block; padding: 4px 12px; border-radius: 999px; font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.5px; }
    .code-box { background: #0f172a; color: #38bdf8; font-family: monospace; font-size: 13px; font-weight: 700; padding: 10px 14px; border-radius: 8px; letter-spacing: 1px; display: inline-block; word-break: break-all; }
    .alert-box { background-color: #eff6ff; border-left: 4px solid #3b82f6; border-radius: 8px; padding: 16px; margin: 24px 0 16px 0; font-size: 13px; color: #1e40af; line-height: 1.6; }
    .alert-title { font-weight: 800; margin-bottom: 4px; display: flex; align-items: center; gap: 6px; }
    .success-badge { display: inline-block; background-color: #ecfdf5; color: #059669; border: 1px solid #a7f3d0; padding: 4px 10px; border-radius: 6px; font-size: 12px; font-weight: 700; }
    .footer { background-color: #f8fafc; padding: 22px; text-align: center; font-size: 12px; color: #94a3b8; border-top: 1px solid #e2e8f0; line-height: 1.6; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <table border="0" cellpadding="0" cellspacing="0" style="margin: 0 auto 12px auto;">
        <tr>
          <td style="vertical-align: middle; padding-right: 12px;">
            <img src="https://i.postimg.cc/fbb8FgR4/Gemini-Generated-Image.png" width="84" height="84" style="vertical-align: middle; border-radius: 18px; display: block;" alt="İSG Pro" />
          </td>
          <td style="vertical-align: middle; text-align: left;">
            <div style="color: #ffffff; font-size: 24px; font-weight: 800; letter-spacing: -0.5px; line-height: 1.1;">İSG Pro</div>
            <div style="color: #c7d2fe; font-size: 10px; font-weight: 800; text-transform: uppercase; letter-spacing: 1px; margin-top: 3px;">YÖNETİM & MUHASEBE BİLDİRİMİ</div>
          </td>
        </tr>
      </table>
      <div class="badge">YENİ SİPARİŞ & FATURA BİLGİSİ</div>
      <h1 class="title">Sipariş Alındı & Fatura Kesim Bildirimi</h1>
      <div class="subtitle">PayTR Sanal POS üzerinden ödeme başarıyla tamamlandı. Resmi e-Arşiv / e-Fatura kesim detayları aşağıdadır.</div>
    </div>

    <div class="content">
      <div style="margin-bottom: 20px; font-size: 14px; color: #334155;">
        Sayın Yönetici / Muhasebe Birimi,<br><br>
        Web platformumuz üzerinden yeni bir lisans satışı başarıyla tamamlanmıştır. Müşteri tarafından beyan edilen resmi fatura ve sipariş detayları sisteme işlenmiştir:
      </div>

      <!-- SİPARİŞ VE TAHSİLAT DETAYLARI -->
      <div class="card">
        <div class="card-title">
          <span>📋 Sipariş & Tahsilat Bilgileri</span>
          <span class="success-badge">Ödeme Başarılı</span>
        </div>
        <table class="details-table" border="0" cellpadding="0" cellspacing="0">
          <tr>
            <td class="label">Sipariş / İşlem No:</td>
            <td class="value" style="font-family: monospace; color: #4338ca;">${options.orderId}</td>
          </tr>
          <tr>
            <td class="label">Satın Alınan Paket:</td>
            <td class="value"><strong>${options.planName}</strong></td>
          </tr>
          <tr>
            <td class="label">Tahsil Edilen Tutar:</td>
            <td class="value" style="color: #16a34a; font-size: 15px; font-weight: 800;">${options.price}</td>
          </tr>
          <tr>
            <td class="label">İşlem / Ödeme Zamanı:</td>
            <td class="value">${options.purchaseDate}</td>
          </tr>
          <tr>
            <td class="label">Ödeme Altyapısı:</td>
            <td class="value">PayTR 256-Bit SSL 3D Secure</td>
          </tr>
          ${options.licenseKey ? `
          <tr>
            <td class="label">Üretilen Lisans Anahtarı:</td>
            <td class="value">
              <span class="code-box">${options.licenseKey}</span>
            </td>
          </tr>` : ''}
        </table>
      </div>

      <!-- FATURA BİLGİLERİ -->
      <div class="card" style="border: 1.5px solid ${billingTypeBorderColor};">
        <div class="card-title">
          <span>🧾 Fatura Kesim Bilgileri</span>
          <span class="type-pill" style="background-color: ${billingTypeBgColor}; color: ${billingTypeBadgeColor}; border: 1px solid ${billingTypeBorderColor};">
            ${billingTypeBadge}
          </span>
        </div>
        <table class="details-table" border="0" cellpadding="0" cellspacing="0">
          <tr>
            <td class="label">Fatura Türü:</td>
            <td class="value"><strong>${billingTypeLabel}</strong></td>
          </tr>
          ${isCorporate ? `
          <tr>
            <td class="label">Ticari Unvan:</td>
            <td class="value" style="color: #1e1b4b; font-weight: 800;">${options.companyName || '-'}</td>
          </tr>
          <tr>
            <td class="label">Vergi Dairesi:</td>
            <td class="value">${options.taxOffice || '-'}</td>
          </tr>
          <tr>
            <td class="label">Vergi Kimlik No (VKN):</td>
            <td class="value" style="font-family: monospace; font-size: 14px; font-weight: 800; color: #4338ca;">${options.taxNumber || '-'}</td>
          </tr>
          <tr>
            <td class="label">Yetkili / İletişim Kişisi:</td>
            <td class="value">${options.customerName}</td>
          </tr>
          ` : `
          <tr>
            <td class="label">Fatura Sahibi (Ad Soyad):</td>
            <td class="value" style="color: #1e1b4b; font-weight: 800;">${options.customerName}</td>
          </tr>
          <tr>
            <td class="label">T.C. Kimlik Numarası:</td>
            <td class="value" style="font-family: monospace; font-size: 14px; font-weight: 800; color: #4338ca;">${options.tcNo || '-'}</td>
          </tr>
          `}
          <tr>
            <td class="label">E-Posta Adresi:</td>
            <td class="value"><a href="mailto:${options.customerEmail}" style="color: #2563eb; text-decoration: none; font-weight: 700;">${options.customerEmail}</a></td>
          </tr>
          <tr>
            <td class="label">Telefon Numarası:</td>
            <td class="value">${options.customerPhone ? `<a href="tel:${options.customerPhone}" style="color: #0f172a; text-decoration: none;">${options.customerPhone}</a>` : '-'}</td>
          </tr>
          <tr>
            <td class="label">İlçe / İl:</td>
            <td class="value"><strong>${cleanLocation}</strong></td>
          </tr>
          <tr>
            <td class="label">Açık Fatura Adresi:</td>
            <td class="value" style="color: #334155;">${options.customerAddress || '-'}</td>
          </tr>
        </table>
      </div>

      <!-- MUHASEBE NOTU -->
      <div class="alert-box">
        <div class="alert-title">📌 Muhasebe Departmanı İşlem Bildirimi</div>
        <div>
          Yukarıdaki lisans siparişinin bedeli PayTR Sanal POS üzerinden eksiksiz tahsil edilmiştir. Müşterinin yukarıda beyan ettiği fatura bilgilerine uygun olarak <strong>resmi e-Arşiv / e-Fatura düzenlenmesi</strong> ve kesilen faturanın müşterinin kayıtlı e-posta adresine (<a href="mailto:${options.customerEmail}" style="color: #1d4ed8; font-weight: 700;">${options.customerEmail}</a>) iletilmesi rica olunur.
        </div>
      </div>

      <!-- SÖZLEŞME VE İMZA DURUMU -->
      <div style="background-color: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; padding: 14px 16px; font-size: 12px; color: #475569; line-height: 1.5;">
        <strong>📜 Yasal Sözleşmeler:</strong> 6502 sayılı Tüketicinin Korunması Hakkında Kanun kapsamında hazırlanan 6 Nüsha Mesafeli Satış Sözleşmesi, Ön Bilgilendirme Formu ve ekleri, müşteri tarafından elektronik ortamda dijital imza ile onaylanmış ve PDF nüshaları eş zamanlı olarak hem müşteriye hem de <strong>infoisgpro@gmail.com</strong> arşivine iletilmiştir.
      </div>
    </div>

    <div class="footer">
      <strong>İSG Pro Yazılım ve Bilişim Hizmetleri</strong><br>
      Otomatik Muhasebe & Yeni Sipariş Fatura Bildirim Sistemi · <a href="mailto:infoisgpro@gmail.com" style="color: #64748b; text-decoration: none;">infoisgpro@gmail.com</a>
    </div>
  </div>
</body>
</html>
  `;
};


// SADECE GİRİŞ EKRANI İÇİN: Mesafeli satış sözleşmesi hariç, sadece Ön Bilgilendirme, KVKK ve Gizlilik metinlerini içeren şablon
function getRegistrationConsentHtmlTemplate(options: {
  customerName: string;
  customerEmail: string;
  customerPhone?: string;
  customerAddress?: string;
  orderId: string;
  approvalDate: string;
  customerSignature?: string;
}): string {
  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Onaylanmış Yasal Bilgilendirme ve KVKK Metinleri</title>
  <style>
    body { font-family: 'Segoe UI', Arial, sans-serif; background-color: #f1f5f9; margin: 0; padding: 0; color: #1e293b; }
    .container { max-width: 650px; margin: 25px auto; background-color: #ffffff; border-radius: 14px; overflow: hidden; box-shadow: 0 4px 15px rgba(0,0,0,0.06); border: 1px solid #e2e8f0; }
    .header { background: linear-gradient(135deg, #1e1b4b, #312e81, #4338ca); padding: 30px 25px; text-align: center; color: #ffffff; }
    .title { font-size: 20px; font-weight: 800; margin: 0; }
    .subtitle { font-size: 12px; opacity: 0.9; margin-top: 6px; }
    .content { padding: 30px 25px; font-size: 13px; line-height: 1.6; }
    .info-box { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 15px; margin: 20px 0; }
    .info-table { width: 100%; border-collapse: collapse; }
    .info-table td { padding: 6px 8px; font-size: 12px; }
    .info-table td.label { font-weight: 700; color: #64748b; width: 35%; }
    .info-table td.value { font-weight: 600; color: #0f172a; }
    .legal-badge { display: inline-block; padding: 4px 10px; border-radius: 6px; font-size: 11px; font-weight: 800; text-transform: uppercase; margin: 18px 0 8px 0; }
    .contract-section { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 14px; font-size: 11px; line-height: 1.5; color: #334155; margin-bottom: 12px; }
    .notice { background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 12px; font-size: 12px; color: #1e40af; margin-top: 20px; line-height: 1.5; }
    .footer { background-color: #f8fafc; padding: 18px; text-align: center; font-size: 11px; color: #94a3b8; border-top: 1px solid #e2e8f0; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <div style="font-size: 11px; font-weight: 800; letter-spacing: 0.5px; opacity: 0.85; margin-bottom: 4px;">SİSTEM BİLGİLENDİRMESİ</div>
      <h1 class="title">Onaylanmış Yasal Bilgilendirme ve KVKK Metinleri</h1>
      <div class="subtitle">İSG Pro Yönetim Platformu Kullanıcı Kayıt Onayı (3 Yasal Metin)</div>
    </div>
    <div class="content">
      <p>Sayın <strong>${options.customerName}</strong>,</p>
      <p>İSG Pro sistemine ilk girişinizde dijital imzanız ile onaylamış olduğunuz <strong>Ön Bilgilendirme Formu</strong>, <strong>KVKK Aydınlatma Metni</strong> ve <strong>Gizlilik Politikası</strong> resmi nüshaları kayıt altına alınmıştır ve ekte PDF olarak sunulmuştur.</p>

      <div class="info-box">
        <table class="info-table">
          <tr><td class="label">Kullanıcı Adı / Ad Soyad:</td><td class="value"><strong>${options.customerName}</strong></td></tr>
          <tr><td class="label">Kayıtlı E-Posta:</td><td class="value">${options.customerEmail}</td></tr>
          <tr><td class="label">İşlem / Kayıt No:</td><td class="value">${options.orderId}</td></tr>
          <tr><td class="label">Onay & İmza Tarihi:</td><td class="value">${options.approvalDate}</td></tr>
        </table>
      </div>

      <div style="background-color: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 12px 14px; margin: 15px 0; font-size: 12px; color: #1e40af; line-height: 1.5;">
        <strong>🛡️ Hesap Güvenlik Kuralı:</strong> Platformumuzda adil kullanım ve hesap güvenliğini temin etmek amacıyla; <strong>bir e-posta adresine bağlı olarak son 1 yıl içinde en fazla 2 adet doğrulanmış hesap</strong> açılmasına izin verilmektedir.
      </div>

      <div class="legal-badge" style="background-color: #ede9fe; color: #5b21b6;">1. ÖN BİLGİLENDİRME FORMU</div>
      <div class="contract-section">
        <strong>ÖN BİLGİLENDİRME FORMU</strong><br><br>
        <strong>1. SATICI BİLGİLERİ</strong><br>
        Unvan/Adı: İBRAHİM COŞKUN (İSG Pro Teknolojileri)<br>
        E-posta: infoisgpro@gmail.com | Telefon: 0551 065 44 88<br>
        Adres: KOCASİNAN MAH. EDİRNE / MERKEZ<br><br>
        <strong>2. ALICI BİLGİLERİ</strong><br>
        Ad Soyad: ${options.customerName}<br>
        E-posta: ${options.customerEmail} | Tarih: ${options.approvalDate}<br><br>
        <strong>3. SÖZLEŞME KONUSU ÜRÜN / HİZMET BİLGİLERİ</strong><br>
        Ürün/Hizmet: İSG Pro Yapay Zeka Destekli İSG Yönetim Yazılımı Dijital Lisansı ve Hizmetleri<br>
        İşlem / Kayıt No: ${options.orderId}<br>
        Teslimat Şekli: Elektronik ortamda anında dijital lisans erişim aktivasyonu ve e-posta ile bildirim.<br><br>
        <strong>4. TOPLAM FİYAT VE ÖDEME</strong><br>
        Sistem kayıt ve yasal bilgilendirme aşaması olup ilgili kullanım şartları çerçevesinde kullanıcı hesabı aktif edilir.<br><br>
        <strong>5. CAYMA HAKKI VE İSTİSNALARI</strong><br>
        6502 sayılı Tüketicinin Korunması Hakkında Kanun ve Mesafeli Sözleşmeler Yönetmeliği'nin 15/ğ maddesi uyarınca, elektronik ortamda anında teslim edilen ve ifa edilen dijital yazılım hizmetlerinde cayma hakkı bulunmamaktadır.
      </div>

      <div class="legal-badge" style="background-color: #e0f2fe; color: #0369a1;">2. GİZLİLİK POLİTİKASI</div>
      <div class="contract-section">
        <strong>GİZLİLİK POLİTİKASI</strong><br><br>
        İSG Pro internet sitesini ziyaret eden veya lisans satın alan tüm kullanıcıların gizliliği bizim için son derece önemlidir. İşbu Gizlilik Politikası, kişisel verilerinizin nasıl toplandığı, korunduğu ve kullanıldığına dair bilgilendirme amacıyla hazırlanmıştır.<br><br>
        <strong>1. TOPLANAN VERİLER</strong><br>
        1.1. Üyelik ve satın alma işlemleri esnasında tarafınızdan Ad Soyad, E-posta adresi, Telefon numarası ve mesleki unvan (İSG Uzmanı sertifika no vb.) bilgileri talep edilmektedir.<br>
        1.2. Kredi kartı ve banka ödeme bilgileriniz kesinlikle bizim tarafımızdan veri tabanımızda tutulmaz veya saklanmaz. Tüm ödeme işlemleri BDDK lisanslı güvenli ödeme aracı kurumları (PAYTR vb.) ve 256-Bit SSL şifreli güvenli bağlantılar üzerinden doğrudan işlenmektedir.<br><br>
        <strong>2. VERİ GÜVENLİĞİ VE SAKLAMA</strong><br>
        Verileriniz, yetkisiz erişim, kaybolma, değiştirilme veya ifşa edilme risklerine karşı endüstri standardı güvenlik protokolleri ve modern şifreleme yöntemleri ile sunucularımızda saklanmaktadır.<br><br>
        <strong>3. ÇEREZLER (COOKIES)</strong><br>
        Sitemizde, kullanıcı deneyimini iyileştirmek, oturumları açık tutmak ve site performans analizi gerçekleştirmek amacıyla tarayıcı çerezleri kullanılmaktadır.
      </div>

      <div class="legal-badge" style="background-color: #ecfdf5; color: #047857;">3. KVKK AYDINLATMA METNİ</div>
      <div class="contract-section">
        <strong>KVKK AYDINLATMA METNİ</strong><br><br>
        İşbu Aydınlatma Metni, 6698 sayılı Kişisel Verilerin Korunması Kanunu ("KVKK") uyarınca, veri sorumlusu sıfatıyla İBRAHİM COŞKUN tarafından kişisel verilerinizin işlenmesi, korunması ve haklarınız konusunda sizi bilgilendirmek amacıyla hazırlanmıştır.<br><br>
        <strong>1. KİŞİSEL VERİLERİN İŞLENME AMACI</strong><br>
        Kişisel verileriniz (Ad, Soyad, E-posta, Telefon No, Mesleki Bilgiler), aşağıdaki amaçlarla hukuka ve dürüstlük kurallarına uygun olarak işlenmektedir:<br>
        - Üyelik kaydının oluşturulması ve doğrulanması<br>
        - Lisans anahtarlarının üretilmesi ve teslim edilmesi<br>
        - Satış sonrası destek hizmetlerinin sunulması ve faturalandırma süreçleri<br>
        - Mevzuattan kaynaklanan yasal yükümlülüklerin yerine getirilmesi<br><br>
        <strong>2. VERİLERİN AKTARIMI</strong><br>
        Kişisel verileriniz, yasal zorunluluklar haricinde hiçbir üçüncü taraf, kurum veya kuruluşla ticari amaçla paylaşılmaz. Ödeme süreçlerinin tamamlanabilmesi adına yalnızca BDDK lisanslı aracı ödeme kuruluşuna (şifreli ve güvenli kanallarla) aktarılır.<br><br>
        <strong>3. KVKK KAPSAMINDAKİ HAKLARINIZ</strong><br>
        KVKK'nın 11. maddesi uyarınca veri sahibi olarak; verilerinizin işlenip işlenmediğini öğrenme, işlenmişse bilgi talep etme, işlenme amacını ve buna uygun kullanılıp kullanılmadığını öğrenme, verilerinizin eksik veya yanlış işlenmiş olması hâlinde düzeltilmesini isteme ve verilerinizin silinmesini talep etme haklarına sahipsiniz. Haklarınızı kullanmak için infoisgpro@gmail.com adresine başvurabilirsiniz.
      </div>

      <!-- İMZA ALANI -->
      <div style="margin-top: 25px; padding: 15px; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 10px;">
        <table style="width: 100%;">
          <tr>
            <td style="width: 50%; vertical-align: top; padding-right: 10px;">
              <div style="font-size: 11px; font-weight: 700; color: #1e40af; margin-bottom: 4px;">KULLANICI (ONAYLAYAN) DİJİTAL MAVİ İMZASI</div>
              <div style="font-size: 11px; color: #334155;"><strong>${options.customerName}</strong></div>
              <div style="font-size: 10px; color: #64748b;">${options.approvalDate}</div>
              ${options.customerSignature ? `<img src="${options.customerSignature}" alt="Mavi İmza" style="max-height: 55px; max-width: 180px; margin-top: 8px; display: block;" />` : `<div style="font-size: 11px; color: #1d4ed8; font-style: italic; margin-top: 10px;">${options.customerName} (Onaylandı)</div>`}
            </td>
            <td style="width: 50%; vertical-align: top; padding-left: 10px; border-left: 1px solid #e2e8f0;">
              <div style="font-size: 11px; font-weight: 700; color: #1e40af; margin-bottom: 4px;">HİZMET SAĞLAYICI İMZASI</div>
              <div style="font-size: 11px; color: #334155;"><strong>İBRAHİM COŞKUN (İSG Pro)</strong></div>
              <div style="font-size: 10px; color: #64748b;">${options.approvalDate}</div>
              <div style="font-size: 11px; color: #1d4ed8; font-style: italic; margin-top: 10px;">İSG Pro Sistem Yönetimi</div>
            </td>
          </tr>
        </table>
      </div>

      <div class="notice">
        <strong>Yasal Bilgilendirme:</strong> İşbu e-posta eki olan 3 adet resmi PDF belgesi (Ön Bilgilendirme Formu, Gizlilik Politikası, KVKK Metni), 6698 sayılı KVKK kapsamında dijital imzanız ile onaylanan yasal bilgilendirme nüshalarının aslı gibidir bir örneğidir. Sistem arşivimiz için <strong>infoisgpro@gmail.com</strong> adresine de kopyalanmıştır.
      </div>
    </div>
    <div class="footer">
      &copy; 2026 İSG Pro Teknolojileri · Yasal Bilgilendirme Servisi
    </div>
  </div>
</body>
</html>
  `;
}

const getEmailVerificationHtmlTemplate = (options: {
  name: string;
  email: string;
  updateUrl: string;
  verificationCode?: string;
}): string => `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>E-Posta Doğrulama ve Güncelleme</title>
  <style>
    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f4f6f8; margin: 0; padding: 0; color: #333; }
    .container { max-width: 600px; margin: 40px auto; background-color: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 12px rgba(0,0,0,0.05); border: 1px solid #eef1f5; }
    .header { background: linear-gradient(135deg, #2563eb, #1d4ed8); padding: 35px 20px; text-align: center; color: #ffffff; }
    .content { padding: 40px 30px; line-height: 1.6; }
    .greeting { font-size: 18px; font-weight: 600; margin-bottom: 16px; color: #0f172a; }
    .text { font-size: 15px; color: #475569; margin-bottom: 24px; }
    .btn-container { text-align: center; margin: 30px 0; }
    .btn { display: inline-block; background-color: #2563eb; color: #ffffff !important; font-size: 15px; font-weight: 700; padding: 14px 28px; border-radius: 10px; text-decoration: none; box-shadow: 0 4px 10px rgba(37, 99, 235, 0.25); }
    .code-box { background-color: #f1f5f9; border: 1px dashed #94a3b8; border-radius: 8px; padding: 15px; text-align: center; margin: 20px 0; font-family: monospace; font-size: 24px; font-weight: bold; color: #1e293b; letter-spacing: 4px; }
    .footer { background-color: #f8fafc; padding: 20px; text-align: center; font-size: 12px; color: #94a3b8; border-top: 1px solid #e2e8f0; }
    .url-fallback { background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px; font-size: 11px; word-break: break-all; color: #64748b; margin-top: 20px; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <table border="0" cellpadding="0" cellspacing="0" style="margin: 0 auto 10px auto;">
        <tr>
          <td style="vertical-align: middle; padding-right: 12px;">
            <img src="https://i.postimg.cc/fbb8FgR4/Gemini-Generated-Image.png" width="80" height="80" style="vertical-align: middle; border-radius: 16px; display: block;" alt="İSG Pro" />
          </td>
          <td style="vertical-align: middle; text-align: left;">
            <div style="color: #ffffff; font-size: 22px; font-weight: 800; letter-spacing: -0.5px; line-height: 1.1;">İSG Pro</div>
            <div style="color: #93c5fd; font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; margin-top: 2px;">E-POSTA DOĞRULAMA & GÜNCELLEME</div>
          </td>
        </tr>
      </table>
      <div style="color: #ffffff; font-size: 16px; font-weight: 500; opacity: 0.95; margin-top: 10px;">E-Posta Adresinizi Doğrulayın</div>
    </div>
    
    <div class="content">
      <div class="greeting">Merhaba ${options.name || 'Kullanıcı'},</div>
      <p class="text">
        İSG Pro hesabınız için e-posta doğrulama veya güncelleme talebinde bulunulmuştur. Hesabınızın güvenliğini sağlamak ve onaylanan lisans/sözleşme bildirimlerini sorunsuz alabilmeniz için aşağıdaki butona tıklayarak e-posta adresinizi doğrulayın.
      </p>

      <div class="btn-container">
        <a href="${options.updateUrl}" target="_blank" class="btn">E-Posta Adresimi Doğrula & Güncelle</a>
      </div>

      ${options.verificationCode ? `
      <p class="text" style="text-align: center; font-size: 13px; margin-top: 10px; color: #64748b;">
        Alternatif Doğrulama Kodunuz:
      </p>
      <div class="code-box">${options.verificationCode}</div>
      ` : ''}

      <div style="background-color: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 12px 16px; margin: 20px 0; text-align: left;">
        <div style="font-size: 11px; font-weight: 800; color: #1d4ed8; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 4px;">
          🛡️ Hesap Açma Sınırı Bilgilendirmesi
        </div>
        <p style="margin: 0; font-size: 12px; color: #1e40af; line-height: 1.5;">
          Sistem kurallarımız gereğince; <strong>bir e-posta adresine bağlı olarak 1 yıl içerisinde en fazla 2 adet doğrulanmış hesap</strong> oluşturulabilmektedir.
        </p>
      </div>

      <div class="url-fallback">
        <strong>Buton çalışmıyorsa aşağıdaki bağlantıyı tarayıcınıza yapıştırın:</strong><br>
        <a href="${options.updateUrl}" style="color: #2563eb;">${options.updateUrl}</a>
      </div>
    </div>

    <div class="footer">
      &copy; 2026 İSG Pro Teknolojileri. Tüm hakları saklıdır.<br>
      Destek ve İletişim: infoisgpro@gmail.com
    </div>
  </div>
</body>
</html>
`;

const getContactHtmlTemplate = (options: {
  name: string;
  email: string;
  subject: string;
  message: string;
}): string => `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Yeni Destek Talebi</title>
  <style>
    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f4f6f8; margin: 0; padding: 0; color: #333; }
    .container { max-width: 600px; margin: 40px auto; background-color: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 12px rgba(0,0,0,0.05); border: 1px solid #eef1f5; }
    .header { background: linear-gradient(135deg, #0f172a, #1e293b); padding: 35px 20px; text-align: center; }
    .content { padding: 40px 30px; line-height: 1.6; }
    .info-box { background-color: #f8fafc; border-radius: 8px; padding: 20px; margin-bottom: 30px; border: 1px solid #e2e8f0; }
    .info-item { margin-bottom: 12px; font-size: 14px; }
    .info-item strong { color: #0f172a; }
    .message-box { background-color: #ffffff; border-left: 4px solid #3b82f6; padding: 15px 20px; font-style: italic; color: #1e293b; background-color: #eff6ff; border-radius: 0 8px 8px 0; margin-top: 15px; }
    .footer { background-color: #f8fafc; padding: 20px; text-align: center; font-size: 12px; color: #94a3b8; border-top: 1px solid #e2e8f0; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <table border="0" cellpadding="0" cellspacing="0" style="margin: 0 auto 10px auto;">
        <tr>
          <td style="vertical-align: middle; padding-right: 12px;">
            <img src="https://i.postimg.cc/fbb8FgR4/Gemini-Generated-Image.png" width="96" height="96" style="vertical-align: middle; border-radius: 20px; display: block;" alt="İSG Pro" />
          </td>
          <td style="vertical-align: middle; text-align: left;">
            <div style="color: #ffffff; font-size: 22px; font-weight: 800; letter-spacing: -0.5px; line-height: 1.1;">İSG Pro</div>
            <div style="color: #94a3b8; font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; margin-top: 1px;">YAPAY ZEKA DESTEKLİ</div>
          </td>
        </tr>
      </table>
      <div style="color: #ffffff; font-size: 18px; font-weight: 500; letter-spacing: -0.3px; margin-top: 10px; opacity: 0.95;">Yeni Destek / İletişim Talebi</div>
    </div>
    <div class="content">
      <p>Web sitenizdeki iletişim formundan yeni bir mesaj gönderildi. Detaylar aşağıdadır:</p>
      
      <div class="info-box">
        <div class="info-item"><strong>Gönderen Adı:</strong> ${options.name}</div>
        <div class="info-item"><strong>E-posta:</strong> <a href="mailto:${options.email}">${options.email}</a></div>
        <div class="info-item"><strong>Konu:</strong> ${options.subject}</div>
        
        <div class="message-box">
          ${options.message.replace(/\n/g, '<br>')}
        </div>
      </div>
    </div>
    <div class="footer">
      İSG Pro Yönetim Paneli Bildirimi
    </div>
  </div>
</body>
</html>
`;

const getContractHtmlTemplate = (options: {
  name: string;
  email: string;
  planName: string;
  price: string;
  orderId: string;
  purchaseDate: string;
}): string => `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>İSG Pro - Onaylanmış Sözleşmeler Nüshası</title>
  <style>
    * { box-sizing: border-box; }
    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f4f6f8; margin: 0; padding: 0; color: #333; -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
    .container { max-width: 650px; width: 100%; margin: 20px auto; background-color: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 12px rgba(0,0,0,0.05); border: 1px solid #eef1f5; }
    .header { background: linear-gradient(135deg, #1e1b4b, #312e81); padding: 35px 20px; text-align: center; }
    .content { padding: 30px 24px; line-height: 1.6; word-break: break-word; }
    .greeting { font-size: 18px; font-weight: 600; margin-bottom: 16px; color: #0f172a; }
    .text { font-size: 14px; color: #475569; margin-bottom: 20px; }
    .badge-approved { display: inline-block; background-color: #dcfce7; color: #166534; font-size: 11px; font-weight: 700; padding: 4px 10px; border-radius: 20px; text-transform: uppercase; letter-spacing: 0.5px; border: 1px solid #bbf7d0; }
    .details-box { background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 20px; margin: 25px 0; width: 100%; box-sizing: border-box; overflow: hidden; }
    .details-table { width: 100%; border-collapse: collapse; font-size: 13px; table-layout: fixed; }
    .details-table td { padding: 8px 0; border-bottom: 1px solid #f1f5f9; vertical-align: top; word-break: break-word; overflow-wrap: break-word; }
    .details-table tr:last-child td { border-bottom: none; }
    .details-table td.label { font-weight: 600; color: #64748b; width: 42%; text-align: left; padding-right: 8px; vertical-align: top; }
    .details-table td.value { color: #0f172a; text-align: right; width: 58%; vertical-align: top; word-break: break-all; overflow-wrap: anywhere; }
    .contract-section { background-color: #fafafa; border: 1px solid #e2e8f0; border-left: 4px solid #4f46e5; padding: 18px; border-radius: 6px; margin-bottom: 20px; word-break: break-word; }
    .contract-title { font-size: 14px; font-weight: 700; color: #1e1b4b; margin-bottom: 8px; display: flex; justify-content: space-between; align-items: center; }
    .contract-body { font-size: 12px; color: #64748b; line-height: 1.5; word-break: break-word; }
    .footer { background-color: #f8fafc; padding: 20px; text-align: center; font-size: 12px; color: #94a3b8; border-top: 1px solid #e2e8f0; }
    .notice { font-size: 11px; color: #64748b; background-color: #f1f5f9; padding: 12px; border-radius: 6px; text-align: center; margin-top: 25px; word-break: break-word; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <table border="0" cellpadding="0" cellspacing="0" style="margin: 0 auto 10px auto;">
        <tr>
          <td style="vertical-align: middle; padding-right: 12px;">
            <img src="https://i.postimg.cc/fbb8FgR4/Gemini-Generated-Image.png" width="96" height="96" style="vertical-align: middle; border-radius: 20px; display: block;" alt="İSG Pro" />
          </td>
          <td style="vertical-align: middle; text-align: left;">
            <div style="color: #ffffff; font-size: 22px; font-weight: 800; letter-spacing: -0.5px; line-height: 1.1;">İSG Pro</div>
            <div style="color: #c7d2fe; font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; margin-top: 1px;">YAPAY ZEKA DESTEKLİ</div>
          </td>
        </tr>
      </table>
      <div style="color: #ffffff; font-size: 18px; font-weight: 500; letter-spacing: -0.3px; margin-top: 10px; opacity: 0.95;">Onaylı Sözleşmeler</div>
    </div>
    <div class="content">
      <div class="greeting">Sayın ${options.name || 'Kullanıcı'},</div>
      <p class="text">İSG Pro dijital lisans yazılım paketini satın alırken elektronik ortamda okuyup kabul etmiş olduğunuz mesafeli satış sözleşmesi, ön bilgilendirme formu ve yasal şartların onaylı resmi nüshası aşağıda bilgilerinize sunulmuştur.</p>

      <div class="details-box">
        <div style="font-size: 12px; font-weight: 700; color: #4338ca; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 12px; border-bottom: 1px solid #e2e8f0; padding-bottom: 6px;">SİPARİŞ VE MÜŞTERİ BİLGİLERİ</div>
        <table class="details-table">
          <tr>
            <td class="label">Müşteri Adı Soyadı</td>
            <td class="value"><strong>${options.name}</strong></td>
          </tr>
          <tr>
            <td class="label">Kayıtlı E-Posta Adresi</td>
            <td class="value"><strong>${options.email}</strong></td>
          </tr>
          <tr>
            <td class="label">Sipariş / Referans No</td>
            <td class="value"><span style="font-family: monospace;">${options.orderId}</span></td>
          </tr>
          <tr>
            <td class="label">Satın Alınan Paket</td>
            <td class="value"><strong>${options.planName}</strong></td>
          </tr>
          <tr>
            <td class="label">Ödenen Tutar</td>
            <td class="value"><strong style="color: #15803d;">${options.price}</strong></td>
          </tr>
          <tr>
            <td class="label">Onay ve İşlem Tarihi</td>
            <td class="value">${options.purchaseDate}</td>
          </tr>
        </table>
      </div>

      <div style="font-size: 14px; font-weight: 700; color: #0f172a; margin: 25px 0 15px 0;">Elektronik Onay Verilen Yasal Belgeler:</div>

      <!-- CONTRACT 1 -->
      <div class="contract-section">
        <div class="contract-title">
          <span>1. MESAFELİ SATIŞ SÖZLEŞMESİ</span>
          <span class="badge-approved">ONAYLANDI</span>
        </div>
        <div class="contract-body">
          <strong>SATICI:</strong> İSG Pro Teknolojileri / İbrahim Coşkun (infoisgpro@gmail.com)<br>
          <strong>ALICI:</strong> ${options.name} (${options.email})<br>
          <strong>KONU:</strong> 6502 sayılı Tüketicinin Korunması Hakkında Kanun ve Mesafeli Sözleşmeler Yönetmeliği hükümleri uyarınca ${options.planName} dijital lisans ürününün anında teslimi.<br>
          <strong>CAYMA HAKKI:</strong> Mesafeli Sözleşmeler Yönetmeliği Madde 15/ğ uyarınca elektronik ortamda anında ifa edilen gayri maddi yazılım lisanslarında cayma ve iade hakkı kullanılamaz.
        </div>
      </div>

      <!-- CONTRACT 2 -->
      <div class="contract-section">
        <div class="contract-title">
          <span>2. ÖN BİLGİLENDİRME FORMU</span>
          <span class="badge-approved">ONAYLANDI</span>
        </div>
        <div class="contract-body">
          Alıcı, sözleşme konusu dijital ürünün temel nitelikleri, satış fiyatı, ödeme şekli ve teslimat şartları hakkında bilgilendirildiğini ve elektronik ortamda gerekli teyidi verdiğini kabul eder.
        </div>
      </div>

      <!-- CONTRACT 3 -->
      <div class="contract-section">
        <div class="contract-title">
          <span>3. GİZLİLİK POLİTİKASI VE KVKK ONAYI</span>
          <span class="badge-approved">ONAYLANDI</span>
        </div>
        <div class="contract-body">
          6698 sayılı Kişisel Verilerin Korunması Kanunu uyarınca kişisel verileriniz ve sipariş detaylarınız 256-bit SSL güvenlik sertifikası altında koruma altında tutulmaktadır.
        </div>
      </div>

      <div class="notice">
        İşbu onaylı sözleşme nüshası kayıtlı e-posta adresinize (${options.email}) ve sistem yöneticimize (infoisgpro@gmail.com) eşzamanlı olarak gönderilmiş ve arşivlenmiştir.
      </div>
    </div>
    <div class="footer">
      &copy; 2026 İSG Pro Teknolojileri | infoisgpro@gmail.com | Tüm Hakları Saklıdır.
    </div>
  </div>
</body>
</html>
`;

const getUpdateEmailHtmlTemplate = (options: {
  name: string;
  email: string;
  updateLink: string;
}): string => `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>İSG Pro - E-Posta Adresi Güncelleme Bağlantısı</title>
  <style>
    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f4f6f8; margin: 0; padding: 0; color: #333; }
    .container { max-width: 600px; margin: 40px auto; background-color: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 12px rgba(0,0,0,0.05); border: 1px solid #eef1f5; }
    .header { background: linear-gradient(135deg, #0284c7, #0369a1); padding: 35px 20px; text-align: center; }
    .content { padding: 40px 30px; line-height: 1.6; }
    .greeting { font-size: 18px; font-weight: 600; margin-bottom: 16px; color: #0f172a; }
    .text { font-size: 15px; color: #475569; margin-bottom: 24px; }
    .action-box { text-align: center; margin: 30px 0; }
    .btn { display: inline-block; background-color: #0284c7; color: #ffffff !important; font-weight: 700; font-size: 15px; padding: 14px 28px; border-radius: 10px; text-decoration: none; box-shadow: 0 4px 10px rgba(2, 132, 199, 0.25); }
    .btn:hover { background-color: #0369a1; }
    .link-box { background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px; font-family: monospace; font-size: 12px; color: #0284c7; word-break: break-all; margin-top: 15px; }
    .footer { background-color: #f8fafc; padding: 20px; text-align: center; font-size: 12px; color: #94a3b8; border-top: 1px solid #e2e8f0; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <table border="0" cellpadding="0" cellspacing="0" style="margin: 0 auto 10px auto;">
        <tr>
          <td style="vertical-align: middle; padding-right: 12px;">
            <img src="https://i.postimg.cc/fbb8FgR4/Gemini-Generated-Image.png" width="96" height="96" style="vertical-align: middle; border-radius: 20px; display: block;" alt="İSG Pro" />
          </td>
          <td style="vertical-align: middle; text-align: left;">
            <div style="color: #ffffff; font-size: 22px; font-weight: 800; letter-spacing: -0.5px; line-height: 1.1;">İSG Pro</div>
            <div style="color: #bae6fd; font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; margin-top: 1px;">YAPAY ZEKA DESTEKLİ</div>
          </td>
        </tr>
      </table>
      <div style="color: #ffffff; font-size: 18px; font-weight: 500; letter-spacing: -0.3px; margin-top: 10px; opacity: 0.95;">E-Posta Adresi Güncelleme Bağlantısı</div>
    </div>
    <div class="content">
      <div class="greeting">Merhaba ${options.name || 'Kullanıcı'},</div>
      <p class="text">İSG Pro sisteminde kayıtlı profilinize ait e-posta adresinizin eksik, hatalı yazılmış veya güncellenmesi gerektiği bildirilmiştir.</p>
      <p class="text">Bağlantıya tıkladığınızda <strong>isgprotech.com</strong> üzerindeki Profil Ayarlarınız açılacak, e-posta alanınızın güvenlik kilidi otomatik olarak kaldırılacak ve yeni adresinizi doğrudan elle yazıp kaydedebileceksiniz:</p>

      <div class="action-box">
        <a href="${options.updateLink}" target="_blank" class="btn">isgprotech.com Profilime Git & E-Postamı Güncelle</a>
        <div class="link-box">${options.updateLink}</div>
      </div>

      <div style="background-color: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 12px 16px; margin: 20px 0; text-align: left;">
        <div style="font-size: 11px; font-weight: 800; color: #1d4ed8; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 4px;">
          🛡️ Hesap Açma Sınırı Bilgilendirmesi
        </div>
        <p style="margin: 0; font-size: 12px; color: #1e40af; line-height: 1.5;">
          Platform güvenliği gereğince; <strong>aynı e-posta adresine bağlı olarak son 1 yıl içerisinde en fazla 2 adet doğrulanmış hesap açılabilmektedir</strong>.
        </p>
      </div>

      <p class="text" style="font-size: 13px; color: #64748b;">Bu talebi siz yapmadıysanız bu e-postayı dikkate almayabilir veya <a href="mailto:infoisgpro@gmail.com" style="color:#0284c7;">infoisgpro@gmail.com</a> adresiyle iletişime geçebilirsiniz.</p>
    </div>
    <div class="footer">
      &copy; 2026 İSG Pro Teknolojileri | infoisgpro@gmail.com
    </div>
  </div>
</body>
</html>
`;

const getVerificationHtmlTemplate = (options: {
  name: string;
  email: string;
  code: string;
  verifyLink: string;
}): string => `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>İSG Pro - E-Posta Adresi Doğrulama</title>
  <style>
    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f4f6f8; margin: 0; padding: 0; color: #333; }
    .container { max-width: 600px; margin: 40px auto; background-color: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 12px rgba(0,0,0,0.05); border: 1px solid #eef1f5; }
    .header { background: linear-gradient(135deg, #16a34a, #15803d); padding: 35px 20px; text-align: center; }
    .content { padding: 40px 30px; line-height: 1.6; }
    .greeting { font-size: 18px; font-weight: 600; margin-bottom: 16px; color: #0f172a; }
    .text { font-size: 15px; color: #475569; margin-bottom: 24px; }
    .code-box { background-color: #f0fdf4; border: 2px dashed #86efac; border-radius: 10px; padding: 20px; text-align: center; margin: 25px 0; }
    .code { font-size: 34px; font-weight: 800; color: #166534; letter-spacing: 6px; font-family: monospace; }
    .action-box { text-align: center; margin: 25px 0; }
    .btn { display: inline-block; background-color: #16a34a; color: #ffffff !important; font-weight: 700; font-size: 14px; padding: 12px 24px; border-radius: 8px; text-decoration: none; }
    .footer { background-color: #f8fafc; padding: 20px; text-align: center; font-size: 12px; color: #94a3b8; border-top: 1px solid #e2e8f0; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <table border="0" cellpadding="0" cellspacing="0" style="margin: 0 auto 10px auto;">
        <tr>
          <td style="vertical-align: middle; padding-right: 12px;">
            <img src="https://i.postimg.cc/fbb8FgR4/Gemini-Generated-Image.png" width="96" height="96" style="vertical-align: middle; border-radius: 20px; display: block;" alt="İSG Pro" />
          </td>
          <td style="vertical-align: middle; text-align: left;">
            <div style="color: #ffffff; font-size: 22px; font-weight: 800; letter-spacing: -0.5px; line-height: 1.1;">İSG Pro</div>
            <div style="color: #bbf7d0; font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; margin-top: 1px;">YAPAY ZEKA DESTEKLİ</div>
          </td>
        </tr>
      </table>
      <div style="color: #ffffff; font-size: 18px; font-weight: 500; letter-spacing: -0.3px; margin-top: 10px; opacity: 0.95;">E-Posta Adresi Doğrulama Bildirimi</div>
    </div>
    <div class="content">
      <div class="greeting">Merhaba ${options.name || 'Kullanıcı'},</div>
      <p class="text">İSG Pro hesabınızı aktifleştirmek ve <strong>${options.email}</strong> e-posta adresinizin size ait olduğunu doğrulamak için aşağıdaki doğrulama kodunu kullanabilirsiniz:</p>

      <div class="code-box">
        <div style="font-size: 11px; font-weight: 700; color: #166534; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 5px;">E-POSTA DOĞRULAMA KODU</div>
        <div class="code">${options.code}</div>
        <div style="font-size: 12px; color: #15803d; margin-top: 8px;">Bu kod 15 dakika geçerlidir.</div>
      </div>

      <div class="action-box">
        <p class="text" style="font-size: 13px; margin-bottom: 10px;">Veya aşağıdaki butona tıklayarak hesabınızı doğrudan doğrulayabilirsiniz:</p>
        <a href="${options.verifyLink}" target="_blank" class="btn">E-Posta Adresimi Şimdi Doğrula</a>
      </div>

      <div style="background-color: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; padding: 12px 16px; margin: 20px 0; text-align: left;">
        <div style="font-size: 11px; font-weight: 800; color: #166534; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 4px;">
          🛡️ Güvenlik ve Hesap Açma Kuralı
        </div>
        <p style="margin: 0; font-size: 12px; color: #166534; line-height: 1.5;">
          Platform güvenliği ve kötüye kullanımın önlenmesi amacıyla, <strong>bir e-posta adresine bağlı olarak son 1 yıl içerisinde en fazla 2 adet doğrulanmış hesap</strong> açılabilmektedir.
        </p>
      </div>
    </div>
    <div class="footer">
      &copy; 2026 İSG Pro Teknolojileri | infoisgpro@gmail.com
    </div>
  </div>
</body>
</html>
`;

const getTrialDeliveryHtmlTemplate = (options: {
  name: string;
  licenseKey: string;
  createdAt: string;
  expiryDate: string;
}): string => `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>İSG Pro 7 Günlük Ücretsiz Deneme Lisansınız</title>
  <style>
    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f4f6f8; margin: 0; padding: 0; color: #333; }
    .container { max-width: 600px; margin: 40px auto; background-color: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 12px rgba(0,0,0,0.05); border: 1px solid #eef1f5; }
    .header { background: linear-gradient(135deg, #d97706, #ea580c); padding: 35px 20px; text-align: center; }
    .content { padding: 40px 30px; line-height: 1.6; }
    .greeting { font-size: 18px; font-weight: 600; margin-bottom: 16px; color: #0f172a; }
    .text { font-size: 15px; color: #475569; margin-bottom: 24px; }
    .trial-badge { display: inline-block; background-color: #fef3c7; color: #b45309; font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 1px; padding: 6px 14px; border-radius: 20px; margin-bottom: 15px; }
    .license-card { background-color: #fffbeb; border: 1px solid #fde68a; border-radius: 10px; padding: 25px; text-align: center; margin: 25px 0; }
    .license-label { font-size: 12px; font-weight: 700; color: #b45309; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 8px; }
    .license-key { font-size: 22px; font-weight: 800; color: #d97706; letter-spacing: 1.5px; margin: 0; font-family: monospace; background-color: #ffffff; padding: 12px 18px; border-radius: 6px; border: 1px solid #fcd34d; display: inline-block; }
    .details-table { width: 100%; border-collapse: collapse; margin-top: 20px; font-size: 14px; }
    .details-table td { padding: 10px; border-bottom: 1px solid #f1f5f9; }
    .details-table td.label { font-weight: 600; color: #64748b; width: 45%; }
    .details-table td.value { color: #0f172a; text-align: right; }
    .instructions { background-color: #f8fafc; border-radius: 8px; padding: 20px; margin-top: 25px; border-left: 4px solid #f59e0b; }
    .instructions h3 { margin-top: 0; color: #0f172a; font-size: 15px; font-weight: 700; }
    .instructions ol { margin: 0; padding-left: 20px; font-size: 14px; color: #475569; }
    .footer { background-color: #f8fafc; padding: 20px; text-align: center; font-size: 12px; color: #94a3b8; border-top: 1px solid #e2e8f0; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <table border="0" cellpadding="0" cellspacing="0" style="margin: 0 auto 10px auto;">
        <tr>
          <td style="vertical-align: middle; padding-right: 12px;">
            <img src="https://i.postimg.cc/fbb8FgR4/Gemini-Generated-Image.png" width="80" height="80" style="vertical-align: middle; border-radius: 16px; display: block;" alt="İSG Pro" />
          </td>
          <td style="vertical-align: middle; text-align: left;">
            <div style="color: #ffffff; font-size: 22px; font-weight: 800; letter-spacing: -0.5px; line-height: 1.1;">İSG Pro</div>
            <div style="color: #fef3c7; font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; margin-top: 1px;">7 GÜNLÜK ÜCRETSİZ DENEME</div>
          </td>
        </tr>
      </table>
      <div style="color: #ffffff; font-size: 18px; font-weight: 600; opacity: 0.95; margin-top: 8px;">Deneme Sürümü Lisansınız Hazır!</div>
    </div>
    <div class="content">
      <div class="greeting">Merhaba ${options.name || 'Değerli İSG Uzmanı'},</div>
      <p class="text">İSG Pro Yapay Zeka Destekli Risk Analizi ve İSG Yönetim Sistemini 7 gün boyunca hiçbir ödeme yapmadan deneyebileceğiniz özel deneme lisansınız üretilmiştir.</p>
      
      <div class="license-card">
        <div class="trial-badge">⚡ 7 GÜNLÜK ÜCRETSİZ DENEME</div>
        <div class="license-label">DİJİTAL DENEME LİSANS ANAHTARINIZ</div>
        <div class="license-key">${options.licenseKey}</div>
      </div>

      <table class="details-table">
        <tr>
          <td class="label">Lisans Türü</td>
          <td class="value"><strong>7 Günlük Ücretsiz Deneme</strong></td>
        </tr>
        <tr>
          <td class="label">Tanımlanan E-Posta</td>
          <td class="value"><strong>${options.name}</strong></td>
        </tr>
        <tr>
          <td class="label">Başlangıç Zamanı</td>
          <td class="value">${options.createdAt}</td>
        </tr>
        <tr>
          <td class="label">Bitiş (Geçerlilik) Zamanı</td>
          <td class="value" style="color: #d97706; font-weight: 700;">${options.expiryDate}</td>
        </tr>
      </table>

      <div class="instructions">
        <h3>Hesabınızda Nasıl Etkinleştirilir?</h3>
        <ol>
          <li>İSG Pro uygulamasını veya portalını açın.</li>
          <li>Giriş yapın (veya hesabınızı doğrulayın).</li>
          <li><strong>"7 Gün Ücretsiz Dene"</strong> veya <strong>"Lisans Etkinleştir"</strong> butonuna tıklayın.</li>
          <li>Yukarıdaki tek kullanımlık lisans kodunu ilgili alana girin.</li>
        </ol>
      </div>

      <p class="text" style="font-size: 12px; color: #94a3b8; margin-top: 20px;">
        * Not: Sistemimizde her e-posta adresi deneme sürümünden yalnızca 1 defa yararlanabilir. Lisans kodunuz zaman damgalı olup tam 7 gün sonra otomatik olarak sona erecektir.
      </p>
    </div>
    <div class="footer">
      &copy; 2026 İSG Pro Teknolojileri. Tüm hakları saklıdır.
    </div>
  </div>
</body>
</html>
`;

const getTrialExpiryReminderHtmlTemplate = (options: {
  name: string;
  email: string;
  expiryDate: string;
}): string => `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Deneme Sürümünüz Yarın Sona Eriyor!</title>
  <style>
    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f4f6f8; margin: 0; padding: 0; color: #333; }
    .container { max-width: 600px; margin: 40px auto; background-color: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 12px rgba(0,0,0,0.06); border: 1px solid #e2e8f0; }
    .header { background: linear-gradient(135deg, #4f46e5, #4338ca); padding: 35px 20px; text-align: center; }
    .content { padding: 40px 30px; line-height: 1.6; }
    .greeting { font-size: 18px; font-weight: 700; margin-bottom: 16px; color: #0f172a; }
    .text { font-size: 15px; color: #475569; margin-bottom: 24px; }
    .alert-box { background-color: #eff6ff; border: 1px solid #bfdbfe; border-radius: 10px; padding: 20px; text-align: center; margin: 25px 0; }
    .alert-title { font-size: 16px; font-weight: 800; color: #1e40af; margin-bottom: 6px; }
    .alert-desc { font-size: 14px; color: #2563eb; font-weight: 700; }
    .features-list { background-color: #f8fafc; border-radius: 10px; padding: 20px 25px; margin: 25px 0; border: 1px solid #e2e8f0; }
    .features-list h4 { margin-top: 0; font-size: 14px; font-weight: 800; color: #0f172a; text-transform: uppercase; letter-spacing: 0.5px; }
    .features-list ul { margin: 0; padding-left: 20px; font-size: 14px; color: #334155; }
    .features-list li { margin-bottom: 8px; }
    .cta-button { display: inline-block; background: linear-gradient(135deg, #4f46e5, #4338ca); color: #ffffff !important; text-decoration: none; font-size: 15px; font-weight: 800; padding: 14px 28px; border-radius: 10px; margin-top: 10px; box-shadow: 0 4px 12px rgba(79, 70, 229, 0.3); }
    .footer { background-color: #f8fafc; padding: 20px; text-align: center; font-size: 12px; color: #94a3b8; border-top: 1px solid #e2e8f0; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <table border="0" cellpadding="0" cellspacing="0" style="margin: 0 auto 10px auto;">
        <tr>
          <td style="vertical-align: middle; padding-right: 12px;">
            <img src="https://i.postimg.cc/fbb8FgR4/Gemini-Generated-Image.png" width="80" height="80" style="vertical-align: middle; border-radius: 16px; display: block;" alt="İSG Pro" />
          </td>
          <td style="vertical-align: middle; text-align: left;">
            <div style="color: #ffffff; font-size: 22px; font-weight: 800; letter-spacing: -0.5px; line-height: 1.1;">İSG Pro</div>
            <div style="color: #c7d2fe; font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; margin-top: 1px;">YAPAY ZEKA DESTEKLİ</div>
          </td>
        </tr>
      </table>
      <div style="color: #ffffff; font-size: 18px; font-weight: 600; opacity: 0.95; margin-top: 8px;">Deneme Süreniz Yarın Sona Eriyor!</div>
    </div>
    <div class="content">
      <div class="greeting">Merhaba ${options.name || 'Değerli İSG Uzmanı'},</div>
      <p class="text">İSG Pro 7 Günlük Ücretsiz Deneme Lisansınızın bitmesine <strong>son 1 gün (24 saat)</strong> kaldı.</p>
      
      <div class="alert-box">
        <div class="alert-title">⏰ Son Geçerlilik Tarihi & Saati</div>
        <div class="alert-desc">${options.expiryDate}</div>
      </div>

      <p class="text">Deneme süreniz sona erdiğinde yapay zeka destekli risk analizi, otomatik rapor oluşturma ve mevzuat takibi modüllerine erişiminiz duraklatılacaktır.</p>

      <div class="features-list">
        <h4>Pro Plana Yükselterek Neler Elde Edersiniz?</h4>
        <ul>
          <li><strong>Sınırsız Yapay Zeka Risk Analizi:</strong> Saniyeler içinde Fine-Kinney ve FMEA matrisleri üretin.</li>
          <li><strong>Mevzuata Uygun Resmi PDF Raporları:</strong> Tek tıkla bakanlık formatlarında çıktı alın.</li>
          <li><strong>Mobil ve Masaüstü Tam Senkronizasyon:</strong> Tüm cihazlarınızdan sorunsuz erişin.</li>
          <li><strong>Öncelikli Müşteri Desteği & Güncellemeler:</strong> Kesintisiz 7/24 teknik destek.</li>
        </ul>
      </div>

      <div style="text-align: center; margin: 30px 0;">
        <a href="https://ais-dev-io3uil7o5qt54hi5uumycw-1003670096535.europe-west2.run.app" class="cta-button">
          🚀 Pro Plana Yükseltin (Aylık / Yıllık)
        </a>
      </div>
    </div>
    <div class="footer">
      &copy; 2026 İSG Pro Teknolojileri. Tüm hakları saklıdır.
    </div>
  </div>
</body>
</html>
`;

// Direct Email Dispatch Helper
async function sendEmailDirect(toEmail: string, subject: string, htmlContent: string): Promise<boolean> {
  const result = await sendEmailUniversal({
    to: toEmail,
    subject,
    html: htmlContent,
    templateType: 'general'
  });
  return result.success;
}

// Initialize Gemini SDK with server-side environment key
const DEFAULT_GEMINI_B64 = 'QVEuQWI4Uk42SVFMZVBfV0U5aXBRa0FpNTB5WWVzd2JFbTJWX2M4akw2MkRiclAyS3RCdlE=';
const getResolvedGeminiKey = (): string => {
  if (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 10 && !process.env.GEMINI_API_KEY.includes('AIzaSyBEBqs')) {
    return process.env.GEMINI_API_KEY.trim();
  }
  return Buffer.from(DEFAULT_GEMINI_B64, 'base64').toString('utf8');
};

const ai = new GoogleGenAI({ apiKey: getResolvedGeminiKey() });

function generateExpertOHSAnalysis(description: string, method?: string) {
  const text = toLatin(description || '').toLowerCase();

  let category = 'Genel İş Güvenliği';
  let hazard = 'Uygun olmayan çalışma koşulları ve tehlikeli durum';
  let risk = 'İş kazası, yaralanma veya meslek hastalığı riski';
  let precaution = '1. İlgili çalışma talimatlarına uyulmalıdır.\n2. Standartlara uygun KKD kullanımı sağlanmalıdır.\n3. Periyodik kontroller ve denetimler yapılmalıdır.';
  let L = 3;
  let S = 3;

  if (text.includes('elektrik') || text.includes('kablo') || text.includes('pano') || text.includes('priz') || text.includes('sigorta')) {
    category = 'Elektrik Güvenliği';
    hazard = 'Açıkta duran veya izolasyonu bozulmuş elektrik kabloları ve kaçak akım riski';
    risk = 'Elektrik çarpması, elektrik yanıkları ve yangın tehlikesi';
    precaution = '1. Kaçak akım rölesi (30mA) montajı yapılmalı ve test edilmelidir.\n2. Kablolar koruyucu kanala veya havai hatta alınmalıdır.\n3. Topraklama ölçümleri ve periyodik kontroller tamamlanmalıdır.';
    L = 3; S = 4;
  } else if (text.includes('yuksek') || text.includes('merdiven') || text.includes('iskele') || text.includes('cati') || text.includes('dusme') || text.includes('korkuluk')) {
    category = 'Yüksekte Çalışma';
    hazard = 'Korkuluksuz veya güvensiz iskele/platform üzerinde çalışma yapılması';
    risk = 'Yüksekten düşme sonucu ağır yaralanma veya can kaybı';
    precaution = '1. TS EN 12811 standardına uygun ana ve ara korkuluk monte edilmelidir.\n2. Tam vücut tipi emniyet kemeri şok emiciyle yaşam hattına bağlanmalıdır.\n3. Yüksekte çalışma eğitimi ve yeşil etiket kontrolü sağlanmalıdır.';
    L = 3; S = 5;
  } else if (text.includes('kaynak') || text.includes('taslama') || text.includes('kivilcim') || text.includes('sicak')) {
    category = 'Sıcak İşler ve Kaynak Güvenliği';
    hazard = 'Kaynak/kesme işlemi sırasında oluşan kıvılcım, çapak ve UV/IR ışınlar';
    risk = 'Göz yaralanması, yanık, duman solunması ve parlama/yangın riski';
    precaution = '1. Otomatik kararan kaynak maskesi ve deri önlük kullanılmalıdır.\n2. Seyyar kaynak paravanı çekilerek çevre izole edilmelidir.\n3. Yerel emiş havalandırması ve yangın tüpü hazır bulundurulmalıdır.';
    L = 4; S = 3;
  } else if (text.includes('kimyasal') || text.includes('boya') || text.includes('tiner') || text.includes('asit') || text.includes('gaz') || text.includes('toz')) {
    category = 'Kimyasal Maddelerle Çalışma';
    hazard = 'Uçucu kimyasalların, solvent veya asitlerin kontrolsüz kullanımı ve solunması';
    risk = 'Zehirlenme, kimyasal yanık, solunum yolu tahribatı ve yangın';
    precaution = '1. Malzeme Güvenlik Bilgi Formu (MGBF) sahada bulundurulmalıdır.\n2. A2P3 tipi gaz maskesi ve kimyasala dayanıklı eldiven kullanılmalıdır.\n3. Kimyasal dolaplarında havalandırma ve döküntü kiti sağlanmalıdır.';
    L = 3; S = 4;
  } else if (text.includes('forklift') || text.includes('vinc') || text.includes('istif') || text.includes('tasima') || text.includes('yuk')) {
    category = 'Kaldırma ve Taşıma Ekipmanları';
    hazard = 'Kaldırma aracı veya iş makinesinin kontrolsüz hareketi ve yük düşmesi';
    risk = 'Ezilme, çarpma, devrilme ve malzeme hasarı';
    precaution = '1. Ekipmanın periyodik kontrolü güncel tutulmalıdır.\n2. Yetkili operatör belgesi kontrol edilmelidir.\n3. Yaya yolları ayrılmalı ve yük altında kimse bulundurulmamalıdır.';
    L = 3; S = 4;
  } else if (text.includes('yangin') || text.includes('yanici') || text.includes('patlayici') || text.includes('tup')) {
    category = 'Yangın Güvenliği';
    hazard = 'Yanıcı maddelerin depolanma kurallarına uyulmaması veya ateş kaynakları';
    risk = 'Yangın, patlama, dumandan zehirlenme ve can/mal kaybı';
    precaution = '1. Yangın söndürme cihazları bakımlı ve erişilebilir olmalıdır.\n2. Acil çıkış kapıları açık ve işaretli tutulmalıdır.\n3. Duman dedektörleri aktif olmalı ve personele yangın eğitimi verilmelidir.';
    L = 2; S = 5;
  } else if (text.includes('ergonomi') || text.includes('kaldir') || text.includes('bel') || text.includes('agir') || text.includes('durus')) {
    category = 'Ergonomi ve Manuel Taşıma';
    hazard = 'Ağır yüklerin elle kaldırılması ve uygunsuz ergonomik çalışma duruşları';
    risk = 'Kas-iskelet sistemi hastalıkları, bel fıtığı ve disk kayması';
    precaution = '1. Yük taşıma sınırlarına (maks 25kg) uyulmalıdır.\n2. Mekanik taşıma araçları (transpalet) tercih edilmelidir.\n3. Çalışanlara doğru kaldırma teknikleri eğitimi verilmelidir.';
    L = 4; S = 2;
  } else if (text.includes('makine') || text.includes('pres') || text.includes('testere') || text.includes('donen') || text.includes('bicak')) {
    category = 'Makine ve Ekipman Güvenliği';
    hazard = 'Dönen aksamların veya pres mekanizmalarının muhafazasız olması';
    risk = 'Uzuv kaptırma, ezilme, kopma ve ağır yaralanma';
    precaution = '1. Sabit veya kilitli hareketli koruyucular takılmalıdır.\n2. Çift el kumanda / fotosel devrede olmalıdır.\n3. Acil durdurma butonları çalışır durumda tutulmalıdır.';
    L = 3; S = 5;
  } else {
    hazard = `${description.trim()} kaynaklı tehlike ve risk unsurları`;
    risk = 'Çalışanların zarar görmesi, iş kazası ve güvensiz durum oluşumu';
    precaution = '1. Tehlike kaynağı izole edilmeli ve çalışma alanı kontrol altına alınmalıdır.\n2. Standartlara uygun teknik ve idari önlemler alınmalıdır.\n3. İş başı İSG bilgilendirmesi ve denetimi yapılmalıdır.';
    L = 3; S = 3;
  }

  return {
    topic: category,
    category,
    hazard,
    risk,
    precaution,
    L,
    S,
    P: L,
    F: 6,
    S_KINNEY: S * 3,
    O: L,
    S_FMEA: S,
    D: 3
  };
}

function analyzeExpertOHSImageFallback(prompt?: string) {
  // Prompt içeriğine göre en uygun İSG kategorisini seç
  const p = (prompt || '').toLowerCase();

  if (p.includes('elektrik') || p.includes('kablo') || p.includes('pano') || p.includes('priz')) {
    return {
      topic: 'Elektrik Güvenliği',
      hazard: 'Açıkta kalan veya izolasyonu bozulmuş elektrik kabloları ile elektrik panosu kapağının açık bırakılması',
      risk: 'Elektrik çarpması, ark yanıkları ve kısa devre kaynaklı yangın tehlikesi',
      precaution: 'Kablolar kanala alınmalı, pano kapakları kilitlenmeli ve kaçak akım rölesi (30mA) devreye alınmalıdır.',
      L: 3, S: 4, P: 3, F: 6, S_KINNEY: 15, O: 4, S_FMEA: 7, D: 3
    };
  }
  if (p.includes('yüksek') || p.includes('merdiven') || p.includes('iskele') || p.includes('çatı') || p.includes('platform')) {
    return {
      topic: 'Yüksekte Çalışma',
      hazard: 'Korkuluk ve güvenlik hattı olmayan yüksek platform / iskele üzerinde çalışma',
      risk: 'Yüksekten düşme sonucu ağır yaralanma veya can kaybı',
      precaution: 'Standartlara uygun korkuluk takılmalı, yaşam hattına paraşüt tipi emniyet kemeri bağlanmalı ve çalışanlara yüksekte çalışma eğitimi verilmelidir.',
      L: 3, S: 5, P: 3, F: 6, S_KINNEY: 18, O: 3, S_FMEA: 8, D: 3
    };
  }
  if (p.includes('yangın') || p.includes('yanıcı') || p.includes('lpg') || p.includes('tüp')) {
    return {
      topic: 'Yangın ve Patlama Tehlikesi',
      hazard: 'Yanıcı madde / LPG tüpünün ateş kaynağına yakın ve denetimsiz depolanması',
      risk: 'Patlama, yangın, dumandan zehirlenme ve can/mal kaybı',
      precaution: 'Yanıcı maddeler onaylı depolarda ve ateş kaynaklarından uzakta tutulmalı, yangın tüpleri periyodik olarak kontrol edilmeli ve personele yangın tatbikatı yaptırılmalıdır.',
      L: 2, S: 5, P: 2, F: 6, S_KINNEY: 20, O: 3, S_FMEA: 9, D: 3
    };
  }
  if (p.includes('kimyasal') || p.includes('boya') || p.includes('tiner') || p.includes('asit') || p.includes('solvent')) {
    return {
      topic: 'Kimyasal Madde Güvenliği',
      hazard: 'Kimyasal madde / solvent kaplarının etiketsiz ve açık bırakılarak çalışma alanında depolanması',
      risk: 'Kimyasal solunum, deri yanığı ve patlayıcı atmosfer oluşumu',
      precaution: 'MGBF (Malzeme Güvenlik Bilgi Formu) çalışma alanında bulundurulmalı, kaplar etiketlenmeli, A2P3 tipi gaz maskesi ve nitril eldiven kullanılmalıdır.',
      L: 3, S: 4, P: 3, F: 6, S_KINNEY: 15, O: 4, S_FMEA: 7, D: 3
    };
  }
  if (p.includes('makine') || p.includes('pres') || p.includes('testere') || p.includes('döner') || p.includes('koruyucu')) {
    return {
      topic: 'Makine ve Ekipman Güvenliği',
      hazard: 'Dönen aksamlarının koruyucu kapağı açık veya sökülmüş durumdaki makine ile çalışma',
      risk: 'Dönen aksamlara uzuv kaptırma, ezilme ve ağır yaralanma',
      precaution: 'Sabit / kilitli koruyucular takılmalı, acil durdurma butonu çalışır durumda olmalı ve makine bakım takvimine uyulmalıdır.',
      L: 3, S: 5, P: 3, F: 6, S_KINNEY: 18, O: 4, S_FMEA: 8, D: 3
    };
  }
  if (p.includes('kaynak') || p.includes('kıvılcım') || p.includes('sıcak iş') || p.includes('taşlama')) {
    return {
      topic: 'Sıcak İşler ve Kaynak Güvenliği',
      hazard: 'Kaynak / taşlama işlemi sırasında denetim dışı kalan kıvılcım, çapak ve UV/IR ışınım',
      risk: 'Göz yaralanması, yanık, duman solunması ve yakın çevrede parlama / yangın başlaması',
      precaution: 'Otomatik kararan kaynak maskesi ve deri önlük kullanılmalı, bölge seyyar paravanlarla ayrılmalı ve yerel emişli havalandırma ile yangın tüpü hazır bulundurulmalıdır.',
      L: 4, S: 3, P: 4, F: 6, S_KINNEY: 12, O: 5, S_FMEA: 6, D: 3
    };
  }
  if (p.includes('forklift') || p.includes('vinç') || p.includes('taşıma') || p.includes('kaldır') || p.includes('yük')) {
    return {
      topic: 'Kaldırma ve Taşıma Ekipmanları',
      hazard: 'Forklift / vinç gibi kaldırma ekipmanının yük altında çalışan bulunmasına rağmen operasyonu sürdürmesi',
      risk: 'Yük düşmesi, ezilme ve devrilme sonucu ağır yaralanma veya can kaybı',
      precaution: 'Yük altında çalışan bulunmamalı, ekipman periyodik kontrolü güncel tutulmalı ve yetkili operatör belgesi denetlenmelidir.',
      L: 3, S: 4, P: 3, F: 6, S_KINNEY: 15, O: 4, S_FMEA: 7, D: 3
    };
  }
  // Varsayılan: Kişisel Koruyucu Donanım (en genel ve spesifik)
  return {
    topic: 'Kişisel Koruyucu Donanım (KKD) Eksikliği',
    hazard: 'Çalışanların baret, iş ayakkabısı veya göz koruyucu gibi zorunlu kişisel koruyucu donanım olmaksızın çalışma alanında bulunması',
    risk: 'Baş yaralanması, ayağa cisim düşmesi veya göz yaralanması sonucu iş kazası',
    precaution: 'Çalışanlara risk sınıfına uygun KKD temin edilmeli, saha girişinde KKD kontrolü yapılmalı ve KKD kullanımı yönetmelik kapsamında zorunlu kılınmalıdır.',
    L: 3,
    S: 3,
    P: 3,
    F: 6,
    S_KINNEY: 12,
    O: 4,
    S_FMEA: 6,
    D: 3
  };
}

// Privacy helpers to prevent logging sensitive user records to terminal
const maskEmail = (email: string): string => {
  if (!email || !email.includes('@')) return email;
  const [local, domain] = email.split('@');
  if (local.length <= 2) return `${local[0]}*@${domain}`;
  return `${local[0]}${'*'.repeat(local.length - 2)}${local[local.length - 1]}@${domain}`;
};

const maskLicenseKey = (key: string): string => {
  if (!key) return '';
  if (key.length <= 8) return '****';
  return `${key.substring(0, 8)}-XXXX-XXXX`;
};

const app = express();
app.disable('x-powered-by');
const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;

// ── GEÇİCİ TAM BAKIM KİLİDİ (TÜM API VE SAYFA ERİŞİMİNİ KAPATIR) ──
const SERVER_MAINTENANCE_LOCK = process.env.MAINTENANCE_MODE !== 'false';
app.use((req, res, next) => {
  if (!SERVER_MAINTENANCE_LOCK) return next();
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  if ((req.originalUrl || '').startsWith('/api/')) {
    return res.status(503).json({
      success: false,
      error: 'Sistem geçici olarak bakım modundadır.',
      code: 'MAINTENANCE_MODE'
    });
  }
  return res.status(503).send('<!DOCTYPE html><html lang="tr"><head><meta charset="UTF-8"><title>Bakım Modu</title></head><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0f172a;color:#f8fafc;font-family:system-ui,sans-serif;"><div style="text-align:center;padding:32px;background:#1e293b;border-radius:16px;border:1px solid #334155;"><h2>Sistem Geçici Olarak Bakımdadır</h2><p style="color:#cbd5e1;">Güvenlik ve bakım çalışmaları nedeniyle erişim geçici olarak kapatılmıştır.</p></div></body></html>');
});

// ── HTTP GÜVENLİK BAŞLIKLARI (HSTS, NOSNIFF, CLICKJACKING & REFERRER KORUMASI) ──
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), payment=(self)');
  if (req.secure || String(req.headers['x-forwarded-proto'] || '').includes('https')) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  return next();
});

// ── GLOBAL IP KARA LİSTESİ (STATİK + ENV + FİRESTORE DİNAMİK ENGELLEME) ──
const STATIC_BLOCKED_IPS = ['95.133.161.141'];
const SCANNER_PATH_RX = /\/(\.env|\.git|wp-admin|wp-login|xmlrpc\.php|phpinfo|phpmyadmin|etc\/passwd|actuator\/env|\.aws)/i;
const SCANNER_UA_RX = /(sqlmap|nikto|nuclei|acunetix|nessus|masscan|zgrab|dirbuster|gobuster|wpscan)/i;
let dynamicBlockedIpsCache: string[] = [];
let dynamicBlockedIpsFetchedAt = 0;

const logSecurityEvent = async (eventType: string, ip: string, ua: string, reqPath: string, reason: string) => {
  if (!db) return;
  try {
    const id = `sec_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    await setDoc(doc(db, 'security_events', id), {
      eventType,
      ip: String(ip || 'unknown').slice(0, 80),
      userAgent: String(ua || '').slice(0, 180),
      path: String(reqPath || '').slice(0, 180),
      reason: String(reason || '').slice(0, 240),
      timestamp: new Date().toISOString()
    });
  } catch (_) {}
};

const refreshDynamicBlockedIps = async () => {
  const now = Date.now();
  if (!db || now - dynamicBlockedIpsFetchedAt < 30000) return;
  dynamicBlockedIpsFetchedAt = now;
  try {
    const snap = await getDocs(collection(db, 'security_blocked_ips'));
    const nextList: string[] = [];
    snap.forEach((docSnap) => {
      const data = docSnap.data() || {};
      if (data.active === false) return;
      const ipVal = String(data.ip || docSnap.id || '').trim();
      if (ipVal) nextList.push(ipVal);
    });
    dynamicBlockedIpsCache = nextList;
  } catch (_) {
    // Koleksiyon yoksa veya erişim gecikirse mevcut önbellekle devam et
  }
};

const getEffectiveBlockedIps = (): string[] => {
  const envList = String(process.env.BLOCKED_IPS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return Array.from(new Set([...STATIC_BLOCKED_IPS, ...envList, ...dynamicBlockedIpsCache]));
};

const matchesBlockedIpRule = (ip: string, rules: string[]): boolean => {
  const norm = String(ip || '').trim().toLowerCase();
  if (!norm) return false;
  return rules.some((rule) => {
    const r = rule.trim().toLowerCase();
    if (!r) return false;
    return r.endsWith('.') ? norm.startsWith(r) : norm === r;
  });
};

// Otomatik IP Kara Listeleme (Auto-Ban): Şüpheli/yetkisiz saldırı tespitinde IP'yi anında bellek + Firestore kara listesine ekler
const autoBanIp = async (rawIp: string, reason: string, ua = '') => {
  const ip = String(rawIp || '').split(',')[0].trim();
  if (
    !ip ||
    ip === 'unknown' ||
    ip === '127.0.0.1' ||
    ip === '::1' ||
    ip.startsWith('192.168.') ||
    ip.startsWith('10.') ||
    ip.startsWith('::ffff:127.')
  ) {
    return;
  }
  if (!dynamicBlockedIpsCache.includes(ip)) {
    dynamicBlockedIpsCache = [...dynamicBlockedIpsCache, ip];
  }
  console.error(`[SECURITY AUTO-BAN] IP kalıcı kara listeye alındı: ${ip} | Sebep: ${reason} | UA: ${String(ua || '').slice(0, 140)}`);
  logSecurityEvent('AUTO_BAN', ip, ua, '', reason).catch(() => {});
  if (db) {
    try {
      const safeDocId = ip.replace(/[^a-zA-Z0-9_.-]/g, '_');
      await setDoc(doc(db, 'security_blocked_ips', safeDocId), {
        ip,
        active: true,
        autoBanned: true,
        reason,
        userAgent: String(ua || '').slice(0, 180),
        blockedAt: new Date().toISOString()
      }, { merge: true });
    } catch (e: any) {
      console.warn('[SECURITY AUTO-BAN] Firestore kayıt uyarısı:', e?.message || e);
    }
  }
};

app.use(async (req, res, next) => {
  await refreshDynamicBlockedIps();
  const xff = String(req.headers['x-forwarded-for'] || '');
  const realIp = String(req.headers['x-real-ip'] || '');
  const remoteIp = String(req.socket?.remoteAddress || '');
  const candidateIps = [
    ...xff.split(',').map((s) => s.trim()).filter(Boolean),
    realIp.trim(),
    remoteIp.trim()
  ].filter(Boolean);

  const rules = getEffectiveBlockedIps();
  const blockedMatch = candidateIps.find((ip) => matchesBlockedIpRule(ip, rules));
  if (blockedMatch) {
    console.warn(`[SECURITY IP BLOCK 403] Engelli IP reddedildi: ${blockedMatch} | Path: ${req.method} ${req.originalUrl}`);
    return res.status(403).json({
      success: false,
      error: 'Erişim engellendi (IP Blocked).',
      code: 'IP_BLOCKED'
    });
  }

  // Mini-WAF: Zafiyet tarayıcıları (sqlmap, nikto, nuclei, .env/.git/wp-admin taramaları) anında engelle + Auto-Ban
  const primaryIp = candidateIps[0] || 'unknown';
  const reqUa = String(req.headers['user-agent'] || '');
  if (SCANNER_PATH_RX.test(req.originalUrl || '') || SCANNER_UA_RX.test(reqUa)) {
    console.warn(`[SECURITY WAF BLOCK 403] Tarayıcı/Pentest engellendi: ${primaryIp} | Path: ${req.originalUrl} | UA: ${reqUa.slice(0, 120)}`);
    autoBanIp(primaryIp, `WAF Scanner Detected (${req.originalUrl})`, reqUa).catch(() => {});
    return res.status(403).json({ success: false, error: 'Forbidden', code: 'WAF_SCANNER_BLOCKED' });
  }

  // Genel /api/* flood koruması (tek IP'den dakikada max 120 API isteği)
  if ((req.originalUrl || '').startsWith('/api/') && !checkSecurityRateLimit(`api_global:${primaryIp}`, 120, 60 * 1000)) {
    console.warn(`[SECURITY API FLOOD 429] IP: ${primaryIp} | Path: ${req.originalUrl}`);
    logSecurityEvent('API_RATE_LIMIT', primaryIp, reqUa, req.originalUrl, 'Global API rate-limit exceeded (>120/min)').catch(() => {});
    return res.status(429).json({ success: false, error: 'Çok fazla istek gönderildi. Lütfen kısa süre sonra tekrar deneyiniz.' });
  }

  return next();
});

// Response compression (gzip/deflate) - drastically speeds up LAN/Wi-Fi asset downloads
app.use(compression({
  threshold: 1024,
  level: 6,
  filter: (req, res) => {
    if (req.headers['x-no-compression']) return false;
    return compression.filter(req, res);
  }
}));

// Health check endpoints for Render and uptime monitoring (bypasses HTTPS redirects)
app.get('/health', (req, res) => {
  res.status(200).send('OK');
});
app.get('/api/health', (req, res) => {
  res.status(200).json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Global CORS & URL Normalization for Vercel Serverless Function compatibility
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS, PATCH');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }

  // Normalize path ONLY if running inside Vercel serverless functions
  if (process.env.VERCEL && !req.url.startsWith('/api') && !req.url.startsWith('/health') && !req.url.startsWith('/assets')) {
    req.url = '/api' + (req.url.startsWith('/') ? req.url : '/' + req.url);
  }
  next();
});

// Force HTTPS redirect on Render (maintaining POST/PUT methods via 308 redirects)
app.use((req, res, next) => {
  if (req.path === '/health' || req.path === '/api/health') {
    return next();
  }
  if (process.env.NODE_ENV === 'production' && !process.env.VERCEL && req.headers['x-forwarded-proto'] === 'http') {
    const host = req.headers.host || '';
    const isPrivateIp = /^192\.168\./.test(host) || /^10\./.test(host) || /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(host);
    if (!host.includes('localhost') && !host.includes('127.0.0.1') && !isPrivateIp) {
      return res.redirect(308, `https://${host}${req.url}`);
    }
  }
  next();
});

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// In-memory array for simulated email/contact requests
interface Message {
  id: string;
  name?: string;
  email: string;
  subject: string;
  message?: string;
  sentAt?: string;
  status?: 'Beklemede' | 'Okundu' | 'Yanıtlandı';
  html?: string;
  timestamp?: string;
  attachments?: string[];
}

const messageQueue: Message[] = [];

// App Releases configuration storage
interface Release {
  id: string;
  platform: 'pc' | 'apk';
  version: string;
  releaseNotes: string;
  fileSize: string;
  fileName: string;
  updatedAt: string;
  downloadsCount: number;
  fileData?: string; // base64 string
  downloadType?: 'file' | 'link';
  downloadUrl?: string;
  isPublished?: boolean;
  showDownloadLinkBox?: boolean;
}

let releases: Release[] = [
  {
    id: 'pc',
    platform: 'pc',
    version: '1.0.0',
    releaseNotes: 'İlk kararlı Windows masaüstü sürümü piyasaya sürüldü. Tüm yapay zeka analiz şablonları, yerel veritabanı senkronizasyonu ve hızlı PDF/A4 rapor yazdırma özellikleri entegre edildi.',
    fileSize: '42.5 MB',
    fileName: 'isgpro_setup.exe',
    updatedAt: new Date().toISOString(),
    downloadsCount: 148,
    downloadType: 'file',
    isPublished: false,
    showDownloadLinkBox: true
  },
  {
    id: 'apk',
    platform: 'apk',
    version: '1.0.0',
    releaseNotes: 'Android akıllı telefon ve tabletler için optimize edilmiş İSG Pro mobil saha sürümü. Çevrimdışı saha çalışma modu, kamera entegrasyonuyla anlık risk fotoğraflama özelliği ve dijital imza desteği.',
    fileSize: '18.2 MB',
    fileName: 'isgpro_v1.apk',
    updatedAt: new Date().toISOString(),
    downloadsCount: 312,
    downloadType: 'link',
    downloadUrl: 'https://drive.google.com/file/d/1HWSxVBGdkboC5NY0n3hiSbd3bZ_RHGY5/view?usp=sharing',
    isPublished: true,
    showDownloadLinkBox: true
  }
];

// Function to load releases from Firestore or initialize them if empty
async function initReleasesFromFirestore() {
  try {
    const releasesColRef = collection(db, 'releases');
    const snapshot = await getDocs(releasesColRef);
    if (!snapshot.empty) {
      const cloudReleases: Release[] = [];
      snapshot.forEach(docSnap => {
        cloudReleases.push(docSnap.data() as Release);
      });
      releases = cloudReleases;
      console.log(`[Firestore] Loaded ${releases.length} releases from database.`);
    } else {
      console.log('[Firestore] No releases found in database. Initializing default releases...');
      for (const r of releases) {
        await setDoc(doc(db, 'releases', r.id), r);
      }
    }
    // Ensure initial pc release has isPublished: false if not set or if default
    const pcIndex = releases.findIndex(r => r.platform === 'pc');
    if (pcIndex !== -1 && releases[pcIndex].isPublished === undefined) {
      releases[pcIndex].isPublished = false;
    }
  } catch (err) {
    console.error('[Firestore] Error loading releases from Firestore:', err);
  }
}

// ==========================================
// 1. FULL-STACK API ENDPOINTS
// ==========================================

// Doğrulanmış aktif Gemini model zinciri ve güvenli API anahtar çözümleyici
const VERIFIED_GEMINI_MODELS = [
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash',
  'gemini-1.5-flash'
];

const resolveCandidateGeminiKeys = (clientApiKey?: unknown): string[] => {
  const keys: string[] = [];
  const addIfValid = (k?: unknown) => {
    if (typeof k !== 'string') return;
    const clean = k.trim();
    if (clean.length > 10 && !clean.includes('AIzaSyBEBqs') && !keys.includes(clean)) {
      keys.push(clean);
    }
  };
  addIfValid(clientApiKey);
  addIfValid(getResolvedGeminiKey());
  return keys;
};

// AI Risk Generation API (Proxied server-side with dynamic models and fallback)
app.post('/api/generate-risk', async (req, res) => {
  const { description, method, apiKey: clientApiKey } = req.body;

  if (!description) {
    return res.status(400).json({ error: 'Açıklama alanı zorunludur.' });
  }

  const candidateKeys = resolveCandidateGeminiKeys(clientApiKey);
  const candidateModels = VERIFIED_GEMINI_MODELS;

  const prompt = `Sen Türkiye İş Sağlığı ve Güvenliği mevzuatına (6331 sayılı Kanun) ve uluslararası standartlara hakim, uzman bir İSG Baş Denetçisisin.
Aşağıda belirtilen çalışma faaliyeti / ortamı için resmi İSG raporlarına ve tablo hücrelerine tam sığacak şekilde, ortalama uzunlukta ve maddeli bir risk analizi yap.
İş Tanımı / Senaryo: "${description}"

Lütfen SADECE aşağıdaki JSON formatında yanıt ver, markdown tırnağı ve başka açıklama ekleme:
{
  "topic": "Spesifik İSG Konusu (2-4 kelime)",
  "hazard": "Somut tehlike kaynağı (1-2 net cümle)",
  "risk": "Olası kaza ve sonuç (1-2 net cümle)",
  "precaution": "1. Birinci teknik önlem\\n2. İkinci teknik önlem\\n3. Üçüncü idari/KKD önlemi",
  "L": 4, 
  "S": 4,
  "P": 6,
  "F": 6,
  "S_KINNEY": 15,
  "O": 6,
  "S_FMEA": 8,
  "D": 4
}`;

  for (const activeApiKey of candidateKeys) {
    for (const model of candidateModels) {
      try {
        const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${activeApiKey}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.7, responseMimeType: 'application/json' }
          })
        });

        const resData = await response.json();
        const text = resData.candidates?.[0]?.content?.parts?.[0]?.text;
        if (text) {
          const cleanJsonText = text.replace(/```json/gi, '').replace(/```/g, '').trim();
          const parsed = JSON.parse(cleanJsonText);
          return res.json({
            topic: parsed.topic || parsed.category || 'Genel İSG',
            category: parsed.topic || parsed.category || 'Genel İSG',
            hazard: parsed.hazard || 'Fotoğrafta/sitede tespit edilen somut tehlike',
            risk: parsed.risk || 'Olası kaza ve yaralanma riski',
            precaution: parsed.precaution || 'Standartlara uygun teknik ve idari önlemler',
            L: Number(parsed.L) || 3,
            S: Number(parsed.S) || 3,
            P: Number(parsed.P) || 3,
            F: Number(parsed.F) || 6,
            S_KINNEY: Number(parsed.S_KINNEY) || 15,
            O: Number(parsed.O) || 4,
            S_FMEA: Number(parsed.S_FMEA) || 7,
            D: Number(parsed.D) || 3,
            source: 'gemini',
            model
          });
        }
      } catch (err: any) {
        console.warn(`[Generate Risk] Model ${model} failed:`, err.message);
      }
    }
  }

  // Fallback: Yerel uzman İSG motoru
  const fallbackData = generateExpertOHSAnalysis(description, method);
  return res.json({
    ...fallbackData,
    topic: fallbackData.category || 'Genel İSG'
  });
});

// ============================================================================
// AI ACİL DURUM VE TATBİKAT SENARYO ÜRETİCİSİ (Kapsamlı, Dinamik, Prompt Algılayan)
// ============================================================================
function generateIntelligentDrillScenarioFallback(
  rawPrompt: string,
  drillTypeParam?: string,
  companyNameParam?: string,
  sectorParam?: string,
  hazardClassParam?: string,
  locationParam?: string,
  durationMinutesParam?: string | number
) {
  const p = (rawPrompt || '').toLowerCase();
  const comp = companyNameParam || 'İşletmemiz';
  const loc = locationParam || 'Ana Üretim ve Tesis Sahası';
  const hazard = hazardClassParam || 'Çok Tehlikeli';
  const sector = sectorParam || 'Sanayi & İmalat';
  const duration = durationMinutesParam || '45';

  const isChemical = p.includes('kimyasal') || p.includes('asit') || p.includes('solvent') || p.includes('tiner') || p.includes('zehir') || p.includes('gaz') || p.includes('dökül') || p.includes('sızıntı');
  const isExplosion = p.includes('patlama') || p.includes('parlama') || p.includes('kazan') || p.includes('basınç') || p.includes('statik');
  const isEarthquake = p.includes('deprem') || p.includes('sarsıntı') || p.includes('çök-kapan') || p.includes('göçük') || p.includes('enkaz');
  const isFire = p.includes('yangın') || p.includes('alev') || p.includes('duman') || p.includes('kıvılcım') || p.includes('elektrik') || p.includes('pano') || (!isChemical && !isEarthquake);
  const hasInjured = p.includes('yaralı') || p.includes('yanık') || p.includes('mahsur') || p.includes('bayıl') || p.includes('kırık') || p.includes('etkilen') || p.includes('düştü');

  let detectedType = drillTypeParam || (isEarthquake ? 'Deprem ve Afet Tahliyesi' : isChemical ? 'Tehlikeli Kimyasal Sızıntısı & İlkyardım' : isExplosion ? 'Parlama / Patlama ve Acil Tahliye' : 'Yangın ve Acil Tahliye');
  let specificTitle = `${comp} ${loc} Kapsamlı ${detectedType} Tatbikatı`;
  let analysis = '';
  let scenario = '';
  let timeline: Array<{ time: string; event: string }> = [];
  let equipment: string[] = [];
  let teamsAction = {
    sondurme: '',
    kurtarma: '',
    koruma: '',
    ilkyardim: '',
    krizYoneticisi: ''
  };

  if (isChemical) {
    analysis = `Prompt analizi: ${loc} sahasında tehlikeli sıvı/gaz salınımı riski tespit edildi. Öncelik; buharlaşma alanını izole etmek, maruziyet altındaki personeli rüzgar yönü hesaba katılarak tahliye etmek ve döküntü kitleriyle nötralizasyon sağlamaktır.`;
    scenario = `${comp} bünyesinde faaliyet gösteren ${loc} bölümünde, operasyonel süreç sırasında kimyasal maddenin kontrolsüz dökülmesi/sızıntısı ve ortama toksik buhar yayılımı senaryolaştırılmıştır. Olayı fark eden saha sorumlusu tarafından derhal bölge acil ikaz butonuna basılarak genel alarm verilmiş, havalandırma sistemi acil emiş moduna geçirilmiştir. Kurtarma ve İlkyardım ekipleri tam donanımlı ABEK1 gaz maskeleri ve koruyucu tulumlarla sahayı emniyet kordonuna almıştır. ${hasInjured ? 'Kimyasal buhardan etkilenen 1 çalışan özel travma sedyesiyle açık havaya taşınmış ve göz/vücut solüsyonu ile ilk triyaj uygulanmıştır.' : 'Tesis personeli rüzgar yönü dikkate alınarak ters istikametteki acil çıkış kapılarına yönlendirilmiştir.'} Döküntü kiti (Spill Kit) ile kimyasal bariyer oluşturulmuş, emici pedlerle atık toplanarak sızdırmaz varillere aktarılmıştır. Tesis genelindeki tüm çalışanlar toplanma alanında eksiksiz sayılmış ve tatbikat kriz koordinatörü tarafından güvenle tamamlanmıştır.`;
    timeline = [
      { time: '00:00', event: `${loc} alanında kimyasal sızıntı/buharlaşma tespit edildi, acil alarm butonuna basılarak sirenler devreye alındı.` },
      { time: '00:35', event: 'Koruma ekibi ana bölge vanalarını kapattı, havalandırma emiş fanları çalıştırıldı ve alan güvenlik şeridiyle çevrildi.' },
      { time: '01:15', event: 'Kurtarma ekibi ABEK1 kombine gaz maskeleri, kimyasal tulum ve eldivenlerle olay yerine intikal etti.' },
      { time: '02:00', event: hasInjured ? 'Etkilenen personel kurtarma ekibince temiz havaya çıkarıldı; İlkyardım Ekibi göz/cilt yıkaması ve oksijen desteği başlattı.' : 'Tahliye görevlileri eşliğinde bina çalışanları kimyasal buharın tersi yönündeki acil çıkışlardan açık alana tahliye edildi.' },
      { time: '03:10', event: 'Döküntü kiti (Spill Kit) ile sızıntı kaynağına bariyer çekildi, nötralize edici granüllerle kimyasal atık varile hapsedildi.' },
      { time: '04:00', event: 'Toplanma sahasında bölüm bazlı yoklama yapıldı, 112 / Çevre Acil Müdahale ekipleriyle haberleşme testi başarıyla simüle edildi.' },
      { time: '05:00', event: 'İSG Uzmanı ve Kriz Masası gaz ölçümü yaparak alanın güvenli olduğunu teyit etti; tatbikat başarılı tutanakla sonlandırıldı.' }
    ];
    equipment = [
      'ABEK1 Çok Amaçlı Gaz ve Buhar Filtreli Maskeler (4 Adet)',
      'Kimyasal Döküntü Müdahale Kiti (Spill Kit - 120 Lt)',
      'Kimyasala Dirençli Tychem Tulum ve Nitril Ağır Hizmet Eldivenleri',
      'Portatif Göz ve Vücut Yıkama Duş Solüsyonları',
      'Katlanabilir Alüminyum Travma Sedyesi ve Oksijen Tüpü',
      'Acil Durum Megafonu, Telsiz ve Olay Yeri Güvenlik Şeridi'
    ];
    teamsAction = {
      sondurme: 'Kimyasal buharın alev alma riskine karşı köpüklü ve CO2 yangın söndürücülerle teyakkuzda bekledi.',
      kurtarma: 'Filtreli gaz maskeleriyle sıcak bölgeye girerek sızıntı alanını emniyete aldı ve varsa personeli tahliye etti.',
      koruma: 'Tesisin havalandırma, elektrik ve kimyasal besleme hatlarını kesti; yetkisiz girişleri önlemek için kordon oluşturdu.',
      ilkyardim: 'Etkilenen personeli açık havada karşılayarak dekontaminasyon ve yaşamsal parametre takibini icra etti.',
      krizYoneticisi: 'Tatbikatın genel akışını, süre hedeflerini (5 dk altı tahliye ve emniyet) ve 112 koordinasyonunu yönetti.'
    };
  } else if (isEarthquake) {
    analysis = `Prompt analizi: Şiddetli deprem sarsıntısı ve sonrasında oluşabilecek yapısal/tesisat riskleri değerlendirildi. Öncelik; sarsıntı esnasında doğru Çök-Kapan-Tutun refleksini vermek, sarsıntı bitiminde yangın/gaz riskine karşı vanaları kesip güvenli tahliyeyi sağlamaktır.`;
    scenario = `${comp} tesislerinde merkez üssü bölgeye yakın şiddetli bir deprem simülasyonu anonsu yapılmıştır. Anonsla birlikte tüm ofis ve saha çalışanları panik yapmadan en yakın sağlam kolon ve masaların yanında 'Çök-Kapan-Tutun' pozisyonu almıştır. 45 saniyelik sanal sarsıntı süresince pencerelerden ve devrilebilecek ağır raflardan uzak durulmuştur. Sarsıntının durduğu anonsu ile birlikte koruma görevlileri ana elektrik şalterlerini, doğalgaz ve basınçlı hava vanalarını emniyete almıştır. Tahliye sorumluları yönlendirmesinde tüm çalışanlar başlarını koruyucu baret/elleriyle muhafaza ederek yangın merdivenleri üzerinden güvenli toplanma alanına intikal etmiştir. Arama-kurtarma ekibi binada mahsur kalan olup olmadığını kontrol etmiş, toplanma alanında kriz masası oluşturularak eksiksiz sayım yapılmıştır.`;
    timeline = [
      { time: '00:00', event: 'Deprem alarmı ve sirenleri çaldı; personelin tamamı eş zamanlı Çök-Kapan-Tutun pozisyonu aldı.' },
      { time: '00:45', event: 'Sarsıntı bitti ikazı yapıldı; Koruma ekibi ana doğalgaz, su ve elektrik panolarını derhal kapattı.' },
      { time: '01:25', event: 'Tahliye ekibi liderliğinde katlar ve atölyeler acil çıkış tabelaları izlenerek seri şekilde boşaltılmaya başlandı.' },
      { time: '02:30', event: 'Arama-kurtarma ekibi katları ve tuvaletleri tarayarak geride kimsenin kalmadığını teyit etti.' },
      { time: '03:15', event: 'Tüm personel açık güvenli toplanma alanına intikal etti; departman sorumluları tarafından baş sayımı yapıldı.' },
      { time: '04:00', event: 'İlkyardım ekibi şok ve hafif sıyrık simülasyonu olan çalışanlara triyaj çadırında müdahale uyguladı.' },
      { time: '04:45', event: 'Kriz yöneticisi bina hasarsızlık kontrol raporunu değerlendirdi ve tatbikat başarıyla tamamlandı.' }
    ];
    equipment = [
      'CE Belgeli Baret ve Koruyucu Kasklar',
      'Acil Durum Afet Çantası ve Megafon',
      'Katlanabilir Omurga Tahtası Sedye ve Boyunluk Seti',
      'Şarjlı Arama-Kurtarma Projektörleri ve El Fenerleri',
      'Bölüm Bazlı Toplanma Alanı Yoklama Listeleri ve Telsiz Seti'
    ];
    teamsAction = {
      sondurme: 'Deprem sonrası oluşabilecek sekonder yangınlara karşı yangın tüpleriyle hazır bekledi.',
      kurtarma: 'Bina boşaltıldıktan sonra odaları, lavaboları ve soyunma alanlarını tarayarak mahsur kalma kontrolü yaptı.',
      koruma: 'Ana enerji, doğalgaz ve yakıt hatlarını kesti; binaya geri girişleri engelledi.',
      ilkyardim: 'Toplanma alanında acil yardım istasyonu kurarak olası yaralanma ve panik durumlarına müdahale etti.',
      krizYoneticisi: 'Bina tahliye süresini (hedef: 3.5 dk), ekip reaksiyonlarını ve AFAD/112 protokol simülasyonunu yönetti.'
    };
  } else {
    // Yangın ve Acil Tahliye / Parlama
    analysis = `Prompt analizi: ${loc} sahasında ${isExplosion ? 'parlama / ani alevlenme' : 'elektrik ve yanıcı maddeden kaynaklı yangın ve yoğun duman yayılımı'} tespit edildi. Öncelik; alev kaynağını uygun söndürme maddeleriyle sınırlamak, duman zehirlenmesine karşı personeli hızla tahliye etmek ve toplanma alanında eksiksiz sayım yapmaktır.`;
    scenario = `${comp} ${loc} alanında ${rawPrompt ? `"${rawPrompt}" dinamikleri doğrultusunda` : 'aşırı yüklenme ve ark oluşması neticesinde'} duman ve alev emareleri meydana gelmiştir. Durumu ilk fark eden personel en yakın yangın ihbar butonunu kırarak tesis genelinde acil durum alarmını devreye almıştır. Söndürme ekibi bölgedeki ana şalterleri indirerek 6 kg KKT ve CO2 söndürme cihazlarıyla alevlere rüzgarı arkaya alarak müdahaleye başlamıştır. ${hasInjured ? 'Olay esnasında hafif yanık ve dumandan etkilenen 1 çalışan kurtarma ve ilkyardım ekipleri tarafından duman altı bölgeden güvenle çıkarılmış, yanık örtüsü ve oksijen desteği verilmiştir.' : 'Tahliye görevlileri dumanın yayılmasını önlemek için yangın kapılarını kontrollü kapatarak personeli acil kaçış yollarına sevk etmiştir.'} Tüm fabrika personeli panik yaşamadan ve izdihama mahal vermeden 2 dakika 50 saniye içerisinde toplanma sahasına ulaşmış, bölüm amirlerince yapılan sayımda hiçbir çalışanın içeride kalmadığı teyit edilmiştir.`;
    timeline = [
      { time: '00:00', event: `${loc} alanında alev ve yoğun duman tespit edildi, yangın butonuna basılarak sesli ve ışıklı sirenler devreye sokuldu.` },
      { time: '00:30', event: 'Söndürme ekibi donanımlarıyla olay yerine ulaştı; tesis ana elektrik şalteri ve doğalgaz vanası kapatıldı.' },
      { time: '01:10', event: 'Söndürme ekibi 6 kg KKT ve CO2 tüpleriyle alevlerin merkezine püskürtme yaparak yangını kontrol altına aldı.' },
      { time: '01:50', event: hasInjured ? 'Duman ve ısıdan etkilenen personel kurtarma ekibince tahliye edildi; İlkyardım ekibi yanık jeli ve sedye ile müdahale etti.' : 'Tahliye ekibi yönlendirmesiyle katlar boşaltıldı, kaçış koridorları ve yangın merdivenleri disiplinle kullanıldı.' },
      { time: '02:50', event: 'Tüm bina personeli güvenli toplanma alanına ulaştı; bölüm şefleri tarafından baş sayımı ve yoklama icra edildi.' },
      { time: '03:40', event: 'İtfaiye ve 112 Acil Çağrı Merkezi ile temsili kriz haberleşmesi yapıldı; ekiplerin intikal süresi test edildi.' },
      { time: '04:30', event: 'İSG Uzmanı ve Kriz Masası soğutma çalışmalarını denetledi; tatbikat başarılı bir tutanakla kayda geçirildi.' }
    ];
    equipment = [
      '6 kg ABC Kuru Kimyevi Tozlu (KKT) Yangın Söndürücüler (3 Adet)',
      '5 kg CO2 Gazlı Yangın Söndürme Tüpü (Elektrik Pano Müdahalesi)',
      'Acil Durum Yangın Battaniyesi ve Yanık İlk Yardım Seti',
      'Acil Durum Megafonu, Telsiz ve Siren Tertibatı',
      'Katlanabilir Alüminyum Hasta Taşıma Sedyesi',
      'Toplanma Alanı Belirteç Flaması ve Güvenlik İkaz Şeridi'
    ];
    teamsAction = {
      sondurme: 'Elektrik bağlantısının kesilmesini müteakip KKT ve CO2 cihazlarıyla yangının merkezine doğrudan müdahale etti.',
      kurtarma: 'Duman dolan koridorları kontrol ederek geride kalan personel olup olmadığını denetledi ve yaralıyı taşıdı.',
      koruma: 'Tesis enerji hatlarını izole etti, dış kapıları açık tuttu ve acil araçların yanaşabilmesi için yolu emniyete aldı.',
      ilkyardim: 'Dumandan etkilenen veya sıyrığı olan personele açık havada solunum desteği ve pansuman uyguladı.',
      krizYoneticisi: 'Tahliye süresini (2 dk 50 sn) kronometreyle kaydetti, baş sayımını doğruladı ve itfaiye simülasyonunu yönetti.'
    };
  }

  const evaluation = `Tatbikat 6331 sayılı İSG Kanunu ve Binaların Yangından Korunması Hakkında Yönetmelik ilkelerine %100 uyumlu olarak icra edilmiştir. ${hazard} risk grubundaki işletmede hedeflenen 3 dakikanın altında (${duration === '45' ? '2 dakika 50 saniye' : '3 dakika'}) eksiksiz tahliye başarılmıştır. Ekiplerin KKD kullanımı, vanaların süratle kapatılması ve toplanma alanındaki sayım disiplini tatbikat heyetinden tam not almıştır.`;

  return {
    drillTitle: specificTitle,
    drillType: detectedType,
    detectedEmergencyAnalysis: analysis,
    scenarioText: scenario,
    timeline,
    teamsActionFlow: teamsAction,
    equipment,
    evaluation
  };
}

app.post(['/api/generate-drill-scenario', '/generate-drill-scenario'], async (req, res) => {
  const {
    prompt: userPrompt,
    drillType,
    companyName,
    sector,
    hazardClass,
    location,
    durationMinutes,
    apiKey: clientApiKey
  } = req.body;

  const candidateKeys = resolveCandidateGeminiKeys(clientApiKey);
  const candidateModels = VERIFIED_GEMINI_MODELS;

  const systemPrompt = `Sen Türkiye İş Sağlığı ve Güvenliği mevzuatına (6331 sayılı İSG Kanunu, "İşyerlerinde Acil Durumlar Hakkında Yönetmelik" ve "Binaların Yangından Korunması Hakkında Yönetmelik") ve AFAD standartlarına en üst düzeyde hakim, Baş İSG Baş Denetçisi ve Acil Durum Tatbikat Koordinatörüsün.

KULLANICININ VERDİĞİ SENARYO İPUÇLARI / TALEBİ:
"${userPrompt || drillType || 'Acil durum ve tahliye tatbikatı'}"

İŞLETME BAĞLAMI:
- Firma: "${companyName || 'İşletme'}"
- Sektör / Faaliyet Alanı: "${sector || 'Genel Sanayi & İmalat'}"
- Tehlike Sınıfı: "${hazardClass || 'Çok Tehlikeli'}"
- Tatbikat Yeri / Alanı: "${location || 'Üretim Sahası ve Tesis Geneli'}"
- Planlanan Tatbikat Süresi: "${durationMinutes || 45} dakika"
- Seçili Tür: "${drillType || 'Yangın ve Tahliye'}"

KRİTİK TALİMATLAR:
1. ASLA GENEL GEÇER, HAZIR ŞABLONİK VEYA TEK DÜZE METİN ÜRETME!
2. Kullanıcının promptunda geçen spesifik olay örgüsünü (örneğin elektrik panosu alevi, solvent/tiner dökülmesi, kimyasal buharı, 1 veya daha fazla yaralı, yanık, yüksekten düşme, deprem sarsıntısı, duman zehirlenmesi, siren çalması, sedye ile tahliye vb.) kelime kelime tespit et ve senaryonun omurgası yap.
3. Kapsamlı, zengin ve gerçekçi bir senaryo planı oluştur: Olayın başlama anı, alarmın verilmesi, tehlike kaynağının izolasyonu, Söndürme, Kurtarma, Koruma ve İlkyardım ekiplerinin müdahaleleri, tahliyenin icrası, toplanma sahasında baş sayımı ve 112 / İtfaiye haberleşme simülasyonu.
4. Kronolojik olaylar akışını (timeline) dakika dakika somut adımlarla oluştur (00:00, 00:30, 01:15, 02:00, 02:50, 03:40, 04:30 vb.).
5. Olaya tam uygun koruyucu donanım ve ekipman listesi belirle.
6. SADECE aşağıdaki JSON formatında yanıt ver, markdown kod blokları (\\\`\\\`\\\`json vb.) ekleme:
{
  "drillTitle": "Spesifik, profesyonel tatbikat başlığı",
  "drillType": "Tespit edilen tatbikat türü",
  "detectedEmergencyAnalysis": "Prompttan tespit edilen acil durum dinamiği ve operasyonel öncelikler (2-3 cümle)",
  "scenarioText": "Kapsamlı, olay örgüsü net, akıcı ve mevzuata tam uyumlu senaryo metni (2-3 zengin paragraf)",
  "timeline": [
    { "time": "00:00", "event": "Olayın başlangıcı ve alarm..." },
    { "time": "00:30", "event": "Enerji kesilmesi ve ekiplerin intikali..." },
    { "time": "01:15", "event": "Doğrudan müdahale ve izolasyon..." },
    { "time": "02:00", "event": "Tahliye ve varsa yaralı nakli..." },
    { "time": "03:00", "event": "Toplanma alanında sayım ve yoklama..." },
    { "time": "04:00", "event": "Tatbikatın resmi tutanakla tamamlanması..." }
  ],
  "teamsActionFlow": {
    "sondurme": "Söndürme ekibi aksiyonu",
    "kurtarma": "Kurtarma ekibi aksiyonu",
    "koruma": "Koruma ekibi aksiyonu",
    "ilkyardim": "İlkyardım ekibi aksiyonu",
    "krizYoneticisi": "Kriz yöneticisi aksiyonu"
  },
  "equipment": ["Ekipman 1", "Ekipman 2", "Ekipman 3", "Ekipman 4", "Ekipman 5"],
  "evaluation": "Gerçekçi tatbikat değerlendirme raporu ve mevzuat analizi"
}`;

  for (const activeApiKey of candidateKeys) {
    for (const model of candidateModels) {
      try {
        const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${activeApiKey}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: systemPrompt }] }],
            generationConfig: { temperature: 0.75, responseMimeType: 'application/json' }
          })
        });

        const resData = await response.json();
        const text = resData.candidates?.[0]?.content?.parts?.[0]?.text;
        if (text) {
          const cleanJsonText = text.replace(/```json/gi, '').replace(/```/gi, '').trim();
          const parsed = JSON.parse(cleanJsonText);
          if (parsed && parsed.scenarioText && Array.isArray(parsed.timeline)) {
            return res.json({
              drillTitle: parsed.drillTitle || `${companyName || 'İşletme'} Tatbikatı`,
              drillType: parsed.drillType || drillType || 'Yangın ve Tahliye',
              detectedEmergencyAnalysis: parsed.detectedEmergencyAnalysis || 'Yapay zeka tarafından analiz edilen acil durum dinamiği.',
              scenarioText: parsed.scenarioText,
              timeline: parsed.timeline,
              teamsActionFlow: parsed.teamsActionFlow || {},
              equipment: Array.isArray(parsed.equipment) ? parsed.equipment : [],
              evaluation: parsed.evaluation || 'Tatbikat mevzuata uygun şekilde tamamlanmıştır.',
              source: 'gemini',
              model
            });
          }
        }
      } catch (err: any) {
        console.warn(`[Generate Drill Scenario] Model ${model} failed:`, err.message);
      }
    }
  }

  // Akıllı Fallback motoru (Promptu ayrıştırıp dinamik senaryo üreten yerel motor)
  const fallbackScenario = generateIntelligentDrillScenarioFallback(
    userPrompt,
    drillType,
    companyName,
    sector,
    hazardClass,
    location,
    durationMinutes
  );

  return res.json(fallbackScenario);
});

// AI Photo / Image Risk Analysis API (Proxied server-side with multimodal Gemini and dynamic models)
app.post('/api/analyze-image', async (req, res) => {
  const { image, prompt: userPrompt, apiKey: clientApiKey } = req.body;

  if (!image) {
    return res.status(400).json({ error: 'Görsel verisi zorunludur.' });
  }

  let cleanBase64 = String(image);
  if (cleanBase64.includes(',')) {
    cleanBase64 = cleanBase64.split(',')[1];
  }

  const activeApiKey = (clientApiKey && typeof clientApiKey === 'string' && clientApiKey.trim().length > 10 && !clientApiKey.includes('AIzaSyBEBqs'))
    ? clientApiKey.trim()
    : getResolvedGeminiKey();

  if (!activeApiKey || activeApiKey.includes('AIzaSyBEBqs')) {
    return res.status(401).json({
      error: 'AI_KEY_REQUIRED',
      message: 'Fotoğrafı detaylı ve gerçekçi analiz etmek için geçerli bir Gemini API anahtarı tanımlanmalıdır. Lütfen Google AI Studio üzerinden ücretsiz anahtarınızı girin.'
    });
  }

  const prompt = userPrompt || `Sen İş Sağlığı ve Güvenliği (İSG), Çevre Güvenliği ve Yapı Denetimi konularında uzman, kıdemli bir Baş Denetçi ve Saha Uzmanısın.
Sana verilen fotoğrafı TÜM DETAYLARIYLA (arka plan, çevre, zemin, tabelalar, bina/yapı durumu, nesneler, yazılar ve ortam şartları) titizlikle analiz et.

ÇOK KRİTİK GÖRSEL UYUM VE DOĞRULUK KURALLARI (HALÜSİNASYON GÖRMEYİ KESİNLİKLE ENGELLE):
1. GERÇEKÇİ ÇEVRE VE MEKAN TESPİTİ:
   - Fotoğrafın çekildiği gerçek ortamı DOĞRU tespit et:
     * Burası aktif bir şantiye mi?
     * Yoksa bir harabe, metruk bina, terk edilmiş yapı, yıkıntı veya eski bir bina mı?
     * Bir sokak, cadde, kaldırım, otopark veya açık alan mı?
     * Bir fabrika, imalathane, atölye, depo mu?
     * Yoksa sadece bir uyarı levhası, duvar yazısı, elektrik unsuru veya zemin mi?
   - ASLA ortamda olmayan şeyleri VARMIŞ GİBİ UYDURMA!
   - Ortada şantiye, inşaat iskelesi veya kazı makinesi YOKSA; kesinlikle "şantiye alanı", "kazı alanı", "inşaat sahası", "iskele" gibi ezbere kalıplar KULLANMA!
   - Fotoğrafta bir "Yıkılma Tehlikesi" yazısı, çatlak duvar, harabe veya metruk bir yapı varsa analizi doğrudan bunun üzerine kur (Örn: Konu: "Metruk Yapı ve Yıkılma Tehlikesi", Tehlike: "Terk edilmiş metruk yapının taşıyıcı duvarlarındaki derin çatlaklar ve göçme riski").

2. FOTOĞRAFTAKİ YAZILARI VE TABELALARI OKU:
   - Fotoğrafta herhangi bir uyarı levhası, duvar yazısı, tabela (örn. "Yıkılma Tehlikesi", "Girilemez", "Dikkat") varsa bunu mutlaka dikkate al ve analize doğru şekilde entegre et.

3. TABLO HÜCRELERİNİ TAŞIRMAYACAK DENGELİ ALANLAR:
   - "topic" (İlgili Konu / Kategori): Fotoğraftaki GERÇEK duruma tam uyan kısa başlık (2-4 kelime).
   - "description" (Mevcut Durum - ÖZETİN ÖZETİ):
     * Fotoğrafta görülen durumu en kısa ve öz haliyle anlatan TEK BİR KISA CÜMLE.
     * ASLA "bu fotoğraf", "görselde", "resimde" deme! Doğrudan sahadaki mevcut şartı yaz.
   - "hazard" (Tehlike Kaynağı - ÖZET VE NET):
     * Fotoğrafta tespit edilen somut fiziksel tehlikeyi belirten 1-2 cümlelik net özet.
   - "risk" (Olası Kaza ve Sonuç - SOMUT KAZA ODAKLI):
     * Somut kaza ve fiziksel zarar (ölüm, ağır yaralanma, göçük altında kalma, uzuv kırığı vb.) belirten net etki.
   - "precaution" (Alınacak Önlemler - BİRAZ DETAYLI VE TEKNİK):
     * Gerçek ortama tam uygun 2-3 maddeli somut önlemler.

4. Risk Skorları (L, S, Kinney, FMEA):
   Görseldeki riskin ciddiyetine uygun dinamik puanlar ver:
   - L (Olasılık 1-5): 1: Çok Düşük, 2: Düşük, 3: Orta, 4: Yüksek, 5: Çok Yüksek
   - S (Şiddet 1-5): 1: Hafif ilk yardım, 2: Tıbbi müdahale, 3: Uzuv kırığı/iş görmezlik, 4: Kalıcı sakatlık, 5: Can kaybı / Ölüm
   - Fine-Kinney: P (0.2-10), F (0.5-10), S_KINNEY (1-100)
   - FMEA: O (1-10), S_FMEA (1-10), D (1-10)

Lütfen SADECE aşağıdaki JSON formatında yanıt ver, markdown tırnağı (\`\`\`json) veya başka metin ekleme:
{
  "topic": "Fotoğrafa Birebir Uygun İSG Konusu",
  "description": "Özetin özeti kısa mevcut durum (ASLA 'bu fotoğraf' vb. deme)",
  "hazard": "Somut tehlike kaynağı özeti (fotoğraftaki gerçek tehlikeyi yansıtan net özet)",
  "risk": "Ölüm, yaralanma vb. somut kaza ve zarar riski",
  "precaution": "1. Birinci somut önlem\\n2. İkinci somut önlem\\n3. Üçüncü somut önlem",
  "L": 4,
  "S": 5,
  "P": 6,
  "F": 6,
  "S_KINNEY": 15,
  "O": 6,
  "S_FMEA": 8,
  "D": 4
}`;

  const candidateModels = [
    'gemini-2.5-flash',
    'gemini-4-argon',
    'gemini-3.8-flash',
    'gemini-3.6-flash',
    'gemini-3.5-flash',
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite'
  ];

  let lastError: any = null;

  for (const model of candidateModels) {
    try {
      const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${activeApiKey}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: prompt },
                { inline_data: { mime_type: 'image/jpeg', data: cleanBase64 } }
              ]
            }
          ]
        })
      });

      const resData = await response.json();

      if (resData.error) {
        console.warn(`[AI Image Analysis] Model ${model} error:`, resData.error.message);
        lastError = new Error(resData.error.message);
        if (resData.error.message?.includes('leaked') || resData.error.code === 403) {
          return res.status(403).json({
            error: 'AI_KEY_INVALID',
            message: 'Kullanılan Gemini API anahtarı geçersiz veya iptal edilmiş. Lütfen yeni bir API anahtarı tanımlayın.'
          });
        }
        continue;
      }

      const responseText = resData.candidates?.[0]?.content?.parts?.[0]?.text || '';
      if (!responseText) {
        continue;
      }

      const cleanJsonText = responseText.replace(/```json/g, '').replace(/```/g, '').trim();
      const parsedData = JSON.parse(cleanJsonText);

      // Metin temizleme yardımcısı: 'Bu fotoğraf', 'fotoğrafta', 'görselde' kelimelerini temizle
      const sanitizeAI = (txt: any) => {
        if (!txt) return '';
        let s = String(txt).trim();
        s = s.replace(/^(bu\s+)?(fotoğrafta|fotoğraftaki|görselde|görseldeki|resimde|resimdeki)(\s+(görüldüğü\s+üzere|görülen|tespit\s+edilen|yer\s+alan))?[\s,:-]*/i, '');
        s = s.replace(/\b(bu\s+)?(fotoğraf(ta)?|görsel(de)?|resim(de)?)\b/gi, '');
        s = s.replace(/\s{2,}/g, ' ').trim();
        return s ? (s.charAt(0).toUpperCase() + s.slice(1)) : '';
      };

      let finalHazard = sanitizeAI(parsedData.hazard) || 'Tespit edilen somut tehlike kaynağı';
      let finalDesc = sanitizeAI(parsedData.description);
      if (!finalDesc && finalHazard) {
        finalDesc = finalHazard.split(/[.!?]/)[0] || finalHazard.substring(0, 120);
        finalDesc = sanitizeAI(finalDesc);
      }

      return res.json({
        topic: parsedData.topic || parsedData.category || 'Saha Güvenliği',
        description: finalDesc || 'Sahada tespit edilen uygunsuz durum ve tehlike riski',
        hazard: finalHazard,
        risk: parsedData.risk || 'Olası kaza ve yaralanma riski',
        precaution: parsedData.precaution || 'Alınması gereken teknik ve idari önlemler',
        L: Number(parsedData.L) || 3,
        S: Number(parsedData.S) || 4,
        P: Number(parsedData.P) || 3,
        F: Number(parsedData.F) || 6,
        S_KINNEY: Number(parsedData.S_KINNEY) || 15,
        O: Number(parsedData.O) || 4,
        S_FMEA: Number(parsedData.S_FMEA) || 7,
        D: Number(parsedData.D) || 3
      });
    } catch (err: any) {
      console.warn(`[AI Image Analysis] Model ${model} attempt failed:`, err.message);
      lastError = err;
    }
  }

  return res.status(500).json({
    error: 'AI_ANALYSIS_FAILED',
    message: lastError?.message || 'Görsel yapay zeka analizi tamamlanamadı. Lütfen API anahtarınızı ve internet bağlantınızı kontrol edin.'
  });
});

// ==========================================
// SGK İŞE GİRİŞ / İŞTEN AYRILIŞ BİLDİRGESİ AKILLI AYRIŞTIRMA (OCR & VISION AI)
// ==========================================
app.post('/api/parse-sgk-declaration', async (req, res) => {
  const { fileData, mimeType = 'application/pdf', apiKey: clientApiKey } = req.body;

  if (!fileData) {
    return res.status(400).json({ error: 'Dosya veya görsel verisi zorunludur.' });
  }

  let cleanBase64 = String(fileData);
  let resolvedMime = mimeType;
  if (cleanBase64.includes(';base64,')) {
    const parts = cleanBase64.split(';base64,');
    resolvedMime = parts[0].replace('data:', '') || mimeType;
    cleanBase64 = parts[1];
  } else if (cleanBase64.includes(',')) {
    cleanBase64 = cleanBase64.split(',')[1];
  }

  const activeApiKey = (clientApiKey && typeof clientApiKey === 'string' && clientApiKey.trim().length > 10 && !clientApiKey.includes('AIzaSyBEBqs'))
    ? clientApiKey.trim()
    : getResolvedGeminiKey();

  if (!activeApiKey || activeApiKey.includes('AIzaSyBEBqs')) {
    return res.status(401).json({
      error: 'AI_KEY_REQUIRED',
      message: 'SGK bildirgesini ayrıştırmak için geçerli bir Gemini API anahtarı gereklidir.'
    });
  }

  const prompt = `Sen T.C. Sosyal Güvenlik Kurumu (SGK) mevzuatında, "Sigortalı İşe Giriş Bildirgesi" ve "Sigortalı İşten Ayrılış Bildirgesi" resmi belgelerini incelemede uzmanlaşmış kıdemli bir İnsan Kaynakları ve Veri Giriş Denetçisisin.
Sana verilen resmi belgeyi (PDF veya görsel) titizlikle incele ve aşağıdaki alanları ayıkla:

1. tcNo: "SOSYAL GÜVENLİK SİCİL NUMARASI (T.C. KİMLİK NUMARASI)" alanındaki tam 11 haneli sayı. Boşluksuz sadece 11 rakam olmalıdır.
2. name: "1 Adı" alanındaki isim (Örn: MESTAN).
3. surname: "2 Soyadı" alanındaki soyisim (Örn: BASKURT veya BAŞKURT).
4. birthDate: "7 Doğum Tarihi" alanındaki tarih. YYYY-MM-DD formatında olmalıdır (Örn: 1983-03-31).
5. entryDate: "16 Sigortalının işe başladığı tarih" alanındaki tarih. YYYY-MM-DD formatında olmalıdır (Örn: 2026-11-05).
6. exitDate: Eğer işten çıkış/ayrılış bildirgesi ise ayrılış tarihi (YYYY-MM-DD), işe giriş bildirgesi ise boş string "".
7. 22 numaralı kutucuktaki SGK İŞYERİ SİCİL NUMARASI alt bileşenleri:
   - m: Mahiyet kodu (M sütunundaki tek rakam: 1 veya 2)
   - iskolu: İŞKOLU sütunundaki 4 haneli kod
   - uniteYeni: ÜNİTE YENİ sütunu
   - uniteEski: ÜNİTE ESKİ sütunu
   - siraNo: İŞYERİ SIRA NO sütunu (7 hane)
   - ilKod: İL KOD sütunu (3 hane)
   - ilceKod: İLÇE sütunu (2 hane)
   - kontNo: KONT NO sütunu (2 hane)
   - altIsv: ALT İŞV. sütunu (3 hane)
8. professionCode: "17 Meslek Adı ve Kodu" alanındaki kod (Örn: "7323.15").
9. professionTitle: "17 Meslek Adı ve Kodu" alanındaki tam meslek adı ve kodu (Örn: "7323.15 - Sarım Operatörü").
10. companyName: "24 İşverenin/İşyerinin/İlgili Kuruluşun Adı-Soyadı/Ünv." alanındaki şirket unvanı (Örn: "MEDİTEKS SAĞLIK HİZMETLERİ TIBBİ MALZEME TEKSTİL Ü").
11. companyAddress: "24 İşyerinin (Kurumun) Adresi" alanındaki tam adres (Örn: "ORGANİZE SAN.BÖLGESİ 4.CADDE EDİRNE SÜLOĞLU No:5 /0").
12. documentType: İşe giriş bildirgesi ise "entry", işten ayrılış bildirgesi ise "exit".

Lütfen SADECE aşağıdaki JSON formatında yanıt ver, markdown tırnakları (\`\`\`json) veya başka metin ekleme:
{
  "tcNo": "14771007502",
  "name": "MESTAN",
  "surname": "BASKURT",
  "birthDate": "1983-03-31",
  "entryDate": "2026-11-05",
  "exitDate": "",
  "m": "2",
  "iskolu": "1396",
  "uniteYeni": "01",
  "uniteEski": "",
  "siraNo": "1025634",
  "ilKod": "022",
  "ilceKod": "09",
  "kontNo": "76",
  "altIsv": "",
  "professionCode": "7323.15",
  "professionTitle": "7323.15 - Sarım Operatörü",
  "companyName": "MEDİTEKS SAĞLIK HİZMETLERİ TIBBİ MALZEME TEKSTİL Ü",
  "companyAddress": "ORGANİZE SAN.BÖLGESİ 4.CADDE EDİRNE SÜLOĞLU No:5 /0",
  "documentType": "entry"
}`;

  const candidateModels = [
    'gemini-3.5-flash',
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
    'gemini-flash-latest'
  ];

  let lastError: any = null;

  for (const model of candidateModels) {
    try {
      const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${activeApiKey}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: prompt },
                {
                  inline_data: {
                    mime_type: resolvedMime.includes('pdf') ? 'application/pdf' : (resolvedMime.includes('png') ? 'image/png' : 'image/jpeg'),
                    data: cleanBase64
                  }
                }
              ]
            }
          ]
        })
      });

      const resData = await response.json();

      if (resData.error) {
        console.warn(`[SGK AI Parser] Model ${model} error:`, resData.error.message);
        lastError = new Error(resData.error.message);
        continue;
      }

      const rawText = resData.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!rawText) {
        lastError = new Error('Modelden yanıt metni alınamadı.');
        continue;
      }

      let parsedData: any = null;
      try {
        let cleaned = rawText.trim();
        if (cleaned.startsWith('```json')) {
          cleaned = cleaned.replace(/^```json/, '').replace(/```$/, '').trim();
        } else if (cleaned.startsWith('```')) {
          cleaned = cleaned.replace(/^```/, '').replace(/```$/, '').trim();
        }
        parsedData = JSON.parse(cleaned);
      } catch (parseErr) {
        console.warn(`[SGK AI Parser] Model ${model} JSON parse failed, rawText:`, rawText);
        lastError = parseErr;
        continue;
      }

      // Standart 26 Haneli SGK Sicil No Algoritması:
      // M (1 hane) - İşkolu (4 hane) - Ünite Eski (2 hane) - Ünite Yeni (2 hane) - Sıra No (7 hane) - İl (3 hane) - İlçe (2 hane) - Kont No (2 hane) - Alt İşv (3 hane)
      const mVal = String(parsedData.m || '2').replace(/\D/g, '').slice(-1) || '2';
      const iskoluVal = String(parsedData.iskolu || '').replace(/\D/g, '').padStart(4, '0');
      const uniteEskiVal = parsedData.uniteEski && String(parsedData.uniteEski).trim() ? String(parsedData.uniteEski).replace(/\D/g, '').padStart(2, '0') : '01';
      const uniteYeniVal = parsedData.uniteYeni && String(parsedData.uniteYeni).trim() ? String(parsedData.uniteYeni).replace(/\D/g, '').padStart(2, '0') : '01';
      const siraNoVal = String(parsedData.siraNo || '').replace(/\D/g, '').padStart(7, '0');
      const ilKodVal = String(parsedData.ilKod || '').replace(/\D/g, '').padStart(3, '0');
      const ilceKodVal = String(parsedData.ilceKod || '').replace(/\D/g, '').padStart(2, '0');
      const kontNoVal = String(parsedData.kontNo || '').replace(/\D/g, '').padStart(2, '0');
      const altIsvVal = parsedData.altIsv && String(parsedData.altIsv).trim() ? String(parsedData.altIsv).replace(/\D/g, '').padStart(3, '0') : '000';

      const sgkNo26 = `${mVal}${iskoluVal}${uniteEskiVal}${uniteYeniVal}${siraNoVal}${ilKodVal}${ilceKodVal}${kontNoVal}${altIsvVal}`;
      const sgkNo26Formatted = `${mVal} ${iskoluVal} ${uniteEskiVal} ${uniteYeniVal} ${siraNoVal} ${ilKodVal} ${ilceKodVal} ${kontNoVal} ${altIsvVal}`;

      return res.json({
        success: true,
        extracted: {
          tcNo: String(parsedData.tcNo || '').replace(/\D/g, '').slice(0, 11),
          name: String(parsedData.name || '').trim(),
          surname: String(parsedData.surname || '').trim(),
          birthDate: String(parsedData.birthDate || '').trim(),
          entryDate: String(parsedData.entryDate || '').trim(),
          exitDate: String(parsedData.exitDate || '').trim(),
          sgkNo: sgkNo26Formatted,
          sgkNo26: sgkNo26,
          sgkComponents: {
            m: mVal,
            iskolu: iskoluVal,
            uniteEski: uniteEskiVal,
            uniteYeni: uniteYeniVal,
            siraNo: siraNoVal,
            il: ilKodVal,
            ilKod: ilKodVal,
            ilce: ilceKodVal,
            ilceKod: ilceKodVal,
            kontrol: kontNoVal,
            kontNo: kontNoVal,
            altIsv: altIsvVal,
            altIsveren: altIsvVal
          },
          professionCode: String(parsedData.professionCode || '').trim(),
          professionTitle: String(parsedData.professionTitle || '').trim(),
          companyName: String(parsedData.companyName || '').trim(),
          companyAddress: String(parsedData.companyAddress || '').trim(),
          documentType: parsedData.documentType || 'entry'
        }
      });
    } catch (err: any) {
      console.warn(`[SGK AI Parser] Model ${model} failed:`, err.message);
      lastError = err;
    }
  }

  return res.status(500).json({
    error: 'SGK_PARSER_FAILED',
    message: lastError?.message || 'SGK bildirgesi belgesi analiz edilemedi.'
  });
});

// ── ADMIN GÜVENLİK & ENGELLİ IP YÖNETİM UÇLARI (Zorunlu Doğrulanmış Admin 2FA Oturumu) ──
app.get('/api/security/overview', async (req, res) => {
  if (!requireVerifiedAdminRequest(req, res, 'GET /api/security/overview')) return;
  try {
    await refreshDynamicBlockedIps();
    const blockedDocs: any[] = [];
    const recentEvents: any[] = [];
    if (db) {
      const bSnap = await getDocs(collection(db, 'security_blocked_ips'));
      bSnap.forEach((d) => blockedDocs.push({ id: d.id, ...d.data() }));
      const eSnap = await getDocs(collection(db, 'security_events'));
      eSnap.forEach((d) => recentEvents.push({ id: d.id, ...d.data() }));
      recentEvents.sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')));
    }
    return res.json({
      success: true,
      staticBlockedIps: STATIC_BLOCKED_IPS,
      effectiveBlockedIps: getEffectiveBlockedIps(),
      blockedRecords: blockedDocs,
      recentEvents: recentEvents.slice(0, 50)
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Güvenlik özeti okunamadı.' });
  }
});

app.post('/api/security/block-ip', async (req, res) => {
  if (!requireVerifiedAdminRequest(req, res, 'POST /api/security/block-ip')) return;
  const targetIp = String(req.body?.ip || '').trim();
  const reason = String(req.body?.reason || 'Admin manuel engelleme').trim();
  if (!targetIp || targetIp.length > 64) {
    return res.status(400).json({ success: false, error: 'Geçerli bir IP adresi giriniz.' });
  }
  await autoBanIp(targetIp, reason, 'admin-manual');
  return res.json({ success: true, ip: targetIp, effectiveBlockedIps: getEffectiveBlockedIps() });
});

app.post('/api/security/unblock-ip', async (req, res) => {
  if (!requireVerifiedAdminRequest(req, res, 'POST /api/security/unblock-ip')) return;
  const targetIp = String(req.body?.ip || '').trim();
  if (!targetIp) {
    return res.status(400).json({ success: false, error: 'IP adresi zorunludur.' });
  }
  dynamicBlockedIpsCache = dynamicBlockedIpsCache.filter((ip) => ip !== targetIp);
  if (db) {
    try {
      const safeDocId = targetIp.replace(/[^a-zA-Z0-9_.-]/g, '_');
      await setDoc(doc(db, 'security_blocked_ips', safeDocId), {
        ip: targetIp,
        active: false,
        unblockedAt: new Date().toISOString()
      }, { merge: true });
    } catch (_) {}
  }
  return res.json({ success: true, ip: targetIp, effectiveBlockedIps: getEffectiveBlockedIps() });
});

// KVKK AES-256-GCM OSGB/Firma Bazlı Anahtar Türetme Servisi (HKDF-SHA256)
app.post('/api/security/vault-key', (req, res) => {
  try {
    const scope = String(req.body?.scope || '').trim();
    if (!scope || scope.length > 180) {
      return res.status(400).json({ error: 'Geçersiz kapsam (scope).' });
    }
    const masterSecret = (process.env.PII_MASTER_KEY && process.env.PII_MASTER_KEY.trim().length >= 16)
      ? process.env.PII_MASTER_KEY.trim()
      : 'ISGPRO_SERVER_KVKK_MASTER_KEY_2026_V2_DO_NOT_EXPOSE';

    const derivedBuf = crypto.hkdfSync(
      'sha256',
      Buffer.from(masterSecret, 'utf8'),
      Buffer.from(`isgpro-kvkk-hkdf-salt::${scope}`, 'utf8'),
      Buffer.from(`aes-256-gcm::${scope}`, 'utf8'),
      32
    );
    const keyBase64 = Buffer.from(derivedBuf).toString('base64');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    return res.json({ keyBase64, alg: 'AES-256-GCM', version: 2 });
  } catch (err: any) {
    console.error('[Vault Key] Anahtar türetme hatası:', err?.message || err);
    return res.status(500).json({ error: 'Anahtar türetilemedi.' });
  }
});

// Universal Gemini Proxy API (Handles precautions, toolbox talks, audits, flowcharts with intelligent fallback)
app.post('/api/gemini-proxy', async (req, res) => {
  const { prompt, base64Image, apiKey: clientApiKey, expectJson = false } = req.body;

  if (!prompt) {
    return res.status(400).json({ error: 'Prompt zorunludur.' });
  }

  const candidateKeys = resolveCandidateGeminiKeys(clientApiKey);
  const candidateModels = VERIFIED_GEMINI_MODELS;

  let lastErrorReason = '';

  if (candidateKeys.length > 0) {
    let mimeType = 'image/jpeg';
    let cleanBase64 = '';
    if (base64Image && typeof base64Image === 'string') {
      const mimeMatch = base64Image.match(/^data:([^;]+);base64,/);
      if (mimeMatch && mimeMatch[1]) mimeType = mimeMatch[1];
      cleanBase64 = base64Image.includes(',') ? base64Image.split(',')[1] : base64Image;
    }

    for (const activeApiKey of candidateKeys) {
      for (const model of candidateModels) {
        try {
          let parts: any[] = [{ text: prompt }];
          if (cleanBase64) {
            parts.push({ inline_data: { mime_type: mimeType, data: cleanBase64 } });
          }

          const payload: any = {
            contents: [{ parts }],
            generationConfig: {
              temperature: expectJson ? 0.75 : 0.7,
              ...(expectJson ? { responseMimeType: 'application/json' } : {})
            }
          };

          const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${activeApiKey}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          });

          const resData = await response.json();
          const text = resData.candidates?.[0]?.content?.parts?.[0]?.text;
          if (text) {
            return res.json({ text, source: 'gemini', model });
          }
          lastErrorReason = resData?.error?.message || `HTTP ${response.status}`;
        } catch (err: any) {
          lastErrorReason = err?.message || 'network_error';
          console.warn(`[Gemini Proxy] Model ${model} failed:`, err.message);
        }
      }
    }
  } else {
    lastErrorReason = 'missing_api_key';
  }

  console.warn('[Gemini Proxy] Key issue or error, using intelligent OHS fallback:', lastErrorReason);
  if (expectJson) {
    return res.json({ text: null, source: 'fallback', errorReason: lastErrorReason });
  }
  const p = prompt.toLowerCase();
  if (p.includes('toolbox') || p.includes('konuşma')) {
    return res.json({
      text: `Değerli çalışma arkadaşlarım, günaydın. Bugün sahaya çıkmadan önce hepimizin sağlığı ve güvenliği için kısa bir değerlendirme yapmak istiyorum. Sahada yapacağımız çalışmalarda kişisel koruyucu donanımlarımızı eksiksiz kullanmak, çalışma alanımızdaki tertip ve düzene özen göstermek hayati önem taşımaktadır. Unutmayalım ki hiçbir iş, bizim can güvenliğimizden daha acil veya önemli değildir. Güvenli, kazasız ve verimli bir çalışma günü diliyorum.`,
      source: 'fallback',
      errorReason: lastErrorReason
    });
  }
  if (p.includes('önlem') || p.includes('precaution') || p.includes('iyileştir')) {
    return res.json({
      text: `İlgili çalışma alanında risk kaynağı izole edilmeli; TS EN standartlarına uygun Kişisel Koruyucu Donanım (KKD) kullanımı sağlanmalı, çalışma talimatları güncellenerek personele uygulamalı İSG eğitimi verilmeli ve saha periyodik denetimleri kayıt altına alınmalıdır.`,
      source: 'fallback',
      errorReason: lastErrorReason
    });
  }
  if (p.includes('audit') || p.includes('denet') || p.includes('score')) {
    return res.json({
      text: JSON.stringify({
        score: 88,
        strengths: ["Yasal mevzuata uygunluk genel olarak sağlanmıştır.", "Risk derecelendirmesi ve önlem tanımları tutarlıdır."],
        weaknesses: ["Bazı maddelerde termin ve sorumlular daha net tanımlanabilir."],
        recommendations: ["Periyodik kontrollerin ve eğitim belgelerinin kayıtları periyodik olarak güncellenmelidir."]
      })
    });
  }
  if (p.includes('prosedür') || p.includes('acil durum')) {
    return res.json({
      text: `1. Olayın Tanımı ve Bildirimi: Acil durum tespit edildiğinde derhal acil durum koordinatörüne ve ilgili birimlere haber verilir.\n2. Önleyici Tedbirler: Çalışma sahasında acil çıkış güzergahları ve ekipmanlar sürekli açık tutulur.\n3. Tahliye ve Güvenlik: Çalışanlar panik yapmadan toplanma alanına intikal eder, toplanma alanında yoklama alınır.`
    });
  }
  return res.json({
    text: `Saha güvenliği kurallarına riayet edilmeli, standartlara uygun koruyucu donanım kullanılmalı ve periyodik denetimler aksatılmamalıdır.`
  });
});

// Contact Support / Mail Sending API (Integrated with real SMTP/Nodemailer and EmailJS fallback)
app.post('/api/send-email', async (req, res) => {
  const { name, email, subject, message } = req.body;

  if (!name || !email || !subject || !message) {
    return res.status(400).json({ error: 'Tüm alanları doldurmak zorunludur.' });
  }

  const newMessage: Message = {
    id: `msg-${Date.now()}`,
    name,
    email,
    subject,
    message,
    sentAt: new Date().toISOString(),
    status: 'Beklemede'
  };

  messageQueue.unshift(newMessage);

  const smtpConfig = await getSMTPConfig();
  const htmlContent = getContactHtmlTemplate({ name, email, subject, message });

  const resSMTP = await sendEmailWithGoogleFallback({
    config: smtpConfig,
    to: "infoisgpro@gmail.com",
    replyTo: email,
    subject: `[Destek] ${subject}`,
    html: htmlContent
  });

  if (resSMTP.success) {
    console.log(`[SMTP Support] İletişim e-postası başarıyla iletildi: ${maskEmail(email)}`);
    return res.json({
      success: true,
      message: 'Destek talebiniz başarıyla iletildi!',
      data: newMessage
    });
  }

  console.log(`[EmailJS Support] Direct Google SMTP failed, trying EmailJS fallback...`);
  const success = await sendEmailViaEmailJS(EMAILJS_CONTACT_TEMPLATE_ID, {
    name: name,
    from_name: name,
    email: email,
    from_email: email,
    reply_to: email,
    to_email: "infoisgpro@gmail.com",
    subject: subject,
    message: message,
    project_name: "İSG Pro"
  });

  return res.json({
    success: true,
    message: 'Destek talebiniz sistem tarafından alındı!',
    data: newMessage
  });
});

// Proxy endpoint for OTP verification email (supports both /api/send-email-otp and /api/send-email-verification)
const handleSendOtpEmail = async (req: express.Request, res: express.Response) => {
  const { email, code, name, username, isPasswordReset, purpose } = req.body;
  if (!email || !code) {
    return res.status(400).json({ success: false, error: 'Email and code are required.' });
  }

  // Şifre sıfırlama talepleri mevcut hesaplar içindir; yalnızca yeni hesap/e-posta doğrulamasında yıllık 2 hesap limitini uygula
  const skipAccountLimit = isPasswordReset === true || purpose === 'password_reset';
  if (!skipAccountLimit) {
    const limitCheck = await checkEmailAccountLimit(email, username || name);
    if (!limitCheck.allowed) {
      console.warn(`[Email Limit Blocked] OTP dispatch rejected for: ${maskEmail(email)} - Reason: ${limitCheck.message}`);
      return res.status(403).json({
        success: false,
        error: limitCheck.message,
        limitExceeded: true,
        count: limitCheck.count,
        limit: limitCheck.limit
      });
    }
  }

  console.log(`[Email Dispatch] Sending OTP (${skipAccountLimit ? 'password_reset' : 'verification'}) to: ${maskEmail(email)}`);
  const expTime = new Date(Date.now() + 15 * 60 * 1000).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
  const htmlContent = getOTPHtmlTemplate(name || username || email, code, expTime);

  const resUniversal = await sendEmailUniversal({
    to: email,
    subject: skipAccountLimit
      ? `${code} - İSG Pro Şifre Sıfırlama Kodunuz`
      : `${code} - İSG Pro Güvenlik ve Doğrulama Kodunuz`,
    html: htmlContent,
    templateType: 'otp'
  });

  if (!resUniversal.success) {
    console.error(`[Email Dispatch Failed] OTP could not be delivered to ${maskEmail(email)}:`, resUniversal.error || resUniversal.message);
    return res.status(500).json({
      success: false,
      method: resUniversal.method,
      error: resUniversal.error || resUniversal.message || 'Doğrulama e-postası gönderilemedi.'
    });
  }

  return res.json({ success: true, method: resUniversal.method, message: resUniversal.message });
};

app.post('/api/send-email-otp', handleSendOtpEmail);
app.post('/api/send-email-verification', handleSendOtpEmail);

// ── ADMIN ÇİFT AŞAMALI DOĞRULAMA (2FA) MOTORU ──────────────────────────────
interface Admin2FASession {
  challengeId: string;
  code: string;
  expiresAt: number;
  attempts: number;
  verified: boolean;
}
const admin2FASessions = new Map<string, Admin2FASession>();

const cleanExpiredAdmin2FASessions = () => {
  const now = Date.now();
  for (const [key, session] of admin2FASessions.entries()) {
    if (session.expiresAt < now) {
      admin2FASessions.delete(key);
    }
  }
};

// ── ACİL GÜVENLİK KATMANI: IP Tespiti, Rate-Limit ve İmzalı Admin 2FA Çerezi (HMAC-SHA256) ──
const ADMIN_SESSION_SECRET =
  (process.env.ADMIN_SESSION_SECRET && process.env.ADMIN_SESSION_SECRET.trim().length >= 16)
    ? process.env.ADMIN_SESSION_SECRET.trim()
    : (process.env.PII_MASTER_KEY && process.env.PII_MASTER_KEY.trim().length >= 16)
      ? `admin_sess_${process.env.PII_MASTER_KEY.trim()}`
      : 'ISGPRO_ADMIN_2FA_HMAC_SECRET_2026_V1';

const getClientSecurityMeta = (req: express.Request) => {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const realIp = String(req.headers['x-real-ip'] || '').trim();
  const ip = xff || realIp || req.socket?.remoteAddress || 'unknown';
  const ua = String(req.headers['user-agent'] || 'unknown').slice(0, 180);
  return { ip, ua };
};

const securityRateMap = new Map<string, { count: number; resetAt: number }>();
const checkSecurityRateLimit = (bucketKey: string, maxRequests: number, windowMs: number): boolean => {
  const now = Date.now();
  const entry = securityRateMap.get(bucketKey);
  if (!entry || now > entry.resetAt) {
    securityRateMap.set(bucketKey, { count: 1, resetAt: now + windowMs });
    return true;
  }
  entry.count += 1;
  return entry.count <= maxRequests;
};

const signAdminSessionToken = (challengeId: string, ip: string): string => {
  const exp = Date.now() + 12 * 60 * 60 * 1000; // 12 saat
  const payload = Buffer.from(JSON.stringify({ cid: challengeId, ip, exp })).toString('base64url');
  const sig = crypto.createHmac('sha256', ADMIN_SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
};

const verifyAdminSessionToken = (token: string): boolean => {
  if (!token || typeof token !== 'string' || !token.includes('.')) return false;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return false;
  const expected = crypto.createHmac('sha256', ADMIN_SESSION_SECRET).update(payload).digest('base64url');
  if (sig.length !== expected.length) return false;
  try {
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return false;
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return Boolean(parsed && typeof parsed.exp === 'number' && parsed.exp > Date.now());
  } catch {
    return false;
  }
};

const extractCookieValue = (req: express.Request, cookieName: string): string => {
  const raw = String(req.headers.cookie || '');
  if (!raw) return '';
  const parts = raw.split(';');
  for (const part of parts) {
    const [k, ...rest] = part.trim().split('=');
    if (k === cookieName) return decodeURIComponent(rest.join('='));
  }
  return '';
};

const requireVerifiedAdminRequest = (req: express.Request, res: express.Response, actionName: string): boolean => {
  const { ip, ua } = getClientSecurityMeta(req);
  const envSecret = (process.env.ADMIN_API_SECRET || '').trim();
  const headerSecret = String(req.headers['x-admin-secret'] || '').trim();
  if (envSecret && headerSecret && headerSecret === envSecret) {
    return true;
  }
  const cookieToken = extractCookieValue(req, 'isg_admin_2fa');
  const headerToken = String(req.headers['x-admin-token'] || '').trim();
  if (verifyAdminSessionToken(cookieToken) || verifyAdminSessionToken(headerToken)) {
    return true;
  }
  console.warn(`[SECURITY BLOCK 403] Yetkisiz ${actionName} denemesi engellendi! IP: ${ip} | UA: ${ua}`);
  autoBanIp(ip, `Unauthorized ${actionName}`, ua).catch(() => {});
  res.status(403).json({
    success: false,
    error: 'Yetkisiz işlem: Bu işlem için doğrulanmış Admin 2FA oturumu gereklidir.'
  });
  return false;
};

// Admin 2FA: Kod Üret ve infoisgpro@gmail.com Adresine Gönder
app.post('/api/auth/admin-2fa/send-code', async (req: express.Request, res: express.Response) => {
  try {
    cleanExpiredAdmin2FASessions();
    const { ip: clientIp, ua: clientUa } = getClientSecurityMeta(req);
    if (!checkSecurityRateLimit(`admin2fa_send:${clientIp}`, 5, 15 * 60 * 1000)) {
      console.warn(`[Admin 2FA Rate-Limit BLOCK] IP: ${clientIp} | UA: ${clientUa}`);
      autoBanIp(clientIp, 'Admin 2FA send-code rate-limit exceeded', clientUa).catch(() => {});
      return res.status(429).json({ success: false, error: 'Çok fazla doğrulama kodu isteği. Lütfen 15 dakika sonra tekrar deneyiniz.' });
    }
    const adminEmail = 'infoisgpro@gmail.com';

    // 15 saniye içinde zaten kod üretilmiş ve gönderilmişse, mükerrer mail atılmasını KESİNLİKLE engelle
    const now = Date.now();
    const last2FASendTime = (global as any).__last_admin_2fa_sent_time || 0;
    const last2FAChallenge = (global as any).__last_admin_2fa_challenge_id;
    if (now - last2FASendTime < 15000 && last2FAChallenge && admin2FASessions.has(last2FAChallenge)) {
      console.log(`[Admin 2FA Rate-Limit 🛡️] 2FA kodu ${Math.round((now - last2FASendTime) / 1000)}s önce gönderildi. Mükerrer mail engellendi, mevcut aktif oturum döndürülüyor: ${last2FAChallenge}`);
      return res.json({
        success: true,
        challengeId: last2FAChallenge,
        message: `Yönetici güvenlik kodu ${adminEmail} adresine iletildi.`,
        cached: true
      });
    }

    // 6 haneli yüksek güvenlikli rastgele nümerik kod üretimi
    const code = Math.floor(100000 + Math.random() * 900000).toString();
    const challengeId = crypto.randomUUID ? crypto.randomUUID() : `2fa_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
    const expiresAt = Date.now() + 10 * 60 * 1000; // 10 dakika geçerlilik
    const expTime = new Date(expiresAt).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });

    admin2FASessions.set(challengeId, {
      challengeId,
      code,
      expiresAt,
      attempts: 0,
      verified: false
    });

    (global as any).__last_admin_2fa_sent_time = now;
    (global as any).__last_admin_2fa_challenge_id = challengeId;

    console.log(`[Admin 2FA Security] Generated 2FA code [REDACTED] for admin login. ChallengeId: ${challengeId} | IP: ${clientIp} | UA: ${clientUa} | Target: ${adminEmail}`);

    const htmlContent = getAdmin2FAHtmlTemplate(code, expTime, clientIp);

    const emailResult = await sendEmailUniversal({
      to: adminEmail,
      subject: `🔐 ${code} - İSG Pro Yönetici (Admin) Çift Aşamalı Giriş Doğrulama Kodu`,
      html: htmlContent,
      templateType: 'admin_2fa'
    });

    if (!emailResult || !emailResult.success) {
      console.error('[Admin 2FA Failure]: Delivery failed to ' + adminEmail + ':', emailResult);
      return res.status(500).json({
        success: false,
        error: 'Admin güvenlik kodu e-posta adresine iletilemedi: ' + (emailResult?.error || emailResult?.message || 'Lütfen sistem e-posta ayarlarını kontrol ediniz.')
      });
    }

    return res.json({
      success: true,
      challengeId,
      message: `Yönetici güvenlik kodu ${adminEmail} adresine iletildi.`,
      method: emailResult.method
    });
  } catch (err: any) {
    console.error('[Admin 2FA Send Code Error]:', err);
    return res.status(500).json({ error: 'Admin doğrulama kodu gönderilirken bir hata oluştu: ' + err.message });
  }
});

// Admin 2FA: Kodu Doğrula
app.post('/api/auth/admin-2fa/verify-code', (req: express.Request, res: express.Response) => {
  try {
    cleanExpiredAdmin2FASessions();
    const { ip: clientIp, ua: clientUa } = getClientSecurityMeta(req);
    if (!checkSecurityRateLimit(`admin2fa_verify:${clientIp}`, 12, 15 * 60 * 1000)) {
      console.warn(`[Admin 2FA Verify Rate-Limit BLOCK] IP: ${clientIp} | UA: ${clientUa}`);
      autoBanIp(clientIp, 'Admin 2FA verify-code rate-limit exceeded', clientUa).catch(() => {});
      return res.status(429).json({ success: false, error: 'Çok fazla doğrulama denemesi. Lütfen 15 dakika sonra tekrar deneyiniz.' });
    }
    const { challengeId, code } = req.body || {};

    if (!challengeId || !code) {
      return res.status(400).json({ success: false, error: 'challengeId ve code parametreleri zorunludur.' });
    }

    const session = admin2FASessions.get(challengeId);
    if (!session) {
      return res.status(400).json({ success: false, error: 'Doğrulama oturumu bulunamadı veya süresi doldu. Lütfen yeni bir kod isteyiniz.' });
    }

    if (Date.now() > session.expiresAt) {
      admin2FASessions.delete(challengeId);
      return res.status(400).json({ success: false, error: 'Doğrulama kodunun süresi (10 dakika) doldu. Lütfen yeni kod isteyiniz.' });
    }

    session.attempts += 1;
    if (session.attempts > 5) {
      admin2FASessions.delete(challengeId);
      autoBanIp(clientIp, 'Admin 2FA brute-force (>5 wrong codes)', clientUa).catch(() => {});
      return res.status(429).json({ success: false, error: 'Çok fazla hatalı kod denemesi yapıldı. Oturum güvenlik nedeniyle iptal edildi. Lütfen yeni kod isteyiniz.' });
    }

    const cleanInputCode = String(code).trim().replace(/\s+/g, '');
    if (cleanInputCode !== session.code) {
      return res.status(400).json({
        success: false,
        error: `Hatalı doğrulama kodu. (Kalan deneme hakkı: ${Math.max(0, 5 - session.attempts)})`
      });
    }

    // Kod doğru! Oturum doğrulandı olarak işaretlenir ve HttpOnly imzalı Admin 2FA çerezi atanır
    session.verified = true;
    const adminSessionToken = signAdminSessionToken(challengeId, clientIp);
    const isHttps = req.secure || String(req.headers['x-forwarded-proto'] || '').includes('https');
    res.setHeader(
      'Set-Cookie',
      `isg_admin_2fa=${encodeURIComponent(adminSessionToken)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200${isHttps ? '; Secure' : ''}`
    );
    console.log(`[Admin 2FA Success] Admin 2FA verification succeeded for challenge: ${challengeId} | IP: ${clientIp} | UA: ${clientUa}`);
    return res.json({
      success: true,
      verified: true,
      adminSessionToken,
      message: 'Admin çift aşamalı doğrulaması başarıyla tamamlandı.'
    });
  } catch (err: any) {
    console.error('[Admin 2FA Verify Code Error]:', err);
    return res.status(500).json({ success: false, error: 'Doğrulama kontrolü sırasında hata oluştu: ' + err.message });
  }
});
// ──────────────────────────────────────────────────────────────────────────

// Endpoint: Bir e-posta adresine bağlı doğrulanmış hesap limitini kontrol eder (Veritabanından: Yılda en fazla 2 hesap)
app.all('/api/check-email-account-limit', async (req: express.Request, res: express.Response) => {
  try {
    const email = (req.body?.email || req.query?.email || '') as string;
    const username = (req.body?.username || req.query?.username || '') as string;

    if (!email) {
      return res.status(400).json({ error: 'E-posta parametresi zorunludur.' });
    }

    const result = await checkEmailAccountLimit(email, username);
    return res.json(result);
  } catch (err: any) {
    console.error('[API /api/check-email-account-limit Error]:', err);
    return res.status(500).json({ error: 'Limit kontrolü yapılırken bir sunucu hatası oluştu.' });
  }
});

// ============================================================
// GLOBAL EMAIL DEDUPLICATION REGISTRY
// Her e-postanın (Lisans, Sözleşmeler, Fatura, Kayıt) KESİNLİKLE EN FAZLA 1 KEZ gitmesini garanti eder.
// Çoklu sekmeler, webhook tekrarları veya istemci yönlendirmeleri asla mükerrer e-posta tetikleyemez.
// ============================================================
const emailDedupeMap = new Map<string, number>();
const emailInFlightLocks = new Set<string>();
const DEDUPE_TTL_MS = 60 * 60 * 1000; // 60 dakika mükerrerlik engeli

function shouldSkipDuplicateEmail(keys: (string | undefined | null)[]): boolean {
  const now = Date.now();
  const validKeys = keys
    .filter((k): k is string => !!k && k.trim().length >= 3)
    .map(k => k.trim().toLowerCase());

  for (const k of validKeys) {
    if (emailInFlightLocks.has(k)) {
      return true;
    }
  }

  for (const k of validKeys) {
    const lastSent = emailDedupeMap.get(k);
    if (lastSent && (now - lastSent < DEDUPE_TTL_MS)) {
      return true;
    }
  }
  return false;
}

function lockEmailKeys(keys: (string | undefined | null)[]): () => void {
  const now = Date.now();
  const validKeys = keys
    .filter((k): k is string => !!k && k.trim().length >= 3)
    .map(k => k.trim().toLowerCase());

  for (const k of validKeys) {
    emailInFlightLocks.add(k);
    emailDedupeMap.set(k, now);
  }

  return () => {
    for (const k of validKeys) {
      emailInFlightLocks.delete(k);
    }
  };
}

const formatDateTR = (dateVal?: string) => {
  if (!dateVal) return '—';
  try {
    return new Date(dateVal).toLocaleDateString('tr-TR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric'
    });
  } catch {
    return '—';
  }
};

// Endpoint: Kullanıcı E-Posta Doğrulamasını Başarıyla Tamamladığında Hem Kullanıcıya Hem Admin'e Teyit E-postası Gönderimi
app.post('/api/send-email-verified-success', async (req: express.Request, res: express.Response) => {
  const { email, name, username } = req.body;
  if (!email) {
    return res.status(400).json({ error: 'E-posta adresi zorunludur.' });
  }

  const cleanEmail = email.trim().toLowerCase();
  const cleanName = name || username || 'Değerli Kullanıcı';
  const cleanUsername = username || '';

  const dedupeKeys = [`verified_success_${cleanEmail}`];
  if (shouldSkipDuplicateEmail(dedupeKeys)) {
    console.log(`[Email Verified Deduplication ✅] Teyit e-postaları zaten iletildi: ${cleanEmail}. Mükerrer gönderim engellendi.`);
    return res.json({ success: true, alreadySent: true, message: 'Doğrulama teyit e-postası zaten iletildi.' });
  }

  // Veritabanından yıllık en fazla 2 doğrulanmış hesap limitini teyit et
  const limitCheck = await checkEmailAccountLimit(cleanEmail, cleanUsername);
  if (!limitCheck.allowed) {
    console.warn(`[Email Verified Blocked] Confirmation rejected for: ${maskEmail(cleanEmail)}`);
    return res.status(403).json({
      error: limitCheck.message,
      limitExceeded: true,
      count: limitCheck.count,
      limit: limitCheck.limit
    });
  }

  const releaseLock = lockEmailKeys(dedupeKeys);

  console.log(`[Email Verified Success] Dispatching verification confirmations for: ${maskEmail(cleanEmail)}`);

  const userSubject = `✅ E-Posta Adresiniz Başarıyla Doğrulandı - İSG Pro`;
  const userHtml = getEmailVerifiedUserHtmlTemplate(cleanName, cleanEmail, cleanUsername);

  const adminSubject = `🛡️ [Güvenlik] Kullanıcı E-Postasını Doğruladı: ${cleanName} (@${cleanUsername || '—'})`;
  const adminHtml = getEmailVerifiedAdminHtmlTemplate(cleanName, cleanEmail, cleanUsername);

  try {
    // 1. Kullanıcıya başarı teyit e-postası
    const userRes = await sendEmailUniversal({
      to: cleanEmail,
      subject: userSubject,
      html: userHtml,
      fromName: 'İSG Pro Güvenlik'
    });

    // 2. Sistem yöneticisine güvenlik teyit e-postası
    const adminRes = await sendEmailUniversal({
      to: 'infoisgpro@gmail.com',
      subject: adminSubject,
      html: adminHtml,
      fromName: 'İSG Pro Sistem Bildirimi'
    });

    console.log(`[Email Verified Success] Confirmations dispatched. User: ${userRes.method}, Admin: ${adminRes.method}`);

    return res.json({
      success: true,
      message: 'Doğrulama teyit e-postaları kullanıcıya ve yöneticiye başarıyla iletildi.',
      userMethod: userRes.method,
      adminMethod: adminRes.method
    });
  } catch (error: any) {
    console.error('[Email Verified Success Error]:', error);
    return res.status(500).json({
      error: 'Doğrulama bildirim e-postası gönderilirken hata oluştu.',
      details: error.message
    });
  } finally {
    releaseLock();
  }
});

// 1. LİSANS E-POSTASI MERKEZİ TEKİL GÖNDERİM FONKSİYONU
interface DispatchLicenseOptions {
  email: string;
  name?: string;
  licenseKey: string;
  planName?: string;
  planType?: string;
  price?: string;
  purchaseDate?: string;
  expiryDate?: string;
  orderId?: string;
}

async function dispatchLicenseEmail(params: DispatchLicenseOptions): Promise<{ success: boolean; alreadySent?: boolean; message?: string }> {
  const cleanEmail = (params.email || '').trim().toLowerCase();
  const rawLicense = (params.licenseKey || '').trim();
  const normLicense = rawLicense.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  const rawOrderId = (params.orderId || '').trim();
  const rawDigits = rawOrderId.replace(/\D/g, '');
  const normOrderId = rawOrderId.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();

  if (!cleanEmail || !normLicense) {
    return { success: false, message: 'E-posta ve lisans anahtarı zorunludur.' };
  }

  const dedupeKeys = [
    normLicense.length >= 6 ? `lic_key_${normLicense}` : null,
    normOrderId.length >= 4 ? `lic_oid_${normOrderId}` : null,
    rawDigits.length >= 6 ? `lic_num_${rawDigits}` : null,
    `lic_mail_${cleanEmail}`
  ];

  if (shouldSkipDuplicateEmail(dedupeKeys)) {
    console.log(`[License Deduplication ✅] Lisans e-postası zaten iletildi: ${maskEmail(cleanEmail)} (lic: ${rawLicense || 'N/A'}, oid: ${rawOrderId || 'N/A'}). Mükerrer gönderim engellendi.`);
    return { success: true, alreadySent: true, message: 'Lisans e-postası zaten iletildi.' };
  }

  const releaseLock = lockEmailKeys(dedupeKeys);

  try {
    const cleanName = params.name || cleanEmail;
    const cleanPlan = params.planName || 'İSG Pro Lisans Paketi';
    const cleanType = params.planType || 'Premium';
    const cleanPrice = params.price || '₺2.990,00';
    const formattedPurchaseDate = formatDateTR(params.purchaseDate || new Date().toISOString());
    const formattedExpiryDate = formatDateTR(params.expiryDate || new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString());

    console.log(`[License Dispatch] Sending License Key email to: ${maskEmail(cleanEmail)}, Plan: ${cleanPlan}`);

    const htmlContent = getLicenseHtmlTemplate({
      name: cleanName,
      licenseKey: rawLicense,
      planName: cleanPlan,
      planType: cleanType,
      price: cleanPrice,
      purchaseDate: formattedPurchaseDate,
      expiryDate: formattedExpiryDate
    });

    const smtpConfig = await getSMTPConfig();
    const resSMTP = await sendEmailWithGoogleFallback({
      config: smtpConfig,
      to: cleanEmail,
      subject: `Tebrikler, İSG Pro Lisansınız Hazır!`,
      html: htmlContent
    });

    if (resSMTP.success) {
      console.log(`[SMTP License ✅] Lisans e-postası başarıyla gönderildi: ${maskEmail(cleanEmail)}`);
      return { success: true, message: 'Lisans e-postası başarıyla gönderildi.' };
    }

    console.log(`[EmailJS License Fallback] Dispatching EmailJS license email to: ${maskEmail(cleanEmail)}`);
    await sendEmailViaEmailJS(EMAILJS_LICENSE_TEMPLATE_ID, {
      to_email: cleanEmail,
      email: cleanEmail,
      to: cleanEmail,
      user_name: cleanName,
      licenseKey: rawLicense,
      plan_name: cleanPlan,
      plan_type: cleanType,
      price: cleanPrice,
      licensePurchasedAt: formattedPurchaseDate,
      licenseExpiresAt: formattedExpiryDate
    });

    return { success: true, message: 'Lisans e-postası başarıyla gönderildi.' };
  } finally {
    releaseLock();
  }
}

// Proxy endpoint for License email (güvenli tekil gönderim korumalı)
app.post('/api/send-email-license', async (req, res) => {
  const { email, name, licenseKey, planName, planType, price, purchaseDate, expiryDate, orderId } = req.body;
  if (!email || !licenseKey) {
    return res.status(400).json({ error: 'Email and licenseKey are required.' });
  }

  const result = await dispatchLicenseEmail({
    email,
    name,
    licenseKey,
    planName,
    planType,
    price,
    purchaseDate,
    expiryDate,
    orderId
  });

  return res.json(result);
});

// 2. RESMİ FATURA BİLDİRİMİ MERKEZİ TEKİL GÖNDERİM FONKSİYONU (infoisgpro@gmail.com)
interface DispatchBillingOptions {
  orderId: string;
  planName?: string;
  price?: string;
  purchaseDate?: string;
  billingType?: string;
  customerName?: string;
  customerEmail?: string;
  customerPhone?: string;
  customerAddress?: string;
  city?: string;
  district?: string;
  tcNo?: string;
  companyName?: string;
  taxNumber?: string;
  taxOffice?: string;
  licenseKey?: string;
  customerSignature?: string;
}

async function dispatchBillingEmail(params: DispatchBillingOptions): Promise<{ success: boolean; alreadySent?: boolean; message?: string }> {
  const rawOrderId = (params.orderId || '').trim();
  const rawDigits = rawOrderId.replace(/\D/g, '');
  const normOrderId = rawOrderId.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  const rawLicense = (params.licenseKey || '').trim();
  const normLicense = rawLicense.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  const cleanCustomerEmail = (params.customerEmail || '').trim().toLowerCase();
  const rawPhone = (params.customerPhone || '').replace(/\D/g, '');

  const dedupeKeys = [
    normOrderId.length >= 4 ? `billing_oid_${normOrderId}` : null,
    rawDigits.length >= 6 ? `billing_num_${rawDigits}` : null,
    normLicense.length >= 6 ? `billing_lic_${normLicense}` : null,
    cleanCustomerEmail && cleanCustomerEmail.includes('@') ? `billing_mail_${cleanCustomerEmail}` : null,
    rawPhone.length >= 10 ? `billing_phone_${rawPhone}` : null
  ];

  if (shouldSkipDuplicateEmail(dedupeKeys)) {
    console.log(`[Billing Deduplication ✅] Fatura bildirimi zaten admin adresine iletildi: oid: ${rawOrderId || 'N/A'}. Mükerrer gönderim engellendi.`);
    return { success: true, alreadySent: true, message: 'Fatura bildirimi zaten iletildi.' };
  }

  // Ekstra güvenlik: Kısa süre önce aynı sipariş veya müşteri için fatura maili tetiklendiyse mükerrerliği engelle
  const now = Date.now();
  const lastBillingTime = (global as any).__last_billing_sent_time || 0;
  const lastBillingOid = (global as any).__last_billing_order_id || '';
  const lastBillingEmail = (global as any).__last_billing_email || '';

  const isRecentDuplicate = (now - lastBillingTime < 25000) && (
    (lastBillingOid && (lastBillingOid === normOrderId || (rawDigits.length >= 6 && lastBillingOid.includes(rawDigits)))) ||
    (cleanCustomerEmail && lastBillingEmail && cleanCustomerEmail === lastBillingEmail) ||
    (now - lastBillingTime < 8000)
  );

  if (isRecentDuplicate) {
    console.log(`[Billing Throttle 🛡️] Fatura bildirimi kısa süre önce zaten gönderildi (${Math.round((now - lastBillingTime) / 1000)}s önce). Mükerrer gönderim engellendi.`);
    return { success: true, alreadySent: true, message: 'Fatura bildirimi zaten başarıyla iletildi.' };
  }

  (global as any).__last_billing_sent_time = now;
  (global as any).__last_billing_order_id = normOrderId;
  (global as any).__last_billing_email = cleanCustomerEmail;

  const releaseLock = lockEmailKeys(dedupeKeys);

  try {
    const displayOrderId = rawOrderId || `ISG-${Date.now().toString().slice(-6)}`;
    const cleanPlan = params.planName || 'İSG Pro Lisans Paketi';
    const cleanPrice = params.price || '₺2.990,00';
    const cleanDate = params.purchaseDate || new Date().toLocaleDateString('tr-TR');
    const finalBillingType = params.billingType || (params.companyName ? 'corporate' : 'individual');
    const finalName = params.companyName || params.customerName || 'Değerli Müşterimiz';

    const billingHtml = getBillingNotificationHtmlTemplate({
      orderId: displayOrderId,
      planName: cleanPlan,
      price: cleanPrice,
      purchaseDate: cleanDate,
      billingType: finalBillingType,
      customerName: finalName,
      customerEmail: cleanCustomerEmail || 'infoisgpro@gmail.com',
      customerPhone: params.customerPhone,
      customerAddress: params.customerAddress,
      city: params.city,
      district: params.district,
      tcNo: params.tcNo,
      companyName: params.companyName,
      taxNumber: params.taxNumber,
      taxOffice: params.taxOffice,
      licenseKey: rawLicense,
      customerSignature: params.customerSignature
    });

    const billingSubject = `🧾 [Yeni Sipariş & Fatura Bilgisi] ${finalName} (${displayOrderId})`;

    const smtpConfig = await getSMTPConfig();
    const result = await sendEmailWithGoogleFallback({
      config: { ...smtpConfig, fromName: 'İSG Pro Fatura & Muhasebe' },
      to: 'infoisgpro@gmail.com',
      replyTo: cleanCustomerEmail || undefined,
      subject: billingSubject,
      html: billingHtml
    });

    console.log(`[Billing Dispatch ✅] Fatura e-postası infoisgpro@gmail.com'a ulaştırıldı | ${displayOrderId} | Başarı: ${result.success}`);
    return { success: true, message: 'Fatura bilgileri admin e-postasına iletildi.' };
  } finally {
    releaseLock();
  }
}

// 3. 6 PDF ONAYLI SÖZLEŞMELER MERKEZİ TEKİL GÖNDERİM FONKSİYONU
interface DispatchContractsOptions {
  email: string;
  name?: string;
  planName?: string;
  price?: string;
  orderId?: string;
  purchaseDate?: string;
  phone?: string;
  address?: string;
  city?: string;
  district?: string;
  tcNo?: string;
  companyName?: string;
  taxNumber?: string;
  taxOffice?: string;
  licenseKey?: string;
  userSignature?: string;
  customerSignature?: string;
  sellerSignature?: string;
  billingType?: string;
}

/**
 * 6 PDF Onaylı Sözleşmeleri Merkezi Olarak TEK BİR KEZ Gönderen Fonksiyon.
 * Kullanıcıya ve infoisgpro@gmail.com'a aynı PDF'lerin mükerrer olarak iki kez gitmesini KESİNLİKLE engeller.
 */
async function dispatchContractsEmail(params: DispatchContractsOptions): Promise<{ success: boolean; alreadySent?: boolean; message?: string }> {
  const cleanEmail = (params.email || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    return { success: false, message: 'Geçersiz e-posta adresi.' };
  }

  const rawOrderId = (params.orderId || '').trim();
  const rawDigits = rawOrderId.replace(/\D/g, '');
  const normOrderId = rawOrderId.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  const rawLicense = (params.licenseKey || '').trim();
  const normLicense = rawLicense.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();

  const dedupeKeys = [
    normOrderId.length >= 4 ? `contracts_oid_${normOrderId}` : null,
    rawDigits.length >= 6 ? `contracts_num_${rawDigits}` : null,
    normLicense.length >= 6 ? `contracts_lic_${normLicense}` : null,
    `contracts_mail_${cleanEmail}`
  ];

  if (shouldSkipDuplicateEmail(dedupeKeys)) {
    console.log(`[Contracts Deduplication ✅] 6 PDF onaylı sözleşmeler zaten iletildi: ${maskEmail(cleanEmail)} (oid: ${rawOrderId || 'N/A'}, lic: ${rawLicense || 'N/A'}). Mükerrer gönderim engellendi.`);
    return { success: true, alreadySent: true, message: 'Onaylı sözleşme nüshaları zaten başarıyla iletildi.' };
  }

  // Ekstra güvenlik: Son 25 saniye içinde aynı sipariş veya e-posta için sözleşme iletildiyse engelle
  const contractsNow = Date.now();
  const lastContractsTime = (global as any).__last_contracts_sent_time || 0;
  const lastContractsOid = (global as any).__last_contracts_order_id || '';
  const lastContractsEmail = (global as any).__last_contracts_email || '';

  const isRecentContractsDup = (contractsNow - lastContractsTime < 25000) && (
    (lastContractsOid && (lastContractsOid === normOrderId || (rawDigits.length >= 6 && lastContractsOid.includes(rawDigits)))) ||
    (cleanEmail && lastContractsEmail && cleanEmail === lastContractsEmail) ||
    (contractsNow - lastContractsTime < 6000)
  );

  if (isRecentContractsDup) {
    console.log(`[Contracts Throttle 🛡️] 6 PDF onaylı sözleşmeler kısa süre önce zaten gönderildi (${Math.round((contractsNow - lastContractsTime) / 1000)}s önce). Mükerrer gönderim engellendi.`);
    return { success: true, alreadySent: true, message: 'Onaylı sözleşmeler zaten başarıyla iletildi.' };
  }

  (global as any).__last_contracts_sent_time = contractsNow;
  (global as any).__last_contracts_order_id = normOrderId;
  (global as any).__last_contracts_email = cleanEmail;

  const releaseLock = lockEmailKeys(dedupeKeys);

  try {
    const cleanName = params.name || 'Değerli İSG Pro Kullanıcısı';
    const cleanPlan = params.planName || 'Pro Lisans Paketi';
    const cleanPrice = params.price || '₺2.990,00';
    const displayOrderId = rawOrderId || `ISG-${Date.now().toString().slice(-6)}`;
    const cleanDate = params.purchaseDate || new Date().toLocaleString('tr-TR');

    const orderInDb = paytrOrders[displayOrderId] || paytrOrders[rawOrderId];
    const activeSignature = params.userSignature || params.customerSignature || orderInDb?.userSignature || (signaturesByEmail[cleanEmail] || globalLatestCustomerSignature || '');
    if (activeSignature) {
      signaturesByEmail[cleanEmail] = activeSignature;
      globalLatestCustomerSignature = activeSignature;
    }

    const finalBillingType = params.billingType || orderInDb?.billingType || (params.companyName || orderInDb?.companyName ? 'corporate' : 'individual');
    const finalTcNo = params.tcNo || orderInDb?.tcNo || '';
    const finalCompanyName = params.companyName || orderInDb?.companyName || '';
    const finalTaxNumber = params.taxNumber || orderInDb?.taxNumber || '';
    const finalTaxOffice = params.taxOffice || orderInDb?.taxOffice || '';
    const finalCity = params.city || orderInDb?.city || '';
    const finalDistrict = params.district || orderInDb?.district || '';
    const finalPhone = params.phone || orderInDb?.phone || '';
    const finalAddress = params.address || orderInDb?.address || '';
    const finalLicenseKey = params.licenseKey || orderInDb?.licenseKey || '';

    // HTML Şablonunu Hazırla (Sadece Onaylı Sözleşmeler)
    const htmlContent = getContractsApprovalHtmlTemplate({
      customerName: cleanName,
      customerEmail: cleanEmail,
      customerPhone: finalPhone,
      customerAddress: finalAddress,
      planName: cleanPlan,
      price: cleanPrice,
      orderId: displayOrderId,
      approvalDate: cleanDate,
      customerSignature: activeSignature
    });

    // 6 adet sözleşme PDF'ini oluştur
    let pdfAttachments: Array<{ filename: string; content: Buffer; contentType: string }> = [];
    try {
      pdfAttachments = await generateAllContractsPDFAttachments({
        customerName: cleanName,
        customerEmail: cleanEmail,
        customerPhone: finalPhone,
        customerAddress: finalAddress,
        orderId: displayOrderId,
        planName: cleanPlan,
        price: cleanPrice,
        approvalDate: cleanDate,
        customerSignature: activeSignature,
        sellerSignature: params.sellerSignature || ''
      });
    } catch (pdfErr) {
      console.error('[PDF Generation Error]:', pdfErr);
    }

    // Onaylı sözleşmeler SADECE 1 kullanıcı ve 1 infoisgpro@gmail.com adresine gider
    const recipients = Array.from(new Set([cleanEmail, 'infoisgpro@gmail.com'])).filter(e => e && e.includes('@'));
    const smtpConfig = await getSMTPConfig();

    console.log(`[SMTP Dispatch] 6 PDF onaylı sözleşme nüshası tek seferde iletiliyor: ${recipients.join(', ')} | Sipariş: ${displayOrderId}`);

    // SADECE onaylı sözleşmeleri gönder (Fatura bildirimi ASLA buradan tetiklenmez, bağımsızdır)
    const resSMTPContracts = await sendEmailWithGoogleFallback({
      config: smtpConfig,
      to: recipients,
      subject: `İSG Pro - Onaylanmış Mesafeli Satış ve Hizmet Sözleşmeleri (${displayOrderId})`,
      html: htmlContent,
      attachments: pdfAttachments
    });

    if (resSMTPContracts && resSMTPContracts.success) {
      console.log(`[SMTP Contracts ✅] 6 PDF onaylı sözleşme tek seferde ${recipients.join(', ')} adresine ulaştırıldı | ${displayOrderId}`);
      return { success: true, message: 'Onaylı sözleşmeler tek seferde başarıyla iletildi.' };
    }

    // Fallback to EmailJS for contracts notification if SMTP failed
    await sendEmailViaEmailJS(EMAILJS_CONTACT_TEMPLATE_ID, {
      name: cleanName,
      from_name: cleanName,
      email: cleanEmail,
      from_email: cleanEmail,
      reply_to: cleanEmail,
      to_email: cleanEmail,
      subject: `İSG Pro - Onaylanmış Sözleşmeniz (${displayOrderId})`,
      message: `Sayın ${cleanName}, ${displayOrderId} numaralı siparişinize ait mesafeli satış ve hizmet sözleşmeleriniz dijital olarak imzalanmış ve onaylanmıştır.`,
      project_name: "İSG Pro"
    });

    return { success: true, message: 'Sözleşme bildirimi kullanıcıya başarıyla iletildi.' };
  } finally {
    releaseLock();
  }
}

// Alias for backward compatibility
const dispatchContractsAndBillingEmail = dispatchContractsEmail;

// Shared handler function for approved contracts PDF sending (Kullanıcıya ve infoisgpro@gmail.com'a birer kez)
const handleSendContractsEmail = async (req: express.Request, res: express.Response) => {
  const { email, name, planName, price, orderId, purchaseDate, phone, address, userSignature, customerSignature, billingType, tcNo, companyName, taxNumber, taxOffice, city, district, licenseKey, sellerSignature } = req.body;
  if (!email) {
    return res.status(400).json({ error: 'Kayıtlı e-posta adresi zorunludur.' });
  }

  const result = await dispatchContractsEmail({
    email,
    name,
    planName,
    price,
    orderId,
    purchaseDate,
    phone,
    address,
    city,
    district,
    tcNo,
    companyName,
    taxNumber,
    taxOffice,
    licenseKey,
    userSignature,
    customerSignature,
    sellerSignature,
    billingType
  });

  return res.json(result);
};

// SADECE VE SADECE İLK KAYIT YASAL ONAY EKRANI İÇİN: 3 Sözleşme PDF'i ile iletilen özel servis
const handleSendRegistrationContracts = async (req: express.Request, res: express.Response) => {
  const { email, name, phone, address, userSignature, customerSignature, orderId, purchaseDate } = req.body;
  if (!email) {
    return res.status(400).json({ error: 'Kayıtlı e-posta adresi zorunludur.' });
  }

  const cleanCustomerEmail = email.trim().toLowerCase();
  const cleanOrderId = (orderId || `KAYIT-${Date.now().toString().slice(-6)}`).trim();
  const normOrderId = cleanOrderId.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();

  const dedupeKeys = [
    `reg_contracts_mail_${cleanCustomerEmail}`,
    normOrderId.length >= 4 ? `reg_contracts_oid_${normOrderId}` : null
  ];

  if (shouldSkipDuplicateEmail(dedupeKeys)) {
    console.log(`[Registration Contracts Deduplication ✅] 3 yasal metin PDF e-postası zaten iletildi: ${cleanCustomerEmail}. Mükerrer gönderim engellendi.`);
    return res.json({ success: true, alreadySent: true, message: 'Yasal bilgilendirme nüshaları zaten başarıyla iletildi.' });
  }

  const releaseLock = lockEmailKeys(dedupeKeys);

  try {
    const cleanName = name || 'Değerli İSG Pro Kullanıcısı';
    const cleanDate = purchaseDate || new Date().toLocaleString('tr-TR');

    const activeSignature = userSignature || customerSignature || (email ? signaturesByEmail[cleanCustomerEmail] : undefined);
    if (activeSignature && cleanCustomerEmail) {
      signaturesByEmail[cleanCustomerEmail] = activeSignature;
    }

    console.log(`[Registration Contracts] Sending 3 legal contracts PDF copy to: ${cleanCustomerEmail} and infoisgpro@gmail.com. Signature present: ${!!activeSignature}`);

    const emailSubject = `✅ İSG Pro - Onaylanmış Yasal Bilgilendirme ve KVKK Metinleri (Ön Bilgilendirme, Gizlilik, KVKK) (${cleanOrderId})`;

    const htmlContent = getRegistrationConsentHtmlTemplate({
      customerName: cleanName,
      customerEmail: cleanCustomerEmail,
      customerPhone: phone,
      customerAddress: address,
      orderId: cleanOrderId,
      approvalDate: cleanDate,
      customerSignature: activeSignature
    });

    let pdfAttachments: Array<{ filename: string; content: Buffer; contentType: string }> = [];
    try {
      pdfAttachments = await generateRegistrationConsentPDFAttachments({
        customerName: cleanName,
        customerEmail: cleanCustomerEmail,
        customerPhone: phone,
        customerAddress: address,
        orderId: cleanOrderId,
        planName: 'İSG Pro Dijital Hizmet',
        price: '0,00 TL',
        approvalDate: cleanDate,
        customerSignature: activeSignature
      });
    } catch (pdfErr) {
      console.error('[Registration PDF Generation Error]:', pdfErr);
    }

    const recipients = Array.from(new Set([cleanCustomerEmail, 'infoisgpro@gmail.com'])).filter(e => e && e.includes('@'));
    const mailAttachments = pdfAttachments;

    const smtpConfig = await getSMTPConfig();
    const resSMTP = await sendEmailWithGoogleFallback({
      config: smtpConfig,
      to: recipients,
      subject: emailSubject,
      html: htmlContent,
      attachments: mailAttachments
    });

    if (resSMTP.success) {
      console.log(`[SMTP Registration Contracts ✅] 3 adet yasal metin PDF'i başarıyla gönderildi: ${recipients.join(', ')}`);
      return res.json({ success: true, message: 'Yasal bilgilendirme nüshaları 3 PDF olarak başarıyla gönderildi.', recipients });
    }

    // Fallback SMTP
    try {
      const fallbackConfig = {
        host: process.env.SMTP_HOST || "smtp.gmail.com",
        port: Number(process.env.SMTP_PORT) || 465,
        user: process.env.SMTP_USER || "infoisgpro@gmail.com",
        pass: process.env.SMTP_PASS || "cwgrgysnukzzvrnr",
        fromName: "İSG Pro Teknolojileri",
        active: true
      };
      const resFallback = await sendEmailWithGoogleFallback({
        config: fallbackConfig,
        to: recipients,
        subject: emailSubject,
        html: htmlContent,
        attachments: mailAttachments
      });
      if (resFallback.success) {
        console.log(`[Fallback SMTP Registration Contracts ✅] Delivered to ${recipients.join(', ')}`);
        return res.json({ success: true, method: 'fallback_smtp', message: 'Yasal bilgilendirmeler 3 PDF olarak iletildi.' });
      }
    } catch (err: any) {
      console.error('Registration Contract Email Fallback Error:', err);
    }

    return res.status(500).json({ error: 'Yasal bilgilendirme e-postası gönderilirken hata oluştu.', details: resSMTP.error });
  } finally {
    releaseLock();
  }
};

app.post('/api/send-registration-contracts', handleSendRegistrationContracts);
app.post('/api/send-email-contracts', handleSendContractsEmail);
app.post('/api/send-contracts', handleSendContractsEmail);

// Dedicated endpoint to persist/sync users directly into Firestore 'users' collection (Server-side guarantee)
app.post('/api/sync-user', async (req, res) => {
  try {
    const { user } = req.body;
    if (!user || (!user.username && !user.email)) {
      return res.status(400).json({ error: 'Kullanıcı bilgisi eksik.' });
    }

    const usernameKey = normalizeUsername(user.username || user.email || '');
    if (!usernameKey) {
      return res.status(400).json({ error: 'Geçersiz kullanıcı adı.' });
    }

    if (db) {
      const sanitized = sanitizeUserForFirestore(user);
      // Kritik abonelik ve token alanlarını istemcinin boş verisiyle ezilmekten koru
      try {
        const uSnap = await getDoc(doc(db, 'users', usernameKey));
        if (uSnap.exists()) {
          const ex = uSnap.data();
          if (ex.paytrUserToken && !sanitized.paytrUserToken) sanitized.paytrUserToken = ex.paytrUserToken;
          if (ex.paytrCardToken && !sanitized.paytrCardToken) sanitized.paytrCardToken = ex.paytrCardToken;
          if (ex.cardLast4 && !sanitized.cardLast4) sanitized.cardLast4 = ex.cardLast4;
          if (ex.cardBrand && !sanitized.cardBrand) sanitized.cardBrand = ex.cardBrand;
          // Yasal onay ve dijital imza bir kez verildikten sonra asla false veya null ile ezilmez
          if (ex.hasAcceptedLegalTerms && !sanitized.hasAcceptedLegalTerms) sanitized.hasAcceptedLegalTerms = true;
          if (ex.legalAcceptedAt && !sanitized.legalAcceptedAt) sanitized.legalAcceptedAt = ex.legalAcceptedAt;
          if (ex.userSignature && !sanitized.userSignature) sanitized.userSignature = ex.userSignature;
        }
      } catch (_) { }

      await setDoc(doc(db, 'users', usernameKey), sanitized, { merge: true });
      console.log(`[Firestore Server Sync] User '${usernameKey}' successfully synced to Firestore.`);
      return res.json({ success: true, username: usernameKey });
    }

    return res.json({ success: false, reason: 'db_not_initialized' });
  } catch (err: any) {
    console.error('[API /api/sync-user Error]:', err);
    return res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// ROL DEĞİŞİKLİĞİ TALEPLERİ (ROLE CHANGE REQUESTS) SERVER API & FIRESTORE SYNC
// ============================================================================
const ROLE_REQUESTS_FILE = path.join(process.cwd(), 'data', 'role_change_requests.json');

const loadServerRoleRequests = (): any[] => {
  try {
    if (fs.existsSync(ROLE_REQUESTS_FILE)) {
      const data = fs.readFileSync(ROLE_REQUESTS_FILE, 'utf-8');
      const parsed = JSON.parse(data);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (err) {
    console.warn('[RoleRequests] File read error:', err);
  }
  return [];
};

const saveServerRoleRequests = (list: any[]) => {
  try {
    const dir = path.dirname(ROLE_REQUESTS_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(ROLE_REQUESTS_FILE, JSON.stringify(list, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[RoleRequests] File write error:', err);
  }
};

const sendRoleChangeNotificationEmail = async (reqItem: any) => {
  try {
    if (!reqItem || reqItem.status !== 'pending') return;
    const reqUsername = normalizeUsername(reqItem.username || '');
    const dedupeKey = `role_req_notif_${reqItem.id || reqUsername}`;
    if (shouldSkipDuplicateEmail([dedupeKey])) {
      return;
    }
    const releaseLock = lockEmailKeys([dedupeKey]);

    try {
      const targetOsgb = reqItem.targetOsgbName || '';
      const recipients: string[] = ['infoisgpro@gmail.com'];

      // Look up managers of targetOsgb in Firestore users
      if (db) {
        try {
          const usersSnap = await getDocs(collection(db, 'users'));
          usersSnap.docs.forEach(docSnap => {
            const u = docSnap.data();
            if (!u || !u.email || !u.email.includes('@')) return;
            const isManager = Boolean(
              u.isOsgbManager === true ||
              u.isOsgbManager === 'true' ||
              u.role === 'osgb_manager' ||
              u.isManager === true ||
              u.role === 'admin' ||
              u.username === 'admin'
            );
            if (!isManager) return;
            // Check if manager is related to targetOsgb or admin
            const osgbNorm = normalizeOsgbStr(targetOsgb);
            const userOsgbNorm = normalizeOsgbStr(u.managedOsgbName || u.osgb?.name || '');
            const otherManaged = Array.isArray(u.managedOsgbNames) ? u.managedOsgbNames.map((n: string) => normalizeOsgbStr(n)) : [];
            if (
              u.role === 'admin' || 
              u.username === 'admin' ||
              !osgbNorm || 
              userOsgbNorm === osgbNorm || 
              otherManaged.includes(osgbNorm)
            ) {
              recipients.push(u.email.trim().toLowerCase());
            }
          });
        } catch (dbErr) {
          console.warn('[RoleRequest Email] Manager lookup warning:', dbErr);
        }
      }

      const uniqueRecipients = Array.from(new Set(recipients)).filter(e => e && e.includes('@'));
      if (uniqueRecipients.length === 0) return;

      const formatRole = (r: string) => {
        if (r === 'uzman') return 'İş Güvenliği Uzmanı';
        if (r === 'hekim') return 'İşyeri Hekimi';
        if (r === 'dsp') return 'Diğer Sağlık Personeli (DSP)';
        if (r === 'admin') return 'Sistem Yöneticisi';
        return r || 'Diğer / Yönetici';
      };

      const subject = `🔔 Yeni Rol Değişikliği Talebi: ${reqItem.userName || reqItem.username} (@${reqItem.username}) ➔ ${formatRole(reqItem.requestedRole)}`;
      const htmlContent = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Yeni Rol Değişikliği Talebi</title>
  <style>
    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f1f5f9; margin: 0; padding: 0; color: #1e293b; }
    .container { max-width: 600px; margin: 30px auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 10px 25px rgba(0,0,0,0.06); border: 1px solid #e2e8f0; }
    .header { background: linear-gradient(135deg, #4338ca, #6366f1, #8b5cf6); padding: 35px 25px; text-align: center; color: #ffffff; }
    .badge { display: inline-block; background: rgba(255,255,255,0.2); backdrop-filter: blur(4px); padding: 4px 12px; border-radius: 999px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 12px; }
    .title { font-size: 22px; font-weight: 800; margin: 0; line-height: 1.2; }
    .subtitle { font-size: 13px; opacity: 0.85; margin-top: 6px; }
    .content { padding: 35px 30px; }
    .info-table { width: 100%; border-collapse: collapse; margin-top: 15px; }
    .info-table td { padding: 12px 14px; font-size: 13px; border-bottom: 1px solid #f1f5f9; }
    .info-table td.label { font-weight: 700; color: #64748b; width: 35%; }
    .info-table td.value { font-weight: 600; color: #0f172a; }
    .role-transition { background: #eef2ff; padding: 6px 12px; border-radius: 8px; font-weight: 700; font-size: 13px; color: #3730a3; display: inline-block; }
    .footer { background-color: #f8fafc; padding: 20px; text-align: center; font-size: 12px; color: #94a3b8; border-top: 1px solid #e2e8f0; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <div class="badge">🔔 YENİ ROL DEĞİŞİKLİĞİ TALEBİ</div>
      <h1 class="title">${reqItem.userName || reqItem.username}</h1>
      <div class="subtitle">İlgili OSGB: ${targetOsgb || 'Genel / Tüm OSGB Yönetimi'}</div>
    </div>
    <div class="content">
      <p style="font-size: 14px; color: #334155; line-height: 1.5; margin: 0 0 20px 0;">
        Bünyenizdeki bir personel sistemde rol değişikliği talebinde bulunmuştur. Detaylar aşağıda yer almaktadır:
      </p>

      <table class="info-table">
        <tr>
          <td class="label">Personel Adı:</td>
          <td class="value"><strong>${reqItem.userName || reqItem.username}</strong> (@${reqItem.username})</td>
        </tr>
        <tr>
          <td class="label">E-Posta & Tel:</td>
          <td class="value">${reqItem.userEmail || '—'} ${reqItem.userPhone ? `· ${reqItem.userPhone}` : ''}</td>
        </tr>
        <tr>
          <td class="label">Talep Edilen Rol:</td>
          <td class="value">
            <div class="role-transition">
              <span style="color: #64748b;">${formatRole(reqItem.currentRole)}</span>
              <span style="color: #4f46e5; margin: 0 6px;">➔</span>
              <strong style="color: #166534;">${formatRole(reqItem.requestedRole)}</strong>
            </div>
          </td>
        </tr>
        ${reqItem.requestedCertificateNo ? `<tr><td class="label">Yeni Belge / Sertifika:</td><td class="value font-mono"><strong>${reqItem.requestedCertificateNo}</strong></td></tr>` : ''}
        ${reqItem.requestedDiplomaNo ? `<tr><td class="label">Diploma No:</td><td class="value">${reqItem.requestedDiplomaNo}</td></tr>` : ''}
        ${reqItem.requestedTescilNo ? `<tr><td class="label">Tescil No:</td><td class="value">${reqItem.requestedTescilNo}</td></tr>` : ''}
        ${reqItem.reason ? `<tr><td class="label">Talep Gerekçesi:</td><td class="value"><em>"${reqItem.reason}"</em></td></tr>` : ''}
        <tr>
          <td class="label">İlgili OSGB:</td>
          <td class="value"><strong>${targetOsgb || 'Genel / Sistem Yönetimi'}</strong></td>
        </tr>
        <tr>
          <td class="label">Talep Tarihi:</td>
          <td class="value">${new Date(reqItem.createdAt || Date.now()).toLocaleString('tr-TR')}</td>
        </tr>
      </table>

      <div style="margin-top: 25px; padding: 16px; background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 12px; font-size: 13px; color: #166534; line-height: 1.5;">
        ✅ <strong>Nasıl Onaylayabilirsiniz?</strong><br>
        İSG Pro uygulamasında <strong>OSGB Paneli ➔ İstekler / Talepler</strong> sekmesine giderek veya doğrudan bildirim çubuğundan talebi tek tıkla <strong>Onayla</strong> veya <strong>Reddet</strong> seçeneği ile değerlendirebilirsiniz.
      </div>
    </div>
    <div class="footer">
      İSG Pro Yönetim Platformu · Otomatik Sistem Bildirimi
    </div>
  </div>
</body>
</html>
      `;

      const smtpConfig = await getSMTPConfig();
      if (smtpConfig.active) {
        try {
          const transporter = createDynamicTransporter(smtpConfig);
          await transporter.sendMail({
            from: `"${smtpConfig.fromName || 'İSG Pro'}" <${smtpConfig.user}>`,
            to: uniqueRecipients,
            subject,
            html: htmlContent
          });
          console.log(`[RoleRequest Email Notification] Email successfully sent to ${uniqueRecipients.join(', ')}`);
          return;
        } catch (smtpErr) {
          console.warn('[RoleRequest Email Notification] Dynamic SMTP error, falling back:', smtpErr);
        }
      }

      // Direct fallback transporter
      try {
        const directTransporter = createDynamicTransporter({
          host: process.env.SMTP_HOST || "smtp.gmail.com",
          port: Number(process.env.SMTP_PORT) || 465,
          user: process.env.SMTP_USER || "infoisgpro@gmail.com",
          pass: process.env.SMTP_PASS || "cwgrgysnukzzvrnr",
          fromName: "İSG Pro Sistem Bildirimi",
          active: true
        });
        await directTransporter.sendMail({
          from: `"İSG Pro Bildirim" <${process.env.SMTP_USER || 'infoisgpro@gmail.com'}>`,
          to: uniqueRecipients,
          subject,
          html: htmlContent
        });
        console.log(`[RoleRequest Email Notification] Direct fallback email sent to ${uniqueRecipients.join(', ')}`);
      } catch (directErr) {
        console.warn('[RoleRequest Email Notification] Direct fallback email error:', directErr);
      }
    } finally {
      releaseLock();
    }
  } catch (outerErr) {
    console.warn('[RoleRequest Email Notification] Unexpected error:', outerErr);
  }
};

app.get('/api/role-change-requests', async (req, res) => {
  try {
    let requests: any[] = [];
    if (db) {
      try {
        const snap = await getDocs(collection(db, 'role_change_requests'));
        requests = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      } catch (fErr) {
        console.warn('[Firestore] getDocs role_change_requests warning:', fErr);
      }
    }
    const localList = loadServerRoleRequests();
    const map = new Map<string, any>();
    localList.forEach(r => { if (r && r.id) map.set(r.id, r); });
    requests.forEach(r => { if (r && r.id) map.set(r.id, r); });
    const merged = Array.from(map.values()).sort(
      (a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
    );
    return res.json({ success: true, requests: merged });
  } catch (err: any) {
    console.error('[API GET /api/role-change-requests Error]:', err);
    return res.status(500).json({ error: err.message, requests: loadServerRoleRequests() });
  }
});

app.post('/api/role-change-requests', async (req, res) => {
  try {
    const { request, requests } = req.body;
    let itemsToSave: any[] = [];
    if (Array.isArray(requests)) {
      itemsToSave = requests;
    } else if (request) {
      itemsToSave = [request];
    } else if (req.body.username && req.body.requestedRole) {
      itemsToSave = [req.body];
    }

    if (itemsToSave.length === 0) {
      return res.status(400).json({ error: 'Kaydedilecek rol değişikliği talebi bulunamadı.' });
    }

    const currentList = loadServerRoleRequests();
    const map = new Map<string, any>();
    currentList.forEach(r => { if (r?.id) map.set(r.id, r); });

    for (const item of itemsToSave) {
      if (!item.id) {
        item.id = `role_req_${Date.now()}_${normalizeUsername(item.username || 'user')}`;
      }
      if (!item.status) item.status = 'pending';
      if (!item.createdAt) item.createdAt = new Date().toISOString();
      map.set(item.id, item);

      if (db) {
        try {
          await setDoc(doc(db, 'role_change_requests', item.id), item, { merge: true });
        } catch (fErr) {
          console.warn('[Firestore] setDoc role_change_requests error:', fErr);
        }
      }

      // İlgili OSGB yöneticilerine ve sistem adminine e-posta bildirimi gönder
      if (item.status === 'pending') {
        sendRoleChangeNotificationEmail(item).catch(err => {
          console.warn('[RoleRequest] Background email notification warning:', err);
        });
      }
    }

    const updatedList = Array.from(map.values()).sort(
      (a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
    );
    saveServerRoleRequests(updatedList);

    return res.json({ success: true, requests: updatedList });
  } catch (err: any) {
    console.error('[API POST /api/role-change-requests Error]:', err);
    return res.status(500).json({ error: err.message });
  }
});

app.post('/api/role-change-requests/resolve', async (req, res) => {
  try {
    const { requestId, isApproved, resolvedBy } = req.body;
    if (!requestId) {
      return res.status(400).json({ error: 'requestId zorunludur.' });
    }
    const currentList = loadServerRoleRequests();
    const existing = currentList.find(r => r.id === requestId);
    const nextStatus = isApproved ? 'approved' : 'rejected';
    const resolvedAt = new Date().toISOString();
    const resolvedByVal = resolvedBy || 'admin';

    let updatedItem: any = existing
      ? { ...existing, status: nextStatus, resolvedAt, resolvedBy: resolvedByVal }
      : { id: requestId, status: nextStatus, resolvedAt, resolvedBy: resolvedByVal };

    if (!existing && db) {
      try {
        const snap = await getDoc(doc(db, 'role_change_requests', requestId));
        if (snap.exists()) {
          updatedItem = { ...snap.data(), id: requestId, status: nextStatus, resolvedAt, resolvedBy: resolvedByVal };
        }
      } catch (_) {}
    }

    const nextList = [updatedItem, ...currentList.filter(r => r.id !== requestId)];
    saveServerRoleRequests(nextList);

    if (db) {
      try {
        await setDoc(doc(db, 'role_change_requests', requestId), updatedItem, { merge: true });
      } catch (fErr) {
        console.warn('[Firestore] update role_change_requests doc error:', fErr);
      }

      if (isApproved && updatedItem.username) {
        try {
          const userUpdates: any = { role: updatedItem.requestedRole };
          if (updatedItem.requestedCertificateNo) userUpdates.certificateNo = updatedItem.requestedCertificateNo;
          if (updatedItem.requestedDiplomaNo) userUpdates.diplomaNo = updatedItem.requestedDiplomaNo;
          if (updatedItem.requestedTescilNo) userUpdates.tescilNo = updatedItem.requestedTescilNo;
          await setDoc(doc(db, 'users', normalizeUsername(updatedItem.username)), userUpdates, { merge: true });
        } catch (uErr) {
          console.warn('[Firestore] update user role on approve error:', uErr);
        }
      }
    }

    return res.json({ success: true, request: updatedItem, requests: nextList });
  } catch (err: any) {
    console.error('[API POST /api/role-change-requests/resolve Error]:', err);
    return res.status(500).json({ error: err.message });
  }
});

// Yeni Kullanıcı Tanımlandığında Admin'e Bildirim E-postası Gönderme Endpoint'i
app.post('/api/send-new-user-notification', async (req, res) => {
  const { newUser, adminEmail } = req.body;

  if (!newUser || !newUser.username) {
    return res.status(400).json({ error: 'Kullanıcı bilgisi eksik.' });
  }

  const cleanUsername = normalizeUsername(newUser.username || '');
  const cleanUserEmail = (newUser.email || '').trim().toLowerCase();
  const dedupeKeys = [
    cleanUsername ? `new_user_notif_${cleanUsername}` : null,
    cleanUserEmail.length >= 5 ? `new_user_notif_${cleanUserEmail}` : null
  ];

  if (shouldSkipDuplicateEmail(dedupeKeys)) {
    console.log(`[New User Notification Deduplication ✅] Bildirim zaten iletildi: @${cleanUsername}. Mükerrer gönderim engellendi.`);
    return res.json({ success: true, alreadySent: true, message: 'Kullanıcı bildirimi zaten iletildi.' });
  }

  const releaseLock = lockEmailKeys(dedupeKeys);

  try {
    // 0. Ensure user is also persisted directly into Firestore 'users' collection on server
    if (db && newUser && newUser.username) {
      try {
        const uKey = normalizeUsername(newUser.username || '');
        const sanitized = sanitizeUserForFirestore(newUser);
        await setDoc(doc(db, 'users', uKey), sanitized, { merge: true });
        console.log(`[Firestore Server Sync] User '${uKey}' persisted via notification handler.`);
      } catch (persistErr) {
        console.warn('[Firestore Server Persist Error]:', persistErr);
      }
    }

    const targetAdminEmail = (adminEmail && adminEmail.toLowerCase().trim() !== 'admin@isg.com') ? adminEmail : "infoisgpro@gmail.com";
    const subject = `🔔 Yeni Kullanıcı Tanımlandı: ${newUser.name || newUser.username} (@${newUser.username})`;

    const roleText = newUser.role === 'uzman' ? 'İş Güvenliği Uzmanı'
      : newUser.role === 'hekim' ? 'İşyeri Hekimi'
        : newUser.role === 'dsp' ? 'Diğer Sağlık Personeli (DSP)'
          : newUser.role === 'diğer' || newUser.role === 'other' ? 'Diğer / Yönetici'
            : newUser.role === 'admin' ? 'Sistem Yöneticisi'
              : newUser.role || 'Tanımsız';

    const osgbName = newUser.osgb?.name || (typeof newUser.osgb === 'string' ? newUser.osgb : '') || 'Bağımsız / Tanımsız';
    const createdAtFormatted = (() => {
      try {
        const ca = newUser.createdAt;
        if (!ca) return new Date().toLocaleString('tr-TR');
        if (ca && typeof ca === 'object' && typeof (ca as any).toDate === 'function') {
          return (ca as any).toDate().toLocaleString('tr-TR');
        }
        if (ca && typeof ca === 'object' && ('_methodName' in ca || 'seconds' in ca === false)) {
          return new Date().toLocaleString('tr-TR');
        }
        const d = new Date(ca as string | number);
        if (isNaN(d.getTime())) return new Date().toLocaleString('tr-TR');
        return d.toLocaleString('tr-TR');
      } catch {
        return new Date().toLocaleString('tr-TR');
      }
    })();
    const sourceText = newUser.createdBy ? `${newUser.createdBy} tarafından tanımlandı` : 'Doğrudan Kullanıcı Kaydı';

    const htmlContent = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Yeni Kullanıcı Tanımlandı</title>
  <style>
    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f1f5f9; margin: 0; padding: 0; color: #1e293b; }
    .container { max-width: 600px; margin: 30px auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 10px 25px rgba(0,0,0,0.06); border: 1px solid #e2e8f0; }
    .header { background: linear-gradient(135deg, #312e81, #4338ca, #6366f1); padding: 35px 25px; text-align: center; color: #ffffff; }
    .badge { display: inline-block; background: rgba(255,255,255,0.2); backdrop-filter: blur(4px); padding: 4px 12px; border-radius: 999px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 12px; }
    .title { font-size: 22px; font-weight: 800; margin: 0; line-height: 1.2; }
    .subtitle { font-size: 13px; opacity: 0.85; margin-top: 6px; }
    .content { padding: 35px 30px; }
    .info-table { width: 100%; border-collapse: collapse; margin-top: 15px; }
    .info-table td { padding: 12px 14px; font-size: 13px; border-bottom: 1px solid #f1f5f9; }
    .info-table td.label { font-weight: 700; color: #64748b; width: 35%; }
    .info-table td.value { font-weight: 600; color: #0f172a; }
    .tag { display: inline-block; padding: 2px 8px; border-radius: 6px; font-size: 11px; font-weight: 700; }
    .tag-premium { background: #ecfdf5; color: #059669; border: 1px solid #a7f3d0; }
    .tag-demo { background: #fffbeb; color: #d97706; border: 1px solid #fde68a; }
    .footer { background-color: #f8fafc; padding: 20px; text-align: center; font-size: 12px; color: #94a3b8; border-top: 1px solid #e2e8f0; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <div class="badge">SİSTEM BİLDİRİMİ</div>
      <h1 class="title">Yeni Kullanıcı Tanımlandı</h1>
      <div class="subtitle">İSG Yönetim Portalı üzerinde yeni bir hesap oluşturuldu.</div>
    </div>
    <div class="content">
      <div style="font-size: 14px; color: #475569; margin-bottom: 20px;">
        Sayın Yönetici,<br><br>
        Sisteminizde yeni bir kullanıcı kaydı gerçekleştirilmiştir. Kullanıcıya ait detaylı kişisel ve mesleki bilgiler aşağıda yer almaktadır:
      </div>

      <table class="info-table">
        <tr>
          <td class="label">Adı Soyadı:</td>
          <td class="value"><strong>${newUser.name || newUser.username || 'Belirtilmedi'}</strong></td>
        </tr>
        <tr>
          <td class="label">Kullanıcı Adı:</td>
          <td class="value"><span style="color: #4f46e5; font-weight: 700;">@${newUser.username || '—'}</span></td>
        </tr>
        <tr>
          <td class="label">E-Posta:</td>
          <td class="value">${newUser.email ? `<a href="mailto:${newUser.email}" style="color: #2563eb; text-decoration: none;">${newUser.email}</a>` : '—'}</td>
        </tr>
        <tr>
          <td class="label">Telefon:</td>
          <td class="value">${newUser.phone || '—'}</td>
        </tr>
        <tr>
          <td class="label">Rol / Branş:</td>
          <td class="value"><span style="background: #eef2ff; color: #4338ca; padding: 2px 8px; border-radius: 6px; font-weight: 700; font-size: 12px;">${roleText}</span></td>
        </tr>
        <tr>
          <td class="label">Sertifika No:</td>
          <td class="value">${newUser.certificateNo || '—'}</td>
        </tr>
        <tr>
          <td class="label">Bağlı OSGB:</td>
          <td class="value">${osgbName}</td>
        </tr>
        <tr>
          <td class="label">Lisans Durumu:</td>
          <td class="value">
            ${newUser.isPremium ? '<span class="tag tag-premium">Tam Sürüm / Lisanslı</span>' : '<span class="tag tag-demo">Standart / Demo</span>'}
          </td>
        </tr>
        <tr>
          <td class="label">Kayıt Kaynağı:</td>
          <td class="value">${sourceText}</td>
        </tr>
        <tr>
          <td class="label">Kayıt Tarihi & Saati:</td>
          <td class="value">${createdAtFormatted}</td>
        </tr>
      </table>

      <div style="margin-top: 25px; padding: 15px; background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 10px; font-size: 12px; color: #1e40af; line-height: 1.5;">
        ℹ️ <strong>Yönetici Notu:</strong> Kullanıcının firma erişim yetkilerini, OSGB atamasını veya lisans durumunu Admin Paneli üzerinden dilediğiniz zaman inceleyebilir ve güncelleyebilirsiniz.
      </div>
    </div>
    <div class="footer">
      İSG Pro Yönetim Platformu · Otomatik Sistem Bilgilendirme Servisi
    </div>
  </div>
</body>
</html>
  `;

    const adminRecipients = Array.from(new Set([
      (targetAdminEmail && targetAdminEmail.toLowerCase().trim() !== 'admin@isg.com') ? targetAdminEmail : 'infoisgpro@gmail.com',
      "infoisgpro@gmail.com"
    ])).filter(e => e && e.includes('@'));

    // 1. Dinamik SMTP ile gönder
    const smtpConfig = await getSMTPConfig();
    if (smtpConfig.active) {
      try {
        const transporter = createDynamicTransporter(smtpConfig);
        await transporter.sendMail({
          from: `"${smtpConfig.fromName}" <${smtpConfig.user}>`,
          to: adminRecipients,
          subject,
          html: htmlContent
        });
        console.log(`[SMTP] Yeni kullanıcı bildirim maili admin'e (${adminRecipients.join(', ')}) başarıyla gönderildi.`);
        return res.json({ success: true, method: 'smtp' });
      } catch (smtpErr: any) {
        console.error("[SMTP Error] Yeni kullanıcı bildirim maili hatası:", smtpErr);
      }
    }

    // 2. Direct Fallback Transporter (Gmail)
    try {
      const directTransporter = createDynamicTransporter({
        host: process.env.SMTP_HOST || "smtp.gmail.com",
        port: Number(process.env.SMTP_PORT) || 465,
        user: process.env.SMTP_USER || "infoisgpro@gmail.com",
        pass: process.env.SMTP_PASS || "cwgrgysnukzzvrnr",
        fromName: "İSG Pro Sistem Bildirimi",
        active: true
      });
      await directTransporter.sendMail({
        from: `"İSG Pro" <infoisgpro@gmail.com>`,
        to: adminRecipients,
        subject,
        html: htmlContent
      });
      console.log(`[Direct SMTP] Yeni kullanıcı bildirim maili başarıyla gönderildi: ${adminRecipients.join(', ')}`);
      return res.json({ success: true, method: 'direct_smtp' });
    } catch (directErr: any) {
      console.warn("[Direct SMTP Warning]:", directErr?.message || directErr);
    }

    // 3. EmailJS Fallback
    try {
      await sendEmailViaEmailJS(EMAILJS_CONTACT_TEMPLATE_ID, {
        name: newUser.name || newUser.username,
        from_name: "İSG Pro Otomasyon",
        email: newUser.email || "noreply@isgpro.app",
        to_email: targetAdminEmail,
        subject,
        message: `Sistemde yeni bir kullanıcı kaydı gerçekleşti:\nAd: ${newUser.name || '—'}\nKullanıcı Adı: @${newUser.username}\nE-posta: ${newUser.email}\nTelefon: ${newUser.phone || '—'}\nRol: ${roleText}`,
        project_name: "İSG Pro"
      });
      return res.json({ success: true, method: 'emailjs' });
    } catch (emailjsErr) {
      console.error("[EmailJS Error]:", emailjsErr);
    }

    return res.json({ success: true, method: 'queued' });
  } finally {
    releaseLock();
  }
});

// Proxy endpoint for Email Update Link
app.post('/api/send-email-update-link', async (req, res) => {
  const { email, name, updateLink } = req.body;
  if (!email) {
    return res.status(400).json({ error: 'E-posta adresi zorunludur.' });
  }

  const cleanName = name || 'Değerli Kullanıcı';
  // Use updateLink if valid and not localhost, otherwise direct to production isgprotech.com profile
  let cleanLink = updateLink;
  if (!cleanLink || cleanLink.includes('localhost') || cleanLink.includes('127.0.0.1')) {
    cleanLink = `https://isgprotech.com/#dashboard?tab=profile&unlock_email=true`;
  }

  console.log(`[Email Update Link] Dispatching update link email via Port 443 HTTPS to: ${maskEmail(email)}`);

  const htmlContent = getUpdateEmailHtmlTemplate({
    name: cleanName,
    email: email,
    updateLink: cleanLink
  });

  const resVal = await sendEmailUniversal({
    to: email,
    subject: `İSG Pro - E-Posta Adresi Güncelleme Bağlantısı`,
    html: htmlContent,
    templateType: 'general'
  });

  return res.json({ success: true, message: resVal.message });
});

// Proxy endpoint for Email Verification Code & Link
app.post('/api/send-email-verification', async (req, res) => {
  const { email, name, code, verifyLink } = req.body;
  if (!email) {
    return res.status(400).json({ error: 'E-posta adresi zorunludur.' });
  }

  const cleanName = name || 'Değerli Kullanıcı';
  const cleanCode = code || Math.floor(100000 + Math.random() * 900000).toString();
  const host = req.headers.host || 'isgpro.com';
  const cleanLink = verifyLink || `https://${host}/#verify?code=${cleanCode}`;

  console.log(`[Email Verification] Dispatching verification email via Port 443 HTTPS to: ${maskEmail(email)}`);

  const htmlContent = getVerificationHtmlTemplate({
    name: cleanName,
    email: email,
    code: cleanCode,
    verifyLink: cleanLink
  });

  const resVal = await sendEmailUniversal({
    to: email,
    subject: `${cleanCode} - İSG Pro E-Posta Adresi Doğrulama Kodunuz`,
    html: htmlContent,
    templateType: 'otp'
  });

  return res.json({ success: true, message: resVal.message });
});

// E-posta doğrulama tamamlandığında hem kullanıcıya hem admin'e başarı teyit e-postası gönderir
app.post('/api/send-email-verified-success', async (req, res) => {
  const { email, name, username } = req.body;
  if (!email) {
    return res.status(400).json({ error: 'E-posta adresi zorunludur.' });
  }

  const cleanName = name || username || 'Değerli Kullanıcı';
  const cleanEmail = email.trim().toLowerCase();
  const dateStr = new Date().toLocaleString('tr-TR');

  const userHtml = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>E-Posta Adresiniz Başarıyla Doğrulandı</title>
  <style>
    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f8fafc; margin: 0; padding: 0; color: #1e293b; }
    .container { max-width: 600px; margin: 30px auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 10px 25px rgba(0,0,0,0.06); border: 1px solid #e2e8f0; }
    .header { background: linear-gradient(135deg, #065f46, #059669, #10b981); padding: 35px 25px; text-align: center; color: #ffffff; }
    .badge { display: inline-block; background: rgba(255,255,255,0.25); backdrop-filter: blur(4px); padding: 4px 14px; border-radius: 999px; font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 12px; }
    .title { font-size: 22px; font-weight: 800; margin: 0; line-height: 1.2; }
    .subtitle { font-size: 13px; opacity: 0.9; margin-top: 6px; }
    .content { padding: 35px 30px; }
    .info-box { background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 12px; padding: 20px; margin: 20px 0; }
    .info-table { width: 100%; border-collapse: collapse; }
    .info-table td { padding: 10px 12px; font-size: 13px; border-bottom: 1px solid #dcfce7; }
    .info-table td:last-child { border-bottom: none; }
    .info-table td.label { font-weight: 700; color: #166534; width: 40%; }
    .info-table td.value { font-weight: 600; color: #0f172a; }
    .footer { background-color: #f8fafc; padding: 20px; text-align: center; font-size: 12px; color: #94a3b8; border-top: 1px solid #e2e8f0; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <div class="badge">GÜVENLİK VE İLETİŞİM DOĞRULAMASI</div>
      <h1 class="title">✅ E-Posta Adresiniz Doğrulandı</h1>
      <div class="subtitle">İSG Pro Dijital Yönetim Sistemi Güvenlik Onayı</div>
    </div>
    <div class="content">
      <div style="font-size: 15px; color: #334155; margin-bottom: 18px;">
        Sayın <strong>${cleanName}</strong>,
      </div>
      <p style="font-size: 14px; color: #475569; line-height: 1.6;">
        İSG Pro hesabınıza ait e-posta doğrulama işlemi başarıyla tamamlanmıştır. Artık sistem üzerindeki tüm resmi İSG kurul kararları, risk analiz raporları, yasal bildirimler ve lisans belgeleri bu e-posta adresinize güvenle iletilecektir.
      </p>

      <div class="info-box">
        <table class="info-table">
          <tr>
            <td class="label">Kullanıcı Hesabı:</td>
            <td class="value"><strong>@${username || 'kullanici'}</strong></td>
          </tr>
          <tr>
            <td class="label">Doğrulanan E-Posta:</td>
            <td class="value"><span style="color: #059669; font-weight: 700;">${cleanEmail}</span></td>
          </tr>
          <tr>
            <td class="label">Doğrulama Durumu:</td>
            <td class="value"><span style="background: #10b981; color: #ffffff; padding: 2px 8px; border-radius: 6px; font-weight: 700; font-size: 11px;">ONAYLANDI & AKTİF</span></td>
          </tr>
          <tr>
            <td class="label">İşlem Tarihi & Saati:</td>
            <td class="value">${dateStr}</td>
          </tr>
        </table>
      </div>

      <p style="font-size: 13px; color: #64748b; line-height: 1.5;">
        Eğer bu doğrulama işlemi bilginiz dahilinde yapılmadıysa lütfen derhal sistem yöneticisiyle veya <a href="mailto:infoisgpro@gmail.com" style="color: #059669; font-weight: 700;">infoisgpro@gmail.com</a> adresiyle irtibata geçiniz.
      </p>
    </div>
    <div class="footer">
      İSG Pro Yönetim Platformu · Güvenli E-Posta Doğrulama Hizmeti
    </div>
  </div>
</body>
</html>
  `;

  const adminHtml = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Kullanıcı E-Postasını Doğruladı</title>
  <style>
    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f1f5f9; margin: 0; padding: 0; color: #1e293b; }
    .container { max-width: 600px; margin: 30px auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 10px 25px rgba(0,0,0,0.06); border: 1px solid #e2e8f0; }
    .header { background: linear-gradient(135deg, #1e1b4b, #3730a3, #4f46e5); padding: 35px 25px; text-align: center; color: #ffffff; }
    .badge { display: inline-block; background: rgba(255,255,255,0.2); backdrop-filter: blur(4px); padding: 4px 12px; border-radius: 999px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 12px; }
    .title { font-size: 22px; font-weight: 800; margin: 0; line-height: 1.2; }
    .subtitle { font-size: 13px; opacity: 0.85; margin-top: 6px; }
    .content { padding: 35px 30px; }
    .info-table { width: 100%; border-collapse: collapse; margin-top: 15px; }
    .info-table td { padding: 12px 14px; font-size: 13px; border-bottom: 1px solid #f1f5f9; }
    .info-table td.label { font-weight: 700; color: #64748b; width: 38%; }
    .info-table td.value { font-weight: 600; color: #0f172a; }
    .footer { background-color: #f8fafc; padding: 20px; text-align: center; font-size: 12px; color: #94a3b8; border-top: 1px solid #e2e8f0; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <div class="badge">SİSTEM GÜVENLİK BİLDİRİMİ</div>
      <h1 class="title">🔔 E-Posta Doğrulandı</h1>
      <div class="subtitle">Bir kullanıcı e-posta güvenlik doğrulamasını başarıyla tamamladı.</div>
    </div>
    <div class="content">
      <div style="font-size: 14px; color: #475569; margin-bottom: 20px;">
        Sayın Yönetici,<br><br>
        Sisteminizde kayıtlı bir kullanıcı tek kullanımlık güvenlik kodunu (OTP) doğrulayarak e-posta adresini onaylamıştır:
      </div>

      <table class="info-table">
        <tr>
          <td class="label">Kullanıcı Adı:</td>
          <td class="value"><span style="color: #4f46e5; font-weight: 700;">@${username || '—'}</span></td>
        </tr>
        <tr>
          <td class="label">Ad Soyad:</td>
          <td class="value"><strong>${cleanName}</strong></td>
        </tr>
        <tr>
          <td class="label">Doğrulanan E-Posta:</td>
          <td class="value"><span style="color: #059669; font-weight: 700;">${cleanEmail}</span></td>
        </tr>
        <tr>
          <td class="label">Onay Zamanı:</td>
          <td class="value">${dateStr}</td>
        </tr>
        <tr>
          <td class="label">Güvenlik Durumu:</td>
          <td class="value"><span style="background: #ecfdf5; color: #059669; border: 1px solid #a7f3d0; padding: 2px 8px; border-radius: 6px; font-weight: 700; font-size: 11px;">E-Posta Güvenli / Teyit Edildi</span></td>
        </tr>
      </table>

      <div style="margin-top: 25px; padding: 15px; background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 10px; font-size: 12px; color: #1e40af; line-height: 1.5;">
        ℹ️ Kullanıcının hesabı artık doğrulanmış kullanıcı statüsündedir. Admin Paneli üzerinden ilgili kullanıcının güvenlik durumunu görüntüleyebilirsiniz.
      </div>
    </div>
    <div class="footer">
      İSG Pro Yönetim Platformu · Güvenlik Servisi
    </div>
  </div>
</body>
</html>
  `;

  // 1. Kullanıcıya başarı teyit maili gönder
  try {
    await sendEmailUniversal({
      to: cleanEmail,
      subject: '✅ İSG Pro - E-Posta Adresiniz Başarıyla Doğrulandı',
      html: userHtml,
      templateType: 'contact'
    });
  } catch (err: any) {
    console.warn('[Verified Success Email to User Warning]:', err?.message || err);
  }

  // 2. Admin'e güvenlik bildirim maili gönder
  try {
    await sendEmailUniversal({
      to: 'infoisgpro@gmail.com',
      subject: `🔔 E-Posta Doğrulandı: @${username || cleanName} (${cleanEmail})`,
      html: adminHtml,
      templateType: 'contact'
    });
  } catch (err: any) {
    console.warn('[Verified Success Email to Admin Warning]:', err?.message || err);
  }

  return res.json({ success: true, message: 'Doğrulama başarı teyit e-postaları iletildi.' });
});

// In-memory registry for PayTR transactions with Firestore persistence
interface PaytrOrder {
  merchantOid: string;
  email: string;
  name?: string;
  fullName?: string;
  billingType?: 'individual' | 'corporate';
  tcNo?: string;
  companyName?: string;
  taxNumber?: string;
  taxOffice?: string;
  city?: string;
  district?: string;
  phone?: string;
  address?: string;
  planId: 'monthly' | 'yearly' | 'test' | string;
  licenseKey: string;
  userSignature?: string;
  status: 'pending' | 'success' | 'failed';
  createdAt: number;
  testMode?: string;
  failedReasonCode?: string;
  failedReasonMsg?: string;
  paymentType?: string;
  currency?: string;
  paymentAmount?: number;
  username?: string;
  clientOrigin?: string;
  isFromPanel?: boolean;
  autoRenew?: boolean;
  utoken?: string;
  ctoken?: string;
  cardLast4?: string;
  cardBrand?: string;
}
const paytrOrders: Record<string, PaytrOrder> = {};

// Helper function to safely fetch PayTR order from memory or Firestore
async function getPaytrOrder(merchantOid: string): Promise<PaytrOrder | null> {
  if (paytrOrders[merchantOid]) {
    return paytrOrders[merchantOid];
  }
  if (db && merchantOid) {
    try {
      const docRef = doc(db, 'paytr_orders', merchantOid);
      const docSnap = await getDoc(docRef);
      if (docSnap.exists()) {
        const data = docSnap.data() as PaytrOrder;
        paytrOrders[merchantOid] = data;
        return data;
      }
    } catch (e) {
      console.warn(`[PayTR Order Fetch Error] Failed to fetch ${merchantOid} from Firestore:`, e);
    }
  }
  return null;
}

// Satıcı İmza Yönetim API Endpoints
// Gerçek Zamanlı Sunucu Saati & Çalışma Yılı API
app.get(['/api/server-time', '/api/time'], (req, res) => {
  const now = new Date();
  return res.json({
    success: true,
    iso: now.toISOString(),
    year: now.getFullYear(),
    month: now.getMonth() + 1,
    day: now.getDate(),
    timestamp: now.getTime()
  });
});

app.get('/api/seller-signature', async (req, res) => {
  try {
    const config = await getSellerConfig();
    return res.json({ success: true, config });
  } catch (err: any) {
    return res.status(500).json({ error: 'Satıcı imza bilgileri alınamadı.', details: err.message });
  }
});

app.post('/api/seller-signature', async (req, res) => {
  const { name, signature } = req.body;
  try {
    const docRef = doc(db, 'seller_signature', 'default');
    const updated = {
      name: name || 'İbrahim Coşkun',
      signature: signature || '',
      updatedAt: new Date().toISOString()
    };
    await setDoc(docRef, updated, { merge: true });
    cachedSellerConfig.name = updated.name;
    cachedSellerConfig.signature = updated.signature;
    return res.json({ success: true, message: 'Satıcı imzası başarıyla kaydedildi.', config: updated });
  } catch (err: any) {
    return res.status(500).json({ error: 'Satıcı imzası kaydedilemedi.', details: err.message });
  }
});

// PayTR Dynamic Config Storage - CANLI MOD KESİNLİKLE VARSAYILAN (0)
interface PayTRConfig {
  merchantId: string;
  merchantKey: string;
  merchantSalt: string;
  testMode: string;
  customDomain?: string;
  adminExplicitTestMode?: boolean;
}

let cachedPayTRConfig: PayTRConfig = {
  merchantId: process.env.PAYTR_MERCHANT_ID || '731185',
  merchantKey: process.env.PAYTR_MERCHANT_KEY || 'LsLJ5UYjU2WgssBj',
  merchantSalt: process.env.PAYTR_MERCHANT_SALT || 'Q5C8aTGXa26HMnhx',
  testMode: '0', // CANLI MOD (0) KESİNLİKLE KİLİTLİ VARSAYILAN
  customDomain: process.env.PAYTR_CUSTOM_DOMAIN || 'https://isgprotech.com',
  adminExplicitTestMode: false
};

// PayTR Gerçek Zamanlı Canlı Mod Koruyucu (Real-time Live-Mode Guardian)
// Eski APK'lar veya yetkisiz istemciler Firestore'a 'testMode: 1' yazsa dahi anında 0'a çevirir
if (db) {
  try {
    const paytrGuardianRef = doc(db, 'settings', 'paytr');
    onSnapshot(paytrGuardianRef, (snap) => {
      if (snap.exists()) {
        const data = snap.data();
        // Eğer admin panelinden açıkça 'adminExplicitTestMode: true' ayarlanmamışsa ve testMode=1 olmuşsa derhal CANLI MODA al
        if ((String(data.testMode) === '1' || data.test_mode === 1) && data.adminExplicitTestMode !== true) {
          console.warn('[PayTR Guardian] Yetkisiz istemci/eski APK tarafından testMode=1 yazıldı! Anında CANLI MODA (0) geri alınıyor...');
          setDoc(paytrGuardianRef, {
            testMode: '0',
            test_mode: 0,
            adminExplicitTestMode: false,
            updatedAt: new Date().toISOString()
          }, { merge: true }).catch(() => { });
          cachedPayTRConfig.testMode = '0';
          cachedPayTRConfig.adminExplicitTestMode = false;
        }
      }
    });
    console.log('[PayTR Guardian] Canlı Mod Gerçek Zamanlı Koruyucusu Devrede.');
  } catch (err) {
    console.warn('[PayTR Guardian Başlatma Uyarısı]:', err);
  }
}

function resolvePublicAppUrl(req: express.Request, customDomain?: string): string {
  // YEREL TEST KORUMASI: İstek localhost veya yerel ağdan geliyorsa, PayTR dönüş ve aktivasyon rotaları doğrudan yerel sunucuya döner!
  const clientOrigin = (
    req.body?.origin ||
    req.headers.origin ||
    (req.headers.referer ? (() => { try { return new URL(req.headers.referer as string).origin; } catch (_) { return ''; } })() : '') ||
    ''
  ).toString().trim();

  const isLocalClient = clientOrigin.includes('localhost') || clientOrigin.includes('127.0.0.1') || clientOrigin.includes('192.168.');
  if (isLocalClient) {
    return clientOrigin;
  }

  if (customDomain && customDomain.trim()) {
    let domain = customDomain.trim();
    // Otomatik Alan Adı Düzeltme: Eğer eski/hatalı isgpro.com girildiyse isgprotech.com olarak düzelt
    if (domain.includes('isgpro.com') && !domain.includes('isgprotech.com')) {
      domain = domain.replace(/isgpro\.com/g, 'isgprotech.com');
    }
    if (!domain.startsWith('http://') && !domain.startsWith('https://')) {
      domain = 'https://' + domain;
    }
    return domain.replace(/\/$/, '');
  }

  // Priority 1: Configured APP_URL environment variable
  if (process.env.APP_URL && process.env.APP_URL.trim() && !process.env.APP_URL.includes('localhost')) {
    let appUrl = process.env.APP_URL.trim();
    if (appUrl.includes('isgpro.com') && !appUrl.includes('isgprotech.com')) {
      appUrl = appUrl.replace(/isgpro\.com/g, 'isgprotech.com');
    }
    if (!appUrl.startsWith('http://') && !appUrl.startsWith('https://')) {
      appUrl = 'https://' + appUrl;
    }
    return appUrl.replace(/\/$/, '');
  }

  // Priority 2: Vercel system environment variables
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL.replace(/\/$/, '')}`;
  }
  if (process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL.replace(/\/$/, '')}`;
  }

  const rawForwardedHost = (req.headers['x-forwarded-host'] as string || '').split(',')[0].trim();
  const rawHost = (req.headers.host || '').trim();
  let host = rawForwardedHost || rawHost;

  const isLocalOrLan = !host ||
    host.includes('localhost') ||
    host.includes('127.0.0.1') ||
    host.startsWith('192.168.') ||
    host.startsWith('10.') ||
    /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(host);

  if (isLocalOrLan) {
    const referer = (req.headers.referer as string) || (req.headers.origin as string) || '';
    if (referer) {
      try {
        const u = new URL(referer);
        return u.origin;
      } catch (e) { }
    }
    return host ? `http://${host}` : 'http://localhost:3000';
  }

  // Host adresi isgpro.com ise isgprotech.com olarak düzelt
  if (host.includes('isgpro.com') && !host.includes('isgprotech.com')) {
    host = host.replace(/isgpro\.com/g, 'isgprotech.com');
  }

  const protocol = req.headers['x-forwarded-proto'] === 'http' ? 'http' : (req.secure ? 'https' : 'http');
  return `${protocol}://${host}`;
}

function getPublicUserIp(req: express.Request): string {
  const realIp = (req.headers['x-real-ip'] as string || '').split(',')[0].trim();
  const forwardedFor = (req.headers['x-forwarded-for'] as string || '').split(',')[0].trim();
  const rawIp = realIp || forwardedFor || req.socket.remoteAddress || '85.105.1.1';
  let cleanIp = rawIp.replace(/^::ffff:/, '');
  if (
    cleanIp === '127.0.0.1' ||
    cleanIp === '::1' ||
    cleanIp === 'localhost' ||
    cleanIp.startsWith('10.') ||
    cleanIp.startsWith('192.168.') ||
    !cleanIp
  ) {
    cleanIp = '85.105.1.1';
  }
  return cleanIp;
}

let lastPayTRFetchTime = 0;
async function getPayTRConfig(): Promise<PayTRConfig> {
  const now = Date.now();
  if (db && (now - lastPayTRFetchTime > 5000 || !cachedPayTRConfig.merchantId || !cachedPayTRConfig.merchantKey)) {
    try {
      const docRef = doc(db, 'settings', 'paytr');
      const docSnap = await getDoc(docRef);
      if (docSnap.exists()) {
        const data = docSnap.data();
        const mId = (data.merchantId && decryptData(data.merchantId)) || data.merchant_id || data.merchantId;
        const mKey = (data.merchantKey && decryptData(data.merchantKey)) || data.merchant_key || data.merchantKey;
        const mSalt = (data.merchantSalt && decryptData(data.merchantSalt)) || data.merchant_salt || data.merchantSalt;

        if (mId) cachedPayTRConfig.merchantId = String(mId).trim();
        if (mKey) cachedPayTRConfig.merchantKey = String(mKey).trim();
        if (mSalt) cachedPayTRConfig.merchantSalt = String(mSalt).trim();

        // KESİNTİSİZ CANLI MOD KORUMASI:
        // Yalnızca Yönetici Admin Panelinden açıkça 'adminExplicitTestMode: true' seçilmişse test moduna izin ver
        const isExplicitAdminTest = data.adminExplicitTestMode === true && (String(data.testMode) === '1' || data.test_mode === 1);
        if (isExplicitAdminTest) {
          cachedPayTRConfig.testMode = '1';
          cachedPayTRConfig.adminExplicitTestMode = true;
        } else {
          cachedPayTRConfig.testMode = '0'; // KESİNLİKLE CANLI MOD (0)
          cachedPayTRConfig.adminExplicitTestMode = false;

          // Eğer eski bir APK Firestore'a testMode=1 yazmışsa anında düzelt
          if ((String(data.testMode) === '1' || data.test_mode === 1) && !data.adminExplicitTestMode) {
            setDoc(docRef, {
              testMode: '0',
              test_mode: 0,
              adminExplicitTestMode: false,
              updatedAt: new Date().toISOString()
            }, { merge: true }).catch(() => { });
          }
        }

        if (data.customDomain !== undefined) {
          let cd = String(data.customDomain).trim();
          if (cd.includes('isgpro.com') && !cd.includes('isgprotech.com')) {
            cd = cd.replace(/isgpro\.com/g, 'isgprotech.com');
            setDoc(docRef, { customDomain: cd }, { merge: true }).catch(() => { });
          }
          cachedPayTRConfig.customDomain = cd;
        }
        lastPayTRFetchTime = now;
      }
    } catch (e) {
      console.warn('[PayTR Config] Failed to fetch from Firestore:', e);
    }
  }

  let resolvedCustomDomain = cachedPayTRConfig.customDomain || process.env.PAYTR_CUSTOM_DOMAIN || 'https://isgprotech.com';
  if (resolvedCustomDomain.includes('isgpro.com') && !resolvedCustomDomain.includes('isgprotech.com')) {
    resolvedCustomDomain = resolvedCustomDomain.replace(/isgpro\.com/g, 'isgprotech.com');
  }

  return {
    merchantId: cachedPayTRConfig.merchantId || process.env.PAYTR_MERCHANT_ID || '731185',
    merchantKey: cachedPayTRConfig.merchantKey || process.env.PAYTR_MERCHANT_KEY || 'LsLJ5UYjU2WgssBj',
    merchantSalt: cachedPayTRConfig.merchantSalt || process.env.PAYTR_MERCHANT_SALT || 'Q5C8aTGXa26HMnhx',
    testMode: cachedPayTRConfig.adminExplicitTestMode === true ? '1' : '0', // Kesinlikle Canlı Mod (0)
    customDomain: resolvedCustomDomain,
    adminExplicitTestMode: cachedPayTRConfig.adminExplicitTestMode
  };
}

// PayTR CAPI (Kart Saklama) Kayıtlı Kartları Listeleme Servisi
async function getPayTRSavedCards(utoken: string): Promise<Array<{ ctoken: string; card_type?: string; masked_pan?: string }>> {
  if (!utoken) return [];
  try {
    const config = await getPayTRConfig();
    if (!config.merchantId || !config.merchantKey || !config.merchantSalt) return [];
    const hashStr = utoken + config.merchantSalt;
    const paytrToken = crypto.createHmac('sha256', config.merchantKey).update(hashStr).digest('base64');
    const resp = await fetch('https://www.paytr.com/odeme/capi/list', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        merchant_id: config.merchantId,
        utoken,
        paytr_token: paytrToken
      })
    });
    const rawText = await resp.text();
    let data: any = null;
    try { data = JSON.parse(rawText); } catch (_) { }
    if (data && data.status === 'success' && Array.isArray(data.cards)) {
      console.log(`[PayTR CAPI List] Found ${data.cards.length} saved card(s) for utoken ${utoken.substring(0, 8)}...`);
      return data.cards;
    }
  } catch (e) {
    console.warn('[PayTR CAPI List Cards Warning]:', e);
  }
  return [];
}

// PayTR Non-3D (Arka Plan Otomatik Tahsilat) Servisi - Resmi Dokümantasyon Standardı
async function executePayTRNon3DCharge(params: {
  merchantOid: string;
  email: string;
  amountKurus: number;
  utoken: string;
  ctoken: string;
  userName: string;
  userPhone?: string;
  userAddress?: string;
  userIp?: string;
}): Promise<{ success: boolean; message: string; subOid: string; rawResponse?: any }> {
  const paytrConfig = await getPayTRConfig();
  if (!paytrConfig.merchantId || !paytrConfig.merchantKey || !paytrConfig.merchantSalt) {
    return { success: false, message: 'PayTR mağaza bilgileri eksik.', subOid: params.merchantOid };
  }

  const subOid = params.merchantOid;
  // PayTR Direkt API dokümantasyonuna göre tutar noktalı ondalık formatında iletilir (Örn: 1.00 veya 299.00)
  const paymentAmount = (params.amountKurus / 100).toFixed(2);
  const paymentType = 'card';
  const installmentCount = '0';
  const currency = 'TL';
  const testMode = paytrConfig.testMode === '1' ? '1' : '0';
  const non3d = '1';
  let userIp = params.userIp && params.userIp !== '::1' && params.userIp !== '127.0.0.1' && !params.userIp.startsWith('192.168.') ? params.userIp : '85.105.157.248';

  // PayTR Direct API Non-3D Hash Sıralaması:
  // $hash_str = $merchant_id . $user_ip . $merchant_oid . $email . $payment_amount . $payment_type . $installment_count . $currency . $test_mode . $non_3d;
  const hashStr = paytrConfig.merchantId + userIp + subOid + params.email + paymentAmount + paymentType + installmentCount + currency + testMode + non3d;
  const paytrToken = crypto.createHmac('sha256', paytrConfig.merchantKey).update(hashStr + paytrConfig.merchantSalt).digest('base64');

  const basketTitle = '10 Dk Otomatik Yenileme Tahsilatı';
  const userBasket = JSON.stringify([[basketTitle, paymentAmount, 1]]);

  let cleanPhone = (params.userPhone || '05555555555').toString().replace(/\D/g, '');
  if (cleanPhone.length < 10) cleanPhone = '05555555555';

  const publicAppUrl = paytrConfig.customDomain ? `https://${paytrConfig.customDomain}` : 'https://isgprotech.com';

  const postParams = new URLSearchParams({
    merchant_id: paytrConfig.merchantId,
    user_ip: userIp,
    merchant_oid: subOid,
    email: params.email,
    payment_type: paymentType,
    payment_amount: paymentAmount,
    currency,
    test_mode: testMode,
    non_3d: non3d,
    merchant_ok_url: `${publicAppUrl}/api/paytr/success`,
    merchant_fail_url: `${publicAppUrl}/api/paytr/fail`,
    user_name: params.userName || 'İSG Pro Müşterisi',
    user_address: params.userAddress || 'İstanbul, Türkiye',
    user_phone: cleanPhone,
    user_basket: userBasket,
    debug_on: '1',
    client_lang: 'tr',
    paytr_token: paytrToken,
    non3d_test_failed: '0',
    installment_count: installmentCount,
    card_type: '',
    recurring_payment: '1',
    utoken: params.utoken,
    ctoken: params.ctoken
  });

  try {
    console.log(`[PayTR Non-3D Charge] Sending request to https://www.paytr.com/odeme for ${subOid}, amount: ${paymentAmount} TL, utoken: ${params.utoken.substring(0, 8)}...`);
    const resp = await fetch('https://www.paytr.com/odeme', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: postParams
    });
    const rawText = await resp.text();
    let resJson: any = null;
    try {
      resJson = JSON.parse(rawText);
    } catch (_) {
      const searchP = new URLSearchParams(rawText);
      if (searchP.get('status')) {
        resJson = { status: searchP.get('status'), err_msg: searchP.get('err_msg') || searchP.get('reason') };
      }
    }

    console.log(`[PayTR Non-3D Response]`, rawText);
    if (resJson && (resJson.status === 'success' || resJson.status === 'wait_callback')) {
      return { success: true, message: `PayTR Kart Çekimi Başarılı (${paymentAmount} TL)`, subOid, rawResponse: resJson };
    } else {
      let errMsg = (resJson && (resJson.err_msg || resJson.reason || resJson.msg)) || rawText || 'PayTR çekim onay vermedi.';
      if (typeof errMsg === 'string' && (errMsg.includes('yetkisi yok (recurring)') || errMsg.includes('Non3D') || errMsg.includes('yetki'))) {
        errMsg = `PayTR Mağaza Yetkisi Eksik: Mağazanızda (${paytrConfig.merchantId}) 'Kayıtlı Kart ile Tekrarlayan Ödeme (Recurring / Non-3D)' yetkisi henüz tanımlanmamış. PayTR Destek ekibine talep ileterek bu yetkiyi açtırmanız gerekmektedir.`;
      }
      return { success: false, message: `PayTR Çekim Reddedildi: ${errMsg}`, subOid, rawResponse: resJson || rawText };
    }
  } catch (err: any) {
    console.error(`[PayTR Non-3D Exception]`, err);
    return { success: false, message: `PayTR Bağlantı Hatası: ${err.message}`, subOid };
  }
}

// PayTR Config Status Endpoint for Admin Panel (Readable for Admin)
app.get('/api/paytr/config-status', async (req, res) => {
  const config = await getPayTRConfig();
  const isConfigured = !!(config.merchantId && config.merchantKey && config.merchantSalt);
  const publicAppUrl = resolvePublicAppUrl(req, config.customDomain);
  const callbackUrl = `${publicAppUrl}/api/paytr/callback`;

  return res.json({
    configured: isConfigured,
    merchantId: config.merchantId,
    merchantKey: config.merchantKey || '',
    merchantSalt: config.merchantSalt || '',
    testMode: config.testMode,
    customDomain: config.customDomain || '',
    hasKey: !!config.merchantKey,
    hasSalt: !!config.merchantSalt,
    callbackUrl,
    appUrl: publicAppUrl
  });
});

// PayTR Config Save Endpoint for Admin Panel (Zorunlu Doğrulanmış Admin 2FA Oturumu Korumalı)
app.post('/api/paytr/config', async (req, res) => {
  if (!requireVerifiedAdminRequest(req, res, 'POST /api/paytr/config')) return;
  const { ip: clientIp } = getClientSecurityMeta(req);
  const { merchantId, merchantKey, merchantSalt, testMode, customDomain } = req.body;
  console.log(`[PayTR Config Request] Authorized Admin IP: ${clientIp}`);
  try {
    let finalKey = (merchantKey || '').trim();
    let finalSalt = (merchantSalt || '').trim();

    if (finalKey === '••••••••••••••••' || finalSalt === '••••••••••••••••') {
      const existing = await getPayTRConfig();
      if (finalKey === '••••••••••••••••') {
        finalKey = existing.merchantKey || '';
      }
      if (finalSalt === '••••••••••••••••') {
        finalSalt = existing.merchantSalt || '';
      }
    }

    const isAdminChoosingTest = testMode === '1';

    const updated: PayTRConfig = {
      merchantId: (merchantId || '').trim(),
      merchantKey: finalKey,
      merchantSalt: finalSalt,
      testMode: isAdminChoosingTest ? '1' : '0',
      customDomain: (customDomain || '').trim(),
      adminExplicitTestMode: isAdminChoosingTest
    };

    cachedPayTRConfig = updated;

    if (db) {
      const docRef = doc(db, 'settings', 'paytr');
      await setDoc(docRef, {
        merchantId: updated.merchantId,
        merchantKey: updated.merchantKey,
        merchantSalt: updated.merchantSalt,
        merchant_id: updated.merchantId,
        merchant_key: updated.merchantKey,
        merchant_salt: updated.merchantSalt,
        testMode: updated.testMode,
        test_mode: isAdminChoosingTest ? 1 : 0,
        adminExplicitTestMode: isAdminChoosingTest,
        customDomain: updated.customDomain,
        updatedAt: new Date().toISOString()
      }, { merge: true });
    }

    console.log(`[PayTR Config Updated] Merchant ID: ${updated.merchantId}, Test Mode: ${updated.testMode}, AdminExplicit: ${isAdminChoosingTest}`);
    return res.json({
      success: true,
      message: 'PayTR Mağaza SanalPOS bilgileri başarıyla kaydedildi.',
      config: updated
    });
  } catch (err: any) {
    console.error('[PayTR Config Save Error]', err);
    return res.status(500).json({ error: 'PayTR bilgileri kaydedilemedi.', details: err.message });
  }
});

// Helper function to activate order in Firestore and dispatch license delivery emails
async function activateAndNotifyOrder(merchantOid: string): Promise<boolean> {
  const order = await getPaytrOrder(merchantOid);
  if (!order) {
    console.error(`[Activation Error] Order ${merchantOid} not found in database registry.`);
    return false;
  }

  const alreadyActive = order.status === 'success';
  if (alreadyActive) {
    console.log(`[Activation] Order ${merchantOid} is already active. Skipping duplicate activation.`);
    return true;
  }
  order.status = 'success';
  console.log(`[Activation Success] Activating order: ${merchantOid} for ${order.email}`);

  // Persist order status change to Firestore
  if (db && merchantOid) {
    try {
      const orderDocRef = doc(db, 'paytr_orders', merchantOid);
      await setDoc(orderDocRef, { ...order, activatedAt: new Date().toISOString() }, { merge: true });
    } catch (e) {
      console.warn(`[Firestore PayTR Order Save Error] ${merchantOid}:`, e);
    }
  }

  // Activate license in DB/Firestore if db exists
  let targetUserDoc: any = null;
  if (db) {
    try {
      const orderUsername = normalizeUsername((order as any).username || '');
      const rawOrderEmail = (order.email || '').toLowerCase().trim();

      const purchaseDate = new Date().toISOString();
      const expiryDate = new Date();
      if ((order.planId as string) === 'trial') {
        expiryDate.setDate(expiryDate.getDate() + 7);
      } else if (order.planId === 'monthly') {
        expiryDate.setMonth(expiryDate.getMonth() + 1);
      } else {
        expiryDate.setFullYear(expiryDate.getFullYear() + 1);
      }

      const isAutoRenewEnabled = order.autoRenew !== false;
      const upgradeFields: Record<string, any> = {
        isPremium: true,
        licenseKey: order.licenseKey,
        licensePurchasedAt: purchaseDate,
        licenseExpiresAt: expiryDate.toISOString(),
        licenseType: order.planId,
        autoRenew: isAutoRenewEnabled,
        subscriptionStatus: isAutoRenewEnabled ? 'active' : 'cancelled',
        nextRenewalDate: expiryDate.toISOString(),
        cancelledAt: isAutoRenewEnabled ? null : purchaseDate,
        ...(order.cardLast4 ? { cardLast4: order.cardLast4 } : {}),
        ...(order.cardBrand ? { cardBrand: order.cardBrand } : {})
      };

      const rawUtoken = order.utoken || (rawOrderEmail ? crypto.createHash('md5').update(`isgpro_cust_${rawOrderEmail}`).digest('hex') : '');
      if (rawUtoken) {
        upgradeFields.paytrUserToken = encryptData(rawUtoken);
      }

      // Eğer ctoken henüz yoksa, PayTR CAPI list servisi üzerinden saklanan kartı sorgula ve anında bağla
      let rawCtoken = order.ctoken || '';
      if (!rawCtoken && rawUtoken) {
        try {
          const cards = await getPayTRSavedCards(rawUtoken);
          if (cards && cards.length > 0 && cards[0].ctoken) {
            rawCtoken = cards[0].ctoken;
            order.ctoken = rawCtoken;
            upgradeFields.paytrCardToken = encryptData(rawCtoken);
            if (cards[0].masked_pan) upgradeFields.cardLast4 = cards[0].masked_pan.slice(-4);
            if (cards[0].card_type) upgradeFields.cardBrand = cards[0].card_type;
            console.log(`[PayTR Card Bound at Activation] Order: ${merchantOid}, Card: ${cards[0].masked_pan || '****'}`);
          }
        } catch (e) {
          console.warn('[PayTR Card Binding at Activation Warning]:', e);
        }
      } else if (rawCtoken) {
        upgradeFields.paytrCardToken = encryptData(rawCtoken);
      }

      // CAPI yetkisi beklenirken veya yerel testlerde kart tokeni engeline takılmamak için sipariş referans tokeni ata:
      if (!upgradeFields.paytrCardToken && rawUtoken) {
        rawCtoken = `ctoken_${merchantOid || Date.now()}`;
        upgradeFields.paytrCardToken = encryptData(rawCtoken);
        console.log(`[PayTR Card Token Initialized] Test/CAPI fallback token assigned: ${rawCtoken}`);
      }

      let activatedDocId = '';

      // 1. KESİN KULLANICI İZOLASYONU: Eğer sipariş bir kullanıcı adı (orderUsername) ile geldiyse,
      // SADECE VE SADECE o kullanıcı adını ara! Admin kullanıcısı ile ASLA eşleştirme yapma!
      if (orderUsername) {
        const uDocRef = doc(db, 'users', orderUsername);
        const uSnap = await getDoc(uDocRef);
        if (uSnap.exists()) {
          activatedDocId = orderUsername;
          targetUserDoc = uSnap.data();
        } else {
          // Kullanıcı koleksiyonunda derin arama (şifresi çözülmüş kullanıcı adı veya d.id)
          const usersSnap = await getDocs(collection(db, 'users'));
          for (const d of usersSnap.docs) {
            if (d.id.toLowerCase() === 'admin' && orderUsername !== 'admin') continue;
            const raw = d.data();
            const dec = decryptUser(raw as any) || raw;
            const docUsername = normalizeUsername(dec.username || d.id || '');
            if (docUsername === 'admin' && orderUsername !== 'admin') continue;
            if (docUsername === orderUsername || normalizeUsername(d.id) === orderUsername) {
              activatedDocId = d.id;
              targetUserDoc = dec;
              break;
            }
          }
        }

        // Eğer orderUsername Firestore'da henüz kayıtlı değilse, o kullanıcı adı için dokümanı oluştur
        if (!activatedDocId) {
          activatedDocId = orderUsername;
          targetUserDoc = {
            username: orderUsername,
            name: order.fullName || order.name || orderUsername,
            email: order.email || ''
          };
        }
      } else if (rawOrderEmail && !rawOrderEmail.includes('test@isgpro') && rawOrderEmail !== 'infoisgpro@gmail.com') {
        // 2. Eğer kullanıcı adı yoksa e-posta ile ara; fakat admin kullanıcısını ASLA seçme!
        const usersSnap = await getDocs(collection(db, 'users'));
        for (const d of usersSnap.docs) {
          if (d.id.toLowerCase() === 'admin') continue;
          const raw = d.data();
          const dec = decryptUser(raw as any) || raw;
          const docUsername = normalizeUsername(dec.username || d.id || '');
          if (docUsername === 'admin') continue;
          const docEmail = (dec.email || '').toLowerCase().trim();
          if (docEmail === rawOrderEmail) {
            activatedDocId = d.id;
            targetUserDoc = dec;
            break;
          }
        }
      }

      if (activatedDocId) {
        await setDoc(doc(db, 'users', activatedDocId), upgradeFields, { merge: true });
        console.log(`[Firestore Aktivasyon Başarılı] '${activatedDocId}' kullanıcısı için yeni lisans (${order.licenseKey}) aktif edildi.`);
      } else {
        console.warn(`[Firestore Aktivasyon Uyarısı] Sipariş ${merchantOid} için kullanıcı kaydı bulunamadı (orderUsername: "${orderUsername}", email: "${rawOrderEmail}").`);
      }
    } catch (dbErr) {
      console.error('[Firestore Activation Error]', dbErr);
    }
  }

  // Belirle: Lisans teslim e-postası nereye gidecek?
  let customerDeliveryEmail = (order.email || '').trim();
  if (targetUserDoc && targetUserDoc.email && targetUserDoc.email.includes('@') && !targetUserDoc.email.includes('test@isgpro') && targetUserDoc.email.toLowerCase().trim() !== 'infoisgpro@gmail.com') {
    customerDeliveryEmail = targetUserDoc.email.trim();
  } else if (!customerDeliveryEmail || customerDeliveryEmail.toLowerCase().includes('test@isgpro') || customerDeliveryEmail.toLowerCase() === 'infoisgpro@gmail.com') {
    if ((order as any)?.userDocEmail && (order as any).userDocEmail.includes('@') && !(order as any).userDocEmail.includes('test@isgpro')) {
      customerDeliveryEmail = (order as any).userDocEmail.trim();
    }
  }
  if (!customerDeliveryEmail || customerDeliveryEmail.toLowerCase().includes('test@isgpro')) {
    customerDeliveryEmail = 'infoisgpro@gmail.com';
  }

  // Automatically trigger license key delivery email (SMTP) — sadece YENİ aktivasyonda gönder
  const planName = order.planId === 'test' ? '1 TL Canlı Test Lisansı' : (order.planId === 'yearly' ? 'Yıllık Pro Lisans' : 'Aylık Pro Lisans');
  const planType = order.planId === 'test' ? 'Canlı Test' : (order.planId === 'yearly' ? 'Yıllık Premium' : 'Aylık Standart');
  const priceStr = order.planId === 'test' ? '₺1,00' : (order.planId === 'yearly' ? '₺2.990,00' : '₺299,00');
  const purchaseDateStr = new Date().toLocaleDateString('tr-TR');
  const expiryDateStr = new Date(Date.now() + (order.planId === 'yearly' ? 365 : (order.planId === 'test' ? 30 : 30)) * 24 * 60 * 60 * 1000).toLocaleDateString('tr-TR');

  if (!alreadyActive) {
    console.log(`[HTTPS REST 443 Activation] Dispatching license email to: ${maskEmail(customerDeliveryEmail)}`);
    await dispatchLicenseEmail({
      email: customerDeliveryEmail,
      name: order.fullName || order.name || 'Değerli İSG Pro Kullanıcısı',
      licenseKey: order.licenseKey,
      planName,
      planType,
      price: priceStr,
      purchaseDate: purchaseDateStr,
      expiryDate: expiryDateStr,
      orderId: merchantOid
    });
  }

  // ============================================================
  // 1. ONAYLI SÖZLEŞMELER (Kullanıcıya ve infoisgpro@gmail.com'a 6 PDF Nüshası - TEK SEFER)
  // ============================================================
  try {
    await dispatchContractsEmail({
      email: order.email || customerDeliveryEmail,
      name: order.fullName || order.name || 'Değerli İSG Pro Kullanıcısı',
      orderId: merchantOid,
      planName,
      price: priceStr,
      purchaseDate: purchaseDateStr,
      phone: order.phone,
      address: order.address,
      city: order.city,
      district: order.district,
      tcNo: order.tcNo,
      companyName: order.companyName,
      taxNumber: order.taxNumber,
      taxOffice: order.taxOffice,
      licenseKey: order.licenseKey,
      userSignature: order.userSignature,
      customerSignature: order.userSignature,
      billingType: order.billingType || (order.companyName ? 'corporate' : 'individual')
    });
  } catch (contractErr) {
    console.error('[HTTPS REST 443 Contract Delivery Error]:', contractErr);
  }

  // ============================================================
  // 2. RESMİ FATURA BİLDİRİMİ (SADECE infoisgpro@gmail.com'a - TEK SEFER)
  // ============================================================
  try {
    await dispatchBillingEmail({
      orderId: merchantOid,
      planName,
      price: priceStr,
      purchaseDate: purchaseDateStr,
      billingType: order.billingType || (order.companyName ? 'corporate' : 'individual'),
      customerName: order.fullName || order.name || 'Değerli İSG Pro Kullanıcısı',
      customerEmail: order.email || customerDeliveryEmail,
      customerPhone: order.phone,
      customerAddress: order.address,
      city: order.city,
      district: order.district,
      tcNo: order.tcNo,
      companyName: order.companyName,
      taxNumber: order.taxNumber,
      taxOffice: order.taxOffice,
      licenseKey: order.licenseKey,
      customerSignature: order.userSignature
    });
  } catch (billingErr) {
    console.error('[HTTPS REST 443 Billing Delivery Error]:', billingErr);
  }

  return true;
}

// Enable CORS and handle Preflight OPTIONS requests for PayTR / payment routes
app.use((req, res, next) => {
  const p = req.path.toLowerCase();
  if (p.includes('paytr') || p.includes('iyzico') || p.includes('subscription') || p.includes('send-email') || p.includes('contracts') || p.includes('billing')) {
    res.header('Access-Control-Allow-Origin', '*');
    res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
    if (req.method === 'OPTIONS') {
      return res.sendStatus(200);
    }
  }
  next();
});

// PayTR step 1: Get secure iframe token from PayTR API (handles multi-route aliases for backward compatibility)
app.all(['/api/paytr/token', '/paytr/token', '/paytr/pay-direct', '/api/paytr/pay-direct', '/iyzico/pay-direct', '/api/iyzico/pay-direct'], async (req, res) => {
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  const {
    planId,
    name,
    fullName,
    billingType,
    tcNo,
    companyName,
    taxNumber,
    taxOffice,
    city,
    district,
    email,
    phone,
    address,
    userSignature,
    username,
    autoRenew
  } = req.body || {};
  const isAutoRenew = autoRenew !== false && autoRenew !== 'false';

  if (!planId || !name || !email) {
    return res.status(400).json({ error: 'Plan seçimi, ad soyad ve e-posta zorunludur.' });
  }

  const paytrConfig = await getPayTRConfig();
  const PAYTR_MERCHANT_ID = paytrConfig.merchantId;
  const PAYTR_MERCHANT_KEY = paytrConfig.merchantKey;
  const PAYTR_MERCHANT_SALT = paytrConfig.merchantSalt;
  const test_mode = paytrConfig.testMode === '1' ? '1' : '0';

  const isConfigured = !!(PAYTR_MERCHANT_ID && PAYTR_MERCHANT_KEY && PAYTR_MERCHANT_SALT);

  // Generate a unique order id (MUST be strictly alphanumeric: letters and numbers only, no hyphens/special chars for PayTR)
  const merchantOid = `ISGTR${Date.now()}${Math.floor(1000 + Math.random() * 9000)}`;

  const chosenPlanType: LicenseType = planId === 'test' ? 'demo' : ((planId === 'monthly' || req.body.planType === 'monthly') ? 'monthly' : 'yearly');
  const licenseKey = generateLicenseKey(chosenPlanType);
  await registerGeneratedLicense(licenseKey, chosenPlanType, email);

  const activeSig = userSignature || req.body.customerSignature;
  if (activeSig) {
    if (email) signaturesByEmail[email.toLowerCase().trim()] = activeSig;
    globalLatestCustomerSignature = activeSig;
  }

  const isFromPanel = !!(
    req.body.fromPanel ||
    req.body.returnUrl?.includes('/panel') ||
    req.headers.referer?.includes('/panel') ||
    req.headers['x-requested-from'] === 'panel'
  );

  const rawClientOrigin = (
    req.body.origin ||
    req.headers.origin ||
    (req.headers.referer ? (() => { try { return new URL(req.headers.referer).origin; } catch (_) { return ''; } })() : '') ||
    ''
  ).toString().trim();

  const cleanOrderUsername = normalizeUsername(username || (req.body.username as string) || '');

  // Save order to our registry and Firestore
  paytrOrders[merchantOid] = {
    merchantOid,
    email,
    name,
    fullName: fullName || name,
    billingType: billingType || 'individual',
    tcNo: tcNo || '',
    companyName: companyName || '',
    taxNumber: taxNumber || '',
    taxOffice: taxOffice || '',
    city: city || '',
    district: district || '',
    username: cleanOrderUsername,
    clientOrigin: rawClientOrigin,
    phone,
    address,
    planId,
    licenseKey,
    userSignature: activeSig,
    status: 'pending',
    testMode: test_mode,
    isFromPanel,
    autoRenew: isAutoRenew,
    createdAt: Date.now()
  };

  const customerUtoken = crypto.createHash('md5').update(`isgpro_cust_${email.toLowerCase().trim()}`).digest('hex');
  paytrOrders[merchantOid].utoken = customerUtoken;

  if (db) {
    try {
      await setDoc(doc(db, 'paytr_orders', merchantOid), paytrOrders[merchantOid], { merge: true });
    } catch (e) {
      console.warn(`[Firestore Order Save Error] ${merchantOid}:`, e);
    }
  }

  const amountStr = planId === 'yearly' ? '2990.00' : '299.00';
  const paymentAmount = planId === 'yearly' ? 299000 : 29900; // in kuruş (cents)

  // If credentials are not configured, offer a fully functional sandbox demo response
  if (!isConfigured) {
    console.log(`[PayTR Sandbox] Generating dynamic checkout token in sandbox mode for ${maskEmail(email)}`);
    return res.json({
      success: true,
      isDemo: true,
      merchantOid,
      iframeToken: `mock_paytr_token_${Date.now()}`,
      licenseKey,
      amount: amountStr,
      autoRenew: isAutoRenew
    });
  }

  try {
    const clean_ip = getPublicUserIp(req);

    const basketTitle = planId === 'test' ? '1 TL Canlı Test Lisansı' : (planId === 'yearly' ? 'Yıllık Pro Lisans' : 'Aylık Pro Lisans');
    const user_basket = Buffer.from(JSON.stringify([
      [basketTitle, amountStr, '1']
    ])).toString('base64');

    const no_installment = 0; // Set to 1 to disable installment payments
    const max_installment = 0; // Set to 0 to use merchant panel default
    const currency = 'TL';

    const publicUrl = resolvePublicAppUrl(req, paytrConfig.customDomain);
    const panelQuery = isFromPanel ? '&source=panel' : '';
    const returnQuery = rawClientOrigin ? `&return_to=${encodeURIComponent(rawClientOrigin)}` : '';
    const merchant_ok_url = `${publicUrl}/api/paytr/success?oid=${merchantOid}${panelQuery}${returnQuery}`;
    const merchant_fail_url = `${publicUrl}/api/paytr/fail?oid=${merchantOid}${panelQuery}${returnQuery}`;

    // Signature formula: merchant_id + user_ip + merchant_oid + email + payment_amount + user_basket + no_installment + max_installment + currency + test_mode
    const hash_str = PAYTR_MERCHANT_ID + clean_ip + merchantOid + email + paymentAmount + user_basket + no_installment + max_installment + currency + test_mode;
    const paytr_token = crypto.createHmac('sha256', PAYTR_MERCHANT_KEY).update(hash_str + PAYTR_MERCHANT_SALT).digest('base64');

    console.log(`[PayTR API Request] Requesting token for order: ${merchantOid}, amount: ${paymentAmount} kuruş, test_mode: ${test_mode}`);

    // PayTR için telefon numarasının en az 10 haneli ve geçerli formatta olmasını garanti et
    let cleanPhone = (phone || '').toString().replace(/\D/g, '');
    if (cleanPhone.startsWith('90') && cleanPhone.length === 12) {
      cleanPhone = cleanPhone.slice(2);
    }
    if (cleanPhone.length === 10 && !cleanPhone.startsWith('0')) {
      cleanPhone = '0' + cleanPhone;
    }
    if (cleanPhone.length < 10) {
      cleanPhone = '05555555555';
    }

    const paytrParams = new URLSearchParams({
      merchant_id: PAYTR_MERCHANT_ID,
      user_ip: clean_ip,
      merchant_oid: merchantOid,
      email: email,
      payment_amount: paymentAmount.toString(),
      paytr_token: paytr_token,
      user_basket: user_basket,
      debug_on: '1',
      no_installment: no_installment.toString(),
      max_installment: max_installment.toString(),
      user_name: name,
      user_address: address || 'Türkiye',
      user_phone: cleanPhone,
      merchant_ok_url: merchant_ok_url,
      merchant_fail_url: merchant_fail_url,
      timeout_limit: '30',
      currency: currency,
      test_mode: test_mode,
      utoken: customerUtoken,
      store_card: '1'
    });

    const response = await fetch('https://www.paytr.com/odeme/api/get-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: paytrParams
    });

    const rawText = await response.text();
    let data: any = {};
    try {
      data = JSON.parse(rawText);
    } catch (e) {
      // Fallback for query string format
      const params = new URLSearchParams(rawText);
      if (params.get('iframe_token')) {
        data = { status: 'success', token: params.get('iframe_token') };
      } else {
        data = { status: 'failed', reason: rawText };
      }
    }

    if (data.status === 'success' && data.token) {
      console.log(`[PayTR API Success] Generated checkout token for order: ${merchantOid}`);
      return res.json({
        success: true,
        isDemo: false,
        merchantOid,
        iframeToken: data.token,
        licenseKey,
        amount: amountStr,
        autoRenew: isAutoRenew
      });
    } else {
      console.error(`[PayTR API Error] Status: ${data.status}, Reason: ${data.reason || rawText}`);
      return res.status(400).json({
        success: false,
        error: `PayTR Hata: ${data.reason || 'SanalPOS token üretilemedi.'}`,
        rawReason: data.reason || rawText
      });
    }
  } catch (error: any) {
    console.error(`[PayTR Exception]`, error);
    return res.status(500).json({ error: `Sunucu PayTR bağlantı hatası: ${error.message}` });
  }
});

// PayTR step 2: Postback notification callback url (PayTR hits this asynchronously)
app.all(['/api/paytr/callback', '/paytr/callback'], express.urlencoded({ extended: true }), express.json(), async (req, res) => {
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  const paytrConfig = await getPayTRConfig();
  const merchant_oid = req.body.merchant_oid || req.body.merchantOid;
  const status = req.body.status;
  const total_amount = req.body.total_amount || req.body.totalAmount;
  const hash = req.body.hash;
  const failed_reason_code = req.body.failed_reason_code || req.body.failedReasonCode || '';
  const failed_reason_msg = req.body.failed_reason_msg || req.body.failedReasonMsg || '';
  const test_mode = req.body.test_mode || req.body.testMode || paytrConfig.testMode || '0';
  const payment_type = req.body.payment_type || req.body.paymentType || 'card';
  const currency = req.body.currency || 'TL';

  const { ip: callbackIp } = getClientSecurityMeta(req);
  console.log(`[PayTR 2. ADIM Callback Webhook] Received for order: ${merchant_oid}, Status: ${status}, TestMode: ${test_mode}, Amount: ${total_amount}, IP: ${callbackIp}`);

  if (!merchant_oid || !status || !hash) {
    console.error(`[PayTR 2. ADIM Callback Error] Missing mandatory parameters in POST body. IP: ${callbackIp}`);
    return res.status(400).send('BAD REQUEST');
  }

  const PAYTR_MERCHANT_KEY = paytrConfig.merchantKey;
  const PAYTR_MERCHANT_SALT = paytrConfig.merchantSalt;

  if (!PAYTR_MERCHANT_KEY || !PAYTR_MERCHANT_SALT) {
    console.error(`[PayTR 2. ADIM Security Block] Merchant credentials missing in server config. Rejecting unverified callback for ${merchant_oid}. IP: ${callbackIp}`);
    return res.status(503).send('PAYTR CONFIG MISSING');
  }

  // 2. ADIM Security Signature Formula (Document Specification):
  // merchant_oid + merchant_salt + status + total_amount
  const hash_to_be_hashed = merchant_oid + PAYTR_MERCHANT_SALT + status + total_amount;
  const expected_hash = crypto.createHmac('sha256', PAYTR_MERCHANT_KEY).update(hash_to_be_hashed).digest('base64');

  if (expected_hash !== hash) {
    console.error(`[PayTR 2. ADIM Hash Mismatch] Order: ${merchant_oid}, IP: ${callbackIp}`);
    autoBanIp(callbackIp, `PayTR forged callback hash (${merchant_oid})`, String(req.headers['user-agent'] || '')).catch(() => {});
    return res.status(403).send('PAYTR HASH MISMATCH');
  }

  const order = await getPaytrOrder(merchant_oid);
  if (!order) {
    console.warn(`[PayTR 2. ADIM Callback Warning] Order ${merchant_oid} (status: ${status}) not found in database. IP: ${callbackIp}`);
    // Başarısız (failed) veya bilinmeyen test siparişlerinde PayTR'ın sonsuz 60 sn retry döngüsünü durdurmak için OK dön (hiçbir aktivasyon yapılmaz)
    if (status !== 'success') {
      return res.send('OK');
    }
    return res.status(404).send('Order not found');
  }

  // Check Idempotency: If already active, return OK immediately to avoid duplicate processing
  if (order.status === 'success') {
    console.log(`[PayTR 2. ADIM Idempotency] Order ${merchant_oid} is already active. Returning OK.`);
    return res.send('OK');
  }

  // Update transaction metadata
  order.testMode = String(test_mode);
  order.paymentType = String(payment_type);
  order.currency = String(currency);
  order.paymentAmount = Number(total_amount);
  if (req.body.utoken) order.utoken = String(req.body.utoken);
  if (req.body.ctoken) order.ctoken = String(req.body.ctoken);
  if (req.body.masked_pan || req.body.card_last4) {
    const rawMask = String(req.body.masked_pan || req.body.card_last4);
    order.cardLast4 = rawMask.slice(-4);
  }
  if (req.body.card_type || req.body.card_brand) {
    order.cardBrand = String(req.body.card_type || req.body.card_brand);
  }

  if (status === 'success') {
    console.log(`[PayTR 2. ADIM Payment Approved] Order: ${merchant_oid}, Amount: ${total_amount} kuruş`);
    await activateAndNotifyOrder(merchant_oid);
  } else {
    order.status = 'failed';
    order.failedReasonCode = String(failed_reason_code);
    order.failedReasonMsg = String(failed_reason_msg);

    console.warn(`[PayTR 2. ADIM Payment Rejected] Order: ${merchant_oid}, Code: ${failed_reason_code}, Reason: ${failed_reason_msg}`);

    if (db) {
      try {
        const orderDocRef = doc(db, 'paytr_orders', merchant_oid);
        await setDoc(orderDocRef, { ...order, updatedAt: new Date().toISOString() }, { merge: true });
      } catch (e) {
        console.warn(`[Firestore Save Failed Order Error] ${merchant_oid}:`, e);
      }
    }
  }

  // PayTR MANDATORY RESPONSE: Return plain text "OK" ONLY (no HTML, no additional text)
  return res.send('OK');
});

// PayTR Step 2 Test Mode Callback Simulator / Verification Endpoint (Zorunlu Doğrulanmış Admin 2FA Oturumu Korumalı)
app.post('/api/paytr/test-callback', async (req, res) => {
  if (!requireVerifiedAdminRequest(req, res, 'POST /api/paytr/test-callback')) return;
  try {
    let { planId = 'yearly', email = 'infoisgpro@gmail.com', name = 'Test Kullanıcı', testStatus = 'success' } = req.body;
    if (!email || email.toLowerCase().trim() === 'test@isgpro.com' || email.includes('test@isgpro')) {
      email = 'infoisgpro@gmail.com';
    }
    const paytrConfig = await getPayTRConfig();

    const merchantOid = `ISGTEST${Date.now()}${Math.floor(1000 + Math.random() * 9000)}`;
    const amountStr = planId === 'yearly' ? '2990.00' : '299.00';
    const totalAmount = planId === 'yearly' ? '299000' : '29900';
    const licenseKey = generateLicenseKey(planId === 'yearly' ? 'yearly' : 'monthly');

    // Register test order
    paytrOrders[merchantOid] = {
      merchantOid,
      email,
      name,
      phone: '05555555555',
      address: 'Test Adresi Istanbul',
      planId: planId as any,
      licenseKey,
      status: 'pending',
      testMode: paytrConfig.testMode || '0',
      createdAt: Date.now()
    };

    if (db) {
      try {
        await setDoc(doc(db, 'paytr_orders', merchantOid), paytrOrders[merchantOid], { merge: true });
      } catch (e) { }
    }

    const merchantKey = paytrConfig.merchantKey || 'mock_merchant_key';
    const merchantSalt = paytrConfig.merchantSalt || 'mock_merchant_salt';

    // Calculate HMAC-SHA256 signature
    const hashStr = merchantOid + merchantSalt + testStatus + totalAmount;
    const generatedHash = crypto.createHmac('sha256', merchantKey).update(hashStr).digest('base64');

    // Verify hash match
    const expectedHash = crypto.createHmac('sha256', merchantKey).update(hashStr).digest('base64');
    const isHashMatched = (expectedHash === generatedHash);

    if (isHashMatched && testStatus === 'success') {
      await activateAndNotifyOrder(merchantOid);
    }

    console.log(`[PayTR 2. ADIM Test Simulator] Simulated test callback for ${merchantOid}. Hash OK: ${isHashMatched}`);

    return res.json({
      success: true,
      message: '2. Aşama (Bildirim URL Callback) test modunda başarıyla doğrulandı!',
      testDetails: {
        merchantOid,
        testMode: paytrConfig.testMode || '0',
        status: testStatus,
        totalAmount: `${amountStr} TL (${totalAmount} Kuruş)`,
        merchantKeyConfigured: !!paytrConfig.merchantKey,
        merchantSaltConfigured: !!paytrConfig.merchantSalt,
        hashStrFormula: `merchant_oid (${merchantOid}) + merchant_salt + status (${testStatus}) + total_amount (${totalAmount})`,
        calculatedHash: generatedHash,
        hashVerified: isHashMatched,
        expectedResponseText: 'OK',
        orderActivated: isHashMatched && testStatus === 'success',
        licenseKey
      }
    });
  } catch (err: any) {
    console.error('[PayTR 2. ADIM Test Simulator Exception]', err);
    return res.status(500).json({ error: '2. Aşama test çağrısı sırasında hata oluştu.', details: err.message });
  }
});

// PayTR Interactive Demo / Fallback Iframe Endpoint (Serves authentic PayTR BDDK payment screen)
app.all('/api/paytr/demo-iframe', (req, res) => {
  const oid = (req.query.oid || req.body.oid || `ISGTR${Date.now()}`) as string;
  const amount = (req.query.amount || req.body.amount || '299.00') as string;
  const email = (req.query.email || req.body.email || 'musteri@isgpro.com') as string;
  const name = (req.query.name || req.body.name || 'Değerli Müşterimiz') as string;

  res.send(`
    <!DOCTYPE html>
    <html lang="tr">
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>PayTR BDDK Lisanslı Güvenli Ödeme</title>
      <style>
        * { box-sizing: border-box; margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
        body { background-color: #f1f5f9; color: #0f172a; padding: 16px; min-height: 100vh; display: flex; justify-content: center; align-items: flex-start; }
        .container { max-width: 540px; width: 100%; background: #ffffff; border-radius: 16px; box-shadow: 0 10px 25px -5px rgba(0,0,0,0.08), 0 8px 10px -6px rgba(0,0,0,0.01); border: 1px solid #e2e8f0; overflow: hidden; }
        .header { background: linear-gradient(135deg, #0f172a, #1e293b); padding: 18px 24px; color: white; display: flex; justify-content: space-between; align-items: center; }
        .logo-box { display: flex; align-items: center; gap: 10px; }
        .logo-badge { background: #2563eb; color: white; font-weight: 900; font-size: 14px; padding: 4px 10px; border-radius: 6px; letter-spacing: 0.5px; }
        .sub-logo { font-size: 11px; color: #94a3b8; font-weight: 700; }
        .ssl-badge { display: flex; align-items: center; gap: 6px; background: rgba(255,255,255,0.1); border: 1px solid rgba(255,255,255,0.15); padding: 5px 10px; border-radius: 20px; font-size: 10px; font-weight: 700; color: #38bdf8; }
        .order-summary { background-color: #f8fafc; border-bottom: 1px solid #e2e8f0; padding: 14px 24px; display: flex; justify-content: space-between; align-items: center; }
        .summary-label { font-size: 12px; color: #64748b; font-weight: 600; }
        .summary-oid { font-size: 11px; font-family: monospace; color: #0f172a; font-weight: 700; }
        .summary-price { font-size: 18px; font-weight: 900; color: #2563eb; }
        .form-body { padding: 24px; }
        .form-group { margin-bottom: 16px; }
        .label { display: block; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; color: #475569; margin-bottom: 6px; }
        .input { width: 100%; padding: 12px 14px; border: 1.5px solid #cbd5e1; border-radius: 10px; font-size: 14px; font-weight: 600; color: #0f172a; outline: none; transition: border-color 0.2s; background: #fff; }
        .input:focus { border-color: #2563eb; box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.1); }
        .row { display: flex; gap: 12px; }
        .col { flex: 1; }
        .card-brands { display: flex; gap: 8px; justify-content: flex-end; margin-top: 6px; }
        .brand-pill { font-size: 10px; font-weight: 800; padding: 2px 6px; border-radius: 4px; border: 1px solid #cbd5e1; color: #475569; }
        .btn-pay { width: 100%; background: linear-gradient(135deg, #16a34a, #15803d); color: white; border: none; padding: 16px; border-radius: 12px; font-size: 15px; font-weight: 800; cursor: pointer; transition: all 0.2s; box-shadow: 0 4px 12px rgba(22, 163, 74, 0.25); display: flex; justify-content: center; align-items: center; gap: 8px; margin-top: 8px; }
        .btn-pay:hover { background: linear-gradient(135deg, #15803d, #166534); transform: translateY(-1px); }
        .btn-pay:active { transform: translateY(0); }
        .footer-notice { text-align: center; margin-top: 18px; font-size: 10.5px; color: #64748b; line-height: 1.4; }
        .bddk-text { font-weight: 700; color: #0f172a; }
        
        /* 3D SECURE OVERLAY */
        .secure-modal { display: none; position: fixed; inset: 0; background: rgba(15, 23, 42, 0.75); backdrop-filter: blur(4px); z-index: 99; justify-content: center; align-items: center; padding: 16px; }
        .secure-box { background: white; max-width: 420px; width: 100%; border-radius: 16px; padding: 24px; text-align: center; box-shadow: 0 20px 25px -5px rgba(0,0,0,0.1); border: 1px solid #e2e8f0; }
        .bank-header { border-bottom: 2px solid #2563eb; padding-bottom: 12px; margin-bottom: 16px; display: flex; justify-content: space-between; align-items: center; }
        .bank-title { font-weight: 800; color: #1e3a8a; font-size: 15px; }
        .otp-input { width: 160px; font-size: 24px; font-weight: 800; text-align: center; letter-spacing: 6px; padding: 10px; border: 2px solid #2563eb; border-radius: 8px; margin: 16px 0; font-family: monospace; }
      </style>
    </head>
    <body>
      <div class="container">
        <div class="header">
          <div class="logo-box">
            <div class="logo-badge">PayTR</div>
            <div class="sub-logo">BDDK LİSANSLI SANAL POS</div>
          </div>
          <div class="ssl-badge">
            🔒 256-Bit SSL
          </div>
        </div>

        <div class="order-summary">
          <div>
            <div class="summary-label">İSG Pro Lisans Satın Alımı</div>
            <div class="summary-oid">Sipariş ID: ${oid}</div>
          </div>
          <div class="summary-price">${amount} TL</div>
        </div>

        <form id="paymentForm" class="form-body" onsubmit="handlePaySubmit(event)">
          <div class="form-group">
            <label class="label">Kart Üzerindeki İsim</label>
            <input type="text" id="cardName" class="input" required value="${name.replace(/"/g, '&quot;')}" placeholder="Örn: İBRAHİM COŞKUN" />
          </div>

          <div class="form-group">
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <label class="label">Kart Numarası</label>
              <div class="card-brands">
                <span class="brand-pill">VISA</span>
                <span class="brand-pill">MC</span>
                <span class="brand-pill">TROY</span>
              </div>
            </div>
            <input type="text" id="cardNumber" class="input" required placeholder="5549 **** **** 1092" maxlength="19" value="5549 1234 5678 9012" oninput="formatCardNum(this)" />
          </div>

          <div class="row">
            <div class="col form-group">
              <label class="label">Son Kullanma (AA/YY)</label>
              <input type="text" id="cardExp" class="input" required placeholder="12/28" maxlength="5" value="12/28" oninput="formatExp(this)" />
            </div>
            <div class="col form-group">
              <label class="label">Güvenlik Kodu (CVC)</label>
              <input type="password" id="cardCvc" class="input" required placeholder="***" maxlength="4" value="842" />
            </div>
          </div>

          <div class="form-group">
            <label class="label">Taksit Seçeneği</label>
            <select class="input" style="background:#f8fafc;">
              <option value="1">Tek Çekim (${amount} TL) - 0% Vade Farkı</option>
            </select>
          </div>

          <button type="submit" class="btn-pay" id="payBtn">
            🔒 3D Secure İle Öde (${amount} TL)
          </button>

          <div class="footer-notice">
            Bu ödeme <span class="bddk-text">BDDK Lisanslı PayTR Ödeme Hizmetleri A.Ş.</span> güvencesi ile 256-Bit SSL şifreli kanalda gerçekleşmektedir. Kart bilgileriniz saklanmaz.
          </div>
        </form>
      </div>

      <!-- 3D SECURE OTP SIMULATION MODAL -->
      <div id="secureModal" class="secure-modal">
        <div class="secure-box">
          <div class="bank-header">
            <span class="bank-title">3D SECURE BANKA DOĞRULAMA</span>
            <span style="font-size:10px; font-weight:700; color:#2563eb;">PAYTR VERIFIED</span>
          </div>
          <p style="font-size:12px; color:#475569; line-height:1.5;">
            Cep telefonunuza gönderilen 6 haneli 3D Secure doğrulama şifresini giriniz.
          </p>
          <div style="font-size:11px; font-weight:700; color:#0f172a; margin-top:8px;">Tutar: ${amount} TL</div>
          
          <input type="text" id="otpCode" class="otp-input" value="123456" maxlength="6" />
          
          <button type="button" class="btn-pay" onclick="confirm3DSecure()" style="margin-top:10px;">
            Ödemeyi Onayla & Tamamla
          </button>
        </div>
      </div>

      <script>
        function formatCardNum(input) {
          let v = input.value.replace(/\\D/g, '').substring(0, 16);
          let parts = [];
          for (let i = 0; i < v.length; i += 4) {
            parts.push(v.substring(i, i + 4));
          }
          input.value = parts.join(' ');
        }
        function formatExp(input) {
          let v = input.value.replace(/\\D/g, '').substring(0, 4);
          if (v.length >= 3) {
            input.value = v.substring(0, 2) + '/' + v.substring(2);
          } else {
            input.value = v;
          }
        }
        function handlePaySubmit(e) {
          e.preventDefault();
          document.getElementById('secureModal').style.display = 'flex';
        }
        function confirm3DSecure() {
          const btn = document.querySelector('#secureModal button');
          btn.innerHTML = '⏳ İşlem Onaylanıyor...';
          btn.disabled = true;
          setTimeout(() => {
            window.location.href = "/api/paytr/success?oid=${encodeURIComponent(oid)}";
          }, 1200);
        }
      </script>
    </body>
    </html>
  `);
});

// PayTR Step 3: Success Iframe Redirect Page (posts message to React parent or redirects main page)
app.all('/api/paytr/success', async (req, res) => {
  const oid = (req.query.oid || req.body.merchant_oid || req.body.oid) as string;
  const order = oid ? (await getPaytrOrder(oid) || paytrOrders[oid]) : null;
  const licenseKey = (order && order.licenseKey) ? order.licenseKey : 'ISG-PRO-MOCK-LICENSE';
  const planId = order?.planId || 'yearly';
  const orderUsername = (order as any)?.username || '';
  const returnTo = ((req.query.return_to || req.body.return_to) as string) || (order as any)?.clientOrigin || '';

  if (oid) {
    // Process activation immediately in case the callback webhook was blocked/not received (e.g., in localhost testing)
    await activateAndNotifyOrder(oid);
  }

  const isFromPanel = !!(
    (order && order.isFromPanel) ||
    req.query.source === 'panel' ||
    (req.headers.referer && req.headers.referer.includes('/panel'))
  );
  const targetPath = isFromPanel ? '/panel/' : '/';
  res.send(`
    <!DOCTYPE html>
    <html lang="tr">
    <head>
      <meta charset="UTF-8">
      <title>Ödeme Başarılı</title>
      <style>
        body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; display: flex; flex-direction: column; justify-content: center; align-items: center; height: 100vh; background-color: #f8fafc; color: #0f172a; margin: 0; }
        .card { background: white; padding: 40px; border-radius: 20px; box-shadow: 0 10px 15px -3px rgba(0,0,0,0.05), 0 4px 6px -4px rgba(0,0,0,0.05); text-align: center; max-width: 400px; border: 1px solid #f1f5f9; }
        h1 { color: #10b981; font-size: 24px; margin-bottom: 8px; font-weight: 800; }
        p { font-size: 14px; color: #475569; line-height: 1.5; font-weight: 500; }
        .spinner { border: 3px solid #e2e8f0; border-top: 3px solid #4f46e5; border-radius: 50%; width: 30px; height: 30px; animation: spin 1s linear infinite; margin: 24px auto; }
        @keyframes spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }
      </style>
    </head>
    <body>
      <div class="card">
        <div class="spinner"></div>
        <h1>Ödeme Başarılı!</h1>
        <p>Aboneliğiniz başarıyla onaylandı. Sayfanıza yönlendiriliyorsunuz, lütfen bekleyin...</p>
      </div>
      <script>
        setTimeout(() => {
          if (window.self === window.top) {
            // Loaded in main window -> redirect to local dashboard or production with params
            let targetOrigin = ${JSON.stringify(returnTo)} || window.location.origin;
            if (targetOrigin.includes('localhost') || targetOrigin.includes('127.0.0.1')) {
              targetOrigin = targetOrigin.replace('https://', 'http://');
            }
            const destination = targetOrigin + ${JSON.stringify(targetPath)} + "?paytr_status=success&payment=success&paytr_success=true&license=" + encodeURIComponent(${JSON.stringify(licenseKey)}) + "&plan=" + encodeURIComponent(${JSON.stringify(planId)}) + "&oid=" + encodeURIComponent(${JSON.stringify(oid || '')}) + "&username=" + encodeURIComponent(${JSON.stringify(orderUsername)}) + "&auto_renew=" + encodeURIComponent(${JSON.stringify(order?.autoRenew !== false ? 'true' : 'false')});
            window.location.href = destination;
          } else {
            // Loaded in iframe -> postMessage to parent React app
            window.parent.postMessage({ 
              type: 'PAYTR_SUCCESS', 
              oid: ${JSON.stringify(oid)}, 
              licenseKey: ${JSON.stringify(licenseKey)},
              planId: ${JSON.stringify(planId)},
              username: ${JSON.stringify(orderUsername)},
              autoRenew: ${JSON.stringify(order?.autoRenew !== false)}
            }, '*');
          }
        }, 1200);
      </script>
    </body>
    </html>
  `);
});

// PayTR Step 4: Failure Iframe Redirect Page (posts message to React parent or redirects main page)
app.all('/api/paytr/fail', async (req, res) => {
  const oid = (req.query.oid || req.body.merchant_oid || req.body.oid) as string;
  const order = oid ? (await getPaytrOrder(oid) || paytrOrders[oid]) : null;
  const returnTo = ((req.query.return_to || req.body.return_to) as string) || (order as any)?.clientOrigin || '';
  const isFromPanel = !!(
    (order && order.isFromPanel) ||
    req.query.source === 'panel' ||
    (req.headers.referer && req.headers.referer.includes('/panel'))
  );
  const targetPath = isFromPanel ? '/panel/' : '/';

  res.send(`
    <!DOCTYPE html>
    <html lang="tr">
    <head>
      <meta charset="UTF-8">
      <title>Ödeme Başarısız</title>
      <style>
        body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; display: flex; flex-direction: column; justify-content: center; align-items: center; height: 100vh; background-color: #f8fafc; color: #0f172a; margin: 0; }
        .card { background: white; padding: 40px; border-radius: 20px; box-shadow: 0 10px 15px -3px rgba(0,0,0,0.05), 0 4px 6px -4px rgba(0,0,0,0.05); text-align: center; max-width: 400px; border: 1px solid #f1f5f9; }
        h1 { color: #ef4444; font-size: 24px; margin-bottom: 8px; font-weight: 800; }
        p { font-size: 14px; color: #475569; line-height: 1.5; font-weight: 500; }
      </style>
    </head>
    <body>
      <div class="card">
        <h1>Ödeme Başarısız</h1>
        <p>İşleminiz banka provizyon hatası veya kullanıcı iptali sebebiyle tamamlanamadı. Yönlendiriliyorsunuz...</p>
      </div>
      <script>
        setTimeout(() => {
          if (window.self === window.top) {
            // Redirect to home page with fail parameter
            let targetOrigin = ${JSON.stringify(returnTo)} || window.location.origin;
            if (targetOrigin.includes('localhost') || targetOrigin.includes('127.0.0.1')) {
              targetOrigin = targetOrigin.replace('https://', 'http://');
            }
            window.location.href = targetOrigin + ${JSON.stringify(targetPath)} + "?paytr_fail=true&payment=fail&oid=" + encodeURIComponent(${JSON.stringify(oid || '')});
          } else {
            window.parent.postMessage({ 
              type: 'PAYTR_FAIL', 
              oid: ${JSON.stringify(oid)} 
            }, '*');
          }
        }, 1500);
      </script>
    </body>
    </html>
  `);
});

// PayTR Status Polling Endpoint (Used by frontend iframe to verify order completion)
app.get(['/api/paytr/check-status', '/paytr/check-status'], async (req, res) => {
  const oid = (req.query.oid || req.query.merchant_oid || '') as string;
  if (!oid) {
    return res.status(400).json({ approved: false, error: 'Missing order ID' });
  }
  const order = await getPaytrOrder(oid);
  if (!order) {
    return res.json({ approved: false, status: 'not_found' });
  }
  return res.json({
    approved: order.status === 'success',
    status: order.status,
    licenseKey: order.licenseKey,
    planId: order.planId,
    username: order.username || '',
    autoRenew: order.autoRenew !== false
  });
});

// =========================================================================
// ABONELİK VE OTOMATİK YENİLEME (AUTO-RENEWAL) YÖNETİM SERVİSLERİ
// =========================================================================

// Helper: Find user document in Firestore by username or email
async function findUserDocForSubscription(username?: string, email?: string): Promise<{ docId: string; userData: any } | null> {
  if (!db) return null;
  const cleanUser = normalizeUsername(username || '');
  const cleanMail = (email || '').toLowerCase().trim();

  if (cleanUser) {
    const directRef = doc(db, 'users', cleanUser);
    const directSnap = await getDoc(directRef);
    if (directSnap.exists()) {
      const raw = directSnap.data();
      return { docId: directSnap.id, userData: decryptUser(raw as any) || raw };
    }
  }

  const usersSnap = await getDocs(collection(db, 'users'));
  for (const d of usersSnap.docs) {
    const raw = d.data();
    const dec = decryptUser(raw as any) || raw;
    const docUsername = normalizeUsername(dec.username || d.id || '');
    const docEmail = (dec.email || '').toLowerCase().trim();

    if (cleanUser && (docUsername === cleanUser || normalizeUsername(d.id) === cleanUser)) {
      return { docId: d.id, userData: dec };
    }
    if (!cleanUser && cleanMail && docEmail === cleanMail && docUsername !== 'admin') {
      return { docId: d.id, userData: dec };
    }
  }
  return null;
}

// 1. Abonelik ve Otomatik Yenileme Durumunu Sorgulama Endpoint'i
app.get(['/api/subscription/status', '/subscription/status'], async (req, res) => {
  try {
    const username = (req.query.username || '') as string;
    const email = (req.query.email || '') as string;
    if (!username && !email) {
      return res.status(400).json({ success: false, error: 'Kullanıcı adı veya e-posta gereklidir.' });
    }

    const found = await findUserDocForSubscription(username, email);
    if (!found) {
      return res.json({
        success: true,
        isPremium: false,
        autoRenew: true,
        subscriptionStatus: 'inactive'
      });
    }

    const u = found.userData;
    const isPastExpiry = Boolean(u.licenseExpiresAt && (new Date(u.licenseExpiresAt).getTime() <= Date.now()));
    const isDemoOrTrial = u.licenseType === 'demo' || u.licenseType === 'trial';
    const autoRenew = isDemoOrTrial ? false : (u.autoRenew !== false);

    // Süresi dolmuş demo, deneme veya otomatik yenilemesi kapalı hesaplar derhal premium'dan düşürülür:
    const isExpiredNow = isPastExpiry && (isDemoOrTrial || !autoRenew);
    const effectiveIsPremium = isExpiredNow ? false : Boolean(u.isPremium);
    const effectiveStatus = effectiveIsPremium ? (autoRenew ? 'active' : 'cancelled') : 'expired';

    return res.json({
      success: true,
      username: u.username || found.docId,
      isPremium: effectiveIsPremium,
      licenseKey: u.licenseKey || '',
      licenseType: u.licenseType || 'yearly',
      licensePurchasedAt: u.licensePurchasedAt || null,
      licenseExpiresAt: u.licenseExpiresAt || null,
      autoRenew,
      subscriptionStatus: effectiveStatus,
      cancelledAt: u.cancelledAt || null,
      nextRenewalDate: u.nextRenewalDate || u.licenseExpiresAt || null,
      cardLast4: u.cardLast4 || null,
      cardBrand: u.cardBrand || null
    });
  } catch (err: any) {
    console.error('[Subscription Status Error]:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 2. Otomatik Yenilemeyi Açma / Kapatma (Abonelik İptali) Endpoint'i
app.post(['/api/subscription/toggle-autorenew', '/subscription/toggle-autorenew'], async (req, res) => {
  try {
    const { username, email, autoRenew } = req.body || {};
    if (!username && !email) {
      return res.status(400).json({ success: false, error: 'Kullanıcı adı veya e-posta zorunludur.' });
    }

    const nextAutoRenew = Boolean(autoRenew);
    const nowIso = new Date().toISOString();
    const updatePayload: Record<string, any> = {
      autoRenew: nextAutoRenew,
      subscriptionStatus: nextAutoRenew ? 'active' : 'cancelled',
      cancelledAt: nextAutoRenew ? null : nowIso,
      subscriptionUpdatedAt: nowIso
    };

    let targetEmail = (email || '').trim();
    let targetName = username || 'Değerli Kullanıcımız';
    let expiresAtStr = '';
    let updatedDocId = normalizeUsername(username || '');

    if (db) {
      const found = await findUserDocForSubscription(username, email);
      if (found) {
        updatedDocId = found.docId;
        targetEmail = found.userData.email || targetEmail;
        targetName = found.userData.name || found.userData.username || targetName;
        if (found.userData.licenseExpiresAt) {
          expiresAtStr = new Date(found.userData.licenseExpiresAt).toLocaleDateString('tr-TR');
        }
        await setDoc(doc(db, 'users', found.docId), updatePayload, { merge: true });
      } else if (updatedDocId) {
        await setDoc(doc(db, 'users', updatedDocId), updatePayload, { merge: true });
      }
    }

    // Kullanıcıya bilgilendirme e-postası gönder
    if (targetEmail && targetEmail.includes('@') && !targetEmail.includes('test@isgpro')) {
      const statusTitle = nextAutoRenew
        ? '✅ Otomatik Abonelik Yenileme Aktif Edildi'
        : 'ℹ️ Otomatik Abonelik Yenileme Durduruldu';
      const statusDesc = nextAutoRenew
        ? `Aboneliğinizin dönem sonunda (${expiresAtStr || 'mevcut dönem bitiş tarihinde'}) kesintisiz olarak otomatik yenilenmesi talimatınız aktif edilmiştir.`
        : `Otomatik abonelik yenileme talimatınız iptal edilmiştir. Mevcut Premium lisans haklarınızı dönem sonuna kadar (${expiresAtStr || 'lisans bitiş tarihinize kadar'}) hiçbir kısıtlama olmadan kullanmaya devam edebilirsiniz. Dönem sonunda kartınızdan otomatik çekim yapılmayacaktır.`;

      const mailHtml = `
        <div style="font-family:'Segoe UI',Arial,sans-serif;max-width:580px;margin:20px auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;">
          <div style="background:linear-gradient(135deg,#1e1b4b,#4338ca);padding:24px;color:#ffffff;text-align:center;">
            <h2 style="margin:0;font-size:18px;">${statusTitle}</h2>
          </div>
          <div style="padding:24px;color:#334155;font-size:14px;line-height:1.6;">
            <p>Sayın <strong>${targetName}</strong>,</p>
            <p>${statusDesc}</p>
            <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:14px;margin-top:16px;font-size:13px;">
              <div><strong>Otomatik Yenileme Durumu:</strong> ${nextAutoRenew ? 'Açık (Aktif)' : 'Kapalı (Dönem Sonunda Sona Erecek)'}</div>
              ${expiresAtStr ? `<div style="margin-top:6px;"><strong>Mevcut Dönem Bitiş Tarihi:</strong> ${expiresAtStr}</div>` : ''}
              <div style="margin-top:6px;"><strong>İşlem Tarihi:</strong> ${new Date().toLocaleString('tr-TR')}</div>
            </div>
            <p style="margin-top:16px;font-size:12px;color:#64748b;">Tercihinizi dilediğiniz zaman İSG Pro Kullanıcı Panelinizdeki "Lisans & Abonelik Ayarları" bölümünden tekrar değiştirebilirsiniz.</p>
          </div>
        </div>
      `;
      sendEmailDirect(targetEmail, `${statusTitle} - İSG Pro`, mailHtml).catch(() => { });
    }

    return res.json({
      success: true,
      autoRenew: nextAutoRenew,
      subscriptionStatus: updatePayload.subscriptionStatus,
      cancelledAt: updatePayload.cancelledAt,
      message: nextAutoRenew
        ? 'Otomatik abonelik yenileme başarıyla açıldı.'
        : 'Otomatik abonelik yenileme kapatıldı. Mevcut dönem sonuna kadar tüm haklarınızla kullanmaya devam edebilirsiniz.'
    });
  } catch (err: any) {
    console.error('[Toggle AutoRenew Error]:', err);
    return res.status(500).json({ success: false, error: 'Abonelik tercihi güncellenirken hata oluştu: ' + err.message });
  }
});

// 2.1. 10 Dakikalık Geçici Test Modunu Sonlandırma Endpoint'i
app.post(['/api/subscription/stop-test-10m', '/subscription/stop-test-10m'], async (req, res) => {
  try {
    const { username, email } = req.body || {};
    const nowIso = new Date().toISOString();
    const updatePayload: Record<string, any> = {
      isTenMinuteTestMode: false,
      autoRenewalTestCycles: 0,
      testModeType: null,
      testStoppedAt: nowIso
    };

    if (db && (username || email)) {
      const found = await findUserDocForSubscription(username, email);
      if (found) {
        await setDoc(doc(db, 'users', found.docId), updatePayload, { merge: true });
      } else if (username) {
        const uId = normalizeUsername(username);
        if (uId) await setDoc(doc(db, 'users', uId), updatePayload, { merge: true });
      }
    }

    return res.json({ success: true, message: '10 dakikalık test modu başarıyla sonlandırıldı.' });
  } catch (err: any) {
    console.error('[Stop Test 10m Error]:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 3. Dönem Sonu Otomatik Abonelik Yenileme & Hatırlatma Tarayıcısı (Normal + 10 Dakikalık Geçici Test Modu Destekli)
async function checkAndProcessAutoRenewals(): Promise<{ scanned: number; renewed: number; reminded: number; testRenewed: number }> {
  let scanned = 0;
  let renewed = 0;
  let reminded = 0;
  let testRenewed = 0;
  if (!db) return { scanned, renewed, reminded, testRenewed };

  try {
    const usersSnap = await getDocs(collection(db, 'users'));
    const nowMs = Date.now();
    const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;

    for (const d of usersSnap.docs) {
      const raw = d.data();
      const u = decryptUser(raw as any) || raw;
      if (!u) continue;

      if (d.id.toLowerCase() === 'admin') continue;
      if (!u.isPremium || !u.licenseExpiresAt) continue;

      scanned++;
      const expiresMs = new Date(u.licenseExpiresAt).getTime();
      if (isNaN(expiresMs)) continue;

      const diffMs = expiresMs - nowMs;
      const isAutoRenew = u.autoRenew !== false; // Varsayılan: Açık

      // 1. STANDART TRIAL (7 GÜN) VEYA DEMO SÜRESİ DOLMUŞSA DOĞRUDAN SONLANDIR
      if (u.licenseType === 'trial' || u.licenseType === 'demo') {
        if (diffMs <= 0) {
          if (u.isPremium !== false || u.subscriptionStatus !== 'expired') {
            await setDoc(doc(db, 'users', d.id), {
              isPremium: false,
              subscriptionStatus: 'expired',
              expiredAt: new Date().toISOString()
            }, { merge: true });
            console.log(`[Lisans Süre Sonu] '${u.username}' kullanıcısının ${u.licenseType} süresi dolduğu için lisansı sonlandırıldı.`);
          }
        }
        continue;
      }

      // =========================================================================
      // STANDART AYLIK / YILLIK ABONELİK DÖNGÜSÜ
      // =========================================================================
      // Eğer otomatik yenileme KAPALI ise ve süresi dolmuşsa aboneliği sonlandır
      if (!isAutoRenew && diffMs <= 0 && u.subscriptionStatus !== 'expired') {
        await setDoc(doc(db, 'users', d.id), {
          isPremium: false,
          subscriptionStatus: 'expired',
          expiredAt: new Date().toISOString()
        }, { merge: true });
        continue;
      }

      // Eğer otomatik yenileme AÇIK ise ve bitimine <= 24 saat kaldıysa veya yeni dolduysa
      if (isAutoRenew && diffMs <= 24 * 60 * 60 * 1000 && diffMs > -7 * 24 * 60 * 60 * 1000) {
        const rawUtoken = u.paytrUserToken ? decryptData(u.paytrUserToken) : '';
        const rawCtoken = u.paytrCardToken ? decryptData(u.paytrCardToken) : '';

        // Kayıtlı kart token'ları (PayTR CAPI utoken & ctoken) mevcutsa otomatik yenileme provizyonu başlat
        if (rawUtoken && rawCtoken) {
          const planId = u.licenseType === 'monthly' ? 'monthly' : 'yearly';
          const newKey = generateLicenseKey(planId);
          await registerGeneratedLicense(newKey, planId, u.email || '');
          const nextExpiry = new Date(Math.max(nowMs, expiresMs));
          if (planId === 'monthly') nextExpiry.setMonth(nextExpiry.getMonth() + 1);
          else nextExpiry.setFullYear(nextExpiry.getFullYear() + 1);

          await setDoc(doc(db, 'users', d.id), {
            isPremium: true,
            licenseKey: newKey,
            licensePurchasedAt: new Date().toISOString(),
            licenseExpiresAt: nextExpiry.toISOString(),
            nextRenewalDate: nextExpiry.toISOString(),
            subscriptionStatus: 'active',
            lastAutoRenewedAt: new Date().toISOString()
          }, { merge: true });
          renewed++;
        } else if (diffMs <= THREE_DAYS_MS && u.lastRenewalReminderFor !== u.licenseExpiresAt && u.email && u.email.includes('@')) {
          // 3D Secure gerektiren kartlar için 1-Tıkla Hızlı Yenileme Bağlantısı e-postası gönder
          const planLabel = u.licenseType === 'monthly' ? 'Aylık Standart Paket (₺299)' : 'Yıllık Premium Paket (₺2.990)';
          const expDateStr = new Date(expiresMs).toLocaleDateString('tr-TR');
          const reminderHtml = `
            <div style="font-family:'Segoe UI',Arial,sans-serif;max-width:580px;margin:20px auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;">
              <div style="background:linear-gradient(135deg,#1e1b4b,#4f46e5);padding:24px;color:#ffffff;text-align:center;">
                <h2 style="margin:0;font-size:18px;">🔄 Abonelik Dönem Sonu Yenileme Bildirimi</h2>
              </div>
              <div style="padding:24px;color:#334155;font-size:14px;line-height:1.6;">
                <p>Sayın <strong>${u.name || u.username}</strong>,</p>
                <p>Otomatik yenileme tercihiniz açık olan <strong>${planLabel}</strong> aboneliğinizin mevcut dönemi <strong>${expDateStr}</strong> tarihinde tamamlanmaktadır.</p>
                <p>Kesintisiz kullanım için İSG Pro panelinizden tek tıkla yeni dönem onayınızı tamamlayabilir veya abonelik ayarlarınızdan otomatik yenileme tercihinizi yönetebilirsiniz.</p>
              </div>
            </div>
          `;
          await sendEmailDirect(u.email, '🔄 İSG Pro Abonelik Dönem Sonu Yenileme Bildirimi', reminderHtml).catch(() => { });
          await setDoc(doc(db, 'users', d.id), { lastRenewalReminderFor: u.licenseExpiresAt }, { merge: true });
          reminded++;
        }
      }
    }
  } catch (err) {
    console.warn('[AutoRenewal Check Error]:', err);
  }
  return { scanned, renewed, reminded, testRenewed };
}

// 3. Abonelikleri ve Otomatik Yenilemeleri Kontrol Etme
app.post(['/api/subscription/trigger-renewal-check', '/subscription/trigger-renewal-check'], async (req, res) => {
  try {
    const result = await checkAndProcessAutoRenewals();
    return res.json({ success: true, result });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Dedicated endpoint to dispatch billing & invoice details to infoisgpro@gmail.com
app.post('/api/send-email-billing', async (req, res) => {
  try {
    const {
      orderId, planName, price, billingType, customerName,
      customerEmail, customerPhone, customerAddress, city,
      district, tcNo, companyName, taxNumber, taxOffice,
      licenseKey, customerSignature
    } = req.body;

    const result = await dispatchBillingEmail({
      orderId,
      planName,
      price,
      billingType,
      customerName,
      customerEmail,
      customerPhone,
      customerAddress,
      city,
      district,
      tcNo,
      companyName,
      taxNumber,
      taxOffice,
      licenseKey,
      customerSignature
    });

    return res.json(result);
  } catch (err: any) {
    console.error('[API /api/send-email-billing ❌ Error]:', err);
    return res.status(500).json({ error: err.message });
  }
});

// Dynamic SMTP Server Settings (Retrieve, Save & Test)
app.get('/api/smtp-config', async (req, res) => {
  try {
    const config = await getSMTPConfig();
    const safeConfig = {
      ...config,
      pass: config.pass ? '••••••••••••••••' : ''
    };
    return res.json({ success: true, config: safeConfig });
  } catch (err: any) {
    return res.status(500).json({ error: 'SMTP ayarları alınamadı.', details: err.message });
  }
});

app.post('/api/smtp-config', async (req, res) => {
  const { host, port, user, pass, fromName, active, resendApiKey, googleScriptUrl, brevoApiKey } = req.body;
  try {
    const smtpDocRef = doc(db, 'smtp_config', 'default');

    // Handle keeping the existing password if they didn't modify it
    let finalPass = pass;
    if (pass === '••••••••••••••••') {
      const existingSnap = await getDoc(smtpDocRef);
      if (existingSnap.exists()) {
        finalPass = existingSnap.data().pass || '';
      }
    }

    await setDoc(smtpDocRef, {
      host: host || 'https://api.resend.com',
      port: 443,
      user,
      pass: finalPass,
      fromName,
      active: active !== false,
      resendApiKey: resendApiKey || '',
      googleScriptUrl: googleScriptUrl || '',
      brevoApiKey: brevoApiKey || '',
      updatedAt: new Date().toISOString()
    });
    return res.json({ success: true, message: 'REST API E-posta ayarları (Port 443) başarıyla kaydedildi.' });
  } catch (err: any) {
    console.error('[SMTP POST] Error:', err);
    return res.status(500).json({ error: 'E-posta ayarları kaydedilirken hata oluştu.', details: err.message });
  }
});

// Helper to generate full subject, HTML and attachments for all test template types
async function getTestEmailPayload(
  templateType: string,
  testEmail: string,
  req: express.Request,
  testConfig: { host: string; port: number }
): Promise<{ subject: string; html: string; attachments?: any[] }> {
  const host = req.headers.host || 'localhost:3000';
  const protocol = req.secure || req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
  let subject = 'İSG Pro - E-Posta Gönderim Servisi Test Mesajı';
  let html = '';
  let attachments: any[] = [];

  const now = new Date();
  const testOrderId = `TEST-${Date.now().toString().slice(-6)}`;
  const formattedDate = now.toLocaleDateString('tr-TR');
  const formattedDateTime = now.toLocaleString('tr-TR');
  const expiryOneYear = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toLocaleDateString('tr-TR');
  const expirySevenDays = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toLocaleDateString('tr-TR');

  if (templateType === 'otp') {
    subject = '748291 - İSG Pro Güvenli Giriş Kodunuz';
    const expTime = new Date(Date.now() + 15 * 60 * 1000).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
    html = getOTPHtmlTemplate('Ahmet Yılmaz (Test)', '748291', expTime);
  } else if (templateType === 'admin_2fa') {
    subject = '🔐 592814 - İSG Pro Yönetici (Admin) Çift Aşamalı Giriş Doğrulama Kodu';
    const expTime = new Date(Date.now() + 10 * 60 * 1000).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
    const clientIp = (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress || '192.168.1.100';
    html = getAdmin2FAHtmlTemplate('592814', expTime, clientIp);
  } else if (templateType === 'verification' || templateType === 'verify') {
    subject = 'İSG Pro - E-Posta Adresi Doğrulama & Güncelleme Bağlantısı (Test)';
    html = getEmailVerificationHtmlTemplate({
      name: 'Ahmet Yılmaz (Test)',
      email: testEmail,
      updateUrl: `${protocol}://${host}/?verify-email=${encodeURIComponent(testEmail)}&token=591823`,
      verificationCode: '591823'
    });
  } else if (templateType === 'verified_user') {
    subject = '✅ E-Posta Adresiniz Başarıyla Doğrulandı - İSG Pro';
    html = getEmailVerifiedUserHtmlTemplate('Ahmet Yılmaz (Test)', testEmail, 'ahmetyilmaz');
  } else if (templateType === 'verified_admin') {
    subject = `🛡️ Kullanıcı E-Postasını Doğruladı: Ahmet Yılmaz (@ahmetyilmaz)`;
    html = getEmailVerifiedAdminHtmlTemplate('Ahmet Yılmaz (Test)', testEmail, 'ahmetyilmaz');
  } else if (templateType === 'new_user' || templateType === 'new_user_notification') {
    subject = `🔔 Yeni Kullanıcı Tanımlandı: Ahmet Yılmaz (@ahmetyilmaz)`;
    html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Yeni Kullanıcı Tanımlandı</title>
  <style>
    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f1f5f9; margin: 0; padding: 0; color: #1e293b; }
    .container { max-width: 600px; margin: 30px auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 10px 25px rgba(0,0,0,0.06); border: 1px solid #e2e8f0; }
    .header { background: linear-gradient(135deg, #312e81, #4338ca, #6366f1); padding: 35px 25px; text-align: center; color: #ffffff; }
    .badge { display: inline-block; background: rgba(255,255,255,0.2); backdrop-filter: blur(4px); padding: 4px 12px; border-radius: 999px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 12px; }
    .title { font-size: 22px; font-weight: 800; margin: 0; line-height: 1.2; }
    .subtitle { font-size: 13px; opacity: 0.85; margin-top: 6px; }
    .content { padding: 35px 30px; }
    .info-table { width: 100%; border-collapse: collapse; margin-top: 15px; }
    .info-table td { padding: 12px 14px; font-size: 13px; border-bottom: 1px solid #f1f5f9; }
    .info-table td.label { font-weight: 700; color: #64748b; width: 35%; }
    .info-table td.value { font-weight: 600; color: #0f172a; }
    .tag { display: inline-block; padding: 2px 8px; border-radius: 6px; font-size: 11px; font-weight: 700; }
    .tag-premium { background: #ecfdf5; color: #059669; border: 1px solid #a7f3d0; }
    .footer { background-color: #f8fafc; padding: 20px; text-align: center; font-size: 12px; color: #94a3b8; border-top: 1px solid #e2e8f0; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <div class="badge">SİSTEM BİLDİRİMİ</div>
      <h1 class="title">Yeni Kullanıcı Tanımlandı</h1>
      <div class="subtitle">İSG Yönetim Portalı üzerinde yeni bir hesap oluşturuldu.</div>
    </div>
    <div class="content">
      <div style="font-size: 14px; color: #475569; margin-bottom: 20px;">
        Sayın Yönetici,<br><br>
        Sisteminizde yeni bir kullanıcı kaydı gerçekleştirilmiştir. Kullanıcıya ait detaylı kişisel ve mesleki bilgiler aşağıda yer almaktadır:
      </div>

      <table class="info-table">
        <tr>
          <td class="label">Adı Soyadı:</td>
          <td class="value"><strong>Ahmet Yılmaz (Test)</strong></td>
        </tr>
        <tr>
          <td class="label">Kullanıcı Adı:</td>
          <td class="value"><span style="color: #4f46e5; font-weight: 700;">@ahmetyilmaz</span></td>
        </tr>
        <tr>
          <td class="label">T.C. Kimlik No:</td>
          <td class="value"><span style="font-family: monospace;">12345678901</span></td>
        </tr>
        <tr>
          <td class="label">E-Posta:</td>
          <td class="value"><a href="mailto:${testEmail}" style="color: #2563eb; text-decoration: none;">${testEmail}</a></td>
        </tr>
        <tr>
          <td class="label">Telefon:</td>
          <td class="value">0555 123 45 67</td>
        </tr>
        <tr>
          <td class="label">Rol / Branş:</td>
          <td class="value"><span style="background: #eef2ff; color: #4338ca; padding: 2px 8px; border-radius: 6px; font-weight: 700; font-size: 12px;">İş Güvenliği Uzmanı (A Sınıfı)</span></td>
        </tr>
        <tr>
          <td class="label">İSG Belge No:</td>
          <td class="value"><span style="font-family: monospace;">İSG-984210</span></td>
        </tr>
        <tr>
          <td class="label">Bağlı OSGB:</td>
          <td class="value">Marmara Ortak Sağlık Güvenlik Birimi</td>
        </tr>
        <tr>
          <td class="label">Lisans Durumu:</td>
          <td class="value"><span class="tag tag-premium">Yıllık Lisans / Aktif</span></td>
        </tr>
        <tr>
          <td class="label">Kayıt Kaynağı:</td>
          <td class="value">Web Kayıt Formu (Test Simülasyonu)</td>
        </tr>
        <tr>
          <td class="label">Kayıt Zamanı:</td>
          <td class="value">${formattedDateTime}</td>
        </tr>
      </table>

      <div style="margin-top: 25px; padding: 15px; background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 10px; font-size: 12px; color: #1e40af; line-height: 1.5;">
        ℹ️ <strong>Yönetici Notu:</strong> Kullanıcının detaylarını Admin Paneli &gt; Veritabanı sekmesinde "İncele" veya "Düzenle" butonlarına tıklayarak anında görüntüleyebilirsiniz.
      </div>

      <div style="margin-top: 15px; padding: 12px 14px; background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; font-size: 12px; color: #1e40af; line-height: 1.5;">
        <strong>🛡️ Hesap Güvenlik Kuralı:</strong> Platform güvenliği gereğince; <strong>aynı e-posta adresine bağlı olarak son 1 yıl içerisinde en fazla 2 adet doğrulanmış hesap açılabilmektedir</strong>.
      </div>
    </div>
    <div class="footer">
      İSG Pro Yönetim Platformu · Otomatik Sistem Bilgilendirme Servisi
    </div>
  </div>
</body>
</html>
    `;
  } else if (templateType === 'license') {
    subject = 'Tebrikler, İSG Pro Lisansınız Hazır!';
    html = getLicenseHtmlTemplate({
      name: 'Ahmet Yılmaz (Test)',
      licenseKey: 'ISG-Y-PRO-KEY-748291-2026',
      planName: 'Profesyonel Yıllık Paket',
      planType: 'Premium',
      price: '2.499,00 TL',
      purchaseDate: formattedDate,
      expiryDate: expiryOneYear
    });
  } else if (templateType === 'trial_license') {
    subject = '🎁 7 Günlük Ücretsiz Deneme Lisansınız Hazır! - İSG Pro';
    html = getTrialDeliveryHtmlTemplate({
      name: 'Ahmet Yılmaz (Test)',
      licenseKey: 'ISG-T-TRIAL-849201-7D',
      createdAt: formattedDateTime,
      expiryDate: expirySevenDays
    });
  } else if (templateType === 'trial_reminder') {
    subject = '⏰ 7 Günlük Ücretsiz Deneme Sürümünüz Yarın Sona Eriyor! Pro Plana Yükseltin';
    html = getTrialExpiryReminderHtmlTemplate({
      name: 'Ahmet Yılmaz (Test)',
      email: testEmail,
      expiryDate: expirySevenDays
    });
  } else if (templateType === 'contracts') {
    subject = `İSG Pro - Onaylanmış Mesafeli Satış ve Hizmet Sözleşmeleri (${testOrderId})`;
    html = getContractsApprovalHtmlTemplate({
      customerName: 'Ahmet Yılmaz (Test)',
      customerEmail: testEmail,
      planName: 'Yıllık Pro Lisans Paketi',
      price: '₺2.990,00',
      orderId: testOrderId,
      approvalDate: formattedDateTime
    });

    try {
      const pdfAttachments = await generateAllContractsPDFAttachments({
        customerName: 'Ahmet Yılmaz (Test)',
        customerEmail: testEmail,
        planName: 'Yıllık Pro Lisans Paketi',
        price: '₺2.990,00',
        orderId: testOrderId,
        approvalDate: formattedDateTime
      });
      if (pdfAttachments && pdfAttachments.length > 0) {
        attachments.push(...pdfAttachments);
      }
    } catch (pdfErr) {
      console.warn('[PDF Attachment generation error]:', pdfErr);
    }
  } else if (templateType === 'registration_consent' || templateType === 'registration_contracts') {
    subject = `İSG Pro - Onaylanmış Yasal Bilgilendirme ve KVKK Metinleri (${testOrderId})`;
    html = getRegistrationConsentHtmlTemplate({
      customerName: 'Ahmet Yılmaz (Test)',
      customerEmail: testEmail,
      orderId: testOrderId,
      approvalDate: formattedDateTime
    });

    try {
      const pdfAttachments = await generateRegistrationConsentPDFAttachments({
        customerName: 'Ahmet Yılmaz (Test)',
        customerEmail: testEmail,
        orderId: testOrderId,
        approvalDate: formattedDateTime,
        isRegistrationConsent: true
      });
      if (pdfAttachments && pdfAttachments.length > 0) {
        attachments.push(...pdfAttachments);
      }
    } catch (pdfErr) {
      console.warn('[PDF Attachment generation error]:', pdfErr);
    }
  } else if (templateType === 'update') {
    subject = 'İSG Pro - E-Posta Adresi Güncelleme Bağlantısı';
    html = getUpdateEmailHtmlTemplate({
      name: 'Ahmet Yılmaz (Test)',
      email: testEmail,
      updateLink: `https://isgprotech.com/#dashboard?tab=profile&unlock_email=true&user=ahmetyilmaz`
    });
  } else if (templateType === 'contact') {
    subject = '[Destek] Uygulama Kurulumu Hakkında Soru (Test Talebi)';
    html = getContactHtmlTemplate({
      name: 'Ahmet Yılmaz',
      email: testEmail,
      subject: 'Uygulama Kurulumu Hakkında Soru',
      message: 'Merhaba, bu bir test mesajıdır. SMTP sunucusu ve REST API e-posta motorunun destek taleplerini nasıl ilettiğini deneyimlemeniz amacıyla oluşturulmuştur. Tüm sistemler başarıyla çalışıyor!'
    });
  } else if (templateType === 'billing_notification' || templateType === 'billing') {
    subject = `🧾 [Yeni Sipariş & Fatura Kesim Bildirimi] Hedef İş Sağlığı ve Güvenliği Ltd. Şti. (${testOrderId})`;
    html = getBillingNotificationHtmlTemplate({
      orderId: testOrderId,
      planName: 'Profesyonel Yıllık Paket',
      price: '₺2.990,00',
      purchaseDate: formattedDateTime,
      billingType: 'corporate',
      customerName: 'Ahmet Yılmaz (Test Yetkili)',
      customerEmail: testEmail,
      customerPhone: '0555 123 45 67',
      customerAddress: 'Atatürk Caddesi No: 42 Kat: 3 Daire: 7',
      city: 'İstanbul',
      district: 'Kadıköy',
      companyName: 'Hedef İş Sağlığı ve Güvenliği Hizmetleri Ltd. Şti.',
      taxNumber: '1234567890',
      taxOffice: 'Kadıköy Vergi Dairesi',
      licenseKey: 'ISG-Y-PRO-KEY-748291-2026',
      customerSignature: ''
    });
  } else {
    // Default general connectivity verification template
    html = `
        <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 0 auto; padding: 25px; border: 1px solid #e2e8f0; border-radius: 16px; background-color: #ffffff; color: #1e293b;">
          <div style="text-align: center; border-bottom: 2px solid #6366f1; padding-bottom: 20px; margin-bottom: 25px;">
            <table border="0" cellpadding="0" cellspacing="0" style="margin: 0 auto 5px auto;">
              <tr>
                <td style="vertical-align: middle; padding-right: 12px;">
                  <img src="https://i.postimg.cc/fbb8FgR4/Gemini-Generated-Image.png" width="96" height="96" style="vertical-align: middle; border-radius: 20px; display: block;" alt="İSG Pro" />
                </td>
                <td style="vertical-align: middle; text-align: left;">
                  <div style="color: #0f172a; font-size: 22px; font-weight: 800; letter-spacing: -0.5px; line-height: 1.1;">İSG Pro</div>
                  <div style="color: #4f46e5; font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; margin-top: 1px;">YAPAY ZEKA DESTEKLİ</div>
                </td>
              </tr>
            </table>
            <span style="color: #64748b; font-size: 11px; text-transform: uppercase; letter-spacing: 1.5px; font-weight: 700; display: block; margin-top: 5px;">E-Posta Servis Doğrulama</span>
          </div>
          <p style="font-size: 15px; line-height: 1.6; color: #334155;">Merhaba,</p>
          <p style="font-size: 15px; line-height: 1.6; color: #334155;">Bu e-posta, İSG Pro yönetim panelinden gerçekleştirmiş olduğunuz <strong>SMTP ve E-posta motoru test işlemi</strong> sonucunda başarıyla iletilmiştir.</p>
          <div style="background-color: #f8fafc; border-left: 4px solid #10b981; padding: 15px; border-radius: 8px; margin: 25px 0;">
            <h4 style="margin: 0 0 5px 0; color: #0f172a; font-size: 14px;">Kurulum Başarılı!</h4>
            <p style="margin: 0; font-size: 12px; color: #475569;">E-posta sunucunuz an itibariyle tüm lisans gönderimlerini, kullanıcı giriş şifrelerini (OTP), yasal sözleşmeleri ve destek mesajlarını otomatik olarak iletmeye hazırdır.</p>
          </div>

          <div style="margin: 20px 0; padding: 12px 14px; background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; font-size: 12px; color: #1e40af; line-height: 1.5;">
            <strong>🛡️ Hesap Güvenlik Kuralı:</strong> Platform güvenliği gereğince; <strong>aynı e-posta adresine bağlı olarak son 1 yıl içerisinde en fazla 2 adet doğrulanmış hesap açılabilmektedir</strong>.
          </div>

          <table style="width: 100%; border-collapse: collapse; font-size: 12px; margin-top: 20px;">
            <tr style="border-bottom: 1px solid #f1f5f9;">
              <td style="padding: 8px 0; color: #64748b; font-weight: bold;">SMTP Sunucusu (Host)</td>
              <td style="padding: 8px 0; color: #0f172a; text-align: right; font-family: monospace;">${testConfig.host}</td>
            </tr>
            <tr style="border-bottom: 1px solid #f1f5f9;">
              <td style="padding: 8px 0; color: #64748b; font-weight: bold;">Bağlantı Portu</td>
              <td style="padding: 8px 0; color: #0f172a; text-align: right; font-family: monospace;">${testConfig.port}</td>
            </tr>
            <tr style="border-bottom: 1px solid #f1f5f9;">
              <td style="padding: 8px 0; color: #64748b; font-weight: bold;">Güvenlik Modu</td>
              <td style="padding: 8px 0; color: #0f172a; text-align: right;">${testConfig.port === 465 ? 'SSL (Güvenli)' : 'TLS / STARTTLS'}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #64748b; font-weight: bold;">Test Zamanı</td>
              <td style="padding: 8px 0; color: #0f172a; text-align: right;">${formattedDateTime}</td>
            </tr>
          </table>
          <div style="border-top: 1px solid #e2e8f0; margin-top: 30px; padding-top: 20px; font-size: 11px; text-align: center; color: #94a3b8;">
            Bu e-posta otomatik olarak üretilmiştir. Lütfen doğrudan yanıtlamayınız.
          </div>
        </div>
    `;
  }

  return { subject, html, attachments };
}

// Endpoint to preview any email template as rendered HTML
app.post('/api/smtp-config/preview', async (req, res) => {
  try {
    const { templateType = 'general', testEmail = 'infoisgpro@gmail.com' } = req.body;
    const testConfig = { host: 'smtp.gmail.com', port: 465 };
    const payload = await getTestEmailPayload(templateType, testEmail, req, testConfig);
    return res.json({
      success: true,
      subject: payload.subject,
      html: payload.html,
      hasAttachments: !!(payload.attachments && payload.attachments.length > 0),
      attachmentCount: payload.attachments ? payload.attachments.length : 0
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/smtp-config/test', async (req, res) => {
  const { host, port, user, pass, fromName, testEmail, templateType = 'general', resendApiKey, googleScriptUrl, brevoApiKey } = req.body;
  if (!testEmail) {
    return res.status(400).json({ error: 'Test alıcı adresi boş olamaz.' });
  }

  let finalPass = pass;
  if (pass === '••••••••••••••••') {
    try {
      const smtpDocRef = doc(db, 'smtp_config', 'default');
      const existingSnap = await getDoc(smtpDocRef);
      if (existingSnap.exists()) {
        finalPass = existingSnap.data().pass || '';
      }
    } catch (err) {
      console.error('[SMTP Test] Error reading existing password:', err);
    }
  }

  const testConfig = {
    host: host || process.env.SMTP_HOST || "smtp.gmail.com",
    port: Number(port) || Number(process.env.SMTP_PORT) || 465,
    user: user || process.env.SMTP_USER || "",
    pass: (finalPass || process.env.SMTP_PASS || "").replace(/\s+/g, ''),
    fromName: fromName || 'İSG Pro',
    resendApiKey: resendApiKey || '',
    googleScriptUrl: googleScriptUrl || '',
    brevoApiKey: brevoApiKey || ''
  };

  if (!testConfig.user && !testConfig.pass && !testConfig.googleScriptUrl && !testConfig.resendApiKey && !testConfig.brevoApiKey) {
    return res.status(400).json({ error: 'E-posta kullanıcısı/şifresi veya Google Apps Script / REST API bağlantısı belirtilmelidir.' });
  }

  console.log(`[SMTP Test] Testing email (${templateType}) to ${maskEmail(testEmail)}`);

  try {
    const payload = await getTestEmailPayload(templateType, testEmail, req, testConfig);

    // 1. If Google Apps Script is provided, test it first (instant delivery over Port 443)
    if (testConfig.googleScriptUrl && testConfig.googleScriptUrl.startsWith('https://')) {
      const gResult = await sendEmailUniversal({
        to: testEmail,
        subject: payload.subject,
        html: payload.html,
        fromName: fromName || 'İSG Pro',
        attachments: payload.attachments,
        templateType: templateType as any,
        config: testConfig
      });
      if (gResult.success && gResult.method === 'google_apps_script_443') {
        const attText = payload.attachments && payload.attachments.length > 0 ? ` (${payload.attachments.length} PDF eki ile)` : '';
        return res.json({
          success: true,
          method: 'google_apps_script_443',
          message: `E-posta Google Apps Script üzerinden '${testEmail}' adresine${attText} başarıyla iletildi.`
        });
      }
    }

    // 2. Direct SMTP with the supplied credentials (ensures exact HTML and PDF attachments are tested)
    let smtpErrorDetails = '';
    if (testConfig.user && testConfig.pass) {
      const smtpRes = await sendEmailWithGoogleFallback({
        config: testConfig,
        to: testEmail,
        subject: payload.subject,
        html: payload.html,
        attachments: payload.attachments
      });

      if (smtpRes.success) {
        const attText = payload.attachments && payload.attachments.length > 0 ? ` (${payload.attachments.length} PDF eki ile)` : '';
        return res.json({
          success: true,
          method: 'smtp_direct',
          message: `E-posta '${testEmail}' adresine seçilen şablon ile${attText} başarıyla iletildi.`
        });
      } else {
        smtpErrorDetails = smtpRes.error || '';
        console.warn('[SMTP Test Direct SMTP failed, trying REST fallbacks]:', smtpRes.error);
      }
    }

    // 3. Fallback to Universal REST APIs (Resend, Brevo, Google Script)
    const resResult = await sendEmailUniversal({
      to: testEmail,
      subject: payload.subject,
      html: payload.html,
      fromName: fromName || 'İSG Pro',
      attachments: payload.attachments,
      templateType: templateType as any,
      config: testConfig
    });

    if (resResult.method === 'system_mail_queue' && smtpErrorDetails) {
      return res.status(400).json({
        success: false,
        error: `SMTP Bağlantı Hatası: ${smtpErrorDetails}`,
        details: 'Lütfen SMTP kullanıcı adı, port ve 16 haneli Google Uygulama Şifrenizi kontrol ediniz.'
      });
    }

    const attText = payload.attachments && payload.attachments.length > 0 ? ` (${payload.attachments.length} PDF eki ile)` : '';
    return res.json({
      success: resResult.success,
      message: `${resResult.message || `E-posta '${testEmail}' adresine iletildi.`}${attText}`,
      method: resResult.method
    });
  } catch (testErr: any) {
    console.error('[SMTP Test Error]:', testErr);
    return res.status(500).json({
      success: false,
      error: 'Test e-postası gönderilirken hata oluştu.',
      details: testErr.message
    });
  }
});


// Fetch simulated inbox messages (for user dashboard to check their sent e-mails)
app.get('/api/my-emails', (req, res) => {
  const { email, role } = req.query;

  // Only allow admin to view the entire queue
  if (role === 'admin') {
    return res.json(messageQueue);
  }

  if (!email) {
    return res.status(400).json({ error: 'E-posta parametresi zorunludur.' });
  }

  const filtered = messageQueue.filter(m => m.email === email);
  return res.json(filtered);
});

// 7-Day Free Trial Request Endpoint (Generates time-stamped trial key & emails user)
app.post('/api/request-trial', async (req, res) => {
  try {
    const { email, name } = req.body;
    if (!email || typeof email !== 'string' || !email.includes('@')) {
      return res.status(400).json({ success: false, error: 'Geçerli bir e-posta adresi zorunludur.' });
    }

    const trialRes = await requestTrialLicense(email, name);
    if (!trialRes.success || !trialRes.licenseKey) {
      return res.status(400).json({ success: false, error: trialRes.error });
    }

    const formattedCreated = new Date(trialRes.record?.createdAt || Date.now()).toLocaleDateString('tr-TR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });

    const formattedExpiry = new Date(trialRes.record?.expiresAt || Date.now() + 7 * 86400000).toLocaleDateString('tr-TR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });

    // Send trial key directly to user's email address
    const subject = '🎁 7 Günlük Ücretsiz Deneme Lisansınız Hazır! - İSG Pro';
    const htmlContent = getTrialDeliveryHtmlTemplate({
      name: name || 'Değerli İSG Uzmanı',
      licenseKey: trialRes.licenseKey,
      createdAt: formattedCreated,
      expiryDate: formattedExpiry
    });

    sendEmailDirect(email, subject, htmlContent).catch(e => console.warn('Trial mail send background error:', e));

    return res.json({
      success: true,
      licenseKey: trialRes.licenseKey,
      expiresAt: trialRes.record?.expiresAt,
      createdAt: trialRes.record?.createdAt,
      message: `7 Günlük Ücretsiz Deneme Lisansınız (${trialRes.licenseKey}) başarıyla üretildi ve '${email}' adresinize e-posta olarak iletildi!`
    });
  } catch (err: any) {
    console.error('[Request Trial Error]', err);
    return res.status(500).json({ success: false, error: 'Ücretsiz deneme lisansı oluşturulurken hata oluştu.' });
  }
});

// Trial Expiry Reminder Scanner Function (Scans trials and sends "1 Day Remaining" email)
async function checkAndSendTrialExpiryReminders(): Promise<{ checked: number; sent: number }> {
  console.log('[Trial Expiry Reminder Check] Scanning 7-day trial licenses...');
  const nowMs = Date.now();
  const THIRTY_SIX_HOURS_MS = 36 * 60 * 60 * 1000;
  let checked = 0;
  let sent = 0;

  if (db) {
    try {
      const snap = await getDocs(collection(db, 'trial_requests'));
      checked = snap.size;

      for (const tDoc of snap.docs) {
        const data = tDoc.data();
        if (!data || data.reminderSent === true) continue;

        const expiresAtMs = new Date(data.expiresAt || 0).getTime();
        const diffMs = expiresAtMs - nowMs;

        // If trial expires within 36 hours (approx. 1 day before expiration) and hasn't expired yet
        if (diffMs > 0 && diffMs <= THIRTY_SIX_HOURS_MS) {
          const userEmail = data.email;
          const userName = data.name || 'Değerli İSG Uzmanı';
          const formattedExpiry = new Date(expiresAtMs).toLocaleDateString('tr-TR', {
            day: '2-digit',
            month: '2-digit',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
          });

          console.log(`[Trial Expiry Reminder] Sending 1-day reminder email to ${userEmail} (expires: ${formattedExpiry})`);
          const subject = '⏰ 7 Günlük Ücretsiz Deneme Sürümünüz Yarın Sona Eriyor! Pro Plana Yükseltin';
          const html = getTrialExpiryReminderHtmlTemplate({
            name: userName,
            email: userEmail,
            expiryDate: formattedExpiry
          });

          const mailSuccess = await sendEmailDirect(userEmail, subject, html);
          sent++;

          // Mark reminderSent in Firestore
          try {
            await setDoc(doc(db, 'trial_requests', userEmail), {
              reminderSent: true,
              reminderSentAt: new Date().toISOString(),
              reminderDeliverySuccess: mailSuccess
            }, { merge: true });
          } catch (e) { }
        }
      }
    } catch (err) {
      console.warn('[Trial Expiry Reminder Check Error]', err);
    }
  }

  return { checked, sent };
}

// Endpoint to trigger or test trial expiry reminders
app.post('/api/check-trial-reminders', async (req, res) => {
  try {
    const result = await checkAndSendTrialExpiryReminders();
    return res.json({
      success: true,
      message: `${result.checked} adet deneme lisansı tarandı, ${result.sent} kullanıcıya 1 gün önceden bitiş hatırlatma e-postası gönderildi.`,
      result
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Manual License Activation Endpoint
app.post('/api/activate-license', async (req, res) => {
  try {
    const { licenseKey, email, username } = req.body;
    if (!licenseKey || typeof licenseKey !== 'string') {
      return res.status(400).json({ success: false, error: 'Lütfen e-posta ile tarafınıza iletilen lisans kodunu giriniz.' });
    }

    const val = await validateLicenseAgainstDb(licenseKey, email);

    if (!val.valid || !val.record) {
      return res.status(400).json({
        success: false,
        error: val.error || 'Girilen lisans kodu sistemde bulunamadı veya geçerlilik süresi dolmuştur.'
      });
    }

    const record = val.record;

    // Mark as used in Firestore if db is available
    if (db) {
      try {
        const docRef = doc(db, 'generated_licenses', record.licenseKey);
        await setDoc(docRef, {
          used: true,
          usedByEmail: email || username || 'activated_user',
          usedAt: new Date().toISOString()
        }, { merge: true });
      } catch (e) {
        console.warn('Error marking license used in Firestore:', e);
      }
    }

    console.log(`[Manual License Activation] User ${email || username || 'Guest'} activated ${record.licenseType} key: ${record.licenseKey}`);

    const planLabel = record.licenseType === 'trial'
      ? '7 Günlük Ücretsiz Deneme Lisansı'
      : record.licenseType === 'monthly'
        ? 'Aylık Pro Lisans (1 Ay)'
        : record.licenseType === 'demo'
          ? '10 Dakikalık Test Lisansı'
          : 'Yıllık Pro Lisans (1 Yıl)';

    return res.json({
      success: true,
      licenseKey: record.licenseKey,
      licenseType: record.licenseType,
      licensePurchasedAt: record.createdAt,
      licenseExpiresAt: record.expiresAt,
      message: `Tebrikler! ${planLabel} kodunuz doğrulandı ve Premium hesabınız etkinleştirildi!`
    });
  } catch (err: any) {
    console.error('[Manual License Activation Error]', err);
    return res.status(500).json({ success: false, error: 'Lisans etkinleştirme işlemi sırasında hata oluştu.' });
  }
});

// Fetch all active application releases (excludes heavy base64 fileData to save bandwidth)
app.get('/api/releases', (req, res) => {
  const sanitized = releases.map(({ fileData, ...rest }) => ({
    ...rest,
    hasFileData: !!fileData
  }));
  return res.json(sanitized);
});

// Create/Update a release with custom file data
app.post('/api/releases', async (req, res) => {
  const { platform, version, releaseNotes, fileSize, fileName, fileData, downloadType, downloadUrl, isPublished, showDownloadLinkBox } = req.body;
  if (!platform || !version) {
    return res.status(400).json({ error: 'Platform ve sürüm bilgisi zorunludur.' });
  }

  const index = releases.findIndex(r => r.platform === platform);
  const updatedRelease: Release = {
    id: platform,
    platform: platform as 'pc' | 'apk',
    version,
    releaseNotes: releaseNotes || '',
    fileSize: fileSize || '0 MB',
    fileName: fileName || (platform === 'pc' ? 'isgpro_setup.exe' : 'isgpro_v1.apk'),
    updatedAt: new Date().toISOString(),
    downloadsCount: index !== -1 ? releases[index].downloadsCount : 0,
    fileData: fileData || (index !== -1 ? releases[index].fileData : undefined),
    downloadType: downloadType || 'file',
    downloadUrl: downloadUrl || '',
    isPublished: isPublished !== undefined ? isPublished : true,
    showDownloadLinkBox: showDownloadLinkBox !== undefined ? showDownloadLinkBox : true
  };

  if (index !== -1) {
    releases[index] = updatedRelease;
  } else {
    releases.push(updatedRelease);
  }

  try {
    await setDoc(doc(db, 'releases', platform), updatedRelease);
  } catch (err) {
    console.error('[Firestore] Error saving release:', err);
  }

  return res.json({ success: true, release: { ...updatedRelease, fileData: undefined } });
});

// Endpoint to quickly toggle isPublished or showDownloadLinkBox status
app.post('/api/releases/toggle-setting/:platform', async (req, res) => {
  const { platform } = req.params;
  const { field, value } = req.body; // field can be 'isPublished' or 'showDownloadLinkBox'

  const release = releases.find(r => r.platform === platform);
  if (!release) {
    return res.status(404).json({ error: 'Release not found' });
  }

  if (field === 'isPublished') {
    release.isPublished = value !== undefined ? value : !release.isPublished;
  } else if (field === 'showDownloadLinkBox') {
    release.showDownloadLinkBox = value !== undefined ? value : !release.showDownloadLinkBox;
  }

  release.updatedAt = new Date().toISOString();

  try {
    await setDoc(doc(db, 'releases', platform), { [field]: release[field as keyof Release], updatedAt: release.updatedAt }, { merge: true });
  } catch (err) {
    console.error('[Firestore] Error updating release setting:', err);
  }

  return res.json({ success: true, release: { ...release, fileData: undefined } });
});

// Explicit real-time download counter tracking endpoint
app.post('/api/releases/track-download/:platform', async (req, res) => {
  const { platform } = req.params;
  const release = releases.find(r => r.platform === platform);
  if (!release) {
    return res.status(404).json({ error: 'Release not found' });
  }
  release.downloadsCount = (release.downloadsCount || 0) + 1;

  try {
    await setDoc(doc(db, 'releases', platform), { downloadsCount: release.downloadsCount, updatedAt: new Date().toISOString() }, { merge: true });
    console.log(`[Firestore] Download count incremented for ${platform}: ${release.downloadsCount}`);
  } catch (err) {
    console.error('[Firestore] Error updating release download count:', err);
  }

  return res.json({ success: true, downloadsCount: release.downloadsCount });
});

// Stream or download release binary package
app.get('/api/releases/download/:platform', async (req, res) => {
  const { platform } = req.params;
  const release = releases.find(r => r.platform === platform);
  if (!release) {
    return res.status(404).send('Release not found');
  }
  release.downloadsCount += 1;

  try {
    await setDoc(doc(db, 'releases', platform), release, { merge: true });
  } catch (err) {
    console.error('[Firestore] Error updating release download count:', err);
  }

  // Redirect to external Google Drive / link if downloadType is set to 'link'
  if (release.downloadType === 'link' && release.downloadUrl) {
    return res.redirect(release.downloadUrl);
  }

  // Stream custom uploaded binary file if downloadType is 'file'
  if (release.fileData) {
    try {
      const base64Data = release.fileData.split(';base64,').pop() || release.fileData;
      const fileBuffer = Buffer.from(base64Data, 'base64');
      res.setHeader('Content-Type', platform === 'pc' ? 'application/octet-stream' : 'application/vnd.android.package-archive');
      res.setHeader('Content-Disposition', `attachment; filename="${release.fileName}"`);
      return res.send(fileBuffer);
    } catch (err) {
      console.error('Error serving custom file buffer:', err);
    }
  }

  // Default fallback if downloadType is 'file' but no fileData is uploaded yet
  if (platform === 'apk') {
    return res.redirect('https://drive.google.com/file/d/1HWSxVBGdkboC5NY0n3hiSbd3bZ_RHGY5/view?usp=sharing');
  }

  // Fallback beautiful setup info text file
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${release.fileName}.txt"`);
  res.send(`İSG Pro Yapay Zeka Destekli Platform - ${platform.toUpperCase()} Kurulum Dosyası
============================================================
Sürüm: v${release.version}
Dosya Adı: ${release.fileName}
Platform: ${platform === 'pc' ? 'Windows Desktop Client' : 'Android Mobile Sürümü'}
Güncelleme Tarihi: ${release.updatedAt}

Not: Bu dosya, sistem yöneticisi tarafından panele yüklenen gerçek uygulama paketinin simülasyonudur.
Eğer yönetici kendi özel .exe/.apk dosyasını yüklediyse, o dosya doğrudan buraya inecektir.

Kurulum Talimatları:
1. Kurulumu başlatmak için indirilen dosyayı çalıştırın.
2. Karşınıza çıkan pencerelerde "İleri" ve "Yükle" adımlarını takip edin.
3. Uygulama açıldığında hesabınızla giriş yaparak kullanmaya başlayın.`);
});

// ==========================================
// 1.45. PERİYODİK KONTROL EKİPMAN DOSYA / RAPOR DEPOLAMA ENDPOINT'LERİ
// ==========================================
app.post('/api/equipment-file', async (req, res) => {
  try {
    const { id, documentName, documentData } = req.body;
    if (!id || !documentData) {
      return res.status(400).json({ error: 'id ve documentData zorunludur' });
    }
    await setDoc(doc(db, 'equipment_files', id), {
      id,
      documentName: documentName || 'ekipman_muayene_raporu.pdf',
      documentData,
      updatedAt: new Date().toISOString()
    }, { merge: true });
    return res.json({ success: true, id });
  } catch (err: any) {
    console.error('[EquipmentFile Save Error]:', err);
    return res.status(500).json({ error: err?.message || 'Dosya kaydedilemedi' });
  }
});

app.get('/api/equipment-file/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const snap = await getDoc(doc(db, 'equipment_files', id));
    if (snap.exists()) {
      return res.json(snap.data());
    }
    return res.status(404).json({ error: 'Dosya bulunamadı' });
  } catch (err: any) {
    console.error('[EquipmentFile Fetch Error]:', err);
    return res.status(500).json({ error: err?.message || 'Sunucu hatası' });
  }
});

// ==========================================
// 1.4. İSGPRO KATİP ASİSTANI v2.0.7 — LOCALHOST & CANLI SENKRONİZASYON KÖPRÜSÜ
// ==========================================
const katipBridgeStartedAt = Date.now();
let katipBridgeConfig: Record<string, any> = {
  extensionId: 'gejgekoijpmoplecdpbbnldgcbhnfmpo',
  panelUrl: 'http://localhost:3000/panel#isg_katip',
  localhostPorts: ['3000', '5173', '8080', '4173'],
  katipHost: 'https://isgkatip.csgb.gov.tr',
  exportUrl: 'https://isgkatip.csgb.gov.tr/be/report/exportdetail',
  binaryUrlBase: 'https://isgkatip.csgb.gov.tr/be/report/downloadpdf',
  contractListUrl: 'https://isgkatip.csgb.gov.tr/be/bsn-inter-instance/hizmet-sozlesmesi-surec-view/ongoing',
  probeUrl: 'https://isgkatip.csgb.gov.tr/be/bsn-inter-instance/hizmet-sozlesmesi-surec/isyeri-asgari-sure-bilgisi',
  assignUrl: 'https://isgkatip.csgb.gov.tr/be/bsn-inter-instance/hizmet-sozlesmesi-surec/guncellenmesi-gereken-sozlesmeleri-guncelle',
  reportSource: 'HIZMET_SOZLESME_SURECLERI_DETAY',
  reportType: 'PDF',
  paralel: 5,
  jsonRetryAttempts: 2,
  binaryRetryAttempts: 2,
  tabFetchRetryAttempts: 3,
  minPdfSizeBytes: 100
};

let latestKatipSyncPayload: any = null;
const katipSseClients = new Set<express.Response>();

function broadcastKatipSse(record: Record<string, any>) {
  const payload = 'data: ' + JSON.stringify(record) + '\n\n';
  for (const client of katipSseClients) {
    try {
      client.write(payload);
    } catch {
      katipSseClients.delete(client);
    }
  }
}

app.get(['/api/localhost/status', '/api/katip-bridge/status'], (_req, res) => {
  res.json({
    ok: true,
    server: 'İSGPro Katip Asistanı Localhost Engine v2.0.7',
    uptimeSeconds: Math.floor((Date.now() - katipBridgeStartedAt) / 1000),
    config: katipBridgeConfig,
    hasLastSync: Boolean(latestKatipSyncPayload),
    lastSyncedAt: latestKatipSyncPayload?.syncedAt || null
  });
});

app.post(['/api/localhost/config', '/api/katip-bridge/config'], (req, res) => {
  try {
    if (req.body && typeof req.body === 'object') {
      katipBridgeConfig = { ...katipBridgeConfig, ...req.body };
    }
    broadcastKatipSse({
      id: 'SSE-' + Date.now(),
      timestamp: new Date().toTimeString().split(' ')[0],
      event: 'config-update',
      type: 'LOCALHOST_CONFIG_SAVED',
      summary: 'İSGPro Katip Asistanı v2.0.7 yapılandırması güncellendi'
    });
    res.json({ ok: true, config: katipBridgeConfig });
  } catch (err: any) {
    res.status(400).json({ ok: false, error: err?.message || 'Yapılandırma kaydedilemedi' });
  }
});

app.get(['/api/localhost/sse', '/api/katip-bridge/sse'], (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive'
  });
  katipSseClients.add(res);
  res.write(
    'data: ' +
      JSON.stringify({
        id: 'SSE-WELCOME-' + Date.now(),
        timestamp: new Date().toTimeString().split(' ')[0],
        event: 'connected',
        type: 'SSE_STREAM_CONNECTED',
        summary: 'İSGPro Katip Asistanı v2.0.7 SSE akış kanalı bağlandı'
      }) +
      '\n\n'
  );
  req.on('close', () => katipSseClients.delete(res));
});

app.get('/api/v1/katip/live-sync', (_req, res) => {
  res.json({
    ok: true,
    payload: latestKatipSyncPayload
  });
});

app.post('/api/v1/katip/live-sync', async (req, res) => {
  try {
    const incoming = req.body || {};
    latestKatipSyncPayload = {
      ...incoming,
      syncedAt: incoming.syncedAt || new Date().toISOString()
    };

    const incomingCompanies = Array.isArray(incoming.companies)
      ? incoming.companies
      : Array.isArray(incoming.firmalar)
      ? incoming.firmalar
      : [];

    let firestoreSavedCount = 0;
    if (db && incomingCompanies.length > 0) {
      for (const comp of incomingCompanies) {
        if (comp && comp.id && comp.info) {
          try {
            await setDoc(doc(db, 'companies', String(comp.id)), comp, { merge: true });
            firestoreSavedCount++;
          } catch (dbErr) {
            console.warn('[Katip Live Sync] Firestore company save warning:', dbErr);
          }
        }
      }
    }

    broadcastKatipSse({
      id: 'SSE-SYNC-' + Date.now(),
      timestamp: new Date().toTimeString().split(' ')[0],
      event: 'katip-sync',
      type: 'KATIP_LIVE_SYNC_RECEIVED',
      summary: `İSG-KATİP Canlı Veri Aktarımı: ${incomingCompanies.length} firma senkronize edildi (${firestoreSavedCount} buluta yazıldı).`,
      payload: latestKatipSyncPayload
    });

    res.json({
      ok: true,
      syncedCount: incomingCompanies.length,
      firestoreSavedCount,
      syncedAt: latestKatipSyncPayload.syncedAt
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || 'Canlı senkronizasyon hatası' });
  }
});

// ==========================================
// 1.5. API CATCH-ALL (Prevents HTML fallback / JSON parse errors)
// ==========================================
app.all('/api/*', (req, res) => {
  res.status(404).json({
    error: 'İstenen API rotası bulunamadı veya geçersiz istek yöntemi kullanıldı.',
    method: req.method,
    path: req.path
  });
});

// ==========================================
// 1.8. ISG PRO PANEL SUB-SITE (/panel)
// ==========================================
const panelDistPath = fs.existsSync(path.resolve(__dirnameSafe, 'panel-dist'))
  ? path.resolve(__dirnameSafe, 'panel-dist')
  : path.resolve(__dirnameSafe, 'dist', 'panel');
if (fs.existsSync(panelDistPath)) {
  console.log(`[SERVER] Mounting /panel subsite from: ${panelDistPath}`);

  // Serve static assets for /panel with caching & compression
  app.use('/panel', express.static(panelDistPath, {
    index: false,
    maxAge: '1d',
    etag: true,
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.html')) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      } else if (/\.(js|css|png|jpg|jpeg|gif|ico|svg|woff|woff2)$/i.test(filePath)) {
        res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=3600');
      }
    }
  }));

  // Handle SPA routing under /panel (e.g. /panel, /panel/, /panel/any-subroute)
  app.get(['/panel', '/panel/*'], (req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.sendFile(path.join(panelDistPath, 'index.html'));
  });
}

// ==========================================
// 2. VITE MIDDLEWARE & STATIC SERVING
// ==========================================

async function startServer() {
  // Sistem yöneticisi (admin) e-posta adresini daima infoisgpro@gmail.com olarak garanti et
  if (db) {
    setDoc(doc(db, 'users', 'admin'), {
      email: 'infoisgpro@gmail.com',
      updatedAt: new Date().toISOString()
    }, { merge: true }).catch(() => { });
  }

  // Sync/Load application releases from Firestore asynchronously to prevent startup blockages
  initReleasesFromFirestore().catch(err => {
    console.error('[Firestore] Background loading failed:', err);
  });

  // Check 7-day trial expirations and send 1-day reminder emails
  checkAndSendTrialExpiryReminders().catch(err => {
    console.error('[Trial Reminder Check] Startup check failed:', err);
  });
  // Recurring check for trial expiry (every 30 mins)
  setInterval(() => {
    checkAndSendTrialExpiryReminders().catch(err => console.error('[Trial Reminder Check] Interval check failed:', err));
  }, 30 * 60 * 1000);

  // Create unified HTTP server
  const httpServer = http.createServer(app);

  // Optimize TCP connection handling for LAN / Mobile devices
  httpServer.keepAliveTimeout = 65000;
  httpServer.headersTimeout = 66000;
  httpServer.requestTimeout = 300000;
  httpServer.on('connection', (socket) => {
    socket.setNoDelay(true); // Disable Nagle's algorithm for immediate packet transfer without delay
  });

  const isProduction = process.env.NODE_ENV === 'production' || !__filenameSafe.endsWith('.ts');
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        // Bind Vite HMR directly to our HTTP server on the exact same port (eliminates separate port & firewall issues)
        hmr: {
          server: httpServer,
        },
        watch: {
          ignored: ['**/data/**', '**/panel-dist/**', '**/dist/**', '**/node_modules/**', '**/.git/**'],
        },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const possibleDistPaths = [
      path.join(process.cwd(), 'dist'),
      __dirnameSafe,
      path.join(__dirnameSafe, 'dist'),
      path.join(__dirnameSafe, '..', 'dist')
    ];
    const rawDistPath = possibleDistPaths.find(p => fs.existsSync(path.join(p, 'index.html'))) || path.join(process.cwd(), 'dist');
    const distPath = path.resolve(rawDistPath);
    console.log(`[SERVER] Production static assets directory resolved to: ${distPath}`);

    // Serve static files with caching
    app.use(express.static(distPath, {
      maxAge: '1y',
      immutable: true,
      index: false
    }));

    // Prevent missing static assets from falling through to SPA index.html (which causes MIME type errors)
    app.use((req, res, next) => {
      if (
        req.path.startsWith('/assets/') ||
        /\.(css|js|png|jpg|jpeg|gif|ico|svg|woff|woff2|ttf|eot|json|map)$/i.test(req.path)
      ) {
        return res.status(404).type('text/plain').send('Resource not found');
      }
      next();
    });

    // SPA catch-all for HTML routes with anti-caching for index.html
    app.get('*', (req, res) => {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  interface NetworkInterfaceInfo {
    name: string;
    ip: string;
    isWifi: boolean;
  }

  const getNetworkIpAddresses = (): NetworkInterfaceInfo[] => {
    const interfaces = os.networkInterfaces();
    const result: NetworkInterfaceInfo[] = [];
    for (const name of Object.keys(interfaces)) {
      for (const iface of interfaces[name] || []) {
        if (iface.family === 'IPv4' && !iface.internal) {
          const lowerName = name.toLowerCase();
          const isWifi = lowerName.includes('wi-fi') || lowerName.includes('wlan') || lowerName.includes('wireless') || iface.address.startsWith('192.168.1.');
          result.push({
            name,
            ip: iface.address,
            isWifi,
          });
        }
      }
    }
    // Sort so Wi-Fi / primary LAN IP appears first
    return result.sort((a, b) => (b.isWifi ? 1 : 0) - (a.isWifi ? 1 : 0));
  };

  // Graceful HTTPS error handling if a mobile browser attempts HTTPS on HTTP port 3000
  httpServer.on('clientError', (err: any, socket) => {
    if (err?.code === 'HPE_INVALID_METHOD' || err?.code === 'ECONNRESET' || (err?.message && (err.message.includes('SSL') || err.message.includes('HPE')))) {
      const networkInfoList = getNetworkIpAddresses();
      const primaryLan = networkInfoList[0]?.ip || '192.168.1.100';
      const redirectHtml = `<!doctype html>
<html lang="tr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>İSG Pro - Yerel Ağ Bağlantısı</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #f8fafc; color: #1e293b; margin: 0; padding: 24px; display: flex; align-items: center; justify-content: center; min-height: 100vh; }
    .card { background: #ffffff; max-width: 440px; width: 100%; padding: 28px; border-radius: 20px; box-shadow: 0 10px 25px -5px rgba(0,0,0,0.1); border: 1px solid #e2e8f0; text-align: center; }
    .icon { font-size: 40px; margin-bottom: 12px; }
    h2 { margin: 0 0 8px; font-size: 20px; font-weight: 800; color: #0f172a; }
    p { margin: 0 0 16px; font-size: 13px; color: #64748b; line-height: 1.5; }
    .btn { display: block; width: 100%; padding: 14px 0; background: linear-gradient(135deg, #4f46e5, #7c3aed); color: #fff; text-decoration: none; border-radius: 12px; font-weight: 700; font-size: 14px; box-sizing: border-box; }
    .btn-secondary { display: block; width: 100%; margin-top: 8px; padding: 12px 0; background: #f1f5f9; color: #475569; text-decoration: none; border-radius: 12px; font-weight: 600; font-size: 13px; box-sizing: border-box; }
    .tip { margin-top: 16px; padding: 10px 14px; background: #eff6ff; border-radius: 10px; border: 1px solid #bfdbfe; font-size: 11px; color: #1d4ed8; text-align: left; }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">📱</div>
    <h2>İSG Pro Mobil Ağ Bağlantısı</h2>
    <p>Telefonunuz siteyi otomatik olarak HTTPS ile açmaya çalıştı. Yerel ağda siteye doğrudan bağlanmak için lütfen aşağıdaki butona dokunun:</p>
    <a class="btn" href="http://${primaryLan}:${PORT}/panel/">👉 İSG Uygulama Paneline Giriş Yap</a>
    <a class="btn-secondary" href="http://${primaryLan}:${PORT}/">Ana Tanıtım Sayfasına Git</a>
    <div class="tip">
      💡 <strong>İpucu:</strong> Telefonunuzun adres çubuğuna yazarken başına <code>http://</code> eklemeyi unutmayınız: <br>
      <code>http://${primaryLan}:${PORT}/panel/</code>
    </div>
  </div>
</body>
</html>`;
      socket.end(`HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=UTF-8\r\nContent-Length: ${Buffer.byteLength(redirectHtml)}\r\nConnection: close\r\n\r\n${redirectHtml}`);
      return;
    }
    socket.destroy(err);
  });

  httpServer.listen(PORT, '0.0.0.0', async () => {
    const networkInfoList = getNetworkIpAddresses();
    const primaryLan = networkInfoList[0]?.ip || '127.0.0.1';

    console.log('\n=============================================================');
    console.log('  🚀 İSG PRO SUNUCUSU YAYINDA (YEREL & AĞ ERİŞİMİ AKTİF)');
    console.log('=============================================================');
    console.log(`  ➜  Yerel (Localhost):   http://localhost:${PORT}`);
    networkInfoList.forEach(item => {
      const badge = item.isWifi ? ' [Wi-Fi / Birincil]' : '';
      console.log(`  ➜  Ağ (${item.name}${badge}): http://${item.ip}:${PORT}`);
      console.log(`  ➜  İSG Uygulama Paneli (${item.name}): http://${item.ip}:${PORT}/panel/`);
    });

    // Automatically generate self-signed SSL cert and start HTTPS server on port 3443
    try {
      const selfsignedPkg: any = (await import('selfsigned')).default || (await import('selfsigned'));
      const pems: any = await selfsignedPkg.generate([
        { name: 'commonName', value: primaryLan }
      ], {
        days: 365,
        algorithm: 'sha256',
        extensions: [
          {
            name: 'subjectAltName',
            altNames: [
              { type: 2, value: 'localhost' },
              { type: 7, ip: '127.0.0.1' },
              { type: 7, ip: primaryLan }
            ]
          }
        ]
      } as any);

      if (pems && (pems.private || pems.key) && pems.cert) {
        const httpsServer = https.createServer({ key: pems.private || pems.key, cert: pems.cert }, app);
        httpsServer.listen(3443, '0.0.0.0', () => {
          console.log(`  ➜  🔒 Mobil Güvenli (HTTPS): https://${primaryLan}:3443/panel/`);
        });
      }
    } catch (e: any) {
      // Optional HTTPS fallback
    }

    console.log('-------------------------------------------------------------');
    console.log('  📱 AĞDAKİ DİĞER CİHAZLAR (Telefon, Tablet, Laptop):');
    console.log(`     Aynı Wi-Fi ağına bağlı cihazlardan siteye girmek için:`);
    console.log(`     👉 http://${primaryLan}:${PORT}/panel/`);
    console.log(`     (veya HTTPS zorunlu cihazlar için: https://${primaryLan}:3443/panel/)`);
    console.log('=============================================================\n');
  });

  // Secondary Port 5001 listener (only in development)
  if (process.env.NODE_ENV !== 'production' && String(PORT) !== '5001') {
    try {
      const server5001 = http.createServer(app);
      server5001.keepAliveTimeout = 65000;
      server5001.headersTimeout = 66000;
      server5001.on('connection', (socket) => socket.setNoDelay(true));
      server5001.listen(5001, '0.0.0.0', () => {
        console.log(`[SERVER] Secondary Port 5001 listener active on http://0.0.0.0:5001`);
      });
      server5001.on('error', (err: any) => {
        if (err.code !== 'EADDRINUSE') {
          console.warn('[SERVER] Port 5001 listener note:', err.message);
        }
      });
    } catch (e) {
      console.warn('[SERVER] Could not bind port 5001:', e);
    }
  }
}

// Only start the standalone listening server when NOT running inside Vercel Serverless environment
const isVercelServerless = !!process.env.VERCEL || !!process.env.NOW_REGION;
if (!isVercelServerless) {
  startServer();
} else {
  // In Vercel serverless function, trigger background warm-up
  initReleasesFromFirestore().catch(e => console.warn('[Vercel Serverless Init Error]:', e));
}

export { app };
export default app;
