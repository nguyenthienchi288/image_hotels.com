import { Injectable, Logger, Optional } from '@nestjs/common';
import { Locator, Page } from 'playwright-core';
import { KeepAwakeJigglerService } from '../../overnight-mode/keep-awake-jiggler.service';
import { OvernightModeService } from '../../overnight-mode/overnight-mode.service';
import { SelectorRegistryService } from '../../selectors/selector-registry.service';
import {
  Banana3SessionCache,
  FLOW_DEFAULT_MODEL,
  FlowNativeResolution,
  FlowThinkingLevel,
  clickAngularMaterialButton,
  ensureBanana3SettingsConfigured,
  formatAspectRatioDisplayLabel,
  hasVisibleCdkOverlayPane,
  isOriginalAspectTarget,
  matchesTargetAspectRatio,
  matchesTargetModel,
  normalizePopoverText,
} from '../flow-popover.utils';
import {
  FlowGenerationProbe,
  PreSubmitSnapshot,
  detectGenerationStarted,
  evaluateGenerationComplete,
  formatSafeWaitStepText,
  shouldEmitSafeWaitLog,
} from '../safe-wait-evaluator';
import { FlowNavigationSubservice } from './flow-navigation.subservice';
import { FlowHostCallbacks, FlowTaskController } from './flow-subservice.types';

@Injectable()
export class FlowPromptRunnerSubservice {
  private readonly logger = new Logger(FlowPromptRunnerSubservice.name);

  constructor(
    private readonly nav: FlowNavigationSubservice,
    @Optional() private readonly overnightMode?: OvernightModeService,
    @Optional() private readonly keepAwake?: KeepAwakeJigglerService,
    @Optional() private readonly selectors?: SelectorRegistryService,
  ) {}

  private async clearSegmentChipsIfPresent(
    page: Page,
    promptSelectors: string[],
    ctrl?: FlowTaskController,
    host?: FlowHostCallbacks,
  ): Promise<void> {
    const chipSel =
      'flow-rich-text-editor .leading-items flow-segment-edit-chip, flow-segment-edit-chip, [class*="segment-chip"]';
    for (let i = 0; i < 3; i++) {
      const hasChip = await page
        .evaluate((sel) => {
          const chips = Array.from(document.querySelectorAll(sel)) as HTMLElement[];
          return chips.some((c) => {
            if (c.closest('.cdk-overlay-container')) return false;
            const st = window.getComputedStyle(c);
            const r = c.getBoundingClientRect();
            return st.display !== 'none' && st.visibility !== 'hidden' && r.width > 4 && r.height > 4;
          });
        }, chipSel)
        .catch(() => false);
      if (!hasChip) return;

      const editorPt = await page
        .evaluate((sels: string[]) => {
          for (const sel of sels) {
            const el = document.querySelector(sel) as HTMLElement | null;
            if (!el || el.closest('.cdk-overlay-container')) continue;
            const r = el.getBoundingClientRect();
            if (r.width > 40 && r.height > 12) {
              el.focus();
              return { x: r.left + 16, y: r.top + r.height / 2 };
            }
          }
          return null;
        }, promptSelectors)
        .catch(() => null);
      if (editorPt) {
        await page.mouse.click(editorPt.x, editorPt.y).catch(() => undefined);
      }
      await page.keyboard.press('Backspace').catch(() => undefined);
      await this.safeSleep(ctrl, 60, host);
    }
  }

  async openEditPromptBox(
    page: Page,
    ctrl?: FlowTaskController,
    host?: FlowHostCallbacks,
  ): Promise<{ ok: boolean; diagnostics: string }> {
    const promptSelectors = [
      'div.base-prompt-box div.ProseMirror[contenteditable="true"][role="textbox"]',
      'div.base-prompt-box .ProseMirror[contenteditable="true"]',
      'flow-edit-image-prompt-box .ProseMirror[contenteditable="true"]',
      'flow-stage-edit-image-prompt-box .ProseMirror[contenteditable="true"]',
      'flow-base-prompt-box .ProseMirror[contenteditable="true"]',
      'flow-rich-text-editor .ProseMirror[contenteditable="true"]',
      'flow-editor-page [contenteditable="true"][role="textbox"]',
    ];

    // Move mouse to neutral left edge first to dismiss hover segmentation overlays (e.g. "Wall art")
    await page.mouse.move(16, 180).catch(() => undefined);
    await this.safeSleep(ctrl, 120, host);

    // Step A: Wait for flow-editor-page / flow-image-editor main image (NEVER press Tab)
    const editorDeadline = Date.now() + 3500;
    while (Date.now() < editorDeadline) {
      if (ctrl) await host?.checkPauseOrStop(ctrl);
      const ready = await page
        .evaluate((sels: string[]) => {
          const root = document.querySelector('flow-editor-page, flow-image-editor');
          if (!root) return false;
          for (const sel of sels) {
            const pe = document.querySelector(sel) as HTMLElement | null;
            if (pe && !pe.closest('.cdk-overlay-container')) {
              const r = pe.getBoundingClientRect();
              if (r.width > 80 && r.height > 14) return true;
            }
          }
          const img =
            document.querySelector('flow-image-editor img.read-only-image') ||
            document.querySelector('flow-image-editor canvas.canvas') ||
            document.querySelector('flow-image-editor img') ||
            document.querySelector('flow-editor-page .image-container') ||
            document.querySelector('flow-editor-page img');
          if (!img) return false;
          const r = img.getBoundingClientRect();
          return r.width > 60 && r.height > 60;
        }, promptSelectors)
        .catch(() => false);
      if (ready) break;
      await this.safeSleep(ctrl, 120, host);
    }

    // Step B: Check if ProseMirror prompt box is already mounted and visible
    const isPromptBoxReady = async (): Promise<boolean> => {
      return page
        .evaluate((sels: string[]) => {
          for (const sel of sels) {
            const el = document.querySelector(sel) as HTMLElement | null;
            if (!el || el.closest('.cdk-overlay-container')) continue;
            const st = window.getComputedStyle(el);
            const r = el.getBoundingClientRect();
            if (
              st.display !== 'none' &&
              st.visibility !== 'hidden' &&
              parseFloat(st.opacity || '1') > 0 &&
              r.width > 80 &&
              r.height > 14
            ) {
              return true;
            }
          }
          return false;
        }, promptSelectors)
        .catch(() => false);
    };

    if (await isPromptBoxReady()) {
      await this.clearSegmentChipsIfPresent(page, promptSelectors, ctrl, host);
      return { ok: true, diagnostics: '' };
    }

    // Step C: Find & click "Chỉnh sửa" button below the image (clone-strip icons, dual CDP + native click)
    const overallDeadline = Date.now() + 9000;
    let lastButtonsSnapshot: string[] = [];

    for (let attempt = 1; attempt <= 3 && Date.now() < overallDeadline; attempt++) {
      if (ctrl) await host?.checkPauseOrStop(ctrl);
      const token = `agy_edit_open_${Date.now()}_${attempt}`;

      const scanResult = await page
        .evaluate((t) => {
          const cleanLabelViaClone = (root: Element): string => {
            const clone = root.cloneNode(true) as HTMLElement;
            const toRemove = clone.querySelectorAll(
              'mat-icon, svg, img, [class*="google-symbols"], [class*="material-icons"], [class*="mat-icon"], .cdk-visually-hidden, .mat-focus-indicator, .mat-mdc-button-touch-target, .mat-ripple, .mat-mdc-button-persistent-ripple',
            );
            toRemove.forEach((n) => n.remove());
            return (clone.textContent || '')
              .replace(/[^\p{L}\p{N}\s.:\-/]/gu, ' ')
              .replace(/\s+/g, ' ')
              .trim();
          };

          const root =
            document.querySelector('flow-editor-page') || document.body;
          const mainImg =
            (document.querySelector(
              'flow-image-editor img.read-only-image, flow-image-editor canvas.canvas, flow-image-editor img',
            ) as HTMLElement | null) || null;
          const imgMidY = mainImg
            ? mainImg.getBoundingClientRect().top +
              mainImg.getBoundingClientRect().height * 0.45
            : 0;

          const excludeRe =
            /Đã chỉnh sửa xong|Xong|Done|Đóng|Close|Tạo ảnh động|Animate|Đổi tên|Rename|Tải xuống|Download|Quay lại|Back|Ẩn nhật ký|Hiện nhật ký|Skip to/i;
          const exactMatchRe =
            /^(Chỉnh sửa|Chỉnh sửa ảnh|Sửa|Edit|Edit image)$/i;
          const endsWithEditRe = /(?:^|\s)(Chỉnh sửa|Edit)$/i;
          const allowedIcons = new Set([
            'edit',
            'draw',
            'brush',
            'stylus',
            'auto_fix_high',
            'edit_note',
          ]);

          const btns = Array.from(
            root.querySelectorAll(
              'button, [role="button"], a[flow-button], [flow-button]',
            ),
          ) as HTMLElement[];

          const candidates: Array<{
            el: HTMLElement;
            priority: number;
            label: string;
            cx: number;
            cy: number;
          }> = [];
          const snapshot: string[] = [];

          for (const b of btns) {
            if (
              b.closest(
                'flow-editor-header, flow-navigation-header, flow-editor-history-panel, .cdk-overlay-container, .base-prompt-box, .top-right-actions',
              )
            ) {
              continue;
            }
            if (b.classList.contains('skip-to-content-link')) continue;
            if (
              (b as HTMLButtonElement).disabled ||
              b.getAttribute('aria-disabled') === 'true'
            ) {
              continue;
            }
            const st = window.getComputedStyle(b);
            const r = b.getBoundingClientRect();
            if (
              st.display === 'none' ||
              st.visibility === 'hidden' ||
              r.width <= 40 ||
              r.height <= 24
            ) {
              continue;
            }

            const label = cleanLabelViaClone(b);
            const aria = (b.getAttribute('aria-label') || '').trim();
            const icons = Array.from(
              b.querySelectorAll(
                'mat-icon, .mat-icon, .google-symbols, [class*="google-symbols"]',
              ),
            )
              .map((m) => (m.textContent || '').trim().toLowerCase())
              .filter(Boolean);
            const iconLig = icons.join(',');
            snapshot.push(
              `[label="${label}" icon="${iconLig}" aria="${aria}" y=${Math.round(r.top)}]`,
            );

            if (
              /^(Đóng|Close)$/i.test(aria) ||
              icons.includes('close') ||
              excludeRe.test(`${label} ${aria}`)
            ) {
              continue;
            }

            const exactMatch =
              exactMatchRe.test(label) || exactMatchRe.test(aria);
            const suffixMatch =
              endsWithEditRe.test(label) || endsWithEditRe.test(aria);
            const iconMatch = icons.some((ic) => allowedIcons.has(ic));
            if (!exactMatch && !suffixMatch && !iconMatch) continue;

            const inPriorityArea = Boolean(
              b.closest('.crop-actions, flow-image-editor, .editor-container'),
            );
            const nearAnimate = Boolean(
              b.parentElement &&
                /Tạo ảnh động|Animate/i.test(
                  b.parentElement.textContent || '',
                ),
            );
            const belowImgMid = imgMidY > 0 && r.top >= imgMidY;
            let priority = 0;
            if (exactMatch) priority += 120;
            else if (suffixMatch) priority += 80;
            if (inPriorityArea) priority += 50;
            if (nearAnimate) priority += 35;
            if (belowImgMid) priority += 20;

            candidates.push({
              el: b,
              priority,
              label: label || aria || iconLig || 'Chỉnh sửa',
              cx: r.left + r.width / 2,
              cy: r.top + r.height / 2,
            });
          }

          candidates.sort((a, b) => b.priority - a.priority);
          const chosen = candidates[0];
          if (!chosen) {
            return {
              stamped: false,
              label: '',
              cx: 0,
              cy: 0,
              snapshot: snapshot.slice(0, 15),
            };
          }
          const btnRoot =
            (chosen.el.closest('button, [role="button"], a[flow-button], [flow-button]') as HTMLElement | null) ||
            chosen.el;
          btnRoot.scrollIntoView({
            block: 'center',
            behavior: 'instant' as ScrollBehavior,
          });
          const br = btnRoot.getBoundingClientRect();
          btnRoot.setAttribute('data-agy-edit-open', t);
          return {
            stamped: true,
            label: chosen.label,
            cx: br.left + br.width / 2,
            cy: br.top + br.height / 2,
            snapshot: snapshot.slice(0, 15),
          };
        }, token)
        .catch(() => ({
          stamped: false,
          label: '',
          cx: 0,
          cy: 0,
          snapshot: [] as string[],
        }));

      if (scanResult.snapshot.length > 0) {
        lastButtonsSnapshot = scanResult.snapshot;
      }

      if (!scanResult.stamped) {
        await this.safeSleep(ctrl, 350, host);
        continue;
      }

      host?.addLog(
        'task1',
        'info',
        `[Mở khung lệnh] Tìm thấy nút "${scanResult.label}" tại (${Math.round(scanResult.cx)}, ${Math.round(scanResult.cy)}) - đang bấm mở hộp nhập Prompt...`,
      );

      // Pass 1: Real CDP mouse move + down (65ms) + up -> wait 1200ms
      await page.mouse.move(scanResult.cx, scanResult.cy).catch(() => undefined);
      await page.mouse.down().catch(() => undefined);
      await this.safeSleep(ctrl, 65, host);
      await page.mouse.up().catch(() => undefined);

      const pass1Deadline = Date.now() + 1200;
      while (Date.now() < pass1Deadline) {
        if (await isPromptBoxReady()) {
          await this.clearSegmentChipsIfPresent(page, promptSelectors, ctrl, host);
          return { ok: true, diagnostics: '' };
        }
        await this.safeSleep(ctrl, 120, host);
      }

      // Pass 2: Dispatch PointerEvent/MouseEvent + HTMLElement.prototype.click directly on <button> -> wait 2000ms
      await page
        .evaluate((t) => {
          const btn = document.querySelector(
            `[data-agy-edit-open="${t}"]`,
          ) as HTMLElement | null;
          if (!btn) return;
          const r = btn.getBoundingClientRect();
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          try {
            btn.dispatchEvent(
              new PointerEvent('pointerdown', {
                bubbles: true,
                cancelable: true,
                composed: true,
                isPrimary: true,
                button: 0,
                clientX: cx,
                clientY: cy,
              }),
            );
            btn.dispatchEvent(
              new MouseEvent('mousedown', {
                bubbles: true,
                cancelable: true,
                composed: true,
                button: 0,
                clientX: cx,
                clientY: cy,
              }),
            );
            btn.dispatchEvent(
              new PointerEvent('pointerup', {
                bubbles: true,
                cancelable: true,
                composed: true,
                isPrimary: true,
                button: 0,
                clientX: cx,
                clientY: cy,
              }),
            );
            btn.dispatchEvent(
              new MouseEvent('mouseup', {
                bubbles: true,
                cancelable: true,
                composed: true,
                button: 0,
                clientX: cx,
                clientY: cy,
              }),
            );
            HTMLElement.prototype.click.call(btn);
          } catch {
            btn.click();
          }
        }, token)
        .catch(() => undefined);

      const pass2Deadline = Math.min(overallDeadline, Date.now() + 2000);
      while (Date.now() < pass2Deadline) {
        if (ctrl) await host?.checkPauseOrStop(ctrl);
        if (await isPromptBoxReady()) {
          await this.clearSegmentChipsIfPresent(page, promptSelectors, ctrl, host);
          return { ok: true, diagnostics: '' };
        }
        await this.safeSleep(ctrl, 140, host);
      }
    }

    const diag =
      lastButtonsSnapshot.length > 0
        ? `Cac nut hien thi tren /edit/: ${lastButtonsSnapshot.join('; ')}`
        : 'Khong phat hien nut bam kha dung trong flow-editor-page.';
    this.logger.warn(`openEditPromptBox that bai: ${diag}`);
    host?.addLog('task1', 'warn', `Khong mo duoc khung Prompt (/edit/): ${diag}`);
    return { ok: false, diagnostics: diag };
  }

  async ensureEditPromptBoxMounted(
    page: Page,
    ctrl?: FlowTaskController,
    host?: FlowHostCallbacks,
  ): Promise<{ ok: boolean; diagnostics: string }> {
    return this.openEditPromptBox(page, ctrl, host);
  }

  async ensureEditModeActive(
    page: Page,
    ctrl?: FlowTaskController,
    host?: FlowHostCallbacks,
  ): Promise<boolean> {
    const res = await this.openEditPromptBox(page, ctrl, host);
    return res.ok;
  }

  async injectPromptIntoProseMirror(
    page: Page,
    promptText: string,
    ctrl?: FlowTaskController,
    host?: FlowHostCallbacks,
  ): Promise<{ ok: boolean; sendUnlocked: boolean; editorText: string }> {
    const cleanPrompt = String(promptText || '').trim();
    if (!cleanPrompt) {
      return { ok: false, sendUnlocked: false, editorText: '' };
    }

    await this.openEditPromptBox(page, ctrl, host);

    const promptSelectors = [
      'div.base-prompt-box div.ProseMirror[contenteditable="true"][role="textbox"]',
      'div.base-prompt-box .ProseMirror[contenteditable="true"]',
      'flow-edit-image-prompt-box .ProseMirror[contenteditable="true"]',
      'flow-stage-edit-image-prompt-box .ProseMirror[contenteditable="true"]',
      'flow-base-prompt-box .ProseMirror[contenteditable="true"]',
      'flow-rich-text-editor .ProseMirror[contenteditable="true"]',
      'flow-editor-page [contenteditable="true"][role="textbox"]',
    ];

    await this.clearSegmentChipsIfPresent(page, promptSelectors, ctrl, host);

    const focusAndInsertViaCdp = async (): Promise<void> => {
      const boxCoords = await page
        .evaluate((selectors: string[]) => {
          for (const sel of selectors) {
            const el = document.querySelector(sel) as HTMLElement | null;
            if (!el || el.closest('.cdk-overlay-container')) continue;
            const st = window.getComputedStyle(el);
            const r = el.getBoundingClientRect();
            if (
              st.display !== 'none' &&
              st.visibility !== 'hidden' &&
              r.width > 40 &&
              r.height > 12
            ) {
              el.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior });
              return { ready: true };
            }
          }
          return null;
        }, promptSelectors)
        .catch(() => null);

      if (boxCoords) {
        await this.safeSleep(ctrl, 60, host);
        const rect = await page
          .evaluate((selectors: string[]) => {
            for (const sel of selectors) {
              const el = document.querySelector(sel) as HTMLElement | null;
              if (!el || el.closest('.cdk-overlay-container')) continue;
              const r = el.getBoundingClientRect();
              if (r.width > 40 && r.height > 12) {
                return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
              }
            }
            return null;
          }, promptSelectors)
          .catch(() => null);
        if (rect) {
          await page.mouse.click(rect.x, rect.y).catch(() => undefined);
        }
        await page
          .evaluate((selectors: string[]) => {
            for (const sel of selectors) {
              const el = document.querySelector(sel) as HTMLElement | null;
              if (el && !el.closest('.cdk-overlay-container')) {
                const r = el.getBoundingClientRect();
                if (r.width > 40 && r.height > 12) {
                  el.focus();
                  break;
                }
              }
            }
          }, promptSelectors)
          .catch(() => undefined);
        await this.safeSleep(ctrl, 60, host);
      }

      // Keyboard-only clear (NEVER click `.top-right-actions button[aria-label="Đóng"]`)
      await page.keyboard.down('Control').catch(() => undefined);
      await page.keyboard.press('KeyA').catch(() => undefined);
      await page.keyboard.up('Control').catch(() => undefined);
      await page.keyboard.press('Backspace').catch(() => undefined);
      await this.safeSleep(ctrl, 40, host);

      let cdpOk = false;
      try {
        const cdp = await page.context().newCDPSession(page);
        try {
          await cdp.send('Input.insertText', { text: cleanPrompt });
          cdpOk = true;
        } finally {
          await cdp.detach().catch(() => undefined);
        }
      } catch {
        cdpOk = false;
      }

      const lenAfterCdp = await page
        .evaluate((selectors: string[]) => {
          for (const sel of selectors) {
            const el = document.querySelector(sel) as HTMLElement | null;
            if (!el || el.closest('.cdk-overlay-container')) continue;
            const r = el.getBoundingClientRect();
            if (r.width > 40 && r.height > 12) {
              return (el.innerText || el.textContent || '').trim().length;
            }
          }
          return 0;
        }, promptSelectors)
        .catch(() => 0);

      if (!cdpOk || lenAfterCdp < 10) {
        await page
          .evaluate(
            ({ selectors, text }) => {
              for (const sel of selectors) {
                const el = document.querySelector(sel) as HTMLElement | null;
                if (!el || el.closest('.cdk-overlay-container')) continue;
                const r = el.getBoundingClientRect();
                if (r.width > 40 && r.height > 12) {
                  el.focus();
                  document.execCommand('insertText', false, text);
                  break;
                }
              }
            },
            { selectors: promptSelectors, text: cleanPrompt },
          )
          .catch(() => undefined);
      }
    };

    const verifyEditorAndSend = async (): Promise<{
      textOk: boolean;
      sendUnlocked: boolean;
      editorText: string;
    }> => {
      return page
        .evaluate(
          ({ expected, selectors }) => {
            let el: HTMLElement | null = null;
            for (const sel of selectors) {
              const found = document.querySelector(sel) as HTMLElement | null;
              if (found && !found.closest('.cdk-overlay-container')) {
                const r = found.getBoundingClientRect();
                if (r.width > 40 && r.height > 12) {
                  el = found;
                  break;
                }
              }
            }
            const editorText = (el?.innerText || el?.textContent || '').trim();
            const textOk =
              editorText.length > 0 &&
              (editorText === expected ||
                editorText.includes(expected.slice(0, Math.min(40, expected.length))));

            const sendBtn =
              (document.querySelector(
                'div.base-prompt-box flow-generate-icon-button button.generate-icon-button[type="submit"]',
              ) as HTMLButtonElement | null) ||
              (document.querySelector(
                'flow-generate-icon-button button.generate-icon-button[type="submit"]',
              ) as HTMLButtonElement | null) ||
              (document.querySelector(
                'flow-generate-icon-button button.generate-icon-button',
              ) as HTMLButtonElement | null) ||
              (document.querySelector(
                'div.base-prompt-box button[aria-label*="Bắt đầu tạo" i], flow-edit-image-prompt-box button[aria-label*="Bắt đầu tạo" i], flow-stage-edit-image-prompt-box button[aria-label*="Bắt đầu tạo" i], flow-edit-image-prompt-box button[aria-label*="Start generating" i], flow-edit-image-prompt-box button[aria-label*="Generate" i]',
              ) as HTMLButtonElement | null);
            const sendUnlocked = Boolean(
              sendBtn &&
                !sendBtn.disabled &&
                sendBtn.getAttribute('aria-disabled') !== 'true' &&
                !sendBtn.classList.contains('mat-mdc-button-disabled'),
            );
            return { textOk, sendUnlocked, editorText };
          },
          { expected: cleanPrompt, selectors: promptSelectors },
        )
        .catch(() => ({ textOk: false, sendUnlocked: false, editorText: '' }));
    };

    await focusAndInsertViaCdp();
    await this.safeSleep(ctrl, 120, host);

    let check = await verifyEditorAndSend();
    if (!check.textOk) {
      await focusAndInsertViaCdp();
      await this.safeSleep(ctrl, 120, host);
      check = await verifyEditorAndSend();
    }

    if (check.textOk && !check.sendUnlocked) {
      await this.safeSleep(ctrl, 400, host);
      check = await verifyEditorAndSend();
      if (check.textOk && !check.sendUnlocked) {
        // Nudge ProseMirror transaction so submit button enables
        await page.keyboard.press('Space').catch(() => undefined);
        await this.safeSleep(ctrl, 50, host);
        await page.keyboard.press('Backspace').catch(() => undefined);
        await this.safeSleep(ctrl, 100, host);
        check = await verifyEditorAndSend();
      }
    }

    const deadline = Date.now() + 2000;
    while (Date.now() < deadline && (!check.textOk || !check.sendUnlocked)) {
      await this.safeSleep(ctrl, 120, host);
      check = await verifyEditorAndSend();
    }

    return {
      ok: check.textOk,
      sendUnlocked: check.sendUnlocked,
      editorText: check.editorText,
    };
  }

  async clickEditorSendButtonRealMouse(
    page: Page,
    ctrl?: FlowTaskController,
    host?: FlowHostCallbacks,
  ): Promise<boolean> {
    const preStepCount = await page
      .evaluate(() => document.querySelectorAll('flow-editor-history-step-image').length)
      .catch(() => 0);

    const verifySubmitted = async (): Promise<boolean> => {
      return page
        .evaluate((prevSteps) => {
          const pendings = Array.from(
            document.querySelectorAll('flow-pending-tile, .editor-pending-tile'),
          );
          if (
            pendings.some((p) => {
              if (p.classList.contains('fading-out')) return false;
              const st = window.getComputedStyle(p);
              const r = p.getBoundingClientRect();
              return (
                st.display !== 'none' &&
                st.visibility !== 'hidden' &&
                parseFloat(st.opacity || '1') !== 0 &&
                r.width > 40 &&
                r.height > 40
              );
            })
          ) {
            return true;
          }
          const curSteps = document.querySelectorAll('flow-editor-history-step-image').length;
          if (curSteps > prevSteps) return true;
          const editor = document.querySelector(
            'div.base-prompt-box div.ProseMirror[contenteditable="true"], flow-edit-image-prompt-box div.ProseMirror[contenteditable="true"]',
          ) as HTMLElement | null;
          if (editor && (editor.innerText || editor.textContent || '').trim().length === 0) {
            return true;
          }
          const genBtn = document.querySelector(
            'flow-generate-icon-button button.generate-icon-button',
          ) as HTMLButtonElement | null;
          if (
            genBtn &&
            (genBtn.disabled ||
              genBtn.getAttribute('aria-disabled') === 'true' ||
              genBtn.classList.contains('mat-mdc-button-disabled'))
          ) {
            return true;
          }
          return false;
        }, preStepCount)
        .catch(() => false);
    };

    const res = await clickAngularMaterialButton(
      page,
      async (tok) =>
        page.evaluate((t) => {
          const selectors = [
            'div.base-prompt-box flow-generate-icon-button button.generate-icon-button[type="submit"]',
            'flow-generate-icon-button button.generate-icon-button[type="submit"]',
            'flow-generate-icon-button button.generate-icon-button',
          ];
          for (const sel of selectors) {
            const b = document.querySelector(sel) as HTMLButtonElement | null;
            if (!b) continue;
            if (b.closest('.top-right-actions')) continue;
            const aria = (b.getAttribute('aria-label') || '').trim();
            if (/^(Đóng|Close)$/i.test(aria)) continue;
            const r = b.getBoundingClientRect();
            if (r.width <= 4 || r.height <= 4) continue;
            if (
              b.disabled ||
              b.getAttribute('aria-disabled') === 'true' ||
              b.classList.contains('mat-mdc-button-disabled')
            ) {
              continue;
            }
            const btn =
              (b.closest('button, [role="button"]') as HTMLElement | null) || b;
            btn.setAttribute('data-agy-mdc-click', t);
            return true;
          }
          return false;
        }, tok),
      {
        verifyCondition: verifySubmitted,
        verifyWaitMs: 500,
        fallbackVerifyWaitMs: 500,
      },
    );

    if (res.clicked) {
      return true;
    }

    const sendBtn = await this.findEditorSendButton(page);
    if (sendBtn && (await sendBtn.isVisible().catch(() => false))) {
      const fallbackRes = await clickAngularMaterialButton(page, sendBtn, {
        verifyCondition: verifySubmitted,
        verifyWaitMs: 500,
        fallbackVerifyWaitMs: 500,
      });
      return fallbackRes.clicked;
    }
    return false;
  }

  async findVisiblePromptInput(page: Page): Promise<Locator | null> {
    if (!(await this.nav.isInEditorView(page))) {
      return null;
    }

    const inputSelector =
      'div.base-prompt-box div.ProseMirror[contenteditable="true"][role="textbox"], div.base-prompt-box .ProseMirror[contenteditable="true"], flow-edit-image-prompt-box .ProseMirror[contenteditable="true"], flow-stage-edit-image-prompt-box .ProseMirror[contenteditable="true"], flow-base-prompt-box .ProseMirror[contenteditable="true"], flow-rich-text-editor .ProseMirror[contenteditable="true"], flow-editor-page [contenteditable="true"][role="textbox"], div.ProseMirror[contenteditable="true"], [role="textbox"][contenteditable="true"], textarea';

    // CHI dung CSS selector chuan + loc JS thuan ben trong evaluate
    const targetIdx = await page
      .evaluate((sel) => {
        const inputs = Array.from(document.querySelectorAll(sel));
        const excludedRe = /Chào\s+|Mô tả mục tiêu|What are we making/i;
        const editorRe =
          /Bạn muốn thay đổi điều gì|What do you want to change|What would you like to change|Describe changes|Describe/i;

        let fallbackIdx = -1;

        for (let i = 0; i < inputs.length; i++) {
          const el = inputs[i] as HTMLElement;
          if (el.closest('.cdk-overlay-container, flow-editor-history-panel')) continue;
          if (el.classList.contains('skip-to-content-link')) continue;
          const st = window.getComputedStyle(el);
          const r = el.getBoundingClientRect();
          if (
            st.display === 'none' ||
            st.visibility === 'hidden' ||
            r.width < 40 ||
            r.height < 12
          ) {
            continue;
          }

          const placeholder = (
            el.getAttribute('placeholder') ||
            el.getAttribute('aria-label') ||
            el.getAttribute('data-placeholder') ||
            ''
          ).trim();

          let hasExcludedAncestor = excludedRe.test(placeholder);
          let hasEditorHint =
            editorRe.test(placeholder) || el.classList.contains('ProseMirror');
          let parent: HTMLElement | null = el.parentElement;
          for (let d = 0; d < 6 && parent; d++) {
            const pTxt = (parent.innerText || parent.textContent || '').trim();
            if (excludedRe.test(pTxt)) {
              hasExcludedAncestor = true;
              break;
            }
            if (!hasEditorHint && editorRe.test(pTxt)) {
              hasEditorHint = true;
            }
            parent = parent.parentElement;
          }

          if (hasExcludedAncestor) continue;
          if (hasEditorHint) return i;
          if (fallbackIdx < 0) fallbackIdx = i;
        }

        return fallbackIdx;
      }, inputSelector)
      .catch(() => -1);

    if (targetIdx < 0) {
      return null;
    }
    return page.locator(inputSelector).nth(targetIdx);
  }

  async findEditorSendButton(page: Page): Promise<Locator | null> {
    const btnIdx = await page
      .evaluate(() => {
        const excludedRe = /Chào\s+|Mô tả mục tiêu|What are we making/i;
        const forbiddenCropRe = /\b(cắt|crop|huỷ|hủy|cancel)\b/i;
        const vh = window.innerHeight;
        const btns = Array.from(
          document.querySelectorAll('button, [role="button"]'),
        );

        let pillRight = 0;
        let pillCy = 0;
        for (const el of btns) {
          const b = el as HTMLElement;
          if (b.closest('.cdk-overlay-container, flow-editor-header')) continue;
          const r = b.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          const txt = (b.innerText || b.textContent || '').trim();
          if (/Nano Banana|Imagen/i.test(txt)) {
            pillRight = Math.max(pillRight, r.right);
            pillCy = r.top + r.height / 2;
          }
        }

        let arrowFallback = -1;
        let rightOfPillFallback = -1;
        let maxRightX = 0;

        for (let i = 0; i < btns.length; i++) {
          const b = btns[i] as HTMLElement;
          if (b.closest('.cdk-overlay-container, flow-editor-header')) continue;
          const st = window.getComputedStyle(b);
          const r = b.getBoundingClientRect();
          if (
            st.display === 'none' ||
            st.visibility === 'hidden' ||
            r.width <= 0 ||
            r.height <= 0 ||
            r.top < vh * 0.4
          ) {
            continue;
          }
          if (
            (b as HTMLButtonElement).disabled ||
            b.getAttribute('aria-disabled') === 'true'
          ) {
            continue;
          }

          const btnTxt = (b.innerText || b.textContent || '').trim();
          const aria = (b.getAttribute('aria-label') || '').toLowerCase();
          const tooltip = (b.getAttribute('mattooltip') || '').toLowerCase();
          const iconTxt = Array.from(b.querySelectorAll('mat-icon'))
            .map((m) => (m.textContent || '').trim().toLowerCase())
            .join(' ');

          // CẤM TUYỆT ĐỐI click nhầm nút Cắt / Crop / Huỷ / Close / Đóng (.top-right-actions)
          if (
            b.closest('.top-right-actions') ||
            /^(đóng|close)$/i.test(aria) ||
            forbiddenCropRe.test(`${btnTxt} ${aria} ${tooltip}`) ||
            /\b(crop|close)\b/.test(iconTxt)
          ) {
            continue;
          }

          let excluded = false;
          let parent: HTMLElement | null = b.parentElement;
          for (let d = 0; d < 6 && parent; d++) {
            const pTxt = (parent.innerText || parent.textContent || '').trim();
            if (excludedRe.test(pTxt)) {
              excluded = true;
              break;
            }
            parent = parent.parentElement;
          }
          if (excluded) continue;

          if (
            b.closest('flow-generate-icon-button') ||
            b.classList.contains('generate-icon-button') ||
            (b.closest('flow-edit-image-prompt-box') &&
              (/\b(arrow_forward|arrow_upward|send)\b/.test(iconTxt) ||
                /bắt đầu tạo|start generating|generate/i.test(aria)))
          ) {
            return i;
          }

          if (/\b(arrow_forward|arrow_upward|send)\b/.test(iconTxt)) {
            arrowFallback = i;
          }
          if (
            b.closest('flow-edit-image-prompt-box') &&
            /gửi|send|tạo|generate/i.test(`${aria} ${tooltip}`)
          ) {
            return i;
          }

          const cy = r.top + r.height / 2;
          if (
            pillRight > 0 &&
            r.left >= pillRight - 5 &&
            Math.abs(cy - pillCy) < 42 &&
            r.right > maxRightX
          ) {
            maxRightX = r.right;
            rightOfPillFallback = i;
          }
        }

        return arrowFallback >= 0 ? arrowFallback : rightOfPillFallback;
      })
      .catch(() => -1);

    if (btnIdx < 0) return null;
    return page.locator('button, [role="button"]').nth(btnIdx);
  }

  async findComposerModelPill(
    page: Page,
  ): Promise<{ idx: number; text: string }> {
    return page
      .evaluate(() => {
        const excludedRe = /Chào\s+|Mô tả mục tiêu|What are we making/i;
        const btns = Array.from(
          document.querySelectorAll('button, [role="button"]'),
        );
        for (let i = 0; i < btns.length; i++) {
          const b = btns[i] as HTMLElement;
          if (b.closest('.cdk-overlay-container, flow-editor-header')) {
            continue;
          }
          const r = b.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          const txt = (b.innerText || b.textContent || '').trim();
          if (!/Nano Banana|Imagen/i.test(txt)) continue;

          let excluded = false;
          let parent: HTMLElement | null = b.parentElement;
          for (let d = 0; d < 6 && parent; d++) {
            const pTxt = (parent.innerText || parent.textContent || '').trim();
            if (excludedRe.test(pTxt)) {
              excluded = true;
              break;
            }
            parent = parent.parentElement;
          }
          if (!excluded) return { idx: i, text: txt };
        }
        return { idx: -1, text: '' };
      })
      .catch(() => ({ idx: -1, text: '' }));
  }

  async safeSleep(ctrl: FlowTaskController | undefined,
    ms: number, host?: FlowHostCallbacks): Promise<void> {
    if (ctrl) {
      await host?.interruptibleSleep(ctrl, ms);
    } else {
      await new Promise((r) => setTimeout(r, ms));
    }
  }

  async physicalClickAt(
    page: Page,
    x: number,
    y: number,
  ): Promise<void> {
    await this.keepAwake?.pauseJiggleFor(3500);
    await page.mouse.click(Math.round(x), Math.round(y), {
      button: 'left',
      delay: 45,
    });
  }

  async inspectFlowPopoverState(page: Page): Promise<{
    promptBox: { left: number; top: number; width: number; height: number } | null;
    sendBox: { left: number; top: number; width: number; height: number } | null;
    mainPill: {
      cx: number;
      cy: number;
      left: number;
      top: number;
      right: number;
      bottom: number;
      text: string;
    } | null;
    level1Open: boolean;
    level1Box: { left: number; top: number; right: number; bottom: number } | null;
    ratioTrigger: {
      cx: number;
      cy: number;
      left: number;
      top: number;
      right: number;
      bottom: number;
      text: string;
    } | null;
    modelTrigger: {
      cx: number;
      cy: number;
      left: number;
      top: number;
      right: number;
      bottom: number;
      text: string;
    } | null;
    level2Open: boolean;
  }> {
    return page
      .evaluate(() => {
        const vw = window.innerWidth || 1280;
        const vh = window.innerHeight || 720;
        const excludedHeaderRe = /Chào\s+|Mô tả mục tiêu|What are we making/i;
        const modelNameRe = /Nano\s*Banana|Imagen/i;
        const creditRe = /tín dụng|credits?/i;
        const ratioHintRe =
          /gốc|original|\d{1,2}:\d{1,2}|màn hình rộng|widescreen|toàn cảnh|điện ảnh|chân dung|vuông|biểu ngữ|tin bài|áp phích/i;

        const norm = (s: string) =>
          String(s || '')
            .replace(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/gu, ' ')
            .replace(
              /\b(keyboard_arrow_down|arrow_drop_down|arrow_drop_up|expand_more|expand_less|check|crop|aspect_ratio|photo_size_select_large|crop_landscape|crop_portrait|crop_square)\b/gi,
              ' ',
            )
            .replace(/[\u25BC\u25BE\u25B2\u25B4\u2713]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();

        const isVisible = (el: Element): boolean => {
          const st = window.getComputedStyle(el);
          if (
            st.display === 'none' ||
            st.visibility === 'hidden' ||
            parseFloat(st.opacity || '1') === 0
          ) {
            return false;
          }
          const r = el.getBoundingClientRect();
          return (
            r.width > 0 &&
            r.height > 0 &&
            r.bottom > 0 &&
            r.right > 0 &&
            r.left < vw &&
            r.top < vh
          );
        };

        const toRectObj = (r: DOMRect, el: HTMLElement) => ({
          cx: r.left + r.width / 2,
          cy: r.top + r.height / 2,
          left: r.left,
          top: r.top,
          right: r.right,
          bottom: r.bottom,
          text: norm(el.innerText || el.textContent || ''),
        });

        // 1. Locate bottom prompt textarea/contenteditable
        let promptBox: {
          left: number;
          top: number;
          width: number;
          height: number;
        } | null = null;
        const inputEls = Array.from(
          document.querySelectorAll(
            'flow-edit-image-prompt-box textarea, flow-edit-image-prompt-box [contenteditable="true"], textarea, [contenteditable="true"], input[type="text"], input:not([type])',
          ),
        ) as HTMLElement[];
        let bestInputScore = -Infinity;
        for (const el of inputEls) {
          if (!isVisible(el)) continue;
          if (el.closest('flow-editor-header, flow-navigation-rail')) continue;
          const r = el.getBoundingClientRect();
          if (r.top < vh * 0.4 || r.width < 120) continue;
          const hint = `${el.getAttribute('placeholder') || ''} ${el.getAttribute('aria-label') || ''} ${el.innerText || ''}`;
          let score = r.top + Math.min(r.width, 600) * 0.1;
          if (/thay đổi điều gì|what would you like/i.test(hint)) score += 500;
          if (el.closest('flow-edit-image-prompt-box')) score += 300;
          if (score > bestInputScore) {
            bestInputScore = score;
            promptBox = {
              left: r.left,
              top: r.top,
              width: r.width,
              height: r.height,
            };
          }
        }

        // 2. Locate send arrow button near bottom composer
        let sendBox: {
          left: number;
          top: number;
          width: number;
          height: number;
        } | null = null;
        const allBtns = Array.from(
          document.querySelectorAll('button, [role="button"]'),
        ) as HTMLElement[];
        for (const b of allBtns) {
          if (!isVisible(b)) continue;
          if (b.closest('.cdk-overlay-container, flow-editor-header')) continue;
          const r = b.getBoundingClientRect();
          if (r.top < vh * 0.45) continue;
          const iconTxt = Array.from(b.querySelectorAll('mat-icon'))
            .map((m) => (m.textContent || '').trim().toLowerCase())
            .join(' ');
          if (
            b.closest('flow-generate-icon-button') ||
            (b.closest('flow-edit-image-prompt-box') &&
              /\b(arrow_forward|arrow_upward|send)\b/.test(iconTxt))
          ) {
            sendBox = {
              left: r.left,
              top: r.top,
              width: r.width,
              height: r.height,
            };
            break;
          }
        }

        // 3. Locate Layer 0: Bottom composer Model Pill (`mainPill`)
        let mainPill: ReturnType<typeof toRectObj> | null = null;
        let bestPillScore = -Infinity;
        for (const el of allBtns) {
          if (!isVisible(el)) continue;
          if (el.closest('flow-editor-header, flow-navigation-rail')) continue;
          if (
            el.closest(
              '[role="listbox"], [role="menu"], [role="option"], [role="menuitem"], mat-option',
            )
          ) {
            continue;
          }
          const r = el.getBoundingClientRect();
          if (r.width < 70 || r.width > 380 || r.height < 24 || r.height > 74) {
            continue;
          }
          if (r.top < vh * 0.35) continue;
          const txt = norm(el.innerText || el.textContent || '');
          if (!modelNameRe.test(txt) || creditRe.test(txt)) continue;

          let excluded = false;
          let p: HTMLElement | null = el.parentElement;
          for (let d = 0; d < 6 && p; d++) {
            if (excludedHeaderRe.test(p.innerText || p.textContent || '')) {
              excluded = true;
              break;
            }
            p = p.parentElement;
          }
          if (excluded) continue;

          let score = r.top * 2;
          if (el.closest('flow-edit-image-prompt-box')) score += 400;
          if (
            el.closest(
              '[role="dialog"], .flow-model-picker-panel, [data-radix-popper-content-wrapper]',
            )
          ) {
            score -= 600;
          }
          const refTop = sendBox?.top ?? promptBox?.top;
          if (refTop !== undefined && Math.abs(r.top - refTop) < 90) {
            score += 350;
          }
          if (sendBox && r.right <= sendBox.left + 20) {
            score += 100;
          }
          if (score > bestPillScore) {
            bestPillScore = score;
            mainPill = toRectObj(r, el);
          }
        }

        if (!mainPill) {
          return {
            promptBox,
            sendBox,
            mainPill: null,
            level1Open: false,
            level1Box: null,
            ratioTrigger: null,
            modelTrigger: null,
            level2Open: false,
          };
        }

        // 4. Collect trigger candidates sitting strictly ABOVE mainPill (potential Level 1 triggers)
        const triggerNodes = Array.from(
          document.querySelectorAll(
            'button, [role="button"], [role="combobox"], mat-select, [aria-haspopup]',
          ),
        ) as HTMLElement[];
        const candidatesAbove: Array<{
          el: HTMLElement;
          rect: DOMRect;
          info: ReturnType<typeof toRectObj>;
        }> = [];
        const seenTrigger = new Set<HTMLElement>();

        for (const el of triggerNodes) {
          if (seenTrigger.has(el)) continue;
          seenTrigger.add(el);
          if (!isVisible(el)) continue;
          if (el.closest('flow-editor-header, flow-navigation-rail')) continue;
          if (
            el.matches(
              '[role="option"], [role="menuitem"], [role="menuitemradio"], [role="radio"], mat-option',
            ) ||
            el.closest('[role="listbox"], [role="menu"]')
          ) {
            continue;
          }
          const r = el.getBoundingClientRect();
          if (r.top < 75) continue;
          if (r.bottom > mainPill.top + 18 || r.top >= mainPill.top - 22) {
            continue;
          }
          if (r.width < 95 || r.width > 480 || r.height < 24 || r.height > 76) {
            continue;
          }
          const cx = r.left + r.width / 2;
          if (Math.abs(cx - mainPill.cx) > 540) continue;
          const info = toRectObj(r, el);
          if (!info.text || creditRe.test(info.text)) continue;
          candidatesAbove.push({ el, rect: r, info });
        }

        // 5. Identify Layer 1 Settings Popover above `mainPill`
        let level1ContainerEl: HTMLElement | null = null;
        let level1Box: {
          left: number;
          top: number;
          right: number;
          bottom: number;
        } | null = null;
        let bestContainerScore = -Infinity;

        const panelEls = Array.from(
          document.querySelectorAll(
            '.cdk-overlay-container .flow-model-picker-panel, .cdk-overlay-container .cdk-overlay-pane, [data-radix-popper-content-wrapper], [role="dialog"], div, section',
          ),
        ) as HTMLElement[];

        for (const el of panelEls) {
          if (!isVisible(el)) continue;
          if (el.closest('flow-editor-header, flow-navigation-rail')) continue;
          const r = el.getBoundingClientRect();
          if (r.width < 150 || r.width > 560 || r.height < 85 || r.height > 460) {
            continue;
          }
          if (r.bottom > mainPill.top + 40 || r.top >= mainPill.top - 60) {
            continue;
          }
          if (r.bottom < mainPill.top - 160) continue;

          const txt = norm(el.innerText || el.textContent || '');
          const hasCredit = creditRe.test(txt);
          const insideTriggers = candidatesAbove.filter((c) => el.contains(c.el));
          const hasModelTrig = insideTriggers.some((c) =>
            modelNameRe.test(c.info.text),
          );
          const hasUpperNonModelTrig = insideTriggers.some(
            (c) => !modelNameRe.test(c.info.text),
          );

          if (
            (!hasCredit && !(hasModelTrig && hasUpperNonModelTrig)) ||
            (!hasModelTrig && !hasCredit)
          ) {
            continue;
          }

          const area = r.width * r.height;
          let score = 10_000_000 - area;
          if (hasCredit) score += 2_000_000;
          if (hasModelTrig && hasUpperNonModelTrig) score += 2_000_000;
          if (score > bestContainerScore) {
            bestContainerScore = score;
            level1ContainerEl = el;
            level1Box = {
              left: r.left,
              top: r.top,
              right: r.right,
              bottom: r.bottom,
            };
          }
        }

        // Fallback container detection: vertically stacked pair of dropdown triggers above mainPill
        let stackedPair: {
          upper: (typeof candidatesAbove)[number];
          lower: (typeof candidatesAbove)[number];
        } | null = null;
        const modelCands = candidatesAbove
          .filter((c) => modelNameRe.test(c.info.text))
          .sort((a, b) => b.rect.top - a.rect.top);

        for (const mCand of modelCands) {
          const upperCands = candidatesAbove
            .filter(
              (c) =>
                !modelNameRe.test(c.info.text) &&
                c.rect.top < mCand.rect.top - 4 &&
                mCand.rect.top - c.rect.bottom <= 52 &&
                Math.min(c.rect.right, mCand.rect.right) -
                  Math.max(c.rect.left, mCand.rect.left) >=
                  60,
            )
            .sort((a, b) => b.rect.top - a.rect.top);
          if (upperCands.length > 0) {
            stackedPair = { upper: upperCands[0], lower: mCand };
            break;
          }
        }

        let modelTrigger: ReturnType<typeof toRectObj> | null = null;
        let ratioTrigger: ReturnType<typeof toRectObj> | null = null;

        if (level1ContainerEl) {
          const inner = candidatesAbove.filter((c) =>
            level1ContainerEl!.contains(c.el),
          );
          const mInside = inner
            .filter((c) => modelNameRe.test(c.info.text))
            .sort((a, b) => b.rect.top - a.rect.top)[0];
          if (mInside) {
            modelTrigger = mInside.info;
            const rInside = inner
              .filter(
                (c) =>
                  !modelNameRe.test(c.info.text) &&
                  c.rect.top < mInside.rect.top - 4 &&
                  c.rect.bottom <= mInside.rect.top + 18,
              )
              .sort((a, b) => b.rect.top - a.rect.top)[0];
            if (rInside) {
              ratioTrigger = rInside.info;
            }
          } else {
            const rOnly = inner
              .filter((c) => ratioHintRe.test(c.info.text))
              .sort((a, b) => a.rect.top - b.rect.top)[0];
            if (rOnly) ratioTrigger = rOnly.info;
          }
        }

        if ((!modelTrigger || !ratioTrigger) && stackedPair) {
          modelTrigger = stackedPair.lower.info;
          ratioTrigger = stackedPair.upper.info;
          if (!level1Box) {
            level1Box = {
              left: Math.min(ratioTrigger.left, modelTrigger.left) - 12,
              top: ratioTrigger.top - 12,
              right: Math.max(ratioTrigger.right, modelTrigger.right) + 12,
              bottom: modelTrigger.bottom + 42,
            };
          }
        }

        const level1Open = Boolean(level1Box && (modelTrigger || ratioTrigger));

        // 6. Detect whether any Layer 2 floating menu/listbox is currently open above triggers
        let level2Open = false;
        const refTriggerTop = Math.max(
          ratioTrigger?.top ?? 0,
          modelTrigger?.top ?? 0,
          mainPill.top - 80,
        );
        const level2Containers = Array.from(
          document.querySelectorAll(
            '[role="listbox"], [role="menu"], .flow-select-panel, [data-radix-popper-content-wrapper]',
          ),
        ) as HTMLElement[];
        for (const el of level2Containers) {
          if (!isVisible(el)) continue;
          if (level1ContainerEl && el === level1ContainerEl) continue;
          const r = el.getBoundingClientRect();
          if (r.top < refTriggerTop && r.bottom <= mainPill.top + 20) {
            const optCount = el.querySelectorAll(
              '[role="option"], [role="menuitem"], [role="menuitemradio"], [role="radio"], mat-option, button, li',
            ).length;
            if (optCount >= 2) {
              level2Open = true;
              break;
            }
          }
        }

        return {
          promptBox,
          sendBox,
          mainPill,
          level1Open,
          level1Box,
          ratioTrigger,
          modelTrigger,
          level2Open,
        };
      })
      .catch(() => ({
        promptBox: null,
        sendBox: null,
        mainPill: null,
        level1Open: false,
        level1Box: null,
        ratioTrigger: null,
        modelTrigger: null,
        level2Open: false,
      }));
  }

  async findLevel2OptionPoint(
    page: Page,
    params: {
      kind: 'model' | 'ratio';
      targetValue: string;
      triggerTop: number;
      triggerBottom: number;
      mainPillTop: number;
      level1Box?: { left: number; top: number; right: number; bottom: number } | null;
    },
  ): Promise<{ cx: number; cy: number; text: string } | null> {
    return page
      .evaluate(
        ({ kind, targetValue, triggerTop, triggerBottom, mainPillTop, level1Box }) => {
          const vw = window.innerWidth || 1280;
          const vh = window.innerHeight || 720;
          const creditRe = /tín dụng|credits?/i;
          const modelNameRe = /Nano\s*Banana|Imagen/i;

          const norm = (s: string) =>
            String(s || '')
              .replace(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/gu, ' ')
              .replace(
                /\b(keyboard_arrow_down|arrow_drop_down|arrow_drop_up|expand_more|expand_less|check|crop|aspect_ratio|photo_size_select_large|crop_landscape|crop_portrait|crop_square)\b/gi,
                ' ',
              )
              .replace(/[\u25BC\u25BE\u25B2\u25B4\u2713]/g, ' ')
              .replace(/\s+/g, ' ')
              .trim();

          const isVisible = (el: Element): boolean => {
            const st = window.getComputedStyle(el);
            if (
              st.display === 'none' ||
              st.visibility === 'hidden' ||
              parseFloat(st.opacity || '1') === 0
            ) {
              return false;
            }
            const r = el.getBoundingClientRect();
            return (
              r.width > 0 &&
              r.height > 0 &&
              r.bottom > 0 &&
              r.right > 0 &&
              r.left < vw &&
              r.top < vh
            );
          };

          const detectModelId = (raw: string): string => {
            const clean = norm(raw).toLowerCase();
            if (!clean) return 'unknown';
            if (/\bnano\s*banana\s*3\b/i.test(clean)) {
              return 'nano_banana_3';
            }
            if (/\bnano\s*banana\s*2\s*lite\b/i.test(clean)) {
              return 'nano_banana_2_lite';
            }
            if (/\bnano\s*banana\s*2\.1\b/i.test(clean)) {
              return 'nano_banana_2_1';
            }
            if (/\bnano\s*banana\s*pro\b/i.test(clean)) {
              return 'nano_banana_pro';
            }
            if (/\bimagen\s*4\b/i.test(clean)) {
              return 'imagen_4';
            }
            return 'unknown';
          };

          const extractRatioToks = (raw: string): string[] => {
            const n = norm(raw);
            const res: string[] = [];
            const re = /(?:^|[^\d:])(\d{1,2}:\d{1,2})(?=[^\d:]|$)/g;
            let m: RegExpExecArray | null;
            while ((m = re.exec(n)) !== null) {
              res.push(m[1]);
            }
            return res;
          };

          const secondaryMap: Record<string, string[]> = {
            '8:1': ['biểu ngữ rộng', 'wide banner'],
            '4:1': ['toàn cảnh', 'panorama'],
            '21:9': ['điện ảnh', 'cinematic'],
            '16:9': ['màn hình rộng', 'widescreen', 'khung ngang', 'landscape'],
            '1:8': ['hình chữ nhật đứng'],
            '1:4': ['biểu ngữ dọc', 'tall banner'],
            '9:16': ['tin bài', 'stories'],
            '2:3': ['áp phích', 'poster'],
            '3:4': ['chân dung', 'portrait'],
            '4:5': ['bài đăng mạng xã hội'],
            '1:1': ['ảnh đại diện', 'vuông', 'square'],
          };

          const cleanTarget = norm(targetValue);
          const expectedModelId =
            kind === 'model' ? detectModelId(cleanTarget) : 'unknown';
          const wantOriginal =
            kind === 'ratio' &&
            (!cleanTarget ||
              cleanTarget.toLowerCase() === 'gốc' ||
              cleanTarget.toLowerCase() === 'original');

          const candidates = Array.from(
            document.querySelectorAll(
              '[role="option"], [role="menuitem"], [role="menuitemradio"], [role="radio"], [data-radix-collection-item], mat-option, li, button, [role="button"], div',
            ),
          ) as HTMLElement[];

          let best: { cx: number; cy: number; text: string; score: number } | null =
            null;

          for (const el of candidates) {
            if (!isVisible(el)) continue;
            if (el.closest('flow-editor-header, flow-navigation-rail')) continue;

            const r = el.getBoundingClientRect();
            // Atomic option box bounds (reject outer grids & full-screen overlays)
            if (r.width < 38 || r.width > 390 || r.height < 22 || r.height > 96) {
              continue;
            }
            // Must NOT touch mainPill at bottom
            if (r.top >= mainPillTop - 16) continue;
            // Must NOT click the Level-1 trigger row itself
            if (
              Math.abs(r.top - triggerTop) < 10 &&
              Math.abs(r.bottom - triggerBottom) < 10
            ) {
              continue;
            }
            // Level 2 opens upward above the clicked trigger
            if (r.bottom > triggerTop + 20) continue;

            const isSemantic = el.matches(
              '[role="option"], [role="menuitem"], [role="menuitemradio"], [role="radio"], [data-radix-collection-item], mat-option, button, [role="button"], li',
            );
            const inFloatingPortal = Boolean(
              el.closest(
                '[role="listbox"], [role="menu"], .flow-select-panel, [data-radix-popper-content-wrapper], .cdk-overlay-pane',
              ),
            );
            if (!isSemantic) {
              const cursor = window.getComputedStyle(el).cursor;
              if (!inFloatingPortal && cursor !== 'pointer') continue;
            }

            const txt = norm(el.innerText || el.textContent || '');
            if (!txt || txt.length > 75 || creditRe.test(txt)) continue;

            if (kind === 'model') {
              if (!modelNameRe.test(txt)) continue;
              const actualId = detectModelId(txt);
              if (expectedModelId !== 'unknown') {
                if (actualId !== expectedModelId) continue;
              } else if (!txt.toLowerCase().includes(cleanTarget.toLowerCase())) {
                continue;
              }
            } else {
              if (modelNameRe.test(txt)) continue;
              const toks = extractRatioToks(txt);
              if (toks.length > 1) continue;
              if (wantOriginal) {
                if (
                  toks.length > 0 ||
                  !/(?:^|[\s(])(gốc|original)(?:[\s)]|$)/i.test(txt)
                ) {
                  continue;
                }
              } else if (toks.length === 1) {
                if (toks[0] !== cleanTarget) continue;
              } else {
                const kws = secondaryMap[cleanTarget] || [];
                const low = txt.toLowerCase();
                if (!kws.some((kw) => low.includes(kw))) continue;
              }
            }

            let score = 0;
            if (r.top < triggerTop - 4) score += 500;
            if (inFloatingPortal) score += 300;
            if (isSemantic) score += 200;
            if (
              level1Box &&
              (r.bottom <= level1Box.top + 8 ||
                r.right <= level1Box.left + 8 ||
                r.left >= level1Box.right - 8)
            ) {
              score += 180;
            }
            // Smaller atomic item beats outer row wrapper of same semantic rank
            score -= (r.width * r.height) / 1000;

            if (!best || score > best.score) {
              best = {
                cx: r.left + r.width / 2,
                cy: r.top + r.height / 2,
                text: txt,
                score,
              };
            }
          }

          return best ? { cx: best.cx, cy: best.cy, text: best.text } : null;
        },
        params,
      )
      .catch(() => null);
  }

  async closePickerPopoverCleanly(page: Page,
    ctrl?: FlowTaskController, host?: FlowHostCallbacks): Promise<void> {
    // Strictly NEVER press Escape when no `.cdk-overlay-pane` is visible
    if (await hasVisibleCdkOverlayPane(page)) {
      await page
        .evaluate(() => {
          const bd = document.querySelector(
            '.cdk-overlay-backdrop-showing, .cdk-overlay-backdrop',
          ) as HTMLElement | null;
          if (bd) bd.click();
        })
        .catch(() => undefined);
      await this.safeSleep(ctrl, 180, host);

      if (await hasVisibleCdkOverlayPane(page)) {
        await page
          .evaluate(() => {
            const trig = document.querySelector(
              'div.base-prompt-box button.settings-trigger-button, flow-base-prompt-box button.settings-trigger-button, flow-edit-image-prompt-box button.settings-trigger-button',
            ) as HTMLElement | null;
            if (trig) HTMLElement.prototype.click.call(trig);
          })
          .catch(() => undefined);
        await this.safeSleep(ctrl, 180, host);
      }

      if (await hasVisibleCdkOverlayPane(page)) {
        await page.keyboard.press('Escape').catch(() => undefined);
        await this.safeSleep(ctrl, 180, host);
      }
      return;
    }

    const pre = await this.inspectFlowPopoverState(page);
    if (pre.level1Open || pre.level2Open) {
      if (pre.promptBox) {
        await this.physicalClickAt(
          page,
          pre.promptBox.left + Math.min(36, pre.promptBox.width * 0.25),
          pre.promptBox.top + Math.min(18, pre.promptBox.height / 2),
        ).catch(() => undefined);
        await this.safeSleep(ctrl, 200, host);
      }

      const after = await this.inspectFlowPopoverState(page);
      if ((after.level1Open || after.level2Open) && (await hasVisibleCdkOverlayPane(page))) {
        await page.keyboard.press('Escape').catch(() => undefined);
        await this.safeSleep(ctrl, 180, host);
      }
    }
    await this.nav.closeFloatingMenusIfOpen(page);
  }

  async configureEditorModelAndAspectRatio(page: Page,
    params: {
      targetModel: string;
      targetAspectRatio: string;
      targetResolution?: FlowNativeResolution;
      thinkingLevel?: FlowThinkingLevel;
      isFirstImage?: boolean;
      enforceAspectRatio?: boolean;
      sessionConfiguredCache?: Banana3SessionCache;
      ctrl?: FlowTaskController;
    }, host?: FlowHostCallbacks): Promise<{
    ok: boolean;
    popoverOpened: boolean;
    modelChanged: boolean;
    modelConfirmed: boolean;
    modelLabel: string;
    ratioConfirmed: boolean;
    ratioSkippedOriginal: boolean;
    ratioPrevLabel: string;
    ratioDisplayLabel: string;
    resolutionConfirmed?: boolean;
    thinkingConfirmed?: boolean;
    summaryStepLog: string;
    warning?: string;
  }> {
    const cleanModel = normalizePopoverText(params.targetModel || FLOW_DEFAULT_MODEL) || FLOW_DEFAULT_MODEL;
    const cleanRatio = normalizePopoverText(params.targetAspectRatio || '16:9') || '16:9';
    const ratioDisplayLabel = formatAspectRatioDisplayLabel(cleanRatio);
    const enforceRatio = params.enforceAspectRatio !== false;
    const wantOriginal = isOriginalAspectTarget(cleanRatio);
    const ctrl = params.ctrl;

    // Prefer the new Angular Google Flow Settings Trigger Popover when present
    const hasNewSettingsTrigger = await page
      .evaluate(() => {
        const selectors = [
          'div.base-prompt-box button.settings-trigger-button',
          'flow-base-prompt-box button.settings-trigger-button',
          'flow-edit-image-prompt-box button.settings-trigger-button',
          'button[aria-label="Điều kiện kích hoạt cài đặt"]',
          'button[aria-label="Settings trigger"]',
        ];
        for (const sel of selectors) {
          const btn = document.querySelector(sel) as HTMLElement | null;
          if (!btn) continue;
          const r = btn.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) return true;
        }
        return false;
      })
      .catch(() => false);

    if (hasNewSettingsTrigger) {
      const res = await ensureBanana3SettingsConfigured(page, {
        targetModel: cleanModel,
        targetAspectRatio: cleanRatio,
        targetResolution: params.targetResolution || '2K',
        thinkingLevel: params.thinkingLevel || 'medium',
        enforceAspectRatio: enforceRatio,
        sessionConfiguredCache: params.sessionConfiguredCache,
        onLog: (lvl, msg) => host?.addLog('task1', lvl, msg),
      });
      return {
        ok: res.ok,
        popoverOpened: res.popoverOpened,
        modelChanged: res.modelChanged,
        modelConfirmed: res.modelConfirmed,
        modelLabel: res.modelLabel,
        ratioConfirmed: res.ratioConfirmed,
        ratioSkippedOriginal: res.ratioSkippedOriginal,
        ratioPrevLabel: res.ratioPrevLabel,
        ratioDisplayLabel: res.ratioDisplayLabel,
        resolutionConfirmed: res.resolutionConfirmed,
        thinkingConfirmed: res.thinkingConfirmed,
        summaryStepLog: res.summaryStepLog,
        warning: res.warning,
      };
    }

    // Bước 1: Mở Khung Cài Đặt Tầng 1 bằng chuột vật lý vào mainPill
    const deepProfile = this.overnightMode?.getDeepProfile();
    const level1WaitTries = deepProfile?.enabled ? 4 : 2;
    const level1SettleMs = deepProfile?.enabled ? deepProfile.flowPopoverSettleMs : 320;
    const ensureLevel1Open = async () => {
      let state = await this.inspectFlowPopoverState(page);
      if (state.level1Open && (state.ratioTrigger || state.modelTrigger)) {
        return state;
      }
      if (!state.mainPill) return state;

      for (let openTry = 0; openTry < level1WaitTries; openTry++) {
        if (ctrl) await host?.checkPauseOrStop(ctrl);
        const cur = await this.inspectFlowPopoverState(page);
        if (cur.level1Open && (cur.ratioTrigger || cur.modelTrigger)) {
          return cur;
        }
        if (!cur.mainPill) return cur;

        await this.physicalClickAt(page, cur.mainPill.cx, cur.mainPill.cy).catch(
          () => undefined,
        );
        await this.safeSleep(ctrl, level1SettleMs, host);

        for (let w = 0; w < 6; w++) {
          state = await this.inspectFlowPopoverState(page);
          if (state.level1Open && (state.ratioTrigger || state.modelTrigger)) {
            return state;
          }
          await this.safeSleep(ctrl, 120, host);
        }
      }
      return state;
    };

    let state = await ensureLevel1Open();
    if (!state.level1Open) {
      return {
        ok: false,
        popoverOpened: false,
        modelChanged: false,
        modelConfirmed: false,
        modelLabel: cleanModel,
        ratioConfirmed: false,
        ratioSkippedOriginal: wantOriginal,
        ratioPrevLabel: '',
        ratioDisplayLabel,
        summaryStepLog: 'Không mở được Popover cài đặt tầng 1',
        warning: `Không mở được bảng cài đặt Google Flow để thiết lập ${cleanModel} / ${cleanRatio}.`,
      };
    }

    // Bước 2: Kiểm tra & Chọn Model qua Dropdown Tầng 2 (CHỈ thao tác khi lệch Model)
    let modelChanged = false;
    let modelConfirmed = false;
    const modelTrigText = state.modelTrigger?.text || '';
    if (modelTrigText && matchesTargetModel(modelTrigText, cleanModel)) {
      modelConfirmed = true;
    } else if (state.modelTrigger && state.mainPill) {
      for (let mTry = 0; mTry < 2; mTry++) {
        if (ctrl) await host?.checkPauseOrStop(ctrl);
        state = await ensureLevel1Open();
        if (!state.modelTrigger || !state.mainPill) break;

        if (matchesTargetModel(state.modelTrigger.text, cleanModel)) {
          modelConfirmed = true;
          break;
        }

        await this.physicalClickAt(
          page,
          state.modelTrigger.cx,
          state.modelTrigger.cy,
        ).catch(() => undefined);
        await this.safeSleep(ctrl, 320, host);

        let modelOpt: { cx: number; cy: number; text: string } | null = null;
        for (let w = 0; w < 4; w++) {
          modelOpt = await this.findLevel2OptionPoint(page, {
            kind: 'model',
            targetValue: cleanModel,
            triggerTop: state.modelTrigger.top,
            triggerBottom: state.modelTrigger.bottom,
            mainPillTop: state.mainPill.top,
            level1Box: state.level1Box,
          });
          if (modelOpt) break;
          await this.safeSleep(ctrl, 90, host);
        }

        if (modelOpt) {
          await this.physicalClickAt(page, modelOpt.cx, modelOpt.cy).catch(
            () => undefined,
          );
          await this.safeSleep(ctrl, 360, host);
          modelChanged = true;
          state = await ensureLevel1Open();
          if (
            state.modelTrigger &&
            matchesTargetModel(state.modelTrigger.text, cleanModel)
          ) {
            modelConfirmed = true;
            break;
          }
        }
      }
    }

    // Bước 3: Mở Ô Khung Ảnh (Ô trên trong Tầng 1) & Chọn `16:9` (hoặc tỷ lệ mục tiêu)
    let ratioConfirmed = false;
    let ratioSkippedOriginal = false;
    let ratioPrevLabel = state.ratioTrigger?.text || 'Gốc';
    let lastRatioReason = '';

    const maxRatioTries = this.overnightMode?.isOvernightEnabled()
      ? this.overnightMode.getDeepProfile().flowPopoverVerifyTries
      : 3;
    const ratioSettleMs = this.overnightMode?.isOvernightEnabled() ? 550 : 320;
    if (enforceRatio) {
      for (let rTry = 0; rTry < maxRatioTries; rTry++) {
        if (ctrl) await host?.checkPauseOrStop(ctrl);
        state = await ensureLevel1Open();
        if (!state.ratioTrigger || !state.mainPill) {
          lastRatioReason =
            'Không tìm thấy ô chọn Khung ảnh (Ô trên) trong bảng cài đặt Tầng 1.';
          await this.safeSleep(ctrl, 250, host);
          continue;
        }

        if (rTry === 0) {
          ratioPrevLabel = state.ratioTrigger.text || 'Gốc';
        }

        if (matchesTargetAspectRatio(state.ratioTrigger.text, cleanRatio)) {
          ratioConfirmed = true;
          ratioSkippedOriginal = wantOriginal;
          break;
        }

        await this.physicalClickAt(
          page,
          state.ratioTrigger.cx,
          state.ratioTrigger.cy,
        ).catch(() => undefined);
        await this.safeSleep(ctrl, ratioSettleMs, host);

        let ratioOpt: { cx: number; cy: number; text: string } | null = null;
        for (let w = 0; w < 5; w++) {
          ratioOpt = await this.findLevel2OptionPoint(page, {
            kind: 'ratio',
            targetValue: cleanRatio,
            triggerTop: state.ratioTrigger.top,
            triggerBottom: state.ratioTrigger.bottom,
            mainPillTop: state.mainPill.top,
            level1Box: state.level1Box,
          });
          if (ratioOpt) break;
          await this.safeSleep(ctrl, 85, host);
        }

        if (!ratioOpt) {
          lastRatioReason = `Không tìm thấy tùy chọn "${ratioDisplayLabel}" trong lưới Khung ảnh Tầng 2.`;
          await this.safeSleep(ctrl, 220, host);
          continue;
        }

        await this.physicalClickAt(page, ratioOpt.cx, ratioOpt.cy).catch(
          () => undefined,
        );
        await this.safeSleep(ctrl, 360, host);

        // Kiểm chứng bắt buộc trạng thái ô Khung ảnh trên Tầng 1 (nếu Tầng 1 tự đóng thì mở lại kiểm tra)
        let after = await this.inspectFlowPopoverState(page);
        if (!after.level1Open || !after.ratioTrigger) {
          after = await ensureLevel1Open();
        }
        if (
          after.ratioTrigger &&
          matchesTargetAspectRatio(after.ratioTrigger.text, cleanRatio)
        ) {
          ratioConfirmed = true;
          ratioSkippedOriginal = wantOriginal;
          break;
        }
        lastRatioReason = `Đã bấm "${ratioOpt.text}" nhưng ô Tầng 1 vẫn hiển thị "${
          after.ratioTrigger?.text || 'không rõ'
        }".`;
      }
    } else {
      ratioConfirmed = true;
      ratioSkippedOriginal = wantOriginal;
    }

    // Buoc 4: Dong gon Popover de lo vung nhap Prompt & nut Gui (->)
    await this.closePickerPopoverCleanly(page, ctrl, host);

    const modelSummary = modelChanged
      ? modelConfirmed
        ? `Chọn Model (${cleanModel})`
        : `Chưa xác nhận Model (${cleanModel})`
      : modelConfirmed
        ? `Model giữ nguyên (${cleanModel})`
        : `Model (${cleanModel})`;

    const ratioSummary = !enforceRatio
      ? 'Giữ khung hiện tại'
      : wantOriginal
        ? ratioConfirmed
          ? `Giữ khung "${ratioPrevLabel || 'Gốc'}"`
          : `Chưa xác nhận khung "Gốc"`
        : ratioConfirmed
          ? matchesTargetAspectRatio(ratioPrevLabel, cleanRatio)
            ? `Khung giữ sẵn "${ratioDisplayLabel}"`
            : `Mở ô "${ratioPrevLabel || 'Gốc'}" chọn khung "${ratioDisplayLabel}" thành công`
          : `Chưa xác nhận chọn khung "${ratioDisplayLabel}"`;

    const summaryStepLog = `Đã mở bảng cài đặt -> ${modelSummary} -> ${ratioSummary}`;

    return {
      ok: (modelConfirmed || !state.modelTrigger) && ratioConfirmed,
      popoverOpened: true,
      modelChanged,
      modelConfirmed,
      modelLabel: cleanModel,
      ratioConfirmed,
      ratioSkippedOriginal,
      ratioPrevLabel,
      ratioDisplayLabel,
      summaryStepLog,
      warning: !ratioConfirmed && lastRatioReason ? lastRatioReason : undefined,
    };
  }

  async probeCurrentGenerationState(
    page: Page,
  ): Promise<FlowGenerationProbe> {
    return page
      .evaluate(() => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const url = window.location.href;
        const inEditor = /\/edit\//i.test(url);

        const isVisible = (el: Element): boolean => {
          const st = window.getComputedStyle(el);
          if (
            st.display === 'none' ||
            st.visibility === 'hidden' ||
            parseFloat(st.opacity || '1') === 0
          ) {
            return false;
          }
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        };

        // 1. Scan percent text nodes (/^\s*\d{1,3}%\s*$/) in history panel and center stage
        let percentValue: number | null = null;
        let percentText: string | null = null;
        const percentRe = /^\s*(\d{1,3})%\s*$/;
        const textCandidates = Array.from(
          document.querySelectorAll(
            'flow-editor-history-panel span, flow-editor-history-panel div, flow-editor-history-panel p, span, div, p',
          ),
        );
        for (let i = 0; i < textCandidates.length; i++) {
          const el = textCandidates[i];
          if (el.childElementCount > 0) continue;
          if (
            el.closest(
              'flow-editor-header, flow-footer-disclaimer, flow-edit-image-prompt-box, .cdk-overlay-container',
            )
          ) {
            continue;
          }
          if (!isVisible(el)) continue;
          const r = el.getBoundingClientRect();
          if (r.top < 75) continue;
          const txt = (el.textContent || '').trim();
          const m = txt.match(percentRe);
          if (m) {
            const pct = Number(m[1]);
            if (Number.isFinite(pct) && pct >= 0 && pct <= 100) {
              percentValue = pct;
              percentText = txt;
              break;
            }
          }
        }

        const isNewAngularEditor =
          Boolean(document.querySelector('flow-editor-page')) &&
          !document.querySelector('flow-navigation-rail');

        // 2. Check active Filmstrip thumb + history/center aria-busy (strictly skip false positives on new Angular SPA)
        const activeRailBtn = document.querySelector(
          'flow-navigation-rail button.thumbnail-button.active, flow-navigation-rail button[aria-current="true"]',
        );
        const activeThumbBusy =
          activeRailBtn?.getAttribute('aria-busy') === 'true';

        const stageBusyNodes = isNewAngularEditor
          ? []
          : Array.from(document.querySelectorAll('[aria-busy="true"]')).filter((el) => {
              if (
                el.closest(
                  'flow-navigation-rail, flow-editor-header, flow-footer-disclaimer, .cdk-overlay-container',
                )
              ) {
                return false;
              }
              return isVisible(el);
            });
        const hasAriaBusy = isNewAngularEditor
          ? false
          : activeThumbBusy || stageBusyNodes.length > 0;

        const hasProgressbar = isNewAngularEditor
          ? false
          : Array.from(
              document.querySelectorAll(
                '[role="progressbar"], mat-spinner, mat-progress-bar',
              ),
            ).some((el) => {
              if (
                el.closest(
                  'flow-editor-header, flow-footer-disclaimer, .cdk-overlay-container, .flow-snackbar-panel, mat-snack-bar-container',
                )
              ) {
                return false;
              }
              if (!isVisible(el)) return false;
              return el.getBoundingClientRect().top >= 75;
            });

        const hasShimmerOrLoadingClass = isNewAngularEditor
          ? false
          : Array.from(
              document.querySelectorAll(
                'flow-editor-history-panel [class*="shimmer" i], flow-editor-history-panel [class*="skeleton" i], flow-editor-history-panel [class*="loading" i], main [class*="shimmer" i], main [class*="skeleton" i]',
              ),
            ).some((el) => {
              if (
                el.closest(
                  'flow-editor-header, flow-footer-disclaimer, flow-edit-image-prompt-box, .cdk-overlay-container, flow-navigation-rail',
                )
              ) {
                return false;
              }
              if (!isVisible(el)) return false;
              const r = el.getBoundingClientRect();
              return r.width >= 40 && r.height >= 40 && r.top >= 75;
            });

        // 3. Center main canvas <img> OR Edit Mode <canvas class="canvas">
        let mainImgPresent = false;
        let mainImgComplete = false;
        let mainImgWidth = 0;
        let mainImgHeight = 0;
        let mainImgSrc = '';
        let bestMainArea = 0;

        const imgs = Array.from(document.querySelectorAll('img'));
        for (const el of imgs) {
          if (
            el.closest(
              'flow-navigation-rail, flow-editor-history-panel, flow-editor-header, flow-edit-image-prompt-box, .base-prompt-box, .cdk-overlay-container, mat-sidenav',
            )
          ) {
            continue;
          }
          if (!isVisible(el)) continue;
          const r = el.getBoundingClientRect();
          if (r.top < 70 || r.width < 120 || r.height < 80) continue;
          const img = el as HTMLImageElement;
          const area = r.width * r.height;
          if (area > bestMainArea) {
            bestMainArea = area;
            mainImgPresent = true;
            mainImgComplete = Boolean(img.complete);
            mainImgWidth = img.naturalWidth || 0;
            mainImgHeight = img.naturalHeight || 0;
            mainImgSrc = img.currentSrc || img.src || '';
          }
        }

        const editCanvas = document.querySelector(
          'flow-image-editor canvas.canvas, flow-editor-page canvas.canvas',
        ) as HTMLCanvasElement | null;
        const hasEditCanvas = Boolean(
          editCanvas &&
            isVisible(editCanvas) &&
            editCanvas.getBoundingClientRect().width > 120 &&
            editCanvas.getBoundingClientRect().height > 80,
        );

        // 4. Right history panel state (scan EVEN WHEN .hidden in Edit Mode!) & visible pending/error tiles
        const histPanel = document.querySelector('flow-editor-history-panel');
        const histHidden = Boolean(histPanel?.classList.contains('hidden'));
        const histRect = histPanel?.getBoundingClientRect();
        const historyPanelOpen = Boolean(
          histPanel && !histHidden && histRect && histRect.width > 80 && histRect.height > 80,
        );
        let historyCardCount = 0;
        let historyLoadedImgCount = 0;
        let historyPlaceholderCardCount = 0;
        let historyStepCount = 0;
        let latestHistoryAspectRatio: number | null = null;
        let latestHistoryImgLoaded = false;
        const historyImgSrcs: string[] = [];

        const hasPendingTile = Array.from(
          document.querySelectorAll('flow-pending-tile, .editor-pending-tile'),
        ).some((el) => {
          if (el.classList.contains('fading-out')) return false;
          const st = window.getComputedStyle(el);
          const r = el.getBoundingClientRect();
          return (
            st.display !== 'none' &&
            st.visibility !== 'hidden' &&
            parseFloat(st.opacity || '1') !== 0 &&
            r.width > 40 &&
            r.height > 40
          );
        });

        const errTileEl = document.querySelector('flow-error-tile') as HTMLElement | null;
        const hasErrorTile = Boolean(errTileEl && isVisible(errTileEl));

        const readOnlyImg = document.querySelector(
          'flow-image-editor img.read-only-image',
        ) as HTMLImageElement | null;
        const readOnlyImgSrc = readOnlyImg
          ? readOnlyImg.currentSrc || readOnlyImg.src || ''
          : '';
        const readOnlyImgWidth = readOnlyImg ? readOnlyImg.naturalWidth || 0 : 0;
        const readOnlyImgHeight = readOnlyImg ? readOnlyImg.naturalHeight || 0 : 0;

        if (readOnlyImg && isVisible(readOnlyImg)) {
          mainImgPresent = true;
          mainImgComplete = Boolean(readOnlyImg.complete);
          if (readOnlyImgWidth > 0) mainImgWidth = readOnlyImgWidth;
          if (readOnlyImgHeight > 0) mainImgHeight = readOnlyImgHeight;
          if (readOnlyImgSrc) mainImgSrc = readOnlyImgSrc;
        }

        if (histPanel) {
          let cards = Array.from(
            histPanel.querySelectorAll('flow-editor-history-step-image'),
          ).filter((el) => {
            if (el.querySelector('flow-error-tile')) return false;
            if (histHidden) return true;
            const r = el.getBoundingClientRect();
            return r.width >= 40 && r.height >= 30;
          });
          historyStepCount = cards.length;
          if (cards.length > 0) {
            const lastCard = cards[cards.length - 1] as HTMLElement;
            const arStyle =
              lastCard.style.aspectRatio ||
              window.getComputedStyle(lastCard).aspectRatio ||
              '';
            const arMatch = arStyle.match(/(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/);
            if (arMatch && Number(arMatch[2]) > 0) {
              latestHistoryAspectRatio = Number(arMatch[1]) / Number(arMatch[2]);
            }
            const lastCardImg = (lastCard.querySelector('img.image, img[data-media-id], img') as HTMLImageElement | null);
            const lastSrc = lastCardImg ? (lastCardImg.currentSrc || lastCardImg.src || '').trim() : '';
            if (lastSrc && (/\/asb\//i.test(lastSrc) || (lastCardImg?.complete && (lastCardImg.naturalWidth || 0) > 150))) {
              latestHistoryImgLoaded = true;
            }
          }
          if (cards.length === 0 && historyPanelOpen) {
            cards = Array.from(
              histPanel.querySelectorAll('flow-tile-container, flow-image-tile'),
            ).filter((el) => {
              const r = el.getBoundingClientRect();
              return r.width >= 60 && r.height >= 40;
            });
          }
          historyCardCount = cards.length;
          for (const card of cards) {
            const cardImgs = Array.from(
              card.querySelectorAll('img'),
            ) as HTMLImageElement[];
            const loaded = cardImgs.find(
              (im) =>
                Boolean(im.currentSrc || im.src) &&
                (/\/asb\//i.test(im.currentSrc || im.src) ||
                  (im.complete && im.naturalWidth > 150)),
            );
            if (loaded) {
              historyLoadedImgCount += 1;
              historyImgSrcs.push(loaded.currentSrc || loaded.src || '');
              if (latestHistoryAspectRatio === null && loaded.naturalHeight > 0) {
                latestHistoryAspectRatio = loaded.naturalWidth / loaded.naturalHeight;
              }
            } else {
              historyPlaceholderCardCount += 1;
            }
          }
        }

        // 5. Header top-right Download button state (Tải xuống)
        let downloadBtnFound = false;
        let downloadBtnDisabled = false;
        const allBtns = Array.from(
          document.querySelectorAll('button, [role="button"]'),
        ) as HTMLElement[];
        const headerBtns = allBtns
          .map((btn) => {
            const r = btn.getBoundingClientRect();
            if (r.width === 0 || r.height === 0 || r.top < 0 || r.bottom > 95 || r.left < vw * 0.4) {
              return null;
            }
            const iconText = Array.from(btn.querySelectorAll('mat-icon'))
              .map((m) => (m.textContent || '').trim().toLowerCase())
              .join(' ');
            const aria = (btn.getAttribute('aria-label') || '').trim();
            const tooltip = (btn.getAttribute('mattooltip') || '').trim();
            return { btn, left: r.left, iconText, aria, tooltip };
          })
          .filter((x): x is NonNullable<typeof x> => Boolean(x))
          .sort((a, b) => a.left - b.left);

        const dlEntry =
          headerBtns.find((b) =>
            /\b(download|file_download|download_2|save_alt|arrow_downward)\b/.test(
              b.iconText,
            ),
          ) ||
          headerBtns.find((b) =>
            /tải xuống|download/i.test(`${b.aria} ${b.tooltip}`),
          );
        if (dlEntry) {
          downloadBtnFound = true;
          const st = window.getComputedStyle(dlEntry.btn);
          downloadBtnDisabled =
            Boolean((dlEntry.btn as HTMLButtonElement).disabled) ||
            dlEntry.btn.getAttribute('aria-disabled') === 'true' ||
            dlEntry.btn.classList.contains('mat-mdc-button-disabled') ||
            parseFloat(st.opacity || '1') < 0.5 ||
            st.pointerEvents === 'none';
        }

        // 6. Inline card/toast error text inside history panel / stage
        let inlineErrorText: string | null = null;
        const inlineErrorRe =
          /không thể tạo|đã xảy ra lỗi|something went wrong|couldn['’]?t generate|could not generate|unable to generate|generation failed|failed to generate|vi phạm chính sách|violates .* policy/i;
        const errorNodes = Array.from(
          document.querySelectorAll(
            'flow-editor-history-panel p, flow-editor-history-panel span, flow-editor-history-panel div, [role="alert"], [role="status"]',
          ),
        );
        for (const node of errorNodes) {
          if (node.childElementCount > 0) continue;
          if (
            node.closest(
              'flow-footer-disclaimer, flow-edit-image-prompt-box, flow-editor-header, flow-navigation-rail',
            )
          ) {
            continue;
          }
          if (!isVisible(node)) continue;
          const txt = (node.textContent || '').replace(/\s+/g, ' ').trim();
          if (txt && txt.length <= 240 && inlineErrorRe.test(txt)) {
            inlineErrorText = txt;
            break;
          }
        }

        // 7. Prompt input empty check
        const inputEl = document.querySelector(
          'div.base-prompt-box div.ProseMirror[contenteditable="true"], flow-edit-image-prompt-box div.ProseMirror[contenteditable="true"], flow-base-prompt-box div.ProseMirror[contenteditable="true"], flow-edit-image-prompt-box textarea',
        ) as HTMLElement | null;
        const promptInputEmpty = inputEl
          ? ((inputEl as HTMLTextAreaElement).value ??
              inputEl.innerText ??
              inputEl.textContent ??
              '')
              .trim().length === 0
          : true;

        void vh;
        return {
          url,
          inEditor,
          percentValue,
          percentText,
          hasAriaBusy,
          hasProgressbar,
          hasShimmerOrLoadingClass,
          mainImgPresent,
          mainImgComplete,
          mainImgWidth,
          mainImgHeight,
          mainImgSrc,
          historyPanelOpen,
          historyCardCount,
          historyLoadedImgCount,
          historyPlaceholderCardCount,
          historyImgSrcs,
          downloadBtnFound,
          downloadBtnDisabled,
          inlineErrorText,
          promptInputEmpty,
          hasPendingTile,
          hasErrorTile,
          historyStepCount,
          readOnlyImgSrc,
          readOnlyImgWidth,
          readOnlyImgHeight,
          latestHistoryAspectRatio,
          hasEditCanvas,
          latestHistoryImgLoaded,
        };
      })
      .catch(() => ({
        url: page.url(),
        inEditor: /\/edit\//i.test(page.url()),
        percentValue: null,
        percentText: null,
        hasAriaBusy: false,
        hasProgressbar: false,
        hasShimmerOrLoadingClass: false,
        mainImgPresent: false,
        mainImgComplete: false,
        mainImgWidth: 0,
        mainImgHeight: 0,
        mainImgSrc: '',
        historyPanelOpen: false,
        historyCardCount: 0,
        historyLoadedImgCount: 0,
        historyPlaceholderCardCount: 0,
        historyImgSrcs: [],
        downloadBtnFound: false,
        downloadBtnDisabled: false,
        inlineErrorText: null,
        promptInputEmpty: true,
        hasPendingTile: false,
        hasErrorTile: false,
        historyStepCount: 0,
        readOnlyImgSrc: '',
        readOnlyImgWidth: 0,
        readOnlyImgHeight: 0,
        latestHistoryAspectRatio: null,
        hasEditCanvas: false,
        latestHistoryImgLoaded: false,
      }));
  }

  async waitForGenerationStartOnly(
    page: Page,
    preSubmitSnapshot: PreSubmitSnapshot,
    options: {
      ctrl: FlowTaskController;
      imageName: string;
      maxWaitMs?: number;
    },
    host?: FlowHostCallbacks,
  ): Promise<{ started: boolean; signal: string; errorReason?: string }> {
    const deadline = Date.now() + (options.maxWaitMs ?? 6000);
    while (Date.now() < deadline) {
      await host?.checkPauseOrStop(options.ctrl);
      const probe = await this.probeCurrentGenerationState(page);
      const errSnack = await this.nav.hasFlowErrorSnackbar(page);
      const sbState = await this.nav.readFlowSnackbarState(page);
      const fatalErr =
        probe.inlineErrorText ||
        errSnack ||
        (sbState.hasErrorIcon ? sbState.text : '');
      if (fatalErr) {
        return { started: false, signal: 'error', errorReason: fatalErr };
      }
      const startCheck = detectGenerationStarted(preSubmitSnapshot, probe);
      if (startCheck.started) {
        return { started: true, signal: startCheck.signal };
      }
      await host?.interruptibleSleep(options.ctrl, 350);
    }
    return { started: true, signal: 'submitted_assumed' };
  }

  async capturePreSubmitSnapshot(
    page: Page,
  ): Promise<PreSubmitSnapshot> {
    const probe = await this.probeCurrentGenerationState(page);
    return {
      url: probe.url,
      mainImgSrc: probe.mainImgSrc,
      historyPanelOpen: probe.historyPanelOpen,
      historyCardCount: probe.historyCardCount,
      historyLoadedImgCount: probe.historyLoadedImgCount,
      historyImgSrcs: probe.historyImgSrcs,
      downloadBtnFound: probe.downloadBtnFound,
      downloadBtnDisabled: probe.downloadBtnDisabled,
      capturedAt: Date.now(),
      historyStepCount: probe.historyStepCount,
      readOnlyImgSrc: probe.readOnlyImgSrc,
    };
  }

  async waitForCurrentImageGenerationComplete(page: Page,
    preSubmitSnapshot: PreSubmitSnapshot,
    options: {
      ctrl: FlowTaskController;
      imageName: string;
      currentIndex: number;
      totalLabel: string;
      maxWaitTimeoutSec: number;
      delayAfterCompleteMs: number;
    }, host?: FlowHostCallbacks): Promise<{
    status: 'completed' | 'timeout' | 'error';
    elapsedSec: number;
    reason?: string;
    actualWidth?: number;
    actualHeight?: number;
    latestAspectRatio?: number | null;
    readOnlyImgSrc?: string;
  }> {
    const {
      ctrl,
      imageName,
      currentIndex,
      totalLabel,
      maxWaitTimeoutSec,
      delayAfterCompleteMs,
    } = options;
    const waitStartMs = Date.now();
    const maxWaitMs =
      Math.min(600, Math.max(30, Math.round(maxWaitTimeoutSec || 180))) * 1000;
    const settleDelayMs = Math.max(200, Math.round(delayAfterCompleteMs ?? 800));

    let sawLoadingSignal = false;
    let alreadyRenderedNew = false;

    // ==================== PHA 1 (0s - 10s): XÁC NHẬN GOOGLE FLOW ĐÃ BẮT ĐẦU TẠO ẢNH ====================
    const phase1EndMs = waitStartMs + 10000;
    while (Date.now() < phase1EndMs) {
      await host?.checkPauseOrStop(ctrl);

      const probe = await this.probeCurrentGenerationState(page);
      const errSnack = await this.nav.hasFlowErrorSnackbar(page);
      const sbState = await this.nav.readFlowSnackbarState(page);
      const fatalErr =
        probe.inlineErrorText ||
        errSnack ||
        (sbState.hasErrorIcon ? sbState.text : '');
      if (fatalErr) {
        return {
          status: 'error',
          elapsedSec: Math.round((Date.now() - waitStartMs) / 1000),
          reason: fatalErr,
        };
      }

      const startCheck = detectGenerationStarted(preSubmitSnapshot, probe);
      if (startCheck.started) {
        sawLoadingSignal = !startCheck.alreadyRenderedNew;
        alreadyRenderedNew = startCheck.alreadyRenderedNew;
        host?.addLog(
          'task1',
          'info',
          `[Pha 1] Google Flow đã nhận lệnh tạo "${imageName}" (${startCheck.signal})...`,
        );
        break;
      }

      await host?.interruptibleSleep(ctrl, 500);
    }

    // Nếu hết 10s không thấy bất kỳ dấu hiệu tạo ảnh nào & Prompt vẫn kẹt trong ô nhập
    if (!sawLoadingSignal && !alreadyRenderedNew) {
      const checkAfterP1 = await this.probeCurrentGenerationState(page);
      if (!checkAfterP1.promptInputEmpty) {
        return {
          status: 'error',
          elapsedSec: Math.round((Date.now() - waitStartMs) / 1000),
          reason:
            'Sau 10s lệnh Prompt vẫn nằm trong ô nhập liệu (Google Flow chưa bắt đầu tạo ảnh).',
        };
      }
      host?.addLog(
        'task1',
        'warn',
        `[Pha 1] Đã qua 10s cho "${imageName}", tiếp tục theo dõi tới khi xuất hiện ảnh mới...`,
      );
    }

    // ==================== PHA 2 (POLLING 1000ms): ĐỢI TẠO XONG 100% + KIỂM TRA ỔN ĐỊNH KÉP ====================
    let lastLoggedPercent: number | null = null;
    let lastLogTimeMs = 0;

    while (Date.now() - waitStartMs < maxWaitMs) {
      await host?.checkPauseOrStop(ctrl);
      const nowMs = Date.now();
      const elapsedSec = Math.max(1, Math.round((nowMs - waitStartMs) / 1000));

      const probe = await this.probeCurrentGenerationState(page);
      const errSnack = await this.nav.hasFlowErrorSnackbar(page);
      const sbState = await this.nav.readFlowSnackbarState(page);
      const fatalErr =
        probe.inlineErrorText ||
        errSnack ||
        (sbState.hasErrorIcon ? sbState.text : '');
      if (fatalErr) {
        return {
          status: 'error',
          elapsedSec,
          reason: fatalErr,
        };
      }

      if (
        probe.percentValue !== null ||
        probe.hasAriaBusy ||
        probe.hasProgressbar ||
        probe.hasShimmerOrLoadingClass
      ) {
        sawLoadingSignal = true;
      }

      const stepText = formatSafeWaitStepText({
        currentIndex,
        totalLabel,
        percentValue: probe.percentValue,
        elapsedSec,
      });
      host?.setTask1Step?.(stepText);

      if (
        shouldEmitSafeWaitLog({
          percentValue: probe.percentValue,
          lastLoggedPercent,
          nowMs,
          lastLogTimeMs,
        })
      ) {
        if (probe.percentValue !== null) {
          lastLoggedPercent = probe.percentValue;
        }
        lastLogTimeMs = nowMs;
        host?.addLog('task1', 'info', stepText);
      }

      const doneCheck = evaluateGenerationComplete(
        preSubmitSnapshot,
        probe,
        sawLoadingSignal,
      );
      if (doneCheck.complete) {
        // Kiểm tra ổn định kép (Double-Check 600ms)
        await host?.interruptibleSleep(ctrl, 600);
        const verifyProbe = await this.probeCurrentGenerationState(page);
        const verifySb = await this.nav.readFlowSnackbarState(page);
        const verifyErr =
          verifyProbe.inlineErrorText ||
          (await this.nav.hasFlowErrorSnackbar(page)) ||
          (verifySb.hasErrorIcon ? verifySb.text || 'Google Flow báo lỗi tạo ảnh' : null);
        if (verifyErr) {
          return {
            status: 'error',
            elapsedSec: Math.round((Date.now() - waitStartMs) / 1000),
            reason: verifyErr,
          };
        }
        const verifyDone = evaluateGenerationComplete(
          preSubmitSnapshot,
          verifyProbe,
          sawLoadingSignal,
        );
        if (verifyDone.complete) {
          await host?.interruptibleSleep(ctrl, settleDelayMs);
          return {
            status: 'completed',
            elapsedSec: Math.round((Date.now() - waitStartMs) / 1000),
            actualWidth: verifyProbe.readOnlyImgWidth || verifyProbe.mainImgWidth,
            actualHeight: verifyProbe.readOnlyImgHeight || verifyProbe.mainImgHeight,
            latestAspectRatio: verifyProbe.latestHistoryAspectRatio,
            readOnlyImgSrc: verifyProbe.readOnlyImgSrc || verifyProbe.mainImgSrc,
          };
        }
      }

      // Nghỉ 1000ms chia thành 2 nhịp 500ms để thoát ngay tức thì khi bấm Dừng
      await host?.interruptibleSleep(ctrl, 500);
      await host?.interruptibleSleep(ctrl, 500);
    }

    return {
      status: 'timeout',
      elapsedSec: Math.round((Date.now() - waitStartMs) / 1000),
      reason: `Quá giới hạn chờ ${Math.round(maxWaitMs / 1000)}s`,
    };
  }
}
