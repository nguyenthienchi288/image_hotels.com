import { StayLinkSource } from '../types';

export interface ExtractedStayLink {
  url: string;
  source: StayLinkSource;
}

export interface UrlExtractionResult {
  links: ExtractedStayLink[];
  hotelsCount: number;
  yanoljaCount: number;
  duplicateCount: number;
  unsupportedUrls: string[];
}

/**
 * Bóc tách sạch danh sách URL Hotels.com & NOL Yanolja từ nội dung đa dòng,
 * tự bỏ qua tiền tố rác ("LINK 1:", "LINK 5:https://...", "1.", "-") và khử trùng lặp URL.
 */
export function extractStayUrls(rawText: string): UrlExtractionResult {
  const matches = (rawText || '').match(/(https?:\/\/[^\s]+)/gi) || [];
  const seen = new Set<string>();
  const links: ExtractedStayLink[] = [];
  const unsupportedUrls: string[] = [];
  let hotelsCount = 0;
  let yanoljaCount = 0;
  let duplicateCount = 0;

  for (const rawMatch of matches) {
    const cleaned = rawMatch.replace(/[,;)\]"'>]+$/g, '').trim();
    if (!cleaned) continue;

    let parsed: URL;
    try {
      parsed = new URL(cleaned);
    } catch {
      continue;
    }

    if (!['http:', 'https:'].includes(parsed.protocol)) continue;
    const normalized = parsed.toString();

    if (seen.has(normalized)) {
      duplicateCount += 1;
      continue;
    }
    seen.add(normalized);

    const host = parsed.hostname.toLowerCase();
    if (host.includes('hotels.com')) {
      links.push({ url: normalized, source: 'hotels' });
      hotelsCount += 1;
    } else if (host.includes('yanolja.com')) {
      links.push({ url: normalized, source: 'yanolja' });
      yanoljaCount += 1;
    } else {
      unsupportedUrls.push(normalized);
    }
  }

  return {
    links,
    hotelsCount,
    yanoljaCount,
    duplicateCount,
    unsupportedUrls,
  };
}
