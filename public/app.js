'use strict';
/* Komunalac JN PRO – web sučelje (bez vanjskih biblioteka) */

// ---------------- Pomoćne funkcije ----------------
const $app = document.getElementById('app');
const S = { me: null, roles: {}, year: +(localStorage.getItem('kjn_year') || new Date().getFullYear() + 1), org: {} };

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}
const km = f => (f == null ? '—' : (f / 100).toLocaleString('bs-BA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const kmT = f => (f == null ? '—' : km(f) + ' KM');
function toFen(v) {
  if (v == null || String(v).trim() === '') return null;
  let s = String(v).trim().replace(/\s|KM/gi, '');
  const c = s.lastIndexOf(','), d = s.lastIndexOf('.');
  if (c > d) s = s.replace(/\./g, '').replace(',', '.');
  else if (d > c && c >= 0) s = s.replace(/,/g, '');
  else if (d >= 0 && c < 0 && /^-?\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  const n = Number(s);
  if (!Number.isFinite(n)) throw new Error(`Neispravan iznos: ${v}`);
  return Math.round(n * 100);
}
const dt = d => (d ? d.slice(0, 10).split('-').reverse().join('.') + '.' : '');
const dtt = d => (d ? `${dt(d)} ${d.slice(11, 16)}` : '');
const today = () => new Date().toISOString().slice(0, 10);
const has = (...r) => S.me && r.some(x => S.me.roles.includes(x));
const CAT = { ROBE: 'Robe', USLUGE: 'Usluge', RADOVI: 'Radovi' };
const PROC = { DIREKTNI: 'Direktni sporazum', KONKURENTSKI: 'Konkurentski zahtjev', OTVORENI: 'Otvoreni postupak', PREGOVARACKI: 'Pregovarački', ANEKS_II: 'Aneks II', IZUZECE: 'Izuzeće', OSTALO: 'Ostalo' };
const ITEM_STATUS = { PLANIRANO: ['Planirano', 'grey'], U_TOKU: ['U toku', ''], UGOVORENO: ['Ugovoreno', 'ok'], REALIZOVANO: ['Realizovano', 'ok'], STORNIRANO: ['Stornirano', 'err'] };
const CASE_STATUS = { U_TOKU: ['U toku', ''], BEZ_PONUDA: ['Bez ponuda', 'warn'], DODIJELJEN: ['Dodijeljen', 'ok'], ZAKLJUCEN: ['Zaključen', 'ok'], PONISTEN: ['Poništen', 'err'] };
const DOC_STATUS = { NACRT: ['Nacrt', 'warn'], FINALIZOVAN: ['Finalizovan', ''], POTPISAN: ['Potpisan', 'ok'], ZAMIJENJEN: ['Zamijenjen', 'grey'] };
const badge = (map, k) => { const [t, c] = map[k] || [k, 'grey']; return h('span', { class: `badge ${c}` }, t); };

function toast(msg, type = '', details) {
  const t = h('div', { class: `toast ${type}` }, h('div', {}, msg), details?.length ? h('ul', {}, details.map(d => h('li', {}, d))) : null);
  document.getElementById('toasts').append(t);
  setTimeout(() => t.remove(), details?.length ? 12000 : 5000);
}
class ApiError extends Error { constructor(m, d, s) { super(m); this.details = d; this.status = s; } }
async function api(method, url, body) {
  const opt = { method, headers: { 'X-Requested-With': 'kjn' } };
  if (body instanceof FormData) opt.body = body;
  else if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  const r = await fetch(url, opt);
  const ct = r.headers.get('content-type') || '';
  const data = ct.includes('json') ? await r.json() : null;
  if (r.status === 401 && url !== '/api/login' && url !== '/api/me') { S.me = null; render(); throw new ApiError('Sesija je istekla – prijavite se ponovo'); }
  if (!r.ok) throw new ApiError(data?.error || `Greška ${r.status}`, data?.details, r.status);
  return data;
}
const get = u => api('GET', u), post = (u, b) => api('POST', u, b ?? {}), patch = (u, b) => api('PATCH', u, b);
async function act(fn, okMsg) {
  try { const r = await fn(); if (okMsg) toast(okMsg, 'ok'); return r; }
  catch (e) { toast(e.message, 'err', e.details); throw e; }
}
async function uploadFile(file, fields = {}) {
  const fd = new FormData(); fd.append('file', file);
  for (const [k, v] of Object.entries(fields)) if (v != null) fd.append(k, v);
  return api('POST', '/api/attachments', fd);
}
function download(url, opts) {
  fetch(url, opts).then(async r => {
    if (!r.ok) { const j = await r.json().catch(() => ({})); return toast(j.error || 'Preuzimanje nije uspjelo', 'err'); }
    const cd = r.headers.get('content-disposition') || '';
    const name = decodeURIComponent((/filename\*?=(?:UTF-8'')?"?([^";]+)/i.exec(cd) || [])[1] || 'datoteka');
    const a = h('a', { href: URL.createObjectURL(await r.blob()), download: name }); a.click();
  });
}

// ---------------- Modal forme ----------------
// field: {name,label,type,options,required,value,help,placeholder}
function modal(title, content, { wide } = {}) {
  const bg = h('div', { class: 'modal-bg' });
  const box = h('div', { class: `modal ${wide ? 'wide' : ''}` }, h('h2', {}, title), content);
  bg.append(box);
  bg.addEventListener('mousedown', e => { if (e.target === bg) bg.remove(); });
  document.body.append(bg);
  return { close: () => bg.remove(), box };
}
function fieldEl(f) {
  let input;
  const v = f.value ?? '';
  if (f.type === 'select') input = h('select', { name: f.name }, (f.empty !== false ? [h('option', { value: '' }, f.empty || '— izaberite —')] : []),
    f.options.map(o => h('option', { value: o.value ?? o, selected: String(o.value ?? o) === String(v) }, o.label ?? o)));
  else if (f.type === 'textarea') input = h('textarea', { name: f.name, placeholder: f.placeholder }, v);
  else if (f.type === 'checkbox') input = h('input', { type: 'checkbox', name: f.name, checked: !!f.value });
  else if (f.type === 'file') input = h('input', { type: 'file', name: f.name, accept: f.accept });
  else if (f.type === 'multi') input = h('div', {}, f.options.map(o => h('label', { style: 'display:block' }, h('input', { type: 'checkbox', name: f.name, value: o.value, checked: (f.value || []).includes(o.value) }), ' ', o.label)));
  else input = h('input', { name: f.name, type: f.type === 'km' ? 'text' : (f.type || 'text'), value: f.type === 'km' && f.value != null ? km(f.value) : v,
    placeholder: f.placeholder || (f.type === 'km' ? '0,00' : ''), inputmode: f.type === 'km' ? 'decimal' : null, autocomplete: f.autocomplete });
  if (f.type === 'checkbox') return h('label', { class: 'field' }, input, ' ', f.label, f.help ? h('div', { class: 'help' }, f.help) : null);
  return h('label', { class: 'field' }, h('span', {}, f.label, f.required ? h('span', { class: 'req' }, ' *') : null), input, f.help ? h('div', { class: 'help' }, f.help) : null);
}
function form(title, fields, onSubmit, { submit = 'Sačuvaj', intro, wide } = {}) {
  const f = h('form', {}, intro ? h('div', { class: 'alert info' }, intro) : null, fields.map(fieldEl),
    h('div', { class: 'foot' }, h('button', { type: 'button', onclick: () => m.close() }, 'Odustani'), h('button', { class: 'primary', type: 'submit' }, submit)));
  const m = modal(title, f, { wide });
  f.addEventListener('submit', async e => {
    e.preventDefault();
    const btn = f.querySelector('button[type=submit]'); btn.disabled = true;
    try {
      const vals = {};
      for (const fd of fields) {
        if (fd.type === 'multi') { vals[fd.name] = [...f.querySelectorAll(`input[name="${fd.name}"]:checked`)].map(x => x.value); continue; }
        const el = f.elements[fd.name];
        if (fd.type === 'checkbox') vals[fd.name] = el.checked;
        else if (fd.type === 'file') {
          const file = el.files[0];
          if (!file && fd.required) throw new ApiError(`Priložite: ${fd.label}`);
          vals[fd.name] = file ? (fd.raw ? file : (await uploadFile(file, fd.uploadFields)).id) : null;
        } else if (fd.type === 'km') vals[fd.name] = toFen(el.value);
        else vals[fd.name] = el.value.trim() === '' ? null : el.value.trim();
        if (fd.required && (vals[fd.name] == null || vals[fd.name] === '')) throw new ApiError(`Polje „${fd.label}“ je obavezno`);
      }
      await onSubmit(vals);
      m.close();
    } catch (err) { toast(err.message, 'err', err.details); }
    finally { btn.disabled = false; }
  });
  return m;
}
const confirmBox = (title, text, onYes, label = 'Potvrdi') => {
  const m = modal(title, h('div', {}, h('p', {}, text), h('div', { class: 'foot' }, h('button', { onclick: () => m.close() }, 'Odustani'),
    h('button', { class: 'primary', onclick: async () => { try { await onYes(); m.close(); } catch (e) { toast(e.message, 'err', e.details); } } }, label))));
};

// ---------------- Tabela ----------------
function table(cols, rows, { onRow, foot, empty = 'Nema podataka' } = {}) {
  if (!rows.length) return h('div', { class: 'empty' }, empty);
  return h('div', { class: 'table-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, cols.map(c => h('th', { class: c.num ? 'num' : '' }, c.label)))),
    h('tbody', {}, rows.map(r => h('tr', { class: onRow ? 'click' : '', onclick: onRow ? () => onRow(r) : null },
      cols.map(c => h('td', { class: c.num ? 'num' : '' }, c.render ? c.render(r) : (r[c.key] ?? '')))))),
    foot ? h('tfoot', {}, h('tr', {}, foot.map(x => h('td', { class: typeof x === 'object' && x?.num ? 'num' : '' }, typeof x === 'object' && x ? x.v : x)))) : null));
}

// ---------------- Raspored ----------------
const NAV = [
  ['#/', '⌂', 'Početna'], ['#/plan', '☰', 'Plan nabavki'], ['#/predmeti', '▶', 'Predmeti'],
  ['sep', 'Evidencije'], ['#/finansije', '€', 'Finansije i konta'], ['#/istovrsnost', '≡', 'Istovrsnost'], ['#/dobavljaci', '⚑', 'Dobavljači'],
  ['#/protokol', '✉', 'Protokol'], ['#/rokovi', '⏱', 'Rokovi i pravila'], ['#/predlosci', '▤', 'Predlošci'],
  ['sep', 'Kontrola'], ['#/revizija', '⚲', 'Revizijski trag'], ['#/admin', '⚙', 'Administracija'], ['#/pomoc', '?', 'Pomoć'],
];
function layout(content) {
  const route = location.hash.split('/')[1] || '';
  const yearSel = h('select', { style: 'width:auto', onchange: e => { S.year = +e.target.value; localStorage.setItem('kjn_year', S.year); render(); } },
    [2025, 2026, 2027, 2028, 2029].map(y => h('option', { value: y, selected: y === S.year }, `Godina ${y}`)));
  return h('div', { class: 'layout' },
    h('aside', { class: 'sidebar' },
      h('div', { class: 'brand' }, h('div', { class: 'brand-logo' }, 'JN'), h('div', {}, h('div', { class: 'brand-name' }, 'Komunalac JN PRO'), h('div', { class: 'brand-sub' }, S.org.naziv_organa || ''))),
      h('nav', { class: 'nav' }, NAV.map(n => n[0] === 'sep' ? h('div', { class: 'nav-sep' }, n[1]) :
        h('a', { href: n[0], class: (n[0].split('/')[1] || '') === route ? 'active' : '' }, h('span', { class: 'ico' }, n[1]), n[2])))),
    h('div', { class: 'main' },
      h('div', { class: 'topbar' }, yearSel, h('div', { class: 'spacer' }),
        h('span', { class: 'muted' }, S.me.full_name), h('span', { class: 'badge' }, S.me.roles.join(', ')),
        h('button', { class: 'small', onclick: () => changePassword() }, 'Lozinka'),
        h('button', { class: 'small', onclick: async () => { await post('/api/logout'); S.me = null; render(); } }, 'Odjava')),
      h('div', { class: 'content' }, content)));
}
function pageHead(title, sub, ...actions) {
  return h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, title), sub ? h('div', { class: 'muted' }, sub) : null), h('div', { class: 'spacer' }), h('div', { class: 'actions' }, actions));
}
function changePassword() {
  form('Promjena lozinke', [{ name: 'old', label: 'Stara lozinka', type: 'password', required: true }, { name: 'password', label: 'Nova lozinka (min. 10 znakova)', type: 'password', required: true }],
    v => act(() => post('/api/me/password', v), 'Lozinka promijenjena'));
}

// ---------------- Prijava ----------------
async function loginView() {
  let needsSetup, tokenRequired;
  try { ({ needsSetup, tokenRequired } = await get('/api/setup')); }
  catch (e) {
    $app.replaceChildren(h('div', { class: 'login-wrap' }, h('div', { class: 'card login' },
      h('div', { class: 'brand' }, h('div', { class: 'brand-logo' }, 'JN'), h('div', { class: 'brand-name' }, 'Komunalac JN PRO')),
      h('div', { class: 'alert err' }, 'Server aplikacije nije dostupan (', e.message, ').'),
      h('p', { class: 'muted' }, 'Na Vercelu provjerite da je dodana baza (Storage → Neon, varijabla DATABASE_URL) i da je projekat ponovo objavljen. Lokalno pokrenite „npm start“.'))));
    return;
  }
  const err = h('div');
  const f = h('form', { class: 'card login' },
    h('div', { class: 'brand' }, h('div', { class: 'brand-logo' }, 'JN'), h('div', {}, h('div', { class: 'brand-name' }, 'Komunalac JN PRO'), h('div', { class: 'brand-sub' }, 'Javne nabavke – interna aplikacija'))),
    needsSetup ? h('div', { class: 'alert info' }, 'Prvo pokretanje: kreirajte prvi korisnički nalog (administrator i službenik za nabavke). Ostale korisnike dodajete kasnije.') : null,
    needsSetup && tokenRequired ? fieldEl({ name: 'setup_token', label: 'Kod za postavljanje (KJN_SETUP_TOKEN iz Vercel postavki)', type: 'password', required: true }) : null,
    needsSetup ? fieldEl({ name: 'full_name', label: 'Ime i prezime', required: true }) : null,
    fieldEl({ name: 'username', label: 'Korisničko ime', required: true, autocomplete: 'username' }),
    fieldEl({ name: 'password', label: needsSetup ? 'Lozinka (najmanje 10 znakova)' : 'Lozinka', type: 'password', required: true, autocomplete: needsSetup ? 'new-password' : 'current-password' }),
    err, h('button', { class: 'primary', type: 'submit', style: 'width:100%;justify-content:center' }, needsSetup ? 'Kreiraj nalog' : 'Prijava'));
  f.addEventListener('submit', async e => {
    e.preventDefault();
    const v = { username: f.elements.username.value.trim(), password: f.elements.password.value, full_name: f.elements.full_name?.value.trim(), setup_token: f.elements.setup_token?.value };
    try {
      if (needsSetup) await post('/api/setup', v);
      await post('/api/login', v);
      render();
    } catch (x) { err.replaceChildren(h('div', { class: 'alert err' }, x.message)); }
  });
  $app.replaceChildren(h('div', { class: 'login-wrap' }, f));
}

// ---------------- Početna ----------------
async function dashboardView() {
  const d = await get(`/api/dashboard?year=${S.year}`);
  const tot = d.categories.reduce((a, c) => ({ n: a.n + c.n, planned: a.planned + (c.planned || 0), contracted: a.contracted + (c.contracted || 0), realized: a.realized + (c.realized || 0), reserved: a.reserved + (c.reserved || 0) }), { n: 0, planned: 0, contracted: 0, realized: 0, reserved: 0 });
  const warnings = [];
  if (d.unapprovedRules) warnings.push(h('span', {}, `${d.unapprovedRules} pravila (pragovi/rokovi) nije potvrdila odgovorna osoba. `, h('a', { href: '#/rokovi' }, 'Pregled pravila')));
  if (d.provisionalTemplates) warnings.push(h('span', {}, `${d.provisionalTemplates} predložaka je privremeno – uvezite službene obrasce iz Pravilnika. `, h('a', { href: '#/predlosci' }, 'Predlošci')));
  if (d.unconfirmedAccounts) warnings.push(h('span', {}, `${d.unconfirmedAccounts} konta nije potvrdilo računovodstvo. `, h('a', { href: '#/finansije' }, 'Finansije')));
  const dlTable = rows => table([
    { label: 'Rok', render: r => h('b', {}, dt(r.due_date)) }, { label: 'Predmet', render: r => r.case_no ? h('a', { href: `#/predmet/${r.case_id}` }, r.case_no) : '—' }, { label: 'Opis', key: 'title' }], rows, { empty: 'Nema' });
  return [
    pageHead(`Pregled ${S.year}`, d.plan ? `${d.plan.name} · status: ${d.plan.status}` : 'Plan za ovu godinu još nije kreiran',
      d.plan ? h('a', { class: 'btn', href: '#/plan' }, 'Otvori plan') : h('a', { class: 'btn primary', href: '#/plan' }, 'Kreiraj plan')),
    h('div', { class: 'alert info small' }, 'Aplikacija ne zamjenjuje portal e-Nabavke niti stručnu i pravnu kontrolu. Pravila su predložena i moraju biti potvrđena prije produkcijske upotrebe.'),
    warnings.length ? h('div', { class: 'alert warn' }, h('b', {}, 'Potrebno prije produkcije:'), h('ul', {}, warnings.map(w => h('li', {}, w)))) : null,
    h('div', { class: 'grid g4', style: 'margin-bottom:16px' },
      stat('Ukupno planirano (bez PDV-a)', kmT(tot.planned), `${tot.n} stavki`, true),
      stat('Rezervisano', kmT(tot.reserved)), stat('Ugovoreno', kmT(tot.contracted)), stat('Realizovano', kmT(tot.realized))),
    h('div', { class: 'grid g2' },
      h('div', { class: 'card' }, h('h2', {}, 'Po kategorijama'), table([
        { label: 'Kategorija', render: r => h('a', { href: `#/plan?category=${r.category}` }, CAT[r.category]) }, { label: 'Stavki', key: 'n', num: true },
        { label: 'Planirano', num: true, render: r => km(r.planned) }, { label: 'Ugovoreno', num: true, render: r => km(r.contracted) },
        { label: 'Iskorištenost', render: r => h('div', { class: 'bar', title: r.planned ? Math.round(100 * r.contracted / r.planned) + '%' : '' }, h('div', { style: `width:${r.planned ? Math.min(100, 100 * r.contracted / r.planned) : 0}%` })) }],
      d.categories, { foot: ['Ukupno', { v: tot.n, num: 1 }, { v: km(tot.planned), num: 1 }, { v: km(tot.contracted), num: 1 }, ''] })),
      h('div', { class: 'card' }, h('h2', {}, 'Po kontima'), table([{ label: 'Konto', render: r => h('a', { href: `#/plan?account=${encodeURIComponent(r.code)}` }, r.code) }, { label: 'Naziv', render: r => r.name || h('span', { class: 'muted' }, 'nije povezan') },
        { label: 'Stavki', key: 'n', num: true }, { label: 'Planirano', num: true, render: r => km(r.planned) }], d.byAccount))),
    h('div', { class: 'grid g3' },
      h('div', { class: 'card' }, h('h2', {}, 'Zakašnjeli rokovi ', d.overdue.length ? h('span', { class: 'badge err' }, d.overdue.length) : null), dlTable(d.overdue)),
      h('div', { class: 'card' }, h('h2', {}, 'Rokovi u narednih 7 dana'), dlTable(d.upcoming)),
      h('div', { class: 'card' }, h('h2', {}, 'Dokumenti za potpis'), table([{ label: 'Predmet', render: r => h('a', { href: `#/predmet/${r.case_id}` }, r.case_no) }, { label: 'Dokument', render: r => `${r.title} (v${r.revision})` }], d.toSign, { empty: 'Nema' }))),
    h('div', { class: 'grid g2' },
      h('div', { class: 'card' }, h('h2', {}, 'Postupci u toku'), table([{ label: 'Broj', key: 'case_no' }, { label: 'Predmet', key: 'title' }, { label: 'Korak', render: r => STEP_TITLES[r.current_step] || '—' },
        { label: 'Status', render: r => badge(CASE_STATUS, r.status) }, { label: 'Vrijednost', num: true, render: r => km(r.estimated_value) }], d.openCases, { onRow: r => go(`#/predmet/${r.id}`), empty: 'Nema otvorenih predmeta' })),
      h('div', { class: 'card' }, h('h2', {}, 'Ugovori pred istekom (30 dana)'), table([{ label: 'Predmet', key: 'case_no' }, { label: 'Dobavljač', key: 'supplier' }, { label: 'Ističe', render: r => dt(r.valid_to) }], d.expiring, { empty: 'Nema' }))),
  ];
}
const stat = (label, value, sub, accent) => h('div', { class: `stat ${accent ? 'accent' : ''}` }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), sub ? h('div', { class: 'small muted' }, sub) : null);

// ---------------- Plan ----------------
let cachedPlans = null;
async function currentPlan() { cachedPlans = await get('/api/plans'); return cachedPlans.find(p => p.year === S.year); }
async function planView(params) {
  const plan = await currentPlan();
  if (!plan) return [pageHead(`Plan nabavki ${S.year}`, 'Plan za ovu godinu nije kreiran'),
    h('div', { class: 'card empty' }, h('p', {}, 'Kreirajte plan, zatim uvezite stavke iz Excel datoteke (npr. Plan_JN za 2027.xlsx).'),
      has('SLUZBENIK') ? h('button', { class: 'primary', onclick: () => act(() => post('/api/plans', { year: S.year }), 'Plan kreiran').then(render) }, `Kreiraj plan za ${S.year}`) : null)];
  const [depts] = await Promise.all([get('/api/departments')]);
  const q = new URLSearchParams(params);
  const items = await get(`/api/plans/${plan.id}/items?${q}`);
  const setQ = (k, v) => { if (v) q.set(k, v); else q.delete(k); go(`#/plan?${q}`); };
  const filt = h('div', { class: 'filters' },
    h('input', { placeholder: 'Pretraga (naziv, CPV, napomena)', value: q.get('q') || '', onchange: e => setQ('q', e.target.value), style: 'min-width:240px' }),
    sel('Kategorija', Object.entries(CAT).map(([v, l]) => ({ value: v, label: l })), q.get('category'), v => setQ('category', v)),
    sel('Postupak', Object.entries(PROC).map(([v, l]) => ({ value: v, label: l })), q.get('procedure'), v => setQ('procedure', v)),
    sel('Status', Object.entries(ITEM_STATUS).map(([v, l]) => ({ value: v, label: l[0] })), q.get('status'), v => setQ('status', v)),
    sel('Služba', depts.map(d => ({ value: d.id, label: d.name })), q.get('department'), v => setQ('department', v)),
    h('input', { placeholder: 'Konto', value: q.get('account') || '', onchange: e => setQ('account', e.target.value), style: 'min-width:100px;width:110px' }),
    h('input', { placeholder: 'CPV', value: q.get('cpv') || '', onchange: e => setQ('cpv', e.target.value), style: 'min-width:100px;width:130px' }),
    [...q.keys()].length ? h('button', { onclick: () => go('#/plan') }, 'Poništi filtere') : null);
  const sum = k => items.reduce((s, i) => s + (i[k] || 0), 0);
  const statusBadge = { NACRT: 'warn', PRIVREMENI: 'warn', USVOJEN: 'ok' }[plan.status];
  return [
    pageHead(plan.name, h('span', {}, h('span', { class: `badge ${statusBadge}` }, plan.status), plan.adopted_basis ? ` · usvojen ${dt(plan.adopted_at)} (${plan.adopted_basis})` : '',
      plan.published_ref ? ` · objavljen ${dt(plan.published_at)}, ref. ${plan.published_ref}` : ''),
    has('SLUZBENIK') ? h('a', { class: 'btn primary', href: '#/uvoz' }, '⇪ Uvoz iz Excela') : null,
    h('a', { class: 'btn', href: '#/verzije' }, 'Verzije i poređenje'),
    has('SLUZBENIK') ? h('button', { onclick: () => newItem(plan, depts) }, '+ Stavka') : null,
    has('SLUZBENIK', 'UPRAVA') ? h('button', { onclick: () => planStatus(plan) }, 'Usvajanje / objava') : null),
    h('div', { class: 'alert info small' }, 'Kalendar plana (čl. 4–6): prijedlozi jedinica do 01.11, finansije upravi do 15.11, uprava Nadzornom odboru do 01.12; objava najkasnije 30 dana od usvajanja finansijskog plana. Izmjena plana nikada ne prepisuje tiho – traži razlog, osnov i čuva staru/novu vrijednost.'),
    h('div', { class: 'card' }, filt, table([
      { label: 'Kat.', render: r => CAT[r.category] }, { label: 'R.br.', key: 'rbr', num: true },
      { label: 'Predmet nabavke', render: r => h('div', {}, r.name, r.group_name ? h('div', { class: 'small muted' }, '≡ ', r.group_name) : null) },
      { label: 'CPV', key: 'cpv' }, { label: 'Postupak', render: r => PROC[r.procedure_type] || '—' },
      { label: 'Konto', render: r => r.acc_code || (r.account_code ? h('span', { class: 'muted', title: 'nije povezan s kontom finansijskog plana' }, r.account_code + ' ?') : '—') },
      { label: 'Planirano', num: true, render: r => km(r.estimated_value) }, { label: 'Ugovoreno', num: true, render: r => km(r.contracted) },
      { label: 'Realizovano', num: true, render: r => km(r.realized) }, { label: 'Slobodno', num: true, render: r => h('b', {}, km(r.free)) },
      { label: 'Status', render: r => badge(ITEM_STATUS, r.status) }], items,
    { onRow: r => go(`#/stavka/${r.id}`), empty: 'Nema stavki. Uvezite plan iz Excela.',
      foot: ['', '', `${items.length} stavki`, '', '', '', { v: km(sum('estimated_value')), num: 1 }, { v: km(sum('contracted')), num: 1 }, { v: km(sum('realized')), num: 1 }, { v: km(sum('free')), num: 1 }, ''] })),
  ];
}
const sel = (label, options, value, onchange) => h('select', { onchange: e => onchange(e.target.value) }, h('option', { value: '' }, `${label}: sve`), options.map(o => h('option', { value: o.value, selected: o.value === value }, o.label)));

function planStatus(plan) {
  form('Usvajanje / objava plana', [
    { name: 'status', label: 'Radnja', type: 'select', required: true, options: [{ value: 'USVOJEN', label: 'Plan usvojen' }, { value: 'PRIVREMENI', label: 'Privremeni plan' }, { value: 'OBJAVLJEN', label: 'Plan objavljen (dokaz)' }] },
    { name: 'date', label: 'Datum', type: 'date', required: true, value: today() },
    { name: 'basis', label: 'Osnov (za usvajanje: odluka Nadzornog odbora br. …)' },
    { name: 'fin_plan_date', label: 'Datum usvajanja finansijskog plana (pokreće rok objave od 30 dana)', type: 'date' },
    { name: 'published_ref', label: 'Referenca objave na portalu / web stranici (za objavu)' },
  ], v => act(() => post(`/api/plans/${plan.id}/status`, v), 'Sačuvano').then(render));
}
function newItem(plan, depts) {
  form('Nova stavka plana', [
    { name: 'category', label: 'Kategorija', type: 'select', required: true, options: Object.entries(CAT).map(([value, label]) => ({ value, label })) },
    { name: 'name', label: 'Naziv', required: true }, { name: 'cpv', label: 'CPV / JRJN kod(ovi)' },
    { name: 'procedure_type', label: 'Vrsta postupka', type: 'select', options: Object.entries(PROC).map(([value, label]) => ({ value, label })) },
    { name: 'estimated_value', label: 'Procijenjena vrijednost bez PDV-a (KM)', type: 'km', required: true },
    { name: 'department_id', label: 'Služba', type: 'select', options: depts.map(d => ({ value: d.id, label: d.name })) },
    { name: 'reason', label: 'Razlog (obavezno ako plan nije nacrt)' }, { name: 'basis', label: 'Zakonski / interni osnov (neplanirana nabavka)' },
  ], v => act(() => post(`/api/plans/${plan.id}/items`, v), 'Stavka dodana').then(render),
  { intro: plan.status !== 'NACRT' ? 'Plan nije nacrt: neplaniranu nabavku dodajte samo uz zakonski i interni osnov (odluka o izmjeni plana).' : null });
}

// ---------------- Stavka plana ----------------
async function itemView(id) {
  const d = await get(`/api/items/${id}`);
  const it = d.item, f = d.finance;
  const [groups, accounts, depts] = await Promise.all([get(`/api/groups?year=${d.plan.year}`), get(`/api/accounts?year=${d.plan.year}`), get('/api/departments')]);
  const edit = () => form(`Izmjena: ${CAT[it.category]} ${it.rbr}`, [
    { name: 'name', label: 'Naziv', value: it.name }, { name: 'cpv', label: 'CPV / JRJN', value: it.cpv },
    { name: 'procedure_type', label: 'Vrsta postupka', type: 'select', value: it.procedure_type, options: Object.entries(PROC).map(([value, label]) => ({ value, label })) },
    { name: 'contract_type', label: 'Ugovor / okvirni sporazum / račun', value: it.contract_type },
    { name: 'estimated_value', label: 'Procijenjena vrijednost bez PDV-a', type: 'km', value: it.estimated_value },
    { name: 'budget_account_id', label: 'Konto finansijskog plana', type: 'select', value: it.budget_account_id, options: accounts.map(a => ({ value: a.id, label: `${a.code} – ${a.name} (${a.funding_source || ''})` })), help: 'Kod JRJN/CPV nije isto što i finansijsko konto.' },
    { name: 'sameness_group_id', label: 'Grupa istovrsnih nabavki', type: 'select', value: it.sameness_group_id, options: groups.map(g => ({ value: g.id, label: g.name })) },
    { name: 'department_id', label: 'Služba', type: 'select', value: it.department_id, options: depts.map(x => ({ value: x.id, label: x.name })) },
    { name: 'responsible', label: 'Odgovorno lice', value: it.responsible },
    { name: 'planned_start', label: 'Planirano pokretanje', type: 'date', value: it.planned_start }, { name: 'planned_end', label: 'Planirano zaključenje', type: 'date', value: it.planned_end },
    { name: 'portal_ref', label: 'Referenca plana na portalu', value: it.portal_ref }, { name: 'note', label: 'Napomena', type: 'textarea', value: it.note },
    { name: 'reason', label: 'Razlog izmjene', required: true }, { name: 'basis', label: 'Osnov (obavezno za usvojeni plan i bitne izmjene)' },
  ], v => {
    const body = { reason: v.reason, basis: v.basis };
    for (const [k, val] of Object.entries(v)) if (!['reason', 'basis'].includes(k) && String(val ?? '') !== String(it[k] ?? '')) body[k] = val ?? '';
    return act(() => patch(`/api/items/${id}`, body), 'Izmjena sačuvana').then(render);
  }, { wide: true });
  return [
    pageHead(`${CAT[it.category]} ${it.rbr} – ${it.name}`, h('span', {}, badge(ITEM_STATUS, it.status), ' ', PROC[it.procedure_type] || 'postupak nije naveden', ' · plan ', d.plan.year),
      h('a', { class: 'btn', href: '#/plan' }, '← Plan'),
      has('SLUZBENIK') ? h('button', { onclick: edit }, 'Izmijeni') : null,
      has('SLUZBENIK') && it.procedure_type === 'DIREKTNI' && f.free > 0 ? h('button', { class: 'primary', onclick: () => startCase(it, f) }, '▶ Pokreni predmet') : null),
    h('div', { class: 'grid g6', style: 'margin-bottom:16px' },
      stat('Planirano', kmT(f.planned), null, true), stat('Rezervisano', kmT(f.reserved)), stat('Ugovoreno', kmT(f.contracted)),
      stat('Realizovano', kmT(f.realized)), stat('Slobodno za nove predmete', kmT(f.free)), stat('Preostalo za isporuku', kmT(f.remainingDelivery))),
    h('div', { class: 'grid g2' },
      h('div', { class: 'card' }, h('h2', {}, 'Kartica stavke'), h('div', { class: 'kv' },
        'CPV / JRJN', it.cpv || '—', 'Vrsta ugovora', it.contract_type || '—', 'LOT-ovi', it.lots || '—', 'Trajanje', it.duration || '—',
        'Izvor finansiranja', it.funding_source || '—', 'Konto', d.account ? `${d.account.code} – ${d.account.name}` : (it.account_code ? `${it.account_code} (nije povezan)` : '—'),
        'Služba', it.department || '—', 'Odgovorno lice', it.responsible || '—', 'Planirano pokretanje', dt(it.planned_start) || '—', 'Planirano zaključenje', dt(it.planned_end) || '—',
        'Referenca na portalu', it.portal_ref || '—', 'Napomena', it.note || '—', 'Plaćeno (bruto)', kmT(f.paid))),
      h('div', {},
        h('div', { class: 'card' }, h('h2', {}, 'Automatska provjera postupka'),
          d.check.blocking.map(b => h('div', { class: 'alert err' }, b)), d.check.warnings.map(w => h('div', { class: 'alert warn small' }, w)),
          d.check.ok ? h('div', { class: 'alert ok' }, `Vrijednost u granicama: ${PROC[d.check.info.procedure] || '—'}. Istovrsne nabavke ukupno: ${kmT(d.check.info.groupTotal)}.`) : null,
          d.groupItems.length ? [h('h3', {}, `Grupa istovrsnosti: ${it.group_name}`), table([{ label: 'Stavka', render: r => h('a', { href: `#/stavka/${r.id}` }, `${CAT[r.category]} ${r.rbr}`) }, { label: 'Naziv', key: 'name' }, { label: 'Planirano', num: true, render: r => km(r.estimated_value) }], d.groupItems)] : null),
        d.account ? h('div', { class: 'card' }, h('h2', {}, `Konto ${d.account.code}`), h('div', { class: 'kv' }, 'Finansijski plan', kmT(d.account.allocated), 'Rezervisano', kmT(d.account.reserved),
          'Ugovoreno', kmT(d.account.contracted), 'Raspoloživo', h('b', {}, kmT(d.account.available)), 'Potvrda računovodstva', d.account.confirmed ? h('span', { class: 'badge ok' }, 'potvrđeno') : h('span', { class: 'badge warn' }, 'nije potvrđeno'))) : null)),
    h('div', { class: 'card' }, h('h2', {}, 'Predmeti'), table([{ label: 'Broj', key: 'case_no' }, { label: 'Naziv', key: 'title' }, { label: 'Status', render: r => badge(CASE_STATUS, r.status) }, { label: 'Vrijednost', num: true, render: r => km(r.estimated_value) }], d.cases, { onRow: r => go(`#/predmet/${r.id}`), empty: 'Nema pokrenutih predmeta' })),
    h('div', { class: 'grid g2' },
      h('div', { class: 'card' }, h('h2', {}, 'Finansijska knjiženja'), table([{ label: 'Datum', render: r => dt(r.entry_date) }, { label: 'Vrsta', key: 'entry_type' }, { label: 'Predmet', key: 'case_no' }, { label: 'Iznos', num: true, render: r => km(r.amount) }, { label: 'Napomena', key: 'note' }], d.ledger)),
      h('div', { class: 'card' }, h('h2', {}, 'Istorija izmjena'), table([{ label: 'Kada', render: r => dtt(r.at) }, { label: 'Polje', key: 'field' }, { label: 'Staro', key: 'old_value' }, { label: 'Novo', key: 'new_value' }, { label: 'Razlog / osnov', render: r => `${r.reason}${r.basis ? ' · ' + r.basis : ''}` }, { label: 'Ko', key: 'full_name' }], d.history))),
  ];
}
function startCase(it, f) {
  form('Pokretanje predmeta – direktni sporazum', [
    { name: 'title', label: 'Naziv predmeta', value: it.name, required: true },
    { name: 'estimated_value', label: 'Procijenjena vrijednost predmeta bez PDV-a', type: 'km', value: Math.min(it.estimated_value, f.free), required: true },
  ], v => act(() => post('/api/cases', { plan_item_id: it.id, ...v }), 'Predmet otvoren').then(c => go(`#/predmet/${c.id}`)),
  { intro: 'Program preuzima podatke iz plana, daje evidencijski ID (nije protokolarni broj) i otvara kontrolnu listu. Svaki korak se zatvara tek nakon stvarnog izvršenja i dokaza.', submit: 'Pokreni' });
}

// ---------------- Uvoz ----------------
async function importView() {
  const plan = await currentPlan();
  if (!plan) return [pageHead('Uvoz plana'), h('div', { class: 'alert warn' }, 'Prvo kreirajte plan za ', S.year, '. ', h('a', { href: '#/plan' }, 'Plan'))];
  const box = h('div');
  const fileIn = h('input', { type: 'file', accept: '.xlsx' });
  const start = async () => {
    const file = fileIn.files[0]; if (!file) return toast('Izaberite XLSX datoteku', 'err');
    const fd = new FormData(); fd.append('file', file);
    const r = await act(() => api('POST', '/api/import/inspect', fd));
    mappingStep(box, plan, r);
  };
  return [pageHead(`Uvoz plana ${S.year} iz Excela`, 'Mapiranje kolona, pregled grešaka, bez dupliranja. Originalna datoteka se čuva uz verziju.', h('a', { class: 'btn', href: '#/plan' }, '← Plan')),
    h('div', { class: 'card' }, h('h2', {}, '1. Datoteka'), h('div', { class: 'actions' }, fileIn, h('button', { class: 'primary', onclick: start }, 'Učitaj')),
      h('div', { class: 'help' }, 'Zaglavlja i zbirni redovi („UKUPNO“) se preskaču. Isti redni broj u Robama i Uslugama nije kolizija. Ponovni uvoz iste datoteke ne duplira stavke.')),
    box];
}
function mappingStep(box, plan, r) {
  const state = r.sheets.map(s => ({ name: s.name, use: r.sheets.length === 1 || s.rowCount > 3, headerRow: s.headerRow, mapping: { ...s.mapping }, categoryMode: 'SECTIONS', fixedCategory: '' }));
  const sheetCard = (s, st) => {
    const fieldSel = (f, label) => h('label', { class: 'field' }, h('span', {}, label), h('select', { onchange: e => { st.mapping[f] = e.target.value === '' ? undefined : +e.target.value; } },
      h('option', { value: '' }, '— ne uvozi —'), s.headers.map((hd, i) => h('option', { value: i, selected: st.mapping[f] === i }, `${String.fromCharCode(65 + i)}: ${hd || '(prazno)'}`))));
    return h('div', { class: 'card' },
      h('h2', {}, h('label', {}, h('input', { type: 'checkbox', checked: st.use, onchange: e => { st.use = e.target.checked; } }), ` List „${s.name}“ `), h('span', { class: 'muted small' }, `${s.rowCount} redova`)),
      h('div', { class: 'grid g4' },
        h('label', { class: 'field' }, h('span', {}, 'Red zaglavlja (broj reda u Excelu)'), h('input', { type: 'number', value: s.headerRow + 1, onchange: e => { st.headerRow = +e.target.value - 1; } })),
        h('label', { class: 'field' }, h('span', {}, 'Kategorija se određuje'), h('select', { onchange: e => { st.categoryMode = e.target.value; } },
          h('option', { value: 'SECTIONS' }, 'iz redova sekcija (ROBE / USLUGE / RADOVI) ili naziva lista'), h('option', { value: 'COLUMN' }, 'iz kolone'), h('option', { value: 'FIXED' }, 'fiksno za cijeli list'))),
        h('label', { class: 'field' }, h('span', {}, 'Fiksna kategorija'), h('select', { onchange: e => { st.fixedCategory = e.target.value; } }, h('option', { value: '' }, '—'), Object.entries(CAT).map(([v, l]) => h('option', { value: v }, l))))),
      h('div', { class: 'grid g4' }, Object.entries(r.fields).map(([f, l]) => fieldSel(f, l))),
      h('details', {}, h('summary', { class: 'muted' }, 'Prikaz prvih redova'), h('div', { class: 'table-wrap', style: 'max-height:300px' }, h('table', {}, s.sample.map((row, i) => h('tr', { style: i === st.headerRow ? 'background:#fde9d8;font-weight:600' : '' }, h('td', { class: 'muted' }, i + 1), (row || []).map(c => h('td', {}, c ?? ''))))))));
  };
  const out = h('div');
  const opts = () => ({ attachment_id: r.attachment_id, plan_id: plan.id, sheets: state.filter(s => s.use).map(({ use, ...s }) => s) });
  const preview = async () => {
    const p = await act(() => post('/api/import/preview', opts()));
    out.replaceChildren(previewCard(p, plan, opts));
  };
  box.replaceChildren(h('h2', {}, `2. Mapiranje kolona – ${r.filename}`), r.sheets.map((s, i) => sheetCard(s, state[i])),
    h('div', { class: 'actions', style: 'margin-bottom:16px' }, h('button', { class: 'primary', onclick: preview }, 'Pregled uvoza →')), out);
}
function previewCard(p, plan, opts) {
  const t = p.totals;
  const reason = h('input', { placeholder: 'Razlog (obavezno za primjenu izmjena)' }), basis = h('input', { placeholder: 'Osnov (obavezno ako je plan usvojen)' }), label = h('input', { placeholder: 'Oznaka verzije, npr. „Excel mart 2027“' });
  const apply = h('input', { type: 'checkbox' });
  const commit = mode => act(() => post('/api/import/commit', { ...opts(), mode, applyChanges: apply.checked, reason: reason.value || null, basis: basis.value || null, label: label.value || null }))
    .then(res => { toast(mode === 'PORTAL' ? `Sačuvana verzija ${res.version.version_no} (dokaz/poređenje)` : `Uvezeno: ${res.inserted} novih, izmijenjeno ${res.updated}, nepromijenjeno ${res.unchanged ?? 0}`, 'ok'); go(mode === 'PORTAL' ? '#/verzije' : '#/plan'); });
  return h('div', { class: 'card' }, h('h2', {}, '3. Pregled'),
    h('div', { class: 'grid g4', style: 'margin-bottom:12px' }, stat('Robe', `${t.ROBE.count} · ${kmT(t.ROBE.value)}`), stat('Usluge', `${t.USLUGE.count} · ${kmT(t.USLUGE.value)}`), stat('Radovi', `${t.RADOVI.count} · ${kmT(t.RADOVI.value)}`), stat('Ukupno', `${t.ALL.count} · ${kmT(t.ALL.value)}`, null, true)),
    h('div', { class: 'alert info small' }, 'Uporedite ukupne iznose sa objavljenim planom – ne pretpostavljati da su identični.'),
    p.errors.length ? h('div', { class: 'alert err' }, h('b', {}, `Greške (${p.errors.length}) – ovi redovi se neće uvesti:`), h('ul', {}, p.errors.slice(0, 50).map(e => h('li', {}, `${e.line || e.sheet}: ${e.message}`)))) : h('div', { class: 'alert ok' }, 'Nema grešaka.'),
    p.diff ? h('div', {}, h('div', { class: 'kv', style: 'margin-bottom:10px' }, 'Nove stavke', p.diff.NEW, 'Nepromijenjene', p.diff.UNCHANGED, 'Izmijenjene', p.diff.CHANGED.length, 'U planu, a nema ih u datoteci', p.diff.MISSING.length),
      p.diff.CHANGED.length ? table([{ label: 'Stavka', render: r => `${CAT[r.category]} ${r.rbr}` }, { label: 'Naziv', key: 'name' }, { label: 'Izmjene', render: r => r.changes.map(c => h('div', { class: 'small' }, `${c.field}: ${c.field === 'estimated_value' ? km(c.old) : c.old ?? '—'} → ${c.field === 'estimated_value' ? km(c.new) : c.new}`)) }], p.diff.CHANGED) : null,
      p.diff.MISSING.length ? h('details', {}, h('summary', {}, 'Stavke koje nisu u datoteci (ne brišu se)'), h('ul', {}, p.diff.MISSING.map(m => h('li', {}, `${CAT[m.category]} ${m.rbr} – ${m.name}`)))) : null) : null,
    h('details', {}, h('summary', { class: 'muted' }, `Preskočeni redovi (${p.skipped.length})`), h('ul', { class: 'small' }, p.skipped.slice(0, 200).map(s => h('li', {}, `${s.line}: ${s.reason}`)))),
    h('div', { class: 'grid g3', style: 'margin-top:12px' }, label, reason, basis),
    h('label', { style: 'display:block;margin:10px 0' }, apply, ' Primijeni izmjene postojećih stavki (zahtijeva razlog; bez ovoga se mijenjaju samo nove stavke)'),
    h('div', { class: 'actions' },
      h('button', { class: 'primary', onclick: () => commit('PLAN') }, 'Uvezi u plan'),
      h('button', { onclick: () => commit('PORTAL') }, 'Sačuvaj samo kao dokaz / objavljeni plan (za poređenje)')));
}

// ---------------- Verzije ----------------
async function versionsView() {
  const plan = await currentPlan();
  if (!plan) return [pageHead('Verzije plana'), h('div', { class: 'empty' }, 'Nema plana')];
  const vs = await get(`/api/plans/${plan.id}/versions`);
  const opts = [{ value: `current:${plan.id}`, label: 'Trenutno stanje plana' }, ...vs.map(v => ({ value: v.id, label: `v${v.version_no} · ${v.kind} · ${v.label || ''} (${dt(v.created_at)})` }))];
  const a = h('select', {}, opts.map(o => h('option', { value: o.value }, o.label))), b = h('select', {}, opts.map((o, i) => h('option', { value: o.value, selected: i === 1 }, o.label)));
  const out = h('div');
  const compare = async () => {
    const r = await act(() => get(`/api/versions/compare?a=${a.value}&b=${b.value}`));
    const tot = x => `${x.ALL.count} stavki · ${kmT(x.ALL.value)} (R ${x.ROBE.count}/${km(x.ROBE.value)}, U ${x.USLUGE.count}/${km(x.USLUGE.value)}, Rd ${x.RADOVI.count}/${km(x.RADOVI.value)})`;
    out.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'kv' }, 'A', tot(r.totalsA), 'B', tot(r.totalsB)),
      h('h3', {}, `Izmijenjene (${r.changed.length})`), table([{ label: 'Stavka', render: x => `${CAT[x.category]} ${x.rbr}` }, { label: 'Naziv', key: 'name' },
        { label: 'Razlike A → B', render: x => x.changes.map(c => h('div', {}, h('b', {}, c.field), `: ${c.field === 'estimated_value' ? km(c.a) : c.a} → ${c.field === 'estimated_value' ? km(c.b) : c.b}`)) }], r.changed, { empty: 'Nema razlika' }),
      h('h3', {}, `Samo u B (${r.added.length})`), table([{ label: 'Stavka', render: x => `${CAT[x.category]} ${x.rbr}` }, { label: 'Naziv', key: 'name' }, { label: 'Vrijednost', num: true, render: x => km(x.estimated_value) }], r.added, { empty: '—' }),
      h('h3', {}, `Samo u A (${r.removed.length})`), table([{ label: 'Stavka', render: x => `${CAT[x.category]} ${x.rbr}` }, { label: 'Naziv', key: 'name' }, { label: 'Vrijednost', num: true, render: x => km(x.estimated_value) }], r.removed, { empty: '—' })));
  };
  return [pageHead('Verzije plana i poređenje', 'Svaki uvoz, izmjena i usvajanje stvara verziju sa snimkom. Razlike (npr. Excel mart 2027 / portal 04.05.2027) moraju biti vidljive – potvrdite mjerodavnu verziju.', h('a', { class: 'btn', href: '#/plan' }, '← Plan')),
    h('div', { class: 'card' }, h('h2', {}, 'Poređenje'), h('div', { class: 'grid g3' }, a, b, h('button', { class: 'primary', onclick: compare }, 'Uporedi')), out),
    h('div', { class: 'card' }, table([{ label: 'Verzija', render: v => `v${v.version_no}` }, { label: 'Vrsta', render: v => h('span', { class: 'badge' }, v.kind) }, { label: 'Oznaka', key: 'label' },
      { label: 'Razlog / osnov', render: v => [v.reason, v.basis].filter(Boolean).join(' · ') }, { label: 'Stavki', key: 'items', num: true }, { label: 'Datoteka', render: v => v.attachment_id ? h('a', { href: '#', onclick: e => { e.preventDefault(); download(`/api/attachments/${v.attachment_id}`); } }, v.filename) : '—' },
      { label: 'Ko / kada', render: v => `${v.full_name || ''} ${dtt(v.created_at)}` }], vs))];
}

// ---------------- Finansije ----------------
async function financeView() {
  const accs = await get(`/api/accounts?year=${S.year}`);
  const add = () => form('Novi konto finansijskog plana', [{ name: 'code', label: 'Konto', required: true }, { name: 'name', label: 'Naziv', required: true },
    { name: 'funding_source', label: 'Izvor finansiranja' }, { name: 'allocated', label: 'Iznos u finansijskom planu (bez PDV-a)', type: 'km', required: true }, { name: 'note', label: 'Napomena' }],
  v => act(() => post('/api/accounts', { ...v, year: S.year }), 'Konto dodan; stavke plana s ovim kontom su povezane').then(render));
  const edit = a => form(`Izmjena konta ${a.code}`, [{ name: 'allocated', label: 'Iznos u finansijskom planu', type: 'km', value: a.allocated }, { name: 'reason', label: 'Razlog (npr. rebalans)', required: true }],
    v => act(() => patch(`/api/accounts/${a.id}`, v), 'Sačuvano – potrebna je nova potvrda').then(render));
  const t = k => accs.reduce((s, a) => s + a[k], 0);
  return [pageHead(`Finansijska kontrola ${S.year}`, 'Nabavni plan i finansijski plan su dvije odvojene kontrole. Računovodstvo potvrđuje raspoloživost na kontu i izvoru.',
    has('FINANSIJE') ? h('button', { class: 'primary', onclick: add }, '+ Konto') : null),
  h('div', { class: 'card' }, h('div', { class: 'grid g3 small muted', style: 'margin-bottom:10px' },
    h('div', {}, h('b', {}, 'Slobodno za nove predmete'), ' = plan − rezervacije − ugovorene obaveze'), h('div', {}, h('b', {}, 'Preostalo za isporuku'), ' = ugovoreno − realizovano'), h('div', {}, h('b', {}, 'Plaćeno'), ' se vodi odvojeno od realizacije')),
  table([{ label: 'Konto', key: 'code' }, { label: 'Naziv', key: 'name' }, { label: 'Izvor', key: 'funding_source' }, { label: 'Fin. plan', num: true, render: a => km(a.allocated) },
    { label: 'Nabavni plan', num: true, render: a => h('span', { style: a.planned > a.allocated ? 'color:var(--err)' : '' }, km(a.planned)) }, { label: 'Rezervisano', num: true, render: a => km(a.reserved) },
    { label: 'Ugovoreno', num: true, render: a => km(a.contracted) }, { label: 'Realizovano', num: true, render: a => km(a.realized) }, { label: 'Raspoloživo', num: true, render: a => h('b', {}, km(a.available)) },
    { label: 'Potvrda', render: a => a.confirmed ? h('span', { class: 'badge ok' }, 'potvrđeno') : has('FINANSIJE') ? h('button', { class: 'small primary', onclick: e => { e.stopPropagation(); act(() => post(`/api/accounts/${a.id}/confirm`), 'Raspoloživost potvrđena').then(render); } }, 'Potvrdi') : h('span', { class: 'badge warn' }, 'čeka') },
    { label: '', render: a => has('FINANSIJE') ? h('button', { class: 'small', onclick: () => edit(a) }, 'Izmijeni') : '' }], accs,
  { empty: 'Nema konta. Dodajte konta iz finansijskog plana; stavke plana se automatski povezuju po šifri konta.',
    foot: ['Ukupno', '', '', { v: km(t('allocated')), num: 1 }, { v: km(t('planned')), num: 1 }, { v: km(t('reserved')), num: 1 }, { v: km(t('contracted')), num: 1 }, { v: km(t('realized')), num: 1 }, { v: km(t('available')), num: 1 }, '', ''] }))];
}

// ---------------- Istovrsnost ----------------
async function groupsView() {
  const gs = await get(`/api/groups?year=${S.year}`);
  const add = () => form('Nova grupa istovrsnih nabavki', [{ name: 'name', label: 'Naziv grupe', required: true }, { name: 'justification', label: 'Obrazloženje istovrsnosti', type: 'textarea', required: true, help: 'Identičan CPV nije dovoljan dokaz, kao ni različit CPV dokaz da predmeti nisu istovrsni. Opišite namjenu, tržište i dobavljače.' }],
    v => act(() => post('/api/groups', { ...v, year: S.year }), 'Grupa kreirana').then(render));
  return [pageHead(`Istovrsne nabavke ${S.year}`, 'Grupu potvrđuje službenik uz obrazloženje. Stavke se svrstavaju u grupu na kartici stavke (Izmijeni).', has('SLUZBENIK') ? h('button', { class: 'primary', onclick: add }, '+ Grupa') : null),
    h('div', { class: 'alert info small' }, 'Direktni sporazum: pojedinačno do 6.000 KM, istovrsne nabavke godišnje do 10.000 KM bez PDV-a. Konkurentski: ispod 50.000 (robe/usluge) i 80.000 (radovi). ZJN čl. 87 – pragovi nisu zamjena za provjeru prirode nabavke.'),
    h('div', { class: 'card' }, table([{ label: 'Grupa', key: 'name' }, { label: 'Obrazloženje', key: 'justification' }, { label: 'Stavki', key: 'n', num: true },
      { label: 'Planirano', num: true, render: g => h('span', { style: g.planned > 1000000 ? 'color:var(--err);font-weight:600' : '' }, km(g.planned)) },
      { label: 'Potvrda', render: g => g.confirmed_at ? h('span', { class: 'badge ok' }, `${g.confirmed_name}, ${dt(g.confirmed_at)}`) : has('SLUZBENIK') ? h('button', { class: 'small primary', onclick: () => act(() => post(`/api/groups/${g.id}/confirm`), 'Potvrđeno').then(render) }, 'Potvrdi') : h('span', { class: 'badge warn' }, 'nije potvrđeno') },
      { label: '', render: g => h('a', { href: `#/plan` }, '') }], gs, { empty: 'Nema grupa' }))];
}

// ---------------- Dobavljači ----------------
const SUP_FIELDS = s => [{ name: 'name', label: 'Naziv', required: true, value: s?.name }, { name: 'jib', label: 'JIB / ID broj (13 cifara)', value: s?.jib }, { name: 'pdv_number', label: 'PDV broj', value: s?.pdv_number },
  { name: 'vat_payer', label: 'U sistemu PDV-a', type: 'checkbox', value: s ? !!s.vat_payer : true }, { name: 'address', label: 'Adresa', value: s?.address }, { name: 'city', label: 'Mjesto', value: s?.city },
  { name: 'contact_person', label: 'Kontakt osoba', value: s?.contact_person }, { name: 'email', label: 'E-mail', type: 'email', value: s?.email }, { name: 'phone', label: 'Telefon', value: s?.phone }, { name: 'note', label: 'Napomena', type: 'textarea', value: s?.note }];
async function suppliersView() {
  const list = await get('/api/suppliers');
  return [pageHead('Registar privrednih subjekata', `${list.length} dobavljača`, has('SLUZBENIK', 'PROTOKOL') ? h('button', { class: 'primary', onclick: () => form('Novi dobavljač', SUP_FIELDS(), v => act(() => post('/api/suppliers', v), 'Dodano').then(render)) }, '+ Dobavljač') : null),
    h('div', { class: 'card' }, table([{ label: 'Naziv', key: 'name' }, { label: 'JIB', key: 'jib' }, { label: 'PDV', render: s => s.vat_payer ? 'da' : 'ne' }, { label: 'Mjesto', key: 'city' },
      { label: 'Kontakt', render: s => [s.contact_person, s.email, s.phone].filter(Boolean).join(' · ') }, { label: 'Ugovora', key: 'contracts', num: true }, { label: 'Ugovoreno', num: true, render: s => km(s.contracted) },
      { label: '', render: s => h('a', { href: `#/plan?supplier=${s.id}` }, 'stavke') }], list,
    { onRow: has('SLUZBENIK') ? s => form(`Dobavljač: ${s.name}`, SUP_FIELDS(s), v => act(() => patch(`/api/suppliers/${s.id}`, v), 'Sačuvano').then(render)) : null }))];
}
const supplierOptions = list => list.map(s => ({ value: s.id, label: s.name + (s.jib ? ` (${s.jib})` : '') }));

// ---------------- Predmeti ----------------
const STEP_TITLES = { PRIPREMA: 'Priprema', TRZISTE: 'Provjera tržišta', POZIV: 'Poziv', PRIJEM: 'Prijem ponuda', PRIHVATANJE: 'Prihvatanje', ZAKLJUCENJE: 'Zaključenje', OBJAVA: 'Objava i arhiva' };
async function casesView(params) {
  const q = new URLSearchParams(params);
  const list = await get(`/api/cases?year=${S.year}&status=${q.get('status') || ''}`);
  return [pageHead(`Predmeti ${S.year}`, 'Predmet se pokreće iz stavke plana („Pokreni predmet“).'),
    h('div', { class: 'filters' }, sel('Status', Object.entries(CASE_STATUS).map(([v, l]) => ({ value: v, label: l[0] })), q.get('status'), v => go(`#/predmeti${v ? '?status=' + v : ''}`))),
    h('div', { class: 'card' }, table([{ label: 'Broj', key: 'case_no' }, { label: 'Stavka', render: c => `${CAT[c.category]} ${c.rbr}` }, { label: 'Predmet', key: 'title' }, { label: 'Postupak', render: c => PROC[c.procedure_type] },
      { label: 'Trenutni korak', render: c => STEP_TITLES[c.current_step] || '—' }, { label: 'Dobavljač', key: 'supplier' }, { label: 'Vrijednost', num: true, render: c => km(c.estimated_value) }, { label: 'Status', render: c => badge(CASE_STATUS, c.status) }],
    list, { onRow: c => go(`#/predmet/${c.id}`), empty: 'Nema predmeta. Otvorite stavku plana s direktnim sporazumom i kliknite „Pokreni predmet“.' }))];
}

let caseSelStep = {};
async function caseView(id) {
  const [v, suppliers, settings] = await Promise.all([get(`/api/cases/${id}`), get('/api/suppliers'), get('/api/settings')]);
  const c = v.case;
  const selKey = caseSelStep[id] && v.steps.some(s => s.step_key === caseSelStep[id]) ? caseSelStep[id] : (c.current_step || 'OBJAVA');
  const step = v.steps.find(s => s.step_key === selKey);
  const reload = () => render();
  const closed = ['ZAKLJUCEN', 'PONISTEN'].includes(c.status);
  const stepper = h('div', { class: 'stepper' }, v.steps.map((s, i) => h('div', {
    class: `step ${s.status === 'ZATVOREN' ? 'done' : ''} ${s.step_key === c.current_step ? 'current' : ''} ${s.step_key === selKey ? 'sel' : ''}`,
    onclick: () => { caseSelStep[id] = s.step_key; render(); } }, h('div', { class: 'n' }, `Korak ${i + 1}${s.status === 'ZATVOREN' ? ' ✓' : ''}`), h('div', { class: 't' }, s.title))));
  const unmet = step.requirements.filter(r => !r.ok).length;
  const stepCard = h('div', { class: 'card' },
    h('div', { class: 'page-head', style: 'margin-bottom:8px' }, h('h2', {}, step.title), h('div', { class: 'spacer' }),
      step.status === 'ZATVOREN' ? h('span', { class: 'badge ok' }, `zatvoren ${dtt(step.closed_at)}`) : null),
    h('div', { class: 'guide' }, h('div', {}, step.help), h('div', { class: 'small muted', style: 'margin-top:6px' }, h('b', {}, 'Ko: '), step.who, ' · ', h('b', {}, 'Dokument: '), step.doc, ' · ', h('b', {}, 'Osnov: '), step.article)),
    h('h3', {}, 'Uslovi za zatvaranje koraka'), h('ul', { class: 'req-list' }, step.requirements.map(r => h('li', { class: r.ok ? 'ok' : 'no' }, r.text))),
    h('h3', {}, 'Radnje'), stepActions(v, step, suppliers, settings, reload),
    !closed && step.status !== 'ZATVOREN' && step.step_key === c.current_step && has('SLUZBENIK') ? h('div', { class: 'actions', style: 'margin-top:16px;border-top:1px solid var(--border);padding-top:14px' },
      h('button', { class: 'primary', disabled: unmet > 0, title: unmet ? 'Nisu ispunjeni svi uslovi' : '', onclick: () => confirmBox(`Zatvaranje koraka „${step.title}“`, 'Potvrđujete da je korak stvarno izvršen i da su dokazi priloženi. Zatvaranje se evidentira u revizijskom tragu.',
        () => act(() => post(`/api/cases/${id}/steps/${step.step_key}/close`, {}), 'Korak zatvoren').then(() => { delete caseSelStep[id]; reload(); }), 'Zatvori korak') }, `Zatvori korak ${unmet ? `(nedostaje ${unmet})` : '✓'}`)) : null);
  const tabs = caseTabs(v, reload);
  return [
    pageHead(`${c.case_no} · ${c.title}`, h('span', {}, badge(CASE_STATUS, c.status), ` ${PROC[c.procedure_type]} · stavka `, h('a', { href: `#/stavka/${v.item.id}` }, `${v.item.label}`), ` · procijenjeno ${kmT(c.estimated_value)} · krug poziva ${c.invitation_round}`),
      h('button', { onclick: () => download(`/api/cases/${id}/export`) }, '⇩ Spis za revizora (ZIP)'),
      has('SLUZBENIK') ? h('button', { onclick: () => checkDocDialog(id) }, 'Provjeri dokument') : null,
      has('SLUZBENIK') && !closed && !v.contracts.length ? h('button', { class: 'danger', onclick: () => form('Poništenje predmeta', [{ name: 'reason', label: 'Razlog poništenja', type: 'textarea', required: true }], x => act(() => post(`/api/cases/${id}/cancel`, x), 'Predmet poništen').then(reload), { submit: 'Poništi predmet', intro: 'Rezervacija se oslobađa, otvoreni rokovi se otkazuju. Predmet ostaje u evidenciji.' }) }, 'Poništi') : null),
    h('div', { class: 'grid g6', style: 'margin-bottom:14px' }, stat('Planirano (stavka)', kmT(v.finance.planned)), stat('Rezervisano (predmet)', kmT(v.caseReserved), null, true), stat('Ugovoreno', kmT(v.finance.contracted)),
      stat('Realizovano', kmT(v.finance.realized)), stat('Slobodno', kmT(v.finance.free)), stat('Preostalo za isporuku', kmT(v.finance.remainingDelivery))),
    v.procedureCheck.blocking.length ? h('div', { class: 'alert err' }, h('b', {}, 'Blokirano: '), v.procedureCheck.blocking.join(' ')) : null,
    stepper, stepCard, tabs];
}

function docBlock(v, code, reload, extraFields) {
  const d = v.documents.find(x => x.code === code && x.status !== 'ZAMIJENJEN');
  const id = v.case.id;
  const gen = () => {
    const fields = [...(extraFields || []), ...(d && d.status !== 'NACRT' ? [{ name: '__reason', label: 'Razlog nove verzije', required: true }] : [])];
    const run = vals => { const { __reason, ...extra } = vals; return act(() => post(`/api/cases/${id}/documents`, { code, extra, reason: __reason }), 'Dokument generisan (nacrt)').then(reload); };
    return fields.length ? form('Podaci za dokument', fields, run, { submit: 'Generiši', intro: 'Ostala polja se preuzimaju iz predmeta. Dokument se ne može generisati ako nedostaju podaci i dokazi.' }) : run({});
  };
  return h('div', { class: 'card', style: 'background:var(--primary-softer);margin:8px 0' },
    h('div', { class: 'actions' }, h('b', {}, d ? d.title : code), d ? [badge(DOC_STATUS, d.status), h('span', { class: 'small muted' }, `v${d.revision} · ${dtt(d.created_at)}`), d.provisional ? h('span', { class: 'badge warn' }, 'privremeni predložak') : null] : h('span', { class: 'muted' }, 'nije generisan'),
      h('div', { style: 'flex:1' }),
      has('SLUZBENIK') ? h('button', { class: 'small', onclick: gen }, d ? 'Nova verzija' : 'Generiši') : null,
      d ? h('button', { class: 'small', onclick: () => download(`/api/documents/${d.id}/download`) }, 'DOCX') : null,
      d ? h('button', { class: 'small', onclick: () => download(`/api/documents/${d.id}/pdf`) }, 'PDF') : null,
      d?.status === 'NACRT' && has('SLUZBENIK') ? h('button', { class: 'small primary', onclick: () => confirmBox('Finalizacija', 'Finalizacija zamrzava ovu verziju (SHA-256). Kasnija izmjena stvara novu verziju s razlogom.', () => act(() => post(`/api/documents/${d.id}/finalize`), 'Finalizovano').then(reload), 'Finalizuj') }, 'Finalizuj') : null,
      d?.status === 'FINALIZOVAN' && has('SLUZBENIK', 'DIREKTOR') ? h('button', { class: 'small', onclick: () => form('Potpisani sken', [{ name: 'att', label: 'Skenirani potpisani dokument (PDF)', type: 'file', required: true, uploadFields: { case_id: id, entity: 'documents', entity_id: d.id } }],
        x => act(() => post(`/api/documents/${d.id}/signed`, { attachment_id: x.att }), 'Potpisana verzija priložena').then(reload)) }, 'Priloži potpisano') : null));
}

function stepActions(v, step, suppliers, settings, reload) {
  const c = v.case, id = c.id, key = step.step_key;
  const out = [];
  const supOpts = supplierOptions(suppliers);
  const newSup = h('button', { class: 'small', onclick: () => form('Novi dobavljač', SUP_FIELDS(), x => act(() => post('/api/suppliers', x), 'Dobavljač dodan').then(reload)) }, '+ Novi dobavljač');
  if (key === 'PRIPREMA') {
    out.push(h('div', { class: 'grid g2' },
      h('div', {}, h('h3', {}, 'Specifikacija nadležne službe'), c.subject_spec ? h('div', { style: 'white-space:pre-wrap' }, c.subject_spec) : h('div', { class: 'muted' }, 'Nije unesena'),
        c.spec_confirmed_at ? h('div', { class: 'small muted' }, `potvrđeno ${dtt(c.spec_confirmed_at)}`) : null,
        has('SLUZBENIK', 'SLUZBA') && step.status !== 'ZATVOREN' ? h('button', { class: 'small', style: 'margin-top:6px', onclick: () => form('Specifikacija', [{ name: 'spec', label: 'Potvrđena specifikacija (tekst)', type: 'textarea', value: c.subject_spec, required: true }, { name: 'att', label: 'Prilog specifikacije (opcionalno)', type: 'file', uploadFields: { case_id: id, entity: 'spec' } }],
          x => act(() => post(`/api/cases/${id}/spec`, { spec: x.spec }), 'Specifikacija potvrđena').then(reload)) }, 'Unesi / potvrdi specifikaciju') : null),
      h('div', {}, h('h3', {}, 'Sredstva'), h('div', { class: 'kv' }, 'Konto', v.account ? `${v.account.code} – ${v.account.name}` : h('span', { class: 'badge warn' }, 'nije povezan'),
        'Raspoloživo na kontu', v.account ? kmT(v.account.available) : '—', 'Slobodno na stavci', kmT(v.finance.free), 'Rezervisano za predmet', kmT(v.caseReserved)),
      has('FINANSIJE') && v.caseReserved < c.estimated_value ? h('button', { class: 'small primary', style: 'margin-top:6px', onclick: () => act(() => post(`/api/cases/${id}/reserve`, {}), 'Sredstva rezervisana').then(reload) }, `Rezerviši ${kmT(c.estimated_value - v.caseReserved)}`) : null,
      h('div', { class: 'small', style: 'margin-top:6px' }, h('a', { href: `#/stavka/${v.item.id}` }, 'Konto i grupu istovrsnosti podesite na kartici stavke →')))));
  }
  if (key === 'TRZISTE') {
    out.push(h('div', { class: 'actions' }, has('SLUZBENIK') ? h('button', { class: 'small primary', onclick: () => form('Izvor cijena (informativni upit)', [
      { name: 'supplier_id', label: 'Dobavljač', type: 'select', options: supOpts },
      { name: 'source_type', label: 'Vrsta izvora', type: 'select', required: true, empty: false, options: [{ value: 'EMAIL', label: 'E-mail upit' }, { value: 'PONUDA_PDF', label: 'Ponuda / PDF' }, { value: 'WEB', label: 'Web stranica' }, { value: 'KATALOG', label: 'Katalog / cjenovnik' }, { value: 'TELEFON', label: 'Telefonski upit (uz zabilješku)' }, { value: 'RANIJI_UGOVOR', label: 'Raniji ugovor' }] },
      { name: 'research_date', label: 'Datum', type: 'date', required: true, value: today() }, { name: 'price_net', label: 'Cijena bez PDV-a', type: 'km' },
      { name: 'source_ref', label: 'Link ili opis izvora' }, { name: 'attachment_id', label: 'Dokaz (e-mail, PDF, snimak stranice)', type: 'file', uploadFields: { case_id: id, entity: 'market_research' } }, { name: 'note', label: 'Napomena' }],
    x => act(() => post(`/api/cases/${id}/research`, x), 'Izvor dodan').then(reload)) }, '+ Izvor cijena') : null, newSup),
    table([{ label: 'Datum', render: r => dt(r.research_date) }, { label: 'Dobavljač', key: 'supplier_name' }, { label: 'Izvor', key: 'source_type' }, { label: 'Cijena', num: true, render: r => km(r.price_net) },
      { label: 'Dokaz', render: r => r.attachment_id ? h('a', { href: '#', onclick: e => { e.preventDefault(); download(`/api/attachments/${r.attachment_id}`); } }, r.filename) : r.source_ref }], v.research, { empty: 'Nema izvora cijena' }),
    docBlock(v, 'OBRAZAC_4', reload));
  }
  if (key === 'POZIV') {
    const dl = v.deadlines.find(d => d.rule_code === 'DS_PRIJEM_PONUDA' && d.status !== 'OTKAZAN');
    out.push(docBlock(v, 'OBRAZAC_5', reload, [{ name: 'primalac', label: 'Primalac (pozvani dobavljač/i)', required: true }, { name: 'kontakt', label: 'Kontakt osoba (ime, telefon, e-mail)', required: true },
      { name: 'nacin_dostave', label: 'Način dostave', value: 'e-mailom ili lično na protokol' }, { name: 'broj_protokola', label: 'Broj protokola (ako je dodijeljen)' }]),
    h('div', { class: 'actions' }, has('PROTOKOL', 'SLUZBENIK') && step.status !== 'ZATVOREN' ? h('button', { class: 'small primary', onclick: () => form('Poslani poziv – izlazni akt', [
      { name: 'protocol_no', label: 'Broj protokola (dodjeljuje protokol)', required: true }, { name: 'entry_date', label: 'Datum slanja', type: 'date', required: true, value: today() }, { name: 'entry_time', label: 'Vrijeme', type: 'time' },
      { name: 'supplier_id', label: 'Pozvani dobavljač', type: 'select', options: supOpts, required: true }, { name: 'channel', label: 'Način', type: 'select', options: ['EMAIL', 'POSTA', 'LICNO'] },
      { name: 'attachment_id', label: 'Dokaz slanja (e-mail, dostavnica)', type: 'file', uploadFields: { case_id: id, entity: 'protocol' } }],
    x => act(() => post('/api/protocol', { ...x, direction: 'IZLAZ', subject: `Poziv za dostavu prijedloga cijene – ${c.title}`, case_id: id, is_invitation: true }), 'Poziv evidentiran; rok za prijem obračunat').then(reload),
    { intro: 'Za svakog pozvanog dobavljača evidentirajte poslani poziv. Pozovite više dobavljača gdje je moguće, pod istim uslovima.' }) }, '+ Evidentiraj poslani poziv') : null, newSup),
    dl ? h('div', { class: 'alert info' }, `Rok za prijem ponuda: ${dt(dl.due_date)} (3 dana od slanja ${dt(dl.trigger_date)}, ${dl.article})`) : null,
    table([{ label: 'Protokol', key: 'protocol_no' }, { label: 'Datum', render: p => `${dt(p.entry_date)} ${p.entry_time || ''}` }, { label: 'Dobavljač', key: 'supplier_name' }, { label: 'Smjer', key: 'direction' }], v.protocol.filter(p => p.direction === 'IZLAZ'), { empty: 'Poziv nije evidentiran' }));
  }
  if (key === 'PRIJEM' || key === 'PRIHVATANJE') {
    const sel = v.offers.find(o => o.id === c.selected_offer_id);
    if (key === 'PRIJEM') out.push(h('div', { class: 'actions' }, has('SLUZBENIK', 'PROTOKOL') && step.status !== 'ZATVOREN' ? h('button', { class: 'small primary', onclick: () => form('Pristigla ponuda / prijedlog cijene', [
      { name: 'supplier_id', label: 'Ponuđač', type: 'select', options: supOpts, required: true }, { name: 'received_at', label: 'Datum i vrijeme prijema', type: 'datetime-local', required: true },
      { name: 'price_net', label: 'Cijena bez PDV-a', type: 'km', required: true }, { name: 'vat', label: 'PDV (prazno = 17% ako je obveznik)', type: 'km' },
      { name: 'protocol_no', label: 'Ulazni broj protokola', required: true }, { name: 'attachment_id', label: 'Ponuda (sken/PDF/e-mail)', type: 'file', required: true, uploadFields: { case_id: id, entity: 'offers' } }],
    async x => {
      const p = await act(() => post('/api/protocol', { direction: 'ULAZ', protocol_no: x.protocol_no, entry_date: x.received_at.slice(0, 10), entry_time: x.received_at.slice(11, 16), subject: `Ponuda – ${c.title}`, case_id: id, supplier_id: x.supplier_id, attachment_id: x.attachment_id }));
      await act(() => post(`/api/cases/${id}/offers`, { supplier_id: x.supplier_id, received_at: x.received_at, price_net: x.price_net, vat: x.vat, protocol_id: p.id, attachment_id: x.attachment_id }), 'Ponuda evidentirana');
      reload();
    }, { intro: 'Dovoljna je jedna ponuda koja odgovara pozivu. Zakašnjele ponude se evidentiraju i označavaju automatski.' }) }, '+ Pristigla ponuda') : null, newSup,
    has('SLUZBENIK') && !v.contracts.length ? h('button', { class: 'small', onclick: () => form('Nema (prihvatljivih) ponuda', [{ name: 'reason', label: 'Ishod i razlog', type: 'textarea', required: true }], x => act(() => post(`/api/cases/${id}/repeat`, x), 'Ishod dokumentovan; poziv ponovo otvoren').then(() => { delete caseSelStep[id]; reload(); }),
      { intro: 'Ishod se dokumentuje, postupak se NE označava dodijeljenim, a korak „Poziv“ se ponovo otvara (novi krug). Ponude prethodnog kruga ostaju u spisu.', submit: 'Ponovi poziv' }) }, 'Nema ponuda – ponovi poziv') : null));
    out.push(table([{ label: 'Ponuđač', key: 'supplier_name' }, { label: 'Primljeno', render: o => dtt(o.received_at) }, { label: 'Protokol', key: 'protocol_no' },
      { label: 'Blagovremena', render: o => o.timely ? h('span', { class: 'badge ok' }, 'da') : h('span', { class: 'badge err' }, 'zakašnjela') },
      { label: 'Bez PDV-a', num: true, render: o => km(o.price_net) }, { label: 'PDV', num: true, render: o => km(o.vat) }, { label: 'Sa PDV-om', num: true, render: o => km(o.price_gross) },
      { label: 'Odgovara pozivu', render: o => o.acceptable === 1 ? h('span', { class: 'badge ok' }, 'da') : o.acceptable === 0 ? h('span', { class: 'badge err' }, 'ne') : h('span', { class: 'badge grey' }, 'nije ocijenjeno') },
      { label: 'Obrazloženje', key: 'assessment' },
      { label: '', render: o => key === 'PRIHVATANJE' && step.status !== 'ZATVOREN' && has('SLUZBENIK') ? h('div', { class: 'actions' },
        h('button', { class: 'small', onclick: () => form(`Ocjena ponude: ${o.supplier_name}`, [{ name: 'acceptable', label: 'Ponuda odgovara pozivu', type: 'checkbox', value: o.acceptable === 1 }, { name: 'assessment', label: 'Obrazloženje', type: 'textarea', required: true, value: o.assessment }],
          x => act(() => post(`/api/offers/${o.id}/assess`, x), 'Ocjena sačuvana').then(reload)) }, 'Ocijeni'),
        o.acceptable === 1 ? h('button', { class: `small ${o.id === c.selected_offer_id ? 'primary' : ''}`, onclick: () => form('Prihvatanje ponude', [{ name: 'value_for_money', label: 'Obrazloženje vrijednosti za novac', type: 'textarea', required: true, value: c.value_for_money, help: 'Npr. poređenje s informativnim cijenama s tržišta i procijenjenom vrijednošću.' }],
          x => act(() => post(`/api/cases/${id}/select`, { offer_id: o.id, ...x }), 'Ponuda izabrana').then(reload)) }, o.id === c.selected_offer_id ? '✓ Izabrana' : 'Izaberi') : null) : (o.id === c.selected_offer_id ? h('span', { class: 'badge ok' }, 'izabrana') : '') }],
    v.offers, { empty: 'Nema evidentiranih ponuda u ovom krugu' }));
    if (key === 'PRIHVATANJE') out.push(sel ? h('div', { class: 'alert ok' }, `Izabrana ponuda: ${sel.supplier_name}, ${kmT(sel.price_net)} bez PDV-a. Obrazloženje: ${c.value_for_money || '—'}`) : null, docBlock(v, 'ZABILJESKA_PONUDE', reload));
  }
  if (key === 'ZAKLJUCENJE') {
    const sel = v.offers.find(o => o.id === c.selected_offer_id);
    if (!v.contracts.length && has('SLUZBENIK')) out.push(h('button', { class: 'small primary', onclick: () => form('Ugovor / narudžbenica / račun', [
      { name: 'kind', label: 'Vrsta', type: 'select', required: true, value: v.item.contract_type?.toUpperCase().includes('RAČUN') ? 'RACUN' : 'UGOVOR', options: [{ value: 'UGOVOR', label: 'Ugovor' }, { value: 'NARUDZBENICA', label: 'Narudžbenica' }, { value: 'RACUN', label: 'Račun' }] },
      { name: 'contract_no', label: 'Broj' }, { name: 'signed_date', label: 'Datum zaključenja', type: 'date', required: true, value: today() },
      { name: 'valid_from', label: 'Važi od', type: 'date' }, { name: 'valid_to', label: 'Važi do', type: 'date' },
      { name: 'amount_net', label: 'Iznos bez PDV-a', type: 'km', required: true, value: sel?.price_net }, { name: 'vat', label: 'PDV (prazno = iz ponude)', type: 'km' },
      { name: 'attachment_id', label: 'Potpisani dokument', type: 'file', required: true, uploadFields: { case_id: id, entity: 'contracts' } }],
    x => act(() => post(`/api/cases/${id}/contract`, x), 'Zaključenje evidentirano; rezervacija oslobođena, obaveza knjižena').then(reload),
    { intro: `Izabrana ponuda: ${sel ? `${sel.supplier_name}, ${kmT(sel.price_net)}` : '—'}. Nema posebne odluke o izboru niti obavezne komisije kod direktnog sporazuma.` }) }, '+ Evidentiraj zaključenje'));
    out.push(contractsBlock(v, reload));
  }
  if (key === 'OBJAVA') {
    out.push(h('div', { class: 'alert info small' }, 'Objave se vrše ručno na portalu e-Nabavke. Aplikacija ne imitira portal i ne automatizuje prijavu. Status „objavljeno“ postoji tek nakon unosa stvarnog broja objave i dokaza.'),
      h('div', { class: 'actions' }, h('a', { class: 'btn small', href: 'https://next.ejn.gov.ba/', target: '_blank', rel: 'noopener' }, 'Otvori e-Nabavke ↗'),
        has('SLUZBENIK') ? h('button', { class: 'small primary', onclick: () => form('Objava na portalu – dokaz', [
          { name: 'kind', label: 'Vrsta objave', type: 'select', required: true, options: [{ value: 'IZVJESTAJ_DS', label: 'Izvještaj o direktnom sporazumu' }, { value: 'OSNOVNI_ELEMENTI', label: 'Osnovni elementi ugovora / izmjene (čl. 75(2))' }, { value: 'OSTALO', label: 'Ostalo' }] },
          { name: 'portal_no', label: 'Stvarni broj objave s portala', required: true }, { name: 'event_date', label: 'Datum objave', type: 'date', required: true, value: today() },
          { name: 'confirmation', label: 'Potvrda / korisnik na portalu' }, { name: 'attachment_id', label: 'Dokaz (PDF potvrde, snimak ekrana)', type: 'file', uploadFields: { case_id: id, entity: 'portal_events' } }],
        x => act(() => post(`/api/cases/${id}/portal`, x), 'Objava evidentirana').then(reload)) }, '+ Evidentiraj objavu') : null),
      table([{ label: 'Vrsta', key: 'kind' }, { label: 'Broj objave', key: 'portal_no' }, { label: 'Datum', render: p => dt(p.event_date) }, { label: 'Potvrda', key: 'confirmation' }], v.portal, { empty: 'Nema evidentiranih objava' }),
      docBlock(v, 'OBRAZAC_3', reload), contractsBlock(v, reload));
  }
  return h('div', {}, out);
}

function contractsBlock(v, reload) {
  if (!v.contracts.length) return h('div', { class: 'muted' }, 'Ugovor još nije evidentiran.');
  return v.contracts.map(k => {
    const amend = k.amendments.reduce((s, a) => s + a.amount, 0);
    return h('div', { class: 'card', style: 'margin-top:10px' },
      h('div', { class: 'actions' }, h('b', {}, `${k.kind} ${k.contract_no || ''}`), h('span', { class: `badge ${k.status === 'AKTIVAN' ? '' : k.status === 'ZAVRSEN' ? 'ok' : 'err'}` }, k.status), h('span', { class: 'muted' }, `${k.supplier_name} · ${dt(k.signed_date)} · ${kmT(k.amount_net)} bez PDV-a${amend ? ` + aneksi ${kmT(amend)}` : ''}`),
        k.attachment_id ? h('a', { href: '#', onclick: e => { e.preventDefault(); download(`/api/attachments/${k.attachment_id}`); } }, k.filename) : null, h('div', { style: 'flex:1' }),
        k.status === 'AKTIVAN' && has('SLUZBENIK', 'FINANSIJE') ? h('button', { class: 'small primary', onclick: () => form('Račun / isporuka', [{ name: 'invoice_no', label: 'Broj računa', required: true }, { name: 'invoice_date', label: 'Datum računa', type: 'date', required: true, value: today() },
          { name: 'delivery_date', label: 'Datum isporuke', type: 'date' }, { name: 'amount_net', label: 'Iznos bez PDV-a', type: 'km', required: true }, { name: 'attachment_id', label: 'Račun / otpremnica', type: 'file', uploadFields: { case_id: v.case.id, entity: 'invoices' } }, { name: 'note', label: 'Napomena' }],
        x => act(() => post(`/api/contracts/${k.id}/invoices`, x), 'Realizacija evidentirana').then(reload)) }, '+ Račun / isporuka') : null,
        k.status === 'AKTIVAN' && has('SLUZBENIK') ? h('button', { class: 'small', onclick: () => form('Aneks ugovora', [{ name: 'amount_net', label: 'Povećanje bez PDV-a', type: 'km', required: true }, { name: 'date', label: 'Datum aneksa', type: 'date', required: true, value: today() }, { name: 'reason', label: 'Zakonski osnov i razlog', type: 'textarea', required: true }, { name: 'attachment_id', label: 'Potpisani aneks', type: 'file', required: true, uploadFields: { case_id: v.case.id, entity: 'amendments' } }],
          x => act(() => post(`/api/contracts/${k.id}/amendments`, x), 'Aneks evidentiran').then(reload)) }, 'Aneks') : null,
        k.status !== 'RASKINUT' && has('SLUZBENIK') ? h('button', { class: 'small danger', onclick: () => form('Raskid ugovora', [{ name: 'reason', label: 'Razlog i osnov raskida', type: 'textarea', required: true }], x => act(() => post(`/api/contracts/${k.id}/terminate`, x), 'Ugovor raskinut; neiskorišteni dio oslobođen').then(reload)) }, 'Raskid') : null),
      table([{ label: 'Račun', key: 'invoice_no' }, { label: 'Datum', render: i => dt(i.invoice_date) }, { label: 'Isporuka', render: i => dt(i.delivery_date) }, { label: 'Bez PDV-a', num: true, render: i => km(i.amount_net) },
        { label: 'Sa PDV-om', num: true, render: i => km(i.amount_gross) }, { label: 'Plaćeno', num: true, render: i => km(i.payments.reduce((s, p) => s + p.amount_gross, 0)) },
        { label: '', render: i => h('div', { class: 'actions' }, has('FINANSIJE') ? h('button', { class: 'small', onclick: () => form('Plaćanje', [{ name: 'paid_date', label: 'Datum', type: 'date', required: true, value: today() }, { name: 'amount_gross', label: 'Iznos (bruto)', type: 'km', required: true, value: i.amount_gross - i.payments.reduce((s, p) => s + p.amount_gross, 0) }, { name: 'reference', label: 'Referenca / izvod' }],
          x => act(() => post(`/api/invoices/${i.id}/payments`, x), 'Plaćanje evidentirano').then(reload)) }, 'Plaćanje') : null,
          has('FINANSIJE') ? h('button', { class: 'small', onclick: () => form('Korekcija realizacije', [{ name: 'amount_net', label: 'Korekcija bez PDV-a (negativno = umanjenje)', type: 'km', required: true }, { name: 'reason', label: 'Razlog (npr. knjižno odobrenje)', required: true }],
            x => act(() => post(`/api/invoices/${i.id}/correct`, x), 'Korekcija knjižena').then(reload)) }, 'Korekcija') : null) }], k.invoices, { empty: 'Nema računa' }));
  });
}

function caseTabs(v, reload) {
  const tabs = {
    'Dokumenti': () => table([{ label: 'Dokument', key: 'title' }, { label: 'Verzija', render: d => `v${d.revision}` }, { label: 'Status', render: d => badge(DOC_STATUS, d.status) }, { label: 'Razlog', key: 'reason' },
      { label: 'SHA-256', render: d => h('code', { class: 'small', title: d.sha256 }, d.sha256.slice(0, 12) + '…') }, { label: 'Kreiran', render: d => dtt(d.created_at) },
      { label: '', render: d => h('button', { class: 'small', onclick: () => download(`/api/documents/${d.id}/download`) }, 'DOCX') }], v.documents),
    'Protokol': () => table([{ label: 'Smjer', key: 'direction' }, { label: 'Broj', key: 'protocol_no' }, { label: 'Datum', render: p => `${dt(p.entry_date)} ${p.entry_time || ''}` }, { label: 'Predmet', key: 'subject' }, { label: 'Dobavljač', key: 'supplier_name' }], v.protocol),
    'Rokovi': () => table([{ label: 'Rok', render: d => h('b', {}, dt(d.due_date)) }, { label: 'Opis', key: 'title' }, { label: 'Okidač', render: d => dt(d.trigger_date) }, { label: 'Osnov', key: 'article' },
      { label: 'Status', render: d => h('span', { class: `badge ${d.status === 'ISPUNJEN' ? 'ok' : d.status === 'OTKAZAN' ? 'grey' : d.due_date < today() ? 'err' : 'warn'}` }, d.status) }], v.deadlines),
    'Prilozi': () => table([{ label: 'Datoteka', render: a => h('a', { href: '#', onclick: e => { e.preventDefault(); download(`/api/attachments/${a.id}`); } }, a.filename) }, { label: 'Vrsta', key: 'entity' }, { label: 'Veličina', num: true, render: a => `${Math.ceil(a.size / 1024)} KB` },
      { label: 'SHA-256', render: a => h('code', { class: 'small', title: a.sha256 }, a.sha256.slice(0, 12) + '…') }, { label: 'Dodano', render: a => dtt(a.uploaded_at) }], v.attachments),
    'Finansije': () => table([{ label: 'Datum', render: l => dt(l.entry_date) }, { label: 'Vrsta', key: 'entry_type' }, { label: 'Iznos', num: true, render: l => km(l.amount) }, { label: 'Napomena', key: 'note' }], v.ledger),
    'Sve ponude': () => table([{ label: 'Krug', key: 'round' }, { label: 'Ponuđač', key: 'supplier_name' }, { label: 'Primljeno', render: o => dtt(o.received_at) }, { label: 'Cijena', num: true, render: o => km(o.price_net) }, { label: 'Odgovara', render: o => o.acceptable === 1 ? 'da' : o.acceptable === 0 ? 'ne' : '—' }, { label: 'Obrazloženje', key: 'assessment' }], v.allOffers),
    'Revizijski trag': async () => auditTable(await get(`/api/audit?entity_id=${v.case.id}`)),
  };
  const body = h('div'); const bar = h('div', { class: 'tabs' });
  const show = async name => { bar.querySelectorAll('button').forEach(b => b.classList.toggle('active', b.textContent === name)); body.replaceChildren(await tabs[name]()); };
  Object.keys(tabs).forEach(n => bar.append(h('button', { onclick: () => show(n) }, n)));
  show('Dokumenti');
  return h('div', { class: 'card' }, bar, body);
}

function checkDocDialog(caseId) {
  form('Provjera dokumenta prije odobravanja', [{ name: 'file', label: 'DOCX dokument (TD, nacrt ugovora, aneks…)', type: 'file', accept: '.docx', required: true, raw: true }], async x => {
    const fd = new FormData(); fd.append('file', x.file);
    const r = await act(() => api('POST', `/api/cases/${caseId}/check-document`, fd));
    modal('Rezultat provjere', h('div', {}, r.issues.length ? h('div', {}, r.issues.map(i => h('div', { class: `alert ${i.severity === 'greška' ? 'err' : 'warn'}` }, h('b', {}, i.type, ': '), i.text)))
      : h('div', { class: 'alert ok' }, 'Nisu pronađeni neskladi naziva, broja, godine, datuma ni iznosa.'),
    h('div', { class: 'small muted' }, `Pronađeno datuma: ${r.stats.dates}; godine: ${r.stats.years.join(', ') || '—'}. Automatska provjera ne zamjenjuje pažljiv pregled.`)), { wide: true });
  }, { submit: 'Provjeri', intro: 'Sistem traži nesklad naziva predmeta, broja predmeta, godine, datuma, iznosa i pojmova iz drugih stavki plana (npr. „mini bager“ u ugovoru za vozilo).' });
}

// ---------------- Protokol ----------------
async function protocolView(params) {
  const q = new URLSearchParams(params);
  const [list, suppliers] = await Promise.all([get(`/api/protocol?direction=${q.get('direction') || ''}`), get('/api/suppliers')]);
  const add = () => form('Novi unos u protokol', [
    { name: 'direction', label: 'Smjer', type: 'select', required: true, options: [{ value: 'ULAZ', label: 'Ulazni akt' }, { value: 'IZLAZ', label: 'Izlazni akt' }] },
    { name: 'protocol_no', label: 'Broj protokola', required: true, help: 'Broj se dodjeljuje prema internim pravilima kancelarijskog poslovanja – aplikacija ne izmišlja brojeve.' },
    { name: 'entry_date', label: 'Datum', type: 'date', required: true, value: today() }, { name: 'entry_time', label: 'Vrijeme', type: 'time' },
    { name: 'subject', label: 'Predmet akta', required: true }, { name: 'supplier_id', label: 'Pošiljalac / primalac', type: 'select', options: supplierOptions(suppliers) },
    { name: 'channel', label: 'Način', type: 'select', options: ['EMAIL', 'POSTA', 'LICNO', 'PORTAL'] }, { name: 'attachment_id', label: 'Sken akta', type: 'file', uploadFields: { entity: 'protocol' } }, { name: 'note', label: 'Napomena' }],
  v => act(() => post('/api/protocol', v), 'Upisano u protokol').then(render));
  return [pageHead('Protokol – ulazni i izlazni akti', null, has('PROTOKOL', 'SLUZBENIK') ? h('button', { class: 'primary', onclick: add }, '+ Unos') : null),
    h('div', { class: 'filters' }, sel('Smjer', [{ value: 'ULAZ', label: 'Ulaz' }, { value: 'IZLAZ', label: 'Izlaz' }], q.get('direction'), v => go(`#/protokol${v ? '?direction=' + v : ''}`))),
    h('div', { class: 'card' }, table([{ label: 'Smjer', render: p => h('span', { class: `badge ${p.direction === 'ULAZ' ? 'ok' : ''}` }, p.direction) }, { label: 'Broj', key: 'protocol_no' }, { label: 'Datum', render: p => `${dt(p.entry_date)} ${p.entry_time || ''}` },
      { label: 'Predmet akta', key: 'subject' }, { label: 'Predmet JN', render: p => p.case_id ? h('a', { href: `#/predmet/${p.case_id}` }, p.case_no) : '—' }, { label: 'Dobavljač', key: 'supplier_name' }, { label: 'Način', key: 'channel' },
      { label: 'Prilog', render: p => p.attachment_id ? h('a', { href: '#', onclick: e => { e.preventDefault(); download(`/api/attachments/${p.attachment_id}`); } }, 'otvori') : '' }], list))];
}

// ---------------- Rokovi i pravila ----------------
async function deadlinesView() {
  const [dls, rules, hol] = await Promise.all([get('/api/deadlines?status=OTVOREN'), get('/api/rules'), get('/api/holidays')]);
  const t = today();
  return [pageHead('Rokovi, matrica pravila i praznici', 'Svako pravilo ima član, izvor, verziju, okidač, broj dana i način računanja. Upozorenja 7/3/1 dan su preporučena podešavanja, ne zakonski rokovi.'),
    h('div', { class: 'card' }, h('h2', {}, 'Otvoreni rokovi'), table([{ label: 'Rok', render: d => h('b', { style: d.due_date < t ? 'color:var(--err)' : '' }, dt(d.due_date)) },
      { label: 'Upozorenje', render: d => { const n = Math.round((new Date(d.due_date) - new Date(t)) / 864e5); return h('span', { class: `badge ${n < 0 ? 'err' : n <= 1 ? 'err' : n <= 3 ? 'warn' : n <= 7 ? '' : 'grey'}` }, n < 0 ? `kasni ${-n} d` : n === 0 ? 'danas' : `za ${n} d`); } },
      { label: 'Opis', key: 'title' }, { label: 'Predmet', render: d => d.case_id ? h('a', { href: `#/predmet/${d.case_id}` }, d.case_no) : '—' }, { label: 'Okidač', render: d => dt(d.trigger_date) }, { label: 'Osnov', key: 'article' },
      { label: '', render: d => has('SLUZBENIK') ? h('button', { class: 'small', onclick: () => form('Rok ispunjen', [{ name: 'note', label: 'Stvarni događaj (slanje, dostava, objava…)', required: true }], x => act(() => post(`/api/deadlines/${d.id}/done`, x), 'Rok zatvoren').then(render)) }, 'Ispunjeno') : '' }], dls, { empty: 'Nema otvorenih rokova' })),
    h('div', { class: 'card' }, h('h2', {}, 'Matrica pravila'), h('div', { class: 'alert warn small' }, 'Projekt prikazuje predložena pravila. Prije produkcijske upotrebe odgovorna osoba mora potvrditi svako pravilo. Izmjena propisa = nova verzija pravila s datumom primjene (stara ostaje za ranije predmete).'),
      table([{ label: 'Vrsta', key: 'kind' }, { label: 'Pravilo', key: 'name' }, { label: 'Vrijednost', num: true, render: r => r.kind === 'PRAG' ? kmT(r.value) : `${r.days} d (${r.calc?.toLowerCase()})` },
        { label: 'Okidač', key: 'trigger_event' }, { label: 'Član / izvor', render: r => h('div', {}, r.article, h('div', { class: 'small muted' }, r.source)) }, { label: 'Verzija', render: r => `${r.version} od ${dt(r.valid_from)}` },
        { label: 'Potvrda', render: r => r.approved_at ? h('span', { class: 'badge ok' }, `${r.approved_name} ${dt(r.approved_at)}`) : has('ADMIN', 'DIREKTOR', 'SLUZBENIK') ? h('button', { class: 'small', onclick: () => form(`Potvrda pravila: ${r.name}`, [{ name: 'confirm', label: 'Potvrđujem da je pravilo provjereno u odnosu na važeći ZJN, podzakonske akte i Pravilnik', type: 'checkbox' }, { name: 'note', label: 'Napomena / ko je pravno provjerio' }],
          x => act(() => post(`/api/rules/${r.id}/approve`, x), 'Pravilo potvrđeno').then(render)) }, 'Potvrdi') : h('span', { class: 'badge warn' }, 'nepotvrđeno') },
        { label: '', render: r => has('ADMIN', 'SLUZBENIK') ? h('button', { class: 'small', onclick: () => form(`Nova verzija: ${r.name}`, [{ name: 'version', label: 'Verzija', required: true }, { name: 'valid_from', label: 'Datum primjene', type: 'date', required: true },
          { name: 'source', label: 'Pravni izvor (npr. SG BiH br.)', required: true }, { name: 'article', label: 'Član', value: r.article }, r.kind === 'PRAG' ? { name: 'value', label: 'Prag (KM bez PDV-a)', type: 'km', value: r.value } : { name: 'days', label: 'Broj dana', type: 'number', value: r.days }],
        x => act(() => post(`/api/rules/${r.id}/version`, { ...x, days: x.days != null ? +x.days : undefined }), 'Nova verzija pravila').then(render)) }, 'Nova verzija') : '' }], rules)),
    h('div', { class: 'card' }, h('h2', {}, 'Kalendar praznika'), h('div', { class: 'help', style: 'margin-bottom:8px' }, 'Unesite i vjerske praznike koji su neradni za organ (datumi se mijenjaju svake godine). Rok koji pada na neradni dan pomjera se na prvi radni dan.'),
      has('ADMIN', 'SLUZBENIK') ? h('button', { class: 'small', onclick: () => form('Praznik', [{ name: 'date', label: 'Datum', type: 'date', required: true }, { name: 'name', label: 'Naziv', required: true }], x => act(() => post('/api/holidays', x), 'Dodano').then(render)) }, '+ Praznik') : null,
      table([{ label: 'Datum', render: x => dt(x.date) }, { label: 'Naziv', key: 'name' }], hol.filter(x => x.date.startsWith(String(S.year)))))];
}

// ---------------- Predlošci ----------------
async function templatesView() {
  const list = await get('/api/templates');
  const add = () => form('Uvoz službenog predloška (DOCX)', [
    { name: 'code', label: 'Kod predloška', type: 'select', required: true, options: [...new Set(list.map(t => t.code))].map(c => ({ value: c, label: c })) },
    { name: 'name', label: 'Naziv', required: true }, { name: 'version', label: 'Verzija', required: true }, { name: 'valid_from', label: 'Važi od', type: 'date', required: true, value: today() },
    { name: 'source', label: 'Izvor (npr. Pravilnik 2024, Obrazac 4)' }, { name: 'approved_by', label: 'Odobrio (ime i funkcija) – bez ovoga predložak ostaje privremen' },
    { name: 'file', label: 'DOCX predložak', type: 'file', accept: '.docx', required: true, raw: true }],
  async v => {
    const fd = new FormData(); for (const [k, x] of Object.entries(v)) if (x != null) fd.append(k, x);
    const r = await act(() => api('POST', '/api/templates', fd));
    toast(`Predložak uvezen. Polja: ${r.tags.join(', ')}`, 'ok'); render();
  }, { intro: 'U Wordu u službeni obrazac upišite polja u vitičastim zagradama, npr. {predmet_naziv}, {predmet_id}, {specifikacija}, {procijenjena_vrijednost}. Ponavljajući redovi tabele: {#trziste}{dobavljac} … {cijena}{/trziste} ili {#ponude} … {/ponude}. Preuzmite postojeći predložak kao primjer.' });
  return [pageHead('Biblioteka predložaka', 'Predlošci imaju vrstu postupka, verziju, datum važenja, izvor i oznaku obaveznih polja. Nacrt se ne smije označiti kao odobren ili objavljen.', has('SLUZBENIK', 'ADMIN') ? h('button', { class: 'primary', onclick: add }, '⇪ Uvezi službeni predložak') : null),
    h('div', { class: 'card' }, table([{ label: 'Kod', key: 'code' }, { label: 'Naziv', key: 'name' }, { label: 'Verzija', key: 'version' }, { label: 'Važi od', render: t => dt(t.valid_from) },
      { label: 'Izvor / odobrio', render: t => [t.source, t.approved_by].filter(Boolean).join(' · ') }, { label: 'Status', render: t => t.provisional ? h('span', { class: 'badge warn' }, 'privremeni') : h('span', { class: 'badge ok' }, 'službeni') },
      { label: 'Obavezna polja', render: t => h('span', { class: 'small' }, JSON.parse(t.required_fields).join(', ')) },
      { label: '', render: t => h('button', { class: 'small', onclick: () => download(`/api/templates/${t.id}/download`) }, 'Preuzmi') }], list))];
}

// ---------------- Revizijski trag ----------------
function auditTable(rows) {
  return table([{ label: 'Vrijeme', render: a => dtt(a.at) }, { label: 'Korisnik', key: 'username' }, { label: 'Radnja', render: a => h('span', { class: 'badge grey' }, a.action) }, { label: 'Entitet', key: 'entity' },
    { label: 'Razlog', key: 'reason' }, { label: 'Detalji', render: a => (a.after_json || a.before_json) ? h('details', {}, h('summary', { class: 'small muted' }, 'prikaži'), h('pre', { class: 'small', style: 'white-space:pre-wrap;max-width:520px' }, a.before_json ? `PRIJE: ${a.before_json}\n` : '', a.after_json ? `POSLIJE: ${a.after_json}` : '')) : '' }], rows);
}
async function auditView(params) {
  const q = new URLSearchParams(params);
  const rows = await get(`/api/audit?action=${encodeURIComponent(q.get('action') || '')}&entity=${q.get('entity') || ''}&limit=500`);
  return [pageHead('Revizijski trag', 'Svaka izmjena: korisnik, radnja, vrijeme, prethodno i novo stanje, razlog. Trag se ne može mijenjati ni brisati (ni administrator).'),
    h('div', { class: 'filters' }, h('input', { placeholder: 'Radnja (npr. PRIJAVA, UGOVOR)', value: q.get('action') || '', onchange: e => go(`#/revizija?action=${encodeURIComponent(e.target.value)}`) })),
    h('div', { class: 'card' }, auditTable(rows))];
}

// ---------------- Administracija ----------------
async function adminView() {
  if (!has('ADMIN')) return [pageHead('Administracija'), h('div', { class: 'alert warn' }, 'Potrebna je uloga administratora.')];
  const [users, settings, backups, depts] = await Promise.all([get('/api/users'), get('/api/settings'), Promise.resolve(null), get('/api/departments')]);
  const roleOpts = Object.entries(S.roles).map(([value, label]) => ({ value, label }));
  const addUser = () => form('Novi korisnik', [{ name: 'full_name', label: 'Ime i prezime', required: true }, { name: 'username', label: 'Korisničko ime', required: true },
    { name: 'password', label: 'Početna lozinka (min. 10 znakova)', type: 'password', required: true }, { name: 'department_id', label: 'Služba', type: 'select', options: depts.map(d => ({ value: d.id, label: d.name })) },
    { name: 'roles', label: 'Uloge', type: 'multi', options: roleOpts }], v => act(() => post('/api/users', v), 'Korisnik kreiran').then(render));
  const editUser = u => form(`Korisnik: ${u.full_name}`, [{ name: 'roles', label: 'Uloge', type: 'multi', options: roleOpts, value: u.roles.split(',') }, { name: 'active', label: 'Aktivan', type: 'checkbox', value: !!u.active },
    { name: 'password', label: 'Nova lozinka (prazno = bez promjene)', type: 'password' }], v => act(() => patch(`/api/users/${u.id}`, { ...v, password: v.password || undefined }), 'Sačuvano').then(render));
  return [pageHead('Administracija', 'Korisnici i tehnička konfiguracija. Administrator ne može brisati tragove.'),
    h('div', { class: 'card' }, h('div', { class: 'page-head' }, h('h2', {}, 'Korisnici'), h('div', { class: 'spacer' }), h('button', { class: 'primary small', onclick: addUser }, '+ Korisnik'),
      h('button', { class: 'small', onclick: () => form('Nova služba', [{ name: 'name', label: 'Naziv službe', required: true }], v => act(() => post('/api/departments', v), 'Dodano').then(render)) }, '+ Služba')),
    table([{ label: 'Ime', key: 'full_name' }, { label: 'Korisničko ime', key: 'username' }, { label: 'Uloge', render: u => u.roles.split(',').map(r => h('span', { class: 'badge', style: 'margin-right:4px' }, r)) },
      { label: 'Status', render: u => u.active ? h('span', { class: 'badge ok' }, 'aktivan') : h('span', { class: 'badge grey' }, 'neaktivan') }], users, { onRow: editUser })),
    h('div', { class: 'card' }, h('h2', {}, 'Podaci o organu'), h('div', { class: 'kv' }, 'Naziv', settings.naziv_organa, 'Adresa', settings.adresa_organa, 'PDF izvoz', settings.pdf ? 'dostupan (LibreOffice)' : 'nije dostupan – instalirajte LibreOffice'),
      h('button', { class: 'small', style: 'margin-top:8px', onclick: () => form('Podaci o organu', [{ name: 'naziv_organa', label: 'Naziv', value: settings.naziv_organa }, { name: 'adresa_organa', label: 'Adresa', value: settings.adresa_organa }], v => act(() => patch('/api/settings', v), 'Sačuvano').then(render)) }, 'Izmijeni')),
    h('div', { class: 'card' }, h('h2', {}, 'Rezervne kopije'), h('div', { class: 'alert info small' }, 'Kopija sadrži bazu i sve priloge, šifrovana je lozinkom (AES-256). Kopija se preuzima na vaš računar; čuvajte je i na drugom mjestu (USB, mreža). Redovno pokrenite „Probni povrat“ – kopija koja nije testirana nije kopija. Lozinku zapišite na sigurno mjesto: bez nje se kopija ne može vratiti.'),
      h('div', { class: 'actions' },
        h('button', { class: 'primary small', onclick: () => form('Nova rezervna kopija', [{ name: 'password', label: 'Lozinka za šifrovanje (min. 10 znakova)', type: 'password', required: true }], async v => {
          download('/api/backups', { method: 'POST', headers: { 'X-Requested-With': 'kjn', 'Content-Type': 'application/json' }, body: JSON.stringify(v) });
          toast('Kopija se priprema i preuzima na ovaj računar (.kjnb).', 'ok');
        }) }, '⇩ Napravi i preuzmi kopiju'),
        h('button', { class: 'small', onclick: () => form('Probni povrat (provjera kopije)', [{ name: 'file', label: 'Datoteka kopije (.kjnb)', type: 'file', accept: '.kjnb', required: true, raw: true }, { name: 'password', label: 'Lozinka kopije', type: 'password', required: true }], async v => {
          const fd = new FormData(); fd.append('file', v.file); fd.append('password', v.password);
          const r = await act(() => api('POST', '/api/backups/test', fd));
          modal('Rezultat probnog povrata', h('div', {}, h('div', { class: `alert ${r.ok ? 'ok' : 'err'}` }, r.ok ? 'Kopija je ispravna i može se vratiti.' : 'Kopija NIJE ispravna!'),
            h('div', { class: 'kv' }, 'Kreirana', dtt(r.created_at), 'Datoteka u kopiji', r.files, ...Object.entries(r.counts).flat()), r.bad.length ? h('ul', {}, r.bad.map(x => h('li', {}, x))) : null));
        }) }, 'Probni povrat'))),
  ];
}

// ---------------- Pomoć ----------------
function helpView() {
  const step = (t, ...p) => h('div', { class: 'card' }, h('h2', {}, t), p.map(x => h('p', {}, x)));
  return [pageHead('Pomoć u radu'),
    step('1. Plan', 'Kreirajte plan za godinu, pa uvezite Excel (Plan → Uvoz iz Excela). Mapirajte kolone, provjerite greške i ukupne iznose. Objavljeni plan s portala uvezite kao „dokaz / objavljeni plan“ da bi razlike bile vidljive (Verzije i poređenje).'),
    step('2. Finansije i istovrsnost', 'Finansije unose konta iz finansijskog plana i potvrđuju raspoloživost. Službenik formira grupe istovrsnih nabavki uz obrazloženje i svrstava stavke u grupe (kartica stavke → Izmijeni).'),
    step('3. Direktni sporazum', 'Na stavci s direktnim sporazumom kliknite „Pokreni predmet“. Aplikacija vodi kroz 7 koraka: priprema, provjera tržišta (Obrazac 4), poziv (Obrazac 5, rok 3 dana), prijem ponuda, prihvatanje (zabilješka čl. 13(6)), zaključenje i objava. Korak se zatvara tek kada su ispunjeni svi uslovi i priloženi dokazi.'),
    step('4. Dokumenti', 'Dokumenti se generišu iz podataka predmeta. Nacrt → Finalizuj (zamrzava verziju) → Priloži potpisani sken. Službene obrasce iz Pravilnika uvezite u „Predlošci“. „Provjeri dokument“ na predmetu otkriva nesklad godina, brojeva, naziva i iznosa u TD-u ili nacrtu ugovora.'),
    step('5. Važno', 'Aplikacija ne izmišlja protokolarne brojeve, ne generiše izjave bez dokaza i ne označava ništa objavljenim bez stvarnog broja objave s portala e-Nabavke. Pravila (pragovi i rokovi) su predložena – potvrdite ih u „Rokovi i pravila“. MVP 1 pokriva direktni sporazum; konkurentski i otvoreni postupak, komisija i bodovanje dolaze u MVP 2.')];
}

// ---------------- Ruter ----------------
function go(hash) { if (location.hash === hash) render(); else location.hash = hash; }
const ROUTES = {
  '': dashboardView, plan: planView, stavka: itemView, uvoz: importView, verzije: versionsView, finansije: financeView, istovrsnost: groupsView,
  dobavljaci: suppliersView, predmeti: casesView, predmet: caseView, protokol: protocolView, rokovi: deadlinesView, predlosci: templatesView,
  revizija: auditView, admin: adminView, pomoc: helpView,
};
let renderSeq = 0;
async function render() {
  const seq = ++renderSeq;
  if (!S.me) {
    try { const me = await get('/api/me'); S.me = me.user; S.roles = me.roles; S.org = me.org; }
    catch { return loginView(); }
  }
  const [path, query] = (location.hash.slice(1) || '/').split('?');
  const [, name = '', arg] = path.split('/');
  const view = ROUTES[name] || dashboardView;
  try {
    const content = await view(arg && !query ? arg : (arg || Object.fromEntries(new URLSearchParams(query || ''))), Object.fromEntries(new URLSearchParams(query || '')));
    if (seq !== renderSeq) return;
    const scroll = window.scrollY;
    $app.replaceChildren(layout(content));
    window.scrollTo(0, scroll);
  } catch (e) {
    if (seq !== renderSeq || !S.me) return;
    $app.replaceChildren(layout([pageHead('Greška'), h('div', { class: 'alert err' }, e.message)]));
  }
}
window.addEventListener('hashchange', () => { window.scrollTo(0, 0); render(); });
render();
