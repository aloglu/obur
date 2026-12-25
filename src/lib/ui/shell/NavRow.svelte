<script lang="ts">
	// A row that opens another page, showing its current value when it has one; `warn` shows it as a warning.
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import TriangleAlert from '@lucide/svelte/icons/triangle-alert';

	interface Props {
		href: string;
		label: string;
		value?: string | number;
		warn?: boolean;
	}
	let { href, label, value, warn = false }: Props = $props();
</script>

<!-- eslint-disable svelte/no-navigation-without-resolve -- every caller passes resolve(...) -->
<a
	{href}
	class="flex min-h-14 flex-wrap items-center justify-between gap-x-3 gap-y-0.5 py-2 text-[0.9375rem] font-semibold"
>
	<span class="min-w-0">{label}</span>
	<span
		class="ml-auto flex min-w-0 items-center gap-1 text-right text-[0.875rem] font-medium text-muted tabular-nums"
	>
		{#if value !== undefined && warn}
			<span class="flex items-center gap-1.5 font-[650] text-warn"
				><TriangleAlert
					size={16}
					strokeWidth={2.2}
					aria-hidden="true"
					class="shrink-0"
				/>{value}</span
			>
		{:else if value !== undefined}{value}{/if}
		<ChevronRight size={20} aria-hidden="true" />
	</span>
</a>
<!-- eslint-enable svelte/no-navigation-without-resolve -->
