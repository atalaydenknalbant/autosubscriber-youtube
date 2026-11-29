<script lang="ts">
  import { onMount } from "svelte";
  import { BrushCleaning, FolderCog, Play, RefreshCw, Square, Target } from "lucide-svelte";
  import ActivityLog from "$lib/components/ActivityLog.svelte";
  import ConfigDialog from "$lib/components/ConfigDialog.svelte";
  import SiteSelector from "$lib/components/SiteSelector.svelte";
  import Toggle from "$lib/components/Toggle.svelte";
  import { missingConfigKeys } from "$lib/config";
  import {
    createDefaultConfig,
    getRuntimeInfo,
    readConfig,
    saveConfig,
    startSite,
    stopSite,
    setBrowserBounds,
    onWorkerLog,
    onWorkerExit,
  } from "$lib/runtime";
  import { sites } from "$lib/sites";
  import type { RuntimeInfo, SiteDefinition } from "$lib/types";

  let selectedSite = $state(sites[0]);
  let headless = $state(sites[0].defaultHeadless);
  let debugScreenshots = $state(false);
  let running = $state(false);
  let checkingUpdate = $state(false);
  let configOpen = $state(false);
  let configText = $state("");
  let runtime = $state<RuntimeInfo>({
    version: "detecting",
    configPath: "",
    configExists: false,
  });
  let latestVersion = $state("checking");
  let status = $state("Loading");
  let showActivityRing = $derived(
    running || status.startsWith("Starting ") || status.startsWith("Stopping "),
  );
  let selectorCollapsed = $derived(
    running || status.startsWith("Starting ") || status.startsWith("Stopping "),
  );
  let logs = $state<string[]>([]);
  let activeSiteName = $state("");
  let browserPanel: HTMLElement;
  let workspaceElement: HTMLElement;
  let dividerElement: HTMLElement;
  let workspaceWidth = $state(0);
  let browserRatio = $state(0.42);
  let browserPanelHeight = $state(0);
  let resizing = $state(false);
  let resizeStartX = 0;
  let resizeStartWidth = 0;

  const dividerWidth = 12;
  function browserLimits() {
    const maximum = Math.max(160, workspaceWidth - 420 - dividerWidth);
    return { minimum: Math.min(320, maximum), maximum };
  }

  let browserWidth = $derived.by(() => {
    if (workspaceWidth <= 0) return 560;
    const { minimum, maximum } = browserLimits();
    return Math.min(maximum, Math.max(minimum, workspaceWidth * browserRatio));
  });

  function resizeBrowser(width: number) {
    if (workspaceWidth <= 0) return;
    const { minimum, maximum } = browserLimits();
    browserRatio = Math.min(maximum, Math.max(minimum, width)) / workspaceWidth;
  }

  function startResize(event: PointerEvent) {
    if (headless || event.button !== 0) return;
    resizing = true;
    resizeStartX = event.clientX;
    resizeStartWidth = browserPanel.getBoundingClientRect().width;
    dividerElement.setPointerCapture(event.pointerId);
    event.preventDefault();
  }

  function moveResize(event: PointerEvent) {
    if (resizing) resizeBrowser(resizeStartWidth + resizeStartX - event.clientX);
  }

  function finishResize(event: PointerEvent) {
    if (!resizing) return;
    resizing = false;
    if (dividerElement.hasPointerCapture(event.pointerId)) {
      dividerElement.releasePointerCapture(event.pointerId);
    }
    localStorage.setItem("autosubscriber.browserRatio", String(browserRatio));
  }

  function resizeByKeyboard(event: KeyboardEvent) {
    if (headless) return;
    const step = event.shiftKey ? 50 : 20;
    if (event.key === "ArrowLeft") resizeBrowser(browserWidth + step);
    else if (event.key === "ArrowRight") resizeBrowser(browserWidth - step);
    else if (event.key === "Home") resizeBrowser(workspaceWidth);
    else if (event.key === "End") resizeBrowser(0);
    else return;
    localStorage.setItem("autosubscriber.browserRatio", String(browserRatio));
    event.preventDefault();
  }

  const timestamp = () =>
    new Intl.DateTimeFormat("en-US", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(new Date());

  function appendLog(message: string) {
    logs = [...logs.slice(-999), `${timestamp()}  ${message}`];
  }

  function appendWorkerLog(message: string) {
    logs = [...logs.slice(-999), message];
  }

  function selectSite(site: SiteDefinition) {
    selectedSite = site;
    headless = site.defaultHeadless;
    appendLog(`Selected ${site.name}`);
  }

  async function initializeRuntime() {
    try {
      runtime = await getRuntimeInfo();
      if (runtime.configExists) configText = await readConfig();
      status = runtime.configExists ? "Ready" : "Configuration required";
    } catch (error) {
      status = "Runtime unavailable";
      appendLog(`Runtime initialization failed: ${String(error)}`);
    }
    await checkLatestVersion();
  }

  async function checkLatestVersion() {
    checkingUpdate = true;
    try {
      const response = await fetch(
        "https://api.github.com/repos/atalaydenknalbant/autosubscriber-youtube/releases/latest",
        { headers: { Accept: "application/vnd.github+json" } },
      );
      if (!response.ok) throw new Error(`GitHub returned ${response.status}`);
      const release = await response.json();
      latestVersion = String(release.tag_name ?? "unknown").replace(/^v/i, "");
    } catch {
      latestVersion = "unavailable";
    } finally {
      checkingUpdate = false;
    }
  }

  async function openConfiguration() {
    try {
      if (!runtime.configExists) {
        configText = await createDefaultConfig();
        runtime = { ...runtime, configExists: true };
      } else {
        configText = await readConfig();
      }
      configOpen = true;
    } catch (error) {
      appendLog(`Could not open configuration: ${String(error)}`);
    }
  }

  async function persistConfiguration(contents: string) {
    try {
      await saveConfig(contents);
      configText = contents;
      runtime = { ...runtime, configExists: true };
      configOpen = false;
      status = "Ready";
      appendLog("Configuration saved");
    } catch (error) {
      appendLog(`Could not save configuration: ${String(error)}`);
    }
  }

  async function runSelectedSite() {
    if (running) return;
    if (!runtime.configExists) {
      await openConfiguration();
      return;
    }

    const missing = missingConfigKeys(configText, selectedSite.requiredConfigKeys);
    if (missing.length > 0) {
      appendLog(`Configuration required: ${missing.join(", ")}`);
      configOpen = true;
      return;
    }

    browserPanelHeight = !headless && browserPanel
      ? browserPanel.getBoundingClientRect().height
      : 0;
    status = `Starting ${selectedSite.name}`;
    try {
      const result = await startSite(selectedSite.id, headless, debugScreenshots);
      appendLog(result.message);
      running = result.accepted;
      activeSiteName = result.accepted ? selectedSite.name : "";
      status = result.accepted ? `Running ${selectedSite.name}` : "Ready";
    } catch (error) {
      running = false;
      activeSiteName = "";
      status = "Start failed";
      appendLog(`Could not start ${selectedSite.name}: ${String(error)}`);
    }
  }

  async function stopRun() {
    if (!running) return;
    status = `Stopping ${activeSiteName}`;
    try {
      const accepted = await stopSite();
      if (!accepted) {
        running = false;
        activeSiteName = "";
        status = "Ready";
      }
    } catch (error) {
      appendLog(`Could not stop the worker: ${String(error)}`);
    }
  }

  onMount(() => {
    const savedRatio = Number(localStorage.getItem("autosubscriber.browserRatio"));
    if (savedRatio >= 0.15 && savedRatio <= 0.75) browserRatio = savedRatio;
    const workspaceObserver = new ResizeObserver(([entry]) => {
      workspaceWidth = entry.contentRect.width;
    });
    workspaceObserver.observe(workspaceElement);
    void initializeRuntime();
    let lastBounds = "";
    const syncBrowserBounds = () => {
      const rect = !headless && browserPanel ? browserPanel.getBoundingClientRect() : null;
      const bounds = rect && rect.width > 0 && rect.height > 0
        ? {
            x: Math.round(rect.x),
            y: Math.round(rect.y),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          }
        : null;
      const serialized = JSON.stringify(bounds);
      if (serialized !== lastBounds) {
        lastBounds = serialized;
        setBrowserBounds(bounds);
      }
    };
    const browserObserver = new ResizeObserver(syncBrowserBounds);
    browserObserver.observe(browserPanel);
    const boundsInterval = window.setInterval(syncBrowserBounds, 100);
    syncBrowserBounds();
    const unlistenLog = onWorkerLog((line) => appendWorkerLog(line));
    const unlistenExit = onWorkerExit((code) => {
      const name = activeSiteName || selectedSite.name;
      running = false;
      activeSiteName = "";
      status = code === 0 || code === 15 ? "Ready" : "Run failed";
      appendLog(`${name} worker exited with code ${code}`);
    });
    return () => {
      workspaceObserver.disconnect();
      browserObserver.disconnect();
      window.clearInterval(boundsInterval);
      setBrowserBounds(null);
      unlistenLog();
      unlistenExit();
    };
  });
</script>

<svelte:head>
  <title>Autosubscriber App</title>
  <meta name="description" content="Selenium automation control center" />
</svelte:head>

<div class="app-shell">
  <header class="app-header">
    <div class="brand">
      <img src="./branding/autosubscriber-logo.png" alt="Autosubscriber" />
      <div>
        <h1>AUTOSUBSCRIBER</h1>
        <p>Selenium automation control center</p>
      </div>
    </div>

    <div class="header-controls">
      <div class="status-block" aria-live="polite">
        {#if showActivityRing}<span class="activity-ring" aria-hidden="true"></span>{/if}
        <div class="status-text">
          <strong>{status}</strong>
          <span>App {runtime.version} · Latest {latestVersion}</span>
        </div>
      </div>

      <button
        class="icon-button"
        class:spinning={checkingUpdate}
        type="button"
        title="Check for updates"
        aria-label="Check for updates"
        disabled={checkingUpdate || running}
        onclick={checkLatestVersion}
      ><RefreshCw size={23} /></button>

      <Toggle
        checked={headless}
        label="Headless"
        caption="Show logs only"
        disabled={running}
        onchange={(value) => (headless = value)}
      />
      <Toggle
        checked={debugScreenshots}
        label="Debug screenshots"
        caption="Save diagnostic PNGs"
        disabled={running}
        onchange={(value) => (debugScreenshots = value)}
      />

      <div class="command-buttons">
        <button class="icon-button primary" type="button" title="Start" aria-label="Start" disabled={running} onclick={runSelectedSite}>
          <Play size={25} fill="currentColor" />
        </button>
        <button class="icon-button" type="button" title="Stop" aria-label="Stop" disabled={!running} onclick={stopRun}>
          <Square size={20} fill="currentColor" />
        </button>
        <button class="icon-button" type="button" title="Runtime status" aria-label="Runtime status">
          <Target size={24} />
        </button>
        <button class="icon-button" type="button" title="Configuration" aria-label="Configuration" disabled={running} onclick={openConfiguration}>
          <FolderCog size={24} />
        </button>
        <button class="icon-button" type="button" title="Clear logs" aria-label="Clear logs" onclick={() => (logs = [])}>
          <BrushCleaning size={24} />
        </button>
      </div>
    </div>
  </header>

  <main class:selector-hidden={selectorCollapsed}>
    <div class="selector-wrap" class:hidden={selectorCollapsed} aria-hidden={selectorCollapsed}>
      <div class="selector-content">
        <SiteSelector {sites} selected={selectedSite.id} disabled={selectorCollapsed} onselect={selectSite} />
      </div>
    </div>

    <div
      bind:this={workspaceElement}
      class:resizing
      class="workspace"
      style={`--browser-width: ${headless ? 0 : browserWidth}px`}
    >
      <ActivityLog lines={logs} />
      <button
        bind:this={dividerElement}
        type="button"
        class="workspace-divider"
        class:collapsed={headless}
        role="slider"
        aria-label="Activity log width"
        aria-orientation="horizontal"
        aria-valuemin="0"
        aria-valuemax="100"
        aria-valuenow={workspaceWidth ? Math.round(100 * (workspaceWidth - browserWidth) / workspaceWidth) : 58}
        tabindex={headless ? -1 : 0}
        onpointerdown={startResize}
        onpointermove={moveResize}
        onpointerup={finishResize}
        onpointercancel={finishResize}
        onkeydown={resizeByKeyboard}
      ><span class="divider-grip" aria-hidden="true"></span></button>
      <section
        bind:this={browserPanel}
        class="browser-panel"
        class:collapsed={headless}
        class:stable-height={selectorCollapsed && !headless && browserPanelHeight > 0}
        style={`--browser-stable-height: ${browserPanelHeight}px`}
        aria-label="Embedded browser"
        aria-hidden={headless}
      >
        <div class="browser-placeholder">
          <Target size={42} />
          <strong>Waiting for Chrome</strong>
        </div>
      </section>
    </div>
  </main>
</div>

{#if configOpen}
  <ConfigDialog
    contents={configText}
    path={runtime.configPath}
    onsave={persistConfiguration}
    onclose={() => (configOpen = false)}
  />
{/if}
