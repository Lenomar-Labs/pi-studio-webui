# Run Pi Studio with a local model

Start with Node 22.19.0 or newer for Pi CLI 1.8.0. The release was exercised on Windows using Node 24.22.0, Pi 1.8.0, and Ollama. Run `node --version` and `pi --version` to check your installation.

## Connect Ollama

1. Start Ollama and run `ollama list`. Choose an installed **chat or coding model**. For the small model used in the screenshots, run `ollama pull qwen2.5-coder:1.5b` if you want to download it.
2. Open Pi's agent configuration directory, normally `~/.pi/agent` (on Windows, `%USERPROFILE%\.pi\agent`). Create `models.json` there. If the file exists, add the provider to its existing `providers` object and keep your other entries.

   ```json
   {
     "providers": {
       "local": {
         "baseUrl": "http://127.0.0.1:11434/v1",
         "api": "openai-completions",
         "apiKey": "ollama",
         "models": [
           { "id": "qwen2.5-coder:1.5b" }
         ]
       }
     }
   }
   ```

   Use the exact model tag from `ollama list`. The example uses a dummy key for local Ollama. Keep credentials for other providers in your private Pi configuration.

## Open a workspace

From the extracted Pi Studio directory, run the following in PowerShell, substituting an existing project directory:

```powershell
node server.mjs "--cwd=C:\Projects\my-project"
```

Open **http://127.0.0.1:3456** and select your local model under **Model**. Try “Show a short Python example using collections.Counter.” The reply should appear in the chat. Open **Docs** to read the current project's README. Model inference requires the selected backend to be running.

For another port, append `--port=3457` and open the corresponding URL. The supplied Windows launcher also accepts `-Cwd` and `-Port`.

## Add bookmarks

Copy `pi-studio.config.example.json` to `pi-studio.config.json` next to `server.mjs`. Replace the example paths with your directories. Use `docFiles` to choose files for the Docs drawer. Omit `piRagCliPath` unless you have configured that integration. Restart the server and reload the page after editing configuration.

## Verify the installation

Run `node tests/test-smoke.mjs` from the Pi Studio folder. The test starts a temporary local server and checks the UI assets, access controls, event stream, project docs, and allowlist. It runs independently of any model download.

| Symptom | What to check |
| --- | --- |
| The page opens but the agent is unavailable | Run `pi --version` from the terminal used to start the server. After installing Pi, reopen the terminal so it sees the updated PATH. |
| Your model is missing | Check the provider entry and exact model ID in Pi's `models.json`. Restart Pi Studio and reload the page. |
| The model is listed but requests fail | Verify Ollama is running and the model appears in `ollama list`. |
| A tab reports a session error after restarting | Reload the tab to obtain the current launch credential. |
| Port 3456 is in use | Choose another port with `--port` and use that port in the browser. |
