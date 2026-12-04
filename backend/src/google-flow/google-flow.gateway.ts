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
  Task2DownloadMode,
} from './google-flow.types';
import {
  NanoBananaJobState,
  NanoBananaLogEntry,
} from './nano-banana-api.types';
import {
  MultiStationLogEntry,
  MultiStationState,
} from './multi-folder-ultra.types';

@WebSocketGateway({
  namespace: '/google-flow',
  cors: {
    origin: '*',
  },
  maxHttpBufferSize: 5e7,
  pingTimeout: 60000,
})
export class GoogleFlowGateway implements OnGatewayConnection {
  @WebSocketServer()
  server: Server;

  private stateProvider?: () => FlowGlobalState;
  private replyFallbackHandler?: (
    payload: ReplyResolutionFallbackPayload,
  ) => void;
  private setModeHandler?: (
    mode: Task2DownloadMode,
  ) => { downloadMode: Task2DownloadMode };
  private apiStudioStateProvider?: () => NanoBananaJobState;
  private multiStationStateProvider?: () => MultiStationState;

  registerStateProvider(provider: () => FlowGlobalState) {
    this.stateProvider = provider;
  }

  registerApiStudioStateProvider(provider: () => NanoBananaJobState) {
    this.apiStudioStateProvider = provider;
  }

  registerMultiStationStateProvider(provider: () => MultiStationState) {
    this.multiStationStateProvider = provider;
  }

  registerFallbackReplyHandler(
    handler: (payload: ReplyResolutionFallbackPayload) => void,
  ) {
    this.replyFallbackHandler = handler;
  }

  registerSetModeHandler(
    handler: (mode: Task2DownloadMode) => { downloadMode: Task2DownloadMode },
  ) {
    this.setModeHandler = handler;
  }

  handleConnection(client: Socket) {
    if (this.stateProvider) {
      client.emit('flow:sync', this.stateProvider());
    }
    if (this.apiStudioStateProvider) {
      client.emit('api-studio:sync', this.apiStudioStateProvider());
    }
    if (this.multiStationStateProvider) {
      client.emit('multi-station:sync', this.multiStationStateProvider());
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

  @SubscribeMessage('task2:set-mode')
  handleTask2SetMode(@MessageBody() payload: { mode?: Task2DownloadMode }) {
    if (
      this.setModeHandler &&
      (payload?.mode === 'fast_continue' || payload?.mode === 'wait_complete')
    ) {
      const res = this.setModeHandler(payload.mode);
      return { ok: true, downloadMode: res.downloadMode };
    }
    return { ok: false };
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

  emitApiStudioState(state: NanoBananaJobState) {
    this.server?.emit('api-studio:state', state);
  }

  emitApiStudioLog(entry: NanoBananaLogEntry) {
    this.server?.emit('api-studio:log', entry);
  }

  emitMultiStationState(state: MultiStationState) {
    this.server?.emit('multi-station:state', state);
  }

  emitMultiStationLog(entry: MultiStationLogEntry) {
    this.server?.emit('multi-station:log', entry);
  }
}
