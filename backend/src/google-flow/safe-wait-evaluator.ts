export interface PreSubmitSnapshot {
  url: string;
  mainImgSrc: string;
  historyPanelOpen: boolean;
  historyCardCount: number;
  historyLoadedImgCount: number;
  historyImgSrcs: string[];
  downloadBtnFound: boolean;
  downloadBtnDisabled: boolean;
  capturedAt: number;
  historyStepCount?: number;
  readOnlyImgSrc?: string;
}

export interface FlowGenerationProbe {
  url: string;
  inEditor: boolean;
  percentValue: number | null;
  percentText: string | null;
  hasAriaBusy: boolean;
  hasProgressbar: boolean;
  hasShimmerOrLoadingClass: boolean;
  mainImgPresent: boolean;
  mainImgComplete: boolean;
  mainImgWidth: number;
  mainImgHeight: number;
  mainImgSrc: string;
  historyPanelOpen: boolean;
  historyCardCount: number;
  historyLoadedImgCount: number;
  historyPlaceholderCardCount: number;
  historyImgSrcs: string[];
  downloadBtnFound: boolean;
  downloadBtnDisabled: boolean;
  inlineErrorText: string | null;
  promptInputEmpty: boolean;
  hasPendingTile?: boolean;
  hasErrorTile?: boolean;
  historyStepCount?: number;
  readOnlyImgSrc?: string;
  readOnlyImgWidth?: number;
  readOnlyImgHeight?: number;
  latestHistoryAspectRatio?: number | null;
  hasEditCanvas?: boolean;
  latestHistoryImgLoaded?: boolean;
}

export const PERCENT_EXACT_RE = /^\s*(\d{1,3})%\s*$/;

export const INLINE_GEN_ERROR_RE =
  /không thể tạo|đã xảy ra lỗi|something went wrong|couldn['’]?t generate|could not generate|unable to generate|generation failed|failed to generate|vi phạm chính sách|violates .* policy/i;

/**
 * Checks whether a generated image drifted into a vertical/portrait aspect
 * ratio when the caller explicitly requested horizontal 16:9 widescreen.
 */
export function isAspectRatioPortraitDrift(
  targetAspectRatio: string,
  width?: number,
  height?: number,
  cssAspectRatio?: number | null,
): boolean {
  if ((targetAspectRatio || '').trim() !== '16:9') return false;
  if (width && height && height > 0) {
    return width / height < 1.2;
  }
  if (typeof cssAspectRatio === 'number' && cssAspectRatio > 0) {
    return cssAspectRatio < 1.2;
  }
  return false;
}

/**
 * Verifies concrete evidence that a new AI image has rendered compared to the
 * pre-submit baseline, preventing false completion on the initial source `<img>`.
 */
export function hasNewRenderedImageProof(
  pre: PreSubmitSnapshot,
  probe: FlowGenerationProbe,
): boolean {
  if (probe.readOnlyImgSrc && probe.readOnlyImgSrc !== pre.readOnlyImgSrc) {
    return true;
  }
  if (
    typeof probe.historyStepCount === 'number' &&
    typeof pre.historyStepCount === 'number' &&
    probe.historyStepCount > pre.historyStepCount
  ) {
    return true;
  }
  if (probe.mainImgSrc && probe.mainImgSrc !== pre.mainImgSrc) {
    return true;
  }
  if (probe.url !== pre.url && /\/edit\//i.test(probe.url)) {
    return true;
  }
  if (
    probe.historyPanelOpen &&
    probe.historyLoadedImgCount > pre.historyLoadedImgCount
  ) {
    return true;
  }
  if (
    probe.historyImgSrcs.some(
      (src) => Boolean(src) && !pre.historyImgSrcs.includes(src),
    )
  ) {
    return true;
  }
  return false;
}

/**
 * Phase 1 (0s - 10s after clicking Send): detects whether Google Flow has started
 * rendering or already replaced the frame with a brand-new generated image.
 */
export function detectGenerationStarted(
  pre: PreSubmitSnapshot,
  probe: FlowGenerationProbe,
): { started: boolean; alreadyRenderedNew: boolean; signal: string } {
  if (probe.hasPendingTile) {
    return {
      started: true,
      alreadyRenderedNew: false,
      signal: 'pending_tile_active',
    };
  }
  if (probe.percentValue !== null) {
    return {
      started: true,
      alreadyRenderedNew: false,
      signal: `percent:${probe.percentValue}%`,
    };
  }
  if (
    probe.hasAriaBusy ||
    probe.hasProgressbar ||
    probe.hasShimmerOrLoadingClass
  ) {
    return {
      started: true,
      alreadyRenderedNew: false,
      signal: 'busy_or_shimmer',
    };
  }
  if (
    !probe.mainImgPresent ||
    !probe.mainImgComplete ||
    probe.mainImgWidth <= 250 ||
    probe.mainImgHeight <= 150
  ) {
    return {
      started: true,
      alreadyRenderedNew: false,
      signal: 'canvas_placeholder',
    };
  }
  if (probe.historyPanelOpen && probe.historyPlaceholderCardCount > 0) {
    return {
      started: true,
      alreadyRenderedNew: false,
      signal: 'history_placeholder',
    };
  }
  if (
    !pre.downloadBtnDisabled &&
    probe.downloadBtnFound &&
    probe.downloadBtnDisabled
  ) {
    return {
      started: true,
      alreadyRenderedNew: false,
      signal: 'download_disabled',
    };
  }
  if (
    hasNewRenderedImageProof(pre, probe) &&
    ((probe.mainImgPresent &&
      probe.mainImgComplete &&
      probe.mainImgWidth > 250 &&
      probe.mainImgHeight > 150) ||
      (probe.hasEditCanvas && probe.latestHistoryImgLoaded))
  ) {
    return {
      started: true,
      alreadyRenderedNew: true,
      signal: 'fast_complete',
    };
  }
  if (
    probe.historyPanelOpen &&
    probe.historyCardCount > pre.historyCardCount
  ) {
    return {
      started: true,
      alreadyRenderedNew: false,
      signal: 'history_new_card',
    };
  }
  return {
    started: false,
    alreadyRenderedNew: false,
    signal: 'none',
  };
}

/**
 * Phase 2 completion gate: all loading indicators must vanish AND the new
 * generated result must be visibly loaded on canvas, history panel, and toolbar.
 */
export function evaluateGenerationComplete(
  pre: PreSubmitSnapshot,
  probe: FlowGenerationProbe,
  _sawLoadingSignal: boolean,
): { complete: boolean; reason: string } {
  if (probe.hasErrorTile) {
    return { complete: false, reason: 'error_tile_detected' };
  }
  if (probe.hasPendingTile) {
    return { complete: false, reason: 'pending_tile_active' };
  }
  if (probe.percentValue !== null) {
    return { complete: false, reason: `percent_active:${probe.percentValue}%` };
  }
  if (
    probe.hasAriaBusy ||
    probe.hasProgressbar ||
    probe.hasShimmerOrLoadingClass
  ) {
    return { complete: false, reason: 'loading_indicator_active' };
  }
  const mainImgReady =
    probe.mainImgPresent &&
    probe.mainImgComplete &&
    probe.mainImgWidth > 250 &&
    probe.mainImgHeight > 150;
  const canvasAndHistoryReady = Boolean(
    probe.hasEditCanvas && probe.latestHistoryImgLoaded,
  );
  if (!mainImgReady && !canvasAndHistoryReady) {
    return { complete: false, reason: 'main_image_not_ready' };
  }
  if (
    probe.readOnlyImgSrc &&
    /=s0\b|\/asb\//i.test(probe.readOnlyImgSrc) &&
    (probe.readOnlyImgWidth ?? probe.mainImgWidth) < 1200
  ) {
    return { complete: false, reason: 'read_only_image_width_below_1200' };
  }
  if (!hasNewRenderedImageProof(pre, probe)) {
    return { complete: false, reason: 'no_new_rendered_image_proof' };
  }
  if (
    probe.historyPanelOpen &&
    (probe.historyPlaceholderCardCount > 0 || probe.historyLoadedImgCount <= 0)
  ) {
    return { complete: false, reason: 'history_card_still_loading' };
  }
  if (probe.downloadBtnFound && probe.downloadBtnDisabled) {
    return { complete: false, reason: 'download_button_disabled' };
  }
  return { complete: true, reason: 'ok' };
}

export function formatSafeWaitStepText(params: {
  currentIndex: number;
  totalLabel: string;
  percentValue: number | null;
  elapsedSec: number;
}): string {
  const { currentIndex, totalLabel, percentValue, elapsedSec } = params;
  if (percentValue !== null) {
    return `Đang đợi Google Flow tạo ảnh ${currentIndex}/${totalLabel}: ${percentValue}% (Đã chờ ${elapsedSec}s)...`;
  }
  return `Đang đợi Google Flow tạo ảnh ${currentIndex}/${totalLabel}: đang kết xuất hình ảnh (Đã chờ ${elapsedSec}s)...`;
}

export function shouldEmitSafeWaitLog(params: {
  percentValue: number | null;
  lastLoggedPercent: number | null;
  nowMs: number;
  lastLogTimeMs: number;
}): boolean {
  const { percentValue, lastLoggedPercent, nowMs, lastLogTimeMs } = params;
  if (
    percentValue !== null &&
    (lastLoggedPercent === null || percentValue > lastLoggedPercent)
  ) {
    return true;
  }
  return nowMs - lastLogTimeMs >= 5000;
}
