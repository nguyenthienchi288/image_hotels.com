import { Injectable, Logger, Optional } from '@nestjs/common';
import { Locator, Page } from 'playwright-core';
import { SelectorRegistryService } from '../../selectors/selector-registry.service';
import {
  EditorImageInfo,
  FilmstripScanResult,
  FilmstripThumb,
  FlowHostCallbacks,
  FlowTaskController,
  GridMediaCandidate,
  ProjectGridMediaItem,
} from './flow-subservice.types';

@Injectable()
export class FlowNavigationSubservice {
  private readonly logger = new Logger(FlowNavigationSubservice.name);

  constructor(
    @Optional() private readonly selectors?: SelectorRegistryService,
  ) {}

  getSelectorMap() {
    return this.selectors?.getGoogleFlow();
  }

  isFlowProjectUrl(url: string): boolean {
    return /\/project\/[^/?#]+/i.test(url || '');
  }

  isFlowCollectionOrProjectUrl(url: string): boolean {
    return /\/(project|collection)\//i.test(url || '');
  }

  isFlowEditUrl(url: string): boolean {
    return /\/edit\/[^/?#]+/i.test(url || '');
  }

  extractProjectId(url: string): string {
    const m = (url || '').match(/\/project\/([^/?#]+)/i);
    return m ? m[1] : '';
  }

  extractMediaId(url: string): string {
    const m = (url || '').match(/\/edit\/([^/?#]+)/i);
    return m ? m[1] : '';
  }

  extractProjectGridUrl(url: string): string {
    const m = (url || '').match(/^(https?:\/\/[^/]+\/project\/[^/?#]+)/i);
    return m ? m[1] : '';
  }

  async hasLegacyFilmstrip(page: Page): Promise<boolean> {
    return page
      .evaluate(() => {
        const rail = document.querySelector('flow-navigation-rail');
        if (!rail) return false;
        const buttons = rail.querySelectorAll(
          'flow-navigation-rail-thumbnail button.thumbnail-button',
        );
        return buttons.length > 0;
      })
      .catch(() => false);
  }

  async readEditorOriginalFileName(page: Page): Promise<string> {
    return page
      .evaluate(() => {
        const deduplicateName = (raw: string): string => {
          const line = (raw || '').split('\n')[0].trim();
          if (line.length >= 4 && line.length % 2 === 0) {
            const half = line.length / 2;
            if (line.slice(0, half) === line.slice(half)) {
              return line.slice(0, half);
            }
          }
          return line;
        };

        const sizer = document.querySelector(
          'flow-editable-text .editable-text-sizer',
        );
        if (sizer) {
          const txt = deduplicateName((sizer.textContent || '').trim());
          if (txt) return txt;
        }

        const editableInput = document.querySelector(
          'flow-editable-text input.editable-text-input',
        ) as HTMLInputElement | null;
        if (editableInput?.value?.trim()) {
          return editableInput.value.trim();
        }

        const titleHeading = document.querySelector(
          'flow-navigation-header .header-title-heading',
        );
        if (titleHeading) {
          const txt = deduplicateName((titleHeading.textContent || '').trim());
          if (txt) return txt;
        }

        return '';
      })
      .catch(() => '');
  }

  async collectProjectGridItems(
    page: Page,
    ctrl?: FlowTaskController,
    host?: FlowHostCallbacks,
  ): Promise<ProjectGridMediaItem[]> {
    const collected = new Map<string, ProjectGridMediaItem>();
    let unchangedRounds = 0;

    for (let round = 0; round < 35; round++) {
      if (ctrl) await host?.checkPauseOrStop(ctrl);

      const batch = await page
        .evaluate(() => {
          const origin = window.location.origin;
          const projMatch = window.location.pathname.match(/(\/project\/[^/?#]+)/i);
          const projPrefix = projMatch ? projMatch[1] : '';
          const results: Array<{
            mediaId: string;
            editUrl: string;
            fileName: string;
            clickX: number;
            clickY: number;
          }> = [];

          const containers = Array.from(
            document.querySelectorAll(
              'flow-tile-container, flow-image-tile, a[href*="/edit/"], img[data-media-id]',
            ),
          ) as HTMLElement[];

          for (const el of containers) {
            if (el.closest('flow-editor-history-panel, .cdk-overlay-container, mat-sidenav')) {
              continue;
            }
            const r = el.getBoundingClientRect();
            if (r.width < 60 || r.height < 50) continue;

            const linkEl =
              el.tagName === 'A'
                ? (el as HTMLAnchorElement)
                : (el.querySelector('a[href*="/edit/"]') as HTMLAnchorElement | null) ||
                  (el.closest('a[href*="/edit/"]') as HTMLAnchorElement | null);
            const imgEl =
              el.tagName === 'IMG'
                ? (el as HTMLImageElement)
                : (el.querySelector('img') as HTMLImageElement | null);

            const href = linkEl?.getAttribute('href') || '';
            const hrefMatch = href.match(/\/edit\/([^/?#]+)/i);
            const attrMediaId =
              el.getAttribute('data-media-id') ||
              imgEl?.getAttribute('data-media-id') ||
              el.closest('[data-media-id]')?.getAttribute('data-media-id') ||
              '';
            const mediaId = (hrefMatch ? hrefMatch[1] : attrMediaId).trim();
            if (!mediaId) continue;

            const editUrl = href
              ? href.startsWith('http')
                ? href
                : `${origin}${href.startsWith('/') ? '' : '/'}${href}`
              : projPrefix
                ? `${origin}${projPrefix}/edit/${mediaId}`
                : '';

            const rawText = (el.innerText || el.textContent || '').trim();
            const lines = rawText
              .split('\n')
              .map((s) => s.trim())
              .filter(Boolean);
            const imgAlt = (imgEl?.getAttribute('alt') || '').trim();
            const aria = (el.getAttribute('aria-label') || '').trim();
            const fileName =
              lines.find((l) => /\.(jpe?g|png|webp|avif)$/i.test(l)) ||
              (/\.(jpe?g|png|webp|avif)$/i.test(imgAlt) ? imgAlt : '') ||
              (/\.(jpe?g|png|webp|avif)$/i.test(aria) ? aria : '') ||
              lines[0] ||
              imgAlt ||
              mediaId;

            results.push({
              mediaId,
              editUrl,
              fileName,
              clickX: r.left + r.width / 2,
              clickY: r.top + Math.min(r.height * 0.4, 70),
            });
          }

          return results;
        })
        .catch(() => []);

      const prevSize = collected.size;
      for (const item of batch) {
        if (!collected.has(item.mediaId)) {
          collected.set(item.mediaId, {
            ...item,
            index: collected.size,
          });
        }
      }

      if (collected.size === prevSize) {
        unchangedRounds += 1;
      } else {
        unchangedRounds = 0;
      }

      const scrollInfo = await this.scrollGridWithWheel(page, 650).catch(() => ({
        canScrollMore: false,
        scrollHeight: 0,
        scrollTop: 0,
      }));
      if (!scrollInfo.canScrollMore && unchangedRounds >= 2) {
        break;
      }
      if (ctrl) await host?.interruptibleSleep(ctrl, 250);
      else await page.waitForTimeout(250);
    }

    await this.scrollGridBackToTop(page).catch(() => undefined);
    return Array.from(collected.values());
  }

  async openProjectMediaItem(
    page: Page,
    item: ProjectGridMediaItem,
    ctrl?: FlowTaskController,
    host?: FlowHostCallbacks,
  ): Promise<boolean> {
    if (this.extractMediaId(page.url()) === item.mediaId) {
      return true;
    }

    const clickedInDom = await page
      .evaluate((mediaId: string) => {
        const byAttr = document.querySelector(
          `[data-media-id="${mediaId}"], img[data-media-id="${mediaId}"]`,
        ) as HTMLElement | null;
        if (byAttr) {
          byAttr.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior });
          const clickable =
            (byAttr.closest('a[href*="/edit/"], flow-tile-container, flow-image-tile') as HTMLElement | null) ||
            byAttr;
          clickable.click();
          return true;
        }
        const byHref = document.querySelector(
          `a[href*="/edit/${mediaId}"]`,
        ) as HTMLElement | null;
        if (byHref) {
          byHref.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior });
          byHref.click();
          return true;
        }
        return false;
      }, item.mediaId)
      .catch(() => false);

    if (clickedInDom) {
      const ok = await page
        .waitForURL(new RegExp(`/edit/${item.mediaId}`, 'i'), { timeout: 3500 })
        .then(() => true)
        .catch(() => false);
      if (ok) {
        if (ctrl && host) await this.waitForEditorHeaderReady(page, ctrl, 8000, host);
        return true;
      }
    }

    if (item.editUrl) {
      await page
        .goto(item.editUrl, { waitUntil: 'domcontentloaded', timeout: 30000 })
        .catch(() => undefined);
      if (ctrl && host) {
        await this.waitForEditorHeaderReady(page, ctrl, 8000, host);
      } else {
        await page.waitForTimeout(600);
      }
      return this.isFlowEditUrl(page.url());
    }

    return false;
  }

  async exitEditorToProjectGrid(
    page: Page,
    projectGridUrl?: string,
  ): Promise<boolean> {
    if (!/\/edit\//i.test(page.url())) return true;

    const clickedExit = await page
      .evaluate(() => {
        const doneByAria = document.querySelector(
          'button[aria-label="Đã chỉnh sửa xong"]',
        ) as HTMLElement | null;
        if (doneByAria) {
          const r = doneByAria.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) {
            doneByAria.click();
            return true;
          }
        }

        const btns = Array.from(
          document.querySelectorAll('button, [role="button"]'),
        ) as HTMLElement[];
        for (const btn of btns) {
          const r = btn.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          const txt = (btn.innerText || btn.textContent || '').trim();
          const aria = (btn.getAttribute('aria-label') || '').trim();
          const icons = Array.from(btn.querySelectorAll('mat-icon'))
            .map((m) => (m.textContent || '').trim().toLowerCase())
            .join(' ');
          if (
            /^(Xong|Done)$/i.test(txt) ||
            (icons.includes('check') && /xong|done|chỉnh sửa xong/i.test(`${txt} ${aria}`))
          ) {
            btn.click();
            return true;
          }
        }

        const backBtn = document.querySelector(
          'flow-navigation-header button.back-button',
        ) as HTMLElement | null;
        if (backBtn) {
          const r = backBtn.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) {
            backBtn.click();
            return true;
          }
        }

        for (const btn of btns) {
          const r = btn.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          const aria = (btn.getAttribute('aria-label') || '').trim();
          const icon = btn.getAttribute('icon') || '';
          const icons = Array.from(btn.querySelectorAll('mat-icon'))
            .map((m) => (m.textContent || '').trim().toLowerCase())
            .join(' ');
          if (
            /quay lại|back/i.test(aria) ||
            icon === 'arrow_back' ||
            icons.includes('arrow_back')
          ) {
            btn.click();
            return true;
          }
        }
        return false;
      })
      .catch(() => false);

    if (clickedExit) {
      const leftEdit = await page
        .waitForFunction(() => !/\/edit\//i.test(window.location.href), {
          timeout: 4500,
        })
        .then(() => true)
        .catch(() => false);
      if (leftEdit) return true;
    }

    const fallbackUrl = projectGridUrl || this.extractProjectGridUrl(page.url());
    if (fallbackUrl) {
      await page
        .goto(fallbackUrl, { waitUntil: 'domcontentloaded', timeout: 30000 })
        .catch(() => undefined);
      await page.waitForTimeout(500);
    }

    return !/\/edit\//i.test(page.url());
  }

  async findMobileMoreOptionsButton(page: Page): Promise<Locator | null> {
    const idx = await page
      .evaluate(() => {
        const allBtns = Array.from(
          document.querySelectorAll('button, [role="button"]'),
        ) as HTMLElement[];
        for (let i = 0; i < allBtns.length; i++) {
          const b = allBtns[i];
          const r = b.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          const aria = (b.getAttribute('aria-label') || '').trim();
          const icons = Array.from(b.querySelectorAll('mat-icon'))
            .map((m) => (m.textContent || '').trim().toLowerCase())
            .join(' ');
          if (
            /^(Tuỳ chọn khác|Tùy chọn khác|More options)$/i.test(aria) ||
            (r.top < 110 && /\bmore_vert\b/.test(icons))
          ) {
            return i;
          }
        }
        return -1;
      })
      .catch(() => -1);

    if (idx < 0) return null;
    return page.locator('button, [role="button"]').nth(idx);
  }

  async extractCollectionName(page: Page): Promise<string> {
    const titleFromDom = await page
      .evaluate(() => {
        const candidates = Array.from(
          document.querySelectorAll(
            'h1, h2, [role="heading"], header span, header div',
          ),
        );
        for (const el of candidates) {
          const r = el.getBoundingClientRect();
          if (r.top < 10 || r.top > 110 || r.left < 200 || r.left > 700) {
            continue;
          }
          const txt = (el.textContent || '').trim();
          if (
            txt &&
            txt.length <= 60 &&
            !/flow|ultra|search|tìm kiếm|google/i.test(txt)
          ) {
            return txt;
          }
        }
        return document.title
          .replace(/\s*[-|]\s*(Google\s*)?Flow.*$/i, '')
          .trim();
      })
      .catch(() => 'Collection');
    return titleFromDom || 'Collection';
  }

  async closeFloatingMenusIfOpen(page: Page): Promise<void> {
    const panelSelector =
      '.cdk-overlay-container .flow-menu-panel, .cdk-overlay-container .mat-mdc-menu-panel, .cdk-overlay-container [role="menu"], .cdk-overlay-container .flow-model-picker-panel, .cdk-overlay-container .flow-select-panel';
    const openCount = await page
      .locator(panelSelector)
      .count()
      .catch(() => 0);

    if (openCount === 0) return;

    // Cách 1 (An toàn 100%): Gọi JS click trực tiếp lên lớp nền mờ của Angular Material (.cdk-overlay-backdrop)
    // TUYỆT ĐỐI KHÔNG click tọa độ mép trái (dễ bấm trúng nút Crop x=20..60) và KHÔNG nhấn Escape trong /edit/
    await page
      .evaluate(() => {
        const bd = document.querySelector(
          '.cdk-overlay-backdrop-showing, .cdk-overlay-backdrop',
        ) as HTMLElement | null;
        if (bd) bd.click();
      })
      .catch(() => undefined);
    await page.waitForTimeout(350);

    let remaining = await page
      .locator(panelSelector)
      .count()
      .catch(() => 0);
    if (remaining === 0) return;

    // Cách 2 (Dự phòng): Click lại vào nút pill Nano Banana đang mở (aria-expanded="true") bằng JS
    if (/\/edit\//i.test(page.url())) {
      await page
        .evaluate(() => {
          const expandedBtn = document.querySelector(
            'flow-edit-image-prompt-box button[aria-expanded="true"]',
          ) as HTMLElement | null;
          if (expandedBtn) {
            expandedBtn.click();
            return;
          }
          const picker = document.querySelector(
            '.cdk-overlay-container .flow-model-picker-panel',
          );
          if (picker) {
            const boxBtns = Array.from(
              document.querySelectorAll(
                'flow-edit-image-prompt-box button, flow-edit-image-prompt-box [role="button"]',
              ),
            ) as HTMLElement[];
            const pill = boxBtns.find((b) =>
              /Nano Banana|Imagen/i.test((b.innerText || b.textContent || '').trim()),
            );
            if (pill) pill.click();
          }
        })
        .catch(() => undefined);
      await page.waitForTimeout(300);

      await page
        .locator(
          '.cdk-overlay-container .flow-model-picker-panel, .cdk-overlay-container .flow-select-panel',
        )
        .first()
        .waitFor({ state: 'hidden', timeout: 2500 })
        .catch(() => undefined);
      return;
    }

    // Chỉ fallback Escape khi KHÔNG ở trong /edit/
    remaining = await page
      .locator(panelSelector)
      .count()
      .catch(() => 0);
    if (remaining > 0) {
      await page.keyboard.press('Escape').catch(() => undefined);
      await page.waitForTimeout(200);
    }
  }

  async clickDoneToExitEditor(page: Page): Promise<void> {
    // CHỈ thoát Editor View bằng nút trắng "Xong" / "Done" góc trên bên phải.
    // TUYỆT ĐỐI KHÔNG bấm nút mũi tên quay lại (arrow_back).
    const viewportWidth = page.viewportSize()?.width || 1280;
    const doneCandidates = page
      .locator('button, [role="button"]')
      .filter({ hasText: /^\s*(Xong|Done)\s*$/i });

    const count = await doneCandidates.count().catch(() => 0);
    for (let i = 0; i < count; i++) {
      const btn = doneCandidates.nth(i);
      if (!(await btn.isVisible().catch(() => false))) continue;
      const box = await btn.boundingBox().catch(() => null);
      if (box && box.y < 140 && box.x > viewportWidth * 0.5) {
        await btn.click({ timeout: 4000 }).catch(() => undefined);
        await page.waitForTimeout(700);
        break;
      }
    }
  }

  extractEditId(url: string): string {
    const m = (url || '').match(/\/edit\/([^/?#]+)/i);
    return m ? m[1] : url;
  }

  async scrollGridWithWheel(
    page: Page,
    stepY = 650,
  ): Promise<{
    canScrollMore: boolean;
    scrollHeight: number;
    scrollTop: number;
  }> {
    return page.evaluate((dy) => {
      const candidates: Element[] = [];
      // Ưu tiên thẻ cuộn thực tế đo được trên /collection/: div.cdk-virtual-scrollable.page-container
      const pageContainers = Array.from(
        document.querySelectorAll(
          'div.cdk-virtual-scrollable.page-container, .cdk-virtual-scrollable, mat-sidenav-content, .mat-drawer-content',
        ),
      );
      for (const sc of pageContainers) {
        if (sc.scrollHeight > sc.clientHeight + 20) {
          candidates.push(sc);
        }
        const inner = Array.from(sc.querySelectorAll('*')).filter((el) => {
          const st = getComputedStyle(el);
          return (
            (st.overflowY === 'auto' || st.overflowY === 'scroll') &&
            el.scrollHeight > el.clientHeight + 20
          );
        });
        candidates.push(...inner);
      }

      if (candidates.length === 0) {
        const generic = Array.from(
          document.querySelectorAll('main, [role="main"], div'),
        ).filter((el) => {
          const st = getComputedStyle(el);
          return (
            (st.overflowY === 'auto' || st.overflowY === 'scroll') &&
            el.scrollHeight > el.clientHeight + 20
          );
        });
        candidates.push(...generic);
      }
      if (document.scrollingElement) {
        candidates.push(document.scrollingElement);
      }

      candidates.sort((a, b) => b.scrollHeight - a.scrollHeight);
      const target = candidates[0] || document.documentElement;
      const before = target.scrollTop;
      target.scrollBy({ top: dy, behavior: 'instant' as ScrollBehavior });
      return {
        canScrollMore: before + target.clientHeight < target.scrollHeight - 10,
        scrollHeight: target.scrollHeight,
        scrollTop: target.scrollTop,
      };
    }, stepY);
  }

  async scrollGridBackToTop(page: Page): Promise<void> {
    await page.evaluate(() => {
      window.scrollTo(0, 0);
      const containers = Array.from(
        document.querySelectorAll(
          'div.cdk-virtual-scrollable.page-container, .cdk-virtual-scrollable, mat-sidenav-content, .mat-drawer-content, main, [role="main"], div',
        ),
      );
      for (const el of containers) {
        if (el.scrollTop > 0) el.scrollTop = 0;
      }
    });
  }

  async getFloatingPromptBoxTop(page: Page): Promise<number> {
    return page
      .evaluate(() => {
        const vh = window.innerHeight;
        const floatingHintRe =
          /Chào\s+|Mô tả mục tiêu|What are we making/i;
        let minTop = vh;
        const all = Array.from(document.querySelectorAll('div, form, section'));
        for (const el of all) {
          const r = el.getBoundingClientRect();
          if (r.height <= 30 || r.height >= 300 || r.bottom < vh - 120) {
            continue;
          }
          if (!el.querySelector('textarea, [contenteditable="true"]')) continue;
          const txt = (el.textContent || '').trim();
          if (floatingHintRe.test(txt)) {
            minTop = Math.min(minTop, r.top);
          }
        }
        return minTop;
      })
      .catch(() => 720);
  }

  async scanGridMediaCandidates(
    page: Page,
  ): Promise<GridMediaCandidate[]> {
    // Bên trong evaluate() CHỈ dùng CSS Selector chuẩn + JS thuần (xuyên cả shadowRoot)
    return page.evaluate(() => {
      const queryAllDeep = (root: ParentNode): Element[] => {
        const out: Element[] = [];
        const walk = (node: ParentNode) => {
          const children = node.children;
          for (let i = 0; i < children.length; i++) {
            const el = children[i];
            out.push(el);
            if ((el as HTMLElement).shadowRoot) {
              walk((el as HTMLElement).shadowRoot!);
            }
            walk(el);
          }
        };
        walk(root);
        return out;
      };

      const closestDeep = (el: Element | null, selector: string): boolean => {
        let curr: Element | null = el;
        while (curr) {
          if (curr.matches && curr.matches(selector)) return true;
          if (curr.parentElement) {
            curr = curr.parentElement;
          } else {
            const rootNode = curr.getRootNode();
            curr =
              rootNode && (rootNode as ShadowRoot).host
                ? (rootNode as ShadowRoot).host
                : null;
          }
        }
        return false;
      };

      const allNodes = queryAllDeep(document);
      const vw = window.innerWidth;
      const vh = window.innerHeight;

      // KHÔNG BAO GIỜ loại trừ `.sidenav` (thẻ mat-sidenav-container.sidenav bọc 100% trang web)
      let minLeft = 0;
      for (const node of allNodes) {
        if (node.matches('mat-sidenav, .mat-drawer, mat-nav-list')) {
          const sr = node.getBoundingClientRect();
          if (
            sr.width > 20 &&
            sr.height > 100 &&
            sr.left < 100 &&
            sr.right <= vw * 0.45
          ) {
            minLeft = Math.max(minLeft, sr.right - 8);
          }
        }
      }

      let minTop = 55;
      for (const node of allNodes) {
        if (node.matches('flow-app-header, flow-tile-view-header')) {
          const hr = node.getBoundingClientRect();
          if (hr.height > 20 && hr.top >= 0 && hr.top < 150) {
            minTop = Math.max(minTop, hr.bottom - 5);
          }
        }
      }

      // Xác định chính xác hộp chat nổi dưới đáy để bỏ qua phần tử bên trong nó
      const floatingHintRe = /Chào\s+|Mô tả mục tiêu|What are we making/i;
      const floatingPromptBoxes: Element[] = [];
      for (const node of allNodes) {
        if (!node.matches('div, form, section')) continue;
        const r = node.getBoundingClientRect();
        if (r.height <= 30 || r.height >= 300 || r.bottom < vh - 120) {
          continue;
        }
        if (!node.querySelector('textarea, [contenteditable="true"]')) continue;
        const txt = (node.textContent || '').trim();
        if (floatingHintRe.test(txt)) {
          floatingPromptBoxes.push(node);
        }
      }

      const isInsideFloatingBox = (el: Element): boolean => {
        for (const box of floatingPromptBoxes) {
          if (el === box || box.contains(el)) return true;
        }
        return false;
      };

      const excludedSelector =
        'mat-sidenav, .mat-drawer, mat-nav-list, [flow-sidenav-top], [flow-sidenav-bottom], flow-app-header, flow-tile-view-header, .cdk-overlay-container, #gb, a[href*="/collection/"]';
      const raw: GridMediaCandidate[] = [];

      for (const el of allNodes) {
        if (
          !el.matches(
            'img, video, canvas, a[href*="/edit/"], div, figure, [role="img"]',
          )
        ) {
          continue;
        }
        if (closestDeep(el, excludedSelector)) continue;
        if (isInsideFloatingBox(el)) continue;
        if (el.querySelector('textarea, [contenteditable="true"]')) continue;

        const r = el.getBoundingClientRect();
        if (r.width < 90 || r.height < 70) continue;
        if (r.left < minLeft || r.bottom <= minTop + 20 || r.top >= vh - 20) {
          continue;
        }

        const tag = el.tagName.toLowerCase();
        let isMedia = false;
        if (tag === 'img') {
          const img = el as HTMLImageElement;
          isMedia = Boolean(img.currentSrc || img.src || img.naturalWidth > 0);
        } else if (tag === 'video' || tag === 'canvas' || tag === 'a') {
          isMedia = true;
        } else {
          const bg = getComputedStyle(el).backgroundImage || '';
          if (bg.includes('url(')) {
            isMedia = true;
          }
        }

        if (!isMedia) continue;

        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;

        if (raw.some((item) => Math.hypot(item.x - cx, item.y - cy) < 45)) {
          continue;
        }

        const text = (el.parentElement?.textContent || el.textContent || '').trim();
        const lines = text
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean);
        const label =
          lines.find((l) => /\.(jpe?g|png|webp|avif)$/i.test(l)) ||
          lines[0] ||
          `Image #${raw.length + 1}`;

        // Click vào 1/3 phía trên của ô ảnh để không chạm khung prompt nổi dưới đáy & nút góc phải trên
        const clickX = r.left + r.width / 2;
        const clickY = Math.max(
          minTop + 25,
          r.top + Math.min(70, r.height * 0.3),
        );

        raw.push({
          x: cx,
          y: cy,
          clickX,
          clickY,
          width: r.width,
          height: r.height,
          label,
        });
      }

      raw.sort((a, b) =>
        Math.abs(a.y - b.y) < 30 ? a.x - b.x : a.y - b.y,
      );
      return raw;
    });
  }

  async exitCropModeIfActive(page: Page,
    ctrl: FlowTaskController, host: FlowHostCallbacks): Promise<boolean> {
    const isCropActive = await page
      .evaluate(() => {
        const vh = window.innerHeight;
        const btns = Array.from(
          document.querySelectorAll('button, [role="button"]'),
        ) as HTMLElement[];
        let hasCancel = false;
        let hasCropAction = false;
        for (const b of btns) {
          const r = b.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0 || r.top < vh * 0.45) continue;
          if (b.closest('.cdk-overlay-container, flow-editor-header')) continue;
          const txt = (b.innerText || b.textContent || '').trim();
          const aria = (b.getAttribute('aria-label') || '').trim();
          if (/^(Huỷ|Hủy|Cancel)$/i.test(txt) || /^(Huỷ|Hủy|Cancel)$/i.test(aria)) {
            hasCancel = true;
          }
          if (/^(Cắt|Crop)$/i.test(txt) || /^(Cắt|Crop)$/i.test(aria)) {
            hasCropAction = true;
          }
        }
        const promptVisible = Array.from(
          document.querySelectorAll(
            'flow-edit-image-prompt-box div.ProseMirror[contenteditable="true"]',
          ),
        ).some((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 40 && r.height > 10;
        });
        return hasCancel && (hasCropAction || !promptVisible);
      })
      .catch(() => false);

    if (!isCropActive) return false;

    host.addLog(
      'system',
      'warn',
      'Phát hiện đang ở chế độ Cắt ảnh (Huỷ / Cắt), đang tự động bấm Huỷ để trở lại khung nhập lệnh...',
    );

    await page
      .evaluate(() => {
        const vh = window.innerHeight;
        const btns = Array.from(
          document.querySelectorAll('button, [role="button"]'),
        ) as HTMLElement[];
        const cancelBtn = btns.find((b) => {
          const r = b.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0 || r.top < vh * 0.45) return false;
          if (b.closest('.cdk-overlay-container, flow-editor-header')) return false;
          const txt = (b.innerText || b.textContent || '').trim();
          const aria = (b.getAttribute('aria-label') || '').trim();
          return /^(Huỷ|Hủy|Cancel)$/i.test(txt) || /^(Huỷ|Hủy|Cancel)$/i.test(aria);
        });
        if (cancelBtn) cancelBtn.click();
      })
      .catch(() => undefined);

    await page
      .locator(
        'flow-edit-image-prompt-box div.ProseMirror[contenteditable="true"]',
      )
      .first()
      .waitFor({ state: 'visible', timeout: 3000 })
      .catch(() => undefined);
    await host.interruptibleSleep(ctrl, 350);
    return true;
  }

  async ensureHistoryPanelOpen(page: Page,
    ctrl: FlowTaskController, host: FlowHostCallbacks): Promise<void> {
    const clickedOpen = await page
      .evaluate(() => {
        const buttons = Array.from(
          document.querySelectorAll('flow-editor-header button, header button'),
        ) as HTMLElement[];
        for (const btn of buttons) {
          const r = btn.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          const txt = (btn.innerText || btn.textContent || '').trim();
          const aria = (btn.getAttribute('aria-label') || '').trim();
          if (/Hiện nhật ký|Show history|Show log/i.test(`${txt} ${aria}`)) {
            btn.click();
            return true;
          }
        }
        return false;
      })
      .catch(() => false);

    if (clickedOpen) {
      await host.interruptibleSleep(ctrl, 600);
    }
  }

  async readEditorImageInfo(page: Page): Promise<EditorImageInfo> {
    return page.evaluate(() => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;

      const deduplicateName = (raw: string): string => {
        const line = (raw || '').split('\n')[0].trim();
        if (line.length >= 4 && line.length % 2 === 0) {
          const half = line.length / 2;
          if (line.slice(0, half) === line.slice(half)) {
            return line.slice(0, half);
          }
        }
        return line;
      };

      // 1. Đọc tên ảnh chính xác từ flow-editable-text / flow-navigation-header
      let imageName = '';
      const editableSizer = document.querySelector(
        'flow-editable-text .editable-text-sizer',
      );
      if (editableSizer) {
        imageName = deduplicateName((editableSizer.textContent || '').trim());
      }
      if (!imageName) {
        const editableInput = document.querySelector(
          'flow-editable-text input.editable-text-input',
        ) as HTMLInputElement | null;
        if (editableInput?.value?.trim()) {
          imageName = editableInput.value.trim();
        }
      }
      const titleHeading = document.querySelector(
        'flow-navigation-header .header-title-heading',
      );
      if (!imageName && titleHeading) {
        imageName = deduplicateName((titleHeading.textContent || '').trim());
      }

      if (!imageName) {
        const activeRailBtn = document.querySelector(
          'flow-navigation-rail button.thumbnail-button.active, flow-navigation-rail button[aria-current="true"]',
        );
        const railLabel = (activeRailBtn?.getAttribute('aria-label') || '').trim();
        if (railLabel) imageName = railLabel;
      }

      if (!imageName) {
        const headerEls = Array.from(
          document.querySelectorAll('h1, h2, span, p, a, div'),
        );
        for (const el of headerEls) {
          if (el.closest('button, [role="button"], .cdk-overlay-container')) {
            continue;
          }
          if (el.childElementCount > 0) continue;
          const r = el.getBoundingClientRect();
          if (r.top < 0 || r.bottom > 90 || r.left < 35 || r.left > 450) {
            continue;
          }
          if (r.width === 0 || r.height === 0) continue;

          const txt = deduplicateName((el.textContent || '').trim());
          if (!txt || txt.length > 90) continue;
          if (/^(flow|google flow|ultra|search)$/i.test(txt)) continue;
          if (/\.(jpe?g|png|webp|avif)$/i.test(txt) || /_ai/i.test(txt)) {
            imageName = txt;
            break;
          }
          if (!imageName && txt.length >= 2) {
            imageName = txt;
          }
        }
      }

      if (!imageName) {
        const parts = window.location.pathname.split('/').filter(Boolean);
        imageName = parts[parts.length - 1] || 'flow_image';
      }

      // 2. Kiểm tra icon Chia sẻ (share) trên thanh công cụ góc trên bên phải
      const headerButtons = Array.from(
        document.querySelectorAll('button, [role="button"]'),
      );
      let hasShareButton = false;
      for (const btn of headerButtons) {
        const r = btn.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.top < 0 || r.bottom > 90 || r.left < vw * 0.45) continue;

        const iconTxt = Array.from(btn.querySelectorAll('mat-icon'))
          .map((m) => (m.textContent || '').trim().toLowerCase())
          .join(' ');
        const aria = (btn.getAttribute('aria-label') || '').toLowerCase();
        const tooltip = (btn.getAttribute('mattooltip') || '').toLowerCase();

        if (
          iconTxt === 'share' ||
          iconTxt === 'ios_share' ||
          /chia sẻ|share/i.test(aria) ||
          /chia sẻ|share/i.test(tooltip)
        ) {
          hasShareButton = true;
          break;
        }
      }

      // 3. Kiểm tra cột lịch sử Nhật ký bên phải (flow-editor-history-panel)
      const histPanel = document.querySelector('flow-editor-history-panel');
      let rightSidebarThumbs = 0;
      let aiStepsCount = 0;
      let totalHistorySteps = 0;
      let hasRightHistoryPromptText = false;
      let hasHistoryLoading = false;

      if (histPanel) {
        const steps = Array.from(
          histPanel.querySelectorAll('flow-editor-history-step-image'),
        ).filter((el) => {
          if (el.querySelector('flow-error-tile')) return false;
          const r = el.getBoundingClientRect();
          return r.width >= 60 && r.height >= 40;
        });
        totalHistorySteps = steps.length;
        if (steps.length > 0) {
          rightSidebarThumbs = steps.length;
          aiStepsCount = steps.filter((el) =>
            Boolean(el.querySelector('flow-expandable-prompt')),
          ).length;
          if (aiStepsCount === 0 && steps.length >= 2) {
            aiStepsCount = steps.length - 1;
          }
        } else {
          const tiles = Array.from(
            histPanel.querySelectorAll('flow-tile-container, flow-image-tile'),
          ).filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width >= 60 && r.height >= 40;
          });
          rightSidebarThumbs = tiles.length;
        }

        const histBusy = Array.from(
          histPanel.querySelectorAll(
            'flow-pending-tile, .editor-pending-tile, .javascriptMaterialdesignGm3WizCircularProgressCircularProgress, [role="progressbar"], mat-spinner, mat-progress-bar, [class*="shimmer" i], [class*="loading" i]',
          ),
        ).some((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        });
        const histRawTxt = ((histPanel as HTMLElement).innerText || '')
          .replace(/\s+/g, ' ')
          .trim();
        if (
          histBusy ||
          /\b\d{1,3}%\b|đang tạo|generating|đang xử lý|processing/i.test(
            histRawTxt,
          )
        ) {
          hasHistoryLoading = true;
        }

        const textNodes = Array.from(histPanel.querySelectorAll('p, span, div'));
        for (const el of textNodes) {
          if (
            el.closest(
              'button, [role="button"], mat-icon, flow-image-edit-history-hotbar, flow-hotbar-container, flow-footer-disclaimer',
            )
          ) {
            continue;
          }
          if (el.childElementCount > 0) continue;
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
          if (txt.length < 6) continue;
          if (
            /\.(jpe?g|png|webp|avif)$/i.test(txt) ||
            /^(library_add|download|lịch sử|history|nhật ký|bản gốc|original|\d{1,2}:\d{2}|\d{1,3}%)$/i.test(
              txt,
            ) ||
            /Google Flow có thể mắc sai sót|chưa có|no history|hãy nhập|tạo bản chỉnh sửa/i.test(
              txt,
            )
          ) {
            continue;
          }
          hasRightHistoryPromptText = true;
          break;
        }
      } else {
        // Fallback nếu không thấy tag flow-editor-history-panel: quét vùng cột phải (left > 68% vw)
        const rightMedia = Array.from(
          document.querySelectorAll('flow-tile-container, img, canvas'),
        );
        const seenRightY: number[] = [];
        for (const el of rightMedia) {
          if (el.closest('.cdk-overlay-container, flow-footer-disclaimer')) {
            continue;
          }
          const r = el.getBoundingClientRect();
          if (r.left < vw * 0.68 || r.top < 75 || r.bottom > vh - 30) continue;
          if (r.width < 90 || r.height < 55) continue;
          const cy = r.top + r.height / 2;
          if (seenRightY.some((y) => Math.abs(y - cy) < 25)) continue;
          seenRightY.push(cy);
          rightSidebarThumbs += 1;
        }
      }

      // 4. Kiểm tra trạng thái đang tạo dở (aria-busy trên thumbnail active, spinner, 0%..99%)
      const activeRailBtn = document.querySelector(
        'flow-navigation-rail button.thumbnail-button.active, flow-navigation-rail button[aria-current="true"]',
      );
      const isBusyThumb = activeRailBtn?.getAttribute('aria-busy') === 'true';

      const bodyIndicators = Array.from(
        document.querySelectorAll(
          '[role="progressbar"], mat-spinner, mat-progress-bar',
        ),
      ).some((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.top >= 75;
      });
      const centerText = Array.from(document.querySelectorAll('span, div, p'))
        .filter((el) => {
          if (el.closest('flow-footer-disclaimer, flow-editor-header')) {
            return false;
          }
          const r = el.getBoundingClientRect();
          return r.top >= 85 && r.left >= 180 && r.width > 0 && r.height > 0;
        })
        .slice(0, 60)
        .map((el) => el.textContent || '')
        .join(' ');
      const isLoading =
        isBusyThumb ||
        hasHistoryLoading ||
        bodyIndicators ||
        Boolean(
          document.querySelector(
            'flow-pending-tile, .editor-pending-tile, .javascriptMaterialdesignGm3WizCircularProgressCircularProgress',
          ),
        ) ||
        /\b\d{1,3}%\b|đang tạo|generating|đang xử lý|processing/i.test(
          centerText,
        );

      const readOnlyImg = document.querySelector(
        'flow-image-editor img.read-only-image',
      ) as HTMLImageElement | null;
      const readOnlyImgSrc = readOnlyImg
        ? readOnlyImg.currentSrc || readOnlyImg.src || ''
        : '';

      const isAiGenerated =
        hasShareButton ||
        aiStepsCount > 0 ||
        rightSidebarThumbs >= 2 ||
        hasRightHistoryPromptText;

      return {
        imageName,
        isAiGenerated,
        isLoading,
        hasShareButton,
        rightSidebarThumbs,
        aiStepsCount,
        totalHistorySteps,
        readOnlyImgSrc,
      };
    });
  }

  async findEditorDownloadButton(page: Page): Promise<Locator | null> {
    const btnIndex = await page.evaluate(() => {
      const vw = window.innerWidth;
      const allBtns = Array.from(
        document.querySelectorAll('button, [role="button"]'),
      );

      // Priority 0: hotbar download button on selected history item or .header-right-container
      for (let i = 0; i < allBtns.length; i++) {
        const btn = allBtns[i] as HTMLElement;
        const r = btn.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        const inHotbar = Boolean(
          btn.closest('.selected flow-image-edit-history-hotbar'),
        );
        const inHeaderRight = Boolean(btn.closest('.header-right-container'));
        if (!inHotbar && !inHeaderRight) continue;
        const iconText = Array.from(btn.querySelectorAll('mat-icon'))
          .map((m) => (m.textContent || '').trim().toLowerCase())
          .join(' ');
        const aria = (btn.getAttribute('aria-label') || '').trim();
        const tooltip = (btn.getAttribute('mattooltip') || '').trim();
        if (
          /\b(download|file_download|download_2|save_alt|arrow_downward)\b/.test(
            iconText,
          ) ||
          /tải xuống|download/i.test(`${aria} ${tooltip}`)
        ) {
          return i;
        }
      }

      const headerRightBtns: Array<{
        globalIdx: number;
        left: number;
        iconText: string;
        aria: string;
        tooltip: string;
        text: string;
      }> = [];

      allBtns.forEach((btn, idx) => {
        const r = btn.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return;
        if (r.top < 0 || r.bottom > 95 || r.left < vw * 0.4) return;

        const iconText = Array.from(btn.querySelectorAll('mat-icon'))
          .map((m) => (m.textContent || '').trim().toLowerCase())
          .join(' ');
        const aria = (btn.getAttribute('aria-label') || '').trim();
        const tooltip = (btn.getAttribute('mattooltip') || '').trim();
        const text = (btn.textContent || '').trim();

        headerRightBtns.push({
          globalIdx: idx,
          left: r.left,
          iconText,
          aria,
          tooltip,
          text,
        });
      });

      headerRightBtns.sort((a, b) => a.left - b.left);

      for (const b of headerRightBtns) {
        if (
          /\b(download|file_download|download_2|save_alt|arrow_downward)\b/.test(
            b.iconText,
          )
        ) {
          return b.globalIdx;
        }
      }

      for (const b of headerRightBtns) {
        if (/tải xuống|download/i.test(`${b.aria} ${b.tooltip}`)) {
          return b.globalIdx;
        }
      }

      const trashPos = headerRightBtns.findIndex(
        (b) =>
          b.iconText.includes('delete') ||
          /xóa|delete|thùng rác/i.test(`${b.aria} ${b.tooltip}`),
      );
      if (trashPos >= 0 && trashPos + 1 < headerRightBtns.length) {
        return headerRightBtns[trashPos + 1].globalIdx;
      }

      const historyPos = headerRightBtns.findIndex((b) =>
        /ẩn nhật ký|hiện nhật ký|hide history|show history/i.test(
          `${b.text} ${b.aria}`,
        ),
      );
      if (historyPos > 0) {
        return headerRightBtns[historyPos - 1].globalIdx;
      }

      return -1;
    });

    if (btnIndex < 0) return null;
    return page.locator('button, [role="button"]').nth(btnIndex);
  }

  async scanFilmstrip(page: Page): Promise<FilmstripScanResult> {
    return page.evaluate(() => {
      const vw = window.innerWidth;
      const rail = document.querySelector('flow-navigation-rail');
      const vp =
        rail?.querySelector('cdk-virtual-scroll-viewport') ||
        document.querySelector(
          'flow-editor-header cdk-virtual-scroll-viewport',
        );

      if (rail) {
        const vpRect = vp ? vp.getBoundingClientRect() : null;
        const buttons = Array.from(
          rail.querySelectorAll(
            'flow-navigation-rail-thumbnail button.thumbnail-button',
          ),
        ) as HTMLElement[];

        const slotThumbs: FilmstripThumb[] = [];
        for (let i = 0; i < buttons.length; i++) {
          const b = buttons[i];
          const r = b.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;

          const label = (b.getAttribute('aria-label') || '').trim();
          const img = b.querySelector('img') as HTMLImageElement | null;
          const imgSrc = img ? img.currentSrc || img.src || '' : '';
          const hasLoadedImg = Boolean(img && img.naturalWidth > 0 && imgSrc);
          const src = imgSrc || label || `slot_${i}`;
          const isBusy = b.getAttribute('aria-busy') === 'true';
          const inViewport = vpRect
            ? r.left >= vpRect.left - 2 && r.right <= vpRect.right + 2
            : true;
          const hasActiveAttr =
            b.classList.contains('active') ||
            b.getAttribute('aria-current') === 'true' ||
            b.getAttribute('aria-selected') === 'true';

          slotThumbs.push({
            src,
            label,
            isBusy,
            hasLoadedImg,
            inViewport,
            domIndex: i,
            centerX: r.left + r.width / 2,
            centerY: r.top + r.height / 2,
            left: r.left,
            area: r.width * r.height,
            hasActiveAttr,
          });
        }

        slotThumbs.sort((a, b) => a.left - b.left);

        const container: FilmstripScanResult['container'] = vp
          ? (() => {
              const cr = vp.getBoundingClientRect();
              return {
                centerX: cr.left + cr.width / 2,
                centerY: cr.top + cr.height / 2,
                left: cr.left,
                right: cr.right,
                width: cr.width,
                scrollLeft: vp.scrollLeft,
                scrollWidth: vp.scrollWidth,
                clientWidth: vp.clientWidth,
              };
            })()
          : null;

        return { thumbs: slotThumbs, container };
      }

      // Fallback nếu không tìm thấy flow-navigation-rail
      const closestDeep = (el: Element | null, selector: string): boolean => {
        let curr: Element | null = el;
        while (curr) {
          if (curr.matches && curr.matches(selector)) return true;
          if (curr.parentElement) {
            curr = curr.parentElement;
          } else {
            const rootNode = curr.getRootNode();
            curr =
              rootNode && (rootNode as ShadowRoot).host
                ? (rootNode as ShadowRoot).host
                : null;
          }
        }
        return false;
      };

      const filmstripMinX = 180;
      const filmstripMaxX = Math.max(260, vw - 180);
      const excluded =
        '#gb, .boqOnegoogleliteOgbOneGoogleBar, flow-header-user-icon, .cdk-overlay-container';
      const thumbs: FilmstripThumb[] = [];
      let sampleThumbEl: Element | null = null;

      const imgs = Array.from(document.querySelectorAll('img'));
      for (const el of imgs) {
        if (closestDeep(el, excluded)) continue;
        const img = el as HTMLImageElement;
        const src = img.currentSrc || img.src || '';
        if (!/^(https?:|blob:|data:image\/)/i.test(src)) continue;
        const r = img.getBoundingClientRect();
        if (r.top < 0 || r.bottom > 100) continue;
        if (r.width < 12 || r.width > 90 || r.height < 12 || r.height > 90) {
          continue;
        }
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        if (cx < filmstripMinX || cx > filmstripMaxX) continue;
        if (thumbs.some((t) => Math.hypot(t.centerX - cx, t.centerY - cy) < 14)) {
          continue;
        }
        if (!sampleThumbEl) sampleThumbEl = el;
        thumbs.push({
          src,
          hasLoadedImg: true,
          centerX: cx,
          centerY: cy,
          left: r.left,
          area: r.width * r.height,
          hasActiveAttr: false,
        });
      }
      thumbs.sort((a, b) => a.left - b.left);
      return { thumbs, container: null };
    });
  }

  resolveActiveThumbIndex(
    thumbs: FilmstripThumb[],
    lastClickedThumbSrc: string,
  ): number {
    if (thumbs.length === 0) return -1;

    // Tầng 1: thuộc tính aria-current="true" / class="active" / aria-selected="true"
    const byAttr = thumbs.findIndex((t) => t.hasActiveAttr);
    if (byAttr >= 0) return byAttr;

    // Tầng 2: thumbnail đang active phóng to rõ rệt (30x30 vs 25x25)
    const areas = thumbs.map((t) => t.area).sort((a, b) => a - b);
    const medianArea = areas[Math.floor(areas.length / 2)] || 0;
    let maxIdx = 0;
    for (let i = 1; i < thumbs.length; i++) {
      if (thumbs[i].area > thumbs[maxIdx].area) maxIdx = i;
    }
    if (medianArea > 0 && thumbs[maxIdx].area >= medianArea * 1.12) {
      return maxIdx;
    }

    // Tầng 3: đối chiếu label hoặc src
    if (lastClickedThumbSrc) {
      const bySrc = thumbs.findIndex(
        (t) => t.label === lastClickedThumbSrc || t.src === lastClickedThumbSrc,
      );
      if (bySrc >= 0) return bySrc;
    }

    return -1;
  }

  async scrollFilmstripContainer(
    page: Page,
    deltaX: number,
  ): Promise<{ before: number; after: number; atRightEnd: boolean }> {
    // TUYỆT ĐỐI KHÔNG dùng page.mouse.wheel với giá trị âm
    return page.evaluate((dx) => {
      const vp =
        document.querySelector(
          'flow-navigation-rail cdk-virtual-scroll-viewport',
        ) ||
        document.querySelector(
          'flow-editor-header cdk-virtual-scroll-viewport',
        );
      if (!vp) return { before: 0, after: 0, atRightEnd: true };

      const before = vp.scrollLeft;
      if (dx < 0) {
        vp.scrollLeft = 0;
      } else {
        const maxLeft = Math.max(0, vp.scrollWidth - vp.clientWidth);
        vp.scrollLeft = Math.min(maxLeft, vp.scrollLeft + dx);
      }
      vp.dispatchEvent(new Event('scroll', { bubbles: true }));
      const after = vp.scrollLeft;
      const atRightEnd = after + vp.clientWidth >= vp.scrollWidth - 4;
      return { before, after, atRightEnd };
    }, deltaX);
  }

  async setFilmstripScrollLeft(
    page: Page,
    targetLeft: number,
  ): Promise<{
    before: number;
    after: number;
    atLeftStart: boolean;
    atRightEnd: boolean;
  }> {
    return page.evaluate((leftVal) => {
      const vp =
        document.querySelector(
          'flow-navigation-rail cdk-virtual-scroll-viewport',
        ) ||
        document.querySelector(
          'flow-editor-header cdk-virtual-scroll-viewport',
        );
      if (!vp) {
        return { before: 0, after: 0, atLeftStart: true, atRightEnd: true };
      }
      const before = vp.scrollLeft;
      const maxLeft = Math.max(0, vp.scrollWidth - vp.clientWidth);
      vp.scrollLeft = Math.max(0, Math.min(maxLeft, leftVal));
      vp.dispatchEvent(new Event('scroll', { bubbles: true }));
      const after = vp.scrollLeft;
      return {
        before,
        after,
        atLeftStart: after <= 1,
        atRightEnd: after + vp.clientWidth >= vp.scrollWidth - 4,
      };
    }, targetLeft);
  }

  async scrollFilmstripToRightEnd(page: Page,
    ctrl: FlowTaskController, host: FlowHostCallbacks): Promise<{ scrollLeft: number; scrollWidth: number; clientWidth: number }> {
    let lastRes = { scrollLeft: 0, scrollWidth: 0, clientWidth: 0 };
    let unchangedTicks = 0;

    for (let tick = 0; tick < 8; tick++) {
      await host.checkPauseOrStop(ctrl);
      const step = await page.evaluate(() => {
        const vp =
          document.querySelector(
            'flow-navigation-rail cdk-virtual-scroll-viewport',
          ) ||
          document.querySelector(
            'flow-editor-header cdk-virtual-scroll-viewport',
          );
        if (!vp) {
          return { before: 0, after: 0, scrollWidth: 0, clientWidth: 0 };
        }
        const before = vp.scrollLeft;
        vp.scrollLeft = vp.scrollWidth;
        vp.scrollBy({ left: 2000, behavior: 'instant' as ScrollBehavior });
        vp.dispatchEvent(new Event('scroll', { bubbles: true }));
        return {
          before,
          after: vp.scrollLeft,
          scrollWidth: vp.scrollWidth,
          clientWidth: vp.clientWidth,
        };
      });

      lastRes = {
        scrollLeft: step.after,
        scrollWidth: step.scrollWidth,
        clientWidth: step.clientWidth,
      };

      if (step.after <= step.before + 1) {
        unchangedTicks += 1;
        if (unchangedTicks >= 2) break;
      } else {
        unchangedTicks = 0;
      }

      await host.interruptibleSleep(ctrl, 150);
    }

    return lastRes;
  }

  async openFilmstripSlotAndWait(page: Page,
    slot: FilmstripThumb,
    ctrl: FlowTaskController, host: FlowHostCallbacks): Promise<boolean> {
    if (slot.hasActiveAttr) {
      return true;
    }

    const prevId = this.extractEditId(page.url());
    const prevName = await page
      .evaluate(() => {
        const el = document.querySelector(
          'flow-navigation-header .header-title-heading',
        );
        return (el?.textContent || '').trim();
      })
      .catch(() => '');

    const clicked = await this.clickFilmstripSlot(page, slot);
    if (!clicked) return false;

    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      await host.checkPauseOrStop(ctrl);
      const nowUrl = page.url();
      const nowId = this.extractEditId(nowUrl);
      if (/\/edit\//i.test(nowUrl) && nowId !== prevId) {
        const nameDeadline = Date.now() + 1500;
        while (prevName && Date.now() < nameDeadline) {
          const curName = await page
            .evaluate(() => {
              const el = document.querySelector(
                'flow-navigation-header .header-title-heading',
              );
              return (el?.textContent || '').trim();
            })
            .catch(() => '');
          if (curName && curName !== prevName) break;
          await host.interruptibleSleep(ctrl, 150);
        }
        return true;
      }
      await host.interruptibleSleep(ctrl, 200);
    }

    return false;
  }

  async clickFilmstripSlot(
    page: Page,
    slot: FilmstripThumb,
  ): Promise<boolean> {
    const clickedViaDom = await page
      .evaluate(
        (target: { label: string; left: number; domIndex: number }) => {
          const buttons = Array.from(
            document.querySelectorAll(
              'flow-navigation-rail flow-navigation-rail-thumbnail button.thumbnail-button',
            ),
          ) as HTMLElement[];
          if (buttons.length === 0) return false;

          let best: HTMLElement | null = null;
          if (target.label) {
            const byLabel = buttons.filter(
              (b) => (b.getAttribute('aria-label') || '').trim() === target.label,
            );
            if (byLabel.length === 1) {
              best = byLabel[0];
            } else if (byLabel.length > 1) {
              byLabel.sort(
                (a, b) =>
                  Math.abs(a.getBoundingClientRect().left - target.left) -
                  Math.abs(b.getBoundingClientRect().left - target.left),
              );
              best = byLabel[0];
            }
          }

          if (!best) {
            let minDist = Infinity;
            for (const b of buttons) {
              const d = Math.abs(b.getBoundingClientRect().left - target.left);
              if (d < minDist) {
                minDist = d;
                best = b;
              }
            }
            if (minDist > 16 && target.domIndex >= 0 && buttons[target.domIndex]) {
              best = buttons[target.domIndex];
            }
          }

          if (!best) return false;
          best.click();
          return true;
        },
        {
          label: slot.label || '',
          left: slot.left,
          domIndex: slot.domIndex ?? -1,
        },
      )
      .catch(() => false);

    if (clickedViaDom) return true;
    if (slot.inViewport !== false) {
      await page.mouse
        .click(slot.centerX, slot.centerY)
        .catch(() => undefined);
      return true;
    }
    return false;
  }

  async rewindFilmstripToStart(page: Page,
    startFromFirst: boolean,
    task: 'task1' | 'task2',
    ctrl: FlowTaskController, host: FlowHostCallbacks): Promise<string> {
    const initial = await this.scanFilmstrip(page);
    host.addLog(
      task,
      'info',
      `Đang thấy ${initial.thumbs.length} ô slots trên dải Filmstrip (tổng chiều rộng cuộn: ${initial.container?.scrollWidth ?? 0}px)`,
    );

    if (!startFromFirst || initial.thumbs.length === 0) {
      const activeIdx = this.resolveActiveThumbIndex(initial.thumbs, '');
      const act = activeIdx >= 0 ? initial.thumbs[activeIdx] : undefined;
      return act ? act.label || act.src : '';
    }

    for (let s = 0; s < 4; s++) {
      await host.checkPauseOrStop(ctrl);
      const res = await this.scrollFilmstripContainer(page, -3000);
      await host.interruptibleSleep(ctrl, 300);
      if (res.after <= 1) break;
    }
    await host.interruptibleSleep(ctrl, 400);

    const atStart = await this.scanFilmstrip(page);
    if (atStart.thumbs.length === 0) return '';

    const activeIdx = this.resolveActiveThumbIndex(atStart.thumbs, '');
    if (activeIdx === 0) {
      return atStart.thumbs[0].label || atStart.thumbs[0].src;
    }

    const first = atStart.thumbs[0];
    const currentId = this.extractEditId(page.url());
    await this.clickFilmstripSlot(page, first);

    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      await host.checkPauseOrStop(ctrl);
      if (!/\/edit\//i.test(page.url())) {
        break;
      }
      if (this.extractEditId(page.url()) !== currentId) {
        await host.interruptibleSleep(ctrl, 500);
        break;
      }
      await host.interruptibleSleep(ctrl, 200);
    }
    return first.label || first.src;
  }

  async advanceToNextFilmstripImage(page: Page,
    visitedEditIds: Set<string>,
    visitedThumbSrcs: Set<string>,
    lastClickedThumbSrc: string,
    ctrl: FlowTaskController, host: FlowHostCallbacks): Promise<{ moved: boolean; clickedSrc: string }> {
    const prevName = await page
      .evaluate(() => {
        const el = document.querySelector(
          'flow-navigation-header .header-title-heading',
        );
        return (el?.textContent || '').trim();
      })
      .catch(() => '');
    const currentId = this.extractEditId(page.url());

    const waitForNewEditId = async (timeoutMs: number): Promise<boolean> => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        await host.checkPauseOrStop(ctrl);
        const nowUrl = page.url();
        const nowId = this.extractEditId(nowUrl);
        if (
          /\/edit\//i.test(nowUrl) &&
          nowId !== currentId &&
          !visitedEditIds.has(nowId)
        ) {
          // Chờ tên file góc trên trái cập nhật (tối đa 1500ms)
          const nameDeadline = Date.now() + 1500;
          while (prevName && Date.now() < nameDeadline) {
            const curName = await page
              .evaluate(() => {
                const el = document.querySelector(
                  'flow-navigation-header .header-title-heading',
                );
                return (el?.textContent || '').trim();
              })
              .catch(() => '');
            if (curName && curName !== prevName) break;
            await host.interruptibleSleep(ctrl, 150);
          }
          return true;
        }
        await host.interruptibleSleep(ctrl, 200);
      }
      return false;
    };

    const pickNextCandidate = (
      thumbs: FilmstripThumb[],
      actIdx: number,
    ): FilmstripThumb | null => {
      if (actIdx >= 0 && actIdx + 1 < thumbs.length) {
        return thumbs[actIdx + 1];
      }
      const unvisitedRight = thumbs.find(
        (t, i) =>
          i > actIdx &&
          (t.label || t.src) &&
          !visitedThumbSrcs.has(t.label || t.src),
      );
      return unvisitedRight || null;
    };

    let scan = await this.scanFilmstrip(page);
    if (scan.thumbs.length > 0) {
      let activeIdx = this.resolveActiveThumbIndex(
        scan.thumbs,
        lastClickedThumbSrc,
      );

      // Cuộn cuốn chiếu giữ ô active ở vùng giữa dải Filmstrip để vượt mượt Virtual Scroll 119+ ảnh
      const vp = scan.container;
      const pastCenterByIndex =
        activeIdx >= 0 && activeIdx >= Math.floor(scan.thumbs.length * 0.55);
      const pastCenterByCoord =
        activeIdx >= 0 &&
        vp &&
        vp.left !== undefined &&
        vp.width !== undefined &&
        vp.width > 0 &&
        scan.thumbs[activeIdx].centerX > vp.left + vp.width * 0.55;
      const atRightEnd =
        !!vp &&
        vp.scrollWidth > 0 &&
        vp.scrollLeft + vp.clientWidth >= vp.scrollWidth - 4;

      if ((pastCenterByIndex || pastCenterByCoord) && !atRightEnd) {
        await this.scrollFilmstripContainer(page, 120);
        await host.interruptibleSleep(ctrl, 400);
        scan = await this.scanFilmstrip(page);
        activeIdx = this.resolveActiveThumbIndex(
          scan.thumbs,
          lastClickedThumbSrc,
        );
      }

      let candidate = pickNextCandidate(scan.thumbs, activeIdx);
      if (candidate) {
        if (
          scan.container?.right !== undefined &&
          candidate.left + 25 > scan.container.right
        ) {
          await this.scrollFilmstripContainer(page, 120);
          await host.interruptibleSleep(ctrl, 350);
          scan = await this.scanFilmstrip(page);
          activeIdx = this.resolveActiveThumbIndex(
            scan.thumbs,
            lastClickedThumbSrc,
          );
          candidate = pickNextCandidate(scan.thumbs, activeIdx) || candidate;
        }

        await this.clickFilmstripSlot(page, candidate);
        if (await waitForNewEditId(6000)) {
          return {
            moved: true,
            clickedSrc: candidate.label || candidate.src,
          };
        }
      }

      // Chỉ kết thúc khi ĐỒNG THỜI activeIndex ở cuối mảng VÀ scrollLeft kịch phải 2 lần liên tiếp
      let consecutiveStuckAtEnd = 0;
      for (let retry = 0; retry < 4; retry++) {
        await host.checkPauseOrStop(ctrl);
        const scrollState = await this.scrollFilmstripContainer(page, 150);
        await host.interruptibleSleep(ctrl, 400);

        scan = await this.scanFilmstrip(page);
        activeIdx = this.resolveActiveThumbIndex(
          scan.thumbs,
          lastClickedThumbSrc,
        );
        candidate = pickNextCandidate(scan.thumbs, activeIdx);

        if (candidate) {
          await this.clickFilmstripSlot(page, candidate);
          if (await waitForNewEditId(4500)) {
            return {
              moved: true,
              clickedSrc: candidate.label || candidate.src,
            };
          }
        }

        if (
          activeIdx >= 0 &&
          activeIdx === scan.thumbs.length - 1 &&
          scrollState.after === scrollState.before &&
          scrollState.atRightEnd &&
          !candidate
        ) {
          consecutiveStuckAtEnd += 1;
          if (consecutiveStuckAtEnd >= 2) {
            break;
          }
        } else {
          consecutiveStuckAtEnd = 0;
        }
      }
    }

    // Fallback 1: Click JS trực tiếp nút arrow_right trên flow-navigation-rail (vì rail-container chặn pointer Playwright)
    const clickedNextRailBtn = await page
      .evaluate(() => {
        const rail = document.querySelector('flow-navigation-rail');
        if (!rail) return false;
        const btns = Array.from(
          rail.querySelectorAll('button, [role="button"]'),
        ) as HTMLElement[];
        const nextBtn = btns.find((b) => {
          const icons = Array.from(b.querySelectorAll('mat-icon'))
            .map((m) => (m.textContent || '').trim().toLowerCase())
            .join(' ');
          const aria = (b.getAttribute('aria-label') || '').toLowerCase();
          return (
            icons.includes('arrow_right') || /tiếp theo|next/i.test(aria)
          );
        });
        if (
          nextBtn &&
          !(nextBtn as HTMLButtonElement).disabled &&
          nextBtn.getAttribute('aria-disabled') !== 'true'
        ) {
          nextBtn.click();
          return true;
        }
        return false;
      })
      .catch(() => false);

    if (clickedNextRailBtn && (await waitForNewEditId(3500))) {
      return { moved: true, clickedSrc: '' };
    }

    // Fallback 2: Blur input rồi nhấn ArrowRight
    await page
      .evaluate(() => {
        (document.activeElement as HTMLElement | null)?.blur?.();
      })
      .catch(() => undefined);
    await page.keyboard.press('ArrowRight').catch(() => undefined);

    if (await waitForNewEditId(1800)) {
      return { moved: true, clickedSrc: '' };
    }

    return { moved: false, clickedSrc: '' };
  }

  async hasFlowErrorSnackbar(page: Page): Promise<string | null> {
    const snackbar = page
      .locator('.flow-snackbar-panel, mat-snack-bar-container, [role="alert"]')
      .first();
    if (await snackbar.isVisible().catch(() => false)) {
      const txt = (await snackbar.innerText().catch(() => '')).trim();
      if (
        /lỗi|quá tải|thử lại|tải lại|không thể|error|failed|too many|busy|retry|overload|limit|rate/i.test(
          txt,
        )
      ) {
        return txt || 'Google Flow báo quá tải/lỗi';
      }
    }
    return null;
  }

  async dismissFlowSnackbarViaJs(page: Page,
    ctrl: FlowTaskController, host: FlowHostCallbacks): Promise<boolean> {
    const dismissed = await page
      .evaluate(() => {
        const snackbars = Array.from(
          document.querySelectorAll(
            '.flow-snackbar-panel, mat-snack-bar-container',
          ),
        );
        let didClick = false;
        for (const sb of snackbars) {
          const el = sb as HTMLElement;
          const st = window.getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          if (
            st.display === 'none' ||
            st.visibility === 'hidden' ||
            rect.width <= 0 ||
            rect.height <= 0
          ) {
            continue;
          }
          const buttons = Array.from(
            el.querySelectorAll('button, [role="button"]'),
          ) as HTMLElement[];
          if (buttons.length === 0) continue;

          const byTextOrAria = buttons.find((b) => {
            const txt = (b.innerText || b.textContent || '').trim();
            const aria = (b.getAttribute('aria-label') || '').trim();
            return /Đóng|Close|Dismiss/i.test(`${txt} ${aria}`);
          });
          const byCloseIcon = buttons.find((b) => {
            const icons = Array.from(b.querySelectorAll('mat-icon'))
              .map((m) => (m.textContent || '').trim().toLowerCase())
              .join(' ');
            return /\bclose\b/i.test(icons);
          });
          const targetBtn =
            byTextOrAria || byCloseIcon || buttons[buttons.length - 1];
          if (targetBtn) {
            targetBtn.click();
            didClick = true;
          }
        }
        return didClick;
      })
      .catch(() => false);

    if (dismissed) {
      await host.interruptibleSleep(ctrl, 250);
    }
    return dismissed;
  }

  async readFlowSnackbarState(
    page: Page,
  ): Promise<{ text: string; hasErrorIcon: boolean; hasSpinner: boolean }> {
    return page
      .evaluate(() => {
        const nodes = Array.from(
          document.querySelectorAll(
            '.flow-snackbar-panel, mat-snack-bar-container, [role="status"], [role="alert"]',
          ),
        );
        const parts: string[] = [];
        let hasErrorIcon = false;
        let hasSpinner = false;

        for (const node of nodes) {
          const el = node as HTMLElement;
          const style = window.getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          if (
            style.display === 'none' ||
            style.visibility === 'hidden' ||
            parseFloat(style.opacity || '1') === 0 ||
            rect.width <= 0 ||
            rect.height <= 0
          ) {
            continue;
          }

          const txt = (el.innerText || el.textContent || '')
            .replace(/\s+/g, ' ')
            .trim();
          if (txt && !parts.includes(txt)) {
            parts.push(txt);
          }

          if (
            el.matches(
              '.flow-snackbar-panel, mat-snack-bar-container, [role="alert"]',
            )
          ) {
            const cls = (el.className || '').toString().toLowerCase();
            if (cls.includes('error')) {
              hasErrorIcon = true;
            }
            const spinners = Array.from(
              el.querySelectorAll(
                'mat-spinner, mat-progress-spinner, [role="progressbar"], .mdc-circular-progress, .mat-mdc-progress-spinner',
              ),
            );
            for (const sp of spinners) {
              const spSt = window.getComputedStyle(sp);
              const spRect = sp.getBoundingClientRect();
              if (
                spSt.display !== 'none' &&
                spSt.visibility !== 'hidden' &&
                spRect.width > 0 &&
                spRect.height > 0
              ) {
                hasSpinner = true;
              }
            }
            const icons = Array.from(el.querySelectorAll('mat-icon, svg'));
            for (const ic of icons) {
              const icTxt = (ic.textContent || '').trim().toLowerCase();
              const icCls = (ic.getAttribute('class') || '').toLowerCase();
              const icColor = window.getComputedStyle(ic).color || '';
              const rgb = icColor.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
              const isRed =
                !!rgb &&
                Number(rgb[1]) > 180 &&
                Number(rgb[2]) < 110 &&
                Number(rgb[3]) < 110;
              if (
                /^(error|error_outline|report|warning)$/i.test(icTxt) ||
                icCls.includes('error') ||
                isRed
              ) {
                hasErrorIcon = true;
              }
            }
          }
        }

        return { text: parts.join(' | '), hasErrorIcon, hasSpinner };
      })
      .catch(() => ({ text: '', hasErrorIcon: false, hasSpinner: false }));
  }

  async waitForEditorHeaderReady(page: Page,
    ctrl: FlowTaskController,
    timeoutMs = 10000, host: FlowHostCallbacks): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await host.checkPauseOrStop(ctrl);
      const headerVisible = await page
        .locator('flow-editor-header, flow-navigation-header, flow-editor-page')
        .first()
        .isVisible()
        .catch(() => false);
      const btn = await this.findEditorDownloadButton(page);
      const moreBtn = await this.findMobileMoreOptionsButton(page);
      if (
        headerVisible ||
        (btn && (await btn.isVisible().catch(() => false))) ||
        (moreBtn && (await moreBtn.isVisible().catch(() => false)))
      ) {
        return true;
      }
      await host.interruptibleSleep(ctrl, 300);
    }
    return false;
  }

  async waitForEditorImageReady(page: Page,
    prevImageName: string,
    ctrl: FlowTaskController,
    timeoutMs = 3000, host: FlowHostCallbacks): Promise<EditorImageInfo> {
    const deadline = Date.now() + timeoutMs;
    let info = await this.readEditorImageInfo(page);

    while (Date.now() < deadline) {
      await host.checkPauseOrStop(ctrl);
      info = await this.readEditorImageInfo(page);
      const downloadBtn = await this.findEditorDownloadButton(page);
      const cleanName = (info.imageName || '').trim();
      const hasRealName =
        !!cleanName &&
        cleanName !== 'Ảnh hiện tại' &&
        cleanName !== 'flow_image';
      const nameChanged = !prevImageName || cleanName !== prevImageName;

      if (hasRealName && nameChanged && downloadBtn) {
        break;
      }
      await host.interruptibleSleep(ctrl, 250);
    }

    return info;
  }

  async isInEditorView(page: Page): Promise<boolean> {
    if (!/\/edit\//i.test(page.url())) return false;
    return page
      .locator(
        'flow-editor-page, flow-editor-header, flow-navigation-header, flow-image-editor',
      )
      .first()
      .isVisible()
      .catch(() => false);
  }
}
