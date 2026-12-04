import {
  OnGatewayConnection,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import {
  NaverMapCdpStatus,
  NaverMapJobState,
  NaverMapLogEntry,
  NaverMapPlace,
  NaverMapSyncPayload,
} from './naver-map.types';

@WebSocketGateway({
  namespace: '/naver-map',
  cors: { origin: '*' },
  maxHttpBufferSize: 5e7,
  pingTimeout: 60000,
})
export class NaverMapGateway implements OnGatewayConnection {
  @WebSocketServer()
  server!: Server;

  private stateProvider?: () => NaverMapSyncPayload;

  registerStateProvider(provider: () => NaverMapSyncPayload) {
    this.stateProvider = provider;
  }

  handleConnection(client: Socket) {
    if (this.stateProvider) {
      client.emit('naver-map:sync', this.stateProvider());
    }
  }

  emitStatus(state: NaverMapJobState) {
    this.server.emit('naver-map:status', state);
    this.server.emit('progress', state);
  }

  emitLog(entry: NaverMapLogEntry) {
    this.server.emit('naver-map:log', entry);
    this.server.emit('log', entry);
  }

  emitPlace(place: NaverMapPlace) {
    this.server.emit('naver-map:place', place);
    this.server.emit('place_scraped', place);
  }

  emitComplete(state: NaverMapJobState) {
    this.server.emit('naver-map:complete', state);
  }

  emitError(payload: { message: string }) {
    this.server.emit('naver-map:error', payload);
  }

  emitCdp(cdp: NaverMapCdpStatus) {
    this.server.emit('naver-map:cdp', cdp);
  }
}
