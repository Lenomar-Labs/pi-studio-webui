(() => {
  const sessionToken = document.querySelector('meta[name="pi-session"]').content;
  const eventsToken = document.querySelector('meta[name="pi-events"]').content;
  function apiFetch(url, options = {}) {
    return fetch(url, { ...options, headers: { ...options.headers, "X-Pi-Session": sessionToken } });
  }
  const $ = (id) => document.getElementById(id);

  const el = {
    statusDot: $("statusDot"),
    workspaceSelect: $("workspaceSelect"),
    modelSelect: $("modelSelect"),
    thinkingPills: $("thinkingPills"),
    contextText: $("contextText"),
    contextBarFill: $("contextBarFill"),
    compactBtn: $("compactBtn"),
    newSessionBtn: $("newSessionBtn"),
    drawerToggleBtn: $("drawerToggleBtn"),
    messages: $("messages"),
    emptyState: $("emptyState"),
    promptInput: $("promptInput"),
    sendBtn: $("sendBtn"),
    stopBtn: $("stopBtn"),
    attachBtn: $("attachBtn"),
    fileInput: $("fileInput"),
    attachmentPreview: $("attachmentPreview"),
    statusBanner: $("statusBanner"),
    cwdBadge: $("cwdBadge"),
    statsBadge: $("statsBadge"),
    docsDrawer: $("docsDrawer"),
    docTabs: $("docTabs"),
    docContent: $("docContent"),
    refreshDocBtn: $("refreshDocBtn"),
    toastContainer: $("toastContainer"),
    ragWidget: $("ragWidget"),
    ragStatusBtn: $("ragStatusBtn"),
    ragDot: $("ragDot"),
    ragLabel: $("ragLabel"),
    ragPopover: $("ragPopover"),
    ragStateBadge: $("ragStateBadge"),
    ragOllamaVal: $("ragOllamaVal"),
    ragModelVal: $("ragModelVal"),
    ragVramVal: $("ragVramVal"),
    ragDbVal: $("ragDbVal"),
    ragTargetVal: $("ragTargetVal"),
    ragTestVal: $("ragTestVal"),
    ragTestBtn: $("ragTestBtn"),
    ragSyncBtn: $("ragSyncBtn"),
    ragRefreshBtn: $("ragRefreshBtn"),
    allowlistWidget: $("allowlistWidget"),
    allowlistBtn: $("allowlistBtn"),
    allowlistLabel: $("allowlistLabel"),
    allowlistPopover: $("allowlistPopover"),
    allowlistCountBadge: $("allowlistCountBadge"),
    allowlistForm: $("allowlistForm"),
    allowlistInput: $("allowlistInput"),
    allowlistAddBtn: $("allowlistAddBtn"),
    allowlistList: $("allowlistList"),
    autoWidget: $("autoWidget"),
    autoBtn: $("autoBtn"),
    autoDot: $("autoDot"),
    autoLabel: $("autoLabel"),
    autoPopover: $("autoPopover"),
    autoStateBadge: $("autoStateBadge"),
    autoGoal: $("autoGoal"),
    autoWorkerModel: $("autoWorkerModel"),
    autoAuditorModel: $("autoAuditorModel"),
    autoMaxIterations: $("autoMaxIterations"),
    autoMaxHours: $("autoMaxHours"),
    autoThinking: $("autoThinking"),
    autoVerifyCmd: $("autoVerifyCmd"),
    autoAudit: $("autoAudit"),
    autoStartBtn: $("autoStartBtn"),
    autoStopGracefulBtn: $("autoStopGracefulBtn"),
    autoKillBtn: $("autoKillBtn"),
    autoHistory: $("autoHistory"),
    autoLogs: $("autoLogs"),
  };

  const state = {
    cwd: "",
    bookmarks: [],
    models: [],
    currentModel: null,
    thinkingLevel: "low",
    isStreaming: false,
    isCompacting: false,
    contextWindow: 65536,
    lastUsage: null,
    attachments: [], // { data, mimeType, previewUrl }
    activeAssistant: null, // { root, blocks: Map<index, {type, el, text}>, tools: Map<toolCallId, {el, ...}> }
    toolCards: new Map(),
    userScrolledUp: false,
    activeDocFile: null,
  };

  function toast(msg, isError = false) {
    const t = document.createElement("div");
    t.className = "toast" + (isError ? " error" : "");
    t.textContent = msg;
    el.toastContainer.appendChild(t);
    setTimeout(() => t.remove(), 3600);
  }

  async function rpc(command) {
    const res = await apiFetch("/api/rpc", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(command),
    });
    const data = await res.json();
    if (!data.success) {
      throw new Error(data.error || `RPC ${command.type} failed`);
    }
    return data.data;
  }

  // ---- Minimal Safe Markdown Renderer ----
  function escHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function renderInline(str) {
    let s = escHtml(str);
    s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/(^|[^\*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    return s;
  }

  function renderMarkdown(md) {
    if (!md) return "";
    const blocks = [];
    const codeFenceRe = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
    let last = 0;
    let match;
    while ((match = codeFenceRe.exec(md)) !== null) {
      if (match.index > last) blocks.push({ type: "text", content: md.slice(last, match.index) });
      blocks.push({ type: "code", lang: match[1] || "text", content: match[2] });
      last = codeFenceRe.lastIndex;
    }
    if (last < md.length) blocks.push({ type: "text", content: md.slice(last) });

    return blocks
      .map((b) => {
        if (b.type === "code") {
          const id = "cb-" + Math.random().toString(36).slice(2, 9);
          return `<div class="code-block"><div class="code-block-header"><span>${escHtml(b.lang)}</span><button class="copy-code-btn" data-copy-target="${id}">Copy</button></div><pre><code id="${id}">${escHtml(b.content.replace(/\n$/, ""))}</code></pre></div>`;
        }
        return renderTextBlock(b.content);
      })
      .join("");
  }

  function renderTextBlock(text) {
    const lines = text.split("\n");
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      // Table
      if (line.includes("|") && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
        const parseRow = (r) =>
          r
            .trim()
            .replace(/^\|/, "")
            .replace(/\|$/, "")
            .split("|")
            .map((c) => c.trim());
        const headers = parseRow(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
          rows.push(parseRow(lines[i]));
          i++;
        }
        out.push(
          "<table><thead><tr>" +
            headers.map((h) => `<th>${renderInline(h)}</th>`).join("") +
            "</tr></thead><tbody>" +
            rows.map((r) => "<tr>" + r.map((c) => `<td>${renderInline(c)}</td>`).join("") + "</tr>").join("") +
            "</tbody></table>"
        );
        continue;
      }

      // Headings
      const h = /^(#{1,4})\s+(.+)$/.exec(line);
      if (h) {
        const lvl = h[1].length;
        out.push(`<h${lvl}>${renderInline(h[2])}</h${lvl}>`);
        i++;
        continue;
      }

      // Blockquote
      if (/^>\s?/.test(line)) {
        const q = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) {
          q.push(lines[i].replace(/^>\s?/, ""));
          i++;
        }
        out.push(`<blockquote>${renderInline(q.join("\n")).replace(/\n/g, "<br>")}</blockquote>`);
        continue;
      }

      // Unordered list
      if (/^\s*[-*]\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
          items.push(`<li>${renderInline(lines[i].replace(/^\s*[-*]\s+/, ""))}</li>`);
          i++;
        }
        out.push(`<ul>${items.join("")}</ul>`);
        continue;
      }

      // Ordered list
      if (/^\s*\d+\.\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          items.push(`<li>${renderInline(lines[i].replace(/^\s*\d+\.\s+/, ""))}</li>`);
          i++;
        }
        out.push(`<ol>${items.join("")}</ol>`);
        continue;
      }

      // Blank line
      if (!line.trim()) {
        i++;
        continue;
      }

      // Paragraph
      const para = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^(#{1,4}\s|>\s?|\s*[-*]\s+|\s*\d+\.\s+)/.test(lines[i])
      ) {
        para.push(lines[i]);
        i++;
      }
      out.push(`<p>${renderInline(para.join("\n")).replace(/\n/g, "<br>")}</p>`);
    }
    return out.join("");
  }

  // Copy code handler
  document.addEventListener("click", (e) => {
    const btn = e.target.closest(".copy-code-btn");
    if (!btn) return;
    const codeEl = document.getElementById(btn.dataset.copyTarget);
    if (!codeEl) return;
    navigator.clipboard.writeText(codeEl.textContent).then(() => {
      btn.textContent = "Copied";
      setTimeout(() => (btn.textContent = "Copy"), 1200);
    });
  });

  // ---- Auto-scroll ----
  el.messages.addEventListener("scroll", () => {
    const dist = el.messages.scrollHeight - el.messages.scrollTop - el.messages.clientHeight;
    state.userScrolledUp = dist > 90;
  });

  function scrollToBottom(force = false) {
    if (force || !state.userScrolledUp) {
      el.messages.scrollTop = el.messages.scrollHeight;
    }
  }

  // ---- UI State Updaters ----
  function updateStatusUI() {
    el.statusDot.className = "status-dot";
    if (state.isCompacting) {
      el.statusDot.classList.add("compacting");
      el.statusDot.title = "Compacting context...";
      el.statusBanner.textContent = "Compacting conversation context...";
      el.statusBanner.classList.remove("hidden");
    } else if (state.isStreaming) {
      el.statusDot.classList.add("streaming");
      el.statusDot.title = "Streaming response...";
      el.statusBanner.classList.add("hidden");
    } else {
      el.statusDot.classList.add("ready");
      el.statusDot.title = "Ready";
      el.statusBanner.classList.add("hidden");
    }

    el.stopBtn.classList.toggle("hidden", !state.isStreaming);
    el.sendBtn.textContent = state.isStreaming ? "Steer" : "Send";
  }

  function updateThinkingUI(level) {
    state.thinkingLevel = level;
    for (const btn of el.thinkingPills.querySelectorAll(".pill")) {
      btn.classList.toggle("active", btn.dataset.level === level);
    }
  }

  function renderContextBar(usedTokens, contextWindow, explicitPercent = null) {
    const max = contextWindow || state.contextWindow || 65536;
    if (usedTokens == null || Number.isNaN(usedTokens)) return;
    const pct =
      explicitPercent != null && !Number.isNaN(explicitPercent)
        ? Math.min(100, explicitPercent)
        : Math.min(100, (usedTokens / max) * 100);
    el.contextText.textContent = `${pct.toFixed(1)}% (${(usedTokens / 1000).toFixed(1)}k/${Math.round(max / 1000)}k)`;
    el.contextBarFill.style.width = `${pct}%`;
    el.contextBarFill.className = "context-bar-fill" + (pct >= 72 ? " danger" : pct >= 55 ? " warn" : "");
  }

  function updateUsageFromMessage(usage) {
    if (!usage) return;
    const used = usage.totalTokens || (usage.input || 0) + (usage.output || 0) + (usage.cacheRead || 0);
    // Ignore zeroed streaming placeholders emitted before provider reports final turn usage
    if (used <= 0) return;
    state.lastUsage = usage;
    renderContextBar(used, state.contextWindow);
  }

  function populateWorkspaces(cwd, bookmarks) {
    state.cwd = cwd;
    state.bookmarks = bookmarks || state.bookmarks;
    el.cwdBadge.textContent = cwd;

    el.workspaceSelect.innerHTML = "";
    let matched = false;
    for (const b of state.bookmarks) {
      const opt = document.createElement("option");
      opt.value = b.path;
      opt.textContent = b.name;
      if (b.path.toLowerCase() === cwd.toLowerCase()) {
        opt.selected = true;
        matched = true;
      }
      el.workspaceSelect.appendChild(opt);
    }
    if (!matched && cwd) {
      const opt = document.createElement("option");
      opt.value = cwd;
      opt.textContent = cwd.split(/[\\/]/).pop() || cwd;
      opt.selected = true;
      el.workspaceSelect.appendChild(opt);
    }
    const customOpt = document.createElement("option");
    customOpt.value = "__custom__";
    customOpt.textContent = "+ Custom folder...";
    el.workspaceSelect.appendChild(customOpt);
  }

  // ---- Message Rendering ----
  function hideEmpty() {
    el.emptyState.classList.add("hidden");
  }

  function appendSystemNote(text) {
    hideEmpty();
    const wrap = document.createElement("div");
    wrap.className = "msg msg-system";
    wrap.innerHTML = `<div class="msg-system-pill">${escHtml(text)}</div>`;
    el.messages.appendChild(wrap);
    scrollToBottom();
  }

  function appendUserMessage(text, images = []) {
    hideEmpty();
    const wrap = document.createElement("div");
    wrap.className = "msg msg-user";
    const bubble = document.createElement("div");
    bubble.className = "msg-user-bubble";
    bubble.textContent = text;
    if (images.length > 0) {
      const imgRow = document.createElement("div");
      imgRow.className = "msg-user-images";
      for (const img of images) {
        const im = document.createElement("img");
        im.src = img.previewUrl || `data:${img.mimeType};base64,${img.data}`;
        imgRow.appendChild(im);
      }
      bubble.appendChild(imgRow);
    }
    wrap.appendChild(bubble);
    el.messages.appendChild(wrap);
    scrollToBottom(true);
  }

  function ensureAssistantCard() {
    if (state.activeAssistant) return state.activeAssistant;
    hideEmpty();
    const root = document.createElement("div");
    root.className = "msg msg-assistant";
    el.messages.appendChild(root);
    state.activeAssistant = {
      root,
      blocks: new Map(),
    };
    scrollToBottom();
    return state.activeAssistant;
  }

  function getOrCreateBlock(card, index, kind) {
    if (card.blocks.has(index)) return card.blocks.get(index);
    if (kind === "thinking") {
      const details = document.createElement("details");
      details.className = "thinking-box";
      const summary = document.createElement("summary");
      summary.className = "thinking-summary";
      summary.textContent = "Thinking...";
      const body = document.createElement("div");
      body.className = "thinking-body";
      details.append(summary, body);
      card.root.appendChild(details);
      const entry = { type: "thinking", el: details, summary, body, text: "" };
      card.blocks.set(index, entry);
      return entry;
    }
    const div = document.createElement("div");
    div.className = "md-body";
    card.root.appendChild(div);
    const entry = { type: "text", el: div, text: "" };
    card.blocks.set(index, entry);
    return entry;
  }

  function summarizeToolArgs(name, args) {
    if (!args || typeof args !== "object") return "";
    if (args.command) return String(args.command).slice(0, 90);
    if (args.path || args.file_path) return String(args.path || args.file_path);
    if (args.pattern) return String(args.pattern);
    const keys = Object.keys(args);
    if (!keys.length) return "";
    const firstVal = String(args[keys[0]]).replace(/\s+/g, " ");
    return `${keys[0]}=${firstVal.slice(0, 70)}`;
  }

  function extractToolText(result) {
    if (!result) return "";
    if (typeof result === "string") return result;
    if (Array.isArray(result.content)) {
      return result.content
        .map((c) => (c.type === "text" ? c.text : `[${c.type}]`))
        .join("\n");
    }
    return JSON.stringify(result, null, 2);
  }

  function handlePiEvent(ev) {
    switch (ev.type) {
      case "agent_start":
        state.isStreaming = true;
        updateStatusUI();
        break;

      case "agent_settled":
        state.isStreaming = false;
        state.activeAssistant = null;
        updateStatusUI();
        refreshSessionStats();
        if (!el.docsDrawer.classList.contains("hidden")) loadProjectDocs(state.activeDocFile);
        break;

      case "message_start":
        if (ev.message?.role === "assistant") {
          state.activeAssistant = null;
          ensureAssistantCard();
        }
        break;

      case "message_update": {
        if (ev.usage) updateUsageFromMessage(ev.usage);
        const aev = ev.assistantMessageEvent;
        if (!aev) break;
        const card = ensureAssistantCard();
        const idx = aev.contentIndex ?? 0;

        if (aev.type === "thinking_start" || aev.type === "thinking_delta" || aev.type === "thinking_end") {
          const blk = getOrCreateBlock(card, idx, "thinking");
          if (aev.type === "thinking_delta") blk.text += aev.delta || "";
          if (aev.type === "thinking_end" && typeof aev.content === "string") blk.text = aev.content;
          blk.body.textContent = blk.text;
          blk.summary.textContent =
            aev.type === "thinking_end"
              ? `Thought (${blk.text.length.toLocaleString()} chars)`
              : `Thinking... (${blk.text.length.toLocaleString()} chars)`;
          scrollToBottom();
        } else if (aev.type === "text_start" || aev.type === "text_delta" || aev.type === "text_end") {
          const blk = getOrCreateBlock(card, idx, "text");
          if (aev.type === "text_delta") blk.text += aev.delta || "";
          if (aev.type === "text_end" && typeof aev.content === "string") blk.text = aev.content;
          blk.el.innerHTML = renderMarkdown(blk.text);
          scrollToBottom();
        }
        break;
      }

      case "message_end":
        if (ev.message?.usage) updateUsageFromMessage(ev.message.usage);
        if (ev.message?.role === "assistant") {
          if (ev.message.stopReason === "error" && ev.message.errorMessage) {
            toast(`Model error: ${ev.message.errorMessage}`, true);
          }
          state.activeAssistant = null;
          refreshSessionStats();
        }
        break;

      case "turn_end":
        refreshSessionStats();
        break;

      case "tool_execution_start": {
        const card = ensureAssistantCard();
        const details = document.createElement("details");
        details.className = "tool-card";
        const summary = document.createElement("summary");
        summary.className = "tool-summary";
        const preview = summarizeToolArgs(ev.toolName, ev.args);
        summary.innerHTML = `
          <span class="tool-summary-left">
            <span class="tool-name">${escHtml(ev.toolName)}</span>
            <span class="tool-arg-preview">${escHtml(preview)}</span>
          </span>
          <span class="tool-status running">running...</span>
        `;
        const body = document.createElement("div");
        body.className = "tool-body";
        body.textContent = `Args:\n${JSON.stringify(ev.args || {}, null, 2)}`;
        details.append(summary, body);
        card.root.appendChild(details);
        state.toolCards.set(ev.toolCallId, { details, summary, body, argsText: body.textContent });
        scrollToBottom();
        break;
      }

      case "tool_execution_update": {
        const entry = state.toolCards.get(ev.toolCallId);
        if (entry) {
          const out = extractToolText(ev.partialResult);
          entry.body.textContent = `${entry.argsText}\n\nOutput:\n${out}`;
        }
        break;
      }

      case "tool_execution_end": {
        const entry = state.toolCards.get(ev.toolCallId);
        if (entry) {
          const statusEl = entry.summary.querySelector(".tool-status");
          const ms = typeof ev.durationMs === "number" ? ` ${Math.round(ev.durationMs)}ms` : "";
          if (ev.isError) {
            entry.details.classList.add("error");
            statusEl.className = "tool-status err";
            statusEl.textContent = `error${ms}`;
          } else {
            statusEl.className = "tool-status ok";
            statusEl.textContent = `done${ms}`;
          }
          const out = extractToolText(ev.result);
          entry.body.textContent = `${entry.argsText}\n\nOutput:\n${out}`;
        }
        scrollToBottom();
        break;
      }

      case "thinking_level_changed":
        updateThinkingUI(ev.level);
        break;

      case "compaction_start":
        state.isCompacting = true;
        updateStatusUI();
        appendSystemNote(`Compacting context (${ev.reason || "manual"})...`);
        break;

      case "compaction_end":
        state.isCompacting = false;
        updateStatusUI();
        if (ev.result) {
          appendSystemNote(
            `Compacted: ${ev.result.tokensBefore?.toLocaleString() ?? "?"} → ${ev.result.estimatedTokensAfter?.toLocaleString() ?? "?"} tokens`
          );
        } else if (ev.errorMessage) {
          toast(`Compaction failed: ${ev.errorMessage}`, true);
        }
        break;

      case "auto_retry_start":
        appendSystemNote(`Retrying (${ev.attempt}/${ev.maxAttempts}): ${ev.errorMessage || ""}`);
        break;

      case "extension_ui_request":
        if (ev.method === "notify" && ev.message) {
          const level = ev.notifyType || ev.level || "info";
          toast(ev.message, level === "error");
        }
        break;
    }
  }

  // ---- Init & Sync ----
  async function syncState() {
    try {
      const [st, avail] = await Promise.all([rpc({ type: "get_state" }), rpc({ type: "get_available_models" })]);
      state.models = avail?.models || [];
      state.currentModel = st.model || null;
      state.contextWindow = st.model?.contextWindow || 65536;
      state.isStreaming = Boolean(st.isStreaming);
      state.isCompacting = Boolean(st.isCompacting);

      el.modelSelect.innerHTML = "";
      const localModels = state.models.filter((m) => m.provider === "local");
      const otherModels = state.models.filter((m) => m.provider !== "local");

      const appendOptions = (parent, list) => {
        for (const m of list) {
          const opt = document.createElement("option");
          opt.value = `${m.provider}::${m.id}`;
          opt.textContent = m.name || m.id;
          if (st.model && m.id === st.model.id && m.provider === st.model.provider) {
            opt.selected = true;
          }
          parent.appendChild(opt);
        }
      };

      if (localModels.length > 0) {
        const localGroup = document.createElement("optgroup");
        localGroup.label = "Local Models";
        appendOptions(localGroup, localModels);
        el.modelSelect.appendChild(localGroup);
      }
      if (otherModels.length > 0) {
        const otherGroup = document.createElement("optgroup");
        otherGroup.label = "Other Providers";
        appendOptions(otherGroup, otherModels);
        el.modelSelect.appendChild(otherGroup);
      }

      updateThinkingUI(st.thinkingLevel || "low");
      updateStatusUI();
      populateAutoModelSelects();
      await refreshSessionStats();
    } catch (err) {
      toast(`Sync error: ${err.message}`, true);
    }
  }

  async function refreshSessionStats() {
    try {
      const stats = await rpc({ type: "get_session_stats" });
      if (stats?.contextUsage && stats.contextUsage.tokens != null) {
        renderContextBar(stats.contextUsage.tokens, stats.contextUsage.contextWindow, stats.contextUsage.percent);
      }
      if (stats?.tokens) {
        const t = stats.tokens;
        const denom = (t.input || 0) + (t.cacheRead || 0);
        const cacheHit = denom > 0 ? Math.round(((t.cacheRead || 0) / denom) * 100) : 0;
        el.statsBadge.textContent = `in:${(t.input || 0).toLocaleString()} out:${(t.output || 0).toLocaleString()} cache:${cacheHit}%`;
      }
    } catch {}
  }

  async function loadProjectDocs(preferredFile = null) {
    try {
      const q = preferredFile ? `?file=${encodeURIComponent(preferredFile)}` : "";
      const res = await apiFetch(`/api/project-files${q}`);
      const data = await res.json();
      if (!data.success) return;
      el.docTabs.innerHTML = "";
      state.activeDocFile = data.activeFile;
      for (const f of data.available || []) {
        const btn = document.createElement("button");
        btn.className = "doc-tab" + (f === data.activeFile ? " active" : "");
        btn.textContent = f;
        btn.onclick = () => loadProjectDocs(f);
        el.docTabs.appendChild(btn);
      }
      if (data.content) {
        el.docContent.innerHTML = `<div class="md-body">${renderMarkdown(data.content)}</div>`;
      } else {
        el.docContent.innerHTML = `<div class="doc-empty">No project markdown files found in this folder.</div>`;
      }
    } catch {}
  }

  // ---- Attachments ----
  function renderAttachments() {
    el.attachmentPreview.innerHTML = "";
    el.attachmentPreview.classList.toggle("hidden", state.attachments.length === 0);
    state.attachments.forEach((a, idx) => {
      const chip = document.createElement("div");
      chip.className = "attach-chip";
      chip.innerHTML = `<img src="${a.previewUrl}" /><button title="Remove">&times;</button>`;
      chip.querySelector("button").onclick = () => {
        state.attachments.splice(idx, 1);
        renderAttachments();
      };
      el.attachmentPreview.appendChild(chip);
    });
  }

  function addImageFile(file) {
    if (!file || !file.type.startsWith("image/")) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result);
      const base64 = dataUrl.split(",")[1];
      state.attachments.push({ data: base64, mimeType: file.type, previewUrl: dataUrl });
      renderAttachments();
    };
    reader.readAsDataURL(file);
  }

  el.attachBtn.onclick = () => el.fileInput.click();
  el.fileInput.onchange = () => {
    for (const f of el.fileInput.files) addImageFile(f);
    el.fileInput.value = "";
  };
  el.promptInput.addEventListener("paste", (e) => {
    for (const item of e.clipboardData?.items || []) {
      if (item.type.startsWith("image/")) {
        addImageFile(item.getAsFile());
      }
    }
  });

  // ---- Send / Abort / Controls ----
  async function sendPrompt() {
    const text = el.promptInput.value.trim();
    if (!text && state.attachments.length === 0) return;

    const images = state.attachments.map((a) => ({ type: "image", data: a.data, mimeType: a.mimeType }));
    const displayImages = [...state.attachments];
    el.promptInput.value = "";
    el.promptInput.style.height = "auto";
    state.attachments = [];
    renderAttachments();

    appendUserMessage(text || "(image)", displayImages);

    try {
      const cmd = state.isStreaming
        ? { type: "steer", message: text, images: images.length ? images : undefined }
        : { type: "prompt", message: text, images: images.length ? images : undefined };
      await rpc(cmd);
    } catch (err) {
      toast(err.message, true);
    }
  }

  el.sendBtn.onclick = sendPrompt;
  el.promptInput.addEventListener("input", () => {
    el.promptInput.style.height = "auto";
    el.promptInput.style.height = Math.min(200, el.promptInput.scrollHeight) + "px";
  });
  el.promptInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendPrompt();
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      let closed = false;
      if (!el.ragPopover.classList.contains("hidden")) {
        el.ragPopover.classList.add("hidden");
        el.ragStatusBtn.classList.remove("open");
        closed = true;
      }
      if (!el.allowlistPopover.classList.contains("hidden")) {
        el.allowlistPopover.classList.add("hidden");
        el.allowlistBtn.classList.remove("open");
        closed = true;
      }
      if (!el.autoPopover.classList.contains("hidden")) {
        el.autoPopover.classList.add("hidden");
        el.autoBtn.classList.remove("open");
        closed = true;
      }
      if (closed) return;
      if (state.isStreaming) {
        rpc({ type: "abort" }).catch(() => {});
      }
    }
  });

  el.stopBtn.onclick = () => rpc({ type: "abort" }).catch((err) => toast(err.message, true));

  el.modelSelect.onchange = async () => {
    const [provider, modelId] = el.modelSelect.value.split("::");
    try {
      const m = await rpc({ type: "set_model", provider, modelId });
      state.currentModel = m;
      state.contextWindow = m?.contextWindow || 65536;
      toast(`Model switched to ${m?.name || modelId}`);
    } catch (err) {
      toast(err.message, true);
    }
  };

  el.thinkingPills.addEventListener("click", async (e) => {
    const btn = e.target.closest(".pill");
    if (!btn) return;
    const level = btn.dataset.level;
    try {
      await rpc({ type: "set_thinking_level", level });
      updateThinkingUI(level);
    } catch (err) {
      toast(err.message, true);
    }
  });

  el.workspaceSelect.onchange = async () => {
    let target = el.workspaceSelect.value;
    if (target === "__custom__") {
      target = prompt("Enter full folder path:", state.cwd);
      if (!target) {
        populateWorkspaces(state.cwd, state.bookmarks);
        return;
      }
    }
    try {
      const res = await apiFetch("/api/workspace", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: target }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error);
      clearMessagesUI();
      appendSystemNote(`Switched workspace to ${data.cwd}`);
      setTimeout(() => {
        syncState();
        checkRagStatus({ silent: true });
        loadAutoStatus();
        if (!el.docsDrawer.classList.contains("hidden")) loadProjectDocs();
      }, 450);
    } catch (err) {
      toast(err.message, true);
      populateWorkspaces(state.cwd, state.bookmarks);
    }
  };

  function clearMessagesUI() {
    el.messages.innerHTML = "";
    el.messages.appendChild(el.emptyState);
    el.emptyState.classList.remove("hidden");
    state.activeAssistant = null;
    state.toolCards.clear();
    el.contextText.textContent = "0%";
    el.contextBarFill.style.width = "0%";
    el.statsBadge.textContent = "";
  }

  el.newSessionBtn.onclick = async () => {
    try {
      await rpc({ type: "new_session" });
      clearMessagesUI();
      toast("Started fresh Pi session");
      syncState();
    } catch (err) {
      toast(err.message, true);
    }
  };

  el.compactBtn.onclick = async () => {
    try {
      await rpc({ type: "compact" });
    } catch (err) {
      toast(err.message, true);
    }
  };

  el.drawerToggleBtn.onclick = () => {
    const opening = el.docsDrawer.classList.contains("hidden");
    el.docsDrawer.classList.toggle("hidden", !opening);
    el.drawerToggleBtn.classList.toggle("active", opening);
    if (opening) loadProjectDocs(state.activeDocFile);
  };
  el.refreshDocBtn.onclick = () => loadProjectDocs(state.activeDocFile);

  // ---- RAG / Embedding Model Status & Test ----
  let ragTesting = false;

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n <= 0) return "0 MB";
    const gb = n / (1024 * 1024 * 1024);
    if (gb >= 1) return `${gb.toFixed(1)} GB`;
    return `${Math.round(n / (1024 * 1024))} MB`;
  }

  function renderRagStatus(status) {
    if (!status) return;
    if (ragTesting) return;

    let dotClass = "err";
    let labelText = "RAG · Offline";
    let badgeClass = "err";
    let badgeText = "Offline";

    if (!status.ollamaReachable) {
      dotClass = "err";
      labelText = "RAG · Offline";
      badgeClass = "err";
      badgeText = "Ollama Offline";
    } else if (!status.modelInstalled) {
      dotClass = "warn";
      labelText = "RAG · Missing";
      badgeClass = "warn";
      badgeText = "Model Missing";
    } else if (status.loaded && !status.cpuOnly) {
      dotClass = "warn";
      labelText = "RAG · GPU!";
      badgeClass = "warn";
      badgeText = "Using VRAM";
    } else if (status.loaded) {
      dotClass = "ok";
      labelText = "RAG · CPU";
      badgeClass = "ok";
      badgeText = "Active (CPU)";
    } else {
      dotClass = "ok";
      labelText = "RAG · Ready";
      badgeClass = "ok";
      badgeText = "Standby (CPU)";
    }

    el.ragDot.className = `rag-dot ${dotClass}`;
    el.ragLabel.textContent = labelText;
    el.ragStateBadge.className = `rag-badge ${badgeClass}`;
    el.ragStateBadge.textContent = badgeText;

    el.ragOllamaVal.textContent = status.ollamaReachable
      ? `Online (${status.ollamaUrl})`
      : `Unreachable (${status.error || status.ollamaUrl})`;

    el.ragModelVal.textContent = status.modelInstalled
      ? `${status.model} (${status.loaded ? "loaded" : "standby"})`
      : `${status.model} (not installed)`;

    if (!status.ollamaReachable || !status.modelInstalled) {
      el.ragVramVal.textContent = "—";
    } else if (status.loaded) {
      const vramStr = `${formatBytes(status.vramBytes)} VRAM`;
      const ramStr = `${formatBytes(status.ramBytes)} RAM`;
      el.ragVramVal.textContent = status.cpuOnly
        ? `${vramStr} (CPU-only · ${ramStr})`
        : `${vramStr} (! GPU · ${ramStr})`;
    } else {
      el.ragVramVal.textContent = "0 MB VRAM (CPU-only standby)";
    }

    if (status.collections && status.collections.length > 0) {
      el.ragDbVal.textContent = status.collections.join(", ");
    } else if (status.dbExists) {
      el.ragDbVal.textContent = "0 collections";
    } else {
      el.ragDbVal.textContent = "DB not initialized";
    }

    if (status.workspaceTarget?.collection) {
      el.ragTargetVal.textContent = status.workspaceTarget.collection;
      el.ragSyncBtn.title = `Incrementally sync ${status.workspaceTarget.root}`;
    } else {
      el.ragTargetVal.textContent = "—";
    }
  }

  async function checkRagStatus({ silent = true } = {}) {
    try {
      const res = await apiFetch("/api/rag-status");
      const data = await res.json();
      renderRagStatus(data);
      if (!silent) {
        toast(data.ok ? `RAG ready (${data.model})` : `RAG issue: ${data.error || "check popover"}`, !data.ok);
      }
      return data;
    } catch (err) {
      renderRagStatus({
        ok: false,
        ollamaReachable: false,
        ollamaUrl: "http://127.0.0.1:11434",
        model: "qwen3-embed-cpu",
        modelInstalled: false,
        loaded: false,
        cpuOnly: true,
        collections: [],
        error: err.message,
      });
      if (!silent) toast(err.message, true);
      return null;
    }
  }

  async function runRagTest() {
    if (ragTesting) return;
    ragTesting = true;
    el.ragTestBtn.disabled = true;
    el.ragSyncBtn.disabled = true;
    el.ragRefreshBtn.disabled = true;
    el.ragDot.className = "rag-dot testing";
    el.ragLabel.textContent = "RAG · Testing…";
    el.ragStateBadge.className = "rag-badge";
    el.ragStateBadge.textContent = "Testing…";
    el.ragTestVal.textContent = "Running embed probe…";

    try {
      const res = await apiFetch("/api/rag-test", { method: "POST" });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || "Embed test failed");
      }
      const vramMb = Math.round((Number(data.status?.vramBytes) || 0) / (1024 * 1024));
      el.ragTestVal.textContent = `${data.dimensions}d · ${data.latencyMs} ms · ${vramMb} MB VRAM`;
      ragTesting = false;
      renderRagStatus(data.status);
      toast(`Embed OK: ${data.dimensions}d in ${data.latencyMs}ms (CPU, ${vramMb} MB VRAM)`);
    } catch (err) {
      ragTesting = false;
      el.ragDot.className = "rag-dot err";
      el.ragLabel.textContent = "RAG · Error";
      el.ragStateBadge.className = "rag-badge err";
      el.ragStateBadge.textContent = "Test Failed";
      el.ragTestVal.textContent = err.message;
      toast(`Embed test failed: ${err.message}`, true);
    } finally {
      el.ragTestBtn.disabled = false;
      el.ragSyncBtn.disabled = false;
      el.ragRefreshBtn.disabled = false;
    }
  }

  async function runRagSync() {
    if (ragTesting) return;
    ragTesting = true;
    el.ragTestBtn.disabled = true;
    el.ragSyncBtn.disabled = true;
    el.ragRefreshBtn.disabled = true;
    el.ragDot.className = "rag-dot testing";
    el.ragLabel.textContent = "RAG · Syncing…";
    el.ragStateBadge.className = "rag-badge";
    el.ragStateBadge.textContent = "Syncing…";
    el.ragTestVal.textContent = "Incrementally indexing workspace…";

    try {
      const res = await apiFetch("/api/rag-sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || "RAG sync failed");
      }
      const s = data.summary || {};
      const indexed = Number(s.files_indexed || 0);
      const skipped = Number(s.files_skipped_unchanged || 0);
      const chunks = Number(s.chunks_added || 0);
      el.ragTestVal.textContent = `Synced ${s.collection}: +${indexed} files (${chunks} chunks), ${skipped} skipped`;
      ragTesting = false;
      renderRagStatus(data.status);
      toast(
        indexed > 0
          ? `RAG synced ${s.collection}: ${indexed} updated, ${skipped} unchanged (+${chunks} chunks)`
          : `RAG ${s.collection} already up to date (${skipped} unchanged)`
      );
    } catch (err) {
      ragTesting = false;
      el.ragDot.className = "rag-dot err";
      el.ragLabel.textContent = "RAG · Sync Error";
      el.ragStateBadge.className = "rag-badge err";
      el.ragStateBadge.textContent = "Sync Failed";
      el.ragTestVal.textContent = err.message;
      toast(`RAG sync failed: ${err.message}`, true);
    } finally {
      el.ragTestBtn.disabled = false;
      el.ragSyncBtn.disabled = false;
      el.ragRefreshBtn.disabled = false;
    }
  }

  el.ragStatusBtn.onclick = (e) => {
    e.stopPropagation();
    const opening = el.ragPopover.classList.contains("hidden");
    el.allowlistPopover.classList.add("hidden");
    el.allowlistBtn.classList.remove("open");
    el.autoPopover.classList.add("hidden");
    el.autoBtn.classList.remove("open");
    el.ragPopover.classList.toggle("hidden", !opening);
    el.ragStatusBtn.classList.toggle("open", opening);
    if (opening) checkRagStatus({ silent: true });
  };

  el.ragRefreshBtn.onclick = () => checkRagStatus({ silent: false });
  el.ragTestBtn.onclick = () => runRagTest();
  el.ragSyncBtn.onclick = () => runRagSync();

  // ---- Safe-Docs Allowlist Manager ----
  function renderAllowlist(domains) {
    const list = Array.isArray(domains) ? domains : [];
    el.allowlistLabel.textContent = `Web · ${list.length}`;
    el.allowlistCountBadge.textContent = `${list.length} domain${list.length === 1 ? "" : "s"}`;
    el.allowlistList.innerHTML = "";

    if (list.length === 0) {
      const empty = document.createElement("div");
      empty.className = "allowlist-empty";
      empty.textContent = "No domains allowlisted.";
      el.allowlistList.appendChild(empty);
      return;
    }

    for (const domain of list) {
      const row = document.createElement("div");
      row.className = "allowlist-row";

      const span = document.createElement("span");
      span.className = "allowlist-domain";
      span.textContent = domain;
      span.title = domain;

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "allowlist-del";
      delBtn.title = `Remove ${domain}`;
      delBtn.textContent = "×";
      delBtn.onclick = () => removeAllowedDomain(domain);

      row.appendChild(span);
      row.appendChild(delBtn);
      el.allowlistList.appendChild(row);
    }
  }

  async function loadAllowlist() {
    try {
      const res = await apiFetch("/api/safe-docs/allowlist");
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Failed to load allowlist");
      renderAllowlist(data.allowedDomains);
    } catch (err) {
      el.allowlistLabel.textContent = "Web · Err";
      el.allowlistCountBadge.className = "rag-badge err";
      el.allowlistCountBadge.textContent = "Error";
      console.warn("[allowlist]", err);
    }
  }

  async function addAllowedDomain(raw) {
    const trimmed = String(raw || "").trim();
    if (!trimmed) return;
    el.allowlistAddBtn.disabled = true;
    try {
      const res = await apiFetch("/api/safe-docs/allowlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ domain: trimmed }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Failed to add domain");
      el.allowlistInput.value = "";
      renderAllowlist(data.allowedDomains);
      toast(data.alreadyPresent ? `${data.domain} is already allowlisted` : `Added ${data.domain} to allowlist`);
    } catch (err) {
      toast(err.message, true);
    } finally {
      el.allowlistAddBtn.disabled = false;
    }
  }

  async function removeAllowedDomain(domain) {
    try {
      const res = await apiFetch("/api/safe-docs/allowlist", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ domain }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Failed to remove domain");
      renderAllowlist(data.allowedDomains);
      toast(`Removed ${domain} from allowlist`);
    } catch (err) {
      toast(err.message, true);
    }
  }

  el.allowlistBtn.onclick = (e) => {
    e.stopPropagation();
    const opening = el.allowlistPopover.classList.contains("hidden");
    el.ragPopover.classList.add("hidden");
    el.ragStatusBtn.classList.remove("open");
    el.autoPopover.classList.add("hidden");
    el.autoBtn.classList.remove("open");
    el.allowlistPopover.classList.toggle("hidden", !opening);
    el.allowlistBtn.classList.toggle("open", opening);
    if (opening) {
      loadAllowlist();
      setTimeout(() => el.allowlistInput.focus(), 40);
    }
  };

  // ---- Auto Loop Manager ----
  let autoLogLines = [];

  function populateAutoModelSelects() {
    const models = state.models || [];
    const prevWorker = el.autoWorkerModel.value;
    const prevAuditor = el.autoAuditorModel.value;
    el.autoWorkerModel.innerHTML = "";
    el.autoAuditorModel.innerHTML = "";

    const defaultOpt = (label) => {
      const o = document.createElement("option");
      o.value = "";
      o.textContent = label;
      return o;
    };

    if (models.length === 0) {
      el.autoWorkerModel.appendChild(defaultOpt("Default Pi model"));
      el.autoAuditorModel.appendChild(defaultOpt("Same as worker"));
      return;
    }

    const activeVal = state.currentModel ? `${state.currentModel.provider}/${state.currentModel.id}` : "";
    for (const m of models) {
      const val = `${m.provider}/${m.id}`;
      const label = m.name || m.id;
      const wOpt = document.createElement("option");
      wOpt.value = val;
      wOpt.textContent = label;
      el.autoWorkerModel.appendChild(wOpt);

      const aOpt = document.createElement("option");
      aOpt.value = val;
      aOpt.textContent = label;
      el.autoAuditorModel.appendChild(aOpt);
    }

    if (prevWorker && [...el.autoWorkerModel.options].some((o) => o.value === prevWorker)) {
      el.autoWorkerModel.value = prevWorker;
    } else if (activeVal) {
      el.autoWorkerModel.value = activeVal;
    }

    if (prevAuditor && [...el.autoAuditorModel.options].some((o) => o.value === prevAuditor)) {
      el.autoAuditorModel.value = prevAuditor;
    } else {
      const alternate = models.find((m) => `${m.provider}/${m.id}` !== el.autoWorkerModel.value);
      el.autoAuditorModel.value = alternate ? `${alternate.provider}/${alternate.id}` : el.autoWorkerModel.value;
    }
  }

  function renderAutoHistory(history) {
    el.autoHistory.innerHTML = "";
    const items = Array.isArray(history) ? history.slice(-8) : [];
    for (const item of items) {
      const chip = document.createElement("span");
      const verdict = item.audit_verdict;
      let cls = "auto-chip ";
      if (!item.gate_ok) cls += "err";
      else if (verdict === "NEEDS_FIX") cls += "warn";
      else cls += "ok";
      chip.className = cls;
      const suffix = !item.gate_ok ? "FAIL" : (verdict ? verdict : "OK");
      chip.textContent = `${item.run_id}: ${suffix}`;
      chip.title = `duration=${item.worker_duration_sec ?? "?"}s rag=${item.rag_ok ?? "n/a"}`;
      el.autoHistory.appendChild(chip);
    }
  }

  function renderAutoStatus(data) {
    if (!data) return;
    const running = Boolean(data.running);
    const stopReq = Boolean(data.stopRequested);
    const history = data.state?.history || [];
    const completed = history.length;

    if (running && stopReq) {
      el.autoDot.className = "rag-dot warn";
      el.autoLabel.textContent = "Auto · Stopping";
      el.autoStateBadge.className = "rag-badge warn";
      el.autoStateBadge.textContent = "Stopping…";
    } else if (running) {
      el.autoDot.className = "rag-dot testing";
      const last = history[history.length - 1]?.run_id;
      el.autoLabel.textContent = last ? `Auto · ${last}` : "Auto · Running";
      el.autoStateBadge.className = "rag-badge ok";
      el.autoStateBadge.textContent = `Running (${completed})`;
    } else if (data.exitCode !== null && data.exitCode !== undefined && data.exitCode !== 0) {
      el.autoDot.className = "rag-dot err";
      el.autoLabel.textContent = "Auto · Stopped";
      el.autoStateBadge.className = "rag-badge err";
      el.autoStateBadge.textContent = data.stopReason || `Exited (${data.exitCode})`;
    } else {
      el.autoDot.className = completed > 0 ? "rag-dot ok" : "rag-dot";
      el.autoLabel.textContent = completed > 0 ? `Auto · ${completed}` : "Auto";
      el.autoStateBadge.className = completed > 0 ? "rag-badge ok" : "rag-badge";
      el.autoStateBadge.textContent = completed > 0 ? `Idle (${completed})` : "Idle";
    }

    el.autoStartBtn.classList.toggle("hidden", running);
    el.autoStartBtn.disabled = running;
    el.autoStopGracefulBtn.classList.toggle("hidden", !running);
    el.autoStopGracefulBtn.disabled = !running || stopReq;
    el.autoKillBtn.classList.toggle("hidden", !running);

    renderAutoHistory(history);

    if (Array.isArray(data.logs) && data.logs.length > 0) {
      autoLogLines = data.logs.map((entry) => entry.line || "");
      el.autoLogs.textContent = autoLogLines.join("\n");
      el.autoLogs.scrollTop = el.autoLogs.scrollHeight;
    } else if (!running && completed === 0) {
      autoLogLines = [];
      el.autoLogs.textContent = "No auto-loop logs yet.";
    }
  }

  function appendAutoLog(entry) {
    if (!entry || !entry.line) return;
    autoLogLines.push(entry.line);
    if (autoLogLines.length > 250) {
      autoLogLines = autoLogLines.slice(-250);
    }
    el.autoLogs.textContent = autoLogLines.join("\n");
    el.autoLogs.scrollTop = el.autoLogs.scrollHeight;
  }

  async function loadAutoStatus() {
    try {
      const res = await apiFetch("/api/auto-loop/status");
      const data = await res.json();
      if (res.ok && data.ok) {
        renderAutoStatus(data);
      }
    } catch {}
  }

  async function startAutoLoop() {
    el.autoStartBtn.disabled = true;
    try {
      const payload = {
        goal: el.autoGoal.value.trim(),
        workerModel: el.autoWorkerModel.value,
        auditorModel: el.autoAuditorModel.value,
        maxIterations: Number(el.autoMaxIterations.value) || 5,
        maxHours: Number(el.autoMaxHours.value) || 4,
        thinking: el.autoThinking.value || "medium",
        verifyCommand: el.autoVerifyCmd.value.trim(),
        audit: Boolean(el.autoAudit.checked),
      };
      const res = await apiFetch("/api/auto-loop/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Failed to start Auto Loop");
      renderAutoStatus(data);
      toast(`Auto Loop started (${payload.maxIterations} max iterations)`);
    } catch (err) {
      toast(err.message, true);
      loadAutoStatus();
    }
  }

  async function stopAutoLoop(force) {
    try {
      const res = await apiFetch("/api/auto-loop/stop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: Boolean(force) }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Failed to stop Auto Loop");
      renderAutoStatus(data);
      toast(force ? "Auto Loop killed" : "Auto Loop will stop after current iteration");
    } catch (err) {
      toast(err.message, true);
    }
  }

  el.autoBtn.onclick = (e) => {
    e.stopPropagation();
    const opening = el.autoPopover.classList.contains("hidden");
    el.ragPopover.classList.add("hidden");
    el.ragStatusBtn.classList.remove("open");
    el.allowlistPopover.classList.add("hidden");
    el.allowlistBtn.classList.remove("open");
    el.autoPopover.classList.toggle("hidden", !opening);
    el.autoBtn.classList.toggle("open", opening);
    if (opening) loadAutoStatus();
  };

  el.autoStartBtn.onclick = () => startAutoLoop();
  el.autoStopGracefulBtn.onclick = () => stopAutoLoop(false);
  el.autoKillBtn.onclick = () => stopAutoLoop(true);

  el.allowlistForm.onsubmit = (e) => {
    e.preventDefault();
    addAllowedDomain(el.allowlistInput.value);
  };

  document.addEventListener("click", (e) => {
    if (!el.ragPopover.classList.contains("hidden") && !el.ragWidget.contains(e.target)) {
      el.ragPopover.classList.add("hidden");
      el.ragStatusBtn.classList.remove("open");
    }
    if (!el.allowlistPopover.classList.contains("hidden") && !el.allowlistWidget.contains(e.target)) {
      el.allowlistPopover.classList.add("hidden");
      el.allowlistBtn.classList.remove("open");
    }
    if (!el.autoPopover.classList.contains("hidden") && !el.autoWidget.contains(e.target)) {
      el.autoPopover.classList.add("hidden");
      el.autoBtn.classList.remove("open");
    }
  });

  checkRagStatus({ silent: true });
  loadAllowlist();
  loadAutoStatus();
  setInterval(() => checkRagStatus({ silent: true }), 30000);

  // ---- SSE Connection ----
  function connectSSE() {
    const es = new EventSource(`/api/events?ticket=${eventsToken}`);
    es.addEventListener("bridge_status", (e) => {
      const data = JSON.parse(e.data);
      populateWorkspaces(data.cwd, data.bookmarks);
      if (data.status === "running") {
        setTimeout(syncState, 250);
      } else if (data.status === "error") {
        el.statusDot.className = "status-dot error";
        toast(data.lastError || "Pi process error", true);
      }
    });

    es.addEventListener("pi_event", (e) => {
      handlePiEvent(JSON.parse(e.data));
    });

    es.addEventListener("stderr", (e) => {
      const data = JSON.parse(e.data);
      if (data.text && data.text.trim()) {
        console.warn("[pi stderr]", data.text);
      }
    });

    es.addEventListener("auto_loop_status", (e) => {
      const data = JSON.parse(e.data);
      renderAutoStatus(data);
      if (!el.docsDrawer.classList.contains("hidden")) {
        loadProjectDocs(state.activeDocFile);
      }
    });

    es.addEventListener("auto_loop_log", (e) => {
      appendAutoLog(JSON.parse(e.data));
    });

    es.onerror = () => {
      el.statusDot.className = "status-dot error";
      el.statusDot.title = "Reconnecting...";
    };
  }

  connectSSE();
})();
