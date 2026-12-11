import { Page } from 'playwright-core';

export interface FlowTaskController {
  paused: boolean;
  stopped: boolean;
  resumeResolver: (() => void) | null;
}

export interface GridMediaCandidate {
  x: number;
  y: number;
  clickX: number;
  clickY: number;
  width: number;
  height: number;
  label: string;
}

export interface FilmstripThumb {
  src: string;
  label?: string;
  isBusy?: boolean;
  hasLoadedImg?: boolean;
  inViewport?: boolean;
  domIndex?: number;
  centerX: number;
  centerY: number;
  left: number;
  area: number;
  hasActiveAttr: boolean;
}

export interface FilmstripScanResult {
  thumbs: FilmstripThumb[];
  container: {
    centerX: number;
    centerY: number;
    left?: number;
    right?: number;
    width?: number;
    scrollLeft: number;
    scrollWidth: number;
    clientWidth: number;
  } | null;
}

export interface EditorImageInfo {
  imageName: string;
  isAiGenerated: boolean;
  isLoading: boolean;
  hasShareButton: boolean;
  rightSidebarThumbs: number;
  aiStepsCount?: number;
  totalHistorySteps?: number;
  readOnlyImgSrc?: string;
  hasAiExpandablePrompt?: boolean;
  latestAiAspectRatio?: number | null;
  latestAiWidth?: number;
  latestAiHeight?: number;
}

export interface ProjectGridMediaItem {
  mediaId: string;
  editUrl: string;
  fileName: string;
  index: number;
  clickX: number;
  clickY: number;
}

export interface FlowHostCallbacks {
  addLog: (
    task: 'system' | 'task1' | 'task2',
    level: 'info' | 'warn' | 'error' | 'success',
    message: string,
  ) => void;
  checkPauseOrStop: (ctrl: FlowTaskController) => Promise<void>;
  interruptibleSleep: (ctrl: FlowTaskController, ms: number) => Promise<void>;
  setTask1Step?: (stepText: string) => void;
  setTask2Step?: (stepText: string) => void;
  getTask2Ctrl?: () => FlowTaskController;
  checkInEditor?: (page: Page) => Promise<boolean>;
}
