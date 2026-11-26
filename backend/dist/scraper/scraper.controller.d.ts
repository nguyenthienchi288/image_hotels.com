import { Response } from 'express';
import { ScraperService } from './scraper.service';
import { StartScrapeDto } from './scraper.types';
export declare class ScraperController {
    private readonly scraperService;
    constructor(scraperService: ScraperService);
    start(body: StartScrapeDto): Promise<import("./scraper.types").JobState>;
    stop(): Promise<{
        stopped: boolean;
        message: string;
    }>;
    continueAfterVerification(): Promise<{
        resumed: boolean;
        message: string;
    }>;
    getStatus(): import("./scraper.types").JobState | {
        status: "idle";
        step: string;
        tabs: any[];
        logs: any[];
        totalImages: number;
        downloadedImages: number;
        failedImages: number;
    };
    downloadZip(jobId: string, tabFolder: string | undefined, res: Response): Promise<void>;
    openFolder(body: {
        jobId?: string;
    }): Promise<{
        opened: boolean;
        path: string;
    }>;
}
