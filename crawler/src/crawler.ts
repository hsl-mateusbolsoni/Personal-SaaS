import { chromium, type Page } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';

const TARGET_URL =
  'https://www.valencia.es/QSIGE/apps/citaprevia/index.html?idioma=ES#!/newAppointment/99';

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

    // Intercept API responses to capture date availability data directly
    const apiDates: string[] = [];
    context.on('response', async (response) => {
      const url = response.url();
      if (
        url.includes('citaprevia') ||
        url.includes('appointment') ||
        url.includes('availab') ||
        url.includes('fecha') ||
        url.includes('cita') ||
        url.includes('calendario')
      ) {
        try {
          const contentType = response.headers()['content-type'] || '';
          if (contentType.includes('application/json')) {
            const body = await response.json().catch(() => null);
            if (body) {
              const dates = extractDatesFromApiResponse(body);
              apiDates.push(...dates);
            }
          }
        } catch {
          // ignore parse errors from response interception
        }
      }
    });

    const page = await context.newPage();

    await page.goto(TARGET_URL, { waitUntil: 'networkidle', timeout: 45000 });

    // Wait for Angular/SPA to bootstrap
    await page.waitForTimeout(4000);

    // Try to advance through the booking flow to reach the calendar
    await advanceThroughBookingFlow(page);

    if (saveScreenshot) {
      const screenshotPath = path.resolve(
        __dirname,
        `../../results/screenshot-${Date.now()}.png`
      );
      await page.screenshot({ path: screenshotPath, fullPage: true });
      result.screenshotPath = screenshotPath;
    }

    // If we captured dates via API interception, use those
    if (apiDates.length > 0) {
      result.availableDates = apiDates.map((d) => ({ date: d, label: d }));
    } else {
      // Fall back to DOM scraping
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

// Walks through the booking wizard steps until a calendar/date picker appears
async function advanceThroughBookingFlow(page: Page): Promise<void> {
  // Selectors for "Next" / "Continue" buttons common in Angular booking flows
  const nextButtonSelectors = [
    'button[ng-click*="next"]',
    'button[ng-click*="siguiente"]',
    'button:has-text("Siguiente")',
    'button:has-text("Continuar")',
    'button:has-text("Aceptar")',
    'input[type="submit"]',
    '.btn-primary',
    '.btn-next',
  ];

  // Attempt up to 3 "next" clicks to advance past intro/service-selection steps
  for (let step = 0; step < 3; step++) {
    const calendarVisible = await isCalendarVisible(page);
    if (calendarVisible) break;

    for (const selector of nextButtonSelectors) {
      try {
        const btn = page.locator(selector).first();
        const visible = await btn.isVisible({ timeout: 1500 }).catch(() => false);
        if (visible) {
          await btn.click();
          await page.waitForTimeout(2500);
          break;
        }
      } catch {
        // continue trying other selectors
      }
    }
  }
}

async function isCalendarVisible(page: Page): Promise<boolean> {
  const calendarSelectors = [
    '.calendar',
    '[class*="calendar"]',
    '[class*="datepicker"]',
    '.ui-datepicker',
    'table.month',
    '[ng-model*="date"]',
    '[ng-model*="fecha"]',
  ];

  for (const sel of calendarSelectors) {
    const el = page.locator(sel).first();
    if (await el.isVisible({ timeout: 500 }).catch(() => false)) return true;
  }
  return false;
}

async function scrapeCalendarFromDom(page: Page): Promise<AvailableDate[]> {
  const dates: AvailableDate[] = [];

  // Ordered list of selector strategies (most specific → most generic)
  const strategies: Array<{
    available: string;
    dateAttr: string[];
    labelAttr: string[];
  }> = [
    // Angular Material datepicker
    {
      available: '.mat-calendar-body-cell:not(.mat-calendar-body-disabled)',
      dateAttr: ['data-mat-row', 'aria-label'],
      labelAttr: ['aria-label'],
    },
    // Bootstrap / jQuery UI datepicker
    {
      available: 'td.day:not(.disabled):not(.old):not(.new)',
      dateAttr: ['data-date', 'data-value'],
      labelAttr: ['title', 'aria-label'],
    },
    // Angular UI Bootstrap
    {
      available: '.uib-day button:not([disabled])',
      dateAttr: ['id'],
      labelAttr: ['aria-label'],
    },
    // FullCalendar
    {
      available: 'td.fc-day:not(.fc-past):not(.fc-other-month)',
      dateAttr: ['data-date'],
      labelAttr: ['data-date'],
    },
    // QSIGE-specific patterns
    {
      available: '[class*="disponible"], [class*="available"], .day-available',
      dateAttr: ['data-date', 'data-day', 'id'],
      labelAttr: ['title', 'aria-label'],
    },
    // Generic enabled day table cells
    {
      available: 'table td:not([class*="disab"]):not([class*="bloq"]):not([class*="past"]) > button',
      dateAttr: ['value', 'data-date'],
      labelAttr: ['aria-label', 'title'],
    },
  ];

  for (const strategy of strategies) {
    const elements = await page.$$(strategy.available);
    if (elements.length === 0) continue;

    for (const el of elements) {
      let date = '';
      let label = '';

      for (const attr of strategy.dateAttr) {
        const val = await el.getAttribute(attr).catch(() => null);
        if (val) { date = val; break; }
      }

      for (const attr of strategy.labelAttr) {
        const val = await el.getAttribute(attr).catch(() => null);
        if (val) { label = val; break; }
      }

      if (!date && !label) {
        const text = await el.textContent().catch(() => '');
        date = text?.trim() ?? '';
        label = date;
      }

      if (date || label) {
        dates.push({ date: date || label, label: label || date });
      }
    }

    if (dates.length > 0) break;
  }

  return dates;
}

// Recursively walk a JSON API response looking for date strings
function extractDatesFromApiResponse(obj: unknown, found: string[] = []): string[] {
  if (typeof obj === 'string') {
    // ISO date pattern or dd/mm/yyyy
    if (/^\d{4}-\d{2}-\d{2}/.test(obj) || /^\d{2}\/\d{2}\/\d{4}$/.test(obj)) {
      found.push(obj);
    }
  } else if (Array.isArray(obj)) {
    obj.forEach((item) => extractDatesFromApiResponse(item, found));
  } else if (obj && typeof obj === 'object') {
    for (const val of Object.values(obj)) {
      extractDatesFromApiResponse(val, found);
    }
  }
  return found;
}

export function saveResult(result: CrawlResult): string {
  const dir = path.resolve(__dirname, '../../results');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const filename = `dates-${result.timestamp.replace(/[:.]/g, '-')}.json`;
  const filepath = path.join(dir, filename);
  fs.writeFileSync(filepath, JSON.stringify(result, null, 2));
  return filepath;
}
