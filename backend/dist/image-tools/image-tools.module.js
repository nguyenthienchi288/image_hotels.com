"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ImageToolsModule = void 0;
const common_1 = require("@nestjs/common");
const image_tools_controller_1 = require("./image-tools.controller");
const image_tools_service_1 = require("./image-tools.service");
let ImageToolsModule = class ImageToolsModule {
};
exports.ImageToolsModule = ImageToolsModule;
exports.ImageToolsModule = ImageToolsModule = __decorate([
    (0, common_1.Module)({
        controllers: [image_tools_controller_1.ImageToolsController],
        providers: [image_tools_service_1.ImageToolsService],
    })
], ImageToolsModule);
//# sourceMappingURL=image-tools.module.js.map