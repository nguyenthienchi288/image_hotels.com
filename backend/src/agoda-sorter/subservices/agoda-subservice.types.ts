import { Browser, CDPSession, Page } from 'playwright-core';
import {
  AgodaSectionKind,
  AgodaSorterLogEntry,
} from '../agoda-sorter.types';

export const AGODA_CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface RawDomAgodaCard {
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

export interface RawDomAgodaSection {
  sectionId: string;
  sectionTitle: string;
  baseName: string;
  kind: AgodaSectionKind;
  expectedCount: number | null;
  domSectionIndex: number;
  containerTop: number;
  cards: RawDomAgodaCard[];
}

export interface AgodaSessionHandle {
  browser: Browser | null;
  page: Page;
  cdpSession: CDPSession | null;
  cdpUrl?: string;
  agodaUrl?: string;
  targetTabId?: string;
}

export interface CapturedJsonRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  status?: number;
}

export interface AgodaHostCallbacks {
  addLog: (level: AgodaSorterLogEntry['level'], message: string) => void;
  interruptibleSleep: (ms: number) => Promise<void>;
  checkStop: () => void;
  isStopRequested: () => boolean;
  isOvernightEnabled?: () => boolean;
  getOvernightDragPauseMs?: () => number;
  isWarningModalDismissed?: () => boolean;
  markWarningModalDismissed?: () => void;
  emitState: () => void;
  withSafePage?: <T>(
    session: AgodaSessionHandle,
    label: string,
    fn: (page: Page) => Promise<T>,
  ) => Promise<T>;
  clearAnyDeviceMetricsOverride?: (
    session?: AgodaSessionHandle | null,
  ) => Promise<void>;
}

export interface ScannedDomCard {
  uniquePhotoKey: string;
  rawUrl: string;
  bestSrcsetUrl: string;
  boxTop: number;
  boxLeft: number;
}

export interface ScannedDomSection {
  sectionId: string;
  sectionTitle: string;
  baseName: string;
  kind: AgodaSectionKind;
  expectedCount?: number;
  domSectionIndex: number;
  containerTop: number;
  cards: ScannedDomCard[];
}

export interface BeddingHostCallbacks {
  addLog: (level: AgodaSorterLogEntry['level'], message: string) => void;
  interruptibleSleep: (ms: number) => Promise<void>;
  checkStop: () => void;
  isStopRequested: () => boolean;
  emitState: () => void;
  setStep?: (stepText: string) => void;
  setExpectedCountsClear?: () => void;
  setExpectedCount?: (sectionId: string, expectedCount: number) => void;
}
