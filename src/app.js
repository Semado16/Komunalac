'use strict';
const express = require('express');
const multer = require('multer');
const path = require('node:path');
const crypto = require('node:crypto');
const PizZip = require('pizzip');
const { now, uuid } = require('./db');
const core = require('./core');
const { AppError, audit, itemFinance, accountFinance, checkProcedure, fmtKM } = core;
const auth = require('./auth');
const importer = require('./importer');
const cases = require('./cases');
const docs = require('./documents');
const storage = require('./storage');
const backup = require('./backup');
const { findSoffice } = require('./docgen');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024 } });
const COOKIE = 'kjn_sid';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const R = auth.ROLES;

function sendFile(res, buf, name, mime) {
  res.set({ 'Content-Type': mime || 'application/octet-stream', 'Content-Length': buf.length,
    'Content-Disposition': `attachment; filename="${name.replace(/[^\w.\- ]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}` });
  res.end(buf);
}

function createApp(db) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);   // Vercel / reverzni proxy: ispravan req.secure i IP
  app.use(express.json({ limit: '5mb' }));
  app.use((req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:" });
    next();
  });
  app.use(express.static(path.join(__dirname, '..', 'public')));

  // ---- sesija ----
  const cookies = req => Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(p => p[0]));
  app.use('/api', async (req, res, next) => {
    try { req.user = await auth.sessionUser(db, cookies(req)[COOKIE]); } catch (e) { return next(e); }
    // Zaštita od CSRF: sve izmjene moraju doći iz aplikacije (posebno zaglavlje + SameSite=Strict)
    if (req.method !== 'GET' && req.get('X-Requested-With') !== 'kjn') return res.status(403).json({ error: 'Zahtjev odbijen' });
    next();
  });
  const h = fn => async (req, res) => {
    try {
      const out = await fn(req, res);
      if (!res.headersSent) res.json(out ?? { ok: true });
    } catch (e) {
      if (e instanceof AppError) return res.status(e.status).json({ error: e.message, details: e.details });
      if (e.code === '23505' || /duplicate key/i.test(e.message)) return res.status(400).json({ error: 'Zapis s ovom oznakom već postoji' });
      console.error(e);
      res.status(500).json({ error: 'Greška na serveru: ' + e.message });
    }
  };
  const need = (...roles) => (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Niste prijavljeni' });
    if (roles.length && !auth.hasRole(req.user, ...roles)) return res.status(403).json({ error: `Nemate ovlaštenje (potrebna uloga: ${roles.map(r => R[r]).join(' ili ')})` });
    next();
  };
  const read = need();
  const fen = (v, name) => {
    if (v === undefined || v === null || v === '') return null;
    if (!Number.isInteger(v)) throw new AppError(400, `${name || 'Iznos'} mora biti cijeli broj feninga`);
    return v;
  };

  // ---- Prijava i postavljanje ----
  app.get('/api/setup', h(async () => ({ needsSetup: !await db.get('SELECT 1 FROM users LIMIT 1'), tokenRequired: !!process.env.KJN_SETUP_TOKEN || !!process.env.VERCEL })));
  app.post('/api/setup', h(async req => {
    if (await db.get('SELECT 1 FROM users LIMIT 1')) throw new AppError(400, 'Aplikacija je već postavljena');
    // Na javnom serveru prvi nalog smije kreirati samo onaj ko zna KJN_SETUP_TOKEN (postavlja se u Vercel postavkama)
    const token = process.env.KJN_SETUP_TOKEN;
    if (process.env.VERCEL && !token) throw new AppError(403, 'Na serveru nije postavljen KJN_SETUP_TOKEN (Vercel → Settings → Environment Variables).');
    if (token && !crypto.timingSafeEqual(crypto.createHash('sha256').update(String(req.body.setup_token || '')).digest(), crypto.createHash('sha256').update(token).digest()))
      throw new AppError(403, 'Pogrešan kod za postavljanje (KJN_SETUP_TOKEN)');
    const u = await auth.createUser(db, null, { ...req.body, roles: ['ADMIN', 'SLUZBENIK', 'FINANSIJE', 'PROTOKOL', 'SLUZBA', 'DIREKTOR'] });
    return { ok: true, username: u.username };
  }));
  app.post('/api/login', h(async (req, res) => {
    const sid = await auth.login(db, req.body.username, req.body.password);
    res.set('Set-Cookie', `${COOKIE}=${sid}; HttpOnly; SameSite=Strict; Path=/${req.secure ? '; Secure' : ''}`);
    return { ok: true };
  }));
  app.post('/api/logout', h(async (req, res) => {
    const sid = cookies(req)[COOKIE];
    if (sid) await db.run('DELETE FROM sessions WHERE id = ?', sid);
    if (req.user) await audit(db, req.user, 'ODJAVA', 'users', req.user.id);
    res.set('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
  }));
  app.get('/api/me', read, h(async req => ({ user: req.user, roles: R, idleMinutes: auth.IDLE_MIN,
    org: { naziv_organa: await db.setting('naziv_organa'), adresa_organa: await db.setting('adresa_organa') } })));

  // ---- Korisnici i postavke ----
  app.get('/api/users', need('ADMIN', 'REVIZOR'), h(async () => await db.all('SELECT id, username, full_name, roles, department_id, active, created_at FROM users ORDER BY full_name')));
  app.post('/api/users', need('ADMIN'), h(async req => { const u = await auth.createUser(db, req.user, req.body); return { id: u.id }; }));
  app.patch('/api/users/:id', need('ADMIN'), h(async req => {
    const u = await db.get('SELECT * FROM users WHERE id = ?', req.params.id);
    if (!u) throw new AppError(404, 'Korisnik ne postoji');
    const patch = {};
    if (req.body.roles) { const rs = req.body.roles.filter(r => R[r]); if (!rs.length) throw new AppError(400, 'Barem jedna uloga'); patch.roles = rs.join(','); }
    if (req.body.active !== undefined) {
      if (u.id === req.user.id && !req.body.active) throw new AppError(400, 'Ne možete deaktivirati sami sebe');
      patch.active = req.body.active ? 1 : 0;
    }
    if (req.body.full_name) patch.full_name = req.body.full_name;
    if (req.body.password) { auth.validatePassword(req.body.password); patch.password_hash = auth.hashPassword(req.body.password); patch.failed_logins = 0; patch.locked_until = null; }
    await db.update('users', u.id, patch);
    if (patch.active === 0 || patch.password_hash) await db.run('DELETE FROM sessions WHERE user_id = ?', u.id);
    await audit(db, req.user, 'KORISNIK_IZMIJENJEN', 'users', u.id, { roles: u.roles, active: u.active }, { roles: patch.roles, active: patch.active, lozinka: patch.password_hash ? 'promijenjena' : undefined });
  }));
  app.post('/api/me/password', read, h(async req => {
    const u = await db.get('SELECT * FROM users WHERE id = ?', req.user.id);
    if (!auth.verifyPassword(req.body.old || '', u.password_hash)) throw new AppError(400, 'Stara lozinka nije ispravna');
    auth.validatePassword(req.body.password);
    await db.update('users', u.id, { password_hash: auth.hashPassword(req.body.password) });
    await audit(db, req.user, 'LOZINKA_PROMIJENJENA', 'users', u.id);
  }));
  app.get('/api/settings', read, h(async () => ({ naziv_organa: await db.setting('naziv_organa'), adresa_organa: await db.setting('adresa_organa'), pdf: !!findSoffice() })));
  app.patch('/api/settings', need('ADMIN'), h(async req => {
    for (const k of ['naziv_organa', 'adresa_organa']) if (req.body[k]) { await audit(db, req.user, 'POSTAVKA', 'settings', k, await db.setting(k), req.body[k]); await db.setting(k, req.body[k]); }
  }));
  app.get('/api/departments', read, h(async () => await db.all('SELECT * FROM departments ORDER BY name')));
  app.post('/api/departments', need('ADMIN', 'SLUZBENIK'), h(async req => {
    if (!req.body.name) throw new AppError(400, 'Naziv je obavezan');
    const row = { id: uuid(), name: req.body.name.trim() }; await db.insert('departments', row); return row;
  }));

  // ---- Početna ----
  app.get('/api/dashboard', read, h(async req => {
    const year = +req.query.year || new Date().getFullYear() + 1;
    const plan = await db.get('SELECT * FROM plans WHERE year = ?', year);
    const today = now().slice(0, 10);
    const in7 = core.addDays(today, 7, { shift: false });
    const in30 = core.addDays(today, 30, { shift: false });
    const byCat = plan ? await db.all(`SELECT category, COUNT(*) n, SUM(estimated_value) planned FROM plan_items WHERE plan_id = ? AND status <> 'STORNIRANO' GROUP BY category`, plan.id) : [];
    const led = plan ? await db.all(`SELECT i.category,
        SUM(CASE l.entry_type WHEN 'REZERVACIJA' THEN l.amount WHEN 'OSLOBADJANJE' THEN -l.amount ELSE 0 END) reserved,
        SUM(CASE WHEN l.entry_type IN ('UGOVOR','ANEKS') THEN l.amount WHEN l.entry_type='STORNO_UGOVORA' THEN -l.amount ELSE 0 END) contracted,
        SUM(CASE WHEN l.entry_type IN ('REALIZACIJA','KOREKCIJA_REALIZACIJE') THEN l.amount ELSE 0 END) realized,
        SUM(CASE WHEN l.entry_type='PLACANJE' THEN l.amount ELSE 0 END) paid
      FROM ledger l JOIN plan_items i ON i.id = l.plan_item_id WHERE i.plan_id = ? GROUP BY i.category`, plan.id) : [];
    const categories = ['ROBE', 'USLUGE', 'RADOVI'].map(c => ({ category: c, ...(byCat.find(x => x.category === c) || { n: 0, planned: 0 }),
      ...(led.find(x => x.category === c) || { reserved: 0, contracted: 0, realized: 0, paid: 0 }) }));
    const byAccount = plan ? await db.all(`SELECT COALESCE(a.code, i.account_code, '—') code, a.name, COUNT(*) n, SUM(i.estimated_value) planned
      FROM plan_items i LEFT JOIN budget_accounts a ON a.id = i.budget_account_id WHERE i.plan_id = ? GROUP BY 1, 2 ORDER BY planned DESC LIMIT 12`, plan.id) : [];
    return {
      year, plan, categories, byAccount,
      openCases: await db.all(`SELECT c.id, c.case_no, c.title, c.status, c.current_step, c.estimated_value FROM cases c WHERE c.year = ? AND c.status IN ('U_TOKU','BEZ_PONUDA','DODIJELJEN') ORDER BY c.case_no`, year),
      overdue: await db.all(`SELECT d.*, c.case_no FROM deadlines d LEFT JOIN cases c ON c.id = d.case_id WHERE d.status='OTVOREN' AND d.due_date < ? ORDER BY due_date`, today),
      upcoming: await db.all(`SELECT d.*, c.case_no FROM deadlines d LEFT JOIN cases c ON c.id = d.case_id WHERE d.status='OTVOREN' AND d.due_date BETWEEN ? AND ? ORDER BY due_date`, today, in7),
      expiring: await db.all(`SELECT k.*, c.case_no, s.name supplier FROM contracts k JOIN cases c ON c.id = k.case_id JOIN suppliers s ON s.id = k.supplier_id WHERE k.status='AKTIVAN' AND k.valid_to BETWEEN ? AND ? ORDER BY valid_to`, today, in30),
      toSign: await db.all(`SELECT d.id, d.title, d.revision, d.status, c.case_no, c.id case_id FROM documents d JOIN cases c ON c.id = d.case_id WHERE d.status = 'FINALIZOVAN' ORDER BY d.finalized_at`),
      unapprovedRules: (await db.get(`SELECT COUNT(*) n FROM rules WHERE active=1 AND approved_at IS NULL`)).n,
      provisionalTemplates: (await db.get(`SELECT COUNT(*) n FROM templates WHERE active=1 AND provisional=1`)).n,
      unconfirmedAccounts: (await db.get(`SELECT COUNT(*) n FROM budget_accounts WHERE year = ? AND confirmed_at IS NULL`, year)).n,
    };
  }));

  // ---- Planovi ----
  app.get('/api/plans', read, h(async () => await db.all(`SELECT p.*, (SELECT COUNT(*) FROM plan_items i WHERE i.plan_id = p.id) items,
      (SELECT COALESCE(SUM(estimated_value),0) FROM plan_items i WHERE i.plan_id = p.id AND status <> 'STORNIRANO') total FROM plans p ORDER BY year DESC`)));
  app.post('/api/plans', need('SLUZBENIK'), h(async req => {
    const y = +req.body.year;
    if (!(y >= 2020 && y <= 2100)) throw new AppError(400, 'Neispravna godina');
    const row = { id: uuid(), year: y, name: req.body.name || `Plan javnih nabavki za ${y}. godinu`, status: 'NACRT', created_at: now() };
    await db.insert('plans', row); await audit(db, req.user, 'PLAN_KREIRAN', 'plans', row.id, undefined, row); return row;
  }));
  app.post('/api/plans/:id/status', need('SLUZBENIK', 'UPRAVA'), h(async req => {
    const p = await db.get('SELECT * FROM plans WHERE id = ?', req.params.id);
    if (!p) throw new AppError(404, 'Plan ne postoji');
    const { status, basis, date, published_ref, fin_plan_date } = req.body;
    return await db.tx(async () => {
      if (status === 'USVOJEN' || status === 'PRIVREMENI') {
        if (!basis || !date) throw new AppError(400, 'Za usvajanje su obavezni osnov (npr. odluka Nadzornog odbora) i datum');
        await db.update('plans', p.id, { status, adopted_at: date, adopted_basis: basis });
        await importer.createVersion(db, req.user, p.id, 'SNIMAK', { label: status === 'USVOJEN' ? 'Usvojeni plan' : 'Privremeni plan', basis });
        if (fin_plan_date) await core.createDeadline(db, req.user, null, 'PLAN_OBJAVA', fin_plan_date, `Objava plana ${p.year}`);
      } else if (status === 'OBJAVLJEN') {
        if (!published_ref || !date) throw new AppError(400, 'Za objavu su obavezni referenca objave i datum (dokaz)');
        await db.update('plans', p.id, { published_at: date, published_ref });
        await db.run(`UPDATE deadlines SET status='ISPUNJEN', done_at=?, done_by=? WHERE case_id IS NULL AND status='OTVOREN' AND rule_id IN (SELECT id FROM rules WHERE code='PLAN_OBJAVA')`, now(), req.user.id);
      } else throw new AppError(400, 'Nepoznat status');
      await audit(db, req.user, 'PLAN_STATUS', 'plans', p.id, { status: p.status }, req.body);
    });
  }));

  const ITEM_SELECT = `SELECT i.*, d.name department, g.name group_name, a.code acc_code, a.name acc_name,
      COALESCE(SUM(CASE l.entry_type WHEN 'REZERVACIJA' THEN l.amount WHEN 'OSLOBADJANJE' THEN -l.amount END),0) reserved,
      COALESCE(SUM(CASE WHEN l.entry_type IN ('UGOVOR','ANEKS') THEN l.amount WHEN l.entry_type='STORNO_UGOVORA' THEN -l.amount END),0) contracted,
      COALESCE(SUM(CASE WHEN l.entry_type IN ('REALIZACIJA','KOREKCIJA_REALIZACIJE') THEN l.amount END),0) realized,
      COALESCE(SUM(CASE WHEN l.entry_type='PLACANJE' THEN l.amount END),0) paid
    FROM plan_items i LEFT JOIN departments d ON d.id = i.department_id LEFT JOIN sameness_groups g ON g.id = i.sameness_group_id
    LEFT JOIN budget_accounts a ON a.id = i.budget_account_id LEFT JOIN ledger l ON l.plan_item_id = i.id`;
  app.get('/api/plans/:id/items', read, h(async req => {
    const q = req.query, where = ['i.plan_id = ?'], p = [req.params.id];
    if (q.category) { where.push('i.category = ?'); p.push(q.category); }
    if (q.status) { where.push('i.status = ?'); p.push(q.status); }
    if (q.procedure) { where.push('i.procedure_type = ?'); p.push(q.procedure); }
    if (q.department) { where.push('i.department_id = ?'); p.push(q.department); }
    if (q.account) { where.push('(a.code = ? OR i.account_code = ?)'); p.push(q.account, q.account); }
    if (q.cpv) { where.push('i.cpv ILIKE ?'); p.push(`%${q.cpv}%`); }
    if (q.q) { where.push('(i.name ILIKE ? OR i.cpv ILIKE ? OR i.note ILIKE ?)'); p.push(`%${q.q}%`, `%${q.q}%`, `%${q.q}%`); }
    if (q.supplier) { where.push(`i.id IN (SELECT c.plan_item_id FROM cases c JOIN contracts k ON k.case_id = c.id WHERE k.supplier_id = ?)`); p.push(q.supplier); }
    const rows = await db.all(`${ITEM_SELECT} WHERE ${where.join(' AND ')} GROUP BY i.id, d.name, g.name, a.code, a.name ORDER BY CASE i.category WHEN 'ROBE' THEN 1 WHEN 'USLUGE' THEN 2 ELSE 3 END, i.rbr`, ...p);
    return rows.map(r => ({ ...r, free: r.estimated_value - r.reserved - r.contracted, remaining: r.contracted - r.realized }));
  }));
  app.get('/api/items/:id', read, h(async req => {
    const it = await db.get(`${ITEM_SELECT} WHERE i.id = ? GROUP BY i.id, d.name, g.name, a.code, a.name`, req.params.id);
    if (!it) throw new AppError(404, 'Stavka ne postoji');
    const plan = await db.get('SELECT * FROM plans WHERE id = ?', it.plan_id);
    return { item: it, plan, finance: await itemFinance(db, it.id), account: it.budget_account_id ? await accountFinance(db, it.budget_account_id) : null,
      check: await checkProcedure(db, it.id),
      history: await db.all(`SELECT h.*, u.full_name FROM plan_item_history h LEFT JOIN users u ON u.id = h.user_id WHERE plan_item_id = ? ORDER BY at DESC`, it.id),
      cases: await db.all('SELECT id, case_no, title, status, current_step, estimated_value FROM cases WHERE plan_item_id = ? ORDER BY created_at', it.id),
      ledger: await db.all('SELECT l.*, c.case_no FROM ledger l LEFT JOIN cases c ON c.id = l.case_id WHERE l.plan_item_id = ? ORDER BY l.created_at', it.id),
      groupItems: it.sameness_group_id ? await db.all('SELECT id, category, rbr, name, estimated_value FROM plan_items WHERE sameness_group_id = ?', it.sameness_group_id) : [] };
  }));
  const EDITABLE = ['name', 'cpv', 'procedure_type', 'contract_type', 'lots', 'duration', 'estimated_value', 'funding_source', 'budget_account_id',
    'account_code', 'department_id', 'responsible', 'planned_start', 'planned_end', 'note', 'portal_ref', 'sameness_group_id', 'status'];
  const MATERIAL = ['name', 'cpv', 'procedure_type', 'estimated_value', 'status'];
  app.patch('/api/items/:id', need('SLUZBENIK'), h(async req => {
    const it = await db.get('SELECT i.*, p.status plan_status FROM plan_items i JOIN plans p ON p.id = i.plan_id WHERE i.id = ?', req.params.id);
    if (!it) throw new AppError(404, 'Stavka ne postoji');
    const { reason, basis } = req.body;
    if (!reason) throw new AppError(400, 'Razlog izmjene je obavezan (nema tihog prepisivanja)');
    const changes = EDITABLE.filter(f => req.body[f] !== undefined && String(req.body[f] ?? '') !== String(it[f] ?? ''));
    if (!changes.length) throw new AppError(400, 'Nema izmjena');
    if (changes.includes('estimated_value')) fen(req.body.estimated_value, 'Vrijednost');
    if (it.plan_status === 'USVOJEN' && changes.some(f => MATERIAL.includes(f)) && !basis)
      throw new AppError(400, 'Plan je usvojen: izmjena naziva, CPV-a, postupka, vrijednosti ili statusa zahtijeva osnov (prijedlog uprave / odluka NO).');
    if (changes.includes('estimated_value')) {
      const f = await itemFinance(db, it.id);
      if (req.body.estimated_value < f.reserved + f.contracted) throw new AppError(400, `Vrijednost ne može biti manja od rezervisanog i ugovorenog (${fmtKM(f.reserved + f.contracted)})`);
    }
    return await db.tx(async () => {
      const material = changes.some(f => MATERIAL.includes(f));
      const version = material ? await importer.createVersion(db, req.user, it.plan_id, 'IZMJENA', { label: 'Izmjena stavke', reason, basis, snapshotRows: [] }) : null;
      const patch = { updated_at: now() };
      for (const f of changes) {
        patch[f] = req.body[f] === '' ? null : req.body[f];
        await db.insert('plan_item_history', { id: uuid(), plan_item_id: it.id, plan_version_id: version?.id ?? null, field: f, old_value: it[f] == null ? null : String(it[f]),
          new_value: patch[f] == null ? null : String(patch[f]), reason, basis: basis || null, user_id: req.user.id, at: now() });
      }
      await db.update('plan_items', it.id, patch);
      if (version) await db.update('plan_versions', version.id, { snapshot_json: JSON.stringify(await importer.snapshot(db, it.plan_id)) });
      await audit(db, req.user, 'STAVKA_IZMIJENJENA', 'plan_items', it.id, Object.fromEntries(changes.map(f => [f, it[f]])), Object.fromEntries(changes.map(f => [f, patch[f]])), reason);
    });
  }));
  app.post('/api/plans/:id/items', need('SLUZBENIK'), h(async req => {
    const p = await db.get('SELECT * FROM plans WHERE id = ?', req.params.id);
    if (!p) throw new AppError(404, 'Plan ne postoji');
    const b = req.body;
    if (!b.category || !b.name || b.estimated_value == null) throw new AppError(400, 'Kategorija, naziv i vrijednost su obavezni');
    fen(b.estimated_value);
    if (p.status !== 'NACRT' && (!b.reason || !b.basis)) throw new AppError(400, 'Neplanirana nabavka / dopuna usvojenog plana zahtijeva razlog i zakonski/interni osnov');
    const rbr = b.rbr || ((await db.get('SELECT MAX(rbr) m FROM plan_items WHERE plan_id = ? AND category = ?', p.id, b.category)).m || 0) + 1;
    return await db.tx(async () => {
      const row = { id: uuid(), plan_id: p.id, category: b.category, rbr, name: b.name, cpv: b.cpv || null, procedure_type: b.procedure_type || null,
        contract_type: b.contract_type || null, estimated_value: b.estimated_value, funding_source: b.funding_source || null,
        budget_account_id: b.budget_account_id || null, department_id: b.department_id || null, planned_start: b.planned_start || null,
        planned_end: b.planned_end || null, note: b.note || null, status: 'PLANIRANO', created_at: now(), updated_at: now() };
      await db.insert('plan_items', row);
      await importer.createVersion(db, req.user, p.id, 'IZMJENA', { label: `Nova stavka ${b.category} ${rbr}`, reason: b.reason, basis: b.basis });
      await audit(db, req.user, 'STAVKA_DODANA', 'plan_items', row.id, undefined, row, b.reason);
      return row;
    });
  }));

  // ---- Uvoz ----
  app.post('/api/import/inspect', need('SLUZBENIK'), upload.single('file'), h(async req => {
    if (!req.file) throw new AppError(400, 'Datoteka nije poslana');
    if (!/\.xlsx$/i.test(req.file.originalname)) throw new AppError(400, 'Podržan je XLSX format (Excel). Stari .xls sačuvajte kao .xlsx.');
    const sheets = importer.inspect(req.file.buffer);
    const att = await storage.saveFile(db, req.user, { buffer: req.file.buffer, filename: req.file.originalname, mime: req.file.mimetype, entity: 'plan_import', description: 'Izvorni dokument uvoza plana' });
    return { attachment_id: att.id, filename: att.filename, sheets, fields: importer.FIELDS };
  }));
  const loadAtt = async id => { const a = await db.get('SELECT * FROM attachments WHERE id = ?', id); if (!a) throw new AppError(404, 'Prilog ne postoji'); return a; };
  app.post('/api/import/preview', need('SLUZBENIK'), h(async req => {
    const parsed = await importer.parse(await storage.readRel(db, (await loadAtt(req.body.attachment_id)).stored_path), req.body);
    const diff = req.body.plan_id ? await importer.diffRows(db, req.body.plan_id, parsed.rows) : null;
    return { ...parsed, diff: diff && { NEW: diff.NEW.length, CHANGED: diff.CHANGED, UNCHANGED: diff.UNCHANGED.length, MISSING: diff.MISSING } };
  }));
  app.post('/api/import/commit', need('SLUZBENIK'), h(async req => {
    const att = await loadAtt(req.body.attachment_id);
    const parsed = await importer.parse(await storage.readRel(db, att.stored_path), req.body);
    const r = await importer.commit(db, req.user, { planId: req.body.plan_id, parsed, mode: req.body.mode, applyChanges: !!req.body.applyChanges,
      reason: req.body.reason, basis: req.body.basis, attachmentId: att.id, label: req.body.label });
    await db.update('attachments', att.id, { entity: 'plan_versions', entity_id: r.version.id });
    return { ...r, version: { id: r.version.id, version_no: r.version.version_no } };
  }));
  app.get('/api/plans/:id/versions', read, h(async req => await db.all(`SELECT v.id, v.version_no, v.kind, v.label, v.reason, v.basis, v.created_at, u.full_name, a.filename, a.id attachment_id,
      json_array_length(v.snapshot_json::json) items FROM plan_versions v LEFT JOIN users u ON u.id = v.created_by LEFT JOIN attachments a ON a.id = v.source_attachment_id
      WHERE plan_id = ? ORDER BY version_no DESC`, req.params.id)));
  app.get('/api/versions/compare', read, h(async req => {
    const snap = async id => {
      if (id.startsWith('current:')) return await importer.snapshot(db, id.slice(8));
      const v = await db.get('SELECT snapshot_json FROM plan_versions WHERE id = ?', id);
      if (!v) throw new AppError(404, 'Verzija ne postoji');
      return JSON.parse(v.snapshot_json);
    };
    return importer.compareSnapshots(await snap(req.query.a), await snap(req.query.b));
  }));

  // ---- Istovrsnost ----
  app.get('/api/groups', read, h(async req => await db.all(`SELECT g.*, u.full_name confirmed_name, COUNT(i.id) n, COALESCE(SUM(i.estimated_value),0) planned
      FROM sameness_groups g LEFT JOIN plan_items i ON i.sameness_group_id = g.id LEFT JOIN users u ON u.id = g.confirmed_by
      WHERE g.year = ? GROUP BY g.id, u.full_name ORDER BY g.name`, +req.query.year || 0)));
  app.post('/api/groups', need('SLUZBENIK'), h(async req => {
    const { year, name, justification } = req.body;
    if (!year || !name || !justification || justification.length < 15) throw new AppError(400, 'Godina, naziv i obrazloženje (min. 15 znakova) su obavezni');
    const row = { id: uuid(), year, name, justification };
    await db.insert('sameness_groups', row); await audit(db, req.user, 'GRUPA_KREIRANA', 'sameness_groups', row.id, undefined, row); return row;
  }));
  app.post('/api/groups/:id/confirm', need('SLUZBENIK'), h(async req => {
    await db.update('sameness_groups', req.params.id, { confirmed_by: req.user.id, confirmed_at: now() });
    await audit(db, req.user, 'GRUPA_POTVRDJENA', 'sameness_groups', req.params.id);
  }));

  // ---- Finansije ----
  app.get('/api/accounts', read, h(async req => Promise.all((await db.all('SELECT id FROM budget_accounts WHERE year = ? ORDER BY code', +req.query.year || 0)).map(a => accountFinance(db, a.id)))));
  app.post('/api/accounts', need('FINANSIJE'), h(async req => {
    const b = req.body;
    if (!b.year || !b.code || !b.name) throw new AppError(400, 'Godina, konto i naziv su obavezni');
    const row = { id: uuid(), year: b.year, code: b.code.trim(), name: b.name, funding_source: b.funding_source || null, allocated: fen(b.allocated) || 0, note: b.note || null };
    await db.insert('budget_accounts', row);
    // poveži stavke plana koje navode ovaj konto
    await db.run(`UPDATE plan_items SET budget_account_id = ? WHERE budget_account_id IS NULL AND account_code = ? AND plan_id IN (SELECT id FROM plans WHERE year = ?)`, row.id, row.code, row.year);
    await audit(db, req.user, 'KONTO_KREIRAN', 'budget_accounts', row.id, undefined, row); return row;
  }));
  app.patch('/api/accounts/:id', need('FINANSIJE'), h(async req => {
    const a = await db.get('SELECT * FROM budget_accounts WHERE id = ?', req.params.id);
    if (!a) throw new AppError(404, 'Konto ne postoji');
    if (!req.body.reason) throw new AppError(400, 'Razlog izmjene je obavezan');
    const patch = {};
    if (req.body.allocated !== undefined) patch.allocated = fen(req.body.allocated);
    if (req.body.name) patch.name = req.body.name;
    if (patch.allocated !== undefined && patch.allocated !== a.allocated) { patch.confirmed_at = null; patch.confirmed_by = null; }
    await db.update('budget_accounts', a.id, patch);
    await audit(db, req.user, 'KONTO_IZMIJENJEN', 'budget_accounts', a.id, a, patch, req.body.reason);
  }));
  app.post('/api/accounts/:id/confirm', need('FINANSIJE'), h(async req => {
    await db.update('budget_accounts', req.params.id, { confirmed_by: req.user.id, confirmed_at: now() });
    await audit(db, req.user, 'KONTO_POTVRDJEN', 'budget_accounts', req.params.id);
  }));

  // ---- Dobavljači ----
  app.get('/api/suppliers', read, h(async req => await db.all(`SELECT s.*, (SELECT COUNT(*) FROM contracts k WHERE k.supplier_id = s.id) contracts,
      (SELECT COALESCE(SUM(amount_net),0) FROM contracts k WHERE k.supplier_id = s.id) contracted FROM suppliers s
      WHERE (? = '' OR s.name ILIKE ? OR s.jib ILIKE ?) ORDER BY name`, req.query.q || '', `%${req.query.q || ''}%`, `%${req.query.q || ''}%`)));
  app.post('/api/suppliers', need('SLUZBENIK', 'PROTOKOL'), h(async req => {
    const b = req.body;
    if (!b.name) throw new AppError(400, 'Naziv je obavezan');
    if (b.jib && !/^\d{13}$/.test(b.jib)) throw new AppError(400, 'JIB/ID broj ima 13 cifara');
    const row = { id: uuid(), name: b.name.trim(), jib: b.jib || null, pdv_number: b.pdv_number || null, vat_payer: b.vat_payer === false ? 0 : 1,
      address: b.address || null, city: b.city || null, contact_person: b.contact_person || null, email: b.email || null, phone: b.phone || null, note: b.note || null, created_at: now() };
    await db.insert('suppliers', row); await audit(db, req.user, 'DOBAVLJAC_KREIRAN', 'suppliers', row.id, undefined, row); return row;
  }));
  app.patch('/api/suppliers/:id', need('SLUZBENIK'), h(async req => {
    const s = await db.get('SELECT * FROM suppliers WHERE id = ?', req.params.id);
    if (!s) throw new AppError(404, 'Dobavljač ne postoji');
    const patch = {};
    for (const f of ['name', 'jib', 'pdv_number', 'vat_payer', 'address', 'city', 'contact_person', 'email', 'phone', 'note']) if (req.body[f] !== undefined) patch[f] = req.body[f];
    if (patch.jib && !/^\d{13}$/.test(patch.jib)) throw new AppError(400, 'JIB/ID broj ima 13 cifara');
    await db.update('suppliers', s.id, patch); await audit(db, req.user, 'DOBAVLJAC_IZMIJENJEN', 'suppliers', s.id, s, patch);
  }));

  // ---- Prilozi ----
  app.post('/api/attachments', read, upload.single('file'), h(async req => {
    if (auth.hasRole(req.user, 'REVIZOR') && req.user.roles.length === 1) throw new AppError(403, 'Revizor ima samo pravo čitanja');
    if (!req.file) throw new AppError(400, 'Datoteka nije poslana');
    const a = await storage.saveFile(db, req.user, { buffer: req.file.buffer, filename: Buffer.from(req.file.originalname, 'latin1').toString('utf8'), mime: req.file.mimetype,
      entity: req.body.entity, entity_id: req.body.entity_id, case_id: req.body.case_id || null, description: req.body.description });
    return { id: a.id, filename: a.filename, sha256: a.sha256 };
  }));
  app.get('/api/attachments/:id', read, h(async (req, res) => {
    const a = await db.get('SELECT * FROM attachments WHERE id = ?', req.params.id);
    if (!a) throw new AppError(404, 'Prilog ne postoji');
    const buf = await storage.readRel(db, a.stored_path);
    if (storage.sha256(buf) !== a.sha256) throw new AppError(409, 'Provjera integriteta nije uspjela (SHA-256 se ne slaže)');
    await audit(db, req.user, 'PRILOG_PREUZET', 'attachments', a.id);
    sendFile(res, buf, a.filename, a.mime);
  }));

  // ---- Predmeti ----
  app.get('/api/cases', read, h(async req => await db.all(`SELECT c.*, i.category, i.rbr, s.name supplier FROM cases c JOIN plan_items i ON i.id = c.plan_item_id
      LEFT JOIN offers o ON o.id = c.selected_offer_id LEFT JOIN suppliers s ON s.id = o.supplier_id
      WHERE (? = 0 OR c.year = ?) AND (? = '' OR c.status = ?) ORDER BY c.case_no DESC`, +req.query.year || 0, +req.query.year || 0, req.query.status || '', req.query.status || '')));
  app.post('/api/cases', need('SLUZBENIK'), h(async req => await cases.createCase(db, req.user, { ...req.body, estimated_value: fen(req.body.estimated_value) ?? undefined })));
  app.get('/api/cases/:id', read, h(async req => await cases.caseView(db, req.params.id)));
  app.post('/api/cases/:id/spec', need('SLUZBENIK', 'SLUZBA'), h(async req => await cases.confirmSpec(db, req.user, req.params.id, req.body.spec)));
  app.post('/api/cases/:id/reserve', need('FINANSIJE'), h(async req => await cases.reserve(db, req.user, req.params.id, fen(req.body.amount) ?? undefined)));
  app.post('/api/cases/:id/research', need('SLUZBENIK'), h(async req => await cases.addResearch(db, req.user, req.params.id, { ...req.body, price_net: fen(req.body.price_net) })));
  app.post('/api/cases/:id/offers', need('SLUZBENIK', 'PROTOKOL'), h(async req => await cases.addOffer(db, req.user, req.params.id, { ...req.body, price_net: fen(req.body.price_net), vat: fen(req.body.vat) ?? undefined })));
  app.post('/api/offers/:id/assess', need('SLUZBENIK'), h(async req => await cases.assessOffer(db, req.user, req.params.id, req.body)));
  app.post('/api/cases/:id/select', need('SLUZBENIK', 'DIREKTOR'), h(async req => await cases.selectOffer(db, req.user, req.params.id, req.body)));
  app.post('/api/cases/:id/repeat', need('SLUZBENIK'), h(async req => await cases.repeatInvitation(db, req.user, req.params.id, req.body.reason)));
  app.post('/api/cases/:id/contract', need('SLUZBENIK'), h(async req => await cases.addContract(db, req.user, req.params.id, { ...req.body, amount_net: fen(req.body.amount_net), vat: fen(req.body.vat) ?? undefined })));
  app.post('/api/cases/:id/portal', need('SLUZBENIK'), h(async req => await cases.addPortalEvent(db, req.user, req.params.id, req.body)));
  app.post('/api/cases/:id/cancel', need('SLUZBENIK'), h(async req => await cases.cancelCase(db, req.user, req.params.id, req.body.reason)));
  app.post('/api/cases/:id/steps/:key/close', need('SLUZBENIK'), h(async req => await cases.closeStep(db, req.user, req.params.id, req.params.key, req.body.note)));
  app.post('/api/contracts/:id/invoices', need('SLUZBENIK', 'FINANSIJE'), h(async req => await cases.addInvoice(db, req.user, req.params.id, { ...req.body, amount_net: fen(req.body.amount_net), vat: fen(req.body.vat) ?? undefined })));
  app.post('/api/contracts/:id/amendments', need('SLUZBENIK'), h(async req => await cases.addAmendment(db, req.user, req.params.id, { ...req.body, amount_net: fen(req.body.amount_net) })));
  app.post('/api/contracts/:id/terminate', need('SLUZBENIK'), h(async req => await cases.terminateContract(db, req.user, req.params.id, req.body.reason)));
  app.post('/api/invoices/:id/payments', need('FINANSIJE'), h(async req => await cases.addPayment(db, req.user, req.params.id, { ...req.body, amount_gross: fen(req.body.amount_gross) })));
  app.post('/api/invoices/:id/correct', need('FINANSIJE'), h(async req => await cases.correctInvoice(db, req.user, req.params.id, { amount_net: req.body.amount_net, reason: req.body.reason })));

  // Kompletan spis predmeta za revizora (ZIP)
  app.get('/api/cases/:id/export', read, h(async (req, res) => {
      const v = await cases.caseView(db, req.params.id);
      const zip = new PizZip();
      const audits = await db.all(`SELECT * FROM audit_events WHERE entity_id = ? OR entity_id IN (SELECT id FROM documents WHERE case_id = ?) OR entity_id IN (SELECT id FROM offers WHERE case_id = ?) ORDER BY id`, v.case.id, v.case.id, v.case.id);
      zip.file('spis.json', JSON.stringify({ ...v, audit: audits }, null, 1));
      for (const d of v.documents) zip.file(`dokumenti/${d.code}_r${d.revision}_${d.status}.docx`, await storage.readRel(db, d.stored_path));
      for (const a of v.attachments) zip.file(`prilozi/${a.id.slice(0, 8)}_${a.filename}`, await storage.readRel(db, a.stored_path));
      await audit(db, req.user, 'SPIS_IZVEZEN', 'cases', v.case.id);
      sendFile(res, zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' }), `spis_${v.case.case_no}.zip`, 'application/zip');
  }));

  // ---- Dokumenti i predlošci ----
  app.get('/api/templates', read, h(async () => await db.all(`SELECT id, code, name, procedure_type, version, valid_from, approved_by, source, provisional, required_fields, sha256, active, created_at FROM templates ORDER BY code, valid_from DESC`)));
  app.post('/api/templates', need('SLUZBENIK', 'ADMIN'), upload.single('file'), h(async req => {
    if (!req.file || !/\.docx$/i.test(req.file.originalname)) throw new AppError(400, 'Pošaljite DOCX predložak');
    const t = await docs.importTemplate(db, req.user, { ...req.body, buffer: req.file.buffer, filename: req.file.originalname,
      required_fields: req.body.required_fields ? JSON.parse(req.body.required_fields) : null });
    return { id: t.id, tags: t.tags };
  }));
  app.get('/api/templates/:id/download', read, h(async (req, res) => {
    const t = await db.get('SELECT * FROM templates WHERE id = ?', req.params.id);
    if (!t) throw new AppError(404, 'Predložak ne postoji');
    sendFile(res, await storage.readRel(db, t.stored_path), `${t.code}_v${t.version}.docx`, DOCX);
  }));
  app.post('/api/cases/:id/documents', need('SLUZBENIK'), h(async req => await docs.generate(db, req.user, req.params.id, req.body.code, req.body.extra, req.body.reason)));
  app.post('/api/documents/:id/finalize', need('SLUZBENIK'), h(async req => await docs.finalize(db, req.user, req.params.id)));
  app.post('/api/documents/:id/signed', need('SLUZBENIK', 'DIREKTOR'), h(async req => await docs.attachSigned(db, req.user, req.params.id, req.body.attachment_id)));
  app.get('/api/documents/:id/download', read, h(async (req, res) => {
    const d = await db.get('SELECT d.*, c.case_no FROM documents d JOIN cases c ON c.id = d.case_id WHERE d.id = ?', req.params.id);
    if (!d) throw new AppError(404, 'Dokument ne postoji');
    const buf = await storage.readRel(db, d.stored_path);
    if (storage.sha256(buf) !== d.sha256) throw new AppError(409, 'Dokument je izmijenjen van aplikacije (SHA-256)');
    sendFile(res, buf, `${d.case_no}_${d.code}_r${d.revision}${d.status === 'NACRT' ? '_NACRT' : ''}.docx`, DOCX);
  }));
  app.get('/api/documents/:id/pdf', read, h(async (req, res) => {
    const d = await db.get('SELECT d.*, c.case_no FROM documents d JOIN cases c ON c.id = d.case_id WHERE d.id = ?', req.params.id);
    if (!d) throw new AppError(404, 'Dokument ne postoji');
    sendFile(res, await docs.pdfOf(db, req.params.id), `${d.case_no}_${d.code}_r${d.revision}.pdf`, 'application/pdf');
  }));
  app.post('/api/cases/:id/check-document', need('SLUZBENIK'), upload.single('file'), h(async req => {
    if (!req.file || !/\.docx$/i.test(req.file.originalname)) throw new AppError(400, 'Pošaljite DOCX dokument');
    return await docs.checkConsistency(db, req.params.id, req.file.buffer);
  }));

  // ---- Protokol ----
  app.get('/api/protocol', read, h(async req => await db.all(`SELECT p.*, c.case_no, s.name supplier_name FROM protocol p LEFT JOIN cases c ON c.id = p.case_id
      LEFT JOIN suppliers s ON s.id = p.supplier_id WHERE (? = '' OR p.direction = ?) ORDER BY entry_date DESC, entry_time DESC LIMIT 500`, req.query.direction || '', req.query.direction || '')));
  app.post('/api/protocol', need('PROTOKOL', 'SLUZBENIK'), h(async req => {
    const b = req.body;
    if (!['ULAZ', 'IZLAZ'].includes(b.direction) || !b.protocol_no || !b.entry_date || !b.subject)
      throw new AppError(400, 'Smjer, broj protokola (dodjeljuje protokol), datum i predmet su obavezni');
    return await db.tx(async () => {
      const row = { id: uuid(), direction: b.direction, protocol_no: b.protocol_no.trim(), entry_date: b.entry_date, entry_time: b.entry_time || null,
        subject: b.subject, case_id: b.case_id || null, supplier_id: b.supplier_id || null, document_id: b.document_id || null,
        attachment_id: b.attachment_id || null, channel: b.channel || null, note: b.note || null, created_by: req.user.id, created_at: now() };
      await db.insert('protocol', row);
      if (row.case_id && row.direction === 'IZLAZ' && b.is_invitation) {
        const c = await db.get('SELECT * FROM cases WHERE id = ?', row.case_id);
        if (c.current_step !== 'POZIV') throw new AppError(400, 'Poziv se evidentira u koraku „Poziv“');
        await core.createDeadline(db, req.user, row.case_id, 'DS_PRIJEM_PONUDA', row.entry_date, 'Rok za prijem ponuda');
      }
      await audit(db, req.user, 'PROTOKOL_UNOS', 'protocol', row.id, undefined, row);
      return row;
    });
  }));

  // ---- Rokovi, pravila, praznici ----
  app.get('/api/deadlines', read, h(async req => await db.all(`SELECT d.*, c.case_no, c.title case_title, r.article, r.code rule_code FROM deadlines d LEFT JOIN cases c ON c.id = d.case_id
      LEFT JOIN rules r ON r.id = d.rule_id WHERE (? = '' OR d.status = ?) ORDER BY d.due_date`, req.query.status || '', req.query.status || '')));
  app.post('/api/deadlines/:id/done', need('SLUZBENIK'), h(async req => {
    if (!req.body.note) throw new AppError(400, 'Opišite stvarni događaj kojim je rok ispunjen');
    await db.update('deadlines', req.params.id, { status: 'ISPUNJEN', done_at: now(), done_by: req.user.id });
    await audit(db, req.user, 'ROK_ISPUNJEN', 'deadlines', req.params.id, undefined, undefined, req.body.note);
  }));
  app.get('/api/rules', read, h(async () => await db.all('SELECT r.*, u.full_name approved_name FROM rules r LEFT JOIN users u ON u.id = r.approved_by ORDER BY kind, code, valid_from DESC')));
  app.post('/api/rules/:id/approve', need('ADMIN', 'DIREKTOR', 'SLUZBENIK'), h(async req => {
    if (!req.body.confirm) throw new AppError(400, 'Potrebna je izričita potvrda da je pravilo pravno provjereno');
    await db.update('rules', req.params.id, { approved_by: req.user.id, approved_at: now() });
    await audit(db, req.user, 'PRAVILO_POTVRDJENO', 'rules', req.params.id, undefined, undefined, req.body.note);
  }));
  app.post('/api/rules/:id/version', need('ADMIN', 'SLUZBENIK'), h(async req => {
    const r = await db.get('SELECT * FROM rules WHERE id = ?', req.params.id);
    if (!r) throw new AppError(404, 'Pravilo ne postoji');
    const b = req.body;
    if (!b.version || !b.valid_from || !b.source) throw new AppError(400, 'Nova verzija, datum primjene i pravni izvor su obavezni');
    const row = { ...r, id: uuid(), version: b.version, valid_from: b.valid_from, source: b.source, article: b.article || r.article,
      days: b.days ?? r.days, value: b.value ?? r.value, calc: b.calc || r.calc, note: b.note || null, approved_by: null, approved_at: null };
    delete row.approved_name;
    await db.insert('rules', row);
    await audit(db, req.user, 'PRAVILO_NOVA_VERZIJA', 'rules', row.id, r, row);
    return row;
  }));
  app.get('/api/holidays', read, h(async () => await db.all('SELECT * FROM holidays ORDER BY date')));
  app.post('/api/holidays', need('ADMIN', 'SLUZBENIK'), h(async req => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(req.body.date || '') || !req.body.name) throw new AppError(400, 'Datum i naziv su obavezni');
    await db.run('INSERT INTO holidays(date,name) VALUES(?,?) ON CONFLICT(date) DO UPDATE SET name = EXCLUDED.name', req.body.date, req.body.name);
    await audit(db, req.user, 'PRAZNIK', 'holidays', req.body.date, undefined, req.body);
  }));

  // ---- Revizijski trag ----
  app.get('/api/audit', read, h(async req => await db.all(`SELECT * FROM audit_events WHERE (? = '' OR entity = ?) AND (? = '' OR entity_id = ?) AND (? = '' OR action ILIKE ?)
      ORDER BY id DESC LIMIT ?`, req.query.entity || '', req.query.entity || '', req.query.entity_id || '', req.query.entity_id || '',
  req.query.action || '', `%${req.query.action || ''}%`, Math.min(+req.query.limit || 300, 2000))));

  // ---- Rezervne kopije ----
  app.post('/api/backups', need('ADMIN'), h(async (req, res) => {
    const b = await backup.createBackup(db, req.user, req.body.password);
    if (process.env.VERCEL && b.buffer.length > 4.3 * 1048576)
      throw new AppError(413, 'Kopija je veća od 4,3 MB, a Vercel ne dozvoljava veći odgovor. Napravite kopiju skriptom: node scripts/backup.js (vidi README).');
    sendFile(res, b.buffer, b.name, 'application/octet-stream');
  }));
  app.post('/api/backups/test', need('ADMIN'), upload.single('file'), h(async req => {
    if (!req.file) throw new AppError(400, 'Pošaljite datoteku kopije (.kjnb)');
    return await backup.testBackup(db, req.user, req.file.buffer, req.body.password);
  }));

  app.use('/api', (req, res) => res.status(404).json({ error: 'Nepoznata ruta' }));
  app.use((err, req, res, next) => {   // npr. prevelika datoteka (multer)
    if (err?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'Datoteka je prevelika' });
    console.error(err); res.status(500).json({ error: 'Greška na serveru' });
  });
  return app;
}

module.exports = { createApp };
