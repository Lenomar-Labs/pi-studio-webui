# Pi Studio

Run the Pi coding agent in a browser on your PC. Choose a model, send a prompt, watch the response stream, and open the current project's Markdown files alongside the conversation. Pi Studio starts a local Node.js server and talks to Pi over its RPC interface.

![Pi Studio showing a Python answer from Qwen2.5-Coder running locally through Ollama](docs/images/local-chat.png)

## Quick start

1. Install Node.js and the Pi CLI. The tested combination is **Node 24.22.0 and Pi 1.8.0 on Windows**. Pi 1.8.0 requires Node 22.19.0 or newer.

   ```sh
   npm install -g @earendil-works/pi-coding-agent@1.8.0
   pi --version
   ```

2. Configure a model in Pi. If you already use Pi with your preferred model, go straight to step 3. For a first local setup, follow the [Ollama example](docs/quick-start.md#connect-ollama).

3. Download and extract the Pi Studio source ZIP, or clone the repository. In the directory containing `server.mjs`, run:

   ```sh
   node server.mjs
   ```

4. Open **http://127.0.0.1:3456**. Choose your workspace and model, then ask a question. Press **Ctrl+C** in the server terminal when finished.

Pi Studio uses Node built-ins and requires no package installation inside the repository. See the [full quick start](docs/quick-start.md) for workspace selection, bookmarks, testing, and troubleshooting.

## Working in Pi Studio

- **Chat and inspect work.** Stream responses, expand thinking and tool calls, attach images for supported models, and monitor context usage.
- **Switch workspaces.** Pick a bookmark or enter a folder. Switching starts a new Pi process in that directory.
- **Read project docs.** Open **Docs** to read a README or another configured Markdown file beside your conversation.
- **Run unattended Auto Loops.** Open **Auto** in the top bar to launch fresh `0%`-context `pi` iterations toward a goal with optional verification checks, cross-model auditing (`PASS` / `PASS_WITH_NOTES` / `NEEDS_FIX`), live `[tool]` log streaming, git checkpoints, and one-click stop controls.
- **Use optional integrations.** The RAG panel can check an Ollama embedding service and sync a configured index. Safe-Docs manages a domain allowlist for a separately configured integration. Both are optional for chat.

![Pi Studio displaying the demo workspace README next to the conversation](docs/images/project-docs.png)

## Local access

Pi Studio binds to loopback. Each launch creates fresh browser credentials, and API routes check the request host and origin. Reload open tabs after a restart. Pi runs with your operating-system permissions in the selected workspace. The model provider selected in Pi determines where prompts are sent.

## License

Pi Studio uses the [MIT License](LICENSE). Install the [Pi coding agent](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) separately. Model weights and inference servers are also distributed separately under their respective licenses.
