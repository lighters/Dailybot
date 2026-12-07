import { Harness as Durable, createSession, defineTool, type Conversation, type ConversationHandle } from '@earendil-works/pi-durable';
import * as pi from '@earendil-works/pi-durable';

// The architecture test type-checks these call sites without executing them.
export function driverProbes(
  harness: Parameters<typeof Durable.open>, session: Parameters<typeof createSession>,
  conversation: Conversation, submission: Parameters<Conversation['submit']>,
  handle: ConversationHandle, input: Parameters<ConversationHandle['submit']>,
) {
  void Durable.open(...harness);
  void pi.Harness.open(...harness);
  const open = createSession;
  open(...session);
  void conversation.submit(...submission);
  void handle.submit(...input);
  const local = { open() {}, submit() {} };
  local.open();
  local.submit();
}

export const registerTool = defineTool;
