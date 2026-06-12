import fs from 'fs';
import path from 'path';
import type { IPluginManifest } from '../interfaces/plugin.interface.js';

export class ManifestValidator {
  /**
   * Validates a plugin manifest and checks for entry file existence.
   */
  public static validate(
    pluginDir: string,
    existingPlugins: Array<{ name: string; version: string }>
  ): { valid: boolean; errors: string[]; manifest?: IPluginManifest } {
    const errors: string[] = [];
    const manifestPath = path.join(pluginDir, 'plugin.manifest.json');

    // 1. Check if manifest exists
    if (!fs.existsSync(manifestPath)) {
      errors.push(`Manifest file not found at ${manifestPath}`);
      return { valid: false, errors };
    }

    let manifest: IPluginManifest;
    try {
      const content = fs.readFileSync(manifestPath, 'utf8');
      manifest = JSON.parse(content);
    } catch (err: any) {
      errors.push(`Failed to parse plugin.manifest.json: ${err.message}`);
      return { valid: false, errors };
    }

    // 2. Validate name
    if (!manifest.name || typeof manifest.name !== 'string') {
      errors.push("Manifest 'name' is required and must be a string.");
    } else if (!/^[a-zA-Z0-9_-]+$/.test(manifest.name)) {
      errors.push(`Manifest 'name' ("${manifest.name}") can only contain letters, numbers, hyphens, and underscores.`);
    }

    // 3. Validate version
    if (!manifest.version || typeof manifest.version !== 'string') {
      errors.push("Manifest 'version' is required and must be a string.");
    } else if (!/^\d+\.\d+\.\d+$/.test(manifest.version)) {
      errors.push(`Manifest 'version' ("${manifest.version}") must follow semantic version format (e.g. 1.0.0).`);
    }

    // 4. Validate permissions
    if (!manifest.permissions || !Array.isArray(manifest.permissions)) {
      errors.push("Manifest 'permissions' must be an array of strings.");
    } else {
      for (const perm of manifest.permissions) {
        if (typeof perm !== 'string') {
          errors.push(`Permission "${perm}" must be a string.`);
        }
      }
    }

    // 5. Validate entry file
    if (!manifest.entry || typeof manifest.entry !== 'string') {
      errors.push("Manifest 'entry' file path is required and must be a string.");
    } else {
      const entryPath = path.join(pluginDir, manifest.entry);
      if (!fs.existsSync(entryPath)) {
        errors.push(`Entry file specified in manifest ("${manifest.entry}") does not exist at ${entryPath}.`);
      }
    }

    if (errors.length > 0) {
      return { valid: false, errors };
    }

    // 6. Check for duplicate version in existing plugins list
    const isDuplicate = existingPlugins.some(
      (p) => p.name === manifest.name && p.version === manifest.version
    );
    if (isDuplicate) {
      errors.push(`Plugin "${manifest.name}" with version "${manifest.version}" is already loaded.`);
      return { valid: false, errors };
    }

    return { valid: true, errors, manifest };
  }
}
