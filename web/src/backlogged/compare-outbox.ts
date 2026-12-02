// Compare's answers still on their way to the server. a deck keeps posting the votes and undos he gave after
// the page closes, so the next visit waits here before it asks the server for a pair: it then shows the
// server's word with every earlier answer in it.
const running = new Set<Promise<unknown>>();

/** follow `work` (a deck posting its queue) until it settles */
export function track(work: Promise<unknown>) {
  running.add(work);
  void work.finally(() => running.delete(work));
}

/** resolves once no deck has answers left to post */
export async function settled(): Promise<void> {
  while (running.size) await Promise.allSettled([...running]);
}
