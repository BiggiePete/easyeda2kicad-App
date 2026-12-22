<script lang="ts">
	import * as Card from '$lib/components/ui/card';
	import * as Table from '$lib/components/ui/table';
	import { Button } from '$lib/components/ui/button';
	import { invoke } from '@tauri-apps/api/tauri';
	import { onMount } from 'svelte';
	import { ArrowLeft, LoaderCircle, PackageOpen } from 'lucide-svelte';
	import type { ProjectDetails } from '../types';

	let details = $state<ProjectDetails | null>(null);
	let loading = $state(true);
	let error = $state('');

	async function loadProject() {
		loading = true;
		error = '';
		const id = new URLSearchParams(window.location.search).get('id') ?? '';
		if (!id) {
			error = 'No project was selected.';
			loading = false;
			return;
		}
		try {
			const result = await invoke('get_project_details_invoke', { id });
			if (!result) {
				error = 'That project could not be found.';
			} else {
				details = result as ProjectDetails;
			}
		} catch (err) {
			error = err instanceof Error ? err.message : String(err);
		} finally {
			loading = false;
		}
	}

	onMount(() => {
		loadProject();
	});
</script>

<div class="container m-auto mt-4">
	<Card.Root>
		<Card.Header>
			<div class="flex items-start justify-between gap-4">
				<div>
					<Card.Title>
						<h2>{details?.project.proj_name ?? 'Project BOM'}</h2>
					</Card.Title>
					<Card.Description>
						{details
							? `Imported parts in ${details.project.dir}`
							: 'Parts imported into this project'}
					</Card.Description>
				</div>
				<Button variant="outline" onclick={() => (window.location.href = '/')}>
					<ArrowLeft /> Back
				</Button>
			</div>
		</Card.Header>
		<Card.Content>
			{#if loading}
				<div class="flex items-center gap-2 text-sm text-muted-foreground">
					<LoaderCircle class="size-4 animate-spin" />
					Loading BOM...
				</div>
			{:else if error}
				<div class="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-700">
					{error}
				</div>
			{:else if details && details.parts.length > 0}
				<Table.Root>
					<Table.Caption>
						{details.parts.length} imported part{details.parts.length === 1 ? '' : 's'}
					</Table.Caption>
					<Table.Header>
						<Table.Row>
							<Table.Head class="text-left">Part</Table.Head>
							<Table.Head class="text-left">LCSC Part</Table.Head>
						</Table.Row>
					</Table.Header>
					<Table.Body>
						{#each details.parts as part}
							<Table.Row>
								<Table.Cell class="font-medium">{part.name}</Table.Cell>
								<Table.Cell class="font-mono text-xs">
									{part.lcsc_code ?? '—'}
								</Table.Cell>
							</Table.Row>
						{/each}
					</Table.Body>
				</Table.Root>
			{:else}
				<div class="flex flex-col items-center justify-center gap-2 py-10 text-center text-muted-foreground">
					<PackageOpen class="size-8" />
					<p class="text-sm font-medium text-foreground">No parts imported yet</p>
					<p class="text-sm">
						Use Quick Import on LCSC or import a part from the project list.
					</p>
				</div>
			{/if}
		</Card.Content>
	</Card.Root>
</div>
