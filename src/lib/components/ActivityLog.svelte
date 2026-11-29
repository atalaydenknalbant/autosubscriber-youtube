<script lang="ts">
  let { lines }: { lines: string[] } = $props();
  let logElement: HTMLDivElement;

  $effect(() => {
    lines.length;
    if (!logElement) return;
    requestAnimationFrame(() => {
      logElement.scrollTop = logElement.scrollHeight;
    });
  });
</script>

<section class="activity" aria-labelledby="activity-title">
  <h2 id="activity-title">Activity log</h2>
  <div class="log" bind:this={logElement} aria-live="polite">
    {#if lines.length === 0}
      <span class="empty">Ready for a website run.</span>
    {:else}
      {#each lines as line}
        <div>{line}</div>
      {/each}
    {/if}
  </div>
</section>

<style>
  .activity {
    display: grid;
    min-height: 0;
    grid-template-rows: auto 1fr;
    padding: 16px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--surface);
  }

  h2 {
    margin: 0 0 12px;
    font-size: 17px;
  }

  .log {
    min-height: 240px;
    overflow: auto;
    padding: 16px;
    border: 1px solid var(--border);
    border-radius: 7px;
    color: #e6eaf0;
    background: #090c11;
    font-family: "Cascadia Mono", Consolas, monospace;
    font-size: 13px;
    line-height: 1.55;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .empty {
    color: var(--muted);
  }
</style>
