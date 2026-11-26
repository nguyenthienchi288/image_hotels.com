import { AutoRenameConfig } from '../scraper.types';
import { translateDescriptionToEnglishSlug } from './english.util';

/**
 * Chuẩn hóa tên thư mục theo NFC và thay thế ký tự không hợp lệ (như `/`, `\`, `:`, ...)
 * bằng ` - ` để không tạo nhầm thư mục con.
 */
export function sanitizeFolderName(name: string): string {
  const normalized = (name || '')
    .normalize('NFC')
    .replace(/[/\\:*?"<>|]+/g, ' - ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+|[\s.]+$/g, '');

  return normalized || 'Other';
}

/**
 * Tạo slug Tiếng Anh ASCII sạch từ mô tả ảnh để gắn vào tên file.
 */
export function slugifyDescription(desc: string): string {
  return translateDescriptionToEnglishSlug(desc);
}

/**
 * Tạo tên file ảnh Tiếng Anh sạch có đánh số thứ tự 3 chữ số (VD: 001_Property_exterior.jpg).
 */
export function buildImageFileName(
  index: number,
  description: string,
  ext = '.jpg',
): string {
  const padded = String(index).padStart(3, '0');
  const slug = slugifyDescription(description);
  const cleanExt = ext.startsWith('.') ? ext : `.${ext}`;
  return slug ? `${padded}_${slug}${cleanExt}` : `${padded}${cleanExt}`;
}

/**
 * Chuẩn hóa hậu tố + đuôi cho công thức đổi tên hàng loạt (VD: _ai.jpg).
 */
export function sanitizeRenameSuffix(rawSuffix?: string): string {
  const cleaned = (rawSuffix || '_ai.jpg')
    .normalize('NFC')
    .replace(/[<>:"/\\|?*]+/g, '')
    .trim();

  if (!cleaned) return '_ai.jpg';
  if (/\.(jpe?g)$/i.test(cleaned)) {
    return cleaned;
  }
  return `${cleaned.replace(/\.+$/, '')}.jpg`;
}

/**
 * Tạo tên file chuẩn [TênFolderKhôngKhoảngTrắng][KýTựNối][Số][HậuTố] (VD: LivingArea1_ai.jpg).
 */
export function buildAutoRenamedFileName(
  folderName: string,
  indexZeroBased: number,
  config: AutoRenameConfig,
  overrideExt?: string,
): string {
  const cleanEnglishBase = sanitizeFolderName(folderName)
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '');
  const baseName = cleanEnglishBase || 'Image';

  const startNum = Number.isFinite(Number(config.startNumber))
    ? Math.max(0, Math.floor(Number(config.startNumber)))
    : 1;
  const num = startNum + indexZeroBased;
  const pad = config.padLength === 2 ? 2 : config.padLength === 3 ? 3 : 1;
  const numStr = pad > 1 ? String(num).padStart(pad, '0') : String(num);
  const separator = config.separator ?? '';
  let suffix = sanitizeRenameSuffix(config.suffix);

  if (overrideExt && overrideExt !== '.jpg' && overrideExt !== '.jpeg') {
    suffix = suffix.replace(/\.(jpe?g)$/i, overrideExt);
  }

  return `${baseName}${separator}${numStr}${suffix}`;
}

/**
 * Kiểm tra xem tên tab có phải là tab "All Photos" / "Tất cả ảnh" hay không.
 */
export function isAllPhotosCategory(categoryName: string): boolean {
  const lower = (categoryName || '').normalize('NFC').trim().toLowerCase();
  return (
    lower === 'all photos' ||
    lower === 'all images' ||
    lower === 'tất cả ảnh' ||
    lower.includes('all photos') ||
    lower.includes('tất cả ảnh')
  );
}
