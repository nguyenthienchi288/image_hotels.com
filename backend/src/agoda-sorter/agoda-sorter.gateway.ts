import {
  OnGatewayConnection,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import {
  AgodaCdpStatus,
  AgodaSorterLogEntry,
  AgodaSorterState,
  AgodaSorterSyncPayload,
} from './agoda-sorter.types';
import { BeddingAuditState } from './bedding-auditor.types';

@WebSocketGateway({
  namespace: '/agoda-sorter',
  cors: { origin: '*' },
  maxHttpBufferSize: 5e7,
  pingTimeout: 60000,
})
export class AgodaSorterGateway implements OnGatewayConnection {
  @WebSocketServer()
  server!: Server;

  private syncProvider?: () => AgodaSorterSyncPayload;
  private beddingAuditProvider?: () => BeddingAuditState;

  registerStateProvider(provider: () => AgodaSorterSyncPayload) {
    this.syncProvider = provider;
  }

  registerBeddingAuditProvider(provider: () => BeddingAuditState) {
    this.beddingAuditProvider = provider;
  }

  handleConnection(client: Socket) {
    if (this.syncProvider) {
      client.emit('agoda-sorter:sync', this.syncProvider());
    }
    if (this.beddingAuditProvider) {
      client.emit('agoda-sorter:bedding-sync', this.beddingAuditProvider());
    }
  }

  emitState(state: AgodaSorterState) {
    this.server.emit('agoda-sorter:state', state);
  }

  emitLog(entry: AgodaSorterLogEntry) {
    this.server.emit('agoda-sorter:log', entry);
  }

  emitCdp(cdp: AgodaCdpStatus) {
    this.server.emit('agoda-sorter:cdp', cdp);
  }

  emitBeddingState(state: BeddingAuditState) {
    this.server.emit('agoda-sorter:bedding-state', state);
  }

  emitBeddingLog(entry: AgodaSorterLogEntry) {
    this.server.emit('agoda-sorter:bedding-log', entry);
  }
}
