"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.runWithConcurrency = runWithConcurrency;
exports.normalizeImageUrl = normalizeImageUrl;
exports.resolveImageExt = resolveImageExt;
exports.downloadImageFile = downloadImageFile;
const axios_1 = __importDefault(require("axios"));
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const sharp_1 = __importDefault(require("sharp"));
const promises_1 = require("stream/promises");
async function runWithConcurrency(items, limit, worker) {
    const results = new Array(items.length);
    let nextIndex = 0;
    const workerCount = Math.max(1, Math.min(limit, items.length));
    const workers = Array.from({ length: workerCount }, async () => {
        while (true) {
            const current = nextIndex++;
            if (current >= items.length)
                break;
            results[current] = await worker(items[current], current);
        }
    });
    await Promise.all(workers);
    return results;
}
function normalizeImageUrl(rawUrl) {
    const trimmed = (rawUrl || '').trim();
    if (!trimmed)
        return '';
    if (trimmed.startsWith('//'))
        return `https:${trimmed}`;
    return trimmed;
}
function resolveImageExt(contentType, url) {
    const ct = (contentType || '').toLowerCase();
    if (ct.includes('png'))
        return '.png';
    if (ct.includes('webp'))
        return '.webp';
    if (ct.includes('avif'))
        return '.avif';
    if (ct.includes('jpeg') || ct.includes('jpg'))
        return '.jpg';
    if (url) {
        const clean = url.split('?')[0].toLowerCase();
        if (clean.endsWith('.png'))
            return '.png';
        if (clean.endsWith('.webp'))
            return '.webp';
        if (clean.endsWith('.jpeg') || clean.endsWith('.jpg'))
            return '.jpg';
    }
    return '.jpg';
}
async function downloadImageFile(rawUrl, destPath, signal, maxRetries = 2, options) {
    const url = normalizeImageUrl(rawUrl);
    if (!url || url.startsWith('data:')) {
        throw new Error('URL ảnh không hợp lệ hoặc là data URI');
    }
    await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
    const convertToJpg = options?.convertToJpg ?? false;
    const jpegQuality = options?.jpegQuality ?? 92;
    let lastError;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        if (signal?.aborted) {
            throw new Error('Đã hủy tiến trình tải');
        }
        try {
            const headers = {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
                Accept: convertToJpg
                    ? 'image/jpeg,image/png,image/webp,image/avif,image/*,*/*;q=0.8'
                    : 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
                Referer: 'https://vi.hotels.com/',
            };
            if (convertToJpg) {
                const response = await axios_1.default.get(url, {
                    responseType: 'arraybuffer',
                    timeout: 25000,
                    signal,
                    headers,
                    maxRedirects: 5,
                });
                const contentType = String(response.headers['content-type'] || '');
                if (contentType && !contentType.toLowerCase().startsWith('image/')) {
                    throw new Error(`Phản hồi không phải ảnh (${contentType})`);
                }
                const rawBuffer = Buffer.from(response.data);
                if (rawBuffer.length < 1024) {
                    throw new Error(`File ảnh quá nhỏ (${rawBuffer.length} bytes)`);
                }
                const metadata = await (0, sharp_1.default)(rawBuffer).metadata();
                const finalBuffer = metadata.format === 'jpeg'
                    ? rawBuffer
                    : await (0, sharp_1.default)(rawBuffer)
                        .rotate()
                        .flatten({ background: '#ffffff' })
                        .jpeg({ quality: jpegQuality, mozjpeg: true })
                        .toBuffer();
                await fs.promises.writeFile(destPath, finalBuffer);
                return { sizeBytes: finalBuffer.length, ext: '.jpg' };
            }
            const response = await axios_1.default.get(url, {
                responseType: 'stream',
                timeout: 25000,
                signal,
                headers,
                maxRedirects: 5,
            });
            const contentType = String(response.headers['content-type'] || '');
            if (contentType && !contentType.toLowerCase().startsWith('image/')) {
                if (typeof response.data?.destroy === 'function') {
                    response.data.destroy();
                }
                throw new Error(`Phản hồi không phải ảnh (${contentType})`);
            }
            const ext = resolveImageExt(contentType, url);
            await (0, promises_1.pipeline)(response.data, fs.createWriteStream(destPath));
            const stat = await fs.promises.stat(destPath);
            if (stat.size < 1024) {
                await fs.promises.unlink(destPath).catch(() => undefined);
                throw new Error(`File ảnh quá nhỏ (${stat.size} bytes)`);
            }
            return { sizeBytes: stat.size, ext };
        }
        catch (err) {
            lastError = err;
            await fs.promises.unlink(destPath).catch(() => undefined);
            if (attempt < maxRetries && !signal?.aborted) {
                await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
            }
        }
    }
    throw lastError instanceof Error
        ? lastError
        : new Error('Tải ảnh thất bại sau nhiều lần thử');
}
//# sourceMappingURL=downloader.util.js.map