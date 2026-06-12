import type { Worker } from 'worker_threads';
import { PermissionManager } from './permission.manager.js';
import { FilesystemService } from '../services/fs.service.js';
import { NetworkService } from '../services/network.service.js';
import { PluginStateManager } from '../state/state.manager.js';

export class CapabilityBroker {
  constructor(private stateManager: PluginStateManager) {}

  /**
   * Processes capability requests sent by plugin workers over IPC.
   */
  public async handleRequest(
    message: any,
    pluginName: string,
    pluginVersion: string,
    worker: Worker
  ): Promise<void> {
    const { operation, correlationId } = message;
    
    const instance = this.stateManager.get(pluginName, pluginVersion);
    if (!instance) {
      worker.postMessage({
        type: 'CAPABILITY_RESPONSE',
        correlationId,
        error: `Plugin ${pluginName}@${pluginVersion} not loaded in state store.`,
      });
      return;
    }

    const permissions = instance.manifest.permissions;

    try {
      if (operation === 'FS_READ') {
        const targetPath = message.path;
        if (!targetPath) {
          throw new Error("Missing 'path' argument for FS_READ operation.");
        }

        // Verify FS permission
        const allowed = PermissionManager.verifyFsRead(permissions, targetPath);
        if (!allowed) {
          worker.postMessage({
            type: 'CAPABILITY_RESPONSE',
            correlationId,
            error: `Permission Denied: Access to read path "${targetPath}" is not granted in the manifest.`,
          });
          return;
        }

        // Perform read
        const data = await FilesystemService.readFile(targetPath);
        worker.postMessage({
          type: 'CAPABILITY_RESPONSE',
          correlationId,
          data,
        });
        return;
      }

      if (operation === 'NET_REQUEST') {
        const targetUrl = message.url;
        const options = message.options;
        if (!targetUrl) {
          throw new Error("Missing 'url' argument for NET_REQUEST operation.");
        }

        // Verify Network permission
        const allowed = PermissionManager.verifyNetRequest(permissions, targetUrl);
        if (!allowed) {
          worker.postMessage({
            type: 'CAPABILITY_RESPONSE',
            correlationId,
            error: `Permission Denied: Outbound network request to "${targetUrl}" is not allowed in the manifest.`,
          });
          return;
        }

        // Perform request
        const data = await NetworkService.request(targetUrl, options);
        worker.postMessage({
          type: 'CAPABILITY_RESPONSE',
          correlationId,
          data,
        });
        return;
      }

      // If unknown operation
      worker.postMessage({
        type: 'CAPABILITY_RESPONSE',
        correlationId,
        error: `Unknown capability operation requested: "${operation}".`,
      });
    } catch (err: any) {
      worker.postMessage({
        type: 'CAPABILITY_RESPONSE',
        correlationId,
        error: err.message || 'Error occurred while brokering capability request.',
      });
    }
  }
}
