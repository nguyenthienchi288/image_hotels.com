import {
  OnGatewayConnection,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import {
  YanoljaGroupProgress,
  YanoljaJobState,
  YanoljaLogEntry,
} from './yanolja.types';

@WebSocketGateway({
  namespace: '/yanolja',
  cors: {
    origin: '*',
  },
  maxHttpBufferSize: 5e7,
  pingTimeout: 60000,
})
export class YanoljaGateway implements OnGatewayConnection {
  @WebSocketServer()
  server: Server;

  private stateProvider?: () => YanoljaJobState | null;

  registerStateProvider(provider: () => YanoljaJobState | null) {
    this.stateProvider = provider;
  }

  handleConnection(client: Socket) {
    if (this.stateProvider) {
      const state = this.stateProvider();
      if (state) {
        client.emit('yanolja:sync', state);
      }
    }
  }

  emitStatus(job: YanoljaJobState) {
    this.server?.emit('yanolja:status', job);
  }

  emitLog(entry: YanoljaLogEntry) {
    this.server?.emit('yanolja:log', entry);
  }

  emitGroups(groups: YanoljaGroupProgress[]) {
    this.server?.emit('yanolja:groups', groups);
  }

  emitProgress(payload: {
    groupIndex: number;
    group: YanoljaGroupProgress;
    totalImages: number;
    downloadedImages: number;
    failedImages: number;
    totalBytes: number;
  }) {
    this.server?.emit('yanolja:progress', payload);
  }

  emitComplete(job: YanoljaJobState) {
    this.server?.emit('yanolja:complete', job);
  }

  emitError(message: string, job?: YanoljaJobState) {
    this.server?.emit('yanolja:error', { message, job });
  }
}
