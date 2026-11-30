## What I verified and how to use it

All findings below were checked against primary sources on **2026‑11‑30** (the live cycle is 2027 entry for UK/IE/NL/SE/FI/DE‑WiSe 2027‑28, 2027 intake for US/CA/AU/FR). Amounts and dates are annual and must be stored with an `effectiveYear`. Nothing here was inferred from Bachelorsportal.

**Grading used in the tables**
- **D** = deterministic: computable from student profile + a versioned rule table, no page fetch, no AI.
- **H** = hybrid: deterministic *class* (e.g. “international fee status”, “needs Studienkolleg”) but the exact number/wording is on the programme page.
- **P** = per‑programme extraction only (official page, quote + link + date).

---

## 1. Cross‑cutting facts that drive the design

1. **Fee status is a function of nationality *and* residence history, not nationality alone.** UK home status requires settled status + 3 years’ ordinary residence; Irish free fees require 3 of the last 5 years in EEA/CH/UK; NL statutory fee requires EU/EEA/CH/Suriname nationality *or* a qualifying permit; Sweden/Finland exempt EU/EEA/CH and certain permit holders. The profile therefore needs: nationality, country of residence, **years resident there**, prior degree level, and (for UK/IE) immigration status.
2. **“Free” has no single meaning.** Only Germany (most states, public HEIs) and the Nordics (for EU/EEA) are genuinely €0. France/Spain/Italy/Ireland are “low fee”, not free. The finder’s free/not‑free filter must be computed per student, not read from BP’s label.
3. **Recognition is the only place a real machine‑readable database exists** (Germany’s anabin, plus Italy’s Annex 1 PDF and Spain’s UNEDasiss country rules). Everywhere else, recognition is institution‑assessed, with paid comparability services (ENIC, CEP, WES/IQAS, CIMEA) used only when needed.
4. **Language requirements split cleanly into two layers:** a *visa floor* (national, deterministic, with nationality/exemption lists) and an *admission requirement* (per programme, P). Do not conflate them — Ireland’s visa floor is IELTS 5.0 while the college may demand 6.5.
5. **Application routes are national and stable** (UCAS, CAO, Studielink, uni‑assist, Parcoursup, Universitaly, universityadmissions.se, Studyinfo, UAC, OUAC, Common App), but **deadlines are per programme/intake** except the published national equal‑consideration dates.

---

## 2. Per‑country tables

### United States
| Item | Finding | Src |
|---|---|---|
| Fees | No national fee rule. Public universities charge non‑resident/out‑of‑state rates; an **F‑1 holder is not eligible for in‑state tuition**; private universities charge one rate. Internationals are not eligible for US federal aid. → **D** fee class (non‑resident), **P** amount | [UIUC residency FAQ Q29](https://www.uaps.uillinois.edu/student_programs/residency_information/faq_about_in-state_and_out-of-state_residency); [DHS financial ability](https://studyinthestates.dhs.gov/students/prepare/financial-ability) |
| Recognition | US high‑school diploma is direct. IB/AP are admission/credit assets decided by each university. Foreign secondary diplomas usually need a **NACES member evaluation** (WES etc.). No free national DB. **H/P** | [NACES](https://www.naces.org/); [WES](https://www.wes.org/ca/) |
| Route / dates | Common App / Coalition / direct. Typical EA/ED 1 Nov, RD 1–15 Jan, rolling after. **D** platform, **P** dates | Common App (per university) |
| Language | TOEFL/IELTS/Duolingo thresholds set by each university; exemptions for US citizens/PRs and English‑medium schooling are institutional. No federal admission rule. **P** | — |
| Visa | F‑1: I‑20 + SEVIS fee + proof of funds covering tuition and living costs; no federal aid. **D** | [SEVIS financial ability](https://studyinthestates.dhs.gov/students/prepare/financial-ability) |
| Determinism | Fee class D; everything numeric P. College Scorecard is institution‑level only, not programme fees. | — |

### United Kingdom
| Item | Finding | Src |
|---|---|---|
| Fees | **Home vs overseas** is residence‑based: settled in the UK + ordinarily resident for 3 years before the first day of the academic year; EU/EEA/Swiss nationals need EUSS settled/pre‑settled status; Irish citizens treated as settled. Home fee cap £9,790 (2026/27), £10,050 (2027/28); overseas fees uncapped, set by provider. **D** status, **P** amount | [Commons Library CBP‑10708](https://commonslibrary.parliament.uk/research-briefings/cbp-10708/); [UKCISA categories](https://www.ukcisa.org.uk/student-advice/fees/full-list-of-categories-for-he-in-england/) |
| Recognition | IB/AP accepted; UCAS tariff and programme requirements decide. Foreign qualifications: UK ENIC comparability (paid, not an admission DB). **H/P** | [UCAS](https://www.ucas.com/); [UK ENIC](https://www.enic.org.uk/) |
| Route / dates | UCAS. 2027 entry: 15 Oct 2026 (Oxbridge/medicine), **13 Jan 2027** equal consideration, 30 Jun 2027 final, Clearing from 2 Jul. **D** | [UCAS dates](https://www.ucas.com/applying/applying-to-university/dates-and-deadlines-for-uni-applications) |
| Language | Student visa: CEFR **B2** at degree level; SELT or HEP self‑assessment; exemption for nationals of a fixed list (US, Canada, Ireland, Australia, NZ, Malta, Caribbean states, UK) and for degrees taught in English (Ecctis code). **D** exemption list, **P** score | [GOV.UK knowledge of English](https://www.gov.uk/student-visa/knowledge-of-english) |
| Visa | Student visa: CAS, maintenance funds, IHS. **D** | GOV.UK |
| Determinism | Fee status and English exemption are excellent rule‑table material. Fees/deadlines P. | — |

### Canada
| Item | Finding | Src |
|---|---|---|
| Fees | International rates set by province/institution; no in‑state rate for study‑permit holders. Average international UG ≈ CAD 41,746/yr (2026). **D** class, **P** amount | [EduCanada costs](https://www.educanada.ca/programs-programmes/education_cost-cout_education.aspx?lang=eng) |
| Recognition | Provincial/institutional. IB/AP accepted with transfer credit; foreign credentials often need **WES/IQAS ECA**. No national DB. **P** | [WES](https://www.wes.org/ca/) |
| Route / dates | Ontario: OUAC 101/105 — Group A deadline **15 Jan 2027**; other provinces direct, Jan–Mar. **D** platform, **P** dates | [OUAC deadlines](https://www.ouac.on.ca/deadlines) |
| Language | Set by institution (IELTS/TOEFL/Duolingo); exemptions by citizenship/English‑medium schooling are institutional. Study permit has **no** language requirement. **P** | — |
| Visa | Study permit (CAD 150) + **PAL/TAL** (from 1 Jan 2026 master’s/doctoral at public DLIs are exempt); proof of funds ≈ CAD 23,000 living + tuition. **D** | [Study permit](https://www.canada.ca/en/immigration-refugees-citizenship/services/study-canada/study-permit.html); [PAL](https://www.canada.ca/en/immigration-refugees-citizenship/services/study-canada/study-permit/get-documents/provincial-attestation-letter.html) |
| Determinism | Fee class + PAL rule D; amounts/dates P. | — |

### Australia
| Item | Finding | Src |
|---|---|---|
| Fees | International fees set by provider and published per CRICOS course; domestic CSP irrelevant to internationals. **P** (but CRICOS CSV is free) | [Study Australia costs](https://www.studyaustralia.gov.au/en/life-in-australia/living-and-education-costs); [CRICOS CSV](https://data.gov.au/data/dataset/cricos) |
| Recognition | IB accepted (state ATAR conversion), AP accepted by universities; foreign secondary assessed by provider; Country Education Profiles are a paid subscription. **H/P** | Dept of Education CEP |
| Route / dates | UAC (NSW/ACT) or direct; international rounds monthly; main deadlines Dec–Feb for Feb start; Feb/Jul intakes. **P** | [UAC key dates](https://uac.edu.au/key-dates/) |
| Language | Student visa requires evidence of English (standard stream ≈ IELTS 6.0 / PTE 50), with passport‑holder exemptions (UK, US, Canada, NZ, Ireland) and 5‑years‑English‑schooling exemptions; provider may require higher. **D** exemption class, **P** score | [Home Affairs subclass 500](https://immi.homeaffairs.gov.au/visas/getting-a-visa/visa-listing/student-500) |
| Visa | Subclass 500: CoE, OSHC, funds; visa cost from AUD 2,500. **D** | ibid. |
| Determinism | CRICOS gives course‑level fee/level/language for free; deadlines P. | — |

### Ireland
| Item | Finding | Src |
|---|---|---|
| Fees | **Free Fees Initiative**: EU/EEA/CH/UK nationals + 3 of last 5 years resident in EEA/CH/UK + first full‑time UG at a public institution → tuition paid by State; student contribution **€2,500 (2026/27)**, reduced to **€2,350** under Budget 2027 (refund of €150). Otherwise EU rate (institution‑set) or non‑EU rate. **D** eligibility, **P** non‑EU amount | [Citizens Information](https://www.citizensinformation.ie/en/education/third-level-education/fees-and-supports-for-third-level-education/fees/) |
| Recognition | NARIC Ireland (QQI) issues free comparability statements; institution decides admission. IB/AP per institution. **H** | [QQI recognition](https://www.qqi.ie/recognition-of-foreign-qualifications) |
| Route / dates | CAO: opens 5 Nov; €35 by 20 Jan; **€50 by 1 Feb**; late to 1 May; Change of Mind to 1 Jul. **D** | [CAO 2027 timetable](https://handbook.cao.ie/page/timetable-of-events-2027) |
| Language | Visa minimums: IELTS Academic 5.0 overall (other courses), Duolingo 75, TOEFL 61, PTE 30; institution requirement is usually higher; exemptions are institutional. **D** visa table, **P** admission | [Irish Immigration](https://www.irishimmigration.ie/coming-to-study-in-ireland/english-language-requirements-for-study-visas/) |
| Visa | Non‑EEA: study visa + Stamp 2 registration; funds evidence per Immigration Service Delivery. **D** | ibid. |
| Determinism | Free‑fees test D (needs residence years); fees P. | — |

### Netherlands
| Item | Finding | Src |
|---|---|---|
| Fees | **Statutory €2,694 (2026/27)** if: Dutch or EU/EEA/CH/Suriname nationality (or qualifying permit), and no prior same‑level publicly funded degree; else **institutional** (bachelor typically €9k–20k). Statutory amount is national and yearly. **D** status + statutory amount, **P** institutional amount | [DUO](https://duo.nl/particulier/tuition-fees.jsp); [Study in NL](https://www.studyinnl.org/finances/tuition-fees) |
| Recognition | Institution assesses; **Nuffic** credential evaluation (institutions get free advice; individuals pay). IB widely accepted as VWO‑equivalent with subject rules; AP not standard. No public DB. **H/P** | [Nuffic evaluation](https://www.nuffic.nl/en/study-and-work-in-the-netherlands/applying-for-a-credential-evaluation) |
| Route / dates | Studielink: **15 Jan** numerus fixus; **1 May** all other bachelor programmes (right to be admitted if requirements met); institution may set earlier. **D** | [Studielink](https://info.studielink.nl/en/how-to-use-studielink/make-sure-you-are-on-time) |
| Language | Dutch‑taught: NT2 (state exam) per institution; English‑taught: IELTS/TOEFL per programme; exemptions by nationality/schooling are institutional. **P** | — |
| Visa | Non‑EU: MVV + residence permit applied for by the institution; study norm (income requirement, updated each 1 Jan). **D** | [IND](https://ind.nl/en/income-requirements-study) |
| Determinism | Statutory‑fee test fully D (rare case where BP-style fee label is computable). | — |

### Germany
| Item | Finding | Src |
|---|---|---|
| Fees | Public HEIs tuition‑free **except Baden‑Württemberg: €1,500/semester for non‑EU** (all state institutions); Bavaria may charge (TUM €2k–3k/sem); private HEIs charge. Semester contribution €70–430 for everyone. **D** by state + nationality, **P** programme exceptions | [DAAD costs](https://www.daad.de/en/studying-in-germany/living-in-germany/finances) |
| Recognition | **anabin is a real public JSON API** (see §3). It encodes HZB outcomes as “case groups”: direct access vs Studienkolleg/FSP vs 1 year of study. Verified examples: **US HSD alone → Studienkolleg/FSP** (or 2 yrs university); **HSD + 4 APs ≥3 in stipulated subjects → subject‑restricted direct access**; **Colombian Bachiller + Saber 11 ≥200 + 1 year university → subject‑restricted direct access**, otherwise FSP. **IB**: KMK agreement — 6 subjects incl. 2 languages, maths, a science, a social science, ≥4 in each, specific HL rule from exam year 2025; else FSP. **uni‑assist** country pages list documents; **DAAD admission DB** uses the same anabin data. **D** via anabin + IB statement | [anabin API](https://anabin.kmk.org/api/public/certificates/); [uni‑assist Colombia](https://www.uni-assist.de/en/tools/info-country-by-country/details-country/country/co); [DAAD DB](https://www.daad.de/en/studying-in-germany/requirements/admission-database/); [IB Germany](https://recognition.ibo.org/en-US/country-statements?Country=Germany) |
| Route / dates | uni‑assist (standard or VPD), direct, or Hochschulstart for medicine. **Winter: apply early May–15 Jul; summer: early Dec–15 Jan.** **D** general, **P** programme | [DAAD application](https://www.daad.de/en/studying-in-germany/requirements/application-process) |
| Language | German‑taught: TestDaF, DSH‑2/3, Goethe C2, telc C1 Hochschule, DSD II; English‑taught: TOEFL/IELTS. Universities decide; some accept IB German/English. **P** | IB Germany statement |
| Visa | §16b visa/residence permit; blocked account **€11,904 for 2026** (€992/month). **D** | [Make it in Germany](https://www.make-it-in-germany.com/en/visa-recognition/visa-types/studying) |
| Determinism | Best case of all 13: fees + HZB + IB conditions are data, not prose. | — |

### France
| Item | Finding | Src |
|---|---|---|
| Fees | 2026/27: EU/EEA/CH **€178** bachelor, €255 master, €630 engineering (€2,620 at Centrale/Mines Nancy), €397 PhD; non‑EU **€2,902 / €3,950 / €398** with exemptions by right (Quebec residents, long‑term residents, 2+ years French tax household, refugees, doctoral, CPGE) and discretionary waivers. Private HEIs €6k–18k+. **D** sticker + exemption classes, **P** waivers | [Campus France fees](https://www.campusfrance.org/en/tuition-fees-France) |
| Recognition | ENIC‑NARIC France comparability attestation; IB accepted (dispense/equivalence); non‑EU secondary usually via **DAP “Études en France”**, not Parcoursup. **H/P** | [ENIC‑NARIC France](https://www.france-education-international.fr/article/les-procedures-devaluation-des-diplomes-au-centre-enic-naric-france) |
| Route / dates | Parcoursup 2027: 17 Dec 2026 catalogue; **18 Jan–11 Mar 2027 wishes; 1 Apr confirm; 1 Jun–10 Jul admission**; complementary phase to 9 Sep. Non‑EU DAP campaign runs earlier (Nov–Mar, per country). **D** | [Parcoursup calendar](https://www.parcoursup.gouv.fr/calendrier) |
| Language | French‑taught: B2 (DELF/DALF/TCF) per institution; exemptions for francophone nationals/French bac are institutional; English‑taught: English test. **P** | Campus France |
| Visa | VLS‑TS étudiant via Campus France procedure; proof of funds/insurance. **D** | Campus France |
| Determinism | Fee amounts/exemptions D; recognition outcome H; deadlines D. Waivers make the sticker price unreliable → show “published fee” + “waiver possible”. | — |

### Spain
| Item | Finding | Src |
|---|---|---|
| Fees | Set **per autonomous community per credit**, not nationally. Example Comunitat Valenciana: non‑EU non‑resident students pay **double** the public price (Decreto 101/2024); other regions differ; Madrid/Catalonia set their own. Public bachelor typically €700–2,000/yr for EU; private higher. **H** region table, **P** programme | [Universidad de Alicante fees](https://web.ua.es/es/oia/acceso-preinscripcion-y-matricula/matricula/precios-publicos-universitarios.html) |
| Recognition | **UNEDasiss** accreditation for foreign secondary diplomas (online window 4 Feb–1 Dec; PCE exams May/Jun and Sep; international admission deadline **7 Jul 2026**); *homologación* for foreign degrees; IB/European Bac recognised. Rules per country are published by UNEDasiss. **H** | [UNEDasiss key dates](https://unedasiss.uned.es/fechas_clave&idioma=en) |
| Route / dates | No national app: university pre‑enrolment (public universities usually close early July) + UNEDasiss. **P** dates | ibid. |
| Language | B2 Spanish required when the student comes from a non‑Spanish‑speaking education system (e.g. UCM rule), DELE/SIELE/EOI accepted; exemptions for Spanish‑speaking nationals/schooling; English‑taught programmes set English tests. **D** rule shape, **P** certificate | [UCM B2 rule](https://www.ucm.es/requisito-de-idioma-estudiantes-sistemas-educativos-extranjeros) |
| Visa | Student visa (>90 days) with funds/insurance/accommodation. **D** | — |
| Determinism | Region fee table + UNEDasiss country rules are D/H; per‑university deadlines P. | — |

### Italy
| Item | Finding | Src |
|---|---|---|
| Fees | ISEE‑based contribution; national no‑tax area and university tables. Non‑EU students without *ISEE parificato* usually pay the maximum (e.g. €2,900/yr at Pisa). **H** (formula D, table P) | [UniPi fees](https://www.unipi.it/en/education/registration/fees/tuition-fees-for-degree-courses/); [Bergamo contribution](https://www.unibg.it/studiare/iscriversi/tasse-e-agevolazioni/contribuzione-studentesca) |
| Recognition | Institution decides; **CIMEA** comparability statements; **Universitaly Annex 1** lists foreign qualifications valid for enrolment (PDF, deterministic but needs parsing). IB recognised with conditions. **H** | [Universitaly procedures](https://www.universitaly.it/studenti-stranieri); [CIMEA](https://www.cimea.it/EN) |
| Route / dates | Non‑EU residing abroad must pre‑enrol on **Universitaly** and get a study visa; visa applications by **30 Nov 2026** (2026/27) and **31 Oct 2027** (2027/28); universities set their own earlier course deadlines. EU/Italian applicants apply direct. **D** national windows, **P** course | ibid. |
| Language | Italian‑taught: **B2 mandatory at enrolment**, tested by each institution (MUR circular); exemptions: Italian citizenship/qualification, Annex 2 qualifications, Marco Polo with B1 course. English‑taught: B2 English per programme. **D** rule + exemption classes, **P** test | [Padova](https://www.unipd.it/en/requisito-linguistico-ammissione-corsi-studio-ateneo); [Genoa](https://unige.it/en/italian-language-test) |
| Visa | Study visa + pre‑enrolment; funds/insurance/accommodation. **D** | Universitaly |
| Determinism | B2 rule and Universitaly windows D; fees P. | — |

### Sweden
| Item | Finding | Src |
|---|---|---|
| Fees | Free for Swedish/EU/EEA/CH citizens and several permit categories; **non‑EU pay fees set by each HEI**; application fee **SEK 900** per semester. **D** exemption, **P** fee | [Who pays fees](https://www.universityadmissions.se/en/fees-scholarships-residence-permit/who-is-required-to-pay-fees); [application fee](https://www.universityadmissions.se/en/apply-to-bachelors/pay-your-application-fee-non-eu-eea-bachelors/) |
| Recognition | UHR assessment of foreign qualifications (fee, per person); institution decides admission. IB accepted with subject requirements. No DB. **H/P** | [UHR recognition](https://www.uhr.se/en/start/recognition-of-foreign-qualifications/) |
| Route / dates | universityadmissions.se; autumn 2027 deadline **15 Jan 2027** (fee by early Feb), later/second round for some; one application covers 4–8 programmes. **D** | [Key dates](https://www.universityadmissions.se/en/key-dates-and-deadlines/autumn-semester-dates) |
| Language | **English 6**: IELTS 6.5 (no band <5.5), TOEFL 90, PTE 62, Cambridge C1; exemptions via upper‑secondary schooling in listed countries or 60 ECTS English‑medium in EU/EEA/CH + listed countries. Swedish‑taught: Svenska 3/TISUS. **D** table, **P** excepted cases | [English requirements](https://www.universityadmissions.se/en/entry-requirements/english-language-requirements/) |
| Visa | Residence permit; tuition paid first; maintenance **SEK 10,656/month (2026)**. **D** | [Migrationsverket](https://www.migrationsverket.se/en/you-want-to-apply/study/higher-education.html) |
| Determinism | English requirement table + fee exemption are D; fee amount P. | — |

### Finland
| Item | Finding | Src |
|---|---|---|
| Fees | Non‑EU/EEA/CH pay €9k–20k for English‑taught bachelor’s/master’s; **Finnish/Swedish‑taught and doctoral are free**; €100 application fee for non‑EU. **D** rule, **P** amount | [Study in Finland](https://www.studyinfinland.fi/funding-your-studies/fees-and-cost-living) |
| Recognition | Institution assesses; FNAE issues recognition decisions (per person, fee). IB accepted. No DB. **H/P** | [FNAE recognition](https://www.oph.fi/en/services/recognition-qualifications) |
| Route / dates | Studyinfo joint application: **7–21 Jan 2027** (English‑taught), 9–23 Mar 2027 (Finnish/Swedish), 31 Aug–10 Sep 2027 (Jan 2028 start); up to 6 choices; entrance exams. **D** | [Studyinfo](https://opintopolku.fi/konfo/en/sivu/joint-application-to-higher-education) |
| Language | Finnish/Swedish‑taught: YKI or equivalent per institution; English‑taught: IELTS/TOEFL per programme; exemptions are institutional. **P** | — |
| Visa | Residence permit; **€800/month** maintenance + insurance. **D** | Study in Finland |
| Determinism | Fee rule + joint‑application windows D; everything else P. | — |

### Malaysia (note only)
| Item | Finding | Src |
|---|---|---|
| Fees | No free public tuition for internationals; public and private universities set international rates per programme. **P** | — |
| Recognition | MQA accreditation / Malaysian Qualifications Register; institution assesses foreign diploma. No German‑style DB. **H** | MQA |
| Route / dates | Direct to university; intakes Feb/Apr/Sep; **EMGS** student pass. **P** | — |
| Language | IELTS/TOEFL per institution; Bahasa Melayu for some programmes. **P** | — |
| Visa | EMGS: RM800 processing (≤6 months) / RM1,600 (>6–12), RM150 eVAL, RM50 iKad, RM60 pass sticker, medical RM340, insurance ≈RM500–650. **D** fees | [EMGS fee schedule](https://visa.educationmalaysia.gov.my/media/cms_upload/Schedule_fees_-_v1.8_2_.pdf) |
| Determinism | EMGS fee table D; tuition P. | — |

### UAE (note only)
| Item | Finding | Src |
|---|---|---|
| Fees | Federal universities are free for UAE nationals; internationals pay; private/branch campuses (NYUAD, Heriot‑Watt, etc.) set their own fees, often need‑based aid. **P** | — |
| Recognition | **MoHESR** recognition of foreign qualifications (Ministerial Decree 34/2025) matters for later employment/further study; admission itself is institution‑assessed. **H** | [MoHESR](https://www.mohesr.gov.ae/EN/EServices/ServiceCard/Pages/UniversiyCertificateEquilization.aspx) |
| Route / dates | Direct; Sep and Jan intakes; deadlines per university. **P** | — |
| Language | English (IELTS/TOEFL) or Arabic per programme. **P** | — |
| Visa | Student residence visa sponsored by the university (or by a resident parent). **D** class | [UAE gov](https://u.ae/en/information-and-services/visa-and-emirates-id/residence-visas/residence-visa-for-studying-in-the-uae) |
| Determinism | Visa sponsorship model D; the rest P. | — |

---

## 3. Free structured sources (verified)

| Source | What it gives | Access | Coverage / caveat |
|---|---|---|---|
| **anabin public API** (KMK/ZAB) | School‑leaving certificates with country, `hzq`, and **case groups + rules** (direct access / subject‑restricted / Studienkolleg / 1 year of study), degree records, institutions | `GET https://anabin.kmk.org/api/public/certificates/` (JSON, no auth, ~9.5 MB for 1,134 certificates with `?limit=2000`); also `/api/public/degree/`, `/api/public/institution/` (paginated, `total-results` header) | 184 countries. **Do not trust `hzq` alone** — the conditions live in `casegroups[].rules[]` and `involvedCertificates[].comment` (the Colombia and US‑AP examples above). Undocumented; snapshot yearly, attribute KMK, re‑check after schema changes. |
| **uni‑assist country pages** | Required documents per country, incl. Colombia (Título de Bachiller, ICFES/Saber 11, grade overview, IB) | Server‑rendered HTML: `/en/tools/info-country-by-country/details-country/country/<iso2>` | Document checklist, not an admission decision; pairs with anabin. |
| **DAAD admission‑requirements DB** | Country + certificate + grades → UG eligibility | Form UI (same anabin data) | Don’t scrape; use anabin. |
| **Universitaly Annex 1** (2026/27) | List of foreign qualifications valid for Italian enrolment | PDF, parseable | Deterministic list; Italian only. |
| **UNEDasiss** | Country rules for Spanish access, PCE subjects, accreditation windows | HTML per country + key dates | Rules partly per “convenio” country; institution still decides. |
| **NARIC Ireland (QQI)** | Free comparability statements for foreign qualifications | Web search / statements | Per qualification; no bulk API. |
| **CRICOS** | Australian courses: provider, level, duration, **tuition**, language | CSV/XLSX on data.gov.au (CC‑BY 2.5 AU) | Course‑level; excellent for the AU finder. |
| **Parcoursup cartographie** | French formations (25.8k) | CSV/GeoJSON on data.gouv.fr | Listing only; fees/deadlines need the fiche. |
| **Studyinfo/Konfo API** | Finnish programmes | Open JSON | Listing + some admission fields. |
| **UK Discover Uni** | UK courses | Open JSON (undocumented) | No tuition; verifies BP. |
| **College Scorecard** | US institutions (cost, aid, completion) | API key | Institution‑level, **not** programme tuition. |
| **GOV.UK English exemption list / Sweden English table / Irish visa test table / EMGS fees** | Deterministic language and fee tables | Static pages | Copy into the rules table with `effectiveYear`; re‑diff yearly. |
| Nuffic, UK ENIC, CEP, WES/IQAS, CIMEA | Credential comparability | Paid or per‑person | Not bulk sources; use only for “Not published → get an assessment” guidance. |

---

## 4. Recommendation: what is deterministic, what must be extracted

### Build a versioned `CountryRules` table (no AI, updated yearly)
Per country, store:
- **Fee status function** `(nationality, residenceCountry, residenceYears, priorDegree, permitType) → {home, eu, international, statutory, exempt}` with the citation and `effectiveYear`. Countries where this is fully computable: UK, IE, NL, DE, SE, FI, FR (exemptions), IT (ISEE classes), ES (region + non‑EU multiplier), AU/NZ? (no), US/CA (class only).
- **Country fee defaults**: DE state tuition rules, NL statutory amount, FR statutory/differentiated amounts, SE/FI “non‑EU pays”, IE contribution.
- **Recognition matrix** `(diplomaCountry, diplomaType, IB/AP subjects) → {direct, subjectRestricted, studienkolleg, oneYearStudy, unknown}` sourced from **anabin** for DE, **Annex 1** for IT, **UNEDasiss** for ES, and a hand‑curated table for UK/IE/NL/SE/FI/FR/US/CA/AU. This is the single highest‑value deterministic asset: it answers “can this student even apply?” without touching a programme page.
- **Route + national deadlines** keyed by intake year (UCAS, CAO, Studielink, uni‑assist general window, Parcoursup, Universitaly, universityadmissions.se, Studyinfo, UAC, OUAC, Common App norms).
- **Visa class + funds threshold + language floor + exemption lists** (nationality lists are short and stable).
- **Language exemption lists** at the *visa* level (UK, AU, IE) and the *system* level (SE English 6).

### Extract per programme, only on click (quote + link + date)
- Exact tuition for the student’s fee status (and whether a waiver/scholarship applies — France/Italy make the sticker price misleading).
- Programme‑specific subject/grade prerequisites (IB HL subjects, AP subjects, maths requirement) and any entrance exam/interview/portfolio.
- Admission language test and minimum score, and whether the programme accepts the student’s specific certificate/medium of instruction.
- That programme’s deadline(s) for the relevant intake and whether it is numerus fixus/competitive.
- Scholarship/fee‑waiver availability and whether the application is via the national platform or direct.
- Anything the official page does not state → **Not published** with the official link; never fill from BP.

### Personalization flow (cheap and correct)
1. Listing rows come from BP/national feeds; filter country/continent, field, and a **computed** free/not‑free flag using the rules table (do not trust BP’s geo‑localized tuition label).
2. On click: compute fee status + recognition class locally (free), then fetch the official programme page(s) once, extract the P fields with quotes, and cross‑check against the rules table and BP. Official page wins; disagreement → **Conflicting** (both quotes). Cache per programme with `checkedAt` (7‑day freshness as in the master plan).
3. Never fetch details for unclicked rows. Expected cost: zero for browsing, one page‑fetch + one extraction (~$0.0004–0.001) per opened programme.
4. Pre‑compute and ship the rules table (a few hundred KB) so the first frame of any detail page already shows fee status and recognition; the page fetch only fills the P fields.

### Practical pitfalls to encode
- **anabin `hzq:true` is not “direct access”** (Colombia is the proof). Parse `casegroups` and the `involvedCertificates` comments, including the Saber 11 ≥200 (post‑2014) condition.
- **IB conditions are exam‑year dependent** (Germany’s HL rule applies from 2025; anticipated exams are rejected). Store exam year.
- **UK/IE need residence years, not nationality.** Without `residenceYears` the app cannot decide home/free‑fee status — mark it “needs one more answer” instead of guessing.
- **US/CA/AU**: internationals never get domestic rates; don’t ask for in‑state residence.
- **France/Italy/Spain**: show “published fee” and “possible waiver/ISEE/no‑tax area” separately; a single number would be wrong for most students.
- **Deadlines roll every cycle**; store the intake year with each date and treat past dates as “closed”, with the next cycle shown as “not yet published” until the platform updates (UCAS/CAO/Parcoursup/Studielink publish ~12 months ahead; programme pages often later).

### Coverage order that maximizes value per unit of work
1. **Germany** (anabin API + state fee rules + uni‑assist): highest deterministic coverage, zero page fetch needed for eligibility.
2. **NL + UK + IE + SE + FI** (fee status, English tables, national deadlines): nearly all D, only amounts P.
3. **FR + ES + IT** (national fee/recognition frameworks, platform deadlines): D for class, P for amount/waiver.
4. **US + CA + AU** (fee class, visa, platform): D for class/PAL/visa, P for everything else; use CRICOS/Scorecard at listing level.
5. **MY/UAE**: visa/fee mechanics D, admission P.

One caveat worth stating in the plan: the anabin endpoint is official data behind an **undocumented** public API (`x-api-version: dev`). Treat it as a yearly snapshot with attribution and a fallback to uni‑assist country pages, rather than a runtime dependency.