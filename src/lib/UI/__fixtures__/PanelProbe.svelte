<script lang="ts">
    let { close, onSelect }: { close?: () => void, onSelect?: (value: string) => void } = $props()
    let draft = $state('')
</script>

<input bind:value={draft} aria-label="Draft" />
<button type="button" onclick={() => onSelect?.(draft)}>Choose</button>
<button type="button" onclick={close}>Done</button>
