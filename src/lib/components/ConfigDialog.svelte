<script lang="ts">
  import { Save, X } from "lucide-svelte";

  let {
    contents,
    path,
    onsave,
    onclose,
  }: {
    contents: string;
    path: string;
    onsave: (contents: string) => void;
    onclose: () => void;
  } = $props();

  let draft = $state("");

  $effect(() => {
    draft = contents;
  });
</script>

<div class="backdrop" role="presentation" onclick={(event) => event.target === event.currentTarget && onclose()}>
  <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="config-title">
    <header>
      <div>
        <h2 id="config-title">Configuration</h2>
        <p>{path}</p>
      </div>
      <button class="icon-button" type="button" title="Close" onclick={onclose}>
        <X size={20} />
      </button>
    </header>
    <textarea bind:value={draft} spellcheck="false" aria-label="Configuration file"></textarea>
    <footer>
      <button class="secondary" type="button" onclick={onclose}>Cancel</button>
      <button class="primary" type="button" onclick={() => onsave(draft)}>
        <Save size={17} />
        Save
      </button>
    </footer>
  </div>
</div>

<style>
  .backdrop {
    position: fixed;
    z-index: 50;
    inset: 0;
    display: grid;
    place-items: center;
    padding: 24px;
    background: rgba(3, 5, 8, 0.74);
  }

  .dialog {
    display: grid;
    width: min(900px, 96vw);
    height: min(720px, 88vh);
    grid-template-rows: auto 1fr auto;
    overflow: hidden;
    border: 1px solid #343b48;
    border-radius: 8px;
    background: #12161d;
    box-shadow: 0 24px 80px rgba(0, 0, 0, 0.48);
  }

  header,
  footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 16px 18px;
    border-bottom: 1px solid var(--border);
  }

  footer {
    justify-content: flex-end;
    border-top: 1px solid var(--border);
    border-bottom: 0;
  }

  h2,
  p {
    margin: 0;
  }

  h2 {
    font-size: 18px;
  }

  p {
    margin-top: 4px;
    color: var(--muted);
    font-size: 12px;
    overflow-wrap: anywhere;
  }

  textarea {
    width: 100%;
    min-height: 0;
    resize: none;
    padding: 18px;
    border: 0;
    outline: 0;
    color: #edf0f5;
    background: #090c11;
    font-family: "Cascadia Mono", Consolas, monospace;
    font-size: 13px;
    line-height: 1.55;
  }

  button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    min-height: 38px;
    padding: 0 16px;
    border: 1px solid var(--border-strong);
    border-radius: 7px;
    color: var(--text);
    background: #1a202a;
    font: inherit;
    font-size: 13px;
    font-weight: 700;
    cursor: pointer;
  }

  .icon-button {
    width: 38px;
    padding: 0;
  }

  .primary {
    border-color: #ec1c29;
    background: #d20b17;
  }
</style>
