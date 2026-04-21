import cron from 'node-cron';
import { crawlAppointmentDates, saveResult, type CrawlResult } from './crawler';

const CRON_SCHEDULE = '0 * * * *'; // top of every hour
const RUN_ONCE = process.argv.includes('--once');

function printResult(result: CrawlResult): void {
  console.log('\n========================================');
  console.log(`Run at: ${result.timestamp}`);
  console.log(`URL:    ${result.url}`);
  console.log('----------------------------------------');

  if (result.error) {
    console.error(`ERROR: ${result.error}`);
  } else if (result.totalFound === 0) {
    console.log('No available dates found.');
  } else {
    console.log(`Found ${result.totalFound} available date(s):\n`);
    result.availableDates.forEach(({ date, label }, i) => {
      const display = label && label !== date ? `${date}  (${label})` : date;
      console.log(`  ${i + 1}. ${display}`);
    });
  }

  if (result.screenshotPath) {
    console.log(`\nScreenshot saved: ${result.screenshotPath}`);
  }

  console.log('========================================\n');
}

async function run(): Promise<void> {
  console.log(`[${new Date().toISOString()}] Starting crawl...`);

  const saveScreenshot = RUN_ONCE; // save screenshot only on manual runs
  const result = await crawlAppointmentDates(saveScreenshot);

  printResult(result);

  const savedPath = saveResult(result);
  console.log(`Results saved to: ${savedPath}`);
}

if (RUN_ONCE) {
  console.log('Running once (--once flag detected)...');
  run().catch((err) => {
    console.error('Fatal error:', err);
    process.exit(1);
  });
} else {
  console.log(`Scheduler started. Crawling every hour (cron: "${CRON_SCHEDULE}").`);
  console.log('First run will execute immediately...\n');

  // Run immediately on start, then on schedule
  run().catch(console.error);

  cron.schedule(CRON_SCHEDULE, () => {
    run().catch(console.error);
  });
}
