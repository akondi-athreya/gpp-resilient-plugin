import path from 'path';

export class PermissionManager {
  /**
   * Verifies that targetPath is securely contained within allowedDir,
   * preventing path traversal attacks.
   */
  public static isPathContained(targetPath: string, allowedDir: string): boolean {
    const resolvedTarget = path.resolve(targetPath);
    const resolvedAllowed = path.resolve(allowedDir);

    if (resolvedTarget === resolvedAllowed) {
      return true;
    }
    const relative = path.relative(resolvedAllowed, resolvedTarget);
    return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
  }

  /**
   * Verifies that requestedUrl securely matches the allowedPrefix.
   * Prevents boundary bypasses (e.g. https://api.example.com.attacker.com).
   */
  public static isUrlAllowed(requestedUrl: string, allowedPrefix: string): boolean {
    if (!requestedUrl.startsWith(allowedPrefix)) {
      return false;
    }

    if (requestedUrl.length === allowedPrefix.length) {
      return true;
    }

    const nextChar = requestedUrl[allowedPrefix.length];
    return nextChar === '/' || nextChar === '?' || nextChar === '#';
  }

  /**
   * Evaluates if any 'fs:read:<path>' permission in the list authorizes reading targetPath.
   */
  public static verifyFsRead(permissions: string[], targetPath: string): boolean {
    for (const perm of permissions) {
      if (perm.startsWith('fs:read:')) {
        const allowedPath = perm.substring('fs:read:'.length);
        if (this.isPathContained(targetPath, allowedPath)) {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Evaluates if any 'net:request:<prefix>' permission in the list authorizes the requestedUrl.
   */
  public static verifyNetRequest(permissions: string[], requestedUrl: string): boolean {
    for (const perm of permissions) {
      if (perm.startsWith('net:request:')) {
        const allowedPrefix = perm.substring('net:request:'.length);
        if (this.isUrlAllowed(requestedUrl, allowedPrefix)) {
          return true;
        }
      }
    }
    return false;
  }
}
