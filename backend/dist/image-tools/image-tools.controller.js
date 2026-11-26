"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ImageToolsController = void 0;
const common_1 = require("@nestjs/common");
const platform_express_1 = require("@nestjs/platform-express");
const image_tools_service_1 = require("./image-tools.service");
let ImageToolsController = class ImageToolsController {
    constructor(imageToolsService) {
        this.imageToolsService = imageToolsService;
    }
    async convertToJpg(file, qualityRaw, res) {
        if (!file || !file.buffer) {
            throw new common_1.BadRequestException('Thiếu file ảnh tải lên.');
        }
        const quality = qualityRaw ? Number(qualityRaw) : 90;
        const jpgBuffer = await this.imageToolsService.convertBufferToJpg(file.buffer, Number.isFinite(quality) ? quality : 90);
        res.setHeader('Content-Type', 'image/jpeg');
        res.setHeader('Content-Length', String(jpgBuffer.length));
        res.send(jpgBuffer);
    }
    async listDownloadsFolders() {
        return this.imageToolsService.listDownloadedHotels();
    }
    async getHotelFiles(hotelFolder) {
        return this.imageToolsService.listHotelFiles(hotelFolder);
    }
    async applyRenameLocal(body) {
        return this.imageToolsService.applyRenameLocal(body?.hotelFolder, body?.operations);
    }
};
exports.ImageToolsController = ImageToolsController;
__decorate([
    (0, common_1.Post)('convert-to-jpg'),
    (0, common_1.UseInterceptors)((0, platform_express_1.FileInterceptor)('file', {
        limits: { fileSize: 50 * 1024 * 1024 },
    })),
    __param(0, (0, common_1.UploadedFile)()),
    __param(1, (0, common_1.Body)('quality')),
    __param(2, (0, common_1.Res)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], ImageToolsController.prototype, "convertToJpg", null);
__decorate([
    (0, common_1.Get)('downloads-folders'),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", []),
    __metadata("design:returntype", Promise)
], ImageToolsController.prototype, "listDownloadsFolders", null);
__decorate([
    (0, common_1.Get)('hotel-files'),
    __param(0, (0, common_1.Query)('hotelFolder')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [String]),
    __metadata("design:returntype", Promise)
], ImageToolsController.prototype, "getHotelFiles", null);
__decorate([
    (0, common_1.Post)('apply-rename-local'),
    __param(0, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], ImageToolsController.prototype, "applyRenameLocal", null);
exports.ImageToolsController = ImageToolsController = __decorate([
    (0, common_1.Controller)('api/image-tools'),
    __metadata("design:paramtypes", [image_tools_service_1.ImageToolsService])
], ImageToolsController);
//# sourceMappingURL=image-tools.controller.js.map