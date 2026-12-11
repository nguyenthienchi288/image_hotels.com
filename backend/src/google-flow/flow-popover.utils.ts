import { Locator, Page } from 'playwright-core';

export interface ClickMdcButtonOptions {
  verifyCondition?: () => Promise<boolean>;
  verifyWaitMs?: number;
  fallbackVerifyWaitMs?: number;
}

/**
 * Checks whether Angular Material CDK currently renders any visible floating overlay pane.
 * Never send `Escape` blindly when this returns `false`, or `.base-prompt-box` may close.
 */
export async function hasVisibleCdkOverlayPane(page: Page): Promise<boolean> {
  return page
    .evaluate(() => {
      const container = document.querySelector('.cdk-overlay-container');
      if (!container) return false;
      const panes = Array.from(
        container.querySelectorAll(
          '.cdk-overlay-pane, .settings-content-overlay, .flow-model-picker-panel, .aspect-ratio-menu-panel, [role="menu"], [role="dialog"]',
        ),
      ) as HTMLElement[];
      return panes.some((el) => {
        const st = window.getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return (
          st.display !== 'none' &&
          st.visibility !== 'hidden' &&
          parseFloat(st.opacity || '1') > 0 &&
          r.width > 10 &&
          r.height > 10
        );
      });
    })
    .catch(() => false);
}

/**
 * Clicks an Angular Material MDC button reliably through `.mat-focus-indicator` and
 * `.mat-mdc-button-touch-target` overlay spans:
 * 1) Resolves `.closest('button, [role="button"], [role="menuitemradio"], [role="menuitem"]') || el`
 * 2) Scrolls into view centered, waits 60ms, computes bounding box, performs real CDP mouse click
 * 3) If `verifyCondition` fails after 450ms, dispatches pointer/mouse events + `HTMLElement.prototype.click.call(btn)` directly on `<button>`.
 */
export async function clickAngularMaterialButton(
  page: Page,
  target: string | Locator | ((token: string) => Promise<string | boolean | null>),
  options?: ClickMdcButtonOptions,
): Promise<{ clicked: boolean; verified: boolean; usedFallback: boolean }> {
  const defaultToken = `agy_mdc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  let token = defaultToken;
  let resolved = false;

  if (typeof target === 'function') {
    const res = await target(defaultToken).catch(() => null);
    if (typeof res === 'string' && res.trim()) {
      token = res.trim();
      resolved = true;
    } else if (res === true) {
      resolved = true;
    }
  } else if (typeof target === 'string') {
    resolved = await page
      .evaluate(
        ({ sel, tok }) => {
          const nodes = Array.from(document.querySelectorAll(sel)) as HTMLElement[];
          for (const raw of nodes) {
            const btn =
              (raw.closest(
                'button, [role="button"], [role="menuitemradio"], [role="menuitem"]',
              ) as HTMLElement | null) || raw;
            const st = window.getComputedStyle(btn);
            const r = btn.getBoundingClientRect();
            if (
              st.display !== 'none' &&
              st.visibility !== 'hidden' &&
              r.width > 4 &&
              r.height > 4
            ) {
              btn.setAttribute('data-agy-mdc-click', tok);
              return true;
            }
          }
          return false;
        },
        { sel: target, tok: token },
      )
      .catch(() => false);
  } else {
    resolved = await target
      .evaluate((raw, tok) => {
        const el = raw as HTMLElement;
        const btn =
          (el.closest(
            'button, [role="button"], [role="menuitemradio"], [role="menuitem"]',
          ) as HTMLElement | null) || el;
        const r = btn.getBoundingClientRect();
        if (r.width <= 4 || r.height <= 4) return false;
        btn.setAttribute('data-agy-mdc-click', tok);
        return true;
      }, token)
      .catch(() => false);
  }

  if (!resolved) {
    return { clicked: false, verified: false, usedFallback: false };
  }

  try {
    const coords = await page
      .evaluate((tok) => {
        const btn = document.querySelector(
          `[data-agy-mdc-click="${tok}"]`,
        ) as HTMLElement | null;
        if (!btn) return null;
        btn.scrollIntoView({
          block: 'center',
          behavior: 'instant' as ScrollBehavior,
        });
        return { found: true };
      }, token)
      .catch(() => null);

    if (!coords) {
      return { clicked: false, verified: false, usedFallback: false };
    }

    await page.waitForTimeout(60);

    const rect = await page
      .evaluate((tok) => {
        const btn = document.querySelector(
          `[data-agy-mdc-click="${tok}"]`,
        ) as HTMLElement | null;
        if (!btn) return null;
        const r = btn.getBoundingClientRect();
        if (r.width <= 4 || r.height <= 4) return null;
        return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
      }, token)
      .catch(() => null);

    if (!rect) {
      return { clicked: false, verified: false, usedFallback: false };
    }

    await page.mouse.move(rect.cx, rect.cy).catch(() => undefined);
    await page.waitForTimeout(30);
    await page.mouse.down().catch(() => undefined);
    await page.waitForTimeout(55);
    await page.mouse.up().catch(() => undefined);

    if (!options?.verifyCondition) {
      return { clicked: true, verified: true, usedFallback: false };
    }

    const verifyWaitMs = options.verifyWaitMs ?? 450;
    const deadline1 = Date.now() + verifyWaitMs;
    while (Date.now() < deadline1) {
      if (await options.verifyCondition().catch(() => false)) {
        return { clicked: true, verified: true, usedFallback: false };
      }
      await page.waitForTimeout(90);
    }

    if (await options.verifyCondition().catch(() => false)) {
      return { clicked: true, verified: true, usedFallback: false };
    }

    // Fallback: Dispatch native pointer/mouse events + HTMLElement.prototype.click directly on <button>
    await page
      .evaluate((tok) => {
        const btn = document.querySelector(
          `[data-agy-mdc-click="${tok}"]`,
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
              pointerId: 1,
              pointerType: 'mouse',
              button: 0,
              buttons: 1,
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
              buttons: 1,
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
              pointerId: 1,
              pointerType: 'mouse',
              button: 0,
              buttons: 0,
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
              buttons: 0,
              clientX: cx,
              clientY: cy,
            }),
          );
        } catch {
          // Ignore synthetic event construction limits
        }
        HTMLElement.prototype.click.call(btn);
      }, token)
      .catch(() => undefined);

    const fallbackWaitMs = options.fallbackVerifyWaitMs ?? 450;
    const deadline2 = Date.now() + fallbackWaitMs;
    while (Date.now() < deadline2) {
      if (await options.verifyCondition().catch(() => false)) {
        return { clicked: true, verified: true, usedFallback: true };
      }
      await page.waitForTimeout(90);
    }

    const finalCheck = await options.verifyCondition().catch(() => false);
    return { clicked: true, verified: finalCheck, usedFallback: true };
  } finally {
    await page
      .evaluate((tok) => {
        document.querySelectorAll(`[data-agy-mdc-click="${tok}"]`).forEach((el) => {
          el.removeAttribute('data-agy-mdc-click');
        });
      }, token)
      .catch(() => undefined);
  }
}

export type FlowCanonicalModelId =
  | 'nano_banana_3'
  | 'nano_banana_2_1'
  | 'nano_banana_2_lite'
  | 'nano_banana_pro'
  | 'imagen_4'
  | 'unknown';

export type FlowThinkingLevel = 'low' | 'medium' | 'high';
export type FlowNativeResolution = '1K' | '2K';

export const FLOW_DEFAULT_MODEL = 'Nano Banana 3';
export const FLOW_MODEL_FALLBACK_ORDER = [
  'Nano Banana 3',
  'Nano Banana 2.1',
  'Nano Banana Pro',
] as const;

export interface Banana3SessionCache {
  configured: boolean;
  model: string;
  aspectRatio: string;
  resolution: FlowNativeResolution;
  thinkingLevel: FlowThinkingLevel;
}

export interface Banana3SettingsOptions {
  targetModel?: string;
  targetAspectRatio?: string;
  targetResolution?: FlowNativeResolution;
  thinkingLevel?: FlowThinkingLevel;
  enforceAspectRatio?: boolean;
  sessionConfiguredCache?: Banana3SessionCache;
  onLog?: (level: 'info' | 'warn' | 'error' | 'success', msg: string) => void;
}

export interface Banana3SettingsResult {
  ok: boolean;
  usedFastCache: boolean;
  popoverOpened: boolean;
  modelChanged: boolean;
  modelConfirmed: boolean;
  modelLabel: string;
  ratioConfirmed: boolean;
  ratioSkippedOriginal: boolean;
  ratioPrevLabel: string;
  ratioDisplayLabel: string;
  resolutionConfirmed: boolean;
  resolutionLabel: FlowNativeResolution;
  thinkingConfirmed: boolean;
  thinkingLevel: FlowThinkingLevel;
  summaryStepLog: string;
  warning?: string;
}

export interface FlowAspectRatioMeta {
  labelVi: string;
  secondaryKeywords: string[];
}

export const ASPECT_RATIO_META: Record<string, FlowAspectRatioMeta> = {
  Gốc: {
    labelVi: 'Gốc',
    secondaryKeywords: ['gốc', 'original'],
  },
  '8:1': {
    labelVi: '8:1 Biểu ngữ rộng',
    secondaryKeywords: ['biểu ngữ rộng', 'wide banner'],
  },
  '4:1': {
    labelVi: '4:1 Toàn cảnh',
    secondaryKeywords: ['toàn cảnh', 'panorama'],
  },
  '21:9': {
    labelVi: '21:9 Điện ảnh',
    secondaryKeywords: ['điện ảnh', 'cinematic'],
  },
  '16:9': {
    labelVi: '16:9 Màn hình rộng',
    secondaryKeywords: ['màn hình rộng', 'widescreen', 'khung ngang', 'landscape'],
  },
  '3:2': {
    labelVi: '3:2 Ảnh',
    secondaryKeywords: ['ảnh', 'photo'],
  },
  '4:3': {
    labelVi: '4:3 TV',
    secondaryKeywords: ['tv'],
  },
  '5:4': {
    labelVi: '5:4 In',
    secondaryKeywords: ['in', 'print'],
  },
  '1:8': {
    labelVi: '1:8 Hình chữ nhật đứng',
    secondaryKeywords: ['hình chữ nhật đứng', 'vertical'],
  },
  '1:4': {
    labelVi: '1:4 Biểu ngữ dọc',
    secondaryKeywords: ['biểu ngữ dọc', 'tall banner'],
  },
  '9:16': {
    labelVi: '9:16 Tin bài',
    secondaryKeywords: ['tin bài', 'story', 'stories'],
  },
  '2:3': {
    labelVi: '2:3 Áp phích',
    secondaryKeywords: ['áp phích', 'poster'],
  },
  '3:4': {
    labelVi: '3:4 Chân dung',
    secondaryKeywords: ['chân dung', 'portrait'],
  },
  '4:5': {
    labelVi: '4:5 Bài đăng mạng xã hội',
    secondaryKeywords: ['bài đăng mạng xã hội', 'social'],
  },
  '1:1': {
    labelVi: '1:1 Ảnh đại diện',
    secondaryKeywords: ['ảnh đại diện', 'avatar', 'vuông', 'square'],
  },
};

const UNAMBIGUOUS_SECONDARY_KEYWORDS: Record<string, string[]> = {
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

const MATERIAL_ICON_TOKENS_RE =
  /\b(keyboard_arrow_down|arrow_drop_down|arrow_drop_up|expand_more|expand_less|check|crop|crop_original|aspect_ratio|photo_size_select_large|crop_landscape|crop_portrait|crop_square|tune|settings|more_vert|download)\b/gi;

/**
 * Strips non-letter/non-number pictographs (such as the banana icon in Google Flow)
 * and Material icon ligatures from DOM text for reliable comparisons.
 */
export function normalizePopoverText(raw: string): string {
  return String(raw || '')
    .replace(/[^\p{L}\p{N}\s.:\-/]/gu, ' ')
    .replace(MATERIAL_ICON_TOKENS_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function detectFlowModelId(rawText: string): FlowCanonicalModelId {
  const clean = normalizePopoverText(rawText).toLowerCase();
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
}

export function matchesTargetModel(
  rawText: string,
  targetModel: string,
): boolean {
  const expected = detectFlowModelId(targetModel);
  const actual = detectFlowModelId(rawText);
  if (expected !== 'unknown') {
    return actual === expected;
  }
  const cleanTarget = normalizePopoverText(targetModel).toLowerCase();
  const cleanActual = normalizePopoverText(rawText).toLowerCase();
  if (!cleanTarget || !cleanActual) return false;
  return cleanActual.includes(cleanTarget);
}

export function isOriginalAspectTarget(targetRatio: string): boolean {
  const clean = normalizePopoverText(targetRatio).toLowerCase();
  return !clean || clean === 'gốc' || clean === 'original';
}

export function extractRatioTokens(rawText: string): string[] {
  const normalized = normalizePopoverText(rawText);
  const matches: string[] = [];
  const re = /(?:^|[^\d:])(\d{1,2}:\d{1,2})(?=[^\d:]|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(normalized)) !== null) {
    matches.push(m[1]);
  }
  return matches;
}

export function matchesTargetAspectRatio(
  rawText: string,
  targetRatio: string,
): boolean {
  if (/nano\s*banana|imagen|tín dụng|credits?/i.test(rawText || '')) {
    return false;
  }
  const cleanTarget = normalizePopoverText(targetRatio);
  const cleanActual = normalizePopoverText(rawText);
  if (!cleanActual) return false;

  if (isOriginalAspectTarget(cleanTarget)) {
    if (extractRatioTokens(cleanActual).length > 0) return false;
    return /(?:^|[\s(])(gốc|original)(?:[\s)]|$)/i.test(cleanActual);
  }

  const tokens = extractRatioTokens(cleanActual);
  if (tokens.length > 1) {
    return false;
  }
  if (tokens.length === 1) {
    return tokens[0] === cleanTarget;
  }

  const lowerActual = cleanActual.toLowerCase();
  const secondary = UNAMBIGUOUS_SECONDARY_KEYWORDS[cleanTarget] || [];
  return secondary.some((kw) => lowerActual.includes(kw));
}

export function formatAspectRatioDisplayLabel(targetRatio: string): string {
  const clean = normalizePopoverText(targetRatio);
  if (isOriginalAspectTarget(clean)) return 'Gốc';
  return ASPECT_RATIO_META[clean]?.labelVi || clean;
}

export function matchesThinkingLevel(
  rawText: string,
  level: FlowThinkingLevel,
): boolean {
  const clean = normalizePopoverText(rawText);
  if (!clean) return false;
  if (level === 'low') return /^(Thấp|Low)$/i.test(clean);
  if (level === 'high') return /^(Cao|High)$/i.test(clean);
  return /^(Trung bình|Medium)$/i.test(clean);
}

export function formatThinkingLevelVi(level: FlowThinkingLevel): string {
  if (level === 'low') return 'Thấp';
  if (level === 'high') return 'Cao';
  return 'Trung bình';
}

export function matchesNativeResolution(
  rawText: string,
  resolution: FlowNativeResolution,
): boolean {
  const clean = normalizePopoverText(rawText);
  if (!clean) return false;
  return new RegExp(`^\\s*${resolution}\\s*$`, 'i').test(clean);
}

/**
 * Configures the new Angular Google Flow (flow.google.com) settings popover:
 * 1) Model (`Nano Banana 3` default with fallback `Nano Banana 2.1` -> `Nano Banana Pro`)
 * 2) Aspect Ratio (`Gốc` -> `16:9 Màn hình rộng`)
 * 3) Native Resolution (`2K` | `1K`)
 * 4) Thinking Level (`Thấp` | `Trung bình` | `Cao`)
 * Closes cleanly with Escape / backdrop click and maintains session cache.
 */
export async function ensureBanana3SettingsConfigured(
  page: Page,
  options: Banana3SettingsOptions = {},
): Promise<Banana3SettingsResult> {
  const requestedModel =
    normalizePopoverText(options.targetModel || FLOW_DEFAULT_MODEL) ||
    FLOW_DEFAULT_MODEL;
  const targetRatio =
    normalizePopoverText(options.targetAspectRatio || '16:9') || '16:9';
  const targetRes: FlowNativeResolution =
    options.targetResolution === '1K' ? '1K' : '2K';
  const targetThinking: FlowThinkingLevel =
    options.thinkingLevel === 'low' || options.thinkingLevel === 'high'
      ? options.thinkingLevel
      : 'medium';
  const enforceRatio = options.enforceAspectRatio !== false;
  const wantOriginal = isOriginalAspectTarget(targetRatio);
  const ratioDisplayLabel = formatAspectRatioDisplayLabel(targetRatio);

  const readTriggerSummary = async (): Promise<{
    found: boolean;
    summaryText: string;
    summaryIcons: string[];
    hasCropOriginalIcon: boolean;
  }> => {
    return page
      .evaluate(() => {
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
              el.classList.contains('google-material-icons') ||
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

        const selectors = [
          'div.base-prompt-box button.settings-trigger-button',
          'flow-base-prompt-box button.settings-trigger-button',
          'flow-edit-image-prompt-box button.settings-trigger-button',
          'flow-stage-edit-image-prompt-box button.settings-trigger-button',
          'button[aria-label="Điều kiện kích hoạt cài đặt"]',
          'button[aria-label="Settings trigger"]',
        ];
        for (const sel of selectors) {
          const btn = document.querySelector(sel) as HTMLElement | null;
          if (!btn) continue;
          const r = btn.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          const summaryEl =
            (btn.querySelector('.settings-summary') as HTMLElement | null) ||
            btn;
          const summaryText = cleanLabel(summaryEl);
          const summaryIcons = Array.from(
            summaryEl.querySelectorAll('mat-icon, .mat-icon, .google-symbols'),
          )
            .map((m) => (m.textContent || '').trim().toLowerCase())
            .filter(Boolean);
          const hasCropOriginalIcon = summaryIcons.includes('crop_original');
          return {
            found: true,
            summaryText,
            summaryIcons,
            hasCropOriginalIcon,
          };
        }
        return {
          found: false,
          summaryText: '',
          summaryIcons: [] as string[],
          hasCropOriginalIcon: false,
        };
      })
      .catch(() => ({
        found: false,
        summaryText: '',
        summaryIcons: [] as string[],
        hasCropOriginalIcon: false,
      }));
  };

  const triggerInfo = await readTriggerSummary();
  if (!triggerInfo.found) {
    return {
      ok: false,
      usedFastCache: false,
      popoverOpened: false,
      modelChanged: false,
      modelConfirmed: false,
      modelLabel: requestedModel,
      ratioConfirmed: false,
      ratioSkippedOriginal: wantOriginal,
      ratioPrevLabel: '',
      ratioDisplayLabel,
      resolutionConfirmed: false,
      resolutionLabel: targetRes,
      thinkingConfirmed: false,
      thinkingLevel: targetThinking,
      summaryStepLog: 'Không tìm thấy nút settings-trigger-button',
      warning: 'Không tìm thấy nút cài đặt trên khung lệnh Google Flow mới.',
    };
  }

  // Fast-path cache check: NEVER skip when summary still shows `crop_original` while targeting non-original ratio (e.g. 16:9)
  const cache = options.sessionConfiguredCache;
  if (
    cache?.configured &&
    matchesTargetModel(cache.model, requestedModel) &&
    cache.aspectRatio === targetRatio &&
    cache.resolution === targetRes &&
    cache.thinkingLevel === targetThinking &&
    (!enforceRatio || wantOriginal || !triggerInfo.hasCropOriginalIcon)
  ) {
    const cleanSummary = normalizePopoverText(triggerInfo.summaryText);
    const summaryModelOk = matchesTargetModel(cleanSummary, requestedModel);
    const summaryHasOriginal =
      triggerInfo.hasCropOriginalIcon ||
      /(?:^|[\s(])(gốc|original)(?:[\s)]|$)/i.test(cleanSummary);
    const summaryRatioOk = !enforceRatio
      ? true
      : wantOriginal
        ? summaryHasOriginal || !extractRatioTokens(cleanSummary).length
        : !summaryHasOriginal &&
          (matchesTargetAspectRatio(cleanSummary, targetRatio) ||
            extractRatioTokens(cleanSummary).includes(targetRatio));
    const summaryResOk =
      !/\b(1K|2K)\b/i.test(cleanSummary) ||
      new RegExp(`\\b${targetRes}\\b`, 'i').test(cleanSummary);

    if (summaryModelOk && summaryRatioOk && summaryResOk) {
      return {
        ok: true,
        usedFastCache: true,
        popoverOpened: false,
        modelChanged: false,
        modelConfirmed: true,
        modelLabel: cache.model,
        ratioConfirmed: true,
        ratioSkippedOriginal: wantOriginal,
        ratioPrevLabel: ratioDisplayLabel,
        ratioDisplayLabel,
        resolutionConfirmed: true,
        resolutionLabel: targetRes,
        thinkingConfirmed: true,
        thinkingLevel: targetThinking,
        summaryStepLog: `Giữ cấu hình phiên đã xác nhận (${cache.model} / ${ratioDisplayLabel} / ${targetRes} / ${formatThinkingLevelVi(targetThinking)})`,
      };
    }
  }

  const isSettingsOverlayOpen = async (): Promise<boolean> => {
    return page
      .evaluate(() => {
        const candidates = Array.from(
          document.querySelectorAll(
            '.cdk-overlay-container .settings-content-overlay, .cdk-overlay-container [role="dialog"], .cdk-overlay-container .cdk-overlay-pane',
          ),
        ) as HTMLElement[];
        return candidates.some((el) => {
          const st = window.getComputedStyle(el);
          const r = el.getBoundingClientRect();
          if (
            st.display === 'none' ||
            st.visibility === 'hidden' ||
            r.width <= 50 ||
            r.height <= 50
          ) {
            return false;
          }
          if (el.classList.contains('settings-content-overlay')) return true;
          return Boolean(
            el.querySelector(
              'button, flow-toggles, .mat-button-toggle-button, mat-button-toggle',
            ),
          );
        });
      })
      .catch(() => false);
  };

  const clickSettingsTrigger = async (): Promise<boolean> => {
    if (await isSettingsOverlayOpen()) return true;

    const triggerSelectors = [
      'div.base-prompt-box button.settings-trigger-button',
      'flow-base-prompt-box button.settings-trigger-button',
      'flow-edit-image-prompt-box button.settings-trigger-button',
      'flow-stage-edit-image-prompt-box button.settings-trigger-button',
      'button[aria-label="Điều kiện kích hoạt cài đặt"]',
      'button[aria-label="Settings trigger"]',
    ].join(', ');

    const res = await clickAngularMaterialButton(page, triggerSelectors, {
      verifyCondition: isSettingsOverlayOpen,
      verifyWaitMs: 650,
      fallbackVerifyWaitMs: 650,
    });
    if (res.verified) return true;

    for (let i = 0; i < 10; i++) {
      if (await isSettingsOverlayOpen()) return true;
      await page.waitForTimeout(100);
    }
    return false;
  };

  const closeOverlayCleanly = async (): Promise<void> => {
    // Strictly never press Escape when no `.cdk-overlay-pane` is open (avoid collapsing `.base-prompt-box`)
    if (!(await hasVisibleCdkOverlayPane(page))) {
      return;
    }

    await page
      .evaluate(() => {
        const bd = document.querySelector(
          '.cdk-overlay-container .cdk-overlay-backdrop.cdk-overlay-backdrop-showing, .cdk-overlay-container .cdk-overlay-backdrop, .cdk-overlay-backdrop.cdk-overlay-backdrop-showing, .cdk-overlay-backdrop',
        ) as HTMLElement | null;
        if (bd) bd.click();
      })
      .catch(() => undefined);
    await page.waitForTimeout(180);

    if (!(await hasVisibleCdkOverlayPane(page))) {
      return;
    }

    // Re-click settings-trigger-button to toggle overlay off without sending Escape
    const triggerSelectors = [
      'div.base-prompt-box button.settings-trigger-button',
      'flow-base-prompt-box button.settings-trigger-button',
      'flow-edit-image-prompt-box button.settings-trigger-button',
      'button[aria-label="Điều kiện kích hoạt cài đặt"]',
      'button[aria-label="Settings trigger"]',
    ].join(', ');
    await clickAngularMaterialButton(page, triggerSelectors, {
      verifyCondition: async () => !(await hasVisibleCdkOverlayPane(page)),
      verifyWaitMs: 350,
      fallbackVerifyWaitMs: 350,
    });
    await page.waitForTimeout(160);

    if (await hasVisibleCdkOverlayPane(page)) {
      await page.keyboard.press('Escape').catch(() => undefined);
      await page.waitForTimeout(150);
    }
  };

  const opened = await clickSettingsTrigger();
  if (!opened) {
    return {
      ok: false,
      usedFastCache: false,
      popoverOpened: false,
      modelChanged: false,
      modelConfirmed: false,
      modelLabel: requestedModel,
      ratioConfirmed: false,
      ratioSkippedOriginal: wantOriginal,
      ratioPrevLabel: '',
      ratioDisplayLabel,
      resolutionConfirmed: false,
      resolutionLabel: targetRes,
      thinkingConfirmed: false,
      thinkingLevel: targetThinking,
      summaryStepLog: 'Không mở được settings-content-overlay',
      warning: 'Không mở được bảng cài đặt Google Flow mới.',
    };
  }

  // 1. Model Selection (`Nano Banana 3` default, fallback `Nano Banana 2.1` -> `Nano Banana Pro`)
  let modelChanged = false;
  let modelConfirmed = false;
  let effectiveModelLabel = requestedModel;

  const modelPriority: string[] = [requestedModel];
  for (const fb of FLOW_MODEL_FALLBACK_ORDER) {
    if (!modelPriority.some((m) => matchesTargetModel(m, fb))) {
      modelPriority.push(fb);
    }
  }

  const readCurrentModelTriggerText = async (): Promise<string> => {
    return page
      .evaluate(() => {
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
              el.classList.contains('google-material-icons') ||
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
        const overlay =
          document.querySelector('.cdk-overlay-container .settings-content-overlay') ||
          document.querySelector('.cdk-overlay-container');
        if (!overlay) return '';
        const btns = Array.from(
          overlay.querySelectorAll('button, [role="button"], [role="combobox"]'),
        ) as HTMLElement[];
        for (const b of btns) {
          const r = b.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          const txt = cleanLabel(b);
          if (/Nano\s*Banana|Imagen/i.test(txt)) {
            return txt;
          }
        }
        return '';
      })
      .catch(() => '');
  };

  const isModelMenuOpen = async (): Promise<boolean> => {
    return page
      .evaluate(() => {
        const p =
          document.querySelector(
            '.cdk-overlay-container .flow-model-picker-panel',
          ) ||
          Array.from(
            document.querySelectorAll(
              '.cdk-overlay-container .mat-mdc-menu-panel, .cdk-overlay-container [role="menu"]',
            ),
          ).find((el) => /Nano\s*Banana|Imagen/i.test(el.textContent || ''));
        if (!p) return false;
        const r = (p as HTMLElement).getBoundingClientRect();
        return r.width > 40 && r.height > 30;
      })
      .catch(() => false);
  };

  const initialModelTrig = await readCurrentModelTriggerText();
  if (initialModelTrig && matchesTargetModel(initialModelTrig, requestedModel)) {
    modelConfirmed = true;
    effectiveModelLabel =
      normalizePopoverText(initialModelTrig) || requestedModel;
  } else {
    const modelTrigClick = await clickAngularMaterialButton(
      page,
      async (tok) =>
        page.evaluate((t) => {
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
                el.classList.contains('google-material-icons') ||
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
          const overlay =
            document.querySelector('.cdk-overlay-container .settings-content-overlay') ||
            document.querySelector('.cdk-overlay-container');
          if (!overlay) return false;
          const btns = Array.from(
            overlay.querySelectorAll('button, [role="button"], [role="combobox"]'),
          ) as HTMLElement[];
          for (const b of btns) {
            const r = b.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) continue;
            if (/Nano\s*Banana|Imagen/i.test(cleanLabel(b))) {
              const btn =
                (b.closest('button, [role="button"]') as HTMLElement | null) || b;
              btn.setAttribute('data-agy-mdc-click', t);
              return true;
            }
          }
          return false;
        }, tok),
      {
        verifyCondition: isModelMenuOpen,
        verifyWaitMs: 500,
        fallbackVerifyWaitMs: 500,
      },
    );

    if (modelTrigClick.clicked) {
      let pickedLabel = '';
      const optClick = await clickAngularMaterialButton(
        page,
        async (tok) => {
          const res = await page
            .evaluate(
              ({ priorityList, t }) => {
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
                      el.classList.contains('google-material-icons') ||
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

                const panel =
                  document.querySelector(
                    '.cdk-overlay-container .flow-model-picker-panel.mat-mdc-menu-panel',
                  ) ||
                  document.querySelector(
                    '.cdk-overlay-container .flow-model-picker-panel',
                  ) ||
                  Array.from(
                    document.querySelectorAll(
                      '.cdk-overlay-container .mat-mdc-menu-panel, .cdk-overlay-container [role="menu"]',
                    ),
                  ).find((el) => /Nano\s*Banana|Imagen/i.test(el.textContent || ''));
                if (!panel) return { found: false, label: '' };

                const items = Array.from(
                  panel.querySelectorAll(
                    'flow-menu-item button, button[role="menuitemradio"], button[role="menuitem"], .mat-mdc-menu-item, [role="menuitemradio"], [role="menuitem"], [role="option"], flow-menu-item, button',
                  ),
                ) as HTMLElement[];

                const matchModel = (actualRaw: string, target: string): boolean => {
                  const a = actualRaw.toLowerCase();
                  const tStr = target.toLowerCase();
                  if (!a || !tStr) return false;
                  if (/\bnano\s*banana\s*3\b/i.test(tStr)) {
                    return /\bnano\s*banana\s*3\b/i.test(a);
                  }
                  if (/\bnano\s*banana\s*2\s*lite\b/i.test(tStr)) {
                    return /\bnano\s*banana\s*2\s*lite\b/i.test(a);
                  }
                  if (/\bnano\s*banana\s*2\.1\b/i.test(tStr)) {
                    return /\bnano\s*banana\s*2\.1\b/i.test(a);
                  }
                  if (/\bnano\s*banana\s*pro\b/i.test(tStr)) {
                    return /\bnano\s*banana\s*pro\b/i.test(a);
                  }
                  return a.includes(tStr);
                };

                for (const candidateModel of priorityList) {
                  for (const item of items) {
                    const btn =
                      (item.closest(
                        'button, [role="menuitemradio"], [role="menuitem"]',
                      ) as HTMLElement | null) || item;
                    const r = btn.getBoundingClientRect();
                    if (r.width <= 0 || r.height <= 0) continue;
                    if (
                      (btn as HTMLButtonElement).disabled ||
                      btn.getAttribute('aria-disabled') === 'true'
                    ) {
                      continue;
                    }
                    const labelEl =
                      (btn.querySelector('.item-text .label') as HTMLElement | null) ||
                      (btn.querySelector('.label') as HTMLElement | null);
                    const rawTxt = labelEl ? cleanLabel(labelEl) : cleanLabel(btn);
                    if (matchModel(rawTxt, candidateModel)) {
                      btn.setAttribute('data-agy-mdc-click', t);
                      return { found: true, label: rawTxt };
                    }
                  }
                }
                return { found: false, label: '' };
              },
              { priorityList: modelPriority, t: tok },
            )
            .catch(() => ({ found: false, label: '' }));
          pickedLabel = res.label;
          return res.found;
        },
        {
          verifyCondition: async () => !(await isModelMenuOpen()),
          verifyWaitMs: 450,
          fallbackVerifyWaitMs: 450,
        },
      );

      if (optClick.clicked) {
        modelChanged = true;
        modelConfirmed = true;
        effectiveModelLabel = pickedLabel || requestedModel;
        if (!matchesTargetModel(effectiveModelLabel, requestedModel)) {
          options.onLog?.(
            'warn',
            `Tài khoản chưa mở "${requestedModel}", tự động fallback sang "${effectiveModelLabel}".`,
          );
        }
        await page.waitForTimeout(180);
      }
    }
  }

  // Wait up to 600ms for model picker panel to finish closing before Aspect Ratio phase
  const pickerCloseDeadline = Date.now() + 600;
  while (Date.now() < pickerCloseDeadline) {
    if (!(await isModelMenuOpen())) break;
    await page.waitForTimeout(80);
  }

  // 2. Independent Aspect Ratio Phase (`Gốc` / `crop_original` -> `16:9 Màn hình rộng`, up to 3 attempts)
  let ratioConfirmed = false;
  let ratioPrevLabel = '';

  const inspectRatioTrigger = async (): Promise<{
    found: boolean;
    text: string;
    hasCropOriginal: boolean;
    hasAspectIcon: boolean;
  }> => {
    return page
      .evaluate(() => {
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
              el.classList.contains('google-material-icons') ||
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
        const overlay =
          document.querySelector('.cdk-overlay-container .settings-content-overlay') ||
          document.querySelector('.cdk-overlay-container');
        if (!overlay) {
          return { found: false, text: '', hasCropOriginal: false, hasAspectIcon: false };
        }
        const btns = Array.from(
          overlay.querySelectorAll(
            'button, [role="button"], [role="combobox"], .mat-mdc-menu-trigger',
          ),
        ) as HTMLElement[];
        for (const b of btns) {
          const r = b.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          const txt = cleanLabel(b);
          if (/Nano\s*Banana|Imagen/i.test(txt)) continue;
          if (/^(1K|2K|Thấp|Trung bình|Cao|Low|Medium|High)$/i.test(txt)) {
            continue;
          }
          const icons = Array.from(
            b.querySelectorAll('mat-icon, .mat-icon, .google-symbols'),
          )
            .map((m) => (m.textContent || '').trim().toLowerCase())
            .join(' ');
          const hasAspectIcon = Boolean(b.querySelector('flow-aspect-ratio-icon'));
          const hasCropOriginal = /\bcrop_original\b/.test(icons);
          const hasRatioIconLigature =
            /\b(crop_original|image|aspect_ratio|crop_16_9|crop_landscape|crop_portrait|crop_square|crop)\b/.test(
              icons,
            );
          const exactRatioLabelRe =
            /^(Gốc|Original|16:9|9:16|4:3|3:2|1:1|21:9|8:1|1:8|4:1|1:4|2:3|3:4|4:5|5:4)$/i;
          if (
            hasCropOriginal ||
            hasAspectIcon ||
            hasRatioIconLigature ||
            exactRatioLabelRe.test(txt) ||
            /(gốc|original|\d{1,2}:\d{1,2}|màn hình rộng|widescreen|toàn cảnh|điện ảnh|chân dung|ảnh|tv|in|áp phích|tin bài)/i.test(
              txt,
            )
          ) {
            return {
              found: true,
              text: txt || (hasCropOriginal ? 'Gốc' : ''),
              hasCropOriginal,
              hasAspectIcon,
            };
          }
        }
        return { found: false, text: '', hasCropOriginal: false, hasAspectIcon: false };
      })
      .catch(() => ({
        found: false,
        text: '',
        hasCropOriginal: false,
        hasAspectIcon: false,
      }));
  };

  const isAspectRatioMenuOpen = async (): Promise<boolean> => {
    return page
      .evaluate(() => {
        const panel =
          document.querySelector(
            '.cdk-overlay-container .aspect-ratio-menu-panel.mat-mdc-menu-panel',
          ) ||
          document.querySelector(
            '.cdk-overlay-container .aspect-ratio-menu-panel',
          ) ||
          Array.from(
            document.querySelectorAll(
              '.cdk-overlay-container .mat-mdc-menu-panel, .cdk-overlay-container [role="menu"]',
            ),
          ).find((el) =>
            Boolean(
              el.querySelector(
                'flow-menu-item button[role="menuitemradio"], flow-aspect-ratio-icon',
              ),
            ) ||
            /\b16:9\b|Màn hình rộng|Widescreen/i.test(el.textContent || ''),
          );
        if (!panel) return false;
        const r = (panel as HTMLElement).getBoundingClientRect();
        return r.width > 40 && r.height > 30;
      })
      .catch(() => false);
  };

  if (!enforceRatio) {
    ratioConfirmed = true;
  } else {
    const preTriggerCheck = await readTriggerSummary();
    ratioPrevLabel = normalizePopoverText(preTriggerCheck.summaryText) || 'Gốc';

    const summaryAlreadyTarget =
      !wantOriginal &&
      !preTriggerCheck.hasCropOriginalIcon &&
      !/\b(gốc|original)\b/i.test(preTriggerCheck.summaryText) &&
      matchesTargetAspectRatio(preTriggerCheck.summaryText, targetRatio);

    if (summaryAlreadyTarget) {
      await clickSettingsTrigger();
      const overlayCheck = await inspectRatioTrigger();
      if (
        overlayCheck.found &&
        !overlayCheck.hasCropOriginal &&
        matchesTargetAspectRatio(overlayCheck.text, targetRatio)
      ) {
        ratioConfirmed = true;
      }
    }

    for (let ratioAttempt = 1; ratioAttempt <= 3 && !ratioConfirmed; ratioAttempt++) {
      // If model picker panel is somehow still open, close just the sub-menu or wait
      if (await isModelMenuOpen()) {
        await page.waitForTimeout(200);
      }

      // Ensure .settings-content-overlay is open (Model selection on real flow.google.com can close it)
      if (!(await isSettingsOverlayOpen())) {
        await clickSettingsTrigger();
        await page.waitForTimeout(300);
      } else {
        await clickSettingsTrigger();
      }

      const ratioTrig = await inspectRatioTrigger();
      if (ratioAttempt === 1 && ratioTrig.found) {
        ratioPrevLabel = normalizePopoverText(ratioTrig.text) || ratioPrevLabel || 'Gốc';
      }

      const ratioAlreadyMatched =
        ratioTrig.found &&
        (wantOriginal
          ? ratioTrig.hasCropOriginal ||
            matchesTargetAspectRatio(ratioTrig.text, targetRatio)
          : !ratioTrig.hasCropOriginal &&
            matchesTargetAspectRatio(ratioTrig.text, targetRatio));

      if (ratioAlreadyMatched) {
        ratioConfirmed = true;
        break;
      }

      if (!ratioTrig.found) {
        await page.waitForTimeout(200);
        continue;
      }

      const ratioTrigClick = await clickAngularMaterialButton(
        page,
        async (tok) =>
          page.evaluate((t) => {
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
                  el.classList.contains('google-material-icons') ||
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
            const overlay =
              document.querySelector('.cdk-overlay-container .settings-content-overlay') ||
              document.querySelector('.cdk-overlay-container');
            if (!overlay) return false;
            const btns = Array.from(
              overlay.querySelectorAll(
                'button, [role="button"], [role="combobox"], .mat-mdc-menu-trigger',
              ),
            ) as HTMLElement[];
            const exactRatioLabelRe =
              /^(Gốc|Original|16:9|9:16|4:3|3:2|1:1|21:9|8:1|1:8|4:1|1:4|2:3|3:4|4:5|5:4)$/i;
            for (const b of btns) {
              const r = b.getBoundingClientRect();
              if (r.width <= 0 || r.height <= 0) continue;
              const txt = cleanLabel(b);
              if (/Nano\s*Banana|Imagen/i.test(txt)) continue;
              if (/^(1K|2K|Thấp|Trung bình|Cao|Low|Medium|High)$/i.test(txt)) {
                continue;
              }
              const icons = Array.from(
                b.querySelectorAll('mat-icon, .mat-icon, .google-symbols'),
              )
                .map((m) => (m.textContent || '').trim().toLowerCase())
                .join(' ');
              const hasAspectIcon = Boolean(b.querySelector('flow-aspect-ratio-icon'));
              if (
                /\bcrop_original\b/.test(icons) ||
                hasAspectIcon ||
                /\b(image|aspect_ratio|crop_16_9|crop_landscape|crop_portrait|crop_square|crop)\b/.test(
                  icons,
                ) ||
                exactRatioLabelRe.test(txt) ||
                /(gốc|original|\d{1,2}:\d{1,2}|màn hình rộng|widescreen|toàn cảnh|điện ảnh|chân dung|ảnh|tv|in|áp phích|tin bài)/i.test(
                  txt,
                )
              ) {
                const btn =
                  (b.closest('button, [role="button"], [role="combobox"]') as HTMLElement | null) ||
                  b;
                btn.setAttribute('data-agy-mdc-click', t);
                return true;
              }
            }
            return false;
          }, tok),
        {
          verifyCondition: isAspectRatioMenuOpen,
          verifyWaitMs: 550,
          fallbackVerifyWaitMs: 550,
        },
      );

      if (ratioTrigClick.clicked && (ratioTrigClick.verified || (await isAspectRatioMenuOpen()))) {
        const optionClick = await clickAngularMaterialButton(
          page,
          async (tok) =>
            page.evaluate(
              ({ target, t }) => {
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
                      el.classList.contains('google-material-icons') ||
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

                const panel =
                  document.querySelector(
                    '.cdk-overlay-container .aspect-ratio-menu-panel.mat-mdc-menu-panel',
                  ) ||
                  document.querySelector(
                    '.cdk-overlay-container .aspect-ratio-menu-panel',
                  ) ||
                  Array.from(
                    document.querySelectorAll(
                      '.cdk-overlay-container .mat-mdc-menu-panel, .cdk-overlay-container [role="menu"]',
                    ),
                  ).find((el) =>
                    Boolean(
                      el.querySelector(
                        'flow-menu-item button[role="menuitemradio"], flow-aspect-ratio-icon',
                      ),
                    ) ||
                    /\b16:9\b|Màn hình rộng|Widescreen|Gốc|Original/i.test(
                      cleanLabel(el),
                    ),
                  );
                if (!panel) return false;

                const buttons = Array.from(
                  panel.querySelectorAll(
                    'flow-menu-item button[role="menuitemradio"], button.flow-internal-menu-item, button[role="menuitemradio"], button.mat-mdc-menu-item, .mat-mdc-menu-item, [role="menuitemradio"], [role="menuitem"], flow-menu-item button, flow-menu-item, button',
                  ),
                ) as HTMLElement[];

                const wantOrig =
                  !target ||
                  target.toLowerCase() === 'gốc' ||
                  target.toLowerCase() === 'original';

                let chosen: HTMLElement | null = null;
                for (const item of buttons) {
                  const btn =
                    (item.closest(
                      'button, [role="menuitemradio"], [role="menuitem"]',
                    ) as HTMLElement | null) || item;
                  const r = btn.getBoundingClientRect();
                  if (r.width <= 0 || r.height <= 0) continue;

                  const itemTextLabel = btn.querySelector(
                    '.item-text .label',
                  ) as HTMLElement | null;
                  const anyLabel = btn.querySelector('.label') as HTMLElement | null;
                  const directLabel = cleanLabel(itemTextLabel || anyLabel || btn);

                  if (wantOrig) {
                    if (/^(gốc|original)$/i.test(directLabel)) {
                      chosen = btn;
                      break;
                    }
                    continue;
                  }

                  if (directLabel === target) {
                    chosen = btn;
                    break;
                  }
                }

                if (!chosen && !wantOrig) {
                  for (const item of buttons) {
                    const btn =
                      (item.closest(
                        'button, [role="menuitemradio"], [role="menuitem"]',
                      ) as HTMLElement | null) || item;
                    const r = btn.getBoundingClientRect();
                    if (r.width <= 0 || r.height <= 0) continue;
                    const fullTxt = cleanLabel(btn);
                    const toks = fullTxt.match(/\d{1,2}:\d{1,2}/g) || [];
                    if (toks.length === 1 && toks[0] === target) {
                      chosen = btn;
                      break;
                    }
                    if (
                      target === '16:9' &&
                      toks.length <= 1 &&
                      /16:9|màn hình rộng|widescreen/i.test(fullTxt)
                    ) {
                      chosen = btn;
                      break;
                    }
                  }
                }

                if (!chosen) return false;
                chosen.scrollIntoView({
                  block: 'nearest',
                  behavior: 'instant' as ScrollBehavior,
                });
                chosen.setAttribute('data-agy-mdc-click', t);
                return true;
              },
              { target: targetRatio, t: tok },
            ),
          {
            verifyCondition: async () => !(await isAspectRatioMenuOpen()),
            verifyWaitMs: 550,
            fallbackVerifyWaitMs: 550,
          },
        );

        if (optionClick.clicked) {
          await page.waitForTimeout(250);
          const summaryAfter = await readTriggerSummary();
          const summaryOk = wantOriginal
            ? summaryAfter.hasCropOriginalIcon ||
              /\b(gốc|original)\b/i.test(summaryAfter.summaryText)
            : !summaryAfter.hasCropOriginalIcon;
          await clickSettingsTrigger();
          const afterRatio = await inspectRatioTrigger();
          ratioConfirmed =
            summaryOk &&
            (!afterRatio.found ||
              (wantOriginal
                ? afterRatio.hasCropOriginal ||
                  matchesTargetAspectRatio(afterRatio.text, targetRatio)
                : !afterRatio.hasCropOriginal &&
                  matchesTargetAspectRatio(afterRatio.text, targetRatio)));
        }
      }
    }
  }

  // 3. Native Resolution (`1K` | `2K`) - optional per model (e.g. Nano Banana 2 Lite has no toggle)
  await clickSettingsTrigger();
  const hasResolutionToggle = await page
    .evaluate(() => {
      const overlay =
        document.querySelector('.cdk-overlay-container .settings-content-overlay') ||
        document.querySelector('.cdk-overlay-container');
      if (!overlay) return false;
      const btns = Array.from(
        overlay.querySelectorAll(
          'flow-toggles button, .mat-button-toggle-button, mat-button-toggle button, [role="radio"], button',
        ),
      ) as HTMLElement[];
      return btns.some((b) => {
        const r = b.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        const lbl = (b.textContent || '').replace(/\s+/g, ' ').trim();
        return /^\s*(1K|2K)\s*$/i.test(lbl);
      });
    })
    .catch(() => false);

  const isResToggleActive = async (resVal: string): Promise<boolean> => {
    return page
      .evaluate((target) => {
        const overlay =
          document.querySelector('.cdk-overlay-container .settings-content-overlay') ||
          document.querySelector('.cdk-overlay-container');
        if (!overlay) return false;
        const btns = Array.from(
          overlay.querySelectorAll(
            'flow-toggles button, .mat-button-toggle-button, mat-button-toggle button, [role="radio"], button',
          ),
        ) as HTMLElement[];
        const re = new RegExp(`^\\s*${target}\\s*$`, 'i');
        for (const b of btns) {
          const r = b.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          const lbl = (b.textContent || '').replace(/\s+/g, ' ').trim();
          if (!re.test(lbl)) continue;
          const host = b.closest('mat-button-toggle') || b;
          if (
            b.getAttribute('aria-pressed') === 'true' ||
            b.getAttribute('aria-checked') === 'true' ||
            host.classList.contains('mat-button-toggle-checked') ||
            b.classList.contains('selected') ||
            b.classList.contains('active')
          ) {
            return true;
          }
        }
        return false;
      }, resVal)
      .catch(() => false);
  };

  let resolutionConfirmed = !hasResolutionToggle
    ? true
    : await isResToggleActive(targetRes);
  if (hasResolutionToggle && !resolutionConfirmed) {
    const resClick = await clickAngularMaterialButton(
      page,
      async (tok) =>
        page.evaluate(
          ({ resTarget, t }) => {
            const overlay =
              document.querySelector('.cdk-overlay-container .settings-content-overlay') ||
              document.querySelector('.cdk-overlay-container');
            if (!overlay) return false;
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
                  el.classList.contains('google-material-icons') ||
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
            const btns = Array.from(
              overlay.querySelectorAll(
                'flow-toggles button, .mat-button-toggle-button, mat-button-toggle button, [role="radio"], button',
              ),
            ) as HTMLElement[];
            const re = new RegExp(`^\\s*${resTarget}\\s*$`, 'i');
            for (const b of btns) {
              const r = b.getBoundingClientRect();
              if (r.width <= 0 || r.height <= 0) continue;
              if (re.test(cleanLabel(b))) {
                const btn = (b.closest('button, [role="radio"]') as HTMLElement | null) || b;
                btn.setAttribute('data-agy-mdc-click', t);
                return true;
              }
            }
            return false;
          },
          { resTarget: targetRes, t: tok },
        ),
      {
        verifyCondition: () => isResToggleActive(targetRes),
        verifyWaitMs: 350,
        fallbackVerifyWaitMs: 350,
      },
    );
    resolutionConfirmed = resClick.verified || (await isResToggleActive(targetRes));
  }

  await page.waitForTimeout(100);

  // 4. Thinking Level (`Thấp` | `Trung bình` | `Cao`) - optional per model (e.g. Nano Banana 2 Lite / 2.1 omit it)
  const hasThinkingToggle = await page
    .evaluate(() => {
      const overlay =
        document.querySelector('.cdk-overlay-container .settings-content-overlay') ||
        document.querySelector('.cdk-overlay-container');
      if (!overlay) return false;
      const btns = Array.from(
        overlay.querySelectorAll(
          'flow-toggles button, .mat-button-toggle-button, mat-button-toggle button, [role="radio"], button',
        ),
      ) as HTMLElement[];
      return btns.some((b) => {
        const r = b.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        const lbl = (b.textContent || '').replace(/\s+/g, ' ').trim();
        return /^(Thấp|Trung bình|Cao|Low|Medium|High)$/i.test(lbl);
      });
    })
    .catch(() => false);

  const isThinkingActive = async (level: string): Promise<boolean> => {
    return page
      .evaluate((lvl) => {
        const overlay =
          document.querySelector('.cdk-overlay-container .settings-content-overlay') ||
          document.querySelector('.cdk-overlay-container');
        if (!overlay) return false;
        const re =
          lvl === 'low'
            ? /^(Thấp|Low)$/i
            : lvl === 'high'
              ? /^(Cao|High)$/i
              : /^(Trung bình|Medium)$/i;
        const btns = Array.from(
          overlay.querySelectorAll(
            'flow-toggles button, .mat-button-toggle-button, mat-button-toggle button, [role="radio"], button',
          ),
        ) as HTMLElement[];
        for (const b of btns) {
          const r = b.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          const lbl = (b.textContent || '').replace(/\s+/g, ' ').trim();
          if (!re.test(lbl)) continue;
          const host = b.closest('mat-button-toggle') || b;
          if (
            b.getAttribute('aria-pressed') === 'true' ||
            b.getAttribute('aria-checked') === 'true' ||
            host.classList.contains('mat-button-toggle-checked') ||
            b.classList.contains('selected') ||
            b.classList.contains('active')
          ) {
            return true;
          }
        }
        return false;
      }, level)
      .catch(() => false);
  };

  let thinkingConfirmed = !hasThinkingToggle
    ? true
    : await isThinkingActive(targetThinking);
  if (hasThinkingToggle && !thinkingConfirmed) {
    const thinkClick = await clickAngularMaterialButton(
      page,
      async (tok) =>
        page.evaluate(
          ({ level, t }) => {
            const overlay =
              document.querySelector('.cdk-overlay-container .settings-content-overlay') ||
              document.querySelector('.cdk-overlay-container');
            if (!overlay) return false;
            const re =
              level === 'low'
                ? /^(Thấp|Low)$/i
                : level === 'high'
                  ? /^(Cao|High)$/i
                  : /^(Trung bình|Medium)$/i;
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
                  el.classList.contains('google-material-icons') ||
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
            const btns = Array.from(
              overlay.querySelectorAll(
                'flow-toggles button, .mat-button-toggle-button, mat-button-toggle button, [role="radio"], button',
              ),
            ) as HTMLElement[];
            for (const b of btns) {
              const r = b.getBoundingClientRect();
              if (r.width <= 0 || r.height <= 0) continue;
              if (re.test(cleanLabel(b))) {
                const btn = (b.closest('button, [role="radio"]') as HTMLElement | null) || b;
                btn.setAttribute('data-agy-mdc-click', t);
                return true;
              }
            }
            return false;
          },
          { level: targetThinking, t: tok },
        ),
      {
        verifyCondition: () => isThinkingActive(targetThinking),
        verifyWaitMs: 350,
        fallbackVerifyWaitMs: 350,
      },
    );
    thinkingConfirmed =
      thinkClick.verified || (await isThinkingActive(targetThinking));
  }

  await page.waitForTimeout(100);
  await closeOverlayCleanly();

  // Post-verify after closing: confirm .base-prompt-box still open and .settings-summary cleared `crop_original`
  const afterTrigger = await readTriggerSummary();
  if (enforceRatio && !wantOriginal && afterTrigger.found && afterTrigger.hasCropOriginalIcon) {
    ratioConfirmed = false;
  }

  const allConfirmed =
    modelConfirmed &&
    ratioConfirmed &&
    resolutionConfirmed &&
    thinkingConfirmed &&
    (!enforceRatio || wantOriginal || !afterTrigger.hasCropOriginalIcon);
  if (options.sessionConfiguredCache && allConfirmed) {
    options.sessionConfiguredCache.configured = true;
    options.sessionConfiguredCache.model = effectiveModelLabel;
    options.sessionConfiguredCache.aspectRatio = targetRatio;
    options.sessionConfiguredCache.resolution = targetRes;
    options.sessionConfiguredCache.thinkingLevel = targetThinking;
  }

  const thinkingVi = formatThinkingLevelVi(targetThinking);
  const resLogPart = hasResolutionToggle
    ? `Độ phân giải=${targetRes}${resolutionConfirmed ? '' : ' (chưa xác nhận)'}`
    : 'Độ phân giải=Mặc định model';
  const thinkLogPart = hasThinkingToggle
    ? `Tư duy=${thinkingVi}${thinkingConfirmed ? '' : ' (chưa xác nhận)'}`
    : 'Tư duy=Mặc định model';
  const summaryStepLog =
    `Cài đặt Flow: Model=${effectiveModelLabel} | ` +
    `Khung=${ratioConfirmed ? ratioDisplayLabel : `${ratioPrevLabel} (chưa đổi)`} | ` +
    `${resLogPart} | ${thinkLogPart}`;

  return {
    ok: modelConfirmed && ratioConfirmed,
    usedFastCache: false,
    popoverOpened: true,
    modelChanged,
    modelConfirmed,
    modelLabel: effectiveModelLabel,
    ratioConfirmed,
    ratioSkippedOriginal: wantOriginal,
    ratioPrevLabel,
    ratioDisplayLabel,
    resolutionConfirmed,
    resolutionLabel: targetRes,
    thinkingConfirmed,
    thinkingLevel: targetThinking,
    summaryStepLog,
    warning: !ratioConfirmed
      ? `Chưa xác nhận chuyển khung ảnh từ "${ratioPrevLabel || 'Gốc'}" sang "${ratioDisplayLabel}".`
      : undefined,
  };
}
