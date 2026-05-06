import { scenario } from '../src/index';

export default scenario({
  match: { lastUserMessage: /\b(hello|hi|hey)\b/i },
  async run({ emit }) {
    await emit.textMessage("Hello! I'm a mock ag-ui agent.");
    await emit.textMessage('Edit scenarios/01-greeting.ts and re-send to see hot reload in action.');
  },
});
