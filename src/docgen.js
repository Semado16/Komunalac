'use strict';
// DOCX: izrada osnovnih (privremenih) predložaka i popunjavanje predložaka kontrolisanim poljima.
// Službeni obrasci se mogu uvesti kao DOCX sa istim poljima u vitičastim zagradama: {predmet_naziv},
// ponavljajući redovi: {#ponude} ... {/ponude}.
const PizZip = require('pizzip');
const Docxtemplater = require('docxtemplater');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const run = (t, { bold, size } = {}) =>
  `<w:r><w:rPr>${bold ? '<w:b/>' : ''}${size ? `<w:sz w:val="${size}"/>` : ''}</w:rPr><w:t xml:space="preserve">${esc(t)}</w:t></w:r>`;
const para = (t, o = {}) =>
  `<w:p><w:pPr>${o.align ? `<w:jc w:val="${o.align}"/>` : ''}<w:spacing w:after="${o.after ?? 120}"/></w:pPr>${
    (Array.isArray(t) ? t : [t]).map(x => typeof x === 'string' ? run(x, o) : run(x.t, { ...o, ...x })).join('')}</w:p>`;
const cell = (t, bold) => `<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr>${para(t, { bold, after: 0 })}</w:tc>`;
function table(headers, loopName, cells) {
  const border = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(b => `<w:${b} w:val="single" w:sz="4" w:color="808080"/>`).join('');
  const rowCells = cells.map((c, i) => cell((i === 0 ? `{#${loopName}}` : '') + c + (i === cells.length - 1 ? `{/${loopName}}` : '')));
  return `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>${border}</w:tblBorders></w:tblPr>
    <w:tr>${headers.map(h => cell(h, true)).join('')}</w:tr><w:tr>${rowCells.join('')}</w:tr></w:tbl>${para('')}`;
}

function buildDocx(bodyXml) {
  const zip = new PizZip();
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`);
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`);
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${bodyXml}
<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1418" w:header="709" w:footer="709" w:gutter="0"/></w:sectPr></w:body></w:document>`);
  return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
}

const header = () => [
  para('{naziv_organa}', { bold: true, after: 0 }),
  para('{adresa_organa}', { after: 0 }),
  para('Broj protokola: {broj_protokola}', { after: 0 }),
  para('Datum: {datum}', { after: 240 }),
].join('');
const draftNote = para('PRIVREMENI PREDLOŽAK – zamijeniti službenim obrascem iz Pravilnika prije produkcijske upotrebe.', { size: 16 });

// Osnovni predlošci: kod, naziv, obavezna polja, tijelo.
const BASE_TEMPLATES = [
  {
    code: 'OBRAZAC_4', name: 'Obrazac 4 – Službena zabilješka o prethodnoj provjeri tržišta', procedure_type: 'DIREKTNI',
    required: ['predmet_naziv', 'predmet_id', 'plan_oznaka', 'specifikacija', 'procijenjena_vrijednost', 'trziste', 'sluzbenik'],
    body: () => header() + [
      para('SLUŽBENA ZABILJEŠKA O PRETHODNOJ PROVJERI TRŽIŠTA', { bold: true, align: 'center', size: 26 }),
      para('(član 7. i član 21. Pravilnika o javnim nabavkama)', { align: 'center' }),
      para([{ t: 'Predmet nabavke: ', bold: true }, '{predmet_naziv}']),
      para([{ t: 'Evidencijski broj predmeta: ', bold: true }, '{predmet_id}']),
      para([{ t: 'Stavka plana nabavki: ', bold: true }, '{plan_oznaka} ({godina}), CPV: {cpv}']),
      para([{ t: 'Procijenjena vrijednost bez PDV-a: ', bold: true }, '{procijenjena_vrijednost}']),
      para([{ t: 'Specifikacija: ', bold: true }, '{specifikacija}']),
      para('Provjera tržišta izvršena je putem sljedećih izvora:', { bold: true }),
      table(['Dobavljač / izvor', 'Vrsta izvora', 'Datum', 'Cijena bez PDV-a', 'Dokaz'], 'trziste',
        ['{dobavljac}', '{izvor}', '{datum}', '{cijena}', '{dokaz}']),
      para('Zabilješku sačinio: {sluzbenik}'),
      para('Potpis: ______________________'),
      draftNote,
    ].join(''),
  },
  {
    code: 'OBRAZAC_5', name: 'Obrazac 5 – Poziv za dostavu prijedloga cijene / ponude', procedure_type: 'DIREKTNI',
    required: ['predmet_naziv', 'predmet_id', 'specifikacija', 'rok_ponude', 'kontakt', 'primalac'],
    body: () => header() + [
      para('Za: {primalac}', { bold: true }),
      para('POZIV ZA DOSTAVU PRIJEDLOGA CIJENE / PONUDE – DIREKTNI SPORAZUM', { bold: true, align: 'center', size: 26 }),
      para('(član 13. Pravilnika o javnim nabavkama)', { align: 'center' }),
      para([{ t: 'Predmet nabavke: ', bold: true }, '{predmet_naziv}']),
      para([{ t: 'Evidencijski broj predmeta: ', bold: true }, '{predmet_id}']),
      para([{ t: 'Opis / specifikacija: ', bold: true }, '{specifikacija}']),
      para([{ t: 'Rok za dostavu prijedloga cijene / ponude: ', bold: true }, '{rok_ponude}']),
      para([{ t: 'Način dostave: ', bold: true }, '{nacin_dostave}']),
      para([{ t: 'Kontakt osoba: ', bold: true }, '{kontakt}']),
      para('Prijedlog cijene se dostavlja na obrascu cijene u prilogu, bez PDV-a i sa PDV-om. Svi pozvani dobavljači dobijaju iste uslove.'),
      para('Prilog: Obrazac za cijenu'),
      para('Ovlašteno lice: ______________________'),
      draftNote,
    ].join(''),
  },
  {
    code: 'ZABILJESKA_PONUDE', name: 'Zabilješka o pristiglim prijedlozima cijene / ponudama (čl. 13(6))', procedure_type: 'DIREKTNI',
    required: ['predmet_naziv', 'predmet_id', 'ponude', 'sluzbenik'],
    body: () => header() + [
      para('ZABILJEŠKA O PRISTIGLIM PRIJEDLOZIMA CIJENE / PONUDAMA', { bold: true, align: 'center', size: 26 }),
      para('(član 13. stav 6. Pravilnika o javnim nabavkama)', { align: 'center' }),
      para([{ t: 'Predmet nabavke: ', bold: true }, '{predmet_naziv} ({predmet_id})']),
      para([{ t: 'Poziv poslan: ', bold: true }, '{poziv_poslan}; rok za prijem: {rok_ponude}']),
      table(['Ponuđač', 'Primljeno', 'Blagovremena', 'Bez PDV-a', 'PDV', 'Sa PDV-om', 'Odgovara pozivu', 'Obrazloženje'], 'ponude',
        ['{dobavljac}', '{primljeno}', '{blagovremena}', '{neto}', '{pdv}', '{bruto}', '{prihvatljiva}', '{ocjena}']),
      para([{ t: 'Prijedlog: ', bold: true }, '{prijedlog}']),
      para([{ t: 'Obrazloženje vrijednosti za novac: ', bold: true }, '{obrazlozenje_vzn}']),
      para('Zabilješku sačinio: {sluzbenik}'),
      para('Prihvata / ovlašteno lice: ______________________'),
      draftNote,
    ].join(''),
  },
  {
    code: 'OBRAZAC_3', name: 'Obrazac 3 – Evidencija zaključenog direktnog sporazuma', procedure_type: 'DIREKTNI',
    required: ['predmet_naziv', 'predmet_id', 'izabrani_ponudjac', 'ugovor_vrsta', 'ugovor_broj', 'ugovor_datum', 'ugovor_neto', 'ugovor_bruto'],
    body: () => header() + [
      para('EVIDENCIJA ZAKLJUČENOG DIREKTNOG SPORAZUMA', { bold: true, align: 'center', size: 26 }),
      para('(Obrazac 3 Pravilnika – naziv i sadržaj uskladiti sa službenim obrascem)', { align: 'center' }),
      para([{ t: 'Predmet nabavke: ', bold: true }, '{predmet_naziv} ({predmet_id})']),
      para([{ t: 'Stavka plana: ', bold: true }, '{plan_oznaka}, CPV: {cpv}']),
      para([{ t: 'Dobavljač: ', bold: true }, '{izabrani_ponudjac}']),
      para([{ t: 'Vrsta i broj: ', bold: true }, '{ugovor_vrsta} br. {ugovor_broj} od {ugovor_datum}']),
      para([{ t: 'Vrijednost: ', bold: true }, '{ugovor_neto} bez PDV-a / {ugovor_bruto} sa PDV-om']),
      para('Sačinio: {sluzbenik}'),
      draftNote,
    ].join(''),
  },
];

function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

// Lista tagova koje predložak koristi (za kontrolu obaveznih polja kod uvezenih predložaka)
function templateTags(buf) {
  const zip = new PizZip(buf);
  const xml = zip.file('word/document.xml').asText().replace(/<[^>]+>/g, '');
  return [...new Set([...xml.matchAll(/\{[#/^]?([a-z_0-9]+)\}/gi)].map(m => m[1]))];
}

function render(templateBuf, data) {
  const zip = new PizZip(templateBuf);
  const doc = new Docxtemplater(zip, { paragraphLoop: true, linebreaks: true, nullGetter: () => '' });
  doc.render(data);
  return doc.getZip().generate({ type: 'nodebuffer', compression: 'DEFLATE' });
}

// Tekst iz DOCX-a (za provjeru konzistentnosti)
function docxText(buf) {
  const zip = new PizZip(buf);
  const parts = Object.keys(zip.files).filter(n => /^word\/(document|header\d*|footer\d*)\.xml$/.test(n));
  return parts.map(n => zip.file(n).asText()
    .replace(/<w:tab\/>/g, '\t').replace(/<\/w:p>/g, '\n').replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')).join('\n');
}

// PDF preko LibreOffice-a, ako je instaliran
function findSoffice() {
  const cands = [process.env.SOFFICE_PATH, 'C:/Program Files/LibreOffice/program/soffice.exe',
    'C:/Program Files (x86)/LibreOffice/program/soffice.exe', '/usr/bin/soffice', '/Applications/LibreOffice.app/Contents/MacOS/soffice'];
  return cands.find(c => c && fs.existsSync(c)) || null;
}
function toPdf(docxPath) {
  const soffice = findSoffice();
  if (!soffice) return null;
  const outDir = path.dirname(docxPath);
  execFileSync(soffice, ['--headless', '--convert-to', 'pdf', '--outdir', outDir, docxPath], { timeout: 60000 });
  const pdf = docxPath.replace(/\.docx$/i, '.pdf');
  return fs.existsSync(pdf) ? pdf : null;
}

module.exports = { BASE_TEMPLATES, buildDocx, render, sha256, templateTags, docxText, toPdf, findSoffice };
