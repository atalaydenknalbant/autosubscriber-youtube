<script lang="ts">
  let {
    checked,
    label,
    caption,
    disabled = false,
    onchange,
  }: {
    checked: boolean;
    label: string;
    caption?: string;
    disabled?: boolean;
    onchange: (checked: boolean) => void;
  } = $props();
</script>

<div class="toggle-control">
  <div class="toggle-copy">
    <strong>{label}</strong>
    {#if caption}<span>{caption}</span>{/if}
  </div>
  <button
    class:enabled={checked}
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    {disabled}
    onclick={() => onchange(!checked)}
  >
    <span></span>
  </button>
</div>

<style>
  .toggle-control {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 112px;
  }

  .toggle-copy {
    display: grid;
    gap: 2px;
  }

  strong {
    color: var(--text);
    font-size: 12px;
    font-weight: 700;
    white-space: nowrap;
  }

  .toggle-copy span {
    display: none;
  }

  button {
    width: 48px;
    height: 28px;
    flex: 0 0 auto;
    padding: 3px;
    border: 1px solid var(--border-strong);
    border-radius: 16px;
    background: #3a414f;
    cursor: pointer;
    transition: background 160ms ease, border-color 160ms ease;
  }

  button span {
    display: block;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background: #f4f6f8;
    transform: translateX(0);
    transition: transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1);
  }

  button.enabled {
    border-color: #d10b16;
    background: #ca0712;
  }

  button.enabled span {
    transform: translateX(20px);
  }

  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 3px;
  }

  button:disabled {
    cursor: default;
    opacity: 0.55;
  }

  @media (max-width: 1120px) {
    .toggle-control {
      min-width: 100px;
    }
  }
</style>
