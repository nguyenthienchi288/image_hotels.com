import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import axios from 'axios';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import {
  Browser,
  CDPSession,
  chromium,
  Page,
  Request as PwRequest,
} from 'playwright';
import { ActivityLogService } from '../activity-log/activity-log.service';
import { AiHubService } from '../ai-hub/ai-hub.service';
import {
  activateChromeWindow,
  CHROME_CACHE_CAP_ARGS,
  findChromeExecutable,
  launchVisibleChrome9222,
  resolveAppProfileDir,
  verifyRealVisibleChrome9222,
} from '../common/chrome-profile.util';
import { GeminiClientService } from '../image-tools/gemini-client.service';
import { KeepAwakeJigglerService } from '../overnight-mode/keep-awake-jiggler.service';
import { OvernightModeService } from '../overnight-mode/overnight-mode.service';
import {
  AgodaSorterCacheService,
  CachedAgodaPhotoClassification,
} from './agoda-sorter-cache.service';
import { AgodaSorterGateway } from './agoda-sorter.gateway';
import {
  AGODA_ROOM_TIER_META,
  AGODA_TIER_META,
  AgodaCacheClearResponse,
  AgodaCdpStatus,
  AgodaPhotoItem,
  AgodaPhotoSection,
  AgodaPhotoTierKey,
  AgodaRoomTierKey,
  AgodaSectionKind,
  AgodaSorterLogEntry,
  AgodaSorterState,
  AgodaSorterSyncPayload,
  AgodaTabInfo,
  ApplyAgodaOrderDto,
  DEFAULT_AGODA_TIER_ORDER,
  RankAgodaSectionDto,
  ScanAndRankAgodaDto,
} from './agoda-sorter.types';
import {
  analyzeCapturedReorderRequest,
  auditSectionOrderMatch,
  buildAgodaContactSheetPrompt,
  buildAgodaRoomContactSheetPrompt,
  buildContactSheetJpeg,
  buildSectionId,
  computeDirectionalDropPoint,
  computeLisAnchorPlan,
  computeNextLisMoveInstruction,
  computeRankedOrder,
  computeRoomSectionRankedOrder,
  decodeContactSheetAgodaAiRows,
  decodeContactSheetAgodaRoomAiRows,
  extractAgodaPhotoIdFromUrl,
  extractAgodaPropertyId,
  isSafeReorderApiRequest,
  normalizeAgodaImageKey,
  normalizePhotoKey,
  normalizeRoomTierOrder,
  normalizeTierOrder,
  optimizeAgodaThumbUrlForAi,
  parseSectionHeadingText,
  rebuildReorderPayload,
  verifyLisAnchorMove,
  verifyStrictTargetMove,
} from './agoda-sorter.utils';

interface RawDomAgodaCard {
  currentIndex: number;
  thumbUrl: string;
  canonicalUrlKey: string;
  photoId: string;
  isMainPhoto: boolean;
  box: {
    left: number;
    top: number;
    width: number;
    height: number;
    centerX: number;
    centerY: number;
  };
  safeDragPoint: {
    absX: number;
    absY: number;
  };
}

interface RawDomAgodaSection {
  sectionId: string;
  sectionTitle: string;
  baseName: string;
  kind: AgodaSectionKind;
  expectedCount: number | null;
  domSectionIndex: number;
  containerTop: number;
  cards: RawDomAgodaCard[];
}

interface CapturedJsonRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  status?: number;
}

const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const EMPTY_STATE = (): AgodaSorterState => ({
  jobId: '',
  status: 'idle',
  phase: 'idle',
  phaseProgressPct: 0,
  agodaUrl: '',
  propertyId: '',
  hotelTitle: '',
  step: 'Sẵn sàng kết nối Chrome Port 9222 để quét ảnh Agoda Extranet.',
  totalPhotos: 0,
  rankedPhotos: 0,
  cacheHitsCount: 0,
  cacheMissesCount: 0,
  skippedTailCount: 0,
  elapsedMs: undefined,
  appliedCount: 0,
  totalApplySteps: 0,
  applyMethod: 'none',
  modelsUsed: [],
  tierOrder: [...DEFAULT_AGODA_TIER_ORDER],
  activeSectionId: '',
  sections: [],
  photos: [],
  movedSuccessCount: 0,
  totalMovesNeeded: 0,
  exactMatchesCount: 0,
  auditTotalCount: 0,
  mainPhotoExactMatch: false,
  mainPhotoUpdated: false,
  aiSortLocked: false,
  warningModalDismissed: false,
  dragProtocolUsed: undefined,
  applyWarning: undefined,
  logs: [],
  startedAt: 0,
});

interface AgodaSessionHandle {
  browser: Browser | null;
  page: Page;
  cdpSession: CDPSession | null;
  cdpUrl?: string;
  agodaUrl?: string;
  targetTabId?: string;
}

@Injectable()
export class AgodaSorterService {
  private readonly logger = new Logger(AgodaSorterService.name);
  private readonly workingProfileDir = resolveAppProfileDir(
    'google-flow-chrome-profile',
  );

  private state: AgodaSorterState = EMPTY_STATE();
  private cdpState: AgodaCdpStatus = {
    connected: false,
    cdpUrl: 'http://127.0.0.1:9222',
    allTabsCount: 0,
    agodaTabs: [],
    message: 'Chưa kiểm tra cổng kết nối Chrome (9222)',
  };

  private stopRequested = false;
  private activeAbortController: AbortController | null = null;
  private activeCdpSession: CDPSession | null = null;
  private activePage: Page | null = null;

  constructor(
    private readonly gateway: AgodaSorterGateway,
    private readonly geminiClient: GeminiClientService,
    private readonly cacheService: AgodaSorterCacheService,
    @Optional() private readonly activityLog?: ActivityLogService,
    @Optional() private readonly aiHub?: AiHubService,
    @Optional() private readonly overnightMode?: OvernightModeService,
    @Optional() private readonly keepAwake?: KeepAwakeJigglerService,
  ) {
    this.gateway.registerStateProvider(() => this.getSyncPayload());
  }

  clearHotelCache(propertyId?: string): AgodaCacheClearResponse {
    const cleanProp = (propertyId || '').trim();
    const removedCount = this.cacheService.clearHotelCache(cleanProp || undefined);
    const msg = cleanProp
      ? `Đã xóa cache AI của khách sạn #${cleanProp} (${removedCount} ảnh).`
      : `Đã xóa toàn bộ cache AI Agoda (${removedCount} ảnh).`;
    this.addLog('info', `🗑️ ${msg}`);
    return {
      cleared: true,
      propertyId: cleanProp || undefined,
      removedCount,
      message: msg,
    };
  }

  getState(): AgodaSorterState {
    return {
      ...this.state,
      modelsUsed: [...this.state.modelsUsed],
      tierOrder: [...this.state.tierOrder],
      sections: this.state.sections.map((sec) => ({
        ...sec,
        photos: sec.photos.map((p) => ({ ...p })),
      })),
      photos: this.state.photos.map((p) => ({ ...p })),
      logs: [...this.state.logs],
    };
  }

  getSyncPayload(): AgodaSorterSyncPayload {
    return {
      state: this.getState(),
      cdp: this.cdpState,
    };
  }

  private emitState(): void {
    this.gateway.emitState(this.getState());
  }

  private addLog(
    level: AgodaSorterLogEntry['level'],
    message: string,
  ): void {
    const entry: AgodaSorterLogEntry = {
      timestamp: new Date().toLocaleTimeString('vi-VN', { hour12: false }),
      level,
      message,
    };
    this.state.logs = [entry, ...this.state.logs].slice(0, 220);
    this.gateway.emitLog(entry);
    this.logger.log(`[${level}] ${message}`);
  }

  private normalizeCdpUrl(raw?: string): string {
    const clean = (raw || 'http://127.0.0.1:9222').trim().replace(/\/+$/, '');
    return clean || 'http://127.0.0.1:9222';
  }

  private isAgodaExtranetUrl(url: string): boolean {
    const lower = (url || '').toLowerCase();
    return (
      lower.includes('portal.agoda.com') || lower.includes('ycs.agoda.com')
    );
  }

  private isAgodaPhotosUrl(url: string): boolean {
    return (
      this.isAgodaExtranetUrl(url) && /\/setting\/photos|\/photos\//i.test(url)
    );
  }

  private assertNotBusy(): void {
    if (
      this.state.status === 'scanning' ||
      this.state.status === 'ranking' ||
      this.state.status === 'applying'
    ) {
      throw new BadRequestException(
        'Công cụ Sắp xếp ảnh Agoda đang xử lý một tiến trình khác. Vui lòng đợi xong hoặc bấm Dừng an toàn.',
      );
    }
  }

  private async interruptibleSleep(ms: number): Promise<void> {
    const end = Date.now() + Math.max(0, ms);
    while (Date.now() < end) {
      if (this.stopRequested) throw new Error('__STOPPED__');
      const chunk = Math.min(80, Math.max(10, end - Date.now()));
      await new Promise((r) => setTimeout(r, chunk));
    }
    if (this.stopRequested) throw new Error('__STOPPED__');
  }

  private checkStop(): void {
    if (this.stopRequested) throw new Error('__STOPPED__');
  }

  stopCurrentJob(): AgodaSorterState {
    if (
      this.state.status === 'scanning' ||
      this.state.status === 'ranking' ||
      this.state.status === 'applying'
    ) {
      this.stopRequested = true;
      this.activeAbortController?.abort();
      void this.cleanupStaleIsolationDom(this.activePage).catch(() => undefined);
      void this.clearAnyDeviceMetricsOverride().catch(() => undefined);
      this.state.status = 'stopped';
      this.state.step = 'Đã dừng an toàn theo yêu cầu người dùng.';
      this.state.completedAt = Date.now();
      this.addLog('warn', '⏹ Đã nhận lệnh dừng an toàn từ người dùng.');
      this.emitState();
    }
    return this.getState();
  }

  async checkCdpStatus(
    rawCdpUrl?: string,
    preferredTabId?: string,
  ): Promise<AgodaCdpStatus> {
    const cdpUrl = this.normalizeCdpUrl(rawCdpUrl);
    const v = await verifyRealVisibleChrome9222(cdpUrl, this.workingProfileDir);

    if (!v.alive) {
      const res: AgodaCdpStatus = {
        ok: false,
        connected: false,
        reason: 'not_running',
        mainWindowHandle: null,
        pid: null,
        isHeadless: false,
        cdpUrl,
        allTabsCount: 0,
        agodaTabs: [],
        message: 'Chưa phát hiện cổng kết nối Chrome (9222)',
      };
      this.cdpState = res;
      this.gateway.emitCdp(res);
      return res;
    }

    const agodaTabs: AgodaTabInfo[] = v.pages
      .filter((t) => this.isAgodaExtranetUrl(t.url))
      .map((t) => ({
        id: t.id,
        title: t.title || 'Agoda Extranet',
        url: t.url,
        isPhotosPage: this.isAgodaPhotosUrl(t.url),
        propertyId: extractAgodaPropertyId(t.url) || undefined,
      }));

    const selectedTab =
      (preferredTabId && agodaTabs.find((t) => t.id === preferredTabId)) ||
      agodaTabs.find((t) => t.isPhotosPage) ||
      agodaTabs[0];

    if (!v.visible || v.isHeadless) {
      const res: AgodaCdpStatus = {
        ok: false,
        connected: false,
        reason: 'hidden_or_headless_process',
        mainWindowHandle: v.mainWindowHandle,
        pid: v.listeningPid,
        isHeadless: v.isHeadless,
        cdpUrl,
        allTabsCount: v.allTabsCount,
        agodaTabs,
        selectedTab,
        message:
          v.errorDetail ||
          'Cổng Chrome 9222 đang bị tiến trình ẩn/HeadlessChrome chiếm dụng (không có cửa sổ hiển thị). Hãy bấm "Mở Chrome làm việc" để mở lại cửa sổ thật.',
      };
      this.cdpState = res;
      this.gateway.emitCdp(res);
      return res;
    }

    const res: AgodaCdpStatus = {
      ok: true,
      connected: true,
      reason: 'ready',
      mainWindowHandle: v.mainWindowHandle || v.visibleHwnd,
      pid: v.listeningPid,
      isHeadless: false,
      cdpUrl,
      allTabsCount: v.allTabsCount,
      agodaTabs,
      selectedTab,
      message: selectedTab
        ? `Đã kết nối Chrome thật (${agodaTabs.length} tab Agoda Extranet đang mở)`
        : `Chrome Port 9222 đang mở (${v.allTabsCount} tab) — nhập URL Agoda để tự mở tab mới mà không ảnh hưởng Google Flow`,
    };
    this.cdpState = res;
    this.gateway.emitCdp(res);
    return res;
  }

  async getActiveAgodaTab(
    rawCdpUrl?: string,
  ): Promise<{ found: boolean; tab?: AgodaTabInfo; message: string }> {
    const status = await this.checkCdpStatus(rawCdpUrl);
    if (!status.connected) {
      return {
        found: false,
        message: 'Chưa kết nối được Chrome Port 9222.',
      };
    }
    const chosen = status.selectedTab;
    if (!chosen) {
      return {
        found: false,
        message:
          'Không tìm thấy tab portal.agoda.com nào đang mở trên Chrome Port 9222.',
      };
    }
    return {
      found: true,
      tab: chosen,
      message: `Đã lấy link tab Agoda: ${chosen.url}`,
    };
  }

  private findChromeExecutable(): string {
    return findChromeExecutable();
  }

  async launchWorkingChrome(
    rawCdpUrl?: string,
    rawAgodaUrl?: string,
  ): Promise<AgodaCdpStatus> {
    const cdpUrl = this.normalizeCdpUrl(rawCdpUrl);
    const targetUrl =
      (rawAgodaUrl || '').trim() || 'https://portal.agoda.com/';

    const launchRes = await launchVisibleChrome9222({
      cdpUrl,
      profileDir: this.workingProfileDir,
      startUrl: targetUrl,
      preferredUrlMatcher: (u) => this.isAgodaExtranetUrl(u),
      onLog: (level, msg) => this.addLog(level, msg),
    });

    if (launchRes.ok) {
      const current = await this.checkCdpStatus(cdpUrl);
      if (
        current.connected &&
        !current.selectedTab &&
        this.isAgodaExtranetUrl(targetUrl)
      ) {
        await activateChromeWindow({
          cdpUrl,
          listeningPid: current.pid ?? null,
          hwndHint: current.mainWindowHandle ?? null,
          profileDir: this.workingProfileDir,
          preferredUrlMatcher: (u) => this.isAgodaExtranetUrl(u),
          startUrlIfMissing: targetUrl,
        });
      }
      return this.checkCdpStatus(cdpUrl);
    }

    const status = await this.checkCdpStatus(cdpUrl);
    return {
      ...status,
      ok: false,
      connected: false,
      reason: launchRes.verification.reason || 'hidden_or_headless_process',
      message: launchRes.message || status.message,
    };
  }

  private async applyAgodaCdpPerformanceBoost(
    page: Page,
  ): Promise<CDPSession | null> {
    try {
      // Đảm bảo trang luôn chạy tự nhiên 1:1 (zoom = 100%, không override viewport, không chặn network)
      await page
        .evaluate(() => {
          if (document.body) document.body.style.zoom = '';
          if (document.documentElement) {
            document.documentElement.style.zoom = '';
          }
          document.getElementById('__his_fast_dnd')?.remove();
          document
            .querySelectorAll('[data-his-hidden-section]')
            .forEach((el) => el.removeAttribute('data-his-hidden-section'));
        })
        .catch(() => undefined);

      const cdp = await page.context().newCDPSession(page);
      this.activeCdpSession = cdp;
      // Gỡ mọi rule chặn mạng hoặc viewport ảo cũ nếu còn sót lại
      await cdp
        .send('Network.setBlockedURLs', { urls: [] })
        .catch(() => undefined);
      await cdp
        .send('Emulation.clearDeviceMetricsOverride')
        .catch(() => undefined);
      await cdp.send('Page.enable').catch(() => undefined);
      await cdp
        .send('Emulation.setFocusEmulationEnabled', { enabled: true })
        .catch(() => undefined);
      this.addLog(
        'info',
        '⚡ Đã kết nối Chrome thật (Viewport tự nhiên 1:1, không chặn API/analytics, bật Focus Emulation chống bóp tab nền).',
      );
      return cdp;
    } catch {
      return null;
    }
  }

  private async clearAnyDeviceMetricsOverride(
    session?: AgodaSessionHandle | null,
  ): Promise<void> {
    const cdp = session?.cdpSession || this.activeCdpSession;
    if (!cdp) return;
    await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => undefined);
    if (this.activeCdpSession === cdp) {
      this.activeCdpSession = null;
    }
  }

  /**
   * Tự động xử lý Modal cảnh báo sắp xếp ảnh của Agoda Extranet:
   * "Việc sắp xếp lại ảnh ở đây có thể không phản ánh trên Agoda.com"
   * Tích chọn "Không xem lại" ("Don't show again") nếu chưa tích và bấm nút xanh "Tiếp tục" ("Continue").
   */
  private async dismissAgodaSortWarningModal(page: Page): Promise<{
    found: boolean;
    dismissed: boolean;
    checkedDontShowAgain: boolean;
  }> {
    if (!page || page.isClosed()) {
      return { found: false, dismissed: false, checkedDontShowAgain: false };
    }

    const stepResult = await page
      .evaluate(() => {
        const isVisible = (el: Element | null): el is HTMLElement => {
          if (!el || !(el instanceof HTMLElement)) return false;
          const st = window.getComputedStyle(el);
          if (
            st.display === 'none' ||
            st.visibility === 'hidden' ||
            parseFloat(st.opacity || '1') <= 0.01
          ) {
            return false;
          }
          const r = el.getBoundingClientRect();
          return r.width > 12 && r.height > 12;
        };

        const warningRegex =
          /việc sắp xếp lại ảnh ở đây|không phản ánh trên agoda|reordering photos here|may not reflect on agoda|may not be reflected/i;

        const dialogSelectors = [
          '[role="dialog"]',
          '[aria-modal="true"]',
          '.modal',
          '[class*="Modal"]',
          '[class*="modal"]',
          '[class*="Dialog"]',
          '[class*="dialog"]',
        ];
        const candidateDialogs: HTMLElement[] = [];
        for (const sel of dialogSelectors) {
          document.querySelectorAll(sel).forEach((el) => {
            if (isVisible(el)) candidateDialogs.push(el);
          });
        }

        // Bổ sung fallback tìm fixed overlay z-index cao chứa thông báo cảnh báo
        if (candidateDialogs.length === 0) {
          const allDivs = Array.from(document.querySelectorAll('div'));
          for (const d of allDivs) {
            if (!isVisible(d)) continue;
            const st = window.getComputedStyle(d);
            if (st.position !== 'fixed') continue;
            const txt = (d.textContent || '').replace(/\s+/g, ' ').trim();
            if (txt.length >= 25 && txt.length <= 1200 && warningRegex.test(txt)) {
              candidateDialogs.push(d);
            }
          }
        }

        // Chọn container nhỏ nhất vừa chứa thông báo + nút Tiếp tục để tránh chọn nhầm toàn bộ body
        const matchingDialogs = candidateDialogs
          .filter((d) => warningRegex.test(d.textContent || ''))
          .sort((a, b) => {
            const ar = a.getBoundingClientRect();
            const br = b.getBoundingClientRect();
            return ar.width * ar.height - br.width * br.height;
          });

        const modal = matchingDialogs[0];
        if (!modal) {
          return { found: false, clickedContinue: false, checkedDontShowAgain: false };
        }

        let checkedDontShowAgain = false;
        const checkboxCandidates = Array.from(
          modal.querySelectorAll('input[type="checkbox"], [role="checkbox"], label'),
        );
        for (const el of checkboxCandidates) {
          if (!(el instanceof HTMLElement)) continue;
          const labelTxt = (
            el.closest('label')?.textContent ||
            el.parentElement?.textContent ||
            el.textContent ||
            ''
          )
            .replace(/\s+/g, ' ')
            .trim();
          const matchesDontShow =
            /không xem lại|không hiển thị lại|don't show again|do not show again/i.test(
              labelTxt,
            );
          const inputEl =
            el.tagName === 'INPUT'
              ? (el as HTMLInputElement)
              : (el.querySelector('input[type="checkbox"]') as HTMLInputElement | null);
          if (
            matchesDontShow ||
            (checkboxCandidates.length === 1 && inputEl)
          ) {
            if (inputEl) {
              if (!inputEl.checked) {
                inputEl.click();
              }
              checkedDontShowAgain = Boolean(inputEl.checked);
            } else {
              const ariaChecked = el.getAttribute('aria-checked');
              if (ariaChecked !== 'true') {
                el.click();
              }
              checkedDontShowAgain = true;
            }
            if (checkedDontShowAgain) break;
          }
        }

        const btnCandidates = Array.from(
          modal.querySelectorAll('button, [role="button"], a[role="button"]'),
        ).filter((b) => isVisible(b));

        let continueBtn: HTMLElement | null = null;
        for (const b of btnCandidates) {
          const txt = (b.textContent || b.getAttribute('aria-label') || '')
            .replace(/\s+/g, ' ')
            .trim();
          if (!txt) continue;
          if (/^(x|×|close|đóng|hủy|cancel)$/i.test(txt)) continue;
          if (/^(tiếp tục|continue|ok|got it|xác nhận|confirm)$/i.test(txt)) {
            continueBtn = b;
            break;
          }
        }
        if (!continueBtn) {
          for (const b of btnCandidates) {
            const txt = (b.textContent || '').replace(/\s+/g, ' ').trim();
            if (/tiếp tục|continue|got it/i.test(txt)) {
              continueBtn = b;
              break;
            }
          }
        }

        if (continueBtn) {
          continueBtn.click();
          return {
            found: true,
            clickedContinue: true,
            checkedDontShowAgain,
          };
        }

        return {
          found: true,
          clickedContinue: false,
          checkedDontShowAgain,
        };
      })
      .catch(() => ({
        found: false,
        clickedContinue: false,
        checkedDontShowAgain: false,
      }));

    if (!stepResult.found) {
      return { found: false, dismissed: false, checkedDontShowAgain: false };
    }

    const deadline = Date.now() + 1400;
    let dismissed = false;
    while (Date.now() < deadline) {
      await this.interruptibleSleep(120);
      const stillOpen = await page
        .evaluate(() => {
          const warningRegex =
            /việc sắp xếp lại ảnh ở đây|không phản ánh trên agoda|reordering photos here|may not reflect on agoda|may not be reflected/i;
          const nodes = Array.from(
            document.querySelectorAll(
              '[role="dialog"], [aria-modal="true"], .modal, [class*="Modal"], [class*="Dialog"]',
            ),
          );
          for (const el of nodes) {
            if (!(el instanceof HTMLElement)) continue;
            const st = window.getComputedStyle(el);
            if (
              st.display === 'none' ||
              st.visibility === 'hidden' ||
              parseFloat(st.opacity || '1') <= 0.01
            ) {
              continue;
            }
            const r = el.getBoundingClientRect();
            if (r.width > 12 && r.height > 12 && warningRegex.test(el.textContent || '')) {
              return true;
            }
          }
          return false;
        })
        .catch(() => false);
      if (!stillOpen) {
        dismissed = true;
        break;
      }
    }

    if (dismissed || stepResult.clickedContinue) {
      if (!this.state.warningModalDismissed) {
        this.state.warningModalDismissed = true;
        this.emitState();
      }
      this.addLog(
        'info',
        `✅ Đã tự ${
          stepResult.checkedDontShowAgain ? 'tích "Không xem lại" & ' : ''
        }bấm "Tiếp tục" để đóng modal cảnh báo sắp xếp Agoda.`,
      );
    }

    return {
      found: true,
      dismissed: dismissed || stepResult.clickedContinue,
      checkedDontShowAgain: stepResult.checkedDontShowAgain,
    };
  }

  private isClosedTargetError(err: unknown): boolean {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    return /Target page, context or browser has been closed|Session closed|Connection closed|Target closed/i.test(
      msg,
    );
  }

  /**
   * Connects to an existing Agoda tab on CDP 9222, applies CDP telemetry-blocking + focus
   * emulation, and ensures the active page belongs to the requested `propertyId`.
   */
  private async connectOrOpenAgodaPage(params: {
    cdpUrl?: string;
    agodaUrl?: string;
    targetTabId?: string;
  }): Promise<{ browser: Browser; page: Page; cdpSession: CDPSession | null }> {
    const cleanCdp = this.normalizeCdpUrl(params.cdpUrl);
    const v = await verifyRealVisibleChrome9222(cleanCdp, this.workingProfileDir);
    if (!v.alive) {
      throw new BadRequestException(
        `Không kết nối được Chrome Port 9222 (${cleanCdp}). Hãy bấm "Mở Chrome làm việc" trước.`,
      );
    }
    if (!v.visible || v.isHeadless) {
      throw new BadRequestException(
        `${v.errorDetail || 'Chrome Port 9222 đang chạy ẩn/HeadlessChrome (HWND=0)'}. Hãy bấm "Mở Chrome làm việc" để dọn sạch tiến trình ẩn và mở cửa sổ thật.`,
      );
    }
    let browser: Browser;
    try {
      browser = await chromium.connectOverCDP(cleanCdp, { timeout: 6000 });
    } catch (err) {
      throw new BadRequestException(
        `Không kết nối được Chrome Port 9222 (${cleanCdp}). Hãy bấm "Mở Chrome làm việc" trước. (${
          err instanceof Error ? err.message : String(err)
        })`,
      );
    }

    const context = browser.contexts()[0];
    if (!context) {
      await browser.close().catch(() => undefined);
      throw new BadRequestException(
        'Chrome đang chạy không có cửa sổ trình duyệt nào hoạt động.',
      );
    }

    const pages = browser.contexts().flatMap((ctx) => ctx.pages());
    const desiredUrl = (params.agodaUrl || '').trim();
    const desiredPropId = extractAgodaPropertyId(desiredUrl);

    let chosenPage: Page | undefined;

    // 1. Khi đã có desiredPropId -> ưu tiên tìm đúng tab đang mở đúng mã khách sạn đó
    if (desiredPropId) {
      chosenPage = pages.find(
        (p) =>
          !p.isClosed() &&
          this.isAgodaExtranetUrl(p.url()) &&
          extractAgodaPropertyId(p.url()) === desiredPropId,
      );
    }

    // 2. Chỉ dùng targetTabId nếu không mâu thuẫn với desiredPropId
    if (!chosenPage && params.targetTabId) {
      for (const p of pages) {
        if (p.isClosed() || !this.isAgodaExtranetUrl(p.url())) continue;
        try {
          const cdp = await p.context().newCDPSession(p);
          const info = (await cdp.send('Target.getTargetInfo')) as {
            targetInfo?: { targetId?: string };
          };
          await cdp.detach().catch(() => undefined);
          if (info?.targetInfo?.targetId === params.targetTabId) {
            const tabPropId = extractAgodaPropertyId(p.url());
            if (!desiredPropId || tabPropId === desiredPropId || !tabPropId) {
              chosenPage = p;
            }
            break;
          }
        } catch {
          // ignore
        }
      }
    }

    // 3. Reuse tab Agoda sẵn có (TUYỆT ĐỐI không đóng/chiếm tab Google Flow)
    if (!chosenPage) {
      chosenPage =
        pages.find((p) => !p.isClosed() && this.isAgodaPhotosUrl(p.url())) ||
        pages.find((p) => !p.isClosed() && this.isAgodaExtranetUrl(p.url()));
    }

    const waitUntilTargetPropertyRendered = async (
      page: Page,
      targetPropId: string,
    ): Promise<void> => {
      // Tuyệt đối không chờ networkidle (Agoda spam analytics gây treo hàng chục giây)
      const deadline = Date.now() + 6000;
      while (Date.now() < deadline) {
        this.checkStop();
        if (page.isClosed()) return;
        if (await this.isAgodaLoginRequired(page)) return;
        const curPropId = extractAgodaPropertyId(page.url());
        const propMatched = !targetPropId || curPropId === targetPropId;
        const hasRenderedContent = await page
          .evaluate(() => {
            const hasImgs = Array.from(document.querySelectorAll('img')).some(
              (im) => {
                const src =
                  im.currentSrc ||
                  im.src ||
                  im.getAttribute('data-src') ||
                  '';
                const r = im.getBoundingClientRect();
                return Boolean(src) || (r.width >= 60 && r.height >= 45);
              },
            );
            if (hasImgs) return true;
            return /\(\s*\d+\s*\)/.test(document.body?.innerText?.slice(0, 1500) || '');
          })
          .catch(() => false);
        if (propMatched && hasRenderedContent) {
          return;
        }
        await this.interruptibleSleep(180);
      }
    };

    let cdpSession: CDPSession | null = null;

    if (!chosenPage) {
      if (!desiredUrl || !this.isAgodaExtranetUrl(desiredUrl)) {
        await browser.close().catch(() => undefined);
        throw new BadRequestException(
          'Chưa thấy tab portal.agoda.com nào trên Chrome Port 9222. Vui lòng nhập link trang ảnh Agoda (VD: https://portal.agoda.com/vi-vn/app/setting/photos/...) để hệ thống tự mở tab mới.',
        );
      }
      this.addLog(
        'info',
        `Đang mở tab mới tới ${desiredUrl} (giữ nguyên các tab Google Flow hiện có)...`,
      );
      chosenPage = await context.newPage();
      cdpSession = await this.applyAgodaCdpPerformanceBoost(chosenPage);
      await chosenPage.bringToFront().catch(() => undefined);
      await chosenPage.goto(desiredUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 25000,
      });
      await waitUntilTargetPropertyRendered(chosenPage, desiredPropId);
    } else {
      cdpSession = await this.applyAgodaCdpPerformanceBoost(chosenPage);
      const currentTabPropId = extractAgodaPropertyId(chosenPage.url());
      const currentCleanUrl = chosenPage.url().replace(/\/+$/, '');
      const desiredCleanUrl = desiredUrl.replace(/\/+$/, '');
      const needForceGoto = Boolean(
        desiredUrl &&
          this.isAgodaExtranetUrl(desiredUrl) &&
          ((desiredPropId && currentTabPropId !== desiredPropId) ||
            (!desiredPropId && currentCleanUrl !== desiredCleanUrl)),
      );

      await chosenPage.bringToFront().catch(() => undefined);
      if (needForceGoto) {
        this.addLog(
          'info',
          `🔄 Đang điều hướng bắt buộc sang Khách sạn #${desiredPropId || 'mới'}: ${desiredUrl}...`,
        );
        await chosenPage.goto(desiredUrl, {
          waitUntil: 'domcontentloaded',
          timeout: 25000,
        });
        await waitUntilTargetPropertyRendered(chosenPage, desiredPropId);
        const confirmedTitle = await chosenPage.title().catch(() => '');
        this.addLog(
          'success',
          `🔗 Đã xác nhận đúng trang Khách sạn #${
            extractAgodaPropertyId(chosenPage.url()) || desiredPropId
          } (${confirmedTitle || 'Agoda Extranet'}).`,
        );
      } else {
        await waitUntilTargetPropertyRendered(chosenPage, desiredPropId);
      }
    }

    await chosenPage.bringToFront().catch(() => undefined);
    await this.interruptibleSleep(200);
    return { browser, page: chosenPage, cdpSession };
  }

  private async withSafePage<T>(
    session: AgodaSessionHandle,
    label: string,
    fn: (page: Page) => Promise<T>,
  ): Promise<T> {
    this.checkStop();
    try {
      if (session.page.isClosed()) {
        throw new Error('Target page, context or browser has been closed');
      }
      return await fn(session.page);
    } catch (err) {
      this.checkStop();
      if (!this.isClosedTargetError(err)) {
        throw err;
      }

      this.addLog(
        'warn',
        `⚠️ Phát hiện mất kết nối CDP trong bước [${label}] — Đang thử tự kết nối lại tab Agoda trên Chrome Port 9222...`,
      );
      if (session.cdpSession) {
        await session.cdpSession.detach().catch(() => undefined);
        session.cdpSession = null;
      }
      if (session.browser) {
        await session.browser.close().catch(() => undefined);
        session.browser = null;
      }

      try {
        const reconnected = await this.connectOrOpenAgodaPage({
          cdpUrl: session.cdpUrl,
          agodaUrl: session.agodaUrl,
          targetTabId: session.targetTabId,
        });
        session.browser = reconnected.browser;
        session.page = reconnected.page;
        session.cdpSession = reconnected.cdpSession;
        this.addLog(
          'success',
          '🔗 Đã kết nối lại thành công tab Agoda trên Chrome Port 9222! Tiếp tục xử lý...',
        );
        return await fn(session.page);
      } catch (reconnErr) {
        const reason =
          reconnErr instanceof Error ? reconnErr.message : String(reconnErr);
        throw new Error(
          `Tab Agoda trên Chrome Port 9222 đã bị đóng hoặc mất kết nối CDP (${reason}). Tiến trình đã dừng an toàn — vui lòng mở lại tab Agoda rồi chạy lại.`,
        );
      }
    }
  }

  private async isAgodaLoginRequired(page: Page): Promise<boolean> {
    const url = page.url().toLowerCase();
    if (/signin|login|auth|sso|account\/login/i.test(url)) {
      return true;
    }
    return page
      .evaluate(() => {
        const pwInput = document.querySelector(
          'input[type="password"]',
        ) as HTMLElement | null;
        if (pwInput) {
          const r = pwInput.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) return true;
        }
        const imgs = Array.from(document.querySelectorAll('img')).filter((im) => {
          const r = im.getBoundingClientRect();
          return r.width >= 90 && r.height >= 70;
        });
        const bodyTxt = (document.body?.innerText || '').trim();
        if (
          imgs.length === 0 &&
          /sign in|log in|đăng nhập|forgot password|quên mật khẩu/i.test(bodyTxt)
        ) {
          return true;
        }
        return false;
      })
      .catch(() => false);
  }

  private async ensureAllPhotosTabActive(page: Page): Promise<string> {
    const title = await page
      .evaluate(() => {
        // Click tab "Mọi ảnh" / "All photos" nếu đang đứng ở tab nhóm khác (TUYỆT ĐỐI không chạm nút xóa)
        const candidates = Array.from(
          document.querySelectorAll(
            '[role="tab"], button, a, div[role="button"]',
          ),
        ) as HTMLElement[];

        for (const el of candidates) {
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0 || r.top > 460) continue;
          const txt = (el.innerText || el.textContent || '')
            .replace(/\s+/g, ' ')
            .trim();
          if (!txt || txt.length > 45) continue;
          if (/xóa|delete|trash|remove/i.test(txt)) continue;
          if (/^(Mọi ảnh|Tất cả ảnh|All photos?)(\s*\(\d+\))?$/i.test(txt)) {
            const selected =
              el.getAttribute('aria-selected') === 'true' ||
              el.classList.contains('active') ||
              el.getAttribute('data-active') === 'true';
            if (!selected) {
              el.click();
            }
            break;
          }
        }

        const heading = document.querySelector('h1, h2, [role="heading"]');
        const headingTxt = (heading?.textContent || '').trim();
        return (
          headingTxt ||
          document.title.replace(/\s*[-|]\s*Agoda.*$/i, '').trim()
        );
      })
      .catch(() => '');

    await this.interruptibleSleep(700);
    return title || 'Agoda Property';
  }

  /**
   * Priority 1: Directly extracts photo lists & section metadata from React Fiber / Props
   * without waiting for DOM lazy-loading or scrolling through hundreds of photos.
   */
  private async extractAgodaSectionsFromReactFiber(
    page: Page,
  ): Promise<RawDomAgodaSection[] | null> {
    const rawFiberData = await page
      .evaluate(() => {
        const headingMatches: Array<{
          text: string;
          top: number;
          count: number | null;
        }> = [];
        const candidates = Array.from(
          document.querySelectorAll('h1, h2, h3, h4, h5, [role="heading"], div, span, p'),
        );
        const seenHeadTxt = new Set<string>();
        for (const el of candidates) {
          if (el.closest('header, nav, footer, [role="dialog"]')) continue;
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0 || r.height > 90) continue;
          const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
          if (!txt || txt.length > 100) continue;
          if (/mọi ảnh|tất cả ảnh|all photos?|tải ảnh lên|upload/i.test(txt)) {
            continue;
          }
          const m = txt.match(/^(.*?)\s*\(\s*(\d+)\s*\)$/);
          if (!m) continue;
          if (seenHeadTxt.has(txt)) continue;
          seenHeadTxt.add(txt);
          headingMatches.push({
            text: txt,
            top: r.top + window.scrollY,
            count: Number(m[2]),
          });
        }
        headingMatches.sort((a, b) => a.top - b.top);

        const propRegex =
          /ảnh cơ sở lưu trú|ảnh nơi lưu trú|property photos?|hình ảnh chỗ nghỉ|ảnh khách sạn|hotel photos?|main property|tổng quan/i;
        const roomRegex =
          /ảnh phòng|room photos?|hạng phòng|phòng ngủ|deluxe|suite|standard|superior|studio|villa|family|twin|double|king|queen/i;

        const propHeading = headingMatches.find(
          (h) => propRegex.test(h.text) && !roomRegex.test(h.text),
        );
        // Nếu trang không ghi tiêu đề riêng cho lưới Cơ sở lưu trú phía trên "Ảnh phòng (...)",
        // trả null để quét thẳng từng lưới DOM theo đúng thứ tự trên-dưới (không lấy nhầm "Ảnh phòng" làm Property).
        if (!propHeading && headingMatches.some((h) => roomRegex.test(h.text))) {
          return null;
        }
        const expectedPropCount = propHeading?.count ?? null;

        // Duyệt tối đa 800 Fiber nodes quanh grid đầu tiên / #root để đảm bảo < 150ms
        const seeds: Element[] = [];
        const firstImg = document.querySelector('img');
        if (firstImg?.parentElement?.parentElement) {
          seeds.push(firstImg.parentElement.parentElement);
        }
        const rootEl =
          document.getElementById('root') ||
          document.getElementById('app') ||
          document.querySelector('main') ||
          document.body;
        if (rootEl) seeds.push(rootEl);

        const queue: Array<Record<string, unknown>> = [];
        const visitedFibers = new Set<unknown>();

        for (const seed of seeds) {
          let cur: Element | null = seed;
          for (let up = 0; up < 5 && cur; up++) {
            for (const k of Object.keys(cur)) {
              if (
                k.startsWith('__reactFiber$') ||
                k.startsWith('__reactInternalInstance$')
              ) {
                const f = (cur as unknown as Record<string, unknown>)[k];
                if (f && typeof f === 'object') {
                  queue.push(f as Record<string, unknown>);
                }
              }
            }
            cur = cur.parentElement;
          }
        }

        const photoArrays: Array<Array<{
          photoId: string;
          thumbUrl: string;
          isMainPhoto: boolean;
        }>> = [];

        const tryParsePhotoArray = (arr: unknown[]): void => {
          if (arr.length < 3 || arr.length > 500) return;
          const first = arr[0];
          if (!first || typeof first !== 'object' || Array.isArray(first)) return;
          const recFirst = first as Record<string, unknown>;
          const keys = Object.keys(recFirst);
          const urlField = [
            'thumbnailUrl',
            'thumbUrl',
            'url',
            'imageUrl',
            'src',
            'photoUrl',
            'originalUrl',
            'largeUrl',
            'path',
          ].find((k) => typeof recFirst[k] === 'string' && String(recFirst[k]).length > 12);
          const idField = [
            'photoId',
            'hotelPhotoId',
            'imageId',
            'mediaId',
            'id',
          ].find((k) => k in recFirst);

          if (!urlField || !idField || keys.length < 2) return;

          const parsed: Array<{
            photoId: string;
            thumbUrl: string;
            isMainPhoto: boolean;
          }> = [];
          const seenUrl = new Set<string>();
          for (const item of arr) {
            if (!item || typeof item !== 'object') continue;
            const rec = item as Record<string, unknown>;
            let rawUrl = String(rec[urlField] || '').trim();
            if (!rawUrl || rawUrl.startsWith('data:')) continue;
            if (rawUrl.startsWith('//')) rawUrl = `https:${rawUrl}`;
            if (!/^https?:\/\//i.test(rawUrl)) {
              if (/hotelImages\//i.test(rawUrl)) {
                rawUrl = `https://pix6.agoda.net/${rawUrl.replace(/^\/+/, '')}`;
              } else {
                continue;
              }
            }
            if (!/(agoda\.net|bstatic\.com|hotelImages)/i.test(rawUrl)) {
              continue;
            }
            if (seenUrl.has(rawUrl)) continue;
            seenUrl.add(rawUrl);

            const pidRaw = rec[idField];
            const photoId =
              pidRaw !== undefined && pidRaw !== null ? String(pidRaw).trim() : '';
            const isMainPhoto = Boolean(
              rec.isMain ||
                rec.isMainPhoto ||
                rec.isPrimary ||
                rec.isCover ||
                rec.mainPhoto,
            );
            parsed.push({ photoId, thumbUrl: rawUrl, isMainPhoto });
          }

          if (parsed.length >= 3) {
            photoArrays.push(parsed);
          }
        };

        const inspectObjForArrays = (obj: unknown, depth: number) => {
          if (!obj || typeof obj !== 'object' || depth > 3) return;
          if (Array.isArray(obj)) {
            tryParsePhotoArray(obj);
            return;
          }
          const rec = obj as Record<string, unknown>;
          for (const k of Object.keys(rec)) {
            const val = rec[k];
            if (Array.isArray(val)) {
              tryParsePhotoArray(val);
            } else if (
              val &&
              typeof val === 'object' &&
              depth < 2 &&
              /photo|image|media|list|data|gallery|section/i.test(k)
            ) {
              inspectObjForArrays(val, depth + 1);
            }
          }
        };

        let budget = 0;
        while (queue.length > 0 && budget < 800) {
          const node = queue.shift()!;
          if (visitedFibers.has(node)) continue;
          visitedFibers.add(node);
          budget += 1;

          if (node.memoizedProps) {
            inspectObjForArrays(node.memoizedProps, 0);
          }
          if (node.memoizedState) {
            let st = node.memoizedState as Record<string, unknown> | null;
            for (let s = 0; s < 8 && st; s++) {
              inspectObjForArrays(st.memoizedState, 0);
              st = (st.next as Record<string, unknown> | null) || null;
            }
          }
          if (node.child && typeof node.child === 'object') {
            queue.push(node.child as Record<string, unknown>);
          }
          if (node.sibling && typeof node.sibling === 'object') {
            queue.push(node.sibling as Record<string, unknown>);
          }
        }

        if (photoArrays.length === 0) return null;
        if (!expectedPropCount && headingMatches.some((h) => roomRegex.test(h.text))) {
          return null;
        }

        // Chọn mảng khớp expectedPropCount nhất (nếu có) hoặc mảng đầy đủ đầu tiên
        photoArrays.sort((a, b) => {
          if (expectedPropCount) {
            const dA = Math.abs(a.length - expectedPropCount);
            const dB = Math.abs(b.length - expectedPropCount);
            if (dA !== dB) return dA - dB;
          }
          return b.length - a.length;
        });

        const bestPropArray = photoArrays[0];
        if (
          expectedPropCount &&
          bestPropArray.length < Math.max(5, Math.floor(expectedPropCount * 0.85))
        ) {
          return null;
        }

        return {
          headingMatches,
          propHeadingText: propHeading?.text || '',
          bestPropArray,
        };
      })
      .catch(() => null);

    if (!rawFiberData || !rawFiberData.bestPropArray?.length) {
      return null;
    }

    const propParsed = parseSectionHeadingText(
      rawFiberData.propHeadingText || '',
      0,
    );
    const propSection: RawDomAgodaSection = {
      sectionId: 'property_main',
      sectionTitle: propParsed.sectionTitle,
      baseName: propParsed.baseName,
      kind: 'property',
      expectedCount:
        propParsed.expectedCount ?? rawFiberData.bestPropArray.length,
      domSectionIndex: 0,
      containerTop: 0,
      cards: rawFiberData.bestPropArray.map((item, idx) => ({
        currentIndex: idx,
        thumbUrl: item.thumbUrl,
        canonicalUrlKey: normalizeAgodaImageKey(item.thumbUrl),
        photoId: item.photoId || extractAgodaPhotoIdFromUrl(item.thumbUrl),
        isMainPhoto: item.isMainPhoto || idx === 0,
        box: {
          left: 0,
          top: idx * 20,
          width: 220,
          height: 160,
          centerX: 110,
          centerY: 80,
        },
        safeDragPoint: { absX: 110, absY: 80 },
      })),
    };

    const sections: RawDomAgodaSection[] = [propSection];
    const otherHeadings = (rawFiberData.headingMatches || []).filter(
      (h) => h.text !== rawFiberData.propHeadingText,
    );
    otherHeadings.forEach((h, i) => {
      const parsed = parseSectionHeadingText(h.text, i + 1);
      if (parsed.kind === 'room') {
        sections.push({
          sectionId: buildSectionId('room', i + 1, parsed.baseName),
          sectionTitle: parsed.sectionTitle,
          baseName: parsed.baseName,
          kind: 'room',
          expectedCount: parsed.expectedCount ?? 0,
          domSectionIndex: i + 1,
          containerTop: h.top,
          cards: [],
        });
      }
    });

    return sections;
  }

  /**
   * O(N) Section-Scoped DOM scanner running strictly at native 1:1 scale (zoom = 100%)
   * and reading lazy URL attributes (`data-src`, `data-original`, `srcset`) immediately.
   */
  private async scanLiveAgodaSections(
    page: Page,
    options?: { includeHeadingStubs?: boolean },
  ): Promise<RawDomAgodaSection[]> {
    const includeHeadingStubs = options?.includeHeadingStubs ?? false;

    const rawEval = await page.evaluate(
      ({ collectHeadings }) => {
        const minW = 95;
        const minH = 70;
        const maxW = 680;
        const maxH = 580;
        const rowBand = 40;

        const readImgUrl = (img: HTMLImageElement): string => {
          const candidates = [
            img.currentSrc,
            img.src,
            img.getAttribute('data-src'),
            img.getAttribute('data-original'),
            img.getAttribute('data-lazy-src'),
          ];
          for (const c of candidates) {
            const clean = (c || '').trim();
            if (clean && !clean.startsWith('data:')) return clean;
          }
          const srcset = (img.getAttribute('srcset') || '').trim();
          if (srcset) {
            const first = srcset.split(',')[0]?.trim().split(/\s+/)[0];
            if (first && !first.startsWith('data:')) return first;
          }
          return '';
        };

        const extractPhotoIdFromFiber = (startEl: Element | null): string => {
          const seenObjs = new Set<unknown>();
          const idKeys = [
            'photoId',
            'hotelPhotoId',
            'imageId',
            'mediaId',
            'pictureId',
            'id',
          ];

          const searchObject = (obj: unknown, depth: number): string => {
            if (!obj || typeof obj !== 'object' || depth > 4) return '';
            if (seenObjs.has(obj)) return '';
            seenObjs.add(obj);

            const rec = obj as Record<string, unknown>;
            for (const key of idKeys) {
              const val = rec[key];
              if (typeof val === 'number' && Number.isFinite(val) && val > 1000) {
                return String(val);
              }
              if (typeof val === 'string' && /^\d{4,}$/.test(val.trim())) {
                return val.trim();
              }
            }

            const nestedKeys = ['photo', 'image', 'item', 'data', 'media', 'card'];
            for (const nk of nestedKeys) {
              if (rec[nk] && typeof rec[nk] === 'object') {
                const found = searchObject(rec[nk], depth + 1);
                if (found) return found;
              }
            }
            return '';
          };

          let el: Element | null = startEl;
          for (let up = 0; up < 6 && el; up++) {
            const ownKeys = Object.keys(el);
            for (const k of ownKeys) {
              if (
                k.startsWith('__reactFiber$') ||
                k.startsWith('__reactProps$') ||
                k.startsWith('__reactInternalInstance$')
              ) {
                const fiberOrProps = (el as unknown as Record<string, unknown>)[
                  k
                ] as Record<string, unknown> | undefined;
                if (!fiberOrProps || typeof fiberOrProps !== 'object') continue;
                if ('memoizedProps' in fiberOrProps) {
                  let f: Record<string, unknown> | null = fiberOrProps;
                  for (let fUp = 0; fUp < 4 && f; fUp++) {
                    const found = searchObject(f.memoizedProps, 0);
                    if (found) return found;
                    f = (f.return as Record<string, unknown> | null) || null;
                  }
                } else {
                  const found = searchObject(fiberOrProps, 0);
                  if (found) return found;
                }
              }
            }
            el = el.parentElement;
          }
          return '';
        };

        const extractPhotoIdFromDomOrUrl = (
          cardEl: Element,
          src: string,
        ): string => {
          let cur: Element | null = cardEl;
          for (let i = 0; i < 6 && cur; i++) {
            const attrs = [
              'data-photo-id',
              'data-image-id',
              'data-rbd-draggable-id',
              'data-dnd-id',
              'data-id',
              'data-testid',
              'id',
            ];
            for (const attr of attrs) {
              const val = (cur.getAttribute(attr) || '').trim();
              if (!val) continue;
              const numMatch = val.match(/(\d{4,})/);
              if (numMatch?.[1]) return numMatch[1];
            }
            cur = cur.parentElement;
          }
          const mUrl =
            src.match(/\/hotelImages\/\d+\/(\d{4,})\//i) ||
            src.match(/[?&](?:photoId|imageId|id)=(\d{3,})/i) ||
            src.match(/\/(\d{5,})(?:_[a-z0-9]+)?\.(?:jpe?g|png|webp|avif)/i);
          return mUrl?.[1] || '';
        };

        const allImgs = Array.from(
          document.querySelectorAll('img'),
        ) as HTMLImageElement[];
        const validImgEntries: Array<{
          img: HTMLImageElement;
          rect: DOMRect;
          src: string;
        }> = [];
        for (const img of allImgs) {
          if (img.closest('header, nav, footer, .navbar, [role="dialog"]')) {
            continue;
          }
          const addTile = img.closest('button, [data-testid*="add"], [class*="add-photo"], [class*="upload"]');
          const addText = (addTile?.textContent || img.parentElement?.textContent || '')
            .replace(/\s+/g, ' ')
            .trim();
          if (/^(?:Thêm ảnh|Add photo|Upload photo|Tải ảnh lên?)$/i.test(addText)) {
            continue;
          }
          const src = readImgUrl(img);
          if (!src) continue;
          if (/(logo|avatar|icon|sprite|flag|\.svg($|\?))/i.test(src)) continue;
          const ir = img.getBoundingClientRect();
          if (ir.width < minW || ir.height < minH) continue;
          if (ir.width > maxW || ir.height > maxH) continue;
          validImgEntries.push({ img, rect: ir, src });
        }

        // O(N) Pre-index đếm số validImgs trong từng ancestor (tối đa 10 cấp)
        const ancestorCount = new Map<HTMLElement, number>();
        for (const entry of validImgEntries) {
          let p: HTMLElement | null = entry.img.parentElement;
          for (let d = 0; d < 10 && p; d++) {
            if (p === document.body || p === document.documentElement) break;
            ancestorCount.set(p, (ancestorCount.get(p) || 0) + 1);
            p = p.parentElement;
          }
        }

        const findGridAndCard = (
          img: HTMLImageElement,
          ir: DOMRect,
        ): { gridContainer: HTMLElement; cardRoot: HTMLElement } => {
          let singleCard: HTMLElement = img.parentElement || img;
          let cur: HTMLElement | null = img.parentElement;
          for (let step = 0; step < 9 && cur; step++) {
            if (cur === document.body || cur === document.documentElement) break;
            const cnt = ancestorCount.get(cur) || 0;
            const cr = cur.getBoundingClientRect();
            if (cnt === 1 && cr.width <= ir.width * 2.3) {
              singleCard = cur;
              cur = cur.parentElement;
              continue;
            }
            if (cnt >= 2) {
              let directCard = singleCard;
              while (
                directCard.parentElement &&
                directCard.parentElement !== cur
              ) {
                directCard = directCard.parentElement;
              }
              return { gridContainer: cur, cardRoot: directCard };
            }
            cur = cur.parentElement;
          }

          cur = singleCard.parentElement;
          for (let step = 0; step < 6 && cur; step++) {
            if (cur === document.body || cur === document.documentElement) break;
            const style = window.getComputedStyle(cur);
            const cr = cur.getBoundingClientRect();
            const isGridLike =
              style.display.includes('grid') ||
              (style.display.includes('flex') && style.flexWrap === 'wrap') ||
              cr.width >= 480;
            if (isGridLike && (ancestorCount.get(cur) || 0) === 1) {
              let directCard = singleCard;
              while (
                directCard.parentElement &&
                directCard.parentElement !== cur
              ) {
                directCard = directCard.parentElement;
              }
              return { gridContainer: cur, cardRoot: directCard };
            }
            cur = cur.parentElement;
          }

          return {
            gridContainer: singleCard.parentElement || document.body,
            cardRoot: singleCard,
          };
        };

        const findHeadingForGrid = (gridEl: HTMLElement): string => {
          const gridTop = gridEl.getBoundingClientRect().top + window.scrollY;
          const candidates: Array<{
            text: string;
            bottom: number;
            score: number;
          }> = [];

          const evaluateCandidateEl = (node: Element | null) => {
            if (!node) return;
            const inspectTarget = (el: Element) => {
              if (gridEl.contains(el)) return;
              const r = el.getBoundingClientRect();
              if (r.width <= 0 || r.height <= 0) return;
              const absBottom = r.bottom + window.scrollY;
              if (absBottom > gridTop + 14 || gridTop - absBottom > 280) return;
              const raw = (el.textContent || '').replace(/\s+/g, ' ').trim();
              if (!raw || raw.length > 120) return;
              if (/mọi ảnh|tất cả ảnh|all photos?|tải ảnh lên|upload/i.test(raw)) {
                return;
              }
              const hasCount = /\(\s*\d+\s*\)$/.test(raw);
              const hasKeyword =
                /ảnh cơ sở lưu trú|property photos?|hình ảnh chỗ nghỉ|room|suite|deluxe|standard|superior|studio|villa|family|twin|double|king|queen|phòng/i.test(
                  raw,
                );
              const isHeadingTag =
                /^H[1-5]$/.test(el.tagName) ||
                el.getAttribute('role') === 'heading';
              if (!hasCount && !hasKeyword && !isHeadingTag) return;

              let score = 0;
              if (hasCount) score += 100;
              if (hasKeyword) score += 40;
              if (isHeadingTag) score += 25;
              score -= Math.max(0, gridTop - absBottom) * 0.1;
              candidates.push({ text: raw, bottom: absBottom, score });
            };

            inspectTarget(node);
            const innerEls = Array.from(
              node.querySelectorAll(
                'h1, h2, h3, h4, h5, [role="heading"], p, span, div',
              ),
            ).slice(0, 10);
            for (const child of innerEls) {
              inspectTarget(child);
            }
          };

          let cur: Element | null = gridEl;
          for (let up = 0; up < 4 && cur; up++) {
            let sib: Element | null = cur.previousElementSibling;
            for (let s = 0; s < 4 && sib; s++) {
              evaluateCandidateEl(sib);
              sib = sib.previousElementSibling;
            }
            cur = cur.parentElement;
          }

          if (candidates.length === 0) return '';
          candidates.sort((a, b) =>
            b.score !== a.score ? b.score - a.score : b.bottom - a.bottom,
          );
          return candidates[0].text;
        };

        const groupMap = new Map<
          HTMLElement,
          {
            containerTop: number;
            headingText: string;
            cards: Array<{
              thumbUrl: string;
              canonicalUrlKey: string;
              photoId: string;
              isMainPhoto: boolean;
              box: {
                left: number;
                top: number;
                width: number;
                height: number;
                centerX: number;
                centerY: number;
              };
              safeDragPoint: {
                absX: number;
                absY: number;
              };
            }>;
            seenKeys: Set<string>;
          }
        >();

        for (const { img, rect: ir, src } of validImgEntries) {
          const { gridContainer, cardRoot } = findGridAndCard(img, ir);
          const cr = cardRoot.getBoundingClientRect();
          const absTop = cr.top + window.scrollY;
          const absLeft = cr.left + window.scrollX;

          let canonicalUrlKey = src;
          try {
            const u = new URL(src, 'https://portal.agoda.com');
            canonicalUrlKey = `${u.hostname.toLowerCase().replace(/^pix\d+\./, 'pix.').replace(/^q-xx\./, 'pix.')}${u.pathname}`.toLowerCase();
          } catch {
            canonicalUrlKey = src.split(/[?#]/)[0].toLowerCase();
          }

          let group = groupMap.get(gridContainer);
          if (!group) {
            const gr = gridContainer.getBoundingClientRect();
            group = {
              containerTop: gr.top + window.scrollY,
              headingText: findHeadingForGrid(gridContainer),
              cards: [],
              seenKeys: new Set<string>(),
            };
            groupMap.set(gridContainer, group);
          }

          const bucketStep = 25;
          const dedupeKey = `${canonicalUrlKey}_${Math.round(absLeft / bucketStep)}_${Math.round(absTop / bucketStep)}`;
          if (group.seenKeys.has(dedupeKey)) continue;
          group.seenKeys.add(dedupeKey);

          const photoId =
            extractPhotoIdFromFiber(cardRoot) ||
            extractPhotoIdFromDomOrUrl(cardRoot, src);

          const cardText = (cardRoot.innerText || cardRoot.textContent || '')
            .replace(/\s+/g, ' ')
            .trim();
          if (
            /^\+?\s*(thêm ảnh|add photo|add photos|tải ảnh lên|upload photo)/i.test(
              cardText,
            )
          ) {
            continue;
          }
          const isMainPhoto =
            /ảnh chính|ảnh đại diện|main photo|primary photo|cover photo|ảnh bìa/i.test(
              cardText,
            );

          const absX = ir.left + window.scrollX + ir.width * 0.52;
          const absY = ir.top + window.scrollY + ir.height * 0.54;

          group.cards.push({
            thumbUrl: src,
            canonicalUrlKey,
            photoId,
            isMainPhoto,
            box: {
              left: absLeft,
              top: absTop,
              width: cr.width,
              height: cr.height,
              centerX: ir.left + ir.width / 2,
              centerY: ir.top + ir.height / 2,
            },
            safeDragPoint: { absX, absY },
          });
        }

        const sortedGroups = Array.from(groupMap.values())
          .filter((g) => g.cards.length > 0)
          .sort((a, b) => a.containerTop - b.containerTop);

        const sectionsOut = sortedGroups.map((g, gIdx) => {
          g.cards.sort((a, b) =>
            Math.abs(a.box.top - b.box.top) < rowBand
              ? a.box.left - b.box.left
              : a.box.top - b.box.top,
          );
          return {
            domSectionIndex: gIdx,
            containerTop: g.containerTop,
            headingText: g.headingText,
            cards: g.cards.map((c, idx) => ({
              currentIndex: idx,
              thumbUrl: c.thumbUrl,
              canonicalUrlKey: c.canonicalUrlKey,
              photoId: c.photoId,
              isMainPhoto: c.isMainPhoto,
              box: c.box,
              safeDragPoint: c.safeDragPoint,
            })),
          };
        });

        let firstRoomHeadingTop = 0;
        const propHeadingRegex =
          /ảnh cơ sở lưu trú|ảnh nơi lưu trú|property photos?|hình ảnh chỗ nghỉ|ảnh khách sạn|hotel photos?|main property|tổng quan/i;
        const roomHeadingRegex =
          /ảnh phòng|room photos?|hạng phòng|phòng ngủ|deluxe|suite|standard|superior|studio|villa|family|twin|double|king|queen/i;
        const allHeadingNodes = Array.from(
          document.querySelectorAll('h1, h2, h3, h4, h5, [role="heading"], div, span, p'),
        );
        for (const el of allHeadingNodes) {
          if (el.closest('header, nav, footer, [role="dialog"]')) continue;
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0 || r.height > 90) continue;
          const raw = (el.textContent || '').replace(/\s+/g, ' ').trim();
          if (!raw || raw.length > 100) continue;
          if (/mọi ảnh|tất cả ảnh|all photos?|tải ảnh lên|upload/i.test(raw)) {
            continue;
          }
          if (roomHeadingRegex.test(raw) && !propHeadingRegex.test(raw)) {
            const absTopH = r.top + window.scrollY;
            if (firstRoomHeadingTop === 0 || absTopH < firstRoomHeadingTop) {
              firstRoomHeadingTop = absTopH;
            }
          }
        }

        const headingStubs: Array<{ text: string; top: number }> = [];
        if (collectHeadings) {
          const seenH = new Set<string>();
          for (const el of allHeadingNodes) {
            if (el.closest('header, nav, footer, [role="dialog"]')) continue;
            const r = el.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0 || r.height > 90) continue;
            const raw = (el.textContent || '').replace(/\s+/g, ' ').trim();
            if (!raw || raw.length > 100) continue;
            if (/mọi ảnh|tất cả ảnh|all photos?|tải ảnh lên|upload/i.test(raw)) {
              continue;
            }
            if (!/\(\s*\d+\s*\)$/.test(raw)) continue;
            if (seenH.has(raw)) continue;
            seenH.add(raw);
            headingStubs.push({ text: raw, top: r.top + window.scrollY });
          }
          headingStubs.sort((a, b) => a.top - b.top);
        }

        return { sectionsOut, headingStubs, firstRoomHeadingTop };
      },
      { collectHeadings: includeHeadingStubs },
    );

    const firstRoomTop = rawEval.firstRoomHeadingTop || 0;
    const parsedSections: RawDomAgodaSection[] = rawEval.sectionsOut.map(
      (raw) => {
        const parsed = parseSectionHeadingText(
          raw.headingText,
          raw.domSectionIndex,
        );
        // Nếu lưới #1 nằm phía trên tiêu đề "Ảnh phòng (...)" mà không có tiêu đề tường minh, luôn coi là Cơ sở lưu trú
        const isAboveFirstRoom =
          raw.domSectionIndex === 0 &&
          firstRoomTop > 0 &&
          raw.containerTop + 20 < firstRoomTop;
        const effectiveKind: AgodaSectionKind = isAboveFirstRoom
          ? 'property'
          : parsed.kind;
        const effectiveTitle =
          effectiveKind === 'property' && !raw.headingText
            ? 'Ảnh cơ sở lưu trú / Tòa nhà & Dịch vụ'
            : parsed.sectionTitle;
        const effectiveBaseName =
          effectiveKind === 'property' && !raw.headingText
            ? 'Ảnh cơ sở lưu trú / Tòa nhà & Dịch vụ'
            : parsed.baseName;

        return {
          sectionId: buildSectionId(
            effectiveKind,
            raw.domSectionIndex,
            effectiveBaseName,
          ),
          sectionTitle: effectiveTitle,
          baseName: effectiveBaseName,
          kind: effectiveKind,
          expectedCount: parsed.expectedCount,
          domSectionIndex: raw.domSectionIndex,
          containerTop: raw.containerTop,
          cards: raw.cards.map((card, idx) => ({
            ...card,
            currentIndex: idx,
          })),
        };
      },
    );

    if (
      parsedSections.length > 0 &&
      !parsedSections.some((s) => s.kind === 'property')
    ) {
      const firstSec = parsedSections[0];
      const looksExplicitRoom =
        /ảnh phòng|room photos?|hạng phòng|phòng ngủ|deluxe|suite|standard|superior|studio|villa|family|twin|double|king|queen/i.test(
          firstSec.sectionTitle,
        ) &&
        !/ảnh cơ sở lưu trú|ảnh nơi lưu trú|property photos?|hình ảnh chỗ nghỉ|ảnh khách sạn|hotel photos?/i.test(
          firstSec.sectionTitle,
        );
      if (!looksExplicitRoom) {
        firstSec.kind = 'property';
        firstSec.sectionId = 'property_main';
      }
    }

    if (includeHeadingStubs && rawEval.headingStubs.length > 0) {
      const existingTitles = new Set(
        parsedSections.map((s) => s.sectionTitle.toLowerCase()),
      );
      let nextIdx = parsedSections.length;
      for (const stub of rawEval.headingStubs) {
        if (existingTitles.has(stub.text.toLowerCase())) continue;
        const pStub = parseSectionHeadingText(stub.text, nextIdx);
        if (pStub.kind === 'room') {
          parsedSections.push({
            sectionId: buildSectionId('room', nextIdx, pStub.baseName),
            sectionTitle: pStub.sectionTitle,
            baseName: pStub.baseName,
            kind: 'room',
            expectedCount: pStub.expectedCount ?? 0,
            domSectionIndex: nextIdx,
            containerTop: stub.top,
            cards: [],
          });
          existingTitles.add(pStub.sectionTitle.toLowerCase());
          nextIdx += 1;
        }
      }
    }

    return parsedSections;
  }

  /**
   * Ultra-fast scoped scanner (< 3s typical, 12s hard cap):
   * - Priority 1: Direct React Fiber / Props extraction (0 scroll)
   * - Priority 2: Temporary `zoom = 0.35` + short Node-controlled scroll ticks
   *   scoped strictly to the bottom boundary of `[Ảnh cơ sở lưu trú]` (NEVER scrolls
   *   through hundreds of room-type photos below).
   */
  private async preloadPropertySectionFast(
    session: AgodaSessionHandle,
  ): Promise<RawDomAgodaSection[]> {
    // Priority 1: React Fiber state
    const fiberSections = await this.withSafePage(
      session,
      'Đọc React State',
      (page) => this.extractAgodaSectionsFromReactFiber(page),
    );
    if (fiberSections && fiberSections.length > 0) {
      const propSec =
        fiberSections.find((s) => s.kind === 'property') || fiberSections[0];
      this.addLog(
        'success',
        `⚡ Đọc thẳng React State (< 0.5s): lấy ngay ${propSec.cards.length} ảnh [${propSec.sectionTitle}] không cần cuộn trang!`,
      );
      return fiberSections;
    }

    // Priority 2: Cuộn tự nhiên theo từng bước (không mở viewport ảo, không ẩn section)
    this.addLog(
      'info',
      '🔍 Đang quét các khu vực ảnh trên Viewport thật 1:1 (tách riêng Ảnh cơ sở lưu trú và Ảnh phòng)...',
    );

    const collectedPropertyMap = new Map<string, RawDomAgodaCard>();
    let bestPropertyHeader = 'Ảnh cơ sở lưu trú / Tòa nhà & Dịch vụ';
    let bestPropertyExpected: number | null = null;
    let latestSections: RawDomAgodaSection[] = [];

    try {
      await this.withSafePage(session, 'Đưa trang về đầu lưới tự nhiên', async (page) => {
        await this.cleanupStaleIsolationDom(page).catch(() => undefined);
        await this.clearAnyDeviceMetricsOverride(session).catch(() => undefined);
        await page
          .evaluate(() => window.scrollTo(0, 0))
          .catch(() => undefined);
      });
      await this.interruptibleSleep(120);

      const hardDeadline = Date.now() + 15_000;
      let prevCount = 0;
      let unchangedTicks = 0;

      for (let tick = 0; tick < 16; tick++) {
        this.checkStop();
        if (Date.now() > hardDeadline) break;

        const sectionsNow = await this.withSafePage(
          session,
          `Quét khung nhanh #${tick + 1}`,
          (page) =>
            this.scanLiveAgodaSections(page, {
              includeHeadingStubs: true,
            }),
        );
        latestSections = sectionsNow;

        const propSecNow = sectionsNow.find((s) => s.kind === 'property');
        if (propSecNow) {
          if (propSecNow.sectionTitle) {
            bestPropertyHeader = propSecNow.sectionTitle;
          }
          if (propSecNow.expectedCount) {
            bestPropertyExpected = propSecNow.expectedCount;
          }
          for (const card of propSecNow.cards) {
            const key =
              card.photoId || card.canonicalUrlKey || card.thumbUrl;
            if (key && !collectedPropertyMap.has(key)) {
              collectedPropertyMap.set(key, {
                ...card,
                currentIndex: collectedPropertyMap.size,
              });
            }
          }
        }

        const firstRoomWithCardsOrHeading = sectionsNow.find(
          (s) => s.kind === 'room' && s.containerTop > 0,
        );

        const navMetrics = await this.withSafePage(
          session,
          'Cuộn một nhịp ngắn',
          (page) =>
            page.evaluate(
              (roomBoundaryTop) => {
                const docH = Math.max(
                  document.documentElement.scrollHeight,
                  document.body?.scrollHeight || 0,
                );
                const curY = window.scrollY;
                const vh = window.innerHeight || 720;
                const passedRoomBoundary =
                  roomBoundaryTop > 0 && curY + vh >= roomBoundaryTop + 180;
                const atBottom = curY + vh >= docH - 40;

                if (!passedRoomBoundary && !atBottom) {
                  window.scrollBy({
                    top: Math.max(360, Math.round(vh * 0.85)),
                    behavior: 'instant' as ScrollBehavior,
                  });
                }
                return { passedRoomBoundary, atBottom };
              },
              firstRoomWithCardsOrHeading?.containerTop || 0,
            ),
        );

        const gotCount = collectedPropertyMap.size;
        if (bestPropertyExpected && gotCount >= bestPropertyExpected) {
          break;
        }
        if (navMetrics.passedRoomBoundary || navMetrics.atBottom) {
          break;
        }
        if (gotCount === prevCount && tick >= 2) {
          unchangedTicks += 1;
          if (unchangedTicks >= 2) break;
        } else {
          unchangedTicks = 0;
        }
        prevCount = gotCount;
        await this.interruptibleSleep(120);
      }

      await this.withSafePage(session, 'Cuộn về đầu trang', async (page) => {
        await page.evaluate(() => window.scrollTo(0, 0)).catch(() => undefined);
      });
    } finally {
      await this.clearAnyDeviceMetricsOverride(session).catch(() => undefined);
      await this.interruptibleSleep(120).catch(() => undefined);
    }

    // Hợp nhất các card đã gom trong suốt các nhịp cuộn vào section 'property'
    if (latestSections.length > 0) {
      const propIdx = latestSections.findIndex((s) => s.kind === 'property');
      if (
        propIdx >= 0 &&
        collectedPropertyMap.size > latestSections[propIdx].cards.length
      ) {
        latestSections[propIdx] = {
          ...latestSections[propIdx],
          sectionTitle: bestPropertyHeader,
          expectedCount: bestPropertyExpected,
          cards: Array.from(collectedPropertyMap.values()).map((c, idx) => ({
            ...c,
            currentIndex: idx,
          })),
        };
      }
      return latestSections;
    }

    return this.scanLiveAgodaSections(session.page, {
      includeHeadingStubs: true,
    });
  }

  private async fetchThumbnailBuffers(
    page: Page | null,
    cards: Array<{ thumbUrl: string }>,
    signal: AbortSignal,
  ): Promise<Array<Buffer | null>> {
    const results: Array<Buffer | null> = new Array(cards.length).fill(null);
    let cursor = 0;
    const concurrency = 16;

    const worker = async () => {
      while (cursor < cards.length) {
        if (this.stopRequested || signal.aborted) return;
        const idx = cursor++;
        const rawUrl = cards[idx].thumbUrl;
        const fastUrl = optimizeAgodaThumbUrlForAi(rawUrl);
        let rawBuf: Buffer | null = null;

        try {
          const resp = await axios.get<ArrayBuffer>(fastUrl, {
            responseType: 'arraybuffer',
            timeout: 6000,
            signal,
            headers: {
              'User-Agent': CHROME_UA,
              Referer: 'https://portal.agoda.com/',
            },
          });
          rawBuf = Buffer.from(resp.data);
        } catch {
          rawBuf = null;
        }

        if (!rawBuf && fastUrl !== rawUrl) {
          try {
            const resp = await axios.get<ArrayBuffer>(rawUrl, {
              responseType: 'arraybuffer',
              timeout: 6000,
              signal,
              headers: {
                'User-Agent': CHROME_UA,
                Referer: 'https://portal.agoda.com/',
              },
            });
            rawBuf = Buffer.from(resp.data);
          } catch {
            rawBuf = null;
          }
        }

        if (!rawBuf && page && !page.isClosed()) {
          try {
            const resp = await page.request.get(rawUrl, { timeout: 6000 });
            if (resp.ok()) {
              rawBuf = Buffer.from(await resp.body());
            }
          } catch {
            rawBuf = null;
          }
        }

        if (rawBuf && rawBuf.length > 0) {
          results[idx] = rawBuf;
        }
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(concurrency, cards.length) }, () =>
        worker(),
      ),
    );
    return results;
  }

  async proxyThumbnail(
    rawUrl: string,
  ): Promise<{ buffer: Buffer; contentType: string }> {
    const clean = (rawUrl || '').trim();
    if (!clean) {
      throw new BadRequestException('Thiếu URL thumbnail.');
    }
    let parsed: URL;
    try {
      parsed = new URL(clean);
    } catch {
      throw new BadRequestException('URL thumbnail không hợp lệ.');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new BadRequestException('Giao thức không được hỗ trợ.');
    }
    const host = parsed.hostname.toLowerCase();
    const allowed =
      host === 'agoda.net' ||
      host.endsWith('.agoda.net') ||
      host === 'agoda.com' ||
      host.endsWith('.agoda.com') ||
      host.endsWith('.bstatic.com');
    if (!allowed) {
      throw new BadRequestException(
        'Chỉ cho phép proxy ảnh từ CDN hợp lệ của Agoda.',
      );
    }

    const resp = await axios.get<ArrayBuffer>(parsed.toString(), {
      responseType: 'arraybuffer',
      timeout: 10000,
      headers: {
        'User-Agent': CHROME_UA,
        Referer: 'https://portal.agoda.com/',
      },
    });
    const contentType =
      String(resp.headers['content-type'] || '').split(';')[0] || 'image/jpeg';
    return { buffer: Buffer.from(resp.data), contentType };
  }

  private async rankSectionPhotosWithGemini(params: {
    page: Page | null;
    propertyId: string;
    section: RawDomAgodaSection | AgodaPhotoSection;
    cards: Array<{
      currentIndex: number;
      thumbUrl: string;
      canonicalUrlKey: string;
      photoId: string;
      isMainPhoto: boolean;
    }>;
    apiKey: string;
    tierOrder: AgodaPhotoTierKey[];
    roomTierOrder: AgodaRoomTierKey[];
    forceReanalyze?: boolean;
  }): Promise<{ rankedPhotos: AgodaPhotoItem[]; modelsUsed: string[] }> {
    const {
      page,
      propertyId,
      section,
      cards,
      apiKey,
      tierOrder,
      roomTierOrder,
      forceReanalyze,
    } = params;

    const isRoom = section.kind === 'room';
    if (forceReanalyze && propertyId) {
      const removed = this.cacheService.clearHotelCache(propertyId);
      this.addLog(
        'info',
        `🗑️ Đã xóa cache khách sạn #${propertyId} (${removed} ảnh) để phân tích AI mới từ đầu.`,
      );
    }

    // Bước 1: Kiểm tra Cache bền vững theo hotelId + photoId/canonicalUrlKey (0ms)
    this.state.phase = 'scanning_cache';
    const resultItems: Array<AgodaPhotoItem | null> = new Array(cards.length).fill(
      null,
    );
    const uncachedIndices: number[] = [];

    for (let idx = 0; idx < cards.length; idx++) {
      const card = cards[idx];
      const resolvedPhotoId =
        card.photoId || extractAgodaPhotoIdFromUrl(card.thumbUrl);
      const canonicalUrlKey =
        card.canonicalUrlKey || normalizeAgodaImageKey(card.thumbUrl);
      const uniqueId =
        resolvedPhotoId ||
        `${section.sectionId}_${canonicalUrlKey}` ||
        `${section.sectionId}_idx_${card.currentIndex}`;

      const cached =
        !forceReanalyze && propertyId
          ? this.cacheService.getCachedEntry(
              propertyId,
              resolvedPhotoId,
              canonicalUrlKey,
              section.kind,
            )
          : null;

      if (cached) {
        resultItems[idx] = {
          id: uniqueId,
          photoId: resolvedPhotoId,
          sectionId: section.sectionId,
          sectionTitle: section.sectionTitle,
          sectionKind: section.kind,
          currentIndex: card.currentIndex,
          targetIndex: card.currentIndex,
          thumbUrl: card.thumbUrl,
          canonicalUrlKey,
          isMainPhoto: card.isMainPhoto,
          tier: cached.tier,
          roomTier: isRoom
            ? cached.roomTier || 'room_4_bathroom_other'
            : undefined,
          subScore: cached.subScore,
          isNightShot: cached.isNightShot,
          aiReason: `${cached.aiReason} (Cache)`,
        };
      } else {
        uncachedIndices.push(idx);
      }
    }

    const cacheHits = cards.length - uncachedIndices.length;
    const cacheMisses = uncachedIndices.length;
    this.state.cacheHitsCount = cacheHits;
    this.state.cacheMissesCount = cacheMisses;
    this.state.rankedPhotos = cacheHits;
    this.state.phaseProgressPct = cacheMisses === 0 ? 100 : 15;
    this.emitState();

    this.addLog(
      cacheHits > 0 ? 'success' : 'info',
      `💾 Đã dùng lại cache ${cacheHits}/${cards.length} ảnh (0ms), cần phân tích mới ${cacheMisses} ảnh.`,
    );

    const modelSet = new Set<string>(this.state.modelsUsed);

    const apiAllowed = this.aiHub
      ? this.aiHub.isWorkflowEnabled('tool_agoda_sorter_audit', apiKey)
      : this.geminiClient.hasAnyActiveKey(apiKey);

    if (cacheMisses > 0 && !apiAllowed) {
      this.addLog(
        'warn',
        `📴 Công tắc API Agoda đang TẮT → dùng ${cacheHits} ảnh Cache và giữ thứ tự mặc định cho ${cacheMisses} ảnh chưa phân tích (0 Token).`,
      );
      for (const origIdx of uncachedIndices) {
        const card = cards[origIdx];
        const resolvedPhotoId =
          card.photoId || extractAgodaPhotoIdFromUrl(card.thumbUrl);
        const canonicalUrlKey =
          card.canonicalUrlKey || normalizeAgodaImageKey(card.thumbUrl);
        const uniqueId =
          resolvedPhotoId ||
          `${section.sectionId}_${canonicalUrlKey}` ||
          `${section.sectionId}_idx_${card.currentIndex}`;
        resultItems[origIdx] = {
          id: uniqueId,
          photoId: resolvedPhotoId,
          sectionId: section.sectionId,
          sectionTitle: section.sectionTitle,
          sectionKind: section.kind,
          currentIndex: card.currentIndex,
          targetIndex: card.currentIndex,
          thumbUrl: card.thumbUrl,
          canonicalUrlKey,
          isMainPhoto: card.isMainPhoto,
          tier: '7_rooms_other',
          roomTier: isRoom ? 'room_4_bathroom_other' : undefined,
          subScore: 50 + card.currentIndex,
          isNightShot: false,
          aiReason: 'API TẮT — Giữ mặc định Offline',
        };
      }
      this.state.rankedPhotos = cards.length;
      this.state.phaseProgressPct = 100;
      this.emitState();
    } else if (cacheMisses > 0) {
      this.state.phase = 'ai_contact_sheet';
      this.state.step = `Đang tải ${cacheMisses} thumbnail nhẹ để ghép Contact Sheet 5x4 (20 ảnh/tấm)...`;
      this.emitState();

      const uncachedCards = uncachedIndices.map((i) => cards[i]);
      const resizedBuffers = await this.fetchThumbnailBuffers(
        page,
        uncachedCards,
        this.activeAbortController!.signal,
      );
      this.checkStop();

      const BATCH_SIZE = 20;
      const totalBatches = Math.ceil(uncachedCards.length / BATCH_SIZE);
      let completedBatches = 0;
      let doneUncachedCount = 0;
      let nextBatchCursor = 0;
      const CONCURRENCY = Math.min(4, totalBatches);

      const batchWorker = async () => {
        while (true) {
          if (this.stopRequested) return;
          const b = nextBatchCursor++;
          if (b >= totalBatches) return;

          const startIdx = b * BATCH_SIZE;
          const endIdx = Math.min(uncachedCards.length, startIdx + BATCH_SIZE);
          const batchLen = endIdx - startIdx;
          const batchTiles = resizedBuffers.slice(startIdx, endIdx);

          let contactSheetBuf: Buffer | null = null;
          try {
            contactSheetBuf = await buildContactSheetJpeg(batchTiles, {
              cols: 5,
              tileWidth: 300,
              tileHeight: 225,
              quality: 70,
            });
          } catch {
            contactSheetBuf = null;
          }

          const promptText = isRoom
            ? buildAgodaRoomContactSheetPrompt(
                batchLen,
                section.sectionTitle,
                5,
              )
            : buildAgodaContactSheetPrompt(batchLen, 5);

          const parts: unknown[] = [{ text: promptText }];
          if (contactSheetBuf) {
            parts.push({
              inlineData: {
                mimeType: 'image/jpeg',
                data: contactSheetBuf.toString('base64'),
              },
            });
          }

          let usedModelLabel = '';
          const cacheUpserts: CachedAgodaPhotoClassification[] = [];

          if (isRoom) {
            let decoded = new Map<
              number,
              ReturnType<typeof decodeContactSheetAgodaRoomAiRows> extends Map<
                number,
                infer V
              >
                ? V
                : never
            >();
            if (contactSheetBuf) {
              try {
                const resp = this.aiHub
                  ? await this.aiHub.generateJsonForWorkflow(
                      'tool_agoda_sorter_audit',
                      parts,
                      {
                        profile: 'vision_bulk',
                        apiKey: apiKey || undefined,
                        timeoutMs: 8_000,
                        maxAttempts: 12,
                        temperature: 0,
                        maxOutputTokens: 1200,
                        disableThinking: true,
                        signal: this.activeAbortController?.signal,
                        onCongestion: ({ model, status, reason }) => {
                          this.addLog(
                            'warn',
                            `🔌 [Ma trận Batch ${b + 1}/${totalBatches}] Slot ${model} (${status ?? reason}) → khóa tạm slot đó, chuyển ngay sang Key/Model khỏe...`,
                          );
                        },
                      },
                    )
                  : await this.geminiClient.generateJsonContent(parts, {
                      apiKey: apiKey || undefined,
                      timeoutMs: 8_000,
                      maxAttempts: 12,
                      temperature: 0,
                      maxOutputTokens: 1200,
                      disableThinking: true,
                      signal: this.activeAbortController?.signal,
                      onCongestion: ({ model, status, reason }) => {
                        this.addLog(
                          'warn',
                          `🔌 [Ma trận Batch ${b + 1}/${totalBatches}] Slot ${model} (${status ?? reason}) → khóa tạm slot đó, chuyển ngay sang Key/Model khỏe...`,
                        );
                      },
                    });
                usedModelLabel = resp.shortLabel || resp.model;
                modelSet.add(usedModelLabel);
                decoded = decodeContactSheetAgodaRoomAiRows(
                  resp.json,
                  batchLen,
                );
              } catch (err) {
                if (this.stopRequested) throw new Error('__STOPPED__');
                this.addLog(
                  'warn',
                  `[Contact Sheet Room Batch ${b + 1}/${totalBatches}] lỗi (${
                    err instanceof Error ? err.message : String(err)
                  }) — giữ mặc định để chỉnh tay.`,
                );
              }
            }

            for (let localIdx = 0; localIdx < batchLen; localIdx++) {
              const origIdx = uncachedIndices[startIdx + localIdx];
              const card = cards[origIdx];
              const ai = decoded.get(localIdx);
              const resolvedPhotoId =
                card.photoId || extractAgodaPhotoIdFromUrl(card.thumbUrl);
              const canonicalUrlKey =
                card.canonicalUrlKey || normalizeAgodaImageKey(card.thumbUrl);
              const uniqueId =
                resolvedPhotoId ||
                `${section.sectionId}_${canonicalUrlKey}` ||
                `${section.sectionId}_idx_${card.currentIndex}`;

              const built: AgodaPhotoItem = {
                id: uniqueId,
                photoId: resolvedPhotoId,
                sectionId: section.sectionId,
                sectionTitle: section.sectionTitle,
                sectionKind: section.kind,
                currentIndex: card.currentIndex,
                targetIndex: card.currentIndex,
                thumbUrl: card.thumbUrl,
                canonicalUrlKey,
                isMainPhoto: card.isMainPhoto,
                tier: '7_rooms_other',
                roomTier: ai?.roomTier || 'room_4_bathroom_other',
                subScore: ai?.subScore ?? 75,
                isNightShot: ai?.isNightShot ?? false,
                aiReason: ai?.reason || 'Chưa phân tích được, giữ mặc định',
              };
              resultItems[origIdx] = built;

              if (ai && propertyId) {
                cacheUpserts.push({
                  photoKey: this.cacheService.buildStablePhotoKey(
                    resolvedPhotoId,
                    canonicalUrlKey,
                  ),
                  photoId: resolvedPhotoId || undefined,
                  canonicalUrlKey,
                  sectionKind: section.kind,
                  tier: built.tier,
                  roomTier: built.roomTier,
                  subScore: built.subScore,
                  isNightShot: built.isNightShot,
                  aiReason: built.aiReason,
                  modelUsed: usedModelLabel,
                  cachedAt: Date.now(),
                });
              }
            }
          } else {
            let decoded = new Map<
              number,
              ReturnType<typeof decodeContactSheetAgodaAiRows> extends Map<
                number,
                infer V
              >
                ? V
                : never
            >();
            if (contactSheetBuf) {
              try {
                const resp = this.aiHub
                  ? await this.aiHub.generateJsonForWorkflow(
                      'tool_agoda_sorter_audit',
                      parts,
                      {
                        profile: 'vision_bulk',
                        apiKey: apiKey || undefined,
                        timeoutMs: 8_000,
                        maxAttempts: 12,
                        temperature: 0,
                        maxOutputTokens: 1200,
                        disableThinking: true,
                        signal: this.activeAbortController?.signal,
                        onCongestion: ({ model, status, reason }) => {
                          this.addLog(
                            'warn',
                            `🔌 [Ma trận Batch ${b + 1}/${totalBatches}] Slot ${model} (${status ?? reason}) → khóa tạm slot đó, chuyển ngay sang Key/Model khỏe...`,
                          );
                        },
                      },
                    )
                  : await this.geminiClient.generateJsonContent(parts, {
                      apiKey: apiKey || undefined,
                      timeoutMs: 8_000,
                      maxAttempts: 12,
                      temperature: 0,
                      maxOutputTokens: 1200,
                      disableThinking: true,
                      signal: this.activeAbortController?.signal,
                      onCongestion: ({ model, status, reason }) => {
                        this.addLog(
                          'warn',
                          `🔌 [Ma trận Batch ${b + 1}/${totalBatches}] Slot ${model} (${status ?? reason}) → khóa tạm slot đó, chuyển ngay sang Key/Model khỏe...`,
                        );
                      },
                    });
                usedModelLabel = resp.shortLabel || resp.model;
                modelSet.add(usedModelLabel);
                decoded = decodeContactSheetAgodaAiRows(resp.json, batchLen);
              } catch (err) {
                if (this.stopRequested) throw new Error('__STOPPED__');
                this.addLog(
                  'warn',
                  `[Contact Sheet Batch ${b + 1}/${totalBatches}] lỗi (${
                    err instanceof Error ? err.message : String(err)
                  }) — gán tạm nhóm 7.`,
                );
              }
            }

            for (let localIdx = 0; localIdx < batchLen; localIdx++) {
              const origIdx = uncachedIndices[startIdx + localIdx];
              const card = cards[origIdx];
              const ai = decoded.get(localIdx);
              const resolvedPhotoId =
                card.photoId || extractAgodaPhotoIdFromUrl(card.thumbUrl);
              const canonicalUrlKey =
                card.canonicalUrlKey || normalizeAgodaImageKey(card.thumbUrl);
              const uniqueId =
                resolvedPhotoId ||
                `${section.sectionId}_${canonicalUrlKey}` ||
                `${section.sectionId}_idx_${card.currentIndex}`;

              const built: AgodaPhotoItem = {
                id: uniqueId,
                photoId: resolvedPhotoId,
                sectionId: section.sectionId,
                sectionTitle: section.sectionTitle,
                sectionKind: section.kind,
                currentIndex: card.currentIndex,
                targetIndex: card.currentIndex,
                thumbUrl: card.thumbUrl,
                canonicalUrlKey,
                isMainPhoto: card.isMainPhoto,
                tier: ai?.tier || '7_rooms_other',
                subScore: ai?.subScore ?? 75,
                isNightShot: ai?.isNightShot ?? false,
                aiReason: ai?.reason || 'Chưa phân tích được, giữ mặc định',
              };
              resultItems[origIdx] = built;

              if (ai && propertyId) {
                cacheUpserts.push({
                  photoKey: this.cacheService.buildStablePhotoKey(
                    resolvedPhotoId,
                    canonicalUrlKey,
                  ),
                  photoId: resolvedPhotoId || undefined,
                  canonicalUrlKey,
                  sectionKind: section.kind,
                  tier: built.tier,
                  subScore: built.subScore,
                  isNightShot: built.isNightShot,
                  aiReason: built.aiReason,
                  modelUsed: usedModelLabel,
                  cachedAt: Date.now(),
                });
              }
            }
          }

          if (cacheUpserts.length > 0 && propertyId) {
            this.cacheService.upsertEntries(propertyId, cacheUpserts);
          }

          completedBatches += 1;
          doneUncachedCount += batchLen;
          const pct = Math.min(
            98,
            18 + Math.round((doneUncachedCount / cacheMisses) * 80),
          );
          this.state.rankedPhotos = cacheHits + doneUncachedCount;
          this.state.phaseProgressPct = pct;
          this.state.modelsUsed = Array.from(modelSet);
          this.state.step = `🤖 [AI Contact Sheet 5x4 Batch ${completedBatches}/${totalBatches}] Xong ${doneUncachedCount}/${cacheMisses} ảnh mới (${usedModelLabel || 'Fallback'})...`;
          this.addLog(
            'info',
            `🤖 [AI Contact Sheet Batch ${completedBatches}/${totalBatches}] Hoàn tất 5x4 (${batchLen} ảnh • ${usedModelLabel || 'Fallback'}).`,
          );
          this.emitState();
        }
      };

      await Promise.all(
        Array.from({ length: CONCURRENCY }, () => batchWorker()),
      );
      this.checkStop();
    }

    const finalItems = resultItems.filter((x): x is AgodaPhotoItem =>
      Boolean(x),
    );
    const rankedPhotos = isRoom
      ? computeRoomSectionRankedOrder(finalItems, roomTierOrder)
      : computeRankedOrder(finalItems, tierOrder);

    return {
      rankedPhotos,
      modelsUsed: Array.from(modelSet),
    };
  }

  async startScanAndRank(
    dto: ScanAndRankAgodaDto,
  ): Promise<AgodaSorterState> {
    this.assertNotBusy();
    const explicitKey = (dto?.geminiApiKey || '').trim();
    const apiKey = this.geminiClient.resolveEffectiveKey(explicitKey);
    if (!this.aiHub && !this.geminiClient.hasAnyActiveKey(explicitKey)) {
      throw new BadRequestException(
        'Chưa có API Key Gemini nào được kích hoạt. Vui lòng bật hoặc thêm Key trong Quản lý 6 API Keys.',
      );
    }

    this.stopRequested = false;
    this.activeAbortController = new AbortController();

    const tierOrder = normalizeTierOrder(dto?.tierOrder);
    const initialPropId = extractAgodaPropertyId(dto?.agodaUrl || '');

    this.state = {
      jobId: `agoda_scan_${Date.now()}`,
      status: 'scanning',
      phase: 'scanning_cache',
      phaseProgressPct: 5,
      agodaUrl: (dto?.agodaUrl || '').trim(),
      propertyId: initialPropId,
      hotelTitle: '',
      step: 'Đang kết nối Chrome Port 9222 & bật CDP Performance Boost...',
      totalPhotos: 0,
      rankedPhotos: 0,
      cacheHitsCount: 0,
      cacheMissesCount: 0,
      skippedTailCount: 0,
      elapsedMs: undefined,
      appliedCount: 0,
      totalApplySteps: 0,
      applyMethod: 'none',
      modelsUsed: [],
      tierOrder,
      activeSectionId: '',
      sections: [],
      photos: [],
      movedSuccessCount: 0,
      totalMovesNeeded: 0,
      exactMatchesCount: 0,
      auditTotalCount: 0,
      mainPhotoExactMatch: false,
      mainPhotoUpdated: false,
      aiSortLocked: false,
      warningModalDismissed: false,
      dragProtocolUsed: undefined,
      applyWarning: undefined,
      logs: [],
      startedAt: Date.now(),
    };
    this.emitState();
    this.addLog(
      'info',
      `[Quét danh sách & kiểm tra Cache] Kết nối Khách sạn ${
        initialPropId ? `#${initialPropId}` : 'Agoda'
      }${
        dto?.forceReanalyze
          ? ' (Chế độ Xóa cache & phân tích lại từ đầu)'
          : ' (Giữ nguyên cache đĩa để dùng lại ảnh cũ)'
      }...`,
    );

    void this.runScanAndRank(dto, apiKey, tierOrder);
    return this.getState();
  }

  private async runScanAndRank(
    dto: ScanAndRankAgodaDto,
    apiKey: string,
    tierOrder: AgodaSorterState['tierOrder'],
  ): Promise<void> {
    let session: AgodaSessionHandle | null = null;
    try {
      const conn = await this.connectOrOpenAgodaPage({
        cdpUrl: dto?.cdpUrl,
        agodaUrl: dto?.agodaUrl,
        targetTabId: dto?.targetTabId,
      });
      session = {
        browser: conn.browser,
        page: conn.page,
        cdpSession: conn.cdpSession,
        cdpUrl: dto?.cdpUrl,
        agodaUrl: dto?.agodaUrl,
        targetTabId: dto?.targetTabId,
      };

      const currentUrl = session.page.url();
      this.state.agodaUrl = currentUrl;
      this.state.propertyId =
        extractAgodaPropertyId(currentUrl) || this.state.propertyId;
      session.agodaUrl = currentUrl;
      this.emitState();

      if (await this.isAgodaLoginRequired(session.page)) {
        this.state.status = 'login_required';
        this.state.phase = 'idle';
        this.state.step =
          '⚠️ Tab Agoda Extranet chưa đăng nhập! Vui lòng đăng nhập 1 lần ngay trên cửa sổ Chrome Port 9222 rồi bấm Quét lại.';
        this.state.completedAt = Date.now();
        this.state.elapsedMs = this.state.completedAt - this.state.startedAt;
        this.addLog('warn', this.state.step);
        this.emitState();
        return;
      }

      const hotelTitle = await this.withSafePage(
        session,
        'Kích hoạt tab Mọi ảnh',
        (page) => this.ensureAllPhotosTabActive(page),
      );
      this.state.hotelTitle = hotelTitle;
      this.state.phaseProgressPct = 10;
      this.state.step = `Đang đọc nhanh danh sách ảnh trong [Ảnh cơ sở lưu trú] (${hotelTitle})...`;
      this.emitState();

      const domSections = await this.preloadPropertySectionFast(session);
      this.checkStop();

      const totalAllRaw = domSections.reduce(
        (acc, sec) => acc + sec.cards.length,
        0,
      );
      if (domSections.length === 0 || totalAllRaw === 0) {
        throw new Error(
          `Không phát hiện ảnh nào trong lưới "Mọi ảnh" tại ${session.page.url()}. Hãy đảm bảo đang mở đúng trang Quản lý Ảnh (Mọi ảnh) của khách sạn trên Agoda Extranet.`,
        );
      }

      const builtSections: AgodaPhotoSection[] = domSections.map((sec) => ({
        sectionId: sec.sectionId,
        sectionTitle: sec.sectionTitle,
        kind: sec.kind,
        expectedCount: sec.expectedCount ?? sec.cards.length,
        domSectionIndex: sec.domSectionIndex,
        aiRanked: false,
        photos: sec.cards.map((card) => {
          const resolvedPhotoId =
            card.photoId || extractAgodaPhotoIdFromUrl(card.thumbUrl);
          const canonicalUrlKey =
            card.canonicalUrlKey || normalizeAgodaImageKey(card.thumbUrl);
          return {
            id:
              resolvedPhotoId ||
              `${sec.sectionId}_${canonicalUrlKey}` ||
              `${sec.sectionId}_idx_${card.currentIndex}`,
            photoId: resolvedPhotoId,
            sectionId: sec.sectionId,
            sectionTitle: sec.sectionTitle,
            sectionKind: sec.kind,
            currentIndex: card.currentIndex,
            targetIndex: card.currentIndex,
            thumbUrl: card.thumbUrl,
            canonicalUrlKey,
            isMainPhoto: card.isMainPhoto,
            tier: '7_rooms_other',
            roomTier:
              sec.kind === 'room' ? 'room_4_bathroom_other' : undefined,
            subScore: 50 + card.currentIndex,
            isNightShot: false,
            aiReason: 'Chưa phân tích AI cho khu vực này',
          };
        }),
      }));

      const defaultSecIdx = Math.max(
        0,
        domSections.findIndex((s) => s.kind === 'property'),
      );
      const targetDomSec = domSections[defaultSecIdx];
      const roomSecs = domSections.filter((s) => s.kind === 'room');
      const roomStubTotal = roomSecs.reduce(
        (a, s) => a + Math.max(s.expectedCount ?? 0, s.cards.length),
        0,
      );

      this.state.sections = builtSections;
      this.state.activeSectionId = targetDomSec.sectionId;
      this.state.status = 'ranking';
      this.state.totalPhotos = targetDomSec.cards.length;
      this.state.rankedPhotos = 0;
      this.state.phaseProgressPct = 14;
      this.state.step = `Tách xong ${domSections.length} khu vực — Đang kiểm tra Cache & chạy AI Contact Sheet [${targetDomSec.sectionTitle}] (${targetDomSec.cards.length} ảnh)...`;
      this.emitState();

      this.addLog(
        'info',
        `📂 Đã tách riêng [${targetDomSec.sectionTitle}: ${targetDomSec.cards.length} ảnh]${
          roomSecs.length > 0
            ? ` (bên dưới có ${roomSecs.length} hạng phòng ~${roomStubTotal} ảnh — bỏ qua cuộn hạng phòng để tối đa tốc độ).`
            : '.'
        }`,
      );

      const { rankedPhotos } = await this.rankSectionPhotosWithGemini({
        page: session.page,
        propertyId: this.state.propertyId,
        section: targetDomSec,
        cards: targetDomSec.cards,
        apiKey,
        tierOrder,
        roomTierOrder: normalizeRoomTierOrder(),
        forceReanalyze: dto?.forceReanalyze,
      });

      builtSections[defaultSecIdx] = {
        ...builtSections[defaultSecIdx],
        aiRanked: true,
        photos: rankedPhotos,
      };

      this.state.sections = builtSections;
      this.state.status = 'ready';
      this.state.phase = 'done';
      this.state.phaseProgressPct = 100;
      this.state.photos = rankedPhotos;
      this.state.completedAt = Date.now();
      this.state.elapsedMs = this.state.completedAt - this.state.startedAt;
      const elapsedSec = (this.state.elapsedMs / 1000).toFixed(1);
      this.state.step = `✅ Hoàn tất trong ${elapsedSec}s! Đã phân tích [${targetDomSec.sectionTitle}] (${rankedPhotos.length} ảnh • Cache: ${this.state.cacheHitsCount} | Mới: ${this.state.cacheMissesCount}).`;
      if (rankedPhotos.length > 0) {
        this.addLog(
          'success',
          `⏱️ Xong Quét & Phân tích trong ${elapsedSec}s [${targetDomSec.sectionTitle}] (${rankedPhotos.length} ảnh, Model: ${
            this.state.modelsUsed.join(', ') || 'Cache'
          }). Ảnh #1 đề xuất: ảnh gốc #${rankedPhotos[0].currentIndex + 1} (${
            AGODA_TIER_META[rankedPhotos[0].tier].shortLabelVi
          }).`,
        );
      }
      this.emitState();
    } catch (err) {
      if (
        this.stopRequested ||
        (err instanceof Error && err.message === '__STOPPED__')
      ) {
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.state.status = 'error';
      this.state.phase = 'idle';
      this.state.error = msg;
      this.state.step = `Lỗi quét/phân tích: ${msg}`;
      this.state.completedAt = Date.now();
      this.state.elapsedMs = this.state.completedAt - this.state.startedAt;
      this.addLog('error', msg);
      this.emitState();
    } finally {
      await this.clearAnyDeviceMetricsOverride(session).catch(() => undefined);
      if (session?.cdpSession) {
        await session.cdpSession.detach().catch(() => undefined);
      }
      if (session?.browser) {
        await session.browser.close().catch(() => undefined);
      }
    }
  }

  async startRankSection(
    dto: RankAgodaSectionDto,
  ): Promise<AgodaSorterState> {
    this.assertNotBusy();
    const sectionId = (dto?.sectionId || '').trim();
    const targetSec = this.state.sections.find(
      (s) => s.sectionId === sectionId,
    );
    if (!targetSec) {
      throw new BadRequestException(
        `Không tìm thấy khu vực ảnh "${sectionId}". Vui lòng quét lại trang Agoda.`,
      );
    }

    const explicitKey = (dto?.geminiApiKey || '').trim();
    const apiKey = this.geminiClient.resolveEffectiveKey(explicitKey);
    if (!this.aiHub && !this.geminiClient.hasAnyActiveKey(explicitKey)) {
      throw new BadRequestException(
        'Chưa có API Key Gemini nào được kích hoạt. Vui lòng bật hoặc thêm Key trong Quản lý 6 API Keys.',
      );
    }

    this.stopRequested = false;
    this.activeAbortController = new AbortController();
    this.state.jobId = `agoda_rank_sec_${Date.now()}`;
    this.state.status = 'ranking';
    this.state.phase = 'scanning_cache';
    this.state.phaseProgressPct = 10;
    this.state.activeSectionId = targetSec.sectionId;
    this.state.totalPhotos = targetSec.photos.length;
    this.state.rankedPhotos = 0;
    this.state.cacheHitsCount = 0;
    this.state.cacheMissesCount = 0;
    this.state.error = undefined;
    this.state.startedAt = Date.now();
    this.state.completedAt = undefined;
    this.state.elapsedMs = undefined;
    this.state.step = `🤖 Đang phân tích AI cho khu vực "${targetSec.sectionTitle}"...`;
    this.emitState();

    void this.runRankSection(dto, targetSec, apiKey);
    return this.getState();
  }

  private async runRankSection(
    dto: RankAgodaSectionDto,
    targetSec: AgodaPhotoSection,
    apiKey: string,
  ): Promise<void> {
    try {
      const tierOrder = normalizeTierOrder(dto?.tierOrder || this.state.tierOrder);
      const roomTierOrder = normalizeRoomTierOrder(dto?.roomTierOrder);

      let cardsToRank = targetSec.photos;
      // Nếu khu vực hạng phòng trước đó chỉ mới đọc tiêu đề stub (chưa cuộn xuống), mở Viewport ảo CDP 1:1 và cuộn ngắn để nạp riêng khu vực đó
      if (cardsToRank.length === 0 && this.state.agodaUrl) {
        const conn = await this.connectOrOpenAgodaPage({
          agodaUrl: this.state.agodaUrl,
        });
        const secSession: AgodaSessionHandle = {
          browser: conn.browser,
          page: conn.page,
          cdpSession: conn.cdpSession,
          agodaUrl: this.state.agodaUrl,
        };
        try {
          await this.cleanupStaleIsolationDom(conn.page).catch(() => undefined);
          await this.clearAnyDeviceMetricsOverride(secSession).catch(
            () => undefined,
          );
          await this.interruptibleSleep(120);
          let hit: RawDomAgodaSection | undefined;

          for (let step = 0; step < 8; step++) {
            this.checkStop();
            const liveSecs = await this.scanLiveAgodaSections(conn.page);
            hit =
              liveSecs.find((s) => s.sectionId === targetSec.sectionId) ||
              liveSecs.find(
                (s) =>
                  s.sectionTitle.toLowerCase() ===
                  targetSec.sectionTitle.toLowerCase(),
              );
            if (hit && hit.cards.length > 0) break;

            const atEnd = await conn.page
              .evaluate(() => {
                const docH = Math.max(
                  document.documentElement.scrollHeight,
                  document.body?.scrollHeight || 0,
                );
                const vh = window.innerHeight || 720;
                const finished = window.scrollY + vh >= docH - 40;
                if (!finished) {
                  window.scrollBy({
                    top: Math.max(360, Math.round(vh * 0.85)),
                    behavior: 'instant' as ScrollBehavior,
                  });
                }
                return finished;
              })
              .catch(() => true);
            if (atEnd) break;
            await this.interruptibleSleep(110);
          }

          if (hit && hit.cards.length > 0) {
            cardsToRank = hit.cards.map((c) => {
              const pid = c.photoId || extractAgodaPhotoIdFromUrl(c.thumbUrl);
              const cKey =
                c.canonicalUrlKey || normalizeAgodaImageKey(c.thumbUrl);
              return {
                id: pid || `${hit!.sectionId}_${cKey}`,
                photoId: pid,
                sectionId: hit!.sectionId,
                sectionTitle: hit!.sectionTitle,
                sectionKind: hit!.kind,
                currentIndex: c.currentIndex,
                targetIndex: c.currentIndex,
                thumbUrl: c.thumbUrl,
                canonicalUrlKey: cKey,
                isMainPhoto: c.isMainPhoto,
                tier: '7_rooms_other',
                roomTier: 'room_4_bathroom_other',
                subScore: 50 + c.currentIndex,
                isNightShot: false,
                aiReason: '',
              };
            });
          }
        } finally {
          await this.clearAnyDeviceMetricsOverride(secSession).catch(
            () => undefined,
          );
          if (conn.cdpSession) await conn.cdpSession.detach().catch(() => undefined);
          await conn.browser.close().catch(() => undefined);
        }
      }

      this.state.totalPhotos = cardsToRank.length;

      const { rankedPhotos } = await this.rankSectionPhotosWithGemini({
        page: null,
        propertyId: this.state.propertyId,
        section: targetSec,
        cards: cardsToRank.map((p) => ({
          currentIndex: p.currentIndex,
          thumbUrl: p.thumbUrl,
          canonicalUrlKey: p.canonicalUrlKey,
          photoId: p.photoId,
          isMainPhoto: p.isMainPhoto,
        })),
        apiKey,
        tierOrder,
        roomTierOrder,
        forceReanalyze: dto?.forceReanalyze,
      });

      this.state.sections = this.state.sections.map((sec) =>
        sec.sectionId === targetSec.sectionId
          ? { ...sec, aiRanked: true, photos: rankedPhotos }
          : sec,
      );
      this.state.activeSectionId = targetSec.sectionId;
      this.state.photos = rankedPhotos;
      this.state.status = 'ready';
      this.state.phase = 'done';
      this.state.phaseProgressPct = 100;
      this.state.completedAt = Date.now();
      this.state.elapsedMs = this.state.completedAt - this.state.startedAt;
      const secElapsed = ((this.state.elapsedMs || 0) / 1000).toFixed(1);
      this.state.step = `✅ Đã phân tích AI xong [${targetSec.sectionTitle}] trong ${secElapsed}s (${rankedPhotos.length} ảnh)!`;
      if (rankedPhotos.length > 0 && targetSec.kind === 'room') {
        const rt = rankedPhotos[0].roomTier || 'room_1_bedroom_wide';
        this.addLog(
          'success',
          `⏱️ Hoàn tất xếp hạng 4 tầng trong ${secElapsed}s cho "${targetSec.sectionTitle}". Ảnh #1 phòng đề xuất: ảnh gốc #${
            rankedPhotos[0].currentIndex + 1
          } (${AGODA_ROOM_TIER_META[rt].shortLabelVi}).`,
        );
      }
      this.emitState();
    } catch (err) {
      if (
        this.stopRequested ||
        (err instanceof Error && err.message === '__STOPPED__')
      ) {
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.state.status = 'error';
      this.state.phase = 'idle';
      this.state.error = msg;
      this.state.step = `Lỗi phân tích khu vực: ${msg}`;
      this.state.completedAt = Date.now();
      this.state.elapsedMs = this.state.completedAt - this.state.startedAt;
      this.addLog('error', msg);
      this.emitState();
    }
  }

  private findCardInLiveDom(
    liveCards: RawDomAgodaCard[],
    target: AgodaPhotoItem,
  ): RawDomAgodaCard | undefined {
    if (target.photoId) {
      const byId = liveCards.find((c) => c.photoId === target.photoId);
      if (byId) return byId;
    }
    if (target.canonicalUrlKey) {
      const byKey = liveCards.find(
        (c) => c.canonicalUrlKey === target.canonicalUrlKey,
      );
      if (byKey) return byKey;
    }
    return liveCards.find((c) => c.thumbUrl === target.thumbUrl);
  }

  private resolveMatchingLiveSection(
    liveSections: RawDomAgodaSection[],
    targetSectionId: string,
    targetDomIndex: number,
    expectedCardKeys: Set<string>,
  ): RawDomAgodaSection | undefined {
    const exactId = liveSections.find((s) => s.sectionId === targetSectionId);
    if (exactId) return exactId;

    // Fallback: khớp theo tỷ lệ trùng key trong container
    let bestOverlap: RawDomAgodaSection | undefined;
    let bestHits = 0;
    for (const sec of liveSections) {
      let hits = 0;
      for (const c of sec.cards) {
        if (expectedCardKeys.has(c.canonicalUrlKey)) hits += 1;
      }
      if (hits > bestHits) {
        bestHits = hits;
        bestOverlap = sec;
      }
    }
    if (bestOverlap && bestHits > 0) return bestOverlap;

    return liveSections[targetDomIndex] || liveSections[0];
  }

  private async scrollSectionCardIntoSafeViewport(
    page: Page,
    absTop: number,
  ): Promise<void> {
    await page
      .evaluate((y) => {
        const vh = window.innerHeight || 720;
        const safeTargetTop = Math.max(180, Math.round(vh * 0.2));
        window.scrollTo({
          top: Math.max(0, y - safeTargetTop),
          behavior: 'instant' as ScrollBehavior,
        });
      }, absTop)
      .catch(() => undefined);
    await this.interruptibleSleep(120);
  }

  private async locateSectionCardPairRects(
    page: Page,
    params: {
      sectionDomIndex: number;
      expectedCardKeys: string[];
      srcKey: string;
      srcPhotoId: string;
      dstIdx: number;
    },
  ): Promise<{
    foundSrc: boolean;
    foundDst: boolean;
    bothInViewport: boolean;
    vh: number;
    srcAbsTop: number;
    dstAbsTop: number;
    sectionBottomAbs: number;
    srcRect: { left: number; top: number; width: number; height: number } | null;
    dstRect: { left: number; top: number; width: number; height: number } | null;
  }> {
    return page
      .evaluate(
        ({ sectionDomIndex, expectedCardKeys, srcKey, srcPhotoId, dstIdx }) => {
          const allImgs = Array.from(
            document.querySelectorAll('img'),
          ) as HTMLImageElement[];
          const validImgs: Array<{
            img: HTMLImageElement;
            rect: DOMRect;
            src: string;
          }> = [];
          for (const img of allImgs) {
            if (img.closest('header, nav, footer, .navbar, [role="dialog"]')) {
              continue;
            }
            const src = (
              img.currentSrc ||
              img.src ||
              img.getAttribute('data-src') ||
              ''
            ).trim();
            if (!src || src.startsWith('data:')) continue;
            if (/(logo|avatar|icon|sprite|flag|\.svg($|\?))/i.test(src)) continue;
            const ir = img.getBoundingClientRect();
            if (ir.width < 95 || ir.height < 70 || ir.width > 680) continue;
            validImgs.push({ img, rect: ir, src });
          }

          const normKey = (src: string): string => {
            try {
              const u = new URL(src, 'https://portal.agoda.com');
              return `${u.hostname.toLowerCase().replace(/^pix\d+\./, 'pix.').replace(/^q-xx\./, 'pix.')}${u.pathname}`.toLowerCase();
            } catch {
              return src.split(/[?#]/)[0].toLowerCase();
            }
          };

          const ancestorCount = new Map<HTMLElement, number>();
          for (const v of validImgs) {
            let p: HTMLElement | null = v.img.parentElement;
            for (let d = 0; d < 10 && p; d++) {
              if (p === document.body || p === document.documentElement) break;
              ancestorCount.set(p, (ancestorCount.get(p) || 0) + 1);
              p = p.parentElement;
            }
          }

          const gridGroups = new Map<
            HTMLElement,
            Array<{
              img: HTMLImageElement;
              cardRoot: HTMLElement;
              key: string;
              absTop: number;
              absLeft: number;
              absBottom: number;
            }>
          >();

          for (const { img, rect: ir, src } of validImgs) {
            let singleCard: HTMLElement = img.parentElement || img;
            let cur: HTMLElement | null = img.parentElement;
            let grid: HTMLElement | null = null;
            let cardRoot: HTMLElement = singleCard;

            for (let step = 0; step < 9 && cur; step++) {
              if (cur === document.body || cur === document.documentElement) break;
              const cnt = ancestorCount.get(cur) || 0;
              const cr = cur.getBoundingClientRect();
              if (cnt === 1 && cr.width <= ir.width * 2.3) {
                singleCard = cur;
                cur = cur.parentElement;
                continue;
              }
              if (cnt >= 2) {
                let dc = singleCard;
                while (dc.parentElement && dc.parentElement !== cur) {
                  dc = dc.parentElement;
                }
                grid = cur;
                cardRoot = dc;
                break;
              }
              cur = cur.parentElement;
            }

            if (!grid) {
              grid = singleCard.parentElement || document.body;
              cardRoot = singleCard;
            }

            const cr = cardRoot.getBoundingClientRect();
            const arr = gridGroups.get(grid) || [];
            arr.push({
              img,
              cardRoot,
              key: normKey(src),
              absTop: cr.top + window.scrollY,
              absLeft: cr.left + window.scrollX,
              absBottom: cr.bottom + window.scrollY,
            });
            gridGroups.set(grid, arr);
          }

          const sections = Array.from(gridGroups.entries())
            .map(([gridEl, cards]) => {
              cards.sort((a, b) =>
                Math.abs(a.absTop - b.absTop) < 40
                  ? a.absLeft - b.absLeft
                  : a.absTop - b.absTop,
              );
              const maxBottom = cards.reduce(
                (m, c) => Math.max(m, c.absBottom),
                0,
              );
              return {
                top: gridEl.getBoundingClientRect().top + window.scrollY,
                maxBottom,
                cards,
              };
            })
            .sort((a, b) => a.top - b.top);

          const keySet = new Set(expectedCardKeys);
          let targetSec = sections[sectionDomIndex];
          let bestHits = 0;
          for (const sec of sections) {
            let hits = 0;
            for (const c of sec.cards) {
              if (keySet.has(c.key)) hits += 1;
            }
            if (hits > bestHits) {
              bestHits = hits;
              targetSec = sec;
            }
          }

          const vh = window.innerHeight || 720;
          if (!targetSec) {
            return {
              foundSrc: false,
              foundDst: false,
              bothInViewport: false,
              vh,
              srcAbsTop: 0,
              dstAbsTop: 0,
              sectionBottomAbs: 0,
              srcRect: null,
              dstRect: null,
            };
          }

          let sCard = targetSec.cards.find((c) => c.key === srcKey);
          if (!sCard && srcPhotoId) {
            sCard = targetSec.cards.find(
              (c) =>
                (c.cardRoot.outerHTML || '')
                  .slice(0, 500)
                  .includes(srcPhotoId) || c.key.includes(srcPhotoId),
            );
          }
          const dCard = targetSec.cards[dstIdx];

          const sRect = sCard
            ? (() => {
                const r = sCard.cardRoot.getBoundingClientRect();
                return {
                  left: r.left,
                  top: r.top,
                  width: r.width,
                  height: r.height,
                  bottom: r.bottom,
                };
              })()
            : null;
          const dRect = dCard
            ? (() => {
                const r = dCard.cardRoot.getBoundingClientRect();
                return {
                  left: r.left,
                  top: r.top,
                  width: r.width,
                  height: r.height,
                  bottom: r.bottom,
                };
              })()
            : null;

          const isVisibleSafe = (
            r: { top: number; bottom: number } | null,
          ): boolean => Boolean(r && r.top >= 130 && r.bottom <= vh - 20);

          return {
            foundSrc: Boolean(sCard),
            foundDst: Boolean(dCard),
            bothInViewport: isVisibleSafe(sRect) && isVisibleSafe(dRect),
            vh,
            srcAbsTop: sCard ? sCard.absTop : 0,
            dstAbsTop: dCard ? dCard.absTop : 0,
            sectionBottomAbs: targetSec.maxBottom,
            srcRect: sRect
              ? {
                  left: sRect.left,
                  top: sRect.top,
                  width: sRect.width,
                  height: sRect.height,
                }
              : null,
            dstRect: dRect
              ? {
                  left: dRect.left,
                  top: dRect.top,
                  width: dRect.width,
                  height: dRect.height,
                }
              : null,
          };
        },
        params,
      )
      .catch(() => ({
        foundSrc: false,
        foundDst: false,
        bothInViewport: false,
        vh: 720,
        srcAbsTop: 0,
        dstAbsTop: 0,
        sectionBottomAbs: 0,
        srcRect: null,
        dstRect: null,
      }));
  }

  /**
   * Thăm dò thuộc tính kéo-thả thực tế trên thẻ ảnh Agoda (draggable, React handlers, pointer sensors)
   * để chọn giao thức ưu tiên ('html5' hoặc 'pointer') nhưng vẫn giữ fallback sang giao thức còn lại.
   */
  private async inspectCardDragType(
    page: Page,
    params: { sectionDomIndex: number; expectedCardKeys: string[] },
  ): Promise<{
    preferredProtocol: 'html5' | 'pointer';
    hasDraggableAttr: boolean;
    hasReactDragHandlers: boolean;
    hasPointerHandlers: boolean;
    summary: string;
  }> {
    return page
      .evaluate(({ sectionDomIndex }) => {
        const activeGrid = document.querySelector(
          '[data-his-active-grid="1"]',
        ) as HTMLElement | null;
        const imgs = Array.from(
          (activeGrid || document).querySelectorAll('img'),
        ) as HTMLImageElement[];
        const targetImg = imgs.find((im) => {
          if (im.closest('header, nav, footer, [role="dialog"]')) return false;
          const r = im.getBoundingClientRect();
          return r.width >= 95 && r.height >= 70 && r.width <= 680;
        });
        if (!targetImg) {
          return {
            preferredProtocol: 'pointer' as const,
            hasDraggableAttr: false,
            hasReactDragHandlers: false,
            hasPointerHandlers: false,
            summary: 'Không tìm thấy thẻ mẫu (mặc định pointer)',
          };
        }

        let hasDraggableAttr = false;
        let hasReactDragHandlers = false;
        let hasPointerHandlers = false;
        const detectedAttrs: string[] = [];

        let cur: Element | null = targetImg;
        for (let up = 0; up < 7 && cur && cur !== document.body; up++) {
          if (
            cur.getAttribute('draggable') === 'true' ||
            (cur as HTMLElement).draggable === true
          ) {
            hasDraggableAttr = true;
            if (!detectedAttrs.includes('draggable="true"')) {
              detectedAttrs.push('draggable="true"');
            }
          }
          if (cur.hasAttribute('data-rbd-draggable-id')) {
            hasPointerHandlers = true;
            detectedAttrs.push('data-rbd-draggable-id');
          }
          if (cur.getAttribute('aria-roledescription') === 'sortable') {
            hasPointerHandlers = true;
            detectedAttrs.push('aria-roledescription="sortable"');
          }
          for (const k of Object.keys(cur)) {
            if (k.startsWith('__reactProps$')) {
              const propsObj = (cur as unknown as Record<string, unknown>)[
                k
              ] as Record<string, unknown> | undefined;
              if (propsObj && typeof propsObj === 'object') {
                if (
                  typeof propsObj.onDragStart === 'function' ||
                  typeof propsObj.onDragOver === 'function' ||
                  typeof propsObj.onDrop === 'function'
                ) {
                  hasReactDragHandlers = true;
                  detectedAttrs.push('React:onDrag*');
                }
                if (
                  typeof propsObj.onPointerDown === 'function' ||
                  typeof propsObj.onMouseDown === 'function'
                ) {
                  hasPointerHandlers = true;
                  detectedAttrs.push('React:onPointer/MouseDown');
                }
              }
            }
          }
          cur = cur.parentElement;
        }

        const preferredProtocol: 'html5' | 'pointer' =
          hasDraggableAttr || hasReactDragHandlers ? 'html5' : 'pointer';
        return {
          preferredProtocol,
          hasDraggableAttr,
          hasReactDragHandlers,
          hasPointerHandlers,
          summary:
            detectedAttrs.length > 0
              ? `${preferredProtocol.toUpperCase()} (${Array.from(new Set(detectedAttrs)).join(', ')})`
              : `${preferredProtocol.toUpperCase()} (mặc định DOM @ idx ${sectionDomIndex})`,
        };
      }, params)
      .catch(() => ({
        preferredProtocol: 'pointer' as const,
        hasDraggableAttr: false,
        hasReactDragHandlers: false,
        hasPointerHandlers: false,
        summary: 'POINTER (fallback probe error)',
      }));
  }

  private async dispatchHtml5SectionDrag(
    page: Page,
    params: {
      sectionDomIndex: number;
      expectedCardKeys: string[];
      sKey: string;
      dKey: string;
      sPhotoId: string;
      fromIdx?: number;
      dstIdx: number;
      dropXRatio?: number;
    },
  ): Promise<void> {
    await page
      .evaluate(
        async ({
          sectionDomIndex,
          expectedCardKeys,
          sKey,
          dKey,
          sPhotoId,
          fromIdx,
          dstIdx,
          dropXRatio,
        }) => {
          const pause = (ms: number) =>
            new Promise<void>((resolve) => setTimeout(resolve, ms));

          const allImgs = Array.from(
            document.querySelectorAll('img'),
          ) as HTMLImageElement[];
          const validImgs: Array<{
            img: HTMLImageElement;
            rect: DOMRect;
            src: string;
          }> = [];
          for (const img of allImgs) {
            if (img.closest('header, nav, footer, .navbar, [role="dialog"]')) {
              continue;
            }
            const src = (
              img.currentSrc ||
              img.src ||
              img.getAttribute('data-src') ||
              ''
            ).trim();
            if (!src || src.startsWith('data:')) continue;
            const ir = img.getBoundingClientRect();
            if (ir.width < 95 || ir.height < 70 || ir.width > 680) continue;
            validImgs.push({ img, rect: ir, src });
          }

          const normKey = (src: string): string => {
            try {
              const u = new URL(src, 'https://portal.agoda.com');
              return `${u.hostname.toLowerCase().replace(/^pix\d+\./, 'pix.').replace(/^q-xx\./, 'pix.')}${u.pathname}`.toLowerCase();
            } catch {
              return src.split(/[?#]/)[0].toLowerCase();
            }
          };

          const ancestorCount = new Map<HTMLElement, number>();
          for (const v of validImgs) {
            let p: HTMLElement | null = v.img.parentElement;
            for (let d = 0; d < 10 && p; d++) {
              if (p === document.body || p === document.documentElement) break;
              ancestorCount.set(p, (ancestorCount.get(p) || 0) + 1);
              p = p.parentElement;
            }
          }

          const gridGroups = new Map<
            HTMLElement,
            Array<{
              cardRoot: HTMLElement;
              key: string;
              absTop: number;
              absLeft: number;
            }>
          >();

          for (const { img, rect: ir, src } of validImgs) {
            let singleCard: HTMLElement = img.parentElement || img;
            let cur: HTMLElement | null = img.parentElement;
            let grid: HTMLElement | null = null;
            let cardRoot: HTMLElement = singleCard;
            for (let step = 0; step < 9 && cur; step++) {
              if (cur === document.body || cur === document.documentElement) break;
              const cnt = ancestorCount.get(cur) || 0;
              const cr = cur.getBoundingClientRect();
              if (cnt === 1 && cr.width <= ir.width * 2.3) {
                singleCard = cur;
                cur = cur.parentElement;
                continue;
              }
              if (cnt >= 2) {
                let dc = singleCard;
                while (dc.parentElement && dc.parentElement !== cur) {
                  dc = dc.parentElement;
                }
                grid = cur;
                cardRoot = dc;
                break;
              }
              cur = cur.parentElement;
            }
            if (!grid) {
              grid = singleCard.parentElement || document.body;
              cardRoot = singleCard;
            }
            const cardText = (cardRoot.innerText || cardRoot.textContent || '')
              .replace(/\s+/g, ' ')
              .trim();
            if (
              /^\+?\s*(thêm ảnh|add photo|add photos|tải ảnh lên|upload photo)/i.test(
                cardText,
              )
            ) {
              continue;
            }
            const cr = cardRoot.getBoundingClientRect();
            const arr = gridGroups.get(grid) || [];
            arr.push({
              cardRoot,
              key: normKey(src),
              absTop: cr.top + window.scrollY,
              absLeft: cr.left + window.scrollX,
            });
            gridGroups.set(grid, arr);
          }

          const sections = Array.from(gridGroups.entries())
            .map(([g, cards]) => {
              cards.sort((a, b) =>
                Math.abs(a.absTop - b.absTop) < 40
                  ? a.absLeft - b.absLeft
                  : a.absTop - b.absTop,
              );
              return {
                top: g.getBoundingClientRect().top + window.scrollY,
                cards,
              };
            })
            .sort((a, b) => a.top - b.top);

          const keySet = new Set(expectedCardKeys);
          let targetSec = sections[sectionDomIndex];
          let bestHits = 0;
          for (const sec of sections) {
            let hits = 0;
            for (const c of sec.cards) {
              if (keySet.has(c.key)) hits += 1;
            }
            if (hits > bestHits) {
              bestHits = hits;
              targetSec = sec;
            }
          }
          if (!targetSec) return;

          const sCard = targetSec.cards.find((c) => c.key === sKey);
          const dCard =
            targetSec.cards[dstIdx] ||
            targetSec.cards.find((c) => c.key === dKey);
          if (!sCard || !dCard || sCard.cardRoot === dCard.cardRoot) return;

          const findDraggable = (root: HTMLElement): HTMLElement => {
            if (
              root.matches(
                '[draggable="true"], [data-rbd-draggable-id], [aria-roledescription="sortable"]',
              )
            ) {
              return root;
            }
            const inner = root.querySelector(
              '[draggable="true"], [data-rbd-draggable-id], [aria-roledescription="sortable"]',
            ) as HTMLElement | null;
            return inner || root;
          };

          const sEl = findDraggable(sCard.cardRoot);
          const dEl = findDraggable(dCard.cardRoot);

          const vh = window.innerHeight || 720;
          const dRectPre = dEl.getBoundingClientRect();
          if (dRectPre.top < 75 || dRectPre.bottom > vh - 30) {
            dEl.scrollIntoView({ block: 'center', behavior: 'instant' });
            await pause(45);
          }

          const resolvedRatio =
            typeof dropXRatio === 'number'
              ? dropXRatio
              : typeof fromIdx === 'number' && fromIdx > dstIdx
                ? 0.22
                : 0.78;

          const dt = new DataTransfer();
          try {
            dt.effectAllowed = 'move';
            dt.setData('text/plain', sPhotoId || sKey);
          } catch {
            // ignore
          }
          const sr = sEl.getBoundingClientRect();
          const dr = dEl.getBoundingClientRect();

          // Điểm bắt đầu tránh vùng checkbox góc trên-trái 60x60px
          const startClientX = Math.min(
            sr.right - 12,
            sr.left + Math.max(64, sr.width * 0.54),
          );
          const startClientY = Math.min(
            sr.bottom - 12,
            sr.top + Math.max(64, sr.height * 0.58),
          );
          const dropClientX = dr.left + dr.width * resolvedRatio;
          const dropClientY = Math.min(
            dr.bottom - 12,
            dr.top + Math.max(60, dr.height * 0.56),
          );

          sEl.dispatchEvent(
            new DragEvent('dragstart', {
              bubbles: true,
              cancelable: true,
              dataTransfer: dt,
              clientX: startClientX,
              clientY: startClientY,
            }),
          );
          await pause(40);
          dEl.dispatchEvent(
            new DragEvent('dragenter', {
              bubbles: true,
              cancelable: true,
              dataTransfer: dt,
              clientX: dropClientX,
              clientY: dropClientY,
            }),
          );
          await pause(35);
          dEl.dispatchEvent(
            new DragEvent('dragover', {
              bubbles: true,
              cancelable: true,
              dataTransfer: dt,
              clientX: dropClientX,
              clientY: dropClientY,
            }),
          );
          await pause(40);
          dEl.dispatchEvent(
            new DragEvent('dragover', {
              bubbles: true,
              cancelable: true,
              dataTransfer: dt,
              clientX: dropClientX,
              clientY: dropClientY,
            }),
          );
          await pause(35);
          dEl.dispatchEvent(
            new DragEvent('drop', {
              bubbles: true,
              cancelable: true,
              dataTransfer: dt,
              clientX: dropClientX,
              clientY: dropClientY,
            }),
          );
          await pause(35);
          sEl.dispatchEvent(
            new DragEvent('dragend', {
              bubbles: true,
              cancelable: true,
              dataTransfer: dt,
              clientX: dropClientX,
              clientY: dropClientY,
            }),
          );
        },
        params,
      )
      .catch(() => undefined);
  }

  /**
   * Moves `desiredKey` strictly to `targetIdx` inside the active section container at
   * native 1:1 scale (using CDP Virtual Viewport — zero CSS zoom), verifies
   * `afterKeys[targetIdx] === desiredKey` AND intact prefix `0 .. targetIdx - 1`,
   * and performs up to 3 directional corrective attempts on off-by-1 drops.
   */
  private async placeCardAtTargetIndex(
    session: AgodaSessionHandle,
    params: {
      sectionId: string;
      sectionDomIndex: number;
      expectedCardKeys: string[];
      targetPhotoKeys: string[];
      targetIdx: number;
      desiredKey: string;
      desiredPhotoId: string;
    },
  ): Promise<{
    ok: boolean;
    moved: boolean;
    noMove: boolean;
    fromIdx: number;
    actualIndex: number;
    firstBrokenPrefixIdx: number;
    method: 'pointer' | 'html5' | 'none';
  }> {
    const {
      sectionId,
      sectionDomIndex,
      expectedCardKeys,
      targetPhotoKeys,
      targetIdx,
      desiredKey,
      desiredPhotoId,
    } = params;

    let anyDomChange = false;
    let firstFromIdx = -1;
    let lastMethod: 'pointer' | 'html5' | 'none' = 'none';

    for (let attempt = 0; attempt < 3; attempt++) {
      this.checkStop();

      const liveSections = await this.withSafePage(
        session,
        `Đọc DOM bước #${targetIdx + 1}`,
        (page) => this.scanLiveAgodaSections(page),
      );
      const liveSec = this.resolveMatchingLiveSection(
        liveSections,
        sectionId,
        sectionDomIndex,
        new Set(expectedCardKeys),
      );
      if (!liveSec) {
        return {
          ok: false,
          moved: anyDomChange,
          noMove: !anyDomChange,
          fromIdx: firstFromIdx,
          actualIndex: -1,
          firstBrokenPrefixIdx: -1,
          method: lastMethod,
        };
      }

      const liveKeys = liveSec.cards.map((c) => normalizePhotoKey(c));
      const fromIdx = liveKeys.indexOf(desiredKey);
      if (firstFromIdx === -1) firstFromIdx = fromIdx;

      if (fromIdx === -1) {
        return {
          ok: false,
          moved: anyDomChange,
          noMove: !anyDomChange,
          fromIdx,
          actualIndex: -1,
          firstBrokenPrefixIdx: -1,
          method: lastMethod,
        };
      }

      const preCheck = verifyStrictTargetMove(
        liveKeys,
        targetPhotoKeys,
        targetIdx,
      );
      if (preCheck.exactMatch) {
        return {
          ok: true,
          moved: anyDomChange,
          noMove: false,
          fromIdx,
          actualIndex: targetIdx,
          firstBrokenPrefixIdx: -1,
          method: lastMethod,
        };
      }
      if (fromIdx === targetIdx && preCheck.firstBrokenPrefixIdx !== -1) {
        return {
          ok: false,
          moved: anyDomChange,
          noMove: false,
          fromIdx,
          actualIndex: fromIdx,
          firstBrokenPrefixIdx: preCheck.firstBrokenPrefixIdx,
          method: lastMethod,
        };
      }

      // Đọc tọa độ nguyên bản 1:1 của thẻ nguồn (fromIdx) và thẻ đích (targetIdx)
      let pair = await this.withSafePage(
        session,
        `Lấy tọa độ #${fromIdx + 1} -> #${targetIdx + 1}`,
        (page) =>
          this.locateSectionCardPairRects(page, {
            sectionDomIndex: liveSec.domSectionIndex,
            expectedCardKeys,
            srcKey: desiredKey,
            srcPhotoId: desiredPhotoId,
            dstIdx: targetIdx,
          }),
      );

      if (!pair.foundSrc || !pair.foundDst || !pair.srcRect || !pair.dstRect) {
        return {
          ok: false,
          moved: anyDomChange,
          noMove: !anyDomChange,
          fromIdx,
          actualIndex: fromIdx,
          firstBrokenPrefixIdx: preCheck.firstBrokenPrefixIdx,
          method: lastMethod,
        };
      }

      // Chỉ cuộn TRƯỚC khi bấm chuột nếu một trong hai thẻ vượt ngoài CDP viewport
      if (!pair.bothInViewport) {
        const midY = Math.min(pair.srcAbsTop, pair.dstAbsTop);
        await this.scrollSectionCardIntoSafeViewport(session.page, midY);
        pair = await this.locateSectionCardPairRects(session.page, {
          sectionDomIndex: liveSec.domSectionIndex,
          expectedCardKeys,
          srcKey: desiredKey,
          srcPhotoId: desiredPhotoId,
          dstIdx: targetIdx,
        });
        if (!pair.srcRect || !pair.dstRect) {
          return {
            ok: false,
            moved: anyDomChange,
            noMove: !anyDomChange,
            fromIdx,
            actualIndex: fromIdx,
            firstBrokenPrefixIdx: preCheck.firstBrokenPrefixIdx,
            method: lastMethod,
          };
        }
      }

      const pt = computeDirectionalDropPoint(
        pair.srcRect,
        pair.dstRect,
        fromIdx,
        targetIdx,
        attempt,
      );

      // Thao tác chuột chuẩn xác: tâm dưới/giữa thẻ nguồn -> nhích 10px -> thả nửa trái (0.28) hoặc nửa phải (0.72) -> giữ yên 150ms
      await this.keepAwake?.pauseJiggleFor(3500);
      await this.withSafePage(session, `Kéo thả vị trí #${targetIdx + 1}`, async (page) => {
        await page.mouse.move(pt.startX, pt.startY);
        await page.mouse.down();
        await this.interruptibleSleep(60);
        await page.mouse.move(pt.nudgeX, pt.nudgeY, { steps: 3 });
        await this.interruptibleSleep(50);
        await page.mouse.move(pt.dropX, pt.dropY, { steps: 12 });
        await this.interruptibleSleep(150);
        await page.mouse.up().catch(() => undefined);
      });
      await this.interruptibleSleep(220);

      lastMethod = 'pointer';

      let afterSections = await this.withSafePage(
        session,
        `Xác minh sau kéo #${targetIdx + 1}`,
        (page) => this.scanLiveAgodaSections(page),
      );
      let afterSec = this.resolveMatchingLiveSection(
        afterSections,
        sectionId,
        liveSec.domSectionIndex,
        new Set(expectedCardKeys),
      );
      let afterKeys = (afterSec?.cards || []).map((c) => normalizePhotoKey(c));
      let strict = verifyStrictTargetMove(afterKeys, targetPhotoKeys, targetIdx);

      if (strict.exactMatch) {
        this.addLog(
          'success',
          `✅ Vị trí #${targetIdx + 1}/${targetPhotoKeys.length} chuẩn: kéo từ #${
            fromIdx + 1
          } → #${targetIdx + 1}`,
        );
        return {
          ok: true,
          moved: true,
          noMove: false,
          fromIdx,
          actualIndex: targetIdx,
          firstBrokenPrefixIdx: -1,
          method: 'pointer',
        };
      }

      // Nếu không nhúc nhích ở lần 0 -> thử HTML5 DragEvent fallback đúng hướng
      if (strict.actualIndex === fromIdx && attempt === 0) {
        const dropRatio = fromIdx > targetIdx ? 0.28 : 0.72;
        await this.dispatchHtml5SectionDrag(session.page, {
          sectionDomIndex: liveSec.domSectionIndex,
          expectedCardKeys,
          sKey: desiredKey,
          dKey: targetPhotoKeys[targetIdx] || '',
          sPhotoId: desiredPhotoId,
          dstIdx: targetIdx,
          dropXRatio: dropRatio,
        });
        await this.interruptibleSleep(250);

        afterSections = await this.scanLiveAgodaSections(session.page);
        afterSec = this.resolveMatchingLiveSection(
          afterSections,
          sectionId,
          liveSec.domSectionIndex,
          new Set(expectedCardKeys),
        );
        afterKeys = (afterSec?.cards || []).map((c) => normalizePhotoKey(c));
        strict = verifyStrictTargetMove(afterKeys, targetPhotoKeys, targetIdx);

        if (strict.exactMatch) {
          this.addLog(
            'success',
            `✅ Vị trí #${targetIdx + 1}/${targetPhotoKeys.length} chuẩn (HTML5): kéo từ #${
              fromIdx + 1
            } → #${targetIdx + 1}`,
          );
          return {
            ok: true,
            moved: true,
            noMove: false,
            fromIdx,
            actualIndex: targetIdx,
            firstBrokenPrefixIdx: -1,
            method: 'html5',
          };
        }

        if (strict.actualIndex === fromIdx) {
          return {
            ok: false,
            moved: anyDomChange,
            noMove: true,
            fromIdx,
            actualIndex: fromIdx,
            firstBrokenPrefixIdx: strict.firstBrokenPrefixIdx,
            method: 'none',
          };
        }
        lastMethod = 'html5';
      }

      if (strict.actualIndex !== fromIdx) {
        anyDomChange = true;
      }

      if (strict.actualIndex === targetIdx && strict.firstBrokenPrefixIdx !== -1) {
        this.addLog(
          'warn',
          `⚠️ Vị trí trước #${strict.firstBrokenPrefixIdx + 1} bị xô lệch khi xếp #${
            targetIdx + 1
          } — lùi lại sửa ngay...`,
        );
        return {
          ok: false,
          moved: true,
          noMove: false,
          fromIdx,
          actualIndex: strict.actualIndex,
          firstBrokenPrefixIdx: strict.firstBrokenPrefixIdx,
          method: lastMethod,
        };
      }

      this.addLog(
        'warn',
        `⚠️ Lệch ô (#${fromIdx + 1} rơi vào #${
          strict.actualIndex + 1
        }, cần #${targetIdx + 1}) — đang chỉnh bù (lần ${attempt + 1}/3)...`,
      );
    }

    const finalSections = await this.scanLiveAgodaSections(session.page);
    const finalSec = this.resolveMatchingLiveSection(
      finalSections,
      sectionId,
      sectionDomIndex,
      new Set(expectedCardKeys),
    );
    const finalKeys = (finalSec?.cards || []).map((c) => normalizePhotoKey(c));
    const finalStrict = verifyStrictTargetMove(
      finalKeys,
      targetPhotoKeys,
      targetIdx,
    );

    return {
      ok: finalStrict.exactMatch,
      moved: anyDomChange,
      noMove: !anyDomChange,
      fromIdx: firstFromIdx,
      actualIndex: finalStrict.actualIndex,
      firstBrokenPrefixIdx: finalStrict.firstBrokenPrefixIdx,
      method: lastMethod,
    };
  }

  /**
   * Đánh dấu khung lưới mục tiêu bằng thuộc tính `data-his-active-grid="1"` trên DOM thật
   * mà KHÔNG ẩn các khu vực khác (`display: none`) và KHÔNG tắt CSS transition/viewport.
   */
  private async markActiveSectionGrid(
    page: Page,
    params: { sectionDomIndex: number; expectedCardKeys: string[] },
  ): Promise<{
    activeCardCount: number;
    sectionTopAbs: number;
    sectionBottomAbs: number;
  }> {
    return page
      .evaluate(({ sectionDomIndex, expectedCardKeys }) => {
        document.getElementById('__his_fast_dnd')?.remove();
        document
          .querySelectorAll('[data-his-active-grid]')
          .forEach((el) => el.removeAttribute('data-his-active-grid'));
        document
          .querySelectorAll('[data-his-hidden-section]')
          .forEach((el) => el.removeAttribute('data-his-hidden-section'));

        const readImgUrl = (img: HTMLImageElement): string => {
          const candidates = [
            img.currentSrc,
            img.src,
            img.getAttribute('data-src'),
            img.getAttribute('data-original'),
            img.getAttribute('data-lazy-src'),
          ];
          for (const c of candidates) {
            const clean = (c || '').trim();
            if (clean && !clean.startsWith('data:')) return clean;
          }
          const srcset = (img.getAttribute('srcset') || '').trim();
          if (srcset) {
            const first = srcset.split(',')[0]?.trim().split(/\s+/)[0];
            if (first && !first.startsWith('data:')) return first;
          }
          return '';
        };

        const normKey = (src: string): string => {
          const clean = String(src || '').trim();
          if (!clean) return '';
          let cand = clean;
          if (cand.startsWith('//')) cand = `https:${cand}`;
          else if (
            !/^[a-z][a-z0-9+.-]*:\/\//i.test(cand) &&
            /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\//i.test(cand)
          ) {
            cand = `https://${cand}`;
          }
          try {
            const u = new URL(cand, 'https://portal.agoda.com');
            return `${u.hostname.toLowerCase().replace(/^pix\d+\./, 'pix.').replace(/^q-xx\./, 'pix.')}${u.pathname}`.toLowerCase();
          } catch {
            return clean
              .replace(/^https?:\/\//i, '')
              .split(/[?#]/)[0]
              .replace(/^(?:pix\d+|q-xx)\./i, 'pix.')
              .toLowerCase();
          }
        };

        const allImgs = Array.from(
          document.querySelectorAll('img'),
        ) as HTMLImageElement[];
        const validImgs: Array<{
          img: HTMLImageElement;
          rect: DOMRect;
          src: string;
        }> = [];
        for (const img of allImgs) {
          if (img.closest('header, nav, footer, .navbar, [role="dialog"]')) {
            continue;
          }
          const addTile = img.closest('button, [data-testid*="add"], [class*="add-photo"], [class*="upload"]');
          const addText = (addTile?.textContent || img.parentElement?.textContent || '')
            .replace(/\s+/g, ' ')
            .trim();
          if (/^(?:Thêm ảnh|Add photo|Upload photo|Tải ảnh lên?)$/i.test(addText)) {
            continue;
          }
          const src = readImgUrl(img);
          if (!src || /(logo|avatar|icon|sprite|flag|\.svg($|\?))/i.test(src)) {
            continue;
          }
          const ir = img.getBoundingClientRect();
          if (ir.width < 95 || ir.height < 70 || ir.width > 680) continue;
          validImgs.push({ img, rect: ir, src });
        }

        const ancestorCount = new Map<HTMLElement, number>();
        for (const v of validImgs) {
          let p: HTMLElement | null = v.img.parentElement;
          for (let d = 0; d < 10 && p; d++) {
            if (p === document.body || p === document.documentElement) break;
            ancestorCount.set(p, (ancestorCount.get(p) || 0) + 1);
            p = p.parentElement;
          }
        }

        const gridGroups = new Map<
          HTMLElement,
          { keys: string[]; cardCount: number }
        >();
        for (const { img, rect: ir, src } of validImgs) {
          let singleCard: HTMLElement = img.parentElement || img;
          let cur: HTMLElement | null = img.parentElement;
          let grid: HTMLElement | null = null;
          for (let step = 0; step < 9 && cur; step++) {
            if (cur === document.body || cur === document.documentElement) break;
            const cnt = ancestorCount.get(cur) || 0;
            const cr = cur.getBoundingClientRect();
            if (cnt === 1 && cr.width <= ir.width * 2.3) {
              singleCard = cur;
              cur = cur.parentElement;
              continue;
            }
            if (cnt >= 2) {
              grid = cur;
              break;
            }
            cur = cur.parentElement;
          }
          if (!grid) grid = singleCard.parentElement || document.body;
          const gEntry = gridGroups.get(grid) || { keys: [], cardCount: 0 };
          gEntry.keys.push(normKey(src));
          gEntry.cardCount += 1;
          gridGroups.set(grid, gEntry);
        }

        const sections = Array.from(gridGroups.entries())
          .map(([grid, data]) => ({
            grid,
            top: grid.getBoundingClientRect().top + window.scrollY,
            keys: data.keys,
            cardCount: data.cardCount,
          }))
          .sort((a, b) => a.top - b.top);

        if (sections.length === 0) {
          return {
            activeCardCount: 0,
            sectionTopAbs: 0,
            sectionBottomAbs: 0,
          };
        }

        const keySet = new Set(expectedCardKeys.map((k) => normKey(k)));
        let activeSec = sections[sectionDomIndex] || sections[0];
        let bestHits = 0;
        for (const sec of sections) {
          let hits = 0;
          for (const k of sec.keys) {
            if (keySet.has(k)) hits += 1;
          }
          if (hits > bestHits) {
            bestHits = hits;
            activeSec = sec;
          }
        }

        const activeGrid = activeSec.grid;
        activeGrid.setAttribute('data-his-active-grid', '1');
        const gr = activeGrid.getBoundingClientRect();
        return {
          activeCardCount: activeSec.cardCount,
          sectionTopAbs: gr.top + window.scrollY,
          sectionBottomAbs: gr.bottom + window.scrollY,
        };
      }, params)
      .catch(() => ({
        activeCardCount: 0,
        sectionTopAbs: 0,
        sectionBottomAbs: 0,
      }));
  }

  private async cleanupStaleIsolationDom(page?: Page | null): Promise<void> {
    if (!page || page.isClosed()) return;
    await page
      .evaluate(() => {
        document.getElementById('__his_fast_dnd')?.remove();
        document
          .querySelectorAll('[data-his-active-grid]')
          .forEach((el) => el.removeAttribute('data-his-active-grid'));
        document
          .querySelectorAll('[data-his-hidden-section]')
          .forEach((el) => el.removeAttribute('data-his-hidden-section'));
      })
      .catch(() => undefined);
  }

  /**
   * Single `page.evaluate()` snapshot (< 5ms) returning ordered keys and 1:1 bounding boxes
   * for ONLY the isolated active section. Zero Playwright `locator` loops or React Fiber scans.
   */
  private async readActiveSectionSnapshot(
    page: Page,
    params: { sectionDomIndex: number; expectedCardKeys: string[] },
  ): Promise<{
    keys: string[];
    rects: Array<{
      left: number;
      top: number;
      width: number;
      height: number;
      bottom: number;
      absTop: number;
    }>;
    vh: number;
    scrollY: number;
    sectionBottomAbs: number;
  }> {
    return page
      .evaluate(({ sectionDomIndex, expectedCardKeys }) => {
        const readImgUrl = (img: HTMLImageElement): string => {
          const candidates = [
            img.currentSrc,
            img.src,
            img.getAttribute('data-src'),
            img.getAttribute('data-original'),
            img.getAttribute('data-lazy-src'),
          ];
          for (const c of candidates) {
            const clean = (c || '').trim();
            if (clean && !clean.startsWith('data:')) return clean;
          }
          const srcset = (img.getAttribute('srcset') || '').trim();
          if (srcset) {
            const first = srcset.split(',')[0]?.trim().split(/\s+/)[0];
            if (first && !first.startsWith('data:')) return first;
          }
          return '';
        };

        const normKey = (src: string): string => {
          const clean = String(src || '').trim();
          if (!clean) return '';
          let cand = clean;
          if (cand.startsWith('//')) cand = `https:${cand}`;
          else if (
            !/^[a-z][a-z0-9+.-]*:\/\//i.test(cand) &&
            /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\//i.test(cand)
          ) {
            cand = `https://${cand}`;
          }
          try {
            const u = new URL(cand, 'https://portal.agoda.com');
            return `${u.hostname.toLowerCase().replace(/^pix\d+\./, 'pix.').replace(/^q-xx\./, 'pix.')}${u.pathname}`.toLowerCase();
          } catch {
            return clean
              .replace(/^https?:\/\//i, '')
              .split(/[?#]/)[0]
              .replace(/^(?:pix\d+|q-xx)\./i, 'pix.')
              .toLowerCase();
          }
        };

        const collectGridCards = (grid: HTMLElement) => {
          const imgs = Array.from(
            grid.querySelectorAll('img'),
          ) as HTMLImageElement[];
          const seenRoots = new Set<HTMLElement>();
          const items: Array<{
            key: string;
            rect: {
              left: number;
              top: number;
              width: number;
              height: number;
              bottom: number;
              absTop: number;
            };
            absLeft: number;
          }> = [];

          for (const img of imgs) {
            if (img.closest('header, nav, footer, .navbar, [role="dialog"]')) {
              continue;
            }
            const src = readImgUrl(img);
            if (!src || /(logo|avatar|icon|sprite|flag|\.svg($|\?))/i.test(src)) {
              continue;
            }
            const ir = img.getBoundingClientRect();
            if (ir.width < 95 || ir.height < 70 || ir.width > 680) continue;

            let cardRoot: HTMLElement = img.parentElement || img;
            let cur: HTMLElement | null = img.parentElement;
            for (let up = 0; up < 9 && cur && cur !== grid; up++) {
              if (cur.parentElement === grid) {
                cardRoot = cur;
                break;
              }
              const cr = cur.getBoundingClientRect();
              if (cr.width <= ir.width * 2.3) {
                cardRoot = cur;
              }
              cur = cur.parentElement;
            }

            if (seenRoots.has(cardRoot)) continue;
            seenRoots.add(cardRoot);

            const cText = (cardRoot.innerText || cardRoot.textContent || '')
              .replace(/\s+/g, ' ')
              .trim();
            if (
              /^\+?\s*(thêm ảnh|add photo|add photos|tải ảnh lên|upload photo)/i.test(
                cText,
              )
            ) {
              continue;
            }

            const cr = cardRoot.getBoundingClientRect();
            const absTop = cr.top + window.scrollY;
            items.push({
              key: normKey(src),
              rect: {
                left: cr.left,
                top: cr.top,
                width: cr.width,
                height: cr.height,
                bottom: cr.bottom,
                absTop,
              },
              absLeft: cr.left + window.scrollX,
            });
          }

          items.sort((a, b) =>
            Math.abs(a.rect.absTop - b.rect.absTop) < 40
              ? a.absLeft - b.absLeft
              : a.rect.absTop - b.rect.absTop,
          );
          return items;
        };

        let activeGrid = document.querySelector(
          '[data-his-active-grid="1"]',
        ) as HTMLElement | null;
        let items = activeGrid ? collectGridCards(activeGrid) : [];

        if (items.length === 0) {
          const allImgs = Array.from(
            document.querySelectorAll('img'),
          ) as HTMLImageElement[];
          const validImgs: Array<{
            img: HTMLImageElement;
            rect: DOMRect;
            src: string;
          }> = [];
          for (const img of allImgs) {
            if (img.closest('header, nav, footer, .navbar, [role="dialog"]')) {
              continue;
            }
            const src = readImgUrl(img);
            if (!src || /(logo|avatar|icon|sprite|flag|\.svg($|\?))/i.test(src)) {
              continue;
            }
            const ir = img.getBoundingClientRect();
            if (ir.width < 95 || ir.height < 70 || ir.width > 680) continue;
            validImgs.push({ img, rect: ir, src });
          }

          const ancestorCount = new Map<HTMLElement, number>();
          for (const v of validImgs) {
            let p: HTMLElement | null = v.img.parentElement;
            for (let d = 0; d < 10 && p; d++) {
              if (p === document.body || p === document.documentElement) break;
              ancestorCount.set(p, (ancestorCount.get(p) || 0) + 1);
              p = p.parentElement;
            }
          }

          const grids = new Map<HTMLElement, string[]>();
          for (const { img, rect: ir, src } of validImgs) {
            let cur: HTMLElement | null = img.parentElement;
            let singleCard: HTMLElement = cur || img;
            let grid: HTMLElement | null = null;
            for (let step = 0; step < 9 && cur; step++) {
              if (cur === document.body || cur === document.documentElement) {
                break;
              }
              const cnt = ancestorCount.get(cur) || 0;
              const cr = cur.getBoundingClientRect();
              if (cnt === 1 && cr.width <= ir.width * 2.3) {
                singleCard = cur;
                cur = cur.parentElement;
                continue;
              }
              if (cnt >= 2) {
                grid = cur;
                break;
              }
              cur = cur.parentElement;
            }
            if (!grid) grid = singleCard.parentElement || document.body;
            const arr = grids.get(grid) || [];
            arr.push(normKey(src));
            grids.set(grid, arr);
          }

          const sortedGrids = Array.from(grids.entries())
            .map(([g, ks]) => ({
              g,
              ks,
              top: g.getBoundingClientRect().top + window.scrollY,
            }))
            .sort((a, b) => a.top - b.top);

          const keySet = new Set(expectedCardKeys.map((k) => normKey(k)));
          let bestGrid = sortedGrids[sectionDomIndex]?.g || sortedGrids[0]?.g;
          let bestHits = -1;
          for (const entry of sortedGrids) {
            let hits = 0;
            for (const k of entry.ks) {
              if (keySet.has(k)) hits += 1;
            }
            if (hits > bestHits) {
              bestHits = hits;
              bestGrid = entry.g;
            }
          }

          if (bestGrid) {
            activeGrid = bestGrid;
            activeGrid.setAttribute('data-his-active-grid', '1');
            items = collectGridCards(activeGrid);
          }
        }

        const sectionBottomAbs = activeGrid
          ? activeGrid.getBoundingClientRect().bottom + window.scrollY
          : 0;

        return {
          keys: items.map((it) => it.key),
          rects: items.map((it) => it.rect),
          vh: window.innerHeight || 1200,
          scrollY: window.scrollY,
          sectionBottomAbs,
        };
      }, params)
      .catch(() => ({
        keys: [],
        rects: [],
        vh: 1200,
        scrollY: 0,
        sectionBottomAbs: 0,
      }));
  }

  /**
   * Kéo thả vật lý theo tọa độ chuột thật trên Chrome 1:1:
   * - Né checkbox góc trên-trái 60x60px trên thẻ ảnh
   * - Giữ chuột 150ms -> nhích 10px kích hoạt sensor -> tự cuộn mượt khi đang giữ nếu đích ngoài màn hình -> giữ 250ms tại đích -> thả chuột
   */
  private async dispatchCdpTeleportDrag(
    session: AgodaSessionHandle,
    pt: { startX: number; startY: number; nudgeX: number; nudgeY: number; dropX: number; dropY: number },
    retryAttempt: number,
    cardMeta?: {
      srcRect?: { left: number; top: number; width: number; height: number; bottom: number; absTop: number };
      dstRect?: { left: number; top: number; width: number; height: number; bottom: number; absTop: number };
      vh?: number;
      scrollY?: number;
    },
  ): Promise<void> {
    const page = session.page;
    await this.keepAwake?.pauseJiggleFor(3500);
    let sx = Math.round(pt.startX);
    let sy = Math.round(pt.startY);
    if (cardMeta?.srcRect) {
      const s = cardMeta.srcRect;
      sx = Math.round(
        Math.min(
          s.left + s.width - 12,
          Math.max(sx, s.left + Math.min(s.width - 14, Math.max(64, s.width * 0.54))),
        ),
      );
      sy = Math.round(
        Math.min(
          s.top + s.height - 12,
          Math.max(sy, s.top + Math.min(s.height - 14, Math.max(64, s.height * 0.58))),
        ),
      );
    }

    const nx = Math.round(
      sx + (pt.dropX >= sx ? 10 : -10),
    );
    const ny = Math.round(sy);
    let dx = Math.round(pt.dropX);
    let dy = Math.round(pt.dropY);

    await page.mouse.move(sx, sy, { steps: 3 });
    await this.interruptibleSleep(35);
    await page.mouse.down({ button: 'left' });
    // Giữ chuột 150ms để kích hoạt sensor kéo thả của trình duyệt / React
    await this.interruptibleSleep(150);
    await page.mouse.move(nx, ny, { steps: 4 });
    await this.interruptibleSleep(45);

    // Nếu thẻ đích nằm ngoài viewport hiện tại trong chế độ viewport tự nhiên -> giữ chuột và cuộn mượt tới gần thẻ đích
    if (cardMeta?.dstRect && cardMeta.vh && cardMeta.vh > 0) {
      const vh = cardMeta.vh;
      const curScrollY = cardMeta.scrollY || 0;
      const dstAbsCenterY =
        cardMeta.dstRect.absTop + Math.max(60, cardMeta.dstRect.height * 0.56);
      const safeMinVisY = curScrollY + 95;
      const safeMaxVisY = curScrollY + vh - 65;

      if (dstAbsCenterY < safeMinVisY || dstAbsCenterY > safeMaxVisY) {
        const desiredScrollY = Math.max(0, Math.round(dstAbsCenterY - vh * 0.45));
        const deltaTotal = desiredScrollY - curScrollY;
        const steps = Math.min(5, Math.max(1, Math.ceil(Math.abs(deltaTotal) / 280)));
        const stepDelta = deltaTotal / steps;
        for (let s = 1; s <= steps; s++) {
          await page
            .evaluate(
              (dyStep) => window.scrollBy({ top: dyStep, behavior: 'instant' as ScrollBehavior }),
              Math.round(stepDelta),
            )
            .catch(() => undefined);
          await page.mouse.move(nx + (s % 2 === 0 ? 1 : -1), ny, { steps: 1 });
          await this.interruptibleSleep(40);
        }
        const newScrollY = await page
          .evaluate(() => window.scrollY)
          .catch(() => curScrollY);
        dy = Math.max(
          75,
          Math.min(vh - 30, Math.round(dstAbsCenterY - newScrollY)),
        );
      }
    }

    await page.mouse.move(dx, dy, { steps: retryAttempt === 0 ? 18 : 22 });
    // Giữ tại đích 250ms để React / Agoda tính toán lại vị trí drop before release
    await this.interruptibleSleep(250);
    await page.mouse.up({ button: 'left' }).catch(() => undefined);
    await this.interruptibleSleep(120);
  }

  /**
   * Đợi response lưu thứ tự hoặc toast "Đã lưu thứ tự." / "Order saved." từ Agoda Extranet.
   */
  private async waitForOrderSavedOrSettled(
    page: Page,
    getInFlightCount: () => number,
    maxWaitMs = 2600,
  ): Promise<{ sawSavedToast: boolean }> {
    const deadline = Date.now() + maxWaitMs;
    await this.interruptibleSleep(450);

    let sawSavedToast = false;
    while (Date.now() < deadline) {
      this.checkStop();
      const toastHit = await page
        .evaluate(() => {
          const nodes = Array.from(
            document.querySelectorAll(
              '[role="status"], [role="alert"], [class*="toast" i], [class*="snack" i], [class*="alert" i], [class*="notification" i], div, span',
            ),
          );
          for (const n of nodes) {
            const txt = (n.textContent || '').replace(/\s+/g, ' ').trim();
            if (!txt || txt.length > 140) continue;
            if (/đã lưu thứ tự|order saved|photo order saved|thứ tự đã được lưu/i.test(txt)) {
              const r = (n as HTMLElement).getBoundingClientRect();
              if (r.width > 0 && r.height > 0) return true;
            }
          }
          return false;
        })
        .catch(() => false);
      if (toastHit) {
        sawSavedToast = true;
      }
      if (getInFlightCount() === 0 && (sawSavedToast || Date.now() > deadline - maxWaitMs + 750)) {
        break;
      }
      await this.interruptibleSleep(130);
    }

    return { sawSavedToast };
  }

  /**
   * Thực thi di chuyển 1 thẻ ảnh bằng Dual-Protocol (ưu tiên HTML5 hoặc Pointer theo cấu trúc DOM
   * nhưng luôn thử giao thức còn lại nếu chưa đổi vị trí, kèm tự động xử lý Modal cảnh báo Agoda).
   */
  private async executeFastCardMove(
    session: AgodaSessionHandle,
    params: {
      mode: 'lis' | 'strict';
      sectionDomIndex: number;
      targetPhotoKeys: string[];
      moveKey: string;
      targetIdx?: number;
      anchorSet?: Set<string>;
      preferredProtocol?: 'html5' | 'pointer';
      initialSnapshot?: Awaited<ReturnType<AgodaSorterService['readActiveSectionSnapshot']>>;
    },
  ): Promise<{
    ok: boolean;
    alreadyOrdered?: boolean;
    moved: boolean;
    noMove: boolean;
    triedBothProtocols: boolean;
    modalIntercepted: boolean;
    fromIdx: number;
    actualIndex: number;
    anchorsIntact: boolean;
    firstBrokenPrefixIdx: number;
    method: 'pointer' | 'html5' | 'none';
    afterSnapshot: Awaited<ReturnType<AgodaSorterService['readActiveSectionSnapshot']>>;
  }> {
    const { mode, sectionDomIndex, targetPhotoKeys, moveKey } = params;
    let currentSnap =
      params.initialSnapshot ||
      (await this.readActiveSectionSnapshot(session.page, {
        sectionDomIndex,
        expectedCardKeys: targetPhotoKeys,
      }));

    let anyDomChange = false;
    let firstFromIdx = -1;
    let lastMethod: 'pointer' | 'html5' | 'none' = 'none';
    let lastAnchorsIntact = true;
    let lastBrokenPrefix = -1;
    let lastActualIdx = -1;
    let triedBothProtocols = false;
    let modalInterceptedAny = false;

    const primaryProto: 'html5' | 'pointer' =
      params.preferredProtocol || 'html5';
    const secondaryProto: 'html5' | 'pointer' =
      primaryProto === 'html5' ? 'pointer' : 'html5';

    for (let attempt = 0; attempt < 3; attempt++) {
      this.checkStop();
      if (attempt > 0) {
        currentSnap = await this.readActiveSectionSnapshot(session.page, {
          sectionDomIndex,
          expectedCardKeys: targetPhotoKeys,
        });
      }

      const fromIdx = currentSnap.keys.indexOf(moveKey);
      if (firstFromIdx === -1) firstFromIdx = fromIdx;
      if (fromIdx === -1) {
        return {
          ok: false,
          moved: anyDomChange,
          noMove: !anyDomChange,
          triedBothProtocols,
          modalIntercepted: modalInterceptedAny,
          fromIdx,
          actualIndex: -1,
          anchorsIntact: lastAnchorsIntact,
          firstBrokenPrefixIdx: -1,
          method: lastMethod,
          afterSnapshot: currentSnap,
        };
      }

      let dstIdx = params.targetIdx ?? 0;
      let insertSide: 'before' | 'after' | undefined;
      let prevAnchorKey: string | null = null;
      let nextAnchorKey: string | null = null;

      if (mode === 'lis' && params.anchorSet) {
        const instr = computeNextLisMoveInstruction(
          currentSnap.keys,
          targetPhotoKeys,
          params.anchorSet,
          moveKey,
        );
        if (!instr) {
          return {
            ok: false,
            moved: anyDomChange,
            noMove: !anyDomChange,
            triedBothProtocols,
            modalIntercepted: modalInterceptedAny,
            fromIdx,
            actualIndex: fromIdx,
            anchorsIntact: true,
            firstBrokenPrefixIdx: -1,
            method: lastMethod,
            afterSnapshot: currentSnap,
          };
        }
        if (instr.alreadyOrdered) {
          return {
            ok: true,
            alreadyOrdered: true,
            moved: anyDomChange,
            noMove: false,
            triedBothProtocols,
            modalIntercepted: modalInterceptedAny,
            fromIdx,
            actualIndex: fromIdx,
            anchorsIntact: true,
            firstBrokenPrefixIdx: -1,
            method: lastMethod,
            afterSnapshot: currentSnap,
          };
        }
        dstIdx = instr.anchorIdx;
        insertSide = instr.insertSide;
        prevAnchorKey = instr.prevAnchorKey;
        nextAnchorKey = instr.nextAnchorKey;
      } else {
        const preStrict = verifyStrictTargetMove(
          currentSnap.keys,
          targetPhotoKeys,
          dstIdx,
        );
        if (preStrict.exactMatch) {
          return {
            ok: true,
            alreadyOrdered: true,
            moved: anyDomChange,
            noMove: false,
            triedBothProtocols,
            modalIntercepted: modalInterceptedAny,
            fromIdx,
            actualIndex: dstIdx,
            anchorsIntact: true,
            firstBrokenPrefixIdx: -1,
            method: lastMethod,
            afterSnapshot: currentSnap,
          };
        }
        if (fromIdx === dstIdx && preStrict.firstBrokenPrefixIdx !== -1) {
          return {
            ok: false,
            moved: anyDomChange,
            noMove: false,
            triedBothProtocols,
            modalIntercepted: modalInterceptedAny,
            fromIdx,
            actualIndex: fromIdx,
            anchorsIntact: false,
            firstBrokenPrefixIdx: preStrict.firstBrokenPrefixIdx,
            method: lastMethod,
            afterSnapshot: currentSnap,
          };
        }
        insertSide = fromIdx > dstIdx ? 'before' : 'after';
      }

      let srcRect = currentSnap.rects[fromIdx];
      let dstRect = currentSnap.rects[dstIdx];
      if (!srcRect || !dstRect) {
        return {
          ok: false,
          moved: anyDomChange,
          noMove: !anyDomChange,
          triedBothProtocols,
          modalIntercepted: modalInterceptedAny,
          fromIdx,
          actualIndex: fromIdx,
          anchorsIntact: lastAnchorsIntact,
          firstBrokenPrefixIdx: -1,
          method: lastMethod,
          afterSnapshot: currentSnap,
        };
      }

      const inSafeBand = (r: { top: number; bottom: number }, vh: number) =>
        r.top >= 80 && r.bottom <= vh - 24;

      // Cuộn sao cho thẻ nguồn nằm gọn trong màn hình trước khi bấm kéo
      if (!inSafeBand(srcRect, currentSnap.vh)) {
        const scrollTopTarget = Math.max(
          0,
          Math.round(srcRect.absTop - Math.round(currentSnap.vh * 0.35)),
        );
        await session.page
          .evaluate((y) => window.scrollTo(0, y), scrollTopTarget)
          .catch(() => undefined);
        await this.interruptibleSleep(60);
        currentSnap = await this.readActiveSectionSnapshot(session.page, {
          sectionDomIndex,
          expectedCardKeys: targetPhotoKeys,
        });
        srcRect = currentSnap.rects[currentSnap.keys.indexOf(moveKey)];
        dstRect = currentSnap.rects[dstIdx];
        if (!srcRect || !dstRect) {
          return {
            ok: false,
            moved: anyDomChange,
            noMove: !anyDomChange,
            triedBothProtocols,
            modalIntercepted: modalInterceptedAny,
            fromIdx,
            actualIndex: fromIdx,
            anchorsIntact: lastAnchorsIntact,
            firstBrokenPrefixIdx: -1,
            method: lastMethod,
            afterSnapshot: currentSnap,
          };
        }
      }

      const evaluateSnap = (
        snapToCheck: typeof currentSnap,
      ): { ok: boolean; actualIndex: number; anchorsIntact: boolean; firstBrokenPrefixIdx: number } => {
        if (mode === 'lis' && params.anchorSet) {
          const v = verifyLisAnchorMove(
            snapToCheck.keys,
            targetPhotoKeys,
            params.anchorSet,
            moveKey,
            fromIdx,
            prevAnchorKey,
            nextAnchorKey,
          );
          return {
            ok: v.ok,
            actualIndex: v.actualIndex,
            anchorsIntact: v.anchorsIntact,
            firstBrokenPrefixIdx: -1,
          };
        }
        const st = verifyStrictTargetMove(
          snapToCheck.keys,
          targetPhotoKeys,
          dstIdx,
        );
        return {
          ok: st.exactMatch,
          actualIndex: st.actualIndex,
          anchorsIntact: st.firstBrokenPrefixIdx === -1,
          firstBrokenPrefixIdx: st.firstBrokenPrefixIdx,
        };
      };

      const runSingleProtocol = async (proto: 'html5' | 'pointer') => {
        const dropRatio =
          insertSide === 'before' || fromIdx > dstIdx ? 0.22 : 0.78;
        if (proto === 'html5') {
          await this.dispatchHtml5SectionDrag(session.page, {
            sectionDomIndex,
            expectedCardKeys: targetPhotoKeys,
            sKey: moveKey,
            dKey: currentSnap.keys[dstIdx] || '',
            sPhotoId: '',
            fromIdx,
            dstIdx,
            dropXRatio: dropRatio,
          });
        } else {
          const pt = computeDirectionalDropPoint(
            srcRect,
            dstRect,
            fromIdx,
            dstIdx,
            attempt,
            insertSide,
          );
          await this.dispatchCdpTeleportDrag(session, pt, attempt, {
            srcRect,
            dstRect,
            vh: currentSnap.vh,
            scrollY: currentSnap.scrollY,
          });
        }

        // Chờ DOM Agoda phản hồi (450-650ms ngày, 1200ms xuyên đêm để chắc chắn Agoda hiện "Đã lưu thứ tự.")
        const settleWaitMs = this.overnightMode?.isOvernightEnabled()
          ? this.overnightMode.getDeepProfile().agodaDragPauseMs
          : !this.state.warningModalDismissed
            ? 550
            : 380;
        await this.interruptibleSleep(settleWaitMs);
        const modalRes = await this.dismissAgodaSortWarningModal(session.page);
        if (modalRes.found) {
          modalInterceptedAny = true;
          await this.interruptibleSleep(220);
        }

        const snapAfter = await this.readActiveSectionSnapshot(session.page, {
          sectionDomIndex,
          expectedCardKeys: targetPhotoKeys,
        });
        return { snapAfter, modalFound: modalRes.found };
      };

      // Thử giao thức ưu tiên
      let run1 = await runSingleProtocol(primaryProto);
      let afterSnap = run1.snapAfter;
      let checkRes = evaluateSnap(afterSnap);

      // Nếu Modal vừa cản thao tác đầu tiên khiến DOM chưa kịp đổi -> tự lặp lại chính giao thức đó 1 lần ngay sau khi đóng Modal
      if (checkRes.actualIndex === fromIdx && run1.modalFound) {
        currentSnap = afterSnap;
        srcRect = currentSnap.rects[currentSnap.keys.indexOf(moveKey)] || srcRect;
        dstRect = currentSnap.rects[dstIdx] || dstRect;
        run1 = await runSingleProtocol(primaryProto);
        afterSnap = run1.snapAfter;
        checkRes = evaluateSnap(afterSnap);
      }

      if (checkRes.ok) {
        return {
          ok: true,
          moved: true,
          noMove: false,
          triedBothProtocols,
          modalIntercepted: modalInterceptedAny,
          fromIdx,
          actualIndex: checkRes.actualIndex,
          anchorsIntact: true,
          firstBrokenPrefixIdx: -1,
          method: primaryProto,
          afterSnapshot: afterSnap,
        };
      }

      if (checkRes.actualIndex !== fromIdx) {
        lastMethod = primaryProto;
        anyDomChange = true;
      } else if (attempt === 0) {
        // Phương pháp 1 không làm đổi DOM -> thử Phương pháp 2 (nếu HTML5 đứng im thì thử Pointer, hoặc ngược lại)
        triedBothProtocols = true;
        currentSnap = afterSnap;
        srcRect = currentSnap.rects[currentSnap.keys.indexOf(moveKey)] || srcRect;
        dstRect = currentSnap.rects[dstIdx] || dstRect;
        const run2 = await runSingleProtocol(secondaryProto);
        afterSnap = run2.snapAfter;
        checkRes = evaluateSnap(afterSnap);

        if (checkRes.ok) {
          return {
            ok: true,
            moved: true,
            noMove: false,
            triedBothProtocols: true,
            modalIntercepted: modalInterceptedAny,
            fromIdx,
            actualIndex: checkRes.actualIndex,
            anchorsIntact: true,
            firstBrokenPrefixIdx: -1,
            method: secondaryProto,
            afterSnapshot: afterSnap,
          };
        }

        if (checkRes.actualIndex === fromIdx) {
          return {
            ok: false,
            moved: anyDomChange,
            noMove: true,
            triedBothProtocols: true,
            modalIntercepted: modalInterceptedAny,
            fromIdx,
            actualIndex: fromIdx,
            anchorsIntact: checkRes.anchorsIntact,
            firstBrokenPrefixIdx: checkRes.firstBrokenPrefixIdx,
            method: 'none',
            afterSnapshot: afterSnap,
          };
        }
        lastMethod = secondaryProto;
        anyDomChange = true;
      }

      currentSnap = afterSnap;
      lastAnchorsIntact = checkRes.anchorsIntact;
      lastBrokenPrefix = checkRes.firstBrokenPrefixIdx;
      lastActualIdx = checkRes.actualIndex;

      if (!checkRes.anchorsIntact) {
        return {
          ok: false,
          moved: true,
          noMove: false,
          triedBothProtocols,
          modalIntercepted: modalInterceptedAny,
          fromIdx,
          actualIndex: checkRes.actualIndex,
          anchorsIntact: false,
          firstBrokenPrefixIdx: checkRes.firstBrokenPrefixIdx,
          method: lastMethod,
          afterSnapshot: afterSnap,
        };
      }
    }

    return {
      ok: false,
      moved: anyDomChange,
      noMove: !anyDomChange,
      triedBothProtocols,
      modalIntercepted: modalInterceptedAny,
      fromIdx: firstFromIdx,
      actualIndex: lastActualIdx,
      anchorsIntact: lastAnchorsIntact,
      firstBrokenPrefixIdx: lastBrokenPrefix,
      method: lastMethod,
      afterSnapshot: currentSnap,
    };
  }

  private async clickSaveButtonIfPresent(page: Page): Promise<boolean> {
    const clicked = await page
      .evaluate(() => {
        const candidates = Array.from(
          document.querySelectorAll('button, [role="button"], input[type="submit"]'),
        ) as HTMLElement[];
        for (const el of candidates) {
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') {
            continue;
          }
          const txt = (
            el.innerText ||
            el.textContent ||
            (el as HTMLInputElement).value ||
            ''
          )
            .replace(/\s+/g, ' ')
            .trim();
          const aria = (el.getAttribute('aria-label') || '').trim();
          const combined = `${txt} ${aria}`;
          if (/xóa|delete|remove|trash|bin|hủy|cancel/i.test(combined)) {
            continue;
          }
          if (/^(lưu|lưu thay đổi|áp dụng|xác nhận|save|save changes|apply)$/i.test(txt)) {
            el.click();
            return txt;
          }
        }
        return '';
      })
      .catch(() => '');

    if (clicked) {
      this.addLog(
        'info',
        `💾 Đã tự động bấm nút "${clicked}" để lưu thay đổi lên Agoda Extranet.`,
      );
      await this.interruptibleSleep(1000);
      return true;
    }
    return false;
  }

  private async detectAgodaAiSortBanner(page: Page): Promise<boolean> {
    return page
      .evaluate(() => {
        const txt = (document.body?.innerText || '')
          .replace(/\s+/g, ' ')
          .slice(0, 6000);
        return /tự động sắp xếp.*AI|sắp xếp bằng AI|AI.*sắp xếp|AI.*sort|smart.*sort|automatically.*ordered|optimized.*by.*AI|ảnh được sắp xếp tự động|trình tự ảnh.*AI/i.test(
          txt,
        );
      })
      .catch(() => false);
  }

  /**
   * Attempts to click Agoda Extranet's "Đặt làm ảnh chính" / "Set as main photo"
   * action directly on the target card (hover bar, 3-dot/edit menu, or detail modal)
   * strictly excluding all delete/trash buttons. Verifies real DOM badge afterwards.
   */
  private async trySetMainPhotoViaUi(
    page: Page,
    params: {
      sectionId: string;
      sectionDomIndex: number;
      expectedCardKeys: string[];
      desiredMainItem: AgodaPhotoItem;
    },
  ): Promise<{ updated: boolean; alreadyMain: boolean; detail: string }> {
    const { sectionId, sectionDomIndex, expectedCardKeys, desiredMainItem } =
      params;

    const findTargetCard = (sections: RawDomAgodaSection[]) => {
      const sec = this.resolveMatchingLiveSection(
        sections,
        sectionId,
        sectionDomIndex,
        new Set(expectedCardKeys),
      );
      if (!sec) return { sec: undefined, card: undefined };
      const card = this.findCardInLiveDom(sec.cards, desiredMainItem);
      return { sec, card };
    };

    const firstScan = await this.scanLiveAgodaSections(page);
    const { sec: sec0, card: card0 } = findTargetCard(firstScan);
    if (!sec0 || !card0) {
      return {
        updated: false,
        alreadyMain: false,
        detail: 'Không tìm thấy thẻ ảnh mục tiêu trên DOM.',
      };
    }

    if (card0.isMainPhoto && (sec0.kind === 'room' || card0.currentIndex === 0)) {
      return {
        updated: true,
        alreadyMain: true,
        detail: 'Ảnh mục tiêu đã có huy hiệu Ảnh chính (#1).',
      };
    }

    await this.scrollSectionCardIntoSafeViewport(page, card0.box.top);
    const cardPair = await this.locateSectionCardPairRects(page, {
      sectionDomIndex: sec0.domSectionIndex,
      expectedCardKeys,
      srcKey: card0.canonicalUrlKey,
      srcPhotoId: card0.photoId,
      dstIdx: card0.currentIndex,
    });
    if (!cardPair.foundSrc || !cardPair.srcRect) {
      return {
        updated: false,
        alreadyMain: false,
        detail: 'Thẻ ảnh không nằm trong vùng hiển thị để thao tác.',
      };
    }

    // Hover vào giữa thẻ ảnh để bật thanh công cụ hover của Agoda (tránh góc trên-trái)
    const hoverX = cardPair.srcRect.left + cardPair.srcRect.width * 0.55;
    const hoverY = Math.min(
      cardPair.vh - 40,
      Math.max(150, cardPair.srcRect.top + cardPair.srcRect.height * 0.6),
    );
    await this.keepAwake?.pauseJiggleFor(3000);
    await page.mouse.move(hoverX, hoverY, { steps: 6 });
    await this.interruptibleSleep(450);

    const attemptActionInDom = async (
      mode: 'direct_button' | 'open_menu' | 'modal_action',
    ): Promise<string> => {
      return page
        .evaluate(
          ({ sectionDomIdx, keyList, targetKey, opMode }) => {
            const dangerRe = /xóa|delete|remove|trash|bin|hủy|cancel/i;
            const mainRe =
              /đặt làm ảnh chính|chọn làm ảnh chính|làm ảnh chính|ảnh chính|set as main|make main|set as cover|main photo|primary photo/i;
            const menuRe =
              /more|menu|options|edit|chỉnh sửa|tùy chọn|thêm|action|\.\.\.|⋮|⋯/i;

            const isUnsafe = (el: Element): boolean => {
              const txt = `${el.textContent || ''} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''} ${el.getAttribute('data-testid') || ''}`;
              return dangerRe.test(txt);
            };

            const isVisible = (el: Element): boolean => {
              const r = el.getBoundingClientRect();
              return r.width > 0 && r.height > 0;
            };

            if (opMode === 'modal_action') {
              const containers = Array.from(
                document.querySelectorAll(
                  '[role="dialog"], [role="menu"], [role="listbox"], .modal, [class*="modal"], [class*="drawer"], [class*="popover"], [class*="dropdown"]',
                ),
              );
              for (const container of containers) {
                if (!isVisible(container)) continue;
                const clickables = Array.from(
                  container.querySelectorAll(
                    'button, [role="button"], [role="menuitem"], label, a, input[type="checkbox"], input[type="radio"]',
                  ),
                ) as HTMLElement[];
                for (const c of clickables) {
                  if (!isVisible(c) || isUnsafe(c)) continue;
                  const txt = `${c.innerText || c.textContent || ''} ${c.getAttribute('aria-label') || ''} ${c.getAttribute('title') || ''}`
                    .replace(/\s+/g, ' ')
                    .trim();
                  if (mainRe.test(txt)) {
                    c.click();
                    return txt || 'main_action_modal';
                  }
                }
              }
              return '';
            }

            // Tìm cardRoot thuộc đúng section
            const allImgs = Array.from(
              document.querySelectorAll('img'),
            ) as HTMLImageElement[];
            const validImgs: Array<{ img: HTMLImageElement; rect: DOMRect }> =
              [];
            for (const img of allImgs) {
              if (img.closest('header, nav, footer, [role="dialog"]')) continue;
              const src = (img.currentSrc || img.src || '').trim();
              if (!src || src.startsWith('data:')) continue;
              const ir = img.getBoundingClientRect();
              if (ir.width < 100 || ir.height < 75 || ir.width > 650) continue;
              validImgs.push({ img, rect: ir });
            }

            const normKey = (src: string): string => {
              try {
                const u = new URL(src, 'https://portal.agoda.com');
                return `${u.hostname.toLowerCase().replace(/^pix\d+\./, 'pix.').replace(/^q-xx\./, 'pix.')}${u.pathname}`.toLowerCase();
              } catch {
                return src.split(/[?#]/)[0].toLowerCase();
              }
            };

            let targetRoot: HTMLElement | null = null;
            for (const { img } of validImgs) {
              const key = normKey((img.currentSrc || img.src || '').trim());
              if (key !== targetKey) continue;
              let cur: HTMLElement | null = img.parentElement;
              let best: HTMLElement = img.parentElement || img;
              for (let s = 0; s < 6 && cur; s++) {
                const cnt = validImgs.filter((v) => cur!.contains(v.img)).length;
                if (cnt >= 2) break;
                best = cur;
                cur = cur.parentElement;
              }
              targetRoot = best;
              break;
            }
            if (!targetRoot) return '';

            if (opMode === 'direct_button') {
              const btns = Array.from(
                targetRoot.querySelectorAll(
                  'button, [role="button"], [role="menuitem"], a, label',
                ),
              ) as HTMLElement[];
              for (const b of btns) {
                if (!isVisible(b) || isUnsafe(b)) continue;
                const txt = `${b.innerText || b.textContent || ''} ${b.getAttribute('aria-label') || ''} ${b.getAttribute('title') || ''}`
                  .replace(/\s+/g, ' ')
                  .trim();
                if (mainRe.test(txt)) {
                  b.click();
                  return txt || 'direct_main_btn';
                }
              }
              return '';
            }

            if (opMode === 'open_menu') {
              const rootRect = targetRoot.getBoundingClientRect();
              const btns = Array.from(
                targetRoot.querySelectorAll('button, [role="button"]'),
              ) as HTMLElement[];
              for (const b of btns) {
                if (!isVisible(b) || isUnsafe(b)) continue;
                if (
                  b.querySelector('input[type="checkbox"]') ||
                  b.getAttribute('role') === 'checkbox'
                ) {
                  continue;
                }
                const br = b.getBoundingClientRect();
                // Bỏ qua checkbox nhỏ góc trên trái
                if (
                  br.left < rootRect.left + 44 &&
                  br.top < rootRect.top + 44 &&
                  br.width <= 38
                ) {
                  continue;
                }
                const txt = `${b.innerText || b.textContent || ''} ${b.getAttribute('aria-label') || ''} ${b.getAttribute('title') || ''}`
                  .replace(/\s+/g, ' ')
                  .trim();
                if (menuRe.test(txt) || (br.width <= 44 && br.height <= 44)) {
                  b.click();
                  return txt || 'card_menu_btn';
                }
              }
            }

            void sectionDomIdx;
            void keyList;
            return '';
          },
          {
            sectionDomIdx: sec0.domSectionIndex,
            keyList: expectedCardKeys,
            targetKey: card0.canonicalUrlKey,
            opMode: mode,
          },
        )
        .catch(() => '');
    };

    // Attempt A: Nút "Đặt làm ảnh chính" trực tiếp trên thẻ khi hover
    let actionHit = await attemptActionInDom('direct_button');
    if (!actionHit) {
      // Attempt B: Mở menu 3 chấm / Edit trên thẻ -> bấm trong menu/modal
      const menuOpened = await attemptActionInDom('open_menu');
      if (menuOpened) {
        await this.interruptibleSleep(500);
        actionHit = await attemptActionInDom('modal_action');
      }
    }

    if (!actionHit) {
      // Attempt C: Click chính giữa ảnh để kiểm tra xem Agoda có mở modal chi tiết ảnh không
      await page.mouse.click(hoverX, hoverY);
      await this.interruptibleSleep(650);
      actionHit = await attemptActionInDom('modal_action');
    }

    if (actionHit) {
      this.addLog(
        'info',
        `⭐ Đã bấm thao tác Ảnh chính trên giao diện Agoda ("${actionHit}"). Đang xác minh...`,
      );
      await this.interruptibleSleep(700);
      await this.clickSaveButtonIfPresent(page);
      // Đóng modal chi tiết nếu vẫn mở (không bấm Hủy nếu đó là modal chưa lưu, dùng Escape sau khi đã Save)
      await page.keyboard.press('Escape').catch(() => undefined);
      await this.interruptibleSleep(700);
    }

    const verifyScan = await this.scanLiveAgodaSections(page);
    const { sec: secAfter, card: cardAfter } = findTargetCard(verifyScan);
    const verified = Boolean(
      secAfter &&
        cardAfter &&
        (cardAfter.isMainPhoto ||
          (secAfter.kind === 'property' && cardAfter.currentIndex === 0)),
    );

    return {
      updated: verified,
      alreadyMain: false,
      detail: verified
        ? 'Đã xác minh huy hiệu Ảnh chính (#1) cập nhật thành công trên DOM.'
        : actionHit
          ? 'Đã bấm nút nhưng huy hiệu Ảnh chính trên DOM chưa đổi.'
          : 'Không tìm thấy nút Đặt làm ảnh chính trên thẻ/menu của Agoda.',
    };
  }

  async startApplyOrder(
    dto: ApplyAgodaOrderDto,
  ): Promise<AgodaSorterState> {
    this.assertNotBusy();
    const orderedItems = Array.isArray(dto?.orderedItems)
      ? dto.orderedItems
      : [];
    if (orderedItems.length === 0) {
      throw new BadRequestException(
        'Danh sách thứ tự ảnh cần áp dụng đang trống.',
      );
    }

    const sectionId =
      (dto?.sectionId || '').trim() ||
      this.state.activeSectionId ||
      'property_main';
    const sectionTitle = (dto?.sectionTitle || '').trim() || sectionId;
    const sectionKind: AgodaSectionKind =
      dto?.sectionKind ||
      orderedItems[0]?.sectionKind ||
      (sectionId === 'property_main' ? 'property' : 'room');

    // Nguồn Sự Thật Duy Nhất (Single Source of Truth) từ khung Xem trước trên Frontend
    const rawKeys =
      Array.isArray(dto?.targetPhotoKeys) &&
      dto.targetPhotoKeys.length === orderedItems.length
        ? dto.targetPhotoKeys
        : orderedItems.map((p) => normalizePhotoKey(p));
    const targetPhotoKeys = rawKeys.map((k, idx) =>
      normalizePhotoKey(k) || normalizePhotoKey(orderedItems[idx]),
    );

    this.stopRequested = false;
    this.state.jobId = `agoda_apply_${Date.now()}`;
    this.state.status = 'applying';
    this.state.phase = 'applying_sort';
    this.state.phaseProgressPct = 5;
    this.state.activeSectionId = sectionId;
    this.state.appliedCount = 0;
    this.state.totalApplySteps = targetPhotoKeys.length;
    this.state.skippedTailCount = 0;
    this.state.applyMethod = 'none';
    this.state.movedSuccessCount = 0;
    this.state.totalMovesNeeded = 0;
    this.state.exactMatchesCount = 0;
    this.state.auditTotalCount = targetPhotoKeys.length;
    this.state.mainPhotoExactMatch = false;
    this.state.mainPhotoUpdated = false;
    this.state.aiSortLocked = false;
    this.state.warningModalDismissed = false;
    this.state.dragProtocolUsed = undefined;
    this.state.applyWarning = undefined;
    this.state.elapsedMs = undefined;
    this.state.photos = orderedItems.map((p, idx) => ({
      ...p,
      canonicalUrlKey: targetPhotoKeys[idx] || p.canonicalUrlKey,
      targetIndex: idx,
    }));
    this.state.startedAt = Date.now();
    this.state.completedAt = undefined;
    this.state.error = undefined;
    this.state.step = `⚡ Đang nối Chrome Port 9222 để xếp chuẩn ${targetPhotoKeys.length} ảnh trong [${sectionTitle}]...`;
    this.emitState();
    this.addLog(
      'info',
      `🎯 Khóa Nguồn Sự Thật từ bản Xem trước: sắp xếp & đối chiếu chuẩn 100% toàn bộ ${targetPhotoKeys.length} vị trí trong [${sectionTitle}] (zoom=100%, không trộn khung, không xóa ảnh)...`,
    );

    void this.runApplyOrder(
      dto,
      orderedItems,
      targetPhotoKeys,
      sectionId,
      sectionTitle,
      sectionKind,
    );
    return this.getState();
  }

  private async runApplyOrder(
    dto: ApplyAgodaOrderDto,
    orderedItems: AgodaPhotoItem[],
    targetPhotoKeys: string[],
    sectionId: string,
    sectionTitle: string,
    sectionKind: AgodaSectionKind,
  ): Promise<void> {
    let session: AgodaSessionHandle | null = null;
    const overnightKey = `agoda_apply_${Date.now()}`;
    this.overnightMode?.registerActiveJob(
      overnightKey,
      `Sắp xếp ảnh Agoda [${sectionTitle}]`,
    );
    try {
      const conn = await this.connectOrOpenAgodaPage({
        cdpUrl: dto?.cdpUrl,
        agodaUrl: dto?.agodaUrl || this.state.agodaUrl,
        targetTabId: dto?.targetTabId,
      });
      session = {
        browser: conn.browser,
        page: conn.page,
        cdpSession: conn.cdpSession,
        cdpUrl: dto?.cdpUrl,
        agodaUrl: dto?.agodaUrl || this.state.agodaUrl,
        targetTabId: dto?.targetTabId,
      };
      this.activePage = session.page;

      if (await this.isAgodaLoginRequired(session.page)) {
        this.state.status = 'login_required';
        this.state.phase = 'idle';
        this.state.step =
          '⚠️ Phiên đăng nhập Agoda đã hết hạn. Vui lòng đăng nhập lại trên Chrome Port 9222.';
        this.state.completedAt = Date.now();
        this.state.elapsedMs = this.state.completedAt - this.state.startedAt;
        this.addLog('warn', this.state.step);
        this.emitState();
        return;
      }

      await this.withSafePage(session, 'Chọn tab Mọi ảnh', (page) =>
        this.ensureAllPhotosTabActive(page),
      );
      this.checkStop();

      if (sectionKind === 'property') {
        await session.page
          .evaluate(() => window.scrollTo(0, 0))
          .catch(() => undefined);
      }
      await this.interruptibleSleep(60);

      const sectionMeta = this.state.sections.find(
        (s) => s.sectionId === sectionId,
      );
      const sectionDomIndex = sectionMeta?.domSectionIndex ?? 0;

      // Đánh dấu khung lưới mục tiêu trên DOM thật (không ẩn section, không override viewport)
      const activeSectionBounds = await this.markActiveSectionGrid(session.page, {
        sectionDomIndex,
        expectedCardKeys: targetPhotoKeys,
      });
      if (sectionKind !== 'property' && activeSectionBounds.sectionTopAbs > 0) {
        await session.page
          .evaluate(
            (y) => window.scrollTo({ top: Math.max(0, y - 140), behavior: 'instant' as ScrollBehavior }),
            activeSectionBounds.sectionTopAbs,
          )
          .catch(() => undefined);
      }
      await this.dismissAgodaSortWarningModal(session.page).catch(() => undefined);
      this.checkStop();

      let currentSnap = await this.readActiveSectionSnapshot(session.page, {
        sectionDomIndex,
        expectedCardKeys: targetPhotoKeys,
      });
      if (currentSnap.keys.length === 0) {
        throw new Error(
          `Không tìm thấy khu vực ảnh "${sectionTitle}" trên trang Agoda hiện tại.`,
        );
      }

      const N = targetPhotoKeys.length;
      const orderedByKey = new Map<string, AgodaPhotoItem>();
      for (let i = 0; i < N; i++) {
        const k = targetPhotoKeys[i];
        if (k && orderedItems[i] && !orderedByKey.has(k)) {
          orderedByKey.set(k, orderedItems[i]);
        }
      }

      // TẦNG 3: Lập kế hoạch LIS O(N log N) để chỉ kéo số lượng ảnh tối thiểu
      let lisPlan = computeLisAnchorPlan(currentSnap.keys, targetPhotoKeys);
      const anchorSet = new Set<string>(lisPlan.lisKeys);
      const initialMinMoves = lisPlan.keysToMove.length;

      this.state.totalMovesNeeded = initialMinMoves;
      this.state.totalApplySteps = initialMinMoves > 0 ? initialMinMoves : N;
      this.state.phaseProgressPct = 10;
      this.emitState();

      this.addLog(
        'info',
        `⚡ Tối ưu thuật toán LIS: Chỉ cần di chuyển tối thiểu ${initialMinMoves}/${N} ảnh (giữ nguyên ${lisPlan.lisKeys.length} ảnh đã đúng trật tự tương đối).`,
      );

      const dragProbe = await this.inspectCardDragType(session.page, {
        sectionDomIndex,
        expectedCardKeys: targetPhotoKeys,
      });
      let preferredDragProtocol: 'html5' | 'pointer' =
        dragProbe.preferredProtocol;
      this.addLog(
        'info',
        `🔍 Kiểu kéo-thả DOM phát hiện: ${dragProbe.summary} (sẽ tự dự phòng chuyển đổi giữa HTML5 & Pointer).`,
      );

      const hasAiSortBanner = await this.detectAgodaAiSortBanner(session.page);
      if (hasAiSortBanner) {
        this.addLog(
          'info',
          'ℹ️ Phát hiện ghi chú/thông báo AI trên trang Agoda — vẫn thử kéo-thả song phương thức và chỉ khóa nếu cả 2 phương thức đều bị từ chối.',
        );
      }

      // TẦNG 2: Theo dõi thụ động XHR/fetch POST|PUT|PATCH tới agoda.com (tuyệt đối KHÔNG chặn/sửa request)
      const capturedRequests: CapturedJsonRequest[] = [];
      let inFlightReorderCount = 0;
      const inFlightSet = new Set<PwRequest>();
      let sawApiSaveOk = false;

      const onRequest = (req: PwRequest) => {
        const method = req.method().toUpperCase();
        if (method !== 'PUT' && method !== 'POST' && method !== 'PATCH') {
          return;
        }
        const reqUrl = req.url();
        if (!this.isAgodaExtranetUrl(reqUrl)) return;
        if (/delete|remove|trash|unassign|unlink|detach/i.test(reqUrl)) return;
        inFlightSet.add(req);
        inFlightReorderCount = inFlightSet.size;

        const postData = req.postData();
        if (!postData) return;
        try {
          const parsedBody = JSON.parse(postData) as unknown;
          if (!isSafeReorderApiRequest(reqUrl, parsedBody)) return;

          const allHeaders = req.headers();
          const safeHeaders: Record<string, string> = {};
          for (const [hk, hv] of Object.entries(allHeaders)) {
            const low = hk.toLowerCase();
            if (
              low === 'content-type' ||
              low === 'accept' ||
              low.startsWith('x-') ||
              low === 'authorization'
            ) {
              safeHeaders[hk] = hv;
            }
          }
          if (!safeHeaders['content-type']) {
            safeHeaders['content-type'] = 'application/json';
          }
          capturedRequests.push({
            url: reqUrl,
            method,
            headers: safeHeaders,
            body: parsedBody,
          });
        } catch {
          // ignore non-JSON payloads
        }
      };

      const onRequestDone = (req: PwRequest) => {
        if (inFlightSet.has(req)) {
          inFlightSet.delete(req);
          inFlightReorderCount = inFlightSet.size;
        }
      };

      const onResponse = (resp: {
        url: () => string;
        status: () => number;
        request: () => PwRequest;
      }) => {
        const m = resp.request().method().toUpperCase();
        if (m !== 'PUT' && m !== 'POST' && m !== 'PATCH') return;
        const u = resp.url();
        if (!this.isAgodaExtranetUrl(u)) return;
        if (/delete|remove|trash|unassign|unlink|detach/i.test(u)) return;
        if (resp.status() >= 200 && resp.status() < 300) {
          sawApiSaveOk = true;
        }
      };

      session.page.on('request', onRequest);
      session.page.on('requestfinished', onRequestDone);
      session.page.on('requestfailed', onRequestDone);
      session.page.on('response', onResponse);

      try {
        let usedApiReplay = false;
        let apiReplayAttempted = false;
        let movedSuccessCount = 0;
        let aiSortLocked = false;
        let lisRecomputeCount = 0;
        const noMovePairsTested = new Set<string>();

        const waitServerSaveSettled = async () => {
          const res = await this.waitForOrderSavedOrSettled(
            session!.page,
            () => inFlightReorderCount,
            2600,
          );
          if (res.sawSavedToast || sawApiSaveOk) {
            sawApiSaveOk = false;
          }
        };

        const tryTier2ApiReplay = async (): Promise<boolean> => {
          const targetIds = orderedItems
            .map((p) => String(p.photoId || '').trim())
            .filter(Boolean);
          const canMatchById = targetIds.length === N;

          // Chờ tối đa 1200ms để bắt gói tin lưu thứ tự toàn khung do frontend Agoda gửi đi
          const captureDeadline = Date.now() + 1200;
          let chosenCap: CapturedJsonRequest | null = null;
          let chosenMatch: ReturnType<typeof analyzeCapturedReorderRequest> =
            null;

          while (Date.now() < captureDeadline) {
            this.checkStop();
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
            await this.interruptibleSleep(100);
          }

          if (!chosenCap || !chosenMatch) {
            return false;
          }

          const replayedPayload = rebuildReorderPayload(
            chosenCap.body,
            chosenMatch,
            targetIds,
            targetPhotoKeys,
          );
          this.addLog(
            'info',
            `⚡ [Tầng 2 • O(1) API Replay] Bắt được gói tin sắp xếp toàn khung ${N} ảnh (${chosenCap.method} ${chosenCap.url.split('?')[0]}) — Đang phát lại thứ tự chuẩn 100%...`,
          );
          this.state.step = `⚡ [Tầng 2 • O(1)] Đang phát lại API sắp xếp ${N} ảnh...`;
          this.emitState();

          const replayRes = await session!.page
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

          if (!replayRes.ok) {
            return false;
          }

          await this.interruptibleSleep(250);
          await session!.page
            .reload({ waitUntil: 'domcontentloaded', timeout: 25000 })
            .catch(() => undefined);

          const reloadDeadline = Date.now() + 5000;
          while (Date.now() < reloadDeadline) {
            this.checkStop();
            const probe = await this.readActiveSectionSnapshot(session!.page, {
              sectionDomIndex,
              expectedCardKeys: targetPhotoKeys,
            });
            if (probe.keys.length >= Math.min(N, 3)) break;
            await this.interruptibleSleep(180);
          }

          await this.markActiveSectionGrid(session!.page, {
            sectionDomIndex,
            expectedCardKeys: targetPhotoKeys,
          });
          await this.dismissAgodaSortWarningModal(session!.page).catch(() => undefined);

          currentSnap = await this.readActiveSectionSnapshot(session!.page, {
            sectionDomIndex,
            expectedCardKeys: targetPhotoKeys,
          });
          const postReplayAudit = auditSectionOrderMatch(
            currentSnap.keys,
            targetPhotoKeys,
          );

          if (postReplayAudit.exactMatches === postReplayAudit.total) {
            usedApiReplay = true;
            this.state.applyMethod = 'api_replay';
            this.state.appliedCount = this.state.totalApplySteps;
            this.state.phaseProgressPct = 95;
            this.addLog(
              'success',
              `✅ [Tầng 2 • O(1) API Replay] Thành công (HTTP ${replayRes.status}) — Khớp ${postReplayAudit.exactMatches}/${postReplayAudit.total} ảnh trong [${sectionTitle}]!`,
            );
            return true;
          }

          // Nếu API Replay chưa áp dụng toàn phần -> làm mới tập neo LIS và tiếp tục mượt mà bằng Tầng 3 + 4
          this.addLog(
            'info',
            `ℹ️ API Replay trả HTTP ${replayRes.status} (khớp ${postReplayAudit.exactMatches}/${postReplayAudit.total}) — tự động chuyển tiếp Tầng 3 + Tầng 4 để đạt 100%.`,
          );
          lisPlan = computeLisAnchorPlan(currentSnap.keys, targetPhotoKeys);
          anchorSet.clear();
          for (const k of lisPlan.lisKeys) anchorSet.add(k);
          return false;
        };

        // VÒNG CHÍNH TẦNG 3 + TẦNG 4: Chỉ di chuyển các ảnh nằm ngoài LIS bằng CDP Teleport 3 điểm
        const totalQueue = lisPlan.keysToMove.length;
        for (let moveIdx = 0; moveIdx < totalQueue; moveIdx++) {
          this.checkStop();
          if (moveIdx > 0 && moveIdx % 15 === 0) {
            await this.interruptibleSleep(120);
          }
          if (usedApiReplay || aiSortLocked) break;

          const moveKey = lisPlan.keysToMove[moveIdx];
          if (!moveKey) continue;
          if (anchorSet.has(moveKey)) {
            this.state.appliedCount = moveIdx + 1;
            continue;
          }

          const desiredItem =
            orderedByKey.get(moveKey) ||
            orderedItems[targetPhotoKeys.indexOf(moveKey)] ||
            orderedItems[0];
          const tierLabel =
            desiredItem?.sectionKind === 'room' && desiredItem.roomTier
              ? AGODA_ROOM_TIER_META[desiredItem.roomTier]?.shortLabelVi ||
                desiredItem.roomTier
              : desiredItem
                ? AGODA_TIER_META[desiredItem.tier]?.shortLabelVi ||
                  desiredItem.tier
                : '';

          this.state.step = `⚡ [LIS ${moveIdx + 1}/${totalQueue}] Đang xếp [${sectionTitle}]${tierLabel ? ` (${tierLabel})` : ''}...`;
          this.emitState();

          const moveRes = await this.executeFastCardMove(session!, {
            mode: 'lis',
            sectionDomIndex,
            targetPhotoKeys,
            moveKey,
            anchorSet,
            preferredProtocol: preferredDragProtocol,
            initialSnapshot: currentSnap,
          });
          currentSnap = moveRes.afterSnapshot;

          if (moveRes.alreadyOrdered) {
            anchorSet.add(moveKey);
          } else if (moveRes.ok) {
            anchorSet.add(moveKey);
            movedSuccessCount += 1;
            noMovePairsTested.clear();
            if (moveRes.method === 'html5' || moveRes.method === 'pointer') {
              preferredDragProtocol = moveRes.method;
              this.state.dragProtocolUsed = moveRes.method;
            }
            this.state.movedSuccessCount = movedSuccessCount;
            this.state.applyMethod = 'drag_drop';

            this.addLog(
              'success',
              `⚡ [LIS ${moveIdx + 1}/${totalQueue}] #${moveRes.fromIdx + 1} → #${moveRes.actualIndex + 1} (${moveRes.method === 'html5' ? 'HTML5 Drag' : 'Pointer Drag'})`,
            );

            await waitServerSaveSettled();

            if (!apiReplayAttempted && movedSuccessCount === 1) {
              apiReplayAttempted = true;
              this.state.dragProtocolUsed = moveRes.method === 'html5' ? 'html5' : 'pointer';
              const replayed = await tryTier2ApiReplay();
              if (replayed) {
                this.state.dragProtocolUsed = 'api';
                break;
              }
            }
          } else if (!moveRes.anchorsIntact && lisRecomputeCount < 10) {
            lisRecomputeCount += 1;
            const refreshed = computeLisAnchorPlan(
              currentSnap.keys,
              targetPhotoKeys,
            );
            anchorSet.clear();
            for (const k of refreshed.lisKeys) anchorSet.add(k);
          } else if (moveRes.noMove) {
            if (moveKey === targetPhotoKeys[0]) {
              this.state.step =
                '⭐ Kéo thả vị trí #1 bị chặn — Đang bấm trực tiếp "Đặt làm ảnh chính"...';
              this.emitState();
              const mainRes = await this.withSafePage(
                session!,
                'Đặt làm ảnh chính (#1)',
                (page) =>
                  this.trySetMainPhotoViaUi(page, {
                    sectionId,
                    sectionDomIndex,
                    expectedCardKeys: targetPhotoKeys,
                    desiredMainItem: orderedItems[0],
                  }),
              );
              if (mainRes.updated) {
                this.state.mainPhotoUpdated = true;
                this.addLog('success', `⭐ ${mainRes.detail}`);
              } else {
                this.addLog('warn', `⚠️ ${mainRes.detail}`);
              }
            } else {
              noMovePairsTested.add(`${moveRes.fromIdx}->${moveIdx}`);
              // Trước khi kết luận khóa AI, đảm bảo đã thử thêm 1 cặp liền kề cùng hàng bằng cả 2 giao thức sau khi xử lý Modal
              if (noMovePairsTested.size < 2 && currentSnap.keys.length >= 4) {
                const probeIdxA = Math.min(currentSnap.keys.length - 2, 1);
                const probeIdxB = probeIdxA + 1;
                const probeKey = currentSnap.keys[probeIdxA];
                const pairTag = `${probeIdxA}<->${probeIdxB}`;
                if (probeKey && !noMovePairsTested.has(pairTag)) {
                  const probeRes = await this.executeFastCardMove(session!, {
                    mode: 'strict',
                    sectionDomIndex,
                    targetPhotoKeys,
                    moveKey: probeKey,
                    targetIdx: probeIdxB,
                    preferredProtocol:
                      preferredDragProtocol === 'html5' ? 'pointer' : 'html5',
                    initialSnapshot: currentSnap,
                  });
                  currentSnap = probeRes.afterSnapshot;
                  if (probeRes.ok || probeRes.moved) {
                    movedSuccessCount += 1;
                    noMovePairsTested.clear();
                    this.state.movedSuccessCount = movedSuccessCount;
                    if (probeRes.method === 'html5' || probeRes.method === 'pointer') {
                      preferredDragProtocol = probeRes.method;
                      this.state.dragProtocolUsed = probeRes.method;
                    }
                  } else if (probeRes.noMove) {
                    noMovePairsTested.add(pairTag);
                  }
                }
              }

              if (noMovePairsTested.size >= 2 && moveRes.triedBothProtocols) {
                aiSortLocked = true;
                this.state.aiSortLocked = true;
                this.addLog(
                  'warn',
                  '🔒 Đã thử cả HTML5 & Pointer trên >= 2 cặp ảnh (sau khi đóng Modal) nhưng DOM giữ nguyên — Trang Agoda đang khóa sắp xếp bằng AI.',
                );
                break;
              }
            }
          }

          this.state.appliedCount = moveIdx + 1;
          this.state.phaseProgressPct = Math.min(
            92,
            10 + Math.round(((moveIdx + 1) / Math.max(1, totalQueue)) * 82),
          );
          this.emitState();
        }

        const readCurrentAudit = async () => {
          currentSnap = await this.readActiveSectionSnapshot(session!.page, {
            sectionDomIndex,
            expectedCardKeys: targetPhotoKeys,
          });
          return auditSectionOrderMatch(currentSnap.keys, targetPhotoKeys);
        };

        await waitServerSaveSettled();
        let audit = await readCurrentAudit();

        // TẦNG 4 FINAL AUDIT & REPAIR: Sửa nốt bất kỳ vị trí lệch nào (nếu có)
        let repairPass = 0;
        const maxRepairPasses = this.overnightMode?.isOvernightEnabled()
          ? this.overnightMode.getDeepProfile().agodaMaxRepairPasses
          : 2;
        const MAX_REPAIR_PREF_REWINDS = 15;
        while (
          audit.exactMatches < audit.total &&
          !aiSortLocked &&
          repairPass < maxRepairPasses
        ) {
          repairPass += 1;
          const firstMismatch = audit.mismatchedIndices[0] ?? 0;
          this.addLog(
            'warn',
            `🔧 [Vòng sửa bù ${repairPass}/${maxRepairPasses}] Đối chiếu còn ${audit.mismatchedIndices.length} vị trí lệch (bắt đầu từ #${
              firstMismatch + 1
            }) — đang chỉnh khớp 100%...`,
          );
          this.state.step = `🔧 [Vòng sửa bù ${repairPass}/${maxRepairPasses}] Đang chỉnh ${audit.mismatchedIndices.length} vị trí còn lệch...`;
          this.emitState();

          let prefixRewindCount = 0;
          for (let targetIdx = firstMismatch; targetIdx < N; targetIdx++) {
            this.checkStop();
            const desiredKey = targetPhotoKeys[targetIdx];
            if (!desiredKey) continue;
            if (currentSnap.keys[targetIdx] === desiredKey) continue;

            const repRes = await this.executeFastCardMove(session!, {
              mode: 'strict',
              sectionDomIndex,
              targetPhotoKeys,
              moveKey: desiredKey,
              targetIdx,
              preferredProtocol: preferredDragProtocol,
              initialSnapshot: currentSnap,
            });
            currentSnap = repRes.afterSnapshot;

            if (repRes.ok && !repRes.alreadyOrdered) {
              movedSuccessCount += 1;
              noMovePairsTested.clear();
              if (repRes.method === 'html5' || repRes.method === 'pointer') {
                preferredDragProtocol = repRes.method;
                this.state.dragProtocolUsed = repRes.method;
              }
              this.state.movedSuccessCount = movedSuccessCount;
              this.state.applyMethod = 'drag_drop';
            } else if (
              repRes.firstBrokenPrefixIdx !== -1 &&
              prefixRewindCount < MAX_REPAIR_PREF_REWINDS
            ) {
              prefixRewindCount += 1;
              targetIdx = Math.max(-1, repRes.firstBrokenPrefixIdx - 1);
              continue;
            } else if (repRes.noMove && targetIdx > 0) {
              noMovePairsTested.add(`repair_${repRes.fromIdx}->${targetIdx}`);
              if (noMovePairsTested.size >= 2 && repRes.triedBothProtocols) {
                aiSortLocked = true;
                this.state.aiSortLocked = true;
                break;
              }
            }
          }

          await waitServerSaveSettled();
          audit = await readCurrentAudit();
        }

        // Xác minh thẻ #1 đã có huy hiệu Ảnh chính / Main photo hay chưa trước khi rơi vào fallback nút "Đặt làm ảnh chính"
        let firstCardHasMainBadge = true;
        try {
          const badgeScan = await this.scanLiveAgodaSections(session.page);
          const matchedLiveSec = this.resolveMatchingLiveSection(
            badgeScan,
            sectionId,
            sectionDomIndex,
            new Set(targetPhotoKeys),
          );
          if (matchedLiveSec && matchedLiveSec.cards[0]) {
            firstCardHasMainBadge = matchedLiveSec.cards[0].isMainPhoto;
          }
        } catch {
          // ignore
        }

        // Đảm bảo Ảnh chính (#1) khớp tuyệt đối và có huy hiệu Ảnh chính
        if (
          (!audit.isMainMatched || !firstCardHasMainBadge) &&
          orderedItems.length > 0 &&
          !aiSortLocked
        ) {
          const mainRes = await this.withSafePage(
            session,
            'Đảm bảo Ảnh chính (#1)',
            (page) =>
              this.trySetMainPhotoViaUi(page, {
                sectionId,
                sectionDomIndex,
                expectedCardKeys: targetPhotoKeys,
                desiredMainItem: orderedItems[0],
              }),
          );
          if (mainRes.updated) {
            this.addLog('success', `⭐ ${mainRes.detail}`);
            await waitServerSaveSettled();
            audit = await readCurrentAudit();
          }
        }

        await this.clickSaveButtonIfPresent(session.page);

        this.state.movedSuccessCount = movedSuccessCount;
        this.state.totalMovesNeeded = initialMinMoves;
        this.state.exactMatchesCount = audit.exactMatches;
        this.state.auditTotalCount = audit.total;
        this.state.mainPhotoExactMatch = audit.isMainMatched;
        this.state.mainPhotoUpdated = audit.isMainMatched;
        this.state.aiSortLocked = aiSortLocked;
        this.state.completedAt = Date.now();
        this.state.elapsedMs = this.state.completedAt - this.state.startedAt;
        const elapsedSec = (this.state.elapsedMs / 1000).toFixed(1);

        const auditLine = `🎯 Đối chiếu thực tế trên Agoda: Khớp ${audit.exactMatches}/${audit.total} vị trí với bản Xem trước (Ảnh chính #1 khớp: ${
          audit.isMainMatched ? 'CÓ ✅' : 'KHÔNG ❌'
        }) — Tổng thời gian: ${elapsedSec}s.`;

        let applyWarning: string | undefined;
        if (aiSortLocked) {
          this.state.applyMethod = audit.isMainMatched
            ? movedSuccessCount > 0
              ? 'drag_drop'
              : 'main_photo_only'
            : 'none';
          applyWarning = audit.isMainMatched
            ? 'Đã cập nhật Ảnh chính (#1) — Trang Agoda này đang bật chế độ khóa sắp xếp các ảnh phụ bằng AI.'
            : '⚠️ Trang Agoda đang bật khóa sắp xếp AI hoặc từ chối kéo-thả DOM.';
          this.state.step = `${applyWarning} | ${auditLine}`;
          this.addLog('warn', auditLine);
        } else if (audit.exactMatches < audit.total) {
          applyWarning = `⚠️ Chỉ khớp ${audit.exactMatches}/${audit.total} vị trí với bản Xem trước (còn lệch vị trí #${audit.mismatchedIndices
            .slice(0, 6)
            .map((i) => i + 1)
            .join(', #')}).`;
          this.state.step = auditLine;
          this.addLog('warn', auditLine);
        } else {
          this.state.step = auditLine;
          this.addLog('success', auditLine);
        }

        this.state.applyWarning = applyWarning;
        this.state.phase = 'done';
        this.state.phaseProgressPct = 100;
        this.state.status = 'completed';
        this.emitState();

        this.activityLog?.record({
          step: 'agoda-sorter',
          toolName: 'Sắp xếp ảnh Agoda',
          targetName:
            this.state.hotelTitle ||
            `Agoda #${this.state.propertyId || 'Extranet'}`,
          inputSummary: `${this.state.agodaUrl} [${sectionTitle}]`,
          statsText: `${sectionTitle}: Khớp ${audit.exactMatches}/${audit.total} (Chính #1=${
            audit.isMainMatched ? 'OK' : 'Không'
          })`,
          durationSec: (this.state.elapsedMs || 0) / 1000,
          status: 'success',
        });
      } finally {
        session.page.off('request', onRequest);
        session.page.off('requestfinished', onRequestDone);
        session.page.off('requestfailed', onRequestDone);
        session.page.off('response', onResponse);
      }
    } catch (err) {
      if (
        this.stopRequested ||
        (err instanceof Error && err.message === '__STOPPED__')
      ) {
        this.activityLog?.record({
          step: 'agoda-sorter',
          toolName: 'Sắp xếp ảnh Agoda',
          targetName:
            this.state.hotelTitle ||
            `Agoda #${this.state.propertyId || 'Extranet'}`,
          statsText: `Đã dừng ở ${this.state.appliedCount}/${this.state.totalApplySteps} ảnh`,
          durationSec:
            (Date.now() - (this.state.startedAt || Date.now())) / 1000,
          status: 'stopped',
        });
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.state.status = 'error';
      this.state.phase = 'idle';
      this.state.error = msg;
      this.state.step = `Lỗi áp dụng thứ tự: ${msg}`;
      this.state.completedAt = Date.now();
      this.state.elapsedMs = this.state.completedAt - this.state.startedAt;
      this.addLog('error', msg);
      this.emitState();
    } finally {
      this.overnightMode?.unregisterActiveJob(overnightKey);
      await this.cleanupStaleIsolationDom(session?.page).catch(() => undefined);
      await this.clearAnyDeviceMetricsOverride(session).catch(() => undefined);
      this.activePage = null;
      if (session?.cdpSession) {
        await session.cdpSession.detach().catch(() => undefined);
      }
      if (session?.browser) {
        await session.browser.close().catch(() => undefined);
      }
    }
  }
}
