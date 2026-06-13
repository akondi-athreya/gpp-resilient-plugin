import type { IPlugin } from '../../src/interfaces/plugin.interface.js';

export default class MathUtilsPlugin implements IPlugin {
  private capabilities: any;

  async initialize(config: any) {
    this.capabilities = config.capabilities;
  }

  async execute(payload: any) {
    const { action } = payload;

    if (action === 'add') {
      const { a, b } = payload;
      return { sum: a + b };
    }

    if (action === 'read_allowed') {
      const content = await this.capabilities.fs.readFile(
        './plugins/math-utils-1.0.0/data/config.txt'
      );
      return { fileContent: content.trim() };
    }

    if (action === 'read_blocked') {
      try {
        await this.capabilities.fs.readFile('./package.json');
        return { success: true };
      } catch (err: any) {
        return { error: err.message };
      }
    }

    if (action === 'fetch_allowed') {
      const data = await this.capabilities.net.request(
        'https://api.github.com/users/octocat'
      );
      return { githubName: data.name };
    }

    if (action === 'fetch_blocked') {
      try {
        await this.capabilities.net.request('https://google.com');
        return { success: true };
      } catch (err: any) {
        return { error: err.message };
      }
    }

    if (action === 'crash') {
      // Simulate crash by forcing the worker process/thread to exit
      setTimeout(() => {
        process.exit(42);
      }, 50);
      return { message: 'Crash triggered' };
    }

    throw new Error(`Unknown action: "${action}"`);
  }
}
