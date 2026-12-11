import { Page } from 'playwright-core';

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
  }> => {
    return page
      .evaluate(() => {
        const selectors = [
          'flow-base-prompt-box button.settings-trigger-button',
          'flow-edit-image-prompt-box button.settings-trigger-button',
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
          const txt = (summaryEl.innerText || summaryEl.textContent || '').trim();
          return { found: true, summaryText: txt };
        }
        return { found: false, summaryText: '' };
      })
      .catch(() => ({ found: false, summaryText: '' }));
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

  // Fast-path cache check: only skip opening when cache matches AND summary visibly confirms settings
  const cache = options.sessionConfiguredCache;
  if (
    cache?.configured &&
    matchesTargetModel(cache.model, requestedModel) &&
    cache.aspectRatio === targetRatio &&
    cache.resolution === targetRes &&
    cache.thinkingLevel === targetThinking
  ) {
    const cleanSummary = normalizePopoverText(triggerInfo.summaryText);
    const summaryModelOk = matchesTargetModel(cleanSummary, requestedModel);
    const summaryHasOriginal = /(?:^|[\s(])(gốc|original)(?:[\s)]|$)/i.test(
      cleanSummary,
    );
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

  const clickSettingsTrigger = async (): Promise<boolean> => {
    const overlayVisible = await page
      .evaluate(() => {
        const ov = document.querySelector(
          '.cdk-overlay-container .settings-content-overlay',
        ) as HTMLElement | null;
        if (!ov) return false;
        const r = ov.getBoundingClientRect();
        return r.width > 50 && r.height > 50;
      })
      .catch(() => false);
    if (overlayVisible) return true;

    const clicked = await page
      .evaluate(() => {
        const selectors = [
          'flow-base-prompt-box button.settings-trigger-button',
          'flow-edit-image-prompt-box button.settings-trigger-button',
          'button[aria-label="Điều kiện kích hoạt cài đặt"]',
          'button[aria-label="Settings trigger"]',
        ];
        for (const sel of selectors) {
          const btn = document.querySelector(sel) as HTMLElement | null;
          if (!btn) continue;
          const r = btn.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          btn.click();
          return true;
        }
        return false;
      })
      .catch(() => false);

    if (!clicked) return false;

    for (let i = 0; i < 15; i++) {
      const opened = await page
        .evaluate(() => {
          const ov = document.querySelector(
            '.cdk-overlay-container .settings-content-overlay, .cdk-overlay-container [role="dialog"]',
          ) as HTMLElement | null;
          if (!ov) return false;
          const r = ov.getBoundingClientRect();
          return r.width > 50 && r.height > 50;
        })
        .catch(() => false);
      if (opened) return true;
      await page.waitForTimeout(100);
    }
    return false;
  };

  const closeOverlayCleanly = async (): Promise<void> => {
    for (let i = 0; i < 3; i++) {
      const stillOpen = await page
        .evaluate(() => {
          const nodes = Array.from(
            document.querySelectorAll(
              '.cdk-overlay-container .settings-content-overlay, .cdk-overlay-container .flow-model-picker-panel, .cdk-overlay-container .aspect-ratio-menu-panel, .cdk-overlay-container [role="menu"]',
            ),
          ) as HTMLElement[];
          return nodes.some((el) => {
            const st = window.getComputedStyle(el);
            const r = el.getBoundingClientRect();
            return (
              st.display !== 'none' &&
              st.visibility !== 'hidden' &&
              r.width > 0 &&
              r.height > 0
            );
          });
        })
        .catch(() => false);
      if (!stillOpen) return;
      await page.keyboard.press('Escape').catch(() => undefined);
      await page.waitForTimeout(140);
    }
    await page
      .evaluate(() => {
        const bd = document.querySelector(
          '.cdk-overlay-container .cdk-overlay-backdrop, .cdk-overlay-backdrop',
        ) as HTMLElement | null;
        if (bd) bd.click();
      })
      .catch(() => undefined);
    await page.waitForTimeout(120);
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

  // 1. Model Selection (`Nano Banana 3` default, fallback 2.1 -> Pro if unavailable)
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
          const txt = (b.innerText || b.textContent || '').trim();
          if (/Nano\s*Banana|Imagen/i.test(txt)) {
            return txt;
          }
        }
        return '';
      })
      .catch(() => '');
  };

  const initialModelTrig = await readCurrentModelTriggerText();
  if (initialModelTrig && matchesTargetModel(initialModelTrig, requestedModel)) {
    modelConfirmed = true;
    effectiveModelLabel =
      normalizePopoverText(initialModelTrig) || requestedModel;
  } else {
    const clickedModelTrig = await page
      .evaluate(() => {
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
          const txt = (b.innerText || b.textContent || '').trim();
          if (/Nano\s*Banana|Imagen/i.test(txt)) {
            b.click();
            return true;
          }
        }
        return false;
      })
      .catch(() => false);

    if (clickedModelTrig) {
      await page.waitForTimeout(180);
      const picked = await page
        .evaluate((priorityList: string[]) => {
          const norm = (s: string) =>
            String(s || '')
              .replace(/[^\p{L}\p{N}\s.:\-/]/gu, ' ')
              .replace(
                /\b(keyboard_arrow_down|arrow_drop_down|arrow_drop_up|expand_more|expand_less|check|crop|crop_original|aspect_ratio|photo_size_select_large|crop_landscape|crop_portrait|crop_square|tune|settings)\b/gi,
                ' ',
              )
              .replace(/\s+/g, ' ')
              .trim();

          const panel =
            document.querySelector(
              '.cdk-overlay-container .flow-model-picker-panel.mat-mdc-menu-panel',
            ) ||
            document.querySelector(
              '.cdk-overlay-container .flow-model-picker-panel',
            ) ||
            document.querySelector('.cdk-overlay-container [role="menu"]');
          if (!panel) return { picked: false, label: '' };

          const items = Array.from(
            panel.querySelectorAll(
              'flow-menu-item, .mat-mdc-menu-item, [role="menuitem"], [role="option"], button',
            ),
          ) as HTMLElement[];

          const matchModel = (actualRaw: string, target: string): boolean => {
            const a = norm(actualRaw).toLowerCase();
            const t = norm(target).toLowerCase();
            if (!a || !t) return false;
            if (/\bnano\s*banana\s*3\b/i.test(t)) {
              return /\bnano\s*banana\s*3\b/i.test(a);
            }
            if (/\bnano\s*banana\s*2\s*lite\b/i.test(t)) {
              return /\bnano\s*banana\s*2\s*lite\b/i.test(a);
            }
            if (/\bnano\s*banana\s*2\.1\b/i.test(t)) {
              return /\bnano\s*banana\s*2\.1\b/i.test(a);
            }
            if (/\bnano\s*banana\s*pro\b/i.test(t)) {
              return /\bnano\s*banana\s*pro\b/i.test(a);
            }
            return a.includes(t);
          };

          for (const candidateModel of priorityList) {
            for (const item of items) {
              const r = item.getBoundingClientRect();
              if (r.width <= 0 || r.height <= 0) continue;
              if (
                (item as HTMLButtonElement).disabled ||
                item.getAttribute('aria-disabled') === 'true'
              ) {
                continue;
              }
              const labelEl = item.querySelector('.label') as HTMLElement | null;
              const rawTxt =
                (labelEl?.innerText || labelEl?.textContent || '').trim() ||
                (item.innerText || item.textContent || '').trim();
              if (matchModel(rawTxt, candidateModel)) {
                item.click();
                return { picked: true, label: norm(rawTxt) };
              }
            }
          }
          return { picked: false, label: '' };
        }, modelPriority)
        .catch(() => ({ picked: false, label: '' }));

      if (picked.picked) {
        modelChanged = true;
        modelConfirmed = true;
        effectiveModelLabel = picked.label || requestedModel;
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

  // Ensure settings-content-overlay is open for ratio, resolution, and thinking level
  await clickSettingsTrigger();

  // 2. Aspect Ratio (`Gốc` -> `16:9 Màn hình rộng`)
  let ratioConfirmed = false;
  let ratioPrevLabel = '';

  const inspectRatioTrigger = async (): Promise<{
    found: boolean;
    text: string;
  }> => {
    return page
      .evaluate(() => {
        const overlay =
          document.querySelector('.cdk-overlay-container .settings-content-overlay') ||
          document.querySelector('.cdk-overlay-container');
        if (!overlay) return { found: false, text: '' };
        const btns = Array.from(
          overlay.querySelectorAll('button, [role="button"], [role="combobox"]'),
        ) as HTMLElement[];
        for (const b of btns) {
          const r = b.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          const txt = (b.innerText || b.textContent || '').trim();
          if (/Nano\s*Banana|Imagen/i.test(txt)) continue;
          if (/^(1K|2K|Thấp|Trung bình|Cao|Low|Medium|High)$/i.test(txt)) {
            continue;
          }
          const icons = Array.from(b.querySelectorAll('mat-icon'))
            .map((m) => (m.textContent || '').trim().toLowerCase())
            .join(' ');
          if (
            /\b(crop_original|crop_landscape|crop_portrait|crop_square|aspect_ratio|crop)\b/.test(
              icons,
            ) ||
            /(gốc|original|\d{1,2}:\d{1,2}|màn hình rộng|widescreen)/i.test(txt)
          ) {
            return { found: true, text: txt };
          }
        }
        return { found: false, text: '' };
      })
      .catch(() => ({ found: false, text: '' }));
  };

  if (!enforceRatio) {
    ratioConfirmed = true;
  } else {
    const ratioTrig = await inspectRatioTrigger();
    ratioPrevLabel = normalizePopoverText(ratioTrig.text) || 'Gốc';
    if (ratioTrig.found && matchesTargetAspectRatio(ratioTrig.text, targetRatio)) {
      ratioConfirmed = true;
    } else if (ratioTrig.found) {
      await page
        .evaluate(() => {
          const overlay =
            document.querySelector(
              '.cdk-overlay-container .settings-content-overlay',
            ) || document.querySelector('.cdk-overlay-container');
          if (!overlay) return;
          const btns = Array.from(
            overlay.querySelectorAll('button, [role="button"], [role="combobox"]'),
          ) as HTMLElement[];
          for (const b of btns) {
            const r = b.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) continue;
            const txt = (b.innerText || b.textContent || '').trim();
            if (/Nano\s*Banana|Imagen/i.test(txt)) continue;
            if (/^(1K|2K|Thấp|Trung bình|Cao|Low|Medium|High)$/i.test(txt)) {
              continue;
            }
            const icons = Array.from(b.querySelectorAll('mat-icon'))
              .map((m) => (m.textContent || '').trim().toLowerCase())
              .join(' ');
            if (
              /\b(crop_original|crop_landscape|crop_portrait|crop_square|aspect_ratio|crop)\b/.test(
                icons,
              ) ||
              /(gốc|original|\d{1,2}:\d{1,2}|màn hình rộng|widescreen)/i.test(
                txt,
              )
            ) {
              b.click();
              return;
            }
          }
        })
        .catch(() => undefined);

      await page.waitForTimeout(180);

      const ratioClicked = await page
        .evaluate((target) => {
          const norm = (s: string) =>
            String(s || '')
              .replace(/[^\p{L}\p{N}\s.:\-/]/gu, ' ')
              .replace(
                /\b(keyboard_arrow_down|arrow_drop_down|arrow_drop_up|expand_more|expand_less|check|crop|crop_original|aspect_ratio|photo_size_select_large|crop_landscape|crop_portrait|crop_square)\b/gi,
                ' ',
              )
              .replace(/\s+/g, ' ')
              .trim();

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
              /\b16:9\b|Màn hình rộng|Widescreen|Gốc|Original/i.test(
                el.textContent || '',
              ),
            );
          if (!panel) return false;

          const items = Array.from(
            panel.querySelectorAll(
              'flow-menu-item, .mat-mdc-menu-item, [role="menuitem"], [role="option"], button',
            ),
          ) as HTMLElement[];

          const wantOrig =
            !target ||
            target.toLowerCase() === 'gốc' ||
            target.toLowerCase() === 'original';

          for (const item of items) {
            const r = item.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) continue;
            const txt = norm(item.innerText || item.textContent || '');
            if (!txt) continue;
            if (wantOrig) {
              if (/^(gốc|original)$/i.test(txt)) {
                item.click();
                return true;
              }
              continue;
            }
            const toks = txt.match(/\d{1,2}:\d{1,2}/g) || [];
            if (toks.length === 1 && toks[0] === target) {
              item.click();
              return true;
            }
            if (
              target === '16:9' &&
              /16:9|màn hình rộng|widescreen/i.test(txt) &&
              toks.length <= 1
            ) {
              item.click();
              return true;
            }
          }
          return false;
        }, targetRatio)
        .catch(() => false);

      if (ratioClicked) {
        await page.waitForTimeout(160);
        await clickSettingsTrigger();
        const afterRatio = await inspectRatioTrigger();
        ratioConfirmed =
          afterRatio.found &&
          matchesTargetAspectRatio(afterRatio.text, targetRatio);
      }
    }
  }

  // 3. Native Resolution (`1K` | `2K`)
  await clickSettingsTrigger();
  const resolutionConfirmed = await page
    .evaluate((resTarget: string) => {
      const overlay =
        document.querySelector('.cdk-overlay-container .settings-content-overlay') ||
        document.querySelector('.cdk-overlay-container');
      if (!overlay) return false;

      const btns = Array.from(
        overlay.querySelectorAll(
          'flow-toggles button, .mat-button-toggle-button, mat-button-toggle button, [role="radio"], button',
        ),
      ) as HTMLElement[];
      const re = new RegExp(`^\\s*${resTarget}\\s*$`, 'i');
      const targetBtn = btns.find((b) => {
        const r = b.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        const txt = (b.innerText || b.textContent || '').replace(/\s+/g, ' ').trim();
        return re.test(txt);
      });
      if (!targetBtn) return false;

      const isActive = (el: HTMLElement): boolean => {
        const host = el.closest('mat-button-toggle') || el;
        return (
          el.getAttribute('aria-pressed') === 'true' ||
          el.getAttribute('aria-checked') === 'true' ||
          host.classList.contains('mat-button-toggle-checked') ||
          el.classList.contains('selected') ||
          el.classList.contains('active')
        );
      };

      if (!isActive(targetBtn)) {
        targetBtn.click();
      }
      return true;
    }, targetRes)
    .catch(() => false);

  await page.waitForTimeout(100);

  // 4. Thinking Level (`Thấp` | `Trung bình` | `Cao`)
  const thinkingConfirmed = await page
    .evaluate((level: string) => {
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

      const allBtns = Array.from(
        overlay.querySelectorAll(
          'flow-toggles button, .mat-button-toggle-button, mat-button-toggle button, [role="radio"], button',
        ),
      ) as HTMLElement[];

      const matchBtn = allBtns.find((b) => {
        const r = b.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        const txt = (b.innerText || b.textContent || '').replace(/\s+/g, ' ').trim();
        return re.test(txt);
      });
      if (!matchBtn) return false;

      const host = matchBtn.closest('mat-button-toggle') || matchBtn;
      const active =
        matchBtn.getAttribute('aria-pressed') === 'true' ||
        matchBtn.getAttribute('aria-checked') === 'true' ||
        host.classList.contains('mat-button-toggle-checked') ||
        matchBtn.classList.contains('selected') ||
        matchBtn.classList.contains('active');

      if (!active) {
        matchBtn.click();
      }
      return true;
    }, targetThinking)
    .catch(() => false);

  await page.waitForTimeout(100);
  await closeOverlayCleanly();

  const allConfirmed =
    modelConfirmed && ratioConfirmed && resolutionConfirmed && thinkingConfirmed;
  if (options.sessionConfiguredCache && allConfirmed) {
    options.sessionConfiguredCache.configured = true;
    options.sessionConfiguredCache.model = effectiveModelLabel;
    options.sessionConfiguredCache.aspectRatio = targetRatio;
    options.sessionConfiguredCache.resolution = targetRes;
    options.sessionConfiguredCache.thinkingLevel = targetThinking;
  }

  const thinkingVi = formatThinkingLevelVi(targetThinking);
  const summaryStepLog =
    `Cài đặt Nano Banana 3: Model=${effectiveModelLabel} | ` +
    `Khung=${ratioConfirmed ? ratioDisplayLabel : `${ratioPrevLabel} (chưa đổi)`} | ` +
    `Độ phân giải=${targetRes}${resolutionConfirmed ? '' : ' (không thấy toggle)'} | ` +
    `Tư duy=${thinkingVi}${thinkingConfirmed ? '' : ' (không thấy toggle)'}`;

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
