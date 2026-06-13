# 🛡️ Resilient Plugin Runtime

A secure, isolated, and fault-tolerant third-party plugin runtime environment built with **Node.js** and **TypeScript**. This runtime leverages V8 worker threads, capability-based security, auto-recovery mechanisms, and traffic-splitting (Strangler Fig Router) to safely execute untrusted plugin code without compromising the host application's stability or security.

---

## 📌 Table of Contents
1. [The Problem](#-the-problem)
2. [The Solution](#-the-solution)
3. [Tech Stack & Rationale](#-tech-stack--rationale)
4. [Architecture & Working Flow](#-architecture--working-flow)
5. [Development & Integration Journey](#-development--integration-journey)
6. [Real Plugin Test Report](#-real-plugin-test-report)
7. [Testing & Chaos Verification](#-testing--chaos-verification)
8. [Getting Started](#-getting-started)
9. [Future Enhancements](#-future-enhancements)
10. [Conclusion](#-conclusion)

---

## ⚠️ The Problem

When building platforms that support third-party integrations (like VS Code extensions, Figma plugins, or Shopify apps), developers must run untrusted code. Running this code inside the main Node.js process poses critical risks:

1.  **Process Crashing**: An unhandled exception, null pointer access, or syntax error in a plugin will crash the entire host process.
2.  **Event Loop Blocking**: Node.js is single-threaded. An infinite loop (`while(true) {}`) or synchronous CPU-heavy calculation in a single plugin freezes the event loop, causing downtime for all users.
3.  **Security Vulnerabilities**: Untrusted plugins can import core modules (`fs`, `http`, `child_process`) to read sensitive files (e.g., `/etc/passwd`), hijack environment variables, or execute arbitrary system commands.
4.  **Resource Exhaustion**: Memory leaks inside a plugin will eventually trigger an Out-Of-Memory (OOM) crash for the entire application server.

---

## 🛡️ The Solution

This project implements a multi-layered guardrail system to achieve complete plugin isolation and fault tolerance:

*   **Sandboxing via V8 Worker Threads**: Every plugin runs inside its own dedicated OS thread (`worker_threads`). If a thread freezes or hits an OOM limit, only that thread dies. The main server continues running.
*   **Capability-Based Security**: Core modules (`fs` and `fetch`) are banned inside the worker context. If a plugin wants to access the disk or network, it must request access via host-controlled **Capabilities**. The host intercepts these requests, verifies permissions against the plugin's `plugin.manifest.json`, and grants or denies access dynamically.
*   **Self-Healing Recovery Manager**: The host monitors worker exits. When a worker dies, the host catches the `'exit'` event, increments the error count, triggers a 1-second cool-down period, and automatically boots a fresh worker instance. A threshold (maximum 3 restarts) prevents infinite reboot loops.
*   **Canary Releases (Strangler Fig Router)**: Multiple versions of the same plugin can run simultaneously. A configuration file (`strangler-config.json`) splits incoming traffic between versions (e.g., 80% to v1.0.0 and 20% to v1.1.0). The configuration is watched in real-time, enabling zero-downtime updates and gradual canary rollouts.

---

## 💻 Tech Stack & Rationale

| Technology | Role | Rationale for Choice |
| :--- | :--- | :--- |
| **Node.js (v20+)** | Core Runtime | Built-in support for high-performance networking, lightweight subprocess/thread spawning, and standard JS ecosystem compatibility. |
| **TypeScript (v6)** | Language | Provides static typing, early bug detection, clear interface definitions for plugins, and self-documenting code. |
| **worker_threads** | Thread Isolation | Unlike Node's `vm` module (which only isolates scope and can be easily escaped), `worker_threads` runs code in a separate V8 instance with restricted memory sharing, preventing thread-blocking from locking up the host. |
| **Express** | HTTP API Layer | Lightweight framework to handle execution requests, monitor runtime health stats, and receive management instructions. |
| **Chokidar** | File System Watcher | Fast, platform-agnostic file watcher to detect when plugins are dropped, updated, or removed from the server directories. |
| **Jest & Fast-Check** | Testing Frameworks | Combined unit/integration tests with property-based chaos testing (`fast-check`) to simulate unexpected thread crashes. |

---

## ⚙️ Architecture & Working Flow

```mermaid
graph TD
    A[Chokidar Plugin Watcher] -->|Detect folder| B[Manifest Validator]
    B -->|Valid manifest| C[State Manager: State=LOADING]
    B -->|Invalid| D[Log Validation Errors]
    C --> E[Plugin Manager spawns Worker Thread]
    E --> F[Worker loads plugin code & instantiates class]
    F -->|Initialization Success| G[State Manager: State=RUNNING]
    F -->|Failure| H[State Manager: State=STOPPED]
    
    I[HTTP POST /runtime/execute/:name] --> J[Strangler Router]
    J -->|Weighted Traffic Selection| K[Active Version Selected]
    K --> L[Plugin Manager creates Correlation Ticket]
    L --> M[Worker runs execute method]
    M -->|Uses Capabilities| N[Capability Broker checks permissions]
    N -->|Authorized| O[Host Service reads FS / fetches Net]
    N -->|Unauthorized| P[Host returns Permission Denied]
    M -->|Result Returned| Q[HTTP Response JSON]
    
    M -->|Worker Crashes| R[Recovery Manager restarts worker up to 3x]
```

### Flow Breakdown
1.  **Discovery**: [plugin.loader.ts](file:///Users/akondiathreya/Documents/Development/GPP_Tasks/Week-25/resilient-plugin/src/loader/plugin.loader.ts) watches the `./plugins` directory. Dropping a folder triggers manifest parsing.
2.  **Validation**: [manifest.validator.ts](file:///Users/akondiathreya/Documents/Development/GPP_Tasks/Week-25/resilient-plugin/src/validator/manifest.validator.ts) verifies that the plugin manifest has correct structure, semantic versioning, and entry point files.
3.  **Bootstrapping**: [plugin.manager.ts](file:///Users/akondiathreya/Documents/Development/GPP_Tasks/Week-25/resilient-plugin/src/manager/plugin.manager.ts) spawns a Node `Worker` pointing to [worker.ts](file:///Users/akondiathreya/Documents/Development/GPP_Tasks/Week-25/resilient-plugin/src/sandbox/worker.ts), dynamically imports the plugin class, and stores the worker handle in [state.manager.ts](file:///Users/akondiathreya/Documents/Development/GPP_Tasks/Week-25/resilient-plugin/src/state/state.manager.ts).
4.  **IPC Capability Mediation**: 
    *   The worker code is provided a `capabilities` wrapper.
    *   Calls to `capabilities.fs.readFile()` send a `CAPABILITY_REQUEST` message back to the host.
    *   The host-side [capability.broker.ts](file:///Users/akondiathreya/Documents/Development/GPP_Tasks/Week-25/resilient-plugin/src/security/capability.broker.ts) evaluates permissions using [permission.manager.ts](file:///Users/akondiathreya/Documents/Development/GPP_Tasks/Week-25/resilient-plugin/src/security/permission.manager.ts).
    *   If valid, [fs.service.ts](file:///Users/akondiathreya/Documents/Development/GPP_Tasks/Week-25/resilient-plugin/src/services/fs.service.ts) or [network.service.ts](file:///Users/akondiathreya/Documents/Development/GPP_Tasks/Week-25/resilient-plugin/src/services/network.service.ts) performs the request and replies back via IPC.

---

## 🛠️ Development & Integration Journey

1.  **Developing the Sandbox IPC Interface**:
    We chose to construct a request-response protocol over Node's `parentPort.postMessage` IPC. To keep asynchronous execution fast and non-blocking, we implemented **Correlation IDs**. When a plugin calls a capability, a unique token is generated. This token is passed to the host and returned with the response, letting the worker resolve the exact pending Promise.
2.  **Securing Path Traversal**:
    Permissions are evaluated strictly. For filesystem access, we resolve the target path to its absolute form and verify that it contains the prefix of the allowed folder. This prevents escape attempts like `../../etc/passwd`.
3.  **Dynamic Traffic Weight Monitoring**:
    For canary releases, the strangler config router watches `./strangler-config.json` via file system listeners. When a weights file changes, the weights are hot-swapped in memory, ensuring that traffic distribution shifts immediately without server downtime.

---

## 🧪 Real Plugin Test Report

To verify the runtime under production workloads, we deployed a custom plugin: `math-utils` (v1.0.0).

### Manifest Configuration:
```json
{
  "name": "math-utils",
  "version": "1.0.0",
  "entry": "index.ts",
  "permissions": [
    "fs:read:./plugins/math-utils-1.0.0/data",
    "net:request:https://api.github.com"
  ]
}
```

### Integration Actions Tested:
1.  **Basic Arithmetic**: Summing payload variables.
2.  **Allowed File Reading**: Successfully read configuration data inside `./plugins/math-utils-1.0.0/data/config.txt`.
3.  **Blocked File Reading**: Tried reading the host's `package.json`. The host caught the attempt and blocked it, returning:
    `Permission Denied: Access to read path "./package.json" is not granted in the manifest.`
4.  **Allowed Network Fetch**: Hit GitHub API to query user data.
5.  **Blocked Network Fetch**: Tried querying `https://google.com`. Denied at the Capability Broker level:
    `Permission Denied: Outbound network request to "https://google.com" is not allowed in the manifest.`
6.  **Forced Crash Simulation**: The plugin executed a `process.exit(42)`. The host detected the worker exit, immediately rejected any active requests, initialized a new thread within 1 second, and restored the plugin state back to `RUNNING`.

Detailed test reports are archived in [plugin_test_report.md](file:///Users/akondiathreya/Documents/Development/GPP_Tasks/Week-25/resilient-plugin/plugin_test_report.md).

---

## 🚥 Testing & Chaos Verification

We wrote 6 test suites containing 20 tests. The test suites cover:
*   **Phase 2**: Manifest validation correctness and duplicate prevention.
*   **Phase 3**: Worker instantiation, initialization validation, error propagation, and recovery limits.
*   **Phase 4**: Security authorization rules and path traversal protection.
*   **Phase 5**: Performance monitoring collection.
*   **Phase 6**: Traffic splitting routing and weight verification.
*   **Chaos Testing**: Property-based chaos injection using `fast-check` to continuously crash running workers and verify host health.

### Jest Results:
```bash
Test Suites: 6 passed, 6 total
Tests:       20 passed, 20 total
Snapshots:   0 total
Time:        14.654 s
```

---

## 🚀 Getting Started

### 📋 Prerequisites
*   Node.js v20 or higher
*   npm

### ⚙️ Installation
1. Clone the repository and navigate to the project directory:
   ```bash
   cd resilient-plugin
   ```
2. Install dependencies:
   ```bash
   npm install
   ```

### 🏃 Running the Application
To run the server in development mode (with dynamic TypeScript support via `tsx`):
```bash
npm run dev
```
The server will start on port `3000`. You can change settings like PORT and folders in the `.env` file.

### 🧪 Running Tests
To run the entire test suite (including chaos tests):
```bash
npm test
```

---

## 🔮 Future Enhancements

While this runtime is highly resilient, the following features would improve safety in large-scale deployments:

1.  **CPU & Memory Limits (Hard Enforcement)**: Currently, metrics are polled. Implementing hard limits via worker resources configuration or monitoring loops that force-terminate workers if they exceed 100MB of RAM or 50% CPU would prevent resource hijacking.
2.  **Sandbox Hardening**: Using V8's native virtual environments (such as isolating standard libraries entirely) or running workers inside lightweight microVMs (like Firecracker) for absolute runtime security.
3.  **Finer Network Control**: Supporting port filtering, HTTP method restrictions (e.g., allow `GET` but block `POST`), and DNS query limits.
4.  **Admin Dashboard**: A React/Vue-based visual panel showing running worker status, memory graphs, logs, and interactive slides to shift Stranglers config weights.

---

## 🏁 Conclusion

The **Resilient Plugin Runtime** successfully addresses the challenge of running untrusted third-party code. By combining thread-level sandboxing with capability-based authorization, the runtime ensures that buggy plugins can crash without harming the core platform, while malicious plugins are blocked from executing unauthorized system actions. This creates a secure, self-healing foundation perfect for modern extensible web platforms.
