import { WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { Server } from 'socket.io';
import { SceneClassifyProgressEvent } from './scene-classifier.types';

@WebSocketGateway({
  namespace: '/scene-classifier',
  cors: {
    origin: '*',
  },
  maxHttpBufferSize: 5e7,
  pingTimeout: 60000,
})
export class SceneClassifierGateway {
  @WebSocketServer()
  server!: Server;

  emitProgress(event: SceneClassifyProgressEvent) {
    this.server?.emit('classify:progress', event);
  }
}
