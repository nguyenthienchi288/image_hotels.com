import { Injectable, Logger, Optional } from '@nestjs/common';
import { Browser, BrowserContext, chromium, Page } from 'playwright-core';
import { Chrome9222ManagerService } from '../common/chrome-9222-manager.service';
import {
  CHROME_CACHE_CAP_ARGS,
  resolveSystemChromeExecutablePathSafe,
} from '../common/chrome-profile.util';

export interface BrowserLaunchOptions {
  mode: 'cdp_attach' | 'isolated_headless';
  cdpUrl?: string;
  userDataDir?: string;
  urlHint?: RegExp;
}

export interface BrowserEngineSession {
  mode: 'cdp_attach' | 'isolated_headless';
  browser: Browser | BrowserContext;
  page: Page;
  close: () => Promise<void>;
}

export interface BrowserEngineAdapter {
  readonly engineName: string;
  connectOrLaunch(opts: BrowserLaunchOptions): Promise<BrowserEngineSession>;
}

export class PuppeteerCdpAdapter implements BrowserEngineAdapter {
  readonly engineName = 'cdp_attach';

  constructor(private readonly chrome9222?: Chrome9222ManagerService) {}

  async connectOrLaunch(
    opts: BrowserLaunchOptions,
  ): Promise<BrowserEngineSession> {
    let browser: Browser;
    let closeFn: () => Promise<void>;

    if (this.chrome9222) {
      const conn = await this.chrome9222.connectCdpBrowser({
        cdpUrl: opts.cdpUrl,
      });
      browser = conn.browser;
      closeFn = conn.disconnect;
    } else {
      const cdpUrl = opts.cdpUrl || 'http://127.0.0.1:9222';
      browser = await chromium.connectOverCDP(cdpUrl, { timeout: 30000 });
      closeFn = async () => {
        await browser.close().catch(() => undefined);
      };
    }

    try {
      const contexts = browser.contexts();
      const pages = contexts.flatMap((c) => c.pages());
      const matched =
        (opts.urlHint && pages.find((p) => opts.urlHint!.test(p.url()))) ||
        pages[0] ||
        (await (contexts[0] || (await browser.newContext())).newPage());

      return {
        mode: 'cdp_attach',
        browser,
        page: matched,
        close: closeFn,
      };
    } catch (err) {
      await closeFn();
      throw err;
    }
  }
}

export class PlaywrightAdapter implements BrowserEngineAdapter {
  readonly engineName = 'isolated_headless';

  async connectOrLaunch(
    opts: BrowserLaunchOptions,
  ): Promise<BrowserEngineSession> {
    const executablePath = resolveSystemChromeExecutablePathSafe();
    const launchArgs = [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      ...CHROME_CACHE_CAP_ARGS,
    ];
    if (opts.userDataDir) {
      const ctx = await chromium.launchPersistentContext(opts.userDataDir, {
        headless: true,
        ...(executablePath ? { executablePath } : { channel: 'chrome' }),
        args: launchArgs,
      });
      const page = ctx.pages()[0] || (await ctx.newPage());
      return {
        mode: 'isolated_headless',
        browser: ctx,
        page,
        close: async () => {
          await ctx.close().catch(() => undefined);
        },
      };
    }

    const browser = await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : { channel: 'chrome' }),
      args: launchArgs,
    });
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    return {
      mode: 'isolated_headless',
      browser,
      page,
      close: async () => {
        await browser.close().catch(() => undefined);
      },
    };
  }
}

@Injectable()
export class BrowserEngineAdapterFactory {
  private readonly logger = new Logger(BrowserEngineAdapterFactory.name);

  constructor(
    @Optional() private readonly chrome9222?: Chrome9222ManagerService,
  ) {}

  getAdapter(mode: 'cdp_attach' | 'isolated_headless'): BrowserEngineAdapter {
    if (mode === 'cdp_attach') {
      return new PuppeteerCdpAdapter(this.chrome9222);
    }
    this.logger.debug('Providing isolated headless PlaywrightAdapter (port 0)');
    return new PlaywrightAdapter();
  }
}
