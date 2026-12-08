import { Injectable, Logger, Optional } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { Locator, Page } from 'playwright-core';
import sharp from 'sharp';
import { SelectorRegistryService } from '../../selectors/selector-registry.service';
import { FlowNavigationSubservice } from './flow-navigation.subservice';
import { FlowHostCallbacks } from './flow-subservice.types';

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
          reason: 'Không tìm thấy nút Tải xuống (↓) khi xuất 4K',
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
            'Không tìm thấy nút Tải xuống (↓) trên thanh công cụ header /edit/',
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
}
