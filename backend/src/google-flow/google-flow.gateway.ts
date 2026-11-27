import {
  MessageBody,
  OnGatewayConnection,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import {
  AskResolutionFallbackPayload,
  CdpStatusResponse,
  FlowFallbackRecord,
  FlowGlobalState,
  FlowLogEntry,
  FlowTaskState,
  ReplyResolutionFallbackPayload,
} from './google-flow.types';

@WebSocketGateway({
  namespace: '/google-flow',
  cors: {
    origin: '*',
  },
})
export class GoogleFlowGateway implements OnGatewayConnection {
  @WebSocketServer()
  server: Server;

  private stateProvider?: () => FlowGlobalState;
  private replyFallbackHandler?: (
    payload: ReplyResolutionFallbackPayload,
  ) => void;

  registerStateProvider(provider: () => FlowGlobalState) {
    this.stateProvider = provider;
  }

  registerFallbackReplyHandler(
    handler: (payload: ReplyResolutionFallbackPayload) => void,
  ) {
    this.replyFallbackHandler = handler;
  }

  handleConnection(client: Socket) {
    if (this.stateProvider) {
      client.emit('flow:sync', this.stateProvider());
    }
  }

  @SubscribeMessage('task2:reply-resolution-fallback')
  handleReplyResolutionFallback(
    @MessageBody() payload: ReplyResolutionFallbackPayload,
  ) {
    if (this.replyFallbackHandler) {
      this.replyFallbackHandler(payload);
    }
    return { received: true };
  }

  emitCdp(cdp: CdpStatusResponse) {
    this.server?.emit('flow:cdp', cdp);
  }

  emitTask1(task1: FlowTaskState) {
    this.server?.emit('flow:task1', task1);
  }

  emitTask2(task2: FlowTaskState) {
    this.server?.emit('flow:task2', task2);
  }

  emitLog(entry: FlowLogEntry) {
    this.server?.emit('flow:log', entry);
  }

  emitAskResolutionFallback(payload: AskResolutionFallbackPayload | null) {
    this.server?.emit('task2:ask-resolution-fallback', payload);
  }

  emitFallbackRecords(records: FlowFallbackRecord[]) {
    this.server?.emit('flow:fallback-records', records);
  }

  emitComplete(payload: {
    task: 'task1' | 'task2';
    title: string;
    message: string;
    state: FlowTaskState;
  }) {
    this.server?.emit('flow:complete', payload);
  }
}
