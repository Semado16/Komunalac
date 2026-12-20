'use strict';
// Uvoz plana nabavki iz XLSX: mapiranje kolona, pregled grešaka, bez dupliranja, verzija + snimak.
const { readXlsx, excelDate } = require('./xlsx');
const { parseKM, AppError, audit } = require('./core');
const { now, uuid } = require('./db');

const FIELDS = {
  category: 'Kategorija (Robe/Usluge/Radovi)', rbr: 'Redni broj', name: 'Naziv / predmet nabavke', cpv: 'CPV / JRJN',
  procedure_type: 'Vrsta postupka', contract_type: 'Vrsta ugovora', lots: 'LOT-ovi', estimated_value: 'Procijenjena vrijednost bez PDV-a',
  funding_source: 'Izvor finansiranja', account_code: 'Konto', department: 'Služba', responsible: 'Odgovorno lice',
  planned_start: 'Planirani početak', planned_end: 'Planirani završetak', duration: 'Trajanje', note: 'Napomena', portal_ref: 'Referenca na portalu',
};
const GUESS = [
  ['rbr', /^(r\.?\s*br|redni|rb\b|br\.?$)/i], ['name', /(naziv|predmet nabavke|opis)/i], ['cpv', /(cpv|jrjn)/i],
  ['procedure_type', /(postupak|vrsta postupka)/i], ['contract_type', /(vrsta ugovora|ugovor\/okvirni|oblik)/i], ['lots', /lot/i],
  ['estimated_value', /(procijenjen|vrijednost|iznos)/i], ['funding_source', /(izvor)/i], ['account_code', /(konto|pozicij)/i],
  ['department', /(služb|sluzb|organizacion)/i], ['responsible', /(odgovorn)/i], ['planned_start', /(pokretanj|početak|pocetak)/i],
  ['planned_end', /(zaključ|zakljuc|završ|zavrs)/i], ['duration', /(trajanj)/i], ['note', /(napomen)/i], ['category', /(kategorij|vrsta nabavke)/i],
];

const catOf = s => {
  const t = String(s ?? '').toLowerCase();
  if (/robe|roba\b/.test(t) || t.trim() === 'i') return 'ROBE';
  if (/uslug/.test(t) || t.trim() === 'ii') return 'USLUGE';
  if (/radov|radovi/.test(t) || t.trim() === 'iii') return 'RADOVI';
  return null;
};
const procOf = s => {
  const t = String(s ?? '').toLowerCase();
  if (!t) return null;
  if (/direkt/.test(t)) return 'DIREKTNI';
  if (/konkur/.test(t)) return 'KONKURENTSKI';
  if (/otvoren/.test(t)) return 'OTVORENI';
  if (/pregovar/.test(t)) return 'PREGOVARACKI';
  if (/aneks/.test(t)) return 'ANEKS_II';
  if (/izuze/.test(t)) return 'IZUZECE';
  return 'OSTALO';
};
const SUMMARY_RE = /\b(ukupno|svega|total|sveukupno|zbir)\b/i;

function inspect(buf) {
  const sheets = readXlsx(buf);
  return sheets.map(s => {
    // red zaglavlja: prvi red s najviše tekstualnih ćelija u prvih 15 redova
    let headerRow = 0, best = -1;
    s.rows.slice(0, 15).forEach((r, i) => {
      const n = r.filter(c => typeof c === 'string' && c.trim()).length;
      if (n > best) { best = n; headerRow = i; }
    });
    const headers = (s.rows[headerRow] || []).map(c => (c == null ? '' : String(c).trim()));
    const mapping = {};
    headers.forEach((h, i) => {
      for (const [f, re] of GUESS) if (mapping[f] === undefined && re.test(h)) { mapping[f] = i; break; }
    });
    return { name: s.name, rowCount: s.rows.length, headerRow, headers, mapping, sample: s.rows.slice(0, 40) };
  });
}

// opts: { sheets: [{ name, headerRow, mapping, categoryMode: 'COLUMN'|'SECTIONS'|'FIXED', fixedCategory }] }
function parse(buf, opts) {
  const all = readXlsx(buf);
  const rows = [], errors = [], skipped = [];
  for (const so of opts.sheets) {
    const sheet = all.find(s => s.name === so.name);
    if (!sheet) { errors.push({ sheet: so.name, message: 'List ne postoji' }); continue; }
    const m = so.mapping || {};
    if (m.rbr === undefined || m.name === undefined || m.estimated_value === undefined)
      throw new AppError(400, `List „${so.name}“: obavezno mapirati redni broj, naziv i procijenjenu vrijednost`);
    let section = so.categoryMode === 'FIXED' ? so.fixedCategory : catOf(so.name);
    for (let i = (so.headerRow ?? 0) + 1; i < sheet.rows.length; i++) {
      const r = sheet.rows[i] || [];
      const get = f => (m[f] === undefined || m[f] === null || m[f] === '' ? null : r[+m[f]]);
      const line = `${so.name}!${i + 1}`;
      const nonEmpty = r.filter(c => c != null && String(c).trim() !== '');
      if (!nonEmpty.length) continue;
      const rowText = nonEmpty.join(' ');
      const rbrRaw = get('rbr');
      const rbr = typeof rbrRaw === 'number' ? rbrRaw : parseInt(String(rbrRaw ?? '').replace(/\.$/, ''), 10);
      if (SUMMARY_RE.test(rowText) && (!Number.isInteger(rbr) || !get('name'))) { skipped.push({ line, reason: 'zbirni red' }); continue; }
      if (!Number.isInteger(rbr) || rbr <= 0) {
        if (so.categoryMode === 'SECTIONS' && catOf(rowText)) { section = catOf(rowText); skipped.push({ line, reason: `sekcija: ${section}` }); }
        else skipped.push({ line, reason: 'nema rednog broja (zaglavlje/sekcija)' });
        continue;
      }
      const category = so.categoryMode === 'COLUMN' ? catOf(get('category')) : section;
      const value = parseKM(get('estimated_value'));
      const rec = {
        line, category, rbr, name: String(get('name') ?? '').trim(),
        cpv: get('cpv') != null ? String(get('cpv')).trim() : null,
        procedure_type: procOf(get('procedure_type')), procedure_raw: get('procedure_type'),
        contract_type: get('contract_type') != null ? String(get('contract_type')).trim() : null,
        lots: get('lots') != null ? String(get('lots')) : null,
        estimated_value: value,
        funding_source: get('funding_source') != null ? String(get('funding_source')).trim() : null,
        account_code: get('account_code') != null ? String(get('account_code')).trim() : null,
        department: get('department') != null ? String(get('department')).trim() : null,
        responsible: get('responsible') != null ? String(get('responsible')).trim() : null,
        planned_start: excelDate(get('planned_start')), planned_end: excelDate(get('planned_end')),
        duration: get('duration') != null ? String(get('duration')) : null,
        note: get('note') != null ? String(get('note')) : null,
        portal_ref: get('portal_ref') != null ? String(get('portal_ref')) : null,
      };
      const errs = [];
      if (!rec.category) errs.push('kategorija nije prepoznata');
      if (!rec.name) errs.push('nedostaje naziv');
      if (rec.estimated_value == null) errs.push('vrijednost nije broj');
      else if (rec.estimated_value < 0) errs.push('negativna vrijednost');
      if (errs.length) { errors.push({ line, message: errs.join('; ') }); continue; }
      rows.push(rec);
    }
  }
  // Duplikati unutar datoteke (isti R.br. u istoj kategoriji). Isti R.br. u Robama i Uslugama NIJE kolizija.
  const seen = new Map();
  for (const r of rows) {
    const k = `${r.category}|${r.rbr}`;
    if (seen.has(k)) errors.push({ line: r.line, message: `duplikat: ${r.category} ${r.rbr} već postoji u redu ${seen.get(k)}` });
    else seen.set(k, r.line);
  }
  return { rows, errors, skipped, totals: totals(rows) };
}

function totals(rows) {
  const t = { ROBE: { count: 0, value: 0 }, USLUGE: { count: 0, value: 0 }, RADOVI: { count: 0, value: 0 } };
  for (const r of rows) if (t[r.category]) { t[r.category].count++; t[r.category].value += r.estimated_value; }
  t.ALL = { count: rows.length, value: rows.reduce((s, r) => s + r.estimated_value, 0) };
  return t;
}

const COMPARE_FIELDS = ['name', 'cpv', 'procedure_type', 'contract_type', 'estimated_value', 'funding_source', 'account_code', 'planned_start', 'planned_end'];
async function diffRows(db, planId, rows) {
  const existing = new Map((await db.all('SELECT * FROM plan_items WHERE plan_id = ?', planId)).map(i => [`${i.category}|${i.rbr}`, i]));
  const out = { NEW: [], CHANGED: [], UNCHANGED: [], MISSING: [] };
  const seen = new Set();
  for (const r of rows) {
    const k = `${r.category}|${r.rbr}`; seen.add(k);
    const ex = existing.get(k);
    if (!ex) { out.NEW.push(r); continue; }
    const changes = COMPARE_FIELDS.filter(f => r[f] != null && String(r[f]) !== String(ex[f] ?? ''))
      .map(f => ({ field: f, old: ex[f], new: r[f] }));
    (changes.length ? out.CHANGED : out.UNCHANGED).push({ ...r, id: ex.id, changes });
  }
  for (const [k, ex] of existing) if (!seen.has(k)) out.MISSING.push({ category: ex.category, rbr: ex.rbr, name: ex.name, id: ex.id });
  return out;
}

async function snapshot(db, planId) {
  return await db.all(`SELECT category, rbr, name, cpv, procedure_type, contract_type, estimated_value, funding_source, account_code,
                 planned_start, planned_end, status FROM plan_items WHERE plan_id = ? ORDER BY category, rbr`, planId);
}
async function createVersion(db, user, planId, kind, { label, reason, basis, attachmentId, snapshotRows } = {}) {
  const no = ((await db.get('SELECT MAX(version_no) m FROM plan_versions WHERE plan_id = ?', planId)).m || 0) + 1;
  const row = { id: uuid(), plan_id: planId, version_no: no, kind, label: label ?? null, reason: reason ?? null, basis: basis ?? null,
    source_attachment_id: attachmentId ?? null, snapshot_json: JSON.stringify(snapshotRows ?? await snapshot(db, planId)),
    created_by: user?.id, created_at: now() };
  await db.insert('plan_versions', row);
  await audit(db, user, 'PLAN_VERZIJA', 'plan_versions', row.id, undefined, { kind, version_no: no, label, reason, basis });
  return row;
}

async function deptId(db, name) {
  if (!name) return null;
  const d = await db.get('SELECT id FROM departments WHERE name = ?', name);
  if (d) return d.id;
  const id = uuid(); await db.insert('departments', { id, name }); return id;
}
async function accountId(db, year, code, source) {
  if (!code) return null;
  const a = await db.get('SELECT id FROM budget_accounts WHERE year = ? AND code = ? AND COALESCE(funding_source,\'\') = COALESCE(?,\'\')', year, code, source);
  return a?.id ?? null;
}

// mode: 'PLAN' (unos u plan) ili 'PORTAL' (samo dokaz i poređenje, bez promjene stavki)
async function commit(db, user, { planId, parsed, mode, applyChanges, reason, basis, attachmentId, label }) {
  const plan = await db.get('SELECT * FROM plans WHERE id = ?', planId);
  if (!plan) throw new AppError(404, 'Plan ne postoji');
  if (parsed.errors.some(e => /duplikat/.test(e.message))) throw new AppError(400, 'Datoteka sadrži duplikate; ispravite prije uvoza.');
  return await db.tx(async () => {
    if (mode === 'PORTAL') {
      const snap = parsed.rows.map(r => ({ category: r.category, rbr: r.rbr, name: r.name, cpv: r.cpv, procedure_type: r.procedure_type,
        contract_type: r.contract_type, estimated_value: r.estimated_value, planned_start: r.planned_start, planned_end: r.planned_end }));
      const v = await createVersion(db, user, planId, 'PORTAL', { label: label || 'Objavljeni plan (portal)', reason, attachmentId, snapshotRows: snap });
      return { version: v, inserted: 0, updated: 0 };
    }
    const diff = await diffRows(db, planId, parsed.rows);
    if (diff.CHANGED.length && applyChanges && !reason) throw new AppError(400, 'Za primjenu izmjena postojećih stavki obavezan je razlog (i osnov ako je plan usvojen).');
    if (diff.CHANGED.length && applyChanges && plan.status === 'USVOJEN' && !basis)
      throw new AppError(400, 'Plan je usvojen: izmjena zahtijeva osnov (npr. odluka Nadzornog odbora).');
    const version = await createVersion(db, user, planId, diff.NEW.length && !diff.CHANGED.length && !diff.UNCHANGED.length ? 'UVOZ' : 'IZMJENA',
      { label: label || 'Uvoz iz Excela', reason, basis, attachmentId, snapshotRows: [] });
    let inserted = 0, updated = 0;
    for (const r of diff.NEW) {
      const id = uuid();
      await db.insert('plan_items', {
        id, plan_id: planId, category: r.category, rbr: r.rbr, name: r.name, cpv: r.cpv, procedure_type: r.procedure_type,
        contract_type: r.contract_type, lots: r.lots, duration: r.duration, estimated_value: r.estimated_value,
        funding_source: r.funding_source, account_code: r.account_code, budget_account_id: await accountId(db, plan.year, r.account_code, r.funding_source),
        department_id: await deptId(db, r.department), responsible: r.responsible, planned_start: r.planned_start, planned_end: r.planned_end,
        note: r.note, portal_ref: r.portal_ref, status: 'PLANIRANO', created_at: now(), updated_at: now(),
      });
      inserted++;
    }
    if (applyChanges) for (const r of diff.CHANGED) {
      const patch = { updated_at: now() };
      for (const c of r.changes) {
        patch[c.field] = c.new;
        await db.insert('plan_item_history', { id: uuid(), plan_item_id: r.id, plan_version_id: version.id, field: c.field,
          old_value: c.old == null ? null : String(c.old), new_value: String(c.new), reason, basis: basis ?? null, user_id: user?.id, at: now() });
      }
      await db.update('plan_items', r.id, patch);
      updated++;
    }
    // snimak stanja NAKON uvoza
    await db.update('plan_versions', version.id, { snapshot_json: JSON.stringify(await snapshot(db, planId)) });
    await audit(db, user, 'PLAN_UVOZ', 'plans', planId, undefined, { inserted, updated, unchanged: diff.UNCHANGED.length, skippedChanges: applyChanges ? 0 : diff.CHANGED.length }, reason);
    return { version, inserted, updated, unchanged: diff.UNCHANGED.length, notApplied: applyChanges ? 0 : diff.CHANGED.length };
  });
}

// Poređenje dvije verzije (snimka) po kategoriji i rednom broju
function compareSnapshots(a, b) {
  const ma = new Map(a.map(r => [`${r.category}|${r.rbr}`, r])), mb = new Map(b.map(r => [`${r.category}|${r.rbr}`, r]));
  const added = [], removed = [], changed = [];
  for (const [k, r] of mb) if (!ma.has(k)) added.push(r);
  for (const [k, r] of ma) if (!mb.has(k)) removed.push(r);
  for (const [k, rb] of mb) {
    const ra = ma.get(k); if (!ra) continue;
    const ch = ['name', 'cpv', 'procedure_type', 'estimated_value', 'planned_start', 'planned_end']
      .filter(f => rb[f] != null && ra[f] != null && String(ra[f]) !== String(rb[f])).map(f => ({ field: f, a: ra[f], b: rb[f] }));
    if (ch.length) changed.push({ category: rb.category, rbr: rb.rbr, name: rb.name, changes: ch });
  }
  return { added, removed, changed, totalsA: totals(a.filter(r => r.estimated_value != null)), totalsB: totals(b.filter(r => r.estimated_value != null)) };
}

module.exports = { FIELDS, inspect, parse, diffRows, commit, createVersion, snapshot, compareSnapshots, catOf, procOf };
