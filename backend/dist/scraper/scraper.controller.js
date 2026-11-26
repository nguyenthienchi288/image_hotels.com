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
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ScraperController = void 0;
const common_1 = require("@nestjs/common");
const archiver_1 = __importDefault(require("archiver"));
const child_process_1 = require("child_process");
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const scraper_service_1 = require("./scraper.service");
let ScraperController = class ScraperController {
    constructor(scraperService) {
        this.scraperService = scraperService;
    }
    async start(body) {
        return this.scraperService.startJob(body);
    }
    async stop() {
        return this.scraperService.stopJob();
    }
    async continueAfterVerification() {
        return this.scraperService.confirmVerificationDone();
    }
    getStatus() {
        return (this.scraperService.getCurrentJob() || {
            status: 'idle',
            step: 'Sẵn sàng',
            tabs: [],
            logs: [],
            totalImages: 0,
            downloadedImages: 0,
            failedImages: 0,
        });
    }
    async downloadZip(jobId, tabFolder, res) {
        const job = this.scraperService.getJobById(jobId);
        if (!job || !job.outputPath) {
            throw new common_1.NotFoundException('Không tìm thấy dữ liệu tải xuống cho job này.');
        }
        const baseDir = path.resolve(job.outputPath);
        const rootResolved = path.resolve(this.scraperService.downloadsRoot);
        if (!baseDir.startsWith(rootResolved)) {
            throw new common_1.BadRequestException('Đường dẫn không hợp lệ.');
        }
        let sourceDir = baseDir;
        let zipInnerPrefix = job.hotelFolder;
        let downloadName = `${job.hotelFolder}.zip`;
        if (tabFolder) {
            const candidate = path.resolve(baseDir, tabFolder);
            if (!candidate.startsWith(baseDir + path.sep)) {
                throw new common_1.BadRequestException('Tên tab không hợp lệ.');
            }
            if (!fs.existsSync(candidate)) {
                throw new common_1.NotFoundException('Không tìm thấy thư mục tab yêu cầu.');
            }
            sourceDir = candidate;
            zipInnerPrefix = tabFolder;
            downloadName = `${job.hotelFolder} - ${tabFolder}.zip`;
        }
        if (!fs.existsSync(sourceDir)) {
            throw new common_1.NotFoundException('Thư mục lưu trữ không tồn tại.');
        }
        const asciiFallback = downloadName.replace(/[^\x20-\x7E]/g, '_');
        const encodedUtf8 = encodeURIComponent(downloadName);
        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Content-Disposition', `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`);
        const archive = (0, archiver_1.default)('zip', { zlib: { level: 6 } });
        archive.on('error', (err) => {
            if (!res.headersSent) {
                res.status(500).json({ message: err.message });
            }
            else {
                res.end();
            }
        });
        archive.pipe(res);
        archive.directory(sourceDir, zipInnerPrefix);
        await archive.finalize();
    }
    async openFolder(body) {
        const job = body?.jobId
            ? this.scraperService.getJobById(body.jobId)
            : this.scraperService.getCurrentJob();
        const targetDir = job?.outputPath
            ? path.resolve(job.outputPath)
            : path.resolve(this.scraperService.downloadsRoot);
        const rootResolved = path.resolve(this.scraperService.downloadsRoot);
        if (!targetDir.startsWith(rootResolved)) {
            throw new common_1.BadRequestException('Đường dẫn thư mục không hợp lệ.');
        }
        if (!fs.existsSync(targetDir)) {
            fs.mkdirSync(targetDir, { recursive: true });
        }
        if (process.platform === 'win32') {
            const child = (0, child_process_1.spawn)('explorer.exe', [targetDir], {
                detached: true,
                stdio: 'ignore',
            });
            child.unref();
        }
        return { opened: true, path: targetDir };
    }
};
exports.ScraperController = ScraperController;
__decorate([
    (0, common_1.Post)('start'),
    __param(0, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], ScraperController.prototype, "start", null);
__decorate([
    (0, common_1.Post)('stop'),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", []),
    __metadata("design:returntype", Promise)
], ScraperController.prototype, "stop", null);
__decorate([
    (0, common_1.Post)('continue'),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", []),
    __metadata("design:returntype", Promise)
], ScraperController.prototype, "continueAfterVerification", null);
__decorate([
    (0, common_1.Get)('status'),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", []),
    __metadata("design:returntype", void 0)
], ScraperController.prototype, "getStatus", null);
__decorate([
    (0, common_1.Get)('download-zip/:jobId'),
    __param(0, (0, common_1.Param)('jobId')),
    __param(1, (0, common_1.Query)('tab')),
    __param(2, (0, common_1.Res)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [String, String, Object]),
    __metadata("design:returntype", Promise)
], ScraperController.prototype, "downloadZip", null);
__decorate([
    (0, common_1.Post)('open-folder'),
    __param(0, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], ScraperController.prototype, "openFolder", null);
exports.ScraperController = ScraperController = __decorate([
    (0, common_1.Controller)('api/scraper'),
    __metadata("design:paramtypes", [scraper_service_1.ScraperService])
], ScraperController);
//# sourceMappingURL=scraper.controller.js.map