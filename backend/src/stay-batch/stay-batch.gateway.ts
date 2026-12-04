import {
  OnGatewayConnection,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { LogEntry } from '../scraper/scraper.types';
import {
  BatchLinkItemState,
  StayBatchJobState,
  UnifiedFolderProgress,
} from './stay-batch.types';

@WebSocketGateway({
  namespace: '/stay-batch',
  cors: {
    origin: '*',
  },
  maxHttpBufferSize: 5e7,
  pingTimeout: 60000,
})
export class StayBatchGateway implements OnGatewayConnection {
  @WebSocketServer()
  server!: Server;

  private stateProvider?: () => StayBatchJobState | null;

  registerStateProvider(provider: () => StayBatchJobState | null) {
    this.stateProvider = provider;
  }

  handleConnection(client: Socket) {
    if (this.stateProvider) {
      const current = this.stateProvider();
      if (current) {
        client.emit('batch:sync', current);
      }
    }
  }

  emitStatus(state: StayBatchJobState) {
    this.server?.emit('batch:status', state);
  }

  emitLog(entry: LogEntry) {
    this.server?.emit('batch:log', entry);
  }

  emitProgress(payload: {
    step: string;
    rootFolder: string;
    outputPath: string;
    currentLinkIndex: number;
    completedLinks: number;
    failedLinks: number;
    totalImages: number;
    downloadedImages: number;
    failedImages: number;
    skippedDuplicates: number;
    links: BatchLinkItemState[];
    folders: UnifiedFolderProgress[];
  }) {
    this.server?.emit('batch:progress', payload);
  }

  emitComplete(state: StayBatchJobState) {
    this.server?.emit('batch:complete', state);
  }

  emitError(message: string, state?: StayBatchJobState) {
    this.server?.emit('batch:error', { message, batch: state });
  }
}
