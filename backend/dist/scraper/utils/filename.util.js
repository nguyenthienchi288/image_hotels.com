"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.sanitizeFolderName = sanitizeFolderName;
exports.slugifyDescription = slugifyDescription;
exports.buildImageFileName = buildImageFileName;
exports.sanitizeRenameSuffix = sanitizeRenameSuffix;
exports.buildAutoRenamedFileName = buildAutoRenamedFileName;
exports.isAllPhotosCategory = isAllPhotosCategory;
const english_util_1 = require("./english.util");
function sanitizeFolderName(name) {
    const normalized = (name || '')
        .normalize('NFC')
        .replace(/[/\\:*?"<>|]+/g, ' - ')
        .replace(/\s+/g, ' ')
        .replace(/^[\s.]+|[\s.]+$/g, '');
    return normalized || 'Other';
}
function slugifyDescription(desc) {
    return (0, english_util_1.translateDescriptionToEnglishSlug)(desc);
}
function buildImageFileName(index, description, ext = '.jpg') {
    const padded = String(index).padStart(3, '0');
    const slug = slugifyDescription(description);
    const cleanExt = ext.startsWith('.') ? ext : `.${ext}`;
    return slug ? `${padded}_${slug}${cleanExt}` : `${padded}${cleanExt}`;
}
function sanitizeRenameSuffix(rawSuffix) {
    const cleaned = (rawSuffix || '_ai.jpg')
        .normalize('NFC')
        .replace(/[<>:"/\\|?*]+/g, '')
        .trim();
    if (!cleaned)
        return '_ai.jpg';
    if (/\.(jpe?g)$/i.test(cleaned)) {
        return cleaned;
    }
    return `${cleaned.replace(/\.+$/, '')}.jpg`;
}
function buildAutoRenamedFileName(folderName, indexZeroBased, config, overrideExt) {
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
function isAllPhotosCategory(categoryName) {
    const lower = (categoryName || '').normalize('NFC').trim().toLowerCase();
    return (lower === 'all photos' ||
        lower === 'all images' ||
        lower === 'tất cả ảnh' ||
        lower.includes('all photos') ||
        lower.includes('tất cả ảnh'));
}
//# sourceMappingURL=filename.util.js.map