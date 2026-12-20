'use strict';
// Generator dokumenata: podaci iz jedinstvenog predmeta -> DOCX predložak -> verzionirani dokument.
// Nacrt se nikad ne označava kao odobren/objavljen; finalizacija zamrzava verziju (SHA-256).
const { now, uuid } = require('./db');
const { AppError, audit, fmtKM } = require('./core');
const { caseContext, CAT_LABEL } = require('./cases');
const { render, sha256, docxText, toPdf, templateTags } = require('./docgen');
const storage = require('./storage');

const fmtDate = d => (d ? d.slice(0, 10).split('-').reverse().join('.') + '.' : '');
const fmtDateTime = d => (d ? `${fmtDate(d)} ${d.slice(11, 16)}` : '');
const SOURCE = { EMAIL: 'E-mail upit', PONUDA_PDF: 'Ponuda/PDF', WEB: 'Web stranica', KATALOG: 'Katalog/cjenovnik', TELEFON: 'Telefonski upit', RANIJI_UGOVOR: 'Raniji ugovor' };

async function buildData(db, caseId, extra = {}) {
  const ctx = await caseContext(db, caseId);
  const c = ctx.case, it = ctx.item;
  const user = c.responsible_user_id ? await db.get('SELECT full_name FROM users WHERE id = ?', c.responsible_user_id) : null;
  const sel = ctx.offers.find(o => o.id === c.selected_offer_id);
  const k = ctx.contracts[0];
  const invitation = ctx.protocol.filter(p => p.direction === 'IZLAZ').at(-1);
  const dl = ctx.deadlines.find(d => d.rule_code === 'DS_PRIJEM_PONUDA' && d.status !== 'OTKAZAN');
  const data = {
    naziv_organa: await db.setting('naziv_organa'), adresa_organa: await db.setting('adresa_organa'),
    datum: fmtDate(now()), broj_protokola: '________',
    predmet_naziv: c.title, predmet_id: c.case_no, godina: String(c.year), plan_oznaka: `${CAT_LABEL[it.category]} ${it.rbr}`,
    cpv: it.cpv || '', vrsta_postupka: 'Direktni sporazum',
    procijenjena_vrijednost: fmtKM(c.estimated_value), specifikacija: c.subject_spec || '',
    sluzbenik: user?.full_name || '',
    trziste: ctx.research.map(r => ({ dobavljac: r.supplier_name || '—', izvor: SOURCE[r.source_type] || r.source_type,
      datum: fmtDate(r.research_date), cijena: r.price_net != null ? fmtKM(r.price_net) : '—',
      dokaz: r.filename ? `prilog: ${r.filename}` : (r.source_ref || '') })),
    poziv_poslan: invitation ? `${fmtDate(invitation.entry_date)} (protokol ${invitation.protocol_no})` : '',
    rok_ponude: dl ? fmtDate(dl.due_date) : '',
    nacin_dostave: 'e-mailom ili lično na protokol',
    kontakt: '', primalac: '',
    ponude: ctx.offers.map(o => ({ dobavljac: o.supplier_name, primljeno: fmtDateTime(o.received_at), blagovremena: o.timely ? 'da' : 'NE',
      neto: fmtKM(o.price_net), pdv: fmtKM(o.vat), bruto: fmtKM(o.price_gross),
      prihvatljiva: o.acceptable === 1 ? 'da' : o.acceptable === 0 ? 'ne' : 'nije ocijenjeno', ocjena: o.assessment || '' })),
    prijedlog: sel ? `Prihvatiti ponudu: ${sel.supplier_name}, ${fmtKM(sel.price_net)} bez PDV-a` : '',
    obrazlozenje_vzn: c.value_for_money || '',
    izabrani_ponudjac: sel?.supplier_name || '',
    ugovor_vrsta: k ? ({ UGOVOR: 'Ugovor', NARUDZBENICA: 'Narudžbenica', RACUN: 'Račun', OKVIRNI: 'Okvirni sporazum' }[k.kind]) : '',
    ugovor_broj: k?.contract_no || '', ugovor_datum: k ? fmtDate(k.signed_date) : '',
    ugovor_neto: k ? fmtKM(k.amount_net) : '', ugovor_bruto: k ? fmtKM(k.amount_gross) : '',
  };
  // Dodatna polja koja korisnik unosi (npr. kontakt, primalac, rok ako nije obračunat). Ne prepisuju podatke predmeta s dokazima.
  const PROTECTED = new Set(['trziste', 'ponude', 'predmet_id', 'izabrani_ponudjac', 'ugovor_broj', 'ugovor_datum', 'ugovor_neto', 'ugovor_bruto', 'poziv_poslan', 'rok_ponude']);
  for (const [key, v] of Object.entries(extra || {})) if (!PROTECTED.has(key) && typeof v === 'string') data[key] = v;
  return { data, ctx };
}

async function activeTemplate(db, code) {
  const t = await db.get(`SELECT * FROM templates WHERE code = ? AND active = 1 AND valid_from <= ? ORDER BY valid_from DESC, created_at DESC LIMIT 1`, code, now().slice(0, 10));
  if (!t) throw new AppError(404, `Nema aktivnog predloška ${code}`);
  return t;
}

function missingFields(required, data) {
  return required.filter(f => { const v = data[f]; return Array.isArray(v) ? v.length === 0 : !v || !String(v).trim(); });
}

async function generate(db, user, caseId, code, extra, reason) {
  return await db.tx(async () => {
    const t = await activeTemplate(db, code);
    const { data, ctx } = await buildData(db, caseId, extra);
    const missing = missingFields(JSON.parse(t.required_fields), data);
    if (missing.length) throw new AppError(400, 'Dokument se ne može generisati – nedostaju podaci (nema izjava bez dokaza):', missing);
    const prev = ctx.documents.filter(d => d.code === code && d.status !== 'ZAMIJENJEN');
    if (prev.some(d => d.status !== 'NACRT') && !reason) throw new AppError(400, 'Postoji finalizovana verzija; nova verzija zahtijeva razlog izmjene');
    for (const d of prev) await db.update('documents', d.id, { status: 'ZAMIJENJEN' });
    const revision = ((await db.get('SELECT MAX(revision) m FROM documents WHERE case_id = ? AND code = ?', caseId, code)).m || 0) + 1;
    const buf = render(await storage.readRel(db, t.stored_path), data);
    const rel = `documents/${ctx.case.case_no}/${code}_r${revision}.docx`;
    await storage.writeRel(db, rel, buf);
    const row = { id: uuid(), case_id: caseId, template_id: t.id, code, title: t.name, revision, status: 'NACRT', stored_path: rel,
      sha256: sha256(buf), data_json: JSON.stringify(data), reason: reason || null, created_by: user.id, created_at: now() };
    await db.insert('documents', row);
    await audit(db, user, 'DOKUMENT_GENERISAN', 'documents', row.id, undefined, { code, revision, template: `${t.code} v${t.version}` }, reason);
    return row;
  });
}

async function finalize(db, user, docId) {
  const d = await db.get('SELECT * FROM documents WHERE id = ?', docId);
  if (!d) throw new AppError(404, 'Dokument ne postoji');
  if (d.status !== 'NACRT') throw new AppError(400, 'Finalizovati se može samo nacrt');
  if (storage.sha256(await storage.readRel(db, d.stored_path)) !== d.sha256) throw new AppError(409, 'Datoteka nacrta je izmijenjena van aplikacije – generišite ponovo');
  await db.update('documents', docId, { status: 'FINALIZOVAN', finalized_by: user.id, finalized_at: now() });
  await audit(db, user, 'DOKUMENT_FINALIZOVAN', 'documents', docId, { status: 'NACRT' }, { status: 'FINALIZOVAN', sha256: d.sha256 });
}

async function attachSigned(db, user, docId, attachmentId) {
  const d = await db.get('SELECT * FROM documents WHERE id = ?', docId);
  if (!d) throw new AppError(404, 'Dokument ne postoji');
  if (d.status !== 'FINALIZOVAN') throw new AppError(400, 'Potpisani sken se prilaže na finalizovani dokument');
  await db.update('documents', docId, { status: 'POTPISAN', signed_attachment_id: attachmentId });
  await audit(db, user, 'DOKUMENT_POTPISAN', 'documents', docId, undefined, { attachmentId });
}

async function pdfOf(db, docId) {
  const d = await db.get('SELECT * FROM documents WHERE id = ?', docId);
  if (!d) throw new AppError(404, 'Dokument ne postoji');
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kjn-pdf-'));
  try {
    const docx = path.join(tmp, 'dokument.docx');
    fs.writeFileSync(docx, await storage.readRel(db, d.stored_path));
    const pdf = toPdf(docx);
    if (!pdf) throw new AppError(501, 'PDF izvoz nije dostupan na ovom serveru (potreban je LibreOffice). Preuzmite DOCX i odštampajte ga u PDF.');
    return fs.readFileSync(pdf);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

// ---- Kontrola konzistentnosti stvarnog predloška/dokumenta (npr. TD, nacrt ugovora) u odnosu na predmet ----
const STOP = new Set(['nabavka', 'nabavke', 'usluge', 'usluga', 'radovi', 'radova', 'robe', 'potrebe', 'materijal', 'materijala', 'opreme', 'oprema', 'održavanje', 'odrzavanje', 'sredstva', 'sredstava', 'ostalo', 'ostale', 'ostali']);
const words = s => String(s || '').toLowerCase().match(/[a-zčćžšđ]{5,}/g) || [];

async function checkConsistency(db, caseId, buf) {
  const ctx = await caseContext(db, caseId);
  const text = docxText(buf);
  const lower = text.toLowerCase();
  const issues = [];
  const year = ctx.case.year;
  // Godine i datumi
  const dates = [...text.matchAll(/\b(\d{1,2})\.\s?(\d{1,2})\.\s?(20\d{2})\b/g)].map(m => ({ s: m[0], y: +m[3] }));
  const years = new Map();
  for (const d of dates) years.set(d.y, [...(years.get(d.y) || []), d.s]);
  for (const [y, list] of years) if (y !== year && y !== year - 1)
    issues.push({ type: 'DATUM', severity: 'greška', text: `Datumi iz ${y}. godine (${[...new Set(list)].join(', ')}), a predmet je za ${year}.` });
  if (years.size > 1) issues.push({ type: 'DATUM', severity: 'upozorenje', text: `Dokument sadrži datume iz više godina: ${[...years.keys()].join(', ')}. Provjerite zaglavlje, naslovnu stranu i anekse.` });
  // Brojevi predmeta (JN-YYYY-NNN ili slični interni brojevi)
  const caseNos = [...new Set([...text.matchAll(/\bJN-\d{4}-\d{3}\b/g)].map(m => m[0]))];
  for (const n of caseNos) if (n !== ctx.case.case_no) issues.push({ type: 'BROJ', severity: 'greška', text: `Dokument spominje broj predmeta ${n}, a ovaj predmet je ${ctx.case.case_no}.` });
  const protoNos = [...new Set([...text.matchAll(/\b(?:broj|br\.)\s*:?\s*([0-9]{1,5}[-/][0-9A-Za-z/-]{1,15})/gi)].map(m => m[1]))];
  if (protoNos.length > 1) issues.push({ type: 'BROJ', severity: 'upozorenje', text: `Više različitih brojeva akata: ${protoNos.join(', ')}. Provjerite da li aneksi nose raniji broj.` });
  // Naziv predmeta
  const own = new Set(words(ctx.case.title).concat(words(ctx.item.name)).filter(w => !STOP.has(w)));
  const ownHits = [...own].filter(w => lower.includes(w));
  if (own.size && !ownHits.length) issues.push({ type: 'NAZIV', severity: 'greška', text: `Dokument ne spominje ključne riječi naziva predmeta („${ctx.case.title}“).` });
  // Predmeti iz drugih stavki plana (npr. „mini bager“ u ugovoru za vozilo)
  const others = await db.all('SELECT category, rbr, name FROM plan_items WHERE plan_id = ? AND id <> ?', ctx.item.plan_id, ctx.item.id);
  for (const o of others) {
    const distinct = words(o.name).filter(w => !STOP.has(w) && !own.has(w));
    const hit = distinct.filter(w => new RegExp(`\\b${w}`, 'i').test(lower));
    if (hit.length && hit.length >= Math.min(2, distinct.length))
      issues.push({ type: 'NAZIV', severity: 'upozorenje', text: `Dokument spominje „${hit.join(' ')}“ – podsjeća na drugu stavku plana (${CAT_LABEL[o.category]} ${o.rbr}: ${o.name}).` });
  }
  // Iznosi veći od procijenjene vrijednosti
  const amounts = [...text.matchAll(/\b(\d{1,3}(?:\.\d{3})+|\d{4,})(?:,(\d{2}))?\s*KM\b/g)].map(m => Math.round(parseFloat(m[1].replace(/\./g, '') + '.' + (m[2] || '0')) * 100));
  const over = amounts.filter(a => a > ctx.case.estimated_value * 1.17 + 1);
  if (over.length) issues.push({ type: 'IZNOS', severity: 'upozorenje', text: `Iznosi veći od procijenjene vrijednosti sa PDV-om: ${[...new Set(over)].map(fmtKM).join(', ')}.` });
  // Neprazni tagovi / nepopunjena mjesta
  const blanks = (text.match(/_{5,}|\[\s*\]|\{[a-z_]+\}|XX+/g) || []).length;
  if (blanks) issues.push({ type: 'PRAZNO', severity: 'upozorenje', text: `Nepopunjena mjesta u dokumentu: ${blanks}.` });
  // Marke bez „ili ekvivalent“
  if (/\b(tip|marka|proizvođač|proizvodjac)\b/i.test(text) && !/ekvivalent/i.test(text))
    issues.push({ type: 'DISKRIMINACIJA', severity: 'upozorenje', text: 'Spominje se marka/tip/proizvođač bez izraza „ili ekvivalent“.' });
  return { issues, stats: { dates: dates.length, years: [...years.keys()], chars: text.length } };
}

async function importTemplate(db, user, { code, name, version, valid_from, source, approved_by, buffer, filename, required_fields }) {
  if (!code || !name || !version || !valid_from) throw new AppError(400, 'Kod, naziv, verzija i datum važenja su obavezni');
  const tags = templateTags(buffer);
  const required = required_fields?.length ? required_fields : tags.filter(t => !['naziv_organa', 'adresa_organa', 'datum', 'broj_protokola'].includes(t));
  const rel = `templates/${code}_v${version}_${storage.safeName(filename)}`;
  await storage.writeRel(db, rel, buffer);
  const row = { id: uuid(), code, name, procedure_type: 'DIREKTNI', subject_type: null, version, valid_from, approved_by: approved_by || null,
    source: source || 'Službeni obrazac', provisional: approved_by ? 0 : 1, required_fields: JSON.stringify(required),
    stored_path: rel, sha256: sha256(buffer), active: 1, created_at: now() };
  await db.insert('templates', row);
  await audit(db, user, 'PREDLOZAK_UVEZEN', 'templates', row.id, undefined, { code, version, valid_from, tags });
  return { ...row, tags };
}

module.exports = { buildData, generate, finalize, attachSigned, pdfOf, checkConsistency, importTemplate, missingFields };
