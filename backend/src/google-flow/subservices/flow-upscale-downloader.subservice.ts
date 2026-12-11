import { Injectable, Logger, Optional } from '@nestjs/common';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Browser, Locator, Page } from 'playwright-core';
import sharp from 'sharp';
import { SelectorRegistryService } from '../../selectors/selector-registry.service';
import { clickAngularMaterialButton } from '../flow-popover.utils';
import { FlowNavigationSubservice } from './flow-navigation.subservice';
import { FlowHostCallbacks, FlowTaskController } from './flow-subservice.types';

export interface NormalizedFlowDownloadName {
  cleanName: string;
  workflowPrefix8: string;
  hadWorkflowSuffix: boolean;
}

/**
 * Strips Google Flow workflow ID suffixes appended by Chrome on download:
 * - `Kitchen_022.jpg_b92bfe17.jpg` -> `Kitchen_022.jpg` (`b92bfe17`)
 * - `Kitchen_022_b92bfe17.jpg` -> `Kitchen_022.jpg` (`b92bfe17`)
 */
export function normalizeFlowDownloadedFilename(
  rawFilename: string,
): NormalizedFlowDownloadName {
  const base = path.basename(String(rawFilename || '').trim());
  const sanitized = base.replace(/[<>:"/\\|?*]+/g, '_');

  const doubleExtMatch = sanitized.match(
    /^(.+\.(?:jpe?g|png|webp))_([0-9a-f]{6,12})\.(?:jpe?g|png|webp)$/i,
  );
  if (doubleExtMatch) {
    const origPart = doubleExtMatch[1];
    const stem = origPart.replace(/\.(jpe?g|png|webp)$/i, '');
    const origExt = origPart.match(/\.(jpe?g|png|webp)$/i)?.[0] || '.jpg';
    const normExt = /\.jpe?g$/i.test(origExt) ? '.jpg' : origExt.toLowerCase();
    return {
      cleanName: `${stem}${normExt}`,
      workflowPrefix8: doubleExtMatch[2].toLowerCase().slice(0, 8),
      hadWorkflowSuffix: true,
    };
  }

  const singleExtMatch = sanitized.match(
    /^(.+?)_([0-9a-f]{6,12})\.(jpe?g|png|webp)$/i,
  );
  if (singleExtMatch) {
    const ext = /\.jpe?g$/i.test(singleExtMatch[3])
      ? 'jpg'
      : singleExtMatch[3].toLowerCase();
    return {
      cleanName: `${singleExtMatch[1]}.${ext}`,
      workflowPrefix8: singleExtMatch[2].toLowerCase().slice(0, 8),
      hadWorkflowSuffix: true,
    };
  }

  return {
    cleanName: sanitized || 'flow_image.jpg',
    workflowPrefix8: '',
    hadWorkflowSuffix: false,
  };
}

/**
 * Resolves all directories Chrome may download files into:
 * extraDirs (e.g. stagingDir), Chrome profile `download.default_directory`, and `~/Downloads`.
 */
export function resolveChromeDownloadDirs(
  profileDir?: string,
  extraDirs: string[] = [],
): string[] {
  const seen = new Set<string>();
  const dirs: string[] = [];
  const pushIfValid = (dirPath?: string) => {
    const raw = (dirPath || '').trim();
    if (!raw) return;
    const abs = path.resolve(raw);
    const key = abs.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    dirs.push(abs);
  };

  for (const d of extraDirs) pushIfValid(d);

  if (profileDir && fs.existsSync(profileDir)) {
    for (const relPref of ['Default/Preferences', 'Preferences']) {
      const prefPath = path.join(profileDir, relPref);
      try {
        if (fs.existsSync(prefPath)) {
          const parsed = JSON.parse(fs.readFileSync(prefPath, 'utf-8')) as {
            download?: { default_directory?: string };
          };
          const dlDir = parsed?.download?.default_directory;
          if (dlDir) pushIfValid(dlDir);
        }
      } catch {
        // Ignore malformed Preferences files
      }
    }
  }

  pushIfValid(path.join(os.homedir(), 'Downloads'));
  return dirs;
}

export interface BrowserTrackedDownload {
  guid: string;
  url: string;
  suggestedFilename: string;
  normalized: NormalizedFlowDownloadName;
  state: 'in_progress' | 'completed' | 'canceled';
  receivedBytes: number;
  totalBytes: number;
  filePath?: string;
  startedAt: number;
  completedAt?: number;
}

export interface BrowserDownloadSessionController {
  tracked: Map<string, BrowserTrackedDownload>;
  getActiveCount: () => number;
  getCompletedSince: (sinceMs: number) => BrowserTrackedDownload[];
  setDenyBehavior: () => Promise<void>;
  detach: () => Promise<void>;
}

@Injectable()
export class FlowUpscaleDownloaderSubservice {
  private readonly logger = new Logger(FlowUpscaleDownloaderSubservice.name);

  constructor(
    private readonly nav: FlowNavigationSubservice,
    @Optional() private readonly selectors?: SelectorRegistryService,
  ) {}

  resolveSafeDownloadPath(dir: string, suggestedName: string): string {
    const cleanName = suggestedName.replace(/[<>:"/\\|?*]+/g, '_');
    let candidate = path.join(dir, cleanName);
    if (!fs.existsSync(candidate)) return candidate;

    const ext = path.extname(cleanName);
    const base = path.basename(cleanName, ext);
    let idx = 2;
    while (fs.existsSync(candidate)) {
      candidate = path.join(dir, `${base}_(${idx++})${ext}`);
    }
    return candidate;
  }

  snapshotDirectory(
    dir: string,
  ): Map<string, { size: number; mtimeMs: number }> {
    const map = new Map<string, { size: number; mtimeMs: number }>();
    try {
      if (!fs.existsSync(dir)) return map;
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const full = path.join(dir, entry.name);
        const st = fs.statSync(full);
        map.set(entry.name, { size: st.size, mtimeMs: st.mtimeMs });
      }
    } catch {
      // Bỏ qua lỗi đọc thư mục tạm thời
    }
    return map;
  }

  hasActiveTempDownloads(dir: string): boolean {
    try {
      if (!dir || !fs.existsSync(dir)) return false;
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      return entries.some(
        (e) => e.isFile() && /\.(crdownload|part|tmp)$/i.test(e.name),
      );
    } catch {
      return false;
    }
  }

  detectNewCompletedImageInDir(
    dir: string,
    before: Map<string, { size: number; mtimeMs: number }>,
  ): string | null {
    try {
      if (!fs.existsSync(dir)) return null;
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      const hasInProgress = entries.some(
        (e) => e.isFile() && /\.(crdownload|part|tmp)$/i.test(e.name),
      );
      if (hasInProgress) return null;

      for (const entry of entries) {
        if (!entry.isFile()) continue;
        if (!/\.(jpe?g|png|webp|avif)$/i.test(entry.name)) continue;
        const full = path.join(dir, entry.name);
        const st = fs.statSync(full);
        if (st.size <= 0) continue;
        const prev = before.get(entry.name);
        if (!prev || st.mtimeMs > prev.mtimeMs + 100 || st.size !== prev.size) {
          return entry.name;
        }
      }
    } catch {
      // Bỏ qua lỗi stat tạm thời
    }
    return null;
  }

  doesFilenameMatchImage(
    fileName: string,
    imageName: string,
    targetRes: '1K' | '2K' | '4K' = '2K',
  ): boolean {
    const clean = (imageName || '').trim().toLowerCase();
    if (!clean || clean === 'ảnh hiện tại' || clean === 'flow_image') {
      return false;
    }
    const noExt = clean.replace(/\.(jpe?g|png|webp|avif)$/i, '');
    const f = (fileName || '').trim().toLowerCase();
    if (!f || /\.(crdownload|part|tmp)$/i.test(f)) return false;
    if (!/\.(jpe?g|png|webp|avif)$/i.test(f)) return false;

    const matchesPrefix =
      f.startsWith(`${clean}_`) ||
      f.startsWith(`${noExt}_`) ||
      f.startsWith(`${noExt}.`);
    if (!matchesPrefix) return false;

    if (targetRes === '2K' || targetRes === '4K') {
      const resRe = new RegExp(`_${targetRes}(?:\\s*\\(\\d+\\))?\\.`, 'i');
      return resRe.test(f);
    }
    return (
      /_1k(?:\s*\(\d+\))?\./i.test(f) ||
      (!/_2k(?:\s*\(\d+\))?\./i.test(f) && !/_4k(?:\s*\(\d+\))?\./i.test(f))
    );
  }

  findDownloadedFileName(
    downloadsDir: string,
    imageName: string,
    targetRes: '1K' | '2K' | '4K' = '2K',
  ): string | null {
    try {
      if (!downloadsDir || !fs.existsSync(downloadsDir)) return null;
      const entries = fs.readdirSync(downloadsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        if (!this.doesFilenameMatchImage(entry.name, imageName, targetRes)) {
          continue;
        }
        const full = path.join(downloadsDir, entry.name);
        const st = fs.statSync(full);
        if (st.size > 10 * 1024) {
          return entry.name;
        }
      }
    } catch {
      // Bỏ qua lỗi đọc thư mục tạm thời
    }
    return null;
  }

  hasDownloaded2KFile(
    downloadsDir: string,
    imageName: string,
    targetRes: '1K' | '2K' | '4K' = '2K',
  ): boolean {
    return !!this.findDownloadedFileName(downloadsDir, imageName, targetRes);
  }

  async trigger4KFallbackOnCurrentEditor(page: Page,
    cdp: any,
    imageName: string,
    watchDir: string, host?: FlowHostCallbacks): Promise<{ ok: boolean; alreadySaved: boolean; savedFileName: string; reason: string }> {
    const UPSCALE_START_RE =
      /Đang tăng độ phân giải|tải xuống sẽ tự động bắt đầu|tự động bắt đầu|Upscaling your image|download will start automatically|starting download/i;
    const UPSCALE_ERROR_RE =
      /Không tăng được độ phân giải|không thể tăng độ phân giải|không thể tải|đã xảy ra lỗi|sự cố|quá tải|unable to upscale|couldn't upscale|failed to upscale|cannot upscale|failed to download|too many/i;

    const clickSafely = async (locator: Locator) => {
    try {
        await locator.click({ timeout: 2500 });
      } catch {
        await this.nav.dismissFlowSnackbarViaJs(page, (host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), host!);
    try {
          await locator.click({ force: true, timeout: 2500 });
        } catch {
          await locator.evaluate((el: HTMLElement) => el.click());
        }
      }
    };

    let reason = 'Google Flow không phản hồi khi nâng 4K';

    try {
      await this.nav.closeFloatingMenusIfOpen(page);
      await this.nav.dismissFlowSnackbarViaJs(page, (host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), host!);

      let downloadBtn = await this.nav.findEditorDownloadButton(page);
      if (!downloadBtn) {
        await this.nav.waitForEditorHeaderReady(page, (host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), 5000, host!);
        downloadBtn = await this.nav.findEditorDownloadButton(page);
      }
      if (!downloadBtn) {
        return {
          ok: false,
          alreadySaved: false,
          savedFileName: '',
          reason: 'Không tìm thấy nút Tải xuống khi xuất 4K',
        };
      }

      await clickSafely(downloadBtn);
      await host?.interruptibleSleep((host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), 350);

      const menuPanel = page
        .locator(
          '.cdk-overlay-container .flow-menu-panel, .cdk-overlay-container .mat-mdc-menu-panel, .cdk-overlay-container [role="menu"]',
        )
        .first();
      await menuPanel.waitFor({ state: 'visible', timeout: 4000 });

      const option4K = page
        .locator(
          '.cdk-overlay-container flow-menu-item, .cdk-overlay-container [role="menuitem"], .cdk-overlay-container .mat-mdc-menu-item, .cdk-overlay-container button',
        )
        .filter({ hasText: /\b4K\b/i })
        .first();

      if (!(await option4K.isVisible().catch(() => false))) {
        const parentItem = page
          .locator(
            '.cdk-overlay-container flow-menu-item, .cdk-overlay-container [role="menuitem"], .cdk-overlay-container .mat-mdc-menu-item',
          )
          .filter({ hasText: /Tải xuống|Download/i })
          .first();
        if (await parentItem.isVisible().catch(() => false)) {
          await parentItem.hover().catch(() => undefined);
          await host?.interruptibleSleep((host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), 400);
          if (!(await option4K.isVisible().catch(() => false))) {
            await clickSafely(parentItem);
            await host?.interruptibleSleep((host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), 400);
          }
        }
      }

      const isVisible4K = await option4K.isVisible().catch(() => false);
      const isDisabled4K = isVisible4K
        ? await option4K
            .evaluate((el) => {
              const ariaDis = el.getAttribute('aria-disabled');
              const cls = (el.className || '').toString().toLowerCase();
              return (
                el.hasAttribute('disabled') ||
                ariaDis === 'true' ||
                cls.includes('disabled')
              );
            })
            .catch(() => false)
        : false;

      if (!isVisible4K || isDisabled4K) {
        await this.nav.closeFloatingMenusIfOpen(page);
        return {
          ok: false,
          alreadySaved: false,
          savedFileName: '',
          reason: 'Tùy chọn 4K không khả dụng hoặc đang bị khóa trên menu',
        };
      }

      let downloadStarted4K = false;
      let startedFile4K = '';

      const onPwDownload = (dl: any) => {
        const fname =
          typeof dl.suggestedFilename === 'function'
            ? dl.suggestedFilename()
            : '';
        if (this.doesFilenameMatchImage(fname, imageName, '4K')) {
          downloadStarted4K = true;
          startedFile4K = fname;
        }
      };
      const onCdpWillBegin = (params: { suggestedFilename?: string }) => {
        if (
          params?.suggestedFilename &&
          this.doesFilenameMatchImage(params.suggestedFilename, imageName, '4K')
        ) {
          downloadStarted4K = true;
          startedFile4K = params.suggestedFilename;
        }
      };

      page.on('download', onPwDownload);
      cdp.on('Browser.downloadWillBegin', onCdpWillBegin);

      let sawStart = false;
      let sawErr = false;

    try {
        await clickSafely(option4K);

        // Pha 1 (tối đa 5s)
        const p1Deadline = Date.now() + 5000;
        while (Date.now() < p1Deadline) {
          await host?.checkPauseOrStop((host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }));
          const diskFile = this.findDownloadedFileName(
            watchDir,
            imageName,
            '4K',
          );
          if (downloadStarted4K || diskFile) {
            await this.nav.dismissFlowSnackbarViaJs(page, (host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), host!);
            return {
              ok: true,
              alreadySaved: !!diskFile,
              savedFileName: diskFile || startedFile4K,
              reason: '',
            };
          }

          const snack = await this.nav.readFlowSnackbarState(page);
          if (
            (snack.text && UPSCALE_ERROR_RE.test(snack.text)) ||
            (snack.hasErrorIcon && !UPSCALE_START_RE.test(snack.text))
          ) {
            reason = snack.text || 'Không tăng được độ phân giải 4K!';
            sawErr = true;
            break;
          }
          if (snack.text && UPSCALE_START_RE.test(snack.text)) {
            sawStart = true;
            break;
          }
          await host?.interruptibleSleep((host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), 200);
        }

        // Pha 2 (3500ms xác nhận 4K không bị báo lỗi đỏ)
        if (sawStart && !sawErr) {
          const p2Deadline = Date.now() + 3500;
          while (Date.now() < p2Deadline) {
            await host?.checkPauseOrStop((host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }));

            const snack = await this.nav.readFlowSnackbarState(page);
            if (
              (snack.text && UPSCALE_ERROR_RE.test(snack.text)) ||
              (snack.hasErrorIcon && !UPSCALE_START_RE.test(snack.text))
            ) {
              reason = snack.text || 'Không tăng được độ phân giải 4K!';
              sawErr = true;
              break;
            }

            const diskFile = this.findDownloadedFileName(
              watchDir,
              imageName,
              '4K',
            );
            if (downloadStarted4K || diskFile) {
              await this.nav.dismissFlowSnackbarViaJs(page, (host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), host!);
              return {
                ok: true,
                alreadySaved: !!diskFile,
                savedFileName: diskFile || startedFile4K,
                reason: '',
              };
            }

            await host?.interruptibleSleep((host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), 250);
          }

          if (!sawErr) {
            await this.nav.dismissFlowSnackbarViaJs(page, (host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), host!);
            const diskFile = this.findDownloadedFileName(
              watchDir,
              imageName,
              '4K',
            );
            return {
              ok: true,
              alreadySaved: !!diskFile,
              savedFileName: diskFile || startedFile4K,
              reason: '',
            };
          }
        }
      } finally {
        page.off('download', onPwDownload);
        cdp.off('Browser.downloadWillBegin', onCdpWillBegin);
      }
    } catch (err) {
      if (
        (host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }).stopped ||
        (err instanceof Error && err.message === '__STOPPED__')
      ) {
        throw err;
      }
      reason = err instanceof Error ? err.message : String(err);
    }

    await this.nav.closeFloatingMenusIfOpen(page);
    return { ok: false, alreadySaved: false, savedFileName: '', reason };
  }

  async download1KFallbackOnCurrentEditor(page: Page,
    cdp: any,
    imageName: string,
    customSaveDir: string,
    watchDir: string, host?: FlowHostCallbacks): Promise<{ ok: boolean; savedFileName: string }> {
    const clean = (imageName || '').trim().toLowerCase();
    const noExt = clean.replace(/\.(jpe?g|png|webp|avif)$/i, '');

    const is1KFileMatch = (fname: string): boolean => {
      const f = (fname || '').trim().toLowerCase();
      if (!f || /\.(crdownload|part|tmp)$/i.test(f)) return false;
      if (!/\.(jpe?g|png|webp|avif)$/i.test(f)) return false;
      if (/(_2k|_4k)(?:\s*\(\d+\))?\./i.test(f)) return false;
      if (!noExt) return true;
      return (
        f.startsWith(`${clean}_`) ||
        f.startsWith(`${noExt}_`) ||
        f.startsWith(`${noExt}.`) ||
        f.includes(noExt)
      );
    };

    const clickSafely = async (locator: Locator) => {
    try {
        await locator.click({ timeout: 2500 });
      } catch {
        await this.nav.dismissFlowSnackbarViaJs(page, (host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), host!);
    try {
          await locator.click({ force: true, timeout: 2500 });
        } catch {
          await locator.evaluate((el: HTMLElement) => el.click());
        }
      }
    };

    try {
      await this.nav.closeFloatingMenusIfOpen(page);
      await this.nav.dismissFlowSnackbarViaJs(page, (host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), host!);

      let downloadBtn = await this.nav.findEditorDownloadButton(page);
      if (!downloadBtn) {
        await this.nav.waitForEditorHeaderReady(page, (host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), 5000, host!);
        downloadBtn = await this.nav.findEditorDownloadButton(page);
      }
      if (!downloadBtn) {
        return { ok: false, savedFileName: '' };
      }

      const beforeSnapshot = this.snapshotDirectory(watchDir);

      let pwSavedFile = '';
      let suggestedName = '';

      const onPwDownload = (dl: any) => {
        const sug =
          typeof dl.suggestedFilename === 'function'
            ? dl.suggestedFilename()
            : '';
        if (!sug || /(_2k|_4k)(?:\s*\(\d+\))?\./i.test(sug)) return;
        suggestedName = sug;
        if (customSaveDir) {
          const targetPath = this.resolveSafeDownloadPath(customSaveDir, sug);
          Promise.resolve(dl.saveAs(targetPath))
            .then(() => {
              pwSavedFile = path.basename(targetPath);
            })
            .catch(() => undefined);
        } else {
          Promise.resolve(typeof dl.path === 'function' ? dl.path() : null)
            .then((savedPath) => {
              if (savedPath) {
                pwSavedFile = path.basename(savedPath) || sug;
              }
            })
            .catch(() => undefined);
        }
      };

      const onCdpWillBegin = (params: { suggestedFilename?: string }) => {
        const sug = params?.suggestedFilename || '';
        if (sug && !/(_2k|_4k)(?:\s*\(\d+\))?\./i.test(sug)) {
          suggestedName = sug;
        }
      };

      page.on('download', onPwDownload);
      cdp.on('Browser.downloadWillBegin', onCdpWillBegin);

    try {
        await clickSafely(downloadBtn);
        await host?.interruptibleSleep((host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), 350);

        const menuPanel = page
          .locator(
            '.cdk-overlay-container .flow-menu-panel, .cdk-overlay-container .mat-mdc-menu-panel, .cdk-overlay-container [role="menu"]',
          )
          .first();
        await menuPanel.waitFor({ state: 'visible', timeout: 4000 });

        const option1K = page
          .locator(
            '.cdk-overlay-container flow-menu-item, .cdk-overlay-container [role="menuitem"], .cdk-overlay-container .mat-mdc-menu-item, .cdk-overlay-container button',
          )
          .filter({ hasText: /\b1K\b|Kích thước gốc|Original/i })
          .first();

        if (!(await option1K.isVisible().catch(() => false))) {
          const parentItem = page
            .locator(
              '.cdk-overlay-container flow-menu-item, .cdk-overlay-container [role="menuitem"], .cdk-overlay-container .mat-mdc-menu-item',
            )
            .filter({ hasText: /Tải xuống|Download/i })
            .first();
          if (await parentItem.isVisible().catch(() => false)) {
            await parentItem.hover().catch(() => undefined);
            await host?.interruptibleSleep((host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), 400);
            if (!(await option1K.isVisible().catch(() => false))) {
              await clickSafely(parentItem);
              await host?.interruptibleSleep((host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), 400);
            }
          }
        }

        if (!(await option1K.isVisible().catch(() => false))) {
          await this.nav.closeFloatingMenusIfOpen(page);
          return { ok: false, savedFileName: '' };
        }

        await clickSafely(option1K);

        const deadline = Date.now() + 25000;
        while (Date.now() < deadline) {
          await host?.checkPauseOrStop((host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }));

          if (pwSavedFile) {
            return { ok: true, savedFileName: pwSavedFile };
          }

          if (fs.existsSync(watchDir)) {
            const entries = fs.readdirSync(watchDir, { withFileTypes: true });
            for (const entry of entries) {
              if (!entry.isFile()) continue;
              if (!is1KFileMatch(entry.name)) continue;

              const full = path.join(watchDir, entry.name);
              const st = fs.statSync(full);
              if (st.size <= 5 * 1024) continue;

              const prev = beforeSnapshot.get(entry.name);
              if (
                !prev ||
                st.mtimeMs > prev.mtimeMs + 100 ||
                st.size !== prev.size
              ) {
                return { ok: true, savedFileName: entry.name };
              }
            }
          }

          await host?.interruptibleSleep((host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), 400);
        }

        if (suggestedName && !pwSavedFile) {
          const fallbackPath = path.join(watchDir, suggestedName);
          if (
            fs.existsSync(fallbackPath) &&
            fs.statSync(fallbackPath).size > 5 * 1024
          ) {
            return { ok: true, savedFileName: suggestedName };
          }
        }
      } finally {
        page.off('download', onPwDownload);
        cdp.off('Browser.downloadWillBegin', onCdpWillBegin);
      }
    } catch (err) {
      if (
        (host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }).stopped ||
        (err instanceof Error && err.message === '__STOPPED__')
      ) {
        throw err;
      }
    }

    return { ok: false, savedFileName: '' };
  }

  async triggerEditorDownloadWithRetry(page: Page,
    cdp: any,
    imageName: string,
    resolution: '1K' | '2K' | '4K',
    watchDir: string,
    refreshCount: number,
    onlyAiGenerated: boolean,
    onBeforeReload: () => Promise<void>,
    maxRefreshRounds = 2,
    options?: { keepSnackbarOpen?: boolean; phase2WindowMs?: number }, host?: FlowHostCallbacks): Promise<
    | { status: 'triggered'; reloaded: boolean; alreadySaved: boolean }
    | { status: 'skipped_no_2k'; reloaded: boolean }
    | { status: 'failed'; reloaded: boolean; reason: string }
  > {
    const keepSnackbarOpen = Boolean(options?.keepSnackbarOpen);
    const phase2WindowMs = options?.phase2WindowMs ?? 1800;
    const UPSCALE_START_RE =
      /Đang tăng độ phân giải|tải xuống sẽ tự động bắt đầu|tự động bắt đầu|Upscaling your image|download will start automatically|starting download/i;
    const UPSCALE_ERROR_RE =
      /Không tăng được độ phân giải|không thể tăng độ phân giải|không thể tải|đã xảy ra lỗi|sự cố|quá tải|unable to upscale|couldn't upscale|failed to upscale|cannot upscale|failed to download|too many/i;

    let reloaded = false;

    const clickSafely = async (locator: Locator) => {
    try {
        await locator.click({ timeout: 2500 });
      } catch {
        await this.nav.dismissFlowSnackbarViaJs(page, (host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), host!);
    try {
          await locator.click({ force: true, timeout: 2500 });
        } catch {
          await locator.evaluate((el: HTMLElement) => el.click());
        }
      }
    };

    for (let round = 0; round <= maxRefreshRounds; round++) {
      await host?.checkPauseOrStop((host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }));
      let errorMsg = `Hết thời gian chờ phản hồi tải ${resolution} từ Google Flow`;

    try {
        await this.nav.closeFloatingMenusIfOpen(page);
        await this.nav.dismissFlowSnackbarViaJs(page, (host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), host!);

        let downloadBtn = await this.nav.findEditorDownloadButton(page);
        if (!downloadBtn) {
          await this.nav.waitForEditorHeaderReady(page, (host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), 5000, host!);
          downloadBtn = await this.nav.findEditorDownloadButton(page);
        }
        if (!downloadBtn) {
          throw new Error(
            'Không tìm thấy nút Tải xuống trên thanh công cụ header /edit/',
          );
        }

        await clickSafely(downloadBtn);
        await host?.interruptibleSleep((host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), 350);

        const menuPanel = page
          .locator(
            '.cdk-overlay-container .flow-menu-panel, .cdk-overlay-container .mat-mdc-menu-panel, .cdk-overlay-container [role="menu"]',
          )
          .first();
        await menuPanel.waitFor({ state: 'visible', timeout: 4000 });

        const resRegex = new RegExp(`\\b${resolution}\\b`, 'i');
        const resOption = page
          .locator(
            '.cdk-overlay-container flow-menu-item, .cdk-overlay-container [role="menuitem"], .cdk-overlay-container .mat-mdc-menu-item, .cdk-overlay-container button',
          )
          .filter({ hasText: resRegex })
          .first();

        if (!(await resOption.isVisible().catch(() => false))) {
          const parentItem = page
            .locator(
              '.cdk-overlay-container flow-menu-item, .cdk-overlay-container [role="menuitem"], .cdk-overlay-container .mat-mdc-menu-item',
            )
            .filter({ hasText: /Tải xuống|Download/i })
            .first();
          if (await parentItem.isVisible().catch(() => false)) {
            await parentItem.hover().catch(() => undefined);
            await host?.interruptibleSleep((host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), 400);
            if (!(await resOption.isVisible().catch(() => false))) {
              await clickSafely(parentItem);
              await host?.interruptibleSleep((host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), 400);
            }
          }
        }

        const isOptionVisible = await resOption.isVisible().catch(() => false);
        const isOptionDisabled = isOptionVisible
          ? await resOption
              .evaluate((el) => {
                const ariaDis = el.getAttribute('aria-disabled');
                const cls = (el.className || '').toString().toLowerCase();
                return (
                  el.hasAttribute('disabled') ||
                  ariaDis === 'true' ||
                  cls.includes('disabled')
                );
              })
              .catch(() => false)
          : false;

        if (!isOptionVisible || isOptionDisabled) {
          await this.nav.closeFloatingMenusIfOpen(page);
          if (onlyAiGenerated || resolution !== '1K') {
            return { status: 'skipped_no_2k', reloaded };
          }
          throw new Error(`Không thấy tùy chọn ${resolution} khả dụng trong menu`);
        }

        let thisImageDownloadStarted = false;
        const pwDownloadHandler = (dl: any) => {
          const fname =
            typeof dl.suggestedFilename === 'function'
              ? dl.suggestedFilename()
              : '';
          if (this.doesFilenameMatchImage(fname, imageName, resolution)) {
            thisImageDownloadStarted = true;
          }
        };
        const cdpWillBeginHandler = (params: { suggestedFilename?: string }) => {
          if (
            params?.suggestedFilename &&
            this.doesFilenameMatchImage(
              params.suggestedFilename,
              imageName,
              resolution,
            )
          ) {
            thisImageDownloadStarted = true;
          }
        };

        page.on('download', pwDownloadHandler);
        cdp.on('Browser.downloadWillBegin', cdpWillBeginHandler);

        let sawUpscaleStart = false;
        let sawError = false;

    try {
          await clickSafely(resOption);

          // Pha 1 (tối đa 5s): Chờ download nổ ngay hoặc snackbar hiện thông báo bắt đầu / lỗi
          const phase1Deadline = Date.now() + 5000;
          while (Date.now() < phase1Deadline) {
            await host?.checkPauseOrStop((host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }));

            if (
              thisImageDownloadStarted ||
              this.hasDownloaded2KFile(watchDir, imageName, resolution)
            ) {
              const alreadySaved =
                this.hasDownloaded2KFile(watchDir, imageName, resolution) &&
                !this.hasActiveTempDownloads(watchDir);
              if (!keepSnackbarOpen || alreadySaved) {
                await this.nav.dismissFlowSnackbarViaJs(page, (host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), host!);
              }
              return {
                status: 'triggered',
                reloaded,
                alreadySaved,
              };
            }

            const snack = await this.nav.readFlowSnackbarState(page);
            if (
              (snack.text && UPSCALE_ERROR_RE.test(snack.text)) ||
              (snack.hasErrorIcon && !UPSCALE_START_RE.test(snack.text))
            ) {
              errorMsg = snack.text || 'Không tăng được độ phân giải!';
              sawError = true;
              break;
            }

            if (snack.text && UPSCALE_START_RE.test(snack.text)) {
              sawUpscaleStart = true;
              break;
            }

            await host?.interruptibleSleep((host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), 200);
          }

          // Nếu Chế độ 2 giữ snackbar: trả về ngay khi thấy "Đang tăng độ phân giải..." để vòng chờ bên ngoài tự theo dõi 100%
          if (sawUpscaleStart && !sawError && keepSnackbarOpen) {
            return {
              status: 'triggered',
              reloaded,
              alreadySaved: false,
            };
          }

          // Pha 2 (Chế độ 1): GIỮ snackbar thêm phase2WindowMs (1500-2000ms) để bắt dính lỗi nhanh rồi mới đóng
          if (sawUpscaleStart && !sawError) {
            const phase2Deadline = Date.now() + phase2WindowMs;
            while (Date.now() < phase2Deadline) {
              await host?.checkPauseOrStop((host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }));

              const snack = await this.nav.readFlowSnackbarState(page);
              if (
                (snack.text && UPSCALE_ERROR_RE.test(snack.text)) ||
                (snack.hasErrorIcon && !UPSCALE_START_RE.test(snack.text))
              ) {
                errorMsg = snack.text || 'Không tăng được độ phân giải!';
                sawError = true;
                break;
              }

              if (
                thisImageDownloadStarted ||
                this.hasDownloaded2KFile(watchDir, imageName, resolution)
              ) {
                await this.nav.dismissFlowSnackbarViaJs(page, (host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), host!);
                return {
                  status: 'triggered',
                  reloaded,
                  alreadySaved:
                    this.hasDownloaded2KFile(watchDir, imageName, resolution) &&
                    !this.hasActiveTempDownloads(watchDir),
                };
              }

              await host?.interruptibleSleep((host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), 250);
            }

            if (!sawError) {
              await this.nav.dismissFlowSnackbarViaJs(page, (host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), host!);
              return {
                status: 'triggered',
                reloaded,
                alreadySaved:
                  this.hasDownloaded2KFile(watchDir, imageName, resolution) &&
                  !this.hasActiveTempDownloads(watchDir),
              };
            }
          }
        } finally {
          page.off('download', pwDownloadHandler);
          cdp.off('Browser.downloadWillBegin', cdpWillBeginHandler);
        }
      } catch (err) {
        if (
          (host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }).stopped ||
          (err instanceof Error && err.message === '__STOPPED__')
        ) {
          throw err;
        }
        errorMsg = err instanceof Error ? err.message : String(err);
      }

      await this.nav.closeFloatingMenusIfOpen(page);
      host?.addLog(
        'task2',
        'warn',
        `Google Flow báo "${errorMsg}" tại ${imageName}.`,
      );

      if (round >= maxRefreshRounds) {
        return { status: 'failed', reloaded, reason: errorMsg };
      }

      await onBeforeReload();

      const retryRound = round + 1;
      host?.setTask2Step?.(`Lỗi "${errorMsg}" tại "${imageName}" — Đang Refresh ${refreshCount} lần (đợt ${retryRound}/${maxRefreshRounds})...`);
      host?.addLog(
        'task2',
        'warn',
        `Đang tự động Refresh trang ${refreshCount} lần tại "${imageName}" để tải lại (đợt ${retryRound}/${maxRefreshRounds})...`,
      );

      for (let r = 1; r <= refreshCount; r++) {
        await host?.checkPauseOrStop((host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }));
        await page
          .reload({ waitUntil: 'domcontentloaded', timeout: 30000 })
          .catch(() => undefined);
        reloaded = true;
        await host?.interruptibleSleep((host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), 2000);
      }

      await this.nav.waitForEditorHeaderReady(page, (host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), 10000, host!);
      await host?.interruptibleSleep((host?.getTask2Ctrl?.() ?? { paused: false, stopped: false, resumeResolver: null }), 2500);
    }

    return {
      status: 'failed',
      reloaded,
      reason: `Thất bại sau ${maxRefreshRounds} đợt Refresh`,
    };
  }

  async verifyDownloadedImageWithSharp(
    filePath: string,
    minWidth = 1600,
  ): Promise<{ ok: boolean; width: number; height: number; reason?: string }> {
    try {
      const buf = await fs.promises.readFile(filePath);
      const meta = await sharp(buf, { failOn: 'none' }).metadata();
      const orient = meta.orientation || 1;
      const w = orient >= 5 && orient <= 8 ? meta.height || 0 : meta.width || 0;
      const h = orient >= 5 && orient <= 8 ? meta.width || 0 : meta.height || 0;
      if (!w || !h) {
        return {
          ok: false,
          width: w,
          height: h,
          reason: 'Không đọc được kích thước ảnh',
        };
      }
      if (w < minWidth) {
        return {
          ok: false,
          width: w,
          height: h,
          reason: `Chiều ngang ${w}px nhỏ hơn ngưỡng ${minWidth}px`,
        };
      }
      return { ok: true, width: w, height: h };
    } catch (err) {
      return {
        ok: false,
        width: 0,
        height: 0,
        reason: err instanceof Error ? err.message : String(err),
      };
    }
  }

  normalizeAsbUrlToMasterS0(rawUrl: string): string {
    let targetUrl = (rawUrl || '').trim();
    if (!targetUrl) return '';
    if (/=s\d+(?:-[a-z0-9_-]+)*/i.test(targetUrl)) {
      targetUrl = targetUrl.replace(/=s\d+(?:-[a-z0-9_-]+)*(?=[&#?]|$)/i, '=s0');
    } else if (/=w\d+[^/?&#]*/i.test(targetUrl)) {
      targetUrl = targetUrl.replace(/=w\d+[^/?&#]*(?=[&#?]|$)/i, '=s0');
    } else if (/\/asb\//i.test(targetUrl) && !/=s0\b/i.test(targetUrl)) {
      targetUrl = `${targetUrl}=s0`;
    }
    return targetUrl;
  }

  /**
   * Attaches download tracking at both Browser-level CDP (`browser.target().createCDPSession()`)
   * and Playwright `page.on('download')` so real Chrome 9222 downloads and headless mocks
   * are both captured with exact filenames & states.
   */
  async attachBrowserDownloadSession(
    browser: Browser | null | undefined,
    page: Page,
    stagingDir: string,
  ): Promise<BrowserDownloadSessionController> {
    await fs.promises.mkdir(stagingDir, { recursive: true }).catch(() => undefined);
    const tracked = new Map<string, BrowserTrackedDownload>();
    const sessionsToDetach: Array<{ detach: () => Promise<void>; send: (m: string, p?: any) => Promise<any>; off?: (e: string, fn: any) => void }> = [];

    const onWillBegin = (ev: {
      guid?: string;
      url?: string;
      suggestedFilename?: string;
    }) => {
      const guid = ev?.guid || `cdp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const suggested = ev?.suggestedFilename || 'flow_image.jpg';
      tracked.set(guid, {
        guid,
        url: ev?.url || '',
        suggestedFilename: suggested,
        normalized: normalizeFlowDownloadedFilename(suggested),
        state: 'in_progress',
        receivedBytes: 0,
        totalBytes: 0,
        startedAt: Date.now(),
      });
    };

    const onProgress = (ev: {
      guid?: string;
      receivedBytes?: number;
      totalBytes?: number;
      state?: string;
      filePath?: string;
    }) => {
      if (!ev?.guid) return;
      const existing = tracked.get(ev.guid);
      if (!existing) return;
      existing.receivedBytes = Number(ev.receivedBytes ?? existing.receivedBytes);
      existing.totalBytes = Number(ev.totalBytes ?? existing.totalBytes);
      if (ev.filePath) {
        existing.filePath = ev.filePath;
      }
      if (ev.state === 'completed') {
        if (!existing.filePath) {
          const fallbackStagePath = path.join(stagingDir, existing.suggestedFilename);
          if (fs.existsSync(fallbackStagePath)) {
            existing.filePath = fallbackStagePath;
          }
        }
        existing.state = 'completed';
        existing.completedAt = Date.now();
      } else if (ev.state === 'canceled' || ev.state === 'interrupted') {
        existing.state = 'canceled';
        existing.completedAt = Date.now();
      }
    };

    const attachSession = async (sess: any) => {
      if (!sess) return;
      await sess
        .send('Browser.setDownloadBehavior', {
          behavior: 'allow',
          downloadPath: stagingDir,
          eventsEnabled: true,
        })
        .catch(() => undefined);
      if (typeof sess.on === 'function') {
        sess.on('Browser.downloadWillBegin', onWillBegin);
        sess.on('Browser.downloadProgress', onProgress);
      }
      sessionsToDetach.push(sess);
    };

    // 1. Browser Target CDP session (required by Chromium for connected CDP Chrome 9222)
    try {
      const targetFn = (browser as any)?.target;
      if (typeof targetFn === 'function') {
        const t = targetFn.call(browser);
        if (t && typeof t.createCDPSession === 'function') {
          const bCdp = await t.createCDPSession();
          await attachSession(bCdp);
        }
      } else if (typeof (browser as any)?.newBrowserCDPSession === 'function') {
        const bCdp = await (browser as any).newBrowserCDPSession();
        await attachSession(bCdp);
      }
    } catch {
      // Fallback to page-level CDP session below
    }

    // 2. Page-level CDP fallback
    if (sessionsToDetach.length === 0) {
      try {
        const pCdp = await page.context().newCDPSession(page);
        await attachSession(pCdp);
      } catch {
        // Ignore if mock browser has no CDP
      }
    }

    // 3. Playwright `page.on('download')` listener (guarantees suggestedFilename + staging path)
    const onPlaywrightDownload = (dl: any) => {
      const suggested =
        (typeof dl.suggestedFilename === 'function' ? dl.suggestedFilename() : '') ||
        `flow_${Date.now()}.jpg`;
      const guid = `pw_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const entry: BrowserTrackedDownload = {
        guid,
        url: typeof dl.url === 'function' ? dl.url() : '',
        suggestedFilename: suggested,
        normalized: normalizeFlowDownloadedFilename(suggested),
        state: 'in_progress',
        receivedBytes: 0,
        totalBytes: 0,
        startedAt: Date.now(),
      };
      tracked.set(guid, entry);

      const safeFile = path.join(
        stagingDir,
        this.resolveSafeDownloadNameInDir(stagingDir, suggested),
      );
      const tmpTarget = `${safeFile}.crdownload_${guid}`;
      Promise.resolve(dl.saveAs(tmpTarget))
        .then(async () => {
          if (fs.existsSync(tmpTarget)) {
            await fs.promises.rename(tmpTarget, safeFile).catch(async () => {
              await fs.promises.copyFile(tmpTarget, safeFile);
              await fs.promises.unlink(tmpTarget).catch(() => undefined);
            });
            const st = await fs.promises.stat(safeFile).catch(() => null);
            entry.filePath = safeFile;
            entry.receivedBytes = st?.size || 0;
            entry.totalBytes = st?.size || 0;
            entry.state = 'completed';
            entry.completedAt = Date.now();
          } else {
            entry.state = 'canceled';
            entry.completedAt = Date.now();
          }
        })
        .catch(() => {
          entry.state = 'canceled';
          entry.completedAt = Date.now();
        });
    };
    page.on('download', onPlaywrightDownload);

    return {
      tracked,
      getActiveCount: () => {
        let active = 0;
        for (const t of tracked.values()) {
          if (t.state === 'in_progress') active += 1;
        }
        return active;
      },
      getCompletedSince: (sinceMs: number) =>
        Array.from(tracked.values()).filter(
          (t) => t.state === 'completed' && t.startedAt >= sinceMs - 5000,
        ),
      setDenyBehavior: async () => {
        for (const s of sessionsToDetach) {
          await s
            .send('Browser.setDownloadBehavior', { behavior: 'deny' })
            .catch(() => undefined);
        }
      },
      detach: async () => {
        page.off('download', onPlaywrightDownload);
        for (const s of sessionsToDetach) {
          if (typeof s.off === 'function') {
            s.off('Browser.downloadWillBegin', onWillBegin);
            s.off('Browser.downloadProgress', onProgress);
          }
          await s
            .send('Browser.setDownloadBehavior', { behavior: 'default' })
            .catch(() => undefined);
          await s.detach().catch(() => undefined);
        }
      },
    };
  }

  private resolveSafeDownloadNameInDir(dir: string, suggestedName: string): string {
    const cleanName = path.basename(suggestedName || 'flow_image.jpg').replace(/[<>:"/\\|?*]+/g, '_');
    if (!fs.existsSync(path.join(dir, cleanName))) return cleanName;
    const ext = path.extname(cleanName) || '.jpg';
    const stem = path.basename(cleanName, ext);
    let idx = 2;
    while (fs.existsSync(path.join(dir, `${stem}_(${idx})${ext}`))) {
      idx += 1;
    }
    return `${stem}_(${idx})${ext}`;
  }

  async finalizeImageBufferToCleanJpg(
    rawBuffer: Buffer,
    targetOutPath: string,
    options?: { targetResolution?: '1K' | '2K' | '4K'; require16x9?: boolean },
  ): Promise<{ ok: boolean; width: number; height: number; reason?: string }> {
    const targetRes = options?.targetResolution || '2K';
    const minWidth = targetRes === '4K' ? 3200 : targetRes === '2K' ? 1920 : 900;
    try {
      const meta = await sharp(rawBuffer, { failOn: 'none' }).metadata();
      const orient = meta.orientation || 1;
      const w = orient >= 5 && orient <= 8 ? meta.height || 0 : meta.width || 0;
      const h = orient >= 5 && orient <= 8 ? meta.width || 0 : meta.height || 0;
      if (!w || !h) {
        return { ok: false, width: w, height: h, reason: 'Không đọc được kích thước ảnh' };
      }
      if (w < minWidth) {
        return {
          ok: false,
          width: w,
          height: h,
          reason: `Chiều ngang ${w}px nhỏ hơn chuẩn ${targetRes} (${minWidth}px)`,
        };
      }
      if (options?.require16x9 && h > 0 && w / h < 1.2) {
        return {
          ok: false,
          width: w,
          height: h,
          reason: `Ảnh tải về có tỷ lệ ${w}x${h} (không phải khung ngang 16:9)`,
        };
      }
      const jpgBuffer = await sharp(rawBuffer, { failOn: 'none' })
        .rotate()
        .toColorspace('srgb')
        .flatten({ background: '#ffffff' })
        .removeAlpha()
        .jpeg({ quality: 94, mozjpeg: true, chromaSubsampling: '4:4:4' })
        .toBuffer();

      await fs.promises.mkdir(path.dirname(targetOutPath), { recursive: true });
      const tmpPath = `${targetOutPath}.tmp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      await fs.promises.writeFile(tmpPath, jpgBuffer);
      await fs.promises.rename(tmpPath, targetOutPath);
      return { ok: true, width: w, height: h };
    } catch (err) {
      return {
        ok: false,
        width: 0,
        height: 0,
        reason: err instanceof Error ? err.message : 'Lỗi đọc/xử lý file ảnh',
      };
    }
  }

  /**
   * Resolves master `=s0` 2K image URL or Desktop `<canvas>` image data:
   * 1) `flow-editor-history-panel` (auto-expands if `.hidden` withheld `img.src`),
   * 2) `flow-image-editor img.read-only-image`,
   * 3) main stage `img[src*="/asb/"]`,
   * 4) Desktop `flow-image-editor canvas.canvas` export (`canvas_data_url`).
   */
  async extractMasterImageAsbUrl(
    page: Page,
    prevStepCount?: number,
  ): Promise<{
    url: string;
    source: 'history_panel' | 'read_only_image' | 'stage_img' | 'canvas_data_url' | 'none';
    canvasDataUrl?: string;
    isOriginalOnly?: boolean;
  }> {
    const scanDom = () =>
      page
        .evaluate((prevCount: number) => {
          const toMasterS0 = (rawUrl: string): string => {
            let targetUrl = (rawUrl || '').trim();
            if (!targetUrl) return '';
            if (/=s\d+(?:-[a-z0-9_-]+)*/i.test(targetUrl)) {
              targetUrl = targetUrl.replace(/=s\d+(?:-[a-z0-9_-]+)*(?=[&#?]|$)/i, '=s0');
            } else if (/=w\d+[^/?&#]*/i.test(targetUrl)) {
              targetUrl = targetUrl.replace(/=w\d+[^/?&#]*(?=[&#?]|$)/i, '=s0');
            } else if (/\/asb\//i.test(targetUrl) && !/=s0\b/i.test(targetUrl)) {
              targetUrl = `${targetUrl}=s0`;
            }
            return targetUrl;
          };

          const histPanel = document.querySelector('flow-editor-history-panel');
          let panelHiddenWithoutSrc = false;
          let isOriginalOnly = false;
          if (histPanel) {
            const isHidden = histPanel.classList.contains('hidden');
            const steps = Array.from(
              histPanel.querySelectorAll('flow-editor-history-step-image'),
            ).filter((el) => !el.querySelector('flow-error-tile'));
            if (steps.length > 0) {
              const promptSteps = steps.filter((el) =>
                Boolean(el.querySelector('flow-expandable-prompt')),
              );
              if (steps.length === 1 && promptSteps.length === 0 && prevCount === 0) {
                isOriginalOnly = true;
              }
              const selectedPromptStep = promptSteps.find(
                (el) =>
                  el.classList.contains('selected') ||
                  Boolean(el.querySelector('.selected')) ||
                  Boolean(el.closest('.selected')),
              );
              const chosenStep =
                (prevCount > 0 && steps.length > prevCount
                  ? steps[steps.length - 1]
                  : selectedPromptStep ||
                    (promptSteps.length > 0
                      ? steps[0] === promptSteps[0] &&
                        !promptSteps.includes(steps[steps.length - 1])
                        ? promptSteps[0]
                        : promptSteps[promptSteps.length - 1]
                      : steps.length >= 2
                        ? steps[steps.length - 1]
                        : steps[0])) || null;

              if (chosenStep) {
                const imgEl =
                  (chosenStep.querySelector('img[src*="/asb/"]') as HTMLImageElement | null) ||
                  (chosenStep.querySelector('img[src*="googleusercontent.com"]') as HTMLImageElement | null) ||
                  (chosenStep.querySelector('img.image') as HTMLImageElement | null) ||
                  (chosenStep.querySelector('img[data-media-id]') as HTMLImageElement | null) ||
                  (chosenStep.querySelector('img') as HTMLImageElement | null);
                const raw = imgEl ? (imgEl.currentSrc || imgEl.src || '').trim() : '';
                if (raw && (/\/asb\//i.test(raw) || /googleusercontent\.com/i.test(raw))) {
                  return {
                    url: toMasterS0(raw),
                    source: 'history_panel' as const,
                    panelHiddenWithoutSrc: false,
                    canvasDataUrl: '',
                    isOriginalOnly,
                  };
                }
                if (isHidden) {
                  panelHiddenWithoutSrc = true;
                }
              }
            } else if (isHidden) {
              panelHiddenWithoutSrc = true;
            }
          }

          const readOnlyImg = document.querySelector(
            'flow-image-editor img.read-only-image',
          ) as HTMLImageElement | null;
          const readOnlyRaw = readOnlyImg
            ? (readOnlyImg.currentSrc || readOnlyImg.src || '').trim()
            : '';
          if (readOnlyRaw && !panelHiddenWithoutSrc) {
            return {
              url: toMasterS0(readOnlyRaw),
              source: 'read_only_image' as const,
              panelHiddenWithoutSrc: false,
              canvasDataUrl: '',
              isOriginalOnly,
            };
          }

          const stageImg = Array.from(document.querySelectorAll('img')).find((im) => {
            if (
              im.closest(
                'flow-navigation-rail, flow-editor-history-panel, flow-editor-header, .cdk-overlay-container',
              )
            ) {
              return false;
            }
            const r = im.getBoundingClientRect();
            return (
              r.width >= 180 &&
              r.height >= 120 &&
              Boolean(im.currentSrc || im.src)
            );
          }) as HTMLImageElement | undefined;
          const stageRaw = stageImg
            ? (stageImg.currentSrc || stageImg.src || '').trim()
            : '';
          if (stageRaw && !panelHiddenWithoutSrc) {
            return {
              url: toMasterS0(stageRaw),
              source: 'stage_img' as const,
              panelHiddenWithoutSrc: false,
              canvasDataUrl: '',
              isOriginalOnly,
            };
          }

          let canvasDataUrl = '';
          const canvasEl = document.querySelector(
            'flow-image-editor canvas.canvas, flow-image-editor canvas',
          ) as HTMLCanvasElement | null;
          if (canvasEl && canvasEl.width > 0 && canvasEl.height > 0) {
            try {
              canvasDataUrl = canvasEl.toDataURL('image/jpeg', 0.96);
            } catch {
              canvasDataUrl = '';
            }
          }

          return {
            url: readOnlyRaw ? toMasterS0(readOnlyRaw) : stageRaw ? toMasterS0(stageRaw) : '',
            source: readOnlyRaw
              ? ('read_only_image' as const)
              : stageRaw
                ? ('stage_img' as const)
                : canvasDataUrl
                  ? ('canvas_data_url' as const)
                  : ('none' as const),
            panelHiddenWithoutSrc,
            canvasDataUrl,
            isOriginalOnly,
          };
        }, prevStepCount ?? 0)
        .catch(() => ({
          url: '',
          source: 'none' as const,
          panelHiddenWithoutSrc: false,
          canvasDataUrl: '',
          isOriginalOnly: false,
        }));

    let res = await scanDom();

    // If history panel is collapsed (.hidden) and lacked img.src, toggle `Hiện/ẩn nhật ký` cleanly once
    if (res.panelHiddenWithoutSrc) {
      await clickAngularMaterialButton(
        page,
        async (tok) =>
          page
            .evaluate((t) => {
              const btns = Array.from(
                document.querySelectorAll('button, [role="button"]'),
              ) as HTMLElement[];
              for (const b of btns) {
                const r = b.getBoundingClientRect();
                if (r.width <= 0 || r.height <= 0) continue;
                const aria = (b.getAttribute('aria-label') || '').trim();
                const icons = Array.from(
                  b.querySelectorAll('mat-icon, .mat-icon, .google-symbols'),
                )
                  .map((m) => (m.textContent || '').trim().toLowerCase())
                  .join(' ');
                if (/Hiện\/ẩn nhật ký|Show history|Hide history/i.test(aria) || /\bhistory\b/.test(icons)) {
                  b.setAttribute('data-agy-mdc-click', t);
                  return true;
                }
              }
              return false;
            }, tok)
            .catch(() => false),
      ).catch(() => undefined);
      await page.waitForTimeout(260);
      res = await scanDom();
    }

    return {
      url: res.url,
      source: res.source,
      canvasDataUrl: res.canvasDataUrl || undefined,
      isOriginalOnly: res.isOriginalOnly,
    };
  }

  async extractLatestGeneratedMasterUrl(
    page: Page,
    prevStepCount?: number,
  ): Promise<{
    url: string;
    source: 'history_panel' | 'read_only_image' | 'stage_img' | 'canvas_data_url' | 'none';
    canvasDataUrl?: string;
    isOriginalOnly?: boolean;
  }> {
    return this.extractMasterImageAsbUrl(page, prevStepCount);
  }

  /**
   * Clicks Download button (Desktop Header / Selected History Hotbar / Mobile `more_vert`)
   * and selects targetResolution (`2K` / `4K` / `1K` / `Original`) if a submenu appears.
   * Succeeds cleanly without failing if Nano Banana 3 triggers a direct download without submenu.
   */
  async triggerUiDownloadButton(
    page: Page,
    targetResolution: '1K' | '2K' | '4K' = '2K',
    ctrl?: FlowTaskController,
    host?: FlowHostCallbacks,
  ): Promise<{
    triggered: boolean;
    directNoMenu: boolean;
    layerUsed: 'desktop_ui' | 'mobile_more_menu';
  }> {
    await this.nav.closeFloatingMenusIfOpen(page);
    if (ctrl && host) {
      await this.nav.dismissFlowSnackbarViaJs(page, ctrl, host);
    }

    const isMobileMode = await page
      .evaluate(() => {
        const vw = window.innerWidth || 1280;
        const editor = document.querySelector('flow-editor-page');
        return vw <= 900 || Boolean(editor?.classList.contains('is-mobile'));
      })
      .catch(() => false);

    const layerUsed: 'desktop_ui' | 'mobile_more_menu' = isMobileMode
      ? 'mobile_more_menu'
      : 'desktop_ui';

    let uiTriggered = false;
    if (isMobileMode) {
      const moreBtn = await this.nav.findMobileMoreOptionsButton(page);
      if (moreBtn && (await moreBtn.isVisible().catch(() => false))) {
        await clickAngularMaterialButton(page, moreBtn, {
          verifyCondition: async () =>
            page
              .evaluate(() =>
                Boolean(
                  document.querySelector(
                    '.cdk-overlay-container flow-menu-item, .cdk-overlay-container .mat-mdc-menu-panel, .cdk-overlay-container [role="menu"]',
                  ),
                ),
              )
              .catch(() => false),
          verifyWaitMs: 450,
          fallbackVerifyWaitMs: 450,
        });
        await page.waitForTimeout(200);
        const dlItemClick = await clickAngularMaterialButton(
          page,
          async (tok) =>
            page
              .evaluate((t) => {
                const cleanLabel = (root: Element): string => {
                  const clone = root.cloneNode(true) as HTMLElement;
                  clone
                    .querySelectorAll(
                      'mat-icon, svg, [class*="google-symbols"], [class*="mat-icon"], .cdk-visually-hidden, .mat-mdc-button-touch-target, .mat-mdc-button-ripple',
                    )
                    .forEach((n) => n.remove());
                  const parts: string[] = [];
                  const walker = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT);
                  let node: Node | null;
                  while ((node = walker.nextNode())) {
                    const txt = (node.textContent || '').trim();
                    if (txt) parts.push(txt);
                  }
                  return parts
                    .join(' ')
                    .replace(/[^\p{L}\p{N}\s.:\-/]/gu, ' ')
                    .replace(/\s+/g, ' ')
                    .trim();
                };
                const nodes = Array.from(
                  document.querySelectorAll(
                    '.cdk-overlay-container flow-menu-item button, .cdk-overlay-container .mat-mdc-menu-item, .cdk-overlay-container [role="menuitem"], .cdk-overlay-container flow-menu-item, .cdk-overlay-container button',
                  ),
                ) as HTMLElement[];
                for (const n of nodes) {
                  const btn =
                    (n.closest(
                      'button, [role="button"], [role="menuitemradio"], [role="menuitem"]',
                    ) as HTMLElement | null) || n;
                  const r = btn.getBoundingClientRect();
                  if (r.width <= 0 || r.height <= 0) continue;
                  const lbl = cleanLabel(btn);
                  if (/Tải xuống|Download/i.test(lbl)) {
                    btn.setAttribute('data-agy-mdc-click', t);
                    return true;
                  }
                }
                return false;
              }, tok)
              .catch(() => false),
        );
        uiTriggered = dlItemClick.clicked;
      }
    } else {
      const dlBtn = await this.nav.findEditorDownloadButton(page);
      if (dlBtn && (await dlBtn.isVisible().catch(() => false))) {
        const dlClick = await clickAngularMaterialButton(page, dlBtn);
        uiTriggered = dlClick.clicked;
      }
    }

    if (!uiTriggered) {
      return { triggered: false, directNoMenu: false, layerUsed };
    }

    await page.waitForTimeout(260);

    // Optional resolution menu (`2K`, `4K`, `1K`, `Kích thước gốc` / `Original`)
    const resPick = await clickAngularMaterialButton(
      page,
      async (tok) =>
        page
          .evaluate(
            ({ resTarget, t }) => {
              const cleanLabel = (root: Element): string => {
                const clone = root.cloneNode(true) as HTMLElement;
                clone
                  .querySelectorAll(
                    'mat-icon, svg, [class*="google-symbols"], [class*="mat-icon"], .cdk-visually-hidden, .mat-mdc-button-touch-target, .mat-mdc-button-ripple',
                  )
                  .forEach((n) => n.remove());
                const parts: string[] = [];
                const walker = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT);
                let node: Node | null;
                while ((node = walker.nextNode())) {
                  const txt = (node.textContent || '').trim();
                  if (txt) parts.push(txt);
                }
                return parts
                  .join(' ')
                  .replace(/[^\p{L}\p{N}\s.:\-/]/gu, ' ')
                  .replace(/\s+/g, ' ')
                  .trim();
              };
              const nodes = Array.from(
                document.querySelectorAll(
                  '.cdk-overlay-container flow-menu-item button, .cdk-overlay-container .mat-mdc-menu-item, .cdk-overlay-container [role="menuitem"], .cdk-overlay-container flow-menu-item, .cdk-overlay-container button',
                ),
              ) as HTMLElement[];
              const exactRe = new RegExp(`\\b${resTarget}\\b`, 'i');
              const fallbackRe = new RegExp(
                `\\b${resTarget}\\b|Kích thước gốc|Original`,
                'i',
              );
              let chosen: HTMLElement | null = null;
              let fallbackEl: HTMLElement | null = null;
              for (const n of nodes) {
                const btn =
                  (n.closest(
                    'button, [role="button"], [role="menuitemradio"], [role="menuitem"]',
                  ) as HTMLElement | null) || n;
                const r = btn.getBoundingClientRect();
                if (r.width <= 0 || r.height <= 0) continue;
                const lbl = cleanLabel(btn);
                const explicitLabel = (
                  btn.querySelector('.label, .item-text .label')?.textContent || ''
                ).trim();
                if (exactRe.test(explicitLabel) || exactRe.test(lbl)) {
                  chosen = btn;
                  break;
                }
                if (!fallbackEl && fallbackRe.test(lbl)) {
                  fallbackEl = btn;
                }
              }
              const targetEl = chosen || fallbackEl;
              if (!targetEl) return false;
              targetEl.setAttribute('data-agy-mdc-click', t);
              return true;
            },
            { resTarget: targetResolution, t: tok },
          )
          .catch(() => false),
    );

    return {
      triggered: true,
      directNoMenu: !resPick.clicked,
      layerUsed,
    };
  }

  /**
   * Resolves the master `=s0` 2K image URL or canvas fallback.
   */
  async extractLatestGeneratedMasterUrlLegacyUnused(): Promise<void> {}

  /**
   * 3-layer resilient download for the currently opened /edit/<mediaId> frame:
   * - Priority Direct `=s0`: resolves `flow-editor-history-panel` (even when `.hidden` in `<canvas>` Edit Mode)
   *   or `img.read-only-image`, converts `=s1600-rw` -> `=s0`, fetches with `credentials: 'include'`, verifies via `sharp`.
   * - Fallback Layer 1A/1B: Desktop Header / History Hotbar / Mobile `more_vert` download button via `clickAngularMaterialButton`.
   * - Fallback Layer 2: Authenticated `=s0` fetch retry.
   */
  async downloadCurrentEditorImageMultiLayer(
    page: Page,
    options: {
      originalFileName: string;
      saveDirectory?: string;
      targetResolution?: '1K' | '2K' | '4K';
      require16x9?: boolean;
      skipUiClickForFallbackTest?: boolean;
      uiWaitTimeoutMs?: number;
      prevStepCount?: number;
      preferUiDownloadFirst?: boolean;
    },
    ctrl?: FlowTaskController,
    host?: FlowHostCallbacks,
  ): Promise<{
    ok: boolean;
    savedPath: string;
    savedFileName: string;
    width: number;
    height: number;
    layerUsed: 'desktop_ui' | 'mobile_more_menu' | 'direct_s0_fetch' | 'none';
    reason?: string;
  }> {
    const targetRes = options.targetResolution || '2K';
    const saveDir = (options.saveDirectory || '').trim()
      ? path.resolve(options.saveDirectory!.trim())
      : path.join(os.homedir(), 'Downloads');
    await fs.promises.mkdir(saveDir, { recursive: true });

    const cleanRawName = (options.originalFileName || 'flow_image.jpg')
      .replace(/[<>:"/\\|?*]+/g, '_')
      .trim();
    const baseName = cleanRawName.replace(/\.(jpe?g|png|webp|avif)$/i, '') || 'flow_image';
    const targetFileName = `${baseName}.jpg`;
    const targetOutPath = path.join(saveDir, targetFileName);
    const minWidth = targetRes === '4K' ? 3200 : targetRes === '2K' ? 1920 : 900;

    const finalizeBufferToTargetJpg = async (
      rawBuffer: Buffer,
    ): Promise<{ ok: boolean; width: number; height: number; reason?: string }> =>
      this.finalizeImageBufferToCleanJpg(rawBuffer, targetOutPath, {
        targetResolution: targetRes,
        require16x9: options.require16x9,
      });

    const tryDirectS0Fetch = async (): Promise<{
      ok: boolean;
      width: number;
      height: number;
      reason: string;
    }> => {
      const master = await this.extractMasterImageAsbUrl(
        page,
        options.prevStepCount,
      );
      if (master.source === 'canvas_data_url' && master.canvasDataUrl) {
        const b64Part = master.canvasDataUrl.replace(/^data:image\/\w+;base64,/i, '');
        if (b64Part) {
          const canvasBuf = Buffer.from(b64Part, 'base64');
          const finCanvas = await finalizeBufferToTargetJpg(canvasBuf);
          if (finCanvas.ok) {
            return { ok: true, width: finCanvas.width, height: finCanvas.height, reason: '' };
          }
          return {
            ok: false,
            width: finCanvas.width,
            height: finCanvas.height,
            reason: finCanvas.reason || 'Ảnh trích xuất từ canvas chưa đạt chuẩn kích thước',
          };
        }
      }
      if (!master.url) {
        return {
          ok: false,
          width: 0,
          height: 0,
          reason:
            'Không tìm thấy URL ảnh trong flow-editor-history-panel hoặc <canvas>',
        };
      }
      const fetched = await page
        .evaluate(async (targetUrl: string) => {
          try {
            const resp = await fetch(targetUrl, { credentials: 'include' });
            if (!resp.ok) {
              return {
                ok: false,
                b64: '',
                reason: `HTTP ${resp.status} khi tải ${targetUrl}`,
              };
            }
            const buf = await resp.arrayBuffer();
            const bytes = new Uint8Array(buf);
            let binary = '';
            const chunkSize = 0x8000;
            for (let i = 0; i < bytes.length; i += chunkSize) {
              binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
            }
            return { ok: true, b64: btoa(binary), reason: '' };
          } catch (err) {
            return {
              ok: false,
              b64: '',
              reason: err instanceof Error ? err.message : String(err),
            };
          }
        }, master.url)
        .catch((err) => ({
          ok: false,
          b64: '',
          reason: err instanceof Error ? err.message : String(err),
        }));

      if (!fetched.ok || !fetched.b64) {
        return {
          ok: false,
          width: 0,
          height: 0,
          reason: fetched.reason || 'Không tải được luồng ảnh gốc =s0',
        };
      }
      const rawBuf = Buffer.from(fetched.b64, 'base64');
      const fin = await finalizeBufferToTargetJpg(rawBuf);
      if (!fin.ok) {
        return {
          ok: false,
          width: fin.width,
          height: fin.height,
          reason: fin.reason || 'Ảnh =s0 không đạt chuẩn kích thước',
        };
      }
      return { ok: true, width: fin.width, height: fin.height, reason: '' };
    };

    // Fast path in Edit/Canvas mode (or whenever preferUiDownloadFirst is false & not testing slow UI):
    // fetch directly from history panel's `=s0` master URL (~1s, zero duplicate downloads)
    if (!options.skipUiClickForFallbackTest && !options.preferUiDownloadFirst) {
      const directFirst = await tryDirectS0Fetch();
      if (directFirst.ok) {
        return {
          ok: true,
          savedPath: targetOutPath,
          savedFileName: targetFileName,
          width: directFirst.width,
          height: directFirst.height,
          layerUsed: 'direct_s0_fetch',
        };
      }
    }

    if (!options.skipUiClickForFallbackTest) {
      await this.nav.closeFloatingMenusIfOpen(page);
      if (ctrl && host) {
        await this.nav.dismissFlowSnackbarViaJs(page, ctrl, host);
      }

      const isMobileMode = await page
        .evaluate(() => {
          const vw = window.innerWidth || 1280;
          const editor = document.querySelector('flow-editor-page');
          return vw <= 900 || Boolean(editor?.classList.contains('is-mobile'));
        })
        .catch(() => false);

      let downloadedBuf: Buffer | null = null;
      let layerUsed: 'desktop_ui' | 'mobile_more_menu' = isMobileMode
        ? 'mobile_more_menu'
        : 'desktop_ui';

      const exclusiveTempDir = path.join(
        saveDir,
        `.flow_item_dl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      );
      await fs.promises.mkdir(exclusiveTempDir, { recursive: true });

      const cdpDl = await page
        .context()
        .newCDPSession(page)
        .catch(() => null);
      if (cdpDl) {
        await (cdpDl as any)
          .send('Browser.setDownloadBehavior', {
            behavior: 'allow',
            downloadPath: exclusiveTempDir,
            eventsEnabled: true,
          })
          .catch(() => undefined);
      }

      let pwDownloadStarted = false;
      let pwDownloadFinished = false;
      let pwDownloadHandled = false;
      const onDownload = (dl: any) => {
        if (pwDownloadHandled) return;
        pwDownloadHandled = true;
        pwDownloadStarted = true;
        const tempSave = path.join(
          exclusiveTempDir,
          `__tmp_dl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        );
        Promise.resolve(dl.saveAs(tempSave))
          .then(async () => {
            if (fs.existsSync(tempSave)) {
              const buf = await fs.promises.readFile(tempSave);
              if (!downloadedBuf && buf.length > 0) {
                downloadedBuf = buf;
              }
              await fs.promises.unlink(tempSave).catch(() => undefined);
            }
          })
          .catch(() => undefined)
          .finally(() => {
            pwDownloadFinished = true;
          });
      };
      page.on('download', onDownload);

      try {
        let uiTriggered = false;
        if (isMobileMode) {
          const moreBtn = await this.nav.findMobileMoreOptionsButton(page);
          if (moreBtn && (await moreBtn.isVisible().catch(() => false))) {
            await clickAngularMaterialButton(page, moreBtn, {
              verifyCondition: async () =>
                page
                  .evaluate(() =>
                    Boolean(
                      document.querySelector(
                        '.cdk-overlay-container flow-menu-item, .cdk-overlay-container .mat-mdc-menu-panel, .cdk-overlay-container [role="menu"]',
                      ),
                    ),
                  )
                  .catch(() => false),
              verifyWaitMs: 450,
              fallbackVerifyWaitMs: 450,
            });
            await page.waitForTimeout(220);
            const dlItemClick = await clickAngularMaterialButton(
              page,
              async (tok) =>
                page
                  .evaluate((t) => {
                    const cleanLabel = (root: Element): string => {
                      const parts: string[] = [];
                      const walk = (n: Node) => {
                        if (n.nodeType === 3) {
                          if (n.textContent) parts.push(n.textContent);
                          return;
                        }
                        if (n.nodeType !== 1) return;
                        const el = n as Element;
                        const tag = el.tagName;
                        if (
                          tag === 'MAT-ICON' ||
                          tag === 'SVG' ||
                          el.classList.contains('mat-icon') ||
                          el.classList.contains('google-symbols') ||
                          el.classList.contains('cdk-visually-hidden') ||
                          el.classList.contains('mat-mdc-button-touch-target') ||
                          el.classList.contains('mat-mdc-button-ripple')
                        ) {
                          return;
                        }
                        el.childNodes.forEach(walk);
                      };
                      walk(root);
                      return parts
                        .join(' ')
                        .replace(/[^\p{L}\p{N}\s.:\-/]/gu, ' ')
                        .replace(/\s+/g, ' ')
                        .trim();
                    };
                    const nodes = Array.from(
                      document.querySelectorAll(
                        '.cdk-overlay-container flow-menu-item button, .cdk-overlay-container .mat-mdc-menu-item, .cdk-overlay-container [role="menuitem"], .cdk-overlay-container flow-menu-item, .cdk-overlay-container button',
                      ),
                    ) as HTMLElement[];
                    for (const n of nodes) {
                      const btn =
                        (n.closest(
                          'button, [role="button"], [role="menuitemradio"], [role="menuitem"]',
                        ) as HTMLElement | null) || n;
                      const r = btn.getBoundingClientRect();
                      if (r.width <= 0 || r.height <= 0) continue;
                      const lbl = cleanLabel(btn);
                      if (/Tải xuống|Download/i.test(lbl)) {
                        btn.setAttribute('data-agy-mdc-click', t);
                        return true;
                      }
                    }
                    return false;
                  }, tok)
                  .catch(() => false),
            );
            if (dlItemClick.clicked) {
              uiTriggered = true;
            }
          }
        } else {
          const dlBtn = await this.nav.findEditorDownloadButton(page);
          if (dlBtn && (await dlBtn.isVisible().catch(() => false))) {
            const dlClick = await clickAngularMaterialButton(page, dlBtn);
            uiTriggered = dlClick.clicked;
          }
        }

        if (uiTriggered) {
          await page.waitForTimeout(250);
          // Chon menu con do phan giai (2K / 4K / 1K / Goc) bang clickAngularMaterialButton
          await clickAngularMaterialButton(
            page,
            async (tok) =>
              page
                .evaluate(
                  ({ resTarget, t }) => {
                    const cleanLabel = (root: Element): string => {
                      const parts: string[] = [];
                      const walk = (n: Node) => {
                        if (n.nodeType === 3) {
                          if (n.textContent) parts.push(n.textContent);
                          return;
                        }
                        if (n.nodeType !== 1) return;
                        const el = n as Element;
                        const tag = el.tagName;
                        if (
                          tag === 'MAT-ICON' ||
                          tag === 'SVG' ||
                          el.classList.contains('mat-icon') ||
                          el.classList.contains('google-symbols') ||
                          el.classList.contains('cdk-visually-hidden') ||
                          el.classList.contains('mat-mdc-button-touch-target') ||
                          el.classList.contains('mat-mdc-button-ripple')
                        ) {
                          return;
                        }
                        el.childNodes.forEach(walk);
                      };
                      walk(root);
                      return parts
                        .join(' ')
                        .replace(/[^\p{L}\p{N}\s.:\-/]/gu, ' ')
                        .replace(/\s+/g, ' ')
                        .trim();
                    };
                    const nodes = Array.from(
                      document.querySelectorAll(
                        '.cdk-overlay-container flow-menu-item button, .cdk-overlay-container .mat-mdc-menu-item, .cdk-overlay-container [role="menuitem"], .cdk-overlay-container flow-menu-item, .cdk-overlay-container button',
                      ),
                    ) as HTMLElement[];
                    const exactRe = new RegExp(`\\b${resTarget}\\b`, 'i');
                    const fallbackRe = new RegExp(
                      `\\b${resTarget}\\b|Kích thước gốc|Original`,
                      'i',
                    );
                    let chosen: HTMLElement | null = null;
                    let fallbackEl: HTMLElement | null = null;
                    for (const n of nodes) {
                      const btn =
                        (n.closest(
                          'button, [role="button"], [role="menuitemradio"], [role="menuitem"]',
                        ) as HTMLElement | null) || n;
                      const r = btn.getBoundingClientRect();
                      if (r.width <= 0 || r.height <= 0) continue;
                      const lbl = cleanLabel(btn);
                      const explicitLabel = (
                        btn.querySelector('.label, .item-text .label')?.textContent || ''
                      ).trim();
                      if (exactRe.test(explicitLabel) || exactRe.test(lbl)) {
                        chosen = btn;
                        break;
                      }
                      if (!fallbackEl && fallbackRe.test(lbl)) {
                        fallbackEl = btn;
                      }
                    }
                    const targetEl = chosen || fallbackEl;
                    if (!targetEl) return false;
                    targetEl.setAttribute('data-agy-mdc-click', t);
                    return true;
                  },
                  { resTarget: targetRes, t: tok },
                )
                .catch(() => false),
          );

          // Cho Lop 1: neu co .crdownload dang tai hoac pwDownloadStarted, gia han den 60s cho den khi xong
          const baseWaitMs = options.uiWaitTimeoutMs ?? 12000;
          let uiDeadline = Date.now() + baseWaitMs;
          const maxAbsoluteDeadline = Date.now() + 60000;
          let lastTempSize = -1;

          while (Date.now() < maxAbsoluteDeadline) {
            if (ctrl) await host?.checkPauseOrStop(ctrl);
            if (downloadedBuf) break;

            const watchDirs = [
              exclusiveTempDir,
              ...resolveChromeDownloadDirs(undefined, []),
            ];
            const wfIdFromUrl = this.nav.extractMediaId(page.url()).toLowerCase();
            const wfPrefix8 = wfIdFromUrl ? wfIdFromUrl.slice(0, 8) : '';
            const triggerTimeFloor = maxAbsoluteDeadline - 65000;

            for (const dirPath of watchDirs) {
              if (!fs.existsSync(dirPath)) continue;
              const entries = fs.readdirSync(dirPath, { withFileTypes: true });
              const activePartial = entries.find(
                (e) => e.isFile() && /\.(crdownload|part|tmp)$/i.test(e.name),
              );
              if (activePartial) {
                const st = fs.statSync(path.join(dirPath, activePartial.name));
                if (st.size !== lastTempSize) {
                  lastTempSize = st.size;
                }
                uiDeadline = Math.max(
                  uiDeadline,
                  Math.min(maxAbsoluteDeadline, Date.now() + 8000),
                );
              }
              const completedDisk = entries.find((e) => {
                if (!e.isFile()) return false;
                if (/\.(crdownload|part|tmp)$/i.test(e.name)) return false;
                if (e.name.startsWith('__tmp_dl_')) return false;
                if (dirPath !== exclusiveTempDir) {
                  const full = path.join(dirPath, e.name);
                  const st = fs.statSync(full);
                  if (st.mtimeMs < triggerTimeFloor || st.size < 15000) return false;
                  const norm = normalizeFlowDownloadedFilename(e.name);
                  const cleanMatch =
                    norm.cleanName.toLowerCase() === targetFileName.toLowerCase();
                  const wfMatch =
                    Boolean(wfPrefix8) && norm.workflowPrefix8 === wfPrefix8;
                  return cleanMatch || wfMatch;
                }
                return true;
              });

              if (completedDisk) {
                const p = path.join(dirPath, completedDisk.name);
                const buf = await fs.promises.readFile(p).catch(() => null);
                if (buf && buf.length > 0) {
                  downloadedBuf = buf;
                  if (dirPath !== exclusiveTempDir) {
                    await fs.promises.unlink(p).catch(() => undefined);
                  }
                  break;
                }
              }
            }

            if (downloadedBuf) break;
            if (pwDownloadStarted && !pwDownloadFinished) {
              uiDeadline = Math.max(
                uiDeadline,
                Math.min(maxAbsoluteDeadline, Date.now() + 8000),
              );
            } else if (Date.now() >= uiDeadline) {
              break;
            }

            await page.waitForTimeout(200);
          }
        }
      } finally {
        page.off('download', onDownload);
        if (cdpDl) {
          if (!downloadedBuf) {
            // Chan tai tre tu Lop 1 truoc khi sang Lop 2 (chong tao file trung thu 2)
            await (cdpDl as any)
              .send('Browser.setDownloadBehavior', { behavior: 'deny' })
              .catch(() => undefined);
          } else {
            await (cdpDl as any)
              .send('Browser.setDownloadBehavior', { behavior: 'default' })
              .catch(() => undefined);
          }
          await cdpDl.detach().catch(() => undefined);
        }
        await fs.promises
          .rm(exclusiveTempDir, { recursive: true, force: true })
          .catch(() => undefined);
      }

      if (downloadedBuf) {
        const fin = await finalizeBufferToTargetJpg(downloadedBuf);
        if (fin.ok) {
          return {
            ok: true,
            savedPath: targetOutPath,
            savedFileName: targetFileName,
            width: fin.width,
            height: fin.height,
            layerUsed,
          };
        }
      }
      await this.nav.closeFloatingMenusIfOpen(page);
    } else {
      const cdpDeny = await page
        .context()
        .newCDPSession(page)
        .catch(() => null);
      if (cdpDeny) {
        await (cdpDeny as any)
          .send('Browser.setDownloadBehavior', { behavior: 'deny' })
          .catch(() => undefined);
        await cdpDeny.detach().catch(() => undefined);
      }
    }

    // Layer 2: Authenticated `=s0` fetch directly inside browser session (reads hidden history panel too)
    const directFallback = await tryDirectS0Fetch();
    if (!directFallback.ok) {
      return {
        ok: false,
        savedPath: '',
        savedFileName: targetFileName,
        width: directFallback.width,
        height: directFallback.height,
        layerUsed: 'direct_s0_fetch',
        reason: directFallback.reason,
      };
    }

    return {
      ok: true,
      savedPath: targetOutPath,
      savedFileName: targetFileName,
      width: directFallback.width,
      height: directFallback.height,
      layerUsed: 'direct_s0_fetch',
    };
  }
}
