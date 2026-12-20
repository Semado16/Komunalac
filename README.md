# Komunalac JN PRO

Interna web aplikacija za javne nabavke JP „Komunalac“ d.d. Gradačac. Vodi službenika od plana do realizacije predmeta,
priprema dokumente, prati novac i rokove i čuva revizijski trag.

> Aplikacija ne zamjenjuje portal e-Nabavke niti stručnu i pravnu kontrolu. Pragovi i rokovi su **predložena pravila**:
> prije produkcijske upotrebe odgovorna osoba ih mora potvrditi (meni „Rokovi i pravila“), a privremene predloške treba
> zamijeniti službenim obrascima iz Pravilnika (meni „Predlošci“).

## Šta je urađeno (MVP 1)

| Modul | Sadržaj |
|---|---|
| Plan | Uvoz XLSX uz mapiranje kolona i pregled grešaka; preskakanje zaglavlja i zbirnih redova; bez dupliranja (ključ: kategorija + R.br.); verzije sa snimkom i originalnom datotekom; poređenje verzija (npr. Excel i portal); izmjene samo uz razlog/osnov i istoriju stara → nova vrijednost; usvajanje i objava plana |
| Finansije | Konta finansijskog plana i potvrda računovodstva; po stavci: planirano, rezervisano, ugovoreno, realizovano, plaćeno, slobodno, preostalo za isporuku; iznosi u feninzima; neto, PDV i bruto se vode odvojeno |
| Istovrsnost | Grupe uz obrazloženje i potvrdu; automatska provjera pragova (DS 6.000 / 10.000, konkurentski 50.000 / 80.000) |
| Direktni sporazum | 7 vođenih koraka (priprema, tržište, poziv, prijem, prihvatanje, zaključenje, objava); korak se zatvara tek kada su ispunjeni uslovi i postoje dokazi; ponovljeni poziv; poništenje; ugovor, računi, plaćanja, aneks, korekcija, raskid |
| Dokumenti | DOCX predlošci s poljima (Obrazac 3, 4, 5 i zabilješka čl. 13(6)); kontrola obaveznih polja; nacrt → finalizovan (SHA-256) → potpisani sken; uvoz službenih predložaka s verzijom i datumom važenja; PDF preko LibreOffice-a; provjera konzistentnosti TD-a i ugovora (godine, brojevi, nazivi, iznosi, „mini bager“) |
| Protokol | Ulazni i izlazni akti; broj unosi protokol (aplikacija ga ne izmišlja) |
| Rokovi | Verzionirana matrica pravila (član, izvor, okidač, dani, način računanja); praznici; pomjeranje na radni dan; upozorenja |
| e-Nabavke | Link na portal i unos stvarnog broja objave i dokaza; bez automatizacije portala |
| Sigurnost | Prijava (scrypt), uloge, zaključavanje nakon 30 min neaktivnosti i nakon 5 neuspješnih prijava, CSRF zaštita, nepromjenjiv revizijski trag (zaštićen u bazi), SHA-256 za svaki prilog |
| Arhiva | Izvoz kompletnog spisa predmeta (ZIP) za revizora; šifrovane rezervne kopije (AES-256-GCM) i probni povrat |
| Obuka | Zaseban folder sa simuliranim podacima, odvojen od stvarnih evidencija |

**Dolazi u MVP 2:** konkurentski i otvoreni postupak, komisija i izjave, tehnički redovi i bodovanje, odluke i žalbe, TD predlošci.
**MVP 3:** LOT-ovi, okvirni sporazumi, posebni postupci, e-aukcija, izvještaji, napredni izvještaji.

## Objava na Vercelu

Aplikacija koristi bazu **PostgreSQL**. Na Vercelu se baza dodaje jednom, a zatim se svaka objava sa GitHuba automatski povezuje s njom.

1. Vercel → projekat **komunalac** → **Storage** → **Create Database** → **Neon (Postgres)** → povežite s projektom.
   Vercel sam doda varijablu `DATABASE_URL`.
2. Vercel → **Settings → Environment Variables** → dodajte `KJN_SETUP_TOKEN` = dugačak tajni kod (npr. 20+ nasumičnih znakova).
   Bez ovog koda niko ne može kreirati prvi (administratorski) nalog na javnoj adresi.
3. **Deployments → Redeploy** (ili novi push na GitHub).
4. Otvorite adresu aplikacije, upišite kod iz koraka 2 i kreirajte prvi nalog. Ostale korisnike dodaje administrator.

Šta se čuva gdje: sve evidencije **i sve datoteke** (prilozi, dokumenti, predlošci) su u bazi. Na Vercelu nema lokalnog diska.

Ograničenja Vercela:
- jedan upload ili preuzimanje može imati najviše oko **4,5 MB** (veće skenove smanjite ili podijelite);
- **PDF izvoz** nije dostupan (nema LibreOffice) – preuzmite DOCX i odštampajte u PDF;
- rezervna kopija preko aplikacije radi do ~4 MB; veću napravite skriptom (vidi niže).

## Lokalno pokretanje

Potreban je **Node.js 22 ili noviji** (https://nodejs.org). Bez `DATABASE_URL` aplikacija koristi ugrađeni Postgres (PGlite)
u folderu `data/pg`, pa nije potrebna nikakva dodatna instalacija. Sa `DATABASE_URL` radi nad istom bazom kao Vercel.

```powershell
npm install
npm start
```

Otvorite http://localhost:3000. Pri prvom pokretanju kreirate prvi nalog (administrator i službenik). Podaci se čuvaju u folderu `data/pg`.

Podešavanja: `node server.js --port=3000 --data=data --host=127.0.0.1` (ili varijable `KJN_PORT`, `KJN_DATA_DIR`, `KJN_HOST`).

### Režim obuke (simulirani podaci)

```powershell
node scripts/demo.js demo-data
node server.js --data=demo-data --port=3001
```

Pristupni podaci za obuku nalaze se u `demo-data/PRISTUP_OBUKA.txt`. Obuka nikad ne dira stvarni folder `data/`.

### PDF

Lokalno: za izvoz u PDF instalirajte besplatni LibreOffice. Aplikacija ga sama pronalazi (ili putanju zadajte u `SOFFICE_PATH`). Na Vercelu PDF izvoz nije dostupan.

### Rezervne kopije i povrat

U meniju „Administracija → Rezervne kopije“ napravite šifrovanu kopiju (AES-256, sve tabele i sve datoteke); ona se preuzima
na vaš računar. „Probni povrat“ provjerava preuzetu kopiju (lozinka, SHA-256 svake datoteke). Lozinku čuvajte na sigurnom mjestu.

Kopija iz komandne linije (npr. velike baze na Neonu; `DATABASE_URL` kopirate iz Vercel postavki):

```powershell
$env:KJN_BACKUP_PASSWORD = "lozinka-kopije"; $env:DATABASE_URL = "postgres://..."; node scripts/backup.js kopije
```

Povrat u novu, praznu bazu (lokalni folder ili prazna Postgres baza preko `DATABASE_URL`):

```powershell
$env:KJN_BACKUP_PASSWORD = "lozinka-kopije"; node scripts/restore.js kopije\kopija.kjnb data-vraceno
```

### Rad u mreži

Lokalno aplikacija radi samo na ovom računaru (`127.0.0.1`). Za pristup s drugih računara koristite Vercel objavu (HTTPS je uključen)
ili lokalni server s `--host=0.0.0.0` **isključivo iza HTTPS-a**. Ako je `KJN_SETUP_TOKEN` postavljen, i lokalno se traži pri kreiranju prvog naloga.

## Testovi

```powershell
npm test
```

Testovi se izvršavaju na ugrađenom Postgresu (isti SQL kao na Neonu) i pokrivaju scenarije prihvata iz specifikacije: uvoz (isti R.br. u Robama i Uslugama, ponovni uvoz, duplikati),
Robe 2 (6.000 → rezervacija → ugovor 5.400 → slobodno 600 → isporuka 2.000 → preostalo 3.400), Usluge 28 i istovrsnost
preko 10.000 KM, zakašnjela ponuda, ponovljeni poziv, poništenje, raskid i korekcija, kontrola TD-a za vozilo, nepromjenjiv
revizijski trag i povrat rezervne kopije.

## Struktura

```
server.js            lokalno pokretanje
api/index.js         ulaz za Vercel (serverska funkcija za /api)
vercel.json          Vercel podešavanja (public/ kao web, /api/* u funkciju)
src/db.js            PostgreSQL / PGlite, šema i migracije
src/core.js          novac, revizijski trag, finansijska kontrola, pragovi, rokovi
src/importer.js      uvoz plana, verzije, poređenje
src/cases.js         predmeti i tok direktnog sporazuma
src/documents.js     generator dokumenata i provjera konzistentnosti
src/docgen.js        DOCX predlošci, PDF
src/auth.js          prijava i uloge
src/storage.js       datoteke u bazi (SHA-256)
src/backup.js        šifrovane kopije i povrat
src/app.js           REST API
public/              web sučelje
scripts/             obuka, kopija i povrat
test/                automatizovani testovi
```

Polja dostupna u predlošcima: `naziv_organa, adresa_organa, datum, broj_protokola, predmet_naziv, predmet_id, godina, plan_oznaka,
cpv, vrsta_postupka, procijenjena_vrijednost, specifikacija, sluzbenik, poziv_poslan, rok_ponude, nacin_dostave, kontakt, primalac,
prijedlog, obrazlozenje_vzn, izabrani_ponudjac, ugovor_vrsta, ugovor_broj, ugovor_datum, ugovor_neto, ugovor_bruto`, a ponavljajući
redovi su `{#trziste}{dobavljac}{izvor}{datum}{cijena}{dokaz}{/trziste}` i
`{#ponude}{dobavljac}{primljeno}{blagovremena}{neto}{pdv}{bruto}{prihvatljiva}{ocjena}{/ponude}`.
