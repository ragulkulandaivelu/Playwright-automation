import { chromium, Page } from '@playwright/test';
import * as fs from 'fs';

/**
 * global-setup.ts
 *
 * Runs ONCE before the entire test suite in CI/CD.
 *
 * Problem:  Amazon shows a "Click the button below to continue shopping"
 *           bot-detection page to headless CI runners (GitHub Actions,
 *           Jenkins, Docker) because their IP ranges are on Amazon's blocklist.
 *
 * Solution: Visit Amazon once here, click through the bot-check if it appears,
 *           save session cookies to auth/amazon-state.json, and reuse that
 *           session in every test so the bot-check never blocks a test run.
 */

const HOME_URL = 'https://www.amazon.com.au';
const MAX_ATTEMPTS = 3;
const SEARCH_TIMEOUT = process.env.CI ? 25000 : 15000;

// Matches the search box by id, name, or role (more tolerant than role alone)
const searchBox = (page: Page) =>
    page
        .locator('#twotabsearchtextbox, input[name="field-keywords"], [role="searchbox"]')
        .first();

async function clearInterstitials(page: Page): Promise<void> {
    // "Continue shopping" bot-check page
    const continueBtn = page.getByRole('button', { name: /continue shopping/i });
    try {
        await continueBtn.waitFor({ state: 'visible', timeout: 5000 });
        console.log('[global-setup] Bot-check page detected — clicking Continue shopping...');
        await Promise.all([
            page.waitForLoadState('domcontentloaded', { timeout: 20000 }).catch(() => {}),
            continueBtn.click(),
        ]);
        console.log('[global-setup] Bot-check click done.');
    } catch {
        // Button not shown — fine, nothing to click
    }

    // Cookie consent banner
    const accept = page.locator('#sp-cc-accept');
    if (await accept.isVisible().catch(() => false)) {
        await accept.click().catch(() => {});
    }
}

async function globalSetup() {
    fs.mkdirSync('verification', { recursive: true });
    fs.mkdirSync('auth', { recursive: true });

    const browser = await chromium.launch({
        headless: true,
        args: [
            '--disable-blink-features=AutomationControlled',
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-dev-shm-usage',
        ],
    });

    const context = await browser.newContext({
        userAgent:
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ' +
            'AppleWebKit/537.36 (KHTML, like Gecko) ' +
            'Chrome/124.0.0.0 Safari/537.36',
        locale: 'en-AU',
        timezoneId: 'Australia/Sydney',
        viewport: { width: 1280, height: 720 },
    });

    const page = await context.newPage();
    let homepageReady = false;

    console.log('\n[global-setup] Visiting Amazon AU...');

    for (let attempt = 1; attempt <= MAX_ATTEMPTS && !homepageReady; attempt++) {
        try {
            await page.goto(HOME_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
            await clearInterstitials(page);
            await searchBox(page).waitFor({ state: 'visible', timeout: SEARCH_TIMEOUT });
            homepageReady = true;
            console.log(`[global-setup] Homepage confirmed (attempt ${attempt}).`);
        } catch (err) {
            console.warn(`[global-setup] Homepage not ready (attempt ${attempt}/${MAX_ATTEMPTS})`);
            console.warn(`[global-setup]   URL:   ${page.url()}`);
            console.warn(`[global-setup]   Title: ${await page.title().catch(() => 'n/a')}`);
            await page
                .screenshot({
                    path: `verification/global-setup-attempt-${attempt}.png`,
                    fullPage: true,
                })
                .catch(() => {});
            if (attempt < MAX_ATTEMPTS) await page.waitForTimeout(3000 * attempt);
        }
    }

    if (!homepageReady) {
        console.warn(
            '[global-setup] Could not confirm Amazon homepage. ' +
                'Continuing so API tests can run; UI tests may fail. ' +
                'See verification/global-setup-attempt-*.png'
        );
    }

    // ── Save cookies & localStorage — reused by every test ───────────────────
    await context.storageState({ path: 'auth/amazon-state.json' });
    console.log('[global-setup] Session saved to auth/amazon-state.json\n');

    await browser.close();
}

export default globalSetup;
