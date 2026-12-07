import { Injectable, Logger } from '@nestjs/common';
import { Page } from 'playwright-core';

export interface ReplayRequestInput {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface ReplayResult {
  ok: boolean;
  status: number;
  textPreview: string;
  error?: string;
}

@Injectable()
export class AuthenticatedApiReplayService {
  private readonly logger = new Logger(AuthenticatedApiReplayService.name);

  private isSafeHttpUrl(rawUrl: string): boolean {
    try {
      const u = new URL(rawUrl);
      return u.protocol === 'https:' || u.protocol === 'http:';
    } catch {
      return false;
    }
  }

  async replayInPage(
    page: Page,
    req: ReplayRequestInput,
  ): Promise<ReplayResult> {
    if (!this.isSafeHttpUrl(req.url)) {
      return {
        ok: false,
        status: 0,
        textPreview: '',
        error: 'Invalid or unsupported protocol for API replay',
      };
    }

    const method = (req.method || 'POST').toUpperCase();
    const cleanHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers || {})) {
      if (
        k.toLowerCase() === 'content-length' ||
        k.toLowerCase() === 'host'
      ) {
        continue;
      }
      cleanHeaders[k] = v;
    }
    if (
      req.body !== undefined &&
      !cleanHeaders['content-type'] &&
      !cleanHeaders['Content-Type']
    ) {
      cleanHeaders['content-type'] = 'application/json';
    }

    const bodyStr =
      req.body === undefined
        ? undefined
        : typeof req.body === 'string'
          ? req.body
          : JSON.stringify(req.body);

    try {
      const res = await page.evaluate(
        async ({ url, method: m, headers, serializedBody }) => {
          const resp = await fetch(url, {
            method: m,
            headers,
            credentials: 'include',
            body: serializedBody,
          });
          const text = await resp.text().catch(() => '');
          return {
            ok: resp.ok,
            status: resp.status,
            textPreview: text.slice(0, 300),
          };
        },
        {
          url: req.url,
          method,
          headers: cleanHeaders,
          serializedBody: bodyStr,
        },
      );
      return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`replayInPage failed: ${msg}`);
      return {
        ok: false,
        status: 0,
        textPreview: '',
        error: msg,
      };
    }
  }

  async replayWithCookies(params: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    cookieHeader?: string;
    body?: unknown;
    timeoutMs?: number;
  }): Promise<ReplayResult> {
    if (!this.isSafeHttpUrl(params.url)) {
      return {
        ok: false,
        status: 0,
        textPreview: '',
        error: 'Invalid URL for cookie-backed replay',
      };
    }
    const headers: Record<string, string> = { ...(params.headers || {}) };
    if (params.cookieHeader) {
      headers.cookie = params.cookieHeader;
    }
    if (
      params.body !== undefined &&
      !headers['content-type'] &&
      !headers['Content-Type']
    ) {
      headers['content-type'] = 'application/json';
    }
    const bodyStr =
      params.body === undefined
        ? undefined
        : typeof params.body === 'string'
          ? params.body
          : JSON.stringify(params.body);

    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      params.timeoutMs ?? 20_000,
    );
    try {
      const resp = await fetch(params.url, {
        method: (params.method || 'POST').toUpperCase(),
        headers,
        body: bodyStr,
        signal: controller.signal,
      });
      const text = await resp.text().catch(() => '');
      return {
        ok: resp.ok,
        status: resp.status,
        textPreview: text.slice(0, 300),
      };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        textPreview: '',
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
