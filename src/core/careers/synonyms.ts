/**
 * Latin-American Spanish queries that ESCO's European Spanish labels miss or
 * answer with a different occupation, pinned to the canonical row.
 *
 * These are whole-query overrides, not scoring changes: the lookup still scores
 * every index token as before, and only an exact normalized query ("contador",
 * not "contador de historias") is pinned. Keep the list narrow — it exists for
 * the words LatAm students actually type, not for every synonym the sources
 * already carry.
 *
 * `label` is the canonical English label of the target row in
 * data/careers/occupations.json (labels are unique; synonyms.test.ts checks
 * that each one still resolves).
 */
import type { CareerSynonym } from './types';

export const LATAM_SYNONYMS: readonly CareerSynonym[] = [
  // ESCO labels the accountant "contable"; "contador" is the LatAm word (and
  // currently hits "lector de contadores", a meter reader).
  { query: 'contador', label: 'Accountants and Auditors' },
  { query: 'contador público', label: 'Accountants and Auditors' },
  // ESCO's label is "responsable de marketing"; LatAm says "gerente de
  // marketing" (or "mercadólogo" for the marketing graduate).
  { query: 'gerente de marketing', label: 'Marketing Managers' },
  { query: 'mercadólogo', label: 'Market Research Analysts and Marketing Specialists' },
  // "Ingeniería de sistemas" and "computación" are the LatAm degrees; the
  // literal ESCO token match was "ingeniero en sistemas de energía".
  { query: 'ingeniero de sistemas', label: 'Computer Systems Engineers/Architects' },
  { query: 'ingeniero en computación', label: 'Computer Systems Engineers/Architects' },
  // O*NET's official alias "Business Administrator" has no Spanish alias, so the
  // query landed on web/network administrators.
  { query: 'administrador de empresas', label: 'Administrative Services Managers' },
  // O*NET has no Spanish label for the surgical specialties, and "médico
  // cirujano" is the LatAm title for a general physician.
  { query: 'médico cirujano', label: 'Family Medicine Physicians' },
  // "policía" alone ranked "policía municipal" (a parking-enforcement row)
  // above the patrol officer.
  { query: 'policía', label: "Police and Sheriff's Patrol Officers" },
  // ESCO labels the registered nurse "enfermero responsable de cuidados
  // generales", so the bare word landed on phlebotomists ("enfermero/enfermera").
  { query: 'enfermera', label: 'Registered Nurses' },
  { query: 'enfermero', label: 'Registered Nurses' },
  // ESCO's Spanish label is "productor de cine y televisión"; the director was
  // matched through a radio/TV programming director instead.
  { query: 'director de cine', label: 'Producers and Directors' },
  // Neither source has an entrepreneur occupation; the LatAm degree profile is
  // general business management, not real-estate sales (the old top hit).
  { query: 'emprendedor', label: 'General and Operations Managers' },
  // "Licenciado en derecho" is the LatAm law degree; the query matched human
  // rights and mortgage officers.
  { query: 'licenciado en derecho', label: 'Lawyers' },
  // ESCO crosswalked the "psicólogo clínico" label onto clinical
  // neuropsychologists; the general clinical psychologist is the better row.
  { query: 'psicólogo clínico', label: 'Clinical and Counseling Psychologists' },
];
