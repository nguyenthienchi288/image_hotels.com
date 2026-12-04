import {
  OnGatewayConnection,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { JobState, LogEntry, TabProgress } from './scraper.types';

@WebSocketGateway({
  cors: {
    origin: '*',
  },
  maxHttpBufferSize: 5e7,
  pingTimeout: 60000,
})
export class ScraperGateway implements OnGatewayConnection {
  @WebSocketServer()
  server: Server;

  private stateProvider?: () => JobState | null;

  registerStateProvider(provider: () => JobState | null) {
    this.stateProvider = provider;
  }

  handleConnection(client: Socket) {
    if (this.stateProvider) {
      const current = this.stateProvider();
      if (current) {
        client.emit('job:sync', current);
      }
    }
  }

  emitStatus(payload: Partial<JobState>) {
    this.server?.emit('job:status', payload);
  }

  emitLog(entry: LogEntry) {
    this.server?.emit('job:log', entry);
  }

  emitTabs(tabs: TabProgress[]) {
    this.server?.emit('job:tabs', tabs);
  }

  emitProgress(payload: {
    tabIndex: number;
    tab: TabProgress;
    totalImages: number;
    downloadedImages: number;
    failedImages: number;
  }) {
    this.server?.emit('job:progress', payload);
  }

  emitComplete(job: JobState) {
    this.server?.emit('job:complete', job);
  }

  emitError(payload: { message: string; job?: JobState }) {
    this.server?.emit('job:error', payload);
  }
}
