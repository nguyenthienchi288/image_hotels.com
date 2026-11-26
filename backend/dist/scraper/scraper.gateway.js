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
Object.defineProperty(exports, "__esModule", { value: true });
exports.ScraperGateway = void 0;
const websockets_1 = require("@nestjs/websockets");
const socket_io_1 = require("socket.io");
let ScraperGateway = class ScraperGateway {
    registerStateProvider(provider) {
        this.stateProvider = provider;
    }
    handleConnection(client) {
        if (this.stateProvider) {
            const current = this.stateProvider();
            if (current) {
                client.emit('job:sync', current);
            }
        }
    }
    emitStatus(payload) {
        this.server?.emit('job:status', payload);
    }
    emitLog(entry) {
        this.server?.emit('job:log', entry);
    }
    emitTabs(tabs) {
        this.server?.emit('job:tabs', tabs);
    }
    emitProgress(payload) {
        this.server?.emit('job:progress', payload);
    }
    emitComplete(job) {
        this.server?.emit('job:complete', job);
    }
    emitError(payload) {
        this.server?.emit('job:error', payload);
    }
};
exports.ScraperGateway = ScraperGateway;
__decorate([
    (0, websockets_1.WebSocketServer)(),
    __metadata("design:type", socket_io_1.Server)
], ScraperGateway.prototype, "server", void 0);
exports.ScraperGateway = ScraperGateway = __decorate([
    (0, websockets_1.WebSocketGateway)({
        cors: {
            origin: '*',
        },
    })
], ScraperGateway);
//# sourceMappingURL=scraper.gateway.js.map