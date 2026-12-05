import { Server } from 'socket.io';
import {
  OnGatewayConnection,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Socket } from 'socket.io';
import {
  OvernightLogEntry,
  OvernightSyncPayload,
} from './overnight-mode.types';

@WebSocketGateway({
  namespace: '/overnight-mode',
  cors: { origin: '*' },
  pingTimeout: 60000,
})
export class OvernightModeGateway implements OnGatewayConnection {
  @WebSocketServer()
  server!: Server;

  private syncProvider?: () => OvernightSyncPayload;

  registerSyncProvider(provider: () => OvernightSyncPayload): void {
    this.syncProvider = provider;
  }

  handleConnection(client: Socket): void {
    if (this.syncProvider) {
      client.emit('overnight:sync', this.syncProvider());
    }
  }

  emitSync(payload: OvernightSyncPayload): void {
    if (this.server) {
      this.server.emit('overnight:sync', payload);
    }
  }

  emitLog(entry: OvernightLogEntry): void {
    if (this.server) {
      this.server.emit('overnight:log', entry);
    }
  }
}
