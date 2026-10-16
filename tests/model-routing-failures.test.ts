import { expect, test } from 'vitest';
import { classifyFailure, type FailureSignal } from '../src/models/routing/failures.js';

test.each<[string, FailureSignal, string | undefined]>([
  ['oauth models error code as auth', { modelsErrorCode: 'oauth' }, 'auth'],
  ['auth models error code as auth', { modelsErrorCode: 'auth' }, 'auth'],
  ['oauth error caused by a transport failure as network', { modelsErrorCode: 'oauth', transportCode: 'ECONNRESET' }, 'network'],
  ['auth error caused by a timeout as network', { modelsErrorCode: 'auth', transportCode: 'TIMEOUT' }, 'network'],
  ['401 status as auth', { status: 401 }, 'auth'],
  ['403 status as auth', { status: 403 }, 'auth'],
  ['transport code as network', { transportCode: 'ECONNRESET' }, 'network'],
  ['connection error message as network', { message: 'Connection error.' }, 'network'],
  ['429 status as rate_limit', { status: 429 }, 'rate_limit'],
  ['500 status as server_error', { status: 500 }, 'server_error'],
  ['503 status as server_error', { status: 503 }, 'server_error'],
  ['599 status as server_error', { status: 599 }, 'server_error'],
  ['404 status as model_unavailable', { status: 404 }, 'model_unavailable'],
  ['400 naming an unsupported model as model_unavailable',
    { status: 400, message: 'The \'o3\' model is not supported when using Codex with a ChatGPT account.' }, 'model_unavailable'],
  ['400 naming an unknown model as model_unavailable', { status: 400, message: 'Unknown model: gpt-x' }, 'model_unavailable'],
  ['400 naming a missing model as model_unavailable', { status: 400, message: 'The model `x` does not exist' }, 'model_unavailable'],
  ['400 naming a model not found as model_unavailable', { status: 400, message: 'model not found' }, 'model_unavailable'],
  ['400 naming an unavailable model as model_unavailable',
    { status: 400, message: 'This model is not available on your plan' }, 'model_unavailable'],
  ['tool support message as unsupported_feature', { message: 'This model does not support tool use' }, 'unsupported_feature'],
  ['function call support message as unsupported_feature', { message: 'function calling is not supported' }, 'unsupported_feature'],
  ['context length message as context_overflow', { message: 'context length exceeded' }, 'context_overflow'],
  ['context window message as context_overflow', { message: 'Exceeds the context window' }, 'context_overflow'],
  ['too many tokens message as context_overflow', { message: 'too many tokens in request' }, 'context_overflow'],
  ['maximum context message as context_overflow', { message: 'above maximum context for model' }, 'context_overflow'],
])('classifies %s', (_name, signal, expected) => {
  expect(classifyFailure(signal)).toBe(expected);
});

test.each<[string, FailureSignal]>([
  ['a generic 400 with unrelated message', { status: 400, message: 'invalid request' }],
  ['a 400 about an unsupported parameter', { status: 400, message: 'Unsupported parameter: temperature' }],
  ['a model message without a 400 status', { message: 'model not found' }],
  ['an empty signal', {}],
  ['a tool message without support wording', { message: 'tool call failed' }],
])('leaves %s unclassified', (_name, signal) => {
  expect(classifyFailure(signal)).toBeUndefined();
});

test('applies auth before network when both match', () => {
  expect(classifyFailure({ status: 401, transportCode: 'ECONNRESET' })).toBe('auth');
});

test('applies network before rate_limit when both match', () => {
  expect(classifyFailure({ status: 429, message: 'Connection error.' })).toBe('network');
});

test('applies server_error before model_unavailable for status outside the 404 branch', () => {
  expect(classifyFailure({ status: 502, message: 'tool support missing' })).toBe('server_error');
});

test('applies unsupported_feature before context_overflow when both match', () => {
  expect(classifyFailure({ message: 'tools not supported; context length exceeded' })).toBe('unsupported_feature');
});
