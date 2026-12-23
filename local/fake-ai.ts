/** Stands in for Workers AI on your own computer, so the app runs without a Cloudflare account. */
import { WorkerEntrypoint } from 'cloudflare:workers';

export default class FakeAi extends WorkerEntrypoint {
  async run(_model: string, input: { messages: Array<{ role: string; content: string }> }) {
    const last = input.messages.at(-1)?.content ?? '';
    return { response: `Local test reply. No AI is connected on this computer.\n\nYou wrote: ${last.slice(0, 200)}` };
  }
  fetch() {
    return new Response('ok');
  }
}
