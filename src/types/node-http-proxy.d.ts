// Node 24.19 added the native proxy dispatcher before @types/node 24.10 described it.
// Typed as possibly undefined; src/models/network.ts checks it before use.
export {};
declare module 'http' {
  export const setGlobalProxyFromEnv: ((env: Record<string, string | undefined>) => () => void) | undefined;
}
