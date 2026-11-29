<script lang="ts">
  import type { SiteDefinition, SiteId } from "../types";

  let {
    sites,
    selected,
    disabled = false,
    onselect,
  }: {
    sites: SiteDefinition[];
    selected: SiteId;
    disabled?: boolean;
    onselect: (site: SiteDefinition) => void;
  } = $props();
</script>

<section class="site-selector" aria-label="Websites">
  <div class="site-grid" style={`--site-count: ${sites.length}`}>
    {#each sites as site}
      <button
        type="button"
        class:selected={selected === site.id}
        aria-pressed={selected === site.id}
        {disabled}
        onclick={() => onselect(site)}
      >
        <span class="logo-frame">
          <img src={site.logo} alt="" />
        </span>
        <strong>{site.name}</strong>
      </button>
    {/each}
  </div>
</section>

<style>
  .site-selector {
    overflow: hidden;
    padding: 9px 12px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--surface);
    transition: max-height 260ms ease, opacity 220ms ease, padding 260ms ease;
  }

  .site-grid {
    display: grid;
    grid-template-columns: repeat(var(--site-count), minmax(0, 112px));
    gap: 8px;
  }

  button {
    display: grid;
    min-height: 74px;
    place-items: center;
    align-content: center;
    gap: 3px;
    padding: 4px;
    border: 1px solid var(--border);
    border-radius: 8px;
    color: var(--muted-bright);
    background: #12161d;
    cursor: pointer;
    transition: border-color 160ms ease, background 160ms ease, box-shadow 160ms ease;
  }

  button:hover:not(:disabled):not(.selected) {
    border-color: #4b5361;
    background: #161b23;
  }

  button.selected {
    border: 2px solid var(--accent);
    color: var(--text);
    background: #18161c;
    box-shadow: 0 8px 18px rgba(255, 29, 42, 0.14);
  }

  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 3px;
  }

  button:disabled {
    cursor: default;
    opacity: 0.58;
  }

  .logo-frame {
    display: grid;
    width: 54px;
    height: 32px;
    place-items: center;
  }

  img {
    width: 100%;
    max-height: 32px;
    object-fit: contain;
  }

  strong {
    font-size: 12px;
    line-height: 14px;
    text-align: center;
    letter-spacing: 0;
  }

  @media (max-width: 860px) {
    .site-grid {
      grid-template-columns: repeat(3, minmax(100px, 112px));
    }
  }

  @media (max-width: 680px) {
    .site-grid {
      grid-template-columns: repeat(2, minmax(120px, 1fr));
    }
  }
</style>
