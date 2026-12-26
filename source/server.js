/* Lilya Backstage — Cloudflare Worker
   Gerekli bağlamalar: D1 veritabanı "DB"
   Gizli değişkenler: APP_PASSWORD, TRENDYOL_SELLER_ID, TRENDYOL_API_KEY, TRENDYOL_API_SECRET
   Zamanlayıcı (Cron): "* * * * *"  → her dakika içinde 10 saniye arayla 6 eşitleme */

const APP_VERSION = '1.0.0';
const APP_BUILD = '__BUILD__';
const TY_BASE = 'https://apigw.trendyol.com/integration/';
let READY = false;
let PERF_LAST = null;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS products(key TEXT PRIMARY KEY, sku TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', barcode TEXT NOT NULL DEFAULT '', image TEXT NOT NULL DEFAULT '', channels TEXT NOT NULL DEFAULT '[]', qty INTEGER NOT NULL DEFAULT 0, cost REAL, min INTEGER NOT NULL DEFAULT 5, created_at TEXT, updated_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS products_barcode ON products(barcode)`,
  `CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY, channel TEXT, order_no TEXT, date TEXT, status TEXT, source TEXT, baseline INTEGER NOT NULL DEFAULT 0, lines TEXT NOT NULL DEFAULT '[]', version INTEGER NOT NULL DEFAULT 1, created_at TEXT, updated_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS orders_date ON orders(date)`,
  `CREATE INDEX IF NOT EXISTS orders_no_ch ON orders(order_no, channel)`, // iade/finans sorguları sipariş no ile arar (dizinsiz tüm tabloyu tarıyordu)
  `CREATE TABLE IF NOT EXISTS returns(id TEXT PRIMARY KEY, channel TEXT, order_no TEXT, order_id TEXT, line_key TEXT, pkey TEXT, sku TEXT, name TEXT, qty INTEGER, status TEXT, source TEXT, note TEXT, ext_status TEXT, created_at TEXT, decided_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS returns_created ON returns(created_at)`,
  `CREATE TABLE IF NOT EXISTS moves(id INTEGER PRIMARY KEY AUTOINCREMENT, t TEXT, pkey TEXT, sku TEXT, name TEXT, delta INTEGER, after INTEGER, type TEXT, channel TEXT, ref TEXT, note TEXT)`,
  `CREATE INDEX IF NOT EXISTS moves_pkey ON moves(pkey)`,
  `CREATE TABLE IF NOT EXISTS bundles(pkey TEXT NOT NULL, comp TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY(pkey, comp))`,
  `CREATE TABLE IF NOT EXISTS suppliers(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE COLLATE NOCASE, created_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS purchases(id INTEGER PRIMARY KEY AUTOINCREMENT, t TEXT, supplier_id INTEGER, supplier TEXT, doc_no TEXT, doc_date TEXT, items TEXT NOT NULL DEFAULT '[]', units INTEGER, total REAL, status TEXT NOT NULL DEFAULT 'active', reverted_at TEXT, note TEXT)`,
  `CREATE TABLE IF NOT EXISTS pt_payout(day TEXT PRIMARY KEY, sales REAL, ret REAL, net REAL, detailed INTEGER NOT NULL DEFAULT 0, at TEXT)`,
  `CREATE TABLE IF NOT EXISTS sr_rows(takip TEXT PRIMARY KEY, day TEXT, alici TEXT, fee REAL, cod REAL, collected INTEGER, coll_amt REAL, iade TEXT, durum TEXT, at TEXT)`,
  `CREATE TABLE IF NOT EXISTS sr_ko(id TEXT PRIMARY KEY, web TEXT, evrak TEXT, evrak_day TEXT, teslim_day TEXT, tahsilat_day TEXT, urun REAL, tasima REAL, kom REAL, erken REAL, alacak REAL, borc REAL, gec REAL, pay_day TEXT, pay_note TEXT, at TEXT)`, // Sürat eKargo → KÖ Raporları → Detay (ödeme dökümü); müşteri adı/adresi saklanmaz
  `CREATE INDEX IF NOT EXISTS sr_ko_web ON sr_ko(web)`,
  `CREATE TABLE IF NOT EXISTS sr_mov(id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT, kind TEXT, amount REAL, note TEXT, at TEXT, deleted INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS paytr_tx(k TEXT PRIMARY KEY, siparis_no TEXT, tip TEXT, tutar REAL, kesinti REAL, net REAL, oran REAL, tarih TEXT, odeme_tipi TEXT, at TEXT)`,
  `CREATE TABLE IF NOT EXISTS addr_ok(gid TEXT PRIMARY KEY, at TEXT)`,
  `CREATE TABLE IF NOT EXISTS pt_link(k TEXT PRIMARY KEY, no TEXT, kind TEXT, at TEXT)`,
  `CREATE TABLE IF NOT EXISTS sh_carrier(no TEXT PRIMARY KEY, carrier TEXT, info TEXT, at TEXT)`,
  `CREATE TABLE IF NOT EXISTS sr_online(no TEXT PRIMARY KEY, amount REAL, paid INTEGER NOT NULL DEFAULT 0, paid_at TEXT, at TEXT)`,
  `CREATE TABLE IF NOT EXISTS sr_cost(no TEXT PRIMARY KEY, tracking TEXT, cost REAL, desi REAL, cod_amount REAL, undelivered INTEGER, durum TEXT, teslim TEXT, at TEXT)`,
  `CREATE TABLE IF NOT EXISTS sh_ret(id INTEGER PRIMARY KEY AUTOINCREMENT, no TEXT NOT NULL, tracking TEXT, desi REAL, cost REAL, note TEXT, at TEXT, deleted INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS sh_pay(no TEXT PRIMARY KEY, gateway TEXT, cod INTEGER, card INTEGER, subtotal REAL, ship REAL, total REAL, at TEXT)`,
  `CREATE TABLE IF NOT EXISTS bk_ship(no TEXT PRIMARY KEY, bk_id TEXT, created TEXT, handler TEXT, status TEXT, fee REAL, cod INTEGER, cod_type TEXT, cod_amount REAL, cod_fee REAL, cod_status TEXT, at TEXT)`,
  `CREATE TABLE IF NOT EXISTS sup_mov(id INTEGER PRIMARY KEY AUTOINCREMENT, t TEXT, supplier TEXT NOT NULL COLLATE NOCASE, date TEXT, kind TEXT, amount REAL NOT NULL, note TEXT, deleted INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS sup_pay(id INTEGER PRIMARY KEY AUTOINCREMENT, t TEXT, supplier TEXT NOT NULL COLLATE NOCASE, date TEXT, amount REAL NOT NULL, method TEXT, note TEXT, deleted INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS sup_map(supplier TEXT NOT NULL, k TEXT NOT NULL, pkey TEXT NOT NULL, PRIMARY KEY(supplier, k))`,
  `CREATE TABLE IF NOT EXISTS out_lists(id INTEGER PRIMARY KEY AUTOINCREMENT, t TEXT, reason TEXT, note TEXT, markup REAL, disc REAL, items TEXT NOT NULL DEFAULT '[]', units INTEGER, total REAL, status TEXT NOT NULL DEFAULT 'active', reverted_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT)`,
  `CREATE TABLE IF NOT EXISTS guard(x INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS ty_set(id TEXT PRIMARY KEY, order_no TEXT, type TEXT, tx_ms INTEGER, due_ms INTEGER, net REAL, amt REAL, po TEXT, at TEXT)`,
  `CREATE TABLE IF NOT EXISTS ty_early_inv(id TEXT PRIMARY KEY, amount REAL, matched INTEGER, po TEXT, day TEXT, n INTEGER, at TEXT)`,
  `CREATE TABLE IF NOT EXISTS ty_po(id TEXT PRIMARY KEY, day TEXT, amount REAL, descr TEXT, at TEXT)`,
  `CREATE TABLE IF NOT EXISTS audit_pkg(pkg_id TEXT PRIMARY KEY, order_no TEXT, day TEXT, units INTEGER, revenue REAL, paid REAL, status TEXT, seen_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS audit_pkg_day ON audit_pkg(day)`,
  `CREATE TABLE IF NOT EXISTS pay_plan(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, cat TEXT, kind TEXT, day INTEGER, amount REAL, min_amt REAL, start_ym TEXT, n_total INTEGER, n_start INTEGER, note TEXT, active INTEGER DEFAULT 1, created_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS pay_inst(id INTEGER PRIMARY KEY AUTOINCREMENT, plan_id INTEGER, ym TEXT, due TEXT, label TEXT, amount REAL, min_amt REAL, paid REAL DEFAULT 0, ptype TEXT, paid_at TEXT, note TEXT, deleted INTEGER DEFAULT 0, UNIQUE(plan_id, ym))`,
  `CREATE TABLE IF NOT EXISTS fin_stop(id TEXT PRIMARY KEY, order_no TEXT, amount REAL, date TEXT)`,
  `CREATE TABLE IF NOT EXISTS order_fin(order_no TEXT PRIMARY KEY, revenue REAL, commission REAL, net REAL, cargo REAL, service REAL, updated_at TEXT)`,
  `INSERT OR IGNORE INTO settings(k,v) VALUES('rev','1'),('lock_sync','0'),('auto_accept','1'),('fee_cargo_ty','46.49'),('fee_cargo_t1','46.49'),('fee_cargo_t2','84.49'),('fee_cargo_t3','98.35'),('cargo_desi_mode','0'),('desi_table','[]'),('fee_service_ty','13.19'),('fee_cargo_sh','0'),('stopaj','1')`
];

/* ---------- küçük yardımcılar ---------- */
const iso = (ms) => new Date(ms ?? Date.now()).toISOString();
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });
const bad = (msg, status = 400) => json({ error: msg }, status);
function numOrNull(v) { if (v === null || v === undefined || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; }
function intOr(v, d) { const n = Number(v); return Number.isFinite(n) ? Math.round(n) : d; }
function skuKey(sku) {
  const s = String(sku ?? '').trim().toUpperCase();
  let o = 'p-';
  for (const c of s) o += /[A-Za-z0-9_\-.:@+]/.test(c) ? c : '~' + c.codePointAt(0).toString(16) + '~';
  return o.slice(0, 180);
}
function safeSeg(s) { let o = ''; for (const c of String(s)) o += /[A-Za-z0-9_\-.:@+]/.test(c) ? c : '~' + c.codePointAt(0).toString(16); return o.slice(0, 170) || 'x'; }
const orderId = (channel, no) => 'o-' + channel + '-' + safeSeg(String(no).trim());
const uid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

let COLD_MS = null;
// Set ürünler: set ilanı satılınca stok setin içindeki ürünlerden düşer (pkey → [[parça, adet]]); her isolate'te dakikada bir tazelenir
let BUNDLES = new Map(), BUNDLES_AT = 0;
async function loadBundles(env) { try { const { results } = await env.DB.prepare('SELECT pkey, comp, n FROM bundles').all(); const m = new Map(); for (const r of results) { if (!m.has(r.pkey)) m.set(r.pkey, []); m.get(r.pkey).push([r.comp, Number(r.n) || 1]); } BUNDLES = m; BUNDLES_AT = Date.now(); } catch (e) {} }
const MTO_QTY = 10; // stoksuz satış ürünlerinde kanallara gönderilen en az adet (stok yokken de satılabilsin)
const SET_QTY_SQL = (alias) => `COALESCE((SELECT MIN(cp.qty / b.n) FROM bundles b JOIN products cp ON cp.key=b.comp WHERE b.pkey=${alias}.key), ${alias}.qty)`;
async function init(env) {
  if (READY) { if (Date.now() - BUNDLES_AT > 60000) await loadBundles(env); return; }
  const ti0 = Date.now();
  try {
    // Kurulum/geçiş kontrolleri bu sürüm için bir kez yapıldıysa tek sorguyla geçilir
    let done = false;
    try { const r = await env.DB.prepare(`SELECT v FROM settings WHERE k='schema_build'`).first(); done = !!(r && r.v === APP_BUILD); } catch (e) {}
    if (!done) { await init0(env); await env.DB.prepare(`INSERT INTO settings(k,v) VALUES('schema_build',?1) ON CONFLICT(k) DO UPDATE SET v=excluded.v`).bind(APP_BUILD).run(); }
    READY = true; await loadBundles(env);
  } finally { COLD_MS = Date.now() - ti0; }
}
async function init0(env) {
  if (!env.DB) throw new Error('D1 veritabanı bağlanmamış (DB).');
  await env.DB.batch(SCHEMA.map(s => env.DB.prepare(s)));
  await env.DB.prepare(`INSERT OR IGNORE INTO settings(k,v) VALUES('started_at',?1)`).bind(iso()).run();
  await env.DB.prepare(`INSERT OR IGNORE INTO settings(k,v) VALUES('ticker_text','ŞEROOOOOOO İBAN AT')`).run(); // dönen yazı (bir kez; sonra ayardan değişir)
  try { await env.DB.prepare('ALTER TABLE sr_online ADD COLUMN kind TEXT').run(); } catch (e) { /* sütun zaten var */ }
  try { await env.DB.prepare('ALTER TABLE sr_rows ADD COLUMN cancelled INTEGER').run(); } catch (e) {} // hatalı / iptal edilen Sürat kaydı (cari ve listelerden çıkar)
  try { await env.DB.prepare(`UPDATE settings SET v='3.77' WHERE k='sr_sms_fee' AND v IN ('3.07','3,07')`).run(); } catch (e) {} // 21.10.2026: kapıda ödemeli SMS 3,77 TL
  try { await env.DB.prepare('ALTER TABLE products ADD COLUMN ty_qty INTEGER').run(); } catch (e) { /* sütun zaten var */ }
  let priceCol = false;
  try { await env.DB.prepare('ALTER TABLE products ADD COLUMN ty_price REAL').run(); priceCol = true; } catch (e) {}
  // Set ürünlerin kendi stoğu tutulmaz: set yapılmadan önce girilmiş adet sıfırlanır (hareket kaydıyla)
  try { const now = iso(); await env.DB.batch([
    env.DB.prepare(`INSERT INTO moves(t,pkey,sku,name,delta,after,type,channel,ref,note) SELECT ?1,key,sku,name,-qty,0,'count','manuel','','Set ürün: setin kendi stoğu sıfırlandı (stok içindeki ürünlerden hesaplanır)' FROM products WHERE qty<>0 AND key IN (SELECT pkey FROM bundles)`).bind(now),
    env.DB.prepare(`UPDATE products SET qty=0, updated_at=?1 WHERE qty<>0 AND key IN (SELECT pkey FROM bundles)`).bind(now)]); } catch (e) {}
  try { await env.DB.prepare('ALTER TABLE suppliers ADD COLUMN terms TEXT').run(); } catch (e) {}
  try { await env.DB.prepare('ALTER TABLE products ADD COLUMN cost_date TEXT').run(); } catch (e) {} // maliyetin geldiği fiş tarihi // cari ödeme şekli (vade)
  try { await env.DB.prepare('ALTER TABLE sh_pay ADD COLUMN tx TEXT').run(); } catch (e) {} // Shopify ödeme işlem kimlikleri (PayTR eşleşmesi)
  try { await env.DB.prepare('ALTER TABLE paytr_tx ADD COLUMN paid_day TEXT').run(); } catch (e) {} // PayTR parayı hangi gün yatırdı
  try { await env.DB.prepare('ALTER TABLE qna ADD COLUMN sent_draft TEXT').run(); } catch (e) {} // gönderilen cevabın yapay zekâ taslağı (düzeltmelerden öğrenmek için)
  try { await env.DB.prepare('ALTER TABLE qna ADD COLUMN draft_n INTEGER').run(); } catch (e) {}
  try { await env.DB.prepare('ALTER TABLE ty_set ADD COLUMN period INTEGER').run(); } catch (e) {} // Trendyol vade süresi (gün, kategoriye göre)
  try { await env.DB.prepare('ALTER TABLE suppliers ADD COLUMN manual INTEGER').run(); } catch (e) {}
  try { await env.DB.prepare('ALTER TABLE suppliers ADD COLUMN currency TEXT').run(); } catch (e) {}
  try { await env.DB.prepare('ALTER TABLE sup_mov ADD COLUMN items TEXT').run(); } catch (e) {} // iade faturası satırları (ürün, adet, birim, toplam)
  try { await env.DB.prepare('ALTER TABLE sup_mov ADD COLUMN src TEXT').run(); } catch (e) {} // 'xls' = Excel'den yüklendi (toplu silinebilir)
  try { await env.DB.prepare('ALTER TABLE sup_pay ADD COLUMN src TEXT').run(); } catch (e) {}
  try { await env.DB.prepare('ALTER TABLE sup_mov ADD COLUMN batch TEXT').run(); } catch (e) {} // hangi Excel yüklemesinden geldi (geri alma için)
  try { await env.DB.prepare('ALTER TABLE sup_pay ADD COLUMN batch TEXT').run(); } catch (e) {}
  try { await env.DB.prepare('CREATE TABLE IF NOT EXISTS cari_imp(batch TEXT PRIMARY KEY, at TEXT, file TEXT, n INTEGER, skipped INTEGER, undone_at TEXT)').run(); } catch (e) {} // döviz cari: USD / EUR (boş = TL) // elle açılan cari (hareketi olmasa da listede görünür)
  try { await env.DB.prepare('ALTER TABLE audit_pkg ADD COLUMN delivered TEXT').run(); } catch (e) {} // Trendyol paketinin teslim günü
  try { await env.DB.prepare('ALTER TABLE sr_cost ADD COLUMN planned TEXT').run(); } catch (e) {} // Sürat planlanan teslim tarihi
  try { await env.DB.prepare('ALTER TABLE sr_cost ADD COLUMN ret_real INTEGER').run(); } catch (e) {}
  try { await env.DB.prepare('ALTER TABLE sr_cost ADD COLUMN cost_all INTEGER').run(); } catch (e) {} // ücret Sürat servisinden (GonderilenKargoDetayi): kapıda ödeme bedeli dahil toplam // Sürat iade listesinden: iade kesin, ücret Sürat'ın kestiği (×1,5 yok)
  for (const c of ['live_durum TEXT', 'live_at TEXT', 'live_teslim TEXT']) { try { await env.DB.prepare('ALTER TABLE sr_ret ADD COLUMN ' + c).run(); } catch (e) {} } // Sürat iadesinin anlık durumu (sadece gösterim; stok ve kâr sadece Depoya ulaştı ile)
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS kb_orders(no TEXT PRIMARY KEY, src TEXT UNIQUE, at TEXT, data TEXT, tutar REAL, test INTEGER, cancelled_at TEXT, created_at TEXT)').run(); // Kristal Bardak siparişleri (kristalbardak.com)
  try { await env.DB.prepare('ALTER TABLE kb_orders ADD COLUMN kanal TEXT').run(); } catch (e) {} // Kristal Bardak satış kanalı: site / whatsapp (boş = henüz atanmadı)
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS sr_ret_in(takip TEXT PRIMARY KEY, no TEXT, at TEXT, lines TEXT, auto INTEGER)').run(); // Sürat iadesi depoya ulaştı: stoğa eklenen adetler
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS sr_ret(takip TEXT PRIMARY KEY, web TEXT, gonderen TEXT, il TEXT, fatura TEXT, teslim TEXT, durum TEXT, fee REAL, desi REAL, cod REAL, no TEXT, how TEXT, at TEXT)').run();
  // Kural değişti (13.11): iade kârı sadece depoya ulaşınca etkiler; önceki yüklemede işaretlenen ama depoya ulaşmamış iadelerin kâr işareti kalkar
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_retcargo_all1'`).first())) { try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_retcargo_all1','1')`), env.DB.prepare('DELETE FROM daily_stats'), setStmt(env, 'home_cache', '')]); } catch (e) {} } // iade siparişlerinde gidiş kargosu da iade kargosuna: kâr günleri yeniden hesaplanır
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_kb_off1'`).first())) { try { await kbOff(env); } catch (e) { try { await setSetting(env, 'kb_off_err', iso() + ' · ' + String(e.message || e).slice(0, 300)); } catch (e2) {} } } // 24.11.2026: Kristal Bardak Backstage'den kaldırıldı
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_fix1117'`).first())) { try { await fix1117(env); } catch (e) { try { await setSetting(env, 'fix1117_err', iso() + ' · ' + String(e.message || e).slice(0, 300)); } catch (e2) {} } }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_dup_track1'`).first())) { try { // 04.12.2026: aynı müşterinin 2. siparişine 1.'nin takip no'su bağlanmıştı (#3208 ← #3129)
    const D = (await env.DB.prepare(`SELECT s.ref, s.order_no, s.tracking FROM sr_ship s WHERE COALESCE(s.tracking,'') <> '' AND EXISTS (SELECT 1 FROM sr_ship t WHERE t.tracking = s.tracking AND t.gid <> s.gid AND t.at < s.at)`).all()).results;
    const st = [env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_dup_track1', ?1)`).bind(JSON.stringify(D.map(x => [x.order_no, x.tracking])).slice(0, 3000))];
    for (const x of D) { st.push(env.DB.prepare(`UPDATE sr_ship SET tracking=NULL, fulfilled_at=NULL, live_durum=NULL, live_yer=NULL, live_teslim=NULL, live_und=NULL, track_msg=?2 WHERE ref=?1`).bind(x.ref, 'Yanlış bağlanan takip no kaldırıldı (' + x.tracking + ', başka siparişin); doğrusu gelince Shopify düzeltilir'),
      env.DB.prepare(`DELETE FROM sr_cost WHERE no=?1 AND tracking=?2`).bind(String(x.order_no || '').replace(/^#|^KB/g, ''), x.tracking)); }
    st.push(REV(env)); await env.DB.batch(st); } catch (e) { try { await setSetting(env, 'dup_track_err', iso() + ' · ' + String(e.message || e).slice(0, 200)); } catch (e2) {} } }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_retloss1'`).first())) { try { // 01.12.2026: iade zararı = gidiş + iade fark; depoya ulaşan her iade kârda işaretli olsun
    await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_retloss1','1')`),
      env.DB.prepare(`INSERT INTO sr_cost(no, tracking, cost, desi, cod_amount, undelivered, durum, teslim, at, ret_real) SELECT r.no, r.takip, CASE WHEN r.fee > 0 THEN r.fee END, r.desi, COALESCE(r.cod,0), 1, substr('İade · ' || COALESCE(r.durum,''),1,80), r.teslim, ?1, 1 FROM sr_ret r JOIN sr_ret_in i ON i.takip = r.takip WHERE r.no IS NOT NULL AND true
        ON CONFLICT(no) DO UPDATE SET undelivered=1, ret_real=1`).bind(iso()),
      setStmt(env, 'gkd_cursor', '2026-10-17'), /* Sürat gidiş ücretleri baştan yeniden çekilir (iade işaretinin sildiği ücretler geri gelir) */
      env.DB.prepare(`DELETE FROM daily_stats WHERE day >= '2026-10-17'`), setStmt(env, 'home_cache', '')]); } catch (e) { try { await setSetting(env, 'retloss_err', iso() + ' · ' + String(e.message || e).slice(0, 200)); } catch (e2) {} } }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_srret_profit1'`).first())) { try {
    await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_srret_profit1','1')`),
      env.DB.prepare(`UPDATE sr_cost SET undelivered=0, ret_real=NULL, cost=NULL, durum=NULL WHERE ret_real=1 AND no IN (SELECT no FROM sr_ret r WHERE no IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sr_ret_in i WHERE i.takip = r.takip))`),
      env.DB.prepare(`DELETE FROM daily_stats WHERE day >= '2026-10-17'`), setStmt(env, 'home_cache', '')]); } catch (e) {} }
  try { await env.DB.prepare('ALTER TABLE sh_pay ADD COLUMN delivered TEXT').run(); } catch (e) {} // Shopify gönderisinin teslim günü
  try { await env.DB.prepare('ALTER TABLE bk_ship ADD COLUMN delivered TEXT').run(); } catch (e) {} // Basit Kargo teslim günü
  for (const c of ['stocked_at TEXT', 'cari_at TEXT']) { try { await env.DB.prepare('ALTER TABLE purchases ADD COLUMN ' + c).run(); } catch (e) {} }
  try { await env.DB.prepare('ALTER TABLE products ADD COLUMN mto INTEGER').run(); } catch (e) {} // stoksuz satış (sipariş üzerine)
  try { await env.DB.prepare('ALTER TABLE products ADD COLUMN set_no INTEGER').run(); } catch (e) {}
  try { await env.DB.prepare('ALTER TABLE products ADD COLUMN hide_out INTEGER').run(); } catch (e) {} // Tükenen listesinden gizlenen ürün
  try { await env.DB.prepare('ALTER TABLE products ADD COLUMN lbl_closed INTEGER').run(); } catch (e) {} // set ürün: kargo etiketinde içi açılmaz (ör. Hediye)
  try { await env.DB.prepare(`CREATE TRIGGER IF NOT EXISTS hide_out_clear AFTER UPDATE OF qty ON products WHEN NEW.qty > 0 AND NEW.hide_out IS NOT NULL BEGIN UPDATE products SET hide_out=NULL WHERE key=NEW.key; END`).run(); } catch (e) {} // stok gelince gizlilik kalkar // "Set mi?" sorusuna Hayır denen ürün (bir daha sorulmaz)
  try { await env.DB.prepare('CREATE TABLE IF NOT EXISTS desi_pkg(pkg TEXT PRIMARY KEY, comp TEXT, desi REAL, day TEXT)').run(); } catch (e) {} // Trendyol paketlerinin içeriği ve Trendyol'un verdiği desi (tahmin için)
  for (const c of ['ty_comm REAL', 'ty_vat REAL', 'desi REAL', 'desi_m REAL', 'same_day INTEGER', 'ty_passive INTEGER']) { try { await env.DB.prepare('ALTER TABLE products ADD COLUMN ' + c).run(); } catch (e) {} }
  if (priceCol && await env.DB.prepare(`SELECT 1 FROM settings WHERE k='ty_prod_done' AND v<>''`).first()) await env.DB.batch([setStmt(env, 'ty_prod_page', 0), setStmt(env, 'ty_prod_done', '1970-01-01T00:00:00.000Z')]);
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_tydate'`).first())) {
    const sh = await env.DB.prepare(`SELECT v FROM settings WHERE k='ty_shift'`).first();
    const already = sh && Number(sh.v) >= 3 * 3600000;
    try {
      await env.DB.batch([
        env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_tydate','1')`),
        ...(already ? [] : [env.DB.prepare(`UPDATE orders SET date=strftime('%Y-%m-%dT%H:%M:%fZ', date, '-3 hours') WHERE channel='trendyol' AND date IS NOT NULL AND date<>''`)]),
        REV(env)]);
    } catch (e) { /* başka bir kopya zaten çalıştırdı */ }
  }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_tydate_fix'`).first())) {
    try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_tydate_fix','1')`), setStmt(env, 'fin_backfill_day', '13')]); } catch (e) {}
  }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_rescan2'`).first())) {
    try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_rescan2','1')`), setStmt(env, 'fin_backfill_day', '13')]); } catch (e) {}
  }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_audit1'`).first())) {
    try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_audit1','1')`), setStmt(env, 'fin_backfill_day', '13'), setStmt(env, 'audit_state', 'running'), setStmt(env, 'audit_started', iso())]); } catch (e) {}
  }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_gross1'`).first())) {
    try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_gross1','1')`), setStmt(env, 'fin_backfill_day', '13'), setStmt(env, 'audit_state', 'running'), setStmt(env, 'audit_started', iso())]); } catch (e) {}
  }
  try { await env.DB.prepare('ALTER TABLE order_fin ADD COLUMN ret_cargo REAL').run(); } catch (e) {}
  try { await env.DB.prepare('ALTER TABLE order_fin ADD COLUMN ret_desi REAL').run(); } catch (e) {}
  try { await env.DB.prepare('ALTER TABLE returns ADD COLUMN ext_at TEXT').run(); } catch (e) {}
  // Kargo faturaları bir kez baştan okunur (önceki okumalar yarıda kalmış olabilir); tutarlar sıfırlanıp yeniden yazılır, çift sayılmaz
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_cargo_reread5'`).first())) { try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_cargo_reread5','1')`), env.DB.prepare('UPDATE order_fin SET cargo=NULL, ret_cargo=NULL'), setStmt(env, 'cargo_inv_done', '[]'), setStmt(env, 'fin_at', '')]); } catch (e) {} }
  // Paketleme maliyeti eklendi: kayıtlı günler yeniden hesaplansın
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_pack1'`).first())) { try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_pack1','1')`), env.DB.prepare('DELETE FROM daily_stats'), env.DB.prepare('DELETE FROM product_daily'), setStmt(env, 'home_cache', '')]); } catch (e) {} }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_passive1'`).first())) { try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_passive1','1')`), setStmt(env, 'ty_prod_page', 0), setStmt(env, 'ty_prod_done', '1970-01-01T00:00:00.000Z')]); } catch (e) {} }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_ordslice1'`).first())) { try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_ordslice1','1')`), setStmt(env, 'ty_orders_exact', '')]); } catch (e) {} }
  for (const c of ['auto_at TEXT', 'desi REAL', 'chk_at TEXT', 'claim_id TEXT', 'item_id TEXT', 'customer TEXT', 'amount REAL', 'reason TEXT', 'cnote TEXT', 'cargo TEXT', 'cargo_link TEXT', 'kept INTEGER', 'inspect TEXT', 'insp_ok INTEGER', 'insp_at TEXT', 'cargo_no TEXT']) { try { await env.DB.prepare('ALTER TABLE returns ADD COLUMN ' + c).run(); } catch (e) {} }
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS order_cust(order_no TEXT PRIMARY KEY, channel TEXT, data TEXT, updated_at TEXT)').run();
  // Lilya ürün kodu: her ürünün uygulama içi kodu (LH-0001); kanal ilanları (Trendyol barkodu, Shopify varyantı) bu ürüne bağlanır
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS listings(channel TEXT, ext TEXT, pkey TEXT, orig_pkey TEXT, factor INTEGER DEFAULT 1, sku TEXT, barcode TEXT, name TEXT, image TEXT, ext_qty INTEGER, passive INTEGER, updated_at TEXT, PRIMARY KEY(channel, ext))').run();
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS listings_pkey ON listings(pkey)').run();
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS match_skip(a TEXT, b TEXT, PRIMARY KEY(a, b))').run();
  try { await env.DB.prepare('ALTER TABLE products ADD COLUMN merged_at TEXT').run(); } catch (e) {} // birleştirme saati (geri almak için)
  // Shopify siparişlerinde henüz kargolanmamış adetler (varyant → adet); sayımda raftaki ama satılmış ürünü ayırmak için
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS sh_unf(order_no TEXT PRIMARY KEY, data TEXT, updated_at TEXT)').run();
  // Shopify adres düzeltmeleri: eski / yeni adres saklanır (geri alma için)
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS sh_addr_log(id INTEGER PRIMARY KEY AUTOINCREMENT, gid TEXT, order_no TEXT, before TEXT, after TEXT, at TEXT)').run();
  // Sürat Kargo gönderileri: kendi barkodumuz (OzelKargoTakipNo) ve Sürat'a bildirilen adres
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS bs_ship(id INTEGER PRIMARY KEY, ref TEXT, tracking TEXT, adet INTEGER, desi REAL, addr TEXT, lines TEXT, msg TEXT, at TEXT, site TEXT)').run(); // Beş Site gönderileri (takip WordPress eklentisinde; Backstage Sürat takibine girmez)
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS sr_ship(ref TEXT PRIMARY KEY, gid TEXT, order_no TEXT, adet INTEGER, desi REAL, addr TEXT, lines TEXT, msg TEXT, at TEXT)').run();
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS sr_ship_gid ON sr_ship(gid)').run();
  for (const c of ['tracking TEXT', 'track_at TEXT', 'track_msg TEXT', 'fulfilled_at TEXT', 'fulfill_err TEXT', 'exported_at TEXT', 'mode TEXT', 'acct TEXT', 'printed_at TEXT', 'live_durum TEXT', 'live_yer TEXT', 'live_at TEXT', 'live_teslim TEXT', 'live_und INTEGER']) { try { await env.DB.prepare('ALTER TABLE sr_ship ADD COLUMN ' + c).run(); } catch (e) {} }
  try { await env.DB.prepare('ALTER TABLE products ADD COLUMN buy_url TEXT').run(); } catch (e) {} // tedarikçi sitesindeki ürün sayfası (Alınacaklar'da 🔗)
  for (const c of ['code TEXT', 'merged_into TEXT', 'name_manual INTEGER']) { try { await env.DB.prepare('ALTER TABLE products ADD COLUMN ' + c).run(); } catch (e) {} }
  try { await env.DB.prepare('ALTER TABLE listings ADD COLUMN inv_item TEXT').run(); } catch (e) {}
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_costreset1'`).first())) {
    // Kullanıcı isteği (19.10.2026): bütün ürün maliyetleri silinir, fişlerle baştan girilecek (sessiz yedek settings'te kalır)
    try { const { results } = await env.DB.prepare('SELECT key, cost FROM products WHERE cost IS NOT NULL').all(), at = iso();
      await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_costreset1','1')`), setStmt(env, 'cost_backup_mig1', JSON.stringify({ at, rows: results.map(r => [r.key, r.cost]) })),
        env.DB.prepare('UPDATE products SET cost=NULL, cost_date=NULL, updated_at=?1 WHERE cost IS NOT NULL').bind(at), REV(env)]); } catch (e) {}
  }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_typer1'`).first())) { try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_typer1','1')`), setStmt(env, 'ty_settle_cur', '')]); } catch (e) {} } // vade süresini okumak için ekstre baştan
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_early_off'`).first())) { try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_early_off','1')`), env.DB.prepare('DROP TABLE IF EXISTS ty_early'), env.DB.prepare(`DELETE FROM daily_stats WHERE day >= '2026-10-01'`), setStmt(env, 'home_cache', ''), setStmt(env, 'ty_early_sig', '')]); } catch (e) {} }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_dlv1'`).first())) { try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_dlv1','1')`), setStmt(env, 'sh_pay_done', ''), setStmt(env, 'sh_pay_after', ''), setStmt(env, 'bk_sync_at', '')]); } catch (e) {} }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_ptdet2'`).first())) { try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_ptdet2','1')`), env.DB.prepare('UPDATE pt_payout SET detailed=0')]); } catch (e) {} }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_shtx1'`).first())) { try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_shtx1','1')`), setStmt(env, 'sh_pay_done', ''), setStmt(env, 'sh_pay_after', '')]); } catch (e) {} }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_shpack2'`).first())) {
    // Shopify kuralları ve ayrı paketleme ücreti (sipariş başı 4 TL + ürün başı 1 TL): kayıtlı rapor günleri yeniden hesaplanır
    try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_shpack2','1')`), setStmt(env, 'fee_sh_comm', '3'), env.DB.prepare('DELETE FROM daily_stats'), env.DB.prepare('DELETE FROM product_daily'), setStmt(env, 'stats_first', ''), setStmt(env, 'stats_cursor', ''), setStmt(env, 'home_cache', ''), REV(env)]); } catch (e) {}
  }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_rs1'`).first())) {
    // Kullanıcı isteği (20.10.2026): raporlar 1 Ekim 2026'dan başlar, Eylül verileri hesaba girmez (silinmez)
    try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_rs1','1')`), setStmt(env, 'report_start', '2026-10-01'), env.DB.prepare('DELETE FROM daily_stats'), env.DB.prepare('DELETE FROM product_daily'), setStmt(env, 'stats_first', ''), setStmt(env, 'stats_cursor', ''), setStmt(env, 'home_cache', ''), REV(env)]); } catch (e) {}
  }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_outcari1'`).first())) { // eski barkodla çıkış hareketlerine cari adı (çıkış listesinin notundan)
    try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_outcari1','1')`), env.DB.prepare(`UPDATE moves SET note = note || ' · Cari: ' || (SELECT trim(substr(l.note, instr(l.note, 'Cari: ') + 6)) FROM out_lists l WHERE 'out:' || l.id = moves.ref) WHERE ref LIKE 'out:%' AND COALESCE(note,'') NOT LIKE '%Cari: %' AND EXISTS (SELECT 1 FROM out_lists l WHERE 'out:' || l.id = moves.ref AND instr(COALESCE(l.note,''), 'Cari: ') > 0)`)]); } catch (e) {}
  }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_fail1'`).first())) { // kargo adı gizli (***) teslim edilemeyenler %0: günler yeniden hesaplansın
    try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_fail1','1')`), env.DB.prepare('DELETE FROM daily_stats'), env.DB.prepare('DELETE FROM product_daily'), setStmt(env, 'home_cache', '')]); } catch (e) {}
  }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_desi_dlv1'`).first())) { try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_desi_dlv1','1')`), env.DB.prepare('DELETE FROM desi_pkg'), setStmt(env, 'desi_cur', ''), env.DB.prepare('DELETE FROM daily_stats'), env.DB.prepare('DELETE FROM product_daily'), setStmt(env, 'home_cache', ''), REV(env)]); } catch (e) {} } /* desi geçmişi yeniden öğrenilir: yalnız kargoya verilmiş paketler, 0 desiler dahil */
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_waste1'`).first())) { try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_waste1','1')`), env.DB.prepare('DELETE FROM daily_stats'), env.DB.prepare('DELETE FROM product_daily'), setStmt(env, 'home_cache', '')]); } catch (e) {} } // kusurlu/ziyan gideri geçmiş günlere de yansısın
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_tazmin1'`).first())) { // Tazmin iadeleri: müşteride kaldı say, yanlışlıkla eklenen stoğu bir kez geri al
    try { await env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_tazmin1','1')`).run(); const { results: T } = await env.DB.prepare(`SELECT id, order_no, pkey, qty, status FROM returns WHERE (reason LIKE '%azmin%' OR note LIKE '%azmin%') AND COALESCE(kept,0) <> 1`).all(); const st = [];
      for (const ex of T) { st.push(env.DB.prepare(`UPDATE returns SET kept=1, status='accepted' WHERE id=?1`).bind(ex.id));
        if (ex.status === 'accepted') { const mv = await env.DB.prepare(`SELECT COALESCE(SUM(delta),0) n FROM moves WHERE ref=?1 AND pkey=?2 AND (type='ret' OR note LIKE 'Ürün müşteride kaldı%' OR note LIKE 'Tazmin%')`).bind(ex.order_no, ex.pkey).first(); const added = Number(mv && mv.n) || 0;
          if (added > 0) st.push(...changeQty(env, ex.pkey, -Math.min(added, ex.qty || 1), { type: 'adjust', channel: 'trendyol', ref: ex.order_no, note: 'Tazmin iadesi, ürün gelmedi; yanlışlıkla eklenen stok geri alındı' })); } }
      if (st.length) { st.push(env.DB.prepare('DELETE FROM daily_stats'), env.DB.prepare('DELETE FROM product_daily'), setStmt(env, 'home_cache', ''), REV(env)); for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90)); } } catch (e) {} }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_intl1'`).first())) { // yurtdışı bayrağı için son 60 gün yeniden taransın
    try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_intl1','1')`), env.DB.prepare(`INSERT OR IGNORE INTO settings(k,v) VALUES('mig_svc1','1')`), env.DB.prepare(`DELETE FROM settings WHERE k IN ('desi_ref_pos','desi_ref_pass','desi_ref_n','desi_ref_wait','late_stat')`), env.DB.prepare('DELETE FROM daily_stats'), env.DB.prepare('DELETE FROM product_daily'), setStmt(env, 'home_cache', '')]); } catch (e) {} }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_svc1'`).first())) { // hizmet bedeli: kargoya veriliş günü + Bugün Kargoda etiketi için son 60 gün baştan taransın
    try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_svc1','1')`), env.DB.prepare(`DELETE FROM settings WHERE k IN ('desi_ref_pos','desi_ref_pass','desi_ref_n','desi_ref_wait','late_stat')`), env.DB.prepare('DELETE FROM daily_stats'), env.DB.prepare('DELETE FROM product_daily'), setStmt(env, 'home_cache', '')]); } catch (e) {} }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_late1'`).first())) { // geç kargolanma (Tablo 2) + 10 desi kuralı: son 60 gün baştan taransın, günler yeniden hesaplansın
    try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_late1','1')`), env.DB.prepare(`DELETE FROM settings WHERE k IN ('desi_ref_pos','desi_ref_pass','desi_ref_n','desi_ref_wait','late_stat')`), env.DB.prepare('DELETE FROM daily_stats'), env.DB.prepare('DELETE FROM product_daily'), setStmt(env, 'home_cache', '')]); } catch (e) {}
  }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_desi4'`).first())) { // 0 desi: son 60 gün baştan taransın
    try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_desi4','1')`), env.DB.prepare(`DELETE FROM settings WHERE k IN ('desi_ref_pos','desi_ref_pass','desi_ref_n','desi_ref_wait')`)]); } catch (e) {}
  }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_desi3'`).first())) { // desi tahmini düzeltildi (tek adetli 1 desi paketleri çarpılmaz): günler yeniden hesaplansın
    try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_desi3','1')`), env.DB.prepare('DELETE FROM daily_stats'), env.DB.prepare('DELETE FROM product_daily'), setStmt(env, 'home_cache', '')]); } catch (e) {}
  }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_desi2'`).first())) { // yeni desi tahmini: geçmiş günler yeniden hesaplansın
    try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_desi2','1')`), env.DB.prepare(`DELETE FROM settings WHERE k='desi_cur'`), env.DB.prepare('DELETE FROM daily_stats'), env.DB.prepare('DELETE FROM product_daily'), setStmt(env, 'home_cache', '')]); } catch (e) {}
  }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_missing1'`).first())) {
    try { const { results } = await env.DB.prepare(`SELECT * FROM returns WHERE kept=1 AND status='accepted'`).all();
      const st = [env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_missing1','1')`)];
      for (const r of results) if (isMissing(r.reason, r.cnote, r.note)) st.push(env.DB.prepare('UPDATE returns SET kept=0 WHERE id=?1').bind(r.id), ...changeQty(env, r.pkey, Number(r.qty) || 1, { type: 'ret', channel: r.channel, ref: r.order_no, note: 'Eksik gönderilmiş: ürün depoda kalmıştı, stoğa eklendi (düzeltme)' }));
      st.push(env.DB.prepare('DELETE FROM daily_stats'), REV(env)); await env.DB.batch(st); } catch (e) {}
  }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_listing1'`).first())) {
    try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_listing1','1')`),
      env.DB.prepare(`INSERT OR IGNORE INTO listings(channel,ext,pkey,orig_pkey,factor,sku,barcode,name,image,ext_qty,passive,updated_at) SELECT 'trendyol', barcode, key, key, 1, sku, barcode, name, image, ty_qty, ty_passive, ?1 FROM products WHERE barcode<>'' AND EXISTS(SELECT 1 FROM json_each(products.channels) WHERE value='trendyol') ORDER BY created_at`).bind(iso()),
      env.DB.prepare(`UPDATE products SET code = t.c FROM (SELECT key, 'LH-' || printf('%04d', ROW_NUMBER() OVER (ORDER BY created_at, key)) c FROM products) t WHERE products.key = t.key AND products.code IS NULL`),
      env.DB.prepare(`UPDATE settings SET v='' WHERE k='sh_prod'`), REV(env)]); } catch (e) {}
  }
  try { await env.DB.prepare('ALTER TABLE order_cust ADD COLUMN sname TEXT').run(); } catch (e) {}
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS product_info(main_id TEXT PRIMARY KEY, title TEXT, descr TEXT, attrs TEXT, image TEXT, updated_at TEXT, note TEXT)').run();
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS qna(id TEXT PRIMARY KEY, main_id TEXT, product_name TEXT, image TEXT, web_url TEXT, text TEXT, created_at TEXT, status TEXT, answer TEXT, answered_at TEXT, draft TEXT, draft_flag INTEGER, draft_at TEXT, draft_err TEXT, updated_at TEXT)').run();
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_pinfo1'`).first())) { try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_pinfo1','1')`), setStmt(env, 'ty_prod_page', 0), setStmt(env, 'ty_prod_done', '1970-01-01T00:00:00.000Z')]); } catch (e) {} }
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS daily_stats(day TEXT PRIMARY KEY, data TEXT, computed_at TEXT)').run();
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS product_daily(day TEXT, pkey TEXT, sku TEXT, name TEXT, units INTEGER, ret_units INTEGER, revenue REAL, profit REAL, PRIMARY KEY(day, pkey))').run();
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_orders_date ON orders(date)').run();
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS expenses(id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT, name TEXT, amount REAL, created_at TEXT)').run();
  try { await env.DB.prepare("ALTER TABLE expenses ADD COLUMN kind TEXT NOT NULL DEFAULT 'gider'").run(); } catch (e) {}
  try { await env.DB.prepare('ALTER TABLE expenses ADD COLUMN brand TEXT').run(); } catch (e) {} // 'kb' = Kristal Bardak, boş = Lilya Home
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS label_printed(pkg_id TEXT PRIMARY KEY, order_no TEXT, printed_at TEXT)').run();
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS recurring(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, amount REAL, kind TEXT, start_day TEXT, end_day TEXT, created_at TEXT)').run();
  try { await env.DB.prepare('ALTER TABLE recurring ADD COLUMN brand TEXT').run(); } catch (e) {}
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS wa_creds(id TEXT PRIMARY KEY, jwk TEXT, counter INTEGER, created_at TEXT, used_at TEXT, label TEXT)').run();
  try { await env.DB.prepare('ALTER TABLE wa_creds ADD COLUMN uid INTEGER').run(); } catch (e) {} // Face ID kaydının sahibi (kullanıcı)
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE NOT NULL, hash TEXT, salt TEXT, role TEXT NOT NULL DEFAULT \'depo\', active INTEGER NOT NULL DEFAULT 1, ver INTEGER NOT NULL DEFAULT 1, created_at TEXT, last_at TEXT)').run(); // kullanıcılar: admin / depo / izle
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS ad_spend(day TEXT, channel TEXT, amount REAL, source TEXT, updated_at TEXT, PRIMARY KEY(day, channel))').run();
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS fin_misc(id TEXT PRIMARY KEY, order_no TEXT, date TEXT, type TEXT, amount REAL, descr TEXT)').run();
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_misc1'`).first())) {
    // Kesinti faturalarının hepsi (ceza vb.) okunsun diye 15 günlük pencere yeniden taranır
    try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_misc1','1')`), env.DB.prepare('UPDATE order_fin SET cargo=NULL, ret_cargo=NULL'), setStmt(env, 'cargo_inv_done', '[]'), setStmt(env, 'fin_at', '')]); } catch (e) {}
  }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_retcargo1'`).first())) {
    // Kargo faturaları gidiş / iade olarak ayrı okunsun diye baştan okunur (Trendyol 15 günlük pencere: Ekim'in tamamı)
    try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_retcargo1','1')`), env.DB.prepare('UPDATE order_fin SET cargo=NULL, ret_cargo=NULL'), setStmt(env, 'cargo_inv_done', '[]'), setStmt(env, 'fin_at', ''), REV(env)]); } catch (e) {}
  }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_fintype1'`).first())) {
    try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_fintype1','1')`), env.DB.prepare('UPDATE order_fin SET cargo=NULL, ret_cargo=NULL'), setStmt(env, 'cargo_inv_done', '[]'), setStmt(env, 'fin_at', '')]); } catch (e) {}
  }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_und1'`).first())) {
    try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_und1','1')`), setStmt(env, 'fin_backfill_day', '13')]); } catch (e) {}
  }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_cust1'`).first())) {
    // Eski siparişlerin alıcı/fatura bilgileri için son 13 gün yeniden taranır
    try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_cust1','1')`), setStmt(env, 'fin_backfill_day', '13')]); } catch (e) {}
  }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_svc1'`).first())) {
    try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_svc1','1')`), setStmt(env, 'fin_at', '')]); } catch (e) {}
  }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_barem2'`).first())) {
    // Trendyol kargo faturasındaki gerçek barem tutarları: 46,49 / 84,49 (KDV dahil)
    try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_barem2','1')`), env.DB.prepare(`UPDATE settings SET v='46.49' WHERE k IN ('fee_cargo_t1','fee_cargo_ty') AND v IN ('46.48','46.5')`), env.DB.prepare(`UPDATE settings SET v='84.49' WHERE k='fee_cargo_t2' AND v IN ('84.50','84.5')`), REV(env)]); } catch (e) {}
  }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_carrier'`).first())) await env.DB.batch([setStmt(env, 'desi_tables', JSON.stringify(DEFAULT_DESI_TABLES)), setStmt(env, 'cargo_desi_mode', '1'), setStmt(env, 'mig_carrier', '1')]);
  // Shopify ilanları pasif sayılmaz (kısa süre taslaklar pasif işaretlenmişti)
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_shtok2'`).first())) { try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_shtok2','1')`), setStmt(env, 'sh_token', ''), setStmt(env, 'sh_token_exp', '0'), setStmt(env, 'run_shp_at', '0')]); } catch (e) {} }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_follow1'`).first())) { try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_follow1','1')`), followMergedStmt(env), followMergedStmt(env), REV(env)]); } catch (e) {} }
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_shpass0'`).first())) { try { await env.DB.batch([env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_shpass0','1')`), env.DB.prepare(`UPDATE listings SET passive=0 WHERE channel='shopify'`), REV(env)]); } catch (e) {} }
  // Lilya kodları yeniden: listede görünen ürünler A→Z sırasıyla LH-0001'den boşluksuz; gizliler (birleştirilmiş / pasif) sonra
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_code3'`).first())) {
    try {
      await env.DB.prepare(`INSERT OR IGNORE INTO settings(k,v) VALUES('mig_code2','1')`).run();
      const { results } = await env.DB.prepare(`SELECT key, name, CASE WHEN merged_into IS NULL AND (CASE WHEN EXISTS(SELECT 1 FROM listings l WHERE l.pkey=p.key) THEN EXISTS(SELECT 1 FROM listings l WHERE l.pkey=p.key AND COALESCE(l.passive,0)=0) ELSE NOT (p.ty_passive=1 AND p.channels='["trendyol"]') END) THEN 1 ELSE 0 END vis FROM products p`).all();
      results.sort((a, b) => (b.vis - a.vis) || String(a.name || '').localeCompare(String(b.name || ''), 'tr') || String(a.key).localeCompare(String(b.key)));
      const st = [env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_code3','1')`), env.DB.prepare(`UPDATE products SET code=NULL`)];
      results.forEach((r, i) => st.push(env.DB.prepare('UPDATE products SET code=?2 WHERE key=?1').bind(r.key, 'LH-' + String(i + 1).padStart(4, '0'))));
      st.push(REV(env));
      for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
    } catch (e) {}
  }
  READY = true;
}
/* ---------- Kristal Bardak: kâr Backstage'de hesaplanır (veri Kristal Bardak veritabanında: KDB) ----------
   Model Kristal Panel'deki ile birebir (o da Backstage modelinin kopyası): kâr sipariş gününe yazılır, iptal sayılmaz;
   iade depoya ulaşınca satış ve ürün 0, gidiş + iade fark kargosu zarar; paketleme kalır. Reklam, giderler, sabit giderler ve kırık ziyanı günün toplamından düşer. */
const KP_SET = { price_1: 500, price_2: 800, price_6: 1500, price_e1: 600, price_e2: 1000, price_e6: 2000, glass_cost: 125, pack_cost: 2, pack_order: 4, cargo_base: 102, post_tax_pct: 2.35, glasses_per_parcel: 12, cod_base: 30, cod_threshold: 1000, cod_step: 100, cod_step_fee: 1.5, return_pct: 50, low_stock: 20 };
const KP_FREE = { kirik: 'Kırık', eksik: 'Eksik' }, kpFree = (o) => !!(o && KP_FREE[o.free_reason]);
const kpR2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const kpAdd = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const kpToday = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
const kpG = (o) => ((o.qty_elmas || 0) + (o.qty_kristal || 0)) || ((o.pack_1 || 0) + 2 * (o.pack_2 || 0) + 6 * (o.pack_6 || 0));
const kpFark = (d) => (d <= 5 ? 53.74 : d <= 10 ? 75.23 : d <= 15 ? 87.5 : 100);
const kpDesi = (o) => (o.sr_desi > 0 ? o.sr_desi : Math.ceil(kpG(o) * 5 / 3));
const kpTariff = (d, s) => kpR2((d <= 5 ? s.cargo_base : d <= 10 ? 144 : d <= 15 ? 168 : 192) * (1 + s.post_tax_pct / 100));
const kpCod = (amount, s) => { const over = Math.max(0, amount - s.cod_threshold); return kpR2((s.cod_base + Math.ceil(over / Math.max(1, s.cod_step)) * s.cod_step_fee) * (1 + s.post_tax_pct / 100)); };
function kpEcon(o, s) {
  if (!o || o.status === 'iptal') return null;
  const g = kpG(o), real = o.sr_fee > 0, go = real ? kpR2(o.sr_fee) : kpR2(kpTariff(kpDesi(o), s) + (kpFree(o) ? 0 : kpCod(o.amount_tl, s)));
  const e = { g, real, free: kpFree(o), sale: 0, product: 0, pack: kpR2(s.pack_order + g * s.pack_cost), cargo: 0, ret: 0 };
  if (o.status === 'iade_depoda') e.ret = kpR2(go + (o.sr_ifee > 0 ? o.sr_ifee : kpFark(kpDesi(o))));
  else { e.sale = kpR2(o.amount_tl); e.product = kpR2(g * s.glass_cost); e.cargo = go; }
  e.net = kpR2(e.sale - e.product - e.pack - e.cargo - e.ret); return e;
}
const kpBucket = () => ({ orders: 0, glasses: 0, revenue: 0, delivered: 0, pending: 0, in_transit: 0, returning: 0, returned: 0, cancelled: 0, real: 0, sale: 0, product: 0, pack: 0, cargo: 0, ret: 0, order_profit: 0, free_n: 0, free: 0, ads: 0, expense: 0, recurring: 0, waste: 0, income: 0, profit: 0 });
function kpAddOrder(b, o, s) {
  if (o.status === 'iptal') { b.cancelled++; return; }
  const e = kpEcon(o, s);
  if (e.free) { b.free_n++; b.free -= e.net; b.order_profit += e.net; b.profit += e.net; return; }
  b.orders++; b.glasses += e.g; b.revenue += o.amount_tl || 0;
  if (o.status === 'teslim') b.delivered++; else if (o.status === 'kargoda') b.in_transit++; else if (o.status === 'iade_yolda') b.returning++; else if (o.status === 'iade_depoda') b.returned++; else b.pending++;
  if (e.real) b.real++; b.sale += e.sale; b.product += e.product; b.pack += e.pack; b.cargo += e.cargo; b.ret += e.ret; b.order_profit += e.net; b.profit += e.net;
}
async function kpSettings(env) { const s = { ...KP_SET }; const { results } = await env.KDB.prepare('SELECT k,v FROM settings').all(); for (const r of results || []) s[r.k] = Number(r.v); return s; }
// from–to (Türkiye günü, dahil): toplam, günlük ve sipariş sipariş kâr
async function kpProfit(env, from, to, withOrders) {
  if (!env.KDB) throw new Error('Kristal Bardak veritabanı bağlı değil.');
  const s = await kpSettings(env), q = async (sql, ...a) => (await env.KDB.prepare(sql).bind(...a).all()).results || [];
  const [orders, ads, fire, exps, recs] = await Promise.all([
    q(`SELECT id,created_at,order_date,customer_name,channel,status,status_date,pack_1,pack_2,pack_6,qty_elmas,qty_kristal,amount_tl,sr_fee,sr_desi,sr_ifee,free_reason FROM orders WHERE order_date BETWEEN ? AND ? ORDER BY id DESC`, from, to),
    q('SELECT date,amount_tl FROM ad_spend WHERE date BETWEEN ? AND ?', from, to),
    q("SELECT substr(ts,1,10) d, -SUM(qty) q FROM stock_moves WHERE kind='fire' AND substr(ts,1,10) BETWEEN ? AND ? GROUP BY substr(ts,1,10)", from, to),
    q('SELECT day,amount,kind FROM expenses WHERE day BETWEEN ? AND ?', from, to),
    q('SELECT amount,kind,start_day,end_day FROM recurring WHERE start_day<=? AND (end_day IS NULL OR end_day>=?)', to, from)]);
  const total = kpBucket(), days = {}; for (let d = from; d <= to; d = kpAdd(d, 1)) days[d] = kpBucket();
  for (const o of orders) { kpAddOrder(total, o, s); if (days[o.order_date]) kpAddOrder(days[o.order_date], o, s); }
  const put = (d, k, amt, sg) => { amt = Number(amt) || 0; total[k] += amt; total.profit += sg * amt; if (days[d]) { days[d][k] += amt; days[d].profit += sg * amt; } };
  for (const a of ads) put(a.date, 'ads', a.amount_tl, -1);
  for (const w of fire) put(w.d, 'waste', kpR2((w.q || 0) * s.glass_cost), -1);
  for (const x of exps) put(x.day, x.kind === 'gelir' ? 'income' : 'expense', x.amount, x.kind === 'gelir' ? 1 : -1);
  const today = kpToday();
  for (const r of recs) { const a = r.start_day > from ? r.start_day : from; let b = r.end_day && r.end_day < to ? r.end_day : to; if (b > today) b = today; for (let d = a; d <= b; d = kpAdd(d, 1)) put(d, r.kind === 'gelir' ? 'income' : 'recurring', r.amount, r.kind === 'gelir' ? 1 : -1); }
  const fin = (b) => { for (const k in b) b[k] = kpR2(b[k]); b.margin = b.revenue ? kpR2(b.profit / b.revenue * 100) : null; return b; };
  fin(total); for (const d in days) fin(days[d]);
  const out = { from, to, total, days, s: { glass_cost: s.glass_cost, low_stock: s.low_stock } };
  if (withOrders) out.orders = orders.map(o => { const e = kpEcon(o, s); return { id: o.id, date: o.order_date, name: o.customer_name || '', channel: o.channel, status: o.status, amount: o.amount_tl, elmas: o.qty_elmas || 0, kristal: o.qty_kristal || 0, free: o.free_reason || null, real: !!(e && e.real), e: e && { sale: e.sale, product: e.product, pack: e.pack, cargo: e.cargo, ret: e.ret, net: e.net } }; });
  return out;
}
// Kristal Bardak Meta reklam harcaması: Windsor üzerinden yarım saatte bir, son 7 gün (Kristal Bardak veritabanına yazılır)
const KP_META_ACC = '2765195297208876', KP_META_START = '2026-11-24', LH_META_ACC = '1655131319508758', LH_META_START = '2026-12-19'; // Lilya Home Meta → Shopify kârı (19.12'den önce elle 'Facebook' gideri olarak girildi)
async function kpAdsSync(env, force) {
  let key = String(env.WINDSOR_KEY || '').trim(); const mk = /api_key=([^&\s]+)/.exec(key); if (mk) key = mk[1];
  if (!key || !env.KDB) return { ok: false, msg: 'WINDSOR_KEY tanımlı değil.' };
  if (!force && Date.now() - (Number(await getSetting(env, 'kp_ads_at')) || 0) < 1740000) return { ok: true, skip: true };
  await setSetting(env, 'kp_ads_at', String(Date.now()));
  const today = kpToday(); let since = kpAdd(today, -6); if (since < KP_META_START) since = KP_META_START; let res;
  try {
    const r = await fetch(`https://connectors.windsor.ai/facebook?date_from=${since}&date_to=${today}&fields=date,account_id,account_currency,spend&api_key=${encodeURIComponent(key)}`, { signal: AbortSignal.timeout(60000) });
    const j = await r.json().catch(() => null), data = j && Array.isArray(j.data) ? j.data : null;
    if (!r.ok || !data) res = { ok: false, msg: 'Windsor hatası: ' + String((j && (j.error || j.message || j.detail)) || 'HTTP ' + r.status).split(key).join('***').slice(0, 200) };
    else { const lh = {}; for (const d of data) if (String(d.account_id || '').replace(/\D/g, '') === LH_META_ACC && /^\d{4}-\d{2}-\d{2}$/.test(d.date || '') && d.date >= LH_META_START && d.date <= today && (!d.account_currency || d.account_currency === 'TRY')) { const x = Number(d.spend); if (Number.isFinite(x) && x >= 0) lh[d.date] = (lh[d.date] || 0) + x; }
      const lhSt = Object.keys(lh).map(dt => env.DB.prepare(`INSERT INTO ad_spend(day,channel,amount,source,updated_at) VALUES(?1,'shopify',?2,'windsor',?3) ON CONFLICT(day,channel) DO UPDATE SET amount=excluded.amount, source=excluded.source, updated_at=excluded.updated_at`).bind(dt, kpR2(lh[dt]), iso()));
      if (lhSt.length) { const prev = (await env.DB.prepare(`SELECT day, amount FROM ad_spend WHERE channel='shopify' AND day >= ?1`).bind(since).all()).results || [], chg = Object.keys(lh).some(dt => { const p = prev.find(x => x.day === dt); return !p || Math.abs(p.amount - kpR2(lh[dt])) >= 0.01; }); await env.DB.batch(chg ? [...lhSt, REV(env)] : lhSt); }
      const rows = data.filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d.date || '') && d.date >= KP_META_START && d.date <= today && String(d.account_id || '').replace(/\D/g, '') === KP_META_ACC);
      if (rows.some(d => d.account_currency && d.account_currency !== 'TRY')) res = { ok: false, msg: 'Reklam hesabı para birimi TL değil; yazılmadı.' };
      else { const by = {}; for (const d of rows) { const x = Number(d.spend); if (Number.isFinite(x) && x >= 0) by[d.date] = (by[d.date] || 0) + x; }
        let sum = 0; const st = Object.keys(by).map(dt => { const v = kpR2(by[dt]); sum += v; return env.KDB.prepare('INSERT INTO ad_spend(date,amount_tl) VALUES(?,?) ON CONFLICT(date) DO UPDATE SET amount_tl=excluded.amount_tl').bind(dt, v); });
        if (st.length) await env.KDB.batch(st); res = { ok: true, msg: `Kristal: ${st.length} gün, ${kpR2(sum)} TL · Lilya (Shopify): ${Object.keys(lh).length} gün, ${kpR2(Object.values(lh).reduce((a, b) => a + b, 0))} TL (${since} – ${today})` }; } }
  } catch (e) { res = { ok: false, msg: 'Windsor sunucusuna ulaşılamadı.' }; }
  await setSetting(env, 'kp_ads_last', JSON.stringify({ at: Date.now(), ...res })); return res;
}
// Kristal Bardak satışları Lilya stoğundan düşer (tek stok): kargoya verilen sipariş düşer, depoya dönen iade / iptal geri eklenir.
// Başlangıç anından (kp_stock_from, Türkiye saati) sonra kargoya verilenler işlenir; her siparişin uygulanan adedi kp_stock'ta tutulur (iki kez düşmez).
const KP_K = "(bk_id IS NOT NULL AND COALESCE(bk_status,'')='Gönderi kaydı açıldı')", KP_S = "(sr_sube_at IS NOT NULL OR bk_status LIKE 'Teslimat Şube%' OR bk_status LIKE 'Kurye Dağıtıma%' OR bk_status LIKE 'Kargo Devir%')"; // panelle aynı: yazdırıldı / şubede
const kpAgo = (d) => new Date(Date.now() + 3 * 3600000 - d * 86400000).toISOString().slice(0, 19).replace('T', ' ');
const KP_PKEY = { kristal: 'p-L~130~LYAHOME1731', elmas: 'p-KB-ELMAS' };
async function kpStockSync(env) {
  if (!env.KDB) return; const from = await getSetting(env, 'kp_stock_from'); if (!from) return;
  let from2 = await getSetting(env, 'kp_stock_order_from'); if (!from2) { from2 = new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 19).replace('T', ' '); await setSetting(env, 'kp_stock_order_from', from2); } // bu andan sonra gelen siparişler gelince düşer (öncekiler kargoya verilince)
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS kp_stock(oid INTEGER PRIMARY KEY, e INTEGER, k INTEGER, at TEXT)').run();
  // başlangıçtan sonra kargoya verilenler + başlangıçtan önce kargoya verilip sonra depoya dönen / iptal edilenler (sayımda zaten çıkmış sayılırlar)
  const rows = (await env.KDB.prepare(`SELECT o.id, o.status, o.qty_elmas, o.qty_kristal, o.created_at >= ?2 neu, NOT EXISTS (SELECT 1 FROM order_log l WHERE l.order_id=o.id AND l.to_status='kargoda' AND l.ts >= ?1) pre FROM orders o
    WHERE o.created_at >= ?2 OR EXISTS (SELECT 1 FROM order_log l WHERE l.order_id=o.id AND l.to_status='kargoda' AND l.ts >= ?1) OR (EXISTS (SELECT 1 FROM order_log l WHERE l.order_id=o.id AND l.to_status IN ('iade_depoda','iptal') AND l.ts >= ?1) AND EXISTS (SELECT 1 FROM order_log l WHERE l.order_id=o.id AND l.to_status='kargoda' AND l.ts < ?1))`).bind(from, from2).all()).results || [];
  if (!rows.length) return;
  const done = new Map(((await env.DB.prepare('SELECT oid, e, k FROM kp_stock').all()).results || []).map(r => [r.oid, r])), st = [];
  for (const o of rows) {
    const on = o.neu ? !['iptal', 'iade_depoda'].includes(o.status) : ['kargoda', 'teslim', 'iade_yolda'].includes(o.status), we = on ? (o.qty_elmas || 0) : 0, wk = on ? (o.qty_kristal || 0) : 0, d = done.get(o.id) || (o.pre && !o.neu ? { e: o.qty_elmas || 0, k: o.qty_kristal || 0 } : { e: 0, k: 0 });
    const de = we - d.e, dk = wk - d.k; if (!de && !dk) continue;
    const note = `Kristal Bardak #${o.id}${on ? (o.neu && !['kargoda', 'teslim', 'iade_yolda'].includes(o.status) ? ' · sipariş geldi' : '') : o.status === 'iade_depoda' ? ' · iade depoya ulaştı' : ' · iptal'}`;
    if (de) st.push(...changeQty(env, KP_PKEY.elmas, -de, { type: de > 0 ? 'out' : 'in', channel: 'kristal', note }));
    if (dk) st.push(...changeQty(env, KP_PKEY.kristal, -dk, { type: dk > 0 ? 'out' : 'in', channel: 'kristal', note }));
    st.push(env.DB.prepare('INSERT INTO kp_stock(oid, e, k, at) VALUES(?1,?2,?3,?4) ON CONFLICT(oid) DO UPDATE SET e=excluded.e, k=excluded.k, at=excluded.at').bind(o.id, we, wk, iso()));
  }
  if (st.length) { st.push(REV(env)); for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90)); }
}
async function kpOwner(env) { try { return ((await env.KDB.prepare("SELECT v FROM meta WHERE k='kargo_owner'").first()) || {}).v || ''; } catch (e) { return ''; } }
// Sürat takibinden Kristal Bardak siparişine: kargoda / şubede / teslim / iade, gerçek ücret ve desi (Backstage'in Sürat verisi → KDB)
async function kpSrBack(env) {
  if (!env.KDB || (await kpOwner(env)) !== 'backstage') return 0;
  const { results: R } = await env.DB.prepare(`SELECT s.gid, s.ref, s.order_no, s.tracking, s.track_msg, s.live_durum, s.live_yer, s.live_teslim, s.live_und, s.at, c.cost, c.desi, c.teslim, c.undelivered,
      (SELECT fee FROM sr_ret r WHERE r.no = replace(s.order_no,'KB','') ORDER BY r.at DESC LIMIT 1) rfee, (SELECT 1 FROM sr_ret r WHERE r.no = replace(s.order_no,'KB','') LIMIT 1) ret, (SELECT 1 FROM sr_ret_in i WHERE i.no = replace(s.order_no,'KB','') LIMIT 1) rin
    FROM sr_ship s LEFT JOIN sr_cost c ON c.no = replace(s.order_no,'KB','') WHERE s.gid LIKE 'kb:KB7%' AND COALESCE(s.mode,'') <> 'manual' AND s.at = (SELECT MAX(at) FROM sr_ship t WHERE t.gid = s.gid)`).all();
  if (!R.length) return 0;
  const ids = R.map(r => kpIdOf(r.gid)).filter(Boolean), cur = new Map();
  for (let i = 0; i < ids.length; i += 90) { const part = ids.slice(i, i + 90); for (const o of ((await env.KDB.prepare(`SELECT id, status, status_date, tracking_no, bk_status, sr_fee, sr_desi, sr_ifee, sr_teslim, sr_sube_at FROM orders WHERE id IN (${part.map(() => '?').join(',')})`).bind(...part).all()).results || [])) cur.set(o.id, o); }
  const ts = new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 19).replace('T', ' '), st = [];
  for (const r of R) { const id = kpIdOf(r.gid), o = cur.get(id); if (!o || o.status === 'iptal' || ['yeni', 'hazirlaniyor'].includes(o.status)) continue;
    const und = !!(r.live_und || r.undelivered), tes = r.live_teslim || r.teslim || '';
    const ns = r.rin ? 'iade_depoda' : (und || r.ret) ? (o.status === 'iade_depoda' ? 'iade_depoda' : 'iade_yolda') : tes ? 'teslim' : 'kargoda';
    const bs = r.tracking ? ([r.live_durum, r.live_yer].filter(Boolean).join(' - ') || 'Kargoda') : 'Gönderi kaydı açıldı';
    const sube = o.sr_sube_at || (/teslimat ?[şs]ube|da[ğg][ıi]t[ıi]m|devir/i.test(r.live_durum || '') ? ts : null);
    const v = { status: ns, tracking_no: r.tracking || o.tracking_no || '', bk_status: bs.slice(0, 120), sr_fee: r.cost > 0 ? r.cost : o.sr_fee, sr_desi: r.desi > 0 ? r.desi : o.sr_desi, sr_ifee: r.rfee > 0 ? r.rfee : o.sr_ifee, sr_teslim: tes ? String(tes).slice(0, 10) : o.sr_teslim, sr_sube_at: ns === 'kargoda' ? sube : o.sr_sube_at };
    if (Object.keys(v).every(k => String(v[k] ?? '') === String(o[k] ?? ''))) continue;
    st.push(env.KDB.prepare('UPDATE orders SET status=?2, status_date=?3, tracking_no=?4, bk_status=?5, sr_fee=?6, sr_desi=?7, sr_ifee=?8, sr_teslim=?9, sr_sube_at=?10 WHERE id=?1')
      .bind(id, ns, ns !== o.status ? ts.slice(0, 10) : o.status_date, v.tracking_no, v.bk_status, v.sr_fee ?? null, v.sr_desi ?? null, v.sr_ifee ?? null, v.sr_teslim ?? null, v.sr_sube_at ?? null));
    if (ns !== o.status) st.push(env.KDB.prepare('INSERT INTO order_log(order_id, ts, from_status, to_status) VALUES(?1,?2,?3,?4)').bind(id, ts, o.status, ns)); }
  for (let i = 0; i < st.length; i += 80) await env.KDB.batch(st.slice(i, i + 80));
  return st.length;
}
// Geçiş: panelin yoldaki (kargoda / iade yolunda) gönderileri Backstage'in Sürat takibine alınır
async function kpImportShips(env) {
  const { results: O } = await env.KDB.prepare(`SELECT * FROM orders WHERE status IN ('kargoda','iade_yolda') AND bk_id IS NOT NULL`).all(); let n = 0; const st = [];
  for (const o of O || []) { const gid = kpGid(o.id); if (await env.DB.prepare('SELECT 1 FROM sr_ship WHERE gid=?1 LIMIT 1').bind(gid).first()) continue;
    const addr = { name: o.customer_name, adres: o.address, il: o.city, ilce: o.district, tel: String(o.phone || '').replace(/\D/g, '').slice(-10), email: '', icerik: `${o.qty_elmas ? o.qty_elmas + 'x KB-ELMAS ' : ''}${o.qty_kristal ? o.qty_kristal + 'x KB-KRISTAL' : ''}`.trim(), codTip: o.free_reason ? 0 : 1, cod: o.free_reason ? 0 : o.amount_tl, kb: 1 };
    const L = [['elmas', 'Kristal Bardak - Elmas', o.qty_elmas], ['kristal', 'Kristal Bardak - Kristal', o.qty_kristal]].filter(x => x[2] > 0).map(([k, nm, q]) => ({ name: nm, sku: k === 'elmas' ? 'KB-ELMAS' : 'KB-KRISTAL', qty: q, code: '', factor: 1 }));
    const at = new Date(Date.parse(String(o.created_at).replace(' ', 'T') + '+03:00') || Date.now()).toISOString();
    st.push(env.DB.prepare(`INSERT OR IGNORE INTO sr_ship(ref, gid, order_no, adet, desi, addr, lines, msg, at, mode, acct, tracking, track_at, fulfilled_at, printed_at) VALUES(?1,?2,?3,1,?4,?5,?6,'Kristal Panelden aktarildi',?7,'api',?8,?9,?10,?11,?7)`)
      .bind(o.bk_id, gid, 'KB' + (KP_OFF + o.id), o.sr_desi || 5, JSON.stringify(addr), JSON.stringify(L), at, o.free_reason ? '' : 'cod', o.tracking_no || null, o.tracking_no ? iso() : null, o.tracking_no ? iso() : null)); n++; }
  for (let i = 0; i < st.length; i += 80) await env.DB.batch(st.slice(i, i + 80));
  return n;
}
// Site siparişi: Kristal Panel /api/order ile aynı alanlar ve kurallar; anahtar KP_ORDER_KEY (x-api-key ya da Bearer)
/* ---------- Beş Site (eristemakinasi.com WooCommerce, arkadaşın paneli yerinde kalır): REST API ---------- */
const TABLET_CACHE = { data: null, at: 0 }, WC_BASE = 'https://eristemakinasi.com/wp-json/wc/v3', BS_CACHE = { list: null, at: 0 }, BS_IL = ['Adana','Adıyaman','Afyonkarahisar','Ağrı','Amasya','Ankara','Antalya','Artvin','Aydın','Balıkesir','Bilecik','Bingöl','Bitlis','Bolu','Burdur','Bursa','Çanakkale','Çankırı','Çorum','Denizli','Diyarbakır','Edirne','Elazığ','Erzincan','Erzurum','Eskişehir','Gaziantep','Giresun','Gümüşhane','Hakkari','Hatay','Isparta','Mersin','İstanbul','İzmir','Kars','Kastamonu','Kayseri','Kırklareli','Kırşehir','Kocaeli','Konya','Kütahya','Malatya','Manisa','Kahramanmaraş','Mardin','Muğla','Muş','Nevşehir','Niğde','Ordu','Rize','Sakarya','Samsun','Siirt','Sinop','Sivas','Tekirdağ','Tokat','Trabzon','Tunceli','Şanlıurfa','Uşak','Van','Yozgat','Zonguldak','Aksaray','Bayburt','Karaman','Kırıkkale','Batman','Şırnak','Bartın','Ardahan','Iğdır','Yalova','Karabük','Kilis','Osmaniye','Düzce'];
async function bsImgs(env) { // Beş Site ürün resimleri (SKU → ilk resim), 1 saat bellekte
  if (BS_CACHE.img && Date.now() - BS_CACHE.imgAt < 3600000) return BS_CACHE.img;
  const r = await wcApi(env, '/products?per_page=50&_fields=id,sku,images', { timeout: 10000 }); const m = new Map();
  if (r.ok && Array.isArray(r.data)) for (const p of r.data) { const src = p.images && p.images[0] && p.images[0].src; if (src) { if (p.sku) m.set(p.sku, src); m.set('id:' + p.id, src); } }
  if (m.size) { BS_CACHE.img = m; BS_CACHE.imgAt = Date.now(); } return m; }
async function bsSiteImg(site) { // ürünün WooCommerce resmi yok: sitenin satış sayfasındaki og:image (1 gün bellekte)
  if (!/^[a-z0-9.-]+\.com$/.test(site || '')) return ''; BS_CACHE.og = BS_CACHE.og || {}; const c = BS_CACHE.og[site]; if (c && Date.now() - c.at < 86400000) return c.u;
  let u = ''; try { const r = await fetch('https://' + site + '/', { headers: { 'user-agent': 'LilyaBackstage/1.0' }, signal: AbortSignal.timeout(8000) }); const t = (await r.text()).slice(0, 60000); const m = t.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) || t.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i); if (m && m[1].startsWith('https://' + site + '/')) u = m[1]; } catch (e) {}
  BS_CACHE.og[site] = { u, at: Date.now() }; return u; }
/* Beş Site stoğu Backstage'de: eşlenen ürün (bs_map: sku → {k, from}) eşlemeden sonra gelen siparişte düşer, iptalde ve sağlam iadede geri gelir */
async function bsMap(env) { try { return JSON.parse((await getSetting(env, 'bs_map')) || '{}') || {}; } catch (e) { return {}; } }
async function bsStockSync(env, force) {
  if (!env.WC_KEY) return; const M = await bsMap(env), froms = Object.values(M).map(x => x && x.from).filter(Boolean).sort(); if (!froms.length) return;
  if (!force) { const last = Number(await getSetting(env, 'bs_stock_at')) || 0; if (Date.now() - last < 120000) return; } await setSetting(env, 'bs_stock_at', String(Date.now()));
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS bs_stock(oid INTEGER, sku TEXT, k TEXT, q INTEGER, at TEXT, PRIMARY KEY(oid, sku))').run();
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS bs_ret(id INTEGER PRIMARY KEY, at TEXT)').run();
  const after = froms[0].replace(' ', 'T'), O = []; for (let pg = 1; pg <= 10; pg++) { const r = await wcApi(env, '/orders?per_page=100&page=' + pg + '&after=' + encodeURIComponent(after) + '&_fields=id,status,date_created,line_items'); if (!r.ok) return; O.push(...(r.data || [])); if ((r.data || []).length < 100) break; }
  const done = new Map(((await env.DB.prepare('SELECT oid, sku, k, q FROM bs_stock').all()).results || []).map(r => [r.oid + '|' + r.sku, r])), ret = new Set(((await env.DB.prepare('SELECT id FROM bs_ret').all()).results || []).map(r => r.id)), st = [];
  for (const o of O) { const created = String(o.date_created || '').replace('T', ' ').slice(0, 19), gone = ['cancelled', 'failed', 'trash', 'checkout-draft', 'pending'].includes(o.status) || ret.has(o.id);
    const by = new Map(); for (const l of o.line_items || []) by.set(l.sku, (by.get(l.sku) || 0) + (Number(l.quantity) || 0));
    for (const key of done.keys()) { const [oi, sk] = key.split('|'); if (Number(oi) === o.id && !by.has(sk)) by.set(sk, 0); } // düzenlemede çıkarılan ürün stoğa döner
    for (const [sku, qty] of by) { const m = M[sku], d = done.get(o.id + '|' + sku); if (!d && (!m || !m.k || created < m.from)) continue;
      const k = d ? d.k : m.k, want = gone ? 0 : qty, have = d ? d.q : 0, dl = want - have; if (!dl) continue;
      st.push(...changeQty(env, k, -dl, { type: dl > 0 ? 'out' : 'in', channel: 'bessite', note: `Beş Site #${o.id}${dl > 0 ? ' · sipariş geldi' : ret.has(o.id) ? ' · iade depoya ulaştı' : ' · iptal'}` }));
      st.push(env.DB.prepare('INSERT INTO bs_stock(oid, sku, k, q, at) VALUES(?1,?2,?3,?4,?5) ON CONFLICT(oid, sku) DO UPDATE SET q=excluded.q, at=excluded.at').bind(o.id, sku, k, want, iso())); } }
  if (st.length) { st.push(REV(env)); for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90)); } }
async function SELF_BS_LIST(env) { // WooCommerce'ten bütün Beş Site siparişleri → BS_CACHE (hata metni döner)
  const all = []; for (let pg = 1; pg <= 10; pg++) { const r = await wcApi(env, '/orders?per_page=100&page=' + pg + '&orderby=date&order=desc'); if (!r.ok) return 'Beş Site bağlantısı: ' + (r.data && r.data.message || r.text || ('kod ' + r.status)); all.push(...(r.data || [])); if ((r.data || []).length < 100) break; }
  BS_CACHE.list = all.filter(o => !['checkout-draft', 'pending', 'failed', 'trash'].includes(o.status)).map(bsRow); BS_CACHE.at = Date.now(); return ''; }
function bsRow(o) { const M = (k) => { const m = (o.meta_data || []).find(x => x.key === k); return m ? m.value : ''; }, a = o.shipping && o.shipping.address_1 ? o.shipping : o.billing;
  return { id: o.id, site: M('_bs_site') || o.created_via || '', at: o.date_created, status: o.status, name: [a.first_name, a.last_name].filter(Boolean).join(' '), phone: a.phone || (o.billing || {}).phone || '', il: /^TR\d\d$/.test(a.state || '') ? Number(a.state.slice(2)) : 0, ilce: a.city || '', addr: [a.address_1, a.address_2].filter(Boolean).join(' '), mah: M('_bs_mahalle'),
    items: (o.line_items || []).map(i => ({ n: i.name, sku: i.sku, q: i.quantity })), total: Number(o.total) || 0, odeme: M('_bs_odeme') || (o.payment_method === 'cod' ? 'nakit' : o.payment_method), uyari: M('_bs_uyari'), note: o.customer_note || '',
    a: { firstName: a.first_name || '', lastName: a.last_name || '', phone: a.phone || (o.billing || {}).phone || '', province: /^TR\d\d$/.test(a.state || '') ? BS_IL[Number(a.state.slice(2)) - 1] || '' : '', city: a.city || '', address1: a.address_1 || '', address2: a.address_2 || '', zip: '', company: '', countryCode: 'TR', provinceCode: a.state || '' },
    k: { kod: M('_bs_kargo_kod'), takip: M('_bs_kargo_takip'), durum: M('_bs_kargo_durum'), yer: M('_bs_kargo_yer'), tur: M('_bs_kargo_tur'), tutar: Number(M('_bs_kargo_tutar')) || 0, iade: M('_bs_kargo_iade'), neden: M('_bs_kargo_neden'), bakildi: Number(M('_bs_kargo_bakildi')) || 0 } }; }
/* Beş Site Meta reklam harcaması: Beş Site panelinin salt-okuma adresinden (bs/v1/reklam-gunluk, X-BS-Key), yarım saatte bir son 7 gün.
   Toplam ad_spend channel='bessite'e, site site bs_ads tablosuna yazılır. */
const BS_ADS_START = '2026-12-17';
async function bsAdsSync(env, force) {
  const key = String(env.BS_REKLAM_KEY || '').trim(); if (!key) return { ok: false, msg: 'BS_REKLAM_KEY tanımlı değil.' };
  if (!force && Date.now() - (Number(await getSetting(env, 'bs_ads_at')) || 0) < 1740000) return { ok: true, skip: true };
  await setSetting(env, 'bs_ads_at', String(Date.now()));
  const today = kpToday(), first = !(await getSetting(env, 'bs_ads_last')); let since = first || force ? BS_ADS_START : kpAdd(today, -6); if (since < BS_ADS_START) since = BS_ADS_START; let res;
  try {
    const r = await fetch(WC_BASE.replace('/wc/v3', '') + `/bs/v1/reklam-gunluk?bas=${since}&bit=${today}`, { headers: { 'x-bs-key': key, accept: 'application/json', 'user-agent': 'LilyaBackstage/1.0' }, signal: AbortSignal.timeout(30000) });
    const j = await r.json().catch(() => null), G = j && Array.isArray(j.gunler) ? j.gunler : null;
    if (!r.ok || !G) res = { ok: false, msg: 'Beş Site reklam adresi: ' + (r.status === 401 ? 'anahtar kabul edilmedi (401)' : String((j && (j.hata || j.message)) || 'HTTP ' + r.status).slice(0, 160)) };
    else { const by = {}, site = {}; for (const g of G) { const d = String(g.tarih || ''), v = Number(g.harcama), st = String(g.site || g.hesap || '').slice(0, 60); if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d < since || d > today || !Number.isFinite(v) || v < 0) continue; by[d] = (by[d] || 0) + v; const k = d + '|' + st; site[k] = (site[k] || 0) + v; }
      await env.DB.prepare('CREATE TABLE IF NOT EXISTS bs_ads(day TEXT, site TEXT, amount REAL, PRIMARY KEY(day, site))').run();
      const st = [env.DB.prepare('DELETE FROM bs_ads WHERE day >= ?1 AND day <= ?2').bind(since, today)];
      for (const k in site) { const [d, sname] = k.split('|'); st.push(env.DB.prepare('INSERT INTO bs_ads(day, site, amount) VALUES(?1,?2,?3)').bind(d, sname, r2(site[k]))); }
      let sum = 0; for (const d in by) { sum += by[d]; st.push(env.DB.prepare(`INSERT INTO ad_spend(day,channel,amount,source,updated_at) VALUES(?1,'bessite',?2,'bs-panel',?3) ON CONFLICT(day,channel) DO UPDATE SET amount=excluded.amount, source=excluded.source, updated_at=excluded.updated_at`).bind(d, r2(by[d]), iso())); }
      st.push(REV(env)); await env.DB.batch(st); TABLET_CACHE.at = 0;
      res = { ok: true, msg: `5 Site reklam: ${Object.keys(by).length} gün, ${r2(sum)} TL (${since} – ${today})${j.guncelleme ? ' · panel güncellemesi ' + String(j.guncelleme).slice(0, 16).replace('T', ' ') : ''}` }; }
  } catch (e) { res = { ok: false, msg: 'Beş Site reklam adresine ulaşılamadı.' }; }
  await setSetting(env, 'bs_ads_last', JSON.stringify({ at: Date.now(), ...res })); return res; }
/* Beş Site kârı: Shopify'ın anlaşmalı Sürat + kapıda ödeme modeliyle (ürün maliyeti eşlenen Backstage ürününden; Sürat gerçek ücreti takip no ile, yoksa tarife + posta vergisi + kapıda ödeme bedeli; teslim edilemeyen / iade: satış 0, gidiş + iade fark faturası zarar). Reklam: ad_spend channel='bessite'. */
const bsB = () => ({ orders: 0, revenue: 0, sale: 0, product: 0, pack: 0, comm: 0, cargo: 0, ret: 0, ads: 0, profit: 0, cancelled: 0, delivered: 0, in_transit: 0, pending: 0, returning: 0, returned: 0, real: 0, nocost: 0 });
async function bsProfit(env, from, to, withOrders) {
  if (!BS_CACHE.list || Date.now() - BS_CACHE.at > 45000) { const e = await SELF_BS_LIST(env); if (e && !BS_CACHE.list) throw new Error(e); }
  const fee = await loadFees(env), M = await bsMap(env), keys = [...new Set(Object.values(M).map(v => v && v.k).filter(Boolean))];
  const PR = new Map((keys.length ? await selectIn(env, 'SELECT key, cost, desi, desi_m FROM products', 'key', keys) : []).map(r => [r.key, r]));
  const L = (BS_CACHE.list || []).filter(o => { const d = String(o.at || '').slice(0, 10); return d >= from && d <= to; });
  const tk = [...new Set(L.map(o => o.k && o.k.takip).filter(Boolean))], SC = new Map((tk.length ? await selectIn(env, 'SELECT * FROM sr_cost', 'tracking', tk) : []).map(r => [r.tracking, r]));
  let RET = new Set(); try { RET = new Set(((await env.DB.prepare('SELECT id FROM bs_ret').all()).results || []).map(r => r.id)); } catch (e) {}
  const ads = (await env.DB.prepare(`SELECT day, amount FROM ad_spend WHERE channel='bessite' AND day >= ?1 AND day <= ?2`).bind(from, to).all()).results || [];
  const total = bsB(), days = {}; for (let d = from; d <= to; d = kpAdd(d, 1)) days[d] = bsB(); const outO = [];
  for (const o of L) { const day = String(o.at).slice(0, 10), bs = [total, days[day]].filter(Boolean);
    if (['cancelled', 'refunded'].includes(o.status) && !RET.has(o.id)) { for (const b of bs) b.cancelled++; if (withOrders) outO.push({ id: o.id, at: o.at, name: o.name, site: o.site, items: o.items, total: o.total, status: o.status, net: 0 }); continue; }
    const st = RET.has(o.id) || o.status === 'iade' ? 'returned' : o.status === 'teslimsiz' ? 'returning' : o.status === 'completed' ? 'delivered' : o.status === 'kargoda' ? 'in_transit' : 'pending';
    let d = 0, miss = 0, product = 0, nocost = false; for (const i of o.items || []) { const pr = PR.get(M[i.sku] && M[i.sku].k), q = Number(i.q) || 1, dz = pr && Number(pr.desi_m) > 0 ? Number(pr.desi_m) : pr && Number(pr.desi) > 0 ? Number(pr.desi) : null; if (!dz) { miss++; d += q; } else d += dz * q; if (pr && pr.cost != null) product += Number(pr.cost) * q; else nocost = true; }
    const gross = Number(o.total) || 0, sc = SC.get(o.k && o.k.takip), real = !!(sc && sc.cost !== null && sc.cost > 0), desi = sc && sc.desi !== null && sc.desi !== undefined ? Math.ceil(sc.desi) : dRound(d), di = String(o.at) + '+03:00';
    const base = real ? r2(sc.cost) : r2(suratDirectPrice(desi) * (1 + SURAT_POST_TAX) + srSmsFor(fee, di, true));
    let sale = 0, cargo = 0, ret = 0, comm = 0; const und = st === 'returned' || st === 'returning' || !!(sc && sc.undelivered);
    const units = (o.items || []).reduce((a, i) => a + (Number(i.q) || 1), 0), pack = r2((fee.packOrderSh || 0) + (fee.packUnitSh || 0) * units); // Shopify ayarları: paketleme (sipariş + ürün başı)
    if (und) { const out = real ? base : r2((suratDirectPrice(desi) + suratDirectCod(gross)) * (1 + SURAT_POST_TAX) + srSmsFor(fee, di, true)); ret = r2(out + srRetFark(desi)); product = 0; }
    else { sale = gross; cargo = r2(base + (!(real && sc.cost_all) ? suratDirectCod(gross) : 0)); product = r2(product); comm = r2(gross * (fee.shComm || 0) / 100); } // Meta yardımcısı komisyonu (Shopify ayarı, ciro × %)
    const net = r2(sale - product - pack - comm - cargo - ret);
    for (const b of bs) { b.orders++; b.revenue += und ? 0 : gross; b.sale += sale; b.product += product; b.pack += pack; b.comm += comm; b.cargo += cargo; b.ret += ret; b.profit += net; b[st]++; if (real) b.real++; if (nocost) b.nocost++; }
    if (withOrders) outO.push({ id: o.id, at: o.at, name: o.name, site: o.site, items: o.items, total: gross, status: o.status, st, real, desi, miss, nocost, e: { sale, product, pack, comm, cargo, ret, net } }); }
  for (const a of ads) { const v = Number(a.amount) || 0; total.ads += v; total.profit -= v; if (days[a.day]) { days[a.day].ads += v; days[a.day].profit -= v; } }
  const fin = (b) => { for (const k in b) b[k] = r2(b[k]); b.margin = b.revenue ? r2(b.profit / b.revenue * 100) : null; return b; }; fin(total); for (const k in days) fin(days[k]);
  const out = { from, to, total, days }; if (withOrders) out.orders = outO.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  if (withOrders) { const SI = {}, G = (k) => SI[k] = SI[k] || { orders: 0, revenue: 0, profit: 0, ads: 0 };
    for (const o of outO) { if (!o.e) continue; const b = G(o.site || ''); b.orders++; b.revenue += o.st === 'returned' || o.st === 'returning' ? 0 : Number(o.total) || 0; b.profit += o.e.net; }
    try { for (const a of (await env.DB.prepare('SELECT site, SUM(amount) amount FROM bs_ads WHERE day >= ?1 AND day <= ?2 GROUP BY site').bind(from, to).all()).results || []) { const b = G(a.site); b.ads += Number(a.amount) || 0; b.profit -= Number(a.amount) || 0; } } catch (e) {}
    for (const k in SI) for (const f in SI[k]) SI[k][f] = r2(SI[k][f]); out.sites = SI; }
  try { out.adsLast = JSON.parse((await getSetting(env, 'bs_ads_last')) || 'null'); } catch (e) {} return out; }
async function bsPanel(env) {
  const today = kpToday(), ym = today.slice(0, 7), pmStart = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 2, 1)).toISOString().slice(0, 10), d59 = kpAdd(today, -59), from = pmStart < d59 ? pmStart : d59;
  try { const P = await bsProfit(env, from, today, true);
    const sum = (f, t) => { const o = { revenue: 0, profit: 0, ads: 0, n: 0 }; for (const d in P.days) if (d >= f && d <= t) { o.revenue += P.days[d].revenue; o.profit += P.days[d].profit; o.ads += P.days[d].ads; o.n += P.days[d].orders; } o.revenue = r2(o.revenue); o.profit = r2(o.profit); o.ads = r2(o.ads); o.margin = o.revenue ? o.profit / o.revenue * 100 : null; return o; };
    const dom = +today.slice(8, 10), last = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 1, 0)).getUTCDate(), pmEnd = pmStart.slice(0, 8) + String(Math.min(dom, last)).padStart(2, '0');
    const pend = (BS_CACHE.list || []).filter(o => ['processing', 'on-hold'].includes(o.status) && !(o.k && o.k.kod)).length;
    return { ok: true, at: Date.now(), recent: (P.orders || []).slice(0, 14).map(o => ({ id: o.id, at: o.at, name: o.name, site: o.site, items: o.items, total: o.total, status: o.status, net: o.e ? o.e.net : 0 })), today: sum(today, today), ys: sum(kpAdd(today, -1), kpAdd(today, -1)), month: sum(ym + '-01', today), pm: sum(pmStart, pmEnd), d30: sum(kpAdd(today, -29), today), p30: sum(kpAdd(today, -59), kpAdd(today, -30)), pend };
  } catch (e) { return { ok: false, err: String(e.message || e) }; } }
const BS_SITE_AD = { 'eristemakinasi.com': 'Erişte Makinası', 'patatesezici.com': 'Patates Dilimleyici', 'basmalicirpici.com': 'Basmalı Çırpıcı', 'tavatutucu.com': 'Tava Tutucu', 'kollurende.com': 'Kollu Rende' };
async function wcApi(env, path, opt = {}) {
  if (!env.WC_KEY || !env.WC_SECRET) return { ok: false, error: 'WC_KEY/WC_SECRET tanımlı değil' };
  const r = await fetch(WC_BASE + path, { method: opt.method || 'GET', headers: { authorization: 'Basic ' + btoa(env.WC_KEY + ':' + env.WC_SECRET), 'content-type': 'application/json', 'user-agent': 'LilyaBackstage/1.0' }, body: opt.body ? JSON.stringify(opt.body) : undefined, signal: AbortSignal.timeout(opt.timeout || 20000) }).catch(e => ({ ok: false, status: 0, headers: new Headers(), text: async () => 'Beş Site yanıt vermedi (' + (e && e.name === 'TimeoutError' ? 'zaman aşımı' : String(e && e.message || e)) + ')' }));
  const t = await r.text(); let d = null; try { d = JSON.parse(t); } catch (e) {}
  return { ok: r.ok, status: r.status, total: r.headers.get('x-wp-total'), data: d, text: d ? undefined : t.slice(0, 400) };
}
async function kpApiOrder(req, env) {
  const H = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type, x-api-key, authorization', 'access-control-allow-methods': 'POST, OPTIONS' }, J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { ...H, 'content-type': 'application/json; charset=utf-8' } });
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: H }); if (req.method !== 'POST') return J({ ok: false, error: 'method' }, 405);
  const want = String(env.KP_ORDER_KEY || ''), got = req.headers.get('x-api-key') || (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (want.length < 24 || !got || (await hmac('cmp', got)) !== (await hmac('cmp', want))) return J({ ok: false, error: 'unauthorized' }, 401);
  if (!env.KDB) return J({ ok: false, error: 'db' }, 500);
  const raw = await req.text(); if (raw.length > 10000) return J({ ok: false, error: 'too_large' }, 413);
  let b; try { b = JSON.parse(raw); } catch (e) { return J({ ok: false, error: 'bad_json' }, 400); } if (!b || typeof b !== 'object') return J({ ok: false, error: 'bad_json' }, 400);
  if (b.website) return J({ ok: true, ignored: true }); // bot tuzağı
  const pick = (a, c) => a != null ? a : c; b.name = pick(b.name, b.ad); b.phone = pick(b.phone, b.telefon); b.city = pick(b.city, b.il); b.district = pick(b.district, b.ilce); b.address = pick(b.address, b.adres); b.note = pick(b.note, b.not); b.pack = pick(b.pack, b.adet); b.amount = pick(b.amount, b.tutar);
  const I = (v) => { const x = parseInt(v, 10); return Number.isFinite(x) ? x : 0; }, clip = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
  if (b.model != null && b.elmas == null && b.kristal == null) { const a = I(b.pack), m = String(b.model).toLocaleLowerCase('tr'); if (m === 'elmas') b.elmas = a; else if (m === 'kristal') b.kristal = a; else if (m.startsWith('kar')) { b.elmas = Math.ceil(a / 2); b.kristal = Math.floor(a / 2); } }
  const ref = b.ref ? clip(b.ref, 80) : null;
  if (ref) { const ex = await env.KDB.prepare('SELECT id FROM orders WHERE ext_ref=?1').bind(ref).first(); if (ex) return J({ ok: true, id: ex.id, duplicate: true }); }
  let ph = String(b.phone || '').replace(/\D/g, ''); if (ph.length === 12 && ph.startsWith('90')) ph = '0' + ph.slice(2); if (ph.length === 10 && ph.startsWith('5')) ph = '0' + ph;
  const o = { name: clip(b.name, 120), phone: ph.slice(0, 15), city: clip(b.city, 40), district: clip(b.district, 60), address: clip(b.address, 500), note: clip(b.note, 500), p1: I(b.pack_1), p2: I(b.pack_2), p6: I(b.pack_6), e: I(b.elmas), k: I(b.kristal) };
  if ([1, 2, 6].includes(I(b.pack)) && !o.p1 && !o.p2 && !o.p6) o['p' + I(b.pack)] = Math.max(1, I(b.pack_qty) || 1);
  for (const k of ['p1', 'p2', 'p6', 'e', 'k']) if (o[k] < 0 || o[k] > 100) return J({ ok: false, error: 'bad_qty' }, 400);
  const g = o.p1 + 2 * o.p2 + 6 * o.p6; if (g < 1) return J({ ok: false, error: 'no_pack' }, 400); if (!o.e && !o.k) return J({ ok: false, error: 'no_model' }, 400);
  if (!o.name || o.phone.length < 10) return J({ ok: false, error: 'missing_contact' }, 400);
  const sx = await kpSettings(env), kk = o.p1 * sx.price_1 + o.p2 * sx.price_2 + o.p6 * sx.price_6, ee = o.p1 * sx.price_e1 + o.p2 * sx.price_e2 + o.p6 * sx.price_e6, qe = o.e, qk = o.k;
  const amt = !qe ? kpR2(kk) : !qk ? kpR2(ee) : Math.round(kk * qk / (qe + qk) + ee * qe / (qe + qk));
  const pt = String(b.odeme || b.odeme_tipi || b.payment || '').toLocaleLowerCase('tr'), pay = /kart|card|kredi/.test(pt) ? 'kart' : 'nakit', notes = [];
  if (o.e + o.k !== g) notes.push(`DİKKAT: model adetleri (${o.e}+${o.k}) bardak sayısı (${g}) ile uyuşmuyor`);
  const ca = Number(String(b.amount ?? '').replace(',', '.')); if (String(b.amount ?? '') !== '' && Number.isFinite(ca) && kpR2(ca) !== amt) notes.push(`Formdaki tutar: ${kpR2(ca)} TL`);
  if (notes.length) o.note = [o.note, ...notes].filter(Boolean).join(' · ').slice(0, 500);
  const now = new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
  try { const row = await env.KDB.prepare(`INSERT INTO orders(created_at,order_date,channel,customer_name,phone,city,district,address,pack_1,pack_2,pack_6,qty_elmas,qty_kristal,amount_tl,note,status,status_date,ext_ref,pay_type,free_reason,free_ref)
      VALUES(?1,?2,'site',?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,'yeni',?1,?15,?16,NULL,NULL) RETURNING id`).bind(now, now.slice(0, 10), o.name, o.phone, o.city, o.district, o.address, o.p1, o.p2, o.p6, o.e, o.k, amt, o.note, ref, pay).first();
    await env.KDB.prepare('INSERT INTO order_log(order_id,ts,from_status,to_status) VALUES(?1,?2,NULL,?3)').bind(row.id, now, 'yeni').run();
    return J({ ok: true, id: row.id }, 201); }
  catch (e) { if (ref) { const ex = await env.KDB.prepare('SELECT id FROM orders WHERE ext_ref=?1').bind(ref).first(); if (ex) return J({ ok: true, id: ex.id, duplicate: true }); } return J({ ok: false, error: 'server' }, 500); }
}
async function kpStock(env) {
  const mv = (await env.KDB.prepare('SELECT model, COALESCE(SUM(qty),0) q FROM stock_moves GROUP BY model').all()).results || [];
  const sh = await env.KDB.prepare("SELECT COALESCE(SUM(qty_elmas),0) e, COALESCE(SUM(qty_kristal),0) k FROM orders WHERE status IN ('kargoda','teslim','iade_yolda')").first();
  const rs = await env.KDB.prepare("SELECT COALESCE(SUM(qty_elmas),0) e, COALESCE(SUM(qty_kristal),0) k FROM orders WHERE status IN ('yeni','hazirlaniyor')").first();
  const m = { elmas: 0, kristal: 0 }; for (const r of mv) if (r.model in m) m[r.model] = r.q;
  return { free: { elmas: m.elmas - sh.e - rs.e, kristal: m.kristal - sh.k - rs.k }, pend: (await env.KDB.prepare("SELECT COUNT(*) n FROM orders WHERE status IN ('yeni','hazirlaniyor')").first()).n || 0 };
}
/* ---------- Kristal Bardak paneli (kristalbardak.xyz): ana ekran sayfası için özet ----------
   Panelin salt okunur dışa aktarmasından gelir (müşteri bilgisi yok); rakamlar panelin hesabıdır, Backstage yeniden hesaplamaz. Ana ekran açıkken dakikada bir yenilenir. */
async function kbPanel(env, force) { // ana ekran: Backstage'in hesabı (KDB)
  const today = kpToday(), ym = today.slice(0, 7), pmStart = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 2, 1)).toISOString().slice(0, 10), d59 = kpAdd(today, -59), from = pmStart < d59 ? pmStart : d59;
  try {
    const P = await kpProfit(env, from, today, false), st = await kpStock(env);
    { const q = (k) => env.DB.prepare('SELECT qty FROM products WHERE key=?1').bind(k).first(); const [qe, qk] = await Promise.all([q(KP_PKEY.elmas), q(KP_PKEY.kristal)]); if (qe && qk) st.free = { elmas: qe.qty, kristal: qk.qty }; } // tek stok: Lilya'daki ürünler
    const sum = (f, t) => { const o = { revenue: 0, profit: 0, ads: 0, n: 0 }; for (const d in P.days) if (d >= f && d <= t) { o.revenue += P.days[d].revenue; o.profit += P.days[d].profit; o.ads += P.days[d].ads; o.n += P.days[d].orders; } o.revenue = kpR2(o.revenue); o.profit = kpR2(o.profit); o.ads = kpR2(o.ads); o.margin = o.revenue ? o.profit / o.revenue * 100 : null; return o; };
    const dom = +today.slice(8, 10), last = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 1, 0)).getUTCDate(), pmEnd = pmStart.slice(0, 8) + String(Math.min(dom, last)).padStart(2, '0');
    let recent = []; try { const sK = await kpSettings(env); recent = ((await env.KDB.prepare('SELECT id,created_at,order_date,customer_name,channel,status,pack_1,pack_2,pack_6,qty_elmas,qty_kristal,amount_tl,sr_fee,sr_desi,sr_ifee,free_reason FROM orders ORDER BY id DESC LIMIT 14').all()).results || []).map(o => { const e = kpEcon(o, sK); return { id: o.id, at: o.created_at, name: o.customer_name || '', ch: o.channel, st: o.status, amt: o.amount_tl, e: o.qty_elmas || 0, k: o.qty_kristal || 0, free: o.free_reason || null, net: e ? e.net : null }; }); } catch (e) {}
    return { ok: true, at: Date.now(), recent, today: sum(today, today), ys: sum(kpAdd(today, -1), kpAdd(today, -1)), month: sum(ym + '-01', today), pm: sum(pmStart, pmEnd), d30: sum(kpAdd(today, -29), today), p30: sum(kpAdd(today, -59), kpAdd(today, -30)), pend: st.pend, stock: { free: st.free }, low: P.s.low_stock };
  } catch (e) { return { ok: false, err: String(e.message || e) }; }
}
async function getSetting(env, k) { const r = await env.DB.prepare('SELECT v FROM settings WHERE k=?1').bind(k).first(); return r ? r.v : null; }
async function getSettings(env, keys) { const out = {}; const { results } = await env.DB.prepare(`SELECT k,v FROM settings WHERE k IN (${keys.map((_, i) => '?' + (i + 1)).join(',')})`).bind(...keys).all(); for (const r of results) out[r.k] = r.v; return out; }
const setStmt = (env, k, v) => env.DB.prepare('INSERT INTO settings(k,v) VALUES(?1,?2) ON CONFLICT(k) DO UPDATE SET v=excluded.v WHERE settings.v IS NOT excluded.v').bind(k, String(v));
async function setSetting(env, k, v) { await setStmt(env, k, v).run(); }
const REV = (env) => env.DB.prepare(`UPDATE settings SET v=CAST(CAST(v AS INTEGER)+1 AS TEXT) WHERE k='rev'`);
const guardStmt = (env, sql, ...b) => env.DB.prepare(`INSERT INTO guard(x) SELECT CASE WHEN ${sql} THEN 1 ELSE NULL END`).bind(...b);
const unguard = (env) => env.DB.prepare('DELETE FROM guard');
/* ---------- Cari: ödeme şekli (vade) ve ödeme planı ---------- */
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const trToday = () => iso(Date.now() + 3 * 3600000).slice(0, 10);
function addDayStr(d, n) { const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }
function addMonthStr(d, n) { const [y, m, dd] = d.split('-').map(Number), t = new Date(Date.UTC(y, m - 1 + n, 1, 12)); const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0, 12)).getUTCDate(); t.setUTCDate(Math.min(dd, last)); return t.toISOString().slice(0, 10); }
function cariTerms(raw) {
  let t = raw; if (typeof t === 'string') { try { t = JSON.parse(t); } catch (e) { t = null; } } t = t || {};
  const kind = ['cash', 'days', 'split', 'pct', 'month'].includes(t.kind) ? t.kind : 'cash', I = (v, d, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(v)) || d));
  return { kind, n: I(t.n, 30, 1, 720), unit: t.unit === 'ay' ? 'ay' : 'gün', parts: I(t.parts, 4, 2, 52), every: I(t.every, 7, 1, 120), first: I(t.first ?? t.every, 7, 0, 365), pct: I(t.pct, 25, 1, 100), wday: I(t.wday, 1, 1, 7), mday: I(t.mday, 15, 1, 31), gap: I(t.gap, 0, 0, 120), note: String(t.note || '').slice(0, 120) };
}
// "40.500,25" / "40500.25" / "-1.200" → sayı (2 basamak)
function cariAmt(v) { if (typeof v === 'number') return r2(v); let t = String(v ?? '').replace(/[^\d,.\-]/g, ''); if (!t) return 0; if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.'); else if ((t.match(/\./g) || []).length > 1 || /\.\d{3}$/.test(t)) t = t.replace(/\./g, ''); return r2(Number(t) || 0); }
const cariCur = (c) => ['USD', 'EUR'].includes(String(c || '').toUpperCase()) ? String(c).toUpperCase() : 'TL';
// Güncel kur (piyasa bandıyla aynı kaynak): 1 USD / 1 EUR kaç TL
async function fxRates(env) { const r = { TL: 1, USD: null, EUR: null }; try { const m = await marketData(env); for (const x of m.items || []) { if (x.id === 'usd') r.USD = x.price; if (x.id === 'eur') r.EUR = x.price; } } catch (e) {} return r; }
/* ============ Ödemelerim (bağımsız ödeme takibi: kira, kredi, kredi kartı, taksit) ============ */
const ymAdd = (ym, n) => { let [y, m] = ym.split('-').map(Number); m += n; while (m > 12) { m -= 12; y++; } while (m < 1) { m += 12; y--; } return `${y}-${String(m).padStart(2, '0')}`; };
const ymDue = (ym, day) => { const [y, m] = ym.split('-').map(Number), last = new Date(Date.UTC(y, m, 0)).getUTCDate(); return `${ym}-${String(Math.min(Math.max(1, day || 1), last)).padStart(2, '0')}`; };
const PAY_KINDS = ['fixed', 'loan', 'card', 'once'], PAY_MIN_YM = '2026-09'; /* bu aydan önceki aylar hiç oluşturulmaz / gösterilmez */
async function payEnsure(env) {
  const { results: P } = await env.DB.prepare('SELECT * FROM pay_plan WHERE active=1').all(); const until = ymAdd(trToday().slice(0, 7), 1), st = []; /* gelecekten yalnız bir sonraki ay; ay ilerledikçe yenisi açılır */
  const { results: have } = await env.DB.prepare('SELECT plan_id, ym FROM pay_inst').all(); const H = new Set(have.map(x => x.plan_id + '|' + x.ym));
  for (const p of P) { const months = [];
    if (p.kind === 'once') months.push([p.start_ym, '']);
    else if (p.kind === 'loan') { const n0 = p.n_start || 1, N = p.n_total || n0; for (let i = 0; n0 + i <= N; i++) { const ym = ymAdd(p.start_ym, i); if (ym > until) break; months.push([ym, `${n0 + i}/${N}`]); } }
    else for (let ym = p.start_ym; ym <= until; ym = ymAdd(ym, 1)) months.push([ym, '']);
    for (const [ym, label] of months) if (ym >= PAY_MIN_YM && !H.has(p.id + '|' + ym)) st.push(env.DB.prepare('INSERT OR IGNORE INTO pay_inst(plan_id, ym, due, label, amount, min_amt, paid) VALUES(?1,?2,?3,?4,?5,?6,0)').bind(p.id, ym, ymDue(ym, p.day), label, p.kind === 'card' ? null : p.amount, p.kind === 'card' ? null : p.min_amt)); }
  for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
}
const payNum = (v) => { if (v === null || v === undefined || v === '') return null; const n = typeof v === 'number' ? v : Number(String(v).replace(/\s/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.')); return Number.isFinite(n) ? r2(n) : null; };
async function payApi(env, path, body) {
  const today = trToday(), thisYm = today.slice(0, 7);
  if (path === '/api/pay/list') {
    await payEnsure(env);
    const { results: P } = await env.DB.prepare('SELECT * FROM pay_plan WHERE active=1 OR id IN (SELECT plan_id FROM pay_inst WHERE deleted=0 AND paid>0) ORDER BY name').all();
    await env.DB.prepare('UPDATE pay_inst SET deleted=1 WHERE deleted=0 AND ym < ?1').bind(PAY_MIN_YM).run();
    const { results: I } = await env.DB.prepare('SELECT * FROM pay_inst WHERE deleted=0 AND ym >= ?1 AND ym <= ?2 ORDER BY due, id').bind(PAY_MIN_YM, ymAdd(thisYm, 1)).all();
    const pm = new Map(P.map(p => [p.id, p])), wk = ymDue(thisYm, 1) && new Date(Date.parse(today + 'T12:00:00Z') + 7 * 86400000).toISOString().slice(0, 10);
    const S = { todayN: 0, todayTL: 0, lateN: 0, lateTL: 0, weekN: 0, weekTL: 0, noAmtN: 0 }, items = [];
    for (const x of I) { const p = pm.get(x.plan_id); if (!p) continue; const amt = Number(x.amount) || 0, mn = Number(x.min_amt) || 0, paid = Number(x.paid) || 0;
      const done = x.ptype === 'full' || (amt > 0 && paid >= amt - 0.009) || (x.amount !== null && amt === 0 && x.ptype), minDone = x.ptype === 'min' && paid >= mn - 0.009 && mn > 0, open = !done && !minDone, need = r2(Math.max(0, (mn > 0 && !paid ? mn : amt) - paid));
      const st = done ? 'paid' : minDone ? 'min' : paid > 0 ? 'part' : x.due < today ? 'late' : x.due === today ? 'today' : 'wait';
      if (open && x.due < today) { S.lateN++; S.lateTL = r2(S.lateTL + need); } else if (open && x.due === today) { S.todayN++; S.todayTL = r2(S.todayTL + need); } else if (open && x.due <= wk) { S.weekN++; S.weekTL = r2(S.weekTL + need); }
      if (p.kind === 'card' && x.amount === null && x.due <= wk && x.due >= today) S.noAmtN++;
      items.push({ ...x, name: p.name, cat: p.cat, kind: p.kind, st }); }
    return json({ ok: true, today, plans: P, items, sum: S });
  }
  if (path === '/api/pay/plan') {
    const id = intOr(body.id, 0), name = String(body.name || '').trim().slice(0, 80); if (!name) return bad('Ödeme adı yaz.');
    const kind = PAY_KINDS.includes(body.kind) ? body.kind : 'fixed', cat = String(body.cat || '').trim().slice(0, 30), day = Math.min(31, Math.max(1, intOr(body.day, 1))), amount = payNum(body.amount), min = payNum(body.min), note = String(body.note || '').trim().slice(0, 160);
    const start = /^\d{4}-\d{2}$/.test(body.start_ym || '') ? body.start_ym : thisYm, nTot = kind === 'loan' ? Math.max(1, intOr(body.n_total, 1)) : null, nSt = kind === 'loan' ? Math.min(nTot, Math.max(1, intOr(body.n_start, 1))) : null;
    if (kind !== 'card' && !(amount > 0)) return bad('Tutar gir.');
    if (!id) { const r = await env.DB.prepare('INSERT INTO pay_plan(name, cat, kind, day, amount, min_amt, start_ym, n_total, n_start, note, active, created_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,1,?11) RETURNING id').bind(name, cat, kind, day, amount, min, start, nTot, nSt, note, iso()).first(); const pid = r && r.id;
      await payEnsure(env); if (kind === 'card' && (amount !== null || min !== null)) await env.DB.prepare('UPDATE pay_inst SET amount=?1, min_amt=?2 WHERE plan_id=?3 AND ym=?4').bind(amount, min, pid, start).run(); if (note && kind !== 'once') {} return json({ ok: true, id: pid }); }
    const old = await env.DB.prepare('SELECT * FROM pay_plan WHERE id=?1').bind(id).first(); if (!old) return bad('Ödeme bulunamadı.');
    await env.DB.prepare('UPDATE pay_plan SET name=?1, cat=?2, kind=?3, day=?4, amount=?5, min_amt=?6, n_total=?7, n_start=?8, note=?9, start_ym=?10 WHERE id=?11').bind(name, cat, kind, day, amount, min, nTot, nSt, note, start, id).run();
    // ileriki ödenmemiş aylar yeni gün/tutara göre güncellenir; taksit sayısı azaldıysa fazlası silinir
    const { results: F } = await env.DB.prepare('SELECT id, ym FROM pay_inst WHERE plan_id=?1 AND deleted=0 AND COALESCE(paid,0)=0 AND ym >= ?2').bind(id, thisYm).all(); const st = [];
    for (const f of F) { if (kind === 'once' && f.ym !== start) { st.push(env.DB.prepare('UPDATE pay_inst SET deleted=1 WHERE id=?1').bind(f.id)); continue; }
      if (kind === 'loan') { const k = (Number(f.ym.slice(0, 4)) - Number(start.slice(0, 4))) * 12 + Number(f.ym.slice(5)) - Number(start.slice(5)); if (nSt + k > nTot || k < 0) { st.push(env.DB.prepare('UPDATE pay_inst SET deleted=1 WHERE id=?1').bind(f.id)); continue; } st.push(env.DB.prepare('UPDATE pay_inst SET label=?1 WHERE id=?2').bind(`${nSt + k}/${nTot}`, f.id)); }
      st.push(env.DB.prepare(`UPDATE pay_inst SET due=?1${kind === 'card' ? '' : ', amount=?3, min_amt=?4'} WHERE id=?2`).bind(...(kind === 'card' ? [ymDue(f.ym, day), f.id] : [ymDue(f.ym, day), f.id, amount, min]))); }
    for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90)); await payEnsure(env); return json({ ok: true, id });
  }
  if (path === '/api/pay/plandel') { const id = intOr(body.id, 0); await env.DB.batch([env.DB.prepare('UPDATE pay_plan SET active=0 WHERE id=?1').bind(id), env.DB.prepare('UPDATE pay_inst SET deleted=1 WHERE plan_id=?1 AND COALESCE(paid,0)=0' + (body.all ? '' : ' AND ym >= ?2')).bind(...(body.all ? [id] : [id, thisYm]))]); return json({ ok: true }); }
  if (path === '/api/pay/inst') { const id = intOr(body.id, 0), x = await env.DB.prepare('SELECT * FROM pay_inst WHERE id=?1').bind(id).first(); if (!x) return bad('Kayıt bulunamadı.');
    const due = /^\d{4}-\d{2}-\d{2}$/.test(body.due || '') ? body.due : x.due, amount = 'amount' in body ? payNum(body.amount) : x.amount, min = 'min' in body ? payNum(body.min) : x.min_amt, note = 'note' in body ? String(body.note || '').trim().slice(0, 160) : x.note;
    await env.DB.prepare('UPDATE pay_inst SET due=?1, amount=?2, min_amt=?3, note=?4 WHERE id=?5').bind(due, amount, min, note, id).run(); return json({ ok: true }); }
  if (path === '/api/pay/pay') { const id = intOr(body.id, 0), x = await env.DB.prepare('SELECT * FROM pay_inst WHERE id=?1').bind(id).first(); if (!x) return bad('Kayıt bulunamadı.'); const t = body.type;
    if (t === 'undo') { await env.DB.prepare('UPDATE pay_inst SET paid=0, ptype=NULL, paid_at=NULL WHERE id=?1').bind(id).run(); return json({ ok: true }); }
    const amt = Number(x.amount) || 0, mn = Number(x.min_amt) || 0, v = t === 'full' ? amt : t === 'min' ? mn : payNum(body.amount);
    if (t === 'min' && !(mn > 0)) return bad('Asgari tutar girilmemiş.'); if (t === 'part' && !(v > 0)) return bad('Ödenen tutarı yaz.'); if (t === 'full' && x.amount === null) return bad('Önce tutarı gir.');
    const paid = t === 'part' ? r2((Number(x.paid) || 0) + v) : v, pt = t === 'part' ? (amt > 0 && paid >= amt - 0.009 ? 'full' : mn > 0 && paid >= mn - 0.009 ? 'min' : 'part') : t;
    await env.DB.prepare('UPDATE pay_inst SET paid=?1, ptype=?2, paid_at=?3 WHERE id=?4').bind(paid, pt, today, id).run(); return json({ ok: true }); }
  if (path === '/api/pay/instdel') { await env.DB.prepare('UPDATE pay_inst SET deleted=1 WHERE id=?1').bind(intOr(body.id, 0)).run(); return json({ ok: true }); }
  if (path === '/api/pay/import') {
    // Excel satırları: ad, kategori, son ödeme tarihi, asgari, tutar, ödenen, açıklama → ödeme türü tahmin edilir
    const rows = (Array.isArray(body.rows) ? body.rows : []).slice(0, 300), { results: ex } = await env.DB.prepare('SELECT LOWER(TRIM(name)) n FROM pay_plan WHERE active=1').all(), have = new Set(ex.map(x => x.n)); let added = 0, skipped = [], once = [];
    for (const r of rows) { const name = String(r.name || '').trim().replace(/\s+/g, ' ').slice(0, 80); if (!name || !/^\d{4}-\d{2}-\d{2}$/.test(r.date || '')) continue; if (have.has(name.toLocaleLowerCase('tr-TR')) || have.has(name.toLowerCase())) { skipped.push(name); continue; }
      const catU = String(r.cat || '').toLocaleUpperCase('tr-TR').trim(), note0 = String(r.note || '').trim(), nm = /(\d{1,3})\s*\/\s*(\d{1,3})/.exec(note0), amount = payNum(r.amount), min = payNum(r.min), paid = payNum(r.paid) || 0;
      const kind = nm && +nm[1] <= +nm[2] ? 'loan' : /K\.?\s*KART|KRED[İI] KART/.test(catU) ? 'card' : /K[İI]RA|AİDAT|AIDAT|ABONE|FATURA/.test(catU) ? 'fixed' : 'once';
      const cat = /K\.?\s*KART/.test(catU) ? 'Kredi kartı' : /KRED/.test(catU) ? 'Kredi' : /K[İI]RA/.test(catU) ? 'Kira' : /TAKS/.test(catU) ? 'Taksit' : catU ? catU.charAt(0) + catU.slice(1).toLocaleLowerCase('tr-TR') : 'Diğer';
      const isFull = /TAM\s*ÖDEND/i.test(note0), isMin = /M[İI]N\.?\s*ÖDEND|ASGAR[İI]\s*ÖDEND/i.test(note0), note = note0.replace(/TAM\s*ÖDENDİ|M[İI]N\.?\s*ÖDENDİ|ASGAR[İI]\s*ÖDENDİ/gi, '').replace(/\d{1,3}\s*\/\s*\d{1,3}\s*TAKS[İI]T/i, '').trim();
      const ym = r.date.slice(0, 7), day = Number(r.date.slice(8, 10)), plAmt = kind === 'fixed' && min > 0 ? min : amount;
      const res = await env.DB.prepare('INSERT INTO pay_plan(name, cat, kind, day, amount, min_amt, start_ym, n_total, n_start, note, active, created_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,1,?11) RETURNING id').bind(name, cat, kind, day, kind === 'card' ? null : plAmt, kind === 'card' || kind === 'fixed' ? null : (min && min !== amount ? min : null), ym, kind === 'loan' ? +nm[2] : null, kind === 'loan' ? +nm[1] : null, kind === 'fixed' ? '' : note, iso()).first();
      const pid = res && res.id; await payEnsure(env);
      const ptype = isFull ? 'full' : isMin ? 'min' : paid > 0 ? (amount > 0 && paid >= amount ? 'full' : min > 0 && paid >= min ? 'min' : 'part') : null, pv = isFull ? (amount || paid) : isMin ? (paid || min) : paid;
      await env.DB.prepare('UPDATE pay_inst SET amount=?1, min_amt=?2, note=?3, paid=?4, ptype=?5, paid_at=?6, due=?7 WHERE plan_id=?8 AND ym=?9').bind(amount, min && min !== amount ? min : (kind === 'card' ? min : null), note, pv || 0, ptype, ptype ? today : null, r.date, pid, ym).run();
      have.add(name.toLocaleLowerCase('tr-TR')); added++; if (kind === 'once') once.push(name); }
    return json({ ok: true, added, skipped, once });
  }
  return bad('Bilinmeyen işlem.', 404);
}
async function cariListResp(env) {
    // CARİLER: tedarikçi başına cariye işlenmiş alışlar (borç) − ödemeler = kalan borç; ödeme şekline göre vadesi gelenler uyarı olarak döner
    const all = await cariLoad(env), today = trToday(), list = [], alerts = [], dues = [], hist = [], fx = all.some(c => c.cur !== 'TL') ? await fxRates(env) : { TL: 1 };
    for (const c of all) { const sc = cariSchedule(c, today), rate = fx[c.cur] || null, T = (v) => rate ? r2(v * rate) : null;
      for (const x of [...sc.items, ...sc.inc]) { x.cur = c.cur; x.leftTL = T(x.left); x.amountTL = T(x.amount); }
      list.push({ cur: c.cur, rate, balTL: T(c.bal), overdueTL: T(sc.overdue), dueTodayTL: T(sc.today), dueWeekTL: T(sc.week), supplier: c.supplier, terms: c.terms, buys: c.buys.length, buy: c.buy, pays: c.pays.length, paid: c.paid, bal: c.bal, last: c.last, next: sc.next, overdue: sc.overdue, dueToday: sc.today, dueWeek: sc.week });
      for (const x of sc.items) { if (x.left > 0.004 && x.due <= addDayStr(today, 7)) alerts.push({ supplier: c.supplier, ...x }); if (x.left > 0.004 && x.due <= addDayStr(today, 100)) dues.push({ supplier: c.supplier, due: x.due, left: x.left, cur: c.cur, leftTL: x.leftTL, label: x.label }); }
      for (const x of sc.inc) if (x.left > 0.004 && x.due <= addDayStr(today, 100)) dues.push({ supplier: c.supplier, due: x.due, left: x.left, cur: c.cur, leftTL: x.leftTL, label: x.label, dir: 'in' });
      // Geçmiş haftalar için: son 8 haftanın vadeleri (ödenmiş olanlar dahil)
      for (const x of [...sc.items, ...sc.inc]) if (x.due < today && x.due >= addDayStr(today, -63)) hist.push({ supplier: c.supplier, due: x.due, amount: x.amount, left: x.left, cur: c.cur, amountTL: x.amountTL, dir: x.dir || 'out' }); }
    list.sort((a, b) => (b.overdue + b.dueToday > 0.004) - (a.overdue + a.dueToday > 0.004) || b.bal - a.bal || a.supplier.localeCompare(b.supplier, 'tr'));
    alerts.sort((a, b) => a.due.localeCompare(b.due) || b.left - a.left);
    const sups = (await env.DB.prepare('SELECT name FROM suppliers ORDER BY name').all()).results.map(x => x.name);
    return json({ ok: true, today, list, alerts, dues, hist, suppliers: sups, fx });
}
async function cariLoad(env, only) {
  const w = only ? ' AND supplier=?1 COLLATE NOCASE' : '', B = (st) => only ? st.bind(only) : st;
  const pur = (await B(env.DB.prepare(`SELECT id, supplier, doc_no, doc_date, t, total, units FROM purchases WHERE cari_at IS NOT NULL AND status<>'deleted'${w}`)).all()).results;
  const pay = (await B(env.DB.prepare(`SELECT id, supplier, date, t, amount, method, note FROM sup_pay WHERE deleted=0${w}`)).all()).results;
  const mov = (await B(env.DB.prepare(`SELECT id, supplier, date, t, kind, amount, note, src, items FROM sup_mov WHERE deleted=0${w}`)).all()).results;
  const sups = (await env.DB.prepare('SELECT name, terms, manual, currency FROM suppliers').all()).results, K = (x) => String(x || '').toLocaleLowerCase('tr-TR'), sm = new Map(sups.map(x => [K(x.name), x]));
  const m = new Map(), get = (n) => { const k = K(n); if (!m.has(k)) { const s0 = sm.get(k); m.set(k, { supplier: s0 ? s0.name : n, cur: cariCur(s0 && s0.currency), terms: cariTerms(s0 && s0.terms), buys: [], pays: [], recvs: [] }); } return m.get(k); };
  for (const r of pur) get(r.supplier).buys.push({ id: r.id, doc_no: r.doc_no, units: r.units, date: r.doc_date || String(r.t || '').slice(0, 10), t: r.t || '', amount: r2(r.total) });
  // Eksi tutarlı ödeme = karşı taraftan alınan ödeme (tahsilat): bizim ödemelerimizden düşülür, bakiye artar
  for (const r of pay) { const x = { id: r.id, method: r.method, note: r.note, date: r.date || String(r.t || '').slice(0, 10), t: r.t || '', amount: r2(Math.abs(r.amount)) }; if (Number(r.amount) < 0) get(r.supplier).recvs.push(x); else get(r.supplier).pays.push(x); }
  // Elle girilen hareketler: devir bakiye / borç (+ borç, − alacak) ve alacak (iade, indirim)
  const MK = { open: 'Devir bakiye', debt: 'Borç', credit: 'Alacak', iade: 'İade faturası' };
  for (const r of mov) { const a = r2(r.amount), x = { id: 'm' + r.id, mov: true, label: r.src === 'xls' && r.note ? r.note : [MK[r.kind] || 'Hareket', r.note].filter(Boolean).join(' · '), date: r.date || String(r.t || '').slice(0, 10), t: r.t || '', ...(r.kind === 'iade' ? { iade: true, note: r.note || '', items: (() => { try { return JSON.parse(r.items || '[]'); } catch (e) { return []; } })() } : {}) };
    if (r.kind === 'credit' || r.kind === 'iade' || a < 0) get(r.supplier).pays.push({ ...x, method: MK[r.kind] || 'Alacak', note: r.note, amount: Math.abs(a) }); else get(r.supplier).buys.push({ ...x, amount: a }); }
  if (!only) for (const s0 of sups) if (s0.manual) get(s0.name);
  return [...m.values()].map(c => { c.buy = r2(c.buys.reduce((a, x) => a + x.amount, 0)); c.recv = r2((c.recvs || []).reduce((a, x) => a + x.amount, 0)); c.paid = r2(c.pays.reduce((a, x) => a + x.amount, 0) - c.recv); c.bal = r2(c.buy - c.paid);
    c.last = [...c.buys, ...c.pays, ...(c.recvs || [])].reduce((a, x) => x.date > a ? x.date : a, ''); return c; });
}
// Ödeme planı: her taksitin vadesi, tutarı ve kalanı (ödemeler en eski vadeden başlayarak düşülür). Haftalık % şeklinde her hafta kalan borcun yüzdesi istenir.
function nextWday(d, wd) { let t = Date.parse(d + 'T12:00:00Z'); if (!t) return d; while (new Date(t).getUTCDay() !== wd) t += 86400000; return new Date(t).toISOString().slice(0, 10); }
function cariSchedule(c, today) {
  const T = c.terms, items = [];
  if (T.kind === 'pct') {
    // Her hafta (seçilen gün) o güne kadarki kalan borcun %'si istenir; ödemeler en eski haftadan başlayarak düşülür
    const wdOf = (d) => { const x = new Date(d + 'T12:00:00Z').getUTCDay(); return x === 0 ? 7 : x; };
    const b0 = c.buys.reduce((a, x) => !a || x.date < a ? x.date : a, '');
    if (b0) { let D = addDayStr(b0, 1); while (wdOf(D) !== T.wday) D = addDayStr(D, 1);
      const bs = c.buys.slice().sort((x, y) => x.date.localeCompare(y.date)); let R = 0, n = 0;
      const inst = [];
      while (n++ < 520) { const owed = r2(bs.filter(x => x.date <= D).reduce((a, x) => a + x.amount, 0)), amt = r2((owed - R) * T.pct / 100);
        if (amt > 0.004) { inst.push({ due: D, amount: amt, label: `Haftalık %${T.pct} ödeme` }); R = r2(R + amt); }
        if (D >= today) break; D = addDayStr(D, 7); }
      let pool = c.paid; for (const x of inst) { const p = Math.min(pool, x.amount); pool = r2(pool - p); x.paid = r2(p); x.left = r2(Math.min(x.amount - p, Math.max(0, c.bal))); items.push(x); }
    }
  } else {
    const inst = [];
    for (const b of c.buys.slice().sort((x, y) => x.date.localeCompare(y.date) || x.t.localeCompare(y.t))) {
      const tag = b.mov ? b.label : `Alış #${b.id}${b.doc_no ? ' · ' + b.doc_no : ''}`;
      if (T.kind === 'split') { const per = r2(b.amount / T.parts); for (let i = 0; i < T.parts; i++) inst.push({ due: addDayStr(b.date, T.first + i * T.every), amount: i === T.parts - 1 ? r2(b.amount - per * (T.parts - 1)) : per, label: `${tag} · ${i + 1}/${T.parts}. taksit` }); }
      else if (T.kind === 'month') { // her ayın X'i: faturadan (en az "gap" gün sonra) gelen ilk ayın X'i; ay kısaysa ayın son günü
        const from = addDayStr(b.date, T.gap), [y, mo, dd] = from.split('-').map(Number), on = (yy, mm) => { const last = new Date(Date.UTC(yy, mm, 0, 12)).getUTCDate(); return new Date(Date.UTC(yy, mm - 1, Math.min(T.mday, last), 12)).toISOString().slice(0, 10); };
        let due = on(y, mo); if (due < from) due = on(mo === 12 ? y + 1 : y, mo === 12 ? 1 : mo + 1);
        inst.push({ due, amount: b.amount, label: `${tag} · her ayın ${T.mday}'i`, fixed: 1 }); }
      else if (T.kind === 'days') inst.push({ due: T.unit === 'ay' ? addMonthStr(b.date, T.n) : addDayStr(b.date, T.n), amount: b.amount, label: `${tag} · ${T.n} ${T.unit} vade` });
      else inst.push({ due: b.date, amount: b.amount, label: `${tag} · peşin` });
    }
    // Ödeme günü: vade dolduktan sonraki ilk cuma (vade cumaya denk gelirse o gün)
    for (const x of inst) { x.vade = x.due; if (!x.fixed) x.due = nextWday(x.due, 5); } // "her ayın X'i" tam o gün
    inst.sort((a, b) => a.due.localeCompare(b.due));
    let pool = c.paid; for (const x of inst) { const p = Math.min(pool, x.amount); pool = r2(pool - p); x.paid = r2(p); x.left = r2(x.amount - p); items.push(x); }
  }
  // Karşı taraf bize borçluysa (bakiye eksi): sattıklarımız aynı ödeme şekliyle vadelenir, onun ödemeleri / bizim alışlarımız en eskiden düşülür → beklenen tahsilatlar
  let inc = []; if (c.bal < -0.004 && T.kind !== 'pct') { const rb = c.pays.map(p => ({ ...p, mov: true, label: p.label || p.method || 'Alacak' })); inc = cariSchedule({ terms: T, buys: rb, pays: [], paid: r2(c.buy + (c.recv || 0)), bal: -c.bal }, today).items.map(x => ({ ...x, dir: 'in' })); }
  const wk = addDayStr(today, 7), open = items.filter(x => x.left > 0.004);
  for (const x of items) x.st = x.left <= 0.004 ? 'paid' : x.due < today ? 'late' : x.due === today ? 'today' : x.due <= wk ? 'week' : 'later';
  const sum = (f) => r2(open.filter(f).reduce((a, x) => a + x.left, 0));
  return { items, inc, next: open[0] ? { due: open[0].due, amount: open[0].left, st: open[0].st } : null, overdue: sum(x => x.due < today), today: sum(x => x.due === today), week: sum(x => x.due > today && x.due <= wk) };
}
// Fiş fiyatı maliyete yazılsın mı: eski tarihli fiş yenisinin maliyetini ezmez; aynı tarihte (aynı yüklemede) yüksek fiyat kazanır
function costPick(p, unit, date) {
  const u = Math.round((Number(unit) || 0) * 100) / 100; if (!(u > 0)) return null;
  const c0 = p.cost === null || p.cost === undefined ? null : Number(p.cost), d0 = p.cost_date || '';
  if (c0 !== null && d0 && date && d0 > date) return null;          // mevcut maliyet daha yeni fişten
  if (c0 !== null && d0 && date && d0 === date && c0 >= u) return null; // aynı tarih: yüksek olan kalır
  return u;
}
/* ---------- Shopify kargo / kapıda ödeme kuralları (kullanıcının verdiği, 20.10.2026) ---------- */
const SH_FREE_SHIP = 700, SH_SHIP_FEE = 100, SH_COD_CASH = 50, SH_COD_CARD = 100;
const SURAT_DIRECT_FROM = '2026-10-17T07:00:00.000Z', SURAT_POST_TAX = 0.0235; // 17.10.2026 10:00 (TR) sonrası anlaşmalı Sürat
const suratDirectPrice = (d) => d <= 5 ? 102 : d <= 10 ? 144 : d <= 15 ? 168 : 192; // KDV dahil; 20 desi üstü şimdilik 192
const srSmsFor = (fee, dateIso, cod) => { if (!cod) return 0; const u = fee.srSmsUntil; return (!u || trDay(Date.parse(dateIso)) < u) ? (Number(fee.srSms) || 0) : 0; }; // SMS sadece kapıda ödemeli gönderide (online gönderide Sürat SMS almıyor), iptal tarihine kadar
const srRetFark = (d) => d <= 5 ? 53.74 : d <= 10 ? 75.23 : d <= 15 ? 87.5 : 100; // Sürat 'İade Fark Faturası' (KDV dahil; KÖ Detay: 84× 53,74 · 7× 75,23 · 1× 87,50); 15 desi üstü tahmini
const suratDirectCod = (t) => r2(30 + Math.max(0, Math.ceil((t - 1000) / 100 - 1e-9)) * 1.5); // 0–1000 TL 30 TL, üzerindeki her 100 TL +1,50
/* ---------- PayTR (Shopify online ödemelerin komisyonu): Satış ve İade İşlem Dökümü servisi ---------- */
async function ptCreds(env) { const s = await getSettings(env, ['pt_id', 'pt_key', 'pt_salt']); return { id: env.PAYTR_MERCHANT_ID || s.pt_id || '', key: env.PAYTR_MERCHANT_KEY || s.pt_key || '', salt: env.PAYTR_MERCHANT_SALT || s.pt_salt || '' }; }
const ptTime = (ms) => new Date(ms + 3 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
async function ptList(env, cr, fromMs, toMs) {
  const start = ptTime(fromMs), end = ptTime(toMs);
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(cr.key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(cr.id + start + end + cr.salt)));
  const token = btoa(String.fromCharCode(...sig));
  const r = await fetch('https://www.paytr.com/rapor/islem-dokumu', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ merchant_id: cr.id, start_date: start, end_date: end, paytr_token: token }) });
  const t = await r.text(); let d = null; try { d = JSON.parse(t); } catch (e) {}
  if (!d) throw new Error(`PayTR ${r.status}: ${t.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160)}`);
  if (d.status === 'failed') return [];
  if (d.status !== 'success') throw new Error('PayTR: ' + (d.err_msg || d.reason || JSON.stringify(d).slice(0, 160)));
  const arr = Array.isArray(d.data) ? d.data : Array.isArray(d.transactions) ? d.transactions : Array.isArray(d.islemler) ? d.islemler : Object.values(d).find(v => Array.isArray(v)) || [];
  return arr;
}
const ptNum = (v) => { const t = String(v ?? '').trim(); if (!t) return null; const n = Number(/,\d{1,2}$/.test(t) ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '')); return Number.isFinite(n) ? n : null; };
const ptDay = (t) => { const m = /^(\d{2})\.(\d{2})\.(\d{4})/.exec(String(t || '')); return m ? `${m[3]}-${m[2]}-${m[1]}` : String(t || '').slice(0, 10); };
async function ptPost(cr, url, fields, hashStr) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(cr.key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(hashStr)));
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ merchant_id: cr.id, ...fields, paytr_token: btoa(String.fromCharCode(...sig)) }) });
  const t = await r.text(); let d = null; try { d = JSON.parse(t); } catch (e) {}
  if (!d) throw new Error(`PayTR ${r.status}: ${t.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160)}`);
  if (d.status === 'failed') return { list: [], raw: d };
  if (d.status !== 'success') throw new Error('PayTR: ' + (d.err_msg || JSON.stringify(d).slice(0, 160)));
  const list = Array.isArray(d.data) ? d.data : Object.values(d).filter(v => v && typeof v === 'object').flatMap(v => Array.isArray(v) ? v : Object.values(v).every(x => x && typeof x === 'object') ? Object.values(v) : [v]);
  return { list, raw: d };
}
// Ödeme dökümü (hangi gün ne kadar yattı) + ödeme detayı (o gün yatan para hangi siparişlerin): işlemlere ödeme günü yazılır
// Ödeme detayı satırındaki sipariş no: alan adı merchant_oid / siparis_no / oid; yoksa 32 haneli kod içeren ilk alan
function ptOid(x) { if (!x || typeof x !== 'object') return ''; for (const k of ['merchant_oid', 'siparis_no', 'oid', 'merchant_order_id', 'order_id']) if (x[k]) return String(x[k]).trim();
  for (const v of Object.values(x)) if (typeof v === 'string' && /^[0-9a-z]{20,64}$/i.test(v.trim())) return v.trim(); return ''; }
async function ptPayoutSync(env, cr, maxDetail = 10) {
  const startDay = (await reportStart(env)) || '2026-10-01', today = trToday();
  for (let a = startDay; a <= today; a = addDayStr(a, 31)) { const b = addDayStr(a, 30) > today ? today : addDayStr(a, 30);
    const { list } = await ptPost(cr, 'https://www.paytr.com/rapor/odeme-dokumu/', { start_date: a, end_date: b }, cr.id + a + b + cr.salt);
    const st = list.filter(x => x && (x.date_paid || x.tarih)).map(x => env.DB.prepare('INSERT INTO pt_payout(day, sales, ret, net, at) VALUES(?1,?2,?3,?4,?5) ON CONFLICT(day) DO UPDATE SET sales=excluded.sales, ret=excluded.ret, net=excluded.net, at=excluded.at').bind(ptDay(String(x.date_paid || x.tarih)).slice(0, 10), ptNum(x.sales), ptNum(x.return), ptNum(x.net), iso()));
    for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90)); }
  const days = (await env.DB.prepare('SELECT day FROM pt_payout WHERE detailed=0 ORDER BY day LIMIT ?1').bind(maxDetail).all()).results; let linked = 0;
  for (const { day } of days) { const { list } = await ptPost(cr, 'https://www.paytr.com/rapor/odeme-detayi/', { date: day }, cr.id + day + cr.salt);
    const oids = [...new Set(list.flat(4).map(ptOid).filter(Boolean))]; // detay iç içe liste olarak geliyor: [[{merchant_oid…}]]
    const st = oids.map(id => env.DB.prepare('UPDATE paytr_tx SET paid_day=?2 WHERE siparis_no=?1').bind(id, day)); linked += st.length;
    // detay boş geldiyse (PayTR henüz hazırlamamış) gün tekrar denenir; 5 günden eskiyse bırakılır
    if (oids.length || day < addDayStr(today, -5)) st.push(env.DB.prepare('UPDATE pt_payout SET detailed=1 WHERE day=?1').bind(day)); for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90)); }
  return { linked };
}
async function ptSync(env, maxWin = 8) {
  const cr = await ptCreds(env); if (!cr.id || !cr.key || !cr.salt) return null;
  const s0 = await getSettings(env, ['pt_cursor', 'report_start']); const startDay = /^\d{4}-\d{2}-\d{2}$/.test(s0.report_start || '') ? s0.report_start : '2026-10-01';
  let cur = Number(s0.pt_cursor) || Date.parse(startDay + 'T00:00:00+03:00'); const now = Date.now(); let n = 0, w = 0;
  cur = Math.min(cur, now - 2 * 86400000); // son 2 gün her seferinde yeniden okunur (geç düşen işlemler)
  while (cur < now && w < maxWin) { const to = Math.min(cur + 3 * 86400000 - 1000, now);
    const L = await ptList(env, cr, cur, to); w++;
    const st = L.map(x => { const sn = String(x.siparis_no ?? x.merchant_oid ?? '').trim(), tip = String(x.islem_tipi || '').trim(), tutar = ptNum(x.islem_tutari), tarih = ptDay(x.islem_tarihi);
      return env.DB.prepare('INSERT INTO paytr_tx(k, siparis_no, tip, tutar, kesinti, net, oran, tarih, odeme_tipi, at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10) ON CONFLICT(k) DO UPDATE SET kesinti=excluded.kesinti, net=excluded.net, oran=excluded.oran, at=excluded.at')
        .bind([sn, tip, tutar, tarih].join('|'), sn, tip, tutar, ptNum(x.kesinti_tutari), ptNum(x.net_tutar), ptNum(x.kesinti_orani), tarih, String(x.odeme_tipi || ''), iso()); });
    for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90)); n += st.length; cur = to + 1000; }
  let pay = null; try { pay = await ptPayoutSync(env, cr); } catch (e) { await setSetting(env, 'pt_pay_err', iso() + ' · ' + String(e.message || e).slice(0, 200)); }
  await env.DB.batch([setStmt(env, 'pt_cursor', String(cur)), setStmt(env, 'pt_sync_at', iso()), setStmt(env, 'pt_err', ''), ...(n ? [env.DB.prepare('DELETE FROM daily_stats WHERE day >= ?1').bind(startDay), setStmt(env, 'home_cache', ''), REV(env)] : [])]);
  return { n, windows: w, done: cur >= now, pay };
}
/* ---------- Basit Kargo (17.10.2026 10:00'a kadarki Shopify gönderileri) ---------- */
const BK_CUTOFF = '2026-10-17T10:00', BK_CUTOFF_MS = Date.parse('2026-10-17T07:00:00Z');
const bkTime = (ms) => new Date(ms + 3 * 3600000).toISOString().slice(0, 19); // Türkiye saati, YYYY-MM-DDTHH:mm:ss
async function bkCall(env, method, path, body) {
  const tok = env.BASIT_KARGO_TOKEN || (await getSetting(env, 'bk_token')); if (!tok) throw new Error('Basit Kargo bağlı değil.');
  const r = await fetch('https://basitkargo.com/api' + path, { method, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json', Accept: 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const txt = await r.text(); let data = null; try { data = JSON.parse(txt); } catch (e) {}
  if (!r.ok) throw new Error((data && (data.message || data.error || data.detail)) || `HTTP ${r.status} ${txt.slice(0, 120)}`);
  return { list: data, pages: Number(r.headers.get('X-Total-Pages')) || null, total: Number(r.headers.get('X-Total-Count')) || null };
}
// Teslim tarihi metnini/sayısını Türkiye günü (YYYY-MM-DD) yapar: '20.10.2026 14:30', '2026-10-20 14:30', ISO, epoch ms/sn, Excel seri no
function dlvDay(v) { if (v === null || v === undefined || v === '') return null; if (typeof v === 'bigint') v = Number(v);
  if (typeof v === 'number' || /^\d+(\.\d+)?$/.test(String(v).trim())) { const n = Number(v); if (n > 1e12) return trDay(n); if (n > 1e9) return trDay(n * 1000); if (n > 40000 && n < 60000) return new Date(Math.round((n - 25569) * 86400000)).toISOString().slice(0, 10); return null; }
  const t = String(v).trim(); let m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})/.exec(t); if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(t) || /^\d{4}-\d{2}-\d{2}[ ]\d/.test(t)) return t.slice(0, 10); const ms = Date.parse(t); return ms > 1e12 ? trDay(ms) : null; }
// Basit Kargo gönderisinde teslim zamanı: 'deliver…' adlı tarih alanı ya da durum geçmişinde TESLİM/DELIVERED satırının zamanı
function bkDelivered(o) { const out = []; const walk = (x, d) => { if (!x || typeof x !== 'object' || d > 4) return; if (Array.isArray(x)) { x.forEach(y => walk(y, d + 1)); return; }
    const stt = Object.entries(x).find(([k, v]) => /status|durum|state/i.test(k) && typeof v === 'string' && /DELIVERED|TESL[İI]M ?ED[İI]LD[İI]|TESLIM_EDILDI|COMPLETED/i.test(v));
    for (const [k, v] of Object.entries(x)) { if (v && typeof v === 'object') { walk(v, d + 1); continue; }
      if (/deliver/i.test(k) && !/address|adres|type|fee|price|estimat|plan|expect|count|method/i.test(k)) { const dd = dlvDay(v); if (dd) out.push(dd); }
      else if (stt && /time|date|tarih|created/i.test(k)) { const dd = dlvDay(v); if (dd) out.push(dd); } } };
  walk(o, 0); return out.sort().pop() || null; }
// Sürat kapıda tahsilatı: perşembe–çarşamba haftası; çarşambaya kadar (dahil) teslim edilenler 8 gün sonraki perşembe yatar
// (ör. 21.10 çarşambaya kadar → 29.10; 22.10'dan sonra → 5.11). Ödeme günü resmi tatile denk gelirse önceki iş günü (29 Ekim → 28 Ekim)
const TR_HOLI = new Set(['01-01', '04-23', '05-01', '05-19', '07-15', '08-30', '10-29', '2026-03-20', '2026-05-27', '2026-05-28', '2026-05-29', '2027-03-09', '2027-03-10', '2027-05-16', '2027-05-17', '2027-05-18', '2027-05-19']);
// Sürat kapıda ödeme aktarımı (Ferhat, 01.12.2026): nakit → teslimden sonraki ilk perşembe; kredi kartı → ondan bir sonraki perşembe. Tatilse sonraki iş günü.
// Sürat kapıda ödeme: nakit → teslimden sonraki ilk perşembe; kart (POS) → teslimden 30 gün geçtikten sonraki ilk perşembe (30. gün perşembeyse bir sonraki). Ekstre 01.12.2026: 22–26.10 POS → 26.11, 27.10 → 26.11'de yatmadı
function srPayDay(d, card) { if (!d) return null; let t = Date.parse(d + 'T12:00:00Z'); if (!t) return null; const D = 86400000;
  if (card) t += 30 * D; t += (((4 - new Date(t).getUTCDay() + 7) % 7) || 7) * D;
  while (trOff(t)) t += D; /* tatilse SONRAKİ iş günü (29.10.2026 perşembe tatil → 30.10 cuma yattı) */ return new Date(t).toISOString().slice(0, 10); }
function trOff(ms) { const x = new Date(ms), k = x.toISOString().slice(0, 10); return x.getUTCDay() === 0 || x.getUTCDay() === 6 || TR_HOLI.has(k) || TR_HOLI.has(k.slice(5)); }
// PayTR: teslimden 7 gün geçtikten sonraki ilk iş günü (22.10 teslim → 30.10; 23.10 teslim → 31.10 cumartesi → 2.11)
// PayTR (22.10.2026, PayTR'den alınan bilgi): sipariş tarihinden 10 takvim günü valör; para 11. gün yatar, o gün iş günü değilse sonraki ilk iş günü
function ptDueFromOrder(d) { if (!d) return null; let t = Date.parse(d + 'T12:00:00Z'); if (!t) return null; t += 11 * 86400000; while (trOff(t)) t += 86400000; return new Date(t).toISOString().slice(0, 10); }
function ptPayDay(d) { if (!d) return null; let t = Date.parse(d + 'T12:00:00Z'); if (!t) return null; t += 8 * 86400000; while (trOff(t)) t += 86400000; return new Date(t).toISOString().slice(0, 10); }
// Trendyol: vade teslimden 28 gün; ödeme vadeden sonraki ilk pazartesi ya da perşembe. O gün resmi tatilse sonraki ilk iş günü.
// (Erken ödeme alınan siparişler salı/cuma yatar; onların günü Trendyol ekstresinden gelir.)
function tyPayDay(d) { if (!d) return null; const t = Date.parse(d + 'T12:00:00Z'); return t ? tyPayout(new Date(t + 28 * 86400000).toISOString().slice(0, 10)) : null; }
// Vade tarihinden ödeme gününe: vadeye denk gelen ya da sonraki ilk pazartesi/perşembe; tatilse sonraki iş günü
function tyPayout(d) { if (!d) return null; let t = Date.parse(d + 'T12:00:00Z'); if (!t) return null; for (let i = 0; i < 7; i++) { const w = new Date(t).getUTCDay(); if (w === 1 || w === 4) break; t += 86400000; } while (trOff(t)) t += 86400000; return new Date(t).toISOString().slice(0, 10); }
// Erken ödeme bedeli faturaları: fatura tarihine en yakın (±3, yoksa ±7 gün) erken ödemeye (ödeme emri) bağlanır.
// Yalnızca hakediş mutabakatında o ödeme gününün yanında gösterilir; kâr hesabı değişmez (fatura, fatura tarihine göre "Diğer Trendyol kesintileri"nde kalır).
const EARLY_RE = /erken|early/i;
async function tyEarlyAlloc(env) {
  const rs = (await reportStart(env)) || '2026-10-01', D = 86400000;
  const [iR, sR, aR] = await env.DB.batch([env.DB.prepare(`SELECT id, date, amount, type, descr FROM fin_misc WHERE order_no IS NULL AND amount > 0 AND date >= ?1 ORDER BY date`).bind(iso(Date.parse(rs + 'T00:00:00+03:00') - 45 * D)),
    env.DB.prepare('SELECT order_no, type, tx_ms, due_ms, net, po FROM ty_set'), env.DB.prepare('SELECT order_no, MIN(delivered) d FROM audit_pkg WHERE delivered IS NOT NULL GROUP BY order_no')]);
  const inv = iR.results.filter(x => EARLY_RE.test(String(x.type || '') + ' ' + String(x.descr || ''))), dl = new Map(aR.results.map(x => [x.order_no, x.d]));
  const O = new Map(); for (const x of sR.results) { const g = O.get(x.order_no) || { no: x.order_no, net: 0, po: null, sale: null, due: null }; g.net += x.net || 0; if (x.po) g.po = x.po; if (x.type === 'Sale') { if (x.tx_ms && (!g.sale || x.tx_ms < g.sale)) g.sale = x.tx_ms; if (x.due_ms && (!g.due || x.due_ms > g.due)) g.due = x.due_ms; } O.set(x.order_no, g); }
  const G = new Map(); for (const g of O.values()) { if (!g.po || g.net <= 0) continue; const tyDue = g.due ? trDay(g.due) : null, rule = tyPayDay(dl.get(g.no) || (g.sale ? trDay(g.sale) : null));
    const e = G.get(g.po) || { po: g.po, day: null, n: 0, early: 0 }; if (tyDue && (!e.day || tyDue > e.day)) e.day = tyDue; e.n++; if (tyDue && rule && tyDue < rule) e.early++; G.set(g.po, e); }
  const groups = [...G.values()].filter(g => g.day && g.early), used = new Set(), rows = [];
  for (const x of inv) { const d0 = Date.parse(String(x.date).slice(0, 10) + 'T12:00:00Z'); let best = null;
    for (const lim of [3, 7]) { for (const g of groups) { if (used.has(g.po)) continue; const dd = Math.abs(Date.parse(g.day + 'T12:00:00Z') - d0) / D; if (dd > lim) continue; if (!best || dd < best.dd || (dd === best.dd && g.early > best.g.early)) best = { g, dd }; } if (best) break; }
    if (best) used.add(best.g.po); rows.push([x.id, x.amount, best ? 1 : 0, best ? best.g.po : null, best ? best.g.day : String(x.date).slice(0, 10), best ? best.g.early : 0]); }
  const st = [env.DB.prepare('DELETE FROM ty_early_inv'), ...rows.map(a => env.DB.prepare('INSERT OR REPLACE INTO ty_early_inv(id, amount, matched, po, day, n, at) VALUES(?1,?2,?3,?4,?5,?6,?7)').bind(...a, iso()))];
  for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
  return { invoices: inv.length, matched: rows.filter(a => a[2]).length };
}
// Trendyol cari ekstresi (satış/iade/indirim satırları, vade tarihi) ve hakediş ödemeleri rapor başlangıcından itibaren 14 günlük dilimlerle okunur
async function tySettleSync(env, maxWin = 2) {
  const sid = env.TRENDYOL_SELLER_ID; if (!sid) return null; const rs = (await reportStart(env)) || '2026-10-01', now = Date.now(), D = 86400000;
  let cur = Number(await getSetting(env, 'ty_settle_cur')) || Date.parse(rs + 'T00:00:00+03:00') - 3 * D; let w = 0, n = 0, po = 0;
  while (cur < now && w < maxWin) { const to = Math.min(cur + 14 * D, now); w++; const st = [];
    for (const type of FIN_TYPES.split(',')) { for (let page = 0; page < 20; page++) {
      const r = await ty(env, `finance/che/sellers/${sid}/settlements`, { transactionType: type, startDate: cur, endDate: to, page, size: 1000, supplierId: sid });
      for (const x of (r.content || [])) { if (!x.orderNumber) continue; n++; const amt = (Number(x.credit) || 0) - (Number(x.debt) || 0);
        st.push(env.DB.prepare('INSERT INTO ty_set(id, order_no, type, tx_ms, due_ms, net, amt, po, at, period) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10) ON CONFLICT(id) DO UPDATE SET due_ms=excluded.due_ms, net=excluded.net, amt=excluded.amt, po=excluded.po, at=excluded.at, period=excluded.period')
          .bind(String(x.id || [type, x.orderNumber, x.transactionDate, x.barcode, amt].join('|')), String(x.orderNumber), type, Number(x.transactionDate) || null, Number(x.paymentDate) || null, Number(x.sellerRevenue) || 0, amt, x.paymentOrderId ? String(x.paymentOrderId) : null, iso(), Number(x.paymentPeriod) || null)); }
      if (page + 1 >= (r.totalPages || 0)) break; } }
    try { for (let page = 0; page < 10; page++) { const r = await ty(env, `finance/che/sellers/${sid}/otherfinancials`, { transactionType: 'PaymentOrder', startDate: cur, endDate: to, page, size: 500, supplierId: sid });
      for (const x of (r.content || [])) { po++; st.push(env.DB.prepare('INSERT INTO ty_po(id, day, amount, descr, at) VALUES(?1,?2,?3,?4,?5) ON CONFLICT(id) DO UPDATE SET day=excluded.day, amount=excluded.amount, descr=excluded.descr, at=excluded.at')
        .bind(String(x.id || x.paymentOrderId || [x.transactionDate, x.debt, x.credit].join('|')), trDay(Number(x.transactionDate) || now), r2(Math.abs((Number(x.debt) || 0) - (Number(x.credit) || 0))), String(x.description || x.transactionType || '').slice(0, 120), iso())); }
      if (page + 1 >= (r.totalPages || 0)) break; } } catch (e) { await setSetting(env, 'ty_po_err', iso() + ' · ' + String(e.message || e).slice(0, 160)); }
    for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
    cur = to >= now ? now - 50 * D : to + 1; if (to >= now) break; } /* bitince son 50 gün baştan: teslimden ~28-35 gün sonra yapılan ödemenin 'ödeme numarası' eski satırlara da yazılsın */
  await env.DB.batch([setStmt(env, 'ty_settle_cur', String(cur)), setStmt(env, 'ty_settle_at', iso())]);
  let early = null; try { early = await tyEarlyAlloc(env); } catch (e) { await setSetting(env, 'ty_early_err', iso() + ' · ' + String(e.message || e).slice(0, 160)); }
  return { windows: w, rows: n, po, early };
}
function bkRow(o) {
  const c = o.content || {}, pi = o.priceInfo || {}, ci = o.codInfo || {}, sh = o.shipmentInfo || {}, N = (v) => v === null || v === undefined || v === '' ? null : Number(v);
  const no = String(o.orderNumber || c.code || o.foreignCode || o.code || '').replace(/\D/g, ''); // orderNumber = Shopify sipariş no (2002); content.code Shopify'ın iç kimliği
  const tc = N(pi.totalCost), fee = tc !== null ? tc + (N(pi.extraFee) || 0) : N(pi.shipmentFee) !== null ? (N(pi.shipmentFee) || 0) + (N(pi.extraFee) || 0) + (N(pi.returnFee) || 0) + (N(pi.extraServicesFee) || 0) : null;
  const cod = ci.collectOnDelivery || ci.collect || /COD|DOOR|KAPI/i.test(String(o.orderPaymentType || '')) ? 1 : 0;
  return { no, id: String(o.id || ''), created: String(o.createdTime || o.createdDate || '').slice(0, 10), handler: (sh.handler && (sh.handler.name || sh.handler.code)) || '', hcode: (sh.handler && sh.handler.code) || '', status: String(o.status || ''),
    fee: fee === null ? null : r2(fee), cod, codType: ci.type || '', codAmount: N(ci.amount), codFee: N(ci.fee), codStatus: ci.collectionStatusText || ci.collectionStatus || '', delivered: bkDelivered(o) };
}
async function bkSync(env) {
  const T0 = Date.now(), rows = [], seenId = new Set(); let page = 0, pages = 1;
  while (page < pages && page < 60 && Date.now() - T0 < 20000) {
    const r = await bkCall(env, 'POST', '/v2/order/filter', { startDate: '2024-01-01T00:00:00', endDate: bkTime(BK_CUTOFF_MS), page, size: 100, sortBy: 'CREATED_TIME' });
    const L = Array.isArray(r.list) ? r.list : (r.list && (r.list.content || r.list.data || r.list.items)) || [];
    for (const o of L) { const x = bkRow(o); if (x.no && !(x.id && seenId.has(x.id))) { if (x.id) seenId.add(x.id); rows.push(x); } } // sayfalar arası tekrar eden gönderi bir kez
    pages = r.pages || (L.length === 100 ? page + 2 : page + 1); page++;
  }
  // Aynı siparişin birden fazla gönderisi (iade, tekrar gönderim) varsa iptal/taslak olmayanların ücreti toplanır
  const DEAD = /CANCEL|IPTAL|İPTAL|DRAFT|TASLAK|DELETED/i, grp = new Map();
  for (const x of rows) { const g = grp.get(x.no); if (!g) { grp.set(x.no, { ...x, n: 1, live: DEAD.test(x.status) ? 0 : 1, fee: DEAD.test(x.status) ? null : x.fee }); continue; }
    g.n++; const dead = DEAD.test(x.status); if (!dead) { g.live++; g.fee = r2((g.fee || 0) + (x.fee || 0)); if (x.cod) { g.cod = 1; g.id = x.id; g.hcode = x.hcode; g.handler = x.handler; g.codType = x.codType; g.codAmount = x.codAmount; g.codFee = x.codFee ?? g.codFee; g.codStatus = x.codStatus; } if (x.created < g.created) g.created = x.created; } if (x.delivered && (!g.delivered || x.delivered > g.delivered)) g.delivered = x.delivered; }
  for (const g of grp.values()) if (g.live === 0) g.fee = null; // hepsi iptal: sabit ücret kullanılır
  const uniq = [...grp.values()];
  const st = uniq.map(x => env.DB.prepare(`INSERT INTO bk_ship(no, bk_id, created, handler, status, fee, cod, cod_type, cod_amount, cod_fee, cod_status, at, delivered) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)
    ON CONFLICT(no) DO UPDATE SET bk_id=excluded.bk_id, created=excluded.created, handler=excluded.handler, status=excluded.status, fee=excluded.fee, cod=excluded.cod, cod_type=excluded.cod_type, cod_amount=excluded.cod_amount, cod_fee=COALESCE(excluded.cod_fee, bk_ship.cod_fee), cod_status=excluded.cod_status, at=excluded.at, delivered=COALESCE(excluded.delivered, bk_ship.delivered)`)
    .bind(x.no, x.id, x.created, x.handler, x.status, x.fee, x.cod, x.codType, x.codAmount, x.codFee, x.codStatus, iso(), x.delivered || null));
  const runAt = iso(); for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90).map(x => x));
  // Tam okuma bittiyse bu turda görülmeyen eski kayıtlar (ör. yanlış numarayla kaydedilenler) silinir
  if (page >= pages && uniq.length) await env.DB.prepare('DELETE FROM bk_ship WHERE at < ?1').bind(new Date(T0).toISOString()).run();
  // Kapıda ödeme bedeli siparişte yazmıyorsa, gönderen kargo firmasının ücret listesinden alınır
  const hc = new Map(uniq.map(x => [x.no, x.hcode]));
  const need = (await env.DB.prepare('SELECT no, bk_id, handler FROM bk_ship WHERE cod=1 AND cod_fee IS NULL LIMIT 400').all()).results; let filled = 0;
  for (let i = 0; i < need.length && Date.now() - T0 < 26000; i += 6) {
    const part = need.slice(i, i + 6), res = await Promise.all(part.map(x => bkCall(env, 'GET', `/v2/order/${encodeURIComponent(x.bk_id)}/fee`).then(r => r.list).catch(() => null)));
    const up = [];
    part.forEach((x, j) => { const L = Array.isArray(res[j]) ? res[j] : []; const code = hc.get(x.no) || ''; const m = L.find(f => f.handlerCode === code) || L.find(f => String(f.handler || '') === x.handler) || null;
      if (m && m.codFee !== undefined) { up.push(env.DB.prepare('UPDATE bk_ship SET cod_fee=?2 WHERE no=?1').bind(x.no, r2(m.codFee))); filled++; } });
    if (up.length) await env.DB.batch(up);
  }
  const left = (await env.DB.prepare('SELECT COUNT(*) n FROM bk_ship WHERE cod=1 AND cod_fee IS NULL').first()).n;
  const msg = `${rows.length} gönderi okundu (${uniq.length} sipariş${rows.length > uniq.length ? `; ${rows.length - uniq.length} ek gönderi ücreti siparişine eklendi` : ''})${page < pages ? ` (${page}/${pages} sayfa, devam için tekrar eşitle)` : ''} · ${filled} kapıda ödeme bedeli eklendi${left ? ` · ${left} kapıda ödeme bedeli bekliyor` : ''}`;
  const first = rows.reduce((a, x) => !a || (x.created && x.created < a) ? x.created : a, '');
  await env.DB.batch([setStmt(env, 'bk_sync_at', iso()), setStmt(env, 'bk_sync_msg', msg), ...(first ? [env.DB.prepare('DELETE FROM daily_stats WHERE day >= ?1').bind(first)] : []), setStmt(env, 'home_cache', ''), REV(env)]);
  return { n: rows.length, filled, left, more: page < pages, msg };
}
async function selectIn(env, sql, col, values, chunk = 80) {
  const out = [];
  for (let i = 0; i < values.length; i += chunk) {
    const part = values.slice(i, i + chunk);
    const { results } = await env.DB.prepare(`${sql} WHERE ${col} IN (${part.map((_, j) => '?' + (j + 1)).join(',')})`).bind(...part).all();
    out.push(...results);
  }
  return out;
}

/* ---------- stok ifadeleri (her biri tek atomik batch içinde kullanılır) ---------- */
function ensureProduct(env, key, c, channel) {
  const now = iso();
  const chs = Array.isArray(c.channels) ? c.channels : (channel && channel !== 'manuel' ? [channel] : []);
  const stmts = [env.DB.prepare(`INSERT INTO products(key,sku,name,barcode,image,channels,qty,cost,min,created_at,updated_at,code) VALUES(?1,?2,?3,?4,?5,?6,0,?7,?8,?9,?9,(SELECT 'LH-' || printf('%04d', COALESCE(MAX(CAST(substr(code,4) AS INTEGER)),0)+1) FROM products WHERE code LIKE 'LH-%'))
    ON CONFLICT(key) DO UPDATE SET
      name=CASE WHEN (products.name='' OR products.name=products.sku) AND excluded.name<>'' THEN excluded.name ELSE products.name END,
      image=CASE WHEN products.image='' THEN excluded.image ELSE products.image END,
      barcode=CASE WHEN products.barcode='' THEN excluded.barcode ELSE products.barcode END,
      cost=COALESCE(products.cost, excluded.cost)`)
    .bind(key, String(c.sku || '').trim(), String(c.name || c.sku || '').trim(), String(c.barcode || '').trim(), String(c.image || ''), JSON.stringify(chs), numOrNull(c.cost), Number.isFinite(c.min) ? c.min : 5, now)];
  for (const x of chs) stmts.push(env.DB.prepare(`UPDATE products SET channels=json_insert(channels,'$[#]',?1) WHERE key=?2 AND NOT EXISTS(SELECT 1 FROM json_each(products.channels) WHERE value=?1)`).bind(x, key));
  return stmts;
}
function changeQty(env, key, d, m = {}) {
  const set = BUNDLES.get(key);
  if (set && set.length) return set.flatMap(([comp, n]) => changeQty(env, comp, d * n, { ...m, note: (m.note ? m.note + ' · ' : '') + 'set içeriği' }));
  const now = iso();
  return [
    env.DB.prepare('UPDATE products SET qty=qty+?1, updated_at=?2 WHERE key=?3').bind(d, now, key),
    env.DB.prepare(`INSERT INTO moves(t,pkey,sku,name,delta,after,type,channel,ref,note) SELECT ?1,key,sku,name,?2,qty,?3,?4,?5,?6 FROM products WHERE key=?7`).bind(now, d, m.type || 'in', m.channel || '', m.ref || '', m.note || '', key)
  ];
}
function setQty(env, key, n, m = {}) {
  const now = iso();
  return [
    env.DB.prepare(`INSERT INTO moves(t,pkey,sku,name,delta,after,type,channel,ref,note) SELECT ?1,key,sku,name,?2-qty,?2,?3,?4,?5,?6 FROM products WHERE key=?7 AND qty<>?2`).bind(now, n, m.type || 'count', m.channel || '', m.ref || '', m.note || '', key),
    env.DB.prepare('UPDATE products SET qty=?1, updated_at=?2 WHERE key=?3').bind(n, now, key)
  ];
}

/* ---------- sipariş işleme: kayıttaki durum ile gelen durum arasındaki fark stoğa yansır ---------- */
function orderStatus(lines) {
  if (!lines.length) return 'active';
  if (lines.every(l => l.status === 'cancelled')) return 'cancelled';
  if (lines.some(l => l.status === 'returned' || l.ret)) return 'returned';
  if (lines.some(l => l.status === 'cancelled')) return 'partial';
  return 'active';
}
async function barcodeMap(env, codes) {
  const m = new Map(); const list = [...new Set(codes.filter(Boolean))];
  if (!list.length) return m;
  for (const r of await selectIn(env, 'SELECT key, barcode FROM products', 'barcode', list)) m.set(r.barcode, r.key);
  return m;
}
function resolveLine(l, bmap) {
  if (l.pkey) return { pkey: l.pkey, sku: l.sku || null }; // kanal ilanından bağlı ürün
  const sku = String(l.sku ?? '').trim(), barcode = String(l.barcode ?? '').trim();
  if (sku) return { pkey: skuKey(sku), sku };
  if (barcode && bmap.has(barcode)) return { pkey: bmap.get(barcode), sku: null };
  if (barcode) return { pkey: skuKey(barcode), sku: barcode };
  return null;
}
/* orders: [{orderNo, date, lines:[{key, sku, barcode, name, image, qty, status:'active'|'cancelled'|'returned'}]}] */
function cleanFin(fin, price, qty) {
  const nn = (v) => v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v);
  if (fin && typeof fin === 'object' && Number.isFinite(Number(fin.revenue))) return { revenue: Number(fin.revenue), gross: nn(fin.gross), rate: nn(fin.rate), vat: nn(fin.vat), paid: nn(fin.paid), desi: nn(fin.desi), carrier: fin.carrier ? String(fin.carrier).slice(0, 60) : null, ...(fin.und ? { und: true } : {}), ...(fin.uns ? { uns: true } : {}), ...(fin.fast ? { fast: true } : {}), ...(fin.desi0 && !(Number(fin.desi) > 0) ? { desi0: true } : {}), ...(fin.late ? { late: true } : {}), ...(/^\d{4}-\d\d-\d\d$/.test(String(fin.ship || '')) ? { ship: String(fin.ship) } : {}), ...(fin.intl ? { intl: true } : {}) };
  const p = numOrNull(price);
  return p !== null && p >= 0 ? { revenue: Math.round(p * qty * 100) / 100, rate: null, vat: null } : null;
}
// Aynı siparişi iki iş (Trendyol bildirimi + eşitleme) aynı anda işlemesin: stok iki kez düşmesin
async function ingestLock(env) {
  for (let i = 0; i < 25; i++) {
    const now = Date.now();
    const r = await env.DB.prepare(`UPDATE settings SET v=?1 WHERE k='lock_ingest' AND CAST(v AS INTEGER) < ?2`).bind(String(now + 20000), now).run();
    if (r.meta && r.meta.changes === 1) return true;
    if (i === 0) { const x = await env.DB.prepare(`INSERT OR IGNORE INTO settings(k,v) VALUES('lock_ingest',?1)`).bind(String(now + 20000)).run(); if (x.meta && x.meta.changes === 1) return true; }
    await sleep(300);
  }
  return false;
}
async function ingestOrders(env, channel, input, opts = {}) {
  if (opts.dry || opts.noLock) return ingestOrdersRaw(env, channel, input, opts);
  if (!(await ingestLock(env))) { const e = new Error('Siparişler şu an başka bir işte işleniyor; birkaç saniye sonra tekrar denenecek.'); e.status = 409; throw e; }
  try { return await ingestOrdersRaw(env, channel, input, opts); }
  finally { try { await env.DB.prepare(`UPDATE settings SET v='0' WHERE k='lock_ingest'`).run(); } catch (e) {} }
}
// Ürün adı tek ilanı varsa o ilanın adını izler (kanalda ad değişince burada da değişir); adı elle değiştirilmiş ya da birden çok ilanı olan ürüne dokunulmaz
const followNameStmt = (env, channel) => env.DB.prepare(`UPDATE products SET name=(SELECT l.name FROM listings l WHERE l.pkey=products.key), updated_at=?2 WHERE COALESCE(name_manual,0)=0 AND merged_into IS NULL AND (SELECT COUNT(*) FROM listings l WHERE l.pkey=products.key)=1 AND EXISTS(SELECT 1 FROM listings l WHERE l.pkey=products.key AND l.channel=?1 AND l.name<>'' AND l.name<>products.name)`).bind(channel, iso());
// Birleştirilmiş (gizli) ürüne bağlanan ilan, birleştirildiği ürüne taşınır
const followMergedStmt = (env) => env.DB.prepare(`UPDATE listings SET pkey=(SELECT merged_into FROM products WHERE key=listings.pkey) WHERE pkey IN (SELECT key FROM products WHERE merged_into IS NOT NULL AND merged_into<>'')`);
// Kanal ilanı → Lilya ürünü (ve kaç adet düşeceği: 2'li paket ilanı = 2)
async function listingMap(env, channel, exts) {
  const ids = [...new Set(exts.map(String).filter(Boolean))]; if (!ids.length) return new Map();
  return new Map((await selectIn(env, `SELECT l.ext, l.pkey, l.factor, p.sku FROM listings l LEFT JOIN products p ON p.key=l.pkey`, `l.channel='${channel === 'shopify' ? 'shopify' : 'trendyol'}' AND l.ext`, ids)).map(r => [String(r.ext), { pkey: r.pkey, factor: Math.max(1, Number(r.factor) || 1), sku: r.sku || '' }]));
}
async function ingestOrdersRaw(env, channel, input, opts = {}) {
  await loadBundles(env); // set içerikleri her zaman güncel olsun (başka isolate'te yeni kaydedilmiş olabilir)
  const dry = !!opts.dry, source = opts.source || 'import';
  // İlanı bilinen satırlar doğrudan bağlı ürüne düşer (stok kodu değişse de); paket ilanında adet çarpanla
  if (channel === 'trendyol' || channel === 'shopify') {
    const lm = await listingMap(env, channel, input.flatMap(o => (o.lines || []).map(l => l.ext || (channel === 'trendyol' ? l.barcode : ''))));
    for (const o of input) for (const l of (o.lines || [])) { const e = lm.get(String(l.ext || (channel === 'trendyol' ? l.barcode : '') || '')); if (e && e.pkey) { l.pkey = e.pkey; l.sku = e.sku || l.sku; if (e.factor > 1) l.qty = (Number(l.qty) || 0) * e.factor; } }
  }
  const start = opts.start !== undefined ? opts.start : await getSetting(env, 'started_at');
  const bmap = await barcodeMap(env, input.flatMap(o => (o.lines || []).filter(l => !String(l.sku || '').trim()).map(l => String(l.barcode || '').trim())));
  const merged = new Map();
  for (const o of input) {
    const no = String(o.orderNo ?? '').trim(); if (!no) continue;
    const m = merged.get(no) || { orderNo: no, date: null, lines: new Map() }; merged.set(no, m); if (o.cancelled) m.cancelled = true;
    if (o.date && (!m.date || o.date < m.date)) m.date = o.date;
    for (const l of (o.lines || [])) {
      const r = resolveLine(l, bmap); const qty = intOr(l.qty, 0);
      if (!r || qty <= 0) continue;
      const key = String(l.key || ('|' + r.pkey));
      m.lines.set(key, { key, pkey: r.pkey, sku: r.sku || String(l.sku || l.barcode || '').trim(), name: String(l.name || '').trim(), image: String(l.image || ''), barcode: String(l.barcode || '').trim(), qty, status: ['cancelled', 'returned'].includes(l.status) ? l.status : 'active', fin: cleanFin(l.fin, l.price, qty) });
    }
  }
  const orders = [...merged.values()].filter(o => o.lines.size || o.cancelled);
  const ids = orders.map(o => orderId(channel, o.orderNo));
  const existing = new Map((await selectIn(env, 'SELECT * FROM orders', 'id', ids)).map(r => [r.id, r]));
  const pkeys = [...new Set(orders.flatMap(o => [...o.lines.values()].map(l => l.pkey)))];
  const known = new Map((await selectIn(env, 'SELECT key, sku, name, channels FROM products', 'key', pkeys)).map(r => [r.key, { ...r, channels: JSON.parse(r.channels || '[]') }]));
  const stats = { orders: orders.length, created: 0, changed: 0, same: 0, baseline: 0, sold: 0, restored: 0, newReturns: 0, newProducts: 0, failed: 0, recon: [] };
  const newSet = new Set();

  const compute = (o, ex) => {
    const id = orderId(channel, o.orderNo);
    if (!ex && !o.lines.size) return { changed: false, isNew: false, baseline: false, s: { sold: 0, restored: 0, newReturns: 0 }, suspect: false };
    const isNew = !ex, baseline = isNew && !!start && !!o.date && o.date < start;
    const prevLines = new Map((ex ? JSON.parse(ex.lines || '[]') : []).map(l => [l.key, l]));
    const stmts = [], s = { sold: 0, restored: 0, newReturns: 0 };
    let changed = isNew || (!!ex && !!o.date && ex.date !== o.date); const ensured = new Set();
    const pkOf = (k) => String(k).split('|')[0];
    const prevActivePk = new Set([...prevLines.values()].filter(l => l.status !== 'cancelled' && (Number(l.applied) || 0) > 0 && pkOf(l.key)).map(l => pkOf(l.key)));
    const inPk = new Set([...o.lines.values()].map(l => pkOf(l.key)).filter(Boolean));
    const suspect = !isNew && [...inPk].some(p => !prevActivePk.has(p)) && [...prevActivePk].some(p => !inPk.has(p));
    for (const fl of o.lines.values()) {
      const prev = prevLines.get(fl.key);
      const desired = fl.status === 'cancelled' ? 0 : fl.qty;
      const applied0 = prev ? (Number(prev.applied) || 0) : (baseline ? desired : 0);
      // Satır başka ürüne bağlandıysa (ürün birleştirme) eski siparişin stoğu yeniden düşülmez
      const remap = !!(prev && prev.pkey && prev.pkey !== fl.pkey);
      let d = remap ? 0 : applied0 - desired, rin = prev ? (Number(prev.rin) || 0) : 0;
      if (d > 0 && rin > 0) { const t = Math.min(d, rin); d -= t; rin -= t; } // Sürat iadesiyle stoğa zaten eklendi: iptal/iade tekrar eklemez
      const kp = known.get(fl.pkey);
      if (!kp) newSet.add(fl.pkey);
      if (!ensured.has(fl.pkey) && (!kp || (channel !== 'manuel' && !kp.channels.includes(channel)) || d)) { stmts.push(...ensureProduct(env, fl.pkey, { sku: fl.sku, name: fl.name, image: fl.image, barcode: fl.barcode }, channel)); ensured.add(fl.pkey); }
      if (d) {
        const type = d < 0 ? (prev ? 'adjust' : 'sale') : (fl.status === 'cancelled' ? 'cancel' : 'adjust');
        stmts.push(...changeQty(env, fl.pkey, d, { type, channel, ref: o.orderNo }));
        if (d < 0) s.sold += -d; else s.restored += d;
      }
      const line = { key: fl.key, pkey: fl.pkey, sku: fl.sku, name: fl.name || (prev && prev.name) || (kp && kp.name) || fl.sku, qty: fl.qty, status: fl.status, applied: desired, ret: !!(prev && prev.ret), ...(rin ? { rin } : {}), fin: fl.fin ? (prev && prev.fin && prev.fin.und && !fl.fin.und ? { ...fl.fin, und: true } : fl.fin) : ((prev && prev.fin) || null) };
      if (fl.status === 'returned' && !line.ret) {
        line.ret = true; s.newReturns++;
        const rid = 'r-' + safeSeg(id + '~' + fl.key).slice(0, 180);
        stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO returns(id,channel,order_no,order_id,line_key,pkey,sku,name,qty,status,source,note,ext_status,created_at,decided_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,'requested',?10,?11,'',?12,NULL)`)
          .bind(rid, channel, o.orderNo, id, fl.key, fl.pkey, fl.sku, line.name, fl.qty, source, 'Pazaryerinde iade olarak işaretlendi', iso()));
      }
      if (!prev || prev.qty !== line.qty || prev.status !== line.status || prev.applied !== line.applied || !!prev.ret !== line.ret || (Number(prev.rin) || 0) !== rin || JSON.stringify(prev.fin || null) !== JSON.stringify(line.fin)) changed = true;
      prevLines.set(fl.key, line);
    }
    if (o.cancelled) for (const [k, pl] of [...prevLines.entries()]) { if (o.lines.has(k) || pl.status === 'cancelled') continue; // iptal edilen siparişte kanalın artık göstermediği (silinen/düzenlenen) satır da iptal sayılır
      let d = Number(pl.applied) || 0, rin = Number(pl.rin) || 0; if (d > 0 && rin > 0) { const t = Math.min(d, rin); d -= t; rin -= t; }
      if (d > 0 && pl.pkey) { stmts.push(...changeQty(env, pl.pkey, d, { type: 'cancel', channel, ref: o.orderNo })); s.restored += d; }
      const nl = { ...pl, status: 'cancelled', applied: 0, ...(rin ? { rin } : {}), fin: pl.fin ? { ...pl.fin, revenue: 0 } : pl.fin }; if (!rin) delete nl.rin; prevLines.set(k, nl); changed = true; }
    if (!changed) return { changed: false, isNew, baseline, s, suspect };
    const lines = [...prevLines.values()];
    const date = o.date || (ex && ex.date) || iso();
    const now = iso();
    const all = [guardStmt(env, `COALESCE((SELECT version FROM orders WHERE id=?1),0)=?2`, id, ex ? ex.version : 0), ...stmts,
      env.DB.prepare(`INSERT INTO orders(id,channel,order_no,date,status,source,baseline,lines,version,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,1,?9,?9)
        ON CONFLICT(id) DO UPDATE SET date=excluded.date, status=excluded.status, lines=excluded.lines, version=orders.version+1, updated_at=excluded.updated_at`)
        .bind(id, channel, o.orderNo, date, orderStatus(lines), ex ? (ex.source || source) : source, (ex ? ex.baseline : baseline) ? 1 : 0, JSON.stringify(lines), now),
      unguard(env), REV(env)];
    return { changed: true, isNew, baseline, s, stmts: all, suspect };
  };

  for (const o of orders) {
    const id = orderId(channel, o.orderNo);
    let ex = existing.get(id), r;
    for (let attempt = 0; attempt < 3; attempt++) {
      r = compute(o, ex);
      if (!r.changed || dry) break;
      try { await env.DB.batch(r.stmts); break; }
      catch (e) {
        if (attempt === 2) { stats.failed++; r = null; break; }
        await sleep(150 + Math.random() * 300);
        ex = await env.DB.prepare('SELECT * FROM orders WHERE id=?1').bind(id).first() || undefined;
      }
    }
    if (!r) continue;
    if (r.suspect && !dry) stats.recon.push(o.orderNo);
    if (r.baseline) stats.baseline++;
    if (r.isNew) stats.created++; else if (r.changed) stats.changed++; else stats.same++;
    stats.sold += r.s.sold; stats.restored += r.s.restored; stats.newReturns += r.s.newReturns;
  }
  stats.newProducts = newSet.size;
  return stats;
}

/* ---------- ürün işleme ---------- */
async function ingestProducts(env, channel, items, opts = {}) {
  const dry = !!opts.dry;
  const bmap = await barcodeMap(env, items.filter(x => !String(x.sku || '').trim()).map(x => String(x.barcode || '').trim()));
  const uniq = new Map();
  for (const it of items) { const r = resolveLine(it, bmap); if (!r) continue; if (!uniq.has(r.pkey)) uniq.set(r.pkey, { ...it, pkey: r.pkey, sku: r.sku || String(it.sku || it.barcode).trim() }); }
  const list = [...uniq.values()];
  const existing = new Map((await selectIn(env, 'SELECT key, sku, name, image, barcode, channels, qty, cost FROM products', 'key', list.map(x => x.pkey))).map(r => [r.key, { ...r, channels: JSON.parse(r.channels || '[]') }]));
  const st = { created: 0, updated: 0, unchanged: 0, setQty: 0, units: 0 };
  let batch = [];
  const flush = async () => { if (!batch.length || dry) { batch = []; return; } batch.push(REV(env)); await env.DB.batch(batch); batch = []; };
  for (const it of list) {
    const ex = existing.get(it.pkey);
    const c = { sku: it.sku, name: it.name, image: /^https?:\/\//.test(it.image || '') ? it.image : '', barcode: it.barcode, cost: numOrNull(it.cost), min: Number.isFinite(it.min) ? it.min : undefined };
    const stock = Number.isFinite(Number(it.stock)) && it.stock !== null && it.stock !== '' ? Math.round(Number(it.stock)) : null;
    if (!ex) {
      batch.push(...ensureProduct(env, it.pkey, c, channel)); st.created++;
      if (opts.useStock && stock > 0) { batch.push(...changeQty(env, it.pkey, stock, { type: 'initial', channel })); st.units += stock; }
    } else {
      const needs = (c.name && (!ex.name || ex.name === ex.sku)) || (c.image && !ex.image) || (c.barcode && !ex.barcode) || (channel !== 'manuel' && !ex.channels.includes(channel)) || (ex.cost === null && c.cost !== null);
      if (needs) batch.push(...ensureProduct(env, it.pkey, c, channel));
      if (opts.overwrite && stock !== null && stock !== ex.qty) { batch.push(...setQty(env, it.pkey, stock, { type: 'count', channel, note: opts.note || 'Yedekten aktarım' })); st.setQty++; }
      else if (needs) st.updated++; else st.unchanged++;
    }
    if (opts.tyQty && stock !== null && it.barcode) batch.push(env.DB.prepare('UPDATE products SET ty_qty=?1 WHERE key=?2').bind(stock, it.pkey));
    if (opts.tyQty && (it.price !== undefined || it.comm !== undefined)) batch.push(env.DB.prepare('UPDATE products SET ty_price=COALESCE(?1,ty_price), ty_comm=COALESCE(?2,ty_comm), ty_vat=COALESCE(?3,ty_vat) WHERE key=?4').bind(numOrNull(it.price), numOrNull(it.comm), numOrNull(it.vat), it.pkey));
    if (batch.length > 60) await flush();
  }
  await flush();
  return st;
}

/* ---------- Trendyol ---------- */
function tyHeaders(env) {
  return { Authorization: 'Basic ' + btoa(`${env.TRENDYOL_API_KEY}:${env.TRENDYOL_API_SECRET}`), 'User-Agent': `${env.TRENDYOL_SELLER_ID} - SelfIntegration`, Accept: 'application/json' };
}
async function ty(env, path, params) {
  const url = new URL(TY_BASE + path);
  for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(url.toString(), { headers: tyHeaders(env) });
    if (r.status === 429) { await sleep(2000 * (attempt + 1)); continue; }
    if (!r.ok) {
      const body = (await r.text()).slice(0, 240);
      const e = new Error(r.status === 401 ? 'Trendyol API anahtarı veya Satıcı ID hatalı (401).' : r.status === 403 ? `Trendyol isteği reddetti (403). ${body}` : `Trendyol ${r.status}: ${body}`);
      e.status = r.status; throw e;
    }
    return r.json();
  }
  const e = new Error('Trendyol çok fazla istek uyarısı verdi (429). Biraz sonra tekrar denenecek.'); e.status = 429; throw e;
}
const TY_ORDER_DATE_SHIFT = 3 * 3600000;
const trDay = (ms) => new Date(ms + TY_TZ).toISOString().slice(0, 10); // Türkiye takvim günü
// Sipariş teslimatı ve fatura kesimi için gereken alıcı bilgileri (sözleşme EK-4: yalnızca sözleşmesel yükümlülük amacıyla;
// e-posta / telefon / T.C. kimlik no saklanmaz, pazarlama için kullanılmaz)
async function recordCustomers(env, pkgs) {
  const st = [], now = iso(), byNo = new Map();
  for (const p of pkgs) {
    const ia = p.invoiceAddress || {}, sa = p.shipmentAddress || {};
    const t = (v) => String(v || '').trim().slice(0, 300);
    const d = { name: t([p.customerFirstName, p.customerLastName].filter(Boolean).join(' ')) || t(sa.fullName),
      ship: { fullName: t(sa.fullName), address: t(sa.fullAddress || [sa.address1, sa.address2].filter(Boolean).join(' ')), district: t(sa.district), city: t(sa.city) },
      inv: { fullName: t(ia.fullName), company: t(ia.company), address: t(ia.fullAddress || [ia.address1, ia.address2].filter(Boolean).join(' ')), district: t(ia.district), city: t(ia.city), postalCode: t(ia.postalCode), taxOffice: t(ia.taxOffice), taxNumber: t(ia.taxNumber) },
      commercial: !!p.commercial };
    if (!d.name && !d.inv.fullName && !d.ship.fullName) continue;
    byNo.set(String(p.orderNumber), d);
  }
  for (const [no, d] of byNo) { const sn = [d.name, d.inv.fullName, d.inv.company].filter(Boolean).join(' ').toLocaleLowerCase('tr-TR');
    st.push(env.DB.prepare(`INSERT INTO order_cust(order_no,channel,data,updated_at,sname) VALUES(?1,'trendyol',?2,?3,?4) ON CONFLICT(order_no) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at, sname=excluded.sname WHERE order_cust.data IS NOT excluded.data OR order_cust.sname IS NOT excluded.sname`).bind(no, JSON.stringify(d), now, sn)); }
  for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
}
async function recordAuditPkgs(env, pkgs) {
  const now = iso(), st = [];
  for (const p of pkgs) {
    const status = p.shipmentPackageStatus || p.status || '';
    const cancelledPkg = TY_CANCELLED.has(status);
    let units = 0, revenue = 0, paid = 0;
    for (const l of (p.lines || [])) {
      if (cancelledPkg || /cancel|iptal/i.test(String(l.orderLineItemStatusName || ''))) continue;
      units += Number(l.quantity) || 0; const f = tyLineFin(l); if (f) { revenue += f.revenue; paid += f.paid; }
    }
    const day = p.orderDate ? trDay(Number(p.orderDate) - TY_ORDER_DATE_SHIFT) : null;
    // Teslim günü: paket geçmişindeki Delivered satırı; yoksa durum Delivered iken son değişiklik saati
    const dh = (p.packageHistories || []).filter(h => /^delivered$/i.test(String(h.status || ''))).map(h => Number(h.createdDate)).filter(x => x > 0).sort((a, b) => a - b)[0];
    const deliv = dh ? trDay(dh - TY_ORDER_DATE_SHIFT) : /^delivered$/i.test(status) && Number(p.lastModifiedDate) > 0 ? trDay(Number(p.lastModifiedDate) - TY_ORDER_DATE_SHIFT) : null;
    st.push(env.DB.prepare(`INSERT INTO audit_pkg(pkg_id,order_no,day,units,revenue,paid,status,seen_at,delivered) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)
      ON CONFLICT(pkg_id) DO UPDATE SET order_no=excluded.order_no, day=excluded.day, units=excluded.units, revenue=excluded.revenue, paid=excluded.paid, status=excluded.status, seen_at=excluded.seen_at, delivered=COALESCE(audit_pkg.delivered, excluded.delivered)
      WHERE audit_pkg.order_no IS NOT excluded.order_no OR audit_pkg.day IS NOT excluded.day OR audit_pkg.units IS NOT excluded.units OR audit_pkg.revenue IS NOT excluded.revenue OR audit_pkg.paid IS NOT excluded.paid OR audit_pkg.status IS NOT excluded.status OR (audit_pkg.delivered IS NULL AND excluded.delivered IS NOT NULL)`)
      .bind(String(p.shipmentPackageId || p.id), String(p.orderNumber), day, units, Math.round(revenue * 100) / 100, Math.round(paid * 100) / 100, status, now, deliv));
  }
  for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
}
const TY_CANCELLED = new Set(['Cancelled', 'UnSupplied', 'UnPacked']);
function tyLineFin(l) {
  const q = Math.max(1, Number(l.quantity) || 1);
  const gross = Number(l.lineGrossAmount), unit = Number(l.lineUnitPrice), sd = Number(l.lineSellerDiscount) || 0;
  if (!Number.isFinite(gross) && !Number.isFinite(unit)) return null;
  // lineGrossAmount satır toplamı mı birim mi belirsiz: birim fiyat × adetten küçükse birim kabul et
  const perUnit = Number.isFinite(gross) && Number.isFinite(unit) && q > 1 && gross < unit * q - 0.01;
  const grossTotal = Number.isFinite(gross) ? (perUnit ? gross * q : gross) : unit * q;
  const discTotal = perUnit ? sd * q : sd;
  const td = Number(l.lineTotalDiscount) || 0, tdTotal = perUnit ? td * q : td;
  return { gross: Math.round(grossTotal * 100) / 100, paid: Math.round((grossTotal - tdTotal) * 100) / 100, revenue: Math.round((grossTotal - discTotal) * 100) / 100, rate: Number.isFinite(Number(l.commission)) ? Number(l.commission) : null, vat: Number.isFinite(Number(l.vatRate)) ? Number(l.vatRate) : null };
}
function tyPackagesToOrders(pkgs, shift) {
  return pkgs.map(p => ({
    orderNo: String(p.orderNumber),
    date: p.orderDate ? iso(Number(p.orderDate) - TY_ORDER_DATE_SHIFT) : null,
    lines: (p.lines || []).map(l => ({
      key: `${p.shipmentPackageId || p.id}|${l.lineId ?? l.id ?? l.barcode}`,
      sku: l.stockCode || l.merchantSku || '', barcode: l.barcode || '', ext: l.barcode || '', name: l.productName || '', qty: l.quantity,
      fin: Object.assign(tyLineFin(l) || {}, /sameday|bugun|bugün/i.test(String(p.fastDeliveryType || '')) ? { fast: true } : {}, { desi: Number(p.cargoDeci ?? p.deci ?? p.desi) > 0 ? Number(p.cargoDeci ?? p.deci ?? p.desi) : null, ...(tyDesi0(p) ? { desi0: true } : {}), ...(tyDelivered(p) ? { dlv: true } : {}), ...(tyLate(p) === true ? { late: true } : {}), ...(tyShipDay(p) ? { ship: tyShipDay(p) } : {}), ...(tyIntl(p) ? { intl: true } : {}), carrier: p.cargoProviderName || null }, /undeliver/i.test(String(p.shipmentPackageStatus || p.status || '')) ? { und: true } : {}, /unsupplied/i.test(String(p.shipmentPackageStatus || p.status || '')) ? { uns: true } : {}),
      status: (TY_CANCELLED.has(p.shipmentPackageStatus || p.status) || /cancel|iptal/i.test(String(l.orderLineItemStatusName || ''))) ? 'cancelled' : 'active'
    }))
  }));
}
async function fetchOrderPackages(env, start, end) {
  const sid = env.TRENDYOL_SELLER_ID;
  const mode = (await getSetting(env, 'ty_orders_mode')) || 'stream';
  if (mode === 'stream') {
    try {
      const out = []; let cursor = null;
      for (let page = 0; page < 8; page++) {
        if (page) await sleep(5100);
        const r = await ty(env, `order/sellers/${sid}/orders/stream`, { lastModifiedStartDate: start, lastModifiedEndDate: end, size: 200, nextCursor: cursor });
        out.push(...(r.content || []));
        if (!r.hasMore || !r.nextCursor) break;
        cursor = r.nextCursor;
      }
      return out;
    } catch (e) {
      if (e.status === 404 || e.status === 405) await setSetting(env, 'ty_orders_mode', 'v2');
      else throw e;
    }
  }
  const out = [];
  for (let page = 0; page < 10; page++) {
    const r = await ty(env, `order/sellers/${sid}/v2/orders`, { startDate: start, endDate: end, orderByField: 'PackageLastModifiedDate', orderByDirection: 'ASC', size: 200, page });
    out.push(...(r.content || []));
    if (page + 1 >= (r.totalPages || 0)) break;
  }
  return out;
}
const TY_TZ = 3 * 3600000;
function tyWindow(hwm, maxBackDays, now) {
  const end = now + TY_TZ + 10 * 60000;                       // Trendyol saatine göre "şimdi" + pay
  let start = hwm ? hwm - TY_TZ - 15 * 60000 : now - maxBackDays * 86400000; // son okunandan 15 dk geriden (geç işlenen değişiklikler için pay)
  if (end - start > 14 * 86400000 - 120000) start = end - 14 * 86400000 + 120000;
  return { start, end };
}
async function syncTrendyolOrders(env) {
  const now = Date.now();
  const s = await getSettings(env, ['ty_orders_hwm', 'ty_shift', 'ty_orders_exact']);
  // Trendyol bazen ileri tarihli değişiklik saati döndürebilir; okuma noktası şimdiden ileri kaçarsa yeni siparişler atlanmasın
  const hwm = Math.min(Number(s.ty_orders_hwm) || 0, now + TY_TZ + 5 * 60000), exact = Number(s.ty_orders_exact) || 0;
  let { start, end } = tyWindow(hwm, 13, now);
  const fullEnd = end;
  // Trendyol'un lastModifiedDate değeri ile sorgu saati arasındaki fark (ty_shift: 0 ya da 3 saat). Dilim sınırları bununla çevrilir;
  // sabit 3 saat kullanılınca (fark 0 iken) dilim 3 saat ileri kayıyor ve yeni siparişler süzgeçte eleniyordu.
  const off = s.ty_shift !== null && s.ty_shift !== undefined && s.ty_shift !== '' ? Number(s.ty_shift) || 0 : TY_TZ;
  if (exact) { start = Math.max(start, exact - off - 1000); end = Math.min(end, start + 40 * 60000); } // yarım kalan işte kaldığı yerden, 40 dk'lık dilimlerle
  let pkgs;
  try { pkgs = await fetchOrderPackages(env, start, end); }
  catch (e) { if (e.status === 400) { end = now; pkgs = await fetchOrderPackages(env, start, end); } else throw e; }
  const latest = new Map();
  for (const p of pkgs) { const k = String(p.shipmentPackageId || p.id); const o = latest.get(k); if (!o || (p.lastModifiedDate || 0) >= (o.lastModifiedDate || 0)) latest.set(k, p); }
  // Bir çalışmada en fazla ORD_CHUNK paket işlenir (veritabanı sorgu sınırı); kalan sonraki turda kaldığı yerden
  const ORD_CHUNK = Math.max(5, Math.min(60, Math.floor((qLeft(env) - 90) / 6)));
  let all = [...latest.values()].sort((a, b) => (a.lastModifiedDate || 0) - (b.lastModifiedDate || 0));
  if (exact) all = all.filter(p => (p.lastModifiedDate || 0) >= exact);
  const truncated = all.length > ORD_CHUNK;
  const list = truncated ? all.slice(0, ORD_CHUNK) : all;
  let maxMod = hwm;
  for (const p of list) if (p.lastModifiedDate && p.lastModifiedDate > maxMod) maxMod = p.lastModifiedDate;
  let shift = s.ty_shift !== null && s.ty_shift !== undefined ? Number(s.ty_shift) : null;
  if (list.length && shift === null) { shift = maxMod > now + 30 * 60000 ? 3 * 3600000 : 0; await setSetting(env, 'ty_shift', shift); }
  let stats = null;
  // Paket durumları (bekleyen sipariş sayısı) siparişlerden ÖNCE yazılır; ekran yeni siparişi gördüğünde sayı da güncel olur
  if (list.length) { await recordAuditPkgs(env, list); stats = await ingestOrders(env, 'trendyol', tyPackagesToOrders(list, shift || 0), { source: 'trendyol' }); try { await recordCustomers(env, list); } catch (e) {} }
  const desiSt = [];
  for (const p of list) { const d = Number(p.cargoDeci ?? p.deci ?? p.desi); const ls = p.lines || []; if (d > 0 && ls.length === 1 && ls[0].stockCode) desiSt.push(env.DB.prepare('UPDATE products SET desi=?1 WHERE key=?2 AND desi IS NOT ?1').bind(Math.round(d / Math.max(1, Number(ls[0].quantity) || 1) * 100) / 100, skuKey(ls[0].stockCode))); }
  for (let i = 0; i < desiSt.length; i += 90) await env.DB.batch(desiSt.slice(i, i + 90));
  if (truncated) await env.DB.batch([setStmt(env, 'ty_orders_exact', String(list[list.length - 1].lastModifiedDate || 0)), setStmt(env, 'ty_orders_hwm', String(Math.max(hwm, Math.min(maxMod, list[list.length - 1].lastModifiedDate || maxMod))))]);
  else if (exact && end < fullEnd) await env.DB.batch([setStmt(env, 'ty_orders_exact', String(end + off)), setStmt(env, 'ty_orders_hwm', String(Math.max(hwm, maxMod)))]); // dilim bitti, sonraki dilime geç
  else await env.DB.batch([setStmt(env, 'ty_orders_exact', ''), setStmt(env, 'ty_orders_hwm', String(list.length ? maxMod : (hwm || Math.min(end, now))))]);
  return { packages: list.length, remaining: truncated ? all.length - list.length : 0, stats };
}
/* ---------- Trendyol anlık sipariş bildirimi (webhook) ----------
   Trendyol yeni sipariş olduğu anda uygulamaya haber verir; sipariş 10 saniyelik turu beklemeden düşer.
   Yalnızca henüz kayıtlı olmayan siparişler bildirimden işlenir; durum değişiklikleri (iptal, kargo, teslim) her zamanki eşitlemeyle gelir
   (bildirimler sırasız/tekrarlı gelebildiği için eski bir durum yenisinin üstüne yazılmasın). */
async function handleTyHook(env, pkgsIn) {
  const pkgs = pkgsIn.filter(p => p && (p.shipmentPackageId || p.id) && p.orderNumber && Array.isArray(p.lines));
  if (!pkgs.length) return { n: 0 };
  const nos = [...new Set(pkgs.map(p => String(p.orderNumber)))];
  const have = new Set((await selectIn(env, 'SELECT order_no FROM orders', 'id', nos.map(n => orderId('trendyol', n)))).map(r => String(r.order_no)));
  const fresh = pkgs.filter(p => !have.has(String(p.orderNumber)));
  if (!fresh.length) return { n: 0, known: pkgs.length };
  const shift = Number(await getSetting(env, 'ty_shift')) || 0;
  await recordAuditPkgs(env, fresh);
  const stats = await ingestOrders(env, 'trendyol', tyPackagesToOrders(fresh, shift), { source: 'trendyol' });
  try { await recordCustomers(env, fresh); } catch (e) {}
  return { n: fresh.length, stats };
}
async function tyHookApi(env, method, path, body) {
  const r = await fetch(`https://apigw.trendyol.com/integration/webhook/sellers/${env.TRENDYOL_SELLER_ID}/webhooks${path}`, { method, headers: { ...tyHeaders(env), storeFrontCode: 'TR', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const txt = await r.text();
  if (!r.ok) { const e = new Error(`Trendyol bildirim ${r.status}: ${txt.slice(0, 200)}`); e.status = r.status; throw e; }
  try { return JSON.parse(txt); } catch (e) { return txt; }
}
// Bildirim adresini Trendyol'a bir kez kaydeder (uygulamanın adresi ilk girişte öğrenilir); kapanmışsa yeniden kurar
async function ensureTyWebhook(env, force) {
  const s = await getSettings(env, ['hook_id', 'hook_key', 'hook_try', 'hook_at', 'self_origin']);
  if (!s.self_origin) return null;
  const now = Date.now();
  if (!force && now - (Number(s.hook_try) || 0) < (s.hook_id ? 6 * 3600000 : 3600000)) return null;
  await setSetting(env, 'hook_try', String(now));
  const url = s.self_origin + '/hook/ty';
  let list = []; try { const r = await tyHookApi(env, 'GET', ''); list = Array.isArray(r) ? r : (r && (r.content || r.webhooks)) || []; } catch (e) { await setSetting(env, 'hook_err', iso() + ' · ' + String(e.message || e).slice(0, 200)); return null; }
  const mine = list.filter(w => w && w.url === url);
  if (s.hook_id && s.hook_key && mine.some(w => w.id === s.hook_id && w.status !== 'PASSIVE')) return { ok: true };
  for (const w of mine) { try { await tyHookApi(env, 'DELETE', '/' + encodeURIComponent(w.id)); } catch (e) {} }
  const key = [...crypto.getRandomValues(new Uint8Array(24))].map(b => b.toString(16).padStart(2, '0')).join('');
  try {
    const r = await tyHookApi(env, 'POST', '', { url, authenticationType: 'API_KEY', apiKey: key, subscribedStatuses: ['CREATED'] });
    await env.DB.batch([setStmt(env, 'hook_id', String((r && r.id) || 'ok')), setStmt(env, 'hook_key', key), setStmt(env, 'hook_err', '')]);
    return { ok: true, created: true };
  } catch (e) { await setSetting(env, 'hook_err', iso() + ' · ' + String(e.message || e).slice(0, 200)); return null; }
}
/* ---------- Shopify: siparişler ortak stoktan düşer ----------
   Kimlik: Shopify Dev Dashboard uygulamasının Client ID / Client secret'ı (mağazayla aynı organizasyonda); 24 saatlik erişim anahtarı
   client_credentials ile alınıp saklanır. Siparişler GraphQL Admin API'den güncellenme saatine göre okunur; bildirim (webhook) gelince hemen. */
const SH_API = '2026-07';
// Adres düzeltme: kargolanmamış siparişlerin teslimat adresi okunur ve orderUpdate ile düzeltilir.
// Gerekli: write_orders yetkisi + korunan müşteri verisi (ad, adres, telefon, e-posta) izni.
const SH_ADDR_F = 'firstName lastName company address1 address2 city province provinceCode zip country countryCodeV2 phone';
const SH_SENT_Q = `query($q:String,$after:String){orders(first:50,after:$after,sortKey:CREATED_AT,reverse:true,query:$q){pageInfo{hasNextPage endCursor}nodes{id name createdAt cancelledAt test displayFulfillmentStatus paymentGatewayNames totalPriceSet{shopMoney{amount}} shippingAddress{name city province} fulfillments(first:5){status trackingInfo{number company url}}}}}`;
const SH_ADDR_Q = `query($q:String,$after:String){orders(first:25,after:$after,sortKey:CREATED_AT,reverse:true,query:$q){pageInfo{hasNextPage endCursor}nodes{id name createdAt cancelledAt closed test displayFulfillmentStatus note email phone
  paymentGatewayNames totalPriceSet{shopMoney{amount}} totalOutstandingSet{shopMoney{amount}} lineItems(first:20){pageInfo{hasNextPage}nodes{name quantity unfulfilledQuantity}} shippingAddress{${SH_ADDR_F} latitude longitude}}}}`;
/* ---------- Sürat Kargo: ön kabul (kendi barkodumuzla gönderi bildirimi) ----------
   Gönderi, cari kodu + şifreyle web servisine OzelKargoTakipNo (bizim barkodumuz) ile kaydedilir; şube barkodu okutunca adres Sürat'ta çıkar.
   İstek, Sürat'ın kendi WSDL tanımından okunan alan adı ve sırasıyla kurulur (ASMX alan sırasına duyarlı). */
const SR_URL = 'https://webservices.suratkargo.com.tr/services.asmx';
// Sürat'ın önündeki Cloudflare, kimliksiz istekleri bot sayıp 403 verebiliyor: .NET web servis istemcisi gibi tanıtılır, 403'te bir kez tarayıcı kimliğiyle tekrar denenir
const SR_UA = ['Mozilla/4.0 (compatible; MSIE 6.0; MS Web Services Client Protocol 4.0.30319.42000)', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36'];
// Sürat'ın sitesi (Cloudflare) art arda gelen istekleri bazen 403 ile keser: istekler arası kısa bekleme, 403'te tarayıcı kimliğiyle ve 3 sn sonra yeniden deneme
let SR_LAST = 0;
async function srFetch(url, init = {}) {
  let r; const wait = 450 - (Date.now() - SR_LAST); if (wait > 0) await new Promise(res => setTimeout(res, wait));
  for (let i = 0; i < SR_UA.length + 1; i++) { const ua = SR_UA[Math.min(i, SR_UA.length - 1)]; if (i === SR_UA.length) await new Promise(res => setTimeout(res, 3000));
    SR_LAST = Date.now(); r = await fetch(url, { ...init, headers: { 'user-agent': ua, accept: 'text/xml, application/xml, */*', 'accept-language': 'tr-TR,tr;q=0.9', ...(init.headers || {}) } });
    if (r.status !== 403) return r; const t = await r.clone().text().catch(() => ''); if (!/cloudflare|attention/i.test(t)) return r; }
  const err = new Error('Sürat 403: Cloudflare engeli (geçici)'); err.cf = true; throw err;
}
// Sıra: Sürat barkodu ve takip no'yu hemen veren işlem (Trendyol'un kullandığı), sonra ön kabul işlemleri
const SR_METHODS = ['GonderiyiKargoyaGonderYeniSiparisBarkodOlustur', 'GonderiyiKargoyaGonderYeni', 'GonderiyiKargoyaGonder'];
const xmlEsc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const xmlAttrs = (tag) => { const o = {}; for (const m of tag.matchAll(/([\w:]+)="([^"]*)"/g)) o[m[1]] = m[2]; return o; };
async function srSchema(env, force) {
  const s = await getSettings(env, ['sr_schema', 'sr_schema_at']);
  if (!force && s.sr_schema && Date.now() - (Number(s.sr_schema_at) || 0) < 86400000) { try { const c = JSON.parse(s.sr_schema); if (c.v === 8) return c; } catch (e) {} }
  const r = await srFetch(SR_URL + '?WSDL');
  if (!r.ok) throw new Error(`Sürat web servisine ulaşılamadı (${r.status}).`);
  const w = await r.text();
  const ns = (/targetNamespace="([^"]+)"/.exec(w) || [])[1] || 'http://tempuri.org/';
  // Yalnız kendi kapanış etiketi olan (işlem tanımı) eleman aranır; aynı ada sahip tek satırlık alan tanımları (<element name="X" ... />) atlanır
  const elBlock = (name) => { const re = new RegExp(`<(?:\\w+:)?element\\b[^>/]*\\bname="${name}"[^>/]*>([\\s\\S]*?)</(?:\\w+:)?element>`); const m = re.exec(w); return m ? m[1] : null; };
  const fields = (block) => [...block.matchAll(/<(?:\w+:)?element\b[^>]*\/?>/g)].map(m => xmlAttrs(m[0])).filter(a => a.name).map(a => ({ name: a.name, type: String(a.type || '').replace(/^\w+:/, ''), tns: /^tns:/.test(a.type || ''), min: a.minOccurs == null ? 1 : Number(a.minOccurs) }));
  let method = null, params = null; const alts = [];
  const ctOf = (type) => { const x = new RegExp(`<(?:\\w+:)?complexType[^>]*name="${type}"[^>]*>([\\s\\S]*?)</(?:\\w+:)?complexType>`).exec(w); return x ? fields(x[1]) : null; };
  for (const m of SR_METHODS) { const b = elBlock(m); if (b) { const ps = fields(b), gpa = ps.find(p => p.tns), gf = gpa && ctOf(gpa.type); alts.push({ method: m, params: ps, gonderi: gf ? { param: gpa.name, type: gpa.type, fields: gf } : null }); if (!method) { method = m; params = ps; } } }
  const ops = [...w.matchAll(/<(?:\w+:)?element[^>]*name="(\w+)Response"/g)].map(m => m[1]);
  if (!method) throw new Error('Sürat web servisinde gönderi kaydetme işlemi bulunamadı.');
  const gp = params.find(p => p.tns); if (!gp) throw new Error('Sürat gönderi tanımı okunamadı.');
  const ct = new RegExp(`<(?:\\w+:)?complexType[^>]*name="${gp.type}"[^>]*>([\\s\\S]*?)</(?:\\w+:)?complexType>`).exec(w);
  if (!ct) throw new Error('Sürat gönderi alanları okunamadı.');
  let query = null; for (const m of ['WebSiparisKodu', 'WebSiparisKoduToplu']) { const b = elBlock(m); if (b) { query = { method: m, params: fields(b) }; break; } }
  const lists = {}; for (const m of ['GonderiGeriCek', 'CariKoduveSifre', 'KargoTakipHareketDetayliV2', 'WebSiparisKodundanKargoTeslimatBilgisi', 'KargoBarkoduSiparis', 'KargoBarkodu', 'Barkod', 'WebSiparisKoduAlicidan']) { const b = elBlock(m); if (b) lists[m] = fields(b); }
  const sc = { v: 8, ns, method, params, alts, ops, lists, gonderi: { param: gp.name, type: gp.type, fields: fields(ct[1]) }, query, at: iso() };
  await env.DB.batch([setStmt(env, 'sr_schema', JSON.stringify(sc)), setStmt(env, 'sr_schema_at', String(Date.now()))]);
  return sc;
}
// Alan değeri: bilinen alanlara siparişten, bilinmeyen zorunlu alanlara türüne göre boş/0
function srValue(f, g) {
  const k = f.name.toLowerCase();
  if (k in g) { const v = g[k]; return k === 'kapidanodemetutari' && typeof v === 'number' && /string/i.test(f.type) ? v.toFixed(2).replace('.', ',') : v; }
  if (f.min === 0) return undefined; // isteğe bağlı bilinmeyen alan gönderilmez
  return /int|short|long|byte|decimal|double|float/i.test(f.type) ? 0 : /boolean/i.test(f.type) ? 'false' : '';
}
function srEnvelope(sc, creds, g) {
  const gx = sc.gonderi.fields.map(f => { const v = srValue(f, g); return v === undefined ? '' : `<${f.name}>${xmlEsc(v)}</${f.name}>`; }).join('');
  const px = sc.params.map(p => p.tns ? `<${p.name}>${gx}</${p.name}>` : /kullanici/i.test(p.name) ? `<${p.name}>${xmlEsc(creds.user || creds.cari)}</${p.name}>` : /cari/i.test(p.name) ? `<${p.name}>${xmlEsc(creds.cari)}</${p.name}>` : /sifre|password/i.test(p.name) ? `<${p.name}>${xmlEsc(creds.pass)}</${p.name}>` : '').join('');
  return `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><${sc.method} xmlns="${sc.ns}">${px}</${sc.method}></soap:Body></soap:Envelope>`;
}
const SR_FAIL = /hata|error|exception|ge[cç]ersiz|hatal|yetki|bulunamad|ba[sş]ar[iı]s[iı]z|zorunlu|eksik|invalid|fault|tan[iı]ml[iı] de[gğ]il|kay[iı]tl[iı]/i;
async function srSend(env, creds, g, alt) {
  let sc = await srSchema(env, false);
  const a0 = alt ? (sc.alts || []).find(x => x.method === alt) : (sc.alts || [])[0]; if (alt && !a0) throw new Error('Sürat: ' + alt + ' yok');
  if (a0) sc = { ...sc, method: a0.method, params: a0.params, gonderi: a0.gonderi || sc.gonderi };
  const body = srEnvelope(sc, creds, g);
  const r = await srFetch(SR_URL, { method: 'POST', headers: { 'content-type': 'text/xml; charset=utf-8', SOAPAction: `"${sc.ns.replace(/\/?$/, '/')}${sc.method}"` }, body });
  const t = await r.text();
  const fault = /<faultstring>([\s\S]*?)<\/faultstring>/.exec(t);
  if (fault) throw new Error('Sürat: ' + fault[1].replace(/\s+/g, ' ').slice(0, 300));
  const res = new RegExp(`<${sc.method}Result>([\\s\\S]*?)</${sc.method}Result>`).exec(t);
  const inner = (res ? res[1] : t).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  const msg = srText(inner).slice(0, 300);
  // Sürat barkodu / takip no: Barkod, KargoTakipNo, TakipNo… alanından (XML ya da JSON)
  const bc = ((/<(\w*(?:Barkod|Takip)\w*)>\s*(\d{8,20})\s*</i.exec(inner) || [])[2]) || ((/"\w*(?:Barkod|Takip)\w*"\s*:\s*"?(\d{8,20})/i.exec(inner) || [])[1]) || (/^\s*(\d{10,20})\s*$/.exec(msg) || [])[1] || '';
  if (!r.ok) throw new Error(`Sürat ${r.status}: ${msg || 'cevap okunamadı'}`);
  if (!bc && (!res || SR_FAIL.test(msg))) throw new Error('Sürat kabul etmedi: ' + (msg || 'boş cevap'));
  return { msg: msg || 'Tamam', method: sc.method, barcode: bc, raw: srText(inner).slice(0, 400) };
}
// Gönderinin Sürat barkodunu iste: barkod işlemleri sırayla (kullanıcı/şifre + bizim referansımız)
async function srFetchBarcode(env, cr, ref) {
  const sc = await srSchema(env, false), L = sc.lists || {}, log = [];
  for (const m of ['KargoBarkoduSiparis', 'KargoBarkodu', 'Barkod', 'WebSiparisKoduAlicidan']) { const ps = L[m]; if (!ps) continue;
    try { const t = await srCall(env, m, ps, p => p.tns ? null : /cari/i.test(p.name) ? cr.cari : /kullanici/i.test(p.name) ? (cr.user || cr.cari) : /sifre|password|parola/i.test(p.name) ? cr.pass : /siparis|referans|ozel|webtakip|kod/i.test(p.name) ? ref : /bool/i.test(p.type) ? 'false' : null);
      const body = t.replace(/<xs:schema[\s\S]*?<\/xs:schema>/g, '');
      const bc = ((/<(\w*(?:Barkod|Takip)\w*)>\s*(\d{8,20})\s*</i.exec(body) || [])[2]) || ((/"\w*(?:Barkod|Takip)\w*"\s*:\s*"?(\d{8,20})/i.exec(body) || [])[1]) || '';
      log.push(m + ': ' + srText(body).slice(0, 120)); if (bc) return { barcode: bc, log };
    } catch (e) { log.push(m + ': ' + String(e.message || e).slice(0, 120)); } }
  return { barcode: '', log };
}
// Takip: bizim barkodumuzla (WebSiparisKodu) Sürat'ın takip numarası sorulur; şube okutunca dolar
const SR_TRACK_URL = (no) => `https://suratkargo.com.tr/KargoTakip/?kargotakipno=${encodeURIComponent(no)}`;
// Sürat'taki gönderiyi geri çek (iptal): "Bekleyene geri al"da kullanılır. Başarılıysa {ok:true}, değilse {ok:false, msg}
async function srCancel(env, creds, ref, tracking) {
  const sc = await srSchema(env, false), ps = sc.lists && sc.lists.GonderiGeriCek; if (!ps) return { ok: false, msg: 'Sürat web servisinde iptal (GonderiGeriCek) işlemi bulunamadı.' };
  const reason = 'Sipariş düzenlendi, gönderi yeniden oluşturulacak';
  const px = ps.map(p => { const n = p.name;
    const v = /cari|kullanici/i.test(n) ? creds.cari : /sifre|password|parola/i.test(n) ? (creds.pass || creds.web) : /iptal|neden|aciklama|sebep/i.test(n) ? reason : /kargotakip|takipno/i.test(n) ? (tracking || ref) : /siparis|referans|ozel|kod|barkod|takip/i.test(n) ? ref : (p.min === 0 ? null : '');
    return v == null ? '' : `<${n}>${xmlEsc(v)}</${n}>`; }).join('');
  const body = `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><GonderiGeriCek xmlns="${sc.ns}">${px}</GonderiGeriCek></soap:Body></soap:Envelope>`;
  const r = await srFetch(SR_URL, { method: 'POST', headers: { 'content-type': 'text/xml; charset=utf-8', SOAPAction: `"${sc.ns.replace(/\/?$/, '/')}GonderiGeriCek"` }, body });
  const raw = await r.text(), fault = /<faultstring>([\s\S]*?)<\/faultstring>/.exec(raw);
  if (fault) return { ok: false, msg: 'Sürat: ' + fault[1].replace(/\s+/g, ' ').slice(0, 200) };
  const t = srText(raw.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')).replace(/\s+/g, ' ').trim();
  const ok = r.ok && /ba[sş]ar|iptal edil|geri [çc]ekil|\btrue\b|\bok\b/i.test(t) && !/hata|bulunamad|yap[ıi]lamaz|edilemez|ge[çc]ersiz|\bfalse\b/i.test(t);
  return ok ? { ok: true, msg: t.slice(0, 300) || ('HTTP ' + r.status) } : { ok: false, msg: 'Sürat: ' + (t.slice(0, 300) || ('HTTP ' + r.status)) };
}
/* ---- Sürat yeni REST servisi (api01.suratkargo.com.tr): eski SOAP adresi (webservices…) Cloudflare'a takılıyordu ---- */
const SR_API = 'https://api01.suratkargo.com.tr/api/';
async function srRest(path, qs, body) {
  const url = SR_API + path + (qs ? '?' + new URLSearchParams(qs).toString() : '');
  const r = await srFetch(url, { method: 'POST', headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (e) {}
  if (r.status === 403 && /cloudflare|attention|just a moment/i.test(t)) { const err = new Error('Sürat 403: Cloudflare engeli (yeni adres)'); err.cf = true; throw err; }
  return { status: r.status, ok: r.ok, j, t };
}
const srRestMsg = (x) => { const j = x.j; if (typeof j === 'string') return j; if (j && typeof j === 'object') return String(j.Message || j.errorMessage || j.Mesaj || j.message || '').trim() || x.t.slice(0, 200); return srText(x.t).slice(0, 200) || ('HTTP ' + x.status); };
const srAuthErr = (m) => /[şs]ifre|kullan[ıi]c[ıi] (ad|kod)|yetki|001/i.test(m) && /hatal|yanl[ıi][şs]|ge[çc]ersiz|yetki/i.test(m);
/* Takip: bizim barkodla (WebSiparisKodu) Sürat takip no + durum. Şifre hatalıysa kullanıcı adı / web şifresiyle tekrar denenir */
async function srQueryRest(creds, ref) {
  const tries = [[creds.cari, creds.pass]]; if (creds.user && creds.user !== creds.cari) tries.push([creds.user, creds.pass]); if (creds.web && creds.web !== creds.pass) tries.push([creds.cari, creds.web]);
  let last = null;
  for (const [ck, pw] of tries) { const x = await srRest('KargoTakipHareketDetayi', { CariKodu: ck, Sifre: pw, WebSiparisKodu: ref }); last = x;
    const j = x.j && typeof x.j === 'object' ? x.j : null, G = j && Array.isArray(j.Gonderiler) ? j.Gonderiler : [];
    if (G.length) { const R = String(ref || '').toLocaleUpperCase('tr').replace(/[^A-Z0-9]/g, ''), own = (z) => z && Object.entries(z).some(([k, v]) => /siparis|ozel|referans|web/i.test(k) && String(v ?? '').toLocaleUpperCase('tr').replace(/[^A-Z0-9]/g, '') === R);
      const mine = G.filter(own), pool = mine.length ? mine : (G.length === 1 ? G : []); /* aynı alıcının başka gönderileri de dönebilir: eşleşmeyen alınmaz */
      if (!pool.length) return { no: '', durum: `Sürat ${G.length} gönderi döndürdü, hiçbiri ${ref} değil; bağlanmadı`, raw: '', rest: true };
      const g = pool.find(z => z && z.KargoTakipNo) || pool[0];
      return { no: String(g.KargoTakipNo || '').trim(), durum: [g.KargonunDurumu, g.KargonunBulunduguYer].filter(Boolean).join(' · ').slice(0, 160), sayi: Number(g.KargonunDurumuSayi) || 0, tutar: Number(g.Tutar) || null, desi: Number(g.ToplamDesiKg) || null, teslim: g.TeslimTarihi || '', iade: g.IadeDurum, raw: JSON.stringify(g).slice(0, 600), rest: true }; }
    const m = srRestMsg(x); if (!srAuthErr(m)) return { no: '', durum: m || 'Gönderi bulunamadı', raw: m, rest: true }; }
  const m = srRestMsg(last); return { no: '', durum: m, raw: m, rest: true, auth: true };
}
/* Gönderi kaydı (GonderiyiKargoyaGonder): cevap "Tamam" ise kabul */
async function srSendRest(creds, g) {
  const dec = (v) => String(Number(v) || 0).replace('.', ',');
  const G = { KisiKurum: g.kisikurum, SahisBirim: '', AliciAdresi: g.aliciadresi, Il: g.il, Ilce: g.ilce, TelefonEv: '', TelefonIs: '', TelefonCep: g.telefoncep, Email: g.email || '', AliciKodu: '', KargoTuru: g.kargoturu || 3, OdemeTipi: g.odemetipi || 1, IrsaliyeSeriNo: g.irsaliyeserino || '', IrsaliyeSiraNo: g.irsaliyesirano || '', ReferansNo: g.referansno || '', OzelKargoTakipNo: g.ozelkargotakipno, Adet: g.adet || 1, BirimDesi: dec(g.birimdesi), BirimKg: dec(g.birimkg || 1), KargoIcerigi: g.kargoicerigi || '', KapidanOdemeTahsilatTipi: g.kapidanodemetahsilattipi || 0, KapidanOdemeTutari: g.kapidanodemetahsilattipi ? Number(g.kapidanodemetutari) || 0 : 0, EkHizmetler: '', TasimaSekli: 1, TeslimSekli: 1, SevkAdresi: '', GonderiSekli: 0, TeslimSubeKodu: '', Pazaryerimi: 0, EntegrasyonFirmasi: '', Iademi: 0 };
  const x = await srRest('GonderiyiKargoyaGonder', null, { KullaniciAdi: creds.user || creds.cari, Sifre: creds.pass, Gonderi: G });
  const m = srRestMsg(x);
  if (/^\W*tamam\W*$/i.test(m) || (x.ok && /tamam|ba[şs]ar/i.test(m) && !SR_FAIL.test(m))) return { msg: 'Tamam (yeni servis)', method: 'REST', barcode: '' };
  /* Aynı numara Sürat'ta daha önce kullanılmış (silinse bile tekrar kabul etmiyor): çağıran yeni harfle tekrar dener */
  if ((t => /daha [öo]nce/.test(t) && /kaydedil|kay[ıi]tl/.test(t))(m.toLocaleLowerCase('tr'))) { const e = new Error('Sürat bu numarayı daha önce kaydetmiş: ' + m); e.dup = true; throw e; }
  throw new Error('Sürat kabul etmedi: ' + (m || 'boş cevap'));
}
/* Sipariş iptalinde Sürat kaydı: web servisle açılan gönderiler Sürat'ta silinir (GonderiSil), Backstage'deki kayıt kaldırılır */
async function srDropGid(env, gid) {
  if (await env.DB.prepare('SELECT 1 FROM sr_ship WHERE gid=?1 AND fulfilled_at IS NOT NULL').bind(gid).first()) return { fulfilled: true, sent: 0, cancelled: 0, warn: [] };
  const all = (await env.DB.prepare('SELECT ref, acct, mode, exported_at FROM sr_ship WHERE gid=?1').bind(gid).all()).results || [], warn = [];
  let sent = 0, cancelled = 0;
  for (const x of all) { if (x.mode !== 'api') { if (x.exported_at) warn.push(`${x.ref}: Excel ile Sürat'a yüklenmiş, Sürat'ta silinemedi.`); continue; } sent++;
    try { const r = await srCancelRest(await srCreds(env, x.acct || ''), x.ref); if (r.ok || r.notFound) cancelled++; else warn.push(`${x.ref}: ${r.msg}`); } catch (e) { warn.push(`${x.ref}: ${String(e.message || e).slice(0, 200)}`); } }
  if (all.length) await env.DB.prepare('DELETE FROM sr_ship WHERE gid=?1').bind(gid).run();
  return { fulfilled: false, sent, cancelled, warn }; }
const SH_OPEN_FS = ['UNFULFILLED', 'OPEN', 'ON_HOLD', 'SCHEDULED']; // kargolanmamış Shopify siparişi
const BS_SKU_SITE = { 'BS-ERISTE': 'eristemakinasi.com', 'BS-DILIMLEYICI': 'patatesezici.com', 'BS-CIRPICI': 'basmalicirpici.com', 'BS-TAVA': 'tavatutucu.com', 'BS-RENDE': 'kollurende.com' };
/* Kristal Bardak elle sipariş / düzenleme: Kristal Panel'deki "Yeni sipariş" kuralları */
function kpParse(sx, body) {
  const t = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n), I = (v) => { const x = parseInt(v, 10); return Number.isFinite(x) ? x : 0; };
  let ph = String(body.phone || '').replace(/\D/g, ''); if (ph.length === 12 && ph.startsWith('90')) ph = '0' + ph.slice(2); if (ph.length === 10 && ph.startsWith('5')) ph = '0' + ph;
  const o = { channel: body.channel === 'site' ? 'site' : 'whatsapp', name: t(body.name, 120), phone: ph.slice(0, 15), city: t(body.city, 40), district: t(body.district, 60), address: t(body.address, 500), note: t(body.note, 500),
    p1: I(body.p1), p2: I(body.p2), p6: I(body.p6), e: I(body.e), k: I(body.k) };
  if (!o.name) return { err: 'Müşteri adı gerekli.' }; if (o.phone.length < 10) return { err: 'Telefon numarası geçersiz.' };
  if (!o.city || !o.district || o.address.length < 5) return { err: 'İl, ilçe ve adres dolu olmalı.' };
  for (const k of ['p1', 'p2', 'p6', 'e', 'k']) if (o[k] < 0 || o[k] > 600) return { err: 'Adetler geçersiz.' };
  const g = o.p1 + 2 * o.p2 + 6 * o.p6; if (g < 1) return { err: 'En az bir paket seç.' };
  if (o.e + o.k !== g) return { err: `Elmas + Kristal (${o.e + o.k}) toplam bardak sayısına (${g}) eşit olmalı.` };
  const kk = o.p1 * sx.price_1 + o.p2 * sx.price_2 + o.p6 * sx.price_6, ee = o.p1 * sx.price_e1 + o.p2 * sx.price_e2 + o.p6 * sx.price_e6;
  const auto = !o.e ? kpR2(kk) : !o.k ? kpR2(ee) : Math.round(kk * o.k / (o.e + o.k) + ee * o.e / (o.e + o.k)); // karışık: bardak oranına göre
  const free = !!body.free, why = ['kirik', 'eksik'].includes(body.free_why) ? body.free_why : 'kirik', fref = I(String(body.free_ref || '').replace(/\D/g, '')) || null;
  const amt = free ? 0 : String(body.amount ?? '').trim() === '' ? auto : kpR2(Number(String(body.amount).replace(',', '.')));
  if (!Number.isFinite(amt) || amt < 0 || amt > 1e6) return { err: 'Tutar geçersiz.' };
  return { o, amt, free, why, fref, pay: free ? 'nakit' : body.pay === 'kart' ? 'kart' : 'nakit' }; }
/* Beş Site yeni sipariş / düzenleme formu */
function bsParse(body) {
  const t = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n || 200);
  let ph = String(body.phone || '').replace(/\D/g, ''); if (ph.length === 12 && ph.startsWith('90')) ph = ph.slice(2); if (ph.length === 11 && ph.startsWith('0')) ph = ph.slice(1);
  const nm = t(body.name, 120).split(' '), last = nm.length > 1 ? nm.pop() : '', first = nm.join(' ');
  const P = { first, last, phone: '0' + ph, il: parseInt(body.il, 10) || 0, ilce: t(body.ilce, 60), mah: t(body.mah, 80), addr: t(body.addr, 400), note: t(body.note, 500), odeme: body.odeme === 'kart' ? 'kart' : 'nakit',
    amount: r2(Number(String(body.amount ?? '').replace(',', '.'))),
    items: (Array.isArray(body.items) ? body.items : []).map(x => ({ pid: parseInt(x.pid, 10) || 0, lid: parseInt(x.lid, 10) || 0, qty: parseInt(x.qty, 10) || 0 })).filter(x => x.pid > 0 && x.qty > 0).slice(0, 10) };
  if (!first || !last) return { err: 'Ad ve soyad gerekli.' }; if (!/^5\d{9}$/.test(ph)) return { err: 'Telefon 05xx xxx xx xx biçiminde olmalı.' };
  if (!(P.il >= 1 && P.il <= 81) || !P.ilce) return { err: 'İl ve ilçe seç.' }; if (P.addr.length < 5) return { err: 'Adresi yaz (sokak, bina no).' };
  if (!P.items.length) return { err: 'En az bir ürün seç.' }; if (P.items.some(x => x.qty > 50)) return { err: 'Adet geçersiz.' };
  if (!Number.isFinite(P.amount) || P.amount <= 0 || P.amount > 1e6) return { err: 'Tutar geçersiz.' };
  return P; }
/* İptal (GonderiSil): evrakı basılmamış gönderiyi Sürat'ta pasif eder */
async function srCancelRest(creds, ref) {
  const tries = [[creds.cari, creds.pass]]; if (creds.user && creds.user !== creds.cari) tries.push([creds.user, creds.pass]); if (creds.web && creds.web !== creds.pass) tries.push([creds.cari, creds.web]);
  let m = '';
  for (const [ck, pw] of tries) { const x = await srRest('GonderiSil', { CariKodu: ck, Sifre: pw, WebSiparisKodu: ref }); m = srRestMsg(x);
    const j = x.j && typeof x.j === 'object' ? x.j : {};
    if (x.ok && j.IsError === false) return { ok: true, msg: m || 'Silindi' };
    if (!srAuthErr(m)) return { ok: false, msg: m || ('HTTP ' + x.status), notFound: /bulunamad/i.test(m) }; }
  return { ok: false, msg: m };
}
/* SOAP adresi Cloudflare'a takıldıysa 30 dk ona hiç gidilmez */
async function srSoapBlocked(env) { return Date.now() < (Number(await getSetting(env, 'sr_soap_block')) || 0); }
async function srSoapMark(env, e) { if (e && (e.cf || /403|cloudflare/i.test(String(e.message)))) await setSetting(env, 'sr_soap_block', String(Date.now() + 30 * 60000)); }
async function srQuery(env, creds, ref, restOnly) {
  if (restOnly) return await srQueryRest(creds, ref); /* otomatik takip: eski adrese hiç gidilmez */
  try { return await srQueryRest(creds, ref); }
  catch (e) { if (await srSoapBlocked(env)) throw e; try { return await srQuerySoap(env, creds, ref); } catch (e2) { await srSoapMark(env, e2); throw e; } }
}
async function srQuerySoap(env, creds, ref) {
  const sc = await srSchema(env, false); const q = sc.query; if (!q) throw new Error('Sürat web servisinde gönderi sorgulama bulunamadı.');
  const px = q.params.map(p => { const n = p.name;
    const v = /cari|kullanici/i.test(n) ? creds.cari : /sifre|password|parola/i.test(n) ? (creds.pass || creds.web) : /siparis|referans|ozel|kod/i.test(n) ? ref : null;
    return v == null ? '' : `<${n}>${xmlEsc(v)}</${n}>`; }).join('');
  const body = `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><${q.method} xmlns="${sc.ns}">${px}</${q.method}></soap:Body></soap:Envelope>`;
  const r = await srFetch(SR_URL, { method: 'POST', headers: { 'content-type': 'text/xml; charset=utf-8', SOAPAction: `"${sc.ns.replace(/\/?$/, '/')}${q.method}"` }, body });
  const raw = await r.text(), fault = /<faultstring>([\s\S]*?)<\/faultstring>/.exec(raw);
  if (fault) throw new Error('Sürat: ' + fault[1].replace(/\s+/g, ' ').slice(0, 200));
  const t = raw.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  // Takip no: KargoTakipNo / TakipNo / KargoTakipNumarasi / Barkod… adlı herhangi bir alandan (JSON ya da XML)
  const no = (/<KargoTakipNo>\s*(\d{6,20})\s*</i.exec(t) || /KargoTakipNo["'\s:=]*(\d{6,20})/i.exec(t) || /<(\w*Takip\w*)>\s*(\d{8,20})\s*</i.exec(t) && [0, /<(\w*Takip\w*)>\s*(\d{8,20})\s*</i.exec(t)[2]] || /"\w*(?:Takip|Barkod)\w*"\s*:\s*"?(\d{8,20})/i.exec(t) || /<(?:\w*Barkod\w*)>\s*(\d{8,20})\s*</i.exec(t) || [])[1] || '';
  const durum = ((/<(?:Son)?Durum>([^<]{1,120})</i.exec(t) || /<Mesaj>([^<]{1,160})</i.exec(t) || [])[1] || '').trim();
  if (!r.ok) throw new Error(`Sürat ${r.status}: ${durum || t.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160)}`);
  return { no, durum, raw: srText(t).slice(0, 600) };
}
// DataSet cevabı: şema atılır, satırlar (<Table diffgr:id=…>) alan → değer olarak okunur
const srText = (t) => String(t).replace(/<xs:schema[\s\S]*?<\/xs:schema>/g, '').replace(/<\?xml[^>]*>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
function srRows(t) {
  const body = String(t).replace(/<xs:schema[\s\S]*?<\/xs:schema>/g, ''), out = [];
  for (const m of body.matchAll(/<(\w+)\s[^>]*diffgr:id="[^"]*"[^>]*>([\s\S]*?)<\/\1>/g)) { const o = {}; for (const f of m[2].matchAll(/<(\w+)(?:\s[^>]*)?>([^<]*)<\/\1>/g)) o[f[1]] = f[2].trim(); out.push(o); }
  return out;
}
async function srCall(env, method, params, val) {
  const sc = await srSchema(env, false);
  const px = params.map(p => { const v = val(p); return v == null ? '' : `<${p.name}>${xmlEsc(v)}</${p.name}>`; }).join('');
  const body = `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><${method} xmlns="${sc.ns}">${px}</${method}></soap:Body></soap:Envelope>`;
  const r = await srFetch(SR_URL, { method: 'POST', headers: { 'content-type': 'text/xml; charset=utf-8', SOAPAction: `"${sc.ns.replace(/\/?$/, '/')}${method}"` }, body });
  const raw = await r.text(), fault = /<faultstring>([\s\S]*?)<\/faultstring>/.exec(raw);
  if (fault) throw new Error('Sürat: ' + fault[1].replace(/\s+/g, ' ').slice(0, 200));
  return raw.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
}
// Cari koduna ait gönderiler (Sürat en çok 7 günlük aralık verir)
async function srList(env, cr, days, endMs, allRows) {
  const sc = await srSchema(env, false), ps = (sc.lists || {}).CariKoduveSifre; if (!ps) return null;
  const D = 86400000, tIst = Math.min(Date.now(), endMs || Date.now()) + 3 * 3600000, n = Math.max(1, Math.min(6, days || 6)); /* Sürat en çok 1 hafta verir: bugün (İstanbul) dahil n gün + yarın */
  let d0 = new Date(tIst - (n - 1) * D); const d1 = new Date(tIst + D);
  const fmt = (d, p) => /date/i.test(p.type) ? d.toISOString().slice(0, 10) + 'T00:00:00' : `${String(d.getUTCDate()).padStart(2, '0')}.${String(d.getUTCMonth() + 1).padStart(2, '0')}.${d.getUTCFullYear()}`;
  const call = (pw) => srCall(env, 'CariKoduveSifre', ps, p => /websiparis\w*olsun/i.test(p.name) ? (allRows ? 'false' : 'true') : /cari|kullanici/i.test(p.name) ? cr.cari : /sifre|password|parola/i.test(p.name) ? pw : /bas|ilk|start|from/i.test(p.name) ? fmt(d0, p) : /bit|son|end|to$/i.test(p.name) ? fmt(d1, p) : null);
  let t = await call(cr.pass); if (/hafta/i.test((/<Mesaj>([^<]{1,200})</i.exec(t) || [])[1] || '')) { d0 = new Date(tIst - 3 * D); t = await call(cr.pass); } /* yine aralık hatası: son 4 gün */
  if (cr.web && cr.web !== cr.pass && /hatal/i.test((/<Mesaj>([^<]{1,200})</i.exec(t) || [])[1] || '')) t = await call(cr.web);
  const rows = srRows(t), mesaj = ((/<Mesaj>([^<]{1,200})</i.exec(t) || [])[1] || '').trim();
  return { rows, mesaj, text: rows.length ? '' : srText(t).slice(0, 300) };
}
const srNorm = (x) => String(x || '').toLocaleUpperCase('tr').replace(/İ/g, 'I').replace(/Ç/g, 'C').replace(/Ğ/g, 'G').replace(/Ö/g, 'O').replace(/Ş/g, 'S').replace(/Ü/g, 'U').replace(/Â/g, 'A').replace(/Î/g, 'I').replace(/Û/g, 'U').replace(/[^A-Z0-9]/g, ''); // Türkçe harfler sadeleşir: Müjgan = MUJGAN
const srToks = (x) => String(x || '').split(/\s+/).map(srNorm).filter(t => t.length > 1).sort().join(' ');
// Listeden bizim gönderiyi bul: barkodumuz (LH…), sipariş no ya da alıcı adı
function srMatch(rows, ship) {
  const ref = srNorm(ship.ref), no = String(ship.order_no || '').replace(/\D/g, ''); let a = {}; try { a = JSON.parse(ship.addr || '{}'); } catch (e) {}
  const nm = srNorm(a.name), tk = srToks(a.name), byName = [];
  for (const r of rows) { const vals = Object.entries(r);
    if (vals.some(([, v]) => srNorm(v) === ref || srNorm(v).includes(ref))) return r;
    if (no && vals.some(([k, v]) => /referans|siparis|irsaliye/i.test(k) && String(v).replace(/\D/g, '') === no)) return r;
    if (nm && vals.some(([k, v]) => /alici|unvan|kisi/i.test(k) && !/adres|tel|gonderen/i.test(k) && (srNorm(v) === nm || (tk && srToks(v) === tk)))) byName.push(r); }
  if (byName.length > 1 && (a.ilce || a.il)) { const il = srNorm(a.il), ilce = srNorm(a.ilce); // aynı ad birden çok satırda: il/ilçeyle ayır
    const f = byName.filter(r => Object.entries(r).some(([k, v]) => /ilce/i.test(srNorm(k).toLowerCase()) && ilce && srNorm(v) === ilce) || Object.entries(r).some(([k, v]) => /il$/i.test(k) && il && srNorm(v) === il)); if (f.length === 1) return f[0]; }
  return byName.length === 1 ? byName[0] : null;
}
// Takip no sütunu: önce "Kargo Takip No" benzeri, sonra diğer takip/barkod sütunları; bizim/müşterinin referans sütunları (web, özel, müşteri, sipariş) kullanılmaz. Excel'de sayı 1,23E+12 / 123.0 gibi gelebilir
// Rapor satırını takip numarasıyla bul (web servisten gelen ya da elle girilen takip no); isimden önce denenir
const srByTrack = (rows, tracking) => { const tn = srCellNo(tracking); if (!tn) return null; return rows.find(m => Object.values(m).some(v => srCellNo(v) === tn)) || null; };
const srCellNo = (v) => { let t = String(v ?? '').trim().replace(/\s/g, ''); if (/^\d+(\.0+)?$/.test(t)) t = t.replace(/\.0+$/, ''); t = t.toLocaleUpperCase('tr').replace(/[^A-Z0-9]/g, ''); return t.length >= 8 && t.length <= 30 && (t.match(/\d/g) || []).length >= 6 && !/^LH/.test(t) ? t : ''; }; // harfli takip no da kabul (ör. SRT…); bizim LH barkodumuz hariç
const srRowTrack = (r) => { const E = Object.entries(r), K = (k) => srNorm(k), bad = /WEB|OZEL|ÖZEL|MUSTERI|MÜŞTERI|SIPARIS|SİPARİŞ|REFERANS|IRSALIYE/;
  for (const re of [/KARGOTAKIP|^TAKIPNO|^TAKIPNUMARA/, /TAKIP/, /BARKOD/]) for (const [k, v] of E) { const kk = K(k); if (re.test(kk) && !bad.test(kk)) { const n = srCellNo(v); if (n) return n; } }
  return ''; };
// Sürat raporu satırından gerçek ücret (Tutar: KDV ve posta vergisi dahil), desi, kapıda tahsilat ve teslim edilemedi bilgisi
const srPick = (r) => { const E = Object.entries(r).map(([k, v]) => [srNorm(k), String(v ?? '').trim()]), get = (re) => { const x = E.find(([k]) => re.test(k)); return x ? x[1] : ''; };
  const num = (t) => { if (!t) return null; const n = Number(/,\d{1,2}$/.test(t) ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '')); return Number.isFinite(n) ? n : null; };
  const iade = get(/^IADEDURUM$/), tes = get(/^TESLIMATDURUM$/), yer = get(/^BULUNDUGUYER$/);
  const undelivered = /^(EVET|E|1|TRUE)$/i.test(srNorm(iade)) || /IADE|TESLIMEDILEMEDI|GERIDON/.test(srNorm(tes + ' ' + yer));
  return { cost: num(get(/^TUTAR$/)), desi: num(get(/^TOPLAMDESI$/)), cod: num(get(/^KAPIDANTAHSILATTUTARI$/)) || 0, undelivered, durum: (tes || yer || '').slice(0, 80), teslim: get(/^TESLIMTARIHI$/).slice(0, 30), planned: get(/^PLANLANANTESLIMTARIHI$/).slice(0, 30) }; };
const srRowState = (r) => { for (const [k, v] of Object.entries(r)) if (/durum|islem|hareket/i.test(k) && v) return String(v).slice(0, 120); return ''; };
// Shopify'da siparişi "kargolandı" yapar ve takip numarasını müşteriye bildirir
// Gerekli yetkiler: read_merchant_managed_fulfillment_orders, write_merchant_managed_fulfillment_orders
async function shFulfill(env, c, gid, number) {
  let d; try { d = await shGql(env, c, `query($id:ID!){order(id:$id){fulfillmentOrders(first:10){nodes{id status}}}}`, { id: gid }); }
  catch (e) { throw new Error(/access|scope|denied/i.test(String(e.message)) ? 'Shopify uygulamasına read_merchant_managed_fulfillment_orders ve write_merchant_managed_fulfillment_orders yetkilerini ekleyip yeni sürüm yayınla, mağazada onayla.' : String(e.message || e)); }
  const open = (((d.order || {}).fulfillmentOrders || {}).nodes || []).filter(f => ['OPEN', 'IN_PROGRESS', 'SCHEDULED'].includes(f.status));
  if (!open.length) return { already: true };
  const r = await shGql(env, c, `mutation($f:FulfillmentInput!){fulfillmentCreate(fulfillment:$f){fulfillment{id status}userErrors{field message}}}`,
    { f: { lineItemsByFulfillmentOrder: open.map(f => ({ fulfillmentOrderId: f.id })), notifyCustomer: true, trackingInfo: { company: 'Sürat Kargo', number, url: SR_TRACK_URL(number) } } })
    .catch(e => { throw new Error(/access|scope|denied/i.test(String(e.message)) ? 'Shopify uygulamasına write_merchant_managed_fulfillment_orders yetkisini ekleyip yeni sürüm yayınla, mağazada onayla.' : String(e.message || e)); });
  const ue = r.fulfillmentCreate.userErrors || []; if (ue.length) throw new Error('Shopify: ' + ue.map(e => e.message).join(' · '));
  return { ok: true };
}
// Daha önce yanlış numarayla "kargolandı" yapılmış siparişin takip numarasını Shopify'da düzeltir (müşteriye yeni bildirim gider)
async function shFixTracking(env, c, gid, number) {
  const d = await shGql(env, c, `query($id:ID!){order(id:$id){fulfillments(first:10){id status trackingInfo{number company}}}}`, { id: gid });
  const fs = ((d.order || {}).fulfillments || []).filter(f => f.status !== 'CANCELLED'); if (!fs.length) return { none: true };
  for (const f of fs) { if ((f.trackingInfo || []).some(t => t.number === number)) continue;
    const r = await shGql(env, c, `mutation($id:ID!,$t:FulfillmentTrackingInput!){fulfillmentTrackingInfoUpdate(fulfillmentId:$id,trackingInfoInput:$t,notifyCustomer:true){fulfillment{id}userErrors{field message}}}`, { id: f.id, t: { company: 'Sürat Kargo', number, url: SR_TRACK_URL(number) } });
    const ue = r.fulfillmentTrackingInfoUpdate.userErrors || []; if (ue.length) throw new Error('Shopify: ' + ue.map(e => e.message).join(' · ')); }
  return { ok: true };
}
// Bir gönderinin takip numarasını sor; geldiyse Shopify'a işle
async function srTrackOne(env, row, cr, c, restOnly) {
  let tr = row.tracking || '', msg = row.track_msg || '';
  // Önce bizim barkodumuz (Web Takip No), bulunamazsa sipariş numarası (Referans No) ile sorulur
  if (!tr) { let q = await srQuery(env, cr, row.ref, restOnly); const alt = String(row.order_no || '').replace(/\D/g, '');
    // aynı siparişin önceki barkodları (pakete eski etiket yapıştırılmış olabilir), sonra sipariş no
    const deep = !restOnly || Math.random() < 0.15; /* otomatik takipte eski barkod / sipariş no ile ek sorgular ara sıra: her sipariş hızlıca sırayla sorulsun */
    if (!q.no && row.gid && deep) { const olds = (await env.DB.prepare(`SELECT ref FROM sr_ship WHERE gid=?1 AND ref<>?2 AND COALESCE(mode,'') <> 'manual' ORDER BY at DESC LIMIT 4`).bind(row.gid, row.ref).all()).results.map(x => x.ref);
      for (const r0 of olds) { const q1 = await srQuery(env, cr, r0, restOnly); if (q1.no) { q = q1; q.raw = (q1.durum || q1.raw) + ' (eski etiket ' + r0 + ')'; break; } } }
    if (!q.no && alt && deep && /bulunamad|yok|kay[ıi]t/i.test(q.durum || q.raw)) { const q2 = await srQuery(env, cr, alt, restOnly); if (q2.no || !/bulunamad/i.test(q2.durum || q2.raw)) q = q2; }
    tr = q.no; msg = q.no ? (q.durum || q.raw) : (q.durum || q.raw || '') + (restOnly ? ` [${cr.acct === 'cod' ? 'kapıda ödeme carisi' : 'normal cari'} ${String(cr.cari || '').slice(-2)}]` : ''); }
  if (tr) { const other = await env.DB.prepare(`SELECT order_no FROM sr_ship WHERE tracking=?1 AND gid<>?2 LIMIT 1`).bind(tr, row.gid || '').first(); /* aynı alıcının başka siparişinin takip no'su bağlanmaz (#3208 ← #3129) */
    if (other) { msg = `Bulunan takip no ${tr} ${other.order_no} siparişine ait; bağlanmadı`; tr = ''; } }
  const st = [env.DB.prepare('UPDATE sr_ship SET tracking=?2, track_at=?3, track_msg=?4 WHERE ref=?1').bind(row.ref, tr || null, iso(), String(msg || '').slice(0, 600))];
  let fulfilled = false, ferr = '';
  if (tr && !row.fulfilled_at && kbIsGid(row.gid)) fulfilled = true; /* Kristal Bardak: Shopify'a yazılmaz, takip no gelince gönderildi sayılır */ else if (tr && !row.fulfilled_at && shConfigured(c)) { try { const fr = await shFulfill(env, c, row.gid, tr); if (fr && fr.already) await shFixTracking(env, c, row.gid, tr); fulfilled = true; } catch (e) { ferr = String(e.message || e).slice(0, 300); } } // Shopify'da zaten kargolanmışsa takip no güncellenir
  if (fulfilled) st.push(env.DB.prepare('UPDATE sr_ship SET fulfilled_at=?2, fulfill_err=NULL WHERE gid=?1').bind(row.gid, iso()));
  if (tr && (tr !== row.tracking || row._fresh)) st.push(REV(env)); /* takip no geldi: açık ekranlar kendini yeniler */
  else if (ferr) st.push(env.DB.prepare('UPDATE sr_ship SET fulfill_err=?2 WHERE ref=?1').bind(row.ref, ferr));
  await env.DB.batch(st);
  return { ref: row.ref, tracking: tr, msg, fulfilled, err: ferr };
}
const SR_RET_AUTO_UNTIL = '2026-11-13'; // bu güne kadar Sürat'ın 'iade teslim edildi' dediği iadeler kabul sayılıp bir kez stoğa girer; sonrası sadece 'Depoya ulaştı' ile
// Sürat iadesi depoya ulaştı: siparişin (iptal edilmemiş) ürünleri stoğa eklenir; on=false geri alır
async function srRetStock(env, takip, on, auto) {
  const r = await env.DB.prepare('SELECT * FROM sr_ret WHERE takip=?1').bind(takip).first(); if (!r) return { err: 'İade bulunamadı.' }; if (!r.no) return { err: 'Bu iade bir siparişe bağlı değil; önce bağla.' };
  const ex = await env.DB.prepare('SELECT * FROM sr_ret_in WHERE takip=?1').bind(takip).first();
  if (on && ex) return { err: 'Bu iade zaten stoğa eklenmiş.' }; if (!on && !ex) return { err: 'Bu iade stoğa eklenmemiş.' };
  { const kid = kpIdOfNo(r.no); if (kid && env.KDB) { // Kristal Bardak iadesi: sipariş 'Depoya ulaştı' olur, stok Kristal stok eşitlemesiyle (tek stok) geri eklenir
    const ko = await env.KDB.prepare('SELECT id, status, qty_elmas, qty_kristal FROM orders WHERE id=?1').bind(kid).first(); if (!ko) return { err: `Kristal Bardak #${kid} bulunamadı.` };
    const ts = new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 19).replace('T', ' '), to = on ? 'iade_depoda' : 'iade_yolda';
    if (ko.status !== to) await env.KDB.batch([env.KDB.prepare('UPDATE orders SET status=?2, status_date=?3 WHERE id=?1').bind(kid, to, ts.slice(0, 10)), env.KDB.prepare('INSERT INTO order_log(order_id, ts, from_status, to_status) VALUES(?1,?2,?3,?4)').bind(kid, ts, ko.status, to)]);
    const L = [['elmas', ko.qty_elmas], ['kristal', ko.qty_kristal]].filter(x => x[1] > 0).map(([k, q]) => ({ pkey: KP_PKEY[k], name: k === 'elmas' ? 'Elmas' : 'Kristal', qty: q }));
    await env.DB.batch(on ? [env.DB.prepare('INSERT INTO sr_ret_in(takip, no, at, lines, auto) VALUES(?1,?2,?3,?4,?5)').bind(takip, r.no, iso(), JSON.stringify(L), auto ? 1 : 0), REV(env)] : [env.DB.prepare('DELETE FROM sr_ret_in WHERE takip=?1').bind(takip), REV(env)]);
    try { await kpStockSync(env); } catch (e) {}
    return { ok: true, lines: L, orderNo: 'Kristal #' + kid }; } }
  const o = await env.DB.prepare(`SELECT id, order_no, lines, version FROM orders WHERE channel IN ('shopify','kristal') AND replace(replace(order_no,'#',''),'KB','')=?1`).bind(r.no).first(); if (!o) return { err: `#${r.no} siparişlerde bulunamadı.` };
  const lines = JSON.parse(o.lines || '[]'), st = [guardStmt(env, `(SELECT version FROM orders WHERE id=?1)=?2`, o.id, o.version)], L = [];
  if (on) { for (const l of lines) { const q = l.status === 'cancelled' ? 0 : Math.max(0, (Number(l.applied) || 0) - (Number(l.rin) || 0)); if (!q || !l.pkey) continue; /* iptal edilmiş satırın stoğu iptalde zaten geri eklendi */
      st.push(...changeQty(env, l.pkey, q, { type: 'ret', channel: 'shopify', ref: o.order_no, note: auto ? 'Sürat iadesi (13.11 öncesi, kabul sayıldı)' : 'Sürat iadesi depoya ulaştı' })); l.rin = (Number(l.rin) || 0) + q; L.push({ key: l.key, pkey: l.pkey, name: l.name || l.sku || '', qty: q }); }
    st.push(env.DB.prepare('INSERT INTO sr_ret_in(takip, no, at, lines, auto) VALUES(?1,?2,?3,?4,?5)').bind(takip, r.no, iso(), JSON.stringify(L), auto ? 1 : 0), srRetMark(env, r.no, r), ...srStatsReset(env)); /* depoya ulaştı: kârda teslim edilemedi */ }
  else { let P = []; try { P = JSON.parse(ex.lines || '[]'); } catch (e) {}
    for (const p of P) { const q = Number(p.qty) || 0; if (!q || !p.pkey) continue; st.push(...changeQty(env, p.pkey, -q, { type: 'adjust', channel: 'shopify', ref: o.order_no, note: 'Sürat iadesi stok girişi geri alındı' })); const l = lines.find(z => z.key === p.key); if (l) { l.rin = Math.max(0, (Number(l.rin) || 0) - q); if (!l.rin) delete l.rin; } }
    st.push(env.DB.prepare('DELETE FROM sr_ret_in WHERE takip=?1').bind(takip), srRetUnmark(env, r.no), ...srStatsReset(env)); }
  st.push(env.DB.prepare('UPDATE orders SET lines=?1, version=version+1, updated_at=?2 WHERE id=?3').bind(JSON.stringify(lines), iso(), o.id), unguard(env), REV(env));
  try { await env.DB.batch(st); } catch (e) { return { err: 'Sipariş az önce güncellendi; tekrar dene.' }; }
  return { ok: true, lines: L, orderNo: o.order_no };
}
// Sürat iade listesindeki gönderi: siparişte 'teslim edilemedi' (satış ve maliyet yok), ücret Sürat'ın kestiği
const srRetMark = (env, no, x) => env.DB.prepare(`INSERT INTO sr_cost(no, tracking, cost, desi, cod_amount, undelivered, durum, teslim, at, ret_real) VALUES(?1,?2,?3,?4,?5,1,?6,?7,?8,1) ON CONFLICT(no) DO UPDATE SET tracking=excluded.tracking, cost=COALESCE(excluded.cost, sr_cost.cost), desi=COALESCE(excluded.desi, sr_cost.desi), cod_amount=excluded.cod_amount, undelivered=1, durum=excluded.durum, teslim=excluded.teslim, at=excluded.at, ret_real=1`) /* iade kaydında ücret yoksa gidiş ücreti (Sürat) kalır */
  .bind(no, x.takip, Number(x.fee) > 0 ? x.fee : null, x.desi || null, x.cod || 0, ('İade · ' + (x.durum || '')).slice(0, 80), x.teslim || null, iso());
// Sürat iadesinin anlık durumu: sipariş koduyla (WebSiparisKodu) iki cariye sorulur, takip no'su tutan kayıt alınır. Sadece gösterim
async function srRetLive(env, x) {
  const web = String(x.web || '').trim(); if (!web) return { err: 'Bu iadenin Sürat\'ta sipariş kodu yok (şube elle açmış); anlık sorgu yapılamıyor, durum yüklediğin Excel\'den.' };
  let last = '';
  for (const acct of ['cod', '']) { const cr = await srCreds(env, acct); if (!cr.pass || (acct === 'cod' && cr.acct !== 'cod')) continue;
    const x2 = await srRest('KargoTakipHareketDetayi', { CariKodu: cr.cari, Sifre: cr.pass, WebSiparisKodu: web }); const j = x2.j && typeof x2.j === 'object' ? x2.j : null, G = j && Array.isArray(j.Gonderiler) ? j.Gonderiler : [];
    const g = G.find(z => z && srDig(z.KargoTakipNo) === srDig(x.takip)); if (!g) { last = srRestMsg(x2) || last; continue; }
    const durum = [g.KargonunDurumu, g.KargonunBulunduguYer].filter(Boolean).join(' · ').slice(0, 160), tes = srDay(g.TeslimTarihi), deliv = !!tes || /teslim ?edildi/.test(srTrl(g.KargonunDurumu)) && !/edilemedi/.test(srTrl(g.KargonunDurumu));
    const T = deliv ? (tes || trDay(Date.now())) : null;
    await env.DB.prepare('UPDATE sr_ret SET live_durum=?2, live_at=?3, live_teslim=COALESCE(?4, live_teslim) WHERE takip=?1').bind(x.takip, durum || null, iso(), T).run();
    return { ok: true, durum, teslim: T }; }
  await env.DB.prepare('UPDATE sr_ret SET live_at=?2 WHERE takip=?1').bind(x.takip, iso()).run();
  return { err: 'Sürat bu iadeyi bulamadı' + (last ? ': ' + last : '') };
}
const srDig = (v) => String(v == null ? '' : v).replace(/\D/g, '').replace(/^0+/, '');
const srTrl = (v) => String(v || '').replace(/[İIı]/g, 'i').toLowerCase();
/* Sürat GonderilenKargoDetayi: cariye fatura edilen bütün gönderiler (şubenin açtıkları dahil). Gerçek ücret kâra, alıcısı Lilya olanlar Sürat iadeleri listesine. Stok/kâr iadesi yine sadece Depoya ulaştı ile */
async function srGkdWindow(env, acct, d0) {
  const cr = await srCreds(env, acct); if (!cr.pass || (acct === 'cod' && cr.acct !== 'cod')) return { skip: true };
  const D = 86400000, a = new Date(Date.parse(d0 + 'T00:00:00Z')), b = new Date(Math.min(a.getTime() + 5 * D, Date.parse(trToday() + 'T00:00:00Z'))), f = (d) => `${String(d.getUTCDate()).padStart(2, '0')}.${String(d.getUTCMonth() + 1).padStart(2, '0')}.${d.getUTCFullYear()}`;
  const ps = [{ name: 'CariKodu' }, { name: 'Sifre' }, { name: 'BasTar' }, { name: 'BitTar' }];
  const t = await srCall(env, 'GonderilenKargoDetayi', ps, (p) => p.name === 'CariKodu' ? cr.cari : p.name === 'Sifre' ? cr.pass : p.name === 'BasTar' ? f(a) : f(b));
  const i = t.indexOf('{'), j = JSON.parse(t.slice(i, t.lastIndexOf('}') + 1)); if (j.IsError) throw new Error('Sürat: ' + (j.errorMessage || 'hata'));
  const G = (j.Gonderiler || []).filter(x => x && x.TakipNo); if (!G.length) return { n: 0, to: b.toISOString().slice(0, 10) };
  const dt = (v) => { const x = String(v || '').trim(); if (/^\d{4}-\d{2}-\d{2}/.test(x)) return x.slice(0, 16).replace('T', ' '); const m = /^(\d{2})\.(\d{2})\.(\d{4})(?:\s+(\d{2}:\d{2}))?/.exec(x); return m ? `${m[3]}-${m[2]}-${m[1]}${m[4] ? ' ' + m[4] : ''}` : ''; };
  const num = (v) => { const n = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : 0; };
  const takips = G.map(x => String(x.TakipNo).replace(/\D/g, '')), webNos = [...new Set(G.map(x => String(x.WebSiparisKodu || '').replace(/^LH/i, '').replace(/\D/g, '')).filter(Boolean))];
  const byTrk = new Map((await selectIn(env, 'SELECT tracking, order_no FROM sr_ship', 'tracking', takips)).map(x => [x.tracking, String(x.order_no).replace(/\D/g, '')]));
  const shNo = new Set((webNos.length ? (await selectIn(env, `SELECT order_no, channel FROM orders`, 'order_no', webNos.flatMap(n => ['#' + n, 'KB' + n]))).filter(x => x.channel === 'shopify' || x.channel === 'kristal') : []).map(x => String(x.order_no).replace(/\D/g, '')));
  const st = []; let fee = 0, ret = 0;
  for (const x of G) { const takip = String(x.TakipNo).replace(/\D/g, ''), w = String(x.WebSiparisKodu || '').replace(/^LH/i, '').replace(/\D/g, ''), no = (w && shNo.has(w)) ? w : (byTrk.get(takip) || ''), us = /lilya/i.test(String(x.AliciUnvan || '')), ua = /^(üa|ua)$/i.test(String(x.OdemeSekli || '').replace(/\s/g, ''));
    const tut = num(x.Tutar), tes = dt(x.TeslimTarihi), durum = [x.Durum || x.TeslimatDurum, x.SonBulunduguYer].filter(Boolean).join(' · ').slice(0, 120);
    if (us && !ua) { ret++; st.push(env.DB.prepare(`INSERT INTO sr_ret(takip, web, gonderen, il, fatura, teslim, durum, fee, desi, cod, no, how, at) VALUES(?1,?2,'','',?3,?4,?5,?6,NULL,0,?7,?8,?9)
        ON CONFLICT(takip) DO UPDATE SET web=COALESCE(NULLIF(excluded.web,''), sr_ret.web), teslim=COALESCE(excluded.teslim, sr_ret.teslim), durum=excluded.durum, fee=excluded.fee, no=CASE WHEN sr_ret.how='manual' THEN sr_ret.no ELSE COALESCE(sr_ret.no, excluded.no) END, how=CASE WHEN sr_ret.no IS NULL AND excluded.no IS NOT NULL THEN excluded.how ELSE sr_ret.how END, at=excluded.at`)
        .bind(takip, x.WebSiparisKodu || '', dt(x.OlusturulmaTarihi), tes || null, durum, tut, no || null, no ? 'servis' : '', iso())); }
    if (no && tut > 0 && !ua) { fee++; st.push(env.DB.prepare(`INSERT INTO sr_cost(no, tracking, cost, durum, teslim, at, cost_all) VALUES(?1,?2,?3,?4,?5,?6,1) ON CONFLICT(no) DO UPDATE SET cost=CASE WHEN sr_cost.ret_real=1 AND sr_cost.cost IS NOT NULL THEN sr_cost.cost ELSE excluded.cost END, tracking=CASE WHEN sr_cost.ret_real=1 THEN sr_cost.tracking ELSE excluded.tracking END, cost_all=CASE WHEN sr_cost.ret_real=1 THEN sr_cost.cost_all ELSE 1 END, teslim=CASE WHEN sr_cost.ret_real=1 THEN sr_cost.teslim ELSE COALESCE(excluded.teslim, sr_cost.teslim) END, at=excluded.at`)
        .bind(no, takip, tut, durum || null, us ? null : (tes || null), iso())); } }
  if (st.length) { st.push(env.DB.prepare('DELETE FROM daily_stats WHERE day >= ?1').bind(a.toISOString().slice(0, 10)), setStmt(env, 'home_cache', '')); for (let k = 0; k < st.length; k += 80) await env.DB.batch(st.slice(k, k + 80)); }
  return { n: G.length, fee, ret, to: b.toISOString().slice(0, 10) };
}
// Giden gönderide Sürat "iade / teslim edilemedi" diyorsa (Sürat ayrı iade kaydı açmasa da) iade listesine düşer: aynı takip no ile; sonradan gelen Sürat iade kaydı aynı satırı günceller. Stok/kâr yine sadece Depoya ulaştı ile
async function srRetFromOut(env) {
  const { results } = await env.DB.prepare(`SELECT s.ref, s.order_no, s.addr, s.tracking, s.at, s.fulfilled_at, s.live_durum, s.live_yer, s.live_at, s.live_und, c.undelivered, r.iade
    FROM sr_ship s LEFT JOIN sr_cost c ON c.no = replace(replace(s.order_no,'#',''),'KB','') LEFT JOIN sr_rows r ON r.takip = s.tracking AND COALESCE(r.cancelled,0) = 0
    WHERE COALESCE(s.tracking,'') <> '' AND s.at > ?1 AND s.at = (SELECT MAX(at) FROM sr_ship t WHERE t.gid = s.gid)`).bind(iso(Date.now() - 30 * 86400000)).all();
  const und = results.filter(x => x.live_at ? !!x.live_und : (!!x.undelivered || /^(EVET|E|1)$/i.test(String(x.iade || ''))));
  if (!und.length) return 0;
  const have = await env.DB.prepare('SELECT takip, no FROM sr_ret').all(), T = new Set(have.results.map(x => srDig(x.takip))), N = new Set(have.results.map(x => String(x.no || '')).filter(Boolean));
  const st = [];
  for (const x of und) { const takip = String(x.tracking).replace(/\D/g, ''), no = String(x.order_no || '').replace(/\D/g, ''); if (!takip || T.has(srDig(takip)) || (no && N.has(no))) continue;
    let a = {}; try { a = JSON.parse(x.addr || '{}'); } catch (e) {} const t = Date.parse(x.fulfilled_at || x.at) || Date.now(), f = new Date(t + 3 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
    st.push(env.DB.prepare(`INSERT INTO sr_ret(takip, web, gonderen, il, fatura, teslim, durum, fee, desi, cod, no, how, at) VALUES(?1,?2,?3,?4,?5,NULL,?6,NULL,NULL,0,?7,'giden',?8) ON CONFLICT(takip) DO NOTHING`)
      .bind(takip, x.ref || '', String(a.name || '').slice(0, 80), String(a.il || '').slice(0, 40), f, [x.live_durum, x.live_yer].filter(Boolean).join(' · ').slice(0, 120) || 'Teslim edilemedi · iade', no || null, iso()));
    T.add(srDig(takip)); if (no) N.add(no); }
  for (let k = 0; k < st.length; k += 80) await env.DB.batch(st.slice(k, k + 80));
  if (st.length) await env.DB.batch([REV(env)]);
  return st.length;
}
// Geçmiş 17.10'dan 6'şar günlük parçalarla bir kez toplanır; sonra son 6 gün yarım saatte bir yenilenir
async function srGkdSync(env, t0) {
  const s = await getSettings(env, ['gkd_cursor', 'gkd_at', 'gkd_err']), today = trToday(); let cur = s.gkd_cursor || '2026-10-17', back = cur <= today;
  if (!back) { if (t0 - (Number(s.gkd_at) || 0) < 30 * 60000) return null; cur = trDay(Date.now() - 5 * 86400000); }
  const res = {}; try { for (const acct of ['', 'cod']) res[acct || 'normal'] = await srGkdWindow(env, acct, cur); } catch (e) { await setSetting(env, 'gkd_err', iso() + ' · ' + String(e.message || e).slice(0, 200)); return { err: true }; }
  const next = trDay(Date.parse(cur + 'T12:00:00Z') + 6 * 86400000 - 3 * 3600000);
  await env.DB.batch([setStmt(env, 'gkd_cursor', back ? next : (s.gkd_cursor || next)), setStmt(env, 'gkd_at', String(t0)), setStmt(env, 'gkd_err', ''), setStmt(env, 'gkd_last', JSON.stringify({ at: iso(), from: cur, res }).slice(0, 600)), REV(env)]);
  return res;
}
// Siparişe bağlı olmayan Sürat iadeleri için aday siparişler: Sürat gönderisindeki alıcı adı (Türkçe harf / büyük-küçük / sıra farkı yok, ara ad olabilir) ve ±10 gün. Tek aday varsa bağlanır
async function srRetSuggest(env) {
  const { results: U } = await env.DB.prepare(`SELECT * FROM sr_ret WHERE no IS NULL AND COALESCE(gonderen,'') <> ''`).all(); if (!U.length) return new Map();
  const { results: S } = await env.DB.prepare(`SELECT order_no, addr, at FROM sr_ship WHERE at > '2026-10-01'`).all(), D = 86400000, C = [];
  for (const x of S) { let a = {}; try { a = JSON.parse(x.addr || '{}'); } catch (e) {} const toks = String(a.name || '').split(/\s+/).map(srNorm).filter(t => t.length > 1); if (toks.length) C.push({ no: String(x.order_no || '').replace(/\D/g, ''), name: a.name || '', il: a.il || '', t: Date.parse(x.at) || 0, toks }); }
  const out = new Map(), auto = [];
  for (const r of U) { const tk = String(r.gonderen).split(/\s+/).map(srNorm).filter(t => t.length > 1), ft = Date.parse(String(r.fatura || '').replace(' ', 'T') + ':00+03:00') || 0; if (!tk.length) continue;
    const sameSet = (a, b) => a.length === b.length && a.every(t => b.includes(t)), inc = (a, b) => a.every(t => b.includes(t)), fl = (a, b) => a[0] === b[0] && a[a.length - 1] === b[b.length - 1];
    const cand = [...new Map(C.filter(c => (!ft || Math.abs(c.t - ft) <= 10 * D) && (sameSet(tk, c.toks) || inc(tk, c.toks) || inc(c.toks, tk) || fl(tk, c.toks))).map(c => [c.no, c])).values()].sort((a, b) => Math.abs(a.t - ft) - Math.abs(b.t - ft));
    if (cand.length === 1) auto.push([r, cand[0].no]); else if (cand.length) out.set(r.takip, cand.slice(0, 5).map(c => ({ no: c.no, name: c.name, il: c.il, day: trDay(c.t) }))); }
  for (const [r, no] of auto) { await env.DB.prepare(`UPDATE sr_ret SET no=?2, how='auto2' WHERE takip=?1 AND no IS NULL`).bind(r.takip, no).run();
    const tes = String(r.teslim || '').slice(0, 10); if (tes && tes <= SR_RET_AUTO_UNTIL && !(await env.DB.prepare('SELECT 1 FROM sr_ret_in WHERE takip=?1').bind(r.takip).first())) { try { await srRetStock(env, r.takip, true, true); } catch (e) {} } }
  return out;
}
// İade henüz depoya ulaşmadı: kâr hesabında satış geri gelir (Sürat iade işareti kalkar, kargo tarifeden)
const srRetUnmark = (env, no) => env.DB.prepare(`UPDATE sr_cost SET undelivered=0, ret_real=NULL, cost=NULL, durum=NULL WHERE no=?1 AND ret_real=1`).bind(no);
const srStatsReset = (env) => [env.DB.prepare(`DELETE FROM daily_stats WHERE day >= '2026-10-17'`), setStmt(env, 'home_cache', '')];
// Yoldaki gönderinin durumu: Sürat listesinden (Durum / TeslimatDurum / SonBulunduguYer) ya da tek tek sorgudan
const srDay = (v) => { const d = dlvDay(v); return d && d >= '2020-01-01' && d <= trDay(Date.now() + 86400000) ? d : null; }; /* Sürat boş tarihi 01.01.0001 yazabiliyor */
function srLiveFromRow(r) { const g = (re) => { for (const [k, v] of Object.entries(r)) if (re.test(k) && v != null && String(v).trim()) return String(v).trim(); return ''; };
  const durum = g(/^durum$/i) || srRowState(r), td = g(/teslimatdurum/i), yer = g(/sonbulundu|bulundugu/i), alan = g(/teslimalan/i), all = [durum, td].join(' ');
  const deliv = /teslim edildi/i.test(all) && !/edilmedi|edilemedi/i.test(all), und = /iade|edilemedi|devir/i.test(all) && !deliv;
  return { durum: [durum, td && td !== durum ? td : ''].filter(Boolean).join(' · ').slice(0, 120), yer: yer.slice(0, 80), teslim: deliv ? (srDay(g(/teslimtarih/i)) || trDay(Date.now())) : null, und: und ? 1 : 0, alan }; }
function srLiveFromQuery(q) { const all = String(q.durum || '') ; const deliv = !!srDay(q.teslim) || (/teslim edildi/i.test(all) && !/edilmedi|edilemedi/i.test(all)), und = !deliv && (/iade|edilemedi/i.test(all) || /^(true|1|evet)$/i.test(String(q.iade || '')));
  const [durum, yer] = String(q.durum || '').split(' · '); return { durum: (durum || '').slice(0, 120), yer: (yer || '').slice(0, 80), teslim: deliv ? (srDay(q.teslim) || trDay(Date.now())) : null, und: und ? 1 : 0 }; }
async function srLiveQuery(env, row, crs, max) { const refs = [row.ref]; try { for (const x of (await env.DB.prepare('SELECT DISTINCT ref FROM sr_ship WHERE gid=?1 AND ref<>?2 ORDER BY at DESC LIMIT 4').bind(row.gid, row.ref).all()).results) refs.push(x.ref); } catch (e) {}
  const own = (row.acct || '') === 'cod' ? 'cod' : '', cl = [crs[own], crs[own === 'cod' ? '' : 'cod']].filter(c => c && c.pass); let first = null, n = 0;
  for (const ref of refs) for (const cr of cl) { if (n++ >= (max || 8)) return first; let q = null; try { q = await srQueryRest(cr, ref); } catch (e) { continue; }
    if (q && q.no && (!row.tracking || q.no === String(row.tracking))) return q; if (q && q.no && !first) first = q; if (!first && q && q.durum && !/bulunamad/i.test(q.durum) && ref === row.ref && cr === cl[0]) first = q; }
  return first; }
async function srLiveSave(env, ref, L) { await env.DB.prepare('UPDATE sr_ship SET live_durum=?2, live_yer=?3, live_at=?4, live_teslim=COALESCE(?5, live_teslim), live_und=?6 WHERE ref=?1').bind(ref, L.durum || null, L.yer || null, iso(), L.teslim || null, L.und || 0).run(); }
async function srLiveRefresh(env, lists, crs, dl) {
  const { results } = await env.DB.prepare(`SELECT s.* FROM sr_ship s WHERE COALESCE(s.tracking,'') <> '' AND s.live_teslim IS NULL AND s.at > ?1 AND s.at = (SELECT MAX(at) FROM sr_ship t WHERE t.gid = s.gid) AND (s.live_at IS NULL OR s.live_at < ?2 OR (s.live_durum LIKE '%kabul bekleniyor%' AND s.live_at < ?3)) ORDER BY COALESCE(s.live_at,'') LIMIT 120`).bind(iso(Date.now() - 30 * 86400000), iso(Date.now() - 30 * 60000), iso(Date.now() - 5 * 60000)).all();
  let n = 0, solo = 0, winCalls = 0; const wins = {};
  for (const r of results) { if (dl && Date.now() > dl) break; let L = null;
    const byNo = (rows) => rows && rows.find(x => Object.values(x).some(v => String(v).trim() === String(r.tracking)));
    for (const rows of [lists[r.acct || ''], lists[(r.acct || '') === 'cod' ? '' : 'cod']]) { if (!rows) continue; const m = byNo(rows) || srMatch(rows, r); if (m) { L = srLiveFromRow(m); break; } }
    // Takip no elle girildiyse ya da kayıt eskiyse: gönderinin tarihindeki haftanın Sürat listesine bakılır (takip no ile eşleşir)
    if (!L && winCalls < 6) { const t = Date.parse(r.fulfilled_at || r.at) || Date.now(), end = Math.min(Date.now(), t + 3 * 86400000), key = trDay(end);
      for (const acct of ['', 'cod']) { const c = crs[acct]; if (!c || !c.pass || (acct === 'cod' && c.acct !== 'cod')) continue; const k = acct + '|' + key;
        if (!(k in wins)) { winCalls++; try { const W = await srList(env, c, 6, end), W2 = await srList(env, c, 6, end, true); wins[k] = [...((W && W.rows) || []), ...((W2 && W2.rows) || [])]; } catch (e) { wins[k] = null; } }
        const m = byNo(wins[k]); if (m) { L = srLiveFromRow(m); break; } } }
    if (!L) { solo++; try { const q = await srLiveQuery(env, r, crs, 4); if (q && (q.no || q.durum) && !(r.tracking && q.no !== String(r.tracking) && /kabul bekl/i.test(q.durum || ''))) L = srLiveFromQuery(q); } catch (e) {} } /* takip no başka kayda aitse 'kabul bekleniyor' yazılmaz */
    if (L) { await srLiveSave(env, r.ref, L); n++; } }
  if (n) await env.DB.batch([REV(env)]);
  return n; }
// Listedeki takip no Sürat kaydı oluşur oluşmaz yazılır (paket kuryeye verilmeden). Sipariş ancak Sürat paketi teslim aldıysa takibe geçer
function srAccepted(row) { const d = (Object.entries(row).find(([k]) => /^durum$/i.test(k)) || [])[1] || '', all = Object.entries(row).filter(([k]) => /durum|bulundu/i.test(k)).map(([, v]) => String(v || '')).join(' ').toLocaleLowerCase('tr');
  if (/kabul bekl|veri aktar|hazırlan|hazirlan|oluşturul|olusturul/.test(String(d).toLocaleLowerCase('tr'))) return false;
  return /şube|sube|aktarma|transfer|yolda|dağıtım|dagitim|kurye|teslim edildi|devir|iade|araç|arac/.test(all); }
async function srTrackPending(env, limit, dl) {
  const cr0 = await srCreds(env); if (!cr0.cari || !cr0.pass) return null;
  if (!limit && Date.now() < (Number(await getSetting(env, 'sr_block_until')) || 0)) return { checked: 0, tracked: 0, fulfilled: 0, items: [], paused: true };
  const c = await shCreds(env);
  const { results: all } = await env.DB.prepare(`SELECT * FROM sr_ship s WHERE fulfilled_at IS NULL AND COALESCE(mode,'') <> 'manual' AND at > ?1 AND at = (SELECT MAX(at) FROM sr_ship t WHERE t.gid = s.gid) ORDER BY COALESCE(track_at, '') LIMIT ${Math.min(200, limit || 15)}`).bind(iso(Date.now() - 21 * 86400000)).all();
  const out = [];
  // Sürat takip numarasını gönderi kaydedilince verir; detay sorgusu ise ancak şube kabulünden sonra cevap verir. Bu yüzden önce iki carinin gönderi listesine bakılır
  // (barkod, irsaliye/sipariş no ya da alıcı adıyla eşleşir; kayıt hangi cariye düşmüş olursa olsun bulunur). Liste alınamazsa takip durmaz, detay sorgusuyla devam eder.
  const lists = {}; const listFor = async (acct) => { if (acct in lists) return lists[acct]; lists[acct] = null; try { const cr = await srCreds(env, acct); if (cr.pass && (acct === '' || cr.acct === 'cod')) { const L = await srList(env, cr, 6); lists[acct] = (L && L.rows) || null; } } catch (e) {} return lists[acct]; };
  if (all.some(r => !r.tracking)) for (const acct of ['', 'cod']) { await listFor(acct); }
  for (const r of all) if (!r.tracking) { const own = lists[r.acct || ''], other = lists[(r.acct || '') === 'cod' ? '' : 'cod'];
    for (const rows of [own, other]) { if (!rows || !rows.length) continue; const m = srMatch(rows, r), tn = m && srRowTrack(m) && srAccepted(m) ? srRowTrack(m) : ''; if (tn) { r.tracking = tn; r._fresh = true; r.track_msg = srRowState(m) || 'Sürat listesinden'; break; } } }
  // Listede takip no'su bulunanlar önce işlenir (Shopify'a hemen işlensin); kalanlar en uzun süredir sorulmayandan başlayarak tek tek sorulur
  all.sort((a, b) => (b._fresh ? 2 : b.tracking ? 1 : 0) - (a._fresh ? 2 : a.tracking ? 1 : 0));
  const crs = { '': await srCreds(env, ''), cod: await srCreds(env, 'cod') };
  const tdl = dl ? Date.now() + Math.max(4000, (dl - Date.now()) * 0.45) : null; /* sürenin yarısı takip no'ya, kalanı yoldaki gönderilerin durumuna */
  { const results = all; for (const r of results) { if (tdl && Date.now() > tdl) break; if (!r._fresh && r.track_at && Date.now() - Date.parse(r.track_at) < 120000) continue; const cr = crs[(r.acct || '') === 'cod' ? 'cod' : '']; if (!cr.pass) continue; try { out.push(await srTrackOne(env, r, cr, c, true)); } catch (e) { out.push({ ref: r.ref, err: String(e.message || e) }); try { await env.DB.prepare('UPDATE sr_ship SET track_at=?2, track_msg=?3 WHERE ref=?1').bind(r.ref, iso(), ('Otomatik takip hatası: ' + String(e.message || e)).slice(0, 300)).run(); } catch (x) {} /* hata verse de sıranın sonuna geçer, diğerleri beklemez */ await setSetting(env, 'sr_track_err', iso() + ' · ' + String(e.message || e).slice(0, 200)); if (e.cf && /yeni adres/.test(String(e.message))) { await setSetting(env, 'sr_block_until', String(Date.now() + 5 * 60000)); break; } /* tek siparişin hatası diğerlerini durdurmaz */ } } }
  if (out.length && !out.some(x => x.err && /403|cloudflare|attention/i.test(x.err))) await setSetting(env, 'sr_track_err', '');
  try { if (!dl || Date.now() < dl) { for (const acct of ['', 'cod']) if (!(acct in lists)) await listFor(acct); await srLiveRefresh(env, lists, crs, dl); } } catch (e) {}
  return { checked: out.length, tracked: out.filter(x => x.tracking).length, fulfilled: out.filter(x => x.fulfilled).length, items: out };
}
// Sürat: iki cari olabilir: varsayılan (online ödemeli) ve kapıda ödeme carisi (acct='cod'; girilmemişse varsayılan kullanılır)
async function srCreds(env, acct) { const s = await getSettings(env, ['sr_cari', 'sr_user', 'sr_pass', 'sr_web', 'sr_desi', 'sr2_cari', 'sr2_user', 'sr2_pass', 'sr2_web']);
  if (acct === 'cod' && s.sr2_pass && (s.sr2_user || s.sr2_cari)) { const cari = s.sr2_cari || s.sr2_user; return { acct: 'cod', cari, user: s.sr2_user || cari, pass: s.sr2_pass, web: s.sr2_web || '', desi: Number(s.sr_desi) || 2 }; }
  const cari = env.SURAT_CARI_KODU || s.sr_cari || ''; return { acct: '', cari, user: env.SURAT_KULLANICI || s.sr_user || cari, pass: env.SURAT_SIFRE || s.sr_pass || '', web: env.SURAT_WEB_SIFRE || s.sr_web || '', desi: Number(s.sr_desi) || 2 }; }
const SR_ORDER_Q = `query($id:ID!){order(id:$id){id name email phone cancelledAt displayFulfillmentStatus shippingAddress{${'firstName lastName company address1 address2 city province provinceCode zip country countryCodeV2 phone'}} paymentGatewayNames totalPriceSet{shopMoney{amount}} totalOutstandingSet{shopMoney{amount}}
  lineItems(first:50){nodes{name sku quantity unfulfilledQuantity variant{id} discountedUnitPriceAfterAllDiscountsSet{shopMoney{amount}} image{url}}}}}`;
function shAddrErr(e) {
  const m = String((e && e.message) || e);
  if (/write_orders|access denied.*order|required access/i.test(m)) return 'Shopify uygulamasında adres değiştirme izni yok. Dev Dashboard → Lilya Backstage → yeni sürüm (Version) → Access scopes\'a write_orders ekle → Release, sonra mağazada uygulamayı güncelle. Ayrıntı: ' + m.slice(0, 160);
  if (/protected customer data|not approved to access|customer data/i.test(m)) return 'Shopify, müşteri adres bilgisini bu uygulamaya henüz açmıyor. Dev Dashboard → Lilya Backstage → API access / Protected customer data bölümünde Ad, Adres, Telefon ve E-posta alanlarını seçip kaydet. Ayrıntı: ' + m.slice(0, 160);
  return m;
}
async function shCreds(env) {
  const s = await getSettings(env, ['sh_shop', 'sh_cid', 'sh_secret', 'sh_token', 'sh_token_exp']);
  const shop = String(env.SHOPIFY_SHOP || s.sh_shop || '').trim().replace(/^https?:\/\//, '').replace(/\.myshopify\.com.*$/, '').replace(/\/.*$/, '');
  return { shop, cid: env.SHOPIFY_CLIENT_ID || s.sh_cid || '', secret: env.SHOPIFY_CLIENT_SECRET || s.sh_secret || '', token: s.sh_token || '', exp: Number(s.sh_token_exp) || 0 };
}
const shConfigured = (c) => !!(c.shop && c.cid && c.secret);
async function shToken(env, c, force) {
  if (!force && c.token && c.exp - Date.now() > 10 * 60000) return c.token;
  const r = await fetch(`https://${c.shop}.myshopify.com/admin/oauth/access_token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'client_credentials', client_id: c.cid, client_secret: c.secret }).toString() });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (e) {}
  if (!r.ok || !j || !j.access_token) {
    const msg = (j && (j.error_description || j.error || (j.errors && JSON.stringify(j.errors)))) || t.slice(0, 160);
    throw new Error(r.status === 404 ? 'Mağaza adresi bulunamadı (xxx.myshopify.com adresini kontrol et).' : /shop_not_permitted/.test(t) ? 'Uygulama bu mağazayla aynı Shopify organizasyonunda değil (shop_not_permitted).' : /invalid_client|client/i.test(String(msg)) ? 'Client ID ya da Client secret hatalı.' : 'Shopify anahtarı alınamadı: ' + msg);
  }
  c.token = j.access_token; c.exp = Date.now() + (Number(j.expires_in) || 86399) * 1000;
  await env.DB.batch([setStmt(env, 'sh_token', c.token), setStmt(env, 'sh_token_exp', String(c.exp))]);
  return c.token;
}
async function shGql(env, c, query, variables) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const token = await shToken(env, c, false);
    const r = await fetch(`https://${c.shop}.myshopify.com/admin/api/${SH_API}/graphql.json`, { method: 'POST', headers: { 'content-type': 'application/json', 'X-Shopify-Access-Token': token }, body: JSON.stringify({ query, variables }) });
    if (r.status === 401 && attempt === 0) { c.token = ''; c.exp = 0; continue; } // anahtar geçersiz: yenisi alınır
    if (r.status === 429) { await sleep(1500 * (attempt + 1)); continue; }
    const j = await r.json().catch(() => null);
    if (!r.ok || !j) throw new Error(`Shopify ${r.status}`);
    if (j.errors && j.errors.length) { const m = j.errors.map(e => e.message).join(' · '); if (/throttl/i.test(m) && attempt < 2) { await sleep(2000); continue; }
      // Yetki yeni eklendiyse eski anahtar eski izinleri taşır: bir kez yeni anahtar alınıp tekrar denenir
      if (/access denied|access scope|required access/i.test(m) && attempt === 0 && !c._refreshed) { c._refreshed = true; c.token = ''; c.exp = 0; await shToken(env, c, true); continue; }
      throw new Error('Shopify: ' + m.slice(0, 200)); }
    return j.data;
  }
  throw new Error('Shopify isteği tamamlanamadı.');
}
const SH_ORDERS_Q = `query($q:String!,$after:String){orders(first:40,after:$after,sortKey:UPDATED_AT,query:$q){pageInfo{hasNextPage endCursor}nodes{id name createdAt updatedAt cancelledAt test displayFulfillmentStatus paymentGatewayNames subtotalPriceSet{shopMoney{amount}} totalShippingPriceSet{shopMoney{amount}} totalPriceSet{shopMoney{amount}} transactions(first:5){paymentId authorizationCode} fulfillments(first:5){deliveredAt}
  lineItems(first:60){nodes{id sku name quantity currentQuantity unfulfilledQuantity variant{id sku barcode image{url}} image{url} discountedUnitPriceAfterAllDiscountsSet{shopMoney{amount}} originalUnitPriceSet{shopMoney{amount}}}}
  refunds{refundLineItems(first:60){nodes{quantity restockType lineItem{id}}}}}}}`;
const shId = (gid) => { const m = /(\d+)\s*$/.exec(String(gid || '')); return m ? m[1] : ''; };
function shOrdersToInput(nodes) {
  const out = [];
  for (const o of nodes) {
    if (o.test) continue;
    const restocked = new Map(), refunded = new Map();
    for (const rf of (o.refunds || [])) for (const x of ((rf.refundLineItems || {}).nodes || [])) if (x.lineItem) { const n = Number(x.quantity) || 0; refunded.set(x.lineItem.id, (refunded.get(x.lineItem.id) || 0) + n); if (/RETURN|CANCEL|LEGACY_RESTOCK/.test(String(x.restockType || ''))) restocked.set(x.lineItem.id, (restocked.get(x.lineItem.id) || 0) + n); }
    const bySku = new Map();
    for (const l of ((o.lineItems || {}).nodes || [])) {
      const sku = String(l.sku || (l.variant && l.variant.sku) || '').trim(), barcode = String((l.variant && l.variant.barcode) || '').trim(), vid = shId(l.variant && l.variant.id);
      if (!sku && !barcode && !vid) continue;
      const q = Number(l.quantity) || 0; if (q <= 0) continue;
      let want = o.cancelledAt ? 0 : Math.max(0, q - (restocked.get(l.id) || 0));
      if (Number(l.currentQuantity) === 0 && !restocked.get(l.id)) want = 0; // sipariş düzenlemesiyle çıkarılan satır
      const unit = Number(((l.discountedUnitPriceAfterAllDiscountsSet || l.originalUnitPriceSet || {}).shopMoney || {}).amount);
      const k = vid || sku || barcode; const a = bySku.get(k) || { vid, sku, barcode, name: l.name || '', image: ((l.variant && l.variant.image) || l.image || {}).url || '', q: 0, want: 0, rev: 0 };
      a.q += q; a.want += want; const cq = Number.isFinite(Number(l.currentQuantity)) && l.currentQuantity !== null ? Number(l.currentQuantity) : null; if (Number.isFinite(unit) && !o.cancelledAt) a.rev += unit * (cq !== null ? Math.max(0, Math.min(cq, q - (refunded.get(l.id) || 0))) : Math.max(0, q - (refunded.get(l.id) || 0))); /* siparişten düzenlemeyle çıkarılan adet ciroya girmez */ bySku.set(k, a); // para iadesi yapılan adetler ciroya girmez
    }
    const lines = [...bySku.values()].map(a => ({ ...(a.vid ? { key: 'v' + a.vid, ext: a.vid } : {}), sku: a.sku, barcode: a.barcode, name: a.name, image: a.image, qty: a.want > 0 ? a.want : a.q, status: a.want > 0 ? 'active' : 'cancelled', fin: { revenue: Math.round(a.rev * 100) / 100, rate: 0, vat: 20 } }));
    if (lines.length || o.cancelledAt) out.push({ orderNo: String(o.name || '').trim(), date: o.createdAt, lines, ...(o.cancelledAt ? { cancelled: true } : {}) });
  }
  return out;
}


/* ---------- Kristal Bardak salt-okuma dışa aktarım (reklam analizi): GET /api/export/kristal/<KRISTAL_EXPORT_KEY>
   Kişisel veri YOK (ad, telefon, adres, il/ilçe, not, takip/barkod, site sipariş no, IP). Tek D1 okuması; hiçbir şey yazmaz; anahtar loglanmaz. */
async function kbKeyOk(env, got) {
  const want = String(env.KRISTAL_EXPORT_KEY || ''); if (want.length < 40 || !got) return false;
  const enc = new TextEncoder(), [a, b] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(got)), crypto.subtle.digest('SHA-256', enc.encode(want))]);
  return crypto.subtle.timingSafeEqual(a, b); // sabit zamanlı
}
function kbDayOf(x) { // Sürat/Backstage tarihlerini İstanbul gününe çevirir
  const v = String(x || '').trim(); if (!v) return null;
  let m = /^(\d{2})[./](\d{2})[./](\d{4})/.exec(v); if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  if (/T\d{2}:/.test(v)) { const t = Date.parse(v); return Number.isFinite(t) ? trDay(t) : null; }
  m = /^(\d{4}-\d{2}-\d{2})/.exec(v); return m ? m[1] : null;
}
/* Reklam ajansı için (Kristal Bardak veritabanından, Backstage kâr modeliyle): GET /api/export/kristal/<KRISTAL_EXPORT_KEY>[?from=&to=]; varsayılan son 60 gün. Kişisel veri yok. */
async function kpExport(req, env, url) {
  const H = { 'x-robots-tag': 'noindex', 'cache-control': 'no-store' }, J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { ...H, 'content-type': 'application/json; charset=utf-8' } });
  let given = ''; try { given = decodeURIComponent(url.pathname.slice('/api/export/kristal/'.length)); } catch (e) {}
  if (!given || given.includes('/') || !(await kbKeyOk(env, given))) return new Response('Bulunamadı', { status: 404, headers: H });
  if (req.method !== 'GET') return J({ error: 'method_not_allowed' }, 405); if (!env.KDB) return J({ error: 'db' }, 500);
  const today = kpToday(), isD = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '');
  const to = url.searchParams.get('to') || today, from = url.searchParams.get('from') || kpAdd(to, -59);
  if (!isD(from) || !isD(to)) return J({ error: 'date_format', hint: 'YYYY-MM-DD' }, 400); if (from > to) return J({ error: 'from_after_to' }, 400);
  if ((Date.parse(to) - Date.parse(from)) / 86400000 + 1 > 366) return J({ error: 'range_too_long', max_days: 366 }, 400);
  const P = await kpProfit(env, from, to, false), s = await kpSettings(env);
  const O = (await env.KDB.prepare('SELECT id,created_at,order_date,channel,status,pack_1,pack_2,pack_6,qty_elmas,qty_kristal,amount_tl,sr_fee,sr_desi,sr_ifee,free_reason FROM orders WHERE order_date BETWEEN ?1 AND ?2 ORDER BY created_at').bind(from, to).all()).results || [];
  const DUR = { yeni: 'hazırlanıyor', hazirlaniyor: 'hazırlanıyor', kargoda: 'kargoda', teslim: 'teslim', iade_yolda: 'kapıda red', iade_depoda: 'iade', iptal: 'iptal' };
  const pack = (o) => [[6, o.pack_6], [2, o.pack_2], [1, o.pack_1]].filter(x => x[1] > 0).map(([n, c]) => c > 1 ? `${c}x${n}` : String(n)).join('+') || null;
  const model = (o) => o.qty_elmas > 0 && o.qty_kristal > 0 ? 'Karışık' : o.qty_elmas > 0 ? 'Elmas' : 'Kristal';
  const orders = O.map(o => { const e = kpEcon(o, s); return { tarih: String(o.created_at || o.order_date || '').slice(0, 16), kanal: o.channel === 'whatsapp' ? 'whatsapp' : 'site', model: model(o), elmas_adet: o.qty_elmas || 0, kristal_adet: o.qty_kristal || 0, paket: pack(o), tutar_tl: kpR2(o.amount_tl), durum: DUR[o.status] || o.status, ucretsiz_gonderim: kpFree(o) ? 'evet' : 'hayır', tahmini_kar_tl: e ? e.net : 0 }; });
  const pk = {}; for (const o of O) { if (o.status === 'iptal' || kpFree(o)) continue; const d = pk[o.order_date] = pk[o.order_date] || { p1: 0, p2: 0, p6: 0 }; d.p1 += o.pack_1 || 0; d.p2 += o.pack_2 || 0; d.p6 += o.pack_6 || 0; }
  const daily = Object.entries(P.days).map(([d, b]) => ({ tarih: d, siparis: b.orders, paket_1li: (pk[d] || {}).p1 || 0, paket_2li: (pk[d] || {}).p2 || 0, paket_6li: (pk[d] || {}).p6 || 0, ciro_tl: b.revenue, iptal: b.cancelled, iade: b.returned, teslim: b.delivered, kapida_red: b.returning, ucretsiz_gonderim: b.free_n, reklam_tl: b.ads, net_kar_tl: b.profit }));
  return J({ marka: 'Kristal Bardak', para_birimi: 'TRY', saat_dilimi: 'Europe/Istanbul', from, to, olusturma: new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 16).replace('T', ' '),
    notlar: { gunler: 'Günler sipariş tarihine göredir. siparis, ciro ve paket sayıları iptal ve ücretsiz (kırık/eksik telafi) gönderimleri içermez.', durum: "hazırlanıyor = kargoya verilmedi; kargoda; teslim; kapıda red = teslim alınmadı, iade dönüş yolunda; iade = iade depoya ulaştı; iptal.", kar: 'Kâr Backstage modeliyle: satış − bardak − paketleme − kargo (+kapıda ödeme ücreti); iade depoya ulaşınca satış 0, gidiş + dönüş kargosu zarar. net_kar_tl günlük reklam, giderler, sabit giderler ve fireyi de düşer; tahmini_kar_tl yalnız sipariş kârıdır. Kargo ücreti Sürat faturası gelmeden tahminidir. Tutarlar KDV dahil.' },
    daily, orders });
}
async function kbExport(env, url) {
  const today = trDay(Date.now()), D = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && Number.isFinite(Date.parse(d + 'T00:00:00+03:00')) ? d : null;
  let to = D(url.searchParams.get('to')) || today, from = D(url.searchParams.get('from'));
  const toMs = Date.parse(to + 'T00:00:00+03:00');
  if (!from) from = trDay(toMs - 59 * 86400000);
  let fromMs = Date.parse(from + 'T00:00:00+03:00'); if (fromMs > toMs) return json({ ok: false, hata: 'from, to tarihinden sonra olamaz' }, 400);
  if ((toMs - fromMs) / 86400000 + 1 > 366) { fromMs = toMs - 365 * 86400000; from = trDay(fromMs); } // en fazla 366 gün
  const { results } = await env.DB.prepare(`SELECT k.no, k.at, k.data, k.tutar, k.kanal, k.cancelled_at,
      s.tracking, s.fulfilled_at, s.track_at, s.at s_at, s.live_teslim, s.live_und, s.live_at,
      c.cost, c.cost_all, c.teslim c_teslim, c.undelivered, c.at c_at,
      (SELECT fee FROM sr_ret r WHERE r.no = replace(k.no,'KB','') ORDER BY r.at DESC LIMIT 1) r_fee,
      (SELECT at FROM sr_ret r WHERE r.no = replace(k.no,'KB','') ORDER BY r.at DESC LIMIT 1) r_at,
      (SELECT at FROM sr_ret_in i WHERE i.no = replace(k.no,'KB','') ORDER BY i.at DESC LIMIT 1) i_at
    FROM kb_orders k
    LEFT JOIN sr_ship s ON s.ref = (SELECT x.ref FROM sr_ship x WHERE x.gid = 'kb:' || k.no AND COALESCE(x.mode,'') <> 'manual' ORDER BY x.at DESC LIMIT 1)
    LEFT JOIN sr_cost c ON c.no = replace(k.no,'KB','')
    WHERE COALESCE(k.test,0) = 0 AND k.at >= ?1 AND k.at < ?2 ORDER BY k.at`).bind(iso(fromMs), iso(toMs + 86400000)).all();
  const MOD = { 'Elmas': 'elmas', 'Kristal': 'kristal', 'Karışık': 'karisik' }, num = (v) => v === null || v === undefined || v === '' ? null : Math.round(Number(v) * 100) / 100;
  const orders = [], daily = new Map();
  for (const x of results) {
    let d = {}; try { d = JSON.parse(x.data || '{}'); } catch (e) {}
    const pack = (Number(d.elmas) || 0) + (Number(d.kristal) || 0) || Number(d.adet) || 0, date = trDay(Date.parse(x.at)), ch = x.kanal || 'atanmadi';
    const und = x.live_at ? !!x.live_und : !!x.undelivered, dlv = kbDayOf(x.c_teslim) || kbDayOf(x.live_teslim);
    let status, sd;
    if (x.cancelled_at) { status = 'iptal'; sd = kbDayOf(x.cancelled_at); }
    else if (x.i_at) { status = 'depoya_ulasti'; sd = kbDayOf(x.i_at); }
    else if (und || x.r_at) { status = 'iadeye_donuyor'; sd = kbDayOf(x.r_at) || kbDayOf(x.live_at) || kbDayOf(x.c_at); }
    else if (dlv) { status = 'teslim_edildi'; sd = dlv; }
    else if (x.tracking || x.fulfilled_at) { status = 'yolda'; sd = kbDayOf(x.fulfilled_at) || kbDayOf(x.track_at) || kbDayOf(x.s_at); }
    else { status = 'hazirlaniyor'; sd = date; }
    const real = x.cost !== null && x.cost !== undefined && Number(x.cost) > 0, all = real && !!x.cost_all;
    const amount = num(x.tutar) || 0;
    orders.push({ id: x.no, date, channel: x.kanal || null, pack, model: MOD[d.model] || null, amount_tl: amount, status, status_date: sd || date,
      cargo_cost_tl: real ? num(x.cost) : null, cod_fee_tl: null, cost_includes_cod: all, return_cargo_tl: Number(x.r_fee) > 0 ? num(x.r_fee) : null });
    const key = date + '|' + ch; let g = daily.get(key);
    if (!g) daily.set(key, g = { date, channel: ch, orders: 0, pack_1: 0, pack_2: 0, pack_6: 0, pack_other: 0, glasses: 0, revenue_tl: 0, preparing: 0, in_transit: 0, delivered: 0, delivered_revenue_tl: 0, returning: 0, returned: 0, cancelled: 0 });
    if (status === 'iptal') { g.cancelled++; continue; } // iptaller sipariş/ciro sayılmaz
    g.orders++; g[pack === 1 ? 'pack_1' : pack === 2 ? 'pack_2' : pack === 6 ? 'pack_6' : 'pack_other']++; g.glasses += pack; g.revenue_tl += amount;
    if (status === 'hazirlaniyor') g.preparing++; else if (status === 'yolda') g.in_transit++; else if (status === 'teslim_edildi') { g.delivered++; g.delivered_revenue_tl += amount; } else if (status === 'iadeye_donuyor') g.returning++; else if (status === 'depoya_ulasti') g.returned++;
  }
  const gen = new Date(Date.now() + 3 * 3600000).toISOString().replace(/\.\d{3}Z$/, '+03:00');
  const dl = [...daily.values()].map(g => ({ ...g, revenue_tl: num(g.revenue_tl), delivered_revenue_tl: num(g.delivered_revenue_tl) })).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.channel < b.channel ? -1 : 1);
  return json({ generated_at: gen, from, to, daily: dl, orders });
}
/* ---------- Kristal Bardak (kristalbardak.com): Google Apps Script siparişi POST eder ----------
   Sipariş Backstage'de saklanır (kb_orders) ve 'kristal' kanalı olarak sipariş listesine girer. Numara: KB900001… (Shopify numaralarıyla çakışmaz). */
const KB_CH = 'kristal';
/* 24.11.2026: Kristal Bardak artık kendi panelinde (kristalbardak.xyz). Backstage'de sadece Sürat kargo takibi kalır:
   yeni sipariş alınmaz, kâr / ana sayfa / siparişler / giderler / stoktan çıkarıldı (kayıtlar veritabanında durur). */
async function kbOff(env) {
  const s = await getSettings(env, ['kb_pk_e', 'kb_pk_k']);
  const keys = [...new Set([s.kb_pk_e, s.kb_pk_k, skuKey('KB-ELMAS'), skuKey('KB-KRISTAL')].filter(Boolean))];
  const rows = keys.length ? await selectIn(env, 'SELECT key, sku, name, channels, merged_into FROM products', 'key', keys) : [];
  const st = [env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_kb_off1','1')`)], rp = { deleted: [], kept: [] };
  for (const p of rows) { let ch = []; try { ch = JSON.parse(p.channels || '[]'); } catch (e) {} const rest = ch.filter(c => c !== KB_CH);
    if (p.merged_into || (!rest.length && /^KB-/i.test(p.sku || ''))) { st.push(env.DB.prepare('DELETE FROM products WHERE key=?1').bind(p.key)); rp.deleted.push(p.name || p.sku); } // sadece Kristal Bardak ürünü
    else { st.push(env.DB.prepare('UPDATE products SET channels=?2 WHERE key=?1').bind(p.key, JSON.stringify(rest))); rp.kept.push(p.name || p.sku); } } // Lilya Home ürünüyle birleştirilmişse ürün kalır
  st.push(env.DB.prepare(`DELETE FROM listings WHERE channel='kristal'`), env.DB.prepare(`DELETE FROM settings WHERE k IN ('kb_pk_e','kb_pk_k')`), setStmt(env, 'kb_off_report', JSON.stringify(rp)),
    env.DB.prepare('DELETE FROM daily_stats'), env.DB.prepare('DELETE FROM product_daily'), setStmt(env, 'home_cache', ''), REV(env));
  await env.DB.batch(st);
}
// Kristal Bardak (Kristal Bardak veritabanı, KDB) siparişleri Sürat akışında 'kb:KB7xxxxx' olarak durur: numara 700000 + sipariş no (eski kb_orders KB9xxxxx ile ve Shopify numaralarıyla çakışmaz)
const KP_OFF = 700000, kpGid = (id) => 'kb:KB' + (KP_OFF + Number(id)), kpIdOfNo = (no) => { const n = Number(String(no || '').replace(/\D/g, '')); return n > KP_OFF && n < 900000 ? n - KP_OFF : 0; }, kpIdOf = (g) => /^kb:KB7\d{5}$/.test(String(g || '')) ? kpIdOfNo(g) : 0;
const kbIsGid = (g) => /^kb:KB\d{6,}$/.test(String(g || '')), shOrKbGid = (g) => /^gid:\/\/shopify\/Order\/\d+$/.test(String(g || '')) || kbIsGid(g);
const kbGid = (no) => 'kb:' + no;
async function kbProducts(env) {
  const s = await getSettings(env, ['kb_pk_e', 'kb_pk_k']); const out = {};
  for (const [k, sku, name] of [['kb_pk_e', 'KB-ELMAS', 'Kristal Bardak - Elmas'], ['kb_pk_k', 'KB-KRISTAL', 'Kristal Bardak - Kristal']]) {
    let key = s[k] || '';
    if (key) { const r = await env.DB.prepare('SELECT key, merged_into FROM products WHERE key=?1').bind(key).first(); if (r && r.merged_into) { key = r.merged_into; await setSetting(env, k, key); } else if (!r) key = ''; }
    if (!key) { key = skuKey(sku); const ex = await env.DB.prepare('SELECT key, merged_into FROM products WHERE key=?1').bind(key).first(); if (ex && ex.merged_into) key = ex.merged_into; else if (!ex) await env.DB.batch(ensureProduct(env, key, { sku, name, channels: [KB_CH] }, KB_CH)); await setSetting(env, k, key); }
    out[k === 'kb_pk_e' ? 'elmas' : 'kristal'] = key;
  }
  return out;
}
function kbParse(b, free) { // free: elle giriş, adet serbest
  const t = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
  const o = { siparisNo: t(b.siparisNo, 60), tarih: t(b.tarih, 40), ad: t(b.ad, 80), telefon: String(b.telefon == null ? '' : b.telefon).replace(/\D/g, '').slice(0, 15), il: t(b.il, 40), ilce: t(b.ilce, 60), adres: t(b.adres, 300), not: t(b.not, 300), model: t(b.model, 20), odeme: t(b.odeme, 20) || 'kapida' };
  const n = (v) => { const x = Number(String(v == null ? '' : v).replace(',', '.')); return Number.isFinite(x) ? x : NaN; };
  o.adet = n(b.adet); o.elmasAdet = n(b.elmasAdet); o.kristalAdet = n(b.kristalAdet); o.tutar = n(b.tutar);
  const e = [];
  if (!o.siparisNo) e.push('siparisNo boş');
  if (free ? !(Number.isInteger(o.adet) && o.adet >= 1 && o.adet <= 999) : ![1, 2, 6].includes(o.adet)) e.push(free ? 'adet 1 ile 999 arasında olmalı' : 'adet 1, 2 ya da 6 olmalı');
  if (!Number.isInteger(o.elmasAdet) || o.elmasAdet < 0 || !Number.isInteger(o.kristalAdet) || o.kristalAdet < 0) e.push('elmasAdet ve kristalAdet 0 ya da pozitif tam sayı olmalı');
  else if (o.elmasAdet + o.kristalAdet !== o.adet) e.push('elmasAdet + kristalAdet, adet ile aynı olmalı');
  if (!['Elmas', 'Kristal', 'Karışık'].includes(o.model)) e.push('model Elmas, Kristal ya da Karışık olmalı');
  else if (!free && o.model === 'Karışık' && o.adet === 1) e.push('Karışık model 1 adet olamaz');
  if (!(o.tutar > 0)) e.push('tutar 0\'dan büyük olmalı');
  for (const [k, l] of [['ad', 'ad'], ['il', 'il'], ['ilce', 'ilçe'], ['adres', 'adres']]) if (!o[k]) e.push(l + ' boş');
  if (o.telefon.length < 10) e.push('telefon eksik');
  const d = Date.parse(o.tarih); o.at = Number.isFinite(d) ? new Date(d).toISOString() : iso();
  return { o, err: e.join(', ') };
}
// Siparişi kaydeder; aynı siparisNo ikinci kez gelirse yeni kayıt açılmaz. Test siparişi (TEST… numaralı) stoğa ve ciroya girmez.
async function kbSave(env, o, test, kanal) { // kanal: 'site' (siteden) / 'whatsapp' (elle)
  const ex = await env.DB.prepare('SELECT no, at, data, test, cancelled_at FROM kb_orders WHERE src=?1').bind(o.siparisNo).first();
  if (ex) { // önceki denemede kayıt açıldı ama stok işlenemediyse şimdi işlenir
    if (!ex.test && !ex.cancelled_at && !(await env.DB.prepare('SELECT 1 FROM orders WHERE id=?1').bind(orderId(KB_CH, ex.no)).first())) await kbIngest(env, ex.no, ex.at, JSON.parse(ex.data || '{}'), false);
    return { id: ex.no, tekrar: true }; }
  const data = { ad: o.ad, telefon: o.telefon, il: o.il, ilce: o.ilce, adres: o.adres, not: o.not, model: o.model, adet: o.adet, elmas: o.elmasAdet, kristal: o.kristalAdet, tutar: o.tutar, odeme: o.odeme, src: o.siparisNo };
  await env.DB.prepare(`INSERT INTO kb_orders(no, src, at, data, tutar, test, created_at, kanal) VALUES((SELECT 'KB' || (COALESCE(MAX(CAST(substr(no,3) AS INTEGER)), 900000) + 1) FROM kb_orders WHERE no GLOB 'KB[0-9]*'), ?1, ?2, ?3, ?4, ?5, ?6, ?7) ON CONFLICT(src) DO NOTHING`)
    .bind(o.siparisNo, o.at, JSON.stringify(data), o.tutar, test ? 1 : 0, iso(), kanal === 'whatsapp' ? 'whatsapp' : kanal === 'site' ? 'site' : null).run();
  const r = await env.DB.prepare('SELECT no FROM kb_orders WHERE src=?1').bind(o.siparisNo).first(); if (!r) throw new Error('Sipariş kaydedilemedi.');
  if (!test) await kbIngest(env, r.no, o.at, data, false);
  return { id: r.no };
}

// Kristal Bardak siparişi, adres düzeltme ve Sürat akışında Shopify siparişi biçiminde kullanılır (adres düzeltmesi sadece Backstage'de: data.addr)
function kbShAddr(d) {
  if (d.addr) return d.addr;
  const w = String(d.ad || '').trim().split(/\s+/), last = w.length > 1 ? w.pop() : '', t = String(d.telefon || '').replace(/\D/g, '').slice(-10);
  return { firstName: w.join(' '), lastName: last, company: '', address1: d.adres || '', address2: '', city: d.ilce || '', province: d.il || '', provinceCode: '', zip: '', countryCode: 'TR', country: 'Turkey', phone: t.length === 10 ? '+90' + t : '' };
}
function kbItems(d) { return [['elmas', 'Kristal Bardak - Elmas'], ['kristal', 'Kristal Bardak - Kristal']].filter(([k]) => d[k] > 0).map(([k, n]) => ({ k, n, q: d[k] })); }
async function kbAddrRows(env, term) { // Adres düzeltme → Kristal Bardak: kargolanmamış (ve Sürat'ın henüz okutmadığı) Kristal Bardak siparişleri (Kristal Bardak veritabanı)
  if (!env.KDB) return [];
  const { results } = await env.KDB.prepare(`SELECT id, created_at, channel, customer_name, phone, city, district, address, note, qty_elmas, qty_kristal, amount_tl, status, free_reason, pay_type FROM orders
    WHERE status IN ('yeni','hazirlaniyor') OR (status='kargoda' AND COALESCE(bk_status,'')='Gönderi kaydı açıldı') ORDER BY id DESC LIMIT 400`).all();
  const q = String(term || '').toLocaleLowerCase('tr-TR').replace(/^#/, '').replace(/^kb/i, '');
  return (results || []).map(x => { const d = { ad: x.customer_name, telefon: x.phone, il: x.city, ilce: x.district, adres: x.address };
    const it = [x.qty_elmas ? `${x.qty_elmas}× Kristal Bardak - Elmas` : '', x.qty_kristal ? `${x.qty_kristal}× Kristal Bardak - Kristal` : ''].filter(Boolean);
    return { kb: true, kp: x.id, gid: kpGid(x.id), name: 'KB' + x.id, createdAt: new Date(Date.parse(String(x.created_at).replace(' ', 'T') + '+03:00') || Date.now()).toISOString(), cancelled: false, fulfill: 'UNFULFILLED',
      note: [x.note, x.channel === 'whatsapp' ? 'WhatsApp siparişi' : '', x.free_reason ? 'Telafi gönderimi (ücretsiz, gönderici ödemeli)' : ''].filter(Boolean).join(' · '), email: '', phone: '',
      total: x.free_reason ? 0 : Number(x.amount_tl) || 0, onay: 1, items: it, addr: kbShAddr(d), cod: x.free_reason ? { tip: 0, amt: 0, gw: 'Telafi (gönderici ödemeli)' } : { tip: x.pay_type === 'kart' ? 2 : 1, amt: Number(x.amount_tl) || 0, gw: x.pay_type === 'kart' ? 'Kapıda kart (Kristal Bardak)' : 'Kapıda nakit (Kristal Bardak)' } }; })
    .filter(o => !q || String(o.kp).includes(q) || String(x2s(o.addr)).toLocaleLowerCase('tr-TR').includes(q));
}
const x2s = (a) => `${a.firstName} ${a.lastName} ${a.phone}`;
async function kbIngest(env, no, at, d, cancelled) {
  const pk = await kbProducts(env), tot = (d.elmas || 0) + (d.kristal || 0), st = cancelled ? 'cancelled' : 'active';
  const lines = [['elmas', 'KB-ELMAS', 'Kristal Bardak - Elmas'], ['kristal', 'KB-KRISTAL', 'Kristal Bardak - Kristal']].filter(([k]) => d[k] > 0)
    .map(([k, sku, name]) => ({ key: '|' + pk[k], pkey: pk[k], sku, name, qty: d[k], status: st, fin: { revenue: cancelled ? 0 : Math.round(d.tutar * d[k] / tot * 100) / 100, rate: 0, vat: 20 } }));
  await env.DB.prepare(`INSERT INTO order_cust(order_no,channel,data,updated_at,sname) VALUES(?1,?2,?3,?4,?5) ON CONFLICT(order_no) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at, sname=excluded.sname`)
    .bind(no, KB_CH, JSON.stringify({ name: d.ad, il: d.il, ilce: d.ilce }), iso(), String(d.ad || '').toLocaleLowerCase('tr-TR')).run();
  return ingestOrders(env, KB_CH, [{ orderNo: no, date: at, lines }], { source: 'kristal', start: '' });
}
// Stok kodu eşleştirmesi Türkçe İ/ı ve büyük-küçük harf farkını önemsemez (Trendyol'da "LİLYAHOME1652", Shopify'da "LILYAHOME1652" olabilir)
const skuFold = (x) => String(x || '').trim().replace(/İ/g, 'I').replace(/ı/g, 'i').toUpperCase();
async function skuFoldMap(env) { const { results } = await env.DB.prepare('SELECT key, sku FROM products').all(); const m = new Map(); for (const r of results) { const f = skuFold(r.sku); if (f && !m.has(f)) m.set(f, r); } return m; }
// Sürat'a yazılacak kapıda tahsilat: tip 0 = yok, 1 = nakit, 2 = kart (POS); tutar = müşterinin ödemediği kalan (yoksa sipariş toplamı)
function shCod(o) { const x = shPayRow(o); if (!x.cod) return { tip: 0, amt: 0, gw: x.gateway };
  const out = Number(((o.totalOutstandingSet || {}).shopMoney || {}).amount) || 0; return { tip: x.card ? 2 : 1, amt: r2(out > 0 ? out : x.total || 0), gw: x.gateway }; }
// Shopify ödeme yöntemi: kapıda nakit / kapıda kart / online (kâr hesabında kargo ve kapıda ödeme kuralları için)
function shPayRow(o) {
  const g = (o.paymentGatewayNames || []).join(' | '), gl = g.toLocaleLowerCase('tr-TR');
  const cod = /kap[ıi]da|cash on delivery|\bcod\b|teslimatta|nakit/.test(gl) ? 1 : 0;
  const card = cod && /kart|card|pos|kredi/.test(gl) ? 1 : 0;
  const M = (x) => x && x.shopMoney ? Number(x.shopMoney.amount) || 0 : null;
  const tx = (o.transactions || []).flatMap(t => [t.paymentId, t.authorizationCode]).filter(Boolean).map(String).join(' ').slice(0, 400);
  const dl = (o.fulfillments || []).map(f => f && f.deliveredAt).filter(Boolean).sort().pop();
  return { no: String(o.name || '').replace(/\D/g, ''), gateway: g.slice(0, 200), cod, card, subtotal: M(o.subtotalPriceSet), ship: M(o.totalShippingPriceSet), total: M(o.totalPriceSet), tx, delivered: dl ? trDay(Date.parse(dl)) : null };
}
async function shPaySave(env, nodes) {
  const st = nodes.filter(o => o && o.name && Array.isArray(o.paymentGatewayNames)).map(o => { const x = shPayRow(o); return env.DB.prepare('INSERT INTO sh_pay(no, gateway, cod, card, subtotal, ship, total, at, tx, delivered) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10) ON CONFLICT(no) DO UPDATE SET gateway=excluded.gateway, cod=excluded.cod, card=excluded.card, subtotal=excluded.subtotal, ship=excluded.ship, total=excluded.total, at=excluded.at, tx=excluded.tx, delivered=COALESCE(excluded.delivered, sh_pay.delivered)').bind(x.no, x.gateway, x.cod, x.card, x.subtotal, x.ship, x.total, iso(), x.tx || '', x.delivered); });
  for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
}
// Geçmiş siparişlerin ödeme yöntemi bir kez (rapor başlangıcından bu yana) sayfa sayfa okunur
const SH_PAY_Q = `query($q:String!,$after:String){orders(first:100,after:$after,sortKey:CREATED_AT,query:$q){pageInfo{hasNextPage endCursor}nodes{name paymentGatewayNames subtotalPriceSet{shopMoney{amount}} totalShippingPriceSet{shopMoney{amount}} totalPriceSet{shopMoney{amount}} transactions(first:5){paymentId authorizationCode} fulfillments(first:5){deliveredAt}}}}`;
async function shPayBackfill(env, maxPages = 4) {
  const s = await getSettings(env, ['sh_pay_done', 'sh_pay_after', 'report_start']); if (s.sh_pay_done === '1') return null;
  const c = await shCreds(env); if (!shConfigured(c)) return null;
  const from = /^\d{4}-\d{2}-\d{2}$/.test(s.report_start || '') ? s.report_start : '2026-09-01';
  let after = s.sh_pay_after || null, n = 0, done = false;
  for (let p = 0; p < maxPages; p++) { const d = await shGql(env, c, SH_PAY_Q, { q: `created_at:>='${from}T00:00:00+03:00'`, after }); await shPaySave(env, d.orders.nodes); n += d.orders.nodes.length;
    if (!d.orders.pageInfo.hasNextPage) { done = true; break; } after = d.orders.pageInfo.endCursor; }
  await env.DB.batch([setStmt(env, 'sh_pay_after', done ? '' : after || ''), ...(done ? [setStmt(env, 'sh_pay_done', '1'), env.DB.prepare('DELETE FROM daily_stats WHERE day >= ?1').bind(from), setStmt(env, 'home_cache', ''), REV(env)] : [])]);
  return { n, done };
}
// 17.11 22:25–22:45: hatalı Shopify yeniden okuması eski siparişler yüzünden silinmiş ürünleri yeniden açtı ve stok hareketi yaptı → geri alınır, rapor saklanır
async function fix1117(env) {
  const A = '2026-11-17T19:20:00.000Z', B = '2026-11-17T19:50:00.000Z', TODAY = '2026-11-16T21:00:00.000Z', now = iso();
  if (await env.DB.prepare(`SELECT 1 FROM settings WHERE k='mig_fix1117'`).first()) return;
  await env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_fix1117','1')`).run();
  const { results: np } = await env.DB.prepare(`SELECT p.key, p.sku, p.name, p.qty FROM products p WHERE p.created_at >= ?1 AND p.created_at < ?2
    AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.date >= ?3 AND instr(o.lines, '"pkey":"' || p.key || '"') > 0)
    AND EXISTS (SELECT 1 FROM orders o WHERE o.channel = 'shopify' AND o.date < ?3 AND instr(o.lines, '"pkey":"' || p.key || '"') > 0)
    AND NOT EXISTS (SELECT 1 FROM moves m WHERE m.pkey = p.key AND NOT (m.t >= ?1 AND m.t < ?2 AND m.channel = 'shopify' AND m.ref IN (SELECT order_no FROM orders WHERE channel='shopify' AND date < ?3)))`).bind(A, B, TODAY).all();
  const del = new Set(np.map(x => x.key));
  const { results: mv } = await env.DB.prepare(`SELECT m.pkey, SUM(m.delta) d, MAX(m.name) name, MAX(m.sku) sku, COUNT(*) n, GROUP_CONCAT(DISTINCT m.ref) refs FROM moves m
    WHERE m.t >= ?1 AND m.t < ?2 AND m.channel = 'shopify' AND m.type IN ('sale','adjust','cancel') AND m.ref IN (SELECT order_no FROM orders WHERE channel='shopify' AND date < ?3) GROUP BY m.pkey`).bind(A, B, TODAY).all();
  const rev = mv.filter(x => x.pkey && !del.has(x.pkey) && Number(x.d));
  const st = [];
  for (const x of rev) { const d = -Number(x.d);
    st.push(env.DB.prepare('UPDATE products SET qty=qty+?1, updated_at=?2 WHERE key=?3').bind(d, now, x.pkey));
    st.push(env.DB.prepare(`INSERT INTO moves(t,pkey,sku,name,delta,after,type,channel,ref,note) SELECT ?1,key,sku,name,?2,qty,'adjust','manuel','','Geri alındı: 17.11 hatalı Shopify yeniden okuması' FROM products WHERE key=?3`).bind(now, d, x.pkey)); }
  for (const k of del) st.push(env.DB.prepare('DELETE FROM products WHERE key=?1').bind(k));
  st.push(setStmt(env, 'sh_refin_done', '1'), setStmt(env, 'home_cache', ''), REV(env));
  for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
  const report = { at: now, deleted: np.map(x => ({ sku: x.sku, name: x.name, qty: x.qty })), reversed: rev.map(x => ({ sku: x.sku, name: x.name, d: -Number(x.d), refs: String(x.refs || '').split(',').slice(0, 6) })) };
  await setSetting(env, 'fix1117_report', JSON.stringify(report).slice(0, 60000));
}

// Bir kerelik: rapor başlangıcından bu yana sistemdeki Shopify siparişleri yeniden okunur (düzenlemeyle çıkarılan ürünler ve iptal edilen siparişlerin silinmiş satırları düzelsin)
async function shRefinBackfill(env, maxPages = 3) {
  const s = await getSettings(env, ['sh_refin_done', 'sh_refin_after', 'report_start']); if (s.sh_refin_done === '1') return null;
  const c = await shCreds(env); if (!shConfigured(c)) return null;
  const from = /^\d{4}-\d{2}-\d{2}$/.test(s.report_start || '') ? s.report_start : '2026-09-01';
  let after = s.sh_refin_after || null, n = 0, done = false;
  for (let p = 0; p < maxPages; p++) {
    const d = await shGql(env, c, SH_ORDERS_Q, { q: `created_at:>='${from}T00:00:00+03:00'`, after }); const nodes = d.orders.nodes;
    try { await shPaySave(env, nodes); } catch (e) {}
    let input = shOrdersToInput(nodes);
    if (input.length) { const have = new Set((await selectIn(env, 'SELECT id FROM orders', 'id', input.map(o => orderId('shopify', o.orderNo)))).map(r => r.id)); input = input.filter(o => have.has(orderId('shopify', o.orderNo))); }
    if (input.length) { const fm = await skuFoldMap(env); for (const o of input) for (const l of o.lines) { const e = l.sku && fm.get(skuFold(l.sku)); if (e) l.sku = e.sku; } await ingestOrders(env, 'shopify', input, { source: 'shopify', start: (await getSetting(env, 'sh_start')) || iso() }); }
    n += nodes.length;
    if (!d.orders.pageInfo.hasNextPage) { done = true; break; } after = d.orders.pageInfo.endCursor;
  }
  await env.DB.batch([setStmt(env, 'sh_refin_after', done ? '' : after || ''), ...(done ? [setStmt(env, 'sh_refin_done', '1'), env.DB.prepare('DELETE FROM daily_stats WHERE day >= ?1').bind(from), setStmt(env, 'home_cache', ''), REV(env)] : [])]);
  return { n, done };
}
async function syncShopifyOrders(env, opts = {}) {
  const c = await shCreds(env); if (!shConfigured(c)) return null;
  const s = await getSettings(env, ['sh_hwm', 'sh_start', 'sh_paused', 'sh_unf_init']);
  if (s.sh_paused === '1' && !opts.force) return { paused: true, orders: 0 }; // duraklatıldı: kaldığı yer saklanır, açılınca aradaki siparişler de işlenir
  const start = s.sh_start || iso();
  // İlk kez: son 14 günün siparişleri bir kez okunur (kargolanmamış adetler için); eski siparişler stoktan düşmez (başlangıç öncesi)
  const unfInit = !s.sh_unf_init;
  const since = unfInit ? iso(Date.now() - 14 * 86400000) : (s.sh_hwm || start);
  if (unfInit) opts = { ...opts, pages: Math.max(opts.pages || 3, 8) };
  const q = `updated_at:>='${new Date(Date.parse(since) - 5 * 60000).toISOString()}'`;
  let after = null, maxUp = since, nodes = [];
  for (let page = 0; page < (opts.pages || 3); page++) {
    const d = await shGql(env, c, SH_ORDERS_Q, { q, after });
    const ord = d.orders; nodes.push(...ord.nodes);
    for (const o of ord.nodes) if (o.updatedAt > maxUp) maxUp = o.updatedAt;
    if (!ord.pageInfo.hasNextPage) { after = null; break; }
    after = ord.pageInfo.endCursor;
  }
  try { await shPaySave(env, nodes); } catch (e) {}
  const input = shOrdersToInput(nodes);
  // Kargolanmamış adetler (iptal edilmemiş siparişlerde)
  const unf = nodes.filter(o => !o.test).map(o => { const m = {}; if (!o.cancelledAt) for (const l of ((o.lineItems || {}).nodes || [])) { const v = shId(l.variant && l.variant.id), q = Number(l.unfulfilledQuantity) || 0; if (v && q > 0) m[v] = (m[v] || 0) + q; } return [String(o.name || '').trim(), m]; });
  const us = unf.map(([no, m]) => Object.keys(m).length ? env.DB.prepare('INSERT INTO sh_unf(order_no,data,updated_at) VALUES(?1,?2,?3) ON CONFLICT(order_no) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at').bind(no, JSON.stringify(m), iso()) : env.DB.prepare('DELETE FROM sh_unf WHERE order_no=?1').bind(no));
  for (let i = 0; i < us.length; i += 90) await env.DB.batch(us.slice(i, i + 90));
  if (input.length) { const fm = await skuFoldMap(env); for (const o of input) for (const l of o.lines) { const e = l.sku && fm.get(skuFold(l.sku)); if (e) l.sku = e.sku; } }
  const stats = input.length ? await ingestOrders(env, 'shopify', input, { source: 'shopify', start }) : null;
  await env.DB.batch([setStmt(env, 'sh_hwm', unfInit && s.sh_hwm && s.sh_hwm > maxUp ? s.sh_hwm : maxUp), setStmt(env, 'sh_ok', iso()), setStmt(env, 'sh_err', ''), ...(unfInit && !after ? [setStmt(env, 'sh_unf_init', '1')] : [])]);
  return { orders: input.length, more: !!after, stats };
}
// Shopify ürünleri (her varyant ayrı ürün): stok koduyla mevcut ürünlerle eşleşir; uygulamada olmayanlar eklenir ve
// ilk eklenişte Shopify'daki stok adedi başlangıç stoğu olur (Trendyol'daki gibi). Var olan ürünün stoğuna dokunulmaz.
async function syncShopifyProducts(env, force) {
  const c = await shCreds(env); if (!shConfigured(c)) return null;
  if (!force && (await getSetting(env, 'sh_paused')) === '1') return { paused: true };
  const Q = (inv) => `query($after:String){productVariants(first:100,after:$after){pageInfo{hasNextPage endCursor}nodes{id sku barcode title ${inv ? 'inventoryQuantity inventoryItem{id}' : ''} image{url} product{title status featuredMedia{preview{image{url}}}}}}}`;
  let inv = true, after = null; const vs = [];
  for (let page = 0; page < 30; page++) {
    let d; try { d = await shGql(env, c, Q(inv), { after }); } catch (e) { if (inv && /inventory|access|scope/i.test(String(e.message))) { inv = false; page--; continue; } throw e; }
    vs.push(...d.productVariants.nodes);
    if (!d.productVariants.pageInfo.hasNextPage) break; after = d.productVariants.pageInfo.endCursor;
  }
  const list = vs.filter(v => v.product); // Shopify: aktif, taslak ve arşivdeki bütün ürünler entegre
  const vname = (v) => String(v.product.title || '') + (v.title && !/^default title$/i.test(String(v.title)) ? ' · ' + v.title : '');
  const vimg = (v) => (v.image && v.image.url) || (((v.product.featuredMedia || {}).preview || {}).image || {}).url || '';
  const lm = await listingMap(env, 'shopify', list.map(v => shId(v.id)));
  const fm = await skuFoldMap(env), bmap = await barcodeMap(env, list.map(v => String(v.barcode || '').trim()).filter(Boolean));
  const st = []; let added = 0, matched = 0, linked = 0; const newKeys = new Map();
  // Yeni ilanlar: stok koduyla (İ/I farkı gözetmeden) ya da barkodla mevcut ürüne bağlanır; yoksa yeni ürün (kodsuzlar da) açılır
  const fresh = list.filter(v => !lm.has(shId(v.id)));
  const cand = new Map(); for (const v of fresh) { const sku = String(v.sku || '').trim(), bc = String(v.barcode || '').trim(); const fe = sku && fm.get(skuFold(sku)); cand.set(v.id, fe ? fe.key : (!sku && bc && bmap.has(bc)) ? bmap.get(bc) : sku ? skuKey(sku) : bc ? skuKey(bc) : 'shv-' + shId(v.id)); }
  const exist = new Set((await selectIn(env, 'SELECT key FROM products', 'key', [...new Set(cand.values())])).map(r => r.key));
  for (const v of fresh) {
    const pkey = cand.get(v.id), q = inv && Number.isFinite(Number(v.inventoryQuantity)) ? Math.max(0, Number(v.inventoryQuantity)) : 0;
    if (exist.has(pkey)) { matched++; st.push(env.DB.prepare(`UPDATE products SET channels=json_insert(channels,'$[#]','shopify'), image=CASE WHEN image='' THEN ?2 ELSE image END WHERE key=?1 AND NOT EXISTS(SELECT 1 FROM json_each(products.channels) WHERE value='shopify')`).bind(pkey, vimg(v))); }
    else if (!newKeys.has(pkey)) { added++; newKeys.set(pkey, q); st.push(...ensureProduct(env, pkey, { sku: String(v.sku || '').trim(), name: vname(v), barcode: String(v.barcode || '').trim(), image: vimg(v) }, 'shopify')); }
    else newKeys.set(pkey, newKeys.get(pkey) + q);
    st.push(env.DB.prepare(`INSERT OR IGNORE INTO listings(channel,ext,pkey,orig_pkey,factor,sku,barcode,name,image,ext_qty,passive,updated_at,inv_item) VALUES('shopify',?1,?2,?2,1,?3,?4,?5,?6,?7,?8,?9,?10)`).bind(shId(v.id), pkey, String(v.sku || ''), String(v.barcode || ''), vname(v), vimg(v), inv ? q : null, 0, iso(), (v.inventoryItem && v.inventoryItem.id) || null));
  }
  for (const [k, q] of newKeys) if (q > 0) st.push(...setQty(env, k, q, { type: 'count', channel: 'shopify', note: 'Shopify başlangıç stoğu' }));
  for (const v of list.filter(v => lm.has(shId(v.id)))) { linked++; st.push(env.DB.prepare(`UPDATE listings SET sku=?2, barcode=?3, name=?4, image=?5, ext_qty=COALESCE(?6, ext_qty), passive=?7, updated_at=?8, inv_item=COALESCE(?9, inv_item) WHERE channel='shopify' AND ext=?1 AND (sku IS NOT ?2 OR barcode IS NOT ?3 OR name IS NOT ?4 OR image IS NOT ?5 OR (?6 IS NOT NULL AND ext_qty IS NOT ?6) OR passive IS NOT ?7 OR (?9 IS NOT NULL AND inv_item IS NOT ?9))`).bind(shId(v.id), String(v.sku || ''), String(v.barcode || ''), vname(v), vimg(v), inv && Number.isFinite(Number(v.inventoryQuantity)) ? Number(v.inventoryQuantity) : null, 0, iso(), (v.inventoryItem && v.inventoryItem.id) || null)); }
  // Değişmeyen ilan yazılmaz (5 dakikada bir çalıştığı için yazma kotası korunur); bir şey değiştiyse ekranlar yenilenir
  let changed = 0;
  if (st.length) { for (let i = 0; i < st.length; i += 90) for (const r of await env.DB.batch(st.slice(i, i + 90))) changed += (r.meta && r.meta.changes) || 0; }
  const fr = await env.DB.batch([followMergedStmt(env), followMergedStmt(env), followNameStmt(env, 'shopify')]); for (const r of fr) changed += (r.meta && r.meta.changes) || 0;
  if (changed) await env.DB.batch([REV(env)]);
  const noCode = list.filter(v => !String(v.sku || '').trim() && !String(v.barcode || '').trim());
  const res = { at: iso(), variants: list.length, added, matched, linked, noCode: noCode.length, inv };
  await setSetting(env, 'sh_prod', JSON.stringify(res));
  return res;
}
/* Ortak stok → Shopify: her Shopify ilanına bağlı ürünün stoğu (paket ilanında stok / paket adedi) mağazanın ana konumuna yazılır.
   Gerekli yetkiler: read_inventory, write_inventory, read_locations. Shopify'ın kendi satışı zaten kendi stoğunu düşürür; burada eşitlenir. */
const SH_PUSH_SQL = `SELECT l.ext, l.inv_item, t.q FROM listings l JOIN (SELECT l2.ext e, MIN(CASE WHEN COALESCE(p.mto,0)=1 THEN MAX(${SET_QTY_SQL('p')} / MAX(COALESCE(l2.factor,1),1), ${MTO_QTY}) ELSE MAX(${SET_QTY_SQL('p')} / MAX(COALESCE(l2.factor,1),1), 0) END, 1000000) q FROM listings l2 JOIN products p ON p.key=l2.pkey WHERE l2.channel='shopify') t ON t.e=l.ext WHERE l.channel='shopify' AND l.inv_item IS NOT NULL AND (l.ext_qty IS NULL OR (l.ext_qty <> t.q AND l.ext_qty <> -(t.q+2))) LIMIT 250`;
async function pushShopifyStock(env) {
  const s = await getSettings(env, ['sh_push', 'sh_paused', 'sh_loc']);
  if (s.sh_push === '0' || s.sh_paused === '1') return null;
  const c = await shCreds(env); if (!shConfigured(c)) return null;
  const { results } = await env.DB.prepare(SH_PUSH_SQL).all(); if (!results.length) return { sent: 0 };
  let loc = s.sh_loc;
  if (!loc) {
    try { const d = await shGql(env, c, `{locations(first:10){nodes{id isActive fulfillsOnlineOrders}}}`); const ls = d.locations.nodes.filter(x => x.isActive); const l0 = ls.find(x => x.fulfillsOnlineOrders) || ls[0]; if (l0) loc = l0.id; }
    catch (e) { // konum izni yoksa: ürünün stok kaydının bulunduğu konum
      const d = await shGql(env, c, `query($id:ID!){inventoryItem(id:$id){inventoryLevels(first:1){nodes{location{id}}}}}`, { id: results[0].inv_item });
      const n = d.inventoryItem && d.inventoryItem.inventoryLevels.nodes[0]; if (n && n.location) loc = n.location.id; else throw e; }
    if (!loc) throw new Error('Shopify konumu bulunamadı.'); await setSetting(env, 'sh_loc', loc); }
  const qs = results.map(r => ({ inventoryItemId: r.inv_item, locationId: loc, quantity: Number(r.q) || 0 }));
  const M1 = `mutation($q:[InventoryQuantityInput!]!){inventorySetQuantities(input:{name:"available",reason:"correction",ignoreCompareQuantity:true,quantities:$q}){userErrors{message field}}}`;
  const M2 = `mutation($q:[InventoryQuantityInput!]!){inventorySetQuantities(input:{name:"available",reason:"correction",quantities:$q}) @idempotent(key:"${crypto.randomUUID()}"){userErrors{message field}}}`;
  let d; try { d = await shGql(env, c, M1, { q: qs }); }
  catch (e) { d = await shGql(env, c, M2, { q: qs.map(x => ({ ...x, changeFromQuantity: null })) }); }
  const ue = (d.inventorySetQuantities && d.inventorySetQuantities.userErrors) || [];
  if (ue.length) { await setSetting(env, 'sh_push_err', iso() + ' · ' + ue.slice(0, 3).map(x => x.message).join(' · ').slice(0, 200)); if (ue.length >= qs.length) return { sent: 0, error: true }; }
  const st = results.map(r => env.DB.prepare(`UPDATE listings SET ext_qty=?2 WHERE channel='shopify' AND ext=?1`).bind(r.ext, Number(r.q) || 0));
  st.push(setStmt(env, 'sh_push_at', iso()), setStmt(env, 'sh_push_count', String(results.length)), ...(ue.length ? [] : [setStmt(env, 'sh_push_err', '')]), REV(env));
  for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
  return { sent: results.length };
}
// Anlık bildirim: yeni sipariş, iptal ve iade olunca Shopify haber verir (imza Client secret ile doğrulanır)
async function ensureShopifyHooks(env, force) {
  const c = await shCreds(env); if (!shConfigured(c)) return null;
  const s = await getSettings(env, ['sh_hook_ok', 'sh_hook_try', 'self_origin']);
  if (!s.self_origin) return null;
  const url = s.self_origin + '/hook/shopify';
  if (!force && (s.sh_hook_ok === url || Date.now() - (Number(s.sh_hook_try) || 0) < 3600000)) return null;
  await setSetting(env, 'sh_hook_try', String(Date.now()));
  // Yeni API sürümlerinde adres alanı "uri"; eskilerde "callbackUrl" (ikisi de denenir)
  let mode = 'uri', d;
  try { d = await shGql(env, c, `{webhookSubscriptions(first:50){nodes{id topic uri}}}`); }
  catch (e) { mode = 'cb'; d = await shGql(env, c, `{webhookSubscriptions(first:50){nodes{id topic endpoint{__typename ... on WebhookHttpEndpoint{callbackUrl}}}}}`); }
  const have = new Set(d.webhookSubscriptions.nodes.filter(w => (mode === 'uri' ? w.uri : w.endpoint && w.endpoint.callbackUrl) === url).map(w => w.topic));
  for (const topic of ['ORDERS_CREATE', 'ORDERS_CANCELLED', 'ORDERS_EDITED', 'REFUNDS_CREATE']) {
    if (have.has(topic)) continue;
    const r = await shGql(env, c, `mutation($t:WebhookSubscriptionTopic!,$u:${mode === 'uri' ? 'String' : 'URL'}!){webhookSubscriptionCreate(topic:$t,webhookSubscription:{${mode === 'uri' ? 'uri' : 'callbackUrl'}:$u,format:JSON}){userErrors{message}}}`, { t: topic, u: url });
    const ue = r.webhookSubscriptionCreate.userErrors; if (ue && ue.length && !/already|taken|zaten/i.test(ue.map(e => e.message).join(' '))) throw new Error('Shopify bildirimi: ' + ue.map(e => e.message).join(' · '));
  }
  await setSetting(env, 'sh_hook_ok', url);
  return { ok: true };
}
async function backfillTrendyolOrders(env) {
  const v = await getSetting(env, 'fin_backfill_day');
  if (v === 'done') return null;
  const now = Date.now(), shift = Number(await getSetting(env, 'ty_shift')) || 0;
  let day = v === null ? 13 : Number(v);
  if (!(day > 0)) { await setSetting(env, 'fin_backfill_day', 'done'); return null; }
  const end = now + TY_TZ + 10 * 60000 - (day - 1) * 86400000, start = end - 86400000 - 3 * 3600000; // 27 saatlik, örtüşen günlük pencereler
  const pkgs = await fetchOrderPackages(env, start, end);
  const latest = new Map(); for (const p of pkgs) { const k = String(p.shipmentPackageId || p.id); const o = latest.get(k); if (!o || (p.lastModifiedDate || 0) >= (o.lastModifiedDate || 0)) latest.set(k, p); }
  const stats = latest.size ? await ingestOrders(env, 'trendyol', tyPackagesToOrders([...latest.values()], shift), { source: 'trendyol' }) : null;
  if (latest.size) { await recordAuditPkgs(env, [...latest.values()]); try { await recordCustomers(env, [...latest.values()]); } catch (e) {} }
  if (stats && stats.recon.length) await processReconQueue(env, stats.recon, 0);
  await setSetting(env, 'fin_backfill_day', day - 1 > 0 ? String(day - 1) : 'done');
  if (day - 1 <= 0 && (await getSetting(env, 'audit_state')) === 'running') await finishAudit(env);
  return { day, packages: latest.size, stats };
}
/* Trendyol bir paketi bozup yeni numarayla açtığında eski paket "aktif" kalabilir.
   Siparişi numarasıyla Trendyol'a sorup güncel paket listesinde olmayan eski paketleri kapatır (stok geri eklenir). */
async function fetchOrderByNumber(env, no, dateIso) {
  const sid = env.TRENDYOL_SELLER_ID, base = Date.parse(dateIso) || Date.now();
  const end = Math.min(base + TY_TZ + 12 * 86400000, Date.now() + TY_TZ + 10 * 60000), start = Math.max(end - 14 * 86400000 + 120000, base + TY_TZ - 2 * 86400000);
  for (const path of [`order/sellers/${sid}/v2/orders`, `order/sellers/${sid}/orders`]) {
    try { const r = await ty(env, path, { orderNumber: no, startDate: start, endDate: end, size: 50, page: 0 }); return r.content || []; }
    catch (e) { if (e.status !== 404 && e.status !== 405) throw e; }
  }
  return null;
}
async function reconcileTrendyolOrder(env, no) {
  const ord = await env.DB.prepare('SELECT * FROM orders WHERE id=?1').bind(orderId('trendyol', no)).first();
  if (!ord) {
    const a = await env.DB.prepare('SELECT day FROM audit_pkg WHERE order_no=?1 LIMIT 1').bind(String(no)).first();
    const pk = (await fetchOrderByNumber(env, no, a && a.day ? a.day + 'T12:00:00.000Z' : iso()) || []).filter(p => String(p.orderNumber) === String(no));
    if (!pk.length) return { no, skipped: true };
    await recordAuditPkgs(env, pk);
    const st = await ingestOrders(env, 'trendyol', tyPackagesToOrders(pk, 0), { source: 'trendyol' });
    return { no, added: true, sold: st.sold };
  }
  const pkgs = (await fetchOrderByNumber(env, no, ord.date) || []).filter(p => String(p.orderNumber) === String(no));
  if (pkgs.length) await recordAuditPkgs(env, pkgs);
  if (!pkgs.length) return { no, skipped: true };   // doğrulanamıyorsa dokunma
  const cur = new Set(pkgs.map(p => String(p.shipmentPackageId || p.id)));
  const conv = tyPackagesToOrders(pkgs, 0);
  const lines = conv.flatMap(o => o.lines);
  const stale = JSON.parse(ord.lines || '[]').filter(l => l.status !== 'cancelled' && String(l.key).split('|')[0] && !cur.has(String(l.key).split('|')[0]));
  for (const l of stale) lines.push({ key: l.key, sku: l.sku, name: l.name, qty: l.qty, status: 'cancelled', fin: l.fin });
  const st = await ingestOrders(env, 'trendyol', [{ orderNo: no, date: (conv[0] && conv[0].date) || ord.date, lines }], { source: 'trendyol' });
  return { no, stale: stale.length, restored: st.restored };
}
async function processReconQueue(env, add, max = 6) {
  let q = []; try { q = JSON.parse((await getSetting(env, 'recon_q')) || '[]'); } catch (e) {}
  for (const n of (add || [])) if (!q.includes(n)) q.push(n);
  const done = [];
  for (const no of q.slice(0, max)) { try { done.push(await reconcileTrendyolOrder(env, no)); } catch (e) { if (e.status === 429) break; done.push({ no, error: String(e.message || e).slice(0, 80) }); } }
  const rest = q.slice(done.length);
  await setSetting(env, 'recon_q', JSON.stringify(rest.slice(0, 500)));
  if (!rest.length && done.length && (await getSetting(env, 'audit_state')) === 'fixing') await setSetting(env, 'audit_state', 'done');
  return done.length ? done : null;
}
const AUDIT_FROM = '2026-10-01';
async function auditCompare(env, from) {
  from = from || AUDIT_FROM;
  const fromIso = new Date(Date.parse(from + 'T00:00:00.000Z') - TY_TZ).toISOString();
  const [a, o] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM audit_pkg WHERE day >= ?1').bind(from),
    env.DB.prepare(`SELECT order_no, date, lines FROM orders WHERE channel='trendyol' AND date >= ?1`).bind(fromIso)]);
  const ty = new Map(), bs = new Map();   // order_no → {day, units, revenue, paid, pkgs:Set}
  for (const r of a.results) { const x = ty.get(r.order_no) || { day: r.day, units: 0, revenue: 0, paid: 0, pkgs: new Set() }; x.units += r.units; x.revenue += r.revenue; x.paid += r.paid; if (r.units > 0) x.pkgs.add(r.pkg_id); ty.set(r.order_no, x); }
  for (const r of o.results) {
    const day = trDay(Date.parse(r.date)); if (day < from) continue;
    const x = { day, units: 0, revenue: 0, paid: 0, pkgs: new Set() };
    for (const l of JSON.parse(r.lines || '[]')) { if (l.status === 'cancelled' || !l.qty) continue; x.units += l.qty; if (l.fin) { x.revenue += Number(l.fin.revenue) || 0; x.paid += Number(l.fin.paid ?? l.fin.revenue) || 0; } x.pkgs.add(String(l.key).split('|')[0]); }
    bs.set(r.order_no, x);
  }
  const days = new Map(); const D = (d) => { let x = days.get(d); if (!x) { x = { day: d, tyOrders: 0, tyUnits: 0, tyRevenue: 0, tyPaid: 0, bsOrders: 0, bsUnits: 0, bsRevenue: 0, bsPaid: 0, diff: 0 }; days.set(d, x); } return x; };
  for (const [, x] of ty) if (x.units > 0) { const d = D(x.day); d.tyOrders++; d.tyUnits += x.units; d.tyRevenue += x.revenue; d.tyPaid += x.paid; }
  for (const [, x] of bs) if (x.units > 0) { const d = D(x.day); d.bsOrders++; d.bsUnits += x.units; d.bsRevenue += x.revenue; d.bsPaid += x.paid; }
  const mism = [];
  for (const no of new Set([...ty.keys(), ...bs.keys()])) {
    const t = ty.get(no) || { units: 0, revenue: 0, day: (bs.get(no) || {}).day }, b = bs.get(no) || { units: 0, revenue: 0, day: t.day };
    if ((t.units !== b.units && (!t.units || !b.units)) || Math.abs(t.revenue - b.revenue) > 0.05) { mism.push( /* yalnız adet farkı (set ürün: Trendyol 1, Backstage içindekileri sayar) ve ciro aynıysa fark sayılmaz */{ orderNo: no, day: t.day || b.day, tyUnits: t.units, bsUnits: b.units, tyRevenue: Math.round(t.revenue * 100) / 100, bsRevenue: Math.round(b.revenue * 100) / 100, reason: !b.units && t.units ? 'Backstage\'de eksik' : !t.units && b.units ? (ty.has(no) ? 'Trendyol\'da iptal' : 'Trendyol taramasında yok') : t.units !== b.units ? 'Adet farklı' : 'Tutar farklı' }); D(t.day || b.day).diff++; }
  }
  const R2 = (n) => Math.round(n * 100) / 100;
  const list = [...days.values()].map(d => ({ ...d, tyRevenue: R2(d.tyRevenue), tyPaid: R2(d.tyPaid), bsRevenue: R2(d.bsRevenue), bsPaid: R2(d.bsPaid) })).sort((x, y) => y.day.localeCompare(x.day));
  return { from, days: list, mismatches: mism.sort((x, y) => (y.day || '').localeCompare(x.day || '')).slice(0, 200), mismatchCount: mism.length };
}
async function finishAudit(env) {
  const c = await auditCompare(env);
  const nos = c.mismatches.filter(m => m.reason !== 'Trendyol taramasında yok' || m.bsUnits > 0).map(m => m.orderNo);
  await processReconQueue(env, nos, 0);
  await env.DB.batch([setStmt(env, 'audit_state', 'fixing'), setStmt(env, 'audit_at', iso()), setStmt(env, 'audit_found', String(c.mismatchCount))]);
}
async function queueSuspectOrders(env) {
  // tek seferlik tarama: son 14 günde birden fazla aktif paketi olan Trendyol siparişleri
  const since = iso(Date.now() - 14 * 86400000);
  const { results } = await env.DB.prepare(`SELECT order_no, lines FROM orders WHERE channel='trendyol' AND date >= ?1`).bind(since).all();
  const out = [];
  for (const r of results) { const pk = new Set(JSON.parse(r.lines || '[]').filter(l => l.status !== 'cancelled' && (Number(l.applied) || 0) > 0).map(l => String(l.key).split('|')[0]).filter(Boolean)); if (pk.size > 1) out.push(r.order_no); }
  return out;
}
// Daha önce okunmuş kargo faturalarından yalnızca iade paketlerinin desisi bir kez geriye dönük alınır (tutarlara dokunulmaz)
async function backfillReturnDesi(env) {
  const s = await getSettings(env, ['ret_desi_bf', 'cargo_inv_done']);
  if (s.ret_desi_bf === 'done') return null;
  let todo = s.ret_desi_bf ? JSON.parse(s.ret_desi_bf) : JSON.parse(s.cargo_inv_done || '[]');
  if (!todo.length) { await setSetting(env, 'ret_desi_bf', 'done'); return null; }
  const sid = env.TRENDYOL_SELLER_ID; let n = 0, found = 0;
  for (const id of todo.slice(0, 1)) {
    const by = new Map();
    for (let p = 0; p < 20; p++) {
      const it = await ty(env, `finance/che/sellers/${sid}/cargo-invoice/${encodeURIComponent(id)}/items`, { page: p, size: 500 });
      for (const c of (it.content || [])) if (c.orderNumber && Number(c.desi) > 0 && String(c.shipmentPackageType || '').toLocaleLowerCase('tr-TR').includes('iade')) by.set(String(c.orderNumber), Math.max(by.get(String(c.orderNumber)) || 0, Number(c.desi)));
      if (p + 1 >= (it.totalPages || 0)) break;
    }
    const st = [...by].map(([no, d]) => env.DB.prepare(`INSERT INTO order_fin(order_no, ret_desi, updated_at) VALUES(?1,?2,?3) ON CONFLICT(order_no) DO UPDATE SET ret_desi=excluded.ret_desi WHERE order_fin.ret_desi IS NOT excluded.ret_desi`).bind(no, Math.round(d * 100) / 100, iso()));
    found += st.length; n++;
    for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
  }
  todo = todo.slice(n);
  await setSetting(env, 'ret_desi_bf', todo.length ? JSON.stringify(todo) : 'done');
  if (found) await env.DB.batch([REV(env)]);
  return { invoices: n, returns: found, left: todo.length };
}
const CLAIM_OPEN = new Set(['Created', 'WaitingInAction', 'WaitingFraudCheck', 'InAnalysis', 'Unresolved']);
// Trendyol iade detayındaki "İade Desi" belgelenmemiş bir alanda gelir: adında desi/deci geçen ilk sayısal alan alınır
function findDesi(o, depth = 0) {
  if (!o || typeof o !== 'object' || depth > 4) return null;
  for (const [k, v] of Object.entries(o)) if (/desi|deci/i.test(k) && Number(v) > 0 && Number(v) < 1000) return Number(v);
  for (const v of Object.values(o)) if (v && typeof v === 'object') { const d = findDesi(v, depth + 1); if (d) return d; }
  return null;
}
function keyPaths(o, pre = '', out = new Set(), depth = 0) {
  if (!o || typeof o !== 'object' || depth > 4) return out;
  if (Array.isArray(o)) { if (o.length) keyPaths(o[0], pre + '[]', out, depth + 1); return out; }
  for (const [k, v] of Object.entries(o)) { out.add(pre + k + (v === null ? '=null' : typeof v !== 'object' ? '=' + String(v).slice(0, 24) : '')); if (v && typeof v === 'object') keyPaths(v, pre + k + '.', out, depth + 1); }
  return out;
}
let CLAIM_SHAPE = null;
function claimItems(claims) {
  const items = [];
  if (claims.length) CLAIM_SHAPE = [...keyPaths(claims[0])];
  for (const c of claims) {
    const desi = findDesi(c);
    const claimId = String(c.id || c.claimId || '');
    const customer = [c.customerFirstName, c.customerLastName].filter(Boolean).join(' ').trim().slice(0, 80);
    // Ücret iadesi yapılıp ürün müşteride bırakıldıysa (ör. kusurlu ürün talebinde "ürün müşteride kalsın"): talep iade kargosu olmadan,
    // açıldığı anda Trendyol tarafından (satıcı onayı değil) kabul edilmiş olarak gelir
    const noCargo = !c.cargoTrackingNumber && !c.cargoProviderName && !c.cargoTrackingLink;
    const instant = Number(c.claimDate) > 0 && Number(c.lastModifiedDate) > 0 && Math.abs(Number(c.lastModifiedDate) - Number(c.claimDate)) < 2 * 3600000;
    for (const it of (c.items || [])) {
      const ol = it.orderLine || {};
      for (const ci of (it.claimItems || [])) {
        const stName = (ci.claimItemStatus && ci.claimItemStatus.name) || '';
        const mapped = stName === 'Accepted' ? 'accepted' : (stName === 'Rejected' || stName === 'Cancelled') ? 'rejected' : 'requested';
        const reason = (ci.customerClaimItemReason && ci.customerClaimItemReason.name) || (ci.trendyolClaimItemReason && ci.trendyolClaimItemReason.name) || '';
        items.push({ autoAt: Number(ci.autoApproveDate) > 0 ? iso(Number(ci.autoApproveDate)) : null, desi, id: 'ty-' + safeSeg(String(ci.id)), itemId: String(ci.id), claimId, customer, amount: numOrNull(ol.price), reason, cnote: String(ci.customerNote || '').slice(0, 300), cargo: String(c.cargoProviderName || '').slice(0, 60), cargoLink: String(c.cargoTrackingLink || '').slice(0, 300), cargoNo: String(c.cargoTrackingNumber || '').replace(/\s/g, '').slice(0, 40), orderNo: String(c.orderNumber || ''), sku: ol.merchantSku || '', barcode: ol.barcode || '', name: ol.productName || '', ext: stName, mapped, autoAcc: ci.autoAccepted === true, kept: mapped === 'accepted' && (/tazmin/i.test(reason) || (noCargo && instant && ci.acceptedBySeller !== true && !UNDELIVERED_RE.test(reason.toLocaleLowerCase('tr-TR')) && !isMissing(reason, ci.customerNote))), /* Tazmin: ürün kayıp, Trendyol öder; stoğa hiç eklenmez */ claimDate: c.claimDate ? iso(Number(c.claimDate)) : iso(), note: reason });
      }
    }
  }
  return items;
}
async function applyClaimItems(env, items, s) {
  const auto = s.auto_accept !== '0';
  let added = 0, accepted = 0;
  if (!items.length) return { added, accepted };
  /* iade kargo kodu (PTT Ref. No / Trendyol Express 733…): İade teslim al ekranında okutmak için */
  try { const cn = items.filter(x => x.cargoNo); for (let i = 0; i < cn.length; i += 80) await env.DB.batch(cn.slice(i, i + 80).map(x => env.DB.prepare(`UPDATE returns SET cargo_no=?2 WHERE id=?1 AND COALESCE(cargo_no,'') <> ?2`).bind(x.id, x.cargoNo))); } catch (e) {}
  const bmap = await barcodeMap(env, items.filter(x => !x.sku).map(x => x.barcode));
  const lmc = await listingMap(env, 'trendyol', items.map(x => x.barcode)); // iade, ilanın bağlı olduğu ürüne (paket ilanında paket adedi kadar) döner
  const existing = new Map((await selectIn(env, 'SELECT id, status, ext_status, claim_id, desi, auto_at, kept, order_no, pkey, qty FROM returns', 'id', items.map(x => x.id))).map(r => [r.id, r]));
  const meta = (it) => [it.claimId, it.itemId, it.customer, it.amount, it.reason, it.cnote, it.cargo, it.cargoLink, it.desi, it.autoAt];
  for (const it of items) {
    const le = lmc.get(String(it.barcode || '')), fq = le ? le.factor : 1;
    const r = le && le.pkey ? { pkey: le.pkey, sku: le.sku || null } : resolveLine(it, bmap); if (!r) continue;
    const sku = r.sku || it.sku || it.barcode;
    const ex = existing.get(it.id); const now2 = iso();
    const preStart = s.started_at && it.claimDate < s.started_at;
    const stmts = [];
    try {
      if (!ex) {
        // Trendyol iadeyi kendiliğinden onayladıysa (ör. 8 iş günü dolduğu için) ürün depoya ulaşmamış olabilir: stok elle onaylanır
        const finalStatus = it.mapped === 'accepted' ? (preStart || (auto && !it.autoAcc) ? 'accepted' : 'requested') : it.mapped;
        if (finalStatus === 'requested' && it.mapped === 'accepted' && it.autoAcc) it.note = AUTO_ACC_NOTE + (it.note ? ' · ' + it.note : '');
        stmts.push(...ensureProduct(env, r.pkey, { sku, name: it.name, barcode: it.barcode }, 'trendyol'));
        stmts.push(env.DB.prepare(`INSERT INTO returns(id,channel,order_no,order_id,line_key,pkey,sku,name,qty,status,source,note,ext_status,created_at,decided_at,ext_at,claim_id,item_id,customer,amount,reason,cnote,cargo,cargo_link,desi,auto_at,kept) VALUES(?1,'trendyol',?2,?3,'',?4,?5,?6,?24,?7,'trendyol',?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23)`)
          .bind(it.id, it.orderNo, orderId('trendyol', it.orderNo), r.pkey, sku, it.name, it.kept ? 'accepted' : finalStatus, preStart && finalStatus === 'accepted' ? 'Başlangıç öncesi; stok değişmedi' : it.note, it.ext, it.claimDate, finalStatus !== 'requested' || it.kept ? now2 : null, now2, ...meta(it), it.kept ? 1 : null, fq));
        if (finalStatus === 'accepted' && !preStart && !it.kept) { stmts.push(...retStock(env, it.id, r.pkey, fq, needsInspect(it.reason, it.cnote, it.note), { type: 'ret', channel: 'trendyol', ref: it.orderNo, note: isMissing(it.reason, it.cnote) ? 'Eksik gönderilmiş: ürün depoda kalmıştı, stoğa eklendi' : 'Trendyol iadesi kabul edildi' })); accepted++; }
        stmts.push(REV(env)); await env.DB.batch(stmts); added++;
        continue;
      }
      if (it.kept && (ex.kept === null || ex.kept === undefined)) {
        // Ürün müşteride kaldı: kabul edilmiş say, stoğa eklendiyse geri al (bir kez; elle değiştirildiyse dokunulmaz)
        const mv = ex.status === 'accepted' ? await env.DB.prepare(`SELECT COALESCE(SUM(delta),0) n FROM moves WHERE ref=?1 AND pkey=?2 AND (type='ret' OR note LIKE 'Ürün müşteride kaldı%')`).bind(ex.order_no, ex.pkey).first() : null;
        const added = Number(mv && mv.n) || 0;
        stmts.push(env.DB.prepare(`UPDATE returns SET kept=1, status='accepted', ext_status=?2, decided_at=COALESCE(decided_at, ?3), ext_at=?3 WHERE id=?1`).bind(ex.id, it.ext, now2));
        if (added > 0) stmts.push(...changeQty(env, ex.pkey, -Math.min(added, ex.qty || 1), { type: 'adjust', channel: 'trendyol', ref: ex.order_no, note: 'Ürün müşteride kaldı; iade stoğu geri alındı' }));
        stmts.push(REV(env)); await env.DB.batch(stmts); continue;
      }
      // Trendyol ayrıntıları (müşteri, tutar, sebep, kargo) eski kayıtlara bir kez eklenir
      if (!ex.claim_id || ex.claim_id === '-') stmts.push(env.DB.prepare(`UPDATE returns SET claim_id=?2, item_id=?3, customer=?4, amount=?5, reason=?6, cnote=?7, cargo=?8, cargo_link=?9, desi=?10, auto_at=?11 WHERE id=?1`).bind(it.id, ...meta(it)));
      else if ((it.desi && Number(ex.desi) !== it.desi) || (it.autoAt || null) !== (ex.auto_at || null)) stmts.push(env.DB.prepare(`UPDATE returns SET desi=COALESCE(?2, desi), auto_at=?3 WHERE id=?1`).bind(it.id, it.desi, it.autoAt));
      if (ex.status === 'requested' && (it.mapped !== 'requested' || ex.ext_status !== it.ext)) {
        if (it.mapped === 'accepted' && auto && !it.autoAcc) {
          stmts.push(guardStmt(env, `(SELECT status FROM returns WHERE id=?1)='requested'`, it.id),
            env.DB.prepare(`UPDATE returns SET status='accepted', ext_status=?2, decided_at=?3, ext_at=?3 WHERE id=?1`).bind(it.id, it.ext, now2),
            ...(ex.kept ? [] : retStock(env, ex.id, ex.pkey || r.pkey, Number(ex.qty) || fq, needsInspect(ex.reason, ex.cnote, ex.note, it.reason, it.cnote), { type: 'ret', channel: 'trendyol', ref: it.orderNo, note: 'Trendyol iadesi kabul edildi' })), unguard(env));
          accepted++;
        } else if (it.mapped === 'rejected') {
          stmts.push(env.DB.prepare(`UPDATE returns SET status='rejected', ext_status=?2, decided_at=?3, ext_at=?3 WHERE id=?1 AND status='requested'`).bind(it.id, it.ext, now2));
        } else if (ex.ext_status !== it.ext) {
          const addNote = it.mapped === 'accepted' && it.autoAcc;
          stmts.push(env.DB.prepare(`UPDATE returns SET ext_status=?2, ext_at=?3${addNote ? ", note=CASE WHEN note LIKE 'Trendyol otomatik%' THEN note ELSE ?4 || CASE WHEN note<>'' THEN ' · ' || note ELSE '' END END" : ''} WHERE id=?1`).bind(...(addNote ? [it.id, it.ext, now2, AUTO_ACC_NOTE] : [it.id, it.ext, now2])));
        }
      } else if (ex.status !== 'requested' && ex.ext_status !== it.ext) {
        // burada karar verilmiş iadenin Trendyol durumu da güncel görünsün (stok değişmez)
        stmts.push(env.DB.prepare(`UPDATE returns SET ext_status=?2, ext_at=?3 WHERE id=?1`).bind(it.id, it.ext, now2));
      }
      if (stmts.length) { stmts.push(REV(env)); await env.DB.batch(stmts); }
    } catch (e) { /* yarış durumunda bir sonraki turda yeniden denenir */ }
  }
  return { added, accepted };
}
async function syncTrendyolClaims(env) {
  const sid = env.TRENDYOL_SELLER_ID, now = Date.now();
  const s = await getSettings(env, ['ty_claims_hwm', 'auto_accept', 'started_at', 'ty_shift']);
  const hwm = Number(s.ty_claims_hwm) || 0;
  const { start, end } = tyWindow(hwm, 13, now);
  const claims = []; let maxMod = hwm;
  for (let page = 0; page < 10; page++) {
    let r;
    try { r = await ty(env, `order/sellers/${sid}/claims`, { startDate: start, endDate: end, size: 200, page }); }
    catch (e) { if (e.status === 400 && page === 0) r = await ty(env, `order/sellers/${sid}/claims`, { startDate: start, endDate: now, size: 200, page }); else throw e; }
    claims.push(...(r.content || []));
    if (page + 1 >= (r.totalPages || 0)) break;
  }
  for (const c of claims) if (c.lastModifiedDate && c.lastModifiedDate > maxMod) maxMod = c.lastModifiedDate;
  const res = await applyClaimItems(env, claimItems(claims), s);
  await setSetting(env, 'ty_claims_hwm', String(claims.length ? maxMod : (hwm || Math.min(end, now))));
  return { claims: claims.length, added: res.added, accepted: res.accepted };
}
async function reconcileTrendyolClaims(env, deadline) {
  const sid = env.TRENDYOL_SELLER_ID, now = Date.now();
  const s = await getSettings(env, ['auto_accept', 'started_at']);
  // Açık iadeler Trendyol'la tek tek karşılaştırılır: değişikliği kaçırılmış (iptal, onay, kargoya verildi vb.) talepler burada düzelir.
  // Her açık iade en geç 30 dakikada bir kontrol edilir; turda en fazla 10 talep.
  let filled = 0, checked = 0;
  const lookup = async (cid, orderNo, createdAt) => {
    if (cid && cid !== '-') { const r = await ty(env, `order/sellers/${sid}/claims`, { claimIds: cid, size: 50, page: 0 }); return r.content || []; }
    let r = await ty(env, `order/sellers/${sid}/claims`, { orderNumber: orderNo, size: 50, page: 0 });
    if ((r.content || []).length) return r.content;
    const c = Date.parse(createdAt) || now, st = c - 86400000, en = Math.min(st + 13 * 86400000, now);
    r = await ty(env, `order/sellers/${sid}/claims`, { orderNumber: orderNo, startDate: st, endDate: en, size: 50, page: 0 });
    return r.content || [];
  };
  try {
    const cut = iso(now - 30 * 60000);
    const { results } = await env.DB.prepare(`SELECT COALESCE(NULLIF(claim_id,'-'), '') cid, order_no, MIN(created_at) created_at FROM returns
      WHERE channel='trendyol' AND id LIKE 'ty-%' AND order_no<>'' AND (status='requested' OR claim_id IS NULL) AND (chk_at IS NULL OR chk_at < ?1)
      GROUP BY cid, order_no ORDER BY MAX(status='requested') DESC, MIN(COALESCE(chk_at,'')) ASC LIMIT 10`).bind(cut).all();
    for (const g of results) {
      if (deadline && Date.now() > deadline) break;
      let list;
      try { list = await lookup(g.cid, g.order_no, g.created_at); } catch (e) { if (e.status === 429) break; continue; }
      if (g.cid) list = list.filter(c => String(c.id || c.claimId) === g.cid);
      const its = claimItems(list);
      if (its.length) { await applyClaimItems(env, its, s); filled++; }
      const stamp = iso();
      if (g.cid) await env.DB.prepare(`UPDATE returns SET chk_at=?2 WHERE claim_id=?1`).bind(g.cid, stamp).run();
      else await env.DB.prepare(`UPDATE returns SET chk_at=?2, claim_id=COALESCE(claim_id,'-') WHERE channel='trendyol' AND id LIKE 'ty-%' AND order_no=?1 AND (claim_id IS NULL OR claim_id='-')`).bind(g.order_no, stamp).run();
      checked++;
    }
  } catch (e) {}
  return { filled, checked };
}
/* Trendyol'da iade onayı / ret talebi (yalnızca "Aksiyon bekliyor" durumundakiler) */
async function tySend(env, method, path, params, body) {
  const url = new URL(TY_BASE + path);
  for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  const h = tyHeaders(env); const init = { method, headers: { ...h } };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
  const r = await fetch(url.toString(), init);
  const txt = await r.text();
  if (!r.ok) {
    let msg = txt; try { const j = JSON.parse(txt); msg = (j.errors && j.errors.map(x => x.message).join(' · ')) || j.message || j.exception || txt; } catch (e) {}
    const e = new Error(`Trendyol ${r.status}: ${String(msg).slice(0, 240)}`); e.status = r.status; throw e;
  }
  return txt;
}
let CLAIM_REASONS = null;
async function claimIssueReasons(env) {
  if (CLAIM_REASONS && Date.now() - CLAIM_REASONS.t < 6 * 3600000) return CLAIM_REASONS.v;
  const r = await ty(env, 'order/claim-issue-reasons', {});
  const list = (Array.isArray(r) ? r : (r.content || r.claimIssueReasons || [])).map(x => ({ id: Number(x.id), name: String(x.name || '') })).filter(x => x.id && x.name);
  CLAIM_REASONS = { t: Date.now(), v: list }; return list;
}
const CLAIM_NOFILE = new Set([451, 1651, 2101]);
async function loadClaimGroup(env, ids) {
  ids = [...new Set((Array.isArray(ids) ? ids : [ids]).map(String))].slice(0, 50);
  if (!ids.length) return { err: 'İade seçilmedi.' };
  const rows = await selectIn(env, 'SELECT * FROM returns', 'id', ids);
  if (rows.length !== ids.length) return { err: 'İade bulunamadı.', code: 404 };
  if (rows.some(r => r.status !== 'requested')) return { err: 'Bu iade zaten işlenmiş.', code: 409 };
  return { rows };
}
// Soru cevaplama için ürün bilgisi (açıklama + özellikler), ana ürün koduna göre
const stripHtml = (h) => String(h || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|li|div|h\d)>/gi, '\n').replace(/<li[^>]*>/gi, '• ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
async function storeProductInfo(env, content) {
  const now = iso(), st = [];
  for (const c of content) {
    const mid = String(c.productMainId || '').trim(); if (!mid) continue;
    const attrs = [...(c.attributes || []), ...((c.variants || [])[0] ? ((c.variants[0].attributes) || []) : [])].map(a => `${a.attributeName || ''}: ${a.attributeValue || ''}`).filter(x => !/^: |: $/.test(x));
    const extra = []; const v0 = (c.variants || [])[0] || {};
    if (c.brand) extra.push('Marka: ' + (c.brand.name || c.brand)); if (c.categoryName) extra.push('Kategori: ' + c.categoryName);
    if (v0.dimensionalWeight) extra.push('Desi: ' + v0.dimensionalWeight); if (c.dimensionalWeight) extra.push('Desi: ' + c.dimensionalWeight);
    if (Array.isArray(c.variants) && c.variants.length > 1) extra.push('Seçenekler: ' + c.variants.map(v => (v.attributes || []).map(a => a.attributeValue).join(' ')).filter(Boolean).join(' | '));
    st.push(env.DB.prepare(`INSERT INTO product_info(main_id, title, descr, attrs, image, updated_at) VALUES(?1,?2,?3,?4,?5,?6)
      ON CONFLICT(main_id) DO UPDATE SET title=excluded.title, descr=excluded.descr, attrs=excluded.attrs, image=excluded.image, updated_at=excluded.updated_at
      WHERE product_info.title IS NOT excluded.title OR product_info.descr IS NOT excluded.descr OR product_info.attrs IS NOT excluded.attrs OR product_info.image IS NOT excluded.image`)
      .bind(mid, c.title || '', stripHtml(c.description).slice(0, 6000), [...new Set([...attrs, ...extra])].join('\n').slice(0, 3000), (c.images && c.images[0] && c.images[0].url) || '', now));
  }
  for (let i = 0; i < st.length; i += 50) await env.DB.batch(st.slice(i, i + 50));
}
/* ---------- Müşteri soruları (Trendyol Soru-Cevap) ---------- */
async function qnaCount(env) { const c = await env.DB.prepare(`SELECT COUNT(*) n FROM qna WHERE status='waiting'`).first(); await setSetting(env, 'qna_waiting', String((c && c.n) || 0)); }
// Geçmişte (Trendyol panelinden de) verilmiş cevaplar: yapay zekâ mağaza sahibinin üslubunu ve kararlarını bunlardan öğrenir.
// İlk seferde geriye doğru sayfa sayfa okunur (her turda en fazla 4 sayfa), sonra yalnızca yeni cevaplananlar.
async function syncQnaHistory(env, maxPages = 4) {
  const sid = env.TRENDYOL_SELLER_ID; if (!sid) return null; const s0 = await getSettings(env, ['qna_hist_page', 'qna_hist_done']); const done = s0.qna_hist_done === '1';
  let page = done ? 0 : Number(s0.qna_hist_page) || 0, n = 0, end = false;
  for (let i = 0; i < maxPages; i++, page++) { let r;
    try { r = await ty(env, `qna/sellers/${sid}/questions/filter`, { status: 'ANSWERED', page, size: 50, orderByField: 'CreatedDate', orderByDirection: 'DESC' }); } catch (e) { if (e.status === 400) { end = true; break; } throw e; }
    const list = (r.content || []).filter(q => q && q.id && q.answer && (q.answer.text || '').trim());
    const st = list.map(q => env.DB.prepare(`INSERT INTO qna(id, main_id, product_name, image, web_url, text, created_at, status, answer, answered_at, updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,'answered_elsewhere',?8,?9,?10)
      ON CONFLICT(id) DO UPDATE SET answer=COALESCE(NULLIF(qna.answer,''), excluded.answer), answered_at=COALESCE(qna.answered_at, excluded.answered_at), status=CASE WHEN qna.status IN ('waiting','sent_failed') THEN 'answered_elsewhere' ELSE qna.status END`)
      .bind(String(q.id), String(q.productMainId || ''), q.productName || '', q.imageUrl || '', q.webUrl || '', String(q.text || ''), iso(Number(q.creationDate) || Date.now()), String(q.answer.text).slice(0, 2000), iso(Number(q.answer.creationDate) || Number(q.creationDate) || Date.now()), iso()));
    for (let k = 0; k < st.length; k += 50) await env.DB.batch(st.slice(k, k + 50)); n += list.length;
    if (!(r.content || []).length || page + 1 >= (r.totalPages || 1)) { end = true; break; } if (done) break; }
  await env.DB.batch([setStmt(env, 'qna_hist_page', String(end ? 0 : page)), ...(end && !done ? [setStmt(env, 'qna_hist_done', '1')] : []), setStmt(env, 'qna_hist_at', iso())]);
  return { n, done: done || end };
}
async function syncTrendyolQna(env) {
  const sid = env.TRENDYOL_SELLER_ID, now = Date.now(), seen = new Set(); let n = 0;
  for (let page = 0; page < 5; page++) {
    let r;
    try { r = await ty(env, `qna/sellers/${sid}/questions/filter`, { status: 'WAITING_FOR_ANSWER', page, size: 50, orderByField: 'CreatedDate', orderByDirection: 'DESC' }); }
    catch (e) { if (page === 0 && e.status === 400) r = await ty(env, `qna/sellers/${sid}/questions/filter`, { status: 'WAITING_FOR_ANSWER', page, size: 50, startDate: now - 14 * 86400000, endDate: now }); else throw e; }
    const list = r.content || [];
    const st = list.map(q => { seen.add(String(q.id)); return env.DB.prepare(`INSERT INTO qna(id, main_id, product_name, image, web_url, text, created_at, status, updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,'waiting',?8)
      ON CONFLICT(id) DO UPDATE SET main_id=excluded.main_id, product_name=excluded.product_name, image=excluded.image, web_url=excluded.web_url, text=excluded.text, updated_at=excluded.updated_at, status=CASE WHEN qna.status IN ('sent') THEN qna.status ELSE 'waiting' END
      WHERE qna.text IS NOT excluded.text OR qna.status NOT IN ('waiting','sent')`).bind(String(q.id), String(q.productMainId || ''), q.productName || '', q.imageUrl || '', q.webUrl || '', String(q.text || ''), iso(Number(q.creationDate) || now), iso()); });
    for (let i = 0; i < st.length; i += 50) await env.DB.batch(st.slice(i, i + 50));
    n += list.length;
    if (!list.length || page + 1 >= (r.totalPages || 1)) break;
  }
  // Trendyol'da bekleyenlerden çıkan (panelden cevaplanan) sorular
  const { results } = await env.DB.prepare(`SELECT id FROM qna WHERE status='waiting'`).all();
  const gone = results.filter(x => !seen.has(x.id));
  if (gone.length) await env.DB.batch(gone.map(x => env.DB.prepare(`UPDATE qna SET status='answered_elsewhere', updated_at=?2 WHERE id=?1`).bind(x.id, iso())));
  await qnaCount(env);
  return { waiting: n, closed: gone.length };
}
const QA_SYSTEM = `Sen Lilya Home'un (ev ve mutfak ürünleri) Trendyol mağazasına gelen müşteri sorularına cevap TASLAĞI yazan yardımcısın. Taslağı mağaza sahibi okuyup onaylayacak.
Kurallar:
- Türkçe, sıcak ve kibar yaz. "Merhaba," ile başla, kısa bir teşekkür ya da "İyi alışverişler dileriz." ile bitir.
- Kısa ol: genelde 1-3 cümle, en fazla 500 karakter.
- YALNIZCA verilen ürün bilgisine, mağaza notlarına ve önceki cevaplara dayan. Ölçü, malzeme, adet, uyumluluk gibi bilgileri ASLA uydurma.
- Sorunun cevabı verilen bilgilerde yoksa dürüst ve genel bir cevap yaz ve cevabın EN BAŞINA tek başına [KONTROL] yaz (mağaza sahibi bunu görüp düzeltecek).
- Telefon, e-posta, web adresi, sosyal medya, WhatsApp, başka mağaza ya da siteye yönlendirme YAZMA (Trendyol kuralı).
- Fiyat, indirim, kampanya, kargo ücreti ya da teslim tarihi için söz verme; mağaza notunda yazmıyorsa bunlara girme.
- Müşteriden kişisel bilgi, sipariş numarası isteme.
- Çıktı olarak SADECE cevap metnini yaz; açıklama, başlık, tırnak ekleme.`;
async function draftQna(env, id, hint) {
  if (!env.ANTHROPIC_API_KEY) throw new Error('Yapay zekâ anahtarı (ANTHROPIC_API_KEY) Cloudflare\'e eklenmemiş.');
  const q = await env.DB.prepare('SELECT * FROM qna WHERE id=?1').bind(String(id)).first(); if (!q) throw new Error('Soru bulunamadı');
  const [pi, prev, gen, hist] = await Promise.all([
    q.main_id ? env.DB.prepare('SELECT * FROM product_info WHERE main_id=?1').bind(q.main_id).first() : null,
    env.DB.prepare(`SELECT text, answer FROM qna WHERE main_id=?1 AND id<>?2 AND answer IS NOT NULL AND answer<>'' ORDER BY answered_at DESC LIMIT 6`).bind(q.main_id || '-', q.id).all(),
    getSetting(env, 'qa_general'),
    // Mağaza sahibinin son cevapları (her üründe): üslubunu ve karar mantığını öğrenmek için; taslağı düzelttiyse taslak → gönderilen
    env.DB.prepare(`SELECT product_name, text, answer, sent_draft FROM qna WHERE id<>?1 AND (main_id IS NULL OR main_id<>?2) AND status IN ('answered','answered_elsewhere') AND answer IS NOT NULL AND answer<>'' ORDER BY answered_at DESC LIMIT 20`).bind(q.id, q.main_id || '-').all()]);
  const parts = [`ÜRÜN: ${(pi && pi.title) || q.product_name || '-'}`];
  if (pi && pi.attrs) parts.push(`ÖZELLİKLER:\n${pi.attrs}`);
  if (pi && pi.descr) parts.push(`ÜRÜN AÇIKLAMASI:\n${pi.descr.slice(0, 3500)}`);
  if (pi && pi.note) parts.push(`MAĞAZA SAHİBİNİN BU ÜRÜN İÇİN NOTU (en güvenilir bilgi):\n${pi.note}`);
  if (gen) parts.push(`MAĞAZANIN GENEL BİLGİLERİ (kargo, iade vb.):\n${gen}`);
  if (prev.results.length) parts.push(`BU ÜRÜNE DAHA ÖNCE VERİLEN CEVAPLAR (üslup ve bilgi için örnek):\n${prev.results.map(x => `S: ${x.text}\nC: ${x.answer}`).join('\n---\n')}`);
  const H = hist.results || [], edited = H.filter(x => x.sent_draft && x.sent_draft.trim() !== x.answer.trim());
  if (H.length) parts.push(`MAĞAZA SAHİBİNİN SON CEVAPLARI (başka ürünler). Bunlardan onun üslubunu ve karar mantığını öğren: hangi durumda ne öneriyor (iade, değişim, ölçü, adet, kargo, iptal), neyi söylüyor, neyi söylemiyor. Benzer soruda onun vereceği kararı ver:\n${H.map(x => `Ürün: ${(x.product_name || '').slice(0, 80)}\nS: ${x.text}\nC: ${x.answer}`).join('\n---\n')}`);
  if (edited.length) parts.push(`MAĞAZA SAHİBİNİN SENİN TASLAKLARINDA YAPTIĞI DÜZELTMELER (en önemli kısım; aynı hataları tekrarlama, onun düzelttiği gibi yaz):\n${edited.slice(0, 8).map(x => `S: ${x.text}\nSenin taslağın: ${x.sent_draft}\nOnun gönderdiği: ${x.answer}`).join('\n---\n')}`);
  parts.push(`MÜŞTERİNİN SORUSU:\n${q.text}`);
  if (hint) parts.push(`MAĞAZA SAHİBİNİN İSTEĞİ (taslağı buna göre yaz): ${String(hint).slice(0, 300)}`);
  const model = (await getSetting(env, 'qa_model')) || 'claude-haiku-5-5';
  const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model, max_tokens: 700, system: QA_SYSTEM, messages: [{ role: 'user', content: parts.join('\n\n') }] }) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { const msg = (data.error && data.error.message) || ('Yapay zekâ hatası ' + r.status); await env.DB.prepare('UPDATE qna SET draft_err=?2 WHERE id=?1').bind(q.id, msg.slice(0, 200)).run(); throw new Error(msg); }
  let text = ((data.content || []).filter(c => c.type === 'text').map(c => c.text).join('') || '').trim();
  const flag = /^\[KONTROL\]/i.test(text) ? 1 : 0; text = text.replace(/^\[KONTROL\]\s*/i, '').trim().slice(0, 2000);
  const learned = (prev.results || []).length + H.length;
  await env.DB.prepare('UPDATE qna SET draft=?2, draft_flag=?3, draft_at=?4, draft_err=NULL, draft_n=?5 WHERE id=?1').bind(q.id, text, flag, iso(), learned).run();
  return { draft: text, flag: !!flag, learned, edits: edited.length };
}
async function draftPendingQna(env, max = 4) {
  if (!env.ANTHROPIC_API_KEY) return { n: 0 };
  const { results } = await env.DB.prepare(`SELECT id FROM qna WHERE status='waiting' AND (draft IS NULL OR draft='') AND (draft_err IS NULL) ORDER BY created_at LIMIT ?1`).bind(max).all();
  let n = 0; for (const x of results) { try { await draftQna(env, x.id); n++; } catch (e) {} }
  return { n };
}
// Trendyol ilanları (barkod) önce bağlı oldukları Lilya ürününe yazılır; stok kodu değişse de ürün değişmez.
// Bilinmeyen barkod: stok koduyla (İ/I farkı gözetmeden) mevcut ürüne bağlanır, yoksa yeni ürün açılır.
async function syncTyListings(env, items, useStock) {
  const withBc = items.filter(x => x.barcode);
  const lm = await listingMap(env, 'trendyol', withBc.map(x => x.barcode));
  // Pasif (arşivlenmiş / kara listedeki) ilanlar entegre edilmez: yeni ürün açılmaz; satışa dönünce eklenir
  const known = withBc.filter(x => lm.has(String(x.barcode))), fresh = items.filter(x => (!x.barcode || !lm.has(String(x.barcode))) && !x.passive);
  let created = 0, updated = 0;
  if (fresh.length) {
    const fm = await skuFoldMap(env);
    for (const x of fresh) { const e = x.sku && fm.get(skuFold(x.sku)); if (e) x.sku = e.sku; }
    const st = await ingestProducts(env, 'trendyol', fresh, { useStock, tyQty: true }); created += st.created; updated += st.updated;
    const bmap = await barcodeMap(env, fresh.filter(x => !String(x.sku || '').trim()).map(x => String(x.barcode || '').trim()));
    const ins = fresh.filter(x => x.barcode).map(x => { const r = resolveLine({ sku: x.sku, barcode: x.barcode }, bmap); return r ? env.DB.prepare(`INSERT OR IGNORE INTO listings(channel,ext,pkey,orig_pkey,factor,sku,barcode,name,image,ext_qty,passive,updated_at) VALUES('trendyol',?1,?2,?2,1,?3,?1,?4,?5,?6,?7,?8)`).bind(String(x.barcode), r.pkey, x.sku || '', x.name || '', x.image || '', x.stock, x.passive ? 1 : 0, iso()) : null; }).filter(Boolean);
    for (let j = 0; j < ins.length; j += 90) await env.DB.batch(ins.slice(j, j + 90));
  }
  const st = [];
  for (const x of known) { const e = lm.get(String(x.barcode));
    st.push(env.DB.prepare(`UPDATE listings SET sku=?2, name=?3, image=?4, ext_qty=COALESCE(?5, ext_qty), passive=?6, updated_at=?7 WHERE channel='trendyol' AND ext=?1`).bind(String(x.barcode), x.sku || '', x.name || '', x.image || '', x.stock, x.passive ? 1 : 0, iso()));
    if (e.factor === 1 && (x.price !== null || x.comm !== null)) st.push(env.DB.prepare('UPDATE products SET ty_price=COALESCE(?1,ty_price), ty_comm=COALESCE(?2,ty_comm), ty_vat=COALESCE(?3,ty_vat), image=CASE WHEN image=\'\' THEN ?5 ELSE image END WHERE key=?4').bind(x.price, x.comm, x.vat, e.pkey, x.image || ''));
  }
  // Ürün pasif: bağlı bütün Trendyol ilanları pasifse (biri satıştaysa ürün aktif)
  const keys = [...new Set([...known.map(x => lm.get(String(x.barcode)).pkey), ...fresh.map(x => skuKey(x.sku || x.barcode))])];
  for (let j = 0; j < keys.length; j += 80) { const part = keys.slice(j, j + 80);
    st.push(env.DB.prepare(`UPDATE products SET ty_passive = CASE WHEN EXISTS(SELECT 1 FROM listings l WHERE l.pkey=products.key AND l.channel='trendyol' AND COALESCE(l.passive,0)=0) THEN 0 ELSE 1 END WHERE key IN (${part.map((_, i) => '?' + (i + 1)).join(',')}) AND EXISTS(SELECT 1 FROM listings l WHERE l.pkey=products.key AND l.channel='trendyol')`).bind(...part)); }
  for (let j = 0; j < st.length; j += 90) await env.DB.batch(st.slice(j, j + 90));
  await env.DB.batch([followMergedStmt(env), followNameStmt(env, 'trendyol'), REV(env)]);
  return { created, updated };
}
async function syncTrendyolProducts(env, maxPages = 4) {
  const sid = env.TRENDYOL_SELLER_ID;
  const s = await getSettings(env, ['ty_prod_page', 'ty_prod_done', 'ty_prod_initial']);
  const done = s.ty_prod_done ? Date.parse(s.ty_prod_done) : 0;
  let page = Number(s.ty_prod_page) || 0;
  if (page === 0 && done && Date.now() - done < 6 * 3600000) return null;
  const useStock = s.ty_prod_initial !== '0';
  let total = 0, stats = { created: 0, updated: 0 };
  for (let i = 0; i < maxPages; i++) {
    const r = await ty(env, `product/sellers/${sid}/products/approved`, { page, size: 100 });
    const items = [];
    for (const c of (r.content || [])) {
      const img = (c.images && c.images[0] && c.images[0].url) || '';
      for (const v of (c.variants || [])) {
        const attrs = (v.attributes || []).map(a => a.attributeValue).filter(Boolean).join(' / ');
        items.push({ passive: v.archived === true || v.blacklisted === true, sku: v.stockCode || '', barcode: v.barcode || '', name: (c.title || '') + (attrs && (c.variants || []).length > 1 ? ' · ' + attrs : ''), image: img, stock: v.stock && Number.isFinite(v.stock.quantity) ? v.stock.quantity : null, price: v.price && Number.isFinite(Number(v.price.salePrice)) ? Number(v.price.salePrice) : null, comm: Number.isFinite(Number(v.commission)) ? Number(v.commission) : null, vat: Number.isFinite(Number(v.vatRate)) ? Number(v.vatRate) : null });
      }
    }
    if (items.length) { const st = await syncTyListings(env, items, useStock); stats.created += st.created; stats.updated += st.updated; }
    try { await storeProductInfo(env, r.content || []); } catch (e) {}
    total += items.length;
    const pages = r.totalPages || 0;
    if (!r.content || !r.content.length || page + 1 >= pages) { page = 0; await env.DB.batch([setStmt(env, 'ty_prod_page', 0), setStmt(env, 'ty_prod_done', iso())]); return { variants: total, ...stats, finished: true }; }
    page++;
    await setSetting(env, 'ty_prod_page', page);
  }
  return { variants: total, ...stats, finished: false };
}
/* Ortak stok → Trendyol. Yalnızca değişen ürünler gönderilir (aynı istek 15 dk tekrarlanamaz). */
// Her Trendyol ilanına bağlı ürünün stoğu gider; paket ilanında stok / paket adedi (ör. 7 adet stok, 2'li ilan → 3)
const TY_PUSH_SQL = `SELECT l.ext barcode, t.q FROM listings l JOIN (SELECT l2.ext e, MIN(CASE WHEN COALESCE(p.mto,0)=1 THEN MAX(${SET_QTY_SQL('p')} / MAX(COALESCE(l2.factor,1),1), ${MTO_QTY}) ELSE MAX(${SET_QTY_SQL('p')} / MAX(COALESCE(l2.factor,1),1), 0) END, 20000) q FROM listings l2 JOIN products p ON p.key=l2.pkey WHERE l2.channel='trendyol') t ON t.e=l.ext WHERE l.channel='trendyol' AND COALESCE(l.passive,0)=0 AND (l.ext_qty IS NULL OR (l.ext_qty <> t.q AND l.ext_qty <> -(t.q+2))) LIMIT 1000`;
async function pushTrendyolStock(env) {
  if ((await getSetting(env, 'ty_push')) === '0') return null;
  const { results } = await env.DB.prepare(TY_PUSH_SQL).all();
  if (!results.length) return { sent: 0 };
  const items = results.map(r => ({ barcode: r.barcode, quantity: Math.min(Math.max(Number(r.q) || 0, 0), 20000) }));
  const url = `${TY_BASE}inventory/sellers/${env.TRENDYOL_SELLER_ID}/products/price-and-inventory`;
  const res = await fetch(url, { method: 'POST', headers: { ...tyHeaders(env), 'Content-Type': 'application/json' }, body: JSON.stringify({ items }) });
  const text = await res.text();
  if (!res.ok) {
    await setSetting(env, 'ty_push_err', iso() + ' · Trendyol stok güncellemesi reddedildi (' + res.status + '): ' + text.slice(0, 200));
    return { sent: 0, error: res.status };
  }
  let batchId = ''; try { batchId = JSON.parse(text).batchRequestId || ''; } catch (e) {}
  const now = iso(); const st = results.map((r, i) => env.DB.prepare(`UPDATE listings SET ext_qty=?1 WHERE channel='trendyol' AND ext=?2`).bind(items[i].quantity, r.barcode));
  st.push(setStmt(env, 'ty_push_at', now), setStmt(env, 'ty_push_count', items.length), setStmt(env, 'ty_push_batch', batchId + '|' + Date.now()), setStmt(env, 'ty_push_err', ''), REV(env));
  for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
  return { sent: items.length, batchId };
}
async function checkTrendyolPushBatch(env) {
  const v = await getSetting(env, 'ty_push_batch'); if (!v) return null;
  const [id, at] = v.split('|'); if (!id || Date.now() - Number(at) < 20000 || Date.now() - Number(at) > 3.5 * 3600000) return null;
  const r = await ty(env, `product/sellers/${env.TRENDYOL_SELLER_ID}/products/batch-requests/${id}`, {});
  const failed = (r.items || []).filter(x => x.status && x.status !== 'SUCCESS');
  const msg = failed.length ? `${failed.length} ürün güncellenemedi: ` + failed.slice(0, 3).map(x => `${(x.requestItem && x.requestItem.barcode) || '?'} (${(x.failureReasons || []).join(', ').slice(0, 80)})`).join('; ') : '';
  if (failed.length) await env.DB.batch(failed.map(x => env.DB.prepare(`UPDATE listings SET ext_qty=-(ext_qty+2) WHERE channel='trendyol' AND ext=?1 AND ext_qty>=0`).bind((x.requestItem && x.requestItem.barcode) || '')));
  await env.DB.batch([setStmt(env, 'ty_push_fail', msg), setStmt(env, 'ty_push_batch', '')]);
  return { failed: failed.length };
}
// Kayıp/hasarlı kargo tazmini: Trendyol satıcıya öder (gelir). Ceza faturalarındaki "tazmin bedelidir" ifadesi bunu tetiklemez.
function isCompensation(t) { const s = String(t || '').toLocaleLowerCase('tr-TR'); return /tazmin/.test(s) && !/yanlış|eksik|kusur|hasarlı ürün|ayıplı|tedarik|ceza/.test(s); }
const ESTIMATED_PEN_RE = /yanlış ürün|eksik ürün|kusurlu|hasarlı|ayıplı|tedarik/;
const AUTO_ACC_NOTE = 'Trendyol otomatik onayladı; ürün depoya ulaşınca stoğa eklemek için onayla';
// Eksik gönderim: ürün hiç kargoya çıkmadı, depoda duruyor; iade kabul edilince stoğa eklenir, 'müşteride kaldı' sayılmaz, dönüş kargosu ve ürün zararı yok
const MISSING_RE = /eksik ürün|eksik gönderil|ürün eksik|eksik geldi|ürün gelmedi|paketten çıkmadı|pakette yok/;
const isMissing = (...t) => MISSING_RE.test(t.filter(Boolean).join(' ').toLocaleLowerCase('tr-TR'));
// Kusurlu iade: kabul edilince stoğa eklenmez, "Kusurlu iadeler" panelinde sağlam/kırık kontrolüne düşer
const INSPECT_RE = /kusurlu|hasarl[ıi]|defolu|ay[ıi]pl[ıi]|bozuk|k[ıi]r[ıi]k|[çc]al[ıi][şs]m[ıi]yor|çizik|yırtık|eksik parça|parça eksik/;
const needsInspect = (...t) => INSPECT_RE.test(t.filter(Boolean).join(' ').toLocaleLowerCase('tr-TR'));
function retStock(env, id, key, qty, defect, m) {
  defect = false; // iadeler sebep ne olursa olsun stoğa girer; kusurlu ürün 'Kusurlu ürün düş' panelinden düşülür
  if (defect) return [env.DB.prepare(`UPDATE returns SET inspect='pending', insp_ok=NULL, insp_at=NULL WHERE id=?1`).bind(id)];
  return changeQty(env, key, qty, m);
}
// Kusurlu ürün iadesi hakkı kapsamındaki sebepler (müşteri memnuniyet kuponu satıcıya yansıtılır)
const DEFECT_RE = /yanlış ürün|eksik ürün|eksik gönderil|parça|aksesuar|kusurlu|hasarlı|defolu|ayıplı|bozuk|kırık|çalışmıyor/;
// Sözleşme 9.2.5 / 9.2.2 cezai şart tablosu (27.07.2026)
const PENALTY_TABLE = [[200, 50], [350, 100], [600, 120], [1000, 180], [3000, 300], [10000, 600], [Infinity, 1200]];
const penaltyFor = (amount) => (PENALTY_TABLE.find(([lim]) => amount < lim) || [0, 0])[1];
// Başarısız teslimat ek bedeli: gönderi ücretinin yüzdesi (Kargo Fiyatları Tablosu, 10.08.2026)
function failPct(carrier) { const c = String(carrier || '').toLocaleLowerCase('tr-TR').trim(); if (!c || /^[*\s.-]+$/.test(c) || /trendyol|express|tex/.test(c)) return 0; /* adı gizli (***) ya da boş: Trendyol Express sayılır */ if (/ptt/.test(c)) return 0.3; if (/sürat|surat/.test(c)) return 0.25; if (/borusan|ceva|horoz/.test(c)) return 1; return 0.5; }
const UNDELIVERED_RE = /teslim\s*edile?me|ula[sş][ıi]lam|bulunamad|undeliver/;
const FIN_TYPES = 'Sale,Return,Discount,DiscountCancel,Coupon,CouponCancel,ManualRefund,ManualRefundCancel';
async function syncTrendyolFinance(env, force, deadline) {
  const s = await getSettings(env, ['fin_at', 'cargo_inv_done', 'desi_learned', 'inv_detail_tried']);
  if (!force && s.fin_at && Date.now() - Date.parse(s.fin_at) < 6 * 3600000) return null;
  const sid = env.TRENDYOL_SELLER_ID, end = Date.now(), start = end - 15 * 86400000 + 60000;
  const agg = new Map(); const get = (no) => { let a = agg.get(no); if (!a) { a = { revenue: 0, commission: 0, net: 0, cargo: null, retCargo: null, service: null, sale: false }; agg.set(no, a); } return a; };
  let rows = 0; const stat = { at: iso(), types: {}, errors: [], cargoInvoices: 0, cargoItems: 0, retItems: 0 };
  // Trendyol: transactionType tekil; her istekte yalnızca bir tür
  for (const type of FIN_TYPES.split(',')) {
  let typeRows = 0;
  try {
  for (let page = 0; page < 20; page++) {
    const r = await ty(env, `finance/che/sellers/${sid}/settlements`, { transactionType: type, startDate: start, endDate: end, page, size: 1000, supplierId: sid });
    for (const x of (r.content || [])) { typeRows++;
      if (!x.orderNumber) continue; rows++;
      const a = get(String(x.orderNumber)); const credit = Number(x.credit) || 0, debt = Number(x.debt) || 0;
      // Trendyol yanıtta türü Türkçe yazıyor ("Satış", "İade"…); türü istekte gönderdiğimiz değerden alıyoruz
      a.revenue += credit - debt; if (type === 'Sale') a.sale = true;
      const ca = Math.abs(Number(x.commissionAmount) || 0);
      if (type === 'Sale' || type === 'DiscountCancel' || type === 'CouponCancel') a.commission += ca; else a.commission -= ca;
      a.net += Number(x.sellerRevenue) || 0;
    }
    if (page + 1 >= (r.totalPages || 0)) break;
  }
  } catch (e) { if (type === 'Sale') throw e; stat.errors.push(type + ': ' + String(e.message || e).slice(0, 80)); }
  stat.types[type] = typeRows;
  }
  const aggStmts = (now) => { const st = [];
  for (const [no, a] of agg) st.push(env.DB.prepare(`INSERT INTO order_fin(order_no,revenue,commission,net,cargo,service,updated_at,ret_cargo) VALUES(?1,?2,?3,?4,?5,?6,?7,?9)
    ON CONFLICT(order_no) DO UPDATE SET revenue=CASE WHEN ?8 THEN excluded.revenue ELSE order_fin.revenue END, commission=CASE WHEN ?8 THEN excluded.commission ELSE order_fin.commission END, net=CASE WHEN ?8 THEN excluded.net ELSE order_fin.net END,
      cargo=CASE WHEN excluded.cargo IS NULL THEN order_fin.cargo ELSE COALESCE(order_fin.cargo,0)+excluded.cargo END,
      ret_cargo=CASE WHEN excluded.ret_cargo IS NULL THEN order_fin.ret_cargo ELSE COALESCE(order_fin.ret_cargo,0)+excluded.ret_cargo END,
      service=COALESCE(excluded.service, order_fin.service), updated_at=excluded.updated_at`)
    .bind(no, a.sale ? Math.round(a.revenue * 100) / 100 : null, a.sale ? Math.round(a.commission * 100) / 100 : null, a.sale ? Math.round(a.net * 100) / 100 : null, a.cargo === null ? null : Math.round(a.cargo * 100) / 100, a.service, now, a.sale ? 1 : 0, a.retCargo === null ? null : Math.round(a.retCargo * 100) / 100));
    return st; };
  // Satış/komisyon gerçek değerleri hemen kaydedilir; sonraki adımlar (hizmet bedeli, kargo faturaları) hata verse de kaybolmaz
  { const w = aggStmts(iso()); for (let i = 0; i < w.length; i += 90) await env.DB.batch(w.slice(i, i + 90)); stat.early = w.length; }
  // Paket numarasından sipariş numarasına (Trendyol bazı kayıtlarda yalnızca shipmentPackageId verir)
  // Satır başına sorgu yerine sayfa başına tek toplu sorgu (çalışma başına veritabanı sorgu sınırı aşılmasın)
  const pkgMap = new Map();
  const prefetch = async (list) => { const ids = [...new Set(list.filter(x => !x.orderNumber && x.shipmentPackageId).map(x => String(x.shipmentPackageId)).filter(id => !pkgMap.has(id)))]; if (!ids.length) return; for (const id of ids) pkgMap.set(id, null); for (const r of await selectIn(env, 'SELECT pkg_id, order_no FROM audit_pkg', 'pkg_id', ids)) pkgMap.set(String(r.pkg_id), r.order_no); };
  const orderOf = async (x) => x.orderNumber ? String(x.orderNumber) : (x.shipmentPackageId ? pkgMap.get(String(x.shipmentPackageId)) || null : null);
  // Platform hizmet bedeli kayıtları ayrı filtreyle (transactionSubType=PlatformServiceFee) okunur; siparişe bağlanabilenler gerçek tutar olarak yazılır
  stat.svcRows = 0; stat.svcLinked = 0;
  try {
    const svc = new Map();
    for (let page = 0; page < 20; page++) {
      const r = await ty(env, `finance/che/sellers/${sid}/otherfinancials`, { transactionType: 'DeductionInvoices', transactionSubType: 'PlatformServiceFee', startDate: start, endDate: end, page, size: 500, supplierId: sid });
      await prefetch(r.content || []);
      for (const x of (r.content || [])) { stat.svcRows++; const no = await orderOf(x); if (!no) continue; stat.svcLinked++; svc.set(no, (svc.get(no) || 0) + Math.abs(Number(x.debt) || Number(x.credit) || 0)); }
      if (page + 1 >= (r.totalPages || 0)) break;
    }
    for (const [no, v] of svc) { if (!(v > 0)) continue; const a = get(no); a.service = Math.round(v * 100) / 100; }
  } catch (e) { stat.errors.push('Hizmet bedeli: ' + String(e.message || e).slice(0, 120)); }
  // E-ticaret stopajı (Trendyol 'Stoppage' kayıtları; iptalleri alacak olarak gelir): kayıt bazında saklanır, siparişe bağlanabilen gerçek stopaj olur
  stat.stopRows = 0; stat.stopLinked = 0; stat.stopTL = 0;
  try { const ws = [];
    for (let page = 0; page < 20; page++) {
      const r = await ty(env, `finance/che/sellers/${sid}/otherfinancials`, { transactionType: 'Stoppage', startDate: start, endDate: end, page, size: 500, supplierId: sid });
      await prefetch(r.content || []);
      for (const x of (r.content || [])) { stat.stopRows++; const no = await orderOf(x); if (no) stat.stopLinked++; const amt = Math.round(((Number(x.debt) || 0) - (Number(x.credit) || 0)) * 100) / 100; stat.stopTL = Math.round((stat.stopTL + amt) * 100) / 100;
        ws.push(env.DB.prepare('INSERT INTO fin_stop(id, order_no, amount, date) VALUES(?1,?2,?3,?4) ON CONFLICT(id) DO UPDATE SET order_no=excluded.order_no, amount=excluded.amount').bind(String(x.id || (no + '|' + x.transactionDate + '|' + amt)).slice(0, 120), no, amt, x.transactionDate ? iso(Number(x.transactionDate)) : iso())); }
      if (page + 1 >= (r.totalPages || 0)) break;
    }
    for (let i = 0; i < ws.length; i += 90) await env.DB.batch(ws.slice(i, i + 90));
  } catch (e) { stat.errors.push('Stopaj: ' + String(e.message || e).slice(0, 120)); }
  // Kargo ve diğer kesinti faturaları
  const done = new Set(JSON.parse(s.cargo_inv_done || '[]')); let cargoInv = 0; const misc = [];
  const fees0 = await loadFees(env); const learned = {}; let partial = false;
  // Her kargo faturası okunur okunmaz tek atomik yazımla kaydedilir; süre biterse kalan faturalar bir sonraki turda okunur
  const flushCargo = async (invId) => {
    const ws = [];
    for (const [no, a] of agg) if (a.cargo !== null || a.retCargo !== null) {
      ws.push(env.DB.prepare(`INSERT INTO order_fin(order_no,cargo,ret_cargo,updated_at,ret_desi) VALUES(?1,?2,?3,?4,?5) ON CONFLICT(order_no) DO UPDATE SET
        cargo=CASE WHEN excluded.cargo IS NULL THEN order_fin.cargo ELSE COALESCE(order_fin.cargo,0)+excluded.cargo END,
        ret_cargo=CASE WHEN excluded.ret_cargo IS NULL THEN order_fin.ret_cargo ELSE COALESCE(order_fin.ret_cargo,0)+excluded.ret_cargo END,
        ret_desi=COALESCE(excluded.ret_desi, order_fin.ret_desi), updated_at=excluded.updated_at`)
        .bind(no, a.cargo === null ? null : Math.round(a.cargo * 100) / 100, a.retCargo === null ? null : Math.round(a.retCargo * 100) / 100, iso(), a.retDesi ? Math.round(a.retDesi * 100) / 100 : null));
      a.cargo = null; a.retCargo = null; a.retDesi = null;
    }
    done.add(invId); ws.push(setStmt(env, 'cargo_inv_done', JSON.stringify([...done].slice(-300))));
    await env.DB.batch(ws);
  };
  // Hizmet bedeli / ceza faturalarının sipariş satırları: kargo faturasıyla aynı uç nokta deneniyor (Trendyol belgelemiyor).
  // Satır gelirse sipariş bazında gerçek tutar yazılır; gelmezse fatura toplu kesinti olarak kalır. Her fatura bir kez denenir.
  const detTried = new Set(JSON.parse(s.inv_detail_tried || '[]')); const svcDet = new Map(); const detDel = [];
  stat.detail = { tried: 0, ok: 0, lines: 0 };
  const tryInvoiceDetail = async (x, t) => {
    const id = String(x.id); detTried.add(id); stat.detail.tried++;
    const lines = [];
    try {
      for (let p2 = 0; p2 < 10; p2++) {
        const it = await ty(env, `finance/che/sellers/${sid}/cargo-invoice/${encodeURIComponent(id)}/items`, { page: p2, size: 500 });
        for (const c of (it.content || [])) if (c.orderNumber && Number(c.amount)) lines.push({ no: String(c.orderNumber), amt: Math.abs(Number(c.amount)) });
        if (p2 + 1 >= (it.totalPages || 0)) break;
      }
    } catch (e) { stat.detail.err = String(e.message || e).slice(0, 90); return false; }
    if (!lines.length) return false;
    stat.detail.ok++; stat.detail.lines += lines.length;
    if (/platform hizmet|hizmet bedeli/i.test(t)) { for (const l of lines) svcDet.set(l.no, (svcDet.get(l.no) || 0) + l.amt); }
    else {
      const by = new Map(); for (const l of lines) by.set(l.no, (by.get(l.no) || 0) + l.amt);
      for (const [no, amt] of by) misc.push({ id: (id + '|' + no).slice(0, 120), no, date: x.transactionDate ? iso(Number(x.transactionDate)) : iso(), type: String(x.transactionType || 'Kesinti').slice(0, 80), amt: Math.round(amt * 100) / 100, descr: String(x.description || '').slice(0, 160) });
      detDel.push(id); // aynı faturanın toplu kaydı silinir (çift sayılmasın)
    }
    return true;
  };
  try {
    outer: for (let page = 0; page < 5; page++) {
      const r = await ty(env, `finance/che/sellers/${sid}/otherfinancials`, { transactionType: 'DeductionInvoices', startDate: start, endDate: end, page, size: 500, supplierId: sid });
      await prefetch(r.content || []);
      for (const x of (r.content || [])) {
        const t = String(x.transactionType || '') + ' ' + String(x.description || '');
        { const k = String(x.transactionType || '?').slice(0, 30); stat.ded = stat.ded || {}; stat.ded[k] = (stat.ded[k] || 0) + 1; }
        if (/kargo/i.test(t) && x.id && !done.has(String(x.id))) {
          if (deadline && Date.now() > deadline) { partial = true; break outer; }
          const invS = { id: String(x.id).slice(0, 40), date: x.transactionDate ? iso(Number(x.transactionDate)).slice(0, 10) : null, debt: Math.round((Number(x.debt) || 0) * 100) / 100, items: 0, sum: 0, nos: [] };
          (stat.invs = stat.invs || []).push(invS);
          for (let p2 = 0; p2 < 20; p2++) {
            const it = await ty(env, `finance/che/sellers/${sid}/cargo-invoice/${encodeURIComponent(x.id)}/items`, { page: p2, size: 500 });
            for (const c of (it.content || [])) {
              const isRet = String(c.shipmentPackageType || '').toLocaleLowerCase('tr-TR').includes('iade');
              stat.cargoItems++; if (isRet) stat.retItems++;
              invS.items++; invS.sum += Number(c.amount) || 0; if (c.orderNumber) invS.nos.push(String(c.orderNumber));
              if (c.orderNumber) { const a = get(String(c.orderNumber)); if (isRet) { a.retCargo = (a.retCargo || 0) + (Number(c.amount) || 0); if (Number(c.desi) > 0) a.retDesi = Math.max(a.retDesi || 0, Number(c.desi)); } else a.cargo = (a.cargo || 0) + (Number(c.amount) || 0); }
              const d = Math.ceil(Number(c.desi) || 0), amt = Number(c.amount) || 0;
              if (d > 0 && amt > 0 && !isRet) { (learned[d] = learned[d] || []).push(amt); }
            }
            if (p2 + 1 >= (it.totalPages || 0)) break;
          }
          await flushCargo(String(x.id)); cargoInv++;
        } else if ((/platform hizmet|hizmet bedeli/i.test(t) || /kusurlu|yanl[ıi]ş|eksik|tedarik|ceza/i.test(t)) && x.id && !detTried.has(String(x.id)) && !(deadline && Date.now() > deadline - 5000) && await tryInvoiceDetail(x, t)) {
          /* fatura satırları siparişlere dağıtıldı */
        } else if (/platform hizmet|hizmet bedeli/i.test(t)) { /* yukarıda ayrı okunur */ }
        else if (!/kargo|platform|hizmet bedeli|komisyon/i.test(t)) {
          const amt = Math.round(((Math.abs(Number(x.debt) || 0)) - (Math.abs(Number(x.credit) || 0))) * 100) / 100;
          const comp = isCompensation(t); const amtS = comp ? -Math.abs(amt) : amt;
          const mno = await orderOf(x); if (mno) stat.miscLinked = (stat.miscLinked || 0) + 1;
          if (amt) misc.push({ id: String(x.id || (t + '|' + x.transactionDate + '|' + amt)).slice(0, 120), no: mno, date: x.transactionDate ? iso(Number(x.transactionDate)) : iso(), type: String(x.transactionType || x.description || 'Diğer kesinti').slice(0, 80), amt: amtS, descr: String(x.description || '').slice(0, 160) });
        }
      }
      if (page + 1 >= (r.totalPages || 0)) break;
    }
  } catch (e) { stat.errors.push('Kargo faturaları: ' + String(e.message || e).slice(0, 150)); await setSetting(env, 'fin_err', iso() + ' · Kargo faturaları okunamadı: ' + String(e.message || e).slice(0, 200)); }
  for (const [no, v] of svcDet) { const a = get(no); a.service = Math.round(((a.service || 0) + v) * 100) / 100; }
  if (detDel.length) await env.DB.batch(detDel.map(id => env.DB.prepare('DELETE FROM fin_misc WHERE id=?1').bind(id)));
  await setSetting(env, 'inv_detail_tried', JSON.stringify([...detTried].slice(-400)));
  // Teşhis: her kargo faturası için satır sayısı, toplam, sipariş numarası aralığı ve bizim siparişlerle eşleşme
  if (stat.invs && stat.invs.length) {
    const all = [...new Set(stat.invs.flatMap(v => v.nos))];
    const m = new Map((await selectIn(env, 'SELECT order_no, date FROM orders', 'order_no', all)).map(x => [x.order_no, x.date]));
    const invs = stat.invs.map(v => { const ns = [...new Set(v.nos)].sort(); const md = ns.filter(n => m.has(n)).map(n => m.get(n)).sort();
      return { id: v.id, date: v.date, debt: v.debt, items: v.items, sum: Math.round(v.sum * 100) / 100, nos: ns.length, matched: md.length, lo: ns[0] || null, hi: ns[ns.length - 1] || null, from: md[0] || null, to: md[md.length - 1] || null }; });
    stat.cargoCheck = { at: iso(), inv: cargoInv, items: stat.cargoItems, ret: stat.retItems, nos: all.length, matched: invs.reduce((a, v) => a + v.matched, 0), invs };
    await setSetting(env, 'fin_cargo_check', JSON.stringify(stat.cargoCheck));
  }
  delete stat.invs;
  stat.cargoInvoices = cargoInv; stat.cargoDone = done.size; stat.orders = agg.size; stat.misc = misc.length; stat.partial = partial;
  const now = iso(); const st = aggStmts(now);
  // Barem ücretlerine (46,49 / 84,49) eşit olmayan faturalar desiye göre ücretlenmiştir → desi tablosunu öğren
  const prev = (() => { try { return JSON.parse((s.desi_learned) || '{}'); } catch (e) { return {}; } })();
  for (const [d, arr] of Object.entries(learned)) {
    const desiPriced = arr.filter(a => Math.abs(a - fees0.cargoT1) > 0.02 && Math.abs(a - fees0.cargoT2) > 0.02);
    if (!desiPriced.length) continue;
    const all = [...desiPriced, ...((prev[d] && prev[d].s) || [])].slice(0, 40).sort((a, b) => a - b);
    prev[d] = { s: all, price: all[Math.floor(all.length / 2)], at: now };
  }
  st.push(setStmt(env, 'desi_learned', JSON.stringify(prev)));
  for (const m of misc) st.push(env.DB.prepare(`INSERT INTO fin_misc(id,order_no,date,type,amount,descr) VALUES(?1,?2,?3,?4,?5,?6)
    ON CONFLICT(id) DO UPDATE SET order_no=excluded.order_no, date=excluded.date, type=excluded.type, amount=excluded.amount, descr=excluded.descr
    WHERE fin_misc.amount IS NOT excluded.amount OR fin_misc.type IS NOT excluded.type OR fin_misc.order_no IS NOT excluded.order_no`).bind(m.id, m.no, m.date, m.type, m.amt, m.descr));
  st.push(setStmt(env, 'fin_stat', JSON.stringify(stat)), REV(env));
  if (!partial) st.push(setStmt(env, 'fin_at', now));
  for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
  return { orders: agg.size, rows, cargoInvoices: cargoInv, stat };
}
let SELF_ORIGIN = null;
async function tryLock(env, ms) {
  const now = Date.now();
  const r = await env.DB.prepare(`UPDATE settings SET v=?1 WHERE k='lock_sync' AND CAST(v AS INTEGER) < ?2`).bind(String(now + ms), now).run();
  return r.meta && r.meta.changes === 1;
}
async function unlock(env) { await env.DB.prepare(`UPDATE settings SET v='0' WHERE k='lock_sync'`).run(); }
function tyConfigured(env) { return !!(env.TRENDYOL_SELLER_ID && env.TRENDYOL_API_KEY && env.TRENDYOL_API_SECRET); }
// Bir çalışmada veritabanına en fazla ~1000 sorgu atılabilir (Cloudflare D1). Sayaç ile her işten önce kalan bütçe kontrol edilir.
const Q_LIMIT = 880;
function countingDB(db, counter) {
  const m = (res) => { const a = Array.isArray(res) ? res : [res]; for (const x of a) if (x && x.meta) { counter.w = (counter.w || 0) + (x.meta.rows_written || 0); counter.r = (counter.r || 0) + (x.meta.rows_read || 0); } return res; };
  const wrap = (st) => ({ __raw: st, bind: (...a) => wrap(st.bind(...a)), first: (...a) => { counter.n++; return st.first(...a); }, all: () => { counter.n++; return st.all().then(m); }, run: () => { counter.n++; return st.run().then(m); }, raw: (...a) => { counter.n++; return st.raw(...a); } });
  return { prepare: (sql) => wrap(db.prepare(sql)), batch: (list) => { counter.n += list.length; return db.batch(list.map(x => (x && x.__raw) || x)).then(m); }, exec: (q) => { counter.n++; return db.exec(q); } };
}
const qLeft = (env) => env.__q ? Q_LIMIT - env.__q.n : Infinity;
async function heavySteps(env, budget, result, step, left, t) {
  {
    // Ağır işler seyrek çalışır; veritabanını sürekli meşgul edip ekranları yavaşlatmasın
    const due = await getSettings(env, ['run_prod_at', 'run_fin_at', 'run_bf_at', 'run_qna_at', 'run_sr_at', 'run_tys_at']); const now = Date.now();
    const lvl = (GUARD_CACHE && GUARD_CACHE.v && GUARD_CACHE.v.level) || 0, mult = lvl >= 2 ? 6 : lvl === 1 ? 3 : 1;
    const isDue = (k, ms) => now - (Number(due[k]) || 0) >= ms * mult;
    const ok = (need) => qLeft(env) > need;
    // Sıra önemli: seyrek ama kritik işler (kesintiler = gerçek kâr, ürün listesi) önce; sık ve küçük işler kalan sürede
    if (left() > 28000 && ok(350) && isDue('run_fin_at', 5 * 60000)) { await setSetting(env, 'run_fin_at', String(now)); await step('finance', () => syncTrendyolFinance(env, false, Math.min(budget ? budget - 15000 : Infinity, Date.now() + 20000)), 'fin_err'); if (result.finance && !result.steps.financeErr) await setSetting(env, 'fin_err', ''); }
    if (left() > 20000 && ok(350) && isDue('run_prod_at', 5 * 60000)) { await setSetting(env, 'run_prod_at', String(now)); await step('products', () => syncTrendyolProducts(env, 1)); }
    if (left() > 15000 && ok(300) && isDue('run_bf_at', 3 * 60000)) { await setSetting(env, 'run_bf_at', String(now)); await step('backfill', () => backfillTrendyolOrders(env), 'fin_err'); }
    if (left() > 8000 && ok(40)) await step('hook', () => ensureTyWebhook(env, false));
    if (left() > 8000 && ok(40)) await step('shPush', async () => { try { return await pushShopifyStock(env); } catch (e) { await setSetting(env, 'sh_push_err', iso() + ' · ' + String(e.message || e).slice(0, 200)); throw e; } });
    // Shopify: bildirim kaçarsa diye 2 dakikada bir kontrol
    if (left() > 10000 && ok(120)) { const sd = await getSettings(env, ['run_sh_at', 'sh_cid']); if ((sd.sh_cid || env.SHOPIFY_CLIENT_ID) && now - (Number(sd.run_sh_at) || 0) >= 2 * 60000 * mult) { await setSetting(env, 'run_sh_at', String(now)); await step('shopify', async () => { try { const r = await syncShopifyOrders(env); if (left() > 15000) { try { await shPayBackfill(env, 3); } catch (e) { await setSetting(env, 'sh_pay_err', iso() + ' · ' + String(e.message || e).slice(0, 200)); } } try { const pa2 = Number(await getSetting(env, 'run_pt_at')) || 0; if (now - pa2 > 3 * 3600000 && left() > 15000) { await setSetting(env, 'run_pt_at', String(now)); await ptSync(env, 4); } } catch (e) { await setSetting(env, 'pt_err', iso() + ' · ' + String(e.message || e).slice(0, 200)); } const pa = await getSetting(env, 'run_shp_at'); if (now - (Number(pa) || 0) >= 5 * 60000 * mult && left() > 20000) { await setSetting(env, 'run_shp_at', String(now)); try { await syncShopifyProducts(env); } catch (e) {} } try { await ensureShopifyHooks(env, false); } catch (e) { await setSetting(env, 'sh_hook_err', iso() + ' · ' + String(e.message || e).slice(0, 200)); } return r; } catch (e) { await setSetting(env, 'sh_err', iso() + ' · ' + String(e.message || e).slice(0, 200)); throw e; } }); } }
    // Sürat: şube okuttuysa takip numarası alınıp Shopify'a işlenir (müşteriye bildirim) — 30 dakikada bir
    /* Sürat takibi ayrı çalışır (srTrackCron): ağır işler sırasını ve bütçesini beklemez */
    if (left() > 8000 && ok(50)) await step('pushCheck', () => checkTrendyolPushBatch(env), 'ty_push_err');
    if (left() > 8000 && ok(150)) await step('claimsCheck', () => reconcileTrendyolClaims(env, Date.now() + Math.min(15000, left() - 5000)));
    if (left() > 8000 && ok(100)) await step('retDesi', () => backfillReturnDesi(env));
  }
  result.ms = Date.now() - t;
  return result;
}
async function pollOnce(env, full, budget, mode) {
  const t = Date.now(); const result = { steps: {} };
  const left = () => (budget || Infinity) - Date.now();
  // Her adım ayrı ölçülür ve ayrı hata yakalar: biri takılırsa sipariş eşitlemesi durmaz
  const step = async (name, fn, errKey) => {
    const s0 = Date.now();
    try { result[name] = await fn(); }
    catch (e) { result.steps[name + 'Err'] = String(e.message || e).slice(0, 200); if (errKey) await setSetting(env, errKey, iso() + ' · ' + String(e.message || e).slice(0, 250)); }
    result.steps[name] = Date.now() - s0;
  };
  if (mode === 'heavy') return heavySteps(env, budget, result, step, left, t);
  try {
    // İlk kurulumda önce ürün listesi tamamen aktarılır; aksi halde siparişler stoğu olmayan ürünlerden düşer.
    if (!(await getSetting(env, 'ty_prod_done'))) {
      result.products = await syncTrendyolProducts(env, 6);
      if (result.products && result.products.finished && (await getSetting(env, 'started_at_auto')) !== '0') await setSetting(env, 'started_at', iso());
      if (!result.products || !result.products.finished) { await env.DB.batch([setStmt(env, 'ty_ok', iso()), setStmt(env, 'ty_err', '')]); return result; }
    }
    const s0 = Date.now();
    result.orders = await syncTrendyolOrders(env);
    result.steps.orders = Date.now() - s0;
    // Siparişler alındı: "son eşitleme" saati hemen güncellenir (ağır işler sonra)
    await env.DB.batch([setStmt(env, 'ty_ok', iso()), setStmt(env, 'ty_err', '')]);
  } catch (e) {
    await setSetting(env, 'ty_err', iso() + ' · ' + String(e.message || e).slice(0, 300));
    result.error = String(e.message || e);
    return result;
  }
  await step('recon', async () => {
    let add = (result.orders && result.orders.stats && result.orders.stats.recon) || [];
    if (!(await getSetting(env, 'mig_recon1'))) { try { await env.DB.prepare(`INSERT INTO settings(k,v) VALUES('mig_recon1','1')`).run(); add = add.concat(await queueSuspectOrders(env)); } catch (e) {} }
    return processReconQueue(env, add);
  });
  await step('push', () => pushTrendyolStock(env), 'ty_push_err');
  // İadeler ve sorular da siparişlerle birlikte sık kontrol edilir (iadeler her turda, sorular 30 sn'de bir)
  if (mode !== 'heavy' && qLeft(env) > 160) {
    await step('claims', () => syncTrendyolClaims(env));
    if ((env.__poll || 0) % 3 === 0) { await step('qna', async () => { const r = await syncTrendyolQna(env); try { const h = await getSetting(env, 'qna_hist_at'); if (!h || Date.now() - Date.parse(h) > ((await getSetting(env, 'qna_hist_done')) === '1' ? 3 * 3600000 : 60000)) r.hist = await syncQnaHistory(env); } catch (e) {} return r; }, 'qna_err'); if (result.qna && !result.steps.qnaErr && !env.__poll) await setSetting(env, 'qna_err', ''); }
  }
  if (full && mode !== 'light') await heavySteps(env, budget, result, step, left, t);
  result.ms = Date.now() - t;
  return result;
}
/* ---------- Maliyet koruması: aylık kullanım sayacı + otomatik tasarruf ----------
   Workers Paid (5 $) dahil kullanım: 10 milyon istek, 30 milyon ms işlemci, D1 50 milyon satır yazma, 25 milyar satır okuma.
   Kullanım ay sonuna göre öngörülür; dahil miktarı aşacak gibiyse uygulama kendini yavaşlatır, %95'te neredeyse durur. */
const INCLUDED = { req: 10e6, cpu: 30e6, wr: 50e6, rd: 25e9 };
const USE = { req: 0, wr: 0, rd: 0, at: Date.now() };
let GUARD_CACHE = null;
const monthKey = () => trDay(Date.now()).slice(0, 7);
async function flushUsage(env, extra) {
  const add = { req: USE.req + ((extra && extra.req) || 0), wr: USE.wr + ((extra && extra.wr) || 0), rd: USE.rd + ((extra && extra.rd) || 0) };
  USE.req = 0; USE.wr = 0; USE.rd = 0; USE.at = Date.now();
  const m = monthKey(), st = [env.DB.prepare(`INSERT OR IGNORE INTO settings(k,v) VALUES(?1,?2)`).bind(`u:${m}:since`, String(Date.now()))];
  for (const k of ['req', 'wr', 'rd']) { if (!add[k]) continue; const key = `u:${m}:${k}`; st.push(env.DB.prepare(`INSERT OR IGNORE INTO settings(k,v) VALUES(?1,'0')`).bind(key), env.DB.prepare(`UPDATE settings SET v=CAST(CAST(v AS INTEGER)+?2 AS TEXT) WHERE k=?1`).bind(key, Math.round(add[k]))); }
  if (st.length) await env.DB.batch(st);
}
// Cloudflare'in gerçek kullanım verisi (isteğe bağlı: CF_API_TOKEN + CF_ACCOUNT_ID gizli değişkenleri). Saatte bir.
async function fetchCfUsage(env) {
  if (!env.CF_API_TOKEN || !env.CF_ACCOUNT_ID) return null;
  const now = new Date(), m0 = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const q = `query($a:String!,$s:Time!,$e:Time!,$sd:Date!,$ed:Date!){viewer{accounts(filter:{accountTag:$a}){w:workersInvocationsAdaptive(limit:10000,filter:{datetime_geq:$s,datetime_leq:$e}){sum{requests cpuTimeUs}} d:d1AnalyticsAdaptiveGroups(limit:10000,filter:{date_geq:$sd,date_leq:$ed}){sum{rowsRead rowsWritten}}}}}`;
  const vars = { a: env.CF_ACCOUNT_ID, s: m0.toISOString(), e: now.toISOString(), sd: m0.toISOString().slice(0, 10), ed: now.toISOString().slice(0, 10) };
  const r = await fetch('https://api.cloudflare.com/client/v4/graphql', { method: 'POST', headers: { Authorization: 'Bearer ' + env.CF_API_TOKEN, 'content-type': 'application/json' }, body: JSON.stringify({ query: q, variables: vars }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || (j.errors && j.errors.length)) throw new Error(((j.errors && j.errors[0] && j.errors[0].message) || ('HTTP ' + r.status)).slice(0, 200));
  const acc = (((j.data || {}).viewer || {}).accounts || [])[0] || {};
  const sum = (arr, k) => (arr || []).reduce((a, x) => a + (Number((x.sum || {})[k]) || 0), 0);
  return { month: monthKey(), at: iso(), req: sum(acc.w, 'requests'), cpu: Math.round(sum(acc.w, 'cpuTimeUs') / 1000), rd: sum(acc.d, 'rowsRead'), wr: sum(acc.d, 'rowsWritten') };
}
// Kullanım durumu ve tasarruf seviyesi: 0 normal, 1 tasarruf (%60+ öngörü), 2 sıkı (%85+), 3 durdurma (%95 kullanıldı)
async function usageGuard(env, fresh) {
  if (!fresh && GUARD_CACHE && Date.now() - GUARD_CACHE.t < 60000) return GUARD_CACHE.v;
  const m = monthKey();
  const g = await getSettings(env, [`u:${m}:req`, `u:${m}:wr`, `u:${m}:rd`, `u:${m}:since`, 'cf_usage', 'cf_usage_err', 'usage_avg']);
  const now = new Date(Date.now() + TY_TZ); const dim = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
  const frac = Math.max(1 / 48, ((now.getUTCDate() - 1) + (now.getUTCHours() * 60 + now.getUTCMinutes()) / 1440) / dim);
  const est = { req: Number(g[`u:${m}:req`]) || 0, wr: Number(g[`u:${m}:wr`]) || 0, rd: Number(g[`u:${m}:rd`]) || 0, cpu: null };
  // Sayaç ayın ortasında başladıysa: başlangıçtan beri görülen hızla ayın başından bugüne tahmin (gerçek veri yoksa)
  const since = Number(g[`u:${m}:since`]) || 0, monthStart = Date.now() - frac * dim * 86400000;
  if (since > monthStart + 3600000 && Date.now() - since > 600000) { const k = (Date.now() - monthStart) / (Date.now() - since); for (const x of ['req', 'wr', 'rd']) est[x] = Math.round(est[x] * k); }
  let cf = null; try { cf = JSON.parse(g.cf_usage || 'null'); } catch (e) {}
  if (cf && cf.month !== m) cf = null;
  const used = { req: Math.max(est.req, cf ? cf.req : 0), wr: Math.max(est.wr, cf ? cf.wr : 0), rd: Math.max(est.rd, cf ? cf.rd : 0), cpu: cf ? cf.cpu : null };
  const metrics = {}; let level = 0; let ua = null; try { ua = JSON.parse(g.usage_avg || 'null'); } catch (e) {}
  for (const k of ['req', 'cpu', 'wr', 'rd']) {
    if (used[k] === null) { metrics[k] = { used: null, included: INCLUDED[k] }; continue; }
    // Okuma/yazma: ay ortalaması yerine son 60 çalışmanın gerçek hızıyla (×1,5 pay, kullanıcı istekleri için) tahmin — eski yoğun günler freni boşuna sıkmasın
    let proj = used[k] / frac, recent = false;
    if ((k === 'rd' || k === 'wr') && ua && ua.n >= 20 && Date.now() - Date.parse(ua.at || 0) < 15 * 60000) { const per = k === 'rd' ? ua.r : ua.w, left = (1 - frac) * dim * 1440; const pr = used[k] + per * left * 1.5; if (pr < proj) { proj = pr; recent = true; } }
    const pctUsed = used[k] / INCLUDED[k], pctProj = proj / INCLUDED[k];
    metrics[k] = { used: used[k], proj: Math.round(proj), included: INCLUDED[k], pctUsed, pctProj };
    // gerçek hızla tahmin: kota dolmayacaksa fren yok; dolacaksa kademeli; %95 kullanılınca yine en sıkı fren
    const lv = pctUsed >= 0.95 ? 3 : recent ? (pctProj >= 1 ? 2 : pctProj >= 0.95 ? 1 : 0) : pctProj >= 0.85 ? 2 : pctProj >= 0.6 ? 1 : 0; if (lv > level) level = lv;
  }
  const v = { month: m, level, metrics, cf: cf ? { at: cf.at } : null, cfErr: g.cf_usage_err || '', hasToken: !!(env.CF_API_TOKEN && env.CF_ACCOUNT_ID) };
  GUARD_CACHE = { t: Date.now(), v }; return v;
}
async function cronRun(env) {
  await init(env);
  if (!tyConfigured(env)) return;
  const t0 = Date.now();
  try { const dk = trDay(t0); if ((await getSetting(env, 'pen_age_day')) !== dk) await env.DB.batch([setStmt(env, 'pen_age_day', dk), env.DB.prepare('DELETE FROM daily_stats'), env.DB.prepare('DELETE FROM product_daily'), setStmt(env, 'home_cache', '')]); } catch (e) {} /* tahmini cezalar 15 günde düştüğü için günlük özetler her gün bir kez yenilenir */
  // Kesinti teşhisi: bir önceki turdan bu yana 2,5 dakikadan uzun geçtiyse kaydet
  try {
    const prev = Number(await getSetting(env, 'cron_at')) || 0;
    if (prev && t0 - prev > 150000) {
      const gaps = JSON.parse((await getSetting(env, 'cron_gaps')) || '[]');
      gaps.unshift({ from: iso(prev), to: iso(t0), min: Math.round((t0 - prev) / 60000) });
      await setSetting(env, 'cron_gaps', JSON.stringify(gaps.slice(0, 10)));
    }
  } catch (e) {}
  // Maliyet koruması: seviye 3'te yalnızca 5 dakikada bir, tek sipariş kontrolü
  const guard = await usageGuard(env, true);
  if (guard.level >= 3 && new Date().getUTCMinutes() % 5 !== 0) { await flushUsage(env, { req: 1 }); return; }
  if (!(await tryLock(env, 90000))) { await setSetting(env, 'cron_busy', iso()); return; }
  await setSetting(env, 'cron_at', String(t0));
  const diag = { at: iso(t0), polls: 0, slow: {}, errs: {} };
  try {
    // Tek çalışma, sorgu sayacıyla: önce siparişler (her 10 sn), ağır işler bütçe kalırsa; hiçbir iş sınırı aşamaz
    const counter = { n: 0 }; const envc = { ...env, DB: countingDB(env.DB, counter), __q: counter };
    const absorb = (r) => { for (const [k, v] of Object.entries((r && r.steps) || {})) { if (typeof v === 'number') { if (!(diag.slow[k] >= v)) diag.slow[k] = v; } else diag.errs[k] = v; } if (r && r.error) diag.errs.orders = r.error; };
    const POLLS = guard.level >= 2 ? 1 : guard.level === 1 ? 3 : 6, GAP = 60000 / POLLS;
    diag.level = guard.level;
    // Ağır işler (kesintiler, ürün listesi, iade kontrolü…) siparişlerle AYNI ANDA ayrı kolda çalışır; sipariş turlarını bekletmez
    let heavyP = null;
    // Bir sipariş kontrolünün gerçekte kaç sorgu kullandığı ölçülür; ağır işler kalan kontroller için hep yer bırakır
    const pc0 = Math.max(20, Math.min(300, Number(await getSetting(env, 'poll_cost')) || 60)); let pcSum = 0, pcN = 0;
    const per = () => Math.ceil(Math.max(pcN ? pcSum / pcN : 0, pc0) * 1.25) + 5;
    if (guard.level < 2 || new Date().getUTCMinutes() % 15 === 0) {
      const envh = { ...envc, __q: { get n() { return counter.n + Math.max(0, POLLS - diag.polls) * per(); } } };
      heavyP = sleep(1500).then(() => pollOnce(envh, true, t0 + 50000, 'heavy')).then(absorb).catch(e => { diag.errs.heavy = String(e.message || e).slice(0, 150); });
    }
    for (let i = 0; i < POLLS; i++) {
      const wait = t0 + i * GAP - Date.now();
      if (wait > 0) await sleep(wait);
      if (Date.now() - t0 > 52000) break;
      if (qLeft(envc) < per() + 20) { diag.skipped = POLLS - i; break; }
      const n0 = counter.n;
      try { absorb(await pollOnce({ ...envc, __poll: i }, false, Date.now() + 9000, 'light')); } catch (e) { diag.errs.orders = String(e.message || e).slice(0, 150); }
      pcSum += counter.n - n0; pcN++;
      diag.polls++;
    }
    if (heavyP) await heavyP;
    // Raporlar: kalan bütçeyle birkaç gün
    // Raporlar 5 dakikada bir, az sayıda gün (eksik gün varken daha fazla); değişmeyen gün yazılmaz
    const sAt = Number(await envc.DB.prepare(`SELECT v FROM settings WHERE k='run_stats_at'`).first().then(r => r && r.v)) || 0;
    const statsEvery = guard.level >= 2 ? 60 : guard.level === 1 ? 20 : 5;
    if (guard.level < 3 && qLeft(envc) > 150 && Date.now() - t0 < 56000 && Date.now() - sAt >= statsEvery * 60000) { try { await setSetting(envc, 'run_stats_at', String(Date.now())); const r = await refreshStats(envc, Date.now() + 4000, Math.max(1, Math.min(6, Math.floor((qLeft(envc) - 60) / 35)))); diag.slow.stats = r.n; } catch (e) { diag.errs.stats = String(e.message || e).slice(0, 150); } }
    try { if (guard.level < 3 && Date.now() - t0 < 50000) await desiLearn(envc, 300); } catch (e) {}
    // Ana ekran özeti önceden hazırlanır: gün dönünce ya da bir düzeltme özeti silince (açılışta bekletmesin)
    if (guard.level < 3 && Date.now() - t0 < 50000) { try { const fx = await homeFixLoad(envc, trDay(Date.now())); if (homeFixNext(fx, Date.now())) { const busy = Number(await getSetting(envc, 'home_busy')) || 0; if (Date.now() - busy > 90000) { await setSetting(envc, 'home_busy', String(Date.now())); try { await homeFixStep(envc, Math.max(0, 45000 - (Date.now() - t0))); } catch (e) { await setSetting(envc, 'home_err', String(e && e.message || e).slice(0, 300)); } finally { await setSetting(envc, 'home_busy', '0'); } } } } catch (e) {} }
    diag.queries = counter.n; diag.wr = counter.w || 0; diag.rd = counter.r || 0;
    try { await flushUsage(env, { req: 1, wr: diag.wr, rd: diag.rd }); } catch (e) {}
    // Cloudflare gerçek kullanım verisi saatte bir (anahtar varsa)
    try { const last = Number(await getSetting(env, 'cf_usage_run')) || 0; if (Date.now() - last > 3600000 && env.CF_API_TOKEN && env.CF_ACCOUNT_ID) { await setSetting(env, 'cf_usage_run', String(Date.now())); try { const u = await fetchCfUsage(env); if (u) await env.DB.batch([setStmt(env, 'cf_usage', JSON.stringify(u)), setStmt(env, 'cf_usage_err', '')]); } catch (e) { await setSetting(env, 'cf_usage_err', iso() + ' · ' + String(e.message || e)); } } } catch (e) {}
    // Aylık kullanım tahmini için son 60 turun ortalaması
    try { const u = JSON.parse((await getSetting(env, 'usage_avg')) || '{"w":0,"r":0,"n":0}'); const k = Math.min(60, u.n + 1); u.w = u.w + (diag.wr - u.w) / k; u.r = u.r + (diag.rd - u.r) / k; u.n = k; u.at = iso(); await setSetting(env, 'usage_avg', JSON.stringify(u)); } catch (e) {}
    diag.pollCost = pcN ? Math.round(pcSum / pcN) : null;
    try { await setSetting(env, 'poll_cost', String(Math.round(pcN ? pc0 * 0.7 + (pcSum / pcN) * 0.3 : pc0))); } catch (e) {}
  } finally {
    diag.ms = Date.now() - t0;
    // Bütçe yüzünden ertelenen kontroller: arada bir olursa bilgi, son 1 saatte 10'dan fazlaysa uyarı
    try { let sk = JSON.parse((await getSetting(env, 'budget_skips')) || '[]').filter(x => t0 - x < 3600000); if (diag.skipped) sk.push(t0); diag.skipHour = sk.length;
      if (sk.length > 10) diag.errs.budget = `son 1 saatte ${sk.length} sipariş kontrolü sorgu sınırı yüzünden ertelendi`;
      await setSetting(env, 'budget_skips', JSON.stringify(sk.slice(-30))); } catch (e) {}
    try { await env.DB.batch([setStmt(env, 'ty_diag', JSON.stringify(diag)), env.DB.prepare(`UPDATE settings SET v='0' WHERE k='lock_sync'`)]); } catch (e) { await unlock(env); }
  }
}

/* ---------- oturum ---------- */
async function hmac(secret, msg) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(msg));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}
// Oturum: bir kez giriş yapılan cihazda 120 gün açık kalır; kullandıkça kendiliğinden uzar
const SESSION_MS = 120 * 86400000;
/* Kullanıcılar ve roller (24.11.2026): her kişinin kendi adı/şifresi; oturum kullanıcıya bağlı.
   Çerez: lb = uid.ver.exp.imza — kullanıcı kapatılınca, rolü ya da şifresi değişince (ver artar) açık oturumları düşer. */
const ROLES = { admin: 'Yönetici', depo: 'Depo', izle: 'Sadece görüntüleme', tablet: 'Tablet (sadece son siparişler)' };
async function authed(req, env) {
  const c = req.headers.get('cookie') || ''; const m = c.match(/(?:^|;\s*)lb=([^;]+)/); if (!m) return false;
  const parts = decodeURIComponent(m[1]).split('.'); if (parts.length !== 4) return false; // eski (tek şifreli) oturum: yeniden giriş
  const [id, ver, exp, sig] = parts; if (!(Number(exp) > Date.now())) return false;
  if (sig !== await hmac(env.APP_PASSWORD, `lb3:${id}.${ver}.${exp}`)) return false;
  const u = await env.DB.prepare('SELECT id, name, role, active, ver FROM users WHERE id=?1').bind(Number(id)).first();
  if (!u || !u.active || String(u.ver) !== ver) return false;
  return { exp: Number(exp), user: u };
}
async function loginCookie(env, u) {
  const exp = Date.now() + SESSION_MS, p = `${u.id}.${u.ver || 1}.${exp}`;
  const v = p + '.' + await hmac(env.APP_PASSWORD, 'lb3:' + p);
  return `lb=${encodeURIComponent(v)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${Math.round(SESSION_MS / 1000)}`;
}
const PW_IT = 100000; // PBKDF2-SHA256
async function pwHash(pw, saltB64) {
  const salt = saltB64 ? b64u.dec(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(pw)), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PW_IT }, k, 256);
  return { salt: b64u.enc(salt), hash: b64u.enc(bits) };
}
async function pwCheck(pw, u) { if (!u || !u.hash || !u.salt || typeof pw !== 'string' || !pw) return false; const h = await pwHash(pw, u.salt); return (await hmac('cmp', h.hash)) === (await hmac('cmp', u.hash)); }
const userName = (v) => String(v || '').trim().toLocaleLowerCase('tr-TR');
const USER_RE = /^[a-z0-9çğıöşü._-]{3,32}$/;
/* Rol izinleri (sunucuda): yönetici her şey; depo = kâr ile ilgili olanlar ve alış fiyatları hariç her şey; izle = sadece okuma */
const P_COMMON = new Set(['/api/state', '/api/me/password', '/api/passkey/register-options', '/api/passkey/register', '/api/passkey/list', '/api/passkey/delete', '/api/weather', '/api/market', '/api/img', '/api/surat/autotrack', '/api/fix1117']);
const P_DEPO = new Set(['/api/sync', '/api/products/lookup', '/api/products/scan-index', '/api/stock', '/api/stock/in-bulk', '/api/stock/out-bulk', '/api/labels/pending', '/api/labels/mark', '/api/outlists/list', '/api/outlists/revert',
  '/api/products', '/api/products/info', '/api/products/listings', '/api/products/pending',
  '/api/orders/page', '/api/orders/get', '/api/orders/customer', '/api/orders/search', '/api/orders/cancel', '/api/orders/manual',
  '/api/shopify/status', '/api/surat/status', '/api/surat/ship', '/api/surat/unship', '/api/surat/printed', '/api/surat/track', '/api/surat/trackall', '/api/surat/live', '/api/surat/export', '/api/surat/exported', '/api/surat/mark', '/api/surat/report',
  '/api/shorder/create', '/api/shorder/products', '/api/shorder/cancel', '/api/shorder/get', '/api/shorder/edit']);
const P_DEPO_CONN = new Set(['/api/settings', '/api/export', '/api/restore', '/api/ingest/orders', '/api/ingest/products', '/api/shopify/push', '/api/shopify/products', '/api/shopify/sync', '/api/shopify/pause',
  '/api/bk/status', '/api/bk/sample', '/api/bk/sync', '/api/surat/mode', '/api/surat/settings', '/api/surat/diag', '/api/surat/probe', '/api/surat/schema', '/api/surat/trackdiag', '/api/finance/sync', '/api/trendyol/products-now', '/api/desi/set', '/api/audit/start', '/api/audit/fix']); // Bağlantılar & yedek (depoya kapalı)
const P_DEPO_NO = new Set(['/api/home', '/api/bs/raw', '/api/bs/map', '/api/bspanel', '/api/bsp/profit', '/api/kp/owner', '/api/kbpanel', '/api/kbp/profit', '/api/kbp/adsync', '/api/bsp/adsync', '/api/profit', '/api/reports', '/api/reports/products', '/api/reports/rebuild', '/api/orders/prof', '/api/orders/profdet', '/api/pricing', '/api/costs', '/api/costs/reset', '/api/ads', '/api/retcargo/analysis', '/api/undcargo/analysis', '/api/desi/status']);
const P_READ = new Set(['/api/odet', '/api/home', '/api/kbpanel', '/api/kbp/profit', '/api/bspanel', '/api/bsp/profit', '/api/profit', '/api/orders/page', '/api/orders/get', '/api/orders/customer', '/api/orders/search', '/api/orders/prof', '/api/orders/profdet', '/api/reports', '/api/reports/products',
  '/api/pay/list', '/api/cari/list', '/api/cari/get', '/api/cari/merges', '/api/cari/imports', '/api/qna/list', '/api/shaddr/list', '/api/shaddr/transit', '/api/shaddr/shipped', '/api/srret/list',
  '/api/surat/status', '/api/shopify/status', '/api/products/listings', '/api/products/pending', '/api/products/merges', '/api/products/scan-index', '/api/products/lookup', '/api/pricing', '/api/audit',
  '/api/tycari/recon', '/api/srcari/summary', '/api/srcari/ko', '/api/srcari/recon', '/api/paytr/status', '/api/paytr/recon', '/api/bk/status', '/api/inspect/list', '/api/labels/pending', '/api/outlists/list',
  '/api/purchase/list', '/api/purchase/get', '/api/buy/suppliers', '/api/desi/status', '/api/retcargo/analysis', '/api/undcargo/analysis', '/api/returns/reasons', '/api/shret/list']);
function roleOk(role, path) {
  if (role === 'admin') return true;
  if (path === '/api/ticker') return false; // dönen yazı ayarı: sadece yönetici
  if (path.startsWith('/api/users')) return false;
  if (role === 'tablet') return path === '/api/state' || path === '/api/tablet/recent' || path === '/api/img' || path === '/api/surat/autotrack'; // tablet: yalnız son siparişler ekranı
  if (P_COMMON.has(path)) return true;
  if (role === 'depo') return !P_DEPO_NO.has(path) && !P_DEPO_CONN.has(path) && !/^\/api\/(expenses|recurring|pay|cari|paytr|tycari|srcari)\//.test(path) && !/\/(connect2?|disconnect)$/.test(path); // depo: kâr ve para (Ödemelerim, Cariler) hariç her şey // depo: kâr ile ilgili olanlar hariç her şey
  if (role === 'izle') return P_READ.has(path);
  return false;
}
function stripCost(v) { // depo: alış fiyatı / maliyet bilgisi gönderilmez
  if (Array.isArray(v)) { for (const x of v) stripCost(x); return v; }
  if (v && typeof v === 'object') { for (const k of Object.keys(v)) { if (k === 'cost' || k === 'costDate' || k === 'cost_date') delete v[k]; else stripCost(v[k]); } }
  return v;
}
async function usersApi(env, path, body) {
  const me = env.USER;
  if (path === '/api/users/list') {
    const { results } = await env.DB.prepare('SELECT u.id, u.name, u.role, u.active, u.created_at, u.last_at, (SELECT COUNT(*) FROM wa_creds w WHERE w.uid=u.id) passkeys FROM users u ORDER BY u.id').all();
    return json({ ok: true, me: me.id, roles: ROLES, users: results });
  }
  if (path === '/api/users/add') {
    const name = userName(body.name), role = ROLES[body.role] ? body.role : '', pw = String(body.password || '');
    if (!USER_RE.test(name)) return bad('Kullanıcı adı 3-32 karakter olmalı; harf, rakam, nokta, tire kullanılabilir.');
    if (!role) return bad('Rol seç.'); if (pw.length < 6) return bad('Şifre en az 6 karakter olmalı.');
    if (await env.DB.prepare('SELECT 1 FROM users WHERE name=?1').bind(name).first()) return bad('Bu kullanıcı adı zaten var.');
    const h = await pwHash(pw);
    await env.DB.prepare('INSERT INTO users(name, hash, salt, role, active, ver, created_at) VALUES(?1,?2,?3,?4,1,1,?5)').bind(name, h.hash, h.salt, role, iso()).run();
    return json({ ok: true });
  }
  const id = Number(body.id) || 0, u = id ? await env.DB.prepare('SELECT * FROM users WHERE id=?1').bind(id).first() : null;
  if (!u) return bad('Kullanıcı bulunamadı.', 404);
  const self = u.id === me.id;
  if (path === '/api/users/update') {
    const sets = [], vals = [];
    if (body.role !== undefined) { if (!ROLES[body.role]) return bad('Rol geçersiz.'); if (self && body.role !== 'admin') return bad('Kendi yönetici yetkini kaldıramazsın.'); sets.push('role'); vals.push(body.role); }
    if (body.active !== undefined) { if (self) return bad('Kendi hesabını kapatamazsın.'); sets.push('active'); vals.push(body.active ? 1 : 0); }
    if (body.password !== undefined) { const pw = String(body.password || ''); if (pw.length < 6) return bad('Şifre en az 6 karakter olmalı.'); const h = await pwHash(pw); sets.push('hash', 'salt'); vals.push(h.hash, h.salt); }
    if (!sets.length) return json({ ok: true });
    await env.DB.prepare(`UPDATE users SET ${sets.map((c, i) => `${c}=?${i + 2}`).join(', ')}, ver=ver+${self ? 0 : 1} WHERE id=?1`).bind(id, ...vals).run(); // başkasının oturumları düşer
    return json({ ok: true });
  }
  if (path === '/api/users/delete') {
    if (self) return bad('Kendi hesabını silemezsin.');
    await env.DB.batch([env.DB.prepare('DELETE FROM wa_creds WHERE uid=?1').bind(id), env.DB.prepare('DELETE FROM users WHERE id=?1').bind(id)]);
    return json({ ok: true });
  }
  return bad('Bilinmeyen işlem.', 404);
}
/* ---------- Face ID / Touch ID: WebAuthn (passkey) ---------- */
const b64u = {
  enc: (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
  dec: (str) => { const s2 = String(str).replace(/-/g, '+').replace(/_/g, '/'); const bin = atob(s2 + '==='.slice((s2.length + 3) % 4)); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; }
};
function cborDecode(bytes) {
  let pos = 0; const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const len = (ai) => { if (ai < 24) return ai; if (ai === 24) return dv.getUint8(pos++); if (ai === 25) { const v = dv.getUint16(pos); pos += 2; return v; } if (ai === 26) { const v = dv.getUint32(pos); pos += 4; return v; } if (ai === 27) { const v = Number(dv.getBigUint64(pos)); pos += 8; return v; } throw new Error('CBOR'); };
  const item = () => {
    const ib = dv.getUint8(pos++), mt = ib >> 5, ai = ib & 31;
    if (mt === 0) return len(ai); if (mt === 1) return -1 - len(ai);
    if (mt === 2) { const n = len(ai); const v = bytes.slice(pos, pos + n); pos += n; return v; }
    if (mt === 3) { const n = len(ai); const v = new TextDecoder().decode(bytes.slice(pos, pos + n)); pos += n; return v; }
    if (mt === 4) { const n = len(ai), a = []; for (let i = 0; i < n; i++) a.push(item()); return a; }
    if (mt === 5) { const n = len(ai), o = new Map(); for (let i = 0; i < n; i++) { const k = item(); o.set(k, item()); } return o; }
    if (mt === 7) return ai === 20 ? false : ai === 21 ? true : null;
    throw new Error('CBOR');
  };
  const v = item(); return { value: v, end: pos };
}
const sha256 = async (data) => new Uint8Array(await crypto.subtle.digest('SHA-256', data));
const sameBytes = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
function derToRaw(der) {
  let p = 2; if (der[1] & 0x80) p = 2 + (der[1] & 0x7f);
  const part = () => { p++; const l = der[p++]; let v = der.slice(p, p + l); p += l; while (v.length > 32 && v[0] === 0) v = v.slice(1); const o = new Uint8Array(32); o.set(v, 32 - v.length); return o; };
  const r = part(), sg = part(); const out = new Uint8Array(64); out.set(r); out.set(sg, 32); return out;
}
async function waChallenge(env, kind) {
  const ch = b64u.enc(crypto.getRandomValues(new Uint8Array(32)));
  await setSetting(env, 'wa_ch_' + kind, JSON.stringify({ ch, exp: Date.now() + 120000 }));
  return ch;
}
async function waTakeChallenge(env, kind, got) {
  const c = JSON.parse((await getSetting(env, 'wa_ch_' + kind)) || 'null');
  await setSetting(env, 'wa_ch_' + kind, '');
  return !!(c && c.exp > Date.now() && c.ch === got);
}
async function waCheckClient(env, url, cdjB64, type, kind) {
  const cdjBytes = b64u.dec(cdjB64); const cd = JSON.parse(new TextDecoder().decode(cdjBytes));
  if (cd.type !== type) throw new Error('Geçersiz istek türü');
  if (cd.origin !== url.origin) throw new Error('Geçersiz kaynak');
  if (!(await waTakeChallenge(env, kind, cd.challenge))) throw new Error('Süre doldu, tekrar dene');
  return cdjBytes;
}
function parseAuthData(ad) {
  const flags = ad[32], counter = new DataView(ad.buffer, ad.byteOffset + 33, 4).getUint32(0);
  const out = { rpIdHash: ad.slice(0, 32), up: !!(flags & 1), uv: !!(flags & 4), at: !!(flags & 0x40), counter };
  if (out.at) { const l = (ad[53] << 8) | ad[54]; out.credId = ad.slice(55, 55 + l); out.cose = cborDecode(ad.slice(55 + l)).value; }
  return out;
}
// Kullanıcı adı, belirlendiği andaki uygulama şifresine bağlıdır: Cloudflare'de APP_PASSWORD değiştirilirse
// (şifremi unuttum) kullanıcı adı da sıfırlanır ve bir sonraki girişte yeniden belirlenir.
async function authUser(env) {
  const g = await getSettings(env, ['auth_user', 'auth_user_tag']); if (!g.auth_user) return '';
  if (g.auth_user_tag && g.auth_user_tag !== await hmac(env.APP_PASSWORD, 'user-tag')) return '';
  return g.auth_user;
}

/* ---------- kâr hesabı ---------- */
const MARKETPLACES = new Set(['trendyol', 'hepsiburada', 'temu']);
/* 2026 Trendyol kargo fiyat listesi, KDV dahil, 350 TL ve üzeri; 20 desi üstü son farkla devam eder */
const DEFAULT_DESI_TABLES = {"tex":[{"desi":1,"price":98.34},{"desi":2,"price":98.34},{"desi":3,"price":120.24},{"desi":4,"price":128.64},{"desi":5,"price":136.92},{"desi":6,"price":150.72},{"desi":7,"price":160.09},{"desi":8,"price":170.78},{"desi":9,"price":180.77},{"desi":10,"price":197.02},{"desi":11,"price":208.1},{"desi":12,"price":218.64},{"desi":13,"price":228.55},{"desi":14,"price":237.72},{"desi":15,"price":247.24},{"desi":16,"price":256.58},{"desi":17,"price":269.18},{"desi":18,"price":280.58},{"desi":19,"price":291.94},{"desi":20,"price":303.32,"extra":11.38}],"ptt":[{"desi":1,"price":98.34},{"desi":2,"price":98.34},{"desi":3,"price":120.0},{"desi":4,"price":126.72},{"desi":5,"price":132.73},{"desi":6,"price":145.0},{"desi":7,"price":155.0},{"desi":8,"price":165.96},{"desi":9,"price":180.0},{"desi":10,"price":203.81},{"desi":11,"price":213.85},{"desi":12,"price":224.6},{"desi":13,"price":235.39},{"desi":14,"price":246.17},{"desi":15,"price":256.9},{"desi":16,"price":267.65},{"desi":17,"price":278.42},{"desi":18,"price":289.18},{"desi":19,"price":299.96},{"desi":20,"price":310.73,"extra":10.77}]};
const carrierKey = (name) => /ptt/i.test(String(name || '')) ? 'ptt' : 'tex';
const CARRIER_NAMES = { tex: 'Trendyol Express', ptt: 'PTT Kargo' };
function tyDesiPrice(fee, desi, carrier) { const c = tyCargo(fee, Infinity, desi, carrier); return c.noTable ? fee.cargoT3 : c.cost; }
// Desi yuvarlama: küsurat 0,5'in altı aşağı, 0,5 ve üstü yukarı; en az 1 desi
const dRound = (x) => Math.max(1, Math.floor((Number(x) || 0) + 0.5 + 1e-9));
const desiComp = (L) => { const m = new Map(); for (const x of L) if (x.pkey && x.qty > 0) m.set(x.pkey, (m.get(x.pkey) || 0) + x.qty); return [...m.entries()].sort((a, b) => a[0] < b[0] ? -1 : 1).map(([k, q]) => k + '*' + q).join(','); };
// Trendyol paketlerinden öğren: paket içeriği (ürün*adet) ve Trendyol'un verdiği desi
async function desiLearn(env, max = 400) {
  const cur = (await getSetting(env, 'desi_cur')) || '';
  const { results } = await env.DB.prepare(`SELECT id, lines, date, status, updated_at FROM orders WHERE channel='trendyol' AND updated_at > ?1 ORDER BY updated_at LIMIT ?2`).bind(cur, max).all();
  if (!results.length) return 0; const st = [];
  for (const o of results) { let ls = []; try { ls = JSON.parse(o.lines || '[]'); } catch (e) {} const pk = new Map();
    for (const l of ls) { const k = String(l.key || '').split('|')[0]; if (!k) continue; const g = pk.get(k) || { L: [], desi: null, bad: false }; if (l.status === 'cancelled') g.bad = true; else g.L.push({ pkey: l.pkey, qty: Number(l.qty) || 0 }); const f = l.fin || {}, meas = !!f.dlv || (Date.now() - (Date.parse(o.date || '') || Date.now()) > 5 * 86400000), d = Number(f.desi); if (meas) { if (d > 0) g.desi = d; else if (f.desi0 && g.desi == null) g.desi = 0; } pk.set(k, g); }
    for (const [k, g] of pk) if (g.desi != null && !g.bad && g.L.length) st.push(env.DB.prepare('INSERT INTO desi_pkg(pkg, comp, desi, day) VALUES(?1,?2,?3,?4) ON CONFLICT(pkg) DO UPDATE SET comp=excluded.comp, desi=excluded.desi').bind(k, desiComp(g.L), g.desi, String(o.date || '').slice(0, 10))); }
  st.push(setStmt(env, 'desi_cur', results[results.length - 1].updated_at || cur));
  for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
  return results.length;
}
// Paket termine göre geç mi kargoya verildi: son kargoya verme zamanı (agreedDeliveryDate) ile ilk 'Shipped' geçmişi; null = bilinmiyor
const tyLate = (p) => { const dl = Number(p.agreedDeliveryDate || p.extendedAgreedDeliveryDate || 0); if (!(dl > 0)) return null;
  const sh = (p.packageHistories || []).filter(h => /^shipped$/i.test(String(h.status || ''))).map(h => Number(h.createdDate)).filter(x => x > 0).sort((a, b) => a - b)[0];
  if (sh) return sh > dl + 60000; return null; };
// Trendyol pakette desiyi açıkça 0 yazdı mı (alan var ve 0; boş / hiç yoksa değil)
/* Paketin ilk 'Shipped' (kargoya verildi) günü, İstanbul tarihiyle 'YYYY-MM-DD'. Trendyol zamanları sipariş tarihiyle aynı biçimde mi (yerel saat) diye 'Created' kaydıyla bakılır */
const tyShipDay = (p) => { const H = p.packageHistories || [], t = (re) => H.filter(h => re.test(String(h.status || ''))).map(h => Number(h.createdDate)).filter(x => x > 0).sort((a, b) => a - b)[0];
  const sh = t(/^shipped$/i); if (!sh) return null; const cr = t(/^created$/i), od = Number(p.orderDate) || 0;
  const off = cr && od && Math.abs(cr + TY_TZ - od) < 1800000 ? TY_TZ : 0; return new Date(sh + off).toISOString().slice(0, 10); };
/* Yurtdışı (mikro ihracat) paketi: Trendyol 'micro' bayrağı ya da Türkiye dışı teslimat ülkesi */
const tyIntl = (p) => { if (p.micro === true || p.micro === 'true') return true; const sa = p.shipmentAddress || {}, c = String(sa.countryCode || sa.country || '').trim().toLocaleLowerCase('tr-TR'); return !!c && !/^(tr|tur|türkiye|turkiye|turkey)$/.test(c); };
const INTL_HUB_RE = /oplog|arvato|pm3|dsm iga|tex international/i;
const tyDelivered = (p) => /^delivered$/i.test(String(p.shipmentPackageStatus || p.status || '')) || (p.packageHistories || []).some(h => /^delivered$/i.test(String(h.status || '')));
const tyDesi0 = (p) => { const r = p.cargoDeci ?? p.deci ?? p.desi; return r !== undefined && r !== null && String(r).trim() !== '' && Number(r) === 0; };
// Eksik desileri Trendyol'dan tamamla: geçmiş günleri gün gün yeniden okur (paketin güncel hali desiyi içerir), boş desileri doldurur.
// İlk tur son 60 gün; sonra son 21 gün sürekli döner (Trendyol desiyi paketten sonra yazabildiği için).
async function desiRefill(env, deadline) {
  const s = await getSettings(env, ['desi_ref_pos', 'desi_ref_pass', 'desi_ref_n', 'desi_ref_wait']); const now = Date.now();
  if (Number(s.desi_ref_wait) > now) return null; // tur bitti, kısa mola
  let pos = Number(s.desi_ref_pos) || now, pass = Number(s.desi_ref_pass) || 0, filled = Number(s.desi_ref_n) || 0, days = 0; const lateSt = { dl: 0, known: 0, late: 0 };
  const back = pass === 0 ? 60 : 21, stopAt = now - back * 86400000;
  while (Date.now() < deadline && days < 3) {
    const end = pos + TY_TZ + 60000, start = pos - 86400000 + TY_TZ - 60000; let pkgs = [];
    try { pkgs = await fetchOrderPackages(env, start, end); } catch (e) { break; }
    const dm = new Map(); for (const p of pkgs) { const d = Number(p.cargoDeci ?? p.deci ?? p.desi); const lt = tyLate(p); if (Number(p.agreedDeliveryDate) > 0) lateSt.dl++; if (lt !== null) lateSt.known++; if (lt === true) lateSt.late++; const sd = tyShipDay(p), fst = /sameday|bugun|bugün/i.test(String(p.fastDeliveryType || '')), itl = tyIntl(p); if (d > 0 || tyDesi0(p) || lt === true || sd || fst || itl || tyDelivered(p)) dm.set(String(p.shipmentPackageId || p.id), { dlv: tyDelivered(p), d: d > 0 ? d : tyDesi0(p) ? 0 : null, no: String(p.orderNumber), carrier: p.cargoProviderName || null, late: lt === true, ship: sd, fast: fst, intl: itl }); }
    const ids = [...new Set([...dm.values()].map(x => orderId('trendyol', x.no)))];
    if (ids.length) { const rows = await selectIn(env, 'SELECT id, lines, date FROM orders', 'id', ids), st = [];
      for (const o of rows) { let ls = []; try { ls = JSON.parse(o.lines || '[]'); } catch (e) {} let ch = false;
        for (const l of ls) { const x = dm.get(String(l.key || '').split('|')[0]); if (!x) continue; l.fin = l.fin || {}; if (x.d !== null && (Number(l.fin.desi) || 0) !== x.d) { /* Trendyol desiyi sonradan (ölçünce) değiştirirse yeni rakam eskisinin yerine geçer */ if (x.d > 0) { if (l.fin.desi !== x.d) { l.fin.desi = x.d; delete l.fin.desi0; ch = true; } } else if (!l.fin.desi0 || l.fin.desi) { l.fin.desi = null; l.fin.desi0 = true; ch = true; } } if (x.late && !l.fin.late) { l.fin.late = true; ch = true; } if (x.dlv && !l.fin.dlv) { l.fin.dlv = true; ch = true; } if (x.ship && l.fin.ship !== x.ship) { l.fin.ship = x.ship; ch = true; } if (x.fast && !l.fin.fast) { l.fin.fast = true; ch = true; } if (x.intl && !l.fin.intl) { l.fin.intl = true; ch = true; } if (!l.fin.carrier && x.carrier) { l.fin.carrier = x.carrier; ch = true; } }
        if (ch) { filled++; st.push(env.DB.prepare('UPDATE orders SET lines=?2, updated_at=?3 WHERE id=?1').bind(o.id, JSON.stringify(ls), iso())); } }
      if (st.length) { st.push(env.DB.prepare('DELETE FROM daily_stats'), env.DB.prepare('DELETE FROM product_daily'), setStmt(env, 'home_cache', ''), REV(env)); for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90)); } }
    pos -= 86400000; days++;
    if (pos < stopAt) { pos = now; pass++; await env.DB.batch([setStmt(env, 'desi_ref_wait', String(now + 30 * 60000)), setStmt(env, 'desi_ref_last', iso())]); break; }
  }
  const lp = JSON.parse((await getSetting(env, 'late_stat')) || '{"dl":0,"known":0,"late":0}'); for (const k of ['dl', 'known', 'late']) lp[k] = (Number(lp[k]) || 0) + lateSt[k];
  await env.DB.batch([setStmt(env, 'desi_ref_pos', String(pos)), setStmt(env, 'desi_ref_pass', String(pass)), setStmt(env, 'desi_ref_n', String(filled)), setStmt(env, 'late_stat', JSON.stringify(lp))]);
  return { days, filled, pass };
}
// Trendyol cari ekstresi + hakediş ödemeleri: elle tuşa basmadan da 30 dakikada bir okunur (ödenen siparişlerin 'ödendi' bilgisi gelsin)
async function settleCron(env) { try { await init(env); if (!tyConfigured(env)) return; const s = await getSettings(env, ['ty_settle_at', 'ty_settle_busy']); const now = Date.now();
  if (now - (Date.parse(s.ty_settle_at || '') || 0) < 30 * 60000 || now - (Number(s.ty_settle_busy) || 0) < 5 * 60000) return;
  await setSetting(env, 'ty_settle_busy', String(now)); await tySettleSync(env, 2); await setSetting(env, 'ty_settle_busy', '0'); } catch (e) { try { await env.DB.batch([setStmt(env, 'ty_set_err', iso() + ' · ' + String(e.message || e).slice(0, 200)), setStmt(env, 'ty_settle_busy', '0')]); } catch (x) {} } }
// Ayrı çalışır (ana senkronu beklemez); üst üste binmesin diye kısa kilit
// Sürat takip: her dakika, ana senkrondan bağımsız (şube okutunca takip no 1-2 dk içinde gelsin)
async function srTrackCron(env) { const t0 = Date.now();
  try { await init(env); const s = await getSettings(env, ['sr_track_busy', 'sr_mode']); if (t0 - (Number(s.sr_track_busy) || 0) < 55000) return;
    if (t0 < (Number(await getSetting(env, 'sr_cron_cf')) || 0)) return; /* Sürat zamanlanmış çalışmayı engelliyorsa uygulama sorar */
    await setSetting(env, 'sr_track_busy', String(t0)); await setSetting(env, 'run_sr_at', String(t0));
    try { const r = await srTrackPending(env, 150, t0 + 45000); if (r && r.items && r.items.length && r.items.every(x => x.err && /403|cloudflare/i.test(x.err))) await setSetting(env, 'sr_cron_cf', String(t0 + 10 * 60000)); } catch (e) { await setSetting(env, 'sr_track_err', iso() + ' · ' + String(e && e.message || e).slice(0, 200)); } }
  catch (e) {} finally { try { await setSetting(env, 'sr_track_busy', '0'); } catch (e) {} } }
async function desiRefillCron(env) { const t0 = Date.now();
  try { await init(env); if (!tyConfigured(env)) return; const busy = Number(await getSetting(env, 'desi_ref_busy')) || 0; if (t0 - busy < 55000) return;
    await setSetting(env, 'desi_ref_busy', String(t0)); await desiRefill(env, t0 + 40000); } catch (e) { try { await setSetting(env, 'desi_ref_err', String(e && e.message || e).slice(0, 300)); } catch (x) {} }
  finally { try { await setSetting(env, 'desi_ref_busy', '0'); } catch (e) {} } }
// Desi tahmin motoru: 1) aynı içerikli geçmiş paketlerin ortalaması 2) manuel desiler (adetle toplanıp yuvarlanır) 3) geçmiş paketlerden ürün başı tahmin 4) 1 desi
async function desiModel(env) {
  const [h0, pr] = await env.DB.batch([env.DB.prepare('SELECT comp, desi, COUNT(*) n FROM desi_pkg GROUP BY comp, desi'), env.DB.prepare('SELECT key, desi, desi_m FROM products WHERE desi_m > 0 OR desi > 0')]);
  // aynı içerikli paketlerde en çok görülen desi (yuvarlanmış; 0 → 1): tek tük yanlış ölçüm sonucu bozmaz. Eşitlikte küçük olan
  const hb = new Map(); for (const x of h0.results) { const c = x.comp, b = dRound(x.desi), m = hb.get(c) || new Map(); m.set(b, (m.get(b) || 0) + x.n); hb.set(c, m); }
  const h = { results: [...hb.entries()].map(([comp, m]) => { let a = 1, best = -1, n = 0; for (const [b, k] of [...m.entries()].sort((p, q) => p[0] - q[0])) { n += k; if (k > best) { best = k; a = b; } } return { comp, a, n }; }) };
  const hist = new Map(h.results.map(x => [x.comp, { a: x.a, n: x.n }])), man = new Map(), unit = new Map(), learned = new Map();
  for (const x of pr.results) { if (x.desi_m > 0) man.set(x.key, x.desi_m); if (x.desi > 0) learned.set(x.key, x.desi); }
  // tek ürünlü paketler: en büyük adetli paketlerden ürün başı desi (Trendyol küçük adetleri 1'e yuvarlar)
  // tek adetli "1 desi" paketleri bilgi vermez (Trendyol en az 1 yazar): yalnız 2+ adetli ya da 1'den büyük desili paketler kullanılır
  const best = new Map(); for (const x of h.results) { if (x.comp.includes(',')) continue; const [k, q0] = x.comp.split('*'), q = Number(q0) || 1; if (q < 2 && !(x.a > 1)) continue; const b = best.get(k); if (!b || q > b.q) best.set(k, { q, a: x.a }); }
  for (const [k, b] of best) unit.set(k, b.a / b.q);
  const fmt = (v) => (Math.round(v * 100) / 100).toLocaleString('tr-TR');
  return { est(L) { const comp = desiComp(L); if (!comp) return { v: 1, how: 'veri yok, 1 sayıldı', m: 'none' };
      const hh = hist.get(comp); if (hh) return { v: dRound(hh.a), how: `aynı içerikli ${hh.n} pakette en çok görülen desi`, m: 'hist' };
      const items = comp.split(',').map(t => { const [k, q] = t.split('*'); return { k, q: Number(q) || 1 }; });
      if (items.every(x => man.has(x.k))) { const tot = items.reduce((a, x) => a + man.get(x.k) * x.q, 0); return { v: dRound(tot), how: `manuel desiden (${items.map(x => fmt(man.get(x.k)) + ' × ' + x.q).join(' + ')} = ${fmt(tot)} → ${dRound(tot)})`, m: 'man' }; }
      let tot = 0, known = 0; for (const x of items) { const u = man.get(x.k) || unit.get(x.k); if (u) { tot += u * x.q; known++; } }
      if (!known) return { v: 1, how: 'veri yok, 1 sayıldı', m: 'none' };
      return { v: dRound(tot), how: `geçmiş paketlerden tahmin (${fmt(tot)} → ${dRound(tot)})`, m: 'model' }; },
    unitOf(k) { return man.get(k) || unit.get(k) || learned.get(k) || null; }, man };
}
function tyCargo(fee, amount, desi, carrier, late) {
  // Barem (Barem Destek) 10 desi ve altındaki paketlerde: 10 desiyi aşarsa tutar 350 TL altında olsa da desi fiyatı uygulanır.
  // Termine göre zamanında kargoya verilen paket Tablo 1, geç verilen Tablo 2 barem fiyatı
  const bigDesi = Math.ceil(Number(desi) || 0) > (fee.baremMaxDesi || 10);
  if (!bigDesi && amount < 200) return { cost: late && fee.cargoT1b ? fee.cargoT1b : fee.cargoT1, tier: 1, late: !!late };
  if (!bigDesi && amount < 350) return { cost: late && fee.cargoT2b ? fee.cargoT2b : fee.cargoT2, tier: 2, late: !!late };
  if (!fee.desiMode) return { cost: fee.cargoT3, tier: 3, flat: true };
  const d = Math.max(1, Math.ceil(Number(desi) || 1));
  const ck = carrierKey(carrier);
  const t = (fee.desiTables && fee.desiTables[ck] && fee.desiTables[ck].length) ? fee.desiTables[ck] : fee.desiTable;
  if (!t.length) return { cost: fee.cargoT3, tier: 3, noTable: true };
  const row = t.find(x => d <= x.desi) || t[t.length - 1];
  const over = d > t[t.length - 1].desi && t[t.length - 1].extra ? (d - t[t.length - 1].desi) * t[t.length - 1].extra : 0;
  return { cost: Math.round((row.price + over) * 100) / 100, tier: 3, carrier: ck, desi: d };
}
function parseDesiTables(v) { let o = {}; try { o = JSON.parse(v || '{}') || {}; } catch (e) {} return { tex: parseDesiTable(JSON.stringify(o.tex || DEFAULT_DESI_TABLES.tex)), ptt: parseDesiTable(JSON.stringify(o.ptt || DEFAULT_DESI_TABLES.ptt)) }; }
function minQtyFor(price) { return price < 25 ? 6 : price < 35 ? 4 : price < 50 ? 3 : price < 75 ? 2 : 1; }
function parseDesiTable(v) { try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a.filter(x => x.desi > 0 && x.price >= 0).sort((a, b) => a.desi - b.desi) : []; } catch (e) { return []; } }
function learnedTable(v) {
  try { const o = JSON.parse(v || '{}'); return Object.entries(o).map(([d, x]) => ({ desi: Number(d), price: Number(x.price) })).filter(x => x.desi > 0 && x.price > 0).sort((a, b) => a.desi - b.desi); } catch (e) { return []; }
}
async function loadFees(env) {
  const s = await getSettings(env, ['fee_cargo_t1b', 'fee_cargo_t2b', 'fee_cargo_t1', 'fee_cargo_t2', 'fee_cargo_t3', 'cargo_desi_mode', 'desi_table', 'desi_tables', 'desi_learned', 'fee_service_ty', 'fee_cargo_sh', 'fee_sh_comm', 'sr_sms_fee', 'sr_sms_until', 'fee_pack_order_sh', 'fee_pack_unit_sh', 'fee_pack_order_kb', 'fee_pack_unit_kb', 'fee_pack_order', 'fee_pack_unit', 'stopaj', 'fee_service_fast', 'service_cutoff', 'barem_max_desi']);
  const manual = parseDesiTable(s.desi_table), learned = learnedTable(s.desi_learned);
  // elle girilen satırlar öncelikli; eksik desiler faturalardan öğrenilenle tamamlanır
  const merged = [...manual]; for (const x of learned) if (!merged.some(m => m.desi === x.desi)) merged.push(x);
  merged.sort((a, b) => a.desi - b.desi);
  if (merged.length && manual.length && manual[manual.length - 1].extra && merged[merged.length - 1] !== manual[manual.length - 1]) merged[merged.length - 1] = { ...merged[merged.length - 1], extra: manual[manual.length - 1].extra };
  return { srSms: Number(s.sr_sms_fee ?? 3.77), srSmsUntil: s.sr_sms_until || '', shComm: Number(s.fee_sh_comm ?? 3), packOrderSh: Number(s.fee_pack_order_sh ?? 4), packUnitSh: Number(s.fee_pack_unit_sh ?? 1), packOrderKb: Number(s.fee_pack_order_kb ?? 4), packUnitKb: Number(s.fee_pack_unit_kb ?? 2), packOrder: Number(s.fee_pack_order ?? 2), packUnit: Number(s.fee_pack_unit ?? 1), serviceFast: Number(s.fee_service_fast ?? 5.99), serviceCutoff: Number(s.service_cutoff ?? 15), baremMaxDesi: Number(s.barem_max_desi ?? 10), cargoT1: Number(s.fee_cargo_t1 ?? 46.49), cargoT2: Number(s.fee_cargo_t2 ?? 84.49), cargoT1b: Number(s.fee_cargo_t1b ?? 88.00), cargoT2b: Number(s.fee_cargo_t2b ?? 94.49), cargoT3: Number(s.fee_cargo_t3 ?? 98.35), desiMode: s.cargo_desi_mode === '1', desiTables: parseDesiTables(s.desi_tables), desiTable: merged, desiManual: manual, desiLearned: learned, packOrder: Number(s.fee_pack_order ?? 2), packUnit: Number(s.fee_pack_unit ?? 1), serviceTy: Number(s.fee_service_ty ?? 13.19), serviceFast: Number(s.fee_service_fast ?? 5.99), serviceCutoff: Number(s.service_cutoff ?? 15), baremMaxDesi: Number(s.barem_max_desi ?? 10), cargoSh: Number(s.fee_cargo_sh ?? 0), stopaj: Number(s.stopaj ?? 1) };
}
// Raporların başlangıç tarihi (Türkiye günü, YYYY-AA-GG): öncesindeki siparişler kâr/rapor hesabına girmez, silinmez
let RS_CACHE = { v: null, at: 0 };
async function reportStart(env) { if (Date.now() - RS_CACHE.at > 60000) { RS_CACHE = { v: (await getSetting(env, 'report_start')) || '', at: Date.now() }; } return RS_CACHE.v; }
async function computeProfit(env, from, to, ch0) {
  const chAll = ch0 === '*'; if (chAll) ch0 = ''; if (ch0 === 'kristal') ch0 = ''; // Kristal Bardak kaldırıldı (24.11) // '*': Kristal Bardak dahil bütün kanallar (sipariş listesi, ana sayfa); boş: Lilya Home (Trendyol + Shopify), Kristal Bardak bağımsız
  { const rs = await reportStart(env); if (/^\d{4}-\d{2}-\d{2}$/.test(rs || '')) { const a = iso(dayStartTR(rs)); if (from < a) from = a; if (to < from) to = from; } }
  const T0 = Date.now(), TM = {}; const mark = (k) => { TM[k] = Date.now() - T0; };
  // Tüm okumalar tek gidiş-dönüşte (veritabanına her sorgu ayrı yolculuk demek)
  const dayFrom = trDay(Date.parse(from)), dayTo = trDay(Date.parse(to) - 1);
  const SUBQ = `SELECT order_no FROM orders WHERE channel='trendyol' AND date >= ?1 AND date < ?2`;
  const DM = await desiModel(env).catch(() => null);
  const [fee, [o, p, r, finR, custR, miscR, miscAllR, adR, adAnyR, expR, bkR, spR, scR, ptR, srtR]] = await Promise.all([loadFees(env), env.DB.batch([
    env.DB.prepare('SELECT * FROM orders WHERE date >= ?1 AND date < ?2 ORDER BY date DESC').bind(from, to),
    env.DB.prepare(`SELECT key, sku, name, image, CASE WHEN EXISTS(SELECT 1 FROM bundles b WHERE b.pkey=products.key) THEN (SELECT CASE WHEN SUM(cp.cost IS NULL) > 0 THEN NULL ELSE SUM(cp.cost * b.n) END FROM bundles b JOIN products cp ON cp.key=b.comp WHERE b.pkey=products.key) ELSE cost END cost, barcode, same_day, desi, desi_m FROM products`),
    env.DB.prepare(`SELECT order_id, pkey, sku, status, ext_status, qty, CASE WHEN COALESCE(reason,'') <> '' THEN reason ELSE note END AS note, amount, kept, inspect, insp_ok, decided_at, created_at FROM returns /* iade sebebi ayrı alandan (not alanı 'Başlangıç öncesi…' olabilir) */ WHERE order_id<>'' AND status<>'rejected'`),
    env.DB.prepare(`SELECT * FROM order_fin WHERE order_no IN (${SUBQ})`).bind(from, to),
    env.DB.prepare(`SELECT order_no, json_extract(data,'$.name') n FROM order_cust WHERE order_no IN (${SUBQ})`).bind(from, to),
    env.DB.prepare(`SELECT order_no, type, amount FROM fin_misc WHERE order_no IN (${SUBQ})`).bind(from, to),
    env.DB.prepare('SELECT type, SUM(amount) amount, COUNT(*) n FROM fin_misc WHERE (order_no IS NULL OR type LIKE ?3) AND date >= ?1 AND date < ?2 GROUP BY type ORDER BY 2 DESC').bind(from, to, '%azmin%'),
    env.DB.prepare('SELECT day, channel, amount, source FROM ad_spend WHERE day >= ?1 AND day <= ?2 ORDER BY day DESC').bind(dayFrom, dayTo),
    env.DB.prepare('SELECT COUNT(*) n FROM ad_spend'),
    env.DB.prepare('SELECT id, day, name, amount, created_at, kind, brand FROM expenses WHERE day >= ?1 AND day <= ?2 ORDER BY day DESC, id DESC').bind(dayFrom, dayTo),
    env.DB.prepare('SELECT no, fee, cod_fee, handler, cod, cod_type FROM bk_ship WHERE created >= ?1').bind(addDay(dayFrom, -10)),
    env.DB.prepare(`SELECT p.* FROM sh_pay p WHERE p.no IN (SELECT replace(replace(order_no,'#',''),'KB','') FROM orders WHERE channel='shopify' AND date >= ?1 AND date < ?2)`).bind(from, to),
    env.DB.prepare(`SELECT * FROM sr_cost WHERE no IN (SELECT replace(replace(order_no,'#',''),'KB','') FROM orders WHERE channel IN ('shopify','kristal') AND date >= ?1 AND date < ?2)`).bind(from, to),
    env.DB.prepare(`SELECT * FROM paytr_tx WHERE tip='S' AND tarih >= ?1 AND tarih <= ?2`).bind(addDay(dayFrom, -1), addDay(dayTo, 1)),
    env.DB.prepare(`SELECT no, SUM(cost) cost, COUNT(*) n FROM sh_ret WHERE deleted=0 AND no IN (SELECT replace(replace(order_no,'#',''),'KB','') FROM orders WHERE channel='shopify' AND date >= ?1 AND date < ?2) GROUP BY no`).bind(from, to)])]);
  const ptLk = (await env.DB.prepare('SELECT k, no, kind FROM pt_link').all()).results, ptLinkNo = new Map(ptLk.filter(x => x.kind === 'match').map(x => [x.no, x.k])), ptSelf = new Set(ptLk.filter(x => x.kind === 'self').map(x => x.no)), ptLinkedK = new Set(ptLk.map(x => x.k));
  const ptTx = ptR.results, ptUsed = new Set(), ptRate = ptTx.filter(x => x.oran > 0).reduce((a, x, i, arr) => a + x.oran / arr.length, 0);
  const ptFind = (no, total, day, txIds) => { if (ptLinkNo.has(no)) { const lm = ptTx.find(x => x.k === ptLinkNo.get(no)); if (lm) { ptUsed.add(lm.k); return lm; } } let m = ptTx.find(x => !ptUsed.has(x.k) && !ptLinkedK.has(x.k) && String(x.siparis_no || '').replace(/\D/g, '') === no);
    if (!m && txIds && txIds.length) m = ptTx.find(x => !ptUsed.has(x.k) && !ptLinkedK.has(x.k) && x.siparis_no && txIds.some(t => t && (t === x.siparis_no || t.includes(x.siparis_no))));
    if (!m) { const c = ptTx.filter(x => !ptUsed.has(x.k) && !ptLinkedK.has(x.k) && Math.abs((x.tutar || 0) - total) < 0.06 && x.tarih === day); if (c.length) m = c[0]; } // aynı gün aynı tutar: komisyon da aynı olduğundan herhangi biri
    if (m) ptUsed.add(m.k); return m; };
  const shPay = new Map(spR.results.map(x => [x.no, x])), srCost = new Map(scR.results.map(x => [x.no, x])), shRet = new Map(srtR.results.map(x => [x.no, x]));
  const bkMap = new Map(bkR.results.map(x => [x.no, x]));
  const bkMark = new Set((await env.DB.prepare(`SELECT no FROM sh_carrier WHERE carrier='basit'`).all()).results.map(x => x.no)); // Shopify'da Basit Kargo ile kargolandığı görülenler
  // Kanal seçiliyse sadece o kanalın siparişleri; Trendyol fatura kesintileri yalnız Trendyol'da, genel giderler kanal seçilince düşülmez
  o.results = o.results.filter(x => x.channel !== 'kristal'); adR.results = adR.results.filter(x => x.channel !== 'kristal'); expR.results = expR.results.filter(x => x.brand !== 'kb'); // Kristal Bardak kâra girmez (24.11)
  if (ch0) { o.results = o.results.filter(x => x.channel === ch0); if (ch0 !== 'trendyol') { miscR.results = []; miscAllR.results = []; } adR.results = adR.results.filter(x => (x.channel || 'trendyol') === ch0); if (ch0 !== 'kristal') expR.results = []; }
  mark('batch'); const prods = new Map(p.results.map(x => [x.key, x]));
  // İade, Trendyol'un onayladığı (para iadesi yapılan) ya da senin depoda kabul ettiğin anda kâra yansır
  const defOrd = new Map(), PEN_TTL = 45 * 86400000 /* 45 günde Trendyol faturası gelmezse tahmini ceza düşer */, defAt = new Map(), defNote = new Map(), rets = new Map(), pend = new Map(), defQ = new Map(), keptQ = new Map(), brokeQ = new Map(), missQ = new Map(), undOrders = new Set();
  /* İade, siparişteki ürünle ürün koduyla eşleşmezse: stok kodu/barkoddan, o da yoksa siparişte tek ürün varsa ona yazılır */
  const OLc = new Map(), oById = new Map(o.results.map(y => [y.id, y])), olines = (id) => { if (OLc.has(id)) return OLc.get(id); const y = oById.get(id); let L = []; try { L = y ? JSON.parse(y.lines || '[]') : []; } catch (e) {} L = L.filter(l => l.status !== 'cancelled'); OLc.set(id, L); return L; };
  for (const x of r.results) { if (!oById.has(x.order_id)) continue; const L = olines(x.order_id); if (!L.length || L.some(l => l.pkey === x.pkey)) continue;
    const sk = String(x.sku || '').trim(), bySku = sk && L.find(l => l.sku === sk || l.barcode === sk), pk = [...new Set(L.map(l => l.pkey))]; if (bySku) x.pkey = bySku.pkey; else if (pk.length === 1) x.pkey = pk[0]; }
  for (const x of r.results) {
    const k = x.order_id + '|' + x.pkey, counted = x.status === 'accepted' || x.ext_status === 'Accepted';
    const note = String(x.note || '').toLocaleLowerCase('tr-TR');
    if (counted) {
      rets.set(k, (rets.get(k) || 0) + (x.qty || 0));
      if (MISSING_RE.test(note)) missQ.set(k, (missQ.get(k) || 0) + (x.qty || 0)); // eksik gönderim: geri kargo yok
      if (x.kept) keptQ.set(k, (keptQ.get(k) || 0) + (x.qty || 0)); // ücret iade edildi, ürün geri gelmedi
      else if (x.inspect === 'done') { const b = Math.max(0, (x.qty || 0) - (Number(x.insp_ok) || 0)); if (b) brokeQ.set(k, (brokeQ.get(k) || 0) + b); } // kırık çıktı: ürün maliyeti zarar
      if (DEFECT_RE.test(note) && Number(x.amount) > 0) { const d = defOrd.get(x.order_id) || { amt: 0, at: 0, note: '' }; d.amt += Number(x.amount); /* her Trendyol iade satırı 1 ürün; qty set çarpanı içerir, çarpılmaz */ d.at = Math.max(d.at, Date.parse(x.decided_at || x.created_at || '') || 0); if (!d.note) d.note = String(x.note || '').replace(/^Trendyol otomatik onayladı[^·]*·\s*/, '').slice(0, 80); defOrd.set(x.order_id, d); } /* ceza: doğrudan iade kaydından (sebep + Trendyol birim fiyatı × adet) */
      if (DEFECT_RE.test(note)) { defQ.set(k, (defQ.get(k) || 0) + (x.qty || 0)); if (!defNote.has(k)) defNote.set(k, String(x.note || '').replace(/\s+/g, ' ').trim().slice(0, 80)); const da = Date.parse(x.decided_at || x.created_at || '') || 0; if (da > (defAt.get(k) || 0)) defAt.set(k, da); }
      // Teslim edilemeyip dönen siparişte dönüş kargosu Trendyol'a aittir
      if (UNDELIVERED_RE.test(note)) undOrders.add(x.order_id);
    } else if (x.status === 'requested') pend.set(k, (pend.get(k) || 0) + (x.qty || 0));
  }
  const fin = new Map(finR.results.map(x => [x.order_no, x]));
  const cnames = new Map(custR.results.map(x => [x.order_no, x.n || '']));
  let stopMap = new Map(); try { stopMap = new Map((await env.DB.prepare('SELECT order_no, SUM(amount) a FROM fin_stop WHERE order_no IS NOT NULL GROUP BY order_no').all()).results.map(x => [x.order_no, Number(x.a) || 0])); } catch (e) {}
  // Trendyol'un ceza vb. kesinti faturaları: siparişe bağlı olanlar siparişe, bağlanamayanlar fatura tarihine göre döneme yazılır
  mark('cust'); const miscByOrder = new Map();
  for (const m of miscR.results) { if (isCompensation(m.type)) continue; const a = miscByOrder.get(m.order_no) || { amount: 0, types: [] }; a.amount += m.amount || 0; a.types.push(m.type); miscByOrder.set(m.order_no, a); }
  const miscAll = miscAllR.results;
  // Kayıp kargo tazmini fatura tarihine göre gelir olarak eklenir; ceza türleri siparişe bağlıysa siparişte sayılır
  const miscFree = miscAll.filter(x => !isCompensation(x.type));
  const compensation = miscAll.filter(x => isCompensation(x.type)).reduce((a, x) => a + Math.abs(x.amount || 0), 0);
  // Reklam: harcandığı günün gideri (elle ya da Trendyol reklam raporundan girilen günlük harcama)
  const adRows = adR.results;
  mark('misc'); const R2 = (n) => Math.round(n * 100) / 100;
  const blank = () => ({ revenue: 0, commission: 0, cargo: 0, retCargo: 0, penalty: 0, service: 0, stopaj: 0, cost: 0, pack: 0, profit: 0, units: 0, retUnits: 0 });
  const add = (a, b) => { for (const k in b) if (typeof b[k] === 'number' && k in a) a[k] += b[k]; };
  const sum = { ...blank(), retOrders: 0, retCargoEst: 0, undOrders: 0, unsOrders: 0, defOrders: 0, penaltyEst: 0, penaltyActual: 0, otherFees: 0, orders: 0, actualOrders: 0, missingCost: 0, missingPrice: 0, desiOrders: 0, desiMissing: 0, noDesiTable: false, desiEst: { real: { n: 0, cost: 0 }, hist: { n: 0, cost: 0, extra: 0 }, man: { n: 0, cost: 0, extra: 0 }, model: { n: 0, cost: 0, extra: 0 }, none: { n: 0, cost: 0, extra: 0 } } };
  const rep = { grossU: 0, grossTL: 0, cancelU: 0, cancelTL: 0, retU: 0, retTL: 0, pendU: 0, pendTL: 0, discTL: 0, netU: 0, netTL: 0, noGross: 0 };
  for (const ord of o.results) for (const l of JSON.parse(ord.lines || '[]')) {
    if (!l.qty) continue; const f = l.fin || {}; const unitG = (f.gross ?? f.revenue ?? 0) / l.qty, unitR = (f.revenue ?? 0) / l.qty;
    if ((f.gross === null || f.gross === undefined) && ord.channel !== 'shopify') rep.noGross++; // Shopify'da brüt tutar ayrıca okunmaz
    rep.grossU += l.qty; rep.grossTL += unitG * l.qty;
    if (l.status === 'cancelled') { rep.cancelU += l.qty; rep.cancelTL += unitG * l.qty; continue; }
    const rq = Math.min(l.qty, rets.get(ord.id + '|' + l.pkey) || 0), pq = Math.min(l.qty - rq, pend.get(ord.id + '|' + l.pkey) || 0);
    rep.retU += rq; rep.retTL += unitG * rq; rep.pendU += pq; rep.pendTL += unitG * pq;
    rep.discTL += (unitG - unitR) * (l.qty - rq);
    rep.netU += l.qty - rq; rep.netTL += unitR * (l.qty - rq);
  }
  for (const k in rep) rep[k] = Math.round(rep[k] * 100) / 100;
  const byProduct = new Map(), byOrder = [], missingCostSkus = new Set();
  for (const ord of o.results) {
    const allLines = JSON.parse(ord.lines || '[]');
    const lines = allLines.filter(l => l.status !== 'cancelled');
    // Tedarik edememe (satıcı iptali): gönderideki iptal edilen ürünlerin net tutarına göre ceza tahmini
    const unsPk = new Map();
    for (const l of allLines) if (l.status === 'cancelled' && l.fin && l.fin.uns) { const pk = String(l.key).split('|')[0]; unsPk.set(pk, (unsPk.get(pk) || 0) + Math.max(Number(l.fin.gross) || 0, Number(l.fin.revenue) || 0)); } /* ceza basamağı Trendyol birim fiyatından (indirimsiz) */
    const ordOld = ord.date && Date.now() - Date.parse(ord.date) > PEN_TTL; let unsPenalty = 0, penRaw = 0; const penN = []; for (const v of unsPk.values()) penRaw += penaltyFor(v); /* penRaw: 15 gün kuralı uygulanmamış tahmin (yalnız mutabakat karşılaştırması için) */ if (!ordOld) for (const v of unsPk.values()) { /* 15 günde Trendyol faturası gelmediyse ceza kesilmedi sayılır */ unsPenalty += penaltyFor(v); penN.push(`Tedarik edememe (iptal) · ürün ${r2(v)} TL → ${penaltyFor(v)} TL`); }
    if (unsPenalty) sum.unsOrders = (sum.unsOrders || 0) + 1;
    if (!lines.length) {
      if (!unsPenalty) continue;
      const mo0 = miscByOrder.get(ord.order_no); const pen = mo0 ? mo0.amount : unsPenalty;
      sum.penalty += pen; sum.profit -= pen; if (mo0) sum.penaltyActual++; else sum.penaltyEst++;
      byOrder.push({ pkeys: [...new Set(allLines.map(l => l.pkey))].slice(0, 5), cname: cnames.get(ord.order_no) || "", q: allLines.map(l => l.sku + " " + (l.name || "")).join(" ").slice(0, 400), id: ord.id, orderNo: ord.order_no, channel: ord.channel, date: ord.date, actual: !!mo0, penaltyEst: !mo0, penaltyTypes: mo0 ? mo0.types.slice(0, 4) : ['Tedarik edememe'], cargoInfo: 'Tedarik edilemedi (iptal)', revenue: 0, commission: 0, cargo: 0, retCargo: 0, penalty: R2(pen), service: 0, stopaj: 0, cost: 0, profit: R2(-pen), units: 0, retUnits: 0 });
      const l0 = allLines.find(l => l.fin && l.fin.uns) || allLines[0];
      let bp = byProduct.get(l0.pkey); if (!bp) { const pr = prods.get(l0.pkey); bp = { key: l0.pkey, sku: l0.sku, name: (pr && pr.name) || l0.name, image: pr ? pr.image : '', costKnown: !!(pr && pr.cost !== null), ...blank(), orders: 0 }; byProduct.set(l0.pkey, bp); }
      bp.penalty += pen; bp.profit -= pen;
      continue;
    }
    const ch = ord.channel, mk = MARKETPLACES.has(ch);
    const rows = [];
    for (const l of lines) {
      const retQ = Math.min(l.qty, rets.get(ord.id + '|' + l.pkey) || 0); const qty = Math.max(0, l.qty - retQ);
      const pr = prods.get(l.pkey); const unitCost = pr && pr.cost !== null && pr.cost !== undefined ? pr.cost : null;
      const f = l.fin; const unitRev = f && Number.isFinite(f.revenue) && l.qty ? f.revenue / l.qty : null;
      if (unitRev === null) sum.missingPrice++;
      if (unitCost === null && qty) { sum.missingCost++; missingCostSkus.add(l.sku); }
      const revenue = (unitRev || 0) * qty;
      const commission = f && f.rate !== null && f.rate !== undefined ? revenue * f.rate / 100 : 0;
      const vat = f && f.vat !== null && f.vat !== undefined ? f.vat : 20;
      const stopaj = mk ? revenue / (1 + vat / 100) * fee.stopaj / 100 : 0;
      const dq = Math.min(retQ, defQ.get(ord.id + '|' + l.pkey) || 0), kq = Math.min(retQ, keptQ.get(ord.id + '|' + l.pkey) || 0), bq = Math.min(retQ - kq, brokeQ.get(ord.id + '|' + l.pkey) || 0), mq = Math.min(retQ - kq, missQ.get(ord.id + '|' + l.pkey) || 0);
      if (unitCost === null && !qty && kq) { sum.missingCost++; missingCostSkus.add(l.sku); }
      rows.push({ l, qty, retQ, dq, kq, mq, full: (unitRev || 0) * l.qty, revenue, commission, stopaj, cost: (unitCost || 0) * (qty + kq + bq), pr });
    }
    const pkgs = new Map();
    for (const x of rows) { const pk = String(x.l.key).split('|')[0] || 'x'; const g = pkgs.get(pk) || { amount: 0, desi: null, carrier: null, ret: 0, und: false, defVal: 0, fast: false, ship: null, L: [] }; const f = x.l.fin || {}; if (f.fast) g.fast = true; if (f.intl) g.intl = true; if (f.ship && (!g.ship || f.ship < g.ship)) g.ship = f.ship; if (x.l.status !== 'cancelled') { g.L.push({ pkey: x.l.pkey, qty: Number(x.l.qty) || 0 }); (g.N = g.N || []).push(`${Number(x.l.qty) || 0} × ${(x.pr && x.pr.name) || x.l.name || x.l.sku || ''}`); } g.amount += (f.paid !== null && f.paid !== undefined ? f.paid : (f.revenue || 0)); g.ret += x.retQ - (x.kq || 0) - (x.mq || 0); if (x.dq && x.l.qty) { g.defVal += Math.max(Number(f.gross) || 0, x.full) * x.dq / x.l.qty; /* ceza basamağı Trendyol'un birim fiyatından (indirimsiz), iade sonrası sıfırlanmış tutardan değil */ if (!g.defNote) g.defNote = defNote.get(ord.id + '|' + x.l.pkey) || ''; g.defAt = Math.max(g.defAt || 0, defAt.get(ord.id + '|' + x.l.pkey) || 0); } if (f.und || undOrders.has(ord.id)) g.und = true; if (f.desi) g.desi = f.desi; else if (f.desi0) g.desi0 = true; if (f.dlv) g.dlv = true; if (f.late) g.late = true; if (f.carrier) g.carrier = f.carrier; pkgs.set(pk, g); }
    let cargo = 0, retCargo = 0, penalty = 0, shReal = false, shInc = 0, undel = false, ptFee = 0, ptTxt = '';
    const cargoInfo = [];
    if (ch === 'trendyol') for (const g of pkgs.values()) { /* Teslim edilmemiş pakette Trendyol'un yazdığı desi ön bilgidir (kargoya verildiğinde de henüz ölçülmemiş olabilir): tahmin kullanılır. Teslim edilince (ya da 5 günü geçince) Trendyol'un rakamı gerçek sayılır; kargo faturası gelince zaten faturadaki tutar kullanılır */ const measured = !!g.dlv || (Date.now() - (Date.parse(ord.date || '') || Date.now()) > 5 * 86400000); if (!measured && (g.desi || g.desi0)) { g.pre = g.desi0 && !g.desi ? 0 : g.desi; g.desi = null; g.desi0 = false; } if (!g.desi && g.desi0) g.desi = 0.001; /* Trendyol açıkça 0 desi yazdı: gerçek, 0–2 desi fiyatı */ if (!g.desi) { const e = DM ? DM.est(g.L) : { v: 1, how: 'veri yok, 1 sayıldı', m: 'none' }; g.desiEst = e; } const c = tyCargo(fee, g.amount, g.desi || (g.desiEst && g.desiEst.v), g.carrier, g.late);
      if (c.tier === 3 && !c.flat && g.L.length) { const de = sum.desiEst[g.desi ? 'real' : (g.desiEst.m || 'none')]; de.n++; de.cost = r2(de.cost + c.cost); if (!g.desi) { de.extra = r2(de.extra + c.cost - tyCargo(fee, g.amount, 1, g.carrier).cost); if ((sum.desiList = sum.desiList || []).length < 300) sum.desiList.push({ id: ord.id, no: ord.order_no, date: ord.date, items: (g.N || []).join(', ').slice(0, 300), desi: c.desi, how: g.desiEst.how, m: g.desiEst.m, cost: c.cost }); } } cargo += c.cost;
      // İade paketleri barem desteğinden yararlanmaz: dönüş kargosu desi fiyatından; teslim edilemeyende yalnızca taşıyıcının başarısız teslimat ek bedeli (desi fiyatının yüzdesi, barem değil)
      if (g.ret) retCargo += g.und ? Math.round(tyDesiPrice(fee, g.desi || (g.desiEst && g.desiEst.v), g.carrier) * failPct(g.carrier) * 100) / 100 : tyDesiPrice(fee, g.desi || (g.desiEst && g.desiEst.v), g.carrier);
      if (g.defVal > 0 && !defOrd.has(ord.id)) penRaw += penaltyFor(g.defVal);
      if (g.defVal > 0 && !defOrd.has(ord.id) && !(g.defAt && Date.now() - g.defAt > PEN_TTL)) { const pv = penaltyFor(g.defVal), nt = String(g.defNote || '').toLocaleLowerCase('tr-TR'); penalty += pv; penN.push(`${MISSING_RE.test(nt) ? 'Eksik ürün' : /yanlış ürün|yanlis urun/.test(nt) ? 'Yanlış ürün' : 'Kusurlu ürün'} iadesi${g.defNote ? ` (sebep: ${g.defNote.replace(/^Trendyol otomatik onayladı[^·]*·\s*/, '')})` : ''} · ürün ${r2(g.defVal)} TL → ${pv} TL`); } cargoInfo.push(c.tier === 1 ? '0–199,99 TL baremi' + (c.late ? ' · Tablo 2 (geç kargolandı)' : '') : c.tier === 2 ? '200–349,99 TL baremi' + (c.late ? ' · Tablo 2 (geç kargolandı)' : '') : c.flat ? '350 TL üzeri sabit' : `${CARRIER_NAMES[c.carrier]} · ${g.desi0 && g.desi === 0.001 ? '0 desi' : c.desi + ' desi'}${g.desi ? ' (Trendyol)' : ' (tahmin: ' + (g.desiEst ? g.desiEst.how : '1 sayıldı') + (g.pre != null ? ` · Trendyol şu an ${g.pre} desi diyor, teslimde kesinleşir` : '') + ')'}`); if (c.tier === 3 && !c.flat) { sum.desiOrders++; if (!g.desi) sum.desiMissing++; if (c.noTable) sum.noDesiTable = true; } }
    else if (ch === 'shopify' && rows.some(x => x.qty > 0 || x.retQ > 0)) {
      // Shopify kuralları: 700 TL altı müşteri 100 TL kargo öder; kapıda nakit +50 TL, kapıda kart +100 TL (müşteriden). Gider: kargo firmasının ücreti
      const no = String(ord.order_no || '').replace(/\D/g, ''), bk = bkMap.get(no), pay = shPay.get(no), post = String(ord.date || '') >= SURAT_DIRECT_FROM && !(bk && bk.fee !== null && bk.fee !== undefined) && !bkMark.has(no); // Basit Kargo ücreti olan sipariş tarihi ne olursa olsun Basit Kargo
      const gross = rows.reduce((a, x) => a + x.full, 0);
      let cod = null, card = false; if (bk && !post) { cod = !!bk.cod; card = bk.cod_type === 'CREDIT_CARD'; } else if (pay) { cod = !!pay.cod; card = !!pay.card; } if (ptLinkNo.has(no)) { cod = false; card = false; } // PayTR'den kartla ödendiği elle eşlendi
      const shKnown = !!pay && pay.total !== null && pay.total !== undefined && pay.subtotal !== null && pay.subtotal !== undefined; // Shopify'ın gerçek tutarı: toplam − ürünler = müşteriden alınan kargo + hizmet bedeli
      const shExtra = shKnown ? Math.max(0, r2(Number(pay.total) - Number(pay.subtotal))) : null;
      const shipInc = shKnown ? 0 : (gross > 0 && gross < SH_FREE_SHIP ? SH_SHIP_FEE : 0), codInc = shKnown ? 0 : (cod ? (card ? SH_COD_CARD : SH_COD_CASH) : 0); shInc = shKnown ? shExtra : shipInc + codInc;
      const pm = cod === null ? 'ödeme yöntemi bilinmiyor (online sayıldı)' : cod ? (card ? 'kapıda kart' : 'kapıda nakit') : 'online';
      if (ptSelf.has(no)) { ptTxt = ' · ödeme PayTR dışı alındı (komisyon yok)'; } else if (cod === false || (cod === null && pay)) { const m = ptFind(no, r2(gross + shInc), trDay(Date.parse(ord.date)), pay && pay.tx ? String(pay.tx).split(' ') : null); if (m && m.kesinti !== null) { ptFee = r2(m.kesinti); ptTxt = ` · PayTR komisyonu ${ptFee} TL`; } else if (ptRate > 0) { ptFee = r2((gross + shInc) * ptRate / 100); ptTxt = ` · PayTR komisyonu tahmini %${r2(ptRate)} (${ptFee} TL)`; } }
      const incTxt = shInc ? (shKnown ? ` · müşteriden kargo/hizmet bedeli ${shInc} TL satışa eklendi (Shopify)` : ` · müşteriden ${[shipInc ? 'kargo ' + shipInc + ' TL' : '', codInc ? 'kapıda ödeme ' + codInc + ' TL' : ''].filter(Boolean).join(' + ')} satışa eklendi (tahmini)`) : '';
      if (post) { // 17.10.2026 10:00 sonrası: anlaşmalı Sürat. Sürat raporu yüklendiyse gerçek ücret (KDV + posta vergisi dahil), yoksa tarife (+%2,35 posta vergisi sadece kargoya) + kapıda ödeme bedeli
        let d = 0, miss = 0; for (const x of rows) { const q = x.qty + x.retQ, dz = x.pr && Number(x.pr.desi_m) > 0 ? Number(x.pr.desi_m) : DM && x.l.pkey ? DM.unitOf(x.l.pkey) : (x.pr && Number(x.pr.desi) > 0 ? Number(x.pr.desi) : null); if (!dz) { miss++; d += q; } else d += dz * q; }
        const sc = srCost.get(no), real = sc && sc.cost !== null && sc.cost > 0;
        const desi = sc && sc.desi !== null ? Math.ceil(sc.desi) : dRound(d), base = real ? r2(sc.cost) : r2(suratDirectPrice(desi) * (1 + SURAT_POST_TAX) + srSmsFor(fee, ord.date, cod));
        if (sc && sc.undelivered) { // teslim edilemedi / iade: Sürat gidiş ücretini (kapıda ödeme bedeli dahil) + iade fark faturasını keser; müşteriden gelir yok
          undel = true; shReal = real; const out = real ? base : r2((suratDirectPrice(desi) + (cod ? suratDirectCod(gross + shInc) : 0)) * (1 + SURAT_POST_TAX) + srSmsFor(fee, ord.date, cod)), fk = srRetFark(desi); shInc = 0;
          cargo = r2(out + fk); cargoInfo.push(`TESLİM EDİLEMEDİ / İADE · gidiş ${real ? `${out} TL (Sürat gerçek ücret)` : `${out} TL (tarife + kapıda ödeme bedeli, tahmini)`} + Sürat iade fark faturası ${fk} TL · ${sc.durum || ''}`); }
        else { const cf = cod && !(real && sc.cost_all) ? suratDirectCod(gross + shInc) : 0; /* Sürat servisinden gelen ücret kapıda bedeli zaten içerir */ cargo = r2(base + cf); shReal = real ? cod !== null : (!miss && cod !== null);
          cargoInfo.push(`Sürat (anlaşmalı) · ${desi} desi${!real && miss ? ` (${miss} ürünün desisi yok, 1 sayıldı)` : ''}${desi > 20 ? ' · 20 desi üstü!' : ''} · ${real ? `gerçek ücret ${base} TL (Sürat raporu)` : `${suratDirectPrice(desi)} TL + %2,35 posta vergisi`}${cf ? ` + kapıda ödeme bedeli ${cf} TL` : ''} · ${pm}${incTxt}`); } }
      else if (bk && bk.fee !== null) { const cc = card && /s[üu]rat/i.test(bk.handler || '') ? r2((gross + shInc) * 0.045) : 0;
        cargo = r2(bk.fee + (bk.cod_fee || 0) + cc); shReal = true;
        cargoInfo.push(`Basit Kargo${bk.handler ? ' · ' + bk.handler : ''} · gerçek ücret${bk.cod_fee ? ' (kapıda ödeme bedeli ' + bk.cod_fee + ' TL dahil)' : ''}${cc ? ` + kart komisyonu %4,5 (${cc} TL)` : ''} · ${pm}${incTxt}`); }
      else { cargo = fee.cargoSh; cargoInfo.push(`Basit Kargo kaydı yok · sabit kargo ${fee.cargoSh} TL · ${pm}${incTxt}`); } }
    else if (ch === 'kristal' && rows.some(x => x.qty > 0 || x.retQ > 0)) {
      // Kristal Bardak: ciro = sipariş tutarı (kargo dahil, müşteriden ek ücret yok); her zaman kapıda nakit, anlaşmalı Sürat. PayTR ve Meta komisyonu yok
      const no = String(ord.order_no || '').replace(/\D/g, ''), gross = rows.reduce((a, x) => a + x.full, 0);
      let d = 0, miss = 0; for (const x of rows) { const q = x.qty + x.retQ, dz = x.pr && Number(x.pr.desi_m) > 0 ? Number(x.pr.desi_m) : (x.pr && Number(x.pr.desi) > 0 ? Number(x.pr.desi) : null); if (!dz) { miss++; d += q; } else d += dz * q; }
      const sc = srCost.get(no), real = sc && sc.cost !== null && sc.cost > 0;
      const desi = sc && sc.desi !== null ? Math.ceil(sc.desi) : dRound(d), base = real ? r2(sc.cost) : r2(suratDirectPrice(desi) * (1 + SURAT_POST_TAX) + srSmsFor(fee, ord.date, true));
      if (sc && sc.undelivered) { undel = true; shReal = real; const out = real ? base : r2((suratDirectPrice(desi) + suratDirectCod(gross)) * (1 + SURAT_POST_TAX) + srSmsFor(fee, ord.date, true)), fk = srRetFark(desi);
        cargo = r2(out + fk); cargoInfo.push(`TESLİM EDİLEMEDİ / İADE · gidiş ${real ? `${out} TL (Sürat gerçek ücret)` : `${out} TL (tarife + kapıda ödeme bedeli, tahmini)`} + Sürat iade fark faturası ${fk} TL · ${sc.durum || ''} · Kristal Bardak`); }
      else { const cf = !(real && sc.cost_all) ? suratDirectCod(gross) : 0; cargo = r2(base + cf); shReal = real;
        cargoInfo.push(`Sürat (anlaşmalı) · ${desi} desi${!real && miss ? ` (${miss} ürünün desisi yok, 1 sayıldı)` : ''} · ${real ? `gerçek ücret ${base} TL (Sürat)` : `${suratDirectPrice(desi)} TL + %2,35 posta vergisi`}${cf ? ` + kapıda ödeme bedeli ${cf} TL` : ''} · kapıda nakit · Kristal Bardak`); } }
    // Platform hizmet bedeli: sipariş saat <kesim> (15:00) öncesi geldiyse indirimli (Bugün Kargoda), sonrası normal. Fatura detayı gelince gerçeği yazılır.
    /* Trendyol kuralı: "Bugün Kargoda" etiketli ve sipariş günü kargoya verilen paket indirimli (15.06.2026'dan beri 5,99; öncesi 8,39), diğerleri normal. Henüz kargoya verilmediyse saat kesimine göre tahmin */
    const oLoc = ord.date ? new Date(Date.parse(ord.date) + TY_TZ) : null, ordHour = oLoc ? oLoc.getUTCHours() : 23, ordDay = oLoc ? oLoc.toISOString().slice(0, 10) : '';
    let service = 0, fastPk = 0; const svcN = [];
    const intlName = ch === 'trendyol' && INTL_HUB_RE.test(cnames.get(ord.order_no) || '');
    if (ch === 'trendyol') for (const g of pkgs.values()) { const itl = g.intl || intlName, f = !itl && g.fast && (g.ship ? g.ship === ordDay : ordHour < fee.serviceCutoff), fp = ordDay && ordDay < '2026-06-15' ? 8.39 : fee.serviceFast;
      service += f ? fp : fee.serviceTy; if (f) fastPk++;
      svcN.push(itl ? `normal ${fee.serviceTy} TL (yurtdışı sipariş, Bugün Kargoda indirimi yok)` : !g.fast ? `normal ${fee.serviceTy} TL (Bugün Kargoda değil)` : f ? `indirimli ${fp} TL (Bugün Kargoda${g.ship ? ', aynı gün kargoda' : ', henüz kargoda değil · saat ' + fee.serviceCutoff + ' öncesi'})` : `normal ${fee.serviceTy} TL (Bugün Kargoda ama ${g.ship ? g.ship.slice(8, 10) + '.' + g.ship.slice(5, 7) + ' kargoya verildi' : 'saat ' + fee.serviceCutoff + ' sonrası'})`); }
    service = r2(service); const svcEst0 = service; let svcOdd = 0;
    if (fastPk) sum.fastPkgs = (sum.fastPkgs || 0) + fastPk;
    const est = rows.reduce((a, x) => a + x.revenue, 0);
    let revenue = est + shInc, commission = rows.reduce((a, x) => a + x.commission, 0) + (ch === 'shopify' ? r2((est + shInc) * (fee.shComm || 0) / 100) + ptFee : 0); /* Shopify: Meta yardımcısının komisyonu (ciro × %) */ let actual = shReal, svcActual = false; // Shopify: satış tutarı Shopify'dan, kargo Basit Kargo'dan gerçekse sipariş gerçek sayılır
    const retUnits = rows.reduce((a, x) => a + x.retQ, 0);
    const fa = ch === 'trendyol' ? fin.get(ord.order_no) : null;
    const undelivered = retUnits > 0 && [...pkgs.values()].some(g => g.ret && g.und);
    const physRet = retUnits - rows.reduce((a, x) => a + (x.kq || 0), 0); // ürün müşteride kaldıysa dönüş kargosu yok
    let retCargoEst = physRet > 0 && !undelivered;
    /* Mutabakat: Trendyol'un gerçek tutarı geldiğinde bizim tahminle karşılaştırılır (sum.rec; farklıysa sipariş rc'de) */
    const rc = {}, REC = (key, act, est) => { const R = (sum.rec = sum.rec || {}), x = (R[key] = R[key] || { n: 0, act: 0, est: 0, diffN: 0, estN: 0 }); x.n++; x.act = r2(x.act + act); x.est = r2(x.est + est); if (Math.abs(act - est) >= 0.5) { x.diffN++; rc[key] = [r2(act), r2(est)]; } };
    const RECEST = (key) => { const R = (sum.rec = sum.rec || {}), x = (R[key] = R[key] || { n: 0, act: 0, est: 0, diffN: 0, estN: 0 }); x.estN++; };
    const commEst0 = commission, revEst0 = revenue, cargoEst0 = cargo, retEst0 = retCargo;
    if (ch === 'trendyol') { let gotRev = false, gotCargo = false, gotRet = false;
      if (fa && fa.revenue !== null && !retUnits) { gotRev = true; REC('rev', fa.revenue, revEst0); REC('comm', fa.commission || 0, commEst0); }
      if (fa && fa.cargo !== null) { gotCargo = true; REC('cargo', fa.cargo, cargoEst0); }
      if (fa && fa.ret_cargo !== null && fa.ret_cargo !== undefined && physRet) { gotRet = true; REC('ret', fa.ret_cargo, retEst0); }
      if (!gotRev && !retUnits) { RECEST('rev'); RECEST('comm'); } if (!gotCargo) RECEST('cargo'); if (!gotRet && physRet > 0 && !undelivered) RECEST('ret'); }
    if (fa) {
      // İade onaylanan siparişte ciro/komisyon satır verisinden (iade düşülmüş) hesaplanır; Trendyol ekstresi iadeyi geç yansıtabilir.
      if (fa.revenue !== null && !retUnits) { revenue = fa.revenue; commission = fa.commission || 0; actual = true; }
      if (fa.cargo !== null) { cargo = fa.cargo; actual = true; }
      if (fa.ret_cargo !== null && fa.ret_cargo !== undefined && physRet) { retCargo = fa.ret_cargo; retCargoEst = false; }
      const svMax = r2(fee.serviceTy * Math.max(1, pkgs.size) + 0.5); /* paket başı en çok 13,19: üstü hizmet bedeli olamaz (yurtdışı operasyon vb. ayrı fatura; Diğer kesintiler'de sayılıyor) */
      if (fa.service !== null && fa.service > svMax) { svcOdd = fa.service; }
      else if (fa.service !== null) { if (Math.abs(fa.service - svcEst0) >= 0.5) rc.svc = [r2(fa.service), svcEst0]; service = fa.service; svcActual = true; sum.svcChk = sum.svcChk || { act: 0, actTL: 0, estTL: 0, est: 0, estOnlyTL: 0 }; sum.svcChk.act++; sum.svcChk.actTL = r2(sum.svcChk.actTL + fa.service); sum.svcChk.estTL = r2(sum.svcChk.estTL + svcEst0); }
    }
    if (!physRet) retCargo = 0;
    if (ch === 'trendyol' && !svcActual && service) { sum.svcChk = sum.svcChk || { act: 0, actTL: 0, estTL: 0, est: 0, estOnlyTL: 0 }; sum.svcChk.est++; sum.svcChk.estOnlyTL = r2(sum.svcChk.estOnlyTL + service); }
    if (ch === 'shopify') { const rr = shRet.get(String(ord.order_no || '').replace(/\D/g, '')); if (rr && rr.cost) { retCargo = r2(retCargo + rr.cost); retCargoEst = false; } }
    if (undel) { revenue = 0; commission = 0; } // teslim edilemeyen: satış yok, komisyon yok
    /* Tamamen iade olan / teslim edilemeyen siparişte gidiş kargosu da iade kargosuna yazılır (Trendyol ve Shopify): iadelerin toplam kargo maliyeti tek satırda. Kısmi iadede gidiş kargosu Kargo'da kalır */
    if ((undel || (retUnits > 0 && rows.every(x => x.qty === 0))) && cargo) { retCargo = r2(retCargo + cargo); cargoInfo.push(`İade: gidiş kargosu ${r2(cargo)} TL iade kargosuna yazıldı`); cargo = 0; }
    { const D = ch === 'trendyol' ? defOrd.get(ord.id) : null; if (D && D.amt > 0) { const pv = penaltyFor(D.amt), nt = D.note.toLocaleLowerCase('tr-TR'); penRaw += pv;
      if (!(D.at && Date.now() - D.at > PEN_TTL)) { penalty += pv; penN.push(`${MISSING_RE.test(nt) || /eksik ürün/.test(nt) ? 'Eksik ürün' : /yanlış ürün/.test(nt) ? 'Yanlış ürün' : 'Kusurlu ürün'} iadesi (sebep: ${D.note}) · ürün ${r2(D.amt)} TL → ${pv} TL`); } } }
    penalty += unsPenalty;
    // Gerçek kesinti faturası (ceza, kupon vb.) varsa tahmin yerine o kullanılır
    const mo = ch === 'trendyol' ? miscByOrder.get(ord.order_no) : null;
    const penaltyEst = !mo && penalty > 0;
    if (ch === 'trendyol') { if (mo) REC('pen', mo.amount, penRaw); else if (penalty) RECEST('pen'); }
    if (mo) penalty = mo.amount;
    let stopaj = actual && est ? rows.reduce((a, x) => a + x.stopaj, 0) * (revenue / est) : rows.reduce((a, x) => a + x.stopaj, 0); const stopEst0 = r2(stopaj); let stopActual = false;
    if (ch === 'trendyol' && stopMap.has(ord.order_no)) { stopaj = stopMap.get(ord.order_no); stopActual = true; } /* Trendyol'un kestiği gerçek stopaj */
    if (ch === 'trendyol') { const SC = sum.stopChk = sum.stopChk || { act: 0, actTL: 0, estTL: 0, est: 0, estOnlyTL: 0 }; if (stopActual) { if (Math.abs(stopaj - stopEst0) >= 0.5) rc.stop = [r2(stopaj), stopEst0]; SC.act++; SC.actTL = r2(SC.actTL + stopaj); SC.estTL = r2(SC.estTL + stopEst0); } else if (stopaj) { SC.est++; SC.estOnlyTL = r2(SC.estOnlyTL + stopaj); } }
    const cost = undel ? 0 : rows.reduce((a, x) => a + x.cost, 0), units = rows.reduce((a, x) => a + x.qty, 0);
    // Paketleme: gönderilen her sipariş için sabit + gönderilen her ürün adedi için (iade dönse de düşmez)
    const shipped = units + retUnits; const pack = shipped > 0 && ch === 'kristal' ? (fee.packOrderKb || 0) + (fee.packUnitKb || 0) * shipped : shipped > 0 ? (ch === 'shopify' ? (fee.packOrderSh || 0) + (fee.packUnitSh || 0) * shipped : (fee.packOrder || 0) + (fee.packUnit || 0) * shipped) : 0; // Shopify ayrı paketleme ücreti
    const profit = revenue - commission - cargo - retCargo - penalty - service - stopaj - cost - pack;
    const oRes = { revenue, commission, cargo, retCargo, penalty, service, stopaj, cost, pack, profit, units, retUnits };
    add(sum, oRes); sum.orders++; if (actual) sum.actualOrders++; if (retUnits) { sum.retOrders++; if (retCargoEst && retCargo) sum.retCargoEst++; if (undelivered) sum.undOrders++; }
    if (penalty) { if (penaltyEst) sum.penaltyEst++; else sum.penaltyActual++; }
    if (rows.some(x => x.dq)) sum.defOrders++;
    byOrder.push({ pkeys: [...new Set(lines.map(l => l.pkey))].slice(0, 5), cname: cnames.get(ord.order_no) || '', q: lines.map(l => { const pr = prods.get(l.pkey); return l.sku + ' ' + (l.name || '') + ' ' + ((pr && pr.barcode) || ''); }).join(' ').slice(0, 400), id: ord.id, orderNo: ord.order_no, channel: ch, date: ord.date, actual, svcActual, penInfo: penN.join(' + '), ...(Object.keys(rc).length ? { rc } : {}), stopActual, stopInfo: ch === 'trendyol' ? (stopActual ? `Trendyol stopajı ${r2(stopaj)} TL · hesap ${stopEst0} TL` : `Hesap: KDV hariç satış × %${fee.stopaj}`) : '', svcEst: svcEst0, svcInfo: ch === 'trendyol' ? (svcOdd ? `Tahmin ${svcEst0} TL · Trendyol detayındaki ${r2(svcOdd)} TL hizmet bedeli olamaz (yurtdışı/diğer bedel), Diğer kesintiler'de sayılıyor` : svcActual ? `Trendyol faturası ${r2(service)} TL · tahmin ${svcEst0} TL` : svcN.join(' + ')) : '', retCargoEst, undelivered, penaltyEst, kept: rows.some(x => x.kq), penaltyTypes: mo ? mo.types.slice(0, 4) : null, commInfo: ch === 'shopify' ? `Meta yardımcısı %${fee.shComm || 0}${ptTxt}` : '', cargoInfo: fa && fa.cargo !== null ? 'Trendyol kargo faturası' : cargoInfo.join(', '), ...Object.fromEntries(Object.entries(oRes).map(([k, v]) => [k, R2(v)])) });
    // sipariş kesintilerini ürünlere satış payına göre dağıt
    // Kargo/hizmet gibi sipariş masrafları, iade edilenler dahil tüm sipariş üzerinden paylaştırılır (iade edilen ürün zararı kendisine yazılır)
    const fullTot = rows.reduce((a, x) => a + x.full, 0), qtyTot = rows.reduce((a, x) => a + x.l.qty, 0) || 1;
    const rv = (x) => x.l.qty ? x.full * x.retQ / x.l.qty : 0, retTot = rows.reduce((a, x) => a + rv(x), 0), retQTot = rows.reduce((a, x) => a + x.retQ, 0) || 1;
    const dv = (x) => x.l.qty ? x.full * x.dq / x.l.qty : 0, dTot = rows.reduce((a, x) => a + dv(x), 0);
    // Tedarik edilemeyen ürünün cezası o ürüne yazılır (tahminse)
    const unsAlloc = !mo && unsPenalty ? unsPenalty : 0;
    if (unsAlloc) { const l0 = allLines.find(l => l.status === 'cancelled' && l.fin && l.fin.uns); let bp = byProduct.get(l0.pkey); if (!bp) { const pr = prods.get(l0.pkey); bp = { key: l0.pkey, sku: l0.sku, name: (pr && pr.name) || l0.name, image: pr ? pr.image : '', costKnown: !!(pr && pr.cost !== null), ...blank(), orders: 0 }; byProduct.set(l0.pkey, bp); } bp.penalty += unsAlloc; bp.profit -= unsAlloc; }
    for (const x of rows) {
      const share = est ? x.revenue / est : 0, fshare = fullTot ? x.full / fullTot : x.l.qty / qtyTot;
      const k = x.l.pkey; let bp = byProduct.get(k);
      if (!bp) { bp = { key: k, sku: x.l.sku, barcode: (x.pr && x.pr.barcode) || '', name: (x.pr && x.pr.name) || x.l.name, image: x.pr ? x.pr.image : '', costKnown: !!(x.pr && x.pr.cost !== null), ...blank(), orders: 0 }; byProduct.set(k, bp); }
      const lr = revenue * share, lc = commission * share, ls = stopaj * share;
      const res = { revenue: lr, commission: lc, cargo: cargo * fshare, retCargo: retCargo * (retTot ? rv(x) / retTot : x.retQ / retQTot), penalty: (penalty - unsAlloc) * (dTot ? dv(x) / dTot : fshare), service: service * fshare, stopaj: ls, cost: x.cost, pack: pack * (x.l.qty / qtyTot), units: x.qty, retUnits: x.retQ };
      res.profit = lr - lc - res.cargo - res.retCargo - res.penalty - res.service - ls - x.cost - res.pack;
      add(bp, res); bp.orders++;
    }
  }
  const isAd = (t) => /reklam|ads/i.test(String(t || ''));
  // Sistemin iade nedeninden / iptal durumundan zaten tahmin ettiği ceza türleri, siparişe bağlanamadıysa ikinci kez düşülmez
  const isEstPen = (t) => ESTIMATED_PEN_RE.test(String(t || '').toLocaleLowerCase('tr-TR'));
  const penInvoices = miscFree.filter(x => isEstPen(x.type)).reduce((a, x) => a + (x.amount || 0), 0);
  for (let i = miscFree.length - 1; i >= 0; i--) if (isEstPen(miscFree[i].type)) miscFree.splice(i, 1);
  sum.penInvoices = R2(penInvoices);
  sum.ads = adRows.reduce((a, x) => a + (x.amount || 0), 0); sum.adDays = adRows.length;
  // Günlük reklam girişi varsa reklam faturaları ayrıca düşülmez (çift sayılmasın); yoksa faturalar fatura tarihine göre düşülür
  const adInvoices = miscFree.filter(x => isAd(x.type)).reduce((a, x) => a + (x.amount || 0), 0);
  const adTracked = ((adAnyR.results[0] || {}).n || 0) > 0; // günlük reklam takibi varsa faturalar hiçbir dönemde ayrıca düşülmez (günler toplamı = ay)
  const otherFees = miscFree.filter(x => !(adTracked && isAd(x.type))).map(x => ({ type: x.type, amount: R2(x.amount || 0), n: x.n }));
  sum.otherFees = otherFees.reduce((a, x) => a + x.amount, 0); sum.adInvoices = R2(adInvoices);
  // Elle girilen işletme giderleri (paketleme malzemesi vb.): girildiği günün gideri
  // Marka: Kristal Bardak giderleri sadece Kristal Bardak'tan, Lilya Home giderleri sadece Lilya Home'dan düşer (liste ikisini de gösterir)
  const myB = ch0 === 'kristal' ? 'kb' : 'lh';
  const expenses = expR.results.map(x => ({ id: x.id, day: x.day, name: x.name, amount: R2(x.amount || 0), kind: x.kind === 'gelir' ? 'gelir' : 'gider', brand: x.brand === 'kb' ? 'kb' : 'lh' }));
  // Günlük sabit gider / gelir: dönemdeki her güne (başlangıç–bitiş arası) yazılır
  let recurring = [];
  try {
    if (ch0 && ch0 !== 'kristal') throw 0; // kanal seçiliyken günlük sabit giderler yazılmaz (Kristal Bardak: kendi sabit giderleri)
    const { results: rr } = await env.DB.prepare('SELECT * FROM recurring WHERE start_day <= ?2 AND (end_day IS NULL OR end_day >= ?1) ORDER BY id').bind(dayFrom, dayTo).all();
    for (const x of rr) { const a = x.start_day > dayFrom ? x.start_day : dayFrom, b = x.end_day && x.end_day < dayTo ? x.end_day : dayTo;
      const days = Math.max(0, Math.round((dayStartTR(b) - dayStartTR(a)) / 86400000) + 1); if (!days) continue;
      const kind = x.kind === 'gelir' ? 'gelir' : 'gider';
      if (x.brand === 'kb') continue; const br = 'lh';
      recurring.push({ id: x.id, name: x.name, daily: R2(x.amount || 0), kind, start: x.start_day, end: x.end_day || null, days, brand: br });
      expenses.push({ id: 'r' + x.id, day: b, name: `${x.name} (günlük × ${days} gün)`, amount: R2((x.amount || 0) * days), kind, recurring: true, brand: br }); }
  } catch (e) {}
  sum.expenses = expenses.filter(x => x.kind === 'gider' && x.brand === myB).reduce((a, x) => a + x.amount, 0);
  sum.extraIncome = R2(expenses.filter(x => x.kind === 'gelir' && x.brand === myB).reduce((a, x) => a + x.amount, 0));
  sum.kbExp = R2(expenses.filter(x => x.brand === 'kb').reduce((a, x) => a + (x.kind === 'gelir' ? -x.amount : x.amount), 0)); // ana sayfa Kristal Bardak sütunu için (net gider)
  /* Kusurlu / ziyan: 'Kusurlu ürün düş' ile stoktan düşülenlerin alış maliyeti, düşüldüğü gün gider (geri alınanlar düşülür) */
  sum.waste = 0; sum.wasteList = []; if (!ch0) try { const { results: W } = await env.DB.prepare(`SELECT t, pkey, sku, name, delta, note FROM moves WHERE t >= ?1 AND t < ?2 AND ((note LIKE 'Kusurlu/ziyan%' AND delta < 0) OR (note LIKE 'Kusurlu düşümü geri alındı%' AND delta > 0)) ORDER BY t DESC LIMIT 2000`).bind(from, to).all();
    for (const m of W) { const pr = prods.get(m.pkey), uc = pr && pr.cost !== null && pr.cost !== undefined ? Number(pr.cost) : 0, v = R2(-m.delta * uc); sum.waste += v; if (sum.wasteList.length < 300) sum.wasteList.push({ t: m.t, name: (pr && pr.name) || m.name || m.sku || '', qty: -m.delta, unit: uc, amount: v, note: String(m.note || '').replace(/^Kusurlu\/ziyan · /, '').slice(0, 120), noCost: !uc }); } sum.waste = R2(sum.waste); } catch (e) {}
  /* Tedarikçi iade faturaları: fatura tarihinde gelir (stoktan bağımsız) */
  sum.supRet = 0; sum.supRetList = []; if (!ch0) try { const { results: SR } = await env.DB.prepare(`SELECT id, supplier, date, amount, note, items FROM sup_mov WHERE deleted=0 AND kind='iade' AND date >= ?1 AND date <= ?2 ORDER BY date DESC LIMIT 500`).bind(dayFrom, dayTo).all();
    for (const m of SR) { sum.supRet += Number(m.amount) || 0; let it = []; try { it = JSON.parse(m.items || '[]'); } catch (e) {} sum.supRetList.push({ supplier: m.supplier, date: m.date, amount: R2(Number(m.amount) || 0), note: m.note || '', items: it }); } sum.supRet = R2(sum.supRet); } catch (e) {}
  sum.compensation = R2(Math.abs(compensation)); sum.profit -= sum.otherFees + sum.ads + sum.expenses + sum.waste; sum.profit += sum.supRet; sum.profit += sum.compensation + sum.extraIncome;
  const round = (o) => { for (const k in o) if (typeof o[k] === 'number' && !Number.isInteger(o[k])) o[k] = R2(o[k]); return o; };
  for (const bp of byProduct.values()) if (!prods.has(bp.key)) bp.orphan = true; // ürün silinmiş: satış hiçbir ürüne bağlı değil
  const products = [...byProduct.values()].map(round).map(x => ({ ...x, margin: x.revenue ? R2(x.profit / x.revenue * 100) : null }));
  /* Beklenen iade karşılığı: son 30 günün iadesi henüz gelmemiş Trendyol siparişlerine, olgun (30+ gün) siparişlerdeki iade oranıyla tahmini iade zararı. Kâra eklenmez, ayrıca gösterilir. */
  if (!ch0 || ch0 === 'trendyol') try { const D = 86400000, now = Date.now(), rs = (await reportStart(env)) || '2026-10-01', mFrom = iso(dayStartTR(rs)), mTo = iso(now - 30 * D);
    let rate = null, basis = 0, prov = 0, provN = 0;
    if (mTo > mFrom) { const a = await env.DB.prepare(`SELECT COUNT(*) n, SUM(CASE WHEN id IN (SELECT order_id FROM returns WHERE channel='trendyol' AND (status='accepted' OR ext_status='Accepted')) THEN 1 ELSE 0 END) r FROM orders WHERE channel='trendyol' AND status<>'cancelled' AND date >= ?1 AND date < ?2`).bind(mFrom, mTo).first(); basis = Number(a && a.n) || 0; if (basis >= 100) rate = (Number(a.r) || 0) / basis; }
    if (rate !== null) { const RO = byOrder.filter(x => x.channel === 'trendyol' && x.retUnits > 0), extra = RO.length ? RO.reduce((t, x) => t + (x.retCargo || 0) + (x.penalty || 0), 0) / RO.length : 150, lim = iso(now - 30 * D);
      for (const x of byOrder) { if (x.channel !== 'trendyol' || x.retUnits || !(x.revenue > 0) || String(x.date || '') < lim) continue; const keep = (x.revenue || 0) - (x.commission || 0) - (x.stopaj || 0) - (x.cost || 0); prov += rate * (Math.max(0, keep) + extra); provN++; }
      sum.retProv = { rate: R2(rate * 100), basis, n: provN, amount: R2(prov), extra: R2(extra), final: R2(sum.profit - prov) }; } else sum.retProv = { basis, insufficient: true };
  } catch (e) {}
  round(sum); sum.margin = sum.revenue ? R2(sum.profit / sum.revenue * 100) : null;
  mark('cpu'); PERF_LAST = { ...TM, orders: o.results.length };
  return { channel: ch0 || '', from, to, fees: fee, summary: sum, report: rep, otherFees, expenses, ads: adRows.map(x => ({ day: x.day, channel: x.channel, amount: R2(x.amount || 0), source: x.source })), products, orders: byOrder, recurring, missingCostSkus: [...missingCostSkus].slice(0, 300) };
}

async function computePricing(env) {
  const fee = await loadFees(env);
  const { results } = await env.DB.prepare(`SELECT key, sku, name, image, cost, ty_price, ty_comm, ty_vat, desi, qty FROM products WHERE ty_price IS NOT NULL AND EXISTS(SELECT 1 FROM json_each(products.channels) WHERE value='trendyol') ORDER BY name`).all();
  const R2 = (n) => Math.round(n * 100) / 100;
  const items = results.map(p => {
    const price = p.ty_price, minQ = minQtyFor(price), order = price * minQ;
    const desiTotal = (p.desi || 1) * minQ;
    const cg = tyCargo(fee, order, desiTotal);
    const commission = p.ty_comm !== null ? order * p.ty_comm / 100 : 0;
    const stopaj = order / (1 + (p.ty_vat ?? 20) / 100) * fee.stopaj / 100;
    const cost = p.cost !== null ? p.cost * minQ : null;
    const profit = cost === null ? null : order - commission - cg.cost - fee.serviceTy - stopaj - cost;
    return { key: p.key, sku: p.sku, name: p.name, image: p.image, qty: p.qty, price, minQty: minQ, order: R2(order), commRate: p.ty_comm, commission: R2(commission), cargo: R2(cg.cost), cargoTier: cg.tier, desi: p.desi, desiKnown: !!p.desi, service: fee.serviceTy, stopaj: R2(stopaj), cost: cost === null ? null : R2(cost), unitCost: p.cost, profit: profit === null ? null : R2(profit), perUnit: profit === null ? null : R2(profit / minQ), margin: profit === null || !order ? null : R2(profit / order * 100) };
  });
  return { fees: fee, items, noDesiTable: fee.desiMode && !fee.desiTable.length };
}

/* ---------- API ---------- */
function mapOrder(r) { return { cname: r.cname || '', id: r.id, channel: r.channel, orderNo: r.order_no, date: r.date, status: r.status, source: r.source, baseline: !!r.baseline, lines: JSON.parse(r.lines || '[]') }; }
function mapReturn(r) { return { inspect: r.inspect || null, inspOk: r.insp_ok ?? null, kept: !!r.kept, outDesi: Number(r.o_desi) > 0 ? Number(r.o_desi) : null, autoAt: r.auto_at || null, retDesi: r.desi || r.f_ret_desi || null, retCargo: r.f_ret_cargo ?? null, claimId: r.claim_id && r.claim_id !== '-' ? r.claim_id : null, canTy: !!(r.item_id && r.claim_id && r.claim_id !== '-'), customer: r.customer || '', amount: r.amount === null || r.amount === undefined ? null : r.amount, reason: r.reason || '', cnote: r.cnote || '', cargo: r.cargo || '', cargoLink: r.cargo_link || '', extAt: r.ext_at || null, id: r.id, channel: r.channel, orderNo: r.order_no, orderId: r.order_id, lineKey: r.line_key, pkey: r.pkey, sku: r.sku, name: r.name, qty: r.qty, status: r.status, source: r.source, note: r.note, extStatus: r.ext_status, createdAt: r.created_at, decidedAt: r.decided_at }; }
function mapProduct(r) { return { mto: r.mto === 1, setNo: r.set_no === 1, hideOut: r.hide_out === 1, lblClosed: r.lbl_closed === 1, set: BUNDLES.get(r.key) || null, code: r.code || '', merged: r.merged_into || null, passive: r.all_passive !== undefined && r.all_passive !== null ? !!r.all_passive : r.ty_passive === 1 && !JSON.parse(r.channels || '[]').some(c => c !== 'trendyol'), sameDay: r.same_day === 1, buyUrl: r.buy_url || '', id: r.key, sku: r.sku, name: r.name, barcode: r.barcode, image: r.image, channels: JSON.parse(r.channels || '[]'), qty: r.qty, cost: r.cost, desiM: r.desi_m === undefined ? null : r.desi_m, desiTy: r.desi === undefined ? null : r.desi, min: r.min, tyQty: r.ty_qty === undefined ? null : r.ty_qty, createdAt: r.created_at, updatedAt: r.updated_at }; }
function mapMove(r) { return { id: r.id, t: r.t, key: r.pkey, sku: r.sku, name: r.name, delta: r.delta, after: r.after, type: r.type, channel: r.channel, ref: r.ref, note: r.note }; }
async function syncInfo(env) {
  const s = await getSettings(env, ['ticker_text', 'ticker_mode', 'fee_cargo_t1b', 'fee_cargo_t2b', 'report_start', 'rev', 'started_at', 'auto_accept', 'ty_ok', 'ty_err', 'ty_prod_done', 'last_import', 'ty_prod_initial', 'ty_push', 'ty_push_at', 'ty_push_count', 'ty_push_err', 'ty_push_fail', 'fee_cargo_t1', 'fee_cargo_t2', 'fee_cargo_t3', 'cargo_desi_mode', 'desi_table', 'desi_tables', 'desi_learned', 'fee_service_ty', 'fee_cargo_sh', 'fee_sh_comm', 'sr_sms_fee', 'sr_sms_until', 'fee_pack_order_sh', 'fee_pack_unit_sh', 'fee_pack_order_kb', 'fee_pack_unit_kb', 'fee_pack_order', 'fee_pack_unit', 'stopaj', 'fin_at', 'fin_err', 'fin_backfill_day', 'fin_stat', 'fin_cargo_check', 'ty_diag', 'cron_gaps', 'fee_service_fast', 'service_cutoff', 'barem_max_desi', 'perf_profit', 'qna_waiting', 'qna_err', 'usage_avg', 'hook_id', 'hook_at', 'hook_err', 'fin_det_at']);
  let usage = null; try { usage = await usageGuard(env, false); } catch (e) {}
  // Trendyol'da yeni (Created) ve işleme alınan (Picking) paketler
  let newOrders = { n: 0, u: 0 };
  try { const r = await env.DB.prepare(`SELECT COUNT(DISTINCT order_no) n, COALESCE(SUM(units),0) u FROM audit_pkg WHERE status IN ('Created','Picking') AND day >= ?1`).bind(trDay(Date.now() - 30 * 86400000)).first(); if (r) newOrders = { n: r.n || 0, u: r.u || 0 }; } catch (e) {}
  try { const r = await env.DB.prepare(`SELECT COUNT(*) n FROM sh_unf WHERE data IS NOT NULL AND data <> '{}'`).first(); newOrders.sh = r ? r.n || 0 : 0; } catch (e) {} // Shopify: gönderilmemiş siparişler
  // Uyarı bandı: bir günden eski bekleyen Trendyol paketleri, takip no'su gelmemiş Sürat barkodları (son 14 gün)
  try { const r = await env.DB.prepare(`SELECT COUNT(DISTINCT order_no) n FROM audit_pkg WHERE status IN ('Created','Picking') AND day >= ?1 AND day < ?2`).bind(trDay(Date.now() - 30 * 86400000), trDay(Date.now() - 86400000)).first(); newOrders.old = r ? r.n || 0 : 0; } catch (e) {}
  try { const r = await env.DB.prepare(`SELECT COUNT(*) n FROM sr_ship WHERE (tracking IS NULL OR tracking = '') AND fulfilled_at IS NULL AND COALESCE(mode,'') <> 'manual' AND gid NOT LIKE 'kb:%' AND at >= ?1`).bind(iso(Date.now() - 14 * 86400000)).first(); newOrders.srWait = r ? r.n || 0 : 0; } catch (e) {}
  try { const r = await env.DB.prepare(`SELECT COUNT(*) n FROM sr_ship WHERE (tracking IS NULL OR tracking = '') AND fulfilled_at IS NULL AND COALESCE(mode,'') <> 'manual' AND gid NOT LIKE 'kb:%' AND at >= ?1 AND at < ?2`).bind(iso(Date.now() - 14 * 86400000), iso(Date.now() - 86400000)).first(); newOrders.srStuck = r ? r.n || 0 : 0; } catch (e) {} // 1 günden eski, hâlâ takip no'suz (şubede okutulmamış olabilir)
  return { usage, rev: s.rev, settings: { ticker: { text: s.ticker_text || '', mode: s.ticker_mode === 'mix' ? 'mix' : 'only' }, finDetAt: s.fin_det_at || '', reportStart: s.report_start || '', startedAt: s.started_at, autoAccept: s.auto_accept !== '0', prodInitial: s.ty_prod_initial !== '0', pushStock: s.ty_push !== '0', fees: { cargoT1: Number(s.fee_cargo_t1 ?? 46.49), cargoT2: Number(s.fee_cargo_t2 ?? 84.49), cargoT1b: Number(s.fee_cargo_t1b ?? 88.00), cargoT2b: Number(s.fee_cargo_t2b ?? 94.49), cargoT3: Number(s.fee_cargo_t3 ?? 98.35), desiMode: s.cargo_desi_mode === '1', desiTables: parseDesiTables(s.desi_tables), desiTable: parseDesiTable(s.desi_table), desiLearned: learnedTable(s.desi_learned), srSms: Number(s.sr_sms_fee ?? 3.77), srSmsUntil: s.sr_sms_until || '', shComm: Number(s.fee_sh_comm ?? 3), packOrderSh: Number(s.fee_pack_order_sh ?? 4), packUnitSh: Number(s.fee_pack_unit_sh ?? 1), packOrderKb: Number(s.fee_pack_order_kb ?? 4), packUnitKb: Number(s.fee_pack_unit_kb ?? 2), packOrder: Number(s.fee_pack_order ?? 2), packUnit: Number(s.fee_pack_unit ?? 1), serviceTy: Number(s.fee_service_ty ?? 13.19), serviceFast: Number(s.fee_service_fast ?? 5.99), serviceCutoff: Number(s.service_cutoff ?? 15), baremMaxDesi: Number(s.barem_max_desi ?? 10), cargoSh: Number(s.fee_cargo_sh ?? 0), stopaj: Number(s.stopaj ?? 1) }, lastImport: s.last_import ? JSON.parse(s.last_import) : null }, sync: { trendyol: { configured: tyConfigured(env), ok: s.ty_ok || null, err: s.ty_err || '', productsAt: s.ty_prod_done || null, pushAt: s.ty_push_at || null, pushCount: Number(s.ty_push_count) || 0, pushErr: s.ty_push_err || '', pushFail: s.ty_push_fail || '', finAt: s.fin_at || null, finErr: s.fin_err || '', finStat: (() => { try { return JSON.parse(s.fin_stat || 'null'); } catch (e) { return null; } })(), cargoCheck: (() => { try { return JSON.parse(s.fin_cargo_check || 'null'); } catch (e) { return null; } })(), diag: (() => { try { return JSON.parse(s.ty_diag || 'null'); } catch (e) { return null; } })(), gaps: (() => { try { return JSON.parse(s.cron_gaps || '[]'); } catch (e) { return []; } })(), backfill: s.fin_backfill_day || null, newOrders, qnaWaiting: Number(s.qna_waiting) || 0, usage: (() => { try { return JSON.parse(s.usage_avg || 'null'); } catch (e) { return null; } })(), qnaErr: s.qna_err || '', hook: { on: !!s.hook_id, at: s.hook_at || '', err: s.hook_err || '' }, perf: (() => { try { return JSON.parse(s.perf_profit || 'null'); } catch (e) { return null; } })() } }, now: iso(), version: APP_VERSION, build: APP_BUILD };
}
/* ---------- piyasa bandı (döviz, borsa, emtia) ---------- */
const MKT_SYMS = { USD: 'USDTRY=X', EUR: 'EURTRY=X', BIST: 'XU100.IS', GOLD: 'GC=F', SILVER: 'SI=F', BRENT: 'BZ=F' };
async function yahooQuote(sym) {
  for (const host of ['query1', 'query2']) {
    try {
      const r = await fetch(`https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=1d&interval=15m`, { headers: { 'user-agent': 'Mozilla/5.0 (LilyaBackstage)', accept: 'application/json' }, cf: { cacheTtl: 120 } });
      if (!r.ok) continue;
      const m = (((await r.json()).chart || {}).result || [])[0]?.meta; if (!m || !(m.regularMarketPrice > 0)) continue;
      const prev = m.chartPreviousClose || m.previousClose || null;
      return { price: m.regularMarketPrice, prev, t: m.regularMarketTime ? m.regularMarketTime * 1000 : Date.now() };
    } catch (e) {}
  }
  return null;
}
async function tcmbRates() {
  try {
    const x = await (await fetch('https://www.tcmb.gov.tr/kurlar/today.xml')).text();
    const one = (c) => { const b = x.match(new RegExp(`CurrencyCode="${c}"[\\s\\S]*?<ForexSelling>([\\d.]+)<`)); return b ? Number(b[1]) : null; };
    return { USD: one('USD'), EUR: one('EUR') };
  } catch (e) { return {}; }
}
async function marketData(env) {
  const cached = JSON.parse((await getSetting(env, 'market2')) || 'null');
  if (cached && Date.now() - cached.at < 4 * 60000) return cached;
  const keys = Object.keys(MKT_SYMS), qs = await Promise.all(keys.map(k => yahooQuote(MKT_SYMS[k])));
  const q = {}; keys.forEach((k, i) => { if (qs[i]) q[k] = qs[i]; });
  if (!q.USD || !q.EUR) { const t = await tcmbRates(); for (const c of ['USD', 'EUR']) if (!q[c] && t[c]) q[c] = { price: t[c], prev: null, t: Date.now(), src: 'tcmb' }; }
  const OZ = 31.1035, items = [];
  const add = (id, label, x, unit, dec) => { if (x && x.price > 0) items.push({ id, label, price: x.price, chg: x.prev ? (x.price / x.prev - 1) * 100 : null, unit, dec }); };
  add('usd', 'Dolar', q.USD, '₺', 4); add('eur', 'Euro', q.EUR, '₺', 4);
  if (q.GOLD && q.USD) add('gram', 'Gram altın', { price: q.GOLD.price * q.USD.price / OZ, prev: q.GOLD.prev && q.USD.prev ? q.GOLD.prev * q.USD.prev / OZ : null }, '₺', 2);
  add('bist', 'BIST 100', q.BIST, '', 2); add('gold', 'Ons altın', q.GOLD, '$', 2);
  if (q.SILVER && q.USD) add('gs', 'Gram gümüş', { price: q.SILVER.price * q.USD.price / OZ, prev: q.SILVER.prev && q.USD.prev ? q.SILVER.prev * q.USD.prev / OZ : null }, '₺', 2);
  add('brent', 'Brent petrol', q.BRENT, '$', 2);
  const out = { at: Date.now(), items };
  if (items.length) await setSetting(env, 'market2', JSON.stringify(out));
  else if (cached) return cached;
  return out;
}
/* ---------- raporlar: her günün kesin sonucu ayrı tabloda saklanır (yıl sonu toplamları için) ---------- */
const STAT_KEYS = ['revenue', 'commission', 'cargo', 'retCargo', 'penalty', 'service', 'stopaj', 'cost', 'pack', 'ads', 'expenses', 'extraIncome', 'otherFees', 'compensation', 'profit', 'orders', 'units', 'retUnits', 'retOrders'];
const dayStartTR = (d) => Date.parse(d + 'T00:00:00+03:00');
const addDay = (d, n) => trDay(dayStartTR(d) + n * 86400000 + 12 * 3600000);
async function snapshotDay(env, day) {
  const a = dayStartTR(day); const r = await computeProfit(env, iso(a), iso(a + 86400000));
  const data = {}; for (const k of STAT_KEYS) data[k] = Math.round((Number(r.summary[k]) || 0) * 100) / 100;
  // Değişmediyse hiçbir şey yazılmaz (yazılan satır = maliyet)
  const prev = await env.DB.prepare('SELECT data FROM daily_stats WHERE day=?1').bind(day).first();
  if (prev && prev.data === JSON.stringify(data)) { const pc = await env.DB.prepare('SELECT COUNT(*) n FROM product_daily WHERE day=?1').bind(day).first(); if (pc && pc.n === r.products.filter(x => x.units || x.retUnits || x.revenue || x.profit).length) { await env.DB.prepare('UPDATE daily_stats SET computed_at=?2 WHERE day=?1').bind(day, iso()).run(); return false; } }
  const st = [env.DB.prepare('INSERT INTO daily_stats(day, data, computed_at) VALUES(?1,?2,?3) ON CONFLICT(day) DO UPDATE SET data=excluded.data, computed_at=excluded.computed_at').bind(day, JSON.stringify(data), iso()),
    env.DB.prepare('DELETE FROM product_daily WHERE day=?1').bind(day)];
  const prs = r.products.filter(x => x.units || x.retUnits || x.revenue || x.profit);
  for (let i = 0; i < prs.length; i += 12) { const part = prs.slice(i, i + 12), args = [];
    for (const x of part) args.push(day, x.key, x.sku || '', String(x.name || '').slice(0, 120), x.units || 0, x.retUnits || 0, x.revenue || 0, x.profit || 0);
    st.push(env.DB.prepare('INSERT INTO product_daily(day, pkey, sku, name, units, ret_units, revenue, profit) VALUES ' + part.map((_, j) => '(' + [1,2,3,4,5,6,7,8].map(k => '?' + (j * 8 + k)).join(',') + ')').join(',')).bind(...args)); }
  await env.DB.batch(st);
  return true;
}
// Her dakika: bugün + dün; son 70 gün sırayla yeniden (geç gelen iade/fatura için); daha eski eksik günler bir kez
async function refreshStats(env, deadline, maxDays) {
  const today = trDay(Date.now()); const g = await getSettings(env, ['stats_cursor', 'stats_first']);
  let first = g.stats_first;
  if (!first) { const r = await env.DB.prepare('SELECT MIN(date) d FROM orders').first(); if (!r || !r.d) return { n: 0 }; first = trDay(Date.parse(r.d)); await setSetting(env, 'stats_first', first); }
  const todo = [today, addDay(today, -1)], LIM = Math.min(15, maxDays || 15);
  // Sonradan değişen günler (Trendyol gerçek kesintisi, iade, geç gelen sipariş) hemen yeniden hesaplanır;
  // böylece ana ekrandaki hafta/ay kârı ile Kâr ekranının canlı hesabı aynı kalır.
  try {
    const since = addDay(today, -70);
    const [chg, snap] = await env.DB.batch([
      env.DB.prepare(`SELECT substr(datetime(o.date,'+3 hours'),1,10) day, MAX(MAX(COALESCE(o.updated_at,'')), MAX(COALESCE(f.updated_at,''))) u FROM orders o LEFT JOIN order_fin f ON f.order_no=o.order_no WHERE o.date >= ?1 GROUP BY day`).bind(iso(dayStartTR(since))),
      env.DB.prepare('SELECT day, computed_at FROM daily_stats WHERE day >= ?1').bind(since)]);
    const at = new Map(snap.results.map(x => [x.day, x.computed_at || '']));
    const extra = await env.DB.batch([
      env.DB.prepare(`SELECT substr(datetime(o.date,'+3 hours'),1,10) day, MAX(MAX(COALESCE(r.decided_at,'')), MAX(COALESCE(r.ext_at,''))) u FROM returns r JOIN orders o ON o.order_no=r.order_no AND o.channel=r.channel WHERE o.date >= ?1 GROUP BY day`).bind(iso(dayStartTR(since))),
      env.DB.prepare(`SELECT day, MAX(created_at) u FROM expenses WHERE day >= ?1 GROUP BY day`).bind(since)]).catch(() => [{ results: [] }, { results: [] }]);
    for (const x of [...extra[0].results, ...extra[1].results]) chg.results.push(x);
    const dirty = chg.results.filter(x => x.day && x.day < addDay(today, -1) && at.has(x.day) && x.u > at.get(x.day)).map(x => x.day).sort().reverse();
    for (const d of dirty) if (todo.length < LIM && !todo.includes(d)) todo.push(d);
  } catch (e) {}
  // eksik günler: en yeniden eskiye (önce son günler dolsun)
  const { results } = await env.DB.prepare('SELECT day FROM daily_stats WHERE day >= ?1').bind(first).all(); const have = new Set(results.map(x => x.day));
  for (let d = addDay(today, -2); d >= first && todo.length < LIM; d = addDay(d, -1)) if (!have.has(d)) todo.push(d);
  // son 70 gün dönüşümlü
  let cur = g.stats_cursor && g.stats_cursor >= addDay(today, -70) && g.stats_cursor < today ? g.stats_cursor : addDay(today, -70);
  if (cur < first) cur = first;
  for (let k = 0; k < 2 && todo.length < LIM && cur < today; ) { if (!todo.includes(cur)) { todo.push(cur); k++; } cur = addDay(cur, 1); }
  todo.length = Math.min(todo.length, LIM);
  const busy = Number(await getSetting(env, 'stats_busy')) || 0; if (Date.now() - busy < 60000) return { n: 0, busy: true };
  await setSetting(env, 'stats_busy', String(Date.now()));
  let n = 0;
  try { for (const d of todo) { if (deadline && Date.now() > deadline) break; await snapshotDay(env, d); n++; } }
  finally { await env.DB.batch([setStmt(env, 'stats_cursor', cur >= today ? addDay(today, -70) : cur), setStmt(env, 'stats_busy', '0')]); }
  return { n };
}
/* ---------- ana ekran özeti: küçük cevap, 90 sn önbellek ---------- */
// Hesap arka planda yapılır; istek hiç beklemez, varsa son hesaplanan değer hemen döner.
/* ---------- Ana ekran özeti ----------
   Bugün ve "dün bu saate kadar" her istekte anlık hesaplanır (bir günlük, hızlı).
   Bu ay / son 30 gün = saklanan geçmiş günler (bugünden önce) + anlık bugün.
   Geçmiş kısım (ve dün, geçen ay, önceki 30 gün) cron'da 10 dakikada bir ya da bir düzeltme özeti silince yeniden hesaplanır. */
const HOME_FIX_TTL = 600000;
function homeChOf(P) { if (!P) return null; const R2 = (n) => Math.round(n * 100) / 100, o = {};
  for (const c of ['trendyol', 'shopify', 'kristal']) { const L = (P.orders || []).filter(x => x.channel === c), rev = L.reduce((a, x) => a + (x.revenue || 0), 0), ads = (P.ads || []).filter(x => (x.channel || 'trendyol') === c).reduce((a, x) => a + (x.amount || 0), 0);
    const prof = L.reduce((a, x) => a + (x.profit || 0), 0) - ads - (c === 'trendyol' ? (P.summary.otherFees || 0) - (P.summary.compensation || 0) : 0);
    const prof2 = c === 'kristal' ? prof - ((P.summary && P.summary.kbExp) || 0) : prof; // Kristal Bardak: kendi giderleri
    o[c] = { revenue: R2(rev), profit: R2(prof2), ads: R2(ads), margin: rev ? R2(prof2 / rev * 100) : null, n: L.filter(x => (x.units || 0) + (x.retUnits || 0) > 0).length }; } return o; }
function homeAddCh(a, b) { const R2 = (n) => Math.round(n * 100) / 100; if (!a) return b; if (!b) return a; const o = {};
  for (const c of ['trendyol', 'shopify', 'kristal']) { const x = a[c] || {}, y = b[c] || {}, rev = (x.revenue || 0) + (y.revenue || 0), prof = (x.profit || 0) + (y.profit || 0); o[c] = { revenue: R2(rev), profit: R2(prof), ads: R2((x.ads || 0) + (y.ads || 0)), margin: rev ? R2(prof / rev * 100) : null, n: (x.n || 0) + (y.n || 0) }; } return o; }
// Ana sayfa hesabı Kristal Bardak dahil yapılır (kendi sütunu için); toplamlar Kristal Bardak'sız (Lilya Home)
function homeExKb(P) { if (!P) return P; const K = (P.orders || []).filter(x => x.channel === 'kristal'); if (!K.length) return P; const s = P.summary, S = (k) => K.reduce((a, x) => a + (Number(x[k]) || 0), 0);
  return { ...P, summary: { ...s, revenue: s.revenue - S('revenue'), profit: s.profit - S('profit'), orders: s.orders - K.length, units: (s.units || 0) - S('units') } }; }
// Geçmiş kısım parça parça hesaplanır (her parça tek bir kâr hesabı); bir düzeltme gelince eski değerler gösterilmeye devam eder, parçalar sırayla tazelenir
const HOME_PARTS = ['mp', 'm30p', 'yd', 'pm', 'p30'];
function homeFixOk(fx, today) { return !!(fx && fx.day === today && fx.parts && fx.parts.mp && fx.parts.m30p); }
function homeFixNext(fx, now) { const lim = Math.max(Number(fx.dirtyAt) || 0, now - HOME_FIX_TTL); return HOME_PARTS.find(k => !fx.parts[k] || fx.parts[k].at < lim) || null; }
async function homeFixLoad(env, today) { const ss = await getSettings(env, ['home_fixed', 'home_cache']); let fx = null; try { fx = JSON.parse(ss.home_fixed || 'null'); } catch (e) {}
  if (!fx || fx.day !== today || !fx.parts) fx = { day: today, parts: {}, dirtyAt: 0 };
  // bir düzeltme özeti sildiyse (home_cache boş): geçmiş parçalar yeniden hesaplanacak diye işaretlenir
  if (ss.home_cache === '') { fx.dirtyAt = Date.now(); await env.DB.batch([setStmt(env, 'home_fixed', JSON.stringify(fx)), setStmt(env, 'home_cache', 'null')]); } /* işaret bir kez konur */
  return fx; }
async function homeData(env, ctx, force) {
  const today = trDay(Date.now());
  const fx = await homeFixLoad(env, today);
  const ss = await getSettings(env, ['home_cache', 'rev']), cached = JSON.parse(ss.home_cache || 'null'), rev = String(ss.rev || '');
  if (homeFixOk(fx, today)) {
    // aynı veri sürümünde kısa süre önce hesaplandıysa tekrar hesaplanmaz
    if (!force && cached && cached.day === today && String(cached.rev || '') === rev && cached.fxAt === fx.at && Date.now() - cached.at < 15000) return cached;
    try { return await computeHomeLive(env, fx, rev); } catch (e) { if (cached && cached.day === today) return { ...cached, stale: true }; return { pending: true, err: String(e.message || e).slice(0, 200) }; }
  }
  // Gün döndü: geçmiş parçalar hazırlanana kadar (1-2 dk) son özet gösterilir
  const last = cached && cached.days ? cached : JSON.parse((await getSetting(env, 'home_last')) || 'null');
  await homeBg(env, ctx);
  if (last && last.days) return { ...last, stale: true };
  return { pending: true };
}
async function homeBg(env, ctx){ const busy = Number(await getSetting(env, 'home_busy')) || 0; if (Date.now() - busy <= 90000) return null;
  await setSetting(env, 'home_busy', String(Date.now()));
  const job = homeFixStep(env).catch(async e => { try { await setSetting(env, 'home_err', String(e && e.message || e).slice(0, 300)); } catch (x) {} }).finally(() => setSetting(env, 'home_busy', '0').catch(() => {}));
  if (ctx && ctx.waitUntil) ctx.waitUntil(job); return job; }
async function computeHome(env) { const today = trDay(Date.now()); let fx = await homeFixLoad(env, today); for (let i = 0; i < HOME_PARTS.length && homeFixNext(fx, Date.now()); i++) fx = await homeFixPart(env, fx); return computeHomeLive(env, fx); }
// Sıradaki eksik / eski parçayı hesaplar (cron her dakika çağırır). maxMs: bu çağrıda ayrılan süre
async function homeFixStep(env, maxMs) { const t = Date.now(), today = trDay(t); let fx = await homeFixLoad(env, today), n = 0;
  while (homeFixNext(fx, Date.now()) && (n === 0 || Date.now() - t < (maxMs || 0))) { fx = await homeFixPart(env, fx); n++; }
  if (n && homeFixOk(fx, today)) { try { await computeHomeLive(env, fx); } catch (e) {} } return n; }
async function homeFixPart(env, fx) {
  const t00 = Date.now(), today = trDay(t00), t0 = dayStartTR(today), m0d = today.slice(0, 8) + '01', f30 = addDay(today, -29), R2 = (n) => Math.round(n * 100) / 100;
  const k = homeFixNext(fx, t00); if (!k) return fx;
  if (k === 'mp' || k === 'm30p') { // eksik günlük rapor varsa önce o hazırlanır
    const fromD = [m0d, addDay(today, -6), f30].sort()[0];
    try { const have = new Set((await env.DB.prepare('SELECT day FROM daily_stats WHERE day >= ?1 AND day < ?2').bind(fromD, today).all()).results.map(x => x.day)); let snaps = 0;
      for (let d = fromD; d < today; d = addDay(d, 1)) if (!have.has(d) && snaps++ < 3) { try { await snapshotDay(env, d); } catch (e) {} } } catch (e) {} }
  const pm0 = (() => { const d = new Date(m0d + 'T12:00:00Z'); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 10); })(), pmEnd = Math.min(dayStartTR(m0d), dayStartTR(pm0) + (t00 - dayStartTR(m0d)));
  const rng = { mp: m0d < today ? [dayStartTR(m0d), t0] : null, m30p: [dayStartTR(f30), t0], yd: [t0 - 86400000, t0], pm: [dayStartTR(pm0), pmEnd], p30: [dayStartTR(addDay(f30, -30)), dayStartTR(f30)] }[k];
  let P = null, PA = null; if (rng) { try { PA = await computeProfit(env, iso(rng[0]), iso(rng[1]), '*'); P = homeExKb(PA); } catch (e) { if (k === 'mp' || k === 'm30p' || k === 'yd') throw e; } }
  const part = { at: t00, ms: Date.now() - t00, sum: P ? { revenue: R2(P.summary.revenue), profit: R2(P.summary.profit), margin: P.summary.revenue ? R2(P.summary.profit / P.summary.revenue * 100) : null } : (k === 'pm' || k === 'p30' ? null : { revenue: 0, profit: 0, margin: null }), ch: homeChOf(PA) };
  // en son hali okunur (bu arada başka biri yazmış olabilir), sadece bu parça değişir
  const cur = await homeFixLoad(env, today); cur.parts[k] = part; cur.at = t00; await setSetting(env, 'home_fixed', JSON.stringify(cur)); return cur;
}
// Anlık kısım: bugün, dün bu saate kadar, son 7 günün çubukları
async function computeHomeLive(env, fx, rev0) {
  const t00 = Date.now(), today = trDay(t00), t0 = dayStartTR(today), m0d = today.slice(0, 8) + '01', w0d = addDay(today, -6), R2 = (n) => Math.round(n * 100) / 100;
  if (rev0 === undefined) rev0 = String((await getSetting(env, 'rev')) || '');
  const ySame = Math.max(t0 - 86400000 + 1, t00 - 86400000);
  const [TA, YSA, statsR, pdR] = await Promise.all([
    computeProfit(env, iso(t0), iso(t0 + 86400000), '*'),
    computeProfit(env, iso(t0 - 86400000), iso(ySame), '*'),
    env.DB.prepare('SELECT day, data FROM daily_stats WHERE day >= ?1 AND day < ?2').bind(w0d, today).all(),
    env.DB.prepare('SELECT pkey, SUM(profit) p FROM product_daily WHERE day >= ?1 AND day < ?2 GROUP BY pkey').bind(m0d, today).all()]);
  const T = homeExKb(TA), YS = homeExKb(YSA);
  const byDay = new Map(statsR.results.map(x => [x.day, JSON.parse(x.data || '{}')]));
  const days = [];
  for (let i = 6; i >= 0; i--) { const d = addDay(today, -i); const x = i === 0 ? T.summary : (byDay.get(d) || {}); days.push({ d, rev: Number(x.revenue) || 0, prof: Number(x.profit) || 0, n: Number(x.orders) || 0, u: Number(x.units) || 0 }); }
  const pp = new Map(pdR.results.map(x => [x.pkey, x.p || 0])); for (const x of TA.products) pp.set(x.key, (pp.get(x.key) || 0) + (x.profit || 0));
  const F = fx.parts || {}, pt = (k) => F[k] || { sum: null, ch: null }, mp = pt('mp').sum || { revenue: 0, profit: 0 }, m30p = pt('m30p').sum || { revenue: 0, profit: 0 };
  const tCh = homeChOf(TA), mRev = mp.revenue + T.summary.revenue, mProf = mp.profit + T.summary.profit, dRev = m30p.revenue + T.summary.revenue, dProf = m30p.profit + T.summary.profit;
  const out = { day: today, rev: rev0, at: Date.now(), fxAt: fx.at, ch: { today: tCh, ys: homeChOf(YSA), yday: pt('yd').ch, month: homeAddCh(pt('mp').ch, tCh), d30: homeAddCh(pt('m30p').ch, tCh), pm: pt('pm').ch, p30: pt('p30').ch }, todayN: T.summary.orders, ysN: YS.summary.orders,
    pm: pt('pm').sum ? { revenue: pt('pm').sum.revenue, profit: pt('pm').sum.profit } : null, p30: pt('p30').sum ? { revenue: pt('p30').sum.revenue, profit: pt('p30').sum.profit } : null, ms: Date.now() - t00, ySame: { at: ySame, rev: YS.summary.revenue, prof: YS.summary.profit, n: YS.summary.orders, u: YS.summary.units }, days,
    month: { revenue: R2(mRev), profit: R2(mProf), margin: mRev ? R2(mProf / mRev * 100) : null },
    yday: pt('yd').sum || { revenue: 0, profit: 0, margin: null },
    last30: { revenue: R2(dRev), profit: R2(dProf), margin: dRev ? R2(dProf / dRev * 100) : null }, losers: [...pp.values()].filter(v => v < 0).length };
  try { const k = await env.DB.prepare(`SELECT COUNT(*) n FROM kb_orders k WHERE COALESCE(test,0)=0 AND cancelled_at IS NULL AND NOT EXISTS (SELECT 1 FROM sr_ship s WHERE s.gid = 'kb:' || k.no AND s.fulfilled_at IS NOT NULL)`).first(); out.kbPend = (k && k.n) || 0; } catch (e) {} // Kristal Bardak: gönderilmemiş sipariş
  const js = JSON.stringify(out); await env.DB.batch([setStmt(env, 'home_cache', js), setStmt(env, 'home_last', js), setStmt(env, 'home_err', '')]);
  return out;
}
/* ---------- hava durumu (Open-Meteo, anahtar gerektirmez) ---------- */
async function weatherData(req, body) {
  const cf = req.cf || {}; let lat = Number(body.lat), lon = Number(body.lon), city = '';
  const precise = isFinite(lat) && isFinite(lon) && body.lat !== undefined && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  if (!precise) { lat = Number(cf.latitude); lon = Number(cf.longitude); city = cf.city || ''; }
  if (!isFinite(lat) || !isFinite(lon)) { lat = 41.01; lon = 28.98; city = 'İstanbul'; }
  lat = Math.round(lat * 100) / 100; lon = Math.round(lon * 100) / 100;
  const u = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=1`;
  const [w, g] = await Promise.all([
    fetch(u, { cf: { cacheTtl: 600 } }).then(r => r.ok ? r.json() : null).catch(() => null),
    precise ? fetch(`https://nominatim.openstreetmap.org/reverse?format=json&zoom=10&accept-language=tr&lat=${lat}&lon=${lon}`, { headers: { 'user-agent': 'LilyaBackstage/1.0' }, cf: { cacheTtl: 86400 } }).then(r => r.ok ? r.json() : null).catch(() => null) : null]);
  if (g && g.address) { const a = g.address; city = [a.town || a.city_district || a.district || a.county || a.suburb, a.province || a.city || a.state].filter(Boolean).filter((x, i, l) => l.indexOf(x) === i).join(', '); }
  if (!w || !w.current) return { temp: null };
  return { city, temp: w.current.temperature_2m, code: w.current.weather_code, wind: w.current.wind_speed_10m, max: w.daily.temperature_2m_max[0], min: w.daily.temperature_2m_min[0], rain: (w.daily.precipitation_probability_max || [null])[0] };
}
async function api(req, env, path, ctx) {
  const method = req.method;
  const multipart = (req.headers.get('content-type') || '').includes('multipart/form-data');
  const body = method === 'POST' && !multipart ? await req.json().catch(() => ({})) : {};
  if (env.ROLE === 'depo' && body && typeof body === 'object') { delete body.cost; } // depo alış fiyatı değiştiremez
  if (path.startsWith('/api/users/')) return usersApi(env, path, body);
  if (path === '/api/me/password') { // herkes kendi şifresini değiştirebilir (diğer cihazlardaki oturumları düşer)
    const u = await env.DB.prepare('SELECT * FROM users WHERE id=?1').bind(env.USER.id).first(), pw = String(body.password || '');
    if (!(await pwCheck(String(body.old || ''), u))) { await sleep(700); return bad('Mevcut şifre hatalı.'); }
    if (pw.length < 6) return bad('Yeni şifre en az 6 karakter olmalı.');
    const h = await pwHash(pw); await env.DB.prepare('UPDATE users SET hash=?2, salt=?3, ver=ver+1 WHERE id=?1').bind(u.id, h.hash, h.salt).run();
    return json({ ok: true }, 200, { 'set-cookie': await loginCookie(env, { ...u, ver: (u.ver || 1) + 1 }) });
  }
  if (path === '/api/img') {
    // Ürün resmi aynı adresten verilir (etiket PDF'inde resim piksellerini okuyabilmek için); yalnızca ürün resmi sunucuları
    const u = new URL(req.url).searchParams.get('u') || ''; let h = ''; try { const x = new URL(u); h = x.protocol === 'https:' ? x.hostname : ''; } catch (e) {}
    if (!/(^|\.)(dsmcdn\.com|trendyol\.com|shopify\.com|shopifycdn\.com|myshopify\.com|eristemakinasi\.com|patatesezici\.com|basmalicirpici\.com|tavatutucu\.com|kollurende\.com)$/.test(h)) return bad('Bu resim adresine izin yok.', 400);
    const r = await fetch(u, { cf: { cacheTtl: 86400, cacheEverything: true } }); if (!r.ok) return bad('Resim alınamadı.', 502);
    return new Response(r.body, { headers: { 'content-type': r.headers.get('content-type') || 'image/jpeg', 'cache-control': 'private, max-age=86400' } });
  }
  if (path === '/api/state') {
    const info = await syncInfo(env);
    info.me = env.USER ? { name: env.USER.name, role: env.USER.role } : null;
    if (new URL(req.url).searchParams.get('rev') === info.rev) return json({ ...info, same: true });
    const [p, o, r, m] = await env.DB.batch([
      env.DB.prepare(`SELECT p.*, CASE WHEN EXISTS(SELECT 1 FROM listings l WHERE l.pkey=p.key) THEN NOT EXISTS(SELECT 1 FROM listings l WHERE l.pkey=p.key AND COALESCE(l.passive,0)=0) ELSE (p.ty_passive=1 AND p.channels='["trendyol"]') END AS all_passive FROM products p ORDER BY p.name`),
      env.DB.prepare(`SELECT o.*, json_extract(c.data,'$.name') cname FROM orders o LEFT JOIN order_cust c ON c.order_no=o.order_no AND o.channel='trendyol' ORDER BY o.date DESC LIMIT 300`),
      env.DB.prepare(`SELECT r.*, f.ret_desi f_ret_desi, f.ret_cargo f_ret_cargo, (SELECT json_extract(j.value,'$.fin.desi') FROM orders o, json_each(o.lines) j WHERE o.order_no=r.order_no AND o.channel='trendyol' AND json_extract(j.value,'$.fin.desi') > 0 LIMIT 1) o_desi FROM returns r LEFT JOIN order_fin f ON f.order_no=r.order_no AND r.channel='trendyol' ORDER BY r.created_at DESC LIMIT 400`),
      env.DB.prepare('SELECT * FROM moves ORDER BY id DESC LIMIT 600')]);
    return json({ ...info, products: p.results.map(mapProduct), orders: o.results.map(mapOrder), returns: r.results.map(mapReturn), moves: m.results.map(mapMove) });
  }
  if (path === '/api/passkey/register-options') {
    const user = env.USER.name;
    return json({ challenge: await waChallenge(env, 'reg'), rp: { name: 'Lilya Backstage', id: new URL(req.url).hostname }, user: { id: b64u.enc(new TextEncoder().encode('lb-' + user)), name: user, displayName: user }, exclude: (await env.DB.prepare('SELECT id FROM wa_creds WHERE uid=?1').bind(env.USER.id).all()).results.map(r => r.id) });
  }
  if (path === '/api/passkey/register') {
    try {
      const url = new URL(req.url);
      await waCheckClient(env, url, body.clientDataJSON, 'webauthn.create', 'reg');
      const att = cborDecode(b64u.dec(body.attestationObject)).value; const ad = att.get('authData'); const info = parseAuthData(ad);
      if (!sameBytes(info.rpIdHash, await sha256(new TextEncoder().encode(url.hostname)))) throw new Error('Geçersiz alan adı');
      if (!info.uv || !info.at || !info.cose) throw new Error('Cihaz kilidi doğrulanmadı');
      const k = info.cose; if (k.get(1) !== 2 || k.get(3) !== -7 || k.get(-1) !== 1) throw new Error('Bu cihazın anahtar türü desteklenmiyor');
      const jwk = { kty: 'EC', crv: 'P-256', x: b64u.enc(k.get(-2)), y: b64u.enc(k.get(-3)), ext: true };
      await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
      const id = b64u.enc(info.credId);
      await env.DB.prepare('INSERT OR REPLACE INTO wa_creds(id, jwk, counter, created_at, used_at, label, uid) VALUES(?1,?2,?3,?4,NULL,?5,?6)').bind(id, JSON.stringify(jwk), info.counter, iso(), String(body.label || 'iPhone').slice(0, 60), env.USER.id).run();
      return json({ ok: true, id });
    } catch (e) { return bad('Face ID kurulamadı: ' + (e.message || e)); }
  }
  if (path === '/api/passkey/list') return json({ user: env.USER.name, role: env.USER.role, roleName: ROLES[env.USER.role] || '', items: (await env.DB.prepare('SELECT id, label, created_at, used_at FROM wa_creds WHERE uid=?1 ORDER BY created_at DESC').bind(env.USER.id).all()).results });
  if (path === '/api/passkey/delete') { if (body.all) await env.DB.prepare('DELETE FROM wa_creds WHERE uid=?1').bind(env.USER.id).run(); else await env.DB.prepare('DELETE FROM wa_creds WHERE id=?1 AND uid=?2').bind(String(body.id || ''), env.USER.id).run(); return json({ ok: true }); }
  if (path === '/api/expenses/add' || path === '/api/expenses/update') {
    const name = String(body.name || '').trim().slice(0, 80), amount = Number(body.amount), day = String(body.day || trDay(Date.now())), kind = body.kind === 'gelir' ? 'gelir' : 'gider', brand = body.brand === 'kb' ? 'kb' : null;
    if (!name) return bad(kind === 'gelir' ? 'Gelir adını yaz.' : 'Gider adını yaz.');
    if (!isFinite(amount) || amount <= 0 || amount > 1e8) return bad('Geçerli bir tutar yaz.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return bad('Tarih geçersiz.');
    const st = path === '/api/expenses/update'
      ? env.DB.prepare('UPDATE expenses SET day=?1, name=?2, amount=?3, kind=?5, brand=?6 WHERE id=?4').bind(day, name, Math.round(amount * 100) / 100, Number(body.id) || 0, kind, brand)
      : env.DB.prepare('INSERT INTO expenses(day, name, amount, created_at, kind, brand) VALUES(?1,?2,?3,?4,?5,?6)').bind(day, name, Math.round(amount * 100) / 100, iso(), kind, brand);
    const old = path === '/api/expenses/update' ? await env.DB.prepare('SELECT day FROM expenses WHERE id=?1').bind(Number(body.id) || 0).first() : null;
    await env.DB.batch([st, setStmt(env, 'home_cache', ''), REV(env)]);
    // Raporlar ve ana ekran hemen güncel olsun
    try { await snapshotDay(env, day); if (old && old.day && old.day !== day) await snapshotDay(env, old.day); } catch (e) {}
    return json({ ok: true });
  }
  if (path === '/api/recurring/add') {
    const name = String(body.name || '').trim().slice(0, 80), amount = Number(body.amount), kind = body.kind === 'gelir' ? 'gelir' : 'gider', start = String(body.start || trDay(Date.now()));
    if (!name) return bad('Adını yaz.'); if (!isFinite(amount) || amount <= 0 || amount > 1e7) return bad('Geçerli bir günlük tutar yaz.'); if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return bad('Tarih geçersiz.');
    await env.DB.batch([env.DB.prepare('INSERT INTO recurring(name, amount, kind, start_day, end_day, created_at, brand) VALUES(?1,?2,?3,?4,NULL,?5,?6)').bind(name, Math.round(amount * 100) / 100, kind, start, iso(), body.brand === 'kb' ? 'kb' : null),
      env.DB.prepare('DELETE FROM daily_stats WHERE day >= ?1').bind(start), setStmt(env, 'home_cache', ''), REV(env)]);
    return json({ ok: true });
  }
  if (path === '/api/recurring/stop' || path === '/api/recurring/delete') {
    const r = await env.DB.prepare('SELECT * FROM recurring WHERE id=?1').bind(Number(body.id) || 0).first(); if (!r) return bad('Kayıt bulunamadı.', 404);
    const today = trDay(Date.now());
    const st = path === '/api/recurring/delete' ? env.DB.prepare('DELETE FROM recurring WHERE id=?1').bind(r.id) : env.DB.prepare('UPDATE recurring SET end_day=?2 WHERE id=?1').bind(r.id, today < r.start_day ? r.start_day : today); // bugün dahil, yarından itibaren yazılmaz
    await env.DB.batch([st, env.DB.prepare('DELETE FROM daily_stats WHERE day >= ?1').bind(path === '/api/recurring/delete' ? r.start_day : addDay(today, 1)), setStmt(env, 'home_cache', ''), REV(env)]);
    return json({ ok: true });
  }
  if (path === '/api/expenses/delete') { const old = await env.DB.prepare('SELECT day FROM expenses WHERE id=?1').bind(Number(body.id) || 0).first(); await env.DB.batch([env.DB.prepare('DELETE FROM expenses WHERE id=?1').bind(Number(body.id) || 0), setStmt(env, 'home_cache', ''), REV(env)]); try { if (old && old.day) await snapshotDay(env, old.day); } catch (e) {} return json({ ok: true }); }
  if (path === '/api/reports') {
    const { results } = await env.DB.prepare('SELECT day, data, computed_at FROM daily_stats ORDER BY day').all();
    const first = await getSetting(env, 'stats_first'), today = trDay(Date.now());
    let expected = 0; if (first) expected = Math.round((dayStartTR(today) - dayStartTR(first)) / 86400000) + 1;
    const have = results.filter(x => x.day >= (first || '')).length;
    // Eksik gün varsa beklemeden arka planda hesaplamaya başla
    if (!first || have < expected) { const job = refreshStats(env, Date.now() + 25000).catch(() => {}); if (ctx && ctx.waitUntil) ctx.waitUntil(job); }
    return json({ first, expected, have, days: results.map(x => ({ day: x.day, at: x.computed_at, ...JSON.parse(x.data || '{}') })) });
  }
  if (path === '/api/reports/products') {
    const from = String(body.from || ''), to = String(body.to || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return bad('Tarih geçersiz.');
    const q = `SELECT pd.pkey, MAX(pd.sku) sku, MAX(pd.name) name, MAX(p.image) image, SUM(pd.units) units, SUM(pd.ret_units) ret, SUM(pd.revenue) revenue, SUM(pd.profit) profit FROM product_daily pd LEFT JOIN products p ON p.key=pd.pkey WHERE pd.day >= ?1 AND pd.day <= ?2 GROUP BY pd.pkey`;
    const [best, worst, top] = await env.DB.batch([env.DB.prepare(q + ' ORDER BY profit DESC LIMIT 10').bind(from, to), env.DB.prepare(q + ' HAVING SUM(pd.profit) < 0 ORDER BY profit ASC LIMIT 10').bind(from, to), env.DB.prepare(q + ' ORDER BY units DESC LIMIT 10').bind(from, to)]);
    return json({ best: best.results, worst: worst.results, top: top.results });
  }
  if (path === '/api/reports/rebuild') { await env.DB.batch([env.DB.prepare('DELETE FROM daily_stats'), env.DB.prepare('DELETE FROM product_daily'), setStmt(env, 'stats_first', ''), setStmt(env, 'stats_cursor', ''), setStmt(env, 'stats_busy', '0')]); const job = refreshStats(env, Date.now() + 25000).catch(() => {}); if (ctx && ctx.waitUntil) ctx.waitUntil(job); return json({ ok: true }); }
  if (path === '/api/qna/list') {
    const st = body.status === 'answered' ? `status IN ('answered','answered_elsewhere')` : `status IN ('waiting','sent_failed')`;
    const { results } = await env.DB.prepare(`SELECT q.*, p.note pnote, (p.descr IS NOT NULL AND p.descr<>'') has_info FROM qna q LEFT JOIN product_info p ON p.main_id=q.main_id WHERE ${st} ORDER BY ${body.status === 'answered' ? 'COALESCE(q.answered_at,q.updated_at) DESC LIMIT 100' : 'q.created_at ASC LIMIT 200'}`).all();
    // Taslağı olmayan bekleyen sorular ekran açılınca arka planda yazılır (zamanlanmış iş gecikirse "taslak hazırlanıyor" takılı kalmasın)
    if (body.status !== 'answered' && env.ANTHROPIC_API_KEY && results.some(q => !q.draft && !q.draft_err) && ctx && ctx.waitUntil) ctx.waitUntil(draftPendingQna(env, 4).catch(() => {}));
    return json({ ai: !!env.ANTHROPIC_API_KEY, general: (await getSetting(env, 'qa_general')) || '', items: results });
  }
  if (path === '/api/qna/draft') { try { return json(await draftQna(env, body.id, body.hint)); } catch (e) { return bad(e.message || String(e)); } }
  if (path === '/api/qna/answer') {
    const text = String(body.text || '').trim(), id = String(body.id || '');
    if (text.length < 10) return bad('Cevap en az 10 karakter olmalı.'); if (text.length > 2000) return bad('Cevap en fazla 2000 karakter olabilir.');
    if (/(https?:\/\/|www\.|@[a-z0-9-]+\.|\b0?5\d{2}[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2}\b)/i.test(text)) return bad('Cevapta web adresi, e-posta ya da telefon numarası olmamalı (Trendyol kuralı).');
    const r = await fetch(`${TY_BASE}qna/sellers/${env.TRENDYOL_SELLER_ID}/questions/${encodeURIComponent(id)}/answers`, { method: 'POST', headers: { ...tyHeaders(env), 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
    if (!r.ok) { const t = (await r.text()).slice(0, 300); return bad(`Trendyol cevabı kabul etmedi (${r.status}): ${t}`); }
    await env.DB.prepare(`UPDATE qna SET status='answered', answer=?2, answered_at=?3, updated_at=?3, sent_draft=draft WHERE id=?1`).bind(id, text, iso()).run(); // taslak saklanır: düzeltmeden öğrenmek için
    await qnaCount(env);
    return json({ ok: true });
  }
  if (path === '/api/qna/note') {
    const mid = String(body.mainId || ''); if (!mid) return bad('Ürün bulunamadı.');
    await env.DB.prepare(`INSERT INTO product_info(main_id, title, note, updated_at) VALUES(?1,?2,?3,?4) ON CONFLICT(main_id) DO UPDATE SET note=excluded.note`).bind(mid, String(body.title || ''), String(body.note || '').slice(0, 3000), iso()).run();
    return json({ ok: true });
  }
  if (path === '/api/qna/general') { await setSetting(env, 'qa_general', String(body.text || '').slice(0, 4000)); return json({ ok: true }); }
  if (path === '/api/qna/sync') { try { const r = await syncTrendyolQna(env); try { r.hist = await syncQnaHistory(env, 2); } catch (e) {} return json(r); } catch (e) { return bad(e.message || String(e)); } }
  if (path === '/api/home') return json(await homeData(env, ctx, !!body.force));
  if (path === '/api/kbpanel') return json(await kbPanel(env, !!body.force));
  if (path === '/api/kbp/profit') { const f = String(body.from || ''), t = String(body.to || ''); if (!/^\d{4}-\d{2}-\d{2}$/.test(f) || !/^\d{4}-\d{2}-\d{2}$/.test(t) || f > t) return bad('Tarih aralığı geçersiz.');
    try { let ads = null; try { ads = JSON.parse((await getSetting(env, 'kp_ads_last')) || 'null'); } catch (e) {} return json({ ok: true, ...(await kpProfit(env, f, t, true)), ads, adsKey: !!String(env.WINDSOR_KEY || '').trim() }); } catch (e) { return bad(String(e.message || e)); } }
  if (path === '/api/kpaddr/list') { // Kristal Bardak: kargolanmamış siparişler (adres düzeltme 2. ekran)
    if (!env.KDB) return bad('Kristal Bardak veritabanı bağlı değil.');
    const { results } = await env.KDB.prepare(`SELECT id, created_at, channel, customer_name, phone, city, district, address, note, qty_elmas, qty_kristal, amount_tl, status, free_reason FROM orders WHERE status IN ('yeni','hazirlaniyor') ORDER BY id DESC LIMIT 300`).all();
    const C = await env.KDB.prepare(`SELECT
      SUM(status='kargoda' AND ${KP_K}) yazdirildi, SUM(status='kargoda' AND NOT ${KP_K} AND NOT ${KP_S}) yolda, SUM(status='kargoda' AND NOT ${KP_K} AND ${KP_S}) subede,
      SUM(status='kargoda' AND sr_sube_at IS NOT NULL AND sr_sube_at < ?1) subede_hot, SUM(status='teslim') teslim, SUM(status='iade_yolda') iade_yolda,
      SUM(status='iade_yolda' AND (bk_status LIKE '%msan%' OR bk_status LIKE '%teslim edildi%')) iade_hot, SUM(status='iade_depoda') iade_depoda, SUM(status='iptal') iptal, COUNT(*) tumu FROM orders`).bind(kpAgo(3)).first();
    return json({ ok: true, orders: results || [], cnt: C || {}, owner: await kpOwner(env) }); }
  if (path === '/api/odet') { // sipariş detayı (salt okuma): Kristal Bardak 'kb:ID' · Beş Site 'bs:ID'
    const [ch, idS] = String(body.ref || '').split(':'), id = Number(idS) || 0; if (!(id > 0)) return bad('Sipariş bulunamadı.');
    if (ch === 'kb') { if (!env.KDB) return bad('Kristal Bardak verisi bağlı değil.');
      const x = await env.KDB.prepare('SELECT id, created_at, channel, customer_name, phone, city, district, address, note, qty_elmas, qty_kristal, pack_1, pack_2, pack_6, amount_tl, pay_type, status, status_date, tracking_no, bk_id, bk_status, sr_fee, sr_teslim, free_reason FROM orders WHERE id=?1').bind(id).first(); if (!x) return bad('Sipariş bulunamadı.');
      const ST = { yeni: 'Yeni', hazirlaniyor: 'Hazırlanıyor', kargoda: 'Kargoda', teslim: 'Teslim edildi', iade_yolda: 'İade yolda', iade_depoda: 'İade depoya ulaştı', iptal: 'İptal' };
      const items = [x.pack_1 ? x.pack_1 + '× 1\'li paket' : '', x.pack_2 ? x.pack_2 + '× 2\'li paket' : '', x.pack_6 ? x.pack_6 + '× 6\'lı paket' : '', [x.qty_elmas ? x.qty_elmas + ' Elmas' : '', x.qty_kristal ? x.qty_kristal + ' Kristal' : ''].filter(Boolean).join(' + ')].filter(Boolean);
      return json({ ok: true, o: { ch: 'Kristal Bardak', no: '#' + x.id, at: x.created_at, name: x.customer_name, phone: x.phone, addr: x.address, ilce: x.district, il: x.city, note: x.note, items, total: x.free_reason ? 0 : Number(x.amount_tl) || 0, pay: x.free_reason ? 'telafi (' + x.free_reason + ')' : x.pay_type === 'kart' ? 'kapıda kart' : 'kapıda nakit',
        status: ST[x.status] || x.status, sdate: x.status === 'teslim' && x.sr_teslim ? x.sr_teslim : x.status_date, takip: x.tracking_no || x.bk_id || '', durum: x.bk_status || '', kargo: Number(x.sr_fee) || 0, src: x.channel === 'site' ? 'site' : 'WhatsApp' } }); }
    if (ch === 'bs') { const w = await wcApi(env, '/orders/' + id); if (!w.ok || !w.data) return bad('Beş Site siparişi okunamadı.', 502); const r = bsRow(w.data), k = r.k || {};
      const ST = { processing: 'Yeni', 'on-hold': 'Beklemede', kargoda: 'Kargolandı', completed: 'Teslim edildi', teslimsiz: 'Teslim alınmadı', iade: 'İade edildi', refunded: 'İade edildi', cancelled: 'İptal' };
      return json({ ok: true, o: { ch: '5 Site · ' + (r.site || ''), no: '#' + r.id, at: r.at, name: r.name, phone: r.phone, addr: r.addr, ilce: r.ilce, il: r.a.province, note: r.note, items: (r.items || []).map(i => (i.q || 1) + '× ' + i.n), total: r.total, pay: r.odeme === 'kart' ? 'kapıda kart' : r.odeme === 'nakit' ? 'kapıda nakit' : r.odeme,
        status: ST[r.status] || r.status, sdate: '', takip: k.takip || k.kod || '', durum: [k.durum, k.yer].filter(Boolean).join(' · '), kargo: k.tutar || 0, uyari: r.uyari || '', neden: k.neden || '' } }); }
    return bad('Sipariş bulunamadı.'); }
  if (path === '/api/kpaddr/sent') { // Kristal Bardak: panelle aynı sekmeler (salt okuma)
    if (!env.KDB) return bad('Kristal Bardak veritabanı bağlı değil.');
    const W = { yazdirildi: `status='kargoda' AND ${KP_K}`, yolda: `status='kargoda' AND NOT ${KP_K} AND NOT ${KP_S}`, subede: `status='kargoda' AND NOT ${KP_K} AND ${KP_S}`, teslim: `status='teslim'`, iade_yolda: `status='iade_yolda'`, iade_depoda: `status='iade_depoda'`, iptal: `status='iptal'`, tumu: '1=1' };
    const k = W[body.status] ? body.status : 'yolda', term = String(body.q || '').trim().slice(0, 60), qs = term ? ` AND (customer_name LIKE ?1 OR phone LIKE ?1 OR city LIKE ?1 OR district LIKE ?1 OR tracking_no LIKE ?1 OR bk_id LIKE ?1 OR CAST(id AS TEXT)=?2)` : '';
    const st = env.KDB.prepare(`SELECT id, created_at, channel, customer_name, phone, city, district, qty_elmas, qty_kristal, amount_tl, status, status_date, tracking_no, bk_id, bk_status, sr_fee, sr_teslim, sr_sube_at, free_reason FROM orders WHERE ${W[k]}${qs} ORDER BY ${k === 'subede' ? 'COALESCE(sr_sube_at, created_at), id' : 'id DESC'} LIMIT 150`);
    const { results } = await (term ? st.bind('%' + term + '%', term.replace(/^#/, '')) : st).all();
    return json({ ok: true, orders: results || [] }); }
  if (path === '/api/bs/list') { // Beş Site siparişleri (WooCommerce; Sürat bilgisi eklentinin kendi takibinden)
    const now = Date.now(); if (!BS_CACHE.list || body.force || now - BS_CACHE.at > 45000) { const e = await SELF_BS_LIST(env); if (e) return bad(e, 502); }
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS bs_printed(id INTEGER PRIMARY KEY, at TEXT)').run(); const pr = (await env.DB.prepare('SELECT id FROM bs_printed').all()).results.map(r => r.id);
    const lb = (await env.DB.prepare('SELECT id FROM bs_ship').all()).results.map(r => r.id); let rt = []; try { rt = (await env.DB.prepare('SELECT id FROM bs_ret').all()).results.map(r => r.id); } catch (e) {}
    const ok = (await env.DB.prepare("SELECT gid FROM addr_ok WHERE gid LIKE 'bs:%'").all()).results.map(r => r.gid);
    const log = (await env.DB.prepare("SELECT id, gid, order_no, before, after, at FROM sh_addr_log WHERE gid LIKE 'bs:%' ORDER BY id DESC LIMIT 30").all()).results;
    const fixed = (await env.DB.prepare("SELECT DISTINCT gid FROM sh_addr_log WHERE gid LIKE 'bs:%'").all()).results.map(r => r.gid);
    return json({ ok: true, at: BS_CACHE.at, orders: BS_CACHE.list, labels: lb, rets: rt, printed: pr, map: await bsMap(env), addrOk: ok, log, fixed }); }
  if (path === '/api/bs/printed') { // etiketi yazdırılan Beş Site siparişleri → "Yazdırıldı" aşaması
    const ids = (Array.isArray(body.ids) ? body.ids : []).map(Number).filter(x => x > 0).slice(0, 200); if (!ids.length) return json({ ok: true });
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS bs_printed(id INTEGER PRIMARY KEY, at TEXT)').run(); const at = iso();
    await env.DB.batch(ids.map(id => env.DB.prepare('INSERT OR IGNORE INTO bs_printed(id, at) VALUES(?1,?2)').bind(id, at))); return json({ ok: true }); }
  if (path === '/api/tablet/recent') { // tablet ekranı: bütün kanalların son siparişleri, kârı ve gelir/gider dökümüyle (60 sn bellekte)
    if (TABLET_CACHE.data && Date.now() - TABLET_CACHE.at < 30000) return json({ ok: true, at: TABLET_CACHE.at, orders: TABLET_CACHE.data });
    const N = 40, out = [];
    const L = (await env.DB.prepare(`SELECT o.id, o.channel, o.order_no, o.date, o.status, o.lines, json_extract(c.data,'$.name') cname FROM orders o LEFT JOIN order_cust c ON c.order_no=o.order_no AND o.channel='trendyol' WHERE o.channel IN ('trendyol','shopify') ORDER BY o.date DESC LIMIT ?1`).bind(N).all()).results || [];
    let PX = new Map(); try { const ds = L.map(r => Date.parse(r.date)).filter(Number.isFinite); if (ds.length) { const pr = await computeProfit(env, iso(Math.min(...ds) - 1000), iso(Math.max(...ds) + 1000), '*'); PX = new Map((pr.orders || []).map(x => [x.id, x])); } } catch (e) {}
    for (const r of L) { let ln = []; try { ln = JSON.parse(r.lines || '[]'); } catch (e) {} const x = PX.get(r.id);
      const pf = x ? { p: r2(x.profit), r: r2(x.revenue), a: !!x.actual, inc: [['Satış', x.revenue]], exp: [['Komisyon', x.commission, x.commInfo], ['Kargo', x.cargo, x.cargoInfo], ['İade kargosu', x.retCargo], ['Ceza ve kupon', x.penalty], ['Hizmet bedeli', x.service], ['Stopaj', x.stopaj], ['Ürün maliyeti', x.cost, x.kept ? 'İade edilen ürün müşteride kaldı' : ''], ['Paketleme', x.pack]].filter(e => e[1]) } : null;
      out.push({ ch: r.channel, no: String(r.order_no || '').replace(/^#/, ''), name: r.cname || '', t: Date.parse(r.date) || 0, st: r.status, items: ln.filter(l => l.status !== 'cancelled').map(l => ({ n: l.name, q: l.qty, k: l.pkey })), pf }); }
    if (env.KDB) { const K = (await env.KDB.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT ?1').bind(N).all().catch(() => ({ results: [] }))).results || [], ks = await kpSettings(env);
      for (const o of K) { const e = kpEcon(o, ks); out.push({ pf: e ? { p: e.net, r: e.free ? 0 : kpR2(o.amount_tl), a: e.real, inc: [['Satış', e.sale]], exp: [['Bardak maliyeti', e.product], ['Paketleme', e.pack], ['Kargo (+ kapıda ödeme)', e.cargo, e.real ? 'Sürat gerçek ücreti' : 'Tarife ile tahmini'], ['İade kargosu', e.ret]].filter(x => x[1]) } : null, ch: 'kristal', no: String(o.id), name: o.customer_name || '', t: Date.parse(String(o.created_at || '').replace(' ', 'T') + '+03:00') || 0, st: o.status, items: [...(o.qty_kristal ? [{ n: 'Kristal bardak', q: o.qty_kristal, k: 'p-L~130~LYAHOME1731' }] : []), ...(o.qty_elmas ? [{ n: 'Elmas bardak', q: o.qty_elmas, k: 'p-KB-ELMAS' }] : [])] }); } }
    try { if (!BS_CACHE.list || Date.now() - BS_CACHE.at > 45000) await SELF_BS_LIST(env); const M = await bsMap(env), B = (BS_CACHE.list || []).slice(0, N);
      let BX = new Map(); if (B.length) { const days = B.map(o => String(o.at || '').slice(0, 10)).filter(Boolean).sort(); try { const bp = await bsProfit(env, days[0], days[days.length - 1], true); BX = new Map((bp.orders || []).map(o => [o.id, o])); } catch (e) {} }
      for (const o of B) { const x = BX.get(o.id), e = x && x.e; out.push({ ch: 'bes', no: String(o.id), name: o.name || '', site: BS_SITE_AD[o.site] || o.site, t: Date.parse(String(o.at || '') + '+03:00') || 0, st: o.status, items: (o.items || []).map(i => ({ n: i.n, q: i.q, k: (M[i.sku] && M[i.sku].k) || '' })),
        pf: e ? { p: e.net, r: e.sale, a: !!x.real, inc: [['Satış', e.sale]], exp: [['Ürün maliyeti', e.product], ['Paketleme', e.pack], ['Meta yardımcısı komisyonu', e.comm], ['Kargo (+ kapıda ödeme)', e.cargo, x.real ? 'Sürat gerçek ücreti' : 'Tarife ile tahmini'], ['İade kargosu', e.ret]].filter(z => z[1]) } : null }); } } catch (e) {}
    out.sort((a, b) => b.t - a.t); TABLET_CACHE.data = out.slice(0, 60); TABLET_CACHE.at = Date.now(); return json({ ok: true, at: TABLET_CACHE.at, orders: TABLET_CACHE.data }); }
  if (path === '/api/bspanel') return json(await bsPanel(env));
  if (path === '/api/bsp/profit') { const f = String(body.from || ''), t = String(body.to || ''); if (!/^\d{4}-\d{2}-\d{2}$/.test(f) || !/^\d{4}-\d{2}-\d{2}$/.test(t) || f > t) return bad('Tarih aralığı geçersiz.');
    try { return json({ ok: true, ...(await bsProfit(env, f, t, true)) }); } catch (e) { return bad(String(e.message || e)); } }
  if (path === '/api/bs/map') { // Beş Site ürünü ↔ Backstage stok ürünü
    const M = await bsMap(env); if (body.sku) { const sku = String(body.sku).slice(0, 60), k = String(body.key || '');
      if (k) { if (!(await env.DB.prepare('SELECT 1 FROM products WHERE key=?1').bind(k).first())) return bad('Ürün bulunamadı.'); if (!M[sku] || M[sku].k !== k) M[sku] = { k, from: new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 19).replace('T', ' ') }; if (body.name) M[sku].name = String(body.name).slice(0, 120); } else delete M[sku];
      await setSetting(env, 'bs_map', JSON.stringify(M)); }
    const r = await wcApi(env, '/products?per_page=50&_fields=id,name,sku', { timeout: 10000 });
    if (r.ok && Array.isArray(r.data)) { let ch = false; for (const p of r.data) if (M[p.sku] && !M[p.sku].name) { M[p.sku].name = p.name; ch = true; } if (ch) await setSetting(env, 'bs_map', JSON.stringify(M)); }
    return json({ ok: true, map: M, products: r.ok && Array.isArray(r.data) ? r.data.filter(p => p.sku).map(p => ({ sku: p.sku, name: p.name })) : [] }); }
  if (path === '/api/bs/find') { // iade okutma: BS kodu ya da Sürat takip no → Beş Site siparişi
    const code = String(body.code || '').trim().toUpperCase().replace(/\s+/g, ''); if (!code) return json({ found: false });
    if (!BS_CACHE.list || Date.now() - BS_CACHE.at > 45000) { try { await SELF_BS_LIST(env); } catch (e) {} }
    const L = BS_CACHE.list || [], o = L.find(x => 'BS' + x.id === code || (x.k && x.k.takip && String(x.k.takip).replace(/^0+/, '') === code.replace(/^0+/, ''))); if (!o) return json({ found: false, code, msg: 'Beş Site siparişi bulunamadı.' });
    const M = await bsMap(env); let done = null; try { done = await env.DB.prepare('SELECT at FROM bs_ret WHERE id=?1').bind(o.id).first(); } catch (e) {}
    const IMG = await bsImgs(env).catch(() => new Map()), og = await bsSiteImg(o.site);
    return json({ found: true, ch: 'bes', bs: o.id, orderNo: 'BS' + o.id, name: o.name, il: [o.ilce, BS_IL[o.il - 1] || ''].filter(Boolean).join(' / '), total: o.total, cod: 1, done: !!done, doneMsg: done ? 'Bu iade zaten teslim alınmış. Tekrar stok eklenmez.' : '',
      ret: o.k && o.k.durum ? { durum: o.k.durum + (o.k.yer ? ' · ' + o.k.yer : '') } : null, lines: (o.items || []).map(i => ({ name: i.n, sku: i.sku, qtyAll: i.q, pkey: (M[i.sku] && M[i.sku].k) || '', image: IMG.get(i.sku) || og || '' })) }); }
  if (path === '/api/kp/cancel') { // Kristal Bardak siparişini iptal et: kargoya verilmemiş olmalı; Sürat kaydı varsa Sürat'ta da silinir; stoktan düştüyse geri gelir
    if (!env.KDB) return bad('Kristal Bardak verisi bağlı değil.'); const id = Number(body.id) || 0; if (!(id > 0)) return bad('Sipariş bulunamadı.');
    const o = await env.KDB.prepare('SELECT id, status, bk_id, bk_status, tracking_no FROM orders WHERE id=?1').bind(id).first(); if (!o) return bad('Sipariş bulunamadı.');
    const kayit = o.status === 'kargoda' && o.bk_id && String(o.bk_status || '') === 'Gönderi kaydı açıldı'; // Sürat kaydı açık, kargo henüz almamış
    if (!['yeni', 'hazirlaniyor'].includes(o.status) && !kayit) return bad('Bu sipariş kargoya verilmiş ya da kapanmış, iptal edilemez.');
    const d = await srDropGid(env, kpGid(id)); if (d.fulfilled) return bad('Bu siparişin Sürat takip numarası geldi (kargoya verildi); iptal edilemez.');
    const warn = [...d.warn]; if (o.bk_id && !d.sent) warn.push('Sürat kaydı (' + o.bk_id + ') Backstage\'den açılmamış, Sürat\'ta silinemedi.');
    const ts = new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
    await env.KDB.batch([env.KDB.prepare("UPDATE orders SET status='iptal', status_date=?2 WHERE id=?1").bind(id, ts.slice(0, 10)), env.KDB.prepare('INSERT INTO order_log(order_id, ts, from_status, to_status) VALUES(?1,?2,?3,?4)').bind(id, ts, o.status, 'iptal')]);
    TABLET_CACHE.at = 0; try { await kpStockSync(env); } catch (e) {} return json({ ok: true, sr: d.cancelled, warn }); }
  if (path === '/api/kp/get') { // düzenleme için Kristal Bardak siparişi
    if (!env.KDB) return bad('Kristal Bardak verisi bağlı değil.'); const id = Number(body.id) || 0;
    const o = await env.KDB.prepare('SELECT id, created_at, channel, customer_name, phone, city, district, address, note, pack_1, pack_2, pack_6, qty_elmas, qty_kristal, amount_tl, status, pay_type, free_reason, free_ref, bk_id FROM orders WHERE id=?1').bind(id).first(); if (!o) return bad('Sipariş bulunamadı.');
    const sr = await env.DB.prepare('SELECT 1 FROM sr_ship WHERE gid=?1').bind(kpGid(id)).first(); return json({ ok: true, order: o, sr: !!(sr || o.bk_id) }); }
  if (path === '/api/kp/edit') { // Kristal Bardak siparişini düzenle (Sürat kaydı yoksa); stok farkı kendiliğinden düzelir
    if (!env.KDB) return bad('Kristal Bardak verisi bağlı değil.'); const id = Number(body.id) || 0;
    const cur = await env.KDB.prepare('SELECT id, status, bk_id FROM orders WHERE id=?1').bind(id).first(); if (!cur) return bad('Sipariş bulunamadı.');
    if (!['yeni', 'hazirlaniyor'].includes(cur.status)) return bad('Bu sipariş kargoya verilmiş ya da kapanmış, düzenlenemez.');
    if (cur.bk_id || await env.DB.prepare('SELECT 1 FROM sr_ship WHERE gid=?1').bind(kpGid(id)).first()) return bad('Bu siparişin Sürat kaydı var. Düzenlemek için önce Sürat bekleyen\'e al.');
    const P = kpParse(await kpSettings(env), body); if (P.err) return bad(P.err); const o = P.o;
    await env.KDB.prepare(`UPDATE orders SET channel=?2, customer_name=?3, phone=?4, city=?5, district=?6, address=?7, pack_1=?8, pack_2=?9, pack_6=?10, qty_elmas=?11, qty_kristal=?12, amount_tl=?13, note=?14, pay_type=?15, free_reason=?16, free_ref=?17 WHERE id=?1`)
      .bind(id, o.channel, o.name, o.phone, o.city, o.district, o.address, o.p1, o.p2, o.p6, o.e, o.k, P.amt, o.note, P.pay, P.free ? P.why : null, P.free ? P.fref : null).run();
    TABLET_CACHE.at = 0; try { await kpStockSync(env); } catch (e) {} return json({ ok: true, id, amount: P.amt }); }
  if (path === '/api/bs/cancel') { // Beş Site siparişini iptal et: WordPress'te "İptal"; Sürat kaydı varsa Sürat'ta silinir; stoktan düştüyse geri eklenir
    const id = Number(body.id) || 0; if (!(id > 0)) return bad('Sipariş bulunamadı.');
    const w = await wcApi(env, '/orders/' + id); if (!w.ok || !w.data) return bad('Beş Site siparişi okunamadı.', 502);
    const o = w.data, kod = ((o.meta_data || []).find(x => x.key === '_bs_kargo_kod') || {}).value;
    if (!['processing', 'on-hold', 'pending'].includes(o.status)) return bad('Bu sipariş kargoya verilmiş ya da kapanmış, iptal edilemez.');
    let warn = '', srOk = false;
    if (kod) { const cr = await srCreds(env, 'cod'); let r; try { r = cr.acct === 'cod' ? await srCancelRest(cr, kod) : { ok: false, msg: 'kapıda ödeme carisi bağlı değil' }; } catch (e) { r = { ok: false, msg: String(e.message || e).slice(0, 200) }; }
      if (r.ok || r.notFound) srOk = true; else warn = 'Sürat kaydı (' + kod + ') silinemedi: ' + (r.msg || 'bilinmeyen hata') + '. Etiketi kullanma; gerekirse eKargo\'dan sil.'; }
    const up = await wcApi(env, '/orders/' + id, { method: 'PUT', body: { status: 'cancelled' } }); if (!up.ok) return bad('WordPress siparişi iptal edilemedi: ' + ((up.data && up.data.message) || up.status) + (srOk ? ' (Sürat kaydı silindi.)' : ''), 502);
    try { await wcApi(env, '/orders/' + id + '/notes', { method: 'POST', body: { note: 'Sipariş iptal edildi (Lilya Backstage' + (env.USER ? ' · ' + env.USER : '') + ')' + (kod ? (srOk ? '; Sürat kaydı ' + kod + ' silindi.' : '; Sürat kaydı ' + kod + ' silinemedi.') : '.') } }); } catch (e) {}
    if (kod) { try { await env.DB.batch([env.DB.prepare('DELETE FROM bs_ship WHERE id=?1').bind(id), env.DB.prepare('CREATE TABLE IF NOT EXISTS bs_printed(id INTEGER PRIMARY KEY, at TEXT)'), env.DB.prepare('DELETE FROM bs_printed WHERE id=?1').bind(id)]); } catch (e) {} }
    BS_CACHE.at = 0; TABLET_CACHE.at = 0; try { await bsStockSync(env, true); } catch (e) {}
    return json({ ok: true, sr: srOk, warn }); }
  if (path === '/api/bs/products') { // yeni / düzenle formu için Beş Site ürünleri
    const r = await wcApi(env, '/products?per_page=50&_fields=id,sku,name,price,status'); if (!r.ok) return bad('Beş Site ürünleri okunamadı.', 502);
    return json({ ok: true, items: (r.data || []).filter(p => p.status !== 'trash').map(p => ({ id: p.id, sku: p.sku || '', name: p.name, price: Number(p.price) || 0, site: BS_SKU_SITE[p.sku] || '' })) }); }
  if (path === '/api/bs/get') { // düzenleme için Beş Site siparişi
    const id = Number(body.id) || 0; const w = await wcApi(env, '/orders/' + id); if (!w.ok || !w.data) return bad('Beş Site siparişi okunamadı.', 502);
    const o = w.data, r = bsRow(o), a = o.shipping && o.shipping.address_1 ? o.shipping : o.billing;
    return json({ ok: true, order: { ...r, first: a.first_name || '', last: a.last_name || '', addr1: a.address_1 || '', addr2: a.address_2 || '', lines: (o.line_items || []).map(l => ({ lid: l.id, pid: l.product_id, sku: l.sku || '', name: l.name, qty: Number(l.quantity) || 1, total: Number(l.total) || 0 })) } }); }
  if (path === '/api/bs/new' || path === '/api/bs/edit') { // Beş Site siparişi oluştur / düzenle (WordPress'e yazılır; arkadaşın panelinde de görünür)
    const P = bsParse(body); if (P.err) return bad(P.err);
    const pr = await wcApi(env, '/products?per_page=50&_fields=id,sku,name,price'); if (!pr.ok) return bad('Beş Site ürünleri okunamadı.', 502);
    const PM = new Map((pr.data || []).map(p => [Number(p.id), p])); for (const x of P.items) if (!PM.has(x.pid)) return bad('Ürün bulunamadı (' + x.pid + ').');
    const base = P.items.map(x => (Number(PM.get(x.pid).price) || 0) * x.qty), bt = base.reduce((s, v) => s + v, 0); // tutar ürünlere fiyat oranıyla dağıtılır
    let left = P.amount; const tot = P.items.map((x, i) => { if (i === P.items.length - 1) return r2(left); const v = r2(bt > 0 ? P.amount * base[i] / bt : P.amount / P.items.length); left -= v; return v; });
    const mahN = P.mah.replace(/\s*(mah\.?|mahallesi)$/i, '').trim(), a1 = mahN && !P.addr.toLocaleLowerCase('tr').includes(mahN.toLocaleLowerCase('tr')) ? `${mahN} Mah. ${P.addr}` : P.addr;
    const site = BS_SKU_SITE[PM.get(P.items[0].pid).sku] || '', ad = { first_name: P.first, last_name: P.last, phone: P.phone, address_1: a1, address_2: '', city: P.ilce, state: 'TR' + String(P.il).padStart(2, '0'), postcode: '', country: 'TR' };
    const meta = [{ key: '_bs_odeme', value: P.odeme }, { key: '_bs_mahalle', value: P.mah }];
    if (path === '/api/bs/new') {
      const ord = { status: 'processing', payment_method: 'cod', payment_method_title: 'Kapıda Ödeme', set_paid: false, billing: { ...ad }, shipping: { ...ad }, customer_note: P.note, meta_data: [{ key: '_bs_site', value: site }, ...meta],
        line_items: P.items.map((x, i) => ({ product_id: x.pid, quantity: x.qty, subtotal: String(tot[i]), total: String(tot[i]) })) };
      const r = await wcApi(env, '/orders', { method: 'POST', body: ord }); if (!r.ok || !r.data || !r.data.id) return bad('WordPress siparişi oluşturamadı: ' + ((r.data && r.data.message) || r.status), 502);
      try { await wcApi(env, '/orders/' + r.data.id + '/notes', { method: 'POST', body: { note: 'Sipariş Lilya Backstage\'den oluşturuldu' + (env.USER ? ' (' + env.USER + ')' : '') + '.' } }); } catch (e) {}
      BS_CACHE.at = 0; TABLET_CACHE.at = 0; try { await bsStockSync(env, true); } catch (e) {}
      const warn = Math.abs((Number(r.data.total) || 0) - P.amount) > 0.01 ? 'WordPress toplamı ' + r.data.total + ' TL çıktı, girilen ' + P.amount + ' TL. Siparişi kontrol et.' : '';
      return json({ ok: true, id: r.data.id, total: Number(r.data.total) || 0, warn }); }
    const id = Number(body.id) || 0; const w = await wcApi(env, '/orders/' + id); if (!w.ok || !w.data) return bad('Beş Site siparişi okunamadı.', 502);
    const o = w.data; if (!['processing', 'on-hold'].includes(o.status)) return bad('Bu sipariş "Yeni" durumunda değil, düzenlenemez.');
    if (((o.meta_data || []).find(x => x.key === '_bs_kargo_kod') || {}).value) return bad('Bu siparişin Sürat kaydı var, düzenlenemez. Gerekirse iptal edip yeniden oluştur.');
    const old = o.line_items || [], keep = new Set(P.items.map(x => x.lid).filter(Boolean)), L = [];
    for (const l of old) if (!keep.has(l.id)) L.push({ id: l.id, product_id: null, quantity: 0 }); // kaldırılan ürün
    P.items.forEach((x, i) => { const ol = x.lid && old.find(l => l.id === x.lid); L.push(ol && Number(ol.product_id) === x.pid ? { id: x.lid, quantity: x.qty, subtotal: String(tot[i]), total: String(tot[i]) } : { product_id: x.pid, quantity: x.qty, subtotal: String(tot[i]), total: String(tot[i]) });
      if (ol && Number(ol.product_id) !== x.pid) L.unshift({ id: ol.id, product_id: null, quantity: 0 }); });
    const r = await wcApi(env, '/orders/' + id, { method: 'PUT', body: { billing: { ...(o.billing || {}), ...ad }, shipping: { ...ad }, customer_note: P.note, meta_data: meta, line_items: L } });
    if (!r.ok || !r.data) return bad('WordPress siparişi güncellenemedi: ' + ((r.data && r.data.message) || r.status), 502);
    try { await wcApi(env, '/orders/' + id + '/notes', { method: 'POST', body: { note: 'Sipariş Lilya Backstage\'de düzenlendi' + (env.USER ? ' (' + env.USER + ')' : '') + '.' } }); } catch (e) {}
    BS_CACHE.at = 0; TABLET_CACHE.at = 0; try { await bsStockSync(env, true); } catch (e) {}
    const warn = Math.abs((Number(r.data.total) || 0) - P.amount) > 0.01 ? 'WordPress toplamı ' + r.data.total + ' TL çıktı, girilen ' + P.amount + ' TL. Siparişi kontrol et.' : '';
    return json({ ok: true, id, total: Number(r.data.total) || 0, warn }); }
  if (path === '/api/shorder/cancel') { // Shopify siparişini iptal et (kargolanmamış; Sürat kaydı varsa Sürat'ta silinir; para iadesi YAPILMAZ, stok geri)
    const c = await shCreds(env); if (!shConfigured(c)) return bad('Shopify bağlı değil.');
    const gid = String(body.gid || ''); if (!/^gid:\/\/shopify\/Order\/\d+$/.test(gid)) return bad('Sipariş bulunamadı.');
    let o; try { o = (await shGql(env, c, `query($id:ID!){order(id:$id){id name cancelledAt displayFulfillmentStatus}}`, { id: gid })).order; } catch (e) { return bad(String(e.message || e)); }
    if (!o) return bad('Sipariş bulunamadı.'); if (o.cancelledAt) return bad('Bu sipariş zaten iptal edilmiş.');
    if (!SH_OPEN_FS.includes(o.displayFulfillmentStatus)) return bad('Bu sipariş kargolanmış, iptal edilemez.');
    const d = await srDropGid(env, gid); if (d.fulfilled) return bad("Bu sipariş Shopify'da kargolandı olarak işlendi; iptal edilemez.");
    const M1 = `mutation($id:ID!,$m:OrderCancelRefundMethodInput){orderCancel(orderId:$id,reason:CUSTOMER,refundMethod:$m,restock:true,notifyCustomer:false,staffNote:"Lilya Backstage"){job{id} orderCancelUserErrors{field message}}}`;
    const M2 = `mutation($id:ID!){orderCancel(orderId:$id,reason:CUSTOMER,refund:false,restock:true,notifyCustomer:false,staffNote:"Lilya Backstage"){job{id} orderCancelUserErrors{field message}}}`;
    let r; try { r = await shGql(env, c, M1, { id: gid, m: { originalPaymentMethodsRefund: false } }); } catch (e) { if (!/refundMethod|OrderCancelRefundMethodInput/i.test(String(e.message))) return bad(shAddrErr(e) + (d.cancelled ? ' (Sürat kaydı silindi.)' : '')); try { r = await shGql(env, c, M2, { id: gid }); } catch (e2) { return bad(shAddrErr(e2)); } }
    const ue = (r.orderCancel && r.orderCancel.orderCancelUserErrors) || []; if (ue.length) return bad('Shopify iptal etmedi: ' + ue.map(x => x.message).join(' · ') + (d.cancelled ? ' (Sürat kaydı silindi.)' : ''));
    try { await syncShopifyOrders(env, { pages: 1 }); } catch (e) {} TABLET_CACHE.at = 0;
    return json({ ok: true, name: o.name, sr: d.cancelled, warn: d.warn }); }
  if (path === '/api/shorder/get') { // düzenleme için Shopify siparişi
    const c = await shCreds(env); if (!shConfigured(c)) return bad('Shopify bağlı değil.');
    const gid = String(body.gid || ''); if (!/^gid:\/\/shopify\/Order\/\d+$/.test(gid)) return bad('Sipariş bulunamadı.');
    let o; try { o = (await shGql(env, c, `query($id:ID!){order(id:$id){id name note cancelledAt displayFulfillmentStatus lineItems(first:50){nodes{id name sku currentQuantity variant{id} originalUnitPriceSet{shopMoney{amount}}}}}}`, { id: gid })).order; } catch (e) { return bad(String(e.message || e)); }
    if (!o) return bad('Sipariş bulunamadı.'); const sr = await env.DB.prepare('SELECT 1 FROM sr_ship WHERE gid=?1').bind(gid).first();
    return json({ ok: true, order: { gid, name: o.name, note: o.note || '', open: !o.cancelledAt && SH_OPEN_FS.includes(o.displayFulfillmentStatus), sr: !!sr,
      lines: (o.lineItems.nodes || []).filter(l => l.currentQuantity > 0).map(l => ({ id: l.id, name: l.name, sku: l.sku || '', qty: l.currentQuantity, ext: l.variant ? String(l.variant.id).split('/').pop() : '', price: Number(((l.originalUnitPriceSet || {}).shopMoney || {}).amount) || 0 })) } }); }
  if (path === '/api/shorder/edit') { // Shopify siparişini düzenle: adet / ürün ekle-çıkar (Shopify sipariş düzenleme), not
    const c = await shCreds(env); if (!shConfigured(c)) return bad('Shopify bağlı değil.');
    const gid = String(body.gid || ''); if (!/^gid:\/\/shopify\/Order\/\d+$/.test(gid)) return bad('Sipariş bulunamadı.');
    if (await env.DB.prepare('SELECT 1 FROM sr_ship WHERE gid=?1').bind(gid).first()) return bad('Bu siparişin Sürat kaydı var. Düzenlemek için önce Sürat bekleyen\'e al.');
    let o; try { o = (await shGql(env, c, `query($id:ID!){order(id:$id){id name note cancelledAt displayFulfillmentStatus lineItems(first:50){nodes{id currentQuantity variant{id}}}}}`, { id: gid })).order; } catch (e) { return bad(String(e.message || e)); }
    if (!o || o.cancelledAt || !SH_OPEN_FS.includes(o.displayFulfillmentStatus)) return bad('Bu sipariş kargolanmış ya da iptal edilmiş, düzenlenemez.');
    const want = new Map((Array.isArray(body.lines) ? body.lines : []).map(x => [String(x.id), Math.max(0, Math.min(999, parseInt(x.qty, 10) || 0))]));
    const add = (Array.isArray(body.add) ? body.add : []).filter(x => /^\d+$/.test(String(x.ext || '')) && Number(x.qty) > 0).slice(0, 20).map(x => ({ ext: String(x.ext), qty: Math.min(999, parseInt(x.qty, 10) || 1) }));
    const cur = (o.lineItems.nodes || []).filter(l => l.currentQuantity > 0), ch = cur.filter(l => want.has(l.id) && want.get(l.id) !== l.currentQuantity);
    if (!add.length && cur.every(l => (want.has(l.id) ? want.get(l.id) : l.currentQuantity) === 0)) return bad('En az bir ürün kalmalı. Siparişi kaldırmak için "İptal et"i kullan.');
    const num = (s) => String(s || '').split('/').pop(), E = (r, k) => { const ue = (r[k] && r[k].userErrors) || []; if (ue.length) throw new Error('Shopify kabul etmedi: ' + ue.map(x => x.message).join(' · ')); return r[k]; };
    try {
      if (ch.length || add.length) {
        const b = E(await shGql(env, c, `mutation($id:ID!){orderEditBegin(id:$id){calculatedOrder{id lineItems(first:50){nodes{id quantity variant{id}}}} userErrors{field message}}}`, { id: gid }), 'orderEditBegin');
        const co = b.calculatedOrder, CL = co.lineItems.nodes || [];
        for (const l of ch) { const cl = CL.find(n => num(n.id) === num(l.id)) || (CL.filter(n => n.variant && l.variant && n.variant.id === l.variant.id).length === 1 ? CL.find(n => n.variant && l.variant && n.variant.id === l.variant.id) : null);
          if (!cl) throw new Error('Shopify düzenlemesinde ürün satırı bulunamadı.');
          E(await shGql(env, c, `mutation($id:ID!,$li:ID!,$q:Int!){orderEditSetQuantity(id:$id,lineItemId:$li,quantity:$q,restock:true){calculatedOrder{id} userErrors{field message}}}`, { id: co.id, li: cl.id, q: want.get(l.id) }), 'orderEditSetQuantity'); }
        for (const x of add) E(await shGql(env, c, `mutation($id:ID!,$v:ID!,$q:Int!){orderEditAddVariant(id:$id,variantId:$v,quantity:$q,allowDuplicates:true){calculatedOrder{id} userErrors{field message}}}`, { id: co.id, v: 'gid://shopify/ProductVariant/' + x.ext, q: x.qty }), 'orderEditAddVariant');
        E(await shGql(env, c, `mutation($id:ID!){orderEditCommit(id:$id,notifyCustomer:false,staffNote:"Lilya Backstage"){order{id name} userErrors{field message}}}`, { id: co.id }), 'orderEditCommit'); }
      const note = String(body.note == null ? (o.note || '') : body.note).trim().slice(0, 1000);
      if (note !== String(o.note || '').trim()) E(await shGql(env, c, `mutation($input:OrderInput!){orderUpdate(input:$input){order{id} userErrors{field message}}}`, { input: { id: gid, note } }), 'orderUpdate');
    } catch (e) { const m = String(e.message || e); return bad(/access|scope|denied/i.test(m) && !/kabul etmedi/.test(m) ? 'Shopify uygulamasında sipariş düzenleme izni yok: Dev Dashboard → Lilya Backstage → yeni sürüm → Access scopes\'a write_order_edits ekle → Release, sonra mağazada onayla.' : m); }
    try { await syncShopifyOrders(env, { pages: 1 }); } catch (e) {} TABLET_CACHE.at = 0;
    return json({ ok: true, name: o.name }); }
  if (path === '/api/bs/ret') { // iade depoya ulaştı: WordPress'te "İade edildi", stok (eşlenmişse) geri gelir
    const id = Number(body.id) || 0; if (!(id > 0)) return bad('Sipariş bulunamadı.');
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS bs_ret(id INTEGER PRIMARY KEY, at TEXT)').run();
    if (await env.DB.prepare('SELECT 1 FROM bs_ret WHERE id=?1').bind(id).first()) return bad('Bu iade zaten teslim alınmış.');
    const up = await wcApi(env, '/orders/' + id, { method: 'PUT', body: { status: 'iade' } }); if (!up.ok) return bad('WordPress siparişi güncellenemedi: ' + ((up.data && up.data.message) || up.text || up.status), 502);
    try { await wcApi(env, '/orders/' + id + '/notes', { method: 'POST', body: { note: 'İade depoya ulaştı (Lilya Backstage).' } }); } catch (e) {}
    await env.DB.prepare('INSERT INTO bs_ret(id, at) VALUES(?1,?2)').bind(id, iso()).run(); BS_CACHE.at = 0;
    const before = new Map(((await env.DB.prepare('SELECT sku, k, q FROM bs_stock WHERE oid=?1').bind(id).all().catch(() => ({ results: [] }))).results || []).map(r => [r.sku, r]));
    try { await bsStockSync(env, true); } catch (e) {}
    const lines = [...before.values()].filter(r => r.q > 0).map(r => ({ pkey: r.k, qty: r.q }));
    return json({ ok: true, lines, orderNo: 'BS' + id }); }
  if (path === '/api/bs/ships') { // Beş Site etiketleri (Backstage'den verilen gönderiler)
    const ids = (Array.isArray(body.ids) ? body.ids : []).map(Number).filter(x => x > 0).slice(0, 200); if (!ids.length) return json({ ok: true, ships: [] });
    const rows = await selectIn(env, 'SELECT * FROM bs_ship', 'id', ids), IMG = await bsImgs(env).catch(() => new Map()), OG = {}; for (const r of rows) if (r.site && !(r.site in OG)) OG[r.site] = await bsSiteImg(r.site);
    const li = (t, site) => JSON.parse(t || '[]').map(l => ({ ...l, image: l.image || IMG.get(l.sku) || OG[site] || '' }));
    const ships = rows.map(r => ({ ref: r.ref, gid: 'bs:' + r.id, order_no: r.ref, adet: r.adet, desi: r.desi, at: r.at, tracking: r.tracking || null, mode: 'bs', printed_at: r.at, addr: JSON.parse(r.addr || '{}'), lines: li(r.lines, r.site) }));
    const have = new Set(rows.map(r => r.id)); // Beş Site panelinden ("Sürat'e kaydet") açılan gönderiler: etiket WordPress siparişinden kurulur
    for (const id of ids.filter(x => !have.has(x)).slice(0, 40)) { const w = await wcApi(env, '/orders/' + id); if (!w.ok || !w.data) continue; const o = w.data, M = (k) => { const m = (o.meta_data || []).find(x => x.key === k); return m ? m.value : ''; }, kod = M('_bs_kargo_kod'); if (!kod) continue;
      const a = o.shipping && o.shipping.address_1 ? o.shipping : o.billing, site = M('_bs_site') || o.created_via || '', og = await bsSiteImg(site), tel = String(a.phone || (o.billing || {}).phone || '').replace(/\D/g, '').replace(/^90(?=\d{10}$)/, '').replace(/^0(?=\d{10}$)/, '');
      const L = (o.line_items || []).map(l => ({ name: l.name, sku: l.sku || '', qty: Number(l.quantity) || 1, code: '', factor: 1, unit: Number(l.price) || 0, image: IMG.get(l.sku) || og || '' }));
      const cod = r2(Number(M('_bs_kargo_tutar')) || Number(o.total) || 0), codTip = M('_bs_kargo_tur') === 'kapida' || o.payment_method === 'cod' ? (M('_bs_odeme') === 'kart' ? 2 : 1) : 0;
      ships.push({ ref: kod, gid: 'bs:' + id, order_no: kod, adet: 1, desi: 0, at: o.date_created ? String(o.date_created) + '+03:00' : iso(), tracking: M('_bs_kargo_takip') || null, mode: 'bs', printed_at: iso(), lines: L,
        addr: { name: [a.first_name, a.last_name].filter(Boolean).join(' '), adres: [a.address_1, a.address_2].filter(Boolean).join(' '), il: /^TR\d\d$/.test(a.state || '') ? BS_IL[Number(a.state.slice(2)) - 1] || '' : '', ilce: a.city || '', zip: '', tel, email: '', icerik: L.map(l => `${l.qty}x ${l.sku || l.name}`).join(', '), codTip, cod: codTip ? cod : 0, bs: BS_SITE_AD[site] || site } }); }
    return json({ ok: true, ships }); }
  if (path === '/api/bs/ship') { // Beş Site siparişi Sürat'a (kapıda ödeme carisi), kod BS+sipariş no (WordPress eklentisiyle aynı); siparişe kargo kodu yazılır
    const id = Number(body.id) || 0; if (!(id > 0)) return bad('Sipariş bulunamadı.');
    if (await env.DB.prepare('SELECT 1 FROM bs_ship WHERE id=?1').bind(id).first()) return bad('Bu siparişin Sürat gönderisi zaten Backstage\'den açılmış.');
    if ((await getSetting(env, 'sr_mode')) !== 'api') return bad('Sürat web servis modu kapalı.');
    const cr = await srCreds(env, 'cod'); if (cr.acct !== 'cod' || !cr.pass) return bad('Sürat kapıda ödeme carisi bağlı değil.');
    const w = await wcApi(env, '/orders/' + id); if (!w.ok || !w.data) return bad('Beş Site siparişi okunamadı: ' + ((w.data && w.data.message) || w.text || ('kod ' + w.status)), 502);
    const o = w.data, M = (k) => { const m = (o.meta_data || []).find(x => x.key === k); return m ? m.value : ''; };
    if (!['processing', 'on-hold'].includes(o.status)) return bad('Bu sipariş "Yeni" durumunda değil (' + o.status + ').');
    if (M('_bs_kargo_kod')) return bad('Bu siparişin Sürat kaydı zaten var: ' + M('_bs_kargo_kod') + ' (Beş Site panelinden kaydedilmiş).');
    const a = o.shipping && o.shipping.address_1 ? o.shipping : o.billing, name = [a.first_name, a.last_name].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
    const adres = [a.address_1, a.address_2].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim(), il = /^TR\d\d$/.test(a.state || '') ? BS_IL[Number(a.state.slice(2)) - 1] || '' : '', ilce = String(a.city || '').trim();
    const tel = (() => { let d = String(a.phone || (o.billing || {}).phone || '').replace(/\D/g, ''); if (d.startsWith('90') && d.length === 12) d = d.slice(2); if (d.startsWith('0') && d.length === 11) d = d.slice(1); return d; })();
    const miss = [!name && 'ad soyad', !adres && 'adres', !ilce && 'ilçe', !il && 'il', !/^5\d{9}$/.test(tel) && 'cep telefonu'].filter(Boolean); if (miss.length) return bad('Adreste eksik var: ' + miss.join(', ') + '.');
    const IMG = await bsImgs(env).catch(() => new Map()), site = M('_bs_site') || o.created_via || '', ogI = await bsSiteImg(site), L = (o.line_items || []).map(l => ({ name: l.name, sku: l.sku || '', qty: Number(l.quantity) || 1, code: '', factor: 1, unit: Number(l.price) || 0, image: IMG.get(l.sku) || IMG.get('id:' + l.product_id) || ogI || '' }));
    const cod = r2(Number(o.total) || 0), codTip = M('_bs_odeme') === 'kart' ? 2 : 1; if (!(cod > 0)) return bad('Sipariş tutarı 0; kapıda ödeme tutarı yok.');
    const adet = Math.max(1, Math.min(20, parseInt(body.adet, 10) || 1)), desi = Math.max(0.5, Math.min(300, Number(String(body.desi || cr.desi || 2).replace(',', '.')) || 2));
    const ref = 'BS' + id, icerik = L.map(l => `${l.qty}x ${l.sku || l.name}`).join(', ').slice(0, 100);
    const g = { kisikurum: name, aliciadresi: adres, il, ilce, telefoncep: tel, telefonev: '', telefonis: '', email: '', alicikodu: '', kargoturu: 3, odemetipi: 1, adet, birimdesi: desi, desi, birimkg: 1, kg: 1, kargoicerigi: icerik, ozelkargotakipno: ref, referansno: ref, kapidanodemetahsilattipi: codTip, kapidanodemetutari: cod, ekhizmetler: '', sevkadresi: '', teslimsekli: 1, irsaliyeserino: 'BS', irsaliyesirano: String(id) };
    let res; try { res = await srSendRest(cr, g); } catch (e) { await setSetting(env, 'sr_err', iso() + ' · BS' + id + ' · ' + String(e.message || e).slice(0, 200)); return bad(e.dup ? 'Sürat\'te ' + ref + ' zaten kayıtlı (Beş Site panelinden verilmiş olabilir). Panelde kontrol et.' : String(e.message || e)); }
    try { const q = await srQueryRest(cr, ref); if (q.no) res.barcode = q.no; } catch (e) {}
    const addr = { name, adres, il, ilce, zip: '', tel, email: '', icerik, codTip, cod, bs: BS_SITE_AD[site] || site }, at = iso();
    await env.DB.prepare('INSERT OR REPLACE INTO bs_ship(id, ref, tracking, adet, desi, addr, lines, msg, at, site) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)').bind(id, ref, res.barcode || '', adet, desi, JSON.stringify(addr), JSON.stringify(L), res.msg, at, site).run();
    const meta = [{ key: '_bs_kargo_kod', value: ref }, { key: '_bs_kargo_tur', value: 'kapida' }, { key: '_bs_kargo_tutar', value: String(cod) }, { key: '_bs_kargo_sira', value: '1' }]; if (res.barcode) meta.push({ key: '_bs_kargo_takip', value: res.barcode });
    const up = await wcApi(env, '/orders/' + id, { method: 'PUT', body: { meta_data: meta } });
    let warn = ''; if (!up.ok) warn = 'Sürat kaydı açıldı ama WordPress siparişine yazılamadı (' + ((up.data && up.data.message) || up.status) + '). Beş Site panelinde bu siparişe tekrar "Sürat\'e kaydet" BASMA.';
    try { await wcApi(env, '/orders/' + id + '/notes', { method: 'POST', body: { note: `Sürat Kargo'ya kaydedildi (Lilya Backstage): ${ref}, kapıda ${cod.toLocaleString('tr-TR')} TL tahsil edilecek${codTip === 2 ? ' (kredi kartı)' : ''}.` } }); } catch (e) {}
    BS_CACHE.at = 0;
    return json({ ok: true, warn, ship: { ref, gid: 'bs:' + id, order_no: ref, adet, desi, at, tracking: res.barcode || null, mode: 'bs', printed_at: at, addr, lines: L } }); }
  if (path === '/api/bs/raw') { // Beş Site (WooCommerce) bağlantı denemesi: son siparişler ham hâliyle (salt okuma)
    const r = await wcApi(env, '/orders?per_page=' + Math.min(20, Math.max(1, Number(body.n) || 3)) + (body.status ? '&status=' + encodeURIComponent(body.status) : ''));
    const st = body.statuses ? await wcApi(env, '/reports/orders/totals') : null; return json({ ...r, statuses: st && st.data }); }
  if (path === '/api/kp/prices') { if (!env.KDB) return bad('Kristal Bardak veritabanı bağlı değil.'); const x = await kpSettings(env); return json({ ok: true, p: { k1: x.price_1, k2: x.price_2, k6: x.price_6, e1: x.price_e1, e2: x.price_e2, e6: x.price_e6 } }); }
  if (path === '/api/kp/new') { // Kristal Bardak elle sipariş (WhatsApp / site): Kristal Panel'deki "Yeni sipariş" ile aynı kurallar
    if (!env.KDB) return bad('Kristal Bardak veritabanı bağlı değil.');
    const P = kpParse(await kpSettings(env), body); if (P.err) return bad(P.err); const { o, amt, free, why, fref } = P;
    const now = new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 19).replace('T', ' '), dt = String(body.at || '');
    const created = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(dt) ? dt.slice(0, 16).replace('T', ' ') + ':00' : now;
    const row = await env.KDB.prepare(`INSERT INTO orders(created_at,order_date,channel,customer_name,phone,city,district,address,pack_1,pack_2,pack_6,qty_elmas,qty_kristal,amount_tl,note,status,status_date,ext_ref,pay_type,free_reason,free_ref)
      VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,'yeni',?16,NULL,?17,?18,?19) RETURNING id`)
      .bind(created, created.slice(0, 10), o.channel, o.name, o.phone, o.city, o.district, o.address, o.p1, o.p2, o.p6, o.e, o.k, amt, o.note, now, free ? 'nakit' : body.pay === 'kart' ? 'kart' : 'nakit', free ? why : null, free ? fref : null).first();
    await env.KDB.prepare('INSERT INTO order_log(order_id,ts,from_status,to_status) VALUES(?1,?2,NULL,?3)').bind(row.id, now, 'yeni').run();
    return json({ ok: true, id: row.id, amount: amt }); }
  if (path === '/api/kp/ships') { // etiket için Sürat gönderileri (sipariş başına son gönderi)
    const ids = (Array.isArray(body.ids) ? body.ids : []).map(Number).filter(x => x > 0).slice(0, 200); if (!ids.length) return json({ ok: true, ships: [] });
    const rows = (await selectIn(env, 'SELECT * FROM sr_ship', 'gid', ids.map(kpGid))).filter(r => r.mode !== 'manual'), last = new Map(); for (const r of rows.sort((x, y) => String(x.at).localeCompare(String(y.at)))) last.set(r.gid, r);
    return json({ ok: true, ships: [...last.values()].map(r => ({ ...r, addr: JSON.parse(r.addr || '{}'), lines: JSON.parse(r.lines || '[]') })) }); }
  if (path === '/api/kp/owner') { // geçiş: Kristal Bardak kargosu Backstage'e alınır; panelin yoldaki gönderileri Backstage takibine aktarılır
    if (!env.KDB) return bad('Kristal Bardak veritabanı bağlı değil.'); let imported = 0;
    if (body.set) { await env.KDB.prepare("INSERT INTO meta(k,v) VALUES('kargo_owner','backstage') ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(); imported = await kpImportShips(env); }
    else if (body.set === false) await env.KDB.prepare("INSERT INTO meta(k,v) VALUES('kargo_owner','panel') ON CONFLICT(k) DO UPDATE SET v=excluded.v").run();
    return json({ ok: true, owner: await kpOwner(env), imported }); }
  if (path === '/api/kpaddr/save') { // adres düzeltmesi Kristal Bardak veritabanına yazılır (sadece kargolanmamış sipariş)
    if (!env.KDB) return bad('Kristal Bardak veritabanı bağlı değil.');
    const id = intOr(body.id, 0), t = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
    const name = t(body.name, 80), phone = String(body.phone || '').replace(/\D/g, '').slice(-10), city = t(body.city, 40), district = t(body.district, 60), address = t(body.address, 300);
    if (!id || !name || !city || !district || address.length < 5) return bad('Ad, il, ilçe ve adres dolu olmalı.');
    if (phone && !/^5\d{9}$/.test(phone)) return bad('Telefon 05xx xxx xx xx biçiminde olmalı.');
    const r = await env.KDB.prepare(`UPDATE orders SET customer_name=?2, phone=?3, city=?4, district=?5, address=?6 WHERE id=?1 AND status IN ('yeni','hazirlaniyor')`).bind(id, name, phone ? '0' + phone : '', city, district, address).run();
    if (!r.meta || !r.meta.changes) return bad('Sipariş bulunamadı ya da kargoya verilmiş.');
    return json({ ok: true }); }
  if (path === '/api/bsp/adsync') { const r = await bsAdsSync(env, true); return r.ok ? json(r) : bad(r.msg); }
  if (path === '/api/kbp/adsync') { const r = await kpAdsSync(env, true); return r.ok ? json(r) : bad(r.msg); }
  if (path === '/api/weather') { try { return json(await weatherData(req, body)); } catch (e) { return json({ temp: null }); } }
  if (path === '/api/market') { try { return json(await marketData(env)); } catch (e) { return json({ at: Date.now(), items: [] }); } }
  if (method !== 'POST' && path !== '/api/export') return bad('Yöntem desteklenmiyor', 405);

  if (path === '/api/products') {
    const name = String(body.name || '').trim(), sku = String(body.sku || '').trim();
    if (!name || !sku) return bad('Ürün adı ve stok kodu gerekli.');
    const key = skuKey(sku);
    if (await env.DB.prepare('SELECT 1 FROM products WHERE key=?1').bind(key).first()) return bad('Bu stok koduyla bir ürün zaten var.');
    const qty = intOr(body.qty, 0); if (qty < 0) return bad('Başlangıç stoğu eksi olamaz.');
    const st = [...ensureProduct(env, key, { sku, name, barcode: body.barcode, cost: body.cost, min: intOr(body.min, 5), channels: Array.isArray(body.channels) ? body.channels : [] }, null)];
    if (qty) st.push(...changeQty(env, key, qty, { type: 'initial', channel: 'manuel' }));
    st.push(REV(env)); await env.DB.batch(st); return json({ ok: true, key });
  }
  if (path === '/api/undcargo/analysis') {
    // Teslim edilemeyen paketler: faturada gidiş ve dönüş için ne kesilmiş (kargo firmasına göre dönüş / gidiş oranı)
    const [oR, rR] = await env.DB.batch([env.DB.prepare(`SELECT o.id, o.order_no, o.date, o.lines, f.cargo, f.ret_cargo FROM orders o LEFT JOIN order_fin f ON f.order_no=o.order_no WHERE o.channel='trendyol' AND (o.lines LIKE '%"und":true%' OR o.id IN (SELECT order_id FROM returns WHERE order_id<>'' AND status<>'rejected')) ORDER BY o.date DESC LIMIT 4000`),
      env.DB.prepare(`SELECT order_id, note, ext_status FROM returns WHERE order_id<>'' AND status<>'rejected'`)]);
    const undR = new Set(rR.results.filter(x => UNDELIVERED_RE.test(String(x.note || '') + ' ' + String(x.ext_status || ''))).map(x => x.order_id)), items = [];
    for (const o of oR.results) { let ls = []; try { ls = JSON.parse(o.lines || '[]'); } catch (e) {} const und = ls.some(l => l.fin && l.fin.und) || undR.has(o.id); if (!und) continue;
      const carrier = (ls.find(l => l.fin && l.fin.carrier) || { fin: {} }).fin.carrier || '', cargo = o.cargo === null || o.cargo === undefined ? null : r2(o.cargo), ret = o.ret_cargo === null || o.ret_cargo === undefined ? null : r2(o.ret_cargo);
      items.push({ no: o.order_no, date: o.date, carrier, cargo, ret, ratio: cargo > 0 && ret !== null ? Math.round(ret / cargo * 100) : null }); }
    const by = new Map(); for (const x of items) { const k = /ptt/i.test(x.carrier) ? 'PTT' : /trendyol|express|tex/i.test(x.carrier) || !x.carrier ? 'Trendyol Express' : x.carrier; const g = by.get(k) || { carrier: k, n: 0, inv: 0, retZero: 0, retSome: 0, ratios: [] }; g.n++;
      if (x.cargo !== null) { g.inv++; if (!x.ret) g.retZero++; else { g.retSome++; if (x.ratio !== null) g.ratios.push(x.ratio); } } by.set(k, g); }
    const groups = [...by.values()].map(g => { const r = g.ratios.sort((a, b) => a - b); return { carrier: g.carrier, n: g.n, inv: g.inv, retZero: g.retZero, retSome: g.retSome, median: r.length ? r[Math.floor(r.length / 2)] : null, min: r.length ? r[0] : null, max: r.length ? r[r.length - 1] : null }; });
    return json({ ok: true, n: items.length, groups, items: items.slice(0, 400) });
  }
  if (path === '/api/retcargo/analysis') {
    // İade kargo faturası analizi: Trendyol'un faturada kestiği iade ücreti hangi fiyata eşit (Tablo 1 / Tablo 2 barem, desi fiyatı)?
    const fee = await loadFees(env), V = 1.2, T2 = [73.33, 78.74]; // Tablo 2 (TEX/PTT, KDV hariç)
    const { results } = await env.DB.prepare(`SELECT f.order_no, f.ret_cargo, f.ret_desi, f.cargo, o.date, o.lines FROM order_fin f JOIN orders o ON o.order_no=f.order_no AND o.channel='trendyol' WHERE f.ret_cargo > 0 ORDER BY o.date DESC LIMIT 3000`).all();
    const near = (a, b) => b !== null && b !== undefined && Math.abs(a - b) <= 0.06, items = [];
    for (const r of results) { let ls = []; try { ls = JSON.parse(r.lines || '[]'); } catch (e) {} let amt = 0, carrier = null, desi = null;
      for (const l of ls) { const f = l.fin || {}; amt += (f.paid !== null && f.paid !== undefined ? Number(f.paid) : Number(f.revenue) || 0); if (f.carrier) carrier = f.carrier; if (Number(f.desi) > 0) desi = Number(f.desi); }
      amt = r2(amt); const rd = Number(r.ret_desi) > 0 ? Number(r.ret_desi) : desi, ret = r2(r.ret_cargo), tier = amt < 200 ? 0 : amt < 350 ? 1 : null;
      const t1 = tier === null ? null : (tier === 0 ? fee.cargoT1 : fee.cargoT2), t2 = tier === null ? null : r2(T2[tier] * V), dp = tyDesiPrice(fee, rd || 1, carrier);
      const cands = [['t1', t1], ['t1', t1 !== null ? r2(t1 / V) : null], ['t2', t2], ['t2', tier === null ? null : T2[tier]], ['desi', dp], ['desi', r2(dp / V)]];
      let cls = 'none'; for (const [k, v] of cands) if (near(ret, v)) { cls = k; break; }
      if (cls === 'none') for (const [k, v] of cands) if (v && near(ret, r2(v * 2))) { cls = k + '2'; break; } // iki iade paketi
      items.push({ no: r.order_no, date: r.date, amt, desi: rd || null, ret, t1, t2, dp, cls, barem: tier !== null && (!rd || rd <= 10), after: String(r.date || '') >= '2026-08-10' }); }
    const sum = (L) => { const o = { n: L.length, t1: 0, t2: 0, desi: 0, none: 0 }; for (const x of L) o[x.cls.replace('2', '')]++; return o; };
    const B = items.filter(x => x.barem), N = items.filter(x => !x.barem);
    return json({ ok: true, n: items.length, barem: { after: sum(B.filter(x => x.after)), before: sum(B.filter(x => !x.after)) }, other: sum(N), items: items.slice(0, 500) });
  }
  if (path === '/api/desi/status') { const s = await getSettings(env, ['desi_ref_pos', 'desi_ref_pass', 'desi_ref_n', 'desi_ref_last', 'desi_ref_err', 'late_stat']); const pos = Number(s.desi_ref_pos) || 0, pass = Number(s.desi_ref_pass) || 0;
    return json({ ok: true, pass, filled: Number(s.desi_ref_n) || 0, daysDone: pos ? Math.max(0, Math.round((Date.now() - pos) / 86400000)) : 0, total: pass === 0 ? 60 : 21, last: s.desi_ref_last || null, err: s.desi_ref_err || '', late: JSON.parse(s.late_stat || 'null') }); }
  if (path === '/api/desi/set') {
    // Ürün desi bilgisi (manuel): Excel'den toplu; ürün kodu / stok kodu / barkodla eşleşir
    const items = (Array.isArray(body.items) ? body.items : []).slice(0, 5000); if (!items.length) return bad('Dosyada desi satırı yok.');
    const P = (await env.DB.prepare('SELECT key, code, sku, barcode, desi_m FROM products').all()).results, F = (v) => skuFold(v), by = new Map();
    for (const p of P) for (const v of [p.key, p.code, p.sku, p.barcode]) if (v && !by.has(F(v))) by.set(F(v), p);
    const st = [], miss = []; let n = 0, same = 0, cleared = 0;
    for (const it of items) { const p = [it.key, it.code, it.sku, it.barcode].map(v => v && by.get(F(v))).find(Boolean); if (!p) { miss.push(String(it.code || it.sku || it.barcode || '?')); continue; }
      const raw = String(it.desi ?? '').trim(); if (!raw) continue; const d = numOrNull(raw.replace(',', '.')); if (d === null || d < 0 || d > 500) { miss.push((p.code || p.sku) + ' (desi geçersiz)'); continue; }
      const v = d > 0 ? Math.round(d * 1000) / 1000 : null; if (v === p.desi_m) { same++; continue; } if (v === null) cleared++; else n++;
      st.push(env.DB.prepare('UPDATE products SET desi_m=?2, updated_at=?3 WHERE key=?1').bind(p.key, v, iso())); }
    if (st.length) { st.push(env.DB.prepare('DELETE FROM daily_stats'), env.DB.prepare('DELETE FROM product_daily'), setStmt(env, 'home_cache', ''), REV(env)); for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90)); }
    return json({ ok: true, updated: n, cleared, same, miss: miss.slice(0, 50), missN: miss.length });
  }
  if (path === '/api/products/info') {
    const key = String(body.key || ''); const sets = [], vals = [];
    if (body.name !== undefined) { const n = String(body.name).trim(); if (!n) return bad('Ürün adı boş olamaz.'); sets.push('name'); vals.push(n);
      const cur = await env.DB.prepare('SELECT name FROM products WHERE key=?1').bind(key).first(); if (cur && cur.name !== n) { sets.push('name_manual'); vals.push(1); } } // elle verilen ad kanaldan ezilmez
    if (body.barcode !== undefined) { sets.push('barcode'); vals.push(String(body.barcode).trim()); }
    if (body.cost !== undefined) { const c = numOrNull(body.cost); if (c !== null && c < 0) return bad('Alış fiyatı eksi olamaz.'); sets.push('cost'); vals.push(c); sets.push('cost_date'); vals.push(null); }
    if (body.min !== undefined) { const m = intOr(body.min, NaN); if (!(m >= 0)) return bad('Düşük stok sınırı geçersiz.'); sets.push('min'); vals.push(m); }
    if (Array.isArray(body.channels)) { sets.push('channels'); vals.push(JSON.stringify(body.channels.map(String))); }
    if (body.sameDay !== undefined) { sets.push('same_day'); vals.push(body.sameDay ? 1 : 0); }
    if (body.buyUrl !== undefined) { const u = String(body.buyUrl || '').trim(); if (u && !/^https?:\/\/[^\s]+$/i.test(u)) return bad('Tedarikçi linki http:// ya da https:// ile başlamalı.'); sets.push('buy_url'); vals.push(u || null); }
    if (body.desi !== undefined) { const d = numOrNull(body.desi); if (d !== null && (d < 0 || d > 500)) return bad('Desi 0–500 arası olmalı.'); sets.push('desi_m'); vals.push(d > 0 ? Math.round(d * 1000) / 1000 : null); }
    if (body.code !== undefined) { // ürün kodunu kullanıcı belirleyebilir: büyük harf, benzersiz
      const cd = String(body.code).trim().toLocaleUpperCase('tr-TR').replace(/\s+/g, '-');
      if (!/^[A-ZÇĞİÖŞÜ0-9][A-ZÇĞİÖŞÜ0-9._\-\/]{0,29}$/.test(cd)) return bad('Ürün kodu 1-30 karakter olmalı; harf, rakam, tire, nokta kullanılabilir.');
      const dup = await env.DB.prepare('SELECT name FROM products WHERE code=?1 AND key<>?2').bind(cd, key).first();
      if (dup) return bad(`${cd} kodu zaten kullanılıyor: ${dup.name}`);
      sets.push('code'); vals.push(cd);
    }
    if (!sets.length) return json({ ok: true });
    const sql = `UPDATE products SET ${sets.map((c, i) => `${c}=?${i + 1}`).join(', ')}, updated_at=?${sets.length + 1} WHERE key=?${sets.length + 2}`;
    const r = await env.DB.batch([env.DB.prepare(sql).bind(...vals, iso(), key), REV(env), ...(body.desi !== undefined ? [env.DB.prepare('DELETE FROM daily_stats'), env.DB.prepare('DELETE FROM product_daily'), setStmt(env, 'home_cache', '')] : [])]);
    if (!r[0].meta.changes) return bad('Ürün bulunamadı.', 404);
    return json({ ok: true });
  }
  // Silinmiş bir ürüne ait geçmiş satışlar: mevcut bir ürüne bağla ya da ürünü aynı anahtarla geri getir (kâr hesabı maliyeti bulsun)
  if (path === '/api/products/relink') {
    const key = String(body.key || ''), into = String(body.into || '');
    if (!key || !into || key === into) return bad('Ürün seçilmedi.');
    if (await env.DB.prepare('SELECT 1 FROM products WHERE key=?1').bind(key).first()) return bad('Bu ürün zaten listede; ürün sayfasından birleştir.');
    let t = await env.DB.prepare('SELECT key, merged_into FROM products WHERE key=?1').bind(into).first();
    for (let i = 0; t && t.merged_into && i < 5; i++) t = await env.DB.prepare('SELECT key, merged_into FROM products WHERE key=?1').bind(t.merged_into).first();
    if (!t) return bad('Seçilen ürün bulunamadı.', 404);
    const pat = '"pkey":' + JSON.stringify(key), rep = '"pkey":' + JSON.stringify(t.key);
    await env.DB.batch([
      env.DB.prepare('UPDATE orders SET lines=replace(lines, ?1, ?2), updated_at=?3 WHERE instr(lines, ?1) > 0').bind(pat, rep, iso()),
      env.DB.prepare('UPDATE returns SET pkey=?2 WHERE pkey=?1').bind(key, t.key),
      env.DB.prepare('UPDATE listings SET pkey=?2 WHERE pkey=?1').bind(key, t.key),
      env.DB.prepare('DELETE FROM daily_stats'), env.DB.prepare('DELETE FROM product_daily'), setStmt(env, 'stats_first', ''), setStmt(env, 'stats_cursor', ''), setStmt(env, 'stats_busy', '0'),
      REV(env)]);
    const job = refreshStats(env, Date.now() + 25000).catch(() => {}); if (ctx && ctx.waitUntil) ctx.waitUntil(job);
    return json({ ok: true, key: t.key });
  }
  if (path === '/api/products/restore') {
    const key = String(body.key || ''), name = String(body.name || '').trim(), sku = String(body.sku || '').trim();
    if (!key || !name) return bad('Ürün adı gerekli.');
    const cost = numOrNull(body.cost); if (cost !== null && cost < 0) return bad('Alış fiyatı eksi olamaz.');
    if (await env.DB.prepare('SELECT 1 FROM products WHERE key=?1').bind(key).first()) return bad('Bu ürün zaten listede.');
    await env.DB.batch([...ensureProduct(env, key, { sku, name, cost }, null), REV(env)]);
    return json({ ok: true, key });
  }
  if (path === '/api/fix1117') { const r = await getSettings(env, ['fix1117_report', 'fix1117_seen', 'fix1117_err']); if (body.seen) { await setSetting(env, 'fix1117_seen', '1'); return json({ ok: true }); } return json({ report: r.fix1117_report && r.fix1117_seen !== '1' ? JSON.parse(r.fix1117_report) : null, err: r.fix1117_err || '' }); }
  if (path === '/api/products/delete') { await env.DB.batch([env.DB.prepare('DELETE FROM products WHERE key=?1').bind(String(body.key || '')), REV(env)]); return json({ ok: true }); }
  if (path === '/api/stock') {
    const key = String(body.key || ''), mode = body.mode, n = intOr(body.n, NaN), note = String(body.note || '').slice(0, 300);
    const p = await env.DB.prepare('SELECT qty FROM products WHERE key=?1').bind(key).first(); if (!p) return bad('Ürün bulunamadı.', 404);
    if (BUNDLES.has(key)) return bad('Bu bir set ürün: stoğu içindeki ürünlerden hesaplanır. Giriş, çıkış ve sayımı içindeki ürünlerin sayfasından yap.');
    if (!Number.isFinite(n) || (n < 0 && !(mode === 'count' && body.allowNeg)) || (mode !== 'count' && n === 0)) return bad('Adet geçersiz.');
    const st = mode === 'count' ? setQty(env, key, n, { type: 'count', channel: 'manuel', note }) : changeQty(env, key, mode === 'in' ? n : -n, { type: mode === 'in' ? 'in' : 'out', channel: 'manuel', note });
    await env.DB.batch([...st, REV(env)]);
    const after = await env.DB.prepare('SELECT qty FROM products WHERE key=?1').bind(key).first();
    return json({ ok: true, qty: after.qty });
  }
  if (path === '/api/products/scan-index') {
    // Barkodla çıkış için hızlı yerel arama: bütün ilan barkod / stok kodu / kanal numaraları → ürün (paket çarpanıyla)
    const { results } = await env.DB.prepare('SELECT barcode, sku, ext, pkey, factor FROM listings').all();
    return json({ ok: true, l: results.map(r => [r.barcode || '', r.sku || '', r.ext || '', r.pkey, Math.max(1, Number(r.factor) || 1)]) });
  }
  if (path === '/api/products/lookup') {
    // Barkod okutma: Lilya kodu, ürün barkodu/stok kodu ya da bir kanal ilanının barkodu/stok kodu → ürün (paket ilanında adet çarpanıyla)
    const c = String(body.code || '').trim().slice(0, 80); if (!c) return bad('Kod boş.');
    const cols = 'key, code, name, image, qty, cost, merged_into';
    let p = await env.DB.prepare(`SELECT ${cols} FROM products WHERE UPPER(code)=UPPER(?1) OR barcode=?1 OR sku=?1 ORDER BY (merged_into IS NULL) DESC LIMIT 1`).bind(c).first(), factor = 1;
    if (!p) { const l = await env.DB.prepare(`SELECT pkey, factor FROM listings WHERE barcode=?1 OR sku=?1 OR ext=?1 LIMIT 1`).bind(c).first();
      if (l) { p = await env.DB.prepare(`SELECT ${cols} FROM products WHERE key=?1`).bind(l.pkey).first(); factor = Math.max(1, Number(l.factor) || 1); } }
    for (let i = 0; p && p.merged_into && i < 5; i++) p = await env.DB.prepare(`SELECT ${cols} FROM products WHERE key=?1`).bind(p.merged_into).first();
    if (!p) return json({ ok: true, found: false });
    return json({ ok: true, found: true, product: { key: p.key, code: p.code || '', name: p.name, image: p.image, qty: p.qty, cost: p.cost }, factor });
  }
  if (path === '/api/stock/out-bulk') {
    // Barkodla çıkış: stok düşülür ve liste kaydedilir (geçmiş çıkışlarda görülür, PDF'i yeniden alınır, geri alınabilir)
    const items = (Array.isArray(body.items) ? body.items : []).map(x => ({ key: String(x.key || ''), n: intOr(x.n, 0), code: String(x.code || '').slice(0, 40), name: String(x.name || '').slice(0, 200), image: String(x.image || '').slice(0, 500), cost: numOrNull(x.cost) })).filter(x => x.key && x.n > 0 && x.n <= 100000).slice(0, 500);
    if (!items.length) return bad('Çıkış yapılacak ürün yok.');
    const cust0 = String(body.customer || '').trim().slice(0, 120);
    const note = (String(body.note || 'Barkodla çıkış').slice(0, 250) + (cust0 ? ' · Cari: ' + cust0 : '')).slice(0, 380), units = items.reduce((a, x) => a + x.n, 0); // hareket notunda kime çıkış yapıldığı görünür
    const lst = await env.DB.prepare(`INSERT INTO out_lists(t, reason, note, markup, disc, items, units, total) VALUES(?1,?2,?3,?4,?5,?6,?7,?8) RETURNING id`).bind(iso(), String(body.reason || '').slice(0, 60), String(body.extra || '').slice(0, 200), numOrNull(body.markup), numOrNull(body.disc) || 0, JSON.stringify(items), units, numOrNull(body.total)).first();
    const st = []; for (const x of items) st.push(...changeQty(env, x.key, -x.n, { type: 'out', channel: 'manuel', ref: 'out:' + lst.id, note: note + ' · liste #' + lst.id }));
    // Kayıtlı cariye satış: listenin genel toplamı o carinin bize borcu (alacak) olarak yazılır
    const cust = String(body.customer || '').trim().slice(0, 120), ctot = r2(numOrNull(body.total) || 0);
    if (cust && ctot > 0) { await env.DB.batch([env.DB.prepare('INSERT OR IGNORE INTO suppliers(name, created_at) VALUES(?1,?2)').bind(cust, iso()), env.DB.prepare('UPDATE suppliers SET manual=1 WHERE name=?1').bind(cust)]);
      st.push(env.DB.prepare(`INSERT INTO sup_mov(t, supplier, date, kind, amount, note, src) VALUES(?1,(SELECT name FROM suppliers WHERE name=?2),?3,'credit',?4,?5,'out')`).bind(iso(), cust, trToday(), ctot, `Satış · çıkış listesi #${lst.id} · ${units} adet`));
      st.push(env.DB.prepare('UPDATE out_lists SET note=?2 WHERE id=?1').bind(lst.id, [String(body.extra || '').slice(0, 150), 'Cari: ' + cust].filter(Boolean).join(' · '))); }
    for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
    await env.DB.batch([REV(env)]);
    return json({ ok: true, id: lst.id, n: items.length, units, cari: cust && ctot > 0 ? cust : null });
  }
  if (path === '/api/stock/in-bulk') {
    // Barkodla giriş: tedarikçiden alınan ürünler stoğa eklenir, birim fiyat ürünün alış fiyatı olur, toplam o tedarikçinin carisine borç yazılır (alış kaydı)
    const supplier = String(body.supplier || '').trim().slice(0, 120); if (!supplier) return bad('Kimden alındığını yaz.');
    const raw = (Array.isArray(body.items) ? body.items : []).map(x => ({ pkey: String(x.key || ''), qty: intOr(x.n, 0), unit: Math.max(0, Number(String(x.unit ?? '').replace(',', '.')) || 0), name: String(x.name || '').slice(0, 200), code: String(x.code || '').slice(0, 60), image: String(x.image || '').slice(0, 500) })).filter(x => x.pkey && x.qty > 0 && x.qty <= 100000).slice(0, 500);
    if (!raw.length) return bad('Giriş yapılacak ürün yok.');
    const cur = new Map(); for (const p of await selectIn(env, 'SELECT key, name, code, qty, cost, cost_date FROM products', 'key', [...new Set(raw.map(x => x.pkey))])) cur.set(p.key, { ...p });
    const items = raw.filter(x => cur.has(x.pkey)); if (!items.length) return bad('Ürünler bulunamadı.');
    await env.DB.batch([env.DB.prepare('INSERT OR IGNORE INTO suppliers(name, created_at) VALUES(?1,?2)').bind(supplier, iso()), env.DB.prepare('UPDATE suppliers SET manual=1 WHERE name=?1').bind(supplier)]);
    const sup = await env.DB.prepare('SELECT id, name FROM suppliers WHERE name=?1').bind(supplier).first();
    const today = trToday(), units = items.reduce((a, x) => a + x.qty, 0), total = r2(items.reduce((a, x) => a + x.qty * x.unit, 0)), note = String(body.note || '').slice(0, 200);
    for (const x of items) { const p = cur.get(x.pkey); x.pcode = p.code || ''; x.pname = p.name; x.stocked = true;
      if (x.unit > 0 && Math.abs((Number(p.cost) || 0) - x.unit) > 0.004) { x.prevCost = p.cost === undefined ? null : p.cost; x.prevDate = p.cost_date || null; x.newCost = r2(x.unit); p.cost = x.newCost; p.cost_date = today; p.touched = true; } }
    const id = (await env.DB.prepare(`INSERT INTO purchases(t, supplier_id, supplier, doc_no, doc_date, items, units, total, status, stocked_at, cari_at, note) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,'stocked',?1,?1,?9) RETURNING id`).bind(iso(), sup.id, sup.name, 'Barkodla giriş', today, JSON.stringify(items), units, total, note).first()).id;
    const st = []; for (const x of items) st.push(...changeQty(env, x.pkey, x.qty, { type: 'in', channel: 'manuel', ref: 'pur:' + id, note: `Barkodla giriş · ${sup.name} · alış #${id}${note ? ' · ' + note : ''}` }));
    for (const [k, p] of cur) if (p.touched) st.push(env.DB.prepare('UPDATE products SET cost=?2, cost_date=?4, updated_at=?3 WHERE key=?1').bind(k, p.cost, iso(), p.cost_date));
    for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
    await env.DB.batch([REV(env)]);
    return json({ ok: true, id, n: items.length, units, total, supplier: sup.name });
  }
  if (path === '/api/outlists/list') {
    const { results } = await env.DB.prepare('SELECT * FROM out_lists ORDER BY id DESC LIMIT 200').all();
    return json({ ok: true, lists: results.map(r => ({ ...r, items: JSON.parse(r.items || '[]') })) });
  }
  if (path === '/api/purchase/read') {
    // Alış faturası / listesi (fotoğraf, PDF ya da Excel) yapay zekâyla okunur; satırlar ürün kataloğuyla eşleştirilir (önce daha önce onaylanan eşleşmeler)
    if (!env.ANTHROPIC_API_KEY) return bad('Yapay zekâ anahtarı (ANTHROPIC_API_KEY) Cloudflare\'e eklenmemiş.');
    const files = (Array.isArray(body.files) ? body.files : []).slice(0, 10).filter(f => f && typeof f.data === 'string' && /^(image\/(jpeg|png|webp)|application\/pdf|text\/plain)$/.test(f.type || ''));
    if (!files.length) return bad('Fotoğraf, PDF ya da Excel seç.');
    const prods = (await env.DB.prepare(`SELECT key, code, name FROM products WHERE merged_into IS NULL AND code IS NOT NULL AND code<>'' ORDER BY code`).all()).results;
    const catalog = prods.map(p => `${p.code}\t${p.name}`).join('\n');
    const content = files.map(f => f.type === 'text/plain' ? { type: 'text', text: `EXCEL ALIŞ LİSTESİ (${String(f.name || 'dosya').slice(0, 80)}) — hücreler TAB ile ayrılmış:\n${f.data.slice(0, 400000)}` } : f.type === 'application/pdf' ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: f.data } } : { type: 'image', source: { type: 'base64', media_type: f.type, data: f.data } });
    content.push({ type: 'text', text: `Bu bir tedarikçi alış faturası / irsaliyesi / alış listesi (birden fazla sayfa olabilir). Her ürün satırını oku ve aşağıdaki ürün kataloğumuzla eşleştir.

KURALLAR:
- qty: alınan toplam PARÇA adedi. Satırda koli/paket ve koli içi adet yazıyorsa çarp (ör. 2 koli × 24 = 48) ve "note" alanına yaz.
- unit: bir parçanın birim fiyatı, satırda yazdığı gibi (KDV EKLEME). Sadece satır tutarı varsa unit = tutar / qty.
- amount: satır tutarı (yazıyorsa), yoksa qty × unit.
- match: katalogdaki en uygun ürünün KODU (ör. LH-0012). Emin değilsen en olası olanı yaz ve conf'u "low" yap; hiç benzeyen yoksa boş bırak.
- conf: "high" (açıkça aynı ürün), "mid" (büyük ihtimalle), "low" (tahmin).
- Toplam, KDV, iskonto, kargo gibi satırları ürün olarak yazma.
- Sayılarda Türkçe biçimi çöz (1.250,50 = 1250.5).

ÇIKTI: SADECE şu JSON, başka metin yok:
{"supplier":"tedarikçi firma adı","doc_no":"belge/fatura no","date":"YYYY-AA-GG","items":[{"name":"faturadaki ürün adı","code":"tedarikçi ürün kodu varsa","qty":0,"unit":0,"amount":0,"match":"","conf":"","note":""}],"total":0}

ÜRÜN KATALOĞUMUZ (kod<TAB>ad):
${catalog}` });
    const model = (await getSetting(env, 'pur_model')) || 'claude-sonnet-5-5';
    const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model, max_tokens: 12000, messages: [{ role: 'user', content }] }) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) { const m = (data.error && data.error.message) || ''; return bad(/credit balance/i.test(m) ? 'Yapay zekâ kredisi bitti. platform.claude.com → Billing (Faturalandırma) bölümünden kredi yükle, sonra tekrar dene.' : (m || ('Yapay zekâ hatası ' + r.status)), 502); }
    const txt = (data.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
    let out; try { out = JSON.parse(txt.slice(txt.indexOf('{'), txt.lastIndexOf('}') + 1)); } catch (e) { return bad('Belge okunamadı; daha net bir fotoğrafla tekrar dene.', 422); }
    const byCode = new Map(prods.map(p => [String(p.code).toUpperCase(), p.key]));
    const supK = String(out.supplier || '').trim().toLocaleLowerCase('tr-TR');
    const nk = (t) => String(t || '').toLocaleLowerCase('tr-TR').replace(/\s+/g, ' ').trim().slice(0, 200);
    const mem = new Map((await env.DB.prepare('SELECT k, pkey FROM sup_map WHERE supplier=?1').bind(supK).all()).results.map(x => [x.k, x.pkey]));
    const live = new Set(prods.map(p => p.key));
    const items = (Array.isArray(out.items) ? out.items : []).slice(0, 300).map(x => {
      const qty = Math.max(0, Math.round(Number(x.qty) || 0)), unit = Math.max(0, Number(x.unit) || 0);
      let pkey = null, how = '';
      const m1 = mem.get(nk(x.name)) || (x.code ? mem.get('#' + nk(x.code)) : null); if (m1 && live.has(m1)) { pkey = m1; how = 'mem'; }
      if (!pkey && x.match) { const k = byCode.get(String(x.match).trim().toUpperCase()); if (k) { pkey = k; how = String(x.conf || 'mid'); } }
      return { name: String(x.name || '').slice(0, 200), code: String(x.code || '').slice(0, 60), qty, unit: Math.round(unit * 10000) / 10000, amount: Number(x.amount) || Math.round(qty * unit * 100) / 100, note: String(x.note || '').slice(0, 120), pkey, how };
    }).filter(x => x.name || x.qty);
    const sups = (await env.DB.prepare('SELECT name FROM suppliers ORDER BY name').all()).results.map(x => x.name);
    return json({ ok: true, supplier: String(out.supplier || '').trim().slice(0, 120), doc_no: String(out.doc_no || '').slice(0, 60), date: /^\d{4}-\d{2}-\d{2}$/.test(out.date || '') ? out.date : '', total: Number(out.total) || null, items, suppliers: sups });
  }
  // Sipariş ver: ürün başına son tedarikçi ve son alış fiyatı (alış listelerinden)
  if (path === '/api/buy/suppliers') {
    const { results } = await env.DB.prepare(`SELECT supplier, doc_date, t, items FROM purchases WHERE status IN ('stocked','draft','costed') ORDER BY COALESCE(doc_date, t) DESC LIMIT 400`).all();
    const map = {};
    for (const r of results) { let items = []; try { items = JSON.parse(r.items || '[]'); } catch (e) {}
      for (const x of items) if (x.pkey && !map[x.pkey]) map[x.pkey] = { supplier: r.supplier || '', unit: Number(x.unit) || 0, date: r.doc_date || String(r.t || '').slice(0, 10), code: x.code || '' }; }
    return json({ ok: true, map });
  }
  if (path === '/api/purchase/save') {
    // Alış listesini KAYDET (taslak): stok ve maliyet DEĞİŞMEZ, cariye işlenmez. Stoğa ekleme ve cari ayrı, onaylı adımlar.
    const supplier = String(body.supplier || '').trim().slice(0, 120); if (!supplier) return bad('Tedarikçi adını yaz.');
    const items = (Array.isArray(body.items) ? body.items : []).map(x => ({ pkey: x.ok && x.pkey ? String(x.pkey) : '', sug: !x.ok && x.pkey ? String(x.pkey).slice(0, 80) : '', name: String(x.name || '').slice(0, 200), code: String(x.code || '').slice(0, 60), qty: Math.max(0, intOr(x.qty, 0)), unit: Math.max(0, Number(x.unit) || 0), note: String(x.note || '').slice(0, 120) })).filter(x => x.name || x.qty).slice(0, 300);
    if (!items.length) return bad('Kaydedilecek satır yok.');
    const keys = [...new Set(items.filter(x => x.pkey).map(x => x.pkey))], pm = new Map();
    for (const r of await selectIn(env, 'SELECT key, code, name, image FROM products', 'key', keys)) pm.set(r.key, r);
    for (const x of items) { const p = pm.get(x.pkey); if (p) { x.pcode = p.code || ''; x.pname = p.name; x.image = p.image || ''; } else x.pkey = ''; }
    await env.DB.prepare('INSERT OR IGNORE INTO suppliers(name, created_at) VALUES(?1,?2)').bind(supplier, iso()).run();
    const sup = await env.DB.prepare('SELECT id, name FROM suppliers WHERE name=?1').bind(supplier).first();
    const units = items.reduce((a, x) => a + x.qty, 0), total = Math.round(items.reduce((a, x) => a + x.qty * x.unit, 0) * 100) / 100;
    const docNo = String(body.doc_no || '').slice(0, 60), date = /^\d{4}-\d{2}-\d{2}$/.test(body.date || '') ? body.date : null;
    let id = intOr(body.id, 0);
    if (id) { const ex = await env.DB.prepare('SELECT status FROM purchases WHERE id=?1').bind(id).first(); if (!ex) return bad('Alış bulunamadı.', 404); if (ex.status !== 'draft') return bad('Stoğa eklenmiş alış düzenlenemez; önce stoktan geri al.');
      await env.DB.prepare('UPDATE purchases SET supplier_id=?2, supplier=?3, doc_no=?4, doc_date=?5, items=?6, units=?7, total=?8 WHERE id=?1').bind(id, sup.id, sup.name, docNo, date, JSON.stringify(items), units, total).run(); }
    else id = (await env.DB.prepare(`INSERT INTO purchases(t, supplier_id, supplier, doc_no, doc_date, items, units, total, status) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,'draft') RETURNING id`).bind(iso(), sup.id, sup.name, docNo, date, JSON.stringify(items), units, total).first()).id;
    // onaylanan eşleşmeler bir sonraki belgede ÖNERİ olarak gelsin (yine onay ister)
    const supK = sup.name.toLocaleLowerCase('tr-TR'), nk = (t) => String(t || '').toLocaleLowerCase('tr-TR').replace(/\s+/g, ' ').trim().slice(0, 200), st = [];
    for (const x of items) if (x.pkey) { if (x.name) st.push(env.DB.prepare('INSERT OR REPLACE INTO sup_map(supplier, k, pkey) VALUES(?1,?2,?3)').bind(supK, nk(x.name), x.pkey)); if (x.code) st.push(env.DB.prepare('INSERT OR REPLACE INTO sup_map(supplier, k, pkey) VALUES(?1,?2,?3)').bind(supK, '#' + nk(x.code), x.pkey)); }
    for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
    return json({ ok: true, id });
  }
  if (path === '/api/purchase/list') {
    const { results } = await env.DB.prepare(`SELECT * FROM purchases WHERE status<>'deleted' ORDER BY id DESC LIMIT 200`).all();
    return json({ ok: true, list: results.map(r => ({ ...r, status: r.status === 'active' ? 'stocked' : r.status, items: JSON.parse(r.items || '[]') })) });
  }
  if (path === '/api/purchase/get') {
    const r = await env.DB.prepare('SELECT * FROM purchases WHERE id=?1').bind(intOr(body.id, 0)).first(); if (!r) return bad('Alış bulunamadı.', 404);
    const sups = (await env.DB.prepare('SELECT name FROM suppliers ORDER BY name').all()).results.map(x => x.name);
    return json({ ok: true, purchase: { ...r, items: JSON.parse(r.items || '[]') }, suppliers: sups });
  }
  if (path === '/api/purchase/stock') {
    // STOĞA EKLE (kullanıcı onayıyla): eşleşmiş satırlar stoğa girer, maliyet fişteki birim fiyat olur
    const id = intOr(body.id, 0), r = await env.DB.prepare('SELECT * FROM purchases WHERE id=?1').bind(id).first();
    if (!r) return bad('Alış bulunamadı.', 404);
    if (r.status !== 'draft' && r.status !== 'costed') return bad('Bu alış zaten stoğa eklenmiş.');
    const items = JSON.parse(r.items || '[]'), use = items.filter(x => x.pkey && x.qty > 0);
    if (!use.length) return bad('Stoğa eklenecek eşleşmiş satır yok; önce listeyi düzenleyip ürünleri eşleştir.');
    const upd = await env.DB.prepare(`UPDATE purchases SET status='stocked', stocked_at=?2 WHERE id=?1 AND status IN ('draft','costed')`).bind(id, iso()).run();
    if (!upd.meta || !upd.meta.changes) return bad('Bu alış zaten stoğa eklenmiş.');
    const cur = new Map(); for (const p of await selectIn(env, 'SELECT key, qty, cost, cost_date FROM products', 'key', [...new Set(use.map(x => x.pkey))])) cur.set(p.key, { ...p });
    const st = [], docD = r.doc_date || String(r.t || '').slice(0, 10);
    for (const x of use) { const p = cur.get(x.pkey); if (!p) { x.skipped = true; continue; }
      // fişteki birim fiyat aynen maliyet olur (ortalama yok, KDV eklenmez); eski tarihli fiş yenisini ezmez, aynı yüklemede yüksek fiyat kazanır
      const c1 = costPick(p, x.unit, docD);
      if (c1 !== null) { x.prevCost = p.cost === undefined ? null : p.cost; x.prevDate = p.cost_date || null; x.newCost = c1; p.cost = c1; p.cost_date = docD; p.touched = true; }
      x.stocked = true; p.qty = (Number(p.qty) || 0) + x.qty;
      st.push(...changeQty(env, x.pkey, x.qty, { type: 'in', channel: 'manuel', ref: 'pur:' + id, note: `Alış · ${r.supplier}${r.doc_no ? ' · ' + r.doc_no : ''} · alış #${id}` })); }
    for (const [k, p] of cur) if (p.touched) st.push(env.DB.prepare('UPDATE products SET cost=?2, cost_date=?4, updated_at=?3 WHERE key=?1').bind(k, p.cost, iso(), p.cost_date));
    st.push(env.DB.prepare('UPDATE purchases SET items=?2 WHERE id=?1').bind(id, JSON.stringify(items)));
    for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
    await env.DB.batch([REV(env)]);
    return json({ ok: true, lines: use.filter(x => x.stocked).length, units: use.filter(x => x.stocked).reduce((a, x) => a + x.qty, 0) });
  }
  if (path === '/api/purchase/cost') {
    // SADECE MALİYETİ GÜNCELLE: eşleşmiş satırlarda ürün maliyeti fişteki birim fiyat olur; stok adedi DEĞİŞMEZ
    const id = intOr(body.id, 0), r = await env.DB.prepare('SELECT * FROM purchases WHERE id=?1').bind(id).first();
    if (!r) return bad('Alış bulunamadı.', 404);
    if (r.status !== 'draft') return bad('Bu alış zaten işlenmiş (stoğa eklenmiş ya da maliyeti güncellenmiş).');
    const items = JSON.parse(r.items || '[]'), use = items.filter(x => x.pkey && Number(x.unit) > 0);
    if (!use.length) return bad('Maliyeti güncellenecek eşleşmiş ve fiyatlı satır yok; önce listeyi düzenleyip ürünleri eşleştir.');
    const upd = await env.DB.prepare(`UPDATE purchases SET status='costed', stocked_at=?2 WHERE id=?1 AND status='draft'`).bind(id, iso()).run();
    if (!upd.meta || !upd.meta.changes) return bad('Bu alış zaten işlenmiş.');
    const cur = new Map(); for (const p of await selectIn(env, 'SELECT key, cost, cost_date FROM products', 'key', [...new Set(use.map(x => x.pkey))])) cur.set(p.key, { ...p });
    const docD = r.doc_date || String(r.t || '').slice(0, 10), seen = new Set(); let n = 0, kept = 0;
    for (const x of use) { const p = cur.get(x.pkey); if (!p) { x.skipped = true; continue; } x.costOnly = true;
      const c1 = costPick(p, x.unit, docD);
      if (c1 === null) { x.costKept = true; continue; }
      x.prevCost = p.cost === null || p.cost === undefined ? null : Number(p.cost); x.prevDate = p.cost_date || null; x.newCost = c1; p.cost = c1; p.cost_date = docD; p.touched = true; seen.add(x.pkey); }
    n = seen.size; kept = [...new Set(use.filter(x => x.costKept && !seen.has(x.pkey)).map(x => x.pkey))].length;
    const st = [];
    for (const [k, p] of cur) if (p.touched) st.push(env.DB.prepare('UPDATE products SET cost=?2, cost_date=?4, updated_at=?3 WHERE key=?1').bind(k, p.cost, iso(), p.cost_date));
    st.push(env.DB.prepare('UPDATE purchases SET items=?2 WHERE id=?1').bind(id, JSON.stringify(items)));
    for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
    await env.DB.batch([REV(env)]);
    return json({ ok: true, lines: n, kept });
  }
  if (path === '/api/purchase/revert') {
    // STOKTAN GERİ AL: eklenen adetler düşülür, maliyet (sonradan değişmediyse) eski haline döner; liste taslak olarak kalır
    const id = intOr(body.id, 0), r = await env.DB.prepare('SELECT * FROM purchases WHERE id=?1').bind(id).first();
    if (!r) return bad('Alış bulunamadı.', 404);
    if (!(r.status === 'stocked' || r.status === 'active' || r.status === 'costed')) return bad('Bu alış stoğa eklenmemiş.');
    const costOnly = r.status === 'costed';
    const upd = await env.DB.prepare(`UPDATE purchases SET status='draft', stocked_at=NULL WHERE id=?1 AND status IN ('stocked','active','costed')`).bind(id).run();
    if (!upd.meta || !upd.meta.changes) return bad('Bu alış stoğa eklenmemiş.');
    const items = JSON.parse(r.items || '[]'), done = items.filter(x => x.pkey && (costOnly ? x.costOnly : x.qty > 0 && (x.stocked || r.status === 'active'))), st = [];
    const chg = done.filter(x => x.newCost !== undefined), last = new Map(); for (const x of chg) last.set(x.pkey, x); const first = new Map(); for (const x of chg.slice().reverse()) first.set(x.pkey, x);
    if (!costOnly) for (const x of done) st.push(...changeQty(env, x.pkey, -x.qty, { type: 'out', channel: 'manuel', ref: 'pur:' + id, note: 'Alış stoktan geri alındı · alış #' + id }));
    for (const [k, x] of last) st.push(env.DB.prepare('UPDATE products SET cost=?2, cost_date=?4 WHERE key=?1 AND ABS(COALESCE(cost,-1) - ?3) < 0.006').bind(k, first.get(k).prevCost ?? null, x.newCost, first.get(k).prevDate ?? null));
    for (const x of items) { delete x.stocked; delete x.prevCost; delete x.newCost; delete x.prevDate; delete x.costOnly; delete x.costKept; }
    st.push(env.DB.prepare('UPDATE purchases SET items=?2 WHERE id=?1').bind(id, JSON.stringify(items)));
    for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
    await env.DB.batch([REV(env)]);
    return json({ ok: true });
  }
  if (path === '/api/purchase/cari') {
    // CARİYE İŞLE / ÇIKAR (kullanıcı onayıyla); cari hesap sekmesi bu işaretli alışları kullanacak
    const id = intOr(body.id, 0); const r = await env.DB.prepare('SELECT status FROM purchases WHERE id=?1').bind(id).first(); if (!r || r.status === 'deleted') return bad('Alış bulunamadı.', 404);
    await env.DB.prepare('UPDATE purchases SET cari_at=?2 WHERE id=?1').bind(id, body.on ? iso() : null).run();
    return json({ ok: true });
  }
  if (path === '/api/costs/reset') {
    // TÜM MALİYETLERİ SIFIRLA: önce yedek alınır (settings: cost_backup_<zaman>), sonra bütün ürünlerin maliyeti boşaltılır
    const { results } = await env.DB.prepare('SELECT key, cost FROM products WHERE cost IS NOT NULL').all();
    const at = iso(), k = 'cost_backup_' + at.replace(/[^0-9]/g, '').slice(0, 14);
    await env.DB.batch([setStmt(env, k, JSON.stringify({ at, rows: results.map(r => [r.key, r.cost]) })), setStmt(env, 'cost_backup_last', k)]);
    await env.DB.batch([env.DB.prepare('UPDATE products SET cost=NULL, cost_date=NULL, updated_at=?1 WHERE cost IS NOT NULL').bind(at), REV(env)]);
    return json({ ok: true, n: results.length, at });
  }
  if (path === '/api/cari/list') { try { return await cariListResp(env); } catch (e) { return bad('Cari listesi hesaplanamadı: ' + String(e && e.stack || e).slice(0, 300), 500); } }
  if (path === '/api/cari/get') {
    const sup = String(body.supplier || '').trim(); if (!sup) return bad('Tedarikçi seç.');
    const c = (await cariLoad(env, sup))[0] || { supplier: sup, terms: cariTerms(null), buys: [], pays: [], recvs: [], buy: 0, paid: 0, bal: 0 };
    const tr = await env.DB.prepare('SELECT name, terms, currency FROM suppliers WHERE name=?1').bind(sup).first(); if (tr) { c.supplier = tr.name; c.terms = cariTerms(tr.terms); c.cur = cariCur(tr.currency); }
    const cur = c.cur || 'TL', rate = cur === 'TL' ? 1 : (await fxRates(env))[cur] || null;
    const rows = [...c.buys.map(r => ({ kind: 'buy', id: r.id, mov: !!r.mov, date: r.date, t: r.t, amount: r.amount, text: r.mov ? r.label : `Alış #${r.id}${r.doc_no ? ' · ' + r.doc_no : ''} · ${r.units || 0} adet` })),
      ...(c.recvs || []).map(r => ({ kind: 'buy', recv: true, id: r.id, mov: false, date: r.date, t: r.t, amount: r.amount, text: ['Tahsilat', r.method, r.note].filter(Boolean).join(' · ') })),
      ...c.pays.map(r => ({ kind: 'pay', ...(r.iade ? { iade: true, items: r.items, inote: r.note } : {}), id: r.id, mov: !!r.mov, date: r.date, t: r.t, amount: r.amount, text: r.mov ? r.label : [r.method || 'Ödeme', r.note].filter(Boolean).join(' · ') }))]
      .sort((a, b) => a.date.localeCompare(b.date) || a.t.localeCompare(b.t));
    let bal = 0; for (const r of rows) { bal = r2(bal + (r.kind === 'buy' ? r.amount : -r.amount)); r.bal = bal; }
    const today = trToday(), sc = cariSchedule(c, today);
    return json({ ok: true, supplier: c.supplier, cur, rate, balTL: rate ? r2(bal * rate) : null, terms: c.terms, rows: rows.reverse(), bal, today, plan: sc.items, inc: sc.inc, next: sc.next });
  }
  if (path === '/api/cari/terms') {
    const sup = String(body.supplier || '').trim().slice(0, 120); if (!sup) return bad('Tedarikçi seç.');
    const t = cariTerms(body.terms || {});
    await env.DB.prepare('INSERT OR IGNORE INTO suppliers(name, created_at) VALUES(?1,?2)').bind(sup, iso()).run();
    await env.DB.prepare('UPDATE suppliers SET terms=?2 WHERE name=?1').bind(sup, JSON.stringify(t)).run();
    return json({ ok: true, terms: t });
  }
  if (path === '/api/cari/pay') {
    const sup = String(body.supplier || '').trim().slice(0, 120); if (!sup) return bad('Tedarikçi seç.');
    const a0 = String(body.amount ?? '').trim(), amount = Math.round((Number(a0.includes(',') ? a0.replace(/\./g, '').replace(',', '.') : a0) || 0) * 100) / 100;
    if (!(amount > 0)) return bad('Ödeme tutarını yaz.');
    const date = /^\d{4}-\d{2}-\d{2}$/.test(body.date || '') ? body.date : iso().slice(0, 10);
    await env.DB.prepare('INSERT OR IGNORE INTO suppliers(name, created_at) VALUES(?1,?2)').bind(sup, iso()).run();
    const r = await env.DB.prepare('SELECT name FROM suppliers WHERE name=?1').bind(sup).first();
    await env.DB.prepare('INSERT INTO sup_pay(t, supplier, date, amount, method, note) VALUES(?1,?2,?3,?4,?5,?6)').bind(iso(), r ? r.name : sup, date, body.dir === 'in' ? -amount : amount, String(body.method || '').slice(0, 40), String(body.note || '').slice(0, 160)).run();
    return json({ ok: true });
  }
  if (path === '/api/cari/new') {
    // ELLE CARİ AÇ: firma adı + (isteğe bağlı) devir bakiye; + borç (biz borçluyuz), − alacak
    const sup = String(body.supplier || '').trim().slice(0, 120); if (!sup) return bad('Firma adını yaz.');
    await env.DB.prepare('INSERT OR IGNORE INTO suppliers(name, created_at) VALUES(?1,?2)').bind(sup, iso()).run();
    await env.DB.prepare('UPDATE suppliers SET manual=1, currency=COALESCE(?2, currency) WHERE name=?1').bind(sup, body.currency ? (cariCur(body.currency) === 'TL' ? null : cariCur(body.currency)) : null).run();
    const r = await env.DB.prepare('SELECT name FROM suppliers WHERE name=?1').bind(sup).first(), name = r ? r.name : sup;
    const amt = cariAmt(body.open), date = /^\d{4}-\d{2}-\d{2}$/.test(body.date || '') ? body.date : trToday();
    if (amt) await env.DB.prepare('INSERT INTO sup_mov(t, supplier, date, kind, amount, note) VALUES(?1,?2,?3,?4,?5,?6)').bind(iso(), name, date, 'open', amt, String(body.note || '').slice(0, 160)).run();
    return json({ ok: true, supplier: name });
  }
  if (path === '/api/cari/mov') {
    const sup = String(body.supplier || '').trim().slice(0, 120); if (!sup) return bad('Firma seç.');
    const kind = ['open', 'debt', 'credit'].includes(body.kind) ? body.kind : 'debt', amt = cariAmt(body.amount); if (!amt) return bad('Tutarı yaz.');
    const date = /^\d{4}-\d{2}-\d{2}$/.test(body.date || '') ? body.date : trToday();
    await env.DB.prepare('INSERT OR IGNORE INTO suppliers(name, created_at) VALUES(?1,?2)').bind(sup, iso()).run();
    const r = await env.DB.prepare('SELECT name FROM suppliers WHERE name=?1').bind(sup).first();
    await env.DB.prepare('INSERT INTO sup_mov(t, supplier, date, kind, amount, note) VALUES(?1,?2,?3,?4,?5,?6)').bind(iso(), r ? r.name : sup, date, kind, kind === 'credit' ? Math.abs(amt) : amt, String(body.note || '').slice(0, 160)).run();
    return json({ ok: true });
  }
  if (path === '/api/cari/currency') { const sup = String(body.supplier || '').trim(); if (!sup) return bad('Firma seç.'); const c = cariCur(body.currency);
    await env.DB.prepare('UPDATE suppliers SET currency=?2 WHERE name=?1').bind(sup, c === 'TL' ? null : c).run(); return json({ ok: true, currency: c }); }
  if (path.startsWith('/api/pay/')) return await payApi(env, path, body);
  if (path === '/api/cari/iade') {
    // Tedarikçiye iade faturası: cariye alacak, kâra gelir (fatura tarihinde); stok değişmez
    const sup = String(body.supplier || '').trim().slice(0, 120); if (!sup) return bad('Firma seç.');
    const date = /^\d{4}-\d{2}-\d{2}$/.test(body.date || '') ? body.date : trToday();
    const items = (Array.isArray(body.items) ? body.items : []).slice(0, 100).map(x => { const qty = Number(x.qty) || 0, unit = Number(x.unit) || 0, total = Number.isFinite(Number(x.total)) && Number(x.total) > 0 ? Number(x.total) : qty * unit; return { pkey: String(x.pkey || '').slice(0, 80), sku: String(x.sku || '').slice(0, 60), name: String(x.name || '').slice(0, 160), qty, unit: r2(unit), total: r2(total) }; }).filter(x => x.total > 0 && (x.name || x.sku));
    if (!items.length) return bad('En az bir ürün satırı gir (ürün ve tutar).');
    const total = r2(items.reduce((a, x) => a + x.total, 0)), note = String(body.note || '').trim().slice(0, 160) || items.map(x => `${x.qty ? x.qty + '× ' : ''}${x.sku || x.name}`).join(', ').slice(0, 160);
    const r = await env.DB.prepare('SELECT name FROM suppliers WHERE name=?1').bind(sup).first(); if (!r) return bad('Firma bulunamadı.');
    await env.DB.batch([env.DB.prepare('INSERT INTO sup_mov(t, supplier, date, kind, amount, note, items) VALUES(?1,?2,?3,?4,?5,?6,?7)').bind(iso(), r.name, date, 'iade', total, note, JSON.stringify(items)), env.DB.prepare('DELETE FROM daily_stats'), env.DB.prepare('DELETE FROM product_daily'), setStmt(env, 'home_cache', ''), REV(env)]);
    return json({ ok: true, total });
  }
  if (path === '/api/cari/movdel') { { const m0 = await env.DB.prepare('SELECT kind FROM sup_mov WHERE id=?1').bind(intOr(String(body.id || '').replace(/^m/, ''), 0)).first(); if (m0 && m0.kind === 'iade') await env.DB.batch([env.DB.prepare('DELETE FROM daily_stats'), env.DB.prepare('DELETE FROM product_daily'), setStmt(env, 'home_cache', ''), REV(env)]); } await env.DB.prepare('UPDATE sup_mov SET deleted=1 WHERE id=?1').bind(intOr(String(body.id || '').replace(/^m/, ''), 0)).run(); return json({ ok: true }); }
  if (path === '/api/cari/import') {
    // EXCEL'DEN CARİ YÜKLE: her satır bir hareket: firma, para birimi, tarih, tür, tutar (+ borç / − alacak, ödeme), açıklama
    const rows = (Array.isArray(body.rows) ? body.rows : []).slice(0, 5000); if (!rows.length) return bad('Yüklenecek satır yok.');
    const st = [], names = new Map(); let n = 0, pays = 0, skipped = 0; const t0 = Date.now(), batch = 'b' + t0;
    // Aynı dosya ikinci kez yüklenirse aynı hareketler (firma + tarih + tutar + açıklama) tekrar yazılmaz
    const K = (sup, date, amt, note) => [String(sup).toLocaleLowerCase('tr-TR'), date, r2(Math.abs(amt)), String(note || '').toLocaleLowerCase('tr-TR')].join('|');
    const [em, ep] = await env.DB.batch([env.DB.prepare(`SELECT supplier, date, amount, note FROM sup_mov WHERE deleted=0 AND src='xls'`), env.DB.prepare(`SELECT supplier, date, amount, note, method FROM sup_pay WHERE deleted=0 AND src='xls'`)]);
    const have = new Set([...em.results.map(x => K(x.supplier, x.date, x.amount, x.note)), ...ep.results.map(x => 'p|' + K(x.supplier, x.date, x.amount, x.note))]);
    rows.forEach((x, i) => { const sup = String(x.supplier || '').trim().slice(0, 120), amt = cariAmt(x.amount); if (!sup) return; const cu = cariCur(x.currency);
      if (!names.has(sup.toLocaleLowerCase('tr-TR'))) { names.set(sup.toLocaleLowerCase('tr-TR'), sup); st.push(env.DB.prepare('INSERT OR IGNORE INTO suppliers(name, created_at) VALUES(?1,?2)').bind(sup, iso()), env.DB.prepare('UPDATE suppliers SET manual=1, currency=COALESCE(?2, currency) WHERE name=?1').bind(sup, cu === 'TL' ? null : cu)); }
      if (!amt) return; const date = /^\d{4}-\d{2}-\d{2}$/.test(x.date || '') ? x.date : trToday(), tur = String(x.tur || '').trim().slice(0, 40), note = [tur, String(x.note || '').trim()].filter(Boolean).join(' · ').slice(0, 160), t = iso(t0 + i);
      if (/ödeme|odeme|tahsilat/i.test(tur) && amt < 0) { const pn = String(x.note || '').slice(0, 160), k = 'p|' + K(sup, date, amt, pn); if (have.has(k)) { skipped++; return; } have.add(k); pays++;
        st.push(env.DB.prepare('INSERT INTO sup_pay(t, supplier, date, amount, method, note, src, batch) VALUES(?1,(SELECT name FROM suppliers WHERE name=?2),?3,?4,?5,?6,?7,?8)').bind(t, sup, date, Math.abs(amt), tur || 'Ödeme', pn, 'xls', batch)); return; }
      const kind = /devir/i.test(tur) || x.kind === 'open' ? 'open' : amt < 0 ? 'credit' : 'debt', nt = note || 'Excel', k = K(sup, date, amt, nt); if (have.has(k)) { skipped++; return; } have.add(k);
      st.push(env.DB.prepare('INSERT INTO sup_mov(t, supplier, date, kind, amount, note, src, batch) VALUES(?1,(SELECT name FROM suppliers WHERE name=?2),?3,?4,?5,?6,?7,?8)').bind(t, sup, date, kind, kind === 'credit' ? Math.abs(amt) : amt, nt, 'xls', batch)); n++; });
    st.push(env.DB.prepare('INSERT INTO cari_imp(batch, at, file, n, skipped) VALUES(?1,?2,?3,?4,?5)').bind(batch, iso(), String(body.file || 'Excel').slice(0, 120), n + pays, skipped));
    for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
    return json({ ok: true, suppliers: names.size, moves: n + pays, pays, skipped, batch });
  }
  const LEG_DEVIR = `note LIKE 'Hesap ekstresi devri%' OR note IN ('Excel devir','Excel')`;
  if (path === '/api/cari/imports') {
    // Excel yüklemeleri: her biri geri alınabilir; numarasız eski yüklemeler "Önceki yüklemeler" olarak tek satır
    const L = (await env.DB.prepare('SELECT * FROM cari_imp ORDER BY at DESC LIMIT 30').all()).results;
    const cnt = async (b) => { const [a, c] = await env.DB.batch([env.DB.prepare('SELECT COUNT(*) n FROM sup_mov WHERE deleted=0 AND batch=?1').bind(b), env.DB.prepare('SELECT COUNT(*) n FROM sup_pay WHERE deleted=0 AND batch=?1').bind(b)]); return (a.results[0].n || 0) + (c.results[0].n || 0); };
    const out = []; for (const x of L) out.push({ batch: x.batch, at: x.at, file: x.file, n: x.n, skipped: x.skipped || 0, live: await cnt(x.batch), undone: !!x.undone_at });
    const [l1, lm, lp] = await env.DB.batch([env.DB.prepare(`SELECT COUNT(*) n, MIN(t) a FROM sup_mov WHERE deleted=0 AND batch IS NULL AND (${LEG_DEVIR})`), env.DB.prepare(`SELECT COUNT(*) n, MIN(t) a FROM sup_mov WHERE deleted=0 AND batch IS NULL AND src='xls' AND NOT (${LEG_DEVIR})`), env.DB.prepare(`SELECT COUNT(*) n FROM sup_pay WHERE deleted=0 AND batch IS NULL AND src='xls'`)]);
    if (l1.results[0].n) out.push({ batch: 'legacy1', at: l1.results[0].a, file: 'Devir bakiye yüklemesi (cari_devir_yukle.xlsx)', n: l1.results[0].n, live: l1.results[0].n, undone: false });
    const l2 = (lm.results[0].n || 0) + (lp.results[0].n || 0); if (l2) out.push({ batch: 'legacy2', at: lm.results[0].a, file: 'Hareket yüklemesi (cari_hareketler_yukle.xlsx)', n: l2, live: l2, undone: false });
    return json({ ok: true, list: out });
  }
  if (path === '/api/cari/undo') {
    const b = String(body.batch || ''); if (!b) return bad('Yükleme seç.'); let a, c;
    if (b === 'legacy1') { a = await env.DB.prepare(`UPDATE sup_mov SET deleted=1 WHERE deleted=0 AND batch IS NULL AND (${LEG_DEVIR})`).run(); c = { meta: { changes: 0 } }; }
    else if (b === 'legacy2') { a = await env.DB.prepare(`UPDATE sup_mov SET deleted=1 WHERE deleted=0 AND batch IS NULL AND src='xls' AND NOT (${LEG_DEVIR})`).run(); c = await env.DB.prepare(`UPDATE sup_pay SET deleted=1 WHERE deleted=0 AND batch IS NULL AND src='xls'`).run(); }
    else { a = await env.DB.prepare('UPDATE sup_mov SET deleted=1 WHERE deleted=0 AND batch=?1').bind(b).run(); c = await env.DB.prepare('UPDATE sup_pay SET deleted=1 WHERE deleted=0 AND batch=?1').bind(b).run(); await env.DB.prepare('UPDATE cari_imp SET undone_at=?2 WHERE batch=?1').bind(b, iso()).run(); }
    // Geri alınca hiç hareketi kalmayan, elle açılmış ama başka kaydı olmayan cariler listeden kalkar
    await env.DB.prepare(`UPDATE suppliers SET manual=NULL WHERE manual=1 AND NOT EXISTS(SELECT 1 FROM sup_mov m WHERE m.deleted=0 AND m.supplier=suppliers.name) AND NOT EXISTS(SELECT 1 FROM sup_pay p WHERE p.deleted=0 AND p.supplier=suppliers.name) AND NOT EXISTS(SELECT 1 FROM purchases u WHERE u.cari_at IS NOT NULL AND u.status<>'deleted' AND u.supplier=suppliers.name COLLATE NOCASE)`).run();
    return json({ ok: true, n: ((a.meta && a.meta.changes) || 0) + ((c.meta && c.meta.changes) || 0) });
  }
  if (path === '/api/cari/report' || path === '/api/cari/reportall') {
    // CARİ RAPORU: ilişki, hacim, ödeme performansı (biz ona / o bize), alınan ürünler ve fiyat değişimi, ürünlerin bizdeki durumu
    const today = trToday(), from = /^\d{4}-\d{2}-\d{2}$/.test(body.from || '') ? body.from : '2000-01-01', to = /^\d{4}-\d{2}-\d{2}$/.test(body.to || '') ? body.to : today;
    const one = path === '/api/cari/report' ? String(body.supplier || '').trim() : ''; if (path === '/api/cari/report' && !one) return bad('Cari seç.');
    const cs = await cariLoad(env, one || undefined), sR = (await env.DB.prepare('SELECT name, terms, currency FROM suppliers').all()).results, sm = new Map(sR.map(x => [x.name.toLocaleLowerCase('tr-TR'), x]));
    for (const c of cs) { const r = sm.get(String(c.supplier).toLocaleLowerCase('tr-TR')); if (r) { c.terms = cariTerms(r.terms); c.cur = cariCur(r.currency); } }
    const pur = (await (one ? env.DB.prepare(`SELECT id, supplier, doc_no, doc_date, t, total, units, items FROM purchases WHERE cari_at IS NOT NULL AND status<>'deleted' AND supplier=?1 COLLATE NOCASE`).bind(one) : env.DB.prepare(`SELECT id, supplier, doc_no, doc_date, t, total, units, items FROM purchases WHERE cari_at IS NOT NULL AND status<>'deleted'`)).all()).results;
    const purBy = new Map(); for (const p of pur) { const k = String(p.supplier || '').toLocaleLowerCase('tr-TR'); (purBy.get(k) || purBy.set(k, []).get(k)).push(p); }
    const dd = (a, b) => Math.round((Date.parse(a + 'T12:00:00Z') - Date.parse(b + 'T12:00:00Z')) / 86400000), inP = (d) => d >= from && d <= to;
    // Zamanında ödeme: vadeler sırayla, ödemeler en eski vadeden başlayarak düşülür; vadenin kapandığı gün = birikimli ödemenin o vadeye ulaştığı gün
    const perf = (inst, events) => { inst = inst.slice().sort((a, b) => a.due.localeCompare(b.due)); const ev = events.slice().sort((a, b) => a.date.localeCompare(b.date)); let C = 0, S = 0, j = 0; const L = [];
      for (const x of inst) { C = r2(C + x.amount); while (S < C - 0.004 && j < ev.length) { S = r2(S + ev[j].amount); j++; } const paidOn = S >= C - 0.004 && j > 0 ? ev[j - 1].date : null;
        L.push({ due: x.due, amount: r2(x.amount), C, label: x.label || '', paidOn, delay: paidOn ? dd(paidOn, x.due) : null, overdue: !paidOn && x.due < today ? dd(today, x.due) : 0 }); }
      const ST = r2(ev.reduce((a, e) => a + e.amount, 0)); for (const x of L) { x.left = x.paidOn ? 0 : r2(Math.max(0, Math.min(x.amount, x.C - ST))); delete x.C; }
      const due = L.filter(x => x.due <= today && inP(x.due)), paid = due.filter(x => x.paidOn), late = paid.filter(x => x.delay > 0), ontime = paid.filter(x => x.delay <= 0), open = L.filter(x => !x.paidOn), od = open.filter(x => x.due < today);
      const lateDays = late.map(x => x.delay), wAvg = (arr) => { const w = arr.reduce((a, x) => a + x.amount, 0); return w ? Math.round(arr.reduce((a, x) => a + Math.max(0, x.delay) * x.amount, 0) / w * 10) / 10 : 0; };
      return { n: due.length, paid: paid.length, ontime: ontime.length, late: late.length, unpaid: due.length - paid.length, ontimePct: due.length ? Math.round(ontime.length / due.length * 100) : null,
        avgLate: lateDays.length ? Math.round(lateDays.reduce((a, x) => a + x, 0) / lateDays.length * 10) / 10 : 0, wAvgDelay: wAvg(paid), maxLate: Math.max(0, ...lateDays, ...od.map(x => x.overdue)), early: ontime.filter(x => x.delay < 0).length,
        overdue: r2(od.reduce((a, x) => a + x.left, 0)), overdueN: od.length, overdueMax: Math.max(0, ...od.map(x => x.overdue)), openAmt: r2(open.reduce((a, x) => a + x.left, 0)), list: L.filter(x => inP(x.due) || !x.paidOn).slice(-300) }; };
    const analyze = (c, full) => {
      const all = [...c.buys.map(x => x.date), ...c.pays.map(x => x.date), ...(c.recvs || []).map(x => x.date)].filter(Boolean).sort(), first = all[0] || null, last = all[all.length - 1] || null;
      const months = first ? Math.max(1, Math.round(dd(last > today ? last : today, first) / 30.4)) : 0;
      const credits = c.pays.filter(x => x.mov), cash = c.pays.filter(x => !x.mov), sales = credits.filter(x => /sat[ıi]ş/i.test(x.label || x.note || '')), other = credits.filter(x => !/sat[ıi]ş/i.test(x.label || x.note || ''));
      const S = (L) => r2(L.filter(x => inP(x.date)).reduce((a, x) => a + x.amount, 0));
      const tot = { buy: S(c.buys), pay: S(cash), sales: S(sales), credit: S(other), recv: S(c.recvs || []), nBuys: c.buys.filter(x => inP(x.date)).length, nPays: cash.filter(x => inP(x.date)).length, bal: c.bal, buyAll: c.buy, paidAll: c.paid };
      const pm = Math.max(1, Math.round(dd(to < today ? to : today, from > (first || from) ? from : (first || from)) / 30.4)); tot.avgMonthBuy = r2(tot.buy / pm);
      // aylık
      const mm = new Map(), M = (d) => { const k = d.slice(0, 7); if (!mm.has(k)) mm.set(k, { m: k, buy: 0, pay: 0, sales: 0, credit: 0, recv: 0 }); return mm.get(k); };
      for (const x of c.buys) if (inP(x.date)) M(x.date).buy = r2(M(x.date).buy + x.amount);
      for (const x of cash) if (inP(x.date)) M(x.date).pay = r2(M(x.date).pay + x.amount);
      for (const x of sales) if (inP(x.date)) M(x.date).sales = r2(M(x.date).sales + x.amount);
      for (const x of other) if (inP(x.date)) M(x.date).credit = r2(M(x.date).credit + x.amount);
      for (const x of (c.recvs || [])) if (inP(x.date)) M(x.date).recv = r2(M(x.date).recv + x.amount);
      const monthly = [...mm.values()].sort((a, b) => a.m.localeCompare(b.m));
      // biz ona: vadeler (çalışma şekline göre), ödeme olayları = nakit ödemeler + alacaklar (iade/satış mahsubu) − tahsilatlar
      const sc = cariSchedule(c, today), ours = perf(sc.items.map(x => ({ due: x.due, amount: x.amount, label: x.label })), [...c.pays.map(x => ({ date: x.date, amount: x.amount })), ...(c.recvs || []).map(x => ({ date: x.date, amount: -x.amount }))]);
      // o bize: satışlarımız (alacak) satış gününde vadeli sayılır; karşı tarafın ödemeleri = tahsilatlar
      const theirs = sales.length ? perf(sales.map(x => ({ due: x.date, amount: x.amount, label: x.label })), (c.recvs || []).map(x => ({ date: x.date, amount: x.amount }))) : null;
      // ürünler
      const prows = (purBy.get(String(c.supplier).toLocaleLowerCase('tr-TR')) || []).map(p => ({ ...p, date: p.doc_date || String(p.t || '').slice(0, 10) })).sort((a, b) => a.date.localeCompare(b.date));
      const pg = new Map(); for (const p of prows) { let its = []; try { its = JSON.parse(p.items || '[]'); } catch (e) {}
        for (const x of its) { const q = Number(x.qty) || 0, u = Number(x.unit) || 0; if (q <= 0) continue; const k = x.pkey || ('n:' + (x.pname || x.name || '')); const g = pg.get(k) || { pkey: x.pkey || null, name: x.pname || x.name || '', code: x.pcode || x.code || '', qty: 0, amount: 0, qtyP: 0, amountP: 0, n: 0, hist: [] };
          g.qty += q; g.amount = r2(g.amount + q * u); g.n++; if (inP(p.date)) { g.qtyP += q; g.amountP = r2(g.amountP + q * u); } if (u > 0) g.hist.push({ date: p.date, unit: r2(u), qty: q, id: p.id }); pg.set(k, g); } }
      const prods = [...pg.values()].map(g => { const h = g.hist, f = h[0], l = h[h.length - 1], hp = h.filter(x => inP(x.date)), fp = hp[0], lp = hp[hp.length - 1];
        return { ...g, first: f || null, last: l || null, chg: f && l && f.unit > 0 && h.length > 1 ? Math.round((l.unit - f.unit) / f.unit * 1000) / 10 : null, chgP: fp && lp && fp !== lp && fp.unit > 0 ? Math.round((lp.unit - fp.unit) / fp.unit * 1000) / 10 : null, hist: full ? h.slice(-40) : undefined }; })
        .filter(g => g.qtyP > 0 || full).sort((a, b) => b.amountP - a.amountP || b.amount - a.amount);
      const ch = prods.filter(x => x.chgP !== null), priceChg = ch.length ? Math.round(ch.reduce((a, x) => a + x.chgP * (x.amountP || 1), 0) / ch.reduce((a, x) => a + (x.amountP || 1), 0) * 10) / 10 : null;
      const out = { supplier: c.supplier, cur: c.cur || 'TL', terms: c.terms, first, last, months, tot, ours: { ...ours, list: full ? ours.list : undefined }, theirs: theirs ? { ...theirs, list: full ? theirs.list : undefined } : null,
        nProd: prods.filter(x => x.qtyP > 0).length, priceChg, upcoming: sc.items.filter(x => x.left > 0.004).slice(0, 60).map(x => ({ due: x.due, left: x.left, label: x.label, st: x.st })) };
      if (full) { out.monthly = monthly; out.prods = prods.slice(0, 200); out.buys = prows.filter(p => inP(p.date)).reverse().slice(0, 300).map(p => { let its = []; try { its = JSON.parse(p.items || '[]'); } catch (e) {} return { id: p.id, date: p.date, doc: p.doc_no || '', units: p.units || 0, total: r2(p.total || 0), items: its.slice(0, 60).map(x => ({ name: x.pname || x.name || '', code: x.pcode || x.code || '', qty: Number(x.qty) || 0, unit: r2(Number(x.unit) || 0) })) }; });
        const rows = [...c.buys.map(r => ({ kind: 'buy', date: r.date, t: r.t || '', amount: r.amount, text: r.mov ? r.label : `Alış #${r.id}${r.doc_no ? ' · ' + r.doc_no : ''} · ${r.units || 0} adet` })), ...(c.recvs || []).map(r => ({ kind: 'buy', date: r.date, t: r.t || '', amount: r.amount, text: ['Tahsilat', r.method, r.note].filter(Boolean).join(' · ') })), ...c.pays.map(r => ({ kind: 'pay', date: r.date, t: r.t || '', amount: r.amount, text: r.mov ? r.label : [r.method || 'Ödeme', r.note].filter(Boolean).join(' · ') }))].sort((a, b) => a.date.localeCompare(b.date) || a.t.localeCompare(b.t));
        let b = 0; for (const r of rows) { b = r2(b + (r.kind === 'buy' ? r.amount : -r.amount)); r.bal = b; } out.rows = rows.filter(r => inP(r.date)).reverse(); }
      return out; };
    if (one) { const c = cs[0]; if (!c) return bad('Bu cariye ait kayıt yok.'); const R = analyze(c, true);
      // ürünlerin bizdeki durumu: stok, alış fiyatı, son 30 gün satış ve kâr
      const keys = R.prods.filter(x => x.pkey).map(x => x.pkey).slice(0, 200);
      if (keys.length) { const pr = new Map((await selectIn(env, 'SELECT key, qty, cost, name FROM products', 'key', keys)).map(x => [x.key, x])), d30 = addDayStr(today, -29);
        const sold = new Map(); for (let i = 0; i < keys.length; i += 90) { const ks = keys.slice(i, i + 90); const { results } = await env.DB.prepare(`SELECT pkey, SUM(units) u, SUM(ret_units) r, SUM(revenue) rev, SUM(profit) p FROM product_daily WHERE day >= ?1 AND pkey IN (${ks.map((_, j) => '?' + (j + 2)).join(',')}) GROUP BY pkey`).bind(d30, ...ks).all(); for (const x of results) sold.set(x.pkey, x); }
        for (const x of R.prods) if (x.pkey) { const p = pr.get(x.pkey), s0 = sold.get(x.pkey); x.stock = p ? p.qty : null; x.cost = p ? p.cost : null; x.sold30 = s0 ? (s0.u || 0) - (s0.r || 0) : 0; x.rev30 = s0 ? r2(s0.rev || 0) : 0; x.prof30 = s0 ? r2(s0.p || 0) : 0; x.stockVal = p && p.cost ? r2(Math.max(0, p.qty) * p.cost) : 0; } }
      return json({ ok: true, from, to, today, report: R }); }
    const list = cs.map(c => analyze(c, false)).filter(x => x.tot.buy || x.tot.pay || x.tot.sales || x.tot.credit || Math.abs(x.tot.bal) > 0.004);
    return json({ ok: true, from, to, today, list });
  }
  if (path === '/api/cari/merge') {
    // CARİLERİ EŞİTLE: 'from' carisinin bütün kayıtları 'into' carisine taşınır, 'from' silinir; taşınan kayıtlar saklanır (geri alınabilir)
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS cari_merge(id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, from_name TEXT, into_name TEXT, data TEXT, undone_at TEXT)').run();
    const from = String(body.from || '').trim(), into = String(body.into || '').trim();
    if (!from || !into) return bad('İki cariyi de seç.'); if (from.toLocaleLowerCase('tr-TR') === into.toLocaleLowerCase('tr-TR')) return bad('Aynı cari seçildi.');
    await env.DB.batch([env.DB.prepare('INSERT OR IGNORE INTO suppliers(name, created_at) VALUES(?1,?2)').bind(into, iso()), env.DB.prepare('INSERT OR IGNORE INTO suppliers(name, created_at) VALUES(?1,?2)').bind(from, iso())]);
    const F = await env.DB.prepare('SELECT * FROM suppliers WHERE name=?1').bind(from).first(), I = await env.DB.prepare('SELECT * FROM suppliers WHERE name=?1').bind(into).first();
    const [pu, mv, py, mpF, mpI] = await env.DB.batch([env.DB.prepare('SELECT id, supplier_id FROM purchases WHERE supplier=?1 COLLATE NOCASE').bind(F.name), env.DB.prepare('SELECT id FROM sup_mov WHERE supplier=?1').bind(F.name), env.DB.prepare('SELECT id FROM sup_pay WHERE supplier=?1').bind(F.name),
      env.DB.prepare('SELECT supplier, k FROM sup_map WHERE supplier=?1 COLLATE NOCASE').bind(F.name), env.DB.prepare('SELECT k FROM sup_map WHERE supplier=?1 COLLATE NOCASE').bind(I.name)]);
    const has = pu.results.length + mv.results.length + py.results.length;
    if (has && F.currency !== I.currency && cariCur(F.currency) !== cariCur(I.currency)) return bad(`Döviz farklı: ${F.name} ${cariCur(F.currency)}, ${I.name} ${cariCur(I.currency)}. Önce dövizleri aynı yap.`);
    const iK = new Set(mpI.results.map(x => x.k)), maps = mpF.results.filter(x => !iK.has(x.k)).map(x => ({ s: x.supplier, k: x.k }));
    const fill = { terms: !I.terms && F.terms ? F.terms : null, currency: !I.currency && F.currency ? F.currency : null, manual: !I.manual && F.manual ? F.manual : null };
    const data = { from: F, purchases: pu.results, movs: mv.results.map(x => x.id), pays: py.results.map(x => x.id), maps, fill };
    const st = [env.DB.prepare('INSERT INTO cari_merge(at, from_name, into_name, data) VALUES(?1,?2,?3,?4)').bind(iso(), F.name, I.name, JSON.stringify(data)),
      env.DB.prepare('UPDATE purchases SET supplier=?2, supplier_id=?3 WHERE supplier=?1 COLLATE NOCASE').bind(F.name, I.name, I.id),
      env.DB.prepare('UPDATE sup_mov SET supplier=?2 WHERE supplier=?1').bind(F.name, I.name), env.DB.prepare('UPDATE sup_pay SET supplier=?2 WHERE supplier=?1').bind(F.name, I.name),
      env.DB.prepare('UPDATE OR IGNORE sup_map SET supplier=?2 WHERE supplier=?1 COLLATE NOCASE').bind(F.name, I.name),
      env.DB.prepare('UPDATE suppliers SET terms=COALESCE(terms, ?2), currency=COALESCE(currency, ?3), manual=COALESCE(manual, ?4) WHERE id=?1').bind(I.id, fill.terms, fill.currency, fill.manual),
      env.DB.prepare('DELETE FROM suppliers WHERE id=?1').bind(F.id), REV(env)];
    await env.DB.batch(st);
    return json({ ok: true, into: I.name, from: F.name, n: { buys: pu.results.length, movs: mv.results.length, pays: py.results.length } });
  }
  if (path === '/api/cari/merges') {
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS cari_merge(id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, from_name TEXT, into_name TEXT, data TEXT, undone_at TEXT)').run();
    const { results } = await env.DB.prepare('SELECT id, at, from_name, into_name, data FROM cari_merge WHERE undone_at IS NULL AND into_name=?1 COLLATE NOCASE ORDER BY id DESC').bind(String(body.supplier || '')).all();
    return json({ ok: true, list: results.map(x => { let d = {}; try { d = JSON.parse(x.data); } catch (e) {} return { id: x.id, at: x.at, from: x.from_name, into: x.into_name, buys: (d.purchases || []).length, movs: (d.movs || []).length, pays: (d.pays || []).length }; }) });
  }
  if (path === '/api/cari/unmerge') {
    // EŞİTLEMEYİ GERİ AL: silinen cari eski adıyla geri gelir, taşınan kayıtlar ona döner (eşitlemeden sonra eklenenler kalan caride kalır)
    const M = await env.DB.prepare('SELECT * FROM cari_merge WHERE id=?1 AND undone_at IS NULL').bind(intOr(body.id, 0)).first(); if (!M) return bad('Bu eşitleme bulunamadı ya da zaten geri alındı.');
    const d = JSON.parse(M.data || '{}'), F = d.from || { name: M.from_name };
    await env.DB.prepare('INSERT OR IGNORE INTO suppliers(name, created_at, terms, manual, currency) VALUES(?1,?2,?3,?4,?5)').bind(F.name, F.created_at || iso(), F.terms || null, F.manual || null, F.currency || null).run();
    const nf = await env.DB.prepare('SELECT id FROM suppliers WHERE name=?1').bind(F.name).first(), I = await env.DB.prepare('SELECT id FROM suppliers WHERE name=?1').bind(M.into_name).first();
    const st = [];
    for (const p of d.purchases || []) st.push(env.DB.prepare('UPDATE purchases SET supplier=?2, supplier_id=?3 WHERE id=?1').bind(p.id, F.name, nf ? nf.id : p.supplier_id));
    for (const id of d.movs || []) st.push(env.DB.prepare('UPDATE sup_mov SET supplier=?2 WHERE id=?1').bind(id, F.name));
    for (const id of d.pays || []) st.push(env.DB.prepare('UPDATE sup_pay SET supplier=?2 WHERE id=?1').bind(id, F.name));
    for (const m of d.maps || []) st.push(env.DB.prepare('UPDATE OR IGNORE sup_map SET supplier=?3 WHERE supplier=?1 COLLATE NOCASE AND k=?2').bind(M.into_name, m.k, m.s || F.name));
    const fl = d.fill || {}; if (I && (fl.terms || fl.currency || fl.manual)) st.push(env.DB.prepare('UPDATE suppliers SET terms=CASE WHEN ?2 IS NOT NULL AND terms=?2 THEN NULL ELSE terms END, currency=CASE WHEN ?3 IS NOT NULL AND currency=?3 THEN NULL ELSE currency END, manual=CASE WHEN ?4 IS NOT NULL THEN NULL ELSE manual END WHERE id=?1').bind(I.id, fl.terms || null, fl.currency || null, fl.manual || null));
    st.push(env.DB.prepare('UPDATE cari_merge SET undone_at=?2 WHERE id=?1').bind(M.id, iso()), REV(env));
    for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
    return json({ ok: true, from: F.name, into: M.into_name });
  }
  if (path === '/api/cari/delete') {
    // CARİYİ SİL: firmanın elle girilen / Excel'den gelen hareketleri ve ödemeleri silinir, cariye işlenmiş fişler cariden çıkarılır (fişler ve stok yerinde kalır)
    const sup = String(body.supplier || '').trim(); if (!sup) return bad('Firma seç.');
    const r = await env.DB.batch([env.DB.prepare('UPDATE sup_mov SET deleted=1 WHERE deleted=0 AND supplier=?1').bind(sup), env.DB.prepare('UPDATE sup_pay SET deleted=1 WHERE deleted=0 AND supplier=?1').bind(sup),
      env.DB.prepare('UPDATE purchases SET cari_at=NULL WHERE cari_at IS NOT NULL AND supplier=?1 COLLATE NOCASE').bind(sup), env.DB.prepare('UPDATE suppliers SET manual=NULL, terms=NULL, currency=NULL WHERE name=?1').bind(sup)]);
    return json({ ok: true });
  }
  if (path === '/api/cari/impclear') {
    // Excel'den yüklenen bütün hareketleri sil (önceki devir yüklemeleri dahil); elle girilenler ve fişler kalır
    const a = await env.DB.prepare(`UPDATE sup_mov SET deleted=1 WHERE deleted=0 AND (src='xls' OR note LIKE 'Hesap ekstresi devri%' OR note='Excel devir' OR note='Excel')`).run();
    const b = await env.DB.prepare(`UPDATE sup_pay SET deleted=1 WHERE deleted=0 AND src='xls'`).run();
    return json({ ok: true, n: ((a.meta && a.meta.changes) || 0) + ((b.meta && b.meta.changes) || 0) });
  }
  if (path === '/api/cari/paydel') {
    await env.DB.prepare('UPDATE sup_pay SET deleted=1 WHERE id=?1').bind(intOr(body.id, 0)).run();
    return json({ ok: true });
  }
  if (path === '/api/purchase/delete') {
    const id = intOr(body.id, 0); const r = await env.DB.prepare('SELECT status, cari_at FROM purchases WHERE id=?1').bind(id).first(); if (!r) return bad('Alış bulunamadı.', 404);
    if (r.status !== 'draft') return bad('Stoğa eklenmiş alış silinemez; önce stoktan geri al.');
    if (r.cari_at) return bad('Cariye işlenmiş alış silinemez; önce cariden çıkar.');
    await env.DB.prepare(`UPDATE purchases SET status='deleted' WHERE id=?1`).bind(id).run();
    return json({ ok: true });
  }
  if (path === '/api/outlists/revert') {
    // Çıkışı geri al: listedeki adetler stoğa geri eklenir (bir kez)
    const id = intOr(body.id, 0), r = await env.DB.prepare('SELECT * FROM out_lists WHERE id=?1').bind(id).first();
    if (!r) return bad('Liste bulunamadı.', 404);
    if (r.status === 'reverted') return bad('Bu liste zaten geri alınmış.');
    const upd = await env.DB.prepare(`UPDATE out_lists SET status='reverted', reverted_at=?2 WHERE id=?1 AND status<>'reverted'`).bind(id, iso()).run();
    if (!upd.meta || !upd.meta.changes) return bad('Bu liste zaten geri alınmış.');
    const st = [env.DB.prepare(`UPDATE sup_mov SET deleted=1 WHERE deleted=0 AND src='out' AND note LIKE ?1`).bind(`Satış · çıkış listesi #${id} ·%`)]; // cariye yazılan satış da silinir
    for (const x of JSON.parse(r.items || '[]')) { let k = x.key; const p = await env.DB.prepare('SELECT key, merged_into FROM products WHERE key=?1').bind(k).first(); if (p && p.merged_into) k = p.merged_into; st.push(...changeQty(env, k, x.n, { type: 'in', channel: 'manuel', ref: 'out:' + id, note: 'Barkodla çıkış geri alındı · liste #' + id })); }
    for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
    await env.DB.batch([REV(env)]);
    return json({ ok: true });
  }
  if (path === '/api/orders/manual') {
    const channel = String(body.channel || 'manuel'), orderNo = String(body.orderNo || '').trim();
    if (!orderNo) return bad('Sipariş numarası gerekli.');
    const lines = (body.lines || []).filter(l => String(l.sku || '').trim() && intOr(l.qty, 0) > 0).map(l => ({ sku: String(l.sku).trim(), qty: intOr(l.qty, 0), status: 'active', name: '', price: numOrNull(l.price) }));
    if (!lines.length) return bad('En az bir kalem gerekli.');
    const known = new Map((await selectIn(env, 'SELECT key, name FROM products', 'key', lines.map(l => skuKey(l.sku)))).map(r => [r.key, r.name]));
    lines.forEach(l => { l.name = known.get(skuKey(l.sku)) || l.sku; });
    const st = await ingestOrders(env, channel, [{ orderNo, date: body.date || iso(), lines }], { source: 'manual', start: null });
    return json({ ok: true, stats: st });
  }
  if (path === '/api/orders/cancel') {
    const o = await env.DB.prepare('SELECT * FROM orders WHERE id=?1').bind(String(body.id || '')).first(); if (!o) return bad('Sipariş bulunamadı.', 404);
    const lines = JSON.parse(o.lines || '[]').map(l => ({ ...l, status: 'cancelled' }));
    const st = await ingestOrders(env, o.channel, [{ orderNo: o.order_no, date: o.date, lines }], { source: o.source, start: null });
    return json({ ok: true, stats: st });
  }
  if (path === '/api/returns') {
    const sku = String(body.sku || '').trim(); const qty = intOr(body.qty, 0);
    if (!sku || qty <= 0) return bad('Stok kodu ve adet gerekli.');
    const pkey = body.pkey || skuKey(sku); const p = await env.DB.prepare('SELECT sku, name FROM products WHERE key=?1').bind(pkey).first();
    if (!p) return bad('Bu stok koduyla ürün bulunamadı.', 404);
    const id = uid('r-'); const st = [env.DB.prepare(`INSERT INTO returns(id,channel,order_no,order_id,line_key,pkey,sku,name,qty,status,source,note,ext_status,created_at,decided_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,'requested','manual',?10,'',?11,NULL)`)
      .bind(id, String(body.channel || 'manuel'), String(body.orderNo || ''), String(body.orderId || ''), String(body.lineKey || ''), pkey, p.sku, p.name, qty, String(body.note || '').slice(0, 300), iso())];
    if (body.orderId && body.lineKey) {
      const o = await env.DB.prepare('SELECT lines FROM orders WHERE id=?1').bind(body.orderId).first();
      if (o) { const lines = JSON.parse(o.lines).map(l => l.key === body.lineKey ? { ...l, ret: true } : l); st.push(env.DB.prepare('UPDATE orders SET lines=?1, status=?2, version=version+1, updated_at=?3 WHERE id=?4').bind(JSON.stringify(lines), orderStatus(lines), iso(), body.orderId)); }
    }
    st.push(REV(env)); await env.DB.batch(st); return json({ ok: true, id });
  }
  if (path === '/api/returns/decide') {
    const g = await loadClaimGroup(env, body.ids || body.id); if (g.err) return bad(g.err, g.code || 400);
    const rows = g.rows, now = iso();
    // Trendyol'da "Aksiyon bekliyor" olanlar önce Trendyol'da onaylanır; Trendyol kabul etmezse burada hiçbir şey değişmez
    let tyApproved = 0;
    if (body.accept && body.trendyol) {
      const byClaim = new Map();
      for (const r of rows) if (r.channel === 'trendyol' && r.ext_status === 'WaitingInAction' && r.claim_id && r.claim_id !== '-' && r.item_id) { const l = byClaim.get(r.claim_id) || []; l.push(r.item_id); byClaim.set(r.claim_id, l); }
      if (!byClaim.size) return bad('Bu iade Trendyol\'da onaylanabilir durumda değil.', 409);
      if (!tyConfigured(env)) return bad('Trendyol bağlı değil.');
      for (const [cid, list] of byClaim) {
        try { await tySend(env, 'PUT', `order/sellers/${env.TRENDYOL_SELLER_ID}/claims/${encodeURIComponent(cid)}/items/approve`, null, { claimLineItemIdList: list, params: {} }); tyApproved += list.length; }
        catch (e) { return bad((tyApproved ? `${tyApproved} kalem onaylandı, kalanında hata: ` : 'Trendyol onayı başarısız: ') + e.message, 502); }
      }
    }
    const st = []; let inspectN = 0;
    for (const r of rows) {
      st.push(guardStmt(env, `(SELECT status FROM returns WHERE id=?1)='requested'`, r.id),
        env.DB.prepare(`UPDATE returns SET status=?1, decided_at=?2${tyApproved && r.ext_status === 'WaitingInAction' ? ", ext_status='WaitingFraudCheck', ext_at=?2" : ''} WHERE id=?3`).bind(body.accept ? 'accepted' : 'rejected', now, r.id));
      if (body.accept && !r.kept) st.push(...ensureProduct(env, r.pkey, { sku: r.sku, name: r.name }, null), ...retStock(env, r.id, r.pkey, r.qty, body.defect === undefined ? needsInspect(r.reason, r.cnote, r.note) : !!body.defect, { type: 'ret', channel: r.channel, ref: r.order_no, note: tyApproved ? 'Depoya ulaştı, Trendyol\'da onaylandı' : 'Depoya ulaştı, kabul edildi' }));
      st.push(unguard(env));
    }
    st.push(REV(env));
    try { await env.DB.batch(st); } catch (e) { return bad(tyApproved ? 'Trendyol\'da onaylandı ama stok güncellenemedi; sayfayı yenileyip "Depoya ulaştı" ile stoğu ekle.' : 'Bu iade az önce başka bir yerden işlendi.', 409); }
    return json({ ok: true, tyApproved, inspect: inspectN });
  }
  if (path === '/api/shopify/connect') {
    const shop = String(body.shop || '').trim(), cid = String(body.cid || '').trim(), secret = String(body.secret || '').trim();
    if (!shop || !cid || !secret) return bad('Mağaza adresi, Client ID ve Client secret gerekli.');
    const c = { shop: shop.replace(/^https?:\/\//, '').replace(/\.myshopify\.com.*$/, '').replace(/\/.*$/, ''), cid, secret, token: '', exp: 0 };
    try { await shToken(env, c, true); const d = await shGql(env, c, '{shop{name currencyCode}}'); c.name = d.shop.name; }
    catch (e) { return bad(String(e.message || e)); }
    const start = body.start && Date.parse(body.start) ? new Date(Date.parse(body.start)).toISOString() : iso();
    await env.DB.batch([setStmt(env, 'sh_shop', c.shop), setStmt(env, 'sh_cid', cid), setStmt(env, 'sh_secret', secret), setStmt(env, 'sh_name', c.name || ''), setStmt(env, 'sh_start', start), setStmt(env, 'sh_hwm', start), setStmt(env, 'sh_err', ''), setStmt(env, 'sh_hook_ok', ''), setStmt(env, 'sh_hook_try', '0'), setStmt(env, 'run_sh_at', '0')]);
    try { await syncShopifyProducts(env); } catch (e) { await setSetting(env, 'sh_err', iso() + ' · Ürünler: ' + String(e.message || e).slice(0, 200)); }
    let first = null; try { first = await syncShopifyOrders(env); } catch (e) { await setSetting(env, 'sh_err', iso() + ' · ' + String(e.message || e).slice(0, 200)); }
    try { await ensureShopifyHooks(env, true); } catch (e) { await setSetting(env, 'sh_hook_err', iso() + ' · ' + String(e.message || e).slice(0, 200)); }
    return json({ ok: true, name: c.name, first });
  }
  if (path === '/api/shopify/push') { await env.DB.batch([setStmt(env, 'sh_push', body.on ? '1' : '0'), setStmt(env, 'sh_push_err', '')]); return json({ ok: true }); }
  if (path === '/api/shopify/pause') {
    // Duraklat / devam: bilgiler silinmez; devam edince duraklatılan süredeki siparişler de sırayla işlenir
    const on = !!body.paused; await setSetting(env, 'sh_paused', on ? '1' : '');
    let r = null; if (!on) { try { r = await syncShopifyOrders(env, { pages: 5 }); } catch (e) { await setSetting(env, 'sh_err', iso() + ' · ' + String(e.message || e).slice(0, 200)); } }
    return json({ ok: true, r });
  }
  if (path === '/api/shopify/disconnect') {
    await env.DB.batch(['sh_cid', 'sh_secret', 'sh_token', 'sh_token_exp', 'sh_hook_ok'].map(k => setStmt(env, k, '')));
    return json({ ok: true });
  }
  if (path === '/api/shopify/sync') {
    try { const r = await syncShopifyOrders(env, { pages: 5 }); await env.DB.batch([setStmt(env, 'sh_err', '')]); return json({ ok: true, r }); }
    catch (e) { await setSetting(env, 'sh_err', iso() + ' · ' + String(e.message || e).slice(0, 200)); return bad(String(e.message || e)); }
  }
  if (path === '/api/shopify/products') {
    try { return json({ ok: true, r: await syncShopifyProducts(env, true) }); } catch (e) { return bad(String(e.message || e)); }
  }
  // ---------- Shopify adres düzeltme ----------
  if (path === '/api/shaddr/geo') { // Shopify'ın adres konumundan il/ilçe (OpenStreetMap Nominatim, ücretsiz; saniyede en çok 1 istek, sonuçlar D1'de saklanır)
    const pts = (Array.isArray(body.pts) ? body.pts : []).slice(0, 6), out = {}; let calls = 0;
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS geo_cache(k TEXT PRIMARY KEY, a TEXT, at TEXT)').run();
    for (const p of pts) {
      const lat = Number(p.lat), lng = Number(p.lng), gid = String(p.gid || ''); if (!gid || !isFinite(lat) || !isFinite(lng) || (!lat && !lng)) continue;
      const k = lat.toFixed(4) + ',' + lng.toFixed(4), row = await env.DB.prepare('SELECT a FROM geo_cache WHERE k=?1').bind(k).first();
      if (row) { try { out[gid] = JSON.parse(row.a); } catch (e) {} continue; }
      if (calls++) await new Promise(r => setTimeout(r, 1100));
      try {
        const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=14&addressdetails=1&accept-language=tr`, { headers: { 'User-Agent': 'LilyaBackstage/1.0 (lilyahome.com.tr)', 'Accept-Language': 'tr' } });
        if (!r.ok) { out[gid] = { err: 'Harita servisi ' + r.status }; continue; }
        const j = await r.json(), ad = j.address || {};
        await env.DB.prepare('INSERT OR REPLACE INTO geo_cache(k, a, at) VALUES(?1, ?2, ?3)').bind(k, JSON.stringify(ad), new Date().toISOString()).run();
        out[gid] = ad;
      } catch (e) { out[gid] = { err: String(e.message || e).slice(0, 120) }; }
    }
    return json({ ok: true, geo: out });
  }
  if (path === '/api/shaddr/geosearch') { // adres araştırma: mahalle / posta kodu / yer adı aramaları (OpenStreetMap Nominatim, sonuçlar D1'de saklanır)
    const qs = (Array.isArray(body.qs) ? body.qs : []).slice(0, 4), out = []; let calls = 0;
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS geo_cache(k TEXT PRIMARY KEY, a TEXT, at TEXT)').run();
    for (const x of qs) {
      const kind = x && x.k === 'postalcode' ? 'postalcode' : 'q', v = String((x && x.v) || '').replace(/\s+/g, ' ').trim().slice(0, 120); if (!v) { out.push([]); continue; }
      const key = 's:' + kind + ':' + v.toLocaleLowerCase('tr'), row = await env.DB.prepare('SELECT a FROM geo_cache WHERE k=?1').bind(key).first();
      if (row) { try { out.push(JSON.parse(row.a)); } catch (e) { out.push([]); } continue; }
      if (calls++) await new Promise(r => setTimeout(r, 1100));
      try {
        const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&countrycodes=tr&accept-language=tr&limit=8&${kind}=${encodeURIComponent(v)}`, { headers: { 'User-Agent': 'LilyaBackstage/1.0 (lilyahome.com.tr)', 'Accept-Language': 'tr' } });
        if (!r.ok) { out.push([]); continue; }
        const L = ((await r.json()) || []).map(y => y.address || {});
        await env.DB.prepare('INSERT OR REPLACE INTO geo_cache(k, a, at) VALUES(?1, ?2, ?3)').bind(key, JSON.stringify(L), new Date().toISOString()).run();
        out.push(L);
      } catch (e) { out.push([]); }
    }
    return json({ ok: true, res: out });
  }
  if (path === '/api/shaddr/list') {
    const c = await shCreds(env); if (!shConfigured(c)) return bad('Shopify bağlı değil. Önce Bağlantılar bölümünden Shopify\'ı bağla.');
    // Sadece kargolanmamış (iptal edilmemiş) siparişler, tarih sınırı yok; sayfa sayfa (istek başına en çok 200, devamı "Daha fazla yükle" ile)
    const term = String(body.q || '').trim().replace(/['"\\]/g, '').slice(0, 60);
    let q = 'status:open -fulfillment_status:shipped';
    if (term) q += ' ' + (/^#?\d+$/.test(term) ? `name:#${term.replace('#', '')}` : term);
    try {
      let after = body.after || null, nodes = [], more = false;
      for (let page = 0; page < 8; page++) {
        const d = await shGql(env, c, SH_ADDR_Q, { q, after }); nodes.push(...d.orders.nodes);
        more = d.orders.pageInfo.hasNextPage; after = d.orders.pageInfo.endCursor; if (!more) break;
      }
      const left = o => { const L = o.lineItems || {}; return (L.pageInfo && L.pageInfo.hasNextPage) || (L.nodes || []).some(l => Number(l.unfulfilledQuantity) > 0); };
      const orders = nodes.filter(o => !o.test && !o.cancelledAt && !o.closed && left(o) && !['FULFILLED', 'RESTOCKED'].includes(o.displayFulfillmentStatus)).map(o => ({
        gid: o.id, name: o.name, createdAt: o.createdAt, cancelled: !!o.cancelledAt, fulfill: o.displayFulfillmentStatus, note: o.note || '', email: o.email || '', phone: o.phone || '',
        total: Number(((o.totalPriceSet || {}).shopMoney || {}).amount) || 0, items: ((o.lineItems || {}).nodes || []).filter(l => Number(l.unfulfilledQuantity) > 0).map(l => `${l.unfulfilledQuantity}× ${l.name}`),
        addr: o.shippingAddress || null, cod: shCod(o) }));
      if (!body.after) { try { orders.push(...(await kbAddrRows(env, term))); } catch (e) {} } // Kristal Bardak siparişleri
      const log = body.after ? null : (await env.DB.prepare('SELECT id, gid, order_no, before, after, at FROM sh_addr_log ORDER BY id DESC LIMIT 30').all()).results;
      const ships = orders.length ? (await selectIn(env, 'SELECT ref, gid, order_no, adet, desi, addr, lines, msg, at, tracking, track_at, track_msg, fulfilled_at, fulfill_err, exported_at, mode, printed_at FROM sr_ship', 'gid', orders.map(o => o.gid))).map(r => ({ ...r, addr: JSON.parse(r.addr || '{}'), lines: JSON.parse(r.lines || '[]') })) : [];
      const addrOk = orders.length ? (await selectIn(env, 'SELECT gid FROM addr_ok', 'gid', orders.map(o => o.gid))).map(r => r.gid) : [];
      return json({ ok: true, orders, log, ships, addrOk, after: more ? after : null });
    } catch (e) { return bad(shAddrErr(e)); }
  }
  if (path === '/api/shaddr/transit') { // Sürat yolda / teslim edildi: takip no'su olan Sürat gönderileri (son 30 gün); durum Sürat raporundan
    const trQ = String(body.q || '').replace(/[#\s]+/g, ' ').trim().length >= 2 ? String(body.q).trim().slice(0, 60) : ''; // doluysa: sipariş no / LH-KB kodu / takip no / alıcı adıyla TÜM kayıtlarda arama
    const { results } = await env.DB.prepare(`SELECT s.gid, s.ref, s.acct, s.order_no, s.addr, s.tracking, s.at, s.fulfilled_at, s.live_durum, s.live_yer, s.live_at, s.live_teslim, s.live_und, c.durum cdurum, c.teslim, c.undelivered, c.cod_amount, r.durum rdurum, r.cod rcod, r.collected, r.iade
      FROM sr_ship s LEFT JOIN sr_cost c ON c.no = replace(replace(s.order_no,'#',''),'KB','') LEFT JOIN sr_rows r ON r.takip = s.tracking AND COALESCE(r.cancelled,0) = 0
      WHERE COALESCE(s.tracking,'') <> '' AND s.at > ?1 AND s.at = (SELECT MAX(at) FROM sr_ship t WHERE t.gid = s.gid) ORDER BY s.at DESC LIMIT ${trQ ? 6000 : 500}`).bind(trQ ? '' : iso(Date.now() - 30 * 86400000)).all(); // arama: tarih sınırı yok, tüm kayıtlar
    const now = Date.now(), items = results.map(x => { let a = {}; try { a = JSON.parse(x.addr || '{}'); } catch (e) {} const dl = dlvDay(x.teslim) || x.live_teslim || null, since = Date.parse(x.fulfilled_at || x.at) || now;
      const und = x.live_at ? !!x.live_und : (!!x.undelivered || /^(EVET|E|1)$/i.test(String(x.iade || ''))), /* Sürat'tan canlı durum geldiyse eski rapor işaretleri yok sayılır */ durum = String(x.live_durum || x.rdurum || x.cdurum || '').trim();
      return { gid: x.gid, orderNo: x.order_no, name: a.name || '', il: a.il || '', ilce: a.ilce || '', tracking: x.tracking, ref: x.ref, durum, yer: x.live_yer || '', liveAt: x.live_at || null, deliv: dl, und, days: Math.floor((now - since) / 86400000), cod: Number(x.rcod || x.cod_amount || 0) || 0, collected: !!x.collected, at: x.fulfilled_at || x.at }; });
    /* iade paketleri Yolda / Teslim edildi'de görünmez: İade sekmelerinde */
    const retNo = new Set((await env.DB.prepare('SELECT no FROM sr_ret WHERE no IS NOT NULL').all()).results.map(x => String(x.no))), isRet = (x) => x.und || retNo.has(String(x.orderNo || '').replace(/\D/g, ''));
    if (trQ) { const U = trQ.toLocaleUpperCase('tr').replace(/[#\s]/g, ''), d = /^(LH|KB)?\d+[A-Z]?$/.test(U) ? U.replace(/\D/g, '') : '', low = trQ.toLocaleLowerCase('tr');
      const hit = (x) => { const on = String(x.orderNo || '').toUpperCase().replace('#', ''), ref = String(x.ref || '').toUpperCase(), tk = String(x.tracking || '');
        if (ref && ref.includes(U)) return true; if (on.includes(U)) return true;
        if (d && (on.replace(/\D/g, '') === d || (d.length >= 3 && !/^(LH|KB)/.test(U) && on.replace(/\D/g, '').includes(d)) || (d.length >= 5 && tk.includes(d)))) return true;
        return !d && low.length >= 2 && String(x.name || '').toLocaleLowerCase('tr').includes(low); };
      const L = items.filter(hit).slice(0, 200).map(x => ({ ...x, und: x.und || isRet(x) })); // aramada iadeler de görünür (Yolda sekmesinde kırmızı)
      return json({ ok: true, q: trQ, transit: L.filter(x => !x.deliv || x.und), delivered: L.filter(x => x.deliv && !x.und) }); }
    return json({ ok: true, transit: items.filter(x => !x.deliv && !isRet(x)), delivered: items.filter(x => x.deliv && !isRet(x)) });
  }
  if (path === '/api/shaddr/addrok') { // "Adres doğru, bekleyene al": sarı adres uyarısı bu sipariş için yok sayılır
    const gid = String(body.gid || ''); if (!shOrKbGid(gid) && !/^bs:\d+$/.test(gid)) return bad('Sipariş bulunamadı.');
    if (body.on === false) await env.DB.prepare('DELETE FROM addr_ok WHERE gid=?1').bind(gid).run();
    else await env.DB.prepare('INSERT INTO addr_ok(gid, at) VALUES(?1,?2) ON CONFLICT(gid) DO NOTHING').bind(gid, iso()).run();
    return json({ ok: true });
  }
  if (path === '/api/shaddr/shipped') {
    // Adres düzeltme → "Gönderilmiş": 17.10.2026'dan beri kargolanmış Shopify siparişleri; takip no ve Sürat verisi durumu
    const c = await shCreds(env); if (!shConfigured(c)) return bad('Shopify bağlı değil. Önce Bağlantılar bölümünden Shopify\'ı bağla.');
    const term = String(body.q || '').trim().replace(/['"\\]/g, '').slice(0, 60);
    let q = 'fulfillment_status:shipped created_at:>=2026-10-17';
    if (term) q += ' ' + (/^#?\d+$/.test(term) ? `name:#${term.replace('#', '')}` : term);
    try {
      let after = body.after || null, nodes = [], more = false;
      for (let page = 0; page < 4; page++) { const d = await shGql(env, c, SH_SENT_Q, { q, after }); nodes.push(...d.orders.nodes); more = d.orders.pageInfo.hasNextPage; after = d.orders.pageInfo.endCursor; if (!more) break; }
      const L = nodes.filter(o => !o.test && !o.cancelledAt);
      const nos = L.map(o => String(o.name || '').replace(/\D/g, '')), gids = L.map(o => o.id);
      const cost = new Map((nos.length ? await selectIn(env, 'SELECT no, tracking, cost, undelivered FROM sr_cost', 'no', nos) : []).map(r => [r.no, r]));
      const bkm = new Map((nos.length ? await selectIn(env, 'SELECT no, fee, handler FROM bk_ship', 'no', nos) : []).filter(r => r.fee !== null && r.fee !== undefined).map(r => [r.no, r]));
      const ship = new Map(); for (const r of (gids.length ? await selectIn(env, 'SELECT gid, tracking, at FROM sr_ship', 'gid', gids) : [])) { const p = ship.get(r.gid); if (!p || String(r.at) > String(p.at)) ship.set(r.gid, r); }
      const markBk = [], carM = new Map((nos.length ? await selectIn(env, 'SELECT no, carrier FROM sh_carrier', 'no', nos) : []).map(r => [r.no, r.carrier]));
      const orders = L.map(o => { const no = String(o.name || '').replace(/\D/g, ''), pr = shPayRow(o), sc = cost.get(no), sh = ship.get(o.id), a = o.shippingAddress || {};
        const ti = (o.fulfillments || []).filter(f => f.status !== 'CANCELLED').flatMap(f => f.trackingInfo || []), shTrack = (ti.map(t => t.number).filter(Boolean))[0] || '';
        const t0 = ti.find(t => t.company || t.url) || {}, host = (() => { try { return t0.url ? new URL(t0.url).hostname.replace(/^www\./, '') : ''; } catch (e) { return ''; } })(), carrier = [t0.company, host].filter(Boolean).join(' · ');
        const cs = ti.map(t => String(t.company || '') + ' ' + String(t.url || '')).filter(x => x.trim()), cm = carM.get(no);
        const bkShop = cs.some(x => /basit/i.test(x)) || (cs.length > 0 && !cs.some(x => /s[üu]rat/i.test(x))); // Basit Kargo ya da Sürat dışı firma (HepsiJET vb.): kendi Sürat anlaşmamız değil
        if (bkShop && !cm) markBk.push(no);
        const basitSrc = bkm.has(no) ? 'bk' : cm === 'basit' ? 'mark' : cm === 'surat' ? '' : bkShop ? 'auto' : '';
        return { gid: o.id, name: o.name, createdAt: o.createdAt, customer: a.name || '', city: [a.city, a.province].filter(Boolean).join(' / '), total: Number(((o.totalPriceSet || {}).shopMoney || {}).amount) || 0,
          method: pr.cod ? (pr.card ? 'Kapıda kart' : 'Kapıda nakit') : 'Online', tracking: (sh && sh.tracking) || shTrack || '', shTrack, carrier, basit: !!basitSrc, basitSrc, srData: !!(sc && (sc.cost !== null || sc.undelivered)) }; });
      if (markBk.length) { const now = iso(); const st = markBk.map(no => env.DB.prepare(`INSERT INTO sh_carrier(no, carrier, info, at) VALUES(?1,'basit','Shopify gönderimi Basit Kargo',?2) ON CONFLICT(no) DO NOTHING`).bind(no, now)); for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90)); await env.DB.batch([env.DB.prepare('DELETE FROM daily_stats WHERE day >= ?1').bind('2026-10-17'), setStmt(env, 'home_cache', ''), REV(env)]); }
      return json({ ok: true, orders, after: more ? after : null });
    } catch (e) { return bad(shAddrErr(e)); }
  }
  if (path === '/api/shaddr/carrier') { // Gönderilmiş: "Basit Kargo ile gitti" işareti / geri al (geri alınca otomatik tanıma da yapılmaz)
    const no = String(body.no || '').replace(/\D/g, ''); if (!no) return bad('Sipariş yok.');
    await env.DB.prepare(`INSERT INTO sh_carrier(no, carrier, info, at) VALUES(?1,?2,'elle',?3) ON CONFLICT(no) DO UPDATE SET carrier=excluded.carrier, info=excluded.info, at=excluded.at`).bind(no, body.basit ? 'basit' : 'surat', iso()).run();
    await env.DB.batch([env.DB.prepare('DELETE FROM daily_stats WHERE day >= ?1').bind('2026-10-17'), setStmt(env, 'home_cache', ''), REV(env)]);
    return json({ ok: true });
  }
  if (path === '/api/shaddr/settrack') {
    // Gönderilmiş siparişe takip no gir/değiştir: Backstage'e kaydedilir (rapor eşleştirmesi için) ve Shopify'daki takip no güncellenir
    const gid = String(body.gid || ''); if (!shOrKbGid(gid)) return bad('Sipariş bulunamadı.');
    const n = String(body.number || '').toLocaleUpperCase('tr').replace(/[^A-Z0-9]/g, ''); if (n.length < 8 || (n.match(/\d/g) || []).length < 6) return bad('Takip numarası en az 8 karakter olmalı (Sürat eKargo\'daki "Kargo Takip No").');
    const now = iso(), row = await env.DB.prepare('SELECT ref FROM sr_ship WHERE gid=?1 ORDER BY at DESC LIMIT 1').bind(gid).first();
    if (row) await env.DB.prepare('UPDATE sr_ship SET tracking=?2, track_msg=?3, track_at=?4, fulfilled_at=COALESCE(fulfilled_at, ?4) WHERE ref=?1').bind(row.ref, n, 'Gönderilmiş sekmesinden elle girildi', now).run();
    else await env.DB.prepare(`INSERT INTO sr_ship(ref, gid, order_no, adet, desi, addr, lines, msg, at, mode, exported_at, tracking, track_msg, track_at, fulfilled_at) VALUES(?1,?2,?3,0,0,'{}','[]',?4,?5,'manual',?5,?6,?4,?5,?5) ON CONFLICT(ref) DO UPDATE SET tracking=excluded.tracking, track_msg=excluded.track_msg, track_at=excluded.track_at, fulfilled_at=COALESCE(sr_ship.fulfilled_at, excluded.fulfilled_at)`)
      .bind('EL' + gid.replace(/\D/g, ''), gid, String(body.name || '').slice(0, 40), 'Gönderilmiş sekmesinden elle girildi', now, n).run();
    let shop = 'ok'; const c = kbIsGid(gid) ? null : await shCreds(env);
    if (!c) {} /* Kristal Bardak: sadece Backstage */ else if (shConfigured(c)) { try { const r = await shFixTracking(env, c, gid, n); if (r && r.none) shop = 'none'; } catch (e) { shop = String(e.message || e).slice(0, 200); } } else shop = 'Shopify bağlı değil';
    return json({ ok: true, tracking: n, shop });
  }
  // ---------- Sürat Kargo ----------
  if (path === '/api/tycari/sync') { try { return json({ ok: true, r: await tySettleSync(env, 3) }); } catch (e) { await setSetting(env, 'ty_set_err', iso() + ' · ' + String(e.message || e).slice(0, 200)); return bad(String(e.message || e), 502); } }
  if (path === '/api/tycari/diag') { const sid = env.TRENDYOL_SELLER_ID, end = Date.now(), st = end - 14 * 86400000;
    const a = await ty(env, `finance/che/sellers/${sid}/settlements`, { transactionType: 'Sale', startDate: st, endDate: end, page: 0, size: 500, supplierId: sid }).catch(e => ({ err: String(e.message) }));
    const b = await ty(env, `finance/che/sellers/${sid}/otherfinancials`, { transactionType: 'PaymentOrder', startDate: st, endDate: end, page: 0, size: 500, supplierId: sid }).catch(e => ({ err: String(e.message) }));
    const { results: dd } = await env.DB.prepare(`SELECT tx_ms, due_ms, po FROM ty_set WHERE type='Sale' AND tx_ms IS NOT NULL AND due_ms IS NOT NULL`).all(); const gap = {}, wd = {}, WD = ['Paz', 'Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt'];
    for (const x of dd) { const g0 = Math.round((Date.parse(trDay(x.due_ms)) - Date.parse(trDay(x.tx_ms))) / 86400000); gap[g0] = (gap[g0] || 0) + 1; const w = WD[new Date(trDay(x.due_ms) + 'T12:00:00Z').getUTCDay()]; wd[w] = (wd[w] || 0) + 1; }
    const poDays = (await env.DB.prepare('SELECT day, amount FROM ty_po ORDER BY day DESC LIMIT 10').all()).results.map(x => x.day + ' ' + WD[new Date(x.day + 'T12:00:00Z').getUTCDay()] + ' ' + x.amount);
    const c = await env.DB.prepare('SELECT COUNT(*) n, COUNT(due_ms) due, MIN(tx_ms) a, MAX(tx_ms) b FROM ty_set').first(), d = await env.DB.prepare('SELECT COUNT(*) n, SUM(amount) t FROM ty_po').first(), e = await env.DB.prepare(`SELECT COUNT(*) n, COUNT(delivered) d FROM audit_pkg WHERE status='Delivered'`).first();
    const s0 = await getSettings(env, ['ty_settle_at', 'ty_settle_cur', 'ty_set_err', 'ty_po_err']);
    return json({ vadeFarki_gun: gap, vadeGunleri: wd, odemeGunleri: poDays, ozet: { satirlar: c.n, vadeli: c.due, ilk: c.a ? trDay(c.a) : null, son: c.b ? trDay(c.b) : null, odemeEmri: d.n, odemeToplam: r2(d.t || 0), teslimPaket: e.n, teslimTarihli: e.d, sonOkuma: s0.ty_settle_at || '', hata: s0.ty_set_err || '', odemeHata: s0.ty_po_err || '' }, satis: a.err || (a.content || []).slice(0, 2).map(x => ({ transactionDate: x.transactionDate && trDay(x.transactionDate), paymentDate: x.paymentDate && trDay(x.paymentDate), paymentPeriod: x.paymentPeriod, paymentOrderId: x.paymentOrderId, orderDate: x.orderDate && trDay(x.orderDate), sellerRevenue: x.sellerRevenue })), odeme: b.err || (b.content || []).slice(0, 3).map(x => ({ id: x.id, transactionDate: x.transactionDate && trDay(x.transactionDate), paymentDate: x.paymentDate && trDay(x.paymentDate), debt: x.debt, credit: x.credit, paymentOrderId: x.paymentOrderId, description: x.description })) }); }
  if (path === '/api/tycari/recon') {
    // Trendyol mutabakatı: her siparişin neti (satıcı hakedişi), teslim günü, kurala göre vade (teslim + 28 gün sonraki ilk salı/perşembe), Trendyol'un yazdığı vade ve hakediş ödemeleri
    const rs = (await reportStart(env)) || '2026-10-01', from = iso(dayStartTR(rs)), today = trToday();
    const EI = (await env.DB.prepare('SELECT * FROM ty_early_inv').all()).results;
    const [oR, sR, aR, pR] = await env.DB.batch([env.DB.prepare(`SELECT id, order_no, date, lines FROM orders WHERE channel='trendyol' AND date >= ?1 ORDER BY date DESC`).bind(from),
      env.DB.prepare(`SELECT order_no, type, tx_ms, due_ms, net, po, period FROM ty_set WHERE order_no IN (SELECT order_no FROM orders WHERE channel='trendyol' AND date >= ?1)`).bind(from),
      env.DB.prepare(`SELECT order_no, MIN(delivered) d, GROUP_CONCAT(DISTINCT status) st FROM audit_pkg WHERE order_no IN (SELECT order_no FROM orders WHERE channel='trendyol' AND date >= ?1) GROUP BY order_no`).bind(from),
      env.DB.prepare('SELECT day, SUM(amount) amount, COUNT(*) n FROM ty_po WHERE day >= ?1 GROUP BY day ORDER BY day').bind(rs)]);
    const S = new Map(); for (const x of sR.results) { const g = S.get(x.order_no) || { net: 0, sale: null, due: null, ret: 0, po: null }; g.net += x.net || 0; if (x.po) g.po = x.po; if (x.type === 'Sale') { if (x.tx_ms && (!g.sale || x.tx_ms < g.sale)) g.sale = x.tx_ms; if (x.due_ms && (!g.due || x.due_ms > g.due)) g.due = x.due_ms; if (x.period) g.period = x.period; } if (x.type === 'Return') g.ret += x.net || 0; S.set(x.order_no, g); }
    const A = new Map(aR.results.map(x => [x.order_no, x])), PO = new Map(pR.results.map(x => [x.day, x])), out = [];
    const poNear = (d) => { const t = Date.parse(d + 'T12:00:00Z'); for (let k = -3; k <= 3; k++) if (PO.has(new Date(t + k * 86400000).toISOString().slice(0, 10))) return true; return false; }; /* ödeme günü ±3 gün kayabilir (tatil vb.) */
    for (const r of oR.results) { let lines = []; try { lines = JSON.parse(r.lines || '[]'); } catch (e) {} if (!lines.some(l => l.status !== 'cancelled')) continue;
      const g = S.get(r.order_no), a = A.get(r.order_no), deliv = (a && a.d) || (g && g.sale ? trDay(g.sale) : null), rule = tyPayDay(deliv), tyDue = g && g.due ? trDay(g.due) : null, paidPo = !!(g && g.po && tyDue && tyDue < today), /* bugün yatacak ödeme, gün bitene kadar alacakta kalır */ day = paidPo ? tyDue : tyDue ? tyPayout(tyDue) : rule; // Trendyol'un ekstredeki vade tarihi → o haftanın ödeme günü (pazartesi/perşembe); ödendiyse ödendiği gün // ödendiyse Trendyol'un ödediği gün; değilse kural (teslim + 28 gün → ilk salı/perşembe) esas; Trendyol vadesi yalnızca bilgi
      const net = g ? r2(g.net) : null, st = !g ? (deliv ? 'nosale' : 'transit') : net <= 0.01 ? 'zero' : paidPo ? (tyDue && rule && tyDue < rule ? 'early' : 'paid') : day && day < today ? (poNear(day) ? 'paid' : 'late') : 'pending'; // ekstre satırında ödeme emri no varsa ödenmiştir
      out.push({ id: r.id, orderNo: r.order_no, date: r.date, deliv, rule, tyDue, day, period: g ? g.period || null : null, po: g ? g.po : null, net, ret: g ? r2(g.ret) : 0, diffDay: rule && tyDue && rule !== tyDue, pkgSt: a ? a.st : '', st }); }
    /* Net alacak: ödenmemiş her siparişte satış − komisyon − kargo − iade kargosu − hizmet bedeli − stopaj − ceza (gerçek varsa gerçek, yoksa tahmin; kâr hesabıyla aynı) */
    /* Bugün ayrılsam alacağım: parası yatmamış her sipariş (bugünkü ödeme dahil) için satış − komisyon − kargo − iade kargosu − hizmet bedeli − stopaj − ceza (gerçek varsa gerçek, yoksa tahmin; kâr hesabıyla aynı) */
    const NA = { all: 0, n: 0, rev: 0, comm: 0, cargo: 0, ret: 0, svc: 0, stop: 0, pen: 0, undel: 0, nUndel: 0 }; try { const open = out.filter(x => ['pending', 'late', 'transit', 'nosale'].includes(x.st));
      if (open.length) { const minD = Math.min(...open.map(x => Date.parse(x.date) || Date.now())), pr = await computeProfit(env, iso(minD - 1000), iso(Date.now() + 86400000), 'trendyol'), PM = new Map((pr.orders || []).map(o => [String(o.orderNo), o]));
        for (const x of open) { const o = PM.get(String(x.orderNo)); NA.n++;
          if (o) { NA.rev = r2(NA.rev + (o.revenue || 0)); NA.comm = r2(NA.comm + (o.commission || 0)); NA.cargo = r2(NA.cargo + (o.cargo || 0)); NA.ret = r2(NA.ret + (o.retCargo || 0)); NA.svc = r2(NA.svc + (o.service || 0)); NA.stop = r2(NA.stop + (o.stopaj || 0)); NA.pen = r2(NA.pen + (o.penalty || 0)); }
          const v = o ? r2((o.revenue || 0) - (o.commission || 0) - (o.cargo || 0) - (o.retCargo || 0) - (o.service || 0) - (o.stopaj || 0) - (o.penalty || 0)) : (x.net || 0); if (!o) NA.rev = r2(NA.rev + v); x.netAll = v; NA.all = r2(NA.all + v);
          if (x.st === 'transit' || x.st === 'nosale') { NA.undel = r2(NA.undel + v); NA.nUndel++; } } } } catch (e) { NA.err = String(e.message || e).slice(0, 120); }
    const sch = new Map(); for (const x of out) if (x.day && x.net > 0 && x.st !== 'transit') { const g = sch.get(x.day) || { day: x.day, net: 0, n: 0 }; g.net = r2(g.net + x.net); g.n++; sch.set(x.day, g); }
    const schedule = [...sch.values()].sort((a, b) => a.day < b.day ? -1 : 1).map(g => { const p = PO.get(g.day); return { ...g, efee: r2(EI.filter(e => e.matched && e.day === g.day).reduce((a, e) => a + (e.amount || 0), 0)), paid: p ? r2(p.amount) : null, diff: p ? r2(p.amount - g.net) : null, future: g.day >= today }; });
    for (const [d, p] of PO) if (!sch.has(d)) schedule.push({ day: d, net: 0, n: 0, efee: r2(EI.filter(e => e.matched && e.day === d).reduce((a, e) => a + (e.amount || 0), 0)), paid: r2(p.amount), diff: r2(p.amount), future: false, extra: true }); schedule.sort((a, b) => a.day < b.day ? -1 : 1);
    const sum = (f) => r2(out.filter(f).reduce((a, x) => a + (x.net || 0), 0)), cnt = (k) => out.filter(x => x.st === k || (k === 'paid' && x.st === 'early')).length;
    return json({ ok: true, netAlacak: NA, items: out, n: out.length, schedule, next: schedule.find(x => x.future && x.net > 0) || null,
      tot: { pending: sum(x => x.st === 'pending'), late: sum(x => x.st === 'late'), paidNet: sum(x => x.st === 'paid' || x.st === 'early'), earlyNet: sum(x => x.st === 'early'), poTotal: r2(pR.results.reduce((a, x) => a + (x.amount || 0), 0)), transit: cnt('transit') + cnt('nosale') },
      counts: { early: out.filter(x => x.st === 'early').length, pending: cnt('pending'), late: cnt('late'), paid: cnt('paid'), transit: cnt('transit'), nosale: cnt('nosale'), diffDay: out.filter(x => x.diffDay).length }, at: (await getSetting(env, 'ty_settle_at')) || '', early: { total: r2(EI.reduce((a, e) => a + (e.amount || 0), 0)), matched: r2(EI.filter(e => e.matched).reduce((a, e) => a + (e.amount || 0), 0)), n: EI.length, un: EI.filter(e => !e.matched).length } });
  }
  if (path === '/api/paytr/recon') {
    // PayTR mutabakatı: Shopify online siparişlerde beklenen tutar (ürün + 700 TL altı 100 TL kargo) ile PayTR'nin işlediği tutar, komisyonu, neti ve hesaba yattığı gün
    const rs = (await reportStart(env)) || '2026-10-01', from = iso(dayStartTR(rs));
    const [oR, tR, pR] = await env.DB.batch([env.DB.prepare(`SELECT o.id, o.order_no, o.date, o.lines, p.cod, p.subtotal, p.total, p.tx, p.gateway, p.delivered shd, s.teslim srd, b.delivered bkd FROM orders o LEFT JOIN sh_pay p ON p.no = replace(replace(o.order_no,'#',''),'KB','') LEFT JOIN sr_cost s ON s.no = replace(replace(o.order_no,'#',''),'KB','') LEFT JOIN bk_ship b ON b.no = replace(replace(o.order_no,'#',''),'KB','') WHERE o.channel='shopify' AND o.date >= ?1 AND ((p.no IS NOT NULL AND COALESCE(p.cod,0)=0) OR replace(replace(o.order_no,'#',''),'KB','') IN (SELECT no FROM pt_link WHERE kind='match')) ORDER BY o.date`).bind(from),
      env.DB.prepare(`SELECT * FROM paytr_tx WHERE tarih >= ?1 ORDER BY tarih`).bind(addDayStr(rs, -1)), env.DB.prepare('SELECT * FROM pt_payout WHERE day >= ?1 ORDER BY day DESC').bind(rs)]);
    const sales = tR.results.filter(x => x.tip === 'S'), refunds = tR.results.filter(x => x.tip === 'I'), used = new Set(), out = [], selfList = [];
    // Elle eşleme / yok sayma (turuncu kutudaki düğmeler)
    const lkR = (await env.DB.prepare('SELECT k, no, kind FROM pt_link').all()).results, selfNo = new Set(lkR.filter(x => x.kind === 'self').map(x => x.no)), linkNo = new Map(lkR.filter(x => x.kind === 'match').map(x => [x.no, x.k])), linkedK = new Set(lkR.map(x => x.k)), ignK = new Set(lkR.filter(x => x.kind === 'ignore').map(x => x.k));
    for (const r of oR.results) { let lines = []; try { lines = JSON.parse(r.lines || '[]'); } catch (e) {} const act = lines.filter(l => l.status !== 'cancelled'); if (!act.length) continue;
      if (selfNo.has(String(r.order_no || '').replace(/\D/g, ''))) { selfList.push({ id: r.id, orderNo: r.order_no, date: r.date, exp: r2(r2(r.subtotal !== null ? r.subtotal : act.reduce((a, l) => a + ((l.fin && l.fin.revenue) || 0), 0)) + ((r.subtotal || 0) > 0 && (r.subtotal || 0) < SH_FREE_SHIP ? SH_SHIP_FEE : 0)) }); continue; } // PayTR dışı tahsil (ödemeyi ben aldım)
      const sub = r2(r.subtotal !== null ? r.subtotal : act.reduce((a, l) => a + ((l.fin && l.fin.revenue) || 0), 0)), exp = r2(sub + (sub > 0 && sub < SH_FREE_SHIP ? SH_SHIP_FEE : 0)), day = trDay(Date.parse(r.date)), ids = String(r.tx || '').split(' ').filter(Boolean);
      const ono = String(r.order_no || '').replace(/\D/g, ''), man = linkNo.has(ono), free = x => !used.has(x.k) && !linkedK.has(x.k);
      let m = man ? sales.find(x => x.k === linkNo.get(ono)) || null : null;
      if (!m && !man && ids.length) m = sales.find(x => free(x) && x.siparis_no && ids.some(t => t === x.siparis_no || t.includes(x.siparis_no)));
      if (!m && !man) m = sales.find(x => free(x) && Math.abs((x.tutar || 0) - exp) < 0.06 && x.tarih === day) || sales.find(x => free(x) && Math.abs((x.tutar || 0) - exp) < 0.06 && Math.abs(Date.parse(x.tarih) - Date.parse(day)) <= 86400000);
      if (!m && !man) { const c = sales.filter(x => free(x) && x.tarih === day && Math.abs((x.tutar || 0) - exp) <= exp * 0.15).sort((a, b) => Math.abs(a.tutar - exp) - Math.abs(b.tutar - exp)); if (c.length) m = c[0]; } // aynı gün en yakın tutar: fark olarak gösterilir
      if (m) used.add(m.k);
      const lag = m && m.paid_day ? Math.round((Date.parse(m.paid_day) - Date.parse(m.tarih)) / 86400000) : null;
      const deliv = dlvDay(r.srd) || r.bkd || r.shd || null, dlag = m && m.paid_day && deliv ? Math.round((Date.parse(m.paid_day) - Date.parse(deliv)) / 86400000) : null; // PayTR ödemeyi teslimata göre yapar
      out.push({ id: r.id, orderNo: r.order_no, date: r.date, exp, pt: m ? r2(m.tutar) : null, kes: m ? r2(m.kesinti || 0) : null, oran: m ? m.oran : null, net: m ? r2(m.net || 0) : null, paid: m ? m.paid_day || null : null, lag, deliv, dlag, due: ptDueFromOrder(day), pdiff: m && m.paid_day ? Math.round((Date.parse(m.paid_day) - Date.parse(ptDueFromOrder(day))) / 86400000) : null, diff: m ? r2(m.tutar - exp) : null, st: !m ? 'nodata' : Math.abs(m.tutar - exp) < 1 ? 'ok' : 'diff', manual: man, k: m ? m.k : (man ? linkNo.get(ono) : null) }); }
    const ignored = sales.filter(x => ignK.has(x.k)).map(x => ({ k: x.k, siparis_no: x.siparis_no, tutar: x.tutar, tarih: x.tarih }));
    const orphan = sales.filter(x => !used.has(x.k) && !linkedK.has(x.k)).map(x => ({ k: x.k, siparis_no: x.siparis_no, tutar: x.tutar, tarih: x.tarih, paid: x.paid_day, odeme: x.odeme_tipi || '' }));
    // Eşleşmeyen her PayTR işlemi için aday Shopify siparişleri (±1 gün, tutar ±%15): neden eşleşmediği yazılır
    if (orphan.length) { const { results: cand } = await env.DB.prepare(`SELECT o.id, o.order_no, o.date, o.lines, p.cod, p.card, p.subtotal, p.total, p.gateway FROM orders o LEFT JOIN sh_pay p ON p.no = replace(replace(o.order_no,'#',''),'KB','') WHERE o.channel='shopify' AND o.date >= ?1`).bind(iso(dayStartTR(addDayStr(rs, -2)))).all();
      for (const x of orphan.slice(0, 50)) { const t0 = Date.parse(x.tarih + 'T12:00:00+03:00');
        x.cands = cand.filter(c => Math.abs(Date.parse(c.date) - t0) <= 36 * 3600000).map(c => { let lines = []; try { lines = JSON.parse(c.lines || '[]'); } catch (e) {} const act = lines.filter(l => l.status !== 'cancelled'), tot = c.total !== null && c.total !== undefined ? r2(c.total) : null;
          const sub = r2(c.subtotal !== null && c.subtotal !== undefined ? c.subtotal : lines.reduce((a, l) => a + ((l.fin && l.fin.revenue) || 0), 0)), exp = r2(sub + (sub > 0 && sub < SH_FREE_SHIP ? SH_SHIP_FEE : 0));
          const amt = tot !== null ? tot : exp; if (Math.abs(amt - x.tutar) > x.tutar * 0.15 + 1) return null;
          const why = !act.length ? 'Shopify\'da iptal / tamamen iade edilmiş' : c.cod ? `Shopify'da kapıda ödeme görünüyor (${c.gateway || ''})` : c.total === null || c.total === undefined ? 'Shopify ödeme bilgisi henüz okunmamış' : Date.parse(c.date) < Date.parse(from) ? 'rapor başlangıcından (1 Ekim) önce verilmiş' : Math.abs(amt - x.tutar) >= 1 ? `tutar farklı (Shopify ${amt} TL)` : 'başka bir PayTR işlemiyle eşleşmiş olabilir';
          return { id: c.id, orderNo: c.order_no, date: c.date, amt, why }; }).filter(Boolean).slice(0, 4); } }
    const st3 = (k) => { const a = out.filter(x => x[k] !== null && x[k] !== undefined).map(x => x[k]).sort((p, q) => p - q); return a.length ? { min: a[0], max: a[a.length - 1], med: a[Math.floor(a.length / 2)], avg: r2(a.reduce((p, q) => p + q, 0) / a.length), n: a.length } : null; };
    const lags = out.filter(x => x.lag !== null).map(x => x.lag).sort((a, b) => a - b), mm = (k, f = () => true) => r2(out.filter(x => x.st !== 'nodata' && f(x)).reduce((a, x) => a + (x[k] || 0), 0));
    const today = trToday(), dueM = new Map(); for (const x of out) if (x.st !== 'nodata' && !x.paid && x.due) { const g = dueM.get(x.due) || { day: x.due, net: 0, n: 0 }; g.net = r2(g.net + (x.net || 0)); g.n++; dueM.set(x.due, g); }
    const dueList = [...dueM.values()].sort((a, b) => a.day < b.day ? -1 : 1).map(g => ({ ...g, late: g.day < today }));
    const pc = out.filter(x => x.pdiff !== null && x.pdiff !== undefined), payChk = { n: pc.length, ontime: pc.filter(x => x.pdiff === 0).length, late: pc.filter(x => x.pdiff > 0).length, early: pc.filter(x => x.pdiff < 0).length };
    const pend = mm('net', x => !x.paid), paidTot = r2(pR.results.reduce((a, x) => a + (x.net || 0), 0));
    return json({ ok: true, payChk, ignored, self: selfList.reverse(), items: out.reverse(), n: out.length, matched: out.filter(x => x.st !== 'nodata').length, ok_n: out.filter(x => x.st === 'ok').length, diff_n: out.filter(x => x.st === 'diff').length,
      tot: { exp: mm('exp'), pt: mm('pt'), kes: mm('kes'), net: mm('net'), pend, paid: paidTot, refunds: r2(refunds.reduce((a, x) => a + (x.tutar || 0), 0)) },
      lag: lags.length ? { min: lags[0], max: lags[lags.length - 1], med: lags[Math.floor(lags.length / 2)], n: lags.length } : null, lagD: st3('dlag'), dueList, noDue: out.filter(x => x.st !== 'nodata' && !x.paid && !x.due).length, delivN: out.filter(x => x.deliv).length, payouts: pR.results.slice(0, 60), orphan: orphan.slice(0, 50), orphanN: orphan.length });
  }
  if (path === '/api/paytr/self') { // "Ödemeyi ben aldım": sipariş PayTR dışı tahsil edildi (mutabakattan çıkar, kârda PayTR komisyonu düşülmez) / geri al
    const no = String(body.no || '').replace(/\D/g, ''); if (!no) return bad('Sipariş yok.');
    if (body.on === false) await env.DB.prepare(`DELETE FROM pt_link WHERE k=?1`).bind('self:' + no).run();
    else await env.DB.prepare(`INSERT INTO pt_link(k, no, kind, at) VALUES(?1,?2,'self',?3) ON CONFLICT(k) DO UPDATE SET kind='self', at=excluded.at`).bind('self:' + no, no, iso()).run();
    await env.DB.batch([env.DB.prepare('DELETE FROM daily_stats WHERE day >= ?1').bind('2026-10-01'), setStmt(env, 'home_cache', ''), REV(env)]);
    return json({ ok: true });
  }
  if (path === '/api/paytr/link') { // PayTR işlemini elle bir Shopify siparişine bağla / yok say / geri al
    const k = String(body.k || ''), kind = body.kind === 'ignore' ? 'ignore' : body.kind === 'remove' ? 'remove' : 'match';
    const tx = await env.DB.prepare('SELECT k, tarih FROM paytr_tx WHERE k=?1').bind(k).first(); if (!tx) return bad('PayTR işlemi bulunamadı.');
    if (kind === 'remove') await env.DB.prepare('DELETE FROM pt_link WHERE k=?1').bind(k).run();
    else { let no = ''; if (kind === 'match') { no = String(body.no || '').replace(/\D/g, ''); if (!no) return bad('Sipariş numarasını yaz.');
        const o = await env.DB.prepare(`SELECT 1 FROM orders WHERE channel='shopify' AND replace(replace(order_no,'#',''),'KB','')=?1`).bind(no).first(); if (!o) return bad(`#${no} numaralı Shopify siparişi bulunamadı.`);
        await env.DB.prepare(`DELETE FROM pt_link WHERE no=?1 AND kind='match' AND k<>?2`).bind(no, k).run(); }
      await env.DB.prepare('INSERT INTO pt_link(k, no, kind, at) VALUES(?1,?2,?3,?4) ON CONFLICT(k) DO UPDATE SET no=excluded.no, kind=excluded.kind, at=excluded.at').bind(k, no, kind, iso()).run(); }
    await env.DB.batch([env.DB.prepare('DELETE FROM daily_stats WHERE day >= ?1').bind(addDayStr(String(tx.tarih || '').slice(0, 10) || trToday(), -3)), setStmt(env, 'home_cache', ''), REV(env)]);
    return json({ ok: true });
  }
  if (path === '/api/paytr/rawdiag') { const cr = await ptCreds(env); const d = trToday(); const a = await ptPost(cr, 'https://www.paytr.com/rapor/odeme-dokumu/', { start_date: addDayStr(d, -14), end_date: d }, cr.id + addDayStr(d, -14) + d + cr.salt).catch(e => ({ err: String(e.message) }));
    const p1 = a.list && a.list[0]; const day = p1 ? ptDay(String(p1.date_paid || '')) : addDayStr(d, -1); const b = await ptPost(cr, 'https://www.paytr.com/rapor/odeme-detayi/', { date: day }, cr.id + day + cr.salt).catch(e => ({ err: String(e.message) }));
    const mask = (o) => JSON.parse(JSON.stringify(o || null, (k, v) => /iban|name|kart|pan/i.test(k) ? '•' : v)); const oids = (b.list || []).flat(4).map(ptOid).filter(Boolean), hit = oids.length ? (await env.DB.prepare(`SELECT COUNT(*) n FROM paytr_tx WHERE siparis_no IN (${oids.slice(0, 90).map(() => '?').join(',')})`).bind(...oids.slice(0, 90)).first()).n : 0;
    const pd = await env.DB.prepare(`SELECT COUNT(*) n, SUM(detailed) d FROM pt_payout`).first(), lk = await env.DB.prepare(`SELECT COUNT(*) n FROM paytr_tx WHERE paid_day IS NOT NULL`).first();
    return json({ ozet: { detayGunu: day, detaySatir: (b.list || []).flat(4).length, siparisNoBulunan: oids.length, bizdeEslesen: hit, odemeGunu: pd.n, detayiOkunanGun: pd.d || 0, yattiIsaretli: lk.n }, detay: b.err || mask(b.list && b.list.slice(0, 2)), detayKeys: b.raw ? Object.keys(b.raw) : [], dokum: a.err || mask(a.raw && a.raw.paid_list ? a.raw.paid_list.slice(0, 2) : a.raw) }); }
  if (path === '/api/paytr/status') {
    const cr = await ptCreds(env), s0 = await getSettings(env, ['pt_sync_at', 'pt_err']);
    const c = await env.DB.prepare(`SELECT COUNT(*) n, SUM(tip='S') sales, SUM(tip='I') refunds, SUM(CASE WHEN tip='S' THEN kesinti END) kes, AVG(CASE WHEN tip='S' AND oran>0 THEN oran END) oran, MIN(tarih) a, MAX(tarih) b FROM paytr_tx`).first();
    const smp = (await env.DB.prepare(`SELECT siparis_no, tutar, tarih FROM paytr_tx WHERE tip='S' ORDER BY tarih DESC LIMIT 3`).all()).results;
    return json({ connected: !!(cr.id && cr.key && cr.salt), id: cr.id ? cr.id.slice(0, 2) + '•••' + cr.id.slice(-2) : '', syncAt: s0.pt_sync_at || '', err: s0.pt_err || '', ...c, sample: smp });
  }
  if (path === '/api/paytr/connect') {
    const cr = { id: String(body.id || '').trim(), key: String(body.key || '').trim(), salt: String(body.salt || '').trim() };
    if (!cr.id || !cr.key || !cr.salt) return bad('Mağaza no, Mağaza Parola (merchant_key) ve Mağaza Gizli Anahtar (merchant_salt) üçü de gerekli.');
    try { await ptList(env, cr, Date.now() - 2 * 86400000, Date.now()); } catch (e) { return bad('PayTR bağlantısı kurulamadı: ' + e.message); }
    await env.DB.batch([setStmt(env, 'pt_id', cr.id), setStmt(env, 'pt_key', cr.key), setStmt(env, 'pt_salt', cr.salt), setStmt(env, 'pt_cursor', '')]);
    try { const r = await ptSync(env, 8); return json({ ok: true, r }); } catch (e) { return json({ ok: true, err: String(e.message || e) }); }
  }
  if (path === '/api/paytr/sync') { try { return json({ ok: true, r: await ptSync(env, 10) }); } catch (e) { await setSetting(env, 'pt_err', iso() + ' · ' + String(e.message || e).slice(0, 200)); return bad(String(e.message || e), 502); } }
  if (path === '/api/paytr/disconnect') { await env.DB.batch([setStmt(env, 'pt_id', ''), setStmt(env, 'pt_key', ''), setStmt(env, 'pt_salt', '')]); return json({ ok: true }); }
  if (path === '/api/bk/status') {
    const s0 = await getSettings(env, ['bk_token', 'bk_sync_at', 'bk_sync_msg']), c = await env.DB.prepare('SELECT COUNT(*) n, SUM(fee IS NOT NULL) f, SUM(cod) c, SUM(cod=1 AND cod_fee IS NULL) cp, MIN(created) a, MAX(created) b FROM bk_ship').first();
    const mt = await env.DB.prepare(`SELECT COUNT(*) n FROM bk_ship b WHERE EXISTS(SELECT 1 FROM orders o WHERE o.channel='shopify' AND replace(replace(o.order_no,'#',''),'KB','')=b.no)`).first();
    const smp = (await env.DB.prepare('SELECT no FROM bk_ship ORDER BY created DESC LIMIT 4').all()).results.map(x => x.no), so = (await env.DB.prepare(`SELECT order_no FROM orders WHERE channel='shopify' AND date < ?1 ORDER BY date DESC LIMIT 4`).bind('2026-10-17T07:00:00Z').all()).results.map(x => x.order_no);
    return json({ matched: mt ? mt.n : 0, sampleBk: smp, sampleSh: so, connected: !!(env.BASIT_KARGO_TOKEN || s0.bk_token), syncAt: s0.bk_sync_at || '', msg: s0.bk_sync_msg || '', n: c.n || 0, withFee: c.f || 0, cod: c.c || 0, codPending: c.cp || 0, from: c.a || '', to: c.b || '', cutoff: BK_CUTOFF });
  }
  if (path === '/api/bk/connect') {
    const t = String(body.token || '').trim(); if (t.length < 10) return bad('API anahtarını (token) yapıştır.');
    try { await bkCall({ ...env, BASIT_KARGO_TOKEN: t }, 'POST', '/v2/order/filter', { page: 0, size: 1 }); } catch (e) { return bad('Basit Kargo bağlantısı kurulamadı: ' + e.message); }
    await setSetting(env, 'bk_token', t); return json({ ok: true });
  }
  if (path === '/api/bk/disconnect') { await setSetting(env, 'bk_token', ''); return json({ ok: true }); }
  if (path === '/api/bk/sync') {
    try { const r = await bkSync(env); return json({ ok: true, ...r }); } catch (e) { await setSetting(env, 'bk_sync_msg', iso() + ' · ' + String(e.message || e).slice(0, 200)); return bad('Basit Kargo: ' + e.message, 502); }
  }
  if (path === '/api/bk/order') {
    // Teşhis: bir Shopify siparişinin Basit Kargo'daki bütün gönderileri ve ücret dökümü (kişisel bilgi yok)
    const no = String(body.no || '').replace(/\D/g, ''); if (!no) return bad('Sipariş no yaz.');
    const L = await bkCall(env, 'POST', '/v2/order/filter', { keyword: no, page: 0, size: 20 });
    const arr = (Array.isArray(L.list) ? L.list : []).filter(o => String(o.orderNumber || '').replace(/\D/g, '') === no);
    const row = await env.DB.prepare('SELECT * FROM bk_ship WHERE no=?1').bind(no).first();
    return json({ ok: true, saved: row, shipments: arr.map(o => ({ id: o.id, type: o.type, status: o.status, created: o.createdTime, handler: o.shipmentInfo && o.shipmentInfo.handler && o.shipmentInfo.handler.name, priceInfo: o.priceInfo, codInfo: o.codInfo ? { ...o.codInfo, amount: o.codInfo.amount } : null, orderTotal: o.orderTotal, desi: o.content && o.content.totalDesiKg })) });
  }
  if (path === '/api/bk/sample') {
    // Teşhis: alan adlarını görmek için ilk 2 gönderinin kişisel bilgileri çıkarılmış yapısı
    const L = await bkCall(env, 'POST', '/v2/order/filter', { page: 0, size: 2, endDate: bkTime(BK_CUTOFF_MS) });
    const strip = (o, d = 0) => { if (Array.isArray(o)) return o.slice(0, 2).map(x => strip(x, d + 1)); if (!o || typeof o !== 'object') return o; const out = {}; for (const [k, v] of Object.entries(o)) out[k] = /name|phone|address|mail|city|town|district|street|surname|note|tckn|identity/i.test(k) && typeof v !== 'object' ? '•' : d > 4 ? '…' : strip(v, d + 1); return out; };
    return json({ ok: true, sample: strip(L.list) });
  }
  if (path === '/api/surat/status') {
    const c = await srCreds(env), s = await getSettings(env, ['sr_err', 'sr_ok']);
    const tk = await getSettings(env, ['sr_track_err', 'sr_mode']);
    const mask = (x) => x ? x.slice(0, 2) + '•••' + x.slice(-2) : '';
    const c2 = await srCreds(env, 'cod');
    // takip hatası: son başarılı gönderiden eskiyse gösterilmez; Cloudflare engeli kısa Türkçe metinle
    let trackErr = tk.sr_track_err || ''; const tAt = Date.parse(trackErr.slice(0, 24)) || 0;
    if (trackErr && s.sr_ok && Date.parse(s.sr_ok) > tAt) trackErr = '';
    if (/403|cloudflare|attention/i.test(trackErr)) trackErr = trackErr.slice(0, 27) + `Sürat'ın sitesi takip sorgusunu geçici olarak engelledi (Cloudflare). ${Math.max(1, Math.round((tAt + 20 * 60000 - Date.now()) / 60000))} dk sonra yeniden denenir; barkod oluşturmayı etkilemez.`;
    return json({ connected: !!((c.user || c.cari) && c.pass), cari: mask(c.cari), user: mask(c.user), web: !!c.web, cod: c2.acct === 'cod' ? { cari: mask(c2.cari), user: mask(c2.user), web: !!c2.web } : null, mode: tk.sr_mode === 'api' ? 'api' : 'excel', desi: c.desi, err: s.sr_err || '', trackErr, ok: s.sr_ok || '' });
  }
  if (path === '/api/surat/connect2') {
    // Kapıda ödeme carisi (ikinci Sürat hesabı); boş gönderilirse kaldırılır
    if (body.remove) { await env.DB.batch(['sr2_cari', 'sr2_user', 'sr2_pass', 'sr2_web'].map(k => setStmt(env, k, ''))); return json({ ok: true }); }
    // Sadece web servis (sorgulama) şifresi değişir; kullanıcı adı ve gönderim şifresi olduğu gibi kalır
    if (body.webOnly) { const w = String(body.web || '').trim(); if (!w) return bad('Şifre boş olamaz.'); if (!(await getSetting(env, 'sr2_user'))) return bad('Önce kapıda ödeme carisi bağlanmalı.'); await setSetting(env, 'sr2_web', w); return json({ ok: true }); }
    const user = String(body.user || '').trim(), cari = String(body.cari || '').trim() || user, pass = String(body.pass || '').trim();
    if (!user || !pass) return bad('Kullanıcı adı ve şifre gerekli.');
    await env.DB.batch([setStmt(env, 'sr2_cari', cari), setStmt(env, 'sr2_user', user), setStmt(env, 'sr2_pass', pass), setStmt(env, 'sr2_web', String(body.web || '').trim())]);
    return json({ ok: true });
  }
  if (path === '/api/surat/connect') {
    const user = String(body.user || '').trim(), cari = String(body.cari || '').trim() || user, pass = String(body.pass || '').trim(), desi = Math.max(0.5, Math.min(300, Number(String(body.desi || '2').replace(',', '.')) || 2));
    if (!user || !pass) return bad('Kullanıcı adı ve şifre gerekli.');
    try { await srSchema(env, true); } catch (e) { if (!(e.cf || /403|cloudflare/i.test(String(e.message)))) return bad(String(e.message || e)); } /* eski adres engelliyse yine kaydedilir: yeni servis kullanılır */
    await env.DB.batch([setStmt(env, 'sr_cari', cari), setStmt(env, 'sr_user', user), setStmt(env, 'sr_pass', pass), setStmt(env, 'sr_web', String(body.web || '').trim()), setStmt(env, 'sr_desi', String(desi)), setStmt(env, 'sr_err', '')]);
    return json({ ok: true });
  }
  if (path === '/api/surat/settings') { const desi = Math.max(0.5, Math.min(300, Number(String(body.desi || '2').replace(',', '.')) || 2)); await env.DB.batch([setStmt(env, 'sr_desi', String(desi)), ...(body.web !== undefined ? [setStmt(env, 'sr_web', String(body.web || '').trim())] : [])]); return json({ ok: true }); }
  if (path === '/api/srret/upload') { // Sürat iade listesi (Gönderilen Kargo raporu): Sürat'ın iade dediği gönderiler siparişte 'teslim edilemedi' olur (kâr); stoğa dokunmaz
    const rows = (Array.isArray(body.rows) ? body.rows : []).slice(0, 3000).filter(r => r && typeof r === 'object'), g = (r, k) => String(r[k] ?? '').trim(), num = (t) => { const n = Number(String(t).replace(',', '.')); return Number.isFinite(n) ? n : 0; };
    const dt = (t) => { t = String(t || '').trim(); if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 16).replace('T', ' '); const m = /^(\d{2})\.(\d{2})\.(\d{4})(?:\s+(\d{2}:\d{2}))?/.exec(t); return m ? `${m[3]}-${m[2]}-${m[1]}${m[4] ? ' ' + m[4] : ''}` : ''; };
    const R = []; let total = 0;
    for (const r of rows) { const takip = g(r, 'takipno').replace(/\D/g, ''); if (!takip) continue; total++;
      const us = /lilya/i.test(g(r, 'alici')), iade = /^(evet|e|1|true)$/i.test(g(r, 'iadedurum')), ua = /^(üa|ua)$/i.test(g(r, 'odemesekli').replace(/\s/g, ''));
      if (!(iade || (us && !ua))) continue; /* alıcı ödemeli (ÜA) gönderi müşterinin kendi yolladığı iadedir, teslim edilmiş siparişe aittir */
      R.push({ takip, web: g(r, 'websipariskodu'), gonderen: us ? g(r, 'gonderen') : g(r, 'alici'), il: us ? g(r, 'cikisil') : g(r, 'varisil'), fatura: dt(g(r, 'faturatarihi')), teslim: dt(g(r, 'teslimtarihi')), durum: g(r, 'teslimatdurum') || 'İade', fee: num(g(r, 'tutar')), desi: num(g(r, 'toplamdesi')), cod: num(g(r, 'kapidantahsilattutari')) }); }
    if (!total) return bad('Dosyada "TakipNo" sütunu bulunamadı. Sürat eKargo → Gönderilen Kargo raporunu yükle.');
    const prev = new Map((R.length ? await selectIn(env, 'SELECT takip, no, how FROM sr_ret', 'takip', R.map(x => x.takip)) : []).map(x => [x.takip, x]));
    const { results: S } = await env.DB.prepare(`SELECT gid, order_no, addr, at FROM sr_ship WHERE at > '2026-10-10'`).all(), byNo = new Set(), cand = [];
    for (const x of S) { let a = {}; try { a = JSON.parse(x.addr || '{}'); } catch (e) {} const no = String(x.order_no || '').replace(/\D/g, ''); byNo.add(no); cand.push({ no, n: srToks(a.name), il: srNorm(a.il), t: Date.parse(x.at) || 0 }); }
    const out = { n: R.length, web: 0, auto: 0, manual: 0, un: [] }, st = [];
    for (const x of R) { let no = '', how = ''; const p = prev.get(x.takip);
      if (p && p.how === 'manual' && p.no) { no = p.no; how = 'manual'; }
      const w = String(x.web || '').replace(/\D/g, ''); if (!no && w && byNo.has(w)) { no = w; how = 'web'; }
      if (!no) { const nm = srToks(x.gonderen), il = srNorm(x.il), ft = Date.parse((x.fatura || '').replace(' ', 'T') + ':00+03:00') || 0, D = 86400000;
        const c = [...new Map(cand.filter(y => nm && y.n === nm && (!il || !y.il || y.il === il) && y.t >= ft - 6 * D && y.t <= ft + D).map(y => [y.no, y])).values()]; if (c.length === 1) { no = c[0].no; how = 'auto'; } }
      st.push(env.DB.prepare(`INSERT INTO sr_ret(takip, web, gonderen, il, fatura, teslim, durum, fee, desi, cod, no, how, at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13) ON CONFLICT(takip) DO UPDATE SET web=excluded.web, gonderen=excluded.gonderen, il=excluded.il, fatura=excluded.fatura, teslim=excluded.teslim, durum=excluded.durum, fee=excluded.fee, desi=excluded.desi, cod=excluded.cod, no=excluded.no, how=excluded.how, at=excluded.at`)
        .bind(x.takip, x.web, x.gonderen, x.il, x.fatura, x.teslim, x.durum, x.fee, x.desi, x.cod, no || null, how, iso()));
      if (no) out[how]++; else out.un.push(x); }
    if (st.length) { st.push(REV(env)); for (let i = 0; i < st.length; i += 80) await env.DB.batch(st.slice(i, i + 80)); }
    /* Kural: iade kârı ve stoğu sadece depoya ulaşınca etkiler. Depoya ulaşmış olanın kâr işareti yerinde kalır; ulaşmamışınki (önceki yüklemeden kalan) kaldırılır */
    { const inSet = new Set((R.length ? await selectIn(env, 'SELECT takip FROM sr_ret_in', 'takip', R.map(x => x.takip)) : []).map(x => x.takip)), fix = [];
      for (const x of R) { const rr = await env.DB.prepare('SELECT * FROM sr_ret WHERE takip=?1').bind(x.takip).first(); if (!rr || !rr.no) continue; fix.push(inSet.has(x.takip) ? srRetMark(env, rr.no, rr) : srRetUnmark(env, rr.no)); }
      if (fix.length) { fix.push(...srStatsReset(env), REV(env)); for (let i = 0; i < fix.length; i += 80) await env.DB.batch(fix.slice(i, i + 80)); } }
    /* bugüne kadar depoya ulaşmış iadeler bir kez stoğa ve kâra işlenir (kabul sayıldı) */
    out.stock = 0; out.stockSkip = 0; const inDone = new Set((R.length ? await selectIn(env, 'SELECT takip FROM sr_ret_in', 'takip', R.map(x => x.takip)) : []).map(x => x.takip));
    for (const x of R) { if (inDone.has(x.takip) || !x.teslim || x.teslim.slice(0, 10) > SR_RET_AUTO_UNTIL) continue; const rr = await env.DB.prepare('SELECT no FROM sr_ret WHERE takip=?1').bind(x.takip).first(); if (!rr || !rr.no) continue;
      const res = await srRetStock(env, x.takip, true, true); if (res.ok) { if (res.lines.length) out.stock++; else out.stockSkip++; } }
    return json({ ok: true, total, ...out });
  }
  if (path === '/api/srret/link') { // eşleşmeyen Sürat iadesini siparişe elle bağla
    const takip = String(body.takip || '').replace(/\D/g, ''), no = String(body.no || '').replace(/\D/g, ''); if (!takip || !no) return bad('Takip no ve sipariş no gerekli.');
    const x = await env.DB.prepare('SELECT * FROM sr_ret WHERE takip=?1').bind(takip).first(); if (!x) return bad('Bu iade listede yok; önce dosyayı yükle.');
    const o = await env.DB.prepare(`SELECT 1 FROM orders WHERE channel IN ('shopify','kristal') AND replace(replace(order_no,'#',''),'KB','')=?1`).bind(no).first(); if (!o) return bad(`#${no} Shopify siparişlerinde bulunamadı.`);
    await env.DB.batch([env.DB.prepare(`UPDATE sr_ret SET no=?2, how='manual' WHERE takip=?1`).bind(takip, no), REV(env)]);
    let stock = null; if (x.teslim && x.teslim.slice(0, 10) <= SR_RET_AUTO_UNTIL && !(await env.DB.prepare('SELECT 1 FROM sr_ret_in WHERE takip=?1').bind(takip).first())) stock = await srRetStock(env, takip, true, true);
    return json({ ok: true, stock });
  }
  if (path === '/api/srret/list') { try { await srRetFromOut(env); } catch (e) {} let sug = new Map(); try { sug = await srRetSuggest(env); } catch (e) {} const gs = await getSettings(env, ['gkd_cursor', 'gkd_last', 'gkd_err']); let gl = null; try { gl = gs.gkd_last ? JSON.parse(gs.gkd_last) : null; } catch (e) {} const gkd = { cursor: gs.gkd_cursor || '2026-10-17', done: (gs.gkd_cursor || '2026-10-17') > trToday(), last: gl, err: gs.gkd_err || '' }; const { results } = await env.DB.prepare('SELECT r.*, i.at in_at, i.lines in_lines, i.auto in_auto FROM sr_ret r LEFT JOIN sr_ret_in i ON i.takip = r.takip ORDER BY COALESCE(r.teslim, r.fatura) DESC').all(); return json({ ok: true, rows: results.map(x => { let L = []; try { L = JSON.parse(x.in_lines || '[]'); } catch (e) {} return { ...x, in_lines: L, sug: sug.get(x.takip) || null }; }), gkd }); }
  if (path === '/api/srret/live') { const x = await env.DB.prepare('SELECT * FROM sr_ret WHERE takip=?1').bind(String(body.takip || '').replace(/\D/g, '')).first(); if (!x) return bad('İade bulunamadı.'); let r; try { r = await srRetLive(env, x); } catch (e) { r = { err: String(e.message || e).slice(0, 200) }; } return json({ ok: true, ...r }); }
  if (path === '/api/srret/find') { // iade teslim al: okutulan barkoddan siparişi bul (LH sipariş kodu ya da Sürat takip / barkod no)
    const raw = String(body.code || '').trim(); if (!raw) return bad('Barkod okunamadı.'); let no = '', how = '';
    const m = /(?:LH|KB)\s*0*(\d{2,7})/i.exec(raw); if (m) { no = m[1]; how = 'kod'; } // LH… Shopify, KB… Kristal Bardak
    const dg = raw.replace(/\D/g, ''), dz = dg.replace(/^0+/, '');
    if (!no && dz.length >= 8) { for (const q of [`SELECT no FROM sr_ret WHERE ltrim(takip,'0')=?1 AND no IS NOT NULL`, `SELECT replace(replace(order_no,'#',''),'KB','') no FROM sr_ship WHERE ltrim(COALESCE(tracking,''),'0')=?1`, `SELECT no FROM sr_cost WHERE ltrim(COALESCE(tracking,''),'0')=?1`]) { const r = await env.DB.prepare(q + ' LIMIT 1').bind(dz).first().catch(() => null); if (r && r.no) { no = String(r.no).replace(/\D/g, ''); how = 'takip'; break; } } }
    /* Trendyol iadesi: iade kargo kodu (PTT Ref. No / TEX 733…), kargo linkinde geçen kod, Trendyol sipariş no ya da müşteri adı */
    if (!no) { const words = raw.replace(/[0-9]/g, ' ').trim(); let R = [];
      if (dz.length >= 8) R = (await env.DB.prepare(`SELECT * FROM returns WHERE channel='trendyol' AND (ltrim(COALESCE(cargo_no,''),'0')=?1 OR order_no=?2 OR (COALESCE(cargo_link,'') <> '' AND cargo_link LIKE ?3)) ORDER BY created_at DESC LIMIT 40`).bind(dz, dg, '%' + dz + '%').all()).results;
      if (!R.length && /^R0*\d{6,}$/i.test(raw.replace(/\s/g, ''))) return json({ ok: true, found: false, code: raw, msg: 'Bu Trendyol Express\'in kendi barkodu. Etiketteki 733… ile başlayan numarayı ya da sipariş numarasını elle gir.' });
      if (!R.length && words.length >= 4 && !dz) { const tk = srToks(words); if (tk) { const C = (await env.DB.prepare(`SELECT * FROM returns WHERE channel='trendyol' AND COALESCE(customer,'') <> '' AND created_at > ?1 ORDER BY created_at DESC`).bind(iso(Date.now() - 60 * 86400000)).all()).results; R = C.filter(x => srToks(x.customer) === tk); } }
      if (R.length) { const ord = R[0].order_no, cid = R[0].claim_id; R = R.filter(x => x.order_no === ord && (!cid || cid === '-' || x.claim_id === cid));
        const P = new Map((await selectIn(env, 'SELECT key, name, image, sku FROM products', 'key', R.map(x => x.pkey).filter(Boolean))).map(x => [x.key, x]));
        const open = R.filter(x => x.status === 'requested'), waiting = open.some(x => x.ext_status === 'WaitingInAction');
        return json({ ok: true, found: true, ch: 'trendyol', how: 'trendyol', orderNo: ord, name: R[0].customer || '', il: R[0].cargo || '', reason: R[0].reason || R[0].note || '', ids: open.map(x => x.id), tyWaiting: waiting, extStatus: R[0].ext_status || '',
          lines: R.map(x => { const p = P.get(x.pkey) || {}; return { pkey: x.pkey || '', name: p.name || x.name || x.sku || '', image: p.image || '', sku: p.sku || x.sku || '', qtyAll: x.qty || 0, st: x.status }; }), done: !open.length, doneMsg: R.some(x => x.status === 'rejected') && !open.length ? 'Bu iade reddedilmiş.' : '' }); } }
    if (!no) return json({ ok: true, found: false, code: raw, msg: dz.length >= 8 ? 'Bu barkod hiçbir siparişle eşleşmedi. Etiketteki küçük "LH…" barkodunu okut.' : 'Okunan barkod tanınmadı. Etiketteki küçük "LH…" barkodunu okut.' });
    const o = await env.DB.prepare(`SELECT order_no, lines FROM orders WHERE channel IN ('shopify','kristal') AND replace(replace(order_no,'#',''),'KB','')=?1`).bind(no).first(); if (!o) return json({ ok: true, found: false, code: raw, msg: `#${no} Shopify siparişlerinde bulunamadı.` });
    const L = JSON.parse(o.lines || '[]').filter(l => l.status !== 'cancelled' && l.pkey), P = new Map((L.length ? await selectIn(env, 'SELECT key, name, image, sku FROM products', 'key', L.map(l => l.pkey)) : []).map(x => [x.key, x]));
    const sh = await env.DB.prepare(`SELECT addr FROM sr_ship WHERE replace(replace(order_no,'#',''),'KB','')=?1 ORDER BY at DESC LIMIT 1`).bind(no).first(); let a = {}; try { a = JSON.parse((sh && sh.addr) || '{}'); } catch (e) {}
    const R = (await env.DB.prepare('SELECT r.*, i.at in_at FROM sr_ret r LEFT JOIN sr_ret_in i ON i.takip = r.takip WHERE r.no=?1').bind(no).all()).results, pay = await env.DB.prepare('SELECT * FROM sh_pay WHERE no=?1').bind(no).first();
    return json({ ok: true, found: true, how, no, orderNo: o.order_no, name: a.name || (R[0] && R[0].gonderen) || '', il: [a.ilce, a.il].filter(Boolean).join(' / '), total: pay ? Number(pay.total || 0) : null, cod: pay ? !!pay.cod : null,
      lines: L.map(l => { const p = P.get(l.pkey) || {}; return { pkey: l.pkey, name: p.name || l.name || l.sku || '', image: p.image || '', sku: p.sku || l.sku || '', qty: Math.max(0, (Number(l.applied) || Number(l.qty) || 0) - (Number(l.rin) || 0)), qtyAll: Number(l.applied) || Number(l.qty) || 0 }; }),
      rets: R.map(x => ({ takip: x.takip, durum: x.live_durum || x.durum || '', teslim: x.live_teslim || x.teslim || null, inAt: x.in_at || null })), done: R.length > 0 && R.every(x => x.in_at), scanTakip: dz.length >= 8 ? dz : '' });
  }
  if (path === '/api/srret/confirm') { // iade teslim al onayı: depoya ulaştı (stok + kâr)
    const no = String(body.no || '').replace(/\D/g, ''); if (!no) return bad('Sipariş yok.');
    let r = await env.DB.prepare(`SELECT r.takip FROM sr_ret r WHERE r.no=?1 AND NOT EXISTS (SELECT 1 FROM sr_ret_in i WHERE i.takip = r.takip) ORDER BY r.fatura DESC LIMIT 1`).bind(no).first();
    if (!r) { if ((await env.DB.prepare('SELECT 1 FROM sr_ret r JOIN sr_ret_in i ON i.takip = r.takip WHERE r.no=?1').bind(no).first())) return bad('Bu iade zaten depoya ulaştı olarak işlenmiş.', 409);
      const sh = await env.DB.prepare(`SELECT addr, tracking FROM sr_ship WHERE replace(replace(order_no,'#',''),'KB','')=?1 ORDER BY at DESC LIMIT 1`).bind(no).first(); let a = {}; try { a = JSON.parse((sh && sh.addr) || '{}'); } catch (e) {}
      const takip = String(body.takip || '').replace(/\D/g, '').replace(/^0+/, '') || ((sh && sh.tracking) ? String(sh.tracking).replace(/^0+/, '') : '') || ('LH' + no);
      await env.DB.prepare(`INSERT INTO sr_ret(takip, web, gonderen, il, fatura, teslim, durum, fee, desi, cod, no, how, at) VALUES(?1,?2,?3,?4,?5,NULL,'Barkodla teslim alındı',0,NULL,0,?6,'scan',?7) ON CONFLICT(takip) DO UPDATE SET no=excluded.no`).bind(takip, 'LH' + no, a.name || '', a.il || '', trDay(Date.now()), no, iso()).run();
      r = { takip }; }
    const res = await srRetStock(env, r.takip, true, false); return res.err ? bad(res.err, 409) : json(res);
  }
  if (path === '/api/srret/stock') { const r = await srRetStock(env, String(body.takip || '').replace(/\D/g, ''), body.on !== false, false); return r.err ? bad(r.err, 409) : json(r); }
  if (path === '/api/srcari/ko-upload') { // Sürat "Kapıda Ödeme Detay" raporu satırları (yalnız tarih + tutar + sipariş kodu)
    const rows = (Array.isArray(body.rows) ? body.rows : []).slice(0, 500), num = (v) => { const n = Number(v); return Number.isFinite(n) ? r2(n) : 0; }, day = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null, st = [], at = iso();
    for (const x of rows) { const web = String(x.web || '').trim().toUpperCase().slice(0, 40), evrak = String(x.evrak || '').trim().slice(0, 40); if (!web && !evrak) continue;
      const id = [evrak, web, day(x.evrak_day) || ''].join('|');
      st.push(env.DB.prepare(`INSERT INTO sr_ko(id, web, evrak, evrak_day, teslim_day, tahsilat_day, urun, tasima, kom, erken, alacak, borc, gec, pay_day, pay_note, at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)
        ON CONFLICT(id) DO UPDATE SET teslim_day=excluded.teslim_day, tahsilat_day=excluded.tahsilat_day, urun=excluded.urun, tasima=excluded.tasima, kom=excluded.kom, erken=excluded.erken, alacak=excluded.alacak, borc=excluded.borc, gec=excluded.gec, pay_day=excluded.pay_day, pay_note=excluded.pay_note, at=excluded.at`)
        .bind(id, web, evrak, day(x.evrak_day), day(x.teslim_day), day(x.tahsilat_day), num(x.urun), num(x.tasima), num(x.kom), num(x.erken), num(x.alacak), num(x.borc), num(x.gec), day(x.pay_day), String(x.pay_note || '').slice(0, 200), at)); }
    for (let i = 0; i < st.length; i += 50) await env.DB.batch(st.slice(i, i + 50));
    return json({ ok: true, n: st.length });
  }
  if (path === '/api/srcari/ko') {
    // Ödeme günü başına: kapıda tahsilat − kargo ücreti = net; bankaya yatan (±2 gün "Sürat bize para aktardı") ile fark = Sürat'ın kesintisi
    const [pR, mR, uR, zR, cR] = await env.DB.batch([
      env.DB.prepare(`SELECT COALESCE(pay_day,'') day, SUM(urun > 0) n, SUM(urun <= 0) nf, SUM(urun) urun, SUM(tasima) tasima, SUM(kom) kom, SUM(erken) erken, SUM(borc) borc, SUM(alacak) alacak, MIN(CASE WHEN urun > 0 THEN teslim_day END) t0, MAX(CASE WHEN urun > 0 THEN teslim_day END) t1 FROM sr_ko GROUP BY 1 ORDER BY 1 DESC`),
      env.DB.prepare(`SELECT day, amount FROM sr_mov WHERE deleted=0 AND kind='in'`),
      // Bizde kapıda ödemeli + teslim edilmiş, Sürat dökümünde hiç yok (ya da tahsilatsız)
      env.DB.prepare(`SELECT s.ref, s.order_no, substr(s.live_teslim,1,10) teslim, json_extract(s.addr,'$.codTip') tip, json_extract(s.addr,'$.cod') cod, s.tracking, (SELECT MAX(k.urun) FROM sr_ko k WHERE k.web = upper(s.ref)) kurun, (SELECT COUNT(*) FROM sr_ko k WHERE k.web = upper(s.ref)) kn
        FROM sr_ship s LEFT JOIN sr_cost c ON c.no = replace(replace(s.order_no,'#',''),'KB','')
        WHERE s.tracking IS NOT NULL AND s.mode <> 'manual' AND json_extract(s.addr,'$.codTip') > 0 AND s.live_teslim IS NOT NULL AND COALESCE(s.live_und, c.undelivered, 0) = 0
          AND substr(s.live_teslim,1,10) <= (SELECT MAX(teslim_day) FROM sr_ko WHERE urun > 0 AND pay_day IS NOT NULL)
          AND NOT EXISTS (SELECT 1 FROM sr_ko k WHERE k.web = upper(s.ref) AND k.urun > 0)
          AND NOT EXISTS (SELECT 1 FROM sr_ret r WHERE r.no = replace(replace(s.order_no,'#',''),'KB',''))
        ORDER BY s.live_teslim DESC LIMIT 400`),
      env.DB.prepare(`SELECT COUNT(*) n, MIN(evrak_day) a, MAX(COALESCE(pay_day, tahsilat_day, evrak_day)) b, MAX(at) at FROM sr_ko`),
      // Kart mı nakit mi: ödenen kapıda ödemelilerde teslim → ödeme gün farkı (kural doğrulaması)
      env.DB.prepare(`SELECT json_extract(s.addr,'$.codTip') tip, COUNT(*) n, MIN(julianday(k.pay_day) - julianday(k.teslim_day)) mn, MAX(julianday(k.pay_day) - julianday(k.teslim_day)) mx FROM sr_ko k JOIN sr_ship s ON upper(s.ref) = k.web WHERE k.urun > 0 AND k.pay_day IS NOT NULL AND k.teslim_day IS NOT NULL GROUP BY 1`)]);
    const mv = mR.results, pays = pR.results.map(g => { const net = r2(g.borc || 0), got = g.day ? r2(mv.filter(x => Math.abs(Date.parse(x.day) - Date.parse(g.day)) <= 2 * 86400000).reduce((a, x) => a + (x.amount || 0), 0)) : 0;
      return { day: g.day, n: g.n || 0, nf: g.nf || 0, urun: r2(g.urun || 0), tasima: r2(g.tasima || 0), kom: r2(g.kom || 0), erken: r2(g.erken || 0), net, got, kesinti: g.day && got ? r2(net - got) : null, t0: g.t0, t1: g.t1 }; });
    const un = uR.results.map(x => ({ ref: x.ref, no: x.order_no, teslim: x.teslim, tip: x.tip, cod: r2(x.cod || 0), why: x.kn ? 'Sürat tahsilatsız göstermiş' : 'Sürat dökümünde yok' }));
    return json({ ok: true, info: zR.results[0] || null, pays, un, unAmt: r2(un.reduce((a, x) => a + x.cod, 0)), lag: cR.results });
  }
  if (path === '/api/srcari/summary') {
    // Sürat cari: alacak = kapıda tahsil edilen; borç = kargo ücretleri; hareketler = Sürat'ın aktardığı (in) / bizim ödediğimiz (out) / düzeltme
    const t = await env.DB.prepare(`SELECT COUNT(*) n, SUM(fee) fee, SUM(CASE WHEN cod>0 THEN cod END) codAll, SUM(CASE WHEN cod>0 THEN 1 END) codN, SUM(CASE WHEN cod>0 AND collected=1 THEN COALESCE(NULLIF(coll_amt,0), cod) END) coll, SUM(CASE WHEN cod>0 AND collected=1 THEN 1 END) collN, SUM(CASE WHEN cod>0 AND collected=0 THEN cod END) pend, MIN(day) a, MAX(day) b FROM sr_rows WHERE COALESCE(cancelled,0)=0`).first();
    const mv = (await env.DB.prepare('SELECT * FROM sr_mov WHERE deleted=0 ORDER BY day DESC, id DESC LIMIT 200').all()).results;
    // Ödeme takvimi: teslim edilen kapıda ödemeli gönderiler; nakit ilk perşembe, kart bir sonraki perşembe
    const { results: cr } = await env.DB.prepare(`SELECT s.takip, s.cod, s.coll_amt, s.collected, c.teslim, COALESCE(p.card, (SELECT CASE WHEN json_extract(x.addr,'$.codTip')=2 THEN 1 ELSE 0 END FROM sr_ship x WHERE x.tracking = s.takip LIMIT 1), 0) card FROM sr_rows s LEFT JOIN sr_cost c ON c.tracking = s.takip LEFT JOIN sh_pay p ON p.no = c.no WHERE s.cod > 0 AND COALESCE(s.cancelled,0)=0`).all();
    const today = trToday(), sch = new Map(); let noDl = 0, noDlAmt = 0;
    for (const x of cr) { const dl = dlvDay(x.teslim), amt = r2(x.collected && x.coll_amt ? x.coll_amt : x.cod || 0); if (!dl) { if (x.collected) { noDl++; noDlAmt = r2(noDlAmt + amt); } continue; }
      const pd = srPayDay(dl, x.card === 1), g = sch.get(pd) || { day: pd, amount: 0, n: 0 }; g.amount = r2(g.amount + amt); g.n++; sch.set(pd, g); }
    const inMv = mv.filter(x => x.kind === 'in'), schedule = [...sch.values()].sort((a, b) => a.day < b.day ? -1 : 1).map(g => { const got = r2(inMv.filter(x => Math.abs(Date.parse(x.day) - Date.parse(g.day)) <= 2 * 86400000).reduce((a, x) => a + (x.amount || 0), 0)); return { ...g, got, st: g.day > today ? 'future' : got >= g.amount - 1 ? 'paid' : 'late' }; });
    const sumK = (k) => r2(mv.filter(x => x.kind === k).reduce((a, x) => a + (x.amount || 0), 0));
    const fee = r2(t.fee || 0), coll = r2(t.coll || 0), inn = sumK('in'), out = sumK('out'), adj = sumK('adj');
    const bal = r2(coll - fee - inn + out + adj); // + : Sürat bize borçlu, − : biz Sürat'a borçluyuz
    return json({ ok: true, schedule, noDl, noDlAmt, next: schedule.find(x => x.day >= today) || null, n: t.n || 0, fee, codAll: r2(t.codAll || 0), codN: t.codN || 0, coll, collN: t.collN || 0, pend: r2(t.pend || 0), from: t.a || '', to: t.b || '', inn, out, adj, bal, moves: mv });
  }
  if (path === '/api/srcari/recon') {
    // Sipariş bazında Sürat mutabakatı (17.10.2026 10:00 sonrası Shopify): bizim beklediğimiz (tahsilat − ücret) ile Sürat raporundaki (tahsilat − ücret)
    const rs = await reportStart(env), from = iso(Math.max(Date.parse(SURAT_DIRECT_FROM), /^\d{4}-\d{2}-\d{2}$/.test(rs || '') ? dayStartTR(rs) : 0));
    const [oR, pR] = await env.DB.batch([env.DB.prepare(`SELECT o.id, o.order_no, o.date, o.lines, p.cod, p.card, p.subtotal, p.total, c.tracking, c.undelivered, c.teslim, c.planned, c.desi cdesi, s.fee sfee, s.cod scod, s.collected scoll, s.coll_amt samt, s.durum sdurum, s.iade siade, s.day sday, so.no fno, so.amount famt, so.paid fpaid, so.paid_at fpaid_at, so.kind fkind, bk.fee bkfee, cr.carrier carrier
      FROM orders o LEFT JOIN sh_pay p ON p.no = replace(replace(o.order_no,'#',''),'KB','') LEFT JOIN sr_cost c ON c.no = replace(replace(o.order_no,'#',''),'KB','') LEFT JOIN sr_rows s ON s.takip = c.tracking LEFT JOIN sr_online so ON so.no = replace(replace(o.order_no,'#',''),'KB','') LEFT JOIN bk_ship bk ON bk.no = replace(replace(o.order_no,'#',''),'KB','') LEFT JOIN sh_carrier cr ON cr.no = replace(replace(o.order_no,'#',''),'KB','')
      WHERE o.channel='shopify' AND o.date >= ?1 ORDER BY o.date DESC LIMIT 2000`).bind(from), env.DB.prepare('SELECT key, desi FROM products')]);
    const fee = await loadFees(env), dz = new Map(pR.results.map(x => [x.key, Number(x.desi) || null])), out = [];
    for (const r of oR.results) { let lines = []; try { lines = JSON.parse(r.lines || '[]'); } catch (e) {} const act = lines.filter(l => l.status !== 'cancelled'); if (!act.length) continue; if ((r.bkfee !== null && r.bkfee !== undefined) || r.carrier === 'basit') continue; // Basit Kargo ile gönderilmiş
      const cod = !!r.cod, card = !!r.card, sub = r2(r.subtotal !== null ? r.subtotal : act.reduce((a, l) => a + ((l.fin && l.fin.revenue) || 0), 0));
      const total = r2(sub + (sub > 0 && sub < SH_FREE_SHIP ? SH_SHIP_FEE : 0) + (cod ? (card ? SH_COD_CARD : SH_COD_CASH) : 0));
      let d = 0, miss = 0; for (const l of act) { const x = dz.get(l.pkey); if (x) d += x * l.qty; else { miss++; d += l.qty; } } const ourDesi = Math.ceil(d - 1e-9), srDesi = Number(r.cdesi) > 0 ? Number(r.cdesi) : null, desi = srDesi !== null ? Math.ceil(srDesi - 1e-9) : ourDesi; // Sürat'ın ölçtüğü desi varsa hesap onunla
      const und = !!r.undelivered, base = r2(suratDirectPrice(desi) * (1 + SURAT_POST_TAX) + srSmsFor(fee, r.date, cod)), codFee = cod && !und ? suratDirectCod(total) : 0;
      // "Sürat'a online gitti": kapıda ödemeli sipariş Sürat'a yanlışlıkla online gönderildi; Sürat tahsilat yapmaz, müşteriden ayrıca (IBAN) tahsil edilir
      // "Sürat eksik girdi": Sürat kapıda tahsilatı olması gerekenden az girdi; Sürat'ın rakamı esas alınır, aradaki fark müşteriden ayrıca tahsil edilir
      const has = r.sfee !== null && r.sfee !== undefined, sColl = has ? r2(r.scod || 0) : null, sFee = has ? r2(r.sfee || 0) : null, sNet = has ? r2(sColl - sFee) : null;
      const expColl = cod && !und ? total : 0, short = cod && !!r.fno && r.fkind === 'short' && has, flag = cod && !!r.fno && r.fkind !== 'short' && r.fkind !== 'accept', accept = !!r.fno && r.fkind === 'accept' && has; // accept: küçük fark, Sürat'ın rakamı kabul (müşteriden tahsil yok)
      const owe = flag ? r2(r.famt !== null && r.famt !== undefined ? r.famt : r2(sub + (sub > 0 && sub < SH_FREE_SHIP ? SH_SHIP_FEE : 0))) : short ? r2(Math.max(0, expColl - sColl)) : 0;
      let eColl = expColl, eFee = r2(und ? base * 1.5 : base + codFee);
      if (flag) { if (has) { eColl = sColl; eFee = sFee; } else { eColl = 0; eFee = r2(und ? base * 1.5 : base); } }
      if (short || accept) { eColl = sColl; eFee = sFee; }
      const eNet = r2(eColl - eFee);
      const diff = has ? r2(sNet - eNet) : null, deliv = dlvDay(r.teslim), payDay = cod && !und && deliv ? srPayDay(deliv, card) : null, planned = dlvDay(r.planned), estPay = cod && !und && !deliv && planned ? srPayDay(planned, card) : null;
      out.push({ id: r.id, orderNo: r.order_no, date: r.date, method: cod ? (card ? 'Kapıda kart' : 'Kapıda nakit') : 'Online', desi: srDesi, miss: 0, und, tracking: r.tracking || '', eColl, eFee, eNet, sColl, sFee, sNet, diff, collected: !!r.scoll, deliv, payDay, planned, estPay, durum: r.sdurum || '', flag, short, accept, expColl, owe, opaid: !!r.fpaid, opaidAt: r.fpaid_at || '', st: !has ? 'nodata' : Math.abs(diff) < 1 ? 'ok' : 'diff' });
    }
    // Sürat raporunda olup hiçbir Shopify siparişine bağlanmayan gönderiler (eski/hatalı kayıtlar, Trendyol'un Sürat gönderileri vb.)
    const used = new Set(out.map(x => x.tracking).filter(Boolean));
    const { results: srAll } = await env.DB.prepare(`SELECT takip, day, alici, fee, cod, collected, durum, iade, cancelled FROM sr_rows WHERE COALESCE(day, '') >= ?1 ORDER BY day DESC, alici`).bind(String(from).slice(0, 10)).all();
    // Aynı alıcının siparişe bağlı başka (eski) kaydı varsa o sipariş önerilir: "Doğru kayıt bu → #…"
    const nmK = (t) => srNorm(t || ''), byTrk = new Map(srAll.map(x => [x.takip, x])), ordByName = new Map();
    for (const o of out) { const rr = o.tracking && byTrk.get(o.tracking); if (rr && rr.alici) { const k = nmK(rr.alici); if (!ordByName.has(k)) ordByName.set(k, { id: o.id, orderNo: o.orderNo, old: o.tracking }); } }
    const srOrphan = srAll.filter(x => !used.has(x.takip) && !x.cancelled).map(x => ({ takip: x.takip, day: x.day, alici: x.alici || '', fee: r2(x.fee || 0), cod: r2(x.cod || 0), durum: x.durum || '', iade: x.iade || '', sug: ordByName.get(nmK(x.alici)) || null }));
    const sum = (f, k) => r2(out.filter(f).reduce((a, x) => a + (x[k] || 0), 0)), m = (x) => x.st !== 'nodata';
    return json({ ok: true, srOrphan, srTotal: srAll.length, items: out, n: out.length, matched: out.filter(m).length, ok_n: out.filter(x => x.st === 'ok').length, diff_n: out.filter(x => x.st === 'diff').length,
      tot: { eColl: sum(m, 'eColl'), eFee: sum(m, 'eFee'), eNet: sum(m, 'eNet'), sColl: sum(m, 'sColl'), sFee: sum(m, 'sFee'), sNet: sum(m, 'sNet'), eNetAll: sum(() => true, 'eNet') } });
  }
  if (path === '/api/srcari/relink') { // "Doğru kayıt bu": sipariş yeni Sürat kaydına bağlanır, eski kayıt iptal sayılır, eksik/kabul işareti kalkar
    const takip = String(body.takip || '').replace(/\D/g, ''), no = String(body.no || '').replace(/\D/g, ''); if (!takip || !no) return bad('Eksik bilgi.');
    const nr = await env.DB.prepare('SELECT * FROM sr_rows WHERE takip=?1').bind(takip).first(); if (!nr) return bad('Sürat kaydı bulunamadı.');
    const oc = await env.DB.prepare('SELECT tracking FROM sr_cost WHERE no=?1').bind(no).first(), old = oc && oc.tracking && oc.tracking !== takip ? oc.tracking : null;
    const st = [env.DB.prepare(`INSERT INTO sr_cost(no, tracking, cost, cod_amount, durum, at) VALUES(?1,?2,?3,?4,?5,?6) ON CONFLICT(no) DO UPDATE SET tracking=excluded.tracking, cost=excluded.cost, cod_amount=excluded.cod_amount, durum=excluded.durum, at=excluded.at`).bind(no, takip, nr.fee, nr.cod, nr.durum || null, iso()),
      env.DB.prepare('UPDATE sr_rows SET cancelled=0 WHERE takip=?1').bind(takip),
      env.DB.prepare(`DELETE FROM sr_online WHERE no=?1 AND kind IN ('short','accept')`).bind(no),
      env.DB.prepare('DELETE FROM daily_stats WHERE day >= ?1').bind('2026-10-17'), setStmt(env, 'home_cache', ''), REV(env)];
    if (old) st.push(env.DB.prepare('UPDATE sr_rows SET cancelled=1 WHERE takip=?1').bind(old), env.DB.prepare(`UPDATE sr_ship SET tracking=?2 WHERE tracking=?1 AND replace(replace(order_no,'#',''),'KB','')=?3`).bind(old, takip, no));
    await env.DB.batch(st);
    return json({ ok: true, old });
  }
  if (path === '/api/srcari/online') { // kutucuk: "Sürat'a online gitti" işareti aç/kapat
    const no = String(body.no || '').replace(/\D/g, ''); if (!no) return bad('Sipariş yok.');
    const kind = body.kind === 'short' ? 'short' : body.kind === 'accept' ? 'accept' : 'online';
    if (body.on) await env.DB.prepare('INSERT INTO sr_online(no, amount, paid, at, kind) VALUES(?1, NULL, 0, ?2, ?3) ON CONFLICT(no) DO UPDATE SET kind=excluded.kind, paid=0, paid_at=NULL').bind(no, iso(), kind).run();
    else await env.DB.prepare('DELETE FROM sr_online WHERE no=?1').bind(no).run();
    return json({ ok: true });
  }
  if (path === '/api/srcari/onlinepaid') { // müşteri IBAN'a ödedi / geri al
    const no = String(body.no || '').replace(/\D/g, ''); const paid = body.paid ? 1 : 0;
    await env.DB.prepare('UPDATE sr_online SET paid=?2, paid_at=?3 WHERE no=?1').bind(no, paid, paid ? trToday() : null).run();
    return json({ ok: true });
  }
  if (path === '/api/srcari/add') {
    const kind = ['in', 'out', 'adj'].includes(body.kind) ? body.kind : 'in', a0 = String(body.amount ?? '').trim(), amount = r2(Number(a0.includes(',') ? a0.replace(/\./g, '').replace(',', '.') : a0) || 0);
    if (!amount) return bad('Tutar yaz.'); const day = /^\d{4}-\d{2}-\d{2}$/.test(body.day || '') ? body.day : trToday();
    await env.DB.prepare('INSERT INTO sr_mov(day, kind, amount, note, at) VALUES(?1,?2,?3,?4,?5)').bind(day, kind, amount, String(body.note || '').slice(0, 160), iso()).run();
    return json({ ok: true });
  }
  if (path === '/api/srcari/del') { await env.DB.prepare('UPDATE sr_mov SET deleted=1 WHERE id=?1').bind(intOr(body.id, 0)).run(); return json({ ok: true }); }
  if (path === '/api/shcheck') {
    // Shopify hesap kontrolü: beklenen tutar (ürün + 700 TL altı 100 TL kargo + kapıda nakit 50 / kart 100) ile Shopify'ın tahsil ettiği ve kargonun topladığı tutar karşılaştırılır
    let from = String(body.from || ''), to = String(body.to || ''); if (!from || !to) return bad('Tarih aralığı yok.');
    const rs = await reportStart(env); if (/^\d{4}-\d{2}-\d{2}$/.test(rs || '')) { const a = iso(dayStartTR(rs)); if (from < a) from = a; }
    const { results } = await env.DB.prepare(`SELECT o.id, o.order_no, o.date, o.lines, p.gateway, p.cod, p.card, p.subtotal, p.ship, p.total, c.cod_amount sr_cod, c.undelivered, b.cod bk_cod, b.cod_type bk_type, b.cod_amount bk_amt, b.fee bk_fee, cr.carrier carrier
      FROM orders o LEFT JOIN sh_pay p ON p.no = replace(replace(o.order_no,'#',''),'KB','') LEFT JOIN sr_cost c ON c.no = replace(replace(o.order_no,'#',''),'KB','') LEFT JOIN bk_ship b ON b.no = replace(replace(o.order_no,'#',''),'KB','') LEFT JOIN sh_carrier cr ON cr.no = replace(replace(o.order_no,'#',''),'KB','')
      WHERE o.channel='shopify' AND o.date >= ?1 AND o.date < ?2 ORDER BY o.date DESC`).bind(from, to).all();
    const out = []; let checked = 0, noData = 0;
    for (const r of results) { let lines = []; try { lines = JSON.parse(r.lines || '[]'); } catch (e) {}
      if (!lines.some(l => l.status !== 'cancelled')) continue; // iptal
      if (r.total === null || r.total === undefined) { noData++; continue; }
      const post = String(r.date || '') >= SURAT_DIRECT_FROM && (r.bk_fee === null || r.bk_fee === undefined) && r.carrier !== 'basit';
      const cod = !post && r.bk_cod !== null && r.bk_cod !== undefined ? !!r.bk_cod : !!r.cod, card = !post && r.bk_type ? r.bk_type === 'CREDIT_CARD' : !!r.card;
      const sub = r2(r.subtotal !== null ? r.subtotal : lines.filter(l => l.status !== 'cancelled').reduce((a, l) => a + ((l.fin && l.fin.revenue) || 0), 0));
      const shipE = sub > 0 && sub < SH_FREE_SHIP ? SH_SHIP_FEE : 0, codE = cod ? (card ? SH_COD_CARD : SH_COD_CASH) : 0, exp = r2(sub + shipE + codE);
      const got = r2(r.total), collected = cod ? (post ? (r.sr_cod > 0 ? r2(r.sr_cod) : null) : (r.bk_amt > 0 ? r2(r.bk_amt) : null)) : null;
      checked++;
      const issues = [];
      if (Math.abs(got - exp) > 0.5) issues.push(`Shopify ${got} TL tahsil etmiş, olması gereken ${exp} TL (fark ${r2(got - exp)} TL)`);
      if (collected !== null && Math.abs(collected - exp) > 0.5) issues.push(`Kargo kapıda ${collected} TL tahsil etmiş/edecek, olması gereken ${exp} TL (fark ${r2(collected - exp)} TL)`);
      if (!issues.length) continue;
      const shipGot = r.ship !== null ? r2(r.ship) : null;
      out.push({ id: r.id, orderNo: r.order_no, date: r.date, method: cod ? (card ? 'Kapıda kart' : 'Kapıda nakit') : 'Online', gateway: r.gateway || '', sub, shipE, codE, exp, got, shipGot, collected, diff: r2((collected !== null ? collected : got) - exp), issues, undelivered: !!r.undelivered });
    }
    return json({ ok: true, checked, noData, items: out, sum: r2(out.reduce((a, x) => a + x.diff, 0)) });
  }
  if (path === '/api/shret/list') {
    const no = String(body.no || '').replace(/\D/g, ''); const { results } = await env.DB.prepare('SELECT * FROM sh_ret WHERE no=?1 AND deleted=0 ORDER BY id').bind(no).all();
    const sc = await env.DB.prepare('SELECT * FROM sr_cost WHERE no=?1').bind(no).first();
    return json({ ok: true, items: results, cost: sc });
  }
  if (path === '/api/shret/add') {
    // Elle iade kargosu: müşteri bizim cari kodumuzla gönderdi; ücret = Sürat tarifesi (desi) + %2,35 posta vergisi, tam fiyat (ya da girilen tutar)
    const no = String(body.no || '').replace(/\D/g, ''); if (!no) return bad('Sipariş no yok.');
    const desi = Math.max(0, Number(String(body.desi ?? '').replace(',', '.')) || 0); const amt = Number(String(body.cost ?? '').replace(',', '.'));
    const cost = Number.isFinite(amt) && amt > 0 ? r2(amt) : r2(suratDirectPrice(Math.ceil(desi || 1)) * (1 + SURAT_POST_TAX));
    await env.DB.prepare('INSERT INTO sh_ret(no, tracking, desi, cost, note, at) VALUES(?1,?2,?3,?4,?5,?6)').bind(no, String(body.tracking || '').trim().slice(0, 40), desi || null, cost, String(body.note || '').slice(0, 120), iso()).run();
    await env.DB.batch([env.DB.prepare('DELETE FROM daily_stats WHERE day >= ?1').bind('2026-10-01'), setStmt(env, 'home_cache', ''), REV(env)]);
    return json({ ok: true, cost });
  }
  if (path === '/api/shret/del') {
    await env.DB.batch([env.DB.prepare('UPDATE sh_ret SET deleted=1 WHERE id=?1').bind(intOr(body.id, 0)), env.DB.prepare('DELETE FROM daily_stats WHERE day >= ?1').bind('2026-10-01'), setStmt(env, 'home_cache', ''), REV(env)]);
    return json({ ok: true });
  }
  if (path === '/api/surat/trackdiag') {
    // Teşhis: bir siparişin Sürat'taki takip sorgusu ve listede eşleşen satır (kişisel bilgiler gizli)
    const no = String(body.no || '').replace(/\D/g, ''); if (!no) return bad('Sipariş no yaz.');
    const cr = await srCreds(env); if (!cr.cari || !cr.pass) return bad('Sürat bağlı değil.');
    const row = await env.DB.prepare(`SELECT * FROM sr_ship WHERE replace(replace(order_no,'#',''),'KB','')=?1 ORDER BY at DESC LIMIT 1`).bind(no).first();
    if (!row) return bad('Bu sipariş için Sürat gönderisi kaydı yok (barkod oluşturulmamış).');
    const PII = /ad|isim|unvan|alici|gonderen|kisi|tel|gsm|adres|il$|ilce|mahalle|sokak|mail|tc|vergi/i;
    const mask = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, PII.test(k) && !/takip|barkod|kod$|no$/i.test(k) ? (v ? '•' : '') : v]));
    const out = { ref: row.ref, order_no: row.order_no, at: row.at, saved: { tracking: row.tracking, track_msg: row.track_msg, track_at: row.track_at, fulfilled_at: row.fulfilled_at, fulfill_err: row.fulfill_err } };
    try { const q = await srQuery(env, cr, row.ref); out.byRef = { no: q.no, durum: q.durum, raw: q.raw }; } catch (e) { out.byRef = { err: String(e.message || e) }; }
    try { const q = await srQuery(env, cr, no); out.byOrderNo = { no: q.no, durum: q.durum, raw: q.raw }; } catch (e) { out.byOrderNo = { err: String(e.message || e) }; }
    const crA = await srCreds(env, row.acct === 'cod' ? 'cod' : ''); out.acct = crA.acct || 'normal';
    try { const q = await srQueryRest(crA, row.ref); out.byRefAcct = { no: q.no, durum: q.durum }; } catch (e) { out.byRefAcct = { err: String(e.message || e) }; }
    // siparişin bütün barkodları × iki cari: hangisi hangi takip no / durumu veriyor
    out.refs = []; try { const crs2 = { normal: await srCreds(env, ''), cod: await srCreds(env, 'cod') }; const refs = (await env.DB.prepare('SELECT ref, at, tracking, mode, acct, live_durum, live_und, live_at FROM sr_ship WHERE gid=?1 ORDER BY at DESC LIMIT 6').bind(row.gid).all()).results;
      for (const r of refs) { const o = { ref: r.ref, at: r.at, mode: r.mode, acct: r.acct || 'normal', saved: r.tracking, live: r.live_durum, liveUnd: r.live_und }; for (const [k, c] of Object.entries(crs2)) { if (!c.pass || (k === 'cod' && c.acct !== 'cod')) continue; try { const q = await srQueryRest(c, r.ref); o[k] = { no: q.no, durum: q.durum, teslim: q.teslim, iade: q.iade, sayi: q.sayi }; } catch (e) { o[k] = { err: String(e.message || e).slice(0, 120) }; } } out.refs.push(o); } } catch (e) { out.refsErr = String(e.message || e); }
    out.lists = [];
    for (const acct of ['', 'cod']) { const c2 = await srCreds(env, acct); if (acct === 'cod' && c2.acct !== 'cod') continue;
      try { const L = await srList(env, c2, 6); const m = L && L.rows.length ? srMatch(L.rows, row) : null; out.lists.push({ acct: acct || 'normal', count: L ? L.rows.length : 0, mesaj: L && L.mesaj, text: L && L.text, keys: L && L.rows[0] ? Object.keys(L.rows[0]) : [], match: m ? mask(m) : null, track: m ? srRowTrack(m) : null }); }
      catch (e) { out.lists.push({ acct: acct || 'normal', err: String(e.message || e).slice(0, 200) }); } }
    try { const L = await srList(env, cr, 6); out.list = { count: L ? L.rows.length : 0, mesaj: L && L.mesaj, text: L && L.text, keys: L && L.rows[0] ? Object.keys(L.rows[0]) : [] }; const m = L && srMatch(L.rows, row); out.match = m ? mask(m) : null; out.matchTrack = m ? srRowTrack(m) : ''; if (!m && L && L.rows[0]) out.sampleRow = mask(L.rows[0]); } catch (e) { out.list = { err: String(e.message || e) }; }
    try { const sc = await srSchema(env, false); out.queryMethod = sc.query ? sc.query.method + '(' + sc.query.params.map(p => p.name).join(', ') + ')' : null; } catch (e) {}
    return json(out);
  }
  if (path === '/api/surat/probe') { // Sürat işlemlerini dene: sadece okuma, hiçbir şey kaydetmez
    const r0 = await srFetch(SR_URL + '?WSDL'); if (!r0.ok) return bad('Sürat servis tanımı okunamadı (HTTP ' + r0.status + ').'); const w = await r0.text();
    const elBlock = (name) => { const m = new RegExp(`<(?:\\w+:)?element\\b[^>/]*\\bname="${name}"[^>/]*>([\\s\\S]*?)</(?:\\w+:)?element>`).exec(w); return m ? m[1] : null; };
    const fields = (b) => [...b.matchAll(/<(?:\w+:)?element\b[^>]*\/?>/g)].map(m => xmlAttrs(m[0])).filter(a => a.name).map(a => ({ name: a.name, type: String(a.type || '').replace(/^\w+:/, '') }));
    const D = 86400000, tIst = Date.now() + 3 * 3600000, d0 = new Date(tIst - 5 * D), d1 = new Date(tIst), dK = new Date(tIst - 30 * D), fmt = (d, p) => /date/i.test(p.type) ? d.toISOString().slice(0, 10) + 'T00:00:00' : `${String(d.getUTCDate()).padStart(2, '0')}.${String(d.getUTCMonth() + 1).padStart(2, '0')}.${d.getUTCFullYear()}`;
    const ops = ['KOdemeIslemleri', 'GonderilenKargoDetayi', 'IadeKargolar', 'IadeKargolar#web'], out = [];
    const webEx = ((await env.DB.prepare(`SELECT web FROM sr_ret WHERE COALESCE(web,'') <> '' ORDER BY fatura DESC LIMIT 1`).first().catch(() => null)) || {}).web || '';
    /* cevap XML tablo ya da JSON olabilir */
    const parse = (t) => { let rows = srRows(t); if (rows.length) return { rows }; const i = t.indexOf('{'), k = t.indexOf('['); const st = [i, k].filter(x => x >= 0).sort((a, b) => a - b)[0]; if (st === undefined) return { rows: [] }; const e2 = Math.max(t.lastIndexOf('}'), t.lastIndexOf(']'));
      try { const j = JSON.parse(t.slice(st, e2 + 1).replace(/&quot;/g, '"')); const arr = Array.isArray(j) ? j : Object.values(j).find(v => Array.isArray(v) && v.length) || []; return { rows: arr.filter(x => x && typeof x === 'object'), json: Array.isArray(j) ? null : Object.fromEntries(Object.entries(j).filter(([, v]) => !Array.isArray(v)).map(([k2, v]) => [k2, String(v).slice(0, 100)])) }; } catch (e) { return { rows: [] }; } };
    for (const acct of ['', 'cod']) { const cr = await srCreds(env, acct); if (!cr.pass || (acct === 'cod' && cr.acct !== 'cod')) continue;
      for (const op0 of ops) { const op = op0.split('#')[0], byWeb = op0.endsWith('#web'); if (byWeb && !webEx) continue; const b = elBlock(op); if (!b) { out.push({ op, acct: acct || 'normal', err: 'servis tanımında yok' }); continue; } const ps = fields(b);
        const val = (p) => { const n = p.name.toLowerCase(); if (/webpassword|websifre/.test(n)) return cr.web || cr.pass; if (/sifre|password|parola/.test(n)) return cr.pass; if (/websipariskodu/.test(n)) return byWeb ? webEx : ''; if (/kullanici|username/.test(n)) return cr.user || cr.cari; if (/cari|musterikod|kod$/.test(n) && !/takip|siparis|barkod/.test(n)) return cr.cari; if (/bas|ilk|start|from|baslangic/.test(n)) return fmt(op === 'KOdemeIslemleri' ? dK : d0, p); if (/bit|son|end|to$/.test(n)) return fmt(d1, p); if (/tarih|date/.test(n) || /date/i.test(p.type)) return fmt(d1, p); if (/boolean/i.test(p.type)) return 'false'; if (/int|decimal|double|long/i.test(p.type)) return '0'; return ''; };
        try { const t = await srCall(env, op, ps, val), P = parse(t), rows = P.rows, cols = [...new Set(rows.flatMap(x => Object.keys(x)))];
          out.push({ op: op + (byWeb ? ' (sipariş kodu ' + webEx + ' ile)' : op === 'KOdemeIslemleri' ? ' (son 30 gün)' : ''), json: P.json || null, acct: acct || 'normal', params: ps.map(p => p.name + ':' + p.type), n: rows.length, cols, sample: rows.slice(0, 2).map(x => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, (v && typeof v === 'object' ? JSON.stringify(v) : String(v)).slice(0, 60)]))), text: rows.length ? '' : (srText(t).slice(0, 300) || '(boş cevap)') }); }
        catch (e) { out.push({ op, acct: acct || 'normal', params: ps.map(p => p.name + ':' + p.type), err: String(e.message || e).slice(0, 300) }); } } }
    return json({ ok: true, from: d0.toISOString().slice(0, 10), to: d1.toISOString().slice(0, 10), webPass: !!(await srCreds(env, '')).web, out });
  }
  if (path === '/api/surat/diag') {
    const cr = await srCreds(env, body.acct === 'cod' ? 'cod' : ''), out = { creds: {}, tests: [], acct: cr.acct }; if (body.acct === 'cod' && cr.acct !== 'cod') return bad('Kapıda ödeme carisi kayıtlı değil.');
    const info = (x) => ({ len: x.length, space: /^\s|\s$/.test(x), nonAscii: /[^\x20-\x7e]/.test(x) });
    out.creds = { user: { ...info(cr.user), mask: cr.user.slice(0, 2) + '•••' + cr.user.slice(-2) }, cari: { ...info(cr.cari), mask: cr.cari.slice(0, 2) + '•••' + cr.cari.slice(-2) }, pass: info(cr.pass), web: cr.web ? info(cr.web) : null };
    out.rest = [];
    try { const q = await srQueryRest(cr, 'LHTEST0'); out.rest.push({ label: 'Takip sorgusu (yeni adres)', ok: !q.auth, msg: q.no ? 'Takip no: ' + q.no : (q.durum || '(boş cevap)') }); } catch (e) { out.rest.push({ label: 'Takip sorgusu (yeni adres)', ok: false, msg: e.cf ? 'Engellendi (Cloudflare)' : String(e.message || e).slice(0, 200) }); }
    try { const x = await srRest('GonderiyiKargoyaGonder', null, { KullaniciAdi: cr.user || cr.cari, Sifre: cr.pass, Gonderi: { KisiKurum: '', AliciAdresi: '', Il: '', Ilce: '', TelefonCep: '', KargoTuru: 3, OdemeTipi: 1, OzelKargoTakipNo: '', Adet: 1, BirimDesi: '1', BirimKg: '1', KapidanOdemeTahsilatTipi: 0, KapidanOdemeTutari: 0, TasimaSekli: 1, TeslimSekli: 1, GonderiSekli: 0, Pazaryerimi: 0, Iademi: 0 } }); const m = srRestMsg(x); out.rest.push({ label: 'Gönderi girişi (yeni adres, boş deneme — kayıt oluşmaz)', ok: !/001|018|[şs]ifre|s[öo]zle[şs]me/i.test(m), msg: m }); } catch (e) { out.rest.push({ label: 'Gönderi girişi (yeni adres)', ok: false, msg: e.cf ? 'Engellendi (Cloudflare)' : String(e.message || e).slice(0, 200) }); }
    /* Sürat'ın sunduğu bütün işlemler (sadece bilgi): eski servisin tanımı (WSDL) ve yeni adresin tanım sayfası okunur; fatura / ekstre gibi işlem var mı bakmak için */
    out.services = { soap: null, rest: null, restUrl: null };
    try { const r = await srFetch(SR_URL + '?WSDL'); const w = r.ok ? await r.text() : ''; out.services.soap = w ? [...new Set([...w.matchAll(/<(?:\w+:)?operation\s+name="(\w+)"/g)].map(m => m[1]))].sort() : { err: 'HTTP ' + r.status }; } catch (e) { out.services.soap = { err: String(e.message || e).slice(0, 120) }; }
    for (const u of ['https://api01.suratkargo.com.tr/swagger/v1/swagger.json', 'https://api01.suratkargo.com.tr/swagger/docs/v1', 'https://api01.suratkargo.com.tr/api/swagger.json']) { try { const r = await srFetch(u, { method: 'GET', headers: { accept: 'application/json' } }); if (!r.ok) continue; const j = await r.json(); const P = Object.keys(j.paths || {}); if (P.length) { out.services.rest = P.sort(); out.services.restUrl = u; break; } } catch (e) {} }
    if (body.quick !== false && out.rest.every(t => t.ok)) return json(out); /* yeni adres çalışıyorsa eski adres denenmez */
    let sc; try { sc = await srSchema(env, true); out.schema = { ns: sc.ns, create: (sc.alts || []).map(a => a.method + '(' + a.params.map(p => p.name).join(', ') + ')'), query: sc.query ? sc.query.method + '(' + sc.query.params.map(p => p.name).join(', ') + ')' : null, ops: sc.ops }; } catch (e) { out.schema = { err: String(e.message || e) }; return json(out); }
    const tries = [['Cari kodu + şifre', { ...cr, cari: cr.cari, web: '' }]];
    if (cr.user && cr.user !== cr.cari) tries.push(['Kullanıcı adı + şifre', { ...cr, cari: cr.user, web: '' }]);
    if (cr.web) tries.push(['Cari kodu + web servis şifresi', { ...cr, web: cr.web }]);
    // Liste: her iki şifreyle; gönderi girişi: boş gönderiyle (şifre doğruysa Sürat alan hatası verir, kayıt oluşmaz)
    out.lists = []; for (const [label, c2] of [['Cari kodu + gönderim şifresi', { ...cr, web: '' }], ['Cari kodu + web servis şifresi', cr]]) { if (label.includes('web') && !cr.web) continue; try { const L = await srList(env, c2, 2); out.lists.push({ label, msg: L ? (L.rows.length && !L.mesaj ? `${L.rows.length} gönderi` : (L.mesaj || L.text || `${L.rows.length} satır`)) : 'işlem yok' }); } catch (e) { out.lists.push({ label, msg: String(e.message || e) }); } }
    out.listParams = ((sc.lists || {}).CariKoduveSifre || []).map(p => p.name + ':' + p.type);
    out.create = []; for (const a of (sc.alts || [])) { for (const [label, u] of [['kullanıcı adı', cr.user], ['cari kodu', cr.cari]].filter((x, i, arr) => i === 0 || x[1] !== arr[0][1])) { try { const t = await srCall(env, a.method, a.params, p => p.tns ? null : /kullanici|cari/i.test(p.name) ? u : /sifre|password/i.test(p.name) ? cr.pass : null); out.create.push({ label: `${a.method} (${label} + gönderim şifresi)`, msg: srText(t).slice(0, 200) || '(boş)' }); } catch (e) { out.create.push({ label: a.method, msg: String(e.message || e) }); } } }
    try { const L = await srList(env, cr, 2); out.list = L ? { count: L.rows.length, mesaj: L.mesaj, text: L.text, sample: L.rows[0] || null, keys: L.rows[0] ? Object.keys(L.rows[0]) : [] } : { err: 'Listeleme işlemi yok' }; } catch (e) { out.list = { err: String(e.message || e) }; }
    for (const [label, c] of tries) { try { const q = await srQuery(env, c, 'LH0'); out.tests.push({ label, msg: q.durum || q.raw || '(boş cevap)' }); } catch (e) { out.tests.push({ label, msg: String(e.message || e) }); } }
    return json(out);
  }
  // Sürat eKargo "Gönderi Raporu → Excel'e aktar" dosyasındaki satırlarla eşleştir; takip no Shopify'a işlenir
  if (path === '/api/surat/report') {
    const rows = (Array.isArray(body.rows) ? body.rows : []).slice(0, 3000).filter(r => r && typeof r === 'object');
    if (!rows.length) return bad('Dosyada satır bulunamadı.');
    // Sürat cari hesabı: rapordaki her gönderi (ücret, kapıda tahsilat, tahsil edildi mi) saklanır
    { const st = []; for (const m of rows) { const tn = srRowTrack(m); if (!tn) continue; const E = Object.entries(m).map(([k, v]) => [srNorm(k), String(v ?? '').trim()]), get = (re) => { const x = E.find(([k]) => re.test(k)); return x ? x[1] : ''; }, num = (t) => { const n = Number(String(t).replace(',', '.')); return Number.isFinite(n) ? n : 0; };
        const fd = get(/^FATURATARIHI$/), day = /^\d{4}-\d{2}-\d{2}/.test(fd) ? fd.slice(0, 10) : (/^(\d{2})\.(\d{2})\.(\d{4})/.exec(fd) || []).slice(1).reverse().join('-') || null, coll = /^(EVET|E|1|TRUE)$/.test(srNorm(get(/^TAHSILEDILDIMI$/)));
        st.push(env.DB.prepare('INSERT INTO sr_rows(takip, day, alici, fee, cod, collected, coll_amt, iade, durum, at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10) ON CONFLICT(takip) DO UPDATE SET day=COALESCE(excluded.day, sr_rows.day), fee=excluded.fee, cod=excluded.cod, collected=excluded.collected, coll_amt=excluded.coll_amt, iade=excluded.iade, durum=excluded.durum, at=excluded.at')
          .bind(tn, day, get(/^ALICI$/).slice(0, 80), num(get(/^TUTAR$/)), num(get(/^KAPIDANTAHSILATTUTARI$/)), coll ? 1 : 0, num(get(/^TAHSILATTUTARI$/)), get(/^IADEDURUM$/).slice(0, 20), (get(/^TESLIMATDURUM$/) || get(/^BULUNDUGUYER$/)).slice(0, 60), iso())); }
      for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90)); }
    const cr = await srCreds(env), c = await shCreds(env); let crCod = null;
    const { results } = await env.DB.prepare(`SELECT * FROM sr_ship s WHERE at > ?1 AND COALESCE(mode,'') <> 'manual' AND at = (SELECT MAX(at) FROM sr_ship t WHERE t.gid = s.gid)`).bind(iso(Date.now() - 30 * 86400000)).all();
    const out = [], miss = [], fixed = []; let already = 0;
    const costSt = [];
    const taken = new Map(); { const T = (await env.DB.prepare(`SELECT tracking, gid FROM sr_ship WHERE COALESCE(tracking,'') <> ''`).all()).results; for (const t of T) if (!taken.has(t.tracking)) taken.set(t.tracking, t.gid); }
    for (const r of results) { let m = srByTrack(rows, r.tracking) || srMatch(rows, r); if (m && taken.has(srRowTrack(m)) && taken.get(srRowTrack(m)) !== r.gid) m = null; /* aynı alıcının eski gönderisi: başka siparişin takip no'su bağlanmaz */ const tn = m && srRowTrack(m);
      if (m) { const g = srPick(m); if (g.cost !== null || g.undelivered) costSt.push(env.DB.prepare('INSERT INTO sr_cost(no, tracking, cost, desi, cod_amount, undelivered, durum, teslim, at, planned) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10) ON CONFLICT(no) DO UPDATE SET planned=excluded.planned, tracking=CASE WHEN sr_cost.ret_real=1 THEN sr_cost.tracking ELSE excluded.tracking END, cost=CASE WHEN sr_cost.ret_real=1 THEN sr_cost.cost ELSE COALESCE(excluded.cost, sr_cost.cost) END, desi=COALESCE(excluded.desi, sr_cost.desi), cod_amount=CASE WHEN sr_cost.ret_real=1 THEN sr_cost.cod_amount ELSE excluded.cod_amount END, undelivered=CASE WHEN sr_cost.ret_real=1 THEN 1 ELSE excluded.undelivered END, durum=excluded.durum, teslim=excluded.teslim, at=excluded.at').bind(String(r.order_no || '').replace(/\D/g, ''), tn || null, g.cost, g.desi, g.cod, g.undelivered ? 1 : 0, g.durum, g.teslim, iso(), g.planned || null)); }
      if (!tn) { if (!r.fulfilled_at) miss.push(r.order_no); continue; }
      if (r.fulfilled_at) { // zaten kargolandı: numara farklıysa (eski hatalı okuma) düzelt
        if (r.tracking === tn) { already++; continue; }
        try { if (shConfigured(c) && !kbIsGid(r.gid)) await shFixTracking(env, c, r.gid, tn); await env.DB.prepare('UPDATE sr_ship SET tracking=?2, track_msg=?3, track_at=?4 WHERE ref=?1').bind(r.ref, tn, 'Sürat raporundan düzeltildi (önceki: ' + (r.tracking || '-') + ')', iso()).run(); fixed.push(r.order_no); out.push({ ref: r.ref, tracking: tn, fulfilled: true, fixed: true }); }
        catch (e) { out.push({ ref: r.ref, tracking: tn, err: String(e.message || e) }); } continue; }
      r.tracking = tn; r.track_msg = srRowState(m) || 'Sürat raporundan';
      try { out.push(await srTrackOne(env, r, (r.acct === 'cod' ? (crCod = crCod || await srCreds(env, 'cod')) : cr), c)); } catch (e) { out.push({ ref: r.ref, tracking: tn, err: String(e.message || e) }); } }
    // Elle "Kayıtlı"ya alınmış ve takip no'su girilmiş siparişler: sadece takip numarasıyla eşleşir; yalnızca Sürat ücret/tahsilat/desi verisi alınır (Shopify'a dokunulmaz)
    { const { results: man } = await env.DB.prepare(`SELECT * FROM sr_ship s WHERE at > ?1 AND mode = 'manual' AND COALESCE(tracking,'') <> '' AND at = (SELECT MAX(at) FROM sr_ship t WHERE t.gid = s.gid)`).bind(iso(Date.now() - 30 * 86400000)).all();
      for (const r of man) { const m = srByTrack(rows, r.tracking); if (!m) continue; const g = srPick(m), tn = srRowTrack(m) || r.tracking; if (g.cost === null && !g.undelivered) continue;
        costSt.push(env.DB.prepare('INSERT INTO sr_cost(no, tracking, cost, desi, cod_amount, undelivered, durum, teslim, at, planned) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10) ON CONFLICT(no) DO UPDATE SET planned=excluded.planned, tracking=CASE WHEN sr_cost.ret_real=1 THEN sr_cost.tracking ELSE excluded.tracking END, cost=CASE WHEN sr_cost.ret_real=1 THEN sr_cost.cost ELSE COALESCE(excluded.cost, sr_cost.cost) END, desi=COALESCE(excluded.desi, sr_cost.desi), cod_amount=CASE WHEN sr_cost.ret_real=1 THEN sr_cost.cod_amount ELSE excluded.cod_amount END, undelivered=CASE WHEN sr_cost.ret_real=1 THEN 1 ELSE excluded.undelivered END, durum=excluded.durum, teslim=excluded.teslim, at=excluded.at').bind(String(r.order_no || '').replace(/\D/g, ''), tn, g.cost, g.desi, g.cod, g.undelivered ? 1 : 0, g.durum, g.teslim, iso(), g.planned || null)); } }
    for (let i = 0; i < costSt.length; i += 90) await env.DB.batch(costSt.slice(i, i + 90));
    if (costSt.length) await env.DB.batch([env.DB.prepare('DELETE FROM daily_stats WHERE day >= ?1').bind('2026-10-17'), setStmt(env, 'home_cache', ''), REV(env)]);
    return json({ ok: true, costs: costSt.length, undelivered: 0, rows: rows.length, pending: results.filter(r => !r.fulfilled_at).length, tracked: out.filter(x => !x.fixed).length, fulfilled: out.filter(x => x.fulfilled && !x.fixed).length, fixed: fixed.length, fixedList: fixed.slice(0, 30), already, errs: out.filter(x => x.err).map(x => x.ref + ': ' + x.err).slice(0, 3), miss: miss.slice(0, 30), items: out });
  }
  if (path === '/api/surat/mode') { await env.DB.batch([setStmt(env, 'sr_mode', body.api ? 'api' : 'excel'), setStmt(env, 'sr_block_until', '0'), setStmt(env, 'sr_track_err', '')]); return json({ ok: true }); }
  if (path === '/api/surat/trackall') { try { const r = await srTrackPending(env, 60); if (!r) return bad('Sürat bağlantısı yok: Bağlantılar → Sürat Kargo\'da cari kodu ve şifreyi gir.'); return json({ ok: true, r }); } catch (e) { return bad(String(e.message || e)); } }
  if (path === '/api/surat/live') { // Tek gönderinin Sürat'taki anlık durumu (Takip düğmesi)
    const gid = String(body.gid || ''); const row = await env.DB.prepare(`SELECT * FROM sr_ship WHERE gid=?1 ORDER BY at DESC LIMIT 1`).bind(gid).first(); if (!row) return bad('Gönderi bulunamadı.');
    const crs = { '': await srCreds(env, ''), cod: await srCreds(env, 'cod') }, cr = crs[row.acct === 'cod' ? 'cod' : '']; let L = null, q = null, err = '';
    try { q = await srLiveQuery(env, row, crs, 10); if (q && (q.no || q.durum)) L = srLiveFromQuery(q); } catch (e) { err = String(e.message || e).slice(0, 200); }
    const wl = [];
    if ((!L || !L.durum || /kabul bekleniyor/i.test(L.durum)) && row.tracking) { let hit = false; for (const [acct, c] of [['', crs['']], ['cod', crs.cod]]) { if (hit || !c.pass || (acct === 'cod' && c.acct !== 'cod')) continue; for (const all of [false, true]) { if (hit) break; try { const t = Date.parse(row.fulfilled_at || row.at) || Date.now(), end = Math.min(Date.now(), t + 3 * 86400000), W = await srList(env, c, 6, end, all); const m = W && W.rows && W.rows.find(x => Object.values(x).some(v => String(v).trim() === String(row.tracking)));
        wl.push({ acct: acct || 'normal', all, end: trDay(end), n: W && W.rows ? W.rows.length : 0, mesaj: W && W.mesaj, found: !!m }); if (m) { L = srLiveFromRow(m); hit = true; } } catch (e) { wl.push({ acct: acct || 'normal', all, err: String(e.message || e).slice(0, 100) }); } } } }
    if ((!L || !L.durum || /kabul bekleniyor/i.test(L.durum)) && row.tracking) { try { const Ls = await srList(env, cr, 6); const m = Ls && Ls.rows && (Ls.rows.find(x => Object.values(x).some(v => String(v).trim() === String(row.tracking))) || srMatch(Ls.rows, row)); if (m) L = srLiveFromRow(m); } catch (e) { if (!L) err = err || String(e.message || e).slice(0, 200); } }
    if (L) { await srLiveSave(env, row.ref, L); await env.DB.batch([REV(env)]); }
    return json({ ok: true, ref: row.ref, tracking: row.tracking || (q && q.no) || '', live: L, wl, err, tutar: q && q.tutar, desi: q && q.desi });
  }
  if (path === '/api/surat/autotrack') {
    // Açık uygulama dakikada bir çağırır: istek kullanıcıya yakın (Türkiye) sunucuda çalışır. Zamanlanmış çalışma yurtdışı sunucuda kalabildiği için Sürat'ın Cloudflare'ı onu engelliyor
    const t0 = Date.now(), s = await getSettings(env, ['sr_track_busy', 'run_sr_app_at', 'sr_cari', 'sr_pass']); if (!s.sr_pass && !env.SURAT_SIFRE) return json({ ok: true, skip: 'surat yok' });
    if (t0 - (Number(s.run_sr_app_at) || 0) < 50000 || t0 - (Number(s.sr_track_busy) || 0) < 55000) return json({ ok: true, skip: 'yakın zamanda soruldu' });
    await env.DB.batch([setStmt(env, 'sr_track_busy', String(t0)), setStmt(env, 'run_sr_app_at', String(t0)), setStmt(env, 'run_sr_at', String(t0))]);
    let r = null; try { r = await srTrackPending(env, 150, t0 + 25000); } catch (e) { await setSetting(env, 'sr_track_err', iso() + ' · ' + String(e && e.message || e).slice(0, 200)); } finally { await setSetting(env, 'sr_track_busy', '0'); }
    try { if (Date.now() - t0 < 30000) await srGkdSync(env, t0); } catch (e) {}
    try { await srRetFromOut(env); } catch (e) { await setSetting(env, 'sr_retout_err', iso() + ' · ' + String(e && e.message || e).slice(0, 200)); }
    /* Sürat iadeleri: depoya ulaşmamış ve 30 dakikadır sorulmamış olanlar, dakikada en çok 4 tane (sadece durum gösterimi) */
    try { const { results: RR } = await env.DB.prepare(`SELECT r.* FROM sr_ret r WHERE COALESCE(r.web,'') <> '' AND r.live_teslim IS NULL AND NOT EXISTS (SELECT 1 FROM sr_ret_in i WHERE i.takip = r.takip) AND (r.live_at IS NULL OR r.live_at < ?1) ORDER BY COALESCE(r.live_at,'') LIMIT 4`).bind(iso(Date.now() - 30 * 60000)).all();
      for (const x of RR) { if (Date.now() - t0 > 40000) break; try { await srRetLive(env, x); } catch (e) {} } if (RR.length) await env.DB.batch([REV(env)]); } catch (e) {}
    return json({ ok: true, checked: r ? r.checked : 0, tracked: r ? r.tracked : 0, ms: Date.now() - t0 });
  }
  if (path === '/api/surat/track') {
    const acctRow = await env.DB.prepare('SELECT acct FROM sr_ship WHERE gid=?1 ORDER BY at DESC LIMIT 1').bind(String(body.gid || '')).first(), acct = acctRow && acctRow.acct || '';
    if (body.number === undefined) { const cr1 = await srCreds(env, acct), row1 = await env.DB.prepare('SELECT * FROM sr_ship WHERE gid=?1 ORDER BY at DESC LIMIT 1').bind(String(body.gid || '')).first();
      if (row1 && !row1.tracking && row1.mode === 'api' && cr1.user) { try { const fb = await srFetchBarcode(env, cr1, row1.ref); if (fb.barcode) { row1.tracking = fb.barcode; row1.track_msg = 'Sürat barkodu'; return json({ ok: true, r: await srTrackOne(env, row1, cr1, await shCreds(env)) }); } } catch (e) {} } } // barkod yoksa liste ve takip sorgusuyla devam
    if (body.number === undefined) { const cr0 = await srCreds(env, acct), row0 = await env.DB.prepare('SELECT * FROM sr_ship WHERE gid=?1 ORDER BY at DESC LIMIT 1').bind(String(body.gid || '')).first();
      if (row0 && !row0.tracking && cr0.cari) { try { const L = await srList(env, cr0, 6), olds = (await env.DB.prepare(`SELECT ref FROM sr_ship WHERE gid=?1 AND COALESCE(mode,'') <> 'manual' ORDER BY at DESC LIMIT 5`).bind(row0.gid).all()).results.map(x => x.ref);
        let m = null; for (const r0 of olds) { m = L && srMatch(L.rows, { ...row0, ref: r0 }); if (m && srRowTrack(m)) break; } const tn = m && srRowTrack(m); if (tn) { row0.tracking = tn; row0.track_msg = srRowState(m) || 'Sürat listesinden'; return json({ ok: true, r: await srTrackOne(env, row0, cr0, await shCreds(env)) }); } } catch (e) {} } }
    const cr = await srCreds(env, acct); if (!cr.cari || !cr.pass) return bad('Sürat Kargo bağlı değil.');
    const row = await env.DB.prepare('SELECT * FROM sr_ship WHERE gid=?1 ORDER BY at DESC LIMIT 1').bind(String(body.gid || '')).first(); if (!row) return bad('Bu siparişin Sürat barkodu yok.');
    if (body.number !== undefined) { const n = String(body.number || '').toLocaleUpperCase('tr').replace(/[^A-Z0-9]/g, ''); if (n.length < 8 || (n.match(/\d/g) || []).length < 6) return bad('Takip numarası en az 8 karakter olmalı (Sürat eKargo\'daki "Kargo Takip No").');
      if (row.fulfilled_at) { const c0 = await shCreds(env); try { if (shConfigured(c0) && !kbIsGid(row.gid)) await shFixTracking(env, c0, row.gid, n); await env.DB.prepare('UPDATE sr_ship SET tracking=?2, track_msg=?3, track_at=?4 WHERE ref=?1').bind(row.ref, n, 'Elle düzeltildi (önceki: ' + (row.tracking || '-') + ')', iso()).run(); return json({ ok: true, r: { ref: row.ref, tracking: n, fulfilled: true, fixed: true } }); } catch (e) { return bad(String(e.message || e)); } }
      row.tracking = n; row.track_msg = 'Elle girildi'; }
    try { return json({ ok: true, r: await srTrackOne(env, row, cr, await shCreds(env)) }); } catch (e) { return bad(String(e.message || e)); }
  }
  if (path === '/api/surat/disconnect') { await env.DB.batch([setStmt(env, 'sr_cari', ''), setStmt(env, 'sr_user', ''), setStmt(env, 'sr_pass', ''), setStmt(env, 'sr_web', '')]); return json({ ok: true }); }
  if (path === '/api/surat/schema') { try { const sc = await srSchema(env, true); return json({ ok: true, method: sc.method, fields: sc.gonderi.fields.map(f => f.name + (f.min ? '*' : '')) }); } catch (e) { return bad(String(e.message || e)); } }
  // Sürat Excel: yüklenmeyi bekleyen (ya da son 7 günün) gönderileri; indirildikten sonra işaretlenir
  if (path === '/api/surat/export') {
    const all = !!body.all;
    const { results } = await env.DB.prepare(`SELECT ref, gid, order_no, adet, desi, addr, lines, at, exported_at, acct FROM sr_ship s WHERE COALESCE(mode,'excel')='excel' AND at = (SELECT MAX(at) FROM sr_ship t WHERE t.gid = s.gid) AND ${all ? 'at > ?1' : 'exported_at IS NULL AND at > ?1'} ORDER BY at`).bind(iso(Date.now() - (all ? 7 : 30) * 86400000)).all();
    return json({ ok: true, ships: results.map(r => ({ ...r, addr: JSON.parse(r.addr || '{}'), lines: JSON.parse(r.lines || '[]') })) });
  }
  if (path === '/api/surat/printed') { // etiket yazdırıldı (Sürat yazdırıldı sekmesi) / geri al
    const refs = (Array.isArray(body.refs) ? body.refs : []).map(String).slice(0, 500); if (!refs.length) return json({ ok: true });
    const at = body.printed === false ? null : iso(), st = refs.map(r => env.DB.prepare('UPDATE sr_ship SET printed_at=?2 WHERE ref=?1').bind(r, at));
    for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
    return json({ ok: true, at });
  }
  if (path === '/api/surat/exported') {
    const refs = (Array.isArray(body.refs) ? body.refs : []).map(String).slice(0, 500); if (!refs.length) return json({ ok: true });
    const now = iso(); const st = refs.map(r => env.DB.prepare('UPDATE sr_ship SET exported_at=COALESCE(exported_at, ?2) WHERE ref=?1').bind(r, now));
    for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
    return json({ ok: true, at: now });
  }
  // Kayıtlı → bekleyen: siparişin Sürat barkodu kaydı silinir (etiket kullanılmayacaksa)
  if (path === '/api/surat/mark') {
    // Elle "Kayıtlı"ya al: Sürat barkodu oluşturulmadan sipariş Kayıtlı sekmesine geçer (başka yolla gönderildi vb.); "Bekleyene geri al" ile geri döner
    const L = (Array.isArray(body.orders) ? body.orders : []).filter(x => shOrKbGid(String(x.gid || ''))).slice(0, 300); if (!L.length) return bad('Sipariş seçilmedi.');
    const at = iso(), st = L.map(x => env.DB.prepare(`INSERT OR IGNORE INTO sr_ship(ref, gid, order_no, adet, desi, addr, lines, msg, at, mode, exported_at) VALUES(?1,?2,?3,0,0,'{}','[]',?4,?5,'manual',?5)`).bind('EL' + String(x.gid).replace(/\D/g, ''), x.gid, String(x.name || '').slice(0, 40), 'Elle kayıtlıya alındı', at));
    for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
    return json({ ok: true, n: L.length, ships: L.map(x => ({ ref: 'EL' + String(x.gid).replace(/\D/g, ''), gid: x.gid, order_no: x.name, adet: 0, desi: 0, addr: {}, lines: [], msg: 'Elle kayıtlıya alındı', at, mode: 'manual', exported_at: at })) });
  }
  if (path === '/api/surat/unship') {
    const gid = String(body.gid || ''); if (!gid) return bad('Sipariş bulunamadı.');
    const f = await env.DB.prepare('SELECT 1 FROM sr_ship WHERE gid=?1 AND fulfilled_at IS NOT NULL').bind(gid).first();
    if (f) return bad(kbIsGid(gid) ? 'Bu siparişin Sürat takip numarası geldi (kargoya verildi); geri alınamaz.' : "Bu sipariş Shopify'da kargolandı olarak işlendi; geri alınamaz.");
    // Web servisiyle Sürat'a gönderilmiş kayıtlar Sürat'ta da geri çekilir; çekilemezse yine de bekleyene alınır, uyarı döner
    const { results: rows } = await env.DB.prepare(`SELECT ref, acct, tracking, order_no FROM sr_ship WHERE gid=?1 AND mode='api'`).bind(gid).all(), warn = [], replies = [];
    let cancelled = 0; for (const x of rows) { try { const r = await srCancelRest(await srCreds(env, x.acct || ''), x.ref); if (r.ok) cancelled++; replies.push({ ref: x.ref, ok: r.ok, msg: r.msg }); if (!r.ok) warn.push(`${x.ref}: ${r.msg}`); } catch (e) { const m = String(e.message || e).slice(0, 200); replies.push({ ref: x.ref, ok: false, msg: m }); warn.push(`${x.ref}: ${m}`); } }
    if (replies.length) await setSetting(env, 'sr_cancel_last', JSON.stringify({ at: iso(), gid, replies }).slice(0, 2000)); // son iptal cevabı (teşhis için)
    await env.DB.prepare('DELETE FROM sr_ship WHERE gid=?1').bind(gid).run();
    { const kid = kpIdOf(gid); if (kid && env.KDB) { const ko = await env.KDB.prepare('SELECT status FROM orders WHERE id=?1').bind(kid).first(); if (ko && ko.status === 'kargoda') { const ts = new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
      await env.KDB.batch([env.KDB.prepare(`UPDATE orders SET status='hazirlaniyor', status_date=?2, bk_id=NULL, bk_status=NULL, tracking_no='' WHERE id=?1`).bind(kid, ts.slice(0, 10)), env.KDB.prepare('INSERT INTO order_log(order_id, ts, from_status, to_status) VALUES(?1,?2,?3,?4)').bind(kid, ts, 'kargoda', 'hazirlaniyor')]); } } }
    return json({ ok: true, cancelled, warn, replies, sent: rows.length });
  }
  // ---------- Yeni Shopify siparişi (elle) ----------
  if (path === '/api/shorder/products') {
    const q = String(body.q || '').trim().slice(0, 60); if (q.length < 2) return json({ items: [] });
    const like = '%' + q.replace(/[%_]/g, '') + '%', low = '%' + q.toLocaleLowerCase('tr').replace(/[%_]/g, '') + '%', up = '%' + q.toLocaleUpperCase('tr').replace(/[%_]/g, '') + '%';
    const { results } = await env.DB.prepare(`SELECT l.ext, l.name, l.sku, l.image, l.factor, p.code, p.qty FROM listings l LEFT JOIN products p ON p.key=l.pkey WHERE l.channel='shopify' AND (l.name LIKE ?1 OR l.name LIKE ?2 OR l.name LIKE ?3 OR l.sku LIKE ?1 OR p.code LIKE ?1 OR p.code LIKE ?3) ORDER BY l.name LIMIT 25`).bind(like, low, up).all();
    return json({ items: results });
  }
  if (path === '/api/shorder/create') {
    const c = await shCreds(env); if (!shConfigured(c)) return bad('Shopify bağlı değil.');
    const a = body.addr || {}, t = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n || 255);
    const items = (Array.isArray(body.items) ? body.items : []).filter(x => /^\d+$/.test(String(x.ext || '')) && Number(x.qty) > 0).slice(0, 50);
    if (!items.length) return bad('En az bir ürün ekle.');
    const first = t(a.firstName), last = t(a.lastName), phone = t(a.phone, 20);
    if (!first || !last) return bad('Ad ve soyad gerekli.'); if (!t(a.address1)) return bad('Adres gerekli.'); if (!t(a.city) || !t(a.province)) return bad('İl ve ilçe gerekli.');
    if (!/^\+905\d{9}$/.test(phone)) return bad('Telefon 05xx xxx xx xx biçiminde olmalı.');
    // Fiyat girilmeyen ürünlerde Shopify'daki satış fiyatı kullanılır
    let prices = {}; try { const d = await shGql(env, c, `query($ids:[ID!]!){nodes(ids:$ids){... on ProductVariant{id price}}}`, { ids: items.map(x => 'gid://shopify/ProductVariant/' + x.ext) }); for (const n of d.nodes || []) if (n && n.id) prices[shId(n.id)] = Number(n.price) || 0; } catch (e) { return bad(shAddrErr(e)); }
    const money = (v) => ({ shopMoney: { amount: String(Math.round(Number(v) * 100) / 100), currencyCode: 'TRY' } });
    const lineItems = items.map(x => { const pr = String(x.price ?? '').trim() !== '' ? Number(String(x.price).replace(',', '.')) : prices[String(x.ext)]; return { variantId: 'gid://shopify/ProductVariant/' + x.ext, quantity: Math.min(999, Math.max(1, parseInt(x.qty, 10) || 1)), ...(Number.isFinite(pr) && pr >= 0 ? { priceSet: money(pr) } : {}) }; });
    const ma = { firstName: first, lastName: last, address1: t(a.address1), address2: t(a.address2), city: t(a.city), provinceCode: t(a.provinceCode, 10) || undefined, countryCode: 'TR', zip: t(a.zip, 10) || undefined, phone };
    const ship = Number(String(body.shipping ?? '').replace(',', '.'));
    const total = lineItems.reduce((s2, l) => s2 + (l.priceSet ? Number(l.priceSet.shopMoney.amount) * l.quantity : 0), 0) + (ship > 0 ? ship : 0);
    const paid = body.paid !== false;
    const order = { lineItems, shippingAddress: ma, billingAddress: ma, phone, currency: 'TRY', financialStatus: paid ? 'PAID' : 'PENDING', sourceName: 'Lilya Backstage', tags: ['Backstage'], note: t(body.note, 1000) || undefined,
      ...(t(a.email) ? { email: t(a.email), customer: { toUpsert: { firstName: first, lastName: last, email: t(a.email) } } } : {}),
      ...(ship > 0 ? { shippingLines: [{ title: 'Kargo', priceSet: money(ship) }] } : {}),
      ...(paid && total > 0 ? { transactions: [{ kind: 'SALE', status: 'SUCCESS', gateway: body.gateway === 'havale' ? 'Havale/EFT' : 'manual', amountSet: money(total) }] } : {}) };
    try {
      const r = await shGql(env, c, `mutation($order:OrderCreateOrderInput!,$options:OrderCreateOptionsInput){orderCreate(order:$order,options:$options){order{id name}userErrors{field message}}}`,
        { order, options: { inventoryBehaviour: 'DECREMENT_IGNORING_POLICY', sendReceipt: !!body.sendReceipt } });
      const ue = r.orderCreate.userErrors || []; if (ue.length) return bad('Shopify kabul etmedi: ' + ue.map(e => e.message).join(' · '));
      const o = r.orderCreate.order;
      try { await syncShopifyOrders(env, { pages: 1 }); } catch (e) {} // stok hemen düşsün
      return json({ ok: true, order: o });
    } catch (e) { return bad(shAddrErr(e)); }
  }
  if (path === '/api/surat/ship') {
    // Varsayılan: Excel ile (Sürat eKargo → Gönderi Girişi Excel). Web servis yalnız sr_mode=api ise kullanılır.
    const cr = await srCreds(env), apiMode = (await getSetting(env, 'sr_mode')) === 'api' && cr.user && cr.pass;
    const gid = String(body.gid || ''); if (!shOrKbGid(gid)) return bad('Sipariş bulunamadı.'); const kb = kbIsGid(gid), kpId = kpIdOf(gid); if (kb && !kpId) return bad('Eski Kristal Bardak kayıtları Backstage\'den gönderilmiyor.');
    let kpO = null; if (kpId) { const g0 = await env.KDB.prepare('SELECT qty_elmas, qty_kristal FROM orders WHERE id=?1').bind(kpId).first(); if (g0) { body.adet = Math.max(1, Math.ceil(((g0.qty_elmas || 0) + (g0.qty_kristal || 0)) / 12)); body.desi = '5'; } }
    if (kpId) { if ((await kpOwner(env)) !== 'backstage') return bad('Geçiş yapılmadı: Kristal Bardak barkodu şimdilik Kristal Panel\'den basılıyor.');
      kpO = await env.KDB.prepare('SELECT * FROM orders WHERE id=?1').bind(kpId).first(); if (!kpO) return bad('Sipariş bulunamadı.'); if (!['yeni', 'hazirlaniyor'].includes(kpO.status)) return bad('Bu sipariş zaten kargoya verilmiş ya da iptal edilmiş.'); }
    const c = await shCreds(env); if (!kb && !shConfigured(c)) return bad('Shopify bağlı değil.');
    const adet = Math.max(1, Math.min(50, parseInt(body.adet, 10) || 1)), desi = Math.max(0.5, Math.min(300, Number(String(body.desi || cr.desi).replace(',', '.')) || cr.desi));
    let o, kbD = null; if (kpO) { kbD = { ad: kpO.customer_name, telefon: kpO.phone, il: kpO.city, ilce: kpO.district, adres: kpO.address, elmas: kpO.qty_elmas || 0, kristal: kpO.qty_kristal || 0, tutar: kpO.free_reason ? 0 : kpO.amount_tl, onay: 1 };
      o = { id: gid, name: 'KB' + (KP_OFF + kpId), email: '', phone: '', cancelledAt: kpO.status === 'iptal' ? 1 : null, shippingAddress: kbShAddr(kbD), lineItems: { nodes: [] }, totalPriceSet: { shopMoney: { amount: kbD.tutar } } }; }
    else if (kb) { const x = await env.DB.prepare('SELECT * FROM kb_orders WHERE no=?1 AND COALESCE(test,0)=0').bind(gid.slice(3)).first(); if (!x) return bad('Sipariş bulunamadı.'); kbD = JSON.parse(x.data || '{}'); if (!kbD.onay) return bad('Önce siparişi onayla (Sürat Sorunlu → Onayla).');
      o = { id: gid, name: x.no, email: '', phone: '', cancelledAt: x.cancelled_at, shippingAddress: kbShAddr(kbD), lineItems: { nodes: [] }, totalPriceSet: { shopMoney: { amount: x.tutar } } }; }
    else try { o = (await shGql(env, c, SR_ORDER_Q, { id: gid })).order; } catch (e) { return bad(shAddrErr(e)); }
    if (!o) return bad('Sipariş Shopify\'da bulunamadı.'); if (o.cancelledAt) return bad('Sipariş iptal edilmiş.');
    const a = o.shippingAddress || {};
    const name = `${a.firstName || ''} ${a.lastName || ''}`.replace(/\s+/g, ' ').trim() || (a.company || '');
    const tel = (() => { let d = String(a.phone || o.phone || '').replace(/\D/g, ''); if (d.startsWith('90') && d.length === 12) d = d.slice(2); if (d.startsWith('0') && d.length === 11) d = d.slice(1); return d; })();
    const adres = [a.address1, a.address2].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
    const miss = [!name && 'ad soyad', !adres && 'adres', !a.city && 'ilçe', !a.province && 'il', !/^5\d{9}$/.test(tel) && 'cep telefonu'].filter(Boolean);
    if (miss.length) return bad('Adreste eksik var: ' + miss.join(', ') + (kb ? '. Önce adresi düzeltip kaydet.' : '. Önce adresi düzeltip Shopify\'a kaydet.'));
    // Kendi barkodumuz: LH + sipariş no (aynı sipariş için yeniden oluşturulursa sonuna B, C… eklenir)
    const base = (kb ? 'KB' : 'LH') + String(o.name || '').replace(/\D/g, '');
    const prev = (await env.DB.prepare(`SELECT ref FROM sr_ship WHERE gid=?1 AND COALESCE(mode,'') <> 'manual'`).bind(gid).all()).results.map(r => r.ref); // elle kayıtlıya alınan (barkodsuz) satır sayılmaz
    if (prev.length && !body.again) return bad('Bu siparişin Sürat barkodu zaten var: ' + prev[prev.length - 1]);
    let ref = base; for (let k = 0; prev.includes(ref) && k < 25; k++) ref = base + String.fromCharCode(66 + k);
    const lines = ((o.lineItems || {}).nodes || []).filter(l => Number(l.unfulfilledQuantity) > 0);
    const lm = await listingMap(env, 'shopify', lines.map(l => shId(l.variant && l.variant.id)).filter(Boolean));
    const codes = new Map((await selectIn(env, 'SELECT key, code FROM products', 'key', [...new Set([...lm.values()].map(v => v.pkey).filter(Boolean))])).map(r => [r.key, r.code]));
    let L = lines.map(l => { const m = lm.get(shId(l.variant && l.variant.id)); return { name: l.name, sku: l.sku || '', qty: Number(l.unfulfilledQuantity) || Number(l.quantity) || 1, code: m ? codes.get(m.pkey) || '' : '', factor: m ? m.factor : 1, unit: Number(((l.discountedUnitPriceAfterAllDiscountsSet || {}).shopMoney || {}).amount) || 0, image: (l.image || {}).url || '' }; });
    if (kpO) { const cs = new Map((await selectIn(env, 'SELECT key, code, image FROM products', 'key', [KP_PKEY.elmas, KP_PKEY.kristal])).map(r => [r.key, r])), tq = (kbD.elmas || 0) + (kbD.kristal || 0);
      L = [['elmas', 'Kristal Bardak - Elmas'], ['kristal', 'Kristal Bardak - Kristal']].filter(([k]) => kbD[k] > 0).map(([k, n]) => { const p = cs.get(KP_PKEY[k]) || {}; return { name: n, sku: k === 'elmas' ? 'KB-ELMAS' : 'KB-KRISTAL', qty: kbD[k], code: p.code || '', factor: 1, unit: tq ? r2((Number(kbD.tutar) || 0) / tq) : 0, image: p.image || '' }; }); }
    else if (kb) { const pk = await kbProducts(env), cs = new Map((await selectIn(env, 'SELECT key, code, image FROM products', 'key', [pk.elmas, pk.kristal])).map(r => [r.key, r]));
      const tq = kbItems(kbD).reduce((t, i) => t + i.q, 0); L = kbItems(kbD).map(i => { const p = cs.get(pk[i.k]) || {}; return { name: i.n, sku: i.k === 'elmas' ? 'KB-ELMAS' : 'KB-KRISTAL', qty: i.q, code: p.code || '', factor: 1, unit: tq ? r2((Number(kbD.tutar) || 0) / tq) : 0, image: p.image || '' }; }); }
    const icerik = L.map(l => `${l.qty}x ${l.code || l.sku || l.name}`).join(', ').slice(0, 100);
    // Kapıda ödeme: Shopify'daki ödeme yönteminden; formda değiştirildiyse o geçerli
    const cd = kb ? { tip: 1, amt: r2(Number(kbD.tutar) || 0) } : shCod(o); let codTip = cd.tip, cod = cd.amt; // Kristal Bardak: her zaman kapıda nakit, tutar = sipariş tutarı
    if (body.codTip != null) { codTip = [0, 1, 2].includes(Number(body.codTip)) ? Number(body.codTip) : cd.tip; const t = String(body.cod ?? cod).trim(); cod = codTip ? r2(Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t) || 0) : 0; }
    if (kb) { codTip = 1; if (!(cod > 0)) cod = cd.amt; } // Kristal Bardak: kapıda nakit
    if (kpO) { if (kpO.free_reason) { codTip = 0; cod = 0; } else { codTip = kpO.pay_type === 'kart' ? 2 : 1; cod = r2(Number(kpO.amount_tl) || 0); } } // telafi gönderimi: gönderici ödemeli (online cari)
    if (codTip && !(cod > 0)) return bad('Kapıda ödeme tutarı girilmeli.');
    const acct = codTip ? 'cod' : '', crS = await srCreds(env, acct); if (crS.pass) Object.assign(cr, crS); // kapıda ödemeli gönderi kapıda ödeme carisinden
    const g = { kisikurum: name, aliciadresi: adres, il: a.province, ilce: a.city, telefoncep: tel, telefonev: '', telefonis: '', email: o.email || '', alicikodu: '', kargoturu: 3, odemetipi: 1, adet, birimdesi: desi, desi, birimkg: 1, kg: 1, kargoicerigi: icerik, ozelkargotakipno: ref, referansno: ref, kapidanodemetahsilattipi: codTip, kapidanodemetutari: codTip ? cod : 0, ekhizmetler: '', sevkadresi: '', teslimsekli: 1, irsaliyeserino: codTip ? (kb ? 'KB' : 'LH') : '', irsaliyesirano: codTip ? String(o.name || '').replace(/\D/g, '') + (ref.length > base.length ? String(ref.charCodeAt(base.length) - 64) : '') : '' }; // Sürat: sıra no yalnız rakam (yeniden oluşturulanda B→2, C→3…) // kapıda ödemede Sürat irsaliye seri/sıra no istiyor
    const ref0 = ref; let res; if (apiMode) { try { for (let k = 0; ; k++) { try { res = await srSendRest(cr, g); break; } catch (e) { if (!e.dup || k >= 24) throw e; /* yeni harf: LH2509 → LH2509B → C… */ do { ref = base + String.fromCharCode(66 + (ref.length > base.length ? ref.charCodeAt(base.length) - 65 : 0)); } while (prev.includes(ref)); g.ozelkargotakipno = ref; g.referansno = ref; if (codTip) g.irsaliyesirano = String(o.name || '').replace(/\D/g, '') + String(ref.charCodeAt(base.length) - 64); } } try { const q = await srQueryRest(cr, ref); if (q.no) res.barcode = q.no; } catch (e) {} } catch (e) { if (!(e.cf || /fetch|network|timed? ?out|50\d/i.test(String(e.message)))) { await setSetting(env, 'sr_err', iso() + ' · ' + String(e.message || e).slice(0, 200)); return bad(String(e.message || e)); } } } /* yeni servis; yalnız ulaşılamazsa eski yol */
    if (res) {} else if (!apiMode) res = { msg: 'Sürat Excel dosyasına eklendi' }; else try { const sc = await srSchema(env, false), errs = []; for (const a of (sc.alts || [])) { try { res = await srSend(env, cr, g, a.method); if (!res.barcode && !/hata|olamaz|olmal|ge[cç]ersiz|a[sş]t[ıi]n[ıi]z|hatal/i.test(res.msg)) { // kabul edildi ama barkod dönmedi: Sürat barkodunu ayrıca iste (bizim ref, sonra sipariş no)
          let fb = await srFetchBarcode(env, cr, ref); if (!fb.barcode) { const fb2 = await srFetchBarcode(env, cr, String(o.name || '').replace(/\D/g, '')); if (fb2.barcode) fb = fb2; }
          if (fb.barcode) res.barcode = fb.barcode; else errs.push('Sürat barkodu henüz yok (şube okutunca gelir): ' + fb.log.join(' / ').slice(0, 200)); } if (errs.length) res.msg = res.msg + ' ‖ ' + errs.join(' | '); break; } catch (e1) { errs.push(a.method.replace('GonderiyiKargoyaGonder', '…') + ': ' + String(e1.message || e1).slice(0, 220)); } } if (!res) throw new Error(errs.join(' | ')); } catch (e) { await setSetting(env, 'sr_err', iso() + ' · ' + String(e.message || e).slice(0, 200)); return bad(String(e.message || e)); }
    const addr = { name, adres, il: a.province, ilce: a.city, zip: a.zip || '', tel, email: o.email || '', icerik, codTip, cod, ...(kb ? { kb: 1 } : {}) };
    await env.DB.batch([env.DB.prepare(`DELETE FROM sr_ship WHERE gid=?1 AND mode='manual'`).bind(gid), env.DB.prepare('INSERT INTO sr_ship(ref,gid,order_no,adet,desi,addr,lines,msg,at,mode,acct) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)').bind(ref, gid, o.name, adet, desi, JSON.stringify(addr), JSON.stringify(L), res.msg, iso(), apiMode ? 'api' : 'excel', cr.acct || ''), setStmt(env, 'sr_ok', iso()), ...(apiMode ? [setStmt(env, 'sr_err', '')] : [])]);
    if (kpO) { const ts = new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
      await env.KDB.batch([env.KDB.prepare(`UPDATE orders SET status='kargoda', status_date=?2, bk_id=?3, bk_status='Gönderi kaydı açıldı', tracking_no=?4, sr_desi=?5 WHERE id=?1`).bind(kpId, ts.slice(0, 10), ref, res.barcode || '', desi * adet),
        env.KDB.prepare('INSERT INTO order_log(order_id, ts, from_status, to_status) VALUES(?1,?2,?3,?4)').bind(kpId, ts, kpO.status, 'kargoda')]); }
    // Sürat barkodu geldiyse takip no hemen Shopify'a işlenir (Trendyol'daki gibi)
    let trk = null; if (res.barcode) { try { trk = await srTrackOne(env, { ref, gid, order_no: o.name, tracking: res.barcode, track_msg: 'Sürat barkodu', fulfilled_at: null }, cr, c); } catch (e) { trk = { err: String(e.message || e) }; } }
    return json({ ok: true, ship: { ref, gid, order_no: o.name, adet, desi, addr, lines: L, msg: res.msg, at: iso(), mode: apiMode ? 'api' : 'excel', tracking: res.barcode || null, renum: ref !== ref0 ? ref0 : null, fulfilled_at: trk && trk.fulfilled ? iso() : null, fulfill_err: trk && trk.err || null, total: Number(((o.totalPriceSet || {}).shopMoney || {}).amount) || 0 } });
  }
  if (path === '/api/shaddr/save' && /^bs:\d+$/.test(String(body.gid || ''))) { // Beş Site: düzeltilen adres WordPress siparişine yazılır (Sürat kaydı yoksa)
    const id = Number(String(body.gid).slice(3)), a = body.addr || {}, t = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
    const w = await wcApi(env, '/orders/' + id); if (!w.ok || !w.data) return bad('Beş Site siparişi okunamadı.', 502);
    const o = w.data; if (!['processing', 'on-hold'].includes(o.status)) return bad('Bu sipariş kargoya verilmiş ya da kapanmış; adres değiştirilemez.');
    if (((o.meta_data || []).find(x => x.key === '_bs_kargo_kod') || {}).value) return bad('Bu siparişin Sürat kaydı var; adres değiştirilemez. Gerekirse iptal edip yeniden oluştur.');
    const plate = intOr(body.plate, 0), ph = String(a.phone || '').replace(/\D/g, '').slice(-10);
    const ad = { first_name: t(a.firstName, 60), last_name: t(a.lastName, 60), address_1: t(a.address1, 250), address_2: t(a.address2, 250), city: t(a.city, 60), state: 'TR' + String(plate).padStart(2, '0'), country: 'TR' };
    if (!ad.first_name && !ad.last_name) return bad('Ad soyad boş olamaz.'); if (!ad.address_1) return bad('Adres boş olamaz.'); if (!ad.city) return bad('İlçe boş olamaz.');
    if (!(plate >= 1 && plate <= 81)) return bad('İl tanınmadı; listeden il seç.'); if (ph && !/^5\d{9}$/.test(ph)) return bad('Telefon geçersiz.'); if (ph) ad.phone = '0' + ph;
    const before = bsRow(o).a, r = await wcApi(env, '/orders/' + id, { method: 'PUT', body: { billing: { ...ad }, shipping: { ...ad } } });
    if (!r.ok || !r.data) return bad('WordPress adresi güncelleyemedi: ' + ((r.data && r.data.message) || r.status), 502);
    const row = bsRow(r.data);
    try { await wcApi(env, '/orders/' + id + '/notes', { method: 'POST', body: { note: 'Adres Lilya Backstage\'de düzeltildi' + (env.USER ? ' (' + env.USER + ')' : '') + ': ' + [row.addr, row.ilce + ' / ' + row.a.province].join(' · ') } }); } catch (e) {}
    await env.DB.batch([env.DB.prepare('INSERT INTO sh_addr_log(gid, order_no, before, after, at) VALUES(?1,?2,?3,?4,?5)').bind(body.gid, '5 Site #' + id, JSON.stringify(before), JSON.stringify(row.a), iso()),
      env.DB.prepare('DELETE FROM sh_addr_log WHERE id NOT IN (SELECT id FROM sh_addr_log ORDER BY id DESC LIMIT 300)')]);
    if (BS_CACHE.list) { const i = BS_CACHE.list.findIndex(x => x.id === id); if (i >= 0) BS_CACHE.list[i] = row; }
    return json({ ok: true, addr: row.a, row }); }
  if (path === '/api/shaddr/save' && kpIdOf(body.gid)) { // Kristal Bardak: düzeltilen adres Kristal Bardak siparişine yazılır
    const id = kpIdOf(body.gid), a = body.addr || {}, t = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
    const name = t(`${a.firstName || ''} ${a.lastName || ''}`, 80), ph = String(a.phone || '').replace(/\D/g, '').slice(-10), il = t(body.provinceName || a.province || '', 40), ilce = t(a.city, 60), adres = t([a.address1, a.address2].filter(Boolean).join(' '), 300);
    if (!name) return bad('Ad soyad boş olamaz.'); if (!adres) return bad('Adres boş olamaz.'); if (!ilce) return bad('İlçe boş olamaz.'); if (ph && !/^5\d{9}$/.test(ph)) return bad('Telefon geçersiz.');
    const r = await env.KDB.prepare(`UPDATE orders SET customer_name=?2, phone=?3, city=COALESCE(NULLIF(?4,''), city), district=?5, address=?6 WHERE id=?1 AND status IN ('yeni','hazirlaniyor')`).bind(id, name, ph ? '0' + ph : '', il, ilce, adres).run();
    if (!r.meta || !r.meta.changes) return bad('Sipariş bulunamadı ya da kargoya verilmiş.');
    const x = await env.KDB.prepare('SELECT customer_name, phone, city, district, address FROM orders WHERE id=?1').bind(id).first();
    return json({ ok: true, addr: kbShAddr({ ad: x.customer_name, telefon: x.phone, il: x.city, ilce: x.district, adres: x.address }) }); }
  if (path === '/api/shaddr/save' && kbIsGid(body.gid)) { // Kristal Bardak: düzeltilen adres sadece Backstage'e kaydedilir
    const no = String(body.gid).slice(3), x = await env.DB.prepare('SELECT * FROM kb_orders WHERE no=?1').bind(no).first(); if (!x) return bad('Sipariş bulunamadı.');
    const a = body.addr || {}, F = ['firstName', 'lastName', 'company', 'address1', 'address2', 'city', 'provinceCode', 'zip', 'countryCode', 'phone'], A = {};
    for (const f of F) A[f] = String(a[f] == null ? '' : a[f]).replace(/\s+/g, ' ').trim().slice(0, 255);
    if (!A.firstName && !A.lastName) return bad('Ad soyad boş olamaz.'); if (!A.address1) return bad('Adres boş olamaz.'); if (!A.city) return bad('İlçe boş olamaz.');
    if (A.phone && !/^\+\d{8,15}$/.test(A.phone)) return bad('Telefon +905xxxxxxxxx biçiminde olmalı.');
    A.countryCode = A.countryCode || 'TR'; A.country = 'Turkey'; const d = JSON.parse(x.data || '{}'); A.province = String(body.provinceName || '') || (d.addr || kbShAddr(d)).province || '';
    if (!A.provinceCode && intOr(body.plate, 0)) A.provinceCode = 'TR-' + String(intOr(body.plate, 0)).padStart(2, '0');
    d.addr = A;
    await env.DB.batch([env.DB.prepare('UPDATE kb_orders SET data=?2 WHERE no=?1').bind(no, JSON.stringify(d)),
      env.DB.prepare('INSERT INTO sh_addr_log(gid, order_no, before, after, at) VALUES(?1,?2,?3,?4,?5)').bind(body.gid, no, JSON.stringify(body.before || null), JSON.stringify(A), iso())]);
    return json({ ok: true, addr: A, noProv: false, noZip: false });
  }
  if (path === '/api/shaddr/save') {
    const c = await shCreds(env); if (!shConfigured(c)) return bad('Shopify bağlı değil.');
    const gid = String(body.gid || ''); if (!shOrKbGid(gid)) return bad('Sipariş bulunamadı.');
    const a = body.addr || {}, F = ['firstName', 'lastName', 'company', 'address1', 'address2', 'city', 'provinceCode', 'zip', 'countryCode', 'phone'], input = {};
    for (const f of F) { const v = String(a[f] == null ? '' : a[f]).replace(/\s+/g, ' ').trim().slice(0, 255); if (v || f === 'address2' || f === 'company') input[f] = v; }
    if (!input.firstName && !input.lastName) return bad('Ad soyad boş olamaz.');
    if (!input.address1) return bad('Adres boş olamaz.');
    if (!input.city) return bad('İlçe boş olamaz.');
    if (!input.countryCode) input.countryCode = 'TR';
    if (input.phone && !/^\+\d{8,15}$/.test(input.phone)) return bad('Telefon +905xxxxxxxxx biçiminde olmalı.');
    try {
      const run = (inp) => shGql(env, c, `mutation($input:OrderInput!){orderUpdate(input:$input){order{id name shippingAddress{${SH_ADDR_F}}}userErrors{field message}}}`, { input: { id: gid, shippingAddress: inp } });
      // Posta kodu eski ilin koduysa (ör. 34212 İstanbul, il Diyarbakır'a çevriliyor) Shopify ili posta koduna göre geri çeviriyor: posta kodu baştan boşaltılır
      const plate0 = intOr(body.plate, 0); let zipCleared = false;
      if (plate0 && input.zip && /^\d{5}$/.test(input.zip) && Number(input.zip.slice(0, 2)) !== plate0) { input.zip = ''; zipCleared = true; }
      let r = await run(input), ue = r.orderUpdate.userErrors || [];
      if (zipCleared) r._noZip = true;
      const errTxt = () => ue.map(e => (e.field || []).join('.') + ' ' + e.message).join(' ');
      // Posta kodu yeni ille uyuşmuyorsa (ör. il Kayseri→Mersin, posta kodu 38000 kalmış) posta kodu boşaltılıp bir kez daha denenir
      if (ue.length && input.zip && /zip|postal|posta/i.test(errTxt())) { input.zip = ''; r = await run(input); ue = r.orderUpdate.userErrors || []; if (!ue.length) r._noZip = true; }
      // İl kodu Shopify'ın beklediği biçimde değilse il kodu olmadan bir kez daha denenir (il, mevcut haliyle kalır)
      if (ue.length && input.provinceCode && /province|zone|il\b/i.test(ue.map(e => (e.field || []).join('.') + ' ' + e.message).join(' '))) { const { provinceCode, ...rest } = input; r = await run(rest); ue = r.orderUpdate.userErrors || []; if (!ue.length) r._noProv = true; }
      if (ue.length) return bad('Shopify kabul etmedi: ' + ue.map(e => e.message).join(' · '));
      // İl gerçekten değişti mi? Shopify kodu tanımazsa sessizce eski ili bırakabiliyor: başka kod biçimleri denenir
      const plate = intOr(body.plate, 0), want = String(body.provinceName || ''), fold = (t) => String(t || '').toLocaleLowerCase('tr').replace(/ç/g,'c').replace(/ğ/g,'g').replace(/ı/g,'i').replace(/i̇/g,'i').replace(/ö/g,'o').replace(/ş/g,'s').replace(/ü/g,'u').replace(/[^a-z0-9]/g,'');
      const okProv = (sa) => sa && ((plate && Number((/(\d+)\s*$/.exec(sa.provinceCode || '') || [])[1]) === plate) || (want && fold(sa.province) === fold(want)));
      if (plate && !okProv(r.orderUpdate.order && r.orderUpdate.order.shippingAddress)) {
        const pp = String(plate).padStart(2, '0'), tried = [input.provinceCode];
        for (const code of ['TR-' + pp, pp, 'TR' + pp, String(plate)]) { if (tried.includes(code)) continue; tried.push(code);
          const r2 = await run({ ...input, zip: '', provinceCode: code }); if ((r2.orderUpdate.userErrors || []).length) continue; r = r2; r._noZip = !!input.zip || zipCleared; if (okProv(r2.orderUpdate.order.shippingAddress)) break; }
        // son çare: il kodu yerine il adıyla
        if (want && !okProv(r.orderUpdate.order && r.orderUpdate.order.shippingAddress)) { const { provinceCode, ...rest } = input; tried.push(want); const r3 = await run({ ...rest, zip: '', province: want }); if (!(r3.orderUpdate.userErrors || []).length) { r = r3; r._noZip = true; } }
        const sa = r.orderUpdate.order && r.orderUpdate.order.shippingAddress;
        if (!okProv(sa)) return bad(`Shopify ili değiştirmedi: ${want} istendi, Shopify'da hâlâ ${(sa && sa.province) || '?'} (${(sa && sa.provinceCode) || '?'}). Denenen kodlar: ${tried.filter(Boolean).join(', ')}. Bu siparişin ilini Shopify panelinden değiştir; kodu bana söylersen uygulamayı ona göre ayarlarım.`);
      }
      const o = r.orderUpdate.order;
      await env.DB.prepare('INSERT INTO sh_addr_log(gid, order_no, before, after, at) VALUES(?1,?2,?3,?4,?5)').bind(gid, o.name, JSON.stringify(body.before || null), JSON.stringify(o.shippingAddress || null), iso()).run();
      await env.DB.prepare('DELETE FROM sh_addr_log WHERE id NOT IN (SELECT id FROM sh_addr_log ORDER BY id DESC LIMIT 300)').run();
      return json({ ok: true, addr: o.shippingAddress, noProv: !!r._noProv, noZip: !!r._noZip });
    } catch (e) { return bad(shAddrErr(e)); }
  }
  if (path === '/api/shopify/status') {
    const s = await getSettings(env, ['sh_shop', 'sh_name', 'sh_cid', 'sh_start', 'sh_ok', 'sh_err', 'sh_hook_ok', 'sh_hook_at', 'sh_hook_err', 'sh_prod', 'sh_paused', 'sh_push', 'sh_push_at', 'sh_push_count', 'sh_push_err']);
    // Shopify'dan gelip başka kanalda (Trendyol) karşılığı olmayan stok kodları: büyük ihtimalle farklı yazılmış
    const { results } = await env.DB.prepare(`SELECT key, sku, name, qty FROM products WHERE EXISTS(SELECT 1 FROM json_each(products.channels) WHERE value='shopify') AND NOT EXISTS(SELECT 1 FROM json_each(products.channels) WHERE value='trendyol') ORDER BY sku LIMIT 100`).all();
    const n = await env.DB.prepare(`SELECT COUNT(*) n FROM orders WHERE channel='shopify'`).first();
    // Shopify ilanları kaç ürüne bağlı: birden çok ilan aynı ürüne bağlanınca (birleştirme / aynı stok kodu) ürün sayısı ilan sayısından az olur
    const lc = await env.DB.prepare(`SELECT COUNT(*) listings, COUNT(DISTINCT l.pkey) products, SUM(CASE WHEN EXISTS(SELECT 1 FROM listings t WHERE t.pkey=l.pkey AND t.channel='trendyol') THEN 1 ELSE 0 END) withTy FROM listings l WHERE l.channel='shopify'`).first();
    const shared = await env.DB.prepare(`SELECT COUNT(*) n FROM (SELECT pkey FROM listings WHERE channel='shopify' GROUP BY pkey HAVING COUNT(*) > 1)`).first();
    // Aynı ürüne bağlanmış birden çok Shopify ilanı (çoğunlukla aynı stok kodu): kullanıcı "ayrı ürün yap" diyebilsin
    const grp = (await env.DB.prepare(`SELECT l.pkey, p.code, p.name pname, l.ext, l.name, l.sku, l.image FROM listings l JOIN products p ON p.key=l.pkey WHERE l.channel='shopify' AND l.pkey IN (SELECT pkey FROM listings WHERE channel='shopify' GROUP BY pkey HAVING COUNT(*) > 1) ORDER BY p.code, l.name LIMIT 400`).all()).results;
    const groups = []; for (const r of grp) { let g = groups[groups.length - 1]; if (!g || g.pkey !== r.pkey) { g = { pkey: r.pkey, code: r.code, name: r.pname, listings: [] }; groups.push(g); } g.listings.push({ ext: r.ext, name: r.name, sku: r.sku, image: r.image }); }
    return json({ connected: !!(s.sh_cid || env.SHOPIFY_CLIENT_ID), shop: s.sh_shop || env.SHOPIFY_SHOP || '', name: s.sh_name || '', start: s.sh_start || null, ok: s.sh_ok || null, err: s.sh_err || '', hook: !!s.sh_hook_ok, hookAt: s.sh_hook_at || '', hookErr: s.sh_hook_err || '', counts: { listings: (lc && lc.listings) || 0, products: (lc && lc.products) || 0, withTy: (lc && lc.withTy) || 0, shared: (shared && shared.n) || 0 }, groups, paused: s.sh_paused === '1', push: { on: s.sh_push !== '0', at: s.sh_push_at || '', count: Number(s.sh_push_count) || 0, err: s.sh_push_err || '' }, prod: (() => { try { return JSON.parse(s.sh_prod || 'null'); } catch (e) { return null; } })(), orders: (n && n.n) || 0, unmatched: results });
  }
  /* ---------- Lilya ürünleri: ilanlar, birleştirme, eşleştirme önerileri ---------- */
  if (path === '/api/trendyol/products-now') {
    // Ürün listesini hemen tara (sayfa sayfa; ekran tamamlanana kadar tekrar çağırır)
    if (!tyConfigured(env)) return bad('Trendyol bağlı değil.');
    if (body.first) await env.DB.batch([setStmt(env, 'ty_prod_page', 0), setStmt(env, 'ty_prod_done', '1970-01-01T00:00:00.000Z')]);
    try { const r = await syncTrendyolProducts(env, 2); return json({ ok: true, finished: !r || !!r.finished, created: (r && r.created) || 0, page: Number(await getSetting(env, 'ty_prod_page')) || 0 }); }
    catch (e) { return bad('Trendyol ürün listesi okunamadı: ' + String(e.message || e).slice(0, 200)); }
  }
  if (path === '/api/products/pending') {
    // Satılmış ama henüz kargolanmamış adet: Trendyol'da Yeni / İşleme alındı / Faturalandı paketler, Shopify'da gönderilmemiş satırlar
    const key = String(body.key || ''); const out = { ty: 0, sh: 0, orders: [] };
    const pk = (await env.DB.prepare(`SELECT pkg_id, order_no FROM audit_pkg WHERE status IN ('Created','Picking','Invoiced') AND day >= ?1`).bind(trDay(Date.now() - 30 * 86400000)).all()).results;
    const pkgs = new Set(pk.map(r => String(r.pkg_id))), nos = [...new Set(pk.map(r => String(r.order_no)))];
    // Birleştirilmiş eski ürün anahtarları ve bu ürüne bağlı Trendyol barkodları da sayılır (eski siparişler eski anahtarla kayıtlı olabilir)
    const keys = new Set([key, ...(await env.DB.prepare('SELECT key FROM products WHERE merged_into=?1').bind(key).all()).results.map(r => r.key)]);
    const inSet = new Map((await env.DB.prepare('SELECT pkey, n FROM bundles WHERE comp=?1').bind(key).all()).results.map(r => [r.pkey, Number(r.n) || 1])); // bu ürünü içeren setlerin satışları
    const tyF = new Map((await env.DB.prepare(`SELECT ext, factor FROM listings WHERE channel='trendyol' AND pkey=?1`).bind(key).all()).results.map(l => [String(l.ext), Math.max(1, Number(l.factor) || 1)]));
    if (nos.length) for (const o of await selectIn(env, `SELECT order_no, lines FROM orders`, `channel='trendyol' AND order_no`, nos)) {
      let n = 0; for (const l of JSON.parse(o.lines || '[]')) { if (l.status === 'cancelled' || !pkgs.has(String(l.key || '').split('|')[0])) continue;
        if (keys.has(l.pkey) || tyF.has(String(l.barcode || l.ext || ''))) n += Number(l.applied ?? l.qty) || 0;
        else if (inSet.has(l.pkey)) n += (Number(l.applied ?? l.qty) || 0) * inSet.get(l.pkey); }
      if (n) { out.ty += n; out.orders.push('#' + o.order_no); }
    }
    const ls = (await env.DB.prepare(`SELECT ext, factor FROM listings WHERE channel='shopify' AND pkey=?1`).bind(key).all()).results;
    if (ls.length) { const f = new Map(ls.map(l => [String(l.ext), Math.max(1, Number(l.factor) || 1)]));
      for (const r of (await env.DB.prepare('SELECT order_no, data FROM sh_unf').all()).results) { let n = 0; const m = JSON.parse(r.data || '{}'); for (const [v, q] of Object.entries(m)) if (f.has(v)) n += q * f.get(v); if (n) { out.sh += n; out.orders.push(r.order_no); } } }
    out.total = out.ty + out.sh;
    return json({ ok: true, ...out });
  }
  if (path === '/api/products/mto') {
    // Stoksuz satış işareti (toplu): işaretli ürünlerde stok yokken de kanallara en az 10 adet gönderilir, satılınca stok eksiye iner (= alınacak)
    const keys = (Array.isArray(body.keys) ? body.keys : []).map(String).filter(Boolean).slice(0, 1000); if (!keys.length) return bad('Ürün seç.');
    const st = []; for (let i = 0; i < keys.length; i += 80) { const part = keys.slice(i, i + 80); st.push(env.DB.prepare(`UPDATE products SET mto=?1 WHERE key IN (${part.map((_, j) => '?' + (j + 2)).join(',')})`).bind(body.on ? 1 : null, ...part)); }
    await env.DB.batch([...st, REV(env)]);
    return json({ ok: true, n: keys.length });
  }
  if (path === '/api/ticker') { // üstte dönen yazı: metin + "sadece yazı" / "yazı + uyarılar"
    const text = String(body.text || '').replace(/\s+/g, ' ').trim().slice(0, 200), mode = body.mode === 'mix' ? 'mix' : 'only';
    await env.DB.batch([setStmt(env, 'ticker_text', text), setStmt(env, 'ticker_mode', mode), REV(env)]);
    return json({ ok: true, text, mode });
  }
  if (path === '/api/products/lblclosed') { // set ürün: kargo etiketinde içindeki ürünler yazılmasın (stok düşümü değişmez)
    const key = String(body.key || ''); if (!key) return bad('Ürün seç.');
    await env.DB.batch([env.DB.prepare('UPDATE products SET lbl_closed=?1 WHERE key=?2').bind(body.on === false ? null : 1, key), REV(env)]);
    return json({ ok: true });
  }
  if (path === '/api/products/hideout') {
    // Tükenen listesinden gizle / göster (stoğa, satışa dokunmaz; stok gelince kendiliğinden kalkar)
    const keys = (Array.isArray(body.keys) ? body.keys : []).map(String).filter(Boolean).slice(0, 1000); if (!keys.length) return bad('Ürün seç.');
    const st = []; for (let i = 0; i < keys.length; i += 80) { const part = keys.slice(i, i + 80); st.push(env.DB.prepare(`UPDATE products SET hide_out=?1 WHERE key IN (${part.map((_, j) => '?' + (j + 2)).join(',')})`).bind(body.on === false ? null : 1, ...part)); }
    await env.DB.batch([...st, REV(env)]);
    return json({ ok: true, n: keys.length });
  }
  if (path === '/api/products/setno') {
    // "Set mi?" listesi: Hayır denen ürünler bir daha sorulmaz (on:false ile geri alınır)
    const keys = (Array.isArray(body.keys) ? body.keys : []).map(String).filter(Boolean).slice(0, 1000); if (!keys.length) return bad('Ürün seç.');
    const st = []; for (let i = 0; i < keys.length; i += 80) { const part = keys.slice(i, i + 80); st.push(env.DB.prepare(`UPDATE products SET set_no=?1 WHERE key IN (${part.map((_, j) => '?' + (j + 2)).join(',')})`).bind(body.on === false ? null : 1, ...part)); }
    await env.DB.batch([...st, REV(env)]);
    return json({ ok: true, n: keys.length });
  }
  if (path === '/api/products/bundle') {
    // Set içeriğini kaydet: items boşsa ürün artık set değildir
    const key = String(body.key || ''); const p = await env.DB.prepare('SELECT key, merged_into FROM products WHERE key=?1').bind(key).first();
    if (!p || p.merged_into) return bad('Ürün bulunamadı.', 404);
    const items = new Map(); for (const x of (Array.isArray(body.items) ? body.items : []).slice(0, 30)) { const k = String(x.key || ''), n = Math.max(1, Math.min(1000, intOr(x.n, 1))); if (k && k !== key) items.set(k, (items.get(k) || 0) + n); }
    if (items.size) {
      const rows = await selectIn(env, 'SELECT key, merged_into FROM products', 'key', [...items.keys()]);
      if (rows.length !== items.size || rows.some(r => r.merged_into)) return bad('Set içindeki ürünlerden biri bulunamadı.');
      for (const k of items.keys()) if (BUNDLES.has(k) || (await env.DB.prepare('SELECT 1 FROM bundles WHERE pkey=?1 LIMIT 1').bind(k).first())) return bad('Bir setin içine başka bir set konamaz.');
      if (await env.DB.prepare('SELECT 1 FROM bundles WHERE comp=?1 LIMIT 1').bind(key).first()) return bad('Bu ürün başka bir setin içinde; set yapılamaz.');
    }
    await env.DB.batch([env.DB.prepare('DELETE FROM bundles WHERE pkey=?1').bind(key), ...[...items].map(([k, n]) => env.DB.prepare('INSERT INTO bundles(pkey, comp, n) VALUES(?1,?2,?3)').bind(key, k, n)), ...(items.size ? setQty(env, key, 0, { type: 'count', channel: 'manuel', note: 'Set ürün: setin kendi stoğu sıfırlandı (stok içindeki ürünlerden hesaplanır)' }) : []), REV(env)]);
    await loadBundles(env);
    return json({ ok: true });
  }
  if (path === '/api/products/listings') {
    const key = String(body.key || '');
    const { results } = await env.DB.prepare('SELECT channel, ext, pkey, orig_pkey, factor, sku, barcode, name, image, ext_qty, passive FROM listings WHERE pkey=?1 ORDER BY channel, name').bind(key).all();
    const BM = await bsMap(env), bes = Object.entries(BM).filter(([, v]) => v && v.k === key).map(([sku, v]) => ({ sku, name: v.name || '', from: v.from || '' }));
    return json({ ok: true, listings: results, bes });
  }
  if (path === '/api/products/merge') {
    // "from" ürününün bütün ilanları "into" ürününe bağlanır (paket ilanı için adet çarpanıyla); from gizlenir, geçmiş kayıtları kalır
    const from = String(body.from || ''), into = String(body.into || ''), factor = Math.max(1, Math.min(100, intOr(body.factor, 1)));
    if (!from || !into || from === into) return bad('Birleştirilecek ürünleri seç.');
    const [a, b] = await Promise.all([env.DB.prepare('SELECT * FROM products WHERE key=?1').bind(from).first(), env.DB.prepare('SELECT * FROM products WHERE key=?1').bind(into).first()]);
    if (!a || !b) return bad('Ürün bulunamadı.', 404);
    if (b.merged_into) return bad('Hedef ürün başka bir ürüne birleştirilmiş.');
    const chs = [...new Set([...JSON.parse(b.channels || '[]'), ...JSON.parse(a.channels || '[]')])];
    await env.DB.batch([
      env.DB.prepare('UPDATE listings SET pkey=?2, factor=CASE WHEN pkey=?1 THEN ?3 * COALESCE(factor,1) ELSE factor END WHERE pkey=?1').bind(from, into, factor),
      env.DB.prepare('UPDATE products SET merged_into=?2, merged_at=?3 WHERE key=?1').bind(from, into, iso()),
      env.DB.prepare('UPDATE products SET merged_into=?2 WHERE merged_into=?1').bind(from, into),
      env.DB.prepare(`UPDATE products SET channels=?2, cost=COALESCE(cost, ?3), image=CASE WHEN image='' THEN ?4 ELSE image END, ty_passive=CASE WHEN EXISTS(SELECT 1 FROM listings l WHERE l.pkey=?1 AND l.channel='trendyol' AND COALESCE(l.passive,0)=0) OR NOT EXISTS(SELECT 1 FROM listings l WHERE l.pkey=?1 AND l.channel='trendyol') THEN 0 ELSE 1 END WHERE key=?1`).bind(into, JSON.stringify(chs), a.cost, a.image || ''),
      env.DB.prepare('INSERT OR IGNORE INTO match_skip(a,b) VALUES(?1,?2)').bind(from, into), REV(env)]);
    return json({ ok: true });
  }
  if (path === '/api/products/merges') { // son birleştirmeler: en yeni üstte (saat kaydı yoksa birleştirme sırasına göre)
    const { results } = await env.DB.prepare(`SELECT p.key, p.code, p.name, p.image, p.qty, p.merged_into, p.merged_at, t.code tcode, t.name tname, t.image timage, t.qty tqty,
      (SELECT MAX(m.rowid) FROM match_skip m WHERE m.a = p.key AND m.b = p.merged_into) rid, (SELECT COUNT(*) FROM listings l WHERE l.orig_pkey = p.key AND l.pkey = p.merged_into) nl
      FROM products p LEFT JOIN products t ON t.key = p.merged_into WHERE p.merged_into IS NOT NULL ORDER BY COALESCE(p.merged_at, '') DESC, COALESCE(rid, 0) DESC LIMIT 40`).all();
    return json({ ok: true, merges: results });
  }
  if (path === '/api/products/unmerge') { // birleştirmeyi geri al: ürün geri gelir, kendi ilanları ona döner; stok adetlerine dokunulmaz
    const key = String(body.key || ''), p = await env.DB.prepare('SELECT key, merged_into FROM products WHERE key=?1').bind(key).first();
    if (!p) return bad('Ürün bulunamadı.', 404); if (!p.merged_into) return bad('Bu ürün birleştirilmiş değil.');
    const into = p.merged_into, st = [
      env.DB.prepare('UPDATE listings SET pkey=?1, factor=1 WHERE orig_pkey=?1 AND pkey=?2').bind(key, into),
      env.DB.prepare('UPDATE products SET merged_into=NULL, merged_at=NULL WHERE key=?1').bind(key),
      env.DB.prepare('DELETE FROM match_skip WHERE (a=?1 AND b=?2) OR (a=?2 AND b=?1)').bind(key, into)];
    for (const [k, sku] of [['kb_pk_e', 'KB-ELMAS'], ['kb_pk_k', 'KB-KRISTAL']]) if (key === skuKey(sku)) st.push(setStmt(env, k, key)); // Kristal Bardak siparişleri yeniden bu ürüne
    st.push(REV(env)); await env.DB.batch(st);
    return json({ ok: true });
  }
  if (path === '/api/products/factor') {
    const ch = String(body.channel || ''), ext = String(body.ext || ''), f = Math.max(1, Math.min(100, intOr(body.factor, 1)));
    await env.DB.batch([env.DB.prepare('UPDATE listings SET factor=?3 WHERE channel=?1 AND ext=?2').bind(ch, ext, f), REV(env)]);
    return json({ ok: true });
  }
  if (path === '/api/products/unlink') {
    // İlanı ayır: ilk bağlı olduğu ürüne geri döner (o ürün tekrar görünür); ilk ürünü buysa yapılacak bir şey yok
    const ch = String(body.channel || ''), ext = String(body.ext || '');
    const l = await env.DB.prepare('SELECT * FROM listings WHERE channel=?1 AND ext=?2').bind(ch, ext).first(); if (!l) return bad('İlan bulunamadı.', 404);
    if (!l.orig_pkey || l.orig_pkey === l.pkey) return bad('Bu ilan zaten kendi ürününe bağlı.');
    await env.DB.batch([env.DB.prepare('UPDATE listings SET pkey=orig_pkey, factor=1 WHERE channel=?1 AND ext=?2').bind(ch, ext), env.DB.prepare('UPDATE products SET merged_into=NULL WHERE key=?1').bind(l.orig_pkey), env.DB.prepare('DELETE FROM match_skip WHERE a=?1').bind(l.orig_pkey), REV(env)]);
    return json({ ok: true });
  }
  if (path === '/api/products/split') {
    // İlanı kendi başına yeni bir ürün yap (aynı stok kodu yüzünden başka ürünle birleşmiş ilan için); stok 0'dan başlar
    const ch = String(body.channel || ''), ext = String(body.ext || '');
    const l = await env.DB.prepare('SELECT * FROM listings WHERE channel=?1 AND ext=?2').bind(ch, ext).first(); if (!l) return bad('İlan bulunamadı.', 404);
    const key = (ch === 'shopify' ? 'shv-' : 'tyb-') + safeSeg(ext);
    if (key === l.pkey) return bad('Bu ilan zaten kendi ürünü.');
    await env.DB.batch([...ensureProduct(env, key, { sku: l.sku || '', name: l.name || l.sku || ext, barcode: l.barcode || '', image: l.image || '' }, ch),
      env.DB.prepare('UPDATE products SET merged_into=NULL WHERE key=?1').bind(key),
      env.DB.prepare('UPDATE listings SET pkey=?3, orig_pkey=?3, factor=1 WHERE channel=?1 AND ext=?2').bind(ch, ext, key), REV(env)]);
    return json({ ok: true, key });
  }
  if (path === '/api/products/skip') {
    const a = String(body.a || ''), b = String(body.b || ''); if (!a || !b) return bad('Eksik.');
    await env.DB.prepare('INSERT OR IGNORE INTO match_skip(a,b) VALUES(?1,?2)').bind(a, b).run();
    return json({ ok: true });
  }
  if (path === '/api/products/suggest') {
    // Aynı ürün olabilecek çiftler: adlar kelime kelime karşılaştırılır (adet/ölçü/renk dışı kelimeler); farklı kanallardan ya da paket (1'li/2'li) ilanları
    const { results } = await env.DB.prepare(`SELECT key, code, sku, name, image, channels, qty, ty_passive FROM products p WHERE merged_into IS NULL AND (NOT EXISTS(SELECT 1 FROM listings l WHERE l.pkey=p.key) OR EXISTS(SELECT 1 FROM listings l WHERE l.pkey=p.key AND COALESCE(l.passive,0)=0)) AND NOT (p.ty_passive=1 AND p.channels='["trendyol"]')`).all();
    const skip = new Set((await env.DB.prepare('SELECT a, b FROM match_skip').all()).results.flatMap(r => [r.a + '|' + r.b, r.b + '|' + r.a]));
    const STOP = new Set(['adet', 'li', 'lı', 'lu', 'lü', 've', 'ile', 'için', 'set', 'seti', 'takım', 'takımı', 'cm', 'mm', 'ml', 'lt', 'gr', 'kg', 'adetli', 'adet', 'lilya', 'home', 'one', 'size', 'tek', 'ebat', 'beyaz', 'siyah', 'gri']);
    const norm = (t) => String(t || '').toLocaleLowerCase('tr-TR').replace(/[^a-zçğıöşü0-9 ]+/g, ' ').split(/\s+/).filter(w => w.length > 1 && !STOP.has(w) && !/^\d+$/.test(w) && !/^\d+(x|\*)\d+/.test(w));
    const packN = (t) => { const m = /(\d+)\s*(?:'?\s*(?:adet|li|lı|lu|lü)(?![a-zçğıöşü])|\s*(?:pcs|parça))/i.exec(String(t || '')); const n = m ? Number(m[1]) : 1; return n >= 1 && n <= 50 ? n : 1; };
    const P = results.map(r => ({ key: r.key, code: r.code, sku: r.sku, name: r.name, image: r.image, ch: JSON.parse(r.channels || '[]'), qty: r.qty, passive: r.ty_passive === 1, w: new Set(norm(r.name)), n: packN(r.name) }));
    const out = [];
    for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) {
      const a = P[i], b = P[j]; if (skip.has(a.key + '|' + b.key) || !a.w.size || !b.w.size) continue;
      let inter = 0; for (const w of a.w) if (b.w.has(w)) inter++;
      const score = inter / (a.w.size + b.w.size - inter); if (score < 0.5) continue;
      const crossCh = a.ch.some(c => !b.ch.includes(c)) || b.ch.some(c => !a.ch.includes(c));
      if (!crossCh && a.n === b.n) continue; // aynı kanalda aynı paket = büyük ihtimalle farklı ürün (renk/ölçü)
      // Hedef: daha küçük paket (1'li) ve tercihen Trendyol'daki; kaynak paket adedi / hedef paket adedi = çarpan
      const [src, dst] = (a.n !== b.n ? a.n > b.n : (a.ch.includes('trendyol') ? false : b.ch.includes('trendyol'))) ? [a, b] : [b, a];
      const f = src.n % dst.n === 0 ? src.n / dst.n : 1;
      out.push({ score: Math.round(score * 100), factor: f, from: { key: src.key, code: src.code, sku: src.sku, name: src.name, image: src.image, ch: src.ch, qty: src.qty, passive: src.passive }, into: { key: dst.key, code: dst.code, sku: dst.sku, name: dst.name, image: dst.image, ch: dst.ch, qty: dst.qty, passive: dst.passive } });
    }
    out.sort((x, y) => y.score - x.score);
    // Bir ürün yalnızca en iyi önerisinde görünür
    const used = new Set(), list = []; for (const x of out) { if (used.has(x.from.key) || used.has(x.into.key)) continue; used.add(x.from.key); used.add(x.into.key); list.push(x); if (list.length >= 150) break; }
    return json({ ok: true, list, total: P.length });
  }
  // ---------- Kusurlu iadeler: sağlam / kırık kontrolü ----------
  if (path === '/api/inspect/list') {
    const done = body.done ? `inspect='done'` : `inspect='pending'`;
    const { results } = await env.DB.prepare(`SELECT r.id, r.channel, r.order_no, r.pkey, r.sku, r.name, r.qty, r.reason, r.cnote, r.note, r.customer, r.decided_at, r.created_at, r.insp_ok, r.insp_at, p.code, p.image, p.qty pqty, p.cost FROM returns r LEFT JOIN products p ON p.key=r.pkey WHERE r.${done} AND r.status='accepted' AND COALESCE(r.kept,0)=0 ORDER BY ${body.done ? 'r.insp_at DESC LIMIT 60' : 'COALESCE(r.decided_at, r.created_at) ASC LIMIT 200'}`).all();
    return json({ ok: true, items: results });
  }
  if (path === '/api/inspect/decide') {
    const r = await env.DB.prepare('SELECT * FROM returns WHERE id=?1').bind(String(body.id || '')).first(); if (!r) return bad('İade bulunamadı.', 404);
    const qty = Math.max(1, Number(r.qty) || 1), ok = Math.max(0, Math.min(qty, parseInt(body.ok, 10) || 0)), broken = qty - ok;
    const st = [];
    if (r.inspect === 'done') { // düzeltme: önceki sağlam adet geri alınır
      const prev = Number(r.insp_ok) || 0; if (prev) st.push(...changeQty(env, r.pkey, -prev, { type: 'adjust', channel: r.channel, ref: r.order_no, note: 'Kusurlu iade kontrolü düzeltildi' })); }
    else if (r.inspect !== 'pending') return bad('Bu iade kontrol beklemiyor.');
    if (ok) st.push(...changeQty(env, r.pkey, ok, { type: 'ret', channel: r.channel, ref: r.order_no, note: `Kusurlu iade kontrol edildi: ${ok} sağlam, stoğa eklendi` }));
    if (broken) st.push(env.DB.prepare(`INSERT INTO moves(t, pkey, sku, name, delta, after, type, channel, ref, note) SELECT ?1, key, sku, name, 0, qty, 'adjust', ?2, ?3, ?4 FROM products WHERE key=?5`).bind(iso(), r.channel, r.order_no, `Kusurlu iade: ${broken} adet kırık/kullanılamaz (ziyan, stoğa eklenmedi)`, r.pkey));
    st.push(env.DB.prepare(`UPDATE returns SET inspect='done', insp_ok=?2, insp_at=?3 WHERE id=?1`).bind(r.id, ok, iso()));
    const o = await env.DB.prepare('SELECT date FROM orders WHERE id=?1').bind(r.order_id).first();
    if (o && o.date) st.push(env.DB.prepare('DELETE FROM daily_stats WHERE day=?1').bind(trDay(Date.parse(o.date))));
    st.push(setStmt(env, 'home_cache', ''), REV(env));
    await env.DB.batch(st);
    return json({ ok: true, okQty: ok, broken });
  }
  // Kabul edilmiş bir iadeyi elle kontrole al (ör. sebebi kusurlu yazmayan ama kırık gelen ürün): eklenen iade stoğu geri alınır
  if (path === '/api/inspect/add') {
    const r = await env.DB.prepare('SELECT * FROM returns WHERE id=?1').bind(String(body.id || '')).first(); if (!r) return bad('İade bulunamadı.', 404);
    if (r.status !== 'accepted' || r.kept) return bad('Yalnız depoya ulaşıp kabul edilmiş iadeler kontrole alınabilir.');
    if (r.inspect) return bad('Bu iade zaten kusurlu iadeler panelinde.');
    const mv = await env.DB.prepare(`SELECT COALESCE(SUM(delta),0) n FROM moves WHERE ref=?1 AND pkey=?2 AND type='ret'`).bind(r.order_no, r.pkey).first();
    const added = Math.min(Number(r.qty) || 0, Math.max(0, Number(mv && mv.n) || 0));
    await env.DB.batch([...(added ? changeQty(env, r.pkey, -added, { type: 'adjust', channel: r.channel, ref: r.order_no, note: 'Kusurlu iade kontrolüne alındı; iade stoğu geri alındı' }) : []), env.DB.prepare(`UPDATE returns SET inspect='pending', insp_ok=NULL, insp_at=NULL WHERE id=?1`).bind(r.id), REV(env)]);
    return json({ ok: true });
  }
  if (path === '/api/returns/kept') {
    // Ürün müşteride kaldı (ücret iadesi yapıldı, ürün geri gelmeyecek): stoğa eklenmez/eklendiyse geri alınır; kârda ürün maliyeti zarar sayılır, dönüş kargosu yok
    const r = await env.DB.prepare('SELECT * FROM returns WHERE id=?1').bind(String(body.id || '')).first(); if (!r) return bad('İade bulunamadı.', 404);
    const kept = !!body.kept; if (!!r.kept === kept) return json({ ok: true });
    const st = [env.DB.prepare('UPDATE returns SET kept=?2 WHERE id=?1').bind(r.id, kept ? 1 : 0)];
    if (r.status === 'accepted') {
      const mv = await env.DB.prepare(`SELECT COALESCE(SUM(delta),0) n FROM moves WHERE ref=?1 AND pkey=?2 AND (type='ret' OR note LIKE 'Ürün müşteride kaldı%')`).bind(r.order_no, r.pkey).first();
      const added = Number(mv && mv.n) || 0;
      if (kept && added > 0) st.push(...changeQty(env, r.pkey, -Math.min(added, r.qty), { type: 'adjust', channel: r.channel, ref: r.order_no, note: 'Ürün müşteride kaldı; iade stoğu geri alındı' }));
      if (!kept && added < r.qty) st.push(...changeQty(env, r.pkey, r.qty - Math.max(0, added), { type: 'ret', channel: r.channel, ref: r.order_no, note: 'Ürün iade geldi; stoğa eklendi' }));
    }
    const o = await env.DB.prepare('SELECT date FROM orders WHERE id=?1').bind(r.order_id).first();
    if (o && o.date) st.push(env.DB.prepare('DELETE FROM daily_stats WHERE day=?1').bind(trDay(Date.parse(o.date))));
    st.push(setStmt(env, 'home_cache', ''), REV(env));
    await env.DB.batch(st);
    return json({ ok: true });
  }
  if (path === '/api/orders/ty-diag') {
    // Teşhis: bir siparişin Trendyol'daki iade/talep kayıtları ve cari hesap hareketleri (para nasıl kesildi/iade edildi). Müşteri bilgisi çıkarılır.
    if (!tyConfigured(env)) return bad('Trendyol bağlı değil.');
    const no = String(body.orderNo || '').trim(); if (!/^\d{5,20}$/.test(no)) return bad('Sipariş no geçersiz.');
    const sid = env.TRENDYOL_SELLER_ID, now = Date.now(), out = { orderNo: no, claims: [], fin: [], other: [], app: {}, errors: [] };
    const PII = /customer|address|firstName|lastName|phone|email|fullName|otp|identity|taxNumber|name$/i;
    const flat = (o, pre = '', acc = {}, d = 0) => { if (d > 4 || !o || typeof o !== 'object') return acc; for (const [k, v] of Object.entries(o)) { const key = pre ? pre + '.' + k : k; if (PII.test(k) && !/reason|status|product/i.test(key)) continue; if (v && typeof v === 'object') { if (Array.isArray(v)) v.slice(0, 6).forEach((x, i) => flat(x, key + '[' + i + ']', acc, d + 1)); else flat(v, key, acc, d + 1); } else if (v !== null && v !== '' && !/image|url$/i.test(k)) acc[key] = typeof v === 'number' && v > 1e12 ? iso(v + TY_TZ).slice(0, 16).replace('T', ' ') : String(v).slice(0, 120); } return acc; };
    try { const r = await ty(env, `order/sellers/${sid}/claims`, { orderNumber: no, startDate: now - 60 * 86400000, endDate: now, size: 20, page: 0 }); out.claims = (r.content || []).map(c => flat(c)); } catch (e) { out.errors.push('Talepler: ' + String(e.message || e).slice(0, 120)); }
    for (const type of FIN_TYPES.split(',')) {
      try { for (let page = 0; page < 5; page++) { const r = await ty(env, `finance/che/sellers/${sid}/settlements`, { transactionType: type, startDate: now - 15 * 86400000 + 60000, endDate: now, page, size: 1000, supplierId: sid });
        for (const x of (r.content || [])) if (String(x.orderNumber) === no) out.fin.push({ type, at: x.transactionDate ? iso(Number(x.transactionDate) + TY_TZ).slice(0, 16).replace('T', ' ') : '', desc: x.description || x.transactionType || '', credit: Number(x.credit) || 0, debt: Number(x.debt) || 0, commission: Number(x.commissionAmount) || 0, sellerRevenue: Number(x.sellerRevenue) || 0, rate: x.commissionRate ?? null });
        if (page + 1 >= (r.totalPages || 0)) break; } }
      catch (e) { out.errors.push(type + ': ' + String(e.message || e).slice(0, 100)); }
    }
    try { for (let page = 0; page < 5; page++) { const r = await ty(env, `finance/che/sellers/${sid}/otherfinancials`, { transactionType: 'DeductionInvoices', startDate: now - 15 * 86400000 + 60000, endDate: now, page, size: 500, supplierId: sid });
      for (const x of (r.content || [])) if (String(x.orderNumber || '') === no || JSON.stringify(x).includes(no)) out.other.push({ at: x.transactionDate ? iso(Number(x.transactionDate) + TY_TZ).slice(0, 16).replace('T', ' ') : '', type: x.transactionType || '', desc: x.description || '', credit: Number(x.credit) || 0, debt: Number(x.debt) || 0 });
      if (page + 1 >= (r.totalPages || 0)) break; } }
    catch (e) { out.errors.push('Kesinti faturaları: ' + String(e.message || e).slice(0, 100)); }
    // Paketin Trendyol'daki güncel ham bilgisi: desi alanları ve durum geçmişi (müşteri bilgisi yok)
    out.pkgs = [];
    try { const r = await ty(env, `order/sellers/${sid}/orders`, { orderNumber: no, size: 50, page: 0 });
      for (const p of (r.content || [])) { const dz = {}; const walk = (o, pre, d) => { if (!o || typeof o !== 'object' || d > 3) return; for (const [k, v] of Object.entries(o)) { const key = pre ? pre + '.' + k : k; if (/desi|deci|weight|dimension/i.test(k) && (v === null || typeof v !== 'object')) dz[key] = v; else if (v && typeof v === 'object' && !Array.isArray(v) && !/address|customer|invoice/i.test(k)) walk(v, key, d + 1); } }; walk(p, '', 0);
        for (const [i, l] of (p.lines || []).entries()) for (const [k, v] of Object.entries(l || {})) if (/desi|deci|weight|dimension/i.test(k) && (v === null || typeof v !== 'object')) dz['lines[' + i + '].' + k] = v;
        out.pkgs.push({ id: String(p.shipmentPackageId || p.id), status: p.shipmentPackageStatus || p.status || '', carrier: p.cargoProviderName || '', desi: dz,
          hist: (p.packageHistories || []).map(h => ({ st: h.status, at: Number(h.createdDate) > 0 ? iso(Number(h.createdDate) + TY_TZ).slice(0, 16).replace('T', ' ') : '' })) }); } }
    catch (e) { out.errors.push('Paket: ' + String(e.message || e).slice(0, 120)); }
    const oid = orderId('trendyol', no);
    const [rr, ff, mm] = await env.DB.batch([env.DB.prepare('SELECT id, sku, qty, status, ext_status, note, kept, created_at, decided_at FROM returns WHERE order_id=?1').bind(oid), env.DB.prepare('SELECT * FROM order_fin WHERE order_no=?1').bind(no), env.DB.prepare('SELECT type, amount, date FROM fin_misc WHERE order_no=?1').bind(no)]);
    out.app = { returns: rr.results, fin: ff.results[0] || null, misc: mm.results };
    return json(out);
  }
  if (path === '/api/returns/shape') {
    // Teşhis: açık bir Trendyol iadesinin kaydında ve geçmişinde gelen alan adları (müşteri bilgisi çıkarılır)
    if (!tyConfigured(env)) return bad('Trendyol bağlı değil.');
    const row = await env.DB.prepare(`SELECT order_no, claim_id, item_id FROM returns WHERE channel='trendyol' AND claim_id IS NOT NULL AND claim_id<>'-' AND item_id IS NOT NULL ORDER BY (ext_status='WaitingInAction') DESC, created_at DESC LIMIT 1`).first();
    if (!row) return bad('Kontrol edilecek iade bulunamadı.');
    const clean = (l) => l.filter(k => !/customer|address|firstName|lastName|phone|email|fullName|sellerOtp/i.test(k));
    const out = { orderNo: row.order_no, claim: [], audit: [], errors: [] };
    try { const r = await ty(env, `order/sellers/${env.TRENDYOL_SELLER_ID}/claims`, { claimIds: row.claim_id, size: 5, page: 0 }); out.claim = clean([...keyPaths((r.content || [])[0] || {})]); } catch (e) { out.errors.push('claim: ' + e.message); }
    out.pkgs = [];
    try { const n = Date.now(); const r = await ty(env, `order/sellers/${env.TRENDYOL_SELLER_ID}/v2/orders`, { orderNumber: row.order_no, startDate: n - 30 * 86400000, endDate: n + TY_TZ, size: 20, page: 0 });
      for (const p of (r.content || [])) out.pkgs.push(['id=' + (p.shipmentPackageId || p.id), 'status=' + (p.shipmentPackageStatus || p.status), ...Object.entries(p).filter(([k, v]) => /desi|deci|type|return|claim/i.test(k) && (v === null || typeof v !== 'object')).map(([k, v]) => k + '=' + String(v).slice(0, 30))].join(' · ')); } catch (e) { out.errors.push('orders: ' + e.message); }
    try { const r = await ty(env, `order/sellers/${env.TRENDYOL_SELLER_ID}/claims/items/${encodeURIComponent(row.item_id)}/audit`, {}); out.audit = clean([...keyPaths(Array.isArray(r) ? r : r)]).slice(0, 80); } catch (e) { out.errors.push('audit: ' + e.message); }
    return json(out);
  }
  if (path === '/api/labels/pending') {
    // Kargo etiketi için bekleyen paketler (Trendyol'da Yeni + İşleme alınan), güncel takip numarası ve adresle
    if (!tyConfigured(env)) return bad('Trendyol bağlı değil.');
    const sid = env.TRENDYOL_SELLER_ID, now = Date.now(), out = [];
    for (const status of ['Created', 'Picking', 'Invoiced']) {
      for (let page = 0; page < 5; page++) {
        let r;
        try { r = await ty(env, `order/sellers/${sid}/orders`, { status, startDate: now - 13 * 86400000, endDate: now + TY_TZ, size: 200, page, orderByField: 'PackageLastModifiedDate', orderByDirection: 'DESC' }); }
        catch (e) { return bad('Trendyol siparişleri alınamadı: ' + e.message, 502); }
        for (const p of (r.content || [])) {
          const sa = p.shipmentAddress || {}, t = (v) => String(v || '').trim();
          out.push({ pkgId: String(p.shipmentPackageId || p.id), orderNo: String(p.orderNumber || ''), status: p.shipmentPackageStatus || p.status || status,
            date: p.orderDate ? iso(Number(p.orderDate) - TY_ORDER_DATE_SHIFT) : null, provider: t(p.cargoProviderName), tracking: t(p.cargoTrackingNumber), sender: t(p.cargoSenderNumber),
            desi: Number(p.cargoDeci ?? p.deci) || null, fast: /sameday|bugun|bugün/i.test(String(p.fastDeliveryType || '')),
            to: { name: t(sa.fullName) || t([p.customerFirstName, p.customerLastName].filter(Boolean).join(' ')), address: t(sa.fullAddress || [sa.address1, sa.address2].filter(Boolean).join(' ')), district: t(sa.district), city: t(sa.city), phone: t(sa.phone) },
            total: Number(p.totalPrice ?? p.packageTotalPrice) || null,
            lines: (p.lines || []).filter(l => !/cancel|iptal/i.test(String(l.orderLineItemStatusName || ''))).map(l => { const q = Number(l.quantity) || 1, unit = Number(l.price) || 0;
              return { sku: t(l.merchantSku || l.stockCode || l.barcode), barcode: t(l.barcode), name: t(l.productName), size: t(l.productSize), color: t(l.productColor), qty: q, unit, amount: Number(l.amount) > 0 ? Number(l.amount) : Math.round(unit * q * 100) / 100 }; }) });
        }
        if (page + 1 >= (r.totalPages || 0)) break;
      }
    }
    out.sort((a, b) => String(a.date).localeCompare(String(b.date)));
    // PDF'e dönüştürülmüş (kayıtlı) paketler
    const pr = new Map((await selectIn(env, 'SELECT pkg_id, printed_at FROM label_printed', 'pkg_id', out.map(x => x.pkgId))).map(r => [String(r.pkg_id), r.printed_at]));
    for (const x of out) x.printedAt = pr.get(x.pkgId) || null;
    // Ürün resimleri (100×150 etikette ürünün yanında); stok kodundan, Türkçe İ/I farkı gözetmeden
    try { const fm = await skuFoldMap(env); const imgs = new Map((await env.DB.prepare(`SELECT key, image FROM products WHERE image<>''`).all()).results.map(r => [r.key, r.image]));
      for (const x of out) for (const l of x.lines) { const e = fm.get(skuFold(l.sku)); l.image = (e && imgs.get(e.key)) || imgs.get(skuKey(l.sku)) || ''; } } catch (e) {}
    // Lilya ürün kodu (ilanın bağlı olduğu ürün) ve paket adedi: kağıtlarda stok kodu yerine ürün kodu yazılır
    try { const lm = await listingMap(env, 'trendyol', out.flatMap(x => x.lines.map(l => l.barcode)));
      const keys = [...new Set([...lm.values()].map(v => v.pkey))];
      const pr = new Map((await selectIn(env, 'SELECT key, code, image FROM products', 'key', keys)).map(r => [r.key, r]));
      for (const x of out) for (const l of x.lines) { const e = lm.get(l.barcode); const p = e && pr.get(e.pkey); if (p) { l.code = p.code || ''; l.factor = e.factor; if (p.image) l.image = p.image; } } } catch (e) {}
    return json({ ok: true, sellerId: String(env.TRENDYOL_SELLER_ID || ''), packages: out });
  }
  if (path === '/api/labels/mark') {
    const ids = (Array.isArray(body.items) ? body.items : []).slice(0, 500).filter(x => x && x.pkgId);
    if (!ids.length) return bad('Paket seçilmedi.');
    const now = iso(), st = ids.map(x => body.printed === false ? env.DB.prepare('DELETE FROM label_printed WHERE pkg_id=?1').bind(String(x.pkgId))
      : env.DB.prepare('INSERT INTO label_printed(pkg_id, order_no, printed_at) VALUES(?1,?2,?3) ON CONFLICT(pkg_id) DO UPDATE SET printed_at=excluded.printed_at').bind(String(x.pkgId), String(x.orderNo || ''), now));
    for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
    await env.DB.batch([REV(env)]);
    return json({ ok: true });
  }
  if (path === '/api/returns/reasons') {
    if (!tyConfigured(env)) return bad('Trendyol bağlı değil.');
    try { return json({ reasons: await claimIssueReasons(env), noFile: [...CLAIM_NOFILE] }); } catch (e) { return bad('Ret sebepleri alınamadı: ' + e.message, 502); }
  }
  if (path === '/api/returns/ty-reject') {
    if (!multipart) return bad('Geçersiz istek.');
    const fd = await req.formData();
    let ids = []; try { ids = JSON.parse(String(fd.get('ids') || '[]')); } catch (e) {}
    const g = await loadClaimGroup(env, ids); if (g.err) return bad(g.err, g.code || 400);
    const rows = g.rows; const cid = rows[0].claim_id;
    if (!cid || cid === '-' || rows.some(r => r.claim_id !== cid || r.ext_status !== 'WaitingInAction' || !r.item_id)) return bad('Ret talebi yalnızca Trendyol\'da "Aksiyon bekliyor" durumundaki iadeler için gönderilebilir.', 409);
    const reasonId = Number(fd.get('reasonId')); const desc = String(fd.get('description') || '').trim().slice(0, 500);
    if (!reasonId) return bad('Ret sebebini seç.');
    if (!desc) return bad('Açıklama yaz.');
    const files = fd.getAll('files').filter(f => f && typeof f === 'object' && f.size > 0);
    if (!files.length && !CLAIM_NOFILE.has(reasonId)) return bad('Bu ret sebebi için fotoğraf ya da belge eklemen gerekiyor.');
    if (files.some(f => f.size > 5 * 1024 * 1024)) return bad('Her dosya en fazla 5 MB olabilir.');
    const out = new FormData(); for (const f of files.slice(0, 5)) out.append('files', f, f.name || 'ek');
    let reasonName = String(reasonId); try { const l = await claimIssueReasons(env); const m = l.find(x => x.id === reasonId); if (m) reasonName = m.name; } catch (e) {}
    try { await tySend(env, 'POST', `order/sellers/${env.TRENDYOL_SELLER_ID}/claims/${encodeURIComponent(cid)}/issue`, { claimIssueReasonId: reasonId, claimItemIdList: rows.map(r => r.item_id).join(','), description: desc }, out); }
    catch (e) { return bad('Trendyol ret talebi başarısız: ' + e.message, 502); }
    const now = iso(), note = ('Ret talebi gönderildi: ' + reasonName).slice(0, 300);
    // Stok değişmez; Trendyol talebi sonuçlandırınca (Reddedildi / Onaylandı) durum eşitlemeyle güncellenir
    await env.DB.batch([...rows.map(r => env.DB.prepare(`UPDATE returns SET ext_status='InAnalysis', ext_at=?2, note=?3 WHERE id=?1 AND status='requested'`).bind(r.id, now, note)), REV(env)]);
    return json({ ok: true });
  }
  if (path === '/api/settings') {
    const st = [];
    if (body.startedAt) { const d = Date.parse(body.startedAt); if (!d) return bad('Tarih geçersiz.'); st.push(setStmt(env, 'started_at', iso(d)), setStmt(env, 'started_at_auto', '0')); }
    if (body.autoAccept !== undefined) st.push(setStmt(env, 'auto_accept', body.autoAccept ? '1' : '0'));
    if (body.prodInitial !== undefined) st.push(setStmt(env, 'ty_prod_initial', body.prodInitial ? '1' : '0'));
    if (body.desiTable !== undefined) { const t = parseDesiTable(JSON.stringify(body.desiTable)); st.push(setStmt(env, 'desi_table', JSON.stringify(t))); }
    if (body.desiTables !== undefined) { const t = { tex: parseDesiTable(JSON.stringify((body.desiTables || {}).tex || [])), ptt: parseDesiTable(JSON.stringify((body.desiTables || {}).ptt || [])) }; if (!t.tex.length || !t.ptt.length) return bad('İki desi tablosu da en az bir satır içermeli.'); st.push(setStmt(env, 'desi_tables', JSON.stringify(t))); }
    if (body.desiMode !== undefined) st.push(setStmt(env, 'cargo_desi_mode', body.desiMode ? '1' : '0'));
    for (const [k, f] of [['feeCargoT1b', 'fee_cargo_t1b'], ['feeCargoT2b', 'fee_cargo_t2b'], ['feeCargoT1', 'fee_cargo_t1'], ['feeCargoT2', 'fee_cargo_t2'], ['feeCargoT3', 'fee_cargo_t3'], ['feeServiceTy', 'fee_service_ty'], ['feeServiceFast', 'fee_service_fast'], ['serviceCutoff', 'service_cutoff'], ['baremMaxDesi', 'barem_max_desi'], ['feeCargoSh', 'fee_cargo_sh'], ['feePackOrder', 'fee_pack_order'], ['feePackUnit', 'fee_pack_unit'], ['feePackOrderSh', 'fee_pack_order_sh'], ['feePackUnitSh', 'fee_pack_unit_sh'], ['feePackOrderKb', 'fee_pack_order_kb'], ['feePackUnitKb', 'fee_pack_unit_kb'], ['shComm', 'fee_sh_comm'], ['srSms', 'sr_sms_fee'], ['stopaj', 'stopaj']]) {
      if (body[k] !== undefined) { const n = numOrNull(body[k]); if (n === null || n < 0 || n > 100000) return bad('Gider değeri geçersiz.'); st.push(setStmt(env, f, n)); }
    }
    if (body.pushStock !== undefined) st.push(setStmt(env, 'ty_push', body.pushStock ? '1' : '0'));
    if (body.srSmsUntil !== undefined) { const v = String(body.srSmsUntil || ''); if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) return bad('Tarih geçersiz.'); st.push(setStmt(env, 'sr_sms_until', v), env.DB.prepare('DELETE FROM daily_stats WHERE day >= ?1').bind('2026-10-17'), setStmt(env, 'home_cache', '')); }
    if (body.reportStart !== undefined) { const v = String(body.reportStart || ''); if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) return bad('Tarih geçersiz.'); st.push(setStmt(env, 'report_start', v), env.DB.prepare('DELETE FROM daily_stats'), env.DB.prepare('DELETE FROM product_daily'), setStmt(env, 'stats_first', ''), setStmt(env, 'stats_cursor', ''), setStmt(env, 'home_cache', '')); RS_CACHE = { v, at: Date.now() }; }
    if (body.resyncProducts) st.push(setStmt(env, 'ty_prod_page', 0), setStmt(env, 'ty_prod_done', '1970-01-01T00:00:00.000Z'));
    // Kesinti/paketleme değerleri değişince raporlardaki kayıtlı günler yeniden hesaplanır
    if (['feeCargoT1b','feeCargoT2b','feeCargoT1','feeCargoT2','feeCargoT3','feeServiceTy','feeServiceFast','serviceCutoff','baremMaxDesi','feeCargoSh','feePackOrder','feePackUnit','feePackOrderSh','feePackUnitSh','feePackOrderKb','feePackUnitKb','shComm','srSms','stopaj','desiTables','desiMode'].some(k => body[k] !== undefined)) st.push(env.DB.prepare('DELETE FROM daily_stats'), env.DB.prepare('DELETE FROM product_daily'), setStmt(env, 'home_cache', ''));
    if (st.length) { st.push(REV(env)); await env.DB.batch(st); }
    return json({ ok: true });
  }
  if (path === '/api/ingest/orders') {
    if (!Array.isArray(body.orders) || body.orders.length > 300) return bad('Sipariş listesi geçersiz.');
    const st = await ingestOrders(env, String(body.channel || 'manuel'), body.orders, { dry: !!body.dry, source: 'import' });
    if (!body.dry && body.label) await setSetting(env, 'last_import', JSON.stringify({ at: iso(), label: String(body.label).slice(0, 160) }));
    return json({ ok: true, stats: st });
  }
  if (path === '/api/ingest/products') {
    if (!Array.isArray(body.items) || body.items.length > 1000) return bad('Ürün listesi geçersiz.');
    const st = await ingestProducts(env, String(body.channel || 'manuel'), body.items, { dry: !!body.dry, useStock: !!body.useStock, overwrite: !!body.overwrite });
    if (!body.dry && body.label) await setSetting(env, 'last_import', JSON.stringify({ at: iso(), label: String(body.label).slice(0, 160) }));
    return json({ ok: true, stats: st });
  }
  if (path === '/api/profit') {
    const from = Date.parse(body.from), to = Date.parse(body.to);
    if (!from || !to || to <= from || to - from > 400 * 86400000) return bad('Tarih aralığı geçersiz.');
    // Hız ölçümü: veritabanı bekleme süresi (ping) ve toplam süre Bağlantılar'da görünür
    const t0 = Date.now(); await env.DB.prepare('SELECT 1').first(); const ping = Date.now() - t0;
    const ch = ['trendyol', 'shopify'].includes(body.channel) ? body.channel : '';
    const out = await computeProfit(env, iso(from), iso(to), ch); const ms = Date.now() - t0;
    try { await setSetting(env, 'perf_profit', JSON.stringify({ at: iso(), days: Math.round((to - from) / 86400000), orders: out.orders.length, ms, ping, ph: PERF_LAST, cold: COLD_MS })); } catch (e) {}
    return json(out);
  }
  if (path === '/api/pricing') return json(await computePricing(env));
  if (path === '/api/finance/details') {
    // Trendyol panelinden indirilen fatura "detay" Excel'leri: sipariş bazında gerçek hizmet bedeli ve ceza tutarları
    const rows = Array.isArray(body.rows) ? body.rows : null; if (!rows || rows.length > 20000) return bad('Detay satırları geçersiz.');
    const inv = String(body.invoice || 'x').replace(/[^0-9A-Za-z-]/g, '').slice(0, 40) || 'x'; const kind = body.kind; const st = []; const now = iso();
    if (kind === 'service') {
      const by = new Map(); for (const r of rows) { const no = String(r.orderNo || '').trim(); const a = Number(r.amount); if (!no || !Number.isFinite(a)) continue; by.set(no, Math.round(((by.get(no) || 0) + a) * 100) / 100); }
      for (const [no, a] of by) st.push(env.DB.prepare(`INSERT INTO order_fin(order_no,service,updated_at) VALUES(?1,?2,?3) ON CONFLICT(order_no) DO UPDATE SET service=excluded.service, updated_at=excluded.updated_at WHERE order_fin.service IS NOT excluded.service`).bind(no, a, now));
    } else if (kind === 'penalty') {
      rows.forEach((r, i) => { const no = String(r.orderNo || '').trim(); const a = Number(r.amount); if (!no || !Number.isFinite(a) || !a) return;
        st.push(env.DB.prepare(`INSERT INTO fin_misc(id,order_no,date,type,amount,descr) VALUES(?1,?2,?3,?4,?5,?6) ON CONFLICT(id) DO UPDATE SET amount=excluded.amount, type=excluded.type, order_no=excluded.order_no`)
          .bind(('xl|' + inv + '|' + no + '|' + i).slice(0, 120), no, now, String(r.type || 'Ceza').slice(0, 80), Math.round(a * 100) / 100, 'Detay dosyasından')); });
    } else return bad('Bilinmeyen detay türü.');
    st.push(REV(env), setStmt(env, 'fin_det_at', now), env.DB.prepare('DELETE FROM daily_stats'), env.DB.prepare('DELETE FROM product_daily'), setStmt(env, 'home_cache', '')); for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
    return json({ ok: true, saved: st.length - 5 });
  }
  if (path === '/api/products/sameday') {
    const v = body.on ? 1 : 0; const keys = Array.isArray(body.keys) ? body.keys.map(String) : null;
    if (keys) { const st = keys.map(k => env.DB.prepare('UPDATE products SET same_day=?1 WHERE key=?2').bind(v, k)); st.push(REV(env)); for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90)); }
    else await env.DB.batch([env.DB.prepare('UPDATE products SET same_day=?1').bind(v), REV(env)]);
    return json({ ok: true });
  }
  if (path.startsWith('/api/kb/')) return bad('Kristal Bardak Backstage\'den kaldırıldı.', 410); // 24.11.2026
  if (path === '/api/kb/info') {
    const [c, t, l] = await env.DB.batch([env.DB.prepare(`SELECT COUNT(*) n, MAX(created_at) last FROM kb_orders WHERE COALESCE(test,0)=0`), env.DB.prepare(`SELECT no, src, created_at FROM kb_orders WHERE test=1 ORDER BY created_at DESC LIMIT 20`), env.DB.prepare(`SELECT no, src, at, tutar, cancelled_at FROM kb_orders WHERE COALESCE(test,0)=0 ORDER BY at DESC LIMIT 5`)]);
    const pk = await kbProducts(env), pr = (await selectIn(env, 'SELECT key, code, name, qty, cost, desi, desi_m FROM products', 'key', [pk.elmas, pk.kristal]));
    return json({ ok: true, url: new URL(req.url).origin + '/api/kristal-bardak/order', secret: !!env.KB_WEBHOOK_SECRET, n: (c.results[0] || {}).n || 0, last: (c.results[0] || {}).last || null, tests: t.results, recent: l.results, products: pr });
  }
  if (path === '/api/kb/test') { const now = new Date(Date.now() + 3 * 3600000), id = 'TEST-' + now.toISOString().replace(/\D/g, '').slice(0, 14);
    const { o, err } = kbParse({ siparisNo: id, tarih: iso(), ad: 'Test Müşteri', telefon: '05321234567', il: 'Ankara', ilce: 'Çankaya', adres: 'Test adresi', not: 'test', model: 'Karışık', adet: 2, elmasAdet: 1, kristalAdet: 1, tutar: 800, odeme: 'kapida' }); if (err) return bad(err);
    const r = await kbSave(env, o, true); return json({ ok: true, id: r.id }); }
  if (path === '/api/kb/test-clear') { const r = await env.DB.prepare('DELETE FROM kb_orders WHERE test=1').run(); return json({ ok: true, n: (r.meta && r.meta.changes) || 0 }); }
  if (path === '/api/kb/cancel') { // iptal / geri al: stok geri eklenir (ya da yeniden düşülür), sipariş ciroya girmez
    const no = String(body.no || ''), x = await env.DB.prepare('SELECT * FROM kb_orders WHERE no=?1 AND COALESCE(test,0)=0').bind(no).first(); if (!x) return bad('Sipariş bulunamadı.');
    const on = body.on !== false, d = JSON.parse(x.data || '{}');
    await kbIngest(env, x.no, x.at, d, on);
    await env.DB.batch([env.DB.prepare('UPDATE kb_orders SET cancelled_at=?2 WHERE no=?1').bind(no, on ? iso() : null), env.DB.prepare('DELETE FROM daily_stats WHERE day >= ?1').bind(trDay(Date.parse(x.at))), setStmt(env, 'home_cache', ''), REV(env)]);
    return json({ ok: true }); }
  if (path === '/api/kb/manual') { // Backstage'den elle girilen Kristal Bardak siparişi: onaylı gelir, Google E-Tablo'ya yazılmaz
    const el = Math.max(0, parseInt(body.elmas, 10) || 0), kr = Math.max(0, parseInt(body.kristal, 10) || 0), adet = el + kr, model = el && kr ? 'Karışık' : el ? 'Elmas' : kr ? 'Kristal' : '';
    const now = new Date(Date.now() + 3 * 3600000), sno = 'ELLE-' + now.toISOString().replace(/\D/g, '').slice(0, 14) + '-' + String(Math.floor(Math.random() * 900) + 100);
    const { o, err } = kbParse({ siparisNo: sno, tarih: iso(), ad: body.ad, telefon: body.telefon, il: body.il, ilce: body.ilce, adres: body.adres, not: body.not, model, adet,
      elmasAdet: el, kristalAdet: kr, tutar: body.tutar, odeme: 'kapida' }, true);
    if (err) return bad(err);
    const r = await kbSave(env, o, false, body.kanal === 'site' ? 'site' : 'whatsapp'), x = await env.DB.prepare('SELECT data FROM kb_orders WHERE no=?1').bind(r.id).first(), d = JSON.parse((x && x.data) || '{}');
    d.onay = iso(); d.elle = 1; await env.DB.prepare('UPDATE kb_orders SET data=?2 WHERE no=?1').bind(r.id, JSON.stringify(d)).run();
    return json({ ok: true, id: r.id });
  }
  if (path === '/api/kb/kanal-list') { // kanalı atanmamış eski siparişler + öneri (kişisel bilgi yok)
    const { results } = await env.DB.prepare(`SELECT no, at, src, tutar, cancelled_at FROM kb_orders WHERE COALESCE(test,0)=0 AND kanal IS NULL ORDER BY at`).all();
    return json({ ok: true, items: results.map(x => ({ no: x.no, day: trDay(Date.parse(x.at)), tutar: x.tutar, iptal: !!x.cancelled_at, kaynak: /^ELLE-/i.test(x.src || '') ? 'Backstage elle giriş' : 'Site', oneri: /^ELLE-/i.test(x.src || '') ? 'whatsapp' : 'site' })) });
  }
  if (path === '/api/kb/kanal-apply') { // senin onayladığın liste yazılır; sadece kanalı boş olanlar
    const items = (Array.isArray(body.items) ? body.items : []).filter(x => x && /^KB\d{6,}$/.test(String(x.no)) && ['site', 'whatsapp'].includes(x.kanal)).slice(0, 2000);
    const st = items.map(x => env.DB.prepare('UPDATE kb_orders SET kanal=?2 WHERE no=?1 AND kanal IS NULL').bind(x.no, x.kanal));
    for (let k = 0; k < st.length; k += 90) await env.DB.batch(st.slice(k, k + 90));
    return json({ ok: true, n: items.length });
  }
  if (path === '/api/kb/kanal-set') { // tek siparişin kanalını değiştir (sipariş detayından)
    const no = String(body.no || ''), k = body.kanal === 'site' ? 'site' : body.kanal === 'whatsapp' ? 'whatsapp' : null; if (!k) return bad('Kanal site ya da whatsapp olmalı.');
    await env.DB.prepare('UPDATE kb_orders SET kanal=?2 WHERE no=?1').bind(no, k).run(); return json({ ok: true });
  }
  if (path === '/api/kb/approve') { // Kristal Bardak siparişi onayı (müşteri arandı): onaysız sipariş Sürat Sorunlu'da kalır, barkod oluşturulamaz
    const no = String(body.no || ''), x = await env.DB.prepare('SELECT * FROM kb_orders WHERE no=?1 AND COALESCE(test,0)=0').bind(no).first(); if (!x) return bad('Sipariş bulunamadı.');
    const on = body.on !== false, d = JSON.parse(x.data || '{}');
    if (!on && (await env.DB.prepare(`SELECT 1 FROM sr_ship WHERE gid=?1 AND COALESCE(mode,'') <> 'manual'`).bind(kbGid(no)).first())) return bad('Sürat barkodu oluşturulmuş siparişin onayı geri alınamaz.');
    if (on) d.onay = iso(); else delete d.onay;
    await env.DB.prepare('UPDATE kb_orders SET data=?2 WHERE no=?1').bind(no, JSON.stringify(d)).run();
    return json({ ok: true, onay: d.onay || null });
  }
  if (path === '/api/kb/order') { const x = await env.DB.prepare('SELECT * FROM kb_orders WHERE no=?1').bind(String(body.no || '')).first(); if (!x) return bad('Sipariş bulunamadı.'); return json({ ok: true, order: { ...x, data: JSON.parse(x.data || '{}') } }); }
  if (path === '/api/orders/page') {
    // Sipariş ekranı: sayfa başına 100 sipariş; durum, kanal ve arama süzgeci sunucuda
    const size = Math.max(1, Math.min(100, intOr(body.size, 100))), page = Math.max(1, intOr(body.page, 1));
    const where = [], args = [];
    const f = String(body.filter || 'all');
    // Durum süzgeçleri (Trendyol paket durumu; Shopify: gönderilmemiş / yolda / teslim)
    const SH_UNF = `o.order_no IN (SELECT order_no FROM sh_unf WHERE data IS NOT NULL AND data<>'{}')`, SH_DLV = `(EXISTS(SELECT 1 FROM sh_pay p WHERE p.no=replace(replace(o.order_no,'#',''),'KB','') AND p.delivered IS NOT NULL) OR EXISTS(SELECT 1 FROM sr_cost c WHERE c.no=replace(replace(o.order_no,'#',''),'KB','') AND c.teslim IS NOT NULL AND c.teslim<>''))`;
    const KB_SENT = `EXISTS(SELECT 1 FROM sr_ship s WHERE s.gid='kb:'||o.order_no AND s.fulfilled_at IS NOT NULL)`, KB_DLV = `(EXISTS(SELECT 1 FROM sr_cost c WHERE c.no=replace(o.order_no,'KB','') AND c.teslim IS NOT NULL AND c.teslim<>'') OR EXISTS(SELECT 1 FROM sr_ship s WHERE s.gid='kb:'||o.order_no AND s.live_teslim IS NOT NULL))`; // Kristal Bardak: Sürat takip no'su gelince gönderildi
    if (f === 'delivered') where.push(`((o.channel='trendyol' AND o.order_no IN (SELECT order_no FROM audit_pkg WHERE status='Delivered')) OR (o.channel='shopify' AND ${SH_DLV}) OR (o.channel='kristal' AND ${KB_DLV}))`);
    else if (f === 'transit') where.push(`((o.channel='trendyol' AND o.order_no IN (SELECT order_no FROM audit_pkg WHERE status IN ('Shipped','AtCollectionPoint'))) OR (o.channel='shopify' AND o.status<>'cancelled' AND NOT ${SH_UNF} AND NOT ${SH_DLV} AND o.date >= '${iso(Date.now() - 30 * 86400000)}') OR (o.channel='kristal' AND o.status<>'cancelled' AND ${KB_SENT} AND NOT ${KB_DLV}))`);
    else if (f === 'new') where.push(`((o.channel='trendyol' AND o.order_no IN (SELECT a.order_no FROM audit_pkg a WHERE a.status IN ('Created','Picking','Invoiced') AND a.day >= '${trDay(Date.now() - 30 * 86400000)}')) OR (o.channel='shopify' AND o.status<>'cancelled' AND ${SH_UNF}) OR (o.channel='kristal' AND o.status<>'cancelled' AND NOT ${KB_SENT}))`);
    else if (f === 'printed') where.push(`o.channel='trendyol' AND o.order_no IN (SELECT a.order_no FROM audit_pkg a WHERE a.status IN ('Created','Picking','Invoiced') AND a.day >= '${trDay(Date.now() - 30 * 86400000)}' AND EXISTS(SELECT 1 FROM label_printed lp WHERE lp.pkg_id=a.pkg_id))`);
    else if (f === 'active') where.push(`o.status='active'`); else if (f === 'cancelled') where.push(`o.status IN ('cancelled','partial')`); else if (f === 'returned') where.push(`(o.status='returned' OR o.id IN (SELECT order_id FROM returns WHERE order_id<>'' AND status<>'rejected'))`);
    if (body.channel) { args.push(String(body.channel)); where.push(`o.channel=?${args.length}`); }
    const q = String(body.q || '').trim();
    if (q) {
      args.push('%' + q.replace(/[%_]/g, '') + '%'); const a1 = args.length;
      args.push('%' + q.toLocaleLowerCase('tr-TR').replace(/[%_]/g, '') + '%'); const a2 = args.length;
      const bc = await env.DB.prepare('SELECT sku FROM products WHERE barcode=?1').bind(q).first();
      let extra = ''; if (bc) { args.push('%' + bc.sku + '%'); extra = ` OR o.lines LIKE ?${args.length}`; }
      where.push(`(o.order_no LIKE ?${a1} OR c.sname LIKE ?${a2} OR o.lines LIKE ?${a1}${extra})`);
    }
    where.push(`o.channel<>'kristal'`); // Kristal Bardak kaldırıldı (24.11)
    const W = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const J = `FROM orders o LEFT JOIN order_cust c ON c.order_no=o.order_no AND o.channel IN ('trendyol','kristal') ${W}`;
    const [totR, listR] = await env.DB.batch([env.DB.prepare(`SELECT COUNT(*) n ${J}`).bind(...args), env.DB.prepare(`SELECT o.*, json_extract(c.data,'$.name') cname ${J} ORDER BY o.date DESC LIMIT ${size} OFFSET ${(page - 1) * size}`).bind(...args)]);
    const tot = totR.results[0], results = listR.results;
    // Kâr ayrı istekle gelir (liste beklemeden açılsın)
    if (body.prof === false) return json({ ok: true, page, size, total: tot ? tot.n : 0, orders: results.map(r => ({ ...mapOrder(r), prof: null })) });
    // Her siparişin kârı: Kâr ekranıyla aynı hesap, bu sayfadaki siparişlerin tarih aralığı için
    const prof = {};
    try {
      const ds = results.map(r => Date.parse(r.date)).filter(Number.isFinite);
      if (ds.length) {
        const pr = await computeProfit(env, iso(Math.min(...ds) - 1000), iso(Math.max(...ds) + 1000), '*') /* Shopify tarihleri milisaniyesiz ('…12Z'); metin karşılaştırmasında dışarıda kalmasın */;
        const ids = new Set(results.map(r => r.id));
        for (const x of pr.orders) if (ids.has(x.id)) prof[x.id] = { p: x.profit, r: x.revenue, a: !!x.actual };
      }
    } catch (e) {}
    return json({ ok: true, page, size, total: tot ? tot.n : 0, orders: results.map(r => ({ ...mapOrder(r), prof: prof[r.id] || null })) });
  }
  if (path === '/api/orders/profdet') {
    // Tek siparişin kâr dökümü (sipariş detayında gelir / gider kalemleri; Kâr ekranıyla aynı hesap)
    const id = String(body.id || ''); const r = await env.DB.prepare('SELECT date FROM orders WHERE id=?1').bind(id).first(); if (!r) return bad('Sipariş bulunamadı.', 404);
    const d = Date.parse(r.date); const pr = await computeProfit(env, iso(d - 1000), iso(d + 1000), '*'); const x = (pr.orders || []).find(y => y.id === id);
    return json({ ok: true, x: x || null, outOfRange: !x });
  }
  if (path === '/api/orders/prof') {
    // Listede görünen siparişlerin kârı (Kâr ekranıyla aynı hesap)
    const ids = (Array.isArray(body.ids) ? body.ids : []).map(String).slice(0, 100); const prof = {};
    if (ids.length) {
      const rows = await selectIn(env, 'SELECT id, date FROM orders', 'id', ids);
      const ds = rows.map(r => Date.parse(r.date)).filter(Number.isFinite);
      if (ds.length) { const pr = await computeProfit(env, iso(Math.min(...ds) - 1000), iso(Math.max(...ds) + 1000), '*') /* Shopify tarihleri milisaniyesiz ('…12Z'); metin karşılaştırmasında dışarıda kalmasın */; const want = new Set(ids); for (const x of pr.orders) if (want.has(x.id)) prof[x.id] = { p: x.profit, r: x.revenue, a: !!x.actual }; }
    }
    return json({ ok: true, prof });
  }
  if (path === '/api/orders/get') {
    // Tek sipariş: birincil anahtarla hızlı okuma (Kâr ekranından açılan eski siparişler için)
    const r = await env.DB.prepare(`SELECT o.*, json_extract(c.data,'$.name') cname FROM orders o LEFT JOIN order_cust c ON c.order_no=o.order_no AND o.channel='trendyol' WHERE o.id=?1`).bind(String(body.id || '')).first();
    return json({ ok: true, orders: r ? [mapOrder(r)] : [] });
  }
  if (path === '/api/orders/search') {
    // Sipariş no, müşteri adı, ürün adı / stok kodu / barkod ile arama (son 300 siparişin dışındakiler dahil)
    const q = String(body.q || '').trim(); if (q.length < 2) return json({ ok: true, orders: [] });
    const ql = '%' + q.toLocaleLowerCase('tr-TR').replace(/[%_]/g, '') + '%', qr = '%' + q.replace(/[%_]/g, '') + '%';
    const bc = await env.DB.prepare('SELECT sku FROM products WHERE barcode=?1').bind(q).first();
    const { results } = await env.DB.prepare(`SELECT o.*, json_extract(c.data,'$.name') cname FROM orders o LEFT JOIN order_cust c ON c.order_no=o.order_no AND o.channel='trendyol'
      WHERE o.order_no LIKE ?1 OR c.sname LIKE ?2 OR o.lines LIKE ?1 ${bc ? 'OR o.lines LIKE ?3' : ''} ORDER BY o.date DESC LIMIT 100`).bind(...(bc ? [qr, ql, '%' + bc.sku + '%'] : [qr, ql])).all();
    return json({ ok: true, orders: results.map(mapOrder) });
  }
  if (path === '/api/orders/customer') {
    const r = await env.DB.prepare('SELECT data, updated_at FROM order_cust WHERE order_no=?1').bind(String(body.orderNo || '')).first();
    return json({ ok: true, customer: r ? JSON.parse(r.data) : null });
  }
  if (path === '/api/ads') {
    const items = Array.isArray(body.items) ? body.items : null; if (!items || items.length > 1000) return bad('Reklam listesi geçersiz.');
    const ch = ['trendyol', 'shopify', 'hepsiburada', 'temu', 'diger'].includes(body.channel) ? body.channel : 'trendyol';
    const st = []; let n = 0;
    for (const it of items) {
      const day = String(it.day || ''); const amt = Number(it.amount);
      if (!/^20\d\d-\d\d-\d\d$/.test(day) || !Number.isFinite(amt) || amt < 0) return bad('Geçersiz satır: ' + day + ' · ' + it.amount);
      if (amt === 0) st.push(env.DB.prepare('DELETE FROM ad_spend WHERE day=?1 AND channel=?2').bind(day, ch));
      else st.push(env.DB.prepare('INSERT INTO ad_spend(day,channel,amount,source,updated_at) VALUES(?1,?2,?3,?4,?5) ON CONFLICT(day,channel) DO UPDATE SET amount=excluded.amount, source=excluded.source, updated_at=excluded.updated_at').bind(day, ch, Math.round(amt * 100) / 100, String(body.source || 'manuel').slice(0, 20), iso()));
      n++;
    }
    st.push(REV(env)); for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
    return json({ ok: true, saved: n });
  }
  if (path === '/api/audit') {
    const s = await getSettings(env, ['audit_state', 'audit_at', 'audit_started', 'audit_found', 'fin_backfill_day', 'recon_q']);
    let q = 0; try { q = JSON.parse(s.recon_q || '[]').length; } catch (e) {}
    return json({ state: s.audit_state || 'idle', at: s.audit_at, started: s.audit_started, found: Number(s.audit_found) || 0, scanDay: s.fin_backfill_day, queue: q, ...(await auditCompare(env, body.from)) });
  }
  if (path === '/api/audit/start') {
    if (!tyConfigured(env)) return bad('Trendyol bilgileri girilmemiş.');
    await env.DB.batch([setStmt(env, 'fin_backfill_day', '13'), setStmt(env, 'audit_state', 'running'), setStmt(env, 'audit_started', iso()), REV(env)]);
    return json({ ok: true });
  }
  if (path === '/api/audit/fix') {
    const c = await auditCompare(env); const nos = c.mismatches.map(m => m.orderNo);
    await processReconQueue(env, nos, 0); await setSetting(env, 'audit_state', 'fixing');
    return json({ ok: true, queued: nos.length });
  }
  if (path === '/api/finance/sync') {
    if (!tyConfigured(env)) return bad('Trendyol bilgileri girilmemiş.');
    try { const r = await syncTrendyolFinance(env, true); await setSetting(env, 'fin_err', ''); return json({ ok: true, result: r }); }
    catch (e) { await setSetting(env, 'fin_err', iso() + ' · Cari hesap ekstresi: ' + String(e.message || e).slice(0, 200)); return bad('Trendyol cari hesap ekstresi okunamadı: ' + String(e.message || e).slice(0, 200), 502); }
  }
  if (path === '/api/costs') {
    const items = Array.isArray(body.items) ? body.items : null;
    if (!items || items.length > 5000) return bad('Fiyat listesi geçersiz.');
    const bmap = await barcodeMap(env, items.filter(x => !String(x.sku || '').trim()).map(x => String(x.barcode || '').trim()));
    const want = new Map();
    for (const it of items) {
      let cost = numOrNull(it.cost); if (cost !== null && cost < 0) cost = null; if (cost === null && !body.setStock) continue;
      const r = resolveLine(it, bmap); if (!r) continue;
      const stock = body.setStock && it.stock !== null && it.stock !== undefined && it.stock !== '' && Number.isFinite(Number(it.stock)) && Number(it.stock) >= 0 ? Math.round(Number(it.stock)) : null;
      want.set(r.pkey, { cost: cost === null ? null : Math.round(cost * 100) / 100, stock, label: String(it.sku || it.barcode || '').trim() });
    }
    const rows = await selectIn(env, 'SELECT key, sku, name, cost, qty FROM products', 'key', [...want.keys()]);
    const found = new Map(rows.map(r => [r.key, r]));
    const stats = { updated: 0, unchanged: 0, notFound: 0, notFoundList: [], stockUpdated: 0, stockDelta: 0 };
    const changes = [], stockChanges = [];
    for (const [key, w] of want) {
      const p = found.get(key);
      if (!p) { stats.notFound++; if (stats.notFoundList.length < 20) stats.notFoundList.push(w.label); continue; }
      if (w.stock !== null && w.stock !== p.qty) { stats.stockUpdated++; stats.stockDelta += w.stock - p.qty; stockChanges.push({ key, sku: p.sku, name: p.name, oldQty: p.qty, qty: w.stock }); }
      if (w.cost === null) continue;
      if (p.cost !== null && Math.abs(p.cost - w.cost) < 0.005) { stats.unchanged++; continue; }
      stats.updated++; changes.push({ key, sku: p.sku, name: p.name, old: p.cost, cost: w.cost });
    }
    if (!body.dry && (changes.length || stockChanges.length)) {
      const now = iso();
      const all = [...changes.map(c => env.DB.prepare('UPDATE products SET cost=?1, cost_date=NULL, updated_at=?2 WHERE key=?3').bind(c.cost, now, c.key)),
        ...stockChanges.flatMap(c => setQty(env, c.key, c.qty, { type: 'count', channel: 'manuel', note: 'Excel ile stok güncelleme' }))];
      for (let i = 0; i < all.length; i += 80) { const part = all.slice(i, i + 80); part.push(REV(env)); await env.DB.batch(part); }
    }
    return json({ ok: true, stats, sample: changes.slice(0, 8), stockSample: stockChanges.slice(0, 8) });
  }
  if (path === '/api/sync') {
    if (!tyConfigured(env)) return bad('Trendyol bilgileri girilmemiş.');
    if (!(await tryLock(env, 60000))) return json({ ok: true, busy: true });
    try { const r = await pollOnce(env, true); return json({ ok: !r.error, result: r, error: r.error }); } finally { await unlock(env); }
  }
  if (path === '/api/export') {
    const [p, o, r, m, s] = await env.DB.batch(['products', 'orders', 'returns', 'moves', 'settings'].map(t => env.DB.prepare(`SELECT * FROM ${t}`)));
    return new Response(JSON.stringify({ app: 'lilya-backstage', format: 'd1', version: 2, exportedAt: iso(), products: p.results, orders: o.results, returns: r.results, moves: m.results, settings: s.results.filter(x => !['lock_sync', 'rev'].includes(x.k)) }), { headers: { 'content-type': 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="lilya-backstage-yedek-${iso().slice(0, 10)}.json"` } });
  }
  if (path === '/api/restore') {
    const table = body.table, rows = body.rows;
    const cols = { products: ['key', 'sku', 'name', 'barcode', 'image', 'channels', 'qty', 'cost', 'min', 'created_at', 'updated_at'], orders: ['id', 'channel', 'order_no', 'date', 'status', 'source', 'baseline', 'lines', 'version', 'created_at', 'updated_at'], returns: ['id', 'channel', 'order_no', 'order_id', 'line_key', 'pkey', 'sku', 'name', 'qty', 'status', 'source', 'note', 'ext_status', 'created_at', 'decided_at'], moves: ['id', 't', 'pkey', 'sku', 'name', 'delta', 'after', 'type', 'channel', 'ref', 'note'], settings: ['k', 'v'] }[table];
    if (!cols || !Array.isArray(rows) || rows.length > 200) return bad('Geri yükleme verisi geçersiz.');
    const st = rows.filter(r => !(table === 'settings' && ['lock_sync', 'rev'].includes(r.k))).map(r => env.DB.prepare(`INSERT OR REPLACE INTO ${table}(${cols.join(',')}) VALUES(${cols.map((_, i) => '?' + (i + 1)).join(',')})`).bind(...cols.map(c => r[c] === undefined ? null : r[c])));
    st.push(REV(env)); await env.DB.batch(st); return json({ ok: true, n: rows.length });
  }
  return bad('Bulunamadı', 404);
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url); const path = url.pathname;
    try {
      if (!env.APP_PASSWORD) return new Response('Kurulum eksik: APP_PASSWORD gizli değişkeni tanımlanmalı.', { status: 500, headers: { 'content-type': 'text/plain; charset=utf-8' } });
      // Sayfa ve simgeler veritabanını beklemeden hemen gönderilir
      if (path === '/hook/shopify') {
        if (req.method !== 'POST') return new Response('ok');
        await init(env); USE.req++;
        const raw = await req.arrayBuffer(); const c = await shCreds(env);
        if (!shConfigured(c)) return new Response('yok', { status: 404 });
        const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(c.secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
        const sig = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', key, raw))));
        if (sig !== (req.headers.get('x-shopify-hmac-sha256') || '')) return new Response('yetkisiz', { status: 401 });
        ctx.waitUntil((async () => { await sleep(1500); try { const r = await syncShopifyOrders(env, { pages: 1 }); await setSetting(env, 'sh_hook_at', iso() + ' · ' + (r ? r.orders + ' sipariş' : '')); } catch (e) { await setSetting(env, 'sh_err', iso() + ' · ' + String(e.message || e).slice(0, 200)); } })());
        return new Response('ok');
      }
      if (path === '/robots.txt') return new Response('User-agent: *\nAllow: /api/export/kristal/\nDisallow: /\n', { status: 200, headers: { 'content-type': 'text/plain' } });
      if (path.startsWith('/api/export/kristal/')) return kpExport(req, env, url); // reklam ajansı: salt okuma, gizli anahtarlı, kişisel veri yok
      if (path === '/api/kp/order') return kpApiOrder(req, env); // kristalbardak.com (Google Apps Script) → Kristal Bardak siparişi (Kristal Panel'in /api/order'ı ile aynı biçim)
      if (path === '/api/kristal-bardak/order') { if (true) return json({ ok: false, hata: 'yetkisiz' }, 401); /* 401: Apps Script tekrar denemez */ // 24.11.2026: Kristal Bardak siparişleri artık Backstage'e alınmıyor
        if (req.method !== 'POST') return json({ ok: false, hata: 'POST kullanılmalı' }, 405);
        const want = env.KB_WEBHOOK_SECRET, got = req.headers.get('x-kb-secret') || '';
        if (!want || !got || (await hmac('cmp', got)) !== (await hmac('cmp', want))) return json({ ok: false, hata: 'yetkisiz' }, 401);
        await init(env); USE.req++;
        const b = await req.json().catch(() => null); if (!b || typeof b !== 'object') return json({ ok: false, hata: 'JSON okunamadı' }, 400);
        const { o, err } = kbParse(b); if (err) return json({ ok: false, hata: err }, 400);
        try { const r = await kbSave(env, o, /^TEST/i.test(o.siparisNo), 'site'); return json({ ok: true, id: r.id, ...(r.tekrar ? { tekrar: true } : {}) }); }
        catch (e) { return json({ ok: false, hata: String(e.message || e).slice(0, 200) }, 500); }
      }
      if (path === '/hook/ty') {
        // Trendyol sipariş bildirimi: anahtar doğrulanır, yeni sipariş hemen işlenir
        if (req.method !== 'POST') return new Response('ok');
        await init(env); USE.req++;
        const key = await getSetting(env, 'hook_key');
        if (!key || req.headers.get('x-api-key') !== key) return new Response('yetkisiz', { status: 401 });
        const b = await req.json().catch(() => null);
        const pkgs = !b ? [] : Array.isArray(b) ? b : Array.isArray(b.content) ? b.content : [b];
        try { const r = await handleTyHook(env, pkgs); await setSetting(env, 'hook_at', iso() + ' · ' + (r.n ? r.n + ' yeni paket' : 'kayıtlı')); }
        catch (e) { await setSetting(env, 'hook_err', iso() + ' · ' + String(e.message || e).slice(0, 200)); }
        return json({ ok: true });
      }
      if (!path.startsWith('/api/') && path !== '/perf' && path !== '/__stats' && path !== '/__run' && path !== '/manifest.webmanifest' && path !== '/icon.svg' && path !== '/apple-touch-icon.png' && path !== '/icon-192.png' && path !== '/icon-512.png')
        { USE.req++; return new Response(APP_HTML, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' } }); }
      if (path.startsWith('/api/') && path !== '/api/logout' || path === '/perf' || path === '/__stats' || path === '/__run') await init(env);
      if (path === '/manifest.webmanifest') return new Response(JSON.stringify({ name: 'Lilya Backstage', short_name: 'Backstage', start_url: '/', display: 'standalone', background_color: '#f5f6f8', theme_color: '#0a0b10', icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' }] }), { headers: { 'content-type': 'application/manifest+json' } });
      if (path === '/icon.svg' || path === '/apple-touch-icon.png') return new Response(ICON_SVG, { headers: { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=86400' } });
      // Giriş ekranı bilgisi: kullanıcı adı belirlenmiş mi, Face ID kurulu mu
      if (path === '/api/auth/info') {
        const [n, nu] = await env.DB.batch([env.DB.prepare('SELECT COUNT(*) n FROM wa_creds'), env.DB.prepare('SELECT COUNT(*) n FROM users')]); const A = await authed(req, env);
        return json({ hasUser: !!(nu.results[0].n || await authUser(env)), passkeys: n.results[0].n || 0, authed: !!A, me: A ? { name: A.user.name, role: A.user.role } : null });
      }
      if (path === '/api/login' && req.method === 'POST') {
        const b = await req.json().catch(() => ({}));
        const name = userName(b.username), pw = typeof b.password === 'string' ? b.password : '';
        if (!name) return bad('Kullanıcı adını yaz.');
        const master = !!pw && (await hmac('cmp', pw)) === (await hmac('cmp', env.APP_PASSWORD));
        const nU = ((await env.DB.prepare('SELECT COUNT(*) n FROM users').first()) || {}).n || 0;
        let u = null;
        if (!nU) { // ilk kurulum: eski tek kullanıcı (uygulama şifresi) yönetici olur; şifresi aynı kalır
          const legacy = await authUser(env);
          if (!master || (legacy && legacy !== name)) { await sleep(900); return bad('Kullanıcı adı ya da şifre hatalı.', 401); }
          if (!USER_RE.test(name)) return bad('Kullanıcı adı 3-32 karakter olmalı; harf, rakam, nokta, tire kullanılabilir.');
          const h = await pwHash(pw);
          await env.DB.prepare('INSERT INTO users(name, hash, salt, role, active, ver, created_at) VALUES(?1,?2,?3,\'admin\',1,1,?4)').bind(name, h.hash, h.salt, iso()).run();
          u = await env.DB.prepare('SELECT * FROM users WHERE name=?1').bind(name).first();
          await env.DB.batch([env.DB.prepare('UPDATE wa_creds SET uid=?1 WHERE uid IS NULL').bind(u.id), setStmt(env, 'auth_user', name), setStmt(env, 'auth_user_tag', await hmac(env.APP_PASSWORD, 'user-tag'))]);
        } else {
          u = await env.DB.prepare('SELECT * FROM users WHERE name=?1').bind(name).first();
          const ok = u && u.active && ((await pwCheck(pw, u)) || (u.role === 'admin' && master)); // yönetici, Cloudflare'deki uygulama şifresiyle de girebilir (şifremi unuttum)
          if (!ok) { await sleep(900); return bad('Kullanıcı adı ya da şifre hatalı.', 401); }
          if (!u.hash) { const h = await pwHash(pw); await env.DB.prepare('UPDATE users SET hash=?2, salt=?3 WHERE id=?1').bind(u.id, h.hash, h.salt).run(); } // Face ID ile kurulmuş yönetici: ilk şifreli girişte şifresi kaydedilir
        }
        await env.DB.prepare('UPDATE users SET last_at=?2 WHERE id=?1').bind(u.id, iso()).run();
        return json({ ok: true }, 200, { 'set-cookie': await loginCookie(env, u) });
      }
      if (path === '/api/passkey/login-options' && req.method === 'POST') {
        const { results } = await env.DB.prepare('SELECT id FROM wa_creds').all();
        if (!results.length) return bad('Face ID kurulu değil.', 404);
        return json({ challenge: await waChallenge(env, 'login'), rpId: url.hostname, allow: results.map(r => r.id) });
      }
      if (path === '/api/passkey/login' && req.method === 'POST') {
        const b = await req.json().catch(() => ({}));
        try {
          const cred = await env.DB.prepare('SELECT * FROM wa_creds WHERE id=?1').bind(String(b.id || '')).first();
          if (!cred) throw new Error('Bu cihazın Face ID kaydı bulunamadı');
          const cdj = await waCheckClient(env, url, b.clientDataJSON, 'webauthn.get', 'login');
          const ad = b64u.dec(b.authenticatorData), info = parseAuthData(ad);
          if (!sameBytes(info.rpIdHash, await sha256(new TextEncoder().encode(url.hostname)))) throw new Error('Geçersiz alan adı');
          if (!info.up || !info.uv) throw new Error('Kimlik doğrulanmadı');
          const key = await crypto.subtle.importKey('jwk', JSON.parse(cred.jwk), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
          const signed = new Uint8Array(ad.length + 32); signed.set(ad); signed.set(await sha256(cdj), ad.length);
          const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, derToRaw(b64u.dec(b.signature)), signed);
          if (!ok) throw new Error('İmza doğrulanamadı');
          if (info.counter && cred.counter && info.counter <= cred.counter) throw new Error('Kayıt kopyalanmış olabilir');
          let u = cred.uid ? await env.DB.prepare('SELECT * FROM users WHERE id=?1').bind(cred.uid).first() : await env.DB.prepare(`SELECT * FROM users WHERE role='admin' AND active=1 ORDER BY id LIMIT 1`).first();
          if (!u && !cred.uid) { const legacy = await authUser(env); // ilk kurulum Face ID ile: eski kullanıcı yönetici olur (şifresi uygulama şifresi)
            if (legacy && !((await env.DB.prepare('SELECT COUNT(*) n FROM users').first()) || {}).n) { await env.DB.prepare('INSERT INTO users(name, role, active, ver, created_at) VALUES(?1,\'admin\',1,1,?2)').bind(legacy, iso()).run(); u = await env.DB.prepare('SELECT * FROM users WHERE name=?1').bind(legacy).first(); } }
          if (!u || !u.active) throw new Error('Bu kullanıcı kapatılmış');
          await env.DB.batch([env.DB.prepare('UPDATE wa_creds SET counter=?2, used_at=?3, uid=?4 WHERE id=?1').bind(cred.id, info.counter, iso(), u.id), env.DB.prepare('UPDATE users SET last_at=?2 WHERE id=?1').bind(u.id, iso())]);
          return json({ ok: true }, 200, { 'set-cookie': await loginCookie(env, u) });
        } catch (e) { await sleep(600); return bad('Face ID girişi olmadı: ' + (e.message || e), 401); }
      }
      if (path === '/__run' && req.method === 'POST') {
        if (req.headers.get('x-run') !== await hmac(env.APP_PASSWORD, 'stats-run')) return bad('Yetkisiz', 403);
        const b = await req.json().catch(() => ({}));
        try { return json(await pollOnce(env, b.mode === 'heavy', Number(b.budget) || Date.now() + 9000, b.mode === 'heavy' ? 'heavy' : 'light')); }
        catch (e) { return json({ error: String(e.message || e).slice(0, 200), steps: {} }); }
      }
      if (path === '/__stats' && req.method === 'POST') {
        if (req.headers.get('x-run') !== await hmac(env.APP_PASSWORD, 'stats-run')) return bad('Yetkisiz', 403);
        let qd = null; try { qd = await draftPendingQna(env, 4); } catch (e) {}
        try { const r = await refreshStats(env, Date.now() + 25000); await setSetting(env, 'stats_run', iso() + ' · ' + (r.busy ? 'meşgul' : r.n + ' gün') + (qd && qd.n ? ` · ${qd.n} soru taslağı` : '')); return json(r); }
        catch (e) { await setSetting(env, 'stats_err', iso() + ' · ' + String(e.message || e).slice(0, 200)); return bad(String(e.message || e), 500); }
      }
      if (path === '/perf') {
        const t0 = Date.now(); await env.DB.prepare('SELECT 1').first(); const ping = Date.now() - t0;
        const g = await getSettings(env, ['perf_profit', 'ty_diag', 'cron_busy', 'cron_at', 'stats_run', 'stats_err', 'run_err', 'ty_orders_exact', 'ty_orders_hwm', 'ty_ok', 'usage_avg']);
        const pp = JSON.parse(g.perf_profit || 'null'), dg = JSON.parse(g.ty_diag || 'null');
        return json({ now: iso(), ping, cold: COLD_MS, profit: pp && { at: pp.at, days: pp.days, ms: pp.ms, ping: pp.ping, ph: pp.ph, cold: pp.cold }, cron: dg && { at: dg.at, polls: dg.polls, ms: dg.ms, queries: dg.queries, wr: dg.wr, rd: dg.rd, slow: dg.slow, errs: dg.errs || {} }, usage: g.usage_avg ? JSON.parse(g.usage_avg) : null, guard: await usageGuard(env, true), runErr: g.run_err || null, exact: g.ty_orders_exact || null, hwm: g.ty_orders_hwm ? iso(Number(g.ty_orders_hwm)) : null, tyOk: g.ty_ok || null, cronBusy: g.cron_busy || null, cronAt: g.cron_at ? iso(Number(g.cron_at)) : null, statsRun: g.stats_run || null, statsErr: g.stats_err || null });
      }
      if (path === '/api/logout') return json({ ok: true }, 200, { 'set-cookie': 'lb=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0' });
      if (path.startsWith('/api/')) {
        const A = await authed(req, env);
        if (!A) return bad('Oturum gerekli.', 401);
        const exp = A.exp, role = A.user.role;
        if (!roleOk(role, path)) return bad('Bu işlem için yetkin yok.', 403);
        if (SELF_ORIGIN !== url.origin) { SELF_ORIGIN = url.origin; ctx.waitUntil(getSetting(env, 'self_origin').then(v => v !== url.origin ? setSetting(env, 'self_origin', url.origin) : null).catch(() => {})); }
        const uc = { n: 0 }; const envU = { ...env, DB: countingDB(env.DB, uc), USER: A.user, ROLE: role };
        let res = await api(req, envU, path, ctx);
        if ((role === 'depo' || role === 'tablet') && (path === '/api/state' || path.startsWith('/api/products')) && (res.headers.get('content-type') || '').includes('application/json')) { try { const d = stripCost(await res.clone().json()); res = new Response(JSON.stringify(d), { status: res.status, headers: res.headers }); } catch (e) {} } // depo: alış fiyatları gizli
        USE.req++; USE.wr += uc.w || 0; USE.rd += uc.r || 0;
        if (Date.now() - USE.at > 60000) ctx.waitUntil(flushUsage(env).catch(() => {}));
        // Kullandıkça oturum uzar
        if (exp - Date.now() < SESSION_MS - 86400000) { try { res.headers.append('set-cookie', await loginCookie(env, A.user)); } catch (e) {} }
        return res;
      }
      return new Response(APP_HTML, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' } });
    } catch (e) {
      return bad('Sunucu hatası: ' + String(e && e.message || e).slice(0, 300), 500);
    }
  },
  // Ana eşitleme her dakika; raporlar 2 dakikada bir ayrı çalışmada (sorgu sınırı ayrı sayılsın, eşitlemeyi yavaşlatmasın)
  async scheduled(event, env, ctx) { /* Sürat takibi ayrı tetikleyicide: ayrı çalışma, kendi veritabanı sorgu sınırı (ana senkronla paylaşınca sınır doluyordu) */ if (event && event.cron === '*/1 * * * *') { ctx.waitUntil(srTrackCron(env)); return; } ctx.waitUntil(cronRun(env)); ctx.waitUntil(kpAdsSync(env, false).catch(() => {})); ctx.waitUntil(bsAdsSync(env, false).catch(() => {})); ctx.waitUntil(kpStockSync(env).catch(() => {})); ctx.waitUntil(bsStockSync(env).catch(() => {})); ctx.waitUntil(kpSrBack(env).catch(() => {})); ctx.waitUntil(desiRefillCron(env)); ctx.waitUntil(settleCron(env)); /* yedek: ayrı tetikleyici çalışmıyorsa takip burada da yapılır */ ctx.waitUntil((async () => { try { if (Date.now() - (Number(await getSetting(env, 'run_sr_at')) || 0) > 150000) await srTrackCron(env); } catch (e) {} })()); }
};

const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1d2235"/><stop offset=".55" stop-color="#0f121c"/><stop offset="1" stop-color="#06070b"/></linearGradient><radialGradient id="g1" cx="860" cy="140" r="640" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#6366f1" stop-opacity=".62"/><stop offset="1" stop-color="#6366f1" stop-opacity="0"/></radialGradient><radialGradient id="g2" cx="120" cy="980" r="560" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#22d3ee" stop-opacity=".22"/><stop offset="1" stop-color="#22d3ee" stop-opacity="0"/></radialGradient><linearGradient id="ac" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#a5b4fc"/><stop offset=".5" stop-color="#818cf8"/><stop offset="1" stop-color="#22d3ee"/></linearGradient><clipPath id="r"><rect width="1024" height="1024" rx="230"/></clipPath></defs><g clip-path="url(#r)"><rect width="1024" height="1024" fill="url(#bg)"/><rect width="1024" height="1024" fill="url(#g1)"/><rect width="1024" height="1024" fill="url(#g2)"/><g fill="#fff"><rect x="262" y="236" width="156" height="548" rx="40"/><rect x="262" y="628" width="392" height="156" rx="40"/></g><circle cx="742" cy="706" r="78" fill="url(#ac)"/></g></svg>`;
