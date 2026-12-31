import type { ChatRequest, ChatResponse } from 'ollama';
import type { App } from '@slack/bolt';

export interface ImageAttachment {
  mimeType: string;
  data: string;
}

export interface TextFileAttachment {
  name: string;
  mimeType: string;
  content: string;
  truncated?: boolean;
}

export type ChatRole = 'system' | 'user' | 'assistant';

export interface ChatMessage {
  role: ChatRole;
  content: string;
  images?: ImageAttachment[];
}

export type DeltaHandler = (delta: string) => void | Promise<unknown>;

export interface ChatResult {
  text: string;
}

export interface HandledReply {
  text: string;
  streamed: boolean;
}

export interface ChatAdapter {
  backend?: string;
  model?: string;
  chat(params: { messages: ChatMessage[] }): Promise<ChatResult>;
  chatStream?(params: { messages: ChatMessage[]; onDelta: DeltaHandler }): Promise<ChatResult>;
}

export interface StreamingChatAdapter extends ChatAdapter {
  chatStream(params: { messages: ChatMessage[]; onDelta: DeltaHandler }): Promise<ChatResult>;
}

export interface ConvoStore {
  get(key: string): Promise<ChatMessage[] | undefined>;
  set(key: string, value: ChatMessage[]): Promise<unknown>;
  delete(key: string): Promise<boolean>;
  disconnect?(): Promise<unknown>;
}

export interface OllamaChatResponse {
  message?: {
    role?: string;
    content?: string;
  };
}

export interface OllamaClientLike {
  chat(
    request: ChatRequest & { stream: true }
  ): Promise<AsyncIterable<OllamaChatResponse | ChatResponse>>;
  chat(request: ChatRequest & { stream?: false }): Promise<OllamaChatResponse | ChatResponse>;
}

export interface GeminiContentPart {
  text?: string;
  inlineData?: {
    mimeType?: string;
    data?: string;
  };
}

export interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiContentPart[];
}

export interface GeminiGenerateContentRequest {
  model: string;
  contents: string | GeminiContent[];
  config?: {
    systemInstruction?: string;
  };
}

export interface GeminiGenerateContentResponse {
  text?: string;
  candidates?: Array<{
    content?: {
      parts?: GeminiContentPart[];
    };
  }>;
}

export interface GeminiClientLike {
  models: {
    generateContent(request: GeminiGenerateContentRequest): Promise<GeminiGenerateContentResponse>;
    generateContentStream?(
      request: GeminiGenerateContentRequest
    ): Promise<AsyncIterable<GeminiGenerateContentResponse>>;
  };
}

export interface SlackFile {
  id?: string;
  name?: string;
  title?: string;
  mimetype?: string;
  filetype?: string;
  size?: number;
  url_private?: string;
}

export interface IncomingSlackMessage {
  text?: string;
  user?: string;
  channel?: string;
  channel_type?: string;
  ts?: string;
  thread_ts?: string;
  subtype?: string;
  bot_id?: string;
  bot_profile?: unknown;
  edited?: unknown;
  files?: SlackFile[];
  images?: ImageAttachment[];
  textFiles?: TextFileAttachment[];
}

export interface SlackStreamer {
  ts?: string;
  append(args: { markdown_text: string }): Promise<unknown>;
  stop(args?: { markdown_text?: string }): Promise<unknown>;
}

export type StreamFactory = () => SlackStreamer;

export interface StreamSink {
  readonly active: boolean;
  push(delta: string): Promise<void>;
  finish(trailer?: string): Promise<boolean>;
}

export type SayPayload =
  | string
  | {
      text?: string;
      blocks?: unknown[];
      attachments?: unknown[];
      thread_ts?: string;
      [key: string]: unknown;
    };

export type SayFn = (payload: SayPayload) => Promise<unknown>;

export interface SlackUserInfo {
  real_name?: string;
  profile?: {
    display_name?: string;
  };
}

export interface SlackThreadMessage {
  ts?: string;
  user?: string;
  bot_id?: string;
  username?: string;
  bot_profile?: {
    name?: string;
  };
  subtype?: string;
  text?: string;
}

export interface ThreadContext {
  transcript: string;
  truncated: boolean;
  messageCount: number;
  speakerName: string;
  resolveText: (text: string) => Promise<string>;
}

export interface SlackChatClient {
  postMessage(args: {
    channel: string;
    text: string;
    thread_ts?: string;
  }): Promise<{ ts?: string; channel?: string }>;
  update(args: { channel: string; ts: string; text: string }): Promise<unknown>;
}

export interface SlackSummaryClient {
  conversations: {
    replies(args: { channel: string; ts: string; limit?: number; cursor?: string }): Promise<{
      messages?: SlackThreadMessage[];
      has_more?: boolean;
      response_metadata?: {
        next_cursor?: string;
      };
    }>;
  };
  users: {
    info(args: { token?: string; user: string }): Promise<{
      user?: SlackUserInfo;
    }>;
  };
  chat?: SlackChatClient;
  chatStream?: (args: {
    channel: string;
    thread_ts?: string;
    recipient_team_id?: string;
    recipient_user_id?: string;
    buffer_size?: number;
  }) => SlackStreamer;
}

export interface SlackContext {
  botUserId?: string;
  teamId?: string;
  enterpriseId?: string;
  userId?: string;
}

export interface SlackReactionClient {
  reactions: {
    add(args: { channel: string; timestamp: string; name: string }): Promise<unknown>;
    remove(args: { channel: string; timestamp: string; name: string }): Promise<unknown>;
  };
  users?: {
    info(args: { token?: string; user: string }): Promise<{
      user?: SlackUserInfo;
    }>;
  };
}

export interface KeyValueStore {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown, ttl?: number): Promise<unknown>;
  delete(key: string): Promise<boolean>;
  disconnect?(): Promise<unknown>;
}

export interface SlackActionArgs {
  ack: () => Promise<void>;
  action: {
    action_id?: string;
    value?: string;
  };
  body: {
    user?: { id?: string };
    channel?: { id?: string };
    message?: { ts?: string; thread_ts?: string };
  };
  respond: (payload: SlackRespondPayload) => Promise<unknown>;
  client: {
    chat?: {
      postMessage(args: Record<string, unknown>): Promise<unknown>;
      update(args: Record<string, unknown>): Promise<unknown>;
    };
  };
}

export interface SlackHomeView {
  type: 'home';
  blocks: Array<Record<string, unknown>>;
}

export interface SlackViewsClient {
  views: {
    publish(args: { user_id: string; view: SlackHomeView }): Promise<unknown>;
  };
}

export interface AppHomeOpenedEvent {
  user?: string;
  tab?: string;
}

export interface AppHomeOpenedArgs {
  event: AppHomeOpenedEvent;
  client: SlackViewsClient;
}

export interface BlockActionBody {
  user?: {
    id?: string;
  };
}

export interface BlockActionArgs {
  ack: () => Promise<void>;
  body: BlockActionBody;
  client: SlackViewsClient;
}

export interface SlackAppLike {
  client: SlackReactionClient | App['client'];
  message(...args: unknown[]): void;
  command(name: string | RegExp, ...listeners: unknown[]): void;
  event(eventName: string | RegExp, ...listeners: unknown[]): void;
  action(actionId: string | RegExp, ...listeners: unknown[]): void;
  start(port: number | string): Promise<unknown>;
  stop(...args: unknown[]): Promise<unknown>;
}

export interface SlackCommandPayload {
  text?: string;
  channel_id: string;
  user_id: string;
}

export interface SlackRespondPayload {
  text: string;
  blocks?: unknown[];
  attachments?: unknown[];
  response_type?: 'ephemeral' | 'in_channel';
  replace_original?: boolean;
}

export interface SlackFileUploadClient {
  files: {
    uploadV2(args: {
      token?: string;
      channel_id: string;
      file: Buffer;
      filename: string;
      title: string;
      initial_comment: string;
      alt_text: string;
    }): Promise<unknown>;
  };
  chat?: {
    postMessage(args: Record<string, unknown>): Promise<unknown>;
    update(args: Record<string, unknown>): Promise<unknown>;
  };
}

export interface RetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  shouldRetry?: (err: unknown) => boolean;
  sleep?: (ms: number) => Promise<unknown>;
}

export interface CircuitBreakerLike {
  execute<T>(fn: () => Promise<T>): Promise<T>;
}

export interface AppDeps {
  app: SlackAppLike;
  chat: ChatAdapter;
  convoStore: ConvoStore;
  triviaStore?: KeyValueStore;
  geminiClient: GeminiClientLike | null;
  geminiImageModel: string;
  imageBreaker?: CircuitBreakerLike;
  botName: string | undefined;
  botToken: string | undefined;
  streamReplies: boolean;
  memoryTtlHours?: number;
  healthPort?: number;
}

export type DepsOverrides = Partial<AppDeps>;

export type FetchLike = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal }
) => Promise<{ ok?: boolean; status?: number; text(): Promise<string> }>;

export interface MessageHandlerArgs {
  message?: IncomingSlackMessage;
  say: SayFn;
  sayStream?: (args?: { buffer_size?: number }) => SlackStreamer;
  client: SlackSummaryClient;
  context: SlackContext;
}

export interface CommandHandlerArgs {
  command: SlackCommandPayload;
  ack: () => Promise<void>;
  respond: (payload: SlackRespondPayload) => Promise<unknown>;
  client: SlackFileUploadClient;
}
