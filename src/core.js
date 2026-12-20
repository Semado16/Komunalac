'use strict';
// Poslovna jezgra: novac, revizijski trag, finansijska kontrola, pragovi, rokovi.
const { now, uuid } = require('./db');

class AppError extends Error {
  constructor(status, message, details) { super(message); this.status = status; this.details = details; }
}

// ---------- Novac (feninzi) ----------
// Prihvata broj ili tekst u formatima "2.016.000,00", "2016000.5", "6 000", "6.000"
function parseKM(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Math.round(v * 100);
  let s = String(v).trim().replace(/\s|KM/gi, '');
  if (!s) return null;
  const lastComma = s.lastIndexOf(','), lastDot = s.lastIndexOf('.');
  if (lastComma > lastDot) s = s.replace(/\./g, '').replace(',', '.');           // 2.016.000,50
  else if (lastDot > lastComma && lastComma >= 0) s = s.replace(/,/g, '');        // 2,016,000.50
  else if (lastDot >= 0 && lastComma < 0 && /^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, ''); // 6.000
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}
const fmtKM = f => (f == null ? '' : (f / 100).toLocaleString('bs-BA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' KM');
// PDV 17% (BiH); zaokruživanje na fening, evidentira se zasebno
const VAT_RATE = 17;
function withVat(net, vatPayer = true) {
  const vat = vatPayer ? Math.round(net * VAT_RATE / 100) : 0;
  return { net, vat, gross: net + vat };
}

// ---------- Revizijski trag ----------
async function audit(db, user, action, entity, entityId, before, after, reason) {
  await db.run(`INSERT INTO audit_events (at,user_id,username,action,entity,entity_id,before_json,after_json,reason)
          VALUES (?,?,?,?,?,?,?,?,?)`,
    now(), user?.id ?? null, user?.username ?? 'sistem', action, entity ?? null, entityId ?? null,
    before === undefined ? null : JSON.stringify(before), after === undefined ? null : JSON.stringify(after), reason ?? null);
}

// ---------- Finansijska kontrola po stavci plana ----------
// Planirano      = procijenjena vrijednost stavke
// Rezervisano    = REZERVACIJA - OSLOBADJANJE
// Ugovoreno      = UGOVOR + ANEKS - STORNO_UGOVORA
// Realizovano    = REALIZACIJA + KOREKCIJA_REALIZACIJE
// Plaćeno        = PLACANJE (bruto, odvojeno)
// Slobodno       = Planirano - Rezervisano - Ugovoreno
// Preostalo za isporuku = Ugovoreno - Realizovano
async function itemFinance(db, itemId) {
  const item = await db.get('SELECT estimated_value FROM plan_items WHERE id = ?', itemId);
  if (!item) throw new AppError(404, 'Stavka plana ne postoji');
  const sums = Object.fromEntries((await db.all(
    'SELECT entry_type t, COALESCE(SUM(amount),0) s FROM ledger WHERE plan_item_id = ? GROUP BY entry_type', itemId
  )).map(r => [r.t, r.s]));
  const g = k => sums[k] || 0;
  const planned = item.estimated_value;
  const reserved = g('REZERVACIJA') - g('OSLOBADJANJE');
  const contracted = g('UGOVOR') + g('ANEKS') - g('STORNO_UGOVORA');
  const realized = g('REALIZACIJA') + g('KOREKCIJA_REALIZACIJE');
  const paid = g('PLACANJE');
  return {
    planned, reserved, contracted, realized, paid,
    free: planned - reserved - contracted,
    remainingDelivery: contracted - realized,
  };
}

async function ledgerEntry(db, user, e) {
  const signed = e.entry_type === 'KOREKCIJA_REALIZACIJE';   // korekcija može biti i negativna
  if (!Number.isInteger(e.amount) || e.amount === 0 || (!signed && e.amount < 0))
    throw new AppError(400, 'Iznos knjiženja mora biti pozitivan cijeli broj feninga');
  const row = {
    id: uuid(), plan_item_id: e.plan_item_id, case_id: e.case_id ?? null, contract_id: e.contract_id ?? null,
    invoice_id: e.invoice_id ?? null, entry_type: e.entry_type, amount: e.amount,
    entry_date: e.entry_date || now().slice(0, 10), note: e.note ?? null, created_by: user?.id, created_at: now(),
  };
  await db.insert('ledger', row);
  await audit(db, user, 'KNJIZENJE', 'ledger', row.id, undefined, row);
  return row;
}

// Raspoloživo na kontu finansijskog plana (zasebna kontrola od nabavnog plana)
async function accountFinance(db, accountId) {
  const acc = await db.get('SELECT * FROM budget_accounts WHERE id = ?', accountId);
  if (!acc) return null;
  const r = await db.get(`
    SELECT
      COALESCE(SUM(CASE WHEN l.entry_type='REZERVACIJA' THEN l.amount WHEN l.entry_type='OSLOBADJANJE' THEN -l.amount END),0) reserved,
      COALESCE(SUM(CASE WHEN l.entry_type IN ('UGOVOR','ANEKS') THEN l.amount WHEN l.entry_type='STORNO_UGOVORA' THEN -l.amount END),0) contracted,
      COALESCE(SUM(CASE WHEN l.entry_type IN ('REALIZACIJA','KOREKCIJA_REALIZACIJE') THEN l.amount END),0) realized
    FROM ledger l JOIN plan_items i ON i.id = l.plan_item_id WHERE i.budget_account_id = ?`, accountId);
  const planned = (await db.get(`SELECT COALESCE(SUM(estimated_value),0) s FROM plan_items WHERE budget_account_id = ? AND status <> 'STORNIRANO'`, accountId)).s;
  return { ...acc, planned, ...r, available: acc.allocated - r.reserved - r.contracted, confirmed: !!acc.confirmed_at };
}

// ---------- Pragovi (verzionirana matrica pravila) ----------
async function threshold(db, code, onDate) {
  const d = onDate || now().slice(0, 10);
  const r = await db.get(`SELECT * FROM rules WHERE kind='PRAG' AND code = ? AND active = 1 AND valid_from <= ?
                    ORDER BY valid_from DESC LIMIT 1`, code, d);
  if (!r) throw new AppError(500, `Nedostaje pravilo praga ${code}`);
  return r;
}

// Provjera vrste postupka u odnosu na vrijednost i istovrsnost.
// Vraća { ok, blocking:[...], warnings:[...], info:{...} }
async function checkProcedure(db, itemId, opts = {}) {
  const item = await db.get(`SELECT i.*, p.year FROM plan_items i JOIN plans p ON p.id = i.plan_id WHERE i.id = ?`, itemId);
  if (!item) throw new AppError(404, 'Stavka plana ne postoji');
  const blocking = [], warnings = [];
  const value = opts.value ?? item.estimated_value;
  const proc = opts.procedure ?? item.procedure_type;

  // Istovrsne nabavke u istoj godini (planirane + stvarno ugovorene, bez dvostrukog brojanja)
  let groupTotal = value, groupItems = [];
  if (item.sameness_group_id) {
    groupItems = await db.all(`SELECT i.id, i.category, i.rbr, i.name, i.estimated_value, i.procedure_type FROM plan_items i
                         WHERE i.sameness_group_id = ? AND i.status <> 'STORNIRANO'`, item.sameness_group_id);
    // Za svaku stavku grupe uzimamo VEĆE od (planirano, ugovoreno) — ne sabiramo oba
    groupTotal = 0;
    for (const gi of groupItems) {
      const v = gi.id === item.id ? value : gi.estimated_value;
      const f = await itemFinance(db, gi.id);
      groupTotal += Math.max(v, f.contracted);
    }
    const grp = await db.get('SELECT * FROM sameness_groups WHERE id = ?', item.sameness_group_id);
    if (!grp.confirmed_at) warnings.push(`Grupa istovrsnosti „${grp.name}“ nije potvrđena (potrebno obrazloženje i potvrda službenika).`);
  } else {
    warnings.push('Stavka nije svrstana u grupu istovrsnih nabavki. Službenik mora potvrditi istovrsnost (isti CPV nije dovoljan dokaz).');
  }

  if (proc === 'DIREKTNI') {
    const single = await threshold(db, 'DIREKTNI_POJEDINACNO');
    const annual = await threshold(db, 'DIREKTNI_GODISNJE');
    if (value > single.value) blocking.push(`Pojedinačna vrijednost ${fmtKM(value)} prelazi prag direktnog sporazuma ${fmtKM(single.value)} (${single.article}).`);
    if (groupTotal > annual.value) blocking.push(`Istovrsne nabavke godišnje ukupno ${fmtKM(groupTotal)} prelaze ${fmtKM(annual.value)} (${annual.article}). Potreban je novi zakoniti postupak.`);
  } else if (proc === 'KONKURENTSKI') {
    const code = item.category === 'RADOVI' ? 'KONKURENTSKI_RADOVI' : 'KONKURENTSKI_ROBE_USLUGE';
    const t = await threshold(db, code);
    if (groupTotal >= t.value) blocking.push(`Istovrsne nabavke ukupno ${fmtKM(groupTotal)} nisu ispod praga konkurentskog zahtjeva ${fmtKM(t.value)} (${t.article}).`);
  } else if (['PREGOVARACKI', 'ANEKS_II', 'IZUZECE', 'OSTALO'].includes(proc)) {
    warnings.push('Poseban postupak: obavezna provjera pravnog osnova i posebnih kriterija; ne primjenjuje se automatski tok.');
  }
  warnings.push('Pragovi nisu zamjena za provjeru prirode nabavke.');
  return { ok: blocking.length === 0, blocking, warnings, info: { value, groupTotal, groupItems: groupItems.length, procedure: proc } };
}

// ---------- Rokovi ----------
const isoDate = d => d.toISOString().slice(0, 10);
function addDays(dateStr, days, { calc = 'KALENDARSKI', shift = true, holidays = new Set() } = {}) {
  const d = new Date(dateStr + 'T00:00:00Z');
  const nonWorking = x => { const w = x.getUTCDay(); return w === 0 || w === 6 || holidays.has(isoDate(x)); };
  if (calc === 'RADNI') {
    let n = 0;
    while (n < days) { d.setUTCDate(d.getUTCDate() + 1); if (!nonWorking(d)) n++; }
  } else {
    d.setUTCDate(d.getUTCDate() + days);
    if (shift) while (nonWorking(d)) d.setUTCDate(d.getUTCDate() + 1);
  }
  return isoDate(d);
}
async function createDeadline(db, user, caseId, ruleCode, triggerDate, title) {
  const rule = await db.get(`SELECT * FROM rules WHERE kind='ROK' AND code = ? AND active=1 AND valid_from <= ? ORDER BY valid_from DESC LIMIT 1`,
    ruleCode, triggerDate);
  if (!rule) throw new AppError(500, `Nedostaje pravilo roka ${ruleCode}`);
  const holidays = new Set((await db.all('SELECT date FROM holidays')).map(r => r.date));
  const due = addDays(triggerDate, rule.days, { calc: rule.calc, shift: !!rule.shift_to_workday, holidays });
  // Ne dupliraj otvoreni rok istog pravila za isti predmet
  const existing = caseId && await db.get(`SELECT id FROM deadlines WHERE case_id = ? AND rule_id = ? AND status='OTVOREN'`, caseId, rule.id);
  if (existing) {
    await db.update('deadlines', existing.id, { trigger_date: triggerDate, due_date: due });
    return existing.id;
  }
  const row = { id: uuid(), case_id: caseId, rule_id: rule.id, title: title || rule.name, trigger_date: triggerDate,
    due_date: due, status: 'OTVOREN', responsible_user_id: user?.id, created_at: now() };
  await db.insert('deadlines', row);
  await audit(db, user, 'ROK_KREIRAN', 'deadlines', row.id, undefined, row);
  return row.id;
}
async function completeDeadlines(db, user, caseId, ruleCode) {
  const rows = await db.all(`SELECT d.id FROM deadlines d JOIN rules r ON r.id = d.rule_id WHERE d.case_id = ? AND r.code = ? AND d.status='OTVOREN'`, caseId, ruleCode);
  for (const r of rows) {
    await db.update('deadlines', r.id, { status: 'ISPUNJEN', done_at: now(), done_by: user?.id });
    await audit(db, user, 'ROK_ISPUNJEN', 'deadlines', r.id);
  }
}

module.exports = {
  AppError, parseKM, fmtKM, withVat, VAT_RATE, audit, itemFinance, ledgerEntry, accountFinance,
  threshold, checkProcedure, addDays, createDeadline, completeDeadlines,
};
