import {
  createAssistantMessageEventStream,
  fauxAssistantMessage,
  fauxProvider,
  type AssistantMessage,
  type Provider,
  type SimpleStreamOptions,
  type TranscriptContext,
} from '@earendil-works/pi-ai';

interface VerificationRequest {
  key?: string;
  modelId: string;
  context: TranscriptContext;
  options?: SimpleStreamOptions;
}

interface VerificationReply {
  status?: number;
  network?: boolean;
  message?: string;
  content?: AssistantMessage['content'];
  stopReason?: 'stop' | 'length' | 'toolUse';
}

// Synthetic keys only. This provider never opens a network connection.
export function createVerificationProvider(options: {
  id?: string;
  respond?: (request: VerificationRequest) => VerificationReply | Promise<VerificationReply>;
} = {}) {
  const id = options.id ?? 'verification-test';
  const base = fauxProvider({
    provider: id,
    models: [{ id: 'verification-mini', reasoning: false, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }],
  }).provider;
  const requests: VerificationRequest[] = [];
  const provider: Provider = {
    ...base,
    auth: {
      apiKey: {
        name: 'Synthetic key',
        login: async interaction => ({ type: 'api_key', key: await interaction.prompt({ type: 'secret', message: 'Key' }) }),
        resolve: async ({ credential }) => credential?.key ? { auth: { apiKey: credential.key } } : undefined,
      },
      oauth: {
        name: 'Synthetic account',
        login: async () => ({ type: 'oauth', refresh: 'synthetic-r', access: 'synthetic-a', expires: Date.now() + 60_000 }),
        refresh: async credential => credential,
        toAuth: async credential => ({ apiKey: credential.access }),
      },
    },
    streamSimple: (model, context, streamOptions) => {
      const stream = createAssistantMessageEventStream();
      const request = { key: streamOptions?.apiKey, modelId: model.id, context, options: streamOptions };
      requests.push(request);
      void (async () => {
        const suffix = request.key?.match(/(?:invalid-)(401|403)$/u)?.[1];
        const reply = await options.respond?.(request) ?? {
          status: suffix ? Number(suffix)
            : request.key === 'synthetic-quota-402' ? 402
            : request.key === 'synthetic-quota' ? 429 : 200,
          network: request.key === 'synthetic-network',
        };
        if (!reply.network) await streamOptions?.onResponse?.({ status: reply.status ?? 200, headers: {} }, model);
        const failed = reply.network || (reply.status ?? 200) >= 400;
        const message = {
          ...fauxAssistantMessage(reply.content ?? (failed ? [] : 'OK'), {
            stopReason: failed ? 'error' : reply.stopReason ?? 'stop',
            errorMessage: failed ? reply.message ?? (reply.network ? 'Connection error.' : `Rejected ${request.key}`) : undefined,
          }),
          provider: model.provider,
          api: model.api,
          model: model.id,
        };
        if (failed) stream.push({ type: 'error', reason: 'error', error: message });
        else stream.push({ type: 'done', reason: reply.stopReason ?? 'stop', message });
        stream.end();
      })();
      return stream;
    },
  };
  return { provider, requests };
}
