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

  registerStateProvider(provider: () => AgodaSorterSyncPayload) {
    this.syncProvider = provider;
  }

  handleConnection(client: Socket) {
    if (this.syncProvider) {
      client.emit('agoda-sorter:sync', this.syncProvider());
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
}
