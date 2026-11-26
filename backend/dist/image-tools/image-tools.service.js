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
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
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
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ImageToolsService = void 0;
const common_1 = require("@nestjs/common");
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const sharp_1 = __importDefault(require("sharp"));
let ImageToolsService = class ImageToolsService {
    constructor() {
        this.downloadsRoot = path.resolve(process.cwd(), 'downloads');
        this.imageExtensions = new Set([
            '.jpg',
            '.jpeg',
            '.png',
            '.webp',
            '.avif',
            '.jfif',
            '.bmp',
            '.gif',
            '.svg',
            '.ico',
            '.tif',
            '.tiff',
            '.heic',
            '.heif',
        ]);
        fs.mkdirSync(this.downloadsRoot, { recursive: true });
    }
    async convertBufferToJpg(buffer, quality = 90) {
        if (!buffer || buffer.length === 0) {
            throw new common_1.BadRequestException('File ảnh trống.');
        }
        const safeQuality = Math.min(100, Math.max(10, Math.round(quality || 90)));
        try {
            return await (0, sharp_1.default)(buffer)
                .rotate()
                .flatten({ background: '#ffffff' })
                .jpeg({ quality: safeQuality, mozjpeg: true })
                .toBuffer();
        }
        catch (err) {
            throw new common_1.BadRequestException(`Không thể giải mã/chuyển đổi ảnh: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    async listDownloadedHotels() {
        await fs.promises.mkdir(this.downloadsRoot, { recursive: true });
        const entries = await fs.promises.readdir(this.downloadsRoot, {
            withFileTypes: true,
        });
        const summaries = [];
        for (const entry of entries) {
            if (!entry.isDirectory() || entry.name.startsWith('.'))
                continue;
            const hotelDir = path.join(this.downloadsRoot, entry.name);
            const stat = await fs.promises.stat(hotelDir);
            const subEntries = await fs.promises.readdir(hotelDir, {
                withFileTypes: true,
            });
            let tabCount = 0;
            let imageCount = 0;
            for (const sub of subEntries) {
                if (sub.name.startsWith('.'))
                    continue;
                const subPath = path.join(hotelDir, sub.name);
                if (sub.isDirectory()) {
                    tabCount += 1;
                    const files = await this.walkFiles(subPath);
                    imageCount += files.filter((f) => this.imageExtensions.has(path.extname(f).toLowerCase())).length;
                }
                else if (sub.isFile() &&
                    this.imageExtensions.has(path.extname(sub.name).toLowerCase())) {
                    imageCount += 1;
                }
            }
            summaries.push({
                hotelFolder: entry.name,
                outputPath: hotelDir,
                tabCount,
                imageCount,
                updatedAt: stat.mtimeMs,
            });
        }
        return summaries.sort((a, b) => b.updatedAt - a.updatedAt);
    }
    async listHotelFiles(hotelFolder) {
        const hotelDir = this.resolveHotelDir(hotelFolder);
        const allFilePaths = await this.walkFiles(hotelDir);
        const files = [];
        for (const fullPath of allFilePaths) {
            const ext = path.extname(fullPath).toLowerCase();
            if (!this.imageExtensions.has(ext))
                continue;
            const relFromHotel = path
                .relative(hotelDir, fullPath)
                .split(path.sep)
                .join('/');
            const parts = relFromHotel.split('/');
            const fileName = parts[parts.length - 1];
            const subFolder = parts.length > 1 ? parts[parts.length - 2] : hotelFolder;
            const stat = await fs.promises.stat(fullPath);
            const encodedSegments = [hotelFolder, ...parts]
                .map((seg) => encodeURIComponent(seg))
                .join('/');
            files.push({
                relativePath: `${hotelFolder}/${relFromHotel}`,
                subFolder,
                fileName,
                sizeBytes: stat.size,
                localUrl: `/downloads/${encodedSegments}`,
            });
        }
        return {
            hotelFolder,
            outputPath: hotelDir,
            files,
        };
    }
    async applyRenameLocal(hotelFolder, operations) {
        const hotelDir = this.resolveHotelDir(hotelFolder);
        if (!Array.isArray(operations) || operations.length === 0) {
            throw new common_1.BadRequestException('Danh sách thao tác đổi tên trống.');
        }
        const validOps = [];
        let skippedCount = 0;
        const seenTargets = new Set();
        const stamp = Date.now();
        for (let i = 0; i < operations.length; i++) {
            const op = operations[i];
            const oldRel = this.stripHotelPrefix(op.oldRelativePath, hotelFolder);
            const newRel = this.stripHotelPrefix(op.newRelativePath, hotelFolder);
            const oldPath = this.resolveInside(hotelDir, oldRel);
            const newPath = this.resolveInside(hotelDir, newRel);
            if (!fs.existsSync(oldPath)) {
                throw new common_1.NotFoundException(`Không tìm thấy file nguồn: ${oldRel}`);
            }
            const targetKey = newPath.toLowerCase();
            if (seenTargets.has(targetKey)) {
                throw new common_1.BadRequestException(`Tên đích bị trùng lặp trong cùng thao tác: ${newRel}`);
            }
            seenTargets.add(targetKey);
            if (path.resolve(oldPath) === path.resolve(newPath)) {
                skippedCount += 1;
                continue;
            }
            const tmpName = `.__tmp_rename_${stamp}_${i}_${path.basename(oldPath)}`;
            const tmpPath = path.join(path.dirname(oldPath), tmpName);
            validOps.push({ oldPath, newPath, tmpPath });
        }
        const movedToTemp = [];
        try {
            for (const item of validOps) {
                await fs.promises.rename(item.oldPath, item.tmpPath);
                movedToTemp.push(item);
            }
            for (const item of movedToTemp) {
                await fs.promises.mkdir(path.dirname(item.newPath), { recursive: true });
                await fs.promises.rename(item.tmpPath, item.newPath);
            }
        }
        catch (err) {
            for (const item of movedToTemp) {
                if (fs.existsSync(item.tmpPath) && !fs.existsSync(item.oldPath)) {
                    await fs.promises.rename(item.tmpPath, item.oldPath).catch(() => undefined);
                }
            }
            throw err;
        }
        return {
            renamedCount: validOps.length,
            skippedCount,
            outputPath: hotelDir,
        };
    }
    resolveHotelDir(hotelFolder) {
        const clean = (hotelFolder || '').trim();
        if (!clean || clean.includes('/') || clean.includes('\\') || clean.includes('..')) {
            throw new common_1.BadRequestException('Tên thư mục khách sạn không hợp lệ.');
        }
        const resolved = path.resolve(this.downloadsRoot, clean);
        if (!resolved.startsWith(this.downloadsRoot + path.sep)) {
            throw new common_1.BadRequestException('Đường dẫn thư mục không hợp lệ.');
        }
        if (!fs.existsSync(resolved)) {
            throw new common_1.NotFoundException(`Không tìm thấy thư mục: ${clean}`);
        }
        return resolved;
    }
    stripHotelPrefix(relPath, hotelFolder) {
        const normalized = (relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
        const prefix = `${hotelFolder}/`;
        return normalized.startsWith(prefix)
            ? normalized.slice(prefix.length)
            : normalized;
    }
    resolveInside(baseDir, relPath) {
        if (!relPath || relPath.includes('..')) {
            throw new common_1.BadRequestException(`Đường dẫn không hợp lệ: ${relPath}`);
        }
        const resolved = path.resolve(baseDir, relPath);
        if (!resolved.startsWith(baseDir + path.sep)) {
            throw new common_1.BadRequestException(`Đường dẫn vượt ngoài thư mục cho phép: ${relPath}`);
        }
        return resolved;
    }
    async walkFiles(dir) {
        const entries = await fs.promises.readdir(dir, { withFileTypes: true });
        const results = [];
        for (const entry of entries) {
            if (entry.name.startsWith('.'))
                continue;
            const fullPath = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                const nested = await this.walkFiles(fullPath);
                results.push(...nested);
            }
            else if (entry.isFile()) {
                results.push(fullPath);
            }
        }
        return results;
    }
};
exports.ImageToolsService = ImageToolsService;
exports.ImageToolsService = ImageToolsService = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [])
], ImageToolsService);
//# sourceMappingURL=image-tools.service.js.map