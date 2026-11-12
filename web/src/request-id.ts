type RandomSource = Pick<Crypto, 'getRandomValues'> & Partial<Pick<Crypto, 'randomUUID'>>;
/** HTTP LAN origins lack randomUUID; getRandomValues remains cryptographically secure. */
export function newRequestId(source: RandomSource = globalThis.crypto): string {
  if (typeof source.randomUUID === 'function') return source.randomUUID();
  const bytes = source.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}

export type RequestIntent = { signature: string; id: string } | undefined;

/** Keep an uncertain write's identity until its input changes or the form ends. */
export function intentRequestId(intent: { current: RequestIntent }, signature: string): string {
  if (intent.current?.signature !== signature) intent.current = { signature, id: newRequestId() };
  return intent.current.id;
}
