import { OnGatewayConnection } from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { JobState, LogEntry, TabProgress } from './scraper.types';
export declare class ScraperGateway implements OnGatewayConnection {
    server: Server;
    private stateProvider?;
    registerStateProvider(provider: () => JobState | null): void;
    handleConnection(client: Socket): void;
    emitStatus(payload: Partial<JobState>): void;
    emitLog(entry: LogEntry): void;
    emitTabs(tabs: TabProgress[]): void;
    emitProgress(payload: {
        tabIndex: number;
        tab: TabProgress;
        totalImages: number;
        downloadedImages: number;
        failedImages: number;
    }): void;
    emitComplete(job: JobState): void;
    emitError(payload: {
        message: string;
        job?: JobState;
    }): void;
}
