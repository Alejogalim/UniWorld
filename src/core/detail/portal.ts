/**
 * Layer 2: the Bachelorsportal programme page, one hidden-webview visit.
 *
 * Besides the listing data (`mapProgrammePage`) it collects the page's outbound
 * links so the official programme URL the source itself offers ("Visit
 * programme website") can seed the crawler before any paid search. The resolved
 * URL must leave the portal and stay on the university's own domain.
 */
import type { ProgrammeRow, FetchPort } from '../contracts';
import type { BpProgrammePage } from '../sources/bachelorsportal';
import { mapProgrammePage } from '../sources/bachelorsportal';
import { domainCandidates, hostOf, normalizeText, registrableDomain } from '../normalize';
import type { CoreDeps } from '../ports';

export const BP_PORTAL_SCRIPT = `async function () {
  function text(el) { return ((el && (el.innerText || el.textContent)) || '').trim().replace(/\\s+/g, ' '); }
  var jsonLd = [];
  Array.prototype.slice.call(document.querySelectorAll('script[type="application/ld+json"]')).forEach(function (s) {
    try { jsonLd.push(JSON.parse(s.textContent)); } catch (e) {}
  });
  var facts = [];
  Array.prototype.slice.call(document.querySelectorAll('#QuickFacts .QuickFactComponent')).forEach(function (c) {
    var label = text(c.querySelector('.Label'));
    var valueEl = c.querySelector('.Value');
    var moneyEl = c.querySelector('[data-amount]');
    if (!label || !valueEl) return;
    facts.push({
      label: label,
      value: text(valueEl).slice(0, 300),
      amount: moneyEl ? Number(moneyEl.getAttribute('data-amount')) : null,
      currency: moneyEl ? moneyEl.getAttribute('data-currency') : null,
      period: moneyEl ? moneyEl.getAttribute('data-period') : null
    });
  });
  var breadcrumbs = [];
  Array.prototype.slice.call(document.querySelectorAll('[class*=Breadcrumb] a, nav[aria-label*=readcrumb] a')).forEach(function (a) {
    var t = text(a);
    if (t) breadcrumbs.push(t);
  });
  var links = [];
  Array.prototype.slice.call(document.querySelectorAll('a[href]')).forEach(function (a) {
    var label = text(a).toLowerCase().slice(0, 90);
    var href = a.href;
    if (!href || !/^https?:/i.test(href)) return;
    if (/bachelorsportal\\.com|mastersportal\\.com|phdportal\\.com|educations\\.com/.test(href)) return;
    links.push({ text: label, href: href });
  });
  return { href: location.href, title: document.title, jsonLd: jsonLd, facts: facts, breadcrumbs: breadcrumbs, links: links.slice(0, 40) };
}`;

export interface PortalResult {
  row: ProgrammeRow;
  /** Official programme URL the portal page links to, when it is on the university's domain. */
  officialUrl: string | null;
}

interface PortalPage extends BpProgrammePage {
  links?: { text: string; href: string }[];
}

const PORTAL_HOSTS = ['bachelorsportal.com', 'mastersportal.com', 'phdportal.com', 'educations.com'];

function isPortalHost(host: string): boolean {
  return PORTAL_HOSTS.some((portal) => host === portal || host.endsWith(`.${portal}`));
}

/** Resolves tracking wrappers and redirects; never throws. */
async function resolveFinalUrl(deps: CoreDeps, url: string, signal?: AbortSignal): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5_000);
  const forward = () => controller.abort();
  signal?.addEventListener('abort', forward, { once: true });
  try {
    const response = await deps.http.fetch(url, {
      method: 'GET',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml',
      },
      signal: controller.signal,
    });
    return response.url ?? url;
  } catch {
    return url;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forward);
  }
}

const VISIT_LINK = /(visit|go to|official|university|programme|program|course)[^.]{0,40}(website|web site|page|site)/i;

function pickOfficialLink(
  links: { text: string; href: string }[],
  universityWebsite: string | null,
): { text: string; href: string } | null {
  const websiteHost = universityWebsite ? hostOf(universityWebsite) : null;
  const websiteDomain = websiteHost ? registrableDomain(websiteHost) : null;
  const outsidePortal = links.filter((link) => {
    const host = hostOf(link.href);
    return Boolean(host) && !isPortalHost(host!);
  });
  const sameDomain = websiteDomain
    ? outsidePortal.filter((link) => {
        const host = hostOf(link.href);
        return Boolean(host) && registrableDomain(host!) === websiteDomain;
      })
    : [];
  const pool = sameDomain.length > 0 ? sameDomain : outsidePortal;
  return (
    pool.find((link) => VISIT_LINK.test(link.text)) ??
    pool.find((link) => {
      const host = hostOf(link.href);
      return Boolean(host) && domainCandidates(host!).length > 0 && /programme|program|course|study/.test(normalizeText(link.href));
    }) ??
    null
  );
}

export async function fetchBpPortal(
  row: ProgrammeRow,
  fetchPort: FetchPort,
  deps: CoreDeps,
  signal?: AbortSignal,
): Promise<PortalResult> {
  const raw = await fetchPort.webview(row.sourceUrl, BP_PORTAL_SCRIPT, {
    signal,
    timeoutMs: 30_000,
  });
  const page = JSON.parse(raw) as PortalPage;
  const mapped = mapProgrammePage(page, row.sourceUrl);
  const link = pickOfficialLink(page.links ?? [], row.university.website ?? null);
  if (!link) return { row: mapped, officialUrl: null };

  const finalUrl = await resolveFinalUrl(deps, link.href, signal);
  const finalHost = hostOf(finalUrl);
  if (!finalHost || isPortalHost(finalHost)) return { row: mapped, officialUrl: null };
  // Only the university's own registrable domain counts as its official page:
  // without a known website there is no domain to compare against, so the
  // outbound link is not trusted.
  const websiteHost = row.university.website ? hostOf(row.university.website) : null;
  if (!websiteHost || registrableDomain(finalHost) !== registrableDomain(websiteHost)) {
    return { row: mapped, officialUrl: null };
  }
  return { row: mapped, officialUrl: finalUrl };
}
