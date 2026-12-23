/**
 * The server gives each new visitor a private id with its first answer. If two requests
 * left before that, each would get its own id and one would lose what was saved. So the
 * first request goes alone, and the others wait for it.
 */
let first: Promise<Response> | undefined;

export async function api(path: string, init?: RequestInit): Promise<Response> {
  if (first) {
    await first.catch(() => undefined);
    return fetch(path, init);
  }
  first = fetch(path, init);
  try {
    return await first;
  } catch (error) {
    first = undefined; // no answer, so no id yet: the next request goes first
    throw error;
  }
}
