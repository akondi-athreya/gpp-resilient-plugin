import { parentPort } from 'worker_threads';
import path from 'path';

if (!parentPort) {
  process.exit(1);
}

let pluginInstance: any = null;
const pendingCallbacks = new Map<string, { resolve: (val: any) => void; reject: (err: Error) => void }>();

function generateId(): string {
  return Math.random().toString(36).substring(2, 15) + Date.now().toString(36);
}

// Injected capabilities that talk back to the host via message passing
const capabilities = {
  fs: {
    readFile: (filePath: string): Promise<string> => {
      return new Promise((resolve, reject) => {
        const correlationId = generateId();
        pendingCallbacks.set(correlationId, { resolve, reject });
        parentPort!.postMessage({
          type: 'CAPABILITY_REQUEST',
          operation: 'FS_READ',
          path: filePath,
          correlationId,
        });
      });
    },
  },
  net: {
    request: (url: string, options?: any): Promise<any> => {
      return new Promise((resolve, reject) => {
        const correlationId = generateId();
        pendingCallbacks.set(correlationId, { resolve, reject });
        parentPort!.postMessage({
          type: 'CAPABILITY_REQUEST',
          operation: 'NET_REQUEST',
          url,
          options,
          correlationId,
        });
      });
    },
  },
};

parentPort.on('message', async (message: any) => {
  try {
    const { type, correlationId } = message;

    if (type === 'INIT') {
      const { pluginPath, config } = message;
      try {
        // Resolve absolute path to the entry file
        const resolvedPath = path.resolve(pluginPath);
        
        // Dynamically import the module
        const module = await import(resolvedPath);
        const PluginClass = module.default || module.Plugin;

        if (!PluginClass) {
          throw new Error('Plugin entry file does not export a default class or a "Plugin" class.');
        }

        pluginInstance = new PluginClass();

        // Initialize plugin if initialize method is defined
        if (pluginInstance.initialize) {
          await pluginInstance.initialize({
            ...config,
            capabilities,
          });
        }

        parentPort!.postMessage({ type: 'INIT_SUCCESS' });
      } catch (err: any) {
        parentPort!.postMessage({ type: 'INIT_FAILURE', error: err.message });
      }
      return;
    }

    if (type === 'EXECUTE') {
      const { payload } = message;
      if (!pluginInstance) {
        parentPort!.postMessage({
          type: 'EXECUTE_FAILURE',
          error: 'Plugin not initialized',
          correlationId,
        });
        return;
      }

      try {
        const result = await pluginInstance.execute(payload);
        parentPort!.postMessage({
          type: 'EXECUTE_SUCCESS',
          result,
          correlationId,
        });
      } catch (err: any) {
        parentPort!.postMessage({
          type: 'EXECUTE_FAILURE',
          error: err.message || 'Unknown execution error',
          correlationId,
        });
      }
      return;
    }

    if (type === 'GET_METRICS') {
      const mem = process.memoryUsage();
      const cpu = process.cpuUsage();
      parentPort!.postMessage({
        type: 'GET_METRICS_RESPONSE',
        correlationId,
        metrics: {
          memoryUsage: {
            rss: mem.rss,
            heapTotal: mem.heapTotal,
            heapUsed: mem.heapUsed,
          },
          cpuUsage: {
            user: cpu.user,
            system: cpu.system,
          },
        },
      });
      return;
    }

    if (type === 'CAPABILITY_RESPONSE') {
      const { error, data, correlationId: responseId } = message;
      const cb = pendingCallbacks.get(responseId);
      if (cb) {
        pendingCallbacks.delete(responseId);
        if (error) {
          cb.reject(new Error(error));
        } else {
          cb.resolve(data);
        }
      }
      return;
    }
  } catch (err: any) {
    // Top level catch to report general worker errors
    parentPort!.postMessage({
      type: 'WORKER_ERROR',
      error: err.message || 'Unhandled worker error',
    });
  }
});

// Catch unhandled rejections to prevent thread terminating completely without reporting
process.on('unhandledRejection', (reason: any) => {
  parentPort!.postMessage({
    type: 'WORKER_ERROR',
    error: `Unhandled Promise Rejection: ${reason?.message || reason}`,
  });
});
