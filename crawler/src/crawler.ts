import { chromium, type Page } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';

const TARGET_URL =
  'https://www.valencia.es/QSIGE/apps/citaprevia/index.html?idioma=ES#!/newAppointment/99';

// Exact values as shown in the form
const OFICINA = 'PADRON CP - Arzobispo Mayoral - Locales G.T.I.';
const SERVICIO = 'GESTIÓN TRIBUTARIA INTEGRAL';

export interface AvailableDate {
  date: string;
  label: string;
}

export interface CrawlResult {
  timestamp: string;
  url: string;
  availableDates: AvailableDate[];
  totalFound: number;
  error?: string;
  screenshotPath?: string;
}

export async function crawlAppointmentDates(saveScreenshot = false): Promise<CrawlResult> {
  const timestamp = new Date().toISOString();
  const result: CrawlResult = {
    timestamp,
    url: TARGET_URL,
    availableDates: [],
    totalFound: 0,
  };

  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  try {
    const context = await browser.newContext({
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      locale: 'es-ES',
      timezoneId: 'Europe/Madrid',
    });

    // Intercept all JSON responses — QSIGE fetches available dates from a REST endpoint
    const interceptedDates: AvailableDate[] = [];
    context.on('response', async (response) => {
      try {
        const ct = response.headers()['content-type'] ?? '';
        if (!ct.includes('application/json')) return;
        const body = await response.json().catch(() => null);
        if (!body) return;
        const found = extractDatesFromApiResponse(body);
        found.forEach((d) => interceptedDates.push({ date: d, label: d }));
      } catch {
        // ignore
      }
    });

    const page = await context.newPage();
    await page.goto(TARGET_URL, { waitUntil: 'networkidle', timeout: 45000 });

    // AngularJS needs a moment to bootstrap and render the form
    await page.waitForTimeout(3000);

    await fillBookingForm(page);

    // Give the calendar time to render after form submission
    await page.waitForTimeout(3000);

    if (saveScreenshot) {
      const screenshotPath = path.resolve(
        __dirname,
        `../../results/screenshot-${Date.now()}.png`
      );
      await page.screenshot({ path: screenshotPath, fullPage: true });
      result.screenshotPath = screenshotPath;
    }

    // Prefer dates captured from the API; fall back to DOM scraping
    if (interceptedDates.length > 0) {
      result.availableDates = deduplicateDates(interceptedDates);
    } else {
      result.availableDates = await scrapeCalendarFromDom(page);
    }

    result.totalFound = result.availableDates.length;
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err);
  } finally {
    await browser.close();
  }

  return result;
}

// ---------------------------------------------------------------------------
// Booking form interaction
// ---------------------------------------------------------------------------

async function fillBookingForm(page: Page): Promise<void> {
  // 1. Select Oficina
  const oficinaPicked = await selectByText(page, OFICINA, 'oficina');
  if (!oficinaPicked) {
    throw new Error(`Could not find or select Oficina: "${OFICINA}"`);
  }

  // Dependent dropdowns in AngularJS re-render after the first selection
  await page.waitForTimeout(2000);

  // 2. Select Servicio
  const servicioPicked = await selectByText(page, SERVICIO, 'servicio');
  if (!servicioPicked) {
    throw new Error(`Could not find or select Servicio: "${SERVICIO}"`);
  }

  await page.waitForTimeout(1000);

  // 3. Submit / advance to the calendar
  await clickNextButton(page);
}

/**
 * Selects an option by its visible text inside any <select> element.
 * Tries the element whose id/name/ng-model contains `hint` first,
 * then falls back to whichever select actually contains the target text.
 *
 * After selecting, fires a native 'change' event so AngularJS two-way
 * binding picks up the new value.
 */
async function selectByText(page: Page, targetText: string, hint: string): Promise<boolean> {
  // Collect all <select> elements on the page
  const selects = await page.$$('select');

  // Prefer a select whose identifying attributes mention the hint
  const hinted: typeof selects = [];
  const others: typeof selects = [];

  for (const sel of selects) {
    const attrs = await page.evaluate((el) => {
      return [
        el.id,
        el.name,
        el.getAttribute('ng-model') ?? '',
        el.getAttribute('class') ?? '',
      ].join(' ').toLowerCase();
    }, sel);

    (attrs.includes(hint.toLowerCase()) ? hinted : others).push(sel);
  }

  for (const sel of [...hinted, ...others]) {
    // Check whether this select contains an option matching the target text
    const hasOption = await page.evaluate(
      ([el, text]: [HTMLSelectElement, string]) => {
        return Array.from(el.options).some(
          (o: HTMLOptionElement) => o.text.trim() === text || o.text.trim().includes(text)
        );
      },
      [sel, targetText] as [import('playwright').ElementHandle<HTMLSelectElement>, string]
    );

    if (!hasOption) continue;

    // selectOption matches by label (visible text)
    await sel.selectOption({ label: targetText }).catch(async () => {
      // Fallback: partial match — find the value then select by value
      const value = await page.evaluate(
        ([el, text]: [HTMLSelectElement, string]) => {
          const opt = Array.from(el.options).find(
            (o: HTMLOptionElement) => o.text.trim().includes(text)
          );
          return opt?.value ?? null;
        },
        [sel, targetText] as [import('playwright').ElementHandle<HTMLSelectElement>, string]
      );
      if (value != null) await sel.selectOption(value as string);
    });

    // Trigger change event so AngularJS $watch picks up the new value
    await page.evaluate((el) => {
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, sel);

    return true;
  }

  return false;
}

async function clickNextButton(page: Page): Promise<void> {
  const candidates = [
    'button:has-text("Siguiente")',
    'button:has-text("Continuar")',
    'button:has-text("Aceptar")',
    'button:has-text("Buscar")',
    'button:has-text("Ver disponibilidad")',
    'input[type="submit"]',
    'button[type="submit"]',
    '[ng-click*="next"]',
    '[ng-click*="siguiente"]',
    '[ng-click*="buscar"]',
    '.btn-primary',
  ];

  for (const selector of candidates) {
    try {
      const btn = page.locator(selector).first();
      if (await btn.isVisible({ timeout: 1000 }).catch(() => false)) {
        await btn.click();
        return;
      }
    } catch {
      // try next
    }
  }
}

// ---------------------------------------------------------------------------
// Calendar scraping
// ---------------------------------------------------------------------------

async function scrapeCalendarFromDom(page: Page): Promise<AvailableDate[]> {
  // Strategies ordered from most specific to most generic.
  // Each entry describes how to find *available* day cells and read their date.
  const strategies: Array<{
    available: string;
    dateAttrs: string[];
    labelAttrs: string[];
  }> = [
    // AngularJS UI-Bootstrap datepicker (uib-datepicker)
    {
      available: '.uib-day button:not([disabled])',
      dateAttrs: ['id'],
      labelAttrs: ['aria-label'],
    },
    // Bootstrap 3 datepicker
    {
      available: 'td.day:not(.disabled):not(.old):not(.new)',
      dateAttrs: ['data-date', 'data-value'],
      labelAttrs: ['title', 'aria-label'],
    },
    // QSIGE-specific class names seen in similar deployments
    {
      available: '.dia-disponible, .disponible, .day-available, [class*="disponible"]',
      dateAttrs: ['data-fecha', 'data-date', 'data-day', 'id'],
      labelAttrs: ['title', 'aria-label'],
    },
    // Angular Material
    {
      available: '.mat-calendar-body-cell:not(.mat-calendar-body-disabled)',
      dateAttrs: ['data-mat-row', 'aria-label'],
      labelAttrs: ['aria-label'],
    },
    // FullCalendar
    {
      available: 'td.fc-day:not(.fc-past):not(.fc-other-month)',
      dateAttrs: ['data-date'],
      labelAttrs: ['data-date'],
    },
    // Generic fallback: any enabled button inside a table
    {
      available: 'table td:not([class*="disab"]):not([class*="bloq"]):not([class*="past"]) button:not([disabled])',
      dateAttrs: ['value', 'data-date', 'id'],
      labelAttrs: ['aria-label', 'title'],
    },
  ];

  for (const strategy of strategies) {
    const elements = await page.$$(strategy.available);
    if (elements.length === 0) continue;

    const dates: AvailableDate[] = [];

    for (const el of elements) {
      let date = '';
      let label = '';

      for (const attr of strategy.dateAttrs) {
        const val = await el.getAttribute(attr).catch(() => null);
        if (val?.trim()) { date = val.trim(); break; }
      }
      for (const attr of strategy.labelAttrs) {
        const val = await el.getAttribute(attr).catch(() => null);
        if (val?.trim()) { label = val.trim(); break; }
      }

      if (!date && !label) {
        const text = (await el.textContent().catch(() => ''))?.trim() ?? '';
        date = text;
        label = text;
      }

      if (date || label) {
        dates.push({ date: date || label, label: label || date });
      }
    }

    if (dates.length > 0) return dates;
  }

  return [];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function extractDatesFromApiResponse(obj: unknown, found: string[] = []): string[] {
  if (typeof obj === 'string') {
    // ISO 8601 dates or dd/mm/yyyy
    if (/^\d{4}-\d{2}-\d{2}/.test(obj) || /^\d{2}\/\d{2}\/\d{4}$/.test(obj)) {
      found.push(obj);
    }
  } else if (Array.isArray(obj)) {
    obj.forEach((item) => extractDatesFromApiResponse(item, found));
  } else if (obj !== null && typeof obj === 'object') {
    for (const val of Object.values(obj)) {
      extractDatesFromApiResponse(val, found);
    }
  }
  return found;
}

function deduplicateDates(dates: AvailableDate[]): AvailableDate[] {
  const seen = new Set<string>();
  return dates.filter(({ date }) => {
    if (seen.has(date)) return false;
    seen.add(date);
    return true;
  });
}

export function saveResult(result: CrawlResult): string {
  const dir = path.resolve(__dirname, '../../results');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const filename = `dates-${result.timestamp.replace(/[:.]/g, '-')}.json`;
  const filepath = path.join(dir, filename);
  fs.writeFileSync(filepath, JSON.stringify(result, null, 2));
  return filepath;
}
