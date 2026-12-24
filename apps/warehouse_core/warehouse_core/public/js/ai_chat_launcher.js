// Keep the launcher and pending error receipts available on every Desk page.
(() => {
    if (frappe.boot.vector_assistant === false) return;
    const asset = frappe.boot.vector_ai_chat_asset;
    if (frappe.boot.vector_flow_chat && !document.getElementById("vector-flow-launcher")) {
        const button = document.createElement("button");
        button.id = "vector-flow-launcher";
        button.className = "vector-desk-launcher vector-flow-launcher";
        button.type = "button";
        button.setAttribute("data-flow-toggle", "");
        button.setAttribute("aria-haspopup", "dialog");
        const label = __("Open Flow");
        button.setAttribute("aria-label", label);
        button.innerHTML = frappe.utils.icon("sparkles", "lg", "", "", "", true);
        document.body.append(button);
        frappe.vector_tooltip(button, label);
    }
    if (!asset || document.getElementById("vector-ai-launcher")) return;
    const feedbackApi = frappe.vector_feedback.api;
    const queueKey = "vectoria-errors:" + encodeURIComponent(frappe.boot.user.name) + "/";
    const scriptUrl = new URL(asset, location.origin).href;
    const build = scriptUrl && new URL(scriptUrl).searchParams.get("v");
    function diagnostics() {
        const page = frappe.get_route?.()?.[0];
        return {
            observed_at: new Date().toISOString(),
            build: /^[a-f0-9]{12}$/.test(build) ? build : "",
            viewport: window.innerWidth + "x" + window.innerHeight,
            page: ["Form", "List", "Tree", "Workspaces", "query-report"].includes(page) ? page : "Desk",
            connection: navigator.onLine ? "online" : "offline",
        };
    }
    const queued = new Map();
    let flushing = false, retryTimer;
    try {
        for (const key of Object.keys(localStorage)) if (key.startsWith(queueKey)) {
            const saved = localStorage.getItem(key);
            queued.set(key.slice(queueKey.length), saved === "1" ? "" : saved);
        }
    } catch (_) {}
    const delivered = new Map();
    async function flushErrors() {
        if (flushing || !queued.size || !navigator.onLine) return;
        flushing = true;
        clearTimeout(retryTimer);
        try {
            for (const [key, snapshot] of queued) {
                const [operation, mode, code] = key.split(":");
                const response = await frappe.call({method: feedbackApi + "report_error", type: "POST",
                    args: {operation, mode, code, diagnostics: snapshot}, silent: true, error: () => {}});
                if (!response.message) break;
                queued.delete(key);
                delivered.set(key, Math.floor(Date.now() / 3600000));
                try { localStorage.removeItem(queueKey + key); } catch (_) {}
            }
        } catch (_) {
            // The ERP may be the service that is down. Keep these codes for the next connection.
        } finally {
            flushing = false;
            if (queued.size) retryTimer = setTimeout(flushErrors, 60000);
        }
    }
    function autoReport(operation, code, chatMode = document.getElementById("vector-ai-mode")?.value || "assistant") {
        if (!code) return;
        const key = [operation, chatMode, code].join(":");
        const snapshot = diagnostics();
        widget.lastIncident = `${snapshot.observed_at} · ${operation} · ${chatMode} · ${code}`;
        if (queued.has(key) || delivered.get(key) === Math.floor(Date.now() / 3600000)) return;
        const encoded = JSON.stringify(snapshot);
        queued.set(key, encoded);
        try { localStorage.setItem(queueKey + key, encoded); } catch (_) {}
        void flushErrors();
    }
    function reportFailure(operation, error, chatMode) {
        const status = error?.status;
        if (status === 0) autoReport(operation, "network", chatMode);
        else if (status >= 500 || status === 404 || status === 408) autoReport(operation, String(status), chatMode);
        else if (error instanceof Error || status === 200) autoReport(operation, "response", chatMode);
    }
    window.addEventListener("error", event => {
        if (event.filename === scriptUrl) autoReport("render", "widget");
    });
    window.addEventListener("online", flushErrors);
    const assistantName = __("Vectoria ✦ AI-assistant");
    const launcher = document.createElement("button");
    launcher.id = "vector-ai-launcher";
    launcher.className = "vector-desk-launcher vector-ai-launcher";
    launcher.textContent = "✦";
    launcher.type = "button";
    launcher.setAttribute("aria-label", assistantName);
    launcher.setAttribute("aria-haspopup", "dialog");
    launcher.setAttribute("aria-expanded", "false");
    launcher.setAttribute("aria-controls", "vector-ai-panel");

    const widget = frappe.vector_ai_widget = {
        launcher, assistantName, feedbackApi, diagnostics, autoReport, reportFailure,
    };
    void flushErrors();

    launcher.onclick = function loadPanel() {
        if (launcher.hasAttribute("aria-busy")) return;
        launcher.setAttribute("aria-busy", "true");
        const script = document.createElement("script");
        script.src = scriptUrl;
        const failed = () => {
            script.remove();
            launcher.removeAttribute("aria-busy");
            autoReport("render", "widget");
            frappe.show_alert({message: __("Не вдалося відкрити помічницю. Спробуйте ще раз."), indicator: "red"});
        };
        script.onerror = failed;
        script.onload = () => {
            if (launcher.onclick === loadPanel) return failed();
            launcher.removeAttribute("aria-busy");
            launcher.click();
        };
        document.head.append(script);
    };
    document.body.append(launcher);
})();
