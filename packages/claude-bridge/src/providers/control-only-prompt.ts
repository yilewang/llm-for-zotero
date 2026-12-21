/**
 * The prompt of a query that only reads metadata (the model list, the slash
 * commands, MCP server status, the account quota): it keeps the query's
 * control channel open and never submits a user message, so the read starts
 * no model turn and spends no tokens. A plain string prompt, even an empty
 * one, is sent to the model as a message.
 *
 * Call `stop` when the read is done, after closing the query.
 */
export function openControlOnlyPrompt(): {
  prompt: AsyncIterable<never>;
  stop: () => void;
} {
  let stop!: () => void;
  const stopped = new Promise<void>((resolve) => {
    stop = resolve;
  });
  const prompt = (async function* (): AsyncGenerator<never> {
    await stopped;
  })();
  return { prompt, stop };
}

/** Closes a metadata-only query, then lets its prompt end. */
export function closeControlOnlyQuery(
  session: { close(): void } | undefined,
  stop: () => void,
): void {
  try {
    session?.close();
  } catch {
    /* A read that already ended has nothing to close. */
  }
  stop();
}
