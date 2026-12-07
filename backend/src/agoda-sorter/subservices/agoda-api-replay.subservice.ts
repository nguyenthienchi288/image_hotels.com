import { Injectable, Logger, Optional } from '@nestjs/common';
import { Page } from 'playwright';
import { AuthenticatedApiReplayService } from '../../automation-core/authenticated-api-replay.service';
import {
  analyzeCapturedReorderRequest,
  isSafeReorderApiRequest,
  rebuildReorderPayload,
} from '../agoda-sorter.utils';
import { AgodaHostCallbacks, CapturedJsonRequest } from './agoda-subservice.types';

@Injectable()
export class AgodaApiReplaySubservice {
  private readonly logger = new Logger(AgodaApiReplaySubservice.name);

  constructor(
    @Optional() private readonly apiReplay?: AuthenticatedApiReplayService,
  ) {}

  async matchAndReplayReorder(params: {
    page: Page;
    capturedRequests: CapturedJsonRequest[];
    targetIds: string[];
    targetPhotoKeys: string[];
    host: AgodaHostCallbacks;
    waitMs?: number;
  }): Promise<{
    attempted: boolean;
    ok: boolean;
    status: number;
    method?: string;
    endpoint?: string;
  }> {
    const { page, capturedRequests, targetIds, targetPhotoKeys, host } = params;
    const waitMs = params.waitMs ?? 1200;
    const N = targetPhotoKeys.length;
    const canMatchById = targetIds.length === N;

    const captureDeadline = Date.now() + waitMs;
    let chosenCap: CapturedJsonRequest | null = null;
    let chosenMatch: ReturnType<typeof analyzeCapturedReorderRequest> = null;

    while (Date.now() < captureDeadline) {
      host.checkStop();
      for (const cap of [...capturedRequests].reverse()) {
        if (!isSafeReorderApiRequest(cap.url, cap.body)) continue;
        const m = analyzeCapturedReorderRequest(
          cap.body,
          canMatchById ? targetIds : [],
          { strictExactSet: true, targetPhotoKeys },
        );
        if (m) {
          chosenCap = cap;
          chosenMatch = m;
          break;
        }
      }
      if (chosenCap && chosenMatch) break;
      await host.interruptibleSleep(100);
    }

    if (!chosenCap || !chosenMatch) {
      return { attempted: false, ok: false, status: 0 };
    }

    const replayedPayload = rebuildReorderPayload(
      chosenCap.body,
      chosenMatch,
      targetIds,
      targetPhotoKeys,
    );
    const endpoint = chosenCap.url.split('?')[0];
    host.addLog(
      'info',
      `[Tầng 2 - O(1) API Replay] Bắt được gói tin lưu thứ tự ${N} ảnh (${chosenCap.method} ${endpoint}); đang phát lại gộp một lượt.`,
    );

    const replayRes = this.apiReplay
      ? await this.apiReplay.replayInPage(page, {
          url: chosenCap.url,
          method: chosenCap.method,
          headers: chosenCap.headers,
          body: replayedPayload,
        })
      : await page
          .evaluate(
            async ({ url, method, headers, body }) => {
              const resp = await fetch(url, {
                method,
                headers,
                credentials: 'include',
                body: JSON.stringify(body),
              });
              return { ok: resp.ok, status: resp.status };
            },
            {
              url: chosenCap.url,
              method: chosenCap.method,
              headers: chosenCap.headers,
              body: replayedPayload,
            },
          )
          .catch(() => ({ ok: false, status: 0 }));

    return {
      attempted: true,
      ok: replayRes.ok,
      status: replayRes.status,
      method: chosenCap.method,
      endpoint,
    };
  }
}
