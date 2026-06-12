import fs from 'fs';
import path from 'path';
import { ManifestValidator } from '../src/validator/manifest.validator.js';
import { PluginStateManager } from '../src/state/state.manager.js';
import { PluginLoader } from '../src/loader/plugin.loader.js';
import { PluginState } from '../src/interfaces/plugin.interface.js';

describe('Phase 2: Validator, State Manager, and Loader Tests', () => {
  const tempDir = path.resolve('./temp-test-plugins');

  beforeAll(() => {
    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir, { recursive: true });
    }
  });

  afterAll(() => {
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  describe('ManifestValidator', () => {
    const mockPluginDir = path.join(tempDir, 'validator-test');

    beforeEach(() => {
      if (!fs.existsSync(mockPluginDir)) {
        fs.mkdirSync(mockPluginDir, { recursive: true });
      }
    });

    afterEach(() => {
      if (fs.existsSync(mockPluginDir)) {
        fs.rmSync(mockPluginDir, { recursive: true, force: true });
      }
    });

    it('should fail if manifest file is missing', () => {
      const result = ManifestValidator.validate(mockPluginDir, []);
      expect(result.valid).toBe(false);
      expect(result.errors[0]).toContain('Manifest file not found');
    });

    it('should fail if manifest contains invalid JSON', () => {
      fs.writeFileSync(path.join(mockPluginDir, 'plugin.manifest.json'), '{ invalid-json }');
      const result = ManifestValidator.validate(mockPluginDir, []);
      expect(result.valid).toBe(false);
      expect(result.errors[0]).toContain('Failed to parse plugin.manifest.json');
    });

    it('should fail if required fields are missing or invalid type', () => {
      fs.writeFileSync(
        path.join(mockPluginDir, 'plugin.manifest.json'),
        JSON.stringify({
          name: '',
          version: '1.a.0',
          permissions: 'not-an-array',
          entry: 123
        })
      );
      const result = ManifestValidator.validate(mockPluginDir, []);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain("Manifest 'name' is required and must be a string.");
      expect(result.errors.some(e => e.includes("must follow semantic version format"))).toBe(true);
      expect(result.errors).toContain("Manifest 'permissions' must be an array of strings.");
      expect(result.errors).toContain("Manifest 'entry' file path is required and must be a string.");
    });

    it('should fail if entry file is missing', () => {
      fs.writeFileSync(
        path.join(mockPluginDir, 'plugin.manifest.json'),
        JSON.stringify({
          name: 'test-plugin',
          version: '1.0.0',
          permissions: [],
          entry: 'index.ts'
        })
      );
      const result = ManifestValidator.validate(mockPluginDir, []);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.includes('Entry file specified in manifest'))).toBe(true);
    });

    it('should fail if version is duplicate', () => {
      fs.writeFileSync(
        path.join(mockPluginDir, 'plugin.manifest.json'),
        JSON.stringify({
          name: 'test-plugin',
          version: '1.0.0',
          permissions: [],
          entry: 'index.ts'
        })
      );
      fs.writeFileSync(path.join(mockPluginDir, 'index.ts'), 'console.log("hello");');
      
      const existing = [{ name: 'test-plugin', version: '1.0.0' }];
      const result = ManifestValidator.validate(mockPluginDir, existing);
      expect(result.valid).toBe(false);
      expect(result.errors[0]).toContain('is already loaded');
    });

    it('should pass for valid manifest and existing entry file', () => {
      fs.writeFileSync(
        path.join(mockPluginDir, 'plugin.manifest.json'),
        JSON.stringify({
          name: 'test-plugin',
          version: '1.0.0',
          permissions: ['fs:read:/tmp'],
          entry: 'index.ts'
        })
      );
      fs.writeFileSync(path.join(mockPluginDir, 'index.ts'), 'console.log("hello");');

      const result = ManifestValidator.validate(mockPluginDir, []);
      expect(result.valid).toBe(true);
      expect(result.manifest).toBeDefined();
      expect(result.manifest?.name).toBe('test-plugin');
      expect(result.manifest?.version).toBe('1.0.0');
    });
  });

  describe('PluginStateManager', () => {
    let stateManager: PluginStateManager;

    beforeEach(() => {
      stateManager = new PluginStateManager();
    });

    it('should register and manage state transitions correctly', () => {
      const manifest = { name: 'test', version: '1.0.0', permissions: [], entry: 'index.ts' };
      stateManager.register('test', '1.0.0', manifest, '/path/to/test');

      const instance = stateManager.get('test', '1.0.0');
      expect(instance).toBeDefined();
      expect(instance?.state).toBe(PluginState.LOADING);
      expect(instance?.dirPath).toBe('/path/to/test');

      stateManager.updateState('test', '1.0.0', PluginState.RUNNING);
      expect(stateManager.get('test', '1.0.0')?.state).toBe(PluginState.RUNNING);

      stateManager.incrementError('test', '1.0.0');
      expect(stateManager.get('test', '1.0.0')?.errorCount).toBe(1);

      stateManager.resetError('test', '1.0.0');
      expect(stateManager.get('test', '1.0.0')?.errorCount).toBe(0);

      expect(stateManager.list().length).toBe(1);
    });

    it('should find latest version', () => {
      const m1 = { name: 'test', version: '1.0.0', permissions: [], entry: 'index.ts' };
      const m2 = { name: 'test', version: '2.0.0', permissions: [], entry: 'index.ts' };
      const m3 = { name: 'test', version: '1.1.0', permissions: [], entry: 'index.ts' };

      stateManager.register('test', '1.0.0', m1, '/path/1');
      stateManager.register('test', '2.0.0', m2, '/path/2');
      stateManager.register('test', '1.1.0', m3, '/path/3');

      expect(stateManager.getLatestVersion('test')).toBe('2.0.0');
    });
  });

  describe('PluginLoader', () => {
    let stateManager: PluginStateManager;
    let loader: PluginLoader;
    let loadCalls: Array<{ manifest: any; dir: string }> = [];
    let unloadCalls: Array<{ name: string; version: string }> = [];

    beforeEach(() => {
      stateManager = new PluginStateManager();
      loadCalls = [];
      unloadCalls = [];
      loader = new PluginLoader(
        tempDir,
        stateManager,
        async (manifest, dir) => {
          loadCalls.push({ manifest, dir });
          stateManager.updateState(manifest.name, manifest.version, PluginState.RUNNING);
        },
        async (name, version) => {
          unloadCalls.push({ name, version });
          stateManager.remove(name, version);
        }
      );
    });

    afterEach(async () => {
      await loader.stop();
    });

    it('should detect, validate, and load dynamic plugins', async () => {
      loader.start();

      // Wait a moment for chokidar to initialize its file listeners
      await new Promise(resolve => setTimeout(resolve, 200));

      // Create a new plugin folder dynamically
      const newPluginDir = path.join(tempDir, 'dynamic-plugin-1.0.0');
      fs.mkdirSync(newPluginDir, { recursive: true });

      // Write manifest and entry file
      const manifest = { name: 'dynamic-plugin', version: '1.0.0', permissions: [], entry: 'index.ts' };
      fs.writeFileSync(path.join(newPluginDir, 'plugin.manifest.json'), JSON.stringify(manifest));
      fs.writeFileSync(path.join(newPluginDir, 'index.ts'), 'console.log("running");');

      // Wait for chokidar stability threshold + validation
      await new Promise(resolve => setTimeout(resolve, 2000));

      expect(loadCalls.length).toBe(1);
      expect(loadCalls[0]?.manifest.name).toBe('dynamic-plugin');
      expect(stateManager.get('dynamic-plugin', '1.0.0')?.state).toBe(PluginState.RUNNING);

      // Now delete the manifest to simulate removal
      fs.rmSync(path.join(newPluginDir, 'plugin.manifest.json'));

      await new Promise(resolve => setTimeout(resolve, 1000));

      expect(unloadCalls.length).toBe(1);
      expect(unloadCalls[0]?.name).toBe('dynamic-plugin');
      expect(stateManager.get('dynamic-plugin', '1.0.0')).toBeUndefined();
    });
  });
});
