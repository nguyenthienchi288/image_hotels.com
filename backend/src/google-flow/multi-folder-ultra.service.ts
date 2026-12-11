import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { Browser, Page } from 'playwright-core';
import sharp from 'sharp';
import { ActivityLogService } from '../activity-log/activity-log.service';
import { AiHubService } from '../ai-hub/ai-hub.service';
import { Chrome9222ManagerService } from '../common/chrome-9222-manager.service';
import { resolveWorkspaceOutputDir } from '../common/workspace-paths.util';
import { FolderOpsService } from '../folder-ops/folder-ops.service';
import { InPlaceBackupService } from '../folder-ops/inplace-backup.service';
import { KeepAwakeJigglerService } from '../overnight-mode/keep-awake-jiggler.service';
import { OvernightModeService } from '../overnight-mode/overnight-mode.service';
import {
  SCENE_CATEGORIES,
  SCENE_CATEGORY_MAP,
  SceneCategoryKey,
} from '../image-tools/scene-classifier.types';
import { GoogleFlowGateway } from './google-flow.gateway';
import { GoogleFlowService } from './google-flow.service';
import { FlowTask1Config } from './google-flow.types';
import {
  ActiveFlowUrlResponse,
  DEFAULT_MULTI_STATION_CONFIG,
  MultiStationConfig,
  MultiStationFolderProgress,
  MultiStationFolderRunItem,
  MultiStationLogEntry,
  MultiStationScanResponse,
  MultiStationScannedFolder,
  MultiStationState,
  SavedFolderLinkEntry,
  StartMultiStationRequest,
} from './multi-folder-ultra.types';
import {
  BananaSlot,
  StudioAspectRatio,
  StudioLightingPreset,
  StudioOutputResolution,
  StudioSaveMode,
} from './nano-banana-api.types';
import {
  PRO_CORE_CATEGORIES,
  PROMPT_PRESET_VERSION,
  applyLightingPresetToPrompt,
  applyMinimalistDeclutterToPrompt,
  detectCategoryFromFolderPath,
  syncPromptAspectRatio,
} from './nano-banana-prompts';
import { PromptLibraryService } from './prompt-library.service';

const SUPPORTED_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const LINKS_FILENAME = '.flow-ultra-links.json';
const MANIFEST_FILENAME = '.flow-ultra-manifest.json';

interface UltraFolderManifestEntry {
  task1Done?: boolean;
  task1At?: number;
  task2Done?: boolean;
  task2At?: number;
  task2Files?: number;
  aspectRatio?: StudioAspectRatio;
  outputResolution?: StudioOutputResolution;
}

@Injectable()
export class MultiFolderUltraService {
  private readonly logger = new Logger(MultiFolderUltraService.name);
  private get downloadsRoot(): string {
    return resolveWorkspaceOutputDir(false);
  }

  private stopRequested = false;
  private state: MultiStationState = this.createIdleState();

  constructor(
    private readonly googleFlowService: GoogleFlowService,
    private readonly gateway: GoogleFlowGateway,
    private readonly promptLibrary: PromptLibraryService,
    private readonly chrome9222: Chrome9222ManagerService,
    @Optional() private readonly activityLog?: ActivityLogService,
    @Optional() private readonly aiHub?: AiHubService,
    @Optional() private readonly overnightMode?: OvernightModeService,
    @Optional() private readonly keepAwake?: KeepAwakeJigglerService,
    @Optional() private readonly folderOps?: FolderOpsService,
    @Optional() private readonly backupService?: InPlaceBackupService,
  ) {
    this.gateway.registerMultiStationStateProvider(() => this.getState());
  }

  /**
   * Smart AI room-category detection for folders whose name matches `'other'` when
   * `step3_flow_smart_match` is enabled. Always fails closed to `'other'`.
   */
  private async inferUnlabeledFolderCategoryWithAi(
    imagePaths: string[],
  ): Promise<SceneCategoryKey> {
    if (
      imagePaths.length === 0 ||
      !this.aiHub?.isWorkflowEnabled('step3_flow_smart_match')
    ) {
      return 'other';
    }
    try {
      const validKeys = new Set<SceneCategoryKey>(
        SCENE_CATEGORIES.map((c) => c.key),
      );
      const samples = imagePaths.slice(0, 2);
      const parts: unknown[] = [
        {
          text:
            `Classify this hotel photo folder into ONE key from: ${Array.from(validKeys).join(', ')}. ` +
            `Reply ONLY JSON: {"category":"bedroom"}`,
        },
      ];
      for (const filePath of samples) {
        const rawBuf = await fs.promises.readFile(filePath);
        const buf = await sharp(rawBuf, { failOn: 'none' })
          .rotate()
          .resize(320, 320, { fit: 'inside', withoutEnlargement: true })
          .jpeg({ quality: 68 })
          .toBuffer();
        parts.push({
          inlineData: { mimeType: 'image/jpeg', data: buf.toString('base64') },
        });
      }
      const res = await this.aiHub.generateJsonForWorkflow(
        'step3_flow_smart_match',
        parts,
        {
          profile: 'vision_bulk',
          timeoutMs: 14_000,
          temperature: 0,
          maxOutputTokens: 80,
          disableThinking: true,
        },
      );
      const cat = String(
        (res.json as { category?: string } | null)?.category || '',
      ).trim() as SceneCategoryKey;
      if (validKeys.has(cat)) return cat;
    } catch {
      // fall back silently
    }
    return 'other';
  }

  private createIdleState(): MultiStationState {
    return {
      jobId: '',
      status: 'idle',
      runMode: 'full_auto',
      saveMode: 'in_place_backup',
      rootDirPath: '',
      outputRootDir: '',
      config: { ...DEFAULT_MULTI_STATION_CONFIG },
      totalFolders: 0,
      completedFolders: 0,
      failedFolders: 0,
      skippedFolders: 0,
      totalTask1Processed: 0,
      totalTask2Downloaded: 0,
      currentFolder: '',
      step: 'Sẵn sàng điều phối đa thư mục trên Google Flow ULTRA (Port 9222).',
      folders: [],
      logs: [],
      startedAt: 0,
    };
  }

  getState(): MultiStationState {
    return {
      ...this.state,
      config: { ...this.state.config },
      folders: this.state.folders.map((f) => ({ ...f })),
      logs: [...this.state.logs],
    };
  }

  private emitState(): void {
    this.gateway.emitMultiStationState(this.getState());
  }

  private addLog(
    level: MultiStationLogEntry['level'],
    message: string,
  ): void {
    const entry: MultiStationLogEntry = {
      timestamp: new Date().toLocaleTimeString('vi-VN', { hour12: false }),
      level,
      message,
    };
    this.state.logs = [entry, ...this.state.logs].slice(0, 200);
    this.gateway.emitMultiStationLog(entry);
  }

  private normalizeCdpUrl(raw?: string): string {
    return this.chrome9222.resolveEffectiveCdpUrl(raw);
  }

  private isFlowUrl(url: string): boolean {
    const lower = (url || '').toLowerCase();
    return (
      lower.includes('flow.google.com') ||
      lower.includes('labs.google/fx/tools/flow')
    );
  }

  private resolveDirectoryPath(rawPath: string): string {
    const trimmed = (rawPath || '').trim();
    if (!trimmed) {
      throw new BadRequestException('Vui lòng nhập đường dẫn thư mục gốc.');
    }
    let resolved: string;
    if (path.isAbsolute(trimmed)) {
      resolved = path.resolve(trimmed);
    } else {
      const inDownloads = path.resolve(this.downloadsRoot, trimmed);
      resolved = fs.existsSync(inDownloads)
        ? inDownloads
        : path.resolve(trimmed);
    }
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new BadRequestException(`Không tìm thấy thư mục: ${resolved}`);
    }
    return resolved;
  }

  private mergeConfig(partial?: Partial<MultiStationConfig>): MultiStationConfig {
    const c = partial ?? {};
    const isOvernight = Boolean(this.overnightMode?.isOvernightEnabled());
    const deepProfile = this.overnightMode?.getDeepProfile();
    return {
      aspectRatio: c.aspectRatio || DEFAULT_MULTI_STATION_CONFIG.aspectRatio,
      syncAspectRatioToPrompt:
        c.syncAspectRatioToPrompt ??
        DEFAULT_MULTI_STATION_CONFIG.syncAspectRatioToPrompt,
      minimalistDeclutter:
        c.minimalistDeclutter ??
        DEFAULT_MULTI_STATION_CONFIG.minimalistDeclutter,
      outputResolution:
        c.outputResolution || DEFAULT_MULTI_STATION_CONFIG.outputResolution,
      nativeResolution:
        c.nativeResolution === '1K' || c.nativeResolution === '2K'
          ? c.nativeResolution
          : DEFAULT_MULTI_STATION_CONFIG.nativeResolution,
      thinkingLevel:
        c.thinkingLevel === 'low' ||
        c.thinkingLevel === 'medium' ||
        c.thinkingLevel === 'high'
          ? c.thinkingLevel
          : DEFAULT_MULTI_STATION_CONFIG.thinkingLevel,
      mergedOneStepDownload:
        c.mergedOneStepDownload ??
        DEFAULT_MULTI_STATION_CONFIG.mergedOneStepDownload,
      globalLightingPreset:
        c.globalLightingPreset ||
        DEFAULT_MULTI_STATION_CONFIG.globalLightingPreset,
      timeOfDayMode:
        c.timeOfDayMode === 'morning_sun' ||
        c.timeOfDayMode === 'twilight_dusk' ||
        c.timeOfDayMode === 'blue_hour_night' ||
        c.timeOfDayMode === 'per_folder'
          ? c.timeOfDayMode
          : DEFAULT_MULTI_STATION_CONFIG.timeOfDayMode,
      keepBathroomWarm3200k:
        c.keepBathroomWarm3200k ??
        DEFAULT_MULTI_STATION_CONFIG.keepBathroomWarm3200k,
      routingMode: c.routingMode || DEFAULT_MULTI_STATION_CONFIG.routingMode,
      fallbackPolicy:
        c.fallbackPolicy || DEFAULT_MULTI_STATION_CONFIG.fallbackPolicy,
      task2DownloadMode:
        c.task2DownloadMode || DEFAULT_MULTI_STATION_CONFIG.task2DownloadMode,
      delayMs: Math.max(
        isOvernight ? 1500 : 500,
        Number(c.delayMs ?? DEFAULT_MULTI_STATION_CONFIG.delayMs),
      ),
      waitAfterTask1Sec: Math.max(
        5,
        Number(
          c.waitAfterTask1Sec ?? DEFAULT_MULTI_STATION_CONFIG.waitAfterTask1Sec,
        ),
      ),
      jpegQuality: Math.min(
        100,
        Math.max(
          80,
          Number(c.jpegQuality ?? DEFAULT_MULTI_STATION_CONFIG.jpegQuality),
        ),
      ),
      safeWaitMode: isOvernight
        ? true
        : (c.safeWaitMode ?? DEFAULT_MULTI_STATION_CONFIG.safeWaitMode),
      maxWaitTimeoutSec: Math.min(
        600,
        Math.max(
          isOvernight ? deepProfile?.flowMaxWaitSec || 420 : 30,
          Math.round(
            Number(
              c.maxWaitTimeoutSec ??
                (isOvernight
                  ? deepProfile?.flowMaxWaitSec || 420
                  : DEFAULT_MULTI_STATION_CONFIG.maxWaitTimeoutSec),
            ),
          ),
        ),
      ),
      retryOnGenError: isOvernight
        ? true
        : (c.retryOnGenError ?? DEFAULT_MULTI_STATION_CONFIG.retryOnGenError),
    };
  }

  private async connectToFlowPage(
    cdpUrl?: string,
    targetTabId?: string,
  ): Promise<{ browser: Browser; page: Page }> {
    const cleanUrl = this.normalizeCdpUrl(cdpUrl);
    const healthyStatus = await this.chrome9222.ensureHealthyBrowser(
      'https://flow.google.com',
      {
        cdpUrl: cleanUrl,
        preferredUrlMatcher: (u) => this.isFlowUrl(u),
      },
    );
    const conn = await this.chrome9222.connectCdpBrowser({
      cdpUrl: healthyStatus.cdpUrl,
      autoHeal: false,
      timeoutMs: 30000,
    });
    const browser = conn.browser;

    try {
      const pages = browser.contexts().flatMap((ctx) => ctx.pages());
      let chosenPage: Page | undefined;

      if (targetTabId) {
        for (const p of pages) {
          if (!this.isFlowUrl(p.url())) continue;
          try {
            const cdp = await p.context().newCDPSession(p);
            const info = (await (cdp as any).send('Target.getTargetInfo')) as {
              targetInfo?: { targetId?: string };
            };
            await cdp.detach().catch(() => undefined);
            if (info?.targetInfo?.targetId === targetTabId) {
              chosenPage = p;
              break;
            }
          } catch {
            // Bỏ qua nếu không lấy được targetId
          }
        }
      }

      if (!chosenPage) {
        chosenPage = pages.find((p) => this.isFlowUrl(p.url()));
      }

      if (!chosenPage) {
        throw new BadRequestException(
          `Không tìm thấy tab Google Flow đang mở trên Chrome cổng ${healthyStatus.port}.`,
        );
      }
      return { browser, page: chosenPage };
    } catch (err) {
      await conn.disconnect();
      throw err;
    }
  }

  /**
   * Reads the currently open Flow tab URL on Chrome working port for 1-click capture.
   */
  async getActiveUrl(
    cdpUrl?: string,
    targetTabId?: string,
  ): Promise<ActiveFlowUrlResponse> {
    const v = await this.chrome9222.getStatus(cdpUrl);
    if (!v.alive || !v.connected || !v.visible || v.isHeadless || !v.hwnd) {
      return {
        connected: false,
        url: '',
        title:
          v.errorDetail ||
          v.message ||
          'Chrome làm việc chưa sẵn sàng hoặc đang chạy ẩn.',
        isCollection: false,
        isEdit: false,
      };
    }

    let browser: Browser | null = null;
    try {
      const conn = await this.connectToFlowPage(cdpUrl, targetTabId);
      browser = conn.browser;
      const url = conn.page.url();
      const title = await conn.page.title().catch(() => 'Google Flow');
      return {
        connected: true,
        url,
        title,
        isCollection: /\/(collection|project)\//i.test(url),
        isEdit: /\/edit\//i.test(url),
      };
    } finally {
      if (browser) await browser.close().catch(() => undefined);
    }
  }

  async openUrl(
    cdpUrl: string,
    targetTabId: string | undefined,
    url: string,
  ): Promise<{ opened: boolean }> {
    return this.googleFlowService.openEditUrlInWorkingChrome({
      cdpUrl,
      targetTabId,
      editUrl: url,
    });
  }

  private readJsonFile<T>(filePath: string, fallback: T): T {
    try {
      if (!fs.existsSync(filePath)) return fallback;
      return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as T;
    } catch {
      return fallback;
    }
  }

  async saveLinks(
    rootDirPath: string,
    links: Record<string, SavedFolderLinkEntry>,
  ): Promise<{ saved: boolean; path: string }> {
    const resolvedRoot = this.resolveDirectoryPath(rootDirPath);
    const linksPath = path.join(resolvedRoot, LINKS_FILENAME);
    const existing = this.readJsonFile<Record<string, SavedFolderLinkEntry>>(
      linksPath,
      {},
    );
    const merged: Record<string, SavedFolderLinkEntry> = { ...existing };
    for (const [k, v] of Object.entries(links || {})) {
      merged[k] = {
        ...existing[k],
        ...v,
        flowUrl: typeof v.flowUrl === 'string' ? v.flowUrl.trim() : existing[k]?.flowUrl,
        promptVersion: v.promptVersion || PROMPT_PRESET_VERSION,
      };
    }
    await fs.promises.writeFile(
      linksPath,
      JSON.stringify(merged, null, 2),
      'utf-8',
    );
    return { saved: true, path: linksPath };
  }

  private async collectFolderImages(
    rootDir: string,
  ): Promise<Map<string, Array<{ filePath: string; relPath: string }>>> {
    const groups = new Map<
      string,
      Array<{ filePath: string; relPath: string }>
    >();

    const walk = async (dir: string) => {
      const entries = await fs.promises.readdir(dir, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name === '_raw_backup') {
          continue;
        }
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full);
        } else if (
          entry.isFile() &&
          SUPPORTED_IMAGE_EXTS.has(path.extname(entry.name).toLowerCase())
        ) {
          const relPath = path.relative(rootDir, full).split(path.sep).join('/');
          const folderRel =
            path.dirname(relPath) === '.'
              ? '.'
              : path.dirname(relPath).split(path.sep).join('/');
          const list = groups.get(folderRel) ?? [];
          list.push({ filePath: full, relPath });
          groups.set(folderRel, list);
        }
      }
    };

    await walk(rootDir);
    return groups;
  }

  /**
   * Inspects the left `Thư viện` sidebar on Chrome 9222 (expanding `02_Rooms`
   * if needed) to detect matching library names and extract `href` links when available.
   */
  private async probeFlowSidebarLibrary(
    cdpUrl?: string,
    targetTabId?: string,
  ): Promise<{
    scanned: boolean;
    entries: Array<{ label: string; href?: string }>;
  }> {
    let browser: Browser | null = null;
    try {
      const conn = await this.connectToFlowPage(cdpUrl, targetTabId);
      browser = conn.browser;
      const page = conn.page;

      // Mở rộng nhóm 02_Rooms bên cột trái nếu đang đóng
      await page
        .evaluate(() => {
          const els = Array.from(
            document.querySelectorAll('button, a, [role="treeitem"], [role="button"], li, span'),
          );
          for (const el of els) {
            const txt = (el.textContent || '').trim();
            if (/^02_Rooms$/i.test(txt)) {
              const parent = el.closest('[aria-expanded="false"]') as HTMLElement | null;
              if (parent) {
                parent.click();
              } else if (el.getAttribute('aria-expanded') === 'false') {
                (el as HTMLElement).click();
              }
            }
          }
        })
        .catch(() => undefined);
      await new Promise((r) => setTimeout(r, 350));

      const entries = await page
        .evaluate(() => {
          const found: Array<{ label: string; href?: string }> = [];
          const seen = new Set<string>();
          const items = Array.from(
            document.querySelectorAll('nav a, aside a, [role="treeitem"], [role="navigation"] button, [role="navigation"] a'),
          );
          for (const node of items) {
            const rect = (node as HTMLElement).getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) continue;
            const raw = (node.textContent || '').trim().replace(/\s+/g, ' ');
            if (!raw || raw.length > 90) continue;
            const aEl = node.tagName === 'A' ? (node as HTMLAnchorElement) : node.closest('a');
            const href = aEl?.href && /flow\.google\.com|labs\.google/i.test(aEl.href)
              ? aEl.href
              : undefined;
            const key = `${raw}::${href || ''}`;
            if (!seen.has(key)) {
              seen.add(key);
              found.push({ label: raw, href });
            }
          }
          return found;
        })
        .catch(() => []);

      return { scanned: true, entries };
    } catch {
      return { scanned: false, entries: [] };
    } finally {
      if (browser) await browser.close().catch(() => undefined);
    }
  }

  private matchSidebarEntry(
    folderDisplay: string,
    entries: Array<{ label: string; href?: string }>,
  ): { label: string; href?: string } | undefined {
    const cleanTarget = (folderDisplay.split('/').pop() || folderDisplay)
      .toLowerCase()
      .replace(/\.\.\.+$/, '')
      .trim();
    if (!cleanTarget) return undefined;

    for (const e of entries) {
      const lbl = e.label
        .toLowerCase()
        .replace(/^\d+/, '')
        .replace(/\.\.\.+$/, '')
        .trim();
      if (!lbl) continue;
      if (lbl === cleanTarget || lbl.includes(cleanTarget) || cleanTarget.startsWith(lbl)) {
        return e;
      }
    }
    return undefined;
  }

  async scanFoldersAndMatchLibrary(params: {
    rootDirPath: string;
    cdpUrl?: string;
    targetTabId?: string;
    aspectRatio?: StudioAspectRatio;
    outputResolution?: StudioOutputResolution;
    saveMode?: StudioSaveMode;
  }): Promise<MultiStationScanResponse> {
    const resolvedRoot = this.resolveDirectoryPath(params.rootDirPath);
    const ratio = params.aspectRatio || '16:9';
    const saveMode = params.saveMode || 'in_place_backup';
    const resTarget = params.outputResolution || '2K';

    const groups = await this.collectFolderImages(resolvedRoot);
    const linksFile = this.readJsonFile<Record<string, SavedFolderLinkEntry>>(
      path.join(resolvedRoot, LINKS_FILENAME),
      {},
    );
    const manifestRoot =
      saveMode === 'parallel_2k_flow' ? `${resolvedRoot}_2K_Flow` : resolvedRoot;
    const manifest = this.readJsonFile<Record<string, UltraFolderManifestEntry>>(
      path.join(manifestRoot, MANIFEST_FILENAME),
      {},
    );

    const sidebar = await this.probeFlowSidebarLibrary(
      params.cdpUrl,
      params.targetTabId,
    );

    const folders: MultiStationScannedFolder[] = [];
    let totalImages = 0;

    for (const [folderRel, imgs] of groups.entries()) {
      const displayName =
        folderRel === '.' ? path.basename(resolvedRoot) : folderRel;
      let category = detectCategoryFromFolderPath(displayName);
      if (category === 'other') {
        category = await this.inferUnlabeledFolderCategoryWithAi(
          imgs.map((x) => x.filePath),
        );
      }
      const effectivePrompt = this.promptLibrary.getEffectivePromptByCategory(category);
      const recommendedSlot: BananaSlot = PRO_CORE_CATEGORIES.has(category)
        ? 'banana_3'
        : 'banana_2_1';
      const savedEntry = linksFile[folderRel] || {};
      const mEntry = manifest[folderRel] || {};
      const matched = sidebar.scanned
        ? this.matchSidebarEntry(displayName, sidebar.entries)
        : undefined;

      const hasMinimalistCustomPrompt =
        savedEntry.promptVersion === PROMPT_PRESET_VERSION &&
        Boolean(savedEntry.customPrompt?.trim());

      totalImages += imgs.length;
      folders.push({
        relativePath: folderRel,
        displayName,
        category,
        categoryLabelVi: SCENE_CATEGORY_MAP[category].labelVi,
        imageCount: imgs.length,
        recommendedSlot,
        defaultPrompt: syncPromptAspectRatio(effectivePrompt, ratio),
        savedFlowUrl: savedEntry.flowUrl || matched?.href || '',
        libraryMatched: Boolean(matched),
        libraryMatchedName: matched?.label,
        task1Completed:
          Boolean(mEntry.task1Done) && mEntry.aspectRatio === ratio,
        task2CompletedCount:
          mEntry.task2Done && mEntry.outputResolution === resTarget
            ? mEntry.task2Files || imgs.length
            : 0,
        savedModelOverride: savedEntry.modelOverride,
        savedAspectRatioOverride: savedEntry.aspectRatioOverride,
        savedLightingOverride: savedEntry.lightingPresetOverride,
        savedCustomPrompt: hasMinimalistCustomPrompt
          ? savedEntry.customPrompt
          : undefined,
      });
    }

    folders.sort((a, b) => a.relativePath.localeCompare(b.relativePath));

    return {
      rootDirPath: resolvedRoot,
      rootFolderName: path.basename(resolvedRoot),
      totalImages,
      cdpLibraryScanned: sidebar.scanned,
      folders,
    };
  }

  /**
   * Delegates to GoogleFlowService's 2-level nested Popover automation:
   * opens Settings Popover -> verifies/selects Model (if drifted) -> opens
   * Ratio dropdown ("Gốc") and selects target aspect ratio (`16:9` default) -> closes cleanly.
   */
  async ensureFlowModelAndAspectRatio(
    page: Page,
    targetModel: string,
    targetAspectRatio: string,
    targetResolution: '1K' | '2K' = '2K',
    thinkingLevel: 'low' | 'medium' | 'high' = 'medium',
  ): Promise<void> {
    if (!/\/edit\//i.test(page.url())) return;
    const res = await this.googleFlowService.configureEditorModelAndAspectRatio(
      page,
      {
        targetModel,
        targetAspectRatio,
        targetResolution,
        thinkingLevel,
        isFirstImage: true,
        enforceAspectRatio: true,
      },
    );
    if (res.summaryStepLog) {
      this.addLog(
        res.ratioConfirmed ? 'info' : 'warn',
        `[Chuẩn bị khung] ${res.summaryStepLog}`,
      );
    }
    if (res.warning) {
      this.addLog('warn', res.warning);
    }
  }

  private async enterFirstImageInCollection(page: Page): Promise<boolean> {
    if (/\/edit\//i.test(page.url())) return true;
    for (let attempt = 0; attempt < 6; attempt++) {
      const clicked = await page
        .evaluate(() => {
          const candidates = Array.from(
            document.querySelectorAll(
              'flow-tile-container, flow-image-tile, img[data-media-id], a[href*="/edit/"], img, [role="gridcell"]',
            ),
          );
          for (const el of candidates) {
            const h = el as HTMLElement;
            const r = h.getBoundingClientRect();
            if (r.width < 60 || r.height < 60) continue;
            if (h.closest('nav, aside, header, flow-editor-header, flow-navigation-header')) continue;
            const link = h.closest('a[href*="/edit/"]') as HTMLElement | null;
            if (link) {
              link.click();
              return true;
            }
            if (
              h.tagName === 'FLOW-TILE-CONTAINER' ||
              h.tagName === 'FLOW-IMAGE-TILE' ||
              h.tagName === 'IMG'
            ) {
              h.click();
              return true;
            }
          }
          return false;
        })
        .catch(() => false);
      if (clicked) {
        await new Promise((r) => setTimeout(r, 1500));
        if (/\/edit\//i.test(page.url())) return true;
      }
      await new Promise((r) => setTimeout(r, 600));
    }
    return /\/edit\//i.test(page.url());
  }

  /**
   * 2-tier navigation: uses direct `flowUrl` first (100% accurate), falling back
   * to clicking the matching folder in the left `Thư viện` sidebar if empty.
   */
  private async navigateToFolderInFlow(params: {
    cdpUrl: string;
    targetTabId?: string;
    folder: MultiStationFolderRunItem;
    targetModel: string;
    targetAspectRatio: string;
    targetResolution?: '1K' | '2K';
    thinkingLevel?: 'low' | 'medium' | 'high';
  }): Promise<void> {
    let browser: Browser | null = null;
    try {
      const conn = await this.connectToFlowPage(
        params.cdpUrl,
        params.targetTabId,
      );
      browser = conn.browser;
      const page = conn.page;
      await page.bringToFront().catch(() => undefined);

      const directUrl = (params.folder.flowUrl || '').trim();
      if (directUrl) {
        const cleanCurrent = page.url().split('#')[0].replace(/\/+$/, '');
        const cleanTarget = directUrl.split('#')[0].replace(/\/+$/, '');
        if (cleanCurrent !== cleanTarget) {
          await page.goto(directUrl, {
            waitUntil: 'domcontentloaded',
            timeout: 30000,
          });
          await new Promise((r) => setTimeout(r, 1800));
        }
        await this.enterFirstImageInCollection(page);
      } else {
        // Priority 2: Thoát khỏi /edit/ nếu đang kẹt ở thư mục cũ, sau đó dò cột trái Thư viện
        if (/\/edit\//i.test(page.url())) {
          const backBtn = page
            .locator('button, a')
            .filter({ hasText: /^(Xong|Done|arrow_back)$/i })
            .first();
          if (await backBtn.isVisible({ timeout: 1500 }).catch(() => false)) {
            await backBtn.click({ force: true }).catch(() => undefined);
            await new Promise((r) => setTimeout(r, 1200));
          }
        }

        // Mở rộng 02_Rooms nếu cần
        if (params.folder.relativePath.includes('/')) {
          await page
            .evaluate(() => {
              const items = Array.from(
                document.querySelectorAll('button, [role="treeitem"], li, span'),
              );
              for (const el of items) {
                const txt = (el.textContent || '').trim();
                if (/^02_Rooms$/i.test(txt)) {
                  const collapsed = el.closest('[aria-expanded="false"]') as HTMLElement | null;
                  if (collapsed) collapsed.click();
                  else if (el.getAttribute('aria-expanded') === 'false') {
                    (el as HTMLElement).click();
                  }
                }
              }
            })
            .catch(() => undefined);
          await new Promise((r) => setTimeout(r, 400));
        }

        const leafName = (
          params.folder.displayName.split('/').pop() || params.folder.displayName
        ).trim();
        const clickedSidebar = await page
          .evaluate((target) => {
            const cleanT = target.toLowerCase();
            const candidates = Array.from(
              document.querySelectorAll('nav a, aside a, [role="treeitem"], [role="navigation"] button, [role="navigation"] a'),
            );
            for (const c of candidates) {
              const rect = (c as HTMLElement).getBoundingClientRect();
              if (rect.width <= 0 || rect.height <= 0) continue;
              const lbl = (c.textContent || '')
                .trim()
                .replace(/\.\.\.+$/, '')
                .toLowerCase();
              if (!lbl) continue;
              if (lbl === cleanT || cleanT.startsWith(lbl) || lbl.includes(cleanT)) {
                (c as HTMLElement).click();
                return true;
              }
            }
            return false;
          }, leafName)
          .catch(() => false);

        if (!clickedSidebar) {
          throw new Error(
            `Không tìm thấy thư mục "${leafName}" trong cột Thư viện trên Chrome. Hãy dán Link Google Flow trực tiếp vào ô Link của thư mục này.`,
          );
        }
        await new Promise((r) => setTimeout(r, 1500));
        await this.enterFirstImageInCollection(page);
      }

      if (!/\/edit\//i.test(page.url())) {
        throw new Error(
          `Không vào được giao diện chỉnh sửa (/edit/) cho "${params.folder.displayName}".`,
        );
      }

      await this.ensureFlowModelAndAspectRatio(
        page,
        params.targetModel,
        params.targetAspectRatio,
        params.targetResolution || '2K',
        params.thinkingLevel || 'medium',
      );
    } finally {
      if (browser) await browser.close().catch(() => undefined);
    }
  }

  private resolveTargetModelName(
    folder: MultiStationFolderRunItem,
    config: MultiStationConfig,
  ): string {
    if (folder.modelOverride === 'banana_3') return 'Nano Banana 3';
    if (folder.modelOverride === 'banana_pro') return 'Nano Banana Pro';
    if (folder.modelOverride === 'banana_2_lite') return 'Nano Banana 2 Lite';
    if (folder.modelOverride === 'banana_2_1') return 'Nano Banana 2.1';
    if (config.routingMode === 'banana_3_all') return 'Nano Banana 3';
    if (config.routingMode === 'quality_pro') return 'Nano Banana Pro';
    if (config.routingMode === 'eco_2_lite') return 'Nano Banana 2 Lite';
    if (config.routingMode === 'eco_2_1') return 'Nano Banana 2.1';
    return PRO_CORE_CATEGORIES.has(folder.category)
      ? 'Nano Banana 3'
      : 'Nano Banana 2.1';
  }

  private resolveFlowAspectLabel(ratio: StudioAspectRatio): FlowTask1Config['aspectRatio'] {
    if (
      ratio === '16:9' ||
      ratio === '4:3' ||
      ratio === '3:2' ||
      ratio === '1:1' ||
      ratio === '3:4' ||
      ratio === '9:16'
    ) {
      return ratio;
    }
    return 'Gốc';
  }

  private async waitForSingleTaskDone(
    which: 'task1' | 'task2',
    onProgress?: (step: string, processed: number) => void,
  ): Promise<{ status: string; processed: number; savedCount: number; error?: string }> {
    let lastStep = '';
    let lastProcessed = -1;
    while (true) {
      if (this.stopRequested) {
        if (which === 'task1') this.googleFlowService.stopTask1();
        else this.googleFlowService.stopTask2();
        return { status: 'stopped', processed: 0, savedCount: 0 };
      }

      const global = this.googleFlowService.getState();
      const t = which === 'task1' ? global.task1 : global.task2;
      if (t.status === 'completed' || t.status === 'error' || t.status === 'stopped' || t.status === 'idle') {
        return {
          status: t.status,
          processed: t.processed || 0,
          savedCount: (t.savedCount ?? 0) + (t.saved4KCount ?? 0),
          error: t.error,
        };
      }
      if (onProgress && (t.step !== lastStep || (t.processed || 0) !== lastProcessed)) {
        lastStep = t.step || '';
        lastProcessed = t.processed || 0;
        onProgress(lastStep, lastProcessed);
      }
      await new Promise((r) => setTimeout(r, 700));
    }
  }

  private async backupRawFolder(srcDir: string, backupDir: string): Promise<void> {
    if (!fs.existsSync(srcDir)) return;
    await fs.promises.mkdir(backupDir, { recursive: true });
    const entries = await fs.promises.readdir(srcDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (!SUPPORTED_IMAGE_EXTS.has(path.extname(entry.name).toLowerCase())) continue;
      const dst = path.join(backupDir, entry.name);
      if (!fs.existsSync(dst)) {
        await fs.promises.copyFile(path.join(srcDir, entry.name), dst);
      }
    }
  }

  private async verifySavedOutputImagesWithSharp(
    dirPath: string,
    targetRes: StudioOutputResolution,
    effRatio: StudioAspectRatio,
  ): Promise<{ validCount: number; rejectedCount: number }> {
    if (
      !this.overnightMode?.isOvernightEnabled() ||
      !fs.existsSync(dirPath)
    ) {
      return { validCount: 0, rejectedCount: 0 };
    }
    const deep = this.overnightMode.getDeepProfile();
    const minWidth = targetRes === '2K' || targetRes === '4K' ? deep.flow2kMinWidth : 1000;
    const require16x9 = effRatio === '16:9';
    const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
    let validCount = 0;
    let rejectedCount = 0;
    for (const e of entries) {
      if (!e.isFile()) continue;
      if (!SUPPORTED_IMAGE_EXTS.has(path.extname(e.name).toLowerCase())) continue;
      const fullPath = path.join(dirPath, e.name);
      const check = await this.overnightMode.verifyImageWithSharp(fullPath, {
        minWidth,
        requireHorizontal16x9: require16x9,
        flow2kCheck: true,
      });
      if (!check.ok) {
        rejectedCount += 1;
        this.addLog(
          'warn',
          `[Overnight Sharp 2K Audit] Xóa file lỗi "${e.name}": ${check.reason}`,
        );
        await fs.promises.unlink(fullPath).catch(() => undefined);
      } else {
        validCount += 1;
      }
      await this.overnightMode.maybeFlushMemory(validCount + rejectedCount);
    }
    return { validCount, rejectedCount };
  }

  private async mergeStagingToTargetJpg(
    stagingDir: string,
    targetDir: string,
    jpegQuality: number,
  ): Promise<number> {
    if (!fs.existsSync(stagingDir)) return 0;
    await fs.promises.mkdir(targetDir, { recursive: true });
    const entries = await fs.promises.readdir(stagingDir, { withFileTypes: true });
    let count = 0;

    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!SUPPORTED_IMAGE_EXTS.has(ext)) continue;

      const src = path.join(stagingDir, entry.name);
      if (this.overnightMode?.isOvernightEnabled()) {
        const preCheck = await this.overnightMode.verifyImageWithSharp(src, {
          flow2kCheck: true,
          minWidth: 1600,
        });
        if (!preCheck.ok) {
          this.addLog(
            'warn',
            `[Overnight 2K Verification] Bỏ qua file lỗi từ Flow "${entry.name}": ${preCheck.reason}`,
          );
          continue;
        }
      }

      const base = path.basename(entry.name, ext);
      const outPath = path.join(targetDir, `${base}.jpg`);
      if (ext === '.jpg' || ext === '.jpeg') {
        const rawBuf = await fs.promises.readFile(src);
        if (this.folderOps) {
          await this.folderOps.writeFileAtomic(outPath, rawBuf);
        } else {
          await fs.promises.writeFile(outPath, rawBuf);
        }
      } else {
        const srcBuf = await fs.promises.readFile(src);
        const buf = await sharp(srcBuf, { failOn: 'none' })
          .rotate()
          .toColorspace('srgb')
          .flatten({ background: '#ffffff' })
          .removeAlpha()
          .jpeg({ quality: jpegQuality, mozjpeg: true })
          .toBuffer();
        if (this.folderOps) {
          await this.folderOps.writeFileAtomic(outPath, buf);
        } else {
          await fs.promises.writeFile(outPath, buf);
        }
      }
      count += 1;
    }

    await fs.promises.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    return count;
  }

  async startMultiRun(req: StartMultiStationRequest): Promise<MultiStationState> {
    if (this.state.status === 'running') {
      throw new BadRequestException(
        'Trạm Đa Thư Mục ULTRA đang chạy. Vui lòng chờ hoàn tất hoặc bấm Dừng an toàn.',
      );
    }

    const flowGlobal = this.googleFlowService.getState();
    if (
      flowGlobal.task1.status === 'running' ||
      flowGlobal.task2.status === 'running'
    ) {
      throw new BadRequestException(
        'Tab Google Flow đơn lẻ đang bận. Vui lòng dừng hẳn trước khi chạy Trạm Đa Thư Mục.',
      );
    }

    const resolvedRoot = this.resolveDirectoryPath(req.rootDirPath);
    const config = this.mergeConfig(req.config);
    const saveMode: StudioSaveMode =
      req.saveMode === 'parallel_2k_flow'
        ? 'parallel_2k_flow'
        : 'in_place_backup';
    const outputRootDir =
      saveMode === 'parallel_2k_flow'
        ? `${resolvedRoot}_2K_Flow`
        : resolvedRoot;

    if (saveMode === 'in_place_backup' && this.backupService) {
      await this.backupService
        .createSnapshot(resolvedRoot, 'Google Flow 2K Đa Thư Mục')
        .catch(() => undefined);
    }

    const enabledFolders = (req.folders || []).filter((f) => f.enabled);
    if (enabledFolders.length === 0) {
      throw new BadRequestException(
        'Hãy tích chọn ít nhất 1 thư mục để Trạm Đa Thư Mục xử lý.',
      );
    }

    // Lưu link và cấu hình thư mục xuống .flow-ultra-links.json ngay khi bắt đầu
    const linksToPersist: Record<string, SavedFolderLinkEntry> = {};
    for (const f of req.folders || []) {
      linksToPersist[f.relativePath] = {
        flowUrl: (f.flowUrl || '').trim(),
        modelOverride: f.modelOverride,
        aspectRatioOverride: f.aspectRatioOverride,
        lightingPresetOverride: f.lightingPresetOverride,
        customPrompt: f.customPrompt,
      };
    }
    await this.saveLinks(resolvedRoot, linksToPersist);

    this.stopRequested = false;

    const folderProgress: MultiStationFolderProgress[] = enabledFolders.map(
      (f) => {
        const effRatio =
          f.aspectRatioOverride && f.aspectRatioOverride !== 'inherit'
            ? f.aspectRatioOverride
            : config.aspectRatio;
        return {
          relativePath: f.relativePath,
          displayName: f.displayName,
          navMode: f.flowUrl?.trim() ? 'direct_url' : 'library_sidebar',
          flowUrl: f.flowUrl?.trim(),
          targetModel: this.resolveTargetModelName(f, config),
          targetAspectRatio: this.resolveFlowAspectLabel(effRatio),
          status: 'pending',
          imageCount: 0,
          processedTask1: 0,
          downloadedTask2: 0,
          message: 'Đang chờ lượt',
        };
      },
    );

    this.state = {
      jobId: `ultra_multi_${Date.now()}`,
      status: 'running',
      runMode: req.runMode || 'full_auto',
      saveMode,
      rootDirPath: resolvedRoot,
      outputRootDir,
      config,
      totalFolders: enabledFolders.length,
      completedFolders: 0,
      failedFolders: 0,
      skippedFolders: 0,
      totalTask1Processed: 0,
      totalTask2Downloaded: 0,
      currentFolder: '',
      step: `Đang khởi chạy Trạm Đa Thư Mục ULTRA (${enabledFolders.length} thư mục • ${req.runMode})...`,
      folders: folderProgress,
      logs: [],
      startedAt: Date.now(),
    };
    this.addLog(
      'info',
      `Khởi chạy ${enabledFolders.length} thư mục | Chế độ: ${req.runMode} | Tỷ lệ: ${config.aspectRatio} | Lưu: ${saveMode}`,
    );
    this.emitState();

    void this.runQueue(enabledFolders, req);
    return this.getState();
  }

  private async runQueue(
    folders: MultiStationFolderRunItem[],
    req: StartMultiStationRequest,
  ): Promise<void> {
    const manifestPath = path.join(this.state.outputRootDir, MANIFEST_FILENAME);
    const manifest = this.readJsonFile<Record<string, UltraFolderManifestEntry>>(
      manifestPath,
      {},
    );
    const config = this.state.config;
    const overnightKey = `multi_ultra_${Date.now()}`;
    this.overnightMode?.registerActiveJob(
      overnightKey,
      `Google Flow Đa Thư Mục: ${path.basename(this.state.rootDirPath)}`,
    );

    try {
      for (let i = 0; i < folders.length; i++) {
        if (this.stopRequested) break;

        const folder = folders[i];
        const prog = this.state.folders[i];
        const effRatio: StudioAspectRatio =
          folder.aspectRatioOverride && folder.aspectRatioOverride !== 'inherit'
            ? folder.aspectRatioOverride
            : config.aspectRatio;
        const isFromGlobalLight =
          !folder.lightingPresetOverride ||
          folder.lightingPresetOverride === 'inherit';
        const effLight: StudioLightingPreset = isFromGlobalLight
          ? config.globalLightingPreset
          : (folder.lightingPresetOverride as StudioLightingPreset);

        const targetModel = this.resolveTargetModelName(folder, config);
        const targetFlowRatio = this.resolveFlowAspectLabel(effRatio);
        const mRec = manifest[folder.relativePath] || {};

        const needTask1 =
          this.state.runMode === 'full_auto' ||
          this.state.runMode === 'task1_only';
        const needTask2 =
          this.state.runMode === 'full_auto' ||
          this.state.runMode === 'task2_only';

        const skipTask1 =
          !needTask1 ||
          (req.resumeSkipCompleted &&
            Boolean(mRec.task1Done) &&
            mRec.aspectRatio === effRatio);
        const skipTask2 =
          !needTask2 ||
          (req.resumeSkipCompleted &&
            Boolean(mRec.task2Done) &&
            mRec.outputResolution === config.outputResolution);

        if (skipTask1 && skipTask2) {
          prog.status = 'skipped';
          prog.message = 'Đã hoàn tất trước đó (Resume)';
          this.state.skippedFolders += 1;
          this.addLog('info', `Bỏ qua ${folder.displayName} (đã xong theo manifest).`);
          this.emitState();
          continue;
        }

        const useMergedOneStep =
          this.state.runMode === 'full_auto' &&
          config.mergedOneStepDownload &&
          needTask1 &&
          !skipTask1;

        this.state.currentFolder = folder.displayName;
        prog.status = 'navigating';
        prog.message = folder.flowUrl?.trim()
          ? 'Đang mở link Google Flow trực tiếp...'
          : 'Đang dò cột Thư viện trên Chrome...';
        this.state.step = `(${i + 1}/${folders.length}) ${prog.message} [${folder.displayName}]`;
        this.emitState();

        try {
          await this.navigateToFolderInFlow({
            cdpUrl: req.cdpUrl,
            targetTabId: req.targetTabId,
            folder,
            targetModel,
            targetAspectRatio: targetFlowRatio,
            targetResolution: config.nativeResolution,
            thinkingLevel: config.thinkingLevel,
          });

          if (this.stopRequested) break;

          const prepareSaveTarget = async () => {
            const targetDir = path.resolve(
              this.state.outputRootDir,
              folder.relativePath,
            );
            const rawSourceDir = path.resolve(
              this.state.rootDirPath,
              folder.relativePath,
            );

            let saveDirectory = targetDir;
            let stagingDir = '';
            if (this.state.saveMode === 'in_place_backup') {
              const backupDir = path.resolve(
                this.state.rootDirPath,
                '_raw_backup',
                folder.relativePath,
              );
              await this.backupRawFolder(rawSourceDir, backupDir);
              stagingDir = path.resolve(
                this.state.rootDirPath,
                '.flow_tmp_dl',
                folder.relativePath.replace(/[\\/]/g, '_'),
              );
              await fs.promises.mkdir(stagingDir, { recursive: true });
              saveDirectory = stagingDir;
            } else {
              await fs.promises.mkdir(targetDir, { recursive: true });
            }
            return { targetDir, saveDirectory, stagingDir };
          };

          // Chạy Task 1 nếu cần
          if (!skipTask1) {
            const folderTimeMode =
              folder.lightingPresetOverride &&
              folder.lightingPresetOverride !== 'inherit'
                ? undefined
                : config.timeOfDayMode || 'morning_sun';
            let prompt =
              (folder.customPrompt || '').trim() ||
              (folderTimeMode
                ? this.promptLibrary.resolveEffectivePromptForPath(
                    folder.relativePath,
                    folderTimeMode,
                    effRatio,
                  ).prompt
                : this.promptLibrary.getEffectivePromptByCategory(folder.category));
            prompt = applyMinimalistDeclutterToPrompt(
              prompt,
              folder.category,
              config.minimalistDeclutter,
            );
            if (config.syncAspectRatioToPrompt) {
              prompt = syncPromptAspectRatio(prompt, effRatio);
            }
            if (!folderTimeMode || effLight !== 'default') {
              prompt = applyLightingPresetToPrompt(
                prompt,
                effLight,
                folder.category,
                config.keepBathroomWarm3200k,
                isFromGlobalLight,
                this.promptLibrary.getEffectiveLightingOverrides(),
              );
            }

            const preparedOut = useMergedOneStep
              ? await prepareSaveTarget()
              : null;

            prog.status = 'task1';
            prog.message = useMergedOneStep
              ? `Chế độ Gộp 1 Bước: Tạo & Tải thẳng ${config.nativeResolution} (${targetModel} • ${targetFlowRatio} • Tư duy: ${config.thinkingLevel})...`
              : config.safeWaitMode
                ? `Đang gửi Prompt An Toàn (${targetModel} • ${targetFlowRatio})...`
                : `Đang gửi Prompt (${targetModel} • ${targetFlowRatio})...`;
            this.state.step = `(${i + 1}/${folders.length}) ${useMergedOneStep ? 'Gộp 1 Bước' : 'Task 1'}: ${folder.displayName}`;
            this.emitState();

            await this.googleFlowService.startTask1({
              cdpUrl: req.cdpUrl,
              targetTabId: req.targetTabId,
              prompt,
              model: targetModel,
              aspectRatio: targetFlowRatio,
              delayMs: config.delayMs,
              skipAiAndExisting: true,
              startFromFirstInFilmstrip: true,
              smartBoundaryStop: true,
              enforceAspectRatioPerImage: true,
              safeWaitMode: config.safeWaitMode,
              maxWaitTimeoutSec: config.maxWaitTimeoutSec,
              retryOnGenError: config.retryOnGenError,
              nativeResolution: config.nativeResolution,
              thinkingLevel: config.thinkingLevel,
              mergedOneStepDownload: useMergedOneStep,
              saveDirectory: preparedOut?.saveDirectory,
            });

            const t1Res = await this.waitForSingleTaskDone(
              'task1',
              (step, processed) => {
                if (step) {
                  prog.message = step;
                  prog.processedTask1 = processed;
                  this.state.step = `(${i + 1}/${folders.length}) ${folder.displayName}: ${step}`;
                  this.emitState();
                }
              },
            );
            prog.processedTask1 = t1Res.processed;
            this.state.totalTask1Processed += t1Res.processed;

            if (t1Res.status === 'stopped' || this.stopRequested) break;
            if (t1Res.status === 'error') {
              throw new Error(t1Res.error || 'Task 1 gặp lỗi.');
            }

            if (useMergedOneStep && preparedOut) {
              if (this.state.saveMode === 'in_place_backup' && preparedOut.stagingDir) {
                const moved = await this.mergeStagingToTargetJpg(
                  preparedOut.stagingDir,
                  preparedOut.targetDir,
                  config.jpegQuality,
                );
                prog.downloadedTask2 = Math.max(t1Res.processed, moved);
              } else {
                prog.downloadedTask2 = t1Res.processed;
              }
              this.state.totalTask2Downloaded += prog.downloadedTask2;
              manifest[folder.relativePath] = {
                ...manifest[folder.relativePath],
                task1Done: true,
                task1At: Date.now(),
                aspectRatio: effRatio,
                task2Done: true,
                task2At: Date.now(),
                task2Files: prog.downloadedTask2,
                outputResolution: config.nativeResolution,
              };
            } else {
              manifest[folder.relativePath] = {
                ...manifest[folder.relativePath],
                task1Done: true,
                task1At: Date.now(),
                aspectRatio: effRatio,
              };
            }
            await fs.promises.mkdir(path.dirname(manifestPath), { recursive: true });
            await fs.promises.writeFile(
              manifestPath,
              JSON.stringify(manifest, null, 2),
              'utf-8',
            );
            this.addLog(
              'success',
              useMergedOneStep
                ? `Gộp 1 Bước xong "${folder.displayName}": đã tạo & tải ${prog.downloadedTask2} ảnh ${config.nativeResolution} (${targetModel}).`
                : `Task 1 xong "${folder.displayName}": đã gửi ${t1Res.processed} ảnh (${targetModel}${config.safeWaitMode ? ' • An toàn 100%' : ''}).`,
            );
          }

          if (this.stopRequested) break;

          const effectiveSkipTask2 = skipTask2 || useMergedOneStep;

          // Chờ ảnh gen xong nếu chạy trọn gói 2 bước tách rời
          if (!skipTask1 && !effectiveSkipTask2 && config.waitAfterTask1Sec > 0) {
            const settleSec = config.safeWaitMode
              ? Math.min(3, config.waitAfterTask1Sec)
              : config.waitAfterTask1Sec;
            prog.status = 'waiting';
            prog.message = config.safeWaitMode
              ? `Đã đợi toàn bộ ảnh tạo xong 100%, nghỉ đệm ${settleSec}s trước khi tải ${config.outputResolution}...`
              : `Đợi ${settleSec}s để ảnh sinh xong trước khi tải ${config.outputResolution}...`;
            this.state.step = `(${i + 1}/${folders.length}) ${prog.message}`;
            this.emitState();
            for (let s = 0; s < settleSec; s++) {
              if (this.stopRequested) break;
              await new Promise((r) => setTimeout(r, 1000));
            }
          }

          if (this.stopRequested) break;

          // Chạy Task 2 nếu cần
          if (!effectiveSkipTask2) {
            prog.status = 'task2';
            prog.message = `Đang tải ảnh ${config.outputResolution} về "${folder.displayName}"...`;
            this.state.step = `(${i + 1}/${folders.length}) Task 2: ${folder.displayName}`;
            this.emitState();

            const { targetDir, saveDirectory, stagingDir } =
              await prepareSaveTarget();

            await this.googleFlowService.startTask2({
              cdpUrl: req.cdpUrl,
              targetTabId: req.targetTabId,
              resolution: config.outputResolution,
              onlyAiGenerated: true,
              saveDirectory,
              delayMs: config.delayMs,
              fallbackPolicy: config.fallbackPolicy,
              startFromFirstInFilmstrip: true,
              downloadMode: config.task2DownloadMode,
              smartBoundaryStop: true,
            });

            const t2Res = await this.waitForSingleTaskDone('task2');
            if (this.state.saveMode === 'in_place_backup' && stagingDir) {
              const moved = await this.mergeStagingToTargetJpg(
                stagingDir,
                targetDir,
                config.jpegQuality,
              );
              prog.downloadedTask2 = Math.max(t2Res.savedCount, moved);
            } else {
              prog.downloadedTask2 = t2Res.savedCount;
            }

            this.state.totalTask2Downloaded += prog.downloadedTask2;
            if (t2Res.status === 'stopped' || this.stopRequested) break;
            if (t2Res.status === 'error') {
              throw new Error(t2Res.error || 'Task 2 gặp lỗi.');
            }

            if (this.overnightMode?.isOvernightEnabled()) {
              const vOut = await this.verifySavedOutputImagesWithSharp(
                targetDir,
                config.outputResolution,
                effRatio,
              );
              if (vOut.validCount > 0) {
                prog.downloadedTask2 = vOut.validCount;
              }
              if (vOut.rejectedCount > 0 && vOut.validCount === 0) {
                throw new Error(
                  `Tất cả ${vOut.rejectedCount} file tải về từ Flow không đạt chuẩn ${config.outputResolution} / bị hỏng — chưa ghi hoàn tất vào manifest.`,
                );
              }
            }

            manifest[folder.relativePath] = {
              ...manifest[folder.relativePath],
              task2Done: true,
              task2At: Date.now(),
              task2Files: prog.downloadedTask2,
              outputResolution: config.outputResolution,
            };
            await fs.promises.mkdir(path.dirname(manifestPath), { recursive: true });
            await fs.promises.writeFile(
              manifestPath,
              JSON.stringify(manifest, null, 2),
              'utf-8',
            );
            this.addLog(
              'success',
              `Task 2 xong "${folder.displayName}": đã lưu ${prog.downloadedTask2} ảnh (${config.outputResolution}).`,
            );
          }

          prog.status = 'done';
          prog.message = `Hoàn tất (${prog.processedTask1} prompt • ${prog.downloadedTask2} ảnh ${useMergedOneStep ? config.nativeResolution : config.outputResolution})`;
          this.state.completedFolders += 1;
          this.emitState();
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          prog.status = 'error';
          prog.message = msg;
          this.state.failedFolders += 1;
          this.addLog('error', `Lỗi tại "${folder.displayName}": ${msg}`);
          this.emitState();
        }
      }

      this.state.completedAt = Date.now();
      const durationSec =
        (this.state.completedAt - this.state.startedAt) / 1000;

      if (this.stopRequested) {
        this.state.status = 'stopped';
        this.state.step = `Đã dừng an toàn (${this.state.completedFolders}/${this.state.totalFolders} thư mục xong).`;
      } else {
        this.state.status = 'completed';
        this.state.step = `Hoàn tất Trạm Đa Thư Mục ULTRA: ${this.state.completedFolders} xong, ${this.state.skippedFolders} bỏ qua, ${this.state.failedFolders} lỗi.`;
      }
      this.addLog('info', this.state.step);

      this.activityLog?.record({
        step: 'step3',
        toolName: 'Google Flow ULTRA Đa Thư Mục',
        targetName: path.basename(this.state.rootDirPath),
        inputSummary: `${this.state.runMode} • ${config.aspectRatio} • ${config.outputResolution}`,
        outputDir: this.state.outputRootDir,
        statsText: `${this.state.completedFolders}/${this.state.totalFolders} thư mục • Task1: ${this.state.totalTask1Processed} • Task2: ${this.state.totalTask2Downloaded}`,
        durationSec,
        status: this.stopRequested ? 'stopped' : 'success',
      });
      this.emitState();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.state.status = 'error';
      this.state.error = msg;
      this.state.completedAt = Date.now();
      this.state.step = `Lỗi: ${msg}`;
      this.addLog('error', msg);
      this.emitState();
    } finally {
      this.overnightMode?.unregisterActiveJob(overnightKey);
    }
  }

  stopMultiRun(): MultiStationState {
    if (this.state.status === 'running') {
      this.stopRequested = true;
      this.googleFlowService.stopTask1();
      this.googleFlowService.stopTask2();
      this.state.step = 'Đang dừng an toàn...';
      this.addLog('warn', 'Đã nhận lệnh Dừng an toàn Trạm Đa Thư Mục.');
      this.emitState();
    }
    return this.getState();
  }
}
