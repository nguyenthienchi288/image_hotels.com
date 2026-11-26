import { ScraperGateway } from './scraper.gateway';
import { JobState, StartScrapeDto } from './scraper.types';
export declare class ScraperService {
    private readonly gateway;
    private readonly logger;
    readonly downloadsRoot: string;
    private readonly chromeProfileDir;
    private currentJob;
    private jobHistory;
    private activeContext;
    private abortController;
    private manualResumeResolver;
    constructor(gateway: ScraperGateway);
    getCurrentJob(): JobState | null;
    getJobById(jobId: string): JobState | null;
    startJob(dto: StartScrapeDto): Promise<JobState>;
    confirmVerificationDone(): {
        resumed: boolean;
        message: string;
    };
    stopJob(): Promise<{
        stopped: boolean;
        message: string;
    }>;
    private validateUrl;
    private formatTime;
    private addLog;
    private updateStep;
    private launchPersistentBrowser;
    private waitForOverviewOrManualVerification;
    private runPipeline;
    private openPhotoGalleryDialog;
    private extractTabsFromApolloState;
    private walkTabsVisually;
    private scrollSheetAndCollectImages;
}
