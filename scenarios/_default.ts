import { lastUserText, scenario } from '../src/index';

export default scenario({
  async run({ emit, input }) {
    const text = lastUserText(input);
    await emit.textMessage(
      `No scenario matched. You said: "${text}". Add a scenario file in scenarios/ to handle this.`,
    );
  },
});
