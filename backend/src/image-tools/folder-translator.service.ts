import { Injectable, Logger, Optional } from '@nestjs/common';
import axios from 'axios';
import * as fs from 'fs';
import * as path from 'path';
import { AiHubService } from '../ai-hub/ai-hub.service';
import { AiWorkflowKey } from '../ai-hub/ai-hub.types';
import { resolveBackendDataDir } from '../database/sqlite.service';
import { isSupportedImageExt, isSystemJunkName } from '../folder-ops/folder-ops.types';
import { OvernightModeService } from '../overnight-mode/overnight-mode.service';
import { GeminiClientService } from './gemini-client.service';

export interface TranslateFolderItem {
  original: string;
  translated: string;
  fromCache: boolean;
  wasAlreadyEnglish: boolean;
}

export interface TranslateFoldersResponse {
  translations: Record<string, string>;
  items: TranslateFolderItem[];
}

const KOREAN_HOSPITALITY_GLOSSARY: Array<[string, string]> = [
  ['장애인 객실', 'Accessible Room'],
  ['이그제큐티브', 'Executive'],
  ['펜트하우스', 'Penthouse'],
  ['부대시설', 'Amenities'],
  ['공용시설', 'Common Areas'],
  ['공용공간', 'Common Areas'],
  ['편의시설', 'Amenities'],
  ['건물외관', 'Exterior'],
  ['인테리어', 'Interior'],
  ['대표사진', 'Main Photos'],
  ['스탠다드', 'Standard'],
  ['슈페리어', 'Superior'],
  ['프리미어', 'Premier'],
  ['마리나뷰', 'Marina View'],
  ['마운틴뷰', 'Mountain View'],
  ['레스토랑', 'Restaurant'],
  ['피트니스', 'Fitness'],
  ['스위트룸', 'Suite'],
  ['쓰리베드', 'Three Bed'],
  ['더블룸', 'Double Room'],
  ['트윈룸', 'Twin Room'],
  ['장애인', 'Accessible Room'],
  ['커넥팅', 'Connecting'],
  ['패밀리', 'Family'],
  ['주니어', 'Junior'],
  ['다이닝', 'Dining'],
  ['트리플', 'Triple'],
  ['포베드', 'Four Bed'],
  ['투베드', 'Two Bed'],
  ['오션뷰', 'Ocean View'],
  ['시티뷰', 'City View'],
  ['가든뷰', 'Garden View'],
  ['하버뷰', 'Harbor View'],
  ['리버뷰', 'River View'],
  ['수영장', 'Pool'],
  ['주차장', 'Parking'],
  ['화장실', 'Bathroom'],
  ['테라스', 'Terrace'],
  ['발코니', 'Balcony'],
  ['라운지', 'Lounge'],
  ['헬스장', 'Fitness'],
  ['사우나', 'Spa'],
  ['스위트', 'Suite'],
  ['디럭스', 'Deluxe'],
  ['그랜드', 'Grand'],
  ['마리나', 'Marina'],
  ['마운틴', 'Mountain'],
  ['오션', 'Ocean'],
  ['시티', 'City'],
  ['가든', 'Garden'],
  ['하버', 'Harbor'],
  ['로얄', 'Royal'],
  ['트윈', 'Twin'],
  ['더블', 'Double'],
  ['싱글', 'Single'],
  ['온돌', 'Ondol'],
  ['복층', 'Duplex'],
  ['외관', 'Exterior'],
  ['로비', 'Lobby'],
  ['조식', 'Dining'],
  ['전망', 'Views'],
  ['객실', 'Room'],
  ['욕실', 'Bathroom'],
  ['거실', 'Living Area'],
  ['주방', 'Kitchen'],
  ['스파', 'Spa'],
  ['고층', 'High Floor'],
  ['저층', 'Low Floor'],
  ['중층', 'Mid Floor'],
  ['뷰', 'Views'],
  ['퀸', 'Queen'],
  ['킹', 'King'],
].sort((a, b) => b[0].length - a[0].length) as Array<[string, string]>;

const VIETNAMESE_HOSPITALITY_GLOSSARY: Array<[string, string]> = [
  ['Ảnh đại diện', 'Main Photos'],
  ['Phòng khách', 'Living Room'],
  ['Phòng ngủ', 'Bedroom'],
  ['Phòng tắm', 'Bathroom'],
  ['Phòng bếp', 'Kitchen'],
  ['Ngoại thất', 'Exterior'],
  ['Mặt tiền', 'Exterior'],
  ['Nhà hàng', 'Dining'],
  ['Tiện ích', 'Amenities'],
  ['Ban công', 'Balcony'],
  ['Nhà bếp', 'Kitchen'],
  ['Hồ bơi', 'Pool'],
  ['Bể bơi', 'Pool'],
  ['Sảnh', 'Lobby'],
].sort((a, b) => b[0].length - a[0].length) as Array<[string, string]>;

const PRESERVED_UPPER_WORDS = new Map<string, string>([
  ['tv', 'TV'],
  ['tvs', 'TVs'],
  ['vip', 'VIP'],
  ['spa', 'SPA'],
  ['bbq', 'BBQ'],
  ['ai', 'AI'],
  ['ac', 'AC'],
  ['led', 'LED'],
  ['usb', 'USB'],
  ['1k', '1K'],
  ['2k', '2K'],
  ['4k', '4K'],
]);

@Injectable()
export class FolderTranslatorService {
  private readonly logger = new Logger(FolderTranslatorService.name);
  private readonly cacheFilePath = path.resolve(
    resolveBackendDataDir(),
    'folder-translation-cache.json',
  );
  private cache: Record<string, string> = {};

  constructor(
    @Optional() private readonly geminiClient?: GeminiClientService,
    @Optional() private readonly aiHub?: AiHubService,
    @Optional() private readonly overnightMode?: OvernightModeService,
  ) {
    this.loadCache();
  }

  async translateFolders(
    folderNames: string[],
    stripTrailingCount = true,
    workflowKey: AiWorkflowKey = 'step2_folder_translate',
  ): Promise<TranslateFoldersResponse> {
    const rawList = Array.isArray(folderNames) ? folderNames : [];
    const seenOriginals = new Set<string>();
    const uniqueOriginals: string[] = [];

    for (const raw of rawList) {
      if (typeof raw !== 'string') continue;
      if (!seenOriginals.has(raw)) {
        seenOriginals.add(raw);
        uniqueOriginals.push(raw);
      }
    }

    const prepared = uniqueOriginals.map((original) => {
      const nfc = original.normalize('NFC').trim();
      const cacheKey = `${stripTrailingCount ? 'strip' : 'keep'}::${nfc}`;
      const cached = this.cache[cacheKey];

      if (cached) {
        return {
          original,
          nfc,
          cacheKey,
          translated: cached,
          fromCache: true,
          wasAlreadyEnglish: !/[^\x00-\x7F]/.test(
            this.preprocessText(nfc, stripTrailingCount),
          ),
          needsApi: false,
          apiInput: '',
        };
      }

      const preprocessed = this.preprocessText(nfc, stripTrailingCount);
      if (!/[^\x00-\x7F]/.test(preprocessed)) {
        const cleanAscii = this.sanitizeAsciiPreservingCase(preprocessed);
        return {
          original,
          nfc,
          cacheKey,
          translated: cleanAscii,
          fromCache: false,
          wasAlreadyEnglish: true,
          needsApi: false,
          apiInput: '',
        };
      }

      const glossaryMapped = this.applyGlossary(preprocessed);
      if (!/[^\x00-\x7F]/.test(glossaryMapped)) {
        const formatted = this.formatEnglishFolderName(glossaryMapped);
        return {
          original,
          nfc,
          cacheKey,
          translated: formatted,
          fromCache: false,
          wasAlreadyEnglish: false,
          needsApi: false,
          apiInput: '',
        };
      }

      return {
        original,
        nfc,
        cacheKey,
        translated: '',
        fromCache: false,
        wasAlreadyEnglish: false,
        needsApi: true,
        apiInput: glossaryMapped,
      };
    });

    // Dịch hàng loạt (tuần tự 1-1 khi bật Chế độ Xuyên Đêm, song song 5 luồng ban ngày)
    const pendingApi = prepared.filter((item) => item.needsApi);
    let cacheDirty = false;

    const isOvernight = Boolean(this.overnightMode?.isOvernightEnabled());
    const batchSize = isOvernight ? 1 : 5;
    const useAiFirst = this.aiHub
      ? this.aiHub.isWorkflowEnabled(workflowKey)
      : false;
    const cjkCheckRe =
      /[\u1100-\u11FF\u3040-\u30FF\u3130-\u318F\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF]/;

    for (let i = 0; i < pendingApi.length; i += batchSize) {
      const slice = pendingApi.slice(i, i + batchSize);
      await Promise.all(
        slice.map(async (item) => {
          let translatedRaw: string | null = null;
          if (useAiFirst) {
            translatedRaw = await this.translateFolderNameWithGemmaFallback(
              item.apiInput,
              workflowKey,
            );
          }
          if (!translatedRaw) {
            translatedRaw = await this.callGoogleTranslateWithRetry(
              item.apiInput,
            );
          }
          if (!translatedRaw && !this.aiHub && this.geminiClient?.hasAnyActiveKey()) {
            translatedRaw = await this.translateFolderNameWithGemmaFallback(
              item.apiInput,
              workflowKey,
            );
          }
          // Chế độ chạy kỹ ban đêm: nếu kết quả còn sót ký tự tượng hình Hangul/CJK, thử dịch lại bằng Gemma thêm 1 vòng
          if (
            isOvernight &&
            translatedRaw &&
            cjkCheckRe.test(translatedRaw) &&
            (useAiFirst || this.geminiClient?.hasAnyActiveKey())
          ) {
            const retried = await this.translateFolderNameWithGemmaFallback(
              item.apiInput,
              workflowKey,
            );
            if (retried && !cjkCheckRe.test(retried)) {
              translatedRaw = retried;
            }
          }
          let formatted = this.formatEnglishFolderName(
            translatedRaw || item.apiInput,
          );
          if (isOvernight && cjkCheckRe.test(formatted)) {
            formatted = formatted
              .replace(
                /[\u1100-\u11FF\u3040-\u30FF\u3130-\u318F\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF]+/g,
                ' ',
              )
              .replace(/\s+/g, ' ')
              .trim() || 'Room Space';
          }
          item.translated = formatted;
          // Chỉ lưu cache nếu dịch sạch hoặc trả về hợp lệ
          if (formatted && !/[^\x00-\x7F]/.test(formatted)) {
            this.cache[item.cacheKey] = formatted;
            cacheDirty = true;
          }
        }),
      );
    }

    // Lưu cache cho các mục đã xử lý thành công bằng từ điển hoặc ASCII
    for (const item of prepared) {
      if (!item.fromCache && !item.needsApi && item.translated) {
        this.cache[item.cacheKey] = item.translated;
        cacheDirty = true;
      }
    }

    if (cacheDirty) {
      await this.saveCache();
    }

    // Chống trùng lặp trong cùng batch bằng hậu tố _2, _3...
    const usedLower = new Set<string>();
    const translations: Record<string, string> = {};
    const items: TranslateFolderItem[] = [];

    for (const item of prepared) {
      const baseName = item.translated || 'Folder';
      let finalName = baseName;
      let lower = finalName.toLowerCase();

      if (usedLower.has(lower)) {
        let suffixNum = 2;
        while (usedLower.has(`${baseName}_${suffixNum}`.toLowerCase())) {
          suffixNum += 1;
        }
        finalName = `${baseName}_${suffixNum}`;
        lower = finalName.toLowerCase();
      }

      usedLower.add(lower);
      translations[item.original] = finalName;
      items.push({
        original: item.original,
        translated: finalName,
        fromCache: item.fromCache,
        wasAlreadyEnglish: item.wasAlreadyEnglish,
      });
    }

    return { translations, items };
  }

  private preprocessText(input: string, stripTrailingCount: boolean): string {
    let text = (input || '').normalize('NFC').trim();
    if (stripTrailingCount) {
      text = text.replace(/\s*\(\d+\)\s*$/g, '').trim();
    }

    text = text
      .replace(/\s*\+\s*고층/g, ' - High Floor')
      .replace(/\s*\+\s*저층/g, ' - Low Floor')
      .replace(/\s*\+\s*중층/g, ' - Mid Floor')
      .replace(/침대\s*(\d+)\s*개/g, (_m, n: string) =>
        n === '1' ? ' 1 Bed ' : ` ${n} Beds `,
      )
      .replace(/(\d+)\s*인실/g, ' $1-Person Room ')
      .replace(/TV\s*(\d+)\s*대/gi, (_m, n: string) =>
        n === '1' ? ' 1 TV ' : ` ${n} TVs `,
      )
      .replace(/\s+-\s*/g, ' - ')
      .replace(/\s+/g, ' ')
      .trim();

    return text;
  }

  private applyGlossary(input: string): string {
    let text = input;

    for (const [ko, en] of KOREAN_HOSPITALITY_GLOSSARY) {
      if (text.includes(ko)) {
        text = text.split(ko).join(` ${en} `);
      }
    }

    for (const [vi, en] of VIETNAMESE_HOSPITALITY_GLOSSARY) {
      const escaped = vi.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(
        `(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`,
        'giu',
      );
      text = text.replace(regex, ` ${en} `);
    }

    return text.replace(/\s+/g, ' ').replace(/\s+-\s*/g, ' - ').trim();
  }

  private detectSourceLangForMyMemory(text: string): string {
    if (/[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/.test(text)) return 'ko';
    if (/[\u3040-\u309F\u30A0-\u30FF]/.test(text)) return 'ja';
    if (/[\u4E00-\u9FFF]/.test(text)) return 'zh-CN';
    if (
      /[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/i.test(
        text,
      )
    ) {
      return 'vi';
    }
    return 'ko';
  }

  private extractGoogleTranslateChunks(data: unknown): string {
    if (!Array.isArray(data) || !Array.isArray(data[0])) return '';
    return data[0]
      .map((seg: unknown) =>
        Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : '',
      )
      .join('')
      .trim();
  }

  private async callGoogleTranslateWithRetry(
    text: string,
  ): Promise<string | null> {
    const headers = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    };

    // Endpoint 1: translate.googleapis.com?client=gtx (bỏ qua ngay nếu 429/403)
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = await axios.get(
          'https://translate.googleapis.com/translate_a/single',
          {
            params: {
              client: 'gtx',
              sl: 'auto',
              tl: 'en',
              dt: 't',
              q: text,
            },
            timeout: 8000,
            headers,
          },
        );
        const joined = this.extractGoogleTranslateChunks(res.data);
        if (joined) return joined;
      } catch (err: unknown) {
        const status = (err as { response?: { status?: number } })?.response
          ?.status;
        this.logger.warn(
          `Endpoint gtx dịch "${text}" lần ${attempt} lỗi (${status ?? 'network'}): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        if (status === 429 || status === 403) break;
      }
      if (attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
    }

    // Endpoint 2: translate.google.com?client=dict-chrome-ex (cùng schema Google)
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = await axios.get(
          'https://translate.google.com/translate_a/single',
          {
            params: {
              client: 'dict-chrome-ex',
              sl: 'auto',
              tl: 'en',
              dt: 't',
              q: text,
            },
            timeout: 8000,
            headers,
          },
        );
        const joined = this.extractGoogleTranslateChunks(res.data);
        if (joined) return joined;
      } catch (err: unknown) {
        const status = (err as { response?: { status?: number } })?.response
          ?.status;
        this.logger.warn(
          `Endpoint dict-chrome-ex dịch "${text}" lần ${attempt} lỗi (${status ?? 'network'}): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        if (status === 429 || status === 403) break;
      }
      if (attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
    }

    // Endpoint 3: MyMemory fallback
    try {
      const srcLang = this.detectSourceLangForMyMemory(text);
      const res = await axios.get('https://api.mymemory.translated.net/get', {
        params: {
          q: text,
          langpair: `${srcLang}|en`,
        },
        timeout: 8000,
        headers,
      });
      const translated = res.data?.responseData?.translatedText;
      if (typeof translated === 'string' && translated.trim()) {
        return translated.trim();
      }
    } catch (err) {
      this.logger.warn(
        `Endpoint MyMemory dịch "${text}" lỗi: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }

    return null;
  }

  /**
   * Pure-text Gemma 4 (`30 RPM`) fallback routed via `taskType: 'text'` so folder
   * translation never consumes Vision model quota.
   */
  private async translateFolderNameWithGemmaFallback(
    text: string,
    workflowKey: AiWorkflowKey = 'step2_folder_translate',
  ): Promise<string | null> {
    try {
      const promptParts = [
        {
          text: `Translate this hotel room/space name into concise natural English (1-5 words). Reply ONLY JSON {"en":"..."}. Input: ${JSON.stringify(text)}`,
        },
      ];
      let resJson: unknown;
      if (this.aiHub) {
        if (!this.aiHub.isWorkflowEnabled(workflowKey)) return null;
        const r = await this.aiHub.generateJsonForWorkflow(
          workflowKey,
          promptParts,
          {
            profile: 'text_fast',
            timeoutMs: 12_000,
            temperature: 0,
            maxOutputTokens: 80,
            disableThinking: true,
          },
        );
        resJson = r.json;
      } else if (this.geminiClient?.hasAnyActiveKey()) {
        const r = await this.geminiClient.generateJsonContent(promptParts, {
          taskType: 'text',
          timeoutMs: 12_000,
          temperature: 0,
          maxOutputTokens: 80,
          disableThinking: true,
        });
        resJson = r.json;
      } else {
        return null;
      }
      const en = (resJson as { en?: string } | null)?.en;
      if (typeof en === 'string' && en.trim()) {
        return en.trim();
      }
    } catch (err) {
      this.logger.debug(
        `Gemma text fallback skipped for "${text}": ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    return null;
  }

  private sanitizeAsciiPreservingCase(input: string): string {
    const cleaned = input
      .replace(/[<>:"/\\|?*]+/g, '-')
      .replace(/\s+/g, ' ')
      .replace(/\s+-\s+/g, ' - ')
      .trim()
      .replace(/^[.\s-]+|[.\s-]+$/g, '');
    return cleaned || 'Folder';
  }

  private formatEnglishFolderName(input: string): string {
    const sanitized = input
      .normalize('NFC')
      .replace(/[<>:"/\\|?*]+/g, '-')
      .replace(/\s+-\s*/g, ' - ')
      .replace(/\s+/g, ' ')
      .trim();

    if (!sanitized) return 'Folder';

    const tokens = sanitized.split(' ');
    const formattedTokens = tokens.map((token) => {
      if (token === '-') return '-';
      const lower = token.toLowerCase();
      const preserved = PRESERVED_UPPER_WORDS.get(lower);
      if (preserved) return preserved;

      if (token.includes('-')) {
        return token
          .split('-')
          .map((part) => this.titleCaseWord(part))
          .join('-');
      }

      return this.titleCaseWord(token);
    });

    const result = formattedTokens
      .join(' ')
      .replace(/\s+/g, ' ')
      .replace(/^[.\s-]+|[.\s-]+$/g, '')
      .trim();

    return result || 'Folder';
  }

  private titleCaseWord(word: string): string {
    if (!word) return word;
    const lower = word.toLowerCase();
    const preserved = PRESERVED_UPPER_WORDS.get(lower);
    if (preserved) return preserved;

    const firstAlphaIdx = word.search(/\p{L}/u);
    if (firstAlphaIdx === -1) return word;

    return (
      word.slice(0, firstAlphaIdx) +
      word.charAt(firstAlphaIdx).toUpperCase() +
      word.slice(firstAlphaIdx + 1).toLowerCase()
    );
  }

  private loadCache(): void {
    try {
      fs.mkdirSync(path.dirname(this.cacheFilePath), { recursive: true });
      if (!fs.existsSync(this.cacheFilePath)) {
        this.cache = {};
        return;
      }
      const raw = fs.readFileSync(this.cacheFilePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        this.cache = parsed as Record<string, string>;
      }
    } catch {
      this.cache = {};
    }
  }

  private async saveCache(): Promise<void> {
    try {
      await fs.promises.mkdir(path.dirname(this.cacheFilePath), {
        recursive: true,
      });
      await fs.promises.writeFile(
        this.cacheFilePath,
        JSON.stringify(this.cache, null, 2),
        'utf8',
      );
    } catch (err) {
      this.logger.warn(
        `Không ghi được file cache dịch thư mục: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  async buildTranslatedRenamePlan(
    rootDir: string,
    options?: {
      stripTrailingCount?: boolean;
      separator?: string;
      padLength?: number;
      startNumber?: number;
      suffix?: string;
      newRootFolderName?: string;
    },
  ): Promise<{
    rootFolderName: string;
    translatedRootName: string;
    operations: Array<{
      oldRelativePath: string;
      newRelativePath: string;
      sourceAbsolutePath: string;
    }>;
    translations: Record<string, string>;
  }> {
    const resolvedRoot = path.resolve(rootDir);
    const rootFolderName = path.basename(resolvedRoot);
    const stripTrailingCount = options?.stripTrailingCount ?? true;
    const separator = options?.separator ?? '';
    const padLength = Math.max(1, Math.min(5, Number(options?.padLength || 1)));
    const startNumber = Math.max(0, Number(options?.startNumber ?? 1));
    const suffix = options?.suffix ?? '_ai.jpg';

    const filesByGroup = new Map<string, string[]>();
    const walk = async (dir: string) => {
      const entries = await fs.promises
        .readdir(dir, { withFileTypes: true })
        .catch(() => [] as fs.Dirent[]);
      entries.sort((a, b) =>
        a.name.localeCompare(b.name, 'vi', { numeric: true, sensitivity: 'base' }),
      );
      for (const entry of entries) {
        if (isSystemJunkName(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full);
        } else if (
          entry.isFile() &&
          isSupportedImageExt(path.extname(entry.name).toLowerCase())
        ) {
          const relDir = path
            .relative(resolvedRoot, path.dirname(full))
            .split(path.sep)
            .join('/');
          const list = filesByGroup.get(relDir) || [];
          list.push(full);
          filesByGroup.set(relDir, list);
        }
      }
    };

    await walk(resolvedRoot);

    const uniqueSubSegments = new Set<string>();
    for (const relDir of filesByGroup.keys()) {
      if (!relDir || relDir === '.') continue;
      for (const seg of relDir.split('/')) {
        if (seg) uniqueSubSegments.add(seg);
      }
    }

    const translatedRes = await this.translateFolders(
      Array.from(uniqueSubSegments),
      stripTrailingCount,
    );
    const translations = translatedRes.translations;

    const operations: Array<{
      oldRelativePath: string;
      newRelativePath: string;
      sourceAbsolutePath: string;
    }> = [];

    for (const [relDir, filePaths] of filesByGroup.entries()) {
      const cleanSegs =
        !relDir || relDir === '.'
          ? []
          : relDir.split('/').map((s) => translations[s] || s);
      const leafFolder =
        cleanSegs.length > 0
          ? cleanSegs[cleanSegs.length - 1]
          : options?.newRootFolderName || rootFolderName;
      const prefixBase = leafFolder.replace(/[^a-zA-Z0-9_-]+/g, '_') || 'Image';

      filePaths.sort((a, b) =>
        path.basename(a).localeCompare(path.basename(b), 'vi', {
          numeric: true,
          sensitivity: 'base',
        }),
      );

      filePaths.forEach((absPath, idx) => {
        const oldRel = path
          .relative(resolvedRoot, absPath)
          .split(path.sep)
          .join('/');
        const num = startNumber + idx;
        const numStr =
          padLength > 1 ? String(num).padStart(padLength, '0') : String(num);
        const targetFileName = `${prefixBase}${separator}${numStr}${suffix}`;
        const newRel =
          cleanSegs.length > 0
            ? `${cleanSegs.join('/')}/${targetFileName}`
            : targetFileName;
        operations.push({
          oldRelativePath: oldRel,
          newRelativePath: newRel,
          sourceAbsolutePath: absPath,
        });
      });
    }

    return {
      rootFolderName,
      translatedRootName: options?.newRootFolderName || rootFolderName,
      operations,
      translations,
    };
  }
}
